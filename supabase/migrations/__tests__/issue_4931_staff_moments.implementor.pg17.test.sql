-- MINGLA-INVARIANT: I-4931-STAFF-OFF | issue #4931 | With its switch off and no testers, no staff moment writes a notice, a push or a stored text.
-- MINGLA-INVARIANT: I-4931-STAFF-RIGHT-PERSON | issue #4931 | A staff moment reaches current Mingla staff only: never the person who did it, a revoked teammate or a host.
-- MINGLA-INVARIANT: I-4931-STAFF-ONCE | issue #4931 | One event is told once per person, and someone already tagged is never told twice.
-- issue #4931 — staff moments (20290317144931_issue_4931_staff_moments.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE TEMP TABLE who (n text PRIMARY KEY, id uuid, email text);
INSERT INTO who SELECT n, ('49311449-0000-4000-8000-00000000000' || i)::uuid, n || '.4931@example.test'
  FROM unnest(ARRAY['own','ada','ben','rev','host','cre','loc']) WITH ORDINALITY x(n, i);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
INSERT INTO auth.users (id, email, aud, role, email_confirmed_at) SELECT id, email, 'authenticated', 'authenticated', now() FROM who;
INSERT INTO public.profiles (id, display_name, timezone) SELECT id, initcap(n), 'UTC' FROM who
  ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, timezone = 'UTC';
-- Only our own people are Admin here, whatever else the database holds.
SET LOCAL session_replication_role = replica; -- an owner another suite left cannot be revoked otherwise
UPDATE public.admin_users SET status = 'revoked';
SET LOCAL session_replication_role = origin;
INSERT INTO public.admin_users (email, role, status, accepted_at)
  SELECT email, CASE n WHEN 'own' THEN 'owner' ELSE 'admin' END, CASE n WHEN 'rev' THEN 'revoked' ELSE 'active' END, now() FROM who WHERE n IN ('own','ada','ben','rev');
INSERT INTO public.support_staff (user_id, enabled) SELECT id, true FROM who WHERE n IN ('own','ada','ben') ON CONFLICT DO NOTHING;

CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM who WHERE n = p $f$;
CREATE FUNCTION pg_temp.mail(p text) RETURNS text LANGUAGE sql AS $f$ SELECT email FROM who WHERE n = p $f$;
CREATE FUNCTION pg_temp.be(p text) RETURNS text LANGUAGE sql AS
$f$ SELECT set_config('request.jwt.claim.sub', COALESCE(pg_temp.id(p)::text, ''), true);
    SELECT set_config('request.jwt.claims', CASE WHEN p IS NULL THEN '' ELSE json_build_object('sub', pg_temp.id(p), 'email', pg_temp.mail(p), 'role', 'authenticated')::text END, true); $f$;
-- Who has a push queued of these kinds, then forget it.
CREATE FUNCTION pg_temp.told(p text) RETURNS text LANGUAGE sql AS
$f$ SELECT string_agg(COALESCE(w.n, '?'), ',' ORDER BY w.n) FROM public.notification_outbox o LEFT JOIN who w ON w.id = o.user_id WHERE o.category_key LIKE p $f$;
CREATE FUNCTION pg_temp.wipe() RETURNS void LANGUAGE sql AS $f$ DELETE FROM public.notification_outbox; DELETE FROM public.team_mentions $f$;
CREATE FUNCTION pg_temp.flip(p text, p_on boolean DEFAULT true) RETURNS void LANGUAGE sql AS $f$ UPDATE public.push_moments SET enabled = p_on WHERE moment = p $f$;
-- Rows that can only hold our kinds.
CREATE FUNCTION pg_temp.ours() RETURNS bigint LANGUAGE sql AS
$f$ SELECT count(*) FROM public.notification_outbox o WHERE o.category_key IN ('admin.card_message','admin.whatsapp_message','admin.text_reply','admin.ticket_given','admin.ticket_late','admin.ticket_note',
  'admin.creator_reply','admin.content_tag','admin.venue_claim','admin.report','admin.application','admin.dispute','admin.payout_stuck','admin.service_down','admin.content_given','admin.content_ready','admin.morning_summary') $f$;
