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
CREATE FUNCTION public.t50_was(p_k text, p_what text DEFAULT 'whole') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k);
  ALTER TABLE public.source_refunds DISABLE TRIGGER issue_5022_order_refund_moved;
  ALTER TABLE public.source_refunds DISABLE TRIGGER issue_5022_order_refund_made;
  IF p_what = 'whole' THEN PERFORM public.t50_cancel(p_k); PERFORM public.t50_said(p_k, 'failed_terminal');
  ELSE PERFORM public.t50_sold_out(p_k, 2); PERFORM public.t50_said(p_k || '2', 'failed_terminal'); END IF;
  ALTER TABLE public.source_refunds ENABLE TRIGGER issue_5022_order_refund_moved;
  ALTER TABLE public.source_refunds ENABLE TRIGGER issue_5022_order_refund_made;
END $f$;
CREATE FUNCTION public.t50_days() RETURNS text LANGUAGE sql AS $f$
  SELECT md5((SELECT string_agg(c::text, '' ORDER BY c.id) FROM public.venue_day_closes c) || (SELECT string_agg(s::text, '' ORDER BY s.id) FROM public.venue_till_sales s)) $f$;
-- Money handed over on the same check since.
CREATE FUNCTION public.t50_was_till(p_k text, p_method text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_card(p_k || '_check');
  UPDATE public.venue_orders SET session_id = (SELECT session_id FROM public.venue_till_sales WHERE id = public.t50_id(p_k || '_check')) WHERE id = public.t50_id(p_k);
  INSERT INTO public.venue_till_refunds (payment_id, amount_minor, method, reason, by_user_id, device_user_id, business_date, client_request_id)
  SELECT id, 300, p_method, 'Mistake', public.t50_id('owner'), public.t50_id('owner'), business_date, gen_random_uuid() FROM public.venue_till_payments WHERE id = public.t50_id(p_k || '_check_pay');
END $f$;
SELECT public.t50_was('w' || g) FROM generate_series(1, 9) g;
SELECT public.t50_was('witem', 'item');
SELECT public.t50_eq(public.t50_owed('w1') || public.t50_team('w1'), '0', 'O16 as it stands before: nothing shown, nobody told');
-- w1 is still owed. Everyone else but the last two got it another way.
SELECT public.issue_4490_venue_order_mint_partial_refund(public.t50_id('w2'), 1200, public.t50_id('owner'), 'Sold out', 'w2');
UPDATE public.source_refunds SET buyer_state = 'processed', buyer_refund_processed_cents = 1200 WHERE source_id = public.t50_id('w2') AND buyer_state = 'queued';
SELECT public.issue_5022_refund_requeue(public.t50_id('w3_ref'), 'Tried again');
SELECT public.t50_was_till('w4', 'cash');
SELECT public.t50_was_till('w5', 'own_machine');
UPDATE public.source_refunds SET ops_status = 'resolved' WHERE id = public.t50_id('w6_ref');
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, amount, currency, status, reason, raw_event, venue_order_id)
SELECT 'dp_' || k, 'ch_' || k, 'acct_t5022', public.t50_id('brand'), 1200, 'usd', st, 'fraudulent', '{}', public.t50_id(k) FROM (VALUES ('w7', 'lost'), ('w8', 'won')) x(k, st);
SELECT public.issue_4490_venue_order_mint_partial_refund(public.t50_id('w9'), 300, public.t50_id('owner'), 'Sold out', 'w9');
UPDATE public.venue_orders SET refund_failed_minor = 0 WHERE id = public.t50_id('w9');
SELECT public.issue_4490_day_close(public.t50_id('venue'), public.issue_4490_till_business_date(public.t50_id('venue'), now()), 0, public.t50_id('owner'), NULL, gen_random_uuid());
CREATE TEMP TABLE t50_before ON COMMIT DROP AS SELECT public.t50_days() AS days, (SELECT count(*) FROM public.notification_outbox) AS said;
SELECT public.t50_eq(public.issue_5022_order_refund_fill(), 4, 'O17 four are still owed');
SELECT public.t50_eq((SELECT string_agg(k || '=' || public.t50_owed(k), ' ' ORDER BY k) FROM unnest(array['w1','w2','w3','w4','w5','w6','w7','w8','w9','witem']) k),
  'w1=1200 w2=0 w3=0 w4=0 w5=0 w6=0 w7=0 w8=1200 w9=900 witem=300', 'O17 what each guest still needs; not one whose money went back by another refund, a retry, cash, a card machine, by hand or through the bank');
SELECT public.t50_eq(public.t50_team('w1') || '|' || public.t50_team('witem') || '|' || public.t50_team('w4'), 'finance owner refunds|finance owner refunds|', 'O18 the team is told, once each');
SELECT public.t50_eq((SELECT payload->>'body' FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('w9')::text),
  'Harmattan Kitchen: the guest still needs $9.00 back.', 'O18 with what is still owed');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox) - (SELECT said FROM t50_before), 12::bigint, 'O18 four orders, three people, and no guest');
SELECT public.t50_eq(public.t50_days(), (SELECT days FROM t50_before), 'O19 checks and closed days are as they were');
SELECT public.t50_eq(public.issue_5022_order_refund_fill(), 0, 'O20 running it again fills nothing');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox) - (SELECT said FROM t50_before), 12::bigint, 'O20 and tells nobody');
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

SELECT public.t50_eq((SELECT string_agg(DISTINCT p.proname || ':' || r.rolname, ' ' ORDER BY p.proname || ':' || r.rolname) FROM pg_proc p CROSS JOIN pg_roles r
  WHERE p.proname IN ('issue_5022_order_refund_owed', 'issue_5022_venue_refund_people', 'issue_5022_order_refund_notice_due', 'issue_5022_order_refund_moved', 'issue_5022_order_refund_retry',
    'issue_5022_order_refund_fill', 'issue_5022_order_refund_tell_team', 'issue_5022_order_refund_review_done')
    AND r.rolname IN ('anon', 'authenticated', 'service_role') AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')),
  'issue_5022_order_refund_notice_due:service_role issue_5022_order_refund_retry:service_role', 'O26 only the server may ask');
ROLLBACK;
