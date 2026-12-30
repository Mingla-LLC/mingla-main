-- #5022: a card refund waiting for the guest's bank details, or for the guest
-- to accept it, does not wait for ever.
--
-- 1. While the guest can still use the link it stays sent. Once the link is
--    over, or none could be sent, and the provider has still not paid, it did
--    not go through: the team and the guest are told, and it can be tried again
--    or, at the Till, given back another way. Ending it and closing the link
--    are one step under the refund's lock, never while details are being sent
--    in, so an old link cannot lead to a payment.
-- 2. Trying it again sends a fresh link for the same provider refund; the
--    provider never holds two.
-- 3. The same news again does not close a link that is still good.
-- 4. A refund that was sorted leaves Admin's review list by itself, unless
--    something about it still needs a person.
-- 5. Functions from before this release record their news as they did
--    (I-5022-OLD-CALLERS-RECORD-IT), and the sweep checks it with the provider.
-- Only venue orders: every other refund goes on as before.

ALTER TABLE public.source_refunds ADD COLUMN provider_check_due_at timestamptz;
CREATE INDEX source_refunds_provider_check_idx ON public.source_refunds (provider_check_due_at) WHERE provider_check_due_at IS NOT NULL;
COMMENT ON COLUMN public.source_refunds.provider_check_due_at IS
  '#5022: from then on the sweep asks the provider how this refund stands: news disagreed with what was recorded, or it is a paid Stripe refund, which may still come back (issue_5022_refund_checked).';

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
    -- The order next, before anything is written: what comes first is first.
    PERFORM 1 FROM public.venue_orders o WHERE o.id=v_refund.source_id FOR NO KEY UPDATE;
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
    -- MINGLA-INVARIANT: I-5022-OLD-CALLERS-RECORD-IT | issue #5022 | News of a venue order's refund that disagrees with what is recorded is never refused with an error: a webhook gives up after five or six of those and the news is lost
    -- News that disagrees with what is recorded is asked about
    -- first (issue_5022_record_refund_news). A caller that cannot ask has it recorded as it
    -- came. Either way provider_check_due_at has the sweep ask the provider.
    IF NOT v_confirmed AND (((v_refund.settled_elsewhere_at IS NOT NULL OR v_other) AND p_next_state='processed')
         OR (NOT v_other AND v_refund.settled_elsewhere_at IS NULL
           AND (v_refund.buyer_state,p_next_state) IN (('failed_terminal','processed'),('processed','failed_terminal')))) THEN
      UPDATE public.source_refunds SET provider_check_due_at=now() WHERE id=p_refund_id;
      IF COALESCE(current_setting('mingla.issue_5022_ask_first',true),'')='1' THEN
        RETURN public.issue_1221_source_refund_summary(v_refund)||jsonb_build_object('confirm_needed',true);
      END IF;
      v_confirmed:=true;
    END IF;
    IF v_refund.settled_elsewhere_at IS NOT NULL OR v_other THEN
      IF p_next_state<>'processed' AND NOT (v_confirmed AND v_refund.settled_elsewhere_at IS NULL
           AND v_refund.buyer_state='failed_terminal' AND v_attempt<v_refund.active_buyer_attempt_no
           AND p_next_state IN ('provider_pending','needs_attention')) THEN
        -- A second payment that is counted, and then failed, is not counted.
        IF p_next_state='failed_terminal' AND EXISTS (SELECT 1 FROM public.source_refund_events e
             WHERE e.refund_id=p_refund_id AND e.safe_payload->>'refund'=p_provider_operation_id
               AND e.safe_reason_code IN ('refund_paid_by_two_tries','refund_paid_after_given_back')) THEN
          INSERT INTO public.source_refund_events(refund_id,event_key,event_type,safe_reason_code,safe_payload,actor_type)
          VALUES(p_refund_id,'second-try-failed:'||p_refund_id||':'||p_provider_operation_id,'failed','refund_second_try_failed',
            jsonb_build_object('refund',p_provider_operation_id),'provider') ON CONFLICT(event_key) DO NOTHING;
          PERFORM public.issue_5022_order_refund_store(v_refund.source_id);
        END IF;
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
          provider_event_type,provider_event_id,safe_reason_code,actor_type,safe_payload,created_at
        ) VALUES(
          p_refund_id,p_leg_type,p_event_key,'ops_escalated',v_refund.buyer_state,'processed',
          p_amount_observed_cents,p_provider_event_type,p_provider_event_id,
          CASE WHEN v_refund.settled_elsewhere_at IS NULL THEN 'refund_paid_by_two_tries'
            ELSE 'refund_paid_after_given_back' END,'provider',
          CASE WHEN p_provider_operation_id IS NULL THEN '{}' ELSE jsonb_build_object('refund',p_provider_operation_id) END::jsonb,
          clock_timestamp()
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
          SELECT r.id,'paid_after',r.method,LEAST(r.amount_minor,v_refund.buyer_refund_requested_cents),
            GREATEST(v_refund.buyer_refund_requested_cents-r.amount_minor,0),GREATEST(v_attempt,1),
            public.issue_4490_till_business_date(v_refund.venue_id,now()),p_refund_id
          FROM public.venue_till_refunds r WHERE r.id=public.issue_5022_till_refund_of(p_refund_id)
          ON CONFLICT DO NOTHING;
        END IF;
        PERFORM public.issue_5022_order_refund_store(v_refund.source_id);
        RETURN public.issue_1221_source_refund_summary(v_refund)||jsonb_build_object('review',true);
      END IF;
    ELSIF v_refund.buyer_state='failed_terminal' AND NOT v_confirmed
          AND p_next_state NOT IN ('processed','failed_terminal') THEN
      RETURN public.issue_1221_source_refund_summary(v_refund)||jsonb_build_object('ignored',true);
    ELSIF v_refund.buyer_state='processed' AND p_next_state='processed' THEN
      -- Paid once, however many messages say so: it is not added to the order again.
      UPDATE public.source_refund_attempts SET provider_operation_id=COALESCE(provider_operation_id,p_provider_operation_id)
      WHERE refund_id=p_refund_id AND leg_type='buyer_refund' AND attempt_no=v_attempt;
      RETURN public.issue_1221_source_refund_summary(v_refund)||jsonb_build_object('ignored',true);
    END IF;
    -- Still waiting for the guest: their link stays as it is. link_due says
    -- that no link was sent for it yet.
    IF NOT v_other AND v_refund.buyer_state='needs_attention' AND p_next_state='needs_attention'
       AND p_provider_event_type<>'paystack_customer_details_submitted' THEN
      RETURN public.issue_1221_source_refund_summary(v_refund)||jsonb_build_object(
        'ignored',true,'attention_generation',v_refund.attention_generation,
        'source_refund_event_id',(SELECT max(e.id) FROM public.source_refund_events e
          WHERE e.refund_id=p_refund_id AND e.leg_type='buyer_refund' AND e.to_state='needs_attention'),
        'link_due',v_refund.provider='paystack' AND v_refund.attention_completed_at IS NULL
          AND v_refund.attention_expires_at>now() AND NOT EXISTS (
            SELECT 1 FROM public.source_refund_notification_deliveries d
            WHERE d.refund_id=p_refund_id AND d.audience='buyer'
              AND d.attention_generation=v_refund.attention_generation));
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

-- MINGLA-INVARIANT: I-5022-FEE-NEVER-HOLDS-THE-GUEST | issue #5022 | What became of Mingla's fee on an order's other refunds is only asked about once this guest's refund is paid; it never delays, blocks or fails it
-- When the sweep asks Stripe about the fee of a refund that is over:
-- * one that asked for none of it, as the venue has it from one that came back,
--   once the guest is paid: is it so?
-- * one that came back before Stripe's answer about its share was written down:
--   did the venue get it? issue_5022_refund_checked asks again until it is certain.
-- When it failed, while that share has no answer; otherwise nothing. A request can
-- start after the refund came back (its run had read "paid" before), so one that
-- was ever paid counts too. Hearing again that it failed does not move the time.
CREATE FUNCTION public.issue_5022_refund_fee_open_since(r public.source_refunds) RETURNS timestamptz
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT COALESCE((SELECT max(e.created_at) FROM public.source_refund_events e WHERE e.refund_id = r.id AND e.leg_type = 'buyer_refund'
      AND e.to_state = 'failed_terminal' AND e.from_state IS DISTINCT FROM 'failed_terminal'), r.provider_state_at, r.updated_at)
  WHERE r.source_type = 'venue_menu_order' AND r.provider = 'stripe' AND r.buyer_state = 'failed_terminal'
    AND r.fee_reversal_required_cents > 0 AND r.fee_state NOT IN ('processed', 'not_required')
    AND (EXISTS (SELECT 1 FROM public.source_refund_attempts a WHERE a.refund_id = r.id AND a.leg_type = 'application_fee_reversal')
      OR EXISTS (SELECT 1 FROM public.source_refund_events e WHERE e.refund_id = r.id AND e.leg_type = 'buyer_refund' AND e.to_state = 'processed'))
$function$;
CREATE FUNCTION public.issue_5022_refund_fee_look() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF NEW.buyer_state = 'failed_terminal' THEN
    IF public.issue_5022_refund_fee_open_since(NEW) IS NOT NULL THEN
      NEW.provider_check_due_at := LEAST(NEW.provider_check_due_at, clock_timestamp() + interval '2 minutes');
    END IF;
  ELSIF NEW.fee_reversal_required_cents = 0 AND EXISTS (SELECT 1 FROM public.source_refunds s JOIN public.source_refund_attempts a ON a.refund_id = s.id AND a.leg_type = 'application_fee_reversal'
      WHERE s.source_type = NEW.source_type AND s.source_id = NEW.source_id AND s.id <> NEW.id AND s.buyer_state = 'failed_terminal') THEN
    NEW.provider_check_due_at := COALESCE(NEW.provider_check_due_at, clock_timestamp());
  ELSIF NEW.buyer_state = 'processed' THEN
    -- It may still come back, and the message about that may get lost.
    NEW.provider_check_due_at := COALESCE(NEW.provider_check_due_at, clock_timestamp() + interval '1 hour');
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_refund_fee_look(), public.issue_5022_refund_fee_open_since(public.source_refunds) FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER issue_5022_refund_fee_look BEFORE UPDATE OF buyer_state ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NEW.provider = 'stripe'
    AND NEW.buyer_state IN ('processed', 'cancelled_no_refund_due', 'failed_terminal') AND OLD.buyer_state <> NEW.buyer_state)
  EXECUTE FUNCTION public.issue_5022_refund_fee_look();

