-- Issue #5022: a phone order's refund (cancelled order, sold-out item) that
-- does not go through is told and can be tried again, like one made at the Till.
--
-- 1. However the news comes (refused at once, unanswered for a day, by webhook,
--    or after it was reported as paid) one failure tells the people who can
--    refund at the venue once each, and the guest by email or text. It happens
--    where the refund's state changes, so every path tells them.
-- 2. issue_5022_order_refund_owed is the one rule for what a guest still needs
--    back because a card refund of their order did not go through. The stored
--    venue_orders.refund_failed_minor (so an open Orders screen sees it
--    change), the fill, the alert, Admin's review list and the retry all use
--    it, and whatever changes its answer stores it again
--    (I-5022-ONE-RULE-FOR-WHAT-IS-OWED).
-- 3. issue_5022_order_refund_retry sends that money to the card again: one new
--    try, whoever presses and however often, never more than the guest paid.
-- There is no giving it back another way for phone orders.
-- 4. Refunds that had already failed before this existed are filled in once
--    (issue_5022_order_refund_fill), and the team gets its one alert for each
--    order. Their guests are not written to: some were settled by hand.
-- 5. A refund that another one took the place of leaves Admin's review list
--    once the guest has all their money (I-5022-REPLACED-REFUND-LEAVES-REVIEW).
-- A refund that cannot be sent for a day is looked at by a person for every
-- venue order (schedule_source_refund_retry).

ALTER TABLE public.venue_orders ADD COLUMN refund_failed_minor bigint NOT NULL DEFAULT 0 CHECK (refund_failed_minor >= 0);
CREATE INDEX venue_orders_refund_failed_idx ON public.venue_orders (venue_id, created_at DESC) WHERE refund_failed_minor > 0;
COMMENT ON COLUMN public.venue_orders.refund_failed_minor IS
  '#5022: what the guest still needs back because a card refund of this order did not go through. 0 when there is nothing to try again.';

-- Refunds of an order that were made at the provider and not by Mingla.
CREATE TABLE public.venue_order_outside_refunds (
  provider text NOT NULL CHECK (provider IN ('stripe', 'paystack')),
  provider_refund_id text NOT NULL CHECK (provider_refund_id <> ''),
  order_id uuid NOT NULL REFERENCES public.venue_orders(id) ON DELETE CASCADE,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  failed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_refund_id)
);
CREATE INDEX venue_order_outside_refunds_order_idx ON public.venue_order_outside_refunds (order_id);
ALTER TABLE public.venue_order_outside_refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.venue_order_outside_refunds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.venue_order_outside_refunds TO service_role;
COMMENT ON TABLE public.venue_order_outside_refunds IS
  '#5022: refunds of a phone order made in the provider''s own dashboard. Written by issue_5022_order_outside_refund and, for the past, once by issue_5022_order_refund_fill.';

-- Admin marked this refund as sorted. One that left the list because other
-- refunds took its place is not (issue_5022_order_refund_review_done).
CREATE FUNCTION public.issue_5022_refund_sorted_by_ops(r public.source_refunds) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT r.buyer_state = 'failed_terminal' AND r.ops_status = 'resolved' AND COALESCE((
    SELECT e.safe_reason_code = 'refund_sorted_by_ops' FROM public.source_refund_events e
    WHERE e.refund_id = r.id AND e.safe_reason_code IN ('refund_sorted_by_ops', 'refund_replaced')
    ORDER BY e.id DESC LIMIT 1), true)
$function$;

-- Sorted is sorted: Admin does not offer to send it again either.
CREATE OR REPLACE FUNCTION public.issue_5022_refund_retryable(r public.source_refunds) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  -- A part of it stopped, or Mingla's fee could not be checked and nothing was sent.
  SELECT (r.settled_elsewhere_at IS NULL OR r.fee_state = 'failed_terminal')
    AND (r.buyer_state = 'failed_terminal' OR r.fee_state = 'failed_terminal'
      OR (r.fee_state = 'needs_attention' AND r.buyer_state = 'queued'))
    AND (r.source_type <> 'venue_menu_order' OR r.refund_kind = 'venue_till_refund' OR NOT public.issue_5022_refund_sorted_by_ops(r))
$function$;

