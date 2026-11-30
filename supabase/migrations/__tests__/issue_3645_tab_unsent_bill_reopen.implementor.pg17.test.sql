-- Issue #3645 bundle D1: executable PostgreSQL 17 proof for migration
-- 20281209003645 (a tab whose bill never went out goes back to open; the bill
-- a waiter sends is priced from the rows it bills), with the reopen as
-- 20281210004490 scopes it to the close attempt that still owns the tab
-- (#4490): its settlement order and its totals.
--
-- Real rows through the real CHECKs and triggers: tabs opened and closed by the
-- real biz_venue_tab_open / biz_venue_tab_close as a real brand owner, the
-- settlement order inserted exactly as venue-order-staff inserts it, the Till
-- adopt trigger left on. One transaction, rolled back.
--
-- MINGLA-INVARIANT: I-3645-TAB-UNSENT-BILL-REOPENS | issue #3645 | a settling bill_to_phone tab whose settlement orders never reached the Mingla rail (none on money_path mingla in any status, none paid, refunded or partial_refund) can go back to open through issue_3645_reopen_unsent_tab_bill, which cancels its venue_collected settlement orders and retires the live idempotency key, so the next close mints a fresh settlement order; a settlement order on the Mingla rail or one that took money is never touched.
-- MINGLA-INVARIANT: I-3645-TAB-SEND-BILL-ONE-WRITER | issue #3645 | issue_3645_tab_send_bill is the only writer that moves a tab settlement order onto the Mingla rail: it locks the session before the order, requires the tab settling on bill_to_phone and a pending venue_collected settlement order of that tab, answers resume and writes nothing for one already pending on the rail, refuses a paid, failed or cancelled one, and writes subtotal_cents with the fees so the generated fee basis matches them.
-- MINGLA-INVARIANT: I-4490-BILL-SENT-ONCE | issue #4490 | a bill-to-phone bill goes to the payment provider once: an order already pending on the Mingla rail is never re-priced (issue_3645_tab_send_bill answers resume), and a Paystack reference, status token and link are bound together only by issue_4490_bind_venue_bill_paystack while none is bound, so a retried or concurrent send hands back the bill that is out.
-- MINGLA-INVARIANT: I-4490-TAB-REOPEN-OWNED-ATTEMPT | issue #4490 | a refused close reopens the tab (issue_3645_reopen_unsent_tab_bill(session, order, attempt, subtotal, tip)) only for the attempt that still owns it: its order is the live settlement order (NULL: none), inserted by this attempt or untouched for 10 minutes, and the pending rounds still sum to its subtotal and tip; anything else answers superseded, and only the attempt's own order is ever cancelled.
--
-- FAILS-ON-REVERT: without 20281209003645 the first call fails (the function
-- does not exist); with a reopen that keeps the old key, R6 fails (the fresh
-- close cannot insert its settlement order); with a send_bill that does not
-- write subtotal_cents, S1 fails on a fee-basis CHECK; with a reopen that lets a
-- failed Mingla bill reopen, R5, S2c and M5 fail; with a reopen that ignores an
-- open tab, R7b fails; with a repair without its per-tab savepoint, M fails;
-- with a send_bill that does not check the rounds' totals, R6x fails; with a
-- repair that does not re-check a candidate under its lock, M9 and M10 fail;
-- with a reopen that ignores which attempt owns the live bill, R8a-R8c fail;
-- with a reopen that does not compare the attempt's totals (#4490,
-- 20281210004490), R10a, R10b and R11a fail; with one that does not check
-- which attempt inserted the live order, R13a, R13b and R14a fail; with one
-- that sums the rounds differently from biz_venue_tab_close, R16a fails;
-- without the #4654 shim, R12 and R17 fail; with a shim that sums every
-- round status, R17d fails; with an open branch without the 10-minute rule,
-- R15c fails.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT coalesce(p_ok, false) THEN RAISE EXCEPTION 'T3645D1 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- Stands in for any failure inside one tab's reopen (M8).
CREATE FUNCTION public.t3645d1_fail_reopen() RETURNS trigger
LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.id::text = current_setting('t3645d1.fail_session', true) AND NEW.tab_state = 'open' THEN
    RAISE EXCEPTION 't3645d1 simulated reopen failure';
  END IF;
  RETURN NEW;
END
$f$;

-- The Till is off: the pad's money actions run (biz_venue_tab_close refuses
-- them while it runs). The adopt trigger fires either way.
UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'VENUE_TILL';

CREATE TEMP TABLE t3645d1_fx (k text PRIMARY KEY, v uuid);

DO $seed$
DECLARE
  v_brand  uuid := '3645d100-0000-4000-8000-000000000002';
  v_venue  uuid := '3645d100-0000-4000-8000-000000000010';
  v_table  uuid := '3645d100-0000-4000-8000-000000000020';
  v_owner  uuid := '3645d100-0000-4000-8000-000000000001';
  v_spot uuid;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  VALUES (v_owner, '00000000-0000-0000-0000-000000000000', 'authenticated',
          'authenticated', 'owner-3645d1@example.test', now(), now());
  INSERT INTO public.creator_accounts (id, created_at) VALUES (v_owner, now());
  INSERT INTO public.brands (id, account_id, name, slug, default_currency,
                             payment_provider, payout_hold_cutover_at, created_at, updated_at)
  VALUES (v_brand, v_owner, 'Issue 3645 D1 Brand', 'issue-3645-d1-brand', 'GBP',
          'stripe', now() - interval '365 days', now(), now());
  INSERT INTO public.venue_listings (id, brand_id, slug, name, lat, lng, venue_category, claim_status)
  VALUES (v_venue, v_brand, 'issue3645d1bistro', 'The D1 Bistro', 51.50, -0.12, 'restaurant', 'verified');
  INSERT INTO public.venue_tables (id, brand_id, venue_id, name, capacity, zone, sort_order)
  VALUES (v_table, v_brand, v_venue, 'Table 7', 4, 'indoor', 1);
  SELECT id INTO v_spot FROM public.qr_spots WHERE venue_table_id = v_table;
  IF v_spot IS NULL THEN
    INSERT INTO public.qr_spots (brand_id, venue_id, kind, venue_table_id, label, serving_venue_id, code)
    VALUES (v_brand, v_venue, 'table', v_table, 'Table 7', v_venue, 'd1q7m3pd2x')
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
  INSERT INTO t3645d1_fx VALUES ('brand', v_brand), ('venue', v_venue), ('spot', v_spot), ('owner', v_owner);
END
$seed$;

CREATE FUNCTION pg_temp.fx(p_k text) RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT v FROM t3645d1_fx WHERE k = p_k $$;

CREATE FUNCTION pg_temp.act_as_owner() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', pg_temp.fx('owner')::text, true);
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.fx('owner'), 'role', 'authenticated')::text, true);
END $$;

CREATE FUNCTION pg_temp.mint_session() RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO public.venue_order_sessions (brand_id, venue_id, qr_spot_id, currency)
  VALUES (pg_temp.fx('brand'), pg_temp.fx('venue'), pg_temp.fx('spot'), 'GBP')
  RETURNING id
$$;

-- A round exactly as venue-order-staff `create` writes it.
CREATE FUNCTION pg_temp.mint_round(p_session uuid, p_subtotal int, p_service int DEFAULT 0)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.venue_orders (
    session_id, brand_id, venue_id, qr_spot_id, spot_label_at_order, source, taken_by_user_id,
    money_path, currency, subtotal_cents, service_charge_bps, service_charge_cents,
    tip_cents, effective_take_rate_bps, service_fee_bps, mingla_fee_cents,
    platform_service_fee_cents, pass_mingla_fee, pass_service_fee, pass_tax,
    buyer_subtotal_cents, tax_amount_cents, total_cents,
    payment_status, idempotency_key, metadata
  ) VALUES (
    p_session, pg_temp.fx('brand'), pg_temp.fx('venue'), pg_temp.fx('spot'), 'Table 7', 'staff',
    pg_temp.fx('owner'), 'venue_collected', 'GBP', p_subtotal, 0, p_service,
    0, 0, 0, 0, 0, false, false, false,
    p_subtotal + p_service, 0, p_subtotal + p_service,
    'pending', 'idem:3645d1:' || gen_random_uuid()::text, '{"unsettled_staff_order": true}'::jsonb
  ) RETURNING id
$$;

-- The settlement order venue-order-staff inserts after a bill_to_phone close:
-- venue_collected, pending, keyed on the session (no ON CONFLICT: a taken key
-- raises, which is what R6 checks).
CREATE FUNCTION pg_temp.insert_settlement(p_session uuid, p_close jsonb)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.venue_orders (
    session_id, brand_id, venue_id, qr_spot_id, source, taken_by_user_id, buyer_name,
    money_path, currency, subtotal_cents, list_subtotal_cents, discount_cents,
    service_charge_bps, service_charge_cents, tip_cents, effective_take_rate_bps,
    service_fee_bps, mingla_fee_cents, platform_service_fee_cents, pass_mingla_fee,
    pass_service_fee, pass_tax, buyer_subtotal_cents, tax_amount_cents, total_cents,
    payment_status, idempotency_key, metadata
  ) VALUES (
    p_session, pg_temp.fx('brand'), pg_temp.fx('venue'), pg_temp.fx('spot'), 'staff',
    pg_temp.fx('owner'), NULL, 'venue_collected', 'GBP',
    (p_close->>'outstandingSubtotalCents')::int, NULL, 0, 0,
    (p_close->>'outstandingServiceChargeCents')::int, (p_close->>'outstandingTipCents')::int,
    0, 0, 0, 0, false, false, false,
    (p_close->>'outstandingSubtotalCents')::int + (p_close->>'outstandingServiceChargeCents')::int, 0,
    (p_close->>'outstandingSubtotalCents')::int + (p_close->>'outstandingServiceChargeCents')::int
      + (p_close->>'outstandingTipCents')::int,
    'pending', 'venue_tab_settlement:' || p_session::text,
    jsonb_build_object('tab_settlement', true, 'settles_session_id', p_session)
  ) RETURNING id
$$;

