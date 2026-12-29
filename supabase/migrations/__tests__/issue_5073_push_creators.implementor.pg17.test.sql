-- MINGLA-INVARIANT: I-5073-CREATORS-COUNT-IS-SEND | issue #5073 | The number of creators and Locals Admin shows and the people a push to them goes to come from one rule, private.push_creators_v1.
-- MINGLA-INVARIANT: I-5073-AUDIENCE-IS-NAMED | issue #5073 | Every place that reads a push's audience names the ones it means; a push for creators never goes to every host or every explorer.
-- issue #5073: a push for creators and Mingla Locals only (20290411005073).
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

-- One person for each way in and each way out. `wanted` is who a creators push must reach.
CREATE TEMP TABLE who (label text PRIMARY KEY, id uuid, explorer boolean, mode boolean, verification text, host text, local text, wanted boolean);
INSERT INTO who SELECT l, md5('5073-' || l)::uuid, e, m, v, h, s, w FROM (VALUES
  ('admin',              true,  NULL::boolean, NULL,         'live',    NULL,     false),
  ('c-verified',         true,  true,          'verified',   'live',    NULL,     true),
  ('c-review',           true,  true,          'review',     'live',    NULL,     true),
  ('c-needs-more',       true,  true,          'needs_more', 'live',    NULL,     true),
  ('c-incomplete',       true,  true,          'incomplete', 'live',    NULL,     true),
  ('c-no-host-account',  true,  true,          'verified',   NULL,      NULL,     true),
  ('c-and-local',        true,  true,          'verified',   'live',    'active', true),
  ('local',              true,  NULL,          NULL,         NULL,      'active', true),
  ('declined-but-local', true,  true,          'declined',   'live',    'active', true),
  ('x-declined',         true,  true,          'declined',   'live',    NULL,     false),
  ('x-suspended',        true,  true,          'suspended',  'live',    NULL,     false),
  ('x-mode-off',         true,  false,         'verified',   'live',    NULL,     false),
  ('x-deleted',          true,  true,          'verified',   'deleted', NULL,     false),
  ('x-local-paused',     true,  NULL,          NULL,         NULL,      'paused', false),
  ('x-local-ended',      true,  NULL,          NULL,         NULL,      'ended',  false),
  ('x-not-an-explorer',  false, true,          'verified',   'live',    'active', false),
  ('explorer',           true,  NULL,          NULL,         NULL,      NULL,     false),
  ('host',               false, NULL,          NULL,         'live',    NULL,     false)) v(l, e, m, v, h, s, w);
CREATE FUNCTION pg_temp.u(l text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM who WHERE label = l $f$;
SELECT md5('5073-brand')::uuid AS b \gset

SET LOCAL session_replication_role = replica;
-- A push goes to everyone there is, so whoever another suite left behind steps aside until the rollback.
DELETE FROM public.creator_profiles;
DELETE FROM public.locals;
DELETE FROM public.brand_team_members;
DELETE FROM public.profiles;
DELETE FROM public.notification_outbox;
DELETE FROM public.admin_push_campaigns;
INSERT INTO auth.users (id, email, aud, role) SELECT id, '5073-' || label || '@example.test', 'authenticated', 'authenticated' FROM who;
INSERT INTO public.profiles (id) SELECT id FROM who WHERE explorer;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('5073-admin@example.test', 'owner', 'active', now());
INSERT INTO public.creator_accounts (id, email, deleted_at) SELECT id, '5073-' || label || '@example.test', CASE WHEN host = 'deleted' THEN now() END FROM who WHERE host IS NOT NULL;
INSERT INTO public.creator_profiles (creator_account_id, mode_enabled, display_name, verification) SELECT id, mode, 'Demo creator', verification FROM who WHERE mode IS NOT NULL;
INSERT INTO public.locals (user_id, city_id, status, ends_on, agreement_version) SELECT id, md5('5073-city')::uuid, local, CASE WHEN local = 'ended' THEN current_date END, 'v1' FROM who WHERE local IS NOT NULL;
INSERT INTO public.brands (id, account_id, name, slug) VALUES (:'b', pg_temp.u('host'), 'Harmattan Club', '5073-harmattan');
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at) SELECT :'b', id, 'brand_admin', now(), now() FROM who WHERE label IN ('host', 'c-verified');
-- A login that is gone: an explorer row with no user behind it is nobody.
INSERT INTO public.profiles (id) VALUES (md5('5073-gone')::uuid);
INSERT INTO public.creator_profiles (creator_account_id, mode_enabled, display_name, verification) VALUES (md5('5073-gone')::uuid, true, 'Demo creator', 'verified');
SET LOCAL session_replication_role = origin;

