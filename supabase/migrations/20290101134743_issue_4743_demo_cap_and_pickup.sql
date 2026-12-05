-- Issue #4743: demo calls stop at a daily cap, and any free teammate can pick
-- up a booked demo.
--
-- 1. Daily cap. booking_scheduler_profiles.availability.daily_cap_minutes
--    (optional, 10..1440, never below the profile's duration_minutes). The
--    host-demo profile gets 240: any 4 hours of demos a day, for the whole
--    team, counted on the scheduler's own time-zone day. A fixed window is the
--    existing start/end and booker_window settings, not this.
--    - book_call_leads.duration_minutes is stamped from the profile when a
--      booking is written, so a later duration change does not recount
--      history. Older rows fall back to the profile's duration.
--    - booking_cap_hold(...) takes a transaction advisory lock per scheduler
--      and day, counts active bookings (booked, moved) plus live holds, and
--      either refuses (daily_cap_reached) or writes a short-lived hold. The
--      edge function holds before it creates the Google event, and the
--      booking row carries the hold's id (cap_hold_id): the insert trigger
--      deletes that hold in the same transaction, so a booking is never
--      counted twice and two bookers cannot race past the cap. A hold that
--      never became a row (no event, or the row write failed) lives 10 minutes.
--    - booking_day_minutes(...) gives the slot list each day's booked minutes.
--    A Google Calendar move is accepted as the team made it (soft cap). Test
--    and staff bookings count: they hold real time on the calendar. A repeated
--    hold id is answered ok and never counted twice.
-- 2. Pick-up. book_call_leads.assigned_to (an active teammate's email),
--    assigned_at and assigned_by. Written only by:
--    - admin_demo_pick_up(call): the caller takes a call no one has;
--    - admin_demo_hand_to(call, teammate, expected assigned_at): hand it to an
--      active teammate who can see booked calls, or back to no one.
--    Both are for people only (an agent request is refused), gated like
--    admin_calendar_calls, row-locked, audited in admin_audit_log, and raise
--    PT409 on a conflict with the holder's name in DETAIL, never an email.
--    The booking owns the assignee; the demo's Work cards follow it. A card's
--    first owner is the assignee (Kunle while no one has it), people added by
--    hand stay, the card never has its owner as a watcher, and its done-means
--    names who takes the call or says it needs someone.
-- 3. Reads. crm_demo_calendar_bits adds assigned_name, assigned_to_me and
--    assigned_at to each admin_calendar_calls row (never an email). The
--    connector's list_calendar demo projection adds assigned (a name or
--    "Needs someone"), by a checked patch on the installed ops_agent_call.
--
-- INVARIANT demo-daily-cap-holds: gate booking_cap_hold; test
-- supabase/migrations/__tests__/issue_4743_demo_cap_and_pickup.implementor.pg17.test.sql
-- INVARIANT demo-assignee-cards-follow: gate issue_4743_booking_cards_follow; test
-- supabase/migrations/__tests__/issue_4743_demo_cap_and_pickup.implementor.pg17.test.sql
-- INVARIANT calendar-week-no-contact-details: gate ops_agent_call list_calendar projection
-- (patched here, first written in 20281130054571); test
-- supabase/migrations/__tests__/issue_4571_w5_calendar.implementor.pg17.test.sql
--
-- ROLLBACK (no down file): drop admin_demo_pick_up(uuid),
-- admin_demo_hand_to(uuid, text, timestamptz), booking_cap_hold(text,
-- timestamptz, uuid), booking_cap_release(uuid), booking_day_minutes(text,
-- timestamptz, timestamptz), the issue_4743_* helpers, the
-- issue_4743_booking_duration trigger, table booking_day_holds and constraint
-- booking_scheduler_profiles_daily_cap; restore issue_4640_create_work_card
-- from 20281206024640_issue_4640_host_demo_conversion.sql:378,
-- crm_demo_calendar_bits from 20281130044571_issue_4571_w4_demo_bookings_stage_rule.sql:511
-- and ops_agent_call from 20281130054571_issue_4571_w5_calendar_week.sql:83
-- (with any later patch); remove daily_cap_minutes from host-demo's
-- availability. The new book_call_leads columns can stay.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The cap setting.
-- ---------------------------------------------------------------------------
ALTER TABLE public.booking_scheduler_profiles
  ADD CONSTRAINT booking_scheduler_profiles_daily_cap CHECK (
    NOT (availability ? 'daily_cap_minutes')
    OR COALESCE((
      jsonb_typeof(availability->'daily_cap_minutes') = 'number'
      AND (availability->>'daily_cap_minutes') ~ '^[0-9]{1,4}$'
      AND (availability->>'daily_cap_minutes')::integer BETWEEN 10 AND 1440
      AND (availability->>'daily_cap_minutes')::integer >= duration_minutes
    ), false));

UPDATE public.booking_scheduler_profiles
   SET availability = availability || jsonb_build_object('daily_cap_minutes', 240),
       updated_at = now()
 WHERE key = 'host-demo';

-- ---------------------------------------------------------------------------
-- 2. Columns on the booking.
-- ---------------------------------------------------------------------------
ALTER TABLE public.book_call_leads
  ADD COLUMN duration_minutes smallint CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 1440),
  ADD COLUMN assigned_to text CHECK (assigned_to IS NULL OR (assigned_to = lower(btrim(assigned_to)) AND assigned_to ~ '^[^@\s]+@[^@\s]+$')),
  ADD COLUMN assigned_at timestamptz,
  ADD COLUMN assigned_by text,
  ADD COLUMN cap_hold_id uuid;