CREATE FUNCTION pg_temp.kinds() RETURNS text LANGUAGE sql AS
$f$ SELECT string_agg(DISTINCT replace(o.category_key, 'admin.', ''), ',' ORDER BY replace(o.category_key, 'admin.', '')) FROM public.notification_outbox o
     WHERE o.category_key LIKE 'admin.%' AND o.category_key NOT IN ('admin.team_mention','admin.support_assigned','admin.support_overdue','admin.support_staff_ticket') $f$;

-- Things to act on
INSERT INTO public.ops_work_cards (id, title, instructions, done_means, due_on, due_source, sprint_id, created_by, updated_by, status_id)
  SELECT '49311449-0000-4000-8000-0000000000c1', 'Lekki launch', 'Book the venue and the band.', 'The venue is booked and paid.', current_date + 5, 'explicit', (SELECT id FROM public.ops_sprints ORDER BY 1 LIMIT 1), pg_temp.mail('own'), pg_temp.mail('own'),
         (SELECT id FROM public.ops_work_statuses WHERE grp = 'todo' AND archived_at IS NULL ORDER BY position LIMIT 1);
INSERT INTO public.ops_work_people (card_id, email, role, added_by) VALUES
  ('49311449-0000-4000-8000-0000000000c1', pg_temp.mail('own'), 'owner', pg_temp.mail('own')), ('49311449-0000-4000-8000-0000000000c1', pg_temp.mail('ada'), 'watcher', pg_temp.mail('own')),
  ('49311449-0000-4000-8000-0000000000c1', pg_temp.mail('rev'), 'watcher', pg_temp.mail('own'));
INSERT INTO public.creator_accounts (id) VALUES (pg_temp.id('cre')), (pg_temp.id('loc')) ON CONFLICT DO NOTHING;
INSERT INTO public.conversations (id, type, name, linked_entity_type, created_by, program_kind, program_target_user_id) VALUES
  ('49311449-0000-4000-8000-0000000000d1', 'group', 'Mingla', 'direct', pg_temp.id('own'), 'creator', pg_temp.id('cre')), ('49311449-0000-4000-8000-0000000000d2', 'group', 'Mingla', 'direct', pg_temp.id('own'), 'local', pg_temp.id('loc'));
INSERT INTO public.conversations (id, type, linked_entity_type, created_by) VALUES ('49311449-0000-4000-8000-0000000000d3', 'direct', 'support', pg_temp.id('host')), ('49311449-0000-4000-8000-0000000000d4', 'direct', 'direct', pg_temp.id('host'));
INSERT INTO public.support_tickets (id, requester_user_id, subject, conversation_id) VALUES ('49311449-0000-4000-8000-0000000000e1', pg_temp.id('host'), 'Payout question', '49311449-0000-4000-8000-0000000000d3');
INSERT INTO public.brands (id, account_id, name, slug, created_at) VALUES ('49311449-0000-4000-8000-0000000000b1', pg_temp.id('cre'), 'Skybar', 'skybar-4931', now() - interval '5 days');

