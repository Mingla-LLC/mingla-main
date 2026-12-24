-- MINGLA-INVARIANT: I-4931-PUSH-SWITCH | issue #4931 | push_route_v1 alone decides the sender: percent 0 with no test person is always the old provider and queues nothing.
-- MINGLA-INVARIANT: I-4931-PUSH-ONCE | issue #4931 | One dedupe key per app and person makes one message, and one message makes at most one job per phone.
-- MINGLA-INVARIANT: I-4931-PUSH-PHONE-OWNER | issue #4931 | A phone belongs to the last person who signed in on it; a push queued for someone else never reaches it.
-- MINGLA-INVARIANT: I-4931-PUSH-KEY-HOLD | issue #4931 | A refused key holds that provider and removes no phone; only the lease holder can finish a job.
-- issue #4931 — our own push sender (20290317104931_issue_4931_push_sender.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.fails(q text, want text, m text) RETURNS void LANGUAGE plpgsql AS
$f$ DECLARE hit boolean := false; BEGIN
  BEGIN EXECUTE q; EXCEPTION WHEN OTHERS THEN hit := SQLSTATE = want OR SQLERRM = want;
    IF NOT hit THEN RAISE EXCEPTION 'FAILED: % (got % %)', m, SQLSTATE, SQLERRM; END IF; END;
  IF NOT hit THEN RAISE EXCEPTION 'FAILED: % (nothing was refused)', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.sign_in(u uuid) RETURNS text LANGUAGE sql AS
$f$ SELECT set_config('request.jwt.claim.sub', COALESCE(u::text, ''), true); SELECT set_config('request.jwt.claims', CASE WHEN u IS NULL THEN '' ELSE json_build_object('sub', u, 'role', 'authenticated')::text END, true); $f$;
CREATE FUNCTION pg_temp.msg(k text, extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS
$f$ SELECT jsonb_build_object('title','New order','body','Tuesday Night Jazz','kind','business.order_paid','dedupe_key',k,'data',jsonb_build_object('type','business.order_paid')) || extra $f$;
CREATE FUNCTION pg_temp.q(u uuid, k text, extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS
$f$ SELECT public.push_enqueue_v1('business', u, pg_temp.msg(k, extra)) $f$;
CREATE FUNCTION pg_temp.finish(l uuid, o text, only_platform text DEFAULT NULL, after integer DEFAULT NULL) RETURNS integer LANGUAGE sql AS
$f$ SELECT public.push_finish_jobs_v1(COALESCE(jsonb_agg(jsonb_build_object('job_id', id, 'lease_id', l, 'outcome', o, 'status', 200, 'reason', 'r', 'provider_id', 'p', 'retry_after', after)), '[]'))
    FROM public.push_jobs WHERE lease_id = l AND (only_platform IS NULL OR platform = only_platform) $f$;
CREATE FUNCTION pg_temp.kicks() RETURNS bigint LANGUAGE sql AS
$f$ SELECT count(*) FROM net.http_request_queue WHERE url LIKE '%/functions/v1/push-sender' $f$;
CREATE FUNCTION pg_temp.due() RETURNS void LANGUAGE sql AS
$f$ UPDATE public.push_jobs SET next_attempt_at = now() - interval '1 second', lease_until = NULL WHERE state = 'waiting' $f$;

SELECT '49310000-0000-4000-8000-0000000000a1'::uuid AS a, '49310000-0000-4000-8000-0000000000b1'::uuid AS b,
       repeat('ab', 32) AS ios, repeat('F1z:_-', 20) AS droid \gset
INSERT INTO auth.users (id, email, aud, role) VALUES (:'a', 'push-a@example.test', 'authenticated', 'authenticated'), (:'b', 'push-b@example.test', 'authenticated', 'authenticated');
DELETE FROM vault.secrets WHERE name IN ('supabase_url', 'service_role_key', 'mingla_push_fcm_service_account') OR name LIKE 'mingla\_push\_apns\_key\_%';
SELECT vault.create_secret('http://push.test', 'supabase_url'), vault.create_secret('svc', 'service_role_key'),
       vault.create_secret('apple-key', 'mingla_push_apns_key_TESTKEY001'), vault.create_secret('google-key', 'mingla_push_fcm_service_account');

-- P-1 who may touch what
SELECT pg_temp.ok((SELECT count(*) = 8 AND bool_and(c.relrowsecurity) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
  AND c.relname IN ('push_apps','push_test_people','push_devices','push_lookups','push_messages','push_jobs','push_sender_state','push_register_rate')), 'P-1 eight tables, all with row security');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated']) r, unnest(ARRAY['push_apps','push_test_people','push_devices','push_lookups','push_messages','push_jobs','push_sender_state','push_register_rate']) t,
  unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) v WHERE has_table_privilege(r, 'public.' || t, v)), 'P-1 no app user can read or write a push table');
