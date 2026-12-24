-- MINGLA-INVARIANT: I-4931-CHAT-MOMENTS-OFF | issue #4931 | A chat moment with its switch off changes nothing about who hears what; with testers only the testers' rows change.
-- MINGLA-INVARIANT: I-4931-CHAT-MOMENTS-WHO | issue #4931 | Chat moments reach only the people the chat is for, never the person who did it, never a muted chat, and once each.
-- issue #4931 — chat moments (20290317154931_issue_4931_chat_moments.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '120s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$f$ SELECT ('49315000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $f$;
-- Runs one statement as this person.
CREATE FUNCTION pg_temp.as_user(n integer, q text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN
  PERFORM set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true),
    set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(n), 'role', 'authenticated')::text, true);
  EXECUTE q;
  PERFORM set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
END $f$;
CREATE TEMP TABLE people(n integer PRIMARY KEY, name text);
INSERT INTO people VALUES (1,'owner'),(2,'ada'),(3,'ben'),(4,'cal'),(5,'dee'),(6,'eve'),(7,'door'),(8,'events'),(9,'staff'),(10,'admin'),(11,'helper');

-- What is waiting to be sent: "who kind", in order.
CREATE FUNCTION pg_temp.waiting() RETURNS text[] LANGUAGE sql AS
$f$ SELECT COALESCE(array_agg(p.name || ' ' || COALESCE(o.payload->'legacy'->>'type', o.category_key)
      ORDER BY p.name COLLATE "C", COALESCE(o.payload->'legacy'->>'type', o.category_key)), '{}')
    FROM public.notification_outbox o JOIN people p ON pg_temp.id(p.n) = o.user_id
    WHERE o.status IN ('pending', 'retry_wait') $f$;
CREATE FUNCTION pg_temp.run(p_moment text, p_mode text, p_tester integer, VARIADIC p_steps text[]) RETURNS text[] LANGUAGE plpgsql AS
$f$ DECLARE v text[]; s text; BEGIN
  BEGIN
    IF p_mode = 'on' THEN UPDATE public.push_moments SET enabled = true WHERE moment = p_moment; END IF;
    IF p_mode = 'tester' THEN INSERT INTO public.push_moment_testers (user_id) VALUES (pg_temp.id(p_tester)); END IF;
    FOREACH s IN ARRAY p_steps LOOP EXECUTE s; END LOOP;
    v := pg_temp.waiting();
    RAISE EXCEPTION 'undo' USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN RETURN v; END;
END $f$;
-- The full answer when on, when off, and with one tester.
CREATE FUNCTION pg_temp.moment(p_name text, p_moment text, p_on text[], p_off text[], p_tester integer, p_with_tester text[], VARIADIC p_steps text[])
RETURNS void LANGUAGE plpgsql AS
$f$ DECLARE v text[]; BEGIN
  v := pg_temp.run(p_moment, 'on', NULL, VARIADIC p_steps);
  IF v IS DISTINCT FROM p_on THEN RAISE EXCEPTION 'FAILED: % on: got %', p_name, v; END IF;
  v := pg_temp.run(p_moment, 'off', NULL, VARIADIC p_steps);
  IF v IS DISTINCT FROM p_off THEN RAISE EXCEPTION 'FAILED: % off: got %', p_name, v; END IF;
  IF p_tester IS NOT NULL THEN
    v := pg_temp.run(p_moment, 'tester', p_tester, VARIADIC p_steps);
    IF v IS DISTINCT FROM p_with_tester THEN RAISE EXCEPTION 'FAILED: % tester: got %', p_name, v; END IF;
  END IF;
  RAISE NOTICE 'ok %', p_name;
END $f$;
-- Turns a switch on, runs the steps, then checks each question; undone afterwards.
CREATE FUNCTION pg_temp.after(p_name text, p_moment text, p_steps text[], VARIADIC p_checks text[]) RETURNS void LANGUAGE plpgsql AS
$f$ DECLARE s text; v boolean; BEGIN
  BEGIN
    IF p_moment IS NOT NULL THEN UPDATE public.push_moments SET enabled = true WHERE moment = p_moment; END IF;
    FOREACH s IN ARRAY p_steps LOOP EXECUTE s; END LOOP;
    FOREACH s IN ARRAY p_checks LOOP
      EXECUTE 'SELECT ' || s INTO v;
      IF v IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %: %', p_name, s; END IF;
    END LOOP;
    RAISE EXCEPTION 'undo' USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN RAISE NOTICE 'ok %', p_name; END;
