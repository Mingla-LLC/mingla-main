-- Issue #5022 (D5): one shape for the money of every order.
--
-- `order_money_lines(kind, ids, with_items)` builds it, in one statement for
-- the whole list, from what each order already stores. Every amount is a whole
-- number of minor units and the same two sums hold for every order:
--
--   listMinor - reductionMinor = itemsMinor
--   itemsMinor + serviceMinor + feesAndTaxMinor + tipMinor = totalMinor
--
-- and, when items are asked for, the items' amounts plus takenOffMinor (what
-- was taken off the order after it was paid) make itemsMinor. A voided item is
-- never listed. paidMinor, dueMinor and refundedMinor follow.
--
-- The JSON contract the apps read is packages/offering-rendering/orderMoneyLines.ts.
--
-- Invariant I-5022-ORDER-MONEY-ADDS-UP | issue #5022 | enforced by
--   supabase/migrations/__tests__/issue_5022_order_money_lines.implementor.pg17.test.sql
--
-- The builder answers for anyone's order, so only the server may call it. The
-- doors each check who is asking:
--   biz_order_money_lines      a host's team (only who may read that order today)
--   my_order_money_lines       the signed-in buyer
--   order_money_lines_by_token the server, for a signed-out buyer's order link
--                              or a stay's payment link

BEGIN;

-- What a reduction list says: the names on the order when they add up to what
-- the order took off, one plain line when they do not.
CREATE FUNCTION public.issue_5022_named_reductions(p_order_kind text, p_order_id uuid, p_off bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN COALESCE(p_off, 0) <= 0 THEN '[]'::jsonb
    WHEN sum(x.amount) = p_off
      THEN jsonb_agg(jsonb_build_object('name', x.name, 'code', x.code, 'amountMinor', x.amount)
                     ORDER BY x.seq, x.name, x.discount_id)
    ELSE jsonb_build_array(jsonb_build_object('name', 'Discount', 'code', NULL, 'amountMinor', p_off))
  END
  FROM (
    SELECT dl.discount_id, min(dl.name_snapshot) AS name, min(dl.code_snapshot) AS code,
           sum(dl.amount_minor)::bigint AS amount, min(dl.applied_seq) AS seq
    FROM public.order_discount_lines dl
    WHERE dl.order_kind = p_order_kind AND dl.order_id = p_order_id
    GROUP BY dl.discount_id
  ) x
$function$;

-- The one place the shape is put together, so the sums cannot differ by kind.
CREATE FUNCTION public.issue_5022_money_shape(
  p_kind text, p_id uuid, p_currency text, p_items jsonb, p_items_sum bigint, p_reductions jsonb,
  p_reduction bigint, p_net bigint, p_service bigint, p_fees bigint, p_tip bigint,
  p_paid bigint, p_due bigint, p_refunded bigint, p_status text, p_next jsonb, p_with_items boolean)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'version', 1, 'kind', p_kind, 'id', p_id, 'currency', upper(btrim(p_currency)), 'status', p_status,
    'listMinor', p_net + p_reduction,
    'reductions', COALESCE(p_reductions, '[]'::jsonb),
    'reductionMinor', p_reduction,
    'itemsMinor', p_net,
    'serviceMinor', p_service,
    'feesAndTaxMinor', p_fees,
    'tipMinor', p_tip,
    'totalMinor', p_net + p_service + p_fees + p_tip,
    'paidMinor', GREATEST(p_paid, 0),
    'dueMinor', GREATEST(p_due, 0),
    'refundedMinor', GREATEST(p_refunded, 0),
    'nextPayment', p_next)
  || CASE WHEN p_with_items THEN jsonb_build_object(
       'items', COALESCE(p_items, '[]'::jsonb),
       'takenOffMinor', p_net - COALESCE(p_items_sum, 0)) ELSE '{}'::jsonb END
$function$;