SELECT pg_temp.ok(NOT has_table_privilege('service_role', 'public.push_devices', 'SELECT') AND NOT has_table_privilege('service_role', 'public.push_apps', 'UPDATE'), 'P-1 the server cannot read push addresses or flip the switch directly');
SELECT pg_temp.ok((SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  AND (p.proname LIKE 'push\_%\_v1' OR p.proname LIKE '%register\_push\_device') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')) = 'register_push_device,unregister_push_device', 'P-1 a signed-in person can only register and unregister');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'push\_%\_v1' OR p.proname LIKE '%register\_push\_device')
  AND ((p.proname <> 'unregister_push_device' AND has_function_privilege('anon', p.oid, 'EXECUTE')) OR (NOT p.prosecdef AND p.proname <> 'push_moment_stamp_v1') OR NOT ('search_path=""' = ANY (p.proconfig)))), 'P-1 a stranger can only take a phone off; every function pins its search path');

-- P-2 the switch
SELECT pg_temp.ok((SELECT bool_and(percent = 0) FROM public.push_apps) AND NOT EXISTS (SELECT 1 FROM public.push_test_people), 'P-2 ships switched off');
SELECT pg_temp.ok(pg_temp.q(:'a', 'off') = '{"route":"provider"}', 'P-2 off: old provider, nothing queued');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.push_messages), 'P-2 off: old provider, nothing queued (as stored)');
SELECT pg_temp.ok(public.push_sweep_v1() = '{"idle":true}', 'P-2 off: the sweep does nothing');
SELECT pg_temp.ok(pg_temp.kicks() = 0, 'P-2 off: the sweep does nothing (as stored)');
INSERT INTO public.push_test_people VALUES ('business', :'a');
SELECT pg_temp.ok(public.push_route_v1('business', :'a') = 'mingla' AND public.push_route_v1('consumer', :'a') = 'provider' AND public.push_route_v1('business', :'b') = 'provider'
  AND public.push_route_v1('nope', :'a') = 'provider', 'P-2 a test person moves in that app only');
UPDATE public.push_apps SET percent = 30 WHERE app = 'consumer';
SELECT pg_temp.ok((SELECT count(*) BETWEEN 520 AND 680 FROM (SELECT public.push_route_v1('consumer', md5(i::text)::uuid) r FROM generate_series(1, 2000) i) x WHERE r = 'mingla'), 'P-2 30 percent moves about 30 percent');
CREATE TEMP TABLE at30 AS SELECT md5(i::text)::uuid u FROM generate_series(1, 2000) i WHERE public.push_route_v1('consumer', md5(i::text)::uuid) = 'mingla';
UPDATE public.push_apps SET percent = 60 WHERE app = 'consumer';
SELECT pg_temp.ok((SELECT bool_and(public.push_route_v1('consumer', u) = 'mingla') FROM at30), 'P-2 raising the share never sends anyone back');
UPDATE public.push_apps SET percent = 100;
INSERT INTO public.push_test_people VALUES ('business', :'b');

