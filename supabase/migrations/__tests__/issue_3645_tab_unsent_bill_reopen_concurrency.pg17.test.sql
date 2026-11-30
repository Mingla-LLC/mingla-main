-- Issue #3645 bundle D1: real two-session PostgreSQL 17 regressions for
-- migration 20281209003645 (the reopen as 20281213004490 scopes it, #4490:
-- every reopen passes the close generation it was given; pg_temp.gen reads
-- the tab's current one). Fixtures are committed (dblink sessions must see
-- them) under brands slugged 'issue-3645-d1cc-' and removed at the end.
--
-- C1 send_bill holds the tab first: a reopen waits, then answers bill_out.
-- C2 a reopen holds the tab first: send_bill waits, then answers
--    tab_not_settling.
-- C3 a reopen against a cash close (biz_venue_tab_close venue_collected), in
--    both orders: no deadlock, the second one sees the first one's result.
-- C4 a reopen while the provider is finalizing the bill (it holds the order,
--    then asks for the session): bill_out at once, no deadlock.
-- C5 a send_bill (retried close) on that bill while it is finalizing:
--    order_busy at once, no deadlock.
-- C7 (#4490) a retried close holds the tab and bumps its generation: a reopen
--    for the earlier generation waits, then answers superseded.
-- C6 the one-time repair meets a stuck tab whose session a close holds: it is
--    skipped at once and left untouched, and the other stuck tab reopens.
-- C8 (#4490) two pads send the same tab's bill at once: the second waits on
--    the session, then answers resume and writes nothing, so the first
--    send's bill (buyer, status token, price) is the one that stands.
-- C10 (#4490) the guest's card payment finalizes (holding the bill) while the
--    venue takes cash: the close never waits on the bill (no deadlock), the
--    tab closes on cash, and the late payment is refunded in full.
-- C9 (#4490) two pads bind a Paystack transaction to the same bill at once:
--    the second waits on the row, then answers false; the first's reference,
--    token and link stand.
--
-- FAILS-ON-REVERT: a reopen that skips the session lock and the re-check after
-- its order locks answers reopened:true in C1 with the bill out; a send_bill
-- that does not lock the session answers order_not_sendable in C2; a reopen
-- that locks the orders before the session deadlocks in C3; a send_bill that
-- waits for the order lock (no NOWAIT) deadlocks with the finalize in C5; a
-- repair that waits for a busy candidate (no SKIP LOCKED) fails C6.
\set ON_ERROR_STOP on
\getenv issue3645_d1_pw PGPASSWORD
-- A lock wait that never ends (a regression that inverts a lock order across
-- the dblink pair) fails the suite instead of hanging it.
SET lock_timeout = '15s';
-- Cleanup first as well, so a run that failed half way can be re-run on the
-- same database. Suite-owned suites share one database, so nothing of this
-- suite may outlive it. Triggers are off for the deletes, keyed on this suite's ids.
BEGIN;
SET LOCAL session_replication_role = replica;
CREATE TEMP TABLE cc_ids(col text, id uuid) ON COMMIT DROP;
INSERT INTO cc_ids SELECT 'brand_id', id FROM public.brands WHERE slug = 'issue-3645-d1cc-brand';
INSERT INTO cc_ids SELECT 'venue_id', id FROM public.venue_listings
  WHERE brand_id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
INSERT INTO cc_ids SELECT 'session_id', id FROM public.venue_order_sessions
  WHERE brand_id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
INSERT INTO cc_ids SELECT 'venue_order_id', id FROM public.venue_orders
  WHERE brand_id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
INSERT INTO cc_ids SELECT 'sale_id', id FROM public.venue_till_sales
  WHERE brand_id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
INSERT INTO cc_ids SELECT 'source_id', id FROM cc_ids WHERE col = 'venue_order_id';
-- #4490 C10: a late payment's refund (its ledger and event rows key on refund_id).
INSERT INTO cc_ids SELECT 'refund_id', sr.id FROM public.source_refunds sr
  WHERE sr.source_type = 'venue_menu_order'
    AND sr.source_id IN (SELECT id FROM cc_ids WHERE col = 'venue_order_id');
INSERT INTO cc_ids SELECT 'account_id', id FROM public.creator_accounts
  WHERE email = 'issue-3645-d1cc-owner@example.test';
INSERT INTO cc_ids SELECT 'user_id', id FROM cc_ids WHERE col = 'account_id';
DO $cleanup$
DECLARE v record;
BEGIN
  FOR v IN
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.data_type = 'uuid'
      AND c.column_name IN (SELECT DISTINCT col FROM cc_ids)
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE %I IN (SELECT id FROM cc_ids WHERE col = %L)',
      v.table_name, v.column_name, v.column_name);
  END LOOP;
  DELETE FROM public.venue_till_sales WHERE id IN (SELECT id FROM cc_ids WHERE col = 'sale_id');
  DELETE FROM public.venue_orders WHERE id IN (SELECT id FROM cc_ids WHERE col = 'venue_order_id');
  DELETE FROM public.venue_order_sessions WHERE id IN (SELECT id FROM cc_ids WHERE col = 'session_id');
  DELETE FROM public.venue_listings WHERE id IN (SELECT id FROM cc_ids WHERE col = 'venue_id');
  DELETE FROM public.brands WHERE id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
  DELETE FROM public.creator_accounts WHERE id IN (SELECT id FROM cc_ids WHERE col = 'account_id');
  DELETE FROM auth.users WHERE id IN (SELECT id FROM cc_ids WHERE col = 'account_id');
  IF EXISTS (SELECT 1 FROM public.brands WHERE slug = 'issue-3645-d1cc-brand')
     OR EXISTS (SELECT 1 FROM public.venue_orders WHERE id IN (SELECT id FROM cc_ids WHERE col = 'venue_order_id'))
     OR EXISTS (SELECT 1 FROM public.venue_order_sessions WHERE id IN (SELECT id FROM cc_ids WHERE col = 'session_id')) THEN
    RAISE EXCEPTION 'D1 cc cleanup left rows behind';
  END IF;
END
$cleanup$;
COMMIT;
DROP SCHEMA IF EXISTS issue_3645_d1_cc CASCADE;
CREATE SCHEMA issue_3645_d1_cc;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA issue_3645_d1_cc;
SELECT n.nspname AS issue3645_d1_dblink_schema
FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
WHERE e.extname = 'dblink' \gset
SET search_path = public, :"issue3645_d1_dblink_schema";
CREATE TABLE issue_3645_d1_cc.conn AS
SELECT format('host=127.0.0.1 port=%s dbname=%I user=%I password=%s options=''-c lock_timeout=15s''',
  current_setting('port'), current_database(), current_user, :'issue3645_d1_pw') AS conn;
CREATE TABLE issue_3645_d1_cc.ids(k text PRIMARY KEY, v uuid NOT NULL);

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT coalesce(p_ok, false) THEN RAISE EXCEPTION 'T3645D1CC FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;
CREATE FUNCTION pg_temp.cc(p_k text) RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT v FROM issue_3645_d1_cc.ids WHERE k = p_k $$;
-- The tab's current close generation (#4490): what its latest close holds.
CREATE FUNCTION pg_temp.gen(p_session uuid) RETURNS bigint
LANGUAGE sql STABLE AS $$ SELECT close_generation FROM public.venue_order_sessions WHERE id = p_session $$;
CREATE FUNCTION pg_temp.conn() RETURNS text
LANGUAGE sql STABLE AS $$ SELECT conn FROM issue_3645_d1_cc.conn $$;

-- The reprice billToPhone computes (Stripe, 10% take, 3% service, both passed).
CREATE FUNCTION pg_temp.reprice(p_subtotal int) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'money_path', 'mingla', 'provider', 'stripe', 'stripe_account_id', 'acct_3645d1cc',
    'currency', 'GBP', 'subtotal_cents', p_subtotal, 'service_charge_cents', 0, 'tip_cents', 0,
    'effective_take_rate_bps', 1000, 'service_fee_bps', 300,
    'mingla_fee_cents', round(p_subtotal::numeric * 1000 / 10000)::int,
    'platform_service_fee_cents', round(p_subtotal::numeric * 300 / 10000)::int,
    'pass_mingla_fee', true, 'pass_service_fee', true, 'pass_tax', false,
    'buyer_subtotal_cents', p_subtotal + round(p_subtotal::numeric * 1000 / 10000)::int
      + round(p_subtotal::numeric * 300 / 10000)::int,
    'tax_amount_cents', 0,
    'total_cents', p_subtotal + round(p_subtotal::numeric * 1000 / 10000)::int
      + round(p_subtotal::numeric * 300 / 10000)::int,
    'buyer_name', 'Amara', 'buyer_email', 'amara@example.test', 'buyer_phone_e164', '+447700900123',
    'buyer_status_token_hash', repeat('d', 64))
$$;

-- Fixtures, committed: one brand, one venue, and a settling tab per scenario
-- (one 1000 round, the settlement order venue-order-staff inserts).
-- The venue never switches the Till on, so issue_4490_till_enabled is false
-- for it and the pad's closes run (nothing global is changed).
DO $fixtures$
DECLARE
  v_owner uuid := '3645d1cc-0000-4000-8000-000000000001';
  v_brand uuid := '3645d1cc-0000-4000-8000-000000000002';
  v_venue uuid := '3645d1cc-0000-4000-8000-000000000010';
  v_table uuid := '3645d1cc-0000-4000-8000-000000000020';
  v_spot uuid;
  v_k text;
  v_s uuid;
  v_close jsonb;
  v_so uuid;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  VALUES (v_owner, '00000000-0000-0000-0000-000000000000', 'authenticated',
          'authenticated', 'issue-3645-d1cc-owner@example.test', now(), now());
  INSERT INTO public.creator_accounts (id, email, created_at)
  VALUES (v_owner, 'issue-3645-d1cc-owner@example.test', now());
  INSERT INTO public.brands (id, account_id, name, slug, default_currency,
                             payment_provider, payout_hold_cutover_at, created_at, updated_at)
  VALUES (v_brand, v_owner, 'Issue 3645 D1 cc', 'issue-3645-d1cc-brand', 'GBP',
          'stripe', now() - interval '365 days', now(), now());
  INSERT INTO public.venue_listings (id, brand_id, slug, name, lat, lng, venue_category, claim_status)
  VALUES (v_venue, v_brand, 'issue3645d1ccbistro', 'The D1 cc Bistro', 51.50, -0.12, 'restaurant', 'verified');
  INSERT INTO public.venue_tables (id, brand_id, venue_id, name, capacity, zone, sort_order)
  VALUES (v_table, v_brand, v_venue, 'Table 9', 4, 'indoor', 1);
  SELECT id INTO v_spot FROM public.qr_spots WHERE venue_table_id = v_table;
  IF v_spot IS NULL THEN
    INSERT INTO public.qr_spots (brand_id, venue_id, kind, venue_table_id, label, serving_venue_id, code)
    VALUES (v_brand, v_venue, 'table', v_table, 'Table 9', v_venue, 'd1cc7m3pd2')
    RETURNING id INTO v_spot;
  END IF;
  INSERT INTO public.venue_ordering_settings (venue_id, brand_id, ordering_enabled)
  VALUES (v_venue, v_brand, true)
  ON CONFLICT (venue_id) DO UPDATE SET ordering_enabled = true;
  UPDATE public.brand_team_members
     SET role = 'brand_owner', accepted_at = coalesce(accepted_at, now())
   WHERE brand_id = v_brand AND user_id = v_owner AND removed_at IS NULL;
  IF NOT FOUND THEN
    INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at)
    VALUES (v_brand, v_owner, 'brand_owner', now(), now());
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);

  FOREACH v_k IN ARRAY ARRAY['c1', 'c2', 'c3a', 'c3b', 'c4', 'c5', 'c6', 'c6b', 'c7', 'c8', 'c9', 'c10'] LOOP
    INSERT INTO public.venue_order_sessions (brand_id, venue_id, qr_spot_id, currency)
    VALUES (v_brand, v_venue, v_spot, 'GBP') RETURNING id INTO v_s;
    INSERT INTO public.venue_orders (
      session_id, brand_id, venue_id, qr_spot_id, source, taken_by_user_id,
      money_path, currency, subtotal_cents, service_charge_bps, service_charge_cents, tip_cents,
      effective_take_rate_bps, service_fee_bps, mingla_fee_cents, platform_service_fee_cents,
      pass_mingla_fee, pass_service_fee, pass_tax, buyer_subtotal_cents, tax_amount_cents,
      total_cents, payment_status, idempotency_key, metadata
    ) VALUES (
      v_s, v_brand, v_venue, v_spot, 'staff', v_owner, 'venue_collected', 'GBP', 1000, 0, 0, 0,
      0, 0, 0, 0, false, false, false, 1000, 0, 1000, 'pending',
      'issue-3645-d1cc-round:' || v_s, '{"unsettled_staff_order": true}'::jsonb);
    PERFORM public.biz_venue_tab_open(v_s);
    v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');
    INSERT INTO public.venue_orders (
      session_id, brand_id, venue_id, qr_spot_id, source, taken_by_user_id,
      money_path, currency, subtotal_cents, service_charge_bps, service_charge_cents, tip_cents,
      effective_take_rate_bps, service_fee_bps, mingla_fee_cents, platform_service_fee_cents,
      pass_mingla_fee, pass_service_fee, pass_tax, buyer_subtotal_cents, tax_amount_cents,
      total_cents, payment_status, idempotency_key, metadata
    ) VALUES (
      v_s, v_brand, v_venue, v_spot, 'staff', v_owner, 'venue_collected', 'GBP',
      (v_close->>'outstandingSubtotalCents')::int, 0, 0, 0, 0, 0, 0, 0, false, false, false,
      (v_close->>'outstandingSubtotalCents')::int, 0, (v_close->>'outstandingSubtotalCents')::int,
      'pending', 'venue_tab_settlement:' || v_s,
      jsonb_build_object('tab_settlement', true, 'settles_session_id', v_s))
    RETURNING id INTO v_so;
    INSERT INTO issue_3645_d1_cc.ids VALUES ('s:' || v_k, v_s), ('so:' || v_k, v_so);
  END LOOP;
  IF public.issue_4490_till_enabled(v_venue) THEN
    RAISE EXCEPTION 'fixture: the Till must be off at this venue';
  END IF;
