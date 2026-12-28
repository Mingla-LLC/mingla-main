-- MINGLA-INVARIANT: I-5023-CITY-SHARED | issue #5023 | A city has one report, one scan a week and one check per date, however many hosts open it.
-- MINGLA-INVARIANT: I-5023-CITY-PUBLIC-ONLY | issue #5023 | A report shows another host's listing only when the public can already find it, and never a hidden address.
-- MINGLA-INVARIANT: I-5023-CITY-SPEND-STOP | issue #5023 | Every paid attempt reserves its cost first; nothing starts past the monthly cap, and date checks cannot use the Mondays' money.
-- MINGLA-INVARIANT: I-5023-CITY-PROVEN | issue #5023 | A report shows an outside event only when Ticketmaster lists it or an opened page shows it.
-- MINGLA-INVARIANT: I-5023-CITY-BRAND-GATE | issue #5023 | Only a brand's own team reads its report, and only through the functions.
-- issue #5023: City report (20290320004023_issue_5023_city_report.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.u(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT ('50230000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.be(p uuid) RETURNS void LANGUAGE sql AS $f$ SELECT set_config('request.jwt.claim.sub', COALESCE(p::text, ''), true), set_config('request.jwt.claims', CASE WHEN p IS NULL THEN '' ELSE json_build_object('sub', p, 'email', 'u' || right(p::text, 1) || '.5023@example.test', 'role', 'authenticated')::text END, true) $f$;
CREATE FUNCTION pg_temp.denied(p text, p_state text) RETURNS boolean LANGUAGE plpgsql AS
$f$ BEGIN EXECUTE p; RETURN false; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE = p_state; END $f$;

-- Fixtures only: listings are written without the publishing rules other suites own.
SET LOCAL session_replication_role = replica;
UPDATE public.seeding_cities SET is_live_for_consumers = false;
DELETE FROM public.event_dates; DELETE FROM public.experience_stops; DELETE FROM public.events;
INSERT INTO auth.users (id, email, aud, role) SELECT pg_temp.u(i), 'u' || i || '.5023@example.test', 'authenticated', 'authenticated' FROM generate_series(1, 3) i;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('u3.5023@example.test', 'owner', 'active', now());
INSERT INTO public.brands (id, account_id, name, slug, country_code) VALUES (pg_temp.u(11), pg_temp.u(1), 'Skybar', 'skybar-5023', 'NG'), (pg_temp.u(12), pg_temp.u(2), 'Lagoon', 'lagoon-5023', NULL), (pg_temp.u(13), pg_temp.u(2), 'Demo', 'demo-5023', 'NG');
INSERT INTO public.admin_internal_brands (brand_id, is_internal, reason, marked_by) VALUES (pg_temp.u(11), false, 'test', 'test'), (pg_temp.u(12), false, 'test', 'test'), (pg_temp.u(13), true, 'test', 'test');
INSERT INTO public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, coverage_radius_km, tile_radius_m, status, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, is_live_for_consumers)
SELECT pg_temp.u(k), 'p5023-' || k, n, c, c, la, ln, 10, 1500, 'launched', la - r, ln - r, la + r, ln + r, true FROM (VALUES
  (21, 'Lagos', 'NG', 6.5244, 3.3792, 0.25), (22, 'Raleigh', 'US', 35.7796, -78.6382, 0.1), (23, 'Cary', 'US', 35.7915, -78.7811, 0.07),
  (24, 'Durham', 'US', 35.994, -78.8986, 0.1), (25, 'New York', 'US', 40.7128, -74.006, 0.2)) x(k, n, c, la, ln, r);

CREATE TEMP TABLE t AS SELECT ((now() AT TIME ZONE 'Africa/Lagos')::date + 3) AS d, (now() AT TIME ZONE 'Africa/Lagos')::date + 60 AS far;
CREATE FUNCTION pg_temp.listing(k int, b int, p_title text, p_type text, p_day date, p_at time, p_vis text DEFAULT 'public', p_status text DEFAULT 'scheduled', p_disc boolean DEFAULT true, p_online boolean DEFAULT false, p_hide boolean DEFAULT false,
  p_city text DEFAULT 'Lagos', p_lat float8 DEFAULT 6.43, p_lng float8 DEFAULT 3.42, p_types text[] DEFAULT ARRAY['club-night'], p_tz text DEFAULT 'Africa/Lagos') RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.events (id, brand_id, created_by, title, slug, event_type, visibility, status, rsvp_discoverable, is_online, theme, city, location_text, location_geo, party_types, timezone, currency, published_at)
  VALUES (pg_temp.u(k), pg_temp.u(b), pg_temp.u(1), p_title, 'l-' || k, p_type, p_vis, p_status, p_disc, p_online, jsonb_build_object('business_event', jsonb_build_object('format', 'in_person', 'hideAddressUntilTicket', p_hide)), p_city, '12 Secret Street', CASE WHEN p_lat IS NOT NULL THEN point(p_lng, p_lat) END, p_types, p_tz, 'NGN', now() - interval '2 days');
  INSERT INTO public.event_dates (event_id, start_at, end_at, timezone, is_master, status) SELECT pg_temp.u(k), (p_day + p_at) AT TIME ZONE p_tz, (p_day + p_at) AT TIME ZONE p_tz + interval '5 hours', p_tz, true, 'active' WHERE p_day IS NOT NULL;
$f$;
SELECT pg_temp.listing(101, 11, 'Our own party', 'event', d, '22:00') FROM t;
SELECT pg_temp.listing(102, 12, 'Lagoon Sessions', 'event', d, '21:00', p_hide => true) FROM t;
SELECT pg_temp.listing(103, 12, 'Brunch list', 'rsvp', d, '12:00') FROM t;
SELECT pg_temp.listing(104, 12, 'NO draft', 'event', d, '21:00', p_status => 'draft') FROM t;
SELECT pg_temp.listing(105, 12, 'NO private', 'event', d, '21:00', p_vis => 'private') FROM t;
SELECT pg_temp.listing(106, 12, 'NO cancelled', 'event', d, '21:00', p_status => 'cancelled') FROM t;
SELECT pg_temp.listing(107, 12, 'NO online', 'event', d, '21:00', p_online => true) FROM t;
SELECT pg_temp.listing(108, 12, 'NO unlisted guest list', 'rsvp', d, '21:00', p_disc => false) FROM t;
SELECT pg_temp.listing(109, 12, 'NO trip', 'trip', d, '09:00') FROM t;
SELECT pg_temp.listing(110, 13, 'NO demo brand', 'event', d, '21:00') FROM t;
SELECT pg_temp.listing(111, 12, 'NO other city', 'event', d, '21:00', p_city => 'Port Harcourt', p_lat => 4.8156, p_lng => 7.0498) FROM t;
SELECT pg_temp.listing(112, 12, 'NO other night', 'event', d + 1, '21:00') FROM t;
SELECT pg_temp.listing(113, 11, 'Far off', 'event', far, '21:00') FROM t;
SELECT pg_temp.listing(114, 11, 'Online talk', 'event', d, '21:00', p_online => true) FROM t;
SELECT pg_temp.listing(115, 11, 'Placeless', 'event', d, '21:00', p_city => NULL, p_lat => NULL, p_lng => NULL) FROM t;
SELECT pg_temp.listing(116, 11, 'Name only', 'event', d, '21:00', p_lat => NULL, p_lng => NULL) FROM t;
SELECT pg_temp.listing(117, 11, 'Finished', 'event', d - 30, '21:00') FROM t;
SELECT pg_temp.listing(118, 12, 'Island tasting', 'experience', d, '15:00', p_city => NULL, p_lat => NULL, p_lng => NULL, p_types => '{}') FROM t;
INSERT INTO public.experience_stops (event_id, stop_order, place_name, city, country_code, lat, lng, address) VALUES (pg_temp.u(118), 0, 'Nok', 'Lagos', 'NG', 6.44, 3.43, '1 Road');
SET LOCAL session_replication_role = origin;

-- 1. Cities
SELECT public.city_report_tick();
SELECT pg_temp.ok((SELECT string_agg(name || ':' || origin || ':' || timezone, ',' ORDER BY name) FROM public.city_reports) = 'Durham:launched:America/New_York,Lagos:launched:Africa/Lagos,New York:launched:America/New_York,Port Harcourt:host:Africa/Lagos,Raleigh:launched:America/New_York', 'one report per city; a hosted city opens too');
SELECT pg_temp.ok((SELECT count(DISTINCT report_id) = 1 FROM public.city_report_places WHERE seeding_city_id IN (pg_temp.u(22), pg_temp.u(23))), 'Cary reads Raleigh''s report');
SELECT pg_temp.ok((SELECT string_agg(name || '=' || search_set, ',' ORDER BY name) FROM public.city_reports) = 'Durham=us-durham,Lagos=ng-lagos,New York=us-new-york,Port Harcourt=ng,Raleigh=us', 'each city gets its own search list, else its country''s');
SELECT public.city_report_tick();
SELECT pg_temp.ok((SELECT count(*) FROM public.city_report_jobs) = 5 AND (SELECT count(*) FROM public.city_reports) = 5, 'running again adds nothing');
CREATE TEMP TABLE lagos AS SELECT id FROM public.city_reports WHERE name = 'Lagos';

-- 2. Off until switched on; own team only
SELECT pg_temp.be(pg_temp.u(1));
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(101)) ->> 'state' = 'off', 'hidden until switched on');
UPDATE public.city_report_settings SET visible = true;
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.city_report_read(%L, %L)', pg_temp.u(12), pg_temp.u(102)), '42501'), 'another brand''s report is refused');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.city_report_read(%L, %L)', pg_temp.u(11), pg_temp.u(102)), '42501'), 'another brand''s listing is refused');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.city_report_read(%L, %L)', pg_temp.u(11), pg_temp.u(109)), '42501'), 'a trip has no report');
SELECT pg_temp.be(NULL);
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.city_report_read(%L, %L)', pg_temp.u(11), pg_temp.u(101)), '42501'), 'signed out is refused');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(ARRAY['anon', 'authenticated']) r WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^(admin_)?city_report_' AND has_function_privilege(r, p.oid, 'EXECUTE')
  AND NOT (r = 'authenticated' AND p.proname IN ('city_report_read', 'city_report_hide_item', 'admin_city_report_overview', 'admin_city_report_set', 'admin_city_report_retry', 'admin_city_report_switch', 'admin_city_report_save', 'admin_city_report_save_list', 'admin_city_report_follow', 'admin_city_report_scan', 'admin_city_report_add', 'admin_city_report_undo', 'admin_city_report_try', 'admin_city_report_try_result'))), 'only the app functions can be called');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_class c, unnest(ARRAY['anon', 'authenticated']) r WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname ~ '^city_report' AND (NOT c.relrowsecurity OR has_table_privilege(r, c.oid, 'SELECT, INSERT, UPDATE, DELETE'))), 'no table is open to an app');