-- The reprice billToPhone computes (Stripe, 10% take rate, 3% service fee,
-- both passed to the buyer), keyed by column name.
CREATE FUNCTION pg_temp.reprice(p_subtotal int, p_service int, p_tip int)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'money_path', 'mingla', 'provider', 'stripe', 'stripe_account_id', 'acct_3645d1',
    'currency', 'GBP', 'subtotal_cents', p_subtotal, 'service_charge_cents', p_service,
    'tip_cents', p_tip, 'effective_take_rate_bps', 1000, 'service_fee_bps', 300,
    'mingla_fee_cents', round((p_subtotal + p_service)::numeric * 1000 / 10000)::int,
    'platform_service_fee_cents', round((p_subtotal + p_service)::numeric * 300 / 10000)::int,
    'pass_mingla_fee', true, 'pass_service_fee', true, 'pass_tax', false,
    'buyer_subtotal_cents', (p_subtotal + p_service)
      + round((p_subtotal + p_service)::numeric * 1000 / 10000)::int
      + round((p_subtotal + p_service)::numeric * 300 / 10000)::int,
    'tax_amount_cents', 0,
    'total_cents', (p_subtotal + p_service)
      + round((p_subtotal + p_service)::numeric * 1000 / 10000)::int
      + round((p_subtotal + p_service)::numeric * 300 / 10000)::int + p_tip,
    'pricing_breakdown', jsonb_build_object('engine', 'test'),
    'buyer_name', 'Amara', 'buyer_email', 'amara@example.test',
    'buyer_phone_e164', '+447700900123', 'buyer_status_token_hash', repeat('c', 64),
    'metadata', jsonb_build_object('settlement_method', 'bill_to_phone'))
$$;

-- A tab with rounds, opened and closed for the phone by the owner, plus the
-- settlement order the edge inserts. Returns the session; the order is 'so:<k>'.
CREATE FUNCTION pg_temp.settling_tab(p_k text, p_subtotal int, p_service int DEFAULT 0)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_s uuid := pg_temp.mint_session();
  v_close jsonb;
BEGIN
  PERFORM pg_temp.mint_round(v_s, p_subtotal, p_service);
  PERFORM pg_temp.act_as_owner();
  PERFORM public.biz_venue_tab_open(v_s);
  v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');
  INSERT INTO t3645d1_fx VALUES ('s:' || p_k, v_s), ('so:' || p_k, pg_temp.insert_settlement(v_s, v_close));
  RETURN v_s;
END $$;

CREATE FUNCTION pg_temp.o(p_id uuid) RETURNS public.venue_orders
LANGUAGE sql STABLE AS $$ SELECT * FROM public.venue_orders WHERE id = p_id $$;
CREATE FUNCTION pg_temp.s(p_id uuid) RETURNS public.venue_order_sessions
LANGUAGE sql STABLE AS $$ SELECT * FROM public.venue_order_sessions WHERE id = p_id $$;
-- The tab's live settlement order (the one holding the session's key): what
-- the close attempt that owns the tab passes to the reopen.
CREATE FUNCTION pg_temp.live(p_session uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT id FROM public.venue_orders
  WHERE session_id = p_session AND idempotency_key = 'venue_tab_settlement:' || p_session::text
$$;
-- The tab's pending rounds as biz_venue_tab_close sums them.
CREATE FUNCTION pg_temp.rounds_subtotal(p_session uuid) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(subtotal_cents), 0) FROM public.venue_orders
  WHERE session_id = p_session AND money_path = 'venue_collected' AND payment_status = 'pending'
    AND coalesce(metadata->>'tab_settlement', '') <> 'true'
$$;
CREATE FUNCTION pg_temp.rounds_tip(p_session uuid) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(tip_cents), 0) FROM public.venue_orders
  WHERE session_id = p_session AND money_path = 'venue_collected' AND payment_status = 'pending'
    AND coalesce(metadata->>'tab_settlement', '') <> 'true'
$$;
-- A refused attempt whose totals are the tab as it stands (#4490: the reopen
-- takes the attempt's settlement order, its attempt id and the totals it
-- closed). The fixture orders carry no close_attempt_id, so the attempt id is
-- NULL: the attempt that inserted them.
CREATE FUNCTION pg_temp.reopen(p_session uuid, p_order uuid) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT public.issue_3645_reopen_unsent_tab_bill(
    p_session, p_order, NULL, pg_temp.rounds_subtotal(p_session), pg_temp.rounds_tip(p_session))
$$;

-- ===========================================================================
-- R. Reopen.
-- ===========================================================================
DO $r1$
DECLARE
  v_s uuid := pg_temp.settling_tab('r1', 2400, 300);
  v_so uuid := pg_temp.fx('so:r1');
  v jsonb;
  v_again jsonb;
BEGIN
  PERFORM pg_temp.ok((pg_temp.s(v_s)).tab_state = 'settling' AND (pg_temp.o(v_so)).money_path = 'venue_collected',
    'R0 fixture: a bill_to_phone close left the tab settling with one venue_collected settlement order');
  v := pg_temp.reopen(v_s, pg_temp.live(v_s));
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 1}'::jsonb,
    'R1 an unsent bill reopens the tab: ' || v::text);
  PERFORM pg_temp.ok((pg_temp.s(v_s)).tab_state = 'open' AND (pg_temp.s(v_s)).settlement_method IS NULL
      AND (pg_temp.s(v_s)).closed_at IS NULL AND (pg_temp.s(v_s)).closed_by_user_id IS NULL,
    'R1b the tab is open with no settlement method and no close stamps');
  PERFORM pg_temp.ok((pg_temp.o(v_so)).payment_status = 'cancelled'
      AND (pg_temp.o(v_so)).fulfillment_status = 'cancelled'
      AND (pg_temp.o(v_so)).cancelled_at IS NOT NULL
      AND (pg_temp.o(v_so)).idempotency_key = 'venue_tab_settlement:' || v_s || ':retired:' || v_so
      AND (pg_temp.o(v_so)).metadata->>'tab_settlement' = 'true',
    'R1c the leftover settlement order is cancelled, its key retired, its marker kept');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.venue_orders
                      WHERE session_id = v_s AND payment_status = 'pending'
                        AND coalesce(metadata->>'tab_settlement', '') <> 'true') = 1,
    'R1d the round stays pending on the open tab');
  v_again := pg_temp.reopen(v_s, pg_temp.live(v_s));
  PERFORM pg_temp.ok(v_again = '{"reopened": false, "reason": "not_settling", "retired": 0}'::jsonb
      AND (pg_temp.o(v_so)).idempotency_key = 'venue_tab_settlement:' || v_s || ':retired:' || v_so,
    'R2 a second call is a no-op: ' || v_again::text);
END
$r1$;

DO $r3$
DECLARE
  v_none uuid := pg_temp.mint_session();
  v_open uuid := pg_temp.mint_session();
  v_closed uuid := pg_temp.mint_session();
  v_voided uuid := pg_temp.mint_session();
  v_till uuid;
  v jsonb;
BEGIN
  PERFORM pg_temp.ok(pg_temp.reopen(gen_random_uuid(), NULL)
      = '{"reopened": false, "reason": "not_found"}'::jsonb,
    'R3a an unknown session: not_found');
  PERFORM pg_temp.ok(pg_temp.reopen(v_none, pg_temp.live(v_none))
      = '{"reopened": false, "reason": "not_settling"}'::jsonb
      AND (pg_temp.s(v_none)).tab_state = 'none',
    'R3b a session with no tab: not_settling, untouched');
  PERFORM pg_temp.act_as_owner();
  PERFORM public.biz_venue_tab_open(v_open);
  PERFORM pg_temp.ok(pg_temp.reopen(v_open, pg_temp.live(v_open))
      = '{"reopened": false, "reason": "not_settling", "retired": 0}'::jsonb
      AND (pg_temp.s(v_open)).tab_state = 'open',
    'R3c an open tab: not_settling, untouched');
  PERFORM pg_temp.mint_round(v_closed, 1000);
  PERFORM public.biz_venue_tab_open(v_closed);
  PERFORM public.biz_venue_tab_close(v_closed, 'venue_collected');
  PERFORM pg_temp.ok(pg_temp.reopen(v_closed, pg_temp.live(v_closed))
      = '{"reopened": false, "reason": "not_settling"}'::jsonb
      AND (pg_temp.s(v_closed)).tab_state = 'closed'
      AND (pg_temp.s(v_closed)).settlement_method = 'venue_collected',
    'R3d a closed tab: not_settling, untouched');
  PERFORM public.biz_venue_tab_open(v_voided);
  UPDATE public.venue_order_sessions
     SET tab_state = 'voided', closed_at = now(), closed_by_user_id = pg_temp.fx('owner')
   WHERE id = v_voided;
  PERFORM pg_temp.ok(pg_temp.reopen(v_voided, pg_temp.live(v_voided))
      = '{"reopened": false, "reason": "not_settling"}'::jsonb
      AND (pg_temp.s(v_voided)).tab_state = 'voided',
    'R3e a voided tab: not_settling, untouched');
  -- Settling, but not on bill_to_phone (a check the Till settled).
  v_till := pg_temp.settling_tab('till', 1500);
  UPDATE public.venue_order_sessions SET settlement_method = 'till' WHERE id = v_till;
  PERFORM pg_temp.ok(pg_temp.reopen(v_till, pg_temp.live(v_till))
      = '{"reopened": false, "reason": "not_settling"}'::jsonb
      AND (pg_temp.s(v_till)).tab_state = 'settling'
      AND (pg_temp.o(pg_temp.fx('so:till'))).payment_status = 'pending'
      AND (pg_temp.o(pg_temp.fx('so:till'))).idempotency_key = 'venue_tab_settlement:' || v_till,
    'R3f settling with settlement_method till: not_settling, untouched');
END
$r3$;

-- A bill that is out or has taken money never reopens.
DO $r4$
DECLARE
  v_s uuid;
  v_so uuid;
  v_status text;
  v jsonb;
