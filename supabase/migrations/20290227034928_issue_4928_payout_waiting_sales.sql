-- #4928: Host Payments shows money from the moment it is sold.
--
-- Before: brand_get_payout_screen counted only sales the 30-minute payout sweep had already filed
-- into a payout (payout_release_items). The sweep files a sale about a day after payment and only
-- once its fee snapshot exists, so a host who had just sold NGN 280,000 saw "Coming to you NGN 0"
-- and "New sales will appear here." for a day or two (one brand: NGN 340,000 sold, NGN 57,200 shown).
--
-- After:
--   * public.brand_unfiled_payout_sales(p_brand_id) lists the sales that WILL become a payout but
--     are not filed yet. It applies the sweep's candidate rules (run_payout_release_dark_sweep,
--     20280809003645): paid or partly refunded, after brands.payout_hold_cutover_at, event not
--     cancelled, venue orders only on money_path='mingla', collected instalments that are
--     payout-ready, RSVP chip-ins / deposits / venue orders with no unreconciled refund, and stays
--     (succeeded payments of confirmed lines) — WITHOUT the 1-day wait and WITHOUT the fee-snapshot
--     gate, and keeps only sources with no payout_release_items row. Door cash, card reader, NFC
--     and manual orders never become a payout, so they are left out. Mingla's fee uses the sweep's
--     own expressions (orders: stripe_application_fee_amount_cents less refunded application fee;
--     instalments, chip-ins and deposits: application_fee_amount_cents less processed reversals;
--     venue orders: mingla_fee + platform_service_fee; stays: application_fee_minor). fee_known is
--     false when a sale has no fee recorded yet (0 or null; every paid Mingla sale carries a fee),
--     and the app then says "About".
--     Rows are grouped by event x surface x currency: {event_id, surface, offering_name, currency,
--     sales_count, gross_cents, refunded_cents, disputed_cents, mingla_fee_cents, net_cents,
--     first_sold_at, last_sold_at, expected_at = last_sold_at + 1 day,
--     late = now() > first_sold_at + 48 h, fee_known}.
--   * brand_get_payout_screen (re-created from 20290227024928 byte for byte apart from the marked
--     #4928 blocks) adds waiting_sales (helper rows in the screen currency), waiting_cents, folds
--     waiting_cents into coming_to_you_cents (installed apps show the right number with no update),
--     and adds money_map for the screen currency:
--       paid_to_bank_cents   released organiser_cash_delivered_cents (lifetime)
--       on_its_way_cents     filed, not yet released net (the old coming_to_you_cents)
--       waiting_cents        unfiled net (above)
--       kept_by_you_cents    door cash / card reader / NFC / manual orders, venue_collected orders
--       paid_directly_cents  Mingla-path sales from before the brand's payout cutover
--       refunded_cents       refunded to buyers, every lane
--       mingla_fee_cents     Mingla's fee on filed (not cancelled) payouts plus waiting sales
--       bank_costs_cents     organiser transfer legs of released payouts (transfer fee + stamp duty)
--       lifetime_cents       brand_lifetime_sales[CURRENCY] (what Home shows)
--       other_cents          lifetime - (sum of buckets - refunded): disputes, partner shares and
--                            refund debts. 0 for ordinary sales (I-4928-MONEY-MAP-RECONCILES).
-- Every read starts from the brand (events by brand_id, then orders by event_id; the other lanes by
-- their brand_id). No trigger, no table, no change to when money moves: display only.
-- Same signature, SECURITY DEFINER, search_path and grants. The helper is internal (service_role).
--
-- Rollback: re-run the brand_get_payout_screen block from
-- 20290227024928_issue_4928_lifetime_revenue_live.sql, then
-- DROP FUNCTION public.brand_unfiled_payout_sales(uuid).

BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brand_unfiled_payout_sales(p_brand_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $fn$
  WITH brand AS (
    SELECT b.id,b.payout_hold_cutover_at cutover FROM public.brands b
    WHERE b.id=p_brand_id AND b.payout_hold_cutover_at IS NOT NULL
  ), brand_events AS (
    SELECT e.id,e.title FROM brand JOIN public.events e ON e.brand_id=brand.id
    WHERE e.status<>'cancelled'
  ), src AS (
    -- Ticket orders paid through Mingla (not door cash, card reader, NFC or manual).
    SELECT 'order'::text surface,o.id source_id,o.event_id,be.title,lower(o.currency::text) currency,
      o.created_at sold_at,
      coalesce(o.buyer_total_cents,o.total_cents)::bigint gross_cents,
      coalesce(o.refunded_amount_cents,0)::bigint refunded_cents,
      coalesce((SELECT sum(d.amount)::bigint FROM public.stripe_disputes d
        WHERE d.order_id=o.id AND d.status NOT IN ('won','warning_closed')),0) disputed_cents,
      greatest(0,coalesce(o.stripe_application_fee_amount_cents,0)-coalesce((
        SELECT sum(rf.application_fee_refunded_cents)::int FROM public.refunds rf
        WHERE rf.order_id=o.id AND rf.status='succeeded'
          AND rf.application_fee_refund_status='succeeded_positive'
      ),0))::bigint mingla_fee_cents,
      coalesce(o.stripe_application_fee_amount_cents,0)>0 fee_known
    FROM brand JOIN brand_events be ON true
    JOIN public.orders o ON o.event_id=be.id
    JOIN LATERAL public.resolve_payout_live_occurrence(o.event_id,o.event_date_id,o.created_at) occ ON true
    WHERE o.payment_status IN ('paid','partial_refund') AND o.total_cents>0
      AND o.payment_method NOT IN ('cash','card_reader','nfc','manual')
      AND o.created_at>brand.cutover
    UNION ALL
    -- Collected payment-plan instalments that are ready for payout accounting.
    SELECT 'order_installment',oi.id,o.event_id,be.title,lower(oi.currency::text),oi.collected_at,
      coalesce(oi.buyer_total_cents,oi.amount_cents)::bigint,
      coalesce(oi.refunded_amount_cents,0)::bigint,
      coalesce((SELECT sum(d.amount)::bigint FROM public.stripe_disputes d
          WHERE oi.provider='stripe' AND d.stripe_charge_id=oi.stripe_charge_id
            AND d.status NOT IN ('won','warning_closed')),0)
        +coalesce((SELECT sum(pd.amount_cents)::bigint FROM public.paystack_disputes pd
          WHERE pd.order_installment_id=oi.id AND pd.is_resolved IS NOT TRUE),0),
      coalesce(oi.application_fee_amount_cents,0)::bigint,
      coalesce(oi.application_fee_amount_cents,0)>0
    FROM brand JOIN brand_events be ON true
    JOIN public.orders o ON o.event_id=be.id
    JOIN public.order_installments oi ON oi.order_id=o.id
    JOIN LATERAL public.resolve_payout_live_occurrence(o.event_id,o.event_date_id,oi.collected_at) occ ON true
    WHERE public.issue_2036_installment_payout_ready()
      AND oi.status='collected' AND oi.payout_accounting_state='ready'
      AND oi.collected_at IS NOT NULL AND oi.amount_cents>0
      AND oi.collected_at>brand.cutover
    UNION ALL
    -- RSVP chip-ins.
    SELECT 'rsvp_contribution',c.id,c.event_id,be.title,lower(c.currency),coalesce(c.paid_at,c.created_at),
      c.buyer_total_cents::bigint,
      greatest(c.refunded_amount_cents,coalesce((
        SELECT sum(sr.buyer_refund_processed_cents)::integer FROM public.source_refunds sr
        WHERE sr.source_type='rsvp_contribution' AND sr.source_id=c.id AND sr.buyer_state='processed'
      ),0))::bigint,
      0::bigint,
      greatest(0,coalesce(c.application_fee_amount_cents,0)-coalesce((
        SELECT sum(sr.fee_reversal_processed_cents)::integer FROM public.source_refunds sr
        WHERE sr.source_type='rsvp_contribution' AND sr.source_id=c.id AND sr.fee_state='processed'
      ),0))::bigint,
      coalesce(c.application_fee_amount_cents,0)>0
    FROM brand JOIN public.event_rsvp_contributions c ON c.brand_id=brand.id
    JOIN brand_events be ON be.id=c.event_id
    JOIN LATERAL public.resolve_payout_live_occurrence(c.event_id,NULL,coalesce(c.paid_at,c.created_at)) occ ON true
    WHERE c.status IN ('paid','partially_refunded')
      AND coalesce(c.paid_at,c.created_at)>brand.cutover
      AND NOT EXISTS (SELECT 1 FROM public.source_refunds sr
        WHERE sr.source_type='rsvp_contribution' AND sr.source_id=c.id
          AND sr.financial_state<>'reconciled')
    UNION ALL
    -- Venue booking deposits.
    SELECT 'venue_reservation',s.id,NULL::uuid,NULL::text,lower(s.currency::text),r.created_at,
      s.amount_cents::bigint,
      coalesce((SELECT sum(sr.buyer_refund_processed_cents)::integer FROM public.source_refunds sr
        WHERE sr.source_type='venue_reservation' AND sr.source_id=s.id AND sr.buyer_state='processed'),0)::bigint,
      0::bigint,
      greatest(0,coalesce(s.application_fee_amount_cents,0)-coalesce((
        SELECT sum(sr.fee_reversal_processed_cents)::integer FROM public.source_refunds sr
        WHERE sr.source_type='venue_reservation' AND sr.source_id=s.id AND sr.fee_state='processed'
      ),0))::bigint,
      coalesce(s.application_fee_amount_cents,0)>0
    FROM brand JOIN public.reservation_checkout_sessions s ON s.brand_id=brand.id
    JOIN public.reservations r ON r.id=s.reservation_id
    WHERE s.status='completed' AND s.amount_cents>0 AND r.created_at>brand.cutover
      AND NOT EXISTS (SELECT 1 FROM public.source_refunds sr
        WHERE sr.source_type='venue_reservation' AND sr.source_id=s.id
          AND sr.financial_state<>'reconciled')
    UNION ALL
    -- Venue menu and till orders paid through Mingla (venue_collected stays with the venue).
    SELECT 'venue_menu_order',vo.id,NULL::uuid,NULL::text,lower(vo.currency),vo.confirmed_at,
      vo.total_cents::bigint,
      coalesce((SELECT sum(sr.buyer_refund_processed_cents)::integer FROM public.source_refunds sr
        WHERE sr.source_type='venue_menu_order' AND sr.source_id=vo.id AND sr.buyer_state='processed'),0)::bigint,
      coalesce((SELECT sum(d.amount)::bigint FROM public.stripe_disputes d
        WHERE d.venue_order_id=vo.id AND d.status NOT IN ('won','warning_closed')),0),
      greatest(0,coalesce(vo.mingla_fee_cents,0)+coalesce(vo.platform_service_fee_cents,0)-coalesce((
        SELECT sum(sr.fee_reversal_processed_cents)::integer FROM public.source_refunds sr
        WHERE sr.source_type='venue_menu_order' AND sr.source_id=vo.id AND sr.fee_state='processed'
      ),0))::bigint,
      coalesce(vo.mingla_fee_cents,0)+coalesce(vo.platform_service_fee_cents,0)>0
    FROM brand JOIN public.venue_orders vo ON vo.brand_id=brand.id
    WHERE vo.money_path='mingla' AND vo.payment_status IN ('paid','partial_refund')
      AND vo.total_cents>0 AND vo.confirmed_at IS NOT NULL AND vo.created_at>brand.cutover
      AND NOT EXISTS (SELECT 1 FROM public.source_refunds sr
        WHERE sr.source_type='venue_menu_order' AND sr.source_id=vo.id
          AND sr.financial_state<>'reconciled')
    UNION ALL
    -- Stays: one row per booking (its lines are filed under stay_reservation).
    SELECT 'stay_reservation',g.id,NULL::uuid,NULL::text,lower(g.currency_code::text),pay.sold_at,
      pay.gross_cents,
      coalesce((SELECT sum(rf.amount_minor) FROM public.stay_refunds rf
        WHERE rf.group_id=g.id AND rf.state='succeeded'),0)::bigint,
      0::bigint,pay.fee_cents,pay.fee_cents>0
    FROM brand JOIN public.stay_reservation_groups g ON g.brand_id=brand.id
    JOIN LATERAL (
      SELECT min(pa.succeeded_at) sold_at,sum(pa.amount_minor)::bigint gross_cents,
        coalesce(sum(pa.application_fee_minor),0)::bigint fee_cents
      FROM public.stay_payment_attempts pa WHERE pa.group_id=g.id AND pa.state='succeeded'
    ) pay ON pay.sold_at IS NOT NULL
    WHERE pay.sold_at>brand.cutover
      AND EXISTS (SELECT 1 FROM public.stay_reservation_lines l
        WHERE l.group_id=g.id AND l.state='confirmed')
      AND NOT EXISTS (SELECT 1 FROM public.source_refunds sr
        WHERE sr.source_type='stay_reservation' AND sr.subject_id=g.id
          AND sr.financial_state<>'reconciled')
      AND NOT EXISTS (SELECT 1 FROM public.stay_reservation_lines l
        JOIN public.payout_release_items i ON i.source_type='stay_reservation' AND i.source_id=l.id
        WHERE l.group_id=g.id)
  ), unfiled AS (
    SELECT s.* FROM src s
    WHERE s.sold_at IS NOT NULL
      AND s.gross_cents-s.refunded_cents-s.disputed_cents>0
      AND NOT EXISTS (SELECT 1 FROM public.payout_release_items i
        WHERE i.source_type=s.surface AND i.source_id=s.source_id)
  ), grouped AS (
    SELECT u.event_id,u.surface,u.currency,
      coalesce(max(u.title),CASE u.surface WHEN 'rsvp_contribution' THEN 'Chip-ins'
        WHEN 'venue_reservation' THEN 'Bookings' WHEN 'venue_menu_order' THEN 'Venue orders'
        WHEN 'stay_reservation' THEN 'Stays' ELSE 'Ticket sales' END) offering_name,
      count(*)::integer sales_count,
      sum(u.gross_cents)::bigint gross_cents,sum(u.refunded_cents)::bigint refunded_cents,
      sum(u.disputed_cents)::bigint disputed_cents,sum(u.mingla_fee_cents)::bigint mingla_fee_cents,
      sum(greatest(0,u.gross_cents-u.refunded_cents-u.disputed_cents-u.mingla_fee_cents))::bigint net_cents,
      min(u.sold_at) first_sold_at,max(u.sold_at) last_sold_at,bool_and(u.fee_known) fee_known
    FROM unfiled u GROUP BY u.event_id,u.surface,u.currency
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'event_id',g.event_id,'surface',g.surface,'offering_name',g.offering_name,'currency',g.currency,
    'sales_count',g.sales_count,'gross_cents',g.gross_cents,'refunded_cents',g.refunded_cents,
    'disputed_cents',g.disputed_cents,'mingla_fee_cents',g.mingla_fee_cents,'net_cents',g.net_cents,
    'first_sold_at',g.first_sold_at,'last_sold_at',g.last_sold_at,
    'expected_at',g.last_sold_at+interval '1 day',
    'late',now()>g.first_sold_at+interval '48 hours','fee_known',g.fee_known
  ) ORDER BY g.last_sold_at,g.offering_name,g.surface),'[]'::jsonb)
  FROM grouped g;
