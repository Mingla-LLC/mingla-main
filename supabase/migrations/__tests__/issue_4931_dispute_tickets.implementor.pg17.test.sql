-- MINGLA-INVARIANT: I-4931-DISPUTE-ONE-TICKET | issue #4931 | A payment dispute has one support ticket and one Work card, whoever asks first and however often it is reported again.
-- MINGLA-INVARIANT: I-4931-DISPUTE-MONEY-ONLY | issue #4931 | A dispute's ticket, its messages, its unread count and its notices reach only people who may see that brand's payments.
-- MINGLA-INVARIANT: I-4931-DISPUTE-NO-BUYER | issue #4931 | No buyer name, email or card detail is in a dispute's ticket, card or staff notice.
-- MINGLA-INVARIANT: I-4931-DISPUTE-ANSWER-AGAIN | issue #4931 | A dispute that needs an answer again, or sooner, opens the same ticket and card with the new deadline and alerts Support. A host is asked for proof only while an answer can still be sent.
-- MINGLA-INVARIANT: I-4931-DISPUTE-REPLY-GATE | issue #4931 | No money ticket exists before the live notify-support leaves replies on it to the database.
-- MINGLA-INVARIANT: I-4931-DISPUTE-OLD-AGAIN | issue #4931 | A dispute from before the tickets gets none until it needs an answer again, and then one ticket and one card.
-- MINGLA-INVARIANT: I-4931-MONEY-ALERT-THEIRS | issue #4931 | An alert about a dispute or a money ticket is saved only for somebody who may see that money at that moment, whichever version of the functions sends it. Without its saved alert no push goes.
-- MINGLA-INVARIANT: I-4931-DISPUTE-NEVER-IN-PAYMENT | issue #4931 | Making the ticket is never part of recording the dispute: a failure leaves the dispute as it was, is written down, and is tried again.
-- MINGLA-INVARIANT: I-4931-DISPUTE-ALERT-TRUE-NOW | issue #4931 | A host's alert that asks for dispute proof asks only while an answer can still be sent, with the date that is true now. When the time has passed, or the dispute was answered or settled, the row says that, and so does a push that leaves later.
-- MINGLA-INVARIANT: I-4931-DISPUTE-AGAIN-TOLD-ONCE | issue #4931 | Each time a dispute needs an answer again, those who may see the brand's payments get one alert that asks for proof and gives the date. Not a second one because the ticket was closed, and an older alert stops asking.
-- MINGLA-INVARIANT: I-4931-DISPUTE-PROOF-FIELD | issue #4931 | Whether a dispute's ticket still wants proof is a value on the ticket, right for every state of the dispute after each sweep and each opening. No app has to read it from our sentences, and no app role can write it.
-- MINGLA-INVARIANT: I-4931-DISPUTE-REMIND-AGAIN | issue #4931 | "Dispute reply due soon" goes once for each last day, and once more after each reopening, while an answer is awaited, to those who may see the brand's payments.
-- MINGLA-INVARIANT: I-4931-DISPUTE-LINES-IN-ORDER | issue #4931 | What the sweep says in a ticket always comes after what stands there, even when the clock was set back.
-- issue #4931: a payment dispute becomes a support ticket that alerts Mingla and shows on Work (20290325174931).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '110s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.eq(got text, want text, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAILED: % (got [%], want [%])', m, got, want; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE TEMP TABLE who (label text PRIMARY KEY, id uuid);
INSERT INTO who SELECT l, md5('4931-dt-' || l)::uuid FROM unnest(ARRAY['owner','admin','finance','manager','scanner','gone','rival','boss','agent']) l;
CREATE FUNCTION pg_temp.u(l text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM who WHERE label = l $f$;
-- What this person's own app gets.
CREATE FUNCTION pg_temp.as_(l text, q text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text; v_id uuid := pg_temp.u(l);
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_id::text, true), set_config('request.jwt.claims', json_build_object('sub', v_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN EXECUTE q INTO v; EXCEPTION WHEN OTHERS THEN v := 'ERROR ' || SQLERRM; END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
SELECT md5('4931-dt-brand')::uuid AS b, md5('4931-dt-brand2')::uuid AS b2 \gset

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role) SELECT id, 'dt-' || label || '@example.test', 'authenticated', 'authenticated' FROM who;
INSERT INTO public.creator_accounts (id, email) SELECT id, 'dt-' || label || '@example.test' FROM who ON CONFLICT DO NOTHING;
INSERT INTO public.brands (id, account_id, name, slug, default_timezone) VALUES
  (:'b', pg_temp.u('owner'), 'Lagos Nights', 'dt-lagos-nights', 'Africa/Lagos'), (:'b2', pg_temp.u('rival'), 'Rival', 'dt-rival', 'Europe/London');
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at, removed_at)
SELECT :'b', pg_temp.u(l), r, now(), now(), x FROM (VALUES ('owner','brand_owner',NULL::timestamptz), ('admin','brand_admin',NULL), ('finance','finance_manager',NULL),
  ('manager','event_manager',NULL), ('scanner','scanner',NULL), ('gone','brand_admin',now())) t(l, r, x);
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at) VALUES (:'b2', pg_temp.u('rival'), 'brand_owner', now(), now());
SET LOCAL session_replication_role = origin;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('dt-boss@example.test', 'admin', 'active', now());
INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES ('dt-agent@example.test', 'growth', 'active', now());
INSERT INTO public.support_staff (user_id, enabled, available, role) VALUES (pg_temp.u('agent'), true, true, 'staff');
UPDATE public.ops_request_settings SET owner_emails = ARRAY['dt-boss@example.test', 'dt-agent@example.test'] WHERE id;

-- The payment functions' own rows, with what the processor sends about the buyer.
CREATE FUNCTION pg_temp.stripe(p text, p_brand uuid DEFAULT md5('4931-dt-brand')::uuid, p_due timestamptz DEFAULT '2031-06-07 16:00+00', p_live boolean DEFAULT true) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, amount, currency, status, reason, evidence_due_by, raw_event)
  VALUES (p, 'ch_1', 'acct_1', p_brand, 5000, 'gbp', 'needs_response', 'fraudulent', p_due,
    jsonb_build_object('livemode', p_live, 'evidence', '{"customer_name": "Ada Obi", "customer_email_address": "ada@buyer.test", "last4": "4242"}'::jsonb))
$f$;
CREATE FUNCTION pg_temp.paystack(p text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.paystack_disputes (paystack_dispute_id, transaction_reference, brand_id, amount_cents, currency, status, response_due_by, raw_event)
  VALUES (p, 'ref_' || p, md5('4931-dt-brand')::uuid, 1250050, 'ngn', 'pending', '2031-06-07 08:30+00', '{"customer": {"first_name": "Ada", "email": "ada@buyer.test"}}')
$f$;
CREATE FUNCTION pg_temp.ticket(p text) RETURNS public.support_tickets LANGUAGE sql AS
$f$ SELECT s FROM public.support_tickets s JOIN private.dispute_tickets t ON t.ticket_id = s.id WHERE t.dispute_id = p $f$;
CREATE FUNCTION pg_temp.cards(p text) RETURNS SETOF public.ops_work_cards LANGUAGE sql AS
$f$ SELECT w.* FROM public.ops_work_cards w JOIN public.ops_work_links l ON l.card_id = w.id AND l.kind = 'support_conversation' WHERE l.target_id = (pg_temp.ticket(p)).id $f$;
CREATE FUNCTION pg_temp.lines(p text) RETURNS text LANGUAGE sql AS
$f$ SELECT replace(string_agg(m.content, ' | ' ORDER BY m.created_at, m.message_type DESC), U&'\00A0', ' ') FROM public.messages m WHERE m.conversation_id = (pg_temp.ticket(p)).conversation_id AND NOT m.is_internal $f$;
-- Who in Support was pushed about this dispute's card, and how often.
CREATE FUNCTION pg_temp.pushed(p_card uuid) RETURNS text LANGUAGE sql AS
$f$ SELECT COALESCE(string_agg(w.label || ' ' || (o.payload->>'title') || ' / ' || (o.payload->>'body'), ' ## ' ORDER BY o.created_at, o.id), 'nobody')
      FROM public.notification_outbox o JOIN who w ON w.id = o.user_id JOIN public.team_mentions m ON m.id = (o.payload->>'mention_id')::uuid
     WHERE o.category_key = 'admin.dispute' AND m.deep_link LIKE '%card=' || p_card || '%' AND o.payload->>'deep_link' = 'mingla-business://team/mention/' || m.id $f$;
-- What the host's people are told when it needs an answer again: who, and each text once.
CREATE FUNCTION pg_temp.told(p text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE((SELECT string_agg(who || ': ' || x, ' ## ' ORDER BY x) FROM (
    SELECT replace((o.payload->'legacy'->>'title') || ' / ' || (o.payload->'legacy'->>'body'), U&'\00A0', ' ') AS x, string_agg(w.label, ',' ORDER BY w.label) AS who
      FROM public.notification_outbox o JOIN who w ON w.id = o.user_id
     WHERE o.payload->'legacy'->>'type' = 'business.dispute_action_needed' AND o.payload->'legacy'->'data'->>'disputeId' = p GROUP BY 1) y), 'nobody') $f$;
CREATE FUNCTION pg_temp.sweep(p timestamptz DEFAULT now()) RETURNS text LANGUAGE sql AS $f$ SELECT public.dispute_ticket_sweep_v1(p)::text $f$;

-- ── who may run it ──────────────────────────────────────────────────────────
SELECT pg_temp.ok(NOT has_function_privilege(r, f, 'EXECUTE'), format('DT-1 %s cannot run %s', r, f))
  FROM unnest(ARRAY['anon','authenticated']) r, unnest(ARRAY['public.dispute_ticket_sweep_v1(timestamptz,boolean)', 'public.dispute_ticket_make_v1(text,text)', 'public.dispute_card_make_v1(text,text)',
    'public.dispute_ticket_follow_v1(text,text)', 'public.dispute_card_words_v1(text,text,text,text,text,timestamptz,text)', 'public.dispute_card_todo_v1(text,text,boolean)',
    'public.dispute_card_reopen_v1(uuid,uuid)', 'public.dispute_support_alert_v1(text,text,uuid,uuid,text)', 'public.money_ticket_reply_v1(uuid,uuid)']) f;
SELECT pg_temp.ok(has_function_privilege('service_role', 'public.dispute_ticket_sweep_v1(timestamptz,boolean)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.dispute_ticket_open_v1(text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.dispute_ticket_open_v1(text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.support_sees_money_v1(uuid)', 'EXECUTE'), 'DT-1 the server sweeps, a signed-in person opens');
SELECT pg_temp.ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'private.dispute_tickets'::regclass)
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'private.dispute_ticket_gate'::regclass) AND NOT has_table_privilege('authenticated', 'private.dispute_ticket_gate', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'private.dispute_tickets', 'SELECT') AND NOT has_table_privilege('authenticated', 'private.payment_disputes_v1', 'SELECT'), 'DT-1 nobody reads the list of disputes from an app');
SELECT pg_temp.eq((SELECT count(*)::text FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
  WHERE t.tgrelid IN ('public.stripe_disputes'::regclass, 'public.paystack_disputes'::regclass) AND p.prosrc ~ 'dispute_ticket'), '0', 'DT-1 nothing about tickets runs inside a payment');

