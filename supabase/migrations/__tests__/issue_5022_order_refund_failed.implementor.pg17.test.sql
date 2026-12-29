-- #5022: a phone order's card refund that does not go through is told once,
-- and can be tried again from Orders, once and never for more than was paid.
-- MINGLA-INVARIANT: I-5022-ORDER-REFUND-FAILURE-TOLD | issue #5022 | Every failure of a phone order's card refund tells the people who can refund there and the guest once each, and leaves the order with something to try again
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
UPDATE public.push_moments SET enabled = true, enabled_at = now() - interval '1 day' WHERE moment = 'refund_stuck';
INSERT INTO t50_ids SELECT k, gen_random_uuid() FROM unnest(array['refunds', 'nextdoor', 'finance', 'device', 'helper', 'left', 'blind']) k;
INSERT INTO auth.users (id, email) SELECT v, k || '@t5022-order.test' FROM t50_ids WHERE k IN ('refunds', 'nextdoor', 'finance', 'device', 'helper', 'left', 'blind');
INSERT INTO public.admin_users (id, email, role, status) VALUES (public.t50_id('helper'), 'helper@t5022-order.test', 'admin', 'active');
INSERT INTO public.brand_team_members (id, brand_id, user_id, role, accepted_at, removed_at, granted_via, granted_admin_user_id)
SELECT gen_random_uuid(), public.t50_id('brand'), public.t50_id(k), r, now(), CASE WHEN k = 'left' THEN now() END, COALESCE(g, 'invite'), CASE WHEN g IS NOT NULL THEN public.t50_id('helper') END
FROM (VALUES ('refunds', 'venue_staff', NULL), ('nextdoor', 'venue_staff', NULL), ('finance', 'finance_manager', NULL), ('device', 'venue_staff', NULL), ('blind', 'venue_staff', NULL),
  ('helper', 'brand_admin', 'mingla_admin'), ('left', 'brand_admin', NULL)) x(k, r, g)
ON CONFLICT DO NOTHING;
INSERT INTO public.brand_team_member_venue_grants (member_id, venue_id, access_profile, capabilities)
SELECT m.id, public.t50_id('venue'), 'custom',
  CASE i.k WHEN 'device' THEN array['venue.till_device', 'venue.sell'] WHEN 'blind' THEN array['venue.sell', 'venue.manage_money']
    ELSE array['restaurant.view_orders', 'venue.manage_money'] END
FROM public.brand_team_members m JOIN t50_ids i ON i.v = m.user_id WHERE i.k IN ('refunds', 'device', 'blind');

-- A paid phone order: bread 9.00 and soda 3.00 unless told otherwise.
CREATE FUNCTION public.t50_phone(p_k text, p_lines jsonb DEFAULT '[{"item":"bread","qty":1},{"item":"soda","qty":1}]', p_opts jsonb DEFAULT '{}') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_order(p_k, p_lines, p_opts);
  PERFORM public.t50_pay(public.t50_id(p_k));
