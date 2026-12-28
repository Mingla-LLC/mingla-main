\set ON_ERROR_STOP on

-- #5022: what a ticket earns when the price was not the list price. Real
-- checkout, door sale, scan and refund; every answer is held against what the
-- money screens show for the same order. Everything rolls back.
--
-- FAILS-ON-REVERT: work points out from the list price in loyalty_order_money
-- and P-OFF fails; drop the refund_line_items part and P-HALF fails; give the
-- free line a share of the paid one and P-FREE fails; leave out a refund that
-- names a ticket, or the part of it the ticket does not cover, and S-REST, S-TWO,
-- S-ADDON, S-SWEEP and S-MANY fail; spread it without taking off what was named and
-- S-FIRST fails; drop the order's own total from loyalty_nightly_check and
-- S-NIGHT-OWN fails.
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

-- ── Sent back from the card provider's own page ─────────────────────────────
-- A sum, not a ticket: the real commit names the tickets it covers whole, and
-- the rest of the money is nobody's by name. All of it counts, once.
CREATE FUNCTION pg_temp.sent_back(p_order text, p_cents integer, p_work boolean DEFAULT true) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('loyalty.note_ms', '', true);
  PERFORM public.biz_refund_order_commit_from_webhook(pg_temp.u(p_order), 're_page_' || gen_random_uuid(), p_cents, (SELECT currency FROM public.orders WHERE id = pg_temp.u(p_order)), NULL, NULL);
  IF p_work THEN PERFORM pg_temp.work(); END IF;
  RETURN (SELECT payment_status FROM public.orders WHERE id = pg_temp.u(p_order));
END $f$;
-- A second kind of ticket on an order from pg_temp.buy, tagged <tag>b1. Its
-- line comes last, so a sum names the first one first.
CREATE FUNCTION pg_temp.and_one(p_order text, p_event text, p_price integer) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_type uuid := gen_random_uuid(); v_line uuid := ('ffffffff' || substr(gen_random_uuid()::text, 9))::uuid; v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited, available_online, available_in_person)
  SELECT v_type, t.event_id, 'Second ' || p_order, p_price, t.currency, 5000, false, true, true FROM public.ticket_types t WHERE t.id = pg_temp.u(p_event || ':type');
  INSERT INTO public.order_line_items(id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents) VALUES (v_line, pg_temp.u(p_order), v_type, 1, p_price, p_price);
  INSERT INTO public.tickets(id, order_id, order_line_item_id, ticket_type_id, event_id, qr_code, status, approval_status) VALUES (v, pg_temp.u(p_order), v_line, v_type, pg_temp.u(p_event), 'loy:' || v, 'valid', 'auto');
  UPDATE public.orders SET total_cents = total_cents + p_price WHERE id = pg_temp.u(p_order);
  INSERT INTO k VALUES (p_order || 'b1', v);