-- 3. Mingla listings: live, public only
SELECT pg_temp.be(pg_temp.u(1));
CREATE TEMP TABLE got AS SELECT public.city_report_read(pg_temp.u(11), pg_temp.u(101)) AS r;
SELECT pg_temp.ok((SELECT r ->> 'state' = 'first_scan' AND r ->> 'city' = 'Lagos' AND r #>> '{self,start_time}' = '22:00' AND r #>> '{self,category}' = 'nightlife' FROM got), 'before the first scan the report still opens');
SELECT pg_temp.ok((SELECT string_agg(i ->> 'title', ',' ORDER BY i ->> 'title') = 'Brunch list,Island tasting,Lagoon Sessions,Name only' FROM got, jsonb_array_elements(r #> '{dates,0,events}') i), 'every public listing that night and nothing else');
SELECT pg_temp.ok((SELECT i ->> 'venue' IS NULL AND (i ->> 'address_hidden')::boolean FROM got, jsonb_array_elements(r #> '{dates,0,events}') i WHERE i ->> 'title' = 'Lagoon Sessions'), 'a hidden address stays hidden');
SELECT pg_temp.ok((SELECT i ->> 'venue' = 'Nok' FROM got, jsonb_array_elements(r #> '{dates,0,events}') i WHERE i ->> 'title' = 'Island tasting'), 'an experience shows its stop''s name, never the street');
SELECT pg_temp.ok((SELECT i ->> 'price' = 'Free' AND (i ->> 'daytime')::boolean AND i #>> '{mingla_path,brand_slug}' = 'lagoon-5023' FROM got, jsonb_array_elements(r #> '{dates,0,events}') i WHERE i ->> 'title' = 'Brunch list'), 'an RSVP reads as free, with its link');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(114)) ->> 'state' = 'online', 'online has no city');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(115)) ->> 'state' = 'no_location', 'no place yet');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(116)) ->> 'city' = 'Lagos', 'a city name with no map point still matches');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(117)) ->> 'state' = 'over', 'past events say so');

-- 4. The first scan
CREATE TEMP TABLE jobs (j jsonb);
UPDATE public.city_report_jobs SET run_after = now() + interval '1 day' WHERE report_id <> (SELECT id FROM lagos);
INSERT INTO jobs SELECT public.city_report_claim();
SELECT pg_temp.ok((SELECT j ->> 'city' = 'Lagos' AND jsonb_array_length(j -> 'searches') = 14 AND (j ->> 'attempt')::int = 1 AND (j ->> 'window_end')::date - (j ->> 'window_start')::date BETWEEN 20 AND 27 FROM jobs), 'the scan is 14 searches over four weeks');
SELECT pg_temp.ok(public.city_report_claim() IS NULL, 'a second worker finds nothing to do');
SELECT pg_temp.ok(public.city_report_spent(date_trunc('month', now() AT TIME ZONE 'UTC')::date) = 54000, 'the cost is held before any search');
CREATE FUNCTION pg_temp.web(p_title text, p_day date, p_extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $f$ SELECT jsonb_build_object('title', p_title, 'venue', 'Eko Hotel', 'category', 'concert', 'starts_on', p_day, 'start_time', '20:00', 'price', 'From ₦10,000', 'confidence', 'one_source', 'big', true, 'proof', 'page', 'links', jsonb_build_array(jsonb_build_object('name', 'Tix Africa', 'url', 'https://tix.africa/' || md5(p_title)))) || p_extra $f$;
SELECT pg_temp.ok(public.city_report_finish((j ->> 'id')::uuid, 1, jsonb_build_array(pg_temp.web('Afro Nation Lagos', d), pg_temp.web('Lagoon Sessions Live', d), pg_temp.web('Our Own Party!', d), pg_temp.web('Bad link', d, '{"links":[{"name":"X","url":"javascript:alert(1)"}]}'),
  pg_temp.web('Long exhibition', d - 1, jsonb_build_object('ends_on', d + 5, 'category', 'arts', 'start_time', null)), pg_temp.web('Too far', far), pg_temp.web('Only in a search', d, '{"proof":null}')), 14500, 12) = 4, 'good events are kept; bad links, wrong dates and unproven ones are not') FROM jobs, t;
SELECT pg_temp.ok(public.city_report_spent(date_trunc('month', now() AT TIME ZONE 'UTC')::date) = 14500, 'then the real cost replaces it');
TRUNCATE got; INSERT INTO got SELECT public.city_report_read(pg_temp.u(11), pg_temp.u(101));
SELECT pg_temp.ok((SELECT string_agg(i ->> 'title', ',' ORDER BY i ->> 'title') = 'Afro Nation Lagos,Brunch list,Island tasting,Lagoon Sessions,Long exhibition,Name only' FROM got, jsonb_array_elements(r #> '{dates,0,events}') i), 'an outside copy of a Mingla event, or of your own, is dropped');
SELECT pg_temp.ok((SELECT r ->> 'state' = 'ready' AND r #>> '{dates,0,coverage}' = 'weekly' AND NOT (r ->> 'stale')::boolean AND r -> 'sources' = '[{"name": "Mingla", "count": 4}, {"name": "Tix Africa", "count": 2}, {"name": "Eventbrite", "count": 0}, {"name": "Instagram", "count": 0}, {"name": "Jetron", "count": 0}]' FROM got), 'ready, with its sources counted, and the ones that had nothing');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM got, jsonb_array_elements(r #> '{dates,0,events}') i WHERE i ->> 'source' = 'web' AND (i ->> 'new_this_week')::boolean), 'nothing is "new" on a first scan');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.city_report_jobs WHERE state = 'done' AND candidates IS NOT NULL), 'search results are not kept');

SELECT pg_temp.ok((SELECT r ->> 'state' = 'over' AND r -> 'dates' = '[]' FROM (SELECT public.city_report_read(pg_temp.u(11), pg_temp.u(117)) r) x), 'a past night with nothing around it just closes');
INSERT INTO public.city_report_events (report_id, title, title_norm, category, starts_on, ends_on, start_time, confidence, proof, links) SELECT l.id, 'Last month''s show', 'last month s show', 'concert', t.d - 30, t.d - 30, '20:00', 'confirmed', 'page', '[{"name":"Tix Africa","url":"https://tix.africa/last"}]' FROM lagos l, t;
SELECT pg_temp.ok((SELECT r ->> 'state' = 'over' AND jsonb_array_length(r -> 'dates') = 1 AND r #>> '{dates,0,events,0,title}' = 'Last month''s show' AND r #>> '{dates,0,start_time}' = '21:00' FROM (SELECT public.city_report_read(pg_temp.u(11), pg_temp.u(117)) r) x), 'a past night keeps what was on');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.city_report_jobs j, t WHERE j.target_date < t.d - 20), 'and never pays to look back');
DELETE FROM public.city_report_events WHERE title LIKE 'Last month%';

-- 5. Hiding is per brand
SELECT public.city_report_hide_item(pg_temp.u(11), (SELECT id FROM lagos), 'w:' || w.id, true) FROM public.city_report_events w WHERE title LIKE 'Afro%';
SELECT pg_temp.ok((SELECT r #>> '{hidden,0,title}' = 'Afro Nation Lagos' AND NOT (r -> 'dates')::text LIKE '%Afro Nation%' FROM (SELECT public.city_report_read(pg_temp.u(11), pg_temp.u(101)) r) x), 'hidden for this brand');
SELECT pg_temp.be(pg_temp.u(2));
SELECT pg_temp.ok((public.city_report_read(pg_temp.u(12), pg_temp.u(102)) -> 'dates')::text LIKE '%Afro Nation%', 'and still there for the next host');
SELECT pg_temp.ok((SELECT string_agg(i ->> 'title', ',') = 'Our own party' FROM jsonb_array_elements(public.city_report_read(pg_temp.u(12), pg_temp.u(102)) #> '{dates,0,events}') i WHERE i ->> 'source' = 'mingla' AND i ->> 'title' LIKE 'Our%'), 'each host sees the other''s public event');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.city_report_hide_item(%L, %L, %L, true)', pg_temp.u(12), (SELECT id FROM lagos), 'm:' || pg_temp.u(105)), 'P0002'), 'a private event cannot be probed');

-- 6. Date checks: once per date, shared, limited
SELECT pg_temp.be(pg_temp.u(1));
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(113)) #>> '{dates,0,coverage}' = 'checking', 'a far date gets a check');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(12), NULL, NULL, '{"city":"Lagos","country_code":"NG","lat":6.45,"lng":3.4}', ARRAY[(SELECT far FROM t)]) #>> '{dates,0,coverage}' = 'checking', 'and the next host shares it') FROM (SELECT pg_temp.be(pg_temp.u(2))) x;
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.city_report_jobs WHERE kind = 'date'), 'one check, not two');
SELECT pg_temp.ok((SELECT string_agg(x ->> 'coverage', ',') = 'checking,checking,checking,checking,checking,daily_limit' FROM jsonb_array_elements(public.city_report_read(pg_temp.u(12), NULL, NULL, '{"city":"Lagos","country_code":"NG","lat":6.45,"lng":3.4}', (SELECT array_agg(far + g) FROM t, generate_series(1, 6) g)) -> 'dates') x), 'five new checks a day for a host');
TRUNCATE jobs; INSERT INTO jobs SELECT public.city_report_claim();
SELECT pg_temp.ok((SELECT j ->> 'kind' = 'date' AND jsonb_array_length(j -> 'searches') = 2 FROM jobs), 'a check is 2 searches');
SELECT pg_temp.ok(public.city_report_finish((j ->> 'id')::uuid, 1, jsonb_build_array(pg_temp.web('Far concert', far)), 2600, 2) = 1, 'the check lands') FROM jobs, t;
SELECT pg_temp.be(pg_temp.u(1));
SELECT pg_temp.ok((SELECT r #>> '{dates,0,coverage}' = 'checked' AND r #>> '{dates,0,events,0,title}' = 'Far concert' FROM (SELECT public.city_report_read(pg_temp.u(11), pg_temp.u(113)) r) x), 'and shows on the date');

-- 7. New cities
SELECT pg_temp.ok((SELECT r ->> 'state' = 'first_scan' AND r ->> 'city' = 'Enugu' AND r ->> 'timezone' = 'Africa/Lagos' FROM (SELECT public.city_report_read(pg_temp.u(11), NULL, NULL, '{"city":"Enugu","country_code":"NG","lat":6.4584,"lng":7.5464,"timezone":"Not/AZone"}', ARRAY[(SELECT d FROM t)]) r) x), 'a city we never launched opens its own');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), NULL, NULL, '{"city":"Ngwo","country_code":"NG","lat":6.43,"lng":7.43}', ARRAY[(SELECT d FROM t)]) ->> 'city' = 'Enugu', 'and its suburb shares it');
SELECT public.city_report_read(pg_temp.u(11), NULL, NULL, '{"city":"Kano","country_code":"NG","lat":12.0,"lng":8.5}', ARRAY[(SELECT d FROM t)]);
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), NULL, NULL, '{"city":"Jos","country_code":"NG","lat":9.9,"lng":8.9}', ARRAY[(SELECT d FROM t)]) ->> 'state' = 'paused_budget', 'two new cities a day for a brand');

-- 8. The stop
UPDATE public.city_report_settings SET monthly_cap_microusd = 30000;
UPDATE public.city_report_jobs SET run_after = now() WHERE state = 'queued';
SELECT pg_temp.ok(public.city_report_claim() IS NULL OR (SELECT public.city_report_spent(date_trunc('month', now() AT TIME ZONE 'UTC')::date) <= 30000), 'nothing starts past the cap');
SELECT pg_temp.ok((SELECT r #>> '{dates,0,coverage}' = 'budget_limit' AND r ->> 'budget_resets_on' IS NOT NULL FROM (SELECT public.city_report_read(pg_temp.u(11), NULL, NULL, '{"city":"Lagos","country_code":"NG","lat":6.45,"lng":3.4}', ARRAY[(SELECT far + 40 FROM t)]) r) x), 'and the host is told when it resets');
SELECT pg_temp.ok(pg_temp.denied('UPDATE public.city_report_settings SET monthly_cap_microusd = 10000001', '23514'), 'ten dollars is the most it can be');
UPDATE public.city_report_settings SET monthly_cap_microusd = 10000000;
SELECT pg_temp.ok(public.city_report_monday_money('2026-12-01 12:00+00') = (SELECT count(*) * 4 * 22500 FROM public.city_reports WHERE state = 'active') AND public.city_report_monday_money('2026-12-28 12:00+00') = 0, 'the remaining Mondays are kept back');
UPDATE public.city_report_settings SET monthly_cap_microusd = public.city_report_spent('2026-12-01') + public.city_report_monday_money('2026-12-01 12:00+00') + 7999;
SELECT pg_temp.ok(NOT public.city_report_can_afford('date', '2026-12-01 12:00+00') AND public.city_report_can_afford('weekly', '2026-12-01 12:00+00'), 'a date check cannot take a Monday''s money');
UPDATE public.city_report_settings SET monthly_cap_microusd = 10000000;

-- 9. Failure: three tries, each on the books
UPDATE public.city_report_jobs SET state = 'done' WHERE state NOT IN ('done');
UPDATE public.city_report_jobs SET state = 'queued', attempts = 0, run_after = now() - interval '1 hour', created_at = now() - interval '9 days' WHERE report_id = (SELECT id FROM public.city_reports WHERE name = 'Durham');
SELECT pg_temp.ok((SELECT string_agg(public.city_report_fail((j ->> 'id')::uuid, 1, 'serper_500', 3000), '') = 'queued' FROM (SELECT public.city_report_claim() j) x), 'a failed scan is tried again');
SELECT pg_temp.ok((SELECT public.city_report_finish(id, 1, '[]', 0) IS NULL FROM public.city_report_jobs WHERE state = 'queued'), 'a late worker cannot finish a job it lost');
UPDATE public.city_report_jobs SET run_after = now() - interval '1 hour' WHERE state = 'queued';
SELECT public.city_report_claim();
UPDATE public.city_report_jobs SET lease_until = now() - interval '1 minute' WHERE state = 'running';
SELECT public.city_report_tick();
SELECT pg_temp.ok((SELECT state = 'queued' AND error = 'worker_stopped' FROM public.city_report_jobs WHERE report_id = (SELECT id FROM public.city_reports WHERE name = 'Durham') ORDER BY week_start DESC LIMIT 1), 'a worker that died gives the job back');
SELECT pg_temp.ok((SELECT string_agg(public.city_report_fail((j ->> 'id')::uuid, 3, 'x'), '') = 'failed' FROM (SELECT public.city_report_claim() j) x), 'the third failure stops until next week');
SELECT pg_temp.ok((SELECT count(*) = 3 AND sum(COALESCE(actual_microusd, reserved_microusd)) = 111000 FROM public.city_report_spend s JOIN public.city_report_jobs j ON j.id = s.job_id WHERE j.report_id = (SELECT id FROM public.city_reports WHERE name = 'Durham')), 'every try is on the books');

-- 10. Next Monday, and cities nobody needs
SELECT public.city_report_tick(now() + interval '7 days');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.city_report_jobs WHERE report_id = (SELECT id FROM lagos) AND kind = 'weekly'), 'a week on, Lagos has its next scan');
DELETE FROM public.city_report_jobs WHERE week_start > public.city_report_week('Africa/Lagos', now()); 
UPDATE public.city_reports SET last_needed_at = now() - interval '31 days' WHERE name IN ('Kano', 'Lagos');
SET LOCAL session_replication_role = replica; DELETE FROM public.event_dates; SET LOCAL session_replication_role = origin;
SELECT public.city_report_tick();
SELECT pg_temp.ok((SELECT string_agg(name || state, ',' ORDER BY name) = 'Kanopaused,Lagosactive' FROM public.city_reports WHERE name IN ('Kano', 'Lagos')), 'an unlaunched city rests after 30 quiet days; a launched one does not');
SELECT pg_temp.ok(public.city_report_week('America/New_York', '2026-12-28 08:59+00') = '2026-12-21' AND public.city_report_week('America/New_York', '2026-12-28 09:01+00') = '2026-12-28', 'the week turns at 4 AM Monday, city time');

-- 11. The Monday scan waits for the cheaper AI run
UPDATE public.city_report_jobs SET state = 'done'; UPDATE public.city_report_jobs SET state = 'queued', kind = 'weekly', run_after = now() WHERE report_id = (SELECT id FROM lagos) AND kind <> 'date';
TRUNCATE jobs; INSERT INTO jobs SELECT public.city_report_claim();
SELECT pg_temp.ok((SELECT public.city_report_prepared((j ->> 'id')::uuid, (j ->> 'attempt')::int, '{"results": []}', 12) FROM jobs), 'searches are put by');
UPDATE public.city_reports SET is_on = false WHERE id = (SELECT id FROM lagos);
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.city_report_take_prepared()), 'a city turned off meanwhile is not sent to the AI');
UPDATE public.city_reports SET is_on = true WHERE id = (SELECT id FROM lagos); UPDATE public.city_report_settings SET scanning = false;
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.city_report_take_prepared()), 'nor is anything while every scan is stopped');
UPDATE public.city_report_settings SET scanning = true;
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.city_report_take_prepared()), 'one worker takes them');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.city_report_take_prepared()), 'and the next takes none');
SELECT pg_temp.ok((SELECT public.city_report_batched(ARRAY[(j ->> 'id')::uuid], 'batch_1') = 1 FROM jobs), 'the batch is on record');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.city_report_waiting()) AND (SELECT count(*) = 1 FROM public.city_report_waiting(now() + interval '6 minutes') WHERE batch_id = 'batch_1' AND batch_tries = 1), 'and collected later, with how often it was paid for');
SELECT pg_temp.ok((SELECT public.city_report_finish((j ->> 'id')::uuid, (j ->> 'attempt')::int, '[]', 13000) = 0 FROM jobs), 'then finished');

UPDATE public.city_report_jobs SET state = 'failed' WHERE report_id = (SELECT id FROM public.city_reports WHERE name = 'Durham');

-- 12. Nothing sticks and nothing is paid for late
UPDATE public.city_report_jobs SET state = 'waiting', candidates = '{}', batch_id = 'lost', batched_at = now() - interval '27 hours', attempts = 1, finished_at = NULL WHERE report_id = (SELECT id FROM lagos) AND kind = 'weekly';
SELECT public.city_report_tick();
SELECT pg_temp.ok((SELECT state = 'queued' AND candidates IS NULL FROM public.city_report_jobs WHERE report_id = (SELECT id FROM lagos) AND kind = 'weekly'), 'a batch that never came back starts over');
UPDATE public.city_report_jobs SET state = 'prepared', candidates = '{}', batch_tries = 2 WHERE report_id = (SELECT id FROM lagos) AND kind = 'weekly';
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.city_report_take_prepared()), 'the AI is paid twice at most for one set of searches');
UPDATE public.city_report_jobs SET state = 'queued', candidates = NULL, week_start = week_start - 14, run_after = now() - interval '1 day' WHERE report_id = (SELECT id FROM lagos) AND kind = 'weekly';
SELECT pg_temp.ok(public.city_report_claim() IS NULL, 'a scan for a week that has gone is not run');
SELECT public.city_report_tick();
SELECT pg_temp.ok((SELECT bool_or(state = 'failed' AND error = 'too_late') FROM public.city_report_jobs WHERE report_id = (SELECT id FROM lagos)), 'it is closed instead');
DELETE FROM public.city_report_jobs WHERE kind = 'weekly'; INSERT INTO public.city_report_jobs (report_id, kind, week_start) SELECT id, 'weekly', '2026-12-28' FROM lagos;
SELECT pg_temp.ok(public.city_report_monday_money('2026-12-28 12:00+00') = 54000, 'a Monday scan still to run keeps its money on the Monday itself');

-- 13. One event, one row; two events, two rows
CREATE FUNCTION pg_temp.same(a text, va text, ta time, b text, vb text, tb time) RETURNS boolean LANGUAGE sql AS $f$ SELECT public.city_report_same(public.city_report_norm(a), va, ta, public.city_report_norm(b), vb, tb) $f$;
SELECT pg_temp.ok(NOT pg_temp.same('New Year Eve Boat Party', 'Marina Jetty', NULL, 'New Year Eve Party', 'Quilox', NULL), 'another venue is another party');
SELECT pg_temp.ok(NOT pg_temp.same('Detty December Day 1', 'Eko Hotel', NULL, 'Detty December Day 2', 'Eko Hotel', NULL), 'day 1 is not day 2');
SELECT pg_temp.ok(NOT pg_temp.same('Sunset Rooftop Session', NULL, '14:00', 'Sunset Rooftop Sessions', NULL, '22:00'), 'afternoon is not night');
SELECT pg_temp.ok(pg_temp.same('Flytime Fest 2026', 'Eko Hotel', '19:00', 'Flytime Fest', 'Eko Hotel & Suites, Victoria Island', '20:00'), 'a year or a fuller address is still the same event');

-- A longer name for the same night at the same place, as London and New York showed on 25 Dec 2026.
SAVEPOINT names;
CREATE FUNCTION pg_temp.one(a text, va text, ta time, b text, vb text, tb time) RETURNS boolean LANGUAGE sql AS $f$
  SELECT public.city_report_repeat(public.city_report_norm(a), va, ta, public.city_report_norm(b), vb, tb) AND public.city_report_repeat(public.city_report_norm(b), vb, tb, public.city_report_norm(a), va, ta) $f$;
SELECT pg_temp.ok(pg_temp.one(a, va, ta::time, b, vb, tb::time), a || ' is ' || b) FROM (VALUES
  ('ABBA Voyage', 'ABBA Arena', '19:45', 'ABBA Voyage Saturday 2nd January 2027 Evening', 'ABBA Arena', '19:45'), ('Phish New Year''s Run', 'Madison Square Garden', NULL, 'Phish', 'Madison Square Garden, New York', NULL),
  ('Live Music', 'Between the Bridges', '20:30', 'Live Music at Between the Bridges', 'Between the Bridges', '20:30'), ('Kathleen Madigan', 'The Parker', '19:30', 'KATHLEEN MADIGAN: FLYING CATS TOUR', 'Wells Hall at The Parker', '19:30'),
  ('Predators at Hurricanes', 'Lenovo Center', '19:00', 'Carolina Hurricanes vs. Nashville Predators', 'Lenovo Center', '19:00'), ('FISHER', 'Echostage', NULL, 'Echostage New Year''s Week Run: FISHER', 'Echostage', '21:00'),
  ('white girl wasted', NULL, NULL, 'white girl wasted with constance', NULL, NULL), ('Tig Notaro', 'DPAC', '20:00', 'Tig Notaro: Out Of Nowhere', 'Durham Performing Arts Center DPAC', '20:00')) x(a, va, ta, b, vb, tb);
SELECT pg_temp.ok(NOT pg_temp.one(a, va, ta::time, b, vb, tb::time), a || ' is not ' || b) FROM (VALUES
  ('ABBA Voyage', 'ABBA Arena', '19:45', 'ABBA Voyage Matinee', 'ABBA Arena', '15:00'), ('Live Music', NULL, '20:00', 'Live Music at Stanley''s', 'Stanley''s', '20:00'), ('Live Music', 'The Hanbury', '20:00', 'Live Music Night', 'Jazz Cafe', '20:00'),
  ('Art', 'The Hall', '20:00', 'Artful Evening', 'The Hall', '20:00'), ('New Year''s Eve with Ocean', 'Goodnights', '21:30', 'New Year''s Eve with Katherine', 'Goodnights', '22:00'), ('West Ham v Swansea', 'London Stadium', '15:00', 'West Ham v Norwich', 'London Stadium', '15:00'),
  ('Polar Bear Plunge', 'Golden Gardens', '10:00', 'Polar Bear Plunge Tacoma', 'Point Defiance Marina', '10:00'), ('Candlelight: Queen', 'St James', '18:00', 'Candlelight: Coldplay', 'St James', '18:30'), ('Hamilton', NULL, NULL, 'Hamilton Jazz Trio', 'Ronnie Scott''s', NULL)) x(a, va, ta, b, vb, tb);
INSERT INTO public.city_report_jobs (id, report_id, kind, week_start, state, attempts) SELECT pg_temp.u(901), id, 'manual', (SELECT d FROM t), 'running', 1 FROM lagos;
SELECT pg_temp.ok(public.city_report_finish(pg_temp.u(901), 1, jsonb_build_array(pg_temp.web('Asha Bell', d), pg_temp.web('Asha Bell Live in Concert', d, '{"links":[{"name":"Eventbrite","url":"https://www.eventbrite.com/e/asha"}]}')), 20000, 0) = 1, 'the two halves of a scan add one event, counted once') FROM t;
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(title) = 'Asha Bell' AND min(confidence) = 'confirmed' AND min(jsonb_array_length(links)) = 2 FROM public.city_report_events WHERE title LIKE 'Asha Bell%'), 'and two sites, one from each half, confirm it');
ROLLBACK TO SAVEPOINT names;
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.city_report_repeat(text, text, time, text, text, time)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.city_report_finish(uuid, integer, jsonb, bigint, integer, jsonb, timestamptz, boolean)', 'EXECUTE'), 'only the scanner may use them');

-- 13b. Seen at its source, or not shown
SAVEPOINT proof;
DELETE FROM public.city_report_events;
CREATE FUNCTION pg_temp.scan(k int, p_events jsonb, p_at timestamptz DEFAULT now(), p_listed boolean DEFAULT false) RETURNS integer LANGUAGE plpgsql AS $f$
BEGIN
  UPDATE public.city_report_jobs SET state = 'done' WHERE report_id = (SELECT id FROM lagos);
  INSERT INTO public.city_report_jobs (id, report_id, kind, week_start, state, attempts) SELECT pg_temp.u(k), id, 'manual', (SELECT d FROM t), 'running', 1 FROM lagos;
  RETURN public.city_report_finish(pg_temp.u(k), 1, p_events, 20000, 0, '[]', p_at, p_listed);
END $f$;
CREATE FUNCTION pg_temp.tm(p_title text, p_day date, p_extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $f$ SELECT pg_temp.web(p_title, p_day, jsonb_build_object('proof', 'ticketmaster', 'confidence', 'confirmed', 'links', jsonb_build_array(jsonb_build_object('name', 'Ticketmaster', 'url', 'https://www.ticketmaster.com/' || md5(p_title || p_day)))) || p_extra) $f$;
CREATE FUNCTION pg_temp.shown() RETURNS text LANGUAGE sql AS $f$ SELECT string_agg(title || ' ' || starts_on - (SELECT d FROM t) || CASE WHEN ends_on > starts_on THEN '>' || ends_on - (SELECT d FROM t) ELSE '' END, ', ' ORDER BY starts_on, title) FROM public.city_report_events WHERE proof IS NOT NULL $f$;
INSERT INTO public.city_report_events (report_id, title, title_norm, category, starts_on, ends_on, start_time, confidence, links, first_seen_at) SELECT l.id, x.n, public.city_report_norm(x.n), 'concert', t.d, t.d, '20:00', 'one_source', '[{"name":"Tix Africa","url":"https://tix.africa/old"}]', now() - interval '20 days' FROM lagos l, t, unnest(ARRAY['Seattle Lights', 'Asha Bell']) x(n);
SELECT pg_temp.ok(NOT public.city_report_night((SELECT id FROM lagos), d, pg_temp.u(11), NULL, now())::text ~ 'Seattle|Asha', 'what was saved from a search alone is not shown') FROM t;
SELECT pg_temp.be(pg_temp.u(3));
SELECT pg_temp.ok((SELECT (c ->> 'events')::int = 0 FROM jsonb_array_elements(public.admin_city_report_overview() -> 'cities') c WHERE c ->> 'name' = 'Lagos'), 'nor counted for Admin');
SELECT pg_temp.be(pg_temp.u(1));
SELECT pg_temp.ok(pg_temp.scan(910, jsonb_build_array(pg_temp.web('Asha Bell', d), pg_temp.tm('Tunde Cole', d + 1), pg_temp.tm('Tunde Cole', d + 2))) = 3 AND pg_temp.shown() = 'Asha Bell 0, Tunde Cole 1, Tunde Cole 2', 'a page or Ticketmaster proves an event, night by night') FROM t;
SELECT pg_temp.ok((SELECT count(*) = 2 FROM public.city_report_events e, t WHERE e.starts_on = t.d) AND (SELECT count(*) = 1 FROM public.city_report_events WHERE title = 'Seattle Lights' AND proof IS NULL), 'a proven event takes its old row; the rest are kept, not deleted');
-- Runs
SELECT pg_temp.scan(911, jsonb_build_array(pg_temp.web('Winter Wonders', d + 1, jsonb_build_object('ends_on', d + 9, 'start_time', null)))) FROM t;
SELECT pg_temp.scan(912, jsonb_build_array(pg_temp.web('Winter Wonders', d + 4, jsonb_build_object('ends_on', d + 9, 'start_time', null)), pg_temp.web('The Winter Wonders 2026', d + 6), pg_temp.tm('Winter Wonders', d + 7))) FROM t;
SELECT pg_temp.ok(pg_temp.shown() LIKE '%Winter Wonders 1>9%' AND pg_temp.shown() NOT LIKE '%The Winter%', 'a run found again from a later day is one run, and its nights are inside it');
SELECT pg_temp.scan(913, jsonb_build_array(pg_temp.web('Tunde Cole', d, jsonb_build_object('ends_on', d + 3)))) FROM t;
SELECT pg_temp.ok(pg_temp.shown() = 'Asha Bell 0, Tunde Cole 0>3, Winter Wonders 1>9', 'nights saved before their run was known join it');
-- Two events may share a name and a first day by the time a run is moved back.
SELECT pg_temp.scan(914, jsonb_build_array(pg_temp.web('Night Fair', d + 5, jsonb_build_object('venue', 'Muri Okunola Park', 'ends_on', d + 9)), pg_temp.web('Night Fair', d + 2, '{"venue":"Freedom Park"}'), pg_temp.web('Night Fair Lagos', d + 2, jsonb_build_object('venue', 'Muri Okunola Park', 'ends_on', d + 9)))) FROM t;
SELECT pg_temp.ok(pg_temp.shown() LIKE '%Night Fair 2%Night Fair 5>9', 'and never break a save');
-- What Ticketmaster stops listing
SELECT pg_temp.scan(915, jsonb_build_array(pg_temp.tm('Moved Show', d + 11), pg_temp.tm('Kept Show', d + 11), pg_temp.web('Page Show', d + 11), pg_temp.tm('Off Show', d + 12)), now(), true) FROM t;
SELECT pg_temp.scan(916, jsonb_build_array(pg_temp.tm('Kept Show', d + 11)), now() + interval '1 minute', false) FROM t;
SELECT pg_temp.ok(pg_temp.shown() LIKE '%Moved Show%', 'a scan that could not read Ticketmaster takes nothing away');
SELECT pg_temp.scan(917, jsonb_build_array(pg_temp.tm('Kept Show', d + 11), pg_temp.tm('Off Show', d + 12), pg_temp.tm('Off Show', d + 12, '{"cancelled":true}')), now() + interval '2 minutes', true) FROM t;
SELECT pg_temp.ok(pg_temp.shown() LIKE '%Kept Show 11, Page Show 11' AND pg_temp.shown() NOT LIKE '%Moved%', 'one that could takes out what moved or was cancelled, and leaves what a page showed');
SELECT pg_temp.scan(920, jsonb_build_array(pg_temp.tm('The Nutcracker', d + 13, '{"cancelled":true,"venue":"Kennedy Center"}'), pg_temp.tm('The Nutcracker', d + 13, '{"venue":"Warner Theatre"}'), pg_temp.web('Harbour Nights', d + 14, jsonb_build_object('ends_on', d + 18)),
  pg_temp.web('Harbour Nights with Asha Bell', d + 15), pg_temp.tm('Harbour Nights', d + 16), pg_temp.tm('Harbour Nights', d + 17, '{"venue":"Warner Theatre"}'))) FROM t;
SELECT pg_temp.ok(pg_temp.shown() LIKE '%The Nutcracker 13, Harbour Nights 14>18, Harbour Nights with Asha Bell 15, Harbour Nights 17%' AND pg_temp.shown() NOT LIKE '%Harbour Nights 16%', 'a cancelled show takes out only its own place; a run takes in only its own nights');
SELECT pg_temp.scan(921, jsonb_build_array(pg_temp.tm('The Nutcracker', d + 13, '{"cancelled":true,"venue":"Kennedy Center"}'))) FROM t;
SELECT pg_temp.ok(pg_temp.shown() LIKE '%The Nutcracker 13%', 'also when the live one was saved by an earlier scan');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT pg_temp.scan(922, jsonb_build_array(pg_temp.web(''Old Way'', %L::date) - ''proof''))', d), '22023'), 'the scanner before this one cannot empty a report') FROM t;
-- One date: the show at half past midnight is that evening's, and stays when the date is checked.
UPDATE public.city_report_jobs SET state = 'done' WHERE report_id = (SELECT id FROM lagos);
INSERT INTO public.city_report_jobs (id, report_id, kind, target_date, state, attempts) SELECT pg_temp.u(923), id, 'date', (SELECT far + 90 FROM t), 'running', 1 FROM lagos;
SELECT pg_temp.ok(public.city_report_finish(pg_temp.u(923), 1, jsonb_build_array(pg_temp.tm('Late Set', far + 91, '{"start_time":"00:30"}'), pg_temp.tm('Next Evening', far + 91)), 2600, 2, NULL, now(), true) = 1, 'a date takes in only its own night') FROM t;
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.city_report_events WHERE title = 'Late Set' AND starts_on = far + 90 AND proof IS NOT NULL), 'a night ends at 3 AM') FROM t;
SELECT public.city_report_hide_item(pg_temp.u(11), (SELECT id FROM lagos), 'w:' || id, true) FROM public.city_report_events WHERE title = 'Page Show';
UPDATE public.city_report_events SET proof = NULL WHERE title = 'Page Show';
SELECT pg_temp.ok(NOT (public.city_report_read(pg_temp.u(11), pg_temp.u(101)) -> 'hidden')::text LIKE '%Page Show%', 'nor is an unproven one listed among the hidden');
-- One event under two names, as Durham, Raleigh, Lagos and Fort Lauderdale showed on 28 Dec 2026.
CREATE FUNCTION pg_temp.one(a text, va text, ta time, b text, vb text, tb time) RETURNS boolean LANGUAGE sql AS $f$
  SELECT public.city_report_repeat(public.city_report_norm(a), va, ta, public.city_report_norm(b), vb, tb) AND public.city_report_repeat(public.city_report_norm(b), vb, tb, public.city_report_norm(a), va, ta) $f$;
SELECT pg_temp.ok(pg_temp.one(a, va, ta::time, b, vb, tb::time), a || ' (' || COALESCE(va, '-') || ') is ' || b) FROM (VALUES
  ('Duke Men''s Basketball vs Pitt', NULL, '14:00', 'Duke Blue Devils vs. Pittsburgh Panthers', 'Cameron Indoor Stadium', '14:00'), ('Duke Men''s Basketball vs Notre Dame', NULL, '14:15', 'Duke Blue Devils Mens Basketball vs. Notre Dame Fighting Irish Mens Basketball', 'Cameron Indoor Stadium', NULL),
  ('Brooklyn Nets vs. Golden State Warriors', 'Barclays Center', '19:30', 'Nets vs. Warriors', 'Barclays Center', '19:30'), ('Manchester United vs. Arsenal', 'Old Trafford', '15:00', 'Man United vs Arsenal', 'Old Trafford', '15:00'), ('Clemson vs. NC State', NULL, '13:00', 'North Carolina State Wolfpack vs. Clemson Tigers', 'Lenovo Center', '13:00'), ('The String Cheese Incident', 'Durham Performing Arts Center', '19:15', 'The String Cheese Incident: Say Cheese Tour', 'DPAC', '19:15'),
  ('Detty Dec Fest Presents Young Thug', NULL, NULL, 'Detty December Fest ft. Young Thug', 'Detty Village', NULL), ('PineCone Presents: Michael Cleveland', 'Martin Marietta Center for the Performing Arts', '19:30', 'Michael Cleveland', 'Fletcher Opera Theater', '19:30'),
  ('Josh Johnson''s Comedy Band Camp Tour', 'Au-Rene Theater', '20:30', 'JOSH JOHNSON''S COMEDY BAND CAMP', 'Au-Rene Theater', '17:00'), ('Drunk Shakespeare: A Drunk Christmas Carol', '1100 13th St NW', NULL, 'Drunk Shakespeare: A Drunk Christmas Carol (21+ Event)', 'The Sage', '17:00')) x(a, va, ta, b, vb, tb);
SELECT pg_temp.ok(NOT pg_temp.one(a, va, ta::time, b, vb, tb::time), a || ' (' || COALESCE(va, '-') || ') is not ' || b) FROM (VALUES
  ('Duke Women''s Basketball vs California', NULL, '14:00', 'Duke Blue Devils vs. California Golden Bears', 'Cameron Indoor Stadium', '14:15'), ('Duke vs. Virginia', 'Cameron Indoor Stadium', '14:00', 'Duke vs. Clemson', 'Cameron Indoor Stadium', '14:00'),
  ('John Mulaney Live', 'DPAC', '19:00', 'John Mulaney', 'Lenovo Center', '19:00'), ('New Year''s Eve', NULL, '21:00', 'New Year''s Eve at Gusto with DJ Joe', 'Gusto', '21:00'), ('Reggae Fest Popcaan No Borders', 'Barclays Center', '23:00', 'Reggae Fest Popcaan No Borders After Party', 'Barclays Center', '23:00'),
  ('Candlelight: Coldplay & Imagine Dragons', 'The Sanctuary Church', '20:45', 'Candlelight: Coldplay & Ed Sheeran', 'The Sanctuary Church', '20:45'), ('North Carolina Symphony - Mendelssohn & Strauss', 'Meymandi Concert Hall', '20:00', 'North Carolina Symphony: A Midsummer Night''s Dream', 'Meymandi Concert Hall', '20:00'),
  ('New York Knicks vs. Boston Celtics', 'Madison Square Garden', '19:30', 'New York Rangers vs. Boston Bruins', 'Madison Square Garden', '13:00'), ('Washington Wizards vs. New York Knicks', 'Capital One Arena', NULL, 'Washington Capitals vs. New York Rangers', 'Capital One Arena', NULL),
  ('Arsenal vs Chelsea', NULL, '15:00', 'Arsenal U21 vs Chelsea U21', NULL, '15:00'), ('North Carolina vs Duke', NULL, NULL, 'NC State vs Duke', NULL, NULL), ('Rivers vs Kano', NULL, '12:00', 'Rivers United vs Kano Pillars', NULL, '19:00'),
  ('Taylor Swift', 'Wembley Stadium', '19:00', 'Tribute to Taylor Swift', NULL, '19:00'), ('Basketmouth Presents: Comedy Night', NULL, '20:00', 'Alibaba Presents: Comedy Night', 'Eko Hotel', '20:00'), ('Club A presents New Year''s Eve Party', NULL, '22:00', 'Club B presents New Year''s Eve Party', NULL, '22:00'),
  ('The Cafe Wha? House Band', 'Cafe Wha?', '21:00', 'The Cafe Wha? House Band (late set)', 'Cafe Wha?', '23:45')) x(a, va, ta, b, vb, tb);
CREATE FUNCTION pg_temp.of_run(a text, va text, ta time, b text, vb text, tb time) RETURNS boolean LANGUAGE sql AS $f$ SELECT public.city_report_of_run(public.city_report_norm(a), va, ta, public.city_report_norm(b), vb, tb) $f$;
SELECT pg_temp.ok(pg_temp.of_run('Mamma Mia!', 'DPAC', '13:00', 'Mamma Mia! with Greatest Hits of Broadway', 'DPAC', '19:30') AND pg_temp.of_run('North Carolina Symphony - Mendelssohn & Strauss', 'Martin Marietta Center', '20:00', 'Mendelssohn & Strauss', 'Meymandi Concert Hall', NULL)
  AND NOT pg_temp.of_run('Mamma Mia!', 'Novello Theatre', '15:00', 'Mamma Mia! The Party', 'The O2', '15:00') AND NOT pg_temp.of_run('Big Something with Wolph', 'Lincoln Theatre', '20:30', 'Big Something 2026', 'The Lincoln Theatre', '20:30'), 'a run''s matinee is in the run; a night with its own guest is not');
-- Two names saved apart are joined when the scan ends, whichever came first; a host who hid one has hidden the event.
DELETE FROM public.city_report_events; DELETE FROM public.city_report_hidden;
INSERT INTO public.city_report_events (id, report_id, title, title_norm, venue, category, starts_on, ends_on, start_time, confidence, links, proof, first_seen_at)
SELECT pg_temp.u(x.k), l.id, x.n, public.city_report_norm(x.n), x.v, 'sports', t.d + 3, t.d + 3, '14:00', 'one_source', jsonb_build_array(jsonb_build_object('name', x.s, 'url', 'https://' || x.s)), 'page', now() - interval '2 days'
  FROM lagos l, t, (VALUES (951, 'Lions vs Kano', NULL, 'lions.example'), (952, 'Lagos Lions vs. Kano Pillars', 'Teslim Balogun Stadium', 'arena.example')) x(k, n, v, s);
SELECT public.city_report_hide_item(pg_temp.u(11), (SELECT id FROM lagos), 'w:' || pg_temp.u(951), true);
SELECT pg_temp.scan(930, jsonb_build_array(pg_temp.web('Asha Bell', d + 4))) FROM t;
SELECT pg_temp.ok((SELECT string_agg(title || '|' || venue || '|' || confidence || '|' || jsonb_array_length(links), ',') = 'Lagos Lions vs. Kano Pillars|Teslim Balogun Stadium|confirmed|2' FROM public.city_report_events, t WHERE starts_on = t.d + 3 AND proof IS NOT NULL)
  AND (SELECT count(*) = 2 FROM public.city_report_events, t WHERE starts_on = t.d + 3), 'the one with a place stays, with both links; the other is kept but not shown');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.city_report_hidden WHERE brand_id = pg_temp.u(11) AND item_key = 'w:' || pg_temp.u(952)), 'and it stays hidden for the host who hid it');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['city_report_tidy(uuid, date)', 'city_report_unlike(text, text)', 'city_report_team(text, text)', 'city_report_match(text, text)', 'city_report_place(text)', 'city_report_act(text)', 'city_report_common(text[])']) f WHERE has_function_privilege('authenticated', 'public.' || f, 'EXECUTE') OR has_function_privilege('anon', 'public.' || f, 'EXECUTE'))
  AND NOT has_table_privilege('authenticated', 'public.city_report_venue_names', 'SELECT'), 'only the scanner may use these');
