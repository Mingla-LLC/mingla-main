-- Issue #5022: where a Till refund stands, on the check, in the lists and in
-- the day's figures.
--
-- 1. Every payment on a check says how its refund stands (refundStatus,
--    refundStatusMinor) and whether it still has to be sorted out
--    (refundCanSort, and refundCard for what the card can get; the edge function keeps it only for people who may
--    refund). The paid checks list says the same per check, and gains
--    refundsToSort: every failed refund of the venue, from any day.
-- 2. The day's figures follow venue_till_refund_moves. A card refund that
--    failed comes back on the day it was learned (refundsReturned); money
--    given back after that counts on its own day by how it was given back,
--    cash also in the drawer; a card refund that was sent again, or went
--    through after all, counts again. Card money to the bank includes Mingla's
--    fee that came back with a refund (minglaFeesReturnedMinor).
--    refunds is what was given back that day: a card refund that failed the
--    same day is left out of its total and count. One that failed on a later
--    day stays on the day it was sent. refunds.byMethod keeps every movement,
--    so byMethod less refundsReturned is the money that really moved.
--    minglaFeesMinor stays the fees on the day's payments.
-- 4. The export gains refundRows: one signed row for each refund movement of
--    the day; its payment rows keep their keys.
-- 3. A day that was closed is never rewritten: what is learned later on that
--    day is listed as late. refundsToSort is counted live and stops no close.
-- Only new keys are added to what installed apps read. Functions are re-created
-- from their latest definitions; signatures and grants are unchanged.

CREATE FUNCTION public.issue_5022_till_payment_refund(p_payment_id uuid, p_sale_id uuid DEFAULT NULL) RETURNS jsonb
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  -- The most urgent first: failed, sent, then what the guest has.
  SELECT jsonb_build_object(
    'refundStatus', CASE WHEN f > 0 THEN 'failed' WHEN n > 0 THEN 'sent' WHEN b > 0 THEN 'returned' WHEN g > 0 THEN 'refunded' END,
    'refundStatusMinor', CASE WHEN f > 0 THEN f WHEN n > 0 THEN n WHEN g + b > 0 THEN g + b END,
    -- The provider that was asked and has not answered yet (I-5022-NO-ANSWER-IS-SAID).
    'refundChecking', CASE WHEN f > 0 OR n > 0 THEN (SELECT max(public.issue_5022_refund_checking(sr))
      FROM public.venue_till_payments p JOIN public.source_refunds sr ON sr.source_type = 'venue_menu_order' AND sr.source_id = p.carrier_order_id
      WHERE (p.id = p_payment_id OR p.sale_id = p_sale_id) AND public.issue_5022_is_till_refund_kind(sr.refund_kind)) END)
  FROM (
    SELECT COALESCE(sum(x.o) FILTER (WHERE x.s = 'failed'), 0) AS f, COALESCE(sum(x.c) FILTER (WHERE x.s = 'sent'), 0) AS n,
           COALESCE(sum(x.m) FILTER (WHERE x.s = 'returned'), 0) AS b, COALESCE(sum(x.m) FILTER (WHERE x.s = 'refunded'), 0) AS g
    FROM (SELECT public.issue_5022_till_refund_status(r.source_refund_id) AS s, r.amount_minor + r.tip_minor AS m,
            COALESCE((SELECT sr.buyer_refund_requested_cents FROM public.source_refunds sr WHERE sr.id = r.source_refund_id), 0) AS c,
            CASE WHEN r.source_refund_id IS NOT NULL THEN (public.issue_5022_till_refund_still(r.source_refund_id)).p_minor END AS o
          FROM public.venue_till_refunds r JOIN public.venue_till_payments p ON p.id = r.payment_id
          WHERE p.id = p_payment_id OR p.sale_id = p_sale_id) x) y
$function$;

-- Every failed card refund of a venue that nobody has sorted out yet.
CREATE FUNCTION public.issue_5022_refunds_to_sort(p_venue_id uuid) RETURNS TABLE (refund_id uuid, sale_id uuid, payment_id uuid, amount_minor bigint, failed_at timestamptz)
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT DISTINCT ON (r.id) r.id, p.sale_id, p.id, w.p_minor,
         COALESCE((SELECT max(m.created_at) FROM public.venue_till_refund_moves m WHERE m.refund_id = r.id AND m.kind = 'failed'), sr.updated_at)
  FROM public.source_refunds sr
  JOIN public.venue_till_refunds r ON r.id = public.issue_5022_till_refund_of(sr.id)
  JOIN public.venue_till_payments p ON p.id = r.payment_id
  JOIN public.venue_till_sales s ON s.id = p.sale_id
  CROSS JOIN LATERAL public.issue_5022_till_refund_still(r.source_refund_id) w
  WHERE sr.venue_id = p_venue_id AND public.issue_5022_is_till_refund_kind(sr.refund_kind) AND sr.buyer_state = 'failed_terminal' AND s.venue_id = p_venue_id
    AND w.p_minor > 0
  ORDER BY r.id, sr.updated_at DESC
$function$;
CREATE INDEX source_refunds_till_to_sort_idx ON public.source_refunds (venue_id)
  WHERE public.issue_5022_is_till_refund_kind(refund_kind) AND buyer_state = 'failed_terminal';