BEGIN
  FOREACH v_status IN ARRAY ARRAY['pending', 'paid', 'refunded', 'partial_refund'] LOOP
    v_s := pg_temp.settling_tab('out_' || v_status, 2000, 200);
    v_so := pg_temp.fx('so:out_' || v_status);
    PERFORM public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(2000, 200, 0));
    IF v_status <> 'pending' THEN
      -- Straight to the status (the finalize path would close the tab; the
      -- point is a settling tab whose bill already took money).
      UPDATE public.venue_orders
         SET payment_status = v_status, confirmed_at = now(),
             stripe_payment_intent_id = 'pi_3645d1_' || v_status,
             refunded_amount_cents = CASE v_status WHEN 'refunded' THEN total_cents
                                                   WHEN 'partial_refund' THEN 100 ELSE 0 END
       WHERE id = v_so;
    END IF;
    v := pg_temp.reopen(v_s, pg_temp.live(v_s));
    PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "bill_out"}'::jsonb
        AND (pg_temp.s(v_s)).tab_state = 'settling'
        AND (pg_temp.s(v_s)).settlement_method = 'bill_to_phone'
        AND (pg_temp.o(v_so)).payment_status = v_status
        AND (pg_temp.o(v_so)).idempotency_key = 'venue_tab_settlement:' || v_s,
      'R4 a Mingla bill ' || v_status || ' keeps the tab settling, untouched: ' || v::text);
  END LOOP;
END
$r4$;

-- A Mingla bill that failed or was cancelled is NOT reopened: the provider
-- intent may still be paid by the guest, and finalize would then mark a
-- retired row paid on an open tab.
DO $r5$
DECLARE
  v_s uuid;
  v_so uuid;
  v_status text;
  v jsonb;
BEGIN
  FOREACH v_status IN ARRAY ARRAY['failed', 'cancelled'] LOOP
    v_s := pg_temp.settling_tab('mingla_' || v_status, 1800);
    v_so := pg_temp.fx('so:mingla_' || v_status);
    PERFORM public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(1800, 0, 0));
    UPDATE public.venue_orders
       SET payment_status = v_status,
           failed_at = CASE WHEN v_status = 'failed' THEN now() END,
           cancelled_at = CASE WHEN v_status = 'cancelled' THEN now() END,
           stripe_payment_intent_id = 'pi_3645d1_mingla_' || v_status
     WHERE id = v_so;
    v := pg_temp.reopen(v_s, pg_temp.live(v_s));
    PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "bill_out"}'::jsonb
        AND (pg_temp.s(v_s)).tab_state = 'settling'
        AND (pg_temp.s(v_s)).settlement_method = 'bill_to_phone'
        AND (pg_temp.o(v_so)).payment_status = v_status
        AND (pg_temp.o(v_so)).money_path = 'mingla'
        AND (pg_temp.o(v_so)).idempotency_key = 'venue_tab_settlement:' || v_s,
      'R5 a ' || v_status || ' Mingla bill keeps the tab settling, untouched: ' || v::text);
  END LOOP;
END
$r5$;

-- A venue_collected settlement order already cancelled but still holding the
-- live key is retired too, so the next close can insert its own.
DO $r5c$
DECLARE
  v_s uuid := pg_temp.settling_tab('vc_cancelled', 1700);
  v_so uuid := pg_temp.fx('so:vc_cancelled');
  v_close jsonb;
  v jsonb;
BEGIN
  UPDATE public.venue_orders
     SET payment_status = 'cancelled', cancelled_at = now(), fulfillment_status = 'cancelled'
   WHERE id = v_so;
  v := pg_temp.reopen(v_s, pg_temp.live(v_s));
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 1}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'open'
      AND (pg_temp.o(v_so)).idempotency_key = 'venue_tab_settlement:' || v_s || ':retired:' || v_so,
    'R5c a cancelled venue_collected settlement order holding the live key is retired: ' || v::text);
  PERFORM pg_temp.act_as_owner();
  v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');
  PERFORM pg_temp.ok(pg_temp.insert_settlement(v_s, v_close) <> v_so,
    'R5d the next close inserts its own settlement order');
END
$r5c$;

-- Settling with no settlement order at all (the edge stopped before its insert).
DO $r5b$
DECLARE
  v_s uuid := pg_temp.mint_session();
  v jsonb;
BEGIN
  PERFORM pg_temp.mint_round(v_s, 900);
  PERFORM pg_temp.act_as_owner();
  PERFORM public.biz_venue_tab_open(v_s);
  PERFORM public.biz_venue_tab_close(v_s, 'bill_to_phone');
  v := pg_temp.reopen(v_s, NULL);
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 0}'::jsonb AND (pg_temp.s(v_s)).tab_state = 'open',
    'R5b a settling tab with no settlement order reopens: ' || v::text);
END
$r5b$;

-- Reopen, add a round, close again: a NEW settlement order with the new
-- totals, which send_bill moves onto the Mingla rail through every CHECK.
DO $r6$
DECLARE
  v_s uuid := pg_temp.settling_tab('again', 2400, 300);
  v_old uuid := pg_temp.fx('so:again');
  v_close jsonb;
  v_new uuid;
  v jsonb;
  v_row public.venue_orders;
BEGIN
  PERFORM pg_temp.reopen(v_s, pg_temp.live(v_s));
  PERFORM pg_temp.mint_round(v_s, 1200, 150);
  PERFORM pg_temp.act_as_owner();
  v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');
  PERFORM pg_temp.ok((v_close->>'outstandingSubtotalCents')::int = 3600
      AND (v_close->>'outstandingServiceChargeCents')::int = 450,
    'R6a the fresh close bills both rounds, not the retired bill: ' || v_close::text);
  v_new := pg_temp.insert_settlement(v_s, v_close);
  PERFORM pg_temp.ok(v_new <> v_old AND (pg_temp.o(v_new)).idempotency_key = 'venue_tab_settlement:' || v_s,
    'R6b the fresh close inserts a NEW settlement order under the freed key');
  -- A slow close A carried the totals from before the reopen (2400 + 300); its
  -- late insert found this newer settlement order. Its send is refused.
  v := public.issue_3645_tab_send_bill(v_s, v_new, pg_temp.reprice(2400, 300, 0));
  PERFORM pg_temp.ok(v = '{"ok": false, "reason": "totals_changed"}'::jsonb
      AND (pg_temp.o(v_new)).money_path = 'venue_collected'
      AND (pg_temp.o(v_new)).subtotal_cents = 3600 AND (pg_temp.o(v_new)).payment_status = 'pending'
      AND (pg_temp.o(v_new)).buyer_status_token_hash IS NULL,
    'R6x a stale send with the totals from before the reopen (2400) answers totals_changed and writes nothing: ' || v::text);
  v := public.issue_3645_tab_send_bill(v_s, v_new, pg_temp.reprice(3600, 450, 0));
  v_row := pg_temp.o(v_new);
  PERFORM pg_temp.ok(v = '{"ok": true}'::jsonb AND v_row.money_path = 'mingla' AND v_row.provider = 'stripe'
      AND v_row.subtotal_cents = 3600 AND v_row.service_charge_cents = 450 AND v_row.fee_basis_cents = 4050
      AND v_row.mingla_fee_cents = 405 AND v_row.platform_service_fee_cents = 122
      AND v_row.buyer_subtotal_cents = 4577 AND v_row.total_cents = 4577
      AND v_row.payment_status = 'pending' AND v_row.buyer_status_token_hash = repeat('c', 64)
      AND v_row.metadata->>'tab_settlement' = 'true'
      AND v_row.metadata->>'settles_session_id' = v_s::text
      AND v_row.metadata->>'settlement_method' = 'bill_to_phone',
    'R6c send_bill moves the fresh bill onto the Mingla rail with the new totals: ' || v::text);
  PERFORM pg_temp.ok(pg_temp.reopen(v_s, pg_temp.live(v_s))
      = '{"reopened": false, "reason": "bill_out"}'::jsonb,
    'R6d once that bill is out the tab no longer reopens');
END
$r6$;

-- A failed or cancelled Mingla bill: the staff copy says "close it as paid at
-- the venue". A retried phone close answers the rounds again but cannot mint a
-- new bill (the failed row holds the live key, so the edge finds it, and
-- send_bill answers order_failed); a cash close works and pays the rounds.
DO $f1$
DECLARE
  v_s uuid;
  v_so uuid;
  v_status text;
  v jsonb;
  v_retry jsonb;
  v_raised text;
BEGIN
  FOREACH v_status IN ARRAY ARRAY['failed', 'cancelled'] LOOP
    v_s := pg_temp.settling_tab('fb_' || v_status, 2300, 200);
    v_so := pg_temp.fx('so:fb_' || v_status);
    PERFORM public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(2300, 200, 0));
    UPDATE public.venue_orders
       SET payment_status = v_status,
           failed_at = CASE WHEN v_status = 'failed' THEN now() END,
           cancelled_at = CASE WHEN v_status = 'cancelled' THEN now() END,
           stripe_payment_intent_id = 'pi_3645d1_fb_' || v_status
     WHERE id = v_so;
    PERFORM pg_temp.act_as_owner();
    v_retry := public.biz_venue_tab_close(v_s, 'bill_to_phone');
    PERFORM pg_temp.ok(v_retry->>'tabState' = 'settling'
        AND (v_retry->>'outstandingSubtotalCents')::int = 2300
        AND (v_retry->>'outstandingServiceChargeCents')::int = 200
        AND (pg_temp.s(v_s)).tab_state = 'settling',
      'F1 ' || v_status || ': a retried phone close answers settling with the rounds (2,300 + 200)');
    BEGIN
      PERFORM pg_temp.insert_settlement(v_s, v_retry);
      v_raised := 'none';
    EXCEPTION WHEN unique_violation THEN
      v_raised := 'unique_violation';
    END;
    PERFORM pg_temp.ok(v_raised = 'unique_violation',
      'F2 ' || v_status || ': its settlement insert hits the live key the ' || v_status || ' bill holds (' || v_raised || ')');
    PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(2300, 200, 0))
        = '{"ok": false, "reason": "order_failed"}'::jsonb,
      'F3 ' || v_status || ': so the edge''s send on that bill answers order_failed');
    BEGIN
      v := public.biz_venue_tab_close(v_s, 'venue_collected');
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'T3645D1 FAIL: F4 % : the cash close raised % (%)', v_status, SQLERRM, SQLSTATE;
    END;
    PERFORM pg_temp.ok(v->>'tabState' = 'closed'
        AND (pg_temp.s(v_s)).tab_state = 'closed'
        AND (pg_temp.s(v_s)).settlement_method = 'venue_collected'
        AND (SELECT bool_and(payment_status = 'paid') FROM public.venue_orders
             WHERE session_id = v_s AND coalesce(metadata->>'tab_settlement', '') <> 'true')
        AND (pg_temp.o(v_so)).payment_status = v_status AND (pg_temp.o(v_so)).money_path = 'mingla',
      'F4 ' || v_status || ': "close it as paid at the venue" works: tab closed, rounds paid, the bill left ' || v_status);
  END LOOP;
