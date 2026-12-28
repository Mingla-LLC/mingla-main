-- #5022: a venue order refund gives back this refund's share of Mingla's whole
-- fee (issue_5022_order_refund_fee), whichever of the three makers wrote it.
-- MINGLA-INVARIANT: I-5022-REFUND-WHOLE-FEE | issue #5022 | A venue order refund records the whole fee on the charge and gives back its share; part refunds that empty the charge give back exactly the whole fee, never more
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
CREATE FUNCTION public.t50_fee(p_refund uuid, p_amount integer, p_fee integer, p_reference text, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r public.source_refunds%ROWTYPE;
BEGIN
  SELECT * INTO STRICT r FROM public.source_refunds WHERE id = p_refund;
  PERFORM public.t50_eq(r.original_application_fee_cents, 19, p_label || ': the whole fee on the charge, as the provider has it');
  PERFORM public.t50_eq(array[r.buyer_refund_requested_cents, r.fee_reversal_required_cents, r.platform_fee_absorption_cents, r.organizer_refund_liability_cents],
    array[p_amount, p_fee, p_fee, p_amount - p_fee], p_label || ': the guest''s money, and who gives what back');
  PERFORM public.t50_eq((SELECT jsonb_object_agg(a.allocation_type, a.amount_cents) FROM public.source_refund_ledger_allocations a WHERE a.refund_id = r.id),
    jsonb_strip_nulls(jsonb_build_object('buyer_refund', p_amount, 'organizer_refund_liability', nullif(p_amount - p_fee, 0), 'platform_application_fee_reversal', nullif(p_fee, 0))),
    p_label || ': the money book says the same');
  PERFORM public.t50_eq(r.provider_payment_reference, p_reference, p_label || ': the payment as the provider reports it');
END $f$;

-- 1. The Till's card refund.
SELECT public.t50_card('whole');
SELECT public.t50_refund('whole');
SELECT public.t50_fee(public.t50_id('whole_ref'), 900, 19, 'pi_t5022_' || public.t50_id('whole_car'), 'F1 the whole payment');
SELECT public.t50_card('part');
SELECT public.t50_refund('part', 300);
SELECT public.t50_fee(public.t50_id('part_ref'), 300, 6, 'pi_t5022_' || public.t50_id('part_car'), 'F2 a third of it');
SELECT public.t50_card('naira', NULL, 50, 0, true);
SELECT public.t50_refund('naira');
SELECT public.t50_eq(array[(r).original_application_fee_cents, (r).fee_reversal_required_cents], array[10000, 10000], 'F3 the same on Paystack'),
  public.t50_eq((r).provider_payment_reference, (SELECT paystack_reference FROM public.venue_orders WHERE id = public.t50_id('naira_car')), 'F3 by its Paystack reference')
FROM (SELECT public.t50_ref('naira') r) x;

-- 2. Line refunds of a paid order, and then the rest of it. 19 does not divide
-- by three: 6, 7, and the 6 that are left.
CREATE FUNCTION public.t50_paid_order(p_k text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := public.t50_order(p_k, '[{"item":"bread","qty":1}]');
BEGIN
  UPDATE public.venue_orders SET service_fee_bps = 50, platform_service_fee_cents = 5 WHERE id = v;
  PERFORM public.t50_pay(v);
  RETURN v;
END $f$;
SELECT public.t50_paid_order('lines');
CREATE FUNCTION public.t50_part(p_k text, p_amount integer) RETURNS uuid LANGUAGE sql AS $f$
  SELECT (public.issue_4490_venue_order_mint_partial_refund(public.t50_id(p_k), p_amount, public.t50_id('owner'), 'Sold out', gen_random_uuid()::text)->>'refundId')::uuid $f$;
SELECT public.t50_fee(public.t50_part('lines', 300), 300, 6, 'pi_t5022_' || public.t50_id('lines'), 'F4 the first line');
SELECT public.t50_fee(public.t50_part('lines', 300), 300, 7, 'pi_t5022_' || public.t50_id('lines'), 'F5 the second');
SELECT public.t50_settle(id) FROM public.source_refunds WHERE source_id = public.t50_id('lines');
SELECT public.t50_fee((public.pg_venue_order_mint_refund(public.t50_id('lines'), 'venue_order_venue_approved', 'brand_staff', public.t50_id('owner'), 'Closed early')->>'refundId')::uuid,
  300, 6, 'pi_t5022_' || public.t50_id('lines'), 'F6 the rest of the order');
SELECT public.t50_eq((SELECT sum(fee_reversal_required_cents)::int FROM public.source_refunds WHERE source_id = public.t50_id('lines')), 19, 'F7 together: the whole fee, not a cent more');

-- 3. A stopped refund gave nothing back, so the next one still can; and tried
-- again beside it, both together stay inside the fee.
SELECT public.t50_paid_order('stopped');
SELECT public.t50_fee(public.t50_part('stopped', 450), 450, 10, 'pi_t5022_' || public.t50_id('stopped'), 'F8 half');
UPDATE public.source_refunds SET buyer_state = 'failed_terminal', financial_state = 'failed_terminal' WHERE source_id = public.t50_id('stopped');
SELECT public.t50_fee(public.t50_part('stopped', 450), 450, 9, 'pi_t5022_' || public.t50_id('stopped'), 'F9 the other half');
UPDATE public.source_refunds SET buyer_state = 'failed_terminal', financial_state = 'failed_terminal' WHERE source_id = public.t50_id('stopped');
SELECT public.t50_fee((public.pg_venue_order_mint_refund(public.t50_id('stopped'), 'venue_order_venue_approved', 'brand_staff', public.t50_id('owner'), 'Closed early')->>'refundId')::uuid,
  900, 19, 'pi_t5022_' || public.t50_id('stopped'), 'F10 all of it, when neither half went');

-- 4. A payment that came too late, as before: all of it.
SELECT public.t50_paid_order('late');
SELECT public.t50_fee((public.pg_venue_order_mint_refund(public.t50_id('late'), 'late_payment_no_value', 'system', NULL, NULL)->>'refundId')::uuid,
  900, 19, 'pi_t5022_' || public.t50_id('late'), 'F11 a late payment');
SELECT public.t50_eq(array[has_function_privilege('anon', f, 'EXECUTE'), has_function_privilege('authenticated', f, 'EXECUTE'), has_function_privilege('service_role', f, 'EXECUTE')],
  array[false, false, false], 'F12 nobody calls the share on its own') FROM (SELECT 'public.issue_5022_order_refund_fee(uuid, bigint)'::text f) x;
ROLLBACK;