$fn$;

COMMENT ON FUNCTION public.brand_unfiled_payout_sales(uuid) IS
  'Issue #4928: sales that will become a payout but the payout sweep has not filed yet (the sweep''s candidate rules without its 1-day and fee-snapshot gates), grouped by event x surface x currency with net after Mingla''s fee. Internal: called by brand_get_payout_screen.';

REVOKE ALL ON FUNCTION public.brand_unfiled_payout_sales(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.brand_unfiled_payout_sales(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.brand_get_payout_screen(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $fn$
DECLARE
  v_paused boolean;v_currency text;v_releases jsonb;
  v_lifetime_sales jsonb;
  v_sales_week bigint;v_coming bigint;v_paid_month bigint;
  v_waiting_sales jsonb;v_waiting bigint;v_waiting_fee bigint;v_money_map jsonb;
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

  -- #4928: sales not yet filed into a payout, in the screen currency. They fold into
  -- coming_to_you_cents so installed apps show the right number with no update.
  SELECT COALESCE(jsonb_agg(w ORDER BY ord),'[]'::jsonb),
    COALESCE(sum((w->>'net_cents')::bigint),0)::bigint,
    COALESCE(sum((w->>'mingla_fee_cents')::bigint),0)::bigint
    INTO v_waiting_sales,v_waiting,v_waiting_fee
  FROM jsonb_array_elements(public.brand_unfiled_payout_sales(p_brand_id)) WITH ORDINALITY AS t(w,ord)
  WHERE v_currency IS NOT NULL AND lower(w->>'currency')=lower(v_currency);

  -- #4928: where every sale in the screen currency is (I-4928-MONEY-MAP-RECONCILES).
  WITH brand AS (
    SELECT b.payout_hold_cutover_at cutover FROM public.brands b WHERE b.id=p_brand_id
  ), brand_events AS (
    SELECT e.id FROM public.events e WHERE e.brand_id=p_brand_id
  ), sold AS (
    -- The brand_lifetime_sales arms, each sale classed: kept (never through Mingla), direct
    -- (through Mingla before the payout cutover) or mingla.
    SELECT o.currency::text currency,coalesce(o.buyer_total_cents,o.total_cents)::bigint gross,
      greatest(0,coalesce(o.buyer_total_cents,o.total_cents)::bigint-coalesce(o.refunded_amount_cents,0)::bigint) net,
      CASE WHEN o.payment_method IN ('cash','card_reader','nfc','manual') THEN 'kept'
        WHEN brand.cutover IS NULL OR o.created_at<=brand.cutover THEN 'direct' ELSE 'mingla' END cls
    FROM brand JOIN brand_events be ON true JOIN public.orders o ON o.event_id=be.id
    WHERE o.payment_status IN ('paid','partial_refund')
      AND o.total_cents>0 AND coalesce(o.buyer_total_cents,o.total_cents)>0
    UNION ALL
    SELECT oi.currency::text,coalesce(oi.buyer_total_cents,oi.amount_cents)::bigint,
      greatest(0,coalesce(oi.buyer_total_cents,oi.amount_cents)::bigint-coalesce(oi.refunded_amount_cents,0)::bigint),
      CASE WHEN brand.cutover IS NULL OR oi.collected_at<=brand.cutover THEN 'direct' ELSE 'mingla' END
    FROM brand JOIN brand_events be ON true JOIN public.orders o ON o.event_id=be.id
    JOIN public.order_installments oi ON oi.order_id=o.id
    WHERE o.installment_plan_root AND oi.status='collected'
      AND oi.collected_at IS NOT NULL AND oi.amount_cents>0
    UNION ALL
    SELECT c.currency,coalesce(c.buyer_total_cents,c.amount_cents)::bigint,
      greatest(0,coalesce(c.buyer_total_cents,c.amount_cents)::bigint
        -greatest(coalesce(c.refunded_amount_cents,0),coalesce((
          SELECT sum(sr.buyer_refund_processed_cents) FROM public.source_refunds sr
          WHERE sr.source_type='rsvp_contribution' AND sr.source_id=c.id
            AND sr.buyer_state='processed'),0))::bigint),
      CASE WHEN brand.cutover IS NULL OR coalesce(c.paid_at,c.created_at)<=brand.cutover THEN 'direct' ELSE 'mingla' END
    FROM brand JOIN public.event_rsvp_contributions c ON c.brand_id=p_brand_id
    WHERE c.status IN ('paid','partially_refunded')
      AND coalesce(c.buyer_total_cents,c.amount_cents)>0
    UNION ALL
    SELECT s.currency::text,s.amount_cents::bigint,
      greatest(0,s.amount_cents::bigint-coalesce((
        SELECT sum(sr.buyer_refund_processed_cents) FROM public.source_refunds sr
        WHERE sr.source_type='venue_reservation' AND sr.source_id=s.id
          AND sr.buyer_state='processed'),0)::bigint),
      CASE WHEN brand.cutover IS NULL OR coalesce((SELECT r.created_at FROM public.reservations r
        WHERE r.id=s.reservation_id),s.created_at)<=brand.cutover THEN 'direct' ELSE 'mingla' END
    FROM brand JOIN public.reservation_checkout_sessions s ON s.brand_id=p_brand_id
    WHERE s.status='completed' AND s.amount_cents>0
    UNION ALL
    SELECT vo.currency,vo.total_cents::bigint,
      greatest(0,vo.total_cents::bigint-greatest(coalesce(vo.refunded_amount_cents,0),coalesce((
        SELECT sum(sr.buyer_refund_processed_cents) FROM public.source_refunds sr
        WHERE sr.source_type='venue_menu_order' AND sr.source_id=vo.id
          AND sr.buyer_state='processed'),0))::bigint),
      CASE WHEN vo.money_path IS DISTINCT FROM 'mingla' THEN 'kept'
        WHEN brand.cutover IS NULL OR vo.created_at<=brand.cutover THEN 'direct' ELSE 'mingla' END
    FROM brand JOIN public.venue_orders vo ON vo.brand_id=p_brand_id
    WHERE vo.payment_status IN ('paid','partial_refund') AND vo.total_cents>0
    UNION ALL
    SELECT g.currency_code::text,pay.gross,
      greatest(0,pay.gross-coalesce((SELECT sum(rf.amount_minor) FROM public.stay_refunds rf
        WHERE rf.group_id=g.id AND rf.state='succeeded'),0))::bigint,
      CASE WHEN brand.cutover IS NULL OR pay.sold_at<=brand.cutover THEN 'direct' ELSE 'mingla' END
    FROM brand JOIN public.stay_reservation_groups g ON g.brand_id=p_brand_id
    JOIN LATERAL (
      SELECT coalesce(sum(pa.amount_minor),0)::bigint gross,min(pa.succeeded_at) sold_at
      FROM public.stay_payment_attempts pa WHERE pa.group_id=g.id AND pa.state='succeeded'
    ) pay ON true
  ), sold_cur AS (
    SELECT * FROM sold s WHERE v_currency IS NOT NULL AND lower(s.currency)=lower(v_currency)
  ), filed AS (
    SELECT
      COALESCE(sum(CASE WHEN r.status='released' THEN r.organiser_cash_delivered_cents ELSE 0 END),0)::bigint paid_to_bank,
      COALESCE(sum(CASE WHEN r.status<>'cancelled_event' THEN r.mingla_fee_cents ELSE 0 END),0)::bigint mingla_fee,
      COALESCE(sum(CASE WHEN r.status='released' THEN (
        SELECT COALESCE(sum(l.estimated_fee_cents+l.stamp_duty_cents),0) FROM public.payout_transfer_legs l
        WHERE l.release_id=r.id AND l.kind='organiser') ELSE 0 END),0)::bigint bank_costs
    FROM public.brand_payout_releases r
    WHERE r.brand_id=p_brand_id AND v_currency IS NOT NULL AND r.currency=v_currency
  ), m AS (
    SELECT f.paid_to_bank,v_coming on_its_way,v_waiting waiting,
      COALESCE((SELECT sum(s.net) FROM sold_cur s WHERE s.cls='kept'),0)::bigint kept,
      COALESCE((SELECT sum(s.net) FROM sold_cur s WHERE s.cls='direct'),0)::bigint direct,
      COALESCE((SELECT sum(s.gross-s.net) FROM sold_cur s),0)::bigint refunded,
      (f.mingla_fee+v_waiting_fee)::bigint fee,f.bank_costs,
      COALESCE((v_lifetime_sales->>upper(v_currency))::bigint,0) lifetime
    FROM filed f
  )
  SELECT CASE WHEN v_currency IS NULL THEN NULL ELSE jsonb_build_object(
    'currency',v_currency,'paid_to_bank_cents',m.paid_to_bank,'on_its_way_cents',m.on_its_way,
    'waiting_cents',m.waiting,'kept_by_you_cents',m.kept,'paid_directly_cents',m.direct,
    'refunded_cents',m.refunded,'mingla_fee_cents',m.fee,'bank_costs_cents',m.bank_costs,
    'lifetime_cents',m.lifetime,
    'other_cents',m.lifetime-(m.paid_to_bank+m.on_its_way+m.waiting+m.kept+m.direct+m.fee+m.bank_costs)
  ) END INTO v_money_map FROM m;

  RETURN jsonb_build_object('currency',v_currency,'payouts_paused',v_paused,
    'lifetime_sales_cents',v_lifetime_sales,
    'sales_this_week_cents',v_sales_week,'coming_to_you_cents',v_coming+v_waiting,
    'paid_this_month_cents',v_paid_month,'releases',v_releases,
    'waiting_sales',v_waiting_sales,'waiting_cents',v_waiting,'money_map',v_money_map);
END;
$fn$;

REVOKE ALL ON FUNCTION public.brand_get_payout_screen(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.brand_get_payout_screen(uuid) TO authenticated;

COMMIT;