-- The same, for a caller that can ask the provider: {"confirm_needed": true}
-- changes nothing yet, and the caller asks, then says it again as confirmed.
CREATE FUNCTION public.issue_5022_record_refund_news(p_refund_id uuid, p_leg_type text, p_attempt_no integer, p_event_key text,
  p_provider_event_type text, p_provider_event_id text, p_next_state text, p_amount_observed_cents integer,
  p_provider_operation_id text, p_safe_reason_code text) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v jsonb;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('mingla.issue_5022_ask_first', '1', true);
  v := public.record_source_refund_provider_event(p_refund_id, p_leg_type, p_attempt_no, p_event_key, p_provider_event_type,
    p_provider_event_id, p_next_state, p_amount_observed_cents, p_provider_operation_id, p_safe_reason_code);
  PERFORM set_config('mingla.issue_5022_ask_first', '', true);
  RETURN v;
END;
$function$;

-- Refunds the provider has to be asked about. One that is not answered comes
-- up again half an hour later (issue_5022_refund_checked ends it).
CREATE FUNCTION public.issue_5022_refund_checks_claim(p_limit integer DEFAULT 25) RETURNS SETOF public.source_refunds
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY UPDATE public.source_refunds r SET provider_check_due_at = clock_timestamp() + interval '30 minutes'
  WHERE r.id IN (SELECT s.id FROM public.source_refunds s WHERE s.provider_check_due_at <= now()
                 ORDER BY s.provider_check_due_at LIMIT LEAST(GREATEST(p_limit, 1), 100) FOR UPDATE SKIP LOCKED)
  RETURNING r.*;
