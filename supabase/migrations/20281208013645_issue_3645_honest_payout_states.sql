-- Issue #3645 — honest payout states, the payout-late notice and paid-only
-- visit conversion (spec: issue #3645 comment 7246131498, with orchestrator
-- amendments A1 and A2).
--
-- What this changes:
--   1. brand_payout_releases.provider_available_on: the date the provider
--      makes a held connected-account balance available (Stripe
--      balance_transaction.available_on), written by payout-release-sweep.
--      A BEFORE UPDATE trigger clears it once the release leaves
--      blocked_balance / in_flight (released, failed, cancelled, KYC...).
--   2. payout_screen_host_state classifies a held payout by WHY it is held.
--      Mingla-side holds (Paystack float short, OTP, over cap, unreconciled
--      fee, anchor, re-anchor, a pending error that is not a bank error) are
--      late_on_us as soon as they are due. A provider still clearing a new
--      account's funds is on_its_way (A1: no new host state) until clear
--      date + 2 days, or due + 7 days when the date is unknown. The 8-hour
--      window now applies only to a plain pending payout. The function gains
--      p_provider_available_on as a new LAST argument, so it is dropped and
--      re-created (CREATE OR REPLACE would leave two overloads and make every
--      existing 5-argument call ambiguous).
--   3. Every caller is re-emitted verbatim from its latest definition, plus
--      the declared hunks only (passing the clear date; brand_get_payout_screen
--      also returns clears_at; admin_list_payouts' why line names a provider
--      hold). Guard: __tests__/issue_3645_honest_payout_states_reemit_hunks.*.
--   4. Clear-date RPCs for the sweep (service_role only).
--   5. brand_payout_late_episodes + sync / claim / complete RPCs: one
--      business.payout_late notice per brand and currency late episode. An
--      episode resolves only when the brand has no late payout left in that
--      currency; a later late payout opens a new episode.
--   6. offering_traffic_period totals (and prior, and the empty totals) gain
--      paid_bookings and free_claims; bookings is unchanged.
--
-- Forward-only, one transaction. No payout row is moved and no money is sent.

BEGIN;

-- ── 1. Provider clear date ──────────────────────────────────────────────────
ALTER TABLE public.brand_payout_releases
  ADD COLUMN IF NOT EXISTS provider_available_on timestamptz NULL;

COMMENT ON COLUMN public.brand_payout_releases.provider_available_on IS
  'Issue #3645: when the provider makes the held connected-account funds for this release available (Stripe balance_transaction.available_on, max over its sales). Set only for a Stripe blocked_balance release held on stripe_available_balance_below_ledger_release; cleared by trigger once the release leaves blocked_balance/in_flight.';

-- in_flight keeps the date: every sweep tick re-claims a blocked release
-- (status in_flight for a few seconds) before recording blocked_balance again.
CREATE OR REPLACE FUNCTION public.issue_3645_clear_provider_available_on()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NEW.provider_available_on IS NOT NULL
     AND NEW.status NOT IN ('blocked_balance', 'in_flight') THEN
    NEW.provider_available_on := NULL;
  END IF;
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION public.issue_3645_clear_provider_available_on()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS brand_payout_releases_clear_provider_available_on
  ON public.brand_payout_releases;
CREATE TRIGGER brand_payout_releases_clear_provider_available_on
  BEFORE UPDATE ON public.brand_payout_releases
  FOR EACH ROW EXECUTE FUNCTION public.issue_3645_clear_provider_available_on();

-- ── 2. The host-state classifier ────────────────────────────────────────────
DROP FUNCTION public.payout_screen_host_state(text, text, timestamptz, boolean, timestamptz);

-- Invariant I-3645-HONEST-PAYOUT-STATE is declared and enforced in
-- __tests__/issue_3645_honest_payout_states.implementor.pg17.test.sql)
CREATE OR REPLACE FUNCTION public.payout_screen_host_state(
  p_status text,
  p_error_message text,
  p_releasable_at timestamptz,
  p_paused boolean,
  p_as_of timestamptz DEFAULT now(),
  p_provider_available_on timestamptz DEFAULT NULL
)
RETURNS text
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE
    WHEN p_status = 'released' THEN 'paid'
    WHEN p_status = 'in_flight' THEN 'on_its_way'
    WHEN p_status = 'cancelled_event' THEN 'cancelled'
    WHEN p_paused THEN 'paused'
    WHEN p_status = 'blocked_kyc' THEN 'needs_you'
    WHEN p_status = 'failed' THEN 'couldnt_send'
    WHEN p_status = 'pending' AND lower(COALESCE(p_error_message, '')) ~
      '(waiting_for_bank|bank|recipient|external.account|destination)' THEN 'waiting_for_bank'
    WHEN p_releasable_at > p_as_of THEN 'scheduled'
    -- issue #3645: the provider is still clearing a new account's funds.
    -- It reads on_its_way until clear date + 2 days (due + 7 days when the
    -- date is unknown), then late_on_us.
    WHEN p_status = 'blocked_balance'
      AND p_error_message = 'stripe_available_balance_below_ledger_release' THEN
      CASE
        WHEN (p_provider_available_on IS NOT NULL
              AND p_as_of >= p_provider_available_on + interval '2 days')
          OR (p_provider_available_on IS NULL
              AND p_as_of >= p_releasable_at + interval '7 days')
        THEN 'late_on_us'
        ELSE 'on_its_way'
      END
    -- issue #3645: every other hold is on Mingla's side once it is due.
    WHEN p_status IN ('blocked_balance', 'blocked_otp', 'blocked_over_cap',
      'fee_unreconciled', 'blocked_anchor', 'reanchored') THEN 'late_on_us'
    WHEN p_status = 'pending' AND btrim(COALESCE(p_error_message, '')) <> '' THEN 'late_on_us'
    -- Only a plain pending payout with no error keeps the 8-hour window.
    WHEN p_releasable_at + interval '8 hours' <= p_as_of THEN 'late_on_us'
    ELSE 'sending_today'
  END;
$fn$;

COMMENT ON FUNCTION public.payout_screen_host_state(text, text, timestamptz, boolean, timestamptz, timestamptz) IS
  'Issue #3645: canonical host-facing payout state, the only payout-state classifier. Mingla-side holds are late_on_us once due; a provider clearing a new account''s funds (Stripe blocked_balance on stripe_available_balance_below_ledger_release) is on_its_way until provider_available_on + 2 days (due + 7 days when unknown); only a plain pending payout keeps the due + 8h window. Server-side error classification prevents clients from parsing provider errors.';

