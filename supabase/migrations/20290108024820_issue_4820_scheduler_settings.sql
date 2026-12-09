-- Issue #4820 (addendum 2, spec updates 3 and 4; Seth approved 8 Dec 2026):
-- Admin › Outreach › Booking, round-robin teammates and "calls at the same
-- time".
--
-- 1. Settings. booking_scheduler_profiles gains notify_extra (up to 5 more
--    @usemingla.com addresses for the "New Mingla call" email) and
--    max_concurrent_calls (1..5, default 1). Owners and admins edit a
--    scheduler through admin_scheduler_settings_save: bookable days and hours
--    and their time zone, the booker's own hours, notice, how far ahead, open
--    days, the daily cap (or off), call length, recipients, calls at the same
--    time and on/off. Every field is checked here (22023, the field in
--    DETAIL), a stale save is refused (40001), and every change is audited in
--    admin_audit_log with its before and after values.
-- 2. Teammates. booking_scheduler_teammates: who takes a scheduler's calls and
--    the calendar read for them (at most 10 per scheduler, only people who
--    can take calls: issue_4743_can_take_calls). Written only through
--    admin_scheduler_teammate_add / _remove (audited); the edge function marks
--    a calendar it cannot read (booking_scheduler_calendar_mark), and Admin
--    shows it red.
-- 3. Reserving a time. booking_reserve_slot takes one advisory lock per
--    booking calendar, counts the active bookings and live holds that overlap
--    the time on every scheduler sharing that calendar, refuses at the
--    scheduler's limit (1 without teammates), and otherwise picks the free
--    teammate with the fewest calls assigned in the last 14 days (ties: the
--    oldest last assignment, then the address) and writes a hold for up to 10
--    minutes. Two overlapping calls never share a teammate. The booking row
--    carries the hold id (slot_hold_id); the insert trigger deletes the hold
--    in the same transaction, and a round-robin assignment is audited as
--    demo.assign with how = round-robin.
-- 4. booking_handoff_claim (the after-form scheduler) carries notify_extra,
--    max_concurrent_calls and the teammates, by a checked in-place patch.
--
-- Who may edit: scheduler_settings_can_edit() (a confirmed, active owner or
-- admin: team_chat_admin). Partners and area-only teammates are refused 42501.
--
-- INVARIANT scheduler-settings-owner-admin-only: gate scheduler_settings_can_edit + admin_scheduler_* RPCs; test supabase/migrations/__tests__/issue_4820_scheduler_settings.implementor.pg17.test.sql
-- INVARIANT reserve-slot-cap-and-unique-teammate: gate booking_reserve_slot advisory lock per calendar + overlap count + teammate overlap; tests T-R7, T-R11, T-R12 in supabase/migrations/__tests__/issue_4820_scheduler_settings.implementor.pg17.test.sql
--
-- ROLLBACK (no down file): drop the admin_scheduler_* RPCs,
-- scheduler_settings_can_edit(), scheduler_settings_can_edit_uid(uuid),
-- booking_scheduler_calendar_mark, booking_overlap_counts,
-- booking_reserve_slot, booking_slot_release, the issue_4820_* helpers and the
-- issue_4820_round_robin_audit trigger; restore issue_4743_booking_duration
-- from 20290101134743 and booking_handoff_claim from 20281208014640; drop
-- tables booking_slot_holds and booking_scheduler_teammates; the new columns
-- (notify_extra, max_concurrent_calls, slot_hold_id) can stay.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Columns.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.issue_4820_notify_extra_ok(p_emails text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_emails IS NOT NULL
     AND pg_catalog.cardinality(p_emails) <= 5
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_emails) AS e(v)
        WHERE e.v IS NULL
           OR e.v <> pg_catalog.lower(pg_catalog.btrim(e.v))
           OR pg_catalog.char_length(e.v) > 254
           OR e.v !~ '^[^[:space:]@]+@usemingla\.com$')
     AND (SELECT pg_catalog.count(DISTINCT e.v) FROM pg_catalog.unnest(p_emails) AS e(v))
         = pg_catalog.cardinality(p_emails)
