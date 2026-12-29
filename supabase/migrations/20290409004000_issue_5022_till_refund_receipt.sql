-- #5022: how a check ends when part of it was refunded and the rest voided, and
-- what its receipt says.

-- A finished check's receipt lines: the ones written down at payment that were
-- not voided afterwards. Items ordered after the payment are not added.
CREATE FUNCTION public.issue_5022_receipt_lines(p_payment_id uuid, p_lines jsonb) RETURNS jsonb
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  WITH then_lines AS (
    SELECT x.line, x.ord, x.line - 'amountMinor' AS what, row_number() OVER (PARTITION BY x.line - 'amountMinor' ORDER BY x.ord) AS n
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY x (line, ord)
  ), now_lines AS (
    SELECT y.line - 'amountMinor' AS what, count(*) AS n
    FROM (
      SELECT jsonb_build_object('label', i.item_name_at_order, 'quantity', i.quantity,
        'modifiers', COALESCE((SELECT jsonb_agg(m.modifier_name_at_order ORDER BY m.modifier_name_at_order)
                               FROM public.venue_order_item_modifiers m WHERE m.venue_order_item_id = i.id), '[]'::jsonb)) AS line
      FROM public.venue_till_payments p
      JOIN public.venue_till_lines l ON l.sale_id = p.sale_id
      JOIN public.venue_order_items i ON i.venue_order_id = l.venue_order_id
      WHERE p.id = p_payment_id AND l.kind = 'menu_round' AND l.state IN ('held', 'committed') AND i.prep_state <> 'voided'
        AND l.created_at <= p.paid_at
      UNION ALL
      SELECT jsonb_build_object('label', COALESCE(l.label_snapshot, 'Item'), 'quantity', 1, 'modifiers', '[]'::jsonb)
      FROM public.venue_till_payments p JOIN public.venue_till_lines l ON l.sale_id = p.sale_id
      WHERE p.id = p_payment_id AND l.kind <> 'menu_round' AND l.state IN ('held', 'committed') AND l.created_at <= p.paid_at
    ) y GROUP BY 1
  )
  SELECT COALESCE(jsonb_agg(t.line ORDER BY t.ord), '[]'::jsonb)
  FROM then_lines t JOIN now_lines w ON w.what = t.what AND t.n <= w.n
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_till_receipt_projection(p_payment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT r.snapshot || jsonb_build_object(
    -- #5022: once the check is finished its receipt has no items that were
    -- voided after this payment, and nothing left to pay. The totals stay.
    'finished', x.finished,
    'lines', CASE WHEN x.finished THEN public.issue_5022_receipt_lines(p.id, r.snapshot->'lines') ELSE r.snapshot->'lines' END,
    -- A card refund that did not go through and that nobody has sorted yet.
    'refundFailedMinor', COALESCE((SELECT sum((public.issue_5022_till_refund_still(f.source_refund_id)).p_minor) FROM public.venue_till_refunds f
                               WHERE f.payment_id = p.id AND f.source_refund_id IS NOT NULL), 0),
    'receiptNo', r.receipt_no,
    'paymentState', p.state,
    'refundedMinor', COALESCE((SELECT sum(f.amount_minor + f.tip_minor) FROM public.venue_till_refunds f
                               WHERE f.payment_id = p.id AND public.issue_5022_till_refund_status(f.source_refund_id) <> 'failed'), 0),
    'refunds', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                           'amountMinor', f.amount_minor + f.tip_minor, 'at', f.created_at)
                           ORDER BY f.created_at, f.id)
                         FROM public.venue_till_refunds f WHERE f.payment_id = p.id AND public.issue_5022_till_refund_status(f.source_refund_id) <> 'failed'), '[]'::jsonb))
  FROM public.venue_till_receipts r
  JOIN public.venue_till_payments p ON p.id = r.payment_id
  JOIN public.venue_till_sales s ON s.id = p.sale_id
  CROSS JOIN LATERAL (SELECT s.state NOT IN ('open', 'paying') AS finished) x
  WHERE r.payment_id = p_payment_id;
$function$;

CREATE OR REPLACE FUNCTION public.issue_5022_till_money(p_ids uuid[], p_with_items boolean)
 RETURNS TABLE(id uuid, money jsonb)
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
                     WHERE bp.sale_id = s.id AND (NOT bp.paid_late OR bp.late_kept_at IS NOT NULL)
                       -- A card refund that did not go through gave nothing back.
                       AND public.issue_5022_till_refund_status(b.source_refund_id) <> 'failed'), 0)::bigint AS refunded
    FROM public.venue_till_payments y
    WHERE y.sale_id = s.id AND y.state IN ('paid', 'partially_refunded', 'refunded')
      AND (NOT y.paid_late OR y.late_kept_at IS NOT NULL)
  ) p
  WHERE s.id = ANY (p_ids)
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_till_settle_after_void(p_sale_id uuid, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_sale public.venue_till_sales%ROWTYPE;
  v_payment uuid;
  v_tip_only boolean;
  v_given_back text;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_sale FROM public.venue_till_sales WHERE id = p_sale_id FOR UPDATE;
  -- #5022: the bill's part of the payments went back and a tip was kept. The
  -- check ends here as it does when the items are voided before the refund.
  v_tip_only := v_sale.paid_minor = 0 AND EXISTS (
    SELECT 1 FROM public.venue_till_payments p
    WHERE p.sale_id = v_sale.id AND p.state = 'partially_refunded' AND NOT p.paid_late);
  IF v_sale.id IS NULL OR v_sale.state <> 'open' OR (v_sale.paid_minor = 0 AND NOT v_tip_only)
     OR v_sale.paid_minor < v_sale.total_due_minor
     OR EXISTS (SELECT 1 FROM public.venue_till_payments p WHERE p.sale_id = v_sale.id AND p.state = 'pending') THEN
    RETURN;
  END IF;
  UPDATE public.venue_till_sales
  SET overpaid_minor = overpaid_minor + (paid_minor - total_due_minor),
      paid_minor = total_due_minor, updated_at = now()
  WHERE id = v_sale.id;
  SELECT p.id INTO v_payment FROM public.venue_till_payments p
  WHERE p.sale_id = v_sale.id AND p.state IN ('paid', 'partially_refunded', 'refunded') AND NOT p.paid_late
  ORDER BY p.seq DESC LIMIT 1;
  PERFORM public.issue_4490_till_finalize_paid(v_sale.id, v_payment, p_actor);
  -- #5022: money given back before the void counts as it does after it.
  SELECT CASE WHEN bool_or(p.state IN ('paid', 'partially_refunded')) THEN 'partially_refunded' ELSE 'refunded' END INTO v_given_back
  FROM public.venue_till_payments p WHERE p.sale_id = v_sale.id AND NOT p.paid_late
  HAVING bool_or(p.state IN ('partially_refunded', 'refunded'));
  IF v_given_back IS NOT NULL THEN
    UPDATE public.venue_till_sales SET state = v_given_back, version = version + 1, updated_at = now()
    WHERE id = v_sale.id;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_5022_receipt_lines(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
