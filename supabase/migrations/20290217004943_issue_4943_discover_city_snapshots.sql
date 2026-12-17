-- Issue #4943 step 1 rework: Discover snapshots per server-defined city.
--
-- 1. Anchors are the named Discover cities only (seeding_cities seeded or
--    launched, about 20 today), synced by the builder tick. Nothing a client
--    sends creates an anchor: there is no registration, no per-client limit and
--    no grid. The route reads a city by name and country.
-- 2. A city snapshot is a SUPERSET: every row any device within
--    issue_4943_discover_reach_km() (40 km) of the city centre could be shown,
--    each with the place facts the legacy SQL tests (city names, coordinates,
--    online). The edge function applies the person's exact coordinates with
--    the legacy rules (discover_v2_event_base, the experiences pool,
--    issue_4490_discover_venue_candidates, the Stays rooms, the city context),
--    so answers match today byte for byte with no snapping. A device further
--    away, or a different city name, uses the legacy path.
-- 3. No Discover trigger runs in a purchase. Changes to high-write tables are
--    found by indexed watermarks: each tick reads only the rows whose
--    updated_at (or hold expiry) moved since the previous tick, maps them to
--    events, brands, offerings and plans, and looks those up in each city's
--    dependency index (serving_discover_deps). The work is proportional to the
--    rows that changed, never a recount.
-- 4. During a rush each city is rebuilt at most once per tick (the queue is
--    unique per city and detection runs once, before building), and a tick
--    builds at most p_max_builds cities within p_budget, changed cities first.
-- 5. Low-write tables (brands, venues, settings and the like) keep their
--    statement triggers, which only append keys to serving_discover_changes.

BEGIN;

-- ── 1. No Discover trigger on high-write tables ──────────────────────────────

DO $drop$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT t.tgname, c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE t.tgname LIKE 'issue_4943_discover%'
      AND c.relname = ANY(ARRAY['events', 'event_dates', 'ticket_types', 'ticket_checkout_sessions',
        'ticket_checkout_session_items', 'ticket_checkout_session_event_dates', 'orders', 'order_line_items',
        'tickets', 'ticket_event_dates', 'discount_uses', 'brand_discounts',
        'stay_inventory_holds', 'stay_inventory_hold_slices', 'stay_inventory_commitments',
        'venue_membership_subscriptions', 'profiles', 'creator_accounts'])
  LOOP
    EXECUTE format('DROP TRIGGER %I ON public.%I', r.tgname, r.relname);
  END LOOP;
END
$drop$;

-- ── 2. Server-defined cities ─────────────────────────────────────────────────

DROP FUNCTION public.issue_4943_discover_request(text, text, double precision, double precision);
DROP FUNCTION public.issue_4943_serving_discover(text, text, double precision, double precision);
DROP FUNCTION public.issue_4943_discover_anchor_key(text, text, double precision, double precision);
DROP FUNCTION public.issue_4943_build_discover(interval);

DELETE FROM public.serving_discover_queue;
DELETE FROM public.serving_discover_anchors;
ALTER TABLE public.serving_discover_anchors
  DROP COLUMN last_requested_at,
  ALTER COLUMN country_code SET NOT NULL;

-- How far from a city's centre a device may be and still be answered from
-- that city's snapshot.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_reach_km()
RETURNS double precision LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT 40::float8
$function$;