END
$fixtures$;

-- C4's and C5's bills are already out on the guest's phone.
DO $c4_fixture$
DECLARE v_k text;
BEGIN
  FOREACH v_k IN ARRAY ARRAY['c4', 'c5'] LOOP
    IF public.issue_3645_tab_send_bill(pg_temp.cc('s:' || v_k), pg_temp.cc('so:' || v_k), pg_temp.reprice(1000))
       <> '{"ok": true}'::jsonb THEN
      RAISE EXCEPTION '% setup: the bill did not go out', v_k;
    END IF;
    UPDATE public.venue_orders SET stripe_payment_intent_id = 'pi_3645d1cc_' || v_k WHERE id = pg_temp.cc('so:' || v_k);
  END LOOP;
END
$c4_fixture$;

-- C1: send_bill holds the session; the reopen waits, then sees the bill out.
DO $c1$
DECLARE
  v_t0 timestamptz;
  v jsonb;
  v_err text;
BEGIN
  PERFORM dblink_connect('issue3645d1_c1', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c1', format($q$
    DO $do$ BEGIN
      PERFORM public.issue_3645_tab_send_bill(%L::uuid, %L::uuid, %L::jsonb);
      PERFORM pg_sleep(2);
    END $do$
  $q$, pg_temp.cc('s:c1'), pg_temp.cc('so:c1'), pg_temp.reprice(1000)));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c1') <> 1 THEN
    RAISE EXCEPTION 'C1 setup: the send_bill session finished too early';
  END IF;
  v_t0 := clock_timestamp();
  v := public.issue_3645_reopen_unsent_tab_bill(pg_temp.cc('s:c1'), pg_temp.gen(pg_temp.cc('s:c1')));
  PERFORM * FROM dblink_get_result('issue3645d1_c1', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c1'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c1');
  PERFORM pg_temp.ok(v_err IS NULL AND v = '{"reopened": false, "reason": "bill_out"}'::jsonb
      AND clock_timestamp() - v_t0 >= interval '1 second'
      AND (SELECT tab_state FROM public.venue_order_sessions WHERE id = pg_temp.cc('s:c1')) = 'settling'
      AND (SELECT money_path = 'mingla' AND payment_status = 'pending'
                  AND idempotency_key = 'venue_tab_settlement:' || pg_temp.cc('s:c1')
           FROM public.venue_orders WHERE id = pg_temp.cc('so:c1')),
    format('C1 a reopen behind a send_bill waits, then answers bill_out (%s, send error %s)', v, v_err));
