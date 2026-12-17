-- Issue #4943 step 1 rework: the purchase path gains zero work; Discover anchors
-- are canonical; the public Stays payload is minimised.
--
-- 1. No Discover trigger runs in a checkout, finalize or other high-write
--    transaction. Every trigger on events, event_dates, ticket_types, checkout
--    sessions, session items and dates, orders, order lines, tickets, ticket
--    dates, discounts and their uses, stay holds, hold slices and commitments,
--    membership subscriptions and profiles is dropped. Instead each builder tick
--    PULLS: for every active city it recomputes a fingerprint of those inputs
--    over the city's watch set (the events, brands, stay offerings, plans and
--    owners the snapshot can depend on, kept privately on the snapshot row),
--    reading only indexed rows, and rebuilds the city when the fingerprint moved.
--    A tick runs every minute, so changes still land inside the approved window.
-- 2. The remaining triggers (brands, venues, settings, stays configuration,
--    global settings and the like: owner-edited, low-write tables) only append
--    the changed keys to serving_discover_changes; the tick resolves keys to
--    cities. No anchor lookup runs inside the writer's transaction.
-- 3. serving_discover_queue is unique per city (ON CONFLICT DO NOTHING) and the
--    builder pops one city at a time.
-- 4. Anchors are canonical: coordinates must sit on a 0.05-degree grid (the
--    edge function snaps the anchor before asking), so nearby people share one
--    city snapshot and one CDN copy. Registration is limited per client
--    (30 new cities an hour), not globally.
-- 5. The public Stays section carries answers only: for each room row, whether
--    it is available for 1-8 guests with no check-in, tonight, tomorrow and the
--    weekend (computed with discover_v2_stay_room_available itself), plus its
--    price and cover. No inventory, commitments or holds are published. The
--    moments those answers can change (hold expiry, each venue's local
--    midnight, each check-in's notice cut-off) bound the snapshot.

BEGIN;

-- ── 1. Drop every trigger on high-write tables ───────────────────────────────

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
        'tickets', 'ticket_event_dates', 'discount_uses', 'brand_discounts', 'brand_discount_targets',
        'stay_inventory_holds', 'stay_inventory_hold_slices', 'stay_inventory_commitments',
        'venue_membership_subscriptions', 'profiles', 'creator_accounts'])
  LOOP
    EXECUTE format('DROP TRIGGER %I ON public.%I', r.tgname, r.relname);
  END LOOP;
END
$drop$;

-- ── 2. Unique queue, change log ──────────────────────────────────────────────

DELETE FROM public.serving_discover_queue q
USING public.serving_discover_queue d
WHERE d.anchor_key = q.anchor_key AND d.id < q.id;
ALTER TABLE public.serving_discover_queue
  ADD CONSTRAINT serving_discover_queue_anchor_key UNIQUE (anchor_key);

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

ALTER TABLE public.serving_discover_snapshots
  ADD COLUMN watch jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN hot_fp text;

CREATE TABLE public.serving_discover_registrations (
  client_key text NOT NULL,
  anchor_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_key, anchor_key)
);
CREATE INDEX serving_discover_registrations_recent ON public.serving_discover_registrations (client_key, created_at);
ALTER TABLE public.serving_discover_registrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.serving_discover_registrations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.serving_discover_registrations TO service_role;

CREATE INDEX IF NOT EXISTS discount_uses_brand_idx ON public.discount_uses (brand_id);

