-- #4943 step 1 Discover snapshots (20290212004943 .. 20290217004943): executable PostgreSQL 17 proof. BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-DISCOVER-A2 | issue #4943 | a Discover city snapshot is a superset: every event discover_v2_event_base lists for any place within reach of the city centre (and the experiences, venues, stays and city-context candidates likewise), each with the place facts the legacy SQL tests, its buyable dates in card order, and only the fields the client needs.
-- MINGLA-INVARIANT: I-4943-DISCOVER-CITIES | issue #4943 | anchors are the server-defined Discover cities only (seeding_cities seeded or launched), synced by the builder tick; there is no registration function, no registrations table and no client-supplied anchor; the public read takes a name and a country only and tells 'unknown', 'unbuilt', 'expired' and 'built' apart.
-- MINGLA-INVARIANT: I-4943-DISCOVER-PULL | issue #4943 | no Discover trigger runs in a purchase or other high-write transaction; the tick finds changed high-write rows by indexed watermarks (updated_at, hold expiry) since the previous tick, never by recounting, maps them through serving_discover_deps to the cities that depend on them, and rebuilds each such city once; the queue is unique per city, changed and unbuilt cities go first, and a tick builds at most p_max_builds cities within its budget.
-- MINGLA-INVARIANT: I-4943-DISCOVER-A3 | issue #4943 | the public read never returns an expired snapshot, rejects malformed names and countries, and is the only Discover serving function anon may call.
-- MINGLA-INVARIANT: I-4943-DISCOVER-A4 | issue #4943 | the Discover builder adds no cron slot: it runs inside issue_4943_build_serving_tick after the place builder, each in its own error trap.
--
-- FAILS-ON-REVERT: without 20290212004943 every block fails (the tables, builder and read do not
-- exist); on 6f55ae4278 R-1/R-2/B-1/B-2 fail (client registration, grid anchors, a recount
-- fingerprint), C-1/C-8 fail (per-anchor snapshots, no place facts) and D-*/Q-* fail (no
-- watermark detection, no dependency index, no build cap or priority).
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943d_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943D FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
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

-- Experiences: 12 in the city (stops at the anchor), intents spread, free and
-- paid places, dates tomorrow / the weekend / +3 days / +20 days.
CREATE TEMP TABLE t4943d_x ON COMMIT DROP AS
SELECT i, ('49430000-0000-4000-e100-' || lpad(i::text, 12, '0'))::uuid AS id,
  (ARRAY['adventurous','first-date','romantic','group-fun'])[1 + i % 4] AS intent
FROM generate_series(1, 12) AS i;
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, currency, city,
  published_at, experience_intents, capacity_scope, booking_spacing_minutes, min_notice_minutes, created_at, updated_at)
SELECT id, '49430000-0000-4000-d000-0000000000b1', '49430000-0000-4000-d000-000000000001', 'T4943 experience ' || i,
  't4943-x-' || i, 'experience', 'scheduled', 'public', 'America/New_York', 'USD', 'T4943 City', now(),
  ARRAY[intent] || CASE WHEN i % 3 = 0 THEN ARRAY['group-fun'] ELSE ARRAY[]::text[] END, 'total', 60, 0, now(), now()
FROM t4943d_x;
INSERT INTO public.experience_stops(event_id, stop_order, place_name, address, city, country_code, lat, lng)
SELECT id, 0, 'Stop ' || i, '1 Main St', 'T4943 City', 'US', 35.78 + i / 1000.0, -78.64 FROM t4943d_x;
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
SELECT x.id, s.start_at, s.start_at + interval '2 hours', 'America/New_York', s.n = 1
FROM t4943d_x x
CROSS JOIN LATERAL (VALUES
  (1, CASE WHEN x.i % 2 = 0 THEN ((date_trunc('day', now() AT TIME ZONE 'America/New_York') + interval '1 day 10 hours') AT TIME ZONE 'America/New_York') END),
  (2, CASE WHEN x.i % 3 = 0 THEN ((date_trunc('day', now() AT TIME ZONE 'America/New_York')
      + ((6 - extract(isodow FROM now() AT TIME ZONE 'America/New_York')::int + 7) % 7) * interval '1 day'
      + interval '11 hours') AT TIME ZONE 'America/New_York') END),
  (3, now() + interval '3 days' + x.i * interval '13 minutes'),
  (4, now() + interval '20 days' + x.i * interval '17 minutes')
) AS s(n, start_at)
WHERE s.start_at IS NOT NULL AND s.start_at > now();
INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, quantity_total, is_unlimited,
  min_purchase_qty, max_purchase_qty, available_online, available_in_person, display_order)
