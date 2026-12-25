-- Issue #5022, step 1b (D1): a table order refund returns what was paid for
-- that item.
--
-- Each venue_order_items row carries its own saving (discount_cents), so what
-- the guest paid for a line is its price less that saving.
--   * A refund of a sold-out line returns what was paid for the line.
--   * A swap returns paid - new price, never below zero, and the new line's
--     saving is new price - paid, never below zero: the new line always says
--     what was really paid for it.
--   * The service charge follows on a running total, so it never drifts and a
--     refund of every line ends exactly on items plus service charge.
--   * Voiding a line of an unpaid check takes that line's own saving off the
--     round, not the whole saving onto the lines that stay.
-- An order whose line savings do not add up to the order's saving keeps the
-- proportional rule it has today, for its whole life
-- (issue_5022_venue_savings_by_line decides, on the lines the order was
-- placed with, so an earlier refund or swap never changes the answer).
--
-- The staff preview and the refund use the same helpers. The staff read gains
-- paidMinor and swapBackMinor per line (additive). An order with no discount
-- gives exactly the amounts it gave before.
--
-- issue_4490_sold_out_refund_for_basis keeps its arithmetic: the running total
-- lives there. For a by-line order its callers pass no list price, because the
-- basis is already money paid.
--
-- Invariant I-5022-LINE-REFUND-IS-LINE-PAID | issue #5022 | on a venue order whose line savings add up to its discount, a sold-out line refund returns line price less line saving plus its service charge share; a swap returns max(0, paid - new) and the new line's saving is max(0, new - paid); all line refunds together never pass items plus service charge.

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

