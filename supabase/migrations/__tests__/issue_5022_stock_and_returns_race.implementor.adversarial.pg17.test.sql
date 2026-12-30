-- #5022 D2/D3 under two, and up to nine, real sessions at once.
-- MINGLA-INVARIANT: I-5022-STOCK-ORDERS-NEVER-DEADLOCK | issue #5022 | Orders and payments taking the same item at once are each served or told it is sold out
-- Real PostgreSQL 17 through dblink. The data has to be committed for the
-- second session to see it, so this suite removes everything it made.
\set ON_ERROR_STOP on
\getenv issue5022_dblink_password PGPASSWORD
SET issue_5022.dblink_password TO :'issue5022_dblink_password';
CREATE EXTENSION IF NOT EXISTS dblink;
CREATE TEMP TABLE t50_flags AS SELECT flag_key, is_enabled FROM public.feature_flags;

BEGIN;
\ir issue_5022_money.fixture.sql
-- Tabs opened as staff open them, which writes each one a Till row even with
-- the Till off. pa and pb are closed by phone before the Till is on, their bill
-- not sent yet; pc and pd stay open.
SELECT public.t50_order(k, '[{"item":"meal","qty":1}]', '{"path":"venue_collected","source":"staff","use_channel":"staff"}')
FROM unnest(ARRAY['pa1', 'pa2', 'pa_bill', 'pb1', 'pb2', 'pb_bill', 'pc1', 'pc2', 'pd1', 'pd2', 'pe1', 'pf1', 'pg1', 'ph1', 'ph2', 'ph_bill']) k;
UPDATE public.venue_orders o SET session_id = f.session_id FROM t50_ids i, public.venue_orders f
WHERE o.id = i.v AND i.k IN ('pa2', 'pa_bill', 'pb2', 'pb_bill', 'pc2', 'pd2', 'ph2', 'ph_bill') AND f.id = public.t50_id(left(i.k, 2) || '1');
UPDATE public.venue_orders SET subtotal_cents = 5200, list_subtotal_cents = NULL, buyer_subtotal_cents = 5200, total_cents = 5200,
  metadata = '{"tab_settlement":true}' WHERE id IN (public.t50_id('pa_bill'), public.t50_id('pb_bill'), public.t50_id('ph_bill'));
INSERT INTO t50_ids SELECT left(i.k, 2) || '_tab', o.session_id FROM t50_ids i JOIN public.venue_orders o ON o.id = i.v WHERE i.k IN ('pa1', 'pb1', 'pc1', 'pd1', 'pe1', 'pf1', 'pg1', 'ph1');
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.biz_venue_tab_open(public.t50_id(k)) FROM unnest(ARRAY['pa_tab', 'pb_tab', 'pc_tab', 'pd_tab', 'pe_tab', 'pf_tab', 'pg_tab', 'ph_tab']) k;
SELECT public.biz_venue_tab_close(public.t50_id(k), 'bill_to_phone') FROM unnest(ARRAY['pa_tab', 'pb_tab', 'ph_tab']) k;
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'menu', true, NULL, NULL, NULL, 't5022-menu-on', true);
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'till', true, NULL, NULL, NULL, 't5022-till-on', true);
SELECT public.t50_service();
SELECT public.issue_4490_stock_set(public.t50_id('cocktail'), 1, NULL, public.t50_id('owner'), NULL);
SELECT public.issue_4490_stock_set(public.t50_id('soda'), 3, NULL, public.t50_id('owner'), NULL);
SELECT public.t50_order('x', '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"}]');
SELECT public.t50_order('y', '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"}]');
SELECT public.t50_order('z', '[{"item":"soda","qty":1,"save":300,"discount":"d_free"}]');
SELECT public.t50_order('w', '[{"item":"meal","qty":1,"save":260,"discount":"d_code"},{"item":"bread","qty":1,"save":90,"discount":"d_code"}]');
SELECT public.t50_pay(public.t50_id('w'));
-- Two paid rounds of one tab and the bill that paid them; tb1 has the lower id.
SELECT public.t50_order(k, '[{"item":"meal","qty":1,"save":520,"discount":"d_auto"}]', '{"path":"venue_collected","source":"staff","use_channel":"staff","status":"paid"}')
FROM unnest(ARRAY['tb1', 'tb2']) k;
SELECT public.t50_order('tbill', '[{"item":"meal","qty":1}]');
UPDATE public.venue_orders SET session_id = (SELECT session_id FROM public.venue_orders WHERE id = public.t50_id('tb1')),
  metadata = CASE WHEN id = public.t50_id('tbill') THEN '{"tab_settlement":"true"}'::jsonb ELSE jsonb_build_object('settled_by_venue_order_id', public.t50_id('tbill')) END