-- Everything that can happen, once each. Run with the switches off, for a tester, and on.
CREATE FUNCTION pg_temp.everything() RETURNS void LANGUAGE plpgsql AS $f$
DECLARE s text := md5(clock_timestamp()::text); v_mention uuid;
BEGIN
  PERFORM pg_temp.be('own');
  PERFORM public.ops_message_post('49311449-0000-4000-8000-0000000000c1', 'Venue is booked', '{}', NULL, NULL, false, s || '-1');
  UPDATE public.support_tickets SET assigned_staff_id = NULL WHERE id = '49311449-0000-4000-8000-0000000000e1';
  UPDATE public.support_tickets SET assigned_staff_id = pg_temp.id('ada') WHERE id = '49311449-0000-4000-8000-0000000000e1';
  INSERT INTO public.messages (conversation_id, sender_id, content, is_internal) VALUES ('49311449-0000-4000-8000-0000000000d3', pg_temp.id('own'), 'Call them first', true);
  PERFORM public.content_calendar_create('Post ' || s, s || '-2');
  UPDATE public.content_calendar_items SET owner_emails = ARRAY[pg_temp.mail('ben'), pg_temp.mail('own')], updated_by = pg_temp.mail('own') WHERE title = 'Post ' || s;
  PERFORM public.content_calendar_comment_add_with_mentions((SELECT id FROM public.content_calendar_items WHERE title = 'Post ' || s), 'Look at this', ARRAY[pg_temp.mail('ada')], s || '-3');
  PERFORM pg_temp.be(NULL);
  UPDATE public.content_calendar_items SET stage = 'design', copy_text = 'c', copy_approved_by = pg_temp.mail('ben'), copy_approved_at = now(), drive_url = 'https://drive.google.com/x', updated_by = pg_temp.mail('ben') WHERE title = 'Post ' || s;
  INSERT INTO public.messages (conversation_id, sender_id, content) VALUES ('49311449-0000-4000-8000-0000000000d1', pg_temp.id('cre'), 'I can film Friday'), ('49311449-0000-4000-8000-0000000000d4', pg_temp.id('host'), 'not for Mingla');
  DELETE FROM public.venue_listings WHERE brand_id = '49311449-0000-4000-8000-0000000000b1';
  INSERT INTO public.venue_listings (brand_id, slug, name, city, lat, lng, venue_category, claim_status) VALUES ('49311449-0000-4000-8000-0000000000b1', s, 'Skybar Lagos', 'Lagos', 6.4, 3.4, 'restaurant', 'pending_review');
  DELETE FROM public.user_reports WHERE reporter_id = pg_temp.id('host');
  INSERT INTO public.user_reports (reporter_id, reported_user_id, reason, details) VALUES (pg_temp.id('host'), pg_temp.id('loc'), (enum_range(NULL::public.report_reason))[1], 'private words');
  DELETE FROM public.creator_profiles WHERE creator_account_id = pg_temp.id('cre');
  INSERT INTO public.creator_profiles (creator_account_id, display_name) VALUES (pg_temp.id('cre'), 'Cre Films');
  UPDATE public.creator_profiles SET verification = 'review' WHERE creator_account_id = pg_temp.id('cre');
  INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, amount, currency, status, reason, evidence_due_by, raw_event)
    VALUES ('dp_' || s, 'ch', 'acct', '49311449-0000-4000-8000-0000000000b1', 5000, 'gbp', 'needs_response', 'fraudulent', now() + interval '7 days', '{"livemode":true}');
  DELETE FROM public.payout_release_alert_outbox;
  INSERT INTO public.payout_release_alert_outbox (alert_kind, idempotency_key, error_message) VALUES ('paystack_float_shortfall', s, 'inner detail');
  UPDATE public.api_health_alert_state SET last_alert_at = clock_timestamp(), current_state = 'alerting' WHERE service_key = (SELECT min(service_key) FROM public.api_health_alert_state);
  PERFORM public.sms_reply_record_v1('+2348030000001', 'Is it still on?', 'SM' || s);
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
END $f$;

-- S-1 who may touch what
SELECT pg_temp.ok((SELECT count(*) = 15 AND NOT bool_or(enabled) FROM public.push_moments WHERE moment LIKE 'staff\_%'), 'S-1 fifteen moments, all off');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) r, unnest(ARRAY['sms_replies','staff_morning_summaries','staff_group_chat_defaults','staff_moment_people']) t,
  unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) v WHERE has_table_privilege(r, 'public.' || t, v)), 'S-1 no app or server role reads the tables directly');
