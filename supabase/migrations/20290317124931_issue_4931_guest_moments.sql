-- #4931: moments buyers and guests hear nothing about today, each behind its own switch, all off.
--
--   event_changed_push         a changed date, time or place also reaches ticket buyers as a push
--   event_reminder_guests      the day-before and two-hour reminders for RSVP guests and people
--                              holding a ticket a friend sent them
--   instalment_failed_buyer    a card instalment did not go through
--   waitlist_spot_push         a waitlist spot is being held
--   venue_order_update         a food order is ready, or the venue cancelled it
--   ticket_sent_friend         a friend sent you a ticket; your friend has the ticket you sent
--   refund_or_pass_cancelled   a refund on the second provider, a trip booking the host cancelled,
--                              a guest pass that was cancelled
--   plan_reminders             a plan with friends: tomorrow, today, how was it
--   followed_brand_event       a brand you follow added something (one a day per brand)
--   membership_stay_updates    a membership ended or lapsed, a stay request ran out, check-in tomorrow
--   payee_payout_failed        a creator, Local or referral payout did not arrive
--   finish_signup_come_back    finish signing up, or come back (one a week per person)
--
-- A cancelled event or night has its own migration (20290317004931).
--
-- HOW ONE IS SENT
--   Every moment goes through guest_moment_enqueue_v1. It asks push_moment_on_v1, writes the send
--   once in guest_moment_sends and puts one row in the existing notification outbox. The existing
--   one-minute drain hands that row to notify-dispatch, so preferences, the inbox row, quiet hours
--   and translations work as they do for every other push. No new job is added:
--     * things that just happened are caught by triggers on the row that changed;
--     * things that are due are picked up by guest_moments_tick_v1, called by the existing
--       five-minute reminder function;
--     * the sign-up and come-back nudges are guest_lifecycle_nudges_v1, called by the existing
--       daily job.
--   With every switch off and no testers each of these is one cheap read and nothing is written.
--   A trigger never stops the change it watches: a failure is a warning in the log.
--
-- Rollback: UPDATE push_moments SET enabled = false WHERE moment IN (the names above).
-- Down path: drop the guest_moment_* triggers and functions, guest_moments_tick_v1,
-- guest_lifecycle_nudges_v1, the table guest_moment_sends and the twelve push_moments rows.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $precheck$
BEGIN
  IF to_regclass('public.push_moments') IS NULL THEN
    RAISE EXCEPTION '#4931: the push switches (20290317104931) must be applied first';
  END IF;
END
$precheck$;

INSERT INTO public.push_moments (moment, about) VALUES
  ('event_changed_push', 'Ticket buyers: the date, time or place of an event changed'),
  ('event_reminder_guests', 'RSVP guests and people holding a sent ticket: tomorrow, and in two hours'),
  ('instalment_failed_buyer', 'Buyers: a card instalment did not go through'),
  ('waitlist_spot_push', 'Waitlist: a spot opened and is held for 24 hours'),
  ('venue_order_update', 'Food orders: ready, or cancelled by the venue'),
  ('ticket_sent_friend', 'A friend sent you a ticket; the friend you sent one to has it'),
  ('refund_or_pass_cancelled', 'Paystack refund sent, trip booking cancelled by the host, guest pass cancelled'),
  ('plan_reminders', 'Plans with friends: tomorrow, today, and how was it'),
  ('followed_brand_event', 'A brand you follow added an event, at most one a day per brand'),
  ('membership_stay_updates', 'Membership ended or lapsed, stay request ran out, stay check-in tomorrow'),
  ('payee_payout_failed', 'Creators, Locals and referrers: a payout did not arrive'),
  ('finish_signup_come_back', 'Finish signing up, or come back; at most one a week per person');

-- ── 1. What was sent ────────────────────────────────────────────────────────
-- One row per send. The key makes it once; (moment, group_key) is how "one a day" and "one a week"
-- are kept.
CREATE TABLE public.guest_moment_sends (
  key text PRIMARY KEY,
  moment text NOT NULL REFERENCES public.push_moments(moment) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  group_key text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX guest_moment_sends_recent_idx
  ON public.guest_moment_sends (user_id, moment, group_key, created_at DESC);
CREATE INDEX guest_moment_sends_moment_idx ON public.guest_moment_sends (moment);
ALTER TABLE public.guest_moment_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guest_moment_sends FROM PUBLIC, anon, authenticated, service_role;

-- ── 2. Helpers ──────────────────────────────────────────────────────────────
-- p_opts: at_night (true rings during quiet hours, false waits even when its kind usually rings), on_row (push for an inbox row that already exists,
--         instead of writing one), group and gap (no second send in this group within the gap),
--         delay_seconds (spreads a large batch).
CREATE FUNCTION public.guest_moment_enqueue_v1(
  p_moment text, p_user_id uuid, p_happened_at timestamptz, p_key text, p_type text,
  p_title text, p_body text, p_data jsonb, p_link text,
  p_brand_id uuid DEFAULT NULL, p_opts jsonb DEFAULT '{}'::jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_group text := COALESCE(p_opts->>'group', '');
  v_gap interval := (p_opts->>'gap')::interval;
  v_delay integer := COALESCE((p_opts->>'delay_seconds')::integer, 0);
BEGIN
  IF p_user_id IS NULL OR p_key IS NULL OR NULLIF(btrim(p_title), '') IS NULL
     OR NULLIF(btrim(p_body), '') IS NULL THEN
    RETURN false;
  END IF;
  IF NOT public.push_moment_on_v1(p_moment, p_user_id, p_happened_at) THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id
               AND (p.explorer_deleted_at IS NOT NULL OR NOT p.active)) THEN
    RETURN false;
  END IF;
  IF v_gap IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_moment || ':' || p_user_id || ':' || v_group, 4931));
    IF EXISTS (SELECT 1 FROM public.guest_moment_sends s WHERE s.user_id = p_user_id
                 AND s.moment = p_moment AND s.group_key = v_group AND s.created_at > now() - v_gap) THEN
      RETURN false;
    END IF;
  END IF;
  INSERT INTO public.guest_moment_sends (key, moment, user_id, group_key)
  VALUES (p_key, p_moment, p_user_id, v_group) ON CONFLICT (key) DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Keyed as notify-dispatch keys a push it holds overnight, so holding this one moves the same
  -- row instead of adding a second.
  INSERT INTO public.notification_outbox (
    category_key, user_id, brand_id, payload, idempotency_key, status, next_attempt_at
  ) VALUES (
    'legacy_quiet_hours_push', p_user_id, p_brand_id,
    jsonb_build_object('legacy', jsonb_strip_nulls(jsonb_build_object(
      'userId', p_user_id, 'type', p_type, 'title', left(p_title, 120), 'body', left(p_body, 300),
      'data', COALESCE(jsonb_strip_nulls(p_data), '{}'::jsonb), 'deepLink', p_link,
      'brandId', p_brand_id, 'idempotencyKey', p_key,
      'ringAtNight', (p_opts->>'at_night')::boolean,
      'quietHoursRetry', COALESCE((p_opts->>'on_row')::boolean, false)))),
    'quiet_hours:' || p_key,
    CASE WHEN v_delay > 0 THEN 'retry_wait' ELSE 'pending' END,
    CASE WHEN v_delay > 0 THEN now() + make_interval(secs => v_delay) END
  ) ON CONFLICT (idempotency_key) DO NOTHING;
  RETURN FOUND;
