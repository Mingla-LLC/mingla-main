-- Issue #4490 (follow-up to #3645 D1): a cash close never sits on top of money
-- the guest paid by phone, and a phone payment that lands after the bill moved
-- on is never booked silently.
--
-- Before this:
--   - biz_venue_tab_close('venue_collected') refused only a tab bill that was
--     still pending on the Mingla rail. A Stripe bill marked failed by
--     payment_intent.payment_failed does not block it, yet its PaymentIntent
--     stays payable (requires_payment_method): the venue took cash while a card
--     bill could still be paid.
--   - pg_venue_order_finalize_payment marked a tab bill paid when its tab was no
--     longer settling (closed at the venue) and touched nothing else: the guest
--     paid twice and nobody was told, and the venue was paid out both.
--   - an amount or currency mismatch marked the order failed and kept no record
--     of the money the provider took.
--
-- Now (each function patched IN PLACE, checked to match exactly once, so every
-- later change to these bodies is kept: the Till branch and stock take in
-- finalize, P9 replays, the tab_on_till guard and close_generation):
--   1. finalize: a tab bill paid while its tab is not settling stays paid (the
--      money moved) and is refunded in full at once through
--      pg_venue_order_mint_refund (kind late_payment_no_value, requested by the
--      system); the */5 source-refund sweep executes it and the brand and the
--      guest are told by the refund notices. It records
--      metadata.provider_money_review and answers tabClosed false. A failed bill
--      paid on retry while its tab is still settling settles the tab as before.
--      Till carriers and guest orders are unchanged (the Till branch returns
--      first; the new branch is inside the tab-settlement block).
--   2. finalize: a mismatch also writes metadata.provider_money_review with the
--      provider's amount, currency and reference.
--   3. pg_venue_order_mint_refund accepts late_payment_no_value, only when
--      requested by the system (and the system only for that kind).
--   4. biz_venue_tab_close('venue_collected') refuses tab_card_bill_open while a
--      failed Stripe tab bill has a PaymentIntent not yet cancelled. The edge
--      answers that refusal by cancelling the PaymentIntent on the venue's
--      account and stamping it with issue_4490_mark_card_bill_cancelled (new,
--      service_role only), then closes again. A plain read under the session
--      lock: no order lock, so it never deadlocks with finalize (order, then
--      session).
--
-- Deploy order: the venue-order-staff edge first (it maps tab_card_bill_open and
-- runs the cancel), then this migration. The patches refuse to apply unless
-- 20281203754490 and 20281213004490 are already applied (their text is matched).

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE FUNCTION pg_temp.issue_4490_cc_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_count int := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
BEGIN
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'issue_4490_cash_close: % expected 1 match, found %: %',
      p_sig, v_count, left(p_old, 80);
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$$;

-- ---------------------------------------------------------------------------
-- 1 + 2. pg_venue_order_finalize_payment
-- ---------------------------------------------------------------------------
SELECT pg_temp.issue_4490_cc_patch(
  'public.pg_venue_order_finalize_payment(uuid,text,integer,text,text,text,integer,text)'::regprocedure,
  $old$  v_short uuid[];
BEGIN$old$,
  $new$  v_short uuid[];
  v_tab_closed boolean := false;
  v_late_refund jsonb;
BEGIN$new$);

