-- #4943 step 1 Discover freshness (20290213004943, 20290217004943): executable PostgreSQL 17 proof. BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-DISCOVER-FRESH-PULL | issue #4943 | purchase-path tables (sessions, items, orders, tickets, ticket types, discounts, holds, commitments, memberships, profiles) carry no Discover trigger: Discover writes nothing in those transactions; the builder tick reads the rows changed since the last tick through indexed watermarks (updated_at, hold expiry; a session's lines and an order's lines and tickets change with their session or order) and rebuilds the cities that depend on them; owner-edited tables append keys to a change log the tick resolves.
-- MINGLA-INVARIANT: I-4943-DISCOVER-FRESH | issue #4943 | every table the Discover answer reads (the live dependency closure of the discover_v2_* functions and the snapshot builder) is either a cold table with an issue_4943_discover trigger, read by the tick's watermark, or written only together with a watermarked parent; a snapshot is valid only until the first time boundary that could change it with no write (sale window, discount window, card sale end, trip deadline, stay hold, local midnight; at most 10 minutes), after which it reads as expired and the request uses the legacy RPC. A checkout hold expiring is found by the watermark, not a boundary.
--
-- FAILS-ON-REVERT: without 20290213004943, F-0 lists the untriggered tables and every F block fails;
-- on 6f55ae4278 the helpers fail (the city is registered by a request and found by a recount
-- fingerprint) and F-11e fails (a checkout hold bounded the snapshot).
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943f_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943F FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;
-- A virtual clock (the suite runs in one transaction, where now() never moves):
-- t4943f_reset() runs a tick, moves the clock 10 minutes on and dates the build
-- and the watermark there; t4943f_later() stamps a write after it.
CREATE TEMP TABLE t4943f_clock ON COMMIT DROP AS SELECT clock_timestamp() AS v;
CREATE FUNCTION public.t4943f_later() RETURNS timestamptz LANGUAGE sql AS $f$ SELECT v + interval '1 minute' FROM t4943f_clock $f$;
-- "The next tick rebuilds the city": queued, noted by a cold trigger, or a
-- watermark read finds a changed row the city depends on.
CREATE FUNCTION public.t4943f_queued() RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM public.serving_discover_queue)
      OR EXISTS (SELECT 1 FROM public.serving_discover_changes)
      OR EXISTS (SELECT 1 FROM public.issue_4943_discover_changed_keys(
                   (SELECT (value->>'at')::timestamptz FROM public.serving_state WHERE key = 'discover_scan_from'), clock_timestamp()) c
                 JOIN public.serving_discover_deps d ON d.kind = c.kind AND d.id = c.id
                 JOIN public.serving_discover_snapshots s ON s.anchor_key = d.anchor_key
                 WHERE c.at >= s.built_at - interval '30 seconds')
$f$;
-- Re-baseline: run a tick (builds whatever moved), then clear.
CREATE FUNCTION public.t4943f_reset() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.issue_4943_build_discover(interval '1 minute', 40);
  DELETE FROM public.serving_discover_queue;
  DELETE FROM public.serving_discover_changes;
  UPDATE t4943f_clock SET v = v + interval '10 minutes';
  UPDATE public.serving_discover_snapshots SET built_at = (SELECT v FROM t4943f_clock);
  UPDATE public.serving_state SET value = jsonb_build_object('at', (SELECT v FROM t4943f_clock) - interval '30 seconds')
  WHERE key = 'discover_scan_from';
END
$f$;
-- One tick that keeps the virtual clock.
CREATE FUNCTION public.t4943f_tick() RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  r := public.issue_4943_build_discover(interval '1 minute', 40);
  UPDATE t4943f_clock SET v = v + interval '10 minutes';
  UPDATE public.serving_discover_snapshots SET built_at = (SELECT v FROM t4943f_clock);
  UPDATE public.serving_state SET value = jsonb_build_object('at', (SELECT v FROM t4943f_clock) - interval '30 seconds')
  WHERE key = 'discover_scan_from';
  RETURN r;
END
$f$;
-- Nothing was written by Discover inside the writer's transaction.
CREATE FUNCTION public.t4943f_no_write() RETURNS boolean LANGUAGE sql AS $f$
  SELECT NOT EXISTS (SELECT 1 FROM public.serving_discover_queue) AND NOT EXISTS (SELECT 1 FROM public.serving_discover_changes)