-- Tickets, add-ons, door sales and payment plans.
CREATE FUNCTION public.issue_5022_ticket_money(p_ids uuid[], p_with_items boolean)
RETURNS TABLE (id uuid, money jsonb)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT o.id, public.issue_5022_money_shape(
    'ticket', o.id, COALESCE(o.currency::text, e.currency::text, 'USD'), l.items, l.net,
    public.issue_5022_named_reductions('ticket', o.id, m.off), m.off,
    m.net, 0, m.total - m.net, 0,
    CASE WHEN o.payment_status IN ('paid', 'partial_refund', 'refunded')
         THEN base.total + p.collected - over.held ELSE 0 END,
    CASE WHEN o.payment_status = 'pending' THEN m.total
         WHEN o.cancelled_at IS NOT NULL OR o.payment_status IN ('cancelled', 'failed', 'refunded') THEN 0
         ELSE p.owing END,
    o.refunded_amount_cents + p.refunded - over.returned,
    o.payment_status,
    CASE WHEN o.cancelled_at IS NULL AND o.payment_status IN ('paid', 'partial_refund') THEN p.next END,
    p_with_items)
  FROM public.orders o
  JOIN public.events e ON e.id = o.event_id
  CROSS JOIN LATERAL (
    SELECT sum(x.amount)::bigint AS net, sum(x.off)::bigint AS off,
           jsonb_agg(jsonb_build_object('name', x.name, 'quantity', x.quantity, 'listMinor', x.amount + x.off,
             'reductionMinor', x.off, 'amountMinor', x.amount, 'addOn', x.add_on, 'free', x.free)
             ORDER BY x.add_on, x.ord, x.free, x.name, x.line_id) AS items
    FROM (
      SELECT li.id AS line_id, tt.name, li.quantity, li.total_cents::bigint AS amount, li.discount_cents::bigint AS off,
             false AS add_on, li.free_with_line_item_id IS NOT NULL AS free,
             COALESCE(li.free_with_line_item_id, li.id) AS ord
      FROM public.order_line_items li JOIN public.ticket_types tt ON tt.id = li.ticket_type_id
      WHERE li.order_id = o.id
      UNION ALL
      SELECT a.id, a.add_on_name_at_order, a.quantity, a.total_cents::bigint, 0, true, false, a.id
      FROM public.order_add_on_line_items a WHERE a.order_id = o.id
    ) x
  ) l
  CROSS JOIN LATERAL (
    -- A plan's later payments. A replaced row was never owed; a cancelled one
    -- was, until the booking was cancelled.
    SELECT COALESCE(sum(r.amount_cents) FILTER (WHERE r.counts), 0)::bigint AS net,
           COALESCE(sum(r.charged) FILTER (WHERE r.counts), 0)::bigint AS total,
           COALESCE(sum(r.charged) FILTER (WHERE r.status IN ('collected', 'refunded')), 0)::bigint AS collected,
           COALESCE(sum(r.charged) FILTER (WHERE r.open), 0)::bigint AS owing,
           COALESCE(sum(r.refunded_amount_cents), 0)::bigint AS refunded,
           (SELECT jsonb_build_object('dueAt', n.due_at, 'amountMinor', sum(COALESCE(n.buyer_total_cents, n.amount_cents)))
            FROM public.order_installments n
            WHERE n.order_id = o.id AND n.kind = 'scheduled' AND n.status IN ('scheduled', 'failed')
            GROUP BY n.due_at ORDER BY n.due_at LIMIT 1) AS next
    FROM (
      SELECT i.*, COALESCE(i.buyer_total_cents, i.amount_cents) AS charged,
             i.kind = 'scheduled' AND i.status IN ('scheduled', 'failed') AS open,
             i.status IN ('collected', 'refunded')
               OR (i.kind = 'scheduled' AND i.status IN ('scheduled', 'failed', 'cancelled')) AS counts
      FROM public.order_installments i WHERE i.order_id = o.id
    ) r
  ) p
  CROSS JOIN LATERAL (
    -- Money collected beyond what the plan owed is not part of the order.
    SELECT COALESCE(sum(v.amount_minor), 0)::bigint AS net, COALESCE(sum(v.refund_minor), 0)::bigint AS held,
           COALESCE(sum(CASE WHEN v.state = 'refunded' THEN v.refund_minor
                             ELSE public.issue_4522_overpayment_returned_minor(v.id) END), 0)::bigint AS returned
    FROM public.order_overpayments v JOIN public.order_installments i ON i.id = v.installment_id
    WHERE v.order_id = o.id AND v.reason = 'flex_exceeds_balance' AND i.status IN ('collected', 'refunded')
  ) over
  CROSS JOIN LATERAL (
    -- What the first (usually the only) payment covered. Orders from before
    -- the totals were stored fall back to their lines and old total.
    SELECT COALESCE(o.net_subtotal_cents, LEAST(COALESCE(l.net, o.total_cents), o.total_cents))::bigint AS net,
           COALESCE(o.buyer_total_cents, o.total_cents)::bigint AS total
  ) base
  CROSS JOIN LATERAL (
    SELECT base.net + p.net - over.net AS net,
           base.total + p.total - over.held AS total,
           -- A plan's order stores the saving on its first payment only; its
           -- lines carry the whole of it.
           CASE WHEN o.installment_plan_root THEN COALESCE(l.off, 0) ELSE COALESCE(o.discount_cents, 0) END::bigint AS off
  ) m
  WHERE o.id = ANY (p_ids)