-- ── both processors ─────────────────────────────────────────────────────────
SELECT pg_temp.stripe('dp_one'), pg_temp.paystack('7001');
-- An older notify-support tells the whole team about every reply, so nothing is made while it is the live one.
DELETE FROM private.dispute_ticket_gate;
SELECT pg_temp.eq(pg_temp.sweep() || COALESCE(pg_temp.as_('owner', 'SELECT public.dispute_ticket_open_v1(''dp_one'')'), ' none'), '{"waiting": true} none', 'DT-14 no money ticket before the new notify-support is live, by the sweep or by a person');
SELECT pg_temp.eq((SELECT count(*) FROM public.support_tickets WHERE money_only) || ' ' || (SELECT count(*) FROM private.dispute_tickets WHERE dispute_id IN ('dp_one', '7001')), '0 0', 'DT-14 and nothing is counted as tried');
SELECT pg_temp.eq(public.dispute_ticket_sweep_v1(now(), true)::text, '{"done": 2, "failed": []}', 'DT-2 one sweep takes both processors'' disputes');
SELECT pg_temp.eq((s).subject || ' / ' || (s).visibility || ' / ' || (s).status || ' / ' || (s).money_only || ' / ' || (s).brand_id, w, 'DT-2 the ticket: ' || p)
  FROM (VALUES ('dp_one', '£50 dispute / brand / new / true / ' || :'b'),
               ('7001', '₦12,500.50 dispute / brand / new / true / ' || :'b')) v(p, w), LATERAL (SELECT pg_temp.ticket(p) AS s) t;
SELECT pg_temp.eq(pg_temp.lines('dp_one'), 'A buyer disputed a £50 payment. Send us your proof here before Sat 7 Jun, 5:00 PM: what they bought, your messages with them, and anything that shows they came or got what they paid for. We''ll help you answer the dispute in Stripe.', 'DT-2 Stripe: the host answers with our help, in their own time zone');
SELECT pg_temp.ok(pg_temp.lines('7001') LIKE '%before Sat 7 Jun, 9:30 AM:%We''ll answer Paystack for you. If nobody answers in time, the money goes back to the buyer.', 'DT-2 Paystack: Mingla answers');
SELECT pg_temp.eq((SELECT string_agg(due_on || ' ' || status || ' ' || kind || ' ' || title, ' ## ') FROM pg_temp.cards('dp_one')), '2031-06-07 todo ticket Lagos Nights: £50 payment dispute (Stripe)', 'DT-3 one card, due when the dispute is');
SELECT pg_temp.eq((SELECT instructions FROM pg_temp.cards('7001')), E'Brand: Lagos Nights\nAmount: ₦12,500.50 (NGN)\nPaid through: Paystack\nDispute: 7001\nAnswer before: Sat 7 Jun 2031, 08:30 UTC\n\nMingla answers Paystack disputes. Get the host''s proof in the linked conversation, then answer Paystack before the deadline. With no answer, the money goes back to the buyer.', 'DT-3 the card has the brand, amount, currency, processor and deadline');
SELECT pg_temp.ok((SELECT instructions FROM pg_temp.cards('dp_one')) LIKE '%Paid through: Stripe%The host answers Stripe disputes with our help.%', 'DT-3 the Stripe card says who answers');
SELECT pg_temp.eq((SELECT count(*)::text FROM public.ops_work_links l WHERE l.card_id = (SELECT id FROM pg_temp.cards('dp_one')) AND (l.kind, l.target_id) IN (('brand', :'b'::uuid), ('support_conversation', (pg_temp.ticket('dp_one')).id))), '2', 'DT-3 linked to the ticket and the brand');
SELECT pg_temp.eq((SELECT string_agg(DISTINCT w.label, ',' ORDER BY w.label) FROM public.notification_outbox o JOIN who w ON w.id = o.user_id
  WHERE o.category_key = 'business.support_new_ticket' AND o.payload->>'ticket_id' = (pg_temp.ticket('dp_one')).id::text), 'agent', 'DT-4 Support hears as it does about every new request');
SELECT pg_temp.ok((SELECT count(*) FROM public.team_mentions m JOIN public.ops_work_events e ON e.id = m.source_id WHERE e.card_id = (SELECT id FROM pg_temp.cards('dp_one'))) > 0, 'DT-4 and the card tells its owners in Admin');
SELECT pg_temp.ok((SELECT bool_and(m.body_excerpt = 'New request: Lagos Nights: £50 payment dispute (Stripe)') FROM public.team_mentions m JOIN public.ops_work_events e ON e.id = m.source_id WHERE e.card_id = (SELECT id FROM pg_temp.cards('dp_one'))), 'DT-4 which names the brand');
-- Without ids and times: a random one can hold the same letters.
SELECT pg_temp.eq((SELECT count(*)::text FROM (
    SELECT row_to_json(s)::text AS x FROM public.support_tickets s WHERE money_only UNION ALL SELECT row_to_json(w)::text FROM public.ops_work_cards w UNION ALL SELECT payload::text FROM public.notification_outbox
    UNION ALL SELECT content FROM public.messages UNION ALL SELECT name FROM public.conversations UNION ALL SELECT row_to_json(l)::text FROM public.ops_agent_log l) a WHERE regexp_replace(x, '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d\d:\d\d:\d\d(\.\d+)?', '', 'g') ~* 'ada|buyer\.test|4242'), '0', 'DT-5 no buyer name, email or card detail anywhere');

SELECT pg_temp.eq((SELECT string_agg(DISTINCT o.payload->>'subject', ' ## ') FROM public.notification_outbox o WHERE o.category_key = 'business.support_new_ticket' AND o.payload->>'ticket_id' = (pg_temp.ticket('7001')).id::text),
  'Lagos Nights: ₦12,500.50 payment dispute (Paystack)', 'DT-2 the title is short for a phone, and Support''s notice still names the brand');
SELECT pg_temp.ok(count(*) = 2 AND bool_and(m.sender_display_name_snapshot IS NULL AND m.sender_role_snapshot = 'Mingla Support'), 'DT-2 the host reads Mingla Support once, not twice')
  FROM public.messages m WHERE m.conversation_id IN ((pg_temp.ticket('dp_one')).conversation_id, (pg_temp.ticket('7001')).conversation_id);

-- ── never two ───────────────────────────────────────────────────────────────
SELECT pg_temp.eq(pg_temp.sweep(), '{"done": 0, "failed": []}', 'DT-6 the next minute has nothing to do');
UPDATE public.stripe_disputes SET status = 'under_review', updated_at = now(), raw_event = raw_event || '{"again": 1}' WHERE stripe_dispute_id = 'dp_one';
UPDATE public.paystack_disputes SET status = 'awaiting-bank-feedback' WHERE paystack_dispute_id = '7001';
SELECT pg_temp.sweep();
SELECT pg_temp.eq(pg_temp.as_(l, 'SELECT public.dispute_ticket_open_v1(''dp_one'')'), (pg_temp.ticket('dp_one')).id::text, 'DT-6 the alert opens the same ticket for ' || l) FROM unnest(ARRAY['owner','admin','finance']) l;
SELECT pg_temp.eq((SELECT count(*) FROM public.support_tickets WHERE money_only) || ' ' || (SELECT count(*) FROM pg_temp.cards('dp_one')) || ' ' || (SELECT count(*) FROM pg_temp.cards('7001')), '2 1 1', 'DT-6 reported again, updated and opened by three people: still one ticket and one card each');
-- The card was finished by a person: the dispute does not come back as a second one.
SELECT public.ops_auto_card_close((SELECT id FROM pg_temp.cards('7001')), 'Done.', '[]');
SELECT pg_temp.sweep();
SELECT pg_temp.eq((SELECT count(*)::text FROM pg_temp.cards('7001')), '1', 'DT-6 a finished card is not made again');

-- ── opened before the sweep ─────────────────────────────────────────────────
SELECT pg_temp.stripe('dp_early');
SELECT pg_temp.as_('finance', 'SELECT public.dispute_ticket_open_v1(''dp_early'')') AS early \gset
SELECT pg_temp.eq(:'early', (pg_temp.ticket('dp_early')).id::text, 'DT-7 an alert opened at once makes the ticket');
SELECT pg_temp.eq(pg_temp.sweep(), '{"done": 1, "failed": []}', 'DT-7 the sweep then finds that one and adds its card');
SELECT pg_temp.eq((SELECT count(*) FROM private.dispute_tickets WHERE provider = 'stripe' AND ticket_id IS NOT NULL) || ' ' || (SELECT count(*) FROM pg_temp.cards('dp_early')), '2 1', 'DT-7 never a second');