$f$;
CREATE FUNCTION public.t4943f_snap() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_4943_serving_discover('T4943 City', 'US') -> 'snapshot'
$f$;
CREATE FUNCTION public.t4943f_has(p_event text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(public.t4943f_snap() -> 'events') e WHERE e->>'id' = p_event)
$f$;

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
-- F-0. The live dependency closure: every table has a Discover trigger.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943f_closure ON COMMIT DROP AS
WITH RECURSIVE fns(name, depth) AS (
  SELECT unnest(ARRAY['discover_v2_event_base','issue_3281_explorer_date_listable_rows','issue_3281_discover_card_prices',
    'discover_v2_city_context','discover_v2_items','issue_4490_discover_venues_filtered','discover_v2_nearest_city',
    'discover_v2_city_key','issue_4490_flag_on','discover_v2_price_option','discover_v2_price_matches','discover_v2_window',
    'issue_4943_discover_payload']), 0
  UNION
  SELECT m[1], f.depth + 1 FROM fns f
  JOIN pg_proc p ON p.proname = f.name JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
  CROSS JOIN LATERAL regexp_matches(pg_get_functiondef(p.oid), 'public\.([a-z0-9_]+)\s*\(', 'g') m
  WHERE f.depth < 10 AND EXISTS (SELECT 1 FROM pg_proc p2 JOIN pg_namespace n2 ON n2.oid = p2.pronamespace
                                 AND n2.nspname = 'public' WHERE p2.proname = m[1])
), refs AS (
  SELECT DISTINCT m[1] AS rel FROM (SELECT DISTINCT name FROM fns) f
  JOIN pg_proc p ON p.proname = f.name JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
  CROSS JOIN LATERAL regexp_matches(pg_get_functiondef(p.oid), '(?:public\.)?([a-z0-9_]+)', 'g') m
), rels AS (
  SELECT c.oid, c.relname, c.relkind FROM refs JOIN pg_class c ON c.relname = refs.rel
  JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
), view_bases AS (
  SELECT DISTINCT b.oid, b.relname FROM rels v
  JOIN pg_rewrite r ON r.ev_class = v.oid
  JOIN pg_depend d ON d.objid = r.oid AND d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass
  JOIN pg_class b ON b.oid = d.refobjid AND b.relkind IN ('r', 'p') AND b.oid <> v.oid
  WHERE v.relkind IN ('v', 'm')
)
SELECT oid, relname FROM rels WHERE relkind IN ('r', 'p') AND relname NOT LIKE 'serving\_%'
UNION SELECT oid, relname FROM view_bases WHERE relname NOT LIKE 'serving\_%';

-- Tables written only together with a watermarked parent (the parent's
-- updated_at moves in the same transaction).
CREATE TEMP TABLE t4943f_rides ON COMMIT DROP AS SELECT * FROM (VALUES
  ('ticket_checkout_session_items', 'ticket_checkout_sessions'),
  ('ticket_checkout_session_event_dates', 'ticket_checkout_sessions'),
  ('discount_uses', 'ticket_checkout_sessions'),
  ('order_line_items', 'orders'), ('tickets', 'orders'), ('ticket_event_dates', 'orders'),
  ('stay_inventory_hold_slices', 'stay_inventory_holds'), ('stay_inventory_commitments', 'stay_inventory_holds')) r(child, parent);
CREATE FUNCTION pg_temp.t4943f_watermarked(p_rel text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT position('public.' || p_rel || ' ' IN pg_get_functiondef('public.issue_4943_discover_changed_keys(timestamptz, timestamptz)'::regprocedure)) > 0
$f$;
CREATE TEMP TABLE t4943f_uncovered ON COMMIT DROP AS
SELECT c.relname FROM t4943f_closure c
WHERE NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname LIKE 'issue_4943_discover%')
  AND NOT pg_temp.t4943f_watermarked(c.relname)
  AND NOT EXISTS (SELECT 1 FROM t4943f_rides r WHERE r.child = c.relname AND pg_temp.t4943f_watermarked(r.parent));
DO $d$
BEGIN
  RAISE NOTICE 'closure: % tables; uncovered: %', (SELECT count(*) FROM t4943f_closure),
    COALESCE((SELECT string_agg(relname, ', ' ORDER BY relname) FROM t4943f_uncovered), 'none');
