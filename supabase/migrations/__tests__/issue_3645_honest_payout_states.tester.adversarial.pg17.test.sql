\set ON_ERROR_STOP on

-- Issue #3645 honest payout states — tester adversarial proof for
-- 20281208013645_issue_3645_honest_payout_states.sql (I-3645-HONEST-PAYOUT-STATE,
-- declared in issue_3645_honest_payout_states.implementor.pg17.test.sql).
-- Angles the implementor suite does not take. Everything is rolled back.
--
--   T1  overrun boundary at exactly clear date + 2 days in a NON-UTC session
--       (America/Los_Angeles), on the real 77Events dates
--   T2  a Paystack Mingla-side hold with a stray provider_available_on stays
--       late_on_us; the clear-date RPCs refuse it
--   T3  blocked_balance -> in_flight -> blocked_balance keeps the date over
--       two claim ticks; pending and cancelled_event clear it
--   T4  Tinoe's Yard shape: five Paystack float holds -> one episode with the
--       exact total 4,297,500 kobo; Harmattan is its own episode
--   T5  77Events lifecycle on the host read: on_its_way + a Stripe
--       available_on clear date at 00:00Z five days from now, then released ->
--       paid with clears_at null, and the provider hold never opens a late
--       episode inside its window
--
-- Fixed dates (T1, T3) are only compared with each other or with an explicit
-- "now" argument, never with the real clock. Anything the host read measures
-- against now() (T5) is relative to now(): a fixed clear date (2026-12-02) went
-- late_on_us once the real clock passed it plus 2 days.
--   T6  a paused brand: every hold (incl. a provider hold) reads paused and
--       opens no episode
--   T7  NGN and USD late at once: two episodes, one per currency
--   T8  a late total of 0 (two zero-net late holds) never opens an episode
--   T9  still late while one release pays: the episode does not reset and no
--       second notice is claimable; full recovery then re-lateness opens a
--       second, distinct, claimable episode
--
-- FAILS-ON-REVERT: without the migration T1/T5 fail (no 6-argument
-- classifier, no clears_at) and T2/T4 fail (Paystack holds read sending_today
-- for 8 hours; no episode table).

BEGIN;
SET LOCAL TIME ZONE 'America/Los_Angeles';

CREATE FUNCTION pg_temp.tx_assert(p_ok boolean, p_message text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION '#3645 honest payout states tester FAIL: %', p_message;
  END IF;
END
$$;

CREATE FUNCTION pg_temp.tx_screen(p_brand uuid) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '3645f000-0000-4000-8000-0000000000a1', true);
  v := public.brand_get_payout_screen(p_brand);
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RETURN v;
END
$$;

CREATE FUNCTION pg_temp.tx_row(p_brand uuid, p_release uuid) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT item FROM jsonb_array_elements(pg_temp.tx_screen(p_brand)->'releases') item
  WHERE item->>'id' = p_release::text;
$$;

-- ── T1: non-UTC overrun boundary on the real 77Events dates ────────────────
DO $t1$
DECLARE
  v_due constant timestamptz := '2026-11-26 22:20:26.302116+00';
  v_clears constant timestamptz := '2026-12-02 00:00:00+00';
  v_m constant text := 'stripe_available_balance_below_ledger_release';