-- What the failed refunds of an order leave to give back, before money handed
-- over at the table. asked_at is when the first of them was asked for.
CREATE FUNCTION public.issue_5022_order_refund_left(p_order_id uuid, OUT asked_at timestamptz, OUT minor bigint)
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  WITH r AS (
    SELECT s.*, public.issue_5022_refund_sorted_by_ops(s) AS sorted,
      EXISTS (SELECT 1 FROM public.source_refund_events e WHERE e.event_key = 'order-refund-rest:' || s.id) AS rest
    FROM public.source_refunds s WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id
  ), f AS (
    -- A refund of the rest (below) stands in for the ones that failed before it.
    SELECT min(r.requested_at) AS asked_at, bool_or(NOT public.issue_4490_is_line_refund_kind(r.refund_kind)) AS whole,
      COALESCE(sum(r.buyer_refund_requested_cents) FILTER (WHERE NOT r.rest), 0) AS lines
    FROM r WHERE r.buyer_state = 'failed_terminal' AND NOT r.sorted AND r.refund_kind <> 'venue_till_refund'
  ), given AS (
    -- Paid, still able to be paid, given back at the Till, or sorted by Admin.
    SELECT COALESCE(sum(r.buyer_refund_requested_cents), 0) AS minor,
      COALESCE(sum(r.buyer_refund_requested_cents) FILTER (WHERE r.rest), 0) AS rest,
      COALESCE(sum(r.buyer_refund_requested_cents) FILTER (WHERE r.buyer_state = 'processed'), 0) AS paid
    FROM r WHERE r.sorted OR r.settled_elsewhere_at IS NOT NULL OR r.buyer_state NOT IN ('failed_terminal', 'cancelled_no_refund_due')
  )
  SELECT f.asked_at, GREATEST(0, CASE
      WHEN o.payment_status NOT IN ('paid', 'partial_refund') OR EXISTS (
        -- The bank has the money, or gave it to the guest.
        SELECT 1 FROM public.stripe_disputes d
        WHERE (d.venue_order_id = o.id OR d.stripe_charge_id = o.stripe_charge_id OR d.stripe_payment_intent_id = o.stripe_payment_intent_id)
          AND d.status NOT IN ('won', 'warning_closed')) OR EXISTS (
        SELECT 1 FROM public.paystack_disputes d
        WHERE (d.venue_menu_order_id = o.id OR d.transaction_reference = o.paystack_reference)
          AND NOT (d.is_resolved AND COALESCE(d.resolution, '') = 'declined')) THEN 0
      -- A refund of the whole order is always everything that was left.
      WHEN f.whole THEN o.total_cents - given.minor - outside.ever
      ELSE LEAST(o.total_cents - given.minor - outside.ever, f.lines - given.rest - outside.since) END)::bigint
  FROM f CROSS JOIN given JOIN public.venue_orders o ON o.id = p_order_id
  CROSS JOIN LATERAL (
    SELECT more.minor + COALESCE(sum(x.amount_minor), 0) AS ever,
      more.minor + COALESCE(sum(x.amount_minor) FILTER (WHERE x.created_at >= f.asked_at), 0) AS since
    FROM (SELECT GREATEST(0, o.refunded_amount_cents - given.paid - COALESCE((
        -- One refund reported as paid twice was once added twice.
        SELECT sum(t.buyer_refund_requested_cents) FROM public.source_refund_events e JOIN public.source_refunds t ON t.id = e.refund_id
        WHERE t.source_type = 'venue_menu_order' AND t.source_id = p_order_id AND e.leg_type = 'buyer_refund'
          AND e.from_state = 'processed' AND e.to_state = 'processed'), 0)) AS minor) more
    LEFT JOIN public.venue_order_outside_refunds x ON x.order_id = p_order_id AND NOT x.failed
    GROUP BY more.minor) outside
  WHERE f.asked_at IS NOT NULL
$function$;

-- MINGLA-INVARIANT: I-5022-ONE-RULE-FOR-WHAT-IS-OWED | issue #5022 | What a guest still needs back on an order is worked out here and nowhere else: refund_failed_minor always equals it, and a retry sends exactly it or is refused. It counts every refund (Mingla's, the provider dashboard's, one Admin sorted), cash and card machine money handed over on the same check since, and is 0 while a dispute is open or lost
-- Money handed over at the table goes to the orders of that check that were
-- owed it then, the oldest first, and is counted once.
CREATE FUNCTION public.issue_5022_order_refund_owed(p_order_id uuid) RETURNS bigint
 LANGUAGE plpgsql STABLE SET search_path TO '' AS $function$
DECLARE
  v_left bigint;
  v_order public.venue_orders%ROWTYPE;
  v_orders uuid[];
  v_asked timestamptz[];
  v_owed bigint[];
  v_part bigint;
  t record;
