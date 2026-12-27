-- MINGLA-INVARIANT: I-4931-ONE-CUSTOM-ALERT-A-DAY | issue #4931 | Nobody gets two custom alerts within 24 hours. The runner takes a lock on the person and reads this index before it sends; the older start goes first and the other waits and is checked again.
-- MINGLA-INVARIANT: I-4931-CUSTOM-SENT-ONCE | issue #4931 | One line in custom_alert_people makes at most one message: its id is the outbox key, and it leaves the wait in the same transaction.
-- MINGLA-INVARIANT: I-4931-CUSTOM-NEVER-THE-PAST | issue #4931 | Only what started after the alert was switched on counts, however far back the runner looks.
-- MINGLA-INVARIANT: I-4931-CUSTOM-ONE-FAILURE-STAYS-SMALL | issue #4931 | Each alert is found and each person is sent in a block of their own. An alert that fails three runs in a row pauses and says why; the rest carry on.
-- MINGLA-INVARIANT: I-4931-CUSTOM-ONCE-EVER | issue #4931 | A line that remembers "once per person, ever" stays as long as its alert does.
-- MINGLA-INVARIANT: I-4931-CUSTOM-ONE-RULE | issue #4931 | The runner asks this for one person, the count for everyone. Neither has a rule of its own.
-- MINGLA-INVARIANT: I-4931-CUSTOM-COUNT-ANSWERS | issue #4931 | pgrst_pre_request gives this call 2.5 seconds, less than the 3 of every other Admin call. When they are up it answers with what it has and null for the rest, not with an error.
-- MINGLA-INVARIANT: I-4931-CUSTOM-NOBODY-WAITS | issue #4931 | The tick runs after the pushes are committed, in a statement limited to 10 seconds. It starts nothing new after 8, so what the limit stops had 2 seconds at the least and counts as a failure of that alert. One that failed goes last.
-- issue #4931: the alerts the team builds: save, find, wait, check again, one a day, send, pause (20290325094931).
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
CREATE FUNCTION pg_temp.err(q text) RETURNS text LANGUAGE plpgsql AS
$f$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE || ' ' || SQLERRM; END $f$;
CREATE FUNCTION pg_temp.id(w text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT md5('4931-ca-' || w)::uuid $f$;
CREATE TEMP TABLE words (w text PRIMARY KEY);
INSERT INTO words SELECT unnest(ARRAY['ada','ann','ben','cat','dan','eve','fay','noname','solo']);
INSERT INTO words SELECT 'p' || n FROM generate_series(1, 30) n;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role) SELECT pg_temp.id(w), 'ca-' || w || '@people.local', 'authenticated', 'authenticated' FROM words;
INSERT INTO public.profiles (id, first_name, timezone, created_at) SELECT pg_temp.id(w), CASE WHEN w <> 'noname' THEN initcap(w) END, 'Africa/Lagos', now() - interval '90 days' FROM words
  ON CONFLICT (id) DO UPDATE SET first_name = EXCLUDED.first_name, timezone = EXCLUDED.timezone, created_at = EXCLUDED.created_at;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('ca-ada@people.local', 'owner', 'active', now());
-- Making Ann an admin (CA-11) puts her on every brand there is, another suite's too, so she says which is hers.
INSERT INTO public.creator_accounts (id, email, display_name, default_brand_id) VALUES (pg_temp.id('ann'), 'ca-ann@people.local', 'Ann Adeyemi', pg_temp.id('lantern')), (pg_temp.id('ada'), 'ca-ada@people.local', 'Ada', NULL)
  ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, default_brand_id = EXCLUDED.default_brand_id;
INSERT INTO public.brands (id, account_id, name, slug, default_timezone, created_at) VALUES (pg_temp.id('lantern'), pg_temp.id('ann'), 'Lantern Room', 'CA-Lantern', 'Africa/Lagos', now() - interval '90 days');
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at) VALUES (pg_temp.id('lantern'), pg_temp.id('ann'), 'brand_owner', now(), now());
CREATE FUNCTION pg_temp.event(e text, starts interval, published interval DEFAULT '40 days') RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.events (id, brand_id, title, slug, status, visibility, timezone, published_at) VALUES (pg_temp.id(e), pg_temp.id('lantern'), e, 'ca-' || e, 'live', 'public', 'Africa/Lagos', now() - published);
  INSERT INTO public.event_dates (id, event_id, start_at, end_at, timezone, is_master) VALUES (pg_temp.id(e || '-day'), pg_temp.id(e), now() + starts, now() + starts + interval '3 hours', 'Africa/Lagos', true) $f$;
SELECT pg_temp.event('Supper', '20 days'), pg_temp.event('Brunch', '26 hours') \g /dev/null
SET LOCAL session_replication_role = origin;
DELETE FROM public.notification_outbox;
SELECT pg_temp.sign_in(pg_temp.id('ada'));

-- Someone joins, `ago`.
CREATE FUNCTION pg_temp.joins(who text, ago interval DEFAULT '0') RETURNS void LANGUAGE sql AS $f$ UPDATE public.profiles SET created_at = now() - ago WHERE id = pg_temp.id(who) $f$;
CREATE FUNCTION pg_temp.follows(who text, ago interval DEFAULT '0') RETURNS void LANGUAGE sql AS $f$ INSERT INTO public.brand_follows (id, user_id, brand_id, created_at) VALUES (pg_temp.id('follow-' || who), pg_temp.id(who), pg_temp.id('lantern'), now() - ago) $f$;
CREATE FUNCTION pg_temp.saves(who text, what text, ago interval DEFAULT '0') RETURNS void LANGUAGE sql AS $f$ INSERT INTO public.saved_card (id, profile_id, experience_id, card_data, created_at) VALUES (pg_temp.id(who || '+' || what), pg_temp.id(who), COALESCE((SELECT id::text FROM public.events WHERE id = pg_temp.id(what)), what), '{}', now() - ago) $f$;
-- A new alert, on since a day ago unless told otherwise.
CREATE FUNCTION pg_temp.alert(p jsonb, since interval DEFAULT '1 day') RETURNS uuid LANGUAGE plpgsql AS $f$ DECLARE a uuid; BEGIN
  a := (public.admin_custom_alert_save_v1(NULL, NULL, '{"name": "Welcome", "app": "explorer", "starts": "joined", "wait": "now", "title": "Hi {name}", "body": "Find your first plan.", "opens": "explore", "state": "on"}'::jsonb || p)->>'id')::uuid;
  UPDATE public.custom_alerts SET switched_on_at = now() - since WHERE id = a; RETURN a; END $f$;
