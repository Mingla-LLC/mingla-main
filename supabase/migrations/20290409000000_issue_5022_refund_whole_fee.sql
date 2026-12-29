-- Issue #5022: what a venue order refund does to Mingla's fee.
--
-- A venue order's card charge carries two parts of Mingla's fee: the fee on the
-- order (mingla_fee_cents) and the fee on the service charge
-- (platform_service_fee_cents). The provider sees one fee, their sum. The three
-- makers of a venue order refund now write down that whole fee and give back
-- this refund's share of it.
--    * issue_5022_order_refund_fee works out the share for all three. Several
--      part refunds together give back exactly the whole fee when the whole
--      charge has gone back, and never more than was charged.
--    * A Till card refund on Stripe now names the payment the way the other two
--      makers do (the payment intent first), which is what Stripe reports back.
-- source_refunds.settled_elsewhere_at is the mark for a refund that the venue
-- gave back another way; nothing sets it yet (see 20290409001000).
--
-- Production has no refund of these kinds. One made earlier with the smaller
-- fee keeps its numbers: the fee check stops it where the venue and Mingla see
-- it, and the venue can still give the money back another way.
-- Functions are re-created from their latest definitions; signatures and grants
-- are unchanged. No data is changed.

ALTER TABLE public.source_refunds ADD COLUMN settled_elsewhere_at timestamptz;
COMMENT ON COLUMN public.source_refunds.settled_elsewhere_at IS
  '#5022: when the venue gave this money back another way. The card refund is over for good.';