SELECT pg_temp.ok((SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'staff\_%' OR p.proname LIKE 'sms\_repl%')
  AND has_function_privilege('authenticated', p.oid, 'EXECUTE')) = 'sms_replies_inbox,sms_replies_mark_read,staff_moments_mine', 'S-1 a signed-in person can call three functions');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'staff\_%' OR p.proname LIKE 'sms\_repl%')
  AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR NOT p.prosecdef OR NOT ('search_path=""' = ANY (p.proconfig)))), 'S-1 a stranger can call nothing; every function pins its search path');

-- S-2 off = nothing
SELECT pg_temp.wipe();
SELECT pg_temp.everything();
SELECT pg_temp.ok(pg_temp.ours() = 0, 'S-2 off: no push');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.team_mentions WHERE source_kind = 'ops_activity') AND NOT EXISTS (SELECT 1 FROM public.sms_replies), 'S-2 off: no notice, no stored text');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.notification_outbox WHERE category_key = 'admin.team_mention' AND user_id = pg_temp.id('ada')), 'S-2 off: today''s email still goes');
SELECT pg_temp.be('own');
SELECT pg_temp.ok(public.staff_moments_mine() = '{"on":[]}' AND public.sms_replies_inbox()->>'on' = 'false', 'S-2 off: Admin shows nothing new');

-- S-3 a tester only
INSERT INTO public.push_moment_testers VALUES (pg_temp.id('ada'));
SELECT pg_temp.wipe();
SELECT pg_temp.everything();
SELECT pg_temp.ok(pg_temp.told('admin.%\_%') IS NOT NULL AND (SELECT bool_and(o.user_id = pg_temp.id('ada')) FROM public.notification_outbox o WHERE o.category_key IN ('admin.card_message','admin.ticket_given','admin.ticket_note','admin.content_tag','admin.venue_claim')), 'S-3 only the tester');
SELECT pg_temp.ok(pg_temp.kinds() = 'card_message,content_tag,ticket_given,ticket_note,venue_claim', 'S-3 the tester gets only what is theirs');
DELETE FROM public.push_moment_testers;

-- S-4 on: the right person, and only them
UPDATE public.push_moments SET enabled = true WHERE moment LIKE 'staff\_%' AND moment NOT IN ('staff_status_summary');
SELECT pg_temp.wipe(); DELETE FROM public.sms_replies;
SELECT pg_temp.everything();
SELECT pg_temp.ok(pg_temp.told('admin.card_message') = 'ada', 'S-4 card thread: the watcher, not the author or a revoked watcher');
SELECT pg_temp.ok(pg_temp.told('admin.ticket_given') = 'ada' AND pg_temp.told('admin.ticket_note') = 'ada', 'S-4 ticket given and its note: the ticket''s owner');
SELECT pg_temp.ok(pg_temp.told('admin.content_given') = 'ben', 'S-4 content given: the new owner, not the person who gave it to themselves');
SELECT pg_temp.ok(pg_temp.told('admin.content_ready') = 'own', 'S-4 content ready: Admin owner');
SELECT pg_temp.ok(pg_temp.told('admin.content_tag') = 'ada', 'S-4 content comment: the person tagged');
SELECT pg_temp.ok(pg_temp.told('admin.creator_reply') = 'own', 'S-4 creator writes back: Admin owner when nobody has the card');
SELECT pg_temp.ok(pg_temp.told('admin.venue_claim') = 'ada,ben,own', 'S-4 venue claim: everyone who reviews claims');
SELECT pg_temp.ok(pg_temp.told('admin.report') = 'own' AND pg_temp.told('admin.application') = 'own', 'S-4 report and application: Admin owner');
SELECT pg_temp.ok(pg_temp.told('admin.dispute') = 'own' AND pg_temp.told('admin.payout_stuck') = 'own' AND pg_temp.told('admin.service_down') = 'own', 'S-4 dispute, payout, service: Admin owner');
SELECT pg_temp.ok(pg_temp.told('admin.text_reply') = 'own', 'S-4 text reply: Admin owner for an unknown number');
SELECT pg_temp.ok((SELECT payload->>'title' = 'Customer dispute: £50' AND payload->>'body' LIKE 'Skybar. Answer by %' FROM public.notification_outbox WHERE category_key = 'admin.dispute'), 'S-4 the amount is in its own currency');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox WHERE payload::text LIKE '%private words%' OR payload::text LIKE '%inner detail%' OR payload::text LIKE '%Call them first%'), 'S-4 reporter''s words, error text and note text stay in Admin');
SELECT pg_temp.ok((SELECT bool_and(o.payload->>'deep_link' = 'mingla-business://team/mention/' || (o.payload->>'mention_id') AND m.target_user_id = o.user_id AND m.push AND m.deep_link LIKE 'https://admin.usemingla.com/#/%' AND o.country_code IS NULL)
  FROM public.notification_outbox o JOIN public.team_mentions m ON m.id = (o.payload->>'mention_id')::uuid WHERE o.category_key IN ('admin.card_message','admin.content_tag','admin.venue_claim','admin.dispute','admin.text_reply','admin.ticket_given')), 'S-4 every tap opens that person''s own notice');