-- ===========================================================================
-- 1. Do this order's line savings add up to its discount?
-- ===========================================================================
-- Counted on the lines the order was priced with: a swapped-in line is left
-- out and the sold-out line it replaced still counts; a line voided before
-- payment is out, because the round was priced again without it.
CREATE OR REPLACE FUNCTION public.issue_5022_venue_savings_by_line(p_order_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE((
    SELECT bool_and(i.discount_cents <= i.line_total_cents)
       AND sum(i.discount_cents) = COALESCE(o.discount_cents, 0)
       AND sum(i.line_total_cents::bigint - i.discount_cents) = o.subtotal_cents
    FROM public.venue_orders o
    JOIN public.venue_order_items i ON i.venue_order_id = o.id
    WHERE o.id = p_order_id
      AND i.swapped_from_item_id IS NULL
      AND (i.prep_state <> 'voided' OR i.sold_out_resolution IS NOT NULL)
    GROUP BY o.id, o.discount_cents, o.subtotal_cents), false);
$function$;
COMMENT ON FUNCTION public.issue_5022_venue_savings_by_line(uuid) IS
  '#5022: true when the savings kept on a venue order''s lines add up to the order''s discount, so each '
  'line knows what was paid for it. False keeps the proportional rule. Internal (service role).';
REVOKE ALL ON FUNCTION public.issue_5022_venue_savings_by_line(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_venue_savings_by_line(uuid) TO service_role;

-- What a line's basis gives back, on top of the basis already returned, with
-- its service charge share. One helper for the refund, the swap and the staff
-- preview. By line, it never passes what is left of items plus service charge
-- after the sold-out refunds the order already has (they may have been made
-- under the proportional rule).
CREATE OR REPLACE FUNCTION public.issue_5022_sold_out_give_back(
  p_order_id uuid, p_by_line boolean, p_basis_done bigint, p_basis bigint)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE WHEN p_by_line THEN LEAST(x.back, GREATEST(o.subtotal_cents::bigint + o.service_charge_cents - COALESCE((
      SELECT sum(i.sold_out_refund_minor) FROM public.venue_order_items i
      WHERE i.venue_order_id = o.id AND i.sold_out_resolution IS NOT NULL), 0), 0))::bigint
    ELSE x.back END
  FROM public.venue_orders o
  CROSS JOIN LATERAL (
    SELECT public.issue_4490_sold_out_refund_for_basis(
             CASE WHEN p_by_line THEN NULL ELSE o.list_subtotal_cents END::bigint, o.subtotal_cents,
             o.service_charge_cents, p_basis_done + p_basis)
         - public.issue_4490_sold_out_refund_for_basis(
             CASE WHEN p_by_line THEN NULL ELSE o.list_subtotal_cents END::bigint, o.subtotal_cents,
             o.service_charge_cents, p_basis_done) AS back) x
  WHERE o.id = p_order_id;
$function$;
COMMENT ON FUNCTION public.issue_5022_sold_out_give_back(uuid, boolean, bigint, bigint) IS
  '#5022: what a sold-out refund or swap gives back for a line''s basis, service charge share included. '
  'Internal (service role).';
REVOKE ALL ON FUNCTION public.issue_5022_sold_out_give_back(uuid, boolean, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_sold_out_give_back(uuid, boolean, bigint, bigint) TO service_role;

COMMENT ON FUNCTION public.issue_4490_sold_out_refund_for_basis(bigint, bigint, bigint, bigint) IS
  'What a sold-out resolution gives back for a running basis, service charge share included (half up). '
  '#5022: for an order whose lines carry their own savings the basis is money paid and p_list_subtotal is '
  'NULL; otherwise the basis is list price and the order''s discount shrinks it pro rata.';

-- ===========================================================================
-- 2. The basis already returned on an order.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.issue_4490_sold_out_basis_done(p_order_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH mode AS (SELECT public.issue_5022_venue_savings_by_line(p_order_id) AS by_line)
  SELECT COALESCE(sum(CASE i.sold_out_resolution
      WHEN 'refund' THEN i.line_total_cents::bigint - CASE WHEN m.by_line THEN i.discount_cents ELSE 0 END
      WHEN 'swap' THEN GREATEST(i.line_total_cents::bigint - CASE WHEN m.by_line THEN i.discount_cents ELSE 0 END
        - COALESCE((SELECT s.line_total_cents::bigint - CASE WHEN m.by_line THEN s.discount_cents ELSE 0 END
                    FROM public.venue_order_items s WHERE s.id = i.swapped_to_item_id), 0), 0)
      ELSE 0 END), 0)::bigint
  FROM public.venue_order_items i
  CROSS JOIN mode m
  WHERE i.venue_order_id = p_order_id AND i.sold_out_resolution IS NOT NULL;
$function$;

-- ===========================================================================
-- 3. Resolve a sold-out line.
-- ===========================================================================
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_order_sold_out_resolve(uuid,uuid[],text,uuid,uuid,uuid,text)'::regprocedure,
  $old$  v_step uuid;
BEGIN$old$,
  $new$  v_step uuid;
  v_by_line boolean;
  v_line_paid bigint;
  v_new_total bigint;
  v_new_saving integer := 0;
BEGIN$new$
);
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_order_sold_out_resolve(uuid,uuid[],text,uuid,uuid,uuid,text)'::regprocedure,
  $old$  v_basis_done := public.issue_4490_sold_out_basis_done(v_order.id);$old$,
  $new$  v_basis_done := public.issue_4490_sold_out_basis_done(v_order.id);
  -- #5022: each line knows what was paid for it, unless the line savings do
  -- not add up to the order's (then the order's discount is shared pro rata).
  v_by_line := public.issue_5022_venue_savings_by_line(v_order.id);$new$
);
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_order_sold_out_resolve(uuid,uuid[],text,uuid,uuid,uuid,text)'::regprocedure,
  $old$    v_names := v_names || v_line.item_name_at_order;$old$,
  $new$    v_names := v_names || v_line.item_name_at_order;
    v_line_paid := v_line.line_total_cents::bigint - CASE WHEN v_by_line THEN v_line.discount_cents ELSE 0 END;$new$
);
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_order_sold_out_resolve(uuid,uuid[],text,uuid,uuid,uuid,text)'::regprocedure,
  $old$      v_basis_line := v_line.line_total_cents::bigint - v_swap.price_cents::bigint * v_line.quantity;
    ELSE
      v_basis_line := v_line.line_total_cents::bigint;
    END IF;$old$,
  $new$      -- #5022: paid - new price comes back, never below zero; what the new
      -- line costs beyond what was paid is its own saving.
      v_new_total := v_swap.price_cents::bigint * v_line.quantity;
      v_basis_line := GREATEST(v_line_paid - v_new_total, 0);
      v_new_saving := CASE WHEN v_by_line THEN GREATEST(v_new_total - v_line_paid, 0) ELSE 0 END;
    ELSE
      v_basis_line := v_line_paid;
    END IF;$new$
);
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_order_sold_out_resolve(uuid,uuid[],text,uuid,uuid,uuid,text)'::regprocedure,
  $old$    v_line_back := public.issue_4490_sold_out_refund_for_basis(v_order.list_subtotal_cents, v_order.subtotal_cents,
                     v_order.service_charge_cents, v_basis_done + v_cum + v_basis_line)
                 - public.issue_4490_sold_out_refund_for_basis(v_order.list_subtotal_cents, v_order.subtotal_cents,
                     v_order.service_charge_cents, v_basis_done + v_cum);$old$,
  $new$    v_line_back := public.issue_5022_sold_out_give_back(v_order.id, v_by_line, v_basis_done + v_cum, v_basis_line);$new$
);
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_order_sold_out_resolve(uuid,uuid[],text,uuid,uuid,uuid,text)'::regprocedure,
  $old$        quantity, modifiers_total_cents, line_total_cents, notes, station, swapped_from_item_id)
      VALUES (v_order.id, v_swap.id, v_next_line, v_swap.name, v_swap.price_cents, v_order.currency,
        v_line.quantity, 0, v_swap.price_cents * v_line.quantity, v_line.notes, v_line.station, v_line.id)$old$,
  $new$        quantity, modifiers_total_cents, line_total_cents, discount_cents, notes, station, swapped_from_item_id)
      VALUES (v_order.id, v_swap.id, v_next_line, v_swap.name, v_swap.price_cents, v_order.currency,
        v_line.quantity, 0, v_swap.price_cents * v_line.quantity, v_new_saving, v_line.notes, v_line.station, v_line.id)$new$
);