REVOKE ALL ON FUNCTION public.payout_screen_host_state(text, text, timestamptz, boolean, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payout_screen_host_state(text, text, timestamptz, boolean, timestamptz, timestamptz)
  TO service_role;

-- ── 3. Every caller passes the clear date (verbatim re-emits + hunks) ───────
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

  SELECT COALESCE(jsonb_object_agg(t.currency,t.lifetime_cents ORDER BY t.currency),'{}'::jsonb)
    INTO v_lifetime_sales
  FROM (
    SELECT upper(r.currency) currency,
      COALESCE(sum(i.gross_cents::bigint-i.refunded_cents::bigint),0)::bigint lifetime_cents
    FROM public.payout_release_items i
    JOIN public.brand_payout_releases r ON r.id=i.release_id
    WHERE r.brand_id=p_brand_id
    GROUP BY upper(r.currency)
  ) t;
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

CREATE OR REPLACE FUNCTION public.mingla_money_lines(
  p_from timestamptz, p_to timestamptz
)
RETURNS TABLE (kind text, cur text, era text, at timestamptz, amount numeric, ref uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH sale AS (
    SELECT upper(r.currency) AS cur, i.source_finalized_at AS at, i.source_id,
      i.mingla_fee_cents, i.provider_fee_cents, i.disputed_cents,
      CASE
        WHEN COALESCE(o.net_subtotal_cents, i.gross_cents - i.mingla_fee_cents) > 0
         AND i.mingla_fee_cents::numeric
             / COALESCE(o.net_subtotal_cents, i.gross_cents - i.mingla_fee_cents)::numeric >= 0.04
        THEN 'current' ELSE 'older'
      END AS era
    FROM public.payout_release_items i
    JOIN public.brand_payout_releases r ON r.id = i.release_id
    LEFT JOIN public.orders o ON i.source_type = 'order' AND o.id = i.source_id
    WHERE i.source_finalized_at >= p_from AND i.source_finalized_at < p_to
  ), paid_release AS (
    SELECT upper(r.currency) AS cur, r.released_at AS at,
      r.organiser_cash_delivered_cents::numeric AS amount, r.id AS ref
    FROM public.brand_payout_releases r
    WHERE r.status = 'released' AND r.organiser_cash_delivered_cents > 0
    UNION ALL
    -- The older payouts table (Stripe, before the release ledger).
    SELECT upper(p.currency::text), p.created_at, p.amount_cents::numeric, p.id
    FROM public.payouts p
    WHERE p.status = 'paid' AND p.release_id IS NULL AND p.amount_cents > 0
  ), held AS (
    SELECT upper(r.currency) AS cur, r.created_at AS at,
      GREATEST(r.net_release_cents, 0)::numeric AS amount, r.id AS ref,
      public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,
        h.brand_id IS NOT NULL, now(),
        p_provider_available_on => r.provider_available_on) AS host_state
    FROM public.brand_payout_releases r
    LEFT JOIN public.brand_payout_admin_holds h ON h.brand_id = r.brand_id
    WHERE r.status NOT IN ('released', 'cancelled_event') AND r.net_release_cents > 0
  )
  -- Paid orders that took money (free orders excluded).
  SELECT 'buyers_paid', upper(o.currency::text), NULL::text, COALESCE(o.confirmed_at, o.created_at),
         COALESCE(o.buyer_total_cents, o.total_cents)::numeric, o.id
  FROM public.orders o
  WHERE o.payment_status IN ('paid', 'partial_refund', 'refunded')
    AND o.currency IS NOT NULL
    AND COALESCE(o.payment_method, '') <> 'free'
    AND COALESCE(o.buyer_total_cents, o.total_cents, 0) > 0
    AND COALESCE(o.confirmed_at, o.created_at) >= p_from
    AND COALESCE(o.confirmed_at, o.created_at) < p_to
  UNION ALL
  SELECT 'refunds', upper(o.currency::text), NULL, COALESCE(o.confirmed_at, o.created_at),
         o.refunded_amount_cents::numeric, o.id
  FROM public.orders o
  WHERE COALESCE(o.refunded_amount_cents, 0) > 0
    AND o.currency IS NOT NULL
    AND COALESCE(o.confirmed_at, o.created_at) >= p_from
    AND COALESCE(o.confirmed_at, o.created_at) < p_to
  UNION ALL
  -- Sales in the payout ledger: fee, processing, disputes and profit.
  SELECT k.kind, s.cur, s.era, s.at, k.amount, s.source_id
  FROM sale s
  CROSS JOIN LATERAL (VALUES
    ('fee', s.mingla_fee_cents::numeric),
    ('processing', s.provider_fee_cents::numeric),
    ('disputes', s.disputed_cents::numeric),
    ('profit', (s.mingla_fee_cents - s.provider_fee_cents)::numeric)
  ) AS k(kind, amount)
  WHERE k.amount <> 0 OR k.kind IN ('fee', 'profit')
  UNION ALL
  -- Actual transfer fee and stamp duty Mingla paid on host transfers.
  SELECT k.kind, upper(r.currency), NULL, COALESCE(l.reconciled_at, l.created_at), k.amount, l.id
  FROM public.payout_transfer_legs l
  JOIN public.brand_payout_releases r ON r.id = l.release_id
  CROSS JOIN LATERAL (VALUES
    ('transfer_costs', (COALESCE(l.actual_fee_cents, 0) + COALESCE(l.actual_stamp_duty_cents, 0))::numeric),
    ('profit', -(COALESCE(l.actual_fee_cents, 0) + COALESCE(l.actual_stamp_duty_cents, 0))::numeric)
  ) AS k(kind, amount)
  WHERE l.kind = 'organiser'
    AND COALESCE(l.reconciled_at, l.created_at) >= p_from
    AND COALESCE(l.reconciled_at, l.created_at) < p_to
    AND k.amount <> 0
  UNION ALL
  SELECT 'host_paid_all_time', cur, NULL, at, amount, ref FROM paid_release
  UNION ALL
  SELECT 'host_paid_in_period', cur, NULL, at, amount, ref FROM paid_release
  WHERE at >= p_from AND at < p_to
  UNION ALL
  SELECT 'host_paid_last_24h', cur, NULL, at, amount, ref FROM paid_release
  WHERE at >= now() - interval '24 hours'
  UNION ALL
  -- Host money held now, by the host-facing state the payout screens use.
  SELECT CASE host_state
      WHEN 'waiting_for_bank' THEN 'host_waiting_for_bank'
      WHEN 'late_on_us' THEN 'host_late_on_mingla'
      WHEN 'scheduled' THEN 'host_scheduled'
      WHEN 'sending_today' THEN 'host_scheduled'
      WHEN 'on_its_way' THEN 'host_scheduled'
      ELSE 'host_held_other'
    END, cur, NULL, at, amount, ref
  FROM held WHERE host_state NOT IN ('paid', 'cancelled')
  UNION ALL
  -- Paid sales that never went into a payout (no payout item at all).
  SELECT 'host_never_in_payout', upper(o.currency::text), NULL, COALESCE(o.confirmed_at, o.created_at),
         COALESCE(o.buyer_total_cents, o.total_cents)::numeric, o.id
  FROM public.orders o
  WHERE o.payment_status IN ('paid', 'partial_refund')
    AND o.currency IS NOT NULL
    AND COALESCE(o.payment_method, '') <> 'free'
    AND COALESCE(o.buyer_total_cents, o.total_cents, 0) > 0
    AND NOT EXISTS (
      SELECT 1 FROM public.payout_release_items i
      WHERE i.source_type = 'order' AND i.source_id = o.id
    )
  UNION ALL
  -- Transfer fees Mingla held back and has not repaid (settled ones excluded).
  SELECT 'host_owes_back', upper(a.currency), NULL, a.created_at, a.amount_cents::numeric, a.id
  FROM public.payout_ledger_adjustments a
  WHERE a.kind = 'transfer_fee_credit' AND a.amount_cents > 0
    AND NOT EXISTS (
      SELECT 1 FROM public.payout_owes_back_settlements s WHERE s.adjustment_id = a.id
    );
$$;

REVOKE ALL ON FUNCTION public.mingla_money_lines(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mingla_money_lines(timestamptz, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_mingla_money_summary(
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_from timestamptz;
  v_to timestamptz;
  v_out jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  v_from := COALESCE(p_from, '-infinity'::timestamptz);
  v_to := COALESCE(p_to, now());
  IF v_to < v_from THEN RAISE EXCEPTION 'invalid_period'; END IF;

  WITH ln AS MATERIALIZED (
    SELECT l.*, public.fx_usd_minor_exact(l.amount, l.cur, l.at) AS usd_x,
      public.fx_rate_on(l.cur, l.at) IS NULL AS missing
    FROM public.mingla_money_lines(v_from, v_to) l
  ), day_agg AS (
    SELECT kind, cur, date_trunc('day', at, 'UTC') AS d,
      sum(amount) AS amt, sum(usd_x) AS usd_x, bool_or(missing) AS missing, count(*) AS n
    FROM ln GROUP BY 1, 2, 3
  ), cur_agg AS (
    SELECT kind, cur, sum(amt)::bigint AS cents,
      CASE WHEN bool_or(missing) THEN NULL ELSE sum(round(usd_x))::bigint END AS usd_cents,
      sum(n)::int AS lines
    FROM day_agg GROUP BY 1, 2
  ), era_day AS (
    SELECT kind, cur, era, date_trunc('day', at, 'UTC') AS d,
      sum(amount) AS amt, sum(usd_x) AS usd_x, bool_or(missing) AS missing, count(*) AS n
    FROM ln WHERE era IS NOT NULL GROUP BY 1, 2, 3, 4
  ), era_agg AS (
    SELECT kind, cur, era, sum(amt)::bigint AS cents,
      CASE WHEN bool_or(missing) THEN NULL ELSE sum(round(usd_x))::bigint END AS usd_cents,
      sum(n)::int AS lines
    FROM era_day GROUP BY 1, 2, 3
  ), late AS (
    SELECT r.id, r.releasable_at
    FROM public.brand_payout_releases r
    LEFT JOIN public.brand_payout_admin_holds h ON h.brand_id = r.brand_id
    WHERE r.status NOT IN ('released', 'cancelled_event')
      AND public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,
            h.brand_id IS NOT NULL, now(),
        p_provider_available_on => r.provider_available_on) = 'late_on_us'
  ), over_fee AS (
    SELECT i.source_id, i.source_finalized_at,
      (COALESCE(o.net_subtotal_cents, i.gross_cents - i.mingla_fee_cents) <= 0
        OR i.mingla_fee_cents::numeric
           / COALESCE(o.net_subtotal_cents, i.gross_cents - i.mingla_fee_cents)::numeric < 0.04) AS older
    FROM public.payout_release_items i
    LEFT JOIN public.orders o ON i.source_type = 'order' AND o.id = i.source_id
    WHERE i.provider_fee_cents > i.mingla_fee_cents
      AND i.source_finalized_at >= v_from AND i.source_finalized_at < v_to
  ), zero_fee_legs AS (
    SELECT l.release_id, l.created_at
    FROM public.payout_transfer_legs l
    WHERE l.kind = 'organiser' AND l.status = 'succeeded'
      AND COALESCE(l.actual_fee_cents, 0) = 0
      AND COALESCE(l.actual_stamp_duty_cents, 0) = 0
  )
  SELECT jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', v_to),
    'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'kind', kind, 'currency', cur, 'cents', cents, 'usd_cents', usd_cents, 'lines', lines)
        ORDER BY kind, cur) FROM cur_agg), '[]'::jsonb),
    'pricing', jsonb_build_object(
      'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'kind', kind, 'currency', cur, 'period', era, 'cents', cents,
          'usd_cents', usd_cents, 'lines', lines) ORDER BY era, cur, kind) FROM era_agg), '[]'::jsonb),
      'current_since', COALESCE((SELECT jsonb_object_agg(cur, since) FROM (
          SELECT cur, min(at) AS since FROM ln WHERE kind = 'fee' AND era = 'current'
          GROUP BY cur) q), '{}'::jsonb)),
    -- Weekly: buyers paid and fee per currency, last 26 weeks of the period.
    'weekly', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'week_start', wk, 'currency', cur, 'buyers_paid_cents', paid, 'fee_cents', fee)
        ORDER BY wk, cur) FROM (
        SELECT date_trunc('week', at, 'UTC') AS wk, cur,
          COALESCE(sum(amount) FILTER (WHERE kind = 'buyers_paid'), 0)::bigint AS paid,
          COALESCE(sum(amount) FILTER (WHERE kind = 'fee'), 0)::bigint AS fee
        FROM ln
        WHERE kind IN ('buyers_paid', 'fee')
          AND at >= GREATEST(v_from, date_trunc('week', v_to, 'UTC') - interval '25 weeks')
        GROUP BY 1, 2) w), '[]'::jsonb),
    -- Needs a look: counts and the first 200 ids per exception.
    'exceptions', jsonb_build_object(
      'never_in_payout', (SELECT jsonb_build_object('count', count(*),
          'ids', COALESCE((array_agg(ref ORDER BY at))[1:200], '{}'::uuid[]),
          'by_currency', COALESCE((SELECT jsonb_object_agg(cur, c) FROM (
            SELECT cur, sum(amount)::bigint AS c FROM ln
            WHERE kind = 'host_never_in_payout' GROUP BY cur) z), '{}'::jsonb),
          'first_at', min(at), 'last_at', max(at))
        FROM ln WHERE kind = 'host_never_in_payout'),
      'late_on_mingla', (SELECT jsonb_build_object('count', count(*),
          'ids', COALESCE((array_agg(id ORDER BY releasable_at))[1:200], '{}'::uuid[]),
          'oldest_due_at', min(releasable_at)) FROM late),
      'processing_over_fee', (SELECT jsonb_build_object('count', count(*),
          'ids', COALESCE((array_agg(source_id ORDER BY source_finalized_at))[1:200], '{}'::uuid[]),
          'older_pricing_count', count(*) FILTER (WHERE older)) FROM over_fee),
      'transfer_fee_not_recorded', (SELECT jsonb_build_object('count', count(*),
          'ids', COALESCE((array_agg(release_id ORDER BY created_at))[1:200], '{}'::uuid[]))
        FROM zero_fee_legs),
      'owes_back_open', (SELECT jsonb_build_object('count', count(*),
          'ids', COALESCE((array_agg(ref ORDER BY at))[1:200], '{}'::uuid[]))
        FROM ln WHERE kind = 'host_owes_back')),
    -- No money table records live vs test today; the page says so.
    'live_test_recorded', false,
    'generated_at', now()
  ) INTO v_out;

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_mingla_money_summary(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_mingla_money_summary(timestamptz, timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_brand_payment_readiness(
  p_search text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_rows jsonb; v_total int;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;

  WITH base AS (
    SELECT
      b.id AS brand_id, b.name AS brand_name, b.slug AS brand_slug,
      b.payment_provider, b.payment_country, upper(b.default_currency) AS default_currency,
      b.stripe_connect_id, b.paystack_subaccount_code,
      sca.id IS NOT NULL AS has_stripe_account,
      COALESCE(sca.charges_enabled, false) AS stripe_charges_enabled,
      COALESCE(sca.payouts_enabled, false) AS stripe_payouts_enabled,
      sca.detached_at IS NOT NULL AS stripe_detached,
      NULLIF(sca.requirements->>'disabled_reason', '') AS stripe_disabled_reason,
      CASE WHEN jsonb_typeof(sca.requirements->'past_due') = 'array'
        THEN jsonb_array_length(sca.requirements->'past_due') ELSE 0 END AS stripe_past_due_count,
      CASE WHEN jsonb_typeof(sca.requirements->'currently_due') = 'array'
        THEN jsonb_array_length(sca.requirements->'currently_due') ELSE 0 END AS stripe_currently_due_count,
      ext.bank_last4 AS stripe_bank_last4,
      COALESCE(ext.bank_verified, false) AS stripe_bank_verified,
      rcp.recipient_code AS paystack_recipient_code,
      rcp.account_number_masked AS paystack_bank_mask,
      rcp.recipient_code IS NOT NULL AS paystack_recipient_active,
      COALESCE(paid.by_currency, '{}'::jsonb) AS paid_out_by_currency,
      COALESCE(held.by_currency, '{}'::jsonb) AS held_by_currency,
      COALESCE(held.states, '{}'::jsonb) AS held_states,
      COALESCE(held.blocked_balance, false) AS blocked_on_mingla_balance,
      EXISTS (
        SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
        WHERE e.brand_id = b.id AND o.payment_status IN ('paid', 'partial_refund')
          AND COALESCE(o.buyer_total_cents, o.total_cents, 0) > 0
      ) AS has_paid_sales
    FROM public.brands b
    LEFT JOIN public.stripe_connect_accounts sca ON sca.brand_id = b.id
    LEFT JOIN LATERAL (
      SELECT ea.last4 AS bank_last4, (ea.status = 'verified') AS bank_verified
      FROM public.stripe_external_accounts ea
      WHERE ea.brand_id = b.id AND ea.status <> 'removed'
      ORDER BY ea.default_for_currency DESC NULLS LAST, ea.updated_at DESC NULLS LAST
      LIMIT 1
    ) ext ON true
    LEFT JOIN LATERAL (
      SELECT pr.recipient_code, pr.account_number_masked
      FROM public.brand_paystack_recipients pr
      WHERE pr.brand_id = b.id AND pr.is_active
      ORDER BY pr.updated_at DESC
      LIMIT 1
    ) rcp ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_object_agg(cur, cents) AS by_currency FROM (
        SELECT upper(x.cur) AS cur, sum(x.cents)::bigint AS cents FROM (
          SELECT r.currency AS cur, r.organiser_cash_delivered_cents AS cents
          FROM public.brand_payout_releases r
          WHERE r.brand_id = b.id AND r.status = 'released'
          UNION ALL
          SELECT p.currency::text, p.amount_cents
          FROM public.payouts p
          WHERE p.brand_id = b.id AND p.status = 'paid' AND p.release_id IS NULL
        ) x GROUP BY 1
      ) y
    ) paid ON true
    LEFT JOIN LATERAL (
      WITH q AS (
        SELECT r.currency, r.net_release_cents, r.status,
          public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,
            EXISTS (SELECT 1 FROM public.brand_payout_admin_holds h WHERE h.brand_id = r.brand_id),
            now(),
        p_provider_available_on => r.provider_available_on) AS host_state
        FROM public.brand_payout_releases r
        WHERE r.brand_id = b.id AND r.status NOT IN ('released', 'cancelled_event')
          AND r.net_release_cents > 0
      )
      SELECT
        (SELECT jsonb_object_agg(cur, cents) FROM (
          SELECT upper(q.currency) AS cur, sum(GREATEST(q.net_release_cents, 0))::bigint AS cents
          FROM q GROUP BY 1) z) AS by_currency,
        (SELECT jsonb_object_agg(host_state, n) FROM (
          SELECT q.host_state, count(*)::int AS n FROM q GROUP BY 1) z) AS states,
        (SELECT bool_or(q.status = 'blocked_balance') FROM q) AS blocked_balance
    ) held ON true
    WHERE b.deleted_at IS NULL
      AND (b.stripe_connect_id IS NOT NULL OR b.paystack_subaccount_code IS NOT NULL
           OR sca.id IS NOT NULL OR rcp.recipient_code IS NOT NULL
           OR b.payment_provider = 'paystack')
  ), filtered AS (
    SELECT * FROM base
    WHERE p_search IS NULL OR btrim(p_search) = ''
       OR brand_name ILIKE '%' || btrim(p_search) || '%'
       OR brand_slug ILIKE '%' || btrim(p_search) || '%'
       OR stripe_connect_id ILIKE '%' || btrim(p_search) || '%'
       OR paystack_subaccount_code ILIKE '%' || btrim(p_search) || '%'
       OR paystack_recipient_code ILIKE '%' || btrim(p_search) || '%'
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY f.brand_name), '[]'::jsonb), count(*)::int
    INTO v_rows, v_total
  FROM (SELECT * FROM filtered ORDER BY brand_name LIMIT 2000) f;

  RETURN jsonb_build_object('rows', v_rows, 'total', v_total);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_brand_payment_readiness(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_brand_payment_readiness(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_orders(
  p_search text DEFAULT NULL, p_status_filter text DEFAULT NULL,
  p_brand_id uuid DEFAULT NULL, p_limit int DEFAULT 25, p_offset int DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_rows jsonb; v_total int;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  WITH base AS (
    SELECT o.id AS order_id, o.created_at, o.buyer_name, o.buyer_email, o.buyer_phone,
      o.buyer_user_id, o.event_id, e.title AS event_title, e.event_type,
      e.brand_id, b.name AS brand_name, b.payment_provider AS provider,
      o.total_cents, upper(o.currency::text) AS currency, o.payment_method, o.payment_status,
      o.stripe_payment_intent_id, o.stripe_charge_id, o.refunded_amount_cents,
      o.is_door_sale, o.at_risk, o.installment_plan_root, o.source,
      o.discount_cents,
      (COALESCE(o.payment_method, '') = 'free'
        OR COALESCE(o.buyer_total_cents, o.total_cents, 0) = 0) AS is_free,
      COALESCE(o.net_subtotal_cents, o.total_cents) AS ticket_cents,
      COALESCE(o.buyer_total_cents, o.total_cents) AS buyer_paid_cents,
      COALESCE(it.mingla_fee_cents, o.stripe_application_fee_amount_cents) AS mingla_fee_cents,
      it.provider_fee_cents AS processing_cents,
      it.host_state AS payout_state,
      it.release_id
    FROM public.orders o
    LEFT JOIN public.events e ON e.id = o.event_id
    LEFT JOIN public.brands b ON b.id = e.brand_id
    LEFT JOIN LATERAL (
      SELECT i.mingla_fee_cents, i.provider_fee_cents, r.id AS release_id,
        public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,
          EXISTS (SELECT 1 FROM public.brand_payout_admin_holds h WHERE h.brand_id = r.brand_id),
          now(),
        p_provider_available_on => r.provider_available_on) AS host_state
      FROM public.payout_release_items i
      JOIN public.brand_payout_releases r ON r.id = i.release_id
      WHERE i.source_type = 'order' AND i.source_id = o.id
      ORDER BY i.attached_at DESC
      LIMIT 1
    ) it ON true
  ), classified AS (
    SELECT base.*,
      CASE
        WHEN is_free THEN 'free'
        WHEN payment_status NOT IN ('paid', 'partial_refund') THEN 'not_applicable'
        WHEN release_id IS NULL THEN 'not_in_payout'
        WHEN payout_state = 'paid' THEN 'paid_out'
        WHEN payout_state = 'late_on_us' THEN 'late'
        WHEN payout_state = 'waiting_for_bank' THEN 'waiting_for_bank'
        WHEN payout_state IN ('needs_you', 'couldnt_send', 'paused') THEN 'held'
        WHEN payout_state = 'cancelled' THEN 'not_applicable'
        ELSE 'in_payout'
      END AS host_paid
    FROM base
  ), filtered AS (
    SELECT * FROM classified
    WHERE (p_search IS NULL OR btrim(p_search) = ''
           OR buyer_email ILIKE '%'||btrim(p_search)||'%' OR buyer_phone ILIKE '%'||btrim(p_search)||'%'
           OR buyer_name ILIKE '%'||btrim(p_search)||'%'
           OR event_title ILIKE '%'||btrim(p_search)||'%'
           OR brand_name ILIKE '%'||btrim(p_search)||'%'
           OR stripe_payment_intent_id ILIKE '%'||btrim(p_search)||'%'
           OR stripe_charge_id ILIKE '%'||btrim(p_search)||'%'
           OR order_id::text = btrim(p_search))
      AND (p_status_filter IS NULL
           OR (p_status_filter = 'free' AND is_free)
           OR (p_status_filter = 'host_not_paid'
               AND host_paid IN ('not_in_payout', 'late', 'waiting_for_bank', 'held'))
           OR (p_status_filter = 'paid' AND payment_status = 'paid' AND NOT is_free)
           OR (p_status_filter NOT IN ('free', 'host_not_paid', 'paid')
               AND payment_status = p_status_filter))
      AND (p_brand_id IS NULL OR brand_id = p_brand_id)
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY f.created_at DESC), '[]'::jsonb),
         (SELECT count(*) FROM filtered)
    INTO v_rows, v_total
    FROM (SELECT * FROM filtered ORDER BY created_at DESC
          LIMIT GREATEST(p_limit,1) OFFSET GREATEST(p_offset,0)) f;
  RETURN jsonb_build_object('rows', v_rows, 'total', v_total);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_orders(text,text,uuid,int,int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_orders(text,text,uuid,int,int) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_payouts(
  p_search text DEFAULT NULL,
  p_status_filter text DEFAULT NULL,
  p_brand_id uuid DEFAULT NULL,
  p_limit int DEFAULT 25,
  p_offset int DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_rows jsonb; v_total int; v_summary jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;

  WITH base AS (
    SELECT
      r.id, r.brand_id, b.name AS brand_name, r.provider, r.currency,
      r.gross_cents, r.refunded_cents, r.disputed_cents, r.mingla_fee_cents,
      r.partner_share_cents, r.permanent_debt_withheld_cents,
      r.temporary_debt_withheld_cents, r.maturity_recredit_cents,
      r.net_release_cents AS host_gets_cents,
      r.organiser_cash_delivered_cents AS sent_to_bank_cents,
      r.releasable_at AS due_at, r.released_at, r.created_at,
      public.payout_screen_host_state(
        r.status, r.error_message, r.releasable_at,
        h.brand_id IS NOT NULL, now(),
        p_provider_available_on => r.provider_available_on
      ) AS status,
      CASE
        WHEN h.brand_id IS NOT NULL THEN 'Payouts are paused by Mingla.'
        WHEN r.status = 'blocked_kyc' THEN 'The host must finish payout verification.'
        WHEN r.status = 'pending' AND lower(COALESCE(r.error_message, '')) ~
          '(waiting_for_bank|bank|recipient|external.account|destination)'
          THEN 'Sold before a verified bank destination was available. The host needs to add or fix a bank.'
        -- issue #3645: a provider still clearing a new account's funds.
        WHEN r.status = 'blocked_balance'
          AND r.error_message = 'stripe_available_balance_below_ledger_release'
          THEN 'Stripe is holding this new account''s funds until ' || COALESCE(
            to_char(r.provider_available_on AT TIME ZONE 'UTC', 'DD Mon')
              || '. The sweep pays it automatically.',
            'they clear.')
        WHEN r.status = 'blocked_balance' THEN 'The connected balance is short. Mingla must cover the shortfall before sending.'
        WHEN r.status = 'blocked_otp' THEN 'Paystack needs an OTP before the transfer can be sent.'
        WHEN r.status = 'blocked_over_cap' THEN 'This transfer is above the provider limit and needs an operations review.'
        WHEN r.status = 'fee_unreconciled' THEN 'The bank fee has not reconciled yet.'
        WHEN r.status = 'blocked_anchor' THEN 'The payout schedule needs an operations review.'
        WHEN r.status = 'failed' THEN 'The provider could not send this payout.'
        WHEN r.releasable_at + interval '8 hours' <= now()
          AND r.status NOT IN ('released','in_flight','failed','cancelled_event')
          THEN 'Mingla missed the promised send time by more than eight hours.'
        ELSE NULL
      END AS why,
      COALESCE(credits.owed_cents, 0) AS transfer_fee_credit_owed_cents,
      COALESCE(credits.settled_cents, 0) AS transfer_fee_credit_settled_cents,
      COALESCE(items.sales_count, 0) AS sales_count,
      -- #4130: the ticket price the fee is a share of: each order's own
      -- ticket subtotal, and buyer-paid minus fee for non-order sales.
      COALESCE(items.ticket_cents, r.gross_cents - r.mingla_fee_cents) AS ticket_cents,
      COALESCE(leg_fees.transfer_fee_cents, 0) AS transfer_fee_cents,
      COALESCE(leg_fees.stamp_duty_cents, 0) AS stamp_duty_cents,
      CASE
        WHEN COALESCE(items.ticket_cents, r.gross_cents - r.mingla_fee_cents) > 0
          AND r.mingla_fee_cents::numeric
              / COALESCE(items.ticket_cents, r.gross_cents - r.mingla_fee_cents)::numeric < 0.04
          THEN true
        WHEN COALESCE(items.ticket_cents, r.gross_cents - r.mingla_fee_cents) > 0 THEN false
        ELSE false
      END AS older_pricing,
      -- #4130: each sale is judged on its own; a payout holding both kinds
      -- is 'mixed', never labelled older from its blended share.
      CASE
        WHEN COALESCE(items.older_items, 0) > 0 AND COALESCE(items.current_items, 0) > 0 THEN 'mixed'
        WHEN COALESCE(items.older_items, 0) > 0 THEN 'older'
        WHEN COALESCE(items.current_items, 0) > 0 THEN 'current'
        ELSE NULL
      END AS pricing
    FROM public.brand_payout_releases r
    JOIN public.brands b ON b.id = r.brand_id
    LEFT JOIN public.brand_payout_admin_holds h ON h.brand_id = r.brand_id
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(sum(a.amount_cents) FILTER (WHERE s.adjustment_id IS NULL), 0)::bigint AS owed_cents,
        COALESCE(sum(a.amount_cents) FILTER (WHERE s.adjustment_id IS NOT NULL), 0)::bigint AS settled_cents
      FROM public.payout_ledger_adjustments a
      LEFT JOIN public.payout_owes_back_settlements s ON s.adjustment_id = a.id
      WHERE a.release_id = r.id AND a.kind = 'transfer_fee_credit'
    ) credits ON true
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS sales_count,
        sum(COALESCE(o.net_subtotal_cents, i.gross_cents - i.mingla_fee_cents))::bigint AS ticket_cents,
        count(*) FILTER (WHERE COALESCE(o.net_subtotal_cents, i.gross_cents - i.mingla_fee_cents) > 0
          AND i.mingla_fee_cents::numeric / COALESCE(o.net_subtotal_cents, i.gross_cents - i.mingla_fee_cents)::numeric < 0.04)::int AS older_items,
        count(*) FILTER (WHERE COALESCE(o.net_subtotal_cents, i.gross_cents - i.mingla_fee_cents) > 0
          AND i.mingla_fee_cents::numeric / COALESCE(o.net_subtotal_cents, i.gross_cents - i.mingla_fee_cents)::numeric >= 0.04)::int AS current_items
      FROM public.payout_release_items i
      LEFT JOIN public.orders o ON i.source_type = 'order' AND o.id = i.source_id
      WHERE i.release_id = r.id
    ) items ON true
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(sum(l.estimated_fee_cents), 0)::bigint AS transfer_fee_cents,
        COALESCE(sum(l.stamp_duty_cents), 0)::bigint AS stamp_duty_cents
      FROM public.payout_transfer_legs l
      WHERE l.release_id = r.id AND l.kind = 'organiser'
    ) leg_fees ON true
  ), filtered AS (
    SELECT * FROM base
    WHERE (p_search IS NULL OR brand_name ILIKE '%' || p_search || '%'
      OR id::text ILIKE '%' || p_search || '%' OR provider ILIKE '%' || p_search || '%')
      AND (p_status_filter IS NULL OR status = p_status_filter)
      AND (p_brand_id IS NULL OR brand_id = p_brand_id)
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY
      CASE f.status WHEN 'late_on_us' THEN 0 WHEN 'needs_you' THEN 1
        WHEN 'waiting_for_bank' THEN 2 ELSE 3 END,
      f.due_at), '[]'::jsonb),
    (SELECT count(*) FROM filtered)
  INTO v_rows, v_total
  FROM (SELECT * FROM filtered
    ORDER BY CASE status WHEN 'late_on_us' THEN 0 WHEN 'needs_you' THEN 1
      WHEN 'waiting_for_bank' THEN 2 ELSE 3 END, due_at
    LIMIT GREATEST(p_limit, 1) OFFSET GREATEST(p_offset, 0)) f;

  WITH classified AS (
    SELECT r.*,
      public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,
        h.brand_id IS NOT NULL, now(),
        p_provider_available_on => r.provider_available_on) AS host_state
    FROM public.brand_payout_releases r
    LEFT JOIN public.brand_payout_admin_holds h ON h.brand_id = r.brand_id
  )
  SELECT jsonb_build_object(
    'total_count', (SELECT count(*) FROM classified),
    'count_by_state', COALESCE((SELECT jsonb_object_agg(host_state, row_count)
      FROM (SELECT host_state, count(*)::int AS row_count
        FROM classified GROUP BY host_state) q), '{}'::jsonb),
    'due_next_24h_by_currency', COALESCE((SELECT jsonb_object_agg(currency, cents)
      FROM (SELECT currency, sum(net_release_cents)::bigint AS cents
        FROM classified WHERE releasable_at BETWEEN now() AND now() + interval '24 hours'
          AND status NOT IN ('released','failed','cancelled_event') GROUP BY currency) q), '{}'::jsonb),
    'late_count', (SELECT count(*) FROM classified WHERE host_state = 'late_on_us'),
    'late_by_currency', COALESCE((SELECT jsonb_object_agg(currency, cents)
      FROM (SELECT currency, sum(GREATEST(net_release_cents, 0))::bigint AS cents
        FROM classified WHERE host_state = 'late_on_us' GROUP BY currency) q), '{}'::jsonb),
    'oldest_late_due_at', (SELECT min(releasable_at) FROM classified WHERE host_state = 'late_on_us'),
    'waiting_for_bank_count', (SELECT count(*) FROM classified WHERE host_state = 'waiting_for_bank'),
    'waiting_for_bank_by_currency', COALESCE((SELECT jsonb_object_agg(currency, cents)
      FROM (SELECT currency, sum(GREATEST(net_release_cents, 0))::bigint AS cents
        FROM classified WHERE host_state = 'waiting_for_bank' GROUP BY currency) q), '{}'::jsonb),
    'paid_last_24h_by_currency', COALESCE((SELECT jsonb_object_agg(currency, cents)
      FROM (SELECT currency, sum(organiser_cash_delivered_cents)::bigint AS cents
        FROM classified WHERE status = 'released' AND released_at >= now() - interval '24 hours'
        GROUP BY currency) q), '{}'::jsonb),
    'paid_last_24h_count', (SELECT count(*) FROM classified
      WHERE status = 'released' AND released_at >= now() - interval '24 hours'),
    -- #4130: credits marked settled no longer count as owed.
    'transfer_fee_credits_owed_by_currency', COALESCE((SELECT jsonb_object_agg(currency, cents)
      FROM (SELECT a.currency, sum(a.amount_cents)::bigint AS cents
        FROM public.payout_ledger_adjustments a
        WHERE a.kind = 'transfer_fee_credit'
          AND NOT EXISTS (SELECT 1 FROM public.payout_owes_back_settlements s
                          WHERE s.adjustment_id = a.id)
        GROUP BY a.currency) q), '{}'::jsonb)
  ) INTO v_summary;

  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'summary', v_summary);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_payouts(text,text,uuid,int,int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_payouts(text,text,uuid,int,int) TO authenticated;

-- ── 4. Clear-date RPCs for payout-release-sweep (service_role only) ─────────
CREATE OR REPLACE FUNCTION public.payout_release_stripe_clear_date_inputs(
  p_release_id uuid
) RETURNS TABLE(
  needs_date boolean,
  source_type text,
  source_id uuid,
  provider text,
  provider_reference text,
  stripe_account_id text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
#variable_conflict use_column
DECLARE
  v_release public.brand_payout_releases%ROWTYPE;
  v_stripe_account_id text;
  v_returned integer := 0;
BEGIN
  SELECT * INTO v_release
  FROM public.brand_payout_releases r
  WHERE r.id = p_release_id;

  IF NOT FOUND
     OR v_release.provider IS DISTINCT FROM 'stripe'
     OR v_release.status IS DISTINCT FROM 'blocked_balance'
     OR v_release.error_message IS DISTINCT FROM 'stripe_available_balance_below_ledger_release'
     OR v_release.provider_available_on IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::text, NULL::uuid, NULL::text,
      NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT sca.stripe_account_id INTO v_stripe_account_id
    FROM public.stripe_connect_accounts sca
   WHERE sca.brand_id = v_release.brand_id AND sca.detached_at IS NULL
   ORDER BY sca.created_at DESC, sca.id
   LIMIT 1;

  -- The live WEBHOOK restricted key cannot retrieve txn_ objects directly.
  -- Return the sale references already supported by resolveProviderFeeWith;
  -- its expanded charge/PaymentIntent read yields both the fee and
  -- balance_transaction.available_on without widening Stripe permissions.
  RETURN QUERY
  WITH provider_refs AS (
    SELECT i.source_type, i.source_id,
      coalesce(o.stripe_charge_id, o.stripe_payment_intent_id) AS provider_reference
    FROM public.payout_release_items i
    JOIN public.orders o ON i.source_type = 'order' AND o.id = i.source_id
    WHERE i.release_id = p_release_id
    UNION ALL
    SELECT i.source_type, i.source_id,
      coalesce(c.stripe_charge_id, c.stripe_payment_intent_id)
    FROM public.payout_release_items i
    JOIN public.event_rsvp_contributions c
      ON i.source_type = 'rsvp_contribution' AND c.id = i.source_id
    WHERE i.release_id = p_release_id AND c.provider = 'stripe'
    UNION ALL
    SELECT i.source_type, i.source_id, s.stripe_payment_intent_id
    FROM public.payout_release_items i
    JOIN public.reservation_checkout_sessions s
      ON i.source_type = 'venue_reservation' AND s.id = i.source_id
    WHERE i.release_id = p_release_id
    UNION ALL
    SELECT i.source_type, i.source_id,
      coalesce(vo.stripe_charge_id, vo.stripe_payment_intent_id)
    FROM public.payout_release_items i
    JOIN public.venue_orders vo
      ON i.source_type = 'venue_menu_order' AND vo.id = i.source_id
    WHERE i.release_id = p_release_id AND vo.provider = 'stripe'
    UNION ALL
    SELECT i.source_type, i.source_id,
      coalesce(oi.stripe_charge_id, oi.stripe_payment_intent_id)
    FROM public.payout_release_items i
    JOIN public.order_installments oi
      ON i.source_type = 'order_installment' AND oi.id = i.source_id
    WHERE i.release_id = p_release_id AND oi.provider = 'stripe'
  )
  SELECT true, p.source_type, p.source_id, 'stripe'::text,
    p.provider_reference, v_stripe_account_id
  FROM provider_refs p
  WHERE p.provider_reference ~ '^(ch_|pi_|cs_)'
  ORDER BY p.source_type, p.source_id;

  GET DIAGNOSTICS v_returned = ROW_COUNT;
  IF v_returned = 0 THEN
    -- Preserve needs_date=true so a missing source reference is observable and
    -- fail-open, rather than being mistaken for a release that needs no read.
    RETURN QUERY SELECT true, NULL::text, NULL::uuid, 'stripe'::text,
      NULL::text, v_stripe_account_id;
  END IF;
END;
$fn$;

COMMENT ON FUNCTION public.payout_release_stripe_clear_date_inputs(uuid) IS
  'Issue #3645: what payout-release-sweep needs to read a Stripe clear date: needs_date only for a Stripe blocked_balance release on stripe_available_balance_below_ledger_release with no provider_available_on yet; the connected account and each release source''s charge, PaymentIntent, or Checkout Session reference for the existing expanded-charge read path.';

CREATE OR REPLACE FUNCTION public.record_stripe_provider_available_on(
  p_release_id uuid,
  p_available_on timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF p_release_id IS NULL OR p_available_on IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.brand_payout_releases r
  SET provider_available_on = p_available_on
  WHERE r.id = p_release_id
    AND r.provider = 'stripe'
    AND r.status = 'blocked_balance'
    AND r.error_message = 'stripe_available_balance_below_ledger_release'
    AND r.provider_available_on IS DISTINCT FROM p_available_on;
  RETURN FOUND;
END;
$fn$;

COMMENT ON FUNCTION public.record_stripe_provider_available_on(uuid, timestamptz) IS
  'Issue #3645: stores the Stripe clear date on a Stripe blocked_balance release held on stripe_available_balance_below_ledger_release; any other release is left alone (returns false).';

REVOKE ALL ON FUNCTION public.payout_release_stripe_clear_date_inputs(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_stripe_provider_available_on(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payout_release_stripe_clear_date_inputs(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_stripe_provider_available_on(uuid, timestamptz) TO service_role;

-- ── 5. Late-notice episodes (drained by payout-release-sweep) ───────────────
CREATE TABLE IF NOT EXISTS public.brand_payout_late_episodes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id         uuid NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  currency         text NOT NULL,
  late_total_cents bigint NOT NULL CHECK (late_total_cents >= 0),
  opened_at        timestamptz NOT NULL DEFAULT now(),
  notified_at      timestamptz,
  resolved_at      timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS brand_payout_late_episodes_open_uidx
  ON public.brand_payout_late_episodes (brand_id, currency)
  WHERE resolved_at IS NULL;

ALTER TABLE public.brand_payout_late_episodes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brand_payout_late_episodes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.brand_payout_late_episodes TO service_role;

COMMENT ON TABLE public.brand_payout_late_episodes IS
  'Issue #3645: one row per brand and currency late episode (at least one release payout_screen_host_state calls late_on_us). Drives one business.payout_late notice per episode. service_role only.';

-- payout_screen_host_state stays the one owner of what late means.
CREATE OR REPLACE FUNCTION public.sync_brand_payout_late_episodes(
  p_now timestamptz DEFAULT now()
) RETURNS TABLE(opened integer, resolved integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
#variable_conflict use_column
DECLARE
  v_now timestamptz := COALESCE(p_now, now());
  v_opened integer := 0;
  v_resolved integer := 0;
BEGIN
  WITH late AS (
    SELECT r.brand_id, r.currency
    FROM public.brand_payout_releases r
    LEFT JOIN public.brand_payout_admin_holds h ON h.brand_id = r.brand_id
    WHERE r.status NOT IN ('released', 'cancelled_event')
      AND public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,
            h.brand_id IS NOT NULL, v_now,
            p_provider_available_on => r.provider_available_on) = 'late_on_us'
    GROUP BY r.brand_id, r.currency
    HAVING sum(GREATEST(r.net_release_cents, 0)) > 0
  )
  UPDATE public.brand_payout_late_episodes e
  SET resolved_at = v_now
  WHERE e.resolved_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM late l WHERE l.brand_id = e.brand_id AND l.currency = e.currency
    );
  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  WITH late AS (
    SELECT r.brand_id, r.currency,
      sum(GREATEST(r.net_release_cents, 0))::bigint AS late_total_cents
    FROM public.brand_payout_releases r
    LEFT JOIN public.brand_payout_admin_holds h ON h.brand_id = r.brand_id
    WHERE r.status NOT IN ('released', 'cancelled_event')
      AND public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,
            h.brand_id IS NOT NULL, v_now,
            p_provider_available_on => r.provider_available_on) = 'late_on_us'
    GROUP BY r.brand_id, r.currency
    HAVING sum(GREATEST(r.net_release_cents, 0)) > 0
  )
  INSERT INTO public.brand_payout_late_episodes (brand_id, currency, late_total_cents, opened_at)
  SELECT l.brand_id, l.currency, l.late_total_cents, v_now
  FROM late l
  WHERE NOT EXISTS (
    SELECT 1 FROM public.brand_payout_late_episodes e
    WHERE e.brand_id = l.brand_id AND e.currency = l.currency AND e.resolved_at IS NULL
  )
  ON CONFLICT (brand_id, currency) WHERE resolved_at IS NULL DO NOTHING;
  GET DIAGNOSTICS v_opened = ROW_COUNT;

  RETURN QUERY SELECT v_opened, v_resolved;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.claim_brand_payout_late_notices(
  p_limit integer DEFAULT 50
) RETURNS TABLE(
  episode_id uuid,
  brand_id uuid,
  currency text,
  late_total_cents bigint
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT e.id, e.brand_id, e.currency, e.late_total_cents
  FROM public.brand_payout_late_episodes e
  WHERE e.notified_at IS NULL AND e.resolved_at IS NULL
  ORDER BY e.opened_at, e.id
  LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
  FOR UPDATE OF e SKIP LOCKED;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.complete_brand_payout_late_notices(
  p_episode_ids uuid[]
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_n integer;
BEGIN
  UPDATE public.brand_payout_late_episodes
  SET notified_at = now()
  WHERE id = ANY (coalesce(p_episode_ids, ARRAY[]::uuid[]))
    AND notified_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;

REVOKE ALL ON FUNCTION public.sync_brand_payout_late_episodes(timestamptz)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_brand_payout_late_notices(integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_brand_payout_late_notices(uuid[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_brand_payout_late_episodes(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_brand_payout_late_notices(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_brand_payout_late_notices(uuid[]) TO service_role;

-- ── 6. Paid-only visit conversion (verbatim re-emits + hunks) ───────────────
CREATE OR REPLACE FUNCTION public.offering_traffic_period(
  p_brand_id uuid,
  p_entity_type text,
  p_entity_id uuid,
  p_from date,
  p_to date,
  p_tz text,
  p_default_ccy text,
  p_with_pages boolean
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_result jsonb;
  v_brand_scope boolean := p_entity_type IS NULL;
BEGIN
  WITH traffic AS MATERIALIZED (
    SELECT daily.*,
      daily.cta_buy + daily.cta_book + daily.cta_rsvp + daily.cta_share
        + daily.cta_save + daily.cta_directions + daily.cta_website
        + daily.cta_call + daily.cta_view_brand + daily.cta_view_venue
        + daily.cta_view_offering AS cta_total
    FROM public.offering_engagement_daily daily
    WHERE daily.brand_id = p_brand_id
      AND (p_from IS NULL OR daily.day >= p_from)
      AND daily.day <= p_to
      AND (v_brand_scope OR (
        daily.entity_type = p_entity_type
        AND daily.entity_id IS NOT DISTINCT FROM p_entity_id
      ))
  ),
  brand_visitors AS (
    SELECT bd.source, sum(bd.visitors)::bigint AS visitors
    FROM public.offering_engagement_brand_daily bd
    WHERE v_brand_scope
      AND bd.brand_id = p_brand_id
      AND (p_from IS NULL OR bd.day >= p_from)
      AND bd.day <= p_to
    GROUP BY bd.source
  ),
  source_visitors AS (
    SELECT source, visitors FROM brand_visitors WHERE v_brand_scope
    UNION ALL
    SELECT traffic.source, sum(traffic.visitors)::bigint
    FROM traffic WHERE NOT v_brand_scope GROUP BY traffic.source
  ),
  spine_raw AS (
    -- Paid or partly refunded online-checkout orders (events, trips, experiences).
    SELECT
      CASE e.event_type WHEN 'trip' THEN 'trip' WHEN 'experience' THEN 'experience'
        ELSE 'event' END AS entity_type,
      e.id AS entity_id,
      COALESCE(NULLIF(lower(btrim(o.buyer_email)), ''), o.buyer_phone_e164, 'o:' || o.id::text) AS customer_key,
      (COALESCE(o.confirmed_at, o.created_at) AT TIME ZONE p_tz)::date AS local_day,
      COALESCE(NULLIF(btrim(upper(o.currency)), ''), p_default_ccy) AS ccy,
      GREATEST(o.total_cents - COALESCE(o.refunded_amount_cents, 0), 0)::bigint AS value_cents,
      public.offering_traffic_sale_source(conv.id IS NOT NULL, conv.entry_source,
        conv.click_id, conv.touch_id, conv.campaign_id) AS source
    FROM public.orders o
    JOIN public.events e
      ON e.id = o.event_id AND e.brand_id = p_brand_id AND e.deleted_at IS NULL
    LEFT JOIN LATERAL (
      SELECT c.id, c.click_id, c.touch_id, c.campaign_id, t.entry_source
      FROM public.ad_conversions c
      LEFT JOIN public.ad_attribution_touches t ON t.id = c.touch_id
      WHERE c.order_id = o.id
      ORDER BY c.created_at DESC
      LIMIT 1
    ) conv ON true
    WHERE o.payment_status IN ('paid', 'partial_refund')
      AND o.source = 'online_checkout'

    UNION ALL

    -- Mingla venue reservations that are not cancelled.
    SELECT
      'venue', r.venue_id,
      COALESCE(NULLIF(lower(btrim(r.guest_email)), ''), r.guest_phone_e164, 'r:' || r.id::text),
      (r.created_at AT TIME ZONE p_tz)::date,
      COALESCE(NULLIF(btrim(upper(r.fee_currency::text)), ''), p_default_ccy),
      (CASE WHEN r.payment_status = 'paid' THEN COALESCE(r.fee_cents, 0) ELSE 0 END)::bigint,
      public.offering_traffic_sale_source(conv.id IS NOT NULL, conv.entry_source,
        conv.click_id, conv.touch_id, conv.campaign_id)
    FROM public.reservations r
    LEFT JOIN LATERAL (
      SELECT c.id, c.click_id, c.touch_id, c.campaign_id, t.entry_source
      FROM public.ad_conversions c
      LEFT JOIN public.ad_attribution_touches t ON t.id = c.touch_id
      WHERE c.event_id = r.id::text
      ORDER BY c.created_at DESC
      LIMIT 1
    ) conv ON true
    WHERE r.brand_id = p_brand_id
      AND r.source = 'mingla'
      AND r.status NOT IN ('cancelled_by_guest', 'cancelled_by_venue')

    UNION ALL

    -- Going and approved RSVPs (free, count only).
    SELECT
      'event', e.id,
      COALESCE(NULLIF(lower(btrim(er.guest_email)), ''), er.guest_phone, 'e:' || er.id::text),
      (er.created_at AT TIME ZONE p_tz)::date,
      p_default_ccy,
      0::bigint,
      public.offering_traffic_sale_source(conv.id IS NOT NULL, conv.entry_source,
        conv.click_id, conv.touch_id, conv.campaign_id)
    FROM public.event_rsvps er
    JOIN public.events e
      ON e.id = er.event_id AND e.brand_id = p_brand_id AND e.deleted_at IS NULL
     AND e.event_type = 'rsvp'
    LEFT JOIN LATERAL (
      SELECT c.id, c.click_id, c.touch_id, c.campaign_id, t.entry_source
      FROM public.ad_conversions c
      LEFT JOIN public.ad_attribution_touches t ON t.id = c.touch_id
      WHERE c.event_id = er.id::text
      ORDER BY c.created_at DESC
      LIMIT 1
    ) conv ON true
    WHERE er.rsvp_status = 'going' AND er.approval_status = 'approved'
  ),
  spine AS MATERIALIZED (
    SELECT * FROM spine_raw s
    WHERE (p_from IS NULL OR s.local_day >= p_from)
      AND s.local_day <= p_to
      AND (v_brand_scope OR (
        s.entity_type = p_entity_type AND s.entity_id IS NOT DISTINCT FROM p_entity_id
      ))
  ),
  all_value AS (
    SELECT ccy, sum(value_cents)::bigint AS cents
    FROM spine GROUP BY ccy HAVING sum(value_cents) > 0
  ),
  mingla_value AS (
    SELECT ccy, sum(value_cents)::bigint AS cents
    FROM spine WHERE source IN ('mingla_app','mingla_ads','search')
    GROUP BY ccy HAVING sum(value_cents) > 0
  ),
  source_value AS (
    SELECT source, ccy, sum(value_cents)::bigint AS cents
    FROM spine GROUP BY source, ccy HAVING sum(value_cents) > 0
  ),
  sources AS (
    SELECT s.ord, s.source,
      COALESCE((SELECT sv.visitors FROM source_visitors sv WHERE sv.source = s.source), 0) AS visitors,
      (SELECT count(*) FROM spine WHERE spine.source = s.source)::bigint AS bookings,
      COALESCE((SELECT jsonb_object_agg(v.ccy, v.cents ORDER BY v.ccy)
        FROM source_value v WHERE v.source = s.source), '{}'::jsonb) AS value_by_currency
    FROM (VALUES (1,'mingla_app'),(2,'mingla_ads'),(3,'search'),
                 (4,'social'),(5,'own_links'),(6,'direct_unknown')) AS s(ord, source)
  ),
  cta_sums AS (
    SELECT
      COALESCE(sum(cta_buy),0)::bigint AS buy, COALESCE(sum(cta_book),0)::bigint AS book,
      COALESCE(sum(cta_rsvp),0)::bigint AS rsvp, COALESCE(sum(cta_share),0)::bigint AS share,
      COALESCE(sum(cta_save),0)::bigint AS save, COALESCE(sum(cta_directions),0)::bigint AS directions,
      COALESCE(sum(cta_website),0)::bigint AS website, COALESCE(sum(cta_call),0)::bigint AS call,
      COALESCE(sum(cta_view_brand),0)::bigint AS view_brand,
      COALESCE(sum(cta_view_venue),0)::bigint AS view_venue,
      COALESCE(sum(cta_view_offering),0)::bigint AS view_offering,
      COALESCE(sum(page_views),0)::bigint AS page_views,
      COALESCE(sum(cta_total),0)::bigint AS button_taps,
      COALESCE(sum(checkout_starts),0)::bigint AS checkout_starts
    FROM traffic
  ),
  days AS (
    -- Every day of the range; "All time" starts the day capture started.
    SELECT gs::date AS day
    FROM generate_series(
      LEAST(
        COALESCE(p_from, (
          SELECT (config.capture_started_at AT TIME ZONE p_tz)::date
          FROM public.offering_engagement_capture_config config
          WHERE config.singleton
        ), p_to),
        COALESCE((SELECT min(day) FROM traffic), p_to),
        p_to),
      p_to, interval '1 day') gs
  ),
  daily_series AS (
    SELECT days.day, COALESCE(sum(traffic.page_views), 0)::bigint AS page_views
    FROM days LEFT JOIN traffic ON traffic.day = days.day
    GROUP BY days.day
  ),
  pages AS (
    SELECT keys.entity_type, keys.entity_id,
      CASE keys.entity_type
        WHEN 'brand' THEN (SELECT b.name FROM public.brands b WHERE b.id = p_brand_id)
        WHEN 'venue' THEN (SELECT v.name FROM public.venue_listings v WHERE v.id = keys.entity_id)
        ELSE (SELECT e.title FROM public.events e WHERE e.id = keys.entity_id)
      END AS title,
      COALESCE((SELECT sum(t.page_views) FROM traffic t
        WHERE t.entity_type = keys.entity_type
          AND t.entity_id IS NOT DISTINCT FROM keys.entity_id), 0)::bigint AS page_views,
      COALESCE((SELECT sum(t.visitors) FROM traffic t
        WHERE t.entity_type = keys.entity_type
          AND t.entity_id IS NOT DISTINCT FROM keys.entity_id), 0)::bigint AS visitors,
      COALESCE((SELECT sum(t.cta_total) FROM traffic t
        WHERE t.entity_type = keys.entity_type
          AND t.entity_id IS NOT DISTINCT FROM keys.entity_id), 0)::bigint AS cta_total,
      COALESCE((SELECT sum(t.checkout_starts) FROM traffic t
        WHERE t.entity_type = keys.entity_type
          AND t.entity_id IS NOT DISTINCT FROM keys.entity_id), 0)::bigint AS checkout_starts,
      (SELECT count(*) FROM spine s
        WHERE s.entity_type = keys.entity_type AND s.entity_id = keys.entity_id)::bigint AS bookings,
      COALESCE((SELECT jsonb_object_agg(pv.ccy, pv.cents ORDER BY pv.ccy) FROM (
        SELECT s.ccy, sum(s.value_cents)::bigint AS cents FROM spine s
        WHERE s.entity_type = keys.entity_type AND s.entity_id = keys.entity_id
        GROUP BY s.ccy HAVING sum(s.value_cents) > 0) pv), '{}'::jsonb) AS value_by_currency
    FROM (
      SELECT 'brand'::text AS entity_type, NULL::uuid AS entity_id
      UNION
      SELECT t.entity_type, t.entity_id FROM traffic t WHERE t.entity_type <> 'brand'
      UNION
      SELECT s.entity_type, s.entity_id FROM spine s WHERE s.entity_id IS NOT NULL
    ) keys
    WHERE p_with_pages
  )
  SELECT jsonb_build_object(
    'totals', jsonb_build_object(
      'page_views', cta_sums.page_views,
      'visitors', (SELECT COALESCE(sum(visitors), 0)::bigint FROM source_visitors),
      'button_taps', cta_sums.button_taps,
      'checkout_starts', cta_sums.checkout_starts,
      'bookings', (SELECT count(*)::bigint FROM spine),
      -- issue #3645: paid sales (after refunds) and free claims (zero-value
      -- orders plus going/approved RSVPs). Unpaid venue reservations are in neither.
      'paid_bookings', (SELECT count(*)::bigint FROM spine WHERE value_cents > 0),
      'free_claims', (SELECT count(*)::bigint FROM spine
        WHERE entity_type <> 'venue' AND value_cents = 0),
      'customers', (SELECT count(DISTINCT customer_key)::bigint FROM spine),
      'mingla_customers', (SELECT count(DISTINCT customer_key)::bigint FROM spine
        WHERE source IN ('mingla_app','mingla_ads','search')),
      'mingla_visitors', (SELECT COALESCE(sum(visitors), 0)::bigint FROM source_visitors
        WHERE source IN ('mingla_app','mingla_ads','search')),
      'booking_value', COALESCE((SELECT jsonb_object_agg(ccy, cents ORDER BY ccy) FROM all_value), '{}'::jsonb),
      'value_mingla_brought', COALESCE((SELECT jsonb_object_agg(ccy, cents ORDER BY ccy) FROM mingla_value), '{}'::jsonb),
      'primary_currency', COALESCE(
        (SELECT ccy FROM all_value ORDER BY cents DESC, ccy LIMIT 1), p_default_ccy)
    ),
    'daily', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'day', to_char(ds.day, 'YYYY-MM-DD'), 'page_views', ds.page_views) ORDER BY ds.day)
      FROM daily_series ds), '[]'::jsonb),
    'sources', (SELECT jsonb_agg(jsonb_build_object(
        'source', s.source, 'visitors', s.visitors, 'bookings', s.bookings,
        'value_by_currency', s.value_by_currency) ORDER BY s.ord) FROM sources s),
    'ctas', jsonb_build_array(
      jsonb_build_object('type','buy','count',cta_sums.buy),
      jsonb_build_object('type','book','count',cta_sums.book),
      jsonb_build_object('type','rsvp','count',cta_sums.rsvp),
      jsonb_build_object('type','share','count',cta_sums.share),
      jsonb_build_object('type','save','count',cta_sums.save),
      jsonb_build_object('type','directions','count',cta_sums.directions),
      jsonb_build_object('type','website','count',cta_sums.website),
      jsonb_build_object('type','call','count',cta_sums.call),
      jsonb_build_object('type','view_brand','count',cta_sums.view_brand),
      jsonb_build_object('type','view_venue','count',cta_sums.view_venue),
      jsonb_build_object('type','view_offering','count',cta_sums.view_offering)
    ),
    'pages', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'entity_type', p.entity_type, 'entity_id', p.entity_id, 'title', btrim(p.title),
        'page_views', p.page_views, 'visitors', p.visitors, 'cta_total', p.cta_total,
        'checkout_starts', p.checkout_starts, 'bookings', p.bookings,
        'value_by_currency', p.value_by_currency)
      ORDER BY p.page_views DESC, p.bookings DESC, p.entity_type = 'brand' DESC,
               lower(btrim(p.title)), p.entity_id)
      FROM pages p WHERE NULLIF(btrim(p.title), '') IS NOT NULL), '[]'::jsonb)
  )
  INTO v_result
  FROM cta_sums;

  RETURN v_result;
END
$function$;

REVOKE ALL ON FUNCTION public.offering_traffic_period(uuid, text, uuid, date, date, text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.offering_traffic_period(uuid, text, uuid, date, date, text, text, boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.offering_traffic_rollup_envelope(
  p_brand_id uuid,
  p_entity_type text,
  p_entity_id uuid,
  p_range text,
  p_authorized boolean
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_tz text;
  v_today date;
  v_days integer;
  v_from date;
  v_prior_from date;
  v_prior_to date;
  v_capture timestamptz;
  v_default_ccy text;
  v_current jsonb;
  v_prior jsonb;
  v_empty_totals jsonb := jsonb_build_object(
    'page_views', 0, 'visitors', 0, 'button_taps', 0, 'checkout_starts', 0,
    'bookings', 0, 'paid_bookings', 0, 'free_claims', 0,
    'customers', 0, 'mingla_customers', 0, 'mingla_visitors', 0,
    'booking_value', '{}'::jsonb, 'value_mingla_brought', '{}'::jsonb,
    'primary_currency', NULL
  );
BEGIN
  v_days := CASE p_range WHEN '7d' THEN 7 WHEN '30d' THEN 30 WHEN '90d' THEN 90
    WHEN 'all' THEN 0 ELSE NULL END;
  IF v_days IS NULL THEN
    RAISE EXCEPTION 'issue_4037_invalid_range' USING ERRCODE = '22023';
  END IF;

  IF NOT p_authorized THEN
    RETURN jsonb_build_object(
      'authorized', false, 'range', p_range,
      'totals', v_empty_totals, 'prior', v_empty_totals,
      'daily', '[]'::jsonb, 'sources', '[]'::jsonb, 'ctas', '[]'::jsonb,
      'pages', '[]'::jsonb,
      'capture_started_at', NULL, 'window_complete', false
    );
  END IF;

  v_tz := public.offering_traffic_brand_timezone(p_brand_id);
  v_today := (now() AT TIME ZONE v_tz)::date;
  SELECT config.capture_started_at INTO v_capture
  FROM public.offering_engagement_capture_config config WHERE config.singleton;
  SELECT COALESCE(NULLIF(btrim(upper(b.default_currency)), ''), 'GBP') INTO v_default_ccy
  FROM public.brands b WHERE b.id = p_brand_id;
  v_default_ccy := COALESCE(v_default_ccy, 'GBP');

  IF v_days = 0 THEN
    v_from := NULL;
  ELSE
    v_from := v_today - (v_days - 1);
    v_prior_to := v_from - 1;
    v_prior_from := v_from - v_days;
  END IF;

  v_current := public.offering_traffic_period(
    p_brand_id, p_entity_type, p_entity_id, v_from, v_today, v_tz, v_default_ccy,
    p_entity_type IS NULL
  );
  IF v_days = 0 THEN
    v_prior := jsonb_build_object('totals',
      v_empty_totals || jsonb_build_object('primary_currency', v_default_ccy));
  ELSE
    v_prior := public.offering_traffic_period(
      p_brand_id, p_entity_type, p_entity_id, v_prior_from, v_prior_to, v_tz,
      v_default_ccy, false
    );
  END IF;

  RETURN jsonb_build_object(
    'authorized', true,
    'range', p_range,
    'totals', v_current -> 'totals',
    'prior', v_prior -> 'totals',
    'daily', v_current -> 'daily',
    'sources', v_current -> 'sources',
    'ctas', v_current -> 'ctas',
    'pages', v_current -> 'pages',
    'capture_started_at', v_capture,
    'window_complete', v_days = 0
      OR (v_capture AT TIME ZONE v_tz)::date <= v_from,
    'timezone', v_tz
  );
END
$function$;

REVOKE ALL ON FUNCTION public.offering_traffic_rollup_envelope(uuid, text, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.offering_traffic_rollup_envelope(uuid, text, uuid, text, boolean)
  TO service_role;

COMMIT;
