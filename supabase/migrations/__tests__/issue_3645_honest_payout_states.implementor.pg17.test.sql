-- MINGLA-INVARIANT: I-3645-HONEST-PAYOUT-STATE | issue #3645 | payout_screen_host_state is the only payout-state classifier; Mingla-side holds are late_on_us once due; provider holds are on_its_way until clear date+2d (due+7d without one).
\set ON_ERROR_STOP on

-- Issue #3645 honest payout states — implementor proof for
-- 20281208013645_issue_3645_honest_payout_states.sql, on the fully replayed
-- PG17 schema. Everything is rolled back.
--
--   A  classifier: every status, the boundaries and the priority order
--   B  provider_available_on trigger and record_stripe_provider_available_on
--   C  payout_release_stripe_clear_date_inputs
--   D  privileges on the new signature, every new RPC and the episode table
--   E  late-notice episodes: open, safe second call, claim, complete,
--      resolve, reopen as a new episode; a provider hold opens none
--   F  brand_get_payout_screen clears_at + on_its_way; admin why line and
--      late count
--   G  traffic: bookings 4, paid_bookings 1, free_claims 2
--
-- FAILS-ON-REVERT: without the migration, A fails (a Stripe clearing hold
-- reads late_on_us / sending_today and the 6-argument signature is missing).

BEGIN;