END
$d$;
SELECT public.t4943f_ok((SELECT count(*) FROM t4943f_closure) >= 50 AND NOT EXISTS (SELECT 1 FROM t4943f_uncovered),
  'F-0 every table in the live dependency closure of the Discover answer is a cold table with a trigger, read by the tick''s watermark, or written only with a watermarked parent');
SELECT public.t4943f_ok(NOT EXISTS (
  SELECT 1 FROM pg_trigger t
  CROSS JOIN LATERAL (SELECT split_part(encode(t.tgargs, 'escape'), E'\\000', 1) AS mode,
                             split_part(encode(t.tgargs, 'escape'), E'\\000', 2) AS col) a
  WHERE t.tgname = 'issue_4943_discover_src_ins'
    AND (a.mode NOT IN ('global','event','brand','account','ticket_type','session','event_date','discount','offering','hold','place')
      OR (a.mode <> 'global' AND NOT EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid = t.tgrelid AND x.attname = a.col AND NOT x.attisdropped)))),
  'F-0b every source trigger names a known mapping and a real key column');

-- The fixture city is a Discover city; build it.
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, status,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('t4943-city', 'T4943 City', 'United States', 'US', 35.8, -78.65, 'seeded', 35.7, -78.75, 35.9, -78.55);
SELECT public.t4943f_tick() \g /dev/null
SELECT public.t4943f_ok(public.t4943f_has('49430000-0000-4000-e000-000000000002'), 'F-setup the city is built');

-- ---------------------------------------------------------------------------
-- F-1..F-9. Each source, end to end: write → queued (once) → rebuilt answer.
-- ---------------------------------------------------------------------------
SELECT public.t4943f_reset();
UPDATE public.brands SET name = 'T4943 Renamed' WHERE id = '49430000-0000-4000-d000-0000000000b1';
UPDATE public.brands SET name = 'T4943 Renamed again' WHERE id = '49430000-0000-4000-d000-0000000000b1';
SELECT public.t4943f_ok(public.t4943f_queued() AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue),
  'F-1a a brand edit is noted by its cold trigger (no city lookup in the writer''s transaction)');
SELECT public.t4943f_tick() \g /dev/null
SELECT public.t4943f_ok(public.t4943f_snap() #>> '{events,0,brand,name}' = 'T4943 Renamed again', 'F-1 brand rename reaches the snapshot');

SELECT public.t4943f_reset();
INSERT INTO public.ticket_checkout_sessions (event_id, brand_id, buyer_name, buyer_email, buyer_phone_e164, idempotency_key, expires_at, created_at, updated_at)
VALUES ('49430000-0000-4000-e000-000000000002', '49430000-0000-4000-d000-0000000000b1', 'B', 'b@example.test', '+15550000000',
  't4943f-hold', now() + interval '7 minutes', public.t4943f_later(), public.t4943f_later());
SELECT public.t4943f_ok(public.t4943f_queued() AND public.t4943f_no_write(), 'F-2a a checkout hold is found by its watermark and Discover writes nothing in the purchase');
SELECT public.t4943f_reset();
WITH s AS (
  INSERT INTO public.ticket_checkout_sessions (event_id, brand_id, buyer_name, buyer_email, buyer_phone_e164, idempotency_key, expires_at, created_at, updated_at)
  VALUES ('49430000-0000-4000-e000-000000000002', '49430000-0000-4000-d000-0000000000b1', 'B', 'b@example.test', '+15550000000',
    't4943f-hold-2', now() + interval '7 minutes', public.t4943f_later(), public.t4943f_later()) RETURNING id, event_id)
INSERT INTO public.ticket_checkout_session_items (checkout_session_id, ticket_type_id, ticket_name_at_purchase, quantity)
SELECT s.id, t.id, 'General', 1 FROM s JOIN public.ticket_types t ON t.event_id = s.event_id;
SELECT public.t4943f_ok(public.t4943f_queued() AND public.t4943f_no_write(), 'F-2b a held line arrives with its session, whose watermark finds it; Discover writes nothing in the purchase');
SELECT public.t4943f_reset();
INSERT INTO public.orders (event_id, buyer_phone_e164, created_at, updated_at)
VALUES ('49430000-0000-4000-e000-000000000002', '+15550000000', public.t4943f_later(), public.t4943f_later());
SELECT public.t4943f_ok(public.t4943f_queued() AND public.t4943f_no_write(), 'F-2c an order is found by its watermark and Discover writes nothing in the purchase');
SELECT public.t4943f_reset();
WITH o AS (
  INSERT INTO public.orders (event_id, buyer_phone_e164, created_at, updated_at)
  VALUES ('49430000-0000-4000-e000-000000000002', '+15550000001', public.t4943f_later(), public.t4943f_later()) RETURNING id, event_id)
INSERT INTO public.tickets (order_id, ticket_type_id, event_id, qr_code)
SELECT o.id, t.id, o.event_id, 't4943f-qr' FROM o JOIN public.ticket_types t ON t.event_id = o.event_id LIMIT 1;
SELECT public.t4943f_ok(public.t4943f_queued() AND public.t4943f_no_write(), 'F-2d a sold ticket arrives with its order, whose watermark finds it; Discover writes nothing in the purchase');
SELECT public.t4943f_reset();
SET LOCAL session_replication_role = replica;
UPDATE public.ticket_types SET sold_count = quantity_total, updated_at = public.t4943f_later() WHERE event_id = '49430000-0000-4000-e000-000000000002';
SET LOCAL session_replication_role = origin;
SELECT public.t4943f_ok(public.t4943f_queued() AND public.t4943f_no_write(), 'F-2e a sell-out is found by its watermark and Discover writes nothing in the purchase');
SELECT public.t4943f_tick() \g /dev/null
SELECT public.t4943f_ok(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.t4943f_snap() -> 'events') e
  WHERE e->>'id' = '49430000-0000-4000-e000-000000000002' AND jsonb_array_length(e->'dates') > 0),
  'F-2 a sold-out event has no buyable date in the rebuilt snapshot');

