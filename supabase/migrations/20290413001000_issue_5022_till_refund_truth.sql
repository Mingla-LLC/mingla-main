-- Issue #5022: what is true about a Till card refund, on every path.
--
-- 1. A card refund that does not go through is noticed however the news comes:
--    refused at once, by webhook days later, or after it was first reported as
--    paid (record_source_refund_provider_event). For venue orders:
--      * repeated or late news changes nothing twice, and a late failure of an
--        earlier try never undoes a later success;
--      * when the news contradicts what is already final, the caller asks the
--        provider how the refund stands now before anything is written. A
--        caller from before this has its news recorded, and the sweep asks
--        (both in 20290413007000);
--      * a refund reported as paid and failed later is taken back out of the
--        order, the money book and what the venue owes back
--        (issue_5022_refund_came_back).
--    Every other kind of refund is recorded exactly as before.
-- 2. The venue can give the money back another way (issue_5022_till_refund_give_back)
--    or try the card again (issue_5022_till_refund_retry). Giving it back and
--    ending the card refund are one step under the refund's lock:
--    source_refunds.settled_elsewhere_at. After it no retry, in the Till or in
--    Admin, and no sweep can send the card refund. If the provider still
--    reports it as paid, that is kept for Admin to look at.
-- 3. venue_till_refund_moves is the list of what happened to a Till refund's
--    money after it was made: failed, tried again, paid after all, given back
--    another way. Rows are only added. The day's figures read it.
-- The check itself is never touched: its state and totals stay as they are.
-- Functions are re-created from their latest definitions; signatures and grants
-- are unchanged. No data is changed.

CREATE INDEX venue_till_refunds_source_refund_idx ON public.venue_till_refunds (source_refund_id) WHERE source_refund_id IS NOT NULL;

CREATE TABLE public.venue_till_refund_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  refund_id uuid NOT NULL REFERENCES public.venue_till_refunds (id) ON DELETE RESTRICT,
  -- failed: the card refund did not go through. retried: sent to the card
  -- again. paid_late: it went through after all. given_back: the venue paid the
  -- guest another way. paid_after: the provider reports it paid after that.
  kind text NOT NULL CHECK (kind IN ('failed', 'retried', 'paid_late', 'given_back', 'paid_after')),
  method text NOT NULL CHECK (method IN ('tap', 'scan', 'cash', 'own_machine')),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  tip_minor bigint NOT NULL CHECK (tip_minor >= 0),
  -- The card refund that a give-back ended: a check's refund can have several.
  source_refund_id uuid REFERENCES public.source_refunds (id) ON DELETE RESTRICT,
  -- Mingla's fee that this step takes from the venue again (failed) or gives back.
  fee_minor bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  attempt_no integer NOT NULL,
  business_date date NOT NULL,
  by_user_id uuid,
  device_user_id uuid,
  client_request_id uuid,
  guest_told_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT venue_till_refund_moves_method_fits CHECK ((kind = 'given_back') = (method IN ('cash', 'own_machine'))),
  CONSTRAINT venue_till_refund_moves_by_staff CHECK (kind <> 'given_back' OR (by_user_id IS NOT NULL AND client_request_id IS NOT NULL)),
  CONSTRAINT venue_till_refund_moves_ended CHECK (kind NOT IN ('given_back', 'paid_after') OR source_refund_id IS NOT NULL)
);
COMMENT ON TABLE public.venue_till_refund_moves IS
  '#5022: what happened to a Till card refund after it was made. Rows are only added.';
CREATE INDEX venue_till_refund_moves_refund_idx ON public.venue_till_refund_moves (refund_id, seq);
CREATE INDEX venue_till_refund_moves_day_idx ON public.venue_till_refund_moves (business_date);
CREATE UNIQUE INDEX venue_till_refund_moves_given_back_once ON public.venue_till_refund_moves (source_refund_id) WHERE kind = 'given_back';
CREATE UNIQUE INDEX venue_till_refund_moves_paid_after_once ON public.venue_till_refund_moves (source_refund_id) WHERE kind = 'paid_after';
CREATE UNIQUE INDEX venue_till_refund_moves_request_once ON public.venue_till_refund_moves (refund_id, client_request_id) WHERE client_request_id IS NOT NULL;
ALTER TABLE public.venue_till_refund_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_till_refund_moves FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.venue_till_refund_moves FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.venue_till_refund_moves_seq_seq FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.issue_5022_refund_moves_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.guest_told_at IS NULL AND to_jsonb(NEW) - 'guest_told_at' = to_jsonb(OLD) - 'guest_told_at' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'append_only';
END;
$function$;
CREATE TRIGGER venue_till_refund_moves_append_only BEFORE UPDATE OR DELETE ON public.venue_till_refund_moves
  FOR EACH ROW EXECUTE FUNCTION public.issue_5022_refund_moves_append_only();

-- ── a refund given back another way ─────────────────────────────────────────
ALTER TABLE public.source_refunds
  DROP CONSTRAINT source_refunds_issue_2079_cancelled_legs_moved_no_money,
  ADD CONSTRAINT source_refunds_issue_2079_cancelled_legs_moved_no_money CHECK (
    (buyer_state <> 'cancelled_no_refund_due' OR (buyer_refund_processed_cents = 0
      AND (settled_elsewhere_at IS NOT NULL OR (provider_refund_id IS NULL AND financial_state = 'reconciled'))))
    AND (fee_state <> 'cancelled_no_reversal_due' OR (fee_reversal_processed_cents = 0
      AND stripe_application_fee_refund_id IS NULL AND financial_state = 'reconciled'))),
  DROP CONSTRAINT source_refunds_issue_2079_reconciled_settlement,
  ADD CONSTRAINT source_refunds_issue_2079_reconciled_settlement CHECK (
    financial_state <> 'reconciled'
    OR (buyer_state = 'processed' AND fee_state IN ('processed', 'not_required'))
    OR (settled_elsewhere_at IS NOT NULL AND buyer_state = 'cancelled_no_refund_due' AND fee_state IN ('processed', 'not_required'))
    OR (buyer_state = 'cancelled_no_refund_due' AND fee_state IN ('not_required', 'cancelled_no_reversal_due')
      AND buyer_refund_processed_cents = 0 AND fee_reversal_processed_cents = 0
      AND provider_refund_id IS NULL AND stripe_application_fee_refund_id IS NULL)),
  ADD CONSTRAINT source_refunds_issue_5022_settled_elsewhere CHECK (
    settled_elsewhere_at IS NULL OR (source_type = 'venue_menu_order' AND buyer_state = 'cancelled_no_refund_due'));