-- S-5 once
SELECT pg_temp.wipe();
UPDATE public.creator_profiles SET display_name = 'Cre Films 2' WHERE creator_account_id = pg_temp.id('cre');
UPDATE public.venue_listings SET name = 'Skybar 2' WHERE brand_id = '49311449-0000-4000-8000-0000000000b1';
SELECT public.sms_reply_record_v1('+2348030000001', 'again', 'SM-new');
SELECT pg_temp.ok(pg_temp.ours() = 0, 'S-5 an edit or a second unread text tells nobody again');
SELECT pg_temp.ok(NOT public.sms_reply_record_v1('+2348030000001', 'again', 'SM-new') AND (SELECT count(*) = 1 FROM public.sms_replies WHERE provider_sid = 'SM-new'), 'S-5 the same text delivered twice is one text');
UPDATE public.payout_release_alert_outbox SET alert_revision = 1; UPDATE public.payout_release_alert_outbox SET alert_revision = 2; UPDATE public.payout_release_alert_outbox SET alert_revision = 2;
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.notification_outbox WHERE category_key = 'admin.payout_stuck'), 'S-5 a payout alert that is emailed again is pushed again, once');
SELECT pg_temp.be('own');
SELECT public.ops_message_post('49311449-0000-4000-8000-0000000000c1', 'Ada, look', ARRAY[pg_temp.mail('ada')], NULL, NULL, false, 'once-0001');
SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.ok(pg_temp.told('admin.card_message') IS NULL AND pg_temp.told('business.team_mention') = 'ada', 'S-5 someone tagged gets the tag only');
SELECT pg_temp.wipe();
SELECT public.issue_4734_hand_support_ticket('49311449-0000-4000-8000-0000000000e1', pg_temp.id('ada'), pg_temp.id('ben'));
SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.ok(pg_temp.told('admin.ticket%') IS NULL AND pg_temp.told('business.support_ticket_reply') = 'ben', 'S-5 a hand-off keeps its one push');
SELECT pg_temp.wipe();
UPDATE public.support_tickets SET assigned_staff_id = pg_temp.id('own') WHERE id = '49311449-0000-4000-8000-0000000000e1';
SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.ok(pg_temp.told('admin.ticket_given') IS NULL, 'S-5 taking a ticket yourself is silent');