END $f$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role, created_at, last_sign_in_at)
  SELECT pg_temp.id(n), name || '@cm.test', 'authenticated', 'authenticated', now() - interval '60 days', now() FROM people;
INSERT INTO public.profiles (id, active, is_seed, has_completed_onboarding, first_name, display_name, timezone, created_at, updated_at)
  SELECT pg_temp.id(n), true, false, true, initcap(name), initcap(name), 'UTC', now() - interval '60 days', now() FROM people
  ON CONFLICT (id) DO UPDATE SET active = true, is_seed = false, first_name = excluded.first_name, display_name = excluded.display_name, timezone = 'UTC';
INSERT INTO public.brands (id, account_id, name, slug, default_currency, pricing_currency, payment_provider) VALUES
  (pg_temp.id(100), pg_temp.id(1), 'Night Brand', 'cm-night-brand', 'NGN', 'NGN', 'paystack');
INSERT INTO public.brand_team_members (brand_id, user_id, role, accepted_at, granted_via, granted_admin_user_id) VALUES
  (pg_temp.id(100), pg_temp.id(1), 'brand_owner', now(), 'invite', NULL), (pg_temp.id(100), pg_temp.id(7), 'scanner', now(), 'invite', NULL),
  (pg_temp.id(100), pg_temp.id(8), 'event_manager', now(), 'invite', NULL), (pg_temp.id(100), pg_temp.id(10), 'brand_admin', now(), 'invite', NULL),
  (pg_temp.id(100), pg_temp.id(9), 'brand_admin', now(), 'mingla_admin', pg_temp.id(9));
-- Mingla staff who are not on the brand hear the team chat today too.
INSERT INTO public.admin_users (email, status) VALUES ('helper@cm.test', 'active');
-- 300 a plain group made by ada; 301 ada and ben; 302 the team chat; 303 an enquiry from cal; 304 the event's old chat; 305 the Guest chat; 306 a session group
INSERT INTO public.collaboration_sessions (id, name, created_by, status) VALUES (pg_temp.id(310), 'Trip crew', pg_temp.id(2), 'active');
INSERT INTO public.session_participants (session_id, user_id, has_accepted, is_admin, notifications_muted) VALUES
  (pg_temp.id(310), pg_temp.id(2), true, false, false), (pg_temp.id(310), pg_temp.id(3), true, true, false),
  (pg_temp.id(310), pg_temp.id(4), true, true, true), (pg_temp.id(310), pg_temp.id(5), true, false, false);
