\set ON_ERROR_STOP on

-- #5022: what a ticket earns when the price was not the list price. Real
-- checkout, door sale, scan and refund; every answer is held against what the
-- money screens show for the same order. Everything rolls back.
--
-- FAILS-ON-REVERT: work points out from the list price in loyalty_order_money
-- and P-OFF fails; drop the refund_line_items part and P-HALF fails; give the
-- free line a share of the paid one and P-FREE fails.
--
-- MINGLA-INVARIANT: I-5022-LOYALTY-EARNS-WHAT-WAS-PAID | issue #5022 | what a card counts for an order's tickets is the ticket money the order shows after reductions and refunds, never the list price

BEGIN;
\ir issue_5022_loyalty_fixture.sql

UPDATE public.feature_flags SET is_enabled = true WHERE flag_key IN ('discounts_enabled', 'buy_x_get_y_enabled');
SELECT pg_temp.brand('b');
INSERT INTO public.stripe_connect_accounts(brand_id, stripe_account_id, charges_enabled, payouts_enabled, country, default_currency)
VALUES (pg_temp.u('b'), 'acct_loy_prices', true, true, 'US', 'usd');
INSERT INTO public.program_brand_rollouts(brand_id, program, phase) VALUES (pg_temp.u('b'), 'discounts', 'pilot');
SELECT pg_temp.live('b', pg_temp.draft('visits', 6));
SELECT pg_temp.live('b', pg_temp.draft('points', NULL, 200));
SELECT pg_temp.event('e', 'b', interval '1 hour', 4000), pg_temp.event('odd', 'b', interval '1 hour', 3333),
       pg_temp.event('gift', 'b', interval '1 hour', 3000), pg_temp.event('bxgy', 'b', interval '1 hour', 2500);

-- A reduction on one event's ticket.
CREATE FUNCTION pg_temp.off(p_event text, p_kind text, p_code text, p_type text, p_value integer) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  INSERT INTO public.brand_discounts(brand_id, kind, code, name, value_type, value_bps, value_minor, currency, scope_kind, combines_with, status, created_by)
  VALUES (pg_temp.u('b'), p_kind, p_code, COALESCE(p_code, 'Early friends'), p_type, CASE WHEN p_type = 'percent' THEN p_value END,
          CASE WHEN p_type = 'amount' THEN p_value END, CASE WHEN p_type = 'amount' THEN 'USD' END, 'items', 'any', 'active', pg_temp.u('b_owner')) RETURNING id INTO v;
  INSERT INTO public.brand_discount_targets(discount_id, target_kind, target_id) VALUES (v, 'ticket_type', pg_temp.u(p_event || ':type'));
END $f$;
SELECT pg_temp.off('e', 'code', 'HARMA10', 'percent', 1000), pg_temp.off('e', 'automatic', NULL, 'amount', 1000),
       pg_temp.off('odd', 'automatic', NULL, 'percent', 1500), pg_temp.off('gift', 'code', 'ONUS', 'percent', 10000);
SELECT public.issue_3872_upsert_discount(pg_temp.u('b_owner'), 'create', jsonb_build_object('brandId', pg_temp.u('b'), 'kind', 'buy_x_get_y',
  'name', 'Buy 2, get 1 free', 'scopeKind', 'items', 'buyQty', 2, 'getQty', 1, 'combineWithCodes', false, 'combineWithAutomatic', false,
  'freeCountsTowardCapacity', true, 'targets', jsonb_build_array(jsonb_build_object('targetKind', 'ticket_type', 'targetId', pg_temp.u('bxgy:type')))));

