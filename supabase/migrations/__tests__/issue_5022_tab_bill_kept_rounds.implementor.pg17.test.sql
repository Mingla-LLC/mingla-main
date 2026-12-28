-- #5022: a tab's bill covers the rounds the guest is keeping, however it is paid.
-- MINGLA-INVARIANT: I-5022-TAB-BILL-IS-THE-KEPT-ROUNDS | issue #5022 | A round cancelled before it was paid is on no tab bill, and the staff amount, the close and the phone bill agree.
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql

-- A tab of rounds, taken the way the pad takes them.
CREATE FUNCTION public.t50_tab(p_tab text, p_rounds jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE r jsonb; v_s uuid;
BEGIN
  FOR r IN SELECT * FROM jsonb_array_elements(p_rounds) LOOP
    PERFORM public.t50_order(p_tab || (r->>'k'), r->'lines',
      '{"path":"venue_collected","source":"staff","use_channel":"staff"}'::jsonb || COALESCE(r->'opts', '{}'));
    v_s := COALESCE(v_s, (SELECT session_id FROM public.venue_orders WHERE id = public.t50_id(p_tab || (r->>'k'))));
    UPDATE public.venue_orders SET session_id = v_s WHERE id = public.t50_id(p_tab || (r->>'k'));
  END LOOP;
  UPDATE public.venue_order_sessions SET tab_state = 'open', opened_by_user_id = public.t50_id('owner') WHERE id = v_s;
  INSERT INTO public.t50_ids_alias VALUES (p_tab, v_s);
END $f$;
CREATE TABLE public.t50_ids_alias (k text PRIMARY KEY, v uuid);
CREATE FUNCTION public.t50_s(p_tab text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $f$ SELECT v FROM public.t50_ids_alias WHERE k = p_tab $f$;
CREATE FUNCTION public.t50_cancel(p_key text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_as(public.t50_id('owner'));
  PERFORM public.biz_venue_order_transition(public.t50_id(p_key), 'cancelled', NULL);
  PERFORM public.t50_service();
END $f$;
CREATE FUNCTION public.t50_close(p_tab text, p_method text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  PERFORM public.t50_as(public.t50_id('owner'));
  v := public.biz_venue_tab_close(public.t50_s(p_tab), p_method);
  PERFORM public.t50_service();
  RETURN v;
END $f$;
-- What the staff screen shows: rounds, items, service, tip, total.
CREATE FUNCTION public.t50_screen(p_tab text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM public.t50_as(public.t50_id('owner'));
  SELECT concat_ws(' ', t->>'roundCount', t->>'outstandingSubtotalCents', t->>'outstandingServiceChargeCents',
      t->>'outstandingTipCents', t->>'outstandingTotalCents') INTO v
  FROM jsonb_array_elements(public.biz_venue_tab_summaries(public.t50_id('brand'))->'tabs') t
  WHERE t->>'sessionId' = public.t50_s(p_tab)::text;
  PERFORM public.t50_service();
  RETURN v;
END $f$;
CREATE FUNCTION public.t50_owed(p jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', jsonb_array_length(p->'orderIds'), p->>'outstandingSubtotalCents', p->>'outstandingServiceChargeCents',
    p->>'outstandingTipCents') $f$;
-- The bill order the staff function writes for a close, then the send.
CREATE FUNCTION public.t50_bill(p_tab text, p_owed jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_id uuid; v_sub integer := (p_owed->>'outstandingSubtotalCents')::integer;
  v_sc integer := (p_owed->>'outstandingServiceChargeCents')::integer; v_tip integer := (p_owed->>'outstandingTipCents')::integer;
BEGIN
  INSERT INTO public.venue_orders (session_id, brand_id, venue_id, source, taken_by_user_id, buyer_name, pickup_code, money_path,
    currency, effective_take_rate_bps, service_fee_bps, mingla_fee_cents, platform_service_fee_cents, pass_mingla_fee, pass_service_fee,
    pass_tax, tax_amount_cents, subtotal_cents, service_charge_bps, service_charge_cents, tip_cents, buyer_subtotal_cents, total_cents, payment_status, idempotency_key, metadata)
  VALUES (public.t50_s(p_tab), public.t50_id('brand'), public.t50_id('venue'), 'staff', public.t50_id('owner'), 'Ada', lpad((100 + nextval('public.t50_code') % 900)::text, 3, '0'),
    'venue_collected', 'USD', 0, 0, 0, 0, false, false, false, 0, v_sub, 0, v_sc, v_tip, v_sub + v_sc, v_sub + v_sc + v_tip, 'pending',
    'venue_tab_settlement:' || public.t50_s(p_tab), jsonb_build_object('tab_settlement', true))
  RETURNING id INTO v_id;
  RETURN v_id;
END $f$;
CREATE FUNCTION public.t50_send(p_tab text, p_bill uuid, p_owed jsonb, p_change jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_3645_tab_send_bill(public.t50_s(p_tab), p_bill, jsonb_build_object('money_path', 'mingla', 'provider', 'stripe',
    'stripe_account_id', 'acct_t5022', 'currency', 'USD', 'subtotal_cents', (p_owed->>'outstandingSubtotalCents')::int,
    'service_charge_cents', (p_owed->>'outstandingServiceChargeCents')::int, 'tip_cents', (p_owed->>'outstandingTipCents')::int,
    'buyer_subtotal_cents', (p_owed->>'outstandingSubtotalCents')::int + (p_owed->>'outstandingServiceChargeCents')::int,
    'total_cents', (p_owed->>'outstandingSubtotalCents')::int + (p_owed->>'outstandingServiceChargeCents')::int + (p_owed->>'outstandingTipCents')::int,
    'buyer_name', 'Ada', 'buyer_email', 'ada@example.com', 'buyer_phone_e164', '+15550001111') || p_change) $f$;
CREATE FUNCTION public.t50_states(p_keys text[]) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(o.payment_status, ' ' ORDER BY n) FROM unnest(p_keys) WITH ORDINALITY k(k, n) JOIN public.venue_orders o ON o.id = public.t50_id(k.k) $f$;
CREATE FUNCTION public.t50_session(p_tab text) RETURNS text LANGUAGE sql AS $f$
  SELECT tab_state || ' ' || COALESCE(settlement_method, '-') FROM public.venue_order_sessions WHERE id = public.t50_s(p_tab) $f$;

-- Three rounds with a 10% service charge: 2600 less 520, 1400 with a 200 tip, and 900 less 90 with a 300 tip (cancelled).
\set rounds '''[{"k":"1","lines":[{"item":"meal","qty":1,"save":520,"discount":"d_auto"}],"opts":{"sc_bps":1000}},{"k":"2","lines":[{"item":"cocktail","qty":1}],"opts":{"sc_bps":1000,"tip":200}},{"k":"3","lines":[{"item":"bread","qty":1,"save":90,"discount":"d_code"}],"opts":{"sc_bps":1000,"tip":300}}]'''

-- A. Paid at the venue.
SELECT public.t50_tab('a', :rounds);
SELECT public.t50_eq(public.t50_screen('a'), '3 4290 429 500 5219', 'A1 three rounds, three on the screen');
SELECT public.t50_cancel('a3');
SELECT public.t50_eq(public.t50_screen('a'), '2 3480 348 200 4028', 'A2 one cancelled: the screen shows the other two, with their discount, service charge and tip');
SELECT public.t50_eq(public.t50_close('a', 'venue_collected')->>'tabState', 'closed', 'A3 the tab closes');
SELECT public.t50_eq(public.t50_states(ARRAY['a1', 'a2', 'a3']), 'paid paid cancelled', 'A4 two paid, the cancelled one never');
SELECT public.t50_ok((SELECT confirmed_at IS NULL FROM public.venue_orders WHERE id = public.t50_id('a3')), 'A5 and it carries no payment time');
SELECT public.t50_eq((SELECT string_agg(d.status, ' ' ORDER BY o.idempotency_key) FROM public.discount_uses d JOIN public.venue_orders o ON o.id = d.checkout_ref_id
  WHERE o.id IN (public.t50_id('a1'), public.t50_id('a3'))), 'consumed released', 'A6 the cancelled round gives its discount use back; the kept one keeps its own');

-- B. Paid on the guest's phone.
SELECT public.t50_tab('b', :rounds);
SELECT public.t50_cancel('b3');
CREATE TEMP TABLE t50_b AS SELECT public.t50_close('b', 'bill_to_phone') AS owed;
SELECT public.t50_eq(public.t50_owed(owed), '2 3480 348 200', 'B1 the close asks for the same two rounds') FROM t50_b;
INSERT INTO t50_ids SELECT 'bill_b', public.t50_bill('b', owed) FROM t50_b;
SELECT public.t50_eq(public.t50_send('b', public.t50_id('bill_b'), owed || '{"outstandingSubtotalCents":4290,"outstandingTipCents":500}')->>'reason', 'totals_changed', 'B2 a bill with the cancelled round is not sent') FROM t50_b;
SELECT public.t50_eq(public.t50_send('b', public.t50_id('bill_b'), owed || '{"outstandingServiceChargeCents":429}')->>'reason', 'totals_changed', 'B3 nor one with its service charge') FROM t50_b;
SELECT public.t50_eq(public.t50_send('b', public.t50_id('bill_b'), owed), '{"ok":true}', 'B4 the bill for the two rounds goes out') FROM t50_b;
SELECT public.t50_eq((SELECT total_cents FROM public.venue_orders WHERE id = public.t50_id('bill_b')), 4028, 'B5 for the amount the screen shows');
SELECT public.t50_eq(public.t50_owed(public.t50_close('b', 'bill_to_phone')), '2 3480 348 200', 'B6 closing again asks for the same');
SELECT public.t50_eq(public.t50_send('b', public.t50_id('bill_b'), owed), '{"ok":true,"resume":true}', 'B7 and hands the same bill back') FROM t50_b;
SELECT public.t50_eq(public.t50_pay(public.t50_id('bill_b'))->>'tabClosed', 'true', 'B8 the guest pays, the tab closes');
SELECT public.t50_eq(public.t50_states(ARRAY['b1', 'b2', 'b3']), 'paid paid cancelled', 'B9 two paid, the cancelled one never');
SELECT public.t50_ok(NOT (SELECT metadata ? 'settled_by_venue_order_id' FROM public.venue_orders WHERE id = public.t50_id('b3')), 'B10 the cancelled round is not tied to the payment');

-- C. Cancelled after the bill was made.
SELECT public.t50_tab('c', :rounds);
CREATE TEMP TABLE t50_c AS SELECT public.t50_close('c', 'bill_to_phone') AS owed;
INSERT INTO t50_ids SELECT 'bill_c', public.t50_bill('c', owed) FROM t50_c;
SELECT public.t50_eq(public.t50_send('c', public.t50_id('bill_c'), owed), '{"ok":true}', 'C1 a bill for three rounds is out') FROM t50_c;
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.t50_raises(format('SELECT public.biz_venue_order_transition(%L, ''cancelled'', NULL)', public.t50_id('c3')), 'round_on_sent_bill', 'C2 a round on it is not cancelled while the guest can pay it');
SELECT public.t50_service();
SELECT public.t50_eq((SELECT fulfillment_status FROM public.venue_orders WHERE id = public.t50_id('c3')), 'placed', 'C3 nothing changed');
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.t50_eq(public.biz_venue_order_transition(public.t50_id('c3'), 'acknowledged', NULL)->>'fulfillmentStatus', 'acknowledged', 'C4 it still moves on in the kitchen');
SELECT public.t50_service();
-- The bill fails: the round may go. The guest then pays the old bill anyway.
UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now() WHERE id = public.t50_id('bill_c');
SELECT public.t50_cancel('c3');
SELECT public.t50_eq(public.t50_screen('c'), '2 3480 348 200 4028', 'C5 after a failed bill the round is off the tab');
CREATE TEMP TABLE t50_late AS SELECT public.t50_pay(public.t50_id('bill_c')) AS r;
SELECT public.t50_ok(r->>'tabClosed' = 'false' AND (r->'lateRefund'->>'amountCents')::int = 5219, 'C6 the old bill paid late is given back in full') FROM t50_late;
SELECT public.t50_eq((SELECT buyer_notice_code FROM public.source_refunds WHERE source_id = public.t50_id('bill_c')), 'bill_changed', 'C6b and the guest is told a round was cancelled');
SELECT public.t50_eq((SELECT metadata->'provider_money_review'->>'reason' FROM public.venue_orders WHERE id = public.t50_id('bill_c')), 'paid_for_cancelled_rounds', 'C7 and says why');
SELECT public.t50_eq(public.t50_states(ARRAY['c1', 'c2', 'c3']), 'pending pending pending', 'C8 no round was paid by it');
SELECT public.t50_eq(public.t50_screen('c'), '2 3480 348 200 4028', 'C8b and the screen asks for the kept rounds');
SELECT public.t50_eq(public.t50_close('c', 'venue_collected')->>'tabState', 'closed', 'C9 the two kept rounds are paid at the venue');
SELECT public.t50_eq((SELECT sum(total_cents)::int FROM public.venue_orders WHERE session_id = public.t50_s('c') AND payment_status = 'paid' AND coalesce(metadata->>'tab_settlement', '') <> 'true'), 4028, 'C9b for that same sum, not the 5219 on the old bill');
SELECT public.t50_eq(public.t50_states(ARRAY['c1', 'c2', 'c3']), 'paid paid cancelled', 'C10 the cancelled one never');
-- Cancelled between the close and the send.
SELECT public.t50_tab('d', :rounds);
CREATE TEMP TABLE t50_d AS SELECT public.t50_close('d', 'bill_to_phone') AS owed;
INSERT INTO t50_ids SELECT 'bill_d', public.t50_bill('d', owed) FROM t50_d;
SELECT public.t50_cancel('d3');
SELECT public.t50_eq(public.t50_send('d', public.t50_id('bill_d'), owed)->>'reason', 'totals_changed', 'C11 cancelled before the bill left: the old amount is not sent') FROM t50_d;
-- A failed bill with every round kept, paid late, still closes the tab.
SELECT public.t50_tab('e', :rounds);
CREATE TEMP TABLE t50_e AS SELECT public.t50_close('e', 'bill_to_phone') AS owed;
INSERT INTO t50_ids SELECT 'bill_e', public.t50_bill('e', owed) FROM t50_e;
SELECT public.t50_send('e', public.t50_id('bill_e'), owed) FROM t50_e;
UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now() WHERE id = public.t50_id('bill_e');
SELECT public.t50_eq(public.t50_pay(public.t50_id('bill_e'))->>'tabClosed', 'true', 'C12 a late payment for the rounds still on the tab closes it');

-- D. Nothing left to pay.
SELECT public.t50_tab('f', :rounds);
SELECT public.t50_cancel(k) FROM unnest(ARRAY['f1', 'f2', 'f3']) k;
SELECT public.t50_eq(public.t50_screen('f'), '0 0 0 0 0', 'D1 every round cancelled: nothing on the screen');
SELECT public.t50_eq(public.t50_close('f', 'bill_to_phone')->>'tabState', 'closed', 'D2 a phone close closes it there');
SELECT public.t50_eq(public.t50_session('f'), 'closed venue_collected', 'D3 as settled at the venue');
SELECT public.t50_ok((SELECT count(*) = 3 AND bool_and(payment_status = 'cancelled' AND confirmed_at IS NULL) FROM public.venue_orders WHERE session_id = public.t50_s('f')), 'D4 no bill was made and no round was paid');
SELECT public.t50_tab('g', :rounds);
SELECT public.t50_cancel(k) FROM unnest(ARRAY['g1', 'g2', 'g3']) k;
SELECT public.t50_close('g', 'venue_collected');
SELECT public.t50_ok(public.t50_session('g') = 'closed venue_collected' AND public.t50_states(ARRAY['g1', 'g2', 'g3']) = 'cancelled cancelled cancelled', 'D5 the same at the venue');
-- A free round that was kept.
SELECT public.t50_tab('h', '[{"k":"1","lines":[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"}]},{"k":"2","lines":[{"item":"meal","qty":1}]}]');
SELECT public.t50_cancel('h2');
SELECT public.t50_eq(public.t50_close('h', 'bill_to_phone')->>'tabState', 'closed', 'D6 only a free round kept: closed at zero');
SELECT public.t50_eq(public.t50_states(ARRAY['h1', 'h2']), 'paid cancelled', 'D7 the free round is settled');

-- E. Cancelled after it was paid: as before, the payment stands.
SELECT public.t50_tab('i', :rounds);
SELECT public.t50_close('i', 'venue_collected');
SELECT public.t50_cancel('i3');
SELECT public.t50_eq(public.t50_states(ARRAY['i3']), 'paid', 'E1 a paid round that is cancelled stays paid');

-- G. What the phone would be charged, beside the tab's own figures. The same
-- amounts are priced by the edge engine in
-- issue_5022_tab_bill_kept_rounds.implementor.test.ts.
CREATE FUNCTION public.t50_phone(p_tab text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM public.t50_as(public.t50_id('owner'));
  SELECT public.t50_lines(t->'phoneBill') INTO v
  FROM jsonb_array_elements(public.biz_venue_tab_summaries(public.t50_id('brand'))->'tabs') t
  WHERE t->>'sessionId' = public.t50_s(p_tab)::text;
  PERFORM public.t50_service();
  RETURN v;
END $f$;
CREATE FUNCTION public.t50_lines(p jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', p->>'subtotalCents', p->>'serviceChargeCents', p->>'feesAndTaxCents', p->>'tipCents', p->>'totalCents', p->>'currency') $f$;
SELECT public.t50_tab('q', '[{"k":"1","lines":[{"item":"meal","qty":1,"save":520,"discount":"d_auto"}],"opts":{"sc_bps":1000}},{"k":"2","lines":[{"item":"cocktail","qty":1}],"opts":{"sc_bps":1000,"tip":200}},{"k":"3","lines":[{"item":"fish","qty":1}]}]');
SELECT public.t50_cancel('q3');
UPDATE public.brands SET take_rate_bps_override = 150, default_pass_mingla_fee = false, default_pass_service_fee = false, default_pass_tax = false
WHERE id IN (public.t50_id('brand'), public.t50_id('brand2'));
SELECT public.t50_eq(public.t50_phone('q'), '3480 348 0 200 4028 USD', 'G1 nothing passed on: the phone is charged what the tab shows');
UPDATE public.brands SET default_pass_mingla_fee = true, default_pass_service_fee = true, default_pass_tax = true WHERE id = public.t50_id('brand');
SELECT public.t50_eq(public.t50_phone('q'), '3480 348 172 200 4200 USD', 'G2 fees passed on: they are on their own line and in the total');
SELECT public.t50_eq(public.t50_screen('q'), '2 3480 348 200 4028', 'G3 the tab''s own figures are as they were');
-- The bill goes out at 4200; then the brand stops passing fees on.
CREATE TEMP TABLE t50_q AS SELECT public.t50_close('q', 'bill_to_phone') AS owed;
INSERT INTO t50_ids SELECT 'bill_q', public.t50_bill('q', owed) FROM t50_q;
SELECT public.t50_eq(public.t50_phone('q'), '3480 348 172 200 4200 USD', 'G4 a bill not sent yet is priced, not read');
SELECT public.t50_ok((public.t50_send('q', public.t50_id('bill_q'), owed, '{"buyer_subtotal_cents":4000,"total_cents":4200,"pass_mingla_fee":true,"pass_service_fee":true,"effective_take_rate_bps":150,"service_fee_bps":300,"mingla_fee_cents":57,"platform_service_fee_cents":115}')->>'ok')::boolean, 'G5 the bill is sent') FROM t50_q;
UPDATE public.brands SET default_pass_mingla_fee = false, default_pass_service_fee = false WHERE id = public.t50_id('brand');
SELECT public.t50_eq(public.t50_phone('q'), '3480 348 172 200 4200 USD', 'G6 a bill already out shows what it charges, whatever changed since');
-- Its card is declined. The guest tries again on the same bill: 4200, not the
-- 4028 the brand's settings make it now, even with a round cancelled since.
UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now(), stripe_payment_intent_id = 'pi_t5022_' || id WHERE id = public.t50_id('bill_q');
SELECT public.t50_eq(public.t50_phone('q'), '3480 348 172 200 4200 USD', 'G6b a declined bill still shows what trying again charges');
SELECT public.t50_eq(public.t50_send('q', public.t50_id('bill_q'), owed)->>'reason', 'order_failed', 'G6c the pad cannot send it again at another price') FROM t50_q;
SAVEPOINT retry;
SELECT public.t50_eq(public.pg_venue_order_finalize_payment(public.t50_id('bill_q'), 'stripe', 4028, 'USD', 'pi_t5022_' || public.t50_id('bill_q'))->>'status', 'amount_or_currency_mismatch', 'G6d today''s price is not what it takes');
SELECT public.t50_eq(public.t50_phone('q'), '3480 348 0 200 4028 USD', 'G6e a bill under review is no longer offered: priced again');
ROLLBACK TO retry;
UPDATE public.venue_orders SET metadata = metadata || '{"provider_cancelled_at":"2026-12-24T00:00:00Z"}' WHERE id = public.t50_id('bill_q');
SELECT public.t50_eq(public.t50_phone('q'), '3480 348 0 200 4028 USD', 'G6f nor one cancelled at the provider');
ROLLBACK TO retry;
SELECT public.t50_cancel('q2');
SELECT public.t50_eq(public.t50_phone('q'), '3480 348 172 200 4200 USD', 'G6g a round cancelled since does not change it');
ROLLBACK TO retry;
SELECT public.t50_ok(r->>'status' = 'finalized' AND (r->>'tabClosed')::boolean, 'G6h the guest tries again, is charged the amount shown, and the tab closes')
FROM (SELECT public.pg_venue_order_finalize_payment(public.t50_id('bill_q'), 'stripe', split_part(public.t50_phone('q'), ' ', 5)::int, 'USD', 'pi_t5022_' || public.t50_id('bill_q')) AS r) x;
-- What staff are shown to take is what is recorded when they take it: the kept
-- rounds, with their discount, not what the phone charged (4200).
CREATE FUNCTION public.t50_recorded(p_tab text) RETURNS integer LANGUAGE sql AS $f$
  SELECT sum(total_cents)::int FROM public.venue_orders WHERE session_id = public.t50_s(p_tab) AND payment_status = 'paid'
    AND confirmed_at IS NOT NULL AND coalesce(metadata->>'tab_settlement', '') <> 'true' $f$;
SELECT public.t50_tab('s', '[{"k":"1","lines":[{"item":"meal","qty":1,"save":520,"discount":"d_auto"}],"opts":{"sc_bps":1000}},{"k":"2","lines":[{"item":"cocktail","qty":1}],"opts":{"sc_bps":1000,"tip":200}}]');
UPDATE public.brands SET default_pass_mingla_fee = true, default_pass_service_fee = true WHERE id = public.t50_id('brand');
CREATE TEMP TABLE t50_s2 AS SELECT public.t50_close('s', 'bill_to_phone') AS owed;
INSERT INTO t50_ids SELECT 'bill_s', public.t50_bill('s', owed) FROM t50_s2;
SELECT public.t50_eq(public.t50_send('s', public.t50_id('bill_s'), owed)->>'ok', 'true', 'S1 a bill with a discount goes out') FROM t50_s2;
UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now() WHERE id = public.t50_id('bill_s');
SELECT public.t50_eq(split_part(public.t50_screen('s'), ' ', 5) || ' ' || split_part(public.t50_phone('s'), ' ', 5), '4028 4200', 'S2 it fails: 4028 to take, though a phone would be charged 4200');
SELECT public.t50_close('s', 'venue_collected');
SELECT public.t50_eq(public.t50_recorded('s'), 4028, 'S3 staff take the money: 4028 is recorded');
UPDATE public.brands SET default_pass_mingla_fee = false, default_pass_service_fee = false WHERE id = public.t50_id('brand');
SELECT public.t50_tab('r', '[{"k":"1","lines":[{"item":"meal","qty":1}]}]');
SELECT public.t50_cancel('r1');
SELECT public.t50_eq(public.t50_phone('r'), '0 0 0 0 0 USD', 'G7 nothing to pay: nothing to charge');
-- Naira: VAT goes on top of the fees; a half rounds up.
UPDATE public.brands SET default_pass_mingla_fee = true, default_pass_service_fee = true, default_pass_tax = true WHERE id = public.t50_id('brand2');
SELECT public.t50_eq(public.t50_lines(public.issue_5022_tab_phone_bill(public.t50_id('brand2'), public.t50_id('venue2'), 500000, 50000, 1000)), '500000 50000 67856 1000 618856 NGN', 'G8 fees and VAT');
UPDATE public.brands SET default_pass_mingla_fee = false, default_pass_service_fee = false WHERE id = public.t50_id('brand2');
SELECT public.t50_eq(public.t50_lines(public.issue_5022_tab_phone_bill(public.t50_id('brand2'), public.t50_id('venue2'), 20, 0, 0)), '20 0 2 0 22 NGN', 'G9 VAT alone, half up');
UPDATE public.brands SET default_pass_tax = false WHERE id = public.t50_id('brand2');
SELECT public.t50_eq(public.t50_lines(public.issue_5022_tab_phone_bill(public.t50_id('brand2'), public.t50_id('venue2'), 500000, 50000, 1000)), '500000 50000 0 1000 551000 NGN', 'G10 nothing passed on');

-- K. A round joins its tab in one step, and only while the tab takes rounds.
CREATE FUNCTION public.t50_join(p_tab text, p_key text, p_item text, p_qty integer, p_more jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO t50_ids VALUES (p_key, v_id);
  RETURN public.t50_add(v_id, public.t50_s(p_tab), public.t50_id(p_item), p_qty, p_more);
END $f$;
SELECT set_config('mingla.issue_4490_stock', public.t50_id('soda')::text, true);
UPDATE public.menu_items SET stock_count = 3 WHERE id = public.t50_id('soda');
SELECT set_config('mingla.issue_4490_stock', '', true);
SELECT public.t50_tab('k', '[{"k":"1","lines":[{"item":"meal","qty":1}]}]');
SELECT public.t50_eq(public.t50_join('k', 'k2', 'soda', 2)->>'ok', 'true', 'K1 a round joins an open tab');
SELECT public.t50_eq((SELECT concat_ws(' ', o.payment_status, o.fulfillment_status, o.total_cents, i.quantity, i.stock_taken, i.notes, m.modifier_name_at_order)
  FROM public.venue_orders o JOIN public.venue_order_items i ON i.venue_order_id = o.id JOIN public.venue_order_item_modifiers m ON m.venue_order_item_id = i.id
  WHERE o.id = public.t50_id('k2')), 'pending placed 600 2 2 no ice Large', 'K2 with its line, its choice and its stock');
SELECT public.t50_eq(public.t50_join('k', 'k3', 'soda', 2)->>'reason', 'item_sold_out', 'K3 2 more with 1 left: refused');
SELECT public.t50_ok(public.t50_screen('k') = '2 3200 0 0 3200' AND (SELECT stock_count = 1 FROM public.menu_items WHERE id = public.t50_id('soda')), 'K4 and it is on no bill');
CREATE TEMP TABLE t50_k AS SELECT public.t50_close('k', 'bill_to_phone') AS owed;
SELECT public.t50_ok(public.t50_join('k', 'k4', 'soda', 1) = '{"ok":false,"reason":"session_not_addable","tabState":"settling"}', 'K5 once the bill is going out nothing joins');
SELECT public.t50_ok(NOT EXISTS (SELECT 1 FROM public.venue_orders WHERE id = public.t50_id('k4'))
  AND (SELECT stock_count = 1 FROM public.menu_items WHERE id = public.t50_id('soda')), 'K6 nothing is written and no stock is taken');
INSERT INTO t50_ids SELECT 'bill_k', public.t50_bill('k', owed) FROM t50_k;
SELECT public.t50_send('k', public.t50_id('bill_k'), owed) FROM t50_k;
SELECT public.t50_eq(public.t50_pay(public.t50_id('bill_k'))->>'tabClosed', 'true', 'K7 the bill is paid');
SELECT public.t50_eq(public.t50_join('k', 'k5', 'soda', 1)->>'tabState', 'closed', 'K8 nor after it is paid');
SELECT public.t50_ok((SELECT sum(total_cents) = 3200 AND count(*) = 2 FROM public.venue_orders WHERE session_id = public.t50_s('k') AND metadata ? 'settled_by_venue_order_id'), 'K9 the payment covers exactly the rounds on it');
-- A guest's own order: the same refusal, the same step.
SELECT public.t50_tab('l', '[{"k":"1","lines":[{"item":"meal","qty":1}]}]');
\set guest '''{"source":"guest_page","taken_by_user_id":null,"money_path":"mingla","provider":"stripe","buyer_email":"ada@example.com","buyer_phone_e164":"+15550001111","metadata":{}}'''
SELECT public.t50_eq(public.t50_join('l', 'l2', 'soda', 1, :guest)->>'ok', 'true', 'K10 a guest order joins the sitting');
SELECT public.t50_ok((SELECT stock_count = 1 FROM public.menu_items WHERE id = public.t50_id('soda')), 'K11 and takes no stock until it is paid');
SELECT public.t50_eq(public.t50_join('l', 'l3', 'soda', 1, :guest::jsonb || '{"discount_cents":300,"subtotal_cents":0,"buyer_subtotal_cents":0,"total_cents":0}')->>'ok', 'true', 'K12 a free one');
SELECT public.t50_ok((SELECT payment_status = 'paid' AND confirmed_at IS NOT NULL FROM public.venue_orders WHERE id = public.t50_id('l3'))
  AND (SELECT stock_count = 0 FROM public.menu_items WHERE id = public.t50_id('soda')), 'K13 is paid and has its stock');
UPDATE public.venue_orders SET payment_status = 'cancelled', fulfillment_status = 'cancelled' WHERE id IN (public.t50_id('l2'), public.t50_id('l3'));
SELECT public.t50_close('l', 'bill_to_phone');
SELECT public.t50_eq(public.t50_join('l', 'l4', 'bread', 1, :guest)->>'tabState', 'settling', 'K14 refused while the bill is out');
-- Refused as a whole.
SELECT public.t50_tab('m', '[{"k":"1","lines":[{"item":"meal","qty":1}]}]');
SELECT public.t50_eq(public.t50_join('m', 'm2', 'bread', 1, jsonb_build_object('venue_id', public.t50_id('venue2')))->>'reason', 'session_not_addable', 'K15 a sitting of another venue takes nothing');
SELECT public.t50_raises(format('SELECT public.t50_add(%L, %L, %L, 0)', gen_random_uuid(), public.t50_s('m'), public.t50_id('bread')), 'quantity', 'K16 a line that cannot be written');
SELECT public.t50_raises(format('SELECT public.issue_5022_add_round(jsonb_build_object(''id'', %L, ''session_id'', %L), ''[]'')', gen_random_uuid(), public.t50_s('m')), 'invalid_round', 'K17 or no line at all');
SELECT public.t50_eq((SELECT count(*)::int FROM public.venue_orders WHERE session_id = public.t50_s('m')), 1, 'K18 leaves no order behind');

-- H. A guest's order cancelled before its payment arrived.
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'menu', true, NULL, NULL, NULL, 't5022-menu-on', true);
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'till', true, NULL, NULL, NULL, 't5022-till-on', true); -- stock counts need it
SELECT public.t50_service();
SELECT public.issue_4490_stock_set(public.t50_id('cocktail'), 10, NULL, public.t50_id('owner'), NULL);
INSERT INTO public.notification_categories (key, section, is_transactional, urgency, default_channels, reach_mode, active)
VALUES ('buyer_venue_order_receipt', 'Orders', true, 'high', ARRAY['sms'], 'reach_once', true) ON CONFLICT (key) DO NOTHING;
UPDATE public.issue_4063_switches SET enabled = true WHERE name = 'messages_v2';
SELECT public.t50_order(k, '[{"item":"cocktail","qty":2,"save":280,"discount":"d_code"}]', jsonb_build_object('user', public.t50_id('buyer'), 'tip', 100))
FROM unnest(ARRAY['late', 'staffed', 'failed', 'kept', 'wrong']) k;
SELECT public.t50_order('naira', '[{"item":"jollof","qty":1}]', jsonb_build_object('user', public.t50_id('buyer')));
-- Mingla's fees are part of what the guest paid.
UPDATE public.venue_orders SET platform_service_fee_cents = 76, service_fee_bps = 300 WHERE id = public.t50_id('late');
-- Two of them carry a referral record.
UPDATE public.venue_orders o SET referral_attribution_snapshot = jsonb_build_object('version', 1, 'orderKind', 'venue_order', 'source', 'none',
  'listingKind', 'venue', 'listingId', '50220000-0000-4000-9000-0000000000a1', 'rail', o.provider, 'currency', o.currency, 'eligibleMinor', '100',
  'shareMinor', '0', 'shareBps', NULL, 'rewardKind', NULL, 'rejectedReason', NULL, 'touchId', NULL, 'memberId', NULL, 'trackingId', NULL,
  'offerId', NULL, 'payeeUserId', NULL, 'payeeEmailNorm', NULL, 'voucherTemplate', NULL)
WHERE o.id IN (public.t50_id('naira'), public.t50_id('kept'));
CREATE FUNCTION public.t50_guest_cancel(p_key text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.pg_venue_order_guest_action(public.t50_id(p_key), NULL, 'cancel', NULL, public.t50_id('buyer')) $f$;
-- payment, kitchen, refunds, refunded in all, how the discount use stands, receipts.
CREATE FUNCTION public.t50_late(p_key text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', o.payment_status, o.fulfillment_status, count(r.id), COALESCE(sum(r.buyer_refund_requested_cents), 0),
    (SELECT u.status || u.returned_units FROM public.discount_uses u WHERE u.checkout_ref_id = o.id),
    (SELECT count(*) FROM public.notification_outbox n WHERE n.idempotency_key = 'buyer_venue_order_receipt:' || o.id || ':sms'))
  FROM public.venue_orders o LEFT JOIN public.source_refunds r ON r.source_id = o.id
  WHERE o.id = public.t50_id(p_key) GROUP BY o.id $f$;
SELECT public.t50_guest_cancel('late');
SELECT public.t50_eq(public.t50_late('late'), 'cancelled cancelled 0 0 released0 0', 'H1 cancelled before it was paid');
CREATE TEMP TABLE t50_h AS SELECT public.t50_pay(public.t50_id('late')) AS r;
SELECT public.t50_ok(r->>'status' = 'finalized' AND r->>'orderCancelled' = 'true' AND (r->'lateRefund'->>'amountCents')::int = 2620, 'H2 the payment is refunded in full') FROM t50_h;
SELECT public.t50_eq(public.t50_late('late'), 'paid cancelled 1 2620 released0 0', 'H3 the order stays cancelled, the discount use stays free, no receipt goes out');
SELECT public.t50_ok((SELECT stock_count = 10 FROM public.menu_items WHERE id = public.t50_id('cocktail'))
  AND NOT EXISTS (SELECT 1 FROM public.venue_order_items WHERE venue_order_id = public.t50_id('late') AND stock_taken IS NOT NULL), 'H4 no stock is taken');
SELECT public.t50_ok((SELECT refund_kind = 'late_payment_no_value' AND buyer_notice_code = 'order_cancelled' AND fee_reversal_required_cents = 38 + 76
  AND provider = 'stripe' AND requested_by_type = 'system' FROM public.source_refunds WHERE source_id = public.t50_id('late')), 'H5 Mingla''s fees go back too, and the guest is told why');
SELECT public.t50_eq(public.t50_pay(public.t50_id('late'))->>'status', 'replayed', 'H6 reported again (' || n || ')') FROM generate_series(1, 3) n;
SELECT public.t50_settle((SELECT id FROM public.source_refunds WHERE source_id = public.t50_id('late')));
SELECT public.t50_eq(public.t50_pay(public.t50_id('late'))->>'status', 'replayed', 'H7 and again after the refund');
SELECT public.t50_eq(public.t50_late('late'), 'refunded cancelled 1 2620 released0 0', 'H8 refunded once');
-- Naira through Paystack.
SELECT public.t50_guest_cancel('naira');
SELECT public.t50_eq(public.t50_pay(public.t50_id('naira'))->'lateRefund'->>'amountCents', '500000', 'H9 the same on Paystack');
SELECT public.t50_eq(public.t50_pay(public.t50_id('naira'))->>'status', 'replayed', 'H10 once');
SELECT public.t50_eq(public.t50_late('naira'), 'paid cancelled 1 500000 0', 'H11 one refund');
-- Cancelled by the venue, and cancelled after a failed attempt.
SELECT public.t50_cancel('staffed');
SELECT public.t50_eq(public.t50_pay(public.t50_id('staffed'))->'lateRefund'->>'amountCents', '2620', 'H12 cancelled by the venue');
SELECT public.t50_eq(public.t50_late('staffed'), 'paid cancelled 1 2620 released0 0', 'H13 its discount use goes back too');
UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now() WHERE id = public.t50_id('failed');
SELECT public.t50_guest_cancel('failed');
SELECT public.t50_eq(public.t50_pay(public.t50_id('failed'))->'lateRefund'->>'amountCents', '2620', 'H14 cancelled after a failed attempt');
SELECT public.t50_ok(NOT EXISTS (SELECT 1 FROM public.order_attributions WHERE order_id = public.t50_id('naira')), 'H14b no referral is recorded for it');
-- Not these: an order that stands, one cancelled after it was paid, and money that does not match.
SELECT public.t50_ok(r->>'status' = 'finalized' AND NOT r ? 'lateRefund' AND NOT r ? 'orderCancelled', 'H15 an order that stands is simply paid')
FROM (SELECT public.t50_pay(public.t50_id('kept')) AS r) x;
SELECT public.t50_ok(public.t50_late('kept') = 'paid placed 0 0 consumed0 1' AND (SELECT stock_count = 8 FROM public.menu_items WHERE id = public.t50_id('cocktail')), 'H16 with its stock, discount use and receipt');
SELECT public.t50_ok(EXISTS (SELECT 1 FROM public.order_attributions WHERE order_id = public.t50_id('kept')), 'H16b and its referral');
SELECT public.t50_guest_cancel('kept');
SELECT public.t50_eq(public.t50_pay(public.t50_id('kept'))->>'status', 'replayed', 'H17 cancelled after it was paid: the guest''s own refund stands alone');
SELECT public.t50_ok((SELECT count(*) = 1 AND min(refund_kind) = 'venue_order_guest_cancel' FROM public.source_refunds WHERE source_id = public.t50_id('kept')), 'H18 one refund, for the cancel');
SELECT public.t50_guest_cancel('wrong');
SELECT public.t50_eq(public.pg_venue_order_finalize_payment(public.t50_id('wrong'), 'stripe', 1, 'USD', 'pi_x')->>'status', 'amount_or_currency_mismatch', 'H19 money that does not match the order is kept for review');
SELECT public.t50_eq(public.t50_late('wrong'), 'failed cancelled 0 0 released0 0', 'H20 and not refunded as if it did');

-- L. A declined card, then paid: the discount use counts again, once.
CREATE FUNCTION public.t50_use(p_key text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', u.status, u.units - u.returned_units, u.over_limit_units, u.over_limit_uses, u.released_at IS NULL, u.order_id = u.checkout_ref_id)
  FROM public.discount_uses u WHERE u.checkout_ref_id = public.t50_id(p_key) $f$;
CREATE FUNCTION public.t50_decline(p_key text) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now() WHERE id = public.t50_id(p_key) $f$;
INSERT INTO t50_ids VALUES ('d_two', '50220000-0000-4000-c000-000000000004'), ('d_one', '50220000-0000-4000-c000-000000000005');
INSERT INTO public.brand_discounts (id, brand_id, kind, code, name, value_type, value_bps, scope_kind, combines_with, status, created_by, max_total_uses, max_uses_per_buyer, ends_after_count) VALUES
  (public.t50_id('d_two'), public.t50_id('brand'), 'code', 'TWOUSES', 'Two uses', 'percent', 1000, 'brand', 'any', 'active', public.t50_id('owner'), 2, NULL, NULL),
  (public.t50_id('d_one'), public.t50_id('brand'), 'code', 'THREEDISHES', 'Three dishes', 'percent', 1000, 'brand', 'any', 'active', public.t50_id('owner'), NULL, 1, 3);
SELECT public.t50_order(k, '[{"item":"bread","qty":1,"save":90,"discount":"d_two"}]') FROM unnest(ARRAY['v1', 'v2', 'v3']) k;
SELECT public.t50_decline('v1'), public.t50_decline('v3');
SELECT public.t50_eq((SELECT status FROM public.discount_uses WHERE checkout_ref_id = public.t50_id('v1')), 'released', 'L1 the card is declined: the use goes back');
SELECT public.t50_eq(public.t50_pay(public.t50_id('v1'))->>'status', 'finalized', 'L2 the next card works');
SELECT public.t50_eq(public.t50_use('v1'), 'consumed 1 0 f t t', 'L3 the use counts again, inside the limit of 2');
SELECT public.t50_eq(public.t50_pay(public.t50_id('v1'))->>'status', 'replayed', 'L4 the payment is reported again');
SELECT public.t50_eq((SELECT count(*)::int FROM public.discount_uses WHERE discount_id = public.t50_id('d_two') AND status = 'consumed'), 1, 'L5 one use, not two');
SELECT public.t50_pay(public.t50_id('v2'));
SELECT public.t50_eq(public.t50_use('v2'), 'consumed 1 0 f t t', 'L6 a payment on time counts as before');
SELECT public.t50_eq(public.t50_pay(public.t50_id('v3'))->>'status', 'finalized', 'L7 a third, over the limit: the money taken is never refused');
SELECT public.t50_eq(public.t50_use('v3'), 'consumed 1 0 t t t', 'L8 it counts, and is marked over the limit');
SELECT public.t50_eq((SELECT status || ' ' || ended_reason FROM public.brand_discounts WHERE id = public.t50_id('d_two')), 'ended uses', 'L9 the discount has run out');
-- Limits by dish and by guest (the same guest each time), and a hold that lapsed.
SELECT public.t50_order(k, '[{"item":"bread","qty":2,"save":180,"discount":"d_one"}]') FROM unnest(ARRAY['w1', 'w2']) k;
SELECT public.t50_decline('w2');
UPDATE public.discount_uses SET expires_at = now() - interval '1 minute' WHERE checkout_ref_id = public.t50_id('w1');
SELECT public.t50_pay(public.t50_id('w1'));
SELECT public.t50_eq(public.t50_use('w1'), 'consumed 2 0 f t t', 'L10 a hold that lapsed while the guest paid counts');
SELECT public.t50_pay(public.t50_id('w2'));
SELECT public.t50_eq(public.t50_use('w2'), 'consumed 2 1 t t t', 'L11 4 dishes on a limit of 3 and a second use on a limit of 1 are both noted');
-- A staff order billed to a phone; and one cancelled after the decline.
SELECT public.t50_order('x1', '[{"item":"bread","qty":1,"save":90,"discount":"d_code"}]', '{"source":"staff","use_channel":"staff"}');
SELECT public.t50_decline('x1');
SELECT public.t50_pay(public.t50_id('x1'));
SELECT public.t50_eq(public.t50_use('x1'), 'consumed 1 0 f t t', 'L12 a staff order paid on the phone after a decline counts too');
SELECT public.t50_eq((SELECT status FROM public.discount_uses WHERE checkout_ref_id = public.t50_id('failed')), 'released', 'L13 an order cancelled after its decline (H14) still uses none');

-- F. Who may call the new pieces.
SELECT public.t50_ok(NOT has_function_privilege(r, f, 'EXECUTE'), 'F1 ' || r || ' cannot call ' || split_part(f, '(', 1))
FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['public.issue_5022_round_on_tab_bill(public.venue_orders)', 'public.issue_5022_retire_cancelled_rounds(uuid)', 'public.issue_5022_tab_phone_bill(uuid,uuid,integer,integer,integer)', 'public.issue_5022_add_round(jsonb,jsonb)', 'public.issue_5022_lock_sitting(uuid)', 'public.issue_5022_count_late_uses(uuid)']) f;
SELECT public.t50_as(public.t50_id('stranger'));
SELECT public.t50_raises(format('SELECT public.biz_venue_order_transition(%L, ''cancelled'', NULL)', public.t50_id('d1')), 'not_authorized', 'F2 a stranger cancels nothing');
SELECT public.t50_raises(format('SELECT public.biz_venue_tab_close(%L, ''bill_to_phone'')', public.t50_s('d')), 'not_authorized', 'F3 nor closes a tab');
SELECT public.t50_service();
ROLLBACK;