$function$;

-- A round the venue cancelled before the tab was paid. Closing a tab as paid in
-- cash marks every open round paid, this one too, but nobody paid for it.
CREATE FUNCTION public.issue_5022_round_never_paid(p_order public.venue_orders)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT p_order.fulfillment_status = 'cancelled' AND p_order.money_path = 'venue_collected'
    AND (p_order.confirmed_at IS NULL OR p_order.cancelled_at IS NULL
         OR p_order.cancelled_at <= p_order.confirmed_at)
$function$;

-- Table, counter and room orders.
CREATE FUNCTION public.issue_5022_venue_money(p_ids uuid[], p_with_items boolean)
RETURNS TABLE (id uuid, money jsonb)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT o.id, public.issue_5022_money_shape(
    'venue_order', o.id, o.currency,
    COALESCE(l.items, jsonb_build_array(jsonb_build_object('name', 'Table bill', 'quantity', 1,
      'listMinor', o.subtotal_cents + o.discount_cents, 'reductionMinor', o.discount_cents,
      'amountMinor', o.subtotal_cents, 'addOn', false, 'free', false))),
    CASE WHEN l.n = 0 THEN o.subtotal_cents ELSE COALESCE(l.net, 0) END,
    public.issue_5022_named_reductions('venue_order', o.id, o.discount_cents), o.discount_cents,
    o.subtotal_cents, o.service_charge_cents,
    o.buyer_subtotal_cents - o.subtotal_cents - o.service_charge_cents + o.tax_amount_cents, o.tip_cents,
    CASE WHEN o.payment_status IN ('paid', 'partial_refund', 'refunded') AND NOT np.never THEN o.total_cents ELSE 0 END,
    CASE WHEN o.payment_status = 'pending' AND o.fulfillment_status <> 'cancelled' THEN o.total_cents ELSE 0 END,
    -- The venue's own money goes back through the till, so the order itself
    -- records only what a sold-out item gave back.
    CASE WHEN np.never THEN 0
         WHEN o.money_path = 'mingla' THEN o.refunded_amount_cents
         WHEN o.payment_status IN ('paid', 'partial_refund', 'refunded') THEN LEAST(COALESCE(l.sold_out, 0), o.total_cents)
         ELSE 0 END, CASE WHEN np.never THEN 'cancelled' ELSE o.payment_status END, NULL, p_with_items)
  FROM public.venue_orders o
  CROSS JOIN LATERAL (SELECT public.issue_5022_round_never_paid(o) AS never) np
  CROSS JOIN LATERAL (
    SELECT count(*) AS n, sum(i.sold_out_refund_minor)::bigint AS sold_out,
           (sum(i.line_total_cents::bigint - i.discount_cents) FILTER (WHERE i.prep_state <> 'voided'))::bigint AS net,
           CASE WHEN count(*) = 0 THEN NULL ELSE COALESCE(jsonb_agg(jsonb_build_object(
             'name', i.item_name_at_order, 'quantity', i.quantity, 'listMinor', i.line_total_cents,
             'reductionMinor', i.discount_cents, 'amountMinor', i.line_total_cents - i.discount_cents,
             'addOn', false, 'free', false) ORDER BY i.line_no) FILTER (WHERE i.prep_state <> 'voided'), '[]'::jsonb) END AS items
    FROM public.venue_order_items i WHERE i.venue_order_id = o.id
  ) l
  WHERE o.id = ANY (p_ids)
$function$;