SELECT id, 'Place', CASE WHEN i % 4 = 0 THEN 0 ELSE (ARRAY[2000, 5000, 9000])[1 + i % 3] END, 'USD', i % 4 = 0,
  50, false, 1, 4, true, false, 0
FROM t4943d_x;

-- Trips: 6 from the US, destinations and departures spread, master dates this
-- month and next month, one past its booking deadline.
CREATE TEMP TABLE t4943d_t ON COMMIT DROP AS
SELECT i, ('49430000-0000-4000-e200-' || lpad(i::text, 12, '0'))::uuid AS id,
  (ARRAY['Lisbon','Accra','Tulum'])[1 + i % 3] AS dest, (ARRAY['PT','GH','MX'])[1 + i % 3] AS dest_cc,
  (ARRAY['Raleigh','Atlanta'])[1 + i % 2] AS dep
FROM generate_series(1, 6) AS i;
INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, city,
  published_at, destination_text, theme, booking_deadline, created_at, updated_at)
SELECT id, '49430000-0000-4000-d000-0000000000b1', 'T4943 trip ' || i, 't4943-t-' || i, 'trip', 'scheduled', 'public',
  'America/New_York', 'USD', 'T4943 City', now(), 'To ' || dest,
  jsonb_build_object('business_trip', jsonb_build_object('destinationCity', dest, 'destinationCountryCode', dest_cc,
    'departureCity', dep, 'departureCountryCode', 'US')),
  CASE WHEN i = 6 THEN now() - interval '1 hour' END, now(), now()
FROM t4943d_t;
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
SELECT id, CASE WHEN i % 2 = 0 THEN now() + interval '2 days' ELSE date_trunc('month', now()) + interval '1 month 5 days' END,
  CASE WHEN i % 2 = 0 THEN now() + interval '6 days' ELSE date_trunc('month', now()) + interval '1 month 9 days' END,
  'America/New_York', true
FROM t4943d_t;
WITH tt AS (
  INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, quantity_total, is_unlimited,
    min_purchase_qty, max_purchase_qty, available_online, available_in_person, display_order)
  SELECT id, 'Package', 50000 + i * 1000, 'USD', false, 20, false, 1, 4, true, false, 0 FROM t4943d_t
  RETURNING id, event_id
)
INSERT INTO public.trip_pricing_tiers(event_id, ticket_type_id, tier_name) SELECT event_id, id, 'Package' FROM tt;
-- FIXTURE-END

-- Test clock: the suite runs in one transaction, where now() never moves. A
-- virtual clock stands in: t4943d_tick() builds, then moves the clock 10
-- minutes on and dates the build and the watermark there, so only writes
-- stamped after it (t4943d_later(), one minute past the clock) count as
-- changes since the build, as in production.
CREATE TEMP TABLE t4943d_clock ON COMMIT DROP AS SELECT clock_timestamp() AS v;
CREATE FUNCTION pg_temp.t4943d_tick(p_max integer DEFAULT 40) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  r := public.issue_4943_build_discover(interval '1 minute', p_max);
  UPDATE t4943d_clock SET v = v + interval '10 minutes';
  UPDATE public.serving_discover_snapshots SET built_at = (SELECT v FROM t4943d_clock);
  UPDATE public.serving_state SET value = jsonb_build_object('at', (SELECT v FROM t4943d_clock) - interval '30 seconds')
  WHERE key = 'discover_scan_from';
  RETURN r;
END
$f$;
CREATE FUNCTION pg_temp.t4943d_later() RETURNS timestamptz LANGUAGE sql AS $f$ SELECT v + interval '1 minute' FROM t4943d_clock $f$;
CREATE FUNCTION pg_temp.t4943d_city() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_4943_serving_discover('T4943 City', 'US') -> 'snapshot'
$f$;

-- ---------------------------------------------------------------------------
-- R. Server-defined cities, the unknown and unbuilt states, the build.
-- ---------------------------------------------------------------------------
DELETE FROM public.serving_discover_queue;
SELECT public.t4943d_ok(public.issue_4943_serving_discover('T4943 City', 'US') ->> 'state' = 'unknown'
  AND public.issue_4943_serving_discover('T4943 City', 'US') -> 'snapshot' = 'null'::jsonb,
  'R-1 a name that is not a Discover city reads as unknown, with no snapshot');