$$;
REVOKE ALL ON FUNCTION public.issue_4820_notify_extra_ok(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4820_notify_extra_ok(text[]) TO authenticated, service_role;

ALTER TABLE public.booking_scheduler_profiles
  ADD COLUMN notify_extra text[] NOT NULL DEFAULT '{}'
    CONSTRAINT booking_scheduler_profiles_notify_extra_check CHECK (public.issue_4820_notify_extra_ok(notify_extra)),
  ADD COLUMN max_concurrent_calls smallint NOT NULL DEFAULT 1
    CONSTRAINT booking_scheduler_profiles_max_concurrent_check CHECK (max_concurrent_calls BETWEEN 1 AND 5);
COMMENT ON COLUMN public.booking_scheduler_profiles.notify_extra IS
  'Issue #4820. Up to 5 more @usemingla.com addresses that get the "New Mingla call" email, after notify_to (and info@). Moved and cancelled notices still go to notify_to and info@ only.';
COMMENT ON COLUMN public.booking_scheduler_profiles.max_concurrent_calls IS
  'Issue #4820. Calls at the same time (1..5). Counted across every scheduler on the same calendar; each overlapping call goes to a different teammate. Used as 1 while the scheduler has no teammates.';

ALTER TABLE public.book_call_leads ADD COLUMN slot_hold_id uuid;
COMMENT ON COLUMN public.book_call_leads.slot_hold_id IS
  'Issue #4820. The booking_slot_holds id this booking replaced; the insert trigger deletes that hold, so the time counts the booking once.';
COMMENT ON COLUMN public.book_call_leads.assigned_to IS
  'Issue #4743. The active teammate taking this call, or null (needs someone). Written by admin_demo_pick_up and admin_demo_hand_to, and (#4820) once, at insert, by round-robin (assigned_by = round-robin). Never returned to a client as an email.';

-- ---------------------------------------------------------------------------
-- 2. Teammates and holds.
-- ---------------------------------------------------------------------------
CREATE TABLE public.booking_scheduler_teammates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scheduler_key   text NOT NULL REFERENCES public.booking_scheduler_profiles(key) ON DELETE CASCADE,
  teammate_email  text NOT NULL CHECK (teammate_email = lower(btrim(teammate_email))
                                       AND teammate_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  calendar_id     text NOT NULL CHECK (calendar_id = btrim(calendar_id)
                                       AND char_length(calendar_id) BETWEEN 3 AND 300
                                       AND calendar_id !~ '[[:space:][:cntrl:]]'
                                       AND calendar_id <> 'environment-default'
                                       AND calendar_id <> 'primary'),
  readable        boolean,
  last_error      text CHECK (last_error IS NULL OR last_error IN ('not_found', 'forbidden', 'error')),
  last_checked_at timestamptz,
  added_by        uuid,
  added_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scheduler_key, teammate_email),
  UNIQUE (scheduler_key, calendar_id)
);
ALTER TABLE public.booking_scheduler_teammates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_scheduler_teammates FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.booking_scheduler_teammates TO service_role;
COMMENT ON TABLE public.booking_scheduler_teammates IS
  'Issue #4820. The teammates who take a scheduler''s calls (round-robin) and the calendar read for each. At most 10 per scheduler. Written only through admin_scheduler_teammate_add / _remove and booking_scheduler_calendar_mark. Service role reads only.';

CREATE TABLE public.booking_slot_holds (
  id             uuid PRIMARY KEY,
  calendar_id    text NOT NULL,
  scheduler_key  text NOT NULL REFERENCES public.booking_scheduler_profiles(key) ON DELETE CASCADE,
  teammate_email text,
  starts_at      timestamptz NOT NULL,
  ends_at        timestamptz NOT NULL CHECK (ends_at > starts_at),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX booking_slot_holds_calendar_time ON public.booking_slot_holds (calendar_id, starts_at, ends_at);
CREATE INDEX booking_slot_holds_teammate_time ON public.booking_slot_holds (teammate_email, starts_at);
ALTER TABLE public.booking_slot_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_slot_holds FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.booking_slot_holds TO service_role;
COMMENT ON TABLE public.booking_slot_holds IS
  'Issue #4820. A booking in flight holds its time (and its teammate) for at most 10 minutes, between booking_reserve_slot and the booking row. Service role only.';

-- The booking now counts its time, so its holds go in the same transaction.
-- From 20290101134743_issue_4743_demo_cap_and_pickup.sql; #4820 adds the slot hold.
CREATE OR REPLACE FUNCTION public.issue_4743_booking_duration() RETURNS trigger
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
  -- #4820: the same for the time and teammate the booking reserved.
  IF NEW.slot_hold_id IS NOT NULL THEN
    DELETE FROM public.booking_slot_holds h WHERE h.id = NEW.slot_hold_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.issue_4743_booking_duration() FROM PUBLIC, anon, authenticated;

-- A round-robin assignment is audited the way issue_4743_assign audits a
-- pick-up (demo.assign), once the row exists.
CREATE FUNCTION public.issue_4820_round_robin_audit() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.assigned_by = 'round-robin' AND NEW.assigned_to IS NOT NULL THEN
    PERFORM public.crm_audit('system', 'demo.assign', 'book_call_lead', NEW.id::text,
      jsonb_build_object('how', 'round-robin', 'from', NULL, 'to', NEW.assigned_to, 'call_at', NEW.call_at,
                         'scheduler_key', NEW.scheduler_key));
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.issue_4820_round_robin_audit() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4820_round_robin_audit AFTER INSERT ON public.book_call_leads
FOR EACH ROW EXECUTE FUNCTION public.issue_4820_round_robin_audit();

-- ---------------------------------------------------------------------------
-- 3. Who may edit.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.scheduler_settings_can_edit_uid(p_user_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN p_user_id IS NOT NULL AND COALESCE(public.team_chat_admin(p_user_id), false);
END $$;
REVOKE ALL ON FUNCTION public.scheduler_settings_can_edit_uid(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scheduler_settings_can_edit_uid(uuid) TO service_role;
COMMENT ON FUNCTION public.scheduler_settings_can_edit_uid(uuid) IS
  'Issue #4820. A confirmed, active owner or admin (team_chat_admin). Used by growth-tools-book probe_calendars. Service role only.';

CREATE FUNCTION public.scheduler_settings_can_edit() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN public.scheduler_settings_can_edit_uid(auth.uid());
END $$;
REVOKE ALL ON FUNCTION public.scheduler_settings_can_edit() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.scheduler_settings_can_edit() TO authenticated, service_role;
COMMENT ON FUNCTION public.scheduler_settings_can_edit() IS
  'Issue #4820. May the caller edit Outreach › Booking? A confirmed, active owner or admin only.';

CREATE FUNCTION public.issue_4820_guard() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_email text;
BEGIN
  IF NOT public.scheduler_settings_can_edit() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT lower(btrim(u.email)) INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  RETURN v_email;
END $$;
REVOKE ALL ON FUNCTION public.issue_4820_guard() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Reading the settings.
-- ---------------------------------------------------------------------------
-- One scheduler card: the editable values, its teammates and its last change.
CREATE FUNCTION public.issue_4820_scheduler_json(p_key text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'key', s.key, 'name', s.name, 'audience', s.audience, 'enabled', s.enabled,
    'duration_minutes', s.duration_minutes, 'time_zone', s.time_zone,
    'notify_to', s.notify_to, 'notify_extra', to_jsonb(s.notify_extra),
    'max_concurrent_calls', s.max_concurrent_calls,
    'weekdays', s.availability->'weekdays',
    'start_minute', s.availability->'start_minute',
    'end_minute', s.availability->'end_minute',
    'booker_window', COALESCE(s.availability->'booker_window', 'null'::jsonb),
    'min_notice_minutes', s.availability->'min_notice_minutes',
    'lookahead_days', s.availability->'lookahead_days',
    'max_open_days', s.availability->'max_open_days',
    'daily_cap_minutes', COALESCE(s.availability->'daily_cap_minutes', 'null'::jsonb),
    'updated_at', s.updated_at,
    'teammates', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'teammate_email', t.teammate_email, 'name', public.ops_name(t.teammate_email),
               'calendar_id', t.calendar_id, 'readable', t.readable, 'last_error', t.last_error,
               'last_checked_at', t.last_checked_at, 'added_at', t.added_at)
             ORDER BY t.added_at, t.teammate_email)
        FROM public.booking_scheduler_teammates t WHERE t.scheduler_key = s.key), '[]'::jsonb),
    'last_change', (
      SELECT jsonb_build_object('name', public.ops_name(l.admin_email), 'at', l.created_at,
                                'by_me', l.actor_uid IS NOT DISTINCT FROM auth.uid() AND auth.uid() IS NOT NULL)
        FROM public.admin_audit_log l
       WHERE l.target_type = 'booking_scheduler_profile' AND l.target_id = s.key
       ORDER BY l.created_at DESC LIMIT 1))
    FROM public.booking_scheduler_profiles s WHERE s.key = p_key