CREATE FUNCTION pg_temp.t3645_assert(p_ok boolean, p_message text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION '#3645 honest payout states FAIL: %', p_message;
  END IF;
END
$$;

CREATE FUNCTION pg_temp.t3645_state(
  p_status text, p_error text, p_due timestamptz, p_paused boolean,
  p_as_of timestamptz, p_clears timestamptz DEFAULT NULL
) RETURNS text LANGUAGE sql AS $$
  SELECT public.payout_screen_host_state(p_status, p_error, p_due, p_paused, p_as_of,
    p_provider_available_on => p_clears);
$$;

-- ── A: classifier ───────────────────────────────────────────────────────────
DO $a$
DECLARE
  v_due constant timestamptz := '2027-12-20 10:00:00+00';
  v_clears constant timestamptz := '2027-12-23 00:00:00+00';
  v_stripe constant text := 'stripe_available_balance_below_ledger_release';
  v_paystack constant text := 'paystack_balance_below_release_ceiling';
  v_other constant text := 'bank balance short';
  v_hold text;
BEGIN
  -- Unconditional rows and their order.
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('released', NULL, v_due, true, v_due + interval '30 days') = 'paid', 'released is paid, even while paused');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('in_flight', NULL, v_due, true, v_due) = 'on_its_way', 'in_flight is on_its_way, even while paused');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('in_flight', NULL, v_due, false, v_due + interval '30 days', v_clears) = 'on_its_way', 'in_flight keeps on_its_way with a clear date');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('cancelled_event', NULL, v_due, true, v_due) = 'cancelled', 'cancelled_event is cancelled');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_kyc', NULL, v_due, false, v_due) = 'needs_you', 'blocked_kyc is needs_you');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('failed', NULL, v_due, false, v_due) = 'couldnt_send', 'failed is couldnt_send');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('pending', 'waiting_for_bank', v_due, false, v_due + interval '30 days') = 'waiting_for_bank', 'a bank error is waiting_for_bank');

  -- Paused beats every hold.
  FOREACH v_hold IN ARRAY ARRAY['pending', 'blocked_kyc', 'blocked_balance', 'blocked_otp',
    'blocked_over_cap', 'fee_unreconciled', 'blocked_anchor', 'reanchored', 'failed'] LOOP
    PERFORM pg_temp.t3645_assert(
      pg_temp.t3645_state(v_hold, v_stripe, v_due, true, v_due + interval '30 days', v_clears) = 'paused',
      'paused beats ' || v_hold);
  END LOOP;

  -- Mingla-side holds: scheduled until due, late_on_us at due.
  FOREACH v_hold IN ARRAY ARRAY['blocked_balance', 'blocked_otp', 'blocked_over_cap',
    'fee_unreconciled', 'blocked_anchor', 'reanchored'] LOOP
    PERFORM pg_temp.t3645_assert(
      pg_temp.t3645_state(v_hold, v_other, v_due, false, v_due - interval '1 second') = 'scheduled',
      v_hold || ' due-1s is scheduled');
    PERFORM pg_temp.t3645_assert(
      pg_temp.t3645_state(v_hold, v_other, v_due, false, v_due) = 'late_on_us',
      v_hold || ' at due is late_on_us');
  END LOOP;
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', NULL, v_due, false, v_due) = 'late_on_us', 'blocked_balance with no error is late at due');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', v_other, v_due, false, v_due, v_clears) = 'late_on_us', 'a clear date never softens a Mingla-side hold');
  -- [TEST-MOD #4928] the Paystack settlement marker waits for the morning batch:
  -- on_its_way until due + 8h, then late_on_us; a clear date never extends it.
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', v_paystack, v_due, false, v_due + interval '8 hours' - interval '1 second') = 'on_its_way', 'Paystack settlement hold due+8h-1s is on_its_way');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', v_paystack, v_due, false, v_due + interval '8 hours', v_clears) = 'late_on_us', 'Paystack settlement hold due+8h is late_on_us, clear date or not');
  -- A pending error that is not a bank error is late once due.
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('pending', 'stripe network timeout', v_due, false, v_due) = 'late_on_us', 'pending with a non-bank error is late at due');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('pending', 'stripe network timeout', v_due, false, v_due - interval '1 second') = 'scheduled', 'pending with an error before due is scheduled');

  -- Plain pending keeps the 8-hour window.
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('pending', NULL, v_due, false, v_due) = 'sending_today', 'plain pending at due is sending_today');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('pending', '  ', v_due, false, v_due) = 'sending_today', 'a blank error is a plain pending');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('pending', NULL, v_due, false, v_due + interval '7 hours 59 minutes 59 seconds') = 'sending_today', 'plain pending due+7:59:59 is sending_today');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('pending', NULL, v_due, false, v_due + interval '8 hours') = 'late_on_us', 'plain pending due+8h is late_on_us');

  -- Provider holds (A1: on_its_way, never a new state).
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', v_stripe, v_due, false, v_due - interval '1 second', v_clears) = 'scheduled', 'provider hold before due is scheduled');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', v_stripe, v_due, false, v_due, v_clears) = 'on_its_way', 'provider hold at due is on_its_way');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', v_stripe, v_due, false, v_clears + interval '2 days' - interval '1 second', v_clears) = 'on_its_way', 'clear date +2d-1s is on_its_way');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', v_stripe, v_due, false, v_clears + interval '2 days', v_clears) = 'late_on_us', 'clear date +2d is late_on_us');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', v_stripe, v_due, false, v_due + interval '7 days' - interval '1 second') = 'on_its_way', 'no date: due+7d-1s is on_its_way');
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('blocked_balance', v_stripe, v_due, false, v_due + interval '7 days') = 'late_on_us', 'no date: due+7d is late_on_us');
  -- The marker only counts on blocked_balance.
  PERFORM pg_temp.t3645_assert(pg_temp.t3645_state('pending', v_stripe, v_due, false, v_due, v_clears) = 'late_on_us', 'the marker on pending is a non-bank error, late at due');

  -- Existing 5-argument callers still resolve (the new argument defaults to NULL).
  PERFORM pg_temp.t3645_assert(public.payout_screen_host_state('blocked_balance', v_stripe, v_due, false, v_due) = 'on_its_way', '5-argument call still works');
  PERFORM pg_temp.t3645_assert(
    (SELECT count(*) FROM pg_proc WHERE proname = 'payout_screen_host_state' AND pronamespace = 'public'::regnamespace) = 1,
    'exactly one payout_screen_host_state overload');
  PERFORM pg_temp.t3645_assert(
    (SELECT provolatile FROM pg_proc WHERE oid = 'public.payout_screen_host_state(text,text,timestamptz,boolean,timestamptz,timestamptz)'::regprocedure) = 's'
    AND (SELECT 'search_path=public, pg_temp' = ANY(proconfig) FROM pg_proc WHERE oid = 'public.payout_screen_host_state(text,text,timestamptz,boolean,timestamptz,timestamptz)'::regprocedure),
    'classifier stays STABLE with a pinned search_path');