-- ── 3. Enqueue helpers: ON CONFLICT DO NOTHING ───────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_all()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $function$
  INSERT INTO public.serving_discover_queue (anchor_key)
  SELECT a.anchor_key FROM public.serving_discover_anchors a
  WHERE a.last_requested_at > pg_catalog.now() - interval '1 day'
  ON CONFLICT (anchor_key) DO NOTHING;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_events(p_event_ids uuid[])
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $function$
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
      OR (e.venue_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.serving_discover_snapshots s
           WHERE s.anchor_key = a.anchor_key
             AND s.payload -> 'venues' @> jsonb_build_array(jsonb_build_object('venueId', e.venue_id))))
    )
  ON CONFLICT (anchor_key) DO NOTHING;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_brands(p_brand_ids uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF p_brand_ids IS NULL OR pg_catalog.cardinality(p_brand_ids) = 0 THEN RETURN; END IF;
  PERFORM public.issue_4943_discover_enqueue_events(
    ARRAY(SELECT e.id FROM public.events e WHERE e.brand_id = ANY(p_brand_ids)));
  INSERT INTO public.serving_discover_queue (anchor_key)
  SELECT DISTINCT a.anchor_key
  FROM public.serving_discover_anchors a
  JOIN public.venue_public_view v ON v.brand_id = ANY(p_brand_ids)
  WHERE a.last_requested_at > pg_catalog.now() - interval '1 day'
    AND (v.city = a.city_name OR (v.lat IS NOT NULL AND v.lng IS NOT NULL AND
      6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lat - a.lat) / 2.0), 2) +
        pg_catalog.cos(pg_catalog.radians(a.lat)) * pg_catalog.cos(pg_catalog.radians(v.lat)) *
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lng - a.lng) / 2.0), 2))) <= 110))
  ON CONFLICT (anchor_key) DO NOTHING;
END;
$function$;

-- Cold-table triggers only append keys; the tick resolves them.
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

-- ── 4. Canonical anchors and per-client registration ─────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_discover_anchor_key(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT CASE
    WHEN p_name IS NULL OR char_length(pg_catalog.btrim(p_name)) NOT BETWEEN 1 AND 80 THEN NULL
    WHEN p_country IS NOT NULL AND p_country !~ '^[A-Z]{2}$' THEN NULL
    WHEN p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN NULL
    -- Only grid points (0.05 degree): a device location is snapped before it gets here.
    WHEN abs(p_lat * 20 - round(p_lat * 20)) > 1e-9 OR abs(p_lng * 20 - round(p_lng * 20)) > 1e-9 THEN NULL
    ELSE pg_catalog.md5(pg_catalog.btrim(p_name) || '|' || COALESCE(p_country, '') || '|'
      || (round(p_lat * 20) / 20)::numeric(8, 2)::text || '|' || (round(p_lng * 20) / 20)::numeric(8, 2)::text)
  END;
$function$;

DROP FUNCTION public.issue_4943_discover_request(text, text, double precision, double precision);
CREATE OR REPLACE FUNCTION public.issue_4943_discover_request(
  p_name text, p_country text, p_lat double precision, p_lng double precision, p_client text
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_key text := public.issue_4943_discover_anchor_key(p_name, p_country, p_lat, p_lng);
  v_client text := COALESCE(NULLIF(left(p_client, 100), ''), 'unknown');
BEGIN
  IF v_key IS NULL THEN RETURN 'invalid'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.serving_discover_anchors a WHERE a.anchor_key = v_key) THEN
    -- One client may add at most 30 new cities an hour; others are unaffected.
    IF (SELECT pg_catalog.count(*) FROM public.serving_discover_registrations r
        WHERE r.client_key = v_client AND r.created_at > pg_catalog.now() - interval '1 hour') >= 30 THEN
      RETURN 'rate_limited';
    END IF;
    INSERT INTO public.serving_discover_registrations (client_key, anchor_key) VALUES (v_client, v_key)
    ON CONFLICT DO NOTHING;
  END IF;
  INSERT INTO public.serving_discover_anchors AS a (anchor_key, city_name, country_code, lat, lng)
  VALUES (v_key, pg_catalog.btrim(p_name), p_country, round(p_lat * 20) / 20, round(p_lng * 20) / 20)
  ON CONFLICT (anchor_key) DO UPDATE SET last_requested_at = pg_catalog.now();
  IF NOT EXISTS (SELECT 1 FROM public.serving_discover_snapshots s
                 WHERE s.anchor_key = v_key AND s.valid_until > pg_catalog.now() + interval '1 minute') THEN
    INSERT INTO public.serving_discover_queue (anchor_key) VALUES (v_key) ON CONFLICT (anchor_key) DO NOTHING;
  END IF;
  RETURN 'queued';
END;
$function$;

-- ── 5. Stays: answers only ───────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload_stays(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' SET "TimeZone" = 'UTC' AS $function$
  WITH rooms AS (
    SELECT venue.id AS venue_id, venue.brand_id, venue.brand_slug, venue.brand_name, venue.slug AS venue_slug,
      venue.name AS venue_name, venue.city, venue.cover_media_url, venue.cover_media_type, venue.default_currency,
      venue.created_at, settings.property_kind, settings.timezone,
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
          <= public.discover_v2_radius_km('stays')))
  ), answers AS (
    -- discover_v2_items('stays') per (guests, check-in), row by row: the guest
    -- rule, then discover_v2_stay_room_available with the same dates.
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
                    WHERE a.venue_id = r.venue_id AND a.offering_id = r.offering_id)
    ) ORDER BY r.venue_id, r.offering_id) FROM rooms r), '[]'::jsonb))
  END;
