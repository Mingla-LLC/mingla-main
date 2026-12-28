-- issue #4931: two faults in the notifications inbox.
--
-- 1. private.team_support_off_v1: support access ends with a place on the team. admin_team_set_member
--    calls it, and it runs once here. Everyone on the team keeps what they have.
-- 2. rsvp_asks_follow_v1: when a request to join an RSVP is answered, or the guest takes it back, the
--    alert that asked for it is settled for the whole team, as an answered request is in Explorer.
--    That update is the live message an open list was missing. inbox_still_open_v1 alone still says
--    whether an alert waits: when the guest asks again on the same RSVP, the alert is put back as it was.
--
-- Nothing here reads or writes a payment.
-- Undo: restore admin_team_set_member from 20280712004452, then drop the two triggers, the two new
-- functions and the index.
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

-- Runs at commit, so everything the same change answered is seen at once. One event at a time: two
-- people answering the last two guests together would each still see the other's guest waiting.
CREATE FUNCTION public.rsvp_asks_follow_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE v_brand uuid;
BEGIN
  SELECT e.brand_id INTO v_brand FROM public.events e WHERE e.id = OLD.event_id;
  IF v_brand IS NULL THEN RETURN NULL; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rsvp_asks:' || OLD.event_id, 0));
  -- `settled` keeps the line the row had while it waited ("Waiting for your approval").
  UPDATE public.notifications n
     SET read_at = CASE WHEN w.waits THEN n.read_at ELSE COALESCE(n.read_at, now()) END,
         short_line = CASE WHEN w.waits THEN NULLIF(n.data->>'settled', '') END,
         data = CASE WHEN w.waits THEN n.data - 'settled'
                     ELSE n.data || jsonb_build_object('settled', COALESCE(n.short_line, '')) END
    FROM (SELECT x.id, EXISTS (
                   SELECT 1 FROM public.event_rsvps r
                    WHERE r.event_id = OLD.event_id AND r.approval_status = 'pending' AND r.rsvp_status = 'going'
                      AND r.created_at <= x.created_at) AS waits
            FROM public.notifications x
           WHERE x.type = 'business.rsvp_approval_requested' AND x.brand_id = v_brand
             AND COALESCE(x.data->>'eventId', x.data->>'event_id') = OLD.event_id::text) w
   WHERE n.id = w.id AND w.waits = (n.data ? 'settled');
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Never in the way of the answer itself.
  RAISE WARNING 'rsvp_asks_follow_v1 failed for event %: % (%)', OLD.event_id, SQLERRM, SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.rsvp_asks_follow_v1() FROM PUBLIC, anon, authenticated, service_role;

CREATE CONSTRAINT TRIGGER rsvp_asks_follow_changed AFTER UPDATE OF approval_status, rsvp_status ON public.event_rsvps
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((OLD.approval_status = 'pending' AND OLD.rsvp_status = 'going')
        IS DISTINCT FROM (NEW.approval_status = 'pending' AND NEW.rsvp_status = 'going'))
  EXECUTE FUNCTION public.rsvp_asks_follow_v1();
CREATE CONSTRAINT TRIGGER rsvp_asks_follow_removed AFTER DELETE ON public.event_rsvps
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.approval_status = 'pending' AND OLD.rsvp_status = 'going')
  EXECUTE FUNCTION public.rsvp_asks_follow_v1();
COMMIT;