SELECT public.t4943f_reset();
INSERT INTO public.admin_internal_brands (brand_id, is_internal, reason, marked_by)
VALUES ('49430000-0000-4000-d000-0000000000b1', true, '#4943 freshness', 'pg17')
ON CONFLICT (brand_id) DO UPDATE SET is_internal = true;
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-3a marking the brand internal queues the city');
SELECT public.t4943f_tick() \g /dev/null
SELECT public.t4943f_ok(jsonb_array_length(public.t4943f_snap() -> 'events') = 0, 'F-3 an internal brand disappears from Discover');
UPDATE public.admin_internal_brands SET is_internal = false WHERE brand_id = '49430000-0000-4000-d000-0000000000b1';
SELECT public.t4943f_tick() \g /dev/null

SELECT public.t4943f_reset();
INSERT INTO public.brand_currency_reconciliations (brand_id, to_currency_code, reason, status)
VALUES ('49430000-0000-4000-d000-0000000000b1', 'USD', 'bank_attached', 'pending');
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-4a a pending currency reconciliation (payments paused) queues the city');
SELECT public.t4943f_tick() \g /dev/null
SELECT public.t4943f_ok(NOT public.t4943f_has('49430000-0000-4000-e000-000000000003')
  AND public.t4943f_has('49430000-0000-4000-e000-000000000005'),
  'F-4 paid events leave Discover while the brand cannot collect; RSVPs stay');
DELETE FROM public.brand_currency_reconciliations WHERE brand_id = '49430000-0000-4000-d000-0000000000b1';
SELECT public.t4943f_tick() \g /dev/null

SELECT public.t4943f_reset();
UPDATE public.events SET deleted_at = now() WHERE id = '49430000-0000-4000-e000-000000000006';
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-5a removing an event queues the city');
SELECT public.t4943f_tick() \g /dev/null
SELECT public.t4943f_ok(NOT public.t4943f_has('49430000-0000-4000-e000-000000000006'), 'F-5 a removed event disappears');

SELECT public.t4943f_reset();
INSERT INTO public.event_private_media_transition_jobs (transition_id, event_id, direction, target_visibility,
  expected_event_updated_at, source_fingerprint, ordinary_read_blocked_at, state)
