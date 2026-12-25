-- MINGLA-INVARIANT: I-4931-STOP-LEAVES-OUT | issue #4931 | Stopping a push leaves out everyone it has not reached, including someone it was failing for at that moment, and Retry never brings them back.
-- MINGLA-INVARIANT: I-4931-EMAIL-ONLY-WHEN-ASKED | issue #4931 | A push reaches a host by email only when the team asked for it and the host has not said no to announcements or updates.
-- issue #4931: pushes on Admin's Push page (20290321034931, 20290321044931).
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
INSERT INTO who SELECT l, md5('4931-pu-' || l)::uuid FROM unnest(ARRAY['ada','ann','ben','cat','eve']) l;
CREATE FUNCTION pg_temp.u(l text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM who WHERE label = l $f$;
SELECT md5('4931-pu-b1')::uuid AS b1, md5('4931-pu-b2')::uuid AS b2 \gset
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role) SELECT id, 'pu-' || label || '@example.test', 'authenticated', 'authenticated' FROM who;
INSERT INTO public.profiles (id) SELECT id FROM who WHERE label = 'eve' ON CONFLICT DO NOTHING;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('pu-ada@example.test', 'owner', 'active', now());
INSERT INTO public.creator_accounts (id, email, default_brand_id) SELECT id, 'pu-' || label || '@example.test', CASE WHEN label = 'ben' THEN :'b2'::uuid END FROM who WHERE label <> 'eve' ON CONFLICT (id) DO UPDATE SET default_brand_id = EXCLUDED.default_brand_id;
INSERT INTO public.brands (id, account_id, name, slug) VALUES (:'b1', pg_temp.u('ann'), 'Harmattan Club', 'pu-harmattan'), (:'b2', pg_temp.u('ben'), 'Lantern Room', 'pu-lantern');
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at)
SELECT b, pg_temp.u(l), 'brand_admin', now(), t FROM (VALUES (:'b1'::uuid, 'ann', now() - interval '3 days'), (:'b1', 'ben', now() - interval '3 days'), (:'b2', 'ben', now() - interval '1 day'), (:'b1', 'cat', now())) x(b, l, t);
-- A push goes to everyone there is, so whoever another suite left behind steps aside until the rollback.
DELETE FROM public.brand_team_members WHERE user_id NOT IN (SELECT id FROM who);
DELETE FROM public.profiles WHERE id NOT IN (SELECT id FROM who);
DELETE FROM public.notification_outbox;
SET LOCAL session_replication_role = origin;
SELECT pg_temp.sign_in(pg_temp.u('ada'));
CREATE FUNCTION pg_temp.push(p jsonb) RETURNS jsonb LANGUAGE sql AS $f$ SELECT public.admin_push_save_v1(NULL, NULL, '{"title": "Payments moved", "body": "See the new page.", "audience": "hosts"}'::jsonb || p) $f$;
CREATE FUNCTION pg_temp.send(p uuid) RETURNS jsonb LANGUAGE sql AS $f$
  UPDATE public.admin_push_campaigns SET fired_at = fired_at - interval '1 hour' WHERE fired_at > now() - interval '2 minutes';
  SELECT public.issue_4383_push_send_now(p, (SELECT revision FROM public.admin_push_campaigns WHERE id = p)) $f$;

-- P-1 saving
SELECT pg_temp.push('{"scheduled_for": null}') AS p \gset
SELECT pg_temp.ok((SELECT p->>'status' = 'draft' AND p->>'importance' = 'news' AND (p->>'also_email')::boolean AND p->>'host_target' = 'community' AND p->>'explorer_target' = 'explore' AND p->'todo' = 'null' FROM (SELECT :'p'::jsonb AS p) x), 'P-1 a new push is News, emailed, and opens the default places');
SELECT public.admin_push_save_v1((:'p'::jsonb->>'id')::uuid, 1, jsonb_build_object('body', repeat('y', 1000), 'todo', ' Check your bank. ', 'button', 'See payments', 'host_target', 'payments')) AS p \gset
SELECT pg_temp.ok((SELECT p->>'title' = 'Payments moved' AND length(p->>'body') = 1000 AND p->>'todo' = 'Check your bank.' AND p->>'revision' = '2' FROM (SELECT :'p'::jsonb AS p) x), 'P-1 an edit changes only what it names');
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_push_save_v1(%L, 1, ''{"title": "Old"}'')', :'p'::jsonb->>'id')), 'PT409 stale_revision', 'P-1 someone else saved first');
SELECT pg_temp.eq(pg_temp.err(format('SELECT pg_temp.push(%L)', c)), '22023 ' || want, 'P-1 ' || want) FROM (VALUES
  (jsonb_build_object('title', repeat('x', 66)), 'invalid_title'), (jsonb_build_object('body', repeat('x', 1001)), 'invalid_body'), (jsonb_build_object('todo', repeat('x', 501)), 'invalid_todo'),
  (jsonb_build_object('button', repeat('x', 25)), 'invalid_button'), ('{"audience": "all"}', 'invalid_audience'), ('{"importance": "urgent"}', 'invalid_importance'), ('{"host_target": "team"}', 'invalid_destination'),
  ('{"explorer_target": "saved"}', 'invalid_destination'), ('{"timezone": "Lagos"}', 'invalid_timezone'), ('{"colour": "red"}', 'invalid_push'), ('{"also_email": "maybe"}', 'invalid_push'), ('{"also_email": null}', 'invalid_push')) v(c, want);
