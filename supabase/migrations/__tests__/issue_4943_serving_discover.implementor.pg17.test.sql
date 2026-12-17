-- #4943 step 1 Discover snapshots (20290212004943): executable PostgreSQL 17 proof. BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-DISCOVER-A2 | issue #4943 | a Discover snapshot holds exactly the events discover_v2_event_base lists for its anchor, each with its buyable dates in card order, and only the fields the client needs (no description, no internal fields); a write to events, event_dates or ticket_types queues the anchors it can affect and rebuilds nothing in the writer's transaction; the builder rebuilds them and refreshes expiring active anchors inside its budget.
-- MINGLA-INVARIANT: I-4943-DISCOVER-PULL | issue #4943 | no Discover trigger runs in a purchase or other high-write transaction: events, dates, ticket types, orders, tickets, checkout sessions and the like are read by the builder tick through a fingerprint of each city's watch set, and a moved fingerprint rebuilds the city; anchors sit on the 0.05-degree grid and new ones are limited per client; the queue is unique per city.
-- MINGLA-INVARIANT: I-4943-DISCOVER-A3 | issue #4943 | the public read tells 'built' from 'unbuilt' and 'expired' (an expired snapshot is never returned), rejects malformed anchors, and is the only Discover serving function anon may call; anchors are registered only by the service role, at most 60 new a minute.
-- MINGLA-INVARIANT: I-4943-DISCOVER-A4 | issue #4943 | the Discover builder adds no cron slot: it runs inside issue_4943_build_serving_tick after the place builder, each in its own error trap.
--
-- FAILS-ON-REVERT: without 20290212004943 every block fails (the tables, triggers, builder and read do not exist).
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

-- ---------------------------------------------------------------------------
-- R. Registration, the unbuilt state and the build.
-- ---------------------------------------------------------------------------
DELETE FROM public.serving_discover_queue;
SELECT public.t4943d_ok(public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) ->> 'state' = 'unbuilt'
  AND public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) -> 'snapshot' = 'null'::jsonb,
  'R-1 an anchor nobody built reads as unbuilt, with no snapshot');
SELECT public.issue_4943_discover_request('T4943 City', 'US', 35.8, -78.65, 'client-a') AS t4943d_r1 \gset
SELECT public.issue_4943_discover_request('T4943 City', 'US', 35.8, -78.65, 'client-a') AS t4943d_r2 \gset
SELECT public.t4943d_ok(:'t4943d_r1' = 'queued' AND :'t4943d_r2' = 'queued'
  AND (SELECT count(*) FROM public.serving_discover_queue) = 1
  AND (SELECT count(*) FROM public.serving_discover_anchors) = 1,
  'R-2 a miss registers the anchor and queues it once');
SELECT (public.issue_4943_build_discover(interval '1 minute') ->> 'built')::int AS t4943d_built \gset
SELECT public.t4943d_ok(:t4943d_built = 1, 'R-3 the builder builds the queued anchor');
SELECT public.t4943d_ok(public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) ->> 'state' = 'built'
  AND jsonb_array_length(public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) #> '{snapshot,events}') >= 30,
  'R-4 the read now returns the built snapshot');

-- ---------------------------------------------------------------------------
-- C. Content: exactly the legacy list, only client fields.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943d_snap ON COMMIT DROP AS
SELECT public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) -> 'snapshot' AS s;
SELECT public.t4943d_ok(
  (SELECT array_agg(e->>'id' ORDER BY e->>'id') FROM t4943d_snap, jsonb_array_elements(s->'events') e)
  = (SELECT array_agg(b.row->>'id' ORDER BY b.row->>'id') FROM public.discover_v2_event_base(ARRAY['T4943 City'], now(), NULL, NULL, NULL, NULL, -78.65, 35.8, 50) b(row)),
  'C-1 the snapshot holds exactly the events the legacy base lists');