SELECT gen_random_uuid(), '49430000-0000-4000-e000-000000000009', 'enter_private', 'private', e.updated_at, repeat('a', 64), now(), 'preparing'
FROM public.events e WHERE e.id = '49430000-0000-4000-e000-000000000009';
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-6a a private-media takedown queues the city');
SELECT public.t4943f_tick() \g /dev/null
SELECT public.t4943f_ok(NOT public.t4943f_has('49430000-0000-4000-e000-000000000009'), 'F-6 a taken-down event disappears');

SELECT public.t4943f_reset();
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'discounts_enabled';
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-7a a global switch queues every active city');
SELECT public.t4943f_reset();
INSERT INTO public.program_brand_rollouts (brand_id, program, phase) VALUES ('49430000-0000-4000-d000-0000000000b1', 'discounts', 'pilot');
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-7b a programme rollout queues the city');
SELECT public.t4943f_reset();
INSERT INTO public.brand_discounts (id, brand_id, kind, name, value_type, value_minor, currency, scope_kind, combines_with, status, created_by, created_at, updated_at)
VALUES ('49430000-0000-4000-f000-0000000000d1', '49430000-0000-4000-d000-0000000000b1', 'sale_price', 'T4943 sale', 'set_price', 1000,
  'USD', 'items', 'any', 'active', '49430000-0000-4000-d000-000000000001', public.t4943f_later(), public.t4943f_later());
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-7c a new sale queues the city');
SELECT public.t4943f_reset();
INSERT INTO public.brand_discount_targets (discount_id, target_kind, target_id)
SELECT '49430000-0000-4000-f000-0000000000d1', 'ticket_type', t.id FROM public.ticket_types t WHERE t.event_id = '49430000-0000-4000-e000-000000000003';
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-7d a sale target queues the city');
SELECT public.t4943f_tick() \g /dev/null
SELECT public.t4943f_ok(EXISTS (SELECT 1 FROM jsonb_array_elements(public.t4943f_snap() -> 'events') e,
  jsonb_array_elements(e->'dates') d WHERE e->>'id' = '49430000-0000-4000-e000-000000000003' AND (d->>5)::int = 1000),
  'F-7 a sale price reaches the card dates');

SELECT public.t4943f_reset();
INSERT INTO public.experience_stops (event_id, stop_order, place_name, city, address)
VALUES ('49430000-0000-4000-e000-000000000004', 1, 'Stop', 'T4943 City', '1 Main St');
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-8 an experience stop queues the city');

SELECT public.t4943f_reset();
SET LOCAL session_replication_role = replica;
UPDATE public.creator_accounts SET display_name = 'Owner renamed 4943', updated_at = public.t4943f_later() WHERE id = '49430000-0000-4000-d000-000000000001';
SET LOCAL session_replication_role = origin;
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-9a the owner account queues the city');
SELECT public.t4943f_reset();
SET LOCAL session_replication_role = replica;
UPDATE public.profiles SET email = 'owner-changed-4943@example.test', updated_at = public.t4943f_later() WHERE id = '49430000-0000-4000-d000-000000000001';
SET LOCAL session_replication_role = origin;
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-9b the owner profile queues the city');
SELECT public.t4943f_reset();
INSERT INTO auth.users(id, email) VALUES ('49430000-0000-4000-d000-0000000000f9', 'stranger-4943@example.test');
INSERT INTO public.profiles(id, email) VALUES ('49430000-0000-4000-d000-0000000000f9', 'stranger-4943@example.test');
SELECT public.t4943f_reset();
SET LOCAL session_replication_role = replica;
UPDATE public.profiles SET email = 'stranger-changed-4943@example.test', updated_at = public.t4943f_later() WHERE id = '49430000-0000-4000-d000-0000000000f9';
SET LOCAL session_replication_role = origin;
SELECT public.t4943f_ok(NOT public.t4943f_queued(), 'F-9c other people''s profile edits queue nothing');
SELECT public.t4943f_reset();
UPDATE public.supported_brand_currencies SET display_order = display_order WHERE code = 'USD';
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-9d a global setting queues every active city');