INSERT INTO public.events (id, brand_id, title, slug, event_type, status, visibility, timezone, currency, created_by) VALUES
  (pg_temp.id(200), pg_temp.id(100), 'Jazz Night', 'cm-jazz', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN', pg_temp.id(1));
INSERT INTO public.conversations (id, type, linked_entity_type, name, created_by, brand_id, event_id, session_id, is_enabled, is_broadcast_only) VALUES
  (pg_temp.id(300), 'group', 'direct', 'Weekend crew', pg_temp.id(2), NULL, NULL, NULL, true, false),
  (pg_temp.id(301), 'direct', 'direct', NULL, pg_temp.id(2), NULL, NULL, NULL, true, false),
  (pg_temp.id(302), 'group', 'brand', 'Night Brand', pg_temp.id(1), pg_temp.id(100), NULL, NULL, true, false),
  (pg_temp.id(303), 'group', 'brand_enquiry', 'Cal', NULL, pg_temp.id(100), NULL, NULL, true, false),
  (pg_temp.id(304), 'group', 'event', 'Jazz Night', pg_temp.id(1), NULL, pg_temp.id(200), NULL, false, false),
  (pg_temp.id(305), 'group', 'brand_guests', 'Night Brand', NULL, pg_temp.id(100), NULL, NULL, true, true),
  (pg_temp.id(306), 'group', 'session', 'Trip crew', pg_temp.id(2), NULL, NULL, pg_temp.id(310), true, false);
INSERT INTO public.conversation_participants (conversation_id, user_id, notifications_muted) VALUES
  (pg_temp.id(300), pg_temp.id(2), false), (pg_temp.id(300), pg_temp.id(3), false), (pg_temp.id(300), pg_temp.id(4), true),
  (pg_temp.id(300), pg_temp.id(5), false), (pg_temp.id(300), pg_temp.id(6), false),
  (pg_temp.id(301), pg_temp.id(2), false), (pg_temp.id(301), pg_temp.id(3), false),
  (pg_temp.id(302), pg_temp.id(1), false), (pg_temp.id(302), pg_temp.id(7), false), (pg_temp.id(302), pg_temp.id(8), false),
  (pg_temp.id(302), pg_temp.id(9), false), (pg_temp.id(302), pg_temp.id(10), false),
  (pg_temp.id(305), pg_temp.id(1), false), (pg_temp.id(305), pg_temp.id(2), false),
  (pg_temp.id(306), pg_temp.id(2), false), (pg_temp.id(306), pg_temp.id(3), false), (pg_temp.id(306), pg_temp.id(4), false), (pg_temp.id(306), pg_temp.id(5), false);
-- 320 a plan in the group in two days; dee cannot go. 321 is over. 322 is between ada and ben. 323 is in the session group.
INSERT INTO public.chat_plans (id, conversation_id, source, created_by, title, when_mode, where_kind, status, scheduled_at, duration_minutes) VALUES
  (pg_temp.id(320), pg_temp.id(300), 'chat', pg_temp.id(2), 'Dinner', 'set', 'none', 'scheduled', now() + interval '48 hours', 120),
  (pg_temp.id(321), pg_temp.id(300), 'chat', pg_temp.id(2), 'Lunch', 'set', 'none', 'scheduled', now() - interval '3 days', 120),
  (pg_temp.id(322), pg_temp.id(301), 'chat', pg_temp.id(2), 'Coffee', 'set', 'none', 'scheduled', now() + interval '3 hours', 60),
  (pg_temp.id(323), pg_temp.id(306), 'chat', pg_temp.id(2), 'Boat', 'set', 'none', 'scheduled', now() + interval '48 hours', 60);
INSERT INTO public.chat_plan_rsvps (plan_id, user_id, status) VALUES (pg_temp.id(320), pg_temp.id(5), 'cant'), (pg_temp.id(320), pg_temp.id(3), 'going');
INSERT INTO public.group_invite_links (conversation_id, token, require_approval, created_by) VALUES
  (pg_temp.id(300), repeat('a', 32), true, pg_temp.id(2)), (pg_temp.id(306), repeat('b', 32), true, pg_temp.id(2));
INSERT INTO public.brand_enquiries (id, brand_id, conversation_id, source, entry, context_kind, reason, topic_label, guest_user_id, guest_name, guest_email, last_guest_at) VALUES
  (pg_temp.id(330), pg_temp.id(100), pg_temp.id(303), 'explorer', 'brand_page', 'none', 'general', 'A question', pg_temp.id(4), 'Cal', 'cal@cm.test', now());
-- The event manager muted the team chat.
INSERT INTO public.brand_group_reads (conversation_id, user_id, muted) VALUES (pg_temp.id(302), pg_temp.id(8), true);
INSERT INTO public.community_posts (id, author_user_id, kind, title, body, review_state) VALUES
  (pg_temp.id(340), pg_temp.id(1), 'question', 'How do refunds work', 'How do refunds work here?', 'published');
INSERT INTO public.marketing_audiences (id, account_id, brand_id, name, query_definition) VALUES (pg_temp.id(350), pg_temp.id(1), pg_temp.id(100), 'Guests', '{}');
INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload) VALUES
  (pg_temp.id(351), pg_temp.id(1), pg_temp.id(100), pg_temp.id(350), 'Doors', 'email', '{"kind":"email","subject":"Doors","body_html":"<p>x</p>"}');
SET LOCAL session_replication_role = origin;