END;
$function$;

-- Takes back a push that is no longer true and has not gone out yet.
CREATE FUNCTION public.guest_moment_withdraw_v1(p_key text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  UPDATE public.notification_outbox
  SET status = 'done', processed_at = now(), next_attempt_at = NULL, last_error = 'withdrawn'
  WHERE idempotency_key = 'quiet_hours:' || p_key AND status IN ('pending', 'retry_wait')
    AND category_key = 'legacy_quiet_hours_push';
$function$;

-- Asked just before sending, because a push can wait overnight: is it still true? An event that was
-- cancelled, taken down or has started, and a person who is no longer going, hear nothing.
CREATE FUNCTION public.guest_moment_still_true_v1(p_type text, p_user_id uuid, p_data jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_event public.events%ROWTYPE;
BEGIN
  IF p_type NOT IN ('event_reminder_guest', 'followed_brand_event') THEN RETURN true; END IF;
  SELECT * INTO v_event FROM public.events e WHERE e.id = (p_data->>'eventId')::uuid;
  IF NOT FOUND OR v_event.deleted_at IS NOT NULL OR v_event.status NOT IN ('scheduled', 'live') THEN RETURN false; END IF;
  IF p_type = 'followed_brand_event' THEN RETURN v_event.visibility = 'public'; END IF;
  IF (p_data->>'startsAt')::timestamptz <= now() THEN RETURN false; END IF;
  IF p_data->>'ticketId' IS NOT NULL THEN
    RETURN EXISTS (SELECT 1 FROM public.tickets t WHERE t.id = (p_data->>'ticketId')::uuid
                     AND t.holder_user_id = p_user_id AND t.status = 'valid');
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.event_rsvps r WHERE r.id = (p_data->>'registrationId')::uuid
                   AND r.rsvp_status = 'going' AND r.approval_status = 'approved')
    AND (p_data->>'guestId' IS NULL OR EXISTS (SELECT 1 FROM public.event_rsvp_guests g
           WHERE g.id = (p_data->>'guestId')::uuid AND g.matched_user_id = p_user_id));
END;
$function$;

-- The account that has proved it owns this email or number, or null.
CREATE FUNCTION public.guest_moment_account_v1(p_email text, p_phone text)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_user uuid; v_email text := NULLIF(lower(btrim(p_email)), ''); v_phone text := NULLIF(btrim(p_phone), '');
BEGIN
  FOR v_user IN
    SELECT x.id FROM (
      SELECT public.issue_4063_auth_user_for_email(v_email) AS id, 1 AS rank WHERE v_email IS NOT NULL
      UNION ALL
      SELECT c.user_id, 2 FROM public.account_claim_contacts c WHERE c.revoked_at IS NULL
        AND ((c.channel = 'email' AND c.value = v_email) OR (c.channel = 'phone' AND c.value = v_phone))
      UNION ALL
      SELECT v.user_id, 3 FROM public.verified_phone_identities v WHERE v.phone_e164 = v_phone
    ) x WHERE x.id IS NOT NULL ORDER BY x.rank, x.id
  LOOP
    IF public.account_owns_contact(v_user, v_email, v_phone) THEN RETURN v_user; END IF;
  END LOOP;
  -- People who signed up with this number. The test database has no phone column on auth.users.
  IF v_phone IS NOT NULL AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'auth.users'::regclass AND a.attname = 'phone' AND NOT a.attisdropped) THEN
    EXECUTE 'SELECT u.id FROM auth.users u WHERE u.phone = $1 LIMIT 1' INTO v_user USING ltrim(v_phone, '+');
    IF public.account_owns_contact(v_user, v_email, v_phone) THEN RETURN v_user; END IF;
  END IF;
  RETURN NULL;
END;
$function$;

-- "Fri 26 Dec, 7:00 PM" in the place's own time; an unknown time zone reads as UTC.
CREATE FUNCTION public.guest_moment_local_v1(p_at timestamptz, p_timezone text)
RETURNS timestamp LANGUAGE plpgsql STABLE SET search_path = ''
AS $function$
BEGIN
  RETURN p_at AT TIME ZONE COALESCE(NULLIF(btrim(p_timezone), ''), 'UTC');
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN p_at AT TIME ZONE 'UTC';
END;
$function$;
CREATE FUNCTION public.guest_moment_when_v1(p_at timestamptz, p_timezone text)
RETURNS text LANGUAGE sql STABLE SET search_path = ''
AS $function$
  SELECT to_char(public.guest_moment_local_v1(p_at, p_timezone), 'Dy FMDD Mon, FMHH12:MI AM');
$function$;