BEGIN
  SELECT l.minor INTO v_left FROM public.issue_5022_order_refund_left(p_order_id) l;
  IF COALESCE(v_left, 0) = 0 THEN
    RETURN 0;
  END IF;
  SELECT * INTO v_order FROM public.venue_orders o WHERE o.id = p_order_id;
  SELECT array_agg(x.id ORDER BY x.asked_at, x.id), array_agg(x.asked_at ORDER BY x.asked_at, x.id), array_agg(x.minor ORDER BY x.asked_at, x.id)
  INTO v_orders, v_asked, v_owed
  FROM (SELECT o.id, l.asked_at, l.minor FROM public.venue_orders o CROSS JOIN LATERAL public.issue_5022_order_refund_left(o.id) l
        WHERE (o.id = p_order_id OR o.session_id = v_order.session_id) AND l.minor > 0) x;
  FOR t IN
    SELECT r.created_at, r.amount_minor + r.tip_minor AS minor
    FROM public.venue_till_refunds r JOIN public.venue_till_payments p ON p.id = r.payment_id
    JOIN public.venue_till_sales s ON s.id = p.sale_id
    WHERE r.method IN ('cash', 'own_machine') AND r.created_at >= v_asked[1]
      AND (s.session_id = v_order.session_id OR p.id = v_order.till_payment_id)
    ORDER BY r.created_at, r.id
  LOOP
    FOR i IN 1 .. array_length(v_orders, 1) LOOP
      CONTINUE WHEN v_asked[i] > t.created_at;
      v_part := LEAST(v_owed[i], t.minor);
      v_owed[i] := v_owed[i] - v_part;
      t.minor := t.minor - v_part;
    END LOOP;
  END LOOP;
  RETURN v_owed[array_position(v_orders, p_order_id)];
END;
$function$;

-- MINGLA-INVARIANT: I-5022-ORDER-REFUND-ALERT-OPENS | issue #5022 | The alert about an order's failed refund goes only to people who may refund at the venue and may open its orders. The brand's owner is always one (tg_brand_team_members_removal_guard keeps that row)
-- Whoever may refund a venue's orders: the owner, admins and finance manager,
-- and staff given both that right and its orders there. Staff who may refund
-- but not see orders are left out, as the alert's order would not open for
-- them. Never the Till device itself.
CREATE FUNCTION public.issue_5022_venue_refund_people(p_venue_id uuid) RETURNS SETOF uuid
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT DISTINCT m.user_id
  FROM public.venue_listings v JOIN public.brand_team_members m ON m.brand_id = v.brand_id
  WHERE v.id = p_venue_id AND m.user_id IS NOT NULL AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
    AND m.granted_via IS DISTINCT FROM 'mingla_admin'
    AND public.issue_4490_can_manage_money(v.id, m.user_id)
    AND (public.biz_is_brand_member_for_read(v.brand_id, m.user_id)
      OR public.issue_4490_user_has_venue_capability(v.id, m.user_id, 'restaurant.view_orders')
      OR public.issue_4490_user_has_venue_capability(v.id, m.user_id, 'restaurant.manage_orders'))
    AND NOT public.issue_4490_is_till_device(v.id, m.user_id)
$function$;

-- Still true at the moment a message leaves: that failure is the last thing
-- that happened, and the guest is still owed the money.
CREATE FUNCTION public.issue_5022_order_refund_notice_due(p_event_id bigint) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.source_refund_events e
    JOIN public.source_refunds r ON r.id = e.refund_id
    JOIN public.venue_orders o ON o.id = r.source_id
    WHERE e.id = p_event_id AND r.source_type = 'venue_menu_order' AND r.buyer_state = 'failed_terminal' AND o.refund_failed_minor > 0)
$function$;

-- One failure, one alert for each person who may refund there: p_event is its key.
CREATE FUNCTION public.issue_5022_order_refund_tell_team(p_order_id uuid, p_event_id bigint, p_minor bigint) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  PERFORM public.host_moment_say_v1('refund_stuck', v.brand_id, u, 'order:' || COALESCE(p_event_id::text, v.id::text), 'till_failed',
    jsonb_build_object('check and venue', concat_ws(' at ', NULLIF(btrim(COALESCE(v.current_label, v.spot_label_at_order, '')), ''),
      COALESCE(NULLIF(btrim(l.name), ''), 'the venue')), 'amount', public.issue_5022_exact_money(p_minor, v.currency)),
    'mingla-business://venue/' || v.venue_id || '/orders/' || v.id,
    jsonb_build_object('venueId', v.venue_id, 'orderId', v.id), now())
  FROM public.venue_orders v JOIN public.venue_listings l ON l.id = v.venue_id
  CROSS JOIN LATERAL public.issue_5022_venue_refund_people(v.venue_id) u
  WHERE v.id = p_order_id;
