-- Issue #4928: Paystack payouts waiting on the morning settlement read
-- On its way, not Late.
--
-- What: payout_screen_host_state gains one branch. A Paystack release parked
-- as blocked_balance with error_message paystack_balance_below_release_ceiling
-- reads on_its_way until due + 8 hours, then late_on_us. Every other hold is
-- unchanged (other Paystack errors, OTP, over cap, fee, anchor, re-anchor are
-- still late_on_us once due; the Stripe clearing window is unchanged).
--
-- Why: Paystack ("Settled to Balance") moves each Lagos day's card sales into
-- the transferable balance in one batch at about 03:00-04:30 Lagos time the
-- next morning. A payout matures 24 hours after the sale, so a sale made just
-- after Lagos midnight matures up to about 4.5 hours before its money is in
-- the balance. payout-release-sweep parks it as blocked_balance, retries every
-- 30 minutes and pays it once the batch lands. Until now the host saw "Late,
-- on us" and sync_brand_payout_late_episodes sent a business.payout_late
-- notice for money that was only waiting for Paystack's normal batch. 8 hours
-- covers the worst case (a sale at 00:00 Lagos, settled by about 04:30) and
-- matches the plain-pending window.
--
-- Display and notice only: when money moves, the sweep engine, ops alerts and
-- the outbox are unchanged. Same 6-argument signature, so CREATE OR REPLACE
-- keeps owner and every caller; no caller is re-emitted. No row is changed.
--
-- Rollback: re-run section 2's CREATE OR REPLACE FUNCTION, COMMENT, REVOKE and
-- GRANT for payout_screen_host_state from
-- 20281208013645_issue_3645_honest_payout_states.sql (skip its DROP).
--
-- Invariant I-4928-PAYSTACK-SETTLE-WINDOW is declared and enforced in
-- __tests__/issue_4928_paystack_settlement_window.pg17.test.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.payout_screen_host_state(
  p_status text,
  p_error_message text,
  p_releasable_at timestamptz,
  p_paused boolean,
  p_as_of timestamptz DEFAULT now(),
  p_provider_available_on timestamptz DEFAULT NULL
)
RETURNS text
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE
    WHEN p_status = 'released' THEN 'paid'
    WHEN p_status = 'in_flight' THEN 'on_its_way'
    WHEN p_status = 'cancelled_event' THEN 'cancelled'
    WHEN p_paused THEN 'paused'
    WHEN p_status = 'blocked_kyc' THEN 'needs_you'
    WHEN p_status = 'failed' THEN 'couldnt_send'
    WHEN p_status = 'pending' AND lower(COALESCE(p_error_message, '')) ~
      '(waiting_for_bank|bank|recipient|external.account|destination)' THEN 'waiting_for_bank'
    WHEN p_releasable_at > p_as_of THEN 'scheduled'
    -- issue #3645: the provider is still clearing a new account's funds.
    -- It reads on_its_way until clear date + 2 days (due + 7 days when the
    -- date is unknown), then late_on_us.
    WHEN p_status = 'blocked_balance'
      AND p_error_message = 'stripe_available_balance_below_ledger_release' THEN
      CASE
        WHEN (p_provider_available_on IS NOT NULL
              AND p_as_of >= p_provider_available_on + interval '2 days')
          OR (p_provider_available_on IS NULL
              AND p_as_of >= p_releasable_at + interval '7 days')
        THEN 'late_on_us'
        ELSE 'on_its_way'
      END
    -- issue #4928: Paystack moves each Lagos day's card sales into the
    -- transferable balance in one batch at about 03:00-04:30 Lagos the next
    -- morning, so a payout due before that batch waits for it. It reads
    -- on_its_way until due + 8 hours, then late_on_us.
    WHEN p_status = 'blocked_balance'
      AND p_error_message = 'paystack_balance_below_release_ceiling' THEN
      CASE WHEN p_as_of >= p_releasable_at + interval '8 hours' THEN 'late_on_us' ELSE 'on_its_way' END
    -- issue #3645: every other hold is on Mingla's side once it is due.
    WHEN p_status IN ('blocked_balance', 'blocked_otp', 'blocked_over_cap',
      'fee_unreconciled', 'blocked_anchor', 'reanchored') THEN 'late_on_us'
    WHEN p_status = 'pending' AND btrim(COALESCE(p_error_message, '')) <> '' THEN 'late_on_us'
    -- Only a plain pending payout with no error keeps the 8-hour window.
    WHEN p_releasable_at + interval '8 hours' <= p_as_of THEN 'late_on_us'
    ELSE 'sending_today'
  END;
$fn$;

COMMENT ON FUNCTION public.payout_screen_host_state(text, text, timestamptz, boolean, timestamptz, timestamptz) IS
  'Issue #3645 / #4928: canonical host-facing payout state, the only payout-state classifier. Mingla-side holds are late_on_us once due; a provider clearing a new account''s funds (Stripe blocked_balance on stripe_available_balance_below_ledger_release) is on_its_way until provider_available_on + 2 days (due + 7 days when unknown); a Paystack payout waiting on the next-morning settlement batch (blocked_balance on paystack_balance_below_release_ceiling) is on_its_way until due + 8h; only these and a plain pending payout keep a window. Server-side error classification prevents clients from parsing provider errors.';

REVOKE ALL ON FUNCTION public.payout_screen_host_state(text, text, timestamptz, boolean, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payout_screen_host_state(text, text, timestamptz, boolean, timestamptz, timestamptz)
  TO service_role;

COMMIT;
