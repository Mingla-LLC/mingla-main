-- #5022 D3: a free guest order and a staff pad order take their stock once.
-- MINGLA-INVARIANT: I-5022-FREE-ORDER-TAKES-STOCK | issue #5022 | A free or staff order takes its stock once, or is refused.
-- MINGLA-INVARIANT: I-5022-CANCELLED-ORDER-STOCK-RETURNS | issue #5022 | An order cancelled before the kitchen starts gives its stock back exactly once.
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

-- The longest request key a guest can send is still given up.
SELECT public.t50_order(repeat('k', 230), '[{"item":"cocktail","qty":9,"save":12600,"discount":"d_free"}]');
SELECT public.t50_eq(public.t50_take(repeat('k', 230))->>'reason', 'item_sold_out', 'B8 a very long request key: refused in the same way');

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

-- ── Cancelled before the kitchen starts: the stock comes back once ──
SELECT public.t50_set('cocktail', 10), public.t50_set('bread', 10);
CREATE FUNCTION public.t50_counts() RETURNS text LANGUAGE sql AS $f$ SELECT public.t50_left('cocktail') || ' ' || public.t50_left('bread') $f$;
CREATE FUNCTION public.t50_guest_cancel(p_order text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.pg_venue_order_guest_action(public.t50_id(p_order), NULL, 'cancel', NULL, public.t50_id('buyer')) $f$;
CREATE FUNCTION public.t50_host(p_order text, p_to text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_as(public.t50_id('owner'));
  PERFORM public.biz_venue_order_transition(public.t50_id(p_order), p_to, NULL);
  PERFORM public.t50_service();
END $f$;
-- The guest, a free order and a paid one.
SELECT public.t50_order('ga', '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"},{"item":"bread","qty":2,"save":1800,"discount":"d_free"}]', '{"user":"50220000-0000-4000-8000-000000000004"}');
SELECT public.t50_take('ga');
SELECT public.t50_eq(public.t50_counts(), '9 8', 'F1 a free order takes 1 and 2');
SELECT public.t50_guest_cancel('ga');
SELECT public.t50_eq(public.t50_counts(), '10 10', 'F2 the guest cancels it: both are back');
SELECT public.t50_eq((public.t50_guest_cancel('ga')->>'replayed')::boolean, true, 'F3a a second tap');
UPDATE public.venue_orders SET fulfillment_status = 'cancelled' WHERE id = public.t50_id('ga');
SELECT public.t50_eq(public.t50_counts(), '10 10', 'F3 gives nothing back twice');
SELECT public.t50_eq((public.t50_take('ga')->>'ok')::boolean, true, 'F4a the create call repeated after the cancel');
SELECT public.t50_ok(public.t50_counts() = '10 10' AND public.t50_state('ga') = 'paid cancelled', 'F4 takes nothing again and changes nothing');
SELECT public.t50_order('gb', '[{"item":"cocktail","qty":3}]', '{"user":"50220000-0000-4000-8000-000000000004"}');
SELECT public.t50_pay(public.t50_id('gb'));
SELECT public.t50_eq(public.t50_counts(), '7 10', 'F5 a paid order takes 3 when it is paid');
SELECT public.t50_guest_cancel('gb');
SELECT public.t50_eq(public.t50_counts(), '10 10', 'F6 cancelled and refunded: back');
SELECT public.t50_order('gc', '[{"item":"cocktail","qty":3}]', '{"user":"50220000-0000-4000-8000-000000000004"}');
SELECT public.t50_guest_cancel('gc');
SELECT public.t50_eq(public.t50_counts(), '10 10', 'F7 an order never paid took nothing and gives nothing');
-- The host, before and after the kitchen starts.
SELECT public.t50_order('ha', '[{"item":"cocktail","qty":2}]'), public.t50_order('hb', '[{"item":"cocktail","qty":2}]'), public.t50_order('hc', '[{"item":"cocktail","qty":1}]');
SELECT public.t50_pay(public.t50_id('ha')), public.t50_pay(public.t50_id('hb')), public.t50_pay(public.t50_id('hc'));
SELECT public.t50_host('ha', 'cancelled');
SELECT public.t50_eq(public.t50_counts(), '7 10', 'G1 the host cancels a new order: its 2 are back');
SELECT public.t50_host('hb', 'acknowledged'), public.t50_host('hb', 'cancelled');
SELECT public.t50_eq(public.t50_counts(), '9 10', 'G2 accepted but not started: back too');
SELECT public.t50_host('hc', 'acknowledged'), public.t50_host('hc', 'in_progress'), public.t50_host('hc', 'cancelled');
SELECT public.t50_eq(public.t50_counts(), '9 10', 'G3 being made: the count stays');
SELECT public.t50_order('hd', '[{"item":"cocktail","qty":1},{"item":"bread","qty":1}]');
SELECT public.t50_pay(public.t50_id('hd'));
UPDATE public.venue_order_items SET prep_state = 'fired', fired_at = now() WHERE venue_order_id = public.t50_id('hd') AND line_no = 1;
SELECT public.t50_host('hd', 'cancelled');
SELECT public.t50_eq(public.t50_counts(), '8 10', 'G4 a line a screen already fired stays taken');
-- A staff pad round, cancelled where a round is cancelled: at the Till.
CREATE FUNCTION public.t50_void(p_order text, p_restock boolean) RETURNS void LANGUAGE sql AS $f$
  SELECT public.issue_4490_till_void(l.sale_id, l.id, NULL, public.t50_id('owner'), 'Changed mind', p_restock, s.version)
  FROM public.venue_till_lines l JOIN public.venue_till_sales s ON s.id = l.sale_id WHERE l.venue_order_id = public.t50_id(p_order) $f$;
SELECT public.t50_order('pa', '[{"item":"cocktail","qty":2}]', '{"path":"venue_collected","source":"staff"}'), public.t50_order('pb', '[{"item":"cocktail","qty":2}]', '{"path":"venue_collected","source":"staff"}');
SELECT public.t50_take('pa'), public.t50_take('pb');
SELECT public.t50_eq(public.t50_counts(), '4 10', 'H1 two pad rounds of 2');
SELECT public.t50_void('pa', true);
SELECT public.t50_eq(public.t50_counts(), '6 10', 'H2 voided with "put it back": 2 back, not 4');
SELECT public.t50_void('pb', false);
SELECT public.t50_eq(public.t50_counts(), '6 10', 'H3 voided without it: the choice stands');
-- With no Till, the pad order is cancelled from the order list.
SELECT public.t50_order('pc', '[{"item":"cocktail","qty":2}]', '{"path":"venue_collected","source":"staff"}');
SELECT public.t50_take('pc');
UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'VENUE_TILL';
SELECT public.t50_host('pc', 'cancelled');
SELECT public.t50_eq(public.t50_counts(), '6 10', 'H4 cancelled from the order list: back');
-- Refused for too little stock: nothing was taken, nothing comes back.
SELECT public.t50_order('ra', '[{"item":"bread","qty":1,"save":900},{"item":"cocktail","qty":7,"save":9800}]');
SELECT public.t50_eq((public.t50_take('ra')->>'ok')::boolean, false, 'J1 7 asked, 6 left: refused');
SELECT public.t50_eq(public.t50_counts(), '6 10', 'J2 the counts are as they were');
-- A line that ran short when it was paid gives back only what it got.
SELECT public.t50_order('sa', '[{"item":"cocktail","qty":8}]');
SELECT public.t50_pay(public.t50_id('sa'));
SELECT public.t50_eq(public.t50_counts(), '0 10', 'J3 paid for 8 with 6 left');
SELECT public.t50_host('sa', 'cancelled');
SELECT public.t50_eq(public.t50_counts(), '6 10', 'J4 cancelled: 6 back, not 8');
ROLLBACK;
