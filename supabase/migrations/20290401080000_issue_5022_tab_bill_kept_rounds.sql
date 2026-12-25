-- Issue #5022: a tab's bill covers the rounds the guest is keeping.
--
-- A round cancelled before it was paid is on no bill: the tab close (at the
-- venue and by phone), the bill sent to the phone, its resend and the amount
-- the staff screen shows all read one rule, issue_5022_round_on_tab_bill.
--   * Closing the tab marks the kept rounds paid and the cancelled ones
--     cancelled, whichever way it was paid.
--   * A tab with nothing to pay closes at zero, with no phone bill.
--   * A round on a bill that is out on the guest's phone cannot be cancelled
--     (round_on_sent_bill). A bill that failed no longer holds its rounds; if
--     it is paid late and covers more than the rounds kept, it is refunded in
--     full and the tab stays open for payment.
--   * A round is added in one step, under the sitting's lock: the sitting is
--     still open, the order and its lines are written, its stock is taken
--     (issue_5022_add_round). Once the bill is going out it is refused.
--   * An order whose card was declined and is then paid counts its discount
--     use again (issue_5022_count_late_uses).
--   * The staff screen's figures also carry what the phone would charge, with
--     the fees and tax the brand passes on (issue_5022_tab_phone_bill).
-- A guest's own order cancelled before its payment arrived follows the same
-- rule as a late bill: the payment is refunded in full, once, on either
-- provider, and it takes no stock, uses no discount and earns no referral.
-- Invariant I-5022-TAB-BILL-IS-THE-KEPT-ROUNDS.
-- Functions are re-created from their latest definitions; signatures and
-- grants are unchanged.

-- The one rule: an unpaid round of the tab that was not cancelled. The bill
-- itself (tab_settlement) is not a round.
CREATE OR REPLACE FUNCTION public.issue_5022_round_on_tab_bill(p_order public.venue_orders)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT p_order.money_path = 'venue_collected'
     AND p_order.payment_status = 'pending'
     AND p_order.fulfillment_status <> 'cancelled'
     AND coalesce(p_order.metadata->>'tab_settlement', '') <> 'true';
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_round_on_tab_bill(public.venue_orders) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_round_on_tab_bill(public.venue_orders) TO service_role;