-- ── 0 who may call what ─────────────────────────────────────────────────────
SELECT pg_temp.ok((SELECT count(*) = 8 AND NOT bool_or(enabled) FROM public.push_moments WHERE moment IN ('plan_cancelled_or_moved','group_join_request','team_chat_team_only','enquiry_own_mute','enquiry_answered_clears','event_message_guest_chat','gig_steps_owners_admins','community_reply_push')), '0 eight switches, all off');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(ARRAY['anon','authenticated']) r WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'chat\_moment%' AND has_function_privilege(r, p.oid, 'EXECUTE')), '0 no app user can call the workings');
SELECT pg_temp.ok((SELECT array_agg(p.proname::text) = '{chat_moment_event_copy_v1}' FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'chat\_moment%' AND has_function_privilege('service_role', p.oid, 'EXECUTE')), '0 the server can call the chat copy only');
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'brand\_enquiry\_mute\_%'), '0 signed-in people can mute an enquiry');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'chat\_moment%' OR p.proname LIKE 'brand\_enquiry\_mute\_%' OR p.proname = 'issue_4111_enqueue_team_notice') AND NOT ('search_path=""' = ANY (p.proconfig))), '0 every function pins its search path');
SELECT pg_temp.ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.brand_enquiry_mutes'::regclass) AND NOT has_table_privilege('authenticated', 'public.brand_enquiry_mutes', 'SELECT') AND NOT has_table_privilege('service_role', 'public.brand_enquiry_mutes', 'SELECT'), '0 the mute list is closed');
SELECT pg_temp.ok((SELECT default_channels = ARRAY['inapp'] FROM public.notification_categories WHERE key = 'business.community_reply'), '0 the old Community kind keeps its channels');

-- ── 1 plans ─────────────────────────────────────────────────────────────────
\set cancel 'SELECT pg_temp.as_user(2, ''SELECT public.plan_cancel(pg_temp.id(320))'')'
SELECT pg_temp.moment('1 a cancelled plan tells everyone in it but the person who did it, a muted chat and who cannot go', 'plan_cancelled_or_moved',
  '{"ben plan_cancelled","eve plan_cancelled"}', '{}', 3, '{"ben plan_cancelled"}', :'cancel');
SELECT pg_temp.moment('1 across a block or a muted person: nothing', 'plan_cancelled_or_moved', '{}', '{}', NULL, NULL,
  $$INSERT INTO public.blocked_users (blocker_id, blocked_id) VALUES (pg_temp.id(6), pg_temp.id(2))$$,
  $$INSERT INTO public.muted_users (muter_id, muted_id) VALUES (pg_temp.id(3), pg_temp.id(2))$$,
  $$SELECT pg_temp.as_user(2, 'UPDATE public.chat_plans SET status = ''cancelled'', cancelled_at = now() WHERE id = pg_temp.id(320)')$$);
SELECT pg_temp.moment('1 a plan that is over: nothing', 'plan_cancelled_or_moved', '{}', '{}', NULL, NULL,
  $$SELECT pg_temp.as_user(2, 'SELECT public.plan_cancel(pg_temp.id(321))')$$);
SELECT pg_temp.moment('1 a muted session stays silent', 'plan_cancelled_or_moved', '{"ben plan_cancelled","dee plan_cancelled"}', '{}', NULL, NULL,
  $$SELECT pg_temp.as_user(2, 'SELECT public.plan_cancel(pg_temp.id(323))')$$);
SELECT pg_temp.moment('1 a new time tells the same people, and an edit that moves nothing does not', 'plan_cancelled_or_moved', '{"ben plan_moved","eve plan_moved"}', '{}', NULL, NULL,
  $$SELECT pg_temp.as_user(2, 'UPDATE public.chat_plans SET scheduled_at = scheduled_at + interval ''1 hour'' WHERE id = pg_temp.id(320)')$$,
  $$UPDATE public.chat_plans SET title = 'Late dinner', scheduled_at = scheduled_at WHERE id = pg_temp.id(320)$$);
SELECT pg_temp.moment('1 moved and then cancelled: only the last word is waiting', 'plan_cancelled_or_moved', '{"ben plan_cancelled","eve plan_cancelled"}', '{}', NULL, NULL,
  $$SELECT pg_temp.as_user(2, 'UPDATE public.chat_plans SET scheduled_at = scheduled_at + interval ''1 hour'' WHERE id = pg_temp.id(320)')$$, :'cancel');
