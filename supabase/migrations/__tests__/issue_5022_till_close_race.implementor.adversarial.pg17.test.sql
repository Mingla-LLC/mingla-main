-- #5022: closing an empty Till check while an order is being placed at its
-- table, under two real sessions. The order is either seen by the close, which
-- is then refused, or it finds the sitting closed and starts a new one; neither
-- is lost and neither is stopped by a deadlock.
-- MINGLA-INVARIANT: I-5022-CLOSE-NEVER-LOSES-AN-ORDER | issue #5022 | An order placed as its empty check is closed is on an open check or told to start a new sitting, never on a closed one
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
-- One empty check for each race, and 24 for the last one.
DO $open$
DECLARE k text; v uuid;
BEGIN
  FOREACH k IN ARRAY ARRAY['ga', 'gb', 'sa', 'sb', 'till', 'twice', 'paya', 'payb'] || ARRAY(SELECT 'm' || n FROM generate_series(1, 24) n) LOOP
    v := (public.issue_4490_till_open(public.t50_id('venue'), public.t50_id('seller'), NULL, k, NULL, 't5022-race-' || k)->>'id')::uuid;
    INSERT INTO t50_ids VALUES (k, v), (k || '_tab', (SELECT session_id FROM public.venue_till_sales WHERE id = v)), (k || '_order', gen_random_uuid());
  END LOOP;