-- I-5022-TILL-REFUND-SETTLED-FOR-GOOD (#5022): once a guest was paid another way, nothing brings the card refund back.
CREATE FUNCTION public.issue_5022_settled_refund_stays() RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $function$
BEGIN
  IF NEW.settled_elsewhere_at IS DISTINCT FROM OLD.settled_elsewhere_at OR NEW.buyer_state <> OLD.buyer_state
     OR NEW.active_buyer_attempt_no <> OLD.active_buyer_attempt_no THEN
    RAISE EXCEPTION 'till_refund_already_sorted' USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER issue_5022_settled_refund_stays BEFORE UPDATE ON public.source_refunds
  FOR EACH ROW WHEN (OLD.settled_elsewhere_at IS NOT NULL) EXECUTE FUNCTION public.issue_5022_settled_refund_stays();

-- What the guest still needs of a Till refund that did not go through, and
-- whether that can be sorted out now: not while the bank holds the money.
-- Money that went back in the provider's dashboard since counts
-- (issue_5022_order_refund_ledger). The check's words, its buttons and the
-- calls behind them all come from here.
-- It counts every card refund that was made for it: the first, and the ones for
-- what was left (issue_5022_till_refund_rest). One that is on its way or paid
-- does not hide an earlier one that is owed again, because a dashboard refund
-- that had covered it failed.
-- p_card: how much of it the card can get now: all of it, or 0, as once the
-- provider takes no more refunds of it (issue_5022_card_refunds_closed). The rest of a
-- refund waits while an older one of the same payment is owed, as the ledger
-- would count it as that one's. p_same: sending this very refund again, or
-- giving it back, is all of it.
CREATE FUNCTION public.issue_5022_till_refund_still(p_source_refund_id uuid, OUT p_minor bigint, OUT p_can boolean, OUT p_card bigint, OUT p_same boolean)
 LANGUAGE plpgsql STABLE SET search_path TO '' AS $function$
DECLARE
  v_order uuid;
  v_requested bigint;
  v_older bigint;
  v_last bigint;
  l record;
BEGIN
  p_minor := 0;
  p_can := false;
  p_card := 0;
  p_same := false;
  SELECT sr.source_id, sr.buyer_refund_requested_cents INTO v_order, v_requested FROM public.source_refunds sr
  WHERE sr.id = p_source_refund_id AND EXISTS (SELECT 1 FROM public.source_refunds f WHERE f.source_type = sr.source_type AND f.source_id = sr.source_id
    AND public.issue_5022_is_till_refund_kind(f.refund_kind) AND f.buyer_state = 'failed_terminal');
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT * INTO l FROM public.issue_5022_order_refund_ledger(v_order, NULL);
  SELECT COALESCE(sum(u.minor), 0), COALESCE(max(u.n) FILTER (WHERE u.minor > 0), 0), COALESCE(sum(u.minor) FILTER (WHERE u.id = p_source_refund_id), -1) = COALESCE(sum(u.minor), 0)
    INTO p_minor, v_last, p_same
  FROM unnest(l.p_ids, l.p_lefts) WITH ORDINALITY u(id, minor, n) JOIN public.source_refunds r ON r.id = u.id
  WHERE public.issue_5022_is_till_refund_kind(r.refund_kind);
  IF public.issue_5022_order_disputed(v_order) THEN
    RETURN;
  END IF;
  -- What the payment has left goes to the oldest first.
  SELECT COALESCE(sum(u.minor), 0) INTO v_older
  FROM unnest(l.p_ids, l.p_lefts) WITH ORDINALITY u(id, minor, n) JOIN public.source_refunds r ON r.id = u.id
  WHERE u.n < v_last AND NOT public.issue_5022_is_till_refund_kind(r.refund_kind);
  p_minor := GREATEST(0, LEAST(p_minor, l.p_room - v_older));
  p_can := p_minor > 0;
  p_card := CASE WHEN (v_older = 0 OR (p_same AND p_minor = v_requested)) AND NOT public.issue_5022_card_refunds_closed(v_order) THEN p_minor ELSE 0 END;
END;
$function$;

-- The check's refund that a card refund was made for: the first one, or one for what was left of it.
CREATE FUNCTION public.issue_5022_till_refund_of(p_source_refund_id uuid) RETURNS uuid
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT r.id FROM public.source_refunds sr
  JOIN public.venue_till_payments p ON p.carrier_order_id = sr.source_id
  JOIN public.venue_till_refunds r ON r.payment_id = p.id AND r.source_refund_id IS NOT NULL
  WHERE sr.id = p_source_refund_id AND public.issue_5022_is_till_refund_kind(sr.refund_kind)
$function$;

-- How a Till refund stands: refunded, sent, failed or returned.
CREATE FUNCTION public.issue_5022_till_refund_status(p_source_refund_id uuid) RETURNS text
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT COALESCE((SELECT CASE
      WHEN (public.issue_5022_till_refund_still(sr.id)).p_minor > 0 THEN 'failed'
      WHEN sr.settled_elsewhere_at IS NOT NULL THEN 'returned'
      WHEN sr.buyer_state IN ('processed', 'failed_terminal') THEN 'refunded'
      ELSE 'sent' END
    FROM public.source_refunds sr WHERE sr.id = p_source_refund_id), 'refunded')
$function$;

-- MINGLA-INVARIANT: I-5022-NO-ANSWER-IS-SAID | issue #5022 | While the provider was asked for a venue order's refund and has not said what became of it, Host says that it is still being checked and offers no way to send or give back that money; as soon as the provider answers, that ends by itself
-- Which provider owes us that answer, or null. It was asked:
--   * to make the refund (once it named one, that refund is on its way);
--   * to call off one that waited for the guest too long (cancelStripeRefund);
--   * for a whole day, until the refund was stopped. The sweep goes on asking
--     (issue_5022_refund_ask_again).
-- A Paystack refund that waits for details nobody can send any more is known.
CREATE FUNCTION public.issue_5022_refund_checking(r public.source_refunds) RETURNS text
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT CASE WHEN r.source_type = 'venue_menu_order' AND r.settled_elsewhere_at IS NULL AND (
      (r.buyer_state = 'failed_retryable' AND r.provider_refund_id IS NULL AND r.last_error_code IS DISTINCT FROM 'source_refund_earlier_try_waiting')
      OR (r.buyer_state IN ('needs_attention', 'failed_retryable') AND r.last_error_code = 'refund_cancel_unanswered')
      OR (r.buyer_state = 'failed_terminal' AND r.last_error_code = 'refund_unanswered'))
    THEN r.provider END
$function$;

-- Every change of a Till card refund is written down where it happens, so no
-- path can miss it. The check's own row only gets a new time, which is what an
-- open Till listens to; if someone holds that row, they are changing it anyway.
CREATE FUNCTION public.issue_5022_till_refund_moved() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_till record;
  v_kind text;
  v_fee bigint;
  v_by jsonb := COALESCE(NULLIF(current_setting('mingla.issue_5022_refund_by', true), ''), '{}')::jsonb;
BEGIN
  -- What was sent: less than was refunded once part of it went back elsewhere. Any tip goes back last.
  SELECT r.id, r.method, LEAST(r.amount_minor, NEW.buyer_refund_requested_cents) AS amount_minor,
    GREATEST(NEW.buyer_refund_requested_cents - r.amount_minor, 0) AS tip_minor, p.sale_id, s.venue_id INTO v_till
  FROM public.venue_till_refunds r
  JOIN public.venue_till_payments p ON p.id = r.payment_id
  JOIN public.venue_till_sales s ON s.id = p.sale_id
  WHERE r.id = public.issue_5022_till_refund_of(NEW.id);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_kind := CASE
    WHEN NEW.buyer_state = 'failed_terminal' THEN 'failed'
    WHEN OLD.buyer_state = 'failed_terminal' AND NEW.buyer_state = 'processed' THEN 'paid_late'
    WHEN OLD.buyer_state = 'failed_terminal' AND NEW.buyer_state <> 'cancelled_no_refund_due' THEN 'retried' END;
  IF v_kind IS NOT NULL THEN
    -- While the fee has not gone back, a failure means the venue has not had it
    -- back either; the next step gives it back again.
    v_fee := CASE WHEN v_kind <> 'failed' THEN COALESCE((
        SELECT m.fee_minor FROM public.venue_till_refund_moves m
        WHERE m.refund_id = v_till.id AND m.kind = 'failed' ORDER BY m.seq DESC LIMIT 1), 0)
      WHEN NEW.fee_state = 'processed' THEN 0 ELSE NEW.fee_reversal_required_cents END;
    INSERT INTO public.venue_till_refund_moves (refund_id, kind, method, amount_minor, tip_minor, fee_minor, attempt_no,
      business_date, by_user_id, device_user_id, client_request_id)
    VALUES (v_till.id, v_kind, v_till.method, v_till.amount_minor, v_till.tip_minor, v_fee, GREATEST(NEW.active_buyer_attempt_no, 1),
      public.issue_4490_till_business_date(v_till.venue_id, now()),
      (v_by->>'by')::uuid, (v_by->>'device')::uuid, (v_by->>'request')::uuid);
  END IF;
  UPDATE public.venue_till_sales SET updated_at = now()
  WHERE id IN (SELECT s.id FROM public.venue_till_sales s WHERE s.id = v_till.sale_id FOR NO KEY UPDATE SKIP LOCKED);
  RETURN NULL;
END;
$function$;
CREATE TRIGGER issue_5022_till_refund_moved AFTER UPDATE OF buyer_state ON public.source_refunds
  FOR EACH ROW WHEN (public.issue_5022_is_till_refund_kind(NEW.refund_kind) AND OLD.buyer_state IS DISTINCT FROM NEW.buyer_state)
  EXECUTE FUNCTION public.issue_5022_till_refund_moved();

-- ── a refund that was reported as paid and came back ────────────────────────
CREATE FUNCTION public.issue_5022_refund_came_back(p_refund_id uuid) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
  v_adjustment uuid;
  v_release uuid;
  v_debt public.organiser_payout_debts%ROWTYPE;
  v_owed bigint;
BEGIN
  SELECT * INTO v FROM public.source_refunds WHERE id = p_refund_id FOR UPDATE;
  UPDATE public.venue_orders SET
    refunded_amount_cents = GREATEST(0, refunded_amount_cents - v.buyer_refund_requested_cents),
    payment_status = CASE WHEN refunded_amount_cents > v.buyer_refund_requested_cents THEN 'partial_refund' ELSE 'paid' END,
    fulfillment_status = CASE WHEN fulfillment_status = 'refunded' THEN 'delivered' ELSE fulfillment_status END,
    updated_at = now()
  WHERE id = v.subject_id AND money_path = 'mingla';
  SELECT a.payout_ledger_adjustment_id, a.payout_release_id INTO v_adjustment, v_release
  FROM public.source_refund_ledger_allocations a
  WHERE a.refund_id = v.id AND a.allocation_type = 'organizer_refund_liability' FOR UPDATE;
  PERFORM set_config('mingla.issue_5022_refund_came_back', v.id::text, true);
  UPDATE public.source_refund_ledger_allocations SET state = 'prepared', posted_at = NULL, provider_effect_reference = NULL
  WHERE refund_id = v.id AND state = 'posted' AND allocation_type IN ('buyer_refund', 'organizer_refund_liability');
  PERFORM set_config('mingla.issue_5022_refund_came_back', '', true);
  IF v_adjustment IS NULL THEN
    RETURN;
  END IF;
  -- The money had been paid out, so the venue was set to owe it. It does not.
  SELECT * INTO v_debt FROM public.organiser_payout_debts
  WHERE origin_release_id = v_release AND kind = 'post_release_refund' FOR UPDATE;
  IF FOUND THEN
    SELECT COALESCE(sum(j.amount_cents), 0) INTO v_owed
    FROM public.payout_ledger_adjustments j
    WHERE j.release_id = v_release AND j.kind = 'post_release_refund'
      AND NOT EXISTS (SELECT 1 FROM public.source_refund_ledger_allocations a
                      WHERE a.payout_ledger_adjustment_id = j.id AND a.state = 'prepared');
    v_owed := LEAST(v_owed, v_debt.principal_cents);
    UPDATE public.organiser_payout_debts SET
      principal_cents = GREATEST(v_owed, recovered_cents),
      status = CASE WHEN status = 'converted' THEN status WHEN recovered_cents >= v_owed THEN 'closed' ELSE 'open' END,
      closed_at = CASE WHEN status = 'converted' THEN closed_at WHEN recovered_cents >= v_owed THEN COALESCE(closed_at, now()) END,
      updated_at = now()
    WHERE id = v_debt.id;
    IF v_debt.recovered_cents > v_owed THEN
      -- Some of it was already taken from a payout: a person puts that right.
      UPDATE public.source_refunds SET
        ops_status = CASE WHEN ops_status = 'escalated' THEN ops_status ELSE 'needs_review' END,
        ops_note = 'Refund failed after ' || (v_debt.recovered_cents - v_owed) || ' was already taken from the venue''s payouts.'
      WHERE id = v.id;
    END IF;
  END IF;
  INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, amount_observed_cents, actor_type, safe_reason_code)
  VALUES (v.id, 'payout-adjusted-back:' || v.id || ':' || v.active_buyer_attempt_no, 'payout_adjusted', 'failed_terminal',
    v.organizer_refund_liability_cents, 'system', 'refund_failed_after_paid')
  ON CONFLICT (event_key) DO NOTHING;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_1221_enforce_allocation_monotonic()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'append_only'; END IF;
  -- #5022: a refund that was reported as paid and came back, or one whose
  -- share of Mingla's fee went down before it was posted.
  IF (OLD.state<>'prepared' OR NEW.state<>'posted')
     AND NOT (OLD.state='posted' AND NEW.state='prepared'
       AND current_setting('mingla.issue_5022_refund_came_back',true)=OLD.refund_id::text)
     AND NOT (OLD.state='prepared' AND NEW.state='prepared' AND OLD.allocation_type<>'buyer_refund'
       AND current_setting('mingla.issue_5022_refund_fee_fits',true)=OLD.refund_id::text)
     OR NEW.id<>OLD.id OR NEW.refund_id<>OLD.refund_id
     OR NEW.allocation_type<>OLD.allocation_type
     OR (NEW.amount_cents<>OLD.amount_cents AND (OLD.state<>'prepared' OR NEW.state<>'prepared'))
     OR NEW.currency<>OLD.currency
     OR NEW.provider<>OLD.provider OR NEW.idempotency_key<>OLD.idempotency_key
     OR NEW.created_at<>OLD.created_at THEN
    RAISE EXCEPTION 'immutable_allocation';
  END IF;
  RETURN NEW;
END $function$;

-- The two parts of what is written down for a refund follow its share of the fee.
CREATE FUNCTION public.issue_5022_refund_allocations_fit(r public.source_refunds) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  PERFORM set_config('mingla.issue_5022_refund_fee_fits', r.id::text, true);
  UPDATE public.source_refund_ledger_allocations a SET amount_cents = CASE a.allocation_type
    WHEN 'platform_application_fee_reversal' THEN r.platform_fee_absorption_cents ELSE r.organizer_refund_liability_cents END
  WHERE a.refund_id = r.id AND a.state = 'prepared' AND a.allocation_type <> 'buyer_refund';
  PERFORM set_config('mingla.issue_5022_refund_fee_fits', '', true);
  -- The whole refund had been Mingla's fee: the venue had no part in it.
  INSERT INTO public.source_refund_ledger_allocations (refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key)
  SELECT r.id, 'organizer_refund_liability', r.organizer_refund_liability_cents, r.currency, r.provider, 'prepared', 'source-refund-allocation:organizer:' || r.id
  WHERE r.organizer_refund_liability_cents > 0
  ON CONFLICT DO NOTHING;
END;
$function$;