$function$;

-- ── 6. Pull: the watch set and its fingerprint ───────────────────────────────

-- What a city's answer can depend on among the high-write tables: every event
-- that could be listed there (any kind, before the buyable / bookable rules),
-- their brands and owners, venues and stay offerings near it, and their plans.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_watch(
  p_name text, p_country text, p_lat double precision, p_lng double precision, p_payload jsonb
)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  WITH ev AS (
    SELECT e.id, e.brand_id FROM public.events e
    WHERE e.deleted_at IS NULL AND e.status IN ('scheduled', 'live')
      AND (e.event_type IN ('trip', 'experience') OR e.is_online IS TRUE OR e.city = p_name
        OR (e.location_geo IS NOT NULL AND 6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[1] - p_lat) / 2.0), 2) +
           pg_catalog.cos(pg_catalog.radians(p_lat)) * pg_catalog.cos(pg_catalog.radians((e.location_geo)[1])) *
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[0] - p_lng) / 2.0), 2))) <= 60)
        OR e.venue_id IN (SELECT (v->>'venueId')::uuid FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(p_payload->'venues') = 'array' THEN p_payload->'venues' ELSE '[]'::jsonb END) v))
  ), venues AS (
    SELECT v.id, v.brand_id FROM public.venue_public_view v
    WHERE v.city = p_name OR (v.lat IS NOT NULL AND v.lng IS NOT NULL AND
      6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lat - p_lat) / 2.0), 2) +
        pg_catalog.cos(pg_catalog.radians(p_lat)) * pg_catalog.cos(pg_catalog.radians(v.lat)) *
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lng - p_lng) / 2.0), 2))) <= 110)
  ), brands AS (
    SELECT brand_id AS id FROM ev UNION SELECT brand_id FROM venues
  )
  SELECT jsonb_build_object(
    'events', COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM ev), '[]'::jsonb),
    'brands', COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM brands WHERE id IS NOT NULL), '[]'::jsonb),
    'accounts', COALESCE((SELECT jsonb_agg(DISTINCT b.account_id) FROM public.brands b JOIN brands x ON x.id = b.id
                          WHERE b.account_id IS NOT NULL), '[]'::jsonb),
    'offerings', COALESCE((SELECT jsonb_agg(o.id ORDER BY o.id) FROM public.stay_offerings o JOIN venues v ON v.id = o.venue_id), '[]'::jsonb),
    'plans', COALESCE((SELECT jsonb_agg(p.id ORDER BY p.id) FROM public.venue_membership_plans p
                       JOIN public.stay_offerings o ON o.id = p.offering_id JOIN venues v ON v.id = o.venue_id), '[]'::jsonb));
$function$;