-- P-3 phones
SELECT pg_temp.sign_in(NULL);
SELECT pg_temp.fails($$SELECT public.register_push_device('business','ios',repeat('ab',32),'granted')$$, 'PT401', 'P-3 signed out cannot register');
SELECT pg_temp.sign_in(:'a');
SELECT pg_temp.fails($$SELECT public.register_push_device('nope','ios',repeat('ab',32),'granted')$$, 'PT400', 'P-3 unknown app refused');
SELECT pg_temp.fails($$SELECT public.register_push_device('business','ios','not hex at all, much too odd to be real','granted')$$, 'PT400', 'P-3 malformed address refused');
SELECT pg_temp.fails($$SELECT public.register_push_device('business','ios',NULL,'granted')$$, 'PT400', 'P-3 missing address refused');
SELECT pg_temp.fails($$SELECT public.register_push_device('business',NULL,repeat('ab',32),NULL)$$, 'PT400', 'P-3 missing details refused');
SELECT public.register_push_device('business', 'ios', upper(:'ios'), 'granted', '1.3.2 (9)');
SELECT public.register_push_device('business', 'ios', :'ios', 'granted', '1.3.3 (1)');
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(app_build) = '1.3.3 (1)' AND min(user_id::text) = :'a' FROM public.push_devices), 'P-3 the same phone is one row whatever its letter case');
UPDATE public.push_register_rate SET calls = 60;
SELECT pg_temp.fails($$SELECT public.register_push_device('business','ios',repeat('ab',32),'granted')$$, 'PT429', 'P-3 a runaway phone is slowed down');
UPDATE public.push_register_rate SET window_started_at = now() - interval '11 minutes';
SELECT public.register_push_device('business', 'ios', lpad(to_hex(i), 64, '0'), 'granted') FROM generate_series(1, 30) i;
SELECT pg_temp.ok((SELECT count(*) = 25 FROM public.push_devices WHERE user_id = :'a') AND EXISTS (SELECT 1 FROM public.push_devices WHERE token = lpad(to_hex(30), 64, '0')), 'P-3 the 25 newest phones are kept');
DELETE FROM public.push_devices; DELETE FROM public.push_register_rate;

-- P-4 no phone known: ask the old provider first, then send
SELECT pg_temp.ok((pg_temp.q(:'a', 'k1') ? 'phones') = false, 'P-4 waits for the phones');
SELECT pg_temp.ok((SELECT state = 'lookup' FROM public.push_messages WHERE dedupe_key = 'k1'), 'P-4 waits for the phones (as stored)');
SELECT pg_temp.ok(pg_temp.kicks() = 1, 'P-4 the worker is woken at once');
SELECT pg_temp.ok((pg_temp.q(:'a', 'k1')->>'duplicate')::boolean, 'P-4 the same push asked twice is one push');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.push_messages), 'P-4 the same push asked twice is one push (as stored)');
SELECT pg_temp.ok(pg_temp.kicks() = 1, 'P-4 not woken twice within two seconds');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.push_claim_lookups_v1(20)) AND NOT EXISTS (SELECT 1 FROM public.push_claim_lookups_v1(20)), 'P-4 one worker asks, a second finds nothing');
SELECT public.push_save_lookup_v1('business', :'a', NULL, now());
SELECT pg_temp.ok((SELECT state = 'lookup' AND next_attempt_at > now() AND lease_until IS NULL FROM public.push_messages) AND NOT EXISTS (SELECT 1 FROM public.push_lookups), 'P-4 no answer is tried again, never read as no phone');
SELECT pg_temp.ok(public.push_save_lookup_v1('business', :'a', jsonb_build_array(jsonb_build_object('platform','ios','token',upper(:'ios')), jsonb_build_object('platform','ios','token',:'ios'),
  jsonb_build_object('platform','android','token',:'droid'), jsonb_build_object('platform','web','token',:'droid')), clock_timestamp()) = 2, 'P-4 two phones, two jobs, repeats and web ignored');
SELECT pg_temp.ok(pg_temp.q(:'a', 'k2')->>'phones' = '2', 'P-4 a fresh answer is reused');
UPDATE public.push_lookups SET checked_at = now() - interval '11 minutes';
SELECT pg_temp.ok(NOT pg_temp.q(:'a', 'k3') ? 'phones' AND pg_temp.q(:'a', 'k4', '{"purpose":"promo"}')->>'phones' = '2', 'P-4 an update asks again after 10 minutes, a promo after a day');
UPDATE public.push_messages SET lookup_attempts = 2 WHERE dedupe_key = 'k3';
SELECT pg_temp.ok(public.push_save_lookup_v1('business', :'a', NULL, now()) = 0, 'P-4 two failures still wait');
UPDATE public.push_messages SET lookup_attempts = 3 WHERE dedupe_key = 'k3';
SELECT pg_temp.ok(public.push_save_lookup_v1('business', :'a', NULL, now()) = 2, 'P-4 after three failures the known phones are used');

