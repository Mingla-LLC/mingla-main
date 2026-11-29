-- Issue #3645 (bundle D1): a tab whose bill never reached the guest's phone
-- goes back to open, and the bill a waiter sends is priced from the rows it
-- bills.
--
-- The bug. biz_venue_tab_close(session, 'bill_to_phone') moves the tab to
-- 'settling', and venue-order-staff then inserts ONE tab settlement order
-- (venue_collected, payment_status 'pending', idempotency key
-- 'venue_tab_settlement:<session>', unique across venue_orders) and calls
-- billToPhone. billToPhone can refuse BEFORE it moves that order onto the
-- Mingla rail: a missing buyer name, a bad phone, the provider's minimum
-- charge, payout settings that cannot be read, a bank that is not ready. The
-- tab then stays 'settling' for good. The pad reads it as "bill sent", new
-- rounds are refused, and the only way out is a cash close. And if anything
-- re-opened such a tab by hand, the next close would find the OLD settlement
-- row by its key and reprice it, but the PostgREST reprice never writes
-- subtotal_cents: fee_basis_cents is GENERATED from subtotal_cents +
-- service_charge_cents, so the new fees and buyer subtotal disagree with the
-- old basis and venue_orders_fee_from_basis / venue_orders_buyer_subtotal_shape
-- (20270310001790) refuse the write.
--
-- 1. issue_3645_reopen_unsent_tab_bill(session): a 'settling' bill_to_phone
--    tab whose settlement order never reached the Mingla rail goes back to
--    'open': only a refusal BEFORE the reprice (buyer details, the provider
--    minimum, payout settings, bank readiness) reopens. Its venue_collected
--    settlement orders (pending, or already cancelled but holding the live
--    key) are cancelled and their idempotency key is retired
--    ('<key>:retired:<order id>'), so the next close mints a fresh settlement
--    order priced from the rounds of that moment. A settlement order on the
--    Mingla rail, whatever its status, or one that is paid, refunded or
--    partial_refund, keeps the tab settling and is never touched: a failed
--    provider intent can still be paid by the guest, and
--    pg_venue_order_finalize_payment would then mark a retired row paid on an
--    open tab. A provider failure after the reprice keeps today's behaviour
--    (follow-up on #3645).
--    On a tab that is already open it retires a stray pending venue_collected
--    settlement order (a concurrent close inserted it after another close
--    reopened the tab) and still answers not_settling.
-- 2. issue_3645_tab_send_bill(session, order, reprice): the one writer that
--    moves a tab settlement order onto the Mingla rail, or re-prices one
--    already there while it is still pending (a retried close resumes the SAME
--    payment, #1792; the provider's idempotency key returns the same intent).
--    A paid, failed or cancelled order is never re-priced. It takes the session
--    lock first (the order biz_venue_tab_close and the reopen use), so a reopen
--    and a send can never both win, then the order with NOWAIT, so it never
--    deadlocks with pg_venue_order_finalize_payment (order, then session). It
--    refuses (totals_changed) a reprice whose subtotal or tip is not what the
--    tab's pending rounds sum to now, so a slow close can never price a newer
--    close's bill with old totals. It writes subtotal_cents with the rest of
--    the reprice, so the generated fee basis always matches the fees.
-- 3. A one-time repair (issue_3645_repair_unsent_tab_bills, owner only): every
--    tab stuck 'settling' on bill_to_phone with no bill out, untouched for 30
--    minutes, is reopened through (1), one savepoint per tab. Each candidate is
--    locked with SKIP LOCKED and re-checked under that lock (a tab a waiter
--    touched after the list was read is skipped). It reports reopened, failed
--    and skipped counts and never raises for one tab.
--
-- Both functions are service_role only (venue-order-staff); the caller checks
-- the staff member's rank, as it does before biz_venue_tab_close.
--
-- Moving a tab back to 'open' fires issue_4490_till_adopt_tab (20281203504490):
-- a tab that has no Till check yet gets one, priced from its rounds (the Till
-- reprice never counts a settlement order); a tab that has one keeps it.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Reopen a tab whose bill never went out.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_3645_reopen_unsent_tab_bill(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_session public.venue_order_sessions%ROWTYPE;
  v_retired integer := 0;
BEGIN
  -- Session first, then its orders: the order biz_venue_tab_close and
  -- issue_3645_tab_send_bill lock in.
  SELECT * INTO v_session FROM public.venue_order_sessions
  WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'not_found');
  END IF;
  -- A tab that is already open again can still be handed a stray settlement
  -- order: close B passed biz_venue_tab_close, close A was refused and reopened
  -- the tab, then B inserted its venue_collected settlement order. No bill can
  -- go out on an open tab (issue_3645_tab_send_bill refuses it), so the stray
  -- row is retired and its key freed.
  IF v_session.tab_state = 'open' THEN
    UPDATE public.venue_orders o
    SET payment_status = 'cancelled',
        cancelled_at = coalesce(o.cancelled_at, now()),
        fulfillment_status = 'cancelled',
        idempotency_key = CASE
          WHEN o.idempotency_key LIKE '%:retired:%' THEN o.idempotency_key
          ELSE o.idempotency_key || ':retired:' || o.id::text END
    WHERE o.session_id = p_session_id
      AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
      AND o.money_path = 'venue_collected'
      AND (o.payment_status = 'pending'
           OR (o.payment_status = 'cancelled'
               AND o.idempotency_key = 'venue_tab_settlement:' || p_session_id::text));
    GET DIAGNOSTICS v_retired = ROW_COUNT;
    RETURN jsonb_build_object('reopened', false, 'reason', 'not_settling', 'retired', v_retired);
  END IF;
  IF v_session.tab_state IS DISTINCT FROM 'settling'
     OR v_session.settlement_method IS DISTINCT FROM 'bill_to_phone' THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'not_settling');
  END IF;

  -- A bill that reached the Mingla rail (whatever its status: a failed
  -- provider intent can still be paid by the guest, and the finalize RPC then
  -- marks the row paid) or that took money keeps the tab settling. Read before
  -- any order lock, so a bill the provider is finalizing (it holds the order,
  -- then asks for the session) is answered here instead of deadlocking.
  IF EXISTS (
    SELECT 1 FROM public.venue_orders o
    WHERE o.session_id = p_session_id
      AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
      AND (o.money_path = 'mingla'
           OR o.payment_status IN ('paid', 'refunded', 'partial_refund'))) THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'bill_out');
  END IF;

  -- Lock the settlement orders that never left the venue_collected shape (still
  -- pending, or already cancelled but holding the live key). Nothing can move
  -- one onto the Mingla rail now (issue_3645_tab_send_bill needs the session
  -- lock held here); the check below repeats the read after the locks, for a
  -- writer that does not take the session lock.
  PERFORM 1 FROM public.venue_orders o
  WHERE o.session_id = p_session_id
    AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
    AND o.money_path = 'venue_collected'
    AND (o.payment_status = 'pending'
         OR (o.payment_status = 'cancelled'
             AND o.idempotency_key = 'venue_tab_settlement:' || p_session_id::text))
  ORDER BY o.id
  FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.venue_orders o
    WHERE o.session_id = p_session_id
      AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
      AND (o.money_path = 'mingla'
           OR o.payment_status IN ('paid', 'refunded', 'partial_refund'))) THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'bill_out');
  END IF;

  -- Retire them: cancelled (as the venue_collected close cancels a stranded
  -- one), and the live key freed for the next close.
  UPDATE public.venue_orders o
  SET payment_status = 'cancelled',
      cancelled_at = coalesce(o.cancelled_at, now()),
      fulfillment_status = 'cancelled',
      idempotency_key = CASE
        WHEN o.idempotency_key LIKE '%:retired:%' THEN o.idempotency_key
        ELSE o.idempotency_key || ':retired:' || o.id::text END
  WHERE o.session_id = p_session_id
    AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
    AND o.money_path = 'venue_collected'
    AND (o.payment_status = 'pending'
         OR (o.payment_status = 'cancelled'
             AND o.idempotency_key = 'venue_tab_settlement:' || p_session_id::text));
  GET DIAGNOSTICS v_retired = ROW_COUNT;

  -- 'settling' set only these two columns (closed_at and closed_by_user_id stay
  -- NULL until a close: venue_order_sessions_close_shape).
  UPDATE public.venue_order_sessions
  SET tab_state = 'open', settlement_method = NULL
  WHERE id = p_session_id;

  RETURN jsonb_build_object('reopened', true, 'retired', v_retired);
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid) TO service_role;