SELECT public.t4943d_ok(to_regprocedure('public.issue_4943_discover_request(text, text, double precision, double precision, text)') IS NULL
  AND to_regprocedure('public.issue_4943_discover_request(text, text, double precision, double precision)') IS NULL
  AND to_regclass('public.serving_discover_registrations') IS NULL
  AND to_regprocedure('public.issue_4943_discover_hot_fp(jsonb)') IS NULL
  AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'issue_4943_serving_discover' AND pronargs <> 2),
  'R-2 nothing registers a city from a request: no registration function or table, no recount fingerprint, a name-and-country read only');
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, status,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('t4943-city', 'T4943 City', 'United States', 'US', 35.8, -78.65, 'seeded', 35.7, -78.75, 35.9, -78.55),
       ('t4943-draft', 'T4943 Draft', 'United States', 'US', 35.0, -78.0, 'draft', 34.9, -78.1, 35.1, -77.9);
SELECT public.issue_4943_discover_sync_cities() \g /dev/null
SELECT public.t4943d_ok(public.issue_4943_serving_discover('T4943 City', 'US') ->> 'state' = 'unbuilt'
  AND public.issue_4943_serving_discover('T4943 Draft', 'US') ->> 'state' = 'unknown'
  AND (SELECT count(*) FROM public.serving_discover_anchors) = 1
  AND (SELECT priority FROM public.serving_discover_queue) = 0,
  'R-3 a seeded city becomes an anchor, queued first; a draft city does not');
SELECT (pg_temp.t4943d_tick() ->> 'built')::int AS t4943d_built \gset
SELECT public.t4943d_ok(:t4943d_built = 1 AND public.issue_4943_serving_discover('T4943 City', 'US') ->> 'state' = 'built'
  AND jsonb_array_length(pg_temp.t4943d_city() -> 'events') >= 30,
  'R-4 the builder builds the city and the read returns it');

-- ---------------------------------------------------------------------------
-- C. Content: a superset with place facts, only client fields.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943d_snap ON COMMIT DROP AS SELECT pg_temp.t4943d_city() AS s;
SELECT public.t4943d_ok(
  (SELECT array_agg(e->>'id' ORDER BY e->>'id') FROM t4943d_snap, jsonb_array_elements(s->'events') e)
  = (SELECT array_agg(b.row->>'id' ORDER BY b.row->>'id') FROM public.discover_v2_event_base(ARRAY['T4943 City'], now(), NULL, NULL, NULL, NULL, -78.65, 35.8,
      public.issue_4943_discover_cover_km(50)) b(row))
  AND NOT EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e
    WHERE e #>> '{geo,r}' IS DISTINCT FROM '50' OR (e->'geo'->'g' IS NULL AND e->'geo'->'n' IS NULL AND e->'geo'->'o' IS NULL)),
  'C-1 the city holds every event discover_v2_event_base lists over the cover radius, each with its place facts');
SELECT public.t4943d_ok(NOT EXISTS (
  SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e
  JOIN public.events ev ON ev.id = (e->>'id')::uuid
  WHERE (e->'geo'->'g') IS DISTINCT FROM CASE WHEN ev.location_geo IS NULL THEN NULL ELSE jsonb_build_array(
    public.issue_4420_stop_coordinate(ev.theme, (ev.location_geo)[1]), public.issue_4420_stop_coordinate(ev.theme, (ev.location_geo)[0])) END),
  'C-2 an event''s published point is the one the legacy SQL measures (a withheld address rounded, as discover_v2_event_base rounds it)');
SELECT public.t4943d_ok(NOT EXISTS (
  SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e
  WHERE (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e) k) <> ARRAY['brand','coverType','coverUrl','coveredUntil','currency','dates','geo','id','more',
    'musicGenres','partyTypes','slug','timezone','title','type','venueOrPlace','vibeTags']),
  'C-3 each event carries only the fields the client needs');
SELECT public.t4943d_ok((SELECT array_agg(k ORDER BY k COLLATE "C") FROM t4943d_snap, jsonb_object_keys(s) k)
  = ARRAY['city','cityKey','ctx','events','experiences','stays','staysEnabled','tripMeta','trips','venueChipKeys','venues','venuesKind']
  AND (SELECT s->'city' FROM t4943d_snap) = '{"lat": 35.8, "lng": -78.65, "reachKm": 40}'::jsonb,
  'C-4 the snapshot carries only the documented sections and its centre and reach');