END
$f1$;

-- A stray settlement order: close B passed biz_venue_tab_close, close A was
-- refused and reopened the tab, then B inserted its settlement order on the
-- open tab. B's send is refused (and the edge never reopens on that refusal);
-- when B is refused before its send for its own reason, its reopen on the open
-- tab retires its own row and nobody else's.
DO $r7$
DECLARE
  v_s uuid := pg_temp.mint_session();
  v_close_b jsonb;
  v_stray uuid;
  v jsonb;
  v_close jsonb;
  v_next uuid;
BEGIN
  PERFORM pg_temp.mint_round(v_s, 2200);
  PERFORM pg_temp.act_as_owner();
  PERFORM public.biz_venue_tab_open(v_s);
  PERFORM public.biz_venue_tab_close(v_s, 'bill_to_phone');           -- close A
  v_close_b := public.biz_venue_tab_close(v_s, 'bill_to_phone');      -- close B (retry)
  PERFORM pg_temp.reopen(v_s, NULL);        -- A refused before its insert, reopens
  v_stray := pg_temp.insert_settlement(v_s, v_close_b);               -- B's insert lands late
  PERFORM pg_temp.ok((pg_temp.s(v_s)).tab_state = 'open'
      AND public.issue_3645_tab_send_bill(v_s, v_stray, pg_temp.reprice(2200, 0, 0))
          = '{"ok": false, "reason": "tab_not_settling"}'::jsonb
      AND (pg_temp.o(v_stray)).money_path = 'venue_collected',
    'R7a B''s settlement order on the reopened tab cannot be sent');
  -- Another attempt's call (no order of its own) leaves B's row alone.
  v := pg_temp.reopen(v_s, NULL);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "not_settling", "retired": 0}'::jsonb
      AND (pg_temp.o(v_stray)).payment_status = 'pending'
      AND (pg_temp.o(v_stray)).idempotency_key = 'venue_tab_settlement:' || v_s,
    'R7a2 a reopen with no order on the open tab retires nothing: ' || v::text);
  v := pg_temp.reopen(v_s, v_stray);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "not_settling", "retired": 1}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'open'
      AND (pg_temp.o(v_stray)).payment_status = 'cancelled'
      AND (pg_temp.o(v_stray)).idempotency_key = 'venue_tab_settlement:' || v_s || ':retired:' || v_stray,
    'R7b B''s own reopen on the open tab retires its stray settlement order: ' || v::text);
  v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');
  v_next := pg_temp.insert_settlement(v_s, v_close);
  PERFORM pg_temp.ok(v_next <> v_stray
      AND public.issue_3645_tab_send_bill(v_s, v_next, pg_temp.reprice(2200, 0, 0)) = '{"ok": true}'::jsonb,
    'R7c the next close mints and sends its own bill');
END
$r7$;

-- The reopen belongs to the close attempt that owns the tab's live settlement
-- order (#4654 review). Close A is slow; the tab is reopened, a round added,
-- and close C mints and is about to send a fresh bill. When A is then refused,
-- its reopen (with its retired order, or with none) must leave C's bill alone.
DO $r8$
DECLARE
  v_s uuid := pg_temp.settling_tab('stale', 2000, 0);
  v_a uuid := pg_temp.fx('so:stale');
  v_close jsonb;
  v_c uuid;
  v jsonb;
BEGIN
  PERFORM pg_temp.ok(pg_temp.reopen(v_s, v_a)
      = '{"reopened": true, "retired": 1}'::jsonb,
    'R8 fixture: the first refusal reopens its own bill');
  PERFORM pg_temp.mint_round(v_s, 500);
  PERFORM pg_temp.act_as_owner();
  v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');
  v_c := pg_temp.insert_settlement(v_s, v_close);
  -- A, still holding its retired order, is refused now.
  v := pg_temp.reopen(v_s, v_a);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "superseded"}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'settling'
      AND (pg_temp.o(v_c)).payment_status = 'pending'
      AND (pg_temp.o(v_c)).idempotency_key = 'venue_tab_settlement:' || v_s,
    'R8a a stale attempt with a retired order answers superseded; the newer bill is untouched: ' || v::text);
  -- An attempt refused before it had an order, while C holds the live one.
  v := pg_temp.reopen(v_s, NULL);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "superseded"}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'settling'
      AND (pg_temp.o(v_c)).payment_status = 'pending',
    'R8b an attempt with no order answers superseded while the tab has a live bill: ' || v::text);
  -- An order that is not this tab's settlement order at all.
  v := pg_temp.reopen(v_s, gen_random_uuid());
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "superseded"}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'settling',
    'R8c an unknown order answers superseded: ' || v::text);
  -- So C's send goes through with the new totals (2,000 + 500).
  v := public.issue_3645_tab_send_bill(v_s, v_c, pg_temp.reprice(2500, 0, 0));
  PERFORM pg_temp.ok(v = '{"ok": true}'::jsonb
      AND (pg_temp.o(v_c)).money_path = 'mingla' AND (pg_temp.o(v_c)).subtotal_cents = 2500,
    'R8d the newer close sends its bill: ' || v::text);
  -- And C, refused before its send, would still reopen its own bill.
  PERFORM pg_temp.ok(pg_temp.reopen(v_s, v_c)
      = '{"reopened": false, "reason": "bill_out"}'::jsonb,
    'R8e once that bill is out, even its owner cannot reopen');
END
$r8$;

DO $r9$
DECLARE
  v_s uuid := pg_temp.settling_tab('own', 1800, 0);
  v_own uuid := pg_temp.fx('so:own');
  v jsonb;
BEGIN
  v := pg_temp.reopen(v_s, v_own);
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 1}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'open'
      AND (pg_temp.o(v_own)).idempotency_key = 'venue_tab_settlement:' || v_s || ':retired:' || v_own,
    'R9 the attempt that owns the live bill reopens it: ' || v::text);
END
$r9$;

-- #4490 (20281210004490): the live order alone does not prove ownership. A
-- stale close whose insert landed late REPLAYS the newer close's order by its
-- key, so it holds the live order too; its totals (from before the newer
-- round) are what tell it apart.
DO $r10$
DECLARE
  v_s uuid := pg_temp.settling_tab('replay', 2000, 0);
  v_close jsonb;
  v_c uuid;
  v jsonb;
BEGIN
  PERFORM pg_temp.reopen(v_s, pg_temp.fx('so:replay'));        -- B refused, reopens its own
  PERFORM pg_temp.mint_round(v_s, 500);
  PERFORM pg_temp.act_as_owner();
  v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');  -- C closes (2,500)
  v_c := pg_temp.insert_settlement(v_s, v_close);
  -- A replayed C's order and is refused before its send (its own buyer
  -- details, or the provider minimum on its smaller total).
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_c, NULL, 2000, 0);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "superseded"}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'settling'
      AND (pg_temp.o(v_c)).payment_status = 'pending'
      AND (pg_temp.o(v_c)).idempotency_key = 'venue_tab_settlement:' || v_s,
    'R10a a stale attempt holding the live order with the old totals (2,000 vs 2,500) answers superseded: ' || v::text);
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_c, NULL, 2500, 75);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "superseded"}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'settling',
    'R10b a tip that is not the rounds'' tip (75 vs 0) answers superseded: ' || v::text);
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_c, NULL, 2500, NULL);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "invalid_attempt"}'::jsonb
      AND public.issue_3645_reopen_unsent_tab_bill(v_s, v_c, NULL, NULL, 0)
          = '{"reopened": false, "reason": "invalid_attempt"}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'settling',
    'R10c an attempt with no totals answers invalid_attempt, untouched: ' || v::text);
  -- C itself refused before its send: its own order and totals reopen it.
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_c, NULL, 2500, 0);
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 1}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'open'
      AND (pg_temp.o(v_c)).idempotency_key = 'venue_tab_settlement:' || v_s || ':retired:' || v_c,
    'R10d the attempt that owns the order and the totals reopens: ' || v::text);
END
$r10$;

-- The mirror: A's stale insert lands first, and C replays A's order.
DO $r11$
DECLARE
  v_s uuid := pg_temp.settling_tab('mirror', 2000, 0);
  v_close jsonb;
  v_x uuid;
  v jsonb;
BEGIN
  PERFORM pg_temp.reopen(v_s, pg_temp.fx('so:mirror'));        -- B refused, reopens its own
  PERFORM pg_temp.mint_round(v_s, 500);
  PERFORM pg_temp.act_as_owner();
  v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');  -- C closes (2,500)
  v_x := pg_temp.insert_settlement(v_s, jsonb_build_object(     -- A's late insert, old totals
    'outstandingSubtotalCents', 2000, 'outstandingServiceChargeCents', 0, 'outstandingTipCents', 0));
  PERFORM pg_temp.ok(pg_temp.live(v_s) = v_x, 'R11 fixture: A''s order holds the live key; C will replay it');
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_x, NULL, 2000, 0);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "superseded"}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'settling' AND (pg_temp.o(v_x)).payment_status = 'pending',
    'R11a A refused before its send: superseded, its order left for C: ' || v::text);
  v := public.issue_3645_tab_send_bill(v_s, v_x, pg_temp.reprice(2500, 0, 0));
  PERFORM pg_temp.ok(v = '{"ok": true}'::jsonb
      AND (pg_temp.o(v_x)).money_path = 'mingla' AND (pg_temp.o(v_x)).subtotal_cents = 2500,
    'R11b C sends that order with the tab''s totals: ' || v::text);