-- S-6 WhatsApp: everyone keeps the email, one phone rings
SELECT pg_temp.be(NULL); SELECT pg_temp.wipe();
INSERT INTO public.whatsapp_threads (id, wa_e164, profile_name) VALUES ('49311449-0000-4000-8000-0000000000a7', '+2348030000009', 'Tolu');
INSERT INTO public.whatsapp_messages (id, thread_id, direction, kind, body, occurred_at) VALUES ('49311449-0000-4000-8000-0000000000a8', '49311449-0000-4000-8000-0000000000a7', 'inbound', 'text', 'Hello Mingla', now());
SELECT public.whatsapp_4847_notify_unlinked(t, m) FROM public.whatsapp_threads t, public.whatsapp_messages m WHERE t.id = '49311449-0000-4000-8000-0000000000a7' AND m.id = '49311449-0000-4000-8000-0000000000a8';
SELECT pg_temp.ok(pg_temp.told('admin.team_mention') = 'ada,ben,own' AND pg_temp.told('admin.whatsapp_message') = 'own', 'S-6 new number: emails as today, the push to Admin owners');
SELECT pg_temp.wipe(); SELECT pg_temp.be('own');
SELECT public.whatsapp_thread_assign('49311449-0000-4000-8000-0000000000a7', pg_temp.mail('ben'));
SELECT pg_temp.ok(pg_temp.told('admin.whatsapp_message') = 'ben', 'S-6 a chat given to you: you only');

-- S-7 named people, a mute, a switched-off teammate
SELECT pg_temp.be(NULL); SELECT pg_temp.wipe();
INSERT INTO public.staff_moment_people (job, email) SELECT 'creators', email FROM who WHERE n IN ('ben','rev','host') UNION ALL SELECT 'reports', email FROM who WHERE n = 'host';
UPDATE public.creator_profiles SET verification = 'needs_more', review_note = 'More please' WHERE creator_account_id = pg_temp.id('cre');
UPDATE public.creator_profiles SET verification = 'review' WHERE creator_account_id = pg_temp.id('cre');
INSERT INTO public.user_reports (reporter_id, reported_user_id, reason) VALUES (pg_temp.id('loc'), pg_temp.id('host'), (enum_range(NULL::public.report_reason))[1]);
SELECT pg_temp.ok(pg_temp.told('admin.application') = 'ben' AND pg_temp.told('admin.report') = 'own', 'S-7 named people are told; a host or revoked name is ignored');
SELECT pg_temp.wipe();
INSERT INTO public.user_reports (reporter_id, reported_user_id, reason) VALUES (pg_temp.id('loc'), pg_temp.id('own'), (enum_range(NULL::public.report_reason))[1]);
SELECT pg_temp.ok(pg_temp.told('admin.report') IS NULL, 'S-7 a report about a teammate never goes to that teammate');

-- S-8 nothing from before the switch
SELECT pg_temp.ok(NOT public.staff_moment_tell_v1('staff_reports', 'admin.report', pg_temp.id('ada'), NULL, now() - interval '1 minute', 'old', 'x', 'y', 'https://admin.usemingla.com/#/x'), 'S-8 an event from before the switch is not told');
SELECT pg_temp.ok(public.staff_moment_tell_v1('staff_reports', 'admin.report', pg_temp.id('ada'), NULL, now(), 'new', 'x', 'y', 'https://admin.usemingla.com/#/x'), 'S-8 one from after it is');

-- S-9 a broken notifier never breaks the action
ALTER TABLE public.team_mentions ADD CONSTRAINT t4931_break CHECK (false) NOT VALID;
INSERT INTO public.community_content_reports (reporter_user_id, target_type, target_id, reason) VALUES (pg_temp.id('host'), 'post', gen_random_uuid(), 'spam post');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.community_content_reports WHERE reporter_user_id = pg_temp.id('host')), 'S-9 the report is saved even when nobody can be told');
ALTER TABLE public.team_mentions DROP CONSTRAINT t4931_break;