END
$a$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
DO $fx$
BEGIN
  INSERT INTO auth.users(id, email) VALUES
    ('3645e000-0000-4000-8000-0000000000a1', 'issue-3645-honest-owner@example.test'),
    ('3645e000-0000-4000-8000-0000000000a2', 'issue-3645-honest-admin@example.test');
  INSERT INTO public.creator_accounts(id, email)
  VALUES ('3645e000-0000-4000-8000-0000000000a1', 'issue-3645-honest-owner@example.test');
  INSERT INTO public.admin_users(email, role, status)
  VALUES ('issue-3645-honest-admin@example.test', 'admin', 'active');
  INSERT INTO public.brands(
    id, account_id, name, slug, default_currency, payment_provider,
    payment_country, pricing_region, pricing_currency, payout_hold_cutover_at
  ) VALUES
    ('3645e000-0000-4000-8000-0000000000b1', '3645e000-0000-4000-8000-0000000000a1',
     'Issue 3645 honest Stripe', 'issue-3645-honest-stripe', 'USD', 'stripe',
     'US', 'US', 'USD', now() - interval '60 days'),
    ('3645e000-0000-4000-8000-0000000000b2', '3645e000-0000-4000-8000-0000000000a1',
     'Issue 3645 honest Paystack', 'issue-3645-honest-paystack', 'NGN', 'paystack',
     'NG', 'NG', 'NGN', now() - interval '60 days');
  INSERT INTO public.stripe_connect_accounts(brand_id, stripe_account_id, country, default_currency)
  VALUES ('3645e000-0000-4000-8000-0000000000b1', 'acct_issue3645honest', 'US', 'USD');

  INSERT INTO public.brand_payout_releases(
    id, brand_id, occurrence_key, surface, provider, currency,
    anchor_end_at, releasable_at, gross_cents, mingla_fee_cents,
    provider_fee_cents, net_release_cents, organiser_cash_delivered_cents,
    status, error_message
  ) VALUES
    -- 77Events shape: a Stripe provider hold, due two days ago.
    ('3645e000-0000-4000-8000-0000000000c1', '3645e000-0000-4000-8000-0000000000b1',
     'issue-3645-honest-stripe-hold', 'order', 'stripe', 'usd',
     now() - interval '3 days', now() - interval '2 days', 4180, 180, 150, 4000, 0,
     'blocked_balance', 'stripe_available_balance_below_ledger_release'),
    -- Tinoe's Yard shape: Mingla's Paystack float is short, due 9 hours ago
    -- ([TEST-MOD #4928] past the 8-hour settlement window).
    ('3645e000-0000-4000-8000-0000000000c2', '3645e000-0000-4000-8000-0000000000b2',
     'issue-3645-honest-paystack-hold', 'order', 'paystack', 'ngn',
     now() - interval '33 hours', now() - interval '9 hours', 750000, 33750, 21250, 716250, 0,
     'blocked_balance', 'paystack_balance_below_release_ceiling'),
    -- A Stripe release blocked for another reason (not the marker).
    ('3645e000-0000-4000-8000-0000000000c3', '3645e000-0000-4000-8000-0000000000b1',
     'issue-3645-honest-stripe-other', 'order', 'stripe', 'usd',
     now() - interval '3 days', now() - interval '2 days', 1000, 45, 30, 955, 0,
     'blocked_balance', 'Insufficient funds in Stripe account'),
    -- A pending Stripe release (not blocked).
    ('3645e000-0000-4000-8000-0000000000c4', '3645e000-0000-4000-8000-0000000000b1',
     'issue-3645-honest-stripe-pending', 'order', 'stripe', 'usd',
     now() - interval '22 hours', now() + interval '2 hours', 1000, 45, 30, 955, 0,
     'pending', NULL),
    -- Used only for the trigger's KYC / failed cases (in a savepoint).
    ('3645e000-0000-4000-8000-0000000000c5', '3645e000-0000-4000-8000-0000000000b1',
     'issue-3645-honest-stripe-trigger', 'order', 'stripe', 'usd',
     now() - interval '3 days', now() - interval '2 days', 1000, 45, 30, 955, 0,
     'blocked_balance', 'stripe_available_balance_below_ledger_release');

  INSERT INTO public.payout_release_items(
    release_id, source_type, source_id, gross_cents, mingla_fee_cents,
    provider_fee_cents, net_cents, source_finalized_at
  ) VALUES
    ('3645e000-0000-4000-8000-0000000000c1', 'order', '3645e000-0000-4000-8000-0000000000d1', 2090, 90, 75, 2000, now() - interval '3 days'),
    ('3645e000-0000-4000-8000-0000000000c1', 'order', '3645e000-0000-4000-8000-0000000000d2', 2090, 90, 75, 2000, now() - interval '3 days'),
    ('3645e000-0000-4000-8000-0000000000c1', 'order', '3645e000-0000-4000-8000-0000000000d3', 0, 0, 0, 0, now() - interval '3 days'),
    ('3645e000-0000-4000-8000-0000000000c2', 'order', '3645e000-0000-4000-8000-0000000000d4', 750000, 33750, 21250, 716250, now() - interval '25 hours');
END
$fx$;

SET LOCAL session_replication_role = replica;
INSERT INTO public.orders(
  id, event_id, buyer_email, buyer_phone_e164, total_cents, currency,
  payment_method, payment_status, source, stripe_payment_intent_id,
  stripe_charge_id, created_at, confirmed_at
) VALUES
  ('3645e000-0000-4000-8000-0000000000d1', '3645e000-0000-4000-8000-0000000000e9',
   'clear-charge-3645@example.test', '+15550003641', 2090, 'USD', 'online_card',
   'paid', 'online_checkout', 'pi_3645honestA', 'ch_3645honestA',
   now() - interval '3 days', now() - interval '3 days'),
  ('3645e000-0000-4000-8000-0000000000d2', '3645e000-0000-4000-8000-0000000000e9',
   'clear-pi-3645@example.test', '+15550003642', 2090, 'USD', 'online_card',
   'paid', 'online_checkout', 'pi_3645honestB', NULL,
   now() - interval '3 days', now() - interval '3 days'),
  ('3645e000-0000-4000-8000-0000000000d3', '3645e000-0000-4000-8000-0000000000e9',
   'clear-invalid-3645@example.test', '+15550003643', 100, 'USD', 'online_card',
   'paid', 'online_checkout', 'not_a_provider_reference', NULL,
   now() - interval '3 days', now() - interval '3 days');
INSERT INTO public.payout_source_fee_snapshots(source_type, source_id, provider_fee_cents, provider_balance_transaction_id)
VALUES
  ('order', '3645e000-0000-4000-8000-0000000000d1', 75, 'txn_3645honestB'),
  ('order', '3645e000-0000-4000-8000-0000000000d2', 75, 'txn_3645honestA'),
  ('order', '3645e000-0000-4000-8000-0000000000d3', 0, 'ch_not_a_balance_txn'),
  ('order', '3645e000-0000-4000-8000-0000000000d4', 21250, '6805702435');
SET LOCAL session_replication_role = origin;

-- ── B/C: clear-date inputs, recording and the trigger ──────────────────────
DO $bc$
DECLARE
  v_in record;
  v_needs_date boolean;
  v_account text;
  v_refs text[];
  v_sources uuid[];
  v_providers text[];
  v_clears constant timestamptz := date_trunc('day', now()) + interval '3 days';
BEGIN
  SELECT bool_and(needs_date), min(stripe_account_id),
    array_agg(provider_reference ORDER BY provider_reference),
    array_agg(source_id ORDER BY provider_reference),
    array_agg(provider ORDER BY provider_reference)
  INTO v_needs_date, v_account, v_refs, v_sources, v_providers
  FROM public.payout_release_stripe_clear_date_inputs('3645e000-0000-4000-8000-0000000000c1');
  PERFORM pg_temp.t3645_assert(v_needs_date AND v_account = 'acct_issue3645honest'
    AND v_refs = ARRAY['ch_3645honestA', 'pi_3645honestB']
    AND v_sources = ARRAY[
      '3645e000-0000-4000-8000-0000000000d1'::uuid,
      '3645e000-0000-4000-8000-0000000000d2'::uuid]
    AND v_providers = ARRAY['stripe', 'stripe'],
    'C a Stripe provider hold needs only its supported sale references');
  SELECT * INTO v_in FROM public.payout_release_stripe_clear_date_inputs('3645e000-0000-4000-8000-0000000000c2');
  PERFORM pg_temp.t3645_assert(NOT v_in.needs_date AND v_in.provider_reference IS NULL, 'C a Paystack hold needs no Stripe date');
  SELECT * INTO v_in FROM public.payout_release_stripe_clear_date_inputs('3645e000-0000-4000-8000-0000000000c3');
  PERFORM pg_temp.t3645_assert(NOT v_in.needs_date, 'C a non-marker Stripe block needs no date');
  SELECT * INTO v_in FROM public.payout_release_stripe_clear_date_inputs('3645e000-0000-4000-8000-0000000000c4');
  PERFORM pg_temp.t3645_assert(NOT v_in.needs_date, 'C a pending Stripe release needs no date');
  SELECT * INTO v_in FROM public.payout_release_stripe_clear_date_inputs(gen_random_uuid());
  PERFORM pg_temp.t3645_assert(NOT v_in.needs_date, 'C an unknown release needs no date');

  PERFORM pg_temp.t3645_assert(NOT public.record_stripe_provider_available_on('3645e000-0000-4000-8000-0000000000c2', v_clears), 'B record ignores a Paystack row');
  PERFORM pg_temp.t3645_assert(NOT public.record_stripe_provider_available_on('3645e000-0000-4000-8000-0000000000c3', v_clears), 'B record ignores a non-marker Stripe row');
  PERFORM pg_temp.t3645_assert(NOT public.record_stripe_provider_available_on('3645e000-0000-4000-8000-0000000000c4', v_clears), 'B record ignores a pending Stripe row');
  PERFORM pg_temp.t3645_assert(NOT public.record_stripe_provider_available_on('3645e000-0000-4000-8000-0000000000c1', NULL), 'B record ignores a NULL date');
  PERFORM pg_temp.t3645_assert(
    (SELECT count(*) FROM public.brand_payout_releases WHERE id IN ('3645e000-0000-4000-8000-0000000000c2',
      '3645e000-0000-4000-8000-0000000000c3', '3645e000-0000-4000-8000-0000000000c4') AND provider_available_on IS NOT NULL) = 0,
    'B ignored rows stay without a date');
  PERFORM pg_temp.t3645_assert(public.record_stripe_provider_available_on('3645e000-0000-4000-8000-0000000000c1', v_clears), 'B record stores the date on the provider hold');
  PERFORM pg_temp.t3645_assert(NOT public.record_stripe_provider_available_on('3645e000-0000-4000-8000-0000000000c1', v_clears), 'B recording the same date again changes nothing');
  PERFORM pg_temp.t3645_assert((SELECT provider_available_on FROM public.brand_payout_releases WHERE id = '3645e000-0000-4000-8000-0000000000c1') = v_clears, 'B the stored date is the recorded date');
  SELECT * INTO v_in FROM public.payout_release_stripe_clear_date_inputs('3645e000-0000-4000-8000-0000000000c1');
  PERFORM pg_temp.t3645_assert(NOT v_in.needs_date, 'C a hold with a date needs no new read');

  -- Trigger: in_flight keeps the date (the claim flips it every tick).
  UPDATE public.brand_payout_releases SET status = 'in_flight', error_message = NULL
   WHERE id = '3645e000-0000-4000-8000-0000000000c1';
  PERFORM pg_temp.t3645_assert((SELECT provider_available_on FROM public.brand_payout_releases WHERE id = '3645e000-0000-4000-8000-0000000000c1') = v_clears, 'B in_flight keeps the date');
  UPDATE public.brand_payout_releases SET status = 'blocked_balance', error_message = 'stripe_available_balance_below_ledger_release'
   WHERE id = '3645e000-0000-4000-8000-0000000000c1';
  PERFORM pg_temp.t3645_assert((SELECT provider_available_on FROM public.brand_payout_releases WHERE id = '3645e000-0000-4000-8000-0000000000c1') = v_clears, 'B back to blocked_balance keeps the date');
END
$bc$;

-- Trigger on release: a savepoint so the released row does not leak into F.
SAVEPOINT t3645_released;
DO $tr$
BEGIN
  UPDATE public.brand_payout_releases
     SET status = 'released', released_at = now(), stripe_payout_id = 'po_issue3645honest',
         organiser_cash_delivered_cents = 4000, error_message = NULL
   WHERE id = '3645e000-0000-4000-8000-0000000000c1';
  PERFORM pg_temp.t3645_assert((SELECT provider_available_on FROM public.brand_payout_releases WHERE id = '3645e000-0000-4000-8000-0000000000c1') IS NULL, 'B released clears the date');
END
$tr$;
ROLLBACK TO SAVEPOINT t3645_released;
SAVEPOINT t3645_trigger_kyc;
DO $tr2$
BEGIN
  UPDATE public.brand_payout_releases SET provider_available_on = now()
   WHERE id = '3645e000-0000-4000-8000-0000000000c5';
  UPDATE public.brand_payout_releases SET status = 'blocked_kyc', error_message = 'kyc'
   WHERE id = '3645e000-0000-4000-8000-0000000000c5';
  PERFORM pg_temp.t3645_assert((SELECT provider_available_on FROM public.brand_payout_releases WHERE id = '3645e000-0000-4000-8000-0000000000c5') IS NULL, 'B a KYC block clears the date');
  UPDATE public.brand_payout_releases SET status = 'blocked_balance', error_message = 'stripe_available_balance_below_ledger_release', provider_available_on = now()
   WHERE id = '3645e000-0000-4000-8000-0000000000c5';
  UPDATE public.brand_payout_releases SET status = 'failed'
   WHERE id = '3645e000-0000-4000-8000-0000000000c5';
  PERFORM pg_temp.t3645_assert((SELECT provider_available_on FROM public.brand_payout_releases WHERE id = '3645e000-0000-4000-8000-0000000000c5') IS NULL, 'B failed clears the date');
END
$tr2$;
ROLLBACK TO SAVEPOINT t3645_trigger_kyc;
DELETE FROM public.payout_release_items WHERE release_id = '3645e000-0000-4000-8000-0000000000c5';
DELETE FROM public.brand_payout_releases WHERE id = '3645e000-0000-4000-8000-0000000000c5';

-- ── D: privileges ───────────────────────────────────────────────────────────
DO $d$
DECLARE
  v_fn text;
  v_role text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.payout_screen_host_state(text,text,timestamptz,boolean,timestamptz,timestamptz)',
    'public.payout_release_stripe_clear_date_inputs(uuid)',
    'public.record_stripe_provider_available_on(uuid,timestamptz)',
    'public.sync_brand_payout_late_episodes(timestamptz)',
    'public.claim_brand_payout_late_notices(integer)',
    'public.complete_brand_payout_late_notices(uuid[])'
  ] LOOP
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      PERFORM pg_temp.t3645_assert(NOT has_function_privilege(v_role, v_fn, 'EXECUTE'), v_role || ' must not execute ' || v_fn);
    END LOOP;
    PERFORM pg_temp.t3645_assert(has_function_privilege('service_role', v_fn, 'EXECUTE'), 'service_role must execute ' || v_fn);
  END LOOP;
  PERFORM pg_temp.t3645_assert(NOT has_function_privilege('anon', 'public.brand_get_payout_screen(uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.brand_get_payout_screen(uuid)', 'EXECUTE'),
    'brand_get_payout_screen keeps its grants');
  PERFORM pg_temp.t3645_assert(NOT has_function_privilege('anon', 'public.admin_list_payouts(text,text,uuid,integer,integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.mingla_money_lines(timestamptz,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.offering_traffic_period(uuid,text,uuid,date,date,text,text,boolean)', 'EXECUTE'),
    're-emitted callers keep their grants');
  PERFORM pg_temp.t3645_assert(NOT has_table_privilege('anon', 'public.brand_payout_late_episodes', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.brand_payout_late_episodes', 'SELECT')
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.brand_payout_late_episodes'::regclass),
    'late episodes are service_role only with RLS on');
END
$d$;

-- ── E: late-notice episodes ─────────────────────────────────────────────────
DO $e$
DECLARE
  v_sync record;
  v_claim record;
  v_first uuid;
  v_second uuid;
  v_count integer;
BEGIN
  SELECT * INTO v_sync FROM public.sync_brand_payout_late_episodes(now());
  -- Paystack brand: late. Stripe brand: c3 (non-marker block) is late too;
  -- the provider hold c1 alone would open nothing.
  PERFORM pg_temp.t3645_assert(v_sync.opened = 2 AND v_sync.resolved = 0, 'E first sync opens one episode per late brand/currency: ' || row_to_json(v_sync)::text);
  PERFORM pg_temp.t3645_assert(
    (SELECT late_total_cents FROM public.brand_payout_late_episodes
      WHERE brand_id = '3645e000-0000-4000-8000-0000000000b2' AND resolved_at IS NULL) = 716250,
    'E the Paystack episode carries the late total');
  PERFORM pg_temp.t3645_assert(
    (SELECT late_total_cents FROM public.brand_payout_late_episodes
      WHERE brand_id = '3645e000-0000-4000-8000-0000000000b1' AND resolved_at IS NULL) = 955,
    'E the Stripe episode counts only the late release, never the provider hold');

  SELECT * INTO v_sync FROM public.sync_brand_payout_late_episodes(now());
  PERFORM pg_temp.t3645_assert(v_sync.opened = 0 AND v_sync.resolved = 0, 'E a second sync is a no-op');

  -- Resolve the Stripe brand's late release; only the provider hold remains.
  UPDATE public.brand_payout_releases SET status = 'cancelled_event'
   WHERE id = '3645e000-0000-4000-8000-0000000000c3';
  SELECT * INTO v_sync FROM public.sync_brand_payout_late_episodes(now());
  PERFORM pg_temp.t3645_assert(v_sync.opened = 0 AND v_sync.resolved = 1, 'E a brand with only a provider hold left resolves: ' || row_to_json(v_sync)::text);

  SELECT count(*) INTO v_count FROM public.claim_brand_payout_late_notices(50);
  PERFORM pg_temp.t3645_assert(v_count = 1, 'E only the open, unnotified episode is claimed');
  SELECT * INTO v_claim FROM public.claim_brand_payout_late_notices(50);
  v_first := v_claim.episode_id;
  PERFORM pg_temp.t3645_assert(v_claim.brand_id = '3645e000-0000-4000-8000-0000000000b2'
    AND v_claim.currency = 'ngn' AND v_claim.late_total_cents = 716250, 'E the claim names brand, currency and total');
  PERFORM pg_temp.t3645_assert(public.complete_brand_payout_late_notices(ARRAY[v_first]) = 1, 'E complete marks it notified');
  PERFORM pg_temp.t3645_assert(public.complete_brand_payout_late_notices(ARRAY[v_first]) = 0, 'E completing twice is a no-op');
  SELECT count(*) INTO v_count FROM public.claim_brand_payout_late_notices(50);
  PERFORM pg_temp.t3645_assert(v_count = 0, 'E a notified episode is never claimed again');

  -- The Paystack brand catches up (scheduled again): the episode resolves.
  UPDATE public.brand_payout_releases SET releasable_at = now() + interval '1 day', anchor_end_at = now()
   WHERE id = '3645e000-0000-4000-8000-0000000000c2';
  SELECT * INTO v_sync FROM public.sync_brand_payout_late_episodes(now());
  PERFORM pg_temp.t3645_assert(v_sync.resolved = 1 AND v_sync.opened = 0, 'E no late payout left resolves the episode');
  -- Late again: a NEW episode and a new notice.
  UPDATE public.brand_payout_releases SET releasable_at = now() - interval '9 hours', anchor_end_at = now() - interval '33 hours'
   WHERE id = '3645e000-0000-4000-8000-0000000000c2';
  SELECT * INTO v_sync FROM public.sync_brand_payout_late_episodes(now());
  PERFORM pg_temp.t3645_assert(v_sync.opened = 1, 'E a later late payout opens a new episode');
  SELECT episode_id INTO v_second FROM public.claim_brand_payout_late_notices(50);
  PERFORM pg_temp.t3645_assert(v_second IS NOT NULL AND v_second <> v_first, 'E the new episode is a new notice');
  PERFORM pg_temp.t3645_assert(
    (SELECT count(*) FROM public.brand_payout_late_episodes WHERE brand_id = '3645e000-0000-4000-8000-0000000000b2') = 2,
    'E the history keeps both episodes');

  -- The Stripe provider hold past its window turns late and opens an episode
  -- (by then the plain pending c4, 955, is past its 8-hour window too).
  SELECT * INTO v_sync FROM public.sync_brand_payout_late_episodes(
    (SELECT provider_available_on FROM public.brand_payout_releases WHERE id = '3645e000-0000-4000-8000-0000000000c1') + interval '2 days');
  PERFORM pg_temp.t3645_assert(
    EXISTS (SELECT 1 FROM public.brand_payout_late_episodes WHERE brand_id = '3645e000-0000-4000-8000-0000000000b1'
      AND resolved_at IS NULL AND late_total_cents = 4000 + 955),
    'E a provider hold past clear date + 2 days is late and opens an episode');
END
$e$;

-- ── F: payout screen and admin console ──────────────────────────────────────
DO $f$
DECLARE
  v_screen jsonb;
  v_admin jsonb;
  v_row jsonb;
  v_clears constant timestamptz := date_trunc('day', now()) + interval '3 days';
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '3645e000-0000-4000-8000-0000000000a1', true);
  v_screen := public.brand_get_payout_screen('3645e000-0000-4000-8000-0000000000b1');
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  SELECT item INTO v_row FROM jsonb_array_elements(v_screen->'releases') item
   WHERE item->>'id' = '3645e000-0000-4000-8000-0000000000c1';
  PERFORM pg_temp.t3645_assert(v_row->>'host_state' = 'on_its_way'
    AND v_row->>'ledger_status' = 'blocked_balance'
    AND (v_row->>'clears_at')::timestamptz = v_clears,
    'F the provider hold reads on_its_way with clears_at: ' || coalesce(v_row::text, '<missing>'));
  SELECT item INTO v_row FROM jsonb_array_elements(v_screen->'releases') item
   WHERE item->>'id' = '3645e000-0000-4000-8000-0000000000c4';
  PERFORM pg_temp.t3645_assert(v_row ? 'clears_at' AND v_row->'clears_at' = 'null'::jsonb,
    'F a release with no clear date returns clears_at null');

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '3645e000-0000-4000-8000-0000000000a2', true);
  v_admin := public.admin_list_payouts(NULL, NULL, NULL, 50, 0);
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  SELECT item INTO v_row FROM jsonb_array_elements(v_admin->'rows') item
   WHERE item->>'id' = '3645e000-0000-4000-8000-0000000000c1';
  PERFORM pg_temp.t3645_assert(v_row->>'status' = 'on_its_way'
    AND v_row->>'why' = 'Stripe is holding this new account''s funds until '
      || to_char(v_clears AT TIME ZONE 'UTC', 'DD Mon') || '. The sweep pays it automatically.',
    'F admin names the provider hold and its clear date: ' || coalesce(v_row::text, '<missing>'));
  SELECT item INTO v_row FROM jsonb_array_elements(v_admin->'rows') item
   WHERE item->>'id' = '3645e000-0000-4000-8000-0000000000c2';
  PERFORM pg_temp.t3645_assert(v_row->>'status' = 'late_on_us'
    AND v_row->>'why' = 'The connected balance is short. Mingla must cover the shortfall before sending.',
    'F the Paystack float hold is late on Mingla: ' || coalesce(v_row::text, '<missing>'));
  PERFORM pg_temp.t3645_assert(
    (v_admin#>>'{summary,late_count}')::int = (SELECT count(*) FROM public.brand_payout_releases r
      WHERE public.payout_screen_host_state(r.status, r.error_message, r.releasable_at, false, now(),
        p_provider_available_on => r.provider_available_on) = 'late_on_us')
    AND NOT ((v_admin#>'{summary,count_by_state}') ? 'clearing'),
    'F the admin late count follows the classifier and there is no clearing state');

  -- No date: the why line says until they clear.
  UPDATE public.brand_payout_releases SET provider_available_on = NULL
   WHERE id = '3645e000-0000-4000-8000-0000000000c1';
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '3645e000-0000-4000-8000-0000000000a2', true);
  v_admin := public.admin_list_payouts(NULL, NULL, '3645e000-0000-4000-8000-0000000000b1', 50, 0);
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  SELECT item INTO v_row FROM jsonb_array_elements(v_admin->'rows') item
   WHERE item->>'id' = '3645e000-0000-4000-8000-0000000000c1';
  PERFORM pg_temp.t3645_assert(v_row->>'why' = 'Stripe is holding this new account''s funds until they clear.',
    'F no date: until they clear: ' || coalesce(v_row::text, '<missing>'));
END
$f$;

-- ── G: paid-only visit conversion ───────────────────────────────────────────
SET LOCAL session_replication_role = replica;
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, timezone)
VALUES
  ('3645e000-0000-4000-8000-0000000000e1', '3645e000-0000-4000-8000-0000000000b2',
   '3645e000-0000-4000-8000-0000000000a1', 'Honest ticketed', 'honest-ticketed-3645', 'event', 'live', 'Africa/Lagos'),
  ('3645e000-0000-4000-8000-0000000000e2', '3645e000-0000-4000-8000-0000000000b2',
   '3645e000-0000-4000-8000-0000000000a1', 'Honest RSVP', 'honest-rsvp-3645', 'rsvp', 'live', 'Africa/Lagos');