BEGIN
  PERFORM pg_temp.tx_assert(current_setting('TimeZone') = 'America/Los_Angeles', 'T1 runs in a non-UTC session');
  PERFORM pg_temp.tx_assert(public.payout_screen_host_state('blocked_balance', v_m, v_due, false,
    '2026-12-03 23:59:59.999999+00', v_clears) = 'on_its_way', 'T1 clear+2d minus 1us is on_its_way');
  PERFORM pg_temp.tx_assert(public.payout_screen_host_state('blocked_balance', v_m, v_due, false,
    '2026-12-03 16:00:00-08', v_clears) = 'late_on_us', 'T1 clear+2d expressed in LA local time is late_on_us');
  PERFORM pg_temp.tx_assert(public.payout_screen_host_state('blocked_balance', v_m, v_due, false,
    '2026-12-03 15:59:59-08', v_clears) = 'on_its_way', 'T1 one second earlier in LA local time is on_its_way');
  -- With no date the 7-day rule is measured from due, also offset-proof.
  PERFORM pg_temp.tx_assert(public.payout_screen_host_state('blocked_balance', v_m, v_due, false,
    v_due + interval '7 days' - interval '1 microsecond') = 'on_its_way', 'T1 no date: due+7d-1us on_its_way');
  PERFORM pg_temp.tx_assert(public.payout_screen_host_state('blocked_balance', v_m, v_due, false,
    v_due + interval '7 days') = 'late_on_us', 'T1 no date: due+7d late_on_us');
  -- A trailing-space / case variant of the marker is NOT a provider hold.
  PERFORM pg_temp.tx_assert(public.payout_screen_host_state('blocked_balance', v_m || ' ', v_due, false,
    v_due, v_clears) = 'late_on_us', 'T1 only the exact marker is a provider hold');