-- ── who may see it ──────────────────────────────────────────────────────────
SELECT pg_temp.eq(pg_temp.as_(l, 'SELECT public.dispute_ticket_open_v1(''dp_one'')'), NULL, 'DT-8 not opened for ' || l) FROM unnest(ARRAY['manager','scanner','gone','rival']) l;
SELECT pg_temp.stripe('dp_hidden');
SELECT pg_temp.eq(pg_temp.as_('manager', 'SELECT public.dispute_ticket_open_v1(''dp_hidden'')'), NULL, 'DT-8 and somebody without it cannot make one');
SELECT pg_temp.eq((pg_temp.ticket('dp_hidden')).id::text, NULL, 'DT-8 none was made');
CREATE TEMP TABLE sees AS SELECT l, pg_temp.as_(l, format('SELECT (SELECT count(*) FROM public.support_tickets WHERE id = %1$L) || '' '' || (SELECT count(*) FROM public.conversations WHERE id = %2$L) || '' '' || (SELECT count(*) FROM public.messages WHERE conversation_id = %2$L)
    || '' '' || (SELECT count(*) FROM public.my_unread_counts() WHERE conversation_id = %2$L) || '' '' || public.issue_4382_customer_can_view_ticket(%1$L, auth.uid())', (pg_temp.ticket('dp_one')).id, (pg_temp.ticket('dp_one')).conversation_id)) AS v FROM who JOIN unnest(ARRAY['owner','admin','finance','manager','scanner','gone','rival']) l ON l = label;
SELECT pg_temp.eq((SELECT string_agg(l || '=' || v, ', ' ORDER BY l) FROM sees), 'admin=1 1 2 1 true, finance=1 1 2 1 true, gone=0 0 0 0 false, manager=0 0 0 0 false, owner=1 1 2 1 true, rival=0 0 0 0 false, scanner=0 0 0 0 false', 'DT-8 ticket, chat, messages and count: only with the money');
DO $w$
DECLARE l text; v text;
BEGIN
  FOREACH l IN ARRAY ARRAY['manager','scanner','rival','finance'] LOOP
    BEGIN PERFORM public.issue_4382_post_support_message((pg_temp.ticket('dp_one')).id, pg_temp.u(l), false, 'Here is my proof'); v := 'sent';
    EXCEPTION WHEN OTHERS THEN v := SQLERRM; END;
    PERFORM pg_temp.eq(v, CASE l WHEN 'finance' THEN 'sent' ELSE 'forbidden' END, 'DT-8 writing in it: ' || l);
  END LOOP;
END $w$;
DELETE FROM public.notification_outbox;
UPDATE public.support_tickets SET next_update_at = now() + interval '1 day', next_update_note = 'With Stripe' WHERE id = (pg_temp.ticket('dp_one')).id;
SELECT pg_temp.eq((SELECT string_agg(w.label, ',' ORDER BY w.label) FROM public.notification_outbox o JOIN who w ON w.id = o.user_id WHERE o.category_key = 'business.support_status_changed'), 'admin,boss,finance,owner', 'DT-8 its notices go to them alone (a Mingla admin is on every brand)');
-- An ordinary shared ticket is still the whole team's.
UPDATE public.support_tickets SET money_only = false WHERE id = (pg_temp.ticket('dp_one')).id;
SELECT pg_temp.eq(pg_temp.as_('scanner', format('SELECT count(*) FROM public.messages WHERE conversation_id = %L', (pg_temp.ticket('dp_one')).conversation_id)), '3', 'DT-8 a shared ticket about anything else reads as before');
UPDATE public.support_tickets SET money_only = true WHERE id = (pg_temp.ticket('dp_one')).id;
-- Mingla's reply: the queue has it, with the message, for the same people and with notify-support's own key.
DELETE FROM public.notification_outbox;
SELECT public.issue_4382_post_support_message((pg_temp.ticket('dp_one')).id, pg_temp.u('agent'), true, 'Thank you, we have it.', p_sender_display_name => 'Bola') ->> 'message_id' AS reply \gset
SELECT pg_temp.eq((SELECT string_agg(w.label, ',' ORDER BY w.label) FROM public.notification_outbox o JOIN who w ON w.id = o.user_id WHERE o.payload->'legacy'->>'type' = 'business.support_message'), 'admin,boss,finance,owner', 'DT-15 a reply is told to those who may see the money, never to the rest of the team');
SELECT pg_temp.eq((SELECT o.category_key || ' ' || o.status || ' ' || o.idempotency_key || ' | ' || (l->>'title') || ' | ' || (l->>'body') || ' | ' || (l->>'deepLink') || ' ' || (l->>'idempotencyKey') || ' ' || (l->>'quietHoursRetry') || ' ' || (l->'words'->>'outcome') || ' ' || (l->'data')::text
    FROM public.notification_outbox o, LATERAL (SELECT o.payload->'legacy' AS l) x WHERE o.user_id = pg_temp.u('finance')),
  (SELECT format('legacy_quiet_hours_push pending quiet_hours:%1$s | Bola · Mingla Support | Bola replied on: £50 dispute | mingla-business://support/%2$s %1$s false staff {"ticketId": "%2$s"}', 'business.support_message:' || :'reply' || ':' || pg_temp.u('finance'), (pg_temp.ticket('dp_one')).id)), 'DT-15 the same alert notify-support sends about any other ticket');
SELECT public.issue_4382_post_support_message((pg_temp.ticket('dp_one')).id, pg_temp.u('agent'), true, 'For us only', p_is_internal => true);
SELECT pg_temp.eq((SELECT count(*)::text FROM public.notification_outbox WHERE payload->'legacy'->>'type' = 'business.support_message'), '4', 'DT-15 a note for the team tells no host');
UPDATE public.support_tickets SET money_only = false WHERE id = (pg_temp.ticket('dp_one')).id;
SELECT public.issue_4382_post_support_message((pg_temp.ticket('dp_one')).id, pg_temp.u('agent'), true, 'About anything else');
SELECT pg_temp.eq((SELECT count(*)::text FROM public.notification_outbox WHERE payload->'legacy'->>'type' = 'business.support_message'), '4', 'DT-15 any other reply is still notify-support''s');
UPDATE public.support_tickets SET money_only = true WHERE id = (pg_temp.ticket('dp_one')).id;

-- ── a new deadline, then settled ────────────────────────────────────────────
UPDATE public.stripe_disputes SET evidence_due_by = '2031-06-10 11:00+00' WHERE stripe_dispute_id = 'dp_early';
SELECT pg_temp.sweep(), pg_temp.sweep();
SELECT pg_temp.eq((SELECT due_on || ' ' || (instructions LIKE '%Answer before: Tue 10 Jun 2031, 11:00 UTC%') || ' ' || (SELECT count(*) FROM public.ops_work_events e WHERE e.card_id = c.id AND e.action = 'redated') FROM pg_temp.cards('dp_early') c), '2031-06-10 true 1', 'DT-9 a new deadline moves the card once');
SELECT pg_temp.ok(pg_temp.lines('dp_early') LIKE '%| The new deadline is Tue 10 Jun, 12:00 PM.', 'DT-9 and is said once in the conversation');
SELECT (pg_temp.ticket('dp_early')).status AS st \gset
UPDATE public.stripe_disputes SET status = 'won' WHERE stripe_dispute_id = 'dp_early';
SELECT pg_temp.sweep(), pg_temp.sweep();
SELECT pg_temp.ok(pg_temp.lines('dp_early') LIKE '%| This dispute was won. The payment stays with the host.', 'DT-10 the result is said in the conversation');
SELECT pg_temp.eq((SELECT string_agg(e.body, ' | ') FROM public.ops_work_events e WHERE e.card_id = (SELECT id FROM pg_temp.cards('dp_early')) AND e.action = 'note'), 'This dispute was won. The payment stays with the host.', 'DT-10 and once on the card');
SELECT pg_temp.eq((pg_temp.ticket('dp_early')).status || ' ' || (SELECT status FROM pg_temp.cards('dp_early')), :'st' || ' todo', 'DT-10 neither is closed for a person');
UPDATE public.paystack_disputes SET is_resolved = true, resolution = 'declined' WHERE paystack_dispute_id = '7001';
SELECT pg_temp.sweep();
UPDATE public.paystack_disputes SET resolution = 'merchant-accepted' WHERE paystack_dispute_id = '7001';
SELECT pg_temp.sweep();
SELECT pg_temp.ok(pg_temp.lines('7001') LIKE '%| This dispute was answered. The buyer''s bank decides now. | This dispute was lost. The money goes back to the buyer.', 'DT-10 Paystack: answered is not decided');
-- Settled before it had a ticket: nothing to ask the host for.
SELECT pg_temp.stripe('dp_over'); UPDATE public.stripe_disputes SET status = 'lost' WHERE stripe_dispute_id = 'dp_over';
SELECT pg_temp.eq(pg_temp.sweep() || COALESCE(pg_temp.as_('owner', 'SELECT public.dispute_ticket_open_v1(''dp_over'')'), ' none'), '{"done": 0, "failed": []} none', 'DT-10 a dispute that is over gets no ticket');

-- ── it cannot be made ───────────────────────────────────────────────────────
SELECT pg_temp.stripe('dp_bad'), pg_temp.paystack('7002');
SELECT md5(row_to_json(d)::text) AS was FROM public.stripe_disputes d WHERE stripe_dispute_id = 'dp_bad' \gset
CREATE FUNCTION pg_temp.refuse() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.subject LIKE '£%' THEN RAISE EXCEPTION 'support is down'; END IF; RETURN NEW; END $f$;
CREATE TRIGGER dt_refuse BEFORE INSERT ON public.support_tickets FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse();
SELECT pg_temp.eq(pg_temp.sweep(), '{"done": 1, "failed": ["stripe:dp_bad"]}', 'DT-11 one that fails does not stop the others');
SELECT pg_temp.eq((SELECT md5(row_to_json(d)::text) FROM public.stripe_disputes d WHERE stripe_dispute_id = 'dp_bad'), :'was', 'DT-11 the dispute is exactly as the payment left it');
SELECT pg_temp.ok((SELECT attempts = 1 AND last_error LIKE 'ticket: % support is down' AND next_try_at = now() + interval '2 minutes' FROM private.dispute_tickets WHERE dispute_id = 'dp_bad'), 'DT-11 what went wrong is written down');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.ops_agent_log WHERE outcome = 'stopped' AND detail->>'dispute_id' = 'dp_bad' AND summary LIKE '%support is down%'), 'DT-11 and shows in the Work log');
SELECT pg_temp.eq(pg_temp.sweep(now() + interval '1 minute'), '{"done": 0, "failed": []}', 'DT-11 it waits before the next try');
SELECT pg_temp.eq(pg_temp.sweep(now() + interval '2 minutes'), '{"done": 0, "failed": ["stripe:dp_bad"]}', 'DT-11 and tries again');
SELECT pg_temp.eq(pg_temp.as_('owner', 'SELECT public.dispute_ticket_open_v1(''dp_bad'')'), 'ERROR support is down', 'DT-11 the person who opens it is told, and can retry');
DROP TRIGGER dt_refuse ON public.support_tickets;
SELECT pg_temp.sweep(now() + interval '20 minutes');
SELECT pg_temp.ok((SELECT ticket_id IS NOT NULL AND card_id IS NOT NULL AND attempts = 0 AND last_error IS NULL FROM private.dispute_tickets WHERE dispute_id = 'dp_bad'), 'DT-11 once Support is back it gets its ticket and card');
-- No teammate can own the card: the ticket stands, and the card follows.
UPDATE public.admin_users SET status = 'revoked' WHERE email = 'dt-boss@example.test'; UPDATE public.admin_team_members SET status = 'revoked' WHERE email = 'dt-agent@example.test';
SELECT pg_temp.stripe('dp_alone');
SELECT pg_temp.eq(pg_temp.sweep(), '{"done": 0, "failed": ["stripe:dp_alone"]}', 'DT-12 a card nobody can own is a failure somebody sees');
SELECT pg_temp.ok((pg_temp.ticket('dp_alone')).id IS NOT NULL AND (SELECT last_error LIKE '%dispute_card_has_no_owner' FROM private.dispute_tickets WHERE dispute_id = 'dp_alone'), 'DT-12 the ticket stands meanwhile');
UPDATE public.admin_users SET status = 'active' WHERE email = 'dt-boss@example.test'; UPDATE public.admin_team_members SET status = 'active' WHERE email = 'dt-agent@example.test';
SELECT pg_temp.sweep(now() + interval '3 minutes');
SELECT pg_temp.eq((SELECT count(*)::text FROM pg_temp.cards('dp_alone')), '1', 'DT-12 the card is made when somebody can');