-- The radius a city snapshot covers for a kind whose legacy radius is
-- p_radius_km: reach + radius + 2 km (the spheroid and the sphere differ by
-- under 0.7%, so a 50 km geodesic radius around any device within reach fits).
CREATE OR REPLACE FUNCTION public.issue_4943_discover_cover_km(p_radius_km double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT public.issue_4943_discover_reach_km() + p_radius_km + 2
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_city_key(p_name text, p_country text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT CASE
    WHEN p_name IS NULL OR char_length(pg_catalog.btrim(p_name)) NOT BETWEEN 1 AND 80 THEN NULL
    WHEN p_country IS NULL OR p_country !~ '^[A-Z]{2}$' THEN NULL
    ELSE pg_catalog.md5(pg_catalog.btrim(p_name) || '|' || p_country)
  END;
$function$;

-- ── 3. Queue: one row per city, changed cities first; logs and indexes ──────

ALTER TABLE public.serving_discover_queue
  ADD CONSTRAINT serving_discover_queue_anchor_key UNIQUE (anchor_key),
  ADD COLUMN priority smallint NOT NULL DEFAULT 1;
CREATE INDEX serving_discover_queue_order ON public.serving_discover_queue (priority, id);

CREATE TABLE public.serving_discover_changes (
  id bigserial PRIMARY KEY,
  mode text NOT NULL,
  key uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.serving_discover_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.serving_discover_changes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.serving_discover_changes_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.serving_discover_changes TO service_role;

-- What each city's snapshot depends on among the high-write tables:
-- e = event, b = brand, o = stay offering, p = membership plan.
CREATE TABLE public.serving_discover_deps (
  kind "char" NOT NULL CHECK (kind IN ('e', 'b', 'o', 'p')),
  id uuid NOT NULL,
  anchor_key text NOT NULL REFERENCES public.serving_discover_anchors(anchor_key) ON DELETE CASCADE,
  PRIMARY KEY (kind, id, anchor_key)
);
CREATE INDEX serving_discover_deps_anchor ON public.serving_discover_deps (anchor_key);
ALTER TABLE public.serving_discover_deps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.serving_discover_deps FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.serving_discover_deps TO service_role;

-- Watermark indexes: each tick reads only the rows changed since the last.
CREATE INDEX IF NOT EXISTS ticket_checkout_sessions_updated_at_idx ON public.ticket_checkout_sessions (updated_at);
CREATE INDEX IF NOT EXISTS ticket_checkout_sessions_expires_at_idx ON public.ticket_checkout_sessions (expires_at);
CREATE INDEX IF NOT EXISTS orders_updated_at_idx ON public.orders (updated_at);
CREATE INDEX IF NOT EXISTS ticket_types_updated_at_idx ON public.ticket_types (updated_at);
CREATE INDEX IF NOT EXISTS event_dates_updated_at_idx ON public.event_dates (updated_at);
CREATE INDEX IF NOT EXISTS events_updated_at_idx ON public.events (updated_at);
CREATE INDEX IF NOT EXISTS brand_discounts_updated_at_idx ON public.brand_discounts (updated_at);
CREATE INDEX IF NOT EXISTS stay_inventory_holds_updated_at_idx ON public.stay_inventory_holds (updated_at);
CREATE INDEX IF NOT EXISTS stay_inventory_holds_expires_at_idx ON public.stay_inventory_holds (expires_at);
CREATE INDEX IF NOT EXISTS venue_membership_subscriptions_updated_at_idx ON public.venue_membership_subscriptions (updated_at);
CREATE INDEX IF NOT EXISTS profiles_updated_at_idx ON public.profiles (updated_at);
CREATE INDEX IF NOT EXISTS creator_accounts_updated_at_idx ON public.creator_accounts (updated_at);

-- The anchors are exactly the seeded Discover cities. A new or moved centre
-- is built first; a city no longer seeded is dropped with its snapshot.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_sync_cities()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_n integer;
BEGIN
  WITH cities AS (
    SELECT DISTINCT ON (k.key) k.key, pg_catalog.btrim(c.name) AS name, pg_catalog.upper(c.country_code) AS country,
      c.center_lat::float8 AS lat, c.center_lng::float8 AS lng
    FROM public.seeding_cities c
    CROSS JOIN LATERAL (SELECT public.issue_4943_discover_city_key(c.name, pg_catalog.upper(c.country_code)) AS key) k
    WHERE c.status IN ('seeded', 'launched') AND k.key IS NOT NULL AND c.center_lat IS NOT NULL AND c.center_lng IS NOT NULL
    ORDER BY k.key, c.created_at, c.id
  ), gone AS (
    DELETE FROM public.serving_discover_anchors a
    WHERE NOT EXISTS (SELECT 1 FROM cities c WHERE c.key = a.anchor_key)
  ), moved AS (
    INSERT INTO public.serving_discover_anchors AS a (anchor_key, city_name, country_code, lat, lng)
    SELECT c.key, c.name, c.country, c.lat, c.lng FROM cities c
    ON CONFLICT (anchor_key) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng
      WHERE (a.lat, a.lng) IS DISTINCT FROM (EXCLUDED.lat, EXCLUDED.lng)
    RETURNING a.anchor_key
  )
  INSERT INTO public.serving_discover_queue (anchor_key, priority)
  SELECT m.anchor_key, 0 FROM moved m
  ON CONFLICT (anchor_key) DO UPDATE SET priority = 0;
  SELECT pg_catalog.count(*) INTO v_n FROM public.serving_discover_anchors;
  RETURN v_n;
END;
$function$;

-- ── 4. Cold triggers append keys only; the tick maps keys to cities ──────────

CREATE OR REPLACE FUNCTION public.issue_4943_discover_source_dirty()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_mode text := TG_ARGV[0];
  v_col text := TG_ARGV[1];
BEGIN
  IF v_mode = 'global' THEN
    INSERT INTO public.serving_discover_changes (mode, key) VALUES ('global', NULL);
    RETURN NULL;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    EXECUTE format('INSERT INTO public.serving_discover_changes (mode, key) SELECT DISTINCT %L, n.%I FROM issue_4943_new n WHERE n.%I IS NOT NULL',
      v_mode, v_col, v_col);
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    EXECUTE format('INSERT INTO public.serving_discover_changes (mode, key) SELECT DISTINCT %L, o.%I FROM issue_4943_old o WHERE o.%I IS NOT NULL',
      v_mode, v_col, v_col);
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_place_dirty()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
BEGIN
  IF EXISTS (SELECT 1 FROM public.venue_listings v WHERE v.place_pool_id = v_id)
     OR EXISTS (SELECT 1 FROM public.brands b WHERE b.place_pool_id = v_id) THEN
    INSERT INTO public.serving_discover_changes (mode, key) VALUES ('place', v_id);
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_all()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $function$
  INSERT INTO public.serving_discover_queue (anchor_key, priority)
  SELECT a.anchor_key, 0 FROM public.serving_discover_anchors a
  ON CONFLICT (anchor_key) DO UPDATE SET priority = 0;
$function$;

-- Events by place (a new or moved event is not in any dependency index yet)
-- and by the dependency index.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_events(p_event_ids uuid[])
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $function$
  INSERT INTO public.serving_discover_queue (anchor_key, priority)
  SELECT DISTINCT a.anchor_key, 0::smallint
  FROM public.serving_discover_anchors a
  JOIN public.events e ON e.id = ANY(p_event_ids)
  WHERE e.event_type NOT IN ('event', 'rsvp')
     OR e.is_online IS TRUE
     OR e.city = a.city_name
     OR (e.location_geo IS NOT NULL AND 6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
          pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[1] - a.lat) / 2.0), 2) +
          pg_catalog.cos(pg_catalog.radians(a.lat)) * pg_catalog.cos(pg_catalog.radians((e.location_geo)[1])) *
          pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[0] - a.lng) / 2.0), 2)))
          <= public.issue_4943_discover_cover_km(50) + 3)
     OR EXISTS (SELECT 1 FROM public.serving_discover_deps d WHERE d.kind = 'e' AND d.id = e.id AND d.anchor_key = a.anchor_key)
     OR (e.venue_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.serving_discover_snapshots s
          WHERE s.anchor_key = a.anchor_key
            AND s.payload -> 'venues' @> jsonb_build_array(jsonb_build_object('venueId', e.venue_id))))
  ON CONFLICT (anchor_key) DO UPDATE SET priority = 0;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_brands(p_brand_ids uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF p_brand_ids IS NULL OR pg_catalog.cardinality(p_brand_ids) = 0 THEN RETURN; END IF;
  PERFORM public.issue_4943_discover_enqueue_events(
    ARRAY(SELECT e.id FROM public.events e WHERE e.brand_id = ANY(p_brand_ids)));
  INSERT INTO public.serving_discover_queue (anchor_key, priority)
  SELECT DISTINCT a.anchor_key, 0::smallint
  FROM public.serving_discover_anchors a
  WHERE EXISTS (SELECT 1 FROM public.serving_discover_deps d
                WHERE d.kind = 'b' AND d.id = ANY(p_brand_ids) AND d.anchor_key = a.anchor_key)
     OR EXISTS (SELECT 1 FROM public.venue_public_view v
                WHERE v.brand_id = ANY(p_brand_ids)
                  AND (v.city = a.city_name OR (v.lat IS NOT NULL AND v.lng IS NOT NULL AND
                    6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
                      pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lat - a.lat) / 2.0), 2) +
                      pg_catalog.cos(pg_catalog.radians(a.lat)) * pg_catalog.cos(pg_catalog.radians(v.lat)) *
                      pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lng - a.lng) / 2.0), 2)))
                      <= public.issue_4943_discover_cover_km(100) + 3)))
  ON CONFLICT (anchor_key) DO UPDATE SET priority = 0;
END;
$function$;

-- ── 5. The superset payload ──────────────────────────────────────────────────

-- The place facts discover_v2_event_base tests: e.city = ANY(names), the
-- (address-rounded) point within 50 km geodesic, or online.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_event_geo(
  p_city text, p_theme jsonb, p_geo point, p_online boolean
)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'n', CASE WHEN p_city IS NOT NULL THEN jsonb_build_array(p_city) END,
    'g', CASE WHEN p_geo IS NOT NULL THEN jsonb_build_array(
      public.issue_4420_stop_coordinate(p_theme, p_geo[1]), public.issue_4420_stop_coordinate(p_theme, p_geo[0])) END,
    'r', public.discover_v2_radius_km('events'),
    'o', CASE WHEN p_online IS TRUE AND lower(btrim(COALESCE(p_theme->'business_event'->>'format', ''),
      E' \t\n\r\f\v' || chr(160))) = 'online' THEN true END));
$function$;

-- A raw point for a distance (city context). A withheld address is published
-- rounded to 0.1 degree with its error bound (u km), never exactly.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_point(p_theme jsonb, p_geo point)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT CASE
    WHEN p_geo IS NULL THEN NULL
    WHEN public.issue_2489_address_withheld(p_theme) THEN jsonb_build_object(
      'g', jsonb_build_array(round(p_geo[1]::numeric, 1)::float8, round(p_geo[0]::numeric, 1)::float8), 'u', 8)
    ELSE jsonb_build_object('g', jsonb_build_array(p_geo[1], p_geo[0]))
  END;
$function$;

-- The experiences pool place facts: the first stop's city and every located
-- stop (address-rounded), 50 km haversine.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_experience_geo(p_event_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'n', (SELECT CASE WHEN s.city IS NOT NULL THEN jsonb_build_array(s.city) END
          FROM public.experience_stops s WHERE s.event_id = p_event_id ORDER BY s.stop_order, s.id LIMIT 1),
    'h', (SELECT jsonb_agg(jsonb_build_array(public.issue_3281_stop_coordinate(s.address_visibility, s.lat),
                 public.issue_3281_stop_coordinate(s.address_visibility, s.lng)) ORDER BY s.stop_order, s.id)
          FROM public.experience_stops s WHERE s.event_id = p_event_id AND s.lat IS NOT NULL AND s.lng IS NOT NULL),
    'r', public.discover_v2_radius_km('experiences')));
$function$;

