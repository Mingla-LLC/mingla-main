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
SELECT public.t50_eq((SELECT metadata->'provider_money_review'->>'reason' FROM public.venue_orders WHERE id = public.t50_id('bill_c')), 'paid_for_cancelled_rounds', 'C7 and says why');
SELECT public.t50_eq(public.t50_states(ARRAY['c1', 'c2', 'c3']), 'pending pending pending', 'C8 no round was paid by it');
SELECT public.t50_eq(public.t50_close('c', 'venue_collected')->>'tabState', 'closed', 'C9 the two kept rounds are paid at the venue');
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

-- F. Who may call the new pieces.
SELECT public.t50_ok(NOT has_function_privilege(r, f, 'EXECUTE'), 'F1 ' || r || ' cannot call ' || split_part(f, '(', 1))
FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['public.issue_5022_round_on_tab_bill(public.venue_orders)', 'public.issue_5022_retire_cancelled_rounds(uuid)']) f;
SELECT public.t50_as(public.t50_id('stranger'));
SELECT public.t50_raises(format('SELECT public.biz_venue_order_transition(%L, ''cancelled'', NULL)', public.t50_id('d1')), 'not_authorized', 'F2 a stranger cancels nothing');
SELECT public.t50_raises(format('SELECT public.biz_venue_tab_close(%L, ''bill_to_phone'')', public.t50_s('d')), 'not_authorized', 'F3 nor closes a tab');
SELECT public.t50_service();
ROLLBACK;