-- Two events at Ticketmaster stay two after a page has shown one of them, scan after scan; and one cancelled takes out only itself.
DELETE FROM public.city_report_events;
SELECT pg_temp.scan(932 + n, jsonb_build_array(pg_temp.tm('Asha Bell Live at the Dome', d + 5, '{"venue":"The Dome"}'), pg_temp.tm('Asha Bell Live at the Dome Matinee Special', d + 5, '{"venue":"The Dome"}'), pg_temp.web('Asha Bell at the Dome', d + 5, '{"venue":"The Dome"}'))) FROM t, generate_series(0, 2) n;
SELECT pg_temp.ok((SELECT count(*) = 2 AND count(DISTINCT listing) = 2 AND count(*) FILTER (WHERE proof = 'page') = 1 FROM public.city_report_events WHERE proof IS NOT NULL), 'two at Ticketmaster are two, whatever a page shows');
SELECT pg_temp.scan(936, jsonb_build_array(pg_temp.tm('Asha Bell Live at the Dome Matinee Special', d + 5, '{"venue":"The Dome","cancelled":true}'))) FROM t;
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(title) !~ 'Matinee' FROM public.city_report_events WHERE proof IS NOT NULL), 'and a cancelled one takes out only itself');
-- A night with two shows can come back under the other show's link. It is still one event, and a cancellation still finds it.
DELETE FROM public.city_report_events;
SELECT pg_temp.scan(937, jsonb_build_array(pg_temp.web('Asha Bell Harbour Band Camp Tour', d + 5, '{"venue":"The Dome"}'), pg_temp.tm('ASHA BELL HARBOUR BAND CAMP', d + 5, '{"venue":"The Dome","links":[{"name":"Ticketmaster","url":"https://www.ticketmaster.com/show-a"}]}'))) FROM t;
SELECT pg_temp.scan(938, jsonb_build_array(pg_temp.tm('ASHA BELL HARBOUR BAND CAMP', d + 5, '{"venue":"The Dome","links":[{"name":"Ticketmaster","url":"https://www.ticketmaster.com/show-b"}]}'))) FROM t;
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(listing) LIKE '%show-b' FROM public.city_report_events WHERE proof IS NOT NULL), 'another link for the same night is the same event');
SELECT pg_temp.scan(939, jsonb_build_array(pg_temp.tm('ASHA BELL HARBOUR BAND CAMP', d + 5, '{"venue":"The Dome","cancelled":true,"links":[{"name":"Ticketmaster","url":"https://www.ticketmaster.com/show-a"}]}'))) FROM t;
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.city_report_events WHERE proof IS NOT NULL), 'and is taken out when that one is cancelled');
-- Two runs of one name saved apart keep the first day of either, and a night with two shows is at the first.
DELETE FROM public.city_report_events;
INSERT INTO public.city_report_events (report_id, title, title_norm, venue, category, starts_on, ends_on, start_time, confidence, links, proof)
SELECT l.id, x.n, public.city_report_norm(x.n), 'The Dome', 'theatre', t.d + x.f, t.d + x.u, x.h::time, 'one_source', '[{"name":"The Dome","url":"https://dome.example"}]', 'page'
  FROM lagos l, t, (VALUES ('Winter Lights', 6, 20, NULL), ('The Winter Lights', 2, 9, NULL), ('Slow Harbour Songs', 22, 22, '20:30'), ('The Slow Harbour Songs', 22, 22, '17:00')) x(n, f, u, h);
