-- #4943 step B slice B4 (20290311024943): the serving tick builds only when something is due, and a city's
-- dependency index is written as a diff. Executable PostgreSQL 17 proof. BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-SERVING-TICK-GUARD | issue #4943 | issue_4943_build_serving_tick evaluates issue_4943_serving_tick_due() after its skip-if-running lock; the guard reports due whenever either builder could find work (place-cell queue, unfinished first place build, discover queue, cold change log, city set out of sync, unbuilt city, a snapshot within a minute of its valid_until or over 9 minutes old, a watermarked change a city depends on, or no watermark); with admin_config issue_4943_serving_guard_enforce = true an idle verdict returns with no write, otherwise (the default) the tick builds every time and counts the verdict in serving_state 'serving_guard:<UTC day>' (idle_but_changed must stay 0 before enforcement); a guard error counts as due.
-- MINGLA-INVARIANT: I-4943-DISCOVER-DEPS-DIFF | issue #4943 | issue_4943_discover_refresh_deps leaves serving_discover_deps holding exactly the set the delete-all-then-insert body of 20290217004943 produced, for every anchor, and writes no row when that set is unchanged.
--
-- FAILS-ON-REVERT: with the 20290305134943 tick, B4-0c fails (no guard) and, past it, B4-3 fails (an idle
-- enforced tick still advances the discover watermark); with the 20290217004943 refresh_deps, B4-1b fails
-- (an unchanged city deletes and re-inserts every dependency row); without the guard function every
-- block after B4-0 fails.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943b4_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B4 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- The 20290217004943 body, verbatim but renamed: the reference the diff must match.
CREATE FUNCTION public.t4943b4_old_refresh_deps(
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

-- Writes to the serving tables in this transaction so far.
CREATE FUNCTION public.t4943b4_writes(p_tables text[]) RETURNS bigint LANGUAGE sql AS $f$
  SELECT COALESCE(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint FROM pg_stat_xact_user_tables
  WHERE schemaname = 'public' AND relname = ANY(p_tables)
$f$;
CREATE FUNCTION public.t4943b4_serving_writes() RETURNS bigint LANGUAGE sql AS $f$
  SELECT public.t4943b4_writes(ARRAY['serving_state','serving_discover_deps','serving_discover_snapshots',
    'serving_discover_anchors','serving_discover_queue','serving_discover_changes','serving_place_cells',
    'serving_dirty_keys','serving_changes'])
$f$;

-- A virtual clock (now() never moves inside the suite's transaction): settle()
-- moves it 10 minutes on and dates every build and the watermark there, so
-- the next tick sees nothing changed; later() stamps a write after it.
CREATE TEMP TABLE t4943b4_clock ON COMMIT DROP AS SELECT clock_timestamp() AS v;
CREATE FUNCTION public.t4943b4_later() RETURNS timestamptz LANGUAGE sql AS $f$ SELECT v + interval '1 minute' FROM t4943b4_clock $f$;
CREATE FUNCTION public.t4943b4_settle() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  UPDATE t4943b4_clock SET v = v + interval '10 minutes';
  UPDATE public.serving_discover_snapshots SET built_at = (SELECT v FROM t4943b4_clock);
  INSERT INTO public.serving_state (key, value, updated_at)
  VALUES ('discover_scan_from', jsonb_build_object('at', (SELECT v FROM t4943b4_clock) - interval '30 seconds'), now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
END
$f$;
CREATE FUNCTION public.t4943b4_enforce(p_on boolean) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.admin_config SET value = to_jsonb(p_on) WHERE key = 'issue_4943_serving_guard_enforce'
$f$;
CREATE FUNCTION public.t4943b4_counters() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE((SELECT value FROM public.serving_state
    WHERE key = 'serving_guard:' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')), '{}'::jsonb)
$f$;
CREATE FUNCTION public.t4943b4_snap(p_city text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_4943_serving_discover(p_city, 'US') -> 'snapshot'
$f$;
CREATE FUNCTION public.t4943b4_has(p_event text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(public.t4943b4_snap('T4943 City') -> 'events') e WHERE e->>'id' = p_event)
$f$;
CREATE FUNCTION public.t4943b4_version(p_city text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT s.version FROM public.serving_discover_snapshots s
  WHERE s.anchor_key = public.issue_4943_discover_city_key(p_city, 'US')
$f$;

-- ---------------------------------------------------------------------------
-- B4-0. Shape: the switch defaults to off; signatures, security and grants.
-- ---------------------------------------------------------------------------
SELECT public.t4943b4_ok(
  (SELECT value FROM public.admin_config WHERE key = 'issue_4943_serving_guard_enforce') = 'false'::jsonb,
  'B4-0a admin_config issue_4943_serving_guard_enforce is seeded false (shadow)');
SELECT public.t4943b4_ok(NOT EXISTS (
  SELECT 1 FROM pg_proc p WHERE p.oid IN ('public.issue_4943_build_serving_tick()'::regprocedure,
      'public.issue_4943_serving_tick_due()'::regprocedure,
      'public.issue_4943_discover_refresh_deps(text, text, double precision, double precision, jsonb)'::regprocedure)
    AND (NOT p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']
      OR has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
      OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'))),
  'B4-0b tick, guard and refresh_deps are SECURITY DEFINER, search_path empty, service_role only');
SELECT public.t4943b4_ok(
  position('pg_try_advisory_xact_lock' IN pg_get_functiondef('public.issue_4943_build_serving_tick()'::regprocedure))
  < position('issue_4943_serving_tick_due()' IN pg_get_functiondef('public.issue_4943_build_serving_tick()'::regprocedure))
  AND position('issue_4943_serving_tick_due()' IN pg_get_functiondef('public.issue_4943_build_serving_tick()'::regprocedure))
  < position('issue_4943_build_serving(300' IN pg_get_functiondef('public.issue_4943_build_serving_tick()'::regprocedure))
  AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'city_pipeline_tick' AND schedule = '* * * * *'
              AND command LIKE '%public.issue_4943_build_serving_tick()%'),
  'B4-0c lock, then guard, then builders; city_pipeline_tick still runs every minute');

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

-- Three Discover cities: the fixture city, one 20 km away (shares deps), one far away.
DELETE FROM public.serving_dirty_keys;
INSERT INTO public.serving_state (key, value, updated_at)
VALUES ('places_backfill_complete_at', to_jsonb(now()), now()) ON CONFLICT (key) DO NOTHING;
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, status,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('t4943b4-city', 'T4943 City', 'United States', 'US', 35.8, -78.65, 'seeded', 35.7, -78.75, 35.9, -78.55),
       ('t4943b4-near', 'T4943 Near', 'United States', 'US', 35.95, -78.55, 'seeded', 35.85, -78.65, 36.05, -78.45),
       ('t4943b4-far', 'T4943 Far', 'United States', 'US', 40.0, -120.0, 'launched', 39.9, -120.1, 40.1, -119.9);
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_settle();
SELECT public.t4943b4_ok((SELECT count(*) FROM public.serving_discover_snapshots) = 3
  AND public.t4943b4_has('49430000-0000-4000-e000-000000000002')
  AND (SELECT count(*) FROM public.serving_discover_deps) > 0,
  'B4-setup three cities built, the fixture city lists its events, deps indexed');

-- ---------------------------------------------------------------------------
-- B4-1. The diff leaves exactly the old body's set, for every anchor.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943b4_old ON COMMIT DROP AS SELECT * FROM public.serving_discover_deps WHERE false;
CREATE TEMP TABLE t4943b4_bad (anchor_key text, label text) ON COMMIT DROP;
DO $d$
DECLARE
  a record;
  w0 bigint;
  w_old bigint := 0;
  w_new bigint := 0;
BEGIN
  FOR a IN SELECT x.anchor_key, x.city_name, x.lat, x.lng, s.payload
           FROM public.serving_discover_anchors x JOIN public.serving_discover_snapshots s USING (anchor_key) LOOP
    PERFORM public.t4943b4_old_refresh_deps(a.anchor_key, a.city_name, a.lat, a.lng, a.payload);
    INSERT INTO t4943b4_old SELECT * FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key;
    -- From the old result: identical set, zero writes.
    w0 := public.t4943b4_writes(ARRAY['serving_discover_deps']);
    PERFORM public.issue_4943_discover_refresh_deps(a.anchor_key, a.city_name, a.lat, a.lng, a.payload);
    w_new := w_new + public.t4943b4_writes(ARRAY['serving_discover_deps']) - w0;
    IF EXISTS (SELECT kind, id FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key
               EXCEPT SELECT kind, id FROM t4943b4_old WHERE anchor_key = a.anchor_key)
       OR EXISTS (SELECT kind, id FROM t4943b4_old WHERE anchor_key = a.anchor_key
               EXCEPT SELECT kind, id FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key) THEN
      INSERT INTO t4943b4_bad VALUES (a.anchor_key, 'unchanged');
    END IF;
    -- From a damaged index: half the rows gone, stale rows of every kind added.
    DELETE FROM public.serving_discover_deps d WHERE d.anchor_key = a.anchor_key AND (hashtext(d.id::text) % 2) = 0;
    INSERT INTO public.serving_discover_deps (kind, id, anchor_key)
    SELECT k, gen_random_uuid(), a.anchor_key FROM unnest(ARRAY['e','b','o','p']::"char"[]) k;
    PERFORM public.issue_4943_discover_refresh_deps(a.anchor_key, a.city_name, a.lat, a.lng, a.payload);
    IF EXISTS (SELECT kind, id FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key
               EXCEPT SELECT kind, id FROM t4943b4_old WHERE anchor_key = a.anchor_key)
       OR EXISTS (SELECT kind, id FROM t4943b4_old WHERE anchor_key = a.anchor_key
               EXCEPT SELECT kind, id FROM public.serving_discover_deps WHERE anchor_key = a.anchor_key) THEN
      INSERT INTO t4943b4_bad VALUES (a.anchor_key, 'damaged');
    END IF;
    -- The old body on an unchanged set rewrites everything.
    w0 := public.t4943b4_writes(ARRAY['serving_discover_deps']);
    PERFORM public.t4943b4_old_refresh_deps(a.anchor_key, a.city_name, a.lat, a.lng, a.payload);
    w_old := w_old + public.t4943b4_writes(ARRAY['serving_discover_deps']) - w0;
  END LOOP;
  RAISE NOTICE 'deps rows % across % anchors; rewrite of unchanged sets: old body % row writes, diff % row writes',
    (SELECT count(*) FROM t4943b4_old), (SELECT count(DISTINCT anchor_key) FROM t4943b4_old), w_old, w_new;
  CREATE TEMP TABLE t4943b4_w ON COMMIT DROP AS SELECT w_old, w_new;
END
$d$;
SELECT public.t4943b4_ok(NOT EXISTS (SELECT 1 FROM t4943b4_bad)
  AND (SELECT count(DISTINCT anchor_key) FROM t4943b4_old) = 3
  AND (SELECT count(DISTINCT kind) FROM t4943b4_old) >= 2,
  'B4-1a for every anchor the diff leaves the same (kind, id) set as the old delete-all-then-insert body, from an equal or a damaged index');
SELECT public.t4943b4_ok((SELECT w_new = 0 AND w_old > 0 FROM t4943b4_w),
  'B4-1b an unchanged dependency set is written with zero row writes (the old body rewrote every row)');
SELECT public.t4943b4_settle();

-- ---------------------------------------------------------------------------
-- B4-2. Idle is idle, and cheap.
-- ---------------------------------------------------------------------------
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() IS NULL, 'B4-2a with nothing queued, changed or near a boundary the guard says idle');
DO $d$
DECLARE t0 timestamptz := clock_timestamp(); ms numeric;
BEGIN
  FOR i IN 1..50 LOOP PERFORM public.issue_4943_serving_tick_due(); END LOOP;
  ms := extract(epoch FROM clock_timestamp() - t0) * 1000 / 50;
  RAISE NOTICE 'idle guard: % ms per call (3 cities)', round(ms, 3);
  PERFORM public.t4943b4_ok(ms < 25, 'B4-2b the idle guard is a handful of indexed reads (mean under 25 ms here; target under 5 ms)');
END
$d$;

-- ---------------------------------------------------------------------------
-- B4-3. Enforced: an idle tick writes nothing at all.
-- ---------------------------------------------------------------------------
SELECT public.t4943b4_enforce(true);
CREATE TEMP TABLE t4943b4_m ON COMMIT DROP AS SELECT public.t4943b4_serving_writes() AS w, public.t4943b4_counters() AS c;
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok(public.t4943b4_serving_writes() = (SELECT w FROM t4943b4_m)
  AND public.t4943b4_counters() = (SELECT c FROM t4943b4_m),
  'B4-3 enforced idle tick: no deps, snapshot, watermark or counter write');

-- ---------------------------------------------------------------------------
-- B4-4. Dirty → rebuilt (enforced).
-- ---------------------------------------------------------------------------
-- A new event (cold change log).
CREATE TEMP TABLE t4943b4_new ON COMMIT DROP AS
SELECT ('49430000-0000-4000-e000-000000000041')::uuid AS id;
INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, city,
  location_geo, location_text, published_at, pass_mingla_fee, pass_service_fee, rsvp_discoverable,
  party_types, vibe_tags, music_genres, created_at, updated_at)
SELECT id, '49430000-0000-4000-d000-0000000000b1', 'T4943 B4 new', 't4943-ev-41', 'event', 'scheduled', 'public',
  'America/New_York', 'USD', 'T4943 City', point(-78.6382, 35.7796), 'Venue 41', now(), false, false, true,
  ARRAY['rave'], ARRAY['chill'], ARRAY['house'], now(), now()
FROM t4943b4_new;
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
SELECT id, now() - interval '30 days', now() - interval '30 days' + interval '3 hours', 'America/New_York', true FROM t4943b4_new;
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
SELECT id, now() + interval '4 days', now() + interval '4 days 3 hours', 'America/New_York', false FROM t4943b4_new;
INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, quantity_total, sold_count, is_unlimited,
  min_purchase_qty, max_purchase_qty, available_online, available_in_person, display_order, is_hidden, is_disabled)
SELECT id, 'General', 3000, 'USD', false, 100, 0, false, 1, 4, true, true, 0, false, false FROM t4943b4_new;
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() = 'discover_changes', 'B4-4a a new event makes the guard say due (discover_changes)');
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok(public.t4943b4_has('49430000-0000-4000-e000-000000000041')
  AND NOT EXISTS (SELECT 1 FROM public.serving_discover_changes),
  'B4-4b the enforced tick rebuilt the city: the new event is listed');
SELECT public.t4943b4_settle();

-- A purchase-path change (watermark only, no trigger): the card sells out.
CREATE TEMP TABLE t4943b4_v ON COMMIT DROP AS SELECT public.t4943b4_version('T4943 City') AS v;
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() IS NULL, 'B4-4c settled: idle again');
-- (replica role keeps the stamp: the updated_at trigger would date it at the transaction start)
SET LOCAL session_replication_role = replica;
UPDATE public.ticket_types SET sold_count = quantity_total, updated_at = public.t4943b4_later()
WHERE event_id = '49430000-0000-4000-e000-000000000002';
SET LOCAL session_replication_role = origin;
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() = 'watermark', 'B4-4d a sell-out seen only by the watermark makes the guard say due (watermark)');
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok(public.t4943b4_version('T4943 City') > (SELECT v FROM t4943b4_v),
  'B4-4e the enforced tick rebuilt the city with the sell-out (new snapshot version)');
SELECT public.t4943b4_settle();

-- A place cell queued.
INSERT INTO public.serving_dirty_keys (scope, signal_id, cell_id) VALUES ('place_cell', '*', '0:1:1');
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() = 'place_queue', 'B4-4f a queued place cell makes the guard say due (place_queue)');
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok(NOT EXISTS (SELECT 1 FROM public.serving_dirty_keys), 'B4-4g the enforced tick built the queued place cell');
SELECT public.t4943b4_settle();

-- A newly seeded city.
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, status,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('t4943b4-new', 'T4943 Newtown', 'United States', 'US', 30.0, -90.0, 'seeded', 29.9, -90.1, 30.1, -89.9);
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() = 'city_sync', 'B4-4h a newly seeded city makes the guard say due (city_sync)');
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok(public.t4943b4_version('T4943 Newtown') IS NOT NULL, 'B4-4i the enforced tick added and built the new city');
SELECT public.t4943b4_settle();
UPDATE public.seeding_cities SET center_lat = 30.05 WHERE google_place_id = 't4943b4-new';
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() = 'city_sync', 'B4-4j a moved city centre makes the guard say due (city_sync)');
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_settle();
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() IS NULL, 'B4-4k after the move is built the guard is idle again');

