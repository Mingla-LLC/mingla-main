-- #5022: how a check ends when part of it was refunded and the rest voided, and
-- what its receipt says afterwards.
-- MINGLA-INVARIANT: I-5022-FINISHED-RECEIPT-IS-FINISHED | issue #5022 | A finished check's receipt has no item voided after the payment and nothing left to pay, keeps its totals, and never calls a failed card refund refunded
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
-- A named check with bread 9.00 and two sodas at 3.00, of which 9.00 was paid in cash.
CREATE FUNCTION public.t50_check(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_sale uuid; v jsonb; v_o uuid := gen_random_uuid(); i text;
BEGIN
  v_sale := (public.issue_4490_till_open(public.t50_id('venue'), public.t50_id('owner'), NULL, p_k, NULL, 't5022-open-' || p_k)->>'id')::uuid;
  INSERT INTO t50_ids SELECT p_k, v_sale UNION ALL SELECT p_k || '_tab', session_id FROM public.venue_till_sales WHERE id = v_sale;
  FOREACH i IN ARRAY array['bread', 'soda', 'soda'] LOOP
    PERFORM public.t50_add(gen_random_uuid(), public.t50_id(p_k || '_tab'), public.t50_id(i), 1);
  END LOOP;
  v := public.issue_4490_till_take_payment(v_sale, 'cash', 900, 0, 900, public.t50_id('owner'), NULL, gen_random_uuid(), (public.t50_sale(p_k)).version);
  INSERT INTO t50_ids SELECT p_k || '_pay', id FROM public.venue_till_payments WHERE sale_id = v_sale;
  PERFORM public.issue_4490_till_receipt_capture(public.t50_id(p_k || '_pay'));
END $f$;
CREATE FUNCTION public.t50_give(p_k text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.issue_4490_till_refund(public.t50_id(p_k || '_pay'), 300, 0, 'Mistake', false, public.t50_id('owner'), NULL, gen_random_uuid()) $f$;
CREATE FUNCTION public.t50_void_one(p_k text, p_name text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.issue_4490_till_void(public.t50_id(p_k), NULL, (SELECT i.id FROM public.venue_order_items i JOIN public.venue_orders o ON o.id = i.venue_order_id
    WHERE o.session_id = public.t50_id(p_k || '_tab') AND i.item_name_at_order = p_name AND i.prep_state <> 'voided' ORDER BY i.id LIMIT 1),
    public.t50_id('owner'), 'Mistake', false, (public.t50_sale(p_k)).version) $f$;
CREATE FUNCTION public.t50_paper(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE((SELECT string_agg(l->>'label', ',' ORDER BY l->>'label') FROM jsonb_array_elements(r->'lines') l), '') || '|' || (r->>'finished') || '|' || (r->>'subtotalMinor')
    || '|' || (r->>'totalMinor') || '|' || (r->>'refundedMinor') || '|' || (r->>'refundFailedMinor') || '|' || jsonb_array_length(r->'refunds')
  FROM public.issue_4490_till_receipt_projection(public.t50_id(p_k || '_pay')) r $f$;
CREATE FUNCTION public.t50_money(p_k text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT money FROM public.issue_5022_till_money(array[public.t50_id(p_k)], false) $f$;

-- 1. The same check, the two ways round.
SELECT public.t50_check('refund_first');
SELECT public.t50_eq(public.t50_paper('refund_first'), 'Bread,Soda,Soda|false|1500|1500|0|0|0', 'R1 while the check is open the receipt is as it was written');
SELECT public.t50_give('refund_first');
SELECT public.t50_void_one('refund_first', 'Bread');
SELECT public.t50_check('void_first');
SELECT public.t50_void_one('void_first', 'Bread');
SELECT public.t50_eq((public.t50_sale('void_first')).state, 'paid', 'R1 only voided: paid');
SELECT public.t50_give('void_first');
SELECT public.t50_eq((public.t50_sale('refund_first')).state || ' ' || (public.t50_sale('void_first')).state, 'partially_refunded partially_refunded', 'R1 part refunded and part voided ends the same, whichever came first');
SELECT public.t50_eq(public.t50_paper('refund_first'), 'Soda,Soda|true|1500|1500|300|0|1', 'R2 the voided item is gone from the finished receipt, the totals stay');
SELECT public.t50_eq(public.t50_paper('void_first'), 'Soda,Soda|true|1500|1500|300|0|1', 'R2 the same the other way round');

-- 2. Two of the same item, one voided: one stays. Something ordered after the payment is not on this receipt.
SELECT public.t50_check('twins');
SELECT public.t50_void_one('twins', 'Soda');
SELECT public.t50_add(gen_random_uuid(), public.t50_id('twins_tab'), public.t50_id('water'), 1);
SELECT public.issue_4490_till_take_payment(public.t50_id('twins'), 'cash', (s.total_due_minor - s.paid_minor), 0, 5000, public.t50_id('owner'), NULL, gen_random_uuid(), s.version) FROM public.t50_sale('twins') s;
SELECT public.t50_eq((public.t50_sale('twins')).state, 'paid', 'R3 paid with no refund: paid');
SELECT public.t50_eq(public.t50_paper('twins'), 'Bread,Soda|true|1500|1500|0|0|0', 'R3 one of the two stays');

-- 3. The written receipt itself never changes.
SELECT public.t50_eq((SELECT jsonb_array_length(snapshot->'lines') FROM public.venue_till_receipts WHERE payment_id = public.t50_id('refund_first_pay')), 3, 'R4 what was written down stays');

-- 4. A card refund on the receipt.
SELECT public.t50_card('card');
SELECT public.issue_4490_till_receipt_capture(public.t50_id('card_pay'));
SELECT public.t50_refund('card');
SELECT public.t50_eq(public.t50_paper('card') || '|' || (public.t50_money('card')->>'refundedMinor'), 'Bread|true|900|900|900|0|1|900', 'R5 on its way: what reads refundedMinor today keeps reading it');
CREATE FUNCTION public.t50_told(p_k text) RETURNS text LANGUAGE sql AS $f$ SELECT (r->>'refundSentMinor') || ' ' || COALESCE(r->'refunds'->0->>'status', '-') FROM public.issue_4490_till_receipt_projection(public.t50_id(p_k || '_pay')) r $f$;
SELECT public.t50_eq(public.t50_told('card'), '900 sent', 'R7 on its way: sent, not refunded');
SELECT public.t50_eq(public.t50_told('void_first'), '0 refunded', 'R7 cash is refunded at once');
SELECT public.t50_said('card', 'failed_terminal');
SELECT public.t50_eq(public.t50_paper('card') || '|' || (public.t50_money('card')->>'refundedMinor'), 'Bread|true|900|900|0|900|0|0', 'R5 it did not go through: not refunded, and the receipt says so');
SELECT public.t50_eq(public.t50_told('card'), '0 -', 'R7 failed: neither');
SELECT public.issue_5022_till_refund_give_back(public.t50_id('card_pay'), 'cash', public.t50_id('owner'), NULL, gen_random_uuid(), NULL, public.t50_seen(public.t50_id('card_pay')));
SELECT public.t50_eq(public.t50_paper('card') || '|' || (public.t50_money('card')->>'refundedMinor'), 'Bread|true|900|900|900|0|1|900', 'R5 given back another way: refunded');
SELECT public.t50_eq(public.t50_told('card'), '0 refunded', 'R7 given back another way: refunded');
SELECT public.t50_card('paid');
SELECT public.issue_4490_till_receipt_capture(public.t50_id('paid_pay'));
SELECT public.t50_refund('paid');
SELECT public.t50_said('paid', 'provider_pending');
SELECT public.t50_eq(public.t50_told('paid'), '900 sent', 'R7 the bank has it: still sent');
SELECT public.t50_said('paid', 'processed');
SELECT public.t50_eq(public.t50_told('paid'), '0 refunded', 'R7 confirmed: refunded');
SELECT public.t50_eq((SELECT count(*) FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated', 'service_role') AND has_function_privilege(r.rolname, 'public.issue_5022_receipt_lines(uuid, jsonb)', 'EXECUTE')), 0::bigint, 'R6 nobody calls the lines directly');
ROLLBACK;
