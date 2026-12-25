-- Issue #5022: several orders for an item that is running out never block each
-- other.
--
-- An order's lines and its stock are written in one step (20290401080000), and
-- every line holds a shared key lock on its menu_items row, from the foreign
-- key. issue_4490_stock_take read the row again FOR UPDATE when too little was
-- left, and that read waits for every other order's shared key lock: two
-- orders at that point waited for each other and one was stopped with an error
-- instead of being told the item is sold out. FOR NO KEY UPDATE is the lock an
-- UPDATE of the count takes. It still makes every other change of the count
-- wait, and a delete or a new id of the item too, but not the shared key locks.
--
-- Nothing else changes: the function is the latest one with that one word group
-- replaced, and its grants stay.
--
-- Invariant I-5022-STOCK-ORDERS-NEVER-DEADLOCK | issue #5022 | orders and payments taking the same item at once are each served or told it is sold out; none is stopped by a deadlock.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.issue_4490_stock_take(p_order_ids uuid[], p_mode text, p_only_item_id uuid DEFAULT NULL::uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  r record;
  v_count integer;
  v_left integer;
  v_short uuid[] := '{}'::uuid[];
BEGIN
  IF p_mode NOT IN ('send', 'paid') THEN
    RAISE EXCEPTION 'stock_invalid' USING ERRCODE = '22023';
  END IF;
  FOR r IN
    SELECT i.id, i.menu_item_id, i.quantity, i.item_name_at_order
    FROM public.venue_order_items i
    WHERE i.venue_order_id = ANY (COALESCE(p_order_ids, '{}'::uuid[]))
      AND i.prep_state <> 'voided' AND i.stock_taken IS NULL
      AND (p_only_item_id IS NULL OR i.id = p_only_item_id)
    ORDER BY i.menu_item_id, i.id
  LOOP
    SELECT mi.stock_count INTO v_count FROM public.menu_items mi WHERE mi.id = r.menu_item_id;
    CONTINUE WHEN v_count IS NULL;
    PERFORM set_config('mingla.issue_4490_stock', r.menu_item_id::text, true);
    UPDATE public.menu_items
    SET stock_count = stock_count - r.quantity,
        stock_out_at = CASE WHEN stock_count - r.quantity = 0 THEN now() ELSE stock_out_at END
    WHERE id = r.menu_item_id AND stock_count IS NOT NULL AND stock_count >= r.quantity;
    IF FOUND THEN
      PERFORM set_config('mingla.issue_4490_stock', '', true);
      UPDATE public.venue_order_items SET stock_taken = r.quantity WHERE id = r.id;
      CONTINUE;
    END IF;
    -- Too little (or tracking stopped a moment ago): read again, locked.
    SELECT mi.stock_count INTO v_left FROM public.menu_items mi WHERE mi.id = r.menu_item_id FOR NO KEY UPDATE;
    IF v_left IS NULL THEN
      PERFORM set_config('mingla.issue_4490_stock', '', true);
      CONTINUE;
    END IF;
    IF v_left >= r.quantity THEN
      -- Restocked between the two reads: take it now.
      UPDATE public.menu_items
      SET stock_count = stock_count - r.quantity,
          stock_out_at = CASE WHEN stock_count - r.quantity = 0 THEN now() ELSE stock_out_at END
      WHERE id = r.menu_item_id;
      PERFORM set_config('mingla.issue_4490_stock', '', true);
      UPDATE public.venue_order_items SET stock_taken = r.quantity WHERE id = r.id;
      CONTINUE;
    END IF;
    IF p_mode = 'send' THEN
      PERFORM set_config('mingla.issue_4490_stock', '', true);
      RAISE EXCEPTION 'item_sold_out' USING ERRCODE = 'PT409',
        DETAIL = jsonb_build_object('itemName', r.item_name_at_order, 'left', v_left,
                                    'menuItemId', r.menu_item_id)::text;
    END IF;
    UPDATE public.menu_items
    SET stock_count = 0, stock_out_at = COALESCE(CASE WHEN stock_count = 0 THEN stock_out_at END, now())
    WHERE id = r.menu_item_id;
    PERFORM set_config('mingla.issue_4490_stock', '', true);
    UPDATE public.venue_order_items SET stock_taken = v_left, sold_out_at = now() WHERE id = r.id;
    v_short := v_short || r.id;
  END LOOP;
  RETURN v_short;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4490_stock_take(uuid[], text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4490_stock_take(uuid[], text, uuid) TO service_role;

COMMIT;
