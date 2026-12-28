-- issue #4931: two faults in the notifications inbox.
--
-- 1. private.team_support_off_v1: support access ends with a place on the team. admin_team_set_member
--    calls it, and it runs once here. Everyone on the team keeps what they have.
-- 2. rsvp_asks_follow_v1: when a request to join an RSVP is answered, or the guest takes it back, the
--    alert that asked for it is settled for the whole team, as an answered request is in Explorer.
--    That update is the live message an open list was missing. When the guest takes the request up
--    again, the alert is put back as it was, unread if nobody had read it. A guest who was answered
--    and asks again gets a new alert, and only that one waits. An alert that arrives after its guests
--    were answered arrives settled.
--    The answer waits 2 seconds at most for all of this. What is left over, push_sweep_v1 (every
--    minute, already there) settles.
--
-- Nothing here reads or writes a payment.
-- Undo: restore admin_team_set_member from 20280712004452, take the marked line out of
-- inbox_still_open_v1 (asked_again_at) and push_sweep_v1 (rsvp_asks_late_v1), then drop the four
-- triggers named rsvp_asks_* and notifications_rsvp_ask_arrives, the seven new functions, the table
-- private.rsvp_asks_late, the column event_rsvps.asked_again_at and the index.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ── 1. Support access ends with a place on the team ─────────────────────────
CREATE FUNCTION private.team_support_off_v1(p_user uuid, p_by uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.support_staff s SET enabled = false, available = false, updated_at = now()
   WHERE s.user_id = p_user AND (s.enabled OR s.available)
     AND NOT COALESCE(public.issue_3720_active_team_member(p_user), false);
  IF NOT FOUND THEN RETURN false; END IF;
  -- As the "remove" button in Admin records it (issue_3988_remove_orphan_staff).
  INSERT INTO public.support_audit_log (actor_user_id, action, ticket_id, metadata)
  VALUES (p_by, 'staff_revoked', NULL, jsonb_build_object('user_id', p_user, 'reason', 'not_on_team'));
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION private.team_support_off_v1(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- As in 20280712004452, and support access ends with the place on the team.
CREATE OR REPLACE FUNCTION public.admin_team_set_member(p_email text, p_role text, p_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor         text;
  v_email         text;
  v_prev_role     text;
  v_prev_status   text;
  v_prev_accepted timestamptz;
  v_accepted      timestamptz;
  v_action        text;
  v_previous      jsonb;
BEGIN
  -- Gate FIRST. #4255 (D4): the owner, admins and partners (team_manage) may
  -- add people, change a role or remove access. Never the owner, never themselves.
  IF NOT COALESCE(public.admin_team_can('team_manage'), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  v_email := lower(btrim(COALESCE(p_email, '')));
  IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'invalid_email' USING ERRCODE = '22023';
  END IF;
  IF p_role IS NULL OR p_role NOT IN ('admin','growth','partner','website') THEN
    RAISE EXCEPTION 'invalid_role' USING ERRCODE = '22023';       -- 'owner' can never be assigned
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('invited','active','revoked') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023';
  END IF;

  SELECT lower(btrim(u.email)) INTO v_actor FROM auth.users u WHERE u.id = auth.uid();
  IF v_email = v_actor THEN
    RAISE EXCEPTION 'cannot_change_self' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('admin_team:' || v_email, 0));

  IF EXISTS (SELECT 1 FROM public.admin_users au
             WHERE lower(btrim(au.email)) = v_email AND au.role = 'owner') THEN
    RAISE EXCEPTION 'cannot_change_owner' USING ERRCODE = '42501';
  END IF;

  -- Current membership: the non-revoked row wins.
  SELECT x.r, x.s, x.aa INTO v_prev_role, v_prev_status, v_prev_accepted
  FROM (
    SELECT CASE WHEN au.role = 'partner' THEN 'partner' ELSE 'admin' END AS r,
           au.status AS s, au.accepted_at AS aa, au.created_at AS ca
    FROM public.admin_users au WHERE lower(btrim(au.email)) = v_email
    UNION ALL
    SELECT m.role, m.status, m.accepted_at, m.created_at
    FROM public.admin_team_members m WHERE m.email = v_email
  ) x
  ORDER BY (x.s <> 'revoked') DESC, x.aa DESC NULLS LAST, x.ca DESC
  LIMIT 1;

  v_previous := CASE WHEN v_prev_status IS NULL THEN NULL
                     ELSE jsonb_build_object('role', v_prev_role, 'status', v_prev_status) END;

  -- Removing someone who has no access: nothing to do.
  IF p_status = 'revoked' AND (v_prev_status IS NULL OR v_prev_status = 'revoked') THEN
    IF v_prev_status IS NULL THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object('email', v_email, 'role', v_prev_role, 'status', 'revoked',
                              'changed', false, 'previous', v_previous);
  END IF;

  -- A repeated request changes nothing.
  IF p_status <> 'revoked' AND v_prev_role = p_role AND v_prev_status = p_status THEN
    RETURN jsonb_build_object('email', v_email, 'role', p_role, 'status', p_status,
                              'changed', false, 'previous', v_previous);
  END IF;

  -- 'active' may only RESTORE someone who activated themselves before. The owner can
  -- never activate a mailbox whose holder has not signed in.
  IF p_status = 'active' AND v_prev_accepted IS NULL THEN
    RAISE EXCEPTION 'never_activated' USING ERRCODE = '22023';
  END IF;

  -- Any change to a person's membership ends their outstanding invitation.
  DELETE FROM public.admin_team_invites i WHERE i.email = v_email;

  v_accepted := CASE WHEN p_status = 'invited' THEN NULL ELSE v_prev_accepted END;

  IF p_status = 'revoked' THEN
    UPDATE public.admin_users
       SET status = 'revoked'
     WHERE lower(btrim(email)) = v_email AND status <> 'revoked';
    UPDATE public.admin_team_members
       SET status = 'revoked', updated_at = now()
     WHERE email = v_email AND status <> 'revoked';
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('team_agent_key:' || v_email, 0));
    UPDATE public.team_agent_keys
       SET revoked_at = now(), revoked_by = v_actor, revoke_reason = 'access_removed'
     WHERE owner_email = v_email AND revoked_at IS NULL;
    UPDATE public.team_agent_setup_codes
       SET voided_at = now()
     WHERE owner_email = v_email AND consumed_at IS NULL AND voided_at IS NULL;
    v_action := 'team.remove';

  ELSIF p_role IN ('admin', 'partner') THEN
    -- Full admin seat (#4255: partner too): leave the non-admin table first
    -- (exclusivity guard), then admin_users.
    UPDATE public.admin_team_members
       SET status = 'revoked', updated_at = now()
     WHERE email = v_email AND status <> 'revoked';
    UPDATE public.admin_users
       SET role = p_role, status = p_status, accepted_at = v_accepted,
           invited_by = CASE WHEN p_status = 'invited' THEN v_actor ELSE invited_by END
     WHERE lower(btrim(email)) = v_email;
    IF NOT FOUND THEN
      INSERT INTO public.admin_users (email, role, status, invited_by, accepted_at)
      VALUES (v_email, p_role, p_status, v_actor, v_accepted);
    END IF;

  ELSE
    -- growth and (#4452) website: leave admin_users first (revoke, never
    -- delete: other records point at admin_users rows), then the team table.
    UPDATE public.admin_users
       SET status = 'revoked'
     WHERE lower(btrim(email)) = v_email AND status <> 'revoked';
    UPDATE public.admin_team_members
       SET role = p_role, status = p_status, accepted_at = v_accepted, updated_at = now(),
           invited_by = CASE WHEN p_status = 'invited' THEN v_actor ELSE invited_by END
     WHERE email = v_email;
    IF NOT FOUND THEN
      INSERT INTO public.admin_team_members (email, role, status, invited_by, accepted_at)
      VALUES (v_email, p_role, p_status, v_actor, v_accepted);
    END IF;
  END IF;

  -- #4931: support access belongs to a place on the team, so it ends with it. Coming back does not
  -- bring it back: it is given again in Admin. A change of role keeps it.
  PERFORM private.team_support_off_v1(u.id, auth.uid())
     FROM auth.users u WHERE lower(btrim(u.email)) = v_email;

  IF v_action IS NULL THEN
    v_action := CASE
      WHEN v_prev_status IS NULL OR v_prev_status = 'revoked'
        THEN CASE WHEN p_status = 'invited' THEN 'team.invite' ELSE 'team.restore' END
      WHEN v_prev_role IS DISTINCT FROM p_role THEN 'team.role_change'
      ELSE 'team.status_change'
    END;
  END IF;

  INSERT INTO public.admin_audit_log (admin_email, action, target_type, target_id, metadata)
  VALUES (v_actor, v_action, 'team_member', v_email,
          jsonb_build_object('before', v_previous,
                             'after', jsonb_build_object('role', p_role, 'status', p_status)));

  RETURN jsonb_build_object(
    'email', v_email,
    'role', CASE WHEN p_status = 'revoked' THEN v_prev_role ELSE p_role END,
    'status', p_status, 'changed', true, 'previous', v_previous);
END;
$function$;

SELECT private.team_support_off_v1(s.user_id, NULL) FROM public.support_staff s WHERE s.enabled OR s.available;

-- ── 2. An answered RSVP request settles its alert ───────────────────────────
CREATE INDEX notifications_rsvp_ask_4931_idx ON public.notifications (brand_id, created_at)
  WHERE type = 'business.rsvp_approval_requested';

-- When a guest who had been answered asked again. That request has an alert of its own, so the older
-- alert no longer waits for them. Empty: they asked when the row was made.
ALTER TABLE public.event_rsvps ADD COLUMN asked_again_at timestamptz;

-- Events whose alerts could not be settled with the answer. push_sweep_v1 settles them within a minute.
-- No unique event: two answers at once would wait for each other here.
CREATE TABLE private.rsvp_asks_late (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL,
  made_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.rsvp_asks_late ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rsvp_asks_late FROM PUBLIC, anon, authenticated, service_role;

-- The oldest request of an event that still waits. An alert made since then waits with it.
CREATE FUNCTION private.rsvp_first_ask_v1(p_event uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT min(COALESCE(r.asked_again_at, r.created_at)) FROM public.event_rsvps r
   WHERE r.event_id = p_event AND r.approval_status = 'pending' AND r.rsvp_status = 'going'
$$;

-- Settles or puts back every alert of one event that says the wrong thing. It never queues for a lock:
-- it looks again until p_wait ms have passed. Gives back what is left of them; null when alerts are left.
-- One event at a time: two people answering the last two guests together would each still see the
-- other's guest waiting.
-- `settled` keeps the line the row had while it waited ("Waiting for your approval"), and
-- `settledUnread` that nobody had read it, so a row that comes back is as it was.
CREATE FUNCTION private.rsvp_asks_settle_v1(p_event uuid, p_wait integer) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '500ms' AS $$
DECLARE
  v_until timestamptz := clock_timestamp() + p_wait * interval '1 millisecond';
  v_brand uuid;
  v_mine boolean := false;
  v_first timestamptz;
  v_wrong uuid[];
BEGIN
  SELECT e.brand_id INTO v_brand FROM public.events e WHERE e.id = p_event;
  IF v_brand IS NULL THEN RETURN p_wait; END IF;
  LOOP
    v_mine := v_mine OR pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('rsvp_asks:' || p_event, 0));
    IF v_mine THEN
      v_first := private.rsvp_first_ask_v1(p_event);
      SELECT array_agg(x.id) INTO v_wrong FROM public.notifications x
       WHERE x.type = 'business.rsvp_approval_requested' AND x.brand_id = v_brand
         AND COALESCE(x.data->>'eventId', x.data->>'event_id') = p_event::text
         AND COALESCE(v_first <= x.created_at, false) = (x.data ? 'settled');
      IF v_wrong IS NULL THEN RETURN GREATEST(0, extract(epoch FROM v_until - clock_timestamp()) * 1000)::integer; END IF;
      UPDATE public.notifications n
         SET read_at = CASE WHEN NOT n.data ? 'settled' THEN COALESCE(n.read_at, now())
                            WHEN NOT n.data ? 'settledUnread' THEN n.read_at END,
             is_read = CASE WHEN n.data ? 'settledUnread' THEN false WHEN n.data ? 'settled' THEN n.is_read ELSE true END,
             short_line = CASE WHEN n.data ? 'settled' THEN NULLIF(n.data->>'settled', '') END,
             data = CASE WHEN n.data ? 'settled' THEN n.data - 'settled' - 'settledUnread'
                         ELSE n.data || jsonb_build_object('settled', COALESCE(n.short_line, ''))
                              || CASE WHEN n.read_at IS NULL AND n.is_read IS NOT TRUE THEN '{"settledUnread": true}'::jsonb ELSE '{}'::jsonb END END
       WHERE n.id IN (SELECT x.id FROM public.notifications x WHERE x.id = ANY (v_wrong) FOR UPDATE SKIP LOCKED)
         AND COALESCE(v_first <= n.created_at, false) = (n.data ? 'settled');
      CONTINUE WHEN FOUND;
    END IF;
    IF clock_timestamp() >= v_until THEN RETURN NULL; END IF;
    PERFORM pg_catalog.pg_sleep(0.025);
  END LOOP;
END;
$$;

-- With each change of a guest: when they ask again, and that the event's alerts are to be looked at.
CREATE FUNCTION public.rsvp_asks_note_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_todo text := COALESCE(current_setting('mingla.rsvp_asks_todo', true), '');
BEGIN
  IF TG_OP = 'INSERT' THEN NEW.asked_again_at := NULL; RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    -- Only ever set here: a guest can write their own row.
    NEW.asked_again_at := CASE WHEN NEW.approval_status = 'pending' AND OLD.approval_status <> 'pending'
                               THEN clock_timestamp() ELSE OLD.asked_again_at END;
  END IF;
  IF strpos(v_todo, OLD.event_id::text) = 0 THEN
    PERFORM set_config('mingla.rsvp_asks_todo', v_todo || OLD.event_id || ' ', true);
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

-- Runs at commit, so everything the same change answered is seen at once, and once per event however
-- many guests it answered. Everything one change waits for, over all its events, is 2 seconds at most.
CREATE FUNCTION public.rsvp_asks_follow_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_todo text := COALESCE(current_setting('mingla.rsvp_asks_todo', true), '');
  v_left integer := COALESCE(NULLIF(current_setting('mingla.rsvp_asks_wait', true), ''), '2000')::integer;
BEGIN
  IF strpos(v_todo, OLD.event_id::text) = 0 THEN RETURN NULL; END IF;
  PERFORM set_config('mingla.rsvp_asks_todo', replace(v_todo, OLD.event_id || ' ', ''), true);
  BEGIN
    v_left := private.rsvp_asks_settle_v1(OLD.event_id, v_left);
  EXCEPTION WHEN OTHERS THEN
    -- Never in the way of the answer itself.
    RAISE WARNING 'rsvp_asks_follow_v1 failed for event %: % (%)', OLD.event_id, SQLERRM, SQLSTATE;
    v_left := NULL;
  END;
  IF v_left IS NULL THEN INSERT INTO private.rsvp_asks_late (event_id) VALUES (OLD.event_id); END IF;
  PERFORM set_config('mingla.rsvp_asks_wait', COALESCE(v_left, 0)::text, true);
  RETURN NULL;
END;
$$;

CREATE TRIGGER rsvp_asks_note BEFORE INSERT OR UPDATE OR DELETE ON public.event_rsvps
  FOR EACH ROW EXECUTE FUNCTION public.rsvp_asks_note_v1();
CREATE CONSTRAINT TRIGGER rsvp_asks_follow_changed AFTER UPDATE OF approval_status, rsvp_status ON public.event_rsvps
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((OLD.approval_status = 'pending' AND OLD.rsvp_status = 'going')
        IS DISTINCT FROM (NEW.approval_status = 'pending' AND NEW.rsvp_status = 'going'))
  EXECUTE FUNCTION public.rsvp_asks_follow_v1();
CREATE CONSTRAINT TRIGGER rsvp_asks_follow_removed AFTER DELETE ON public.event_rsvps
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.approval_status = 'pending' AND OLD.rsvp_status = 'going')
  EXECUTE FUNCTION public.rsvp_asks_follow_v1();

-- An alert can wait in the queue while its guests are answered. It then arrives settled, and
-- inboxRow.ts sends no push for a row that arrives read. It is kept, not dropped: a guest who cancels
-- and asks again gets no new alert, so this row has to be there to come back.
CREATE FUNCTION public.rsvp_asks_arrive_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_text text := COALESCE(NEW.data->>'eventId', NEW.data->>'event_id');
  v_event uuid;
BEGIN
  IF v_text IS NULL OR NOT pg_input_is_valid(v_text, 'uuid') OR NEW.data ? 'settled' THEN RETURN NEW; END IF;
  SELECT e.id INTO v_event FROM public.events e WHERE e.id = v_text::uuid AND e.brand_id = NEW.brand_id;
  IF v_event IS NULL THEN RETURN NEW; END IF;
  BEGIN
    -- An answer being saved right now either is seen here or sees this row.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rsvp_asks:' || v_event, 0));
  EXCEPTION WHEN lock_not_available THEN
    INSERT INTO private.rsvp_asks_late (event_id) VALUES (v_event);
  END;
  IF COALESCE(private.rsvp_first_ask_v1(v_event) <= NEW.created_at, false) THEN RETURN NEW; END IF;
  NEW.data := NEW.data || jsonb_build_object('settled', COALESCE(NEW.short_line, ''), 'settledUnread', true);
  NEW.short_line := NULL;
  NEW.read_at := now();
  NEW.is_read := true;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notifications_rsvp_ask_arrives BEFORE INSERT ON public.notifications
  FOR EACH ROW WHEN (NEW.type = 'business.rsvp_approval_requested')
  EXECUTE FUNCTION public.rsvp_asks_arrive_v1();

CREATE FUNCTION private.rsvp_asks_late_v1() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v record;
BEGIN
  FOR v IN SELECT l.event_id, array_agg(l.id) AS ids FROM private.rsvp_asks_late l GROUP BY 1 ORDER BY min(l.id) LIMIT 200 LOOP
    BEGIN
      IF private.rsvp_asks_settle_v1(v.event_id, 0) IS NOT NULL THEN
        DELETE FROM private.rsvp_asks_late l WHERE l.id = ANY (v.ids);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'rsvp_asks_late_v1 failed for event %: % (%)', v.event_id, SQLERRM, SQLSTATE;
    END;
  END LOOP;
  DELETE FROM private.rsvp_asks_late l WHERE l.made_at < now() - interval '1 day';
END;
$$;
REVOKE ALL ON FUNCTION private.rsvp_first_ask_v1(uuid), private.rsvp_asks_settle_v1(uuid, integer), private.rsvp_asks_late_v1(),
  public.rsvp_asks_note_v1(), public.rsvp_asks_follow_v1(), public.rsvp_asks_arrive_v1() FROM PUBLIC, anon, authenticated, service_role;

-- Two functions change by a line each, from what is live.
DO $edit$
DECLARE v_def text;
BEGIN
  v_def := pg_get_functiondef('public.inbox_still_open_v1(uuid, text, uuid, text, jsonb, timestamptz, boolean)'::regprocedure);
  IF (length(v_def) - length(replace(v_def, 'AND r.created_at <= p_made)', ''))) <> length('AND r.created_at <= p_made)') THEN
    RAISE EXCEPTION 'issue_4931: inbox_still_open_v1 is not the one this was written for';
  END IF;
  EXECUTE replace(v_def, 'AND r.created_at <= p_made)', 'AND COALESCE(r.asked_again_at, r.created_at) <= p_made)');

  v_def := pg_get_functiondef('public.push_sweep_v1()'::regprocedure);
  IF (length(v_def) - length(replace(v_def, '  -- Nothing on our sender and nothing queued: one cheap read and out.', '')))
     <> length('  -- Nothing on our sender and nothing queued: one cheap read and out.') THEN
    RAISE EXCEPTION 'issue_4931: push_sweep_v1 is not the one this was written for';
  END IF;
  EXECUTE replace(v_def, '  -- Nothing on our sender and nothing queued: one cheap read and out.',
    '  -- RSVP alerts that could not be settled with the answer. It never waits and never raises.
  PERFORM private.rsvp_asks_late_v1();
  -- Nothing on our sender and nothing queued: one cheap read and out.');
END $edit$;
COMMIT;
-- MINGLA-INVARIANT: I-4931-SETTLE-NEVER-HOLDS-AN-ANSWER | issue #4931 | Settling RSVP alerts runs once per event in a change and waits 2 seconds at most in all. Events left over are in private.rsvp_asks_late, which push_sweep_v1 empties.