-- P-5 sending: priority, lease, accepted
UPDATE public.push_messages SET urgent = false WHERE dedupe_key <> 'k4';
CREATE TEMP TABLE c1 AS SELECT * FROM public.push_claim_jobs_v1(1);
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(m.dedupe_key) = 'k4' FROM c1 JOIN public.push_messages m ON m.id = c1.message_id), 'P-5 urgent pushes go first');
SELECT pg_temp.ok((SELECT apns_topic = 'com.sethogieva.minglabusiness' AND purpose = 'promo' AND content->>'title' = 'New order' AND expires_at > now() FROM c1), 'P-5 a job carries all the worker needs');
CREATE TEMP TABLE c2 AS SELECT * FROM public.push_claim_jobs_v1(500);
SELECT pg_temp.ok((SELECT count(*) = 7 FROM c2) AND NOT EXISTS (SELECT 1 FROM c1 JOIN c2 USING (job_id)), 'P-5 two workers never take the same job');
SELECT pg_temp.ok(pg_temp.finish(gen_random_uuid(), 'accepted') = 0 AND public.push_finish_jobs_v1((SELECT jsonb_agg(jsonb_build_object('job_id', job_id, 'lease_id', gen_random_uuid(), 'outcome', 'accepted')) FROM c2)) = 0, 'P-5 only the lease holder can finish a job');
SELECT pg_temp.ok(pg_temp.finish((SELECT lease_id FROM c1), 'accepted') = 1, 'P-5 accepted is recorded with the provider''s receipt');
SELECT pg_temp.ok((SELECT state = 'accepted' AND provider_id = 'p' FROM public.push_jobs WHERE id = (SELECT job_id FROM c1)), 'P-5 accepted is recorded with the provider''s receipt (as stored)');
SELECT pg_temp.fails($$SELECT public.push_finish_jobs_v1('[{"outcome":"maybe"}]')$$, 'invalid_push_outcome', 'P-5 an unknown answer is refused');

-- P-6 retry, then a dead worker
SELECT pg_temp.ok(pg_temp.finish((SELECT lease_id FROM c2 LIMIT 1), 'retry', NULL, 120) = 7, 'P-6 waits as long as the provider asked');
SELECT pg_temp.ok((SELECT bool_and(next_attempt_at = now() + interval '120 seconds' AND attempts = 1) FROM public.push_jobs WHERE state = 'waiting'), 'P-6 waits as long as the provider asked (as stored)');
SELECT pg_temp.due();
CREATE TEMP TABLE c3 AS SELECT * FROM public.push_claim_jobs_v1(500);
UPDATE public.push_jobs SET lease_until = now() - interval '1 second' WHERE state = 'waiting';
CREATE TEMP TABLE c4 AS SELECT * FROM public.push_claim_jobs_v1(500);
SELECT pg_temp.ok((SELECT count(*) = 7 FROM c4), 'P-6 jobs of a worker that died are taken again');
SELECT pg_temp.ok(pg_temp.finish((SELECT lease_id FROM c3 LIMIT 1), 'accepted') = 0, 'P-6 and the dead worker can no longer finish them');
UPDATE public.push_jobs SET attempts = 8 WHERE state = 'waiting' AND platform = 'android';
SELECT pg_temp.finish((SELECT lease_id FROM c4 LIMIT 1), 'retry');
SELECT pg_temp.ok((SELECT bool_and(state = 'refused') FROM public.push_jobs WHERE attempts = 8), 'P-6 gives up after eight tries');

-- P-7 our key refused
SELECT pg_temp.due();
CREATE TEMP TABLE c5 AS SELECT * FROM public.push_claim_jobs_v1(500);
SELECT pg_temp.finish((SELECT lease_id FROM c5 LIMIT 1), 'key_refused', 'ios');
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(gone_at IS NULL) FROM public.push_devices), 'P-7 a refused key removes nobody''s phone');
SELECT pg_temp.due();
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.push_claim_jobs_v1(500) x WHERE x.platform = 'ios'), 'P-7 iPhone pushes are held and no try is used up');
SELECT pg_temp.ok((SELECT max(attempts) = 3 FROM public.push_jobs WHERE state = 'waiting' AND platform = 'ios'), 'P-7 iPhone pushes are held and no try is used up (as stored)');
SELECT pg_temp.ok(public.push_health_v1()::text LIKE '%refused our key%', 'P-7 and we are told');
UPDATE public.push_sender_state SET ios_held_until = NULL, key_refused_at = NULL;

