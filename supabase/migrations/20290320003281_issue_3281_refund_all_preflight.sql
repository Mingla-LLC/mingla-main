-- issue #3281 bundle 7c: "Refund all & change" asks first whether the change
-- can be saved, before any buyer is refunded.
--
-- The gap. Host refunds every buyer and only then calls
-- business_update_live_event_atomic. That save still refuses a removed date
-- something holds (issue_3285_event_date_hold_reason: a scanned or
-- transferred pass, a door scan, a payout release, an order being paid for)
-- and any other rule of the save. The host was told "Refunds went through,
-- but the schedule change didn't save".
--
-- The answer. business_preflight_refund_all_save runs the same work and undoes
-- it: the real biz_refund_order for each order with the lines Host will send,
-- each refund settled by the functions its provider settles through, then the
-- real save with the acknowledgement. The work sits in one plpgsql block that
-- always ends in an exception, so nothing it wrote is kept: no refund, ticket,
-- order, date, notice or queued message. No provider is called.
--
--   {"ok": true}
--   {"ok": false, "stage": "refund", "code": ..., "order_id": ...}
--   {"ok": false, "stage": "save", "code": ..., "hold": ...,
--    "held_start_at": ..., "held_timezone": ...}
--
-- Only a refusal in the shape these functions use (a snake_case code, with
-- optional details after a colon) becomes an answer, and only its code is
-- returned. Any other error is raised as it is: the caller must treat it, and
-- any answer that is not {"ok": true}, as "do not refund".
--
-- What it can't see: a refusal by the provider or by refund-order itself
-- (Stripe's fee evidence, Paystack's smallest refund), and anything that
-- happens between the check and the save.
--
-- Who may ask: a member who may both refund (biz_can_manage_payments_for_brand)
-- and edit (event_manager and up). A missing event and someone else's event get
-- one answer. Orders of another event are refused before they are read.
--
-- A new function; no existing body changes. Host calls it from the next web
-- release, so this must be applied before that release.
--
-- Rollback: DROP FUNCTION public.business_preflight_refund_all_save(uuid, jsonb, text, integer, jsonb);
-- after rolling Host back.

BEGIN;

CREATE FUNCTION public.business_preflight_refund_all_save(
  p_event_id uuid,
  p_patch jsonb,
  p_reason text,
  p_client_revision integer,
  p_orders jsonb   -- [{"order_id": uuid, "lines": [biz_refund_order lines]}]
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 -- The check does every refund in one call: about 3 s for 100 orders on a
 -- laptop-sized Postgres, where one refund's own call takes milliseconds. The
 -- API applies a function's own statement_timeout to the request (as
 -- 20280504004276 relies on); SET alone would not stretch a running call.
 -- While it runs, scans of these orders' passes and checkouts on this event
 -- wait for it, so it stops at 30 s, and it gives up after 5 s waiting for
 -- someone else. It holds no lock once it answers.
 SET statement_timeout TO '30s'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_brand_id uuid;
  v_provider text;
  v_connect_id text;
  v_order_ids uuid[];
  v_entry jsonb;
  v_order_id uuid;
  v_refund jsonb;
  v_refund_id uuid;
  v_attempt_id uuid;
  v_lease uuid := gen_random_uuid();
  v_stage text := 'refund';
  v_state text;
  v_message text;
  v_detail text;
  v_code text;
  v_held public.event_dates%ROWTYPE;
  v_answer jsonb;