COMMENT ON COLUMN public.book_call_leads.duration_minutes IS
  'Issue #4743. The call length when it was booked, from its scheduler profile. Null on rows booked before #4743: the profile''s duration counts.';
COMMENT ON COLUMN public.book_call_leads.cap_hold_id IS
  'Issue #4743. The booking_day_holds id this booking replaced; the insert trigger deletes that hold, so the day counts the booking once. Null when there was no cap or no hold.';
COMMENT ON COLUMN public.book_call_leads.assigned_to IS
  'Issue #4743. The active teammate taking this call, or null (needs someone). Written only by admin_demo_pick_up and admin_demo_hand_to. Never returned to a client as an email.';

CREATE FUNCTION public.issue_4743_booking_duration() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.duration_minutes IS NULL THEN
    SELECT s.duration_minutes INTO NEW.duration_minutes
      FROM public.booking_scheduler_profiles s WHERE s.key = NEW.scheduler_key;
  END IF;
  -- The booking now counts toward its day, so its hold goes in the same
  -- transaction (also when the insert is an ignored duplicate: the first row
  -- already counts).
  IF NEW.cap_hold_id IS NOT NULL THEN
    DELETE FROM public.booking_day_holds h WHERE h.id = NEW.cap_hold_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.issue_4743_booking_duration() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4743_booking_duration BEFORE INSERT ON public.book_call_leads
FOR EACH ROW EXECUTE FUNCTION public.issue_4743_booking_duration();

