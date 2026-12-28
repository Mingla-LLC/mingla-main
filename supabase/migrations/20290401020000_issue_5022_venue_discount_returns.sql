-- Issue #5022, step 1b (D2): a table order gives its discount uses back.
--
-- Tickets have done this since #4624. For table orders:
--   * everything comes back when the order is fully refunded, when it is
--     cancelled after payment, and when a free order is cancelled;
--   * a refunded or voided item gives back that item's units. A swap is not a
--     refund: the use stays with the item that replaced it, and comes back
--     if that one is refunded;
--   * an item whose refund failed for good was not refunded: its units count
--     as used again;
--   * a refund by amount gives nothing back until everything is refunded
--     (the order, the Till check it was on, or the tab bill that paid it);
--   * an unpaid staff order that is cancelled or voided gives its uses back
--     (they are recorded as used before payment);
--   * a bank reversal gives nothing back.
--
-- discount_sync_venue_returns works the answer out again from the order each
-- time, so running it twice, or refunding twice, returns a use once. It locks
-- the uses of the whole table (session) first, always in the same order: two
-- changes at once end on the same answer, and one that touches several rounds
-- never waits in a circle with the refund of the bill that paid them.
--
-- No data change here: an older order is brought up to date the next time it
-- changes.
--
-- Invariant I-5022-VENUE-USE-RETURNS | issue #5022 | a venue order's discount uses come back exactly once: all of them on a full refund or a cancellation, an item's units when that item is refunded or voided, none on a part refund by amount or a bank reversal.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION pg_temp.issue_5022_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_count integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
BEGIN
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'issue_5022 patch precondition failed for %: found % (expected 1)', p_sig, v_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

CREATE INDEX IF NOT EXISTS du_checkout_ref_idx ON public.discount_uses (checkout_ref_id);

-- ===========================================================================
-- 1. The one place a table order's uses are given back.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.discount_sync_venue_returns(p_order_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.venue_orders%ROWTYPE;
  v_all boolean;
  v_count integer;