BEGIN
  SELECT e.brand_id,
         CASE WHEN b.payment_provider = 'paystack' THEN 'paystack' ELSE 'stripe' END,
         NULLIF(b.stripe_connect_id, '')
    INTO v_brand_id, v_provider, v_connect_id
    FROM public.events e
    JOIN public.brands b ON b.id = e.brand_id
   WHERE e.id = p_event_id;
  IF v_uid IS NULL OR v_brand_id IS NULL
     OR NOT COALESCE(public.biz_can_manage_payments_for_brand(v_brand_id, v_uid), false)
     OR COALESCE(public.biz_brand_effective_rank(v_brand_id, v_uid), 0)
          < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'permission_denied' USING ERRCODE = '42501';
  END IF;

  IF jsonb_typeof(p_patch -> 'when') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'schedule_change_required' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_orders) IS DISTINCT FROM 'array' OR jsonb_array_length(p_orders) = 0 THEN
    RAISE EXCEPTION 'refund_orders_required' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg((x.value ->> 'order_id')::uuid) INTO v_order_ids
    FROM jsonb_array_elements(p_orders) x;
  IF (SELECT count(*) FROM public.orders o
       WHERE o.id = ANY (v_order_ids) AND o.event_id = p_event_id)
     <> jsonb_array_length(p_orders) THEN
    -- Unknown, repeated, or another event's.
    RAISE EXCEPTION 'refund_orders_invalid' USING ERRCODE = '22023';
  END IF;

  BEGIN
    -- Referral shares, orders, passes, then the event, all before a refund
    -- touches a ticket type's counter. A refund the provider reports takes the
    -- share before the order. A door scan holds its pass, then needs the event and the
    -- counter: with the passes first it finishes before this goes on. A tap
    -- sale's new order references the event, then needs the counter: the full
    -- event lock makes it wait at the order, holding nothing this needs.
    PERFORM 1 FROM public.payee_shares
      WHERE order_kind = 'ticket' AND order_id = ANY (v_order_ids) AND payee_kind = 'referral'
      ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.orders WHERE id = ANY (v_order_ids) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.tickets WHERE order_id = ANY (v_order_ids) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.events WHERE id = p_event_id FOR UPDATE;

    FOR v_entry IN SELECT value FROM jsonb_array_elements(p_orders) LOOP
      v_order_id := (v_entry ->> 'order_id')::uuid;
      v_refund := public.biz_refund_order(
        v_order_id, v_entry -> 'lines', p_reason, 'preflight:' || gen_random_uuid()::text);
      v_refund_id := (v_refund ->> 'refund_id')::uuid;

      -- What refund-order refuses before it calls the provider.
      IF NULLIF(v_refund ->> 'stripe_payment_intent_id', '') IS NULL THEN
        RAISE EXCEPTION 'missing_payment_intent';
      END IF;
      IF v_provider = 'paystack' THEN
        PERFORM public.biz_refund_order_commit(
          v_refund_id, 'preflight_' || v_refund_id::text, 0, 'succeeded');
      ELSE
        IF v_connect_id IS NULL THEN
          RAISE EXCEPTION 'missing_connected_account';
        END IF;
        INSERT INTO public.ticket_refund_attempts (
          refund_id, order_id, request_fingerprint, provider, provider_mode, currency,
          connected_account_id, charge_id, payment_intent_id, application_fee_amount_text, baseline_amount_refunded_text,
          requested_refund_amount_text, status, lease_owner, lease_epoch, lease_expires_at,
          provider_call_permitted_at
        ) VALUES (
          v_refund_id, v_order_id, 'preflight', 'stripe', 'live', v_refund ->> 'currency',
          v_connect_id, COALESCE(v_refund ->> 'stripe_charge_id', 'preflight'),
          v_refund ->> 'stripe_payment_intent_id', '0', '0',
          v_refund ->> 'amount_cents', 'awaiting_application_fee', v_lease, 1,
          now() + interval '1 hour', now()
        ) RETURNING id INTO v_attempt_id;
        PERFORM public.issue_2097_record_buyer_refund(
          v_attempt_id, v_lease, 1, 'preflight_' || v_refund_id::text, v_refund ->> 'amount_cents');
        PERFORM public.issue_2097_finalize_refund_attempt(
          v_attempt_id, v_lease, 1, 'not_applicable', NULL, '0', '0');
      END IF;
    END LOOP;

    v_stage := 'save';
    v_order_id := NULL;
    PERFORM public.business_update_live_event_atomic(
      p_event_id,
      jsonb_set(p_patch, '{when,acknowledgeSoldImpact}', 'true'::jsonb),
      p_reason,
      p_client_revision
    );
    -- What the real save would only find out at commit.
    SET CONSTRAINTS ALL IMMEDIATE;

    RAISE EXCEPTION 'refund_all_preflight_ok' USING ERRCODE = 'MG3PF';
  -- biz_refund_order's line_item_not_found is P0004, which OTHERS leaves out.
  EXCEPTION WHEN OTHERS OR assert_failure THEN
    GET STACKED DIAGNOSTICS
      v_state = RETURNED_SQLSTATE,
      v_message = MESSAGE_TEXT,
      v_detail = PG_EXCEPTION_DETAIL;
    IF v_state = 'MG3PF' THEN
      RETURN jsonb_build_object('ok', true);
    END IF;
    v_code := substring(v_message FROM '^([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?::.*)?$');
    IF v_code IS NULL THEN
      RAISE;
    END IF;
  END;

  v_answer := jsonb_build_object('ok', false, 'stage', v_stage, 'code', v_code);
  IF v_stage = 'refund' THEN
    RETURN v_answer || jsonb_build_object('order_id', v_order_id);
  END IF;
  -- business_patch_event_when names the held date and what holds it.
  SELECT d.* INTO v_held
    FROM public.event_dates d
   WHERE d.event_id = p_event_id
     AND d.id::text = substring(v_detail FROM 'occurrence ([0-9a-f-]{36}) is held');
  IF FOUND THEN
    v_answer := v_answer || jsonb_build_object(
      'hold', substring(v_detail FROM 'is held \(([a-z_]+)\)'),
      'held_start_at', v_held.start_at,
      'held_timezone', v_held.timezone);
  END IF;
  RETURN v_answer;
END;
$function$;

COMMENT ON FUNCTION public.business_preflight_refund_all_save(uuid, jsonb, text, integer, jsonb) IS
  'issue #3281: would "Refund all & change" save? Runs the refunds and the live save and undoes them. Anything but {"ok": true} means do not refund.';

REVOKE ALL ON FUNCTION public.business_preflight_refund_all_save(uuid, jsonb, text, integer, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.business_preflight_refund_all_save(uuid, jsonb, text, integer, jsonb) TO authenticated;

COMMIT;