SELECT pg_temp.after('1 the words, the link, the ids', 'plan_cancelled_or_moved', ARRAY[:'cancel', $$SELECT pg_temp.as_user(2, 'SELECT public.plan_cancel(pg_temp.id(322))')$$],
  $$(SELECT payload->'legacy'->>'title' = 'Dinner is off' AND payload->'legacy'->>'body' = 'Ada cancelled the plan.'
       AND payload->'legacy'->>'deepLink' = 'mingla://chat/' || pg_temp.id(300) || '?type=group'
       AND payload->'legacy'->'data' = jsonb_build_object('conversationId', pg_temp.id(300), 'userId', pg_temp.id(2))
       AND NOT payload->'legacy' ? 'ringAtNight' AND payload->'legacy'->>'quietHoursRetry' = 'false'
     FROM public.notification_outbox WHERE user_id = pg_temp.id(3) AND idempotency_key LIKE '%' || pg_temp.id(320) || '%')$$,
  $$(SELECT payload->'legacy'->>'deepLink' = 'mingla://chat/' || pg_temp.id(301) || '?type=direct' AND payload->'legacy'->>'ringAtNight' = 'true'
     FROM public.notification_outbox WHERE user_id = pg_temp.id(3) AND idempotency_key LIKE '%' || pg_temp.id(322) || '%')$$);

-- ── 2 join requests ─────────────────────────────────────────────────────────
\set ask 'SELECT pg_temp.as_user(11, ''SELECT public.join_group_by_link(repeat(''''a'''', 32))'')'
SELECT pg_temp.moment('2 a request reaches the group''s admin only, once', 'group_join_request', '{"ada group_join_request"}', '{}', 3, '{}', :'ask', :'ask');
SELECT pg_temp.moment('2 a session group: its maker and admins, not a muted one', 'group_join_request', '{"ada group_join_request","ben group_join_request"}', '{}', 3, '{"ben group_join_request"}',
  $$SELECT pg_temp.as_user(11, 'SELECT public.join_group_by_link(repeat(''b'', 32))')$$);
SELECT pg_temp.moment('2 once somebody decides, the waiting push is taken back', 'group_join_request', '{}', '{}', NULL, NULL, :'ask',
  $$SELECT pg_temp.as_user(3, 'SELECT public.decide_group_join_request((SELECT id FROM public.group_join_requests WHERE conversation_id = pg_temp.id(300)), false)')$$);
SELECT pg_temp.after('2 it opens the request itself', 'group_join_request', ARRAY[:'ask'],
  $$(SELECT o.payload->'legacy'->>'title' = 'Helper wants to join' AND o.payload->'legacy'->>'body' = 'Open Weekend crew to answer.'
       AND o.payload->'legacy'->>'deepLink' = 'mingla://chat/' || pg_temp.id(300) || '?type=group&messageId=' || r.message_id
       AND o.payload->'legacy'->'data' = jsonb_build_object('requestId', r.id, 'conversationId', pg_temp.id(300), 'messageId', r.message_id, 'userId', pg_temp.id(11))
     FROM public.notification_outbox o, public.group_join_requests r WHERE o.user_id = pg_temp.id(2) AND r.conversation_id = pg_temp.id(300))$$);

-- ── 3 the host team chat ────────────────────────────────────────────────────
SELECT pg_temp.moment('3 a team message reaches the team, not Mingla staff', 'team_chat_team_only',
  '{"door business.brand_group_message","owner business.brand_group_message"}',
  '{"door business.brand_group_message","helper business.brand_group_message","owner business.brand_group_message","staff business.brand_group_message"}',
  9, '{"door business.brand_group_message","helper business.brand_group_message","owner business.brand_group_message"}',
  $$SELECT pg_temp.as_user(10, 'SELECT public.issue_3720_send_brand_group_message(pg_temp.id(302), ''Hello'')')$$);
SELECT pg_temp.moment('3 Mingla staff hear when tagged', 'team_chat_team_only',
  '{"door business.brand_group_message","owner business.brand_group_message","staff business.brand_group_message"}',
  '{"door business.brand_group_message","helper business.brand_group_message","owner business.brand_group_message","staff business.brand_group_message"}', NULL, NULL,
  $$SELECT pg_temp.as_user(10, 'SELECT public.issue_3720_send_brand_group_message(pg_temp.id(302), ''Hello'', NULL, ''{}'', NULL, ARRAY[pg_temp.id(9)])')$$);

-- ── 4 customer enquiries ────────────────────────────────────────────────────
\set guest 'SELECT public.issue_4111_append_guest_message(pg_temp.id(330), ''Are you open'', pg_temp.id(4))'
SELECT pg_temp.moment('4 the enquiry has its own mute: the team chat''s no longer counts, never the door', 'enquiry_own_mute',
  '{"admin business.brand_enquiry_message","events business.brand_enquiry_message","owner business.brand_enquiry_message","staff business.brand_enquiry_message"}',
  '{"admin business.brand_enquiry_message","owner business.brand_enquiry_message","staff business.brand_enquiry_message"}',
  8, '{"admin business.brand_enquiry_message","events business.brand_enquiry_message","owner business.brand_enquiry_message","staff business.brand_enquiry_message"}', :'guest');