-- A day's refund money: the refunds made (kind refund) and what happened to
-- card refunds that day (venue_till_refund_moves). fee_minor is Mingla's fee
-- that goes back to the venue with it; on a failed one, that Mingla has again.
-- undone: money sent out that came back the same day (the next thing that
-- happened to that refund is that it failed, on this day).
CREATE FUNCTION public.issue_5022_day_refund_rows(p_venue_id uuid, p_date date) RETURNS TABLE (id uuid, kind text, by_user_id uuid, method text,
  provider_channel text, amount_minor bigint, tip_minor bigint, fee_minor bigint, created_at timestamptz,
  payment_id uuid, undone boolean)
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT r.id, 'refund', r.by_user_id, r.method, p.provider_channel, r.amount_minor::bigint, r.tip_minor::bigint,
         COALESCE((SELECT sr.fee_reversal_required_cents FROM public.source_refunds sr
           WHERE r.source_refund_id IS NOT NULL AND sr.idempotency_key = 'venue_till_refund:' || p.carrier_order_id), 0)::bigint, r.created_at,
         r.payment_id, COALESCE((SELECT n.kind = 'failed' AND n.business_date = p_date FROM public.venue_till_refund_moves n
                                 WHERE n.refund_id = r.id ORDER BY n.seq LIMIT 1), false)
  FROM public.venue_till_refunds r JOIN public.venue_till_payments p ON p.id = r.payment_id
  WHERE r.id = ANY (public.issue_4490_day_refund_ids(p_venue_id, p_date))
  UNION ALL
  SELECT m.id, m.kind, COALESCE(m.by_user_id, r.by_user_id), m.method, p.provider_channel, m.amount_minor, m.tip_minor, m.fee_minor, m.created_at,
         r.payment_id, m.kind <> 'failed' AND COALESCE((SELECT n.kind = 'failed' AND n.business_date = p_date FROM public.venue_till_refund_moves n
                                                        WHERE n.refund_id = r.id AND n.seq > m.seq ORDER BY n.seq LIMIT 1), false)
  FROM public.venue_till_refund_moves m
  JOIN public.venue_till_refunds r ON r.id = m.refund_id
  JOIN public.venue_till_payments p ON p.id = r.payment_id
  JOIN public.venue_till_sales s ON s.id = p.sale_id
  WHERE m.business_date = p_date AND s.venue_id = p_venue_id
    AND s.currency = (SELECT upper(b.default_currency) FROM public.venue_listings v JOIN public.brands b ON b.id = v.brand_id WHERE v.id = p_venue_id)
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_till_sale_projection(p_sale_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'id', s.id, 'venueId', s.venue_id, 'brandId', s.brand_id, 'state', s.state,
    'checkLabel', s.check_label, 'spotId', s.qr_spot_id,
    'spotLabel', (SELECT q.label FROM public.qr_spots q WHERE q.id = s.qr_spot_id),
    'serverUserId', s.server_user_id, 'openedByUserId', s.opened_by_user_id,
    'currency', s.currency, 'subtotalMinor', s.subtotal_minor, 'serviceChargeMinor', s.service_charge_minor,
    'totalDueMinor', s.total_due_minor, 'paidMinor', s.paid_minor,
    'remainingMinor', CASE WHEN s.settled_outside IS NOT NULL THEN 0
                             ELSE GREATEST(s.total_due_minor - s.paid_minor, 0) END,
    'overpaidMinor', s.overpaid_minor, 'settledOutside', s.settled_outside,
    'version', s.version, 'openedBusinessDate', s.opened_business_date, 'businessDate', s.business_date,
    'paidAt', s.paid_at, 'createdAt', s.created_at,
    'pendingPayment', EXISTS (SELECT 1 FROM public.venue_till_payments p WHERE p.sale_id = s.id AND p.state = 'pending'),
    'lines', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'id', l.id, 'kind', l.kind, 'state', l.state, 'amountMinor', l.amount_minor,
          'label', l.label_snapshot, 'orderId', l.venue_order_id, 'groupId', l.stay_group_id,
          'guestListEntryId', l.guest_list_entry_id, 'voidReason', l.void_reason,
          'sent', CASE WHEN l.kind = 'menu_round' THEN o.fulfillment_status NOT IN ('held', 'cancelled') END,
          'fulfillmentStatus', o.fulfillment_status, 'pickupCode', o.pickup_code,
          'sentAt', o.sent_at, 'acknowledgedAt', o.acknowledged_at, 'currentLabel', o.current_label,
          'stationTickets', CASE WHEN l.kind = 'menu_round' THEN COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'station', st.station, 'acceptedAt', t.accepted_at, 'readyAt', t.ready_at,
                'pickedUpAt', t.picked_up_at)
              ORDER BY st.station)
            FROM (SELECT DISTINCT i2.station FROM public.venue_order_items i2
                  WHERE i2.venue_order_id = o.id AND i2.station IS NOT NULL AND i2.prep_state <> 'voided') st
            LEFT JOIN public.venue_station_tickets t ON t.venue_order_id = o.id AND t.station = st.station),
            '[]'::jsonb) END,
          'serviceChargeMinor', CASE WHEN l.kind = 'menu_round' THEN o.service_charge_cents END,
          'items', CASE WHEN l.kind = 'menu_round' THEN COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', i.id, 'menuItemId', i.menu_item_id, 'name', i.item_name_at_order,
                'quantity', i.quantity, 'unitMinor', i.unit_price_cents + i.modifiers_total_cents,
                'lineTotalMinor', i.line_total_cents, 'notes', i.notes, 'prepState', i.prep_state,
                'voided', i.prep_state = 'voided', 'voidReason', i.void_reason,
                'modifiers', COALESCE((SELECT jsonb_agg(m.modifier_name_at_order ORDER BY m.modifier_name_at_order)
                  FROM public.venue_order_item_modifiers m WHERE m.venue_order_item_id = i.id), '[]'::jsonb))
              ORDER BY i.line_no)
            FROM public.venue_order_items i WHERE i.venue_order_id = o.id), '[]'::jsonb) END,
          'createdAt', l.created_at, 'refundedAt', l.refunded_at)
        ORDER BY l.created_at, l.id)
      FROM public.venue_till_lines l
      LEFT JOIN public.venue_orders o ON o.id = l.venue_order_id
      WHERE l.sale_id = s.id), '[]'::jsonb),
    'payments', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'id', p.id, 'method', p.method, 'state', p.state, 'amountMinor', p.amount_minor,
          'shareId', p.share_id,
          'serviceChargeMinor', p.service_charge_minor, 'tipMinor', p.tip_minor,
          'cashGivenMinor', p.cash_given_minor,
          'changeMinor', CASE WHEN p.cash_given_minor IS NOT NULL
            THEN p.cash_given_minor - p.amount_minor - p.tip_minor END,
          'paidLate', p.paid_late, 'paidAt', p.paid_at, 'takenByUserId', p.taken_by_user_id,
          'reference', upper(right(replace(p.id::text, '-', ''), 8)),
          'refundedMinor', COALESCE((SELECT sum(r.amount_minor + r.tip_minor) FROM public.venue_till_refunds r
                                     WHERE r.payment_id = p.id), 0),
          'receiptSends', p.receipt_sends,
          'chargedMinor', p.charged_minor, 'providerChannel', p.provider_channel,
          'cardBrand', p.card_brand, 'cardLast4', p.card_last4, 'lateKept', p.late_kept_at IS NOT NULL,
          'payCode', (SELECT jsonb_build_object('code', c.code, 'status', c.status, 'expiresAt', c.expires_at,
                        'payStarted', c.pay_started_at IS NOT NULL, 'textLinksLeft', 3 - c.text_link_count)
                      FROM public.venue_till_pay_codes c WHERE c.payment_id = p.id))
          -- #5022: how its refund stands.
          || rf.j || jsonb_build_object('refundCanSort', rf.j->>'refundChecking' IS NULL AND EXISTS (SELECT 1 FROM public.venue_till_refunds r
            WHERE r.payment_id = p.id AND r.source_refund_id IS NOT NULL AND (public.issue_5022_till_refund_still(r.source_refund_id)).p_can),
            -- What the card can get now, and who sends it (null: nothing can).
            'refundCard', (SELECT jsonb_build_object('minor', w.p_card, 'provider', sr.provider) FROM public.venue_till_refunds r
              JOIN public.source_refunds sr ON sr.id = r.source_refund_id
              CROSS JOIN LATERAL public.issue_5022_till_refund_still(sr.id) w
              WHERE r.payment_id = p.id AND w.p_card > 0 LIMIT 1))
        ORDER BY p.seq)
      FROM public.venue_till_payments p
      CROSS JOIN LATERAL (SELECT public.issue_5022_till_payment_refund(p.id) AS j) rf
      WHERE p.sale_id = s.id), '[]'::jsonb)
  ) || public.issue_4490_till_sale_extras(s.id)
  FROM public.venue_till_sales s
  WHERE s.id = p_sale_id;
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
          || public.issue_5022_till_payment_refund(NULL, s.id)
        ORDER BY x.paid_at DESC)
      FROM public.venue_till_sales s
      -- #5022: a check closed with nothing on it is listed only when a guest's
      -- payment lands on it afterwards, so that money can be found and refunded.
      CROSS JOIN LATERAL (
        SELECT COALESCE(s.paid_at, (SELECT max(p.paid_at) FROM public.venue_till_payments p
                                    WHERE p.sale_id = s.id AND p.business_date = v_day)) AS paid_at) x
      WHERE s.venue_id = p_venue_id AND s.state IN ('paid', 'refunded', 'partially_refunded', 'voided')
        AND (s.business_date = v_day OR (s.state = 'voided' AND x.paid_at IS NOT NULL))), '[]'::jsonb),
    -- #5022: card refunds that did not go through, from any day.
    'refundsToSort', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'saleId', s.id, 'checkLabel', s.check_label,
          'spotLabel', (SELECT q.label FROM public.qr_spots q WHERE q.id = s.qr_spot_id),
          'paymentId', f.payment_id, 'amountMinor', f.amount_minor, 'currency', s.currency, 'failedAt', f.failed_at,
          'refundChecking', public.issue_5022_till_payment_refund(f.payment_id)->>'refundChecking')
        ORDER BY f.failed_at DESC, f.refund_id)
      FROM public.issue_5022_refunds_to_sort(p_venue_id) f
      JOIN public.venue_till_sales s ON s.id = f.sale_id), '[]'::jsonb));
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_day_check_date(p_venue_id uuid, p_date date)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_today date := public.issue_4490_venue_service_date(p_venue_id, now());
BEGIN
  IF p_date IS NULL OR p_date < v_today - 7 THEN
    RAISE EXCEPTION 'day_out_of_range' USING ERRCODE = '22023';
  END IF;
  IF p_date > v_today AND NOT (
    p_date = v_today + 1 AND (
      EXISTS (SELECT 1 FROM public.venue_day_closes c WHERE c.venue_id = p_venue_id AND c.business_date = p_date)
      OR EXISTS (SELECT 1 FROM public.venue_till_sales s
                 WHERE s.venue_id = p_venue_id AND (s.opened_business_date = p_date OR s.business_date = p_date))
      OR EXISTS (SELECT 1 FROM public.venue_till_payments p JOIN public.venue_till_sales s ON s.id = p.sale_id
                 WHERE s.venue_id = p_venue_id AND p.business_date = p_date)
      OR EXISTS (SELECT 1 FROM public.venue_till_refunds r JOIN public.venue_till_payments p ON p.id = r.payment_id
                 JOIN public.venue_till_sales s ON s.id = p.sale_id
                 WHERE s.venue_id = p_venue_id AND r.business_date = p_date)
      OR EXISTS (SELECT 1 FROM public.issue_5022_day_refund_rows(p_venue_id, p_date)))) THEN
    RAISE EXCEPTION 'day_out_of_range' USING ERRCODE = '22023';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_day_totals(p_venue_id uuid, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_venue public.venue_listings%ROWTYPE;
  v_cur text;
  v_tz text;
  v_from timestamptz;
  v_to timestamptz;
  v_pay uuid[];
  v_ref uuid[];
  v_back jsonb;
  v_back_amount bigint;
  v_back_tip bigint;
  v_takings jsonb;
  v_by_method jsonb;
  v_people jsonb;
  v_tips jsonb;
  v_tips_other bigint;
  v_tips_by_method jsonb;
  v_refunds jsonb;
  v_voids jsonb;
  v_deposits_used jsonb;
  v_deposit_refunded jsonb;
  v_online_orders jsonb;
  v_door jsonb;
  v_door_cash bigint;
  v_door_total bigint;
  v_bookings bigint;
  v_on_open bigint;
  v_card jsonb;
  v_float bigint;
  v_float_at timestamptz;
  v_paid_out bigint;
  v_paid_outs jsonb;
  v_cash_pay bigint;
  v_cash_tip bigint;
  v_cash_ref bigint;
  v_expected bigint;
  v_till_at_venue bigint;
  v_till_online bigint;
  v_booked_online bigint;
  v_money_day jsonb;
  v_amount bigint;
  v_tip bigint;
  v_ref_amount bigint;
  v_ref_tip bigint;
BEGIN
  SELECT * INTO v_venue FROM public.venue_listings WHERE id = p_venue_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'venue_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT upper(b.default_currency) INTO v_cur FROM public.brands b WHERE b.id = v_venue.brand_id;
  v_tz := public.issue_4490_venue_timezone(p_venue_id);
  v_from := ((p_date - 1)::timestamp AT TIME ZONE v_tz);
  v_to := ((p_date + 2)::timestamp AT TIME ZONE v_tz);
  v_pay := public.issue_4490_day_payment_ids(p_venue_id, p_date);
  v_ref := public.issue_4490_day_refund_ids(p_venue_id, p_date);

  -- Takings = Σ amount_minor (service charge inside, tip and guest-paid fees
  -- outside) of the day's Till payments; tips = Σ tip_minor; guest-paid card
  -- fees = Σ (charged - amount - tip) on tap and scan payments.
  SELECT COALESCE(sum(p.amount_minor), 0), COALESCE(sum(p.tip_minor), 0) INTO v_amount, v_tip
  FROM public.venue_till_payments p WHERE p.id = ANY(v_pay);
  SELECT jsonb_build_object(
      'count', count(*),
      'amountMinor', COALESCE(sum(p.amount_minor), 0),
      'tipMinor', COALESCE(sum(p.tip_minor), 0),
      'serviceChargeMinor', COALESCE(sum(p.service_charge_minor), 0),
      'guestFeesMinor', COALESCE(sum(CASE WHEN p.method IN ('tap', 'scan')
        THEN GREATEST(COALESCE(p.charged_minor, p.amount_minor + p.tip_minor) - p.amount_minor - p.tip_minor, 0)
        ELSE 0 END), 0))
    INTO v_takings
  FROM public.venue_till_payments p WHERE p.id = ANY(v_pay);

  -- By payment type (scan split by the provider's channel).
  SELECT COALESCE(jsonb_agg(jsonb_build_object('method', x.k, 'count', x.n, 'amountMinor', x.a, 'tipMinor', x.t,
           'serviceChargeMinor', x.sc) ORDER BY public.issue_4490_close_method_order(x.k)), '[]'::jsonb)
    INTO v_by_method
  FROM (SELECT public.issue_4490_close_method_key(p.method, p.provider_channel) AS k, count(*) AS n,
               sum(p.amount_minor) AS a, sum(p.tip_minor) AS t, sum(p.service_charge_minor) AS sc
        FROM public.venue_till_payments p WHERE p.id = ANY(v_pay) GROUP BY 1) x;

  -- Tips by method.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('method', x.k, 'tipMinor', x.t)
           ORDER BY public.issue_4490_close_method_order(x.k)), '[]'::jsonb)
    INTO v_tips_by_method
  FROM (SELECT public.issue_4490_close_method_key(p.method, p.provider_channel) AS k, sum(p.tip_minor) AS t
        FROM public.venue_till_payments p WHERE p.id = ANY(v_pay) AND p.tip_minor > 0 GROUP BY 1) x;

  -- Refunds made that day (Till refunds of any payment, by method and by
  -- who; the tip part separately). The table deposit's excess refund is a
  -- separate line below, never a Till refund.
  -- #5022: and what card refunds did after they were made. One that failed
  -- comes back (refundsReturned); money given back again counts again.
  SELECT COALESCE(sum(r.amount_minor) FILTER (WHERE r.kind <> 'failed'), 0), COALESCE(sum(r.tip_minor) FILTER (WHERE r.kind <> 'failed'), 0),
         COALESCE(sum(r.amount_minor) FILTER (WHERE r.kind = 'failed'), 0), COALESCE(sum(r.tip_minor) FILTER (WHERE r.kind = 'failed'), 0),
         jsonb_build_object('count', count(*) FILTER (WHERE r.kind = 'failed'),
           'amountMinor', COALESCE(sum(r.amount_minor + r.tip_minor) FILTER (WHERE r.kind = 'failed'), 0),
           'tipMinor', COALESCE(sum(r.tip_minor) FILTER (WHERE r.kind = 'failed'), 0))
    INTO v_ref_amount, v_ref_tip, v_back_amount, v_back_tip, v_back
  FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r;
  SELECT jsonb_build_object(
      -- What was given back: not the ones that failed the same day.
      'count', (SELECT count(*) FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r WHERE r.kind <> 'failed' AND NOT r.undone),
      'amountMinor', (SELECT COALESCE(sum(r.amount_minor), 0) FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r WHERE r.kind <> 'failed' AND NOT r.undone),
      'tipMinor', (SELECT COALESCE(sum(r.tip_minor), 0) FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r WHERE r.kind <> 'failed' AND NOT r.undone),
      'byMethod', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('method', x.k, 'count', x.n, 'amountMinor', x.a, 'tipMinor', x.t)
                 ORDER BY public.issue_4490_close_method_order(x.k))
        FROM (SELECT public.issue_4490_close_method_key(r.method, r.provider_channel) AS k, count(*) AS n,
                     sum(r.amount_minor) AS a, sum(r.tip_minor) AS t
              FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r
              WHERE r.kind <> 'failed' GROUP BY 1) x), '[]'::jsonb))
    INTO v_refunds;

  -- Voids on D: offer lines (a voided menu round is counted by its items) and
  -- menu items of Till rounds, by who voided them.
  WITH v AS (
    SELECT l.voided_by_user_id AS u, l.amount_minor AS a
    FROM public.venue_till_lines l JOIN public.venue_till_sales s ON s.id = l.sale_id
    WHERE s.venue_id = p_venue_id AND l.state = 'voided' AND l.kind NOT IN ('menu_round', 'deposit_credit')
      AND l.voided_at >= v_from AND l.voided_at < v_to
      AND public.issue_4490_venue_service_date(p_venue_id, l.voided_at) = p_date
    UNION ALL
    SELECT i.voided_by_user_id, i.line_total_cents::bigint
    FROM public.venue_order_items i JOIN public.venue_orders o ON o.id = i.venue_order_id
    WHERE o.venue_id = p_venue_id AND i.voided_at IS NOT NULL
      AND i.voided_at >= v_from AND i.voided_at < v_to
      AND public.issue_4490_venue_service_date(p_venue_id, i.voided_at) = p_date
      AND EXISTS (SELECT 1 FROM public.venue_till_lines l WHERE l.venue_order_id = o.id AND l.kind = 'menu_round')
  )
  SELECT jsonb_build_object('count', count(*), 'amountMinor', COALESCE(sum(a), 0)) INTO v_voids FROM v;

  -- By person: sales (count, amount) and tips and cash taken by who took the
  -- payment; tips by who served (the payment's server); refunds and voids by
  -- who made them.
  WITH pay AS (SELECT p.* FROM public.venue_till_payments p WHERE p.id = ANY(v_pay)),
  ref AS (SELECT r.* FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r WHERE r.kind <> 'failed' AND NOT r.undone),
  vd AS (
    SELECT l.voided_by_user_id AS u, l.amount_minor AS a
    FROM public.venue_till_lines l JOIN public.venue_till_sales s ON s.id = l.sale_id
    WHERE s.venue_id = p_venue_id AND l.state = 'voided' AND l.kind NOT IN ('menu_round', 'deposit_credit')
      AND l.voided_at >= v_from AND l.voided_at < v_to
      AND public.issue_4490_venue_service_date(p_venue_id, l.voided_at) = p_date
    UNION ALL
    SELECT i.voided_by_user_id, i.line_total_cents::bigint
    FROM public.venue_order_items i JOIN public.venue_orders o ON o.id = i.venue_order_id
    WHERE o.venue_id = p_venue_id AND i.voided_at IS NOT NULL
      AND i.voided_at >= v_from AND i.voided_at < v_to
      AND public.issue_4490_venue_service_date(p_venue_id, i.voided_at) = p_date
      AND EXISTS (SELECT 1 FROM public.venue_till_lines l WHERE l.venue_order_id = o.id AND l.kind = 'menu_round')
  ),
  ids AS (
    SELECT taken_by_user_id AS u FROM pay
    UNION SELECT server_user_id FROM pay
    UNION SELECT by_user_id FROM ref
    UNION SELECT u FROM vd
  ),
  rows AS (
    SELECT i.u,
      (SELECT count(*) FROM pay WHERE pay.taken_by_user_id IS NOT DISTINCT FROM i.u) AS sales_count,
      COALESCE((SELECT sum(amount_minor) FROM pay WHERE pay.taken_by_user_id IS NOT DISTINCT FROM i.u), 0) AS sales,
      COALESCE((SELECT sum(tip_minor) FROM pay WHERE pay.taken_by_user_id IS NOT DISTINCT FROM i.u), 0) AS tips_taken,
      COALESCE((SELECT sum(amount_minor + tip_minor) FROM pay
                WHERE pay.taken_by_user_id IS NOT DISTINCT FROM i.u AND pay.method = 'cash'), 0) AS cash_taken,
      COALESCE((SELECT sum(tip_minor) FROM pay WHERE pay.server_user_id IS NOT DISTINCT FROM i.u), 0) AS tips_served,
      (SELECT count(*) FROM ref WHERE ref.by_user_id IS NOT DISTINCT FROM i.u) AS refund_count,
      COALESCE((SELECT sum(amount_minor) FROM ref WHERE ref.by_user_id IS NOT DISTINCT FROM i.u), 0) AS refund_amount,
      COALESCE((SELECT sum(tip_minor) FROM ref WHERE ref.by_user_id IS NOT DISTINCT FROM i.u), 0) AS refund_tip,
      (SELECT count(*) FROM vd WHERE vd.u IS NOT DISTINCT FROM i.u) AS void_count,
      COALESCE((SELECT sum(a) FROM vd WHERE vd.u IS NOT DISTINCT FROM i.u), 0) AS void_amount
    FROM ids i
  )
  SELECT COALESCE(jsonb_agg(public.issue_4490_close_person(p_venue_id, r.u) || jsonb_build_object(
             'salesCount', r.sales_count, 'salesMinor', r.sales, 'tipsTakenMinor', r.tips_taken,
             'cashTakenMinor', r.cash_taken, 'tipsServedMinor', r.tips_served,
             'refundCount', r.refund_count, 'refundMinor', r.refund_amount, 'refundTipMinor', r.refund_tip,
             'voidCount', r.void_count, 'voidMinor', r.void_amount)
           ORDER BY r.sales DESC, r.tips_served DESC, r.u), '[]'::jsonb)
    INTO v_people
  FROM rows r;

  -- Tips by who served, for staff tip views: real members only. A Till
  -- device's legacy rows and an auto-added Mingla admin's are kept apart so
  -- the money still adds up (tipsOtherMinor).
  SELECT COALESCE(jsonb_agg(e ORDER BY (e->>'tipsServedMinor')::bigint DESC, e->>'userId'), '[]'::jsonb)
    INTO v_tips
  FROM jsonb_array_elements(v_people) e
  WHERE e->>'kind' = 'person' AND (e->>'tipsServedMinor')::bigint > 0;
  SELECT COALESCE(sum((e->>'tipsServedMinor')::bigint), 0) INTO v_tips_other
  FROM jsonb_array_elements(v_people) e WHERE e->>'kind' <> 'person';

  -- Deposits used: the table deposit consumed by checks finished on D
  -- (LEAST(credit, the bill)); never takings (it was paid when booked).
  SELECT jsonb_build_object('count', count(*),
      'amountMinor', COALESCE(sum(LEAST(s.credit_minor, s.subtotal_minor + s.service_charge_minor)), 0))
    INTO v_deposits_used
  FROM public.venue_till_sales s
  WHERE s.venue_id = p_venue_id AND s.currency = v_cur AND s.credit_minor > 0
    AND s.state IN ('paid', 'partially_refunded', 'refunded')
    -- #4490 08-O5 fix 1 (O5-T1): the day stored when the check was paid.
    AND s.business_date = p_date;

  -- Deposit refunded: the unused part of a table deposit sent back to the
  -- guest's card when its check finished (spec 08 §15), on the day it was
  -- raised; shown apart from Till refunds and never from the drawer.
  SELECT jsonb_build_object('count', count(*), 'amountMinor', COALESCE(sum(sr.buyer_refund_requested_cents), 0))
    INTO v_deposit_refunded
  FROM public.source_refunds sr
  WHERE sr.source_type = 'venue_reservation' AND sr.venue_id = p_venue_id
    AND sr.idempotency_key LIKE 'venue_deposit\_excess:%'
    AND upper(sr.currency) = v_cur
    AND sr.buyer_state NOT IN ('failed_terminal', 'cancelled_no_refund_due')
    AND sr.requested_at >= v_from AND sr.requested_at < v_to
    AND public.issue_4490_venue_service_date(p_venue_id, sr.requested_at) = p_date;

  -- Ordered online at the venue: guest QR / page orders (not the Till, not a
  -- staff order) paid on D. Shown apart; never in the drawer.
  SELECT jsonb_build_object('count', count(*), 'amountMinor', COALESCE(sum(o.total_cents), 0))
    INTO v_online_orders
  FROM public.venue_orders o
  WHERE o.venue_id = p_venue_id AND o.till_payment_id IS NULL AND o.source <> 'staff'
    AND o.money_path = 'mingla' AND upper(o.currency) = v_cur
    AND o.payment_status IN ('paid', 'partial_refund', 'refunded')
    AND COALESCE(o.confirmed_at, o.created_at) >= v_from AND COALESCE(o.confirmed_at, o.created_at) < v_to
    AND public.issue_4490_venue_service_date(p_venue_id, COALESCE(o.confirmed_at, o.created_at)) = p_date;

  -- Sold at the door outside the Till: booking money recorded at the venue
  -- (cash, transfer, card at the venue, other; never the Till's own rows or a
  -- table deposit) and gate sales paid in cash or by transfer, each on the
  -- day "Paid in today" puts it (08-O1 fix 2). Cash goes in the drawer.
  WITH d AS (
    SELECT CASE o.method WHEN 'cash' THEN 'door_cash' WHEN 'transfer' THEN 'door_transfer'
             WHEN 'card_at_venue' THEN 'door_card' ELSE 'door_other' END AS k,
           o.amount_minor AS a
    FROM public.venue_offline_payments o JOIN public.stay_reservation_groups g ON g.id = o.group_id
    WHERE g.venue_id = p_venue_id AND upper(o.currency_code) = v_cur
      AND o.method IN ('cash', 'transfer', 'card_at_venue', 'other')
      AND CASE WHEN o.paid_on = (o.created_at AT TIME ZONE v_tz)::date
               THEN public.issue_4490_venue_service_date(p_venue_id, o.created_at)
               ELSE o.paid_on END = p_date
    UNION ALL
    SELECT CASE e.safe_metadata->>'method' WHEN 'cash' THEN 'door_cash' WHEN 'transfer' THEN 'door_transfer'
             ELSE 'door_other' END,
           g.total_minor
    FROM public.stay_reservation_groups g
    JOIN public.stay_reservation_events e ON e.group_id = g.id AND e.event_type = 'stay_offer_gate_paid'
    WHERE g.venue_id = p_venue_id AND g.payment_collection = 'property' AND upper(g.currency_code) = v_cur
      AND public.issue_4490_venue_service_date(p_venue_id, e.created_at) = p_date
  )
  SELECT COALESCE(sum(a), 0), COALESCE(sum(a) FILTER (WHERE k = 'door_cash'), 0),
         jsonb_build_object('count', count(*), 'amountMinor', COALESCE(sum(a), 0),
           'byMethod', COALESCE((SELECT jsonb_agg(jsonb_build_object('method', y.k, 'count', y.n, 'amountMinor', y.a)
                                   ORDER BY public.issue_4490_close_method_order(y.k))
                                 FROM (SELECT d2.k, count(*) AS n, sum(d2.a) AS a FROM d d2 GROUP BY d2.k) y), '[]'::jsonb))
    INTO v_door_total, v_door_cash, v_door
  FROM d;

  -- What the takings were for: entry, bookings and sessions (the offer part
  -- of each payment, recorded on its booking: the same rows "Paid in
  -- today" counts); money on checks still open (not split yet); the rest is
  -- food, drink and anything else on the checks.
  SELECT COALESCE(sum(o.amount_minor), 0) INTO v_bookings
  FROM public.venue_offline_payments o
  WHERE o.method = 'till' AND o.till_payment_id = ANY(v_pay);
  SELECT COALESCE(sum(p.amount_minor), 0) INTO v_on_open
  FROM public.venue_till_payments p JOIN public.venue_till_sales s ON s.id = p.sale_id
  WHERE p.id = ANY(v_pay) AND s.state IN ('open', 'paying');

  -- Card money: Mingla fees = Σ carrier (mingla fee + platform service fee);
  -- card money to your bank (before card processing fees) = Σ carrier totals
  -- - Σ those fees - Σ card refunds made that day + Σ card refunds that
  -- failed that day + Mingla's fee that came back with them (#5022).
  SELECT jsonb_build_object(
      'chargedMinor', COALESCE((SELECT sum(c.total_cents) FROM public.venue_till_payments p
                                JOIN public.venue_orders c ON c.id = p.carrier_order_id
                                WHERE p.id = ANY(v_pay) AND p.method IN ('tap', 'scan')), 0),
      'minglaFeesMinor', COALESCE((SELECT sum(c.mingla_fee_cents + c.platform_service_fee_cents)
                                   FROM public.venue_till_payments p
                                   JOIN public.venue_orders c ON c.id = p.carrier_order_id
                                   WHERE p.id = ANY(v_pay) AND p.method IN ('tap', 'scan')), 0),
      'refundedMinor', COALESCE((SELECT sum(r.amount_minor + r.tip_minor) FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r
                                 WHERE r.kind <> 'failed' AND r.method IN ('tap', 'scan')), 0),
      'refundsReturnedMinor', (v_back->>'amountMinor')::bigint,
      'minglaFeesReturnedMinor', COALESCE((SELECT sum(CASE WHEN r.kind = 'failed' THEN -r.fee_minor ELSE r.fee_minor END)
                                           FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r), 0))
    INTO v_card;
  v_card := v_card || jsonb_build_object('toBankMinor',
    (v_card->>'chargedMinor')::bigint - (v_card->>'minglaFeesMinor')::bigint - (v_card->>'refundedMinor')::bigint
    + (v_card->>'refundsReturnedMinor')::bigint + (v_card->>'minglaFeesReturnedMinor')::bigint);

  -- Cash expected = float + cash payments (amount + tip) + cash taken at the
  -- door - cash refunds (amount + tip) - paid outs.
  v_float := public.issue_4490_day_float(p_venue_id, p_date);
  SELECT m.created_at INTO v_float_at FROM public.venue_cash_movements m
  WHERE m.venue_id = p_venue_id AND m.business_date = p_date AND m.kind = 'float'
  ORDER BY m.created_at DESC, m.id DESC LIMIT 1;
  SELECT COALESCE(sum(m.amount_minor), 0) INTO v_paid_out FROM public.venue_cash_movements m
  WHERE m.venue_id = p_venue_id AND m.business_date = p_date AND m.kind = 'paid_out';
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'amountMinor', m.amount_minor, 'note', m.note,
           'atLocal', to_char(m.created_at AT TIME ZONE v_tz, 'HH24:MI'))
           ORDER BY m.created_at, m.id), '[]'::jsonb)
    INTO v_paid_outs
  FROM public.venue_cash_movements m
  WHERE m.venue_id = p_venue_id AND m.business_date = p_date AND m.kind = 'paid_out';
  SELECT COALESCE(sum(p.amount_minor), 0), COALESCE(sum(p.tip_minor), 0) INTO v_cash_pay, v_cash_tip
  FROM public.venue_till_payments p WHERE p.id = ANY(v_pay) AND p.method = 'cash';
  SELECT COALESCE(sum(r.amount_minor + r.tip_minor), 0) INTO v_cash_ref
  FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r WHERE r.kind <> 'failed' AND r.method = 'cash';
  v_expected := v_float + v_cash_pay + v_cash_tip + v_door_cash - v_cash_ref - v_paid_out;

  -- Reconciliation with "Paid in today" (issue_4490_venue_money_day, its one
  -- owner): its at-the-venue part = the Till's offer parts paid in cash or
  -- on the venue's own machine + the door money above; its online part = the
  -- Till's offer parts paid by tap or scan + bookings paid online. Each part
  -- below uses exactly that function's day rule.
  SELECT COALESCE(sum(o.amount_minor) FILTER (WHERE tp.method NOT IN ('tap', 'scan')), 0),
         COALESCE(sum(o.amount_minor) FILTER (WHERE tp.method IN ('tap', 'scan')), 0)
    INTO v_till_at_venue, v_till_online
  FROM public.venue_offline_payments o
  JOIN public.stay_reservation_groups g ON g.id = o.group_id
  JOIN public.venue_till_payments tp ON tp.id = o.till_payment_id
  WHERE g.venue_id = p_venue_id AND upper(o.currency_code) = v_cur AND o.method = 'till'
    AND public.issue_4490_venue_service_date(p_venue_id, o.created_at) = p_date;
  SELECT COALESCE(sum(a.amount_minor), 0) INTO v_booked_online
  FROM public.stay_payment_attempts a
  JOIN public.stay_reservation_groups g ON g.id = a.group_id
  WHERE g.venue_id = p_venue_id AND a.state = 'succeeded' AND upper(a.currency_code) = v_cur
    AND public.issue_4490_venue_service_date(p_venue_id, a.succeeded_at) = p_date;
  v_money_day := public.issue_4490_venue_money_day(p_venue_id, p_date);

  RETURN jsonb_build_object(
    'version', 1,
    'businessDate', p_date,
    'currency', v_cur,
    'timezone', v_tz,
    'takings', v_takings,
    'byMethod', v_by_method,
    'people', v_people,
    'tipsByServer', v_tips,
    'tipsOtherMinor', v_tips_other,
    'tipsByMethod', v_tips_by_method,
    'refunds', v_refunds,
    'refundsReturned', v_back,
    'refundsToSort', (SELECT count(*) FROM public.issue_5022_refunds_to_sort(p_venue_id)),
    'voids', v_voids,
    'serviceChargeMinor', (v_takings->>'serviceChargeMinor')::bigint,
    'net', jsonb_build_object('takingsMinor', v_amount - v_ref_amount + v_back_amount, 'tipMinor', v_tip - v_ref_tip + v_back_tip),
    'depositsUsed', v_deposits_used,
    'depositRefunded', v_deposit_refunded,
    'orderedOnline', v_online_orders,
    'door', v_door,
    'categories', jsonb_build_object('bookingsMinor', v_bookings, 'onOpenChecksMinor', v_on_open,
      'foodAndDrinkMinor', v_amount - v_bookings - v_on_open),
    'card', v_card,
    'cash', jsonb_build_object(
      'floatMinor', v_float,
      'floatSetAtLocal', CASE WHEN v_float_at IS NULL THEN NULL ELSE to_char(v_float_at AT TIME ZONE v_tz, 'HH24:MI') END,
      'cashPaymentsMinor', v_cash_pay, 'cashTipsMinor', v_cash_tip, 'doorCashMinor', v_door_cash,
      'cashRefundsMinor', v_cash_ref, 'paidOutMinor', v_paid_out, 'paidOuts', v_paid_outs,
      'expectedMinor', v_expected),
    'paidInToday', v_money_day,
    'reconcile', jsonb_build_object(
      'tillBookingsAtVenueMinor', v_till_at_venue,
      'tillBookingsOnlineMinor', v_till_online,
      'doorMinor', v_door_total,
      'bookedOnlineMinor', v_booked_online,
      'atVenueMatches', (v_money_day->'paidIn'->>'atVenue')::bigint = v_till_at_venue + v_door_total,
      'onlineMatches', (v_money_day->'paidIn'->>'online')::bigint = v_till_online + v_booked_online,
      'byMethodMatches', COALESCE((SELECT sum((e->>'amountMinor')::bigint) FROM jsonb_array_elements(v_by_method) e), 0) = v_amount,
      'byPersonMatches', COALESCE((SELECT sum((e->>'salesMinor')::bigint) FROM jsonb_array_elements(v_people) e), 0) = v_amount,
      'tipsMatch', COALESCE((SELECT sum((e->>'tipsServedMinor')::bigint) FROM jsonb_array_elements(v_tips) e), 0)
        + v_tips_other = v_tip),
    'paymentIds', to_jsonb(v_pay),
    -- #5022: the refunds made, then what happened to card refunds that day.
    'refundIds', to_jsonb(v_ref) || (SELECT COALESCE(jsonb_agg(r.id ORDER BY r.created_at, r.id), '[]'::jsonb)
                                     FROM public.issue_5022_day_refund_rows(p_venue_id, p_date) r WHERE r.kind <> 'refund')
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_day_summary(p_venue_id uuid, p_date date, p_actor uuid, p_device_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_venue public.venue_listings%ROWTYPE;
  v_today date;
  v_date date;
  v_row public.venue_day_closes%ROWTYPE;
  v_live jsonb;
  v_totals jsonb;
  v_checks jsonb;
  v_late jsonb := jsonb_build_object('count', 0, 'amountMinor', 0, 'tipMinor', 0, 'payments', '[]'::jsonb,
                                     'refundCount', 0, 'refundMinor', 0, 'refunds', '[]'::jsonb,
                                     'refundsReturned', jsonb_build_object('count', 0, 'amountMinor', 0));
  v_tz text;
  v_blocking integer;
BEGIN
  v_venue := public.issue_4490_day_gate(p_venue_id, p_actor, p_device_user);
  v_today := public.issue_4490_venue_service_date(v_venue.id, now());
  v_date := COALESCE(p_date, v_today);
  PERFORM public.issue_4490_day_check_date(v_venue.id, v_date);
  v_tz := public.issue_4490_venue_timezone(v_venue.id);
  SELECT * INTO v_row FROM public.venue_day_closes WHERE venue_id = v_venue.id AND business_date = v_date;
  v_live := public.issue_4490_day_totals(v_venue.id, v_date);
  v_checks := public.issue_4490_day_open_checks(v_venue.id, v_date);
  SELECT count(*) INTO v_blocking FROM jsonb_array_elements(v_checks) e WHERE (e->>'blocks')::boolean;
  IF v_row.state = 'closed' THEN
    v_totals := v_row.totals;
    -- Late: money of this day the snapshot does not hold (landed after the
    -- close). Shown, never added into the snapshot, no reopen needed.
    WITH lp AS (
      SELECT p.* FROM public.venue_till_payments p
      WHERE p.id IN (SELECT (x)::uuid FROM jsonb_array_elements_text(v_live->'paymentIds') x)
        AND p.id NOT IN (SELECT (x)::uuid FROM jsonb_array_elements_text(COALESCE(v_totals->'paymentIds', '[]'::jsonb)) x)
    ), lr AS (
      SELECT r.* FROM public.issue_5022_day_refund_rows(v_venue.id, v_date) r
      WHERE r.id NOT IN (SELECT (x)::uuid FROM jsonb_array_elements_text(COALESCE(v_totals->'refundIds', '[]'::jsonb)) x)
    )
    SELECT jsonb_build_object(
        'count', (SELECT count(*) FROM lp),
        'amountMinor', COALESCE((SELECT sum(amount_minor) FROM lp), 0),
        'tipMinor', COALESCE((SELECT sum(tip_minor) FROM lp), 0),
        'payments', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'paymentId', lp.id, 'method', public.issue_4490_close_method_key(lp.method, lp.provider_channel),
            'amountMinor', lp.amount_minor, 'tipMinor', lp.tip_minor, 'paidLate', lp.paid_late,
            'paidAtLocal', to_char(lp.paid_at AT TIME ZONE v_tz, 'HH24:MI'),
            'checkLabel', COALESCE(s.check_label, (SELECT q.label FROM public.qr_spots q WHERE q.id = s.qr_spot_id)),
            'takenBy', public.issue_4490_close_person(v_venue.id, lp.taken_by_user_id))
            ORDER BY lp.paid_at, lp.id)
          FROM lp JOIN public.venue_till_sales s ON s.id = lp.sale_id), '[]'::jsonb),
        'refundCount', (SELECT count(*) FROM lr WHERE kind <> 'failed' AND NOT undone),
        'refundMinor', COALESCE((SELECT sum(amount_minor + tip_minor) FROM lr WHERE kind <> 'failed' AND NOT undone), 0),
        'refunds', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'refundId', lr.id, 'method', lr.method, 'amountMinor', lr.amount_minor, 'tipMinor', lr.tip_minor,
            'atLocal', to_char(lr.created_at AT TIME ZONE v_tz, 'HH24:MI')) ORDER BY lr.created_at, lr.id)
          FROM lr WHERE lr.kind <> 'failed' AND NOT lr.undone), '[]'::jsonb),
        -- #5022: failed on that day after the close, of refunds counted in the
        -- closed day or on an earlier one. One both sent and failed after the
        -- close is in neither figure.
        'refundsReturned', (SELECT jsonb_build_object(
            'count', count(*) FILTER (WHERE kind = 'failed') - count(*) FILTER (WHERE undone),
            'amountMinor', COALESCE(sum(amount_minor + tip_minor) FILTER (WHERE kind = 'failed'), 0)
              - COALESCE(sum(amount_minor + tip_minor) FILTER (WHERE undone), 0)) FROM lr))
      INTO v_late;
  ELSE
    v_totals := v_live;
  END IF;
  RETURN jsonb_build_object(
    'venueId', v_venue.id,
    'venueName', v_venue.name,
    'brandId', v_venue.brand_id,
    'businessDate', v_date,
    'today', v_today,
    'timezone', v_tz,
    'currency', v_totals->>'currency',
    'paper', COALESCE((SELECT s.print_paper FROM public.venue_till_settings s WHERE s.venue_id = v_venue.id), 'a4'),
    'state', COALESCE(v_row.state, 'open'),
    'close', CASE WHEN v_row.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', v_row.id,
      'closedAtLocal', CASE WHEN v_row.closed_at IS NULL THEN NULL
                            ELSE to_char(v_row.closed_at AT TIME ZONE v_tz, 'HH24:MI') END,
      'closedBy', CASE WHEN v_row.closed_by_user_id IS NULL THEN NULL
                       ELSE public.issue_4490_close_person(v_venue.id, v_row.closed_by_user_id) END,
      'cashCountedMinor', v_row.cash_counted_minor,
      'cashExpectedMinor', v_row.cash_expected_minor,
      'differenceMinor', v_row.difference_minor,
      'reopenCount', v_row.reopen_count,
      'reopenReason', v_row.reopen_reason,
      'canReopen', v_row.state = 'closed' AND v_date >= v_today - 7) END,
    'history', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'closedAtLocal', h->>'closedAtLocal', 'reopenedAtLocal', h->>'reopenedAtLocal',
        'reopenedBy', h->'reopenedBy', 'reason', h->>'reason',
        'differenceMinor', (h->>'differenceMinor')::bigint,
        'takingsMinor', (h->'totals'->'takings'->>'amountMinor')::bigint))
      FROM jsonb_array_elements(COALESCE(v_row.history, '[]'::jsonb)) h), '[]'::jsonb),
    'totals', v_totals - 'paymentIds' - 'refundIds',
    -- #5022: failed refunds nobody has sorted out, now, from any day.
    'refundsToSort', (v_live->>'refundsToSort')::integer,
    'late', v_late,
    'openChecks', v_checks,
    'blockingCount', v_blocking,
    'canClose', COALESCE(v_row.state, 'open') <> 'closed' AND v_blocking = 0,
    -- #4490 08-O5C (T16): guest orders still waiting for a swap or refund.
    'soldOutAfterPayment', public.issue_4490_sold_out_open(v_venue.id)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_day_export(p_venue_id uuid, p_date date, p_actor uuid, p_device_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_venue public.venue_listings%ROWTYPE;
  v_pay uuid[];
  v_tz text;
  v_row public.venue_day_closes%ROWTYPE;
  v_closed uuid[] := '{}'::uuid[];
  v_closed_refunds uuid[] := '{}'::uuid[];
BEGIN
  -- #4490 08-O5 fix 3: on a Till device the export consumes an export
  -- approval for this venue's day (single use).
  PERFORM public.issue_4490_pin_step_up_take(p_venue_id, p_actor, p_device_user, 'export',
    p_venue_id::text || ':' || COALESCE(p_date::text, ''),
    'export:' || gen_random_uuid()::text, true);
  v_venue := public.issue_4490_day_gate(p_venue_id, p_actor, p_device_user);
  PERFORM public.issue_4490_day_check_date(v_venue.id, p_date);
  v_tz := public.issue_4490_venue_timezone(v_venue.id);
  v_pay := public.issue_4490_day_payment_ids(v_venue.id, p_date);
  SELECT * INTO v_row FROM public.venue_day_closes WHERE venue_id = v_venue.id AND business_date = p_date;
  IF v_row.state = 'closed' THEN
    SELECT COALESCE(array_agg((x)::uuid), '{}'::uuid[]) INTO v_closed
    FROM jsonb_array_elements_text(COALESCE(v_row.totals->'paymentIds', '[]'::jsonb)) x;
    SELECT COALESCE(array_agg((x)::uuid), '{}'::uuid[]) INTO v_closed_refunds
    FROM jsonb_array_elements_text(COALESCE(v_row.totals->'refundIds', '[]'::jsonb)) x;
  END IF;
  RETURN jsonb_build_object(
    'refundsReturned', (SELECT jsonb_build_object('count', count(*), 'amountMinor', COALESCE(sum(r.amount_minor + r.tip_minor), 0))
                        FROM public.issue_5022_day_refund_rows(v_venue.id, p_date) r WHERE r.kind = 'failed'),
    'refundsToSort', (SELECT count(*) FROM public.issue_5022_refunds_to_sort(v_venue.id)),
    -- One row for each refund movement of the day, signed: money out is minus,
    -- a card refund that did not go through comes back plus. The payment may be
    -- from an earlier day.
    'refundRows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'paymentId', r.payment_id,
        'reference', upper(right(replace(r.payment_id::text, '-', ''), 8)),
        'atLocal', to_char(r.created_at AT TIME ZONE v_tz, 'YYYY-MM-DD HH24:MI'),
        'check', COALESCE(s.check_label, (SELECT q.label FROM public.qr_spots q WHERE q.id = s.qr_spot_id)),
        'kind', r.kind,
        'method', public.issue_4490_close_method_key(r.method, r.provider_channel),
        'amountMinor', CASE WHEN r.kind = 'failed' THEN 1 ELSE -1 END * r.amount_minor,
        'tipMinor', CASE WHEN r.kind = 'failed' THEN 1 ELSE -1 END * r.tip_minor,
        'by', public.issue_4490_close_person(v_venue.id, r.by_user_id),
        'late', COALESCE(v_row.state = 'closed', false) AND NOT (r.id = ANY(v_closed_refunds)))
        ORDER BY r.created_at, r.kind <> 'refund', r.id)
      FROM public.issue_5022_day_refund_rows(v_venue.id, p_date) r
      JOIN public.venue_till_payments p ON p.id = r.payment_id JOIN public.venue_till_sales s ON s.id = p.sale_id), '[]'::jsonb),
    'venueName', v_venue.name,
    'businessDate', p_date,
    'currency', (SELECT upper(b.default_currency) FROM public.brands b WHERE b.id = v_venue.brand_id),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'paymentId', p.id,
        'reference', upper(right(replace(p.id::text, '-', ''), 8)),
        'paidAtLocal', to_char(p.paid_at AT TIME ZONE v_tz, 'YYYY-MM-DD HH24:MI'),
        'check', COALESCE(s.check_label, (SELECT q.label FROM public.qr_spots q WHERE q.id = s.qr_spot_id)),
        'method', public.issue_4490_close_method_key(p.method, p.provider_channel),
        'amountMinor', p.amount_minor,
        'serviceChargeMinor', p.service_charge_minor,
        'tipMinor', p.tip_minor,
        'guestFeeMinor', CASE WHEN p.method IN ('tap', 'scan')
          THEN GREATEST(COALESCE(p.charged_minor, p.amount_minor + p.tip_minor) - p.amount_minor - p.tip_minor, 0)
          ELSE 0 END,
        -- #5022: what the guest really got back.
        'refundedMinor', COALESCE((SELECT sum(r.amount_minor + r.tip_minor) FROM public.venue_till_refunds r
                                   WHERE r.payment_id = p.id AND public.issue_5022_till_refund_status(r.source_refund_id) <> 'failed'), 0),
        'refundStatus', public.issue_5022_till_payment_refund(p.id)->>'refundStatus',
        'takenBy', public.issue_4490_close_person(v_venue.id, p.taken_by_user_id),
        'server', public.issue_4490_close_person(v_venue.id, p.server_user_id),
        'paidAfterCancel', p.paid_late,
        'late', v_row.state = 'closed' AND NOT (p.id = ANY(v_closed)))
        ORDER BY p.paid_at, p.id)
      FROM public.venue_till_payments p JOIN public.venue_till_sales s ON s.id = p.sale_id
      WHERE p.id = ANY(v_pay)), '[]'::jsonb));
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_till_refund_offer_parts(p_venue_id uuid)
 RETURNS TABLE(group_id uuid, amount_minor bigint, refunded_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH pay AS (
    SELECT p.id, p.amount_minor AS gross, s.paid_at AS sale_paid_at
    FROM public.venue_till_payments p JOIN public.venue_till_sales s ON s.id = p.sale_id
    WHERE s.venue_id = p_venue_id AND s.paid_at IS NOT NULL
  ), alloc AS (
    SELECT o.till_payment_id AS payment_id, o.group_id, sum(o.amount_minor) AS a
    FROM public.venue_offline_payments o JOIN pay ON pay.id = o.till_payment_id
    WHERE o.method = 'till'
    GROUP BY o.till_payment_id, o.group_id
  ), line_ref AS (
    -- Money a line refund already gave back from this payment, per booking.
    SELECT r.payment_id, l.stay_group_id AS group_id, sum(r.amount_minor) AS lr
    FROM public.venue_till_refunds r
    JOIN public.venue_till_lines l ON l.id = r.line_id
    JOIN pay ON pay.id = r.payment_id
    GROUP BY r.payment_id, l.stay_group_id
  ), refs AS (
    SELECT r.id, r.payment_id, r.amount_minor, r.created_at,
           sum(r.amount_minor) OVER (PARTITION BY r.payment_id ORDER BY r.created_at, r.id) AS c_to,
           pay.gross - COALESCE((SELECT sum(r0.amount_minor) FROM public.venue_till_refunds r0
                                 WHERE r0.payment_id = r.payment_id
                                   AND (r0.line_id IS NOT NULL OR r0.created_at < pay.sale_paid_at)), 0) AS m
    FROM public.venue_till_refunds r JOIN pay ON pay.id = r.payment_id
    WHERE r.line_id IS NULL AND r.created_at >= pay.sale_paid_at
  )
  SELECT a.group_id,
         (floor(refs.c_to::numeric * GREATEST(a.a - COALESCE(lr.lr, 0), 0) / refs.m + 0.5)
          - floor((refs.c_to - refs.amount_minor)::numeric * GREATEST(a.a - COALESCE(lr.lr, 0), 0) / refs.m + 0.5))::bigint * mv.way,
         mv.at
  FROM refs
  -- #5022: a card refund that failed takes its part back on that day, and
  -- each time the money went out again it counts again.
  CROSS JOIN LATERAL (
    SELECT 1 AS way, refs.created_at AS at
    UNION ALL
    SELECT CASE m.kind WHEN 'failed' THEN -1 ELSE 1 END, m.created_at FROM public.venue_till_refund_moves m WHERE m.refund_id = refs.id
  ) mv
  JOIN alloc a ON a.payment_id = refs.payment_id
  LEFT JOIN line_ref lr ON lr.payment_id = a.payment_id AND lr.group_id = a.group_id
  WHERE refs.m > 0
$function$;

REVOKE ALL ON FUNCTION public.issue_5022_till_payment_refund(uuid, uuid), public.issue_5022_refunds_to_sort(uuid),
  public.issue_5022_day_refund_rows(uuid, date) FROM PUBLIC, anon, authenticated, service_role;