END $open$;
CREATE TABLE public.t50_race_ids AS SELECT * FROM t50_ids;
CREATE FUNCTION public.t50_race_id(p_k text) RETURNS uuid LANGUAGE sql AS $f$ SELECT v FROM public.t50_race_ids WHERE k = p_k $f$;
CREATE FUNCTION public.t50_race_close(p_k text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM public.t50_service();
  r := public.issue_5022_till_close_empty(public.t50_race_id(p_k), public.t50_race_id('seller'), 1);
  RETURN CASE WHEN (r->>'replayed')::boolean THEN 'replayed' ELSE 'closed' END;
EXCEPTION WHEN deadlock_detected THEN RETURN 'deadlock'; WHEN SQLSTATE 'PT409' THEN RETURN SQLERRM;
END $f$;
-- The guest pays an order whose card was declined, after all.
CREATE FUNCTION public.t50_race_pay(p_k text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_service();
  RETURN CASE WHEN public.t50_pay(public.t50_race_id(p_k || '_order'))->'lateRefund' IS NULL THEN 'paid' ELSE 'refunded' END;
EXCEPTION WHEN deadlock_detected THEN RETURN 'deadlock';
END $f$;
-- An order as the edge functions send it: a guest's own, or staff's.
CREATE FUNCTION public.t50_race_order(p_k text, p_guest boolean) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM public.t50_service();
  r := public.t50_add(public.t50_race_id(p_k || '_order'), public.t50_race_id(p_k || '_tab'), public.t50_race_id('bread'), 1,
    CASE WHEN p_guest THEN '{"source":"guest_page","taken_by_user_id":null,"money_path":"mingla","provider":"stripe","buyer_email":"ada@example.com","buyer_phone_e164":"+15550001111","metadata":{}}'::jsonb ELSE '{}'::jsonb END);
  RETURN CASE WHEN (r->>'ok')::boolean THEN 'placed' ELSE (r->>'reason') || ':' || COALESCE(r->>'tabState', '') END;
EXCEPTION WHEN deadlock_detected THEN RETURN 'deadlock';
END $f$;
CREATE FUNCTION public.t50_race_state(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT s.state || ' ' || t.tab_state || ' ' || (SELECT count(*) FROM public.venue_orders o WHERE o.session_id = t.id)
  FROM public.venue_till_sales s JOIN public.venue_order_sessions t ON t.id = s.session_id WHERE s.id = public.t50_race_id(p_k) $f$;
COMMIT;

DO $race$
DECLARE
  v_conn text := format('dbname=%L user=%L password=%L host=%L port=%L', current_database(), current_user,
    current_setting('issue_5022.dblink_password'), host(inet_server_addr()), current_setting('port'));
  v_a text; v_b text; v_guest boolean; v_k text; n integer; v_closed integer := 0; v_placed integer := 0; v_from timestamptz;
BEGIN
  PERFORM dblink_connect('t50_a', v_conn);
  PERFORM dblink_connect('t50_b', v_conn);

  FOREACH v_guest IN ARRAY ARRAY[true, false] LOOP
    -- 1. The order first: the close waits for it, then sees it.
    v_k := CASE WHEN v_guest THEN 'ga' ELSE 'sa' END;
    PERFORM dblink_exec('t50_a', 'BEGIN');
    SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_race_order(%L, %L)', v_k, v_guest)) t(r text);
    PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_close(%L)', v_k));
    PERFORM pg_sleep(0.3);
    PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, format('C1 guest=%s: the close waits for the order', v_guest));
    PERFORM dblink_exec('t50_a', 'COMMIT');
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
    PERFORM * FROM dblink_get_result('t50_b') t(r text);
    -- A staff round moves the check's version; a guest's joins it later.
    PERFORM public.t50_eq(v_a || ' / ' || v_b, 'placed / ' || CASE WHEN v_guest THEN 'till_payment_in_progress' ELSE 'till_check_changed' END, format('C2 guest=%s: the close is refused', v_guest));
    PERFORM public.t50_eq(public.t50_race_state(v_k), 'open none 1', format('C3 guest=%s: the order is on an open check', v_guest));

    -- 2. The close first: the order waits, then is told the sitting ended.
    v_k := CASE WHEN v_guest THEN 'gb' ELSE 'sb' END;
    PERFORM dblink_exec('t50_a', 'BEGIN');
    SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_race_close(%L)', v_k)) t(r text);
    PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_order(%L, %L)', v_k, v_guest));
    PERFORM pg_sleep(0.3);
    PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, format('C4 guest=%s: the order waits for the close', v_guest));
    PERFORM dblink_exec('t50_a', 'COMMIT');
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
    PERFORM * FROM dblink_get_result('t50_b') t(r text);
    PERFORM public.t50_eq(v_a || ' / ' || v_b, 'closed / session_not_addable:voided', format('C5 guest=%s: the order is sent to a new sitting', v_guest));
    PERFORM public.t50_eq(public.t50_race_state(v_k), 'voided voided 0', format('C6 guest=%s: nothing is on the closed check', v_guest));
  END LOOP;

  -- 3. A Till call has the check and is about to write its sitting: the close
  -- answers at once and does not stop it.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  PERFORM * FROM dblink('t50_a', format('SELECT id::text FROM public.venue_till_sales WHERE id = %L FOR UPDATE', public.t50_race_id('till'))) t(r text);
  PERFORM dblink_exec('t50_b', 'SET lock_timeout = ''3s''');
  v_from := clock_timestamp();
  SELECT r INTO v_b FROM dblink('t50_b', 'SELECT public.t50_race_close(''till'')') t(r text);
  PERFORM public.t50_ok(v_b = 'till_check_changed' AND clock_timestamp() - v_from < interval '2 seconds', 'C7 a check in use elsewhere is not closed, with no wait');
  PERFORM dblink_exec('t50_b', 'RESET lock_timeout');
  PERFORM dblink_exec('t50_a', format('UPDATE public.venue_order_sessions SET last_order_at = now() WHERE id = %L', public.t50_race_id('till_tab')));
  PERFORM dblink_exec('t50_a', 'COMMIT');
  PERFORM public.t50_eq(public.t50_race_state('till'), 'open none 0', 'C8 and the other call finishes');

  -- 4. Two people close it at once.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', 'SELECT public.t50_race_close(''twice'')') t(r text);
  PERFORM dblink_send_query('t50_b', 'SELECT public.t50_race_close(''twice'')');
  PERFORM pg_sleep(0.3);
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
  PERFORM * FROM dblink_get_result('t50_b') t(r text);
  PERFORM public.t50_eq(v_a || ' / ' || v_b, 'closed / replayed', 'C9 one closes it, the other gets the same answer');

  -- 5. A declined guest order is paid after all as the check is closed. The
  -- payment locks its order before the sitting, so the close does not wait.
  FOREACH v_k IN ARRAY ARRAY['paya', 'payb'] LOOP
    PERFORM * FROM dblink('t50_a', format('SELECT public.t50_race_order(%L, true)', v_k)) t(r text);
    PERFORM dblink_exec('t50_a', format('UPDATE public.venue_orders SET payment_status = ''failed'' WHERE id = %L', public.t50_race_id(v_k || '_order')));
  END LOOP;
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', 'SELECT public.t50_race_pay(''paya'')') t(r text);
  PERFORM dblink_exec('t50_b', 'SET lock_timeout = ''3s''');
  v_from := clock_timestamp();
  SELECT r INTO v_b FROM dblink('t50_b', 'SELECT public.t50_race_close(''paya'')') t(r text);
  PERFORM public.t50_ok(v_a = 'paid' AND v_b = 'till_check_changed' AND clock_timestamp() - v_from < interval '2 seconds', 'C11 the payment first: the close is refused, with no wait');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink('t50_b', 'SELECT public.t50_race_close(''paya'')') t(r text);
  PERFORM public.t50_eq(v_b || ' ' || public.t50_race_state('paya'), 'till_check_not_empty open none 1', 'C12 and the paid order is served from an open check');
  PERFORM dblink_exec('t50_b', 'RESET lock_timeout');
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', 'SELECT public.t50_race_close(''payb'')') t(r text);
  PERFORM dblink_send_query('t50_b', 'SELECT public.t50_race_pay(''payb'')');
  PERFORM pg_sleep(0.3);
  PERFORM public.t50_eq(dblink_is_busy('t50_b'), 1, 'C13 the close first: the payment waits for it');
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
  PERFORM * FROM dblink_get_result('t50_b') t(r text);
  PERFORM public.t50_eq(v_a || ' / ' || v_b || ' / ' || public.t50_race_state('payb'), 'closed / refunded / voided voided 1', 'C14 and goes back to the guest in full');

  -- 6. Both sent at once, 24 times, with nothing held to order them.
  FOR n IN 1..24 LOOP
    v_k := 'm' || n;
    -- Half the time the order starts a little ahead, so both ends are met.
    IF n % 2 = 0 THEN
      PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_order(%L, %L)', v_k, n % 3 > 0));
      PERFORM pg_sleep((n % 8) * 0.001);
    END IF;
    PERFORM dblink_send_query('t50_a', format('SELECT public.t50_race_close(%L)', v_k));
    IF n % 2 = 1 THEN PERFORM dblink_send_query('t50_b', format('SELECT public.t50_race_order(%L, %L)', v_k, n % 3 > 0)); END IF;
    SELECT r INTO v_a FROM dblink_get_result('t50_a') t(r text);
    PERFORM * FROM dblink_get_result('t50_a') t(r text);
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
    PERFORM * FROM dblink_get_result('t50_b') t(r text);
    IF (v_a = 'closed' OR v_b = 'closed') AND 'session_not_addable:voided' IN (v_a, v_b) AND public.t50_race_state(v_k) = 'voided voided 0' THEN
      v_closed := v_closed + 1;
    ELSIF 'placed' IN (v_a, v_b) AND (v_a IN ('till_payment_in_progress', 'till_check_changed') OR v_b IN ('till_payment_in_progress', 'till_check_changed'))
      AND public.t50_race_state(v_k) = 'open none 1' THEN
      v_placed := v_placed + 1;
    ELSE
      RAISE EXCEPTION 'T5022 FAIL: C10 race % (% / %, %)', n, v_a, v_b, public.t50_race_state(v_k);
    END IF;
  END LOOP;
  PERFORM public.t50_eq(v_closed + v_placed, 24, format('C10 every race ends one way or the other (closed %s, order kept %s)', v_closed, v_placed));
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
\echo 'issue #5022 till close race: PASS'
