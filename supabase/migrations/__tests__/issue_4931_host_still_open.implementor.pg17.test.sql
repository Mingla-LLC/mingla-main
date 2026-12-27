-- MINGLA-INVARIANT: I-4931-DISPUTE-WAIT-ENDS | issue #4931 | A dispute waits for the host only until its last day. With no known last day it waits; when the day moves later it waits again. An alert that a newer one took over does not wait beside it.
-- MINGLA-INVARIANT: I-4931-READ-IS-NOT-DONE | issue #4931 | A Host alert that asks for something is open until its thing is dealt with. inbox_still_open_v1 alone says so, from the thing's own state, for the caller's own rows and brands.
-- issue #4931: read is not done (20290325164931_issue_4931_host_still_open.sql).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- FAILS-ON-REVERT: without the migration there is nothing to ask, and S-5 clears a request nobody answered.
-- S-6 fails when the kinds inbox_open_v1 reads, or the money answer it passes on, are not the rule's own.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';
SELECT set_config('mingla.notifications_broadcast', 'off', true);
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$f$ SELECT ('49310000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.be(n int) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', pg_temp.id(n), 'role', 'authenticated')::text END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(pg_temp.id(n)::text, ''), true);
END $f$;
CREATE FUNCTION pg_temp.refused(sql text, state text) RETURNS boolean LANGUAGE plpgsql AS $f$
BEGIN EXECUTE sql; RETURN false; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE = state; END $f$;
-- A row with what the test names; every other required column gets a filler.
CREATE FUNCTION pg_temp.put(p_table text, p_row jsonb) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v jsonb; v_cols text;
BEGIN
  SELECT COALESCE(jsonb_object_agg(a.attname, CASE
           WHEN t.typname = 'uuid' THEN to_jsonb(gen_random_uuid())
           WHEN t.typname = 'bool' THEN 'false' WHEN t.typname IN ('int2','int4','int8','numeric') THEN '100'
           WHEN t.typname IN ('timestamptz','date') THEN to_jsonb(now()) WHEN t.typname = 'jsonb' THEN '{}'
           WHEN t.typname = 'bpchar' THEN to_jsonb(left('USD', a.atttypmod - 4)) ELSE to_jsonb('x-' || left(gen_random_uuid()::text, 8)) END), '{}') || p_row
    INTO v FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
   WHERE a.attrelid = p_table::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef;
  SELECT string_agg(quote_ident(k), ',') INTO v_cols FROM jsonb_object_keys(v) k;
  EXECUTE format('INSERT INTO %1$s (%2$s) SELECT %2$s FROM jsonb_populate_record(NULL::%1$s, $1)', p_table, v_cols) USING v;
END $f$;
-- 'open', 'done' (settled before it was read) or '-' (the app goes by whether it was read).
CREATE FUNCTION pg_temp.says(n int) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN a->'open' ? pg_temp.id(n)::text THEN 'open' WHEN a->'done' ? pg_temp.id(n)::text THEN 'done' ELSE '-' END
    FROM (SELECT public.inbox_open_v1('host') AS a) x $f$;

-- The answer row by row from the rule alone: every kind, and the money asked again for each.
CREATE FUNCTION pg_temp.alone(p_who int) RETURNS TABLE (id uuid, word text) LANGUAGE sql AS $f$
  SELECT n.id, CASE WHEN w.waits THEN 'open' WHEN NOT w.waits AND n.read_at IS NULL THEN 'done' END
    FROM public.notifications n
    CROSS JOIN LATERAL (SELECT public.inbox_still_open_v1(n.user_id, n.type, n.brand_id, n.related_id, n.data, n.created_at) AS waits) w
   WHERE n.user_id = pg_temp.id(p_who) AND n.deleted_at IS NULL AND n.in_app_suppressed_at IS NULL AND n.stack IS NULL
     AND public.inbox_owns_v1('host', n.type, n.stack) AND (w.waits OR (NOT w.waits AND n.read_at IS NULL)) $f$;
