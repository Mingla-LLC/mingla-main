-- #5022: closing a Till check with nothing on it (issue_5022_till_close_empty),
-- and the refusal of a cancel from the order list (order_on_open_check).
-- MINGLA-INVARIANT: I-5022-EMPTY-CHECK-CLOSES | issue #5022 | A check is closed with no payment only when nothing in its sitting is due, paid or live; the close frees the table and takes no money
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
  'order_on_open_check', 'E1 an order on an open check is not cancelled from the order list, and says why');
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
SELECT public.t50_refused('guest', 'till_check_not_empty', 'E26 a guest order being paid');
UPDATE public.venue_orders SET payment_status = 'failed' WHERE id = public.t50_id('guest_r');
SELECT public.t50_refused('guest', 'till_check_not_empty', 'E27 a guest order whose payment failed and can be tried again');
UPDATE public.venue_orders SET payment_status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('guest_r');
SELECT public.t50_ok((public.t50_close('guest')->>'closed')::boolean, 'E28 once it is cancelled the check closes');
SELECT public.t50_open('bill');
SELECT public.t50_round('bill_r', 'bill', '{"source":"guest_page","taken_by_user_id":null,"money_path":"mingla","provider":"stripe","buyer_email":"ada@example.com","buyer_phone_e164":"+15550001111","fulfillment_status":"payment_only","metadata":{"tab_settlement":"true"}}');
SELECT public.t50_refused('bill', 'till_check_not_empty', 'E29 a bill out on a phone');

-- 6. Money: paid, being paid, or a deposit on the check.
SELECT public.t50_open('part');
SELECT public.t50_round('part_r', 'part');
SELECT public.issue_4490_till_take_payment(public.t50_id('part'), 'cash', 400, 0, 400, public.t50_id('owner'), NULL, gen_random_uuid(), (public.t50_sale('part')).version);
SELECT public.t50_refused('part', 'till_check_not_empty', 'E30 a part payment');
SELECT public.t50_open('refunded');
SELECT public.t50_round('refunded_r', 'refunded');
SELECT public.issue_4490_till_take_payment(public.t50_id('refunded'), 'cash', 400, 0, 400, public.t50_id('owner'), NULL, gen_random_uuid(), (public.t50_sale('refunded')).version);
UPDATE public.venue_till_payments SET state = 'refunded' WHERE sale_id = public.t50_id('refunded');
UPDATE public.venue_till_sales SET paid_minor = 0 WHERE id = public.t50_id('refunded');
UPDATE public.venue_orders SET payment_status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('refunded_r');
SELECT public.t50_refused('refunded', 'till_check_not_empty', 'E31 a payment given back is still a payment');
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

-- 8. The business day: a check with nothing on it is not takings and does not
-- hold the day open; the voids it held are still reported.
UPDATE public.venue_orders SET payment_status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now()
WHERE id IN (public.t50_id('held_r'), public.t50_id('bill_r'), public.t50_id('part_r'));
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
  PERFORM public.t50_ok((public.issue_4490_day_totals(public.t50_id('venue'), d)->'voids'->>'count')::int = 3
    AND (public.issue_4490_day_totals(public.t50_id('venue'), d)->'voids'->>'amountMinor')::int = 2700, 'E40 the three voided items are still counted');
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
