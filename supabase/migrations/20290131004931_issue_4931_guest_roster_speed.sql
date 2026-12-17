-- #4931: the Guest chat roster rule is the same rule, computed once per query.
--
-- Why: on 17 Dec 2026 one brand's Guest chat reached 683 members while its
-- event sold. The restrictive policy conversation_participants_brand_guests_roster
-- ran issue_4459_rls_my_guest_chat and issue_4459_rls_roster_row (and through it
-- up to six more definer functions) for EVERY member row, on every chat-list
-- read by every member. Reads timed out across the database (873 statement
-- timeouts in an hour) and the database restarted at 11:50 UTC.
--
-- What changes: only the policy's USING expression. The caller's facts (the
-- Guest chats I am in, the ones I run, the ones I read as hidden staff, and the
-- visible team in them) are uncorrelated scalar subqueries, so Postgres works
-- them out once per query (InitPlans); a row then costs array lookups. Only a
-- team member's read of a chat they run still checks each row, for hidden staff.
--
-- What does not change: who may read which row. Same rule as #4459 + #4894:
--   a row is readable when the conversation is not a Guest chat I am in, or it
--   is my own row, or I am hidden Mingla staff there, or the row is not hidden
--   staff and (I run the chat or the row is the brand's accepted team).
-- issue_4894_is_hidden_staff stays the one owner of "hidden Mingla staff", and
-- no helper a client can call returns a hidden staff member.
-- issue_4459_rls_roster_row and issue_4459_rls_my_guest_chat are kept (other
-- readers and tests call them); the policy no longer does.
--
-- INVARIANT issue-4931-guest-roster-once-per-query: the restrictive policy conversation_participants_brand_guests_roster calls no per-row function except issue_4931_team_sees_guest_row inside the chats-I-run branch, returns exactly the rows the #4459/#4894 rule returns for every caller, and no client-callable issue_4931_ roster helper returns a hidden staff member. Enforced by issue_4931_guest_roster_speed.implementor.pg17.test.sql.

BEGIN;

-- Drift guard: the policy being replaced must still be #4459's (or this file's
-- own, on a local re-run).
DO $drift_guard$
DECLARE v_qual text;
BEGIN
  SELECT pg_get_expr(p.polqual, p.polrelid) INTO v_qual
    FROM pg_policy p
   WHERE p.polrelid = 'public.conversation_participants'::regclass
     AND p.polname = 'conversation_participants_brand_guests_roster';
  IF v_qual IS NULL THEN
    RAISE EXCEPTION 'issue #4931 drift: conversation_participants_brand_guests_roster is missing';
  END IF;
  IF position('issue_4459_rls_roster_row' IN v_qual) = 0 AND position('issue_4931_' IN v_qual) = 0 THEN
    RAISE EXCEPTION 'issue #4931 drift: conversation_participants_brand_guests_roster changed: %', v_qual;
  END IF;
END;
$drift_guard$;

-- The Guest chats the caller is in: the only rows the rule restricts.
CREATE OR REPLACE FUNCTION public.issue_4931_my_guest_chat_ids()
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(array_agg(c.id), '{}'::uuid[])
    FROM public.conversations c
    JOIN public.conversation_participants me
      ON me.conversation_id = c.id AND me.user_id = auth.uid()
   WHERE c.linked_entity_type = 'brand_guests';
$function$;

-- Of those, the chats where the caller is hidden Mingla staff (reads every row).
CREATE OR REPLACE FUNCTION public.issue_4931_guest_chats_staff_read()
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(array_agg(c.id), '{}'::uuid[])
    FROM public.conversations c
   WHERE c.id = ANY (public.issue_4931_my_guest_chat_ids())
     AND public.issue_4894_is_hidden_staff(c.brand_id, auth.uid());
$function$;

-- Of those, the chats the caller runs (accepted, active brand team).
CREATE OR REPLACE FUNCTION public.issue_4931_guest_chats_i_run()
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(array_agg(c.id), '{}'::uuid[])
    FROM public.conversations c
   WHERE c.id = ANY (public.issue_4931_my_guest_chat_ids())
     AND public.issue_4459_is_brand_guest_team(c.id, auth.uid());
$function$;

-- conversation_id || user_id of the brand team every member of those chats
-- reads (accepted, active, not hidden staff).
CREATE OR REPLACE FUNCTION public.issue_4931_guest_chat_visible_team_keys()
RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(array_agg(DISTINCT c.id::text || m.user_id::text), '{}'::text[])
    FROM public.conversations c
    JOIN public.brand_team_members m ON m.brand_id = c.brand_id
   WHERE c.id = ANY (public.issue_4931_my_guest_chat_ids())
     AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
     AND NOT public.issue_4894_is_hidden_staff(c.brand_id, m.user_id);
$function$;

-- Per row, for a team member's read of a chat they run: the row is not hidden
-- staff. Answers false to anyone who does not run the chat, so it is no oracle.
CREATE OR REPLACE FUNCTION public.issue_4931_team_sees_guest_row(p_conversation_id uuid, p_row_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.conversations c
     WHERE c.id = p_conversation_id AND c.linked_entity_type = 'brand_guests'
       AND public.issue_4459_is_brand_guest_team(c.id, auth.uid())
       AND NOT public.issue_4894_is_hidden_staff(c.brand_id, p_row_user));
$function$;

REVOKE ALL ON FUNCTION public.issue_4931_my_guest_chat_ids() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.issue_4931_guest_chats_staff_read() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.issue_4931_guest_chats_i_run() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.issue_4931_guest_chat_visible_team_keys() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.issue_4931_team_sees_guest_row(uuid, uuid) FROM PUBLIC, anon;
-- The policy runs as the reading role, so authenticated needs EXECUTE.
GRANT EXECUTE ON FUNCTION public.issue_4931_my_guest_chat_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_4931_guest_chats_staff_read() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_4931_guest_chats_i_run() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_4931_guest_chat_visible_team_keys() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_4931_team_sees_guest_row(uuid, uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS conversation_participants_brand_guests_roster ON public.conversation_participants;
CREATE POLICY conversation_participants_brand_guests_roster ON public.conversation_participants
  AS RESTRICTIVE FOR SELECT
  USING (
    conversation_id <> ALL ((SELECT public.issue_4931_my_guest_chat_ids())::uuid[])
    OR user_id = (SELECT auth.uid())
    OR conversation_id = ANY ((SELECT public.issue_4931_guest_chats_staff_read())::uuid[])
    OR (conversation_id::text || user_id::text)
         = ANY ((SELECT public.issue_4931_guest_chat_visible_team_keys())::text[])
    OR (conversation_id = ANY ((SELECT public.issue_4931_guest_chats_i_run())::uuid[])
        AND public.issue_4931_team_sees_guest_row(conversation_id, user_id))
  );

COMMIT;