END
$c1$;

-- C2: the reopen holds the session; send_bill waits, then sees the tab open.
DO $c2$
DECLARE
  v_t0 timestamptz;
  v jsonb;
  v_err text;
BEGIN
  PERFORM dblink_connect('issue3645d1_c2', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c2', format($q$
    DO $do$ BEGIN
      PERFORM public.issue_3645_reopen_unsent_tab_bill(%L::uuid, %s::bigint);
      PERFORM pg_sleep(2);
    END $do$
  $q$, pg_temp.cc('s:c2'), pg_temp.gen(pg_temp.cc('s:c2'))));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c2') <> 1 THEN
    RAISE EXCEPTION 'C2 setup: the reopen session finished too early';
  END IF;
  v_t0 := clock_timestamp();
  v := public.issue_3645_tab_send_bill(pg_temp.cc('s:c2'), pg_temp.cc('so:c2'), pg_temp.reprice(1000));
  PERFORM * FROM dblink_get_result('issue3645d1_c2', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c2'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c2');
  PERFORM pg_temp.ok(v_err IS NULL AND v = '{"ok": false, "reason": "tab_not_settling"}'::jsonb
      AND clock_timestamp() - v_t0 >= interval '1 second'
      AND (SELECT tab_state FROM public.venue_order_sessions WHERE id = pg_temp.cc('s:c2')) = 'open'
      AND (SELECT money_path = 'venue_collected' AND payment_status = 'cancelled'
           FROM public.venue_orders WHERE id = pg_temp.cc('so:c2')),
    format('C2 a send_bill behind a reopen waits, then answers tab_not_settling (%s, reopen error %s)', v, v_err));
