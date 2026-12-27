-- MINGLA-INVARIANT: I-4931-MASTER-SWITCH | issue #4931 | With Explorer's main push switch off, news and custom alerts are saved in the person's list and never pushed. The Host app has no main switch, only one for each kind.
-- MINGLA-INVARIANT: I-4931-NEWS-LANE-HANDOVER | issue #4931 | Exactly one path may take a news row at any moment, read in the statement that takes it, so switching the lane on or off halfway sends nobody two and misses nobody.
-- MINGLA-INVARIANT: I-4931-NEWS-PACE | issue #4931 | The news lane never hands out more people a minute than push_settings.pace, however many servers ask.
-- issue #4931: the news lane, its switch and its pace (20290325064931).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- FAILS-ON-REVERT: NL-0 fails with "UPDATE requires a WHERE clause" without the WHERE on next_free_at.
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
CREATE TEMP TABLE who AS SELECT n, md5('4931-nl-' || n)::uuid AS id FROM generate_series(1, 40) n;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role) SELECT id, 'nl-' || n || '@example.test', 'authenticated', 'authenticated' FROM who;
INSERT INTO public.profiles (id) SELECT id FROM who ON CONFLICT DO NOTHING;
SET LOCAL session_replication_role = origin;
DELETE FROM public.notification_outbox;
CREATE FUNCTION pg_temp.put(k text, kind text, n integer, due interval, st text DEFAULT 'retry_wait', extra jsonb DEFAULT '{}') RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.notification_outbox (category_key, user_id, payload, idempotency_key, status, next_attempt_at)
  SELECT kind, id, '{"title": "T", "body": "B"}'::jsonb || extra, k || ':' || who.n, st, now() + due FROM who WHERE who.n <= put.n $f$;
CREATE FUNCTION pg_temp.claim_old() RETURNS bigint LANGUAGE plpgsql AS $f$ DECLARE v bigint; BEGIN
  SET LOCAL ROLE postgres; SELECT count(*) INTO v FROM public.claim_notification_outbox(25); RESET ROLE; RETURN v; END $f$;
CREATE FUNCTION pg_temp.free() RETURNS void LANGUAGE sql AS $f$ UPDATE public.push_settings SET next_free_at = clock_timestamp() - interval '1 second' $f$;

-- NL-0 as the queue run calls it in production: every API session has safeupdate loaded, which refuses an UPDATE or
-- DELETE without WHERE. It looks at a statement once, so this comes before any other call of the function.
SAVEPOINT as_the_api;
LOAD 'safeupdate';
SELECT pg_temp.eq(pg_temp.err('UPDATE public.push_settings SET pace = 12'), '21000 UPDATE requires a WHERE clause', 'NL-0 the guard is there');
SELECT pg_temp.put('news', 'mingla_updates', 1, '-1 minute'), pg_temp.put('mine', 'custom_alert', 1, '-1 minute') \g /dev/null
UPDATE public.push_settings SET lane_on = true WHERE id;
SET LOCAL ROLE service_role;
SELECT public.claim_notification_news_v1(10) AS c \gset
RESET ROLE;
SELECT pg_temp.eq((SELECT string_agg(r->>'idempotency_key', ',' ORDER BY r->>'idempotency_key') FROM jsonb_array_elements(:'c'::jsonb->'rows') r), 'mine:1,news:1', 'NL-0 one custom alert and one news item are handed out');
SELECT pg_temp.ok((SELECT next_free_at > now() + interval '9 seconds' FROM public.push_settings), 'NL-0 and the next one waits its turn');
ROLLBACK TO SAVEPOINT as_the_api;
-- The rest of this file sets its rows up with statements of its own that have no WHERE.
SET LOCAL safeupdate.enabled = off;