BEGIN
  IF p_order_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.discount_uses u
    WHERE u.checkout_kind = 'venue_order' AND u.checkout_ref_id = p_order_id AND u.status = 'consumed') THEN
    RETURN 0;
  END IF;
  PERFORM 1 FROM public.discount_uses u
  JOIN public.venue_orders o ON o.id = u.checkout_ref_id
  WHERE u.checkout_kind = 'venue_order' AND u.status = 'consumed'
    AND o.session_id = (SELECT x.session_id FROM public.venue_orders x WHERE x.id = p_order_id)
  ORDER BY u.id
  FOR UPDATE OF u;
  -- Read after the lock, so it sees what the change before this one did.
  SELECT * INTO v_order FROM public.venue_orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  v_all := v_order.fulfillment_status = 'cancelled'
    OR v_order.payment_status IN ('cancelled', 'refunded')
    OR EXISTS (SELECT 1 FROM public.venue_till_lines l
               JOIN public.venue_till_sales s ON s.id = l.sale_id
               WHERE l.venue_order_id = v_order.id AND l.state <> 'voided' AND s.state = 'refunded')
    OR EXISTS (SELECT 1 FROM public.venue_orders b
               WHERE b.session_id = v_order.session_id
                 AND b.id::text = v_order.metadata->>'settled_by_venue_order_id'
                 AND b.payment_status = 'refunded');

  -- Cancelled before any payment: a use recorded at order time never happened.
  IF v_all AND v_order.confirmed_at IS NULL AND v_order.payment_status IN ('pending', 'failed', 'cancelled') THEN
    UPDATE public.discount_uses u
    SET status = 'released', released_at = now(), consumed_at = NULL, returned_units = 0, returned_at = NULL
    WHERE u.checkout_kind = 'venue_order' AND u.checkout_ref_id = v_order.id
      AND u.status = 'consumed' AND u.channel = 'staff';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END IF;

  -- Each line the order was placed with, and whether it is gone: the line and
  -- every line it was swapped for are voided, and no refund for one of them
  -- failed for good (the guest was not given the money back).
  WITH RECURSIVE failed AS (
    SELECT x.item_id FROM public.source_refunds sr
    JOIN LATERAL jsonb_each(COALESCE(v_order.metadata->'sold_out_resolutions', '{}'::jsonb)) s
      ON s.value->>'refundId' = sr.id::text AND s.value->>'resolution' = 'refund'
    CROSS JOIN LATERAL jsonb_array_elements_text(s.value->'orderItemIds') x(item_id)
    WHERE sr.source_type = 'venue_menu_order' AND sr.source_id = v_order.id
      AND sr.buyer_state IN ('failed_terminal', 'cancelled_no_refund_due')
  ), chain AS (
    SELECT i.line_no, i.id, i.prep_state FROM public.venue_order_items i
    WHERE i.venue_order_id = v_order.id AND i.swapped_from_item_id IS NULL
    UNION ALL
    SELECT c.line_no, i.id, i.prep_state FROM chain c
    JOIN public.venue_order_items i ON i.swapped_from_item_id = c.id AND i.venue_order_id = v_order.id
  ), gone AS (
    SELECT line_no::text AS ref FROM chain GROUP BY line_no
    HAVING bool_and(prep_state = 'voided') AND NOT bool_or(id::text IN (SELECT f.item_id FROM failed f))
  ), back AS (
    SELECT d.discount_id, sum(d.units)::integer AS units
    FROM public.order_discount_lines d
    JOIN gone g ON g.ref = ltrim(d.line_ref, '0')
    WHERE d.order_kind = 'venue_order' AND d.order_id = v_order.id
    GROUP BY d.discount_id
  ), target AS (
    SELECT u.id, CASE WHEN v_all THEN u.units ELSE LEAST(u.units, COALESCE(b.units, 0)) END AS returned
    FROM public.discount_uses u
    LEFT JOIN back b ON b.discount_id = u.discount_id
    WHERE u.checkout_kind = 'venue_order' AND u.checkout_ref_id = v_order.id AND u.status = 'consumed'
  )
  UPDATE public.discount_uses u
  SET returned_units = t.returned,
      returned_at = CASE WHEN u.units > 0 AND t.returned = u.units THEN COALESCE(u.returned_at, now()) END
  FROM target t
  WHERE u.id = t.id AND u.returned_units IS DISTINCT FROM t.returned;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;
COMMENT ON FUNCTION public.discount_sync_venue_returns(uuid) IS
  '#5022: gives a venue order''s discount uses back from what happened to the order; safe to run any number '
  'of times. Internal (service role and triggers).';