END
$c2$;

-- C3a: a cash close holds the session (lock, pause, close); the reopen waits
-- and finds the tab closed. C3b: the reopen first; the cash close waits and
-- closes the reopened tab. Neither deadlocks.
DO $c3$
DECLARE
  v jsonb;
  v_err text;
  v_close jsonb;
BEGIN
  PERFORM dblink_connect('issue3645d1_c3a', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c3a', format($q$
    DO $do$ BEGIN
      PERFORM set_config('request.jwt.claim.sub', %2$L, true);
      PERFORM 1 FROM public.venue_order_sessions WHERE id = %1$L::uuid FOR UPDATE;
      PERFORM pg_sleep(2);
      PERFORM public.biz_venue_tab_close(%1$L::uuid, 'venue_collected');
    END $do$
  $q$, pg_temp.cc('s:c3a'), '3645d1cc-0000-4000-8000-000000000001'));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c3a') <> 1 THEN
    RAISE EXCEPTION 'C3a setup: the close session finished too early';
  END IF;
  -- The reopen's order locks would deadlock with the close's order updates if
  -- it took them before the session.
  BEGIN
    v := public.issue_3645_reopen_unsent_tab_bill(pg_temp.cc('s:c3a'), pg_temp.gen(pg_temp.cc('s:c3a')));
  EXCEPTION WHEN deadlock_detected THEN
    v := jsonb_build_object('error', 'deadlock_detected');
  END;
  PERFORM * FROM dblink_get_result('issue3645d1_c3a', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c3a'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c3a');
  PERFORM pg_temp.ok(v_err IS NULL AND v = '{"reopened": false, "reason": "not_settling"}'::jsonb
      AND (SELECT tab_state FROM public.venue_order_sessions WHERE id = pg_temp.cc('s:c3a')) = 'closed'
      AND (SELECT payment_status = 'cancelled' AND idempotency_key = 'venue_tab_settlement:' || pg_temp.cc('s:c3a')
           FROM public.venue_orders WHERE id = pg_temp.cc('so:c3a')),
    format('C3a a reopen behind a cash close waits and finds it closed, no deadlock (%s, close error %s)', v, v_err));

  PERFORM dblink_connect('issue3645d1_c3b', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c3b', format($q$
    DO $do$ BEGIN
      PERFORM public.issue_3645_reopen_unsent_tab_bill(%L::uuid, %s::bigint);
      PERFORM pg_sleep(2);
    END $do$
  $q$, pg_temp.cc('s:c3b'), pg_temp.gen(pg_temp.cc('s:c3b'))));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c3b') <> 1 THEN
    RAISE EXCEPTION 'C3b setup: the reopen session finished too early';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', '3645d1cc-0000-4000-8000-000000000001', true);
  BEGIN
    v_close := public.biz_venue_tab_close(pg_temp.cc('s:c3b'), 'venue_collected');
  EXCEPTION WHEN deadlock_detected THEN
    v_close := jsonb_build_object('error', 'deadlock_detected');
  END;
  PERFORM * FROM dblink_get_result('issue3645d1_c3b', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c3b'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c3b');
  PERFORM pg_temp.ok(v_err IS NULL AND v_close->>'tabState' = 'closed'
      AND (SELECT tab_state FROM public.venue_order_sessions WHERE id = pg_temp.cc('s:c3b')) = 'closed'
      AND (SELECT payment_status = 'cancelled'
                  AND idempotency_key = 'venue_tab_settlement:' || pg_temp.cc('s:c3b') || ':retired:' || pg_temp.cc('so:c3b')
           FROM public.venue_orders WHERE id = pg_temp.cc('so:c3b'))
      AND (SELECT bool_and(payment_status = 'paid') FROM public.venue_orders
           WHERE session_id = pg_temp.cc('s:c3b') AND coalesce(metadata->>'tab_settlement', '') <> 'true'),
    format('C3b a cash close behind a reopen waits and closes the reopened tab, no deadlock (%s, reopen error %s)', v_close, v_err));