-- ---------------------------------------------------------------------------
-- 3. Holds and the count.
-- ---------------------------------------------------------------------------
CREATE TABLE public.booking_day_holds (
  id            uuid PRIMARY KEY,
  scheduler_key text NOT NULL REFERENCES public.booking_scheduler_profiles(key) ON DELETE CASCADE,
  day           date NOT NULL,
  minutes       smallint NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_day_holds_day ON public.booking_day_holds (scheduler_key, day);
ALTER TABLE public.booking_day_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_day_holds FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.booking_day_holds TO service_role;
COMMENT ON TABLE public.booking_day_holds IS
  'Issue #4743. A booking in flight counts toward its day''s cap for at most 10 minutes, between the cap check and the booking row. Service role only.';

-- Booked minutes on one scheduler day: active bookings plus live holds.
CREATE FUNCTION public.issue_4743_day_minutes(p_key text, p_tz text, p_default smallint, p_day date)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (SELECT COALESCE(sum(COALESCE(k.duration_minutes, p_default)), 0)::integer
            FROM public.book_call_leads k
           WHERE k.scheduler_key = p_key
             AND k.status IN ('booked', 'moved')
             AND k.call_at >= (p_day::timestamp AT TIME ZONE p_tz)
             AND k.call_at <  ((p_day + 1)::timestamp AT TIME ZONE p_tz))
       + (SELECT COALESCE(sum(h.minutes), 0)::integer
            FROM public.booking_day_holds h
           WHERE h.scheduler_key = p_key AND h.day = p_day
             AND h.created_at > clock_timestamp() - interval '10 minutes')
$$;
REVOKE ALL ON FUNCTION public.issue_4743_day_minutes(text, text, smallint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4743_day_minutes(text, text, smallint, date) TO service_role;

CREATE FUNCTION public.booking_cap_hold(p_scheduler_key text, p_call_at timestamptz, p_hold_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.booking_scheduler_profiles; v_cap integer; v_day date; v_booked integer;
BEGIN
  IF p_scheduler_key IS NULL OR p_call_at IS NULL OR p_hold_id IS NULL THEN
    RAISE EXCEPTION 'invalid_arguments' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.booking_scheduler_profiles x WHERE x.key = p_scheduler_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown_scheduler' USING ERRCODE = '22023'; END IF;
  v_cap := CASE WHEN s.availability ? 'daily_cap_minutes' THEN (s.availability->>'daily_cap_minutes')::integer END;
  IF v_cap IS NULL THEN RETURN jsonb_build_object('ok', true, 'capped', false); END IF;
  v_day := (p_call_at AT TIME ZONE s.time_zone)::date;
  -- to_char, not ::text: the key must not depend on the session's DateStyle.
  PERFORM pg_advisory_xact_lock(hashtextextended('booking_cap:' || s.key || ':' || to_char(v_day, 'YYYY-MM-DD'), 0));
  DELETE FROM public.booking_day_holds h WHERE h.created_at < clock_timestamp() - interval '1 hour';
  -- The same hold asked for twice (a retry) is already counted: answer ok.
  IF EXISTS (SELECT 1 FROM public.booking_day_holds h WHERE h.id = p_hold_id) THEN
    RETURN jsonb_build_object('ok', true, 'capped', true, 'day', to_char(v_day, 'YYYY-MM-DD'), 'repeat', true, 'cap_minutes', v_cap);
  END IF;
  -- Each statement after the lock reads a fresh snapshot (read committed,
  -- VOLATILE), so a hold committed by the lock's previous holder counts.
  v_booked := public.issue_4743_day_minutes(s.key, s.time_zone, s.duration_minutes, v_day);
  IF v_booked + s.duration_minutes > v_cap THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'daily_cap_reached', 'day', to_char(v_day, 'YYYY-MM-DD'),
                              'booked_minutes', v_booked, 'cap_minutes', v_cap);
  END IF;
  INSERT INTO public.booking_day_holds (id, scheduler_key, day, minutes)
  VALUES (p_hold_id, s.key, v_day, s.duration_minutes)
  ON CONFLICT (id) DO NOTHING;
  RETURN jsonb_build_object('ok', true, 'capped', true, 'day', to_char(v_day, 'YYYY-MM-DD'),
                            'booked_minutes', v_booked + s.duration_minutes, 'cap_minutes', v_cap);
END $$;
REVOKE ALL ON FUNCTION public.booking_cap_hold(text, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cap_hold(text, timestamptz, uuid) TO service_role;
COMMENT ON FUNCTION public.booking_cap_hold(text, timestamptz, uuid) IS
  'Issue #4743. Holds one call''s minutes on its scheduler day, or refuses with reason daily_cap_reached. No cap on the profile: ok, nothing held. Service role only.';

CREATE FUNCTION public.booking_cap_release(p_hold_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH d AS (DELETE FROM public.booking_day_holds h WHERE h.id = p_hold_id RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM d)
$$;
REVOKE ALL ON FUNCTION public.booking_cap_release(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cap_release(uuid) TO service_role;

CREATE FUNCTION public.booking_day_minutes(p_scheduler_key text, p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.booking_scheduler_profiles; v_out jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '93 days' THEN
    RAISE EXCEPTION 'invalid_range' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.booking_scheduler_profiles x WHERE x.key = p_scheduler_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown_scheduler' USING ERRCODE = '22023'; END IF;
  SELECT COALESCE(jsonb_object_agg(to_char(t.day, 'YYYY-MM-DD'), t.minutes), '{}'::jsonb) INTO v_out
    FROM (
      SELECT u.day, sum(u.minutes)::integer AS minutes
        FROM (
          SELECT (k.call_at AT TIME ZONE s.time_zone)::date AS day,
                 COALESCE(k.duration_minutes, s.duration_minutes)::integer AS minutes
            FROM public.book_call_leads k
           WHERE k.scheduler_key = s.key AND k.status IN ('booked', 'moved')
             AND k.call_at >= p_from - interval '1 day' AND k.call_at < p_to + interval '1 day'
          UNION ALL
          SELECT h.day, h.minutes::integer
            FROM public.booking_day_holds h
           WHERE h.scheduler_key = s.key
             AND h.created_at > clock_timestamp() - interval '10 minutes'
             AND h.day BETWEEN (p_from AT TIME ZONE s.time_zone)::date - 1 AND (p_to AT TIME ZONE s.time_zone)::date + 1
        ) u
       GROUP BY u.day
    ) t;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.booking_day_minutes(text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_day_minutes(text, timestamptz, timestamptz) TO service_role;
COMMENT ON FUNCTION public.booking_day_minutes(text, timestamptz, timestamptz) IS
  'Issue #4743. {"YYYY-MM-DD": minutes} of active bookings and live holds per scheduler day, for the slot list. Service role only.';

-- ---------------------------------------------------------------------------
-- 4. Who a demo card belongs to.
-- ---------------------------------------------------------------------------
-- The default owner while no one has the call, and the default watcher.
CREATE FUNCTION public.issue_4743_demo_done_means(p_kind text, p_assigned text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN p_assigned IS NULL THEN
      CASE p_kind WHEN 'booking_confirmation'
        THEN 'Needs someone to take the call (Pick up in Admin, Calendar). Kunle has confirmed the booking and availability with the Host.'
        ELSE 'Needs someone to take the call (Pick up in Admin, Calendar). Kunle has reconfirmed the Host is available for the call.' END
    ELSE
      CASE p_kind WHEN 'booking_confirmation'
        THEN format('%s takes this call and has confirmed the booking and availability with the Host.', public.ops_name(p_assigned))
        ELSE format('%s takes this call and has reconfirmed the Host is available for it.', public.ops_name(p_assigned)) END
  END
$$;
REVOKE ALL ON FUNCTION public.issue_4743_demo_done_means(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4743_demo_done_means(text, text) TO service_role;

-- New owners and watchers for a demo card: the assignee (or Kunle) first,
-- the previous system owner off, anyone added by hand kept, the owner never
-- a watcher, and the system watcher (Seth, or Kunle when Seth owns the card)
-- always there. A card that would need more than 10 owners or watchers is
-- refused, never trimmed: trimming would drop someone added by hand.
CREATE FUNCTION public.issue_4743_demo_people(
  p_owners text[], p_watchers text[], p_old_owner text, p_new_owner text,
  OUT owners text[], OUT watchers text[])
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_sys text;
BEGIN
  owners := ARRAY[p_new_owner] || ARRAY(
    SELECT x FROM unnest(COALESCE(p_owners, ARRAY[]::text[])) WITH ORDINALITY AS o(x, n)
     WHERE x IS DISTINCT FROM p_new_owner AND x IS DISTINCT FROM p_old_owner ORDER BY n);
  watchers := ARRAY(
    SELECT x FROM unnest(COALESCE(p_watchers, ARRAY[]::text[])) WITH ORDINALITY AS w(x, n)
     WHERE NOT x = ANY (owners) ORDER BY n);
  v_sys := CASE WHEN 'seth@usemingla.com' = ANY (owners) THEN 'kunle@usemingla.com' ELSE 'seth@usemingla.com' END;
  IF v_sys = ANY (owners) THEN
    -- Seth and Kunle both own the card: with no one watching, the second
    -- owner watches instead.
    IF cardinality(watchers) = 0 THEN
      watchers := ARRAY[owners[2]];
      owners := array_remove(owners, owners[2]);
    END IF;
  ELSIF NOT v_sys = ANY (watchers) THEN
    watchers := watchers || v_sys;
  END IF;
  IF cardinality(owners) > 10 OR cardinality(watchers) > 10 THEN
    RAISE EXCEPTION 'too_many_people: This call''s Work card already has 10 owners or watchers. Remove someone on the Work board, then try again.'
      USING ERRCODE = '22023';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.issue_4743_demo_people(text[], text[], text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4743_demo_people(text[], text[], text, text) TO service_role;

-- Every open card of one booking follows its assignee. The caller holds the
-- booking row (FOR UPDATE); this locks cards only, never booking_work_actions.
-- Lock order everywhere is booking, then action, then card: the same order as
-- #4640's issue_4640_booking_changed trigger (it runs inside the UPDATE that
-- holds the booking row, then updates booking_work_actions) and the builder below.
CREATE FUNCTION public.issue_4743_booking_cards_follow(p_booking_id uuid, p_old_assigned text, p_actor text)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  b public.book_call_leads; r record; c public.ops_work_cards; v_before jsonb;
  v_people record; v_old_owner text; v_new_owner text; v_n integer := 0;
BEGIN
  SELECT * INTO b FROM public.book_call_leads x WHERE x.id = p_booking_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  v_old_owner := COALESCE(p_old_assigned, 'kunle@usemingla.com');
  v_new_owner := COALESCE(b.assigned_to, 'kunle@usemingla.com');
  FOR r IN SELECT a.card_id, a.automation_kind FROM public.booking_work_actions a
            WHERE a.booking_id = b.id AND a.card_id IS NOT NULL ORDER BY a.card_id LOOP
    SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = r.card_id FOR UPDATE;
    IF NOT FOUND OR c.status = 'done' THEN CONTINUE; END IF;
    v_before := public.ops_card_snapshot(c.id);
    SELECT * INTO v_people FROM public.issue_4743_demo_people(
      public.ops_card_people(c.id, 'owner'), public.ops_card_people(c.id, 'watcher'), v_old_owner, v_new_owner);
    PERFORM public.ops_people_set(c.id, v_people.owners, v_people.watchers, p_actor, NULL);
    UPDATE public.ops_work_cards w
       SET done_means = public.issue_4743_demo_done_means(r.automation_kind, b.assigned_to),
           revision = w.revision + 1, updated_by = p_actor, updated_via = NULL, updated_at = now()
     WHERE w.id = c.id;
    PERFORM public.ops_card_event(c.id, p_actor, NULL, 'people',
      CASE WHEN b.assigned_to IS NULL THEN 'The demo needs someone to take the call.'
           ELSE format('%s takes the demo call.', public.ops_name(b.assigned_to)) END,
      v_before, public.ops_card_snapshot(c.id), c.revision, c.revision + 1);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.issue_4743_booking_cards_follow(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4743_booking_cards_follow(uuid, text, text) TO service_role;

-- From 20281206024640_issue_4640_host_demo_conversion.sql:378. #4743: the
-- booking is locked FOR SHARE BEFORE the action (booking, then action, as in
-- issue_4640_booking_changed, so a Google move or cancel and the card builder
-- cannot deadlock); a pick-up in flight finishes first, or waits for this card.
-- The card's people and done-means follow the assignee.
CREATE OR REPLACE FUNCTION public.issue_4640_create_work_card(p_action_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE a public.booking_work_actions; b public.book_call_leads; c public.ops_work_cards; v_title text; v_when text; v_label text; v_event uuid; v_team_zone text;
  v_people record;
BEGIN
  -- booking_id never changes, so it is read without a lock to find the booking.
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.id = p_action_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO b FROM public.book_call_leads x WHERE x.id = a.booking_id FOR SHARE;
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.id = p_action_id FOR UPDATE;
  IF NOT FOUND OR a.state = 'cancelled' THEN RETURN NULL; END IF;
  IF a.card_id IS NOT NULL THEN RETURN a.card_id; END IF;
  IF b.id IS NULL OR b.status IN ('cancelled','declined') THEN
    UPDATE public.booking_work_actions SET state='cancelled', updated_at=now() WHERE id=a.id; RETURN NULL;
  END IF;
  SELECT s.time_zone INTO v_team_zone FROM public.booking_scheduler_profiles s WHERE s.key=b.scheduler_key;
  v_when := to_char(b.call_at AT TIME ZONE COALESCE(NULLIF(b.booker_time_zone,''),'UTC'), 'FMDay, FMDD Mon at HH24:MI') || ' ' || COALESCE(NULLIF(b.booker_time_zone,''),'UTC');
  v_label := COALESCE(NULLIF(btrim(b.venue),''), b.name);
  v_title := left(CASE a.automation_kind WHEN 'booking_confirmation' THEN 'Confirm new demo — ' ELSE 'Reconfirm demo in 1 hour — ' END || v_label || ' · ' || v_when, 160);
  INSERT INTO public.ops_work_cards (title,instructions,done_means,status,due_on,due_source,sprint_id,plan,created_by,created_via,updated_by,updated_via,auto_key)
  VALUES (v_title,
    left(format('Call %s to confirm the %s Host demo. Phone: %s. Email: %s. What they run: %s. Social: %s. The video call starts %s.',
      b.name, CASE a.automation_kind WHEN 'booking_confirmation' THEN 'newly booked' ELSE 'one-hour' END,
      COALESCE(b.phone_e164,'missing'), b.email, COALESCE(b.icp,'unknown'), b.social_url, v_when), 4000),
    public.issue_4743_demo_done_means(a.automation_kind, b.assigned_to),
    'todo', (a.due_at AT TIME ZONE COALESCE(v_team_zone,'America/New_York'))::date, 'explicit', public.ops_sprint_ensure(public.ops_today(NULL)), '[]'::jsonb,
    'system@usemingla.com','system','system@usemingla.com','system', a.idempotency_key)
  RETURNING * INTO c;
  SELECT * INTO v_people FROM public.issue_4743_demo_people(
    ARRAY[]::text[], ARRAY['seth@usemingla.com'], NULL, COALESCE(b.assigned_to, 'kunle@usemingla.com'));
  PERFORM public.ops_people_set(c.id, v_people.owners, v_people.watchers, 'system@usemingla.com', NULL);
  INSERT INTO public.ops_work_links(card_id,kind,target_id,label,added_by,added_via)
  VALUES(c.id,'booking',b.id,public.ops_link_label('booking',b.id),'system@usemingla.com',NULL) ON CONFLICT DO NOTHING;
  v_event := public.ops_card_event(c.id,'system@usemingla.com','system','added',NULL,NULL,public.ops_card_snapshot(c.id),NULL,c.revision);
  PERFORM public.ops_log_write('system@usemingla.com','system','auto_added','info',c.id,'work_card',c.id,
    format('Mingla added Card %s: %s',c.number,c.title),jsonb_build_object('auto_key',a.idempotency_key,'booking_id',b.id,'call_at',b.call_at));
  UPDATE public.booking_work_actions SET state='created',card_id=c.id,updated_at=now() WHERE id=a.id;
  RETURN c.id;
END $$;
REVOKE ALL ON FUNCTION public.issue_4640_create_work_card(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4640_create_work_card(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Pick up and hand to. People only.
-- ---------------------------------------------------------------------------
-- Can this teammate see booked calls (the admin_calendar_calls gate)?
CREATE FUNCTION public.issue_4743_can_take_calls(p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_team_directory() d
     WHERE d.email = lower(btrim(p_email)) AND d.status = 'active'
       AND 'beta_leads' = ANY (public.admin_team_role_areas(d.role)))
$$;
REVOKE ALL ON FUNCTION public.issue_4743_can_take_calls(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4743_can_take_calls(text) TO service_role;

-- The person acting: gated like admin_calendar_calls (not crm_ctx, which
-- needs the crm area), and refused for an agent request.
CREATE FUNCTION public.issue_4743_actor() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_email text;
BEGIN
  IF auth.uid() IS NULL OR NOT (public.is_admin_user() OR COALESCE(public.admin_team_can('beta_leads'), false)) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT lower(btrim(u.email)) INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  -- An agent's request, through the shared helper, so the private request
  -- table keeps its short list of readers (#3802 TA-6). Every gateway that
  -- could reach these functions (team_agent_call, ops_agent_call) checks the
  -- crm area first, which is what lets ops_agent_request() see the request.
  IF public.ops_agent_request() THEN
    RAISE EXCEPTION 'needs_a_person: A person picks up or hands on a demo call, in Admin.' USING ERRCODE = '42501';
  END IF;
  v_email := public.ops_team_email(v_email);
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'not_a_teammate: Only an active teammate can take a demo call.' USING ERRCODE = '42501';
  END IF;
  RETURN v_email;
END $$;
REVOKE ALL ON FUNCTION public.issue_4743_actor() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4743_actor() TO service_role;

CREATE FUNCTION public.issue_4743_assign(b public.book_call_leads, p_to text, p_actor text, p_how text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_at timestamptz := clock_timestamp(); v_cards integer; v_old text;
BEGIN
  -- Lock the row here too (the callers already hold it, so this costs
  -- nothing), and take the previous assignee from the locked row, not from
  -- the caller's copy.
  SELECT k.assigned_to INTO v_old FROM public.book_call_leads k WHERE k.id = b.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That call is not in the calendar any more.' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.book_call_leads k SET assigned_to = p_to, assigned_at = v_at, assigned_by = p_actor WHERE k.id = b.id;
  PERFORM public.crm_audit(p_actor, 'demo.assign', 'book_call_lead', b.id::text,
    jsonb_build_object('how', p_how, 'from', v_old, 'to', p_to, 'call_at', b.call_at));
  v_cards := public.issue_4743_booking_cards_follow(b.id, v_old, p_actor);
  RETURN jsonb_build_object('ok', true, 'id', b.id,
    'assigned_name', CASE WHEN p_to IS NULL THEN NULL ELSE public.ops_name(p_to) END,
    'assigned_to_me', p_to IS NOT DISTINCT FROM p_actor AND p_to IS NOT NULL,
    'assigned_at', v_at, 'cards', v_cards);
END $$;
REVOKE ALL ON FUNCTION public.issue_4743_assign(public.book_call_leads, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4743_assign(public.book_call_leads, text, text, text) TO service_role;

CREATE FUNCTION public.admin_demo_pick_up(p_call_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_me text := public.issue_4743_actor(); b public.book_call_leads;
BEGIN
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = p_call_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That call is not in the calendar any more.' USING ERRCODE = 'P0002'; END IF;
  IF b.status NOT IN ('booked', 'moved') THEN
    RAISE EXCEPTION 'not_active: This demo was cancelled or declined.' USING ERRCODE = '22023';
  END IF;
  IF b.audience IS DISTINCT FROM 'host' THEN
    RAISE EXCEPTION 'not_a_demo: Only a Host demo has someone who takes it.' USING ERRCODE = '22023';
  END IF;
  IF b.assigned_to = v_me THEN
    RETURN jsonb_build_object('ok', true, 'id', b.id, 'already_yours', true, 'assigned_name', public.ops_name(v_me),
                              'assigned_to_me', true, 'assigned_at', b.assigned_at, 'cards', 0);
  END IF;
  IF b.assigned_to IS NOT NULL THEN
    RAISE EXCEPTION 'taken: % is taking this call.', public.ops_name(b.assigned_to)
      USING ERRCODE = 'PT409', DETAIL = public.ops_name(b.assigned_to);
  END IF;
  RETURN public.issue_4743_assign(b, v_me, v_me, 'pick_up');
END $$;
REVOKE ALL ON FUNCTION public.admin_demo_pick_up(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_demo_pick_up(uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public.admin_demo_pick_up(uuid) IS
  'Issue #4743. The caller takes a booked demo no one has. Owner/admin or the beta_leads area, a person (not an agent) and an active teammate. Someone else has it: PT409 taken, their name in DETAIL. Never an email.';

CREATE FUNCTION public.admin_demo_hand_to(p_call_id uuid, p_teammate text, p_expected_assigned_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_me text := public.issue_4743_actor(); b public.book_call_leads; v_to text;
BEGIN
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = p_call_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That call is not in the calendar any more.' USING ERRCODE = 'P0002'; END IF;
  IF b.status NOT IN ('booked', 'moved') THEN
    RAISE EXCEPTION 'not_active: This demo was cancelled or declined.' USING ERRCODE = '22023';
  END IF;
  IF b.audience IS DISTINCT FROM 'host' THEN
    RAISE EXCEPTION 'not_a_demo: Only a Host demo has someone who takes it.' USING ERRCODE = '22023';
  END IF;
  IF b.assigned_at IS DISTINCT FROM p_expected_assigned_at THEN
    RAISE EXCEPTION 'changed_since: Someone changed who takes this call. Reload and try again.'
      USING ERRCODE = 'PT409', DETAIL = COALESCE(public.ops_name(b.assigned_to), 'Needs someone');
  END IF;
  IF NULLIF(btrim(COALESCE(p_teammate, '')), '') IS NOT NULL THEN
    v_to := public.ops_team_email(p_teammate);
    IF v_to IS NULL THEN
      RAISE EXCEPTION 'not_a_teammate: Pick an active teammate.' USING ERRCODE = '22023';
    END IF;
    IF NOT public.issue_4743_can_take_calls(v_to) THEN
      RAISE EXCEPTION 'cannot_see_calls: % cannot see booked calls in Admin. Ask the owner to give them access first.', public.ops_name(v_to)
        USING ERRCODE = '22023';
    END IF;
  END IF;
  IF v_to IS NOT DISTINCT FROM b.assigned_to THEN
    RETURN jsonb_build_object('ok', true, 'id', b.id, 'unchanged', true,
      'assigned_name', CASE WHEN v_to IS NULL THEN NULL ELSE public.ops_name(v_to) END,
      'assigned_to_me', v_to IS NOT NULL AND v_to = v_me, 'assigned_at', b.assigned_at, 'cards', 0);
  END IF;
  RETURN public.issue_4743_assign(b, v_to, v_me, CASE WHEN v_to IS NULL THEN 'let_go' ELSE 'hand_to' END);
END $$;
REVOKE ALL ON FUNCTION public.admin_demo_hand_to(uuid, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_demo_hand_to(uuid, text, timestamptz) TO authenticated, service_role;
COMMENT ON FUNCTION public.admin_demo_hand_to(uuid, text, timestamptz) IS
  'Issue #4743. Hands a booked demo to an active teammate who can see booked calls, or back to no one (p_teammate null). p_expected_assigned_at is the assigned_at the caller saw (null if never assigned); a change since is PT409 changed_since. Same gate as admin_demo_pick_up. Never an email.';

-- ---------------------------------------------------------------------------
-- 6. Reads.
-- ---------------------------------------------------------------------------
-- From 20281130044571_issue_4571_w4_demo_bookings_stage_rule.sql:511. #4743:
-- plus who takes the call (a name, never an email) and the assignment stamp
-- admin_demo_hand_to checks.
CREATE OR REPLACE FUNCTION public.crm_demo_calendar_bits(p_booking_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'record', (SELECT jsonb_build_object('id', c.id, 'name', c.name)
                 FROM public.crm_record_demos d JOIN public.crm_records c ON c.id = d.record_id
                WHERE d.booking_id = p_booking_id AND c.deleted_at IS NULL),
    'needs_linking', public.crm_demo_needs_linking(p_booking_id),
    'assigned_name', (SELECT CASE WHEN k.assigned_to IS NULL THEN NULL ELSE public.ops_name(k.assigned_to) END
                        FROM public.book_call_leads k WHERE k.id = p_booking_id),
    'assigned_to_me', COALESCE((SELECT k.assigned_to = (SELECT lower(btrim(u.email)) FROM auth.users u WHERE u.id = auth.uid())
                                  FROM public.book_call_leads k WHERE k.id = p_booking_id), false),
    'assigned_at', (SELECT k.assigned_at FROM public.book_call_leads k WHERE k.id = p_booking_id))
$$;
REVOKE EXECUTE ON FUNCTION public.crm_demo_calendar_bits(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_demo_calendar_bits(uuid) TO service_role;

COMMENT ON FUNCTION public.admin_calendar_calls(timestamptz, timestamptz, boolean) IS
  'Issue #4339: the admin Calendar''s calls layer. Every booked Book a call (Host, Creator, Local) in [p_from, p_to), at most 93 days: audience, name, call_at, city, ICP or what they make, social, Meet and calendar links, lead id, status (booked, moved, cancelled or declined), when it changed and the original time of a moved call. #4571 W4: record (the linked host card, {id, name}, or null) and needs_linking (crm_demo_needs_linking). #4743: assigned_name (who takes the call, a name, or null), assigned_to_me and assigned_at. Owner/admin or the beta_leads area, guard first; never anon; never an email address.';

-- The connector's list_calendar: each demo carries who takes it. A checked
-- patch on the installed ops_agent_call, so a later in-place change is kept
-- and a drifted definition fails this migration.
CREATE FUNCTION pg_temp.issue_4743_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_old_count integer;
BEGIN
  v_old_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_old_count <> 1 THEN
    RAISE EXCEPTION 'issue_4743 patch precondition failed for %: old %', p_sig, v_old_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

SELECT pg_temp.issue_4743_patch(
  'public.ops_agent_call(text,text,jsonb,text)'::regprocedure,
  $old$                   'needs_linking', d->'needs_linking')$old$,
  $new$                   'needs_linking', d->'needs_linking',
                   -- #4743: who takes a live Host demo, a name (never an email), or
                   -- Needs someone; null for Creator and Local calls and for a
                   -- cancelled or declined demo, which no one can pick up (as in Admin).
                   'assigned', CASE WHEN d->>'audience' = 'host' AND d->>'status' IN ('booked', 'moved')
                     THEN COALESCE(NULLIF(regexp_replace(COALESCE(d->>'assigned_name', ''), '\S*@\S*', '[email hidden]', 'g'), ''), 'Needs someone') END)$new$);

COMMIT;
