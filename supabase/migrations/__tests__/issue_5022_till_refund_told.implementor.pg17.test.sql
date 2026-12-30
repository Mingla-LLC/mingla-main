-- #5022: who hears that a Till card refund did not go through.
-- MINGLA-INVARIANT: I-5022-TILL-REFUND-FAILURE-TOLD | issue #5022 | Every failure of a Till card refund tells the people who can sort it once each, and the guest only while they still need the money
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
UPDATE public.push_moments SET enabled = true, enabled_at = now() - interval '1 day' WHERE moment = 'refund_stuck';
-- The team: someone who may refund here, a seller with no rights here,
-- a finance manager, the Till device, Mingla's own helper, someone who left.
INSERT INTO t50_ids SELECT k, gen_random_uuid() FROM unnest(array['refunds', 'nextdoor', 'finance', 'device', 'helper', 'left']) k;
INSERT INTO auth.users (id, email) SELECT v, k || '@t5022-told.test' FROM t50_ids WHERE k IN ('refunds', 'nextdoor', 'finance', 'device', 'helper', 'left');
INSERT INTO public.admin_users (id, email, role, status) VALUES (public.t50_id('helper'), 'helper@t5022-told.test', 'admin', 'active');
INSERT INTO public.brand_team_members (id, brand_id, user_id, role, accepted_at, removed_at, granted_via, granted_admin_user_id)
SELECT gen_random_uuid(), public.t50_id('brand'), public.t50_id(k), r, now(), CASE WHEN k = 'left' THEN now() END, COALESCE(g, 'invite'), CASE WHEN g IS NOT NULL THEN public.t50_id('helper') END
FROM (VALUES ('refunds', 'venue_staff', NULL), ('nextdoor', 'venue_staff', NULL), ('finance', 'finance_manager', NULL), ('device', 'venue_staff', NULL),
  ('helper', 'brand_admin', 'mingla_admin'), ('left', 'brand_admin', NULL)) x(k, r, g)
ON CONFLICT DO NOTHING;
SELECT public.t50_ok(public.issue_4490_can_manage_money(public.t50_id('venue'), public.t50_id('helper')), 'A0 Mingla''s helper is on this team');
CREATE FUNCTION public.t50_team(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg(i.k, ' ' ORDER BY i.k), '') FROM public.notification_outbox n JOIN t50_ids i ON i.v = n.user_id
    AND i.k IN ('owner', 'seller', 'stranger', 'refunds', 'nextdoor', 'finance', 'device', 'helper', 'left', 'owner2')
  WHERE n.category_key = 'business.refund_stuck' AND n.payload->>'saleId' = public.t50_id(p_k)::text $f$;
CREATE FUNCTION public.t50_guest(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg((n.payload->>'channel_hint') || ':' || n.contact || ':' || COALESCE(n.country_code, '-') || ':' || (n.payload->>'amount') || ':' || (n.payload->>'venue_name'), ' ' ORDER BY n.created_at, n.payload->>'channel_hint'), '')
  FROM public.notification_outbox n WHERE n.category_key = 'buyer_till_refund_failed' AND n.payload->>'till_payment_id' = public.t50_id(p_k || '_pay')::text $f$;