SELECT pg_temp.issue_4490_cc_patch(
  'public.pg_venue_order_finalize_payment(uuid,text,integer,text,text,text,integer,text)'::regprocedure,
  $old$    UPDATE public.venue_orders
       SET payment_status = 'failed', failed_at = now()
     WHERE id = p_order_id;
    RETURN jsonb_build_object(
      'matched', true, 'status', 'amount_or_currency_mismatch',$old$,
  $new$    -- #4490: the provider took this money; keep what it said.
    UPDATE public.venue_orders
       SET payment_status = 'failed', failed_at = now(),
           metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
             'provider_money_review', jsonb_build_object(
               'reason', 'amount_or_currency_mismatch',
               'provider', p_provider,
               'paidAmountCents', p_paid_amount_cents,
               'currency', upper(coalesce(p_currency, '')),
               'reference', p_payment_intent_id,
               'at', now()))
     WHERE id = p_order_id;
    RETURN jsonb_build_object(
      'matched', true, 'status', 'amount_or_currency_mismatch',$new$);

SELECT pg_temp.issue_4490_cc_patch(
  'public.pg_venue_order_finalize_payment(uuid,text,integer,text,text,text,integer,text)'::regprocedure,
  $old$      UPDATE public.venue_order_sessions
         SET tab_state = 'closed', closed_at = now(),
             closed_by_user_id = v_order.taken_by_user_id
       WHERE id = v_session.id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'matched', true, 'status', 'finalized', 'orderId', v_order.id,
    'brandId', v_order.brand_id, 'tabClosed', v_is_settlement)$old$,
  $new$      UPDATE public.venue_order_sessions
         SET tab_state = 'closed', closed_at = now(),
             closed_by_user_id = v_order.taken_by_user_id
       WHERE id = v_session.id;
      v_tab_closed := true;
    ELSE
      -- #4490: the tab is no longer waiting on this bill (it was settled at the
      -- venue, or is gone). The guest's rounds are paid already, so this
      -- payment bought nothing: it stays paid (the money moved) and is
      -- refunded in full now. The sweep executes the refund; the payout
      -- release waits for it.
      UPDATE public.venue_orders
         SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
               'provider_money_review', jsonb_build_object(
                 'reason', 'paid_after_tab_moved_on',
                 'provider', p_provider,
                 'paidAmountCents', p_paid_amount_cents,
                 'currency', upper(coalesce(p_currency, '')),
                 'reference', p_payment_intent_id,
                 'tabState', coalesce(v_session.tab_state, 'missing'),
                 'at', now()))
       WHERE id = p_order_id;
      v_late_refund := public.pg_venue_order_mint_refund(
        p_order_id, 'late_payment_no_value', 'system', NULL,
        'This tab was already settled at the venue when the phone payment arrived, so the payment is refunded in full.');
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'matched', true, 'status', 'finalized', 'orderId', v_order.id,
    'brandId', v_order.brand_id, 'tabClosed', v_tab_closed)
    || CASE WHEN v_late_refund IS NOT NULL
            THEN jsonb_build_object('lateRefund', v_late_refund) ELSE '{}'::jsonb END$new$);

-- ---------------------------------------------------------------------------
-- 3. pg_venue_order_mint_refund: the system's late-payment refund.
-- ---------------------------------------------------------------------------
SELECT pg_temp.issue_4490_cc_patch(
  'public.pg_venue_order_mint_refund(uuid,text,text,uuid,text)'::regprocedure,
  $old$  IF p_refund_kind NOT IN ('venue_order_guest_cancel', 'venue_order_venue_approved') THEN
    RAISE EXCEPTION 'invalid_refund_kind' USING ERRCODE = '22023';
  END IF;
  IF p_requested_by_type NOT IN ('guest', 'brand_staff') THEN
    RAISE EXCEPTION 'invalid_requested_by_type' USING ERRCODE = '22023';
  END IF;$old$,
  $new$  IF p_refund_kind NOT IN ('venue_order_guest_cancel', 'venue_order_venue_approved',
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
  END IF;$new$);

SELECT pg_temp.issue_4490_cc_patch(
  'public.pg_venue_order_mint_refund(uuid,text,text,uuid,text)'::regprocedure,
  $old$    v_reason := CASE WHEN p_refund_kind = 'venue_order_guest_cancel'
                     THEN 'Guest cancelled an unacknowledged venue order'
                     ELSE 'Venue approved a refund on a venue order' END;$old$,
  $new$    v_reason := CASE WHEN p_refund_kind = 'venue_order_guest_cancel'
                     THEN 'Guest cancelled an unacknowledged venue order'
                     WHEN p_refund_kind = 'late_payment_no_value'
                     THEN 'A phone payment arrived after the tab was settled'
                     ELSE 'Venue approved a refund on a venue order' END;$new$);

SELECT pg_temp.issue_4490_cc_patch(
  'public.pg_venue_order_mint_refund(uuid,text,text,uuid,text)'::regprocedure,
  $old$    CASE WHEN p_requested_by_type = 'guest' THEN 'guest' ELSE 'operator' END,
    CASE WHEN p_refund_kind = 'venue_order_guest_cancel'
         THEN 'venue_order_guest_cancel' ELSE 'venue_order_venue_approved' END);$old$,
  $new$    CASE WHEN p_requested_by_type = 'guest' THEN 'guest'
         WHEN p_requested_by_type = 'system' THEN 'system' ELSE 'operator' END,
    CASE WHEN p_refund_kind IN ('venue_order_guest_cancel', 'late_payment_no_value')
         THEN p_refund_kind ELSE 'venue_order_venue_approved' END);$new$);

