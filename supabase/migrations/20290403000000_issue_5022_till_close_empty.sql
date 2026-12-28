-- Issue #5022: two Till snags.
--
-- 1. An order on an open Till check cannot be cancelled from the order list (it
--    is voided in the Till). That refusal now has its own code,
--    order_on_open_check, so the words shown are true. The rule is unchanged.
-- 2. A check with nothing left on it can be closed (issue_5022_till_close_empty):
--    every item was voided, or a table was opened and nothing was added. Staff
--    who may sell close it; it never closes by itself. No money is taken, no
--    booking is touched, the sitting ends with it, and the next order at the
--    table starts a new one.
--    * An order joining a sitting (issue_5022_add_round) waits for a close of
--      that sitting and reads what it left.
--    * A payment that lands late on a check closed this way is still listed
--      with the day's paid checks, so it can be refunded (issue_4490_till_checks).
-- Functions are re-created from their latest definitions; signatures and
-- grants are unchanged. No data is changed.

CREATE OR REPLACE FUNCTION public.biz_venue_order_transition(p_order_id uuid, p_to text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_order public.venue_orders%ROWTYPE;
  v_uid uuid:=auth.uid();
  v_rank int;
  v_scoped boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE='42501'; END IF;
  IF p_to IS NULL OR p_to NOT IN ('acknowledged','in_progress','ready','delivered','cancelled') THEN
    RAISE EXCEPTION 'transition_not_allowed' USING ERRCODE='P0001';
  END IF;
  -- #5022: a cancel takes the sitting first, then the round.
  IF p_to='cancelled' THEN
    PERFORM public.issue_5022_lock_sitting(
      (SELECT o.session_id FROM public.venue_orders o WHERE o.id=p_order_id));
  END IF;
  SELECT * INTO v_order FROM public.venue_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found' USING ERRCODE='P0002'; END IF;
  v_rank:=public.biz_brand_effective_rank_for_caller(v_order.brand_id);
  v_scoped:=public.issue_4188_has_venue_capability(
    v_order.venue_id,v_uid,'restaurant.manage_orders'
  );
  IF v_rank<=0 AND NOT v_scoped THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE='42501';
  END IF;
  IF p_to='cancelled'
     AND v_rank<public.biz_role_rank('event_manager')
     AND NOT v_scoped THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE='42501';
  END IF;
  IF NOT public.pg_venue_order_transition_is_legal(v_order.fulfillment_status,p_to) THEN
    RAISE EXCEPTION 'transition_not_allowed' USING ERRCODE='P0001';
  END IF;
  -- #4490 spec 08 O1 fix 1: a Till round is voided in the Till (money rights
  -- for a sent item), never cancelled from the queue while the Till runs.
  IF p_to='cancelled' AND public.issue_4490_till_enabled(v_order.venue_id) AND EXISTS (
       SELECT 1 FROM public.venue_till_lines l JOIN public.venue_till_sales s ON s.id=l.sale_id
       WHERE l.venue_order_id=p_order_id AND s.state IN ('open','paying')) THEN
    RAISE EXCEPTION 'order_on_open_check' USING ERRCODE='P0001';
  END IF;
  -- #5022: this round is on a bill the guest can pay right now.
  IF p_to='cancelled' AND public.issue_5022_round_on_tab_bill(v_order) AND EXISTS (
       SELECT 1 FROM public.venue_order_sessions s
       JOIN public.venue_orders b ON b.session_id=s.id
       WHERE s.id=v_order.session_id AND s.tab_state='settling'
         AND coalesce(b.metadata->>'tab_settlement','')='true'
         AND b.money_path='mingla' AND b.payment_status='pending') THEN
    RAISE EXCEPTION 'round_on_sent_bill' USING ERRCODE='P0001';
  END IF;
  UPDATE public.venue_orders SET fulfillment_status=p_to,
    acknowledged_at=CASE WHEN p_to='acknowledged' THEN COALESCE(acknowledged_at,now()) ELSE acknowledged_at END,
    acknowledged_by_user_id=CASE WHEN p_to='acknowledged' THEN COALESCE(acknowledged_by_user_id,v_uid) ELSE acknowledged_by_user_id END,
    in_progress_at=CASE WHEN p_to='in_progress' THEN COALESCE(in_progress_at,now()) ELSE in_progress_at END,
    ready_at=CASE WHEN p_to='ready' THEN COALESCE(ready_at,now()) ELSE ready_at END,
    delivered_at=CASE WHEN p_to='delivered' THEN COALESCE(delivered_at,now()) ELSE delivered_at END,
    cancelled_at=CASE WHEN p_to='cancelled' THEN COALESCE(cancelled_at,now()) ELSE cancelled_at END,
    metadata=CASE WHEN p_reason IS NULL OR length(btrim(p_reason))=0 THEN metadata
      ELSE metadata||jsonb_build_object('last_transition_reason',left(btrim(p_reason),280)) END
  WHERE id=p_order_id;
  IF p_to='cancelled' THEN
    PERFORM public.issue_4490_till_reprice(s.id) FROM public.venue_till_sales s
    WHERE s.session_id=v_order.session_id AND s.state='open';
  END IF;
  RETURN jsonb_build_object('orderId',p_order_id,'fulfillmentStatus',p_to,'actorUserId',v_uid);
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_5022_add_round(p_order jsonb, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_order_id uuid := (p_order->>'id')::uuid;
  v_session_id uuid := (p_order->>'session_id')::uuid;
  v_tab_state text;
  v_cols text;
  v_line jsonb;
  v_item_id uuid;
BEGIN
  IF v_order_id IS NULL OR v_session_id IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'invalid_round' USING ERRCODE = '22023';
  END IF;
  PERFORM public.issue_5022_lock_sitting(v_session_id);
  -- Read after the lock, so it sees a close that finished first. On a check the
  -- Till holds, the lock above is not taken: this key share lock (the one the
  -- order's foreign key takes a moment later) waits for a Till close and then
  -- reads what it left (issue_5022_till_close_empty).
  SELECT s.tab_state INTO v_tab_state FROM public.venue_order_sessions s
  WHERE s.id = v_session_id AND s.brand_id = (p_order->>'brand_id')::uuid
    AND s.venue_id = (p_order->>'venue_id')::uuid
  FOR KEY SHARE;
  IF v_tab_state IS NULL OR v_tab_state NOT IN ('none', 'open') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'session_not_addable', 'tabState', v_tab_state);
  END IF;

  -- Only the columns named: every other one keeps its default.
  SELECT string_agg(quote_ident(k), ', ' ORDER BY k) INTO v_cols FROM jsonb_object_keys(p_order) k;
  EXECUTE format('INSERT INTO public.venue_orders (%1$s) SELECT %1$s FROM jsonb_populate_record(NULL::public.venue_orders, $1)', v_cols)
    USING p_order;
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    INSERT INTO public.venue_order_items (venue_order_id, menu_item_id, line_no, item_name_at_order, unit_price_cents,
      currency, quantity, modifiers_total_cents, line_total_cents, discount_cents, notes)
    SELECT v_order_id, l.menu_item_id, l.line_no, l.item_name_at_order, l.unit_price_cents,
      l.currency, l.quantity, l.modifiers_total_cents, l.line_total_cents, l.discount_cents, l.notes
    FROM jsonb_populate_record(NULL::public.venue_order_items, v_line) l
    RETURNING id INTO v_item_id;
    INSERT INTO public.venue_order_item_modifiers (venue_order_item_id, menu_modifier_id, group_name_at_order,
      modifier_name_at_order, price_delta_cents, currency)
    SELECT v_item_id, m.menu_modifier_id, m.group_name_at_order, m.modifier_name_at_order, m.price_delta_cents, m.currency
    FROM jsonb_populate_recordset(NULL::public.venue_order_item_modifiers, COALESCE(v_line->'modifiers', '[]'::jsonb)) m;
  END LOOP;

  -- A paid guest order takes its stock when the payment is confirmed.
  IF p_order->>'source' = 'staff' OR (p_order->>'total_cents')::integer = 0 THEN
    RETURN public.issue_5022_order_take_stock(v_order_id);
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_till_checks(p_venue_id uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_day date;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT public.issue_4490_till_enabled(p_venue_id) THEN
    RAISE EXCEPTION 'till_not_enabled' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.issue_4490_can_sell(p_venue_id, p_actor) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  v_day := public.issue_4490_till_business_date(p_venue_id, now());
  RETURN jsonb_build_object(
    'businessDate', v_day,
    'open', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'id', s.id, 'checkLabel', s.check_label,
          'spotLabel', (SELECT q.label FROM public.qr_spots q WHERE q.id = s.qr_spot_id),
          'serverUserId', s.server_user_id, 'state', s.state, 'currency', s.currency,
          'totalDueMinor', s.total_due_minor, 'paidMinor', s.paid_minor, 'createdAt', s.created_at,
          'version', s.version,
          'waitingForPayment', EXISTS (SELECT 1 FROM public.venue_till_payments p
                                       WHERE p.sale_id = s.id AND p.state = 'pending'))
        ORDER BY s.created_at)
      FROM public.venue_till_sales s
      WHERE s.venue_id = p_venue_id AND s.state IN ('open', 'paying')), '[]'::jsonb),
    'paid', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'id', s.id, 'checkLabel', s.check_label,
          'spotLabel', (SELECT q.label FROM public.qr_spots q WHERE q.id = s.qr_spot_id),
          'serverUserId', s.server_user_id, 'state', s.state, 'currency', s.currency,
          'totalDueMinor', s.total_due_minor, 'paidMinor', s.paid_minor, 'paidAt', x.paid_at)
        ORDER BY x.paid_at DESC)
      FROM public.venue_till_sales s
      -- #5022: a check closed with nothing on it is listed only when a guest's
      -- payment lands on it afterwards, so that money can be found and refunded.
      CROSS JOIN LATERAL (
        SELECT COALESCE(s.paid_at, (SELECT max(p.paid_at) FROM public.venue_till_payments p
                                    WHERE p.sale_id = s.id AND p.business_date = v_day)) AS paid_at) x
      WHERE s.venue_id = p_venue_id AND s.state IN ('paid', 'refunded', 'partially_refunded', 'voided')
        AND (s.business_date = v_day OR (s.state = 'voided' AND x.paid_at IS NOT NULL))), '[]'::jsonb));
