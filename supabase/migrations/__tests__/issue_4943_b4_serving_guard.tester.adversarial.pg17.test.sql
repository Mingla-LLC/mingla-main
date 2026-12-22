-- #4943 step B slice B4 (20290311024943): adversarial proof for the serving tick guard and the
-- dependency-index diff. Executable PostgreSQL 17 proof. BEGIN ... ROLLBACK.
--
-- What it tries to break:
--   X1 a write that changes what the builders serve while issue_4943_serving_tick_due() says idle
--      (event title, cover, dates, price, capacity, sale, sell-out, cancel, unpublish, soft and hard
--      delete, brand rename, host profile, internal flag, feature flag, new / dropped / renamed /
--      moved city, new event, place queue). For every write: if the guard says idle, running both
--      builders must change nothing (no place cell, snapshot version or city set change).
--   X2 the diff leaves exactly the delete-all-then-insert set after random moves, deletes and new
--      events across six cities, never touches another city's rows, and never duplicates.
--   X3 shadow (switch off, missing, or any value but jsonb true) builds every tick and counts it;
--      a guard error is counted as guard_error and builds.
--   X4 counter rows older than 14 days are deleted by the tick; younger ones are kept.
--
-- FAILS-ON-REVERT: X1 fails if any guard check (queue, change log, city sync, boundary or
-- watermark) is dropped; X2 fails if the diff deletes rows of another anchor or keeps stale rows;
-- X3 fails if shadow skips a build; X4 fails if the retention DELETE is removed.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943x_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943X FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- What a reader can be served: place cells, the city set and each city's snapshot version.
CREATE FUNCTION public.t4943x_served() RETURNS text LANGUAGE sql AS $f$
  SELECT md5(
    COALESCE((SELECT string_agg(signal_id || '/' || cell_id || '/' || version, ',' ORDER BY signal_id, cell_id)
              FROM public.serving_place_cells), '') || '|' ||
    COALESCE((SELECT string_agg(a.anchor_key || ':' || COALESCE(s.version::text, '-') || ':' || COALESCE(md5(s.payload::text), '-'),
                                ',' ORDER BY a.anchor_key)
              FROM public.serving_discover_anchors a LEFT JOIN public.serving_discover_snapshots s USING (anchor_key)), ''))
$f$;
-- Cities whose stored payload differs from a fresh build (staleness the builders leave).
CREATE FUNCTION public.t4943x_stale() RETURNS integer LANGUAGE sql AS $f$
  SELECT count(*)::integer FROM public.serving_discover_anchors a
  JOIN public.serving_discover_snapshots s USING (anchor_key)
  WHERE s.payload IS DISTINCT FROM public.issue_4943_discover_payload(a.city_name, a.country_code, a.lat, a.lng)