-- ---------------------------------------------------------------------------
-- B4-5. Past boundary → rebuilt (enforced).
-- ---------------------------------------------------------------------------
UPDATE public.serving_discover_snapshots SET valid_until = now() - interval '1 second'
WHERE anchor_key = public.issue_4943_discover_city_key('T4943 Far', 'US');
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() = 'boundary', 'B4-5a a snapshot past its valid_until makes the guard say due (boundary)');
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok((SELECT valid_until > now() + interval '1 minute' FROM public.serving_discover_snapshots
  WHERE anchor_key = public.issue_4943_discover_city_key('T4943 Far', 'US')),
  'B4-5b the enforced tick rebuilt the expired city');
SELECT public.t4943b4_settle();
UPDATE public.serving_discover_snapshots SET built_at = now() - interval '10 minutes'
WHERE anchor_key = public.issue_4943_discover_city_key('T4943 Near', 'US');
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() = 'boundary', 'B4-5c a snapshot over 9 minutes old makes the guard say due (boundary)');
SELECT public.t4943b4_settle();
DELETE FROM public.serving_state WHERE key = 'discover_scan_from';
SELECT public.t4943b4_ok(public.issue_4943_serving_tick_due() = 'watermark_unset', 'B4-5d no stored watermark makes the guard say due');
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_settle();