-- P-8 phone gone
SELECT pg_temp.due();
CREATE TEMP TABLE c6 AS SELECT * FROM public.push_claim_jobs_v1(500) x WHERE x.platform = 'ios';
SELECT pg_temp.finish((SELECT lease_id FROM c6 LIMIT 1), 'gone', 'ios');
SELECT pg_temp.ok((SELECT gone_reason = 'r' FROM public.push_devices WHERE platform = 'ios'), 'P-8 a phone Apple says is gone is removed');
SELECT pg_temp.ok(pg_temp.q(:'a', 'k5', '{"purpose":"promo"}')->>'phones' = '1', 'P-8 and gets nothing more');
SELECT public.push_save_lookup_v1('business', :'a', jsonb_build_array(jsonb_build_object('platform','ios','token',:'ios'), jsonb_build_object('platform','android','token',:'droid')), clock_timestamp());
SELECT pg_temp.ok((SELECT gone_at IS NOT NULL FROM public.push_devices WHERE platform = 'ios'), 'P-8 the old provider still listing it does not bring it back');
SELECT public.register_push_device('business', 'ios', :'ios', 'granted');
SELECT pg_temp.ok((SELECT gone_at IS NULL AND source = 'app' FROM public.push_devices WHERE platform = 'ios'), 'P-8 opening the app does');
SELECT pg_temp.q(:'a', 'k6');
CREATE TEMP TABLE c7 AS SELECT * FROM public.push_claim_jobs_v1(500) x WHERE x.platform = 'ios';
SELECT pg_sleep(0.01), public.register_push_device('business', 'ios', :'ios', 'granted');
SELECT pg_temp.finish((SELECT lease_id FROM c7 LIMIT 1), 'gone', 'ios');
SELECT pg_temp.ok((SELECT gone_at IS NULL FROM public.push_devices WHERE platform = 'ios'), 'P-8 a phone that registered while the answer travelled is kept');

-- P-9 the phone changes hands
DELETE FROM public.push_messages;
SELECT pg_temp.q(:'a', 'k7');
SELECT pg_temp.sign_in(:'b');
SELECT public.register_push_device('business', 'ios', :'ios', 'granted');
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(platform) = 'android' FROM public.push_claim_jobs_v1(500)), 'P-9 a waiting push does not follow the phone to its next person');
SELECT pg_temp.ok((SELECT state = 'moved' FROM public.push_jobs WHERE platform = 'ios'), 'P-9 and says why');
SELECT public.push_save_lookup_v1('business', :'a', jsonb_build_array(jsonb_build_object('platform','ios','token',:'ios')), clock_timestamp());
SELECT pg_temp.ok((SELECT user_id = :'b' FROM public.push_devices WHERE platform = 'ios'), 'P-9 a stale answer from the old provider cannot take it back');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.push_devices WHERE user_id = :'a'), 'P-9 a phone the old provider no longer lists is dropped');
SELECT pg_temp.sign_in(:'a');
SELECT public.unregister_push_device('business', 'ios', :'ios', :'a');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.push_devices), 'P-9 nobody can sign out someone else''s phone');
SELECT pg_temp.sign_in(:'b');
SELECT public.push_save_lookup_v1('business', :'b', '[]', clock_timestamp());
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.push_devices), 'P-9 a phone that told us itself outranks the old provider');
SELECT public.register_push_device('business', 'ios', :'ios', 'denied');
SELECT pg_temp.ok(pg_temp.q(:'b', 'k8')->>'phones' = '0', 'P-9 notifications switched off on the phone means no push');
SELECT pg_temp.ok((SELECT state = 'no_phone' FROM public.push_messages WHERE dedupe_key = 'k8'), 'P-9 notifications switched off on the phone means no push (as stored)');
SELECT pg_temp.sign_in(NULL);
SET LOCAL ROLE anon;
SELECT public.unregister_push_device('business', 'ios', upper(:'ios'), :'b');
RESET ROLE;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.push_devices), 'P-9 signing out removes the phone, even after the session is gone');

-- P-9b the sign-in behind a phone ends somewhere else
CREATE TABLE IF NOT EXISTS auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL);
SET LOCAL session_replication_role = replica;
INSERT INTO auth.sessions (id, user_id) VALUES ('49310000-0000-4000-8000-0000000000e1', :'b');
SET LOCAL session_replication_role = origin;
SELECT set_config('request.jwt.claim.sub', :'b', true), set_config('request.jwt.claims', json_build_object('sub', :'b', 'role', 'authenticated', 'session_id', '49310000-0000-4000-8000-0000000000e1')::text, true);
SELECT public.register_push_device('business', 'ios', :'ios', 'granted');
SELECT pg_temp.ok(pg_temp.q(:'b', 'k9a')->>'phones' = '1', 'P-9b signed in: the phone hears');
SET LOCAL session_replication_role = replica;
DELETE FROM auth.sessions WHERE id = '49310000-0000-4000-8000-0000000000e1';
SET LOCAL session_replication_role = origin;
SELECT pg_temp.ok(pg_temp.q(:'b', 'k9b')->>'phones' = '0', 'P-9b signed out everywhere: that phone hears nothing more');
DELETE FROM public.push_devices;
SELECT pg_temp.sign_in(:'b');