-- ===========================================================================
-- 4. The staff read: the preview is what the refund returns.
-- ===========================================================================
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_order_sold_out(uuid,uuid)'::regprocedure,
  $old$  v_done bigint;
BEGIN$old$,
  $new$  v_done bigint;
  v_by_line boolean;
BEGIN$new$
);
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_order_sold_out(uuid,uuid)'::regprocedure,
  $old$  v_done := public.issue_4490_sold_out_basis_done(v_order.id);$old$,
  $new$  v_done := public.issue_4490_sold_out_basis_done(v_order.id);
  v_by_line := public.issue_5022_venue_savings_by_line(v_order.id);$new$
);
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_order_sold_out(uuid,uuid)'::regprocedure,
  $old$        'refundPreviewMinor',
          public.issue_4490_sold_out_refund_for_basis(v_order.list_subtotal_cents, v_order.subtotal_cents,
            v_order.service_charge_cents, v_done + i.line_total_cents)
          - public.issue_4490_sold_out_refund_for_basis(v_order.list_subtotal_cents, v_order.subtotal_cents,
            v_order.service_charge_cents, v_done),$old$,
  $new$        'refundPreviewMinor', public.issue_5022_sold_out_give_back(v_order.id, v_by_line, v_done,
          i.line_total_cents::bigint - CASE WHEN v_by_line THEN i.discount_cents ELSE 0 END),
        -- #5022: what was paid for the line before service charge (NULL when
        -- the order's discount is not kept per line), and what a swap to each
        -- item it may be swapped for would give back now.
        'paidMinor', CASE WHEN v_by_line THEN i.line_total_cents - i.discount_cents END,
        'swapBackMinor', CASE WHEN i.sold_out_resolution IS NULL THEN COALESCE((
          SELECT jsonb_object_agg(mi.id::text,
            public.issue_5022_sold_out_give_back(v_order.id, v_by_line, v_done, GREATEST(
              i.line_total_cents::bigint - CASE WHEN v_by_line THEN i.discount_cents ELSE 0 END
              - mi.price_cents::bigint * i.quantity, 0)))
          FROM public.menu_items mi
          JOIN public.menus m ON m.id = mi.menu_id AND m.is_active = true AND m.venue_id = v_order.venue_id
          WHERE mi.brand_id = v_order.brand_id AND mi.price_cents IS NOT NULL AND mi.id <> i.menu_item_id
            AND upper(mi.currency) = v_order.currency
            AND mi.price_cents::bigint * i.quantity <= i.line_total_cents
            AND public.issue_4490_item_station(mi.id, v_order.venue_id) IS NOT DISTINCT FROM i.station
            AND public.issue_4490_menu_item_orderable(mi.is_available, mi.stock_count)), '{}'::jsonb) END,$new$
);

-- ===========================================================================
-- 5. Voiding a line before payment takes that line's own saving off the round.
-- ===========================================================================
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_till_void(uuid,uuid,uuid,uuid,text,boolean,integer)'::regprocedure,
  $old$  v_sc bigint;$old$,
  $new$  v_sc bigint;
  v_by_line boolean := false;$new$
);
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_till_void(uuid,uuid,uuid,uuid,text,boolean,integer)'::regprocedure,
  $old$    UPDATE public.venue_order_items
    SET prep_state = 'voided', voided_at = now(), voided_by_user_id = p_actor, void_reason = v_reason
    WHERE id = v_item.id;$old$,
  $new$    -- #5022: read before the line goes, on the round as it was priced.
    v_by_line := public.issue_5022_venue_savings_by_line(v_order.id);
    UPDATE public.venue_order_items
    SET prep_state = 'voided', voided_at = now(), voided_by_user_id = p_actor, void_reason = v_reason
    WHERE id = v_item.id;$new$
);
SELECT pg_temp.issue_5022_patch(
  'public.issue_4490_till_void(uuid,uuid,uuid,uuid,text,boolean,integer)'::regprocedure,
  $old$        v_disc := LEAST(COALESCE(v_order.discount_cents, 0), v_list);$old$,
  $new$        IF v_by_line THEN
          -- #5022: the lines that stay keep their own savings.
          SELECT COALESCE(sum(i.discount_cents), 0) INTO v_disc
          FROM public.venue_order_items i WHERE i.venue_order_id = v_order.id AND i.prep_state <> 'voided';
        ELSE
          v_disc := LEAST(COALESCE(v_order.discount_cents, 0), v_list);
        END IF;$new$
);

DROP FUNCTION pg_temp.issue_5022_patch(regprocedure, text, text);

COMMIT;

-- Reverse (local use only): apply the five patches above with old and new
-- swapped, re-create issue_4490_sold_out_basis_done from 20281203734490, and
-- drop issue_5022_venue_savings_by_line and issue_5022_sold_out_give_back. No data changes.