END $f$;
CREATE FUNCTION public.t50_cancel(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.pg_venue_order_mint_refund(public.t50_id(p_k), 'venue_order_guest_cancel', 'guest', NULL, 'The guest cancelled');
  INSERT INTO t50_ids SELECT p_k || '_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(p_k) AND refund_kind = 'venue_order_guest_cancel';
END $f$;
CREATE FUNCTION public.t50_sold_out(p_k text, p_no integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_out(public.t50_id(p_k), p_no);
  PERFORM public.t50_resolve(public.t50_id(p_k), p_no, NULL, p_k || p_no);
  INSERT INTO t50_ids SELECT p_k || p_no || '_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(p_k)
    AND id NOT IN (SELECT v FROM t50_ids);
END $f$;
CREATE FUNCTION public.t50_team(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg(i.k, ' ' ORDER BY i.k), '') FROM public.notification_outbox n JOIN t50_ids i ON i.v = n.user_id
    AND i.k IN ('owner', 'seller', 'stranger', 'refunds', 'nextdoor', 'finance', 'device', 'helper', 'left', 'blind', 'owner2')
  WHERE n.category_key = 'business.refund_stuck' AND n.payload->>'orderId' = public.t50_id(p_k)::text $f$;
CREATE FUNCTION public.t50_guest(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg((n.payload->>'channel_hint') || ':' || n.contact || ':' || (n.payload->>'amount') || ':' || (n.payload->>'venue_name'), ' ' ORDER BY n.id_no), '')
  FROM (SELECT o.*, row_number() OVER (ORDER BY (o.payload->>'refund_event_id')::bigint, o.payload->>'channel_hint') id_no FROM public.notification_outbox o) n
  WHERE n.category_key = 'buyer_till_refund_failed' AND n.payload->>'venue_order_id' = public.t50_id(p_k)::text $f$;
CREATE FUNCTION public.t50_owed(p_k text) RETURNS bigint LANGUAGE sql AS $f$ SELECT refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id(p_k) $f$;
CREATE FUNCTION public.t50_again(p_k text, p_req uuid DEFAULT gen_random_uuid(), p_by text DEFAULT 'owner') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_5022_order_refund_retry(public.t50_id(p_k), public.t50_id(p_by), p_req) $f$;
CREATE FUNCTION public.t50_refunds(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(refund_kind || ':' || buyer_refund_requested_cents || ':' || buyer_state || ':' || active_buyer_attempt_no, ' ' ORDER BY requested_at, refund_kind)
  FROM public.source_refunds WHERE source_type = 'venue_menu_order' AND source_id = public.t50_id(p_k) $f$;

-- 1. A cancelled order: pending, then failed.
SELECT public.t50_phone('one');
SELECT public.t50_cancel('one');
SELECT public.t50_said('one', 'provider_pending');
SELECT public.t50_eq(public.t50_team('one') || public.t50_guest('one') || public.t50_owed('one'), '0', 'O1 nothing is said while it is on its way');
SELECT public.t50_said('one', 'failed_terminal', 'buyer_refund', 'one-1');
SELECT public.t50_eq(public.t50_team('one'), 'finance owner refunds', 'O1 whoever may refund here, once each; not a seller, the Till, Mingla''s helper or someone who left');
SELECT public.t50_eq((SELECT array[payload->>'title', payload->>'body', payload->>'deep_link', payload->>'venueId'] FROM public.notification_outbox
    WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('one')::text),
  array['A refund didn’t go through', 'Harmattan Kitchen: the guest still needs $12.00 back.',
    'mingla-business://venue/' || public.t50_id('venue') || '/orders/' || public.t50_id('one'), public.t50_id('venue')::text], 'O1 the approved words, and it opens the order');
SELECT public.t50_eq(public.t50_guest('one'), 'email:ada@example.com:$12.00:Harmattan Kitchen sms:+15550001111:$12.00:Harmattan Kitchen', 'O1 the guest by email and text');
SELECT public.t50_eq((SELECT array_agg(DISTINCT status || ' ' || next_attempt_at) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed'), array['retry_wait infinity'], 'O1 held for a sender that knows these words');
SELECT public.claim_notification_outbox(25);
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND status = 'retry_wait'), 2::bigint, 'O1 one that does not is never handed them');
SELECT public.t50_eq(public.t50_owed('one'), 1200::bigint, 'O1 the order says what the guest still needs');
SELECT public.t50_said('one', 'failed_terminal', 'buyer_refund', 'one-1');
SELECT public.t50_said('one', 'failed_terminal', 'buyer_refund', 'one-2');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE payload->>'orderId' = public.t50_id('one')::text OR payload->>'venue_order_id' = public.t50_id('one')::text), 5::bigint, 'O2 the same failure again: nobody hears twice');

-- 2. Paid, then it came back. The order is not refunded any more.
SELECT public.t50_phone('two');
UPDATE public.venue_orders SET spot_label_at_order = 'Table 7' WHERE id = public.t50_id('two');
SELECT public.t50_cancel('two');
SELECT public.t50_said('two', 'processed');
SELECT public.t50_eq((SELECT payment_status || refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id('two')), 'refunded0', 'O3 refunded');
SELECT public.t50_said('two', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq((SELECT payment_status || refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id('two')) || ' ' || public.t50_team('two'), 'paid1200 finance owner refunds', 'O3 a paid refund that came back is told too');
SELECT public.t50_eq((SELECT payload->>'body' FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('two')::text),
  'Table 7 at Harmattan Kitchen: the guest still needs $12.00 back.', 'O3 with the table');

-- 3. Trying it again: one new try, however often it is pressed.
SELECT public.t50_raises(format('SELECT public.t50_again(%L, gen_random_uuid(), %L)', 'one', 'stranger'), 'not_authorized', 'O4 not a stranger');
SELECT public.t50_raises(format('SELECT public.t50_again(%L, gen_random_uuid(), %L)', 'one', 'nextdoor'), 'not_authorized', 'O4 nor someone without the right to refund here');
SELECT public.t50_raises(format('SELECT public.t50_again(%L, gen_random_uuid(), %L)', 'one', 'owner2'), 'not_authorized', 'O4 nor another brand''s owner');
SELECT public.t50_eq(public.t50_again('one', '50220000-0000-4000-e000-000000000001', 'refunds'), jsonb_build_object('orderId', public.t50_id('one'), 'refundFailedMinor', 0, 'replayed', false), 'O5 tried again');
SELECT public.t50_eq(public.t50_refunds('one'), 'venue_order_guest_cancel:1200:queued:2', 'O5 one refund, its second try');
SELECT public.t50_eq(public.t50_again('one', '50220000-0000-4000-e000-000000000001', 'refunds')->>'replayed', 'true', 'O5 the same press again changes nothing');
SELECT public.t50_raises('SELECT public.t50_again(''one'')', 'order_refund_not_failed', 'O5 a second person is told there is nothing left to try');
SELECT public.t50_eq(public.t50_refunds('one'), 'venue_order_guest_cancel:1200:queued:2', 'O5 still one try');
SELECT public.t50_said('one', 'failed_terminal', 'buyer_refund', 'one-old', NULL, 1, 're_old');
SELECT public.t50_eq(public.t50_owed('one'), 0::bigint, 'O5 late news of the first try changes nothing');
SELECT public.t50_said('one', 'failed_terminal');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('one')::text), 2::bigint, 'O6 the second failure is told to the team');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id('one')::text), 2::bigint, 'O6 not to the guest, who had heard nothing better since');
SELECT public.t50_again('one');
SELECT public.t50_said('one', 'provider_pending');
SELECT public.t50_said('one', 'failed_terminal');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id('one')::text), 4::bigint, 'O6 the guest hears again after a try that was on its way');
SELECT public.t50_ok(public.issue_5022_order_refund_notice_due((SELECT max((payload->>'refund_event_id')::bigint) FROM public.notification_outbox WHERE payload->>'venue_order_id' = public.t50_id('one')::text)), 'O7 the message may leave while the guest still needs it');
SELECT public.t50_again('one');
SELECT public.t50_eq(public.issue_5022_order_refund_notice_due((SELECT max((payload->>'refund_event_id')::bigint) FROM public.notification_outbox WHERE payload->>'venue_order_id' = public.t50_id('one')::text)), false, 'O7 not once it is being sent again');
SELECT public.t50_said('one', 'processed');
SELECT public.t50_eq((SELECT payment_status || ':' || refunded_amount_cents || ':' || refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id('one')), 'refunded:1200:0', 'O8 paid at last, once');
SELECT public.t50_raises('SELECT public.t50_again(''one'')', 'order_refund_not_failed', 'O8 nothing more to try');