-- NL-1 it ships off, and off means the old path does everything
SELECT pg_temp.eq((SELECT lane_on || ' ' || pace FROM public.push_settings), 'false 12', 'NL-1 off, at 12 a minute');
SELECT pg_temp.put('order', 'buyer_order_cancelled', 2, '-1 minute'), pg_temp.put('news', 'mingla_updates', 3, '-1 minute') \g /dev/null
SELECT pg_temp.eq(public.claim_notification_news_v1(10)::text, '{"on": false, "rows": [], "next_in_ms": null}', 'NL-1 the news lane takes nobody while it is off');
SELECT pg_temp.eq(private.push_news_kick_v1()::text, 'false', 'NL-1 and is not started');
SELECT pg_temp.eq(pg_temp.claim_old()::text, '5', 'NL-1 the old path takes orders and news');

-- NL-2 on: each path takes only its own
DELETE FROM public.notification_outbox;
SELECT pg_temp.put('order', 'buyer_order_cancelled', 2, '-1 minute'), pg_temp.put('news', 'mingla_updates', 6, '-1 minute'), pg_temp.put('hosts', 'business.mingla_update', 3, '-1 minute'),
  pg_temp.put('mine', 'custom_alert', 2, '-1 minute'), pg_temp.put('hers', 'business.custom_alert', 2, '-1 minute') \g /dev/null
UPDATE public.push_settings SET lane_on = true;
SELECT pg_temp.eq((SELECT count(*)::text FROM public.notification_outbox WHERE next_attempt_at = now() + interval '1 minute'), '1', 'NL-2 thirteen people at 12 a minute: the last one waits a minute');
UPDATE public.notification_outbox SET next_attempt_at = now();
SELECT pg_temp.eq(pg_temp.claim_old()::text, '2', 'NL-2 the old path takes only the orders');
SELECT public.claim_notification_news_v1(50) AS c \gset
SELECT pg_temp.ok(jsonb_array_length(:'c'::jsonb->'rows') = 10 AND (SELECT count(*) = 10 FROM public.notification_outbox WHERE status = 'processing' AND claimed_at IS NOT NULL), 'NL-2 the news lane takes ten at a time, never more');
SELECT pg_temp.ok((:'c'::jsonb->>'next_in_ms')::integer BETWEEN 49000 AND 60000, 'NL-2 ten at 12 a minute means 50 seconds until the next');
SELECT pg_temp.ok(jsonb_array_length(c->'rows') = 0 AND (c->>'next_in_ms')::integer BETWEEN 49000 AND 50000, 'NL-2 a second server asking right after gets nobody') FROM (SELECT public.claim_notification_news_v1(10) AS c) x;
SELECT pg_temp.free();
SELECT pg_temp.eq(jsonb_array_length(public.claim_notification_news_v1(10)->'rows')::text, '3', 'NL-2 then the last three');
SELECT pg_temp.free();
SELECT pg_temp.eq(public.claim_notification_news_v1(10)::text, '{"on": true, "rows": [], "next_in_ms": null}', 'NL-2 and nobody twice');

-- NL-3 the pace: rows are spread out again when it changes, custom alerts and earlier pushes first
DELETE FROM public.notification_outbox;
UPDATE public.push_settings SET lane_on = false;
SELECT pg_temp.put('first', 'mingla_updates', 30, '0'), pg_temp.put('second', 'business.mingla_update', 30, '1 minute'), pg_temp.put('own', 'custom_alert', 5, '5 minutes') \g /dev/null
UPDATE public.notification_outbox SET attempts = 1, next_attempt_at = now() + interval '9 minutes' WHERE idempotency_key = 'first:30';
UPDATE public.push_settings SET pace = 50;
SELECT pg_temp.eq((SELECT extract(epoch FROM max(next_attempt_at) - now())::integer / 60 || '' FROM public.notification_outbox WHERE attempts = 0), '5', 'NL-3 while the lane is off it stays at 12, whatever the number says');
UPDATE public.push_settings SET lane_on = true;
SELECT pg_temp.eq((SELECT string_agg(m || ':' || k || '=' || n, ',' ORDER BY m, k) FROM (SELECT extract(epoch FROM next_attempt_at - now())::integer / 60 AS m, split_part(idempotency_key, ':', 1) AS k, count(*) AS n
  FROM public.notification_outbox WHERE attempts = 0 GROUP BY 1, 2) x), '0:first=29,0:own=5,0:second=16,1:second=14', 'NL-3 on at 50: fifty in the first minute, in order');