END
$r11$;

DO $r12$
BEGIN
  PERFORM pg_temp.ok(to_regprocedure('public.issue_3645_reopen_unsent_tab_bill(uuid,uuid,text,bigint,bigint)') IS NOT NULL
      AND to_regprocedure('public.issue_3645_reopen_unsent_tab_bill(uuid)') IS NOT NULL
      AND (SELECT count(*) FROM pg_proc WHERE proname = 'issue_3645_reopen_unsent_tab_bill'
             AND pronamespace = 'public'::regnamespace) = 2,
    'R12 the attempt-scoped reopen and the #4654 shim are the only two');
  PERFORM pg_temp.ok(position('issue_3645_reopen_unsent_tab_bill(p_session_id, v_live, v_attempt, v_subtotal, v_tip)'
                              IN pg_get_functiondef('public.issue_3645_reopen_unsent_tab_bill(uuid)'::regprocedure)) > 0,
    'R12b the shim delegates to the scoped reopen');
END
$r12$;

-- #4490 review: holding the live order with the same totals still does not
-- prove ownership (a double tap, a second pad, a stale close that replayed the
-- order by its key). Only the attempt that inserted it owns it, or anyone once
-- nobody has touched it for 10 minutes (its attempt died before reopening).
DO $r13$
DECLARE
  v_s uuid := pg_temp.settling_tab('tok', 1800, 0);
  v_so uuid := pg_temp.fx('so:tok');
  v jsonb;
BEGIN
  UPDATE public.venue_orders SET metadata = metadata || '{"close_attempt_id": "attempt-c"}'::jsonb WHERE id = v_so;
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_so, 'attempt-a', 1800, 0);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "superseded"}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'settling'
      AND (pg_temp.o(v_so)).payment_status = 'pending'
      AND (pg_temp.o(v_so)).idempotency_key = 'venue_tab_settlement:' || v_s,
    'R13a a close that replayed another attempt''s order, same totals: superseded, untouched: ' || v::text);
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_so, NULL, 1800, 0);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "superseded"}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'settling',
    'R13b a caller with no attempt id against a stamped order: superseded: ' || v::text);
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_so, 'attempt-c', 1800, 0);
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 1}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'open',
    'R13c the attempt that inserted the order reopens: ' || v::text);
END
$r13$;

DO $r14$
DECLARE
  v_s uuid := pg_temp.settling_tab('tok_dead', 1700, 0);
  v_so uuid := pg_temp.fx('so:tok_dead');
  v jsonb;
BEGIN
  UPDATE public.venue_orders SET metadata = metadata || '{"close_attempt_id": "attempt-dead"}'::jsonb WHERE id = v_so;
  SET LOCAL session_replication_role = replica;
  UPDATE public.venue_orders SET updated_at = now() - interval '9 minutes' WHERE id = v_so;
  SET LOCAL session_replication_role = origin;
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_so, 'attempt-retry', 1700, 0);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "superseded"}'::jsonb,
    'R14a another attempt''s order touched 9 minutes ago is still theirs: ' || v::text);
  SET LOCAL session_replication_role = replica;
  UPDATE public.venue_orders SET updated_at = now() - interval '11 minutes' WHERE id = v_so;
  SET LOCAL session_replication_role = origin;
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_so, 'attempt-retry', 1700, 0);
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 1}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'open',
    'R14b an order nobody touched for 11 minutes (its attempt died) is reopened by a retry: ' || v::text);
END
$r14$;

-- The open-tab branch retires only the attempt's own stray order.
DO $r15$
DECLARE
  v_s uuid := pg_temp.mint_session();
  v_stray uuid;
  v jsonb;
BEGIN
  PERFORM pg_temp.mint_round(v_s, 1300);
  PERFORM pg_temp.act_as_owner();
  PERFORM public.biz_venue_tab_open(v_s);
  v_stray := pg_temp.insert_settlement(v_s, jsonb_build_object(
    'outstandingSubtotalCents', 1300, 'outstandingServiceChargeCents', 0, 'outstandingTipCents', 0));
  UPDATE public.venue_orders SET metadata = metadata || '{"close_attempt_id": "attempt-b"}'::jsonb WHERE id = v_stray;
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_stray, 'attempt-a', 1300, 0);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "not_settling", "retired": 0}'::jsonb
      AND (pg_temp.o(v_stray)).payment_status = 'pending',
    'R15a another attempt''s stray order on an open tab is left: ' || v::text);
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_stray, 'attempt-b', 1300, 0);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "not_settling", "retired": 1}'::jsonb
      AND (pg_temp.o(v_stray)).payment_status = 'cancelled',
    'R15b its own attempt retires it: ' || v::text);
  -- Another attempt's stray nobody touched for 11 minutes (its attempt died).
  v_stray := pg_temp.insert_settlement(v_s, jsonb_build_object(
    'outstandingSubtotalCents', 1300, 'outstandingServiceChargeCents', 0, 'outstandingTipCents', 0));
  UPDATE public.venue_orders SET metadata = metadata || '{"close_attempt_id": "attempt-dead"}'::jsonb WHERE id = v_stray;
  SET LOCAL session_replication_role = replica;
  UPDATE public.venue_orders SET updated_at = now() - interval '11 minutes' WHERE id = v_stray;
  SET LOCAL session_replication_role = origin;
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_stray, 'attempt-a', 1300, 0);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "not_settling", "retired": 1}'::jsonb
      AND (pg_temp.o(v_stray)).payment_status = 'cancelled',
    'R15c another attempt''s stray untouched for 11 minutes is retired: ' || v::text);
END
$r15$;

-- The reopen sums the rounds exactly as biz_venue_tab_close does: a tab with
-- a cancelled and a paid round reopens with the totals the close returned.
DO $r16$
DECLARE
  v_s uuid := pg_temp.mint_session();
  v_void uuid;
  v_paid uuid;
  v_close jsonb;
  v_so uuid;
  v jsonb;
BEGIN
  PERFORM pg_temp.mint_round(v_s, 1500);
  v_void := pg_temp.mint_round(v_s, 400);
  v_paid := pg_temp.mint_round(v_s, 300);
  UPDATE public.venue_orders SET payment_status = 'cancelled', cancelled_at = now() WHERE id = v_void;
  UPDATE public.venue_orders SET payment_status = 'paid', confirmed_at = now() WHERE id = v_paid;
  PERFORM pg_temp.act_as_owner();
  PERFORM public.biz_venue_tab_open(v_s);
  v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');
  PERFORM pg_temp.ok((v_close->>'outstandingSubtotalCents')::int = 1500,
    'R16 fixture: the close bills only the pending round (1,500): ' || v_close::text);
  v_so := pg_temp.insert_settlement(v_s, v_close);
  v := public.issue_3645_reopen_unsent_tab_bill(v_s, v_so, NULL,
    (v_close->>'outstandingSubtotalCents')::bigint, (v_close->>'outstandingTipCents')::bigint);
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 1}'::jsonb AND (pg_temp.s(v_s)).tab_state = 'open',
    'R16a the owner, with the totals the close returned, reopens: ' || v::text);
END
$r16$;

-- The #4654 shim: an edge rolled back to #4654 (or the #3645 repair) still
-- reopens a refused tab, for its live order as it stands.
DO $r17$
DECLARE
  v_s uuid := pg_temp.settling_tab('shim', 1600, 0);
  v_so uuid := pg_temp.fx('so:shim');
  v_out uuid := pg_temp.settling_tab('shim_out', 1400, 0);
  v jsonb;
BEGIN
  UPDATE public.venue_orders SET metadata = metadata || '{"close_attempt_id": "attempt-old"}'::jsonb WHERE id = v_so;
  v := public.issue_3645_reopen_unsent_tab_bill(v_s);
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 1}'::jsonb
      AND (pg_temp.s(v_s)).tab_state = 'open'
      AND (pg_temp.o(v_so)).idempotency_key = 'venue_tab_settlement:' || v_s || ':retired:' || v_so,
    'R17a the one-argument shim reopens a refused tab: ' || v::text);
  PERFORM public.issue_3645_tab_send_bill(v_out, pg_temp.fx('so:shim_out'), pg_temp.reprice(1400, 0, 0));
  v := public.issue_3645_reopen_unsent_tab_bill(v_out);
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "bill_out"}'::jsonb
      AND (pg_temp.s(v_out)).tab_state = 'settling',
    'R17b and never one whose bill is out: ' || v::text);
  PERFORM pg_temp.ok(public.issue_3645_reopen_unsent_tab_bill(gen_random_uuid())
      = '{"reopened": false, "reason": "not_found"}'::jsonb,
    'R17c an unknown session: not_found');
END
$r17$;

-- The shim sums the rounds as biz_venue_tab_close does (pending only).
DO $r17d$
DECLARE
  v_s uuid := pg_temp.mint_session();
  v_void uuid;
  v_paid uuid;
  v_close jsonb;
  v jsonb;
BEGIN
  PERFORM pg_temp.mint_round(v_s, 1500);
  v_void := pg_temp.mint_round(v_s, 400);
  v_paid := pg_temp.mint_round(v_s, 300);
  UPDATE public.venue_orders SET payment_status = 'cancelled', cancelled_at = now() WHERE id = v_void;
  UPDATE public.venue_orders SET payment_status = 'paid', confirmed_at = now() WHERE id = v_paid;
  PERFORM pg_temp.act_as_owner();
  PERFORM public.biz_venue_tab_open(v_s);
  v_close := public.biz_venue_tab_close(v_s, 'bill_to_phone');
  PERFORM pg_temp.insert_settlement(v_s, v_close);
  v := public.issue_3645_reopen_unsent_tab_bill(v_s);
  PERFORM pg_temp.ok(v = '{"reopened": true, "retired": 1}'::jsonb AND (pg_temp.s(v_s)).tab_state = 'open',
    'R17d the shim reopens a tab with a cancelled and a paid round: ' || v::text);
END
$r17d$;