-- What inbox_open_v1 tells each person is that, and only about their own rows.
CREATE FUNCTION pg_temp.same(m text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_who int; v_differs int; v_rows int := 0; v_n int;
BEGIN
  FOR v_who IN 1 .. 8 LOOP
    PERFORM pg_temp.be(v_who);
    WITH told AS (SELECT x::uuid AS id, k AS word FROM public.inbox_open_v1('host') a, unnest(ARRAY['open', 'done']) k, jsonb_array_elements_text(a->k) x)
    SELECT (SELECT count(*) FROM ((SELECT * FROM told EXCEPT SELECT * FROM pg_temp.alone(v_who)) UNION ALL (SELECT * FROM pg_temp.alone(v_who) EXCEPT SELECT * FROM told)) d)
           + (SELECT count(*) FROM told t WHERE NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = t.id AND n.user_id = pg_temp.id(v_who))),
           (SELECT count(*) FROM told) INTO v_differs, v_n;
    IF v_differs > 0 THEN RAISE EXCEPTION 'FAILED: %, person %: % rows differ', m, v_who, v_differs; END IF;
    v_rows := v_rows + v_n;
  END LOOP;
  PERFORM pg_temp.ok(v_rows > 100, m || ' (' || v_rows || ' answers)');
END $f$;

-- The rows below name only what the rule reads. Of these tables' checks, keep the ones on a state, so
-- that every state here is a real one, and leave the rest (fees, currencies, contacts) out of it.
DO $f$ DECLARE c record; BEGIN
  FOR c IN SELECT k.conrelid::regclass AS t, k.conname FROM pg_constraint k
            WHERE k.contype = 'c' AND k.conrelid::regclass::text IN ('event_rsvps', 'stripe_disputes', 'paystack_disputes', 'brand_payout_releases',
                    'brand_payout_admin_holds', 'orders', 'order_installments', 'venue_till_sales', 'venue_till_payments', 'venue_till_refunds',
                    'door_tap_intents', 'stripe_external_accounts', 'stripe_connect_accounts', 'stay_reservation_groups', 'stay_payment_attempts',
                    'stay_refunds', 'gigs', 'gig_contracts', 'gig_change_proposals', 'gig_disputes', 'brand_invitations')
              AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = k.conrelid AND k.conkey = ARRAY[a.attnum]
                               AND a.attname IN ('status', 'state', 'approval_status', 'rsvp_status', 'proposed_by', 'reason'))
  LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.t, c.conname); END LOOP;
END $f$;

-- 1 owns brand 80. 2 owns brand 81. On brand 80: 3 works the door, 4 is the event manager, 5 is venue staff, 6 and 7 do
-- its finances, 8 works the door. On brand 81: 7 works the door and 8 does its finances.
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) SELECT pg_temp.id(n), 'open' || n || '@example.test' FROM generate_series(1, 8) n;
INSERT INTO public.brands (id, account_id, name, slug) VALUES
  (pg_temp.id(80), pg_temp.id(1), 'B80', 'open-4931-80'), (pg_temp.id(81), pg_temp.id(2), 'B81', 'open-4931-81');
SELECT pg_temp.put('public.brand_team_members', jsonb_build_object('brand_id', pg_temp.id(b), 'user_id', pg_temp.id(n), 'role', r, 'accepted_at', now()))
  FROM (VALUES (3, 80, 'scanner'), (4, 80, 'event_manager'), (5, 80, 'venue_staff'), (6, 80, 'finance_manager'),
               (7, 80, 'finance_manager'), (7, 81, 'scanner'), (8, 80, 'scanner'), (8, 81, 'finance_manager')) v(n, b, r);

-- What the alerts are about, all of it waiting.
SELECT pg_temp.put('public.events', jsonb_build_object('id', pg_temp.id(n), 'brand_id', pg_temp.id(b), 'title', 'E', 'slug', 'open-4931-' || n, 'event_type', 'rsvp', 'status', 'live'))
  FROM (VALUES (200, 80), (201, 81)) v(n, b);
SELECT pg_temp.put('public.event_rsvps', jsonb_build_object('id', pg_temp.id(n), 'event_id', pg_temp.id(e), 'approval_status', 'pending', 'rsvp_status', 'going', 'created_at', now() - t))
  FROM (VALUES (210, 200, interval '2 hours'), (211, 200, interval '90 minutes'), (212, 201, interval '2 hours')) v(n, e, t);
SELECT pg_temp.put('public.stripe_disputes', jsonb_build_object('stripe_dispute_id', 'dp_' || b, 'brand_id', pg_temp.id(b), 'status', 'needs_response'))
  FROM (VALUES (80), (81)) v(b);
SELECT pg_temp.put('public.paystack_disputes', jsonb_build_object('paystack_dispute_id', '9001', 'brand_id', pg_temp.id(80), 'status', 'awaiting-merchant-feedback', 'is_resolved', false));
SELECT pg_temp.put('public.brand_payout_releases', jsonb_build_object('id', pg_temp.id(n), 'brand_id', pg_temp.id(80), 'status', s, 'error_message', m))
  FROM (VALUES (220, 'failed', NULL), (221, 'pending', 'waiting_for_bank'), (222, 'blocked_kyc', NULL)) v(n, s, m);