-- ---------------------------------------------------------------------------
-- B4-6. Shadow (switch off): every tick builds; the verdict is counted.
-- ---------------------------------------------------------------------------
SELECT public.t4943b4_enforce(false);
DELETE FROM t4943b4_m;
INSERT INTO t4943b4_m SELECT public.t4943b4_serving_writes(), public.t4943b4_counters();
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok(
  (public.t4943b4_counters()->>'ticks')::bigint = COALESCE(((SELECT c FROM t4943b4_m)->>'ticks')::bigint, 0) + 1
  AND (public.t4943b4_counters()->>'idle')::bigint = COALESCE(((SELECT c FROM t4943b4_m)->>'idle')::bigint, 0) + 1
  AND (public.t4943b4_counters()->>'idle_but_changed')::bigint = COALESCE(((SELECT c FROM t4943b4_m)->>'idle_but_changed')::bigint, 0)
  AND public.t4943b4_counters()->>'enforced' = 'false'
  AND (SELECT (value->>'at')::timestamptz FROM public.serving_state WHERE key = 'discover_scan_from')
      <> (SELECT v FROM t4943b4_clock) - interval '30 seconds',
  'B4-6a shadow idle tick: builders run, verdict counted as idle, idle_but_changed unchanged');
SELECT public.t4943b4_settle();

