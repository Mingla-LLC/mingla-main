-- Issue #4943 step 1 (A, Discover): per-city snapshots for the Discover Events
-- list, its filter counts and the city context, rebuilt on change instead of
-- computed per request.
--
-- Today every Discover open runs discover_v2_city_context, and the filter sheet
-- runs discover_v2_facets, which re-runs the whole Events query about 120 times
-- (once per option, twice) - 3.6 s on average in production. The answer is the
-- same for everyone looking at the same city.
--
-- This migration adds, without dropping or changing any discover_v2_* function:
--   1. serving_discover_anchors: the cities (anchors: name, country, lat, lng,
--      exactly as the app sends them) Discover has been asked about. An anchor
--      is registered by the discover-merged-events edge function (service role)
--      the first time it finds no snapshot, rate-limited, and stays active for a
--      day after its last registration.
--   2. serving_discover_snapshots(anchor_key): one per anchor, valid for 10
--      minutes and refreshed before it expires while the anchor is active:
--        * context: the supply time zone and majority currency
--          (discover_v2_city_context with no device time zone);
--        * events: every event the Events list could show here, with what the
--          filters need (party, vibe and music tags, event type, currency) and
--          its buyable dates in the next 9 days (plus the first one after, if
--          none) with the card price on each date (the same
--          issue_3281_discover_card_prices call the list makes). The edge
--          function picks each card's date for the selected window at request
--          time, so a date that started or ended since the build drops out
--          exactly as it does in SQL. A list cut short carries the instant up
--          to which it is complete (coveredUntil), and a window reaching past
--          it falls back to the legacy RPC;
--        * the other kinds' unfiltered totals, the city key, the nearest city
--          and the Stays switch, exactly as discover_v2_facets_exact computes them.
--      Built by the same discover_v2_* functions, so a snapshot equals the
--      legacy answer at its build time.
--   3. Rebuild on change: writes to events, event_dates and ticket_types queue
--      the anchors they can affect (same city, within 60 km, online events and
--      every non-event kind: all active anchors). Brand, stay and venue changes
--      reach Discover through the 10-minute refresh.
--   4. issue_4943_build_discover(budget): drains the queue and refreshes
--      expiring active anchors. It rides the existing city_pipeline_tick through
--      issue_4943_build_serving_tick (no new cron slot).
--   5. issue_4943_serving_discover(name, country, lat, lng): the only public
--      read, for the CDN route api/explore/v1/discover.js. It returns the state
--      ('built', 'unbuilt', 'expired') and only the fields the client needs.
--
-- Nothing is served from these tables until admin_config
-- 'issue_4943_discover_snapshot_pct' is raised above 0 (absent = 0).

BEGIN;