-- P-10 stale pushes, content, pictures
SELECT public.register_push_device('business', 'ios', :'ios', 'granted');
SELECT pg_temp.q(:'b', 'k9');
UPDATE public.push_messages SET expires_at = now() - interval '1 second' WHERE dedupe_key = 'k9';
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.push_claim_jobs_v1(500)), 'P-10 a stale push is dropped, not sent late');
SELECT pg_temp.ok((SELECT j.state = 'expired' FROM public.push_jobs j JOIN public.push_messages m ON m.id = j.message_id WHERE m.dedupe_key = 'k9'), 'P-10 a stale push is dropped, not sent late (as stored)');
SELECT pg_temp.fails(format('SELECT pg_temp.q(%L, ''k10'', ''{"title":" "}'')', :'b'), 'PT400', 'P-10 a push without words is refused');
SELECT pg_temp.fails(format('SELECT pg_temp.q(%L, ''k10'', ''{"purpose":"other"}'')', :'b'), '23514', 'P-10 it must be an update or a promo');
INSERT INTO public.profiles (id, email, avatar_url) VALUES (:'a', 'push-a@example.test', 'https://x.test/a.jpg') ON CONFLICT (id) DO UPDATE SET avatar_url = EXCLUDED.avatar_url;
SELECT pg_temp.ok(public.push_picture_v1(jsonb_build_object('of','person','id',:'a')) = 'https://x.test/a.jpg', 'P-10 a person''s photo');
UPDATE public.profiles SET avatar_url = 'http://x.test/a.jpg' WHERE id = :'a';
SELECT pg_temp.ok(public.push_picture_v1(jsonb_build_object('of','person','id',:'a')) IS NULL AND public.push_picture_v1('{"of":"event","id":"junk"}') IS NULL AND public.push_picture_v1(NULL) IS NULL
  AND public.push_picture_v1(jsonb_build_object('of','event','id',gen_random_uuid())) IS NULL AND public.push_picture_v1(jsonb_build_object('of','brand','id',gen_random_uuid())) IS NULL, 'P-10 no safe picture means no picture, never an error');
-- An invitation carries the event's web names, so an unlisted event opens; nothing else gets them.
SET LOCAL session_replication_role = replica;
INSERT INTO public.brands (id, account_id, name, slug, default_currency, pricing_currency, payment_provider)
  VALUES ('49310000-0000-4000-8000-0000000000b1', gen_random_uuid(), 'Push brand', 'push-brand-4931', 'USD', 'USD', 'stripe');
INSERT INTO public.events (id, brand_id, title, slug, event_type, status, visibility, timezone, currency, created_by)
  VALUES ('49310000-0000-4000-8000-0000000000e1', '49310000-0000-4000-8000-0000000000b1', 'Night', 'push-night-4931', 'event', 'live', 'hidden', 'UTC', 'USD', gen_random_uuid());
SET LOCAL session_replication_role = origin;
SELECT pg_temp.q(:'b', 'inv', '{"kind":"offering_invitation","data":{"eventId":"49310000-0000-4000-8000-0000000000e1"}}'),
       pg_temp.q(:'b', 'inv2', '{"kind":"offering_invitation","data":{"eventId":"junk"}}'),
       pg_temp.q(:'b', 'inv3', '{"kind":"other_kind","data":{"eventId":"49310000-0000-4000-8000-0000000000e1"}}');
SELECT pg_temp.ok((SELECT jsonb_object_agg(dedupe_key, content->'data') FROM public.push_messages WHERE dedupe_key LIKE 'inv%')
  = '{"inv":{"eventId":"49310000-0000-4000-8000-0000000000e1","brand_slug":"push-brand-4931","event_slug":"push-night-4931"},"inv2":{"eventId":"junk"},"inv3":{"eventId":"49310000-0000-4000-8000-0000000000e1"}}', 'P-10 an invitation opens an unlisted event');