$f$;
CREATE FUNCTION public.t4943x_counters() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE((SELECT value FROM public.serving_state
    WHERE key = 'serving_guard:' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')), '{}'::jsonb)
$f$;
-- The 20290217004943 body, verbatim but renamed: the reference the diff must match.
CREATE FUNCTION public.t4943x_old_deps(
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

-- FIXTURE-BEGIN
-- #4943 Discover snapshot fixture (included by the pg17 suite and by the parity
-- capture; it opens no transaction of its own).
--
-- One brand that can collect. "T4943 City" (America/New_York) holds 40 events:
-- RSVPs (every 5th), free tickets (every 4th), paid tickets at three bands,
-- tags spread over party, vibe and music, dates tomorrow, this weekend, in 3
-- days, in 20 days, a sold-out date, an in-progress date, an ended event, a
-- daily series (more dates than the snapshot holds) and events in another city
-- within the radius. Times are relative to now().
INSERT INTO auth.users(id, email) VALUES ('49430000-0000-4000-d000-000000000001', 't4943-discover@example.test');
INSERT INTO public.profiles(id, email) VALUES ('49430000-0000-4000-d000-000000000001', 't4943-discover@example.test');
INSERT INTO public.creator_accounts(id, created_at, updated_at) VALUES ('49430000-0000-4000-d000-000000000001', now(), now());
INSERT INTO public.brands(id, account_id, name, slug, default_currency, paystack_subaccount_code, created_at, updated_at)
VALUES ('49430000-0000-4000-d000-0000000000b1', '49430000-0000-4000-d000-000000000001', 'T4943 Discover', 't4943-discover',
  'USD', 'ACCT_t4943_discover', now(), now());
INSERT INTO public.admin_internal_brands(brand_id, is_internal, reason, marked_by)
VALUES ('49430000-0000-4000-d000-0000000000b1', false, '#4943 Discover fixture', 'pg17');

CREATE TEMP TABLE t4943d_ev ON COMMIT DROP AS
SELECT i,
  ('49430000-0000-4000-e000-' || lpad(i::text, 12, '0'))::uuid AS id,
  CASE WHEN i % 5 = 0 THEN 'rsvp' ELSE 'event' END AS event_type,
  CASE WHEN i % 7 = 0 THEN 'T4943 Suburb' WHEN i = 39 THEN 'T4943 Far' ELSE 'T4943 City' END AS city,
  CASE WHEN i % 7 = 0 THEN point(-78.70 + i / 1000.0, 35.90) WHEN i = 39 THEN point(-120.0, 40.0)
       ELSE point(-78.6382, 35.7796) END AS geo,
  (ARRAY['club-night','rave','house-party','rooftop-party','festival','talk'])[1 + i % 6] AS party,
  (ARRAY['chill','energetic','classy','artsy'])[1 + i % 4] AS vibe,
  (ARRAY['house','jazz','afrobeats','pop','amapiano'])[1 + i % 5] AS music
FROM generate_series(1, 40) AS i;

INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, city,
  location_geo, location_text, published_at, pass_mingla_fee, pass_service_fee, rsvp_discoverable,
  party_types, vibe_tags, music_genres, created_at, updated_at)
SELECT id, '49430000-0000-4000-d000-0000000000b1', 'T4943 event ' || i, 't4943-ev-' || i, event_type, 'scheduled', 'public',
  'America/New_York', 'USD', city, geo, 'Venue ' || i, now(), false, false, true,
  ARRAY[party] || CASE WHEN i % 3 = 0 THEN ARRAY['club-night'] ELSE ARRAY[]::text[] END,
  ARRAY[vibe], CASE WHEN i % 8 = 0 THEN ARRAY[]::text[] ELSE ARRAY[music] END, now(), now()
FROM t4943d_ev;

-- Master dates in the past (the durable identity), then the visible dates.
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
SELECT id, now() - interval '30 days', now() - interval '30 days' + interval '3 hours', 'America/New_York', true FROM t4943d_ev;
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
SELECT e.id, s.start_at, s.start_at + interval '3 hours', 'America/New_York', false
FROM t4943d_ev e
CROSS JOIN LATERAL (VALUES
  -- tomorrow 20:00 local, the coming Saturday 21:00 local, +3 days, +20 days
  (CASE WHEN e.i % 2 = 0 THEN ((date_trunc('day', now() AT TIME ZONE 'America/New_York') + interval '1 day 20 hours') AT TIME ZONE 'America/New_York') END),
  (CASE WHEN e.i % 3 = 0 THEN ((date_trunc('day', now() AT TIME ZONE 'America/New_York')
      + ((6 - extract(isodow FROM now() AT TIME ZONE 'America/New_York')::int + 7) % 7) * interval '1 day'
      + interval '21 hours') AT TIME ZONE 'America/New_York') END),
  (CASE WHEN e.i % 4 <> 1 THEN now() + interval '3 days' + e.i * interval '7 minutes' END),
  (now() + interval '20 days' + e.i * interval '11 minutes')
) AS s(start_at)
WHERE s.start_at IS NOT NULL AND s.start_at > now() AND e.i NOT IN (33, 35);
-- 33: a daily series of 70 dates (more than the snapshot keeps).
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
SELECT '49430000-0000-4000-e000-000000000033', now() + n * interval '1 day' + interval '2 hours',
  now() + n * interval '1 day' + interval '4 hours', 'America/New_York', false
FROM generate_series(0, 69) n;
-- 35: one date in progress (started, not ended) and one in 10 days.
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master) VALUES
  ('49430000-0000-4000-e000-000000000035', now() - interval '1 hour', now() + interval '2 hours', 'America/New_York', false),
  ('49430000-0000-4000-e000-000000000035', now() + interval '10 days', now() + interval '10 days 2 hours', 'America/New_York', false);

-- Tickets: RSVPs have none; every 4th event is free; the rest are priced into
-- the three USD bands (edges 2,500 / 5,000 / 10,000). Event 26 is sold out.
INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, quantity_total, sold_count, is_unlimited,
  min_purchase_qty, max_purchase_qty, available_online, available_in_person, display_order, is_hidden, is_disabled)