-- A fingerprint of the high-write rows behind a watch set, from indexed reads
-- only. Any change to them changes the fingerprint.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_hot_fp(p_watch jsonb)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  WITH e AS (SELECT (x #>> '{}')::uuid AS id FROM jsonb_array_elements(COALESCE(p_watch->'events', '[]'::jsonb)) x),
  b AS (SELECT (x #>> '{}')::uuid AS id FROM jsonb_array_elements(COALESCE(p_watch->'brands', '[]'::jsonb)) x),
  a AS (SELECT (x #>> '{}')::uuid AS id FROM jsonb_array_elements(COALESCE(p_watch->'accounts', '[]'::jsonb)) x),
  o AS (SELECT (x #>> '{}')::uuid AS id FROM jsonb_array_elements(COALESCE(p_watch->'offerings', '[]'::jsonb)) x),
  p AS (SELECT (x #>> '{}')::uuid AS id FROM jsonb_array_elements(COALESCE(p_watch->'plans', '[]'::jsonb)) x)
  SELECT pg_catalog.md5(concat_ws('|',
    (SELECT string_agg(md5(ev::text), ',' ORDER BY ev.id) FROM public.events ev JOIN e ON e.id = ev.id),
    (SELECT string_agg(md5(d::text), ',' ORDER BY d.id) FROM public.event_dates d JOIN e ON e.id = d.event_id),
    (SELECT string_agg(md5(t::text), ',' ORDER BY t.id) FROM public.ticket_types t JOIN e ON e.id = t.event_id),
    (SELECT string_agg(concat_ws(':', e.id, (SELECT count(*) FROM public.orders x WHERE x.event_id = e.id),
       (SELECT max(x.updated_at) FROM public.orders x WHERE x.event_id = e.id),
       (SELECT string_agg(s.status || s.n, ',') FROM (SELECT x.status, count(*) n FROM public.tickets x
          WHERE x.event_id = e.id GROUP BY x.status ORDER BY x.status) s),
       (SELECT count(*) || '/' || COALESCE(max(x.updated_at)::text, '') FROM public.ticket_checkout_sessions x
          WHERE x.event_id = e.id AND x.expires_at > pg_catalog.now() - interval '1 day')), ',' ORDER BY e.id) FROM e),
    (SELECT string_agg(concat_ws(':', t.id, (SELECT count(*) || '/' || COALESCE(sum(i.quantity), 0) FROM public.ticket_checkout_session_items i
       WHERE i.ticket_type_id = t.id), (SELECT count(*) FROM public.order_line_items l WHERE l.ticket_type_id = t.id)), ',' ORDER BY t.id)
       FROM public.ticket_types t JOIN e ON e.id = t.event_id),
    (SELECT string_agg(concat_ws(':', d.id, (SELECT count(*) FROM public.ticket_event_dates x WHERE x.event_date_id = d.id),
       (SELECT count(*) FROM public.ticket_checkout_session_event_dates sd JOIN public.ticket_checkout_sessions ss ON ss.id = sd.checkout_session_id
        WHERE ss.event_id = d.event_id AND sd.event_date_id = d.id AND ss.expires_at > pg_catalog.now() - interval '1 day')), ',' ORDER BY d.id)
       FROM public.event_dates d JOIN e ON e.id = d.event_id),
    (SELECT string_agg(md5(d::text), ',' ORDER BY d.id) FROM public.brand_discounts d JOIN b ON b.id = d.brand_id),
    (SELECT string_agg(md5(t::text), ',' ORDER BY t.id) FROM public.brand_discount_targets t
       JOIN public.brand_discounts d ON d.id = t.discount_id JOIN b ON b.id = d.brand_id),
    (SELECT string_agg(x.status || x.id::text, ',' ORDER BY x.id) FROM public.discount_uses x JOIN b ON b.id = x.brand_id),
    (SELECT string_agg(md5(pr::text), ',' ORDER BY pr.id) FROM public.profiles pr JOIN a ON a.id = pr.id),
    (SELECT string_agg(md5(c::text), ',' ORDER BY c.id) FROM public.creator_accounts c JOIN a ON a.id = c.id),
    (SELECT string_agg(concat_ws(':', sl.id, sl.quantity, h.state, h.expires_at), ',' ORDER BY sl.id)
       FROM public.stay_inventory_hold_slices sl JOIN o ON o.id = sl.offering_id
       JOIN public.stay_inventory_holds h ON h.id = sl.hold_id),
    (SELECT string_agg(concat_ws(':', c.id, c.quantity, c.state), ',' ORDER BY c.id)
       FROM public.stay_inventory_commitments c JOIN o ON o.id = c.offering_id),
    (SELECT string_agg(concat_ws(':', s.id, s.status, s.updated_at), ',' ORDER BY s.id)
       FROM public.venue_membership_subscriptions s JOIN p ON p.id = s.plan_id)
  ));
$function$;

-- ── 7. Boundaries: add each stay check-in's notice cut-off ───────────────────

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

-- ── 8. Builder: pull detection, change log, pop-one queue ────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_build_discover_anchor(p_anchor_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_anchor public.serving_discover_anchors%ROWTYPE;
  v_payload jsonb;
  v_watch jsonb;
  v_fp text;
  v_valid timestamptz;
BEGIN
  SELECT * INTO v_anchor FROM public.serving_discover_anchors WHERE anchor_key = p_anchor_key;
  IF NOT FOUND THEN RETURN false; END IF;
  v_payload := public.issue_4943_discover_payload(v_anchor.city_name, v_anchor.country_code, v_anchor.lat, v_anchor.lng);
  v_watch := public.issue_4943_discover_watch(v_anchor.city_name, v_anchor.country_code, v_anchor.lat, v_anchor.lng, v_payload);
  -- Taken after the payload: a sale in between makes the next tick rebuild
  -- (an extra build), never a missed change.
  v_fp := public.issue_4943_discover_hot_fp(v_watch);
  v_valid := LEAST(pg_catalog.now() + interval '10 minutes',
    COALESCE(public.issue_4943_discover_next_boundary(v_payload, v_anchor.country_code), 'infinity'::timestamptz),
    COALESCE(public.issue_4943_discover_stay_notice_boundaries(v_payload), 'infinity'::timestamptz));
  INSERT INTO public.serving_discover_snapshots AS s (anchor_key, version, payload, built_at, valid_until, watch, hot_fp)
  VALUES (p_anchor_key, pg_catalog.nextval('public.serving_version_seq'), v_payload, pg_catalog.now(), v_valid, v_watch, v_fp)
  ON CONFLICT (anchor_key) DO UPDATE SET
    version = CASE WHEN s.payload IS DISTINCT FROM EXCLUDED.payload THEN EXCLUDED.version ELSE s.version END,
    payload = EXCLUDED.payload, built_at = EXCLUDED.built_at, valid_until = EXCLUDED.valid_until,
    watch = EXCLUDED.watch, hot_fp = EXCLUDED.hot_fp;
  INSERT INTO public.serving_changes (tag) VALUES ('discover:' || p_anchor_key);
  RETURN true;
END;
$function$;

-- Every tick: resolve the change log, compare each active city's fingerprint,
-- queue expired or aged snapshots, then pop and build within the budget.
CREATE OR REPLACE FUNCTION public.issue_4943_build_discover(p_budget interval DEFAULT interval '20 seconds')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_started timestamptz := pg_catalog.clock_timestamp();
  v_key text;
  v_built integer := 0;
  v_moved integer := 0;
  v_max bigint;
  r record;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(4943002) THEN
    RETURN jsonb_build_object('skipped', 'locked');
  END IF;
  DELETE FROM public.serving_discover_anchors a
  WHERE a.last_requested_at < pg_catalog.now() - interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM public.serving_discover_snapshots s
                    WHERE s.anchor_key = a.anchor_key AND s.valid_until > pg_catalog.now());

  -- Cold-table change log → cities.
  SELECT pg_catalog.max(id) INTO v_max FROM public.serving_discover_changes;
  IF v_max IS NOT NULL THEN
    FOR r IN SELECT c.mode, array_agg(DISTINCT c.key) FILTER (WHERE c.key IS NOT NULL) AS keys
             FROM public.serving_discover_changes c WHERE c.id <= v_max GROUP BY c.mode LOOP
      PERFORM public.issue_4943_discover_enqueue_keys(r.mode, r.keys);
    END LOOP;
    DELETE FROM public.serving_discover_changes WHERE id <= v_max;
  END IF;

  -- Pull: high-write inputs moved since the build?
  FOR r IN SELECT s.anchor_key, s.watch, s.hot_fp FROM public.serving_discover_snapshots s
           JOIN public.serving_discover_anchors a ON a.anchor_key = s.anchor_key
           WHERE a.last_requested_at > pg_catalog.now() - interval '1 day' AND s.valid_until > pg_catalog.now() LOOP
    IF public.issue_4943_discover_hot_fp(r.watch) IS DISTINCT FROM r.hot_fp THEN
      INSERT INTO public.serving_discover_queue (anchor_key) VALUES (r.anchor_key) ON CONFLICT (anchor_key) DO NOTHING;
      v_moved := v_moved + 1;
    END IF;
  END LOOP;

  INSERT INTO public.serving_discover_queue (anchor_key)
  SELECT s.anchor_key FROM public.serving_discover_snapshots s
  JOIN public.serving_discover_anchors a ON a.anchor_key = s.anchor_key
  WHERE (s.valid_until <= pg_catalog.now() OR s.built_at < pg_catalog.now() - interval '9 minutes')
    AND a.last_requested_at > pg_catalog.now() - interval '1 day'
  ON CONFLICT (anchor_key) DO NOTHING;

  LOOP
    EXIT WHEN v_built > 0 AND pg_catalog.clock_timestamp() - v_started > COALESCE(p_budget, interval '20 seconds');
    DELETE FROM public.serving_discover_queue q
    WHERE q.id = (SELECT q2.id FROM public.serving_discover_queue q2 ORDER BY q2.id LIMIT 1)
    RETURNING q.anchor_key INTO v_key;
    EXIT WHEN v_key IS NULL;
    PERFORM public.issue_4943_build_discover_anchor(v_key);
    v_built := v_built + 1;
    v_key := NULL;
  END LOOP;
  RETURN jsonb_build_object('built', v_built, 'moved', v_moved,
    'queued_after', (SELECT pg_catalog.count(*) FROM public.serving_discover_queue));
END;
$function$;

-- The public read never shows the private watch set or fingerprint (unchanged
-- shape); restated here so the grant set stays explicit.
REVOKE ALL ON FUNCTION public.issue_4943_discover_request(text, text, double precision, double precision, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_discover_request(text, text, double precision, double precision, text) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4943_discover_watch(text, text, double precision, double precision, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_hot_fp(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_stay_notice_boundaries(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_payload_stays(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_enqueue_all() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_enqueue_events(uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_enqueue_brands(uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_source_dirty() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_place_dirty() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_anchor_key(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_build_discover_anchor(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_build_discover(interval) FROM PUBLIC, anon, authenticated;

-- New events and events moving in or out of a place are not in any watch set
-- yet: a row-level trigger that fires only when an event is created or one of
-- its place / visibility columns changes. A purchase never changes those
-- columns, so the WHEN clause keeps it out of every checkout transaction.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_event_moved()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  INSERT INTO public.serving_discover_changes (mode, key) VALUES ('event', NEW.id);
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4943_discover_event_moved() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4943_discover_event_new AFTER INSERT ON public.events
FOR EACH ROW EXECUTE FUNCTION public.issue_4943_discover_event_moved();
CREATE TRIGGER issue_4943_discover_event_moved AFTER UPDATE ON public.events
FOR EACH ROW WHEN (
  (OLD.city, OLD.location_geo::text, OLD.is_online, OLD.status, OLD.visibility, OLD.event_type, OLD.deleted_at, OLD.venue_id, OLD.brand_id)
  IS DISTINCT FROM
  (NEW.city, NEW.location_geo::text, NEW.is_online, NEW.status, NEW.visibility, NEW.event_type, NEW.deleted_at, NEW.venue_id, NEW.brand_id)
) EXECUTE FUNCTION public.issue_4943_discover_event_moved();

COMMIT;