CREATE TABLE public.serving_discover_anchors (
  anchor_key text PRIMARY KEY,
  city_name text NOT NULL CHECK (char_length(city_name) BETWEEN 1 AND 80),
  country_code text CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_requested_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.serving_discover_snapshots (
  anchor_key text PRIMARY KEY REFERENCES public.serving_discover_anchors(anchor_key) ON DELETE CASCADE,
  version bigint NOT NULL,
  payload jsonb NOT NULL,
  built_at timestamptz NOT NULL DEFAULT now(),
  valid_until timestamptz NOT NULL
);

CREATE TABLE public.serving_discover_queue (
  id bigserial PRIMARY KEY,
  anchor_key text NOT NULL,
  enqueued_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.serving_discover_anchors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.serving_discover_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.serving_discover_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.serving_discover_anchors, public.serving_discover_snapshots,
  public.serving_discover_queue FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.serving_discover_queue_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.serving_discover_anchors, public.serving_discover_snapshots,
  public.serving_discover_queue TO service_role;

-- ── Anchor identity ──────────────────────────────────────────────────────────

-- The key is computed from the float8 values the request carries, so the CDN
-- route, the edge function and the builder always agree on it.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_anchor_key(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN p_name IS NULL OR char_length(pg_catalog.btrim(p_name)) NOT BETWEEN 1 AND 80 THEN NULL
    WHEN p_country IS NOT NULL AND p_country !~ '^[A-Z]{2}$' THEN NULL
    WHEN p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN NULL
    ELSE pg_catalog.md5(pg_catalog.btrim(p_name) || '|' || COALESCE(p_country, '') || '|'
      || p_lat::text || '|' || p_lng::text)
  END;
$function$;

-- Called by discover-merged-events (service role) when a snapshot is missing
-- or expired. At most 60 new anchors a minute: past that, nothing is
-- registered and the request is answered by the legacy RPC as before.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_request(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_key text := public.issue_4943_discover_anchor_key(p_name, p_country, p_lat, p_lng);
BEGIN
  IF v_key IS NULL THEN RETURN 'invalid'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.serving_discover_anchors a WHERE a.anchor_key = v_key)
     AND (SELECT pg_catalog.count(*) FROM public.serving_discover_anchors a
          WHERE a.created_at > pg_catalog.now() - interval '1 minute') >= 60 THEN
    RETURN 'rate_limited';
  END IF;
  INSERT INTO public.serving_discover_anchors AS a (anchor_key, city_name, country_code, lat, lng)
  VALUES (v_key, pg_catalog.btrim(p_name), p_country, p_lat, p_lng)
  ON CONFLICT (anchor_key) DO UPDATE SET last_requested_at = pg_catalog.now();
  IF NOT EXISTS (SELECT 1 FROM public.serving_discover_snapshots s
                 WHERE s.anchor_key = v_key AND s.valid_until > pg_catalog.now() + interval '1 minute')
     AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue q WHERE q.anchor_key = v_key) THEN
    INSERT INTO public.serving_discover_queue (anchor_key) VALUES (v_key);
  END IF;
  RETURN 'queued';
END;
$function$;

-- ── Builder ──────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $function$
DECLARE
  v_names text[] := ARRAY[p_name];
  v_base jsonb := jsonb_build_object('_countryCode', to_jsonb(p_country), '_priceCatalog', '{}'::jsonb);
  v_context jsonb;
  v_events jsonb;
  v_totals jsonb := '{}'::jsonb;
  v_kind text;
  v_count bigint;
  v_venues boolean := public.issue_4490_flag_on('VENUE_DISCOVER');
  v_now timestamptz := pg_catalog.now();
BEGIN
  v_context := public.discover_v2_city_context(v_names, p_lat, p_lng, 50, NULL);

  FOREACH v_kind IN ARRAY ARRAY['experiences', 'trips', 'stays']
      || CASE WHEN v_venues THEN ARRAY['venues'] ELSE ARRAY[]::text[] END LOOP
    IF v_kind = 'venues' THEN
      SELECT pg_catalog.count(*) INTO v_count FROM public.issue_4490_discover_venues_filtered(v_names, p_lat, p_lng, v_base);
    ELSE
      -- The time zone only shapes the 'when' windows, which the unfiltered
      -- totals do not use.
      v_count := COALESCE((public.discover_v2_items(v_kind, v_names, p_lat, p_lng,
        public.discover_v2_radius_km(v_kind), COALESCE(v_context->>'tz', 'UTC'), v_base, 0, 1)->>'total')::bigint, 0);
    END IF;
    v_totals := v_totals || jsonb_build_object(v_kind, v_count);
  END LOOP;

  WITH base AS MATERIALIZED (
    SELECT b.row, (b.row->>'id')::uuid AS event_id
    FROM public.discover_v2_event_base(v_names, v_now, NULL, NULL, NULL, NULL,
      p_lng, p_lat, public.discover_v2_radius_km('events')) AS b(row)
  ), listable AS MATERIALIZED (
    SELECT b.event_id, ed.id AS date_id, ed.start_at, ed.end_at, ed.timezone,
      pg_catalog.row_number() OVER (PARTITION BY b.event_id ORDER BY ed.start_at, ed.id) AS n
    FROM base b
    JOIN public.event_dates ed ON ed.event_id = b.event_id
    WHERE ed.end_at >= v_now AND ed.start_at >= v_now
      AND ed.start_at < v_now + interval '121 days'
      AND EXISTS (SELECT 1 FROM public.issue_3281_explorer_date_listable_rows(b.event_id, ed.id))
  ), kept AS (
    -- The next 9 days (at most 60 dates), or the first date after them.
    SELECT l.* FROM listable l
    WHERE (l.start_at < v_now + interval '9 days' AND l.n <= 60) OR l.n = 1
  ), priced AS (
    SELECT k.event_id,
      pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
        to_jsonb(k.start_at), to_jsonb(k.end_at), k.timezone,
        p.display_price_cents, p.price_min_cents, p.display_sale_price_cents, to_jsonb(p.display_sale_ends_at)
      ) ORDER BY k.start_at, k.date_id) AS dates,
      pg_catalog.max(k.n) AS kept_n,
      pg_catalog.max(k.start_at) AS last_start
    FROM kept k
    CROSS JOIN LATERAL public.issue_3281_discover_card_prices(k.event_id, k.date_id, false, true) p
    GROUP BY k.event_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', b.row->>'id',
    'type', b.row->>'event_type',
    'currency', COALESCE(b.row->>'pricing_currency', b.row->>'currency'),
    'timezone', b.row->>'timezone',
    'partyTypes', COALESCE(b.row->'party_types', '[]'::jsonb),
    'vibeTags', COALESCE(b.row->'vibe_tags', '[]'::jsonb),
    'musicGenres', COALESCE(b.row->'music_genres', '[]'::jsonb),
    'brand', jsonb_build_object('id', b.row->>'brand_id', 'slug', b.row->>'brand_slug',
      'name', b.row->>'brand_name', 'photoUrl', b.row->>'brand_profile_photo_url'),
    'title', b.row->>'title',
    'coverUrl', b.row->>'cover_media_url',
    'coverType', b.row->>'cover_media_type',
    'venueOrPlace', b.row->>'location_text',
    'slug', b.row->>'slug',
    'dates', COALESCE(p.dates, '[]'::jsonb),
    'more', EXISTS (SELECT 1 FROM listable l WHERE l.event_id = b.event_id AND l.n > COALESCE(p.kept_n, 0)),
    -- With more dates than kept, the kept ones are every buyable date up to
    -- this instant; a window reaching past it is not answered from here.
    'coveredUntil', CASE WHEN EXISTS (SELECT 1 FROM listable l WHERE l.event_id = b.event_id AND l.n > COALESCE(p.kept_n, 0))
      THEN to_jsonb(CASE WHEN p.kept_n >= 60 OR p.last_start >= v_now + interval '9 days' THEN p.last_start
                         ELSE v_now + interval '9 days' END) END
  ) ORDER BY b.event_id), '[]'::jsonb)
  INTO v_events
  FROM base b
  LEFT JOIN priced p ON p.event_id = b.event_id;

  RETURN jsonb_build_object(
    'context', jsonb_build_object(
      'supplyTz', CASE WHEN v_context->>'tzSource' = 'supply' THEN v_context->>'tz' END,
      'majorityCurrency', v_context->'majorityCurrency'),
    'cityKey', public.discover_v2_city_key(p_name, p_country, p_lat, p_lng),
    'totals', v_totals,
    'venuesKind', v_venues,
    'nearestCity', public.discover_v2_nearest_city(p_lat, p_lng),
    'staysEnabled', COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'STAY_PUBLIC_PAGES'), false),
    'events', v_events);
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_build_discover_anchor(p_anchor_key text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_anchor public.serving_discover_anchors%ROWTYPE;
  v_payload jsonb;
BEGIN
  SELECT * INTO v_anchor FROM public.serving_discover_anchors WHERE anchor_key = p_anchor_key;
  IF NOT FOUND THEN RETURN false; END IF;
  v_payload := public.issue_4943_discover_payload(v_anchor.city_name, v_anchor.country_code, v_anchor.lat, v_anchor.lng);
  INSERT INTO public.serving_discover_snapshots AS s (anchor_key, version, payload, built_at, valid_until)
  VALUES (p_anchor_key, pg_catalog.nextval('public.serving_version_seq'), v_payload, pg_catalog.now(),
    pg_catalog.now() + interval '10 minutes')
  ON CONFLICT (anchor_key) DO UPDATE SET
    version = CASE WHEN s.payload IS DISTINCT FROM EXCLUDED.payload THEN EXCLUDED.version ELSE s.version END,
    payload = EXCLUDED.payload,
    built_at = EXCLUDED.built_at,
    valid_until = EXCLUDED.valid_until;
  INSERT INTO public.serving_changes (tag) VALUES ('discover:' || p_anchor_key);
  RETURN true;
END;
$function$;

-- Drains queued anchors (oldest first, deduplicated), then refreshes active
-- anchors whose snapshot expires within 3 minutes. Stops at its time budget;
-- an anchor is dequeued only after it is rebuilt.
CREATE OR REPLACE FUNCTION public.issue_4943_build_discover(p_budget interval DEFAULT interval '20 seconds')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_started timestamptz := pg_catalog.clock_timestamp();
  v_key text;
  v_max_id bigint;
  v_built integer := 0;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(4943002) THEN
    RETURN jsonb_build_object('skipped', 'locked');
  END IF;
  -- Anchors nobody asked about for a day stop being refreshed.
  DELETE FROM public.serving_discover_anchors a
  WHERE a.last_requested_at < pg_catalog.now() - interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM public.serving_discover_snapshots s
                    WHERE s.anchor_key = a.anchor_key AND s.valid_until > pg_catalog.now());
  INSERT INTO public.serving_discover_queue (anchor_key)
  SELECT s.anchor_key FROM public.serving_discover_snapshots s
  JOIN public.serving_discover_anchors a ON a.anchor_key = s.anchor_key
  WHERE s.valid_until < pg_catalog.now() + interval '3 minutes'
    AND a.last_requested_at > pg_catalog.now() - interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue q WHERE q.anchor_key = s.anchor_key);
  SELECT pg_catalog.max(id) INTO v_max_id FROM public.serving_discover_queue;
  FOR v_key IN
    SELECT q.anchor_key FROM public.serving_discover_queue q
    WHERE q.id <= v_max_id
    GROUP BY q.anchor_key ORDER BY pg_catalog.min(q.id)
  LOOP
    EXIT WHEN v_built > 0 AND pg_catalog.clock_timestamp() - v_started > COALESCE(p_budget, interval '20 seconds');
    PERFORM public.issue_4943_build_discover_anchor(v_key);
    DELETE FROM public.serving_discover_queue q WHERE q.anchor_key = v_key AND q.id <= v_max_id;
    v_built := v_built + 1;
  END LOOP;
  RETURN jsonb_build_object('built', v_built,
    'queued_after', (SELECT pg_catalog.count(*) FROM public.serving_discover_queue));