CREATE FUNCTION pg_temp.edit(a uuid, p jsonb) RETURNS jsonb LANGUAGE sql AS $f$ SELECT public.admin_custom_alert_save_v1(a, (SELECT revision FROM public.custom_alerts WHERE id = a), p) $f$;
CREATE FUNCTION pg_temp.tick(later interval DEFAULT '0') RETURNS jsonb LANGUAGE sql AS $f$ SELECT private.custom_alerts_tick_v1(now() + later) $f$;
-- The drain has sent what was queued.
CREATE FUNCTION pg_temp.gone() RETURNS void LANGUAGE sql AS $f$ UPDATE public.notification_outbox SET status = 'done', processed_at = now() $f$;
-- What became of everyone in one alert.
CREATE FUNCTION pg_temp.people(a uuid) RETURNS text LANGUAGE sql AS $f$ SELECT COALESCE(string_agg((SELECT w FROM words WHERE pg_temp.id(w) = p.user_id) || ' ' || p.state || COALESCE(' ' || p.reason, ''), ', ' ORDER BY p.started_at, p.id), 'nobody') FROM public.custom_alert_people p WHERE p.alert_id = a $f$;
CREATE FUNCTION pg_temp.clear() RETURNS void LANGUAGE sql AS $f$ DELETE FROM public.custom_alerts; DELETE FROM public.notification_outbox; DELETE FROM public.brand_follows; DELETE FROM public.saved_card; UPDATE public.profiles SET created_at = now() - interval '90 days' $f$;

-- CA-1 saving
SELECT public.admin_custom_alert_save_v1(NULL, NULL, '{"name": " Welcome ", "app": "explorer", "starts": "saved", "wait": "2d", "conditions": ["next_7_days", "no_ticket_for_it"], "title": "Still thinking about {event}?", "body": "Hi {name}, it is soon.", "button": "See it", "opens": "event", "how_often": "each", "sound": "sound", "state": "draft"}') AS a \gset
SELECT pg_temp.eq((SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(:'a'::jsonb) k), 'app,body,button,conditions,dropped,how_often,id,name,opened_30d,opens,paused_reason,phone,revision,sent_30d,sound,starts,state,title,updated_at,updated_by_name,wait,waiting', 'CA-1 the shape Admin is built to');
SELECT pg_temp.ok((SELECT a->>'name' = 'Welcome' AND a->>'state' = 'draft' AND a->>'revision' = '1' AND a->'sent_30d' = 'null' AND a->'opened_30d' = 'null' AND a->'phone' = 'null' AND a->>'waiting' = '0' AND a->'conditions' = '["next_7_days", "no_ticket_for_it"]' AND a->>'updated_by_name' = public.issue_4383_person_label(pg_temp.id('ada')) FROM (SELECT :'a'::jsonb AS a) x), 'CA-1 a draft: nothing recorded is null, and nobody in the wait is a real 0');
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_custom_alert_save_v1(NULL, NULL, %L)', (:'a'::jsonb - ARRAY['id','dropped','revision','updated_at','updated_by_name','waiting','sent_30d','opened_30d','phone','paused_reason']) || c)), COALESCE('22023 ' || want, 'ok'), 'CA-1 ' || COALESCE(want, 'fine: ' || c::text)) FROM (VALUES
  ('{"name": " "}'::jsonb, 'name_required'), (jsonb_build_object('name', repeat('x', 81)), 'name_too_long'), ('{"title": ""}', 'title_required'), (jsonb_build_object('title', repeat('x', 66)), 'title_too_long'),
  ('{"body": " "}', 'message_required'), (jsonb_build_object('body', repeat('x', 179)), 'message_too_long'), (jsonb_build_object('button', repeat('x', 25)), 'invalid_button'), ('{"button": null}', NULL),
  ('{"starts": "refunded"}', 'invalid_starts'), ('{"app": "host"}', 'invalid_starts'), ('{"app": null}', 'invalid_starts'), ('{"wait": "before_1d"}', 'invalid_wait'), ('{"wait": "tomorrow"}', 'invalid_wait'),
  ('{"conditions": ["first_ticket"]}', 'invalid_conditions'), ('{"conditions": [null]}', 'invalid_conditions'), ('{"conditions": []}', NULL), ('{"opens": "host"}', 'invalid_opens'), ('{"opens": "brand"}', 'invalid_opens'), ('{"opens": "likes"}', NULL), ('{"opens": "moon"}', 'invalid_opens'),
  ('{"sound": "loud"}', 'invalid_sound'), ('{"how_often": "daily"}', 'invalid_changes'), ('{"state": "needs_fixing"}', 'invalid_changes'), ('{"state": null}', 'invalid_changes'), ('{"colour": "red"}', 'invalid_changes'), ('{"conditions": "all"}', 'invalid_changes')) v(c, want);
DO $x$ DECLARE d text; BEGIN
  PERFORM public.admin_custom_alert_save_v1(NULL, NULL, '{"name": "n", "app": "explorer", "starts": "joined", "wait": "now", "title": "Hi", "body": "In {ctiy}", "opens": "explore"}');
  EXCEPTION WHEN invalid_parameter_value THEN GET STACKED DIAGNOSTICS d = PG_EXCEPTION_DETAIL;
  IF SQLERRM <> 'unknown_detail' OR d::jsonb <> '{"variant": null, "field": "body", "detail": "ctiy", "closest": "city"}' THEN RAISE EXCEPTION 'FAILED: CA-1 unknown detail %', d; END IF; RAISE NOTICE 'ok CA-1 an unknown detail names the closest one';
END $x$;
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_custom_alert_save_v1(NULL, NULL, ''{"name": "n", "app": "explorer", "starts": "joined", "wait": "now", "title": "Hi {event}", "body": "b", "opens": "explore"}'')'), '22023 unknown_detail', 'CA-1 a detail this start does not have');
SELECT (:'a'::jsonb->>'id') AS id \gset
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_custom_alert_save_v1(%L, 7, ''{"title": "x"}'')', :'id')), 'PT409 stale_revision', 'CA-1 someone else saved first');
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_custom_alert_save_v1(gen_random_uuid(), 1, ''{}'')'), 'P0002 alert_not_found', 'CA-1 no such alert');
SELECT pg_temp.ok((SELECT a->>'state' = 'on' AND a->>'title' = 'Still thinking about {event}?' AND a->>'revision' = '2' AND a->>'sent_30d' = '0' AND a->>'opened_30d' = '0' FROM (SELECT public.admin_custom_alert_save_v1(:'id', 1, '{"state": "on"}') AS a) x), 'CA-1 the switch on the row changes only the switch');
SELECT pg_temp.eq((SELECT string_agg(action || ' ' || (metadata->>'state') || ' ' || COALESCE(metadata->'changed'->'state'->>'before', '-'), ', ' ORDER BY action) FROM public.community_audit_log WHERE entity_id = :'id'), 'create_custom_alert draft -, update_custom_alert on draft', 'CA-1 the log');
SELECT pg_temp.ok((SELECT abs(extract(epoch FROM switched_on_at - clock_timestamp())) < 5 AND looked_until IS NULL FROM public.custom_alerts WHERE id = :'id'), 'CA-1 it starts from the moment it is turned on');
SELECT pg_temp.clear();

-- CA-2 never the past, and late saves
SELECT pg_temp.alert('{}', '1 hour') AS a \gset
SELECT pg_temp.joins('ben', '61 minutes'), pg_temp.joins('cat', '59 minutes') \g /dev/null
SELECT pg_temp.eq(pg_temp.tick()->>'sent', '1', 'CA-2 one of two');
SELECT pg_temp.eq(pg_temp.people(:'a'), 'cat sent', 'CA-2 a minute before it was turned on is the past, a minute after is not');
SELECT pg_temp.joins('dan', '9 minutes'), pg_temp.joins('eve', '11 minutes') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a'), 'cat sent, dan sent', 'CA-2 a sign-up saved nine minutes late is caught by the overlap; the same person is never found twice');
SELECT pg_temp.gone();
SELECT pg_temp.edit(:'a', '{"state": "paused"}'), pg_temp.joins('fay', '30 seconds') \g /dev/null
SELECT pg_temp.edit(:'a', '{"state": "on"}') \g /dev/null
SELECT pg_temp.tick('1 minute') \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a'), 'cat sent, dan sent', 'CA-2 what happened while it was paused is not announced afterwards');
SELECT pg_temp.clear();

