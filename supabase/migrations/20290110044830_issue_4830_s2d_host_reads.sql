-- issue #4830 slice 2, pass 3: the Host reads the screens still lacked.
-- Read-only (no table, no column, no data change). Every read checks the same
-- rank as the #4830 reads before it and is granted to authenticated only.
--   1. issue_4830_free_plan: the ONE owner of D-2 (which free tickets a refund
--      cancels). issue_4830_reconcile_free now applies this plan, and the new
--      issue_4830_refund_free_preview reads it for the refund sheet's Kept /
--      Cancelled rows, so the preview can never drift from the refund.
--   2. issue_4830_refund_free_preview(order, lines): per free line, how many
--      are kept, cancelled, and kept because already scanned (payments rank,
--      as refund_preview).
--   3. issue_4830_event_free_tickets(event): per order free line, valid free
--      tickets and those outside capacity (Guests tag, CSV, order detail).
--   4. issue_4830_offer_free_issued + issue_4830_event_offer_usage(event):
--      "N of M free tickets given" per offer; issue_4830_offer_free_used now
--      adds holds to the same issued count.
--   5. issue_4830_door_refund_quote(order, lines): the door refund amount from
--      issue_3872_refund_server_lines (the online refund's line owner), never
--      a device multiplication.
--   6. admin_get_order re-emitted unchanged except one key per line item,
--      free_with_line_item_id, for the admin's read-only free line.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. D-2 plan (one owner).
-- p_paid_refund: {"<paid order_line_item_id>": qty} a refund is about to take.
-- A refund voids only valid paid tickets, so the planned void is clamped to
-- the line's valid paid tickets, exactly as the refund commit does.
-- ---------------------------------------------------------------------------
-- MINGLA-INVARIANT: I-FREE-PLAN-ONE-OWNER | issue #4830 | issue_4830_reconcile_free and issue_4830_refund_free_preview both read issue_4830_free_plan; gate: issue_4830_host_reads.implementor.pg17.test.sql H2-H4.
CREATE OR REPLACE FUNCTION public.issue_4830_free_plan(p_order_id uuid, p_paid_refund jsonb DEFAULT '{}'::jsonb)
RETURNS TABLE (free_line_id uuid, paid_line_id uuid, have_qty integer, allowed_qty integer,
               cancel_ticket_ids uuid[], scanned_kept_qty integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  fl record;
  v_kept integer;
  v_valid integer;
  v_refund integer;
  v_excess integer;
BEGIN
  FOR fl IN
    SELECT f.id, f.free_with_line_item_id AS parent, d.buy_qty, d.get_qty
      FROM public.order_line_items f
      JOIN public.brand_discounts d ON d.id = f.offer_discount_id
     WHERE f.order_id = p_order_id AND f.free_with_line_item_id IS NOT NULL
     ORDER BY f.id
  LOOP
    SELECT count(*)::integer, count(*) FILTER (WHERE status = 'valid')::integer
      INTO v_kept, v_valid
      FROM public.tickets
     WHERE order_line_item_id = fl.parent AND status IN ('valid','used','transferred');
    v_refund := COALESCE(NULLIF(p_paid_refund->>(fl.parent::text), '')::integer, 0);
    v_kept := v_kept - LEAST(GREATEST(v_refund, 0), v_valid);
    free_line_id := fl.id;
    paid_line_id := fl.parent;
    allowed_qty := (v_kept / fl.buy_qty) * fl.get_qty;
    SELECT count(*)::integer INTO have_qty FROM public.tickets
     WHERE order_line_item_id = fl.id AND status IN ('valid','used','transferred');
    v_excess := GREATEST(have_qty - allowed_qty, 0);
    -- Unscanned, untransferred first; a scanned (used) ticket is never cancelled.
    cancel_ticket_ids := ARRAY(
      SELECT x.id FROM public.tickets x
       WHERE x.order_line_item_id = fl.id AND x.status = 'valid'
       ORDER BY (x.transfer_state <> 'none'), x.created_at DESC, x.id DESC
       LIMIT v_excess);
    scanned_kept_qty := v_excess - cardinality(cancel_ticket_ids);
    RETURN NEXT;
  END LOOP;
END;
$function$;

-- MINGLA-INVARIANT: I-FREE-NEVER-EXCEEDS-EARNED | issue #4830 | After any refund or cancellation the valid free tickets on a free line never exceed floor(kept paid / buy) x get; issue_4830_reconcile_free applies issue_4830_free_plan (never a scanned ticket) from the tickets status trigger.
CREATE OR REPLACE FUNCTION public.issue_4830_reconcile_free(p_order_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  p record;
  v_void integer;
  v_total integer := 0;
  v_over jsonb := '{}'::jsonb;
BEGIN
  PERFORM 1 FROM public.order_line_items f
   WHERE f.order_id = p_order_id AND f.free_with_line_item_id IS NOT NULL
   ORDER BY f.id
     FOR UPDATE OF f;
  FOR p IN SELECT * FROM public.issue_4830_free_plan(p_order_id, '{}'::jsonb) LOOP
    CONTINUE WHEN p.have_qty <= p.allowed_qty;
    UPDATE public.tickets t SET status = 'void'
     WHERE t.id = ANY (p.cancel_ticket_ids) AND t.status = 'valid';
    GET DIAGNOSTICS v_void = ROW_COUNT;
    v_total := v_total + v_void;
    IF v_void < p.have_qty - p.allowed_qty THEN
      v_over := v_over || jsonb_build_object(p.free_line_id::text, p.have_qty - p.allowed_qty - v_void);
    END IF;
  END LOOP;
  IF v_over <> '{}'::jsonb THEN
    UPDATE public.orders
       SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('free_over_earned',
             COALESCE(metadata->'free_over_earned', '{}'::jsonb) || v_over),
           updated_at = now()
     WHERE id = p_order_id;
  END IF;
  RETURN v_total;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 2. Refund sheet preview of D-2 (payments rank, as refund_preview).
-- p_lines: the same [{order_line_item_id, quantity}] refund_preview takes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4830_refund_free_preview(p_order_id uuid, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_brand_id uuid;
  v_refund jsonb;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;
  SELECT brand_id INTO v_brand_id FROM public.events WHERE id = v_order.event_id;
  IF NOT public.biz_can_manage_payments_for_brand(v_brand_id, auth.uid()) THEN
    RAISE EXCEPTION 'permission_denied' USING ERRCODE = '42501';
  END IF;
  -- The refund's own line owner: refuses a free line (free_line_not_refundable).
  SELECT COALESCE(jsonb_object_agg(l->>'order_line_item_id', (l->>'quantity')::int), '{}'::jsonb)
    INTO v_refund
    FROM jsonb_array_elements(public.issue_3872_refund_server_lines(p_order_id, p_lines)) l;
  RETURN jsonb_build_object('order_id', p_order_id, 'free_lines', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'order_line_item_id', p.free_line_id,
             'paid_order_line_item_id', p.paid_line_id,
             'quantity', p.have_qty,
             'cancelled', cardinality(p.cancel_ticket_ids),
             'scanned_kept', p.scanned_kept_qty,
             'kept', p.have_qty - cardinality(p.cancel_ticket_ids))
           ORDER BY p.free_line_id)
      FROM public.issue_4830_free_plan(p_order_id, v_refund) p), '[]'::jsonb));