-- S-10 team group chat
SELECT pg_temp.flip('staff_group_chat', false); DELETE FROM public.notification_channel_prefs WHERE category_key = 'business.team_group_message'; DELETE FROM public.staff_group_chat_defaults;
INSERT INTO public.team_threads (id, kind, title, created_by) VALUES ('49311449-0000-4000-8000-0000000000a1', 'group', 'Launch crew', pg_temp.id('own'));
INSERT INTO public.team_thread_members (thread_id, user_id) VALUES ('49311449-0000-4000-8000-0000000000a1', pg_temp.id('own')), ('49311449-0000-4000-8000-0000000000a1', pg_temp.id('ada'));
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_channel_prefs WHERE category_key = 'business.team_group_message'), 'S-10 off: nobody''s switch moves');
INSERT INTO public.notification_channel_prefs (user_id, category_key, channel, enabled) VALUES (pg_temp.id('own'), 'business.team_group_message', 'push', false);
SELECT pg_temp.flip('staff_group_chat');
SELECT pg_temp.ok((SELECT enabled FROM public.notification_channel_prefs WHERE user_id = pg_temp.id('ada') AND category_key = 'business.team_group_message')
  AND NOT (SELECT enabled FROM public.notification_channel_prefs WHERE user_id = pg_temp.id('own') AND category_key = 'business.team_group_message'), 'S-10 on from the start, except for someone who already chose');
INSERT INTO public.team_thread_members (thread_id, user_id) VALUES ('49311449-0000-4000-8000-0000000000a1', pg_temp.id('ben')), ('49311449-0000-4000-8000-0000000000a1', pg_temp.id('host'));
SELECT pg_temp.ok((SELECT string_agg(w.n, ',' ORDER BY w.n) FROM public.notification_channel_prefs p JOIN who w ON w.id = p.user_id WHERE p.category_key = 'business.team_group_message' AND p.enabled) = 'ada,ben', 'S-10 someone who joins later gets it, a non-teammate does not');
UPDATE public.team_thread_members SET muted = true WHERE user_id = pg_temp.id('ben') AND thread_id = '49311449-0000-4000-8000-0000000000a1';
SELECT pg_temp.wipe();
INSERT INTO public.team_messages (id, thread_id, author_id, body_md) VALUES ('49311449-0000-4000-8000-0000000000a2', '49311449-0000-4000-8000-0000000000a1', pg_temp.id('own'), 'Hello all');
SELECT public.team_chat_enqueue('49311449-0000-4000-8000-0000000000a2');
SELECT pg_temp.ok(pg_temp.told('business.team_group_message') = 'ada', 'S-10 a mute stays a mute');
DELETE FROM public.notification_channel_prefs WHERE user_id = pg_temp.id('ada') AND category_key = 'business.team_group_message';
SELECT public.staff_group_chat_sync_v1();
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_channel_prefs WHERE user_id = pg_temp.id('ada') AND category_key = 'business.team_group_message'), 'S-10 switching it off yourself is final');
SELECT pg_temp.flip('staff_group_chat', false);
SELECT pg_temp.ok((SELECT string_agg(w.n, ',') FROM public.notification_channel_prefs p JOIN who w ON w.id = p.user_id WHERE p.category_key = 'business.team_group_message') = 'own', 'S-10 switched off: only what we set is taken back');

-- S-11 status changes and the morning summary
DELETE FROM public.ops_work_people WHERE email = pg_temp.mail('rev');
SELECT pg_temp.wipe(); SELECT pg_temp.be('own');
CREATE FUNCTION pg_temp.move() RETURNS void LANGUAGE sql AS $f$ SELECT public.ops_work_move(c.id, (SELECT s.id FROM public.ops_work_statuses s WHERE s.grp IN ('todo','doing') AND s.archived_at IS NULL AND s.role IS DISTINCT FROM 'review' AND s.id <> c.status_id ORDER BY s.position LIMIT 1), c.revision)
  FROM public.ops_work_cards c WHERE c.id = '49311449-0000-4000-8000-0000000000c1' $f$;