SELECT pg_temp.put('public.brand_payout_admin_holds', jsonb_build_object('brand_id', pg_temp.id(80), 'reason', 'check', 'paused_at', now() - interval '3 hours'));
SELECT pg_temp.put('public.orders', jsonb_build_object('id', pg_temp.id(230), 'event_id', pg_temp.id(200)));
SELECT pg_temp.put('public.order_installments', jsonb_build_object('id', pg_temp.id(231), 'order_id', pg_temp.id(230), 'status', 'failed', 'failed_at', now(), 'failure_reason', 'declined'));
SELECT pg_temp.put('public.venue_till_sales', jsonb_build_object('id', pg_temp.id(n), 'brand_id', pg_temp.id(80), 'state', 'open')) FROM (VALUES (240), (241)) v(n);
SELECT pg_temp.put('public.venue_till_payments', jsonb_build_object('id', pg_temp.id(242), 'sale_id', pg_temp.id(240), 'method', 'tap', 'state', 'paid', 'paid_late', true,
  'paid_at', now(), 'business_date', current_date, 'amount_minor', 500, 'charged_minor', 500));
SELECT pg_temp.put('public.venue_till_payments', jsonb_build_object('id', pg_temp.id(243), 'sale_id', pg_temp.id(241), 'method', 'tap', 'state', 'cancelled'));
SELECT pg_temp.put('public.door_tap_intents', jsonb_build_object('id', pg_temp.id(244), 'brand_id', pg_temp.id(80), 'till_payment_id', pg_temp.id(243), 'status', 'cancelled'));
SELECT pg_temp.put('public.door_tap_intents', jsonb_build_object('id', pg_temp.id(245), 'brand_id', pg_temp.id(80), 'event_id', pg_temp.id(200), 'status', 'cancelled'));
SELECT pg_temp.put('public.stripe_external_accounts', jsonb_build_object('stripe_external_account_id', 'ba_80', 'brand_id', pg_temp.id(80), 'status', 'verification_failed', 'type', 'bank_account'));
SELECT pg_temp.put('public.stripe_connect_accounts', jsonb_build_object('brand_id', pg_temp.id(80), 'requirements', '{"currently_due":["external_account"]}'::jsonb));
SELECT pg_temp.put('public.stay_reservation_groups', jsonb_build_object('id', pg_temp.id(250), 'brand_id', pg_temp.id(80), 'state', 'request_pending',
  'request_deadline', now() + interval '1 day', 'mode', 'request', 'public_reference', 'ST-' || repeat('A', 20)));
SELECT pg_temp.put('public.stay_payment_attempts', jsonb_build_object('id', pg_temp.id(251), 'group_id', pg_temp.id(250), 'provider', 'stripe', 'state', 'refund_due', 'stage', 'full'));
SELECT pg_temp.put('public.gigs', jsonb_build_object('id', pg_temp.id(259), 'brand_id', pg_temp.id(80), 'rights_model', 'legacy_timed'));
SELECT pg_temp.put('public.gig_contracts', jsonb_build_object('id', pg_temp.id(n), 'gig_id', pg_temp.id(259), 'brand_id', pg_temp.id(80), 'state', s))
  FROM (VALUES (260, 'offered'), (261, 'disputed'), (262, 'posts_submitted'), (263, 'script_sent'), (264, 'delivered')) v(n, s);
SELECT pg_temp.put('public.gig_change_proposals', jsonb_build_object('contract_id', pg_temp.id(260), 'from_version', 1, 'proposed_by', 'creator', 'reason', 'price', 'status', 'open', 'expires_at', now() + interval '1 day'));
SELECT pg_temp.put('public.gig_disputes', jsonb_build_object('contract_id', pg_temp.id(261), 'statement', 'The video never came', 'opened_by', 'host', 'reason', 'other', 'status', 'settling'));
SELECT pg_temp.put('public.brand_invitations', jsonb_build_object('id', pg_temp.id(270), 'brand_id', pg_temp.id(81), 'role', 'brand_admin', 'status', 'pending', 'expires_at', now() + interval '1 day'));