END;
$function$;

-- MINGLA-INVARIANT: I-5022-REPLACED-REFUND-LEAVES-REVIEW | issue #5022 | A failed refund of an order leaves the review list when, and only when, the guest has all of its money another way, comes back to it if that stops being so, and stays while the guest may have been paid twice, a payout has to be put right or a dispute is open
-- The caller holds the order.
CREATE FUNCTION public.issue_5022_order_refund_review_done(p_order_id uuid, p_owed bigint) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  r record;
BEGIN
  IF p_owed > 0 THEN
    UPDATE public.source_refunds s SET ops_status = 'needs_review', updated_at = now()
    WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id AND s.refund_kind <> 'venue_till_refund'
      AND s.buyer_state = 'failed_terminal' AND s.ops_status = 'resolved' AND NOT public.issue_5022_refund_sorted_by_ops(s);
    RETURN;
  END IF;
  -- Paid, not only on its way or held by the bank.
  IF EXISTS (SELECT 1 FROM public.source_refunds s
      WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id
        AND s.buyer_state NOT IN ('processed', 'failed_terminal', 'cancelled_no_refund_due'))
     OR EXISTS (SELECT 1 FROM public.stripe_disputes d JOIN public.venue_orders o ON o.id = p_order_id
      WHERE (d.venue_order_id = o.id OR d.stripe_charge_id = o.stripe_charge_id OR d.stripe_payment_intent_id = o.stripe_payment_intent_id)
        AND d.status NOT IN ('won', 'warning_closed', 'lost'))
     OR EXISTS (SELECT 1 FROM public.paystack_disputes d JOIN public.venue_orders o ON o.id = p_order_id
      WHERE (d.venue_menu_order_id = o.id OR d.transaction_reference = o.paystack_reference) AND NOT d.is_resolved) THEN
    RETURN;
  END IF;
  FOR r IN
    SELECT s.id FROM public.source_refunds s
    WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id AND s.refund_kind <> 'venue_till_refund'
      AND s.buyer_state = 'failed_terminal' AND s.ops_status = 'needs_review'
      AND COALESCE(s.ops_note, '') NOT LIKE 'Refund failed after %'
      AND NOT EXISTS (SELECT 1 FROM public.source_refund_events e
        WHERE e.refund_id = s.id AND e.safe_reason_code IN ('refund_paid_by_two_tries', 'refund_paid_after_given_back'))
  LOOP
    INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type, safe_reason_code)
    VALUES (r.id, 'refund-replaced:' || r.id || ':' || gen_random_uuid(), 'ops_resolved', 'failed_terminal', 'system', 'refund_replaced');
    UPDATE public.source_refunds SET ops_status = 'resolved', updated_at = now() WHERE id = r.id;
  END LOOP;
END;
$function$;

-- Works out what an order's guest is still owed and stores it. Everything that
-- can change the answer ends here. Money owed again (a dispute the venue won)
-- tells the team, unless they heard about that failure already.
CREATE FUNCTION public.issue_5022_order_refund_store(p_order_id uuid) RETURNS bigint
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_was bigint;
  v_owed bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.source_refunds r WHERE r.source_type = 'venue_menu_order' AND r.source_id = p_order_id
      AND r.refund_kind <> 'venue_till_refund' AND r.buyer_state = 'failed_terminal')
     AND NOT EXISTS (SELECT 1 FROM public.venue_orders o WHERE o.id = p_order_id AND o.refund_failed_minor > 0) THEN
    RETURN 0;
  END IF;
  -- Two changes to one order can come at once: the second counts the first.
  SELECT o.refund_failed_minor INTO v_was FROM public.venue_orders o WHERE o.id = p_order_id FOR NO KEY UPDATE;
  v_owed := public.issue_5022_order_refund_owed(p_order_id);
  UPDATE public.venue_orders SET refund_failed_minor = v_owed WHERE id = p_order_id AND refund_failed_minor <> v_owed;
  PERFORM public.issue_5022_order_refund_review_done(p_order_id, v_owed);
  IF v_was = 0 AND v_owed > 0 THEN
    BEGIN
      PERFORM public.issue_5022_order_refund_tell_team(p_order_id, (
        SELECT max(e.id) FROM public.source_refund_events e JOIN public.source_refunds f ON f.id = e.refund_id
        WHERE f.source_type = 'venue_menu_order' AND f.source_id = p_order_id AND f.refund_kind <> 'venue_till_refund'
          AND f.buyer_state = 'failed_terminal' AND e.leg_type = 'buyer_refund' AND e.to_state = 'failed_terminal'), v_owed);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_5022 team not told about order %: %', p_order_id, SQLERRM;
    END;
  END IF;
  RETURN v_owed;
