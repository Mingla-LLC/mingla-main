-- #4931: moments hosts and their teams hear nothing about today, all switched off.
--
-- Each moment has its own switch in push_moments and its own category, business.<moment>. A trigger
-- or the five-minute reminder run works out who should know and writes one notification_outbox row
-- per person; the existing outbox drain sends it. Nothing here sends by itself and no job is added.
--
-- RULES
--   * Off is silent: with a switch off and no testers a moment costs one small read.
--   * Telling someone never fails the booking, payment or role change that caused it.
--   * Nobody is told about something they did, and only people on the team right now are told.
--     People Mingla added to help run a brand are not told: they are not that host's team.
--   * One stable key per moment and person, so replays never tell anyone twice.
--   * Between 10 PM and 8 AM where the person is, a row waits until 8 AM unless the thing it is
--     about happens within 12 hours. Waiting rows are dropped if the person leaves the team.
--
-- The rules it keeps are declared in the pg17 suite issue_4931_host_moments.implementor.
-- Rollback: UPDATE push_moments SET enabled = false for the moments below. Down path: drop the
-- host_moment_* triggers, then the host_moment* functions, then the categories and moments.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $precheck$
BEGIN
  IF to_regprocedure('public.push_moment_on_v1(text,uuid,timestamptz)') IS NULL
     OR to_regprocedure('public.push_moment_live_v1(text)') IS NULL THEN
    RAISE EXCEPTION '#4931: the push sender migration (20290317104931) must be applied first';
  END IF;
END
$precheck$;

-- ── 1. Switches and categories ──────────────────────────────────────────────

INSERT INTO public.push_moments (moment, about) VALUES
  ('table_booked', 'Host: a guest booked a table'),
  ('table_requested', 'Host: a guest asked for a table'),
  ('table_cancelled', 'Host: a guest cancelled a table'),
  ('private_hire_request', 'Host: a booking request is waiting (moves it from Explorer to Host)'),
  ('refund_stuck', 'Host: a refund is stuck (moves it from Explorer to Host)'),
  ('listing_removed', 'Host: Mingla removed or paused a listing (moves it from Explorer to Host)'),
  ('event_removed', 'Host: Mingla cancelled or removed an event, with the reason'),
  ('dispute_due_soon', 'Host: the reply to a payment dispute is due soon'),
  ('dispute_won', 'Host: a payment dispute was won'),
  ('dispute_lost', 'Host: a payment dispute was lost'),
  ('event_day', 'Host: event day, with the doors time and tickets sold'),
  ('door_duty', 'Host: you are on the door today'),
  ('morning_after', 'Host: the morning after an event, one summary'),
  ('campaign_finished', 'Host: a campaign finished sending'),
  ('campaign_failed', 'Host: a campaign failed'),
  ('campaign_paused', 'Host: a campaign was paused or stopped'),
  ('booking_cancelled_by_guest', 'Host: a guest cancelled a stay or private hire'),
  ('role_changed', 'Host: your role on a team changed'),
  ('role_removed', 'Host: you were removed from a team'),
  ('invite_declined', 'Host: someone declined your team invite'),
  ('daily_count', 'Host: one quiet daily count of followers, form answers and waitlist sign-ups'),
  ('money_alerts_admins', 'Host: admins get the money alerts owners already get')
ON CONFLICT (moment) DO NOTHING;