-- A till check: its rounds, bookings and time charges on one bill.
CREATE FUNCTION public.issue_5022_till_money(p_ids uuid[], p_with_items boolean)
RETURNS TABLE (id uuid, money jsonb)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT s.id, public.issue_5022_money_shape(
    'till', s.id, s.currency, l.items, l.net,
    CASE WHEN r.off <= 0 THEN '[]'::jsonb
         WHEN n.total = r.off THEN n.named
         ELSE jsonb_build_array(jsonb_build_object('name', 'Discount', 'code', NULL, 'amountMinor', r.off)) END,
    r.off, s.subtotal_minor, s.service_charge_minor, 0, p.tip,
    -- A table deposit already paid counts towards the bill. So does a bill
    -- that was settled away from the till.
    CASE WHEN s.state = 'voided' THEN p.amount + p.tip
         WHEN s.state IN ('open', 'paying') THEN s.paid_minor + p.tip + c.used
         ELSE s.total_due_minor + p.tip + c.used END,
    CASE WHEN s.state IN ('open', 'paying') THEN s.total_due_minor - s.paid_minor ELSE 0 END,
    -- Before a check is paid, money given back is simply owed again.
    CASE WHEN s.state IN ('open', 'paying') THEN 0 ELSE LEAST(p.refunded, s.total_due_minor + p.tip + c.used) END,
    s.state, NULL, p_with_items)
  FROM public.venue_till_sales s
  CROSS JOIN LATERAL (SELECT LEAST(s.credit_minor, s.subtotal_minor + s.service_charge_minor) AS used) c
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(o.discount_cents), 0)::bigint AS off
    FROM public.venue_till_lines t JOIN public.venue_orders o ON o.id = t.venue_order_id
    WHERE t.sale_id = s.id AND t.kind = 'menu_round' AND t.state IN ('held', 'committed')
  ) r
  CROSS JOIN LATERAL (
    SELECT sum(x.amount)::bigint AS total,
           jsonb_agg(jsonb_build_object('name', x.name, 'code', x.code, 'amountMinor', x.amount)
                     ORDER BY x.name, x.discount_id) AS named
    FROM (
      SELECT dl.discount_id, min(dl.name_snapshot) AS name, min(dl.code_snapshot) AS code, sum(dl.amount_minor)::bigint AS amount
      FROM public.venue_till_lines t
      JOIN public.order_discount_lines dl ON dl.order_kind = 'venue_order' AND dl.order_id = t.venue_order_id
      WHERE t.sale_id = s.id AND t.kind = 'menu_round' AND t.state IN ('held', 'committed')
      GROUP BY dl.discount_id
    ) x
  ) n
  CROSS JOIN LATERAL (
    SELECT sum(x.amount)::bigint AS net,
           jsonb_agg(jsonb_build_object('name', x.name, 'quantity', x.quantity, 'listMinor', x.amount + x.off,
             'reductionMinor', x.off, 'amountMinor', x.amount, 'addOn', false, 'free', false)
             ORDER BY x.at, x.ord, x.line_id) AS items
    FROM (
      SELECT t.created_at AS at, i.line_no AS ord, i.id AS line_id, i.item_name_at_order AS name, i.quantity,
             i.line_total_cents::bigint - i.discount_cents AS amount, i.discount_cents::bigint AS off
      FROM public.venue_till_lines t JOIN public.venue_order_items i ON i.venue_order_id = t.venue_order_id
      WHERE t.sale_id = s.id AND t.kind = 'menu_round' AND t.state IN ('held', 'committed') AND i.prep_state <> 'voided'
      UNION ALL
      SELECT t.created_at, 0, t.id, COALESCE(t.label_snapshot, 'Item'), 1, t.amount_minor, 0
      FROM public.venue_till_lines t
      WHERE t.sale_id = s.id AND t.kind NOT IN ('menu_round', 'deposit_credit') AND t.state IN ('held', 'committed')
    ) x
  ) l
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(y.amount_minor), 0)::bigint AS amount, COALESCE(sum(y.tip_minor), 0)::bigint AS tip,
           COALESCE((SELECT sum(b.amount_minor + b.tip_minor) FROM public.venue_till_refunds b
                     JOIN public.venue_till_payments bp ON bp.id = b.payment_id
                     WHERE bp.sale_id = s.id AND (NOT bp.paid_late OR bp.late_kept_at IS NOT NULL)), 0)::bigint AS refunded
    FROM public.venue_till_payments y
    WHERE y.sale_id = s.id AND y.state IN ('paid', 'partially_refunded', 'refunded')
      AND (NOT y.paid_late OR y.late_kept_at IS NOT NULL)
  ) p
  WHERE s.id = ANY (p_ids)