SELECT pg_temp.moment('4 muting this enquiry silences it for that person only, and only with the switch on', 'enquiry_own_mute',
  '{"events business.brand_enquiry_message","owner business.brand_enquiry_message","staff business.brand_enquiry_message"}',
  '{"admin business.brand_enquiry_message","owner business.brand_enquiry_message","staff business.brand_enquiry_message"}', NULL, NULL,
  $$SELECT pg_temp.as_user(10, 'SELECT public.brand_enquiry_mute_set(pg_temp.id(330), true)')$$, :'guest');
SELECT pg_temp.after('4 mute, read it back, unmute', 'enquiry_own_mute', ARRAY[$$CREATE TEMP TABLE got(k text, v boolean)$$,
    $$SELECT pg_temp.as_user(10, 'INSERT INTO got SELECT ''on'', public.brand_enquiry_mute_set(pg_temp.id(330), true)')$$,
    $$SELECT pg_temp.as_user(10, 'INSERT INTO got SELECT ''read'', public.brand_enquiry_mute_get(pg_temp.id(330))')$$,
    $$SELECT pg_temp.as_user(1, 'INSERT INTO got SELECT ''other'', public.brand_enquiry_mute_get(pg_temp.id(330))')$$,
    $$SELECT pg_temp.as_user(10, 'SELECT public.brand_enquiry_mute_set(pg_temp.id(330), false)')$$,
    $$SELECT pg_temp.as_user(10, 'INSERT INTO got SELECT ''after'', public.brand_enquiry_mute_get(pg_temp.id(330))')$$],
  $$(SELECT jsonb_object_agg(k, v) = '{"on": true, "read": true, "other": false, "after": false}' FROM got)$$);
SELECT pg_temp.after('4 off: the app is told there is nothing to mute', NULL, ARRAY[$$CREATE TEMP TABLE got(k text, v boolean)$$,
    $$SELECT pg_temp.as_user(10, 'INSERT INTO got SELECT ''read'', public.brand_enquiry_mute_get(pg_temp.id(330))')$$],
  $$(SELECT v IS NULL FROM got)$$);
CREATE FUNCTION pg_temp.refused(n integer) RETURNS boolean LANGUAGE plpgsql AS
$f$ BEGIN PERFORM pg_temp.as_user(n, 'SELECT public.brand_enquiry_mute_set(pg_temp.id(330), true)'); RETURN false;
  EXCEPTION WHEN insufficient_privilege THEN RETURN true; END $f$;
SELECT pg_temp.ok(pg_temp.refused(7) AND pg_temp.refused(4) AND pg_temp.refused(11), '4 the door, the guest and a stranger cannot mute it');

-- The owner and the event manager each have an alert about this enquiry, the owner one about another.
\set arrived 'INSERT INTO public.notifications (user_id, type, title, body, data) SELECT pg_temp.id(n), ''business.brand_enquiry_message'', ''t'', ''b'', jsonb_build_object(''enquiry_id'', e) FROM (VALUES (1, pg_temp.id(330)), (8, pg_temp.id(330)), (1, pg_temp.id(331))) v(n, e)'
\set reply 'SELECT pg_temp.as_user(10, ''SELECT public.brand_enquiry_reply(pg_temp.id(330), ''''Yes we are'''')'')'
SELECT pg_temp.moment('4 an answer drops what is waiting for the team; the guest still hears', 'enquiry_answered_clears', '{"cal explorer.brand_enquiry_reply"}',
  '{"admin business.brand_enquiry_message","cal explorer.brand_enquiry_reply","owner business.brand_enquiry_message","staff business.brand_enquiry_message"}',
  1, '{"admin business.brand_enquiry_message","cal explorer.brand_enquiry_reply","staff business.brand_enquiry_message"}', :'guest', :'reply');
