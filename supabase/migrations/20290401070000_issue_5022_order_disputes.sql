-- Issue #5022 (D7, server input): disputed money for each order, from both
-- payment providers, for a brand's finance people.
--
-- What counts is what payouts already hold back:
--   Stripe    every dispute that was not won or closed as a warning
--   Paystack  every dispute still open, and one the host accepted
-- A dispute on a plan's later payment belongs to its order. The answer has one
-- entry for each order the caller may read, zero when nothing is disputed; an
-- order they may not read is left out.
--
-- Invariant I-5022-ORDER-DISPUTES-MATCH-PAYOUTS | issue #5022 | enforced by
--   supabase/migrations/__tests__/issue_5022_order_disputes.implementor.pg17.test.sql

BEGIN;

CREATE FUNCTION public.biz_order_disputes(p_kind text, p_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('ticket', 'venue_order') THEN
    RAISE EXCEPTION 'order_money_kind_unknown' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_ids) > 200 THEN
    RAISE EXCEPTION 'order_money_too_many' USING ERRCODE = '22023';
  END IF;
  WITH refs AS MATERIALIZED (
    SELECT o.id, e.brand_id FROM public.orders o JOIN public.events e ON e.id = o.event_id
    WHERE p_kind = 'ticket' AND o.id = ANY (p_ids) AND e.deleted_at IS NULL
    UNION ALL
    SELECT v.id, v.brand_id FROM public.venue_orders v WHERE p_kind = 'venue_order' AND v.id = ANY (p_ids)
  ), readable AS MATERIALIZED (
    SELECT b.brand_id FROM (SELECT DISTINCT brand_id FROM refs) b
    -- Who may see the brand's payments and its dispute records today.
    WHERE public.biz_can_view_payments_for_brand(b.brand_id, v_uid)
  ), mine AS MATERIALIZED (
    SELECT r.id FROM refs r JOIN readable b ON b.brand_id = r.brand_id
  ), plan AS MATERIALIZED (
    SELECT i.id, i.order_id, i.stripe_charge_id FROM public.order_installments i
    WHERE p_kind = 'ticket' AND i.order_id IN (SELECT m.id FROM mine m)
  ), found AS (
    SELECT m.id AS order_id, d.status = 'lost' AS lost, d.amount::bigint AS amount
    FROM mine m JOIN public.stripe_disputes d
      ON (p_kind = 'venue_order' AND d.venue_order_id = m.id)
      OR (p_kind = 'ticket' AND (d.order_id = m.id
            OR d.stripe_charge_id IN (SELECT p.stripe_charge_id FROM plan p WHERE p.order_id = m.id)))
    WHERE d.status NOT IN ('won', 'warning_closed')
    UNION ALL
    SELECT m.id, d.is_resolved, d.amount_cents::bigint
    FROM mine m JOIN public.paystack_disputes d
      ON (p_kind = 'venue_order' AND d.venue_menu_order_id = m.id)
      OR (p_kind = 'ticket' AND (d.order_id = m.id
            OR d.order_installment_id IN (SELECT p.id FROM plan p WHERE p.order_id = m.id)))
    WHERE NOT d.is_resolved
       OR lower(COALESCE(d.resolution, '')) IN ('merchant-accepted', 'merchant_accepted', 'accepted')
  )
  SELECT jsonb_object_agg(x.id, jsonb_build_object(
           'openMinor', x.open, 'lostMinor', x.lost, 'disputedMinor', x.open + x.lost))
  INTO v_result
  FROM (
    SELECT m.id, COALESCE(sum(f.amount) FILTER (WHERE NOT f.lost), 0)::bigint AS open,
           COALESCE(sum(f.amount) FILTER (WHERE f.lost), 0)::bigint AS lost
    FROM mine m LEFT JOIN found f ON f.order_id = m.id GROUP BY m.id
  ) x;
  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$function$;

COMMENT ON FUNCTION public.biz_order_disputes(text, uuid[]) IS
  '#5022: disputed money of up to 200 ticket or table orders, by the rule payouts use. Owner, brand admin and finance manager.';

REVOKE ALL ON FUNCTION public.biz_order_disputes(text, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.biz_order_disputes(text, uuid[]) TO authenticated, service_role;

COMMIT;