-- Events: discover_v2_event_base over the cover radius, each row with its
-- place facts ("geo").
CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload_events(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET "TimeZone" = 'UTC' AS $function$
DECLARE
  v_names text[] := ARRAY[p_name];
  v_events jsonb;
  v_now timestamptz := pg_catalog.now();
BEGIN
  WITH base AS MATERIALIZED (
    SELECT b.row, (b.row->>'id')::uuid AS event_id
    FROM public.discover_v2_event_base(v_names, v_now, NULL, NULL, NULL, NULL,
      p_lng, p_lat, public.issue_4943_discover_cover_km(public.discover_v2_radius_km('events'))) AS b(row)
  ), listable AS MATERIALIZED (
    SELECT b.event_id, ed.id AS date_id, ed.start_at, ed.end_at, ed.timezone,
      pg_catalog.row_number() OVER (PARTITION BY b.event_id ORDER BY ed.start_at, ed.id) AS n
    FROM base b
    JOIN public.event_dates ed ON ed.event_id = b.event_id
    WHERE ed.end_at >= v_now AND ed.start_at >= v_now
      AND ed.start_at < v_now + interval '121 days'
      AND EXISTS (SELECT 1 FROM public.issue_3281_explorer_date_listable_rows(b.event_id, ed.id))
  ), kept AS (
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
    'coveredUntil', CASE WHEN EXISTS (SELECT 1 FROM listable l WHERE l.event_id = b.event_id AND l.n > COALESCE(p.kept_n, 0))
      THEN to_jsonb(CASE WHEN p.kept_n >= 60 OR p.last_start >= v_now + interval '9 days' THEN p.last_start
                         ELSE v_now + interval '9 days' END) END,
    'geo', public.issue_4943_discover_event_geo(e.city, e.theme, e.location_geo, e.is_online)
  ) ORDER BY b.event_id), '[]'::jsonb)
  INTO v_events
  FROM base b
  JOIN public.events e ON e.id = b.event_id
  LEFT JOIN priced p ON p.event_id = b.event_id;

  RETURN jsonb_build_object(
    'cityKey', public.discover_v2_city_key(p_name, p_country, p_lat, p_lng),
    'venuesKind', public.issue_4490_flag_on('VENUE_DISCOVER'),
    'staysEnabled', COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'STAY_PUBLIC_PAGES'), false),
    'events', v_events);
END;
$function$;

-- Trips (by country, as before), experiences and venues over the cover radius.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload_kinds(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET "TimeZone" = 'UTC' AS $function$
DECLARE
  v_names text[] := ARRAY[p_name];
  v_now timestamptz := pg_catalog.now();
  v_cover double precision := public.issue_4943_discover_cover_km(50);
  v_trips jsonb;
  v_meta jsonb;
  v_experiences jsonb;
  v_venues jsonb := NULL;
BEGIN
  -- discover_v2_items('trips') with only _countryCode, no window, no paging.
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', e.id, 'slug', e.slug,
      'brand', jsonb_build_object('id', e.brand_id, 'slug', b.slug, 'name', b.name, 'photoUrl', b.profile_photo_url),
      'title', e.title, 'coverUrl', e.cover_media_url, 'coverType', e.cover_media_type,
      'timezone', e.timezone, 'currency', e.currency,
      'destination', e.destination_place_key, 'leavingFrom', e.departure_place_key,
      'destinationText', e.destination_text,
      'startsAtUtc', to_jsonb(ed.start_at), 'endsAtUtc', to_jsonb(ed.end_at),
      'bookingDeadline', to_jsonb(e.booking_deadline),
      'listMinor', public.discover_v2_from_price_minor(e.id),
      'saleMinor', display.display_sale_price_cents, 'saleEndsAt', to_jsonb(display.display_sale_ends_at)
    ) ORDER BY ed.start_at, e.id), '[]'::jsonb)
  INTO v_trips
  FROM public.events e JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL
  JOIN public.event_dates ed ON ed.event_id = e.id AND ed.is_master IS TRUE AND ed.end_at >= v_now
  CROSS JOIN LATERAL public.issue_3872_event_display_prices(e.id) display
  WHERE public.issue_4174_explorer_brand_visible(e.brand_id)
    AND e.event_type = 'trip' AND e.visibility = 'public' AND e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL
    AND COALESCE(e.bookings_closed, false) = false AND (e.booking_deadline IS NULL OR e.booking_deadline >= v_now)
    AND EXISTS (SELECT 1 FROM public.trip_pricing_tiers tpt JOIN public.ticket_types tt ON tt.id = tpt.ticket_type_id
      WHERE tpt.event_id = e.id AND tt.deleted_at IS NULL AND COALESCE(tt.is_hidden, false) = false)
    AND (NULLIF(p_country, '') IS NULL
      OR upper(COALESCE(e.departure_country_code::text, b.country_code)) = upper(p_country));

  v_meta := COALESCE(public.discover_v2_items('trips', v_names, p_lat, p_lng, public.discover_v2_radius_km('trips'),
    'UTC', jsonb_build_object('_countryCode', to_jsonb(p_country)), 0, 1) -> 'facetOptions', '{}'::jsonb);

  -- The experiences pool over the cover radius; the edge applies the 50 km.
  WITH pool AS MATERIALIZED (
    SELECT e.id, e.slug, e.brand_id, e.title, e.cover_media_url, e.cover_media_type, e.timezone, e.currency,
      e.experience_intents, b.slug AS brand_slug, b.name AS brand_name, b.profile_photo_url
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL
    WHERE public.issue_4174_explorer_brand_visible(e.brand_id)
      AND e.event_type = 'experience' AND e.visibility = 'public' AND e.status = 'scheduled'
      AND e.published_at IS NOT NULL AND e.deleted_at IS NULL
      AND pg_catalog.cardinality(e.experience_intents) > 0
      AND NOT public.issue_1931_event_ordinary_read_blocked(e.id)
      AND (
        EXISTS (SELECT 1 FROM public.experience_stops s WHERE s.event_id = e.id AND s.lat IS NOT NULL AND s.lng IS NOT NULL
          AND 6371.0*2.0*asin(sqrt(power(sin(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lat)-p_lat)/2.0),2)+
            cos(radians(p_lat))*cos(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lat)))*power(sin(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lng)-p_lng)/2.0),2)))
            <= v_cover)
        OR (SELECT s.city FROM public.experience_stops s WHERE s.event_id = e.id ORDER BY s.stop_order, s.id LIMIT 1) = ANY(v_names)
      )
  ), bookable AS MATERIALIZED (
    SELECT x.id AS event_id, ed.id AS date_id, ed.start_at, ed.end_at, ed.timezone,
      pg_catalog.row_number() OVER (PARTITION BY x.id ORDER BY ed.start_at, ed.id) AS n
    FROM pool x JOIN public.event_dates ed ON ed.event_id = x.id
    WHERE ed.end_at > v_now AND ed.cancelled_at IS NULL AND ed.start_at >= v_now
      AND ed.start_at < v_now + interval '121 days'
      AND EXISTS (SELECT 1 FROM public.issue_3281_experience_date_bookable_ticket_types(x.id, ed.id))
  ), kept AS (
    SELECT k.* FROM bookable k WHERE (k.start_at < v_now + interval '9 days' AND k.n <= 60) OR k.n = 1
  ), priced AS (
    SELECT k.event_id,
      pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
        to_jsonb(k.start_at), to_jsonb(k.end_at), k.timezone,
        p.display_price_cents, p.display_sale_price_cents, to_jsonb(p.display_sale_ends_at), p.has_free
      ) ORDER BY k.start_at, k.date_id) AS dates,
      pg_catalog.max(k.n) AS kept_n, pg_catalog.max(k.start_at) AS last_start
    FROM kept k
    CROSS JOIN LATERAL public.issue_3281_discover_card_prices(k.event_id, k.date_id, true, true) p
    GROUP BY k.event_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', x.id, 'slug', x.slug,
      'brand', jsonb_build_object('id', x.brand_id, 'slug', x.brand_slug, 'name', x.brand_name, 'photoUrl', x.profile_photo_url),
      'title', x.title, 'coverUrl', x.cover_media_url, 'coverType', x.cover_media_type,
      'timezone', x.timezone, 'currency', x.currency,
      'intents', to_jsonb(x.experience_intents),
      'canCollect', public.pg_brand_can_collect(x.brand_id),
      'firstPlace', (SELECT cs.place_name FROM public.experience_stops cs WHERE cs.event_id = x.id ORDER BY cs.stop_order LIMIT 1),
      'stops', (SELECT pg_catalog.count(*) FROM public.experience_stops cs WHERE cs.event_id = x.id),
      'dates', COALESCE(p.dates, '[]'::jsonb),
      'more', EXISTS (SELECT 1 FROM bookable l WHERE l.event_id = x.id AND l.n > COALESCE(p.kept_n, 0)),
      'coveredUntil', CASE WHEN EXISTS (SELECT 1 FROM bookable l WHERE l.event_id = x.id AND l.n > COALESCE(p.kept_n, 0))
        THEN to_jsonb(CASE WHEN p.kept_n >= 60 OR p.last_start >= v_now + interval '9 days' THEN p.last_start
                           ELSE v_now + interval '9 days' END) END,
      'geo', public.issue_4943_discover_experience_geo(x.id)
    ) ORDER BY x.id), '[]'::jsonb)
  INTO v_experiences
  FROM pool x LEFT JOIN priced p ON p.event_id = x.id;

  -- Venues: issue_4490_discover_venue_candidates' scope over the cover radius,
  -- before its Stays exclusion (the edge applies it with the person's Stays).
  IF public.issue_4490_flag_on('VENUE_DISCOVER') THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'venueId', v.id,
        'brand', jsonb_build_object('id', v.brand_id, 'slug', v.brand_slug, 'name', v.brand_name, 'photoUrl', NULL),
        'venueSlug', v.slug, 'venueName', v.name, 'venueType', v.venue_category, 'city', v.city,
        'createdAt', to_jsonb(v.created_at), 'timezone', v.iana_timezone, 'currency', v.default_currency::text,
        'coverUrl', COALESCE(v.cover_media_url, v.pool_photo_urls[1]), 'coverType', COALESCE(v.cover_media_type, 'image'),
        'coverHue', v.cover_hue, 'facts', public.issue_4490_venue_card_facts(v.id),
        'stayLive', v.venue_category = 'stay' AND EXISTS (
          SELECT 1 FROM public.stay_settings st
          JOIN public.stay_offerings room ON room.venue_id = st.venue_id AND room.brand_id = st.brand_id
            AND room.kind = 'room' AND room.status = 'live'
          WHERE st.venue_id = v.id AND st.brand_id = v.brand_id AND st.booking_state = 'active'),
        'geo', jsonb_strip_nulls(jsonb_build_object(
          'n', CASE WHEN v.city IS NOT NULL THEN jsonb_build_array(v.city) END,
          'h', CASE WHEN v.lat IS NOT NULL AND v.lng IS NOT NULL THEN jsonb_build_array(jsonb_build_array(v.lat, v.lng)) END,
          'r', public.discover_v2_radius_km('venues')))
      ) ORDER BY v.id), '[]'::jsonb)
    INTO v_venues
    FROM public.venue_public_view v
    WHERE v.venue_category IS NOT NULL
      AND (v.city = ANY(v_names) OR (v.lat IS NOT NULL AND v.lng IS NOT NULL AND
        6371.0*2.0*asin(sqrt(power(sin(radians(v.lat-p_lat)/2.0),2)+cos(radians(p_lat))*cos(radians(v.lat))*power(sin(radians(v.lng-p_lng)/2.0),2)))
          <= v_cover))
      AND public.issue_4174_explorer_brand_visible(v.brand_id)
      AND public.issue_4490_venue_is_bookable(v.id);
  END IF;

  RETURN jsonb_build_object('trips', v_trips, 'tripMeta', v_meta, 'experiences', v_experiences,
    'venues', v_venues, 'venueChipKeys', to_jsonb(public.issue_4490_venue_type_chip_keys()));