-- ── 3. Things that just happened ────────────────────────────────────────────
-- The date, time or place changed. Follows the notice buyers already get by email, one per notice.
-- RSVP guests already have a push of their own for this.
CREATE FUNCTION public.guest_moment_event_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_event record; v_notice record; v_person record; v_email text; v_phone text;
BEGIN
  IF NOT public.push_moment_live_v1('event_changed_push') THEN RETURN NULL; END IF;
  BEGIN
    SELECT e.id, e.title, e.brand_id INTO v_event FROM public.events e
    WHERE e.id = NEW.event_id AND e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL;
    SELECT n.id, n.edited_by, n.created_at INTO v_notice FROM public.event_edit_notices n
    WHERE n.id = (NEW.payload->>'noticeId')::uuid;
    IF v_event.id IS NULL OR v_notice.id IS NULL THEN RETURN NULL; END IF;
    v_email := NULLIF(lower(btrim(NEW.payload->>'recipientEmail')), '');
    v_phone := NULLIF(btrim(NEW.payload->>'recipientPhone'), '');
    FOR v_person IN
      SELECT DISTINCT ON (x.user_id) x.user_id, x.order_id
      FROM (
        SELECT o.buyer_user_id AS user_id, o.id AS order_id
        FROM public.orders o
        WHERE o.event_id = NEW.event_id AND o.payment_status IN ('paid', 'partial_refund')
          AND o.cancelled_at IS NULL AND o.buyer_user_id IS NOT NULL
          AND (lower(btrim(o.buyer_email)) = v_email OR o.buyer_phone_e164 = v_phone)
          AND EXISTS (SELECT 1 FROM public.tickets t WHERE t.order_id = o.id AND t.status IN ('valid', 'used'))
        UNION ALL
        SELECT t.holder_user_id, NULL FROM public.tickets t
        WHERE t.event_id = NEW.event_id AND t.status = 'valid' AND t.transfer_state = 'claimed'
          AND t.holder_user_id IS NOT NULL
          AND (lower(btrim(t.holder_email)) = v_email OR lower(btrim(t.attendee_email)) = v_email OR t.holder_phone_e164 = v_phone)
      ) x
      ORDER BY x.user_id, x.order_id NULLS LAST
    LOOP
      CONTINUE WHEN v_person.user_id = v_notice.edited_by;
      PERFORM public.guest_moment_enqueue_v1(
        'event_changed_push', v_person.user_id, v_notice.created_at,
        'buyer_event_updated:' || v_notice.id || ':' || v_person.user_id, 'buyer_event_updated',
        v_event.title || ' has changed',
        'The host updated the details. Check the date, time and place before you go.',
        jsonb_build_object('eventId', v_event.id, 'orderId', v_person.order_id, 'brandId', v_event.brand_id,
          'eventTitle', v_event.title),
        CASE WHEN v_person.order_id IS NULL THEN 'mingla://event/' || v_event.id
             ELSE 'mingla://purchases/order/' || v_person.order_id END,
        v_event.brand_id);
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment event_changed_push: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_event_changed AFTER INSERT ON public.rsvp_notifications
  FOR EACH ROW WHEN (NEW.template_key = 'buyer_event_updated')
  EXECUTE FUNCTION public.guest_moment_event_changed();

-- A card instalment did not go through. The other provider's instalments already push, with a link
-- to pay. A flexible payment is made by the buyer there and then, so it says nothing.
CREATE FUNCTION public.guest_moment_instalment_failed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v record;
BEGIN
  IF NOT public.push_moment_live_v1('instalment_failed_buyer') THEN RETURN NULL; END IF;
  BEGIN
    SELECT o.id, o.buyer_user_id, o.at_risk, e.id AS event_id, e.title, e.brand_id INTO v
    FROM public.orders o JOIN public.events e ON e.id = o.event_id
    WHERE o.id = NEW.order_id AND o.cancelled_at IS NULL AND o.payment_status IN ('paid', 'partial_refund', 'pending')
      AND e.status <> 'cancelled';
    IF v.id IS NULL THEN RETURN NULL; END IF;
    PERFORM public.guest_moment_enqueue_v1(
      'instalment_failed_buyer', v.buyer_user_id, now(),
      'installment_payment_failed:' || NEW.id || ':' || NEW.retry_count, 'installment_payment_failed',
      'Your payment didn''t go through',
      'We couldn''t take your payment for ' || v.title || '. Open your booking to sort it out.',
      jsonb_build_object('orderId', v.id, 'installmentId', NEW.id, 'eventId', v.event_id,
        'brandId', v.brand_id, 'eventTitle', v.title),
      'mingla://purchases/order/' || v.id, v.brand_id,
      -- The charge run and the provider's own message can both record one failure.
      jsonb_build_object('group', NEW.id, 'gap', '6 hours'));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment instalment_failed_buyer: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_instalment_failed AFTER UPDATE OF status, retry_count ON public.order_installments
  FOR EACH ROW WHEN (NEW.status = 'failed' AND NEW.provider = 'stripe' AND NEW.kind = 'scheduled'
    AND (OLD.status IS DISTINCT FROM 'failed' OR NEW.retry_count > OLD.retry_count))
  EXECUTE FUNCTION public.guest_moment_instalment_failed();

-- A waitlist spot is held; given back to the queue, an unsent push is taken back.
CREATE FUNCTION public.guest_moment_waitlist()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_event record;
BEGIN
  IF NOT public.push_moment_live_v1('waitlist_spot_push') THEN RETURN NULL; END IF;
  BEGIN
    IF OLD.status = 'invited' THEN
      PERFORM public.guest_moment_withdraw_v1(
        'waitlist_spot_open:' || OLD.id || ':' || floor(extract(epoch FROM OLD.invited_at))::bigint);
      RETURN NULL;
    END IF;
    SELECT e.id, e.title, e.brand_id INTO v_event FROM public.events e
    WHERE e.id = NEW.event_id AND e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL;
    IF v_event.id IS NULL THEN RETURN NULL; END IF;
    PERFORM public.guest_moment_enqueue_v1(
      'waitlist_spot_push', public.guest_moment_account_v1(NEW.email, public.mingla_e164_normalize(NEW.phone)),
      NEW.invited_at,
      'waitlist_spot_open:' || NEW.id || ':' || floor(extract(epoch FROM NEW.invited_at))::bigint,
      'waitlist_spot_open',
      'A spot opened for ' || v_event.title,
      'We''re holding it for you for 24 hours. Get your ticket before it goes.',
      jsonb_build_object('eventId', v_event.id, 'brandId', v_event.brand_id, 'eventTitle', v_event.title),
      'mingla://event/' || v_event.id, v_event.brand_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment waitlist_spot_push: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_waitlist AFTER UPDATE OF status ON public.waitlist_entries
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status
    AND ((NEW.status = 'invited' AND NEW.invited_at IS NOT NULL) OR (OLD.status = 'invited' AND OLD.invited_at IS NOT NULL)))
  EXECUTE FUNCTION public.guest_moment_waitlist();