-- The alerts, as they are saved, one hour ago. All unread.
CREATE TEMP TABLE kind (n int, who int, brand int, type text, related text, data jsonb);
INSERT INTO kind VALUES
  (101, 1, 80, 'business.dispute_opened', 'dp_80', '{}'), (102, 1, 80, 'business.dispute_action_needed', 'dp_80', '{}'),
  (103, 1, 80, 'business.dispute_action_needed', '9001', '{"provider":"paystack"}'),
  (104, 1, 80, 'business.payout_failed', pg_temp.id(220)::text, '{}'), (105, 1, 80, 'business.payout_waiting_for_bank', pg_temp.id(221)::text, '{}'),
  (106, 1, 80, 'stripe.payout_release_blocked_kyc', pg_temp.id(222)::text, '{}'),
  (107, 1, 80, 'stripe.payout_failed', 'po_1', jsonb_build_object('release_id', pg_temp.id(220))),
  (108, 1, 80, 'business.payouts_paused', gen_random_uuid()::text, '{}'), (109, 1, 80, 'business.installment_at_risk', pg_temp.id(231)::text, '{}'),
  (110, 1, 80, 'business.venue_till_paid_late', pg_temp.id(242)::text, '{}'), (111, 5, 80, 'business.venue_till_tap_not_completed', pg_temp.id(244)::text, '{}'),
  (112, 1, 80, 'stripe.bank_verification_failed', 'ba_80', '{}'), (113, 1, 80, 'stripe.kyc_stall_reminder', pg_temp.id(80)::text, '{}'),
  (114, 1, 80, 'stripe.deadline_warning_7d', pg_temp.id(80)::text, '{}'), (115, 1, 80, 'stripe.deadline_warning_3d', pg_temp.id(80)::text, '{}'),
  (116, 1, 80, 'stripe.deadline_warning_1d', pg_temp.id(80)::text, '{}'),
  (117, 1, 80, 'business.rsvp_approval_requested', NULL, jsonb_build_object('eventId', pg_temp.id(200), 'count', 2)),
  (118, 1, 80, 'business.stay_request_received', NULL, jsonb_build_object('stay_group_id', pg_temp.id(250))),
  (119, 1, 80, 'business.stay_reconciliation_attention', NULL, jsonb_build_object('stay_group_id', pg_temp.id(250))),
  (120, 1, 81, 'business.brand_invite_pending', pg_temp.id(270)::text, '{}'),
  (121, 1, 80, 'business.gig.counter', NULL, jsonb_build_object('contractId', pg_temp.id(260))),
  (122, 1, 80, 'business.gig.dispute', NULL, jsonb_build_object('contract_id', pg_temp.id(261))),
  (123, 1, 80, 'business.gig.posts_submitted', NULL, jsonb_build_object('contractId', pg_temp.id(262))),
  (124, 1, 80, 'business.gig.script_ready', NULL, jsonb_build_object('contractId', pg_temp.id(263))),
  (125, 1, 80, 'business.gig.video_ready', NULL, jsonb_build_object('contractId', pg_temp.id(264))),
  -- Nothing can tell for these: no record of the ask, or no id of the thing.
  (130, 1, 80, 'business.door_tap_not_completed', pg_temp.id(245)::text, '{}'), (131, 1, 80, 'business.site_admin_requested', NULL, '{}'),
  (132, 1, 80, 'stripe.payout_failed', 'po_2', '{"release_id":null}'), (133, 1, 80, 'business.rsvp_approval_requested', NULL, '{"eventId":"not an id"}'),
  (134, 1, NULL, 'business.dispute_opened', 'dp_80', '{}'), (135, 1, 80, 'business.order_paid', NULL, '{}'),
  -- The same guest list, for someone who works the door, the event manager, and another brand's owner.
  (140, 3, 80, 'business.rsvp_approval_requested', NULL, jsonb_build_object('eventId', pg_temp.id(200))),
  (141, 4, 80, 'business.rsvp_approval_requested', NULL, jsonb_build_object('eventId', pg_temp.id(200))),
  (142, 2, 80, 'business.rsvp_approval_requested', NULL, jsonb_build_object('eventId', pg_temp.id(200))),
  -- Ids of brand 81's things on rows of brand 80.
  (143, 1, 80, 'business.dispute_opened', 'dp_81', '{}'), (144, 1, 80, 'business.rsvp_approval_requested', NULL, jsonb_build_object('eventId', pg_temp.id(201))),
  -- Payment alerts of someone who may not see the brand's money, and one of brand 81's own.
  (145, 4, 80, 'business.dispute_opened', 'dp_80', '{}'), (146, 2, 81, 'business.dispute_opened', 'dp_81', '{}');