-- 4. Sold-out items: each is its own refund, and only what failed is sent again.
SELECT public.t50_phone('three', '[{"item":"bread","qty":1},{"item":"soda","qty":1},{"item":"cocktail","qty":1}]');
SELECT public.t50_sold_out('three', 1);
SELECT public.t50_sold_out('three', 2);
SELECT public.t50_said('three1', 'processed');
SELECT public.t50_said('three2', 'failed_terminal');
SELECT public.t50_eq((SELECT payment_status || ':' || refunded_amount_cents || ':' || refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id('three')), 'partial_refund:900:300', 'O9 one item refunded, one still owed');
SELECT public.t50_eq((SELECT payload->>'amount' FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id('three')::text LIMIT 1), '$3.00', 'O9 the guest hears about that item''s money');
SELECT public.t50_again('three');
SELECT public.t50_eq((SELECT array_agg(buyer_state || active_buyer_attempt_no ORDER BY buyer_refund_requested_cents) FROM public.source_refunds WHERE source_id = public.t50_id('three')), array['queued2', 'processed1'], 'O9 only that item is sent again');

-- 5. An item failed, then the whole order was cancelled and failed as well:
-- one try for all of it, never the item twice.
SELECT public.t50_phone('four');
SELECT public.t50_sold_out('four', 2);
SELECT public.t50_said('four2', 'failed_terminal');
SELECT public.t50_cancel('four');
SELECT public.t50_eq(public.t50_owed('four'), 0::bigint, 'O10 the cancelled order''s refund takes in the item that failed');
SELECT public.t50_said('four', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('four'), 1200::bigint, 'O10 all of it is owed');
SELECT public.t50_again('four');
SELECT public.t50_eq((SELECT sum(buyer_refund_requested_cents) FILTER (WHERE buyer_state = 'queued') FROM public.source_refunds WHERE source_id = public.t50_id('four')), 1200::bigint, 'O10 no more than the guest paid is sent');
SELECT public.t50_raises(format('SELECT public.issue_5022_refund_requeue(%L, %L)', public.t50_id('four2_ref'), 'Admin'), 'refund_over_paid', 'O10 nor from Admin beside it');

-- 6. The whole refund failed, and an item was refunded on its own since: the
-- rest goes back as a refund of its own.
SELECT public.t50_phone('five');
SELECT public.t50_cancel('five');
SELECT public.t50_said('five', 'failed_terminal');
SELECT public.issue_4490_venue_order_mint_partial_refund(public.t50_id('five'), 300, public.t50_id('owner'), 'Sold out', 'five');
SELECT public.t50_eq(public.t50_owed('five'), 900::bigint, 'O11 what is left after the item');
SELECT public.t50_again('five');
SELECT public.t50_eq((SELECT array_agg(buyer_refund_requested_cents || buyer_state ORDER BY buyer_refund_requested_cents) FROM public.source_refunds WHERE source_id = public.t50_id('five')), array['300queued', '900queued', '1200failed_terminal'], 'O11 the rest, and no more');
SELECT public.t50_eq(public.t50_owed('five'), 0::bigint, 'O11 all on its way');

-- 7. A Till device needs a PIN, as for any refund there.
SELECT public.t50_phone('six');
SELECT public.t50_cancel('six');
SELECT public.t50_said('six', 'failed_terminal');
SELECT public.t50_raises(format('SELECT public.t50_again(%L, gen_random_uuid(), %L)', 'six', 'device'), 'pin_session', 'O12 the Till asks for a PIN');
SELECT public.t50_eq(public.t50_refunds('six'), 'venue_order_guest_cancel:1200:failed_terminal:1', 'O12 and nothing was sent');

-- 8. Trouble with a message.
SELECT public.t50_phone('eight');
SELECT public.t50_cancel('eight');
CREATE FUNCTION public.t50_boom() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'no messages today'; END $f$;
CREATE TRIGGER t50_boom BEFORE INSERT ON public.notification_outbox FOR EACH ROW EXECUTE FUNCTION public.t50_boom();
SELECT public.t50_said('eight', 'failed_terminal');
DROP TRIGGER t50_boom ON public.notification_outbox;
SELECT public.t50_eq(public.t50_owed('eight'), 1200::bigint, 'O13 a message that cannot be written never loses the failure');