$function$;

-- Stays and venue bookings, whoever took the money (Mingla or the till).
CREATE FUNCTION public.issue_5022_stay_money(p_ids uuid[], p_with_items boolean)
RETURNS TABLE (id uuid, money jsonb)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT g.id, public.issue_5022_money_shape(
    'stay', g.id, g.currency_code::text, l.items, l.net, '[]'::jsonb, 0,
    g.source_subtotal_minor, 0, g.fee_total_minor + g.tax_total_minor, 0,
    a.paid + t.paid + t.refunded,
    CASE WHEN g.state IN ('declined', 'request_expired', 'cancelled') THEN 0
         ELSE g.total_minor - a.paid - t.paid END,
    b.refunded + t.refunded, g.state,
    CASE WHEN g.balance_due_at IS NOT NULL AND g.state IN ('confirmed', 'partially_cancelled')
              AND g.total_minor > a.paid + t.paid
         THEN jsonb_build_object('dueAt', g.balance_due_at, 'amountMinor', g.total_minor - a.paid - t.paid) END,
    p_with_items)
  FROM public.stay_reservation_groups g
  CROSS JOIN LATERAL (
    SELECT sum(q.base_minor)::bigint AS net,
           jsonb_agg(jsonb_build_object(
             'name', COALESCE(NULLIF(btrim(q.offering_snapshot->>'name'), ''), NULLIF(btrim(o.name), ''), 'Booking'),
             'quantity', COALESCE(q.room_quantity, q.place_units, 1), 'listMinor', q.base_minor, 'reductionMinor', 0,
             'amountMinor', q.base_minor, 'addOn', false, 'free', false) ORDER BY q.created_at, q.id) AS items
    FROM public.stay_quote_lines q LEFT JOIN public.stay_offerings o ON o.id = q.offering_id
    WHERE q.quote_id = g.quote_id
  ) l
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(x.amount_minor), 0)::bigint AS paid FROM public.stay_payment_attempts x
    WHERE x.group_id = g.id AND x.state = 'succeeded'
  ) a
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(x.amount_minor), 0)::bigint AS refunded FROM public.stay_refunds x
    WHERE x.group_id = g.id AND x.state = 'succeeded'
  ) b
  CROSS JOIN LATERAL (
    -- What the till still holds for this booking, and what it gave back.
    SELECT COALESCE((SELECT sum(f.amount_minor)
                     FROM (SELECT DISTINCT tl.sale_id FROM public.venue_till_lines tl WHERE tl.stay_group_id = g.id) z
                     CROSS JOIN LATERAL public.issue_4490_till_line_funding(z.sale_id) f
                     WHERE f.group_id = g.id), 0)::bigint AS paid,
           COALESCE((SELECT sum(tr.amount_minor) FROM public.venue_till_lines tl
                     JOIN public.venue_till_refunds tr ON tr.line_id = tl.id
                     WHERE tl.stay_group_id = g.id), 0)::bigint AS refunded
  ) t
  WHERE g.id = ANY (p_ids)
$function$;

-- Table deposits.
CREATE FUNCTION public.issue_5022_deposit_money(p_ids uuid[], p_with_items boolean)
RETURNS TABLE (id uuid, money jsonb)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT s.id, public.issue_5022_money_shape(
    'reservation_deposit', s.id, s.currency::text,
    jsonb_build_array(jsonb_build_object('name', 'Table deposit', 'quantity', 1,
      'listMinor', m.net + s.discount_cents, 'reductionMinor', s.discount_cents, 'amountMinor', m.net,
      'addOn', false, 'free', false)), m.net,
    public.issue_5022_named_reductions('reservation_deposit', s.id, s.discount_cents), s.discount_cents,
    m.net, 0, s.amount_cents - m.net, 0,
    CASE WHEN s.status = 'completed' THEN s.amount_cents ELSE 0 END,
    CASE WHEN s.status = 'pending' THEN s.amount_cents ELSE 0 END,
    COALESCE((SELECT sum(r.buyer_refund_processed_cents) FROM public.source_refunds r
              WHERE r.source_type = 'venue_reservation' AND r.source_id = s.id), 0)::bigint,
    s.status, NULL, p_with_items)
  FROM public.reservation_checkout_sessions s
  CROSS JOIN LATERAL (
    -- From before the split was stored: the fee breakdown's base, else the
    -- amount itself.
    SELECT COALESCE(s.deposit_list_cents - s.discount_cents, (s.pricing_breakdown->>'base_cents')::bigint,
                    s.amount_cents)::bigint AS net
  ) m
  WHERE s.id = ANY (p_ids)