-- ---------------------------------------------------------------------------
-- 4. biz_venue_tab_close: no cash over an open card bill.
-- ---------------------------------------------------------------------------
SELECT pg_temp.issue_4490_cc_patch(
  'public.biz_venue_tab_close(uuid,text)'::regprocedure,
  $old$    IF v_non_collected > 0 THEN
      RAISE EXCEPTION 'tab_bill_already_sent' USING ERRCODE = 'P0001';
    END IF;$old$,
  $new$    IF v_non_collected > 0 THEN
      RAISE EXCEPTION 'tab_bill_already_sent' USING ERRCODE = 'P0001';
    END IF;
    -- #4490: a card bill marked failed can still be paid on the same
    -- PaymentIntent. Until the edge has cancelled it at Stripe
    -- (issue_4490_mark_card_bill_cancelled), taking cash could charge the
    -- guest twice. A plain read: no order lock (finalize locks the order,
    -- then this session).
    IF EXISTS (
      SELECT 1 FROM public.venue_orders o
       WHERE o.session_id = p_session_id
         AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
         AND o.money_path = 'mingla'
         AND o.provider = 'stripe'
         AND o.payment_status = 'failed'
         AND o.stripe_payment_intent_id IS NOT NULL
         AND NOT (coalesce(o.metadata, '{}'::jsonb) ? 'provider_cancelled_at')) THEN
      RAISE EXCEPTION 'tab_card_bill_open' USING ERRCODE = 'P0001';
    END IF;$new$);

REVOKE ALL ON FUNCTION public.pg_venue_order_finalize_payment(uuid, text, integer, text, text, text, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pg_venue_order_finalize_payment(uuid, text, integer, text, text, text, integer, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.pg_venue_order_mint_refund(uuid, text, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pg_venue_order_mint_refund(uuid, text, text, uuid, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.biz_venue_tab_close(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_venue_tab_close(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The edge's stamp after it cancelled a card bill's PaymentIntent at Stripe.
-- Merged into metadata (never a whole-object write), and only on a failed
-- Stripe tab bill of this session.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4490_mark_card_bill_cancelled(
  p_order_id uuid,
  p_session_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  UPDATE public.venue_orders
     SET metadata = coalesce(metadata, '{}'::jsonb)
           || jsonb_build_object('provider_cancelled_at', now())
   WHERE id = p_order_id
     AND session_id = p_session_id
     AND coalesce(metadata->>'tab_settlement', '') = 'true'
     AND money_path = 'mingla'
     AND provider = 'stripe'
     AND payment_status = 'failed'
     AND NOT (coalesce(metadata, '{}'::jsonb) ? 'provider_cancelled_at');
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4490_mark_card_bill_cancelled(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4490_mark_card_bill_cancelled(uuid, uuid) TO service_role;

COMMENT ON FUNCTION public.issue_4490_mark_card_bill_cancelled(uuid, uuid) IS
  'Issue #4490: after venue-order-staff cancelled a failed Stripe tab bill''s '
  'PaymentIntent at Stripe, stamp metadata.provider_cancelled_at (merged) so '
  'biz_venue_tab_close stops refusing tab_card_bill_open. Only a failed '
  'Stripe tab settlement order of that session; true when stamped, false when '
  'already stamped or not such an order. service_role only.';

NOTIFY pgrst, 'reload schema';

COMMIT;