COMMENT ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid) IS
  'Issue #3645 D1: a settling bill_to_phone tab whose bill never went out goes '
  'back to open. Returns {reopened:false, reason:not_found|not_settling|bill_out} '
  'or {reopened:true, retired:<n>}; on a tab that is already open it retires any '
  'stray pending venue_collected settlement order and returns '
  '{reopened:false, reason:not_settling, retired:<n>}. bill_out: a tab settlement order is on the '
  'Mingla rail (any status), or is paid, refunded or partial_refund. Its '
  'venue_collected settlement orders (pending, or cancelled but holding the live '
  'key) are cancelled and their idempotency key gets '':retired:<order id>'', so '
  'the next close mints a fresh one. service_role only; the caller checks rank.';

-- ---------------------------------------------------------------------------
-- 2. Send the bill: the only writer that moves a tab settlement order onto the
--    Mingla rail. A retried close on a tab already settling re-prices the same
--    order while it is still pending (venue_collected, or already mingla), so
--    the guest is never sent a second bill (#1792).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_3645_tab_send_bill(
  p_session_id uuid,
  p_order_id uuid,
  p_reprice jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_session public.venue_order_sessions%ROWTYPE;
  v_order public.venue_orders%ROWTYPE;
  v_new public.venue_orders%ROWTYPE;
  v_rounds_subtotal integer;
  v_rounds_tip integer;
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
  -- bill_to_phone arm sums them. Subtotal and tip are compared; the service
  -- charge is not: billToPhone prices a tab with serviceChargeBps 0 and no
  -- override, so computeVenueOrderMoney sends service_charge_cents 0 rather
  -- than the rounds' service charge, and any change to the rounds moves their
  -- subtotal anyway.
  SELECT coalesce(sum(o.subtotal_cents), 0), coalesce(sum(o.tip_cents), 0)
    INTO v_rounds_subtotal, v_rounds_tip
    FROM public.venue_orders o
   WHERE o.session_id = p_session_id
     AND o.money_path = 'venue_collected'
     AND o.payment_status = 'pending'
     AND coalesce(o.metadata->>'tab_settlement', '') <> 'true';
  IF v_new.subtotal_cents IS DISTINCT FROM v_rounds_subtotal
     OR v_new.tip_cents IS DISTINCT FROM v_rounds_tip THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'totals_changed');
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