END;
$function$;

-- Stays: answers only (per room row: bookable for 1-8 guests with no
-- check-in, tonight, tomorrow, the weekend), over the cover radius.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload_stays(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' SET "TimeZone" = 'UTC' AS $function$
  WITH rooms AS (
    SELECT venue.id AS venue_id, venue.brand_id, venue.brand_slug, venue.brand_name, venue.slug AS venue_slug,
      venue.name AS venue_name, venue.city, venue.lat, venue.lng, venue.cover_media_url, venue.cover_media_type,
      venue.default_currency, venue.created_at, settings.property_kind, settings.timezone,
      offering.id AS offering_id, offering.min_guests, offering.max_guests, price.amount_minor,
      media.storage_object_name AS cover_path
    FROM public.venue_public_view venue
    JOIN public.stay_settings settings ON settings.venue_id = venue.id AND settings.brand_id = venue.brand_id
      AND settings.booking_state = 'active'
    JOIN public.stay_offerings offering ON offering.venue_id = venue.id AND offering.brand_id = venue.brand_id
      AND offering.kind = 'room' AND offering.status = 'live'
    JOIN public.stay_price_versions price ON price.offering_id = offering.id AND price.brand_id = venue.brand_id
      AND price.venue_id = venue.id AND price.effective_to IS NULL AND price.pricing_unit = 'room_night'
      AND price.currency_code::text = venue.default_currency
    JOIN public.stay_policy_versions policy ON policy.offering_id = offering.id AND policy.brand_id = venue.brand_id
      AND policy.venue_id = venue.id AND policy.effective_to IS NULL
    JOIN public.stay_offering_media media ON media.offering_id = offering.id AND media.brand_id = venue.brand_id
      AND media.venue_id = venue.id AND media.is_cover AND media.status = 'ready'
    WHERE public.issue_4174_explorer_brand_visible(venue.brand_id)
      AND venue.venue_category = 'stay' AND settings.property_kind IS NOT NULL
      AND COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'STAY_PUBLIC_PAGES'), false)
      AND (venue.city = p_name OR (venue.lat IS NOT NULL AND venue.lng IS NOT NULL AND
        6371.0*2.0*asin(sqrt(power(sin(radians(venue.lat-p_lat)/2.0),2)+cos(radians(p_lat))*cos(radians(venue.lat))*power(sin(radians(venue.lng-p_lng)/2.0),2)))
          <= public.issue_4943_discover_cover_km(public.discover_v2_radius_km('stays'))))
  ), answers AS (
    SELECT r.venue_id, r.offering_id, w.check_in_key,
      pg_catalog.string_agg(CASE WHEN
          r.min_guests * greatest(1, ceil(g::numeric / greatest(r.max_guests, 1)))::integer <= g
          AND r.max_guests * greatest(1, ceil(g::numeric / greatest(r.max_guests, 1)))::integer >= g
          AND public.discover_v2_stay_room_available(r.offering_id, w.check_in, w.check_out,
                greatest(1, ceil(g::numeric / greatest(r.max_guests, 1)))::integer)
        THEN '1' ELSE '0' END, '' ORDER BY g) AS bits
    FROM rooms r
    CROSS JOIN LATERAL (
      SELECT 'none'::text AS check_in_key, NULL::date AS check_in, NULL::date AS check_out
      UNION ALL
      SELECT k, (lower(public.discover_v2_window('checkin_' || k, r.timezone, pg_catalog.now())) AT TIME ZONE r.timezone)::date,
                (upper(public.discover_v2_window('checkin_' || k, r.timezone, pg_catalog.now())) AT TIME ZONE r.timezone)::date
      FROM unnest(ARRAY['tonight', 'tomorrow', 'weekend']) k
    ) w
    CROSS JOIN generate_series(1, 8) g
    GROUP BY r.venue_id, r.offering_id, w.check_in_key
  )
  SELECT CASE WHEN NOT COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'STAY_PUBLIC_PAGES'), false)
    THEN jsonb_build_object('stays', NULL)
    ELSE jsonb_build_object('stays', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'venueId', r.venue_id,
      'brand', jsonb_build_object('id', r.brand_id, 'slug', r.brand_slug, 'name', r.brand_name, 'photoUrl', NULL),
      'venueSlug', r.venue_slug, 'venueName', r.venue_name, 'city', r.city,
      'coverMediaUrl', r.cover_media_url, 'coverMediaType', r.cover_media_type, 'currency', r.default_currency,
      'createdAt', to_jsonb(r.created_at), 'propertyKind', r.property_kind, 'timezone', r.timezone,
      'offeringId', r.offering_id, 'amountMinor', r.amount_minor, 'coverPath', r.cover_path,
      'available', (SELECT pg_catalog.jsonb_object_agg(a.check_in_key, a.bits) FROM answers a
                    WHERE a.venue_id = r.venue_id AND a.offering_id = r.offering_id),
      'geo', jsonb_strip_nulls(jsonb_build_object(
        'n', CASE WHEN r.city IS NOT NULL THEN jsonb_build_array(r.city) END,
        'h', CASE WHEN r.lat IS NOT NULL AND r.lng IS NOT NULL THEN jsonb_build_array(jsonb_build_array(r.lat, r.lng)) END,
        'r', public.discover_v2_radius_km('stays')))
    ) ORDER BY r.venue_id, r.offering_id) FROM rooms r), '[]'::jsonb))
  END;