END;
$function$;

-- Close a check with nothing on it. Refused, changing nothing, while anything
-- is due, was paid, or is still live in the sitting: a line, an unsent round, a
-- guest's own order, a bill on a phone (till_check_not_empty).
--
-- Locks: the sitting, then the check. The sitting is locked FOR UPDATE, which
-- an order being written there conflicts with (its foreign key), so the order is
-- either seen here and refuses the close, or waits and reads the closed sitting.
-- issue_5022_lock_sitting is not used: it takes nothing on a check the Till
-- holds, because Till calls lock the check before the sitting. So the check is
-- taken without waiting: a Till call that has it is changing the check
-- (till_check_changed), and neither ever waits for the other.
CREATE FUNCTION public.issue_5022_till_close_empty(p_sale_id uuid, p_actor uuid, p_expected_version integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_sale public.venue_till_sales%ROWTYPE;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_sale_id IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'till_invalid_payload' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.venue_order_sessions os
  WHERE os.id = (SELECT s.session_id FROM public.venue_till_sales s WHERE s.id = p_sale_id)
  FOR UPDATE;
  BEGIN
    PERFORM 1 FROM public.venue_till_sales s WHERE s.id = p_sale_id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'till_check_changed' USING ERRCODE = 'PT409';
  END;
  v_sale := public.issue_4490_till_lock(p_sale_id, p_actor, NULL);
  -- A close that already went through: nothing more happens.
  IF v_sale.state = 'voided' THEN
    RETURN public.issue_4490_till_sale_projection(v_sale.id) || jsonb_build_object('replayed', true, 'closed', true);
  END IF;
  IF p_expected_version <> v_sale.version THEN
    RAISE EXCEPTION 'till_check_changed' USING ERRCODE = 'PT409';
  END IF;
  IF public.issue_4490_till_release_stale(v_sale.id) > 0 THEN
    SELECT * INTO v_sale FROM public.venue_till_sales WHERE id = v_sale.id FOR UPDATE;
  END IF;
  IF v_sale.state = 'paying'
     OR EXISTS (SELECT 1 FROM public.venue_till_payments p WHERE p.sale_id = v_sale.id AND p.state = 'pending') THEN
    RAISE EXCEPTION 'till_payment_in_progress' USING ERRCODE = 'PT409';
  END IF;
  IF v_sale.state <> 'open' THEN
    RAISE EXCEPTION 'till_check_closed' USING ERRCODE = 'PT409';
  END IF;
  -- Every order of the sitting is over, whether or not the check lists it. (A
  -- Till payment's own row is not an order; payments are read below.) Read
  -- before the reprice, which would wait for an order being changed.
  IF EXISTS (SELECT 1 FROM public.venue_orders o
             WHERE o.session_id = v_sale.session_id AND o.till_payment_id IS NULL
               AND o.fulfillment_status <> 'cancelled' AND o.payment_status <> 'cancelled') THEN
    RAISE EXCEPTION 'till_check_not_empty' USING ERRCODE = 'PT409';
  END IF;
  v_sale := public.issue_4490_till_reprice(v_sale.id);
  IF v_sale.total_due_minor <> 0 OR v_sale.paid_minor <> 0 OR v_sale.overpaid_minor <> 0 OR v_sale.credit_minor <> 0
     OR EXISTS (SELECT 1 FROM public.venue_till_lines l WHERE l.sale_id = v_sale.id AND l.state <> 'voided')
     OR EXISTS (SELECT 1 FROM public.venue_till_payments p
                WHERE p.sale_id = v_sale.id AND p.state IN ('paid', 'partially_refunded', 'refunded')) THEN
    RAISE EXCEPTION 'till_check_not_empty' USING ERRCODE = 'PT409';
  END IF;
  UPDATE public.venue_till_sales
  SET state = 'voided', voided_at = now(), voided_by_user_id = p_actor, version = version + 1, updated_at = now()
  WHERE id = v_sale.id;
  -- The sitting ends with its check. One the Till opened never had a tab, so it
  -- takes the person who opened the check.
  UPDATE public.venue_order_sessions
  SET tab_state = 'voided', opened_by_user_id = COALESCE(opened_by_user_id, v_sale.opened_by_user_id),
      closed_at = now(), closed_by_user_id = p_actor, updated_at = now()
  WHERE id = v_sale.session_id;
  PERFORM public.issue_4490_floor_audit(v_sale.brand_id, p_actor, public.issue_4490_pin_current_device(p_actor),
    'till.void', 'venue_till_sale', v_sale.id::text,
    jsonb_build_object('sale_id', v_sale.id, 'venue_id', v_sale.venue_id, 'kind', 'check',
      'amount_minor', 0, 'reason', 'Closed with nothing on it'));
  RETURN public.issue_4490_till_sale_projection(v_sale.id) || jsonb_build_object('replayed', false, 'closed', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_till_close_empty(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_till_close_empty(uuid, uuid, integer) TO service_role;