-- 9. Unanswered for a day: a person looks, for phone orders too; other refunds as before.
SELECT public.t50_phone('nine');
SELECT public.t50_cancel('nine');
UPDATE public.source_refunds SET requested_at = now() - interval '25 hours' WHERE id = public.t50_id('nine_ref');
SELECT public.schedule_source_refund_retry(public.t50_id('nine_ref'), 'provider_unavailable');
SELECT public.t50_eq((SELECT ops_status FROM public.source_refunds WHERE id = public.t50_id('nine_ref')), 'needs_review', 'O14 a day without an answer is looked at');
-- 10. Refunds that failed before any of this existed are filled in once.
-- MINGLA-INVARIANT: I-5022-OLD-REFUND-FAILURES-FILLED | issue #5022 | A card refund of a phone order that failed before failures were told is filled in once, tells the team once and never the guest, and is left alone when the money went back another way
-- As if none of it were there yet: nothing keeps the stored amount.
CREATE FUNCTION public.t50_before_it(p_off boolean) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE t record;
BEGIN
  FOR t IN SELECT tgrelid::regclass AS tab, tgname FROM pg_trigger
           WHERE tgname LIKE 'issue\_5022\_order\_refund\_%' OR tgname LIKE 'issue\_5022\_order\_owed\_%' LOOP
    EXECUTE format('ALTER TABLE %s %s TRIGGER %I', t.tab, CASE WHEN p_off THEN 'DISABLE' ELSE 'ENABLE' END, t.tgname);
  END LOOP;
END $f$;
CREATE FUNCTION public.t50_was(p_k text, p_what text DEFAULT 'whole') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k);
  IF p_what = 'whole' THEN PERFORM public.t50_cancel(p_k); PERFORM public.t50_said(p_k, 'failed_terminal');
  ELSE PERFORM public.t50_sold_out(p_k, 2); PERFORM public.t50_said(p_k || '2', 'failed_terminal'); END IF;
END $f$;
CREATE FUNCTION public.t50_days() RETURNS text LANGUAGE sql AS $f$
  SELECT md5((SELECT string_agg(c::text, '' ORDER BY c.id) FROM public.venue_day_closes c) || (SELECT string_agg(s::text, '' ORDER BY s.id) FROM public.venue_till_sales s)) $f$;
-- Money handed over on the same check since.
CREATE FUNCTION public.t50_was_till(p_k text, p_method text, p_minor bigint DEFAULT 1200) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF public.t50_id(p_k || '_check') IS NULL THEN PERFORM public.t50_card(p_k || '_check'); END IF;
  UPDATE public.venue_orders SET session_id = (SELECT session_id FROM public.venue_till_sales WHERE id = public.t50_id(p_k || '_check')) WHERE id = public.t50_id(p_k);
  INSERT INTO public.venue_till_refunds (payment_id, amount_minor, method, reason, by_user_id, device_user_id, business_date, client_request_id)
  SELECT id, p_minor, p_method, 'Mistake', public.t50_id('owner'), public.t50_id('owner'), business_date, gen_random_uuid() FROM public.venue_till_payments WHERE id = public.t50_id(p_k || '_check_pay');
END $f$;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT public.t50_before_it(true);
SET CONSTRAINTS ALL DEFERRED;
SELECT public.t50_was('w' || g) FROM generate_series(1, 9) g;
SELECT public.t50_was(k) FROM unnest(array['wa', 'wd']) k;
SELECT public.t50_was('witem', 'item');
SELECT public.t50_eq(public.t50_owed('w1') || public.t50_team('w1'), '0', 'O16 as it stands before: nothing shown, nobody told');
-- w1 is still owed. Some of the others got all of it another way, some a part.
SELECT public.issue_4490_venue_order_mint_partial_refund(public.t50_id('w2'), 1200, public.t50_id('owner'), 'Sold out', 'w2');
UPDATE public.source_refunds SET buyer_state = 'processed', buyer_refund_processed_cents = 1200 WHERE source_id = public.t50_id('w2') AND buyer_state = 'queued';
SELECT public.issue_5022_refund_requeue(public.t50_id('w3_ref'), 'Tried again');
SELECT public.t50_was_till('w4', 'cash');
SELECT public.t50_was_till('w5', 'own_machine');
SELECT public.t50_was_till('wa', 'cash', 100);
-- wd: $10 of it was refunded in Stripe's dashboard, a second one there failed.
INSERT INTO public.payment_webhook_events (stripe_event_id, type, payload, provider)
SELECT 'evt_wd' || n, t, jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object('id', re, 'amount', 1000, 'status', st, 'metadata', m,
  'payment_intent', (SELECT stripe_payment_intent_id FROM public.venue_orders WHERE id = public.t50_id('wd'))))), 'stripe'
FROM (VALUES (1, 'refund.created', 're_wd1', 'succeeded', '{}'::jsonb), (2, 'refund.updated', 're_wd1', 'succeeded', '{}'), (3, 'refund.created', 're_wd2', 'pending', '{}'),
  (4, 'refund.failed', 're_wd2', 'failed', '{}'), (5, 'refund.created', 're_wd3', 'succeeded', '{"source_refund_id":"ours"}')) x(n, t, re, st, m);
UPDATE public.source_refunds SET ops_status = 'resolved' WHERE id = public.t50_id('w6_ref');
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, amount, currency, status, reason, raw_event, venue_order_id)
SELECT 'dp_' || k, 'ch_' || k, 'acct_t5022', public.t50_id('brand'), 1200, 'usd', st, 'fraudulent', '{}', public.t50_id(k) FROM (VALUES ('w7', 'lost'), ('w8', 'won')) x(k, st);
SELECT public.issue_4490_venue_order_mint_partial_refund(public.t50_id('w9'), 300, public.t50_id('owner'), 'Sold out', 'w9');
SELECT public.issue_4490_day_close(public.t50_id('venue'), public.issue_4490_till_business_date(public.t50_id('venue'), now()), 0, public.t50_id('owner'), NULL, gen_random_uuid());
SET CONSTRAINTS ALL IMMEDIATE;
SELECT public.t50_before_it(false);
SET CONSTRAINTS ALL DEFERRED;
CREATE TEMP TABLE t50_before ON COMMIT DROP AS SELECT public.t50_days() AS days, (SELECT count(*) FROM public.notification_outbox) AS said;
SELECT public.t50_eq(public.issue_5022_order_refund_fill(), 6, 'O17 six are still owed');
SELECT public.t50_eq((SELECT string_agg(k || '=' || public.t50_owed(k), ' ' ORDER BY k) FROM unnest(array['w1','w2','w3','w4','w5','w6','w7','w8','w9','wa','wd','witem']) k),
  'w1=1200 w2=0 w3=0 w4=0 w5=0 w6=0 w7=0 w8=1200 w9=900 wa=1100 wd=200 witem=300', 'O17 what each guest still needs; not one whose money went back by another refund, a retry, cash, a card machine, by hand or through the bank; $1 of cash takes off $1, $10 from the dashboard $10');