REVOKE ALL ON FUNCTION public.issue_3645_tab_send_bill(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3645_tab_send_bill(uuid, uuid, jsonb) TO service_role;

COMMENT ON FUNCTION public.issue_3645_tab_send_bill(uuid, uuid, jsonb) IS
  'Issue #3645 D1: the only writer that moves a tab settlement order onto the '
  'Mingla rail; a retried close re-prices the same order while it is pending '
  '(venue_collected or mingla). Locks the session, then the order with NOWAIT '
  '(a payment finalizing it wins: order_busy). p_reprice keys are column '
  'names: money_path (must be mingla), provider, stripe_account_id, currency, '
  'subtotal_cents, service_charge_cents, tip_cents, effective_take_rate_bps, '
  'service_fee_bps, mingla_fee_cents, platform_service_fee_cents, '
  'pass_mingla_fee, pass_service_fee, pass_tax, buyer_subtotal_cents, '
  'tax_amount_cents, total_cents, pricing_breakdown, buyer_name, buyer_email, '
  'buyer_phone_e164, buyer_status_token_hash, metadata (merged into the row''s). '
  'Returns {ok:true} or {ok:false, reason:invalid_reprice|tab_not_settling|'
  'order_busy|order_failed|order_not_sendable|totals_changed}: totals_changed '
  'when the reprice''s subtotal_cents or tip_cents is not what the tab''s '
  'pending rounds sum to now (biz_venue_tab_close''s bill_to_phone sums); '
  'order_failed is a failed or '
  'cancelled Mingla bill of the tab; order_not_sendable a missing, foreign, '
  'non-settlement, paid or otherwise not pending order. A CHECK the reprice '
  'breaks raises. service_role only.';

-- ---------------------------------------------------------------------------
-- 3. One-time repair: tabs already stuck. "Untouched for 30 minutes" reads the
--    session's updated_at (trg_venue_order_sessions_updated_at moves it on
--    every write, the move to 'settling' included) and every settlement
--    order's updated_at (trg_venue_orders_updated_at), so a close that is still
--    between its insert and its bill is left alone. Owner only; run once below.
-- ---------------------------------------------------------------------------
-- One candidate, re-decided under its own lock. The candidate list is read
-- before any lock, so a waiter's retry can touch a tab between that read and
-- the reopen: the session is locked with SKIP LOCKED (a close holding it is
-- left alone) and the whole predicate is checked again on the locked row.
CREATE OR REPLACE FUNCTION public.issue_3645_repair_unsent_tab_bill_one(p_session_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_id uuid;
  v_result jsonb;
BEGIN
  SELECT s.id INTO v_id FROM public.venue_order_sessions s
  WHERE s.id = p_session_id
  FOR UPDATE SKIP LOCKED;
  IF v_id IS NULL THEN
    RETURN 'skipped';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.venue_order_sessions s
    WHERE s.id = p_session_id
      AND s.tab_state = 'settling'
      AND s.settlement_method = 'bill_to_phone'
      AND s.updated_at < now() - interval '30 minutes'
      AND NOT EXISTS (
        SELECT 1 FROM public.venue_orders o
        WHERE o.session_id = s.id
          AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
          AND (o.updated_at >= now() - interval '30 minutes'
               OR o.money_path = 'mingla'
               OR o.payment_status IN ('paid', 'refunded', 'partial_refund')))) THEN
    RETURN 'skipped';
  END IF;
  v_result := public.issue_3645_reopen_unsent_tab_bill(p_session_id);
  RETURN CASE WHEN coalesce((v_result->>'reopened')::boolean, false) THEN 'reopened' ELSE 'skipped' END;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3645_repair_unsent_tab_bill_one(uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.issue_3645_repair_unsent_tab_bill_one(uuid) IS
  'Issue #3645 D1 repair, one tab: locks the session with SKIP LOCKED, re-checks '
  'that it is still settling on bill_to_phone, untouched for 30 minutes, with no '
  'settlement order changed in 30 minutes and none on the Mingla rail or paid, '
  'then reopens it. Returns reopened or skipped. Owner only.';

CREATE OR REPLACE FUNCTION public.issue_3645_repair_unsent_tab_bills()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_session_id uuid;
  v_outcome text;
  v_reopened integer := 0;
  v_failed integer := 0;
  v_skipped integer := 0;
BEGIN
  -- Candidates (a prefilter; each one is decided again under its lock).
  FOR v_session_id IN
    SELECT s.id FROM public.venue_order_sessions s
    WHERE s.tab_state = 'settling'
      AND s.settlement_method = 'bill_to_phone'
      AND s.updated_at < now() - interval '30 minutes'
      AND NOT EXISTS (
        SELECT 1 FROM public.venue_orders o
        WHERE o.session_id = s.id
          AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
          AND (o.updated_at >= now() - interval '30 minutes'
               OR o.money_path = 'mingla'
               OR o.payment_status IN ('paid', 'refunded', 'partial_refund')))
    ORDER BY s.id
  LOOP
    -- One savepoint per tab: a reopen fires issue_4490_till_adopt_tab, and one
    -- tab that raises must not roll back the others (or the migration).
    BEGIN
      v_outcome := public.issue_3645_repair_unsent_tab_bill_one(v_session_id);
      IF v_outcome = 'reopened' THEN
        v_reopened := v_reopened + 1;
      ELSE
        v_skipped := v_skipped + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      RAISE NOTICE 'issue #3645 D1 repair: tab % left settling (% %)', v_session_id, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN jsonb_build_object('reopened', v_reopened, 'failed', v_failed, 'skipped', v_skipped);
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3645_repair_unsent_tab_bills() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.issue_3645_repair_unsent_tab_bills() IS
  'Issue #3645 D1 one-time repair: reopens (issue_3645_reopen_unsent_tab_bill) '
  'every settling bill_to_phone tab with no bill out whose session and '
  'settlement orders have not changed for 30 minutes. Each candidate is locked '
  'with SKIP LOCKED and re-checked under the lock '
  '(issue_3645_repair_unsent_tab_bill_one), one savepoint per tab. Returns '
  '{reopened:<n>, failed:<n>, skipped:<n>} (skipped: busy, or changed since it '
  'was listed); never raises for one tab. Owner only.';

DO $repair$
DECLARE
  v_result jsonb;
BEGIN
  v_result := public.issue_3645_repair_unsent_tab_bills();
  RAISE NOTICE 'issue #3645 D1 repair: reopened % stuck tab(s), % failed, % skipped',
    v_result->>'reopened', v_result->>'failed', v_result->>'skipped';
END
$repair$;

COMMIT;