-- ===========================================================================
-- S. send_bill.
-- ===========================================================================
DO $s1$
DECLARE
  v_s uuid := pg_temp.settling_tab('send', 2000, 0);
  v_so uuid := pg_temp.fx('so:send');
  v_other uuid := pg_temp.settling_tab('send_other', 1000, 0);
  v_round uuid;
  v_open uuid := pg_temp.mint_session();
  v_open_so uuid;
  v_f uuid;
  v_fo uuid;
  v jsonb;
  v_raised text;
  v_before jsonb;
BEGIN
  -- The old PostgREST reprice never wrote subtotal_cents: the fees for a new
  -- basis on an old subtotal break the fee-basis CHECK.
  BEGIN
    UPDATE public.venue_orders
       SET money_path = 'mingla', provider = 'stripe', effective_take_rate_bps = 1000,
           service_fee_bps = 300, mingla_fee_cents = 250, platform_service_fee_cents = 75,
           pass_mingla_fee = true, pass_service_fee = true,
           buyer_subtotal_cents = 2825, total_cents = 2825
     WHERE id = v_so;
    v_raised := 'none';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_raised = CONSTRAINT_NAME;
  END;
  PERFORM pg_temp.ok(v_raised IN ('venue_orders_fee_from_basis', 'venue_orders_buyer_subtotal_shape'),
    'S0 control: repricing to a new basis without subtotal_cents violates ' || v_raised);
  -- A settlement order whose own subtotal is stale (1500) while the rounds sum
  -- to 2000: a reprice for any other subtotal is refused and writes nothing.
  UPDATE public.venue_orders SET subtotal_cents = 1500, buyer_subtotal_cents = 1500, total_cents = 1500
   WHERE id = v_so;
  v := public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(2500, 0, 0));
  PERFORM pg_temp.ok(v = '{"ok": false, "reason": "totals_changed"}'::jsonb
      AND (pg_temp.o(v_so)).money_path = 'venue_collected' AND (pg_temp.o(v_so)).subtotal_cents = 1500,
    'S1a a reprice whose subtotal is not the rounds'' sum (2500 vs 2000): totals_changed, untouched');
  PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(2000, 0, 75))
      = '{"ok": false, "reason": "totals_changed"}'::jsonb
      AND (pg_temp.o(v_so)).money_path = 'venue_collected',
    'S1b a reprice whose tip is not the rounds'' tip (75 vs 0): totals_changed, untouched');
  v := public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(2000, 0, 0));
  PERFORM pg_temp.ok(v = '{"ok": true}'::jsonb AND (pg_temp.o(v_so)).subtotal_cents = 2000
      AND (pg_temp.o(v_so)).fee_basis_cents = 2000 AND (pg_temp.o(v_so)).total_cents = 2260,
    'S1 send_bill writes subtotal_cents with the fees (stale 1500 -> basis 2000): ' || v::text);
  -- #4490: a retried close RESUMES the same bill (#1792) and never re-prices
  -- it: re-pricing rewrote the buyer and status token, and the edge then sent
  -- the bill to the provider a second time. Every column is unchanged.
  v_before := to_jsonb(pg_temp.o(v_so));
  v := public.issue_3645_tab_send_bill(v_s, v_so,
    pg_temp.reprice(2000, 0, 0) || '{"buyer_name": "Amara Retry", "buyer_status_token_hash": "retry-hash", "total_cents": 9999}'::jsonb);
  PERFORM pg_temp.ok(v = '{"ok": true, "resume": true}'::jsonb
      AND to_jsonb(pg_temp.o(v_so)) = v_before
      AND (pg_temp.o(v_so)).money_path = 'mingla'
      AND (pg_temp.o(v_so)).buyer_name IS DISTINCT FROM 'Amara Retry'
      AND (SELECT count(*) FROM public.venue_orders
           WHERE session_id = v_s AND metadata->>'tab_settlement' = 'true') = 1,
    'S2 a retried send on a pending Mingla bill answers resume and writes nothing: ' || v::text);
  -- The totals check still runs first: a stale close with old totals is still
  -- refused, not handed the bill.
  PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(1500, 0, 0))
      = '{"ok": false, "reason": "totals_changed"}'::jsonb
      AND to_jsonb(pg_temp.o(v_so)) = v_before,
    'S2b a stale send on a Mingla bill is still totals_changed, untouched');
  -- Paid, failed or cancelled: never re-priced (a tab of its own).
  v_f := pg_temp.settling_tab('send_failed', 1900, 0);
  v_fo := pg_temp.fx('so:send_failed');
  PERFORM public.issue_3645_tab_send_bill(v_f, v_fo, pg_temp.reprice(1900, 0, 0));
  UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now() WHERE id = v_fo;
  PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(v_f, v_fo, pg_temp.reprice(1900, 0, 0))
      = '{"ok": false, "reason": "order_failed"}'::jsonb
      AND (pg_temp.o(v_fo)).payment_status = 'failed',
    'S2b a failed Mingla bill is refused by send_bill: order_failed');
  v := pg_temp.reopen(v_f, pg_temp.live(v_f));
  PERFORM pg_temp.ok(v = '{"reopened": false, "reason": "bill_out"}'::jsonb
      AND (pg_temp.s(v_f)).tab_state = 'settling'
      AND (pg_temp.o(v_fo)).payment_status = 'failed'
      AND (pg_temp.o(v_fo)).idempotency_key = 'venue_tab_settlement:' || v_f,
    'S2c that failed bill is not reopened either: bill_out, untouched');
  UPDATE public.venue_orders SET payment_status = 'cancelled', cancelled_at = now() WHERE id = v_fo;
  PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(v_f, v_fo, pg_temp.reprice(1900, 0, 0))
      = '{"ok": false, "reason": "order_failed"}'::jsonb,
    'S2e a cancelled Mingla bill is refused by send_bill: order_failed');
  UPDATE public.venue_orders SET payment_status = 'paid', confirmed_at = now() WHERE id = v_so;
  PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(2600, 0, 0))
      = '{"ok": false, "reason": "order_not_sendable"}'::jsonb
      AND (pg_temp.o(v_so)).payment_status = 'paid',
    'S2d a paid bill is refused by send_bill: order_not_sendable');
  PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(v_s, pg_temp.fx('so:send_other'), pg_temp.reprice(1000, 0, 0))
      = '{"ok": false, "reason": "order_not_sendable"}'::jsonb
      AND (pg_temp.o(pg_temp.fx('so:send_other'))).money_path = 'venue_collected',
    'S3 another tab''s settlement order: order_not_sendable, untouched');
  SELECT id INTO v_round FROM public.venue_orders
  WHERE session_id = v_other AND coalesce(metadata->>'tab_settlement', '') <> 'true';
  PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(v_other, v_round, pg_temp.reprice(1000, 0, 0))
      = '{"ok": false, "reason": "order_not_sendable"}'::jsonb
      AND (pg_temp.o(v_round)).money_path = 'venue_collected',
    'S4 a round (not a settlement order): order_not_sendable, untouched');
  PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(gen_random_uuid(), v_so, pg_temp.reprice(1000, 0, 0))
      = '{"ok": false, "reason": "tab_not_settling"}'::jsonb
      AND public.issue_3645_tab_send_bill(v_other, gen_random_uuid(), pg_temp.reprice(1000, 0, 0))
      = '{"ok": false, "reason": "order_not_sendable"}'::jsonb,
    'S5 an unknown session: tab_not_settling; an unknown order: order_not_sendable');
  -- A tab that is open again (its old bill retired) cannot send one.
  PERFORM pg_temp.act_as_owner();
  PERFORM pg_temp.mint_round(v_open, 700);
  PERFORM public.biz_venue_tab_open(v_open);
  v_open_so := pg_temp.insert_settlement(v_open, jsonb_build_object(
    'outstandingSubtotalCents', 700, 'outstandingServiceChargeCents', 0, 'outstandingTipCents', 0));
  PERFORM pg_temp.ok(public.issue_3645_tab_send_bill(v_open, v_open_so, pg_temp.reprice(700, 0, 0))
      = '{"ok": false, "reason": "tab_not_settling"}'::jsonb
      AND (pg_temp.o(v_open_so)).money_path = 'venue_collected',
    'S6 a tab that is not settling: tab_not_settling, untouched');
  PERFORM pg_temp.ok(
    public.issue_3645_tab_send_bill(v_other, pg_temp.fx('so:send_other'),
      pg_temp.reprice(1000, 0, 0) || '{"money_path": "venue_collected"}') = '{"ok": false, "reason": "invalid_reprice"}'::jsonb
    AND public.issue_3645_tab_send_bill(v_other, pg_temp.fx('so:send_other'),
      pg_temp.reprice(1000, 0, 0) || '{"payment_status": "paid"}') = '{"ok": false, "reason": "invalid_reprice"}'::jsonb
    AND public.issue_3645_tab_send_bill(v_other, pg_temp.fx('so:send_other'),
      pg_temp.reprice(1000, 0, 0) || '{"metadata": "x"}') = '{"ok": false, "reason": "invalid_reprice"}'::jsonb
    AND public.issue_3645_tab_send_bill(v_other, pg_temp.fx('so:send_other'), NULL) = '{"ok": false, "reason": "invalid_reprice"}'::jsonb
    AND (pg_temp.o(pg_temp.fx('so:send_other'))).money_path = 'venue_collected',
    'S7 a reprice off the Mingla rail, with a column outside the list, or with non-object metadata: invalid_reprice');
  -- A reprice that breaks a CHECK raises and changes nothing.
  BEGIN
    PERFORM public.issue_3645_tab_send_bill(v_other, pg_temp.fx('so:send_other'),
      pg_temp.reprice(1000, 0, 0) || '{"mingla_fee_cents": 1}');
    v_raised := 'none';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_raised = CONSTRAINT_NAME;
  END;
  PERFORM pg_temp.ok(v_raised IN ('venue_orders_fee_from_basis', 'venue_orders_buyer_subtotal_shape')
      AND (pg_temp.o(pg_temp.fx('so:send_other'))).money_path = 'venue_collected',
    'S8 a reprice whose fee does not match its basis raises ' || v_raised);
END
$s1$;