-- Puts an order's lines and tickets in k: <tag>1, <tag>2 for the paid ones,
-- <tag>f1 for the free ones that came with them.
CREATE FUNCTION pg_temp.tag(p_tag text, p_order uuid) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO k VALUES (p_tag, p_order);
  INSERT INTO k SELECT p_tag || ':line', id FROM public.order_line_items WHERE order_id = p_order AND free_with_line_item_id IS NULL;
  INSERT INTO k SELECT p_tag || CASE WHEN l.free_with_line_item_id IS NOT NULL THEN 'f' ELSE '' END
      || row_number() OVER (PARTITION BY l.id ORDER BY t.id), t.id
    FROM public.tickets t JOIN public.order_line_items l ON l.id = t.order_line_item_id WHERE t.order_id = p_order $f$;
-- The real checkout, from the price on the page to the tickets. p_fee is what
-- the buyer paid on top, the way the card provider's total carries it.
CREATE FUNCTION pg_temp.checkout(p_tag text, p_event text, p_buyer text, p_qty integer, p_code text DEFAULT NULL, p_fee integer DEFAULT 0) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE s jsonb; o jsonb; a jsonb; v uuid; v_net integer; v_ngn boolean := p_fee > 0;
BEGIN
  s := public.biz_ticket_checkout_create_session(pg_temp.u(p_event), pg_temp.u(p_buyer), 'Buyer', p_buyer || '@example.test', pg_temp.phone(p_buyer), false,
    jsonb_build_array(jsonb_build_object('ticketTypeId', pg_temp.u(p_event || ':type'), 'quantity', p_qty)), 'loy-prices-' || p_tag, now() + interval '15 minutes',
    0, 'auto', NULL, NULL, NULL, NULL, p_code, NULL);
  v := (s->>'checkoutSessionId')::uuid; v_net := (s->>'totalCents')::integer;
  IF v_net > 0 THEN
    a := public.issue_1930_claim_ticket_provider_attempt(v, pg_temp.u(p_event), CASE WHEN v_ngn THEN 'paystack' ELSE 'stripe' END,
      CASE WHEN v_ngn THEN 'paystack_redirect' ELSE 'stripe_native' END, 'loy-' || p_tag);
    IF a->>'outcome' IS DISTINCT FROM 'fresh_claim' THEN RAISE EXCEPTION 'claim refused: %', a; END IF;
    IF v_ngn THEN
      UPDATE public.ticket_checkout_sessions SET total_cents = v_net + p_fee, net_subtotal_cents = v_net, buyer_fees_cents = p_fee, tax_cents = 0, buyer_total_cents = v_net + p_fee,
             pricing_source = 'computed_at_checkout', stripe_payment_intent_id = 'mingla_' || v WHERE id = v;
    END IF;
    o := public.biz_ticket_checkout_finalize(v, CASE WHEN v_ngn THEN 'mingla_' || v ELSE 'pi_loy' || p_tag END,
      CASE WHEN v_ngn THEN '98765' || length(p_tag) ELSE 'ch_loy' || p_tag END, 'card', 'pepper-loy-0123456789abcdef0123456789abcdef', NULL, NULL, false);
  ELSE
    o := public.biz_ticket_checkout_finalize(v, NULL, NULL, 'free', 'pepper-loy-0123456789abcdef0123456789abcdef', NULL, NULL, false);
  END IF;
  IF o->>'orderId' IS NULL THEN RAISE EXCEPTION 'checkout refused: %', o; END IF;
  PERFORM pg_temp.tag(p_tag, (o->>'orderId')::uuid);
  RETURN v_net;