SELECT public.city_report_tidy(l.id, t.d) FROM lagos l, t;
SELECT pg_temp.ok(pg_temp.shown() ~ '^Winter Lights 2>20, (The )?Slow Harbour Songs 22$' AND (SELECT count(*) = 1 FROM public.city_report_events WHERE proof IS NOT NULL AND start_time = '17:00'), 'one run from its first day, one night from its first show');
-- One night stays one night, a lone doubtful date loses to a confirmed one, and a run gives way to its own nights.
CREATE FUNCTION pg_temp.put(p jsonb) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.city_report_events (id, report_id, title, title_norm, venue, category, starts_on, ends_on, start_time, confidence, links, proof)
  SELECT COALESCE(x.id, gen_random_uuid()), l.id, x.n, public.city_report_norm(x.n), x.v, COALESCE(x.c, 'concert'), x.f, COALESCE(x.u, x.f), x.h, COALESCE(x.cf, 'needs_check'), jsonb_build_array(jsonb_build_object('name', 'a', 'url', 'https://a.example/x')), 'page'
    FROM lagos l, jsonb_to_recordset(p) x(id uuid, n text, v text, c text, f date, u date, h time, cf text) $f$;
DELETE FROM public.city_report_events;
SELECT pg_temp.put(jsonb_build_array(
  jsonb_build_object('n', 'The Countdown - New Year''s Eve', 'v', 'Casa 45 Night Club', 'c', 'festival', 'f', y.e, 'u', y.e + 1), jsonb_build_object('n', 'The Countdown New Year''s Eve Lituation', 'v', 'Casa 45 Night Club', 'c', 'nightlife', 'f', y.e),
  jsonb_build_object('n', 'Winter Paintings', 'v', 'Old Mill', 'c', 'arts', 'f', y.e, 'u', y.e + 1), jsonb_build_object('n', 'Harbour Grand Opening Concert', 'v', 'Pier', 'f', t.d + 2, 'u', t.d + 9), jsonb_build_object('n', 'Opening Night: The Musical', 'v', 'Old Mill', 'c', 'theatre', 'f', t.d - 3, 'u', t.d + 20))) FROM t, (SELECT make_date(extract(year FROM d)::int, 12, 31) AS e FROM t) y;