INSERT INTO public.notification_categories (key, section, is_transactional, urgency, default_channels, reach_mode) VALUES
  ('business.table_booked', 'Bookings', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.table_requested', 'Bookings', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.table_cancelled', 'Bookings', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.private_hire_request', 'Bookings', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.refund_stuck', 'Payments', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.listing_removed', 'Account', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.event_removed', 'Account', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.dispute_due_soon', 'Payments', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.dispute_won', 'Payments', true, 'normal', ARRAY['inapp','push'], 'reach_once'),
  ('business.dispute_lost', 'Payments', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.event_day', 'Events', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.door_duty', 'Events', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.morning_after', 'Events', true, 'normal', ARRAY['inapp','push'], 'reach_once'),
  ('business.campaign_finished', 'Marketing', true, 'normal', ARRAY['inapp','push'], 'reach_once'),
  ('business.campaign_failed', 'Marketing', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.campaign_paused', 'Marketing', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.booking_cancelled_by_guest', 'Bookings', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.role_changed', 'Team', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.role_removed', 'Team', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.invite_declined', 'Team', true, 'normal', ARRAY['inapp','push'], 'reach_once'),
  ('business.daily_count', 'Guests', true, 'low', ARRAY['inapp','push'], 'reach_once')
ON CONFLICT (key) DO NOTHING;

-- The daily count reads only the last day of these.
-- What is still waiting for one person: taken back when they leave a team, delete their account or a reply answers it.
CREATE INDEX IF NOT EXISTS notification_outbox_4931_waiting_idx ON public.notification_outbox (user_id) WHERE status IN ('pending', 'retry_wait');
CREATE INDEX IF NOT EXISTS brand_follows_4931_created_idx ON public.brand_follows (created_at);
CREATE INDEX IF NOT EXISTS brand_form_responses_4931_submitted_idx ON public.brand_form_responses (submitted_at);
CREATE INDEX IF NOT EXISTS waitlist_entries_4931_created_idx ON public.waitlist_entries (created_at);
CREATE INDEX IF NOT EXISTS venue_waitlist_4931_created_idx ON public.venue_waitlist (created_at);

-- ── 2. Words, zones and people ──────────────────────────────────────────────

-- The first of these that is a real time zone.
CREATE FUNCTION public.host_moment_zone_v1(VARIADIC p_zones text[])
RETURNS text LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE z text;
BEGIN
  FOREACH z IN ARRAY p_zones LOOP
    CONTINUE WHEN COALESCE(btrim(z), '') = '';
    BEGIN
      PERFORM now() AT TIME ZONE btrim(z);
      RETURN btrim(z);
    EXCEPTION WHEN OTHERS THEN
      NULL; -- not a zone; try the next one
    END;
  END LOOP;
  RETURN 'America/New_York';
END $$;

CREATE FUNCTION public.host_moment_count_v1(p_n bigint, p_one text, p_many text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT to_char(p_n, 'FM999,999,999,990') || ' ' || CASE WHEN p_n = 1 THEN p_one ELSE p_many END
$$;

-- People on this brand's own team right now with one of these roles.
CREATE FUNCTION public.host_moment_people_v1(p_brand_id uuid, p_roles text[], p_not uuid DEFAULT NULL)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT DISTINCT m.user_id FROM public.brand_team_members m
   WHERE m.brand_id = p_brand_id AND m.role = ANY (p_roles)
     AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
     AND m.granted_via IS DISTINCT FROM 'mingla_admin'
     AND m.user_id IS NOT NULL AND m.user_id IS DISTINCT FROM p_not
$$;

-- Writes one row for one person. False when the switch is off for them.
CREATE FUNCTION public.host_moment_tell_v1(
  p_moment text, p_brand_id uuid, p_user_id uuid, p_key text, p_title text, p_body text,
  p_link text, p_data jsonb, p_happened_at timestamptz,
  p_zone text DEFAULT NULL, p_soon timestamptz DEFAULT NULL, p_now timestamptz DEFAULT now())
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_zone text;
  v_local timestamp;
  v_hold timestamptz;
BEGIN
  IF p_user_id IS NULL OR p_brand_id IS NULL OR NOT public.push_moment_on_v1(p_moment, p_user_id, p_happened_at) THEN
    RETURN false;
  END IF;
  v_zone := public.host_moment_zone_v1(
    (SELECT p.timezone FROM public.profiles p WHERE p.id = p_user_id), p_zone,
    (SELECT b.default_timezone FROM public.brands b WHERE b.id = p_brand_id));
  v_local := p_now AT TIME ZONE v_zone;
  IF (v_local::time >= '22:00' OR v_local::time < '08:00')
     AND NOT COALESCE(p_soon BETWEEN p_now - interval '1 hour' AND p_now + interval '12 hours', false) THEN
    v_hold := (date_trunc('day', v_local) + CASE WHEN v_local::time >= '22:00' THEN interval '32 hours' ELSE interval '8 hours' END)
              AT TIME ZONE v_zone;
  END IF;
  INSERT INTO public.notification_outbox
    (category_key, user_id, brand_id, payload, idempotency_key, notification_group_key, status, next_attempt_at)
  VALUES ('business.' || p_moment, p_user_id, p_brand_id,
    jsonb_strip_nulls(COALESCE(p_data, '{}'::jsonb)) || jsonb_build_object(
      'title', left(p_title, 120), 'body', left(p_body, 400), 'brandId', p_brand_id, 'deep_link', p_link),
    'host_moment:' || p_moment || ':' || p_key || ':' || p_user_id, 'host_moment:' || p_brand_id,
    CASE WHEN v_hold IS NULL THEN 'pending' ELSE 'retry_wait' END, COALESCE(v_hold, p_now))
  ON CONFLICT (idempotency_key) DO NOTHING;
  RETURN true;
END $$;

-- ── 3. Tables ───────────────────────────────────────────────────────────────

CREATE FUNCTION public.host_moment_table_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_moment text := CASE NEW.status WHEN 'requested' THEN 'table_requested' WHEN 'confirmed' THEN 'table_booked' ELSE 'table_cancelled' END;
  v_title text := CASE NEW.status WHEN 'requested' THEN 'Table requested' WHEN 'confirmed' THEN 'Table booked' ELSE 'Table cancelled' END;
  v_venue record;
  v_zone text;
  v_body text;
  v_actor uuid;
  v_user uuid;
BEGIN
  IF NOT public.push_moment_live_v1(v_moment) OR NEW.reserved_for < now() THEN RETURN NULL; END IF;
  SELECT v.id, v.name INTO v_venue FROM public.venue_listings v WHERE v.id = NEW.venue_id AND v.brand_id = NEW.brand_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_zone := public.host_moment_zone_v1(public.issue_4490_venue_timezone(NEW.venue_id));
  v_actor := auth.uid();
  v_body := COALESCE(left(NULLIF(split_part(btrim(COALESCE(NEW.guest_name, '')), ' ', 1), ''), 40), 'A guest')
    || ', party of ' || NEW.party_size || '. '
    || to_char(NEW.reserved_for AT TIME ZONE v_zone, 'FMDy FMDD Mon, FMHH12:MI AM')
    || COALESCE(' at ' || NULLIF(btrim(v_venue.name), ''), '') || '.';
  FOR v_user IN
    SELECT u FROM public.host_moment_people_v1(NEW.brand_id, ARRAY['brand_owner','brand_admin']) u
    UNION
    -- That venue's staff who can open its bookings.
    SELECT m.user_id FROM public.brand_team_members m
      JOIN public.brand_team_member_venue_grants g ON g.member_id = m.id AND g.venue_id = NEW.venue_id
     WHERE m.brand_id = NEW.brand_id AND m.role = 'venue_staff' AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
       AND g.access_profile <> 'till_device' AND 'restaurant.manage_reservations' = ANY (g.capabilities)
  LOOP
    CONTINUE WHEN v_user = v_actor OR v_user = NEW.consumer_user_id OR v_user = NEW.booked_by_user_id;
    IF v_moment = 'table_cancelled' THEN
      -- Booked and cancelled in the same night: they never heard of it, so they hear neither.
      UPDATE public.notification_outbox o SET status = 'done', processed_at = now(), next_attempt_at = NULL, last_error = 'withdrawn'
       WHERE o.idempotency_key IN ('host_moment:table_booked:' || NEW.id || ':' || v_user, 'host_moment:table_requested:' || NEW.id || ':' || v_user)
         AND o.status IN ('pending', 'retry_wait');
      CONTINUE WHEN FOUND;
    END IF;
    PERFORM public.host_moment_tell_v1(v_moment, NEW.brand_id, v_user, NEW.id::text, v_title, v_body,
      'mingla-business://venue/' || NEW.venue_id,
      jsonb_build_object('venueId', NEW.venue_id, 'bookingId', NEW.id), now(), v_zone, NEW.reserved_for);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment table failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER host_moment_table_new AFTER INSERT ON public.reservations
  FOR EACH ROW WHEN (NEW.status IN ('requested','confirmed') AND NEW.created_via <> 'operator')
  EXECUTE FUNCTION public.host_moment_table_v1();
CREATE TRIGGER host_moment_table_cancelled AFTER UPDATE OF status ON public.reservations
  FOR EACH ROW WHEN (NEW.status = 'cancelled_by_guest' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.host_moment_table_v1();

-- ── 4. Notices that go to Explorer today ────────────────────────────────────

-- A booking request: the Host notice replaces the Explorer one, the email still goes.
CREATE FUNCTION public.host_moment_request_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_group record;
  v_kind text;
BEGIN
  IF NOT public.push_moment_live_v1('private_hire_request') THEN RETURN NEW; END IF;
  SELECT g.id, g.user_id, g.booked_by_user_id, g.offer_kind, g.total_minor, g.currency_code, v.id AS venue_id, v.name AS venue
    INTO v_group FROM public.stay_reservation_groups g JOIN public.venue_listings v ON v.id = g.venue_id
   WHERE g.id = (NEW.payload->>'venue_group_id')::uuid AND g.brand_id = NEW.brand_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.user_id IS NOT DISTINCT FROM v_group.user_id OR NEW.user_id IS NOT DISTINCT FROM v_group.booked_by_user_id THEN
    RETURN NEW;
  END IF;
  v_kind := CASE v_group.offer_kind WHEN 'private_hire' THEN 'Private hire request' WHEN 'group_package' THEN 'Group booking request'
    ELSE 'Booking request' END;
  IF public.host_moment_tell_v1('private_hire_request', NEW.brand_id, NEW.user_id, NEW.idempotency_key, v_kind,
       COALESCE(NULLIF(btrim(v_group.venue), '') || ': a', 'A') || ' guest is waiting for your answer'
         || CASE WHEN v_group.total_minor > 0 THEN ' on a ' || public.host_moment_money_v1(v_group.total_minor, v_group.currency_code) || ' booking.' ELSE '.' END,
       'mingla-business://venue/' || v_group.venue_id || '/requests',
       jsonb_build_object('venueId', v_group.venue_id, 'bookingId', v_group.id), now(),
       public.issue_4490_venue_timezone(v_group.venue_id)) THEN
    -- Without a person on the row nobody checks their own email choice again, so it is checked here.
    IF COALESCE(btrim(NEW.contact), '') = ''
       OR public.can_send(NEW.user_id, NEW.category_key, 'email', NEW.contact) IS NOT TRUE THEN
      NEW.contact := NULL;
    END IF;
    NEW.user_id := NULL;
    IF NEW.contact IS NULL THEN
      NEW.status := 'done';
      NEW.processed_at := now();
    END IF;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment request failed (%): %', SQLSTATE, SQLERRM;
  RETURN NEW;
END $$;

CREATE TRIGGER host_moment_request BEFORE INSERT ON public.notification_outbox
  FOR EACH ROW WHEN (NEW.category_key = 'venue_request_action_needed' AND NEW.user_id IS NOT NULL AND NEW.brand_id IS NOT NULL)
  EXECUTE FUNCTION public.host_moment_request_v1();

-- A listing Mingla removed or paused: same people as today, in Host, with a push.
CREATE FUNCTION public.host_moment_listing_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.push_moment_live_v1('listing_removed') THEN RETURN NEW; END IF;
  IF public.host_moment_tell_v1('listing_removed', NEW.brand_id, NEW.user_id, NEW.id::text, NEW.title, NEW.body,
       'mingla-business://brand/' || NEW.brand_id || '/listing',
       jsonb_build_object('venueId', NEW.data->>'venue_id'), now()) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment listing failed (%): %', SQLSTATE, SQLERRM;
  RETURN NEW;
END $$;

CREATE TRIGGER host_moment_listing BEFORE INSERT ON public.notifications
  FOR EACH ROW WHEN (NEW.type IN ('listing_removed','listing_suspended') AND NEW.brand_id IS NOT NULL)
  EXECUTE FUNCTION public.host_moment_listing_v1();

-- A stuck refund. The refund notice writer asks this for each team member and, when it answers
-- true, leaves out that member's Explorer notice.
CREATE FUNCTION public.host_moment_refund_stuck_v1(p_refund_id uuid, p_user_id uuid, p_state text, p_generation integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_r record;
BEGIN
  IF p_state NOT IN ('needs_attention','failed_terminal') OR NOT public.push_moment_live_v1('refund_stuck') THEN RETURN false; END IF;
  SELECT r.brand_id, r.event_id, r.venue_id, e.event_type, e.timezone,
         public.host_moment_money_v1(r.buyer_refund_requested_cents, r.currency) AS money,
         COALESCE(NULLIF(btrim(e.title), ''), NULLIF(btrim(v.name), '')) AS place
    INTO v_r FROM public.source_refunds r
    LEFT JOIN public.events e ON e.id = r.event_id
    LEFT JOIN public.venue_listings v ON v.id = r.venue_id
   WHERE r.id = p_refund_id;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = v_r.brand_id AND m.user_id = p_user_id
       AND m.role IN ('brand_owner','brand_admin','finance_manager') AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL) THEN
    RETURN false;
  END IF;
  RETURN public.host_moment_tell_v1('refund_stuck', v_r.brand_id, p_user_id,
    p_refund_id || ':' || COALESCE(p_generation, 0) || ':' || p_state, 'A refund is stuck',
    COALESCE(v_r.place || ': a ', 'A ') || v_r.money || CASE p_state
      WHEN 'needs_attention' THEN ' refund can''t finish until someone acts on it.'
      ELSE ' refund didn''t go through. Mingla support needs to look at it.' END,
    'mingla-business://brand/' || v_r.brand_id || '/payments',
    jsonb_build_object('eventId', v_r.event_id, 'eventKind', v_r.event_type, 'venueId', v_r.venue_id), now(), v_r.timezone);
END $$;

-- ── 5. Mingla removes an event ──────────────────────────────────────────────

CREATE FUNCTION public.host_moment_event_removed_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_e record;
  v_user uuid;
  v_reason text := left(btrim(regexp_replace(COALESCE(NEW.reason, ''), '\s+', ' ', 'g')), 200);
  v_cancel boolean := NEW.action = 'offering.cancel';
BEGIN
  IF NOT public.push_moment_live_v1('event_removed') THEN RETURN NULL; END IF;
  SELECT e.id, e.brand_id, e.title, e.event_type, e.timezone INTO v_e FROM public.events e WHERE e.id::text = NEW.target_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  FOR v_user IN SELECT u FROM public.host_moment_people_v1(v_e.brand_id, ARRAY['brand_owner','brand_admin'], NEW.actor_uid) u LOOP
    PERFORM public.host_moment_tell_v1('event_removed', v_e.brand_id, v_user,
      v_e.id || ':' || NEW.action || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD'),
      CASE WHEN v_cancel THEN 'Mingla cancelled your event' ELSE 'Mingla removed your event' END,
      COALESCE(NULLIF(btrim(v_e.title), ''), 'Your event') || CASE WHEN v_reason = '' THEN '' ELSE '. Reason: ' || v_reason END,
      -- A removed event no longer opens, so that tap lands on the brand.
      CASE WHEN NOT v_cancel THEN 'mingla-business://brand/' || v_e.brand_id
           WHEN v_e.event_type IN ('rsvp','trip','experience') THEN 'mingla-business://' || v_e.event_type || '/' || v_e.id
           ELSE 'mingla-business://event/' || v_e.id END,
      jsonb_build_object('eventId', v_e.id, 'eventKind', v_e.event_type), now(), v_e.timezone);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment event removed failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER host_moment_event_removed AFTER INSERT ON public.admin_audit_log
  FOR EACH ROW WHEN (NEW.action IN ('offering.cancel','offering.soft_delete') AND NEW.target_type = 'offering')
  EXECUTE FUNCTION public.host_moment_event_removed_v1();

-- ── 6. Disputes: the result ─────────────────────────────────────────────────

CREATE FUNCTION public.host_moment_dispute_result_v1(
  p_won boolean, p_brand_id uuid, p_dispute text, p_order_id uuid, p_minor bigint, p_currency text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_moment text := CASE WHEN p_won THEN 'dispute_won' ELSE 'dispute_lost' END;
  v_money text := public.host_moment_money_v1(p_minor, p_currency);
  v_user uuid;
BEGIN
  IF NOT public.push_moment_live_v1(v_moment) THEN RETURN; END IF;
  FOR v_user IN SELECT u FROM public.host_moment_people_v1(p_brand_id, ARRAY['brand_owner','brand_admin','finance_manager'], auth.uid()) u LOOP
    PERFORM public.host_moment_tell_v1(v_moment, p_brand_id, v_user, p_dispute,
      CASE WHEN p_won THEN 'You won a dispute' ELSE 'You lost a dispute' END,
      CASE WHEN p_won THEN 'The ' || v_money || ' payment was decided in your favour.'
           ELSE 'The ' || v_money || ' payment goes back to the buyer.' END,
      'mingla-business://brand/' || p_brand_id || '/payments',
      jsonb_build_object('disputeId', p_dispute, 'orderId', p_order_id), now());
  END LOOP;
END $$;

CREATE FUNCTION public.host_moment_stripe_dispute_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM public.host_moment_dispute_result_v1(NEW.status = 'won', NEW.brand_id, NEW.stripe_dispute_id, NEW.order_id, NEW.amount, NEW.currency);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment dispute failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER host_moment_dispute AFTER INSERT OR UPDATE OF status ON public.stripe_disputes
  FOR EACH ROW WHEN (NEW.status IN ('won','lost') AND NEW.brand_id IS NOT NULL)
  EXECUTE FUNCTION public.host_moment_stripe_dispute_v1();

CREATE FUNCTION public.host_moment_paystack_dispute_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_result text := replace(lower(btrim(COALESCE(NEW.resolution, ''))), '_', '-');
BEGIN
  IF (TG_OP = 'INSERT' OR NOT OLD.is_resolved OR OLD.resolution IS DISTINCT FROM NEW.resolution)
     -- 'declined' only means the host contested it. The bank can still rule either way, so say nothing.
     AND v_result IN ('merchant-accepted','auto-accepted','accepted') THEN
    PERFORM public.host_moment_dispute_result_v1(false, NEW.brand_id, NEW.paystack_dispute_id, NEW.order_id, NEW.amount_cents, NEW.currency);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment dispute failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER host_moment_dispute AFTER INSERT OR UPDATE OF is_resolved, resolution ON public.paystack_disputes
  FOR EACH ROW WHEN (NEW.is_resolved AND NEW.brand_id IS NOT NULL)
  EXECUTE FUNCTION public.host_moment_paystack_dispute_v1();

-- ── 7. Campaigns: whoever sent it ───────────────────────────────────────────

CREATE FUNCTION public.host_moment_campaign_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_moment text;
  v_group uuid := COALESCE(NEW.campaign_group_id, NEW.id);
  v_name text := '"' || left(COALESCE(NULLIF(btrim(NEW.name), ''), 'Your campaign'), 80) || '"';
  v_n bigint;
  v_title text;
  v_body text;
  v_key text := v_group::text;
BEGIN
  IF NEW.stopped_at IS NOT NULL THEN
    -- Someone stopped it. The person who did already knows.
    IF OLD.stopped_at IS NOT NULL OR NEW.stopped_by IS NOT DISTINCT FROM NEW.account_id THEN RETURN NULL; END IF;
    v_moment := 'campaign_paused'; v_title := 'Your campaign was stopped';
    v_body := v_name || ' was stopped before it finished sending.'; v_key := v_key || ':stopped';
  ELSIF NEW.status = 'sent' AND OLD.status IS DISTINCT FROM 'sent' THEN
    v_moment := 'campaign_finished';
  ELSIF NEW.status = 'failed' AND OLD.status IS DISTINCT FROM 'failed' THEN
    -- form_closed already has its own notice.
    IF NEW.failure_reason = 'form_closed' THEN RETURN NULL; END IF;
    v_moment := 'campaign_failed'; v_title := 'Your campaign didn''t send';
    v_body := v_name || ' couldn''t be sent. Open it to see why.';
  ELSIF NEW.held_at IS NOT NULL AND OLD.held_at IS NULL AND NEW.status IN ('scheduled','sending') THEN
    v_moment := 'campaign_paused'; v_title := 'Your campaign is paused';
    v_body := v_name || ' is waiting while email from your brand is checked.';
    v_key := v_key || ':' || to_char(NEW.held_at AT TIME ZONE 'UTC', 'YYYYMMDD');
  ELSE
    RETURN NULL;
  END IF;
  IF NOT public.push_moment_live_v1(v_moment) THEN RETURN NULL; END IF;
  -- Only while they are still on the team.
  IF NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = NEW.brand_id AND m.user_id = NEW.account_id
                  AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL) THEN RETURN NULL; END IF;
  IF v_moment = 'campaign_finished' THEN
    -- One campaign can go out by email, text and push. Say it once, when the last one is done.
    PERFORM pg_advisory_xact_lock(hashtextextended('host_moment_campaign:' || v_group, 4931));
    IF EXISTS (SELECT 1 FROM public.marketing_campaigns c WHERE c.campaign_group_id = NEW.campaign_group_id AND c.id <> NEW.id
                AND c.status IN ('scheduled','sending')) THEN RETURN NULL; END IF;
    SELECT COALESCE(NEW.recipient_count, 0) + COALESCE(sum(c.recipient_count), 0) INTO v_n
      FROM public.marketing_campaigns c WHERE c.campaign_group_id = NEW.campaign_group_id AND c.id <> NEW.id AND c.status = 'sent';
    v_title := 'Your campaign finished';
    v_body := v_name || CASE WHEN v_n > 0 THEN ' went out: ' || public.host_moment_count_v1(v_n, 'message', 'messages') || '.' ELSE ' has finished sending.' END;
  END IF;
  PERFORM public.host_moment_tell_v1(v_moment, NEW.brand_id, NEW.account_id, v_key, v_title, v_body,
    'mingla-business://(tabs)/marketing', '{}'::jsonb, now());
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment campaign failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER host_moment_campaign AFTER UPDATE OF status, held_at, stopped_at ON public.marketing_campaigns
  FOR EACH ROW WHEN (NEW.account_id IS NOT NULL AND NEW.brand_id IS NOT NULL
    AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.held_at IS DISTINCT FROM NEW.held_at OR OLD.stopped_at IS DISTINCT FROM NEW.stopped_at))
  EXECUTE FUNCTION public.host_moment_campaign_v1();

-- ── 8. A guest cancels a stay or private hire ───────────────────────────────

CREATE FUNCTION public.host_moment_booking_cancelled_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_g record;
  v_zone text;
  v_user uuid;
  v_soon timestamptz;
BEGIN
  IF NOT public.push_moment_live_v1('booking_cancelled_by_guest') THEN RETURN NULL; END IF;
  SELECT g.id, g.brand_id, g.venue_id, g.user_id, g.public_reference, g.offer_kind, g.state, v.name AS venue INTO v_g
    FROM public.stay_reservation_groups g JOIN public.venue_listings v ON v.id = g.venue_id WHERE g.id = NEW.group_id;
  IF NOT FOUND OR (v_g.offer_kind IS NOT NULL AND v_g.offer_kind <> 'private_hire') THEN RETURN NULL; END IF;
  v_zone := public.host_moment_zone_v1(public.issue_4490_venue_timezone(v_g.venue_id));
  SELECT min(COALESCE(w.starts_at, (l.room_check_in + time '15:00') AT TIME ZONE v_zone)) INTO v_soon
    FROM public.stay_reservation_lines l LEFT JOIN public.stay_place_windows w ON w.id = l.place_window_id WHERE l.group_id = v_g.id;
  FOR v_user IN SELECT u FROM public.host_moment_people_v1(v_g.brand_id, ARRAY['brand_owner','brand_admin'], COALESCE(NEW.actor_user_id, v_g.user_id)) u LOOP
    PERFORM public.host_moment_tell_v1('booking_cancelled_by_guest', v_g.brand_id, v_user, NEW.id::text,
      CASE WHEN v_g.offer_kind IS NULL THEN 'Stay cancelled' ELSE 'Private hire cancelled' END,
      'The guest cancelled ' || CASE WHEN v_g.state = 'partially_cancelled' THEN 'part of ' ELSE '' END || 'booking ' || v_g.public_reference
        || COALESCE(' at ' || NULLIF(btrim(v_g.venue), ''), '') || '.',
      'mingla-business://venue/' || v_g.venue_id || '/requests',
      jsonb_build_object('venueId', v_g.venue_id, 'bookingId', v_g.id), now(), v_zone, v_soon);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment booking cancelled failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER host_moment_booking_cancelled AFTER INSERT ON public.stay_reservation_events
  FOR EACH ROW WHEN (NEW.event_type = 'stay_reservation_cancelled' AND NEW.actor_type = 'guest')
  EXECUTE FUNCTION public.host_moment_booking_cancelled_v1();

-- ── 9. Roles and invites ────────────────────────────────────────────────────

CREATE FUNCTION public.host_moment_role_words_v1(p_role text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_role WHEN 'brand_owner' THEN 'the owner' WHEN 'brand_admin' THEN 'an admin' WHEN 'event_manager' THEN 'an event manager'
    WHEN 'finance_manager' THEN 'a finance manager' WHEN 'marketing_manager' THEN 'a marketing manager' WHEN 'scanner' THEN 'a scanner'
    ELSE 'venue staff' END
$$;

CREATE FUNCTION public.host_moment_role_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_brand text;
  v_removed boolean := NEW.removed_at IS NOT NULL;
  v_moment text := CASE WHEN NEW.removed_at IS NULL THEN 'role_changed' ELSE 'role_removed' END;
BEGIN
  IF v_removed THEN
    -- Anything still waiting for the morning is no longer theirs to see.
    UPDATE public.notification_outbox o SET status = 'done', processed_at = now(), last_error = 'left_team'
     WHERE o.user_id = NEW.user_id AND o.notification_group_key = 'host_moment:' || NEW.brand_id
       AND o.status IN ('pending','retry_wait') AND o.category_key <> 'business.role_removed';
  END IF;
  -- Accepting an invite also writes the role; accepted_at moves with it, and they did that themselves.
  IF NEW.user_id = auth.uid() OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
     OR NOT public.push_moment_live_v1(v_moment) THEN RETURN NULL; END IF;
  IF v_removed AND EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = NEW.brand_id AND m.user_id = NEW.user_id
       AND m.id <> NEW.id AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL) THEN RETURN NULL; END IF;
  -- An owner who handed the brand over arranged this themselves.
  IF OLD.role = 'brand_owner' AND EXISTS (SELECT 1 FROM public.brand_invitations i WHERE i.brand_id = NEW.brand_id
       AND i.role = 'brand_owner' AND i.status = 'pending' AND i.invited_by = NEW.user_id) THEN RETURN NULL; END IF;
  SELECT COALESCE(NULLIF(btrim(b.name), ''), 'the brand') INTO v_brand FROM public.brands b WHERE b.id = NEW.brand_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM public.host_moment_tell_v1(v_moment, NEW.brand_id, NEW.user_id,
    NEW.id || ':' || CASE WHEN v_removed THEN to_char(NEW.removed_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS')
      ELSE NEW.role || ':' || txid_current() END,
    CASE WHEN v_removed THEN 'You''re no longer on the team' ELSE 'Your role changed' END,
    CASE WHEN v_removed THEN 'You were removed from ' || v_brand || '.'
      ELSE 'You''re now ' || public.host_moment_role_words_v1(NEW.role) || ' at ' || v_brand || '.' END,
    CASE WHEN v_removed THEN 'mingla-business://(tabs)/account' ELSE 'mingla-business://brand/' || NEW.brand_id END,
    '{}'::jsonb, now());
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment role failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER host_moment_role AFTER UPDATE OF role, removed_at ON public.brand_team_members
  FOR EACH ROW WHEN (OLD.accepted_at IS NOT NULL AND OLD.removed_at IS NULL AND NEW.granted_via IS DISTINCT FROM 'mingla_admin'
    AND (NEW.removed_at IS NOT NULL OR OLD.role IS DISTINCT FROM NEW.role))
  EXECUTE FUNCTION public.host_moment_role_v1();

-- Deleting your own Host account takes you off every team first. You did that yourself, so what was
-- about to say "you were removed" is taken back in the same step.
CREATE FUNCTION public.host_moment_account_deleted_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.notification_outbox o SET status = 'done', processed_at = now(), next_attempt_at = NULL, last_error = 'account_deleted'
   WHERE o.user_id = NEW.id AND o.category_key LIKE 'business.%' AND o.status IN ('pending', 'retry_wait');
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment account deleted failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;
CREATE TRIGGER host_moment_account_deleted AFTER UPDATE OF deleted_at ON public.creator_accounts
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION public.host_moment_account_deleted_v1();

CREATE FUNCTION public.host_moment_invite_declined_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_brand text;
BEGIN
  IF NEW.invited_by = auth.uid() OR NOT public.push_moment_live_v1('invite_declined') THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = NEW.brand_id AND m.user_id = NEW.invited_by
       AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL) THEN RETURN NULL; END IF;
  SELECT COALESCE(NULLIF(btrim(b.name), ''), 'your brand') INTO v_brand FROM public.brands b WHERE b.id = NEW.brand_id;
  PERFORM public.host_moment_tell_v1('invite_declined', NEW.brand_id, NEW.invited_by, NEW.id::text, 'Invite declined',
    COALESCE(left(NULLIF(btrim(NEW.invitee_name), ''), 60), 'Someone you invited') || ' declined your invite to join ' || v_brand || '.',
    'mingla-business://brand/' || NEW.brand_id || '/team', jsonb_build_object('inviteId', NEW.id), now());
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'host moment invite declined failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER host_moment_invite_declined AFTER UPDATE OF status ON public.brand_invitations
  FOR EACH ROW WHEN (NEW.status = 'declined' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.invited_by IS NOT NULL)
  EXECUTE FUNCTION public.host_moment_invite_declined_v1();

-- ── 10. Money alerts for admins too ─────────────────────────────────────────

-- The admins to add to an alert that goes to owners and finance managers only.
CREATE FUNCTION public.host_moment_money_admins_v1(p_brand_id uuid)
RETURNS uuid[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.push_moment_live_v1('money_alerts_admins') THEN RETURN '{}'; END IF;
  RETURN COALESCE((SELECT array_agg(u) FROM public.host_moment_people_v1(p_brand_id, ARRAY['brand_admin']) u
                    WHERE public.push_moment_on_v1('money_alerts_admins', u, now())), '{}');
END $$;

-- ── 11. Moments that depend on the clock ────────────────────────────────────

-- Sold, let in and sales for one date of one event. Each ticket and each order counts once per date.
CREATE FUNCTION public.host_moment_date_numbers_v1(p_event_id uuid, p_date_id uuid, OUT sold bigint, OUT came bigint, OUT sales text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_rsvp boolean;
  v_master boolean;
  v_only boolean;
BEGIN
  SELECT e.event_type = 'rsvp', d.is_master, NOT EXISTS (SELECT 1 FROM public.event_dates o WHERE o.event_id = e.id AND o.id <> d.id)
    INTO v_rsvp, v_master, v_only
    FROM public.events e JOIN public.event_dates d ON d.event_id = e.id WHERE e.id = p_event_id AND d.id = p_date_id;
  IF v_rsvp THEN
    SELECT count(*), count(x.checked_in_at) INTO sold, came FROM (
      SELECT r.checked_in_at FROM public.event_rsvps r
       WHERE r.event_id = p_event_id AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
      UNION ALL
      SELECT g.checked_in_at FROM public.event_rsvp_guests g JOIN public.event_rsvps r ON r.id = g.rsvp_id
       WHERE r.event_id = p_event_id AND r.rsvp_status = 'going' AND r.approval_status = 'approved') x;
    RETURN;
  END IF;
  SELECT COALESCE(sum(GREATEST(t.admits_count, 1)), 0),
         COALESCE(sum(GREATEST(t.admits_count, 1)) FILTER (WHERE (v_only AND t.used_at IS NOT NULL)
           OR EXISTS (SELECT 1 FROM public.scan_events s WHERE s.event_id = p_event_id AND s.ticket_id = t.id
                       AND s.scan_result = 'success' AND (v_only OR s.event_date_id = p_date_id))), 0)
    INTO sold, came
    FROM public.tickets t JOIN public.orders o ON o.id = t.order_id
   WHERE t.event_id = p_event_id AND t.status IN ('valid','used','transferred') AND t.approval_status IN ('auto','approved')
     AND o.payment_status IN ('paid','partial_refund')
     AND (v_only OR CASE
       WHEN EXISTS (SELECT 1 FROM public.ticket_event_dates x WHERE x.ticket_id = t.id)
         THEN EXISTS (SELECT 1 FROM public.ticket_event_dates x WHERE x.ticket_id = t.id AND x.event_date_id = p_date_id)
       WHEN o.event_date_id IS NOT NULL THEN o.event_date_id = p_date_id
       ELSE v_master END);
  -- An order that covers several dates counts on the first of them.
  SELECT string_agg(public.host_moment_money_v1(m.net, m.cur), ' and ' ORDER BY m.net DESC) INTO sales FROM (
    SELECT o.currency AS cur, sum(o.total_cents::bigint - COALESCE(o.refunded_amount_cents, 0))::bigint AS net
      FROM public.orders o
     WHERE o.event_id = p_event_id AND o.payment_status IN ('paid','partial_refund')
       AND (v_only OR COALESCE(o.event_date_id,
             (SELECT x.event_date_id FROM public.tickets t JOIN public.ticket_event_dates x ON x.ticket_id = t.id
                JOIN public.event_dates d ON d.id = x.event_date_id WHERE t.order_id = o.id ORDER BY d.start_at LIMIT 1),
             CASE WHEN v_master THEN p_date_id END) = p_date_id)
     GROUP BY o.currency) m WHERE m.net > 0 AND m.cur IS NOT NULL;
END $$;

CREATE FUNCTION public.host_moment_told_v1(p_moment text, p_key text, p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.notification_outbox o
                  WHERE o.idempotency_key = 'host_moment:' || p_moment || ':' || p_key || ':' || p_user_id)
$$;

CREATE FUNCTION public.host_moment_run_disputes_v1(p_now timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_user uuid;
BEGIN
  FOR r IN
    SELECT d.stripe_dispute_id AS id, d.brand_id, d.order_id, d.amount::bigint AS minor, d.currency, d.evidence_due_by AS due, interval '24 hours' AS lead
      FROM public.stripe_disputes d
     WHERE d.brand_id IS NOT NULL AND d.status IN ('needs_response','warning_needs_response')
       AND d.evidence_due_by > p_now AND d.evidence_due_by <= p_now + interval '24 hours' AND d.created_at < p_now - interval '2 hours'
    UNION ALL
    -- Paystack gives 16 hours and then sides with the buyer.
    SELECT d.paystack_dispute_id, d.brand_id, d.order_id, d.amount_cents, d.currency, d.response_due_by, interval '4 hours'
      FROM public.paystack_disputes d
     WHERE d.brand_id IS NOT NULL AND NOT d.is_resolved AND lower(d.status) IN ('pending','awaiting-merchant-feedback')
       AND d.response_due_by > p_now AND d.response_due_by <= p_now + interval '4 hours' AND d.created_at < p_now - interval '2 hours'
  LOOP
    FOR v_user IN SELECT u FROM public.host_moment_people_v1(r.brand_id, ARRAY['brand_owner','brand_admin','finance_manager']) u LOOP
      PERFORM public.host_moment_tell_v1('dispute_due_soon', r.brand_id, v_user, r.id, 'Dispute reply due soon',
        'Reply about the ' || public.host_moment_money_v1(r.minor, r.currency) || ' payment by '
          || to_char(r.due AT TIME ZONE z.zone, 'FMDy FMDD Mon, FMHH12:MI AM') || ', or it may go back to the buyer.',
        'mingla-business://brand/' || r.brand_id || '/payments',
        jsonb_build_object('disputeId', r.id, 'orderId', r.order_id), r.due - r.lead, NULL, r.due, p_now)
        FROM (SELECT public.host_moment_zone_v1((SELECT p.timezone FROM public.profiles p WHERE p.id = v_user),
                (SELECT b.default_timezone FROM public.brands b WHERE b.id = r.brand_id)) AS zone) z;
    END LOOP;
  END LOOP;
END $$;

-- Event day: 9 AM where the event is, or two hours before doors when that is earlier.
CREATE FUNCTION public.host_moment_run_event_day_v1(p_now timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record; v_user uuid; v_n record;
  v_zone text; v_key text; v_local timestamp; v_due timestamptz; v_doors text; v_day text; v_team uuid[]; v_link text; v_data jsonb;
BEGIN
  FOR r IN
    SELECT d.id AS date_id, d.start_at, COALESCE(NULLIF(btrim(d.override_title), ''), NULLIF(btrim(e.title), ''), 'Your event') AS title,
           d.timezone AS date_zone, e.timezone AS event_zone, e.id AS event_id, e.brand_id, e.event_type
      FROM public.event_dates d JOIN public.events e ON e.id = d.event_id
     WHERE d.start_at > p_now AND d.start_at <= p_now + interval '15 hours' AND d.status = 'active'
       AND e.event_type IN ('event','rsvp') AND e.status IN ('scheduled','live') AND e.deleted_at IS NULL
  LOOP
    v_zone := public.host_moment_zone_v1(r.date_zone, r.event_zone);
    v_local := r.start_at AT TIME ZONE v_zone;
    -- The day is in the key, so an event that moves is announced for its new day.
    v_key := r.date_id || ':' || to_char(v_local, 'YYYYMMDD');
    v_due := LEAST((date_trunc('day', v_local) + interval '9 hours') AT TIME ZONE v_zone, r.start_at - interval '2 hours');
    CONTINUE WHEN p_now < v_due;
    v_doors := to_char(v_local, 'FMHH12:MI AM');
    v_day := CASE WHEN (p_now AT TIME ZONE v_zone)::date <> v_local::date OR v_local::time >= '17:00' THEN 'tonight' ELSE 'today' END;
    v_link := 'mingla-business://' || r.event_type || '/' || r.event_id;
    v_data := jsonb_build_object('eventId', r.event_id, 'eventKind', r.event_type);
    v_n := NULL;
    v_team := ARRAY(SELECT u FROM public.host_moment_people_v1(r.brand_id,
      ARRAY['brand_owner','brand_admin','event_manager','finance_manager','marketing_manager']) u);
    FOREACH v_user IN ARRAY v_team LOOP
      CONTINUE WHEN NOT public.push_moment_on_v1('event_day', v_user, v_due) OR public.host_moment_told_v1('event_day', v_key, v_user);
      IF v_n IS NULL THEN SELECT * INTO v_n FROM public.host_moment_date_numbers_v1(r.event_id, r.date_id); END IF;
      PERFORM public.host_moment_tell_v1('event_day', r.brand_id, v_user, v_key, left(r.title, 80) || ' is ' || v_day,
        'Doors at ' || v_doors || '. ' || CASE
          WHEN r.event_type = 'rsvp' THEN public.host_moment_count_v1(v_n.sold, 'person', 'people') || ' going.'
          WHEN v_n.sold = 0 THEN 'No tickets sold yet.'
          ELSE public.host_moment_count_v1(v_n.sold, 'ticket', 'tickets') || ' sold.' END,
        v_link, v_data, v_due, v_zone, r.start_at, p_now);
    END LOOP;
    CONTINUE WHEN NOT public.push_moment_live_v1('door_duty');
    -- Every owner, admin and event manager can scan every event, so only people put on the door count.
    FOR v_user IN
      SELECT u FROM public.host_moment_people_v1(r.brand_id, ARRAY['scanner']) u WHERE u <> ALL (v_team)
      UNION
      SELECT s.user_id FROM public.event_scanners s
       WHERE s.event_id = r.event_id AND s.removed_at IS NULL AND COALESCE(s.permissions->>'scan', 'true') <> 'false'
         AND s.user_id <> ALL (v_team)
         AND NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = r.brand_id AND m.user_id = s.user_id
               AND ((m.removed_at IS NULL AND m.accepted_at IS NOT NULL AND m.role IN ('brand_owner','brand_admin','event_manager'))
                 OR (m.removed_at >= s.assigned_at AND NOT EXISTS (SELECT 1 FROM public.brand_team_members a WHERE a.brand_id = m.brand_id
                       AND a.user_id = m.user_id AND a.accepted_at IS NOT NULL AND a.removed_at IS NULL))))
    LOOP
      PERFORM public.host_moment_tell_v1('door_duty', r.brand_id, v_user, v_key, 'You''re on the door ' || v_day,
        left(r.title, 80) || '. Doors at ' || v_doors || '.', v_link, v_data, v_due, v_zone, r.start_at, p_now);
    END LOOP;
  END LOOP;
END $$;

-- The first 9 AM after an event ends, where the event was.
CREATE FUNCTION public.host_moment_run_morning_after_v1(p_now timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record; m record; v_n record;
  v_zone text; v_local timestamp; v_due timestamptz; v_guests text; v_payout timestamptz; v_money boolean;
BEGIN
  FOR r IN
    SELECT d.id AS date_id, d.end_at, COALESCE(NULLIF(btrim(d.override_title), ''), NULLIF(btrim(e.title), ''), 'Your event') AS title,
           d.timezone AS date_zone, e.timezone AS event_zone, e.id AS event_id, e.brand_id, e.event_type
      FROM public.event_dates d JOIN public.events e ON e.id = d.event_id
     WHERE d.start_at > p_now - interval '30 days' AND d.end_at > p_now - interval '34 hours' AND d.end_at <= p_now AND d.status = 'active'
       AND e.event_type IN ('event','rsvp') AND e.status IN ('scheduled','live','ended') AND e.deleted_at IS NULL
  LOOP
    v_zone := public.host_moment_zone_v1(r.date_zone, r.event_zone);
    v_local := r.end_at AT TIME ZONE v_zone;
    v_due := (date_trunc('day', v_local) + interval '9 hours' + CASE WHEN v_local::time >= '09:00' THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE v_zone;
    CONTINUE WHEN p_now < v_due OR p_now >= v_due + interval '10 hours';
    v_n := NULL;
    FOR m IN SELECT u.id, bool_or(u.money) AS money FROM (
        SELECT x AS id, true AS money FROM public.host_moment_people_v1(r.brand_id, ARRAY['brand_owner','brand_admin','finance_manager']) x
        UNION ALL SELECT x, false FROM public.host_moment_people_v1(r.brand_id, ARRAY['event_manager']) x) u GROUP BY u.id
    LOOP
      CONTINUE WHEN NOT public.push_moment_on_v1('morning_after', m.id, v_due) OR public.host_moment_told_v1('morning_after', r.date_id::text, m.id);
      IF v_n IS NULL THEN
        SELECT * INTO v_n FROM public.host_moment_date_numbers_v1(r.event_id, r.date_id);
        EXIT WHEN v_n.sold = 0 AND v_n.sales IS NULL;
        v_guests := CASE WHEN v_n.came > 0 THEN to_char(v_n.came, 'FM999,999,990') || ' of ' || public.host_moment_count_v1(v_n.sold, 'guest', 'guests') || ' checked in.'
          ELSE public.host_moment_count_v1(v_n.sold, 'guest', 'guests') || ' expected, no check-ins recorded.' END;
        -- A date only when a payout is really scheduled and nothing is holding it.
        SELECT min(p.releasable_at) INTO v_payout FROM public.brand_payout_releases p
         WHERE p.brand_id = r.brand_id AND p.event_id = r.event_id AND p.event_date_id = r.date_id AND p.status = 'pending'
           AND p.releasable_at > p_now AND p.net_release_cents > 0
           AND NOT EXISTS (SELECT 1 FROM public.brand_payout_admin_holds h WHERE h.brand_id = r.brand_id AND h.paused_at IS NOT NULL);
      END IF;
      v_money := m.money AND v_n.sales IS NOT NULL;
      PERFORM public.host_moment_tell_v1('morning_after', r.brand_id, m.id, r.date_id::text, 'How ' || left(r.title, 80) || ' went',
        CASE WHEN v_money THEN v_n.sales || ' in sales. ' ELSE '' END || v_guests
          || CASE WHEN v_money AND v_payout IS NOT NULL THEN ' Payout due from ' || to_char(v_payout AT TIME ZONE v_zone, 'FMDy FMDD Mon') || '.' ELSE '' END,
        'mingla-business://' || r.event_type || '/' || r.event_id,
        jsonb_build_object('eventId', r.event_id, 'eventKind', r.event_type), v_due, v_zone, NULL, p_now);
    END LOOP;
  END LOOP;
END $$;

-- One quiet count a day, at 9 AM where the person is, for the 24 hours before it.
CREATE FUNCTION public.host_moment_run_daily_count_v1(p_now timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record; v_zone text; v_local timestamp; v_to timestamptz; v_from timestamptz; v_f bigint; v_a bigint; v_w bigint; v_parts text[]; v_body text;
  v_since timestamptz := (SELECT s.enabled_at FROM public.push_moments s WHERE s.moment = 'daily_count' AND s.enabled);
  v_floor timestamptz := p_now - interval '28 hours';
BEGIN
  FOR r IN
    SELECT b.id AS brand_id, b.name, b.default_timezone, p.timezone, u.id AS user_id
      FROM (SELECT f.brand_id FROM public.brand_follows f WHERE f.created_at > v_floor
            UNION SELECT a.brand_id FROM public.brand_form_responses a WHERE a.submitted_at > v_floor
            UNION SELECT e.brand_id FROM public.waitlist_entries w JOIN public.events e ON e.id = w.event_id WHERE w.created_at > v_floor
            UNION SELECT v.brand_id FROM public.venue_waitlist v WHERE v.created_at > v_floor AND v.source = 'guest') x
      JOIN public.brands b ON b.id = x.brand_id AND b.deleted_at IS NULL
      CROSS JOIN LATERAL public.host_moment_people_v1(b.id, ARRAY['brand_owner','brand_admin']) AS u(id)
      LEFT JOIN public.profiles p ON p.id = u.id
  LOOP
    v_zone := public.host_moment_zone_v1(r.timezone, r.default_timezone);
    v_local := p_now AT TIME ZONE v_zone;
    CONTINUE WHEN v_local::time < '09:00' OR v_local::time >= '12:00';
    v_to := (date_trunc('day', v_local) + interval '9 hours') AT TIME ZONE v_zone;
    CONTINUE WHEN NOT public.push_moment_on_v1('daily_count', r.user_id, v_to)
      OR public.host_moment_told_v1('daily_count', r.brand_id || ':' || v_local::date, r.user_id);
    v_from := GREATEST(v_to - interval '24 hours', CASE WHEN v_since <= v_to THEN v_since END);
    SELECT count(*) INTO v_f FROM public.brand_follows f WHERE f.brand_id = r.brand_id AND f.created_at >= v_from AND f.created_at < v_to
       AND NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = r.brand_id AND m.user_id = f.user_id AND m.removed_at IS NULL);
    SELECT count(*) INTO v_a FROM public.brand_form_responses a WHERE a.brand_id = r.brand_id AND a.submitted_at >= v_from AND a.submitted_at < v_to
       AND a.hidden_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = r.brand_id AND m.user_id = a.user_id AND m.removed_at IS NULL);
    SELECT (SELECT count(*) FROM public.waitlist_entries w JOIN public.events e ON e.id = w.event_id
             WHERE e.brand_id = r.brand_id AND w.created_at >= v_from AND w.created_at < v_to)
         + (SELECT count(*) FROM public.venue_waitlist v WHERE v.brand_id = r.brand_id AND v.source = 'guest' AND v.created_at >= v_from AND v.created_at < v_to
             AND NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = r.brand_id AND m.user_id = v.consumer_user_id AND m.removed_at IS NULL))
      INTO v_w;
    v_parts := ARRAY[]::text[];
    IF v_f > 0 THEN v_parts := v_parts || public.host_moment_count_v1(v_f, 'new follower', 'new followers'); END IF;
    IF v_a > 0 THEN v_parts := v_parts || public.host_moment_count_v1(v_a, 'form answer', 'form answers'); END IF;
    IF v_w > 0 THEN v_parts := v_parts || public.host_moment_count_v1(v_w, 'waitlist sign-up', 'waitlist sign-ups'); END IF;
    CONTINUE WHEN cardinality(v_parts) = 0;
    v_body := CASE cardinality(v_parts) WHEN 1 THEN v_parts[1] WHEN 2 THEN v_parts[1] || ' and ' || v_parts[2]
      ELSE v_parts[1] || ', ' || v_parts[2] || ' and ' || v_parts[3] END || ' in the last day.';
    PERFORM public.host_moment_tell_v1('daily_count', r.brand_id, r.user_id, r.brand_id || ':' || v_local::date,
      'New at ' || COALESCE(NULLIF(btrim(r.name), ''), 'your brand'), v_body, 'mingla-business://brand/' || r.brand_id, '{}'::jsonb, v_to, v_zone, NULL, p_now);
  END LOOP;
END $$;

-- Called every five minutes by notify-reminders, after the guest reminders. One part failing never
-- stops the others; the answer names any part that failed.
CREATE FUNCTION public.host_moments_tick_v1(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_live text[];
  v_failed text[] := '{}';
BEGIN
  SELECT array_agg(m.moment) INTO v_live FROM public.push_moments m
   WHERE m.moment IN ('dispute_due_soon','event_day','door_duty','morning_after','daily_count')
     AND (m.enabled OR EXISTS (SELECT 1 FROM public.push_moment_testers));
  IF v_live IS NULL THEN RETURN '{"idle":true}'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('host_moments_tick_v1', 4931)) THEN RETURN '{"busy":true}'; END IF;
  IF 'dispute_due_soon' = ANY (v_live) THEN
    BEGIN PERFORM public.host_moment_run_disputes_v1(p_now);
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'host moments: disputes failed (%): %', SQLSTATE, SQLERRM; v_failed := v_failed || 'disputes'::text; END;
  END IF;
  IF v_live && ARRAY['event_day','door_duty'] THEN
    BEGIN PERFORM public.host_moment_run_event_day_v1(p_now);
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'host moments: event day failed (%): %', SQLSTATE, SQLERRM; v_failed := v_failed || 'event_day'::text; END;
  END IF;
  IF 'morning_after' = ANY (v_live) THEN
    BEGIN PERFORM public.host_moment_run_morning_after_v1(p_now);
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'host moments: morning after failed (%): %', SQLSTATE, SQLERRM; v_failed := v_failed || 'morning_after'::text; END;
  END IF;
  IF 'daily_count' = ANY (v_live) THEN
    BEGIN PERFORM public.host_moment_run_daily_count_v1(p_now);
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'host moments: daily count failed (%): %', SQLSTATE, SQLERRM; v_failed := v_failed || 'daily_count'::text; END;
  END IF;
  RETURN jsonb_build_object('failed', to_jsonb(v_failed));
END $$;

-- ── 12. Grants ──────────────────────────────────────────────────────────────

DO $grants$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'host\_moment\_%' OR p.proname = 'host_moments_tick_v1') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END
$grants$;
GRANT EXECUTE ON FUNCTION public.host_moments_tick_v1(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.host_moment_refund_stuck_v1(uuid, uuid, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.host_moment_money_admins_v1(uuid) TO service_role;

COMMIT;