$function$;

-- The city context's candidates (discover_v2_city_context raw_candidates for
-- events, experiences, trips and stays; venues come from the venues section)
-- over the cover radius, each with its place facts ("m") and, for events and
-- trips, the point its distance is measured from ("d").
CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload_context(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' SET "TimeZone" = 'UTC' AS $function$
  WITH raw AS (
    SELECT 'event'::text AS k, e.id AS i, e.timezone AS tz, e.currency AS cur,
      public.issue_4943_discover_event_geo(e.city, e.theme, e.location_geo, e.is_online) AS m,
      public.issue_4943_discover_point(e.theme, e.location_geo) AS d
    FROM public.discover_v2_event_base(ARRAY[p_name], pg_catalog.now(), pg_catalog.now() + interval '120 days',
      NULL, NULL, NULL, p_lng, p_lat, public.issue_4943_discover_cover_km(public.discover_v2_radius_km('events'))) AS eb(row)
    JOIN public.events e ON e.id = (eb.row->>'id')::uuid

    UNION ALL

    SELECT 'experience', e.id, e.timezone, e.currency, public.issue_4943_discover_experience_geo(e.id), NULL
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL
    WHERE public.issue_4174_explorer_brand_visible(e.brand_id)
      AND e.event_type = 'experience' AND e.visibility = 'public' AND e.status = 'scheduled'
      AND e.published_at IS NOT NULL AND e.deleted_at IS NULL AND cardinality(e.experience_intents) > 0
      AND NOT public.issue_1931_event_ordinary_read_blocked(e.id)
      AND EXISTS (SELECT 1 FROM public.event_dates ed WHERE ed.event_id = e.id
        AND ed.end_at > now() AND ed.cancelled_at IS NULL
        AND ed.start_at >= now() AND ed.start_at < now() + interval '120 days'
        AND EXISTS (SELECT 1 FROM public.issue_3281_experience_date_bookable_ticket_types(e.id, ed.id)))
      AND (NOT EXISTS (SELECT 1 FROM public.ticket_types tt WHERE tt.event_id = e.id AND tt.available_online IS TRUE
            AND tt.deleted_at IS NULL AND tt.is_hidden IS NOT TRUE AND tt.is_disabled IS NOT TRUE AND tt.price_cents > 0)
        OR public.pg_brand_can_collect(e.brand_id))
      AND (EXISTS (SELECT 1 FROM public.experience_stops s WHERE s.event_id = e.id AND s.lat IS NOT NULL AND s.lng IS NOT NULL
            AND 6371.0*2.0*asin(sqrt(power(sin(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lat)-p_lat)/2.0),2)+
              cos(radians(p_lat))*cos(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lat)))*power(sin(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lng)-p_lng)/2.0),2)))
              <= public.issue_4943_discover_cover_km(public.discover_v2_radius_km('experiences')))
        OR (SELECT s.city FROM public.experience_stops s WHERE s.event_id = e.id ORDER BY s.stop_order, s.id LIMIT 1) = p_name)

    UNION ALL

    SELECT 'trip', e.id, e.timezone, e.currency,
      jsonb_strip_nulls(jsonb_build_object(
        'n', (SELECT jsonb_agg(x) FROM unnest(ARRAY[e.destination_city, e.departure_city]) x WHERE x IS NOT NULL),
        'r', public.discover_v2_radius_km('trips')) || COALESCE(public.issue_4943_discover_point(e.theme, e.location_geo), '{}'::jsonb)),
      public.issue_4943_discover_point(e.theme, e.location_geo)
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL
    WHERE public.issue_4174_explorer_brand_visible(e.brand_id)
      AND e.event_type = 'trip' AND e.visibility = 'public' AND e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL
      AND COALESCE(e.bookings_closed, false) = false AND (e.booking_deadline IS NULL OR e.booking_deadline >= now())
      AND EXISTS (SELECT 1 FROM public.event_dates ed WHERE ed.event_id = e.id AND ed.is_master IS TRUE AND ed.end_at >= now())
      AND EXISTS (SELECT 1 FROM public.trip_pricing_tiers tpt JOIN public.ticket_types tt ON tt.id = tpt.ticket_type_id
        WHERE tpt.event_id = e.id AND tt.deleted_at IS NULL AND COALESCE(tt.is_hidden, false) = false)
      AND (e.destination_city = p_name OR e.departure_city = p_name
        OR (e.location_geo IS NOT NULL AND public.ST_DWithin(
          public.ST_SetSRID(e.location_geo::public.geometry, 4326)::public.geography,
          public.ST_SetSRID(public.ST_MakePoint(p_lng, p_lat), 4326)::public.geography,
          public.issue_4943_discover_cover_km(public.discover_v2_radius_km('trips')) * 1000)))

    UNION ALL

    SELECT 'stay', venue.id, settings.timezone, venue.default_currency,
      jsonb_strip_nulls(jsonb_build_object(
        'n', CASE WHEN venue.city IS NOT NULL THEN jsonb_build_array(venue.city) END,
        'h', CASE WHEN venue.lat IS NOT NULL AND venue.lng IS NOT NULL THEN jsonb_build_array(jsonb_build_array(venue.lat, venue.lng)) END,
        'r', public.discover_v2_radius_km('stays'))),
      NULL
    FROM public.venue_public_view venue
    JOIN public.stay_settings settings ON settings.venue_id = venue.id AND settings.brand_id = venue.brand_id
      AND settings.booking_state = 'active'
    JOIN public.stay_offerings offering ON offering.venue_id = venue.id AND offering.brand_id = venue.brand_id
      AND offering.kind = 'room' AND offering.status = 'live'
    WHERE public.issue_4174_explorer_brand_visible(venue.brand_id)
      AND venue.venue_category = 'stay'
      AND COALESCE((SELECT is_enabled FROM public.feature_flags WHERE flag_key = 'STAY_PUBLIC_PAGES'), false)
      AND (venue.city = p_name OR (venue.lat IS NOT NULL AND venue.lng IS NOT NULL
        AND 6371.0*2.0*asin(sqrt(power(sin(radians(venue.lat-p_lat)/2.0),2)+
          cos(radians(p_lat))*cos(radians(venue.lat))*power(sin(radians(venue.lng-p_lng)/2.0),2)))
          <= public.issue_4943_discover_cover_km(public.discover_v2_radius_km('stays'))))
      AND public.discover_v2_stay_room_available(offering.id, NULL, NULL, 1)
  )
  SELECT jsonb_build_object('ctx', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'k', r.k, 'i', r.i, 'tz', r.tz, 'cur', r.cur, 'm', r.m, 'd', r.d)) ORDER BY r.k, r.i, r.tz, r.cur), '[]'::jsonb))
  FROM (SELECT DISTINCT k, i, tz, cur, m, d FROM raw) r;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' SET "TimeZone" = 'UTC' AS $function$
  SELECT public.issue_4943_discover_payload_events(p_name, p_country, p_lat, p_lng)
      || public.issue_4943_discover_payload_kinds(p_name, p_country, p_lat, p_lng)
      || public.issue_4943_discover_payload_stays(p_name, p_country, p_lat, p_lng)
      || public.issue_4943_discover_payload_context(p_name, p_country, p_lat, p_lng)
      || jsonb_build_object('city', jsonb_build_object('lat', p_lat, 'lng', p_lng,
           'reachKm', public.issue_4943_discover_reach_km()));
$function$;

-- ── 6. Time boundaries ───────────────────────────────────────────────────────