-- Mapping modes without a fixture row are proven on the resolver directly.
SELECT public.t4943f_reset();
SELECT public.issue_4943_discover_enqueue_keys('event_date', ARRAY(SELECT id FROM public.event_dates WHERE event_id = '49430000-0000-4000-e000-000000000002' LIMIT 1));
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-10a an event-date key resolves to the city');
SELECT public.t4943f_reset();
SELECT public.issue_4943_discover_enqueue_keys('session', ARRAY(SELECT id FROM public.ticket_checkout_sessions WHERE idempotency_key = 't4943f-hold'));
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-10b a checkout-session key resolves to the city');
SELECT public.t4943f_reset();
SELECT public.issue_4943_discover_enqueue_keys('ticket_type', ARRAY(SELECT id FROM public.ticket_types WHERE event_id = '49430000-0000-4000-e000-000000000003'));
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-10c a ticket-type key resolves to the city');
SELECT public.t4943f_reset();
SELECT public.issue_4943_discover_enqueue_keys('discount', ARRAY['49430000-0000-4000-f000-0000000000d1'::uuid]);
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-10d a discount key resolves to the city');
SELECT public.t4943f_reset();
SELECT public.issue_4943_discover_enqueue_keys('brand', ARRAY[gen_random_uuid()]);
SELECT public.t4943f_ok(NOT public.t4943f_queued(), 'F-10e an unrelated brand queues nothing');
SELECT public.t4943f_reset();
SELECT public.issue_4943_discover_enqueue_keys('no_such_mode', ARRAY[gen_random_uuid()]);
SELECT public.t4943f_ok(public.t4943f_queued(), 'F-10f an unknown mapping fails closed (every active city)');

-- ---------------------------------------------------------------------------
-- F-11. Time boundaries.
-- ---------------------------------------------------------------------------
SELECT public.t4943f_reset();
SET LOCAL session_replication_role = replica;
UPDATE public.ticket_types SET sale_end_at = now() + interval '4 minutes', updated_at = public.t4943f_later() WHERE event_id = '49430000-0000-4000-e000-000000000007';
SET LOCAL session_replication_role = origin;
SELECT public.t4943f_tick() \g /dev/null
SELECT public.t4943f_ok((SELECT valid_until FROM public.serving_discover_snapshots) <= now() + interval '4 minutes',
  'F-11a a ticket sale closing in 4 minutes bounds the snapshot to that moment');
UPDATE public.serving_discover_snapshots SET valid_until = now() - interval '1 millisecond';
SELECT public.t4943f_ok(public.issue_4943_serving_discover('T4943 City', 'US') ->> 'state' = 'expired',
  'F-11b past the boundary the city reads as expired (the request uses the legacy RPC)');
SELECT (public.t4943f_tick() ->> 'built')::int AS t4943f_rebuilt \gset
SELECT public.t4943f_ok(:t4943f_rebuilt = 1, 'F-11c the next tick rebuilds an expired city');
SELECT public.t4943f_ok(
  public.issue_4943_discover_next_boundary(public.t4943f_snap(), 'US') <=
  ((date_trunc('day', now() AT TIME ZONE 'America/New_York') + interval '1 day') AT TIME ZONE 'America/New_York')
  AND (SELECT valid_until FROM public.serving_discover_snapshots) <= now() + interval '10 minutes',
  'F-11d local midnight and the 10-minute safety net always bound the snapshot');
CREATE TEMP TABLE t4943f_b ON COMMIT DROP AS SELECT public.issue_4943_discover_next_boundary(public.t4943f_snap(), 'US') AS b;
DELETE FROM public.ticket_checkout_sessions WHERE idempotency_key LIKE 't4943f-hold%';
SELECT public.t4943f_ok((SELECT b FROM t4943f_b) = public.issue_4943_discover_next_boundary(public.t4943f_snap(), 'US'),
  'F-11e an open checkout hold does not bound the snapshot (its expiry is found by the watermark), so a rush of holds does not expire it');

-- F-12. A fresh snapshot is not rebuilt each tick; one older than 9 minutes is.
SELECT public.t4943f_reset();
UPDATE public.serving_discover_snapshots SET valid_until = now() + interval '5 minutes', built_at = now();
SELECT (public.t4943f_tick() ->> 'built')::int AS t4943f_idle \gset
UPDATE public.serving_discover_snapshots SET built_at = now() - interval '9 minutes 30 seconds';
SELECT (public.t4943f_tick() ->> 'built')::int AS t4943f_aged \gset
SELECT public.t4943f_ok(:t4943f_idle = 0 AND :t4943f_aged = 1, 'F-12 the 10-minute refresh is only a safety net');

ROLLBACK;