END;
$function$;

-- I-5022-ORDER-REFUND-FAILURE-TOLD (#5022): enforced here, checked by
-- issue_5022_order_refund_failed.implementor.pg17.test.sql.
CREATE FUNCTION public.issue_5022_order_refund_moved() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v record;
  v_owed bigint;
  v_event bigint;
  v_told bigint;
BEGIN
  v_owed := public.issue_5022_order_refund_store(NEW.source_id);
  IF TG_OP = 'INSERT' OR NEW.buyer_state <> 'failed_terminal' OR OLD.buyer_state = 'failed_terminal' OR v_owed = 0 THEN
    RETURN NULL;
  END IF;
  SELECT max(e.id) INTO v_event FROM public.source_refund_events e
  WHERE e.refund_id = NEW.id AND e.leg_type = 'buyer_refund' AND e.to_state = 'failed_terminal';
  IF v_event IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT o.id, o.brand_id, o.venue_id, COALESCE(NULLIF(btrim(l.name), ''), 'the venue') AS venue,
    public.issue_5022_exact_money(LEAST(NEW.buyer_refund_requested_cents, v_owed), o.currency) AS money,
    NULLIF(btrim(o.buyer_email), '') AS email,
    NULLIF(btrim(o.buyer_phone_e164), '') AS phone
  INTO v
  FROM public.venue_orders o JOIN public.venue_listings l ON l.id = o.venue_id WHERE o.id = NEW.source_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- A message that cannot be written never undoes the record of the failure.
  BEGIN
    PERFORM public.issue_5022_order_refund_tell_team(v.id, v_event, LEAST(NEW.buyer_refund_requested_cents, v_owed));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_5022 team not told about refund %: %', NEW.id, SQLERRM;
  END;

  -- The guest hears once, and again only if a later try had told them the
  -- money was coming.
  BEGIN
    SELECT max(e.id) INTO v_told FROM public.source_refund_events e
    WHERE e.refund_id = NEW.id AND e.event_key LIKE 'guest-told:%';
    IF (v.email IS NULL AND v.phone IS NULL) OR (v_told IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.source_refund_events e WHERE e.refund_id = NEW.id AND e.id > v_told AND e.leg_type = 'buyer_refund'
        AND e.to_state IN ('provider_pending', 'needs_attention', 'processed'))) THEN
      RETURN NULL;
    END IF;
    INSERT INTO public.notification_outbox (category_key, user_id, contact, brand_id, payload, idempotency_key, country_code, status, next_attempt_at)
    SELECT 'buyer_till_refund_failed', NULL, c.contact, v.brand_id,
      jsonb_build_object('venue_order_id', v.id, 'refund_event_id', v_event, 'venue_id', v.venue_id, 'venue_name', v.venue,
        'amount', v.money, 'channel_hint', c.channel),
      'buyer_till_refund_failed:order:' || v_event || ':' || c.channel,
      CASE WHEN c.channel = 'sms' THEN public.mingla_e164_country(c.contact) END, 'retry_wait', 'infinity'
    FROM (VALUES ('email', v.email), ('sms', v.phone)) c (channel, contact)
    WHERE c.contact IS NOT NULL
    ON CONFLICT (idempotency_key) DO NOTHING;
    INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type)
    VALUES (NEW.id, 'guest-told:' || v_event, 'notification_enqueued', 'failed_terminal', 'system');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_5022 guest not told about refund %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER issue_5022_order_refund_moved AFTER UPDATE OF buyer_state ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NEW.refund_kind <> 'venue_till_refund'
    AND OLD.buyer_state IS DISTINCT FROM NEW.buyer_state)
  EXECUTE FUNCTION public.issue_5022_order_refund_moved();
CREATE TRIGGER issue_5022_order_refund_made AFTER INSERT ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NEW.refund_kind <> 'venue_till_refund')
  EXECUTE FUNCTION public.issue_5022_order_refund_moved();

