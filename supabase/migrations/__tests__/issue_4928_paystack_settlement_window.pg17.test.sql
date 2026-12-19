-- MINGLA-INVARIANT: I-4928-PAYSTACK-SETTLE-WINDOW | issue #4928 | a Paystack payout held as blocked_balance on paystack_balance_below_release_ceiling (waiting for Paystack's next-morning settlement batch) reads on_its_way from due until due + 8 hours and late_on_us from due + 8 hours; no late episode or payout_late notice opens inside that window; every other hold keeps its #3645 rule.
\set ON_ERROR_STOP on

-- Issue #4928 — Paystack payouts waiting on the morning settlement read On its
-- way, not Late (20290228024928_issue_4928_paystack_settlement_window.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin.
-- Everything is rolled back.
--
--   a  the Paystack marker, due 1 h ago -> on_its_way (and due + 8h - 1s)
--   b  due 8 h ago -> late_on_us (and later)
--   c  blocked_balance with another Paystack error, blocked_otp, and other
--      Mingla-side holds -> late_on_us at due, as before
--   d  the Stripe clearing marker keeps its clear date + 2 days rule
--   e  not yet due -> scheduled; paused still beats the window
--   f  sync_brand_payout_late_episodes opens no episode for a Paystack
--      settlement hold due 2 h ago, and opens one when it is 9 h overdue
--
-- FAILS-ON-REVERT: without the migration (a) and (f) fail: the hold reads
-- late_on_us at due and the first sync opens an episode.

BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION '#4928 Paystack settlement window FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

-- ── a–e: classifier ─────────────────────────────────────────────────────────
DO $cls$
DECLARE
  v_due constant timestamptz := '2026-12-18 23:05:00+00';
  v_clears constant timestamptz := '2026-12-21 00:00:00+00';
  v_paystack constant text := 'paystack_balance_below_release_ceiling';
  v_stripe constant text := 'stripe_available_balance_below_ledger_release';
  v_hold text;
BEGIN
  -- a
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_paystack, v_due, false, v_due) = 'on_its_way',
    'a Paystack settlement hold at due is on_its_way');
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_paystack, v_due, false, v_due + interval '1 hour') = 'on_its_way',
    'a Paystack settlement hold due 1 h ago is on_its_way');
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_paystack, v_due, false,
    v_due + interval '8 hours' - interval '1 microsecond') = 'on_its_way',
    'a Paystack settlement hold at due + 8h - 1us is on_its_way');
  -- b
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_paystack, v_due, false, v_due + interval '8 hours') = 'late_on_us',
    'b Paystack settlement hold due 8 h ago is late_on_us');
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_paystack, v_due, false, v_due + interval '3 days') = 'late_on_us',
    'b Paystack settlement hold due 3 days ago is late_on_us');
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_paystack, v_due, false,
    v_due + interval '8 hours', v_due + interval '30 days') = 'late_on_us',
    'b a stray clear date never extends the Paystack window');
  -- c
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', 'paystack_transfer_otp_required', v_due, false, v_due) = 'late_on_us',
    'c blocked_balance with another Paystack error is late at due');
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_paystack || ' ', v_due, false, v_due) = 'late_on_us',
    'c only the exact marker opens the window');
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', NULL, v_due, false, v_due) = 'late_on_us',
    'c blocked_balance with no error is late at due');
  FOREACH v_hold IN ARRAY ARRAY['blocked_otp', 'blocked_over_cap', 'fee_unreconciled', 'blocked_anchor', 'reanchored'] LOOP
    PERFORM pg_temp.ok(public.payout_screen_host_state(v_hold, v_paystack, v_due, false, v_due) = 'late_on_us',
      'c ' || v_hold || ' with the Paystack marker is still late at due');
  END LOOP;
  PERFORM pg_temp.ok(public.payout_screen_host_state('pending', v_paystack, v_due, false, v_due) = 'late_on_us',
    'c the marker on pending is a non-bank error, late at due');
  -- d
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_stripe, v_due, false, v_due + interval '9 hours', v_clears) = 'on_its_way',
    'd Stripe clearing hold 9 h after due, before clear + 2d, is on_its_way');
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_stripe, v_due, false, v_clears + interval '2 days', v_clears) = 'late_on_us',
    'd Stripe clearing hold at clear + 2d is late_on_us');
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_stripe, v_due, false, v_due + interval '7 days') = 'late_on_us',
    'd Stripe clearing hold with no date is late at due + 7d');
  -- e
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_paystack, v_due, false, v_due - interval '1 second') = 'scheduled',
    'e a Paystack settlement hold not yet due is scheduled');
  PERFORM pg_temp.ok(public.payout_screen_host_state('blocked_balance', v_paystack, v_due, true, v_due + interval '9 hours') = 'paused',
    'e paused beats the Paystack window');
  -- Shape: one overload, STABLE, pinned search_path, service_role only.
  PERFORM pg_temp.ok(
    (SELECT count(*) FROM pg_proc WHERE proname = 'payout_screen_host_state' AND pronamespace = 'public'::regnamespace) = 1,
    'exactly one payout_screen_host_state overload');
  PERFORM pg_temp.ok(
    (SELECT provolatile = 's' AND 'search_path=public, pg_temp' = ANY(proconfig) FROM pg_proc
      WHERE oid = 'public.payout_screen_host_state(text,text,timestamptz,boolean,timestamptz,timestamptz)'::regprocedure),
    'classifier stays STABLE with a pinned search_path');
  PERFORM pg_temp.ok(
    has_function_privilege('service_role', 'public.payout_screen_host_state(text,text,timestamptz,boolean,timestamptz,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.payout_screen_host_state(text,text,timestamptz,boolean,timestamptz,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.payout_screen_host_state(text,text,timestamptz,boolean,timestamptz,timestamptz)', 'EXECUTE'),
    'classifier grants unchanged: service_role only');
