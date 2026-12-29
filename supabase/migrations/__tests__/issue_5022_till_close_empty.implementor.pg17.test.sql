-- #5022: closing a Till check with nothing on it (issue_5022_till_close_empty),
-- and the refusal of a cancel from the order list (order_on_open_check).
-- MINGLA-INVARIANT: I-5022-EMPTY-CHECK-CLOSES | issue #5022 | A check with nothing left on it is closed only when nothing in its sitting is due, held or payable now; the close frees the table and takes no money
-- MINGLA-INVARIANT: I-5022-REFUND-ORDER-SAME-END | issue #5022 | A check whose items were voided and payments refunded ends the same whichever came first, in its records and in the day's figures
-- MINGLA-INVARIANT: I-5022-OPEN-CHECK-REFUSAL-NAMED | issue #5022 | An order on an open Till check is never cancelled from the order list, and the refusal has its own code
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'menu', true, NULL, NULL, NULL, 't5022-menu-on', true);
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'till', true, NULL, NULL, NULL, 't5022-till-on', true);
SELECT public.t50_service();
INSERT INTO t50_ids SELECT 'spot' || n, gen_random_uuid() FROM generate_series(1, 3) n;
INSERT INTO public.qr_spots (id, brand_id, venue_id, serving_venue_id, kind, label)
SELECT v, public.t50_id('brand'), public.t50_id('venue'), public.t50_id('venue'), 'custom', 'Table ' || right(k, 1)
FROM t50_ids WHERE k LIKE 'spot_';

CREATE FUNCTION public.t50_sale(p_k text) RETURNS public.venue_till_sales LANGUAGE sql AS $f$
  SELECT * FROM public.venue_till_sales WHERE id = public.t50_id(p_k) $f$;