SELECT public.t50_eq(public.t50_team('w1') || '|' || public.t50_team('witem') || '|' || public.t50_team('w4'), 'finance owner refunds|finance owner refunds|', 'O18 the team is told, once each');
SELECT public.t50_eq((SELECT payload->>'body' FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('w9')::text),
  'Harmattan Kitchen: the guest still needs $9.00 back.', 'O18 with what is still owed');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox) - (SELECT said FROM t50_before), 18::bigint, 'O18 six orders, three people, and no guest');
SELECT public.t50_eq(public.t50_days(), (SELECT days FROM t50_before), 'O19 checks and closed days are as they were');
SELECT public.t50_eq(public.issue_5022_order_refund_fill(), 0, 'O20 running it again fills nothing');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox) - (SELECT said FROM t50_before), 18::bigint, 'O20 and tells nobody');
SELECT public.t50_again('w1');
SELECT public.t50_said('w1', 'failed_terminal');
SELECT public.t50_eq(public.t50_guest('w1') <> '', true, 'O21 a new try that fails is a new failure: this time the guest hears too');

-- 11. A failed refund that others took the place of.
SELECT public.t50_phone('rep', '[{"item":"bread","qty":1},{"item":"soda","qty":1}]');
SELECT public.t50_cancel('rep');
SELECT public.issue_3645_flag_source_refund_stopped(public.t50_id('rep_ref'), 'stripe_refund_refused');
SELECT public.t50_said('rep', 'failed_terminal');
CREATE FUNCTION public.t50_review(p_k text) RETURNS text LANGUAGE sql AS $f$ SELECT ops_status FROM public.source_refunds WHERE id = public.t50_id(p_k || '_ref') $f$;
SELECT public.t50_sold_out('rep', 1);
SELECT public.t50_said('rep1', 'processed');
SELECT public.t50_eq(public.t50_review('rep'), 'needs_review', 'O22 part of it is not enough');
SELECT public.t50_sold_out('rep', 2);
SELECT public.t50_said('rep2', 'provider_pending');
SELECT public.t50_eq(public.t50_owed('rep') || public.t50_review('rep'), '0needs_review', 'O22 nor is money on its way');
SELECT public.t50_said('rep2', 'processed');
SELECT public.t50_eq(public.t50_review('rep'), 'resolved', 'O22 the guest has all of it: nothing left to review');
SELECT public.t50_phone('rep4', '[{"item":"bread","qty":1},{"item":"soda","qty":1}]');
SELECT public.t50_cancel('rep4');
SELECT public.issue_3645_flag_source_refund_stopped(public.t50_id('rep4_ref'), 'stripe_refund_refused');
SELECT public.t50_said('rep4', 'failed_terminal');
SELECT public.t50_sold_out('rep4', 1);
SELECT public.t50_sold_out('rep4', 2);
SELECT public.t50_said('rep42', 'provider_pending');
SELECT public.t50_said('rep41', 'processed');
SELECT public.t50_eq(public.t50_owed('rep4') || public.t50_review('rep4'), '0needs_review', 'O22 one of two paid and the other on its way: not yet');
SELECT public.t50_phone('rep3', '[{"item":"bread","qty":1}]');
SELECT public.t50_cancel('rep3');
SELECT public.t50_said('rep3', 'failed_terminal');
UPDATE public.source_refunds SET ops_status = 'needs_review', ops_note = 'Refund failed after a payout took it' WHERE id = public.t50_id('rep3_ref');
SELECT public.t50_sold_out('rep3', 1);
SELECT public.t50_said('rep31', 'processed');
SELECT public.t50_eq(public.t50_review('rep3'), 'needs_review', 'O23 a payout that has to be put right still needs a person');

-- 12. Everyone who is told can open that order, however old; nobody sees more
-- than before; and the owner, always on the team, is always told.
-- MINGLA-INVARIANT: I-5022-ORDER-REFUND-ALERT-OPENS | issue #5022 | The alert about an order's failed refund goes only to people who may refund at the venue and may open its orders. The brand's owner is always one
SELECT public.t50_phone('open');
SELECT public.t50_cancel('open');
UPDATE public.venue_orders SET created_at = now() - interval '40 days' WHERE id = public.t50_id('open');
SELECT public.t50_said('open', 'failed_terminal');
SELECT public.t50_eq(public.t50_team('open'), 'finance owner refunds', 'O25 staff who may refund but not open orders are not told');
CREATE FUNCTION public.t50_sees(p_who text, p_k text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', public.t50_id(p_who), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', public.t50_id(p_who)::text, true);
  -- What the Orders list and the opened order read.
  SET LOCAL ROLE authenticated;
  EXECUTE format('SELECT count(*) FROM public.venue_orders WHERE venue_id = %L AND id = %L AND refund_failed_minor > 0', public.t50_id('venue'), public.t50_id(p_k)) INTO n;
  RESET ROLE;
  PERFORM public.t50_service();
  RETURN n;