END
$c3$;

-- C4: the provider finalizing the bill holds the order (then takes the
-- session); a reopen answers bill_out without waiting on the order.
DO $c4$
DECLARE
  v_t0 timestamptz;
  v jsonb;
BEGIN
  PERFORM dblink_connect('issue3645d1_c4', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c4', format($q$
    DO $do$ BEGIN
      PERFORM set_config('role', 'service_role', true);
      PERFORM 1 FROM public.venue_orders WHERE id = %1$L::uuid FOR UPDATE;
      PERFORM pg_sleep(2);
      PERFORM public.pg_venue_order_finalize_payment(%1$L::uuid, 'stripe', 1130, 'GBP', 'pi_3645d1cc_c4');
    END $do$
  $q$, pg_temp.cc('so:c4')));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c4') <> 1 THEN
    RAISE EXCEPTION 'C4 setup: the finalize session finished too early';
  END IF;
  v_t0 := clock_timestamp();
  BEGIN
    v := public.issue_3645_reopen_unsent_tab_bill(pg_temp.cc('s:c4'), pg_temp.gen(pg_temp.cc('s:c4')));
  EXCEPTION WHEN deadlock_detected THEN
    v := jsonb_build_object('error', 'deadlock_detected');
  END;
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "bill_out"}'::jsonb
      AND clock_timestamp() - v_t0 < interval '1 second',
    format('C4 a reopen beside a finalizing bill answers bill_out at once (%s)', v));
END
$c4$;

-- The reopen's transaction ends above (it held the session), so the finalize
-- can now take the session and close the tab.
DO $c4b$
DECLARE
  v_err text;
BEGIN
  PERFORM * FROM dblink_get_result('issue3645d1_c4', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c4'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c4');
  PERFORM pg_temp.ok(v_err IS NULL
      AND (SELECT tab_state FROM public.venue_order_sessions WHERE id = pg_temp.cc('s:c4')) = 'closed'
      AND (SELECT payment_status FROM public.venue_orders WHERE id = pg_temp.cc('so:c4')) = 'paid',
    format('C4b the finalize then closes the tab with the paid bill (finalize error %s)', v_err));
END
$c4b$;

-- C5: a retried close re-sends the same pending Mingla bill while the guest is
-- paying it. The finalize holds the order (then takes the session); send_bill
-- holds the session (then the order). With NOWAIT on the order send_bill
-- answers order_busy at once; without it the two deadlock.
DO $c5$
DECLARE
  v_t0 timestamptz;
  v jsonb;
BEGIN
  PERFORM dblink_connect('issue3645d1_c5', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c5', format($q$
    DO $do$ BEGIN
      PERFORM set_config('role', 'service_role', true);
      PERFORM 1 FROM public.venue_orders WHERE id = %1$L::uuid FOR UPDATE;
      PERFORM pg_sleep(2);
      PERFORM public.pg_venue_order_finalize_payment(%1$L::uuid, 'stripe', 1130, 'GBP', 'pi_3645d1cc_c5');
    END $do$
  $q$, pg_temp.cc('so:c5')));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c5') <> 1 THEN
    RAISE EXCEPTION 'C5 setup: the finalize session finished too early';
  END IF;
  v_t0 := clock_timestamp();
  v := public.issue_3645_tab_send_bill(pg_temp.cc('s:c5'), pg_temp.cc('so:c5'), pg_temp.reprice(1000));
  PERFORM pg_temp.ok(v = '{"ok": false, "reason": "order_busy"}'::jsonb
      AND clock_timestamp() - v_t0 < interval '1 second',
    format('C5 a send_bill on a bill the provider is finalizing answers order_busy at once (%s)', v));
END
$c5$;

-- The send's transaction ended above (it held the session), so the finalize
-- now takes the session and closes the tab: no deadlock.
DO $c5b$
DECLARE
  v_err text;
BEGIN
  PERFORM * FROM dblink_get_result('issue3645d1_c5', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c5'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c5');
  PERFORM pg_temp.ok(v_err IS NULL
      AND (SELECT tab_state FROM public.venue_order_sessions WHERE id = pg_temp.cc('s:c5')) = 'closed'
      AND (SELECT payment_status = 'paid' AND total_cents = 1130
           FROM public.venue_orders WHERE id = pg_temp.cc('so:c5')),
    format('C5b the finalize then closes the tab with the paid bill, unrepriced (finalize error %s)', v_err));
END
$c5b$;

