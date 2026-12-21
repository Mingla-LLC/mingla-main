-- A Stripe Charge id is `ch_…` for cards and `py_…` for many other payment
-- methods (Link, Cash App, Klarna, bank debits). Both are Charge objects
-- (`object: "charge"`). Every paid-identity check here accepted only `ch_…`,
-- so a buyer who paid with Link was charged and never got a ticket: the
-- identity check flagged the charge as missing, and the attention capture
-- then refused the same `py_…` id as invalid evidence, so the reconciler
-- failed every 15 minutes with no order, no refund and no alert.
--
-- This migration widens the one shape rule, in place, in the five live
-- functions and the one CHECK constraint that carry it. It rewrites only the
-- quoted pattern and asserts the exact number of rewrites per object, so a
-- body that drifted from what this expects fails the migration instead of
-- shipping half a fix.

DO $migrate$
DECLARE
  v_old CONSTANT text := '''^ch_[A-Za-z0-9]+$''';
  v_new CONSTANT text := '''^(ch|py)_[A-Za-z0-9]+$''';
  v_target record;
  v_def text;
  v_found integer;
BEGIN
  FOR v_target IN
    SELECT * FROM (VALUES
      ('public.biz_ticket_checkout_finalize(uuid,text,text,text,text,text,text,boolean)'::regprocedure, 1),
      ('public.issue_2079_capture_ticket_paid_identity_attention(uuid,text,text,text,text,text,text)'::regprocedure, 1),
      ('public.issue_2079_verify_ticket_paid_identity(uuid,text,text,text,text,text)'::regprocedure, 1),
      ('public.issue_1930_mint_ticket_late_reversal(uuid,text,text,text,text)'::regprocedure, 1),
      ('public.release_ticket_checkout_evidence_hold(uuid,text,text,text,text,text,bigint,text)'::regprocedure, 1)
    ) AS t(fn, expected)
  LOOP
    v_def := pg_get_functiondef(v_target.fn);
    v_found := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
    IF v_found <> v_target.expected THEN
      RAISE EXCEPTION 'py charge identity: % has % ch_-only rules, expected %',
        v_target.fn, v_found, v_target.expected;
    END IF;
    -- Literal arguments, not v_old/v_new, so the #1860 gate can read this EXECUTE.
    EXECUTE replace(v_def, '''^ch_[A-Za-z0-9]+$''', '''^(ch|py)_[A-Za-z0-9]+$''');
    v_def := pg_get_functiondef(v_target.fn);
    IF position(v_old IN v_def) > 0 OR position(v_new IN v_def) = 0 THEN
      RAISE EXCEPTION 'py charge identity: % was not rewritten', v_target.fn;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND position(v_old IN p.prosrc) > 0
  ) THEN
    RAISE EXCEPTION 'py charge identity: a public function still accepts only ch_ charge ids';
  END IF;
END $migrate$;

-- The second half of the failure: when the identity check finds a charge id
-- it does not recognise (`paid_provider_charge_missing`), it handed that same
-- id to the attention capture, which REFUSES an unrecognised Stripe charge id
-- with `invalid_stripe_evidence`. So instead of holding the paid session for
-- review, every caller (webhook, confirm, sweep) errored and retried forever.
-- A missing charge is now held with NO charge id, which the capture accepts
-- (and the refund worker will not touch until a person supplies one).
DO $hold$
DECLARE
  v_old CONSTANT text := 'p_paystack_transaction_id,p_stripe_charge_id,';
  v_new CONSTANT text := 'p_paystack_transaction_id,CASE WHEN v_reason=''paid_provider_charge_missing'' THEN NULL ELSE p_stripe_charge_id END,';
  v_fn regprocedure;
  v_def text;
  v_found integer;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.issue_2079_verify_ticket_paid_identity(uuid,text,text,text,text,text)'::regprocedure,
    'public.issue_1930_mint_ticket_late_reversal(uuid,text,text,text,text)'::regprocedure
  ] LOOP
    v_def := pg_get_functiondef(v_fn);
    v_found := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
    IF v_found <> 1 OR position('issue_2079_capture_ticket_paid_identity_attention' IN v_def) = 0 THEN
      RAISE EXCEPTION 'py charge identity: % capture hand-off not found exactly once (%)', v_fn, v_found;
    END IF;
    EXECUTE replace(v_def, 'p_paystack_transaction_id,p_stripe_charge_id,',
      'p_paystack_transaction_id,CASE WHEN v_reason=''paid_provider_charge_missing'' THEN NULL ELSE p_stripe_charge_id END,');
    IF position(v_new IN pg_get_functiondef(v_fn)) = 0 THEN
      RAISE EXCEPTION 'py charge identity: % capture hand-off was not rewritten', v_fn;
    END IF;
  END LOOP;
END $hold$;

ALTER TABLE public.source_refunds
  DROP CONSTRAINT source_refunds_issue_2079_secondary_identity_shape;
ALTER TABLE public.source_refunds
  ADD CONSTRAINT source_refunds_issue_2079_secondary_identity_shape CHECK (
    NOT (source_type = 'ticket_checkout_session' AND refund_kind = 'late_payment_no_value')
    OR (
      provider_payment_reference <> ''
      AND (
        (provider = 'paystack' AND stripe_charge_id IS NULL
          AND (paystack_transaction_id IS NULL
            OR (paystack_transaction_id >= 1 AND paystack_transaction_id <= 9007199254740991::bigint)))
        OR (provider = 'stripe' AND paystack_transaction_id IS NULL
          AND provider_payment_reference ~ '^pi_[A-Za-z0-9]+$'
          AND (stripe_charge_id IS NULL OR stripe_charge_id ~ '^(ch|py)_[A-Za-z0-9]+$'))
      )
    )
  );
