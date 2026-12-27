-- MINGLA-INVARIANT: I-4931-TIMER-HANDOVER | issue #4931 | On the day a daily alert moves here it still goes once. This migration can be open while its old job starts, and only the job log knows. So the first run asks the log, never in the minute the old job may be starting.
-- MINGLA-INVARIANT: I-4931-ONE-PLACE-FOR-WORDS | issue #4931 | An alert's original words live in push_alerts, loaded from _shared/push/alerts. The team's words are checked when saved, so a detail that does not exist can never reach a phone.
-- MINGLA-INVARIANT: I-4931-ALWAYS-ON-ALERTS | issue #4931 | An alert about someone's money, dispute or ticket cannot be switched off or kept in the bell only, whoever asks the database.
-- MINGLA-INVARIANT: I-4931-NOTHING-FROM-BEFORE-THE-SWITCH | issue #4931 | What happened while an alert was off is never announced after it is switched on again.
-- MINGLA-INVARIANT: I-4931-ALERT-TIMERS-ONCE-A-DAY | issue #4931 | Each Lagos-time alert goes once a day from the minute runner, one that fails never holds up another, and the schedule shows the senders' own times and people.
-- issue #4931: Admin's Automatic and Schedule tabs (20290325014931, 20290325034931, 20290325054931).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
SET client_min_messages = notice;
BEGIN;
UPDATE cron.job SET active = false WHERE active;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.eq(got text, want text, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAILED: % (got [%], want [%])', m, got, want; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.sign_in(u uuid) RETURNS void LANGUAGE sql AS
$f$ SELECT set_config('request.jwt.claim.sub', COALESCE(u::text, ''), true); SELECT set_config('request.jwt.claims', CASE WHEN u IS NULL THEN '' ELSE json_build_object('sub', u, 'role', 'authenticated')::text END, true); $f$;
-- What a statement raises: its code, its message and its detail.
CREATE FUNCTION pg_temp.err(q text) RETURNS text LANGUAGE plpgsql AS
$f$ DECLARE d text; BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS d = PG_EXCEPTION_DETAIL; RETURN SQLSTATE || ' ' || SQLERRM || CASE WHEN d = '' THEN '' ELSE ' ' || d END; END $f$;
CREATE FUNCTION pg_temp.alert(k text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT a FROM jsonb_array_elements(public.admin_push_alerts_v1()->'alerts') a WHERE a->>'id' = k $f$;
-- Save as the page does, with the revision it is showing.
CREATE FUNCTION pg_temp.save(k text, c jsonb) RETURNS jsonb LANGUAGE sql AS $f$ SELECT public.admin_push_alert_save_v1(k, (pg_temp.alert(k)->>'revision')::integer, c) $f$;
CREATE FUNCTION pg_temp.save_err(k text, c jsonb) RETURNS text LANGUAGE sql AS $f$ SELECT pg_temp.err(format('SELECT pg_temp.save(%L, %L)', k, c)) $f$;

CREATE TEMP TABLE who (label text PRIMARY KEY, id uuid);
INSERT INTO who SELECT l, md5('4931-as-' || l)::uuid FROM unnest(ARRAY['ada','owner','manager','door','stranger']) l;
CREATE FUNCTION pg_temp.u(l text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM who WHERE label = l $f$;
SELECT md5('4931-as-brand')::uuid AS b, md5('4931-as-event')::uuid AS e, md5('4931-as-date')::uuid AS d, md5('4931-as-past')::uuid AS p \gset
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role) SELECT id, 'as-' || label || '@example.test', 'authenticated', 'authenticated' FROM who;
INSERT INTO public.profiles (id) SELECT id FROM who ON CONFLICT DO NOTHING;
INSERT INTO public.creator_accounts (id, email) SELECT id, 'as-' || label || '@example.test' FROM who ON CONFLICT DO NOTHING;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('as-ada@example.test', 'owner', 'active', now());
INSERT INTO public.brands (id, account_id, name, slug, default_timezone) VALUES (:'b', pg_temp.u('owner'), 'Harmattan Club', 'as-harmattan', 'Africa/Lagos');
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at)
SELECT :'b', pg_temp.u(l), r, now() - interval '9 days', now() - interval '9 days' FROM (VALUES ('owner','brand_owner'), ('manager','event_manager'), ('door','scanner')) t(l, r);
-- Tomorrow, 7 PM to 11 PM in Lagos.
INSERT INTO public.events (id, brand_id, title, slug, event_type, status, timezone, currency) VALUES (:'e', :'b', 'Lantern Night', 'as-lantern', 'event', 'live', 'Africa/Lagos', 'NGN');
INSERT INTO public.event_dates (id, event_id, start_at, end_at, timezone, is_master)
SELECT :'d', :'e', t + interval '43 hours', t + interval '47 hours', 'Africa/Lagos', true FROM (SELECT date_trunc('day', now() AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos' AS t) x;
INSERT INTO public.event_dates (id, event_id, start_at, end_at, timezone, is_master) VALUES (:'p', :'e', now() - interval '3 days', now() - interval '70 hours', 'Africa/Lagos', false);
SET LOCAL session_replication_role = origin;
DELETE FROM public.push_moment_testers;
UPDATE public.push_moments SET enabled = true;

-- S-1 access
SELECT pg_temp.sign_in(pg_temp.u('stranger'));
SELECT pg_temp.eq(pg_temp.err(q), '42501 not_authorized', 'S-1 a stranger: ' || q) FROM unnest(ARRAY[
  'SELECT public.admin_push_alerts_v1()', 'SELECT public.admin_push_schedule_v1()', 'SELECT public.admin_push_sent_v1()', 'SELECT public.admin_push_home_v1()',
  'SELECT public.admin_push_alert_save_v1(''business.order_paid'', 1, ''{"on": false}'')', 'SELECT public.admin_push_alert_test_v1(''business.order_paid'', ''all'')',
  'SELECT public.admin_push_alert_skip_v1(''business.event_day'', gen_random_uuid(), true)', 'SELECT public.admin_push_save_v1(NULL, NULL, ''{}'')',
  'SELECT public.admin_push_stop_v1(gen_random_uuid())']) q;
SELECT pg_temp.ok((SELECT bool_and(c.relrowsecurity) AND count(*) = 5 AND NOT bool_or(EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
    OR has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE'))
  FROM pg_class c WHERE c.oid = ANY (ARRAY['public.push_alerts','public.push_alert_skips','public.push_alert_runs','public.custom_alerts','public.custom_alert_people']::regclass[])),
  'S-1 no app user can touch any of the five tables');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
    AND (p.proname LIKE 'admin\_push\_%' OR p.proname LIKE 'push\_%') AND (has_function_privilege('anon', p.oid, 'EXECUTE')
      OR (p.proname NOT LIKE 'admin\_push\_%' AND has_function_privilege('authenticated', p.oid, 'EXECUTE'))
      OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'))), 'S-1 signed-out people can call nothing, app users only the Admin functions, and every search path is fixed');

SELECT pg_temp.sign_in(pg_temp.u('ada'));

-- S-2 the page
SELECT pg_temp.ok((SELECT count(*) = (SELECT count(*) FROM public.push_alerts) AND bool_and(a ?& ARRAY['name','group','audience','goes','opens','sound','on','released','sent_30d','phone','opened_30d'])
  AND bool_and((a->'words' = 'null') = (a->'words_fixed' <> 'null')) FROM jsonb_array_elements(public.admin_push_alerts_v1()->'alerts') a), 'S-2 every alert is on the page, with words or the reason there are none');
SELECT pg_temp.ok((SELECT bool_and(a->'groups' ? g) FROM (SELECT public.admin_push_alerts_v1() AS a) x, (SELECT DISTINCT grp AS g FROM public.push_alerts) y), 'S-2 every group has its place');
SELECT pg_temp.ok((SELECT a->'sent_30d' = 'null' AND a->'phone' = 'null' AND a->'opened_30d' = 'null' FROM pg_temp.alert('business.order_paid') a), 'S-2 nothing recorded is null, not zero');
INSERT INTO public.notifications (user_id, brand_id, type, title, body, is_read, created_at) VALUES
  (pg_temp.u('owner'), :'b', 'business.order_paid', 'a', 'b', true, now()), (pg_temp.u('owner'), :'b', 'business.order_paid', 'a', 'b', false, now()),
  (pg_temp.u('owner'), :'b', 'business.dispute_lost', 'a', 'b', false, now() - interval '40 days');
SELECT pg_temp.ok((SELECT a->>'sent_30d' = '2' AND a->>'opened_30d' = '1' AND a->'phone' = 'null' FROM pg_temp.alert('business.order_paid') a), 'S-2 the bell counts, and phones stay unknown until one is recorded');
SELECT pg_temp.ok((SELECT a->>'sent_30d' = '0' AND a->>'opened_30d' = '0' FROM pg_temp.alert('business.dispute_lost') a), 'S-2 an old one is a real zero');

-- S-3 words
SELECT pg_temp.save('ticket_from_friend', '{"words": {"all": {"title": " {name} got you in ", "body": "It is for {event}."}}}') AS s \gset
SELECT pg_temp.ok((SELECT w->>'title' = '{name} got you in' AND (w->>'edited')::boolean AND w->'original'->>'title' <> w->>'title' FROM jsonb_array_elements(:'s'::jsonb->'words') w WHERE w->>'variant' = 'all')
  AND :'s'::jsonb->>'revision' = '2', 'S-3 the team''s words are kept beside the original');
SELECT pg_temp.eq(public.push_alert_rule_v1('ticket_from_friend', 'all')->>'title', '{name} got you in', 'S-3 the save step gets them');
SELECT pg_temp.ok((public.push_alert_rule_v1('ticket_from_friend', NULL)->>'needs_words')::boolean, 'S-3 and refuses a sender that does not say what its words are made from');
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_push_alert_save_v1(''ticket_from_friend'', 1, ''{"sound": "quiet"}'')'), 'PT409 stale_revision', 'S-3 someone who saves over a newer change is told');
SELECT pg_temp.ok((SELECT e LIKE '22023 unknown_detail %' AND substr(e, 22)::jsonb = '{"variant": "all", "field": "body", "detail": "evnt", "closest": "event"}'
  FROM pg_temp.save_err('ticket_from_friend', '{"words": {"all": {"title": "Hi", "body": "It is for {evnt}."}}}') e), 'S-3 a misspelt detail is refused, naming the one it is closest to');
SELECT pg_temp.ok(pg_temp.save_err('ticket_from_friend', '{"words": {"all": {"title": "Hi {", "body": "x"}}}') LIKE '22023 unknown_detail %', 'S-3 a stray bracket is refused');
SELECT pg_temp.eq(pg_temp.save_err('ticket_from_friend', c::jsonb), want, 'S-3 ' || want) FROM (VALUES
  ('{"words": {"all": {"title": " ", "body": "x"}}}', '22023 title_required all'), ('{"words": {"all": {"title": "x", "body": ""}}}', '22023 message_required all'),
  ('{"words": {"nope": {"title": "x", "body": "y"}}}', '22023 unknown_variant nope'), ('{"sounds": "quiet"}', '22023 invalid_changes'), ('{"on": "yes"}', '22023 invalid_changes'),
  ('{"sound": "loud"}', '22023 invalid_sound'), ('{"send_time": "09:00"}', '22023 invalid_time')) v(c, want);
SELECT pg_temp.eq(pg_temp.save_err('ticket_from_friend', jsonb_build_object('words', jsonb_build_object('all', jsonb_build_object('title', repeat('x', 66), 'body', 'y')))), '22023 title_too_long all', 'S-3 a long title');
SELECT pg_temp.eq(pg_temp.save_err('ticket_from_friend', jsonb_build_object('words', jsonb_build_object('all', jsonb_build_object('title', 'x', 'body', repeat('y', 301))))), '22023 message_too_long all', 'S-3 a long message');
SELECT pg_temp.ok(pg_temp.save_err((SELECT id FROM public.push_alerts WHERE originals IS NULL LIMIT 1), '{"words": {"all": {"title": "x", "body": "y"}}}') LIKE '22023 words_fixed %', 'S-3 fixed words cannot be changed, and it says why');
SELECT pg_temp.save('ticket_from_friend', '{"words": {"all": null}}') AS s \gset
SELECT pg_temp.ok(NOT (public.push_alert_rule_v1('ticket_from_friend', 'all') ? 'title') AND :'s'::jsonb->>'revision' = '3', 'S-3 Original words brings them back');
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(actor_user_id = pg_temp.u('ada') AND metadata->'changed' ? 'edits') FROM public.community_audit_log WHERE action = 'update_alert' AND metadata->>'alert' = 'ticket_from_friend'), 'S-3 each save is in the log with before and after');

-- S-4 off, always on, bell only
SELECT pg_temp.save('ticket_from_friend', '{"on": false, "sound": "list"}') \g /dev/null
SELECT pg_temp.ok((SELECT r->'on' = 'false' AND r->>'sound' = 'list' FROM public.push_alert_rule_v1('ticket_from_friend', 'all') r), 'S-4 off and list only reach the save step');
UPDATE public.push_alerts SET switched_on_at = NULL WHERE id = 'ticket_from_friend';
SELECT pg_temp.save('ticket_from_friend', '{"on": true}') \g /dev/null
SELECT pg_temp.ok(NOT public.push_alert_on_v1('ticket_from_friend', now() - interval '1 minute') AND public.push_alert_on_v1('ticket_from_friend', now() + interval '1 minute')
  AND public.push_alert_on_v1('ticket_from_friend'), 'S-4 what happened before the switch stays quiet');
SELECT pg_temp.eq(pg_temp.save_err(id, c::jsonb), '22023 always_on', 'S-4 ' || id || ' ' || c) FROM (SELECT id FROM public.push_alerts WHERE always_on ORDER BY id LIMIT 3) a, unnest(ARRAY['{"on": false}', '{"sound": "list"}']) c;
SELECT pg_temp.ok(pg_temp.err(format('UPDATE public.push_alerts SET is_on = false WHERE id = %L', id)) LIKE '23514 %' AND pg_temp.err(format('UPDATE public.push_alerts SET sound = ''list'' WHERE id = %L', id)) LIKE '23514 %', 'S-4 the table itself refuses: ' || id)
  FROM public.push_alerts WHERE always_on;
SELECT pg_temp.eq(pg_temp.save_err(id, '{"sound": "sound"}'), '22023 invalid_sound', 'S-4 ' || id || ' is never pushed, so it has no sound') FROM public.push_alerts WHERE original_sound = 'list';
UPDATE public.push_moments SET enabled = false WHERE moment = 'event_day';
SELECT pg_temp.eq(pg_temp.save_err('business.event_day', '{"on": false}'), '22023 not_released', 'S-4 an alert that is not released has no switch');
SELECT pg_temp.ok(NOT (pg_temp.alert('business.event_day')->>'released')::boolean, 'S-4 and says so');
UPDATE public.push_moments SET enabled = true WHERE moment = 'event_day';

-- S-5 loading the shipped list again keeps what the team changed, and stops if a change no longer fits
SELECT pg_temp.save('ticket_from_friend', '{"words": {"all": {"title": "For you", "body": "{event}"}}}') \g /dev/null
CREATE FUNCTION pg_temp.shipped(k text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT to_jsonb(a) FROM public.push_alerts a WHERE id = k $f$;
SELECT private.push_alerts_load_v1(jsonb_build_array(pg_temp.shipped('ticket_from_friend') || '{"name": "Renamed"}')) \g /dev/null
SELECT pg_temp.ok((SELECT a->>'name' = 'Renamed' AND a->>'sound' = 'list' AND a->'words'->0->>'title' = 'For you' FROM pg_temp.alert('ticket_from_friend') a), 'S-5 the team''s side stays');
SELECT pg_temp.eq(pg_temp.err(format('SELECT private.push_alerts_load_v1(%L)', jsonb_build_array(jsonb_set(pg_temp.shipped('ticket_from_friend'), '{originals,0,details}', '[]')))),
  'P0001 push_alerts_edit_no_longer_fits:ticket_from_friend.all', 'S-5 an edit whose detail is gone stops the migration');
SELECT pg_temp.eq(pg_temp.err(format('SELECT private.push_alerts_load_v1(%L)', jsonb_build_array(pg_temp.shipped('ticket_from_friend') || '{"id": "twice"}'))),
  'P0001 push_alerts_kind_twice:ticket_from_friend', 'S-5 one kind belongs to one alert');

-- S-6 Test to me
SELECT pg_temp.eq(public.admin_push_alert_test_v1('ticket_from_friend', 'all')::text, '{"queued": 1}', 'S-6 a test is queued');
SELECT pg_temp.eq((SELECT category_key || ' | ' || user_id || ' | ' || (payload->>'title') || ' | ' || (payload->>'body') || ' | ' || (payload->>'test') FROM public.notification_outbox WHERE idempotency_key LIKE 'test:alert:%'),
  'mingla_updates | ' || pg_temp.u('ada') || ' | Test: For you | Rooftop Sundown | true', 'S-6 to me only, in the words it has now, with the sample details, and not as the alert itself');
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_push_alert_test_v1(''ticket_from_friend'', ''all'', ''Try {name}'', ''Unsaved'')'), 'P0001 test_rate_limited', 'S-6 once a minute');
DELETE FROM public.notification_outbox;
SELECT public.admin_push_alert_test_v1('business.order_paid', (pg_temp.alert('business.order_paid')->'words'->0->>'variant'), 'Try this', 'Unsaved') \g /dev/null
SELECT pg_temp.eq((SELECT category_key || (payload->>'title') || (payload->>'deep_link') FROM public.notification_outbox), 'business.mingla_updateTest: Try thismingla-business://(tabs)/home', 'S-6 words that are not saved yet, in the Host app');
SELECT pg_temp.eq(pg_temp.alert('business.order_paid')->>'sent_30d', '2', 'S-6 a test is in nobody''s numbers');

-- S-7 times
CREATE FUNCTION pg_temp.at(k text, t timestamptz, z text) RETURNS text LANGUAGE sql AS $f$ SELECT to_char(public.push_event_time_v1(k, t, z) AT TIME ZONE z, 'DD HH24:MI') $f$;
SELECT pg_temp.eq(pg_temp.at('business.event_day', '2031-06-07 18:00+00', 'Africa/Lagos'), '07 09:00', 'S-7 the morning of an evening event');
SELECT pg_temp.eq(pg_temp.at('business.event_day', '2031-06-07 09:00+00', 'Africa/Lagos'), '07 08:00', 'S-7 two hours before an early one');
SELECT pg_temp.eq(pg_temp.at('business.event_day', '2031-06-07 18:00+00', 'America/New_York'), '07 09:00', 'S-7 in the event''s own time zone');
SELECT pg_temp.eq(pg_temp.at('business.morning_after', '2031-06-07 22:00+00', 'Africa/Lagos') || ', ' || pg_temp.at('business.morning_after', '2031-06-08 02:00+00', 'Africa/Lagos'), '08 09:00, 08 09:00', 'S-7 the next morning, also when it ends in the small hours');
SELECT pg_temp.save('business.event_day', '{"send_time": "before_doors"}') AS s \gset
SELECT pg_temp.eq((:'s'::jsonb->'time'->>'label') || ' ' || pg_temp.at('business.event_day', '2031-06-07 18:00+00', 'Africa/Lagos'), '2 hours before doors 07 17:00', 'S-7 a new time is the one the sender uses');
SELECT pg_temp.save('business.event_day', '{"send_time": "09:00"}') \g /dev/null

-- S-8 the schedule, and leaving one event out
CREATE FUNCTION pg_temp.planned(k text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT a FROM jsonb_array_elements(public.admin_push_schedule_v1()->'alerts') a WHERE a->>'alert_id' = k LIMIT 1 $f$;
SELECT pg_temp.ok((SELECT a->>'people' = '2' AND a->'events'->0->>'title' = 'Lantern Night' AND a->'events'->0->>'brand_name' = 'Harmattan Club'
    AND (a->>'at')::timestamptz = public.push_event_time_v1('business.event_day', (SELECT start_at FROM public.event_dates WHERE id = :'d'), 'Africa/Lagos') FROM pg_temp.planned('business.event_day') a), 'S-8 the event, when and how many people');
SELECT pg_temp.eq(pg_temp.planned('business.door_duty')->>'people', '1', 'S-8 the door alert counts the door team');
SELECT pg_temp.eq(public.admin_push_alert_skip_v1('business.event_day', :'d', true)::text, '{"skipped": true}', 'S-8 skip');
SELECT pg_temp.ok((SELECT a->>'people' = '0' AND (a->'events'->0->>'skipped')::boolean FROM pg_temp.planned('business.event_day') a), 'S-8 it stays in the list, marked, and reaches nobody');
SELECT pg_temp.ok(public.push_event_due_v1('business.event_day', :'d', start_at, 'Africa/Lagos') IS NULL AND public.push_event_due_v1('business.door_duty', :'d', start_at, 'Africa/Lagos') IS NOT NULL, 'S-8 only that alert is skipped, for the sender too') FROM public.event_dates WHERE id = :'d';
SELECT set_config('t.at', (public.push_event_time_v1('business.event_day', start_at, 'Africa/Lagos') + interval '1 minute')::text, true) FROM public.event_dates WHERE id = :'d' \g /dev/null
DELETE FROM public.notification_outbox;
SELECT public.host_moments_tick_v1(current_setting('t.at')::timestamptz) \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(DISTINCT category_key, ',') FROM public.notification_outbox), 'business.door_duty', 'S-8 the sender leaves the skipped one out');
SELECT public.admin_push_alert_skip_v1('business.event_day', :'d', false) \g /dev/null
SELECT public.host_moments_tick_v1(current_setting('t.at')::timestamptz) \g /dev/null
SELECT pg_temp.eq((SELECT count(*)::text FROM public.notification_outbox WHERE category_key = 'business.event_day'), '2', 'S-8 put back, it goes to the people the schedule counted');
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_push_alert_skip_v1(''business.event_day'', %L, true)', :'p')), '22023 too_late', 'S-8 its time has passed');
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_push_alert_skip_v1(''business.order_paid'', gen_random_uuid(), true)'), '22023 not_timed', 'S-8 an alert with no set time');
SELECT pg_temp.eq((SELECT string_agg(action, ',' ORDER BY action) FROM public.community_audit_log WHERE entity_id = :'d'), 'put_back_alert,skip_alert', 'S-8 both are in the log');
SELECT pg_temp.save('business.event_day', '{"on": false}') \g /dev/null
SELECT pg_temp.ok(pg_temp.planned('business.event_day') IS NULL, 'S-8 an alert that is off is not planned');

-- S-9 the three that go once a day
DO $vault$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'supabase_url') THEN PERFORM vault.create_secret('http://127.0.0.1:9', 'supabase_url'); END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'service_role_key') THEN PERFORM vault.create_secret('test', 'service_role_key'); END IF;
END $vault$;
DELETE FROM public.push_alert_runs;
UPDATE public.push_alerts SET old_job = NULL;
CREATE FUNCTION pg_temp.tick(t text) RETURNS text LANGUAGE sql AS $f$ SELECT public.push_timers_tick_v1((t::timestamp) AT TIME ZONE 'Africa/Lagos')::text $f$;
SELECT pg_temp.eq(pg_temp.tick('2031-06-07 10:59'), '{"ran": [], "failed": []}', 'S-9 nothing before its time');
SELECT pg_temp.eq(pg_temp.tick('2031-06-07 11:00'), '{"ran": ["re_engagement"], "failed": []}', 'S-9 the first at 11:00 in Lagos');
SELECT pg_temp.eq(pg_temp.tick('2031-06-07 11:15'), '{"ran": ["stripe.kyc_stall_reminder"], "failed": []}', 'S-9 the next, and not the first again');
SELECT pg_temp.eq(pg_temp.tick('2031-06-07 11:16'), '{"ran": [], "failed": []}', 'S-9 once a day');
SELECT pg_temp.eq((SELECT string_agg(substring(url FROM '[^/]+$'), ',' ORDER BY id) FROM (SELECT * FROM net.http_request_queue ORDER BY id DESC LIMIT 2) q), 'notify-lifecycle,stripe-kyc-stall-reminder', 'S-9 the same two calls their own jobs made');
SELECT pg_temp.save('business.site_plan_reminder', '{"send_time": "10:00"}') \g /dev/null
CREATE FUNCTION pg_temp.broken() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.alert_id = 'business.site_plan_reminder' THEN RAISE EXCEPTION 'broken'; END IF; RETURN NEW; END $f$;
CREATE TRIGGER broken BEFORE INSERT ON public.push_alert_runs FOR EACH ROW EXECUTE FUNCTION pg_temp.broken();
SELECT pg_temp.ok((SELECT t->'failed' = '["business.site_plan_reminder"]' AND jsonb_array_length(t->'ran') = 2 FROM (SELECT pg_temp.tick('2031-06-08 12:00')::jsonb AS t) x), 'S-9 one that fails never holds up the others');
DROP TRIGGER broken ON public.push_alert_runs;
SELECT pg_temp.eq(pg_temp.tick('2031-06-08 12:01'), '{"ran": ["business.site_plan_reminder"], "failed": []}', 'S-9 and it is tried again the next minute');
SELECT pg_temp.save('business.site_plan_reminder', '{"on": false}') \g /dev/null
SELECT pg_temp.tick('2031-06-09 10:01') \g /dev/null
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.push_alert_runs WHERE alert_id = 'business.site_plan_reminder' AND day = '2031-06-09'), 'S-9 switched off, the day still counts as gone');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('notify-lifecycle-daily', 'issue_3200_stripe_kyc_stall_reminder', 'brand-site-plan-reminders'))
  AND strpos(pg_get_functiondef('public.issue_4383_fire_due_communications()'::regprocedure), 'public.push_timers_tick_v1(now())') > 0, 'S-9 the minute runner has them, and their own jobs are gone');