SELECT public.t4943d_ok(NOT EXISTS (
  SELECT 1 FROM jsonb_array_elements((public.discover_v2_items('events', ARRAY['T4943 City'], 35.8, -78.65, 50, 'America/New_York', '{}'::jsonb, 0, 50)) -> 'items') card
  WHERE NOT EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e
    WHERE e->>'id' = card->>'id' AND e #>> '{dates,0,0}' = card->>'startsAtUtc')),
  'C-2 every legacy card date is the first stored date of its event');
SELECT public.t4943d_ok(NOT EXISTS (
  SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e
  WHERE (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e) k) <> ARRAY['brand','coverType','coverUrl','coveredUntil','currency','dates','id','more',
    'musicGenres','partyTypes','slug','timezone','title','type','venueOrPlace','vibeTags']),
  'C-3 each event carries only the fields the client needs');
SELECT public.t4943d_ok((SELECT array_agg(k ORDER BY k COLLATE "C") FROM t4943d_snap, jsonb_object_keys(s) k)
  = ARRAY['cityKey','context','events','experiences','nearestCity','stays','staysEnabled','totals','tripMeta','trips','venueChipKeys','venues','venuesKind'],
  'C-4 the snapshot carries only the documented sections');
SELECT public.t4943d_ok(
  EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e WHERE e->>'id' = '49430000-0000-4000-e000-000000000033' AND (e->>'more')::boolean
          AND jsonb_array_length(e->'dates') BETWEEN 8 AND 10)
  AND NOT EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e WHERE e->>'id' = '49430000-0000-4000-e000-000000000026'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(e->'dates')))
  AND EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'events') e WHERE e->>'id' = '49430000-0000-4000-e000-000000000035'
          AND jsonb_array_length(e->'dates') = 1),
  'C-5 a long series keeps 9 days and is marked; a sold-out event has no buyable date; an in-progress date is not a card date');

SELECT public.t4943d_ok(
  (SELECT array_agg(e->>'id' ORDER BY e->>'id') FROM t4943d_snap, jsonb_array_elements(s->'experiences') e WHERE jsonb_array_length(e->'dates') > 0)
  = (SELECT array_agg(i->>'id' ORDER BY i->>'id') FROM jsonb_array_elements(public.discover_v2_items('experiences', ARRAY['T4943 City'], 35.8, -78.65, 50,
      'America/New_York', '{}'::jsonb, 0, 50) -> 'items') i)
  AND (SELECT array_agg(e->>'id' ORDER BY e->>'id') FROM t4943d_snap, jsonb_array_elements(s->'trips') e)
  = (SELECT array_agg(i->>'id' ORDER BY i->>'id') FROM jsonb_array_elements(public.discover_v2_items('trips', ARRAY['T4943 City'], 35.8, -78.65, 50,
      'America/New_York', '{"_countryCode":"US"}'::jsonb, 0, 50) -> 'items') i)
  AND (SELECT s->'tripMeta' FROM t4943d_snap) = public.discover_v2_items('trips', ARRAY['T4943 City'], 35.8, -78.65, 50,
      'America/New_York', '{"_countryCode":"US"}'::jsonb, 0, 1) -> 'facetOptions'
  AND (SELECT count(*) FROM t4943d_snap, jsonb_array_elements(s->'experiences')) >= 10
  AND (SELECT count(*) FROM t4943d_snap, jsonb_array_elements(s->'trips')) >= 4,
  'C-6 experiences with a bookable date and trips are exactly the legacy lists; trip options are the legacy options');
SELECT public.t4943d_ok(NOT EXISTS (
  SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'experiences') e
  WHERE (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e) k) <> ARRAY['brand','canCollect','coverType','coverUrl',
    'coveredUntil','currency','dates','firstPlace','id','intents','more','slug','stops','timezone','title'])
  AND NOT EXISTS (SELECT 1 FROM t4943d_snap, jsonb_array_elements(s->'trips') e
  WHERE (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e) k) <> ARRAY['bookingDeadline','brand','coverType','coverUrl',
    'currency','destination','destinationText','endsAtUtc','id','leavingFrom','listMinor','saleEndsAt','saleMinor','slug','startsAtUtc','timezone','title']),
  'C-7 experiences and trips carry only the fields the client needs');