CREATE FUNCTION public.t50_open(p_k text, p_spot text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  v := (public.issue_4490_till_open(public.t50_id('venue'), public.t50_id('seller'), NULL, p_k, public.t50_id(p_spot), 't5022-open-' || p_k)->>'id')::uuid;
  INSERT INTO t50_ids VALUES (p_k, v), (p_k || '_tab', (SELECT session_id FROM public.venue_till_sales WHERE id = v));
  RETURN v;
END $f$;
-- A staff round of one bread, sent or held.
CREATE FUNCTION public.t50_round(p_k text, p_sale text, p_more jsonb DEFAULT '{}') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid(); r jsonb;
BEGIN
  r := public.t50_add(v, public.t50_id(p_sale || '_tab'), public.t50_id('bread'), 1, p_more);
  IF NOT (r->>'ok')::boolean THEN RAISE EXCEPTION 'round not added: %', r; END IF;
  INSERT INTO t50_ids VALUES (p_k, v);
  RETURN v;
END $f$;
CREATE FUNCTION public.t50_void(p_sale text, p_order text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_4490_till_void(public.t50_id(p_sale), NULL, public.t50_line(public.t50_id(p_order), 1), public.t50_id('owner'),
    'Mistake', true, NULL) $f$;
CREATE FUNCTION public.t50_close(p_sale text, p_actor text DEFAULT 'seller', p_version integer DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_close_empty(public.t50_id(p_sale), public.t50_id(p_actor), COALESCE(p_version, (public.t50_sale(p_sale)).version)) $f$;
-- Refused with this code, and not one thing about the check or its sitting moved.
CREATE FUNCTION public.t50_refused(p_sale text, p_code text, p_label text, p_actor text DEFAULT 'seller', p_version integer DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  v_before jsonb := to_jsonb(public.t50_sale(p_sale)) || jsonb_build_object('sitting', (SELECT to_jsonb(s) FROM public.venue_order_sessions s WHERE s.id = public.t50_id(p_sale || '_tab')));
BEGIN
  PERFORM public.t50_raises(format('SELECT public.t50_close(%L, %L, %L)', p_sale, p_actor, p_version), p_code, p_label);
  PERFORM public.t50_eq(to_jsonb(public.t50_sale(p_sale)) || jsonb_build_object('sitting', (SELECT to_jsonb(s) FROM public.venue_order_sessions s WHERE s.id = public.t50_id(p_sale || '_tab'))),
    v_before, p_label || ': nothing changed');
END $f$;

-- 1. The refusal in the order list.
SELECT public.t50_open('listed', 'spot1');
SELECT public.t50_round('listed_r', 'listed');
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.t50_raises(format('SELECT public.biz_venue_order_transition(%L, ''cancelled'')', public.t50_id('listed_r')),
  'transition_not_allowed: order_on_open_check', 'E1 an order on an open check is not cancelled from the order list, and says why (the older code too, for an edge function deployed before this one)');
SELECT public.t50_raises(format('SELECT public.biz_venue_order_transition(%L, ''delivered'')', public.t50_id('listed_r')),
  'transition_not_allowed', 'E2 a move the order cannot make keeps its own code');
SELECT public.t50_service();
SELECT public.t50_eq((SELECT fulfillment_status FROM public.venue_orders WHERE id = public.t50_id('listed_r')), 'placed', 'E3 the order did not move');

-- 2. Every item voided: the check stays open with nothing on it, and closes.
SELECT public.t50_refused('listed', 'till_check_not_empty', 'E4 a check with an item on it');
SELECT public.t50_void('listed', 'listed_r');
SELECT public.t50_ok((s).state = 'open' AND (s).total_due_minor = 0, 'E5 voiding the last item leaves the check open with nothing due')
FROM (SELECT public.t50_sale('listed') s) x;
SELECT public.t50_raises(format('SELECT public.issue_4490_till_close_covered(%L, %L, %s)', public.t50_id('listed'), public.t50_id('owner'), (public.t50_sale('listed')).version),
  'till_close_not_covered', 'E6 the deposit close does not take it');
SELECT public.t50_refused('listed', 'not_authorized', 'E7 someone who may not sell here', 'stranger');
SELECT public.t50_refused('listed', 'till_check_changed', 'E8 an old version', 'seller', (public.t50_sale('listed')).version - 1);
SELECT public.t50_raises(format('SELECT public.issue_5022_till_close_empty(%L, %L, NULL)', public.t50_id('listed'), public.t50_id('seller')),
  'till_invalid_payload', 'E9 no version');
SELECT public.t50_raises(format('SELECT public.issue_5022_till_close_empty(%L, %L, 1)', gen_random_uuid(), public.t50_id('seller')),
  'till_sale_not_found', 'E10 a check that is not there');
SELECT set_config('t50.v', ((public.t50_sale('listed')).version)::text, true);
CREATE TEMP TABLE t50_done AS SELECT public.t50_close('listed') AS r;
SELECT public.t50_ok(r->>'state' = 'voided' AND (r->>'closed')::boolean AND NOT (r->>'replayed')::boolean, 'E11 it closes, for someone who may only sell') FROM t50_done;
SELECT public.t50_ok((s).state = 'voided' AND (s).voided_by_user_id = public.t50_id('seller') AND (s).voided_at IS NOT NULL
  AND (s).business_date IS NULL AND (s).paid_at IS NULL AND (s).paid_minor = 0, 'E12 voided, never paid') FROM (SELECT public.t50_sale('listed') s) x;
SELECT public.t50_ok(tab_state = 'voided' AND closed_at IS NOT NULL AND closed_by_user_id = public.t50_id('seller') AND settlement_method IS NULL,
  'E13 the sitting ended with it') FROM public.venue_order_sessions WHERE id = public.t50_id('listed_tab');
SELECT public.t50_eq((SELECT count(*)::int FROM public.venue_till_payments WHERE sale_id = public.t50_id('listed')), 0, 'E14 no payment was written');
SELECT public.t50_eq((SELECT count(*)::int FROM public.audit_log WHERE action = 'till.void' AND target_type = 'venue_till_sale' AND target_id = public.t50_id('listed')::text
  AND user_id = public.t50_id('seller')), 1, 'E15 one audit row');
SELECT public.t50_ok((r->>'replayed')::boolean AND (r->>'closed')::boolean AND r->>'state' = 'voided', 'E16 asked again with the first version: the same answer')
FROM (SELECT public.t50_close('listed', 'seller', current_setting('t50.v')::integer) r) x;
SELECT public.t50_eq((SELECT count(*)::int FROM public.audit_log WHERE action = 'till.void' AND target_type = 'venue_till_sale' AND target_id = public.t50_id('listed')::text), 1, 'E17 and no second audit row');
SELECT public.t50_raises(format('SELECT public.issue_4490_till_void(%L, NULL, %L, %L, ''x'', true, NULL)', public.t50_id('listed'), public.t50_line(public.t50_id('listed_r'), 1), public.t50_id('owner')),
  'till_check_closed', 'E18 a closed check takes no more changes');

-- 3. The table is free, and the sitting takes no more orders.
SELECT public.t50_ok(NOT (t->>'hasCheck')::boolean, 'E19 the Till shows the table without a check')
FROM jsonb_array_elements(public.issue_4490_till_catalog(public.t50_id('venue'), public.t50_id('seller'))->'spots') t WHERE t->>'id' = public.t50_id('spot1')::text;
SELECT public.t50_ok(r->>'reason' = 'session_not_addable' AND r->>'tabState' = 'voided', 'E20 an order for the old sitting is turned away, so it starts a new one')
FROM (SELECT public.t50_add(gen_random_uuid(), public.t50_id('listed_tab'), public.t50_id('bread'), 1) r) x;
SELECT public.t50_open('next', 'spot1');
SELECT public.t50_ok(public.t50_id('next') <> public.t50_id('listed') AND public.t50_id('next_tab') <> public.t50_id('listed_tab'), 'E21 the table opens a new check on a new sitting');
SELECT public.t50_ok(NOT c->'open' @> jsonb_build_array(jsonb_build_object('id', public.t50_id('listed'))) AND c->'open' @> jsonb_build_array(jsonb_build_object('id', public.t50_id('next')))
  AND c->'paid' = '[]', 'E22 the closed check is in neither list') FROM (SELECT public.issue_4490_till_checks(public.t50_id('venue'), public.t50_id('seller')) c) x;

-- 4. A check nothing was ever added to.
SELECT public.t50_ok((public.t50_close('next')->>'closed')::boolean, 'E23 an unused check closes');

-- 5. Anything live in the sitting refuses it, listed on the check or not.
SELECT public.t50_open('held');
SELECT public.t50_order('held_r', '[{"item":"bread","qty":1}]', '{"path":"venue_collected","source":"staff","use_channel":"staff","fulfilment":"held"}');
UPDATE public.venue_orders SET session_id = public.t50_id('held_tab') WHERE id = public.t50_id('held_r');
SELECT public.t50_refused('held', 'till_check_not_empty', 'E24 a round not sent yet');
SELECT public.t50_open('guest');
SELECT public.t50_round('guest_r', 'guest', '{"source":"guest_page","taken_by_user_id":null,"money_path":"mingla","provider":"stripe","buyer_email":"ada@example.com","buyer_phone_e164":"+15550001111","metadata":{}}');
SELECT public.t50_eq((SELECT count(*)::int FROM public.venue_till_lines WHERE sale_id = public.t50_id('guest')), 0, 'E25 a guest order the check does not list yet');
SELECT public.t50_refused('guest', 'till_payment_in_progress', 'E26 a guest order being paid');
UPDATE public.venue_orders SET expires_at = now() + interval '30 minutes' WHERE id = public.t50_id('guest_r');
SELECT public.t50_refused('guest', 'till_payment_in_progress', 'E26b and while its 30 minutes run');
-- Phone money that never came does not hold the table. Each row: the order as
-- it stands, and what its late payment comes to after the close.
CREATE FUNCTION public.t50_phone(p_k text, p_change text, p_bill boolean) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_open(p_k);
  PERFORM public.t50_round(p_k || '_r', p_k);
  PERFORM public.t50_round(p_k || '_p', p_k, '{"source":"guest_page","taken_by_user_id":null,"money_path":"mingla","provider":"stripe","buyer_email":"ada@example.com","buyer_phone_e164":"+15550001111","metadata":{}}');
  IF p_bill THEN
    UPDATE public.venue_orders SET source = 'staff', taken_by_user_id = public.t50_id('owner'), fulfillment_status = 'payment_only',
      metadata = '{"tab_settlement":"true"}' WHERE id = public.t50_id(p_k || '_p');
  END IF;
  EXECUTE format('UPDATE public.venue_orders SET %s WHERE id = %L', p_change, public.t50_id(p_k || '_p'));
  PERFORM public.t50_void(p_k, p_k || '_r');
END $f$;
-- The order's late payment is recorded and goes back in full by itself.
CREATE FUNCTION public.t50_late(p_k text, p_reason text, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v jsonb := public.t50_pay(public.t50_id(p_k || '_p'));
BEGIN
  PERFORM public.t50_ok(v->'lateRefund' IS NOT NULL AND o.payment_status = 'paid' AND o.metadata->'provider_money_review'->>'reason' = p_reason
      AND EXISTS (SELECT 1 FROM public.source_refunds r WHERE r.subject_id = o.id AND r.buyer_refund_requested_cents = o.total_cents)
      AND (public.t50_sale(p_k)).state = 'voided' AND (public.t50_sale(p_k)).overpaid_minor = 0, p_label)
  FROM public.venue_orders o WHERE o.id = public.t50_id(p_k || '_p');
END $f$;
SELECT public.t50_phone('declined', 'payment_status = ''failed''', false);
SELECT public.t50_ok((public.t50_close('declined')->>'closed')::boolean, 'E27 a declined guest order: the check closes');
SELECT public.t50_eq((SELECT fulfillment_status || ' ' || payment_status FROM public.venue_orders WHERE id = public.t50_id('declined_p')), 'cancelled failed', 'E27c and the order is cancelled');
SELECT public.t50_late('declined', 'paid_after_cancel', 'E27d paid after all, it is refunded in full');
SELECT public.t50_phone('lapsed', 'expires_at = now() - interval ''1 minute''', false);
SELECT public.t50_ok((public.t50_close('lapsed')->>'closed')::boolean, 'E28 not paid in its time: the check closes');
SELECT public.t50_late('lapsed', 'paid_after_cancel', 'E28b paid after all, it is refunded in full');
SELECT public.t50_phone('served', 'currency = currency', false);
SELECT public.t50_pay(public.t50_id('served_p'));
SELECT public.t50_refused('served', 'till_check_not_empty', 'E28c a guest''s paid order');
-- A tab's bill on the guest's phone.
SELECT public.t50_phone('bill', 'currency = currency', true);
SELECT public.t50_refused('bill', 'till_payment_in_progress', 'E29 a bill out on a phone');
UPDATE public.venue_orders SET payment_status = 'failed', stripe_payment_intent_id = 'pi_t5022_' || id WHERE id = public.t50_id('bill_p');
SELECT public.t50_refused('bill', 'tab_card_bill_open', 'E29b declined: the card bill is cancelled with the provider first');
SELECT public.t50_ok(public.issue_4490_mark_card_bill_cancelled(public.t50_id('bill_p'), public.t50_id('bill_tab')), 'E29c the edge function has cancelled it');
SELECT public.t50_ok((public.t50_close('bill')->>'closed')::boolean, 'E29d then the check closes');
SELECT public.t50_late('bill', 'paid_after_tab_moved_on', 'E29e a payment that lands all the same is refunded in full');
SELECT public.t50_phone('unsent', 'money_path = ''venue_collected'', provider = NULL', true);
SELECT public.t50_ok((public.t50_close('unsent')->>'closed')::boolean, 'E29f a bill that never went out does not hold the check');
SELECT public.t50_eq((SELECT payment_status FROM public.venue_orders WHERE id = public.t50_id('unsent_p')), 'cancelled', 'E29g and is cancelled, so it cannot go out later');
-- Two refusals at once: nothing is cancelled with the provider for a check that stays open anyway.
SELECT public.t50_phone('both', 'payment_status = ''failed'', stripe_payment_intent_id = ''pi_t5022_both''', true);
SELECT public.t50_round('both_r2', 'both');
SELECT public.t50_refused('both', 'till_check_not_empty', 'E29h an item on the check is said before the card bill');

-- 6. Money: paid, being paid, or a deposit on the check.
SELECT public.t50_open('part');
SELECT public.t50_round('part_r', 'part');
SELECT public.issue_4490_till_take_payment(public.t50_id('part'), 'cash', 400, 0, 400, public.t50_id('owner'), NULL, gen_random_uuid(), (public.t50_sale('part')).version);
SELECT public.t50_refused('part', 'till_check_not_empty', 'E30 a part payment');
-- Money and items are two rules: each refuses on its own.
SELECT public.t50_open('kept');
SELECT public.t50_round('kept_r', 'kept');
SELECT public.issue_4490_till_take_payment(public.t50_id('kept'), 'cash', 400, 50, 450, public.t50_id('owner'), NULL, gen_random_uuid(), (public.t50_sale('kept')).version);
SELECT public.issue_4490_till_refund(p.id, 400, 0, 'Mistake', false, public.t50_id('owner'), NULL, gen_random_uuid()) FROM public.venue_till_payments p WHERE p.sale_id = public.t50_id('kept');
UPDATE public.venue_orders SET payment_status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('kept_r');
SELECT public.issue_4490_till_reprice(public.t50_id('kept'));
SELECT public.t50_ok((s).total_due_minor = 0 AND (s).paid_minor = 0 AND (s).overpaid_minor = 0
  AND NOT EXISTS (SELECT 1 FROM public.venue_till_lines WHERE sale_id = (s).id AND state <> 'voided'), 'E31 no item, nothing due, and only a tip is held') FROM (SELECT public.t50_sale('kept') s) x;
SELECT public.t50_refused('kept', 'till_check_not_empty', 'E31b money alone refuses it');
SELECT public.t50_open('free');
SELECT public.t50_round('free_r', 'free');
SET LOCAL session_replication_role = replica;
UPDATE public.venue_till_lines SET kind = 'by_the_hour', venue_order_id = NULL, stay_group_id = gen_random_uuid(), amount_minor = 0 WHERE sale_id = public.t50_id('free');
UPDATE public.venue_orders SET payment_status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('free_r');
SET LOCAL session_replication_role = origin;
SELECT public.t50_refused('free', 'till_check_not_empty', 'E31c an item that costs nothing refuses it alone, with no money and no order');
SELECT public.t50_open('credit');
SET LOCAL session_replication_role = replica; -- the line only, without its booking
INSERT INTO public.venue_till_lines (sale_id, kind, reservation_id, amount_minor, state) VALUES (public.t50_id('credit'), 'deposit_credit', gen_random_uuid(), 500, 'held');
SET LOCAL session_replication_role = origin;
SELECT public.t50_refused('credit', 'till_check_not_empty', 'E32 a deposit on the check');
SELECT public.t50_open('paid');
SELECT public.t50_round('paid_r', 'paid');
SELECT public.issue_4490_till_take_payment(public.t50_id('paid'), 'cash', 900, 0, 900, public.t50_id('owner'), NULL, gen_random_uuid(), (public.t50_sale('paid')).version);
SELECT public.t50_refused('paid', 'till_check_closed', 'E33 a check already paid');

-- 7. A pay code: live, it refuses the close; past its time, it lets go. Money
-- that lands on it afterwards is kept where staff can find and refund it.
SELECT public.t50_open('code', 'spot2');
SELECT public.t50_round('code_r', 'code');
DO $code$
DECLARE v jsonb; v_car uuid; v_refund jsonb;
BEGIN
  v := public.issue_4490_till_card_prepare(public.t50_id('code'), public.t50_id('owner'), (public.t50_sale('code')).version);
  v := public.issue_4490_till_card_start(public.t50_id('code'), 'scan', 0, public.t50_id('owner'), NULL, gen_random_uuid(), (v->>'version')::integer,
    '{"provider":"stripe","stripeAccountId":"acct_t5022","currency":"USD","subtotalCents":900,"serviceChargeCents":0,"tipCents":0,"effectiveTakeRateBps":150,"serviceFeeBps":0,"minglaFeeCents":14,"platformServiceFeeCents":0,"passMinglaFee":false,"passServiceFee":false,"passTax":false,"buyerSubtotalCents":900,"taxAmountCents":0,"totalCents":900,"pricingBreakdown":{}}',
    'TFAAAAAA');
  INSERT INTO t50_ids VALUES ('code_pay', (v->>'paymentId')::uuid);
  PERFORM public.t50_refused('code', 'till_payment_in_progress', 'E34 a guest is paying');
  PERFORM public.issue_4490_till_card_cancel(public.t50_id('code_pay'), public.t50_id('owner'));
  PERFORM public.t50_void('code', 'code_r');
  PERFORM public.t50_ok((public.t50_close('code')->>'closed')::boolean, 'E35 a cancelled payment is no payment');
  SELECT carrier_order_id INTO v_car FROM public.venue_till_payments WHERE id = public.t50_id('code_pay');
  v := public.t50_pay(v_car);
  PERFORM public.t50_ok((v->>'tillPaidLate')::boolean AND (s).state = 'voided' AND (s).overpaid_minor = 900 AND (s).paid_minor = 0,
    'E36 money that lands after the close is late money on the closed check') FROM (SELECT public.t50_sale('code') s) x;
  PERFORM public.t50_ok(c->'paid' @> jsonb_build_array(jsonb_build_object('id', public.t50_id('code'), 'state', 'voided'))
    AND NOT c->'open' @> jsonb_build_array(jsonb_build_object('id', public.t50_id('code'))) AND NOT c->'paid' @> jsonb_build_array(jsonb_build_object('id', public.t50_id('listed'))),
    'E37 and only that closed check is listed, with the paid ones') FROM (SELECT public.issue_4490_till_checks(public.t50_id('venue'), public.t50_id('seller')) c) x;
  v_refund := public.issue_4490_till_mint_carrier_refund(public.t50_id('code_pay'), 900, 0, public.t50_id('owner'), NULL, 'Paid after closing', gen_random_uuid());
  PERFORM public.t50_ok(EXISTS (SELECT 1 FROM public.source_refunds WHERE subject_id = v_car), 'E37b and it can be refunded');
END $code$;

-- 7b. The same check ends the same whether its items are voided before its
-- payments are refunded or after: its records, the lists and the day. Each run
-- is rolled back; what it left is compared with the ids masked.
CREATE FUNCTION public.t50_norm(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  IF jsonb_typeof(p) = 'object' THEN
    RETURN (SELECT COALESCE(jsonb_object_agg(regexp_replace(k, '[0-9a-f]{8}-[0-9a-f-]{27}', 'id'), public.t50_norm(v)), '{}') FROM jsonb_each(p) e(k, v)
            WHERE k NOT IN ('seq', 'generatedAt', 'createdAt', 'version', 'station_rev', 'reference', 'idempotency_key', 'client_request_id', 'pickup_code', 'pickupCode', 'carrier_order_id', 'close_id', 'code'));
  ELSIF jsonb_typeof(p) = 'array' THEN
    RETURN (SELECT COALESCE(jsonb_agg(n ORDER BY n::text), '[]') FROM (SELECT public.t50_norm(v) AS n FROM jsonb_array_elements(p) e(v)) x);
  ELSIF jsonb_typeof(p) = 'string' THEN
    RETURN to_jsonb(regexp_replace(regexp_replace(p #>> '{}', '[0-9a-f]{8}-[0-9a-f-]{27}', 'id', 'g'), '(fee|re)_t5022_?[0-9a-f]+', '\1'));
  END IF;
  RETURN p;
END $f$;
-- The provider's answer to a card refund, recorded as the refund worker does.
CREATE FUNCTION public.t50_provider(p_refund uuid, p_state text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_leg text; v_try jsonb; r public.source_refunds%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.source_refunds WHERE id = p_refund;
  FOREACH v_leg IN ARRAY ARRAY['buyer_refund', 'application_fee_reversal'] LOOP
    IF v_leg = 'application_fee_reversal' AND (r.fee_state = 'not_required' OR p_state <> 'processed') THEN CONTINUE; END IF;
    IF v_leg = 'application_fee_reversal' THEN
      PERFORM public.set_source_refund_stripe_fee_identity(p_refund, 'fee_t5022' || left(replace(p_refund::text, '-', ''), 12), r.provider_account_reference, r.original_application_fee_cents);
    END IF;
    v_try := public.ensure_source_refund_attempt(p_refund, v_leg);
    PERFORM public.record_source_refund_provider_event(p_refund_id => p_refund, p_leg_type => v_leg, p_attempt_no => (v_try->>'attempt_no')::integer,
      p_event_key => p_refund || v_leg || p_state, p_provider_event_type => 'worker_reconciliation', p_provider_event_id => p_refund || v_leg || p_state,
      p_next_state => p_state, p_amount_observed_cents => CASE v_leg WHEN 'buyer_refund' THEN r.buyer_refund_requested_cents ELSE r.fee_reversal_required_cents END,
      p_provider_operation_id => 're_t5022_' || left(p_refund::text, 8) || v_leg, p_safe_reason_code => 'provider_' || p_state);
  END LOOP;
END $f$;
-- p_pays: the shares paid, e.g. {cash,card}. p_first: 'void' or 'refund'.
-- p_card: what the provider makes of a card refund, and when: 'processed' or
-- 'failed_terminal', 'now' or 'after' the check has ended.
CREATE FUNCTION public.t50_ending(p_first text, p_pays text[], p_tip integer, p_card text, p_when text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE
  v_all jsonb; v jsonb; v_sale uuid; v_tab uuid; v_order uuid := gen_random_uuid(); v_share uuid; v_m text; v_n integer := 0; v_step text; v_refunds uuid[] := '{}'; v_refund uuid; p record;
  d date := public.issue_4490_till_business_date(public.t50_id('venue'), now()); v_note text;
BEGIN
  BEGIN
    v_sale := (public.issue_4490_till_open(public.t50_id('venue'), public.t50_id('seller'), NULL, 'Same end', public.t50_id('spot3'), 't5022-same-end')->>'id')::uuid;
    SELECT session_id INTO v_tab FROM public.venue_till_sales WHERE id = v_sale;
    PERFORM public.t50_add(v_order, v_tab, public.t50_id('bread'), 1, '{}');
    PERFORM public.issue_4490_till_set_split(v_sale, 'even', '{"count": 3}', public.t50_id('owner'), (SELECT version FROM public.venue_till_sales WHERE id = v_sale));
    FOREACH v_m IN ARRAY p_pays LOOP
      v_n := v_n + 1;
      SELECT id INTO v_share FROM public.venue_till_shares WHERE sale_id = v_sale AND share_no = v_n;
      IF v_m = 'cash' THEN
        PERFORM public.issue_4490_till_pay_share(v_sale, v_share, 'cash', 300, p_tip, 300 + p_tip, public.t50_id('owner'), NULL, gen_random_uuid(), (SELECT version FROM public.venue_till_sales WHERE id = v_sale));
      ELSE
        v := public.issue_4490_till_card_prepare_share(v_sale, v_share, public.t50_id('owner'), (SELECT version FROM public.venue_till_sales WHERE id = v_sale));
        v := public.issue_4490_till_card_start_share(v_sale, v_share, 'scan', p_tip, public.t50_id('owner'), NULL, gen_random_uuid(), (v->>'version')::integer,
          jsonb_build_object('provider', 'stripe', 'stripeAccountId', 'acct_t5022', 'currency', 'USD', 'subtotalCents', 300, 'serviceChargeCents', 0, 'tipCents', p_tip,
            'effectiveTakeRateBps', 150, 'serviceFeeBps', 0, 'minglaFeeCents', 5, 'platformServiceFeeCents', 0, 'passMinglaFee', false, 'passServiceFee', false, 'passTax', false,
            'buyerSubtotalCents', 300, 'taxAmountCents', 0, 'totalCents', 300 + p_tip, 'pricingBreakdown', '{}'::jsonb), 'TFBBBBB' || chr(65 + v_n));
        PERFORM public.t50_pay((SELECT carrier_order_id FROM public.venue_till_payments WHERE id = (v->>'paymentId')::uuid));
      END IF;
    END LOOP;
    FOREACH v_step IN ARRAY CASE p_first WHEN 'void' THEN ARRAY['void', 'refund'] ELSE ARRAY['refund', 'void'] END LOOP
      IF v_step = 'void' THEN
        PERFORM public.issue_4490_till_void(v_sale, NULL, public.t50_line(v_order, 1), public.t50_id('owner'), 'Mistake', true, NULL);
      ELSE
        FOR p IN SELECT * FROM public.venue_till_payments WHERE sale_id = v_sale ORDER BY seq LOOP
          IF p.method = 'cash' THEN
            PERFORM public.issue_4490_till_refund(p.id, 300, p_tip, 'Mistake', false, public.t50_id('owner'), NULL, gen_random_uuid());
          ELSE
            v := public.issue_4490_till_mint_carrier_refund(p.id, 300, p_tip, public.t50_id('owner'), NULL, 'Mistake', gen_random_uuid());
            IF p_first = 'refund' THEN
              v_note := COALESCE(v_note, '') || public.t50_said(v_sale) || ' ';
            END IF;
            v_refunds := v_refunds || (v->>'sourceRefundId')::uuid;
            IF p_when = 'now' THEN PERFORM public.t50_provider((v->>'sourceRefundId')::uuid, p_card); END IF;
          END IF;
        END LOOP;
      END IF;
    END LOOP;
    IF p_first = 'refund' THEN
      -- Before the close it is open, with nothing due and every payment refunded.
      SELECT COALESCE(v_note, '') || state || ' ' || total_due_minor || ' ' || paid_minor INTO v_note FROM public.venue_till_sales WHERE id = v_sale;
      v := public.issue_5022_till_close_empty(v_sale, public.t50_id('owner'), (SELECT version FROM public.venue_till_sales WHERE id = v_sale));
      v_note := v_note || ' > ' || (v->>'state') || ' ' || (v->>'closed') || ' '
        || (public.issue_5022_till_close_empty(v_sale, public.t50_id('owner'), 1)->>'replayed');
    END IF;
    IF p_when = 'after' THEN
      FOREACH v_refund IN ARRAY v_refunds LOOP PERFORM public.t50_provider(v_refund, p_card); END LOOP;
    END IF;
    v_all := jsonb_build_object(
      'provider', (SELECT jsonb_agg(to_jsonb(r)) FROM public.source_refunds r WHERE r.id = ANY (v_refunds)),
      'support', (SELECT jsonb_agg(public.admin_get_source_refund_operation(i)) FROM unnest(v_refunds) i),
      'sale', (SELECT to_jsonb(s) FROM public.venue_till_sales s WHERE id = v_sale),
      'sitting', (SELECT to_jsonb(s) FROM public.venue_order_sessions s WHERE id = v_tab),
      'orders', (SELECT jsonb_agg(to_jsonb(o)) FROM public.venue_orders o WHERE session_id = v_tab),
      'lines', (SELECT jsonb_agg(to_jsonb(l)) FROM public.venue_till_lines l WHERE sale_id = v_sale),
      'payments', (SELECT jsonb_agg(to_jsonb(q)) FROM public.venue_till_payments q WHERE sale_id = v_sale),
      'refunds', (SELECT jsonb_agg(to_jsonb(r)) FROM public.venue_till_refunds r JOIN public.venue_till_payments q ON q.id = r.payment_id WHERE q.sale_id = v_sale),
      'checks', public.issue_4490_till_checks(public.t50_id('venue'), public.t50_id('owner')),
      'summary', public.issue_4490_day_summary(public.t50_id('venue'), d, public.t50_id('owner'), NULL));
    UPDATE public.venue_till_sales SET state = 'voided', voided_at = now(), voided_by_user_id = public.t50_id('owner')
    WHERE venue_id = public.t50_id('venue') AND state = 'open' AND id <> v_sale;
    v_all := v_all || jsonb_build_object(
      'close', public.issue_4490_day_close(public.t50_id('venue'), d, 0, public.t50_id('owner'), NULL, gen_random_uuid()),
      'closed_day', (SELECT to_jsonb(c) FROM public.venue_day_closes c WHERE venue_id = public.t50_id('venue') AND business_date = d),
      'export', public.issue_4490_day_export(public.t50_id('venue'), d, public.t50_id('owner'), NULL));
    RAISE EXCEPTION 't50_undo';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 't50_undo' THEN RAISE; END IF;
  END;
  RETURN jsonb_build_object('all', public.t50_norm(v_all), 'note', v_note);
END $f$;
-- What the close says now.
CREATE FUNCTION public.t50_said(p_sale uuid) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.issue_5022_till_close_empty(p_sale, public.t50_id('owner'), (SELECT version FROM public.venue_till_sales WHERE id = p_sale));
  RETURN 'closed';
EXCEPTION WHEN SQLSTATE 'PT409' THEN RETURN SQLERRM; END $f$;
DO $same$
DECLARE v_pays text[]; v_tip integer; v_card text; v_when text; a jsonb; b jsonb; v_key text; v_name text;
BEGIN
  FOR v_pays, v_tip, v_card, v_when IN SELECT * FROM (VALUES (ARRAY['cash'], 0, 'processed', 'now'), (ARRAY['cash', 'cash'], 50, 'processed', 'now'),
    (ARRAY['card'], 0, 'processed', 'now'), (ARRAY['card', 'card'], 50, 'processed', 'now'), (ARRAY['cash', 'card'], 0, 'processed', 'now'),
    (ARRAY['card'], 0, 'processed', 'after'), (ARRAY['card'], 0, 'failed_terminal', 'after'), (ARRAY['card'], 0, 'failed_terminal', 'now')) x(p, t, c, w) LOOP
    v_name := array_to_string(v_pays, '+') || ' tip ' || v_tip || ' ' || v_card || ' ' || v_when;
    a := public.t50_ending('void', v_pays, v_tip, v_card, v_when);
    b := public.t50_ending('refund', v_pays, v_tip, v_card, v_when);
    PERFORM public.t50_ok(a->'all'->'sale'->>'state' = 'refunded' AND a->'all'->'sale'->>'paid_at' IS NOT NULL AND a->'all'->'sale'->>'business_date' IS NOT NULL
      AND a->'all'->'checks'->'paid' @> '[{"checkLabel":"Same end","state":"refunded"}]' AND jsonb_array_length(a->'all'->'export'->'rows') >= cardinality(v_pays),
      format('E37c %s: voided first, it ends refunded, in the paid list and the export', v_name));
    PERFORM public.t50_ok(b->>'note' LIKE '%open 0 0 > refunded true true', format('E37d %s: refunded first, it is open with nothing due and Close check ends it, once: %s', v_name, b->>'note'));
    FOR v_key IN SELECT jsonb_object_keys(a->'all') LOOP
      PERFORM public.t50_eq(b->'all'->v_key, a->'all'->v_key, format('E37e %s: %s is the same in either order', v_name, v_key));
    END LOOP;
    IF 'card' = ANY (v_pays) THEN
      PERFORM public.t50_ok(b->'all'->'provider'->0->>'buyer_state' = v_card AND jsonb_typeof(b->'all'->'support'->0) = 'object',
        format('E37f %s: the check closed whatever the provider had done; the refund ends %s and support can open it', v_name, v_card));
    END IF;
  END LOOP;
END $same$;

-- 7c. Only a tip was kept: the check ends with the last void, as it does the
-- other way round (a card payment is refunded once, so no one could finish it).
SELECT public.t50_open('tip');
SELECT public.t50_round('tip_r', 'tip');
SELECT public.issue_4490_till_take_payment(public.t50_id('tip'), 'cash', 400, 50, 450, public.t50_id('owner'), NULL, gen_random_uuid(), (public.t50_sale('tip')).version);
SELECT public.issue_4490_till_refund(p.id, 400, 0, 'Mistake', false, public.t50_id('owner'), NULL, gen_random_uuid()) FROM public.venue_till_payments p WHERE p.sale_id = public.t50_id('tip');
SELECT public.t50_void('tip', 'tip_r');
SELECT public.t50_ok((s).state = 'partially_refunded' AND (s).paid_at IS NOT NULL AND (s).total_due_minor = 0 AND (s).overpaid_minor = 0, 'E37h the check is over, with the tip kept')
FROM (SELECT public.t50_sale('tip') s) x;
SELECT public.t50_open('tipcard');
SELECT public.t50_round('tipcard_r', 'tipcard');
DO $tip$
DECLARE v jsonb; v_share uuid;
BEGIN
  PERFORM public.issue_4490_till_set_split(public.t50_id('tipcard'), 'even', '{"count": 3}', public.t50_id('owner'), (public.t50_sale('tipcard')).version);
  SELECT id INTO v_share FROM public.venue_till_shares WHERE sale_id = public.t50_id('tipcard') AND share_no = 1;
  v := public.issue_4490_till_card_prepare_share(public.t50_id('tipcard'), v_share, public.t50_id('owner'), (public.t50_sale('tipcard')).version);
  v := public.issue_4490_till_card_start_share(public.t50_id('tipcard'), v_share, 'scan', 50, public.t50_id('owner'), NULL, gen_random_uuid(), (v->>'version')::integer,
    '{"provider":"stripe","stripeAccountId":"acct_t5022","currency":"USD","subtotalCents":300,"serviceChargeCents":0,"tipCents":50,"effectiveTakeRateBps":150,"serviceFeeBps":0,"minglaFeeCents":5,"platformServiceFeeCents":0,"passMinglaFee":false,"passServiceFee":false,"passTax":false,"buyerSubtotalCents":300,"taxAmountCents":0,"totalCents":350,"pricingBreakdown":{}}',
    'TFCCCCCC');
  PERFORM public.t50_pay((SELECT carrier_order_id FROM public.venue_till_payments WHERE id = (v->>'paymentId')::uuid));
  PERFORM public.issue_4490_till_mint_carrier_refund((v->>'paymentId')::uuid, 300, 0, public.t50_id('owner'), NULL, 'Mistake', gen_random_uuid());
  PERFORM public.t50_void('tipcard', 'tipcard_r');
  PERFORM public.t50_eq((public.t50_sale('tipcard')).state, 'partially_refunded', 'E37i the same for a card payment, whose tip cannot be refunded later');
END $tip$;

-- 8. The business day: a check with nothing on it is not takings and does not
-- hold the day open; the voids it held are still reported.
UPDATE public.venue_orders SET payment_status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now()
WHERE id IN (public.t50_id('held_r'), public.t50_id('part_r'), public.t50_id('both_r2'));
-- The checks left over from parts 4 to 6 are put out of the way.
UPDATE public.venue_till_sales SET state = 'voided', voided_at = now(), voided_by_user_id = public.t50_id('owner')
WHERE venue_id = public.t50_id('venue') AND state = 'open';
DO $day$
DECLARE
  d date := public.issue_4490_till_business_date(public.t50_id('venue'), now());
  v jsonb; v_id uuid;
BEGIN
  v_id := public.t50_open('late_day', 'spot3');
  PERFORM public.t50_round('late_day_r', 'late_day');
  PERFORM public.t50_raises(format('SELECT public.issue_4490_day_close(%L, %L, 0, %L, NULL, gen_random_uuid())', public.t50_id('venue'), d, public.t50_id('owner')),
    'day_checks_open', 'E38 a check with an item on it holds the day open');
  PERFORM public.t50_void('late_day', 'late_day_r');
  v := public.issue_4490_day_summary(public.t50_id('venue'), d, public.t50_id('owner'), NULL);
  PERFORM public.t50_close('late_day');
  PERFORM public.t50_ok(public.issue_4490_day_summary(public.t50_id('venue'), d, public.t50_id('owner'), NULL) - 'generatedAt' = v - 'generatedAt'
    AND v::text LIKE '%void%', 'E39 closing it changes nothing in the day''s summary');
  PERFORM public.t50_ok((public.issue_4490_day_totals(public.t50_id('venue'), d)->'voids'->>'count')::int = n AND n > 3
    AND (public.issue_4490_day_totals(public.t50_id('venue'), d)->'voids'->>'amountMinor')::int = n * 900, 'E40 every voided item is still counted')
  FROM (SELECT count(*)::int AS n FROM public.venue_order_items i JOIN public.venue_orders o ON o.id = i.venue_order_id
        WHERE o.venue_id = public.t50_id('venue') AND i.voided_at IS NOT NULL) x;
  PERFORM public.t50_raises(format('SELECT public.issue_4490_till_carry_over(%L, %L, %L, NULL)', v_id, d, public.t50_id('owner')), 'till_check_closed', 'E41 it is not moved to tomorrow');
  v := public.issue_4490_day_close(public.t50_id('venue'), d, 0, public.t50_id('owner'), NULL, gen_random_uuid());
  PERFORM public.t50_ok(NOT (v->>'replayed')::boolean AND EXISTS (SELECT 1 FROM public.venue_day_closes WHERE venue_id = public.t50_id('venue') AND business_date = d AND state = 'closed'), 'E42 and the day closes');
  PERFORM public.issue_4490_day_export(public.t50_id('venue'), d, public.t50_id('owner'), NULL);
  PERFORM public.issue_4490_day_reopen(public.t50_id('venue'), d, 'Recount', public.t50_id('owner'), NULL);
  PERFORM public.t50_eq((public.t50_sale('late_day')).state, 'voided', 'E43 the export and a reopened day leave the check closed');
END $day$;

-- 9. Only the server may ask.
SELECT public.t50_ok(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE') AND has_function_privilege('service_role', f, 'EXECUTE'),
  'E44 only the server may call it') FROM (SELECT 'public.issue_5022_till_close_empty(uuid,uuid,integer)'::regprocedure f) x;
ROLLBACK;
\echo 'issue #5022 till close empty: PASS'