SELECT pg_temp.eq((SELECT (next_attempt_at = now() + interval '9 minutes')::text FROM public.notification_outbox WHERE idempotency_key = 'first:30'), 'true', 'NL-3 one that failed keeps its own retry time');
SELECT pg_temp.eq(pg_temp.err('UPDATE public.push_settings SET pace = 151'), '23514 new row for relation "push_settings" violates check constraint "push_settings_pace_check"', 'NL-3 150 is the most');
SELECT pg_temp.free();
SELECT pg_temp.ok((SELECT sum(jsonb_array_length((public.claim_notification_news_v1(10))->'rows')) FROM generate_series(1, 5)) = 10, 'NL-3 five servers at once still hand out ten');
SELECT pg_temp.eq((SELECT string_agg(COALESCE(metadata->'after'->>'pace', '') || '/' || (metadata->'after'->>'lane_on'), ',' ORDER BY metadata->'after'->>'pace', metadata->'after'->>'lane_on') FROM public.community_audit_log WHERE action = 'change_push_settings'),
  '12/false,12/true,50/false,50/true', 'NL-3 every change is in the log');

-- NL-4 a test goes before everything, and a row whose server died is taken again
DELETE FROM public.notification_outbox;
SELECT pg_temp.put('news', 'mingla_updates', 20, '-5 minutes'), pg_temp.put('test', 'mingla_updates', 1, '0', 'pending', '{"test": true}') \g /dev/null
SELECT pg_temp.free();
SELECT pg_temp.ok((public.claim_notification_news_v1(10)->'rows') @> '[{"idempotency_key": "test:1"}]', 'NL-4 the test is among the first ten');
UPDATE public.notification_outbox SET claimed_at = clock_timestamp() - interval '11 minutes' WHERE id = (SELECT id FROM public.notification_outbox WHERE status = 'processing' AND NOT payload ? 'test' LIMIT 1);
UPDATE public.notification_outbox SET status = 'done' WHERE status = 'retry_wait';
SELECT pg_temp.free();
SELECT pg_temp.eq(jsonb_array_length(public.claim_notification_news_v1(10)->'rows')::text, '1', 'NL-4 only the one that has been stuck for ten minutes');
-- The old path takes a row the news lane had long ago: its old time must not make the news lane take it as well.
UPDATE public.notification_outbox SET status = 'retry_wait', next_attempt_at = now(), claimed_at = now() - interval '20 minutes' WHERE status = 'processing';
UPDATE public.push_settings SET lane_on = false;
SELECT pg_temp.eq(pg_temp.claim_old()::text, '10', 'NL-4 switched off, the old path takes them');
UPDATE public.push_settings SET lane_on = true, next_free_at = now() - interval '1 second';
SELECT pg_temp.eq(jsonb_array_length(public.claim_notification_news_v1(10)->'rows')::text, '0', 'NL-4 switched on again, the news lane leaves them to it');

-- NL-5 the minute job starts it, only when there is someone
SELECT vault.create_secret('http://nl.example.test', 'supabase_url') WHERE NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'supabase_url') \g /dev/null
SELECT vault.create_secret('nl-key', 'service_role_key') WHERE NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'service_role_key') \g /dev/null
DELETE FROM public.notification_outbox;
DELETE FROM net.http_request_queue;
SELECT public.issue_4383_fire_due_communications() \g /dev/null
SELECT pg_temp.eq((SELECT count(*)::text FROM net.http_request_queue WHERE url LIKE '%/notify-outbox-drain'), '0', 'NL-5 nobody waiting, nothing started');
SELECT pg_temp.put('news', 'mingla_updates', 1, '30 seconds');
SELECT public.issue_4383_fire_due_communications() \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(convert_from(body, 'UTF8') || ' ' || timeout_milliseconds, ',') FROM net.http_request_queue WHERE url LIKE '%/notify-outbox-drain'), '{"mode": "news"} 60000', 'NL-5 someone due within the minute: started once');