SELECT pg_temp.after('4 an answer marks the arrived alert read for the rest, and no other enquiry''s', 'enquiry_answered_clears', ARRAY[:'arrived', :'reply'],
  $$(SELECT count(*) = 2 AND bool_and(is_read AND read_at IS NOT NULL) FROM public.notifications WHERE data->>'enquiry_id' = pg_temp.id(330)::text)$$,
  $$(SELECT NOT is_read FROM public.notifications WHERE data->>'enquiry_id' = pg_temp.id(331)::text)$$);
SELECT pg_temp.after('4 off: an answer leaves the alerts as they are', NULL, ARRAY[:'arrived', :'reply'],
  $$(SELECT count(*) = 3 AND NOT bool_or(is_read) FROM public.notifications WHERE type = 'business.brand_enquiry_message' AND data->>'enquiry_id' LIKE '49315000%')$$);
SELECT pg_temp.moment('4 a question after the answer rings again', 'enquiry_answered_clears',
  '{"admin business.brand_enquiry_message","cal explorer.brand_enquiry_reply","owner business.brand_enquiry_message","staff business.brand_enquiry_message"}',
  '{"admin business.brand_enquiry_message","cal explorer.brand_enquiry_reply","owner business.brand_enquiry_message","staff business.brand_enquiry_message"}', NULL, NULL, :'reply', :'guest');
SELECT pg_temp.after('4 the brand reply opens the enquiry', NULL, ARRAY[:'reply'],
  $$(SELECT payload->>'deep_link' = 'mingla://chat/' || pg_temp.id(303) || '?type=brand_enquiry&enquiryId=' || pg_temp.id(330) FROM public.notification_outbox WHERE user_id = pg_temp.id(4))$$);

-- ── 5 a message to an event's guests ────────────────────────────────────────
CREATE TEMP TABLE copied(n serial, answer text);
\set copy 'INSERT INTO copied(answer) SELECT public.chat_moment_event_copy_v1(pg_temp.id(351), pg_temp.id(200), ''{event_name}: doors at 9'')'
\set posts '(SELECT count(*) FROM public.messages WHERE marketing_campaign_id = pg_temp.id(351))'
SELECT pg_temp.after('5 off: the caller is told to do what it does today', NULL, ARRAY[:'copy'], $$(SELECT answer = 'off' FROM copied)$$, :'posts' || ' = 0');
SELECT pg_temp.after('5 the copy goes to the Guest chat once, as the brand, with no push', 'event_message_guest_chat', ARRAY[:'copy', :'copy'],
  $$(SELECT array_agg(answer ORDER BY n) = '{posted,already}' FROM copied)$$,
  $$(SELECT count(*) = 1 AND bool_and(conversation_id = pg_temp.id(305) AND sender_id IS NULL AND sender_kind = 'brand' AND sender_display_name_snapshot = 'Night Brand'
       AND content = E'For guests of Jazz Night\n\nJazz Night: doors at 9') FROM public.messages WHERE marketing_campaign_id = pg_temp.id(351))$$,
  $$(SELECT author_id = pg_temp.id(1) FROM public.brand_guest_post_authors WHERE conversation_id = pg_temp.id(305))$$, $$pg_temp.waiting() = '{}'$$);
SELECT pg_temp.after('5 an event chat that is still open keeps its copy', 'event_message_guest_chat', ARRAY[$$UPDATE public.conversations SET is_enabled = true WHERE id = pg_temp.id(304)$$, :'copy'],
  $$(SELECT answer = 'off' FROM copied)$$, :'posts' || ' = 0');
SELECT pg_temp.after('5 a message that began before the switch stays where it was', NULL, ARRAY[
    $$UPDATE public.push_moments SET enabled = true WHERE moment = 'event_message_guest_chat'$$, $$SET LOCAL session_replication_role = replica$$,
    $$UPDATE public.push_moments SET enabled_at = now() + interval '1 minute' WHERE moment = 'event_message_guest_chat'$$, $$SET LOCAL session_replication_role = origin$$, :'copy'],
  $$(SELECT answer = 'off' FROM copied)$$);
SELECT pg_temp.after('5 testers only: not while anyone else is in the chat', NULL, ARRAY[$$INSERT INTO public.push_moment_testers (user_id) VALUES (pg_temp.id(1))$$, :'copy'], $$(SELECT answer = 'off' FROM copied)$$);
SELECT pg_temp.after('5 testers only: a chat of testers', NULL, ARRAY[$$INSERT INTO public.push_moment_testers (user_id) VALUES (pg_temp.id(1)), (pg_temp.id(2))$$, :'copy'], $$(SELECT answer = 'posted' FROM copied)$$);
SELECT pg_temp.after('5 another brand''s event is refused', 'event_message_guest_chat', ARRAY[$$INSERT INTO copied(answer) SELECT public.chat_moment_event_copy_v1(pg_temp.id(351), gen_random_uuid(), 'x')$$], $$(SELECT answer = 'off' FROM copied)$$);