-- The first moment the snapshot can change with no write: sale and discount
-- windows, card sale ends, trip deadlines, venue facts' clock changes, stay
-- holds on this city's rooms expiring, and local midnight in every time zone
-- the city context can pick. Ticket checkout holds are NOT a boundary: a hold
-- expiring is found by the next tick's watermark like any other change, so a
-- rush of short holds does not keep expiring the snapshot.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_next_boundary(p_payload jsonb, p_country text)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  WITH items AS (
    SELECT (e->>'id')::uuid AS id, (e #>> '{brand,id}')::uuid AS brand_id, e
    FROM jsonb_array_elements(COALESCE(p_payload->'events', '[]'::jsonb)
      || COALESCE(p_payload->'experiences', '[]'::jsonb) || COALESCE(p_payload->'trips', '[]'::jsonb)) e
  ), venues AS (
    SELECT (v->>'venueId')::uuid AS id, v FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p_payload->'venues') = 'array' THEN p_payload->'venues' ELSE '[]'::jsonb END) v
  ), offerings AS (
    SELECT (x->>'offeringId')::uuid AS id FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p_payload->'stays') = 'array' THEN p_payload->'stays' ELSE '[]'::jsonb END) x
  ), tz AS (
    SELECT c->>'tz' AS name FROM jsonb_array_elements(COALESCE(p_payload->'ctx', '[]'::jsonb)) c
    WHERE NULLIF(c->>'tz', '') IS NOT NULL
    UNION SELECT v->>'timezone' FROM venues WHERE NULLIF(v->>'timezone', '') IS NOT NULL
    UNION SELECT 'UTC'
  ), moments AS (
    SELECT t.sale_start_at AS m FROM public.ticket_types t JOIN items ON items.id = t.event_id
    UNION ALL SELECT t.sale_end_at FROM public.ticket_types t JOIN items ON items.id = t.event_id
    UNION ALL SELECT d.starts_at FROM public.brand_discounts d WHERE d.brand_id IN (SELECT brand_id FROM items)
    UNION ALL SELECT d.ends_at FROM public.brand_discounts d WHERE d.brand_id IN (SELECT brand_id FROM items)
    UNION ALL SELECT (x->>6)::timestamptz FROM jsonb_array_elements(COALESCE(p_payload->'events', '[]'::jsonb)) e,
      jsonb_array_elements(e->'dates') x WHERE x->>6 IS NOT NULL
    UNION ALL SELECT (x->>5)::timestamptz FROM jsonb_array_elements(COALESCE(p_payload->'experiences', '[]'::jsonb)) e,
      jsonb_array_elements(e->'dates') x WHERE x->>5 IS NOT NULL
    UNION ALL SELECT (e->>'saleEndsAt')::timestamptz FROM jsonb_array_elements(COALESCE(p_payload->'trips', '[]'::jsonb)) e
      WHERE e->>'saleEndsAt' IS NOT NULL
    UNION ALL SELECT e.booking_deadline FROM public.events e
      WHERE e.event_type = 'trip' AND e.deleted_at IS NULL AND e.booking_deadline IS NOT NULL
    UNION ALL SELECT h.expires_at FROM public.stay_inventory_holds h
      WHERE h.expires_at > pg_catalog.now()
        AND EXISTS (SELECT 1 FROM public.stay_inventory_hold_slices sl JOIN offerings o ON o.id = sl.offering_id
                    WHERE sl.hold_id = h.id)
    UNION ALL SELECT d.start_at FROM public.events e JOIN public.event_dates d ON d.event_id = e.id
      WHERE e.venue_id IN (SELECT id FROM venues)
    UNION ALL SELECT d.end_at FROM public.events e JOIN public.event_dates d ON d.event_id = e.id
      WHERE e.venue_id IN (SELECT id FROM venues)
    UNION ALL SELECT ((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE (v #>> '{facts,timezone}')) + interval '5 hours'
        + CASE WHEN (pg_catalog.now() AT TIME ZONE (v #>> '{facts,timezone}'))::time >= time '05:00' THEN interval '1 day' ELSE interval '0' END)
        AT TIME ZONE (v #>> '{facts,timezone}'))
      FROM venues WHERE v #>> '{facts,timezone}' IS NOT NULL
    UNION ALL SELECT ((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE (x->>'timezone')) + interval '1 day') AT TIME ZONE (x->>'timezone'))
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->'stays') = 'array' THEN p_payload->'stays' ELSE '[]'::jsonb END) x
      WHERE x->>'timezone' IS NOT NULL
    UNION ALL SELECT s.created_at + interval '2 days' FROM public.venue_membership_subscriptions s
      JOIN public.venue_membership_plans p ON p.id = s.plan_id JOIN public.stay_offerings o ON o.id = p.offering_id
      WHERE s.status = 'pending' AND o.venue_id IN (SELECT id FROM venues)
    UNION ALL SELECT ((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE tz.name) + interval '1 day') AT TIME ZONE tz.name) FROM tz
  )
  SELECT pg_catalog.min(m) FROM moments WHERE m > pg_catalog.now();
$function$;

-- Each stay check-in's notice cut-off.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_stay_notice_boundaries(p_payload jsonb)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT pg_catalog.min(m) FROM (
    SELECT ((lower(public.discover_v2_window('checkin_' || k, st.timezone, pg_catalog.now())) AT TIME ZONE st.timezone)::date::timestamp
              + st.check_in_time) AT TIME ZONE st.timezone
           - pg_catalog.make_interval(mins => o.min_notice_minutes) AS m
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->'stays') = 'array' THEN p_payload->'stays' ELSE '[]'::jsonb END) x
    JOIN public.stay_offerings o ON o.id = (x->>'offeringId')::uuid
    JOIN public.stay_settings st ON st.venue_id = o.venue_id
    CROSS JOIN unnest(ARRAY['tonight', 'tomorrow', 'weekend']) k
  ) q WHERE m > pg_catalog.now();
$function$;

-- ── 7. Dependencies and change detection ─────────────────────────────────────

-- Everything a city snapshot can depend on among the high-write tables:
-- every event that could be listed there (any kind, before the buyable and
-- bookable rules), their brands, the venues and stay offerings in cover, and
-- their membership plans.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_refresh_deps(
  p_anchor_key text, p_name text, p_lat double precision, p_lng double precision, p_payload jsonb
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  DELETE FROM public.serving_discover_deps WHERE anchor_key = p_anchor_key;
  WITH ev AS (
    SELECT e.id, e.brand_id FROM public.events e
    WHERE e.deleted_at IS NULL AND e.status IN ('scheduled', 'live')
      AND (e.event_type IN ('trip', 'experience') OR e.is_online IS TRUE OR e.city = p_name
        OR (e.location_geo IS NOT NULL AND 6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[1] - p_lat) / 2.0), 2) +
           pg_catalog.cos(pg_catalog.radians(p_lat)) * pg_catalog.cos(pg_catalog.radians((e.location_geo)[1])) *
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[0] - p_lng) / 2.0), 2)))
           <= public.issue_4943_discover_cover_km(50) + 3)
        OR e.venue_id IN (SELECT (v->>'venueId')::uuid FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(p_payload->'venues') = 'array' THEN p_payload->'venues' ELSE '[]'::jsonb END) v))
  ), venues AS (
    SELECT v.id, v.brand_id FROM public.venue_public_view v
    WHERE v.city = p_name OR (v.lat IS NOT NULL AND v.lng IS NOT NULL AND
      6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lat - p_lat) / 2.0), 2) +
        pg_catalog.cos(pg_catalog.radians(p_lat)) * pg_catalog.cos(pg_catalog.radians(v.lat)) *
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lng - p_lng) / 2.0), 2)))
        <= public.issue_4943_discover_cover_km(100) + 3)
  ), offerings AS (
    SELECT o.id FROM public.stay_offerings o JOIN venues v ON v.id = o.venue_id
  )
  INSERT INTO public.serving_discover_deps (kind, id, anchor_key)
  SELECT DISTINCT x.kind, x.id, p_anchor_key FROM (
    SELECT 'e'::"char" AS kind, id FROM ev
    UNION ALL SELECT 'b', brand_id FROM ev WHERE brand_id IS NOT NULL
    UNION ALL SELECT 'b', brand_id FROM venues WHERE brand_id IS NOT NULL
    UNION ALL SELECT 'o', id FROM offerings
    UNION ALL SELECT 'p', p.id FROM public.venue_membership_plans p JOIN offerings o ON o.id = p.offering_id
  ) x;
END;
$function$;

