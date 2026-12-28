-- Issue #5022 (D8): the discount report counts what the host kept.
--
-- * Money is after refunds. An order refunded in full adds nothing, not even a
--   count. A part-refunded order adds what is left, and the same share of what
--   its discounts gave away.
-- * Each currency has its own totals, in the new `byCurrency` list.
-- * A buyer is new when they bought nothing from the brand before: tickets,
--   table orders and table deposits, matched by account, email or phone.
--
-- Every old field stays, with its old name and type, for apps already
-- installed. The old money fields can hold one currency only: the brand's own,
-- or the one with most orders when nothing was sold in the brand's own. The new
-- `currency` field says which. Counts and the new-buyer share cover all orders.
--
-- Invariant I-5022-DISCOUNT-REPORT-AFTER-REFUNDS | issue #5022 | enforced by
--   supabase/migrations/__tests__/issue_5022_discount_report.implementor.pg17.test.sql

CREATE OR REPLACE FUNCTION public.brand_discount_report(p_brand_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_result jsonb;
BEGIN
  IF COALESCE(public.biz_brand_effective_rank(p_brand_id,auth.uid()),0)<20
     AND COALESCE(auth.role(),'')<>'service_role' THEN RAISE EXCEPTION 'insufficient_permission'; END IF;
  WITH purchases AS MATERIALIZED (
    -- Everything bought from the brand and not refunded in full. Guest-list
    -- tickets still make somebody a known guest, but are never in the report.
    SELECT 'ticket'::text AS order_kind, o.id AS order_id, o.buyer_user_id AS user_id,
      lower(NULLIF(btrim(o.buyer_email),'')) AS email,
      NULLIF(btrim(COALESCE(o.buyer_phone_e164,o.buyer_phone)),'') AS phone, o.created_at,
      COALESCE(o.source,'online_checkout')<>'comp' AS sold
    FROM public.orders o JOIN public.events e ON e.id=o.event_id
    WHERE e.brand_id=p_brand_id AND o.created_at<p_to AND o.payment_status IN ('paid','partial_refund')
    UNION ALL
    SELECT 'venue_order',v.id,v.buyer_user_id,lower(NULLIF(btrim(v.buyer_email),'')),
      NULLIF(btrim(v.buyer_phone_e164),''),v.created_at,true
    FROM public.venue_orders v
    WHERE v.brand_id=p_brand_id AND v.created_at<p_to AND v.payment_status IN ('paid','partial_refund')
      -- A cancelled round on a tab closed in cash, and a cancelled free order,
      -- were never served: nothing was sold or given away.
      AND NOT public.issue_5022_round_never_paid(v)
      AND NOT (v.fulfillment_status='cancelled' AND v.total_cents=0)
    UNION ALL
    SELECT 'reservation_deposit',s.id,s.consumer_user_id,lower(NULLIF(btrim(s.buyer_email),'')),
      NULLIF(btrim(s.buyer_phone_e164),''),s.created_at,true
    FROM public.reservation_checkout_sessions s
    WHERE s.brand_id=p_brand_id AND s.created_at<p_to AND s.status='completed'
      AND NOT EXISTS (SELECT 1 FROM public.source_refunds r
        WHERE r.source_type='venue_reservation' AND r.source_id=s.id
        GROUP BY r.source_id HAVING sum(r.buyer_refund_processed_cents)>=s.amount_cents AND s.amount_cents>0)
  ), picked AS MATERIALIZED (
    SELECT p.* FROM purchases p
    WHERE p.sold AND p.created_at>=p_from
      AND EXISTS(SELECT 1 FROM public.order_discount_lines dl WHERE dl.order_kind=p.order_kind AND dl.order_id=p.order_id)
  ), money AS (
    SELECT 'ticket'::text AS order_kind,m.id AS order_id,m.money FROM public.issue_5022_ticket_money(
      ARRAY(SELECT order_id FROM picked WHERE order_kind='ticket'),false) m
    UNION ALL
    SELECT 'venue_order',m.id,m.money FROM public.issue_5022_venue_money(
      ARRAY(SELECT order_id FROM picked WHERE order_kind='venue_order'),false) m
    UNION ALL
    SELECT 'reservation_deposit',m.id,m.money FROM public.issue_5022_deposit_money(
      ARRAY(SELECT order_id FROM picked WHERE order_kind='reservation_deposit'),false) m
  ), kept AS MATERIALIZED (
    SELECT p.order_kind,p.order_id,upper(btrim(m.money->>'currency')) AS currency,
      (m.money->>'paidMinor')::bigint AS paid,
      (m.money->>'paidMinor')::bigint-(m.money->>'refundedMinor')::bigint AS revenue,
      NOT EXISTS(SELECT 1 FROM purchases older
        WHERE older.created_at<p.created_at
          AND (older.user_id=p.user_id OR older.email=p.email OR older.phone=p.phone))
        AND COALESCE(p.user_id::text,p.email,p.phone) IS NOT NULL AS new_buyer
    FROM picked p JOIN money m ON m.order_kind=p.order_kind AND m.order_id=p.order_id
    -- Free orders have nothing to refund and stay.
    WHERE (m.money->>'refundedMinor')::bigint=0
       OR (m.money->>'paidMinor')::bigint>(m.money->>'refundedMinor')::bigint
  ), per_discount AS (
    SELECT k.currency,dl.discount_id,max(dl.name_snapshot) AS name,
      sum(CASE WHEN k.paid>0 AND k.revenue<k.paid THEN round(dl.amount_minor::numeric*k.revenue/k.paid)
               ELSE dl.amount_minor END)::bigint AS given_away,
      count(DISTINCT (dl.order_kind,dl.order_id))::integer AS orders
    FROM public.order_discount_lines dl JOIN kept k ON k.order_kind=dl.order_kind AND k.order_id=dl.order_id
    WHERE dl.brand_id=p_brand_id GROUP BY k.currency,dl.discount_id
  ), per_currency AS (
    SELECT k.currency,count(*)::integer AS orders,sum(k.revenue)::bigint AS revenue,
      count(*) FILTER (WHERE k.new_buyer)::integer AS new_buyers,
      COALESCE((SELECT sum(d.given_away) FROM per_discount d WHERE d.currency=k.currency),0)::bigint AS given_away
    FROM kept k GROUP BY k.currency
  ), main AS (
    SELECT COALESCE(
      (SELECT c.currency FROM per_currency c ORDER BY c.currency=b.own DESC,c.orders DESC,c.currency LIMIT 1),
      b.own) AS currency
    FROM (SELECT (SELECT upper(btrim(default_currency)) FROM public.brands WHERE id=p_brand_id) AS own) b
  )
  SELECT jsonb_build_object(
    'orders',COALESCE((SELECT sum(orders) FROM per_currency),0),
    'revenueCents',COALESCE((SELECT c.revenue FROM per_currency c WHERE c.currency=main.currency),0),
    'amountGivenAwayCents',COALESCE((SELECT c.given_away FROM per_currency c WHERE c.currency=main.currency),0),
    'firstTimeBuyerPercent',COALESCE((SELECT round(100.0*sum(new_buyers)/NULLIF(sum(orders),0),1) FROM per_currency),0),
    'discounts',COALESCE((SELECT jsonb_agg(jsonb_build_object('discountId',t.discount_id,'name',t.name,
        'orders',t.orders,'amountGivenAwayCents',t.given_away) ORDER BY t.given_away DESC,t.discount_id)
      FROM (SELECT d.discount_id,max(d.name) AS name,sum(d.orders)::integer AS orders,
              COALESCE(sum(d.given_away) FILTER (WHERE d.currency=main.currency),0)::bigint AS given_away
            FROM per_discount d GROUP BY d.discount_id) t),'[]'::jsonb),
    'currency',main.currency,
    'byCurrency',COALESCE((SELECT jsonb_agg(jsonb_build_object('currency',c.currency,'orders',c.orders,
        'revenueCents',c.revenue,'amountGivenAwayCents',c.given_away,
        'firstTimeBuyerPercent',round(100.0*c.new_buyers/c.orders,1),
        'discounts',COALESCE((SELECT jsonb_agg(jsonb_build_object('discountId',d.discount_id,'name',d.name,
            'orders',d.orders,'amountGivenAwayCents',d.given_away) ORDER BY d.given_away DESC,d.discount_id)
          FROM per_discount d WHERE d.currency=c.currency),'[]'::jsonb))
        ORDER BY c.currency=main.currency DESC,c.orders DESC,c.currency)
      FROM per_currency c),'[]'::jsonb))
  INTO v_result FROM main;
  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.brand_discount_report(uuid, timestamp with time zone, timestamp with time zone) IS
  '#5022: discounted orders after refunds. byCurrency has one set of totals per currency; the older money fields carry the one named in currency.';