SELECT pg_temp.sign_in(pg_temp.u('admin'));
CREATE FUNCTION pg_temp.push(p jsonb) RETURNS jsonb LANGUAGE sql AS $f$ SELECT public.admin_push_save_v1(NULL, NULL, '{"title": "New gigs", "body": "Have a look.", "audience": "creators"}'::jsonb || p) $f$;
CREATE FUNCTION pg_temp.send(p uuid) RETURNS jsonb LANGUAGE sql AS $f$
  UPDATE public.admin_push_campaigns SET fired_at = fired_at - interval '1 hour' WHERE fired_at > now() - interval '2 minutes';
  SELECT public.issue_4383_push_send_now(p, (SELECT revision FROM public.admin_push_campaigns WHERE id = p)) $f$;
-- "category=label" for every row a push put in the queue, repeats included.
CREATE FUNCTION pg_temp.got(p uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(o.category_key || '=' || w.label, ',' ORDER BY o.category_key, w.label) FROM public.notification_outbox o JOIN who w ON w.id = o.user_id WHERE o.payload->>'push_id' = p::text $f$;

-- C-1 who gets it
SELECT pg_temp.push('{"explorer_target": "profile"}')->>'id' AS p \gset
SELECT pg_temp.send(:'p') \g /dev/null
SELECT pg_temp.eq(pg_temp.got(:'p'), (SELECT string_agg('mingla_updates=' || label, ',' ORDER BY label) FROM who WHERE wanted), 'C-1 creators and active Locals, each once, and nobody else');
SELECT pg_temp.eq((SELECT count(*)::text FROM public.notification_outbox WHERE payload->>'push_id' = :'p' AND user_id = pg_temp.u('c-and-local')), '1', 'C-1 someone who is both gets one');
SELECT pg_temp.ok((SELECT bool_and(payload->>'deep_link' = 'mingla://profile' AND NOT payload ? 'also_email') FROM public.notification_outbox WHERE payload->>'push_id' = :'p'), 'C-1 it opens the Explorer app, and nobody is emailed');

-- C-2 the number shown is the number sent, everywhere it is shown
SELECT public.issue_4383_push_preview() AS n \gset
SELECT pg_temp.eq(:'n'::jsonb->>'creators', (SELECT count(*)::text FROM who WHERE wanted), 'C-2 the count');
SELECT pg_temp.eq((SELECT audience_count::text FROM public.admin_push_campaigns WHERE id = :'p'), :'n'::jsonb->>'creators', 'C-2 is the number that went');
SELECT pg_temp.push(jsonb_build_object('title', 'Later', 'scheduled_for', now() + interval '1 hour'))->>'id' AS later \gset
SELECT pg_temp.push(jsonb_build_object('title', 'Later both', 'audience', 'both', 'scheduled_for', now() + interval '2 hours')) \g /dev/null
SELECT pg_temp.push(jsonb_build_object('title', 'Later hosts', 'audience', 'hosts', 'scheduled_for', now() + interval '3 hours')) \g /dev/null
SELECT pg_temp.push(jsonb_build_object('title', 'Later explorers', 'audience', 'explorers', 'scheduled_for', now() + interval '4 hours')) \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(x->>'audience' || '=' || (x->>'people'), ',' ORDER BY x->>'audience') FROM jsonb_array_elements(public.admin_push_schedule_v1()->'pushes') x WHERE x->>'title' LIKE 'Later%'),
  format('both=%s,creators=%s,explorers=%s,hosts=%s', (:'n'::jsonb->>'hosts')::int + (:'n'::jsonb->>'explorers')::int, :'n'::jsonb->>'creators', :'n'::jsonb->>'explorers', :'n'::jsonb->>'hosts'), 'C-2 the schedule counts creators for creators, and the others as before');
UPDATE public.admin_push_campaigns SET scheduled_for = now() - interval '1 second' WHERE id = :'later';
SELECT public.issue_4383_fire_due_communications() \g /dev/null
SELECT pg_temp.eq(pg_temp.got(:'later'), pg_temp.got(:'p'), 'C-2 one that was scheduled goes to the same people');

-- C-3 Hosts, Explorers and Both are what they were
SELECT pg_temp.eq((:'n'::jsonb - 'creators')::text, jsonb_build_object('hosts', 2, 'explorers', (SELECT count(*) FROM who WHERE explorer), 'both', (SELECT count(*) + 1 FROM who WHERE explorer))::text, 'C-3 the three counts');
SELECT pg_temp.push('{"audience": "hosts"}')->>'id' AS h, pg_temp.push('{"audience": "explorers"}')->>'id' AS e, pg_temp.push('{"audience": "both"}')->>'id' AS t \gset
SELECT pg_temp.send(:'h') \g /dev/null
SELECT pg_temp.send(:'e') \g /dev/null
SELECT pg_temp.send(:'t') \g /dev/null
SELECT pg_temp.eq(pg_temp.got(:'h'), 'business.mingla_update=c-verified,business.mingla_update=host', 'C-3 Hosts');
SELECT pg_temp.eq(pg_temp.got(:'e'), (SELECT string_agg('mingla_updates=' || label, ',' ORDER BY label) FROM who WHERE explorer), 'C-3 Explorers');
SELECT pg_temp.eq(pg_temp.got(:'t'), pg_temp.got(:'h') || ',' || pg_temp.got(:'e'), 'C-3 Both is the two together');