INSERT INTO public.orders(id, event_id, buyer_email, buyer_phone_e164, total_cents, currency,
  payment_method, payment_status, source, created_at, confirmed_at)
VALUES
  ('3645e000-0000-4000-8000-0000000000f1', '3645e000-0000-4000-8000-0000000000e1',
   'paid-3645@example.test', '+2348000003645', 750000, 'NGN', 'online_card', 'paid', 'online_checkout',
   now() - interval '1 day', now() - interval '1 day'),
  ('3645e000-0000-4000-8000-0000000000f2', '3645e000-0000-4000-8000-0000000000e1',
   'code-3645@example.test', '+2348000003646', 0, 'NGN', 'free', 'paid', 'online_checkout',
   now() - interval '1 day', now() - interval '1 day');
INSERT INTO public.event_rsvps(id, event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, created_at)
VALUES ('3645e000-0000-4000-8000-0000000000f3', '3645e000-0000-4000-8000-0000000000e2',
  'Going', 'going-3645@example.test', '+2348000003647', 'going', 'approved', now() - interval '1 day');
INSERT INTO public.reservations(id, brand_id, venue_id, reserved_for, party_size, status, source,
  guest_email, fee_cents, fee_currency, payment_status, created_at)
VALUES ('3645e000-0000-4000-8000-0000000000f4', '3645e000-0000-4000-8000-0000000000b2',
  '3645e000-0000-4000-8000-0000000000f9', now() + interval '3 days', 2, 'confirmed', 'mingla',
  'table-3645@example.test', 0, 'NGN', 'none', now() - interval '1 day');