-- ===========================================================================
-- V. Reopen, then close for cash.
-- ===========================================================================
DO $v1$
DECLARE
  v_s uuid := pg_temp.settling_tab('cash', 3000, 0);
  v_so uuid := pg_temp.fx('so:cash');
  v jsonb;
BEGIN
  PERFORM pg_temp.reopen(v_s, pg_temp.live(v_s));
  PERFORM pg_temp.act_as_owner();
  v := public.biz_venue_tab_close(v_s, 'venue_collected');
  PERFORM pg_temp.ok(v->>'tabState' = 'closed' AND (pg_temp.s(v_s)).tab_state = 'closed'
      AND (pg_temp.s(v_s)).settlement_method = 'venue_collected'
      AND (pg_temp.o(v_so)).payment_status = 'cancelled'
      AND (SELECT bool_and(payment_status = 'paid') FROM public.venue_orders
           WHERE session_id = v_s AND coalesce(metadata->>'tab_settlement', '') <> 'true'),
    'V1 a reopened tab closes for cash: rounds paid, the retired bill stays cancelled');
  PERFORM pg_temp.ok((SELECT state = 'paid' AND settled_outside = 'venue_collected'
                      FROM public.venue_till_sales WHERE session_id = v_s),
    'V2 its Till check closes with it (paid outside the Till)');
END
$v1$;

-- ===========================================================================
-- T. The Till adopt trigger and the tab summaries.
-- ===========================================================================
DO $t1$
DECLARE
  v_s uuid;
  v_so uuid := gen_random_uuid();
  v_sale public.venue_till_sales;
  v_kept uuid := pg_temp.settling_tab('kept_sale', 1100, 0);
  v_kept_sale uuid;
  v_tabs jsonb;
BEGIN
  -- A tab that went settling before the Till existed: no check yet.
  INSERT INTO public.venue_order_sessions (brand_id, venue_id, qr_spot_id, currency,
    tab_state, opened_by_user_id, settlement_method)
  VALUES (pg_temp.fx('brand'), pg_temp.fx('venue'), NULL, 'GBP', 'settling', pg_temp.fx('owner'), 'bill_to_phone')
  RETURNING id INTO v_s;
  PERFORM pg_temp.mint_round(v_s, 1600, 200);
  PERFORM pg_temp.mint_round(v_s, 400, 0);
  v_so := pg_temp.insert_settlement(v_s, jsonb_build_object(
    'outstandingSubtotalCents', 2000, 'outstandingServiceChargeCents', 200, 'outstandingTipCents', 0));
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.venue_till_sales WHERE session_id = v_s),
    'T0 fixture: a settling tab with no Till check');
  PERFORM pg_temp.reopen(v_s, pg_temp.live(v_s));
  SELECT * INTO v_sale FROM public.venue_till_sales WHERE session_id = v_s;
  PERFORM pg_temp.ok((SELECT count(*) FROM public.venue_till_sales WHERE session_id = v_s) = 1
      AND v_sale.state = 'open' AND v_sale.total_due_minor = 2200
      AND NOT EXISTS (SELECT 1 FROM public.venue_till_lines WHERE sale_id = v_sale.id AND venue_order_id = v_so)
      AND (SELECT count(*) FROM public.venue_till_lines WHERE sale_id = v_sale.id AND kind = 'menu_round') = 2,
    'T1 reopening adopts the tab into one Till check, priced from its rounds (2,200), never the settlement order');
  -- A tab that already has its check keeps that one check.
  v_kept_sale := (SELECT id FROM public.venue_till_sales WHERE session_id = v_kept);
  PERFORM pg_temp.reopen(v_kept, pg_temp.live(v_kept));
  PERFORM pg_temp.ok(v_kept_sale IS NOT NULL
      AND (SELECT array_agg(id) FROM public.venue_till_sales WHERE session_id = v_kept) = ARRAY[v_kept_sale],
    'T2 a tab with a check keeps exactly that check');

  PERFORM pg_temp.act_as_owner();
  v_tabs := public.biz_venue_tab_summaries(pg_temp.fx('brand'))->'tabs';
  PERFORM pg_temp.ok(EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_tabs) t
      WHERE t->>'sessionId' = v_s::text AND t->>'tabState' = 'open'
        AND (t->>'roundCount')::int = 2 AND (t->>'outstandingTotalCents')::int = 2200),
    'T3 the pad reads the reopened tab open, with the rounds-only total (2,200)');
END
$t1$;

-- ===========================================================================
-- P. Privileges.
-- ===========================================================================
DO $p1$
DECLARE
  v_fn text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.issue_3645_reopen_unsent_tab_bill(uuid,uuid,text,bigint,bigint)',
                              'public.issue_3645_reopen_unsent_tab_bill(uuid)',
                              'public.issue_3645_tab_send_bill(uuid,uuid,jsonb)'] LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('anon', v_fn, 'EXECUTE')
        AND NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
        AND has_function_privilege('service_role', v_fn, 'EXECUTE')
        AND (SELECT prosecdef AND proconfig @> ARRAY['search_path=public, pg_temp']
             FROM pg_proc WHERE oid = v_fn::regprocedure),
      'P1 ' || v_fn || ': service_role only, SECURITY DEFINER, pinned search_path');
  END LOOP;
  PERFORM pg_temp.ok(NOT has_function_privilege('service_role', 'public.issue_3645_repair_unsent_tab_bill_one(uuid)', 'EXECUTE')
      AND NOT has_function_privilege('authenticated', 'public.issue_3645_repair_unsent_tab_bill_one(uuid)', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'public.issue_3645_repair_unsent_tab_bill_one(uuid)', 'EXECUTE'),
    'P3 the one-tab repair step is owner only');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.issue_3645_repair_unsent_tab_bills()', 'EXECUTE')
      AND NOT has_function_privilege('authenticated', 'public.issue_3645_repair_unsent_tab_bills()', 'EXECUTE')
      AND NOT has_function_privilege('service_role', 'public.issue_3645_repair_unsent_tab_bills()', 'EXECUTE'),
    'P2 the repair is owner only');
END
$p1$;

-- ===========================================================================
-- M. The one-time repair.
-- ===========================================================================
DO $m1$
DECLARE
  v_old uuid := pg_temp.settling_tab('repair_old', 1300, 0);
  v_fresh uuid := pg_temp.settling_tab('repair_fresh', 1400, 0);
  v_out uuid := pg_temp.settling_tab('repair_out', 1500, 0);
  v_busy uuid := pg_temp.settling_tab('repair_busy', 1600, 0);
  v_failed uuid := pg_temp.settling_tab('repair_failed', 1700, 0);
  v_adopt uuid;
  v_adopt_so uuid;
  v_raises uuid := pg_temp.settling_tab('repair_raises', 1900, 0);
  v_old_sale uuid;
  v_n jsonb;
BEGIN
  PERFORM public.issue_3645_tab_send_bill(v_out, pg_temp.fx('so:repair_out'), pg_temp.reprice(1500, 0, 0));
  PERFORM public.issue_3645_tab_send_bill(v_failed, pg_temp.fx('so:repair_failed'), pg_temp.reprice(1700, 0, 0));
  UPDATE public.venue_orders SET payment_status = 'failed', failed_at = now()
   WHERE id = pg_temp.fx('so:repair_failed');
  -- A tab that went settling before the Till existed: the repair's reopen adopts it.
  INSERT INTO public.venue_order_sessions (brand_id, venue_id, qr_spot_id, currency,
    tab_state, opened_by_user_id, settlement_method)
  VALUES (pg_temp.fx('brand'), pg_temp.fx('venue'), NULL, 'GBP', 'settling', pg_temp.fx('owner'), 'bill_to_phone')
  RETURNING id INTO v_adopt;
  PERFORM pg_temp.mint_round(v_adopt, 2100, 0);
  v_adopt_so := pg_temp.insert_settlement(v_adopt, jsonb_build_object(
    'outstandingSubtotalCents', 2100, 'outstandingServiceChargeCents', 0, 'outstandingTipCents', 0));
  v_old_sale := (SELECT id FROM public.venue_till_sales WHERE session_id = v_old);
  -- One tab whose reopen raises (a trigger standing in for any failure).
  PERFORM set_config('t3645d1.fail_session', v_raises::text, true);
  CREATE TRIGGER t3645d1_fail_reopen BEFORE UPDATE OF tab_state ON public.venue_order_sessions
    FOR EACH ROW EXECUTE FUNCTION public.t3645d1_fail_reopen();
  -- Age the rows (the updated_at triggers would stamp now()).
  SET LOCAL session_replication_role = replica;
  UPDATE public.venue_order_sessions SET updated_at = now() - interval '2 hours'
   WHERE id IN (v_old, v_out, v_busy, v_failed, v_adopt, v_raises);
  UPDATE public.venue_orders SET updated_at = now() - interval '2 hours'
   WHERE id IN (pg_temp.fx('so:repair_old'), pg_temp.fx('so:repair_out'), pg_temp.fx('so:repair_failed'),
                v_adopt_so, pg_temp.fx('so:repair_raises'));
  SET LOCAL session_replication_role = origin;
  v_n := public.issue_3645_repair_unsent_tab_bills();
  DROP TRIGGER t3645d1_fail_reopen ON public.venue_order_sessions;
  PERFORM pg_temp.ok((v_n->>'reopened')::int >= 2 AND (v_n->>'failed')::int >= 1
      AND (pg_temp.s(v_old)).tab_state = 'open'
      AND (pg_temp.o(pg_temp.fx('so:repair_old'))).payment_status = 'cancelled',
    'M1 a tab stuck for two hours with no bill out reopens (repair ' || v_n::text || ')');
  PERFORM pg_temp.ok(v_old_sale IS NOT NULL
      AND (SELECT array_agg(id) FROM public.venue_till_sales WHERE session_id = v_old) = ARRAY[v_old_sale],
    'M6 a repaired tab that already held a Till check keeps exactly that check');
  PERFORM pg_temp.ok((pg_temp.s(v_adopt)).tab_state = 'open'
      AND (SELECT count(*) FROM public.venue_till_sales WHERE session_id = v_adopt) = 1
      AND (SELECT total_due_minor FROM public.venue_till_sales WHERE session_id = v_adopt) = 2100
      AND NOT EXISTS (SELECT 1 FROM public.venue_till_lines WHERE venue_order_id = v_adopt_so),
    'M7 a repaired tab with no Till check is adopted into one, priced from its rounds');
  PERFORM pg_temp.ok((pg_temp.s(v_raises)).tab_state = 'settling'
      AND (pg_temp.o(pg_temp.fx('so:repair_raises'))).payment_status = 'pending'
      AND (pg_temp.o(pg_temp.fx('so:repair_raises'))).idempotency_key = 'venue_tab_settlement:' || v_raises,
    'M8 a tab whose reopen raises is counted as failed and left settling, untouched; the rest still reopen');
  PERFORM pg_temp.ok((pg_temp.s(v_fresh)).tab_state = 'settling'
      AND (pg_temp.o(pg_temp.fx('so:repair_fresh'))).payment_status = 'pending',
    'M2 a tab that went settling just now is left alone');
  PERFORM pg_temp.ok((pg_temp.s(v_out)).tab_state = 'settling'
      AND (pg_temp.o(pg_temp.fx('so:repair_out'))).money_path = 'mingla',
    'M3 an old tab whose bill is out is left alone');
  PERFORM pg_temp.ok((pg_temp.s(v_busy)).tab_state = 'settling'
      AND (pg_temp.o(pg_temp.fx('so:repair_busy'))).payment_status = 'pending',
    'M4 an old tab whose settlement order changed just now is left alone');
  PERFORM pg_temp.ok((pg_temp.s(v_failed)).tab_state = 'settling'
      AND (pg_temp.o(pg_temp.fx('so:repair_failed'))).payment_status = 'failed'
      AND (pg_temp.o(pg_temp.fx('so:repair_failed'))).idempotency_key = 'venue_tab_settlement:' || v_failed,
    'M5 an old tab whose Mingla bill failed is left alone');
