\set ON_ERROR_STOP on
BEGIN;

-- Issue #3645 (audit item 5): a source refund that reached failed_terminal
-- ("needs support review") stays stopped. Before
-- 20281207003645_issue_3645_source_refund_terminal_stop.sql the sweep claimed
-- it again every tick, and schedule_source_refund_retry flipped its
-- financial_state back to 'pending' and overwrote its last_error_code.
--
-- Negative controls: a queued row is still claimed and still rescheduled, so
-- this would fail against a claim that handed out nothing.

INSERT INTO auth.users (
  id, instance_id, aud, role, email, created_at, updated_at
) VALUES (
  '00000000-3645-4000-8000-000000000050',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'refund-3645@example.test', now(), now()
);

INSERT INTO public.creator_accounts (id, email, created_at)
VALUES ('00000000-3645-4000-8000-000000000050',
        'refund-3645@example.test', now());

INSERT INTO public.brands (
  id, account_id, name, slug, default_currency, created_at, updated_at
) VALUES (
  '00000000-3645-4000-8000-000000000051',
  '00000000-3645-4000-8000-000000000050',
  'Issue 3645 Refund Brand', 'issue-3645-refund-brand', 'NGN', now(), now()
);

INSERT INTO public.venue_listings (
  id, brand_id, slug, name, lat, lng, venue_category, claim_status
) VALUES (
  '00000000-3645-4000-8000-000000000052',
  '00000000-3645-4000-8000-000000000051',
  'issue3645refund', 'Issue 3645 Refund Venue', 6.45, 3.47,
  'restaurant', 'verified'
);

-- 60: terminal, financial_state terminal (what the recorder writes).
-- 61: terminal leg, financial_state already reopened to 'pending' (a row the
--     old loop had flipped).
-- 62: queued (claimable control). 63: queued (single-claim control).
INSERT INTO public.source_refunds (
  id, source_type, source_id, subject_id, brand_id, venue_id, refund_kind,
  requested_by_type, reason, provider, currency, original_charge_cents,
  buyer_refund_requested_cents, buyer_refund_processed_cents, buyer_state,
  fee_reversal_required_cents, fee_reversal_processed_cents, fee_state,
  fee_leg_kind, financial_state, organizer_refund_liability_cents,
  platform_fee_absorption_cents, provider_payment_reference, idempotency_key,
  ops_status, attention_generation, last_error_code, requested_at
) VALUES
  ('00000000-3645-4000-8000-000000000060', 'venue_reservation',
   '00000000-3645-4000-8000-000000000070', '00000000-3645-4000-8000-000000000070',
   '00000000-3645-4000-8000-000000000051', '00000000-3645-4000-8000-000000000052',
   'venue_eligible_cancel', 'system', 'Issue 3645 terminal probe',
   'paystack', 'NGN', 20000, 20000, 0, 'failed_terminal', 0, 0, 'not_required',
   'not_required', 'failed_terminal', 20000, 0,
   'issue-3645-terminal', 'issue-3645-refund-terminal', 'none', 1,
   'paystack_refund_refused', now() - interval '3 days'),
  ('00000000-3645-4000-8000-000000000061', 'venue_reservation',
   '00000000-3645-4000-8000-000000000071', '00000000-3645-4000-8000-000000000071',
   '00000000-3645-4000-8000-000000000051', '00000000-3645-4000-8000-000000000052',
   'venue_eligible_cancel', 'system', 'Issue 3645 reopened probe',
   'paystack', 'NGN', 20000, 20000, 0, 'failed_terminal', 0, 0, 'not_required',
   'not_required', 'pending', 20000, 0,
   'issue-3645-reopened', 'issue-3645-refund-reopened', 'none', 1,
   'source_refund_attempt_prepare_failed', now() - interval '2 days'),
  ('00000000-3645-4000-8000-000000000062', 'venue_reservation',
   '00000000-3645-4000-8000-000000000072', '00000000-3645-4000-8000-000000000072',
   '00000000-3645-4000-8000-000000000051', '00000000-3645-4000-8000-000000000052',
   'venue_eligible_cancel', 'system', 'Issue 3645 queued probe',
   'paystack', 'NGN', 20000, 20000, 0, 'queued', 0, 0, 'not_required',
   'not_required', 'pending', 20000, 0,
   'issue-3645-queued', 'issue-3645-refund-queued', 'none', 1,
   NULL, now() - interval '1 day'),
  ('00000000-3645-4000-8000-000000000063', 'venue_reservation',
   '00000000-3645-4000-8000-000000000073', '00000000-3645-4000-8000-000000000073',
   '00000000-3645-4000-8000-000000000051', '00000000-3645-4000-8000-000000000052',
   'venue_eligible_cancel', 'system', 'Issue 3645 single-claim probe',
   'paystack', 'NGN', 20000, 20000, 0, 'queued', 0, 0, 'not_required',
   'not_required', 'pending', 20000, 0,
   'issue-3645-single', 'issue-3645-refund-single', 'none', 1,
   NULL, now() - interval '1 day'),
  -- 65: reopened like 61, but already escalated by ops.
  ('00000000-3645-4000-8000-000000000065', 'venue_reservation',
   '00000000-3645-4000-8000-000000000075', '00000000-3645-4000-8000-000000000075',
   '00000000-3645-4000-8000-000000000051', '00000000-3645-4000-8000-000000000052',
   'venue_eligible_cancel', 'system', 'Issue 3645 escalated probe',
   'paystack', 'NGN', 20000, 20000, 0, 'failed_terminal', 0, 0, 'not_required',
   'not_required', 'pending', 20000, 0,
   'issue-3645-escalated', 'issue-3645-refund-escalated', 'escalated', 1,
   'runner_failed', now() - interval '2 days');