SELECT public.t4943d_ok(
  EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e WHERE e->>'id' = '49430000-0000-4000-e000-000000000033' AND (e->>'more')::boolean
          AND jsonb_array_length(e->'dates') BETWEEN 8 AND 10)
  AND NOT EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e WHERE e->>'id' = '49430000-0000-4000-e000-000000000026'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(e->'dates')))
  AND EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e WHERE e->>'id' = '49430000-0000-4000-e000-000000000035'
          AND jsonb_array_length(e->'dates') = 1),
  'C-5 a long series keeps 9 days and is marked; a sold-out event has no buyable date; an in-progress date is not a card date');
SELECT public.t4943d_ok(
  (SELECT array_agg(e->>'id' ORDER BY e->>'id') FROM t4943d_snap, jsonb_array_elements(s->'trips') e)
  = (SELECT array_agg(i->>'id' ORDER BY i->>'id') FROM jsonb_array_elements(public.discover_v2_items('trips', ARRAY['T4943 City'], 35.8, -78.65, 50,
      'America/New_York', '{"_countryCode":"US"}'::jsonb, 0, 50) -> 'items') i)
  AND (SELECT s->'tripMeta' FROM t4943d_snap) = public.discover_v2_items('trips', ARRAY['T4943 City'], 35.8, -78.65, 50,
      'America/New_York', '{"_countryCode":"US"}'::jsonb, 0, 1) -> 'facetOptions'
  AND (SELECT count(*) FROM t4943d_snap, jsonb_array_elements(s->'experiences')) >= 10
  AND NOT EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'experiences') e WHERE e #>> '{geo,r}' IS DISTINCT FROM '50')
  AND (SELECT count(*) FROM t4943d_snap, jsonb_array_elements(s->'trips')) >= 4,
  'C-6 trips and trip options are exactly the legacy lists (by country); experiences carry their place facts');
SELECT public.t4943d_ok(NOT EXISTS (
  SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'experiences') e
  WHERE (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e) k) <> ARRAY['brand','canCollect','coverType','coverUrl',
    'coveredUntil','currency','dates','firstPlace','geo','id','intents','more','slug','stops','timezone','title'])
  AND NOT EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'trips') e
  WHERE (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e) k) <> ARRAY['bookingDeadline','brand','coverType','coverUrl',
    'currency','destination','destinationText','endsAtUtc','id','leavingFrom','listMinor','saleEndsAt','saleMinor','slug','startsAtUtc','timezone','title']),
  'C-7 experiences and trips carry only the fields the client needs');
-- Any place within reach: what the legacy SQL lists there is in the city snapshot.
SELECT public.t4943d_ok(NOT EXISTS (
  SELECT 1 FROM (VALUES (35.8, -78.65), (35.7796, -78.6382), (35.448, -78.68), (36.12, -78.62), (35.75, -78.22)) pl(lat, lng),
    LATERAL jsonb_array_elements(public.discover_v2_items('events', ARRAY['T4943 City'], pl.lat, pl.lng, 50, 'America/New_York', '{}'::jsonb, 0, 50) -> 'items'
      || public.discover_v2_items('experiences', ARRAY['T4943 City'], pl.lat, pl.lng, 50, 'America/New_York', '{}'::jsonb, 0, 50) -> 'items') card
  WHERE NOT EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events' || s->'experiences') e WHERE e->>'id' = card->>'id'))
  AND NOT EXISTS (
  SELECT 1 FROM (VALUES (35.8, -78.65), (35.448, -78.68), (36.12, -78.62)) pl(lat, lng),
    LATERAL public.discover_v2_event_base(ARRAY['T4943 City'], now(), now() + interval '120 days', NULL, NULL, NULL, pl.lng, pl.lat, 50) b(row)
  WHERE NOT EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'ctx') c WHERE c->>'k' = 'event' AND c->>'i' = b.row->>'id')),
  'C-8 for places anywhere within reach, every legacy event, experience and context candidate is in the city snapshot');

-- ---------------------------------------------------------------------------
-- D. Detection: indexed watermarks through the dependency index.
-- ---------------------------------------------------------------------------
SELECT public.t4943d_ok(NOT EXISTS (SELECT 1 FROM public.serving_discover_queue)
  AND EXISTS (SELECT 1 FROM public.serving_discover_deps WHERE kind = 'e' AND id = '49430000-0000-4000-e000-000000000002')
  AND NOT EXISTS (SELECT 1 FROM public.serving_discover_deps WHERE kind = 'e' AND id = '49430000-0000-4000-e000-000000000039'),
  'D-0 after the build the queue is empty and the city depends on its events, not on the far one');
