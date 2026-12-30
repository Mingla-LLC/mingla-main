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
--    try, whoever presses and however often, never more than the guest paid,
--    and only once the provider was asked what it has already given back
--    (I-5022-ASK-BEFORE-TRYING-AGAIN).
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

ALTER TABLE public.venue_orders ADD COLUMN refund_checking boolean NOT NULL DEFAULT false;
CREATE INDEX venue_orders_refund_checking_idx ON public.venue_orders (venue_id, created_at DESC) WHERE refund_checking;
COMMENT ON COLUMN public.venue_orders.refund_checking IS
  '#5022: the provider was asked about a card refund of this order and has not said yet what became of it (issue_5022_refund_checking).';

ALTER TABLE public.venue_orders ADD COLUMN refund_card_closed boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.venue_orders.refund_card_closed IS
  '#5022: Stripe takes no more refunds of this order''s payment, so what is owed can only go back another way (issue_5022_card_refunds_closed).';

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

-- MINGLA-INVARIANT: I-5022-CARD-CLOSED-IS-FINAL | issue #5022 | Once a refund that Stripe had made of a payment fails, Stripe refuses every later one of that payment, for any amount. From then on nothing offers, accepts or sends another card refund of it; what is owed stays owed until it was given back another way
-- True when Stripe made a refund of it that failed, by Mingla or in the
-- dashboard, or once Stripe refused one for that reason (card_refunds_closed).
-- Not for a refund that Stripe never made, has not answered about, or that was
-- called off while it waited for the guest; one called off in the dashboard
-- counts all the same. Never for Paystack. Every payment has one order.
CREATE FUNCTION public.issue_5022_card_refunds_closed(p_order_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT EXISTS (SELECT 1 FROM public.venue_order_outside_refunds d WHERE d.order_id = p_order_id AND d.provider = 'stripe' AND d.failed)
    OR EXISTS (SELECT 1 FROM public.source_refunds r JOIN public.source_refund_attempts a ON a.refund_id = r.id AND a.leg_type = 'buyer_refund'
      WHERE r.source_type = 'venue_menu_order' AND r.source_id = p_order_id AND r.provider = 'stripe'
        AND a.provider_operation_id IS NOT NULL AND a.provider_status = 'failed_terminal'
        AND NOT EXISTS (SELECT 1 FROM public.source_refund_events e WHERE e.attempt_id = a.id
          AND (e.safe_reason_code IN ('attention_expired', 'attention_unreachable') OR e.provider_event_type = 'refund.canceled')))
    OR EXISTS (SELECT 1 FROM public.source_refunds r JOIN public.source_refund_events e ON e.refund_id = r.id
      WHERE r.source_type = 'venue_menu_order' AND r.source_id = p_order_id AND r.provider = 'stripe'
        AND e.safe_reason_code IN ('card_refunds_closed', 'refund_second_try_failed'))
$function$;

-- Admin marked this refund as sorted. One that left the list because other
-- refunds took its place is not (issue_5022_order_refund_review_done), and one
-- that was made at the Till is sorted there.
CREATE FUNCTION public.issue_5022_refund_sorted_by_ops(r public.source_refunds) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  -- Not read from ops_status: a review of Mingla's fee may open and close since.
  SELECT r.buyer_state = 'failed_terminal' AND NOT public.issue_5022_is_till_refund_kind(r.refund_kind)
    AND CASE WHEN EXISTS (SELECT 1 FROM public.source_refund_events e
        WHERE e.refund_id = r.id AND e.safe_reason_code IN ('refund_sorted_by_ops', 'refund_replaced', 'refund_reopened'))
      THEN COALESCE(public.issue_5022_refund_guest_settled(r.id) = 'refund_sorted_by_ops', false)
      ELSE r.ops_status = 'resolved' END
$function$;

-- Sorted is sorted: Admin does not offer to send it again either, nor what Stripe refuses for good.
CREATE OR REPLACE FUNCTION public.issue_5022_refund_retryable(r public.source_refunds) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  -- A part of it stopped, or Mingla's fee could not be checked and nothing was sent.
  SELECT (r.settled_elsewhere_at IS NULL OR r.fee_state = 'failed_terminal')
    AND (r.buyer_state = 'failed_terminal' OR r.fee_state = 'failed_terminal'
      OR (r.fee_state = 'needs_attention' AND r.buyer_state = 'queued'))
    AND (r.source_type <> 'venue_menu_order' OR public.issue_5022_is_till_refund_kind(r.refund_kind) OR NOT public.issue_5022_refund_sorted_by_ops(r))
    AND NOT (r.source_type = 'venue_menu_order' AND r.buyer_state = 'failed_terminal' AND public.issue_5022_card_refunds_closed(r.source_id))
$function$;

-- MINGLA-INVARIANT: I-5022-ONE-RULE-FOR-WHAT-IS-OWED | issue #5022 | What a guest still needs back on an order is worked out here and nowhere else, from rows of that order only: its refunds, its payment's dashboard refunds and disputes, what Admin decided, and money given back on the Till payment it carries. refund_failed_minor always equals it, and a retry sends exactly it or is refused
-- The order's money in the order it moved:
--   * a refund that failed is owed, from the moment it failed;
--   * a refund asked for in its place (of the whole order, or of the rest)
--     stands in for what had failed before it;
--   * money that went back on the same payment after it failed counts towards
--     it, the oldest failure first;
--   * one that Admin sorted, or the Till gave back another way, is over, and
--     what was left of it was given by hand.
-- Money that went back before a refund failed may have been for something
-- else, so it only lowers p_room: what the payment has left to give back. It
-- is 0 while the bank holds the money.
-- p_ids and p_lefts: every refund that failed and what is left of it.
-- p_as_failed: this one is looked at as if it had not been sent yet.
CREATE FUNCTION public.issue_5022_order_refund_ledger(p_order_id uuid, p_as_failed uuid,
  OUT p_room bigint, OUT p_ids uuid[], OUT p_lefts bigint[])
 LANGUAGE plpgsql STABLE SET search_path TO '' AS $function$
DECLARE
  o public.venue_orders%ROWTYPE;
  t record;
  v_minor bigint;
  v_part bigint;
  v_over uuid[] := '{}';
  i integer;
BEGIN
  p_room := 0;
  p_ids := '{}';
  p_lefts := '{}';
  SELECT * INTO o FROM public.venue_orders x WHERE x.id = p_order_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  p_room := o.total_cents - COALESCE((
    SELECT sum(s.buyer_refund_requested_cents) FROM public.source_refunds s
    WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id AND s.id IS DISTINCT FROM p_as_failed
      AND s.buyer_state NOT IN ('failed_terminal', 'cancelled_no_refund_due')), 0);
  FOR t IN
    WITH r AS (
      SELECT s.id, s.refund_kind, s.requested_at, s.buyer_refund_requested_cents AS minor, s.settled_elsewhere_at,
        s.buyer_state = 'failed_terminal' OR s.id = p_as_failed OR s.settled_elsewhere_at IS NOT NULL AS failed,
        s.buyer_state = 'cancelled_no_refund_due' AND s.settled_elsewhere_at IS NULL AS never,
        s.refund_kind <> 'venue_till_refund' AND public.issue_5022_refund_sorted_by_ops(s) AS sorted, s.provider_state_at, s.updated_at,
        (SELECT e.created_at FROM public.source_refund_events e WHERE e.event_key = 'order-refund-rest:' || s.id) AS rest_at,
        -- The last time the provider had it on its way.
        (SELECT max(e.id) FROM public.source_refund_events e WHERE e.refund_id = s.id AND e.leg_type = 'buyer_refund'
           AND e.event_type <> 'ops_escalated' AND e.to_state IN ('provider_pending', 'needs_attention', 'processed')) AS live_id
      FROM public.source_refunds s WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id
    ), f AS (
      SELECT r.*, CASE WHEN r.rest_at IS NOT NULL AND r.live_id IS NULL THEN r.rest_at ELSE COALESCE((
        -- Since its first failure after that. Stripe says when it happened; we may hear later.
        SELECT GREATEST(LEAST(e.created_at, (
            SELECT to_timestamp((w.payload->>'created')::numeric) FROM public.payment_webhook_events w
            WHERE w.stripe_event_id = e.provider_event_id AND w.payload->>'created' ~ '^[0-9]{9,11}$')), r.requested_at)
        FROM public.source_refund_events e
        WHERE e.refund_id = r.id AND e.leg_type = 'buyer_refund' AND e.to_state = 'failed_terminal' AND e.id > COALESCE(r.live_id, 0)
        ORDER BY e.id LIMIT 1),
        CASE WHEN r.id = p_as_failed THEN COALESCE(r.rest_at, r.requested_at) ELSE COALESCE(r.provider_state_at, r.updated_at) END) END AS since
      FROM r WHERE r.failed
    )
    SELECT x.at, x.n, x.id, x.minor FROM (
      SELECT f.since AS at, 1 AS n, f.id, f.minor::bigint AS minor FROM f
      UNION ALL -- in the place of what failed before: all of it, or that much of it
      SELECT COALESCE(r.rest_at, r.requested_at), 2, r.id, CASE WHEN r.rest_at IS NOT NULL THEN r.minor END FROM r
      WHERE NOT r.never AND (r.rest_at IS NOT NULL
        OR (r.refund_kind <> 'venue_till_refund' AND NOT public.issue_4490_is_line_refund_kind(r.refund_kind)))
      UNION ALL -- refunds made in the provider's dashboard
      SELECT d.created_at, 3, NULL, d.amount_minor FROM public.venue_order_outside_refunds d WHERE d.order_id = p_order_id AND NOT d.failed
      UNION ALL -- a second try, or a refund already given back by hand, that the provider paid as well
      SELECT min(e.created_at), 3, NULL, max(e.amount_observed_cents)::bigint
      FROM r JOIN public.source_refund_events e ON e.refund_id = r.id
        AND e.safe_reason_code IN ('refund_paid_by_two_tries', 'refund_paid_after_given_back')
      WHERE NOT EXISTS (SELECT 1 FROM public.source_refund_events x
        WHERE x.refund_id = r.id AND x.safe_reason_code = 'refund_second_try_failed' AND x.safe_payload->>'refund' = e.safe_payload->>'refund')
      GROUP BY r.id, COALESCE(e.safe_payload->>'refund', e.event_key)
      UNION ALL -- the bank gave it to the guest
      SELECT d.created_at, 3, NULL, d.amount::bigint FROM public.stripe_disputes d
      WHERE (d.venue_order_id = o.id OR d.stripe_charge_id = o.stripe_charge_id OR d.stripe_payment_intent_id = o.stripe_payment_intent_id)
        AND d.status = 'lost'
      UNION ALL
      SELECT d.created_at, 3, NULL, d.amount_cents::bigint FROM public.paystack_disputes d
      WHERE (d.venue_menu_order_id = o.id OR d.transaction_reference = o.paystack_reference)
        AND d.is_resolved AND COALESCE(d.resolution, '') <> 'declined'
      UNION ALL -- on the Till payment the order carries
      SELECT c.created_at, 3, NULL, c.amount_minor + c.tip_minor FROM public.venue_till_refunds c
      WHERE c.payment_id = o.till_payment_id AND c.method IN ('cash', 'own_machine')
      UNION ALL -- sorted by Admin, or given back another way at the Till
      SELECT GREATEST(f.since, COALESCE(f.settled_elsewhere_at, (
          SELECT max(e.created_at) FROM public.source_refund_events e
          WHERE e.refund_id = f.id AND e.safe_reason_code = 'refund_sorted_by_ops'), f.updated_at)), 4, f.id, NULL
      FROM f WHERE f.sorted OR f.settled_elsewhere_at IS NOT NULL
    ) x ORDER BY x.at, x.n, x.id
  LOOP
    IF t.n = 1 THEN
      p_ids := p_ids || t.id;
      p_lefts := p_lefts || t.minor;
    ELSIF t.n = 4 THEN
      i := array_position(p_ids, t.id);
      v_part := p_lefts[i];
      p_lefts[i] := 0;
      -- What a later refund took over is settled on that one: here only what no
      -- other refund that failed, or was to stop later, asks for.
      IF t.id = ANY (v_over) THEN
        v_part := LEAST(v_part, GREATEST(0, p_room - (SELECT COALESCE(sum(u.minor), 0) FROM unnest(p_lefts) u(minor)) - COALESCE((
          SELECT sum(s.buyer_refund_requested_cents) FROM public.source_refunds s
          WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id AND s.id <> ALL (p_ids) AND s.requested_at <= t.at
            AND (s.buyer_state = 'failed_terminal' OR s.id = p_as_failed)), 0)));
      END IF;
      p_room := p_room - v_part;
    ELSE
      IF t.n = 3 THEN
        p_room := p_room - t.minor;
      END IF;
      v_minor := t.minor;
      FOR i IN 1 .. cardinality(p_ids) LOOP
        -- A refund that was on its way again when this one was asked for is not
        -- in its amount: it stops for itself, and is still owed.
        CONTINUE WHEN p_ids[i] = t.id OR (t.n = 2 AND (
          SELECT e.to_state <> 'failed_terminal' FROM public.source_refund_events e
          WHERE e.refund_id = p_ids[i] AND e.to_state IS NOT NULL AND COALESCE(e.leg_type, 'buyer_refund') = 'buyer_refund'
            AND e.id < COALESCE((SELECT min(a.id) FROM public.source_refund_events a
              WHERE a.refund_id = t.id AND a.event_key IN ('requested:' || t.id, 'order-refund-rest:' || t.id)), 0)
          ORDER BY e.id DESC LIMIT 1));
        IF t.n = 2 THEN
          v_over := v_over || p_ids[i];
        END IF;
        v_part := LEAST(p_lefts[i], COALESCE(v_minor, p_lefts[i]));
        p_lefts[i] := p_lefts[i] - v_part;
        v_minor := v_minor - v_part;
      END LOOP;
    END IF;
  END LOOP;
  IF o.money_path <> 'mingla' OR o.payment_status NOT IN ('paid', 'partial_refund', 'refunded') OR p_room < 0
     OR public.issue_5022_order_disputed(p_order_id) THEN
    p_room := 0;
  END IF;
END;
$function$;

-- MINGLA-INVARIANT: I-5022-FEE-GOES-BACK-ONCE | issue #5022 | Mingla's fee goes back once for each part of a venue order that Mingla refunds, and never more than was charged. A refund that arrived and came back leaves its share with the venue: a refund that takes its place asks only for the rest, and only once Stripe says the same amount went back (issue_5022_order_fee_returned)
-- Only what cannot be sent again itself is spare: another refund took its place.
CREATE OR REPLACE FUNCTION public.issue_5022_order_fee_spare(p_order_id uuid, p_covers bigint) RETURNS bigint
 LANGUAGE plpgsql STABLE SET search_path TO '' AS $function$
DECLARE
  l record;
  v_over uuid[] := '{}';
  v_covers bigint := p_covers;
  v_outside boolean := EXISTS (SELECT 1 FROM public.venue_order_outside_refunds d WHERE d.order_id = p_order_id AND NOT d.failed);
BEGIN
  SELECT * INTO l FROM public.issue_5022_order_refund_ledger(p_order_id, NULL);
  FOR i IN 1 .. cardinality(l.p_ids) LOOP
    IF l.p_lefts[i] = 0 OR v_covers > 0 THEN
      v_over := v_over || l.p_ids[i];
      v_covers := v_covers - l.p_lefts[i];
    END IF;
    -- A dashboard refund may still fail; then one it stands in for can be sent again.
    EXIT WHEN v_outside;
  END LOOP;
  RETURN GREATEST(0, COALESCE((
    -- One that was given back another way has used its share.
    SELECT sum(CASE WHEN s.id = ANY (v_over) AND s.settled_elsewhere_at IS NULL THEN CASE WHEN s.fee_state = 'processed' THEN s.fee_reversal_processed_cents ELSE 0 END
      ELSE -s.application_fee_already_reversed_cents END)
    FROM public.source_refunds s WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id
      AND NOT public.issue_5022_refund_sorted_by_ops(s) AND (s.buyer_state <> 'cancelled_no_refund_due' OR s.settled_elsewhere_at IS NOT NULL)), 0));
END;
$function$;

-- What Stripe should say went back of the order's fee with its other refunds:
-- done, or only asked for so far. Null when none of them came back: then there
-- is nothing to ask. late: a share was written down after this one was asked
-- for, which does not know of it. Never waits for another share.
CREATE FUNCTION public.issue_5022_order_fee_returned(p_refund_id uuid) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v record;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT max(s.stripe_application_fee_id) AS fee,
    jsonb_object_agg(s.id, jsonb_build_object('done', s.fee_state = 'processed',
      'minor', CASE WHEN s.fee_state = 'processed' THEN s.fee_reversal_processed_cents ELSE s.fee_reversal_required_cents END))
      FILTER (WHERE s.fee_state = 'processed' OR (s.fee_reversal_required_cents > 0 AND s.buyer_state <> 'failed_terminal' AND s.fee_state <> 'failed_terminal')) AS shares,
    bool_or(s.buyer_state = 'failed_terminal' AND a.asked) AS back,
    bool_or(s.buyer_state = 'failed_terminal' AND s.fee_state = 'processed' AND a.known_at > r.requested_at AND EXISTS (
      SELECT 1 FROM public.source_refund_events e WHERE e.refund_id = s.id AND e.leg_type = 'buyer_refund' AND e.to_state = 'failed_terminal'
        AND e.created_at <= r.requested_at)) AS late
  INTO v
  FROM public.source_refunds r JOIN public.source_refunds s ON s.source_type = r.source_type AND s.source_id = r.source_id AND s.id <> r.id
  CROSS JOIN LATERAL (SELECT count(*) > 0 AS asked, max(t.terminal_observed_at) AS known_at FROM public.source_refund_attempts t
    WHERE t.refund_id = s.id AND t.leg_type = 'application_fee_reversal') a
  WHERE r.id = p_refund_id;
  IF NOT COALESCE(v.back, false) THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('late', COALESCE(v.late, false), 'fee', v.fee, 'shares', COALESCE(v.shares, '{}'));
END;
$function$;

-- The bank holds the order's money until it decides. An inquiry holds nothing.
CREATE FUNCTION public.issue_5022_order_disputed(p_order_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT EXISTS (SELECT 1 FROM public.stripe_disputes d JOIN public.venue_orders o ON o.id = p_order_id
      WHERE (d.venue_order_id = o.id OR d.stripe_charge_id = o.stripe_charge_id OR d.stripe_payment_intent_id = o.stripe_payment_intent_id)
        AND d.status NOT IN ('won', 'lost') AND d.status NOT LIKE 'warning%')
    OR EXISTS (SELECT 1 FROM public.paystack_disputes d JOIN public.venue_orders o ON o.id = p_order_id
      WHERE (d.venue_menu_order_id = o.id OR d.transaction_reference = o.paystack_reference) AND NOT d.is_resolved)
$function$;

-- What the Orders screen shows and its button sends. A refund that was made at
-- the Till is sorted there.
CREATE FUNCTION public.issue_5022_order_refund_owed(p_order_id uuid) RETURNS bigint
 LANGUAGE plpgsql STABLE SET search_path TO '' AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.source_refunds r WHERE r.source_type = 'venue_menu_order' AND r.source_id = p_order_id
      AND NOT public.issue_5022_is_till_refund_kind(r.refund_kind) AND r.buyer_state = 'failed_terminal') THEN
    RETURN 0;
  END IF;
  RETURN (SELECT LEAST(l.p_room, COALESCE((
      SELECT sum(u.minor) FROM unnest(l.p_ids, l.p_lefts) u(id, minor) JOIN public.source_refunds r ON r.id = u.id
      WHERE NOT public.issue_5022_is_till_refund_kind(r.refund_kind)), 0))::bigint
    FROM public.issue_5022_order_refund_ledger(p_order_id, NULL) l);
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

-- The last message of each refund that is still owed, on one channel, and what it has named.
CREATE FUNCTION public.issue_5022_order_told(p_ids uuid[], p_lefts bigint[], p_channel text)
 RETURNS TABLE (refund_id uuid, message_id uuid, minor bigint, since numeric, open boolean, counts boolean)
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  SELECT DISTINCT ON (e.refund_id) e.refund_id, m.id, (m.payload #>> '{named,minor}')::bigint, (m.payload #>> '{named,since}')::numeric,
    m.status <> 'done', m.status = 'done' AND m.last_error IS NULL OR m.status IN ('pending', 'retry_wait')
      -- One that its worker never came back from is over.
      OR m.status = 'processing' AND (m.payload #>> '{named,at}')::numeric > extract(epoch FROM clock_timestamp()) - 900
  FROM unnest(p_ids, p_lefts) u(id, minor)
  JOIN public.source_refund_events e ON e.refund_id = u.id
    AND (e.leg_type = 'buyer_refund' AND e.to_state = 'failed_terminal' OR e.event_key LIKE 'guest-told:more:%')
  JOIN public.notification_outbox m ON m.idempotency_key = 'buyer_till_refund_failed:order:' || e.id || ':' || p_channel
  WHERE u.minor > 0
  ORDER BY e.refund_id, e.id DESC
$function$;

-- What the guest is still owed at the moment a message leaves, as it says it:
-- what is left of that refund, or of the whole order when none of it is left
-- and no other message says so, or when the message speaks for the whole order
-- (all_owed, issue_5022_order_guest_hears). Null when there is nothing to say.
-- MINGLA-INVARIANT: I-5022-MESSAGES-NEVER-NAME-MORE | issue #5022 | On each channel, what the messages about one order's refunds that are still owed name together is never more than is owed when each one leaves, however many workers send them and in whatever order
-- The order is held, so messages ask one after the other, and what each one
-- names is kept on its row, until a later one names everything in its place. One that was named and whose sending is not over
-- may or may not have reached the guest: a later one that it would cut short
-- waits ('wait'), the one named first never does.
CREATE FUNCTION public.issue_5022_order_refund_notice_amount(p_outbox_id uuid) RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  n public.notification_outbox%ROWTYPE;
  o public.venue_orders%ROWTYPE;
  v_ref uuid;
  v_ids uuid[];
  v_lefts bigint[];
  v_owed bigint;
  v_want bigint;
  v_told bigint;
  v_unsure bigint;
BEGIN
  SELECT * INTO n FROM public.notification_outbox WHERE id = p_outbox_id AND category_key = 'buyer_till_refund_failed';
  SELECT e.refund_id INTO v_ref FROM public.source_refund_events e WHERE e.id = (n.payload->>'refund_event_id')::bigint;
  SELECT x.* INTO o FROM public.venue_orders x JOIN public.source_refunds r ON r.source_id = x.id AND r.source_type = 'venue_menu_order'
  WHERE r.id = v_ref FOR NO KEY UPDATE OF x;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO n FROM public.notification_outbox WHERE id = p_outbox_id;
  v_owed := o.refund_failed_minor;
  SELECT l.p_ids, l.p_lefts INTO v_ids, v_lefts FROM public.issue_5022_order_refund_ledger(o.id, NULL) l;
  v_want := COALESCE(v_lefts[array_position(v_ids, v_ref)], 0);
  IF v_owed <= 0 OR (SELECT r.buyer_state FROM public.source_refunds r WHERE r.id = v_ref) <> 'failed_terminal'
     -- A later one names everything (issue_5022_order_guest_hears).
     OR EXISTS (SELECT 1 FROM public.source_refund_events g JOIN public.notification_outbox m
       ON m.idempotency_key = 'buyer_till_refund_failed:order:' || g.id || ':' || (n.payload->>'channel_hint')
       WHERE g.refund_id = v_ref AND g.event_key LIKE 'guest-told:more:%' AND g.id > (n.payload->>'refund_event_id')::bigint) THEN
    v_want := 0;
  ELSIF COALESCE((n.payload->>'all_owed')::boolean, false) OR (v_want = 0 AND NOT EXISTS (
      SELECT 1 FROM unnest(v_ids, v_lefts) u(id, minor) JOIN public.source_refund_events g ON g.refund_id = u.id AND g.event_key LIKE 'guest-told:%'
      WHERE u.id <> v_ref AND u.minor > 0)) THEN
    v_want := v_owed;
  END IF;
  -- What the last message of each other refund that is still owed has named.
  SELECT COALESCE(sum(m.minor), 0), COALESCE(sum(m.minor) FILTER (WHERE m.open AND (n.payload #>> '{named,since}' IS NULL OR m.since < (n.payload #>> '{named,since}')::numeric)), 0)
  INTO v_told, v_unsure
  FROM public.issue_5022_order_told(v_ids, v_lefts, n.payload->>'channel_hint') m WHERE m.refund_id <> v_ref AND m.counts AND m.minor IS NOT NULL;
  v_want := LEAST(v_want, v_owed);
  IF v_want > v_owed - v_told AND v_unsure > 0 THEN
    RETURN 'wait';
  END IF;
  v_want := GREATEST(LEAST(v_want, v_owed - v_told), 0);
  UPDATE public.notification_outbox SET payload = CASE WHEN v_want = 0 THEN payload - 'named' ELSE payload || jsonb_build_object('named', jsonb_build_object(
    'minor', v_want, 'at', extract(epoch FROM clock_timestamp()), 'since', COALESCE((payload #>> '{named,since}')::numeric, extract(epoch FROM clock_timestamp())))) END
  WHERE id = p_outbox_id;
  RETURN CASE WHEN v_want > 0 THEN public.issue_5022_exact_money(v_want, o.currency) END;
END;
$function$;

-- One failure, one alert for each person who may refund there: p_key names it.
CREATE FUNCTION public.issue_5022_order_refund_tell_team(p_order_id uuid, p_key text, p_minor bigint) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  PERFORM public.host_moment_say_v1('refund_stuck', v.brand_id, u, 'order:' || COALESCE(p_key, v.id::text), 'till_failed',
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
-- The caller holds the order. A refund that something else holds is left alone:
-- whoever holds it comes here next.
CREATE FUNCTION public.issue_5022_order_refund_review_done(p_order_id uuid, p_owed bigint) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  r record;
BEGIN
  IF p_owed > 0 THEN
    FOR r IN
      SELECT s.id FROM public.source_refunds s
      WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id AND NOT public.issue_5022_is_till_refund_kind(s.refund_kind)
        AND s.buyer_state = 'failed_terminal' AND s.ops_status = 'resolved' AND NOT public.issue_5022_refund_sorted_by_ops(s)
      ORDER BY s.id FOR UPDATE SKIP LOCKED
    LOOP
      UPDATE public.source_refunds SET ops_status = 'needs_review', updated_at = now() WHERE id = r.id;
    END LOOP;
    RETURN;
  END IF;
  -- Paid, not only on its way or held by the bank.
  IF EXISTS (SELECT 1 FROM public.source_refunds s
      WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id
        AND s.buyer_state NOT IN ('processed', 'failed_terminal', 'cancelled_no_refund_due'))
     OR public.issue_5022_order_disputed(p_order_id) THEN
    RETURN;
  END IF;
  FOR r IN
    SELECT s.id, public.issue_5022_refund_sorted_by_ops(s) AS sorted FROM public.source_refunds s
    WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id AND NOT public.issue_5022_is_till_refund_kind(s.refund_kind)
      AND s.buyer_state = 'failed_terminal' AND s.ops_status = 'needs_review'
      AND COALESCE(s.ops_note, '') NOT LIKE 'Refund failed after %'
      AND NOT EXISTS (SELECT 1 FROM public.source_refund_events e
        WHERE e.refund_id = s.id AND e.safe_reason_code IN ('refund_paid_by_two_tries', 'refund_paid_after_given_back'))
      -- Nor while there is a question about Mingla's fee on it.
      AND NOT public.issue_5022_refund_fee_question(s)
    ORDER BY s.id FOR UPDATE SKIP LOCKED
  LOOP
    INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type, safe_reason_code)
    SELECT r.id, 'refund-replaced:' || r.id || ':' || gen_random_uuid(), 'ops_resolved', 'failed_terminal', 'system', 'refund_replaced'
    WHERE NOT r.sorted;
    UPDATE public.source_refunds SET ops_status = 'resolved', updated_at = now() WHERE id = r.id;
  END LOOP;
END;
$function$;

-- Works out what an order's guest is still owed and stores it. Everything that
-- can change the answer ends here, and holds only refunds before the order
-- (payment, check, refunds, order: the same way round everywhere). Money owed again (a dispute the venue won)
-- tells the team, unless they heard about that failure already. A dashboard refund that failed
-- after it was counted is a failure of its own (issue_5022_order_outside_note names it).
CREATE FUNCTION public.issue_5022_order_refund_store(p_order_id uuid) RETURNS bigint
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_was bigint;
  v_owed bigint;
  v_checking boolean;
  v_closed boolean;
  v_outside text := NULLIF(current_setting('mingla.issue_5022_outside_failed', true), '');
BEGIN
  -- Two changes to one order can come at once and cannot see each other: each
  -- waits its turn here before it looks, so the second counts the first.
  SELECT o.refund_failed_minor INTO v_was FROM public.venue_orders o WHERE o.id = p_order_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  v_owed := public.issue_5022_order_refund_owed(p_order_id);
  v_closed := public.issue_5022_card_refunds_closed(p_order_id);
  -- I-5022-NO-ANSWER-IS-SAID. One that stopped is over once nothing is owed.
  v_checking := EXISTS (SELECT 1 FROM public.source_refunds r
    WHERE r.source_type = 'venue_menu_order' AND r.source_id = p_order_id AND NOT public.issue_5022_is_till_refund_kind(r.refund_kind)
      AND public.issue_5022_refund_checking(r) IS NOT NULL AND (r.buyer_state <> 'failed_terminal' OR v_owed > 0));
  UPDATE public.venue_orders SET refund_failed_minor = v_owed, refund_checking = v_checking, refund_card_closed = v_closed
  WHERE id = p_order_id AND (refund_failed_minor <> v_owed OR refund_checking <> v_checking OR refund_card_closed <> v_closed);
  PERFORM public.issue_5022_order_refund_review_done(p_order_id, v_owed);
  IF v_was = 0 AND v_owed > 0 OR v_outside IS NOT NULL AND v_owed > v_was THEN
    BEGIN
      PERFORM public.issue_5022_order_refund_tell_team(p_order_id, COALESCE(v_outside, (
        SELECT max(e.id)::text FROM public.source_refund_events e JOIN public.source_refunds f ON f.id = e.refund_id
        WHERE f.source_type = 'venue_menu_order' AND f.source_id = p_order_id AND NOT public.issue_5022_is_till_refund_kind(f.refund_kind)
          AND f.buyer_state = 'failed_terminal' AND e.leg_type = 'buyer_refund' AND e.to_state = 'failed_terminal')), v_owed);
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
    PERFORM public.issue_5022_order_refund_tell_team(v.id, v_event::text, LEAST(NEW.buyer_refund_requested_cents, v_owed));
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
        AND e.to_state IN ('provider_pending', 'needs_attention', 'processed')))
      -- The rest of one they heard about, which Stripe refused: the same money.
      OR (NEW.last_error_code = 'card_refunds_closed' AND EXISTS (SELECT 1 FROM public.source_refund_events e WHERE e.event_key = 'order-refund-rest:' || NEW.id)
        AND EXISTS (SELECT 1 FROM public.source_refund_events e JOIN public.source_refunds s ON s.id = e.refund_id
          WHERE s.source_type = 'venue_menu_order' AND s.source_id = NEW.source_id AND e.event_key LIKE 'guest-told:%')) THEN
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
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NOT public.issue_5022_is_till_refund_kind(NEW.refund_kind)
    AND OLD.buyer_state IS DISTINCT FROM NEW.buyer_state)
  EXECUTE FUNCTION public.issue_5022_order_refund_moved();
CREATE TRIGGER issue_5022_order_refund_made AFTER INSERT ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NOT public.issue_5022_is_till_refund_kind(NEW.refund_kind))
  EXECUTE FUNCTION public.issue_5022_order_refund_moved();

-- The provider answered, or did not, and nothing else changed: an open screen
-- hears of it. When the refund's state changes too, the triggers for that do it.
CREATE FUNCTION public.issue_5022_refund_checking_changed() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF public.issue_5022_refund_checking(OLD) IS NOT DISTINCT FROM public.issue_5022_refund_checking(NEW) THEN
    RETURN NULL;
  END IF;
  IF public.issue_5022_is_till_refund_kind(NEW.refund_kind) THEN
    UPDATE public.venue_till_sales SET updated_at = now()
    WHERE id IN (SELECT s.id FROM public.venue_till_sales s JOIN public.venue_till_payments p ON p.sale_id = s.id
      WHERE p.carrier_order_id = NEW.source_id FOR NO KEY UPDATE OF s SKIP LOCKED);
  ELSE
    PERFORM public.issue_5022_order_refund_store(NEW.source_id);
  END IF;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER issue_5022_refund_checking_changed AFTER UPDATE OF last_error_code ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND OLD.buyer_state = NEW.buyer_state
    AND OLD.last_error_code IS DISTINCT FROM NEW.last_error_code)
  EXECUTE FUNCTION public.issue_5022_refund_checking_changed();

-- Everything else that changes what is owed: what Admin does with a failed
-- refund, a refund made at the Till, the order's own money and payment, money
-- handed back on the Till payment it carries, a bank dispute and a refund made
-- in the dashboard.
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
      SELECT o.id FROM public.venue_orders o WHERE o.till_payment_id = NEW.payment_id ORDER BY o.id) x;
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
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND NOT public.issue_5022_is_till_refund_kind(NEW.refund_kind)
    -- Resolved twice too: the first time it may only have been covered for a while.
    AND (OLD.ops_status IS DISTINCT FROM NEW.ops_status OR NEW.ops_status = 'resolved') AND NEW.buyer_state = 'failed_terminal' AND OLD.buyer_state = 'failed_terminal')
  EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_till AFTER INSERT OR UPDATE OF buyer_state ON public.source_refunds
  FOR EACH ROW WHEN (NEW.source_type = 'venue_menu_order' AND public.issue_5022_is_till_refund_kind(NEW.refund_kind))
  EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_money AFTER UPDATE OF total_cents, payment_status, money_path, till_payment_id, stripe_charge_id, stripe_payment_intent_id, paystack_reference
  ON public.venue_orders
  FOR EACH ROW WHEN ((OLD.total_cents, OLD.payment_status, OLD.money_path, OLD.till_payment_id, OLD.stripe_charge_id, OLD.stripe_payment_intent_id, OLD.paystack_reference)
    IS DISTINCT FROM (NEW.total_cents, NEW.payment_status, NEW.money_path, NEW.till_payment_id, NEW.stripe_charge_id, NEW.stripe_payment_intent_id, NEW.paystack_reference))
  EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_table AFTER INSERT ON public.venue_till_refunds
  FOR EACH ROW WHEN (NEW.method IN ('cash', 'own_machine'))
  EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_stripe_dispute AFTER INSERT OR UPDATE OF status, amount, venue_order_id, stripe_charge_id, stripe_payment_intent_id ON public.stripe_disputes
  FOR EACH ROW EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_paystack_dispute AFTER INSERT OR UPDATE OF status, amount_cents, resolution, is_resolved, venue_menu_order_id, transaction_reference
  ON public.paystack_disputes
  FOR EACH ROW EXECUTE FUNCTION public.issue_5022_order_owed_changed();
CREATE TRIGGER issue_5022_order_owed_outside AFTER INSERT OR UPDATE OF failed, amount_minor, created_at ON public.venue_order_outside_refunds
  FOR EACH ROW EXECUTE FUNCTION public.issue_5022_order_owed_changed();

-- A guest whose "didn't go through" was held back, because a dashboard refund
-- had covered it, is told after all when that one fails. The held message
-- itself goes out, so nobody hears twice; not when a later one went out since.
-- MINGLA-INVARIANT: I-5022-GUEST-HEARS-WHEN-MORE-IS-OWED | issue #5022 | When a dashboard refund that was counted fails and more is owed than the guest was told, they get the same message once more, with all that is owed now, in place of what they were told before. Once for each dashboard refund, however often its news comes
CREATE FUNCTION public.issue_5022_order_guest_hears(p_order_id uuid, p_payment_id uuid, p_minor bigint) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_last public.notification_outbox%ROWTYPE;
  l record;
  v_key text := NULLIF(current_setting('mingla.issue_5022_outside_failed', true), '');
  v_ref uuid;
  v_event bigint;
  v_told bigint;
  v_waits uuid;
BEGIN
  IF COALESCE(p_minor, 0) <= 0 THEN
    RETURN;
  END IF;
  UPDATE public.notification_outbox n SET status = 'retry_wait', next_attempt_at = 'infinity', processed_at = NULL, last_error = NULL,
    payload = n.payload || jsonb_build_object('all_owed', true, 'amount', (SELECT public.issue_5022_exact_money(p_minor, o.currency) FROM public.venue_orders o WHERE o.id = p_order_id))
  WHERE n.status = 'done' AND n.last_error = 'refund_sorted' AND n.id IN (
    SELECT DISTINCT ON (m.payload->>'channel_hint') m.id FROM public.notification_outbox m
    WHERE m.category_key = 'buyer_till_refund_failed'
      AND CASE WHEN p_payment_id IS NULL THEN m.payload->>'venue_order_id' = p_order_id::text ELSE m.payload->>'till_payment_id' = p_payment_id::text END
    ORDER BY m.payload->>'channel_hint', m.created_at DESC, COALESCE((m.payload->>'refund_event_id')::bigint, 0) DESC, m.id);
  IF v_key IS NULL THEN
    RETURN;
  END IF;
  IF p_payment_id IS NULL THEN
    SELECT * INTO l FROM public.issue_5022_order_refund_ledger(p_order_id, NULL);
    SELECT u.id INTO v_ref FROM unnest(l.p_ids, l.p_lefts) u(id, minor) JOIN public.source_refunds r ON r.id = u.id
    WHERE u.minor > 0 AND NOT public.issue_5022_is_till_refund_kind(r.refund_kind)
    ORDER BY (SELECT max(e.id) FROM public.source_refund_events e WHERE e.refund_id = u.id AND e.leg_type = 'buyer_refund' AND e.to_state = 'failed_terminal') DESC LIMIT 1;
  END IF;
  FOR v_last IN
    SELECT DISTINCT ON (n.payload->>'channel_hint') n.* FROM public.notification_outbox n
    WHERE n.category_key = 'buyer_till_refund_failed'
      AND CASE WHEN p_payment_id IS NULL THEN n.payload->>'venue_order_id' = p_order_id::text ELSE n.payload->>'till_payment_id' = p_payment_id::text END
    ORDER BY n.payload->>'channel_hint', n.created_at DESC, COALESCE((n.payload->>'refund_event_id')::bigint, 0) DESC, n.id
  LOOP
    IF p_payment_id IS NOT NULL THEN
      -- One refund, one message at a time. One that has not left names what is owed when it does.
      IF (v_last.payload #>> '{named,minor}')::bigint < p_minor AND (v_last.status = 'processing' OR v_last.status = 'done' AND v_last.last_error IS NULL) THEN
        INSERT INTO public.notification_outbox (category_key, user_id, contact, brand_id, payload, idempotency_key, country_code, status, next_attempt_at, created_at)
        SELECT v_last.category_key, v_last.user_id, v_last.contact, v_last.brand_id, v_last.payload - 'named' || jsonb_build_object('amount', public.issue_5022_exact_money(p_minor, o.currency)),
          'buyer_till_refund_failed:' || (v_last.payload->>'till_refund_move_id') || ':more:' || v_key || ':' || (v_last.payload->>'channel_hint'), v_last.country_code, 'retry_wait', 'infinity', clock_timestamp()
        FROM public.venue_orders o WHERE o.id = p_order_id
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;
      CONTINUE;
    END IF;
    -- One that names everything has not left yet.
    CONTINUE WHEN v_ref IS NULL OR v_last.status IN ('pending', 'retry_wait') AND NOT v_last.payload ? 'named' AND COALESCE((v_last.payload->>'all_owed')::boolean, false);
    SELECT sum(t.minor) FILTER (WHERE t.counts), max(t.message_id::text) FILTER (WHERE t.refund_id = v_ref AND t.minor IS NULL AND t.open AND t.counts)
    INTO v_told, v_waits FROM public.issue_5022_order_told(l.p_ids, l.p_lefts, v_last.payload->>'channel_hint') t;
    -- Nothing was named: those that have not left will say it.
    CONTINUE WHEN v_told IS NULL OR v_told >= p_minor;
    UPDATE public.notification_outbox n SET payload = n.payload - 'named'
    WHERE n.category_key = 'buyer_till_refund_failed' AND n.payload->>'venue_order_id' = p_order_id::text AND n.payload->>'channel_hint' = v_last.payload->>'channel_hint' AND n.payload ? 'named';
    IF v_waits IS NOT NULL THEN
      UPDATE public.notification_outbox n SET payload = n.payload || '{"all_owed": true}' WHERE n.id = v_waits;
      CONTINUE;
    END IF;
    INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type)
    VALUES (v_ref, 'guest-told:more:' || v_key, 'notification_enqueued', 'failed_terminal', 'system') ON CONFLICT (event_key) DO NOTHING;
    SELECT e.id INTO v_event FROM public.source_refund_events e WHERE e.event_key = 'guest-told:more:' || v_key;
    INSERT INTO public.notification_outbox (category_key, user_id, contact, brand_id, payload, idempotency_key, country_code, status, next_attempt_at, created_at)
    SELECT v_last.category_key, v_last.user_id, v_last.contact, v_last.brand_id, v_last.payload - 'named' || jsonb_build_object('all_owed', true, 'refund_event_id', v_event,
      'amount', public.issue_5022_exact_money(p_minor, o.currency)), 'buyer_till_refund_failed:order:' || v_event || ':' || (v_last.payload->>'channel_hint'), v_last.country_code, 'retry_wait', 'infinity', clock_timestamp()
    FROM public.venue_orders o WHERE o.id = p_order_id
    ON CONFLICT (idempotency_key) DO NOTHING;
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'issue_5022 guest not told about order %: %', p_order_id, SQLERRM;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_5022_order_guest_hears(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated, service_role;

-- A refund of an order that somebody made in the provider's dashboard. News of
-- it may come twice or in any order; one that failed stays failed. The provider
-- says when it was made, in whole seconds; without that it is when we first
-- heard. The order is held first, as everywhere.
-- MINGLA-INVARIANT: I-5022-DASHBOARD-REFUND-FAILURE-TOLD | issue #5022 | When a dashboard refund that was counted fails and the guest is owed more again, the people who heard about the first failure hear once more, in Orders and at the Till, with what is owed now. Once for each dashboard refund, however often its news comes
CREATE FUNCTION public.issue_5022_order_outside_note(p_order_id uuid, p_provider text, p_provider_refund_id text, p_amount_minor bigint,
  p_failed boolean, p_made_at timestamptz) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_till record;
  v_was bigint;
  v_owed bigint;
BEGIN
  PERFORM 1 FROM public.venue_orders o WHERE o.id = p_order_id FOR NO KEY UPDATE;
  -- One of Mingla's own is already counted.
  IF EXISTS (SELECT 1 FROM public.source_refund_attempts a JOIN public.source_refunds r ON r.id = a.refund_id
      WHERE r.source_type = 'venue_menu_order' AND r.source_id = p_order_id AND a.provider_operation_id = p_provider_refund_id) THEN
    RETURN;
  END IF;
  IF p_failed AND EXISTS (SELECT 1 FROM public.venue_order_outside_refunds d
      WHERE d.provider = p_provider AND d.provider_refund_id = p_provider_refund_id AND NOT d.failed) THEN
    PERFORM set_config('mingla.issue_5022_outside_failed', p_provider || ':' || p_provider_refund_id, true);
    SELECT r.id, r.source_refund_id, r.payment_id INTO v_till FROM public.venue_till_payments p JOIN public.venue_till_refunds r ON r.payment_id = p.id
    WHERE p.carrier_order_id = p_order_id AND r.source_refund_id IS NOT NULL LIMIT 1;
    v_was := (public.issue_5022_till_refund_still(v_till.source_refund_id)).p_minor;
  END IF;
  INSERT INTO public.venue_order_outside_refunds (provider, provider_refund_id, order_id, amount_minor, failed, created_at)
  VALUES (p_provider, p_provider_refund_id, p_order_id, p_amount_minor, COALESCE(p_failed, false),
    LEAST(clock_timestamp(), date_trunc('second', p_made_at) + interval '999 milliseconds'))
  ON CONFLICT (provider, provider_refund_id) DO UPDATE SET failed = venue_order_outside_refunds.failed OR EXCLUDED.failed,
    created_at = LEAST(venue_order_outside_refunds.created_at, EXCLUDED.created_at)
  WHERE EXCLUDED.failed AND NOT venue_order_outside_refunds.failed OR EXCLUDED.created_at < venue_order_outside_refunds.created_at;
  IF COALESCE(current_setting('mingla.issue_5022_outside_failed', true), '') <> '' THEN
    PERFORM public.issue_5022_order_guest_hears(p_order_id, NULL, (SELECT o.refund_failed_minor FROM public.venue_orders o WHERE o.id = p_order_id));
  END IF;
  IF v_was IS NULL THEN
    PERFORM set_config('mingla.issue_5022_outside_failed', '', true);
    RETURN;
  END IF;
  v_owed := (public.issue_5022_till_refund_still(v_till.source_refund_id)).p_minor;
  IF v_owed > v_was THEN
    PERFORM public.issue_5022_order_guest_hears(p_order_id, v_till.payment_id, v_owed);
    BEGIN
      PERFORM public.issue_5022_till_refund_tell_team(v_till.id, p_provider || ':' || p_provider_refund_id, v_owed, now());
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_5022 team not told about refund %: %', v_till.id, SQLERRM;
    END;
  END IF;
  PERFORM set_config('mingla.issue_5022_outside_failed', '', true);
END;
$function$;

-- The same, found by its payment.
-- MINGLA-INVARIANT: I-5022-DASHBOARD-REFUND-READ-FIRST | issue #5022 | News that a dashboard refund was made or is on its way counts as money back only once its provider was asked how it stands now: the news may be old, and the refund may have failed since. Until then the money stays owed
-- not_an_order: no order's payment. ask: nothing is counted yet, read it from
-- the provider and say it again with p_read. noted: counted, or known already.
CREATE FUNCTION public.issue_5022_order_outside_refund(p_provider text, p_payment_reference text, p_account text,
  p_provider_refund_id text, p_amount_minor bigint, p_currency text, p_failed boolean, p_made_at timestamptz, p_read boolean) RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_order uuid;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(p_payment_reference, '') = '' OR COALESCE(p_provider_refund_id, '') = '' OR COALESCE(p_amount_minor, 0) <= 0 THEN
    RETURN 'not_an_order';
  END IF;
  SELECT o.id INTO v_order FROM public.venue_orders o
  WHERE o.money_path = 'mingla' AND COALESCE(o.provider, 'stripe') = p_provider
    AND (p_currency IS NULL OR lower(o.currency) = lower(p_currency)) AND p_amount_minor <= o.total_cents
    AND CASE p_provider WHEN 'stripe' THEN (o.stripe_account_id IS NULL OR o.stripe_account_id = p_account)
          AND (o.stripe_payment_intent_id = p_payment_reference OR o.stripe_charge_id = p_payment_reference)
        ELSE o.paystack_reference = p_payment_reference OR o.stripe_payment_intent_id = p_payment_reference END
  ORDER BY o.id LIMIT 1;
  IF v_order IS NULL THEN
    RETURN 'not_an_order';
  END IF;
  IF NOT COALESCE(p_failed, false) AND NOT COALESCE(p_read, false) AND NOT EXISTS (
      SELECT 1 FROM public.venue_order_outside_refunds d WHERE d.provider = p_provider AND d.provider_refund_id = p_provider_refund_id)
    AND NOT EXISTS (SELECT 1 FROM public.source_refund_attempts a JOIN public.source_refunds r ON r.id = a.refund_id
      WHERE r.source_type = 'venue_menu_order' AND r.source_id = v_order AND a.provider_operation_id = p_provider_refund_id) THEN
    RETURN 'ask';
  END IF;
  PERFORM public.issue_5022_order_outside_note(v_order, p_provider, p_provider_refund_id, p_amount_minor, p_failed, p_made_at);
  RETURN 'noted';
END;
$function$;

-- MINGLA-INVARIANT: I-5022-ASK-BEFORE-TRYING-AGAIN | issue #5022 | A venue order's failed card refund is sent again only by a caller that has just asked the provider for every refund of that payment and handed the answer in here (issue_5022_refund_requeue refuses without it), and it never sends more than is left and owed
-- p_rows: what the provider holds for the order's payment, one row for each
-- refund (id, amount, state, operationId, madeAt). Those that Mingla did not
-- make are counted. The caller holds the order's refunds that it will send.
CREATE FUNCTION public.issue_5022_order_provider_said(p_order_id uuid, p_rows jsonb) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  x record;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'provider_not_asked' USING ERRCODE = '55000';
  END IF;
  PERFORM 1 FROM public.venue_orders o WHERE o.id = p_order_id FOR UPDATE;
  FOR x IN
    SELECT y.id, y.amount, y.state, y."madeAt" AS made_at, o.provider, s.id AS ours, s.buyer_state
    FROM jsonb_to_recordset(p_rows) y(id text, amount bigint, state text, "operationId" text, "madeAt" timestamptz)
    JOIN (SELECT COALESCE(v.provider, 'stripe') AS provider FROM public.venue_orders v WHERE v.id = p_order_id) o ON true
    LEFT JOIN public.source_refunds s ON s.id::text = lower(y."operationId") AND s.source_type = 'venue_menu_order' AND s.source_id = p_order_id
    ORDER BY y.id
  LOOP
    IF x.ours IS NULL THEN
      CONTINUE WHEN COALESCE(x.id, '') = '' OR COALESCE(x.amount, 0) <= 0;
      PERFORM public.issue_5022_order_outside_note(p_order_id, x.provider, x.id, x.amount, x.state = 'failed_terminal', x.made_at);
    ELSIF x.buyer_state = 'failed_terminal' AND x.state <> 'failed_terminal' AND NOT (x.provider = 'paystack' AND x.state = 'needs_attention') THEN
      -- It still pays the guest: the caller records that first (sourceRefundReads.ts).
      RAISE EXCEPTION 'refund_not_failed_at_provider' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  PERFORM set_config('mingla.issue_5022_asked', p_order_id::text, true);
END;
$function$;

-- Just before a refund that is a new try, or the rest of others, is sent: is it
-- still all owed, and does the payment still have it?
CREATE FUNCTION public.issue_5022_refund_still_due(p_refund_id uuid, p_rows jsonb) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v public.source_refunds%ROWTYPE;
  l record;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND OR v.source_type <> 'venue_menu_order' OR v.buyer_state IN ('processed', 'failed_terminal', 'cancelled_no_refund_due') THEN
    RETURN false;
  END IF;
  PERFORM public.issue_5022_order_provider_said(v.source_id, p_rows);
  SELECT * INTO l FROM public.issue_5022_order_refund_ledger(v.source_id, v.id);
  RETURN LEAST(l.p_room, l.p_lefts[array_position(l.p_ids, v.id)]) >= v.buyer_refund_requested_cents;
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
  WHERE r.source_type = 'venue_menu_order' AND NOT public.issue_5022_is_till_refund_kind(r.refund_kind) AND r.buyer_state = 'failed_terminal'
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
    SELECT s.provider, s.d->>'id' AS id, o.id AS order_id, s.d->>'amount' AS amount,
      -- Stripe says when it was made. Paystack's news only says when it came.
      LEAST(s.created_at, CASE WHEN s.d->>'created' ~ '^[0-9]{9,11}$' THEN to_timestamp((s.d->>'created')::numeric) + interval '999 milliseconds' END) AS created_at,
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
-- p_provider: every refund the provider holds for this payment, just read.
-- p_minor is what staff saw: when it is not what is owed, nothing is sent and
-- the answer is {"changed": true} (I-5022-WHAT-STAFF-SAW-IS-WHAT-MOVES).
-- p_card_min is the smallest refund Paystack takes (paystackRefunds.ts).
CREATE FUNCTION public.issue_5022_order_refund_retry(p_order_id uuid, p_actor uuid, p_client_request_id uuid, p_provider jsonb,
  p_minor bigint, p_card_min bigint) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_order public.venue_orders%ROWTYPE;
  v_by uuid := p_actor;
  v_first uuid;
  v_owed bigint;
  v_was bigint;
  v_again uuid[];
  v_whole boolean;
  v_pin boolean;
BEGIN
  IF NOT public.issue_1389_service_role() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_client_request_id IS NULL OR COALESCE(p_minor, 0) <= 0 OR p_card_min IS NULL THEN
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
  v_was := v_owed;
  PERFORM public.issue_5022_order_provider_said(p_order_id, p_provider);
  v_owed := public.issue_5022_order_refund_owed(p_order_id);
  IF v_was <= 0 AND v_owed <= 0 THEN
    RAISE EXCEPTION 'order_refund_not_failed' USING ERRCODE = 'PT409';
  END IF;
  -- An answer, not an error: what the provider said is kept.
  IF v_owed <> p_minor THEN
    RETURN jsonb_build_object('orderId', p_order_id, 'refundFailedMinor', v_owed, 'changed', true);
  END IF;
  IF public.issue_5022_card_refunds_closed(p_order_id) THEN
    RETURN jsonb_build_object('orderId', p_order_id, 'refundFailedMinor', v_owed, 'cardClosed', true);
  END IF;
  IF COALESCE(v_order.provider, 'stripe') = 'paystack' AND v_owed < p_card_min THEN
    RAISE EXCEPTION 'order_refund_too_small_for_card' USING ERRCODE = 'PT409';
  END IF;
  -- As a refund decision: on a Till device, the fresh PIN of someone who may
  -- refund here, used once.
  IF v_pin THEN
    v_by := public.issue_4490_pin_step_up_take(v_order.venue_id, NULL, p_actor, 'refund', p_order_id::text,
      'refund_retry:' || p_client_request_id::text, true);
  END IF;
  -- What is left of the failed refunds, each in full or not, adds up to it or
  -- not. One that Paystack would not take on its own goes with the others.
  SELECT array_agg(r.id ORDER BY r.requested_at, r.id), bool_and(u.minor = r.buyer_refund_requested_cents AND (r.provider <> 'paystack' OR u.minor >= p_card_min))
    AND sum(u.minor) = v_owed
  INTO v_again, v_whole
  FROM public.issue_5022_order_refund_ledger(p_order_id, NULL) g CROSS JOIN LATERAL unnest(g.p_ids, g.p_lefts) u(id, minor)
  JOIN public.source_refunds r ON r.id = u.id
  WHERE u.minor > 0 AND NOT public.issue_5022_is_till_refund_kind(r.refund_kind);
  IF v_whole THEN
    FOREACH v_first IN ARRAY v_again LOOP
      PERFORM public.issue_5022_refund_requeue(v_first, 'Tried again in Orders');
    END LOOP;
    v_first := v_again[1];
  ELSE
    -- Part of it went back since, or a part is too small: exactly what is owed goes back as one refund
    -- of its own. (One refund told twice was once added to the order twice.)
    UPDATE public.venue_orders x SET refunded_amount_cents = p.minor,
      payment_status = CASE WHEN p.minor > 0 THEN 'partial_refund' ELSE 'paid' END, updated_at = now()
    FROM (SELECT COALESCE(sum(s.buyer_refund_requested_cents), 0)::integer AS minor FROM public.source_refunds s
          WHERE s.source_type = 'venue_menu_order' AND s.source_id = p_order_id AND s.buyer_state = 'processed') p
    WHERE x.id = p_order_id AND x.refunded_amount_cents > p.minor;
    PERFORM set_config('mingla.issue_5022_rest', p_order_id::text, true);
    v_first := (public.issue_4490_venue_order_mint_partial_refund(p_order_id, v_owed, v_by,
      'The rest of a refund that did not go through', p_client_request_id::text)->>'refundId')::uuid;
    PERFORM set_config('mingla.issue_5022_rest', '', true);
    INSERT INTO public.source_refund_events (refund_id, event_key, event_type, to_state, actor_type, safe_reason_code, created_at)
    VALUES (v_first, 'order-refund-rest:' || v_first, 'requested', 'queued', 'operator', 'order_refund_rest', clock_timestamp());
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

REVOKE ALL ON FUNCTION public.issue_5022_card_refunds_closed(uuid), public.issue_5022_order_refund_owed(uuid), public.issue_5022_order_fee_returned(uuid), public.issue_5022_order_refund_ledger(uuid, uuid),
  public.issue_5022_order_disputed(uuid), public.issue_5022_order_outside_note(uuid, text, text, bigint, boolean, timestamptz),
  public.issue_5022_order_provider_said(uuid, jsonb), public.issue_5022_refund_still_due(uuid, jsonb),
  public.issue_5022_refund_sorted_by_ops(public.source_refunds), public.issue_5022_order_refund_store(uuid),
  public.issue_5022_order_owed_changed(), public.issue_5022_refund_checking_changed(), public.issue_5022_order_outside_refund(text, text, text, text, bigint, text, boolean, timestamptz, boolean),
  public.issue_5022_venue_refund_people(uuid), public.issue_5022_order_told(uuid[], bigint[], text), public.issue_5022_order_refund_notice_amount(uuid), public.issue_5022_order_refund_moved(),
  public.issue_5022_order_refund_tell_team(uuid, text, bigint), public.issue_5022_order_refund_review_done(uuid, bigint),
  public.issue_5022_order_refund_fill(), public.issue_5022_order_refund_retry(uuid, uuid, uuid, jsonb, bigint, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_5022_order_refund_notice_amount(uuid), public.issue_5022_order_fee_returned(uuid), public.issue_5022_order_refund_retry(uuid, uuid, uuid, jsonb, bigint, bigint),
  public.issue_5022_order_outside_refund(text, text, text, text, bigint, text, boolean, timestamptz, boolean), public.issue_5022_refund_still_due(uuid, jsonb) TO service_role;

SELECT public.issue_5022_order_refund_fill();
