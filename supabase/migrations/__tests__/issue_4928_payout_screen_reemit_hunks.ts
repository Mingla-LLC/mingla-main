/**
 * issue #4928 — the ONLY authorised hunks for each re-emit of
 * brand_get_payout_screen after #3645's honest payout states
 * (20281208013645). 20290227024928 changes only where lifetime sales are read;
 * 20290227034928 adds the waiting sales and the money map on top of it. Every
 * #3645 change is carried unchanged. 20290228024928 re-emits the classifier
 * payout_screen_host_state with one branch: the Paystack settlement window.
 * issue_4928_payout_screen_reemit_hunks.structural.test.ts proves each body
 * equals its source body with exactly these hunks applied. Edit the hunks
 * here and the migration together.
 */
import type { Hunk, Reemit } from "./issue_3645_reemit_hunks.ts";

export const HONEST_STATES =
  "supabase/migrations/20281208013645_issue_3645_honest_payout_states.sql";
export const LIFETIME_LIVE =
  "supabase/migrations/20290227024928_issue_4928_lifetime_revenue_live.sql";
export const WAITING_SALES =
  "supabase/migrations/20290227034928_issue_4928_payout_waiting_sales.sql";
export const PAYSTACK_SETTLE_WINDOW =
  "supabase/migrations/20290228024928_issue_4928_paystack_settlement_window.sql";

/** Functions the #4928 migrations define for the first time. */
export const PAYOUT_SCREEN_NEW_FUNCTIONS: Record<string, string[]> = {
  [LIFETIME_LIVE]: ["brand_lifetime_sales"],
  [WAITING_SALES]: ["brand_unfiled_payout_sales"],
};

const LIFETIME_HUNKS: Hunk[] = [
  {
    name: "lifetime reads every paid sale (brand_lifetime_sales)",
    old: "\n  SELECT COALESCE(jsonb_object_agg(t.currency,t.lifetime_cents ORDER BY t.currency),'{}'::jsonb)\n    INTO v_lifetime_sales\n  FROM (\n    SELECT upper(r.currency) currency,\n      COALESCE(sum(i.gross_cents::bigint-i.refunded_cents::bigint),0)::bigint lifetime_cents\n    FROM public.payout_release_items i\n    JOIN public.brand_payout_releases r ON r.id=i.release_id\n    WHERE r.brand_id=p_brand_id\n    GROUP BY upper(r.currency)\n  ) t;\n  SELECT COALESCE(sum(i.gross_cents),0)::bigint INTO v_sales_week\n",
    new: "\n  -- #4928: every paid sale, as it happens (not only sales the payout sweep has filed).\n  v_lifetime_sales:=public.brand_lifetime_sales(p_brand_id);\n  SELECT COALESCE(sum(i.gross_cents),0)::bigint INTO v_sales_week\n",
  },
];