SELECT (pg_temp.t4943d_tick() ->> 'moved')::int AS t4943d_quiet \gset
SELECT public.t4943d_ok(:t4943d_quiet = 0, 'D-1 a tick with no change rebuilds nothing');
SET LOCAL session_replication_role = replica;
UPDATE public.events SET title = 'T4943 renamed', updated_at = pg_temp.t4943d_later() WHERE id = '49430000-0000-4000-e000-000000000002';
SET LOCAL session_replication_role = origin;
SELECT public.t4943d_ok(NOT EXISTS (SELECT 1 FROM public.serving_discover_queue)
  AND NOT EXISTS (SELECT 1 FROM public.serving_discover_changes)
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.t4943d_city() -> 'events') e WHERE e->>'title' = 'T4943 renamed'),
  'D-2 an event edit writes nothing for Discover in the writer''s transaction');
SELECT (pg_temp.t4943d_tick() ->> 'moved')::int AS t4943d_moved \gset
SELECT public.t4943d_ok(:t4943d_moved = 1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.t4943d_city() -> 'events') e
  WHERE e->>'title' = 'T4943 renamed'), 'D-3 the next tick finds it by its watermark and rebuilds the city');
SET LOCAL session_replication_role = replica;
UPDATE public.ticket_types SET price_cents = 99999, updated_at = pg_temp.t4943d_later() WHERE event_id = '49430000-0000-4000-e000-000000000003';
SET LOCAL session_replication_role = origin;
SELECT (pg_temp.t4943d_tick() ->> 'moved')::int AS t4943d_price \gset
SET LOCAL session_replication_role = replica;
UPDATE public.events SET title = 'T4943 far edit', updated_at = pg_temp.t4943d_later() WHERE id = '49430000-0000-4000-e000-000000000039';
SET LOCAL session_replication_role = origin;
SELECT (pg_temp.t4943d_tick() ->> 'moved')::int AS t4943d_far \gset
SET LOCAL session_replication_role = replica;
UPDATE public.event_dates SET end_at = end_at + interval '1 minute', updated_at = pg_temp.t4943d_later()
WHERE event_id = '49430000-0000-4000-e000-000000000014' AND NOT is_master;
SET LOCAL session_replication_role = origin;
SELECT (pg_temp.t4943d_tick() ->> 'moved')::int AS t4943d_date \gset
SELECT public.t4943d_ok(:t4943d_price = 1 AND :t4943d_far = 0 AND :t4943d_date = 1,
  'D-4 a ticket price edit and a suburb date edit rebuild the city; an edit 1,700 km away does not');
-- A checkout hold placed, and one expiring with no write at all.
SET LOCAL session_replication_role = replica;
INSERT INTO public.ticket_checkout_sessions (id, event_id, brand_id, buyer_name, buyer_email, buyer_phone_e164, idempotency_key,
  expires_at, created_at, updated_at)
VALUES ('49430000-0000-4000-f000-0000000000a1', '49430000-0000-4000-e000-000000000004', '49430000-0000-4000-d000-0000000000b1',
  'B', 'b@example.test', '+15550000000', 't4943d-hold', pg_temp.t4943d_later() + interval '10 minutes', pg_temp.t4943d_later(), pg_temp.t4943d_later());
SET LOCAL session_replication_role = origin;
SELECT (pg_temp.t4943d_tick() ->> 'moved')::int AS t4943d_hold \gset
SET LOCAL session_replication_role = replica;
UPDATE public.ticket_checkout_sessions SET updated_at = now() - interval '1 hour', expires_at = clock_timestamp() + interval '40 seconds'
WHERE id = '49430000-0000-4000-f000-0000000000a1';
SET LOCAL session_replication_role = origin;
SELECT public.t4943d_ok(:t4943d_hold = 1
  AND EXISTS (SELECT 1 FROM public.issue_4943_discover_changed_keys(clock_timestamp(), clock_timestamp() + interval '1 minute') c
              WHERE c.kind = 'e' AND c.id = '49430000-0000-4000-e000-000000000004')
  AND NOT EXISTS (SELECT 1 FROM public.issue_4943_discover_changed_keys(clock_timestamp(), clock_timestamp() + interval '10 seconds') c
              WHERE c.kind = 'e' AND c.id = '49430000-0000-4000-e000-000000000004'),
  'D-5 a checkout hold placed rebuilds the city; a hold expiring is a change at its expiry, with no write');
INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, city, published_at, created_at, updated_at)
VALUES ('49430000-0000-4000-e000-000000000099', '49430000-0000-4000-d000-0000000000b1', 'T4943 new', 't4943-new', 'event', 'scheduled',
  'public', 'America/New_York', 'USD', 'T4943 City', now(), now(), now());
SELECT public.t4943d_ok(EXISTS (SELECT 1 FROM public.serving_discover_changes WHERE mode = 'event' AND key = '49430000-0000-4000-e000-000000000099'),
  'D-6 a new event (in no dependency index yet) is noted by its own cold trigger');
SELECT pg_temp.t4943d_tick() \g /dev/null
SELECT public.t4943d_ok(NOT EXISTS (SELECT 1 FROM public.serving_discover_changes)
  AND EXISTS (SELECT 1 FROM public.serving_discover_deps WHERE kind = 'e' AND id = '49430000-0000-4000-e000-000000000099'),
  'D-7 the tick resolves the change, rebuilds the city and now depends on the new event');
SELECT public.t4943d_ok(
  (SELECT bool_and(EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
     WHERE i.indrelid = t.tbl::regclass AND a.attname = t.col))
   FROM (VALUES ('public.ticket_checkout_sessions', 'updated_at'), ('public.ticket_checkout_sessions', 'expires_at'),
     ('public.orders', 'updated_at'), ('public.ticket_types', 'updated_at'), ('public.event_dates', 'updated_at'),
     ('public.events', 'updated_at'), ('public.brand_discounts', 'updated_at'), ('public.stay_inventory_holds', 'updated_at'),
     ('public.stay_inventory_holds', 'expires_at'), ('public.venue_membership_subscriptions', 'updated_at'),
     ('public.profiles', 'updated_at'), ('public.creator_accounts', 'updated_at')) t(tbl, col))
  AND position('count(' IN lower(pg_get_functiondef('public.issue_4943_discover_changed_keys(timestamptz, timestamptz)'::regprocedure))) = 0,
  'D-8 every watermark read has a leading index on its column, and detection counts nothing');

-- ---------------------------------------------------------------------------
-- Q. One rebuild per city per tick, a capped tick, changed cities first.
-- ---------------------------------------------------------------------------
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, status,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
SELECT 't4943-q' || n, 'T4943 Q' || n, 'United States', 'US', 30 + n, -100, 'seeded', 29 + n, -101, 31 + n, -99
FROM generate_series(1, 3) n;
SELECT pg_temp.t4943d_tick() \g /dev/null
SELECT public.t4943d_ok((SELECT count(*) FROM public.serving_discover_snapshots) = 4, 'Q-0 four cities built');
SET LOCAL session_replication_role = replica;
UPDATE public.events SET title = 'T4943 a', updated_at = pg_temp.t4943d_later() WHERE id = '49430000-0000-4000-e000-000000000002';
UPDATE public.events SET title = 'T4943 b', updated_at = pg_temp.t4943d_later() WHERE id = '49430000-0000-4000-e000-000000000003';
UPDATE public.ticket_types SET price_cents = 4200, updated_at = pg_temp.t4943d_later() WHERE event_id = '49430000-0000-4000-e000-000000000004';
SET LOCAL session_replication_role = origin;
-- Three aged cities were queued before the change.
UPDATE public.serving_discover_snapshots s SET built_at = now() - interval '1 hour'
FROM public.serving_discover_anchors a WHERE a.anchor_key = s.anchor_key AND a.city_name LIKE 'T4943 Q%';
INSERT INTO public.serving_discover_queue (anchor_key, priority)
SELECT anchor_key, 2 FROM public.serving_discover_anchors WHERE city_name LIKE 'T4943 Q%';
SELECT pg_temp.t4943d_tick(1) AS t4943d_capped \gset
SELECT public.t4943d_ok((:'t4943d_capped'::jsonb ->> 'built')::int = 1 AND (:'t4943d_capped'::jsonb ->> 'moved')::int = 1
  AND (:'t4943d_capped'::jsonb ->> 'queued_after')::int = 3
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.t4943d_city() -> 'events') e WHERE e->>'title' = 'T4943 b')
  AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue q JOIN public.serving_discover_anchors a USING (anchor_key) WHERE a.city_name = 'T4943 City'),
  'Q-1 three changes to one city in a tick rebuild it once, first, ahead of three aged cities; the cap of 1 leaves those queued');