-- CA-3 the message: words, link, button, sound, and what it is about
SELECT pg_temp.alert('{"starts": "saved", "title": "Still up for {event}?", "body": "Hi {name}, places are going.", "button": "See it", "opens": "event", "sound": "list"}') AS a \gset
SELECT pg_temp.saves('ben', 'Supper'), pg_temp.saves('ben', 'place-1'), pg_temp.saves('noname', 'Supper') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(category_key || '|' || (payload->>'title') || '|' || (payload->>'body') || '|' || (payload->>'button') || '|' || (payload->>'sound') || '|' || replace(payload->>'deep_link', pg_temp.id('Supper')::text, '<id>'), ' / ' ORDER BY payload->>'body') FROM public.notification_outbox),
  'custom_alert|Still up for Supper?|Hi Ben, places are going.|See it|list|mingla://event/<id> / custom_alert|Still up for Supper?|Hi, places are going.|See it|list|mingla://event/<id>', 'CA-3 filled in, for someone who gave no name too; opening the event leaves saved places out');
SELECT pg_temp.ok((SELECT bool_and((payload->>'valid_until')::timestamptz = (SELECT start_at FROM public.event_dates WHERE id = pg_temp.id('Supper-day'))) FROM public.notification_outbox), 'CA-3 about an event: true until it begins');
SELECT pg_temp.ok((SELECT bool_and(o.payload->>'eventId' = pg_temp.id('Supper')::text AND o.payload->>'brandId' = pg_temp.id('lantern')::text AND o.payload->>'alert_id' = :'a' AND o.idempotency_key = 'custom_alert:' || p.id AND o.payload->>'person_id' = p.id::text)
  FROM public.notification_outbox o JOIN public.custom_alert_people p ON p.user_id = o.user_id), 'CA-3 it knows its event and its line');
SELECT pg_temp.clear();
SELECT pg_temp.alert('{"app": "host", "starts": "brand_followed", "title": "{host}, {brand} has {followers}", "body": "Say hello.", "opens": "payments"}') \g /dev/null
SELECT pg_temp.follows('ben', '2 minutes') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
SELECT pg_temp.eq((SELECT category_key || '|' || (payload->>'title') || '|' || replace(payload->>'deep_link', brand_id::text, 'b') || '|' || (brand_id = pg_temp.id('lantern')) FROM public.notification_outbox), 'business.custom_alert|Ann, Lantern Room has 1|mingla-business://brand/b/payments|true', 'CA-3 to a host: first name, their brand, and that brand''s own page');
SELECT pg_temp.clear();
SELECT pg_temp.eq(private.custom_alert_link_v1(a, o, pg_temp.id('lantern'), pg_temp.id('Supper')), replace(replace(l, 'B', pg_temp.id('lantern')::text), 'E', pg_temp.id('Supper')::text), 'CA-3 ' || a || ' opens ' || o) FROM (VALUES
  ('host', 'home', 'mingla-business://(tabs)/home'), ('host', 'event', 'mingla-business://event/E'), ('host', 'brand', 'mingla-business://brand/B'), ('explorer', 'event', 'mingla://event/E'), ('explorer', 'host', 'mingla://b/ca-lantern'), ('explorer', 'explore', 'mingla://home')) v(a, o, l);
SELECT pg_temp.eq(private.custom_alert_link_v1('explorer', 'explore', NULL, NULL), 'mingla://home', 'CA-3 a start about nobody''s brand still opens a page');
-- Ten rows are held to the pace, custom alerts before a push that is going out.
SELECT pg_temp.alert('{}') \g /dev/null
SELECT pg_temp.joins('p' || n, make_interval(mins => 60 - n)) FROM generate_series(1, 20) n \g /dev/null
INSERT INTO public.notification_outbox (category_key, user_id, payload, idempotency_key, status, next_attempt_at) SELECT 'mingla_updates', pg_temp.id('p' || n), '{}', 'push:' || n, 'retry_wait', now() FROM generate_series(1, 6) n;
SELECT pg_temp.eq(pg_temp.tick()->>'sent', '12', 'CA-3 no more than the pace has room for');
SELECT pg_temp.eq((SELECT string_agg(k || '=' || n, ',' ORDER BY k) FROM (SELECT category_key || '@' || extract(epoch FROM next_attempt_at - now())::integer / 60 AS k, count(*) AS n FROM public.notification_outbox GROUP BY 1) x), 'custom_alert@0=12,mingla_updates@1=6', 'CA-3 custom alerts first, then the push');
SELECT pg_temp.eq(pg_temp.tick('1 minute')->>'sent', '0', 'CA-3 no room until those have gone');
UPDATE public.notification_outbox SET status = 'done' WHERE category_key = 'custom_alert';
SELECT pg_temp.eq(pg_temp.tick('2 minutes')->>'sent', '8', 'CA-3 then the rest');
SELECT pg_temp.clear();

-- CA-4 the wait. Someone follows the brand at that moment, and the start says when they are due.
CREATE FUNCTION pg_temp.due(w text, t timestamptz, who text) RETURNS timestamptz LANGUAGE plpgsql AS $f$ DECLARE a public.custom_alerts%ROWTYPE; v timestamptz; BEGIN
  a.app := 'explorer'; a.starts := 'followed_host'; a.wait := w; a.conditions := '{}'; a.opens := 'explore';
  DELETE FROM public.brand_follows WHERE user_id = pg_temp.id(who) AND brand_id = pg_temp.id('lantern');
  INSERT INTO public.brand_follows (user_id, brand_id, created_at) VALUES (pg_temp.id(who), pg_temp.id('lantern'), t);
  SELECT s.due_at INTO STRICT v FROM private.custom_alert_starts_v1(a, t - interval '1 second', t) s WHERE s.user_id = pg_temp.id(who);
  DELETE FROM public.brand_follows WHERE user_id = pg_temp.id(who) AND brand_id = pg_temp.id('lantern'); RETURN v; END $f$;
SELECT pg_temp.eq(to_char(pg_temp.due(w, t::timestamptz, who) AT TIME ZONE 'UTC', 'DD HH24:MI'), want, 'CA-4 ' || w || ' ' || t || ' ' || who) FROM (VALUES
  ('now', '2029-06-10 12:00Z', 'ben', '10 12:00'), ('1h', '2029-06-10 12:00Z', 'ben', '10 13:00'), ('2d', '2029-06-10 12:00Z', 'ben', '12 12:00'), ('3d', '2029-06-10 12:00Z', 'ben', '13 12:00'), ('7d', '2029-06-10 12:00Z', 'ben', '17 12:00'),
  ('morning', '2029-06-10 12:00Z', 'ben', '11 08:00'), ('morning', '2029-06-10 03:00Z', 'ben', '10 08:00'), ('morning', '2029-06-10 23:30Z', 'ben', '11 08:00'), ('morning', '2029-06-10 08:00Z', 'ben', '11 08:00')) v(w, t, who, want);
