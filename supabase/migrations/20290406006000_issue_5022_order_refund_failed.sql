-- Issue #5022: a phone order's refund (cancelled order, sold-out item) that
-- does not go through is told and can be tried again, like one made at the Till.
--
-- 1. However the news comes (refused at once, unanswered for a day, by webhook,
--    or after it was reported as paid) one failure tells the people who can
--    refund at the venue once each, and the guest by email or text. It happens
--    where the refund's state changes, so every path tells them.
-- 2. venue_orders.refund_failed_minor: what the guest still needs back because
--    a card refund of this order did not go through. Kept by the same trigger,
--    so an open Orders screen sees it change.
-- 3. issue_5022_order_refund_retry sends that money to the card again: one new
--    try, whoever presses and however often, never more than the guest paid.
-- There is no giving it back another way for phone orders.
-- A refund that cannot be sent for a day is looked at by a person for every
-- venue order (schedule_source_refund_retry).

ALTER TABLE public.venue_orders ADD COLUMN refund_failed_minor bigint NOT NULL DEFAULT 0 CHECK (refund_failed_minor >= 0);
COMMENT ON COLUMN public.venue_orders.refund_failed_minor IS
  '#5022: what the guest still needs back because a card refund of this order did not go through. 0 when there is nothing to try again.';

-- What the guest paid, less every refund that was paid or still can be.
CREATE FUNCTION public.issue_5022_order_refund_owed(p_order_id uuid) RETURNS bigint
 LANGUAGE sql STABLE SET search_path TO '' AS $function$
  -- A refund of the whole order is always everything that was left.
  SELECT GREATEST(0, CASE WHEN f.whole THEN l.minor ELSE LEAST(l.minor, f.lines) END)
  FROM (
    SELECT COALESCE(bool_or(NOT public.issue_4490_is_line_refund_kind(r.refund_kind)), false) AS whole,
           COALESCE(sum(r.buyer_refund_requested_cents), 0)::bigint AS lines
    FROM public.source_refunds r
    WHERE r.source_type = 'venue_menu_order' AND r.source_id = p_order_id AND r.refund_kind <> 'venue_till_refund'
      AND r.buyer_state = 'failed_terminal') f
  CROSS JOIN LATERAL (
    SELECT o.total_cents - COALESCE((
      SELECT sum(r.buyer_refund_requested_cents) FROM public.source_refunds r
      WHERE r.source_type = 'venue_menu_order' AND r.source_id = o.id
        AND (r.buyer_state NOT IN ('failed_terminal', 'cancelled_no_refund_due') OR r.settled_elsewhere_at IS NOT NULL)), 0) AS minor
    FROM public.venue_orders o WHERE o.id = p_order_id) l
$function$;

-- Whoever may refund at a venue: the owner, admins and finance manager, and
-- anyone given that right there. Never the Till device itself.
CREATE FUNCTION public.issue_5022_venue_refund_people(p_venue_id uuid) RETURNS SETOF uuid
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT DISTINCT m.user_id
  FROM public.venue_listings v JOIN public.brand_team_members m ON m.brand_id = v.brand_id
  WHERE v.id = p_venue_id AND m.user_id IS NOT NULL AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
    AND m.granted_via IS DISTINCT FROM 'mingla_admin'
    AND public.issue_4490_can_manage_money(v.id, m.user_id)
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

-- I-5022-ORDER-REFUND-FAILURE-TOLD (#5022): enforced here, checked by
-- issue_5022_order_refund_failed.implementor.pg17.test.sql.
CREATE FUNCTION public.issue_5022_order_refund_moved() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v record;
  v_owed bigint := public.issue_5022_order_refund_owed(NEW.source_id);
  v_event bigint;
  v_told bigint;
BEGIN
  UPDATE public.venue_orders SET refund_failed_minor = v_owed WHERE id = NEW.source_id AND refund_failed_minor <> v_owed;
  IF TG_OP = 'INSERT' OR NEW.buyer_state <> 'failed_terminal' OR OLD.buyer_state = 'failed_terminal' OR v_owed = 0 THEN
    RETURN NULL;
  END IF;
  SELECT max(e.id) INTO v_event FROM public.source_refund_events e
  WHERE e.refund_id = NEW.id AND e.leg_type = 'buyer_refund' AND e.to_state = 'failed_terminal';
  IF v_event IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT o.id, o.brand_id, o.venue_id, COALESCE(NULLIF(btrim(l.name), ''), 'the venue') AS venue,
    NULLIF(btrim(COALESCE(o.current_label, o.spot_label_at_order, '')), '') AS place,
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
    PERFORM public.host_moment_say_v1('refund_stuck', v.brand_id, u, 'order:' || v_event, 'till_failed',
      jsonb_build_object('check and venue', CASE WHEN v.place IS NULL THEN v.venue ELSE v.place || ' at ' || v.venue END, 'amount', v.money),
      'mingla-business://venue/' || v.venue_id || '/orders/' || v.id,
      jsonb_build_object('venueId', v.venue_id, 'orderId', v.id), now())
    FROM public.issue_5022_venue_refund_people(v.venue_id) u;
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
    INSERT INTO public.notification_outbox (category_key, user_id, contact, brand_id, payload, idempotency_key, country_code, status)
    SELECT 'buyer_till_refund_failed', NULL, c.contact, v.brand_id,
      jsonb_build_object('venue_order_id', v.id, 'refund_event_id', v_event, 'venue_id', v.venue_id, 'venue_name', v.venue,
        'amount', v.money, 'channel_hint', c.channel),
      'buyer_till_refund_failed:order:' || v_event || ':' || c.channel,
      CASE WHEN c.channel = 'sms' THEN public.mingla_e164_country(c.contact) END, 'pending'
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
             AND s.buyer_state = 'failed_terminal'
           -- The refund of the whole order first: it takes in failed items.
           ORDER BY public.issue_4490_is_line_refund_kind(s.refund_kind), s.requested_at, s.id LOOP
    CONTINUE WHEN r.buyer_refund_requested_cents > v_left;
    PERFORM public.issue_5022_refund_requeue(r.id, 'Tried again in Orders');
    v_left := v_left - r.buyer_refund_requested_cents;
    v_first := COALESCE(v_first, r.id);
  END LOOP;
  IF v_left > 0 THEN
    -- Part of it was refunded since: the rest goes back as a refund of its own.
    v_first := COALESCE(v_first, (public.issue_4490_venue_order_mint_partial_refund(p_order_id, v_left, v_by,
      'The rest of a refund that did not go through', p_client_request_id::text)->>'refundId')::uuid);
  END IF;
  INSERT INTO public.source_refund_events (refund_id, event_key, event_type, from_state, to_state, actor_type, safe_reason_code, safe_payload)
  VALUES (v_first, 'order-refund-retry:' || p_order_id || ':' || p_client_request_id, 'requested', 'failed_terminal', 'queued', 'operator',
    'order_refund_retried', jsonb_build_object('by_user_id', v_by, 'amount_minor', v_owed));
  RETURN jsonb_build_object('orderId', p_order_id, 'refundFailedMinor', public.issue_5022_order_refund_owed(p_order_id), 'replayed', false);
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

REVOKE ALL ON FUNCTION public.issue_5022_order_refund_owed(uuid), public.issue_5022_venue_refund_people(uuid),
  public.issue_5022_order_refund_notice_due(bigint), public.issue_5022_order_refund_moved(),
  public.issue_5022_order_refund_retry(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_5022_order_refund_notice_due(bigint), public.issue_5022_order_refund_retry(uuid, uuid, uuid) TO service_role;