$$;
REVOKE ALL ON FUNCTION public.issue_4820_scheduler_json(text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_scheduler_settings_get() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.issue_4820_guard();
  RETURN jsonb_build_object(
    'schedulers', COALESCE((
      SELECT jsonb_agg(public.issue_4820_scheduler_json(s.key)
               ORDER BY CASE s.key WHEN 'host-demo' THEN 0 WHEN 'creator-call' THEN 1 WHEN 'local-call' THEN 2 ELSE 3 END, s.key)
        FROM public.booking_scheduler_profiles s), '[]'::jsonb),
    -- Who can be added: active teammates who can take calls (#4743).
    'eligible_teammates', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('email', d.email, 'name', public.ops_name(d.email)) ORDER BY public.ops_name(d.email), d.email)
        FROM (SELECT DISTINCT lower(btrim(x.email)) AS email FROM public.admin_team_directory() x
               WHERE x.status = 'active' AND 'beta_leads' = ANY (public.admin_team_role_areas(x.role))) d), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.admin_scheduler_settings_get() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_scheduler_settings_get() TO authenticated;
COMMENT ON FUNCTION public.admin_scheduler_settings_get() IS
  'Issue #4820. Outreach › Booking: every scheduler''s editable settings, teammates (with read status) and last audited change, plus the teammates who can be added. Owners and admins only (42501).';

-- ---------------------------------------------------------------------------
-- 5. Saving the settings.
-- ---------------------------------------------------------------------------
-- An integer from a jsonb number, else null.
CREATE FUNCTION public.issue_4820_int(p jsonb) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN jsonb_typeof(p) = 'number' AND (p #>> '{}') ~ '^-?[0-9]{1,6}$' THEN (p #>> '{}')::integer END
$$;
REVOKE ALL ON FUNCTION public.issue_4820_int(jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.issue_4820_bad(p_field text, p_message text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'invalid_setting: %', p_message USING ERRCODE = '22023', DETAIL = p_field;
END $$;
REVOKE ALL ON FUNCTION public.issue_4820_bad(text, text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_scheduler_settings_save(p_key text, p_settings jsonb, p_expected_updated_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_actor text := public.issue_4820_guard();
  s public.booking_scheduler_profiles;
  v_allowed text[] := ARRAY['weekdays','start_minute','end_minute','booker_window','min_notice_minutes',
                            'lookahead_days','max_open_days','daily_cap_minutes','time_zone','duration_minutes',
                            'notify_to','notify_extra','enabled','max_concurrent_calls'];
  v_k text; v jsonb; v_teammates integer;
  n_weekdays jsonb; n_start integer; n_end integer; n_window jsonb; n_notice integer; n_lookahead integer;
  n_open integer; n_cap integer; n_tz text; n_duration integer; n_notify text; n_extra text[]; n_enabled boolean;
  n_concurrent integer; n_avail jsonb; v_changed jsonb := '{}'::jsonb; v_old jsonb; v_new jsonb;
BEGIN
  IF p_settings IS NULL OR jsonb_typeof(p_settings) <> 'object' THEN
    PERFORM public.issue_4820_bad('settings', 'Send the settings as an object.');
  END IF;
  FOR v_k IN SELECT jsonb_object_keys(p_settings) LOOP
    IF NOT v_k = ANY (v_allowed) THEN
      PERFORM public.issue_4820_bad(v_k, format('%s is not a setting that can be changed here.', v_k));
    END IF;
  END LOOP;
  SELECT * INTO s FROM public.booking_scheduler_profiles x WHERE x.key = p_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That scheduler does not exist.' USING ERRCODE = 'P0002'; END IF;
  IF s.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'changed_since: Someone else changed this. Reload to see it.' USING ERRCODE = '40001';
  END IF;
  SELECT count(*) INTO v_teammates FROM public.booking_scheduler_teammates t WHERE t.scheduler_key = s.key;

  -- Start from what is saved; each key sent replaces its value.
  n_weekdays := s.availability->'weekdays';
  n_start := (s.availability->>'start_minute')::integer;
  n_end := (s.availability->>'end_minute')::integer;
  n_window := COALESCE(s.availability->'booker_window', 'null'::jsonb);
  n_notice := (s.availability->>'min_notice_minutes')::integer;
  n_lookahead := (s.availability->>'lookahead_days')::integer;
  n_open := (s.availability->>'max_open_days')::integer;
  n_cap := (s.availability->>'daily_cap_minutes')::integer;
  n_tz := s.time_zone; n_duration := s.duration_minutes; n_notify := s.notify_to; n_extra := s.notify_extra;
  n_enabled := s.enabled; n_concurrent := s.max_concurrent_calls;

  IF p_settings ? 'weekdays' THEN
    v := p_settings->'weekdays';
    IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) NOT BETWEEN 1 AND 7
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v) e WHERE public.issue_4820_int(e) IS NULL OR public.issue_4820_int(e) NOT BETWEEN 0 AND 6)
       OR (SELECT count(DISTINCT e) FROM jsonb_array_elements(v) e) <> jsonb_array_length(v) THEN
      PERFORM public.issue_4820_bad('weekdays', 'Choose at least one day.');
    END IF;
    n_weekdays := (SELECT jsonb_agg(public.issue_4820_int(e) ORDER BY public.issue_4820_int(e)) FROM jsonb_array_elements(v) e);
  END IF;
  IF p_settings ? 'time_zone' THEN
    n_tz := p_settings->>'time_zone';
    IF jsonb_typeof(p_settings->'time_zone') <> 'string' OR char_length(n_tz) NOT BETWEEN 1 AND 64
       OR NOT EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = n_tz) THEN
      PERFORM public.issue_4820_bad('time_zone', 'Choose a time zone from the list.');
    END IF;
  END IF;
  IF p_settings ? 'duration_minutes' THEN
    n_duration := public.issue_4820_int(p_settings->'duration_minutes');
    IF n_duration IS NULL OR n_duration NOT BETWEEN 10 AND 180 OR n_duration % 5 <> 0 THEN
      PERFORM public.issue_4820_bad('duration_minutes', 'Use a length from 10 to 180 minutes, in steps of 5.');
    END IF;
  END IF;
  IF p_settings ? 'start_minute' THEN
    n_start := public.issue_4820_int(p_settings->'start_minute');
    IF n_start IS NULL OR n_start NOT BETWEEN 0 AND 1439 THEN
      PERFORM public.issue_4820_bad('start_minute', 'Choose a start time.');
    END IF;
  END IF;
  IF p_settings ? 'end_minute' THEN
    n_end := public.issue_4820_int(p_settings->'end_minute');
    IF n_end IS NULL OR n_end NOT BETWEEN 1 AND 1440 THEN
      PERFORM public.issue_4820_bad('end_minute', 'Choose an end time.');
    END IF;
  END IF;
  IF n_end <= n_start OR n_end - n_start < n_duration THEN
    PERFORM public.issue_4820_bad('end_minute', format('End after the start, with room for one %s-minute call.', n_duration));
  END IF;
  IF p_settings ? 'booker_window' THEN
    v := p_settings->'booker_window';
    IF v IS NULL OR jsonb_typeof(v) = 'null' THEN
      n_window := 'null'::jsonb;
    ELSIF jsonb_typeof(v) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(v) k WHERE k NOT IN ('start_minute', 'end_minute')) > 0
       OR public.issue_4820_int(v->'start_minute') IS NULL OR public.issue_4820_int(v->'end_minute') IS NULL
       OR public.issue_4820_int(v->'start_minute') < 0 OR public.issue_4820_int(v->'end_minute') > 1440
       OR public.issue_4820_int(v->'start_minute') >= public.issue_4820_int(v->'end_minute') THEN
      PERFORM public.issue_4820_bad('booker_window', 'End after the start.');
    ELSE
      n_window := jsonb_build_object('start_minute', public.issue_4820_int(v->'start_minute'),
                                     'end_minute', public.issue_4820_int(v->'end_minute'));
    END IF;
  END IF;
  IF p_settings ? 'min_notice_minutes' THEN
    n_notice := public.issue_4820_int(p_settings->'min_notice_minutes');
    IF n_notice IS NULL OR n_notice NOT BETWEEN 0 AND 10080 THEN
      PERFORM public.issue_4820_bad('min_notice_minutes', 'Use 0 to 168 hours.');
    END IF;
  END IF;
  IF p_settings ? 'lookahead_days' THEN
    n_lookahead := public.issue_4820_int(p_settings->'lookahead_days');
    IF n_lookahead IS NULL OR n_lookahead NOT BETWEEN 1 AND 180 THEN
      PERFORM public.issue_4820_bad('lookahead_days', 'Use 1 to 180 days.');
    END IF;
  END IF;
  IF p_settings ? 'max_open_days' THEN
    n_open := public.issue_4820_int(p_settings->'max_open_days');
    IF n_open IS NULL OR n_open NOT BETWEEN 1 AND 120 THEN
      PERFORM public.issue_4820_bad('max_open_days', 'Use 1 to 120 days.');
    END IF;
  END IF;
  IF p_settings ? 'daily_cap_minutes' THEN
    v := p_settings->'daily_cap_minutes';
    IF v IS NULL OR jsonb_typeof(v) = 'null' THEN
      n_cap := NULL;
    ELSE
      n_cap := public.issue_4820_int(v);
      IF n_cap IS NULL OR n_cap NOT BETWEEN 10 AND 1440 THEN
        PERFORM public.issue_4820_bad('daily_cap_minutes', format('At least %s minutes, the length of one call.', n_duration));
      END IF;
    END IF;
  END IF;
  IF n_cap IS NOT NULL AND n_cap < n_duration THEN
    PERFORM public.issue_4820_bad(CASE WHEN p_settings ? 'duration_minutes' AND NOT p_settings ? 'daily_cap_minutes' THEN 'duration_minutes' ELSE 'daily_cap_minutes' END,
      CASE WHEN p_settings ? 'duration_minutes' AND NOT p_settings ? 'daily_cap_minutes'
           THEN 'This length doesn''t fit the daily cap. Shorten the call or raise the cap.'
           ELSE format('At least %s minutes, the length of one call.', n_duration) END);
  END IF;
  IF p_settings ? 'notify_to' THEN
    n_notify := lower(btrim(COALESCE(p_settings->>'notify_to', '')));
    IF jsonb_typeof(p_settings->'notify_to') <> 'string' OR char_length(n_notify) > 254
       OR n_notify !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
      PERFORM public.issue_4820_bad('notify_to', 'Check this email address.');
    END IF;
  END IF;
  IF p_settings ? 'notify_extra' THEN
    v := p_settings->'notify_extra';
    IF jsonb_typeof(v) <> 'array' OR EXISTS (SELECT 1 FROM jsonb_array_elements(v) e WHERE jsonb_typeof(e) <> 'string') THEN
      PERFORM public.issue_4820_bad('notify_extra', 'Check these email addresses.');
    END IF;
    n_extra := ARRAY(SELECT lower(btrim(e)) FROM jsonb_array_elements_text(v) WITH ORDINALITY AS a(e, n) ORDER BY n);
    IF cardinality(n_extra) > 5 THEN
      PERFORM public.issue_4820_bad('notify_extra', 'Up to 5 extra addresses.');
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(n_extra) e WHERE char_length(e) > 254 OR e !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') THEN
      PERFORM public.issue_4820_bad('notify_extra', 'Check this email address.');
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(n_extra) e WHERE e !~ '@usemingla\.com$') THEN
      PERFORM public.issue_4820_bad('notify_extra', 'Use a @usemingla.com address.');
    END IF;
    IF (SELECT count(DISTINCT e) FROM unnest(n_extra) e) <> cardinality(n_extra) OR n_notify = ANY (n_extra) THEN
      PERFORM public.issue_4820_bad('notify_extra', 'Already added.');
    END IF;
  END IF;
  IF p_settings ? 'enabled' THEN
    IF jsonb_typeof(p_settings->'enabled') <> 'boolean' THEN
      PERFORM public.issue_4820_bad('enabled', 'Turn bookings on or off.');
    END IF;
    n_enabled := (p_settings->>'enabled')::boolean;
  END IF;
  IF p_settings ? 'max_concurrent_calls' THEN
    n_concurrent := public.issue_4820_int(p_settings->'max_concurrent_calls');
    IF n_concurrent IS NULL OR n_concurrent NOT BETWEEN 1 AND 5 THEN
      PERFORM public.issue_4820_bad('max_concurrent_calls', 'Use a whole number from 1 to 5.');
    END IF;
    IF n_concurrent > 1 AND v_teammates = 0 THEN
      PERFORM public.issue_4820_bad('max_concurrent_calls', 'Add teammates to allow more than one.');
    END IF;
  END IF;

  n_avail := s.availability - 'booker_window' - 'daily_cap_minutes'
    || jsonb_build_object('weekdays', n_weekdays, 'start_minute', n_start, 'end_minute', n_end,
                          'min_notice_minutes', n_notice, 'lookahead_days', n_lookahead, 'max_open_days', n_open)
    || CASE WHEN jsonb_typeof(n_window) = 'object' THEN jsonb_build_object('booker_window', n_window) ELSE '{}'::jsonb END
    || CASE WHEN n_cap IS NOT NULL THEN jsonb_build_object('daily_cap_minutes', n_cap) ELSE '{}'::jsonb END;

  -- What changed, field by field, for the audit.
  v_old := jsonb_build_object('weekdays', s.availability->'weekdays', 'start_minute', s.availability->'start_minute',
    'end_minute', s.availability->'end_minute', 'booker_window', COALESCE(s.availability->'booker_window', 'null'::jsonb),
    'min_notice_minutes', s.availability->'min_notice_minutes', 'lookahead_days', s.availability->'lookahead_days',
    'max_open_days', s.availability->'max_open_days', 'daily_cap_minutes', COALESCE(s.availability->'daily_cap_minutes', 'null'::jsonb),
    'time_zone', s.time_zone, 'duration_minutes', s.duration_minutes, 'notify_to', s.notify_to,
    'notify_extra', to_jsonb(s.notify_extra), 'enabled', s.enabled, 'max_concurrent_calls', s.max_concurrent_calls);
  v_new := jsonb_build_object('weekdays', n_weekdays, 'start_minute', n_start, 'end_minute', n_end,
    'booker_window', n_window, 'min_notice_minutes', n_notice, 'lookahead_days', n_lookahead, 'max_open_days', n_open,
    'daily_cap_minutes', COALESCE(to_jsonb(n_cap), 'null'::jsonb), 'time_zone', n_tz, 'duration_minutes', n_duration,
    'notify_to', n_notify, 'notify_extra', to_jsonb(n_extra), 'enabled', n_enabled, 'max_concurrent_calls', n_concurrent);
  SELECT COALESCE(jsonb_object_agg(k, jsonb_build_object('from', v_old->k, 'to', v_new->k)), '{}'::jsonb) INTO v_changed
    FROM jsonb_object_keys(v_new) k WHERE v_old->k IS DISTINCT FROM v_new->k;
  IF v_changed = '{}'::jsonb THEN
    RETURN public.issue_4820_scheduler_json(s.key);
  END IF;

  UPDATE public.booking_scheduler_profiles x
     SET availability = n_avail, time_zone = n_tz, duration_minutes = n_duration, notify_to = n_notify,
         notify_extra = n_extra, enabled = n_enabled, max_concurrent_calls = n_concurrent, updated_at = clock_timestamp()
   WHERE x.key = s.key;
  PERFORM public.crm_audit(COALESCE(v_actor, 'unknown'), 'scheduler_settings_update', 'booking_scheduler_profile', s.key,
                           jsonb_build_object('changed', v_changed));
  RETURN public.issue_4820_scheduler_json(s.key);