UPDATE public.profiles SET timezone = 'America/New_York' WHERE id = pg_temp.id('cat');
SELECT pg_temp.eq(to_char(pg_temp.due('morning', '2029-06-10 12:00Z', 'cat') AT TIME ZONE 'UTC', 'DD HH24:MI'), '10 13:00', 'CA-4 the morning where the person is, not where the brand is');
UPDATE public.profiles SET timezone = NULL WHERE id = pg_temp.id('cat');
SELECT pg_temp.eq(to_char(pg_temp.due('morning', '2029-06-10 12:00Z', 'cat') AT TIME ZONE 'UTC', 'DD HH24:MI'), '11 08:00', 'CA-4 and the brand''s when we do not know');
SELECT pg_temp.alert('{"wait": "2d"}') AS a \gset
SELECT pg_temp.joins('ben') \g /dev/null
SELECT pg_temp.tick(), pg_temp.tick('47 hours') \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a'), 'ben waiting', 'CA-4 not before two days are up');
SELECT pg_temp.tick('48 hours') \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a'), 'ben sent', 'CA-4 then it goes');
SELECT pg_temp.clear();

-- CA-5 checked again at the moment of sending
SELECT pg_temp.alert('{"starts": "saved", "wait": "1h", "conditions": ["no_ticket_for_it"], "title": "Hi", "how_often": "each"}') AS a \gset
SELECT pg_temp.saves('ben', 'Supper', '4 minutes'), pg_temp.saves('cat', 'Supper', '3 minutes'), pg_temp.saves('dan', 'Supper', '2 minutes'), pg_temp.saves('eve', 'Supper', '1 minutes'), pg_temp.saves('fay', 'Supper') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a'), 'ben waiting, cat waiting, dan waiting, eve waiting, fay waiting', 'CA-5 five people wait');
-- A checkout proves whose order it is; here it is written as it ends up.
SET LOCAL session_replication_role = replica;
INSERT INTO public.orders (id, event_id, buyer_user_id, payment_status, confirmed_at, source, payment_method, buyer_phone_e164) VALUES (pg_temp.id('o1'), pg_temp.id('Supper'), pg_temp.id('ben'), 'paid', now(), 'online_checkout', 'free', '+2348000000000');
SET LOCAL session_replication_role = origin;
DELETE FROM public.saved_card WHERE profile_id = pg_temp.id('cat');
UPDATE public.profiles SET explorer_deleted_at = now() WHERE id = pg_temp.id('dan');
DELETE FROM auth.users WHERE id = pg_temp.id('p30');
SELECT pg_temp.tick('1 hour') \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a'), 'ben left_out no_ticket_for_it, cat left_out gone, dan left_out account_gone, eve sent, fay sent', 'CA-5 bought one, unsaved it, left: each is left out and says why');
SELECT pg_temp.eq((SELECT count(*)::text FROM public.notification_outbox), '2', 'CA-5 and nothing was sent to them');
UPDATE public.profiles SET explorer_deleted_at = NULL;
SELECT pg_temp.clear();
SELECT pg_temp.alert('{"starts": "saved", "wait": "2d", "title": "Hi", "opens": "event"}') AS a \gset
SELECT pg_temp.saves('ben', 'Supper', '1 minute'), pg_temp.saves('cat', 'Brunch') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
UPDATE public.events SET status = 'cancelled' WHERE title = 'Supper';
SELECT pg_temp.tick('2 days') \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a'), 'ben left_out gone, cat dropped event_begun', 'CA-5 an event that was cancelled, and one that has begun');
UPDATE public.events SET status = 'live' WHERE title = 'Supper';
DELETE FROM public.orders WHERE id = pg_temp.id('o1');
SELECT pg_temp.clear();

-- CA-6 one custom alert in 24 hours
SELECT pg_temp.alert('{"title": "One"}') AS one \gset
SELECT pg_temp.alert('{"title": "Two", "starts": "followed_host", "conditions": ["no_ticket_from_them"]}') AS two \gset
SELECT pg_temp.alert('{"title": "Three", "starts": "saved"}') AS three \gset
SELECT pg_temp.joins('ben', '30 minutes'), pg_temp.follows('ben', '20 minutes'), pg_temp.saves('ben', 'Supper', '10 minutes') \g /dev/null
SELECT pg_temp.eq(pg_temp.tick()::text, '{"busy": 0, "sent": 1, "found": 3, "failed": 0, "dropped": 0, "waiting": 2, "left_out": 0}', 'CA-6 three starts, one message');
SELECT pg_temp.eq((SELECT string_agg(payload->>'title', ',') FROM public.notification_outbox), 'One', 'CA-6 the oldest start goes first');
SELECT pg_temp.eq((SELECT (bool_and(due_at = now() + interval '24 hours'))::text FROM public.custom_alert_people WHERE state = 'waiting'), 'true', 'CA-6 the others wait until the day is up');
SELECT pg_temp.eq(pg_temp.tick('23 hours 59 minutes')->>'sent', '0', 'CA-6 not a minute sooner');
SELECT pg_temp.eq(pg_temp.tick('24 hours')->>'sent', '1', 'CA-6 then the next oldest');
SELECT pg_temp.eq(pg_temp.people(:'two') || ' / ' || pg_temp.people(:'three'), 'ben sent / ben waiting', 'CA-6 one more, and the third waits again');
DELETE FROM public.saved_card;
SELECT pg_temp.tick('48 hours') \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'three'), 'ben left_out gone', 'CA-6 and is checked again when its turn comes');
SELECT pg_temp.clear();
-- Three days of waiting, then it is dropped.
SELECT pg_temp.alert('{"title": "Old news", "starts": "followed_host"}') AS a \gset
SELECT pg_temp.follows('ben') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
UPDATE public.custom_alert_people SET state = 'waiting', done_at = NULL, due_at = now() + interval '71 hours';
DELETE FROM public.notification_outbox;
SELECT pg_temp.tick('72 hours 1 minute') \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a') || (SELECT count(*)::text FROM public.notification_outbox), 'ben dropped waited_too_long0', 'CA-6 dropped after three days, and not sent');
SELECT pg_temp.clear();
-- Somebody else is sending to this person at this very moment, in another session. (Someone new: this
-- session keeps the lock on everyone it has sent to until it ends.)
SELECT pg_temp.alert('{}') AS a \gset
SELECT pg_temp.joins('solo') \g /dev/null
CREATE EXTENSION IF NOT EXISTS dblink SCHEMA extensions;
-- Another suite may have made it first, somewhere else.
SELECT extnamespace::regnamespace AS dbl FROM pg_extension WHERE extname = 'dblink' \gset
SELECT :dbl.dblink_connect('ca_other', 'dbname=' || current_database()) \g /dev/null
SELECT * FROM :dbl.dblink('ca_other', format('SELECT pg_advisory_lock(hashtextextended(%L, 4931))::text', 'custom_alert:' || pg_temp.id('solo'))) AS t(x text) \g /dev/null
SELECT pg_temp.ok((t->>'busy')::integer = 1 AND (t->>'sent')::integer = 0, 'CA-6 two runs at the same moment: the second leaves that person alone') FROM (SELECT pg_temp.tick() AS t) x;
SELECT :dbl.dblink_disconnect('ca_other') \g /dev/null
SELECT pg_sleep(0.3) \g /dev/null
SELECT pg_temp.eq(pg_temp.tick()->>'sent', '1', 'CA-6 and nobody is missed: the next run sends it');
SELECT pg_temp.clear();