const WAITING_HUNKS: Hunk[] = [
  {
    name: "waiting and money map variables",
    old: "  v_sales_week bigint;v_coming bigint;v_paid_month bigint;\nBEGIN\n",
    new: "  v_sales_week bigint;v_coming bigint;v_paid_month bigint;\n  v_waiting_sales jsonb;v_waiting bigint;v_waiting_fee bigint;v_money_map jsonb;\nBEGIN\n",
  },
  {
    name: "waiting sales and the money map",
    old: "    WHERE r.brand_id=p_brand_id AND (v_currency IS NULL OR r.currency=v_currency);\n  RETURN jsonb_build_object('currency',v_currency,'payouts_paused',v_paused,\n",
    new: "    WHERE r.brand_id=p_brand_id AND (v_currency IS NULL OR r.currency=v_currency);\n\n  -- #4928: sales not yet filed into a payout, in the screen currency. They fold into\n  -- coming_to_you_cents so installed apps show the right number with no update.\n  SELECT COALESCE(jsonb_agg(w ORDER BY ord),'[]'::jsonb),\n    COALESCE(sum((w->>'net_cents')::bigint),0)::bigint,\n    COALESCE(sum((w->>'mingla_fee_cents')::bigint),0)::bigint\n    INTO v_waiting_sales,v_waiting,v_waiting_fee\n  FROM jsonb_array_elements(public.brand_unfiled_payout_sales(p_brand_id)) WITH ORDINALITY AS t(w,ord)\n  WHERE v_currency IS NOT NULL AND lower(w->>'currency')=lower(v_currency);\n\n  -- #4928: where every sale in the screen currency is (I-4928-MONEY-MAP-RECONCILES).\n  WITH brand AS (\n    SELECT b.payout_hold_cutover_at cutover FROM public.brands b WHERE b.id=p_brand_id\n  ), brand_events AS (\n    SELECT e.id FROM public.events e WHERE e.brand_id=p_brand_id\n  ), sold AS (\n    -- The brand_lifetime_sales arms, each sale classed: kept (never through Mingla), direct\n    -- (through Mingla before the payout cutover) or mingla.\n    SELECT o.currency::text currency,coalesce(o.buyer_total_cents,o.total_cents)::bigint gross,\n      greatest(0,coalesce(o.buyer_total_cents,o.total_cents)::bigint-coalesce(o.refunded_amount_cents,0)::bigint) net,\n      CASE WHEN o.payment_method IN ('cash','card_reader','nfc','manual') THEN 'kept'\n        WHEN brand.cutover IS NULL OR o.created_at<=brand.cutover THEN 'direct' ELSE 'mingla' END cls\n    FROM brand JOIN brand_events be ON true JOIN public.orders o ON o.event_id=be.id\n    WHERE o.payment_status IN ('paid','partial_refund')\n      AND o.total_cents>0 AND coalesce(o.buyer_total_cents,o.total_cents)>0\n    UNION ALL\n    SELECT oi.currency::text,coalesce(oi.buyer_total_cents,oi.amount_cents)::bigint,\n      greatest(0,coalesce(oi.buyer_total_cents,oi.amount_cents)::bigint-coalesce(oi.refunded_amount_cents,0)::bigint),\n      CASE WHEN brand.cutover IS NULL OR oi.collected_at<=brand.cutover THEN 'direct' ELSE 'mingla' END\n    FROM brand JOIN brand_events be ON true JOIN public.orders o ON o.event_id=be.id\n    JOIN public.order_installments oi ON oi.order_id=o.id\n    WHERE o.installment_plan_root AND oi.status='collected'\n      AND oi.collected_at IS NOT NULL AND oi.amount_cents>0\n    UNION ALL\n    SELECT c.currency,coalesce(c.buyer_total_cents,c.amount_cents)::bigint,\n      greatest(0,coalesce(c.buyer_total_cents,c.amount_cents)::bigint\n        -greatest(coalesce(c.refunded_amount_cents,0),coalesce((\n          SELECT sum(sr.buyer_refund_processed_cents) FROM public.source_refunds sr\n          WHERE sr.source_type='rsvp_contribution' AND sr.source_id=c.id\n            AND sr.buyer_state='processed'),0))::bigint),\n      CASE WHEN brand.cutover IS NULL OR coalesce(c.paid_at,c.created_at)<=brand.cutover THEN 'direct' ELSE 'mingla' END\n    FROM brand JOIN public.event_rsvp_contributions c ON c.brand_id=p_brand_id\n    WHERE c.status IN ('paid','partially_refunded')\n      AND coalesce(c.buyer_total_cents,c.amount_cents)>0\n    UNION ALL\n    SELECT s.currency::text,s.amount_cents::bigint,\n      greatest(0,s.amount_cents::bigint-coalesce((\n        SELECT sum(sr.buyer_refund_processed_cents) FROM public.source_refunds sr\n        WHERE sr.source_type='venue_reservation' AND sr.source_id=s.id\n          AND sr.buyer_state='processed'),0)::bigint),\n      CASE WHEN brand.cutover IS NULL OR coalesce((SELECT r.created_at FROM public.reservations r\n        WHERE r.id=s.reservation_id),s.created_at)<=brand.cutover THEN 'direct' ELSE 'mingla' END\n    FROM brand JOIN public.reservation_checkout_sessions s ON s.brand_id=p_brand_id\n    WHERE s.status='completed' AND s.amount_cents>0\n    UNION ALL\n    SELECT vo.currency,vo.total_cents::bigint,\n      greatest(0,vo.total_cents::bigint-greatest(coalesce(vo.refunded_amount_cents,0),coalesce((\n        SELECT sum(sr.buyer_refund_processed_cents) FROM public.source_refunds sr\n        WHERE sr.source_type='venue_menu_order' AND sr.source_id=vo.id\n          AND sr.buyer_state='processed'),0))::bigint),\n      CASE WHEN vo.money_path IS DISTINCT FROM 'mingla' THEN 'kept'\n        WHEN brand.cutover IS NULL OR vo.created_at<=brand.cutover THEN 'direct' ELSE 'mingla' END\n    FROM brand JOIN public.venue_orders vo ON vo.brand_id=p_brand_id\n    WHERE vo.payment_status IN ('paid','partial_refund') AND vo.total_cents>0\n    UNION ALL\n    SELECT g.currency_code::text,pay.gross,\n      greatest(0,pay.gross-coalesce((SELECT sum(rf.amount_minor) FROM public.stay_refunds rf\n        WHERE rf.group_id=g.id AND rf.state='succeeded'),0))::bigint,\n      CASE WHEN brand.cutover IS NULL OR pay.sold_at<=brand.cutover THEN 'direct' ELSE 'mingla' END\n    FROM brand JOIN public.stay_reservation_groups g ON g.brand_id=p_brand_id\n    JOIN LATERAL (\n      SELECT coalesce(sum(pa.amount_minor),0)::bigint gross,min(pa.succeeded_at) sold_at\n      FROM public.stay_payment_attempts pa WHERE pa.group_id=g.id AND pa.state='succeeded'\n    ) pay ON true\n  ), sold_cur AS (\n    SELECT * FROM sold s WHERE v_currency IS NOT NULL AND lower(s.currency)=lower(v_currency)\n  ), filed AS (\n    SELECT\n      COALESCE(sum(CASE WHEN r.status='released' THEN r.organiser_cash_delivered_cents ELSE 0 END),0)::bigint paid_to_bank,\n      COALESCE(sum(CASE WHEN r.status<>'cancelled_event' THEN r.mingla_fee_cents ELSE 0 END),0)::bigint mingla_fee,\n      COALESCE(sum(CASE WHEN r.status='released' THEN (\n        SELECT COALESCE(sum(l.estimated_fee_cents+l.stamp_duty_cents),0) FROM public.payout_transfer_legs l\n        WHERE l.release_id=r.id AND l.kind='organiser') ELSE 0 END),0)::bigint bank_costs\n    FROM public.brand_payout_releases r\n    WHERE r.brand_id=p_brand_id AND v_currency IS NOT NULL AND r.currency=v_currency\n  ), m AS (\n    SELECT f.paid_to_bank,v_coming on_its_way,v_waiting waiting,\n      COALESCE((SELECT sum(s.net) FROM sold_cur s WHERE s.cls='kept'),0)::bigint kept,\n      COALESCE((SELECT sum(s.net) FROM sold_cur s WHERE s.cls='direct'),0)::bigint direct,\n      COALESCE((SELECT sum(s.gross-s.net) FROM sold_cur s),0)::bigint refunded,\n      (f.mingla_fee+v_waiting_fee)::bigint fee,f.bank_costs,\n      COALESCE((v_lifetime_sales->>upper(v_currency))::bigint,0) lifetime\n    FROM filed f\n  )\n  SELECT CASE WHEN v_currency IS NULL THEN NULL ELSE jsonb_build_object(\n    'currency',v_currency,'paid_to_bank_cents',m.paid_to_bank,'on_its_way_cents',m.on_its_way,\n    'waiting_cents',m.waiting,'kept_by_you_cents',m.kept,'paid_directly_cents',m.direct,\n    'refunded_cents',m.refunded,'mingla_fee_cents',m.fee,'bank_costs_cents',m.bank_costs,\n    'lifetime_cents',m.lifetime,\n    'other_cents',m.lifetime-(m.paid_to_bank+m.on_its_way+m.waiting+m.kept+m.direct+m.fee+m.bank_costs)\n  ) END INTO v_money_map FROM m;\n\n  RETURN jsonb_build_object('currency',v_currency,'payouts_paused',v_paused,\n",
  },
  {
    name: "coming to you includes waiting; waiting and money map returned",
    old: "    'lifetime_sales_cents',v_lifetime_sales,\n    'sales_this_week_cents',v_sales_week,'coming_to_you_cents',v_coming,\n    'paid_this_month_cents',v_paid_month,'releases',v_releases);\nEND;\n",
    new: "    'lifetime_sales_cents',v_lifetime_sales,\n    'sales_this_week_cents',v_sales_week,'coming_to_you_cents',v_coming+v_waiting,\n    'paid_this_month_cents',v_paid_month,'releases',v_releases,\n    'waiting_sales',v_waiting_sales,'waiting_cents',v_waiting,'money_map',v_money_map);\nEND;\n",
  },
];