WHERE id IN (public.t50_id('tb1'), public.t50_id('tb2'), public.t50_id('tbill'));
UPDATE public.venue_orders SET fulfillment_status = 'payment_only', payment_status = 'paid', confirmed_at = now() WHERE id = public.t50_id('tbill');
UPDATE t50_ids t SET v = x.v FROM (SELECT 'tb' || row_number() OVER (ORDER BY v) AS k, v FROM t50_ids WHERE k IN ('tb1', 'tb2')) x WHERE t.k = x.k;
CREATE FUNCTION public.t50_race_send(p_tab uuid, p_bill uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_3645_tab_send_bill(p_tab, p_bill, '{"money_path":"mingla","provider":"stripe","stripe_account_id":"acct_t5022","currency":"USD","subtotal_cents":5200,"service_charge_cents":0,"tip_cents":0,"buyer_subtotal_cents":5200,"total_cents":5200,"buyer_name":"Ada","buyer_email":"ada@example.com","buyer_phone_e164":"+15550001111"}') $f$;
CREATE FUNCTION public.t50_race_cancel(p_order uuid, p_user uuid) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  PERFORM public.biz_venue_order_transition(p_order, 'cancelled', NULL);
  RETURN 'cancelled';
EXCEPTION WHEN raise_exception THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION public.t50_race_till_off(p_venue uuid, p_user uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_as(p_user);
  PERFORM public.issue_4490_set_venue_feature(p_venue, 'till', false, NULL, NULL, NULL, 't5022-till-off', true);
  PERFORM public.t50_service();
END $f$;
CREATE FUNCTION public.t50_race_close(p_tab uuid, p_user uuid) RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  RETURN public.biz_venue_tab_close(p_tab, 'bill_to_phone');
EXCEPTION WHEN raise_exception THEN RETURN to_jsonb(SQLERRM);
END $f$;
-- ph: its bill went out with the Till off and failed, and it has no Till row.
SELECT public.t50_race_send(public.t50_id('ph_tab'), public.t50_id('ph_bill'));
UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now() WHERE id = public.t50_id('ph_bill');
DELETE FROM public.venue_till_lines WHERE sale_id IN (SELECT id FROM public.venue_till_sales WHERE session_id = public.t50_id('ph_tab'));
DELETE FROM public.venue_till_sales WHERE session_id = public.t50_id('ph_tab');
INSERT INTO t50_ids SELECT k, gen_random_uuid() FROM unnest(ARRAY['pe2', 'pf2', 'pg2']) k;
-- Part 9: a sitting and an order id for each of 15 orders (3, 4 and 8 at once),
-- and a paid guest order for each of the three races and for part 10.
INSERT INTO t50_ids SELECT 'n' || n || '_' || i || x, gen_random_uuid() FROM unnest(ARRAY[3, 4, 8]) n, generate_series(1, n) i, unnest(ARRAY['', '_tab']) x;
INSERT INTO public.venue_order_sessions (id, brand_id, venue_id, currency)
SELECT i.v, s.brand_id, s.venue_id, s.currency FROM t50_ids i, public.venue_order_sessions s
WHERE i.k ~ '^n\d_\d_tab$' AND s.id = public.t50_id('pe_tab');
SELECT public.t50_order(k, '[{"item":"cocktail","qty":1}]') FROM unnest(ARRAY['n3_paid', 'n4_paid', 'n8_paid', 'late_paid']) k;
CREATE TABLE public.t50_race_ids AS SELECT * FROM t50_ids;
CREATE FUNCTION public.t50_race_add(p_id uuid, p_tab uuid, p_item uuid, p_qty integer) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.t50_add(p_id, p_tab, p_item, p_qty) $f$;
-- An order, or the payment of one, that says so when it is stopped by a deadlock.
CREATE FUNCTION public.t50_race_take(p_id uuid, p_tab uuid, p_item uuid) RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  RETURN CASE WHEN p_tab IS NULL THEN public.t50_pay(p_id) ELSE public.t50_add(p_id, p_tab, p_item, 1) END;
EXCEPTION WHEN deadlock_detected THEN RETURN '{"reason":"deadlock"}';
END $f$;
-- The Till is off by then, so the count is set as the stock functions set it.
CREATE FUNCTION public.t50_race_stock(p_item uuid, p_count integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('mingla.issue_4490_stock', p_item::text, true);
  UPDATE public.menu_items SET stock_count = p_count, stock_out_at = NULL WHERE id = p_item;
END $f$;
CREATE FUNCTION public.t50_race_drop_item(p_item uuid, p_new_id uuid) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  IF p_new_id IS NULL THEN DELETE FROM public.menu_items WHERE id = p_item;
  ELSE UPDATE public.menu_items SET id = p_new_id WHERE id = p_item; END IF;
  RETURN 'done';
EXCEPTION WHEN foreign_key_violation THEN RETURN 'refused';
END $f$;
COMMIT;

DO $race$
DECLARE
  v_conn text := format('dbname=%L user=%L password=%L host=%L port=%L', current_database(), current_user,
    current_setting('issue_5022.dblink_password'), host(inet_server_addr()), current_setting('port'));
  v_id jsonb := (SELECT jsonb_object_agg(k, v) FROM public.t50_race_ids);
  v_a jsonb; v_b jsonb;
  v_n integer; v_left integer; v_i integer; v_got jsonb; v_drop uuid;
BEGIN
  PERFORM dblink_connect('t50_a', v_conn);
  PERFORM dblink_connect('t50_b', v_conn);

  -- 1. Two free orders for the last cocktail.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.issue_5022_order_take_stock(%L)', v_id->>'x')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT public.issue_5022_order_take_stock(%L)', v_id->>'y'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R1 the second order waits for the first');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok((v_a->>'ok')::boolean AND NOT (v_b->>'ok')::boolean AND v_b->>'reason' = 'item_sold_out', 'R2 one gets the last one, the other is refused');
  PERFORM public.t50_ok((SELECT stock_count FROM public.menu_items WHERE id = (v_id->>'cocktail')::uuid) = 0
    AND (SELECT string_agg(payment_status, ',' ORDER BY payment_status) FROM public.venue_orders WHERE id IN ((v_id->>'x')::uuid, (v_id->>'y')::uuid)) = 'cancelled,paid',
    'R3 none left, never below zero; one order stands');

  -- 2. The same free order asked twice at once.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.issue_5022_order_take_stock(%L)', v_id->>'z')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT public.issue_5022_order_take_stock(%L)', v_id->>'z'));
  PERFORM pg_sleep(0.3);
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok(v_a = '{"ok":true,"replayed":false}' AND v_b = '{"ok":true,"replayed":true}'
    AND (SELECT stock_count FROM public.menu_items WHERE id = (v_id->>'soda')::uuid) = 2, 'R4 a double tap takes 1 of 3, once');

  -- 3. Two items of one order given back at the same moment.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  PERFORM dblink_exec('t50_a', format('UPDATE public.venue_order_items SET prep_state = ''voided'', voided_at = now() WHERE venue_order_id = %L AND line_no = 1', v_id->>'w'));
  PERFORM dblink_send_query('t50_b', format('UPDATE public.venue_order_items SET prep_state = ''voided'', voided_at = now() WHERE venue_order_id = %L AND line_no = 2', v_id->>'w'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R5 the second waits for the first');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  PERFORM * FROM dblink_get_result('t50_b') t(r text);
  PERFORM * FROM dblink_get_result('t50_b') t(r text);
  PERFORM public.t50_ok((SELECT returned_units = 2 AND returned_at IS NOT NULL FROM public.discount_uses WHERE checkout_ref_id = (v_id->>'w')::uuid),
    'R6 both are counted: 2 of 2 back');

  -- 4. Two rounds cancelled, the later one first, while their bill is refunded.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  PERFORM dblink_exec('t50_a', format('UPDATE public.venue_orders SET fulfillment_status = ''cancelled'', cancelled_at = now() WHERE id = %L', v_id->>'tb2'));
  PERFORM dblink_send_query('t50_b', format('UPDATE public.venue_orders SET payment_status = ''refunded'', refunded_amount_cents = total_cents WHERE id = %L', v_id->>'tbill'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R7 the refund waits for the cancel');
  PERFORM dblink_exec('t50_a', format('UPDATE public.venue_orders SET fulfillment_status = ''cancelled'', cancelled_at = now() WHERE id = %L', v_id->>'tb1'));
  PERFORM dblink_exec('t50_a', 'COMMIT');
  PERFORM * FROM dblink_get_result('t50_b') t(r text);
  PERFORM * FROM dblink_get_result('t50_b') t(r text);
  PERFORM public.t50_ok((SELECT payment_status = 'refunded' FROM public.venue_orders WHERE id = (v_id->>'tbill')::uuid)
    AND (SELECT count(*) = 2 AND bool_and(returned_units = units AND returned_at IS NOT NULL) FROM public.discount_uses
         WHERE checkout_ref_id IN ((v_id->>'tb1')::uuid, (v_id->>'tb2')::uuid)), 'R8 both finish, and each use is back once');

  -- 5. While the Till is on no phone bill can be asked for, and a round on an
  -- open check is not cancelled from the queue. With it off, the Till row that
  -- opening a tab writes must not let a cancel and a bill pass each other.
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_race_close(%L, %L)', v_id->>'pc_tab', v_id->>'owner')) t(r jsonb);
  PERFORM public.t50_ok(v_a = '"tab_on_till"', 'R9 with the Till on, the tab has no phone bill');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT to_jsonb(public.t50_race_cancel(%L, %L))', v_id->>'pa2', v_id->>'owner')) t(r jsonb);
  PERFORM public.t50_ok(v_a = '"transition_not_allowed: order_on_open_check"', 'R10 nor is a round on a check cancelled from the queue');
  -- Without a Till row the cancel is allowed, and must not cross the late payment.
  PERFORM public.t50_ok(public.issue_4490_till_enabled((v_id->>'venue')::uuid)
    AND NOT EXISTS (SELECT 1 FROM public.venue_till_sales WHERE session_id = (v_id->>'ph_tab')::uuid), 'R10b the Till is on, this tab has no Till row');
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT to_jsonb(public.t50_race_cancel(%L, %L))', v_id->>'ph2', v_id->>'owner')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT public.t50_pay(%L)', v_id->>'ph_bill'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R10c the payment of its failed bill waits for the cancel');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok(v_a = '"cancelled"' AND v_b->>'tabClosed' = 'false' AND (v_b->'lateRefund'->>'amountCents')::int = 5200
    AND (SELECT payment_status <> 'paid' FROM public.venue_orders WHERE id = (v_id->>'ph2')::uuid), 'R10d and is refunded: nobody pays for the cancelled round');
  PERFORM * FROM dblink('t50_a', format('SELECT public.t50_race_till_off(%L, %L)::text', v_id->>'venue', v_id->>'owner')) t(r text);
  PERFORM public.t50_ok(NOT public.issue_4490_till_enabled((v_id->>'venue')::uuid)
    AND (SELECT count(*) = 2 FROM public.venue_till_sales WHERE session_id IN ((v_id->>'pc_tab')::uuid, (v_id->>'pd_tab')::uuid)),
    'R11 the Till is off, and each open tab still has a Till row');
  -- 6. A round is cancelled while the tab's bill is going out, and the reverse.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_race_send(%L, %L)', v_id->>'pa_tab', v_id->>'pa_bill')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT to_jsonb(public.t50_race_cancel(%L, %L))', v_id->>'pa2', v_id->>'owner'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R12 the cancel waits for the bill');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok(v_a = '{"ok":true}' AND v_b = '"round_on_sent_bill"', 'R13 the bill is out, so the round is not cancelled');
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT to_jsonb(public.t50_race_cancel(%L, %L))', v_id->>'pb2', v_id->>'owner')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_send(%L, %L)', v_id->>'pb_tab', v_id->>'pb_bill'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R14 the bill waits for the cancel');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok(v_a = '"cancelled"' AND v_b->>'reason' = 'totals_changed', 'R15 the round is gone, so the old amount is not sent');

  -- 7. The same with the bill not asked for yet.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT to_jsonb(public.t50_race_cancel(%L, %L))', v_id->>'pc2', v_id->>'owner')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_close(%L, %L)', v_id->>'pc_tab', v_id->>'owner'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R16 the close waits for the cancel');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok(v_a = '"cancelled"' AND v_b->'orderIds' = jsonb_build_array(v_id->>'pc1') AND (v_b->>'outstandingSubtotalCents')::int = 2600,
    'R17 the bill is for the round that is left');
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_race_close(%L, %L)', v_id->>'pd_tab', v_id->>'owner')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT to_jsonb(public.t50_race_cancel(%L, %L))', v_id->>'pd2', v_id->>'owner'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R18 the cancel waits for the close');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok((v_a->>'outstandingSubtotalCents')::int = 5200 AND v_b = '"cancelled"', 'R19 the bill was not sent yet, so the round can still be cancelled');

  -- 8. A round added as the bill goes out: refused, or on the bill.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_race_close(%L, %L)', v_id->>'pe_tab', v_id->>'owner')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_add(%L, %L, %L, 1)', v_id->>'pe2', v_id->>'pe_tab', v_id->>'meal'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R20 the round waits for the bill');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok((v_a->>'outstandingSubtotalCents')::int = 2600 AND v_b->>'tabState' = 'settling'
    AND NOT EXISTS (SELECT 1 FROM public.venue_orders WHERE id = (v_id->>'pe2')::uuid), 'R21 and is refused: nothing is written');
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_race_add(%L, %L, %L, 1)', v_id->>'pf2', v_id->>'pf_tab', v_id->>'meal')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_close(%L, %L)', v_id->>'pf_tab', v_id->>'owner'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R22 the bill waits for the round');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok((v_a->>'ok')::boolean AND (v_b->>'outstandingSubtotalCents')::int = 5200, 'R23 and has it');
  -- A round refused for stock (2 sodas left) as the bill is asked for.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_race_add(%L, %L, %L, 5)', v_id->>'pg2', v_id->>'pg_tab', v_id->>'soda')) t(r jsonb);
  PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_close(%L, %L)', v_id->>'pg_tab', v_id->>'owner'));
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R24 the bill waits for the stock answer');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
  PERFORM public.t50_ok(v_a->>'reason' = 'item_sold_out' AND (v_b->>'outstandingSubtotalCents')::int = 2600, 'R25 and leaves the refused round out');

  -- 9. 3, 4 and 8 orders and one payment at once for 1, 2 and 3 of an item. The
  -- first holds the count until all the others wait for it.
  FOR v_i IN 2..8 LOOP PERFORM dblink_connect('t50_n' || v_i, v_conn); END LOOP;
  FOR v_n, v_left IN VALUES (3, 1), (4, 2), (8, 3) LOOP
    PERFORM * FROM dblink('t50_a', format('SELECT public.t50_race_stock(%L, %s)::text', v_id->>'cocktail', v_left)) t(r text);
    PERFORM dblink_exec('t50_a', 'BEGIN');
    SELECT jsonb_build_array(r) INTO v_got FROM dblink('t50_a', format('SELECT public.t50_race_take(%L, %L, %L)',
      v_id->>format('n%s_1', v_n), v_id->>format('n%s_1_tab', v_n), v_id->>'cocktail')) t(r jsonb);
    FOR v_i IN 2..v_n LOOP
      PERFORM dblink_send_query('t50_n' || v_i, format('SELECT public.t50_race_take(%L, %L, %L)',
        v_id->>format('n%s_%s', v_n, v_i), v_id->>format('n%s_%s_tab', v_n, v_i), v_id->>'cocktail'));
    END LOOP;
    PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_take(%L, NULL, NULL)', v_id->>format('n%s_paid', v_n)));
    PERFORM pg_sleep(0.5);
    PERFORM public.t50_eq((SELECT (dblink_is_busy('t50_b') + sum(dblink_is_busy('t50_n' || i)))::integer FROM generate_series(2, v_n) i), v_n,
      format('R26 %s at once: the payment and every other order wait for the first', v_n));
    PERFORM dblink_exec('t50_a', 'COMMIT');
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
    PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
    FOR v_i IN 2..v_n LOOP
      SELECT v_got || r INTO v_got FROM dblink_get_result('t50_n' || v_i) t(r jsonb);
      PERFORM * FROM dblink_get_result('t50_n' || v_i) t(r jsonb);
    END LOOP;
    PERFORM public.t50_ok(jsonb_array_length(v_got) = v_n AND NOT v_got @> '[{"reason":"deadlock"}]' AND v_b->>'reason' IS NULL,
      format('R27 %s at once: none is stopped by the others (%s, payment %s)', v_n, v_got, v_b));
    SELECT stock_taken INTO v_i FROM public.venue_order_items WHERE venue_order_id = (v_id->>format('n%s_paid', v_n))::uuid;
    PERFORM public.t50_ok(v_b->>'status' = 'finalized' AND (v_i = 0) = COALESCE((v_b->>'soldOutAfterPayment')::boolean, false)
      AND (SELECT payment_status = 'paid' FROM public.venue_orders WHERE id = (v_id->>format('n%s_paid', v_n))::uuid),
      format('R28 %s at once: the payment stands, and is flagged when it got none', v_n));
    PERFORM public.t50_ok((SELECT count(*) FILTER (WHERE (x->>'ok')::boolean) = v_left - v_i
        AND count(*) FILTER (WHERE NOT (x->>'ok')::boolean AND x->>'reason' = 'item_sold_out' AND x->>'left' = '0') = v_n - v_left + v_i
        FROM jsonb_array_elements(v_got) x)
      AND (SELECT stock_count FROM public.menu_items WHERE id = (v_id->>'cocktail')::uuid) = 0,
      format('R29 %s at once for %s: exactly %s are sold, the rest read sold out', v_n, v_left, v_left));
  END LOOP;
  FOR v_i IN 2..8 LOOP PERFORM dblink_disconnect('t50_n' || v_i); END LOOP;

  -- 10. While an order's stock is being taken the item can be neither deleted
  -- nor given a new id: both wait, and are then refused.
  FOREACH v_drop IN ARRAY ARRAY[NULL, gen_random_uuid()] LOOP
    PERFORM dblink_exec('t50_a', 'BEGIN');
    IF v_drop IS NULL THEN
      SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_race_take(%L, NULL, NULL)', v_id->>'late_paid')) t(r jsonb);
      PERFORM public.t50_ok((v_a->>'soldOutAfterPayment')::boolean, 'R30 a payment that finds none left');
    ELSE -- the locked read on its own
      PERFORM * FROM dblink('t50_a', format('SELECT 1 FROM public.menu_items WHERE id = %L FOR NO KEY UPDATE', v_id->>'cocktail')) t(r integer);
    END IF;
    PERFORM dblink_send_query('t50_b', format('SELECT to_jsonb(public.t50_race_drop_item(%L, %L))', v_id->>'cocktail', v_drop));
    PERFORM pg_sleep(0.3);
    PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'R31 the change of the item waits');
    PERFORM dblink_exec('t50_a', 'COMMIT');
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r jsonb);
    PERFORM * FROM dblink_get_result('t50_b') t(r jsonb);
    PERFORM public.t50_ok(v_b = '"refused"' AND EXISTS (SELECT 1 FROM public.menu_items WHERE id = (v_id->>'cocktail')::uuid), 'R32 and is refused: the item is on an order');
  END LOOP;
  PERFORM dblink_disconnect('t50_a');
  PERFORM dblink_disconnect('t50_b');