-- C6: the repair meets a candidate whose session a close holds (it locked the
-- tab and is about to retry the phone close). The repair skips it at once
-- (SKIP LOCKED) instead of waiting and cancelling the bill being sent, and
-- still reopens the other stuck tab. Both tabs are aged first; the repair runs
-- in a transaction that is rolled back, so no other suite's rows move.
DO $c6_age$
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.venue_order_sessions SET updated_at = now() - interval '2 hours'
   WHERE id IN (pg_temp.cc('s:c6'), pg_temp.cc('s:c6b'));
  UPDATE public.venue_orders SET updated_at = now() - interval '2 hours'
   WHERE session_id IN (pg_temp.cc('s:c6'), pg_temp.cc('s:c6b'));
END
$c6_age$;

BEGIN;
DO $c6$
DECLARE
  v_t0 timestamptz;
  v jsonb;
BEGIN
  PERFORM dblink_connect('issue3645d1_c6', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c6', format($q$
    DO $do$ BEGIN
      PERFORM set_config('request.jwt.claim.sub', %2$L, true);
      PERFORM 1 FROM public.venue_order_sessions WHERE id = %1$L::uuid FOR UPDATE;
      PERFORM pg_sleep(2);
      PERFORM public.biz_venue_tab_close(%1$L::uuid, 'bill_to_phone');
    END $do$
  $q$, pg_temp.cc('s:c6'), '3645d1cc-0000-4000-8000-000000000001'));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c6') <> 1 THEN
    RAISE EXCEPTION 'C6 setup: the close session finished too early';
  END IF;
  v_t0 := clock_timestamp();
  v := public.issue_3645_repair_unsent_tab_bills();
  PERFORM pg_temp.ok((v->>'skipped')::int >= 1 AND (v->>'reopened')::int >= 1
      AND clock_timestamp() - v_t0 < interval '1 second'
      AND (SELECT tab_state FROM public.venue_order_sessions WHERE id = pg_temp.cc('s:c6b')) = 'open',
    format('C6 the repair skips a tab a close holds, at once, and still reopens the other (%s)', v));
END
$c6$;
ROLLBACK;

DO $c6b$
DECLARE
  v_err text;
BEGIN
  PERFORM * FROM dblink_get_result('issue3645d1_c6', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c6'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c6');
  PERFORM pg_temp.ok(v_err IS NULL
      AND (SELECT tab_state FROM public.venue_order_sessions WHERE id = pg_temp.cc('s:c6')) = 'settling'
      AND (SELECT payment_status = 'pending' AND idempotency_key = 'venue_tab_settlement:' || pg_temp.cc('s:c6')
           FROM public.venue_orders WHERE id = pg_temp.cc('so:c6')),
    format('C6b the skipped tab is untouched: still settling, its settlement order pending under the live key (close error %s)', v_err));
END
$c6b$;

-- C7 (#4490): a retried close holds the session and bumps the generation; a
-- reopen for the earlier generation waits, then answers superseded and leaves
-- the tab and its order alone.
DO $c7$
DECLARE
  v_old bigint := pg_temp.gen(pg_temp.cc('s:c7'));
  v_t0 timestamptz;
  v jsonb;
  v_err text;
BEGIN
  PERFORM dblink_connect('issue3645d1_c7', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c7', format($q$
    DO $do$ BEGIN
      PERFORM set_config('request.jwt.claim.sub', %2$L, true);
      PERFORM public.biz_venue_tab_close(%1$L::uuid, 'bill_to_phone');
      PERFORM pg_sleep(2);
    END $do$
  $q$, pg_temp.cc('s:c7'), '3645d1cc-0000-4000-8000-000000000001'));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c7') <> 1 THEN
    RAISE EXCEPTION 'C7 setup: the close session finished too early';
  END IF;
  v_t0 := clock_timestamp();
  v := public.issue_3645_reopen_unsent_tab_bill(pg_temp.cc('s:c7'), v_old);
  PERFORM * FROM dblink_get_result('issue3645d1_c7', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c7'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c7');
  PERFORM pg_temp.ok(v_err IS NULL AND v = '{"reopened": false, "reason": "superseded"}'::jsonb
      AND clock_timestamp() - v_t0 >= interval '1 second'
      AND pg_temp.gen(pg_temp.cc('s:c7')) = v_old + 1
      AND (SELECT tab_state FROM public.venue_order_sessions WHERE id = pg_temp.cc('s:c7')) = 'settling'
      AND (SELECT payment_status = 'pending' AND idempotency_key = 'venue_tab_settlement:' || pg_temp.cc('s:c7')
           FROM public.venue_orders WHERE id = pg_temp.cc('so:c7')),
    format('C7 a reopen behind a newer close waits, then answers superseded, untouched (%s, close error %s)', v, v_err));
END
$c7$;

-- C8: two sends of one bill. The first holds the session; the second waits,
-- then finds the bill on the rail and answers resume without a write.
DO $c8$
DECLARE
  v_t0 timestamptz;
  v jsonb;
  v_err text;
  v_row record;