-- S-10 the day they move here: the old job started while the migration was still open
INSERT INTO public.push_alert_runs (alert_id, day) SELECT 'business.site_plan_reminder', d::date FROM generate_series(date '2031-06-10', '2031-06-12', '1 day') d;
UPDATE public.push_alerts SET old_job = 493101 WHERE id = 're_engagement';
UPDATE public.push_alerts SET old_job = 493102 WHERE id = 'stripe.kyc_stall_reminder';
INSERT INTO cron.job_run_details (jobid, runid, username, status, start_time) VALUES
  (493101, 4931010, 'postgres', 'succeeded', '2031-06-10 11:00:01+01'), (493102, 4931020, 'postgres', 'succeeded', '2031-06-09 11:15:01+01');
SELECT pg_temp.eq(pg_temp.tick('2031-06-10 11:00'), '{"ran": [], "failed": []}', 'S-10 not in the minute the old job may be starting');
SELECT pg_temp.eq(pg_temp.tick('2031-06-10 11:01'), '{"ran": [], "failed": []}', 'S-10 the old job went at 11:00, so it does not go again');
SELECT pg_temp.eq(pg_temp.tick('2031-06-10 11:16'), '{"ran": ["stripe.kyc_stall_reminder"], "failed": []}', 'S-10 the one whose old job last went yesterday goes');
SELECT pg_temp.eq((SELECT count(*)::text FROM public.push_alerts WHERE old_job IS NOT NULL), '0', 'S-10 the log is asked once');
SELECT pg_temp.eq(pg_temp.tick('2031-06-11 11:00'), '{"ran": ["re_engagement"], "failed": []}', 'S-10 the next day it goes at its time');
UPDATE public.push_alerts SET old_job = 493103 WHERE id = 're_engagement';
INSERT INTO cron.job_run_details (jobid, runid, username, status, start_time) VALUES (493103, 4931030, 'postgres', 'failed', '2031-06-12 11:00:01+01');
SELECT pg_temp.eq(pg_temp.tick('2031-06-12 11:01'), '{"ran": ["re_engagement"], "failed": []}', 'S-10 an old run that failed does not count');
ROLLBACK;
