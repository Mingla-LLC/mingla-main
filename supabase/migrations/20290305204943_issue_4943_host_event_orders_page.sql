-- Issue #4943 (toward, Host order list): one event's orders for the Host list, one page per call,
-- with the caller's brand access checked ONCE instead of once per row.
--
-- Before: mingla-business eventOrdersService.fetchEventOrders read
--   orders?event_id=eq.<id>&order=created_at.desc
--   with embeds experience_meeting_points, ticket_type_links, events!inner(brand_id),
--   tickets(+ticket_event_dates), order_line_items(+ticket_types), refunds(+refund_line_items).
-- Every row of every embed re-ran its read policy (biz_can_read_order_for_caller per order and per
-- line item, the brand-member helper per ticket and per ticket date, the payments helper per refund
-- and per refund line), so on a busy event the list cost about 60 times the plain read.
--
-- public.biz_event_orders_page(p_event_id, p_limit, p_before_created_at, p_before_id) returns the
-- same rows, in the same JSON shape PostgREST returned (so the client row mapper is unchanged),
-- newest first, keyset-paged on (created_at DESC, id DESC), at most 200 per page.
--
-- Who sees what (matches the read policies on each table, decided once per call):
--   * The caller must be signed in and biz_is_brand_member_for_read(<event brand>, caller) must be
--     true for a non-deleted event: that is exactly when the orders policy
--     (biz_can_read_order_for_caller) lets a brand team member read every order of the event.
--     Anyone else gets ZERO rows (no error, so the call says nothing about whether the event
--     exists). This includes a buyer who is not on the brand team: the Host list is a team view,
--     and buyers read their own orders through the consumer surfaces, so this never widens access.
--   * order_line_items: every line of a readable order (biz_can_read_order_for_caller).
--   * ticket_types (name, is_free) under each line: the ticket type of this event when it is not
--     deleted, or always for an active Mingla admin (the three ticket_types read policies). A
--     ticket type of another event shows only through the member or admin rule (never wider).
--   * tickets: the tickets read policy (brand member of the ticket's event, its holder, or the
--     buyer when the ticket has no other holder).
--   * ticket_event_dates: the ticket must be readable AND (brand member of the ticket's event OR
--     the order's buyer), as its policy says.
--   * refunds and refund_line_items: only when the caller can manage payments for the brand
--     (brand owner, brand admin, finance manager) or initiated that refund. Event managers,
--     marketing managers and scanners still see the order, with no refunds, exactly as today.
--   * ticket_type_links (label): only for event_manager rank or above on the link's brand.
--   * experience_meeting_points: the event's stop team (brand member, event not deleted) or a
--     buyer / holder of the order.
-- No checkout function, lock statement or trigger is touched.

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
      'booked_start_at', o.booked_start_at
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
  'only for event_manager and above; same per-table read rules as the policies it replaces.';
