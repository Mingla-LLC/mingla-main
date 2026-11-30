-- Issue #4490 (follow-up to 20281214004490): a venue refund is sent and
-- matched by the PaymentIntent (Stripe) or the Paystack reference.
--
-- pg_venue_order_mint_refund took stripe_charge_id first as the refund's
-- provider_payment_reference. The payment webhooks always set it (a ch_ id on
-- Stripe, the numeric transaction id on Paystack), but:
--   - the refund runner sends a Stripe refund as refunds.create({payment_intent:
--     provider_payment_reference}) (sourceRefundControlPlane.ts);
--   - the Stripe refund webhook matches the PaymentIntent id against it
--     (stripeWebhookRouter.ts);
--   - the Paystack refund webhook matches the transaction REFERENCE against it
--     (paystackRefundRouter.ts).
-- So a venue refund (guest cancel, venue approved, the late-payment refund
-- 20281214004490 mints, and a sold-out line refund) could not be sent or
-- matched. Both minters (pg_venue_order_mint_refund and
-- issue_4490_venue_order_mint_partial_refund) now take
-- stripe_payment_intent_id on Stripe and paystack_reference on Paystack first;
-- the old values stay as fallbacks.
--
-- Found by review on #4676 after it merged; the fix was pushed to that branch
-- after the merge, so it lands here. Apply in the same sitting as
-- 20281214004490, right after it: the late refund that migration mints needs
-- this reference to be refunded.
--
-- Patched in place, checked to match exactly once (the body defined by
-- 20270319001846 and patched by #4490 08-O5 fix 1 and 20281214004490).

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE FUNCTION pg_temp.issue_4490_rr_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_count int := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
BEGIN
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'issue_4490_refund_reference: % expected 1 match, found %: %',
      p_sig, v_count, left(p_old, 80);
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$$;

SELECT pg_temp.issue_4490_rr_patch(
  'public.pg_venue_order_mint_refund(uuid,text,text,uuid,text)'::regprocedure,
  $old$    coalesce(v_order.stripe_charge_id, v_order.stripe_payment_intent_id,
             v_order.paystack_reference, 'venue_order:' || p_order_id::text),$old$,
  $new$    CASE WHEN coalesce(v_order.provider, 'stripe') = 'paystack'
         THEN coalesce(v_order.paystack_reference, v_order.stripe_payment_intent_id,
                       'venue_order:' || p_order_id::text)
         ELSE coalesce(v_order.stripe_payment_intent_id, v_order.stripe_charge_id,
                       'venue_order:' || p_order_id::text) END,$new$);

-- The sold-out line refund mints its own source_refunds row with the same
-- charge-first choice (20281203734490 O5 fix 1): same fix.
SELECT pg_temp.issue_4490_rr_patch(
  'public.issue_4490_venue_order_mint_partial_refund(uuid,bigint,uuid,text,text)'::regprocedure,
  $old$    COALESCE(v_order.stripe_charge_id, v_order.stripe_payment_intent_id,
             v_order.paystack_reference, 'venue_order:' || v_order.id::text),$old$,
  $new$    CASE WHEN COALESCE(v_order.provider, 'stripe') = 'paystack'
         THEN COALESCE(v_order.paystack_reference, v_order.stripe_payment_intent_id,
                       'venue_order:' || v_order.id::text)
         ELSE COALESCE(v_order.stripe_payment_intent_id, v_order.stripe_charge_id,
                       'venue_order:' || v_order.id::text) END,$new$);

REVOKE ALL ON FUNCTION public.pg_venue_order_mint_refund(uuid, text, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pg_venue_order_mint_refund(uuid, text, text, uuid, text)
  TO service_role;

COMMIT;