-- MINGLA-INVARIANT: I-5022-FEE-NEVER-OVER-RETURNED | issue #5022 | What goes back of Mingla's fee on an order is never more than was taken, and each refund's share goes back at most once. A refund's share is settled in the step that records its guest as paid (or that it was given back another way), and nothing past the fee can be recorded as returned
-- A refund is given its share when it is asked for, but one that stopped may
-- pay the guest long after, when others have used that share. So the share is
-- settled when the guest is paid: what the refunds that paid, and the shares
-- that went back before, leave of the fee. One transaction at a time per order.
-- Once Stripe was asked for a share its amount stays: Stripe returns no more
-- than the fee either, and the runner compares.
CREATE FUNCTION public.issue_5022_refund_fee_fits() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_fee bigint;
  v_paid bigint;
  v_back bigint;
  v_kept bigint;
  v_cut bigint;
BEGIN
  SELECT COALESCE(o.mingla_fee_cents, 0)::bigint + COALESCE(o.platform_service_fee_cents, 0) INTO v_fee
  FROM public.venue_orders o WHERE o.id = NEW.source_id FOR UPDATE;
  SELECT COALESCE(sum(s.fee_reversal_required_cents) FILTER (WHERE s.fee_state = 'processed' OR s.buyer_state = 'processed' OR s.settled_elsewhere_at IS NOT NULL), 0),
    COALESCE(sum(s.fee_reversal_processed_cents) FILTER (WHERE s.fee_state = 'processed'), 0),
    -- With the venue from refunds that came back, and not counted yet in one that took their place.
    COALESCE(sum(s.fee_reversal_processed_cents) FILTER (WHERE s.fee_state = 'processed' AND s.buyer_state = 'failed_terminal'), 0)
      - COALESCE(sum(s.application_fee_already_reversed_cents) FILTER (WHERE s.buyer_state NOT IN ('failed_terminal', 'cancelled_no_refund_due') OR s.settled_elsewhere_at IS NOT NULL), 0)
  INTO v_paid, v_back, v_kept
  FROM public.source_refunds s WHERE s.source_type = NEW.source_type AND s.source_id = NEW.source_id AND s.id <> NEW.id;
  IF NEW.fee_state = 'processed' THEN
    IF OLD.fee_state <> 'processed' AND v_back + NEW.fee_reversal_processed_cents > v_fee THEN
      RAISE EXCEPTION 'application_fee_over_returned' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  v_cut := NEW.fee_reversal_required_cents - GREATEST(0, LEAST(NEW.fee_reversal_required_cents, v_fee - v_paid));
  IF v_cut = 0 OR (NEW.provider = 'stripe' AND EXISTS (
       SELECT 1 FROM public.source_refund_attempts a WHERE a.refund_id = NEW.id AND a.leg_type = 'application_fee_reversal')) THEN
    RETURN NEW;
  END IF;
  NEW.fee_reversal_required_cents := NEW.fee_reversal_required_cents - v_cut;
  NEW.platform_fee_absorption_cents := NEW.fee_reversal_required_cents;
  NEW.organizer_refund_liability_cents := NEW.buyer_refund_requested_cents - NEW.fee_reversal_required_cents;
  NEW.application_fee_already_reversed_cents := NEW.application_fee_already_reversed_cents
    + LEAST(v_cut, GREATEST(0, v_kept - NEW.application_fee_already_reversed_cents));
  IF NEW.fee_reversal_required_cents = 0 THEN
    NEW.fee_state := 'not_required';
    NEW.fee_leg_kind := 'not_required';
    IF NEW.settled_elsewhere_at IS NOT NULL THEN
      NEW.financial_state := 'reconciled';
    END IF;
  END IF;
  PERFORM public.issue_5022_refund_allocations_fit(NEW);
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_refund_allocations_fit(public.source_refunds), public.issue_5022_refund_fee_fits() FROM PUBLIC, anon, authenticated, service_role;
-- Runs before issue_5022_refund_fee_look (by name), which reads the share.
CREATE TRIGGER issue_5022_refund_fee_fits BEFORE UPDATE OF buyer_state, fee_state ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND ((NEW.fee_state = 'processed' AND OLD.fee_state <> 'processed')
    OR (NEW.buyer_state <> OLD.buyer_state AND (NEW.buyer_state = 'processed' OR NEW.settled_elsewhere_at IS NOT NULL))))
  EXECUTE FUNCTION public.issue_5022_refund_fee_fits();