-- I-5022-REFUND-WHOLE-FEE (#5022): a refund's share of the whole fee on the charge. The refund that empties the charge gives back whatever is left of the fee.
-- The card refund of a Till payment, or the n-th: what was still owed of the
-- one before it (issue_5022_till_refund_rest).
CREATE FUNCTION public.issue_5022_is_till_refund_kind(p_kind text) RETURNS boolean
 LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $function$
  SELECT COALESCE(p_kind = 'venue_till_refund' OR p_kind ~ '^venue_till_refund_[1-9][0-9]{0,3}$', false)
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_is_till_refund_kind(text) FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.source_refunds DROP CONSTRAINT source_refunds_refund_kind_check;
ALTER TABLE public.source_refunds ADD CONSTRAINT source_refunds_refund_kind_check CHECK (refund_kind = ANY (ARRAY[
  'venue_eligible_cancel'::text, 'rsvp_discretionary'::text, 'event_cancel'::text, 'stay_cancellation'::text,
  'venue_order_guest_cancel'::text, 'venue_order_venue_approved'::text, 'late_payment_no_value'::text,
  'checkout_provider_reference_unresolved'::text, 'venue_staff_cancel'::text, 'venue_till_refund'::text,
  'venue_deposit_excess'::text, 'venue_order_line_refund'::text])
  OR refund_kind ~ '^venue_order_line_refund_[1-9][0-9]{0,3}$' OR refund_kind ~ '^venue_till_refund_[1-9][0-9]{0,3}$');

-- How much of Mingla's fee is with the venue already for refunds that arrived,
-- came back and will not be sent again. 20290409006000 has the rule; until
-- then none is known. p_covers: how much of what failed before the new refund
-- takes the place of (I-5022-FEE-GOES-BACK-ONCE).
CREATE FUNCTION public.issue_5022_order_fee_spare(p_order_id uuid, p_covers bigint) RETURNS bigint
 LANGUAGE plpgsql STABLE SET search_path TO '' AS $function$
BEGIN
  RETURN 0;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_order_fee_spare(uuid, bigint) FROM PUBLIC, anon, authenticated, service_role;

-- share: what this refund gives back. already: the part of its share that the
-- venue has from a refund that came back (application_fee_already_reversed_cents).
CREATE FUNCTION public.issue_5022_order_refund_fee(p_order_id uuid, p_amount bigint, p_covers bigint DEFAULT 0)
 RETURNS TABLE(charged bigint, share bigint, already bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT f.fee, GREATEST(0, LEAST(w.whole - w.has, f.fee - r.back_fee)), w.has
  FROM public.venue_orders o
  CROSS JOIN LATERAL (
    SELECT COALESCE(o.mingla_fee_cents, 0)::bigint + COALESCE(o.platform_service_fee_cents, 0) AS fee
  ) f
  CROSS JOIN LATERAL (
    -- A stopped refund moved no money, but it may be tried again with the
    -- share it was given, so the next share is counted on from there.
    SELECT COALESCE(sum(x.amount) FILTER (WHERE x.live), 0)::bigint AS live_amount,
           COALESCE(sum(x.fee) FILTER (WHERE x.live), 0)::bigint AS live_fee,
           COALESCE(sum(x.amount), 0)::bigint AS asked_amount,
           COALESCE(sum(x.fee), 0)::bigint AS asked_fee,
           COALESCE(sum(x.back), 0)::bigint AS back_fee
    FROM (
      SELECT sr.buyer_refund_requested_cents AS amount, sr.fee_reversal_required_cents + sr.application_fee_already_reversed_cents AS fee,
             CASE WHEN sr.buyer_state <> 'failed_terminal' OR sr.fee_state = 'processed' THEN sr.fee_reversal_required_cents END AS back,
             sr.buyer_state <> 'failed_terminal' AS live
      FROM public.source_refunds sr
      WHERE sr.source_type = 'venue_menu_order' AND sr.source_id = o.id
        AND (sr.buyer_state <> 'cancelled_no_refund_due' OR sr.settled_elsewhere_at IS NOT NULL)
    ) x
  ) r
  CROSS JOIN LATERAL (
    SELECT x.whole, LEAST(x.whole, public.issue_5022_order_fee_spare(o.id, p_covers)) AS has
    FROM (SELECT GREATEST(0, LEAST(p_amount, f.fee - r.live_fee,
      CASE WHEN r.live_amount + p_amount >= o.total_cents THEN f.fee - r.live_fee
           ELSE floor(f.fee::numeric * (r.asked_amount + p_amount) / o.total_cents + 0.5)::bigint - r.asked_fee END)) AS whole) x
  ) w
  WHERE o.id = p_order_id
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_order_refund_fee(uuid, bigint, bigint) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.issue_4490_till_mint_carrier_refund(p_payment_id uuid, p_amount_minor bigint, p_tip_minor bigint, p_actor uuid, p_device_user uuid, p_reason text, p_client_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_payment public.venue_till_payments%ROWTYPE;
  v_sale public.venue_till_sales%ROWTYPE;
  v_carrier public.venue_orders%ROWTYPE;
  v_existing public.venue_till_refunds%ROWTYPE;
  v_refund public.source_refunds%ROWTYPE;
  v_amount bigint := COALESCE(p_amount_minor, 0);
  v_tip bigint := COALESCE(p_tip_minor, 0);
  v_total bigint;
  v_fee bigint;
  v_has bigint;
  v_charged_fee bigint;
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_done_amount bigint;
  v_done_tip bigint;
  v_till_refund_id uuid;
  v_all_refunded boolean;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_client_request_id IS NULL OR v_amount < 0 OR v_tip < 0 OR v_amount + v_tip = 0
     OR char_length(v_reason) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'till_invalid_payload' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_payment FROM public.venue_till_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'till_payment_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_sale FROM public.venue_till_sales WHERE id = v_payment.sale_id FOR UPDATE;
  IF NOT public.issue_4490_till_enabled(v_sale.venue_id) THEN
    RAISE EXCEPTION 'till_not_enabled' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.issue_4490_can_manage_money(v_sale.venue_id, p_actor) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  -- #4490 08-O3 fix 5: a request id is one refund on this check (as the cash
  -- refund): same payment, amount and tip -> the original answer; else refused.
  SELECT r.* INTO v_existing FROM public.venue_till_refunds r
  JOIN public.venue_till_payments p ON p.id = r.payment_id
  WHERE p.sale_id = v_sale.id AND r.client_request_id = p_client_request_id
  ORDER BY r.created_at, r.id
  LIMIT 1;
  IF FOUND THEN
    IF v_existing.payment_id <> v_payment.id OR v_existing.line_id IS NOT NULL
       OR v_existing.amount_minor <> v_amount OR v_existing.tip_minor <> v_tip
       OR (SELECT count(*) FROM public.venue_till_refunds r
           JOIN public.venue_till_payments p ON p.id = r.payment_id
           WHERE p.sale_id = v_sale.id AND r.client_request_id = p_client_request_id) <> 1 THEN
      RAISE EXCEPTION 'till_request_reused' USING ERRCODE = 'PT409';
    END IF;
    RETURN jsonb_build_object('refundId', v_existing.id, 'sourceRefundId', v_existing.source_refund_id,
      'amountMinor', v_existing.amount_minor + v_existing.tip_minor, 'tipMinor', v_existing.tip_minor,
      'replayed', true, 'sale', public.issue_4490_till_sale_projection(v_sale.id));
  END IF;
  IF v_payment.method NOT IN ('tap', 'scan') OR v_payment.carrier_order_id IS NULL THEN
    RAISE EXCEPTION 'till_refund_method_unavailable' USING ERRCODE = 'PT409';
  END IF;
  IF v_payment.state NOT IN ('paid', 'partially_refunded') THEN
    RAISE EXCEPTION 'till_payment_not_refundable' USING ERRCODE = 'PT409';
  END IF;
  SELECT * INTO v_carrier FROM public.venue_orders WHERE id = v_payment.carrier_order_id FOR UPDATE;
  IF NOT FOUND OR v_carrier.money_path <> 'mingla' OR v_carrier.payment_status NOT IN ('paid', 'partial_refund')
     OR v_carrier.total_cents <= 0 THEN
    RAISE EXCEPTION 'till_payment_not_refundable' USING ERRCODE = 'PT409';
  END IF;
  -- One card refund per card payment (the source_refunds unique key holds one
  -- row per carrier and kind); any refund still in flight on the carrier also
  -- stops a second one, as pg_venue_order_mint_refund does.
  IF EXISTS (SELECT 1 FROM public.source_refunds sr
             WHERE sr.source_type = 'venue_menu_order' AND sr.source_id = v_carrier.id
               AND (public.issue_5022_is_till_refund_kind(sr.refund_kind)
                    OR sr.buyer_state NOT IN ('failed_terminal', 'processed'))) THEN
    RAISE EXCEPTION 'till_card_refunded_once' USING ERRCODE = 'PT409';
  END IF;
  SELECT COALESCE(sum(r.amount_minor), 0), COALESCE(sum(r.tip_minor), 0) INTO v_done_amount, v_done_tip
  FROM public.venue_till_refunds r WHERE r.payment_id = v_payment.id;
  IF v_amount > v_payment.amount_minor - v_done_amount OR v_tip > v_payment.tip_minor - v_done_tip THEN
    RAISE EXCEPTION 'till_refund_over_paid' USING ERRCODE = '22023';
  END IF;
  IF v_tip > 0 AND v_done_amount + v_amount < v_payment.amount_minor THEN
    RAISE EXCEPTION 'till_refund_tip_last' USING ERRCODE = '22023';
  END IF;
  v_total := v_amount + v_tip;
  IF v_total > v_carrier.total_cents - COALESCE(v_carrier.refunded_amount_cents, 0) THEN
    RAISE EXCEPTION 'till_refund_over_paid' USING ERRCODE = '22023';
  END IF;
  -- Mingla's fee comes back pro rata (half up), never more than the refund.
  SELECT f.charged, f.share, f.already INTO v_charged_fee, v_fee, v_has
  FROM public.issue_5022_order_refund_fee(v_carrier.id, v_total, 0) f;

  INSERT INTO public.source_refunds(
    source_type, source_id, subject_id, brand_id, venue_id, refund_kind,
    requested_by_type, requested_by_user_id, reason, provider, currency,
    original_charge_cents, buyer_refund_requested_cents,
    original_application_fee_cents, application_fee_already_reversed_cents, fee_reversal_required_cents,
    fee_state, fee_leg_kind, financial_state,
    organizer_refund_liability_cents, platform_fee_absorption_cents,
    provider_payment_reference, provider_account_reference, idempotency_key
  ) VALUES (
    'venue_menu_order', v_carrier.id, v_carrier.id, v_carrier.brand_id, v_carrier.venue_id,
    'venue_till_refund', 'brand_staff', p_actor,
    'Refund at the venue: ' || v_reason,
    COALESCE(v_carrier.provider, 'stripe'), upper(v_carrier.currency),
    v_carrier.total_cents, v_total,
    v_charged_fee, v_has, v_fee,
    CASE WHEN v_fee = 0 THEN 'not_required' ELSE 'queued' END,
    CASE WHEN v_fee = 0 THEN 'not_required'
         WHEN COALESCE(v_carrier.provider, 'stripe') = 'stripe' THEN 'stripe_application_fee_refund'
         ELSE 'paystack_ledger_allocation' END,
    'pending',
    v_total - v_fee, v_fee,
    CASE WHEN COALESCE(v_carrier.provider, 'stripe') = 'paystack'
         THEN COALESCE(v_carrier.paystack_reference, v_carrier.stripe_payment_intent_id,
                       'venue_order:' || v_carrier.id::text)
         ELSE COALESCE(v_carrier.stripe_payment_intent_id, v_carrier.stripe_charge_id,
                       'venue_order:' || v_carrier.id::text) END,
    v_carrier.stripe_account_id,
    'venue_till_refund:' || v_carrier.id::text
  ) RETURNING * INTO v_refund;

  INSERT INTO public.source_refund_ledger_allocations(
    refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key
  ) VALUES (
    v_refund.id, 'buyer_refund', v_refund.buyer_refund_requested_cents,
    v_refund.currency, v_refund.provider, 'prepared',
    'source-refund-allocation:buyer:' || v_refund.id);
  IF v_refund.organizer_refund_liability_cents > 0 THEN
    INSERT INTO public.source_refund_ledger_allocations(
      refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key
    ) VALUES (
      v_refund.id, 'organizer_refund_liability', v_refund.organizer_refund_liability_cents,
      v_refund.currency, v_refund.provider, 'prepared',
      'source-refund-allocation:organizer:' || v_refund.id);
  END IF;
  IF v_refund.platform_fee_absorption_cents > 0 THEN
    INSERT INTO public.source_refund_ledger_allocations(
      refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key
    ) VALUES (
      v_refund.id, 'platform_application_fee_reversal', v_refund.platform_fee_absorption_cents,
      v_refund.currency, v_refund.provider, 'prepared',
      'source-refund-allocation:platform:' || v_refund.id);
  END IF;
  INSERT INTO public.source_refund_events(
    refund_id, event_key, event_type, to_state, actor_type, safe_reason_code
  ) VALUES (
    v_refund.id, 'requested:' || v_refund.id, 'requested', 'queued', 'operator', 'venue_till_refund');

  INSERT INTO public.venue_till_refunds (
    payment_id, amount_minor, tip_minor, method, source_refund_id, reason, by_user_id, device_user_id,
    business_date, restocked, client_request_id
  ) VALUES (
    v_payment.id, v_amount, v_tip, v_payment.method, v_refund.id, v_reason, p_actor,
    COALESCE(p_device_user, p_actor), public.issue_4490_till_business_date(v_sale.venue_id, now()),
    false, p_client_request_id
  ) RETURNING id INTO v_till_refund_id;
  v_all_refunded := v_done_amount + v_amount = v_payment.amount_minor AND v_done_tip + v_tip = v_payment.tip_minor;
  UPDATE public.venue_till_payments
  SET state = CASE WHEN v_all_refunded THEN 'refunded' ELSE 'partially_refunded' END, updated_at = now()
  WHERE id = v_payment.id;
  IF v_sale.state IN ('paid', 'partially_refunded', 'refunded') THEN
    UPDATE public.venue_till_sales
    SET state = CASE WHEN NOT EXISTS (
          SELECT 1 FROM public.venue_till_payments p
          WHERE p.sale_id = v_sale.id AND p.state IN ('paid', 'partially_refunded')) THEN 'refunded'
        ELSE 'partially_refunded' END,
        version = version + 1, updated_at = now()
    WHERE id = v_sale.id;
  END IF;
  PERFORM public.issue_4490_till_cancel_offers_if_refunded(v_sale.id, p_actor, v_reason);
  RETURN jsonb_build_object('refundId', v_till_refund_id, 'sourceRefundId', v_refund.id,
    'amountMinor', v_total, 'feeReversalMinor', v_fee, 'replayed', false,
    'sale', public.issue_4490_till_sale_projection(v_sale.id));
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_venue_order_mint_partial_refund(p_order_id uuid, p_amount_minor bigint, p_actor uuid, p_reason text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_order public.venue_orders%ROWTYPE;
  v_refund public.source_refunds%ROWTYPE;
  v_amount bigint := COALESCE(p_amount_minor, 0);
  v_in_flight bigint;
  v_fee bigint;
  v_has bigint;
  v_reason text := left(btrim(COALESCE(p_reason, '')), 480);
  v_n integer;
  v_charged_fee bigint;
  v_kind text;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF v_amount <= 0 OR p_key IS NULL THEN
    RAISE EXCEPTION 'sold_out_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_order FROM public.venue_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_order.money_path <> 'mingla' OR v_order.payment_status NOT IN ('paid', 'partial_refund')
     OR v_order.total_cents <= 0 THEN
    RAISE EXCEPTION 'already_refunded' USING ERRCODE = 'PT409';
  END IF;
  -- A whole-order refund still in flight takes everything that is left, so no
  -- line refund may start beside it. Other line refunds in flight are fine:
  -- their money is netted just below, and so is it when what is left of a
  -- failed refund is sent again (issue_5022_order_refund_retry).
  IF COALESCE(current_setting('mingla.issue_5022_rest', true), '') <> v_order.id::text AND EXISTS (SELECT 1 FROM public.source_refunds sr
             WHERE sr.source_type = 'venue_menu_order' AND sr.source_id = v_order.id
               AND NOT public.issue_4490_is_line_refund_kind(sr.refund_kind)
               AND sr.buyer_state NOT IN ('failed_terminal', 'processed')) THEN
    RAISE EXCEPTION 'already_refunded' USING ERRCODE = 'PT409';
  END IF;
  SELECT COALESCE(sum(sr.buyer_refund_requested_cents - sr.buyer_refund_processed_cents), 0) INTO v_in_flight
  FROM public.source_refunds sr
  WHERE sr.source_type = 'venue_menu_order' AND sr.source_id = v_order.id
    AND sr.buyer_state NOT IN ('failed_terminal', 'processed');
  IF v_amount > v_order.total_cents - COALESCE(v_order.refunded_amount_cents, 0) - v_in_flight THEN
    RAISE EXCEPTION 'already_refunded' USING ERRCODE = 'PT409';
  END IF;
  -- The n-th line refund of this order.
  SELECT count(*)::integer INTO v_n
  FROM public.source_refunds sr
  WHERE sr.source_type = 'venue_menu_order' AND sr.source_id = v_order.id
    AND public.issue_4490_is_line_refund_kind(sr.refund_kind);
  v_n := v_n + 1;
  v_kind := CASE WHEN v_n = 1 THEN 'venue_order_line_refund' ELSE 'venue_order_line_refund_' || v_n::text END;
  -- Mingla's whole fee comes back pro rata on the running total of refunds
  -- (half up), so together they never give back more than was charged.
  SELECT f.charged, f.share, f.already INTO v_charged_fee, v_fee, v_has
  FROM public.issue_5022_order_refund_fee(v_order.id, v_amount,
    CASE WHEN current_setting('mingla.issue_5022_rest', true) = v_order.id::text THEN v_amount ELSE 0 END) f;
  IF length(v_reason) < 3 THEN
    v_reason := 'Sold out after payment';
  END IF;

  INSERT INTO public.source_refunds(
    source_type, source_id, subject_id, brand_id, venue_id, refund_kind,
    requested_by_type, requested_by_user_id, reason, provider, currency,
    original_charge_cents, buyer_refund_requested_cents,
    original_application_fee_cents, application_fee_already_reversed_cents, fee_reversal_required_cents,
    fee_state, fee_leg_kind, financial_state,
    organizer_refund_liability_cents, platform_fee_absorption_cents,
    provider_payment_reference, provider_account_reference, idempotency_key
  ) VALUES (
    'venue_menu_order', v_order.id, v_order.id, v_order.brand_id, v_order.venue_id,
    v_kind, 'brand_staff', p_actor, v_reason,
    COALESCE(v_order.provider, 'stripe'), upper(v_order.currency),
    v_order.total_cents, v_amount,
    v_charged_fee, v_has, v_fee,
    CASE WHEN v_fee = 0 THEN 'not_required' ELSE 'queued' END,
    CASE WHEN v_fee = 0 THEN 'not_required'
         WHEN COALESCE(v_order.provider, 'stripe') = 'stripe' THEN 'stripe_application_fee_refund'
         ELSE 'paystack_ledger_allocation' END,
    'pending',
    v_amount - v_fee, v_fee,
    CASE WHEN COALESCE(v_order.provider, 'stripe') = 'paystack'
         THEN COALESCE(v_order.paystack_reference, v_order.stripe_payment_intent_id,
                       'venue_order:' || v_order.id::text)
         ELSE COALESCE(v_order.stripe_payment_intent_id, v_order.stripe_charge_id,
                       'venue_order:' || v_order.id::text) END,
    v_order.stripe_account_id,
    'venue_order_line_refund:' || v_order.id::text || CASE WHEN v_n = 1 THEN '' ELSE ':' || v_n::text END
  ) RETURNING * INTO v_refund;

  INSERT INTO public.source_refund_ledger_allocations(
    refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key
  ) VALUES (
    v_refund.id, 'buyer_refund', v_refund.buyer_refund_requested_cents,
    v_refund.currency, v_refund.provider, 'prepared',
    'source-refund-allocation:buyer:' || v_refund.id);
  IF v_refund.organizer_refund_liability_cents > 0 THEN
    INSERT INTO public.source_refund_ledger_allocations(
      refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key
    ) VALUES (
      v_refund.id, 'organizer_refund_liability', v_refund.organizer_refund_liability_cents,
      v_refund.currency, v_refund.provider, 'prepared',
      'source-refund-allocation:organizer:' || v_refund.id);
  END IF;
  IF v_refund.platform_fee_absorption_cents > 0 THEN
    INSERT INTO public.source_refund_ledger_allocations(
      refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key
    ) VALUES (
      v_refund.id, 'platform_application_fee_reversal', v_refund.platform_fee_absorption_cents,
      v_refund.currency, v_refund.provider, 'prepared',
      'source-refund-allocation:platform:' || v_refund.id);
  END IF;
  INSERT INTO public.source_refund_events(
    refund_id, event_key, event_type, to_state, actor_type, safe_reason_code
  ) VALUES (
    v_refund.id, 'requested:' || v_refund.id, 'requested', 'queued', 'operator', 'venue_order_line_refund');

  RETURN jsonb_build_object('refundId', v_refund.id, 'amountMinor', v_amount, 'feeReversalMinor', v_fee,
                            'refundKind', v_kind);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pg_venue_order_mint_refund(p_order_id uuid, p_refund_kind text, p_requested_by_type text, p_requested_by_user_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_order      public.venue_orders%ROWTYPE;
  v_refund     public.source_refunds%ROWTYPE;
  v_fee        int;
  v_has        int;
  v_charged_fee int;
  v_amount     int;
  v_reason     text;
  v_in_flight  int;
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_refund_kind NOT IN ('venue_order_guest_cancel', 'venue_order_venue_approved',
                           'late_payment_no_value') THEN
    RAISE EXCEPTION 'invalid_refund_kind' USING ERRCODE = '22023';
  END IF;
  IF p_requested_by_type NOT IN ('guest', 'brand_staff', 'system') THEN
    RAISE EXCEPTION 'invalid_requested_by_type' USING ERRCODE = '22023';
  END IF;
  -- #4490: only finalize mints a late-payment refund, and the system mints
  -- nothing else.
  IF (p_refund_kind = 'late_payment_no_value') <> (p_requested_by_type = 'system') THEN
    RAISE EXCEPTION 'invalid_requested_by_type' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.venue_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.money_path <> 'mingla' OR v_order.payment_status NOT IN ('paid', 'partial_refund')
     OR v_order.total_cents <= 0 THEN
    RETURN jsonb_build_object('refundId', NULL, 'reason', 'no_mingla_money_to_return');
  END IF;

  -- ONE ORDER, ONE LIVE REFUND — deduped on the ORDER, not the refund_kind,
  -- because `venue_order_guest_cancel` and `venue_order_venue_approved` were
  -- otherwise two doors onto one charge. A caller asking for a second refund
  -- while one is IN FLIGHT gets the first one back: the honest answer, and the
  -- one that cannot double a guest's money.
  --
  -- `processed` is excluded from the block on purpose. A refund that has fully
  -- settled is not a reason to refuse forever — a partially-refunded order with
  -- money still on it may legitimately be refunded again, and the amount guard
  -- below is what keeps that honest. A FULLY refunded order never reaches here
  -- at all: `payment_status` is 'refunded' and the money check above returned
  -- already.
  SELECT * INTO v_refund FROM public.source_refunds
   WHERE source_type = 'venue_menu_order' AND source_id = p_order_id
     AND buyer_state NOT IN ('failed_terminal', 'processed')
     -- #4490 08-O5 fix 1 (O5-T3): a sold-out LINE refund is not "the" live
     -- refund of the order; its money is netted below (v_in_flight, or
     -- refunded_amount_cents once processed) and its fee reversal too.
     AND NOT public.issue_4490_is_line_refund_kind(refund_kind)
   -- `requested_at`, not `created_at`: source_refunds has no created_at
   -- (20270131001221:59). Oldest first, so a caller racing a second refund is
   -- always handed the ORIGINAL one.
   ORDER BY requested_at
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('refundId', v_refund.id, 'reason', 'already_requested',
                              'refundKind', v_refund.refund_kind);
  END IF;

  -- What is left to give back: the charge, minus what has already been
  -- returned, minus anything a live sibling row has already claimed.
  SELECT coalesce(sum(sr.buyer_refund_requested_cents - sr.buyer_refund_processed_cents), 0)
    INTO v_in_flight
    FROM public.source_refunds sr
   WHERE sr.source_type = 'venue_menu_order' AND sr.source_id = p_order_id
     AND sr.buyer_state NOT IN ('failed_terminal', 'processed');

  v_amount := greatest(
    0, v_order.total_cents - v_order.refunded_amount_cents - coalesce(v_in_flight, 0));
  IF v_amount <= 0 THEN
    RETURN jsonb_build_object('refundId', NULL, 'reason', 'already_fully_refunded');
  END IF;
  -- What is left of Mingla's whole fee: earlier refunds' shares are not given
  -- back again.
  SELECT f.charged, f.share, f.already INTO v_charged_fee, v_fee, v_has
  FROM public.issue_5022_order_refund_fee(p_order_id, v_amount, v_order.total_cents) f;

  -- source_refunds.reason is CHECK'd to 3..500 characters. A one-character
  -- note from a caller must not become a constraint violation on a money row.
  v_reason := left(btrim(coalesce(p_reason, '')), 480);
  IF length(v_reason) < 3 THEN
    v_reason := CASE WHEN p_refund_kind = 'venue_order_guest_cancel'
                     THEN 'Guest cancelled an unacknowledged venue order'
                     WHEN p_refund_kind = 'late_payment_no_value'
                     THEN 'A phone payment arrived after the tab was settled'
                     ELSE 'Venue approved a refund on a venue order' END;
  END IF;

  INSERT INTO public.source_refunds(
    source_type, source_id, subject_id, brand_id, venue_id, refund_kind,
    requested_by_type, requested_by_user_id, reason, provider, currency,
    original_charge_cents, buyer_refund_requested_cents,
    original_application_fee_cents, application_fee_already_reversed_cents, fee_reversal_required_cents,
    fee_state, fee_leg_kind, financial_state,
    organizer_refund_liability_cents, platform_fee_absorption_cents,
    provider_payment_reference, provider_account_reference, idempotency_key
  ) VALUES (
    'venue_menu_order', p_order_id, p_order_id, v_order.brand_id, v_order.venue_id,
    p_refund_kind, p_requested_by_type, p_requested_by_user_id, v_reason,
    coalesce(v_order.provider, 'stripe'), upper(v_order.currency),
    v_order.total_cents, v_amount,
    v_charged_fee, v_has, v_fee,
    CASE WHEN v_fee = 0 THEN 'not_required' ELSE 'queued' END,
    CASE WHEN v_fee = 0 THEN 'not_required'
         WHEN coalesce(v_order.provider, 'stripe') = 'stripe'
           THEN 'stripe_application_fee_refund'
         ELSE 'paystack_ledger_allocation' END,
    'pending',
    v_amount - v_fee, v_fee,
    CASE WHEN coalesce(v_order.provider, 'stripe') = 'paystack'
         THEN coalesce(v_order.paystack_reference, v_order.stripe_payment_intent_id,
                       'venue_order:' || p_order_id::text)
         ELSE coalesce(v_order.stripe_payment_intent_id, v_order.stripe_charge_id,
                       'venue_order:' || p_order_id::text) END,
    v_order.stripe_account_id,
    p_refund_kind || ':' || p_order_id::text
  ) RETURNING * INTO v_refund;

  INSERT INTO public.source_refund_ledger_allocations(
    refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key
  ) VALUES (
    v_refund.id, 'buyer_refund', v_refund.buyer_refund_requested_cents,
    v_refund.currency, v_refund.provider, 'prepared',
    'source-refund-allocation:buyer:' || v_refund.id);
  IF v_refund.organizer_refund_liability_cents > 0 THEN
    INSERT INTO public.source_refund_ledger_allocations(
      refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key
    ) VALUES (
      v_refund.id, 'organizer_refund_liability', v_refund.organizer_refund_liability_cents,
      v_refund.currency, v_refund.provider, 'prepared',
      'source-refund-allocation:organizer:' || v_refund.id);
  END IF;
  IF v_refund.platform_fee_absorption_cents > 0 THEN
    INSERT INTO public.source_refund_ledger_allocations(
      refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key
    ) VALUES (
      v_refund.id, 'platform_application_fee_reversal', v_refund.platform_fee_absorption_cents,
      v_refund.currency, v_refund.provider, 'prepared',
      'source-refund-allocation:platform:' || v_refund.id);
  END IF;
  INSERT INTO public.source_refund_events(
    refund_id, event_key, event_type, to_state, actor_type, safe_reason_code
  ) VALUES (
    v_refund.id, 'requested:' || v_refund.id, 'requested', 'queued',
    CASE WHEN p_requested_by_type = 'guest' THEN 'guest'
         WHEN p_requested_by_type = 'system' THEN 'system' ELSE 'operator' END,
    CASE WHEN p_refund_kind IN ('venue_order_guest_cancel', 'late_payment_no_value')
         THEN p_refund_kind ELSE 'venue_order_venue_approved' END);

  RETURN jsonb_build_object('refundId', v_refund.id, 'reason', 'queued',
                            'amountCents', v_amount);
END;
$function$;