SELECT pg_temp.ok((SELECT metadata->'changed'->'body'->>'before' = 'See the new page.' AND metadata->'changed' ? 'host_target' AND NOT metadata->'changed' ? 'title'
  FROM public.community_audit_log WHERE action = 'update_push' AND entity_id = (:'p'::jsonb->>'id')::uuid), 'P-1 the log says what changed, before and after');

-- P-2 what the queue carries, and each host's own brand in the link
SELECT pg_temp.send((:'p'::jsonb->>'id')::uuid) \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(w.label || '=' || replace(replace(o.payload->>'deep_link', :'b1', 'b1'), :'b2', 'b2'), ',' ORDER BY w.label) FROM public.notification_outbox o JOIN who w ON w.id = o.user_id),
  'ann=mingla-business://brand/b1/payments,ben=mingla-business://brand/b2/payments,cat=mingla-business://brand/b1/payments', 'P-2 the default brand, else the first joined');
SELECT pg_temp.ok((SELECT bool_and(payload->>'todo' = 'Check your bank.' AND payload->>'button' = 'See payments' AND payload->>'importance' = 'news' AND (payload->>'also_email')::boolean AND length(payload->>'body') = 1000) FROM public.notification_outbox), 'P-2 all of it goes in the queue');
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_push_save_v1(%L, 3, ''{}'')', :'p'::jsonb->>'id')), 'PT409 already_sending', 'P-2 a push that is going cannot be edited');

-- P-3 Stop and Retry
SELECT campaign_id AS c FROM public.admin_push_campaigns WHERE id = (:'p'::jsonb->>'id')::uuid \gset
SELECT pg_temp.eq((SELECT i->>'status' FROM jsonb_array_elements(public.admin_push_sent_v1()->'items') i WHERE i->>'id' = :'p'::jsonb->>'id'), 'sending', 'P-3 it is sending until the last person has it');
UPDATE public.notification_outbox SET status = 'failed', processed_at = now() WHERE user_id = pg_temp.u('ann');
UPDATE public.notification_outbox SET status = 'processing' WHERE user_id = pg_temp.u('ben');
SELECT public.admin_push_stop_v1((:'p'::jsonb->>'id')::uuid) AS s \gset
SELECT pg_temp.ok(:'s'::jsonb->>'left_out' = '1' AND :'s'::jsonb->>'stopped_at' IS NOT NULL, 'P-3 Stop leaves out the one still waiting');
UPDATE public.notification_outbox SET status = 'retry_wait', next_attempt_at = now() WHERE user_id = pg_temp.u('ben');
SELECT public.issue_4383_fire_due_communications() \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(w.label || '=' || o.status, ',' ORDER BY w.label) FROM public.notification_outbox o JOIN who w ON w.id = o.user_id), 'ann=failed,ben=done,cat=done', 'P-3 one it was failing for at that moment is left out a minute later');
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.admin_push_stop_v1(%L)', :'p'::jsonb->>'id')), 'PT409 not_sending', 'P-3 nobody is left to stop');
-- A push that is over says why it cannot be changed.
SELECT pg_temp.eq(pg_temp.err(format(q, :'p'::jsonb->>'id')), 'PT409 push_stopped', 'P-3 stopped, it says so: ' || q) FROM unnest(ARRAY['SELECT public.admin_push_save_v1(%L, 3, ''{}'')', 'SELECT public.issue_4383_push_send_now(%L, 3)', 'SELECT public.issue_4383_push_cancel(%L)']) q;
INSERT INTO public.admin_push_campaigns (title, body, audience, status, cancelled_at) VALUES ('Off', 'Off', 'hosts', 'cancelled', now()) RETURNING id AS gone \gset
SELECT pg_temp.eq(pg_temp.err(format(q, :'gone')), 'PT409 push_cancelled', 'P-3 cancelled, it says so: ' || q) FROM unnest(ARRAY['SELECT public.admin_push_save_v1(%L, 1, ''{}'')', 'SELECT public.issue_4383_push_send_now(%L, 1)', 'SELECT public.issue_4383_push_cancel(%L)']) q;
SELECT pg_temp.eq(public.issue_3720_admin_retry_announcement(:'c')::text, '1', 'P-3 Retry takes only the one it failed for');
SELECT public.issue_4383_fire_due_communications() \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(w.label || '=' || o.status, ',' ORDER BY w.label) FROM public.notification_outbox o JOIN who w ON w.id = o.user_id), 'ann=retry_wait,ben=done,cat=done', 'P-3 and a retry after the stop is meant');
SELECT pg_temp.eq((SELECT string_agg(action, ',' ORDER BY action) FROM public.community_audit_log WHERE entity_id = (:'p'::jsonb->>'id')::uuid AND action = 'stop_push'), 'stop_push', 'P-3 the stop is in the log');