SELECT id, 'General', CASE WHEN i % 4 = 0 THEN 0 ELSE (ARRAY[1500, 3000, 7500, 15000])[1 + i % 4] END, 'USD', i % 4 = 0,
  CASE WHEN i = 26 THEN 10 ELSE 100 END, CASE WHEN i = 26 THEN 10 ELSE 0 END, false, 1, 4, true, true, 0, false, false
FROM t4943d_ev WHERE event_type = 'event';
-- FIXTURE-END

-- ---------------------------------------------------------------------------
-- Setup: fixture rows dated an hour back (so only the writes below are new),
-- four cities, every city built, the watermark a minute back.
-- ---------------------------------------------------------------------------
SET LOCAL session_replication_role = replica;
UPDATE public.events SET updated_at = now() - interval '1 hour' WHERE brand_id = '49430000-0000-4000-d000-0000000000b1';
UPDATE public.event_dates d SET updated_at = now() - interval '1 hour' FROM public.events e
  WHERE e.id = d.event_id AND e.brand_id = '49430000-0000-4000-d000-0000000000b1';
UPDATE public.ticket_types t SET updated_at = now() - interval '1 hour' FROM public.events e
  WHERE e.id = t.event_id AND e.brand_id = '49430000-0000-4000-d000-0000000000b1';
UPDATE public.brands SET updated_at = now() - interval '1 hour' WHERE id = '49430000-0000-4000-d000-0000000000b1';
UPDATE public.profiles SET updated_at = now() - interval '1 hour' WHERE id = '49430000-0000-4000-d000-000000000001';
UPDATE public.creator_accounts SET updated_at = now() - interval '1 hour' WHERE id = '49430000-0000-4000-d000-000000000001';
SET LOCAL session_replication_role = origin;

DELETE FROM public.serving_dirty_keys;
INSERT INTO public.serving_state (key, value, updated_at)
VALUES ('places_backfill_complete_at', to_jsonb(now()), now()) ON CONFLICT (key) DO NOTHING;
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, status,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('t4943x-city', 'T4943 City', 'United States', 'US', 35.8, -78.65, 'seeded', 35.7, -78.75, 35.9, -78.55),
       ('t4943x-near', 'T4943 Near', 'United States', 'US', 35.95, -78.55, 'seeded', 35.85, -78.65, 36.05, -78.45),
       ('t4943x-suburb', 'T4943 Suburb', 'United States', 'US', 35.9, -78.68, 'launched', 35.8, -78.78, 36.0, -78.58),
       ('t4943x-far', 'T4943 Far', 'United States', 'US', 40.0, -120.0, 'launched', 39.9, -120.1, 40.1, -119.9);
SELECT public.issue_4943_build_discover(interval '60 seconds', 100);
SELECT public.issue_4943_build_serving(300, interval '25 seconds');
INSERT INTO public.serving_state (key, value, updated_at)
VALUES ('discover_scan_from', jsonb_build_object('at', now() - interval '1 minute'), now())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
SELECT public.t4943x_ok((SELECT count(*) FROM public.serving_discover_snapshots s JOIN public.serving_discover_anchors a USING (anchor_key)
                         WHERE a.city_name LIKE 'T4943 %') = 4
  AND public.issue_4943_serving_tick_due() IS NULL
  AND public.t4943x_stale() = 0,
  'X0 setup: four cities built, nothing stale, guard idle');