END $race$;

-- Everything this suite made, in every table.
SET session_replication_role = replica;
DO $clean$
DECLARE
  v_brands uuid[] := ARRAY(SELECT v FROM public.t50_race_ids WHERE k IN ('brand', 'brand2'));
  v_all uuid[] := ARRAY(SELECT v FROM public.t50_race_ids);
  t record;
BEGIN
  DELETE FROM public.venue_till_lines WHERE sale_id IN (SELECT id FROM public.venue_till_sales WHERE brand_id = ANY (v_brands));
  DELETE FROM public.venue_order_item_modifiers WHERE venue_order_item_id IN (SELECT i.id FROM public.venue_order_items i JOIN public.venue_orders o ON o.id = i.venue_order_id WHERE o.brand_id = ANY (v_brands));
  DELETE FROM public.venue_order_items WHERE venue_order_id IN (SELECT id FROM public.venue_orders WHERE brand_id = ANY (v_brands));
  -- Any row that names one of this suite's own ids (brands, venues, people,
  -- items, discounts, orders).
  FOR t IN SELECT c.table_name, string_agg(format('%I::text = ANY ($1::text[])', c.column_name), ' OR ') AS hit
           FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
           WHERE c.table_schema = 'public' AND c.udt_name IN ('uuid', 'text') AND x.table_type = 'BASE TABLE'
             AND c.table_name <> 't50_race_ids' GROUP BY c.table_name LOOP
    EXECUTE format('DELETE FROM public.%I WHERE %s', t.table_name, t.hit) USING v_all;
  END LOOP;
  DELETE FROM auth.users WHERE id = ANY (v_all);
  DELETE FROM public.feature_flags f WHERE NOT EXISTS (SELECT 1 FROM t50_flags s WHERE s.flag_key = f.flag_key);
  UPDATE public.feature_flags f SET is_enabled = s.is_enabled FROM t50_flags s WHERE s.flag_key = f.flag_key AND f.is_enabled <> s.is_enabled;
END $clean$;
SET session_replication_role = origin;
DO $drop$
DECLARE r regprocedure;
BEGIN
  FOR r IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 't50\_%' LOOP
    EXECUTE 'DROP FUNCTION ' || r;
  END LOOP;
END $drop$;
DROP TABLE public.t50_race_ids;
DROP SEQUENCE public.t50_code;
\echo 'issue #5022 stock and returns race: PASS'