END;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Free tickets per order line, with those outside capacity (order managers).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4830_event_free_tickets(p_event_id uuid)
RETURNS TABLE (order_id uuid, order_line_item_id uuid, free_qty integer, outside_capacity_qty integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.biz_can_manage_orders_for_event(p_event_id, auth.uid()) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT f.order_id, f.id,
         count(tk.id)::integer,
         count(tk.id) FILTER (WHERE tk.outside_capacity)::integer
    FROM public.order_line_items f
    JOIN public.orders o ON o.id = f.order_id AND o.event_id = p_event_id
    LEFT JOIN public.tickets tk
      ON tk.order_line_item_id = f.id AND tk.status IN ('valid','used','transferred')
   WHERE f.free_with_line_item_id IS NOT NULL
   GROUP BY f.order_id, f.id;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Free tickets an offer has given; the cap check adds live holds to it.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4830_offer_free_issued(p_discount_id uuid)
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT count(*)::integer
    FROM public.tickets tk
    JOIN public.order_line_items l ON l.id = tk.order_line_item_id
   WHERE l.offer_discount_id = p_discount_id
     AND tk.status IN ('valid','used','transferred');
$function$;

CREATE OR REPLACE FUNCTION public.issue_4830_offer_free_used(p_discount_id uuid, p_exclude_session_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.issue_4830_offer_free_issued(p_discount_id)
       + COALESCE((SELECT SUM(i.quantity)::integer
            FROM public.ticket_checkout_session_items i
            JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
           WHERE i.offer_discount_id = p_discount_id
             AND s.expires_at > now() AND s.order_id IS NULL AND s.revoked_at IS NULL
             AND s.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect')
             AND (p_exclude_session_id IS NULL OR s.id <> p_exclude_session_id)), 0)
       + public.issue_4830_door_tap_held(p_discount_id);
$function$;

CREATE OR REPLACE FUNCTION public.issue_4830_event_offer_usage(p_event_id uuid)
RETURNS TABLE (ticket_type_id uuid, discount_id uuid, offer_name text, starts_at timestamptz,
               ends_at timestamptz, free_given integer, free_total_cap integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.biz_can_manage_orders_for_event(p_event_id, auth.uid()) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT tt.id, d.id, d.name, d.starts_at, d.ends_at,
         public.issue_4830_offer_free_issued(d.id), d.free_total_cap
    FROM public.ticket_types tt
    JOIN public.events e ON e.id = tt.event_id
    JOIN public.brand_discount_targets t
      ON t.target_kind = 'ticket_type' AND t.target_id = tt.id
    JOIN public.brand_discounts d
      ON d.id = t.discount_id AND d.brand_id = e.brand_id
   WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL
     AND d.kind = 'buy_x_get_y' AND d.deleted_at IS NULL
   ORDER BY tt.id, d.starts_at DESC, d.id;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 5. Door refund amount (door managers, as biz_door_sale_refund).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4830_door_refund_quote(p_order_id uuid, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_lines jsonb;
  v_amount bigint;
  v_remaining bigint;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id AND source = 'door_sale';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'door_sale_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.issue_4063_can_manage_door_sale(v_order.event_id, auth.uid()) THEN
    RAISE EXCEPTION 'door_access_denied' USING ERRCODE = '42501';
  END IF;
  v_lines := public.issue_3872_refund_server_lines(p_order_id, p_lines);
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_lines) l
    LEFT JOIN public.order_line_items oli
      ON oli.id::text = l->>'order_line_item_id' AND oli.order_id = p_order_id
     WHERE oli.id IS NULL OR (l->>'quantity')::int <= 0 OR (l->>'quantity')::int > oli.quantity
  ) THEN
    RAISE EXCEPTION 'door_refund_amount_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(SUM((l->>'amount_cents')::bigint), 0) INTO v_amount
    FROM jsonb_array_elements(v_lines) l;
  v_remaining := COALESCE(v_order.buyer_total_cents, v_order.total_cents)
    - COALESCE(v_order.refunded_amount_cents, 0);
  RETURN jsonb_build_object(
    'order_id', p_order_id,
    'currency', v_order.currency,
    'lines', v_lines,
    'amount_cents', v_amount,
    'remaining_cents', v_remaining,
    'within_remaining', v_amount > 0 AND v_amount <= v_remaining);
END;
$function$;

DO $grants$
BEGIN
  REVOKE ALL ON FUNCTION public.issue_4830_free_plan(uuid,jsonb) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.issue_4830_free_plan(uuid,jsonb) TO service_role;
  REVOKE ALL ON FUNCTION public.issue_4830_offer_free_issued(uuid) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.issue_4830_offer_free_issued(uuid) TO service_role;
  REVOKE ALL ON FUNCTION public.issue_4830_refund_free_preview(uuid,jsonb) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.issue_4830_refund_free_preview(uuid,jsonb) TO authenticated, service_role;
  REVOKE ALL ON FUNCTION public.issue_4830_event_free_tickets(uuid) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.issue_4830_event_free_tickets(uuid) TO authenticated, service_role;
  REVOKE ALL ON FUNCTION public.issue_4830_event_offer_usage(uuid) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.issue_4830_event_offer_usage(uuid) TO authenticated, service_role;
  REVOKE ALL ON FUNCTION public.issue_4830_door_refund_quote(uuid,jsonb) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.issue_4830_door_refund_quote(uuid,jsonb) TO authenticated, service_role;
END;
$grants$;

COMMENT ON FUNCTION public.issue_4830_refund_free_preview(uuid,jsonb) IS
  'Issue #4830: per free line, the D-2 outcome a refund of p_lines would have (kept, cancelled, kept because scanned). Reads issue_4830_free_plan, the plan the refund applies. Payments rank.';
COMMENT ON FUNCTION public.issue_4830_event_free_tickets(uuid) IS
  'Issue #4830: per order free line, valid free tickets and those outside capacity. Order managers only.';
COMMENT ON FUNCTION public.issue_4830_event_offer_usage(uuid) IS
  'Issue #4830: per ticket type, each Buy X get Y offer with the free tickets it has given and its total cap. Order managers only.';
COMMENT ON FUNCTION public.issue_4830_door_refund_quote(uuid,jsonb) IS
  'Issue #4830: the door refund amount for p_lines from issue_3872_refund_server_lines; free lines refused. Door managers only.';

-- ---------------------------------------------------------------------------
-- 6. Admin order detail: the free line is marked (re-emitted from
-- 20271216043872 with one added key; the admin guard stays first).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE v_order jsonb; v_event_id uuid; v_out jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  SELECT to_jsonb(o) INTO v_order FROM public.orders o WHERE o.id = p_order_id;
  IF v_order IS NULL THEN RAISE EXCEPTION 'not_found'; END IF;
  v_event_id := NULLIF(v_order->>'event_id','')::uuid;
  v_out := jsonb_build_object(
    'order', v_order,
    'event', (SELECT jsonb_build_object('id', e.id, 'title', e.title, 'event_type', e.event_type,
                'city', e.city, 'status', e.status, 'visibility', e.visibility)
              FROM public.events e WHERE e.id = v_event_id),
    'brand', (SELECT jsonb_build_object('id', b.id, 'name', b.name, 'slug', b.slug)
              FROM public.events e JOIN public.brands b ON b.id = e.brand_id
              WHERE e.id = v_event_id),
    'line_items', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
                'order_line_item_id', li.id,
                'ticket_type_name', tt.name, 'quantity', li.quantity,
                'unit_price_cents', li.unit_price_cents, 'total_cents', li.total_cents,
                'list_unit_price_cents', COALESCE(li.list_unit_price_cents,li.unit_price_cents),
                'discount_cents', COALESCE(li.discount_cents,0),
                -- #4830: the offer's free line names the paid line it came with.
                'free_with_line_item_id', li.free_with_line_item_id,
                'refunded_quantity', (
                  SELECT COALESCE(SUM(rli.quantity), 0)
                  FROM public.refund_line_items rli
                  JOIN public.refunds r ON r.id = rli.refund_id
                  WHERE rli.order_line_item_id = li.id
                    AND r.status IN ('pending', 'succeeded')))
              ORDER BY li.id)
       FROM public.order_line_items li
       LEFT JOIN public.ticket_types tt ON tt.id = li.ticket_type_id
       WHERE li.order_id = p_order_id), '[]'::jsonb),
    'discount_lines', COALESCE(
      (SELECT jsonb_agg(to_jsonb(dl) ORDER BY dl.applied_seq,dl.id)
       FROM public.order_discount_lines dl
       WHERE dl.order_kind='ticket' AND dl.order_id=p_order_id), '[]'::jsonb),
    'installments', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
                'ordinal', oi.ordinal, 'amount_cents', oi.amount_cents, 'currency', oi.currency,
                'due_at', oi.due_at, 'status', oi.status, 'collected_at', oi.collected_at,
                'failed_at', oi.failed_at, 'failure_reason', oi.failure_reason)
              ORDER BY oi.ordinal)
       FROM public.order_installments oi WHERE oi.order_id = p_order_id), '[]'::jsonb),
    'refunds', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
                'id', r.id, 'amount_cents', r.amount_cents, 'currency', r.currency,
                'status', r.status, 'reason', r.reason, 'stripe_refund_id', r.stripe_refund_id,
                'created_at', r.created_at, 'processed_at', r.processed_at)
              ORDER BY r.created_at DESC)
       FROM public.refunds r WHERE r.order_id = p_order_id), '[]'::jsonb),
    'partner_split', (SELECT jsonb_build_object(
                'mingla_fee_cents', ps.mingla_fee_cents, 'partner_share_cents', ps.partner_share_cents,
                'transfer_currency', ps.transfer_currency, 'status', ps.status)
              FROM public.partner_splits ps WHERE ps.order_id = p_order_id
              ORDER BY ps.created_at DESC LIMIT 1));
  RETURN v_out;
END; $fn$;
REVOKE EXECUTE ON FUNCTION public.admin_get_order(uuid) FROM anon,PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_order(uuid) TO authenticated;

COMMIT;