END
$t1$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
DO $fx$
BEGIN
  INSERT INTO auth.users(id, email) VALUES
    ('3645f000-0000-4000-8000-0000000000a1', 'issue-3645-tester-owner@example.test');
  INSERT INTO public.creator_accounts(id, email)
  VALUES ('3645f000-0000-4000-8000-0000000000a1', 'issue-3645-tester-owner@example.test');
  INSERT INTO public.brands(
    id, account_id, name, slug, default_currency, payment_provider,
    payment_country, pricing_region, pricing_currency, payout_hold_cutover_at
  ) VALUES
    ('3645f000-0000-4000-8000-0000000000b1', '3645f000-0000-4000-8000-0000000000a1',
     'Tester 77Events', 'issue-3645-tester-77events', 'USD', 'stripe', 'US', 'US', 'USD', now() - interval '60 days'),
    ('3645f000-0000-4000-8000-0000000000b2', '3645f000-0000-4000-8000-0000000000a1',
     'Tester Tinoe Yard', 'issue-3645-tester-tinoe', 'NGN', 'paystack', 'NG', 'NG', 'NGN', now() - interval '60 days'),
    ('3645f000-0000-4000-8000-0000000000b3', '3645f000-0000-4000-8000-0000000000a1',
     'Tester Harmattan', 'issue-3645-tester-harmattan', 'NGN', 'paystack', 'NG', 'NG', 'NGN', now() - interval '60 days'),
    ('3645f000-0000-4000-8000-0000000000b4', '3645f000-0000-4000-8000-0000000000a1',
     'Tester Paused', 'issue-3645-tester-paused', 'USD', 'stripe', 'US', 'US', 'USD', now() - interval '60 days'),
    ('3645f000-0000-4000-8000-0000000000b5', '3645f000-0000-4000-8000-0000000000a1',
     'Tester Zero', 'issue-3645-tester-zero', 'NGN', 'paystack', 'NG', 'NG', 'NGN', now() - interval '60 days');
  INSERT INTO public.stripe_connect_accounts(brand_id, stripe_account_id, country, default_currency)
  VALUES ('3645f000-0000-4000-8000-0000000000b1', 'acct_issue3645tester', 'US', 'USD'),
         ('3645f000-0000-4000-8000-0000000000b4', 'acct_issue3645testerp', 'US', 'USD');
  INSERT INTO public.brand_payout_admin_holds(brand_id, reason)
  VALUES ('3645f000-0000-4000-8000-0000000000b4', 'issue 3645 tester pause');

  INSERT INTO public.brand_payout_releases(
    id, brand_id, occurrence_key, surface, provider, currency,
    anchor_end_at, releasable_at, gross_cents, mingla_fee_cents,
    provider_fee_cents, net_release_cents, organiser_cash_delivered_cents,
    status, error_message
  ) VALUES
    -- 77Events: Stripe provider hold, due 2 days ago (window still open).
    ('3645f000-0000-4000-8000-0000000000c1', '3645f000-0000-4000-8000-0000000000b1', 'tx-77', 'order', 'stripe', 'usd',
     now() - interval '2 days' - interval '1 day', now() - interval '2 days', 4180, 180, 0, 4000, 0,
     'blocked_balance', 'stripe_available_balance_below_ledger_release'),
    -- Tinoe's Yard: five Paystack float holds (4 x 716250 + 1 x 1432500).
    ('3645f000-0000-4000-8000-0000000000d1', '3645f000-0000-4000-8000-0000000000b2', 'tx-t1', 'order', 'paystack', 'ngn',
     now() - interval '9 hours' - interval '1 day', now() - interval '9 hours', 750000, 33750, 0, 716250, 0, 'blocked_balance', 'paystack_balance_below_release_ceiling'),
    ('3645f000-0000-4000-8000-0000000000d2', '3645f000-0000-4000-8000-0000000000b2', 'tx-t2', 'order', 'paystack', 'ngn',
     now() - interval '8 hours' - interval '1 day', now() - interval '8 hours', 750000, 33750, 0, 716250, 0, 'blocked_balance', 'paystack_balance_below_release_ceiling'),
    ('3645f000-0000-4000-8000-0000000000d3', '3645f000-0000-4000-8000-0000000000b2', 'tx-t3', 'order', 'paystack', 'ngn',
     now() - interval '10 hours' - interval '1 day', now() - interval '10 hours', 1500000, 67500, 0, 1432500, 0, 'blocked_balance', 'paystack_balance_below_release_ceiling'),
    ('3645f000-0000-4000-8000-0000000000d4', '3645f000-0000-4000-8000-0000000000b2', 'tx-t4', 'order', 'paystack', 'ngn',
     now() - interval '11 hours' - interval '1 day', now() - interval '11 hours', 750000, 33750, 0, 716250, 0, 'blocked_balance', 'paystack_balance_below_release_ceiling'),
    -- [TEST-MOD #4928] d3, d4 and d5 are due 8h+ ago: inside 8h a Paystack
    -- settlement hold is on_its_way (issue_4928_paystack_settlement_window).
    ('3645f000-0000-4000-8000-0000000000d5', '3645f000-0000-4000-8000-0000000000b2', 'tx-t5', 'order', 'paystack', 'ngn',
     now() - interval '12 hours' - interval '1 day', now() - interval '12 hours', 750000, 33750, 0, 716250, 0, 'blocked_balance', 'paystack_balance_below_release_ceiling'),
    -- Harmattan Club: one Paystack float hold.
    ('3645f000-0000-4000-8000-0000000000e1', '3645f000-0000-4000-8000-0000000000b3', 'tx-h1', 'order', 'paystack', 'ngn',
     now() - interval '9 days' - interval '1 day', now() - interval '9 days', 20000, 900, 0, 19100, 0, 'blocked_balance', 'paystack_balance_below_release_ceiling'),
    -- Paused brand: a provider hold and a Mingla-side hold, both long overdue.
    ('3645f000-0000-4000-8000-0000000000f1', '3645f000-0000-4000-8000-0000000000b4', 'tx-p1', 'order', 'stripe', 'usd',
     now() - interval '30 days' - interval '1 day', now() - interval '30 days', 1000, 45, 0, 955, 0, 'blocked_balance', 'stripe_available_balance_below_ledger_release'),
    ('3645f000-0000-4000-8000-0000000000f2', '3645f000-0000-4000-8000-0000000000b4', 'tx-p2', 'order', 'stripe', 'usd',
     now() - interval '30 days' - interval '1 day', now() - interval '30 days', 1000, 45, 0, 955, 0, 'blocked_otp', 'otp'),
    -- Zero brand: two late holds whose nets are 0 (net_release_cents >= 0 is a CHECK).
    ('3645f000-0000-4000-8000-0000000000a5', '3645f000-0000-4000-8000-0000000000b5', 'tx-z1', 'order', 'paystack', 'ngn',
     now() - interval '2 days' - interval '1 day', now() - interval '2 days', 0, 0, 0, 0, 0, 'blocked_balance', 'paystack_balance_below_release_ceiling'),
    ('3645f000-0000-4000-8000-0000000000a6', '3645f000-0000-4000-8000-0000000000b5', 'tx-z2', 'order', 'paystack', 'ngn',
     now() - interval '2 days' - interval '1 day', now() - interval '2 days', 0, 0, 0, 0, 0, 'blocked_balance', 'paystack_balance_below_release_ceiling');
END
$fx$;

-- ── T2: a Paystack hold with a stray clear date stays Mingla-side ──────────
DO $t2$
DECLARE v_in record;
BEGIN
  UPDATE public.brand_payout_releases SET provider_available_on = now() + interval '30 days'
   WHERE id = '3645f000-0000-4000-8000-0000000000d1';
  PERFORM pg_temp.tx_assert((SELECT provider_available_on IS NOT NULL FROM public.brand_payout_releases
    WHERE id = '3645f000-0000-4000-8000-0000000000d1'), 'T2 fixture: the stray date is present');
  PERFORM pg_temp.tx_assert(pg_temp.tx_row('3645f000-0000-4000-8000-0000000000b2',
    '3645f000-0000-4000-8000-0000000000d1')->>'host_state' = 'late_on_us',
    'T2 a stray clear date never turns a Paystack float hold into on_its_way');
  SELECT * INTO v_in FROM public.payout_release_stripe_clear_date_inputs('3645f000-0000-4000-8000-0000000000d1');
  PERFORM pg_temp.tx_assert(NOT v_in.needs_date, 'T2 a Paystack hold never asks Stripe for a date');
  PERFORM pg_temp.tx_assert(NOT public.record_stripe_provider_available_on('3645f000-0000-4000-8000-0000000000d1', now()),
    'T2 the record RPC refuses a Paystack hold');
  UPDATE public.brand_payout_releases SET provider_available_on = NULL
   WHERE id = '3645f000-0000-4000-8000-0000000000d1';
END
$t2$;

-- ── T3: two claim ticks keep the date; pending / cancelled clear it ────────
SAVEPOINT tx_t3;
DO $t3$
DECLARE
  v_clears constant timestamptz := '2026-12-02 00:00:00+00';
  v_tick integer;
BEGIN
  PERFORM pg_temp.tx_assert(public.record_stripe_provider_available_on('3645f000-0000-4000-8000-0000000000c1', v_clears),
    'T3 the date is recorded');
  FOR v_tick IN 1..2 LOOP
    UPDATE public.brand_payout_releases SET status = 'in_flight', stripe_execution_claimed_at = now()
     WHERE id = '3645f000-0000-4000-8000-0000000000c1';
    UPDATE public.brand_payout_releases SET status = 'blocked_balance',
      error_message = 'stripe_available_balance_below_ledger_release', stripe_execution_claimed_at = NULL
     WHERE id = '3645f000-0000-4000-8000-0000000000c1';
    PERFORM pg_temp.tx_assert((SELECT provider_available_on FROM public.brand_payout_releases
      WHERE id = '3645f000-0000-4000-8000-0000000000c1') = v_clears, 'T3 tick ' || v_tick || ' keeps the date');
  END LOOP;
  UPDATE public.brand_payout_releases SET status = 'pending', error_message = NULL
   WHERE id = '3645f000-0000-4000-8000-0000000000c1';
  PERFORM pg_temp.tx_assert((SELECT provider_available_on FROM public.brand_payout_releases
    WHERE id = '3645f000-0000-4000-8000-0000000000c1') IS NULL, 'T3 pending clears the date');
  UPDATE public.brand_payout_releases SET status = 'blocked_balance',
    error_message = 'stripe_available_balance_below_ledger_release', provider_available_on = v_clears
   WHERE id = '3645f000-0000-4000-8000-0000000000c1';
  UPDATE public.brand_payout_releases SET status = 'cancelled_event'
   WHERE id = '3645f000-0000-4000-8000-0000000000c1';
  PERFORM pg_temp.tx_assert((SELECT provider_available_on FROM public.brand_payout_releases
    WHERE id = '3645f000-0000-4000-8000-0000000000c1') IS NULL, 'T3 cancelled_event clears the date');
END
$t3$;
ROLLBACK TO SAVEPOINT tx_t3;

-- ── T4/T6/T8: one sync over every fixture ──────────────────────────────────
DO $t4$
DECLARE
  v_sync record;
  v_tinoe bigint;
BEGIN
  SELECT * INTO v_sync FROM public.sync_brand_payout_late_episodes(now());
  -- Tinoe's Yard and Harmattan open; 77Events (inside window), Paused and Zero do not.
  PERFORM pg_temp.tx_assert(
    (SELECT count(*) FROM public.brand_payout_late_episodes WHERE resolved_at IS NULL
      AND brand_id::text LIKE '3645f000-%') = 2,
    'T4 exactly two tester episodes open: ' || row_to_json(v_sync)::text);
  SELECT late_total_cents INTO v_tinoe FROM public.brand_payout_late_episodes
   WHERE brand_id = '3645f000-0000-4000-8000-0000000000b2' AND resolved_at IS NULL;
  PERFORM pg_temp.tx_assert(v_tinoe = 4297500, 'T4 Tinoe total is 4,297,500 kobo (NGN 42,975), got ' || coalesce(v_tinoe::text, 'none'));
  PERFORM pg_temp.tx_assert((SELECT late_total_cents FROM public.brand_payout_late_episodes
    WHERE brand_id = '3645f000-0000-4000-8000-0000000000b3' AND resolved_at IS NULL) = 19100,
    'T4 Harmattan is its own episode with its own total');
  PERFORM pg_temp.tx_assert(pg_temp.tx_row('3645f000-0000-4000-8000-0000000000b2',
    '3645f000-0000-4000-8000-0000000000d5')->>'host_state' = 'late_on_us',
    'T4 a float hold due 12 hours ago is late (past the 8h settlement window)');
  PERFORM pg_temp.tx_assert(NOT EXISTS (SELECT 1 FROM public.brand_payout_late_episodes
    WHERE brand_id = '3645f000-0000-4000-8000-0000000000b1'), 'T5 a provider hold inside its window opens no episode');
  PERFORM pg_temp.tx_assert(NOT EXISTS (SELECT 1 FROM public.brand_payout_late_episodes
    WHERE brand_id = '3645f000-0000-4000-8000-0000000000b4'), 'T6 a paused brand opens no episode');
  PERFORM pg_temp.tx_assert(NOT EXISTS (SELECT 1 FROM public.brand_payout_late_episodes
    WHERE brand_id = '3645f000-0000-4000-8000-0000000000b5'), 'T8 a late total of 0 opens no episode');
  PERFORM pg_temp.tx_assert(pg_temp.tx_row('3645f000-0000-4000-8000-0000000000b4',
    '3645f000-0000-4000-8000-0000000000f1')->>'host_state' = 'paused'
    AND pg_temp.tx_row('3645f000-0000-4000-8000-0000000000b4',
    '3645f000-0000-4000-8000-0000000000f2')->>'host_state' = 'paused',
    'T6 paused beats a provider hold and a Mingla-side hold on the host read');
END
$t4$;

-- ── T5: 77Events lifecycle on the host read ────────────────────────────────
DO $t5$
DECLARE
  v_row jsonb;
  -- [TEST-MOD-APPROVED #3645] 2026-12-04 (Seth approved fixing main's red):
  -- this case hard-coded clears_at 2026-12-02T00:00Z. The release row is due
  -- "now() - 2 days" and the host read goes late_on_us once now() passes
  -- clears_at + 2 days, so the fixed date started failing on 2026-12-04.
  -- Stripe's available_on is a UTC-midnight epoch. Five days ahead keeps the
  -- hold inside its clear+2d window whatever day the suite runs; in this LA
  -- session that midnight reads as the previous local afternoon.
  v_clears constant timestamptz :=
    (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '5 days') AT TIME ZONE 'UTC';
  v_epoch constant bigint := extract(epoch FROM v_clears)::bigint;
BEGIN
  PERFORM pg_temp.tx_assert(v_epoch % 86400 = 0
    AND to_char(v_clears, 'HH24:MI') <> '00:00',
    'T5 fixture: the clear date is 00:00Z and not local midnight in the LA session');
  PERFORM pg_temp.tx_assert(public.record_stripe_provider_available_on(
    '3645f000-0000-4000-8000-0000000000c1', to_timestamp(v_epoch)), 'T5 Stripe available_on ' || v_epoch || ' recorded');
  v_row := pg_temp.tx_row('3645f000-0000-4000-8000-0000000000b1', '3645f000-0000-4000-8000-0000000000c1');
  PERFORM pg_temp.tx_assert(v_row->>'host_state' = 'on_its_way'
    AND v_row->>'ledger_status' = 'blocked_balance'
    AND (v_row->>'clears_at')::timestamptz = v_clears,
    'T5 on_its_way with clears_at ' || to_char(v_clears AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"')
      || ' even in an LA session: ' || coalesce(v_row::text, '<missing>'));
  -- The sweep pays it once the funds are available.
  UPDATE public.brand_payout_releases SET status = 'in_flight', stripe_execution_claimed_at = now()
   WHERE id = '3645f000-0000-4000-8000-0000000000c1';
  UPDATE public.brand_payout_releases
     SET status = 'released', released_at = now(), stripe_payout_id = 'po_issue3645tester',
         organiser_cash_delivered_cents = 4000, error_message = NULL
   WHERE id = '3645f000-0000-4000-8000-0000000000c1';
  v_row := pg_temp.tx_row('3645f000-0000-4000-8000-0000000000b1', '3645f000-0000-4000-8000-0000000000c1');
  PERFORM pg_temp.tx_assert(v_row->>'host_state' = 'paid' AND v_row->'clears_at' = 'null'::jsonb
    AND (SELECT provider_available_on FROM public.brand_payout_releases WHERE id = '3645f000-0000-4000-8000-0000000000c1') IS NULL,
    'T5 after release: paid and the date is NULL: ' || coalesce(v_row::text, '<missing>'));
END
$t5$;

-- ── T7: NGN and USD late at once for one brand ─────────────────────────────
DO $t7$
BEGIN
  INSERT INTO public.brand_payout_releases(
    id, brand_id, occurrence_key, surface, provider, currency,
    anchor_end_at, releasable_at, gross_cents, mingla_fee_cents,
    provider_fee_cents, net_release_cents, organiser_cash_delivered_cents,
    status, error_message
  ) VALUES
    ('3645f000-0000-4000-8000-0000000000e2', '3645f000-0000-4000-8000-0000000000b3', 'tx-h-usd', 'order', 'stripe', 'usd',
     now() - interval '2 days' - interval '1 day', now() - interval '2 days', 2000, 90, 0, 1910, 0, 'fee_unreconciled', 'fee');
  PERFORM public.sync_brand_payout_late_episodes(now());
  PERFORM pg_temp.tx_assert(
    (SELECT array_agg(currency || ':' || late_total_cents ORDER BY currency) FROM public.brand_payout_late_episodes
      WHERE brand_id = '3645f000-0000-4000-8000-0000000000b3' AND resolved_at IS NULL) = ARRAY['ngn:19100', 'usd:1910'],
    'T7 one open episode per currency');
  PERFORM pg_temp.tx_assert(
    (SELECT count(*) FROM public.claim_brand_payout_late_notices(200) c
      WHERE c.brand_id = '3645f000-0000-4000-8000-0000000000b3') = 2,
    'T7 both currencies are claimable notices');
END
$t7$;

-- ── T9: no reset while still late; recovery then re-lateness = new notice ──
DO $t9$
DECLARE
  v_first uuid;
  v_second uuid;
  v_sync record;
BEGIN
  SELECT id INTO v_first FROM public.brand_payout_late_episodes
   WHERE brand_id = '3645f000-0000-4000-8000-0000000000b2' AND resolved_at IS NULL;
  PERFORM public.complete_brand_payout_late_notices(ARRAY[v_first]);
  -- Four of five are paid; one is still late.
  UPDATE public.brand_payout_releases SET status = 'released', released_at = now(),
    organiser_cash_delivered_cents = net_release_cents, error_message = NULL
   WHERE id IN ('3645f000-0000-4000-8000-0000000000d1', '3645f000-0000-4000-8000-0000000000d2',
                '3645f000-0000-4000-8000-0000000000d3', '3645f000-0000-4000-8000-0000000000d4');
  SELECT * INTO v_sync FROM public.sync_brand_payout_late_episodes(now());
  PERFORM pg_temp.tx_assert((SELECT resolved_at IS NULL FROM public.brand_payout_late_episodes WHERE id = v_first),
    'T9 the episode stays open while any payout is late');
  PERFORM pg_temp.tx_assert(NOT EXISTS (SELECT 1 FROM public.claim_brand_payout_late_notices(200) c
    WHERE c.brand_id = '3645f000-0000-4000-8000-0000000000b2'), 'T9 no second notice while the same episode is open');
  -- The last one pays: resolved.
  UPDATE public.brand_payout_releases SET status = 'released', released_at = now(),
    organiser_cash_delivered_cents = net_release_cents, error_message = NULL
   WHERE id = '3645f000-0000-4000-8000-0000000000d5';
  PERFORM public.sync_brand_payout_late_episodes(now());
  PERFORM pg_temp.tx_assert((SELECT resolved_at IS NOT NULL FROM public.brand_payout_late_episodes WHERE id = v_first),
    'T9 no late payout left resolves the episode');
  -- A brand-new float hold goes late: a second, distinct notice.
  INSERT INTO public.brand_payout_releases(
    id, brand_id, occurrence_key, surface, provider, currency,
    anchor_end_at, releasable_at, gross_cents, mingla_fee_cents,
    provider_fee_cents, net_release_cents, organiser_cash_delivered_cents,
    status, error_message
  ) VALUES
    ('3645f000-0000-4000-8000-0000000000d6', '3645f000-0000-4000-8000-0000000000b2', 'tx-t6', 'order', 'paystack', 'ngn',
     now() - interval '8 hours' - interval '1 day', now() - interval '8 hours', 100000, 4500, 0, 95500, 0, 'blocked_balance', 'paystack_balance_below_release_ceiling');
  PERFORM public.sync_brand_payout_late_episodes(now());
  SELECT c.episode_id INTO v_second FROM public.claim_brand_payout_late_notices(200) c
   WHERE c.brand_id = '3645f000-0000-4000-8000-0000000000b2';
  PERFORM pg_temp.tx_assert(v_second IS NOT NULL AND v_second <> v_first
    AND (SELECT late_total_cents FROM public.brand_payout_late_episodes WHERE id = v_second) = 95500,
    'T9 re-lateness after recovery is a new claimable episode with the new total');
END
$t9$;

ROLLBACK;