-- P-4 Sent: numbers that were recorded, and those that were not
SELECT pg_temp.ok((SELECT i->'in_list' = 'null' AND i->'opened' = 'null' AND i->'on_phone' = 'null' AND i->'emailed' = 'null' AND i->>'waiting' = '1' AND i->>'failed' = '0'
  FROM jsonb_array_elements(public.admin_push_sent_v1()->'items') i WHERE i->>'id' = :'p'::jsonb->>'id'), 'P-4 nothing recorded is null');
SET LOCAL session_replication_role = replica;
INSERT INTO public.notifications (id, user_id, type, title, body, data, read_at, is_read)
SELECT md5('n' || l)::uuid, pg_temp.u(l), 'business.mingla_update', 'a', 'b', jsonb_build_object('campaign_id', :'c'), CASE WHEN l = 'ann' THEN now() END, l = 'ann' FROM unnest(ARRAY['ann', 'ben']) l;
INSERT INTO public.notification_deliveries (notification_id, channel, status, provider) VALUES (md5('nann')::uuid, 'inapp', 'delivered', 'inapp'), (md5('nben')::uuid, 'inapp', 'delivered', 'inapp'), (md5('nann')::uuid, 'push', 'sent', 'mingla'), (md5('nben')::uuid, 'push', 'sent', 'mingla');
INSERT INTO public.push_messages (id, app, user_id, notification_id, kind, purpose, dedupe_key, content, expires_at)
SELECT md5('m' || l)::uuid, 'host', pg_temp.u(l), md5('n' || l)::uuid, 'business.mingla_update', 'update', l, '{}', now() + interval '1 day' FROM unnest(ARRAY['ann', 'ben']) l;
INSERT INTO public.push_jobs (message_id, platform, state, finished_at) VALUES (md5('mann')::uuid, 'ios', 'accepted', now()), (md5('mben')::uuid, 'ios', 'gone', now());
SET LOCAL session_replication_role = origin;
SELECT pg_temp.ok((SELECT i->>'in_list' = '2' AND i->>'opened' = '1' AND i->>'on_phone' = '1' AND i->'emailed' = 'null' FROM jsonb_array_elements(public.admin_push_sent_v1()->'items') i WHERE i->>'id' = :'p'::jsonb->>'id'),
  'P-4 on a phone counts who Apple or Google took it for, not who we tried');
SELECT pg_temp.ok((SELECT h->'last_push'->>'id' = :'p'::jsonb->>'id' AND h->'last_push'->>'reached' = '1' AND h->'next_push' = 'null' AND h->>'pushes_7d' = '0' FROM public.admin_push_home_v1() h), 'P-4 the strip says the same');
INSERT INTO public.admin_push_campaigns (title, body, audience, status, fired_at) SELECT 'Old ' || g, CASE WHEN g = 7 THEN 'The needle' ELSE 'x' END, CASE WHEN g % 2 = 0 THEN 'explorers' ELSE 'both' END, 'sent', date_trunc('day', now()) - make_interval(days => 1 + g / 2) FROM generate_series(1, 60) g;
SELECT public.admin_push_sent_v1() AS a \gset
SELECT public.admin_push_sent_v1((:'a'::jsonb->'next'->>'before')::timestamptz, (:'a'::jsonb->'next'->>'before_id')::uuid) AS z \gset
SELECT pg_temp.ok(jsonb_array_length(:'a'::jsonb->'items') = 50 AND jsonb_array_length(:'z'::jsonb->'items') = 11 AND :'z'::jsonb->'next' = 'null'
  AND (SELECT count(DISTINCT i->>'id') = 61 FROM jsonb_array_elements((:'a'::jsonb->'items') || (:'z'::jsonb->'items')) i), 'P-4 fifty at a time, each once, also when two went at the same time');
SELECT pg_temp.eq(jsonb_array_length(public.admin_push_sent_v1(p_search => 'NEEDLE')->'items') || ' ' || jsonb_array_length(public.admin_push_sent_v1(p_audience => 'hosts')->'items'), '1 31', 'P-4 search, and a push to both under each app');