-- Everything else that changes what is owed: what Admin does with a failed
-- refund, a refund made at the Till, the order's own money and check, money
-- handed over at the table, a bank dispute and a refund made in the dashboard.
CREATE FUNCTION public.issue_5022_order_owed_changed() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF TG_TABLE_NAME = 'source_refunds' THEN
    PERFORM public.issue_5022_order_refund_store(NEW.source_id);
  ELSIF TG_TABLE_NAME = 'venue_orders' THEN
    PERFORM public.issue_5022_order_refund_store(NEW.id);
  ELSIF TG_TABLE_NAME = 'venue_order_outside_refunds' THEN
    PERFORM public.issue_5022_order_refund_store(NEW.order_id);
  ELSIF TG_TABLE_NAME = 'venue_till_refunds' THEN
    PERFORM public.issue_5022_order_refund_store(x.id) FROM (
      SELECT o.id FROM public.venue_till_payments p JOIN public.venue_till_sales s ON s.id = p.sale_id
      JOIN public.venue_orders o ON o.session_id = s.session_id OR o.till_payment_id = p.id
      WHERE p.id = NEW.payment_id ORDER BY o.id) x;
  ELSIF TG_TABLE_NAME = 'stripe_disputes' THEN
    PERFORM public.issue_5022_order_refund_store(x.id) FROM (
      SELECT o.id FROM public.venue_orders o WHERE o.id = NEW.venue_order_id OR o.stripe_charge_id = NEW.stripe_charge_id
        OR o.stripe_payment_intent_id = NEW.stripe_payment_intent_id ORDER BY o.id) x;
  ELSE
    PERFORM public.issue_5022_order_refund_store(x.id) FROM (
      SELECT o.id FROM public.venue_orders o WHERE o.id = NEW.venue_menu_order_id
        OR o.paystack_reference = NEW.transaction_reference ORDER BY o.id) x;
  END IF;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER issue_5022_order_owed_ops AFTER UPDATE OF ops_status ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NEW.refund_kind <> 'venue_till_refund'
    AND OLD.ops_status IS DISTINCT FROM NEW.ops_status AND NEW.buyer_state = 'failed_terminal' AND OLD.buyer_state = 'failed_terminal')
  EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_till AFTER UPDATE OF buyer_state ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NEW.refund_kind = 'venue_till_refund'
    AND OLD.buyer_state IS DISTINCT FROM NEW.buyer_state)
  EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_money AFTER UPDATE OF total_cents, refunded_amount_cents, payment_status, session_id, till_payment_id
  ON public.venue_orders
  FOR EACH ROW WHEN ((OLD.total_cents, OLD.refunded_amount_cents, OLD.payment_status, OLD.session_id, OLD.till_payment_id)
    IS DISTINCT FROM (NEW.total_cents, NEW.refunded_amount_cents, NEW.payment_status, NEW.session_id, NEW.till_payment_id))
  EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_table AFTER INSERT ON public.venue_till_refunds
  FOR EACH ROW WHEN (NEW.method IN ('cash', 'own_machine'))
  EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_stripe_dispute AFTER INSERT OR UPDATE OF status, venue_order_id ON public.stripe_disputes
  FOR EACH ROW EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_paystack_dispute AFTER INSERT OR UPDATE OF status, resolution, is_resolved, venue_menu_order_id
  ON public.paystack_disputes
  FOR EACH ROW EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_outside AFTER INSERT OR UPDATE OF failed ON public.venue_order_outside_refunds
  FOR EACH ROW EXECUTE FUNCTION public.issue_5022_order_owed_changed();

-- A refund of a phone order that somebody made in the provider's dashboard.
-- News of it may come twice or in any order; one that failed stays failed.
-- True when the payment is a phone order's.
CREATE FUNCTION public.issue_5022_order_outside_refund(p_provider text, p_payment_reference text, p_account text,
  p_provider_refund_id text, p_amount_minor bigint, p_currency text, p_failed boolean) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_order uuid;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(p_payment_reference, '') = '' OR COALESCE(p_provider_refund_id, '') = '' OR COALESCE(p_amount_minor, 0) <= 0 THEN
    RETURN false;
  END IF;
  SELECT o.id INTO v_order FROM public.venue_orders o
  WHERE o.money_path = 'mingla' AND COALESCE(o.provider, 'stripe') = p_provider
    AND (p_currency IS NULL OR lower(o.currency) = lower(p_currency)) AND p_amount_minor <= o.total_cents
    AND CASE p_provider WHEN 'stripe' THEN (o.stripe_account_id IS NULL OR o.stripe_account_id = p_account)
          AND (o.stripe_payment_intent_id = p_payment_reference OR o.stripe_charge_id = p_payment_reference)
        ELSE o.paystack_reference = p_payment_reference OR o.stripe_payment_intent_id = p_payment_reference END
  ORDER BY o.id LIMIT 1;
  IF v_order IS NULL THEN
    RETURN false;
  END IF;
  -- One of Mingla's own is already counted.
  IF NOT EXISTS (SELECT 1 FROM public.source_refund_attempts a JOIN public.source_refunds r ON r.id = a.refund_id
      WHERE r.source_type = 'venue_menu_order' AND r.source_id = v_order AND a.provider_operation_id = p_provider_refund_id) THEN
    INSERT INTO public.venue_order_outside_refunds (provider, provider_refund_id, order_id, amount_minor, failed)
    VALUES (p_provider, p_provider_refund_id, v_order, p_amount_minor, COALESCE(p_failed, false))
    ON CONFLICT (provider, provider_refund_id) DO UPDATE SET failed = true WHERE EXCLUDED.failed AND NOT venue_order_outside_refunds.failed;
  END IF;
  RETURN true;