SELECT public.city_report_tidy(l.id, t.d) FROM lagos l, t;
SELECT pg_temp.ok((SELECT string_agg(split_part(title, ' ', 2) || ':' || ends_on - starts_on, ',' ORDER BY title) = 'Grand:0,Night::23,Countdown:0,Paintings:1' FROM public.city_report_events WHERE proof IS NOT NULL), 'New Year''s Eve and an opening are one night, under one name; an exhibition and a musical called Opening Night keep their days');
DELETE FROM public.city_report_events;
SELECT pg_temp.put(jsonb_build_array(
  jsonb_build_object('n', 'Asha Bell: Out of Nowhere', 'v', 'The Dome', 'f', d + 5, 'cf', 'confirmed'), jsonb_build_object('n', 'Asha Bell', 'f', d + 11), jsonb_build_object('n', 'Asha Bell', 'v', 'Pier', 'f', d + 6), jsonb_build_object('n', 'Asha Bell', 'f', d + 7, 'cf', 'one_source'), jsonb_build_object('n', 'Asha Bell', 'f', d + 25),
  jsonb_build_object('n', 'New Year Party', 'v', 'The Dome', 'f', d + 5, 'cf', 'confirmed'), jsonb_build_object('n', 'Party', 'f', d + 9), jsonb_build_object('n', 'Bode Cole', 'f', d + 9), jsonb_build_object('n', 'Karaoke Night at Bogobiri', 'v', 'Bogobiri', 'c', 'nightlife', 'f', d + 5, 'cf', 'confirmed'), jsonb_build_object('n', 'Karaoke Night', 'c', 'nightlife', 'f', d + 12))) FROM t;