SET LOCAL session_replication_role = origin;

DO $g$
DECLARE
  v jsonb;
BEGIN
  v := public.offering_traffic_period('3645e000-0000-4000-8000-0000000000b2', NULL, NULL,
    (now() AT TIME ZONE 'UTC')::date - 29, (now() AT TIME ZONE 'UTC')::date, 'UTC', 'NGN', true);
  PERFORM pg_temp.t3645_assert(
    (v#>>'{totals,bookings}')::int = 4
    AND (v#>>'{totals,paid_bookings}')::int = 1
    AND (v#>>'{totals,free_claims}')::int = 2,
    'G bookings 4, paid_bookings 1, free_claims 2: ' || (v->'totals')::text);

  v := public.offering_traffic_rollup_envelope('3645e000-0000-4000-8000-0000000000b2', NULL, NULL, '30d', true);
  PERFORM pg_temp.t3645_assert((v->'totals') ? 'paid_bookings' AND (v->'prior') ? 'free_claims',
    'G totals and prior both carry the new counts');
  v := public.offering_traffic_rollup_envelope('3645e000-0000-4000-8000-0000000000b2', NULL, NULL, 'all', true);
  PERFORM pg_temp.t3645_assert((v#>>'{prior,paid_bookings}')::int = 0 AND (v#>>'{prior,free_claims}')::int = 0,
    'G the all-time prior (empty totals) carries zero counts');
  v := public.offering_traffic_rollup_envelope('3645e000-0000-4000-8000-0000000000b2', NULL, NULL, '30d', false);
  PERFORM pg_temp.t3645_assert((v#>>'{totals,paid_bookings}')::int = 0 AND (v#>>'{totals,free_claims}')::int = 0,
    'G the unauthorized empty totals carry zero counts');
END
$g$;

DO $done$ BEGIN RAISE NOTICE 'issue_3645_honest_payout_states_implementor_pass'; END $done$;

ROLLBACK;