-- ---------------------------------------------------------------------------
-- B4-7. The shadow counter catches a guard that misses work.
-- ---------------------------------------------------------------------------
SAVEPOINT t4943b4_blind;
CREATE OR REPLACE FUNCTION public.issue_4943_serving_tick_due()
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$ BEGIN RETURN NULL; END; $function$;
DELETE FROM t4943b4_m;
INSERT INTO t4943b4_m SELECT 0, public.t4943b4_counters();
UPDATE public.brands SET name = 'T4943 B4 Renamed' WHERE id = '49430000-0000-4000-d000-0000000000b1';
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok(public.t4943b4_snap('T4943 City') #>> '{events,0,brand,name}' = 'T4943 B4 Renamed'
  AND (public.t4943b4_counters()->>'idle_but_changed')::bigint = COALESCE(((SELECT c FROM t4943b4_m)->>'idle_but_changed')::bigint, 0) + 1
  AND (public.t4943b4_counters()->>'idle_but_built')::bigint = COALESCE(((SELECT c FROM t4943b4_m)->>'idle_but_built')::bigint, 0) + 1
  AND public.t4943b4_counters() #>> '{last_idle_but_changed,at}' IS NOT NULL,
  'B4-7a shadow: a blind guard still builds, and the miss lands in idle_but_changed with its time');