-- ── left alone ──────────────────────────────────────────────────────────────
SELECT pg_temp.stripe('dp_test', p_live => false), pg_temp.paystack('7003'), pg_temp.stripe('dp_old');
UPDATE public.paystack_disputes SET raw_event = raw_event || '{"domain": "test"}' WHERE paystack_dispute_id = '7003';
-- As the migration writes down those it finds.
INSERT INTO private.dispute_tickets (provider, dispute_id, before_state) SELECT provider, dispute_id, state FROM private.payment_disputes_v1 WHERE dispute_id = 'dp_old';
SELECT pg_temp.eq(pg_temp.sweep(), '{"done": 0, "failed": []}', 'DT-13 test payments of both processors, and disputes from before this: nothing by itself');
SELECT pg_temp.eq(pg_temp.as_('owner', format('SELECT public.dispute_ticket_open_v1(%L)', p)), NULL, 'DT-13 opening a test payment''s alert makes none: ' || p) FROM unnest(ARRAY['dp_test', '7003']) p;
UPDATE public.paystack_disputes SET raw_event = raw_event || '{"domain": "live"}' WHERE paystack_dispute_id = '7003';
SELECT pg_temp.eq(pg_temp.sweep(), '{"done": 1, "failed": []}', 'DT-13 a live Paystack payment is not a test');
SELECT pg_temp.ok(pg_temp.as_('owner', 'SELECT public.dispute_ticket_open_v1(''dp_old'')') = (pg_temp.ticket('dp_old')).id::text, 'DT-13 an old alert still leads to a ticket when it is opened');
DELETE FROM public.support_tickets WHERE id = (pg_temp.ticket('dp_old')).id;
SELECT pg_temp.sweep();
SELECT pg_temp.eq((SELECT count(*)::text FROM private.dispute_tickets WHERE dispute_id = 'dp_old' AND ticket_id IS NULL), '1', 'DT-13 an erased ticket is not made again');

-- ── it needs an answer again ────────────────────────────────────────────────
CREATE FUNCTION pg_temp.set_(p text, p_status text, p_due timestamptz) RETURNS text LANGUAGE sql AS $f$
  UPDATE public.stripe_disputes SET status = p_status, evidence_due_by = p_due WHERE stripe_dispute_id = p;
  SELECT pg_temp.sweep(); SELECT pg_temp.sweep() $f$;
