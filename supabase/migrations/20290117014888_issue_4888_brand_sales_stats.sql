-- Issue #4888 (Slice B1): brand totals come from one server sum instead of every order row.
--
-- The Host app's brand tiles (lifetime revenue, last-7-days revenue, attendees) used to download
-- EVERY order row of every brand (orders + events!inner + order_line_items + tickets) on each
-- brand list / brand detail read, then add them up on the phone. Under an order storm those reads
-- hit statement timeouts (57014) and Home showed "We couldn't load your brand data" and ₦0.
--
-- public.biz_brand_sales_stats(p_brand_ids) returns the same sums in one call, one row per
-- (brand, currency). It applies exactly the rules of the client code it replaces
-- (mingla-business brandsService.aggregateBrandStatsByBrandIds + utils/compOrders
-- activeAdmissionCount):
--   * orders whose payment_status is failed, cancelled or refunded (or NULL, as PostgREST's
--     not.in excluded) are skipped;
--   * revenue = total_cents - refunded_amount_cents, per trimmed upper-case currency; an order
--     with no currency counts toward attendees only (its row has currency NULL);
--   * last-7-days revenue = the same, for orders created in the last 7 days;
--   * attendees per order = the admits of its live tickets (valid, used, transferred; a ticket
--     with admits_count > 0 counts admits_count, otherwise 1) when at least one live ticket has
--     admits_count > 0, else the sum of the order's line quantities.
-- Visibility matches what the caller could read before through RLS: only brands where
-- biz_is_brand_member_for_read_for_caller(id) is true (checked ONCE per brand, not per row), and
-- only events with deleted_at IS NULL (the events / orders read policies' own filter).

CREATE OR REPLACE FUNCTION public.biz_brand_sales_stats(p_brand_ids uuid[])
RETURNS TABLE (
  brand_id uuid,
  currency text,
  rev_cents bigint,
  rev7d_cents bigint,
  attendees bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH allowed AS MATERIALIZED (
    SELECT DISTINCT b.id
    FROM unnest(coalesce(p_brand_ids, '{}'::uuid[])) AS b(id)
    WHERE b.id IS NOT NULL
      AND public.biz_is_brand_member_for_read_for_caller(b.id)
  ),
  per_order AS (
    SELECT
      e.brand_id,
      nullif(upper(btrim(coalesce(o.currency, ''))), '') AS currency,
      (coalesce(o.total_cents, 0)::bigint - coalesce(o.refunded_amount_cents, 0)::bigint) AS net_cents,
      (o.created_at IS NOT NULL AND o.created_at >= now() - interval '7 days') AS in_7d,
      CASE
        WHEN coalesce(tk.any_known, false) THEN tk.live_admits
        ELSE coalesce(li.line_qty, 0)
      END AS attendees
    FROM allowed a
    JOIN public.events e
      ON e.brand_id = a.id
     AND e.deleted_at IS NULL
    JOIN public.orders o
      ON o.event_id = e.id
    LEFT JOIN LATERAL (
      SELECT sum(coalesce(l.quantity, 0))::bigint AS line_qty
      FROM public.order_line_items l
      WHERE l.order_id = o.id
    ) li ON true
    LEFT JOIN LATERAL (
      SELECT
        bool_or(t.admits_count > 0) AS any_known,
        coalesce(sum(CASE WHEN t.admits_count > 0 THEN t.admits_count ELSE 1 END), 0)::bigint AS live_admits
      FROM public.tickets t
      WHERE t.order_id = o.id
        AND t.status IN ('valid', 'used', 'transferred')
    ) tk ON true
    WHERE o.payment_status NOT IN ('failed', 'cancelled', 'refunded')
  )
  SELECT
    p.brand_id,
    p.currency,
    CASE WHEN p.currency IS NULL THEN 0 ELSE sum(p.net_cents) END::bigint AS rev_cents,
    CASE WHEN p.currency IS NULL THEN 0
         ELSE coalesce(sum(p.net_cents) FILTER (WHERE p.in_7d), 0) END::bigint AS rev7d_cents,
    sum(p.attendees)::bigint AS attendees
  FROM per_order p
  GROUP BY p.brand_id, p.currency;
$$;

ALTER FUNCTION public.biz_brand_sales_stats(uuid[]) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.biz_brand_sales_stats(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_brand_sales_stats(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.biz_brand_sales_stats(uuid[]) IS
  '#4888: per (brand, currency) lifetime revenue, last-7-days revenue and attendees for the Host '
  'brand tiles, for brands the caller can read (biz_is_brand_member_for_read_for_caller, once per '
  'brand). Same rules as the client aggregate it replaces; no order rows leave the database.';