END $f$;
GRANT SELECT ON t50_ids TO authenticated;
SELECT public.t50_eq((SELECT string_agg(k || ':' || public.t50_sees(k, 'open'), ' ' ORDER BY k) FROM unnest(array['finance', 'owner', 'refunds', 'nextdoor', 'left']) k),
  'finance:1 left:0 nextdoor:0 owner:1 refunds:1', 'O25 everyone told can read it; nobody else gained it');
SELECT public.t50_raises(format('UPDATE public.brand_team_members SET removed_at = now() WHERE brand_id = %L AND user_id = %L', public.t50_id('brand'), public.t50_id('owner')),
  'cannot_remove_brand_account', 'O25 the owner cannot leave the team, so somebody is always told');

-- 13. One rule for what is still owed. After each thing that can change it the
-- order says so, and trying again sends exactly that or is refused.
-- MINGLA-INVARIANT: I-5022-ONE-RULE-FOR-WHAT-IS-OWED | issue #5022 | refund_failed_minor always equals issue_5022_order_refund_owed, and a retry sends exactly it or is refused
CREATE FUNCTION public.t50_debt(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k); PERFORM public.t50_cancel(p_k); PERFORM public.t50_said(p_k, 'failed_terminal');
END $f$;
-- What trying again puts on its way.
CREATE FUNCTION public.t50_sends(p_k text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v bigint := public.t50_out_there(p_k);
BEGIN
  PERFORM public.t50_again(p_k);
  RETURN (public.t50_out_there(p_k) - v) || ' sent, ' || public.t50_owed(p_k) || ' left';
EXCEPTION WHEN SQLSTATE 'PT409' THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION public.t50_out_there(p_k text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT COALESCE(sum(buyer_refund_requested_cents), 0)::bigint FROM public.source_refunds
  WHERE source_id = public.t50_id(p_k) AND buyer_state NOT IN ('failed_terminal', 'cancelled_no_refund_due') $f$;
CREATE FUNCTION public.t50_ops(p_ref text, p_action text DEFAULT 'resolve_ops') RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.admin_request_source_refund_action(public.t50_id(p_ref || '_ref'), p_action, 'Paid by hand', public.t50_id('helper'), 'helper@t5022-order.test');
  RETURN 'done';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION public.t50_outside(p_k text, p_re text, p_minor bigint, p_failed boolean DEFAULT false) RETURNS boolean LANGUAGE sql AS $f$
  SELECT public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, o.stripe_account_id, p_re, p_minor, 'USD', p_failed)
  FROM public.venue_orders o WHERE o.id = public.t50_id(p_k) $f$;

SELECT public.t50_debt('adm');
SELECT public.t50_eq(public.t50_ops('adm') || ' ' || public.t50_owed('adm') || ' ' || public.t50_sends('adm') || ' ' || public.t50_ops('adm', 'retry_terminal'),
  'done 0 order_refund_not_failed retry_not_allowed', 'O27 sorted by Admin: nothing left to try, in Orders or in Admin');
SELECT public.t50_debt('hand'); SELECT public.t50_was_till('hand', 'cash');
SELECT public.t50_eq(public.t50_owed('hand') || ' ' || public.t50_sends('hand'), '0 order_refund_not_failed', 'O28 all of it given back in cash');
SELECT public.t50_debt('some'); SELECT public.t50_was_till('some', 'own_machine', 100);
SELECT public.t50_eq(public.t50_owed('some') || ' ' || public.t50_sends('some'), '1100 1100 sent, 0 left', 'O28 $1 of it: the rest is owed, and only the rest is sent');
SELECT public.t50_eq((SELECT string_agg(buyer_refund_requested_cents || buyer_state, ' ' ORDER BY buyer_refund_requested_cents) FROM public.source_refunds WHERE source_id = public.t50_id('some')), '1100queued 1200failed_terminal', 'O28 as one refund');
INSERT INTO t50_ids SELECT 'somerest_ref', id FROM public.source_refunds WHERE source_id = public.t50_id('some') AND buyer_refund_requested_cents = 1100;
SELECT public.t50_said('somerest', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('some') || ' ' || public.t50_sends('some'), '1100 1100 sent, 0 left', 'O28 and when that fails, the same again');
SELECT public.t50_was_till('some', 'cash', 100);
SELECT public.t50_eq(public.t50_owed('some'), 0::bigint, 'O28 nothing is owed while it is on its way');

-- A bank dispute, open, then won, then lost.
SELECT public.t50_debt('dis');
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, amount, currency, status, reason, raw_event, venue_order_id)
SELECT 'dp_dis', 'ch_dis', 'acct_t5022', public.t50_id('brand'), 1200, 'usd', 'needs_response', 'fraudulent', '{}', public.t50_id('dis');
SELECT public.t50_eq(public.t50_owed('dis') || ' ' || public.t50_sends('dis') || ' ' || public.t50_ops('dis', 'retry_terminal'), '0 order_refund_not_failed refund_over_paid', 'O29 not while the bank decides');
UPDATE public.stripe_disputes SET status = 'won' WHERE stripe_dispute_id = 'dp_dis';
SELECT public.t50_eq(public.t50_owed('dis'), 1200::bigint, 'O29 the venue kept the money, so it is owed again');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('dis')::text), 1::bigint, 'O29 and nobody hears about the same failure twice');
UPDATE public.stripe_disputes SET status = 'lost' WHERE stripe_dispute_id = 'dp_dis';
SELECT public.t50_eq(public.t50_owed('dis') || ' ' || public.t50_sends('dis'), '0 order_refund_not_failed', 'O29 lost: the bank gave the guest the money');
SELECT public.t50_phone('nai'); SELECT public.t50_cancel('nai');
UPDATE public.venue_orders SET paystack_reference = 'ref_nai' WHERE id = public.t50_id('nai');
INSERT INTO public.paystack_disputes (paystack_dispute_id, transaction_reference, brand_id, amount_cents, currency, status)
SELECT 'pd_nai', 'ref_nai', public.t50_id('brand'), 1200, 'ngn', 'awaiting-merchant-feedback';
SELECT public.t50_said('nai', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('nai') || public.t50_team('nai'), '0', 'O30 a refund that fails during a dispute: nothing to try, nobody told yet');
UPDATE public.paystack_disputes SET status = 'resolved', is_resolved = true, resolution = 'declined' WHERE paystack_dispute_id = 'pd_nai';
SELECT public.t50_eq(public.t50_owed('nai') || ' ' || public.t50_team('nai'), '1200 finance owner refunds', 'O30 the venue won: now it is owed, and the team is told');

