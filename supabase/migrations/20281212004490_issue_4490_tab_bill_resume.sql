-- Issue #4490 (follow-up to #3645 D1): a bill-to-phone bill goes to the
-- payment provider once.
--
-- issue_3645_tab_send_bill re-priced a tab settlement order that was already on
-- the Mingla rail and still pending (a retried close). Every re-price rewrote
-- the buyer contact and buyer_status_token_hash, and venue-order-staff then sent
-- the bill again:
--   - Paystack: a NEW timestamped reference was written over the old one. The
--     webhook finds a venue order by paystack_reference, so a guest who paid
--     the earlier link was charged and the tab was never marked paid.
--   - Stripe: the same idempotency key (venue_order:<id>) with changed
--     parameters failed, and the edge marked the LIVE bill failed; after 24
--     hours the key lapses and a second PaymentIntent is created.
--
-- Now a pending order already on the Mingla rail answers {ok:true, resume:true}
-- and nothing is written; venue-order-staff resumes the provider object it
-- already has (the stored Paystack link, the same PaymentIntent). A
-- venue_collected order is moved onto the rail exactly as before and answers
-- {ok:true} as before. Every refusal, lock and the totals check are unchanged,
-- in the same order. venue-order-staff also reads the order first and resumes
-- a bill that is already out before calling this at all; this answer covers a
-- send racing that read.
--
-- issue_4490_bind_venue_bill_paystack(order, reference, token hash, link) is
-- the one conditional write that binds a Paystack transaction to a bill:
-- reference, the status token its callback carries, and the link a resume
-- hands back, merged into metadata atomically, only while the order is pending
-- on the Mingla rail with no reference. The edge initializes Paystack FIRST
-- and binds after, so of two concurrent sends exactly one binds; the other's
-- link was never bound or shown and cannot be paid. A crash before the bind
-- leaves nothing bound, so the retry sends again instead of wedging the tab.
--
-- Deploy order: the venue-order-staff edge deploy first, then this migration,
-- applied promptly once that deploy is READY.
--   - New edge, old function (the window this order leaves): the edge reads
--     the order first and resumes a bill already out without calling the old
--     function, and its bind falls back to the same conditional write, so no
--     second reference is ever bound. One race stays open until this applies:
--     a second pad that read the order before the first pad's bind, then
--     reaches the old function after it, still re-prices that bill (status
--     token, contact, and the total if a price setting moved) before handing
--     the first pad's link back. Keep the window short.
--   - Old edge, new function (avoid): the old edge ignores `resume` and sends
--     again as today, but its new status token is never stored, so that
--     guest's return page would not open.
-- Rollback: revert the edge first only after reverting this migration (put
-- back 20281209003645's issue_3645_tab_send_bill and drop
-- issue_4490_bind_venue_bill_paystack), for the same reason.
--
-- issue_3645_tab_send_bill is defined only in 20281209003645 (no later
-- migration patches it in place), so it is replaced whole.

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION public.issue_3645_tab_send_bill(
  p_session_id uuid,
  p_order_id uuid,
  p_reprice jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_session public.venue_order_sessions%ROWTYPE;
  v_order public.venue_orders%ROWTYPE;
  v_new public.venue_orders%ROWTYPE;
  v_rounds_subtotal integer;
  v_rounds_tip integer;
  v_allowed constant text[] := ARRAY[
    'money_path', 'provider', 'stripe_account_id', 'currency',
    'subtotal_cents', 'service_charge_cents', 'tip_cents',
    'effective_take_rate_bps', 'service_fee_bps', 'mingla_fee_cents',
    'platform_service_fee_cents', 'pass_mingla_fee', 'pass_service_fee',
    'pass_tax', 'buyer_subtotal_cents', 'tax_amount_cents', 'total_cents',
    'pricing_breakdown', 'buyer_name', 'buyer_email', 'buyer_phone_e164',
    'buyer_status_token_hash', 'metadata'];
BEGIN
  IF p_reprice IS NULL OR jsonb_typeof(p_reprice) <> 'object'
     OR p_reprice->>'money_path' IS DISTINCT FROM 'mingla'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_reprice) k WHERE k <> ALL (v_allowed))
     OR (p_reprice ? 'metadata' AND jsonb_typeof(p_reprice->'metadata') <> 'object') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_reprice');
  END IF;

  -- Session first, then the order (the biz_venue_tab_close order).
  SELECT * INTO v_session FROM public.venue_order_sessions
  WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND
     OR v_session.tab_state IS DISTINCT FROM 'settling'
     OR v_session.settlement_method IS DISTINCT FROM 'bill_to_phone' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tab_not_settling');
  END IF;

  -- NOWAIT: pg_venue_order_finalize_payment locks the order, then the session.
  -- A retried close while the guest is paying that same bill would otherwise
  -- deadlock; the payment wins and the caller hears order_busy.
  BEGIN
    SELECT * INTO v_order FROM public.venue_orders WHERE id = p_order_id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_busy');
  END;
  IF NOT FOUND
     OR v_order.session_id IS DISTINCT FROM p_session_id
     OR coalesce(v_order.metadata->>'tab_settlement', '') <> 'true' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_not_sendable');
  END IF;
  IF v_order.money_path = 'mingla' AND v_order.payment_status IN ('failed', 'cancelled') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_failed');
  END IF;
  IF v_order.money_path NOT IN ('venue_collected', 'mingla')
     OR v_order.payment_status IS DISTINCT FROM 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_not_sendable');
  END IF;

  -- The keys are column names; a column the reprice leaves out keeps its value.
  v_new := jsonb_populate_record(v_order, p_reprice - 'metadata');

  -- The bill must be for the tab as it stands now, under this session lock. A
  -- slow close can carry totals from before a reopen and a new round; its late
  -- insert then finds the newer close's settlement order, and pricing that
  -- one with the old totals would under-bill the guest while finalize pays
  -- every round. The rounds are summed exactly as biz_venue_tab_close's
  -- bill_to_phone arm sums them. Subtotal and tip are compared; the service
  -- charge is not: billToPhone prices a tab with serviceChargeBps 0 and no
  -- override, so computeVenueOrderMoney sends service_charge_cents 0 rather
  -- than the rounds' service charge, and any change to the rounds moves their
  -- subtotal anyway.
  SELECT coalesce(sum(o.subtotal_cents), 0), coalesce(sum(o.tip_cents), 0)
    INTO v_rounds_subtotal, v_rounds_tip
    FROM public.venue_orders o
   WHERE o.session_id = p_session_id
     AND o.money_path = 'venue_collected'
     AND o.payment_status = 'pending'
     AND coalesce(o.metadata->>'tab_settlement', '') <> 'true';
  IF v_new.subtotal_cents IS DISTINCT FROM v_rounds_subtotal
     OR v_new.tip_cents IS DISTINCT FROM v_rounds_tip THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'totals_changed');
  END IF;

  -- #4490: a bill already on the Mingla rail is RESUMED, never sent again.
  -- Re-pricing it rewrote the buyer and status-token columns, and the edge then
  -- minted a second Paystack reference (the guest's earlier link was charged
  -- but matched no order) or sent Stripe changed parameters under the same
  -- idempotency key (the live bill was marked failed). The totals check above
  -- still runs first, so a stale close with old totals is still refused.
  IF v_order.money_path = 'mingla' THEN
    RETURN jsonb_build_object('ok', true, 'resume', true);
  END IF;

  -- In ONE update, provider included, so the row is never a Mingla order
  -- without a provider (venue_orders_money_path_shape). subtotal_cents rides
  -- with the fees, so the generated fee basis is the one they were priced on.
  UPDATE public.venue_orders
  SET money_path = v_new.money_path,
      provider = v_new.provider,
      stripe_account_id = v_new.stripe_account_id,
      currency = v_new.currency,
      subtotal_cents = v_new.subtotal_cents,
      service_charge_cents = v_new.service_charge_cents,
      tip_cents = v_new.tip_cents,
      effective_take_rate_bps = v_new.effective_take_rate_bps,
      service_fee_bps = v_new.service_fee_bps,
      mingla_fee_cents = v_new.mingla_fee_cents,
      platform_service_fee_cents = v_new.platform_service_fee_cents,
      pass_mingla_fee = v_new.pass_mingla_fee,
      pass_service_fee = v_new.pass_service_fee,
      pass_tax = v_new.pass_tax,
      buyer_subtotal_cents = v_new.buyer_subtotal_cents,
      tax_amount_cents = v_new.tax_amount_cents,
      total_cents = v_new.total_cents,
      pricing_breakdown = v_new.pricing_breakdown,
      buyer_name = v_new.buyer_name,
      buyer_email = v_new.buyer_email,
      buyer_phone_e164 = v_new.buyer_phone_e164,
      buyer_status_token_hash = v_new.buyer_status_token_hash,
      -- Merged, never replaced (the #1792 marker trigger holds the same line).
      metadata = coalesce(metadata, '{}'::jsonb) || coalesce(p_reprice->'metadata', '{}'::jsonb)
  WHERE id = p_order_id;

  RETURN jsonb_build_object('ok', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3645_tab_send_bill(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3645_tab_send_bill(uuid, uuid, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_4490_bind_venue_bill_paystack(
  p_order_id uuid,
  p_reference text,
  p_token_hash text,
  p_authorization_url text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- The venue-order reference shape (venueOrderPaystackReference), a sha256
  -- hex token hash, and a Paystack checkout link: anything else binds nothing.
  IF p_order_id IS NULL
     OR p_reference IS NULL
     OR p_reference NOT LIKE 'mingla_vo_' || p_order_id::text || '_%'
     OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_authorization_url IS NULL
     OR p_authorization_url !~ '^https://checkout\.paystack\.com/' THEN
    RAISE EXCEPTION 'issue_4490_bind_venue_bill_paystack: invalid input'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.venue_orders
  SET paystack_reference = p_reference,
      buyer_status_token_hash = p_token_hash,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'payment_continuation', jsonb_build_object(
          'authorization_url', p_authorization_url,
          'reference', p_reference))
  WHERE id = p_order_id
    AND money_path = 'mingla'
    AND payment_status = 'pending'
    AND provider = 'paystack'
    AND paystack_reference IS NULL;
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4490_bind_venue_bill_paystack(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4490_bind_venue_bill_paystack(uuid, text, text, text) TO service_role;

COMMENT ON FUNCTION public.issue_4490_bind_venue_bill_paystack(uuid, text, text, text) IS
  'Issue #4490: bind an initialized Paystack transaction to a bill-to-phone '
  'bill in one write: paystack_reference, buyer_status_token_hash and '
  'metadata.payment_continuation {authorization_url, reference} (merged), '
  'only while the order is pending on the Mingla rail on Paystack with no '
  'reference. Returns true when bound, false when another send bound first. '
  'Raises 22023 on a malformed reference, hash or link. service_role only.';

COMMENT ON FUNCTION public.issue_3645_tab_send_bill(uuid, uuid, jsonb) IS
  'Issue #3645 D1 / #4490: the only writer that moves a tab settlement order '
  'onto the Mingla rail. Locks the session, then the order with NOWAIT (a '
  'payment finalizing it wins: order_busy). A pending order already on the '
  'Mingla rail is never re-priced: it answers {ok:true, resume:true} and '
  'writes nothing (the caller resumes the provider object it has). A pending '
  'venue_collected order is re-priced in one update and answers {ok:true, '
  'resume:false} as {ok:true}. p_reprice keys are column names: money_path (must be '
  'mingla), provider, stripe_account_id, currency, subtotal_cents, '
  'service_charge_cents, tip_cents, effective_take_rate_bps, service_fee_bps, '
  'mingla_fee_cents, platform_service_fee_cents, pass_mingla_fee, '
  'pass_service_fee, pass_tax, buyer_subtotal_cents, tax_amount_cents, '
  'total_cents, pricing_breakdown, buyer_name, buyer_email, buyer_phone_e164, '
  'buyer_status_token_hash, metadata (merged into the row''s). Refusals '
  '{ok:false, reason:invalid_reprice|tab_not_settling|order_busy|order_failed|'
  'order_not_sendable|totals_changed}: totals_changed when the reprice''s '
  'subtotal_cents or tip_cents is not what the tab''s pending rounds sum to '
  'now (checked before resume too); order_failed is a failed or cancelled '
  'Mingla bill of the tab; order_not_sendable a missing, foreign, '
  'non-settlement, paid or otherwise not pending order. service_role only.';

NOTIFY pgrst, 'reload schema';

COMMIT;