CREATE FUNCTION public.t50_due(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_notice_amount(m.id) FROM public.venue_till_refund_moves m JOIN public.venue_till_refunds r ON r.id = m.refund_id
  WHERE r.source_refund_id = public.t50_id(p_k || '_ref') AND m.kind = 'failed' ORDER BY m.seq DESC LIMIT 1 $f$;
CREATE FUNCTION public.t50_give(p_k text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_give_back(public.t50_id(p_k || '_pay'), 'cash', public.t50_id('owner'), NULL, gen_random_uuid(), NULL, public.t50_seen(public.t50_id(p_k || '_pay'))) $f$;

INSERT INTO public.brand_team_member_venue_grants (member_id, venue_id, access_profile, capabilities)
SELECT m.id, public.t50_id('venue'), 'custom',
  CASE i.k WHEN 'device' THEN array['venue.till_device', 'venue.sell'] ELSE array['venue.sell', 'venue.manage_money'] END
FROM public.brand_team_members m JOIN t50_ids i ON i.v = m.user_id WHERE i.k IN ('refunds', 'device');

SELECT public.t50_eq(public.issue_5022_exact_money(900, 'USD') || ' ' || public.issue_5022_exact_money(1234567, 'NGN') || ' ' || public.issue_5022_exact_money(500000, 'NGN')
  || ' ' || public.issue_5022_exact_money(905, 'GBP') || ' ' || public.issue_5022_exact_money(5000, 'XOF'), '$9.00 ₦12,345.67 ₦5,000.00 £9.05 XOF 5,000', 'A0 amounts with their cents');

-- 1. A refund the owner made fails. A table's check.
SELECT public.t50_card('t3', 'Table 3');
UPDATE public.venue_till_payments SET receipt_email = 'guest@t5022.test', receipt_phone_e164 = '+2348012345678' WHERE id = public.t50_id('t3_pay');
SELECT public.t50_refund('t3');
SELECT public.t50_eq(public.t50_team('t3') || public.t50_guest('t3'), '', 'A1 nothing is said while it is on its way');
SELECT public.t50_said('t3', 'failed_terminal', 'buyer_refund', 't3-1');
SELECT public.t50_eq(public.t50_team('t3'), 'finance owner refunds', 'A1 the owner, the finance manager and whoever may refund here; not a seller, the Till, Mingla''s helper or someone who left');
SELECT public.t50_eq((SELECT array[payload->>'title', payload->>'body', payload->>'deep_link', payload->>'venueId'] FROM public.notification_outbox
    WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'saleId' = public.t50_id('t3')::text),
  array['A refund didn’t go through', 'Table 3 at ' || (SELECT name FROM public.venue_listings WHERE id = public.t50_id('venue')) || ': the guest still needs $9.00 back.',
    'mingla-business://venue/' || public.t50_id('venue') || '/till/' || public.t50_id('t3'), public.t50_id('venue')::text], 'A1 the approved words, and it opens the check');
SELECT public.t50_eq(public.t50_guest('t3'), 'email:guest@t5022.test:-:$9.00:' || v.name || ' sms:+2348012345678:NG:$9.00:' || v.name, 'A1 the guest by email and text')
FROM public.venue_listings v WHERE v.id = public.t50_id('venue');
SELECT public.t50_eq((SELECT array_agg(DISTINCT status || ' ' || next_attempt_at) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'till_payment_id' = public.t50_id('t3_pay')::text),
  array['retry_wait infinity'], 'A1 held for a sender that knows these words');
SELECT public.t50_said('t3', 'failed_terminal', 'buyer_refund', 't3-1');
SELECT public.t50_said('t3', 'failed_terminal', 'buyer_refund', 't3-2');
SELECT public.t50_eq(public.t50_team('t3') || '|' || (SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'till_payment_id' = public.t50_id('t3_pay')::text),
  'finance owner refunds|2', 'A2 the same failure told again: nobody hears twice');

-- 2. Whoever made the refund hears, whatever their rights now.
UPDATE public.brand_team_member_venue_grants g SET capabilities = array['venue.sell', 'venue.manage_money'] FROM public.brand_team_members m
WHERE m.id = g.member_id AND m.user_id = public.t50_id('seller') AND g.venue_id = public.t50_id('venue');
SELECT public.t50_card('mine');
SELECT public.t50_refund('mine', NULL, NULL, 'seller');
UPDATE public.brand_team_member_venue_grants g SET capabilities = array['venue.sell'] FROM public.brand_team_members m
WHERE m.id = g.member_id AND m.user_id = public.t50_id('seller') AND g.venue_id = public.t50_id('venue');
SELECT public.t50_said('mine', 'failed_terminal');
SELECT public.t50_eq(public.t50_team('mine'), 'finance owner refunds seller', 'A3 and the person who made it');
SELECT public.t50_eq((SELECT payload->>'body' FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('seller')),
  'mine at ' || (SELECT name FROM public.venue_listings WHERE id = public.t50_id('venue')) || ': the guest still needs $9.00 back.', 'A3 a check with a name of its own');
SELECT public.t50_eq(public.t50_guest('mine'), '', 'A3 no way to reach this guest: nothing is queued');

-- 3. A second try that fails is a new failure for the team. The guest hears
-- again only when that try had been on its way.
SELECT public.issue_5022_till_refund_retry(public.t50_id('t3_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', public.t50_seen(public.t50_id('t3_pay')), 5000);
SELECT public.t50_eq(public.t50_due('t3'), NULL, 'A4 being tried again: a message that has not left yet is not sent');
SELECT public.t50_said('t3', 'failed_terminal');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'saleId' = public.t50_id('t3')::text), 2::bigint, 'A4 the team hears of each failure');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'till_payment_id' = public.t50_id('t3_pay')::text), 2::bigint, 'A4 a refund refused twice at once: the guest was told once');
SELECT public.issue_5022_till_refund_retry(public.t50_id('t3_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', public.t50_seen(public.t50_id('t3_pay')), 5000);
SELECT public.t50_said('t3', 'provider_pending');
SELECT public.t50_said('t3', 'failed_terminal');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'till_payment_id' = public.t50_id('t3_pay')::text), 4::bigint, 'A4 after a try that was on its way, the guest is told again');
SELECT public.t50_eq(public.t50_due('t3'), '$9.00', 'A5 the message may leave while the guest still needs it, and says how much');
SELECT public.t50_give('t3');
SELECT public.t50_eq(public.t50_due('t3'), NULL, 'A5 a guest who was paid another way is not told it failed');
SELECT public.t50_ok(public.issue_5022_till_refund_notice_amount(gen_random_uuid()) IS NULL, 'A5 nor for a failure that is not there');