-- P-5 the schedule: one push at a time
DELETE FROM public.notification_outbox;
SELECT pg_temp.push(jsonb_build_object('title', 'First', 'scheduled_for', now() + interval '1 hour')) AS f \gset
SELECT pg_temp.push(jsonb_build_object('title', 'Second', 'scheduled_for', now() + interval '1 hour 1 second')) \g /dev/null
SELECT pg_temp.push(jsonb_build_object('title', 'Next week', 'scheduled_for', now() + interval '9 days')) \g /dev/null
SELECT pg_temp.push('{"title": "Draft"}') \g /dev/null
SELECT public.admin_push_schedule_v1() AS s \gset
SELECT pg_temp.eq((SELECT string_agg(p->>'title' || ' ' || (p->>'late') || ' ' || COALESCE(p->'waits_for'->>'title', '-') || ' ' || round(extract(epoch FROM (p->>'starts_at')::timestamptz - now()) / 60) || '-' || round(extract(epoch FROM (p->>'ends_at')::timestamptz - now()) / 60), ', ' ORDER BY n)
  FROM jsonb_array_elements(:'s'::jsonb->'pushes') WITH ORDINALITY x(p, n)), 'First false - 60-61, Second true First 61-62', 'P-5 the second waits for the first, and next week is not shown');
SELECT pg_temp.ok((SELECT s->>'pace_per_minute' = '12' AND (s->'pushes'->0->>'people')::integer = (public.issue_4383_push_preview()->>'hosts')::integer AND s->'drafts'->0->>'title' = 'Draft' FROM (SELECT :'s'::jsonb AS s) x), 'P-5 the pace, the people and the drafts');
SELECT pg_temp.eq(pg_temp.err('SELECT public.admin_push_schedule_v1(0)') || ', ' || pg_temp.err('SELECT public.admin_push_schedule_v1(7, ''Lagos'')'), '22023 invalid_days, 22023 invalid_timezone', 'P-5 a wrong range or zone');
SELECT pg_temp.ok((SELECT h->'next_push'->>'title' = 'First' OR h->'next_push'->>'title' = 'Second' FROM public.admin_push_home_v1() h) AND public.admin_push_home_v1()->>'pushes_7d' = '2', 'P-5 the strip names the next one');

-- P-6 Test to me needs a brand when the push opens one
SELECT pg_temp.push('{"title": "Mine", "host_target": "website"}') AS t \gset
SELECT pg_temp.eq(pg_temp.err(format('SELECT public.issue_4383_push_test_to_me(%L)', :'t'::jsonb->>'id')), '22023 test_needs_a_brand', 'P-6 it says why');
SET LOCAL session_replication_role = replica;
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at) VALUES (:'b1', pg_temp.u('ada'), 'brand_admin', now(), now());
SET LOCAL session_replication_role = origin;
SELECT pg_temp.eq(public.issue_4383_push_test_to_me((:'t'::jsonb->>'id')::uuid)->>'queued', '1', 'P-6 with one it goes');
SELECT pg_temp.ok((SELECT payload->>'deep_link' = 'mingla-business://brand/' || :'b1' || '/website' AND NOT payload ? 'also_email' FROM public.notification_outbox), 'P-6 to that brand''s page, never by email');

-- P-7 each host's own email choice, for old and new messages alike
SELECT pg_temp.sign_in(pg_temp.u('ann'));
SELECT public.community_set_email_pref(false) \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(category_key || '=' || enabled, ',' ORDER BY category_key) FROM public.notification_channel_prefs WHERE user_id = pg_temp.u('ann')), 'business.community_announcement=false,business.mingla_update=false', 'P-7 one switch, both messages');
SELECT pg_temp.ok(NOT public.can_send(pg_temp.u('ann'), 'business.mingla_update', 'email', 'pu-ann@example.test') AND public.can_send(pg_temp.u('ben'), 'business.mingla_update', 'email', 'pu-ben@example.test')
  AND public.can_send(pg_temp.u('ann'), 'business.mingla_update', 'push', NULL), 'P-7 it stops the email and nothing else');
SELECT pg_temp.eq(public.issue_3720_notification_denial_reason(pg_temp.u('ann'), 'business.mingla_update', 'email', 'pu-ann@example.test'), 'preference_off', 'P-7 and the record says why');

-- P-8 the Admin page that is open today keeps working
SELECT pg_temp.sign_in(pg_temp.u('ada'));
SELECT pg_temp.ok((SELECT p->>'also_email' = 'false' AND p->>'importance' = 'news' FROM public.issue_4383_push_save(NULL, 'Hi', 'There', 'hosts', 'explore', 'home', NULL, 'UTC', NULL) p), 'P-8 it shows no email switch, so it emails nobody');
ROLLBACK;