-- A food order is ready, or the venue cancelled it. A venue cancels signed in as itself; a guest
-- cancels through the server, which has no signed-in person, so that never counts.
CREATE FUNCTION public.guest_moment_venue_order()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_venue text; v_actor uuid := auth.uid(); v_ready boolean := NEW.fulfillment_status = 'ready';
BEGIN
  IF NOT public.push_moment_live_v1('venue_order_update') THEN RETURN NULL; END IF;
  BEGIN
    IF v_actor IS NOT DISTINCT FROM NEW.buyer_user_id OR NEW.taken_by_user_id = NEW.buyer_user_id
       OR (NOT v_ready AND (v_actor IS NULL OR (NEW.money_path = 'mingla' AND NEW.payment_status = 'pending'))) THEN
      RETURN NULL;
    END IF;
    SELECT vl.name INTO v_venue FROM public.venue_listings vl WHERE vl.id = NEW.venue_id;
    v_venue := COALESCE(v_venue, 'The venue');
    IF NOT v_ready THEN
      PERFORM public.guest_moment_withdraw_v1('venue_order:' || NEW.id || ':ready');
    END IF;
    PERFORM public.guest_moment_enqueue_v1(
      'venue_order_update', NEW.buyer_user_id, now(),
      'venue_order:' || NEW.id || ':' || NEW.fulfillment_status,
      CASE WHEN v_ready THEN 'venue_order_ready' ELSE 'venue_order_cancelled' END,
      CASE WHEN v_ready THEN 'Your order is ready' ELSE 'Your order was cancelled' END,
      CASE WHEN v_ready THEN v_venue || ' has your order ready' || COALESCE('. Pickup code ' || NULLIF(btrim(NEW.pickup_code), ''), '') || '.'
           ELSE v_venue || ' cancelled your order. Ask the team there if you need a hand.' END,
      jsonb_build_object('venueOrderId', NEW.id, 'venueId', NEW.venue_id, 'brandId', NEW.brand_id, 'venueName', v_venue),
      'mingla://purchases/venue_order/' || NEW.id, NEW.brand_id, '{"at_night": true}');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment venue_order_update: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_venue_order AFTER UPDATE OF fulfillment_status ON public.venue_orders
  FOR EACH ROW WHEN (NEW.buyer_user_id IS NOT NULL AND NEW.fulfillment_status IS DISTINCT FROM OLD.fulfillment_status
    AND NEW.fulfillment_status IN ('ready', 'cancelled') AND OLD.fulfillment_status <> 'held')
  EXECUTE FUNCTION public.guest_moment_venue_order();

-- A ticket sent to a friend, and the friend claiming it. Taken back or claimed before the push
-- went out: the push is taken back too.
CREATE FUNCTION public.guest_moment_ticket_sent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v record; v_friend uuid; v_name text;
BEGIN
  IF NOT public.push_moment_live_v1('ticket_sent_friend') THEN RETURN NULL; END IF;
  BEGIN
    IF OLD.transfer_state = 'offered' AND OLD.transfer_offered_at IS NOT NULL THEN
      PERFORM public.guest_moment_withdraw_v1(
        'ticket_from_friend:' || OLD.id || ':' || floor(extract(epoch FROM OLD.transfer_offered_at))::bigint);
    END IF;
    IF NEW.status <> 'valid' OR NEW.transfer_state NOT IN ('offered', 'claimed') THEN RETURN NULL; END IF;
    SELECT e.id, e.title, e.brand_id, o.id AS order_id, o.buyer_user_id INTO v
    FROM public.orders o JOIN public.events e ON e.id = o.event_id
    WHERE o.id = NEW.order_id AND e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL;
    IF v.id IS NULL THEN RETURN NULL; END IF;
    IF NEW.transfer_state = 'offered' THEN
      v_friend := public.guest_moment_account_v1(NEW.holder_email, NEW.holder_phone_e164);
      IF v_friend IS NULL OR v_friend = v.buyer_user_id THEN RETURN NULL; END IF;
      v_name := COALESCE(NULLIF(btrim(NEW.holder_sender_first_name), ''), 'A friend');
      PERFORM public.guest_moment_enqueue_v1(
        'ticket_sent_friend', v_friend, NEW.transfer_offered_at,
        'ticket_from_friend:' || NEW.id || ':' || floor(extract(epoch FROM NEW.transfer_offered_at))::bigint,
        'ticket_from_friend',
        v_name || ' sent you a ticket', v.title || '. Open Mingla to add it to your tickets.',
        jsonb_build_object('ticketId', NEW.id, 'eventId', v.id, 'brandId', v.brand_id,
          'friendName', v_name, 'eventTitle', v.title),
        'mingla://event/' || v.id, v.brand_id);
    ELSIF NEW.holder_user_id IS DISTINCT FROM v.buyer_user_id THEN
      v_name := COALESCE(NULLIF(split_part(btrim(NEW.holder_name), ' ', 1), ''), 'Your friend');
      PERFORM public.guest_moment_enqueue_v1(
        'ticket_sent_friend', v.buyer_user_id, NEW.transfer_claimed_at,
        'ticket_claimed_by_friend:' || NEW.id || ':' || floor(extract(epoch FROM NEW.transfer_claimed_at))::bigint,
        'ticket_claimed_by_friend',
        v_name || ' has your ticket', 'The ticket you sent for ' || v.title || ' is in their Mingla account.',
        jsonb_build_object('orderId', v.order_id, 'ticketId', NEW.id, 'eventId', v.id, 'brandId', v.brand_id,
          'friendName', v_name, 'eventTitle', v.title),
        'mingla://purchases/order/' || v.order_id, v.brand_id);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment ticket_sent_friend: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_ticket_sent AFTER UPDATE OF transfer_state ON public.tickets
  FOR EACH ROW WHEN (NEW.transfer_state IS DISTINCT FROM OLD.transfer_state)
  EXECUTE FUNCTION public.guest_moment_ticket_sent();