-- The keys whose high-write rows changed in [p_since, p_until], from indexed
-- range reads only (no counting): checkout holds placed, changed or expiring
-- (and the brands whose limited-use discounts a checkout uses), orders (their
-- lines and tickets change with them), ticket types, dates, events,
-- discounts, stay holds placed, changed or expiring, memberships, and the
-- brands of changed account owners.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_changed_keys(p_since timestamptz, p_until timestamptz)
RETURNS TABLE (kind "char", id uuid, at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT 'e'::"char", s.event_id, pg_catalog.max(s.updated_at) FROM public.ticket_checkout_sessions s
    WHERE s.updated_at >= p_since GROUP BY s.event_id
  UNION ALL
  SELECT 'e', s.event_id, pg_catalog.max(s.expires_at) FROM public.ticket_checkout_sessions s
    WHERE s.expires_at >= p_since AND s.expires_at <= p_until GROUP BY s.event_id
  UNION ALL
  SELECT 'b', x.brand_id, x.at FROM (
    SELECT s.brand_id, pg_catalog.max(s.updated_at) AS at FROM public.ticket_checkout_sessions s
    WHERE s.updated_at >= p_since GROUP BY s.brand_id) x
  WHERE EXISTS (SELECT 1 FROM public.brand_discounts d WHERE d.brand_id = x.brand_id AND d.deleted_at IS NULL
    AND (d.max_total_uses IS NOT NULL OR d.ends_after_count IS NOT NULL OR d.max_uses_per_buyer IS NOT NULL))
  UNION ALL
  SELECT 'e', o.event_id, pg_catalog.max(o.updated_at) FROM public.orders o
    WHERE o.updated_at >= p_since GROUP BY o.event_id
  UNION ALL
  SELECT 'e', t.event_id, pg_catalog.max(t.updated_at) FROM public.ticket_types t
    WHERE t.updated_at >= p_since GROUP BY t.event_id
  UNION ALL
  SELECT 'e', d.event_id, pg_catalog.max(d.updated_at) FROM public.event_dates d
    WHERE d.updated_at >= p_since GROUP BY d.event_id
  UNION ALL
  SELECT 'e', e.id, e.updated_at FROM public.events e WHERE e.updated_at >= p_since
  UNION ALL
  SELECT 'b', d.brand_id, pg_catalog.max(d.updated_at) FROM public.brand_discounts d
    WHERE d.updated_at >= p_since GROUP BY d.brand_id
  UNION ALL
  SELECT 'o', sl.offering_id, pg_catalog.max(h.at)
  FROM (
    SELECT h1.id, h1.updated_at AS at FROM public.stay_inventory_holds h1 WHERE h1.updated_at >= p_since
    UNION ALL
    SELECT h2.id, h2.expires_at FROM public.stay_inventory_holds h2 WHERE h2.expires_at >= p_since AND h2.expires_at <= p_until
  ) h JOIN public.stay_inventory_hold_slices sl ON sl.hold_id = h.id
  GROUP BY sl.offering_id
  UNION ALL
  SELECT 'p', s.plan_id, pg_catalog.max(s.updated_at) FROM public.venue_membership_subscriptions s
    WHERE s.updated_at >= p_since GROUP BY s.plan_id
  UNION ALL
  SELECT 'b', b.id, pg_catalog.max(p.updated_at) FROM public.profiles p JOIN public.brands b ON b.account_id = p.id
    WHERE p.updated_at >= p_since GROUP BY b.id
  UNION ALL
  SELECT 'b', b.id, pg_catalog.max(c.updated_at) FROM public.creator_accounts c JOIN public.brands b ON b.account_id = c.id
    WHERE c.updated_at >= p_since GROUP BY b.id;
$function$;

-- ── 8. Builder ───────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_build_discover_anchor(p_anchor_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_anchor public.serving_discover_anchors%ROWTYPE;
  v_payload jsonb;
  v_valid timestamptz;
BEGIN
  SELECT * INTO v_anchor FROM public.serving_discover_anchors WHERE anchor_key = p_anchor_key;
  IF NOT FOUND THEN RETURN false; END IF;
  v_payload := public.issue_4943_discover_payload(v_anchor.city_name, v_anchor.country_code, v_anchor.lat, v_anchor.lng);
  PERFORM public.issue_4943_discover_refresh_deps(p_anchor_key, v_anchor.city_name, v_anchor.lat, v_anchor.lng, v_payload);
  v_valid := LEAST(pg_catalog.now() + interval '10 minutes',
    COALESCE(public.issue_4943_discover_next_boundary(v_payload, v_anchor.country_code), 'infinity'::timestamptz),
    COALESCE(public.issue_4943_discover_stay_notice_boundaries(v_payload), 'infinity'::timestamptz));
  -- built_at is the tick's start (the payload's clock): a change stamped after
  -- it, or within the detection lag before it, makes the next tick rebuild.
  INSERT INTO public.serving_discover_snapshots AS s (anchor_key, version, payload, built_at, valid_until)
  VALUES (p_anchor_key, pg_catalog.nextval('public.serving_version_seq'), v_payload, pg_catalog.now(), v_valid)
  ON CONFLICT (anchor_key) DO UPDATE SET
    version = CASE WHEN s.payload IS DISTINCT FROM EXCLUDED.payload THEN EXCLUDED.version ELSE s.version END,
    payload = EXCLUDED.payload, built_at = EXCLUDED.built_at, valid_until = EXCLUDED.valid_until;
  INSERT INTO public.serving_changes (tag) VALUES ('discover:' || p_anchor_key);
  RETURN true;
END;
$function$;

-- One tick: sync the cities; find the keys changed since the last tick
-- (indexed watermark reads) and queue the cities that depend on them; resolve
-- the cold change log; queue unbuilt, expiring and aged cities; then build,
-- changed and unbuilt cities first, each city at most once, at most
-- p_max_builds cities within p_budget.
CREATE OR REPLACE FUNCTION public.issue_4943_build_discover(
  p_budget interval DEFAULT interval '15 seconds', p_max_builds integer DEFAULT 40
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_started timestamptz := pg_catalog.clock_timestamp();
  v_lag constant interval := interval '30 seconds';
  v_since timestamptz;
  v_until timestamptz;
  v_detect_ms numeric;
  v_key text;
  v_built integer := 0;
  v_moved integer := 0;
  v_max bigint;
  r record;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(4943002) THEN
    RETURN jsonb_build_object('skipped', 'locked');
  END IF;
  PERFORM public.issue_4943_discover_sync_cities();

  -- Watermark detection: rows changed since the previous tick (minus a lag
  -- for transactions that started before it and committed after).
  v_until := pg_catalog.clock_timestamp();
  SELECT (value->>'at')::timestamptz INTO v_since FROM public.serving_state WHERE key = 'discover_scan_from';
  v_since := COALESCE(v_since, v_until - interval '10 minutes');
  WITH changed AS (
    SELECT c.kind, c.id, pg_catalog.max(c.at) AS at
    FROM public.issue_4943_discover_changed_keys(v_since, v_until) c
    WHERE c.id IS NOT NULL GROUP BY c.kind, c.id
  ), hit AS (
    -- Priority 0 when a changed event is the city's own (its name, or within
    -- 50 km of the centre), 1 otherwise: under the cap, the city where the
    -- change happened is rebuilt first and the others in queue order.
    SELECT d.anchor_key, pg_catalog.bool_or(c.kind = 'e' AND EXISTS (
      SELECT 1 FROM public.events e JOIN public.serving_discover_anchors a ON a.anchor_key = d.anchor_key
      WHERE e.id = c.id AND (e.city = a.city_name OR (e.location_geo IS NOT NULL AND 6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[1] - a.lat) / 2.0), 2) +
        pg_catalog.cos(pg_catalog.radians(a.lat)) * pg_catalog.cos(pg_catalog.radians((e.location_geo)[1])) *
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[0] - a.lng) / 2.0), 2))) <= 50)))) AS own
    FROM changed c
    JOIN public.serving_discover_deps d ON d.kind = c.kind AND d.id = c.id
    JOIN public.serving_discover_snapshots s ON s.anchor_key = d.anchor_key
    WHERE c.at >= s.built_at - v_lag
    GROUP BY d.anchor_key
  ), ins AS (
    INSERT INTO public.serving_discover_queue AS q (anchor_key, priority)
    SELECT h.anchor_key, CASE WHEN h.own THEN 0 ELSE 1 END FROM hit h
    ON CONFLICT (anchor_key) DO UPDATE SET priority = LEAST(q.priority, EXCLUDED.priority)
    RETURNING 1
  )
  SELECT pg_catalog.count(*) INTO v_moved FROM ins;
  INSERT INTO public.serving_state (key, value, updated_at)
  VALUES ('discover_scan_from', jsonb_build_object('at', v_until - v_lag), pg_catalog.now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  v_detect_ms := round(extract(epoch FROM pg_catalog.clock_timestamp() - v_until)::numeric * 1000, 1);

  -- Cold-table change log → cities.
  SELECT pg_catalog.max(id) INTO v_max FROM public.serving_discover_changes;
  IF v_max IS NOT NULL THEN
    FOR r IN SELECT c.mode, array_agg(DISTINCT c.key) FILTER (WHERE c.key IS NOT NULL) AS keys
             FROM public.serving_discover_changes c WHERE c.id <= v_max GROUP BY c.mode LOOP
      PERFORM public.issue_4943_discover_enqueue_keys(r.mode, r.keys);
    END LOOP;
    DELETE FROM public.serving_discover_changes WHERE id <= v_max;
  END IF;

  INSERT INTO public.serving_discover_queue AS q (anchor_key, priority)
  SELECT a.anchor_key, CASE WHEN s.anchor_key IS NULL OR s.valid_until <= pg_catalog.now() + interval '1 minute' THEN 0 ELSE 2 END
  FROM public.serving_discover_anchors a
  LEFT JOIN public.serving_discover_snapshots s ON s.anchor_key = a.anchor_key
  WHERE s.anchor_key IS NULL OR s.valid_until <= pg_catalog.now() + interval '1 minute'
     OR s.built_at < pg_catalog.now() - interval '9 minutes'
  ON CONFLICT (anchor_key) DO UPDATE SET priority = LEAST(q.priority, EXCLUDED.priority);

  -- Build: each popped city once (nothing re-queues it inside this tick).
  LOOP
    EXIT WHEN v_built >= GREATEST(COALESCE(p_max_builds, 40), 1);
    EXIT WHEN v_built > 0 AND pg_catalog.clock_timestamp() - v_started > COALESCE(p_budget, interval '15 seconds');
    DELETE FROM public.serving_discover_queue q
    WHERE q.id = (SELECT q2.id FROM public.serving_discover_queue q2 ORDER BY q2.priority, q2.id LIMIT 1)
    RETURNING q.anchor_key INTO v_key;
    EXIT WHEN v_key IS NULL;
    PERFORM public.issue_4943_build_discover_anchor(v_key);
    v_built := v_built + 1;
    v_key := NULL;
  END LOOP;
  RETURN jsonb_build_object('built', v_built, 'moved', v_moved, 'detect_ms', v_detect_ms,
    'ms', round(extract(epoch FROM pg_catalog.clock_timestamp() - v_started)::numeric * 1000, 1),
    'queued_after', (SELECT pg_catalog.count(*) FROM public.serving_discover_queue));
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_build_serving_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  BEGIN
    PERFORM public.issue_4943_build_serving(300, interval '25 seconds');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('places_last_error', pg_catalog.jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM, 'at', pg_catalog.now()), pg_catalog.now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END;
  BEGIN
    PERFORM public.issue_4943_build_discover(interval '15 seconds', 40);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('discover_last_error', pg_catalog.jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM, 'at', pg_catalog.now()), pg_catalog.now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END;
END;
$function$;

-- ── 9. The public read: one server city by name and country ─────────────────

-- state: 'built', 'expired', 'unbuilt' (a city not built yet) or 'unknown'
-- (not a Discover city). NULL for input outside the bounds.
CREATE OR REPLACE FUNCTION public.issue_4943_serving_discover(p_name text, p_country text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT jsonb_build_object(
    'contract', 2,
    'state', CASE WHEN a.anchor_key IS NULL THEN 'unknown'
                  WHEN s.anchor_key IS NULL THEN 'unbuilt'
                  WHEN s.valid_until <= pg_catalog.now() THEN 'expired' ELSE 'built' END,
    'version', s.version,
    'builtAt', s.built_at,
    'validUntil', s.valid_until,
    'snapshot', CASE WHEN s.valid_until > pg_catalog.now() THEN s.payload END)
  FROM (SELECT public.issue_4943_discover_city_key(p_name, p_country) AS k) key
  LEFT JOIN public.serving_discover_anchors a ON a.anchor_key = key.k
  LEFT JOIN public.serving_discover_snapshots s ON s.anchor_key = a.anchor_key
  WHERE key.k IS NOT NULL;
$function$;

-- ── 10. New or moved events (not in any dependency index yet) ────────────────

-- A row-level trigger that fires only when an event is created or one of its
-- place / visibility columns changes. A purchase never changes those columns,
-- so the WHEN clause keeps it out of every checkout transaction.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_event_moved()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  INSERT INTO public.serving_discover_changes (mode, key) VALUES ('event', NEW.id);
  RETURN NULL;
END;
$function$;
CREATE TRIGGER issue_4943_discover_event_new AFTER INSERT ON public.events
FOR EACH ROW EXECUTE FUNCTION public.issue_4943_discover_event_moved();
CREATE TRIGGER issue_4943_discover_event_moved AFTER UPDATE ON public.events
FOR EACH ROW WHEN (
  (OLD.city, OLD.location_geo::text, OLD.is_online, OLD.status, OLD.visibility, OLD.event_type, OLD.deleted_at, OLD.venue_id, OLD.brand_id)
  IS DISTINCT FROM
  (NEW.city, NEW.location_geo::text, NEW.is_online, NEW.status, NEW.visibility, NEW.event_type, NEW.deleted_at, NEW.venue_id, NEW.brand_id)
) EXECUTE FUNCTION public.issue_4943_discover_event_moved();

-- ── 11. Grants ───────────────────────────────────────────────────────────────

DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.issue_4943_discover_reach_km()',
    'public.issue_4943_discover_cover_km(double precision)',
    'public.issue_4943_discover_city_key(text, text)',
    'public.issue_4943_discover_sync_cities()',
    'public.issue_4943_discover_source_dirty()',
    'public.issue_4943_discover_place_dirty()',
    'public.issue_4943_discover_enqueue_all()',
    'public.issue_4943_discover_enqueue_events(uuid[])',
    'public.issue_4943_discover_enqueue_brands(uuid[])',
    'public.issue_4943_discover_event_geo(text, jsonb, point, boolean)',
    'public.issue_4943_discover_point(jsonb, point)',
    'public.issue_4943_discover_experience_geo(uuid)',
    'public.issue_4943_discover_payload_events(text, text, double precision, double precision)',
    'public.issue_4943_discover_payload_kinds(text, text, double precision, double precision)',
    'public.issue_4943_discover_payload_stays(text, text, double precision, double precision)',
    'public.issue_4943_discover_payload_context(text, text, double precision, double precision)',
    'public.issue_4943_discover_payload(text, text, double precision, double precision)',
    'public.issue_4943_discover_next_boundary(jsonb, text)',
    'public.issue_4943_discover_stay_notice_boundaries(jsonb)',
    'public.issue_4943_discover_refresh_deps(text, text, double precision, double precision, jsonb)',
    'public.issue_4943_discover_changed_keys(timestamptz, timestamptz)',
    'public.issue_4943_build_discover_anchor(text)',
    'public.issue_4943_build_discover(interval, integer)',
    'public.issue_4943_build_serving_tick()',
    'public.issue_4943_discover_event_moved()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
END
$grants$;
GRANT EXECUTE ON FUNCTION public.issue_4943_build_discover_anchor(text),
  public.issue_4943_build_discover(interval, integer),
  public.issue_4943_build_serving_tick() TO service_role;
REVOKE ALL ON FUNCTION public.issue_4943_serving_discover(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_4943_serving_discover(text, text) TO anon, authenticated, service_role;

COMMIT;
