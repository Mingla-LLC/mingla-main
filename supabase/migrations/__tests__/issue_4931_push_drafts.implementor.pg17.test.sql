-- issue #4931: test unsaved words, delete a draft, who is still waiting (20290321064931).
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
CREATE TEMP TABLE who (label text PRIMARY KEY, id uuid);
INSERT INTO who SELECT l, md5('4931-pd-' || l)::uuid FROM unnest(ARRAY['ada','ann','ben','eve']) l;
CREATE FUNCTION pg_temp.u(l text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM who WHERE label = l $f$;
SELECT md5('4931-pd-b1')::uuid AS b1 \gset
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role) SELECT id, 'pd-' || label || '@example.test', 'authenticated', 'authenticated' FROM who;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('pd-ada@example.test', 'owner', 'active', now());
INSERT INTO public.creator_accounts (id, email) SELECT id, 'pd-' || label || '@example.test' FROM who WHERE label <> 'eve' ON CONFLICT DO NOTHING;
INSERT INTO public.brands (id, account_id, name, slug) VALUES (:'b1', pg_temp.u('ann'), 'Lantern Room', 'pd-lantern');
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at) SELECT :'b1', pg_temp.u(l), 'brand_admin', now(), now() FROM unnest(ARRAY['ann', 'ben']) l;
-- A push goes to everyone there is, so whoever another suite left behind steps aside until the rollback.
DELETE FROM public.brand_team_members WHERE user_id NOT IN (SELECT id FROM who);
DELETE FROM public.profiles WHERE id NOT IN (SELECT id FROM who);
SET LOCAL session_replication_role = origin;
DELETE FROM public.notification_outbox;
SELECT pg_temp.sign_in(pg_temp.u('ada'));
CREATE FUNCTION pg_temp.words(p jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $f$ SELECT '{"title": "Payments moved", "body": "See the new page.", "audience": "both", "importance": "important", "todo": "Check your bank.", "button": "See it", "explorer_target": "tickets", "host_target": "home"}'::jsonb || p $f$;

-- PD-1 test the words on the screen: the same message a saved push would send, and nothing saved
SELECT count(*) AS pushes FROM public.admin_push_campaigns \gset
SELECT pg_temp.eq(public.admin_push_test_v1(pg_temp.words())::text, '{"queued": 2}', 'PD-1 one to each app');
SELECT pg_temp.eq((SELECT count(*)::text FROM public.admin_push_campaigns), :'pushes', 'PD-1 nothing saved');
SELECT pg_temp.ok((SELECT bool_and(user_id = pg_temp.u('ada') AND payload->>'test' = 'true' AND payload->>'title' = 'Test: Payments moved' AND payload->>'todo' = 'Check your bank.' AND payload->>'button' = 'See it'
  AND NOT payload ? 'also_email' AND NOT payload ? 'push_id') FROM public.notification_outbox), 'PD-1 only to the person writing, marked as a test, never by email, counted nowhere');
CREATE TEMP TABLE unsaved AS SELECT category_key, payload FROM public.notification_outbox;
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_push_test_v1(pg_temp.words(''{"title": "Other"}''))'), 'P0001 test_rate_limited', 'PD-1 once a minute, whatever the words are');
SELECT public.admin_push_save_v1(NULL, NULL, pg_temp.words()) AS p \gset
SELECT (:'p'::jsonb->>'id') AS id \gset
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.issue_4383_push_test_to_me(%L)', :'id')), 'P0001 test_rate_limited', 'PD-1 the limit is shared with a saved push');
DELETE FROM public.notification_outbox;
SELECT public.issue_4383_push_test_to_me(:'id') \g /dev/null
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(o.payload - 'push_id' = u.payload) FROM public.notification_outbox o JOIN unsaved u USING (category_key)), 'PD-1 word for word what the saved one sends');
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_push_test_v1(pg_temp.words(%L))', c)), '22023 ' || want, 'PD-1 ' || want) FROM (VALUES
  (jsonb_build_object('title', repeat('x', 66)), 'invalid_title'), ('{"body": ""}', 'invalid_body'), (jsonb_build_object('todo', repeat('x', 501)), 'invalid_todo'), (jsonb_build_object('button', repeat('x', 25)), 'invalid_button'),
  ('{"audience": "all"}', 'invalid_audience'), ('{"importance": "urgent"}', 'invalid_importance'), ('{"host_target": "team"}', 'invalid_destination'), ('{"also_email": true}', 'invalid_push'), ('{"scheduled_for": null}', 'invalid_push')) v(c, want);
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_push_test_v1(pg_temp.words(''{"host_target": "payments"}''))'), '22023 test_needs_a_brand', 'PD-1 a brand page needs a brand');