END
$cls$;

-- ── f: late episodes ────────────────────────────────────────────────────────
DO $ep$
DECLARE
  v_brand constant uuid := '49280000-0000-4000-8000-0000000000b1';
BEGIN
  INSERT INTO auth.users(id, email)
  VALUES ('49280000-0000-4000-8000-0000000000a1', 'issue-4928-settle-owner@example.test');
  INSERT INTO public.creator_accounts(id, email)
  VALUES ('49280000-0000-4000-8000-0000000000a1', 'issue-4928-settle-owner@example.test');
  INSERT INTO public.brands(
    id, account_id, name, slug, default_currency, payment_provider,
    payment_country, pricing_region, pricing_currency, payout_hold_cutover_at
  ) VALUES (v_brand, '49280000-0000-4000-8000-0000000000a1',
    'Harmattan Club 4928 settle', 'issue-4928-settle-harmattan', 'NGN', 'paystack',
    'NG', 'NG', 'NGN', now() - interval '60 days');
  INSERT INTO public.brand_payout_releases(
    id, brand_id, occurrence_key, surface, provider, currency,
    anchor_end_at, releasable_at, gross_cents, mingla_fee_cents,
    provider_fee_cents, net_release_cents, organiser_cash_delivered_cents,
    status, error_message
  ) VALUES ('49280000-0000-4000-8000-0000000000c1', v_brand, 'issue-4928-settle-hold', 'order', 'paystack', 'ngn',
    now() - interval '26 hours', now() - interval '2 hours', 750000, 33750, 0, 716250, 0,
    'blocked_balance', 'paystack_balance_below_release_ceiling');

  PERFORM public.sync_brand_payout_late_episodes(now());
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.brand_payout_late_episodes WHERE brand_id = v_brand),
    'f a Paystack settlement hold due 2 h ago opens no late episode');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.claim_brand_payout_late_notices(500) c WHERE c.brand_id = v_brand),
    'f no payout_late notice is claimable inside the window');

  PERFORM public.sync_brand_payout_late_episodes(now() + interval '7 hours');
  PERFORM pg_temp.ok(
    (SELECT count(*) FROM public.brand_payout_late_episodes
      WHERE brand_id = v_brand AND currency = 'ngn' AND resolved_at IS NULL AND late_total_cents = 716250) = 1,
    'f the same hold 9 h overdue opens one late episode with its total');
END
$ep$;

ROLLBACK;