SELECT pg_temp.move();
SELECT pg_temp.ok(pg_temp.told('business.team_mention') = 'ada' AND pg_temp.told('admin.team_mention') = 'ada', 'S-11 off: a status change alerts at once, as today');
SELECT pg_temp.wipe(); SELECT pg_temp.flip('staff_status_summary');
SELECT pg_temp.move();
SELECT pg_temp.ok(pg_temp.told('%') IS NULL AND (SELECT count(*) = 1 FROM public.team_mentions WHERE target_user_id = pg_temp.id('ada') AND event_kind = 'status' AND push), 'S-11 on: no instant alert, still in their list');
SELECT public.ops_message_post('49311449-0000-4000-8000-0000000000c1', 'Ada?', ARRAY[pg_temp.mail('ada')], NULL, NULL, false, 'tag-00002');
SELECT pg_temp.ok(pg_temp.told('business.team_mention') = 'ada' AND pg_temp.told('admin.team_mention') = 'ada', 'S-11 on: a tag still alerts at once');
SELECT pg_temp.be(NULL);
DELETE FROM public.notification_outbox;
INSERT INTO public.brands (account_id, name, slug) VALUES (pg_temp.id('cre'), 'Palm Nights', 'palm-4931'), (pg_temp.id('loc'), 'Test Brand', 'test-4931');
INSERT INTO public.admin_internal_brands (brand_id, is_internal, reason, marked_by) SELECT id, slug = 'test-4931', 'test', 'x' FROM public.brands WHERE slug IN ('test-4931', 'palm-4931');
SELECT date_trunc('day', now() AT TIME ZONE 'UTC' + interval '16 hours') + interval '8 hours' AS local8 \gset
SELECT public.ops_due_digest((:'local8'::timestamp - interval '2 hours') AT TIME ZONE 'UTC');
SELECT pg_temp.ok(pg_temp.told('admin.morning_summary') IS NULL, 'S-11 not before 8 AM');
SELECT public.ops_due_digest(:'local8'::timestamp AT TIME ZONE 'UTC');
SELECT pg_temp.ok(pg_temp.told('admin.morning_summary') = 'ada,ben,own', 'S-11 one summary each at 8 AM on the existing hourly run');
SELECT pg_temp.ok((SELECT payload->>'body' FROM public.notification_outbox WHERE category_key = 'admin.morning_summary' AND user_id = pg_temp.id('ada')) = '1 card changed status. 1 new host: Palm Nights', 'S-11 what it says, without our own test brands');
SELECT public.ops_due_digest((:'local8'::timestamp + interval '1 hour') AT TIME ZONE 'UTC');
SELECT pg_temp.ok((SELECT count(*) = 3 FROM public.notification_outbox WHERE category_key = 'admin.morning_summary'), 'S-11 once a day');
SELECT public.ops_due_digest((:'local8'::timestamp + interval '1 day') AT TIME ZONE 'UTC');
SELECT pg_temp.ok((SELECT count(*) = 3 FROM public.notification_outbox WHERE category_key = 'admin.morning_summary'), 'S-11 nothing new, nothing sent');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM cron.job WHERE jobname = 'issue_4255_due_digest' AND schedule = '0 * * * *') AND NOT EXISTS (SELECT 1 FROM cron.job WHERE command LIKE '%staff%'), 'S-11 no new scheduled job');

-- S-12 texts in Admin
SELECT pg_temp.be('ada');
SELECT pg_temp.ok((SELECT x->>'on' = 'true' AND x->>'unread' = '1' AND x->'items'->0->>'number' = '+2348030000001' AND jsonb_array_length(x->'items'->0->'messages') = 2 FROM public.sms_replies_inbox() x), 'S-12 an Admin reads the texts');
SELECT pg_temp.ok(public.sms_replies_mark_read('+2348030000001') = 2, 'S-12 marking read');
SELECT pg_temp.ok(public.sms_replies_inbox()->>'unread' = '0', 'S-12 marking read (as stored)');
SELECT pg_temp.be('host');
DO $$ BEGIN PERFORM public.sms_replies_inbox(); RAISE EXCEPTION 'FAILED: S-12 a host read the texts'; EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok S-12 a host cannot'; END $$;
DO $$ BEGIN PERFORM public.staff_moments_mine(); RAISE EXCEPTION 'FAILED: S-12 a host read the switches'; EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok S-12 a host sees no staff switches'; END $$;
ROLLBACK;
SELECT 'issue_4931_staff_moments: PASS' AS result;