BEGIN
  PERFORM dblink_connect('issue3645d1_c8', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c8', format($q$
    DO $do$ BEGIN
      PERFORM public.issue_3645_tab_send_bill(%L::uuid, %L::uuid, %L::jsonb);
      PERFORM pg_sleep(2);
    END $do$
  $q$, pg_temp.cc('s:c8'), pg_temp.cc('so:c8'),
    pg_temp.reprice(1000) || '{"buyer_name": "Pad A", "buyer_status_token_hash": "aaaa"}'::jsonb));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c8') <> 1 THEN
    RAISE EXCEPTION 'C8 setup: the first send finished too early';
  END IF;
  v_t0 := clock_timestamp();
  v := public.issue_3645_tab_send_bill(pg_temp.cc('s:c8'), pg_temp.cc('so:c8'),
    pg_temp.reprice(1000) || '{"buyer_name": "Pad B", "buyer_status_token_hash": "bbbb"}'::jsonb);
  PERFORM * FROM dblink_get_result('issue3645d1_c8', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c8'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c8');
  SELECT money_path, payment_status, buyer_name, buyer_status_token_hash INTO v_row
    FROM public.venue_orders WHERE id = pg_temp.cc('so:c8');
  PERFORM pg_temp.ok(v_err IS NULL AND v = '{"ok": true, "resume": true}'::jsonb
      AND clock_timestamp() - v_t0 >= interval '1 second'
      AND v_row.money_path = 'mingla' AND v_row.payment_status = 'pending'
      AND v_row.buyer_name = 'Pad A' AND v_row.buyer_status_token_hash = 'aaaa',
    format('C8 a second send behind the first waits, then answers resume and writes nothing (%s, %s, first error %s)',
      v, v_row.buyer_name, v_err));
END
$c8$;

-- C9: two binds of one Paystack bill. The first holds the row; the second
-- waits, re-checks "no reference yet" and binds nothing.
-- (Committed first, so the second session sees the bill on the rail.)
DO $c9_fixture$
BEGIN
  IF public.issue_3645_tab_send_bill(pg_temp.cc('s:c9'), pg_temp.cc('so:c9'), pg_temp.reprice(1000)
       || '{"provider": "paystack", "stripe_account_id": null, "currency": "NGN"}'::jsonb)
     <> '{"ok": true}'::jsonb THEN
    RAISE EXCEPTION 'C9 setup: the bill did not go onto the rail';
  END IF;
END
$c9_fixture$;

DO $c9$
DECLARE
  v_so uuid := pg_temp.cc('so:c9');
  v_t0 timestamptz;
  v boolean;
  v_err text;
  v_row record;
BEGIN
  PERFORM dblink_connect('issue3645d1_c9', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c9', format($q$
    DO $do$ BEGIN
      PERFORM public.issue_4490_bind_venue_bill_paystack(%L::uuid, %L, %L, %L);
      PERFORM pg_sleep(2);
    END $do$
  $q$, v_so, 'mingla_vo_' || v_so || '_padA', repeat('a', 64), 'https://checkout.paystack.com/padA'));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c9') <> 1 THEN
    RAISE EXCEPTION 'C9 setup: the first bind finished too early';
  END IF;
  v_t0 := clock_timestamp();
  v := public.issue_4490_bind_venue_bill_paystack(
    v_so, 'mingla_vo_' || v_so || '_padB', repeat('b', 64), 'https://checkout.paystack.com/padB');
  PERFORM * FROM dblink_get_result('issue3645d1_c9', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c9'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c9');
  SELECT paystack_reference, buyer_status_token_hash,
         metadata->'payment_continuation'->>'authorization_url' AS url INTO v_row
    FROM public.venue_orders WHERE id = v_so;
  PERFORM pg_temp.ok(v_err IS NULL AND v = false
      AND clock_timestamp() - v_t0 >= interval '1 second'
      AND v_row.paystack_reference = 'mingla_vo_' || v_so || '_padA'
      AND v_row.buyer_status_token_hash = repeat('a', 64)
      AND v_row.url = 'https://checkout.paystack.com/padA',
    format('C9 a second bind behind the first waits, then binds nothing (%s, %s, first error %s)',
      v, v_row.paystack_reference, v_err));
END
$c9$;

-- C10: a card payment finalizing while the venue takes cash. The bill was
-- failed and its PaymentIntent cancelled-and-stamped (committed first).
DO $c10_fixture$
BEGIN
  PERFORM public.issue_3645_tab_send_bill(pg_temp.cc('s:c10'), pg_temp.cc('so:c10'), pg_temp.reprice(1000));
  UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now(),
         stripe_payment_intent_id = 'pi_3645d1cc_c10' WHERE id = pg_temp.cc('so:c10');
  IF NOT public.issue_4490_mark_card_bill_cancelled(pg_temp.cc('so:c10'), pg_temp.cc('s:c10')) THEN
    RAISE EXCEPTION 'C10 setup: the stamp did not land';
  END IF;
END
$c10_fixture$;

DO $c10$
DECLARE
  v_t0 timestamptz;
  v_close jsonb;
  v_err text;
  v_row record;
BEGIN
  PERFORM dblink_connect('issue3645d1_c10', pg_temp.conn());
  PERFORM dblink_send_query('issue3645d1_c10', format($q$
    DO $do$ BEGIN
      PERFORM set_config('role', 'service_role', true);
      PERFORM 1 FROM public.venue_orders WHERE id = %1$L::uuid FOR UPDATE;
      PERFORM pg_sleep(2);
      PERFORM public.pg_venue_order_finalize_payment(%1$L::uuid, 'stripe', 1130, 'GBP', 'pi_3645d1cc_c10');
    END $do$
  $q$, pg_temp.cc('so:c10')));
  PERFORM pg_sleep(0.5);
  IF dblink_is_busy('issue3645d1_c10') <> 1 THEN
    RAISE EXCEPTION 'C10 setup: the finalize session finished too early';
  END IF;
  v_t0 := clock_timestamp();
  PERFORM set_config('request.jwt.claim.sub', '3645d1cc-0000-4000-8000-000000000001', true);
  v_close := public.biz_venue_tab_close(pg_temp.cc('s:c10'), 'venue_collected');
  PERFORM pg_temp.ok(clock_timestamp() - v_t0 < interval '1 second' AND v_close->>'tabState' = 'closed',
    format('C10a the cash close does not wait on the bill being finalized (%s)', v_close->>'tabState'));