CREATE FUNCTION pg_temp.finish(p text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.ops_auto_card_close((SELECT id FROM pg_temp.cards(p)), 'Done.', '[]');
  UPDATE public.support_tickets SET status = 'closed', resolved_at = now() WHERE id = (pg_temp.ticket(p)).id $f$;
CREATE FUNCTION pg_temp.stands(p text) RETURNS text LANGUAGE sql AS $f$
  SELECT (SELECT count(*) FROM public.support_tickets WHERE brand_id = md5('4931-dt-brand')::uuid AND conversation_id IN (SELECT conversation_id FROM public.messages) AND id = (pg_temp.ticket(p)).id) || ' ticket ' || (pg_temp.ticket(p)).status
    || ', ' || count(*) || ' card ' || string_agg(status || ' ' || due_on || CASE WHEN archived_at IS NULL THEN '' ELSE ' removed' END, ' ') FROM pg_temp.cards(p) $f$;
SELECT pg_temp.stripe('dp_ask'); UPDATE public.stripe_disputes SET status = 'warning_needs_response' WHERE stripe_dispute_id = 'dp_ask';
SELECT pg_temp.sweep(); SELECT pg_temp.finish('dp_ask');
SELECT id AS ask_card FROM pg_temp.cards('dp_ask') \gset
SELECT (pg_temp.ticket('dp_ask')).id AS ask_ticket \gset
SELECT count(*) AS tickets FROM public.support_tickets \gset
DELETE FROM public.notification_outbox;
SELECT pg_temp.eq(pg_temp.set_('dp_ask', 'needs_response', '2031-07-01 16:00+00'), '{"done": 0, "failed": []}', 'DT-16 a question that became a dispute is taken once');
SELECT pg_temp.eq(pg_temp.stands('dp_ask'), '1 ticket open, 1 card todo 2031-07-01', 'DT-16 the same ticket and card are open again, with the new deadline');
SELECT pg_temp.ok((pg_temp.ticket('dp_ask')).id = :'ask_ticket' AND (SELECT id = :'ask_card' FROM pg_temp.cards('dp_ask')) AND (SELECT count(*) = :tickets FROM public.support_tickets), 'DT-16 never a second one');
SELECT pg_temp.ok(pg_temp.lines('dp_ask') LIKE '%for. We''ll help you answer the dispute in Stripe. | This dispute needs an answer again. Send us your proof here before Tue 1 Jul, 5:00 PM.', 'DT-16 said once in the ticket');
SELECT pg_temp.eq(pg_temp.pushed(:'ask_card'), 'agent Customer dispute: £50 / Lagos Nights. Answer by 1 Jul', 'DT-16 Support is alerted once, and it opens the card');
SELECT pg_temp.ok((SELECT instructions LIKE '%Answer before: Tue 1 Jul 2031, 16:00 UTC%Get their proof%' FROM pg_temp.cards('dp_ask')) AND (SELECT count(*) = 1 FROM public.ops_work_events WHERE card_id = :'ask_card' AND action = 'reopened'), 'DT-16 the card says so too');
SELECT pg_temp.eq(pg_temp.told('dp_ask'), 'admin,finance,owner: Send us your dispute proof again / The dispute on your £50 payment needs an answer again. Send us your proof before Tue 1 Jul, 5:00 PM.', 'DT-23 the host gets one alert that says what is needed and by when');
SELECT pg_temp.eq((SELECT count(*)::text FROM public.notification_outbox o WHERE o.category_key = 'business.support_status_changed'), '0', 'DT-23 and not a second one because the ticket was closed');
SELECT pg_temp.ok(COALESCE(current_setting('mingla.support_quiet', true), '') = '', 'DT-23 every other ticket''s notices still go in the same run');
-- Settled, reopened, settled again.
SELECT pg_temp.set_('dp_ask', 'won', '2031-07-01 16:00+00'); SELECT pg_temp.finish('dp_ask');
UPDATE public.ops_work_cards SET archived_at = now(), archived_by = 'dt-boss@example.test', archive_reason = 'Sorted out' WHERE id = :'ask_card';
DELETE FROM public.notification_outbox;
SELECT pg_temp.set_('dp_ask', 'needs_response', '2031-07-09 16:00+00');
SELECT pg_temp.eq(pg_temp.stands('dp_ask'), '1 ticket open, 1 card todo 2031-07-09', 'DT-16 the same after a result, even when the card was removed');
SELECT pg_temp.eq(pg_temp.pushed(:'ask_card'), 'agent Customer dispute: £50 / Lagos Nights. Answer by 9 Jul', 'DT-16 and Support is alerted again');
SELECT pg_temp.set_('dp_ask', 'won', '2031-07-09 16:00+00'), pg_temp.set_('dp_ask', 'lost', '2031-07-09 16:00+00');
SELECT pg_temp.ok(pg_temp.lines('dp_ask') LIKE '%5:00 PM. | This dispute was won. The payment stays with the host. | This dispute needs an answer again. Send us your proof here before Wed 9 Jul, 5:00 PM. | This dispute was won. The payment stays with the host. | This dispute was lost. The money goes back to the buyer.', 'DT-16 each result is said once, the same one again too');
SELECT pg_temp.eq(pg_temp.pushed(:'ask_card'), 'agent Customer dispute: £50 / Lagos Nights. Answer by 9 Jul', 'DT-16 a result pushes nobody');
SELECT pg_temp.ok((SELECT instructions LIKE '%This dispute is settled.%' AND instructions NOT LIKE '%proof%' FROM pg_temp.cards('dp_ask')), 'DT-16 the card stops asking for proof');
-- Its people have left the team since: whoever takes requests now has it.
SELECT pg_temp.finish('dp_ask');
SELECT public.ops_people_set(:'ask_card', ARRAY['gone1@example.test'], ARRAY['gone2@example.test'], 'system@usemingla.com', NULL);
SELECT pg_temp.set_('dp_ask', 'needs_response', '2031-07-10 16:00+00');
SELECT pg_temp.ok((SELECT status = 'todo' FROM pg_temp.cards('dp_ask')) AND NOT 'gone1@example.test' = ANY (public.ops_card_people(:'ask_card', NULL)) AND cardinality(public.ops_card_people(:'ask_card', 'owner')) > 0, 'DT-16 a reopened card has owners who are here');

-- ── a moved deadline ────────────────────────────────────────────────────────
DELETE FROM public.notification_outbox;
SELECT pg_temp.set_('dp_ask', 'needs_response', '2031-07-20 16:00+00');
SELECT pg_temp.eq(pg_temp.stands('dp_ask') || ' ' || pg_temp.pushed(:'ask_card'), '1 ticket open, 1 card todo 2031-07-20 nobody', 'DT-17 a later deadline moves the card and pushes nobody');
SELECT pg_temp.set_('dp_ask', 'needs_response', '2031-06-28 16:00+00');
SELECT pg_temp.eq(pg_temp.stands('dp_ask') || ' ' || pg_temp.pushed(:'ask_card'), '1 ticket open, 1 card todo 2031-06-28 agent Customer dispute: £50 / Lagos Nights. Answer by 28 Jun', 'DT-17 a sooner one moves the card and alerts Support once');

-- The card and the ticket were finished while the answer is still awaited.
SELECT pg_temp.finish('dp_ask');
DELETE FROM public.notification_outbox;
SELECT pg_temp.set_('dp_ask', 'needs_response', '2031-06-30 16:00+00');
SELECT pg_temp.eq(pg_temp.stands('dp_ask') || ' ' || pg_temp.pushed(:'ask_card'), '1 ticket closed, 1 card done 2031-06-28 nobody', 'DT-20 a later deadline opens nothing again and pushes nobody');
SELECT pg_temp.set_('dp_ask', 'needs_response', '2031-06-25 16:00+00');
SELECT pg_temp.eq(pg_temp.stands('dp_ask') || ' ' || pg_temp.pushed(:'ask_card'), '1 ticket open, 1 card todo 2031-06-25 agent Customer dispute: £50 / Lagos Nights. Answer by 25 Jun', 'DT-20 a sooner one opens both again with the new date and alerts Support once');
SELECT pg_temp.ok((SELECT instructions LIKE '%Answer before: Wed 25 Jun 2031, 16:00 UTC%' FROM pg_temp.cards('dp_ask')), 'DT-20 the card says the new deadline');
SELECT pg_temp.set_('dp_ask', 'needs_response', '2031-06-28 16:00+00');

-- ── from before the tickets ─────────────────────────────────────────────────
SELECT pg_temp.stripe(p) FROM unnest(ARRAY['dp_b_won', 'dp_b_asked', 'dp_b_open', 'dp_b_inquiry']) p;
UPDATE public.stripe_disputes SET status = 'won' WHERE stripe_dispute_id = 'dp_b_won';
UPDATE public.stripe_disputes SET status = 'warning_needs_response' WHERE stripe_dispute_id = 'dp_b_inquiry';
INSERT INTO private.dispute_tickets (provider, dispute_id, before_state) SELECT provider, dispute_id, state FROM private.payment_disputes_v1 WHERE starts_with(dispute_id, 'dp_b_');
SELECT count(*) AS b4 FROM public.support_tickets \gset
SELECT pg_temp.eq(pg_temp.set_('dp_b_won', 'lost', '2031-06-07 16:00+00') || pg_temp.set_('dp_b_asked', 'under_review', '2031-06-07 16:00+00') || pg_temp.set_('dp_b_open', 'needs_response', '2031-06-09 16:00+00') || (SELECT count(*) - :b4 FROM public.support_tickets),
  '{"done": 0, "failed": []}{"done": 0, "failed": []}{"done": 0, "failed": []}0', 'DT-21 settled, answered or moved, without needing an answer again: still none');
DELETE FROM public.notification_outbox;
SELECT pg_temp.eq(pg_temp.set_(p, 'needs_response', '2031-07-01 16:00+00') || ' ' || pg_temp.stands(p), '{"done": 0, "failed": []} 1 ticket new, 1 card todo 2031-07-01', 'DT-21 it needs an answer again, one ticket and one card: ' || p)
  FROM unnest(ARRAY['dp_b_won', 'dp_b_asked', 'dp_b_inquiry']) p;
SELECT pg_temp.eq((SELECT count(*) - :b4 FROM public.support_tickets) || ' ' || (SELECT string_agg(w.label, ',') FROM public.notification_outbox o JOIN who w ON w.id = o.user_id
  WHERE o.category_key = 'business.support_new_ticket' AND o.payload->>'ticket_id' = (pg_temp.ticket('dp_b_won')).id::text), '3 agent', 'DT-21 no other one, and Support is alerted once');
SELECT pg_temp.set_('dp_b_won', 'won', '2031-07-01 16:00+00'), pg_temp.set_('dp_b_won', 'needs_response', '2031-07-02 16:00+00');
SELECT pg_temp.eq(pg_temp.stands('dp_b_won') || ' ' || (SELECT count(*) - :b4 FROM public.support_tickets), '1 ticket new, 1 card todo 2031-07-02 3', 'DT-21 and again: the same ones');

-- ── whose alert it is ───────────────────────────────────────────────────────
-- What any version of notify-dispatch does first: save the alert. No push goes without it.
CREATE FUNCTION pg_temp.saved(p_kind text, p_brand uuid, p_data jsonb, p_related uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  DELETE FROM public.notifications n USING who w WHERE n.user_id = w.id;
  INSERT INTO public.notifications (user_id, brand_id, type, title, body, data, related_id, related_type, idempotency_key)
  SELECT id, p_brand, p_kind, 'x', 'y', p_data, p_related, CASE WHEN p_related IS NOT NULL THEN 'support_ticket' END, 'dt:' || gen_random_uuid() FROM who;
  SELECT COALESCE(string_agg(w.label, ',' ORDER BY w.label), 'nobody') INTO v FROM public.notifications n JOIN who w ON w.id = n.user_id;
  RETURN v;
END $f$;
SELECT (pg_temp.ticket('dp_one')).id AS money \gset
SELECT pg_temp.eq(pg_temp.saved('business.support_message', :'b', jsonb_build_object('ticketId', :'money')), 'admin,boss,finance,owner', 'DT-22 an older notify-support tells the whole team about a reply: only those who may see the money get it');
SELECT pg_temp.eq(pg_temp.saved('business.support_status_changed', :'b', '{}', :'money'), 'admin,boss,finance,owner', 'DT-22 found by the ticket it is about, too');
SELECT pg_temp.eq(pg_temp.saved(k, :'b', jsonb_build_object('ticket_id', :'money')), 'agent,boss', 'DT-22 Support''s own: ' || k) FROM unnest(ARRAY['business.support_new_ticket', 'business.support_ticket_reply']) k;
SELECT pg_temp.eq(pg_temp.saved(k, :'b', '{}'), 'admin,boss,finance,owner', 'DT-22 a dispute alert: ' || k) FROM unnest(ARRAY['business.dispute_opened', 'business.dispute_due_soon']) k;
SELECT pg_temp.eq(pg_temp.saved('business.dispute_opened', NULL, '{}'), 'nobody', 'DT-22 a dispute alert that names no brand is nobody''s');
SELECT pg_temp.eq(pg_temp.saved('admin.dispute', NULL, '{}'), 'agent,boss', 'DT-22 the team''s dispute alert stays in the team');
SELECT pg_temp.eq(pg_temp.saved('event_reminder_guest', NULL, '{}'), (SELECT string_agg(label, ',' ORDER BY label) FROM who), 'DT-22 any other alert is left alone');
UPDATE public.support_tickets SET money_only = false WHERE id = :'money';
SELECT pg_temp.eq(pg_temp.saved('business.support_message', :'b', jsonb_build_object('ticketId', :'money')), (SELECT string_agg(label, ',' ORDER BY label) FROM who), 'DT-22 and so is a ticket about anything else');
UPDATE public.support_tickets SET money_only = true WHERE id = :'money';
-- Taken off the brand, or off its money, or off the team, after the alert was queued.
UPDATE public.brand_team_members SET removed_at = now() WHERE brand_id = :'b' AND user_id = pg_temp.u('admin');
UPDATE public.brand_team_members SET role = 'scanner' WHERE brand_id = :'b' AND user_id = pg_temp.u('finance');
UPDATE public.support_staff SET enabled = false WHERE user_id = pg_temp.u('agent');
SELECT pg_temp.eq((SELECT string_agg(w.label, ',' ORDER BY w.label) FROM who w WHERE public.money_alert_theirs_v1(w.id, k, :'b', jsonb_build_object('ticketId', :'money'))), want, 'DT-22 asked again after they were taken off: ' || k)
  FROM (VALUES ('business.support_message', 'boss,owner'), ('business.dispute_won', 'boss,owner'), ('business.support_new_ticket', 'boss')) v(k, want);
UPDATE public.brands SET deleted_at = now() WHERE id = :'b';
SELECT pg_temp.ok(public.money_alert_theirs_v1(pg_temp.u('owner'), 'business.dispute_opened', :'b', '{}') AND NOT public.money_alert_theirs_v1(pg_temp.u('finance'), 'business.dispute_opened', :'b', '{}'), 'DT-22 a deleted brand''s owner still hears of a dispute');
UPDATE public.brands SET deleted_at = NULL WHERE id = :'b';
SELECT pg_temp.ok(has_function_privilege('service_role', 'public.money_alert_theirs_v1(uuid,text,uuid,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.money_alert_theirs_v1(uuid,text,uuid,jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.money_alert_theirs_v1(uuid,text,uuid,jsonb)', 'EXECUTE'), 'DT-22 only the server asks');
UPDATE public.brand_team_members SET removed_at = NULL WHERE brand_id = :'b' AND user_id = pg_temp.u('admin');
UPDATE public.brand_team_members SET role = 'finance_manager' WHERE brand_id = :'b' AND user_id = pg_temp.u('finance');
UPDATE public.support_staff SET enabled = true WHERE user_id = pg_temp.u('agent');

-- ── nothing to ask the host for ─────────────────────────────────────────────
SELECT pg_temp.stripe('dp_review'), pg_temp.stripe('dp_late', p_due => now() - interval '1 day'), pg_temp.paystack('7004');
UPDATE public.stripe_disputes SET status = 'under_review' WHERE stripe_dispute_id = 'dp_review';
UPDATE public.paystack_disputes SET status = 'awaiting-bank-feedback' WHERE paystack_dispute_id = '7004';
SELECT pg_temp.eq(pg_temp.sweep(), '{"done": 3, "failed": []}', 'DT-18 answered or too late: still a ticket and a card');
SELECT pg_temp.ok(pg_temp.lines(p) !~* 'proof|send us' AND (SELECT instructions !~* 'get the' FROM pg_temp.cards(p)), 'DT-18 nobody is asked for proof: ' || p) FROM unnest(ARRAY['dp_review', 'dp_late', '7004']) p;
SELECT pg_temp.eq(pg_temp.lines('dp_review'), 'A buyer disputed a £50 payment. It has been answered, and the buyer''s bank decides now. You don''t need to send anything. We''ll tell you the result here.', 'DT-18 under review');
SELECT pg_temp.ok(pg_temp.lines('dp_late') LIKE 'A buyer disputed a £50 payment. The time to answer it ended on %, so there''s nothing to send now. We''ll tell you the result here.', 'DT-18 past its deadline');
SELECT pg_temp.set_('dp_ask', 'under_review', '2031-06-28 16:00+00');
SELECT pg_temp.ok(pg_temp.lines('dp_ask') LIKE '%| This dispute was answered. The buyer''s bank decides now.' AND (SELECT instructions NOT LIKE '%Get their proof%' FROM pg_temp.cards('dp_ask')), 'DT-18 an open one that is answered stops asking');
SELECT pg_temp.stripe('dp_ends', p_due => now() + interval '1 day'); SELECT pg_temp.sweep();
SELECT pg_temp.set_('dp_ends', 'needs_response', now() - interval '1 minute');
SELECT pg_temp.ok(pg_temp.lines('dp_ends') LIKE '%| The time to answer this dispute has ended, so there''s nothing more to send. We''ll tell you the result here.' AND (SELECT instructions LIKE '%The deadline has passed%' AND instructions NOT LIKE '%Get their proof%' FROM pg_temp.cards('dp_ends')), 'DT-18 an open one whose time runs out stops asking');

-- ── the host's own alerts ───────────────────────────────────────────────────
CREATE FUNCTION pg_temp.alert(p text, p_kind text, p_due timestamptz, p_who text DEFAULT 'owner') RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO public.notifications (user_id, brand_id, type, title, body, short_line, data, related_id, related_type, idempotency_key)
  VALUES (pg_temp.u(p_who), md5('4931-dt-brand')::uuid, p_kind, 'Send us your dispute proof', 'Before the date it came with', 'Send your answer',
    jsonb_strip_nulls(jsonb_build_object('disputeId', p, 'evidenceDueBy', p_due)), p, 'dispute', 'dt23:' || gen_random_uuid()) RETURNING id $f$;
CREATE FUNCTION pg_temp.row_(p uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT replace(title || ' / ' || body || ' / ' || COALESCE(short_line, '-'), U&'\00A0', ' ') FROM public.notifications WHERE id = p $f$;
SELECT pg_temp.stripe('dp_row', p_due => '2031-08-01 16:00+00');
SELECT pg_temp.sweep();
SELECT pg_temp.alert('dp_row', 'business.dispute_action_needed', '2031-08-01 16:00+00') AS a1, pg_temp.alert('dp_row', 'business.dispute_due_soon', '2031-08-01 16:00+00', 'finance') AS a2 \gset
SELECT pg_temp.sweep();
SELECT pg_temp.eq(pg_temp.row_(:'a1'), 'Send us your dispute proof / Before the date it came with / Send your answer', 'DT-24 a true alert is left as it was sent');
DELETE FROM public.notification_outbox;
SELECT pg_temp.set_('dp_row', 'needs_response', '2031-08-05 16:00+00');
SELECT pg_temp.eq(pg_temp.row_(a), 'Send us your dispute proof / Send us your proof for the £50 payment before Tue 5 Aug, 5:00 PM. / Send your answer', 'DT-24 the date moved, and the row has the new one') FROM unnest(ARRAY[:'a1', :'a2']::uuid[]) a;
SELECT pg_temp.eq(pg_temp.told('dp_row'), 'nobody', 'DT-24 a moved date is no new alert');
SELECT pg_temp.ok((SELECT (data->>'evidenceDueBy')::timestamptz = '2031-08-05 16:00+00' FROM public.notifications WHERE id = :'a1'), 'DT-24 the date in its data too');
SELECT pg_temp.set_('dp_row', 'needs_response', NULL);
SELECT pg_temp.eq(pg_temp.row_(:'a1'), 'Send us your dispute proof / Send us your proof for the £50 payment before Tue 5 Aug, 5:00 PM. / Send your answer', 'DT-24 with no date known any more it keeps asking');
SELECT pg_temp.set_('dp_row', 'needs_response', now() - interval '1 minute');
SELECT pg_temp.ok(pg_temp.row_(a) LIKE 'Time to answer has passed / The time to answer the dispute on your £50 payment ended on %. There''s nothing to send now. / -', 'DT-24 its last day passed: nobody is asked any more') FROM unnest(ARRAY[:'a1', :'a2']::uuid[]) a;
SELECT pg_temp.set_('dp_row', s, '2031-08-05 16:00+00'), pg_temp.eq(pg_temp.row_(:'a1'), w || ' / -', 'DT-24 the row says how it stands: ' || s)
  FROM (VALUES ('under_review', 'Dispute answered / The dispute on your £50 payment was answered. The buyer''s bank decides now.'), ('won', 'Dispute won / The £50 payment stays with you.'),
    ('lost', 'Dispute lost / The £50 payment goes back to the buyer.'), ('warning_closed', 'Dispute closed / The dispute on your £50 payment is closed. There''s nothing to send now.')) v(s, w);
-- One that waited in the queue until after the last day, or until the date moved, is saved with what is true now. The push takes its words from the row.
SELECT pg_temp.stripe('dp_queue', p_due => now() - interval '1 hour'), pg_temp.stripe('dp_queue2', p_due => '2031-08-09 16:00+00');
SELECT pg_temp.ok(pg_temp.row_(pg_temp.alert('dp_queue', k, now() - interval '1 hour')) LIKE 'Time to answer has passed / %nothing to send now. / -', 'DT-25 an alert that comes after the last day does not ask: ' || k) FROM unnest(ARRAY['business.dispute_action_needed', 'business.dispute_due_soon']) k;
SELECT pg_temp.ok(pg_temp.row_(pg_temp.alert('dp_queue2', 'business.dispute_action_needed', '2031-08-01 16:00+00')) LIKE '% before Sat 9 Aug, 5:00 PM. / Send your answer', 'DT-25 one with an old date gets the new one');
SELECT pg_temp.ok(pg_temp.row_(pg_temp.alert('dp_unknown', 'business.dispute_action_needed', '2031-08-01 16:00+00')) LIKE '%Before the date it came with%', 'DT-25 one whose dispute nobody knows is left alone');

-- Needed again: an older alert steps back, with its ticket open or closed, and every time once.
DELETE FROM public.notification_outbox;
SELECT pg_temp.alert('dp_row', 'business.dispute_action_needed', '2031-08-05 16:00+00') AS a3 \gset
SELECT pg_temp.set_('dp_row', 'needs_response', '2031-09-01 16:00+00');
SELECT pg_temp.eq(pg_temp.told('dp_row'), 'admin,finance,owner: Send us your dispute proof again / The dispute on your £50 payment needs an answer again. Send us your proof before Mon 1 Sep, 5:00 PM.', 'DT-23 the same with its ticket still open');
SELECT pg_temp.eq(pg_temp.row_(a), 'Dispute proof asked for / The dispute on your £50 payment has a newer alert. Open that one for the date. / -', 'DT-23 an older alert gives no date any more') FROM unnest(ARRAY[:'a1', :'a2', :'a3']::uuid[]) a;
SELECT pg_temp.ok(count(*) = 3 AND bool_and(l->>'deepLink' = 'mingla-business://payments' AND l->>'relatedId' = 'dp_row' AND l->'data'->>'disputeId' = 'dp_row' AND (l->'data'->>'evidenceDueBy')::timestamptz = '2031-09-01 16:00+00'
    AND l->'words'->>'outcome' = 'again' AND o.idempotency_key = 'quiet_hours:' || (l->>'idempotencyKey') AND o.status = 'pending'), 'DT-23 it opens the same dispute, and the queue can say it in the team''s words')
  FROM public.notification_outbox o, LATERAL (SELECT o.payload->'legacy' AS l) x WHERE l->>'type' = 'business.dispute_action_needed';
SELECT pg_temp.set_('dp_row', 'needs_response', now() - interval '1 minute'), pg_temp.set_('dp_row', 'needs_response', NULL);
SELECT pg_temp.eq((SELECT count(DISTINCT idempotency_key) || ' ' || count(*) FROM public.notification_outbox WHERE payload->'legacy'->>'type' = 'business.dispute_action_needed'), '6 6', 'DT-23 again after that, again one each');
SELECT pg_temp.ok(pg_temp.told('dp_row') LIKE '%needs an answer again. Send us your proof as soon as you can.%', 'DT-23 with no date known it names none');
-- The alert could not be written: nothing is lost, the next run sends it.
DELETE FROM public.notification_outbox;
CREATE FUNCTION pg_temp.no_alert() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.payload->'legacy'->>'type' = 'business.dispute_action_needed' THEN RAISE EXCEPTION 'queue is down'; END IF; RETURN NEW; END $f$;
CREATE TRIGGER dt_no_alert BEFORE INSERT ON public.notification_outbox FOR EACH ROW EXECUTE FUNCTION pg_temp.no_alert();
UPDATE public.stripe_disputes SET status = 'needs_response', evidence_due_by = '2031-09-03 16:00+00' WHERE stripe_dispute_id IN ('dp_over');
SELECT pg_temp.eq(pg_temp.sweep(), '{"done": 0, "failed": ["stripe:dp_over"]}', 'DT-23 an alert that cannot be queued is a failure somebody sees');
DROP TRIGGER dt_no_alert ON public.notification_outbox;
SELECT pg_temp.sweep(now() + interval '3 minutes'), pg_temp.sweep(now() + interval '4 minutes');
SELECT pg_temp.eq(pg_temp.told('dp_over'), 'admin,finance,owner: Send us your dispute proof again / The dispute on your £50 payment needs an answer again. Send us your proof before Wed 3 Sep, 5:00 PM.', 'DT-23 and is sent once by the next run, also for one that was settled before it had a ticket');
SELECT pg_temp.eq(pg_temp.stands('dp_over'), '1 ticket new, 1 card todo 2031-09-03', 'DT-23 which gets its one ticket and card');
SELECT pg_temp.ok(NOT has_function_privilege(r, f, 'EXECUTE'), format('DT-23 %s cannot run %s', r, f)) FROM unnest(ARRAY['anon','authenticated']) r,
  unnest(ARRAY['public.dispute_alert_say_v1(text,uuid,uuid,bigint,text,timestamptz)', 'public.dispute_alert_now_v1(text,uuid,uuid,jsonb)', 'public.dispute_alerts_follow_v1()', 'public.dispute_host_alert_v1(text,text)', 'public.no_lonely_word_v1(text)']) f;
SELECT pg_temp.eq((SELECT count(*)::text FROM public.messages m JOIN public.support_tickets s ON s.conversation_id = m.conversation_id JOIN private.dispute_tickets t ON t.ticket_id = s.id
  WHERE m.sender_id IS NULL AND m.content ~ ' [^ ]+$' AND m.content !~ U&'\00A0[^ ]+$'), '0', 'DT-26 none of our lines can end in one word alone');

-- ── the lines stay in order ─────────────────────────────────────────────────
SELECT pg_temp.stripe('dp_clock'); SELECT pg_temp.sweep();
-- As if the clock was set back since the last line was written.
UPDATE public.messages SET created_at = clock_timestamp() + interval '1 hour' WHERE conversation_id = (pg_temp.ticket('dp_clock')).conversation_id;
SELECT pg_temp.set_('dp_clock', 'under_review', '2031-06-07 16:00+00'), pg_temp.set_('dp_clock', 'lost', '2031-06-07 16:00+00');
SELECT pg_temp.ok(pg_temp.lines('dp_clock') LIKE 'A buyer disputed% | This dispute was answered. The buyer''s bank decides now. | This dispute was lost. The money goes back to the buyer.', 'DT-28 a clock that was set back changes no order');

-- ── what the apps read ──────────────────────────────────────────────────────
CREATE FUNCTION pg_temp.proof(p text) RETURNS text LANGUAGE sql AS $f$ SELECT COALESCE(((pg_temp.ticket(p)).dispute_proof - 'asked_at')::text, 'null') $f$;
-- Which line of the ticket asked last, found by its time as the API writes it, and how many asks stand there.
CREATE FUNCTION pg_temp.asked(p text) RETURNS text LANGUAGE sql SET timezone = 'UTC' AS $f$
  SELECT COALESCE((SELECT left(replace(m.content, U&'\00A0', ' '), 16) || ' ' || (SELECT count(*) FROM public.messages n WHERE n.conversation_id = m.conversation_id AND n.created_at <= m.created_at AND n.content LIKE '%Send us your proof here%')
    FROM public.messages m WHERE m.conversation_id = (pg_temp.ticket(p)).conversation_id AND to_jsonb(m.created_at) = (pg_temp.ticket(p)).dispute_proof->'asked_at'),
    CASE WHEN (pg_temp.ticket(p)).dispute_proof->'asked_at' = 'null' THEN 'never' ELSE 'no such line' END) $f$;
SELECT pg_temp.stripe('dp_proof'), pg_temp.paystack('7005');
SELECT pg_temp.as_('owner', 'SELECT public.dispute_ticket_open_v1(''dp_proof'')'); 
SELECT pg_temp.eq(pg_temp.proof('dp_proof'), '{"state": "needs_answer", "before": "2031-06-07T16:00:00Z", "wanted": true}', 'DT-29 there as soon as the ticket is, opened before the sweep');
SELECT pg_temp.sweep();
SELECT pg_temp.eq(pg_temp.proof('7005'), '{"state": "needs_answer", "before": "2031-06-07T08:30:00Z", "wanted": true}', 'DT-29 Paystack');
SELECT pg_temp.set_('dp_proof', s, b), pg_temp.eq(pg_temp.proof('dp_proof'), w, 'DT-29 ' || m) FROM (VALUES
  ('under_review', '2031-06-07 16:00+00'::timestamptz, '{"state": "review", "before": "2031-06-07T16:00:00Z", "wanted": false}', 'answered'),
  ('needs_response', '2031-06-09 16:00:00.5+00', '{"state": "needs_answer", "before": "2031-06-09T16:00:00Z", "wanted": true}', 'needed again, by the new day'),
  ('needs_response', '2031-06-11 16:00+00', '{"state": "needs_answer", "before": "2031-06-11T16:00:00Z", "wanted": true}', 'a later day'),
  ('needs_response', NULL, '{"state": "needs_answer", "before": null, "wanted": true}', 'no day known any more'),
  ('won', '2031-06-11 16:00+00', '{"state": "won", "before": "2031-06-11T16:00:00Z", "wanted": false}', 'won'),
  ('warning_needs_response', '2031-06-12 16:00+00', '{"state": "needs_answer", "before": "2031-06-12T16:00:00Z", "wanted": true}', 'a question from the bank'),
  ('lost', '2031-06-12 16:00+00', '{"state": "lost", "before": "2031-06-12T16:00:00Z", "wanted": false}', 'lost'),
  ('needs_response', '2020-01-02 16:00+00', '{"state": "late", "before": "2020-01-02T16:00:00Z", "wanted": false}', 'too late'),
  ('warning_closed', '2020-01-02 16:00+00', '{"state": "closed", "before": "2020-01-02T16:00:00Z", "wanted": false}', 'closed')) v(s, b, w, m);
UPDATE public.stripe_disputes SET status = 'needs_response', evidence_due_by = '2031-06-13 16:00+00' WHERE stripe_dispute_id = 'dp_proof';
SELECT pg_temp.as_('owner', 'SELECT public.dispute_ticket_open_v1(''dp_proof'')');
SELECT pg_temp.eq(pg_temp.proof('dp_proof'), '{"state": "needs_answer", "before": "2031-06-13T16:00:00Z", "wanted": true}', 'DT-29 opening it brings it up to date before the sweep');
SELECT pg_temp.eq((SELECT count(*)::text FROM public.support_tickets WHERE NOT money_only AND dispute_proof IS NOT NULL), '0', 'DT-29 an ordinary ticket has none');
SELECT pg_temp.eq((SELECT string_agg(l || '=' || COALESCE(pg_temp.as_(l, format('SELECT dispute_proof->>''wanted'' FROM public.support_tickets WHERE id = %L', (pg_temp.ticket('dp_proof')).id)), '-'), ' ' ORDER BY l)
  FROM unnest(ARRAY['owner','admin','finance','agent','manager','scanner','gone','rival']) l), 'admin=true agent=true finance=true gone=- manager=- owner=true rival=- scanner=-', 'DT-29 read by those who read the ticket');
SELECT pg_temp.ok(pg_temp.as_(l, format('UPDATE public.support_tickets SET dispute_proof = NULL WHERE id = %L RETURNING 1', (pg_temp.ticket('dp_proof')).id)) LIKE 'ERROR permission denied%', 'DT-29 not written by ' || l) FROM unnest(ARRAY['owner','agent','boss']) l;
SELECT pg_temp.ok(NOT has_column_privilege(r, 'public.support_tickets', 'dispute_proof', 'UPDATE') AND NOT has_column_privilege(r, 'public.support_tickets', 'dispute_proof', 'INSERT'), 'DT-29 no app role can write it: ' || r) FROM unnest(ARRAY['anon','authenticated']) r;
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'support_tickets' AND 'dispute_proof' = ANY (attnames)), 'DT-29 an open screen hears of it at once');

-- When proof was last asked for: the very time of the line that asked.
SELECT pg_temp.stripe('dp_asked'); SELECT pg_temp.sweep();
SELECT pg_temp.eq(pg_temp.asked('dp_asked'), 'A buyer disputed 1', 'DT-30 the first ask');
SELECT pg_temp.eq(pg_temp.asked('7005'), 'A buyer disputed 1', 'DT-30 Paystack');
SELECT pg_temp.set_('dp_asked', s, b), pg_temp.eq(pg_temp.asked('dp_asked'), w, 'DT-30 ' || m) FROM (VALUES
  ('needs_response', '2031-06-09 16:00+00'::timestamptz, 'A buyer disputed 1', 'a later day is no new ask'),
  ('needs_response', '2031-06-05 16:00+00', 'A buyer disputed 1', 'nor is an earlier one'),
  ('under_review', '2031-06-05 16:00+00', 'A buyer disputed 1', 'it stays once it is answered'),
  ('needs_response', '2031-06-05 16:00+00', 'This dispute nee 2', 'needed again: the new line'),
  ('needs_response', '2031-06-06 16:00+00', 'This dispute nee 2', 'a later day after that'),
  ('won', '2031-06-06 16:00+00', 'This dispute nee 2', 'it stays when it is won'),
  ('needs_response', '2031-06-06 16:00+00', 'This dispute nee 3', 'each time it is needed again'),
  ('needs_response', '2020-01-02 16:00+00', 'This dispute nee 3', 'it stays when the time is over'),
  ('lost', '2020-01-02 16:00+00', 'This dispute nee 3', 'it stays when it is lost')) v(s, b, w, m);
-- The last-day reminder writes no line and is no ask.
UPDATE public.push_moments SET enabled = true, enabled_at = '2026-01-01' WHERE moment = 'dispute_due_soon';
SELECT pg_temp.set_('dp_asked', 'needs_response', '2031-10-02 16:00+00'); SELECT public.host_moments_tick_v1('2031-10-02 01:00+00'); SELECT pg_temp.sweep();
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.notification_outbox WHERE category_key = 'business.dispute_due_soon' AND payload->>'disputeId' = 'dp_asked') AND pg_temp.asked('dp_asked') = 'This dispute nee 4', 'DT-30 a last-day reminder is no ask');
-- Never asked: it was already answered when its ticket was made.
SELECT pg_temp.stripe('dp_unasked'); SELECT pg_temp.set_('dp_unasked', 'under_review', '2031-06-07 16:00+00');
SELECT pg_temp.eq(pg_temp.proof('dp_unasked') || ' ' || pg_temp.asked('dp_unasked'), '{"state": "review", "before": "2031-06-07T16:00:00Z", "wanted": false} never', 'DT-30 nobody asked yet');
SELECT pg_temp.set_('dp_unasked', 'lost', '2031-06-07 16:00+00'), pg_temp.eq(pg_temp.asked('dp_unasked'), 'never', 'DT-30 a result is no ask');
SELECT pg_temp.set_('dp_unasked', 'needs_response', '2031-06-07 16:00+00'), pg_temp.eq(pg_temp.asked('dp_unasked'), 'This dispute nee 1', 'DT-30 the first ask can come later');
SET LOCAL timezone = 'Africa/Lagos';
SELECT pg_temp.ok(public.dispute_proof_v1('dispute', NULL, '2031-06-07 16:00:00.123456+00')->>'asked_at' = '2031-06-07T16:00:00.123456+00:00', 'DT-30 written as the API writes a message''s time, whoever runs it');
RESET timezone;

