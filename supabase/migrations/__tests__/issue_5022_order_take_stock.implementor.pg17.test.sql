-- #5022 D3: a free guest order and a staff pad order take their stock once.
-- MINGLA-INVARIANT: I-5022-FREE-ORDER-TAKES-STOCK | issue #5022 | A free or staff order takes its stock once, or is refused.
-- Real PostgreSQL 17, real functions, one transaction, rolled back.
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'menu', true, NULL, NULL, NULL, 't5022-menu-on', true);
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'till', true, NULL, NULL, NULL, 't5022-till-on', true);
SELECT public.t50_service();
CREATE FUNCTION public.t50_left(p_item text) RETURNS integer LANGUAGE sql AS $f$ SELECT stock_count FROM public.menu_items WHERE id = public.t50_id(p_item) $f$;
CREATE FUNCTION public.t50_set(p_item text, p_count integer) RETURNS void LANGUAGE sql AS $f$
  SELECT public.issue_4490_stock_set(public.t50_id(p_item), p_count, NULL, public.t50_id('owner'), NULL) $f$;
CREATE FUNCTION public.t50_take(p_order text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT public.issue_5022_order_take_stock(public.t50_id(p_order)) $f$;
CREATE FUNCTION public.t50_state(p_order text) RETURNS text LANGUAGE sql AS $f$
  SELECT payment_status || ' ' || fulfillment_status FROM public.venue_orders WHERE id = public.t50_id(p_order) $f$;

SELECT public.t50_set('cocktail', 3);
SELECT public.t50_order('a', '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"},{"item":"soda","qty":1,"save":300,"discount":"d_free"}]');
SELECT public.t50_eq(public.t50_take('a'), '{"ok":true,"replayed":false}'::jsonb, 'A1 3 left, a free order of 1');
SELECT public.t50_eq(public.t50_left('cocktail'), 2, 'A2 2 left');
SELECT public.t50_ok(public.t50_state('a') = 'paid placed' AND (SELECT confirmed_at IS NOT NULL FROM public.venue_orders WHERE id = public.t50_id('a')), 'A3 the free order is complete');
SELECT public.t50_eq((SELECT status FROM public.discount_uses WHERE checkout_ref_id = public.t50_id('a')), 'consumed', 'A4 and its discount is used');
SELECT public.t50_eq(public.t50_take('a'), '{"ok":true,"replayed":true}'::jsonb, 'A5 the same request again');
SELECT public.t50_eq(public.t50_left('cocktail'), 2, 'A6 still 2 left');
-- An item that starts being counted later is not taken by a late repeat.
SELECT public.t50_set('soda', 5);
SELECT public.t50_take('a');
SELECT public.t50_eq(public.t50_left('soda'), 5, 'A7 a repeat after the soda is counted takes nothing: once is per order');

-- Too few: all or nothing.
SELECT public.t50_order('b', '[{"item":"soda","qty":2,"save":600,"discount":"d_free"},{"item":"cocktail","qty":3,"save":4200,"discount":"d_free"}]', '{"user":"50220000-0000-4000-8000-000000000004"}');
SELECT public.t50_eq((SELECT jsonb_build_object('ok', r->'ok', 'reason', r->'reason', 'itemName', r->'itemName', 'left', r->'left') FROM public.t50_take('b') r),
  '{"ok":false,"reason":"item_sold_out","itemName":"Cocktail","left":2}'::jsonb, 'B1 3 asked, 2 left: refused, with the item and the count');
SELECT public.t50_ok(public.t50_left('cocktail') = 2 AND public.t50_left('soda') = 5, 'B2 no line of it took stock');
SELECT public.t50_eq(public.t50_state('b'), 'cancelled cancelled', 'B3 the order is cancelled, never paid');
SELECT public.t50_eq((SELECT status FROM public.discount_uses WHERE checkout_ref_id = public.t50_id('b')), 'released', 'B4 its discount is free again');
SELECT public.t50_ok((SELECT idempotency_key <> 't5022:b' FROM public.venue_orders WHERE id = public.t50_id('b')), 'B5 its request key is given up');
SELECT public.t50_ok(public.t50_take('b') @> '{"ok":false,"replayed":true,"reason":"item_sold_out","left":2}', 'B6 a repeat gets the same refusal');
SELECT public.t50_eq((SELECT count(*)::int FROM public.notification_outbox WHERE payload->>'venue_order_id' = public.t50_id('b')::text), 0, 'B7 the guest is not told an order was cancelled');

-- The staff pad.
SELECT public.t50_order('c', '[{"item":"cocktail","qty":2}]', '{"path":"venue_collected","source":"staff"}');
SELECT public.t50_eq(public.t50_take('c'), '{"ok":true,"replayed":false}'::jsonb, 'C1 a pad order of the last 2');
SELECT public.t50_ok(public.t50_left('cocktail') = 0 AND public.t50_state('c') = 'pending placed', 'C2 none left; the order still waits for payment');
SELECT public.t50_take('c');
SELECT public.t50_eq(public.t50_left('cocktail'), 0, 'C3 a repeat takes nothing');
SELECT public.t50_order('d', '[{"item":"cocktail","qty":1,"save":280,"discount":"d_auto"}]', '{"path":"venue_collected","source":"staff","use_channel":"staff"}');
SELECT public.t50_eq((public.t50_take('d')->>'ok')::boolean, false, 'C4a the next pad order is refused');
SELECT public.t50_ok( public.t50_state('d') = 'cancelled cancelled'
  AND (SELECT status FROM public.discount_uses WHERE checkout_ref_id = public.t50_id('d')) = 'released', 'C4 cancelled, and its discount is back');
SELECT public.t50_ok((SELECT s.total_due_minor = 0 AND l.state = 'voided' FROM public.venue_till_sales s JOIN public.venue_till_lines l ON l.sale_id = s.id
  WHERE l.venue_order_id = public.t50_id('d')), 'C5 and the check it opened owes nothing');

-- What it must not touch.
SELECT public.t50_order('e', '[{"item":"soda","qty":1}]');
SELECT public.t50_raises(format('SELECT public.issue_5022_order_take_stock(%L)', public.t50_id('e')), 'order_stock_not_taken_here', 'D1 an order that costs money is refused here: it takes stock when paid');
SELECT public.t50_eq(public.t50_state('e'), 'pending placed', 'D2 and is not marked paid');
SELECT public.t50_order('f', '[{"item":"soda","qty":1,"save":300}]', '{"status":"paid"}');
SELECT public.t50_eq(public.t50_take('f'), '{"ok":true,"replayed":true}'::jsonb, 'D3 a free order the older server already completed');
SELECT public.t50_eq(public.t50_left('soda'), 5, 'D4 takes nothing late');
SELECT public.t50_order('g', '[{"item":"soda","qty":1,"save":300}]');
CREATE TEMP TABLE t50_kept ON COMMIT DROP AS SELECT * FROM public.venue_order_items WHERE venue_order_id = public.t50_id('g');
DELETE FROM public.venue_order_items WHERE venue_order_id = public.t50_id('g');
SELECT public.t50_ok(public.t50_take('g') @> '{"ok":false,"reason":"order_not_ready"}' AND public.t50_state('g') = 'pending placed', 'D5 an order whose lines are still being written is left alone');
INSERT INTO public.venue_order_items SELECT * FROM t50_kept;
SELECT public.t50_take('g');
SELECT public.t50_ok( public.t50_state('g') = 'paid placed' AND public.t50_left('soda') = 4, 'D6 and finished once they are there');
SELECT public.t50_ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) r
  WHERE has_function_privilege(r, 'public.issue_5022_order_take_stock(uuid)', 'EXECUTE')), 'E1 server only');
ROLLBACK;