SELECT pg_temp.ok(public.push_keys_v1() = '{"apns_key_id":"TESTKEY001","apns_key":"apple-key","fcm_account":"google-key"}', 'P-10 keys come from Vault');

-- P-11 the sweep and the alerts
DELETE FROM net.http_request_queue; DELETE FROM public.push_messages;
UPDATE public.push_sender_state SET kicked_at = NULL, alert_kicked_at = NULL;
SELECT pg_temp.q(:'b', 'k11');
DELETE FROM net.http_request_queue;
UPDATE public.push_sender_state SET kicked_at = now() - interval '1 minute';
SELECT pg_temp.ok(public.push_sweep_v1()->>'kicked' = 'true', 'P-11 a push whose wake-up was lost goes out within a minute');
SELECT pg_temp.ok(pg_temp.kicks() = 1, 'P-11 a push whose wake-up was lost goes out within a minute (as stored)');
UPDATE public.push_jobs SET next_attempt_at = now() - interval '11 minutes';
UPDATE public.push_sender_state SET alert_kicked_at = NULL;
SELECT pg_temp.ok(public.push_sweep_v1()->>'health' = 'true', 'P-11 stuck pushes raise an alert');
SELECT pg_temp.ok(jsonb_array_length(public.push_claim_alert_v1()) = 1 AND public.push_claim_alert_v1() = '[]', 'P-11 one email, not one every ten minutes');
SELECT public.push_release_alert_v1();
SELECT pg_temp.ok(jsonb_array_length(public.push_claim_alert_v1()) = 1, 'P-11 an email that failed is offered again');
UPDATE public.push_sender_state SET alert_at = now() - interval '7 hours';
SELECT pg_temp.ok(jsonb_array_length(public.push_claim_alert_v1()) = 1, 'P-11 still broken after six hours: told again');
UPDATE public.push_messages SET created_at = now() - interval '31 days';
UPDATE public.push_sender_state SET alert_kicked_at = NULL;
SELECT pg_temp.ok(public.push_sweep_v1()->>'deleted' = '1', 'P-11 old pushes are cleared after 30 days');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.push_jobs), 'P-11 old pushes are cleared after 30 days (as stored)');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM cron.job WHERE jobname = 'issue_4931_push_sweep' AND schedule = '* * * * *') AND EXISTS (SELECT 1 FROM public.ops_cron_registry WHERE jobname = 'issue_4931_push_sweep' AND NOT money), 'P-11 the job and its registry row');

-- P-13 one switch per new moment
INSERT INTO public.push_moments (moment, about) VALUES ('test_moment', 'x');
SELECT pg_temp.ok(NOT public.push_moment_on_v1('test_moment', :'a') AND NOT public.push_moment_live_v1('test_moment') AND NOT public.push_moment_on_v1('no_such', :'a'), 'P-13 a new moment starts off');
INSERT INTO public.push_moment_testers VALUES (:'a');
SELECT pg_temp.ok(public.push_moment_on_v1('test_moment', :'a', now() - interval '1 day') AND NOT public.push_moment_on_v1('test_moment', :'b') AND public.push_moment_live_v1('test_moment'), 'P-13 a tester sees it, nobody else');
UPDATE public.push_moments SET enabled = true WHERE moment = 'test_moment';
SELECT pg_temp.ok(public.push_moment_on_v1('test_moment', :'b') AND public.push_moment_on_v1('test_moment', :'b', now()) AND NOT public.push_moment_on_v1('test_moment', :'b', now() - interval '1 second'), 'P-13 on: everyone, but nothing from before the switch');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated']) r, unnest(ARRAY['push_moments','push_moment_testers']) t, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) v WHERE has_table_privilege(r, 'public.' || t, v)), 'P-13 no app user can read or flip a switch');

-- P-12 deleting an account leaves nothing
SELECT pg_temp.q(:'b', 'k12');
DELETE FROM public.profiles WHERE id IN (:'a', :'b');
DELETE FROM auth.users WHERE id IN (:'a', :'b');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.push_devices) AND NOT EXISTS (SELECT 1 FROM public.push_messages) AND NOT EXISTS (SELECT 1 FROM public.push_lookups) AND NOT EXISTS (SELECT 1 FROM public.push_test_people), 'P-12 deleting an account removes its phones and pushes');
ROLLBACK;
SELECT 'issue_4931_push_sender: PASS' AS result;