REVOKE ALL ON FUNCTION public.discount_sync_venue_returns(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discount_sync_venue_returns(uuid) TO service_role;

-- ===========================================================================
-- 2. What runs it: the order, its items, the Till check it was on, and a
--    refund for one of its items.
-- ===========================================================================
-- A refund reaches the order as payment_status 'refunded' (once everything is
-- back) and a Till refund reaches the check as state 'refunded' the same way,
-- so those two changes are the refund triggers.
CREATE OR REPLACE FUNCTION public.discount_sync_venue_returns_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'venue_orders' THEN
    PERFORM public.discount_sync_venue_returns(NEW.id);
    -- A tab's bill: the rounds it paid for follow it.
    IF NEW.metadata->>'tab_settlement' = 'true' AND NEW.payment_status IS DISTINCT FROM OLD.payment_status THEN
      FOR v_id IN
        SELECT o.id FROM public.venue_orders o
        WHERE o.session_id = NEW.session_id AND o.metadata->>'settled_by_venue_order_id' = NEW.id::text
        ORDER BY o.id
      LOOP
        PERFORM public.discount_sync_venue_returns(v_id);
      END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'venue_order_items' THEN
    PERFORM public.discount_sync_venue_returns(NEW.venue_order_id);
  ELSIF TG_TABLE_NAME = 'source_refunds' THEN
    PERFORM public.discount_sync_venue_returns(NEW.source_id);
  ELSE
    FOR v_id IN
      SELECT l.venue_order_id FROM public.venue_till_lines l
      WHERE l.sale_id = NEW.id AND l.venue_order_id IS NOT NULL ORDER BY l.venue_order_id
    LOOP
      PERFORM public.discount_sync_venue_returns(v_id);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.discount_sync_venue_returns_trigger() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_5022_venue_order_use_return ON public.venue_orders;
CREATE TRIGGER issue_5022_venue_order_use_return
AFTER UPDATE OF payment_status, fulfillment_status ON public.venue_orders
FOR EACH ROW
WHEN ((NEW.payment_status IS DISTINCT FROM OLD.payment_status
       AND (NEW.payment_status IN ('refunded', 'cancelled') OR OLD.payment_status IN ('refunded', 'cancelled')))
   OR (NEW.fulfillment_status IS DISTINCT FROM OLD.fulfillment_status
       AND (NEW.fulfillment_status = 'cancelled' OR OLD.fulfillment_status = 'cancelled')))
EXECUTE FUNCTION public.discount_sync_venue_returns_trigger();

DROP TRIGGER IF EXISTS issue_5022_venue_item_use_return ON public.venue_order_items;
CREATE TRIGGER issue_5022_venue_item_use_return
AFTER UPDATE OF prep_state ON public.venue_order_items
FOR EACH ROW
WHEN (NEW.prep_state IS DISTINCT FROM OLD.prep_state AND 'voided' IN (NEW.prep_state, OLD.prep_state))
EXECUTE FUNCTION public.discount_sync_venue_returns_trigger();

DROP TRIGGER IF EXISTS issue_5022_till_sale_use_return ON public.venue_till_sales;
CREATE TRIGGER issue_5022_till_sale_use_return
AFTER UPDATE OF state ON public.venue_till_sales
FOR EACH ROW
WHEN (NEW.state IS DISTINCT FROM OLD.state AND 'refunded' IN (NEW.state, OLD.state))
EXECUTE FUNCTION public.discount_sync_venue_returns_trigger();

-- A refund that failed for good, or one that is tried again after that.
DROP TRIGGER IF EXISTS issue_5022_source_refund_use_return ON public.source_refunds;
CREATE TRIGGER issue_5022_source_refund_use_return
AFTER UPDATE OF buyer_state ON public.source_refunds
FOR EACH ROW
WHEN (NEW.source_type = 'venue_menu_order'
  AND (NEW.buyer_state IN ('failed_terminal', 'cancelled_no_refund_due'))
      IS DISTINCT FROM (OLD.buyer_state IN ('failed_terminal', 'cancelled_no_refund_due')))
EXECUTE FUNCTION public.discount_sync_venue_returns_trigger();

-- ===========================================================================
-- 3. A failed or cancelled unpaid order also releases uses recorded before
--    payment (staff orders).
-- ===========================================================================
SELECT pg_temp.issue_5022_patch(
  'public.issue_3872_discount_use_transition()'::regprocedure,
  $old$      UPDATE public.discount_uses SET status='released',released_at=now()
      WHERE checkout_kind='venue_order' AND checkout_ref_id=NEW.id AND status='reserved';$old$,
  $new$      UPDATE public.discount_uses SET status='released',released_at=now(),
        consumed_at=NULL,returned_units=0,returned_at=NULL
      WHERE checkout_kind='venue_order' AND checkout_ref_id=NEW.id
        AND (status='reserved'
          -- #5022: a staff order never paid gives back what it recorded.
          OR (status='consumed' AND channel='staff' AND TG_OP='UPDATE'
              AND OLD.payment_status='pending' AND NEW.confirmed_at IS NULL));$new$
);

DROP FUNCTION pg_temp.issue_5022_patch(regprocedure, text, text);

COMMIT;

-- Reverse (local use only): drop the four triggers and the two functions and
-- the index, and apply the patch above with old and new swapped. No data changes.