SELECT public.city_report_tidy(l.id, t.d) FROM lagos l, t;
SELECT pg_temp.ok(pg_temp.shown() = 'Asha Bell: Out of Nowhere 5, Karaoke Night at Bogobiri 5, New Year Party 5, Asha Bell 6, Asha Bell 7, Bode Cole 9, Party 9, Karaoke Night 12, Asha Bell 25', 'only a date with no place, no second site and a confirmed night close by goes');
DELETE FROM public.city_report_events; DELETE FROM public.city_report_hidden;
SELECT pg_temp.put(jsonb_build_array(
  jsonb_build_object('id', pg_temp.u(961), 'n', 'Harbour Songs', 'v', 'The Dome', 'c', 'theatre', 'f', d + 5, 'u', d + 6, 'h', '20:00'), jsonb_build_object('id', pg_temp.u(962), 'n', 'Harbour Songs with Asha Bell', 'v', 'The Dome', 'c', 'theatre', 'f', d + 5, 'h', '18:00'), jsonb_build_object('n', 'Harbour Songs with Asha Bell', 'v', 'The Dome', 'c', 'theatre', 'f', d + 6, 'h', '20:00'),
  jsonb_build_object('n', 'Big Something', 'v', 'Pier', 'f', d + 8, 'u', d + 9), jsonb_build_object('n', 'Big Something with Wolph', 'v', 'Pier', 'f', d + 8), jsonb_build_object('n', 'Big Something with Jacoozy', 'v', 'Pier', 'f', d + 9),
  jsonb_build_object('n', 'Slow Tide', 'v', 'Pier', 'f', d + 12, 'u', d + 14), jsonb_build_object('n', 'Slow Tide with Bode Cole', 'v', 'Pier', 'f', d + 12), jsonb_build_object('n', 'Slow Tide with Bode Cole', 'v', 'Pier', 'f', d + 13))) FROM t;
SELECT public.city_report_hide_item(pg_temp.u(11), (SELECT id FROM lagos), 'w:' || pg_temp.u(961), true);
SELECT public.city_report_tidy(l.id, t.d) FROM lagos l, t;
SELECT pg_temp.ok(pg_temp.shown() = 'Harbour Songs with Asha Bell 5, Harbour Songs with Asha Bell 6, Big Something 8>9, Big Something with Wolph 8, Big Something with Jacoozy 9, Slow Tide 12>14, Slow Tide with Bode Cole 12, Slow Tide with Bode Cole 13', 'a run goes when one fuller name fills its every night, and only then');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.city_report_hidden WHERE brand_id = pg_temp.u(11) AND item_key = 'w:' || pg_temp.u(962)), 'and its nights stay hidden for the host who hid it');
-- A check of one date late in the run sees only its last nights here, and must not take the whole run out.
SELECT pg_temp.put(jsonb_build_array(jsonb_build_object('n', 'Late Tide', 'v', 'Quay', 'f', d + 15, 'u', d + 20), jsonb_build_object('n', 'Late Tide with Bode Cole', 'v', 'Quay', 'f', d + 19), jsonb_build_object('n', 'Late Tide with Bode Cole', 'v', 'Quay', 'f', d + 20))) FROM t;
SELECT public.city_report_tidy(l.id, t.d + 19) FROM lagos l, t;
SELECT pg_temp.ok(pg_temp.shown() ~ 'Late Tide 15>20', 'a check of one late date leaves a run whose first nights are not here by themselves');
SELECT pg_temp.ok((SELECT away @> ARRAY['Aula Magna', 'Ferme du Biéreau'] FROM public.city_reports WHERE country_code = 'BE' AND name = 'Brussels') IS NOT FALSE AND public.city_report_venue_fits('Detty Festival Stage', 'Detty December Village'), 'two halls out of town, and one ground under two names');
-- A town is told from a street.
DELETE FROM public.city_report_events;
UPDATE public.city_reports SET away = ARRAY['Wavre', 'Raleigh'] WHERE id = (SELECT id FROM lagos);
INSERT INTO public.city_report_events (report_id, title, title_norm, venue, category, starts_on, ends_on, confidence, links, proof)
SELECT l.id, x.n, public.city_report_norm(x.n), x.v, 'concert', t.d + 1, t.d + 1, 'one_source', '[{"name":"The Dome","url":"https://dome.example"}]', 'page'
  FROM lagos l, t, (VALUES ('Alpha', 'Chaussée de Wavre 150, Ixelles'), ('Bravo', '1201 Raleigh Rd'), ('Charlie', 'Raleigh Improv'), ('Delta', 'Hall Polyvalent, Wavre')) x(n, v);
SELECT public.city_report_tidy(l.id, t.d) FROM lagos l, t;
SELECT pg_temp.ok(pg_temp.shown() = 'Alpha 1, Bravo 1', 'a street named after the next town is not in it: ' || COALESCE(pg_temp.shown(), '-'));
-- The scanner is told which towns to leave out.
UPDATE public.city_reports SET away = ARRAY['Ibadan'] WHERE id = (SELECT id FROM lagos);
UPDATE public.city_report_jobs SET state = 'done';
INSERT INTO public.city_report_jobs (id, report_id, kind, week_start, state) SELECT pg_temp.u(931), id, 'manual', public.city_report_week(timezone, now()), 'queued' FROM public.city_reports WHERE id = (SELECT id FROM lagos);
SELECT pg_temp.ok(public.city_report_claim() -> 'away' = '["Ibadan"]', 'the scanner is told which towns are not the city''s');
UPDATE public.city_report_jobs SET state = 'done';
-- The busiest city, 1,200 events twice over, inside the database's 8 seconds for one call.
CREATE TEMP TABLE clock AS SELECT clock_timestamp() AS s;
SELECT pg_temp.scan(918, (SELECT jsonb_agg(pg_temp.tm((ARRAY['Jazz','Comedy','Winter','Late','Sunday','Brooklyn','Live','Club'])[1 + g % 8] || ' ' || (ARRAY['Night','Quartet','Sessions','Party','Festival','Trio','Show'])[1 + g % 7] || ' with ' || left(md5((g % 400)::text), 6) || ' ' || left(md5(g::text), 5), d + g % 27, jsonb_build_object('venue', 'Room ' || g % 25 || ' Hall'))) FROM t, generate_series(1, 1200) g), now(), true);
INSERT INTO clock VALUES (clock_timestamp());
SELECT pg_temp.scan(919, (SELECT jsonb_agg(pg_temp.web((ARRAY['Jazz','Comedy','Winter','Late'])[1 + g % 4] || ' Night with ' || left(md5((g % 400)::text), 6), d + g % 27, jsonb_build_object('venue', 'Room ' || g % 25 || ' Hall'))) FROM t, generate_series(1, 150) g) || (SELECT jsonb_agg(pg_temp.tm((ARRAY['Jazz','Comedy','Winter','Late','Sunday','Brooklyn','Live','Club'])[1 + g % 8] || ' ' || (ARRAY['Night','Quartet','Sessions','Party','Festival','Trio','Show'])[1 + g % 7] || ' with ' || left(md5((g % 400)::text), 6) || ' ' || left(md5(g::text), 5), d + g % 27, jsonb_build_object('venue', 'Room ' || g % 25 || ' Hall'))) FROM t, generate_series(1, 1200) g), now(), true);
SELECT pg_temp.ok(max(took) < interval '8 seconds', 'a busy city saves in time: the slower of two scans in ' || max(took))
  FROM (SELECT lead(s, 1, clock_timestamp()) OVER (ORDER BY s) - s AS took FROM clock) x;