-- ── the last-day reminder ───────────────────────────────────────────────────
UPDATE public.push_moments SET enabled = true, enabled_at = '2026-01-01' WHERE moment = 'dispute_due_soon';
CREATE FUNCTION pg_temp.remind(p_now timestamptz) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  DELETE FROM reminded; INSERT INTO reminded SELECT id FROM public.notification_outbox;
  PERFORM public.host_moments_tick_v1(p_now); PERFORM public.host_moments_tick_v1(p_now + interval '5 minutes');
  SELECT COALESCE(string_agg(w.label, ',' ORDER BY w.label), 'nobody') INTO v FROM public.notification_outbox o JOIN who w ON w.id = o.user_id
   WHERE o.category_key = 'business.dispute_due_soon' AND o.payload->>'disputeId' = 'dp_last' AND NOT EXISTS (SELECT 1 FROM reminded x WHERE x.id = o.id);
  RETURN v;
END $f$;
CREATE TEMP TABLE reminded (id uuid);
DELETE FROM public.notification_outbox;
SELECT pg_temp.stripe('dp_last', p_due => '2031-10-02 16:00+00'); SELECT pg_temp.sweep();
SELECT pg_temp.eq(pg_temp.remind('2031-10-01 15:50+00'), 'nobody', 'DT-27 not more than a day ahead');
SELECT pg_temp.eq(pg_temp.remind('2031-10-01 16:05+00'), 'admin,finance,owner', 'DT-27 once each on the last day');
SELECT pg_temp.eq(pg_temp.remind('2031-10-01 18:00+00'), 'nobody', 'DT-27 and no more');
SELECT pg_temp.set_('dp_last', 'needs_response', '2031-10-02 18:00+00');
SELECT pg_temp.eq(pg_temp.remind('2031-10-01 19:00+00'), 'nobody', 'DT-27 another hour of the same day is no new reminder');
SELECT pg_temp.set_('dp_last', 'needs_response', '2031-10-02 23:30+00');
SELECT pg_temp.eq(pg_temp.remind('2031-10-02 01:00+00'), 'admin,finance,owner', 'DT-27 moved to the next day where the brand is: once more');
SELECT pg_temp.set_('dp_last', 'needs_response', '2031-10-02 16:00+00');
SELECT pg_temp.eq(pg_temp.remind('2031-10-02 02:00+00'), 'nobody', 'DT-27 back to a day they were reminded of: not again');
SELECT pg_temp.set_('dp_last', 'under_review', '2031-10-02 16:00+00');
SELECT pg_temp.eq(pg_temp.remind('2031-10-02 03:00+00'), 'nobody', 'DT-27 nothing once it is answered');
-- Needed again for the same day. The clock runs before the sweep has seen it, and again after.
UPDATE public.stripe_disputes SET status = 'needs_response' WHERE stripe_dispute_id = 'dp_last';
SELECT pg_temp.eq(pg_temp.remind('2031-10-02 04:00+00'), 'admin,finance,owner', 'DT-27 needed again: once more, for the same day too');
SELECT pg_temp.sweep();
SELECT pg_temp.ok((SELECT told_again_at = now() AND told_again = 1 FROM private.dispute_tickets WHERE dispute_id = 'dp_last'), 'DT-27 the alert that asked again is timed');
UPDATE private.dispute_tickets SET told_again_at = '2031-10-02 04:00+00' WHERE dispute_id = 'dp_last';
SELECT pg_temp.eq(pg_temp.remind('2031-10-02 07:00+00'), 'nobody', 'DT-27 not twice for one reopening, whichever runs first');
SELECT pg_temp.set_('dp_last', 'won', '2031-10-02 16:00+00'), pg_temp.set_('dp_last', 'needs_response', '2031-10-02 16:00+00');
UPDATE private.dispute_tickets SET told_again_at = '2031-10-02 08:00+00' WHERE dispute_id = 'dp_last';
SELECT pg_temp.eq(pg_temp.remind('2031-10-02 09:00+00'), 'nobody', 'DT-27 not right after the alert that asked');
SELECT pg_temp.eq(pg_temp.remind('2031-10-02 10:05+00'), 'admin,finance,owner', 'DT-27 two hours later, for each reopening');
SELECT pg_temp.eq(pg_temp.remind('2031-10-02 16:05+00'), 'nobody', 'DT-27 nothing after the last day');
-- Those reminded before this change were told under the older key.
SELECT pg_temp.stripe('dp_last2', p_due => '2031-11-02 16:00+00');
INSERT INTO public.notification_outbox (category_key, user_id, brand_id, payload, idempotency_key, status)
SELECT 'business.dispute_due_soon', pg_temp.u('owner'), :'b', '{"valid_until": "2031-11-02T16:00:00+00:00", "disputeId": "dp_last2", "old": true}', 'host_moment:dispute_due_soon:dp_last2:' || pg_temp.u('owner'), 'done';
SELECT public.host_moments_tick_v1('2031-11-02 01:00+00');
SELECT pg_temp.eq((SELECT string_agg(w.label, ',' ORDER BY w.label) FROM public.notification_outbox o JOIN who w ON w.id = o.user_id WHERE o.payload->>'disputeId' = 'dp_last2' AND NOT o.payload ? 'old'), 'admin,finance', 'DT-27 who was reminded before this change is not reminded of that day again');
SELECT pg_temp.ok(public.dispute_remind_key_v1('dp_last2', :'b', pg_temp.u(l), '2031-11-02 16:00+00', '2031-11-02 01:00+00') IS NULL, 'DT-27 never for ' || l) FROM unnest(ARRAY['manager','scanner','gone','rival']) l;
SELECT pg_temp.sweep();
SELECT pg_temp.ok(NOT has_function_privilege(r, f, 'EXECUTE'), format('DT-27 %s cannot run %s', r, f)) FROM unnest(ARRAY['anon','authenticated']) r,
  unnest(ARRAY['public.dispute_remind_key_v1(text,uuid,uuid,timestamptz,timestamptz)', 'public.dispute_proof_v1(text,timestamptz,timestamptz)', 'public.dispute_proof_follow_v1(text)']) f;