INSERT INTO public.notifications (id, user_id, type, title, body, brand_id, related_id, data, created_at)
SELECT pg_temp.id(n), pg_temp.id(who), type, 't', 'b', pg_temp.id(brand), related, data, now() - interval '1 hour' FROM kind;
-- Every row of person 1 again for everyone on the team, half of them read, and brand 81's dispute for 7 and 8.
INSERT INTO public.notifications (id, user_id, type, title, body, brand_id, related_id, data, created_at, read_at, is_read)
SELECT pg_temp.id(1000 * p + n), pg_temp.id(p), type, 't', 'b', pg_temp.id(brand), related, data, now() - interval '1 hour', CASE WHEN n % 2 = 0 THEN now() END, n % 2 = 0
  FROM kind, generate_series(3, 8) p WHERE who = 1 OR n = 111;
INSERT INTO public.notifications (id, user_id, type, title, body, brand_id, related_id, created_at)
SELECT pg_temp.id(1000 * p + 146), pg_temp.id(p), 'business.dispute_opened', 't', 'b', pg_temp.id(81), 'dp_81', now() - interval '1 hour' FROM generate_series(7, 8) p;
SET LOCAL session_replication_role = origin;

-- ── S-1: waiting is waiting, read or not ───────────────────────────────────────────────────
SELECT pg_temp.be(1);
SELECT pg_temp.ok(pg_temp.says(n) = 'open', 'S-1 open: ' || type || ' ' || n) FROM kind WHERE n BETWEEN 101 AND 125 AND who = 1 ORDER BY n;
SELECT pg_temp.be(5);
SELECT pg_temp.ok(pg_temp.says(111) = 'open', 'S-1 open for venue staff: the till');
SELECT pg_temp.be(1);
SELECT public.inbox_read_v1('host', NULL, pg_temp.id(80));
SELECT pg_temp.ok((SELECT bool_and(read_at IS NOT NULL AND is_read) FROM public.notifications WHERE user_id = pg_temp.id(1) AND brand_id = pg_temp.id(80)), 'S-1 mark all read still reads them, so the dot and the count go');
SELECT pg_temp.ok(bool_and(pg_temp.says(n) = 'open'), 'S-1 and every one of them is still open') FROM kind WHERE n BETWEEN 101 AND 125 AND who = 1;

-- ── S-2: nothing can tell ──────────────────────────────────────────────────────────────────
UPDATE public.notifications SET read_at = NULL, is_read = false WHERE id IN (SELECT pg_temp.id(n) FROM kind WHERE who = 1);
SELECT pg_temp.ok(pg_temp.says(n) = '-', 'S-2 no answer: ' || type || ' ' || n) FROM kind WHERE n BETWEEN 130 AND 135 ORDER BY n;

-- ── S-3: other people and other brands ─────────────────────────────────────────────────────
SELECT pg_temp.ok(pg_temp.says(143) = '-' AND pg_temp.says(144) = '-', 'S-3 an id of another brand''s thing says nothing');
SELECT pg_temp.ok(public.inbox_open_v1('host')::text NOT LIKE '%' || pg_temp.id(141)::text || '%'
  AND public.inbox_open_v1('host')::text NOT LIKE '%' || pg_temp.id(146)::text || '%', 'S-3 another person''s row is not in the answer');
SELECT pg_temp.be(2);
SELECT pg_temp.ok(pg_temp.says(142) = 'done' AND pg_temp.says(146) = 'open', 'S-3 a brand they are not on asks them nothing; their own does');
SELECT pg_temp.be(3);
SELECT pg_temp.ok(pg_temp.says(140) = 'done', 'S-3 someone who cannot approve guests is not asked to');
SELECT pg_temp.be(4);
SELECT pg_temp.ok(pg_temp.says(141) = 'open' AND pg_temp.says(145) = 'done', 'S-3 the event manager approves guests and does not see disputes');
UPDATE public.brand_team_members SET removed_at = now() WHERE user_id = pg_temp.id(4);
SELECT pg_temp.ok(pg_temp.says(141) = 'done', 'S-3 and is asked nothing once off the brand');
SELECT pg_temp.be(NULL);
SELECT pg_temp.ok(pg_temp.refused($q$SELECT public.inbox_open_v1('host')$q$, '42501'), 'S-3 signed out is refused');
SELECT pg_temp.be(1);
SELECT pg_temp.ok(pg_temp.refused($q$SELECT public.inbox_open_v1('admin')$q$, '22023'), 'S-3 an unknown app is refused');
SELECT pg_temp.ok(has_function_privilege('authenticated', 'public.inbox_open_v1(text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.inbox_open_v1(text)', 'EXECUTE')
  AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
                   WHERE has_function_privilege(r, 'public.inbox_still_open_v1(uuid,text,uuid,text,jsonb,timestamptz,boolean)', 'EXECUTE')),
  'S-3 people can ask about themselves only');

