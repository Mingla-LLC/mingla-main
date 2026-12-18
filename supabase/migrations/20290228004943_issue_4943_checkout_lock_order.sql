-- #4943 checkout deadlocks on a busy free event: checkout lock modes.
--
-- Checkout locked the event row and then the brand row FOR UPDATE. Every
-- foreign-key insert that references a brand or an event (consent records,
-- guest-list ingest, roster change rows, orders and tickets of other buyers)
-- takes FOR KEY SHARE on that row, and FOR UPDATE conflicts with FOR KEY SHARE.
-- Those inserts reach the brand first and the event second, so they deadlocked
-- with checkout (266 times in 7 days on one brand).
--
-- This migration changes the lock MODES only, never the order:
--   events  FOR UPDATE -> FOR NO KEY UPDATE
--   brands  FOR UPDATE -> FOR SHARE
-- in six checkout functions. Both modes still conflict with every writer of
-- those rows (UPDATE, FOR UPDATE, FOR NO KEY UPDATE) and with each other on the
-- event, so checkouts on one event still queue, and owner transfer, brand
-- soft delete, event edits and access-policy writers still wait for an
-- in-flight checkout. Neither mode conflicts with FOR KEY SHARE, which closes
-- the deadlock cycles. Checkouts on different events of one brand no longer
-- queue behind each other (FOR SHARE is shared).
--
-- Each body below is the current body (pg_get_functiondef after the full
-- migration chain) with exactly these lock clauses changed, plus the
-- access-decision comment that stated the old rule. Signatures, return values,
-- errors, SECURITY DEFINER and search_path are unchanged. CREATE OR REPLACE
-- keeps the existing grants, owners and comments.
--
-- Rollback: re-apply supabase/migrations/__tests__/fixtures/issue_4943_pre_lock_bodies.sql
-- (the six bodies exactly as they were before this migration) in a new migration.
--
-- invariant issue_4943_checkout_lock_modes: checkout paths lock events FOR NO KEY UPDATE then brands FOR SHARE (order unchanged from #2101 A3.1). They never take FOR UPDATE on events or brands, never UPDATE brands, and never lock brand-before-event. Writers of events/brands keep FOR UPDATE / UPDATE and therefore still conflict.
-- Enforced by supabase/migrations/__tests__/issue_4943_checkout_lock_modes.catalog.pg17.test.sql
-- and supabase/migrations/__tests__/issue_4943_checkout_lock_order.implementor.pg17.test.sql.

CREATE OR REPLACE FUNCTION public.issue_2101_ticket_checkout_access_decision(p_event_id uuid, p_buyer_user_id uuid, p_snapshot_mode text DEFAULT NULL::text, p_snapshot_restrictive_epoch bigint DEFAULT NULL::bigint, p_snapshot_membership_id uuid DEFAULT NULL::uuid, p_snapshot_membership_epoch bigint DEFAULT NULL::bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_event public.events%ROWTYPE;
  v_brand public.brands%ROWTYPE;
  v_policy public.event_ticket_checkout_access%ROWTYPE;
  v_member public.event_ticket_checkout_allowed_buyers%ROWTYPE;
  v_state text;
  v_continuation boolean := p_snapshot_mode IS NOT NULL;
BEGIN
  -- invariant issue_4943_checkout_lock_modes: checkout paths lock events FOR NO KEY UPDATE then brands FOR SHARE (order unchanged from #2101 A3.1). They never take FOR UPDATE on events or brands, never UPDATE brands, and never lock brand-before-event. Writers of events/brands keep FOR UPDATE / UPDATE and therefore still conflict.
  SELECT e.* INTO v_event FROM public.events e WHERE e.id=p_event_id FOR NO KEY UPDATE;
  IF NOT FOUND OR v_event.deleted_at IS NOT NULL THEN
    RETURN 'event_unavailable';
  END IF;
  SELECT b.* INTO v_brand FROM public.brands b
    WHERE b.id=v_event.brand_id AND b.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN 'event_unavailable'; END IF;

  SELECT * INTO v_policy FROM public.event_ticket_checkout_access
    WHERE event_id=p_event_id;

  -- No row or explicit 'unrestricted' is the legacy path. Membership snapshots
  -- are ignored; named -> unrestricted is an EXPANSION, so every current
  -- session stays valid.
  IF NOT FOUND OR v_policy.mode='unrestricted' THEN
    RETURN 'allowed_unrestricted';
  END IF;

  v_state := public.issue_2101_named_buyer_state(p_event_id, p_buyer_user_id);
  IF v_state='sign_in_required' THEN RETURN 'sign_in_required'; END IF;
  IF v_state<>'allowed' THEN RETURN 'checkout_restricted'; END IF;

  IF v_continuation THEN
    SELECT * INTO v_member FROM public.event_ticket_checkout_allowed_buyers
      WHERE event_id=p_event_id AND buyer_user_id=p_buyer_user_id
        AND removed_at IS NULL;
    IF p_snapshot_mode<>'named_buyers'
       OR p_snapshot_restrictive_epoch IS DISTINCT FROM v_policy.restrictive_epoch
       OR p_snapshot_membership_id IS DISTINCT FROM v_member.membership_id
       OR p_snapshot_membership_epoch IS DISTINCT FROM v_member.membership_epoch
    THEN
      RETURN 'snapshot_stale';
    END IF;
  END IF;

  RETURN 'allowed_named';
END $function$
;

CREATE OR REPLACE FUNCTION public.biz_ticket_checkout_create_session(p_event_id uuid, p_buyer_user_id uuid, p_buyer_name text, p_buyer_email text, p_buyer_phone_e164 text, p_marketing_opt_in boolean, p_lines jsonb, p_idempotency_key text, p_expires_at timestamp with time zone, p_application_fee_amount_cents integer DEFAULT 0, p_payment_plan_choice text DEFAULT 'auto'::text, p_event_date_ids uuid[] DEFAULT NULL::uuid[], p_booked_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_booked_end_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_booked_party_size integer DEFAULT NULL::integer, p_discount_code text DEFAULT NULL::text, p_expected_quote_digest text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_event public.events%ROWTYPE;
  v_existing record;
  v_items jsonb := '[]'::jsonb;
  v_result jsonb;
  v_decision text;
  v_replay_decision text;
  v_snapshot jsonb;
  v_mode text;
  v_session_id uuid;
BEGIN
  SELECT * INTO v_event FROM public.events WHERE id=p_event_id FOR NO KEY UPDATE;
  IF NOT FOUND OR v_event.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;
  -- #2101 A3.1 — brand lock immediately after the event lock.
  PERFORM 1 FROM public.brands
    WHERE id=v_event.brand_id AND deleted_at IS NULL FOR SHARE;
  IF public.issue_1930_event_sale_reason(v_event)<>'sellable' THEN
    RAISE EXCEPTION 'event_not_selling';
  END IF;

  -- #2101 — fresh decision BEFORE the idempotency replay owner.
  v_decision := public.issue_2101_ticket_checkout_access_decision(
    p_event_id, p_buyer_user_id);
  IF v_decision='sign_in_required' THEN
    RAISE EXCEPTION 'checkout_sign_in_required';
  END IF;
  IF v_decision NOT IN ('allowed_unrestricted','allowed_named') THEN
    RAISE EXCEPTION 'checkout_restricted';
  END IF;
  v_snapshot := public.issue_2101_current_access_snapshot(p_event_id,p_buyer_user_id);
  v_mode := v_snapshot->>'mode';

  -- issue #2696 — SCOPED TO THE EVENT BEING BOUGHT.
  --
  -- This lookup resolved a session by idempotency key ALONE. The key is globally
  -- UNIQUE with no event or brand column, and its event-scoping was only ever an
  -- implicit property of how the edge composed it. That made it defeatable the
  -- moment a caller could supply their own key, which the edge accepted verbatim
  -- until #2696 removed it.
  --
  -- The conjunct here is the durable half of that fix: even a caller-supplied or
  -- colliding key can no longer return a session belonging to a different event.
  -- Without it, a request naming event B could be answered with event A's
  -- session, and every decision after this point — the #2101 access mode, the
  -- named-buyer cross-check, the status-token write — was then made against B's
  -- rules on A's row.
  --
  -- NOT A BEHAVIOUR CHANGE: all 179 live sessions already satisfy
  -- `idempotency_key LIKE 'ticket_checkout:' || event_id || ':%'`, and 0 do not.
  -- A legitimate resubmit derives the same key for the same event and still
  -- finds its row.
  SELECT *
    INTO v_existing
    FROM public.ticket_checkout_sessions
   WHERE idempotency_key=p_idempotency_key
     AND event_id=p_event_id;

  IF FOUND THEN
    -- ═══════════════════════════════════════════════════════════════════════
    -- issue #2150 — A COMPLETED **FREE** RESERVATION IS RETURNED, NOT REMINTED.
    --
    -- This block is evaluated BEFORE the ORCH-0791 terminal tombstone and
    -- before the ORCH-0829-B D-1 expiry tombstone, and it is the ONLY thing
    -- that changed in this function. Every conjunct is load-bearing:
    --
    --   status='free_completed'  the only status `biz_ticket_checkout_finalize`
    --                            assigns when `total_cents = 0`.
    --   total_cents = 0          independent proof this carried NO money, so
    --                            the paid arm cannot enter here even if a
    --                            status were corrupted. THIS is the conjunct
    --                            that scopes the change to the zero-total case.
    --   order_id IS NOT NULL     there is something to hand back.
    --   revoked_at IS NULL       the sale was not revoked (#2079 / #1930).
    --   buyer identity matches   an anonymous guest is (NULL,NULL) and matches
    --                            itself; a DIFFERENT signed-in user presenting
    --                            the same derived key falls through to today's
    --                            behaviour rather than being handed someone
    --                            else's passes.
    --   a live ticket exists     a cancelled / refunded / voided reservation is
    --                            NOT a reservation the guest still holds, so it
    --                            falls through and they can re-reserve.
    --
    -- On a match the guest's ORIGINAL session is returned untouched: the key is
    -- NOT renamed, no row is inserted, and `ticket-checkout-create` answers
    -- with that same order's already-issued tickets — one order, one ticket,
    -- one confirmation email and one SMS, however many times they submit.
    -- ═══════════════════════════════════════════════════════════════════════
    IF v_existing.status='free_completed'
       AND COALESCE(v_existing.total_cents,0)=0
       AND v_existing.order_id IS NOT NULL
       AND v_existing.revoked_at IS NULL
       AND v_existing.buyer_user_id IS NOT DISTINCT FROM p_buyer_user_id
       AND EXISTS(SELECT 1 FROM public.tickets t
                   WHERE t.order_id=v_existing.order_id
                     AND t.status IN ('valid','used','transferred')) THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'ticketTypeId',i.ticket_type_id,
        'ticketName',i.ticket_name_at_purchase,
        'quantity',i.quantity,
        'unitPriceCents',i.unit_price_cents,
        'listUnitPriceCents',COALESCE(i.list_unit_price_cents,i.unit_price_cents),
        'discountCents',i.discount_cents,
        'totalCents',i.total_cents,
        'applied',i.applied_discounts
      ) ORDER BY i.created_at),'[]'::jsonb)
        INTO v_items
        FROM public.ticket_checkout_session_items i
       WHERE i.checkout_session_id=v_existing.id;

      RETURN jsonb_build_object(
        'checkoutSessionId',v_existing.id,
        'eventId',v_existing.event_id,
        'brandId',v_existing.brand_id,
        'status',v_existing.status,
        'totalCents',v_existing.total_cents,
        'subtotalCents',v_existing.total_cents,
        'listSubtotalCents',COALESCE(v_existing.list_subtotal_cents,v_existing.total_cents),
        'discountCents',v_existing.discount_cents,
        'currency',trim(v_existing.currency),
        'stripeAccountId',v_existing.stripe_account_id,
        'orderId',v_existing.order_id,
        'items',v_items,
        'lineItems',v_items,
        'installmentSchedule',v_existing.installment_schedule,
        'extras',public.issue_3281_session_extras(v_existing.id)->'items',
        'extrasTotalCents',(public.issue_3281_session_extras(v_existing.id)->>'totalCents')::integer
      );
    END IF;

    IF v_existing.status IN ('paid_completed','free_completed','failed','expired')
       OR v_existing.expires_at < now() THEN
      UPDATE public.ticket_checkout_sessions
         SET idempotency_key=idempotency_key || ':tombstone:' || id::text,
             status=CASE
               WHEN status IN ('paid_completed','free_completed','failed','expired') THEN status
               ELSE 'expired'
             END,
             failed_at=CASE
               WHEN status IN ('paid_completed','free_completed','failed','expired') THEN failed_at
               WHEN status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect')
                 AND expires_at < now() THEN now()
               ELSE failed_at
             END,
             updated_at=now()
       WHERE id=v_existing.id;
    ELSE
      v_replay_decision := public.issue_2101_ticket_checkout_access_decision(
        p_event_id, v_existing.buyer_user_id,
        v_existing.checkout_access_mode_snapshot,
        v_existing.checkout_access_restrictive_epoch_snapshot,
        v_existing.checkout_access_membership_id_snapshot,
        v_existing.checkout_access_membership_epoch_snapshot);
      IF v_replay_decision NOT IN ('allowed_unrestricted','allowed_named')
         OR (v_mode='named_buyers'
             AND v_existing.buyer_user_id IS DISTINCT FROM p_buyer_user_id) THEN
        RAISE EXCEPTION 'checkout_restricted';
      END IF;

      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'ticketTypeId',i.ticket_type_id,
        'ticketName',i.ticket_name_at_purchase,
        'quantity',i.quantity,
        'unitPriceCents',i.unit_price_cents,
        'listUnitPriceCents',COALESCE(i.list_unit_price_cents,i.unit_price_cents),
        'discountCents',i.discount_cents,
        'totalCents',i.total_cents,
        'applied',i.applied_discounts
      ) ORDER BY i.created_at),'[]'::jsonb)
        INTO v_items
        FROM public.ticket_checkout_session_items i
       WHERE i.checkout_session_id=v_existing.id;

      RETURN jsonb_build_object(
        'checkoutSessionId',v_existing.id,
        'eventId',v_existing.event_id,
        'brandId',v_existing.brand_id,
        'status',v_existing.status,
        'totalCents',v_existing.total_cents,
        'subtotalCents',v_existing.total_cents,
        'listSubtotalCents',COALESCE(v_existing.list_subtotal_cents,v_existing.total_cents),
        'discountCents',v_existing.discount_cents,
        'currency',trim(v_existing.currency),
        'stripeAccountId',v_existing.stripe_account_id,
        'orderId',v_existing.order_id,
        'items',v_items,
        'lineItems',v_items,
        'installmentSchedule',v_existing.installment_schedule,
        'extras',public.issue_3281_session_extras(v_existing.id)->'items',
        'extrasTotalCents',(public.issue_3281_session_extras(v_existing.id)->>'totalCents')::integer
      );
    END IF;
  END IF;

  -- issue #2160 DELTA 2 of 2 — forward the day set. NOTHING ELSE IN THIS
  -- FUNCTION CHANGED: the #2150 free-completed exemption above, the ORCH-0791
  -- terminal tombstone, the ORCH-0829-B expiry tombstone, the #2101 fresh
  -- decision, the event -> brand lock order and the access snapshot write-back
  -- are byte-preserved from 20270419002150:158-358.
  -- issue #3281 / R2 — forward optional start, end, and party size.
  v_result:=public.issue_1930_ticket_checkout_create_session_base(
    p_event_id,p_buyer_user_id,p_buyer_name,p_buyer_email,p_buyer_phone_e164,
    p_marketing_opt_in,p_lines,p_idempotency_key,p_expires_at,
    p_application_fee_amount_cents,p_payment_plan_choice,p_event_date_ids,
    p_booked_start_at,p_booked_end_at,p_booked_party_size,
    p_discount_code,p_expected_quote_digest);

  v_session_id := (v_result->>'checkoutSessionId')::uuid;
  IF v_session_id IS NOT NULL THEN
    UPDATE public.ticket_checkout_sessions SET
      checkout_access_mode_snapshot=v_mode,
      checkout_access_restrictive_epoch_snapshot=
        COALESCE((v_snapshot->>'restrictiveEpoch')::bigint,0),
      checkout_access_membership_id_snapshot=
        NULLIF(v_snapshot->>'membershipId','')::uuid,
      checkout_access_membership_epoch_snapshot=
        NULLIF(v_snapshot->>'membershipEpoch','')::bigint
    WHERE id=v_session_id;
  END IF;

  RETURN jsonb_build_object(
    'checkoutSessionId',v_result->'checkoutSessionId',
    'eventId',v_result->'eventId',
    'brandId',v_result->'brandId',
    'status',v_result->'status',
    'totalCents',v_result->'totalCents',
    'subtotalCents',v_result->'subtotalCents',
    'listSubtotalCents',v_result->'listSubtotalCents',
    'discountCents',v_result->'discountCents',
    'fullListCents',v_result->'fullListCents',
    'fullNetCents',v_result->'fullNetCents',
    'quoteDigest',v_result->'quoteDigest',
    'quoteListDigest',v_result->'quoteListDigest',
    'discounts',v_result->'discounts',
    'codeOutcome',v_result->'codeOutcome',
    'notices',v_result->'notices',
    'currency',v_result->'currency',
    'stripeAccountId',v_result->'stripeAccountId',
    'orderId',v_result->'orderId',
    'items',v_result->'items',
    'lineItems',v_result->'lineItems',
    'installmentSchedule',v_result->'installmentSchedule',
    -- issue #3281 — extras pass through to the edge function.
    'extras',v_result->'extras',
    'extrasTotalCents',v_result->'extrasTotalCents'
  );