-- ── no brand ────────────────────────────────────────────────────────────────
DELETE FROM public.notification_outbox;
SELECT pg_temp.stripe('dp_nobrand', NULL);
SELECT pg_temp.eq(pg_temp.sweep() || pg_temp.sweep(), '{"done": 1, "failed": []}{"done": 0, "failed": []}', 'DT-19 a dispute with no known brand is taken once');
SELECT card_id AS nb FROM private.dispute_tickets WHERE dispute_id = 'dp_nobrand' \gset
SELECT pg_temp.eq((SELECT title || ' ' || due_on || ' ' || status || ' ' || kind FROM public.ops_work_cards WHERE id = :'nb'), 'Needs a brand: £50 payment dispute (Stripe dp_nobrand) 2031-06-07 todo ticket', 'DT-19 it has a card that says what is missing');
SELECT pg_temp.ok((SELECT instructions LIKE 'Brand: not known yet%This dispute needs a brand.%It still has to be answered before the deadline.' FROM public.ops_work_cards WHERE id = :'nb') AND (pg_temp.ticket('dp_nobrand')).id IS NULL, 'DT-19 and no ticket, as there is nobody to talk to');
SELECT pg_temp.eq(pg_temp.pushed(:'nb'), 'agent Customer dispute: £50 / Answer by 7 Jun', 'DT-19 Support is alerted');
UPDATE public.ops_work_cards SET instructions = instructions || E'\n\nAsked Stripe on Monday.' WHERE id = :'nb';
SELECT public.ops_auto_card_close(:'nb', 'Found it.', '[]');
UPDATE public.stripe_disputes SET brand_id = :'b2' WHERE stripe_dispute_id = 'dp_nobrand';
SELECT pg_temp.sweep(), pg_temp.sweep();
SELECT pg_temp.eq((pg_temp.ticket('dp_nobrand')).subject, '£50 dispute', 'DT-19 once its brand is known it gets its ticket');
SELECT pg_temp.eq((SELECT string_agg(id || ' ' || title || ' ' || status, ' ## ') FROM pg_temp.cards('dp_nobrand')), :'nb' || ' Rival: £50 payment dispute (Stripe) todo', 'DT-19 and keeps the one card');
SELECT pg_temp.eq((SELECT instructions FROM pg_temp.cards('dp_nobrand')), E'Brand: Rival\nAmount: £50 (GBP)\nPaid through: Stripe\nDispute: dp_nobrand\nAnswer before: Sat 7 Jun 2031, 16:00 UTC\n\nThe host answers Stripe disputes with our help. Get their proof in the linked conversation and help them send it in Stripe.\n\nAsked Stripe on Monday.', 'DT-19 now with the brand, and what a person wrote on it');
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