END;
$function$;
-- A refund that was stopped after a day without an answer (I-5022-NO-ANSWER-IS-SAID)
-- is asked about until the provider says what became of it.
CREATE FUNCTION public.issue_5022_refund_stopped_unanswered(r public.source_refunds) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT r.buyer_state = 'failed_terminal' AND public.issue_5022_refund_checking(r) IS NOT NULL
$function$;
CREATE FUNCTION public.issue_5022_refund_ask_again() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF public.issue_5022_refund_stopped_unanswered(NEW) THEN
    NEW.provider_check_due_at := COALESCE(NEW.provider_check_due_at, clock_timestamp() + interval '10 minutes');
  END IF;
  -- Stripe says that an earlier refund came back, and we still have them all as paid: ask which.
  IF NEW.last_error_code = 'card_refunds_closed' THEN
    UPDATE public.source_refunds s SET provider_check_due_at = clock_timestamp()
    WHERE s.id IN (SELECT x.id FROM public.source_refunds x WHERE x.source_type = NEW.source_type AND x.source_id = NEW.source_id AND x.id <> NEW.id
      AND x.buyer_state = 'processed' FOR UPDATE SKIP LOCKED);
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_refund_stopped_unanswered(public.source_refunds), public.issue_5022_refund_ask_again() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER issue_5022_refund_ask_again BEFORE UPDATE OF buyer_state ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NEW.buyer_state = 'failed_terminal' AND OLD.buyer_state <> 'failed_terminal')
  EXECUTE FUNCTION public.issue_5022_refund_ask_again();

-- p_due_at as claimed: a question that came up since stays.
-- MINGLA-INVARIANT: I-5022-FEE-ANSWER-IS-FOUND | issue #5022 | A share of Mingla's fee that Stripe returned is written down even when its refund came back first and the answer was lost: the sweep looks again until a look began when no request could still be under way, and after a day without an answer a person looks
-- A function runs for 400 seconds at most, so ten minutes after the refund came
-- back every request has ended, and what Stripe lists then is all there is.
CREATE FUNCTION public.issue_5022_refund_checked(p_refund_id uuid, p_due_at timestamptz) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- A claim puts the next look half an hour on: this one began half an hour before p_due_at.
  -- One that stopped without an answer is known now: the provider was asked
  -- after that try had ended, and holds none that pays the guest.
  -- A paid Stripe refund is looked at twice more, an hour and a day after it was paid.
  UPDATE public.source_refunds r SET provider_check_due_at = CASE WHEN r.buyer_state = 'processed' THEN (SELECT min(r.provider_state_at + t.after)
      FROM (VALUES (interval '1 hour'), (interval '1 day')) t(after)
      WHERE r.source_type = 'venue_menu_order' AND r.provider = 'stripe' AND r.provider_state_at + t.after > p_due_at - interval '30 minutes')
    ELSE (SELECT t.since + interval '10 minutes'
      FROM (SELECT COALESCE(public.issue_5022_refund_fee_open_since(r), CASE WHEN public.issue_5022_refund_stopped_unanswered(r) THEN r.provider_state_at END)) t(since)
      WHERE p_due_at - interval '30 minutes' < t.since + interval '10 minutes') END,
    last_error_code = CASE WHEN public.issue_5022_refund_stopped_unanswered(r) AND p_due_at - interval '30 minutes' >= r.provider_state_at + interval '10 minutes'
      THEN 'refund_not_found' ELSE r.last_error_code END
  WHERE r.id = p_refund_id AND r.provider_check_due_at = p_due_at;
END;
$function$;

-- The look failed. True, once, when Stripe has not said for a day what became of
-- the share: the refund goes to Admin review and is not looked at again.
CREATE FUNCTION public.issue_5022_refund_fee_unanswered(p_refund_id uuid, p_due_at timestamptz) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
  v_since timestamptz;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id = p_refund_id FOR UPDATE;
  v_since := public.issue_5022_refund_fee_open_since(v);
  IF v.provider_check_due_at IS DISTINCT FROM p_due_at OR v_since IS NULL OR v_since > now() - interval '24 hours' THEN
    RETURN false;
  END IF;
  -- Somebody settled it already: that was one more look, not a new question.
  IF EXISTS (SELECT 1 FROM public.source_refund_events e WHERE e.refund_id = v.id AND e.safe_reason_code = 'application_fee_unanswered'
      AND e.id > COALESCE((SELECT max(f.id) FROM public.source_refund_events f WHERE f.refund_id = v.id AND f.leg_type = 'buyer_refund'
        AND f.to_state = 'failed_terminal' AND f.from_state IS DISTINCT FROM 'failed_terminal'), 0)) THEN
    -- The guest's own refund is still asked about.
    UPDATE public.source_refunds SET provider_check_due_at = NULL WHERE id = v.id AND NOT public.issue_5022_refund_stopped_unanswered(v);
    RETURN false;
  END IF;
  INSERT INTO public.source_refund_events (refund_id, leg_type, event_key, event_type, actor_type, safe_reason_code)
  VALUES (v.id, 'application_fee_reversal', 'fee-unanswered:' || v.id || ':' || extract(epoch FROM v_since), 'ops_escalated', 'system', 'application_fee_unanswered');
  UPDATE public.source_refunds SET provider_check_due_at = NULL WHERE id = v.id AND NOT public.issue_5022_refund_stopped_unanswered(v);
  PERFORM public.issue_3645_flag_source_refund_stopped(v.id, 'application_fee_unanswered');
  RETURN true;