END
$m1$;

-- The repair decides each candidate again under its lock: a tab a waiter
-- touched after the candidate list was read is skipped, untouched.
DO $m2$
DECLARE
  v_fresh_session uuid := pg_temp.settling_tab('one_session', 1100, 0);
  v_fresh_order uuid := pg_temp.settling_tab('one_order', 1200, 0);
  v_still uuid := pg_temp.settling_tab('one_still', 1300, 0);
  v text;
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.venue_order_sessions SET updated_at = now() - interval '2 hours'
   WHERE id IN (v_fresh_session, v_fresh_order, v_still);
  UPDATE public.venue_orders SET updated_at = now() - interval '2 hours'
   WHERE id IN (pg_temp.fx('so:one_session'), pg_temp.fx('so:one_order'), pg_temp.fx('so:one_still'));
  SET LOCAL session_replication_role = origin;
  -- After the list: a waiter's retry touches the session (its updated_at
  -- trigger stamps now) and another touches a settlement order.
  UPDATE public.venue_order_sessions SET last_order_at = now() WHERE id = v_fresh_session;
  UPDATE public.venue_orders SET buyer_name = 'Retry' WHERE id = pg_temp.fx('so:one_order');
  v := public.issue_3645_repair_unsent_tab_bill_one(v_fresh_session);
  PERFORM pg_temp.ok(v = 'skipped' AND (pg_temp.s(v_fresh_session)).tab_state = 'settling'
      AND (pg_temp.o(pg_temp.fx('so:one_session'))).payment_status = 'pending'
      AND (pg_temp.o(pg_temp.fx('so:one_session'))).idempotency_key = 'venue_tab_settlement:' || v_fresh_session,
    'M9 a candidate whose session changed after the list is skipped, untouched (' || v || ')');
  v := public.issue_3645_repair_unsent_tab_bill_one(v_fresh_order);
  PERFORM pg_temp.ok(v = 'skipped' AND (pg_temp.s(v_fresh_order)).tab_state = 'settling'
      AND (pg_temp.o(pg_temp.fx('so:one_order'))).payment_status = 'pending',
    'M10 a candidate whose settlement order changed after the list is skipped, untouched (' || v || ')');
  v := public.issue_3645_repair_unsent_tab_bill_one(v_still);
  PERFORM pg_temp.ok(v = 'reopened' AND (pg_temp.s(v_still)).tab_state = 'open',
    'M11 a candidate that still qualifies under its lock is reopened (' || v || ')');
END
$m2$;

-- ===========================================================================
-- B. #4490: the Paystack bind (20281212004490).
-- ===========================================================================
DO $b1$
DECLARE
  v_s uuid := pg_temp.settling_tab('bind', 2000, 0);
  v_so uuid := pg_temp.fx('so:bind');
  v_c uuid := pg_temp.settling_tab('bind_card', 1000, 0);
  v_co uuid := pg_temp.fx('so:bind_card');
  v_vc uuid := pg_temp.settling_tab('bind_cash', 1000, 0);
  v_vco uuid := pg_temp.fx('so:bind_cash');
  v_ref text;
  v_before jsonb;
  v_raised text;
  v_bad record;
  v_bound boolean;
BEGIN
  PERFORM public.issue_3645_tab_send_bill(v_s, v_so, pg_temp.reprice(2000, 0, 0)
    || '{"provider": "paystack", "stripe_account_id": null, "currency": "NGN"}'::jsonb);
  PERFORM public.issue_3645_tab_send_bill(v_c, v_co, pg_temp.reprice(1000, 0, 0));
  v_ref := 'mingla_vo_' || v_so || '_abc';
  PERFORM pg_temp.ok((pg_temp.o(v_so)).provider = 'paystack' AND (pg_temp.o(v_so)).paystack_reference IS NULL,
    'B0 fixture: a pending Paystack bill on the rail with no reference');

  -- (pg_temp.o reads the statement's snapshot: write, then check.)
  v_bound := public.issue_4490_bind_venue_bill_paystack(
    v_so, v_ref, repeat('a', 64), 'https://checkout.paystack.com/first');
  PERFORM pg_temp.ok(v_bound
      AND (pg_temp.o(v_so)).paystack_reference = v_ref
      AND (pg_temp.o(v_so)).buyer_status_token_hash = repeat('a', 64)
      AND (pg_temp.o(v_so)).metadata->'payment_continuation'
          = jsonb_build_object('authorization_url', 'https://checkout.paystack.com/first', 'reference', v_ref)
      AND (pg_temp.o(v_so)).metadata->>'tab_settlement' = 'true'
      AND (pg_temp.o(v_so)).metadata->>'settlement_method' = 'bill_to_phone',
    'B1 the first bind writes reference, token and link together; the settlement marker stays');

  v_before := to_jsonb(pg_temp.o(v_so));
  v_bound := public.issue_4490_bind_venue_bill_paystack(
    v_so, 'mingla_vo_' || v_so || '_second', repeat('b', 64), 'https://checkout.paystack.com/second');
  PERFORM pg_temp.ok(NOT v_bound AND to_jsonb(pg_temp.o(v_so)) = v_before,
    'B2 a second bind answers false and changes nothing: the first bill stands');

  v_bound := public.issue_4490_bind_venue_bill_paystack(
    v_co, 'mingla_vo_' || v_co || '_x', repeat('a', 64), 'https://checkout.paystack.com/x');
  PERFORM pg_temp.ok(NOT v_bound AND (pg_temp.o(v_co)).paystack_reference IS NULL,
    'B3 a Stripe bill is never bound to Paystack');
  v_bound := public.issue_4490_bind_venue_bill_paystack(
    v_vco, 'mingla_vo_' || v_vco || '_x', repeat('a', 64), 'https://checkout.paystack.com/x');
  PERFORM pg_temp.ok(NOT v_bound AND (pg_temp.o(v_vco)).paystack_reference IS NULL,
    'B4 a venue_collected order is never bound');
  UPDATE public.venue_orders SET paystack_reference = NULL, payment_status = 'failed', failed_at = now()
   WHERE id = v_so;
  v_bound := public.issue_4490_bind_venue_bill_paystack(
    v_so, 'mingla_vo_' || v_so || '_y', repeat('a', 64), 'https://checkout.paystack.com/y');
  PERFORM pg_temp.ok(NOT v_bound AND (pg_temp.o(v_so)).paystack_reference IS NULL,
    'B5 a failed bill is never bound');

  FOR v_bad IN SELECT * FROM (VALUES
      ('another order''s reference', 'mingla_vo_' || v_co || '_z', repeat('a', 64), 'https://checkout.paystack.com/z'),
      ('a reference without the prefix', v_so || '_z', repeat('a', 64), 'https://checkout.paystack.com/z'),
      ('a hash that is not sha256 hex', 'mingla_vo_' || v_so || '_z', 'not-a-hash', 'https://checkout.paystack.com/z'),
      ('a link off Paystack', 'mingla_vo_' || v_so || '_z', repeat('a', 64), 'https://evil.example/pay'),
      ('a plain-http Paystack link', 'mingla_vo_' || v_so || '_z', repeat('a', 64), 'http://checkout.paystack.com/z'),
      ('a NULL link', 'mingla_vo_' || v_so || '_z', repeat('a', 64), NULL)) AS x(label, ref, hash, url)
  LOOP
    BEGIN
      PERFORM public.issue_4490_bind_venue_bill_paystack(v_so, v_bad.ref, v_bad.hash, v_bad.url);
      v_raised := 'none';
    EXCEPTION WHEN invalid_parameter_value THEN
      v_raised := '22023';
    END;
    PERFORM pg_temp.ok(v_raised = '22023', 'B6 ' || v_bad.label || ' is refused (22023)');
  END LOOP;

  PERFORM pg_temp.ok(
    NOT has_function_privilege('anon', 'public.issue_4490_bind_venue_bill_paystack(uuid,text,text,text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_4490_bind_venue_bill_paystack(uuid,text,text,text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.issue_4490_bind_venue_bill_paystack(uuid,text,text,text)', 'EXECUTE'),
    'B7 the bind is service_role only');
END
$b1$;

ROLLBACK;
\echo 'issue #3645 D1 tab unsent bill reopen: implementor suite passed'