ROLLBACK TO SAVEPOINT proof;

-- 14. Nights, not calendar days
SELECT pg_temp.ok(public.city_report_first_night('2026-12-27 00:30+01', 'Africa/Lagos') = '2026-12-26' AND public.city_report_first_night('2026-12-26 22:00+01', 'Africa/Lagos') = '2026-12-26', 'half past midnight belongs to the evening before');
SELECT pg_temp.ok(public.city_report_last_night('2026-12-26 22:00+01', '2026-12-27 06:00+01', 'Africa/Lagos') = '2026-12-26' AND public.city_report_last_night('2026-12-25 12:00+01', '2026-12-27 23:00+01', 'Africa/Lagos') = '2026-12-27', 'a long night is one night; a festival is every day');
SET LOCAL session_replication_role = replica;
SELECT pg_temp.listing(121, 12, 'After midnight', 'event', d + 1, '00:30') FROM t;
SELECT pg_temp.listing(122, 12, 'Three day fair', 'event', d - 1, '10:00') FROM t;
UPDATE public.event_dates SET end_at = start_at + interval '58 hours' WHERE event_id = pg_temp.u(122);
SET LOCAL session_replication_role = origin;
SELECT pg_temp.ok((SELECT string_agg(i ->> 'title', ',' ORDER BY i ->> 'title') = 'After midnight,Three day fair' FROM t, jsonb_array_elements(public.city_report_night((SELECT id FROM lagos), d, pg_temp.u(11), NULL, now())) i WHERE i ->> 'source' = 'mingla'), 'both show on the night in between');
SELECT pg_temp.ok(NOT public.city_report_night((SELECT id FROM lagos), d + 1, pg_temp.u(11), NULL, now())::text LIKE '%After midnight%', 'and not on the evening after') FROM t;

-- 15. A shared city has a place's name
SELECT pg_temp.ok(bool_and(public.city_report_open(n, 'NG', 4.0, 4.0, NULL, 'host', NULL, now()) IS NULL), 'a sentence, an address or a web link is refused') FROM unnest(ARRAY['Book at evil.com now', 'evil.com', 'Lagos" OR site:x', '12 Broad Street', 'Come to my party in this city tonight', '', 'x']) n;
SELECT pg_temp.ok(bool_and(public.city_report_open(n, 'NG', 20.0 + o * 2, 20.0, NULL, 'host', NULL, now()) IS NOT NULL), 'real names pass') FROM unnest(ARRAY['St. Albans', 'Ile-Ife', 'Saint-Étienne', 'N''Djamena', 'Àkúrẹ́']) WITH ORDINALITY x(n, o);
SET LOCAL session_replication_role = replica;
SELECT pg_temp.listing(130, 11, 'Manchester night', 'event', d, '21:00', p_city => 'Manchester', p_lat => 53.48, p_lng => -2.24, p_tz => 'Europe/London') FROM t;
SELECT pg_temp.ok((SELECT country_code = 'GB' FROM public.city_report_listing_place(pg_temp.u(130))), 'the place decides the country, not the brand');
SET LOCAL session_replication_role = origin;

-- 16. Admin
SELECT pg_temp.ok(pg_get_functiondef('public.admin_city_report_set(boolean, boolean)'::regprocedure) ~ 'updated_at = now\(\) WHERE id', 'the switch names its row, as production requires');
SELECT pg_temp.ok(pg_temp.denied('SELECT public.admin_city_report_overview()', '42501') AND pg_temp.denied('SELECT public.admin_city_report_set(false)', '42501'), 'a host cannot open the Admin panel');
SELECT pg_temp.be(pg_temp.u(3));
SELECT pg_temp.ok((public.admin_city_report_set(false) ->> 'visible') = 'false', 'Admin can switch it off');
SELECT pg_temp.ok((SELECT NOT visible AND scanning FROM public.city_report_settings), 'and only that switch moves');
SELECT pg_temp.ok(public.admin_city_report_retry((SELECT id FROM public.city_reports WHERE name = 'Durham')) AND NOT public.admin_city_report_retry((SELECT id FROM lagos)), 'and retry a failed scan');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM cron.job WHERE jobname = 'issue_5023_city_report_tick' AND schedule = '11-59/15 * * * *'), 'one job every 15 minutes');

-- 17. One city's switch
CREATE TEMP TABLE o AS SELECT public.admin_city_report_overview() AS v;
CREATE FUNCTION pg_temp.city(p_name text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT c FROM jsonb_array_elements(public.admin_city_report_overview() -> 'cities') c WHERE c ->> 'name' = p_name $f$;
CREATE FUNCTION pg_temp.list(p_key text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT c FROM jsonb_array_elements(public.admin_city_report_overview() -> 'lists') c WHERE c ->> 'key' = p_key $f$;
CREATE FUNCTION pg_temp.id(p_name text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM public.city_reports WHERE name = p_name $f$;
CREATE FUNCTION pg_temp.last() RETURNS bigint LANGUAGE sql AS $f$ SELECT max(id) FROM public.city_report_changes $f$;
SELECT public.admin_city_report_set(true, true);
SELECT pg_temp.ok((SELECT jsonb_array_length(v -> 'cities') = (SELECT count(*) FROM public.city_reports) AND jsonb_array_length(v -> 'lists') = 6 FROM o), 'Admin sees every city and the six country lists');
SELECT pg_temp.ok(pg_temp.city('Raleigh') ->> 'shared_with' = 'Cary', 'and who shares one');
SELECT public.admin_city_report_switch(pg_temp.id('Lagos'), false);
SELECT pg_temp.be(pg_temp.u(1));
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(101)) ->> 'state' = 'off', 'a city that is off is hidden from its hosts');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), NULL, NULL, '{"city":"Lagos","country_code":"NG","lat":6.45,"lng":3.4}', ARRAY[(SELECT far + 50 FROM t)]) ->> 'state' = 'off' AND NOT EXISTS (SELECT 1 FROM public.city_report_jobs j, t WHERE j.target_date = t.far + 50), 'and hosting there does not start it');
DELETE FROM public.city_report_jobs WHERE report_id = pg_temp.id('Lagos') AND kind <> 'date';
SELECT public.city_report_tick();
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.city_report_jobs WHERE report_id = pg_temp.id('Lagos') AND kind <> 'date') AND (SELECT NOT is_on FROM public.city_reports WHERE id = pg_temp.id('Lagos')), 'nor does it get its Monday scan, or come back by itself');
SELECT pg_temp.be(pg_temp.u(3));
SELECT pg_temp.ok(public.city_report_monday_money('2026-12-01 12:00+00') = (SELECT count(*) * 4 * 22500 FROM public.city_reports WHERE state = 'active' AND is_on), 'no money is kept back for it');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.admin_city_report_scan(%L)', pg_temp.id('Lagos')), '22023'), 'nor can it be scanned by hand');
SELECT public.admin_city_report_undo(pg_temp.last());
SELECT pg_temp.ok((pg_temp.city('Lagos') ->> 'is_on')::boolean AND EXISTS (SELECT 1 FROM public.city_report_jobs WHERE report_id = pg_temp.id('Lagos') AND kind = 'first' AND state = 'queued'), 'undo turns it back on, with a scan');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.city_report_changes WHERE undone) AND (SELECT kind = 'undo' FROM public.city_report_changes WHERE id = pg_temp.last()), 'an undo is written down, not wiped');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.admin_city_report_undo(%s)', pg_temp.last() - 1), 'PT409'), 'and is done once');

-- 18. Site lists
SELECT pg_temp.ok((SELECT string_agg(c ->> 'name', ',' ORDER BY c ->> 'name') FROM jsonb_array_elements(pg_temp.list('ng') -> 'used_by') c) LIKE '%Enugu%' AND pg_temp.city('Lagos') ->> 'list' = 'ng-lagos' AND pg_temp.city('Lagos') ->> 'country_list' = 'ng', 'which city uses which list');
SELECT pg_temp.ok((SELECT (x ->> 'events')::int >= 1 FROM jsonb_array_elements(pg_temp.city('Lagos') -> 'sites') x WHERE x ->> 'host' = 'tix.africa'), 'what each site gave');
SELECT pg_temp.ok((public.city_report_searches(s, false)) = (SELECT public.city_report_searches(z, false) FROM public.city_report_search_sets z WHERE z.key = 'ng-lagos') AND jsonb_array_length(public.city_report_searches(s, false)) = 14, 'a list writes its own searches') FROM public.city_report_search_sets s WHERE s.key = 'ng-lagos';
SELECT pg_temp.ok(bool_and(jsonb_array_length(public.city_report_searches(s, false)) = public.city_report_count(s.general, s.shared, s.sites) AND jsonb_array_length(public.city_report_searches(s, true)) = 2), 'and the count shown is the count made') FROM public.city_report_search_sets s;
CREATE FUNCTION pg_temp.sites(p_from jsonb, p_add jsonb DEFAULT '[]', p_drop text DEFAULT '') RETURNS jsonb LANGUAGE sql AS $f$ SELECT COALESCE(jsonb_agg(jsonb_build_object('host', x -> 'host', 'searches', x -> 'searches')), '[]') FROM jsonb_array_elements(p_from || p_add) x WHERE x ->> 'host' <> p_drop $f$;
CREATE TEMP TABLE was AS SELECT pg_temp.city('Enugu') AS e, pg_temp.list('ng') AS ng;
SELECT public.admin_city_report_save(pg_temp.id('Enugu'), e ->> 'rev', pg_temp.sites(e -> 'sites', '[{"host":"enugutickets.example","searches":1}]', 'ariiyatickets.com'), '["https://enugu.example/whats-on"]') FROM was;
SELECT pg_temp.ok(pg_temp.city('Enugu') ->> 'list' = 'r-' || pg_temp.id('Enugu') AND pg_temp.list('ng') ->> 'rev' = ng ->> 'rev', 'a changed city gets its own list, and the country''s stays') FROM was;
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.city_report_search_sets s, jsonb_array_elements_text(public.city_report_searches(s, false)) q WHERE s.key = 'r-' || pg_temp.id('Enugu') AND q = 'site:enugutickets.example {city} {m1}'), 'the new site is searched');
SELECT pg_temp.ok((SELECT jsonb_array_length(e -> 'slots') IS NULL AND e ->> 'q' = 'eventbrite.com/e' FROM public.city_report_search_sets s, jsonb_array_elements(s.sites) e WHERE s.key = 'r-' || pg_temp.id('Enugu') AND e ->> 'host' = 'eventbrite.com'), 'and the rest keep how they were tuned');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.admin_city_report_save(%L, %L, ''[]'')', pg_temp.id('Enugu'), e ->> 'rev'), 'PT409'), 'a save from an old page is refused') FROM was;
SELECT pg_temp.ok(bool_and(pg_temp.denied(format('SELECT public.admin_city_report_save(%L, %L, %L)', pg_temp.id('Enugu'), pg_temp.city('Enugu') ->> 'rev', x), '22023')), 'bad, repeated or too many sites are refused') FROM unnest(ARRAY[
  '[{"host":"not a site","searches":1}]', '[{"host":"google.com","searches":1}]', '[{"host":"events.usemingla.com","searches":1}]', '[{"host":"a.com OR site:b.com","searches":1}]', '[{"host":"a.com","searches":9}]', '[{"host":"a.com"}]',
  '[{"host":"a.com","searches":1},{"host":"a.com","searches":2}]', '[{"host":"a.com","searches":4},{"host":"b.com","searches":4},{"host":"c.com","searches":4},{"host":"d.com","searches":4}]']) x;
