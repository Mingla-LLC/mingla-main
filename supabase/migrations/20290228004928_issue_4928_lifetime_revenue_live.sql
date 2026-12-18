-- #4928: Host Home "Total lifetime revenue" counts every sale as it happens.
--
-- Before: brand_get_payout_screen.lifetime_sales_cents summed payout_release_items (gross less
-- refunded). Those rows are written only by the 30-minute payout-release sweep, which files a sale
-- at least 24 hours after payment and only once its fee snapshot exists (90th percentile about five
-- days), never files cash door sales, never files sales from before brands.payout_hold_cutover_at,
-- and skips venue-collected and stay sales. So Home showed a fraction of what the host had sold
-- (one brand showed NGN 60,000 of NGN 340,000 paid).
--
-- After: public.brand_lifetime_sales(p_brand_id) computes the figure straight from the sale
-- sources, per upper-case currency, net of full and partial refunds:
--   * ticket orders paid or partly refunded with a positive total, any payment method (card,
--     wallet, Tap to Pay, card reader, cash, manual): coalesce(buyer_total_cents, total_cents)
--     (the ledger's gross, #3872 F10) less refunded_amount_cents;
--   * collected payment-plan instalments of those orders: coalesce(buyer_total_cents,
--     amount_cents) less refunded_amount_cents (only what has actually been paid);
--   * RSVP chip-ins paid or partly refunded: buyer total less the larger of refunded_amount_cents
--     and processed source_refunds (the sweep's rule);
--   * completed venue booking deposits less processed source_refunds;
--   * venue menu and till orders paid or partly refunded (through Mingla or collected by the
--     venue) less the larger of refunded_amount_cents and processed source_refunds;
--   * stays: succeeded payment attempts less succeeded stay refunds, per booking.
-- No 24-hour wait, no fee-snapshot requirement, no payout-cutover filter, so the figure is the same
-- before and after the sweep files a sale. Free, zero-total, pending, failed, cancelled and fully
-- refunded sales add nothing. Every read starts from the brand (events by brand_id, then orders by
-- event_id; the other lanes by their brand_id). No trigger and no new table.
--
-- brand_get_payout_screen is re-created from the production body byte for byte except the
-- lifetime_sales_cents block, which now calls the helper. Same signature, SECURITY DEFINER,
-- search_path and grants; every other field is unchanged. The helper is internal: only the RPC
-- (SECURITY DEFINER, after its biz_can_view_payments_for_brand check) and service_role call it.
--
-- Rollback: re-run the brand_get_payout_screen block from
-- 20281208013645_issue_3645_honest_payout_states.sql, then
-- DROP FUNCTION public.brand_lifetime_sales(uuid).

BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brand_lifetime_sales(p_brand_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $fn$
  WITH brand_events AS (
    SELECT e.id FROM public.events e WHERE e.brand_id=p_brand_id
  ), sales AS (
    -- Ticket orders (online card, wallet, Tap to Pay, card reader, cash, manual).
    SELECT upper(o.currency::text) currency,
      greatest(0,coalesce(o.buyer_total_cents,o.total_cents)::bigint
        -coalesce(o.refunded_amount_cents,0)::bigint) net_cents
    FROM brand_events be JOIN public.orders o ON o.event_id=be.id
    WHERE o.payment_status IN ('paid','partial_refund')
      AND o.total_cents>0 AND coalesce(o.buyer_total_cents,o.total_cents)>0
    UNION ALL
    -- Collected payment-plan instalments (only what has actually been paid).
    SELECT upper(oi.currency::text),
      greatest(0,coalesce(oi.buyer_total_cents,oi.amount_cents)::bigint
        -coalesce(oi.refunded_amount_cents,0)::bigint)
    FROM brand_events be JOIN public.orders o ON o.event_id=be.id
    JOIN public.order_installments oi ON oi.order_id=o.id
    WHERE o.installment_plan_root AND oi.status='collected'
      AND oi.collected_at IS NOT NULL AND oi.amount_cents>0
    UNION ALL
    -- RSVP chip-ins.
    SELECT upper(c.currency),
      greatest(0,coalesce(c.buyer_total_cents,c.amount_cents)::bigint
        -greatest(coalesce(c.refunded_amount_cents,0),coalesce((
          SELECT sum(sr.buyer_refund_processed_cents) FROM public.source_refunds sr
          WHERE sr.source_type='rsvp_contribution' AND sr.source_id=c.id
            AND sr.buyer_state='processed'),0))::bigint)
    FROM public.event_rsvp_contributions c
    WHERE c.brand_id=p_brand_id AND c.status IN ('paid','partially_refunded')
      AND coalesce(c.buyer_total_cents,c.amount_cents)>0
    UNION ALL
    -- Venue booking deposits.
    SELECT upper(s.currency::text),
      greatest(0,s.amount_cents::bigint-coalesce((
        SELECT sum(sr.buyer_refund_processed_cents) FROM public.source_refunds sr
        WHERE sr.source_type='venue_reservation' AND sr.source_id=s.id
          AND sr.buyer_state='processed'),0)::bigint)
    FROM public.reservation_checkout_sessions s
    WHERE s.brand_id=p_brand_id AND s.status='completed' AND s.amount_cents>0
    UNION ALL
    -- Venue menu and till orders (paid through Mingla or collected by the venue).
    SELECT upper(vo.currency),
      greatest(0,vo.total_cents::bigint-greatest(coalesce(vo.refunded_amount_cents,0),coalesce((
        SELECT sum(sr.buyer_refund_processed_cents) FROM public.source_refunds sr
        WHERE sr.source_type='venue_menu_order' AND sr.source_id=vo.id
          AND sr.buyer_state='processed'),0))::bigint)
    FROM public.venue_orders vo
    WHERE vo.brand_id=p_brand_id AND vo.payment_status IN ('paid','partial_refund')
      AND vo.total_cents>0
    UNION ALL
    -- Stays: succeeded payments less succeeded refunds, per booking.
    SELECT upper(g.currency_code::text),
      greatest(0,coalesce((SELECT sum(pa.amount_minor) FROM public.stay_payment_attempts pa
          WHERE pa.group_id=g.id AND pa.state='succeeded'),0)
        -coalesce((SELECT sum(rf.amount_minor) FROM public.stay_refunds rf
          WHERE rf.group_id=g.id AND rf.state='succeeded'),0))::bigint
    FROM public.stay_reservation_groups g
    WHERE g.brand_id=p_brand_id
  )
  SELECT coalesce(jsonb_object_agg(t.currency,t.net_cents ORDER BY t.currency),'{}'::jsonb)
  FROM (
    SELECT s.currency,sum(s.net_cents)::bigint net_cents FROM sales s
    WHERE s.currency IS NOT NULL GROUP BY s.currency HAVING sum(s.net_cents)>0
  ) t;
$fn$;

COMMENT ON FUNCTION public.brand_lifetime_sales(uuid) IS
  'Issue #4928: every paid sale the brand has made on Mingla (tickets incl. cash and Tap to Pay at the door, collected instalments, RSVP chip-ins, venue deposits, venue orders, stays), net of refunds, as {CURRENCY: cents}. Internal: called by brand_get_payout_screen.';

REVOKE ALL ON FUNCTION public.brand_lifetime_sales(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.brand_lifetime_sales(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.brand_get_payout_screen(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $fn$
DECLARE
  v_paused boolean;v_currency text;v_releases jsonb;
  v_lifetime_sales jsonb;
  v_sales_week bigint;v_coming bigint;v_paid_month bigint;
BEGIN
  IF auth.uid() IS NULL OR p_brand_id IS NULL
     OR NOT public.biz_can_view_payments_for_brand(p_brand_id,auth.uid()) THEN
    RAISE EXCEPTION 'insufficient_finance_permission' USING ERRCODE='42501';
  END IF;
  v_paused:=EXISTS(SELECT 1 FROM public.brand_payout_admin_holds h WHERE h.brand_id=p_brand_id);
  SELECT r.currency INTO v_currency FROM public.brand_payout_releases r
   WHERE r.brand_id=p_brand_id AND r.status NOT IN ('cancelled_event','failed')
   ORDER BY r.created_at DESC,r.id LIMIT 1;
  IF v_currency IS NULL THEN
    SELECT lower(b.default_currency) INTO v_currency FROM public.brands b WHERE b.id=p_brand_id;
  END IF;

  WITH rows AS (
    SELECT r.*,
      public.payout_screen_host_state(r.status,r.error_message,r.releasable_at,v_paused,now(),
        p_provider_available_on=>r.provider_available_on) host_state,
      COALESCE(e.title,CASE r.surface WHEN 'rsvp_contribution' THEN 'Chip-ins'
        WHEN 'venue_reservation' THEN 'Bookings' ELSE 'Ticket sales' END) offering_name,
      COALESCE(items.sales_count,0) sales_count,items.last_sale_at,
      COALESCE(items.discount_cents,0) discount_cents,
      COALESCE(items.items,'[]'::jsonb) items,
      COALESCE(credits.transfer_fee_credit_cents,0) transfer_fee_credit_cents,
      COALESCE(leg_fees.transfer_fee_cents,0) transfer_fee_cents,
      COALESCE(leg_fees.stamp_duty_cents,0) stamp_duty_cents,
      CASE WHEN r.provider='paystack' THEN recipient.account_number_masked ELSE stripe_bank.bank_mask END bank_mask
    FROM public.brand_payout_releases r
    LEFT JOIN public.events e ON e.id=r.event_id
    LEFT JOIN LATERAL (
      SELECT count(*)::integer sales_count,max(i.source_finalized_at) last_sale_at,
        COALESCE(sum(CASE i.source_type
          WHEN 'order' THEN COALESCE((SELECT o.discount_cents FROM public.orders o WHERE o.id=i.source_id),0)
          WHEN 'venue_menu_order' THEN COALESCE((SELECT v.discount_cents FROM public.venue_orders v WHERE v.id=i.source_id),0)
          WHEN 'venue_reservation' THEN COALESCE((SELECT s.discount_cents FROM public.reservation_checkout_sessions s WHERE s.id=i.source_id),0)
          ELSE 0 END),0)::bigint discount_cents,
        jsonb_agg(jsonb_build_object(
          'source_type',i.source_type,'source_id',i.source_id,'gross_cents',i.gross_cents,
          'refunded_cents',i.refunded_cents,'disputed_cents',i.disputed_cents,
          'mingla_fee_cents',i.mingla_fee_cents,'net_cents',i.net_cents,
          'discount_cents',CASE i.source_type
            WHEN 'order' THEN COALESCE((SELECT o.discount_cents FROM public.orders o WHERE o.id=i.source_id),0)
            WHEN 'venue_menu_order' THEN COALESCE((SELECT v.discount_cents FROM public.venue_orders v WHERE v.id=i.source_id),0)
            WHEN 'venue_reservation' THEN COALESCE((SELECT s.discount_cents FROM public.reservation_checkout_sessions s WHERE s.id=i.source_id),0)
            ELSE 0 END,
          'paid_at',i.source_finalized_at
        ) ORDER BY i.source_finalized_at DESC,i.id) items
      FROM public.payout_release_items i WHERE i.release_id=r.id
    ) items ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(a.amount_cents),0)::bigint transfer_fee_credit_cents
      FROM public.payout_ledger_adjustments a WHERE a.release_id=r.id AND a.kind='transfer_fee_credit'
    ) credits ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(l.estimated_fee_cents),0)::bigint transfer_fee_cents,
        COALESCE(sum(l.stamp_duty_cents),0)::bigint stamp_duty_cents
      FROM public.payout_transfer_legs l WHERE l.release_id=r.id AND l.kind='organiser'
    ) leg_fees ON true
    LEFT JOIN LATERAL (
      SELECT pr.account_number_masked FROM public.brand_paystack_recipients pr
      WHERE pr.brand_id=r.brand_id AND pr.is_active LIMIT 1
    ) recipient ON true
    LEFT JOIN LATERAL (
      SELECT CASE WHEN ea.last4 IS NULL THEN NULL ELSE '••••'||ea.last4 END bank_mask
      FROM public.stripe_external_accounts ea WHERE ea.brand_id=r.brand_id AND ea.status<>'removed'
      ORDER BY ea.default_for_currency DESC,ea.updated_at DESC LIMIT 1
    ) stripe_bank ON true
    WHERE r.brand_id=p_brand_id AND (v_currency IS NULL OR r.currency=v_currency)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id',id,'event_id',event_id,'offering_name',offering_name,'provider',provider,
    'currency',currency,'ledger_status',status,'host_state',host_state,'due_at',releasable_at,
    'released_at',released_at,'gross_cents',gross_cents,'discount_cents',discount_cents,
    'refunded_cents',refunded_cents,'disputed_cents',disputed_cents,'mingla_fee_cents',mingla_fee_cents,
    'partner_share_cents',partner_share_cents,'permanent_debt_withheld_cents',permanent_debt_withheld_cents,
    'temporary_debt_withheld_cents',temporary_debt_withheld_cents,'maturity_recredit_cents',maturity_recredit_cents,
    'net_release_cents',net_release_cents,'cash_to_bank_cents',organiser_cash_delivered_cents,
    'transfer_fee_credit_cents',transfer_fee_credit_cents,'transfer_fee_cents',transfer_fee_cents,
    'stamp_duty_cents',stamp_duty_cents,'sales_count',sales_count,'last_sale_at',last_sale_at,
    'bank_mask',bank_mask,'clears_at',provider_available_on,'older_pricing',gross_cents>0 AND mingla_fee_cents::numeric/gross_cents::numeric<0.03,
    'items',items
  ) ORDER BY releasable_at DESC,id),'[]'::jsonb) INTO v_releases FROM rows;

  -- #4928: every paid sale, as it happens (not only sales the payout sweep has filed).
  v_lifetime_sales:=public.brand_lifetime_sales(p_brand_id);
  SELECT COALESCE(sum(i.gross_cents),0)::bigint INTO v_sales_week
  FROM public.payout_release_items i JOIN public.brand_payout_releases r ON r.id=i.release_id
  WHERE r.brand_id=p_brand_id AND (v_currency IS NULL OR r.currency=v_currency)
    AND i.source_finalized_at>=date_trunc('week',now());
  SELECT COALESCE(sum(CASE WHEN r.status NOT IN ('released','cancelled_event') THEN greatest(r.net_release_cents,0) ELSE 0 END),0)::bigint,
    COALESCE(sum(CASE WHEN r.status='released' AND r.released_at>=date_trunc('month',now()) THEN r.organiser_cash_delivered_cents ELSE 0 END),0)::bigint
    INTO v_coming,v_paid_month FROM public.brand_payout_releases r
    WHERE r.brand_id=p_brand_id AND (v_currency IS NULL OR r.currency=v_currency);
  RETURN jsonb_build_object('currency',v_currency,'payouts_paused',v_paused,
    'lifetime_sales_cents',v_lifetime_sales,
    'sales_this_week_cents',v_sales_week,'coming_to_you_cents',v_coming,
    'paid_this_month_cents',v_paid_month,'releases',v_releases);
END;
$fn$;

REVOKE ALL ON FUNCTION public.brand_get_payout_screen(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.brand_get_payout_screen(uuid) TO authenticated;

COMMIT;