END $$;
REVOKE ALL ON FUNCTION public.admin_scheduler_settings_save(text, jsonb, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_scheduler_settings_save(text, jsonb, timestamptz) TO authenticated;
COMMENT ON FUNCTION public.admin_scheduler_settings_save(text, jsonb, timestamptz) IS
  'Issue #4820. Saves the settings sent (only the known keys; any other key is refused) on one scheduler. Every value is checked (22023, the field in DETAIL); p_expected_updated_at must be the saved updated_at (else 40001). Each change is audited as scheduler_settings_update with {changed: {field: {from, to}}}. Owners and admins only (42501). Returns the scheduler card.';

-- ---------------------------------------------------------------------------
-- 6. Teammates.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.admin_scheduler_teammate_add(p_key text, p_teammate_email text, p_calendar_id text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_actor text := public.issue_4820_guard();
  s public.booking_scheduler_profiles; v_email text; v_cal text;
BEGIN
  SELECT * INTO s FROM public.booking_scheduler_profiles x WHERE x.key = p_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That scheduler does not exist.' USING ERRCODE = 'P0002'; END IF;
  v_email := lower(btrim(COALESCE(p_teammate_email, '')));
  IF v_email = '' THEN PERFORM public.issue_4820_bad('teammate_email', 'Choose a teammate.'); END IF;
  IF NOT public.issue_4743_can_take_calls(v_email) THEN
    PERFORM public.issue_4820_bad('teammate_email', 'Only teammates who can take calls (the Leads area) can be added.');
  END IF;
  v_cal := btrim(COALESCE(p_calendar_id, ''));
  IF v_cal ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN v_cal := lower(v_cal); END IF;
  IF v_cal = '' THEN PERFORM public.issue_4820_bad('calendar_id', 'Add their calendar address.'); END IF;
  IF v_cal IN ('primary', 'environment-default') THEN
    PERFORM public.issue_4820_bad('calendar_id', 'The shared booking calendar is always read. Add their own calendar.');
  END IF;
  IF char_length(v_cal) NOT BETWEEN 3 AND 300 OR v_cal ~ '[[:space:][:cntrl:]]' THEN
    PERFORM public.issue_4820_bad('calendar_id', 'Check this calendar address.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.booking_scheduler_teammates t WHERE t.scheduler_key = s.key AND t.teammate_email = v_email) THEN
    PERFORM public.issue_4820_bad('teammate_email', format('Already taking %s calls.', s.name));
  END IF;
  IF EXISTS (SELECT 1 FROM public.booking_scheduler_teammates t WHERE t.scheduler_key = s.key AND t.calendar_id = v_cal) THEN
    PERFORM public.issue_4820_bad('calendar_id', 'That calendar is already on this scheduler.');
  END IF;
  IF (SELECT count(*) FROM public.booking_scheduler_teammates t WHERE t.scheduler_key = s.key) >= 10 THEN
    PERFORM public.issue_4820_bad('teammate_email', 'Up to 10 teammates. Remove one to add another.');
  END IF;
  INSERT INTO public.booking_scheduler_teammates (scheduler_key, teammate_email, calendar_id, added_by)
  VALUES (s.key, v_email, v_cal, auth.uid());
  PERFORM public.crm_audit(COALESCE(v_actor, 'unknown'), 'scheduler_teammate_add', 'booking_scheduler_profile', s.key,
                           jsonb_build_object('teammate_email', v_email, 'calendar_id', v_cal));
  RETURN public.issue_4820_scheduler_json(s.key);
END $$;
REVOKE ALL ON FUNCTION public.admin_scheduler_teammate_add(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_scheduler_teammate_add(text, text, text) TO authenticated;
COMMENT ON FUNCTION public.admin_scheduler_teammate_add(text, text, text) IS
  'Issue #4820. Adds a teammate who can take calls (issue_4743_can_take_calls) and the calendar read for them to one scheduler (at most 10; no duplicate teammate or calendar; never primary or environment-default). Audited as scheduler_teammate_add. Owners and admins only (42501). Returns the scheduler card.';

CREATE FUNCTION public.admin_scheduler_teammate_remove(p_key text, p_teammate_email text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_actor text := public.issue_4820_guard();
  s public.booking_scheduler_profiles; v_email text := lower(btrim(COALESCE(p_teammate_email, ''))); v_cal text;
BEGIN
  SELECT * INTO s FROM public.booking_scheduler_profiles x WHERE x.key = p_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That scheduler does not exist.' USING ERRCODE = 'P0002'; END IF;
  DELETE FROM public.booking_scheduler_teammates t WHERE t.scheduler_key = s.key AND t.teammate_email = v_email
  RETURNING t.calendar_id INTO v_cal;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That teammate is not on this scheduler.' USING ERRCODE = 'P0002'; END IF;
  PERFORM public.crm_audit(COALESCE(v_actor, 'unknown'), 'scheduler_teammate_remove', 'booking_scheduler_profile', s.key,
                           jsonb_build_object('teammate_email', v_email, 'calendar_id', v_cal));
  -- With no teammates left, nobody is assigned at booking: one call at a time.
  IF s.max_concurrent_calls > 1 AND NOT EXISTS (SELECT 1 FROM public.booking_scheduler_teammates t WHERE t.scheduler_key = s.key) THEN
    UPDATE public.booking_scheduler_profiles x SET max_concurrent_calls = 1, updated_at = clock_timestamp() WHERE x.key = s.key;
    PERFORM public.crm_audit(COALESCE(v_actor, 'unknown'), 'scheduler_settings_update', 'booking_scheduler_profile', s.key,
      jsonb_build_object('changed', jsonb_build_object('max_concurrent_calls', jsonb_build_object('from', s.max_concurrent_calls, 'to', 1)),
                         'reason', 'last_teammate_removed'));
  END IF;
  RETURN public.issue_4820_scheduler_json(s.key);
END $$;
REVOKE ALL ON FUNCTION public.admin_scheduler_teammate_remove(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_scheduler_teammate_remove(text, text) TO authenticated;
COMMENT ON FUNCTION public.admin_scheduler_teammate_remove(text, text) IS
  'Issue #4820. Removes a teammate from one scheduler (calls already assigned to them stay theirs). Audited as scheduler_teammate_remove; the last removal also resets calls at the same time to 1, audited. Owners and admins only (42501). Returns the scheduler card.';

CREATE FUNCTION public.booking_scheduler_calendar_mark(p_key text, p_calendar_id text, p_readable boolean, p_error text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.booking_scheduler_teammates t
     SET readable = p_readable,
         last_error = CASE WHEN p_readable THEN NULL
                           WHEN p_error IN ('not_found', 'forbidden', 'error') THEN p_error ELSE 'error' END,
         last_checked_at = clock_timestamp()
   WHERE t.scheduler_key = p_key AND t.calendar_id = p_calendar_id;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.booking_scheduler_calendar_mark(text, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_scheduler_calendar_mark(text, text, boolean, text) TO service_role;
COMMENT ON FUNCTION public.booking_scheduler_calendar_mark(text, text, boolean, text) IS
  'Issue #4820. growth-tools-book records whether it could read a teammate''s calendar (machine status, not audited). Service role only.';

-- ---------------------------------------------------------------------------
-- 7. Counting and reserving a time.
-- ---------------------------------------------------------------------------
-- Mingla's own calls and live holds that overlap [p_from, p_to): every active
-- booking on a scheduler sharing p_calendar_id (same_calendar true) and every
-- assigned booking or teammate hold elsewhere (for the teammate check).
CREATE FUNCTION public.booking_overlap_counts(p_calendar_id text, p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_calendar_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '200 days' THEN
    RAISE EXCEPTION 'invalid_range' USING ERRCODE = '22023';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('start', r.s, 'end', r.e, 'teammate_email', r.t, 'event_id', r.ev,
                                        'same_calendar', r.same, 'hold', r.hold) ORDER BY r.s)
      FROM (
        SELECT k.call_at AS s,
               k.call_at + make_interval(mins => COALESCE(k.duration_minutes, p.duration_minutes)::integer) AS e,
               k.assigned_to AS t, k.calendar_event_id AS ev, p.calendar_id = p_calendar_id AS same, false AS hold
          FROM public.book_call_leads k JOIN public.booking_scheduler_profiles p ON p.key = k.scheduler_key
         WHERE k.status IN ('booked', 'moved')
           AND k.call_at < p_to AND k.call_at > p_from - interval '1 day'
           AND (p.calendar_id = p_calendar_id OR k.assigned_to IS NOT NULL)
        UNION ALL
        SELECT h.starts_at, h.ends_at, h.teammate_email, NULL, h.calendar_id = p_calendar_id, true
          FROM public.booking_slot_holds h
         WHERE h.created_at > clock_timestamp() - interval '10 minutes'
           AND h.starts_at < p_to AND h.ends_at > p_from
           AND (h.calendar_id = p_calendar_id OR h.teammate_email IS NOT NULL)
      ) r
     WHERE r.e > p_from), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.booking_overlap_counts(text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_overlap_counts(text, timestamptz, timestamptz) TO service_role;
COMMENT ON FUNCTION public.booking_overlap_counts(text, timestamptz, timestamptz) IS
  'Issue #4820. [{start, end, teammate_email, event_id, same_calendar, hold}] for active bookings and live holds overlapping the range: everything on the booking calendar, plus assigned calls and teammate holds elsewhere. At most 200 days. Service role only.';

CREATE FUNCTION public.booking_reserve_slot(p_scheduler_key text, p_start timestamptz, p_end timestamptz,
                                            p_candidates text[], p_hold_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s public.booking_scheduler_profiles; h public.booking_slot_holds;
  v_has_team boolean; v_effective integer; v_n integer; v_pick text;
BEGIN
  IF p_scheduler_key IS NULL OR p_start IS NULL OR p_end IS NULL OR p_end <= p_start OR p_hold_id IS NULL THEN
    RAISE EXCEPTION 'invalid_arguments' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.booking_scheduler_profiles x WHERE x.key = p_scheduler_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown_scheduler' USING ERRCODE = '22023'; END IF;
  -- One lock per booking calendar: every scheduler on it counts together.
  PERFORM pg_advisory_xact_lock(hashtext('issue_4820_reserve:' || s.calendar_id));
  DELETE FROM public.booking_slot_holds x WHERE x.created_at < clock_timestamp() - interval '1 hour';
  -- The same hold asked for twice (a retry) is already counted.
  SELECT * INTO h FROM public.booking_slot_holds x WHERE x.id = p_hold_id;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'repeat', true, 'teammate', h.teammate_email,
      'teammate_name', CASE WHEN h.teammate_email IS NULL THEN NULL ELSE public.ops_name(h.teammate_email) END);
  END IF;
  -- The settings are read here; the caller's are never trusted.
  v_has_team := EXISTS (SELECT 1 FROM public.booking_scheduler_teammates t WHERE t.scheduler_key = s.key);
  v_effective := CASE WHEN v_has_team THEN s.max_concurrent_calls ELSE 1 END;
  -- Each statement after the lock reads a fresh snapshot (read committed).
  SELECT (SELECT count(*) FROM public.book_call_leads k JOIN public.booking_scheduler_profiles p ON p.key = k.scheduler_key
           WHERE p.calendar_id = s.calendar_id AND k.status IN ('booked', 'moved')
             AND k.call_at < p_end
             AND k.call_at + make_interval(mins => COALESCE(k.duration_minutes, p.duration_minutes)::integer) > p_start)
       + (SELECT count(*) FROM public.booking_slot_holds x
           WHERE x.calendar_id = s.calendar_id AND x.created_at > clock_timestamp() - interval '10 minutes'
             AND x.starts_at < p_end AND x.ends_at > p_start)
    INTO v_n;
  IF v_n >= v_effective THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'full');
  END IF;
  IF v_has_team THEN
    SELECT t.teammate_email INTO v_pick
      FROM public.booking_scheduler_teammates t
     WHERE t.scheduler_key = s.key
       AND t.readable IS DISTINCT FROM false
       AND t.teammate_email = ANY (ARRAY(SELECT lower(btrim(c)) FROM unnest(COALESCE(p_candidates, '{}'::text[])) c))
       AND public.issue_4743_can_take_calls(t.teammate_email)
       AND NOT EXISTS (
         SELECT 1 FROM public.book_call_leads k JOIN public.booking_scheduler_profiles p ON p.key = k.scheduler_key
          WHERE k.assigned_to = t.teammate_email AND k.status IN ('booked', 'moved')
            AND k.call_at < p_end
            AND k.call_at + make_interval(mins => COALESCE(k.duration_minutes, p.duration_minutes)::integer) > p_start)
       AND NOT EXISTS (
         SELECT 1 FROM public.booking_slot_holds x
          WHERE x.teammate_email = t.teammate_email AND x.created_at > clock_timestamp() - interval '10 minutes'
            AND x.starts_at < p_end AND x.ends_at > p_start)
     ORDER BY (SELECT count(*) FROM public.book_call_leads k
                WHERE k.assigned_to = t.teammate_email AND k.assigned_at > now() - interval '14 days'
                  AND k.status <> 'cancelled'),
              (SELECT max(k.assigned_at) FROM public.book_call_leads k WHERE k.assigned_to = t.teammate_email) ASC NULLS FIRST,
              t.teammate_email
     LIMIT 1;
    IF v_pick IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'no_teammate');
    END IF;
  END IF;
  INSERT INTO public.booking_slot_holds (id, calendar_id, scheduler_key, teammate_email, starts_at, ends_at)
  VALUES (p_hold_id, s.calendar_id, s.key, v_pick, p_start, p_end);
  RETURN jsonb_build_object('ok', true, 'teammate', v_pick,
    'teammate_name', CASE WHEN v_pick IS NULL THEN NULL ELSE public.ops_name(v_pick) END);
END $$;
REVOKE ALL ON FUNCTION public.booking_reserve_slot(text, timestamptz, timestamptz, text[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_reserve_slot(text, timestamptz, timestamptz, text[], uuid) TO service_role;
COMMENT ON FUNCTION public.booking_reserve_slot(text, timestamptz, timestamptz, text[], uuid) IS
  'Issue #4820. Under one advisory lock per booking calendar: refuses ({ok:false}) when the active bookings and live holds overlapping the time reach the scheduler''s calls at the same time (1 without teammates); with teammates, picks the free candidate on this scheduler (readable, can take calls, no overlapping call or hold) with the fewest calls assigned in 14 days, then the oldest last assignment, then the address; writes a 10-minute hold. Service role only.';

CREATE FUNCTION public.booking_slot_release(p_hold_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH d AS (DELETE FROM public.booking_slot_holds h WHERE h.id = p_hold_id RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM d)
$$;
REVOKE ALL ON FUNCTION public.booking_slot_release(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_slot_release(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 8. The after-form scheduler carries the new settings and teammates.
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.issue_4820_settings_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_old_count integer;
BEGIN
  v_old_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_old_count <> 1 THEN
    RAISE EXCEPTION 'issue_4820 patch precondition failed for %: old %', p_sig, v_old_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

SELECT pg_temp.issue_4820_settings_patch(
  'public.booking_handoff_claim(text, text)'::regprocedure,
  $old$'availability',s.availability),$old$,
  $new$'availability',s.availability,
      -- #4820: the "new call" extra recipients, calls at the same time and the
      -- teammates (service role only; never sent to a browser).
      'notify_extra',s.notify_extra,'max_concurrent_calls',s.max_concurrent_calls,
      'teammates',(SELECT COALESCE(jsonb_agg(jsonb_build_object('teammate_email',t.teammate_email,
                     'calendar_id',t.calendar_id,'readable',t.readable) ORDER BY t.added_at, t.teammate_email), '[]'::jsonb)
                     FROM public.booking_scheduler_teammates t WHERE t.scheduler_key = s.key)),$new$
);

DO $check$
BEGIN
  IF position('''teammates''' IN pg_get_functiondef('public.booking_handoff_claim(text, text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'issue_4820: booking_handoff_claim does not carry teammates after the patch';
  END IF;
END;
$check$;
REVOKE ALL ON FUNCTION public.booking_handoff_claim(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_handoff_claim(text, text) TO service_role;

COMMIT;