SELECT pg_temp.ok(bool_and(pg_temp.denied(format('SELECT public.admin_city_report_save(%L, %L, NULL, %L)', pg_temp.id('Enugu'), pg_temp.city('Enugu') ->> 'rev', x), '22023')), 'a ticket site''s page, a plain-http page and a repeat are refused') FROM unnest(ARRAY[
  '["https://www.eventbrite.com/d/nigeria--lagos/events/"]', '["https://instagram.com/x"]', '["http://a.com/x"]', '["https://a.com/x","https://a.com/x"]', '["https://127.0.0.1/x"]', '["https://localhost/x"]', '[1]']) x;
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.admin_city_report_follow(%L, %L)', pg_temp.id('Enugu'), e ->> 'rev'), 'PT409'), 'nor can an old page drop a newer list') FROM was;
SELECT public.admin_city_report_follow(pg_temp.id('Enugu'), pg_temp.city('Enugu') ->> 'rev');
SELECT pg_temp.ok(pg_temp.city('Enugu') ->> 'list' = 'ng' AND pg_temp.city('Enugu') -> 'pages' = '["https://enugu.example/whats-on"]', 'back to the country''s list; its pages stay');
SELECT public.admin_city_report_undo(pg_temp.last());
SELECT pg_temp.ok(pg_temp.city('Enugu') -> 'sites' @> '[{"host":"enugutickets.example"}]', 'and undo brings its own list back');
SELECT public.admin_city_report_save_list('ng', ng ->> 'rev', pg_temp.sites(ng -> 'sites', '[{"host":"naijalist.example","searches":0}]')) FROM was;
SELECT pg_temp.ok((SELECT count(*) >= 1 AND bool_and(c -> 'sites' @> '[{"host":"naijalist.example"}]') FROM jsonb_array_elements(public.admin_city_report_overview() -> 'cities') c WHERE c ->> 'list' = 'ng') AND NOT pg_temp.city('Lagos') -> 'sites' @> '[{"host":"naijalist.example"}]', 'a country''s list changes every city on it, and no other');
SELECT pg_temp.ok(pg_temp.denied('SELECT public.admin_city_report_save_list(''ng-lagos'', ''x'', ''[]'')', 'P0002'), 'a city''s own list is changed on the city');

-- 19. Scan now, a try, and adding a city
DELETE FROM public.city_report_jobs;
SELECT public.admin_city_report_scan(pg_temp.id('Lagos'));
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.admin_city_report_scan(%L)', pg_temp.id('Lagos')), '22023'), 'one scan at a time');
TRUNCATE jobs; INSERT INTO jobs SELECT public.city_report_claim();
SELECT pg_temp.ok((SELECT j ->> 'kind' = 'manual' AND j ->> 'page_search' LIKE '{city} concerts%' AND j -> 'sites' @> '["tix.africa"]' FROM jobs), 'it is a whole scan, pages too');
SELECT public.city_report_finish((j ->> 'id')::uuid, 1, '[]', 20000, 15, '[{"url":"https://news.example/list","title":"List","chosen":false,"error":null}]') FROM jobs;
SELECT pg_temp.ok(pg_temp.city('Lagos') #>> '{pages_read,0,url}' = 'https://news.example/list' AND (pg_temp.city('Lagos') ->> 'scanned_today')::boolean, 'the pages it read are shown');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.admin_city_report_scan(%L)', pg_temp.id('Lagos')), '22023'), 'once a day');
SELECT public.city_report_tick();
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.city_report_jobs WHERE report_id = pg_temp.id('Lagos') AND kind = 'weekly'), 'and Monday''s own scan still comes');
DELETE FROM public.city_report_jobs WHERE kind <> 'manual';
CREATE TEMP TABLE try AS SELECT public.admin_city_report_try(pg_temp.id('Lagos'), 'newsite.example') AS id;
TRUNCATE jobs; INSERT INTO jobs SELECT public.city_report_claim();
SELECT pg_temp.ok((SELECT j ->> 'kind' = 'try' AND j ->> 'site' = 'newsite.example' AND j -> 'searches' = '["site:newsite.example {city} {m1}"]' AND j ->> 'page_search' IS NULL FROM jobs), 'a try is one search on that site');
SELECT pg_temp.ok((SELECT public.city_report_finish((j ->> 'id')::uuid, 1, '[]', 1) IS NULL FROM jobs), 'and can never replace a report');
SELECT public.city_report_tried((j ->> 'id')::uuid, 1, '{"results":8,"events":[]}', 1000, 1) FROM jobs;
SELECT pg_temp.ok((SELECT public.admin_city_report_try_result(id) @> '{"state":"done","result":{"results":8}}' FROM try) AND pg_temp.city('Lagos') #>> '{scan,state}' = 'done', 'its answer comes back');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.admin_city_report_try(%L, %L)', pg_temp.id('Lagos'), 'usemingla.com'), '22023'), 'Mingla is always in, so it is not a site to try');
SET LOCAL session_replication_role = replica;
INSERT INTO public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, coverage_radius_km, tile_radius_m, status, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, is_live_for_consumers)
VALUES (pg_temp.u(31), 'p5023-31', 'Chicago', 'US', 'US', 41.8781, -87.6298, 10, 1500, 'draft', 41.7, -87.8, 42.0, -87.5, false), (pg_temp.u(32), 'p5023-32', 'Toronto', 'CA', 'CA', 43.6532, -79.3832, 10, 1500, 'draft', 43.5, -79.6, 43.8, -79.1, false);
SET LOCAL session_replication_role = origin;
SELECT pg_temp.ok((SELECT string_agg((a ->> 'name') || '=' || (a ->> 'list'), ',') = 'Chicago=us,Toronto=any' FROM jsonb_array_elements(public.admin_city_report_overview() -> 'addable') a), 'the cities that can be added');
SELECT public.admin_city_report_add(pg_temp.u(32), false);
SELECT pg_temp.ok(NOT (pg_temp.city('Toronto') ->> 'is_on')::boolean AND pg_temp.city('Toronto') ->> 'origin' = 'admin' AND pg_temp.city('Toronto') ->> 'timezone' = 'America/Toronto', 'added, but kept off');
SELECT public.admin_city_report_add(pg_temp.u(31), true, pg_temp.id('New York'));
SELECT pg_temp.ok((SELECT NOT public.city_report_searches(s, false)::text LIKE '%Brooklyn%' AND public.city_report_searches(s, false)::text LIKE '%posh.vip/e {city} {w2}%' FROM public.city_report_search_sets s WHERE s.key = 'r-' || pg_temp.id('Chicago')), 'a copied list leaves the other city''s streets behind');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.admin_city_report_add(%L, true)', pg_temp.u(31)), '22023'), 'the same city is not added twice');
UPDATE public.city_reports SET last_needed_at = now() - interval '60 days' WHERE name = 'Chicago';
SELECT public.city_report_tick();
SELECT pg_temp.ok((SELECT state = 'active' FROM public.city_reports WHERE name = 'Chicago'), 'and it is scanned though nobody hosts there');
-- A list two cities share: taking one city back never undoes what was changed for the other since.
UPDATE public.city_reports SET search_set = 'us-durham' WHERE name IN ('Chicago', 'Durham');
SELECT public.admin_city_report_save(pg_temp.id('Chicago'), pg_temp.city('Chicago') ->> 'rev', '[{"host":"a.example","searches":1}]');
CREATE TEMP TABLE shared AS SELECT pg_temp.last() AS id;
SELECT public.admin_city_report_undo(id) FROM shared;
SELECT pg_temp.ok(pg_temp.city('Chicago') ->> 'list' = 'us-durham' AND pg_temp.city('Chicago') -> 'sites' = pg_temp.city('Durham') -> 'sites', 'undo goes back to the shared list');
SELECT public.admin_city_report_save(pg_temp.id('Chicago'), pg_temp.city('Chicago') ->> 'rev', '[{"host":"a.example","searches":1}]');
UPDATE shared SET id = pg_temp.last();
SELECT public.admin_city_report_save(pg_temp.id('Durham'), pg_temp.city('Durham') ->> 'rev', '[{"host":"b.example","searches":1}]');
SELECT pg_temp.ok(pg_temp.denied(format('SELECT public.admin_city_report_undo(%s)', id), 'PT409') AND pg_temp.city('Durham') -> 'sites' @> '[{"host":"b.example"}]', 'but not over the other city''s newer change') FROM shared;
-- An off city stays off for a host who names another country for the same spot.
SELECT pg_temp.be(pg_temp.u(2));
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(12), NULL, NULL, '{"city":"Toronto","country_code":"US","lat":43.66,"lng":-79.39}') ->> 'state' = 'off' AND (SELECT count(*) = 1 FROM public.city_reports WHERE name = 'Toronto'), 'naming another country does not reopen it');

-- 20. Only Mingla admins
SELECT pg_temp.be(pg_temp.u(1));
SELECT pg_temp.ok(bool_and(pg_temp.denied(q, '42501')), 'a host can do none of it') FROM unnest(ARRAY['SELECT public.admin_city_report_switch(gen_random_uuid(), false)', 'SELECT public.admin_city_report_save(gen_random_uuid(), ''x'')', 'SELECT public.admin_city_report_save_list(''ng'', ''x'', ''[]'')',
  'SELECT public.admin_city_report_follow(gen_random_uuid(), ''x'')', 'SELECT public.admin_city_report_scan(gen_random_uuid())', 'SELECT public.admin_city_report_add(gen_random_uuid(), true)', 'SELECT public.admin_city_report_undo(1)',
  'SELECT public.admin_city_report_try(gen_random_uuid(), ''a.com'')', 'SELECT public.admin_city_report_try_result(gen_random_uuid())']) q;
ROLLBACK;
