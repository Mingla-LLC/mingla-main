-- MINGLA-INVARIANT: I-5023-CITY-SHARED | issue #5023 | A city has one report, one scan a week and one check per date, however many hosts open it.
-- MINGLA-INVARIANT: I-5023-CITY-PUBLIC-ONLY | issue #5023 | A report shows another host's listing only when the public can already find it, and never a hidden address.
-- MINGLA-INVARIANT: I-5023-CITY-SPEND-STOP | issue #5023 | Every paid attempt reserves its cost first; nothing starts past the monthly cap, and date checks cannot use the Mondays' money.
-- MINGLA-INVARIANT: I-5023-CITY-BRAND-GATE | issue #5023 | Only a brand's own team reads its report, and only through the functions.
-- issue #5023: City report (20290319055023_issue_5023_city_report.sql).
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
INSERT INTO public.admin_internal_brands (brand_id, is_internal) VALUES (pg_temp.u(13), true);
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
  AND NOT (r = 'authenticated' AND p.proname IN ('city_report_read', 'city_report_hide_item', 'admin_city_report_overview', 'admin_city_report_set', 'admin_city_report_retry'))), 'only the five app functions can be called');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_class c, unnest(ARRAY['anon', 'authenticated']) r WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname ~ '^city_report' AND (NOT c.relrowsecurity OR has_table_privilege(r, c.oid, 'SELECT, INSERT, UPDATE, DELETE'))), 'no table is open to an app');