CREATE OR REPLACE FUNCTION public.issue_1221_post_organizer_refund_liability(p_refund_id uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v public.source_refunds%ROWTYPE; v_release public.brand_payout_releases%ROWTYPE;
DECLARE v_allocation public.source_refund_ledger_allocations%ROWTYPE;
DECLARE v_adjustment_id uuid; v_debt public.organiser_payout_debts%ROWTYPE;
DECLARE v_debt_id uuid; v_liability integer; v_target integer; v_room integer;
BEGIN
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  SELECT * INTO v_allocation FROM public.source_refund_ledger_allocations
  WHERE refund_id=v.id AND allocation_type='organizer_refund_liability'
  FOR UPDATE;
  IF NOT FOUND OR v_allocation.state='posted' THEN
    RETURN v_allocation.payout_ledger_adjustment_id;
  END IF;
  SELECT r.* INTO v_release
  FROM public.payout_release_items i
  JOIN public.brand_payout_releases r ON r.id=i.release_id
  WHERE i.source_type=v.source_type AND i.source_id=v.source_id
  LIMIT 1 FOR UPDATE OF r;
  IF NOT FOUND OR v_release.status<>'released' THEN
    UPDATE public.source_refund_ledger_allocations SET
      state='posted',posted_at=COALESCE(posted_at,p_now)
    WHERE id=v_allocation.id;
    RETURN NULL;
  END IF;
  -- Serialize against every released row that shares the delivered-cash pool.
  PERFORM 1
  FROM public.brand_payout_releases r
  WHERE r.brand_id = v_release.brand_id
    AND r.currency = v_release.currency
    AND r.status = 'released'
    AND (
      v_release.event_id IS NULL
      OR r.event_id IS NOT DISTINCT FROM v_release.event_id
    )
  ORDER BY r.id
  FOR UPDATE;
  v_room:=public.organiser_refund_debt_room_cents(
    v_release.brand_id, v_release.currency, v_release.event_id, v_release.id
  );
  -- #5022: less the fee that the venue kept from a refund that came back.
  v_liability:=least(v.organizer_refund_liability_cents-v.application_fee_already_reversed_cents, v_room);
  IF v_liability<=0 THEN
    UPDATE public.source_refund_ledger_allocations SET
      state='posted',posted_at=COALESCE(posted_at,p_now),payout_release_id=v_release.id
    WHERE id=v_allocation.id;
    RETURN NULL;
  END IF;
  INSERT INTO public.payout_ledger_adjustments(
    release_id,brand_id,currency,kind,amount_cents,provider_ref,idempotency_key,created_at
  ) VALUES(
    v_release.id,v_release.brand_id,v_release.currency,'post_release_refund',
    v_liability,v.provider_refund_id,'source-refund-liability:'||v.id,p_now
  ) ON CONFLICT(idempotency_key) DO NOTHING
  RETURNING id INTO v_adjustment_id;
  IF v_adjustment_id IS NULL THEN
    SELECT id INTO v_adjustment_id FROM public.payout_ledger_adjustments
    WHERE idempotency_key='source-refund-liability:'||v.id;
  END IF;
  SELECT least(
    least(coalesce(sum(amount_cents),0), 2147483647::bigint)::integer,
    v_room
  ) INTO v_target
  FROM public.payout_ledger_adjustments
  WHERE release_id=v_release.id AND kind='post_release_refund'
    -- #5022: not what a refund that came back had added.
    AND NOT EXISTS (SELECT 1 FROM public.source_refund_ledger_allocations a
      WHERE a.payout_ledger_adjustment_id=payout_ledger_adjustments.id
        AND a.state='prepared' AND a.refund_id<>v.id);
  SELECT * INTO v_debt FROM public.organiser_payout_debts
  WHERE origin_release_id=v_release.id AND kind='post_release_refund'
  FOR UPDATE;
  IF NOT FOUND THEN
    v_debt_id:=public.convert_postponement_debt_to_permanent(
      v_release.id,'post_release_refund',v_target,p_now
    );
  ELSE
    v_debt_id:=v_debt.id;
    IF v_target>v_debt.principal_cents THEN
      UPDATE public.organiser_payout_debts SET
        principal_cents=v_target,
        status=CASE WHEN recovered_cents=v_target THEN 'closed' ELSE 'open' END,
        closed_at=CASE WHEN recovered_cents=v_target THEN p_now ELSE NULL END,
        updated_at=p_now
      WHERE id=v_debt.id;
    END IF;
  END IF;
  UPDATE public.source_refund_ledger_allocations SET
    state='posted',posted_at=COALESCE(posted_at,p_now),
    provider_effect_reference=COALESCE(provider_effect_reference,v.provider_refund_id),
    payout_release_id=v_release.id,payout_ledger_adjustment_id=v_adjustment_id
  WHERE id=v_allocation.id;
  INSERT INTO public.source_refund_events(
    refund_id,event_key,event_type,to_state,actor_type,safe_reason_code
  ) VALUES(
    v.id,'payout-adjusted:'||v.id,'payout_adjusted','processed','system',
    'post_release_organizer_liability'
  ) ON CONFLICT(event_key) DO NOTHING;
  RETURN v_adjustment_id;
END $function$;

CREATE OR REPLACE FUNCTION public.issue_1930_record_source_refund_provider_event_base(p_refund_id uuid, p_leg_type text, p_attempt_no integer, p_event_key text, p_provider_event_type text, p_provider_event_id text, p_next_state text, p_amount_observed_cents integer, p_provider_operation_id text DEFAULT NULL::text, p_safe_reason_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v public.source_refunds%ROWTYPE; v_old text; v_attempt uuid; v_expected integer;
DECLARE v_event_id bigint;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_leg_type NOT IN ('buyer_refund','application_fee_reversal')
     OR p_next_state NOT IN (
       'queued','provider_pending','needs_attention','processed',
       'failed_retryable','failed_terminal'
     ) OR p_attempt_no<1 OR p_amount_observed_cents<0 THEN
    RAISE EXCEPTION 'invalid_provider_event';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  SELECT id INTO v_attempt FROM public.source_refund_attempts
   WHERE refund_id=p_refund_id AND leg_type=p_leg_type AND attempt_no=p_attempt_no;
  IF v_attempt IS NULL THEN RAISE EXCEPTION 'attempt_not_found'; END IF;
  IF (p_leg_type='buyer_refund' AND p_attempt_no<>v.active_buyer_attempt_no)
     OR (p_leg_type='application_fee_reversal' AND p_attempt_no<>v.active_fee_attempt_no) THEN
    RAISE EXCEPTION 'stale_attempt';
  END IF;
  v_expected:=CASE WHEN p_leg_type='buyer_refund'
    THEN v.buyer_refund_requested_cents ELSE v.fee_reversal_required_cents END;
  IF p_next_state='processed' AND p_amount_observed_cents<>v_expected THEN
    RAISE EXCEPTION 'provider_amount_mismatch';
  END IF;
  v_old := CASE WHEN p_leg_type='buyer_refund' THEN v.buyer_state ELSE v.fee_state END;
  -- #5022: a venue order refund that was paid and came back is recorded.
  IF v_old='processed' AND p_next_state<>'processed' AND NOT (
    v.source_type='venue_menu_order' AND p_leg_type='buyer_refund' AND p_next_state='failed_terminal'
  ) THEN
    RETURN public.issue_1221_source_refund_summary(v);
  END IF;
  INSERT INTO public.source_refund_events(
    refund_id,attempt_id,leg_type,event_key,event_type,from_state,to_state,
    amount_observed_cents,provider_event_type,provider_event_id,safe_reason_code,actor_type,created_at
  ) VALUES (
    p_refund_id,v_attempt,p_leg_type,p_event_key,
    CASE WHEN p_next_state='processed' THEN 'processed'
         WHEN p_next_state='needs_attention' THEN 'needs_attention'
         WHEN p_next_state LIKE 'failed%' THEN 'failed' ELSE 'provider_pending' END,
    v_old,p_next_state,p_amount_observed_cents,p_provider_event_type,p_provider_event_id,
    p_safe_reason_code,'provider',
    -- #5022: an order's money is counted in the order it moved.
    CASE WHEN v.source_type='venue_menu_order' THEN clock_timestamp() ELSE now() END
  ) ON CONFLICT(event_key) DO NOTHING RETURNING id INTO v_event_id;
  IF v_event_id IS NULL THEN
    SELECT id INTO v_event_id FROM public.source_refund_events
      WHERE event_key=p_event_key;
    RETURN public.issue_1221_source_refund_summary(v)
      ||jsonb_build_object('source_refund_event_id',v_event_id);
  END IF;
  IF v_old='processed' AND p_next_state='failed_terminal' THEN
    PERFORM public.issue_5022_refund_came_back(p_refund_id);
  END IF;
  UPDATE public.source_refund_attempts SET
    provider_operation_id=COALESCE(provider_operation_id,p_provider_operation_id),
    provider_status=p_next_state,
    first_submitted_at=COALESCE(first_submitted_at,now()),
    last_submitted_at=now(),
    reconcile_count=reconcile_count+1,
    terminal_observed_at=CASE WHEN p_next_state IN ('processed','failed_terminal')
      THEN COALESCE(terminal_observed_at,now()) ELSE terminal_observed_at END,
    last_error_code=CASE WHEN p_next_state LIKE 'failed%' OR p_next_state='needs_attention'
      THEN p_safe_reason_code ELSE NULL END,
    updated_at=now()
  WHERE id=v_attempt;
  IF p_leg_type='buyer_refund' THEN
    UPDATE public.source_refunds SET
      buyer_state=p_next_state,
      buyer_refund_processed_cents=CASE WHEN p_next_state='processed' THEN buyer_refund_requested_cents
        WHEN p_next_state='failed_terminal' THEN 0 ELSE buyer_refund_processed_cents END,
      provider_refund_id=COALESCE(provider_refund_id,p_provider_operation_id),
      provider_status=p_next_state,provider_state_at=now(),
      last_error_code=CASE WHEN p_next_state LIKE 'failed%' OR p_next_state='needs_attention'
        THEN p_safe_reason_code ELSE NULL END,
      attention_generation=CASE
        WHEN p_next_state='needs_attention'
          THEN attention_generation+1 ELSE attention_generation END,
      attention_action_type=CASE
        WHEN p_next_state='needs_attention' AND provider='paystack'
          THEN 'paystack_customer_details' ELSE attention_action_type END,
      attention_expires_at=CASE
        WHEN p_next_state='needs_attention' THEN now()+interval '72 hours'
        ELSE attention_expires_at END,
      attention_message_code=CASE
        WHEN p_next_state='needs_attention' THEN 'refund_bank_details_required'
        ELSE attention_message_code END,
      attention_completed_at=CASE
        WHEN p_next_state='processed' THEN COALESCE(attention_completed_at,now())
        WHEN p_next_state='needs_attention' THEN NULL
        ELSE attention_completed_at END,
      attention_token_hash=NULL,
      attention_token_key_id=NULL,
      attention_submission_claim_id=NULL,
      attention_submission_claimed_at=NULL,
      attention_submission_claim_expires_at=NULL,
      attention_submission_claim_renewed_at=NULL,
      processed_at=CASE WHEN p_next_state='processed' THEN COALESCE(processed_at,now())
        WHEN p_next_state='failed_terminal' THEN NULL ELSE processed_at END,
      financial_state=CASE WHEN p_next_state='failed_terminal' THEN 'failed_terminal' ELSE financial_state END,
      updated_at=now() WHERE id=p_refund_id RETURNING * INTO v;
  ELSE
    UPDATE public.source_refunds SET
      fee_state=p_next_state,
      fee_reversal_processed_cents=CASE WHEN p_next_state='processed' THEN fee_reversal_required_cents ELSE fee_reversal_processed_cents END,
      stripe_application_fee_refund_id=COALESCE(stripe_application_fee_refund_id,p_provider_operation_id),
      last_error_code=CASE WHEN p_next_state LIKE 'failed%' OR p_next_state='needs_attention'
        THEN p_safe_reason_code ELSE NULL END,
      updated_at=now() WHERE id=p_refund_id RETURNING * INTO v;
  END IF;
  IF p_leg_type='buyer_refund' AND p_next_state='processed' THEN
    UPDATE public.source_refund_ledger_allocations
      SET state='posted',posted_at=COALESCE(posted_at,now()),
        provider_effect_reference=COALESCE(provider_effect_reference,p_provider_operation_id)
    WHERE refund_id=v.id AND allocation_type='buyer_refund' AND state='prepared';
    PERFORM public.issue_1221_post_organizer_refund_liability(v.id,now());
    -- ===================================================================
    -- Issue #1846 C-1 — THE SUBJECT WRITE-BACK, ROUTED EXPLICITLY.
    --
    -- WHAT WAS BROKEN: this dispatch was `IF venue_reservation ... ELSE
    -- event_rsvp_contributions`, so EVERY other source_type fell into the
    -- rsvp branch and updated `event_rsvp_contributions WHERE id =
    -- <some other table's pk>` — zero rows, no error, no log. For
    -- `venue_menu_order` that meant a fully-processed refund left
    -- `venue_orders.refunded_amount_cents` at 0 and `payment_status` at
    -- 'paid' FOREVER: the amount guard in pg_venue_order_mint_refund became
    -- dead code, every refunded order read as paid on the staff queue,
    -- organiser liability double-counted in the ledger, and the unreconciled
    -- row blocked that order's payout release permanently.
    --
    -- Now every known source_type is named, and an UNKNOWN one is LOUD
    -- rather than silently writing the wrong table. A silent mis-route is
    -- what made this survive review twice.
    -- ===================================================================
    IF v.source_type='venue_reservation' THEN
      UPDATE public.reservations SET payment_status='refunded',updated_at=now()
      WHERE id=v.subject_id AND payment_status<>'refunded';
    ELSIF v.source_type='rsvp_contribution' THEN
      UPDATE public.event_rsvp_contributions
      SET refunded_amount_cents=LEAST(
            buyer_total_cents,refunded_amount_cents+v.buyer_refund_requested_cents
          ),
          status=CASE
            WHEN refunded_amount_cents+v.buyer_refund_requested_cents>=buyer_total_cents
              THEN 'refunded' ELSE 'partially_refunded' END,
          refund_reason=v.reason,updated_at=now()
      WHERE id=v.subject_id;
    ELSIF v.source_type='venue_menu_order' THEN
      -- The three SET expressions all read the PRE-UPDATE row, so
      -- `refunded_amount_cents + requested` means the same thing in each —
      -- the same shape the rsvp branch above has always used.
      --
      -- `money_path='mingla'` is in the predicate because P-3 CHECK 4 forbids
      -- a venue-collected order from carrying ANY refunded amount. Such an
      -- order can never have a source_refunds row (the mint refuses it), but
      -- if one ever appeared, writing here would raise a check violation and
      -- abort the provider event mid-transaction — losing the refund's own
      -- state as well. Fail quiet on the impossible row, loud on the unknown
      -- type.
      UPDATE public.venue_orders
      SET refunded_amount_cents=LEAST(
            total_cents,refunded_amount_cents+v.buyer_refund_requested_cents
          ),
          payment_status=CASE
            WHEN refunded_amount_cents+v.buyer_refund_requested_cents>=total_cents
              THEN 'refunded' ELSE 'partial_refund' END,
          -- A fully-refunded order that still reads "Delivered" on the queue
          -- is the same class of lie as one that still reads "paid". Only the
          -- refund rail may make the `delivered -> refunded` move that P-26's
          -- map reserves for it, and this IS the refund rail. Every other
          -- fulfillment state is left exactly as it is: a guest-cancelled
          -- order stays `cancelled` (terminal), and a live ticket is not
          -- yanked off the pass by a money event.
          fulfillment_status=CASE
            WHEN fulfillment_status='delivered'
             AND refunded_amount_cents+v.buyer_refund_requested_cents>=total_cents
              THEN 'refunded' ELSE fulfillment_status END,
          updated_at=now()
      WHERE id=v.subject_id AND money_path='mingla';
    ELSE
      -- No subject write-back exists for this source_type. Today that is
      -- `stay_reservation`, which reached the rsvp branch before this change
      -- and updated zero rows there — so behaviour is UNCHANGED, but it is
      -- now an explicit, logged no-op instead of a wrong-table write nobody
      -- could see. Registered for #1767's orchestrator rather than fixed
      -- here: a stay write-back needs its own contract, not a drive-by.
      RAISE LOG 'record_source_refund_provider_event: no subject write-back for source_type % (refund %)',
        v.source_type, v.id;
    END IF;
  END IF;
  IF p_leg_type='application_fee_reversal' AND p_next_state='processed' THEN
    UPDATE public.source_refund_ledger_allocations
      SET state='posted',posted_at=COALESCE(posted_at,now()),
        provider_effect_reference=COALESCE(provider_effect_reference,p_provider_operation_id)
    WHERE refund_id=v.id
      AND allocation_type='platform_application_fee_reversal' AND state='prepared';
  END IF;
  UPDATE public.source_refunds SET financial_state=CASE
    WHEN (buyer_state='processed' OR settled_elsewhere_at IS NOT NULL)
      AND fee_state IN ('processed','not_required') THEN 'reconciled'
    WHEN buyer_state='failed_terminal' OR fee_state='failed_terminal' THEN 'failed_terminal'
    WHEN buyer_state='needs_attention' OR fee_state='needs_attention' THEN 'needs_attention'
    ELSE 'pending' END, lease_owner=NULL,leased_at=NULL
  WHERE id=p_refund_id RETURNING * INTO v;
  RETURN public.issue_1221_source_refund_summary(v)
    ||jsonb_build_object(
      'source_refund_event_id',v_event_id,
      'attention_generation',v.attention_generation
    );
END $function$;

CREATE OR REPLACE FUNCTION public.record_source_refund_provider_event(p_refund_id uuid, p_leg_type text, p_attempt_no integer, p_event_key text, p_provider_event_type text, p_provider_event_id text, p_next_state text, p_amount_observed_cents integer, p_provider_operation_id text DEFAULT NULL::text, p_safe_reason_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_refund public.source_refunds%ROWTYPE; v_result jsonb;
DECLARE v_attempt integer:=p_attempt_no; v_other boolean; v_confirmed boolean;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  SELECT * INTO v_refund FROM public.source_refunds WHERE id=p_refund_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  -- I-5022-REFUND-NEWS-IN-ANY-ORDER (#5022): news about a venue order's refund
  -- may come twice, late, or about an earlier try.
  IF v_refund.source_type='venue_menu_order' AND p_leg_type='buyer_refund' THEN
    SELECT * INTO v_refund FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
    SELECT public.issue_1221_source_refund_summary(v_refund)
        ||jsonb_build_object('source_refund_event_id',e.id,'replayed',true) INTO v_result
      FROM public.source_refund_events e WHERE e.event_key=p_event_key;
    IF FOUND THEN RETURN v_result; END IF;
    -- The provider's own id says which try this is about.
    SELECT a.attempt_no INTO v_attempt FROM public.source_refund_attempts a
      WHERE a.refund_id=p_refund_id AND a.leg_type='buyer_refund'
        AND a.provider_operation_id=p_provider_operation_id;
    v_attempt:=COALESCE(v_attempt,p_attempt_no);
    v_confirmed:=COALESCE(p_safe_reason_code,'')='provider_status_confirmed';
    -- A refund the provider made that is not the one this try is waiting for.
    v_other:=v_attempt<>v_refund.active_buyer_attempt_no OR EXISTS (
      SELECT 1 FROM public.source_refund_attempts a
      WHERE a.refund_id=p_refund_id AND a.leg_type='buyer_refund' AND a.attempt_no=v_attempt
        AND p_provider_operation_id IS NOT NULL AND a.provider_operation_id<>p_provider_operation_id);
    IF v_refund.settled_elsewhere_at IS NOT NULL OR v_other THEN
      IF p_next_state<>'processed' AND NOT (v_confirmed AND v_refund.settled_elsewhere_at IS NULL
           AND v_refund.buyer_state='failed_terminal' AND v_attempt<v_refund.active_buyer_attempt_no
           AND p_next_state IN ('provider_pending','needs_attention')) THEN
        RETURN public.issue_1221_source_refund_summary(v_refund)||jsonb_build_object('ignored',true);
      END IF;
      IF v_refund.settled_elsewhere_at IS NULL AND v_attempt<v_refund.active_buyer_attempt_no
         AND v_refund.buyer_state<>'processed' AND EXISTS (
           SELECT 1 FROM public.source_refund_attempts a WHERE a.refund_id=p_refund_id
             AND a.leg_type='buyer_refund' AND a.attempt_no=v_attempt)
         AND (v_refund.buyer_state='failed_terminal' OR NOT EXISTS (
           SELECT 1 FROM public.source_refund_attempts a WHERE a.refund_id=p_refund_id
             AND a.leg_type='buyer_refund' AND a.attempt_no=v_refund.active_buyer_attempt_no)) THEN
        -- The earlier try paid the guest after all (or still can), and no later one can: that
        -- try is the refund, and nothing more is sent.
        UPDATE public.source_refunds SET active_buyer_attempt_no=v_attempt,provider_refund_id=NULL,
          updated_at=now() WHERE id=p_refund_id;
      ELSE
        -- The guest may have been paid twice. A person looks at it.
        INSERT INTO public.source_refund_events(
          refund_id,leg_type,event_key,event_type,from_state,to_state,amount_observed_cents,
          provider_event_type,provider_event_id,safe_reason_code,actor_type
        ) VALUES(
          p_refund_id,p_leg_type,p_event_key,'ops_escalated',v_refund.buyer_state,'processed',
          p_amount_observed_cents,p_provider_event_type,p_provider_event_id,
          CASE WHEN v_refund.settled_elsewhere_at IS NULL THEN 'refund_paid_by_two_tries'
            ELSE 'refund_paid_after_given_back' END,'provider'
        );
        UPDATE public.source_refunds SET ops_status='needs_review',
          ops_note=CASE WHEN settled_elsewhere_at IS NULL
            THEN 'The provider reports two refunds as paid. Check whether the guest was paid twice.'
            ELSE 'The card refund was paid after the venue had already given the money back another way.' END,
          updated_at=now()
        WHERE id=p_refund_id RETURNING * INTO v_refund;
        IF v_refund.settled_elsewhere_at IS NOT NULL THEN
          INSERT INTO public.venue_till_refund_moves(
            refund_id,kind,method,amount_minor,tip_minor,attempt_no,business_date,source_refund_id
          )
          SELECT r.id,'paid_after',r.method,r.amount_minor,r.tip_minor,GREATEST(v_attempt,1),
            public.issue_4490_till_business_date(v_refund.venue_id,now()),p_refund_id
          FROM public.venue_till_refunds r WHERE r.id=public.issue_5022_till_refund_of(p_refund_id)
          ON CONFLICT DO NOTHING;
        END IF;
        RETURN public.issue_1221_source_refund_summary(v_refund)||jsonb_build_object('review',true);
      END IF;
    ELSIF v_refund.buyer_state='failed_terminal' AND NOT v_confirmed
          AND p_next_state NOT IN ('processed','failed_terminal') THEN
      RETURN public.issue_1221_source_refund_summary(v_refund)||jsonb_build_object('ignored',true);
    END IF;
  END IF;
  v_result:=public.issue_1930_record_source_refund_provider_event_base(
    p_refund_id,p_leg_type,v_attempt,p_event_key,p_provider_event_type,
    p_provider_event_id,p_next_state,p_amount_observed_cents,
    p_provider_operation_id,p_safe_reason_code);
  IF v_refund.source_type='ticket_checkout_session'
     AND p_leg_type='buyer_refund' AND p_next_state='processed' THEN
    UPDATE public.ticket_checkout_sessions SET reversal_state='paid_reversed',
      reversed_at=COALESCE(reversed_at,now()),updated_at=now()
    WHERE id=v_refund.subject_id AND reversal_state IN ('paid_reversal_pending','failed_terminal')
      AND order_id IS NULL;
    UPDATE public.ticket_checkout_provider_attempts SET state='paid_reversed',
      reversed_at=COALESCE(reversed_at,now()),updated_at=now()
    WHERE checkout_session_id=v_refund.subject_id AND state IN ('paid_reversal_pending','terminal_failed');
  ELSIF v_refund.source_type='ticket_checkout_session'
     AND p_leg_type='buyer_refund' AND p_next_state='failed_terminal' THEN
    UPDATE public.ticket_checkout_sessions SET reversal_state='failed_terminal',updated_at=now()
    WHERE id=v_refund.subject_id AND order_id IS NULL;
    UPDATE public.ticket_checkout_provider_attempts SET state='terminal_failed',updated_at=now()
    WHERE checkout_session_id=v_refund.subject_id AND state='paid_reversal_pending';
  ELSIF v_refund.source_type='rsvp_contribution'
     AND p_leg_type='buyer_refund' AND p_next_state='processed' THEN
    UPDATE public.event_rsvp_contributions SET reversal_state='paid_reversed',
      provider_attempt_state='paid_reversed',updated_at=now()
    WHERE id=v_refund.subject_id AND reversal_state IN ('paid_reversal_pending','failed_terminal');
  ELSIF v_refund.source_type='rsvp_contribution'
     AND p_leg_type='buyer_refund' AND p_next_state='failed_terminal' THEN
    UPDATE public.event_rsvp_contributions SET reversal_state='failed_terminal',
      provider_attempt_state='terminal_failed',updated_at=now()
    WHERE id=v_refund.subject_id;
  END IF;
  RETURN v_result;
END $function$;

CREATE OR REPLACE FUNCTION public.ensure_source_refund_attempt(p_refund_id uuid, p_leg_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v public.source_refunds%ROWTYPE; v_attempt_no integer; v_amount integer;
DECLARE v_key text; v_note text; v_state text;
DECLARE v_attempt public.source_refund_attempts%ROWTYPE; v_new integer;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_leg_type NOT IN ('buyer_refund','application_fee_reversal') THEN
    RAISE EXCEPTION 'invalid_leg';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  v_state:=CASE WHEN p_leg_type='buyer_refund' THEN v.buyer_state ELSE v.fee_state END;
  IF v_state IN ('processed','not_required','failed_terminal',
                 -- #5022: a leg that was called off is never sent.
                 'cancelled_no_refund_due','cancelled_no_reversal_due') THEN
    RAISE EXCEPTION 'attempt_not_allowed';
  END IF;
  v_attempt_no:=CASE WHEN p_leg_type='buyer_refund'
    THEN greatest(1,v.active_buyer_attempt_no)
    ELSE greatest(1,v.active_fee_attempt_no) END;
  v_amount:=CASE WHEN p_leg_type='buyer_refund'
    THEN v.buyer_refund_requested_cents ELSE v.fee_reversal_required_cents END;
  v_key:=CASE WHEN p_leg_type='buyer_refund'
    THEN 'source_refund_buyer:'||v.id||':'||v_attempt_no
    ELSE 'source_refund_fee:'||v.id||':'||v_attempt_no END;
  v_note:=CASE WHEN v.provider='paystack' AND p_leg_type='buyer_refund'
    THEN 'mingla_source_refund:'||v.id||':'||v_attempt_no ELSE NULL END;
  INSERT INTO public.source_refund_attempts(
    refund_id,leg_type,attempt_no,provider,provider_idempotency_key,
    merchant_note,requested_amount_cents,currency
  ) VALUES(v.id,p_leg_type,v_attempt_no,v.provider,v_key,v_note,v_amount,v.currency)
  ON CONFLICT(refund_id,leg_type,attempt_no) DO NOTHING;
  GET DIAGNOSTICS v_new=ROW_COUNT;
  SELECT * INTO STRICT v_attempt FROM public.source_refund_attempts
  WHERE refund_id=v.id AND leg_type=p_leg_type AND attempt_no=v_attempt_no
  FOR UPDATE;
  UPDATE public.source_refunds SET
    active_buyer_attempt_no=CASE WHEN p_leg_type='buyer_refund'
      THEN greatest(active_buyer_attempt_no,v_attempt.attempt_no) ELSE active_buyer_attempt_no END,
    active_fee_attempt_no=CASE WHEN p_leg_type='application_fee_reversal'
      THEN greatest(active_fee_attempt_no,v_attempt.attempt_no) ELSE active_fee_attempt_no END,
    updated_at=now()
  WHERE id=v.id;
  RETURN jsonb_build_object(
    'attempt_no',v_attempt.attempt_no,
    'idempotency_key',v_attempt.provider_idempotency_key,
    'merchant_note',v_attempt.merchant_note,
    'provider_operation_id',v_attempt.provider_operation_id,
    -- #5022: false when an earlier run may already have sent it.
    'first_run',v_new=1,
    -- #5022: a new try, or the rest of refunds that failed: is it still owed (issue_5022_refund_still_due)?
    'ask_first',v.source_type='venue_menu_order' AND p_leg_type='buyer_refund' AND v_attempt.provider_operation_id IS NULL
      AND (v_attempt_no>1 OR EXISTS (SELECT 1 FROM public.source_refund_events e WHERE e.event_key='order-refund-rest:'||v.id)),
    -- #5022: Stripe takes no more refunds of this payment: nothing new is sent (issue_5022_card_refunds_closed).
    'card_closed',v.source_type='venue_menu_order' AND p_leg_type='buyer_refund' AND public.issue_5022_card_refunds_closed(v.source_id),
    'reconcile_only',v_attempt.request_fingerprint LIKE 'legacy_paystack_attempt:%'
  );
END $function$;

CREATE OR REPLACE FUNCTION public.schedule_source_refund_retry(p_refund_id uuid, p_safe_reason_code text, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v public.source_refunds%ROWTYPE; v_attempts integer;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_safe_reason_code IS NULL OR p_safe_reason_code !~ '^[a-z0-9_]{3,80}$' THEN
    RAISE EXCEPTION 'invalid_reason_code';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  IF v.buyer_state='failed_terminal' OR v.fee_state='failed_terminal' THEN
    UPDATE public.source_refunds SET lease_owner=NULL,leased_at=NULL
    WHERE id=v.id RETURNING * INTO v;
    RETURN public.issue_1221_source_refund_summary(v);
  END IF;
  SELECT count(*)::integer INTO v_attempts
  FROM public.source_refund_attempts WHERE refund_id=v.id;
  UPDATE public.source_refunds SET
    buyer_state=CASE WHEN buyer_state IN ('queued','provider_pending')
      THEN 'failed_retryable' ELSE buyer_state END,
    fee_state=CASE WHEN fee_state IN ('queued','provider_pending')
      THEN 'failed_retryable' ELSE fee_state END,
    financial_state=CASE
      WHEN (buyer_state='processed' OR settled_elsewhere_at IS NOT NULL)
        AND fee_state IN ('processed','not_required') THEN 'reconciled'
      ELSE 'pending' END,
    last_error_code=p_safe_reason_code,
    next_retry_at=p_now+make_interval(secs=>least(3600,30*(2^least(v_attempts,7))::integer)),
    -- #5022: a Till refund that cannot be sent for a day is looked at by a person.
    ops_status=CASE WHEN public.issue_5022_is_till_refund_kind(refund_kind) AND ops_status='none'
      AND requested_at<p_now-interval '24 hours' THEN 'needs_review' ELSE ops_status END,
    lease_owner=NULL,leased_at=NULL,updated_at=p_now
  WHERE id=v.id RETURNING * INTO v;
  INSERT INTO public.source_refund_events(
    refund_id,event_key,event_type,to_state,actor_type,safe_reason_code
  ) VALUES(
    v.id,'retry-scheduled:'||v.id||':'||extract(epoch from p_now)::bigint,
    'retry_scheduled','failed_retryable','system',p_safe_reason_code
  ) ON CONFLICT(event_key) DO NOTHING;
  RETURN public.issue_1221_source_refund_summary(v);
END $function$;

-- A stopped refund goes back in the queue: the Till's Try the card again and
-- Admin's Retry are this one step.
CREATE FUNCTION public.issue_5022_refund_retryable(r public.source_refunds) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  -- A part of it stopped, or Mingla's fee could not be checked and nothing was sent.
  SELECT (r.settled_elsewhere_at IS NULL OR r.fee_state = 'failed_terminal')
    AND (r.buyer_state = 'failed_terminal' OR r.fee_state = 'failed_terminal'
      OR (r.fee_state = 'needs_attention' AND r.buyer_state = 'queued'))
$function$;
CREATE FUNCTION public.issue_5022_refund_requeue(p_refund_id uuid, p_note text) RETURNS public.source_refunds
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
  v_left bigint;
BEGIN
  SELECT * INTO v FROM public.source_refunds WHERE id = p_refund_id FOR UPDATE;
  IF v.settled_elsewhere_at IS NOT NULL AND v.fee_state <> 'failed_terminal' THEN
    RAISE EXCEPTION 'till_refund_already_sorted' USING ERRCODE = 'PT409';
  END IF;
  IF NOT public.issue_5022_refund_retryable(v) THEN
    RAISE EXCEPTION 'retry_not_allowed';
  END IF;
  IF v.source_type = 'venue_menu_order' AND v.buyer_state = 'failed_terminal' THEN
    -- Never more than the guest paid, whatever was refunded since.
    PERFORM 1 FROM public.venue_orders o WHERE o.id = v.source_id FOR UPDATE;
    SELECT o.total_cents - COALESCE((
      SELECT sum(sr.buyer_refund_requested_cents) FROM public.source_refunds sr
      WHERE sr.source_type = v.source_type AND sr.source_id = v.source_id AND sr.id <> v.id
        AND (sr.buyer_state NOT IN ('failed_terminal', 'cancelled_no_refund_due') OR sr.settled_elsewhere_at IS NOT NULL)), 0)
      INTO v_left
    FROM public.venue_orders o WHERE o.id = v.source_id;
    IF v.buyer_refund_requested_cents > v_left THEN
      RAISE EXCEPTION 'refund_over_paid' USING ERRCODE = 'PT409';
    END IF;
  END IF;
  UPDATE public.source_refunds SET
    -- A try's number is used once: the provider would answer a second one with the first one's result.
    active_buyer_attempt_no = CASE WHEN buyer_state = 'failed_terminal' THEN 1 + GREATEST(active_buyer_attempt_no, (
      SELECT max(a.attempt_no) FROM public.source_refund_attempts a WHERE a.refund_id = v.id AND a.leg_type = 'buyer_refund')) ELSE active_buyer_attempt_no END,
    active_fee_attempt_no = active_fee_attempt_no + CASE WHEN fee_state = 'failed_terminal' THEN 1 ELSE 0 END,
    provider_refund_id = CASE WHEN buyer_state = 'failed_terminal' THEN NULL ELSE provider_refund_id END,
    buyer_state = CASE WHEN buyer_state = 'failed_terminal' THEN 'queued' ELSE buyer_state END,
    fee_state = CASE WHEN fee_state = 'failed_terminal' THEN 'queued' ELSE fee_state END,
    financial_state = CASE WHEN financial_state = 'needs_attention' THEN financial_state ELSE 'pending' END, next_retry_at = now(), ops_note = p_note, updated_at = now()
  WHERE id = v.id RETURNING * INTO v;
  RETURN v;
END;
$function$;

-- What a person has to settle about a refund is one of two things: the guest's
-- money, or Mingla's fee on it. These two say which.
-- MINGLA-INVARIANT: I-5022-FEE-REVIEW-IS-NOT-THE-GUESTS | issue #5022 | Settling a question about Mingla's fee never changes what the guest is owed, never closes the guest's refund and never takes away a way to pay it. "Given back another way" is an act of its own, refused while the fee question is open
CREATE FUNCTION public.issue_5022_refund_fee_question(r public.source_refunds) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT r.source_type = 'venue_menu_order' AND COALESCE((
    SELECT CASE
      WHEN e.safe_reason_code IN ('application_fee_settled_by_ops', 'application_fee_matches') THEN false
      -- The provider never said; over once it does, or once the refund is sent again.
      WHEN e.safe_reason_code = 'application_fee_unanswered' THEN r.buyer_state = 'failed_terminal' AND r.fee_state NOT IN ('processed', 'not_required')
        AND NOT EXISTS (SELECT 1 FROM public.source_refund_events f WHERE f.refund_id = r.id AND f.id > e.id AND f.leg_type = 'buyer_refund'
          AND f.to_state = 'failed_terminal' AND f.from_state IS DISTINCT FROM 'failed_terminal')
      -- It asks for none of the fee, and what the provider returned is not what is written down.
      WHEN e.to_state IS NULL THEN r.fee_state = 'not_required'
      ELSE r.fee_state = e.to_state END
    FROM public.source_refund_events e
    WHERE e.refund_id = r.id AND (e.safe_reason_code IN ('application_fee_settled_by_ops', 'application_fee_matches', 'application_fee_unanswered', 'application_fee_returned_differs')
      OR (e.leg_type = 'application_fee_reversal' AND e.to_state IN ('failed_terminal', 'needs_attention')))
    ORDER BY e.id DESC LIMIT 1), false)
$function$;
-- How the guest's part was settled since it last failed: refund_sorted_by_ops
-- (Admin), refund_replaced (paid another way), or null.
CREATE FUNCTION public.issue_5022_refund_guest_settled(p_refund_id uuid) RETURNS text
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT NULLIF((SELECT e.safe_reason_code FROM public.source_refund_events e
    WHERE e.refund_id = p_refund_id AND e.safe_reason_code IN ('refund_sorted_by_ops', 'refund_replaced', 'refund_reopened')
      AND e.id > COALESCE((SELECT max(f.id) FROM public.source_refund_events f WHERE f.refund_id = p_refund_id AND f.leg_type = 'buyer_refund'
        AND f.to_state = 'failed_terminal' AND f.from_state IS DISTINCT FROM 'failed_terminal'), 0)
    ORDER BY e.id DESC LIMIT 1), 'refund_reopened')
$function$;
-- The fee question is over. The refund leaves the review list only when nothing
-- else about it needs a person: the guest's own refund, one that may have been
-- paid twice, a payout that has to be put right.
CREATE FUNCTION public.issue_5022_refund_fee_closed(p_refund_id uuid, p_note text) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
BEGIN
  UPDATE public.source_refunds r SET
    ops_status = CASE WHEN COALESCE(r.ops_note, '') LIKE 'Refund failed after %'
        OR (r.buyer_state = 'failed_terminal' AND public.issue_5022_refund_guest_settled(r.id) IS NULL)
        OR EXISTS (SELECT 1 FROM public.source_refund_events e
          WHERE e.refund_id = r.id AND e.safe_reason_code IN ('refund_paid_by_two_tries', 'refund_paid_after_given_back')
            AND e.id > COALESCE((SELECT max(x.id) FROM public.source_refund_events x WHERE x.refund_id = r.id AND x.safe_reason_code = 'refund_sorted_by_ops'), 0))
      THEN 'needs_review' ELSE 'resolved' END,
    ops_note = CASE WHEN p_note IS NULL OR r.ops_note LIKE 'Refund failed after %' THEN r.ops_note ELSE p_note END, updated_at = now()
  WHERE r.id = p_refund_id RETURNING r.* INTO v;
  IF v.buyer_state = 'failed_terminal' AND NOT public.issue_5022_is_till_refund_kind(v.refund_kind) THEN
    PERFORM public.issue_5022_order_refund_store(v.source_id);
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_refund_fee_question(public.source_refunds), public.issue_5022_refund_guest_settled(uuid),
  public.issue_5022_refund_fee_closed(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_request_source_refund_action(p_refund_id uuid, p_action text, p_reason text, p_actor_user_id uuid, p_actor_email text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v public.source_refunds%ROWTYPE; v_before jsonb; v_after jsonb; v_gone bigint; v_less public.source_refunds%ROWTYPE;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_action NOT IN ('reconcile_provider','retry_terminal','escalate','settle_fee','resolve_ops') THEN
    RAISE EXCEPTION 'invalid_action';
  END IF;
  IF char_length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  v_before := public.issue_1221_source_refund_summary(v);
  IF p_action='retry_terminal' THEN
    v := public.issue_5022_refund_requeue(v.id,p_reason);
  ELSIF p_action='reconcile_provider' THEN
    UPDATE public.source_refunds SET next_retry_at=now(),ops_note=p_reason,updated_at=now()
    WHERE id=v.id RETURNING * INTO v;
  ELSIF p_action='escalate' THEN
    -- Escalating what Admin had sorted opens the guest's refund again; escalating the fee question does not.
    IF v.source_type='venue_menu_order' AND public.issue_5022_refund_sorted_by_ops(v) AND NOT public.issue_5022_refund_fee_question(v) THEN
      INSERT INTO public.source_refund_events(refund_id,event_key,event_type,actor_type,safe_reason_code,created_at)
      VALUES(v.id,'ops-reopened:'||v.id||':'||gen_random_uuid(),'ops_escalated','operator','refund_reopened',clock_timestamp());
    END IF;
    UPDATE public.source_refunds SET ops_status='escalated',ops_note=p_reason,updated_at=now()
    WHERE id=v.id RETURNING * INTO v;
  ELSIF p_action='settle_fee' OR public.issue_5022_refund_fee_question(v) THEN
    IF p_action='resolve_ops' AND v.buyer_state='failed_terminal' AND public.issue_5022_refund_guest_settled(v.id) IS NULL THEN
      RAISE EXCEPTION 'fee_question_open' USING ERRCODE='PT409';
    END IF;
    -- Pressed twice, or answered in the meantime: nothing is left to settle.
    IF public.issue_5022_refund_fee_question(v) THEN
      INSERT INTO public.source_refund_events(refund_id,leg_type,event_key,event_type,actor_type,safe_reason_code,created_at)
      VALUES(v.id,'application_fee_reversal','fee-settled:'||v.id||':'||gen_random_uuid(),'ops_resolved','operator','application_fee_settled_by_ops',clock_timestamp());
      PERFORM public.issue_5022_refund_fee_closed(v.id,p_reason);
      PERFORM public.issue_5022_refund_fee_known(v.id);
      SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id;
    END IF;
  ELSE
    IF v.source_type='venue_menu_order' THEN
      PERFORM 1 FROM public.venue_orders o WHERE o.id=v.source_id FOR UPDATE;
      v_gone := public.issue_5022_order_refund_owed(v.source_id);
    END IF;
    -- Pressed twice, it was sorted the first time: what the guest had then counts.
    IF v.source_type<>'venue_menu_order' OR NOT public.issue_5022_refund_sorted_by_ops(v) THEN
      INSERT INTO public.source_refund_events(refund_id,event_key,event_type,to_state,actor_type,safe_reason_code,created_at)
      VALUES(v.id,'ops-resolved:'||v.id||':'||gen_random_uuid(),'ops_resolved',v.buyer_state,'operator','refund_sorted_by_ops',clock_timestamp());
    END IF;
    -- I-5022-CARD-CLOSED-IS-FINAL: this money can only have gone back another way, for good. As at
    -- the Till, Mingla's fee on it still goes back to the venue; the sweep sends it, once: on what is
    -- owed no more by this, and never more than the order's other refunds leave of it.
    v_gone := v_gone - public.issue_5022_order_refund_owed(v.source_id);
    IF v.source_type='venue_menu_order' AND v.buyer_state='failed_terminal' AND NOT public.issue_5022_is_till_refund_kind(v.refund_kind)
       AND public.issue_5022_card_refunds_closed(v.source_id) AND v_gone>0 THEN
      IF v.fee_state NOT IN ('processed','not_required','failed_terminal') AND NOT EXISTS (
        SELECT 1 FROM public.source_refund_attempts a WHERE a.refund_id=v.id AND a.leg_type='application_fee_reversal') THEN
        UPDATE public.source_refunds r SET fee_reversal_required_cents=x.fee,
          platform_fee_absorption_cents=x.fee,organizer_refund_liability_cents=r.buyer_refund_requested_cents-x.fee,
          fee_state=CASE WHEN x.fee=0 THEN 'not_required' ELSE r.fee_state END
        FROM (SELECT GREATEST(0,LEAST(v.fee_reversal_required_cents,
            CASE WHEN v_gone<v.buyer_refund_requested_cents
                 THEN floor(v.original_application_fee_cents::numeric*v_gone/v.original_charge_cents+0.5)::bigint ELSE v.fee_reversal_required_cents END,
            v.original_application_fee_cents-COALESCE(sum(s.fee_reversal_required_cents),0)::bigint)) AS fee
          FROM public.source_refunds s WHERE s.source_type=v.source_type AND s.source_id=v.source_id AND s.id<>v.id
            AND (s.buyer_state NOT IN ('failed_terminal','cancelled_no_refund_due') OR s.settled_elsewhere_at IS NOT NULL OR s.fee_state='processed')) x
        WHERE r.id=v.id AND r.fee_reversal_required_cents<>x.fee RETURNING r.* INTO v_less;
        IF FOUND THEN PERFORM public.issue_5022_refund_allocations_fit(v_less); END IF;
      END IF;
      UPDATE public.source_refunds SET buyer_state='cancelled_no_refund_due',settled_elsewhere_at=clock_timestamp(),
        financial_state=CASE WHEN fee_state IN ('processed','not_required') THEN 'reconciled'
                             WHEN fee_state='failed_terminal' THEN 'failed_terminal' ELSE 'pending' END,
        next_retry_at=now(),lease_owner=NULL,leased_at=NULL
      WHERE id=v.id;
    END IF;
    UPDATE public.source_refunds SET ops_status='resolved',ops_note=p_reason,updated_at=now()
    WHERE id=v.id RETURNING * INTO v;
  END IF;
  v_after := public.issue_1221_source_refund_summary(v);
  PERFORM public.admin_write_audit(
    'source_refund.'||p_action,'source_refund',v.id::text,p_reason,
    jsonb_build_object('before',v_before,'after',v_after),true,p_actor_email,p_actor_user_id
  );
  RETURN v_after;
END $function$;

-- ── what is left of a Till refund goes to the card ──────────────────────────
-- What is still owed is not one failed refund: part of it went back in the
-- provider's dashboard, or came back. It gets a card refund of its own, which
-- the check's refund then stands for; the ones before it are over. The caller
-- sends it, or gives it back another way. Mingla's fee is the whole refund's,
-- once: while another one gives it back, or did, this one does not.
CREATE FUNCTION public.issue_5022_till_refund_rest(v public.source_refunds, v_till public.venue_till_refunds, p_minor bigint, p_actor uuid) RETURNS public.source_refunds
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  r public.source_refunds%ROWTYPE;
  v_fee bigint;
  v_has bigint;
  v_n integer;
BEGIN
  SELECT count(*) + 1, COALESCE(max(s.fee_reversal_required_cents) FILTER (WHERE s.fee_state = 'processed' AND s.buyer_state = 'failed_terminal'), 0), CASE WHEN bool_or(s.fee_reversal_required_cents > 0 AND (s.fee_state = 'processed' OR s.buyer_state <> 'failed_terminal')) THEN 0
      ELSE LEAST(p_minor, max(s.fee_reversal_required_cents)) END INTO v_n, v_has, v_fee
  FROM public.source_refunds s
  WHERE s.source_type = v.source_type AND s.source_id = v.source_id AND public.issue_5022_is_till_refund_kind(s.refund_kind);
  INSERT INTO public.source_refunds (source_type, source_id, subject_id, brand_id, venue_id, refund_kind, requested_by_type, requested_by_user_id,
    reason, provider, currency, original_charge_cents, buyer_refund_requested_cents, original_application_fee_cents, application_fee_already_reversed_cents, fee_reversal_required_cents,
    fee_state, fee_leg_kind, financial_state, organizer_refund_liability_cents, platform_fee_absorption_cents,
    provider_payment_reference, provider_account_reference, stripe_application_fee_id, idempotency_key)
  VALUES (v.source_type, v.source_id, v.subject_id, v.brand_id, v.venue_id, 'venue_till_refund_' || v_n, 'brand_staff', p_actor,
    v.reason, v.provider, v.currency, v.original_charge_cents, p_minor, v.original_application_fee_cents, v_has, v_fee,
    CASE WHEN v_fee = 0 THEN 'not_required' ELSE 'queued' END, CASE WHEN v_fee = 0 THEN 'not_required' WHEN v.provider = 'stripe' THEN 'stripe_application_fee_refund' ELSE 'paystack_ledger_allocation' END, 'pending',
    p_minor - v_fee, v_fee, v.provider_payment_reference, v.provider_account_reference, v.stripe_application_fee_id,
    'venue_till_refund:' || v.source_id || ':' || v_n)
  RETURNING * INTO r;
  INSERT INTO public.source_refund_ledger_allocations (refund_id, allocation_type, amount_cents, currency, provider, state, idempotency_key)
  SELECT r.id, a.kind, a.cents, r.currency, r.provider, 'prepared', 'source-refund-allocation:' || a.key || ':' || r.id
  FROM (VALUES ('buyer_refund', 'buyer', p_minor), ('organizer_refund_liability', 'organizer', p_minor - v_fee),
    ('platform_application_fee_reversal', 'platform', v_fee)) a (kind, key, cents)
  WHERE a.cents > 0;
  -- order-refund-rest: how the ledger knows what it takes the place of (issue_5022_order_refund_ledger).
  INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type, safe_reason_code, created_at)
  VALUES (r.id, 'order-refund-rest:' || r.id, 'requested', 'queued', 'operator', 'till_refund_rest', clock_timestamp());
  -- The guest who knows that it did not go through hears again only once this one was on its way.
  INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type, created_at)
  SELECT r.id, 'guest-told:rest:' || r.id, 'notification_enqueued', 'failed_terminal', 'system', clock_timestamp()
  WHERE EXISTS (SELECT 1 FROM public.source_refund_events e WHERE e.refund_id = v.id AND e.event_key LIKE 'guest-told:%'
    AND e.id > COALESCE((SELECT max(x.id) FROM public.source_refund_events x WHERE x.refund_id = v.id AND x.leg_type = 'buyer_refund'
      AND x.to_state IN ('provider_pending', 'needs_attention', 'processed')), 0));
  UPDATE public.venue_till_refunds SET source_refund_id = r.id WHERE id = v_till.id;
  -- Nothing is left to do about the one before, unless a payout has to be put right.
  IF v.ops_status = 'needs_review' AND COALESCE(v.ops_note, '') NOT LIKE 'Refund failed after %' THEN
    INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type, safe_reason_code)
    VALUES (v.id, 'refund-replaced:' || v.id || ':' || r.id, 'ops_resolved', 'failed_terminal', 'system', 'refund_replaced');
    UPDATE public.source_refunds SET ops_status = 'resolved', updated_at = now() WHERE id = v.id AND NOT public.issue_5022_refund_fee_question(v);
  END IF;
  RETURN r;
END;
$function$;

-- ── the Till's two ways to sort a failed refund ─────────────────────────────
-- p_minor is what staff saw. What is still owed is worked out here, once the
-- provider has said what went back; when it is not the same, nothing is sent or
-- given back: {"changed": true} and the check as it is now, for them to look at
-- again. p_card_min is the smallest refund Paystack takes (paystackRefunds.ts).
-- MINGLA-INVARIANT: I-5022-WHAT-STAFF-SAW-IS-WHAT-MOVES | issue #5022 | A failed refund is sent to the card again, or recorded as given back, only for exactly the amount staff were shown and exactly what is still owed; when the two differ nothing moves
-- Locks as every Till refund does (payment, check), then the refund and its
-- order. Whoever comes second reads what the first one left. p_provider: every
-- refund the provider holds for this payment, just read. The card needs it.
CREATE FUNCTION public.issue_5022_till_refund_sort(p_kind text, p_payment_id uuid, p_method text, p_actor uuid, p_device_user uuid,
  p_client_request_id uuid, p_provider jsonb, p_minor bigint, p_card_min bigint) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_left record;
  v_was bigint;
  v_fee bigint;
  v_payment public.venue_till_payments%ROWTYPE;
  v_sale public.venue_till_sales%ROWTYPE;
  v_till public.venue_till_refunds%ROWTYPE;
  v public.source_refunds%ROWTYPE;
  v_done public.venue_till_refund_moves%ROWTYPE;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_client_request_id IS NULL OR p_payment_id IS NULL OR COALESCE(p_minor, 0) <= 0
     OR (p_kind = 'retried' AND p_card_min IS NULL)
     OR (p_kind = 'given_back' AND COALESCE(p_method, '') NOT IN ('cash', 'own_machine')) THEN
    RAISE EXCEPTION 'till_invalid_payload' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_payment FROM public.venue_till_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'till_payment_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_sale FROM public.venue_till_sales WHERE id = v_payment.sale_id FOR UPDATE;
  IF NOT public.issue_4490_till_enabled(v_sale.venue_id) THEN
    RAISE EXCEPTION 'till_not_enabled' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.issue_4490_can_manage_money(v_sale.venue_id, p_actor) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  -- One request, one act: the same again gets the check as it is now.
  SELECT m.* INTO v_done FROM public.venue_till_refund_moves m
  JOIN public.venue_till_refunds r ON r.id = m.refund_id
  JOIN public.venue_till_payments p ON p.id = r.payment_id
  WHERE p.sale_id = v_sale.id AND m.client_request_id = p_client_request_id LIMIT 1;
  IF FOUND THEN
    IF v_done.kind <> p_kind OR (p_kind = 'given_back' AND v_done.method <> p_method)
       OR NOT EXISTS (SELECT 1 FROM public.venue_till_refunds r WHERE r.id = v_done.refund_id AND r.payment_id = v_payment.id) THEN
      RAISE EXCEPTION 'till_request_reused' USING ERRCODE = 'PT409';
    END IF;
    RETURN jsonb_build_object('replayed', true, 'sale', public.issue_4490_till_sale_projection(v_sale.id));
  END IF;
  SELECT r.* INTO v_till FROM public.venue_till_refunds r JOIN public.source_refunds sr ON sr.id = r.source_refund_id
  WHERE r.payment_id = v_payment.id
  ORDER BY (sr.buyer_state = 'failed_terminal') DESC, (public.issue_5022_till_refund_still(sr.id)).p_minor > 0 DESC, r.created_at DESC, r.id LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'till_refund_not_failed' USING ERRCODE = 'PT409';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id = v_till.source_refund_id FOR UPDATE;
  v_was := (public.issue_5022_till_refund_still(v.id)).p_minor;
  IF v.buyer_state <> 'failed_terminal' AND v_was = 0 THEN
    IF EXISTS (SELECT 1 FROM public.venue_till_refund_moves m WHERE m.refund_id = v_till.id AND m.kind IN ('retried', 'given_back')) THEN
      RAISE EXCEPTION 'till_refund_already_sorted' USING ERRCODE = 'PT409';
    END IF;
    RAISE EXCEPTION 'till_refund_not_failed' USING ERRCODE = 'PT409';
  END IF;
  -- As a refund: a fresh PIN on a Till device, used once.
  PERFORM public.issue_4490_pin_step_up_take(v_sale.venue_id, p_actor, p_device_user, 'refund', v_payment.id::text,
    'refund:' || p_client_request_id::text, true);
  PERFORM public.issue_4490_pin_actor_assert(v_sale.venue_id, p_actor, p_device_user);
  -- Only what the same payment has not given back since. While the provider
  -- does not answer, what Mingla knows decides about giving it back another
  -- way: a clear refusal stays one. The card needs its answer.
  IF p_kind = 'retried' OR p_provider IS NOT NULL THEN
    PERFORM public.issue_5022_order_provider_said(v.source_id, p_provider);
  END IF;
  PERFORM 1 FROM public.venue_orders o WHERE o.id = v.source_id FOR UPDATE;
  v_left := public.issue_5022_till_refund_still(v.id);
  IF v_was = 0 AND v_left.p_minor = 0 THEN
    RAISE EXCEPTION 'till_refund_already_sorted' USING ERRCODE = 'PT409';
  END IF;
  -- An answer, not an error: what the provider said is kept.
  IF v_left.p_minor <> p_minor THEN
    UPDATE public.venue_till_sales SET updated_at = now() WHERE id = v_sale.id;
    RETURN jsonb_build_object('changed', true, 'amountMinor', v_left.p_minor, 'sale', public.issue_4490_till_sale_projection(v_sale.id));
  END IF;
  IF NOT v_left.p_can THEN
    RAISE EXCEPTION 'till_refund_over_paid' USING ERRCODE = 'PT409';
  END IF;
  IF p_kind = 'retried' THEN
    -- An answer too: what the provider said, which closed it, is kept.
    IF public.issue_5022_card_refunds_closed(v.source_id) THEN
      UPDATE public.venue_till_sales SET updated_at = now() WHERE id = v_sale.id;
      RETURN jsonb_build_object('cardClosed', true, 'sale', public.issue_4490_till_sale_projection(v_sale.id));
    END IF;
    IF v_left.p_card = 0 THEN
      RAISE EXCEPTION 'till_refund_over_paid' USING ERRCODE = 'PT409';
    END IF;
    IF v.provider = 'paystack' AND v_left.p_minor < p_card_min THEN
      RAISE EXCEPTION 'till_refund_too_small_for_card' USING ERRCODE = 'PT409';
    END IF;
    PERFORM set_config('mingla.issue_5022_refund_by', jsonb_build_object('by', p_actor, 'device', COALESCE(p_device_user, p_actor),
      'request', p_client_request_id)::text, true);
    IF v_left.p_same AND v_left.p_minor = v.buyer_refund_requested_cents THEN
      PERFORM public.issue_5022_refund_requeue(v.id, 'Tried again at the Till');
    ELSE
      v := public.issue_5022_till_refund_rest(v, v_till, v_left.p_minor, p_actor);
      INSERT INTO public.venue_till_refund_moves (refund_id, kind, method, amount_minor, tip_minor, fee_minor, attempt_no, business_date,
        by_user_id, device_user_id, client_request_id)
      VALUES (v_till.id, 'retried', v_till.method, LEAST(v_till.amount_minor, p_minor), GREATEST(p_minor - v_till.amount_minor, 0),
        v.fee_reversal_required_cents, 1, public.issue_4490_till_business_date(v_sale.venue_id, now()),
        p_actor, COALESCE(p_device_user, p_actor), p_client_request_id);
    END IF;
    PERFORM set_config('mingla.issue_5022_refund_by', '', true);
  ELSE
    v_fee := COALESCE((SELECT m.fee_minor FROM public.venue_till_refund_moves m
      WHERE m.refund_id = v_till.id AND m.kind = 'failed' ORDER BY m.seq DESC LIMIT 1), 0);
    -- Only what was handed over is over: were the rest owed again, it would show.
    IF NOT v_left.p_same OR v_left.p_minor <> v.buyer_refund_requested_cents THEN
      v := public.issue_5022_till_refund_rest(v, v_till, v_left.p_minor, p_actor);
      v_fee := v.fee_reversal_required_cents;
    END IF;
    UPDATE public.source_refunds SET
      buyer_state = 'cancelled_no_refund_due', settled_elsewhere_at = now(),
      -- Mingla's fee still goes back to the venue; the runner finishes that.
      financial_state = CASE WHEN fee_state IN ('processed', 'not_required') THEN 'reconciled'
                             WHEN fee_state = 'failed_terminal' THEN 'failed_terminal' ELSE 'pending' END,
      next_retry_at = now(), lease_owner = NULL, leased_at = NULL, updated_at = now()
    WHERE id = v.id RETURNING LEAST(v_fee, fee_reversal_required_cents) INTO v_fee;
    INSERT INTO public.venue_till_refund_moves (refund_id, kind, method, amount_minor, tip_minor, fee_minor, attempt_no, business_date,
      by_user_id, device_user_id, client_request_id, source_refund_id)
    VALUES (v_till.id, 'given_back', p_method, LEAST(v_till.amount_minor, v_left.p_minor), GREATEST(v_left.p_minor - v_till.amount_minor, 0),
      v_fee,
      GREATEST(v.active_buyer_attempt_no, 1), public.issue_4490_till_business_date(v_sale.venue_id, now()),
      p_actor, COALESCE(p_device_user, p_actor), p_client_request_id, v.id);
  END IF;
  INSERT INTO public.source_refund_events (refund_id, event_key, event_type, from_state, to_state, actor_type, safe_reason_code)
  VALUES (v.id, 'till-' || p_kind || ':' || p_client_request_id, CASE p_kind WHEN 'retried' THEN 'requested' ELSE 'ops_resolved' END,
    'failed_terminal', CASE p_kind WHEN 'retried' THEN 'queued' ELSE 'cancelled_no_refund_due' END, 'operator',
    CASE p_kind WHEN 'retried' THEN 'till_refund_retried' ELSE 'till_refund_given_back' END);
  PERFORM public.issue_4490_floor_audit(v_sale.brand_id, p_actor, p_device_user, 'till.refund', 'venue_till_refund', v_till.id::text,
    jsonb_build_object('payment_id', v_payment.id, 'sale_id', v_sale.id, 'venue_id', v_sale.venue_id, 'step', p_kind,
      'method', COALESCE(p_method, v_till.method), 'amount_minor', LEAST(v_till.amount_minor, p_minor),
      'tip_minor', GREATEST(p_minor - v_till.amount_minor, 0)));
  UPDATE public.venue_till_sales SET updated_at = now() WHERE id = v_sale.id;
  RETURN jsonb_build_object('replayed', false, 'sale', public.issue_4490_till_sale_projection(v_sale.id));
END;
$function$;

CREATE FUNCTION public.issue_5022_till_refund_retry(p_payment_id uuid, p_actor uuid, p_device_user uuid, p_client_request_id uuid,
  p_provider jsonb, p_minor bigint, p_card_min bigint) RETURNS jsonb
 LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT public.issue_5022_till_refund_sort('retried', p_payment_id, NULL, p_actor, p_device_user, p_client_request_id, p_provider, p_minor, p_card_min)
$function$;
CREATE FUNCTION public.issue_5022_till_refund_give_back(p_payment_id uuid, p_method text, p_actor uuid, p_device_user uuid, p_client_request_id uuid,
  p_provider jsonb, p_minor bigint) RETURNS jsonb
 LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT public.issue_5022_till_refund_sort('given_back', p_payment_id, p_method, p_actor, p_device_user, p_client_request_id, p_provider, p_minor, NULL)
$function$;

REVOKE ALL ON FUNCTION public.issue_5022_refund_moves_append_only(), public.issue_5022_settled_refund_stays(),
  public.issue_5022_refund_checking(public.source_refunds), public.issue_5022_till_refund_status(uuid), public.issue_5022_till_refund_still(uuid), public.issue_5022_till_refund_of(uuid), public.issue_5022_till_refund_moved(), public.issue_5022_refund_came_back(uuid),
  public.issue_5022_refund_retryable(public.source_refunds),
  public.issue_5022_refund_requeue(uuid, text), public.issue_5022_till_refund_sort(text, uuid, text, uuid, uuid, uuid, jsonb, bigint, bigint),
  public.issue_5022_till_refund_rest(public.source_refunds, public.venue_till_refunds, bigint, uuid),
  public.issue_5022_till_refund_retry(uuid, uuid, uuid, uuid, jsonb, bigint, bigint), public.issue_5022_till_refund_give_back(uuid, text, uuid, uuid, uuid, jsonb, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_5022_till_refund_retry(uuid, uuid, uuid, uuid, jsonb, bigint, bigint),
  public.issue_5022_till_refund_give_back(uuid, text, uuid, uuid, uuid, jsonb, bigint) TO service_role;