-- NL-6 the kinds and the switch they follow
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(default_channels = ARRAY['inapp', 'push'] AND active AND section NOT IN ('Purchases', 'Reservations', 'Reminders', 'Marketing', 'Social', 'RSVP', 'Venue bookings', 'Messages')) FROM public.notification_categories WHERE key LIKE '%custom_alert'),
  'NL-6 a row and a push, never an email or a text, and no second switch in the apps');
INSERT INTO public.notification_channel_prefs (user_id, category_key, channel, enabled) SELECT id, 'mingla_updates', 'push', false FROM who WHERE n = 1;
INSERT INTO public.notification_channel_prefs (user_id, category_key, channel, enabled) SELECT id, 'business.mingla_update', 'push', false FROM who WHERE n = 2;
SELECT pg_temp.eq((SELECT string_agg(concat_ws('', n, public.can_send(id, 'custom_alert', 'push', NULL)::text, public.can_send(id, 'custom_alert', 'inapp', NULL)::text, public.can_send(id, 'business.custom_alert', 'push', NULL)::text, public.can_send(id, 'business.custom_alert', 'inapp', NULL)::text), ' ' ORDER BY n)
  FROM who WHERE n <= 3), '1falsetruetruetrue 2truetruefalsetrue 3truetruetruetrue', 'NL-6 Mingla updates off: the row and no push, for that app only');
SELECT pg_temp.eq(public.issue_3720_notification_denial_reason((SELECT id FROM who WHERE n = 1), 'custom_alert', 'push', NULL), public.issue_3720_notification_denial_reason((SELECT id FROM who WHERE n = 1), 'mingla_updates', 'push', NULL), 'NL-6 and the reason is the same as for Mingla updates');
-- Explorer's main push switch off. The Host app has none.
INSERT INTO public.notification_preferences (user_id, push_enabled) SELECT id, false FROM who WHERE n = 3 ON CONFLICT (user_id) DO UPDATE SET push_enabled = false;
SELECT pg_temp.eq((SELECT string_agg(k || '=' || public.can_send(id, k, 'push', NULL)::text || '/' || public.can_send(id, k, 'inapp', NULL)::text, ',' ORDER BY k) FROM who,
    unnest(ARRAY['mingla_updates', 'custom_alert', 'business.mingla_update', 'business.custom_alert', 'buyer_purchase_confirmation']) k WHERE n = 3),
  'business.custom_alert=true/true,business.mingla_update=true/true,buyer_purchase_confirmation=true/true,custom_alert=false/true,mingla_updates=false/true',
  'NL-6 main switch off: news and custom alerts keep their row and send no push; a ticket still does');
SELECT pg_temp.eq(public.issue_3720_notification_denial_reason((SELECT id FROM who WHERE n = 3), k, 'push', NULL), 'preference_off', 'NL-6 and it is recorded as their choice: ' || k) FROM unnest(ARRAY['mingla_updates', 'custom_alert']) k;

-- NL-7 who may touch it
SELECT pg_temp.ok(has_function_privilege('service_role', 'public.claim_notification_news_v1(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.claim_notification_news_v1(integer)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.claim_notification_news_v1(integer)', 'EXECUTE'), 'NL-7 only the server claims');
SELECT pg_temp.ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.push_settings'::regclass) AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.push_settings'::regclass)
  AND NOT has_table_privilege(r, 'public.push_settings', 'SELECT,INSERT,UPDATE,DELETE'), 'NL-7 nobody reads or changes the setting: ' || r) FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r;
ROLLBACK;