-- The tab is closing: rounds cancelled before they were paid never will be.
CREATE OR REPLACE FUNCTION public.issue_5022_retire_cancelled_rounds(p_session_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  UPDATE public.venue_orders o
     SET payment_status = 'cancelled', cancelled_at = coalesce(o.cancelled_at, now())
   WHERE o.session_id = p_session_id
     AND o.money_path = 'venue_collected'
     AND o.payment_status = 'pending'
     AND o.fulfillment_status = 'cancelled'
     AND coalesce(o.metadata->>'tab_settlement', '') <> 'true';
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_retire_cancelled_rounds(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_retire_cancelled_rounds(uuid) TO service_role;

-- A change to a sitting's rounds takes the sitting first, as the tab close and
-- the bill do, so it cannot cross a bill going out or being paid. Not on a
-- check the running Till holds: the close is refused there (tab_on_till), and
-- the Till has its own order of locks. With the Till off, or on for a tab that
-- never had a Till row, the lock is taken.
CREATE OR REPLACE FUNCTION public.issue_5022_lock_sitting(p_session_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT 1 FROM public.venue_order_sessions s
  WHERE s.id = p_session_id
    AND NOT (public.issue_4490_till_enabled(s.venue_id)
             AND EXISTS (SELECT 1 FROM public.venue_till_sales t WHERE t.session_id = s.id))
  FOR NO KEY UPDATE;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_lock_sitting(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_lock_sitting(uuid) TO service_role;

-- An order joins its sitting in one transaction: the sitting is locked (the
-- lock the close and the bill take) and still takes orders, the order, its
-- lines and their choices are written, and a staff or free order takes its
-- stock. So a round is either on the bill or refused, and a round refused for
-- stock was never on a bill. p_order's keys are venue_orders columns.
--   {ok: true} | {ok: false, reason: session_not_addable, tabState}
--   | {ok: false, reason: item_sold_out, itemName, left}
CREATE OR REPLACE FUNCTION public.issue_5022_add_round(p_order jsonb, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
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
  -- Read after the lock, so it sees a close that finished first.
  SELECT s.tab_state INTO v_tab_state FROM public.venue_order_sessions s
  WHERE s.id = v_session_id AND s.brand_id = (p_order->>'brand_id')::uuid
    AND s.venue_id = (p_order->>'venue_id')::uuid;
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
REVOKE ALL ON FUNCTION public.issue_5022_add_round(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_add_round(jsonb, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.biz_venue_tab_close(p_session_id uuid, p_settlement_method text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_session public.venue_order_sessions%ROWTYPE;
  v_uid uuid := auth.uid();
  v_subtotal int;
  v_service_charge int;
  v_tip int;
  v_order_ids uuid[];
  v_non_collected int;
  v_generation bigint;
  v_method text := p_settlement_method;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF p_settlement_method NOT IN ('bill_to_phone','venue_collected') THEN
    -- `per_round` is deliberately rejected: a per-round session never opens.
    RAISE EXCEPTION 'invalid_settlement_method' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_session FROM public.venue_order_sessions
   WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'session_not_found' USING ERRCODE = 'P0002'; END IF;
  IF public.biz_brand_effective_rank_for_caller(v_session.brand_id)
     < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_session.tab_state NOT IN ('open','settling') THEN
    RAISE EXCEPTION 'tab_not_open' USING ERRCODE = 'P0001';
  END IF;
  -- #4490 spec 08 O1 fix 1: one bill, one owner. While the Till runs at the
  -- venue it takes the money; a check holding Till money is never closed here.
  IF public.issue_4490_till_enabled(v_session.venue_id) OR EXISTS (
       SELECT 1 FROM public.venue_till_sales s
       JOIN public.venue_till_payments p ON p.sale_id = s.id
       WHERE s.session_id = p_session_id AND p.state NOT IN ('cancelled', 'failed')) THEN
    RAISE EXCEPTION 'tab_on_till' USING ERRCODE = 'P0001';
  END IF;

  -- Every unsettled child of an open tab carries the venue_collected shape
  -- (see the venue-order-staff `create` note: at create NO money has moved and
  -- Mingla has taken nothing, so `venue_collected` is the literally-true shape,
  -- and it is the ONLY shape P-3 CHECK 4 permits without a provider). A tab
  -- holding an already-charged Mingla-path order cannot be bulk-settled — that
  -- would silently strand a real charge.
  SELECT count(*) INTO v_non_collected
    FROM public.venue_orders o
   WHERE o.session_id = p_session_id
     AND o.money_path <> 'venue_collected'
     AND o.payment_status NOT IN ('cancelled','refunded')
     AND coalesce(o.metadata->>'tab_settlement', '') <> 'true';
  IF v_non_collected > 0 THEN
    RAISE EXCEPTION 'tab_has_mingla_orders' USING ERRCODE = 'P0001';
  END IF;

  -- The rounds to pay for (#5022: the kept ones).
  SELECT coalesce(sum(o.subtotal_cents), 0),
         coalesce(sum(o.service_charge_cents), 0),
         coalesce(sum(o.tip_cents), 0),
         coalesce(array_agg(o.id ORDER BY o.created_at), ARRAY[]::uuid[])
    INTO v_subtotal, v_service_charge, v_tip, v_order_ids
    FROM public.venue_orders o
   WHERE o.session_id = p_session_id
     AND public.issue_5022_round_on_tab_bill(o);

  -- #5022: nothing to pay means nothing to send. The tab closes at zero here.
  IF v_subtotal + v_service_charge + v_tip = 0 THEN
    v_method := 'venue_collected';
  END IF;

  IF v_method = 'venue_collected' THEN
    -- #1792 (c) — a settlement instrument stranded by a failed provider call is
    -- a BILL FOR THESE ROUNDS, not another round. Marking it paid beside the
    -- rounds it copies would book the table's money twice.
    --
    -- Which way it resolves depends on whether a provider was ever called, and
    -- that distinction is the whole point of `money_path`:
    --   * still `venue_collected` -> the insert landed, the provider call did
    --     not. No bill exists anywhere. Cancel it.
    --   * already `mingla` -> a PaymentIntent or Paystack transaction is LIVE on
    --     the guest's phone. Cancelling it here would leave the venue taking
    --     cash while a chargeable bill is still out. REFUSE, and say so: the
    --     venue finishes the bill it sent or the guest lets it lapse.
    SELECT count(*) INTO v_non_collected
      FROM public.venue_orders o
     WHERE o.session_id = p_session_id
       AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
       AND o.money_path = 'mingla'
       AND o.payment_status = 'pending';
    IF v_non_collected > 0 THEN
      RAISE EXCEPTION 'tab_bill_already_sent' USING ERRCODE = 'P0001';
    END IF;
    -- #4490: a card bill marked failed can still be paid on the same
    -- PaymentIntent. Until the edge has cancelled it at Stripe
    -- (issue_4490_mark_card_bill_cancelled), taking cash could charge the
    -- guest twice. A plain read: no order lock (finalize locks the order,
    -- then this session).
    IF EXISTS (
      SELECT 1 FROM public.venue_orders o
       WHERE o.session_id = p_session_id
         AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
         AND o.money_path = 'mingla'
         AND o.provider = 'stripe'
         AND o.payment_status = 'failed'
         AND o.stripe_payment_intent_id IS NOT NULL
         AND NOT (coalesce(o.metadata, '{}'::jsonb) ? 'provider_cancelled_at')
         -- A bill whose provider money is already under review (a mismatch:
         -- the money moved, but not as billed) is not "open": nothing more can
         -- be charged on it, and refusing would wedge the tab.
         AND NOT (coalesce(o.metadata, '{}'::jsonb) ? 'provider_money_review')) THEN
      RAISE EXCEPTION 'tab_card_bill_open' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.venue_orders
       SET payment_status = 'cancelled', cancelled_at = coalesce(cancelled_at, now()),
           fulfillment_status = 'cancelled'
     WHERE session_id = p_session_id
       AND coalesce(metadata->>'tab_settlement', '') = 'true'
       AND money_path = 'venue_collected'
       AND payment_status = 'pending';
    -- #1792 (b) — and it is never counted among the rounds being settled.
    UPDATE public.venue_orders o
       SET payment_status = 'paid', confirmed_at = coalesce(o.confirmed_at, now())
     WHERE o.session_id = p_session_id
       AND public.issue_5022_round_on_tab_bill(o);
    PERFORM public.issue_5022_retire_cancelled_rounds(p_session_id);
    UPDATE public.venue_order_sessions
       SET tab_state = 'closed', settlement_method = 'venue_collected',
           closed_at = now(), closed_by_user_id = v_uid
     WHERE id = p_session_id;
    RETURN jsonb_build_object(
      'sessionId', p_session_id, 'tabState', 'closed',
      'settlementMethod', 'venue_collected',
      'outstandingSubtotalCents', 0, 'outstandingServiceChargeCents', 0,
      'outstandingTipCents', 0, 'orderIds', '[]'::jsonb,
      'currency', v_session.currency);
  END IF;

  -- bill_to_phone: the tab sits at `settling` until the ONE settlement order the
  -- caller mints reaches payment_status='paid'. NO money moves inside this RPC.
  -- The three sums are returned SEPARATELY, never pre-added, because the tip
  -- must never enter the settlement order's fee basis
  -- (I-PROPOSED-1767-NO-CUT-OF-A-TIP): the caller feeds
  -- subtotal + service_charge to the engine and adds the tip last.
  --
  -- #1792 (a) — THE SETTLEMENT ROW IS NOT A ROUND. It is inserted in the
  -- venue_collected shape and only then moved onto the Mingla rail, so a failed
  -- provider call leaves one sitting in exactly the shape this sum matches. Left
  -- in, a retried close bills the table for its rounds plus a copy of its own
  -- bill. issue_5022_round_on_tab_bill leaves it out of the sums above.
  -- #4490 — every bill_to_phone close is a new generation of the tab, counted
  -- under the session lock taken above. The caller hands it back to the
  -- reopen: only the latest close may reopen the tab after a refusal.
  UPDATE public.venue_order_sessions
     SET tab_state = 'settling', settlement_method = 'bill_to_phone',
         close_generation = close_generation + 1
   WHERE id = p_session_id
  RETURNING close_generation INTO v_generation;

  RETURN jsonb_build_object(
    'sessionId', p_session_id, 'tabState', 'settling',
    'settlementMethod', 'bill_to_phone',
    'closeGeneration', v_generation,
    'outstandingSubtotalCents', v_subtotal,
    'outstandingServiceChargeCents', v_service_charge,
    'outstandingTipCents', v_tip,
    'orderIds', to_jsonb(v_order_ids),
    'currency', v_session.currency, 'venueId', v_session.venue_id,
    'brandId', v_session.brand_id, 'qrSpotId', v_session.qr_spot_id);
END;
$function$;

-- What a bill to the guest's phone charges for these amounts, line by line:
-- billToPhone's pricing (venue-order-staff, computeVenueOrderMoney), through
-- the same pricing inputs and the shared compute_all_in_cents. Null when the
-- brand has no currency to charge in: the bill is refused then too.
CREATE OR REPLACE FUNCTION public.issue_5022_tab_phone_bill(
  p_brand_id uuid, p_venue_id uuid, p_subtotal_cents integer, p_service_charge_cents integer, p_tip_cents integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'subtotalCents', p_subtotal_cents,
    'serviceChargeCents', p_service_charge_cents,
    'feesAndTaxCents', b.buyer - p_subtotal_cents - p_service_charge_cents + t.tax,
    'tipCents', p_tip_cents,
    'totalCents', b.buyer + t.tax + p_tip_cents,
    'currency', upper(btrim(i.pricing_currency)))
  FROM public.resolve_brand_pricing_inputs(p_brand_id, p_venue_id) i
  -- 300: MINGLA_SERVICE_FEE_BPS.
  CROSS JOIN LATERAL (SELECT public.compute_all_in_cents(
    p_subtotal_cents + p_service_charge_cents, i.pass_mingla_fee, i.pass_service_fee,
    i.effective_take_rate_bps, 300) AS buyer) b
  -- Only Nigerian VAT (Paystack) is added on top; elsewhere tax is inside the price.
  CROSS JOIN LATERAL (SELECT CASE
    WHEN i.pass_tax AND lower(btrim(i.payment_provider)) = 'paystack'
      THEN round(b.buyer::numeric * coalesce(i.vat_rate_bps, 0) / 10000)::integer
    ELSE 0 END AS tax) t
  WHERE length(btrim(i.pricing_currency)) = 3;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_tab_phone_bill(uuid, uuid, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_tab_phone_bill(uuid, uuid, integer, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.biz_venue_tab_summaries(p_brand_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF NOT public.biz_is_brand_member_for_read_for_caller(p_brand_id) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(jsonb_agg(row_to_json(t)::jsonb ORDER BY t."openedAt"), '[]'::jsonb)
    INTO v_rows
  FROM (
    SELECT
      s.id                                   AS "sessionId",
      s.venue_id                             AS "venueId",
      s.qr_spot_id                           AS "qrSpotId",
      s.tab_state                            AS "tabState",
      s.currency                             AS "currency",
      s.opened_at                            AS "openedAt",
      s.last_order_at                        AS "lastOrderAt",
      s.party_size_claimed                   AS "partySizeClaimed",
      coalesce(agg.spot_label, spot.label)   AS "spotLabel",
      coalesce(agg.round_count, 0)           AS "roundCount",
      coalesce(agg.subtotal_cents, 0)        AS "outstandingSubtotalCents",
      coalesce(agg.service_charge_cents, 0)  AS "outstandingServiceChargeCents",
      coalesce(agg.tip_cents, 0)             AS "outstandingTipCents",
      coalesce(agg.total_cents, 0)           AS "outstandingTotalCents",
      -- #5022: what the guest's phone is charged. A bill already out says so
      -- itself, and so does one whose card was declined: trying again charges
      -- that same bill. Otherwise it is priced as the bill would be.
      coalesce(bill.sent, public.issue_5022_tab_phone_bill(
        s.brand_id, s.venue_id, coalesce(agg.subtotal_cents, 0),
        coalesce(agg.service_charge_cents, 0), coalesce(agg.tip_cents, 0))) AS "phoneBill"
    FROM public.venue_order_sessions s
    LEFT JOIN public.qr_spots spot ON spot.id = s.qr_spot_id
    LEFT JOIN LATERAL (
      SELECT count(*)::int                      AS round_count,
             sum(o.subtotal_cents)::int         AS subtotal_cents,
             sum(o.service_charge_cents)::int   AS service_charge_cents,
             sum(o.tip_cents)::int              AS tip_cents,
             sum(o.total_cents)::int            AS total_cents,
             max(o.spot_label_at_order)         AS spot_label
        FROM public.venue_orders o
       WHERE o.session_id = s.id
         -- The rule the close and the phone bill use (#5022).
         AND public.issue_5022_round_on_tab_bill(o)
    ) agg ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object(
               'subtotalCents', b.subtotal_cents,
               'serviceChargeCents', b.service_charge_cents,
               'feesAndTaxCents', b.buyer_subtotal_cents - b.subtotal_cents - b.service_charge_cents + b.tax_amount_cents,
               'tipCents', b.tip_cents,
               'totalCents', b.total_cents,
               'currency', b.currency) AS sent
        FROM public.venue_orders b
       WHERE b.session_id = s.id AND s.tab_state = 'settling'
         AND b.metadata->>'tab_settlement' = 'true'
         AND b.money_path = 'mingla'
         AND (b.payment_status = 'pending'
              OR (b.payment_status = 'failed'
                  AND (b.stripe_payment_intent_id IS NOT NULL OR b.paystack_reference IS NOT NULL)
                  AND NOT coalesce(b.metadata, '{}'::jsonb) ?| ARRAY['provider_cancelled_at', 'provider_money_review']))
       ORDER BY b.created_at DESC
       LIMIT 1
    ) bill ON true
    WHERE s.brand_id = p_brand_id
      AND s.tab_state IN ('open','settling')
  ) t;

  RETURN jsonb_build_object('tabs', v_rows);
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3645_tab_send_bill(p_session_id uuid, p_order_id uuid, p_reprice jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_session public.venue_order_sessions%ROWTYPE;
  v_order public.venue_orders%ROWTYPE;
  v_new public.venue_orders%ROWTYPE;
  v_rounds_subtotal integer;
  v_rounds_tip integer;
  v_rounds_service_charge integer;
  v_allowed constant text[] := ARRAY[
    'money_path', 'provider', 'stripe_account_id', 'currency',
    'subtotal_cents', 'service_charge_cents', 'tip_cents',
    'effective_take_rate_bps', 'service_fee_bps', 'mingla_fee_cents',
    'platform_service_fee_cents', 'pass_mingla_fee', 'pass_service_fee',
    'pass_tax', 'buyer_subtotal_cents', 'tax_amount_cents', 'total_cents',
    'pricing_breakdown', 'buyer_name', 'buyer_email', 'buyer_phone_e164',
    'buyer_status_token_hash', 'metadata'];
BEGIN
  IF p_reprice IS NULL OR jsonb_typeof(p_reprice) <> 'object'
     OR p_reprice->>'money_path' IS DISTINCT FROM 'mingla'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_reprice) k WHERE k <> ALL (v_allowed))
     OR (p_reprice ? 'metadata' AND jsonb_typeof(p_reprice->'metadata') <> 'object') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_reprice');
  END IF;

  -- Session first, then the order (the biz_venue_tab_close order).
  SELECT * INTO v_session FROM public.venue_order_sessions
  WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND
     OR v_session.tab_state IS DISTINCT FROM 'settling'
     OR v_session.settlement_method IS DISTINCT FROM 'bill_to_phone' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tab_not_settling');
  END IF;

  -- NOWAIT: pg_venue_order_finalize_payment locks the order, then the session.
  -- A retried close while the guest is paying that same bill would otherwise
  -- deadlock; the payment wins and the caller hears order_busy.
  BEGIN
    SELECT * INTO v_order FROM public.venue_orders WHERE id = p_order_id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_busy');
  END;
  IF NOT FOUND
     OR v_order.session_id IS DISTINCT FROM p_session_id
     OR coalesce(v_order.metadata->>'tab_settlement', '') <> 'true' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_not_sendable');
  END IF;
  IF v_order.money_path = 'mingla' AND v_order.payment_status IN ('failed', 'cancelled') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_failed');
  END IF;
  IF v_order.money_path NOT IN ('venue_collected', 'mingla')
     OR v_order.payment_status IS DISTINCT FROM 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_not_sendable');
  END IF;

  -- The keys are column names; a column the reprice leaves out keeps its value.
  v_new := jsonb_populate_record(v_order, p_reprice - 'metadata');

  -- The bill must be for the tab as it stands now, under this session lock. A
  -- slow close can carry totals from before a reopen and a new round; its late
  -- insert then finds the newer close's settlement order, and pricing that
  -- one with the old totals would under-bill the guest while finalize pays
  -- every round. The rounds are summed exactly as biz_venue_tab_close's
  -- bill_to_phone arm sums them (#5022: issue_5022_round_on_tab_bill, so a
  -- cancelled round is on neither). #5022: the service charge is the rounds'
  -- too; 0 is what an edge deployed before this migration's own sends.
  SELECT coalesce(sum(o.subtotal_cents), 0), coalesce(sum(o.tip_cents), 0),
         coalesce(sum(o.service_charge_cents), 0)
    INTO v_rounds_subtotal, v_rounds_tip, v_rounds_service_charge
    FROM public.venue_orders o
   WHERE o.session_id = p_session_id
     AND public.issue_5022_round_on_tab_bill(o);
  IF v_new.subtotal_cents IS DISTINCT FROM v_rounds_subtotal
     OR v_new.tip_cents IS DISTINCT FROM v_rounds_tip
     OR coalesce(v_new.service_charge_cents, 0) NOT IN (0, v_rounds_service_charge) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'totals_changed');
  END IF;

  -- #4490: a bill already on the Mingla rail is RESUMED, never sent again.
  -- Re-pricing it rewrote the buyer and status-token columns, and the edge then
  -- minted a second Paystack reference (the guest's earlier link was charged
  -- but matched no order) or sent Stripe changed parameters under the same
  -- idempotency key (the live bill was marked failed). The totals check above
  -- still runs first, so a stale close with old totals is still refused.
  IF v_order.money_path = 'mingla' THEN
    RETURN jsonb_build_object('ok', true, 'resume', true);
  END IF;

  -- In ONE update, provider included, so the row is never a Mingla order
  -- without a provider (venue_orders_money_path_shape). subtotal_cents rides
  -- with the fees, so the generated fee basis is the one they were priced on.
  UPDATE public.venue_orders
  SET money_path = v_new.money_path,
      provider = v_new.provider,
      stripe_account_id = v_new.stripe_account_id,
      currency = v_new.currency,
      subtotal_cents = v_new.subtotal_cents,
      service_charge_cents = v_new.service_charge_cents,
      tip_cents = v_new.tip_cents,
      effective_take_rate_bps = v_new.effective_take_rate_bps,
      service_fee_bps = v_new.service_fee_bps,
      mingla_fee_cents = v_new.mingla_fee_cents,
      platform_service_fee_cents = v_new.platform_service_fee_cents,
      pass_mingla_fee = v_new.pass_mingla_fee,
      pass_service_fee = v_new.pass_service_fee,
      pass_tax = v_new.pass_tax,
      buyer_subtotal_cents = v_new.buyer_subtotal_cents,
      tax_amount_cents = v_new.tax_amount_cents,
      total_cents = v_new.total_cents,
      pricing_breakdown = v_new.pricing_breakdown,
      buyer_name = v_new.buyer_name,
      buyer_email = v_new.buyer_email,
      buyer_phone_e164 = v_new.buyer_phone_e164,
      buyer_status_token_hash = v_new.buyer_status_token_hash,
      -- Merged, never replaced (the #1792 marker trigger holds the same line).
      metadata = coalesce(metadata, '{}'::jsonb) || coalesce(p_reprice->'metadata', '{}'::jsonb)
  WHERE id = p_order_id;

  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- A declined card gives an order's discount uses back (and a hold can lapse
-- while the guest pays). When that order is paid after all, its uses count
-- again. The money is taken, so the limit never refuses it: as for a late
-- ticket payment (issue_3872_copy_session_totals_to_order), usage is counted
-- without this order under the discount's lock, an overrun is noted on the
-- use, and a discount that has now run out ends.
CREATE OR REPLACE FUNCTION public.issue_5022_count_late_uses(p_order_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ids uuid[];
  v_late record;
  v_units bigint;
  v_uses bigint;
  v_buyer bigint;
BEGIN
  SELECT array_agg(DISTINCT u.discount_id ORDER BY u.discount_id) INTO v_ids
  FROM public.discount_uses u
  WHERE u.checkout_kind = 'venue_order' AND u.checkout_ref_id = p_order_id
    AND (u.status = 'released' OR (u.status = 'reserved' AND u.expires_at <= now()));
  IF v_ids IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM public.issue_3872_lock_limited_discounts(v_ids);
  FOR v_late IN
    SELECT u.id, u.units, u.buyer_email_norm, u.buyer_phone_e164, u.buyer_user_id,
      u.discount_id, d.ends_after_count, d.max_total_uses, d.max_uses_per_buyer
    FROM public.discount_uses u
    JOIN public.brand_discounts d ON d.id = u.discount_id
    WHERE u.checkout_kind = 'venue_order' AND u.checkout_ref_id = p_order_id
      AND (u.status = 'released' OR (u.status = 'reserved' AND u.expires_at <= now()))
    ORDER BY u.discount_id
  LOOP
    SELECT
      COALESCE(sum(CASE WHEN o.status = 'consumed' THEN o.units - o.returned_units ELSE o.units END), 0),
      count(*) FILTER (WHERE o.status = 'reserved' OR o.returned_at IS NULL),
      count(*) FILTER (WHERE (o.status = 'reserved' OR o.returned_at IS NULL)
        AND ((v_late.buyer_email_norm IS NOT NULL AND o.buyer_email_norm = v_late.buyer_email_norm)
          OR (v_late.buyer_phone_e164 IS NOT NULL AND o.buyer_phone_e164 = v_late.buyer_phone_e164)
          OR (v_late.buyer_user_id IS NOT NULL AND o.buyer_user_id = v_late.buyer_user_id)))
      INTO v_units, v_uses, v_buyer
    FROM public.discount_uses o
    WHERE o.discount_id = v_late.discount_id AND o.id <> v_late.id
      AND (o.status = 'consumed' OR (o.status = 'reserved' AND o.expires_at > now()));
    UPDATE public.discount_uses
    SET status = 'consumed', consumed_at = now(), released_at = NULL, order_id = p_order_id,
        over_limit_units = CASE WHEN v_late.ends_after_count IS NULL THEN 0
          ELSE GREATEST(0, LEAST(v_late.units, v_units + v_late.units - v_late.ends_after_count))::integer END,
        over_limit_uses = (v_late.max_total_uses IS NOT NULL AND v_uses + 1 > v_late.max_total_uses)
          OR (v_late.max_uses_per_buyer IS NOT NULL AND v_buyer + 1 > v_late.max_uses_per_buyer)
    WHERE id = v_late.id;
  END LOOP;
  PERFORM public.issue_4624_settle_discount_limits(v_ids, now(), true);
  RETURN cardinality(v_ids);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_count_late_uses(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_5022_count_late_uses(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.pg_venue_order_finalize_payment(p_order_id uuid, p_provider text, p_paid_amount_cents integer, p_currency text, p_payment_intent_id text DEFAULT NULL::text, p_charge_id text DEFAULT NULL::text, p_provider_fee_cents integer DEFAULT NULL::integer, p_provider_balance_transaction_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_order public.venue_orders%ROWTYPE;
  v_session public.venue_order_sessions%ROWTYPE;
  v_is_settlement boolean;
  v_till jsonb;
  v_channel text;
  v_short uuid[];
  v_tab_closed boolean := false;
  v_late_refund jsonb;
  v_kept_subtotal bigint := 0;
  v_kept_tip bigint := 0;
  v_cancelled boolean;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_provider NOT IN ('stripe','paystack') THEN
    RAISE EXCEPTION 'invalid_provider' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.venue_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('matched', false, 'status', 'not_found');
  END IF;

  -- N147 (#4490): the provider evidence must belong to THIS order. A Paystack
  -- reference is the order's own paystack_reference; a Stripe payment intent,
  -- once recorded, must match. Refused before any write (no caller sends a
  -- foreign reference today: webhook and return both look the order up by it).
  IF p_provider = 'paystack'
     AND (p_payment_intent_id IS NULL OR v_order.paystack_reference IS DISTINCT FROM p_payment_intent_id) THEN
    RETURN jsonb_build_object('matched', false, 'status', 'reference_mismatch');
  END IF;
  IF p_provider = 'stripe' AND p_payment_intent_id IS NOT NULL
     AND v_order.stripe_payment_intent_id IS NOT NULL
     AND v_order.stripe_payment_intent_id <> p_payment_intent_id THEN
    RETURN jsonb_build_object('matched', false, 'status', 'reference_mismatch');
  END IF;

  -- A venue-collected order has no provider and never reaches this path.
  IF v_order.money_path <> 'mingla' THEN
    RETURN jsonb_build_object('matched', false, 'status', 'not_a_mingla_order');
  END IF;

  -- #4490 08-O5 fix 3 (P9): any state after payment is a replay.
  IF v_order.payment_status IN ('paid', 'partial_refund', 'refunded')
     OR (v_order.payment_status = 'cancelled' AND v_order.confirmed_at IS NOT NULL) THEN
    RETURN jsonb_build_object(
      'matched', true, 'status', 'replayed', 'orderId', v_order.id,
      'brandId', v_order.brand_id);
  END IF;

  IF p_paid_amount_cents IS DISTINCT FROM v_order.total_cents
     OR upper(coalesce(p_currency,'')) <> v_order.currency THEN
    -- #4490: the provider took this money; keep what it said.
    UPDATE public.venue_orders
       SET payment_status = 'failed', failed_at = now(),
           metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
             'provider_money_review', jsonb_build_object(
               'reason', 'amount_or_currency_mismatch',
               'provider', p_provider,
               'paidAmountCents', p_paid_amount_cents,
               'currency', upper(coalesce(p_currency, '')),
               'reference', p_payment_intent_id,
               'at', now()))
     WHERE id = p_order_id;
    RETURN jsonb_build_object(
      'matched', true, 'status', 'amount_or_currency_mismatch',
      'orderId', v_order.id, 'brandId', v_order.brand_id);
  END IF;

  -- #5022: cancelled before this payment arrived, so it buys nothing (refunded
  -- in full below) and uses no discount. A tab's bill and a Till payment have
  -- their own late rules, below.
  v_cancelled := v_order.fulfillment_status = 'cancelled' AND v_order.confirmed_at IS NULL
    AND v_order.till_payment_id IS NULL
    AND coalesce(v_order.metadata->>'tab_settlement', '') <> 'true';
  IF v_cancelled THEN
    UPDATE public.discount_uses SET status = 'released', released_at = now()
     WHERE checkout_kind = 'venue_order' AND checkout_ref_id = p_order_id AND status = 'reserved';
  ELSE
    -- #5022: a use given back when the card was declined counts again.
    PERFORM public.issue_5022_count_late_uses(p_order_id);
  END IF;

  UPDATE public.venue_orders
     SET payment_status = 'paid',
         confirmed_at = coalesce(confirmed_at, now()),
         provider = p_provider,
         stripe_payment_intent_id = coalesce(stripe_payment_intent_id, p_payment_intent_id),
         stripe_charge_id = coalesce(stripe_charge_id, p_charge_id)
   WHERE id = p_order_id;

  -- The snapshot the sweep INNER JOINs — written ONLY when the provider told us
  -- the REAL fee (Paystack returns `fees` on verify). A NULL fee writes NOTHING:
  -- per-charge provider fees are immutable ledger inputs and a zero placeholder
  -- would over-release the venue by exactly the processing cost. The order then
  -- WAITS, and `list_missing_payout_source_fees` (extended below) hands it to
  -- the shipped payout-release-sweep fee-capture loop, which resolves the true
  -- balance-transaction fee from the provider. Money is never released on a
  -- guess (P-49.3).
  IF p_provider_fee_cents IS NOT NULL THEN
    INSERT INTO public.payout_source_fee_snapshots (
      source_type, source_id, provider_fee_cents, provider_balance_transaction_id
    ) VALUES (
      'venue_menu_order', p_order_id, greatest(0, p_provider_fee_cents),
      p_provider_balance_transaction_id
    )
    ON CONFLICT (source_type, source_id) DO NOTHING;
  END IF;

  -- #5022: the money moved, so it is recorded as paid, and goes back in full
  -- now, as a late tab bill does below. A repeat report is a replay (above).
  IF v_cancelled THEN
    UPDATE public.venue_orders
       SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
             'provider_money_review', jsonb_build_object(
               'reason', 'paid_after_cancel',
               'provider', p_provider,
               'paidAmountCents', p_paid_amount_cents,
               'currency', upper(coalesce(p_currency, '')),
               'reference', p_payment_intent_id,
               'at', now()))
     WHERE id = p_order_id;
    v_late_refund := public.pg_venue_order_mint_refund(
      p_order_id, 'late_payment_no_value', 'system', NULL,
      'This order was cancelled before the payment arrived, so the payment is refunded in full.');
    UPDATE public.source_refunds SET buyer_notice_code = 'order_cancelled'
     WHERE id = (v_late_refund->>'refundId')::uuid;
    RETURN jsonb_build_object(
      'matched', true, 'status', 'finalized', 'orderId', v_order.id,
      'brandId', v_order.brand_id, 'tabClosed', false,
      'orderCancelled', true, 'lateRefund', v_late_refund);
  END IF;

  -- #4490 spec 08 O5 (stock, decided timing): a paid guest QR or page order
  -- takes its stock now (never at checkout start). The guest has paid, so it
  -- is never refused: a line the count cannot cover takes what is left (the
  -- count goes to 0) and the order is flagged for staff to swap or refund it
  -- (issue_4490_order_sold_out_resolve). Untracked items: one read, no write.
  IF v_order.till_payment_id IS NULL AND v_order.source IN ('guest_qr', 'guest_page') THEN
    v_short := public.issue_4490_stock_take(ARRAY[v_order.id], 'paid');
    IF cardinality(v_short) > 0 THEN
      UPDATE public.venue_orders
         SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
               'sold_out_after_payment', true,
               'sold_out_at', now()),
             station_rev = station_rev + 1
       WHERE id = p_order_id;
    END IF;
  END IF;

  -- #4490 spec 08 O2: a Till carrier pays its Till payment. The channel is the
  -- provider's (Stripe is always a card; Paystack's verified `channel` was put
  -- on the carrier by the webhook or the return check). Late money (the
  -- payment was cancelled or its code expired) is recorded, never refused:
  -- issue_4490_till_apply_payment marks it paid_late into overpaid_minor.
  IF v_order.till_payment_id IS NOT NULL THEN
    v_channel := CASE WHEN p_provider = 'stripe' THEN 'card'
                      ELSE NULLIF(v_order.metadata->>'provider_channel', '') END;
    IF v_channel IS NOT NULL AND v_channel NOT IN ('card', 'bank_transfer', 'ussd', 'bank') THEN
      v_channel := NULL;
    END IF;
    UPDATE public.venue_till_payments
       SET provider_channel = COALESCE(provider_channel, v_channel), updated_at = now()
     WHERE id = v_order.till_payment_id;
    UPDATE public.venue_till_pay_codes
       SET status = 'paid', closed_at = COALESCE(closed_at, now()), updated_at = now()
     WHERE payment_id = v_order.till_payment_id AND status IN ('open', 'opened');
    v_till := public.issue_4490_till_apply_payment(v_order.till_payment_id);
    RETURN jsonb_build_object(
      'matched', true, 'status', 'finalized', 'orderId', v_order.id,
      'brandId', v_order.brand_id, 'tabClosed', false,
      'tillPaymentId', v_order.till_payment_id,
      'tillPaidLate', COALESCE((v_till->>'paidLate')::boolean, false));
  END IF;

  -- P-2a — a paid TAB SETTLEMENT order closes its tab and settles its children.
  -- `closed_by_user_id` is the settlement order's taken_by_user_id: the staff
  -- member who actually closed the tab. The webhook has no user of its own, and
  -- inventing one would make the close-shape CHECK a lie.
  v_is_settlement := coalesce(v_order.metadata->>'tab_settlement','') = 'true';
  IF v_is_settlement AND v_order.taken_by_user_id IS NOT NULL THEN
    SELECT * INTO v_session FROM public.venue_order_sessions
     WHERE id = v_order.session_id FOR UPDATE;
    -- #5022: a bill that covers more than the rounds kept (one was cancelled
    -- after the bill failed, and it was then paid late) closes nothing. It is
    -- refunded in full below and the tab stays open for payment.
    SELECT coalesce(sum(o.subtotal_cents), 0), coalesce(sum(o.tip_cents), 0)
      INTO v_kept_subtotal, v_kept_tip
      FROM public.venue_orders o
     WHERE o.session_id = v_order.session_id
       AND public.issue_5022_round_on_tab_bill(o);
    IF v_session.tab_state = 'settling'
       AND v_order.subtotal_cents <= v_kept_subtotal AND v_order.tip_cents <= v_kept_tip THEN
      UPDATE public.venue_orders o
         SET payment_status = 'paid',
             confirmed_at = coalesce(o.confirmed_at, now()),
             metadata = o.metadata || jsonb_build_object(
               'settled_by_venue_order_id', p_order_id::text)
       WHERE o.session_id = v_session.id
         AND public.issue_5022_round_on_tab_bill(o);
      PERFORM public.issue_5022_retire_cancelled_rounds(v_session.id);
      UPDATE public.venue_order_sessions
         SET tab_state = 'closed', closed_at = now(),
             closed_by_user_id = v_order.taken_by_user_id
       WHERE id = v_session.id;
      v_tab_closed := true;
    ELSE
      -- #4490: the tab is no longer waiting on this bill (it was settled at the
      -- venue, or is gone). The guest's rounds are paid already, so this
      -- payment bought nothing: it stays paid (the money moved) and is
      -- refunded in full now. The sweep executes the refund; the payout
      -- release waits for it.
      UPDATE public.venue_orders
         SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
               'provider_money_review', jsonb_build_object(
                 'reason', CASE WHEN v_session.tab_state = 'settling'
                   THEN 'paid_for_cancelled_rounds' ELSE 'paid_after_tab_moved_on' END,
                 'provider', p_provider,
                 'paidAmountCents', p_paid_amount_cents,
                 'currency', upper(coalesce(p_currency, '')),
                 'reference', p_payment_intent_id,
                 'tabState', coalesce(v_session.tab_state, 'missing'),
                 'at', now()))
       WHERE id = p_order_id;
      v_late_refund := public.pg_venue_order_mint_refund(
        p_order_id, 'late_payment_no_value', 'system', NULL,
        CASE WHEN v_session.tab_state = 'settling'
          THEN 'A round on this bill was cancelled before the phone payment arrived, so the payment is refunded in full.'
          ELSE 'This tab was already settled at the venue when the phone payment arrived, so the payment is refunded in full.' END);
      IF v_session.tab_state = 'settling' THEN
        UPDATE public.source_refunds SET buyer_notice_code = 'bill_changed'
         WHERE id = (v_late_refund->>'refundId')::uuid;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'matched', true, 'status', 'finalized', 'orderId', v_order.id,
    'brandId', v_order.brand_id, 'tabClosed', v_tab_closed)
    || CASE WHEN v_late_refund IS NOT NULL
            THEN jsonb_build_object('lateRefund', v_late_refund) ELSE '{}'::jsonb END
    || CASE WHEN cardinality(v_short) > 0
            THEN jsonb_build_object('soldOutAfterPayment', true) ELSE '{}'::jsonb END;
END;
$function$;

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
    RAISE EXCEPTION 'transition_not_allowed' USING ERRCODE='P0001';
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

-- Why a late payment was refunded, for the words the guest and the venue read.
ALTER TABLE public.source_refunds DROP CONSTRAINT source_refunds_buyer_notice_code_check;
ALTER TABLE public.source_refunds ADD CONSTRAINT source_refunds_buyer_notice_code_check
  CHECK (buyer_notice_code IS NULL OR buyer_notice_code IN ('sale_unavailable', 'order_cancelled', 'bill_changed'));

-- A payment for an order already cancelled sends no order receipt and earns
-- nobody a referral: it is on its way back.
CREATE OR REPLACE FUNCTION public.tg_venue_orders_a4063_receipt()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_venue_name text;
BEGIN
  IF NEW.money_path <> 'mingla'
     OR NEW.payment_status <> 'paid'
     OR NEW.confirmed_at IS NULL
     OR NEW.fulfillment_status = 'cancelled' -- #5022: paid after it was cancelled
     OR NEW.buyer_phone_e164 !~ '^\+[1-9][0-9]{1,14}$'
     OR NOT public.issue_4063_switch_on('messages_v2')
     OR (
       TG_OP = 'UPDATE'
       AND OLD.payment_status = 'paid'
       AND OLD.confirmed_at IS NOT NULL
     ) THEN
    RETURN NEW;
  END IF;

  BEGIN
    SELECT venue.name
      INTO v_venue_name
      FROM public.venue_listings AS venue
     WHERE venue.id = NEW.venue_id;

    INSERT INTO public.notification_outbox (
      category_key,
      user_id,
      contact,
      brand_id,
      payload,
      idempotency_key,
      country_code,
      status
    ) VALUES (
      'buyer_venue_order_receipt',
      NEW.buyer_user_id,
      NEW.buyer_phone_e164,
      NEW.brand_id,
      jsonb_build_object(
        'venue_order_id', NEW.id,
        'venue_id', NEW.venue_id,
        'venue_name', coalesce(nullif(btrim(v_venue_name), ''), 'the venue'),
        'pickup_code', NEW.pickup_code,
        'claimed', NEW.buyer_user_id IS NOT NULL,
        'channel_hint', 'sms'
      ),
      'buyer_venue_order_receipt:' || NEW.id::text || ':sms',
      public.mingla_e164_country(NEW.buyer_phone_e164),
      'pending'
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- A notification failure must never roll back a successful payment write.
    RAISE WARNING 'issue_4063_receipt_enqueue_failed %', SQLSTATE;
  END;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.issue_3872_venue_referral_finalize()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.payment_status<>'paid'
     OR NEW.referral_attribution_snapshot IS NULL
     OR NEW.fulfillment_status='cancelled' -- #5022: paid after it was cancelled
     OR (TG_OP='UPDATE' AND OLD.payment_status='paid') THEN
    RETURN NEW;
  END IF;
  PERFORM public.issue_3872_finalize_referral_attribution(
    'venue_order',NEW.id,NEW.brand_id,NEW.referral_attribution_snapshot,
    COALESCE(NEW.confirmed_at,now())+interval '24 hours'
  );
  RETURN NEW;
END;
$function$
;