SELECT (pg_temp.t4943d_tick(40) ->> 'built')::int AS t4943d_rest \gset
SELECT public.t4943d_ok(:t4943d_rest = 3 AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue),
  'Q-2 the next tick builds the rest, each once');
UPDATE public.seeding_cities SET status = 'draft' WHERE google_place_id = 't4943-q1';
SELECT pg_temp.t4943d_tick() \g /dev/null
SELECT public.t4943d_ok(public.issue_4943_serving_discover('T4943 Q1', 'US') ->> 'state' = 'unknown'
  AND NOT EXISTS (SELECT 1 FROM public.serving_discover_deps d WHERE NOT EXISTS (SELECT 1 FROM public.serving_discover_anchors a WHERE a.anchor_key = d.anchor_key)),
  'Q-3 a city no longer seeded is dropped with its snapshot and dependencies');
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, status,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('t4943-near', 'T4943 Near', 'United States', 'US', 35.8, -78.0, 'seeded', 35.7, -78.1, 35.9, -77.9);
SELECT pg_temp.t4943d_tick() \g /dev/null
SET LOCAL session_replication_role = replica;
UPDATE public.events SET title = 'T4943 c', updated_at = pg_temp.t4943d_later() WHERE id = '49430000-0000-4000-e000-000000000002';
SET LOCAL session_replication_role = origin;
SELECT pg_temp.t4943d_tick(1) AS t4943d_own \gset
SELECT public.t4943d_ok((:'t4943d_own'::jsonb ->> 'moved')::int = 2
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.t4943d_city() -> 'events') e WHERE e->>'title' = 'T4943 c')
  AND EXISTS (SELECT 1 FROM public.serving_discover_queue q JOIN public.serving_discover_anchors a USING (anchor_key)
              WHERE a.city_name = 'T4943 Near' AND q.priority = 1),
  'Q-4 a change seen by two cities rebuilds the city it happened in first (its own event), the one 60 km away next');

-- ---------------------------------------------------------------------------
-- E. Expiry and refresh.
-- ---------------------------------------------------------------------------
UPDATE public.serving_discover_snapshots SET valid_until = now() - interval '1 second';
SELECT public.t4943d_ok(public.issue_4943_serving_discover('T4943 City', 'US') ->> 'state' = 'expired'
  AND public.issue_4943_serving_discover('T4943 City', 'US') -> 'snapshot' = 'null'::jsonb,
  'E-1 an expired snapshot is never returned');
SELECT (pg_temp.t4943d_tick() ->> 'built')::int AS t4943d_rebuilt \gset
SELECT public.t4943d_ok(:t4943d_rebuilt = (SELECT count(*) FROM public.serving_discover_anchors)
  AND public.issue_4943_serving_discover('T4943 City', 'US') ->> 'state' = 'built',
  'E-2 the builder refreshes expired cities on its own');

-- ---------------------------------------------------------------------------
-- B. Input bounds.
-- ---------------------------------------------------------------------------
SELECT public.t4943d_ok(
  public.issue_4943_serving_discover('', 'US') IS NULL
  AND public.issue_4943_serving_discover(repeat('x', 81), 'US') IS NULL
  AND public.issue_4943_serving_discover('City', 'us') IS NULL
  AND public.issue_4943_serving_discover('City', 'USA') IS NULL
  AND public.issue_4943_serving_discover('City', NULL) IS NULL
  AND public.issue_4943_serving_discover(NULL, 'US') IS NULL
  AND public.issue_4943_serving_discover('Morrisville', 'US') ->> 'state' = 'unknown',
  'B-1 malformed names and countries read as nothing; any other name is unknown');
SELECT public.t4943d_ok(
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'serving_discover_queue_anchor_key' AND contype = 'u')
  AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'serving_discover_anchors' AND column_name = 'last_requested_at'),
  'B-2 the queue holds each city once; anchors carry no request bookkeeping');

-- ---------------------------------------------------------------------------
-- G. Grants and triggers.
-- ---------------------------------------------------------------------------
SELECT public.t4943d_ok(NOT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(role)
  WHERE n.nspname = 'public' AND p.proname LIKE 'issue_4943_%'
    AND p.proname NOT IN ('issue_4943_serving_place_cell', 'issue_4943_serving_discover')
    AND has_function_privilege(r.role, p.oid, 'EXECUTE')),
  'G-1 only the two snapshot reads are callable by anon or authenticated');
