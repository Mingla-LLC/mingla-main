-- #5022 D1: a table order refund returns what was paid for that item.
-- MINGLA-INVARIANT: I-5022-LINE-REFUND-IS-LINE-PAID | issue #5022 | A table order gives back for a line exactly what was paid for that line, never its list price.
-- Real PostgreSQL 17, real functions, one transaction, rolled back.
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
SELECT public.t50_service();

-- A line's row in the staff read.
CREATE FUNCTION public.t50_preview(p_order uuid, p_no integer) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT l FROM jsonb_array_elements(public.issue_4490_order_sold_out(p_order, public.t50_id('owner'))->'lines') l
  WHERE l->>'orderItemId' = public.t50_line(p_order, p_no)::text OR l->>'id' = public.t50_line(p_order, p_no)::text $f$;

-- 1. The worked example: a 40.00 bill, a free 14.00 cocktail, a 26.00 meal.
SELECT public.t50_order('ex', '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"},{"item":"meal","qty":1}]');
SELECT public.t50_pay(public.t50_id('ex'));
SELECT public.t50_out(public.t50_id('ex'), 1), public.t50_out(public.t50_id('ex'), 2);
SELECT public.t50_eq((public.t50_preview(public.t50_id('ex'), 1)->>'refundPreviewMinor')::int, 0, 'A1 the preview for the free cocktail is 0');
SELECT public.t50_eq((public.t50_preview(public.t50_id('ex'), 2)->>'refundPreviewMinor')::int, 2600, 'A2 the preview for the meal is 26.00');
SELECT public.t50_eq((public.t50_resolve(public.t50_id('ex'), 1, NULL, 'ex-1-refund')->>'refundMinor')::int, 0, 'A3 refunding the free cocktail returns 0');
SELECT public.t50_eq((SELECT count(*)::int FROM public.source_refunds WHERE source_id = public.t50_id('ex')), 0, 'A4 and starts no refund of money');
SELECT public.t50_eq((public.t50_resolve(public.t50_id('ex'), 2, NULL, 'ex-2-refund')->>'refundMinor')::int, 2600, 'A5 refunding the meal returns 26.00');

-- 2. Free item, swap, refund: 0.
SELECT public.t50_order('sw', '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"},{"item":"meal","qty":1}]');
SELECT public.t50_pay(public.t50_id('sw'));
SELECT public.t50_out(public.t50_id('sw'), 1);
SELECT public.t50_eq((public.t50_preview(public.t50_id('sw'), 1)->'swapBackMinor'->>public.t50_id('soda')::text)::int, 0, 'B1 the staff read says a swap to a soda gives back 0');
SELECT public.t50_eq((public.t50_preview(public.t50_id('sw'), 1)->>'paidMinor')::int, 0, 'B2 and that 0 was paid for the line');
SELECT public.t50_eq((public.t50_resolve(public.t50_id('sw'), 1, 'soda', 'sw-1-swap')->>'refundMinor')::int, 0, 'B3 swapping the free cocktail for a soda returns 0');
SELECT public.t50_eq((SELECT discount_cents FROM public.venue_order_items WHERE id = public.t50_line(public.t50_id('sw'), 3)), 300, 'B4 the soda line is free: its saving is its price');
SELECT public.t50_out(public.t50_id('sw'), 3);
SELECT public.t50_eq((public.t50_resolve(public.t50_id('sw'), 3, NULL, 'sw-3-refund')->>'refundMinor')::int, 0, 'B5 refunding the soda after the swap returns 0');
SELECT public.t50_out(public.t50_id('sw'), 2);
SELECT public.t50_eq((public.t50_resolve(public.t50_id('sw'), 2, NULL, 'sw-2-refund')->>'refundMinor')::int, 2600, 'B6 the meal still returns 26.00');