-- ---------------------------------------------------------------------------
-- X1. Every write: guard idle => the builders change nothing.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943x_sweep (label text, reason text, builder_changed boolean, stale_before integer, stale_after integer) ON COMMIT DROP;
CREATE FUNCTION public.t4943x_try(p_label text, p_sql text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  v_reason text; v_before text; v_after text; v_sb integer; v_sa integer;
BEGIN
  BEGIN
    EXECUTE p_sql;
    v_reason := public.issue_4943_serving_tick_due();
    v_sb := public.t4943x_stale();
    v_before := public.t4943x_served();
    PERFORM public.issue_4943_build_serving(300, interval '25 seconds');
    PERFORM public.issue_4943_build_discover(interval '60 seconds', 100);
    v_after := public.t4943x_served();
    v_sa := public.t4943x_stale();
    RAISE EXCEPTION USING ERRCODE = 'T4943', MESSAGE = 'undo';
  EXCEPTION WHEN SQLSTATE 'T4943' THEN NULL;
    WHEN OTHERS THEN v_reason := 'ERROR ' || SQLERRM; v_before := NULL; v_after := NULL;
  END;
  INSERT INTO t4943x_sweep VALUES (p_label, v_reason, v_before IS DISTINCT FROM v_after, v_sb, v_sa);
END
$f$;

SELECT public.t4943x_try('none', 'SELECT 1');
SELECT public.t4943x_try('event title', $$UPDATE public.events SET title = 'T4943X retitled' WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('event cover', $$UPDATE public.events SET cover_media_url = 'https://example.test/x.jpg', cover_media_type = 'image' WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('event date moved', $$UPDATE public.event_dates SET start_at = start_at + interval '1 hour', end_at = end_at + interval '1 hour' WHERE event_id = '49430000-0000-4000-e000-000000000002' AND NOT is_master$$);
SELECT public.t4943x_try('event date added', $$INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master) VALUES ('49430000-0000-4000-e000-000000000002', now() + interval '6 days', now() + interval '6 days 2 hours', 'America/New_York', false)$$);
SELECT public.t4943x_try('event date deleted', $$DELETE FROM public.event_dates WHERE event_id = '49430000-0000-4000-e000-000000000002' AND NOT is_master$$);
SELECT public.t4943x_try('ticket price', $$UPDATE public.ticket_types SET price_cents = price_cents + 1000 WHERE event_id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('capacity', $$UPDATE public.ticket_types SET quantity_total = 5 WHERE event_id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('ticket sale', $$UPDATE public.ticket_types SET sold_count = sold_count + 1 WHERE event_id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('sell-out', $$UPDATE public.ticket_types SET sold_count = quantity_total WHERE event_id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('ticket type hidden', $$UPDATE public.ticket_types SET is_hidden = true WHERE event_id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('ticket type deleted', $$DELETE FROM public.ticket_types WHERE event_id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('cancel', $$UPDATE public.events SET status = 'cancelled' WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('unpublish (hidden)', $$UPDATE public.events SET visibility = 'hidden' WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('unpublish (published_at)', $$UPDATE public.events SET published_at = NULL WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('off discover', $$UPDATE public.events SET show_on_discover = false WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('tags', $$UPDATE public.events SET music_genres = ARRAY['jazz'], vibe_tags = ARRAY['classy'] WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('rsvp capacity', $$UPDATE public.events SET rsvp_capacity = 1 WHERE id = '49430000-0000-4000-e000-000000000005'$$);
SELECT public.t4943x_try('soft delete', $$UPDATE public.events SET deleted_at = now() WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('hard delete', $$DELETE FROM public.ticket_types WHERE event_id = '49430000-0000-4000-e000-000000000002'; DELETE FROM public.event_dates WHERE event_id = '49430000-0000-4000-e000-000000000002'; DELETE FROM public.events WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('moved away', $$UPDATE public.events SET city = 'Elsewhere', location_geo = point(10, 10) WHERE id = '49430000-0000-4000-e000-000000000002'$$);
SELECT public.t4943x_try('new event', $$
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, city, location_geo, location_text,
    published_at, pass_mingla_fee, pass_service_fee, rsvp_discoverable, party_types, vibe_tags, music_genres)
  VALUES ('49430000-0000-4000-e000-0000000000f1', '49430000-0000-4000-d000-0000000000b1', 'T4943X new', 't4943x-new', 'event', 'scheduled',
    'public', 'America/New_York', 'USD', 'T4943 City', point(-78.6382, 35.7796), 'V', now(), false, false, true, ARRAY['rave'], ARRAY['chill'], ARRAY['house']);
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master) VALUES
    ('49430000-0000-4000-e000-0000000000f1', now() - interval '30 days', now() - interval '30 days' + interval '3 hours', 'America/New_York', true),
    ('49430000-0000-4000-e000-0000000000f1', now() + interval '5 days', now() + interval '5 days 3 hours', 'America/New_York', false);
  INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, quantity_total, sold_count, is_unlimited,
    min_purchase_qty, max_purchase_qty, available_online, available_in_person, display_order, is_hidden, is_disabled)
  VALUES ('49430000-0000-4000-e000-0000000000f1', 'General', 3000, 'USD', false, 100, 0, false, 1, 4, true, true, 0, false, false)$$);
SELECT public.t4943x_try('brand rename', $$UPDATE public.brands SET name = 'T4943X Renamed' WHERE id = '49430000-0000-4000-d000-0000000000b1'$$);
SELECT public.t4943x_try('host profile', $$UPDATE public.profiles SET display_name = 'T4943X Host', updated_at = now() WHERE id = '49430000-0000-4000-d000-000000000001'$$);
SELECT public.t4943x_try('brand marked internal', $$UPDATE public.admin_internal_brands SET is_internal = true WHERE brand_id = '49430000-0000-4000-d000-0000000000b1'$$);
SELECT public.t4943x_try('feature flag (empty statement)', $$UPDATE public.feature_flags SET updated_at = updated_at WHERE false$$);
SELECT public.t4943x_try('new city', $$INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, status,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng) VALUES ('t4943x-new', 'T4943 Newtown', 'United States', 'US', 30.0, -90.0, 'seeded', 29.9, -90.1, 30.1, -89.9)$$);
SELECT public.t4943x_try('city dropped', $$UPDATE public.seeding_cities SET status = 'draft' WHERE google_place_id = 't4943x-far'$$);
SELECT public.t4943x_try('city deleted', $$DELETE FROM public.seeding_cities WHERE google_place_id = 't4943x-far'$$);
SELECT public.t4943x_try('city renamed', $$UPDATE public.seeding_cities SET name = 'T4943 Faraway' WHERE google_place_id = 't4943x-far'$$);
SELECT public.t4943x_try('city moved', $$UPDATE public.seeding_cities SET center_lat = 40.01 WHERE google_place_id = 't4943x-far'$$);
SELECT public.t4943x_try('city country recased', $$UPDATE public.seeding_cities SET country_code = 'us' WHERE google_place_id = 't4943x-far'$$);
SELECT public.t4943x_try('place cell queued', $$INSERT INTO public.serving_dirty_keys (scope, signal_id, cell_id) VALUES ('place_cell', '*', '0:1:1')$$);
SELECT public.t4943x_try('boundary reached', $$UPDATE public.serving_discover_snapshots SET valid_until = now() + interval '30 seconds' WHERE anchor_key = public.issue_4943_discover_city_key('T4943 Far', 'US')$$);
SELECT public.t4943x_try('aged snapshot', $$UPDATE public.serving_discover_snapshots SET built_at = now() - interval '9 minutes 1 second' WHERE anchor_key = public.issue_4943_discover_city_key('T4943 Near', 'US')$$);

DO $d$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM t4943x_sweep ORDER BY label LOOP
    RAISE NOTICE 'sweep %: guard=% builders_changed=% stale_before=% stale_after=%',
      rpad(r.label, 30), COALESCE(r.reason, 'IDLE'), r.builder_changed, r.stale_before, r.stale_after;
  END LOOP;
END
$d$;
SELECT public.t4943x_ok((SELECT count(*) FROM t4943x_sweep) = 35 AND NOT EXISTS (SELECT 1 FROM t4943x_sweep WHERE reason LIKE 'ERROR %'), 'X1-0 all 35 writes ran without error');
SELECT public.t4943x_ok(NOT EXISTS (SELECT 1 FROM t4943x_sweep WHERE reason IS NULL AND builder_changed),
  'X1a no write leaves the guard idle while the builders would change a served answer');
SELECT public.t4943x_ok(NOT EXISTS (SELECT 1 FROM t4943x_sweep WHERE reason IS NULL AND stale_before > 0
    AND label NOT IN ('hard delete', 'event date deleted', 'ticket type deleted')),
  'X1b only row deletions leave a city stale behind an idle guard');
-- Row deletions on watermark tables are invisible to the watermark (no row left to carry updated_at) and
-- have no trigger: the builders miss them too, before and after B4. The aged-snapshot rule (9 minutes)
-- still bounds them under enforcement, as it did before.
SELECT public.t4943x_ok((SELECT bool_and(reason IS NULL AND NOT builder_changed AND stale_after > 0) FROM t4943x_sweep
    WHERE label IN ('hard delete', 'event date deleted', 'ticket type deleted'))
  AND (SELECT reason = 'boundary' FROM t4943x_sweep WHERE label = 'aged snapshot'),
  'X1c a deleted event, date or ticket type is missed by the builders too (pre-B4 gap), bounded by the 9-minute age rule');
SELECT public.t4943x_ok((SELECT reason IS NULL FROM t4943x_sweep WHERE label = 'none'),
  'X1-none with no write the guard stays idle (the sweep is not trivially due)');
SELECT public.t4943x_ok(NOT EXISTS (SELECT 1 FROM t4943x_sweep WHERE label <> 'hard delete' AND reason IS NOT NULL AND stale_after > 0),
  'X1d every due write the builders act on leaves no city stale');

-- ---------------------------------------------------------------------------
-- X2. The diff equals delete-all-then-insert under churn, city by city.
-- ---------------------------------------------------------------------------
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, status,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('t4943x-c5', 'T4943 Five', 'United States', 'US', 36.3, -78.9, 'seeded', 36.2, -79.0, 36.4, -78.8),
       ('t4943x-c6', 'T4943 Six', 'United States', 'US', 35.2, -78.2, 'seeded', 35.1, -78.3, 35.3, -78.1);
SELECT public.issue_4943_build_discover(interval '60 seconds', 100);
CREATE TEMP TABLE t4943x_bad (round int, anchor_key text, why text) ON COMMIT DROP;
DO $d$
DECLARE
  a record; rnd int; n_other_before bigint; n_other_after bigint;
BEGIN
  PERFORM setseed(0.4943);
  FOR rnd IN 1..12 LOOP
    -- churn: new events scattered over the region, some moved, some cancelled or deleted
    WITH ne AS (
    INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, city, location_geo,
      location_text, published_at, pass_mingla_fee, pass_service_fee, rsvp_discoverable)
    SELECT gen_random_uuid(), '49430000-0000-4000-d000-0000000000b1', 'T4943X churn', 't4943x-churn-' || rnd || '-' || g,
      CASE WHEN random() < 0.1 THEN 'rsvp' ELSE 'event' END, 'scheduled', 'public', 'America/New_York', 'USD',
      (ARRAY['T4943 City', 'T4943 Five', 'T4943 Six', 'Nowhere'])[1 + floor(random() * 4)::int],
      CASE WHEN random() < 0.8 THEN point(-79.5 + random() * 2.0, 34.8 + random() * 2.0) END, 'V', now(), false, false, true
    FROM generate_series(1, 25) g
    RETURNING id)
    INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
    SELECT id, now() - interval '30 days', now() - interval '30 days' + interval '3 hours', 'America/New_York', true FROM ne;
    UPDATE public.events SET location_geo = point(-79.5 + random() * 2.0, 34.8 + random() * 2.0)
    WHERE slug LIKE 't4943x-churn-%' AND random() < 0.2;
    UPDATE public.events SET status = (ARRAY['cancelled', 'draft', 'live', 'scheduled'])[1 + floor(random() * 4)::int]
    WHERE slug LIKE 't4943x-churn-%' AND random() < 0.15;
    UPDATE public.events SET deleted_at = now() WHERE slug LIKE 't4943x-churn-%' AND deleted_at IS NULL AND random() < 0.1;
    CREATE TEMP TABLE t4943x_del ON COMMIT DROP AS SELECT e.id FROM public.events e WHERE e.slug LIKE 't4943x-churn-%' AND random() < 0.05 AND NOT EXISTS (SELECT 1 FROM public.event_cancel_refund_runs r WHERE r.event_id = e.id);
    DELETE FROM public.event_dates WHERE event_id IN (SELECT id FROM t4943x_del);
    DELETE FROM public.events WHERE id IN (SELECT id FROM t4943x_del);
    DROP TABLE t4943x_del;
    -- stray rows the diff must remove, and a duplicate attempt it must absorb
    INSERT INTO public.serving_discover_deps (kind, id, anchor_key)
    SELECT k, gen_random_uuid(), x.anchor_key FROM public.serving_discover_anchors x, unnest(ARRAY['e','b','o','p']::"char"[]) k
    WHERE random() < 0.5;

    FOR a IN SELECT x.anchor_key, x.city_name, x.lat, x.lng, s.payload
             FROM public.serving_discover_anchors x JOIN public.serving_discover_snapshots s USING (anchor_key)
             ORDER BY random() LOOP
      SELECT count(*) INTO n_other_before FROM public.serving_discover_deps WHERE anchor_key <> a.anchor_key;
      PERFORM public.issue_4943_discover_refresh_deps(a.anchor_key, a.city_name, a.lat, a.lng, a.payload);
      SELECT count(*) INTO n_other_after FROM public.serving_discover_deps WHERE anchor_key <> a.anchor_key;
      IF n_other_before <> n_other_after THEN INSERT INTO t4943x_bad VALUES (rnd, a.anchor_key, 'touched another city'); END IF;
      CREATE TEMP TABLE t4943x_new ON COMMIT DROP AS SELECT kind, id FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key;
      -- second call: idempotent, zero writes
      PERFORM public.issue_4943_discover_refresh_deps(a.anchor_key, a.city_name, a.lat, a.lng, a.payload);
      IF EXISTS (SELECT kind, id FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key EXCEPT SELECT * FROM t4943x_new)
         OR EXISTS (SELECT * FROM t4943x_new EXCEPT SELECT kind, id FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key) THEN
        INSERT INTO t4943x_bad VALUES (rnd, a.anchor_key, 'not idempotent');
      END IF;
      PERFORM public.t4943x_old_deps(a.anchor_key, a.city_name, a.lat, a.lng, a.payload);
      IF EXISTS (SELECT kind, id FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key EXCEPT SELECT * FROM t4943x_new)
         OR EXISTS (SELECT * FROM t4943x_new EXCEPT SELECT kind, id FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key) THEN
        INSERT INTO t4943x_bad VALUES (rnd, a.anchor_key, 'differs from the old body');
      END IF;
      DROP TABLE t4943x_new;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'X2: % churn events, % deps rows over % cities after 12 rounds',
    (SELECT count(*) FROM public.events WHERE slug LIKE 't4943x-churn-%'),
    (SELECT count(*) FROM public.serving_discover_deps), (SELECT count(*) FROM public.serving_discover_anchors);
END
$d$;
SELECT public.t4943x_ok(NOT EXISTS (SELECT 1 FROM t4943x_bad),
  'X2a over 12 churn rounds x 6 cities the diff equals the old body, is idempotent and never touches another city');
SELECT public.t4943x_ok((SELECT count(DISTINCT anchor_key) FROM public.serving_discover_deps) = 6,
  'X2b every city has a dependency index (the churn reached all six)');

-- ---------------------------------------------------------------------------
-- X3. Shadow builds every tick whatever the switch holds unless it is jsonb true.
-- ---------------------------------------------------------------------------
-- date the churn an hour back (now() never moves in this transaction), rebuild, then idle
SET LOCAL session_replication_role = replica;
UPDATE public.events SET updated_at = now() - interval '1 hour' WHERE updated_at >= now() - interval '1 minute';
UPDATE public.event_dates SET updated_at = now() - interval '1 hour' WHERE updated_at >= now() - interval '1 minute';
SET LOCAL session_replication_role = origin;
SELECT public.issue_4943_build_discover(interval '60 seconds', 100);
CREATE TEMP TABLE t4943x_shadow (label text, scan_moved boolean, ticks_delta bigint, enforced text, guard_errors bigint) ON COMMIT DROP;
CREATE FUNCTION public.t4943x_tick(p_label text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_c0 jsonb := public.t4943x_counters();
BEGIN
  -- park the watermark at a sentinel; a build moves it, a skipped tick does not
  UPDATE public.serving_state SET value = jsonb_build_object('at', now() - interval '1 minute') WHERE key = 'discover_scan_from';
  PERFORM public.issue_4943_build_serving_tick();
  INSERT INTO t4943x_shadow SELECT p_label,
    (SELECT (value->>'at')::timestamptz <> now() - interval '1 minute' FROM public.serving_state WHERE key = 'discover_scan_from'),
    COALESCE((public.t4943x_counters()->>'ticks')::bigint, 0) - COALESCE((v_c0->>'ticks')::bigint, 0),
    public.t4943x_counters()->>'enforced',
    COALESCE((public.t4943x_counters()#>>'{reasons,guard_error}')::bigint, 0);
END
$f$;
UPDATE public.serving_state SET value = jsonb_build_object('at', now() - interval '1 minute') WHERE key = 'discover_scan_from';
SELECT public.t4943x_ok(public.issue_4943_serving_tick_due() IS NULL, 'X3-0 idle before the shadow ticks');
UPDATE public.admin_config SET value = 'false'::jsonb WHERE key = 'issue_4943_serving_guard_enforce';
SELECT public.t4943x_tick('false');
UPDATE public.admin_config SET value = '"true"'::jsonb WHERE key = 'issue_4943_serving_guard_enforce';
SELECT public.t4943x_tick('string true');
UPDATE public.admin_config SET value = 'null'::jsonb WHERE key = 'issue_4943_serving_guard_enforce';
SELECT public.t4943x_tick('json null');
UPDATE public.admin_config SET value = '1'::jsonb WHERE key = 'issue_4943_serving_guard_enforce';
SELECT public.t4943x_tick('number 1');
DELETE FROM public.admin_config WHERE key = 'issue_4943_serving_guard_enforce';
SELECT public.t4943x_tick('row missing');
INSERT INTO public.admin_config (key, value, updated_at) VALUES ('issue_4943_serving_guard_enforce', 'true'::jsonb, now());
SELECT public.t4943x_tick('true (idle)');
-- A broken guard, in both modes (undone afterwards; the rows are carried out in a variable).
DO $d$
DECLARE v_rows jsonb;
BEGIN
  BEGIN
    EXECUTE $x$CREATE OR REPLACE FUNCTION public.issue_4943_serving_tick_due()
      RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$ BEGIN RAISE EXCEPTION 'x'; END; $function$$x$;
    PERFORM public.t4943x_tick('true (guard error)');
    UPDATE public.admin_config SET value = 'false'::jsonb WHERE key = 'issue_4943_serving_guard_enforce';
    PERFORM public.t4943x_tick('false (guard error)');
    SELECT jsonb_agg(to_jsonb(t)) INTO v_rows FROM t4943x_shadow t WHERE label LIKE '%guard error%';
    RAISE EXCEPTION USING ERRCODE = 'T4943', MESSAGE = 'undo';
  EXCEPTION WHEN SQLSTATE 'T4943' THEN NULL;
  END;
  INSERT INTO t4943x_shadow SELECT * FROM jsonb_populate_recordset(NULL::t4943x_shadow, v_rows);
END
$d$;
DO $d$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM t4943x_shadow LOOP
    RAISE NOTICE 'shadow %: built=% ticks+% enforced=% guard_errors=%', rpad(r.label, 20), r.scan_moved, r.ticks_delta, r.enforced, r.guard_errors;
  END LOOP;
END
$d$;
SELECT public.t4943x_ok((SELECT bool_and(scan_moved AND ticks_delta = 1 AND enforced = 'false') FROM t4943x_shadow
                         WHERE label IN ('false', 'string true', 'json null', 'number 1', 'row missing')),
  'X3a off, missing, or any value but jsonb true: the idle tick still builds and is counted, enforced=false');
SELECT public.t4943x_ok((SELECT NOT scan_moved AND ticks_delta = 0 FROM t4943x_shadow WHERE label = 'true (idle)'),
  'X3b jsonb true: the idle tick neither builds nor counts');
SELECT public.t4943x_ok((SELECT bool_and(scan_moved AND ticks_delta = 1 AND guard_errors >= 1) FROM t4943x_shadow
                         WHERE label IN ('true (guard error)', 'false (guard error)')),
  'X3c a guard error is due in both modes: it builds and is counted as guard_error');

-- ---------------------------------------------------------------------------
-- X4. Counter rows are kept 14 days, then deleted by the tick.
-- ---------------------------------------------------------------------------
INSERT INTO public.serving_state (key, value, updated_at) VALUES
  ('serving_guard:2000-01-01', '{"ticks": 1}', now() - interval '14 days 1 minute'),
  ('serving_guard:2000-01-02', '{"ticks": 1}', now() - interval '13 days 23 hours'),
  ('serving_guardian', '{"keep": true}', now() - interval '400 days');
UPDATE public.admin_config SET value = 'false'::jsonb WHERE key = 'issue_4943_serving_guard_enforce';
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943x_ok(
  NOT EXISTS (SELECT 1 FROM public.serving_state WHERE key = 'serving_guard:2000-01-01')
  AND EXISTS (SELECT 1 FROM public.serving_state WHERE key = 'serving_guard:2000-01-02')
  AND EXISTS (SELECT 1 FROM public.serving_state WHERE key = 'serving_guardian')
  AND (SELECT count(*) FROM public.serving_state WHERE key LIKE 'serving\_guard:%' AND updated_at < now() - interval '14 days') = 0,
  'X4 the tick deletes counter rows past 14 days, keeps younger ones and never other keys');

ROLLBACK;