-- ---------------------------------------------------------------------------
-- D. Rebuild on change.
-- ---------------------------------------------------------------------------
SELECT public.t4943d_ok(NOT EXISTS (SELECT 1 FROM public.serving_discover_queue), 'D-0 the queue is empty after the build');
CREATE FUNCTION pg_temp.t4943d_moved() RETURNS boolean LANGUAGE sql AS $f$
  SELECT public.issue_4943_discover_hot_fp(s.watch) IS DISTINCT FROM s.hot_fp FROM public.serving_discover_snapshots s
  JOIN public.serving_discover_anchors a USING (anchor_key) WHERE a.city_name = 'T4943 City'
$f$;
SELECT public.t4943d_ok(NOT pg_temp.t4943d_moved(), 'D-0b a fresh build leaves the fingerprint unmoved');
UPDATE public.events SET title = 'T4943 renamed' WHERE id = '49430000-0000-4000-e000-000000000002';
SELECT public.t4943d_ok(NOT EXISTS (SELECT 1 FROM public.serving_discover_queue)
  AND NOT EXISTS (SELECT 1 FROM public.serving_discover_changes)
  AND pg_temp.t4943d_moved()
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) #> '{snapshot,events}') e
                  WHERE e->>'title' = 'T4943 renamed'),
  'D-1 an event edit writes nothing extra in the writer''s transaction; the city''s fingerprint moves');
SELECT (public.issue_4943_build_discover(interval '1 minute') ->> 'moved')::int AS t4943d_moved \gset
SELECT public.t4943d_ok(:t4943d_moved = 1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) #> '{snapshot,events}') e
  WHERE e->>'title' = 'T4943 renamed'), 'D-2 the next tick notices it (pull) and rebuilds the city');
UPDATE public.ticket_types SET price_cents = 99999 WHERE event_id = '49430000-0000-4000-e000-000000000003';
SELECT public.t4943d_ok(pg_temp.t4943d_moved() AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue),
  'D-3 a ticket price edit moves the fingerprint without any write');
SELECT public.issue_4943_build_discover(interval '1 minute') \g /dev/null
UPDATE public.events SET title = 'T4943 far edit' WHERE id = '49430000-0000-4000-e000-000000000039';
SELECT public.t4943d_ok(NOT pg_temp.t4943d_moved(), 'D-4 an edit far away (another city, 1,700 km) does not move this city');
UPDATE public.event_dates SET end_at = end_at + interval '1 minute' WHERE event_id = '49430000-0000-4000-e000-000000000014' AND NOT is_master;
SELECT public.t4943d_ok(pg_temp.t4943d_moved(), 'D-5 a date edit in the suburb within the radius moves this city');
SELECT public.issue_4943_build_discover(interval '1 minute') \g /dev/null
INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, city, published_at, created_at, updated_at)
VALUES ('49430000-0000-4000-e000-000000000099', '49430000-0000-4000-d000-0000000000b1', 'T4943 new', 't4943-new', 'event', 'scheduled',
  'public', 'America/New_York', 'USD', 'T4943 City', now(), now(), now());
SELECT public.t4943d_ok(EXISTS (SELECT 1 FROM public.serving_discover_changes WHERE mode = 'event' AND key = '49430000-0000-4000-e000-000000000099'),
  'D-6 a new event (not in any watch set yet) is noted by its own cold trigger');
SELECT public.issue_4943_build_discover(interval '1 minute') \g /dev/null
SELECT public.t4943d_ok(NOT EXISTS (SELECT 1 FROM public.serving_discover_changes)
  AND (SELECT watch->'events' @> '["49430000-0000-4000-e000-000000000099"]' FROM public.serving_discover_snapshots s
       JOIN public.serving_discover_anchors a USING (anchor_key) WHERE a.city_name = 'T4943 City'),
  'D-7 the tick resolves the change, rebuilds the city and now watches the new event');

-- ---------------------------------------------------------------------------
-- E. Expiry and refresh.
-- ---------------------------------------------------------------------------
UPDATE public.serving_discover_snapshots SET valid_until = now() - interval '1 second';
SELECT public.t4943d_ok(public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) ->> 'state' = 'expired'
  AND public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) -> 'snapshot' = 'null'::jsonb,
  'E-1 an expired snapshot is never returned');