END;
$function$;

-- A refund that asks for none of the fee was compared with the provider. True
-- when a person has to look from now on; when it matches after all, the review
-- that said otherwise is over.
CREATE FUNCTION public.issue_5022_refund_fee_compared(p_refund_id uuid, p_matches boolean) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id = p_refund_id FOR UPDATE;
  IF v.id IS NULL OR v.fee_state <> 'not_required' OR public.issue_5022_refund_fee_question(v) IS DISTINCT FROM p_matches THEN
    RETURN false;
  END IF;
  INSERT INTO public.source_refund_events (refund_id, leg_type, event_key, event_type, actor_type, safe_reason_code)
  VALUES (v.id, 'application_fee_reversal', 'fee-compared:' || v.id || ':' || gen_random_uuid(), CASE WHEN p_matches THEN 'ops_resolved' ELSE 'ops_escalated' END, 'system',
    CASE WHEN p_matches THEN 'application_fee_matches' ELSE 'application_fee_returned_differs' END);
  IF NOT p_matches THEN
    RETURN public.issue_3645_flag_source_refund_stopped(v.id, 'application_fee_returned_differs');
  END IF;
  IF v.ops_status = 'needs_review' THEN
    PERFORM public.issue_5022_refund_fee_closed(v.id, NULL);
  END IF;
  RETURN false;
END;
$function$;

-- What became of a refund's fee is known, or somebody settled it. The sweep
-- looks once more at this one, and the other shares of the order that stopped
-- because the provider's list did not match are asked for again: each is
-- compared again before anything is sent, so one that still differs stops
-- again. One that something else holds, or that was escalated, is left to a person.
CREATE FUNCTION public.issue_5022_refund_fee_known(p_refund_id uuid) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
  s public.source_refunds%ROWTYPE;
BEGIN
  UPDATE public.source_refunds r SET provider_check_due_at = clock_timestamp()
  WHERE r.id = p_refund_id AND public.issue_5022_refund_fee_open_since(r) IS NOT NULL;
  SELECT * INTO v FROM public.source_refunds WHERE id = p_refund_id;
  FOR s IN
    SELECT x.* FROM public.source_refunds x
    WHERE x.source_type = v.source_type AND x.source_id = v.source_id AND x.id <> v.id AND x.provider = 'stripe'
      AND x.buyer_state IN ('processed', 'cancelled_no_refund_due') AND x.ops_status = 'needs_review' AND public.issue_5022_refund_fee_question(x)
      AND (SELECT e.safe_reason_code FROM public.source_refund_events e WHERE e.refund_id = x.id AND e.leg_type = 'application_fee_reversal'
        ORDER BY e.id DESC LIMIT 1) = 'application_fee_returned_differs'
    ORDER BY x.id FOR UPDATE SKIP LOCKED
  LOOP
    IF s.fee_state = 'failed_terminal' THEN
      PERFORM public.issue_5022_refund_requeue(s.id, 'Mingla''s fee was asked for again');
    ELSE
      UPDATE public.source_refunds SET provider_check_due_at = clock_timestamp() WHERE id = s.id;
    END IF;
  END LOOP;
END;
$function$;
CREATE FUNCTION public.issue_5022_refund_fee_answered() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF NEW.ops_status = 'needs_review' THEN
    PERFORM public.issue_5022_refund_fee_closed(NEW.id, NULL);
  END IF;
  PERFORM public.issue_5022_refund_fee_known(NEW.id);
  RETURN NULL;
END;
$function$;
CREATE TRIGGER issue_5022_refund_fee_answered AFTER UPDATE OF fee_state ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NEW.buyer_state = 'failed_terminal' AND NEW.fee_state = 'processed' AND OLD.fee_state <> 'processed')
  EXECUTE FUNCTION public.issue_5022_refund_fee_answered();