-- 64: buyer refunded, only the Stripe fee leg stopped (fee_state alone).
INSERT INTO public.source_refunds (
  id, source_type, source_id, subject_id, brand_id, venue_id, refund_kind,
  requested_by_type, reason, provider, currency, original_charge_cents,
  original_application_fee_cents,
  buyer_refund_requested_cents, buyer_refund_processed_cents, buyer_state,
  fee_reversal_required_cents, fee_reversal_processed_cents, fee_state,
  fee_leg_kind, financial_state, organizer_refund_liability_cents,
  platform_fee_absorption_cents, provider_payment_reference, idempotency_key,
  ops_status, attention_generation, last_error_code, requested_at,
  provider_account_reference, stripe_application_fee_id
) VALUES
  ('00000000-3645-4000-8000-000000000064', 'venue_reservation',
   '00000000-3645-4000-8000-000000000074', '00000000-3645-4000-8000-000000000074',
   '00000000-3645-4000-8000-000000000051', '00000000-3645-4000-8000-000000000052',
   'venue_eligible_cancel', 'system', 'Issue 3645 fee-leg probe',
   'stripe', 'USD', 2000, 200, 2000, 2000, 'processed', 200, 0, 'failed_terminal',
   'stripe_application_fee_refund', 'failed_terminal', 1800, 200,
   'pi_issue3645fee', 'issue-3645-refund-fee', 'none', 1,
   'stripe_fee_refund_failed', now() - interval '4 days',
   'acct_issue3645', 'fee_issue3645');

DO $terminal_stop$
DECLARE
  v_terminal uuid := '00000000-3645-4000-8000-000000000060';
  v_reopened uuid := '00000000-3645-4000-8000-000000000061';
  v_queued   uuid := '00000000-3645-4000-8000-000000000062';
  v_single   uuid := '00000000-3645-4000-8000-000000000063';
  v_fee      uuid := '00000000-3645-4000-8000-000000000064';
  v_escal    uuid := '00000000-3645-4000-8000-000000000065';
  v_repaired integer;
  v_claimed  uuid[];
  v_row      public.source_refunds%ROWTYPE;
  v_events   integer;
  v_result   jsonb;