-- A refund made in the provider's dashboard, told twice and in any order.
SELECT public.t50_debt('dash');
SELECT public.t50_eq(public.t50_outside('dash', 're_dash', 1000) AND public.t50_outside('dash', 're_dash', 1000), true, 'O31 a refund made in the dashboard is this order''s');
SELECT public.t50_eq(public.t50_owed('dash'), 200::bigint, 'O31 and is counted once');
SELECT public.t50_outside('dash', 're_dash', 1000, true); SELECT public.t50_outside('dash', 're_dash', 1000);
SELECT public.t50_eq(public.t50_owed('dash'), 1200::bigint, 'O31 it failed, and stays failed');
SELECT public.t50_outside('dash', 're_dash2', 1000);
SELECT public.t50_eq(public.t50_sends('dash'), '200 sent, 0 left', 'O31 only the rest is sent');
SELECT public.t50_eq(public.issue_5022_order_outside_refund('stripe', 'pi_nobody', 'acct_t5022', 're_x', 5, 'USD', false), false, 'O31 a payment that is no phone order''s is not');
SELECT public.t50_debt('col');
UPDATE public.venue_orders SET refunded_amount_cents = 1000, payment_status = 'partial_refund' WHERE id = public.t50_id('col');
SELECT public.t50_eq(public.t50_owed('col') || ' ' || public.t50_sends('col'), '200 200 sent, 0 left', 'O31 nor what the order itself says went back');
-- Only what came after an item failed is about that item.
SELECT public.t50_phone('itm');
SELECT public.t50_outside('itm', 're_itm0', 200);
UPDATE public.venue_order_outside_refunds SET created_at = now() - interval '1 hour' WHERE provider_refund_id = 're_itm0';
SELECT public.t50_sold_out('itm', 2); SELECT public.t50_said('itm2', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('itm'), 300::bigint, 'O32 an earlier refund was for something else');
SELECT public.t50_outside('itm', 're_itm1', 200);
SELECT public.t50_eq(public.t50_owed('itm') || ' ' || public.t50_sends('itm'), '100 100 sent, 0 left', 'O32 a later one is taken off');
INSERT INTO t50_ids SELECT 'itmrest_ref', id FROM public.source_refunds WHERE source_id = public.t50_id('itm') AND buyer_refund_requested_cents = 100;
SELECT public.t50_said('itmrest', 'processed');
SELECT public.t50_eq(public.t50_owed('itm'), 0::bigint, 'O32 paid: nothing more');

-- Two orders of one check, one lot of cash: it is counted once.
SELECT public.t50_debt('pa'); SELECT public.t50_debt('pb');
UPDATE public.source_refunds SET requested_at = requested_at - interval '1 minute' WHERE id = public.t50_id('pa_ref');
SELECT public.t50_was_till('pa', 'cash', 100);
UPDATE public.venue_orders SET session_id = (SELECT session_id FROM public.venue_orders WHERE id = public.t50_id('pa')) WHERE id = public.t50_id('pb');
SELECT public.t50_eq(public.t50_owed('pa') || ' ' || public.t50_owed('pb'), '1100 1200', 'O33 to the one that waited longest, not to both');

-- Admin's list follows the same rule, both ways.
SELECT public.t50_debt('bk');
UPDATE public.source_refunds SET ops_status = 'needs_review' WHERE id = public.t50_id('bk_ref');
SELECT public.t50_outside('bk', 're_bk', 1200);
SELECT public.t50_eq(public.t50_owed('bk') || public.t50_review('bk'), '0resolved', 'O34 all of it refunded in the dashboard: nothing to review');
SELECT public.t50_outside('bk', 're_bk', 1200, true);
SELECT public.t50_eq(public.t50_owed('bk') || public.t50_review('bk'), '1200needs_review', 'O34 that failed too: back on the list');
SELECT public.t50_eq(public.t50_ops('bk') || public.t50_owed('bk') || public.t50_review('bk'), 'done0resolved', 'O34 and sorted by Admin after that is sorted');
SELECT public.t50_eq((SELECT COALESCE(string_agg(id::text, ' '), '') FROM public.venue_orders WHERE refund_failed_minor <> public.issue_5022_order_refund_owed(id)), '', 'O35 every order says exactly what the rule says');