-- ── S-7: an invitation from a brand that has been deleted ──────────────────────────────────
SAVEPOINT s7;
SET LOCAL session_replication_role = replica;
SELECT pg_temp.put('public.creator_accounts', jsonb_build_object('id', pg_temp.id(2)));
SELECT pg_temp.put('public.brands', jsonb_build_object('id', pg_temp.id(82), 'account_id', pg_temp.id(2), 'name', 'Third', 'slug', 'open-4931-third'));
SELECT pg_temp.put('public.brand_invitations', jsonb_build_object('id', pg_temp.id(271), 'brand_id', pg_temp.id(82), 'role', 'brand_admin', 'status', 'pending', 'expires_at', now() + interval '1 day'));
SELECT pg_temp.put('public.notifications', jsonb_build_object('id', pg_temp.id(147), 'user_id', pg_temp.id(1), 'type', 'business.brand_invite_pending',
  'brand_id', pg_temp.id(82), 'related_id', pg_temp.id(271)::text));
SET LOCAL session_replication_role = origin;
SELECT pg_temp.ok(pg_temp.says(147) = 'open', 'S-7 it waits while the brand is there');
SELECT pg_temp.ok((public.issue_4389_finish_brand_delete(pg_temp.id(82), pg_temp.id(2), 'delete')->>'ok')::boolean, 'S-7 its owner deletes the brand');
SELECT pg_temp.ok((SELECT status = 'pending' AND expires_at > now() FROM public.brand_invitations WHERE id = pg_temp.id(271)), 'S-7 which leaves the invitation pending');
SELECT pg_temp.ok(pg_temp.says(147) = 'done' AND pg_temp.says(120) = 'open', 'S-7 so the brand decides: it waits no longer, and the other brand''s still does');
UPDATE public.notifications SET read_at = now(), is_read = true WHERE id = pg_temp.id(147);
SELECT pg_temp.ok(pg_temp.id(147) = ANY (public.inbox_remove_v1('host', NULL, pg_temp.id(82))), 'S-7 and Clear read takes it');
ROLLBACK TO SAVEPOINT s7;

-- ── S-6: one list of kinds, and the money asked once per brand ─────────────────────────────
SELECT pg_temp.ok(count(*) > 15 AND count(*) FILTER (WHERE m[1] <> ALL (private.inbox_asking_kinds_v1())) = 0, 'S-6 every kind the rule names is one that is read')
  FROM regexp_matches((SELECT prosrc FROM pg_proc WHERE oid = 'public.inbox_still_open_v1(uuid,text,uuid,text,jsonb,timestamptz,boolean)'::regprocedure),
                      $r$'((?:business|stripe)\.[a-z0-9_.]+)'$r$, 'g') m;
SELECT pg_temp.ok((SELECT array_agg(k ORDER BY k) FROM unnest(private.inbox_asking_kinds_v1()) k)
  = (SELECT array_agg(k ORDER BY k) FROM (SELECT type AS k FROM kind WHERE n BETWEEN 101 AND 125 UNION SELECT 'stripe.account_deauthorized') x),
  'S-6 and the kinds that are read are the ones tested here');
SELECT pg_temp.same('S-6 everything waiting: the same answers as the rule alone, for the owner and each team member');
SELECT pg_temp.be(7);
SELECT pg_temp.ok(pg_temp.says(7101) = 'open' AND pg_temp.says(7146) = 'done', 'S-6 two brands, money rights on the first only');
SELECT pg_temp.be(8);
SELECT pg_temp.ok(pg_temp.says(8101) = 'done' AND pg_temp.says(8146) = 'open', 'S-6 two brands, money rights on the second only');
SELECT pg_temp.ok(NOT public.inbox_still_open_v1(pg_temp.id(8), 'business.dispute_opened', pg_temp.id(80), 'dp_80', '{}', now())
  AND public.inbox_still_open_v1(pg_temp.id(8), 'business.dispute_opened', pg_temp.id(81), 'dp_81', '{}', now()), 'S-6 the rule alone asks about the money itself');