REVOKE ALL ON FUNCTION public.issue_5022_refund_fee_compared(uuid, boolean), public.issue_5022_refund_fee_known(uuid),
  public.issue_5022_refund_fee_answered() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_5022_refund_fee_compared(uuid, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.issue_5022_record_refund_news(uuid, text, integer, text, text, text, text, integer, text, text),
  public.issue_5022_refund_checks_claim(integer), public.issue_5022_refund_checked(uuid, timestamptz), public.issue_5022_refund_fee_unanswered(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_5022_record_refund_news(uuid, text, integer, text, text, text, text, integer, text, text),
  public.issue_5022_refund_checks_claim(integer), public.issue_5022_refund_checked(uuid, timestamptz), public.issue_5022_refund_fee_unanswered(uuid, timestamptz) TO service_role;

-- True once the guest can no longer do anything about it. The provider was
-- asked just before; p_generation is the link it was asked about.
CREATE FUNCTION public.issue_5022_refund_attention_end(p_refund_id uuid, p_generation integer, p_now timestamp with time zone DEFAULT now())
 RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
  v_reason text;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND OR v.source_type <> 'venue_menu_order' OR v.provider <> 'paystack' OR v.buyer_state <> 'needs_attention'
     OR v.attention_generation IS DISTINCT FROM p_generation
     -- Details are being sent in, or were a moment ago without a clear answer.
     OR v.attention_submission_claim_expires_at > p_now - interval '5 minutes' THEN
    RETURN false;
  END IF;
  v_reason := CASE
    WHEN COALESCE(v.attention_expires_at, '-infinity') <= p_now THEN 'attention_expired'
    WHEN v.provider_state_at <= p_now - interval '15 minutes' AND NOT EXISTS (
      SELECT 1 FROM public.source_refund_notification_deliveries d
      WHERE d.refund_id = v.id AND d.audience = 'buyer' AND d.attention_generation = v.attention_generation
        AND d.status IN ('queued', 'dispatching', 'retry_wait', 'sent', 'delivered', 'ambiguous')) THEN 'attention_unreachable' END;
  IF v_reason IS NULL THEN
    RETURN false;
  END IF;
  PERFORM public.issue_3645_flag_source_refund_stopped(v.id, v_reason);
  PERFORM public.record_source_refund_provider_event(v.id, 'buyer_refund', GREATEST(v.active_buyer_attempt_no, 1),
    'attention-over:' || v.id || ':' || v.attention_generation, 'attention_over', 'attention-over:' || v.id || ':' || v.attention_generation,
    'failed_terminal', 0, v.provider_refund_id, v_reason);
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_5022_refund_requeue(p_refund_id uuid, p_note text) RETURNS public.source_refunds
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
  l record;
  v_left bigint;
  v_same boolean;
BEGIN
  SELECT * INTO v FROM public.source_refunds WHERE id = p_refund_id FOR UPDATE;
  IF v.settled_elsewhere_at IS NOT NULL AND v.fee_state <> 'failed_terminal' THEN
    RAISE EXCEPTION 'till_refund_already_sorted' USING ERRCODE = 'PT409';
  END IF;
  -- I-5022-CARD-CLOSED-IS-FINAL: whoever asks, and however.
  IF v.source_type = 'venue_menu_order' AND v.buyer_state = 'failed_terminal' AND public.issue_5022_card_refunds_closed(v.source_id) THEN
    RAISE EXCEPTION 'card_refunds_closed' USING ERRCODE = 'PT409';
  END IF;
  IF NOT public.issue_5022_refund_retryable(v) THEN
    RAISE EXCEPTION 'retry_not_allowed';
  END IF;
  IF v.source_type = 'venue_menu_order' AND v.buyer_state = 'failed_terminal' THEN
    PERFORM 1 FROM public.venue_orders o WHERE o.id = v.source_id FOR UPDATE;
    -- I-5022-ASK-BEFORE-TRYING-AGAIN: functions from before this release never
    -- asked, so they are refused.
    IF COALESCE(current_setting('mingla.issue_5022_asked', true), '') <> v.source_id::text THEN
      RAISE EXCEPTION 'retry_not_allowed';
    END IF;
    SELECT * INTO l FROM public.issue_5022_order_refund_ledger(v.source_id, NULL);
    v_left := l.p_lefts[array_position(l.p_ids, v.id)];
    IF v_left = 0 AND public.issue_5022_is_till_refund_kind(v.refund_kind) THEN
      RAISE EXCEPTION 'till_refund_already_sorted' USING ERRCODE = 'PT409';
    END IF;
    -- This sends all of it or nothing, and never more than the payment has left.
    IF v.buyer_refund_requested_cents > LEAST(v_left, l.p_room) THEN
      RAISE EXCEPTION '%', CASE WHEN public.issue_5022_is_till_refund_kind(v.refund_kind) THEN 'till_refund_over_paid' ELSE 'refund_over_paid' END USING ERRCODE = 'PT409';
    END IF;
  END IF;
  -- Paystack still holds a refund that Mingla stopped waiting for, not one that
  -- it refused: it goes on with that one (a guest who has to give their bank
  -- details gets a fresh link), and no other is made.
  v_same := v.source_type = 'venue_menu_order' AND v.provider = 'paystack' AND EXISTS (
    SELECT 1 FROM public.source_refund_attempts a
    WHERE a.refund_id = v.id AND a.leg_type = 'buyer_refund' AND a.attempt_no = v.active_buyer_attempt_no
      AND a.provider_operation_id IS NOT NULL
      AND a.last_error_code IN ('attention_expired', 'attention_unreachable', 'refund_unanswered'));
  UPDATE public.source_refunds SET
    -- A try's number is used once: the provider would answer a second one with the first one's result.
    active_buyer_attempt_no = CASE WHEN buyer_state = 'failed_terminal' AND NOT v_same THEN 1 + GREATEST(active_buyer_attempt_no, (
      SELECT max(a.attempt_no) FROM public.source_refund_attempts a WHERE a.refund_id = v.id AND a.leg_type = 'buyer_refund')) ELSE active_buyer_attempt_no END,
    active_fee_attempt_no = active_fee_attempt_no + CASE WHEN fee_state = 'failed_terminal' THEN 1 ELSE 0 END,
    provider_refund_id = CASE WHEN buyer_state = 'failed_terminal' AND NOT v_same THEN NULL ELSE provider_refund_id END,
    buyer_state = CASE WHEN buyer_state = 'failed_terminal' THEN 'queued' ELSE buyer_state END,
    fee_state = CASE WHEN fee_state = 'failed_terminal' THEN 'queued' ELSE fee_state END,
    financial_state = CASE WHEN financial_state = 'needs_attention' THEN financial_state ELSE 'pending' END, next_retry_at = now(), 
    -- What was already taken from a payout still needs a person.
    ops_note = CASE WHEN ops_note LIKE 'Refund failed after %' THEN ops_note || ' ' || p_note ELSE p_note END, updated_at = now()
  WHERE id = v.id RETURNING * INTO v;
  -- What is asked for from now on knows that this one is on its way again.
  IF v.buyer_state = 'queued' THEN
    INSERT INTO public.source_refund_events (refund_id, event_key, event_type, from_state, to_state, actor_type, safe_reason_code, created_at)
    VALUES (v.id, 'requeued:' || v.id || ':' || v.active_buyer_attempt_no, 'requested', 'failed_terminal', 'queued', 'operator', 'refund_requeued', clock_timestamp())
    ON CONFLICT (event_key) DO NOTHING;
  END IF;
  RETURN v;
END;
$function$;

-- Admin's Retry of a venue order's refund, once the provider was asked.
CREATE FUNCTION public.issue_5022_admin_refund_retry(p_refund_id uuid, p_reason text, p_actor_user_id uuid, p_actor_email text, p_provider jsonb,
  p_card_min bigint) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND OR v.source_type <> 'venue_menu_order' THEN
    RAISE EXCEPTION 'refund_not_found';
  END IF;
  IF v.provider = 'paystack' AND v.buyer_state = 'failed_terminal' AND v.buyer_refund_requested_cents < p_card_min THEN
    RAISE EXCEPTION 'paystack_refund_below_minimum' USING ERRCODE = 'PT409';
  END IF;
  PERFORM public.issue_5022_order_provider_said(v.source_id, p_provider);
  RETURN public.admin_request_source_refund_action(p_refund_id, 'retry_terminal', p_reason, p_actor_user_id, p_actor_email);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_admin_refund_retry(uuid, text, uuid, text, jsonb, bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_5022_admin_refund_retry(uuid, text, uuid, text, jsonb, bigint) TO service_role;

-- As before, and a link the guest was sent since counts as money on its way.
CREATE OR REPLACE FUNCTION public.issue_5022_till_refund_tell() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v record;
  v_payload jsonb;
  v_told bigint;
BEGIN
  SELECT s.brand_id, s.venue_id, r.source_refund_id, p.id AS payment_id,
    COALESCE(NULLIF(btrim(l.name), ''), 'the venue') AS venue,
    public.issue_5022_exact_money(NEW.amount_minor + NEW.tip_minor, s.currency) AS money,
    COALESCE(p.receipt_email, NULLIF(btrim(o.buyer_email), '')) AS email,
    COALESCE(p.receipt_phone_e164, NULLIF(btrim(o.buyer_phone_e164), '')) AS phone
  INTO STRICT v
  FROM public.venue_till_refunds r
  JOIN public.venue_till_payments p ON p.id = r.payment_id
  JOIN public.venue_till_sales s ON s.id = p.sale_id
  JOIN public.venue_listings l ON l.id = s.venue_id
  LEFT JOIN public.venue_orders o ON o.id = p.carrier_order_id
  WHERE r.id = NEW.refund_id;

  -- A message that cannot be written never undoes the record of the failure:
  -- the check, the Till's list and Admin still show it.
  BEGIN
    PERFORM public.issue_5022_till_refund_tell_team(NEW.refund_id, NEW.id::text, NEW.amount_minor + NEW.tip_minor, NEW.created_at);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_5022 team not told about refund %: %', NEW.refund_id, SQLERRM;
  END;

  -- The guest hears once, and again only if a later try had told them the
  -- money was coming.
  BEGIN
    SELECT max(e.id) INTO v_told FROM public.source_refund_events e
    WHERE e.refund_id = v.source_refund_id AND e.event_key LIKE 'guest-told:%';
    IF (v.email IS NULL AND v.phone IS NULL) OR (v_told IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.source_refund_events e WHERE e.refund_id = v.source_refund_id AND e.id > v_told
        AND e.leg_type = 'buyer_refund' AND e.to_state IN ('provider_pending', 'needs_attention', 'processed'))) THEN
      RETURN NULL;
    END IF;
    v_payload := jsonb_build_object('till_payment_id', v.payment_id, 'till_refund_move_id', NEW.id, 'venue_id', v.venue_id,
      'venue_name', v.venue, 'amount', v.money);
    INSERT INTO public.notification_outbox (category_key, user_id, contact, brand_id, payload, idempotency_key, country_code, status, next_attempt_at)
    SELECT 'buyer_till_refund_failed', NULL, c.contact, v.brand_id, v_payload || jsonb_build_object('channel_hint', c.channel),
      'buyer_till_refund_failed:' || NEW.id || ':' || c.channel,
      CASE WHEN c.channel = 'sms' THEN public.mingla_e164_country(c.contact) END, 'retry_wait', 'infinity'
    FROM (VALUES ('email', v.email), ('sms', v.phone)) c (channel, contact)
    WHERE c.contact IS NOT NULL
    ON CONFLICT (idempotency_key) DO NOTHING;
    UPDATE public.venue_till_refund_moves SET guest_told_at = clock_timestamp() WHERE id = NEW.id;
    INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type)
    VALUES (v.source_refund_id, 'guest-told:' || NEW.id, 'notification_enqueued', 'failed_terminal', 'system');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_5022 guest not told about refund %: %', NEW.refund_id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.authorize_source_refund_attention(p_refund_id uuid, p_user_id uuid, p_attention_token_hash text, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v public.source_refunds%ROWTYPE; v_owned boolean:=false;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v.attention_expires_at IS NULL OR v.attention_expires_at<=p_now THEN
    -- #5022: a venue order's refund is ended by issue_5022_refund_attention_end.
    IF v.source_type='venue_menu_order' THEN RETURN NULL; END IF;
    UPDATE public.source_refunds SET attention_token_hash=NULL,
      attention_token_key_id=NULL,attention_submission_claim_id=NULL,
      attention_submission_claimed_at=NULL,
      attention_submission_claim_expires_at=NULL,
      attention_submission_claim_renewed_at=NULL,ops_status='needs_review',
      last_error_code='attention_expired',updated_at=p_now WHERE id=v.id;
    RETURN NULL;
  END IF;
  IF p_user_id IS NOT NULL THEN
    IF v.source_type='venue_reservation' THEN
      SELECT EXISTS(SELECT 1 FROM public.reservations r
        WHERE r.id=v.subject_id AND r.consumer_user_id=p_user_id) INTO v_owned;
    ELSIF v.source_type='rsvp_contribution' THEN
      SELECT EXISTS(SELECT 1 FROM public.event_rsvp_contributions c
        WHERE c.id=v.subject_id AND c.user_id=p_user_id) INTO v_owned;
    END IF;
  ELSE
    v_owned:=p_attention_token_hash IS NOT NULL
      AND v.attention_token_hash IS NOT NULL
      AND p_attention_token_hash=v.attention_token_hash
      AND split_part(p_attention_token_hash,':',2)=v.attention_token_key_id;
  END IF;
  IF NOT v_owned OR v.provider<>'paystack' OR v.currency<>'NGN'
     OR v.buyer_state<>'needs_attention'
     OR v.attention_action_type<>'paystack_customer_details'
     OR v.attention_completed_at IS NOT NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'refundId',v.id,'sourceType',v.source_type,'sourceId',v.source_id,
    'subjectId',v.subject_id,'brandId',v.brand_id,'provider',v.provider,
    'currency',v.currency,'providerRefundId',v.provider_refund_id,
    'providerReference',v.provider_payment_reference,
    'providerAccountReference',v.provider_account_reference,
    'integrationFingerprint',v.integration_fingerprint,
    'amountCents',v.buyer_refund_requested_cents,
    'attemptNo',v.active_buyer_attempt_no,
    'generation',v.attention_generation,'expiresAt',v.attention_expires_at
  );