-- C-4 Sent: under Explorers and Everyone, never under Hosts
CREATE FUNCTION pg_temp.sent(a text) RETURNS text LANGUAGE sql AS $f$ SELECT string_agg(DISTINCT i->>'audience', ',' ORDER BY i->>'audience') FROM jsonb_array_elements(public.admin_push_sent_v1(p_audience => a)->'items') i $f$;
SELECT pg_temp.eq(concat_ws(' | ', pg_temp.sent(NULL), pg_temp.sent('explorers'), pg_temp.sent('hosts')), 'both,creators,explorers,hosts | both,creators,explorers | both,hosts', 'C-4 where a sent one is listed');
SELECT pg_temp.eq(jsonb_array_length(public.admin_push_sent_v1(p_audience => 'explorers', p_search => 'nothing has this')->'items')::text, '0', 'C-4 and the search still applies to it');

-- C-5 Test to me goes to the Explorer app and needs no brand
DELETE FROM public.notification_outbox;
SELECT pg_temp.eq(public.admin_push_test_v1('{"title": "New gigs", "body": "Have a look.", "audience": "creators", "explorer_target": "explore", "host_target": "payments", "importance": "news"}')->>'queued', '1', 'C-5 one test');
SELECT pg_temp.eq((SELECT string_agg(category_key || ' ' || (payload->>'deep_link') || ' ' || (user_id = pg_temp.u('admin')), ',') FROM public.notification_outbox), 'mingla_updates mingla://home true', 'C-5 to the person testing, in the Explorer app');
DELETE FROM public.notification_outbox;
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.issue_4383_push_test_to_me(%L)', pg_temp.push(jsonb_build_object('audience', a, 'host_target', 'payments'))->>'id')), want, 'C-5 a saved one, for ' || a)
  FROM (VALUES ('hosts', '22023 test_needs_a_brand'), ('both', '22023 test_needs_a_brand'), ('creators', 'ok')) v(a, want);

-- C-6 an audience there isn't is refused, by the functions and by the table
SELECT pg_temp.eq(pg_temp.err(format('SELECT pg_temp.push(%L)', jsonb_build_object('audience', a))), '22023 invalid_audience', 'C-6 refused: ' || COALESCE(a, 'none')) FROM unnest(ARRAY['creator', 'locals', 'all', 'Creators', '', NULL]) a;
SELECT pg_temp.eq(split_part(pg_temp.err('INSERT INTO public.admin_push_campaigns (title, body, audience) VALUES (''a'', ''b'', ''locals'')'), ' ', 1), '23514', 'C-6 the table refuses it too');
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_push_sent_v1(p_audience => ''everyone'')'), '22023 invalid_audience', 'C-6 and Sent');
SELECT pg_temp.eq(public.issue_4383_push_save(NULL, 'Hi', 'There', 'creators', 'explore', 'home', NULL, 'UTC', NULL)->>'audience', 'creators', 'C-6 the older save takes it as well');

-- C-7 who may run what
SELECT pg_temp.ok(NOT has_function_privilege(r, 'private.push_creators_v1()', 'EXECUTE'), 'C-7 closed to ' || r) FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r;
SELECT pg_temp.eq((SELECT string_agg(f || ' ' || has_function_privilege('anon', f, 'EXECUTE') || ' ' || has_function_privilege('authenticated', f, 'EXECUTE') || ' ' || has_function_privilege('service_role', f, 'EXECUTE'), '; ' ORDER BY n) FROM unnest(ARRAY[
    'public.issue_4383_push_preview()', 'public.issue_4383_fire_push_internal(uuid)', 'private.push_valid_v1(public.admin_push_campaigns)', 'private.push_test_queue_v1(public.admin_push_campaigns,uuid)']) WITH ORDINALITY x(f, n)),
  'public.issue_4383_push_preview() false true true; public.issue_4383_fire_push_internal(uuid) false false true; private.push_valid_v1(public.admin_push_campaigns) false false false; private.push_test_queue_v1(public.admin_push_campaigns,uuid) false false false', 'C-7 the others keep the access they had');
SELECT pg_temp.sign_in(pg_temp.u('c-verified'));
SELECT pg_temp.eq(pg_temp.err('SELECT public.issue_4383_push_preview()'), '42501 not_authorized', 'C-7 a creator cannot read the counts');
ROLLBACK;