$function$;

CREATE FUNCTION public.order_money_lines(p_kind text, p_ids uuid[], p_with_items boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF cardinality(p_ids) > 200 THEN
    RAISE EXCEPTION 'order_money_too_many' USING ERRCODE = '22023';
  END IF;
  CASE p_kind
    WHEN 'ticket' THEN
      SELECT jsonb_object_agg(x.id, x.money) INTO v_result FROM public.issue_5022_ticket_money(p_ids, p_with_items) x;
    WHEN 'venue_order' THEN
      SELECT jsonb_object_agg(x.id, x.money) INTO v_result FROM public.issue_5022_venue_money(p_ids, p_with_items) x;
    WHEN 'till' THEN
      SELECT jsonb_object_agg(x.id, x.money) INTO v_result FROM public.issue_5022_till_money(p_ids, p_with_items) x;
    WHEN 'stay' THEN
      SELECT jsonb_object_agg(x.id, x.money) INTO v_result FROM public.issue_5022_stay_money(p_ids, p_with_items) x;
    WHEN 'reservation_deposit' THEN
      SELECT jsonb_object_agg(x.id, x.money) INTO v_result FROM public.issue_5022_deposit_money(p_ids, p_with_items) x;
    ELSE
      RAISE EXCEPTION 'order_money_kind_unknown' USING ERRCODE = '22023';
  END CASE;
  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$function$;

COMMENT ON FUNCTION public.order_money_lines(text, uuid[], boolean) IS
  '#5022: the one money shape for every order kind, for up to 200 orders in one call. Server only; the doors check who is asking.';

-- The host's team. An order they may not read is left out of the answer. Each
-- kind asks exactly what today's own screen or table for it asks, so this door
-- is never wider than the ones that exist:
--   ticket               the brand's team; Mingla admins (admin_get_order)
--   venue_order          the brand's team, or venue staff who see its orders
--   till                 who sees the check and also the orders on it
--   stay                 'stay.view' for a stay; who sees the venue for a
--                        venue booking (offer_kind)
--   reservation_deposit  who sees the reservation the deposit became; ask with
--                        the reservation's id (or the deposit's own)
-- The answer is keyed by the id asked with, and `id` repeats it.
-- Discount names and codes on tickets and deposits stay with finance managers
-- and above (order_discount_lines_for_order); others get one plain line.
CREATE FUNCTION public.biz_order_money_lines(p_kind text, p_ids uuid[], p_with_items boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_admin boolean;
  v_ids uuid[];
  v_plain uuid[];
  v_asked jsonb;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  IF cardinality(p_ids) > 200 THEN
    RAISE EXCEPTION 'order_money_too_many' USING ERRCODE = '22023';
  END IF;
  v_admin := public.is_admin_user();
  -- One access check for each brand and venue in the list, not for each order.
  WITH refs AS (
    SELECT o.id, o.id AS asked, e.brand_id, NULL::uuid AS venue_id, false AS booking
    FROM public.orders o JOIN public.events e ON e.id = o.event_id
    WHERE p_kind = 'ticket' AND o.id = ANY (p_ids) AND e.deleted_at IS NULL
    UNION ALL
    SELECT o.id, o.id, o.brand_id, o.venue_id, false FROM public.venue_orders o
    WHERE p_kind = 'venue_order' AND o.id = ANY (p_ids)
    UNION ALL
    SELECT s.id, s.id, s.brand_id, s.venue_id, false FROM public.venue_till_sales s
    WHERE p_kind = 'till' AND s.id = ANY (p_ids)
    UNION ALL
    SELECT g.id, g.id, g.brand_id, g.venue_id, g.offer_kind IS NOT NULL FROM public.stay_reservation_groups g
    WHERE p_kind = 'stay' AND g.id = ANY (p_ids)
    UNION ALL
    SELECT s.id, s.id, r.brand_id, r.venue_id, false FROM public.reservation_checkout_sessions s
    JOIN public.reservations r ON r.id = s.reservation_id
    WHERE p_kind = 'reservation_deposit' AND s.id = ANY (p_ids)
    UNION ALL
    SELECT d.id, r.id, r.brand_id, r.venue_id, false FROM public.reservations r
    CROSS JOIN LATERAL (
      SELECT s.id FROM public.reservation_checkout_sessions s WHERE s.reservation_id = r.id
      ORDER BY s.status = 'completed' DESC, s.created_at DESC, s.id LIMIT 1
    ) d
    WHERE p_kind = 'reservation_deposit' AND r.id = ANY (p_ids)
  ), places AS MATERIALIZED (
    SELECT d.brand_id, d.venue_id, d.booking, CASE p_kind
             WHEN 'ticket' THEN v_admin OR t.member
             WHEN 'venue_order' THEN t.member OR t.orders
             WHEN 'till' THEN public.issue_4490_can_view_venue(d.venue_id) AND (t.member OR t.orders)
             WHEN 'stay' THEN CASE WHEN d.booking THEN public.issue_4490_can_view_venue(d.venue_id)
               ELSE public.issue_4188_has_stay_permission(d.venue_id, d.brand_id, v_uid, 'view') END
             WHEN 'reservation_deposit' THEN t.member
               OR public.issue_4188_has_venue_capability(d.venue_id, v_uid, 'restaurant.manage_reservations')
             ELSE false END AS allowed,
           p_kind IN ('ticket', 'reservation_deposit') AND NOT (p_kind = 'ticket' AND v_admin)
             AND COALESCE(public.biz_brand_effective_rank(d.brand_id, v_uid), 0)
                 < public.biz_role_rank('finance_manager') AS plain
    FROM (SELECT DISTINCT r.brand_id, r.venue_id, r.booking FROM refs r) d
    CROSS JOIN LATERAL (
      SELECT public.biz_is_brand_member_for_read(d.brand_id, v_uid) AS member,
             p_kind IN ('venue_order', 'till') AND EXISTS (
               SELECT 1 FROM unnest(ARRAY['restaurant.view_orders', 'restaurant.manage_orders',
                                          'venue.kitchen', 'venue.sell']) c(cap)
               WHERE public.issue_4188_has_venue_capability(d.venue_id, v_uid, c.cap)) AS orders
    ) t
  )
  SELECT array_agg(DISTINCT r.id), array_agg(r.id) FILTER (WHERE a.plain), jsonb_object_agg(r.asked, r.id)
  INTO v_ids, v_plain, v_asked
  FROM refs r JOIN places a ON a.brand_id = r.brand_id AND a.booking = r.booking
    AND a.venue_id IS NOT DISTINCT FROM r.venue_id
  WHERE a.allowed;
  v_result := public.order_money_lines(p_kind, COALESCE(v_ids, '{}'::uuid[]), p_with_items);
  IF v_plain IS NOT NULL THEN
    SELECT COALESCE(jsonb_object_agg(x.key, CASE
             WHEN x.key::uuid = ANY (v_plain) AND (x.value->>'reductionMinor')::bigint > 0
             THEN x.value || jsonb_build_object('reductions', jsonb_build_array(jsonb_build_object(
               'name', 'Discount', 'code', NULL, 'amountMinor', x.value->'reductionMinor')))
             ELSE x.value END), '{}'::jsonb)
    INTO v_result FROM jsonb_each(v_result) x;
  END IF;
  IF p_kind = 'reservation_deposit' AND v_asked IS NOT NULL THEN
    SELECT COALESCE(jsonb_object_agg(q.key, v_result -> q.value || jsonb_build_object('id', q.key)), '{}'::jsonb)
    INTO v_result FROM jsonb_each_text(v_asked) q WHERE v_result ? q.value;
  END IF;
  RETURN v_result;
END;
$function$;

-- A reservation's deposit is looked up by the reservation.
CREATE INDEX reservation_checkout_sessions_reservation_idx
  ON public.reservation_checkout_sessions (reservation_id) WHERE reservation_id IS NOT NULL;

-- The signed-in buyer. Till checks have no buyer, so they are not offered.
CREATE FUNCTION public.my_order_money_lines(p_kind text, p_ids uuid[], p_with_items boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_ids uuid[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  IF cardinality(p_ids) > 200 THEN
    RAISE EXCEPTION 'order_money_too_many' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(m.id) INTO v_ids FROM (
    SELECT o.id FROM public.orders o JOIN public.events e ON e.id = o.event_id
    WHERE p_kind = 'ticket' AND o.id = ANY (p_ids) AND o.buyer_user_id = v_uid AND e.deleted_at IS NULL
    UNION ALL
    SELECT o.id FROM public.venue_orders o WHERE p_kind = 'venue_order' AND o.id = ANY (p_ids) AND o.buyer_user_id = v_uid
    UNION ALL
    SELECT g.id FROM public.stay_reservation_groups g
    WHERE p_kind = 'stay' AND g.id = ANY (p_ids)
      -- Who placed it for somebody else sees a venue booking, not a stay.
      AND (g.user_id = v_uid OR (g.booked_by_user_id = v_uid AND g.offer_kind IS NOT NULL))
    UNION ALL
    SELECT s.id FROM public.reservation_checkout_sessions s
    WHERE p_kind = 'reservation_deposit' AND s.id = ANY (p_ids) AND s.consumer_user_id = v_uid
  ) m;
  RETURN public.order_money_lines(p_kind, COALESCE(v_ids, '{}'::uuid[]), p_with_items);
END;
$function$;

-- A signed-out buyer's order link. The server has the token; the database
-- holds only its SHA-256 (hex), and answers NULL unless it is this order's.
-- The payment link staff send for a stay opens it too, for as long as that
-- link shows the stay (issue_4188_staff_payment_link_details).
CREATE FUNCTION public.order_money_lines_by_token(p_kind text, p_id uuid, p_token_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT public.order_money_lines(p_kind, ARRAY[p_id], true) -> p_id::text
  WHERE p_token_hash ~ '^[0-9a-f]{64}$' AND (
    (p_kind = 'ticket' AND EXISTS (SELECT 1 FROM public.ticket_checkout_sessions s
       WHERE s.order_id = p_id AND s.buyer_status_token_hash = p_token_hash))
    OR (p_kind = 'venue_order' AND EXISTS (SELECT 1 FROM public.venue_orders o
       WHERE o.id = p_id AND o.buyer_status_token_hash = p_token_hash))
    OR (p_kind = 'stay' AND EXISTS (SELECT 1 FROM public.stay_reservation_groups g
       WHERE g.id = p_id AND g.buyer_token_hash = decode(p_token_hash, 'hex')))
    OR (p_kind = 'stay' AND EXISTS (SELECT 1 FROM public.stay_staff_payment_links l
       JOIN public.stay_reservation_groups g ON g.id = l.group_id
       WHERE l.group_id = p_id AND l.token_hash = decode(p_token_hash, 'hex')
         AND l.revoked_at IS NULL AND l.expires_at > now()
         AND g.state IN ('instant_payment_pending', 'approved_payment_required', 'finalizing', 'confirmed')))
    OR (p_kind = 'reservation_deposit' AND EXISTS (SELECT 1 FROM public.reservation_checkout_sessions s
       WHERE s.id = p_id AND s.buyer_status_token_hash = p_token_hash)))
$function$;

DO $grants$
DECLARE
  v_fn regprocedure;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.issue_5022_named_reductions(text, uuid, bigint)',
    'public.issue_5022_money_shape(text, uuid, text, jsonb, bigint, jsonb, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, text, jsonb, boolean)',
    'public.issue_5022_ticket_money(uuid[], boolean)',
    'public.issue_5022_round_never_paid(public.venue_orders)',
    'public.issue_5022_venue_money(uuid[], boolean)',
    'public.issue_5022_till_money(uuid[], boolean)',
    'public.issue_5022_stay_money(uuid[], boolean)',
    'public.issue_5022_deposit_money(uuid[], boolean)',
    'public.order_money_lines(text, uuid[], boolean)',
    'public.order_money_lines_by_token(text, uuid, text)',
    'public.biz_order_money_lines(text, uuid[], boolean)',
    'public.my_order_money_lines(text, uuid[], boolean)']::regprocedure[]
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);
  END LOOP;
END;
$grants$;
GRANT EXECUTE ON FUNCTION public.biz_order_money_lines(text, uuid[], boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_order_money_lines(text, uuid[], boolean) TO authenticated;

COMMIT;