-- CA-7 how often, across a pause, an edit and a restart
SELECT pg_temp.alert(jsonb_build_object('name', h, 'title', h, 'starts', 'saved', 'how_often', h)) FROM unnest(ARRAY['once', 'weekly', 'each']) h \g /dev/null
CREATE FUNCTION pg_temp.how(h text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM public.custom_alerts WHERE name = h $f$;
SELECT pg_temp.saves(h, 'place-1') FROM unnest(ARRAY['ben']) h \g /dev/null
-- The daily limit is not what is tested here.
UPDATE public.custom_alerts SET looked_until = NULL;
CREATE FUNCTION pg_temp.round(later interval) RETURNS void LANGUAGE plpgsql AS $f$ DECLARE h text; BEGIN
  FOREACH h IN ARRAY ARRAY['once', 'weekly', 'each'] LOOP
    UPDATE public.custom_alerts SET state = CASE WHEN name = h THEN 'on' ELSE 'paused' END;
    PERFORM private.custom_alerts_tick_v1(now() + later), pg_temp.gone();
    UPDATE public.custom_alert_people SET done_at = done_at - interval '25 hours' WHERE alert_id = pg_temp.how(h) AND state = 'sent';
  END LOOP; UPDATE public.custom_alerts SET state = 'on'; END $f$;
SELECT pg_temp.round('0');
SELECT pg_temp.eq(pg_temp.people(pg_temp.how('once')) || '|' || pg_temp.people(pg_temp.how('weekly')) || '|' || pg_temp.people(pg_temp.how('each')), 'ben sent|ben sent|ben sent', 'CA-7 the first time, all three');
SELECT pg_temp.edit(pg_temp.how(h), '{"state": "paused"}'), pg_temp.edit(pg_temp.how(h), '{"title": "New words", "wait": "1h"}'), pg_temp.edit(pg_temp.how(h), '{"state": "on", "wait": "now"}') FROM unnest(ARRAY['once', 'weekly', 'each']) h \g /dev/null
UPDATE public.custom_alerts SET switched_on_at = now() - interval '1 minute';
SELECT pg_temp.saves('ben', 'place-2') \g /dev/null
SELECT pg_temp.round('1 minute');
SELECT pg_temp.eq(pg_temp.people(pg_temp.how('once')) || '|' || pg_temp.people(pg_temp.how('weekly')) || '|' || pg_temp.people(pg_temp.how('each')), 'ben sent, ben left_out already_sent|ben sent, ben left_out this_week|ben sent, ben sent', 'CA-7 after a pause, an edit and a restart: once ever and once a week still hold');
UPDATE public.saved_card SET created_at = now() + interval '7 days' WHERE experience_id = 'place-2';
DELETE FROM public.custom_alert_people WHERE state = 'left_out';
SELECT pg_temp.round('7 days');
SELECT pg_temp.eq(pg_temp.people(pg_temp.how('once')) || '|' || pg_temp.people(pg_temp.how('weekly')), 'ben sent, ben left_out already_sent|ben sent, ben sent', 'CA-7 a week later: once a week may, once ever may not');
SELECT pg_temp.clear();

-- CA-8 one broken alert
SELECT pg_temp.alert('{"name": "Broken", "conditions": ["follows_nobody"]}') AS bad \gset
SELECT pg_temp.alert('{"name": "Fine", "starts": "saved"}') AS good \gset
SELECT pg_get_functiondef('private.custom_cond_explorer_follows_nobody_v1(public.custom_alert_people[])'::regprocedure) AS was \gset
CREATE OR REPLACE FUNCTION private.custom_cond_explorer_follows_nobody_v1(p_people public.custom_alert_people[]) RETURNS SETOF bigint LANGUAGE plpgsql STABLE SET search_path = '' AS $f$ BEGIN RAISE EXCEPTION 'broken on purpose'; END $f$;
SELECT pg_temp.joins('ben', '3 minutes'), pg_temp.joins('cat', '2 minutes'), pg_temp.saves('dan', 'place-1', '1 minute') \g /dev/null
SELECT pg_temp.eq((SELECT t->>'failed' || ' ' || (t->>'sent') FROM (SELECT pg_temp.tick() AS t) x), '1 1', 'CA-8 one fails, the other still sends');
SELECT pg_temp.tick('1 minute') \g /dev/null
:was;
SELECT pg_temp.eq((SELECT failures || ' ' || state FROM public.custom_alerts WHERE id = :'bad'), '2 on', 'CA-8 twice is not yet a reason to stop');
SELECT pg_temp.tick('2 minutes') \g /dev/null
SELECT pg_temp.eq((SELECT failures || ' ' || state FROM public.custom_alerts WHERE id = :'bad') || ' ' || pg_temp.people(:'bad'), '0 on ben sent, cat sent', 'CA-8 it worked again: the count starts over and nobody was lost');
SELECT pg_temp.gone();
SELECT pg_temp.saves('eve', 'place-1'), pg_temp.joins('fay', '30 seconds'), pg_temp.joins('eve') \g /dev/null
ALTER FUNCTION private.custom_cond_explorer_follows_nobody_v1(public.custom_alert_people[]) RENAME TO moved_away;
SELECT pg_temp.tick(make_interval(mins => n)) FROM generate_series(3, 5) n \g /dev/null
SELECT pg_temp.eq((SELECT state || ' ' || paused_reason FROM public.custom_alerts WHERE id = :'bad') || ' ' || pg_temp.people(:'bad'), 'needs_fixing condition_moved ben sent, cat sent, fay dropped needs_fixing, eve dropped needs_fixing', 'CA-8 three runs in a row: it pauses, says why, and nobody is left waiting');
SELECT pg_temp.eq((SELECT string_agg(state, ',') FROM public.custom_alerts WHERE id = :'good'), 'on', 'CA-8 the other carries on');
SELECT pg_temp.eq((SELECT (x - 'at')::text FROM jsonb_array_elements(public.admin_push_home_v1()->'attention') x WHERE x->>'id' = :'bad'), jsonb_build_object('kind', 'custom_alert', 'id', :'bad', 'title', 'Broken', 'problem', 'needs_fixing', 'detail', 'condition_moved', 'campaign_id', NULL)::text, 'CA-8 and it shows under Needs attention');
SELECT pg_temp.eq((SELECT count(*)::text FROM public.community_audit_log WHERE action = 'pause_custom_alert' AND entity_id = :'bad'), '1', 'CA-8 the log says so once');
ALTER FUNCTION private.moved_away(public.custom_alert_people[]) RENAME TO custom_cond_explorer_follows_nobody_v1;
SELECT pg_temp.ok((SELECT a->>'state' = 'on' AND a->'paused_reason' = 'null' FROM (SELECT pg_temp.edit(:'bad', '{"state": "on"}') AS a) x), 'CA-8 fixed and turned on again');
ALTER FUNCTION private.custom_start_joined_v1(timestamptz, timestamptz, text) RENAME TO moved_away;
SELECT pg_temp.tick(make_interval(mins => n)) FROM generate_series(6, 8) n \g /dev/null
ALTER FUNCTION private.moved_away(timestamptz, timestamptz, text) RENAME TO custom_start_joined_v1;
SELECT pg_temp.eq((SELECT paused_reason FROM public.custom_alerts WHERE id = :'bad'), 'starts_moved', 'CA-8 a start that is gone');
SELECT pg_temp.clear();
SELECT pg_temp.alert('{}') AS a \gset
SELECT pg_temp.joins('ben') \g /dev/null
ALTER TABLE public.custom_alerts DROP CONSTRAINT custom_alerts_opens;
UPDATE public.custom_alerts SET opens = 'old_page';
SELECT pg_temp.tick(make_interval(mins => n)) FROM generate_series(1, 3) n \g /dev/null
SELECT pg_temp.eq((SELECT paused_reason FROM public.custom_alerts WHERE id = :'a'), 'opens_moved', 'CA-8 a page that is gone');
SELECT pg_temp.clear();

-- CA-8 a search that takes too long. The job gives the tick 10 seconds; here it is less, so that this ends.
SELECT pg_temp.alert('{"name": "Slow"}') AS bad \gset
SELECT pg_temp.alert('{"name": "Fine", "starts": "saved"}') AS good \gset
UPDATE public.custom_alerts SET looked_until = now() - interval '1 hour' WHERE id = :'bad';
SELECT pg_get_functiondef('private.custom_start_joined_v1(timestamptz,timestamptz,text)'::regprocedure) AS was \gset
CREATE OR REPLACE FUNCTION private.custom_start_joined_v1(p_from timestamptz, p_to timestamptz, p_wait text) RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $f$
  SELECT p.id, 'joined:' || p.id, NULL::uuid, NULL::uuid, p.created_at FROM public.profiles p, (SELECT count(*) AS n FROM generate_series(1, 1000000000)) long WHERE p.created_at > p_from AND long.n > 0 $f$;
SELECT pg_temp.joins('ben', '3 minutes'), pg_temp.saves('dan', 'place-1', '1 minute') \g /dev/null
SET LOCAL statement_timeout = '400ms';
SELECT clock_timestamp() AS began \gset
SELECT pg_temp.tick() AS t \gset
SELECT pg_temp.ok(clock_timestamp() - :'began'::timestamptz < interval '2 seconds', 'CA-8 one endless search: the run ends when its time is up');
SELECT pg_temp.eq((:'t'::jsonb->>'failed') || ' ' || (SELECT string_agg(name || ' ' || failures || ' ' || state, ', ' ORDER BY name) FROM public.custom_alerts), '1 Fine 0 on, Slow 1 on', 'CA-8 it counts as a failure of that alert, not of the one that was not reached');
SELECT pg_temp.tick('1 minute') AS t \gset
SELECT pg_temp.eq((:'t'::jsonb->>'failed') || ' ' || pg_temp.people(:'good'), '1 dan waiting', 'CA-8 the next minute it is tried again, after the others');
SELECT pg_temp.eq((SELECT failures || ' ' || state || ' ' || (looked_until = now() - interval '1 hour') FROM public.custom_alerts WHERE id = :'bad'), '2 on true', 'CA-8 and it will look from where it had come to, so nobody is lost');
SELECT pg_temp.tick('2 minutes') \g /dev/null
SELECT pg_temp.eq((SELECT state || ' ' || paused_reason FROM public.custom_alerts WHERE id = :'bad') || ', ' || (SELECT metadata->>'error' FROM public.community_audit_log WHERE action = 'pause_custom_alert' AND entity_id = :'bad'),
  'needs_fixing kept_failing, canceling statement due to statement timeout', 'CA-8 after the third time it pauses, and the log says it took too long');
SELECT pg_temp.eq(pg_temp.tick('3 minutes')->>'sent' || ' ' || pg_temp.people(:'good'), '1 dan sent', 'CA-8 and the others go on');
SET LOCAL statement_timeout = 0;
:was;
SELECT pg_temp.clear();

-- CA-9 who is dropped, and when
SELECT pg_temp.alert('{"wait": "2d"}') AS a \gset
SELECT pg_temp.joins('ben'), pg_temp.joins('cat') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
SELECT pg_temp.eq((SELECT a->>'dropped' || ' ' || (a->>'waiting') FROM (SELECT pg_temp.edit(:'a', '{"title": "Better words", "body": "Same people."}') AS a) x), '0 2', 'CA-9 new words keep everyone in the wait');
SELECT pg_temp.eq((SELECT a->>'dropped' || ' ' || (a->>'waiting') FROM (SELECT pg_temp.edit(:'a', '{"wait": "3d"}') AS a) x), '2 0', 'CA-9 a new wait lets them go, and says how many');
SELECT pg_temp.eq(pg_temp.people(:'a'), 'ben dropped changed, cat dropped changed', 'CA-9 and why');
SELECT pg_temp.joins('dan') \g /dev/null
UPDATE public.custom_alerts SET switched_on_at = now() - interval '1 second';
SELECT pg_temp.tick('1 second') \g /dev/null
SELECT pg_temp.eq((SELECT a->>'dropped' || ' ' || (a->>'state') FROM (SELECT pg_temp.edit(:'a', '{"state": "paused"}') AS a) x), '1 paused', 'CA-9 pausing lets go of who is waiting');
SELECT pg_temp.clear();
-- A message that is written but has not gone yet is held back too.
SELECT pg_temp.alert('{}') AS a \gset
SELECT pg_temp.joins('ben') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
SELECT pg_temp.eq(pg_temp.edit(:'a', '{"state": "paused"}')->>'dropped', '1', 'CA-9 also someone whose message was about to go');
SELECT pg_temp.eq((SELECT status || ' ' || last_error FROM public.notification_outbox) || ', ' || pg_temp.people(:'a'), 'done custom_alert_paused, ben dropped paused', 'CA-9 it never goes');
SELECT pg_temp.clear();
-- Delete, and undo within the ten seconds.
SELECT pg_temp.alert('{"wait": "1h"}') AS a \gset
SELECT pg_temp.joins('ben') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
SELECT public.admin_custom_alert_delete_v1(:'a', true) \g /dev/null
SELECT pg_temp.ok(public.admin_push_alerts_v1()->'custom' = '[]' AND pg_temp.err(format('SELECT public.admin_custom_alert_save_v1(%L, 1, ''{}'')', :'a')) = 'P0002 alert_not_found', 'CA-9 deleted: off the page, and it cannot be saved');
SELECT pg_temp.eq(pg_temp.tick('1 hour')::text, '{"idle": true}', 'CA-9 the runner leaves it alone');
SELECT pg_temp.ok((SELECT a->>'state' = 'on' AND a->>'waiting' = '1' AND a->>'revision' = '1' FROM (SELECT public.admin_custom_alert_delete_v1(:'a', false) AS a) x), 'CA-9 undo gives back the switch and the wait');
SELECT pg_temp.eq(pg_temp.tick('1 hour')->>'sent', '1', 'CA-9 and it goes as if nothing happened');
SELECT public.admin_custom_alert_delete_v1(:'a', true) \g /dev/null
UPDATE public.custom_alerts SET deleted_at = now() - interval '1 day' WHERE id = :'a';
SELECT pg_temp.eq(public.admin_custom_alert_delete_v1(:'a', false)->>'state', 'paused', 'CA-9 put back much later it is paused, so nobody gets an old message');
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_custom_alert_delete_v1(gen_random_uuid(), true)'), 'P0002 alert_not_found', 'CA-9 no such alert to delete');
SELECT pg_temp.clear();
-- One setting stops them all.
SELECT pg_temp.alert('{"wait": "1h"}') AS a \gset
SELECT pg_temp.joins('ben') \g /dev/null
SELECT pg_temp.tick() \g /dev/null
UPDATE public.push_settings SET custom_alerts_on = false;
SELECT pg_temp.eq(public.admin_push_alerts_v1()->>'custom_on', 'false', 'CA-9 the page can say they are all stopped');
SELECT pg_temp.eq(pg_temp.people(:'a') || ' ' || pg_temp.tick('1 hour')::text, 'ben dropped stopped {"idle": true}', 'CA-9 the setting stops all of them at once');
SELECT pg_temp.joins('cat') \g /dev/null
UPDATE public.push_settings SET custom_alerts_on = true;
SELECT pg_temp.eq(public.admin_push_alerts_v1()->>'custom_on', 'true', 'CA-9 and that they run again');
SELECT pg_temp.tick('1 hour') \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a'), 'ben dropped stopped', 'CA-9 back on, nobody from in between');
SELECT pg_temp.clear();

-- CA-10 the count, against a query written by hand
SELECT pg_temp.joins('p' || n, make_interval(days => n)) FROM generate_series(1, 25) n \g /dev/null
SELECT pg_temp.joins('ben', '31 days'), pg_temp.follows('p' || n) FROM generate_series(1, 7) n \g /dev/null
SELECT count(*) AS happened, count(*) FILTER (WHERE p.created_at <= now() - interval '3 days') AS reached, count(*) FILTER (WHERE p.created_at <= now() - interval '3 days' AND f.id IS NULL) AS fits
  FROM public.profiles p LEFT JOIN public.brand_follows f ON f.user_id = p.id WHERE p.created_at > now() - interval '30 days' AND p.id IN (SELECT pg_temp.id(w) FROM words) \gset
SELECT pg_temp.eq(public.admin_custom_alert_count_v1('{"app": "explorer", "starts": "joined", "wait": "3d", "conditions": ["follows_nobody"], "how_often": "once"}')::text,
  jsonb_build_object('happened', :happened, 'reached', :reached, 'fits', :fits, 'people_per_day', round(:fits::numeric / 27, 1))::text, 'CA-10 the same as by hand (' || :'happened' || ', ' || :'reached' || ', ' || :'fits' || ')');
SELECT pg_temp.saves('ben', 'place-' || n, make_interval(hours => 12 * n)) FROM generate_series(1, 20) n \g /dev/null
SELECT pg_temp.eq(public.admin_custom_alert_count_v1(jsonb_build_object('app', 'explorer', 'starts', 'saved', 'wait', 'now', 'conditions', '[]'::jsonb, 'how_often', h))->>'fits', want, 'CA-10 twenty saves in ten days, ' || h) FROM (VALUES ('once', '1'), ('weekly', '2'), ('each', '13')) v(h, want);
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_custom_alert_count_v1(%L)', c)), '22023 ' || want, 'CA-10 ' || want) FROM (VALUES ('{"app": "explorer", "starts": "moon", "wait": "now"}', 'invalid_starts'), ('{"app": "explorer", "starts": "joined", "wait": "now", "conditions": ["no_bank"]}', 'invalid_conditions')) v(c, want);
-- Its own limit: 2.5 seconds, below the 3 of any other Admin call. Here it is less, so that this ends.
CREATE FUNCTION pg_temp.limit_on(path text) RETURNS text LANGUAGE plpgsql AS $f$ DECLARE v text; BEGIN PERFORM set_config('request.path', path, true); SET LOCAL ROLE authenticated; PERFORM public.pgrst_pre_request();
  v := current_setting('statement_timeout'); RESET ROLE; PERFORM set_config('statement_timeout', '0', true); RETURN v; END $f$;
SELECT pg_temp.eq(pg_temp.limit_on('/rpc/admin_custom_alert_count_v1') || ' ' || pg_temp.limit_on('/rpc/admin_custom_alert_save_v1') || ' ' || pg_temp.limit_on('/rpc/other'), '2500ms 3s 0', 'CA-10 the count has less than the 3 seconds of the rest, nothing has more');
CREATE OR REPLACE FUNCTION private.custom_cond_explorer_follows_nobody_v1(p_people public.custom_alert_people[]) RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $f$ SELECT count(*) FROM generate_series(1, 1000000000) $f$;
SET LOCAL statement_timeout = '400ms';
SELECT pg_temp.eq(public.admin_custom_alert_count_v1('{"app": "explorer", "starts": "joined", "wait": "now", "conditions": ["follows_nobody"], "how_often": "once"}')::text, jsonb_build_object('happened', :happened, 'reached', :happened, 'fits', NULL, 'people_per_day', NULL)::text, 'CA-10 one condition that never ends: it says what it has, not an error');
SET LOCAL statement_timeout = 0;
:was;
SELECT pg_get_functiondef('private.custom_start_joined_v1(timestamptz,timestamptz,text)'::regprocedure) AS was \gset
CREATE OR REPLACE FUNCTION private.custom_start_joined_v1(p_from timestamptz, p_to timestamptz, p_wait text) RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $f$
  SELECT NULL::uuid, count(*)::text, NULL::uuid, NULL::uuid, p_to FROM generate_series(1, 1000000000) $f$;
SET LOCAL statement_timeout = '400ms';
SELECT pg_temp.eq(public.admin_custom_alert_count_v1('{"app": "explorer", "starts": "joined", "wait": "now", "how_often": "once"}')::text, '{"fits": null, "reached": null, "happened": null, "people_per_day": null}', 'CA-10 a search that never ends: four times nothing, still an answer');
SET LOCAL statement_timeout = 0;
:was;
SELECT pg_temp.eq((SELECT count(*)::text FROM public.custom_alert_people), '0', 'CA-10 counting changes nothing');
SELECT pg_temp.clear();

-- CA-11 test to me
CREATE FUNCTION pg_temp.try(p jsonb) RETURNS text LANGUAGE sql AS $f$ SELECT pg_temp.err(format('SELECT public.admin_custom_alert_test_v1(%L)', '{"app": "explorer", "starts": "got_ticket", "title": "Hi {name}", "body": "{event} on {date} by {host}", "button": null, "opens": "host", "sound": "quiet"}'::jsonb || p)) $f$;
SELECT pg_temp.eq(pg_temp.try('{}'), 'ok', 'CA-11 a test goes');
SELECT pg_temp.eq((SELECT (payload - 'deep_link')::text || ' ' || (payload->>'deep_link' LIKE 'mingla://b/%') || ' ' || (user_id = pg_temp.id('ada')) FROM public.notification_outbox), '{"body": "Supper Club on Sat 9 Jan by Lantern Room", "test": true, "sound": "quiet", "title": "Test: Hi Tobi"} true true', 'CA-11 sample details, a real page, to me only, tied to no alert');
SELECT pg_temp.eq(pg_temp.try('{"title": "Other"}'), 'P0001 test_rate_limited', 'CA-11 once a minute');
SELECT pg_temp.eq(pg_temp.try('{"title": "{brand}"}'), '22023 unknown_detail', 'CA-11 the same check of the words');
SELECT pg_temp.clear();
SELECT pg_temp.eq(pg_temp.try('{"app": "host", "starts": "event_live", "title": "Hi", "body": "b", "opens": "event"}'), '22023 test_needs_a_brand', 'CA-11 a host page needs a brand');
SELECT pg_temp.eq(pg_temp.try('{"app": "host", "starts": "event_live", "title": "Hi", "body": "b", "opens": "home"}'), 'ok', 'CA-11 Home does not');
SELECT pg_temp.clear();
SELECT pg_temp.sign_in(pg_temp.id('ann'));
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('ca-ann@people.local', 'admin', 'active', now());
SELECT pg_temp.eq(pg_temp.try('{"app": "host", "starts": "event_live", "title": "Hi {host}", "body": "{event}", "opens": "event"}'), 'ok', 'CA-11 with a brand it opens one of their events');
SELECT pg_temp.ok((SELECT payload->>'deep_link' LIKE 'mingla-business://event/%' AND payload->>'title' = 'Test: Hi Ada' FROM public.notification_outbox), 'CA-11 their own newest event');
SELECT pg_temp.sign_in(pg_temp.id('ada'));
SELECT pg_temp.clear();

-- CA-12 numbers, the page, and the most that can be on
SELECT pg_temp.alert('{}') AS a \gset
INSERT INTO public.notifications (user_id, type, title, body, data, is_read, created_at) SELECT pg_temp.id('p' || n), 'custom_alert', 't', 'b', jsonb_build_object('alert_id', :'a'), n = 1, now() - CASE n WHEN 4 THEN interval '31 days' ELSE interval '1 day' END FROM generate_series(1, 4) n;
SELECT pg_temp.ok((SELECT x->>'sent_30d' = '3' AND x->>'opened_30d' = '1' AND x->'phone' = 'null' FROM jsonb_array_elements(public.admin_push_alerts_v1()->'custom') x), 'CA-12 three rows in 30 days, one opened, and no phone recorded is null');
SELECT pg_temp.eq(public.admin_push_alerts_v1()->>'custom_ready', 'true', 'CA-12 Admin may build them');
SELECT pg_temp.alert(jsonb_build_object('name', 'n' || n)) FROM generate_series(1, 49) n \g /dev/null
SELECT pg_temp.eq(pg_temp.err('SELECT pg_temp.alert(''{}'')'), '22023 too_many_on', 'CA-12 fifty on is the most');
SELECT pg_temp.eq(pg_temp.err('SELECT pg_temp.alert(''{"state": "draft"}'')'), 'ok', 'CA-12 a draft is still fine');
SELECT pg_temp.eq(pg_temp.err(format('SELECT pg_temp.edit(%L, ''{"title": "Still on"}'')', :'a')), 'ok', 'CA-12 and so is an edit of one that is on');
SELECT pg_temp.eq(jsonb_array_length(public.admin_push_alerts_v1()->'custom')::text, '51', 'CA-12 all of them are on the page');
DELETE FROM public.notifications WHERE type = 'custom_alert';
SELECT pg_temp.clear();
SELECT pg_temp.eq(pg_temp.tick()::text, '{"idle": true}', 'CA-12 nothing on: out after one read');

-- CA-13 the job that sends scheduled pushes runs it, after the pushes have gone
SELECT pg_temp.eq((SELECT command FROM cron.job WHERE jobname = 'issue_4383_communications_due'), 'BEGIN; SELECT public.issue_4383_fire_due_communications(); COMMIT; SET statement_timeout = ''10s''; SELECT private.custom_alerts_minute_v1();',
  'CA-13 first the pushes, for good; then custom alerts, ten seconds at most');
SELECT pg_temp.alert('{}') AS a \gset
SELECT pg_temp.joins('ben') \g /dev/null
SELECT public.issue_4383_fire_due_communications() \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a'), 'nobody', 'CA-13 the push half does not look for anyone');
UPDATE public.push_settings SET lane_on = true;
SELECT vault.create_secret('http://ca.example.test', 'supabase_url') WHERE NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'supabase_url') \g /dev/null
SELECT vault.create_secret('ca-key', 'service_role_key') WHERE NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'service_role_key') \g /dev/null
DELETE FROM net.http_request_queue;
SELECT private.custom_alerts_minute_v1() \g /dev/null
SELECT pg_temp.eq(pg_temp.people(:'a') || ' ' || (SELECT count(*) FROM net.http_request_queue WHERE url LIKE '%/notify-outbox-drain'), 'ben sent 1', 'CA-13 the other half does, and starts the news lane for them');
SELECT private.custom_alerts_minute_v1() \g /dev/null
SELECT pg_temp.eq((SELECT count(*)::text FROM net.http_request_queue WHERE url LIKE '%/notify-outbox-drain'), '1', 'CA-13 nobody new, no second start');
UPDATE public.push_settings SET lane_on = false;