-- 3. Mingla listings: live, public only
SELECT pg_temp.be(pg_temp.u(1));
CREATE TEMP TABLE got AS SELECT public.city_report_read(pg_temp.u(11), pg_temp.u(101)) AS r;
SELECT pg_temp.ok((SELECT r ->> 'state' = 'first_scan' AND r ->> 'city' = 'Lagos' AND r #>> '{self,start_time}' = '22:00' AND r #>> '{self,category}' = 'nightlife' FROM got), 'before the first scan the report still opens');
SELECT pg_temp.ok((SELECT string_agg(i ->> 'title', ',' ORDER BY i ->> 'title') = 'Brunch list,Island tasting,Lagoon Sessions,Name only' FROM got, jsonb_array_elements(r #> '{dates,0,events}') i), 'every public listing that night and nothing else');
SELECT pg_temp.ok((SELECT i ->> 'venue' IS NULL AND (i ->> 'address_hidden')::boolean FROM got, jsonb_array_elements(r #> '{dates,0,events}') i WHERE i ->> 'title' = 'Lagoon Sessions'), 'a hidden address stays hidden');
SELECT pg_temp.ok((SELECT i ->> 'price' = 'Free' AND (i ->> 'daytime')::boolean AND i #>> '{mingla_path,brand_slug}' = 'lagoon-5023' FROM got, jsonb_array_elements(r #> '{dates,0,events}') i WHERE i ->> 'title' = 'Brunch list'), 'an RSVP reads as free, with its link');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(114)) ->> 'state' = 'online', 'online has no city');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(115)) ->> 'state' = 'no_location', 'no place yet');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(116)) ->> 'city' = 'Lagos', 'a city name with no map point still matches');
SELECT pg_temp.ok(public.city_report_read(pg_temp.u(11), pg_temp.u(117)) ->> 'state' = 'over', 'past events say so');

-- 4. The first scan
CREATE TEMP TABLE jobs (j jsonb);
UPDATE public.city_report_jobs SET run_after = now() + interval '1 day' WHERE report_id <> (SELECT id FROM lagos);
INSERT INTO jobs SELECT public.city_report_claim();
SELECT pg_temp.ok((SELECT j ->> 'city' = 'Lagos' AND jsonb_array_length(j -> 'searches') = 12 AND (j ->> 'attempt')::int = 1 AND (j ->> 'window_end')::date - (j ->> 'window_start')::date BETWEEN 20 AND 27 FROM jobs), 'the scan is 12 searches over four weeks');
SELECT pg_temp.ok(public.city_report_claim() IS NULL, 'a second worker finds nothing to do');
SELECT pg_temp.ok(public.city_report_spent(date_trunc('month', now() AT TIME ZONE 'UTC')::date) = 24000, 'the cost is held before any search');
CREATE FUNCTION pg_temp.web(p_title text, p_day date, p_extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $f$ SELECT jsonb_build_object('title', p_title, 'venue', 'Eko Hotel', 'category', 'concert', 'starts_on', p_day, 'start_time', '20:00', 'price', 'From ₦10,000', 'confidence', 'one_source', 'big', true, 'links', jsonb_build_array(jsonb_build_object('name', 'Tix Africa', 'url', 'https://tix.africa/' || md5(p_title)))) || p_extra $f$;
SELECT pg_temp.ok(public.city_report_finish((j ->> 'id')::uuid, 1, jsonb_build_array(pg_temp.web('Afro Nation Lagos', d), pg_temp.web('Lagoon Sessions Live', d), pg_temp.web('Our Own Party!', d), pg_temp.web('Bad link', d, '{"links":[{"name":"X","url":"javascript:alert(1)"}]}'),
  pg_temp.web('Long exhibition', d - 1, jsonb_build_object('ends_on', d + 5, 'category', 'arts', 'start_time', null)), pg_temp.web('Too far', far)), 14500, 12) = 4, 'good events are kept; bad links and wrong dates are not') FROM jobs, t;
SELECT pg_temp.ok(public.city_report_spent(date_trunc('month', now() AT TIME ZONE 'UTC')::date) = 14500, 'then the real cost replaces it');
TRUNCATE got; INSERT INTO got SELECT public.city_report_read(pg_temp.u(11), pg_temp.u(101));
SELECT pg_temp.ok((SELECT string_agg(i ->> 'title', ',' ORDER BY i ->> 'title') = 'Afro Nation Lagos,Brunch list,Island tasting,Lagoon Sessions,Long exhibition,Name only' FROM got, jsonb_array_elements(r #> '{dates,0,events}') i), 'an outside copy of a Mingla event, or of your own, is dropped');
SELECT pg_temp.ok((SELECT r ->> 'state' = 'ready' AND r #>> '{dates,0,coverage}' = 'weekly' AND NOT (r ->> 'stale')::boolean AND r -> 'sources' = '[{"name": "Mingla", "count": 4}, {"name": "Tix Africa", "count": 2}, {"name": "Eventbrite", "count": 0}, {"name": "Instagram", "count": 0}, {"name": "Jetron", "count": 0}]' FROM got), 'ready, with its sources counted, and the ones that had nothing');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM got, jsonb_array_elements(r #> '{dates,0,events}') i WHERE i ->> 'source' = 'web' AND (i ->> 'new_this_week')::boolean), 'nothing is "new" on a first scan');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.city_report_jobs WHERE state = 'done' AND candidates IS NOT NULL), 'search results are not kept');

SELECT pg_temp.ok((SELECT r ->> 'state' = 'over' AND r -> 'dates' = '[]' FROM (SELECT public.city_report_read(pg_temp.u(11), pg_temp.u(117)) r) x), 'a past night with nothing around it just closes');
INSERT INTO public.city_report_events (report_id, title, title_norm, category, starts_on, ends_on, start_time, confidence, links) SELECT l.id, 'Last month''s show', 'last month s show', 'concert', t.d - 30, t.d - 30, '20:00', 'confirmed', '[{"name":"Tix Africa","url":"https://tix.africa/last"}]' FROM lagos l, t;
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
SELECT pg_temp.ok(public.city_report_monday_money('2026-12-01 12:00+00') = (SELECT count(*) * 4 * 14000 FROM public.city_reports WHERE state = 'active') AND public.city_report_monday_money('2026-12-28 12:00+00') = 0, 'the remaining Mondays are kept back');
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
SELECT pg_temp.ok((SELECT count(*) = 3 AND sum(COALESCE(actual_microusd, reserved_microusd)) = 51000 FROM public.city_report_spend s JOIN public.city_report_jobs j ON j.id = s.job_id WHERE j.report_id = (SELECT id FROM public.city_reports WHERE name = 'Durham')), 'every try is on the books');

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
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.city_report_take_prepared()), 'one worker takes them');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.city_report_take_prepared()), 'and the next takes none');
SELECT pg_temp.ok((SELECT public.city_report_batched(ARRAY[(j ->> 'id')::uuid], 'batch_1') = 1 FROM jobs), 'the batch is on record');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.city_report_waiting()) AND (SELECT count(*) = 1 FROM public.city_report_waiting(now() + interval '6 minutes') WHERE batch_id = 'batch_1'), 'and collected later');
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
SELECT pg_temp.ok(public.city_report_monday_money('2026-12-28 12:00+00') = 24000, 'a Monday scan still to run keeps its money on the Monday itself');

-- 13. One event, one row; two events, two rows
CREATE FUNCTION pg_temp.same(a text, va text, ta time, b text, vb text, tb time) RETURNS boolean LANGUAGE sql AS $f$ SELECT public.city_report_same(public.city_report_norm(a), va, ta, public.city_report_norm(b), vb, tb) $f$;
SELECT pg_temp.ok(NOT pg_temp.same('New Year Eve Boat Party', 'Marina Jetty', NULL, 'New Year Eve Party', 'Quilox', NULL), 'another venue is another party');
SELECT pg_temp.ok(NOT pg_temp.same('Detty December Day 1', 'Eko Hotel', NULL, 'Detty December Day 2', 'Eko Hotel', NULL), 'day 1 is not day 2');
SELECT pg_temp.ok(NOT pg_temp.same('Sunset Rooftop Session', NULL, '14:00', 'Sunset Rooftop Sessions', NULL, '22:00'), 'afternoon is not night');
SELECT pg_temp.ok(pg_temp.same('Flytime Fest 2026', 'Eko Hotel', '19:00', 'Flytime Fest', 'Eko Hotel & Suites, Victoria Island', '20:00'), 'a year or a fuller address is still the same event');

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
ROLLBACK;