-- 3. A part saving: paid 10.00 of 26.00. A 3.00 swap returns 7.00; a 14.00 one returns 0 and saves 4.00.
SELECT public.t50_order('pt', '[{"item":"meal","qty":1,"save":1600},{"item":"meal","qty":1,"save":1600}]', '{"sc_bps":1000}');
SELECT public.t50_pay(public.t50_id('pt'));
SELECT public.t50_out(public.t50_id('pt'), 1), public.t50_out(public.t50_id('pt'), 2);
SELECT public.t50_eq((public.t50_preview(public.t50_id('pt'), 1)->'swapBackMinor'->>public.t50_id('soda')::text)::int, 770, 'C1 preview of a 3.00 swap: 7.00 plus its service charge');
SELECT public.t50_eq((public.t50_resolve(public.t50_id('pt'), 1, 'soda', 'pt-1-swap')->>'refundMinor')::int, 770, 'C2 and that is what the swap returns');
SELECT public.t50_eq((public.t50_resolve(public.t50_id('pt'), 2, 'cocktail', 'pt-2-swap')->>'refundMinor')::int, 0, 'C3 a swap to something dearer than was paid returns 0');
SELECT public.t50_eq((SELECT discount_cents FROM public.venue_order_items WHERE id = public.t50_line(public.t50_id('pt'), 4)), 400, 'C4 the new line keeps the 4.00 that was not paid as its saving');
SELECT public.t50_out(public.t50_id('pt'), 3), public.t50_out(public.t50_id('pt'), 4);
SELECT public.t50_eq((public.t50_resolve(public.t50_id('pt'), 3, NULL, 'pt-3-refund')->>'refundMinor')::int
  + (public.t50_resolve(public.t50_id('pt'), 4, NULL, 'pt-4-refund')->>'refundMinor')::int + 770, 2200, 'C5 everything back is exactly the 22.00 paid');

-- 4. Savings only on the order: the proportional rule, as before.
SELECT public.t50_order('pr', '[{"item":"cocktail","qty":1,"save":1400},{"item":"meal","qty":1}]', '{"save_on_order_only":true}');
SELECT public.t50_pay(public.t50_id('pr'));
SELECT public.t50_out(public.t50_id('pr'), 1), public.t50_out(public.t50_id('pr'), 2);
SELECT public.t50_ok(NOT public.issue_5022_venue_savings_by_line(public.t50_id('pr')), 'D1 this order''s lines do not carry its saving');
SELECT public.t50_eq((public.t50_preview(public.t50_id('pr'), 1)->>'refundPreviewMinor')::int, 910, 'D2 its preview keeps the proportional 9.10');
SELECT public.t50_ok(jsonb_typeof(public.t50_preview(public.t50_id('pr'), 1)->'paidMinor') = 'null', 'D3 and does not claim to know what was paid for the line');
SELECT public.t50_eq((public.t50_resolve(public.t50_id('pr'), 1, NULL, 'pr-1-refund')->>'refundMinor')::int, 910, 'D4 the refund is the proportional 9.10');
SELECT public.t50_eq((public.t50_resolve(public.t50_id('pr'), 2, NULL, 'pr-2-refund')->>'refundMinor')::int, 1690, 'D5 and the two together are the 26.00 paid');

-- 5. An order part refunded under the proportional rule before this change:
-- the rest never passes what is left, and the preview says the same.
SELECT public.t50_order('old', '[{"item":"cocktail","qty":1,"save":1400},{"item":"meal","qty":1}]', '{"save_on_order_only":true}');
SELECT public.t50_pay(public.t50_id('old'));
SELECT public.t50_out(public.t50_id('old'), 1), public.t50_out(public.t50_id('old'), 2);
SELECT public.t50_resolve(public.t50_id('old'), 1, NULL, 'old-1-refund');
UPDATE public.venue_order_items SET discount_cents = 1400 WHERE id = public.t50_line(public.t50_id('old'), 1);
SELECT public.t50_eq((public.t50_preview(public.t50_id('old'), 2)->>'refundPreviewMinor')::int, 1690, 'E1 the preview is what is left');
SELECT public.t50_eq((public.t50_resolve(public.t50_id('old'), 2, NULL, 'old-2-refund')->>'refundMinor')::int, 1690, 'E2 the refund is what is left, and staff are not stuck');

-- 6. The same request twice is one refund; another key on the same line is refused.
SELECT public.t50_ok((public.t50_resolve(public.t50_id('ex'), 2, NULL, 'ex-2-refund')->>'replayed')::boolean
  AND (SELECT count(*) FROM public.source_refunds WHERE source_id = public.t50_id('ex')) = 1, 'F1 a replay gives its first answer, one refund');
SELECT public.t50_raises(format('SELECT public.t50_resolve(%L, 2, NULL, %L)', public.t50_id('ex'), 'ex-2-again'),
  'sold_out_already_resolved', 'F2 the same line cannot be refunded again');