-- ── 6 creator job steps ─────────────────────────────────────────────────────
\set gig 'INSERT INTO public.notification_outbox (category_key, user_id, brand_id, payload, idempotency_key) SELECT ''business.gig.video_ready'', pg_temp.id(n), pg_temp.id(100), ''{}'', ''cm-gig:'' || n FROM people WHERE n IN (1, 2, 7, 8, 9, 10)'
SELECT pg_temp.moment('6 owners and admins, not the door or the event manager; somebody outside the team is left alone', 'gig_steps_owners_admins',
  '{"ada business.gig.video_ready","admin business.gig.video_ready","owner business.gig.video_ready","staff business.gig.video_ready"}',
  '{"ada business.gig.video_ready","admin business.gig.video_ready","door business.gig.video_ready","events business.gig.video_ready","owner business.gig.video_ready","staff business.gig.video_ready"}',
  7, '{"ada business.gig.video_ready","admin business.gig.video_ready","events business.gig.video_ready","owner business.gig.video_ready","staff business.gig.video_ready"}', :'gig');

-- ── 7 Community ─────────────────────────────────────────────────────────────
\set comment 'SELECT pg_temp.as_user(8, ''SELECT public.issue_3720_community_add_comment(pg_temp.id(340), ''''Good question'''')'')'
SELECT pg_temp.moment('7 a reply gets its own quiet kind', 'community_reply_push', '{"owner business.community_new_reply"}', '{"owner business.community_reply"}',
  1, '{"owner business.community_new_reply"}', :'comment');
\set answer 'WITH c AS (INSERT INTO public.community_post_comments (id, post_id, author_user_id, body, staff_answer) VALUES (pg_temp.id(341), pg_temp.id(340), pg_temp.id(9), ''Here is how'', true)) SELECT 1'
\set tell 'INSERT INTO public.notification_outbox (category_key, user_id, payload, idempotency_key) VALUES (''business.community_reply'', pg_temp.id(1), jsonb_build_object(''comment_id'', pg_temp.id(341), ''title'', ''Mingla answered your question''), ''business.community.staff_answer:cm'')'
SELECT pg_temp.moment('7 Mingla''s answer gets the normal kind', 'community_reply_push', '{"owner business.community_answer"}', '{"owner business.community_reply"}', NULL, NULL, :'answer', :'tell');
SELECT pg_temp.after('7 at night it waits for 8 AM, by day it goes now', 'community_reply_push', ARRAY[:'comment'],
  $$(SELECT payload->>'type' = 'business.community_new_reply' AND CASE WHEN (now() AT TIME ZONE 'UTC')::time >= '22:00' OR (now() AT TIME ZONE 'UTC')::time < '08:00'
       THEN status = 'retry_wait' AND (next_attempt_at AT TIME ZONE 'UTC')::time = '08:00' AND next_attempt_at BETWEEN now() AND now() + interval '10 hours'
       ELSE status = 'pending' END FROM public.notification_outbox WHERE user_id = pg_temp.id(1))$$);

-- ── 8 nothing here can stop what it watches ─────────────────────────────────
ALTER FUNCTION public.push_moment_live_v1(text) RENAME TO push_moment_live_away;
SELECT pg_temp.moment('8 with the switch check gone, plans, chats and jobs still work as today', 'plan_cancelled_or_moved',
  '{"ada business.gig.video_ready","admin business.gig.video_ready","door business.gig.video_ready","events business.gig.video_ready","owner business.gig.video_ready","staff business.gig.video_ready"}',
  '{"ada business.gig.video_ready","admin business.gig.video_ready","door business.gig.video_ready","events business.gig.video_ready","owner business.gig.video_ready","staff business.gig.video_ready"}',
  NULL, NULL, :'cancel', :'ask', :'gig', $$SELECT 1 / (SELECT count(*) FROM public.chat_plans WHERE id = pg_temp.id(320) AND status = 'cancelled')$$);
ROLLBACK;