-- PD-2 delete a draft and put it back
SELECT revision AS rev FROM public.admin_push_campaigns WHERE id = :'id' \gset
SELECT pg_temp.eq(public.admin_push_draft_delete_v1(:'id', true)->>'id', :'id', 'PD-2 deleting answers the push');
SELECT pg_temp.ok(NOT (public.admin_push_schedule_v1()->'drafts') @> jsonb_build_array(jsonb_build_object('id', :'id')) AND NOT public.issue_4383_push_list()::text LIKE '%' || :'id' || '%', 'PD-2 it leaves every list at once');
SELECT pg_temp.eq(pg_temp.err(format(q, :'id')), 'P0002 not_found', 'PD-2 not_found: ' || q) FROM unnest(ARRAY['SELECT public.admin_push_save_v1(%L, 1, ''{"title": "x"}'')', 'SELECT public.issue_4383_push_send_now(%L, 1)', 'SELECT public.issue_4383_push_test_to_me(%L)']) q;
SELECT public.admin_push_draft_delete_v1(:'id', true) \g /dev/null
SELECT pg_temp.eq(public.admin_push_draft_delete_v1(:'id', false)->>'title', 'Payments moved', 'PD-2 put back');
SELECT public.admin_push_draft_delete_v1(:'id', false) \g /dev/null
SELECT pg_temp.ok((public.admin_push_schedule_v1()->'drafts') @> jsonb_build_array(jsonb_build_object('id', :'id', 'revision', :rev, 'body', 'See the new page.')), 'PD-2 same words, same revision, back in the list');
SELECT pg_temp.eq((SELECT string_agg(action, ',' ORDER BY action) FROM public.community_audit_log WHERE entity_id = :'id' AND action IN ('delete_push', 'restore_push')), 'delete_push,restore_push', 'PD-2 the log has one of each, though each was asked twice');
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_push_draft_delete_v1(%L, true)', gen_random_uuid())), 'P0002 not_found', 'PD-2 no such push');
SELECT public.admin_push_draft_delete_v1(:'id', true) \g /dev/null
UPDATE public.admin_push_campaigns SET deleted_at = now() - interval '29 days' WHERE id = :'id';
SELECT private.custom_alerts_tidy_v1() \g /dev/null
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.admin_push_campaigns WHERE id = :'id'), 'PD-2 kept for 30 days');
SELECT pg_temp.ok(private.custom_alerts_tidy_v1(now() + interval '2 days') IS NOT NULL, 'PD-2 the tidy-up runs');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.admin_push_campaigns WHERE id = :'id'), 'PD-2 then gone');

-- PD-3 who a push that is going out still has to reach
SELECT public.admin_push_save_v1(NULL, NULL, pg_temp.words('{"audience": "hosts", "also_email": false}')) AS p \gset
SELECT (:'p'::jsonb->>'id') AS id \gset
SELECT public.issue_4383_push_send_now(:'id', 1) \g /dev/null
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_push_draft_delete_v1(%L, true)', :'id')), 'PT409 not_a_draft', 'PD-3 a push that went out is not a draft');
CREATE FUNCTION pg_temp.row(p uuid) RETURNS jsonb LANGUAGE sql AS $f$ SELECT x FROM jsonb_array_elements(public.admin_push_schedule_v1()->'pushes') x WHERE x->>'id' = p::text $f$;
SELECT pg_temp.eq(pg_temp.row(:'id')->>'status' || ' ' || (pg_temp.row(:'id')->>'waiting') || ' of ' || (pg_temp.row(:'id')->>'audience_count'), 'sending 2 of 2', 'PD-3 two hosts, none reached yet');
UPDATE public.notification_outbox SET status = 'done', processed_at = now() WHERE user_id = pg_temp.u('ann') AND payload->>'test' IS NULL;
SELECT pg_temp.eq(pg_temp.row(:'id')->>'waiting', '1', 'PD-3 one reached');
SELECT pg_temp.eq(pg_temp.row(:'id')->>'waiting', (SELECT i->>'waiting' FROM jsonb_array_elements(public.admin_push_sent_v1()->'items') i WHERE i->>'id' = :'id'), 'PD-3 the same number as in Sent');
SELECT public.admin_push_save_v1(NULL, NULL, pg_temp.words(jsonb_build_object('scheduled_for', to_char(now() + interval '2 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'timezone', 'UTC'))) AS p \gset
SELECT pg_temp.ok((SELECT bool_and(x->'waiting' = 'null') AND count(*) > 0 FROM jsonb_array_elements(public.admin_push_schedule_v1()->'pushes') x WHERE x->>'status' <> 'sending'), 'PD-3 null for any other');
SELECT pg_temp.eq(public.admin_push_schedule_v1()->>'push_ready', 'true', 'PD-3 Admin may use all three');

-- PD-4 only the team
SELECT pg_temp.sign_in(pg_temp.u('ann'));
SELECT pg_temp.eq(pg_temp.err(q), '42501 not_authorized', 'PD-4 refused: ' || q) FROM unnest(ARRAY['SELECT public.admin_push_test_v1(pg_temp.words())', 'SELECT public.admin_push_draft_delete_v1(gen_random_uuid(), true)']) q;
SELECT pg_temp.ok(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('service_role', f, 'EXECUTE') AND has_function_privilege('authenticated', f, 'EXECUTE'), 'PD-4 ' || f)
  FROM unnest(ARRAY['public.admin_push_test_v1(jsonb)', 'public.admin_push_draft_delete_v1(uuid,boolean)']) f;
ROLLBACK;
