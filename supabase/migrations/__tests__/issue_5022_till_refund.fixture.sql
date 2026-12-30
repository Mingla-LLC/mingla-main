-- #5022: shared by the Till refund suites, after issue_5022_money.fixture.sql,
-- inside their transaction: card checks paid at two demo venues (US dollars on
-- Stripe, naira on Paystack), and the provider's side of a refund.
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'menu', true, NULL, NULL, NULL, 't5022-menu-on', true);
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'till', true, NULL, NULL, NULL, 't5022-till-on', true);
SELECT public.t50_as(public.t50_id('owner2'));
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue2'), 'menu', true, NULL, NULL, NULL, 't5022-menu-on2', true);
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue2'), 'till', true, NULL, NULL, NULL, 't5022-till-on2', true);
SELECT public.t50_service();
CREATE FUNCTION public.t50_sale(p_k text) RETURNS public.venue_till_sales LANGUAGE sql AS $f$
  SELECT * FROM public.venue_till_sales WHERE id = public.t50_id(p_k) $f$;
CREATE FUNCTION public.t50_ref(p_k text) RETURNS public.source_refunds LANGUAGE sql AS $f$
  SELECT * FROM public.source_refunds WHERE id = public.t50_id(p_k || '_ref') $f$;
-- A table with one item on it, paid in full by card with a pay code.
-- Mingla's fee: 14 on the order and 5 on the service (7500 and 2500 in naira).
-- Keys made: p_k (the check), p_k_tab, p_k_r (the order), p_k_pay (the payment), p_k_car (its card order).
CREATE FUNCTION public.t50_card(p_k text, p_table text DEFAULT NULL, p_service_bps integer DEFAULT 50, p_tip integer DEFAULT 0, p_naira boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  v_venue uuid := public.t50_id(CASE WHEN p_naira THEN 'venue2' ELSE 'venue' END);
  v_owner uuid := public.t50_id(CASE WHEN p_naira THEN 'owner2' ELSE 'owner' END);
  v_item uuid := public.t50_id(CASE WHEN p_naira THEN 'jollof' ELSE 'bread' END);
  v_due integer := CASE WHEN p_naira THEN 500000 ELSE 900 END;
  v_order uuid := gen_random_uuid(); v_spot uuid; v jsonb; v_sale uuid;
BEGIN
  IF p_table IS NOT NULL THEN
    v_spot := gen_random_uuid();
    INSERT INTO public.qr_spots (id, brand_id, venue_id, serving_venue_id, kind, label)
    SELECT v_spot, brand_id, id, id, 'custom', p_table FROM public.venue_listings WHERE id = v_venue;
  END IF;
  v_sale := (public.issue_4490_till_open(v_venue, v_owner, NULL, CASE WHEN p_table IS NULL THEN p_k END, v_spot, 't5022-open-' || p_k)->>'id')::uuid;
  INSERT INTO t50_ids SELECT p_k, id FROM public.venue_till_sales WHERE id = v_sale UNION ALL SELECT p_k || '_tab', session_id FROM public.venue_till_sales WHERE id = v_sale;
  v := public.t50_add(v_order, public.t50_id(p_k || '_tab'), v_item, 1);
  IF NOT (v->>'ok')::boolean THEN RAISE EXCEPTION 'round not added: %', v; END IF;
  v := public.issue_4490_till_card_prepare(v_sale, v_owner, (public.t50_sale(p_k)).version);
  v := public.issue_4490_till_card_start(v_sale, 'scan', p_tip, v_owner, NULL, gen_random_uuid(), (v->>'version')::integer,
    jsonb_build_object('provider', CASE WHEN p_naira THEN 'paystack' ELSE 'stripe' END, 'stripeAccountId', CASE WHEN p_naira THEN NULL ELSE 'acct_t5022' END,
      'currency', CASE WHEN p_naira THEN 'NGN' ELSE 'USD' END, 'subtotalCents', v_due, 'serviceChargeCents', 0, 'tipCents', p_tip,
      'effectiveTakeRateBps', 150, 'serviceFeeBps', p_service_bps,
      'minglaFeeCents', round(v_due * 0.015), 'platformServiceFeeCents', round(v_due * p_service_bps / 10000.0), 'passMinglaFee', false,
      'passServiceFee', false, 'passTax', false, 'buyerSubtotalCents', v_due, 'taxAmountCents', 0, 'totalCents', v_due + p_tip, 'pricingBreakdown', '{}'::jsonb),
    'TF' || upper(translate(left(md5(p_k), 6), '01', 'XY')));
  INSERT INTO t50_ids SELECT p_k || x.s, x.i FROM public.venue_till_payments p
    CROSS JOIN LATERAL (VALUES ('_pay', p.id), ('_car', p.carrier_order_id), ('_r', v_order)) x(s, i) WHERE p.id = (v->>'paymentId')::uuid;
  UPDATE public.venue_orders SET paystack_reference = 't5022-ref-' || id WHERE id = public.t50_id(p_k || '_car') AND provider = 'paystack';
  PERFORM public.pg_venue_order_finalize_payment(o.id, o.provider, o.total_cents, o.currency,
    CASE WHEN o.provider = 'paystack' THEN o.paystack_reference ELSE 'pi_t5022_' || o.id END,
    CASE WHEN o.provider = 'paystack' THEN NULL ELSE 'ch_t5022_' || left(o.id::text, 8) END, NULL, NULL)
  FROM public.venue_orders o WHERE o.id = public.t50_id(p_k || '_car');
END $f$;
-- The same payment at Paystack, before any refund of it. Once a refund that Stripe
-- made comes back, Stripe takes no other of that payment (I-5022-CARD-CLOSED-IS-FINAL);
-- "came back, sent again, paid" is Paystack's, or of a refund Stripe never made.
CREATE FUNCTION public.t50_paystack(p_order uuid) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.venue_orders SET provider = 'paystack', paystack_reference = 't5022-ref-' || id, stripe_payment_intent_id = NULL, stripe_charge_id = NULL, stripe_account_id = NULL WHERE id = p_order $f$;
-- A card refund asked for in the Till. Key made: p_k_ref (its source refund).
CREATE FUNCTION public.t50_refund(p_k text, p_amount bigint DEFAULT NULL, p_tip bigint DEFAULT NULL, p_by text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb; p public.venue_till_payments%ROWTYPE;
BEGIN
  SELECT * INTO STRICT p FROM public.venue_till_payments WHERE id = public.t50_id(p_k || '_pay');
  v := public.issue_4490_till_mint_carrier_refund(p.id, COALESCE(p_amount, p.amount_minor), COALESCE(p_tip, CASE WHEN p_amount IS NULL THEN p.tip_minor ELSE 0 END),
    COALESCE(public.t50_id(p_by), (SELECT b.account_id FROM public.brands b JOIN public.venue_till_sales s ON s.brand_id = b.id WHERE s.id = p.sale_id)), NULL, 'Mistake', gen_random_uuid());
  INSERT INTO t50_ids VALUES (p_k || '_ref', (v->>'sourceRefundId')::uuid);
  RETURN v;
END $f$;
-- What the provider says about a refund's current try, recorded as the refund
-- worker and the webhooks record it.
CREATE FUNCTION public.t50_said(p_k text, p_state text, p_leg text DEFAULT 'buyer_refund', p_event text DEFAULT NULL, p_code text DEFAULT NULL,
  p_attempt integer DEFAULT NULL, p_op text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r public.source_refunds%ROWTYPE; v_try integer := p_attempt; v_event text := COALESCE(p_event, gen_random_uuid()::text);
BEGIN
  SELECT * INTO STRICT r FROM public.source_refunds WHERE id = public.t50_id(p_k || '_ref');
  IF p_leg = 'application_fee_reversal' AND r.provider = 'stripe' AND r.stripe_application_fee_id IS NULL THEN
    PERFORM public.set_source_refund_stripe_fee_identity(r.id, 'fee_t5022' || left(replace(r.id::text, '-', ''), 12), r.provider_account_reference, r.original_application_fee_cents);
  END IF;
  IF v_try IS NULL THEN
    v_try := CASE WHEN (p_leg = 'buyer_refund' AND r.buyer_state IN ('processed', 'failed_terminal', 'cancelled_no_refund_due')) THEN r.active_buyer_attempt_no
                  ELSE (public.ensure_source_refund_attempt(r.id, p_leg)->>'attempt_no')::integer END;
  END IF;
  RETURN public.issue_5022_record_refund_news(p_refund_id => r.id, p_leg_type => p_leg, p_attempt_no => v_try,
    p_event_key => 't5022:' || v_event, p_provider_event_type => 'worker_reconciliation', p_provider_event_id => v_event, p_next_state => p_state,
    p_amount_observed_cents => CASE p_leg WHEN 'buyer_refund' THEN r.buyer_refund_requested_cents ELSE r.fee_reversal_required_cents END,
    -- A try that fails before the provider made a refund of it has none: it was refused. One it had made came back.
    p_provider_operation_id => COALESCE(p_op, CASE WHEN p_leg <> 'buyer_refund' OR p_state <> 'failed_terminal' OR EXISTS (SELECT 1 FROM public.source_refund_attempts a
      WHERE a.refund_id = r.id AND a.leg_type = p_leg AND a.attempt_no = v_try AND a.provider_operation_id IS NOT NULL) THEN 're_t5022_' || left(r.id::text, 8) || '_' || v_try || CASE p_leg WHEN 'buyer_refund' THEN '' ELSE '_fee' END END),
    p_safe_reason_code => COALESCE(p_code, 'provider_' || p_state));
END $f$;
-- The same from a function that is older than all of this: it cannot ask first.
CREATE FUNCTION public.t50_said_by_old(p_k text, p_state text, p_event text, p_attempt integer DEFAULT 1, p_op text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.record_source_refund_provider_event(r.id, 'buyer_refund', p_attempt, 't5022:' || p_event, 'refund.updated', p_event, p_state,
    r.buyer_refund_requested_cents, COALESCE(p_op, 're_t5022_' || left(r.id::text, 8) || '_' || p_attempt), 'stripe_verified_refund_lifecycle')
  FROM public.source_refunds r WHERE r.id = public.t50_id(p_k || '_ref') $f$;
-- What staff see of a failed refund, at the Till and on a phone order: what they send back with it. The smallest card refund.
CREATE FUNCTION public.t50_seen(p_payment uuid) RETURNS bigint LANGUAGE sql AS $f$
  SELECT GREATEST(1, COALESCE((SELECT (public.issue_5022_till_refund_still(r.source_refund_id)).p_minor FROM public.venue_till_refunds r
    WHERE r.payment_id = p_payment AND r.source_refund_id IS NOT NULL ORDER BY r.created_at DESC LIMIT 1), 1)) $f$;
CREATE FUNCTION public.t50_seen_order(p_order uuid) RETURNS bigint LANGUAGE sql AS $f$
  SELECT GREATEST(1, COALESCE((SELECT o.refund_failed_minor FROM public.venue_orders o WHERE o.id = p_order), 1)) $f$;