-- 7. An unpaid check at the Till: a voided line takes its own saving with it.
CREATE FUNCTION public.t50_check(p_key text, p_lines jsonb, p_opts jsonb) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_sale public.venue_till_sales%ROWTYPE; v_order uuid; v_id uuid;
BEGIN
  v_id := (public.issue_4490_till_open(public.t50_id('venue'), public.t50_id('owner'), NULL, initcap(p_key), NULL, 't5022-open:' || p_key)->>'id')::uuid;
  SELECT * INTO v_sale FROM public.venue_till_sales WHERE id = v_id;
  v_order := public.t50_order(p_key, p_lines, p_opts || '{"path":"venue_collected","source":"staff","fulfilment":"held","use_channel":"staff"}');
  UPDATE public.venue_orders SET session_id = v_sale.session_id WHERE id = v_order;
  PERFORM public.issue_4490_till_attach_round(v_id, v_order, public.t50_id('owner'), NULL);
  INSERT INTO t50_ids VALUES (p_key || '_sale', v_id);
  RETURN v_order;
END $f$;
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'menu', true, NULL, NULL, NULL, 't5022-menu-on', true);
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'till', true, NULL, NULL, NULL, 't5022-till-on', true);
SELECT public.t50_service();
CREATE FUNCTION public.t50_void(p_key text, p_no integer) RETURNS void LANGUAGE sql AS $f$
  SELECT public.issue_4490_till_void(public.t50_id(p_key || '_sale'), NULL, public.t50_line(public.t50_id(p_key), p_no),
    public.t50_id('owner'), 'Changed mind', false, (SELECT version FROM public.venue_till_sales WHERE id = public.t50_id(p_key || '_sale'))) $f$;
SELECT public.t50_check('tv', '[{"item":"cocktail","qty":1,"save":1400},{"item":"meal","qty":1},{"item":"bread","qty":1,"save":90}]', '{"sc_bps":1000}');
SELECT public.t50_void('tv', 1);
SELECT public.t50_ok((SELECT list_subtotal_cents = 3500 AND discount_cents = 90 AND subtotal_cents = 3410 AND service_charge_cents = 341 AND total_cents = 3751
  FROM public.venue_orders WHERE id = public.t50_id('tv')), 'G1 voiding the free cocktail leaves the bill at 34.10 plus service: its saving went with it');
SELECT public.t50_void('tv', 2);
SELECT public.t50_ok((SELECT list_subtotal_cents = 900 AND discount_cents = 90 AND subtotal_cents = 810 AND total_cents = 891
  FROM public.venue_orders WHERE id = public.t50_id('tv')), 'G2 voiding the meal leaves the bread at what it costs, with its own 0.90 off');
SELECT public.t50_check('tp', '[{"item":"cocktail","qty":1,"save":1400},{"item":"meal","qty":1}]', '{"save_on_order_only":true}');
SELECT public.t50_void('tp', 1);
SELECT public.t50_ok((SELECT discount_cents = 1400 AND subtotal_cents = 1200 FROM public.venue_orders WHERE id = public.t50_id('tp')), 'G3 a saving kept only on the order still behaves as before');

-- 8. 500 random bills through the real functions: random lines, savings of
-- every size down to uneven cents, service charge, tips; lines refunded or
-- swapped (a swapped line may be swapped or refunded again) in random order.
UPDATE public.venue_orders SET fulfillment_status = 'cancelled', cancelled_at = now() WHERE venue_id = public.t50_id('venue');
SELECT setseed(0.5022);
CREATE TEMP TABLE t50_run (n integer, bills integer, steps integer, swaps integer) ON COMMIT DROP;
DO $prop$
DECLARE
  v_keys text[] := ARRAY['cocktail', 'meal', 'soda', 'bread', 'fish', 'wine', 'water'];
  v_order uuid; v_lines jsonb; v_k text; v_qty integer; v_price integer; v_o public.venue_orders%ROWTYPE; v_i record;
  v_back bigint; v_total_back bigint; v_got bigint; v_want bigint; v_paid bigint; v_swap record; v_before record; v_new record;
  v_steps integer := 0; v_swaps integer := 0; v_step integer; v_pre jsonb; v_live_paid bigint; b integer; j integer;