-- A refund on the second provider. Card refunds already push from the first provider's messages.
CREATE FUNCTION public.guest_moment_refund()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v record;
BEGIN
  IF NOT public.push_moment_live_v1('refund_or_pass_cancelled') THEN RETURN NULL; END IF;
  BEGIN
    SELECT o.id, o.buyer_user_id, e.id AS event_id, e.title, e.brand_id INTO v
    FROM public.orders o JOIN public.events e ON e.id = o.event_id JOIN public.brands b ON b.id = e.brand_id
    WHERE o.id = NEW.order_id AND b.payment_provider = 'paystack' AND o.payment_method NOT IN ('cash', 'manual', 'free');
    IF v.id IS NULL OR v.buyer_user_id IS NOT DISTINCT FROM NEW.initiated_by THEN RETURN NULL; END IF;
    PERFORM public.guest_moment_enqueue_v1(
      'refund_or_pass_cancelled', v.buyer_user_id, now(),
      'buyer_refund_issued:' || NEW.id, 'buyer_refund_issued',
      'Your refund is on its way',
      public.issue_4430_money_words(NEW.amount_cents, NEW.currency::text) || ' for ' || v.title
        || ' is going back to the way you paid. Banks can take a few days.',
      jsonb_build_object('orderId', v.id, 'eventId', v.event_id, 'brandId', v.brand_id, 'eventTitle', v.title,
        'amountText', public.issue_4430_money_words(NEW.amount_cents, NEW.currency::text)),
      'mingla://purchases/order/' || v.id, v.brand_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment refund: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_refund_new AFTER INSERT ON public.refunds
  FOR EACH ROW WHEN (NEW.status = 'succeeded') EXECUTE FUNCTION public.guest_moment_refund();
CREATE TRIGGER guest_moment_refund_done AFTER UPDATE OF status ON public.refunds
  FOR EACH ROW WHEN (NEW.status = 'succeeded' AND OLD.status IS DISTINCT FROM 'succeeded')
  EXECUTE FUNCTION public.guest_moment_refund();

-- The host cancelled one booking on a trip. A buyer who cancels their own, a trip cancelled as a
-- whole and a free booking (which already pushes) are left out.
CREATE FUNCTION public.guest_moment_trip_booking_cancelled()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_event record;
BEGIN
  IF NOT public.push_moment_live_v1('refund_or_pass_cancelled') THEN RETURN NULL; END IF;
  BEGIN
    SELECT e.id, e.title, e.brand_id INTO v_event FROM public.events e
    WHERE e.id = NEW.event_id AND e.event_type = 'trip' AND e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL;
    IF v_event.id IS NULL THEN RETURN NULL; END IF;
    PERFORM public.guest_moment_enqueue_v1(
      'refund_or_pass_cancelled', NEW.buyer_user_id, now(),
      'buyer_order_cancelled:' || NEW.id || ':trip', 'buyer_order_cancelled',
      'Your trip booking was cancelled',
      'The host cancelled your booking for ' || v_event.title || '. Open it to see what happens next.',
      jsonb_build_object('orderId', NEW.id, 'eventId', v_event.id, 'brandId', v_event.brand_id, 'eventTitle', v_event.title),
      'mingla://purchases/order/' || NEW.id, v_event.brand_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment trip booking cancelled: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_trip_booking_cancelled AFTER UPDATE OF cancelled_at ON public.orders
  FOR EACH ROW WHEN (OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL AND NEW.buyer_user_id IS NOT NULL
    AND NEW.cancelled_by IS NOT NULL AND NEW.cancelled_by IS DISTINCT FROM NEW.buyer_user_id
    AND NEW.payment_method <> 'free' AND NEW.payment_status <> 'cancelled')
  EXECUTE FUNCTION public.guest_moment_trip_booking_cancelled();

-- Three messages that already land in the inbox without a push: a cancelled guest pass, a
-- membership that ended and one that lapsed. The push is for that same inbox row.
CREATE FUNCTION public.guest_moment_inbox_row()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_pass boolean := NEW.type = 'rsvp_guest_pass_removed';
  v_moment text := CASE WHEN v_pass THEN 'refund_or_pass_cancelled' ELSE 'membership_stay_updates' END;
  v_event text := COALESCE(NEW.data->>'eventId', NEW.related_id);
BEGIN
  IF NOT public.push_moment_live_v1(v_moment) THEN RETURN NULL; END IF;
  BEGIN
    -- Someone who has just left a membership knows.
    IF NOT v_pass AND NEW.idempotency_key ~ ':(leaving|now)$' AND EXISTS (
         SELECT 1 FROM public.venue_membership_subscriptions s
         WHERE s.id::text = split_part(NEW.idempotency_key, ':', 2) AND s.cancel_requested_by = 'member') THEN
      RETURN NULL;
    END IF;
    PERFORM public.guest_moment_enqueue_v1(
      v_moment, NEW.user_id, NEW.created_at, NEW.idempotency_key, NEW.type, NEW.title, NEW.body,
      CASE WHEN v_pass THEN jsonb_build_object('eventId', v_event)
           ELSE jsonb_build_object('brandId', NEW.brand_id, 'venueId', NEW.data->>'venue_id') END,
      COALESCE(NEW.deep_link, CASE WHEN v_pass THEN 'mingla://event/' || v_event END),
      NEW.brand_id, '{"on_row": true}');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment %: % %', v_moment, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_inbox_row AFTER INSERT ON public.notifications
  FOR EACH ROW WHEN (NEW.type IN ('rsvp_guest_pass_removed', 'venue_membership_ended', 'venue_membership_lapsed')
    AND NEW.idempotency_key IS NOT NULL)
  EXECUTE FUNCTION public.guest_moment_inbox_row();

-- A stay request ran out. Private hire and other venue offers already push for this.
CREATE FUNCTION public.guest_moment_stay_expired()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v record; v_unpaid boolean := NEW.safe_metadata->>'priorState' = 'approved_payment_required';
BEGIN
  IF NOT public.push_moment_live_v1('membership_stay_updates') THEN RETURN NULL; END IF;
  BEGIN
    SELECT g.id, g.user_id, g.brand_id, g.venue_id, vl.name INTO v
    FROM public.stay_reservation_groups g JOIN public.venue_listings vl ON vl.id = g.venue_id
    WHERE g.id = NEW.group_id AND g.offer_kind IS NULL;
    IF v.id IS NULL THEN RETURN NULL; END IF;
    PERFORM public.guest_moment_enqueue_v1(
      'membership_stay_updates', v.user_id, NEW.created_at, 'stay_request_expired:' || v.id, 'stay_request_expired',
      'Your stay request ran out',
      CASE WHEN v_unpaid THEN 'Your stay at ' || v.name || ' wasn''t paid for in time, so the hold ended. You can ask again.'
           ELSE v.name || ' didn''t reply in time. You can ask again or pick other dates.' END,
      jsonb_build_object('venueId', v.venue_id, 'brandId', v.brand_id, 'bookingId', v.id, 'venueName', v.name),
      'mingla://likes?tab=calendar', v.brand_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment stay request: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_stay_expired AFTER INSERT ON public.stay_reservation_events
  FOR EACH ROW WHEN (NEW.event_type = 'stay_request_expired') EXECUTE FUNCTION public.guest_moment_stay_expired();

-- An amount in words, also used by the host and staff moments. Some currencies have no cents.
CREATE FUNCTION public.host_moment_money_v1(p_minor bigint, p_currency text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  -- orch-strict-grep-allow offering-currency-list: how to print an amount (currencies with no cents), not which are allowed
  SELECT CASE WHEN upper(p_currency) IN ('BIF','CLP','DJF','GNF','JPY','KMF','KRW','MGA','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF')
    THEN upper(p_currency) || ' ' || to_char(p_minor, 'FM999,999,999,990')
    ELSE public.issue_4430_money_words(p_minor, p_currency) END
$$;

-- A payout that will not be tried again, or that came back. A payout still being retried says
-- nothing. The key is the one the payout run uses, so nobody hears the same failure twice; people
-- whose referral payout already has its own notice are left to that one.
CREATE FUNCTION public.guest_moment_payout_failed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  IF NOT public.push_moment_live_v1('payee_payout_failed') THEN RETURN NULL; END IF;
  BEGIN
    IF EXISTS (SELECT 1 FROM public.payee_shares s JOIN public.referral_members m ON m.id = s.member_id
               WHERE s.payout_id = NEW.id AND m.role <> 'buyer') THEN
      RETURN NULL;
    END IF;
    PERFORM public.guest_moment_enqueue_v1(
      'payee_payout_failed', NEW.payee_user_id, now(), 'payee-payout-failed:' || NEW.id,
      'payee.payout_account_needs_attention',
      'Your payout didn''t arrive',
      public.host_moment_money_v1(NEW.amount_minor, NEW.currency) || ' couldn''t be sent. The money is still yours. Check your payout details.',
      jsonb_build_object('payoutId', NEW.id,
        'amountText', public.host_moment_money_v1(NEW.amount_minor, NEW.currency)),
      'mingla://earnings');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest moment payee_payout_failed: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER guest_moment_payout_failed AFTER UPDATE OF status ON public.payee_payouts
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status
    AND (NEW.status = 'reversed' OR (NEW.status = 'failed' AND NEW.next_attempt_at IS NULL)))
  EXECUTE FUNCTION public.guest_moment_payout_failed();

-- ── 4. Things that are due ──────────────────────────────────────────────────
-- Same windows as the buyer reminders (pg_notify_reminders_enqueue): the five-minute run looks at
-- everything starting 24 or 2 hours from now, seven minutes back and three ahead.
CREATE FUNCTION public.guest_moment_event_reminders(p_now timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v record; v_n integer := 0; v_when text;
BEGIN
  IF NOT public.push_moment_live_v1('event_reminder_guests') THEN RETURN 0; END IF;
  FOR v IN
    WITH bucket(name, low, high) AS (
      VALUES ('24h', p_now + interval '24 hours' - interval '7 minutes', p_now + interval '24 hours 3 minutes'),
             ('2h', p_now + interval '2 hours' - interval '7 minutes', p_now + interval '2 hours 3 minutes')
    ), due AS (
      SELECT b.name AS bucket, d.id AS date_id, d.event_id, d.is_master, d.start_at, d.timezone
      FROM bucket b JOIN public.event_dates d ON d.start_at >= b.low AND d.start_at < b.high
      WHERE d.status = 'active'
    ), people AS (
      SELECT d.bucket, d.event_id, d.date_id::text AS date_key, d.start_at, d.timezone, r.user_id,
             'mingla://purchases/rsvp/' || r.id AS link, NULL::uuid AS ticket_id, r.id AS registration_id, NULL::uuid AS guest_id
      FROM due d JOIN public.event_rsvps r ON r.event_id = d.event_id
      WHERE d.is_master AND r.user_id IS NOT NULL AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
      UNION ALL
      SELECT d.bucket, d.event_id, d.date_id::text, d.start_at, d.timezone, g.matched_user_id,
             'mingla://purchases/rsvp/' || g.id, NULL, r.id, g.id
      FROM due d JOIN public.event_rsvps r ON r.event_id = d.event_id
      JOIN public.event_rsvp_guests g ON g.rsvp_id = r.id
      WHERE d.is_master AND g.matched_user_id IS NOT NULL AND g.claimed_at IS NOT NULL
        AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
      UNION ALL
      -- A sent ticket: the dates on the ticket, else the date the order was for, else the main date.
      SELECT d.bucket, d.event_id, d.date_id::text, d.start_at, d.timezone, t.holder_user_id,
             'mingla://event/' || d.event_id, t.id, NULL, NULL
      FROM due d JOIN public.tickets t ON t.event_id = d.event_id
      JOIN public.orders o ON o.id = t.order_id
      WHERE t.holder_user_id IS NOT NULL AND t.transfer_state = 'claimed' AND t.status = 'valid'
        AND t.approval_status IN ('auto', 'approved')
        AND o.payment_status IN ('paid', 'partial_refund') AND o.cancelled_at IS NULL AND o.booked_start_at IS NULL
        AND CASE
              WHEN EXISTS (SELECT 1 FROM public.ticket_event_dates x WHERE x.ticket_id = t.id)
                THEN EXISTS (SELECT 1 FROM public.ticket_event_dates x WHERE x.ticket_id = t.id AND x.event_date_id = d.date_id)
              WHEN o.event_date_id IS NOT NULL THEN o.event_date_id = d.date_id
              ELSE d.is_master END
      UNION ALL
      SELECT b.name, t.event_id, 'booked:' || o.booked_start_at::text, o.booked_start_at, NULL, t.holder_user_id,
             'mingla://event/' || t.event_id, t.id, NULL, NULL
      FROM bucket b JOIN public.orders o ON o.booked_start_at >= b.low AND o.booked_start_at < b.high
      JOIN public.tickets t ON t.order_id = o.id
      WHERE t.holder_user_id IS NOT NULL AND t.transfer_state = 'claimed' AND t.status = 'valid'
        AND t.approval_status IN ('auto', 'approved')
        AND o.payment_status IN ('paid', 'partial_refund') AND o.cancelled_at IS NULL
    )
    SELECT DISTINCT ON (p.bucket, p.event_id, p.date_key, p.user_id)
           p.*, e.title, e.brand_id, COALESCE(p.timezone, e.timezone) AS tz
    FROM people p JOIN public.events e ON e.id = p.event_id
    WHERE e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL
      -- Buyers with a ticket of their own already have the buyer reminder.
      AND NOT EXISTS (SELECT 1 FROM public.orders o JOIN public.tickets t ON t.order_id = o.id AND t.status = 'valid'
                      WHERE o.event_id = p.event_id AND o.buyer_user_id = p.user_id
                        AND o.payment_status IN ('paid', 'partial_refund'))
    ORDER BY p.bucket, p.event_id, p.date_key, p.user_id, p.guest_id NULLS FIRST, p.ticket_id
  LOOP
    v_when := public.guest_moment_when_v1(v.start_at, v.tz);
    IF public.guest_moment_enqueue_v1(
         'event_reminder_guests', v.user_id, NULL,
         'event_reminder_guest:' || v.event_id || ':' || v.date_key || ':' || to_char(v.start_at AT TIME ZONE 'UTC', 'YYYYMMDD') || ':' || v.bucket || ':' || v.user_id,
         'event_reminder_guest',
         CASE WHEN v.bucket = '2h' THEN v.title || ' starts soon' ELSE v.title || ' is coming up' END,
         'It starts ' || v_when || '. Your pass is in Mingla.',
         jsonb_build_object('eventId', v.event_id, 'brandId', v.brand_id, 'ticketId', v.ticket_id,
           'registrationId', v.registration_id, 'guestId', v.guest_id, 'eventTitle', v.title, 'whenText', v_when,
           'startsAt', v.start_at),
         v.link, v.brand_id,
         -- Two hours to go rings at night. The day-before one waits for the morning.
         jsonb_build_object('at_night', v.bucket = '2h')) THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$function$;

-- A plan with friends: the evening before, the morning of, and how it went. In each person's own
-- time. The plan's day is in the key, so a plan that moves is announced for its new day.
CREATE FUNCTION public.guest_moment_plan_reminders(p_now timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v record; v_n integer := 0; v_step text; v_title text; v_time text; v_hour integer; v_ends timestamptz;
BEGIN
  IF NOT public.push_moment_live_v1('plan_reminders') THEN RETURN 0; END IF;
  FOR v IN
    SELECT c.id, c.user_id, c.card_id, c.chat_plan_id, c.status, c.scheduled_at, c.duration_minutes, c.feedback_status,
           COALESCE(NULLIF(btrim(c.card_data->>'title'), ''), NULLIF(btrim(c.card_data->>'name'), ''), 'your plan') AS title,
           public.guest_moment_local_v1(c.scheduled_at, COALESCE(p.timezone, 'America/New_York')) AS local_at,
           public.guest_moment_local_v1(p_now, COALESCE(p.timezone, 'America/New_York')) AS local_now
    FROM public.calendar_entries c JOIN public.profiles p ON p.id = c.user_id
    WHERE c.scheduled_at BETWEEN p_now - interval '36 hours' AND p_now + interval '48 hours'
      AND (c.chat_plan_id IS NOT NULL OR c.source = 'collaboration')
      AND c.status IN ('pending', 'confirmed', 'completed') AND c.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.chat_plans cp WHERE cp.id = c.chat_plan_id AND cp.status <> 'scheduled')
  LOOP
    v_hour := extract(hour FROM v.local_now);
    v_ends := v.scheduled_at + make_interval(mins => COALESCE(NULLIF(v.duration_minutes, 0), 120));
    v_step := CASE
      WHEN v.status <> 'completed' AND v.local_at::date = v.local_now::date + 1 AND v_hour BETWEEN 17 AND 20 THEN 'tomorrow'
      WHEN v.status <> 'completed' AND v.local_at::date = v.local_now::date AND v_hour >= 8
           AND v.scheduled_at > p_now + interval '30 minutes' THEN 'today'
      WHEN p_now >= v_ends + interval '1 hour' AND p_now < v_ends + interval '24 hours' AND v_hour BETWEEN 9 AND 21
           AND COALESCE(v.feedback_status, 'pending') = 'pending'
           AND NOT EXISTS (SELECT 1 FROM public.experience_feedback f WHERE f.user_id = v.user_id AND f.card_id = v.card_id)
        THEN 'feedback' END;
    CONTINUE WHEN v_step IS NULL;
    v_time := ' at ' || to_char(v.local_at, 'FMHH12:MI AM');
    IF public.guest_moment_enqueue_v1(
         'plan_reminders', v.user_id, NULL,
         'plan_' || v_step || ':' || v.id || ':' || to_char(v.local_at, 'YYYYMMDD'),
         CASE v_step WHEN 'tomorrow' THEN 'calendar_reminder_tomorrow' WHEN 'today' THEN 'calendar_reminder_today'
                     ELSE 'visit_feedback_prompt' END,
         CASE v_step WHEN 'tomorrow' THEN 'Tomorrow: ' || v.title WHEN 'today' THEN 'Today: ' || v.title
                     ELSE 'How was ' || v.title || '?' END,
         CASE v_step WHEN 'tomorrow' THEN v.title || ' is tomorrow' || v_time || '.'
                     WHEN 'today' THEN 'It''s on today' || v_time || '. Have a good one.'
                     ELSE 'Leave a quick review. It helps us find you better plans.' END,
         jsonb_build_object('calendarEntryId', v.id, 'experienceName', v.title, 'timeClause', v_time),
         CASE WHEN v_step = 'feedback' THEN 'mingla://review/' || COALESCE(v.card_id, v.id::text)
              ELSE 'mingla://calendar/' || v.id END) THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$function$;

-- A followed brand added something a stranger can see on its page. It waits 15 minutes after
-- publishing, in case the host takes it straight down again.
CREATE FUNCTION public.guest_moment_followed_brands(p_now timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_event record; v_follow record; v_n integer := 0;
BEGIN
  IF NOT public.push_moment_live_v1('followed_brand_event') THEN RETURN 0; END IF;
  FOR v_event IN
    SELECT e.id, e.title, e.published_at, e.created_by, e.brand_id, b.name AS brand_name, b.account_id
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL
    WHERE e.deleted_at IS NULL AND e.published_at > p_now - interval '2 hours'
      AND e.published_at <= p_now - interval '15 minutes'
      AND e.visibility = 'public' AND e.status IN ('scheduled', 'live')
      AND EXISTS (SELECT 1 FROM public.pg_public_brand_upcoming(b.slug, p_now, 100) u WHERE u.offering_id = e.id)
    ORDER BY e.published_at, e.id
  LOOP
    FOR v_follow IN
      SELECT f.user_id FROM public.brand_follows f
      WHERE f.brand_id = v_event.brand_id AND f.created_at <= v_event.published_at
        AND f.user_id IS DISTINCT FROM v_event.created_by AND f.user_id IS DISTINCT FROM v_event.account_id
        AND NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = f.brand_id
                          AND m.user_id = f.user_id AND m.removed_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM public.notification_preferences n WHERE n.user_id = f.user_id
                          AND (NOT n.push_enabled OR NOT n.marketing))
        AND public.biz_brand_follow_channel_ok(f.user_id, f.brand_id, 'push')
      ORDER BY f.created_at, f.id
    LOOP
      IF public.guest_moment_enqueue_v1(
           'followed_brand_event', v_follow.user_id, v_event.published_at,
           'followed_brand_event:' || v_event.id || ':' || v_follow.user_id, 'followed_brand_event',
           'New from ' || v_event.brand_name, v_event.title,
           jsonb_build_object('eventId', v_event.id, 'brandId', v_event.brand_id,
             'brandName', v_event.brand_name, 'eventTitle', v_event.title),
           'mingla://event/' || v_event.id, v_event.brand_id,
           jsonb_build_object('group', v_event.brand_id, 'gap', '24 hours', 'delay_seconds', 1 + v_n * 6)) THEN
        v_n := v_n + 1;
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_n;
END;
$function$;

-- Check-in is tomorrow, in the property's own time, during its day.
CREATE FUNCTION public.guest_moment_stay_check_in(p_now timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v record; v_n integer := 0;
BEGIN
  IF NOT public.push_moment_live_v1('membership_stay_updates') THEN RETURN 0; END IF;
  FOR v IN
    SELECT x.* FROM (
      SELECT g.id, g.user_id, g.brand_id, g.venue_id, vl.name, min(l.room_check_in) AS check_in,
             public.guest_moment_local_v1(p_now, public.issue_4490_venue_timezone(g.venue_id)) AS local_now
      FROM public.stay_reservation_lines l
      JOIN public.stay_reservation_groups g ON g.id = l.group_id
      JOIN public.venue_listings vl ON vl.id = g.venue_id
      WHERE l.kind = 'room' AND l.state = 'confirmed' AND g.offer_kind IS NULL AND g.user_id IS NOT NULL
        AND g.state IN ('confirmed', 'partially_cancelled')
        AND l.room_check_in BETWEEN (p_now AT TIME ZONE 'UTC')::date AND (p_now AT TIME ZONE 'UTC')::date + 2
      GROUP BY g.id, vl.name
    ) x
    WHERE x.check_in = x.local_now::date + 1 AND extract(hour FROM x.local_now) BETWEEN 10 AND 20
  LOOP
    IF public.guest_moment_enqueue_v1(
         'membership_stay_updates', v.user_id, NULL, 'stay_check_in_tomorrow:' || v.id || ':' || v.check_in,
         'stay_check_in_tomorrow',
         'Check-in is tomorrow', 'Your stay at ' || v.name || ' starts ' || to_char(v.check_in, 'Dy FMDD Mon') || '.',
         jsonb_build_object('venueId', v.venue_id, 'brandId', v.brand_id, 'bookingId', v.id, 'venueName', v.name,
           'whenText', to_char(v.check_in, 'Dy FMDD Mon')),
         'mingla://likes?tab=calendar', v.brand_id) THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$function$;

-- The five-minute run. One part failing does not stop the others; the caller is told which.
CREATE FUNCTION public.guest_moments_tick_v1(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_out jsonb := '{}'; v_errors jsonb := '[]'; v_part text; v_n integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.push_moment_testers) AND NOT EXISTS (
       SELECT 1 FROM public.push_moments m WHERE m.enabled
         AND m.moment IN ('event_reminder_guests', 'plan_reminders', 'followed_brand_event', 'membership_stay_updates')) THEN
    RETURN '{"idle": true}';
  END IF;
  FOREACH v_part IN ARRAY ARRAY['event_reminders', 'plan_reminders', 'followed_brands', 'stay_check_in'] LOOP
    BEGIN
      v_n := CASE v_part
        WHEN 'event_reminders' THEN public.guest_moment_event_reminders(p_now)
        WHEN 'plan_reminders' THEN public.guest_moment_plan_reminders(p_now)
        WHEN 'followed_brands' THEN public.guest_moment_followed_brands(p_now)
        ELSE public.guest_moment_stay_check_in(p_now) END;
      v_out := v_out || jsonb_build_object(v_part, v_n);
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors || jsonb_build_array(v_part || ': ' || SQLERRM);
    END;
  END LOOP;
  RETURN v_out || CASE WHEN v_errors = '[]' THEN '{}'::jsonb ELSE jsonb_build_object('errors', v_errors) END;
END;
$function$;

-- The daily run. Finish signing up: joined more than a day ago and never finished. Come back:
-- finished, and not seen for a week. One a week per person across both, and it stops after four.
CREATE FUNCTION public.guest_lifecycle_nudges_v1(p_limit integer DEFAULT 300)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v record; v_signup integer := 0; v_back integer := 0; v_left integer := LEAST(GREATEST(COALESCE(p_limit, 300), 0), 500);
BEGIN
  IF NOT public.push_moment_live_v1('finish_signup_come_back') THEN RETURN '{"idle": true}'; END IF;
  FOR v IN
    SELECT p.id, p.has_completed_onboarding IS NOT TRUE AS unfinished, sent.n
    FROM public.profiles p JOIN auth.users u ON u.id = p.id
    CROSS JOIN LATERAL (
      SELECT count(*) AS n, max(s.created_at) AS last_at FROM public.guest_moment_sends s
      WHERE s.user_id = p.id AND s.moment = 'finish_signup_come_back') sent
    WHERE p.active AND NOT p.is_seed AND p.explorer_deleted_at IS NULL
      AND public.push_moment_on_v1('finish_signup_come_back', p.id)
      AND sent.n < 4 AND (sent.last_at IS NULL OR sent.last_at <= now() - interval '7 days')
      AND CASE WHEN p.has_completed_onboarding IS NOT TRUE THEN p.created_at < now() - interval '1 day'
               ELSE GREATEST(p.updated_at, u.last_sign_in_at, p.created_at) < now() - interval '7 days' END
      -- Someone who runs a brand and never finished Explorer signed up for the Host app.
      AND NOT (p.has_completed_onboarding IS NOT TRUE AND (
        EXISTS (SELECT 1 FROM public.brands b WHERE b.account_id = p.id AND b.deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.user_id = p.id AND m.removed_at IS NULL)))
      AND NOT EXISTS (SELECT 1 FROM public.notification_preferences n WHERE n.user_id = p.id
                        AND (NOT n.push_enabled OR NOT n.marketing))
    ORDER BY sent.last_at NULLS FIRST, p.created_at DESC, p.id
    LIMIT v_left
  LOOP
    IF public.guest_moment_enqueue_v1(
         'finish_signup_come_back', v.id, NULL, 'signup_come_back:' || v.id || ':' || (v.n + 1),
         CASE WHEN v.unfinished THEN 'onboarding_incomplete' ELSE 're_engagement' END,
         CASE WHEN v.unfinished THEN 'You''re almost there' ELSE 'See what''s on near you' END,
         CASE WHEN v.unfinished THEN 'Finish setting up and start finding things to do.'
              ELSE 'New places and events are waiting on Mingla.' END,
         '{}'::jsonb, CASE WHEN v.unfinished THEN 'mingla://onboarding' ELSE 'mingla://home' END, NULL,
         -- Ten a minute, so a batch never holds up anything that matters.
         jsonb_build_object('gap', '7 days', 'delay_seconds', 1 + (v_signup + v_back) * 6)) THEN
      IF v.unfinished THEN v_signup := v_signup + 1; ELSE v_back := v_back + 1; END IF;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('finish_signup', v_signup, 'come_back', v_back);
END;
$function$;

-- ── 5. Who may call what ────────────────────────────────────────────────────
DO $grants$
DECLARE v_fn regprocedure;
BEGIN
  FOR v_fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND (p.proname LIKE 'guest\_moment\_%' OR p.proname IN ('host_moment_money_v1', 'guest_moments_tick_v1', 'guest_lifecycle_nudges_v1')) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_fn);
  END LOOP;
END
$grants$;
GRANT EXECUTE ON FUNCTION public.guest_moment_still_true_v1(text, uuid, jsonb), public.guest_moments_tick_v1(timestamptz), public.guest_lifecycle_nudges_v1(integer) TO service_role;

COMMIT;