SELECT public.t4943b4_settle();
SELECT public.t4943b4_enforce(true);
UPDATE public.brands SET name = 'T4943 B4 Renamed again' WHERE id = '49430000-0000-4000-d000-0000000000b1';
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok(public.t4943b4_snap('T4943 City') #>> '{events,0,brand,name}' = 'T4943 B4 Renamed'
  AND EXISTS (SELECT 1 FROM public.serving_discover_changes),
  'B4-7b enforced: an idle verdict really skips the build (why the switch waits on idle_but_changed = 0)');
ROLLBACK TO SAVEPOINT t4943b4_blind;

SAVEPOINT t4943b4_broken;
CREATE OR REPLACE FUNCTION public.issue_4943_serving_tick_due()
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$ BEGIN RAISE EXCEPTION 't4943b4 broken guard'; END; $function$;
SELECT public.t4943b4_enforce(true);
UPDATE public.brands SET name = 'T4943 B4 Broken guard' WHERE id = '49430000-0000-4000-d000-0000000000b1';
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943b4_ok(public.t4943b4_snap('T4943 City') #>> '{events,0,brand,name}' = 'T4943 B4 Broken guard'
  AND (public.t4943b4_counters() #>> '{reasons,guard_error}')::bigint >= 1,
  'B4-7c a guard error counts as due: the enforced tick builds');
ROLLBACK TO SAVEPOINT t4943b4_broken;

ROLLBACK;