BEGIN
  FOR b IN 1..500 LOOP
    v_lines := '[]'::jsonb;
    FOR j IN 1..(1 + floor(random() * 4)::int) LOOP
      v_k := v_keys[1 + floor(random() * 7)::int]; v_qty := 1 + floor(random() * 3)::int;
      SELECT price_cents INTO v_price FROM public.menu_items WHERE id = public.t50_id(v_k);
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('item', v_k, 'qty', v_qty, 'save',
        CASE floor(random() * 4)::int WHEN 0 THEN 0 WHEN 1 THEN v_price * v_qty ELSE floor(random() * (v_price * v_qty + 1))::int END));
    END LOOP;
    v_order := public.t50_order('rnd' || b, v_lines, jsonb_build_object('sc_bps', (ARRAY[0, 750, 1000, 1250, 1333])[1 + floor(random() * 5)::int],
      'tip', floor(random() * 700)::int));
    SELECT * INTO v_o FROM public.venue_orders WHERE id = v_order;
    IF v_o.total_cents = 0 THEN DELETE FROM public.venue_orders WHERE id = v_order; CONTINUE; END IF;
    PERFORM public.t50_pay(v_order);
    IF NOT public.issue_5022_venue_savings_by_line(v_order) THEN RAISE EXCEPTION 'T5022 FAIL: H bill % is not by line', b; END IF;
    v_total_back := 0; v_step := 0;
    LOOP
      SELECT i.*, i.line_total_cents - i.discount_cents AS paid INTO v_i FROM public.venue_order_items i
      WHERE i.venue_order_id = v_order AND i.prep_state <> 'voided' ORDER BY random() LIMIT 1;
      EXIT WHEN NOT FOUND;
      v_step := v_step + 1; v_steps := v_steps + 1;
      UPDATE public.venue_order_items SET sold_out_at = now() WHERE id = v_i.id;
      v_pre := public.t50_preview(v_order, v_i.line_no);
      SELECT NULL::uuid AS id, 0 AS price_cents, NULL::text AS k INTO v_swap;
      IF random() < 0.45 AND v_step < 9 THEN
        SELECT m.id, m.price_cents, t.k INTO v_swap FROM public.menu_items m JOIN t50_ids t ON t.v = m.id
        WHERE m.brand_id = v_o.brand_id AND m.id <> v_i.menu_item_id AND m.price_cents * v_i.quantity <= v_i.line_total_cents
        ORDER BY random() LIMIT 1;
      END IF;
      v_got := (public.t50_resolve(v_order, v_i.line_no, v_swap.k, 'rnd-' || b || '-' || v_step)->>'refundMinor')::bigint;
      IF v_swap.id IS NULL THEN
        v_want := (v_pre->>'refundPreviewMinor')::bigint; v_paid := v_i.paid;
      ELSE
        v_swaps := v_swaps + 1;
        v_want := (v_pre->'swapBackMinor'->>v_swap.id::text)::bigint;
        v_paid := GREATEST(v_i.paid - v_swap.price_cents * v_i.quantity, 0);
        SELECT * INTO v_new FROM public.venue_order_items WHERE swapped_from_item_id = v_i.id;
        IF v_new.line_total_cents - v_new.discount_cents <> LEAST(v_i.paid, v_new.line_total_cents) THEN
          RAISE EXCEPTION 'T5022 FAIL: H bill % a swapped line says % paid', b, v_new.line_total_cents - v_new.discount_cents;
        END IF;
      END IF;
      v_total_back := v_total_back + v_got;
      -- Preview = refund; never negative; the item part is exactly what was
      -- paid, and the service charge share is within one minor unit of it.
      IF v_got IS DISTINCT FROM v_want OR v_got < v_paid OR v_total_back > v_o.subtotal_cents + v_o.service_charge_cents
         OR abs((v_got - v_paid) - v_o.service_charge_cents::numeric * v_paid / GREATEST(v_o.subtotal_cents, 1)) > 1 THEN
        RAISE EXCEPTION 'T5022 FAIL: H bill % step %: got % want % paid % so far % of %', b, v_step, v_got, v_want, v_paid, v_total_back,
          v_o.subtotal_cents + v_o.service_charge_cents;
      END IF;
      -- What is still on the bill plus what came back is what was paid.
      SELECT COALESCE(sum(line_total_cents - discount_cents), 0) INTO v_live_paid FROM public.venue_order_items
      WHERE venue_order_id = v_order AND prep_state <> 'voided';
      SELECT COALESCE(sum(buyer_refund_requested_cents), 0) INTO v_back FROM public.source_refunds WHERE source_id = v_order;
      IF v_back <> v_total_back THEN RAISE EXCEPTION 'T5022 FAIL: H bill % refund rows say % not %', b, v_back, v_total_back; END IF;
      IF v_total_back <> (v_o.subtotal_cents - v_live_paid) + floor(v_o.service_charge_cents::numeric * (v_o.subtotal_cents - v_live_paid)
           / GREATEST(v_o.subtotal_cents, 1) + 0.5) THEN
        RAISE EXCEPTION 'T5022 FAIL: H bill % drifted: back % live %', b, v_total_back, v_live_paid;
      END IF;
      EXIT WHEN random() < 0.08;
    END LOOP;
    SELECT count(*) INTO v_live_paid FROM public.venue_order_items WHERE venue_order_id = v_order AND prep_state <> 'voided';
    IF v_live_paid = 0 AND v_total_back <> v_o.subtotal_cents + v_o.service_charge_cents THEN
      RAISE EXCEPTION 'T5022 FAIL: H bill % all lines back is %, paid %', b, v_total_back, v_o.subtotal_cents + v_o.service_charge_cents;
    END IF;
    -- Then the rest of the order: exactly the total, once.
    PERFORM public.pg_venue_order_mint_refund(v_order, 'venue_order_venue_approved', 'brand_staff', public.t50_id('owner'), 'rest');
    SELECT sum(buyer_refund_requested_cents) AS sum INTO v_before FROM public.source_refunds WHERE source_id = v_order;
    IF v_before.sum IS DISTINCT FROM v_o.total_cents::bigint THEN
      RAISE EXCEPTION 'T5022 FAIL: H bill % refunded in full is %, total %', b, v_before.sum, v_o.total_cents;
    END IF;
    -- Done: its pickup code is free for the next bill.
    UPDATE public.venue_orders SET fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = v_order;
  END LOOP;
  INSERT INTO t50_run VALUES (1, 500, v_steps, v_swaps);