-- 14. The same refund reported as paid by two messages is added once.
SELECT public.t50_phone('dup');
SELECT public.t50_sold_out('dup', 2);
SELECT public.t50_said('dup2', 'processed', 'buyer_refund', 'dup-1'); SELECT public.t50_said('dup2', 'processed', 'buyer_refund', 'dup-2');
SELECT public.t50_said_by_old('dup2', 'processed', 'dup-3');
SELECT public.t50_eq((SELECT payment_status || refunded_amount_cents FROM public.venue_orders WHERE id = public.t50_id('dup')), 'partial_refund300', 'O36 one refund, once');

-- 15. Functions from before this release, on this database: what they are told
-- is recorded as it was, never refused, and the sweep asks the provider.
-- MINGLA-INVARIANT: I-5022-OLD-CALLERS-RECORD-IT | issue #5022 | News that disagrees with what is recorded is never refused with an error
CREATE FUNCTION public.t50_due(p_k text) RETURNS boolean LANGUAGE sql AS $f$ SELECT provider_check_due_at IS NOT NULL FROM public.source_refunds WHERE id = public.t50_id(p_k || '_ref') $f$;
SELECT public.t50_phone('gap'); SELECT public.t50_cancel('gap'); SELECT public.t50_said('gap', 'processed');
SELECT public.t50_said_by_old('gap', 'failed_terminal', 'gap-1');
SELECT public.t50_eq(public.t50_refunds('gap') || ' ' || public.t50_owed('gap') || ' ' || public.t50_due('gap'), 'venue_order_guest_cancel:1200:failed_terminal:1 1200 true', 'O37 a paid refund that came back is recorded, and will be checked');
SELECT public.t50_said_by_old('gap', 'processed', 'gap-2');
SELECT public.t50_eq(public.t50_refunds('gap') || ' ' || public.t50_owed('gap') || ' ' || public.t50_due('gap'), 'venue_order_guest_cancel:1200:processed:1 0 true', 'O37 and a failed one that was paid after all');
CREATE TEMP TABLE t50_claimed ON COMMIT DROP AS SELECT id, provider_check_due_at AS due FROM public.issue_5022_refund_checks_claim(100);
SELECT public.t50_eq((SELECT count(*) FROM t50_claimed WHERE id = public.t50_id('gap_ref')) || ' ' || (SELECT count(*) FROM public.issue_5022_refund_checks_claim(100)), '1 0', 'O38 one sweep takes it');
SELECT public.issue_5022_refund_checked(id, due - interval '1 second') FROM t50_claimed;
SELECT public.t50_eq(public.t50_due('gap'), true, 'O38 a question that came up since stays');
SELECT public.issue_5022_refund_checked(id, due) FROM t50_claimed;
SELECT public.t50_eq(public.t50_due('gap'), false, 'O38 answered');
SELECT public.t50_eq((public.t50_said('gap', 'failed_terminal', 'buyer_refund', 'gap-3')->>'confirm_needed') || ' ' || public.t50_owed('gap') || ' ' || public.t50_due('gap'), 'true 0 true',
  'O39 a function of this release asks first; should it get no answer, the sweep will');

-- 16. A card refund at the Till of the same payment counts from the moment it is asked for.
SELECT public.t50_debt('till');
DO $$ DECLARE r public.source_refunds; BEGIN
  SELECT * INTO r FROM public.source_refunds WHERE id = public.t50_id('till_ref');
  INSERT INTO t50_ids VALUES ('till_t', gen_random_uuid());
  r.id := public.t50_id('till_t'); r.refund_kind := 'venue_till_refund'; r.buyer_state := 'queued'; r.buyer_refund_requested_cents := 500; r.ops_status := 'none';
  r.organizer_refund_liability_cents := 500; r.platform_fee_absorption_cents := 0; r.provider_refund_id := NULL; r.fee_reversal_required_cents := 0; r.fee_state := 'not_required'; r.idempotency_key := r.id::text;
  INSERT INTO public.source_refunds SELECT r.*;
END $$;
SELECT public.t50_eq(public.t50_owed('till'), 700::bigint, 'O40 on its way from the Till');
UPDATE public.source_refunds SET buyer_state = 'failed_terminal' WHERE id = public.t50_id('till_t');
SELECT public.t50_eq(public.t50_owed('till'), 1200::bigint, 'O40 and not when that failed');

SELECT public.t50_eq((SELECT string_agg(DISTINCT p.proname || ':' || r.rolname, ' ' ORDER BY p.proname || ':' || r.rolname) FROM pg_proc p CROSS JOIN pg_roles r
  WHERE p.proname IN ('issue_5022_order_refund_owed', 'issue_5022_order_refund_left', 'issue_5022_refund_sorted_by_ops', 'issue_5022_order_refund_store', 'issue_5022_order_owed_changed',
    'issue_5022_order_outside_refund', 'issue_5022_record_refund_news', 'issue_5022_refund_checks_claim', 'issue_5022_refund_checked', 'issue_5022_refund_failed_anew', 'issue_5022_venue_refund_people', 'issue_5022_order_refund_notice_due', 'issue_5022_order_refund_moved', 'issue_5022_order_refund_retry',
    'issue_5022_order_refund_fill', 'issue_5022_order_refund_tell_team', 'issue_5022_order_refund_review_done')
    AND r.rolname IN ('anon', 'authenticated', 'service_role') AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')),
  'issue_5022_order_outside_refund:service_role issue_5022_order_refund_notice_due:service_role issue_5022_order_refund_retry:service_role issue_5022_record_refund_news:service_role issue_5022_refund_checked:service_role issue_5022_refund_checks_claim:service_role', 'O26 only the server may ask');
ROLLBACK;