SELECT pg_temp.be(6);
SELECT pg_temp.ok(pg_temp.says(6101) = 'open' AND pg_temp.says(6118) = 'open' AND pg_temp.says(6109) = 'open', 'S-6 a finance manager sees what waits');
UPDATE public.brand_team_members SET role = 'scanner' WHERE user_id = pg_temp.id(6);
SELECT pg_temp.ok(pg_temp.says(6101) = 'done' AND pg_temp.says(6109) = 'done' AND pg_temp.says(6102) = '-', 'S-6 and is asked nothing about money once that right is gone');
SELECT pg_temp.same('S-6 a right taken away: still the same answers');
UPDATE public.brand_team_members SET removed_at = now() WHERE user_id = pg_temp.id(6);
SELECT pg_temp.be(6);
SELECT pg_temp.ok(public.inbox_open_v1('host')->'open' = jsonb_build_array(pg_temp.id(6120)),
  'S-6 off the brand, only the invitation to another one waits');
SELECT pg_temp.ok(public.inbox_open_v1('explorer') = '{"open": [], "done": []}', 'S-6 Explorer has none of these kinds');
SELECT pg_temp.be(NULL);
SET LOCAL ROLE anon;
SELECT pg_temp.ok(pg_temp.refused($q$SELECT public.inbox_open_v1('host')$q$, '42501'), 'S-6 someone signed out cannot ask');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.ok(pg_temp.refused($q$SELECT public.inbox_still_open_v1('49310000-0000-4000-a000-000000000001', 'business.dispute_opened', '49310000-0000-4000-a000-000000000080', 'dp_80', '{}', now(), true)$q$, '42501')
  AND pg_temp.refused($q$SELECT private.inbox_asking_kinds_v1()$q$, '42501'), 'S-6 nobody can put the money answer in themselves, or ask for someone else');
RESET ROLE;
SELECT pg_temp.be(1);