BEGIN
  -- 1. The single-refund claim (venue staff cancel) skips a terminal row and
  --    still claims a queued one.
  IF EXISTS (SELECT 1 FROM public.issue_3391_claim_source_refund_operation(
      v_terminal, 'issue-3645-single', now())) THEN
    RAISE EXCEPTION '#3645 single claim handed out a failed_terminal refund';
  END IF;
  IF EXISTS (SELECT 1 FROM public.issue_3391_claim_source_refund_operation(
      v_fee, 'issue-3645-single', now())) THEN
    RAISE EXCEPTION '#3645 single claim handed out a refund whose fee leg stopped';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.issue_3391_claim_source_refund_operation(
      v_single, 'issue-3645-single', now())) THEN
    RAISE EXCEPTION '#3645 control: single claim did not claim a queued refund';
  END IF;

  -- 2. The sweep claim skips both terminal rows and still hands out the queued one.
  SELECT array_agg(id) INTO v_claimed
  FROM public.claim_source_refund_operations('issue-3645-sweep', 25, now());
  IF v_claimed IS NULL OR NOT (v_queued = ANY(v_claimed)) THEN
    RAISE EXCEPTION '#3645 control: queued refund not claimed (%)', v_claimed;
  END IF;
  IF v_terminal = ANY(v_claimed) THEN
    RAISE EXCEPTION '#3645 failed_terminal refund was claimed again';
  END IF;
  IF v_reopened = ANY(v_claimed) THEN
    RAISE EXCEPTION '#3645 reopened failed_terminal refund was claimed again';
  END IF;
  IF v_fee = ANY(v_claimed) THEN
    RAISE EXCEPTION '#3645 a refund whose fee leg stopped was claimed again';
  END IF;

  -- 3. Rescheduling a terminal row moves nothing but the lease.
  UPDATE public.source_refunds SET lease_owner='issue-3645-old', leased_at=now()
  WHERE id=v_terminal;
  v_result := public.schedule_source_refund_retry(v_terminal, 'runner_failed', now());
  SELECT * INTO v_row FROM public.source_refunds WHERE id=v_terminal;
  IF v_row.financial_state <> 'failed_terminal'
     OR v_row.buyer_state <> 'failed_terminal'
     OR v_row.last_error_code IS DISTINCT FROM 'paystack_refund_refused'
     OR v_row.next_retry_at IS NOT NULL
     OR v_row.lease_owner IS NOT NULL OR v_row.leased_at IS NOT NULL THEN
    RAISE EXCEPTION '#3645 schedule_source_refund_retry reopened a terminal refund: % % % % %',
      v_row.financial_state, v_row.buyer_state, v_row.last_error_code,
      v_row.next_retry_at, v_row.lease_owner;
  END IF;
  SELECT count(*) INTO v_events FROM public.source_refund_events
  WHERE refund_id=v_terminal AND event_type='retry_scheduled';
  IF v_events <> 0 THEN
    RAISE EXCEPTION '#3645 a terminal refund got a retry_scheduled event';
  END IF;

  -- The reopened row: financial_state is left as it is (no data rewrite), and
  -- its terminal leg is not turned back into a retry.
  PERFORM public.schedule_source_refund_retry(v_reopened, 'runner_failed', now());
  SELECT * INTO v_row FROM public.source_refunds WHERE id=v_reopened;
  IF v_row.buyer_state <> 'failed_terminal'
     OR v_row.last_error_code IS DISTINCT FROM 'source_refund_attempt_prepare_failed'
     OR v_row.next_retry_at IS NOT NULL THEN
    RAISE EXCEPTION '#3645 schedule_source_refund_retry touched a reopened terminal refund';
  END IF;

  -- A stopped fee leg alone also leaves the row as it is.
  PERFORM public.schedule_source_refund_retry(v_fee, 'runner_failed', now());
  SELECT * INTO v_row FROM public.source_refunds WHERE id=v_fee;
  IF v_row.financial_state <> 'failed_terminal' OR v_row.fee_state <> 'failed_terminal'
     OR v_row.last_error_code IS DISTINCT FROM 'stripe_fee_refund_failed'
     OR v_row.next_retry_at IS NOT NULL THEN
    RAISE EXCEPTION '#3645 schedule_source_refund_retry reopened a stopped fee leg';
  END IF;

  -- 4. Control: a non-terminal row is still rescheduled exactly as before.
  PERFORM public.schedule_source_refund_retry(v_queued, 'paystack_refund_refused', now());
  SELECT * INTO v_row FROM public.source_refunds WHERE id=v_queued;
  IF v_row.buyer_state <> 'failed_retryable'
     OR v_row.financial_state <> 'pending'
     OR v_row.last_error_code IS DISTINCT FROM 'paystack_refund_refused'
     OR v_row.next_retry_at IS NULL OR v_row.lease_owner IS NOT NULL THEN
    RAISE EXCEPTION '#3645 control: queued refund was not rescheduled';
  END IF;
  SELECT count(*) INTO v_events FROM public.source_refund_events
  WHERE refund_id=v_queued AND event_type='retry_scheduled'
    AND safe_reason_code='paystack_refund_refused';
  IF v_events <> 1 THEN
    RAISE EXCEPTION '#3645 control: retry_scheduled event missing (%)', v_events;
  END IF;

  -- 5. A person can still re-queue a terminal refund: Admin retry_terminal
  --    moves the leg back to queued, clears the old refund id (the new
  --    attempt's refund must be able to replace it), and the claim hands it
  --    out again.
  UPDATE public.source_refunds SET provider_refund_id='7364599' WHERE id=v_terminal;
  PERFORM public.admin_request_source_refund_action(
    v_terminal, 'retry_terminal', 'Paystack balance topped up',
    '00000000-3645-4000-8000-000000000050', 'refund-3645@example.test');
  SELECT * INTO v_row FROM public.source_refunds WHERE id=v_terminal;
  IF v_row.buyer_state <> 'queued' OR v_row.financial_state <> 'pending'
     OR v_row.provider_refund_id IS NOT NULL THEN
    RAISE EXCEPTION '#3645 retry_terminal did not re-queue cleanly: % % %',
      v_row.buyer_state, v_row.financial_state, v_row.provider_refund_id;
  END IF;
  UPDATE public.source_refunds SET next_retry_at=now() - interval '1 second' WHERE id=v_terminal;
  -- A stopped fee leg alone keeps the buyer's refund id (that refund succeeded).
  UPDATE public.source_refunds SET provider_refund_id='re_issue3645' WHERE id=v_fee;
  PERFORM public.admin_request_source_refund_action(
    v_fee, 'retry_terminal', 'Fee refund retried',
    '00000000-3645-4000-8000-000000000050', 'refund-3645@example.test');
  IF (SELECT provider_refund_id FROM public.source_refunds WHERE id=v_fee) IS DISTINCT FROM 're_issue3645' THEN
    RAISE EXCEPTION '#3645 retry_terminal cleared a processed buyer refund id';
  END IF;
  SELECT array_agg(id) INTO v_claimed
  FROM public.claim_source_refund_operations('issue-3645-after-retry', 25, now());
  IF v_claimed IS NULL OR NOT (v_terminal = ANY(v_claimed)) THEN
    RAISE EXCEPTION '#3645 a re-queued refund is no longer claimable';
  END IF;

  -- 6. The repair puts reopened rows back to failed_terminal for ops review,
  --    keeps an escalation, and touches nothing else.
  v_repaired := public.issue_3645_repair_reopened_terminal_source_refunds();
  IF v_repaired <> 2 THEN
    RAISE EXCEPTION '#3645 repair touched % rows, expected the 2 reopened ones', v_repaired;
  END IF;
  SELECT * INTO v_row FROM public.source_refunds WHERE id=v_reopened;
  IF v_row.financial_state <> 'failed_terminal' OR v_row.ops_status <> 'needs_review'
     OR v_row.buyer_state <> 'failed_terminal' THEN
    RAISE EXCEPTION '#3645 repair did not restore the reopened refund: % %',
      v_row.financial_state, v_row.ops_status;
  END IF;
  SELECT * INTO v_row FROM public.source_refunds WHERE id=v_escal;
  IF v_row.financial_state <> 'failed_terminal' OR v_row.ops_status <> 'escalated' THEN
    RAISE EXCEPTION '#3645 repair dropped an escalation';
  END IF;
  SELECT * INTO v_row FROM public.source_refunds WHERE id=v_queued;
  IF v_row.financial_state <> 'pending' OR v_row.ops_status <> 'none' THEN
    RAISE EXCEPTION '#3645 repair touched a live refund';
  END IF;

  -- 7. The runner's stop flag: review for ops, an escalation kept, safe codes only.
  IF public.issue_3645_flag_source_refund_stopped(v_queued, 'paystack_refund_refused') IS NOT TRUE THEN
    RAISE EXCEPTION '#3645 flag did not answer true';
  END IF;
  SELECT * INTO v_row FROM public.source_refunds WHERE id=v_queued;
  IF v_row.ops_status <> 'needs_review' THEN
    RAISE EXCEPTION '#3645 flag did not mark the refund for review';
  END IF;
  PERFORM public.issue_3645_flag_source_refund_stopped(v_escal, 'paystack_refund_refused');
  IF (SELECT ops_status FROM public.source_refunds WHERE id=v_escal) <> 'escalated' THEN
    RAISE EXCEPTION '#3645 flag dropped an escalation';
  END IF;
  BEGIN
    PERFORM public.issue_3645_flag_source_refund_stopped(v_queued, 'Not A Code');
    RAISE EXCEPTION '#3645 flag accepted an unsafe reason code';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'invalid_reason_code' THEN RAISE; END IF;
  END;

  -- 8. A stopped refund that a person retries and that then succeeds clears
  --    its ticket session / RSVP contribution from failed_terminal.
  IF pg_get_functiondef('public.record_source_refund_provider_event(uuid,text,integer,text,text,text,text,integer,text,text)'::regprocedure)
     NOT LIKE '%reversal_state IN (''paid_reversal_pending'',''failed_terminal'')%AND order_id IS NULL%state IN (''paid_reversal_pending'',''terminal_failed'')%reversal_state IN (''paid_reversal_pending'',''failed_terminal'')%' THEN
    RAISE EXCEPTION '#3645 recorder success branches still skip a failed_terminal subject';
  END IF;

  -- 9. The retry-history index exists, and the privileges are unchanged.
  IF to_regclass('public.source_refund_events_issue_3645_retry_history_idx') IS NULL THEN
    RAISE EXCEPTION '#3645 retry-history index missing';
  END IF;
  IF has_function_privilege('authenticated',
       'public.schedule_source_refund_retry(uuid,text,timestamptz)', 'EXECUTE')
     OR has_function_privilege('anon',
       'public.claim_source_refund_operations(text,integer,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated',
       'public.issue_3391_claim_source_refund_operation(uuid,text,timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('service_role',
       'public.schedule_source_refund_retry(uuid,text,timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('service_role',
       'public.claim_source_refund_operations(text,integer,timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('service_role',
       'public.issue_3391_claim_source_refund_operation(uuid,text,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated',
       'public.issue_3645_flag_source_refund_stopped(uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role',
       'public.issue_3645_flag_source_refund_stopped(uuid,text)', 'EXECUTE')
     OR has_function_privilege('service_role',
       'public.issue_3645_repair_reopened_terminal_source_refunds()', 'EXECUTE')
     OR has_function_privilege('authenticated',
       'public.record_source_refund_provider_event(uuid,text,integer,text,text,text,text,integer,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION '#3645 source refund function privileges changed';
  END IF;
END
$terminal_stop$;

ROLLBACK;