END $f$;
CREATE FUNCTION pg_temp.kept(p_order text) RETURNS text LANGUAGE sql AS $f$ SELECT sum(q.kept)::text FROM public.loyalty_order_money(pg_temp.u(p_order)) q $f$;
DO $t$
DECLARE v bigint; v_refund uuid; v_state text;
BEGIN
  PERFORM pg_temp.event('page', 'b', interval '1 hour', 2000);
  -- Two at $20: $30 names one of them, and the other $10 still counts.
  PERFORM pg_temp.person('s_two'); PERFORM pg_temp.buy('s2', 'page', 's_two', 2); PERFORM pg_temp.come('s21'); PERFORM pg_temp.come('s22'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('S-BEFORE', pg_temp.card_of('s_two'), '1 40');
  v_state := pg_temp.sent_back('s2', 3000);
  PERFORM pg_temp.eq('S-SETUP the refund names one ticket', v_state || (SELECT string_agg(x.amount_cents::text, '+') FROM public.refund_line_items x JOIN public.refunds r ON r.id = x.refund_id WHERE r.order_id = pg_temp.u('s2')), 'partial_refund2000');
  PERFORM pg_temp.eq('S-FIRST $10 of the $40 is still paid', pg_temp.card_of('s_two'), '1 10');
  PERFORM pg_temp.agrees('S-FIRST-SCREEN', 's2');
  PERFORM pg_temp.eq('S-REST the rest, and nothing is left', pg_temp.sent_back('s2', 1000) || ' ' || pg_temp.card_of('s_two'), 'refunded 0 0');
  PERFORM pg_temp.agrees('S-REST-SCREEN', 's2');

  -- $20 and $50, and $50 back in one go. Then the last $20.
  PERFORM pg_temp.person('s_mix'); PERFORM pg_temp.buy('s3', 'page', 's_mix'); PERFORM pg_temp.and_one('s3', 'page', 5000); PERFORM pg_temp.come('s31'); PERFORM pg_temp.come('s3b1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('S-TWO-BEFORE', pg_temp.card_of('s_mix'), '1 70');
  PERFORM pg_temp.sent_back('s3', 5000);
  PERFORM pg_temp.eq('S-TWO $20 kept, 20 points', pg_temp.card_of('s_mix'), '1 20');
  PERFORM pg_temp.eq('S-TWO-ALL', pg_temp.sent_back('s3', 2000) || ' ' || pg_temp.card_of('s_mix'), 'refunded 0 0');

  -- A ticket given back in the app, then a sum from the page.
  PERFORM pg_temp.person('s_app'); PERFORM pg_temp.buy('s4', 'page', 's_app', 3); PERFORM pg_temp.come('s41'); PERFORM pg_temp.come('s42'); PERFORM pg_temp.come('s43'); PERFORM pg_temp.work();
  PERFORM pg_temp.give_back('s4', 1); PERFORM pg_temp.sent_back('s4', 600);
  PERFORM pg_temp.eq('S-APP', pg_temp.card_of('s_app') || ' ' || pg_temp.kept('s4'), '1 34 3400');
  PERFORM pg_temp.sent_back('s4', 2400);
  PERFORM pg_temp.eq('S-APP-MORE', pg_temp.card_of('s_app') || ' ' || pg_temp.kept('s4'), '1 10 1000');

  -- With a $10 add-on. The $10 no ticket is named for is shared with it: a
  -- third of the $30 left goes, so a third of the other ticket does.
  PERFORM pg_temp.person('s_add'); PERFORM pg_temp.buy('s5', 'page', 's_add', 2, 2000, 5000); PERFORM pg_temp.come('s51'); PERFORM pg_temp.come('s52');
  INSERT INTO public.order_add_on_line_items(order_id, ticket_type_id, add_on_name_at_order, ticket_type_name_at_order, quantity, unit_price_cents, total_cents) VALUES (pg_temp.u('s5'), pg_temp.u('page:type'), 'Parking', 'Ticket', 1, 1000, 1000);
  PERFORM pg_temp.work(); PERFORM pg_temp.sent_back('s5', 3000);
  PERFORM pg_temp.eq('S-ADDON', pg_temp.card_of('s_add') || ' ' || pg_temp.kept('s5'), '1 13 1333');
  PERFORM pg_temp.sent_back('s5', 2000);
  PERFORM pg_temp.eq('S-ADDON-ALL', pg_temp.card_of('s_add'), '0 0');

  -- Bought with a reduction.
  PERFORM pg_temp.person('s_off'); v := pg_temp.checkout('s6', 'e', 's_off', 2, 'HARMA10'); PERFORM pg_temp.scan('s61'); PERFORM pg_temp.scan('s62');
  PERFORM pg_temp.sent_back('s6', (v / 2 + 700)::integer);
  PERFORM pg_temp.eq('S-OFF', pg_temp.kept('s6'), (v / 2 - 700)::text); PERFORM pg_temp.agrees('S-OFF-SCREEN', 's6');
  PERFORM pg_temp.sent_back('s6', (v / 2 - 700)::integer);
  PERFORM pg_temp.eq('S-OFF-ALL', pg_temp.card_of('s_off'), '0 0');

  -- Buy two, get one free: the free one was used and never cost anything.
  PERFORM pg_temp.person('s_free'); PERFORM pg_temp.checkout('s7', 'bxgy', 's_free', 2); PERFORM pg_temp.scan('s71'); PERFORM pg_temp.scan('s72'); PERFORM pg_temp.scan('s7f1');
  PERFORM pg_temp.sent_back('s7', 3000); PERFORM pg_temp.eq('S-FREE', pg_temp.card_of('s_free') || ' ' || pg_temp.kept('s7'), '1 20 2000');
  PERFORM pg_temp.sent_back('s7', 2000); PERFORM pg_temp.eq('S-FREE-ALL a free visit is left', pg_temp.card_of('s_free') || ' ' || pg_temp.kept('s7'), '1 20 0');

  -- Naira, with the fee on top: N5,000 twice and N450. N7,500 names one, and
  -- N2,500 is shared by the N5,450 left.
  PERFORM pg_temp.person('s_fee'); PERFORM pg_temp.checkout('s8', 'ne', 's_fee', 2, NULL, 45000); PERFORM pg_temp.come('s81'); PERFORM pg_temp.come('s82'); PERFORM pg_temp.work();
  PERFORM pg_temp.sent_back('s8', 750000);
  PERFORM pg_temp.eq('S-FEE', pg_temp.kept('s8'), floor(500000 - 250000 * 500000::numeric / 545000)::text);
  PERFORM pg_temp.eq('S-FEE-ALL', pg_temp.sent_back('s8', 295000) || ' ' || pg_temp.kept('s8') || ' ' || pg_temp.has('n', 's_fee', 'points'), 'refunded 0 0');

  -- On its way changes nothing. Arrived, it counts. Failed after all, it doesn't.
  PERFORM pg_temp.person('s_way'); PERFORM pg_temp.buy('s9', 'page', 's_way', 2); PERFORM pg_temp.come('s91'); PERFORM pg_temp.come('s92'); PERFORM pg_temp.work();
  UPDATE public.orders SET stripe_payment_intent_id = 'pi_loy_way' WHERE id = pg_temp.u('s9');
  INSERT INTO public.refunds(order_id, amount_cents, currency, reason, status, stripe_payment_intent_id, stripe_refund_id, metadata)
  VALUES (pg_temp.u('s9'), 3000, 'USD', 'Dashboard-initiated refund (Stripe)', 'pending', 'pi_loy_way', 're_loy_way', '{"provider_pending_dashboard": true}') RETURNING id INTO v_refund;
  PERFORM pg_temp.work(); PERFORM pg_temp.eq('S-PENDING', pg_temp.card_of('s_way'), '1 40');
  PERFORM set_config('loyalty.note_ms', '', true); PERFORM public.biz_refund_order_commit_from_webhook(pg_temp.u('s9'), 're_loy_way', 3000, 'USD', NULL, NULL); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('S-ARRIVED', pg_temp.card_of('s_way'), '1 10');
  PERFORM set_config('loyalty.note_ms', '', true); PERFORM public.biz_refund_order_commit_from_webhook(pg_temp.u('s9'), 're_loy_way', 3000, 'USD', NULL, NULL); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('S-TWICE told twice, counted once', pg_temp.card_of('s_way') || ' ' || pg_temp.kept('s9'), '1 10 1000');
  PERFORM set_config('loyalty.note_ms', '', true); PERFORM public.issue_3645_apply_provider_refund_failure(v_refund, 'stripe', 're_loy_way', NULL, 3000, now()); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('S-FAILED', pg_temp.card_of('s_way') || ' ' || pg_temp.kept('s9'), '1 40 4000');
END $t$;

-- The note about it was lost. The sweep finds it, and until then the night says so.
DO $t$
BEGIN
  PERFORM pg_temp.person('s_lost'); PERFORM pg_temp.buy('sl', 'page', 's_lost', 2); PERFORM pg_temp.come('sl1'); PERFORM pg_temp.come('sl2'); PERFORM pg_temp.work();
  PERFORM pg_temp.sent_back('sl', 3000, false); DELETE FROM public.loyalty_queue WHERE done_at IS NULL; PERFORM pg_temp.sent_back('sl', 1000, false); DELETE FROM public.loyalty_queue WHERE done_at IS NULL;
  PERFORM pg_temp.eq('S-LOST', pg_temp.card_of('s_lost'), '1 40');
  PERFORM pg_temp.ok('S-NIGHT-YOUNG not within a day', NOT public.loyalty_nightly_check() ? 'refund_not_taken_back');
  UPDATE public.refunds SET created_at = now() - interval '2 days', processed_at = now() - interval '2 days' WHERE order_id = pg_temp.u('sl');
  PERFORM pg_temp.eq('S-NIGHT two tickets on two cards', public.loyalty_nightly_check()->>'refund_not_taken_back', '4');
  PERFORM public.loyalty_sweep(); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('S-SWEEP', pg_temp.card_of('s_lost'), '0 0');
  PERFORM pg_temp.ok('S-NIGHT-QUIET', NOT public.loyalty_nightly_check() ? 'refund_not_taken_back');
END $t$;

-- If loyalty_order_money itself were wrong, the sweep would agree with it. The
-- night compares with the order's own total too.
DO $t$
DECLARE v text; v_n integer;
BEGIN
  PERFORM pg_temp.person('s_own'); PERFORM pg_temp.buy('so', 'page', 's_own', 2); PERFORM pg_temp.come('so1'); PERFORM pg_temp.come('so2'); PERFORM pg_temp.work();
  BEGIN
    CREATE OR REPLACE FUNCTION public.loyalty_order_money(p_order_id uuid) RETURNS TABLE(ticket_id uuid, paid bigint, kept bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS
      $q$ SELECT t.id, l.unit_price_cents::bigint, l.unit_price_cents::bigint FROM public.tickets t JOIN public.order_line_items l ON l.id = t.order_line_item_id WHERE t.order_id = p_order_id $q$;
    PERFORM pg_temp.sent_back('so', 3000);
    UPDATE public.refunds SET created_at = now() - interval '2 days', processed_at = now() - interval '2 days' WHERE order_id = pg_temp.u('so');
    v := (SELECT count(*)::text FROM public.loyalty_money_moved(pg_temp.u('b')) m WHERE m.ticket_id IN (pg_temp.u('so1'), pg_temp.u('so2'))) || ' ' || COALESCE(public.loyalty_nightly_check(pg_temp.card('b'))->>'refund_not_taken_back', 'quiet');
    PERFORM pg_temp.sent_back('so', 1000);
    UPDATE public.refunds SET created_at = now() - interval '2 days', processed_at = now() - interval '2 days' WHERE order_id = pg_temp.u('so');
    v := v || ' ' || COALESCE(public.loyalty_nightly_check(pg_temp.card('b'))->>'refund_not_taken_back', 'quiet');
    RAISE EXCEPTION USING ERRCODE = 'LOY01', MESSAGE = v;
  EXCEPTION WHEN SQLSTATE 'LOY01' THEN v := SQLERRM;
  END;
  -- Part back: the points. All of it back: the points and the stamp.
  PERFORM pg_temp.eq('S-NIGHT-OWN', v, '0 1 2');
END $t$;

-- Sixty orders, sent back in random sums until nothing is left: what is kept
-- only goes down, is never below zero or above the money still paid, and ends at
-- nothing with every sum given back.
DO $t$
DECLARE i integer; v uuid; v_line uuid; v_type uuid; v_left integer; v_kept bigint; v_was bigint; v_cents integer; v_tickets integer; v_sums integer := 0; n integer; q integer; v_price integer; v_fee integer;
BEGIN
  PERFORM setseed(0.5022);
  FOR i IN 1..60 LOOP
    v := gen_random_uuid(); v_left := 0; v_fee := (ARRAY[0, 0, 137, 450])[1 + floor(random() * 4)::integer];
    INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, payment_status, payment_method, total_cents, currency, source, buyer_phone_e164)
    VALUES (v, pg_temp.u('page'), pg_temp.u('s_own'), 'Buyer', 'paid', 'online_card', 1, 'USD', 'online_checkout', pg_temp.phone('s_own'));
    FOR n IN 1..1 + floor(random() * 3)::integer LOOP
      v_line := gen_random_uuid(); v_type := gen_random_uuid(); q := 1 + floor(random() * 3)::integer; v_price := CASE WHEN n > 1 AND random() < 0.2 THEN 0 ELSE 100 + floor(random() * 6000)::integer END;
      INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited, available_online, available_in_person) VALUES (v_type, pg_temp.u('page'), 'Many ' || i || ' ' || n, v_price, 'USD', 50, false, true, true);
      INSERT INTO public.order_line_items(id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents) VALUES (v_line, v, v_type, q, v_price, q * v_price);
      INSERT INTO public.tickets(id, order_id, order_line_item_id, ticket_type_id, event_id, qr_code, status, approval_status) SELECT gen_random_uuid(), v, v_line, v_type, pg_temp.u('page'), 'loy:' || gen_random_uuid(), 'valid', 'auto' FROM generate_series(1, q);
      v_left := v_left + q * v_price;
    END LOOP;
    IF random() < 0.4 THEN
      INSERT INTO public.order_add_on_line_items(order_id, ticket_type_id, add_on_name_at_order, ticket_type_name_at_order, quantity, unit_price_cents, total_cents) VALUES (v, v_type, 'Parking', 'Ticket', 1, 900, 900);
      v_left := v_left + 900;
    END IF;
    v_left := v_left + v_fee; UPDATE public.orders SET total_cents = v_left WHERE id = v;
    SELECT sum(m.kept) INTO v_was FROM public.loyalty_order_money(v) m;
    WHILE v_left > 0 LOOP
      v_cents := CASE WHEN random() < 0.25 THEN v_left ELSE LEAST(v_left, 1 + floor(random() * 4000)::integer) END;
      PERFORM public.biz_refund_order_commit_from_webhook(v, 're_many_' || gen_random_uuid(), v_cents, 'USD', NULL, NULL);
      v_left := v_left - v_cents; v_sums := v_sums + 1;
      SELECT sum(m.kept), count(*) FILTER (WHERE m.kept < 0 OR m.kept > m.paid) INTO v_kept, v_tickets FROM public.loyalty_order_money(v) m;
      IF v_kept > v_was OR v_kept > v_left OR v_tickets > 0 THEN RAISE EXCEPTION 'FAIL S-MANY order %: % sent back, % left, % kept, % before', i, v_cents, v_left, v_kept, v_was; END IF;
      v_was := v_kept;
    END LOOP;
    IF v_was <> 0 THEN RAISE EXCEPTION 'FAIL S-MANY order %: all sent back, % kept', i, v_was; END IF;
  END LOOP;
  PERFORM pg_temp.ok('S-MANY ' || v_sums || ' sums over sixty orders', v_sums > 120);
END $t$;

ROLLBACK;