END $prop$;
SELECT public.t50_ok(steps > 750 AND swaps > 200, format('H %s random bills, %s line refunds and swaps (%s swaps): preview = refund, never more than paid, never negative, all back = paid', bills, steps, swaps)) FROM t50_run;

-- 8b. Extras on a discounted line are part of what was paid for it: two meals
-- at 26.00 with 1.50 of extras each, 5.20 off, is 49.80; two sodas are 6.00.
SELECT public.t50_order('ex2', '[{"item":"meal","qty":2,"save":520},{"item":"meal","qty":2,"save":520}]');
UPDATE public.venue_order_items SET modifiers_total_cents = 150, line_total_cents = line_total_cents + 300 WHERE venue_order_id = public.t50_id('ex2');
UPDATE public.venue_orders SET list_subtotal_cents = 11000, subtotal_cents = 9960, buyer_subtotal_cents = 9960, total_cents = 9960, mingla_fee_cents = round(9960 * effective_take_rate_bps / 10000.0) WHERE id = public.t50_id('ex2');
SELECT public.t50_pay(public.t50_id('ex2'));
SELECT public.t50_out(public.t50_id('ex2'), 1), public.t50_out(public.t50_id('ex2'), 2);
SELECT public.t50_eq((public.t50_resolve(public.t50_id('ex2'), 1, NULL, 'ex2-1-refund')->>'refundMinor')::int, 4980, 'H9 refunded with its extras: 49.80');
SELECT public.t50_eq((public.t50_resolve(public.t50_id('ex2'), 2, 'soda', 'ex2-2-swap')->>'refundMinor')::int, 4380, 'H10 swapped for sodas: 43.80 back');

-- 9. Nobody but the server reaches the helpers.
SELECT public.t50_ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) r, pg_proc p
  WHERE p.proname IN ('issue_5022_venue_savings_by_line', 'issue_5022_sold_out_give_back')
    AND has_function_privilege(r, p.oid, 'EXECUTE')), 'I1 the new helpers are server only');
ROLLBACK;