END
$c10$;

DO $c10b$
DECLARE
  v_err text;
  v_row record;
BEGIN
  PERFORM * FROM dblink_get_result('issue3645d1_c10', false) AS t(r text);
  v_err := nullif(dblink_error_message('issue3645d1_c10'), 'OK');
  PERFORM dblink_disconnect('issue3645d1_c10');
  SELECT o.payment_status, o.metadata->'provider_money_review'->>'reason' AS reason,
         (SELECT count(*) FROM public.source_refunds sr
           WHERE sr.source_type = 'venue_menu_order' AND sr.source_id = o.id
             AND sr.refund_kind = 'late_payment_no_value') AS refunds,
         (SELECT tab_state FROM public.venue_order_sessions WHERE id = o.session_id) AS tab_state
    INTO v_row
    FROM public.venue_orders o WHERE o.id = pg_temp.cc('so:c10');
  PERFORM pg_temp.ok(v_err IS NULL AND v_row.payment_status = 'paid'
      AND v_row.reason = 'paid_after_tab_moved_on' AND v_row.refunds = 1
      AND v_row.tab_state = 'closed',
    format('C10b the payment then lands on a closed tab: paid, flagged, refunded once (%s, %s, %s refund(s), error %s)',
      v_row.payment_status, v_row.reason, v_row.refunds, v_err));
END
$c10b$;

-- Cleanup. Suite-owned suites share one database, so nothing of this suite
-- may outlive it. Triggers are off for the deletes, keyed on this suite's ids.
BEGIN;
SET LOCAL session_replication_role = replica;
CREATE TEMP TABLE cc_ids(col text, id uuid) ON COMMIT DROP;
INSERT INTO cc_ids SELECT 'brand_id', id FROM public.brands WHERE slug = 'issue-3645-d1cc-brand';
INSERT INTO cc_ids SELECT 'venue_id', id FROM public.venue_listings
  WHERE brand_id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
INSERT INTO cc_ids SELECT 'session_id', id FROM public.venue_order_sessions
  WHERE brand_id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
INSERT INTO cc_ids SELECT 'venue_order_id', id FROM public.venue_orders
  WHERE brand_id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
INSERT INTO cc_ids SELECT 'sale_id', id FROM public.venue_till_sales
  WHERE brand_id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
INSERT INTO cc_ids SELECT 'source_id', id FROM cc_ids WHERE col = 'venue_order_id';
-- #4490 C10: a late payment's refund (its ledger and event rows key on refund_id).
INSERT INTO cc_ids SELECT 'refund_id', sr.id FROM public.source_refunds sr
  WHERE sr.source_type = 'venue_menu_order'
    AND sr.source_id IN (SELECT id FROM cc_ids WHERE col = 'venue_order_id');
INSERT INTO cc_ids SELECT 'account_id', id FROM public.creator_accounts
  WHERE email = 'issue-3645-d1cc-owner@example.test';
INSERT INTO cc_ids SELECT 'user_id', id FROM cc_ids WHERE col = 'account_id';
DO $cleanup$
DECLARE v record;
BEGIN
  FOR v IN
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.data_type = 'uuid'
      AND c.column_name IN (SELECT DISTINCT col FROM cc_ids)
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE %I IN (SELECT id FROM cc_ids WHERE col = %L)',
      v.table_name, v.column_name, v.column_name);
  END LOOP;
  DELETE FROM public.venue_till_sales WHERE id IN (SELECT id FROM cc_ids WHERE col = 'sale_id');
  DELETE FROM public.venue_orders WHERE id IN (SELECT id FROM cc_ids WHERE col = 'venue_order_id');
  DELETE FROM public.venue_order_sessions WHERE id IN (SELECT id FROM cc_ids WHERE col = 'session_id');
  DELETE FROM public.venue_listings WHERE id IN (SELECT id FROM cc_ids WHERE col = 'venue_id');
  DELETE FROM public.brands WHERE id IN (SELECT id FROM cc_ids WHERE col = 'brand_id');
  DELETE FROM public.creator_accounts WHERE id IN (SELECT id FROM cc_ids WHERE col = 'account_id');
  DELETE FROM auth.users WHERE id IN (SELECT id FROM cc_ids WHERE col = 'account_id');
  IF EXISTS (SELECT 1 FROM public.brands WHERE slug = 'issue-3645-d1cc-brand')
     OR EXISTS (SELECT 1 FROM public.venue_orders WHERE id IN (SELECT id FROM cc_ids WHERE col = 'venue_order_id'))
     OR EXISTS (SELECT 1 FROM public.venue_order_sessions WHERE id IN (SELECT id FROM cc_ids WHERE col = 'session_id')) THEN
    RAISE EXCEPTION 'D1 cc cleanup left rows behind';
  END IF;
END
$cleanup$;
COMMIT;
RESET search_path;
DROP SCHEMA issue_3645_d1_cc CASCADE;

\echo 'issue #3645 D1 two-session tab reopen and send_bill paths passed (C1-C10)'