END $f$;
CREATE FUNCTION pg_temp.scan(p_ticket text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t record; v text; v_pepper text := 'pepper-loy-0123456789abcdef0123456789abcdef';
BEGIN
  UPDATE public.tickets SET qr_token_hash = COALESCE(qr_token_hash, 'h' || p_ticket) WHERE id = pg_temp.u(p_ticket) RETURNING id, event_id, qr_token_hash INTO t;
  PERFORM set_config('loyalty.note_ms', '', true);
  v := public.biz_ticket_scan(t.event_id, public.biz_ticket_checkout_qr_payload(t.id, t.qr_token_hash, v_pepper), pg_temp.u('b_owner'), v_pepper)->>'result';
  PERFORM pg_temp.work();
  RETURN v;
END $f$;
-- The host gives p_n paid tickets back, through the real refund.
CREATE FUNCTION pg_temp.give_back(p_order text, p_n integer) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('loyalty.note_ms', '', true);
  r := pg_temp.as_a('b_owner', format('public.biz_refund_order(%L, %L, ''The guest asked for it'', %L)', pg_temp.u(p_order),
    jsonb_build_array(jsonb_build_object('order_line_item_id', pg_temp.u(p_order || ':line'), 'quantity', p_n)), p_order || p_n || clock_timestamp()));
  IF r->>'refund_id' IS NULL THEN RAISE EXCEPTION 'refund refused: %', r; END IF;
  PERFORM pg_temp.as_a('b_owner', format('public.biz_refund_order_commit(%L, %L, 0, ''succeeded'', NULL)', r->>'refund_id', 're_loy_' || (r->>'refund_id')));
  PERFORM pg_temp.work();
  RETURN (SELECT amount_cents FROM public.refunds WHERE id = (r->>'refund_id')::uuid);
END $f$;
-- What loyalty counts for an order is what the money screens show for it.
CREATE FUNCTION pg_temp.agrees(p_label text, p_order text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE m jsonb := public.order_money_lines('ticket', ARRAY[pg_temp.u(p_order)]) -> pg_temp.u(p_order)::text; v_paid bigint; v_kept bigint;
BEGIN
  SELECT sum(q.paid), sum(q.kept) INTO v_paid, v_kept FROM public.loyalty_order_money(pg_temp.u(p_order)) q;
  PERFORM pg_temp.eq(p_label, v_paid || ' ' || v_kept, (m->>'itemsMinor') || ' ' || ((m->>'itemsMinor')::bigint - (m->>'refundedMinor')::bigint));
END $f$;
CREATE FUNCTION pg_temp.card_of(p_person text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.has('b', p_person) || ' ' || pg_temp.has('b', p_person, 'points') $f$;

-- ── A code on top of an automatic reduction, then half goes back ────────────
DO $t$
DECLARE v bigint;
BEGIN
  PERFORM pg_temp.person('two');
  v := pg_temp.checkout('w', 'e', 'two', 2, 'HARMA10');
  PERFORM pg_temp.ok('P-SETUP both reductions applied: ' || v, v < 7200 AND (SELECT count(DISTINCT discount_id) = 2 FROM public.order_discount_lines WHERE order_id = pg_temp.u('w')));
  PERFORM pg_temp.eq('P-IN', pg_temp.scan('w1') || pg_temp.scan('w2'), 'successsuccess');
  PERFORM pg_temp.eq('P-OFF one visit, and points on what was paid', pg_temp.card_of('two'), '1 ' || v / 100);
  PERFORM pg_temp.agrees('P-OFF-SCREEN', 'w');
  PERFORM pg_temp.eq('P-BACK the refund is the reduced price', pg_temp.give_back('w', 1)::text, (v / 2)::text);
  PERFORM pg_temp.eq('P-HALF the other ticket keeps its own', pg_temp.card_of('two'), '1 ' || v / 200);
  PERFORM pg_temp.agrees('P-HALF-SCREEN', 'w');
  PERFORM pg_temp.give_back('w', 1);
  PERFORM pg_temp.eq('P-ALL', pg_temp.card_of('two'), '0 0');
  PERFORM pg_temp.agrees('P-ALL-SCREEN', 'w');
END $t$;

-- ── A price that does not divide evenly ─────────────────────────────────────
DO $t$
DECLARE v bigint;
BEGIN
  PERFORM pg_temp.person('ode');
  v := pg_temp.checkout('o', 'odd', 'ode', 3);
  PERFORM pg_temp.ok('U-SETUP ' || v, v BETWEEN 8490 AND 8510);
  PERFORM pg_temp.scan('o1'); PERFORM pg_temp.scan('o2'); PERFORM pg_temp.scan('o3');
  PERFORM pg_temp.eq('U-SUM no cent lost between three tickets', pg_temp.card_of('ode'), '1 ' || v / 100);
  PERFORM pg_temp.agrees('U-SCREEN', 'o');
  PERFORM pg_temp.give_back('o', 1);
  PERFORM pg_temp.agrees('U-BACK-SCREEN', 'o');
  -- A sum with no ticket named, spread over what is left.
  PERFORM pg_temp.refund('o', 1000, false); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('U-SPREAD within a cent a ticket', (SELECT sum(q.kept) BETWEEN v - v / 3 - 1000 - 4 AND v - v / 3 - 1000 + 1 FROM public.loyalty_order_money(pg_temp.u('o')) q));
END $t$;

-- ── A code that takes everything off ────────────────────────────────────────
DO $t$
BEGIN
  PERFORM pg_temp.person('gil');
  PERFORM pg_temp.eq('G-SETUP', pg_temp.checkout('g', 'gift', 'gil', 1, 'ONUS')::text, '0');
  PERFORM pg_temp.eq('G-IN', pg_temp.scan('g1'), 'success');
  PERFORM pg_temp.eq('G-FREE a visit, and the small fixed amount any free visit earns', pg_temp.card_of('gil'), '1 20');
  PERFORM pg_temp.agrees('G-SCREEN', 'g');
  PERFORM pg_temp.care();
  PERFORM pg_temp.eq('G-CARE the sweep leaves it alone', pg_temp.card_of('gil'), '1 20');
END $t$;

-- ── Buy two, get one free ───────────────────────────────────────────────────
DO $t$
BEGIN
  -- Only the free one comes in: a free visit, and none of the paid ones' points.
  PERFORM pg_temp.person('bea');
  PERFORM pg_temp.eq('X-SETUP', pg_temp.checkout('x', 'bxgy', 'bea', 2)::text, '5000');
  PERFORM pg_temp.eq('X-IN', pg_temp.scan('xf1'), 'success');
  PERFORM pg_temp.eq('P-FREE', pg_temp.card_of('bea'), '1 20');
  PERFORM pg_temp.scan('x1');
  PERFORM pg_temp.eq('X-PAID the paid one counts instead', pg_temp.card_of('bea'), '1 25');
  PERFORM pg_temp.agrees('X-SCREEN', 'x');
  -- The unused paid one goes back. Nobody used it, so nothing changes.
  PERFORM pg_temp.give_back('x', 1);
  PERFORM pg_temp.eq('X-UNUSED', pg_temp.card_of('bea'), '1 25');
  PERFORM pg_temp.agrees('X-UNUSED-SCREEN', 'x');
  -- Then the used one too. The free one was used and cost nothing: a free visit is left.
  PERFORM pg_temp.give_back('x', 1);
  PERFORM pg_temp.eq('X-ALL', pg_temp.card_of('bea'), '1 20');

  -- Handed on, not claimed yet: it is still the buyer's. Claimed: the new
  -- person's, at the price it was bought for.
  PERFORM pg_temp.person('ben'); PERFORM pg_temp.person('cal');
  PERFORM pg_temp.checkout('c', 'e', 'ben', 2, 'HARMA10');
  UPDATE public.tickets SET transfer_state = 'offered', holder_email = 'cal@example.test', holder_phone_e164 = pg_temp.phone('cal') WHERE id = pg_temp.u('c1');
  PERFORM pg_temp.scan('c1');
  PERFORM pg_temp.eq('C-WAITING', pg_temp.card_of('ben'), '1 ' || (SELECT q.paid / 100 FROM public.loyalty_order_money(pg_temp.u('c')) q WHERE q.ticket_id = pg_temp.u('c1')));
  UPDATE public.tickets SET transfer_state = 'claimed', holder_user_id = pg_temp.u('cal') WHERE id = pg_temp.u('c2');
  PERFORM pg_temp.scan('c2');
  PERFORM pg_temp.eq('C-CLAIMED', pg_temp.card_of('cal'), '1 ' || (SELECT q.paid / 100 FROM public.loyalty_order_money(pg_temp.u('c')) q WHERE q.ticket_id = pg_temp.u('c2')));
END $t$;

-- ── Naira, with the card fee paid by the buyer on top ───────────────────────
-- The order's total carries the fee there; the ticket's own price is what counts.
DO $t$
BEGIN
  PERFORM pg_temp.brand('n', 'Harmattan Club', true, 'NGN');
  INSERT INTO public.program_brand_rollouts(brand_id, program, phase) VALUES (pg_temp.u('n'), 'discounts', 'pilot');
  PERFORM pg_temp.live('n', pg_temp.draft('points', NULL, 200, '{"usualSpendMinor": 480000, "rewards": [{"key": null, "kind": "item", "title": "A free cocktail", "worthMinor": 140000, "price": 200, "checkId": true, "swapTitle": "A free soft drink"}]}'));
  PERFORM pg_temp.event('ne', 'n', interval '1 hour', 500000); PERFORM pg_temp.person('ngo');
  PERFORM pg_temp.eq('N-SETUP', pg_temp.checkout('nq', 'ne', 'ngo', 2, NULL, 45000)::text, '1000000');
  PERFORM pg_temp.eq('N-TOTAL the order holds the fee', (SELECT total_cents::text FROM public.orders WHERE id = pg_temp.u('nq')), '1045000');
  PERFORM pg_temp.eq('N-FEE no part of the fee counts', (SELECT string_agg(q.paid || '/' || q.kept, ' ') FROM public.loyalty_order_money(pg_temp.u('nq')) q), '500000/500000 500000/500000');
  -- Half of everything back with nothing named, fee and all; then the rest.
  PERFORM pg_temp.refund('nq', 522500, false);
  PERFORM pg_temp.eq('N-HALF', (SELECT string_agg(q.paid || '/' || q.kept, ' ') FROM public.loyalty_order_money(pg_temp.u('nq')) q), '500000/250000 500000/250000');
  PERFORM pg_temp.refund('nq', 522500, false);
  PERFORM pg_temp.eq('N-ALL', (SELECT string_agg(q.paid || '/' || q.kept, ' ') FROM public.loyalty_order_money(pg_temp.u('nq')) q), '500000/0 500000/0');
END $t$;

-- ── The same offer at the door, then part of the money back ───
DO $t$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.person('dot');
  r := pg_temp.as_a('b_owner', format($q$public.biz_door_sale_record(%L, %L, %L, 'cash', 'Dot', %L, NULL, NULL, gen_random_uuid())$q$, pg_temp.u('bxgy'), pg_temp.u('bxgy:date'),
    jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('bxgy:type'), 'quantity', 2)), pg_temp.phone('dot')));
  IF r->>'orderId' IS NULL THEN RAISE EXCEPTION 'door sale refused: %', r; END IF;
  PERFORM pg_temp.work();
  PERFORM pg_temp.eq('D-THREE two paid and a free one: one visit, two prices', pg_temp.card_of('dot'), '1 50');
  INSERT INTO k VALUES ('d', (r->>'orderId')::uuid);
  PERFORM pg_temp.agrees('D-SCREEN', 'd');
  PERFORM set_config('loyalty.note_ms', '', true);
  r := pg_temp.as_a('b_owner', format('public.biz_door_sale_refund(%L, 2000, ''The music stopped early'')', pg_temp.u('d')));
  PERFORM pg_temp.work();
  PERFORM pg_temp.eq('D-BACK a sum with no ticket named is shared by the two that were paid for', pg_temp.card_of('dot'), '1 30');
  PERFORM pg_temp.agrees('D-BACK-SCREEN', 'd');
END $t$;

ROLLBACK;