-- 4. In naira, with the guest's details from the pay page.
SELECT public.t50_card('ng', NULL, 50, 0, true);
UPDATE public.venue_orders SET buyer_email = 'ada@t5022.test' WHERE id = public.t50_id('ng_car');
SELECT public.t50_refund('ng');
SELECT public.t50_said('ng', 'failed_terminal');
SELECT public.t50_eq(public.t50_team('ng'), 'owner2', 'A6 only that brand''s people');
SELECT public.t50_eq(public.t50_guest('ng'), 'email:ada@t5022.test:-:₦5,000.00:' || v.name, 'A6 in the currency that was paid') FROM public.venue_listings v WHERE v.id = public.t50_id('venue2');

-- 5. Trouble with a message never loses the failure.
SELECT public.t50_card('odd');
SELECT public.t50_refund('odd');
CREATE FUNCTION public.t50_boom() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'no messages today'; END $f$;
CREATE TRIGGER t50_boom BEFORE INSERT ON public.notification_outbox FOR EACH ROW EXECUTE FUNCTION public.t50_boom();
SELECT public.t50_said('odd', 'failed_terminal');
DROP TRIGGER t50_boom ON public.notification_outbox;
SELECT public.t50_eq(public.issue_5022_till_refund_status(public.t50_id('odd_ref')) || '|' || (SELECT count(*) FROM public.issue_5022_refunds_to_sort(public.t50_id('venue')) f WHERE f.sale_id = public.t50_id('odd')),
  'failed|1', 'A7 the failure stands and is on the list');

-- 6. A dashboard refund covered part of it and then failed: that part is owed
-- again, and the same people hear, once (I-5022-DASHBOARD-REFUND-FAILURE-TOLD).
CREATE FUNCTION public.t50_dash(p_k text, p_re text, p_minor bigint, p_failed boolean) RETURNS text LANGUAGE sql AS $f$
  SELECT public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, o.stripe_account_id, p_re, p_minor, NULL, p_failed, clock_timestamp(), true)
  FROM public.venue_orders o WHERE o.id = public.t50_id(p_k || '_car') $f$;
