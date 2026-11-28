-- Issue #3645 (18 Nov payments audit, item 5): a source refund that reached
-- failed_terminal ("needs support review") stays stopped.
--
-- Before this, nothing stopped it. claim_source_refund_operations hands out
-- every row whose financial_state is not 'reconciled', and the provider-event
-- recorder never moves next_retry_at, so a failed_terminal row was claimed on
-- the next 5-minute tick. The runner then failed at ensure_source_refund_attempt
-- ('attempt_not_allowed' for a failed_terminal leg), and
-- schedule_source_refund_retry recomputed financial_state with its trailing
-- ELSE 'pending' and overwrote last_error_code. That repeated forever, reopened
-- the obligation, and (claims are ORDER BY requested_at LIMIT 25) 25 such rows
-- would starve every newer refund. It already happened to a Stripe refund that
-- came back failed or canceled; the #3645 runner change stops a Paystack
-- refund the same way, so this lands first.
--
-- 1. Both claims skip a row with a failed_terminal leg. Admin's retry_terminal
--    moves those legs back to 'queued', so a person can still re-queue one.
-- 2. schedule_source_refund_retry leaves a row with a failed_terminal leg
--    exactly as it is.
-- 3. An index for the runner's retry-history read (refund, event type, time).
--
-- Rows that already loop (leg failed_terminal, financial_state reopened to
-- 'pending') are covered by 1 and 2 because both test the legs, not
-- financial_state. They are not rewritten here: their financial_state is left
-- for ops, so this migration moves no row.

-- 1a. Restated from 20270411002079_issue_2079_paystack_late_refund_identity.sql
--     (the latest definition). The ONLY change is the failed_terminal line.
CREATE OR REPLACE FUNCTION public.claim_source_refund_operations(
  p_worker_id text,p_limit integer,p_now timestamptz
) RETURNS SETOF public.source_refunds
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF char_length(COALESCE(p_worker_id,''))<3 OR p_limit<1 OR p_limit>25 THEN
    RAISE EXCEPTION 'invalid_claim';
  END IF;
  RETURN QUERY
  WITH candidates AS (
    SELECT id FROM public.source_refunds
    WHERE financial_state <> 'reconciled'
      AND buyer_state <> 'failed_terminal' AND fee_state <> 'failed_terminal'
      AND NOT (
        source_type='ticket_checkout_session'
        AND refund_kind='late_payment_no_value'
        AND (buyer_state='needs_attention' OR financial_state='needs_attention'
          OR (provider='paystack' AND paystack_transaction_id IS NULL)
          OR (provider='stripe' AND stripe_charge_id IS NULL))
      )
      AND (lease_owner IS NULL OR leased_at < p_now-interval '10 minutes')
      AND (next_retry_at IS NULL OR next_retry_at<=p_now)
    ORDER BY requested_at,id FOR UPDATE SKIP LOCKED LIMIT p_limit
  )
  UPDATE public.source_refunds sr SET lease_owner=p_worker_id,leased_at=p_now,updated_at=p_now
  FROM candidates c WHERE sr.id=c.id RETURNING sr.*;
END $$;
REVOKE ALL ON FUNCTION public.claim_source_refund_operations(text,integer,timestamptz)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_source_refund_operations(text,integer,timestamptz)
  TO service_role;

-- 1b. Restated from 20270710003391_issue_3391_venue_staff_cancel_refund.sql
--     (the latest definition). The ONLY change is the failed_terminal line.
CREATE OR REPLACE FUNCTION public.issue_3391_claim_source_refund_operation(
  p_refund_id uuid,
  p_worker_id text,
  p_now timestamptz DEFAULT now()
) RETURNS SETOF public.source_refunds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  IF char_length(COALESCE(p_worker_id, '')) < 3 OR p_refund_id IS NULL THEN
    RAISE EXCEPTION 'invalid_claim';
  END IF;
  RETURN QUERY
  UPDATE public.source_refunds sr
     SET lease_owner = p_worker_id, leased_at = p_now, updated_at = p_now
   WHERE sr.id = p_refund_id
     AND sr.financial_state <> 'reconciled'
     AND sr.buyer_state <> 'failed_terminal' AND sr.fee_state <> 'failed_terminal'
     AND (sr.lease_owner IS NULL OR sr.leased_at < p_now - interval '10 minutes')
     AND (sr.next_retry_at IS NULL OR sr.next_retry_at <= p_now)
  RETURNING sr.*;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3391_claim_source_refund_operation(uuid, text, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3391_claim_source_refund_operation(uuid, text, timestamptz)
  TO service_role;

-- 2. Restated from 20270131001221_issue_1221_source_refund_control_plane.sql
--    (the only definition). The ONLY change is the failed_terminal early
--    return: the lease is released and nothing else on the row moves.
CREATE OR REPLACE FUNCTION public.schedule_source_refund_retry(
  p_refund_id uuid,p_safe_reason_code text,p_now timestamptz DEFAULT now()
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v public.source_refunds%ROWTYPE; v_attempts integer;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_safe_reason_code IS NULL OR p_safe_reason_code !~ '^[a-z0-9_]{3,80}$' THEN
    RAISE EXCEPTION 'invalid_reason_code';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  IF v.buyer_state='failed_terminal' OR v.fee_state='failed_terminal' THEN
    UPDATE public.source_refunds SET lease_owner=NULL,leased_at=NULL
    WHERE id=v.id RETURNING * INTO v;
    RETURN public.issue_1221_source_refund_summary(v);
  END IF;
  SELECT count(*)::integer INTO v_attempts
  FROM public.source_refund_attempts WHERE refund_id=v.id;
  UPDATE public.source_refunds SET
    buyer_state=CASE WHEN buyer_state IN ('queued','provider_pending')
      THEN 'failed_retryable' ELSE buyer_state END,
    fee_state=CASE WHEN fee_state IN ('queued','provider_pending')
      THEN 'failed_retryable' ELSE fee_state END,
    financial_state=CASE
      WHEN buyer_state='processed' AND fee_state IN ('processed','not_required') THEN 'reconciled'
      ELSE 'pending' END,
    last_error_code=p_safe_reason_code,
    next_retry_at=p_now+make_interval(secs=>least(3600,30*(2^least(v_attempts,7))::integer)),
    lease_owner=NULL,leased_at=NULL,updated_at=p_now
  WHERE id=v.id RETURNING * INTO v;
  INSERT INTO public.source_refund_events(
    refund_id,event_key,event_type,to_state,actor_type,safe_reason_code
  ) VALUES(
    v.id,'retry-scheduled:'||v.id||':'||extract(epoch from p_now)::bigint,
    'retry_scheduled','failed_retryable','system',p_safe_reason_code
  ) ON CONFLICT(event_key) DO NOTHING;
  RETURN public.issue_1221_source_refund_summary(v);
END $$;
REVOKE ALL ON FUNCTION public.schedule_source_refund_retry(uuid,text,timestamptz)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_source_refund_retry(uuid,text,timestamptz)
  TO service_role;

-- 3. The runner's retry-history read: one refund's retry_scheduled events
--    since its attempt began.
CREATE INDEX IF NOT EXISTS source_refund_events_issue_3645_retry_history_idx
  ON public.source_refund_events (refund_id, event_type, created_at);