END;
$function$;

-- What failed before this column existed, worked out once by the same rule.
-- Running it again changes nothing: a filled order is skipped, and an alert
-- has one key.
CREATE FUNCTION public.issue_5022_order_refund_fill() RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_order uuid;
  v_orders uuid[];
  v_filled integer := 0;
BEGIN
  SELECT array_agg(DISTINCT r.source_id ORDER BY r.source_id) INTO v_orders
  FROM public.source_refunds r JOIN public.venue_orders o ON o.id = r.source_id
  WHERE r.source_type = 'venue_menu_order' AND r.refund_kind <> 'venue_till_refund' AND r.buyer_state = 'failed_terminal'
    AND o.refund_failed_minor = 0;
  IF v_orders IS NULL THEN
    RETURN 0;
  END IF;
  -- Refunds made in the provider's dashboard until now are only in the webhooks we kept.
  WITH said AS (
    SELECT e.provider, e.created_at, CASE e.provider WHEN 'paystack' THEN e.payload->'data' ELSE e.payload#>'{data,object}' END AS d, e.type
    FROM public.payment_webhook_events e
    WHERE e.type IN ('refund.created', 'refund.updated', 'refund.failed', 'charge.refund.updated', 'refund.pending', 'refund.processing', 'refund.processed')
  ), outside AS (
    SELECT s.provider, s.d->>'id' AS id, o.id AS order_id, s.d->>'amount' AS amount, s.created_at,
      s.type = 'refund.failed' OR COALESCE(s.d->>'status', '') IN ('failed', 'canceled') AS failed, o.total_cents
    FROM said s JOIN public.venue_orders o ON o.id = ANY (v_orders) AND COALESCE(o.provider, 'stripe') = s.provider
      AND CASE s.provider WHEN 'paystack' THEN o.paystack_reference = COALESCE(s.d->>'transaction_reference', s.d#>>'{transaction,reference}')
        ELSE o.stripe_payment_intent_id = s.d->>'payment_intent' OR o.stripe_charge_id = s.d->>'charge' END
    WHERE s.d#>>'{metadata,source_refund_id}' IS NULL AND COALESCE(s.d->>'merchant_note', '') NOT ILIKE 'mingla_source_refund:%'
      AND COALESCE(s.d->>'id', '') <> '' AND s.d->>'amount' ~ '^[1-9][0-9]{0,8}$'
      AND NOT EXISTS (SELECT 1 FROM public.source_refund_attempts a WHERE a.provider_operation_id = s.d->>'id')
  )
  INSERT INTO public.venue_order_outside_refunds (provider, provider_refund_id, order_id, amount_minor, failed, created_at)
  SELECT x.provider, x.id, min(x.order_id::text)::uuid, max(x.amount::bigint), bool_or(x.failed), min(x.created_at)
  FROM outside x WHERE x.amount::bigint <= x.total_cents GROUP BY x.provider, x.id
  ON CONFLICT (provider, provider_refund_id) DO NOTHING;
  FOREACH v_order IN ARRAY v_orders LOOP
    IF public.issue_5022_order_refund_store(v_order) > 0 THEN
      v_filled := v_filled + 1;
    END IF;
  END LOOP;
  RETURN v_filled;
END;
$function$;

-- Refunds are locked before their order, as news from the provider does.
CREATE FUNCTION public.issue_5022_order_refund_retry(p_order_id uuid, p_actor uuid, p_client_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_order public.venue_orders%ROWTYPE;
  r public.source_refunds%ROWTYPE;
  v_by uuid := p_actor;
  v_first uuid;
  v_owed bigint;
  v_left bigint;
  v_again uuid[] := '{}';
  v_pin boolean;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_client_request_id IS NULL THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_order FROM public.venue_orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_pin := public.issue_4490_pin_gate(v_order.venue_id, p_actor);
  IF NOT v_pin AND NOT public.issue_4490_can_manage_money(v_order.venue_id, p_actor) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.source_refunds s WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id ORDER BY s.id FOR UPDATE;
  PERFORM 1 FROM public.venue_orders o WHERE o.id = p_order_id FOR UPDATE;
  v_owed := public.issue_5022_order_refund_owed(p_order_id);
  -- One request, one try.
  IF EXISTS (SELECT 1 FROM public.source_refund_events e WHERE e.event_key = 'order-refund-retry:' || p_order_id || ':' || p_client_request_id) THEN
    RETURN jsonb_build_object('orderId', p_order_id, 'refundFailedMinor', v_owed, 'replayed', true);
  END IF;
  IF v_owed <= 0 THEN
    RAISE EXCEPTION 'order_refund_not_failed' USING ERRCODE = 'PT409';
  END IF;
  -- As a refund decision: on a Till device, the fresh PIN of someone who may
  -- refund here, used once.
  IF v_pin THEN
    v_by := public.issue_4490_pin_step_up_take(v_order.venue_id, NULL, p_actor, 'refund', p_order_id::text,
      'refund_retry:' || p_client_request_id::text, true);
  END IF;
  v_left := v_owed;
  FOR r IN SELECT s.* FROM public.source_refunds s
           WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id AND s.refund_kind <> 'venue_till_refund'
             AND s.buyer_state = 'failed_terminal' AND NOT public.issue_5022_refund_sorted_by_ops(s)
           -- The refund of the whole order first: it takes in failed items.
           ORDER BY public.issue_4490_is_line_refund_kind(s.refund_kind), s.requested_at, s.id LOOP
    CONTINUE WHEN r.buyer_refund_requested_cents > v_left;
    v_again := v_again || r.id;
    v_left := v_left - r.buyer_refund_requested_cents;
  END LOOP;
  IF v_left = 0 THEN
    FOREACH v_first IN ARRAY v_again LOOP
      PERFORM public.issue_5022_refund_requeue(v_first, 'Tried again in Orders');
    END LOOP;
    v_first := v_again[1];
  ELSE
    -- The failed refunds do not add up to what is owed now (part of it went
    -- back since): exactly that goes back as one refund of its own.
    v_first := (public.issue_4490_venue_order_mint_partial_refund(p_order_id, v_owed, v_by,
      'The rest of a refund that did not go through', p_client_request_id::text)->>'refundId')::uuid;
    INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type, safe_reason_code)
    VALUES (v_first, 'order-refund-rest:' || v_first, 'requested', 'queued', 'operator', 'order_refund_rest');
    PERFORM public.issue_5022_order_refund_store(p_order_id);
  END IF;
  INSERT INTO public.source_refund_events (refund_id, event_key, event_type, from_state, to_state, actor_type, safe_reason_code, safe_payload)
  VALUES (v_first, 'order-refund-retry:' || p_order_id || ':' || p_client_request_id, 'requested', 'failed_terminal', 'queued', 'operator',
    'order_refund_retried', jsonb_build_object('by_user_id', v_by, 'amount_minor', v_owed));
  RETURN jsonb_build_object('orderId', p_order_id, 'refundFailedMinor',
    (SELECT o.refund_failed_minor FROM public.venue_orders o WHERE o.id = p_order_id), 'replayed', false);
END;
$function$;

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
    -- #5022: a venue order's refund that cannot be sent for a day is looked at by a person.
    ops_status=CASE WHEN source_type='venue_menu_order' AND ops_status='none'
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

REVOKE ALL ON FUNCTION public.issue_5022_order_refund_owed(uuid), public.issue_5022_order_refund_left(uuid),
  public.issue_5022_refund_sorted_by_ops(public.source_refunds), public.issue_5022_order_refund_store(uuid),
  public.issue_5022_order_owed_changed(), public.issue_5022_order_outside_refund(text, text, text, text, bigint, text, boolean),
  public.issue_5022_venue_refund_people(uuid), public.issue_5022_order_refund_notice_due(bigint), public.issue_5022_order_refund_moved(),
  public.issue_5022_order_refund_tell_team(uuid, bigint, bigint), public.issue_5022_order_refund_review_done(uuid, bigint),
  public.issue_5022_order_refund_fill(), public.issue_5022_order_refund_retry(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_5022_order_refund_notice_due(bigint), public.issue_5022_order_refund_retry(uuid, uuid, uuid),
  public.issue_5022_order_outside_refund(text, text, text, text, bigint, text, boolean) TO service_role;

SELECT public.issue_5022_order_refund_fill();