END;
$function$;

-- ── Dirty triggers (enqueue only) ────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_events(p_event_ids uuid[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  INSERT INTO public.serving_discover_queue (anchor_key)
  SELECT DISTINCT a.anchor_key
  FROM public.serving_discover_anchors a
  JOIN public.events e ON e.id = ANY(p_event_ids)
  WHERE a.last_requested_at > pg_catalog.now() - interval '1 day'
    AND (
      e.event_type NOT IN ('event', 'rsvp')
      OR e.is_online IS TRUE
      OR e.city = a.city_name
      OR (e.location_geo IS NOT NULL AND 6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[1] - a.lat) / 2.0), 2) +
           pg_catalog.cos(pg_catalog.radians(a.lat)) * pg_catalog.cos(pg_catalog.radians((e.location_geo)[1])) *
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[0] - a.lng) / 2.0), 2))) <= 60)
    )
    AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue q WHERE q.anchor_key = a.anchor_key);
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_events_dirty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'events' THEN
    -- An event that moved city is caught at its old place too.
    IF TG_OP <> 'INSERT' THEN
      PERFORM public.issue_4943_discover_enqueue_events(ARRAY(SELECT o.id FROM issue_4943_old o));
    END IF;
    IF TG_OP <> 'DELETE' THEN
      PERFORM public.issue_4943_discover_enqueue_events(ARRAY(SELECT n.id FROM issue_4943_new n));
    END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN
      PERFORM public.issue_4943_discover_enqueue_events(ARRAY(SELECT DISTINCT o.event_id FROM issue_4943_old o));
    END IF;
    IF TG_OP <> 'DELETE' THEN
      PERFORM public.issue_4943_discover_enqueue_events(ARRAY(SELECT DISTINCT n.event_id FROM issue_4943_new n));
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;