SELECT (public.issue_4943_build_discover(interval '1 minute') ->> 'built')::int AS t4943d_rebuilt \gset
SELECT public.t4943d_ok(:t4943d_rebuilt = 1
  AND public.issue_4943_serving_discover('T4943 City', 'US', 35.8, -78.65) ->> 'state' = 'built',
  'E-2 the builder refreshes an expiring active anchor on its own');

-- ---------------------------------------------------------------------------
-- B. Input bounds and registration limits.
-- ---------------------------------------------------------------------------
SELECT public.t4943d_ok(
  public.issue_4943_serving_discover('', 'US', 1, 1) IS NULL
  AND public.issue_4943_serving_discover(repeat('x', 81), 'US', 1, 1) IS NULL
  AND public.issue_4943_serving_discover('City', 'us', 1, 1) IS NULL
  AND public.issue_4943_serving_discover('City', 'USA', 1, 1) IS NULL
  AND public.issue_4943_serving_discover('City', 'US', 91, 1) IS NULL
  AND public.issue_4943_serving_discover('City', 'US', 1, -181) IS NULL
  AND public.issue_4943_discover_request('City', 'US', 95, 1, 'client-a') = 'invalid'
  AND public.issue_4943_serving_discover('T4943 City', 'US', 35.7796, -78.6382) IS NULL
  AND public.issue_4943_discover_request('T4943 City', 'US', 35.7796, -78.6382, 'client-a') = 'invalid'
  AND public.issue_4943_serving_discover('T4943 City', 'US', 35.81, -78.65) IS NULL,
  'B-1 malformed anchors and coordinates off the 0.05-degree grid read as nothing and are never registered');
SELECT public.issue_4943_discover_request('T4943 burst ' || n, 'US', 1, 1, 'client-b') FROM generate_series(1, 40) n \g /dev/null
SELECT public.issue_4943_discover_request('T4943 burst x', 'US', 1, 1, 'client-b') AS t4943d_burst \gset
SELECT public.issue_4943_discover_request('T4943 other', 'US', 1, 1, 'client-c') AS t4943d_other \gset
SELECT public.issue_4943_discover_request('T4943 burst 1', 'US', 1, 1, 'client-b') AS t4943d_known \gset
SELECT public.t4943d_ok((SELECT count(*) FROM public.serving_discover_anchors WHERE city_name LIKE 'T4943 burst %') = 30
  AND :'t4943d_burst' = 'rate_limited' AND :'t4943d_other' = 'queued' AND :'t4943d_known' = 'queued',
  'B-2 one client may add 30 new cities an hour; other clients and known cities are unaffected');
SELECT public.t4943d_ok(
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'serving_discover_queue_anchor_key' AND contype = 'u')
  AND (SELECT count(*) FROM public.serving_discover_queue) = (SELECT count(DISTINCT anchor_key) FROM public.serving_discover_queue),
  'B-3 the queue holds each city once (unique key)');

-- ---------------------------------------------------------------------------
-- G. Grants.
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
  WHERE t.tgname LIKE 'issue_4943%' AND c.relname = ANY(ARRAY['event_dates', 'ticket_types', 'ticket_checkout_sessions',
    'ticket_checkout_session_items', 'ticket_checkout_session_event_dates', 'orders', 'order_line_items', 'tickets',
    'ticket_event_dates', 'discount_uses', 'brand_discounts', 'brand_discount_targets', 'stay_inventory_holds',
    'stay_inventory_hold_slices', 'stay_inventory_commitments', 'venue_membership_subscriptions', 'profiles', 'creator_accounts']))
  AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.events'::regclass AND t.tgname LIKE 'issue_4943%'
    AND t.tgname NOT IN ('issue_4943_discover_event_new', 'issue_4943_discover_event_moved')),
  'G-0 no Discover trigger on any purchase-path table (events keeps only the insert / place-change triggers)');
SELECT public.t4943d_ok(
  has_function_privilege('anon', 'public.issue_4943_serving_discover(text, text, double precision, double precision)', 'EXECUTE')
  AND NOT has_table_privilege('anon', 'public.serving_discover_snapshots', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.serving_discover_anchors', 'SELECT')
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