-- CA-14 the tidy-up
UPDATE public.custom_alert_people SET done_at = now() - interval '14 months';
SELECT pg_temp.eq(private.custom_alerts_tidy_v1()::text, '0', 'CA-14 once per person, ever, is remembered for good');
UPDATE public.custom_alerts SET how_often = 'each';
UPDATE public.custom_alert_people SET done_at = now() - interval '12 months';
SELECT pg_temp.eq(private.custom_alerts_tidy_v1()::text, '0', 'CA-14 a year is kept');
UPDATE public.custom_alert_people SET done_at = now() - interval '14 months';
SELECT pg_temp.eq(private.custom_alerts_tidy_v1()::text, '1', 'CA-14 any other line goes after 13 months');
SELECT pg_temp.clear();

-- CA-15 only the team
SELECT pg_temp.sign_in(pg_temp.id('ben'));
SELECT pg_temp.eq(pg_temp.err(q), '42501 not_authorized', 'CA-15 refused: ' || q) FROM unnest(ARRAY['SELECT public.admin_custom_alert_save_v1(NULL, NULL, ''{}'')', 'SELECT public.admin_custom_alert_delete_v1(NULL, true)', 'SELECT public.admin_custom_alert_count_v1(''{}'')', 'SELECT public.admin_custom_alert_test_v1(''{}'')']) q;
SELECT pg_temp.eq((SELECT string_agg(p.proname, ',') FROM pg_proc p WHERE p.proname ~ '^(admin_)?custom_alert' AND ('search_path=""' <> ALL (p.proconfig) OR has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('service_role', p.oid, 'EXECUTE')
  OR has_function_privilege('authenticated', p.oid, 'EXECUTE') <> (p.pronamespace = 'public'::regnamespace))), NULL, 'CA-15 the four for Admin can be called by a signed-in person, the rest by nobody');
ROLLBACK;
