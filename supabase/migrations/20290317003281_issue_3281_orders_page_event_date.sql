-- issue #3281 bundle 5 (refund-all review, finding F-B): the Host order list
-- carries each order's payout anchor, orders.event_date_id.
--
-- Why. business_patch_event_when (20290107003281, step 10.5b) never deletes an
-- occurrence that issue_3285_event_date_hold_reason calls held, and one of its
-- holds is 'live_order': an order whose event_date_id is that date and whose
-- payment_status is pending, paid or partial_refund. The Host decides before
-- any money moves whether "Refund all & change" can finish a schedule save
-- (mingla-business refundAllPlan.ts); without the anchor it could not see
-- this hold, so an order anchored to a removed date (a guest-list booking, a
-- door sale, an order the refund leaves part refunded) failed the save after
-- the buyers were refunded, and a pass that admits any day had to be read as
-- holding every date.
--
-- What. biz_event_orders_page is re-emitted from its #4943 body
-- (20290305204943_issue_4943_host_event_orders_page.sql) with ONE added key in
-- the order object: 'event_date_id', o.event_date_id. Nothing else changes:
-- same signature, STABLE SECURITY DEFINER, search_path, owner, grants
-- (authenticated only), the same brand check and per-table read rules. The
-- column is the order's own row, already readable to every caller who gets
-- the row (a brand team member reading the event's orders).
--
-- Drift guard: md5 of the function's current body (pg_proc.prosrc) must be
-- the #4943 body's, else the migration aborts instead of overwriting a newer
-- definition.
--
-- Order of apply: either order with the Host. A Host build before this reads
-- no new key; the Host after it treats a row without the key as "anchor not
-- read" (its behaviour before this change).
-- Gate: __tests__/issue_4943_host_event_orders_page.implementor.pg17.test.sql
-- (the page equals the row-security read, which now projects the anchor too).

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE v_actual text;
BEGIN
  SELECT md5(p.prosrc) INTO v_actual
    FROM pg_proc p
   WHERE p.oid = 'public.biz_event_orders_page(uuid,integer,timestamptz,uuid)'::regprocedure;
  IF v_actual IS DISTINCT FROM '842e1674862831b671da97562e9a7d5f' THEN
    RAISE EXCEPTION 'issue #3281 orders page anchor drift: biz_event_orders_page body md5 expected 842e1674862831b671da97562e9a7d5f, got %', v_actual;
  END IF;
END;
$drift$;

CREATE OR REPLACE FUNCTION public.biz_event_orders_page(
  p_event_id uuid,
  p_limit integer DEFAULT 200,
  p_before_created_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL
)
RETURNS TABLE (order_row jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_brand uuid;
  v_rank integer;
  v_can_pay boolean;
  v_admin boolean;
  v_link_rank integer := public.biz_role_rank('event_manager');
  v_limit integer;
BEGIN
  IF v_uid IS NULL OR p_event_id IS NULL THEN
    RETURN;
  END IF;

  IF (p_before_created_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'biz_event_orders_page: pass both cursor values or neither'
      USING ERRCODE = '22023';
  END IF;

  v_limit := least(greatest(coalesce(p_limit, 200), 1), 200);

  SELECT e.brand_id INTO v_brand
  FROM public.events e
  WHERE e.id = p_event_id
    AND e.deleted_at IS NULL;

  IF v_brand IS NULL OR NOT public.biz_is_brand_member_for_read(v_brand, v_uid) THEN
    RETURN;
  END IF;

  v_rank := public.biz_brand_effective_rank(v_brand, v_uid);
  v_can_pay := public.biz_can_manage_payments_for_brand(v_brand, v_uid);
  v_admin := public.is_admin_user();

  RETURN QUERY
  SELECT
    jsonb_build_object(
      'id', o.id,
      'event_id', o.event_id,
      'buyer_email', o.buyer_email,
      'buyer_name', o.buyer_name,
      'buyer_phone', o.buyer_phone,
      'buyer_phone_e164', o.buyer_phone_e164,
      'total_cents', o.total_cents,
      'list_subtotal_cents', o.list_subtotal_cents,
      'net_subtotal_cents', o.net_subtotal_cents,
      'discount_cents', o.discount_cents,
      'buyer_fees_cents', o.buyer_fees_cents,
      'tax_cents', o.tax_cents,
      'buyer_total_cents', o.buyer_total_cents,
      'currency', o.currency,
      'payment_method', o.payment_method,
      'door_payment_method', o.door_payment_method,
      'stripe_payment_method_type', o.stripe_payment_method_type,
      'payment_status', o.payment_status,
      'confirmed_at', o.confirmed_at,
      'booked_start_at', o.booked_start_at,
      -- issue #3281 (bundle 5): the payout anchor; while the order is
      -- pending / paid / partial_refund it holds this date
      -- (issue_3285_event_date_hold_reason 'live_order').
      'event_date_id', o.event_date_id
    )
    || jsonb_build_object(
      'created_at', o.created_at,
      'cancelled_at', o.cancelled_at,
      'cancelled_by', o.cancelled_by,
      'cancellation_reason', o.cancellation_reason,
      'refunded_amount_cents', o.refunded_amount_cents,
      'stripe_application_fee_amount_cents', o.stripe_application_fee_amount_cents,
      'pricing_breakdown', o.pricing_breakdown,
      'source', o.source,
      'comp_reason', o.comp_reason,
      'comp_party_lead_order_id', o.comp_party_lead_order_id,
      'ticket_link_id', o.ticket_link_id,
      'ticket_link_signup_id', o.ticket_link_signup_id,
      'party_lead_name', o.metadata ->> 'party_lead_name',
      'events', jsonb_build_object('brand_id', v_brand)
    )
    || jsonb_build_object(
      'experience_meeting_points', (
        SELECT jsonb_build_object(
          'meeting_point', mp.meeting_point,
          'sent_at', mp.sent_at,
          'revision', mp.revision
        )
        FROM public.experience_meeting_points mp
        WHERE mp.order_id = o.id
          AND CASE
                WHEN mp.event_id = p_event_id THEN true
                ELSE public.issue_3281_caller_is_stop_team(mp.event_id)
                  OR public.issue_3281_caller_booked_order(o.id)
              END
      ),
      'ticket_type_links', (
        SELECT jsonb_build_object('label', l.label)
        FROM public.ticket_type_links l
        WHERE l.id = o.ticket_link_id
          AND CASE
                WHEN l.brand_id = v_brand THEN v_rank >= v_link_rank
                ELSE public.biz_brand_effective_rank(l.brand_id, v_uid) >= v_link_rank
              END
      ),
      'tickets', coalesce((
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', t.id,
            'ticket_type_id', t.ticket_type_id,
            'admits_count', t.admits_count,
            'status', t.status,
            'used_at', t.used_at,
            'ticket_event_dates', coalesce((
              SELECT jsonb_agg(jsonb_build_object('event_date_id', ted.event_date_id)
                               ORDER BY ted.event_date_id)
              FROM public.ticket_event_dates ted
              WHERE ted.ticket_id = t.id
                AND (tv.member OR o.buyer_user_id IS NOT DISTINCT FROM v_uid)
            ), '[]'::jsonb)
          )
          ORDER BY t.created_at, t.id
        )
        FROM public.tickets t
        CROSS JOIN LATERAL (
          SELECT CASE
                   WHEN t.event_id = p_event_id THEN true
                   ELSE public.biz_is_brand_member_for_read(public.biz_event_brand_id(t.event_id), v_uid)
                 END AS member
        ) tv
        WHERE t.order_id = o.id
          AND (
            tv.member
            OR t.holder_user_id = v_uid
            OR (o.buyer_user_id = v_uid AND (t.holder_user_id IS NULL OR t.holder_user_id = v_uid))
          )
      ), '[]'::jsonb),
      'order_line_items', coalesce((
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', li.id,
            'ticket_type_id', li.ticket_type_id,
            'quantity', li.quantity,
            'unit_price_cents', li.unit_price_cents,
            'list_unit_price_cents', li.list_unit_price_cents,
            'discount_cents', li.discount_cents,
            'total_cents', li.total_cents,
            'free_with_line_item_id', li.free_with_line_item_id,
            'ticket_types', (
              SELECT jsonb_build_object('name', tt.name, 'is_free', tt.is_free)
              FROM public.ticket_types tt
              WHERE tt.id = li.ticket_type_id
                AND (
                  v_admin
                  OR (
                    tt.deleted_at IS NULL
                    AND (
                      tt.event_id = p_event_id
                      OR EXISTS (
                        SELECT 1 FROM public.events te
                        WHERE te.id = tt.event_id
                          AND te.deleted_at IS NULL
                          AND public.biz_is_brand_member_for_read(te.brand_id, v_uid)
                      )
                    )
                  )
                )
            )
          )
          ORDER BY li.id
        )
        FROM public.order_line_items li
        WHERE li.order_id = o.id
      ), '[]'::jsonb),
      'refunds', coalesce((
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', r.id,
            'amount_cents', r.amount_cents,
            'currency', r.currency,
            'reason', r.reason,
            'status', r.status,
            'processed_at', r.processed_at,
            'created_at', r.created_at,
            'stripe_refund_id', r.stripe_refund_id,
            'application_fee_refunded_cents', r.application_fee_refunded_cents,
            'application_fee_refund_status', r.application_fee_refund_status,
            'refund_line_items', coalesce((
              SELECT jsonb_agg(
                jsonb_build_object(
                  'order_line_item_id', rli.order_line_item_id,
                  'ticket_type_id', rli.ticket_type_id,
                  'quantity', rli.quantity,
                  'amount_cents', rli.amount_cents
                )
                ORDER BY rli.created_at, rli.id
              )
              FROM public.refund_line_items rli
              WHERE rli.refund_id = r.id
            ), '[]'::jsonb)
          )
          ORDER BY r.created_at, r.id
        )
        FROM public.refunds r
        WHERE r.order_id = o.id
          AND (v_can_pay OR r.initiated_by = v_uid)
      ), '[]'::jsonb)
    )
  FROM public.orders o
  WHERE o.event_id = p_event_id
    AND (
      p_before_created_at IS NULL
      OR (o.created_at, o.id) < (p_before_created_at, p_before_id)
    )
  ORDER BY o.created_at DESC, o.id DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.biz_event_orders_page(uuid, integer, timestamptz, uuid) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.biz_event_orders_page(uuid, integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_event_orders_page(uuid, integer, timestamptz, uuid) TO authenticated;

COMMENT ON FUNCTION public.biz_event_orders_page(uuid, integer, timestamptz, uuid) IS
  '#4943: one page (newest first, keyset on created_at DESC, id DESC, max 200) of an event''s '
  'orders for the Host order list, in the PostgREST embed shape the client maps. Brand read access '
  'is checked once (biz_is_brand_member_for_read on the event''s brand, event not deleted); '
  'otherwise zero rows. Refunds only for payment managers or the refund''s initiator; link labels '
  'only for event_manager and above; same per-table read rules as the policies it replaces. '
  '#3281: each order carries its payout anchor (event_date_id), which holds that date while the '
  'order is pending, paid or partial_refund.';

COMMIT;