END $function$
;

CREATE OR REPLACE FUNCTION public.biz_ticket_checkout_finalize(p_checkout_session_id uuid, p_stripe_payment_intent_id text, p_stripe_charge_id text, p_stripe_payment_method_type text, p_qr_token_pepper text, p_stripe_customer_id_on_connected_account text DEFAULT NULL::text, p_saved_payment_method_id text DEFAULT NULL::text, p_installment_plan_root boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_session public.ticket_checkout_sessions%ROWTYPE; v_event public.events%ROWTYPE;
  v_admission public.event_checkout_admission_state%ROWTYPE;
  v_attempt public.ticket_checkout_provider_attempts%ROWTYPE; v_result jsonb; v_reversal jsonb;
  v_observed_provider text;
BEGIN
  SELECT e.* INTO v_event FROM public.ticket_checkout_sessions s
    JOIN public.events e ON e.id=s.event_id WHERE s.id=p_checkout_session_id FOR NO KEY UPDATE OF e;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','unavailable'); END IF;
  PERFORM 1 FROM public.brands
    WHERE id=v_event.brand_id AND deleted_at IS NULL FOR SHARE;
  SELECT * INTO v_session FROM public.ticket_checkout_sessions WHERE id=p_checkout_session_id FOR UPDATE;
  IF v_session.order_id IS NOT NULL THEN RETURN jsonb_build_object('outcome','finalized','replayed',true,'orderId',v_session.order_id); END IF;
  SELECT * INTO v_attempt FROM public.ticket_checkout_provider_attempts
    WHERE id=v_session.provider_attempt_id FOR UPDATE;
  SELECT * INTO v_admission FROM public.event_checkout_admission_state WHERE event_id=v_event.id FOR UPDATE;
  -- #2136 — the NO-VALUE arm. Zero total AND no provider reference of any kind.
  -- Structurally disjoint from every paid caller (all four supply a reference).
  IF COALESCE(v_session.total_cents,0)=0
     AND COALESCE(p_stripe_payment_intent_id,'')=''
     AND COALESCE(p_stripe_charge_id,'')='' THEN
    -- Live current truth under the locks already held. No epoch CAS: a free
    -- reservation has no provider window for an epoch to protect, and
    -- admission_epoch is never stamped on a session that never claimed an
    -- attempt. Failure here is 'unavailable' — there is no payment to reverse.
    IF public.issue_1930_event_sale_reason(v_event)<>'sellable'
       OR v_session.revoked_at IS NOT NULL
       OR NOT public.issue_1930_ticket_session_authorized(v_session.id,v_event.id) THEN
      RETURN jsonb_build_object('outcome','unavailable');
    END IF;
    v_result:=public.issue_1930_ticket_checkout_finalize_base(p_checkout_session_id,
      p_stripe_payment_intent_id,p_stripe_charge_id,p_stripe_payment_method_type,
      p_qr_token_pepper,p_stripe_customer_id_on_connected_account,
      p_saved_payment_method_id,p_installment_plan_root);
    PERFORM public.issue_3872_copy_session_totals_to_order(p_checkout_session_id);
    RETURN jsonb_build_object('outcome','finalized','replayed',false)||COALESCE(v_result,'{}'::jsonb);
  END IF;
  IF public.issue_1930_event_sale_reason(v_event)<>'sellable' OR v_session.revoked_at IS NOT NULL
     OR v_session.admission_epoch IS NULL OR v_admission.epoch<>v_session.admission_epoch
     OR NOT public.issue_1930_ticket_session_authorized(v_session.id,v_event.id) THEN
    v_observed_provider:=CASE
      WHEN v_attempt.id IS NOT NULL THEN v_attempt.provider
      WHEN COALESCE(p_stripe_payment_intent_id,'') ~ '^pi_[A-Za-z0-9]+$'
        AND COALESCE(p_stripe_charge_id,'') ~ '^ch_[A-Za-z0-9]+$' THEN 'stripe'
      WHEN COALESCE(p_stripe_payment_intent_id,'') !~ '^pi_[A-Za-z0-9]+$'
        AND COALESCE(p_stripe_payment_intent_id,'')<>''
        AND COALESCE(p_stripe_charge_id,'') ~ '^[0-9]+$' THEN 'paystack'
      ELSE NULL END;
    IF v_observed_provider IS NULL THEN
      UPDATE public.ticket_checkout_sessions SET reversal_state='paid_reversal_pending',status='failed',
        failed_at=COALESCE(failed_at,now()),updated_at=now() WHERE id=v_session.id;
      INSERT INTO public.checkout_sale_revocation_outbox(subject_type,subject_id,event_id,
        provider_attempt_id,target_epoch,reason,state,last_error_code)
      VALUES('ticket_checkout_session',v_session.id,v_session.event_id,v_attempt.id,
        COALESCE(v_attempt.claimed_epoch,v_session.admission_epoch,1),
        'paid_provider_reference_missing','provider_unknown','paid_provider_reference_missing')
      ON CONFLICT(subject_type,subject_id,target_epoch) DO UPDATE SET state='provider_unknown',
        last_error_code=EXCLUDED.last_error_code,updated_at=now();
      RETURN jsonb_build_object('outcome','paid_reversal_pending',
        'reversalReason','paid_provider_reference_missing');
    END IF;
    v_reversal:=public.issue_1930_mint_ticket_late_reversal(v_session.id,
      v_observed_provider,p_stripe_payment_intent_id,
      CASE WHEN v_observed_provider='paystack' THEN p_stripe_charge_id ELSE NULL END,
      CASE WHEN v_observed_provider='stripe' THEN p_stripe_charge_id ELSE NULL END);
    RETURN jsonb_build_object('outcome','paid_reversal_pending',
      'reversalReason',COALESCE(v_reversal->>'reason',v_reversal->>'outcome'));
  END IF;
  v_result:=public.issue_1930_ticket_checkout_finalize_base(p_checkout_session_id,
    p_stripe_payment_intent_id,p_stripe_charge_id,p_stripe_payment_method_type,
    p_qr_token_pepper,p_stripe_customer_id_on_connected_account,
    p_saved_payment_method_id,p_installment_plan_root);
  -- Issue #3872 (F2/F3): the order carries the session's explicit totals and
  -- breakdown, written at create from the variable sent to the provider.
  PERFORM public.issue_3872_copy_session_totals_to_order(p_checkout_session_id);
  RETURN jsonb_build_object('outcome','finalized','replayed',false)||COALESCE(v_result,'{}'::jsonb);
END $function$
;

CREATE OR REPLACE FUNCTION public.issue_1930_claim_ticket_provider_attempt(p_checkout_session_id uuid, p_event_id uuid, p_provider text, p_flow text, p_request_fingerprint text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_event public.events%ROWTYPE; v_session public.ticket_checkout_sessions%ROWTYPE;
  v_admission public.event_checkout_admission_state%ROWTYPE;
  v_attempt public.ticket_checkout_provider_attempts%ROWTYPE; v_reason text;
BEGIN
  SELECT * INTO v_event FROM public.events WHERE id=p_event_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','revoked'); END IF;
  -- #2101 A3.1 — brand lock immediately after the event lock, before any
  -- admission-state, session, attempt or outbox row lock.
  PERFORM 1 FROM public.brands
    WHERE id=v_event.brand_id AND deleted_at IS NULL FOR SHARE;
  v_reason:=public.issue_1930_event_sale_reason(v_event);
  INSERT INTO public.event_checkout_admission_state(event_id,epoch,sellable,reason)
  VALUES(p_event_id,1,v_reason='sellable',v_reason)
  ON CONFLICT(event_id) DO UPDATE SET sellable=EXCLUDED.sellable,reason=EXCLUDED.reason
  RETURNING * INTO v_admission;
  SELECT * INTO v_session FROM public.ticket_checkout_sessions
    WHERE id=p_checkout_session_id FOR UPDATE;
  IF NOT FOUND OR v_session.event_id<>p_event_id
     OR NOT public.issue_1930_ticket_session_authorized(p_checkout_session_id,p_event_id) THEN
    IF FOUND AND v_session.revoked_at IS NULL THEN
      UPDATE public.ticket_checkout_sessions SET revoked_at=now(),revoked_reason=v_reason,
        reversal_state='neutralization_pending',status='failed',failed_at=now(),updated_at=now(),
        idempotency_key=idempotency_key||':revoked:'||id::text
      WHERE id=p_checkout_session_id;
    END IF;
    RETURN jsonb_build_object('outcome','revoked');
  END IF;
  SELECT * INTO v_attempt FROM public.ticket_checkout_provider_attempts
    WHERE checkout_session_id=p_checkout_session_id FOR UPDATE;
  IF FOUND THEN
    IF v_attempt.provider<>p_provider OR v_attempt.flow<>p_flow
       OR v_attempt.request_fingerprint<>p_request_fingerprint THEN
      RETURN jsonb_build_object('outcome','flow_conflict');
    END IF;
    RETURN jsonb_build_object('outcome',CASE WHEN v_attempt.state='ready' THEN 'existing_ready'
      WHEN v_attempt.state='provider_unknown' THEN 'provider_unknown' ELSE 'in_progress' END,
      'attemptId',v_attempt.id,'epoch',v_attempt.claimed_epoch,
      'providerObjectId',v_attempt.provider_object_id,
      'providerCheckoutId',v_attempt.provider_checkout_id,
      'providerReference',v_attempt.provider_reference);
  END IF;
  INSERT INTO public.ticket_checkout_provider_attempts(
    checkout_session_id,event_id,brand_id,provider,flow,claimed_epoch,
    provider_idempotency_key,request_fingerprint,
    checkout_access_mode_snapshot,checkout_access_restrictive_epoch_snapshot,
    checkout_access_membership_id_snapshot,checkout_access_membership_epoch_snapshot)
  VALUES(p_checkout_session_id,p_event_id,v_session.brand_id,p_provider,p_flow,v_admission.epoch,
    'ticket_checkout:'||p_checkout_session_id::text||':'||p_flow,p_request_fingerprint,
    v_session.checkout_access_mode_snapshot,
    v_session.checkout_access_restrictive_epoch_snapshot,
    v_session.checkout_access_membership_id_snapshot,
    v_session.checkout_access_membership_epoch_snapshot)
  RETURNING * INTO v_attempt;
  UPDATE public.ticket_checkout_sessions SET admission_epoch=v_admission.epoch,
    provider_attempt_id=v_attempt.id,provider_flow=p_flow,updated_at=now()
  WHERE id=p_checkout_session_id;
  RETURN jsonb_build_object('outcome','fresh_claim','attemptId',v_attempt.id,
    'epoch',v_attempt.claimed_epoch,'idempotencyKey',v_attempt.provider_idempotency_key);
END $function$
;

CREATE OR REPLACE FUNCTION public.issue_1930_commit_ticket_provider_attempt(p_attempt_id uuid, p_claimed_epoch bigint, p_provider_object_id text, p_provider_checkout_id text, p_provider_reference text, p_continuation_fingerprint text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_attempt public.ticket_checkout_provider_attempts%ROWTYPE; v_event public.events%ROWTYPE;
  v_admission public.event_checkout_admission_state%ROWTYPE;
  v_session public.ticket_checkout_sessions%ROWTYPE; v_snapshot_lost boolean;
BEGIN
  SELECT e.* INTO v_event FROM public.ticket_checkout_provider_attempts a
    JOIN public.events e ON e.id=a.event_id WHERE a.id=p_attempt_id FOR NO KEY UPDATE OF e;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','missing'); END IF;
  PERFORM 1 FROM public.brands
    WHERE id=v_event.brand_id AND deleted_at IS NULL FOR SHARE;
  SELECT * INTO v_admission FROM public.event_checkout_admission_state
    WHERE event_id=v_event.id FOR UPDATE;
  SELECT * INTO v_attempt FROM public.ticket_checkout_provider_attempts
    WHERE id=p_attempt_id FOR UPDATE;
  -- #2101 — the attempt's frozen snapshots must still equal the session's.
  SELECT * INTO v_session FROM public.ticket_checkout_sessions
    WHERE id=v_attempt.checkout_session_id FOR UPDATE;
  v_snapshot_lost :=
    v_session.id IS NULL
    OR v_attempt.checkout_access_mode_snapshot
       IS DISTINCT FROM v_session.checkout_access_mode_snapshot
    OR v_attempt.checkout_access_restrictive_epoch_snapshot
       IS DISTINCT FROM v_session.checkout_access_restrictive_epoch_snapshot
    OR v_attempt.checkout_access_membership_id_snapshot
       IS DISTINCT FROM v_session.checkout_access_membership_id_snapshot
    OR v_attempt.checkout_access_membership_epoch_snapshot
       IS DISTINCT FROM v_session.checkout_access_membership_epoch_snapshot;
  IF v_attempt.claimed_epoch<>p_claimed_epoch OR v_admission.epoch<>p_claimed_epoch
     OR v_snapshot_lost
     OR public.issue_1930_event_sale_reason(v_event)<>'sellable'
     OR NOT public.issue_1930_ticket_session_authorized(v_attempt.checkout_session_id,v_event.id) THEN
    UPDATE public.ticket_checkout_provider_attempts SET state='neutralization_pending',
      provider_object_id=COALESCE(provider_object_id,p_provider_object_id),
      provider_checkout_id=COALESCE(provider_checkout_id,p_provider_checkout_id),
      provider_reference=COALESCE(provider_reference,p_provider_reference),
      continuation_fingerprint=COALESCE(continuation_fingerprint,p_continuation_fingerprint),
      updated_at=now()
      WHERE id=p_attempt_id AND state NOT IN ('neutralized','paid_reversed');
    INSERT INTO public.checkout_sale_revocation_outbox(
      subject_type,subject_id,event_id,provider_attempt_id,target_epoch,reason)
    VALUES('ticket_checkout_session',v_attempt.checkout_session_id,v_event.id,v_attempt.id,
      GREATEST(v_admission.epoch,p_claimed_epoch),'commit_epoch_lost') ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('outcome','revoked');
  END IF;
  UPDATE public.ticket_checkout_provider_attempts SET state='ready',
    provider_object_id=COALESCE(provider_object_id,p_provider_object_id),
    provider_checkout_id=COALESCE(provider_checkout_id,p_provider_checkout_id),
    provider_reference=COALESCE(provider_reference,p_provider_reference),
    continuation_fingerprint=p_continuation_fingerprint,ready_at=COALESCE(ready_at,now()),updated_at=now()
  WHERE id=p_attempt_id AND state IN ('claimed','provider_unknown','ready');
  RETURN jsonb_build_object('outcome','ready');
END $function$
;

CREATE OR REPLACE FUNCTION public.issue_1930_ticket_checkout_preflight(p_checkout_session_id uuid, p_buyer_status_token_hash text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_session public.ticket_checkout_sessions%ROWTYPE; v_event public.events%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.ticket_checkout_sessions
    WHERE id=p_checkout_session_id;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  SELECT * INTO v_event FROM public.events WHERE id=v_session.event_id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.brands
    WHERE id=v_event.brand_id AND deleted_at IS NULL FOR SHARE;
  SELECT * INTO v_session FROM public.ticket_checkout_sessions
    WHERE id=p_checkout_session_id FOR UPDATE;
  -- The possession token remains required and is checked first; access loss
  -- returns the existing bounded 'unavailable' without revealing why.
  IF v_session.buyer_status_token_hash IS DISTINCT FROM p_buyer_status_token_hash THEN
    RETURN 'forbidden';
  END IF;
  IF NOT public.issue_1930_ticket_session_authorized(v_session.id,v_session.event_id) THEN
    RETURN 'unavailable';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.ticket_checkout_provider_attempts a
    WHERE a.id=v_session.provider_attempt_id AND a.state='ready'
      AND a.claimed_epoch=v_session.admission_epoch) THEN RETURN 'in_progress'; END IF;
  RETURN 'present_allowed';
END $function$
;