DO $triggers$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['events', 'event_dates', 'ticket_types'] LOOP
    EXECUTE format('CREATE TRIGGER issue_4943_discover_dirty_ins AFTER INSERT ON public.%I
      REFERENCING NEW TABLE AS issue_4943_new FOR EACH STATEMENT
      EXECUTE FUNCTION public.issue_4943_discover_events_dirty()', v_table);
    EXECUTE format('CREATE TRIGGER issue_4943_discover_dirty_upd AFTER UPDATE ON public.%I
      REFERENCING OLD TABLE AS issue_4943_old NEW TABLE AS issue_4943_new FOR EACH STATEMENT
      EXECUTE FUNCTION public.issue_4943_discover_events_dirty()', v_table);
    EXECUTE format('CREATE TRIGGER issue_4943_discover_dirty_del AFTER DELETE ON public.%I
      REFERENCING OLD TABLE AS issue_4943_old FOR EACH STATEMENT
      EXECUTE FUNCTION public.issue_4943_discover_events_dirty()', v_table);
  END LOOP;
END
$triggers$;

-- ── Public read ──────────────────────────────────────────────────────────────

-- state: 'built' (a fresh snapshot), 'expired' (older than its 10 minutes) or
-- 'unbuilt'. Only a built snapshot is an answer; the caller falls back otherwise.
CREATE OR REPLACE FUNCTION public.issue_4943_serving_discover(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'contract', 1,
    'state', CASE WHEN s.anchor_key IS NULL THEN 'unbuilt'
                  WHEN s.valid_until <= pg_catalog.now() THEN 'expired' ELSE 'built' END,
    'version', s.version,
    'builtAt', s.built_at,
    'validUntil', s.valid_until,
    'snapshot', CASE WHEN s.valid_until > pg_catalog.now() THEN s.payload END)
  FROM (SELECT public.issue_4943_discover_anchor_key(p_name, p_country, p_lat, p_lng) AS k) key
  LEFT JOIN public.serving_discover_snapshots s ON s.anchor_key = key.k
  WHERE key.k IS NOT NULL;
$function$;

-- ── Tick: the place builder, then the Discover builder ───────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_build_serving_tick()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  BEGIN
    PERFORM public.issue_4943_build_serving(300, interval '25 seconds');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('places_last_error', pg_catalog.jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM, 'at', pg_catalog.now()), pg_catalog.now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END;
  BEGIN
    PERFORM public.issue_4943_build_discover(interval '20 seconds');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('discover_last_error', pg_catalog.jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM, 'at', pg_catalog.now()), pg_catalog.now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END;
END;
$function$;

-- ── Grants ───────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.issue_4943_discover_anchor_key(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_request(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_payload(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_build_discover_anchor(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_build_discover(interval) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_enqueue_events(uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_events_dirty() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_build_serving_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_discover_anchor_key(text, text, double precision, double precision),
  public.issue_4943_discover_request(text, text, double precision, double precision),
  public.issue_4943_build_discover_anchor(text),
  public.issue_4943_build_discover(interval),
  public.issue_4943_build_serving_tick() TO service_role;
REVOKE ALL ON FUNCTION public.issue_4943_serving_discover(text, text, double precision, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_4943_serving_discover(text, text, double precision, double precision) TO anon, authenticated, service_role;

COMMIT;
