-- #5022: Mingla's fee on an order goes back once. A refund that stopped keeps
-- the share it was given, and may still pay its guest long after others used
-- that share: its share is settled when the guest is recorded as paid.
-- MINGLA-INVARIANT: I-5022-FEE-NEVER-OVER-RETURNED | issue #5022 | What goes back of Mingla's fee on an order is never more than was taken, and each refund's share goes back at most once. A refund's share is settled in the step that records its guest as paid (or that it was given back another way), and nothing past the fee can be recorded as returned
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
INSERT INTO t50_ids VALUES ('helper', gen_random_uuid());
INSERT INTO auth.users (id, email) VALUES (public.t50_id('helper'), 'helper@t5022-fee.test');
INSERT INTO public.admin_users (id, email, role, status) VALUES (public.t50_id('helper'), 'helper@t5022-fee.test', 'admin', 'active');

-- A paid phone order: bread 9.00 and soda 3.00, Mingla's fee 0.18.
CREATE FUNCTION public.t50_phone(p_k text, p_provider text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_order(p_k, '[{"item":"bread","qty":1},{"item":"soda","qty":1}]');
  PERFORM public.t50_pay(public.t50_id(p_k));
  IF p_provider = 'paystack' THEN PERFORM public.t50_paystack(public.t50_id(p_k)); END IF;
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
CREATE FUNCTION public.t50_sorted(p_ref text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.admin_request_source_refund_action(public.t50_id(p_ref || '_ref'), 'resolve_ops', 'Paid by hand', public.t50_id('helper'), 'helper@t5022-fee.test') $f$;
-- The fee that a refund still asks for, if any.
CREATE FUNCTION public.t50_fee_too(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF (public.t50_ref(p_k)).fee_state NOT IN ('processed', 'not_required') THEN PERFORM public.t50_said(p_k, 'processed', 'application_fee_reversal'); END IF;
END $f$;
CREATE FUNCTION public.t50_paid_after_all(p_k text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.t50_said(p_k, 'processed', 'buyer_refund', NULL, 'provider_status_confirmed'); SELECT public.t50_fee_too(p_k) $f$;
CREATE FUNCTION public.t50_comes_back(p_k text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.t50_said(p_k, 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed') $f$;
CREATE FUNCTION public.t50_order_of(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT 'fee ' || (SELECT sum(s.fee_reversal_processed_cents) FROM public.source_refunds s WHERE s.source_id = o.id) || ' of ' || (o.mingla_fee_cents + o.platform_service_fee_cents)
    || ', guest ' || o.refunded_amount_cents || ' ' || o.payment_status || ', owed ' || o.refund_failed_minor FROM public.venue_orders o WHERE o.id = public.t50_id(p_k) $f$;
-- What is written down for one refund: fee asked, fee the venue already had, what the venue bears; and the money book.
CREATE FUNCTION public.t50_book(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT r.buyer_state || ' ' || r.fee_state || ' ' || r.financial_state || ': ' || concat_ws('/', r.fee_reversal_required_cents, r.application_fee_already_reversed_cents, r.organizer_refund_liability_cents)
    || ' = ' || (SELECT string_agg(a.amount_cents || ' ' || a.state, ', ' ORDER BY a.allocation_type) FROM public.source_refund_ledger_allocations a WHERE a.refund_id = r.id)
  FROM public.t50_ref(p_k) r $f$;

-- 1. The whole order's refund stopped and staff marked it sorted. An item was
-- refunded, with its share, and came back. Then the first one paid after all.
CREATE FUNCTION public.t50_late(p_k text, p_provider text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k, p_provider);
  PERFORM public.t50_cancel(p_k); PERFORM public.t50_said(p_k, 'failed_terminal'); PERFORM public.t50_sorted(p_k);
  PERFORM public.t50_sold_out(p_k, 1); PERFORM public.t50_said(p_k || '1', 'processed'); PERFORM public.t50_fee_too(p_k || '1');
  PERFORM public.t50_comes_back(p_k || '1');
  PERFORM public.t50_eq(public.t50_order_of(p_k), 'fee 14 of 18, guest 0 paid, owed 0', 'O1 ' || p_provider || ' the item came back, its share stayed with the venue');
  PERFORM public.t50_paid_after_all(p_k);
END $f$;
SELECT public.t50_late('naira', 'paystack'), public.t50_late('dollars', 'stripe');
SELECT public.t50_eq(public.t50_order_of(k), 'fee 18 of 18, guest 1200 refunded, owed 0', 'O1 ' || k || ' a late refund brings back only what is left of the fee; the guest is paid and owed nothing'),
  public.t50_eq(public.t50_book(k), 'processed processed reconciled: 4/14/1196 = 1200 posted, 1196 posted, 4 posted', 'O1 ' || k || ' and the money book says the same')
FROM unnest(array['naira', 'dollars']) k;
SELECT public.t50_eq((SELECT r->>'late' || ' ' || (r->'shares'->(public.t50_id('dollars1_ref')::text)->>'minor') FROM public.issue_5022_order_fee_returned(public.t50_id('dollars_ref')) r), 'false 14',
  'O1 Stripe is asked for 4 once it says that 14 went back');

-- 2. The same news again, and the same share again: nothing more goes back.
SELECT public.t50_paid_after_all('naira');
SELECT public.t50_said('naira', 'processed', 'application_fee_reversal', 'again', NULL, 1);
SELECT public.t50_eq(public.t50_order_of('naira'), 'fee 18 of 18, guest 1200 refunded, owed 0', 'O2 each share once');

-- 3. The whole fee went back with one that came back: none is asked for.
CREATE FUNCTION public.t50_none_left(p_k text, p_provider text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k, p_provider);
  PERFORM public.t50_sold_out(p_k, 1); PERFORM public.t50_said(p_k || '1', 'failed_terminal'); PERFORM public.t50_sorted(p_k || '1');
  PERFORM public.t50_cancel(p_k); PERFORM public.t50_said(p_k, 'processed'); PERFORM public.t50_fee_too(p_k); PERFORM public.t50_comes_back(p_k);
  PERFORM public.t50_eq(public.t50_order_of(p_k), 'fee 18 of 18, guest 0 paid, owed 300', 'O3 ' || p_provider || ' the whole order came back, the fee stayed with the venue');
  PERFORM public.t50_paid_after_all(p_k || '1');
END $f$;
SELECT public.t50_none_left('none', 'paystack'), public.t50_none_left('nonein', 'stripe');
SELECT public.t50_eq(public.t50_order_of(k), 'fee 18 of 18, guest 900 partial_refund, owed 300', 'O3 ' || k || ' the item paid after all, without a share of its own'),
  public.t50_eq(public.t50_book(k || '1'), 'processed not_required reconciled: 0/14/900 = 900 posted, 900 posted, 0 prepared', 'O3 ' || k || ' and nothing waits for a fee')
FROM unnest(array['none', 'nonein']) k;
SELECT public.t50_ok((public.t50_ref('nonein1')).provider_check_due_at <= clock_timestamp(), 'O3 Stripe is asked whether that is so');

-- 4. Both reached the guest. The fee still goes back once, and none of it counts as kept from one that came back.
SELECT public.t50_phone('both', 'paystack');
SELECT public.t50_cancel('both'); SELECT public.t50_said('both', 'failed_terminal'); SELECT public.t50_sorted('both');
SELECT public.t50_sold_out('both', 1); SELECT public.t50_said('both1', 'processed'); SELECT public.t50_fee_too('both1');
SELECT public.t50_paid_after_all('both');
SELECT public.t50_eq(public.t50_order_of('both'), 'fee 18 of 18, guest 1200 refunded, owed 0', 'O4 two refunds paid: the fee goes back once'),
  public.t50_eq(public.t50_book('both'), 'processed processed reconciled: 4/0/1196 = 1200 posted, 1196 posted, 4 posted', 'O4 and the venue bears the rest');
-- Paid, and its share not written down yet: it counts already.
SELECT public.t50_phone('wait', 'paystack');
SELECT public.t50_cancel('wait'); SELECT public.t50_said('wait', 'failed_terminal'); SELECT public.t50_sorted('wait');
SELECT public.t50_sold_out('wait', 1); SELECT public.t50_said('wait1', 'processed');
SELECT public.t50_paid_after_all('wait'); SELECT public.t50_fee_too('wait1');
SELECT public.t50_eq(public.t50_order_of('wait'), 'fee 18 of 18, guest 1200 refunded, owed 0', 'O4 in either order');

-- 5. An order where nothing of this happened keeps its share.
SELECT public.t50_phone('plain', 'paystack'); SELECT public.t50_cancel('plain'); SELECT public.t50_said('plain', 'failed_terminal'); SELECT public.t50_paid_after_all('plain');
SELECT public.t50_eq(public.t50_book('plain'), 'processed processed reconciled: 18/0/1182 = 1200 posted, 1182 posted, 18 posted', 'O5 late, and nobody used its share: all of it');

-- 6. Nothing past the fee can be written down as returned, whoever tries.
SELECT public.t50_phone('forced', 'paystack'); SELECT public.t50_sold_out('forced', 1); SELECT public.t50_said('forced1', 'processed'); SELECT public.t50_fee_too('forced1');
SELECT public.t50_sold_out('forced', 2); SELECT public.t50_said('forced2', 'processed');
UPDATE public.source_refunds SET fee_reversal_required_cents = 5, platform_fee_absorption_cents = 5, organizer_refund_liability_cents = 295 WHERE id = public.t50_id('forced2_ref');
DO $$ BEGIN
  PERFORM public.t50_said('forced2', 'processed', 'application_fee_reversal');
  RAISE EXCEPTION 'FAIL O6 19 of 18 was written down';
EXCEPTION WHEN check_violation THEN
  PERFORM public.t50_eq(SQLERRM, 'application_fee_over_returned', 'O6 refused, out loud');
END $$;
SELECT public.t50_eq(public.t50_order_of('forced'), 'fee 14 of 18, guest 1200 refunded, owed 0', 'O6 and nothing was written');

-- 7. The venue had been paid out. It owes what the guest got less the fee, once.
SELECT public.t50_phone('out', 'paystack');
WITH rel AS (
  INSERT INTO public.brand_payout_releases (brand_id, occurrence_key, surface, provider, currency, anchor_end_at, releasable_at, gross_cents,
    mingla_fee_cents, net_release_cents, organiser_cash_delivered_cents, status, released_at)
  SELECT brand_id, 't5022-out', 'venue_menu_order', 'paystack', lower(currency), now() - interval '2 days', now() - interval '1 day', 1200, 18, 1182, 1182, 'released', now()
  FROM public.venue_orders WHERE id = public.t50_id('out') RETURNING id)
INSERT INTO public.payout_release_items (release_id, source_type, source_id, gross_cents, mingla_fee_cents, net_cents, source_finalized_at)
  SELECT id, 'venue_menu_order', public.t50_id('out'), 1200, 18, 1182, now() - interval '3 days' FROM rel;
SELECT public.t50_cancel('out'); SELECT public.t50_said('out', 'failed_terminal'); SELECT public.t50_sorted('out');
SELECT public.t50_sold_out('out', 1); SELECT public.t50_said('out1', 'processed'); SELECT public.t50_fee_too('out1'); SELECT public.t50_comes_back('out1');
SELECT public.t50_paid_after_all('out');
SELECT public.t50_eq((SELECT sum(d.principal_cents)::int FROM public.organiser_payout_debts d JOIN public.brand_payout_releases b ON b.id = d.origin_release_id WHERE b.occurrence_key = 't5022-out'), 1182,
  'O7 a venue that was paid out owes 1200 less the whole fee');
ROLLBACK;