END $function$;

CREATE OR REPLACE FUNCTION public.prepare_source_refund_attention_delivery(p_refund_id uuid, p_attention_generation integer, p_attention_token_hash text, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v public.source_refunds%ROWTYPE; v_kid text;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_attention_token_hash !~ '^v1:[a-z0-9_-]{1,16}:[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_attention_hash';
  END IF;
  v_kid:=split_part(p_attention_token_hash,':',2);
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND OR v.provider<>'paystack' OR v.currency<>'NGN'
     OR v.buyer_state<>'needs_attention'
     OR v.attention_action_type<>'paystack_customer_details'
     OR v.attention_generation<>p_attention_generation
     OR v.attention_completed_at IS NOT NULL
     OR v.attention_expires_at IS NULL OR v.attention_expires_at<=p_now THEN
    IF FOUND AND v.attention_expires_at<=p_now
       -- #5022: ended by issue_5022_refund_attention_end.
       AND v.source_type<>'venue_menu_order' THEN
      UPDATE public.source_refunds SET attention_token_hash=NULL,
        attention_token_key_id=NULL,attention_submission_claim_id=NULL,
        attention_submission_claimed_at=NULL,
        attention_submission_claim_expires_at=NULL,
        attention_submission_claim_renewed_at=NULL,ops_status='needs_review',
        last_error_code='attention_expired',updated_at=p_now WHERE id=v.id;
    END IF;
    RETURN jsonb_build_object('deliverable',false);
  END IF;
  IF v.attention_token_hash IS NOT NULL
     AND v.attention_token_hash<>p_attention_token_hash THEN
    RAISE EXCEPTION 'attention_hash_conflict';
  END IF;
  UPDATE public.source_refunds SET
    attention_token_hash=COALESCE(attention_token_hash,p_attention_token_hash),
    attention_token_key_id=COALESCE(attention_token_key_id,v_kid),updated_at=p_now
  WHERE id=v.id RETURNING * INTO v;
  RETURN jsonb_build_object(
    'deliverable',true,'refundId',v.id,'generation',v.attention_generation,
    'keyId',v.attention_token_key_id,'expiresAt',v.attention_expires_at
  );
END $function$;

CREATE OR REPLACE FUNCTION public.cleanup_expired_source_refund_attention(p_now timestamp with time zone DEFAULT now(), p_limit integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_hashes integer:=0; v_claims integer:=0; v_rates integer:=0;
DECLARE v_backlog integer:=0; v_oldest integer:=0; v_current integer:=0; v_previous integer:=0;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_limit<1 OR p_limit>500 THEN RAISE EXCEPTION 'invalid_limit'; END IF;
  WITH expired AS (
    SELECT id FROM public.source_refunds
    WHERE attention_expires_at<=p_now
      -- #5022: a venue order's link and what was sent in with it are cleared
      -- when the refund moves on, or by issue_5022_refund_attention_end.
      AND source_type<>'venue_menu_order'
      AND (attention_token_hash IS NOT NULL OR attention_submission_claim_id IS NOT NULL)
    ORDER BY attention_expires_at,id FOR UPDATE SKIP LOCKED LIMIT p_limit
  ), cleared AS (
    UPDATE public.source_refunds sr SET attention_token_hash=NULL,
      attention_token_key_id=NULL,attention_submission_claim_id=NULL,
      attention_submission_claimed_at=NULL,
      attention_submission_claim_expires_at=NULL,
      attention_submission_claim_renewed_at=NULL,ops_status='needs_review',
      last_error_code='attention_expired',updated_at=p_now
    WHERE sr.id IN (SELECT id FROM expired)
    RETURNING 1
  ) SELECT count(*) INTO v_hashes FROM cleared;
  WITH expired_claims AS (
    SELECT id FROM public.source_refunds
    WHERE attention_submission_claim_expires_at<=p_now
      AND source_type<>'venue_menu_order'
    ORDER BY attention_submission_claim_expires_at,id
    FOR UPDATE SKIP LOCKED LIMIT p_limit
  ), cleared AS (
    UPDATE public.source_refunds sr SET attention_submission_claim_id=NULL,
      attention_submission_claimed_at=NULL,
      attention_submission_claim_expires_at=NULL,
      attention_submission_claim_renewed_at=NULL,updated_at=p_now
    WHERE sr.id IN (SELECT id FROM expired_claims) RETURNING 1
  ) SELECT count(*) INTO v_claims FROM cleared;
  WITH doomed AS (
    SELECT ctid FROM public.source_refund_attention_rate_limits
    WHERE expires_at<=p_now ORDER BY expires_at LIMIT 1000
  ), deleted AS (
    DELETE FROM public.source_refund_attention_rate_limits
    WHERE ctid IN (SELECT ctid FROM doomed) RETURNING 1
  ) SELECT count(*) INTO v_rates FROM deleted;
  SELECT count(*),COALESCE(max(extract(epoch from p_now-attention_expires_at))::integer,0)
    INTO v_backlog,v_oldest FROM public.source_refunds
    WHERE attention_expires_at<=p_now AND attention_token_hash IS NOT NULL
      AND source_type<>'venue_menu_order';
  SELECT count(*) FILTER(WHERE attention_token_key_id IS NOT NULL),
    0 INTO v_current,v_previous FROM public.source_refunds
    WHERE attention_token_hash IS NOT NULL;
  INSERT INTO public.source_refund_attention_cleanup_metrics(
    expired_hashes_cleared,expired_claims_cleared,cleanup_backlog,
    oldest_expired_age_seconds,active_current_kid,active_previous_kid,
    rate_rows_deleted,warning_code
  ) VALUES(
    v_hashes,v_claims,v_backlog,v_oldest,v_current,v_previous,v_rates,
    CASE WHEN v_backlog>0 OR v_oldest>600
      THEN 'source_refund_attention_cleanup_lagging' END
  );
  DELETE FROM public.source_refund_attention_cleanup_metrics
  WHERE run_at<p_now-interval '30 days';
  RETURN jsonb_build_object(
    'source_refund_attention_expired_hashes_cleared',v_hashes,
    'source_refund_attention_expired_claims_cleared',v_claims,
    'source_refund_attention_cleanup_backlog',v_backlog,
    'source_refund_attention_oldest_expired_age_seconds',v_oldest,
    'source_refund_attention_active_current_kid',v_current,
    'source_refund_attention_active_previous_kid',v_previous,
    'source_refund_attention_rate_rows_deleted',v_rates
  );
END $function$;

-- MINGLA-INVARIANT: I-5022-SORTED-REFUND-LEAVES-REVIEW | issue #5022 | A venue order's refund that is sorted leaves the review list, unless the guest may have been paid twice, Mingla's fee is stuck, or a payout has to be put right
CREATE FUNCTION public.issue_5022_refund_review_done() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF COALESCE(NEW.ops_note, '') NOT LIKE 'Refund failed after %' AND NOT EXISTS (
    SELECT 1 FROM public.source_refund_events e
    WHERE e.refund_id = NEW.id AND e.safe_reason_code IN ('refund_paid_by_two_tries', 'refund_paid_after_given_back')) THEN
    NEW.ops_status := 'resolved';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER issue_5022_refund_review_done BEFORE UPDATE OF buyer_state, fee_state ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NEW.ops_status = 'needs_review'
    AND NEW.buyer_state IN ('processed', 'cancelled_no_refund_due') AND NEW.fee_state <> 'failed_terminal'
    AND (OLD.buyer_state <> NEW.buyer_state OR OLD.fee_state <> NEW.fee_state))
  EXECUTE FUNCTION public.issue_5022_refund_review_done();

-- A new failure is not what Admin had sorted. A phone order's that only Admin can
-- close, as the card is closed (I-5022-CARD-CLOSED-IS-FINAL), goes to review too.
CREATE FUNCTION public.issue_5022_refund_failed_anew() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF NEW.ops_status = 'resolved' OR (NOT public.issue_5022_is_till_refund_kind(NEW.refund_kind) AND public.issue_5022_card_refunds_closed(NEW.source_id)) THEN
    NEW.ops_status := 'needs_review';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER issue_5022_refund_failed_anew BEFORE UPDATE OF buyer_state ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NEW.ops_status IN ('none', 'resolved')
    AND NEW.buyer_state = 'failed_terminal' AND OLD.buyer_state <> 'failed_terminal')
  EXECUTE FUNCTION public.issue_5022_refund_failed_anew();
REVOKE ALL ON FUNCTION public.issue_5022_refund_failed_anew() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.issue_5022_refund_attention_end(uuid, integer, timestamp with time zone), public.issue_5022_refund_review_done()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_5022_refund_attention_end(uuid, integer, timestamp with time zone) TO service_role;