const PAYSTACK_SETTLE_HUNKS: Hunk[] = [
  {
    name: "Paystack settlement window (on_its_way until due + 8h)",
    old: "    -- issue #3645: every other hold is on Mingla's side once it is due.\n",
    new: "    -- issue #4928: Paystack moves each Lagos day's card sales into the\n    -- transferable balance in one batch at about 03:00-04:30 Lagos the next\n    -- morning, so a payout due before that batch waits for it. It reads\n    -- on_its_way until due + 8 hours, then late_on_us.\n    WHEN p_status = 'blocked_balance'\n      AND p_error_message = 'paystack_balance_below_release_ceiling' THEN\n      CASE WHEN p_as_of >= p_releasable_at + interval '8 hours' THEN 'late_on_us' ELSE 'on_its_way' END\n    -- issue #3645: every other hold is on Mingla's side once it is due.\n",
  },
];

/** In migration order per function: each source is that function's previous target. */
export const PAYOUT_SCREEN_REEMITS: Reemit[] = [
  { fn: "brand_get_payout_screen", source: HONEST_STATES, target: LIFETIME_LIVE, hunks: LIFETIME_HUNKS },
  { fn: "brand_get_payout_screen", source: LIFETIME_LIVE, target: WAITING_SALES, hunks: WAITING_HUNKS },
  {
    fn: "payout_screen_host_state",
    source: HONEST_STATES,
    target: PAYSTACK_SETTLE_WINDOW,
    hunks: PAYSTACK_SETTLE_HUNKS,
  },
];