CREATE FUNCTION public.t50_heard(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(substring(n.payload->>'body' FROM 'needs (.*) back'), ' ' ORDER BY n.created_at, n.payload->>'body' DESC) FROM public.notification_outbox n
  WHERE n.category_key = 'business.refund_stuck' AND n.user_id = public.t50_id('owner') AND n.payload->>'saleId' = public.t50_id(p_k)::text $f$;
SELECT public.t50_card('dash', 'Table 9'); SELECT public.t50_refund('dash'); SELECT public.t50_said('dash', 'failed_terminal');
SELECT public.t50_dash('dash', 're_d1', 300, false);
SELECT public.issue_5022_till_refund_retry(public.t50_id('dash_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', 600, 5000);
SELECT public.t50_eq(public.t50_heard('dash'), '$9.00', 'A9 the first failure');
SELECT public.t50_dash('dash', 're_d1', 300, true);
SELECT public.t50_eq(public.t50_heard('dash'), '$9.00 $3.00', 'A9 the dashboard refund failed: they hear what is owed now');
SELECT public.t50_eq((SELECT array_agg(DISTINCT payload->>'deep_link') || array_agg(DISTINCT payload->>'title') FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND payload->>'saleId' = public.t50_id('dash')::text),
  array['mingla-business://venue/' || public.t50_id('venue') || '/till/' || public.t50_id('dash'), 'A refund didn’t go through'], 'A9 the same words, and it opens the check');
SELECT public.t50_eq((SELECT count(DISTINCT user_id) FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND payload->>'body' LIKE '%$3.00%' AND payload->>'saleId' = public.t50_id('dash')::text), 3::bigint, 'A9 the same people');
SELECT public.t50_dash('dash', 're_d1', 300, true); SELECT public.t50_dash('dash', 're_d1', 300, false); SELECT public.t50_dash('dash', 're_other', 100, true);
SELECT public.t50_eq(public.t50_heard('dash'), '$9.00 $3.00', 'A9 the same news again, or one that never counted: nobody hears twice');
SELECT public.t50_dash('dash', 're_d2', 300, false); SELECT public.t50_dash('dash', 're_d2', 300, true);
SELECT public.t50_eq(public.t50_heard('dash'), '$9.00 $3.00 $3.00', 'A9 another one is another failure');

-- A guest whose own message was held back, as a dashboard refund covered it,
-- hears after all when that one fails: the same message, once, with what is owed.
CREATE FUNCTION public.t50_held(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(payload->>'channel_hint' || ' ' || (payload->>'amount') || ' ' || CASE WHEN status = 'retry_wait' AND next_attempt_at = 'infinity' THEN 'waits' ELSE COALESCE(last_error, status) END, ', ' ORDER BY created_at, payload->>'channel_hint')
  FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'till_payment_id' = public.t50_id(p_k || '_pay')::text $f$;
-- As the sender ends one: held back, or sent.
CREATE FUNCTION public.t50_sender(p_k text, p_why text) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.notification_outbox SET status = 'done', processed_at = now(), next_attempt_at = NULL, last_error = p_why
  WHERE category_key = 'buyer_till_refund_failed' AND payload->>'till_payment_id' = public.t50_id(p_k || '_pay')::text AND status <> 'done' $f$;
SELECT public.t50_card('hears', 'Table 9'); UPDATE public.venue_till_payments SET receipt_email = 'guest@t5022.test', receipt_phone_e164 = '+2348012345678' WHERE id = public.t50_id('hears_pay');
SELECT public.t50_refund('hears'); SELECT public.t50_said('hears', 'failed_terminal');
SELECT public.t50_dash('hears', 're_g1', 900, false); SELECT public.t50_sender('hears', 'refund_sorted');
SELECT public.t50_dash('hears', 're_g1', 900, true);
SELECT public.t50_eq(regexp_replace(public.t50_held('hears'), '(email|sms) ', '', 'g'), '$9.00 waits, $9.00 waits', 'A10 the guest hears after all');
-- Part of it went back in the dashboard before it left: it names what is left.
SELECT public.t50_dash('hears', 're_g0', 300, false); SELECT public.t50_eq(public.t50_due('hears'), '$6.00', 'A11 what is owed when the message leaves');
SELECT public.t50_dash('hears', 're_g0', 300, true); SELECT public.t50_eq(public.t50_due('hears'), '$9.00', 'A11 all of it again when that one failed');
SELECT public.t50_sender('hears', NULL); SELECT public.t50_dash('hears', 're_g1', 900, true); SELECT public.t50_dash('hears', 're_g2', 900, false); SELECT public.t50_dash('hears', 're_g2', 900, true);
SELECT public.t50_eq(regexp_replace(public.t50_held('hears'), '(email|sms) ', '', 'g'), '$9.00 done, $9.00 done', 'A10 once');
-- The guest was told of what a dashboard refund had left, and that one fails: once more, with what is owed now.
CREATE FUNCTION public.t50_leaves(p_k text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record; s text;
BEGIN
  UPDATE public.notification_outbox SET status = 'processing' WHERE category_key = 'buyer_till_refund_failed' AND payload->>'till_payment_id' = public.t50_id(p_k || '_pay')::text AND status = 'retry_wait';
  FOR r IN SELECT payload->>'channel_hint' || ' ' || public.issue_5022_till_refund_notice_amount((payload->>'till_refund_move_id')::uuid) AS said FROM public.notification_outbox
    WHERE category_key = 'buyer_till_refund_failed' AND payload->>'till_payment_id' = public.t50_id(p_k || '_pay')::text AND status = 'processing' ORDER BY 1
  LOOP s := concat_ws(', ', s, r.said); END LOOP;
  PERFORM public.t50_sender(p_k, NULL);
  RETURN COALESCE(s, 'nothing');
END $f$;
SELECT public.t50_card('more', 'Table 9'); UPDATE public.venue_till_payments SET receipt_email = 'guest@t5022.test', receipt_phone_e164 = '+2348012345678' WHERE id = public.t50_id('more_pay');
SELECT public.t50_refund('more'); SELECT public.t50_said('more', 'failed_terminal');
SELECT public.t50_dash('more', 're_m1', 600, false); SELECT public.t50_eq(public.t50_leaves('more'), 'email $3.00, sms $3.00', 'A12 told what was left');
SELECT public.t50_dash('more', 're_m1', 600, true); SELECT public.t50_dash('more', 're_m1', 600, true);
SELECT public.t50_eq(public.t50_leaves('more'), 'email $9.00, sms $9.00', 'A12 more is owed, and the guest hears it');
SELECT public.t50_dash('more', 're_m1', 600, true); SELECT public.t50_dash('more', 're_m2', 300, false); SELECT public.t50_dash('more', 're_m2', 300, true);
SELECT public.t50_eq(public.t50_leaves('more'), 'nothing', 'A12 once, and not when no more is owed than they were told');

SELECT public.t50_eq((SELECT string_agg(DISTINCT p.proname || ':' || r.rolname, ' ' ORDER BY p.proname || ':' || r.rolname) FROM pg_proc p CROSS JOIN pg_roles r
  WHERE p.proname IN ('issue_5022_exact_money', 'issue_5022_till_refund_people', 'issue_5022_till_refund_notice_amount', 'issue_5022_till_refund_tell', 'issue_5022_till_refund_tell_team')
    AND r.rolname IN ('anon', 'authenticated', 'service_role') AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')), 'issue_5022_till_refund_notice_amount:service_role', 'A8 only the message queue may ask');
ROLLBACK;
