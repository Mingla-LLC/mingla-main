-- Issue #5022, step 1b (D3): free orders and staff orders take their stock.
--
-- A paid guest order takes its stock when the payment is confirmed, and a Till
-- round when it is sent. A free guest order never reaches the payment step,
-- and an order from the staff pad took nothing. issue_5022_order_take_stock is
-- their step. venue-order-create and venue-order-staff call it once the order
-- and its lines are written:
--   * enough left: the stock is taken once (metadata.stock_checked_at is the
--     once-only mark, written under the order's lock) and a free order, which
--     is written as pending, becomes paid;
--   * too little left: nothing is taken, the order is cancelled, its discount
--     uses go back, and its request key is given up, so asking again later is
--     a new order.
-- A retry gets the first answer. Two orders for the last item: one gets it.
--
-- And back: an order cancelled before the kitchen starts on it gives back what
-- its lines took, free or paid, whoever cancels it (section 2).
--
-- An order written by the edge functions before this one is already paid (free)
-- or simply never asks, so it behaves as it did.
--
-- Invariant I-5022-CANCELLED-ORDER-STOCK-RETURNS | issue #5022 | an order cancelled before the kitchen starts gives its stock back exactly once.
-- Invariant I-5022-FREE-ORDER-TAKES-STOCK | issue #5022 | a free guest order or staff pad order takes its stock exactly once, all lines or none, and is cancelled when too little is left.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.issue_5022_order_take_stock(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.venue_orders%ROWTYPE;
  v_free boolean;
  v_detail text;
  v_refused jsonb;
BEGIN
  SELECT * INTO v_order FROM public.venue_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;
  -- The first answer, again.
  IF v_order.metadata ? 'stock_refused' THEN
    RETURN jsonb_build_object('ok', false, 'replayed', true) || (v_order.metadata->'stock_refused');
  END IF;
  IF v_order.metadata ? 'stock_checked_at' THEN
    RETURN jsonb_build_object('ok', true, 'replayed', true);
  END IF;
  v_free := v_order.source IN ('guest_qr', 'guest_page') AND v_order.money_path = 'mingla'
    AND v_order.total_cents = 0 AND v_order.till_payment_id IS NULL;
  IF NOT v_free AND NOT (v_order.source = 'staff' AND v_order.money_path = 'venue_collected'
                         AND v_order.till_payment_id IS NULL AND v_order.fulfillment_status <> 'held') THEN
    RAISE EXCEPTION 'order_stock_not_taken_here' USING ERRCODE = '22023';
  END IF;
  -- Already paid, moved on or cancelled without the mark: not ours to change.
  IF v_order.payment_status <> 'pending' OR v_order.fulfillment_status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', v_order.fulfillment_status <> 'cancelled', 'replayed', true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.venue_order_items i WHERE i.venue_order_id = v_order.id) THEN
    -- Another request is still writing its lines.
    RETURN jsonb_build_object('ok', false, 'replayed', false, 'reason', 'order_not_ready');
  END IF;

  BEGIN
    PERFORM public.issue_4490_stock_take(ARRAY[v_order.id], 'send');
  EXCEPTION WHEN SQLSTATE 'PT409' THEN
    -- Every line of this order that had taken stock gives it back with this block.
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    v_refused := jsonb_build_object('reason', 'item_sold_out') || COALESCE(NULLIF(v_detail, '')::jsonb, '{}'::jsonb);
  END;

  IF v_refused IS NOT NULL THEN
    UPDATE public.venue_orders
    SET payment_status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now(),
        buyer_user_id = NULL,
        idempotency_key = left(idempotency_key, 200) || ':sold_out:' || id::text,
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('stock_refused', v_refused),
        station_rev = station_rev + 1
    WHERE id = v_order.id;
    -- As a cancel from the order list does: an open check drops the round.
    PERFORM public.issue_4490_till_reprice(s.id) FROM public.venue_till_sales s
    WHERE s.session_id = v_order.session_id AND s.state = 'open';
    RETURN jsonb_build_object('ok', false, 'replayed', false) || v_refused;
  END IF;

  UPDATE public.venue_orders
  SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('stock_checked_at', now()),
      payment_status = CASE WHEN v_free THEN 'paid' ELSE payment_status END,
      confirmed_at = CASE WHEN v_free THEN COALESCE(confirmed_at, now()) ELSE confirmed_at END
  WHERE id = v_order.id;
  RETURN jsonb_build_object('ok', true, 'replayed', false);
END;
$function$;
COMMENT ON FUNCTION public.issue_5022_order_take_stock(uuid) IS
  '#5022: a free guest order or a staff pad order takes its stock once, or is cancelled when too little is '
  'left. Called by venue-order-create and venue-order-staff (service role only).';
REVOKE ALL ON FUNCTION public.issue_5022_order_take_stock(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_order_take_stock(uuid) TO service_role;

-- ===========================================================================
-- 2. Cancelled before the kitchen starts: the stock comes back.
-- ===========================================================================
-- One place for every way to cancel (the guest, the order list, the Till).
-- Not started is: the order was only placed or accepted, and no screen has
-- fired the line. Once it is being made, the count stays as it is. A line
-- voided at the Till is left alone: there the person voiding chooses.
-- issue_4490_stock_give_back empties stock_taken, so a line's units come back
-- once; an order refused for too little stock has none to give.
CREATE OR REPLACE FUNCTION public.issue_5022_cancelled_order_stock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_item uuid;
BEGIN
  FOR v_item IN
    SELECT i.id FROM public.venue_order_items i
    WHERE i.venue_order_id = NEW.id AND i.stock_taken > 0
      AND i.prep_state <> 'voided' AND i.fired_at IS NULL
    ORDER BY i.menu_item_id, i.id -- the order issue_4490_stock_take takes them in
  LOOP
    PERFORM public.issue_4490_stock_give_back(v_item);
  END LOOP;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_cancelled_order_stock() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_5022_cancelled_order_stock ON public.venue_orders;
CREATE TRIGGER issue_5022_cancelled_order_stock
AFTER UPDATE OF fulfillment_status ON public.venue_orders
FOR EACH ROW
WHEN (NEW.fulfillment_status = 'cancelled' AND OLD.fulfillment_status IN ('placed', 'acknowledged'))
EXECUTE FUNCTION public.issue_5022_cancelled_order_stock();

COMMIT;

-- Reverse (local use only): drop the trigger and its function, then
-- issue_5022_order_take_stock, after the two
-- edge functions no longer call it. No data changes.
