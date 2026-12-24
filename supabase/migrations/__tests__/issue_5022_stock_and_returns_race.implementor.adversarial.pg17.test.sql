-- #5022 D2/D3 under two real sessions at once.
-- MINGLA-INVARIANT: I-5022-FREE-ORDER-TAKES-STOCK, I-5022-VENUE-USE-RETURNS | issue #5022
-- Real PostgreSQL 17 through dblink. The data has to be committed for the
-- second session to see it, so this suite removes everything it made.
\set ON_ERROR_STOP on
\getenv issue5022_dblink_password PGPASSWORD
SET issue_5022.dblink_password TO :'issue5022_dblink_password';
CREATE EXTENSION IF NOT EXISTS dblink;
CREATE TEMP TABLE t50_flags AS SELECT flag_key, is_enabled FROM public.feature_flags;

BEGIN;
\ir issue_5022_money.fixture.sql
SELECT public.t50_as(public.t50_id('owner'));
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
CREATE TABLE public.t50_race_ids AS SELECT * FROM t50_ids;
COMMIT;

DO $race$
DECLARE
  v_conn text := format('dbname=%L user=%L password=%L host=%L port=%L', current_database(), current_user,
    current_setting('issue_5022.dblink_password'), host(inet_server_addr()), current_setting('port'));
  v_id jsonb := (SELECT jsonb_object_agg(k, v) FROM public.t50_race_ids);
  v_a jsonb; v_b jsonb;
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
  PERFORM dblink_disconnect('t50_a');
  PERFORM dblink_disconnect('t50_b');
END $race$;

-- Everything this suite made, in every table.
SET session_replication_role = replica;
DO $clean$
DECLARE
  v_brands uuid[] := ARRAY(SELECT v FROM public.t50_race_ids WHERE k IN ('brand', 'brand2'));
  v_users uuid[] := ARRAY(SELECT v FROM public.t50_race_ids WHERE k IN ('owner', 'owner2', 'stranger', 'seller', 'buyer'));
  t record;
BEGIN
  DELETE FROM public.venue_till_lines WHERE sale_id IN (SELECT id FROM public.venue_till_sales WHERE brand_id = ANY (v_brands));
  DELETE FROM public.venue_order_items WHERE venue_order_id IN (SELECT id FROM public.venue_orders WHERE brand_id = ANY (v_brands));
  DELETE FROM public.brand_team_member_venue_grants WHERE venue_id IN (SELECT id FROM public.venue_listings WHERE brand_id = ANY (v_brands));
  FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
           WHERE c.table_schema = 'public' AND c.column_name = 'brand_id' AND c.udt_name = 'uuid' AND x.table_type = 'BASE TABLE' LOOP
    EXECUTE format('DELETE FROM public.%I WHERE brand_id = ANY ($1)', t.table_name) USING v_brands;
  END LOOP;
  DELETE FROM public.brands WHERE id = ANY (v_brands);
  DELETE FROM public.creator_accounts WHERE id = ANY (v_users);
  DELETE FROM auth.users WHERE id = ANY (v_users);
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