SELECT public.t4943d_ok(NOT EXISTS (
  SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  -- [TEST-MOD-APPROVED #4943] combined step B: B5 (20290311034943) owns the issue_4943_search_dirty_* public-search
  -- dirty-row triggers on events, event_dates, ticket_types and creator_accounts; they are not Discover triggers.
  -- issue_4943_b6_order_contact_source (20290415004943) is not one either: it fires only when an order's buyer email or phone columns are updated, and marks brand reach.
  WHERE t.tgname LIKE 'issue_4943%' AND t.tgname NOT LIKE 'issue\_4943\_search\_dirty\_%' AND t.tgname <> 'issue_4943_b6_order_contact_source' AND c.relname = ANY(ARRAY['event_dates', 'ticket_types', 'ticket_checkout_sessions',
    'ticket_checkout_session_items', 'ticket_checkout_session_event_dates', 'orders', 'order_line_items', 'tickets',
    'ticket_event_dates', 'discount_uses', 'brand_discounts', 'stay_inventory_holds',
    'stay_inventory_hold_slices', 'stay_inventory_commitments', 'venue_membership_subscriptions', 'profiles', 'creator_accounts']))
  AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.events'::regclass AND t.tgname LIKE 'issue_4943%'
    AND t.tgname NOT IN ('issue_4943_discover_event_new', 'issue_4943_discover_event_moved')
    AND t.tgname NOT LIKE 'issue\_4943\_search\_dirty\_%'),
  'G-0 no Discover trigger on any purchase-path table (events keeps only the insert / place-change triggers)');
SELECT public.t4943d_ok(
  has_function_privilege('anon', 'public.issue_4943_serving_discover(text, text)', 'EXECUTE')
  AND NOT has_table_privilege('anon', 'public.serving_discover_snapshots', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.serving_discover_anchors', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.serving_discover_deps', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.serving_discover_queue', 'INSERT'),
  'G-2 the Discover tables are closed to anon and authenticated');

-- ---------------------------------------------------------------------------
-- T. The tick (no new cron slot).
-- ---------------------------------------------------------------------------
SELECT public.t4943d_ok(NOT EXISTS (SELECT 1 FROM cron.job WHERE command LIKE '%issue_4943_build_discover%')
  AND position('issue_4943_build_discover' IN pg_get_functiondef('public.issue_4943_build_serving_tick()'::regprocedure)) > 0
  AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'city_pipeline_tick' AND command LIKE '%issue_4943_build_serving_tick()%'),
  'T-1 the Discover builder runs inside the existing tick, not its own job');
SAVEPOINT t2;
UPDATE public.serving_discover_snapshots SET valid_until = now();
ALTER FUNCTION public.issue_4943_discover_payload(text, text, double precision, double precision) RENAME TO t4943d_moved_away;
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943d_ok((SELECT value ->> 'sqlstate' FROM public.serving_state WHERE key = 'discover_last_error') IS NOT NULL,
  'T-2 a Discover builder failure is recorded and does not raise into the host job');
ROLLBACK TO SAVEPOINT t2;

-- ---------------------------------------------------------------------------
-- P. The facet candidate lists the edge engine uses are the legacy ones.
-- ---------------------------------------------------------------------------
SELECT public.t4943d_ok(
  position($l$ARRAY['birthday-party','rooftop-party','club-night','house-party','warehouse-party','beach-party','pool-party','boat-party','themed-party','corporate-event','graduation-party','holiday-party','networking-event','rave','festival','exhibition','opening','talk','workshop','screening','class','kids-family','market','tour','performance','tasting']$l$
    IN pg_get_functiondef('public.discover_v2_facets_exact(text[],double precision,double precision,double precision,text,text,jsonb,text)'::regprocedure)) > 0
  AND position($l$ARRAY['energetic','chill','intimate','wild','classy','casual','upscale','underground','mainstream','artsy','social','exclusive','laid-back','vibrant','retro','futuristic']$l$
    IN pg_get_functiondef('public.discover_v2_facets_exact(text[],double precision,double precision,double precision,text,text,jsonb,text)'::regprocedure)) > 0
  AND position($l$ARRAY['electronic-edm','house','hiphop-rap','pop','rock','latin','afrobeats','afro-house','amapiano','gospel','rnb-soul','disco-funk','reggae-dancehall','indie','country','jazz','classical','mixed-variety']$l$
    IN pg_get_functiondef('public.discover_v2_facets_exact(text[],double precision,double precision,double precision,text,text,jsonb,text)'::regprocedure)) > 0,
  'P-1 the party, vibe and music lists in _shared/discoverSnapshot.ts are the legacy lists');

ROLLBACK;