-- ── S-8: past its last day ─────────────────────────────────────────────────────────────────
-- I-4931-DISPUTE-WAIT-ENDS (#4931): A dispute waits for the host only until its last day. With no known last day it waits; when the day moves later it waits again. An alert that a newer one took over does not wait beside it.
SAVEPOINT s8;
SET LOCAL session_replication_role = replica;
CREATE FUNCTION pg_temp.due(p timestamptz) RETURNS text LANGUAGE sql AS $f$
  UPDATE public.stripe_disputes SET evidence_due_by = p WHERE stripe_dispute_id = 'dp_80';
  UPDATE public.paystack_disputes SET response_due_by = p WHERE paystack_dispute_id = '9001';
  SELECT pg_temp.says(101) || ' ' || pg_temp.says(102) || ' ' || pg_temp.says(103) $f$;
SELECT pg_temp.ok(pg_temp.due(now() + interval '1 minute') = 'open open open', 'S-8 before its last day it waits');
SELECT pg_temp.ok(pg_temp.due(now() - interval '1 minute') = 'done done done', 'S-8 after it nobody is asked, for both processors');
SELECT pg_temp.same('S-8 past the last day: the same answers as the rule alone');
SELECT pg_temp.be(1);
SELECT pg_temp.ok(pg_temp.due(now() + interval '2 days') = 'open open open', 'S-8 the day moved later: it waits again');
SELECT pg_temp.ok(pg_temp.due(NULL) = 'open open open', 'S-8 no known day: it waits');
UPDATE public.notifications SET data = COALESCE(data, '{}') || '{"disputeNow": "newer"}' WHERE id = pg_temp.id(102);
SELECT pg_temp.ok(pg_temp.says(102) = 'done' AND pg_temp.says(101) = 'open', 'S-8 an alert a newer one took over does not wait beside it');
ROLLBACK TO SAVEPOINT s8;

-- ── S-4: dealt with ────────────────────────────────────────────────────────────────────────
-- One of the two guests is answered: the row still waits for the other. A later ask is not its business.
SET LOCAL session_replication_role = replica;
UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = pg_temp.id(210);
SELECT pg_temp.ok(pg_temp.says(117) = 'open', 'S-4 one guest of two answered: still open');
UPDATE public.event_rsvps SET approval_status = 'denied' WHERE id = pg_temp.id(211);
SELECT pg_temp.put('public.event_rsvps', jsonb_build_object('event_id', pg_temp.id(200), 'approval_status', 'pending', 'rsvp_status', 'going', 'created_at', now()));
SELECT pg_temp.ok(pg_temp.says(117) = 'done', 'S-4 both answered: done, whoever asks next');
-- Money back for the late payment, in two parts.
SELECT pg_temp.put('public.venue_till_refunds', jsonb_build_object('payment_id', pg_temp.id(242), 'amount_minor', 200, 'tip_minor', 0, 'method', 'tap'));
SELECT pg_temp.ok(pg_temp.says(110) = 'open', 'S-4 part of a late payment refunded: still open');
SELECT pg_temp.put('public.venue_till_refunds', jsonb_build_object('payment_id', pg_temp.id(242), 'amount_minor', 300, 'tip_minor', 0, 'method', 'tap'));
UPDATE public.stripe_disputes SET status = 'under_review' WHERE stripe_dispute_id = 'dp_80';
UPDATE public.paystack_disputes SET is_resolved = true;
UPDATE public.brand_payout_releases SET status = 'released', error_message = NULL WHERE brand_id = pg_temp.id(80);
UPDATE public.brand_payout_admin_holds SET paused_at = now();
UPDATE public.order_installments SET status = 'collected', stripe_payment_intent_id = 'pi', collected_at = now() WHERE id = pg_temp.id(231);
UPDATE public.venue_till_sales SET state = 'voided' WHERE id = pg_temp.id(241);
UPDATE public.stripe_external_accounts SET status = 'removed' WHERE stripe_external_account_id = 'ba_80';
UPDATE public.stripe_connect_accounts SET requirements = '{"currently_due":[],"eventually_due":["tax_id"],"disabled_reason":"requirements.pending_verification"}' WHERE brand_id = pg_temp.id(80);
UPDATE public.stay_reservation_groups SET state = 'confirmed', request_deadline = NULL WHERE id = pg_temp.id(250);
SELECT pg_temp.put('public.stay_refunds', jsonb_build_object('group_id', pg_temp.id(250), 'payment_attempt_id', pg_temp.id(251), 'state', 'succeeded', 'provider', 'stripe', 'requested_by_type', 'system'));
UPDATE public.brand_invitations SET status = 'declined', declined_at = now() WHERE id = pg_temp.id(270);
UPDATE public.gig_change_proposals SET status = 'declined' WHERE contract_id = pg_temp.id(260);
UPDATE public.gig_disputes SET status = 'escalated' WHERE contract_id = pg_temp.id(261);
UPDATE public.gig_contracts SET state = CASE state WHEN 'posts_submitted' THEN 'posts_verified' WHEN 'script_sent' THEN 'script_locked' WHEN 'delivered' THEN 'approved' ELSE state END;
SET LOCAL session_replication_role = origin;
SELECT pg_temp.ok(pg_temp.says(n) = 'done', 'S-4 done: ' || type || ' ' || n) FROM kind WHERE n BETWEEN 101 AND 125 AND who = 1 ORDER BY n;
SELECT pg_temp.same('S-4 everything dealt with: still the same answers as the rule alone');
SELECT pg_temp.be(5);
SELECT pg_temp.ok(pg_temp.says(111) = 'done', 'S-4 done: the check was voided');
SELECT pg_temp.be(1);
-- A disconnected payment account waits until one is connected again.
INSERT INTO public.notifications (id, user_id, type, title, body, brand_id, related_id) VALUES (pg_temp.id(150), pg_temp.id(1), 'stripe.account_deauthorized', 't', 'b', pg_temp.id(80), 'acct');
SELECT pg_temp.ok(pg_temp.says(150) = 'done', 'S-4 done: stripe.account_deauthorized');
SET LOCAL session_replication_role = replica;
UPDATE public.stripe_connect_accounts SET detached_at = now() WHERE brand_id = pg_temp.id(80);
SET LOCAL session_replication_role = origin;
SELECT pg_temp.ok(pg_temp.says(150) = 'open' AND pg_temp.says(113) = 'done', 'S-4 open: stripe.account_deauthorized');

-- ── S-5: Clear read keeps what still waits; removing it by hand does not ───────────────────
SELECT public.inbox_read_v1('host', NULL, pg_temp.id(80));
SELECT pg_temp.ok(cleared @> ARRAY[pg_temp.id(117), pg_temp.id(130), pg_temp.id(135)] AND NOT cleared @> ARRAY[pg_temp.id(150)],
  'S-5 Clear read takes what is done and what nothing can tell, and leaves what waits')
  FROM (SELECT public.inbox_remove_v1('host', NULL, pg_temp.id(80)) AS cleared) x;
SELECT pg_temp.ok(pg_temp.says(150) = 'open', 'S-5 it is still there and still open');
SELECT pg_temp.ok(public.inbox_remove_v1('host', ARRAY[pg_temp.id(150)]) = ARRAY[pg_temp.id(150)] AND pg_temp.says(150) = '-', 'S-5 the person can remove it');
SELECT pg_temp.ok(public.inbox_restore_v1('host', ARRAY[pg_temp.id(150)]) = ARRAY[pg_temp.id(150)] AND pg_temp.says(150) = 'open', 'S-5 and Undo brings it back, open');
ROLLBACK;
