-- #4894: Mingla staff stay in a brand's Guest chat as hidden members, and a
-- chat name is never an email address or a handle.
--
-- Seth's decisions (14 Dec 2026, on the issue):
--   * Mingla staff stay in Guest chats (support can still read and moderate),
--     but they are never returned, counted, offered as mentions or shown to
--     hosts or guests.
--   * A brand's own team (not Mingla) keeps showing ("Your team" on Host,
--     "HOST" on Explorer).
--   * The host-only brand team chat is unchanged (#4579's "Mingla Team" name).
--   * A staff post for the brand reads "As {brand}" only.
--
-- What this file does (Guest chats only, linked_entity_type = 'brand_guests'):
--   1. issue_4894_is_hidden_staff(brand, user): the one owner of "this member
--      is hidden Mingla staff". It reuses issue_4579_is_mingla_team_member
--      (an automatic Mingla admin membership, which only active admins get).
--   2. issue_4894_chat_display_name(user, fallback): the one chat name
--      builder. Refuses a value with "@", or equal to the email, the email's
--      first part or the username in any letter case; falls back to the given
--      word ("Guest" or "A teammate").
--   3. issue_4459_list_brand_guest_members: staff are not in members or total;
--      names come from the builder.
--   4. issue_4459_list_my_brand_guest_chats: member_count leaves staff out.
--   5. issue_4459_rls_roster_row: a staff row is readable only by staff (and
--      by that person); hosts and guests never read it, so it is never a
--      mention candidate on Explorer.
--   6. issue_4579_brand_guest_post_authors: a staff post returns no author id
--      and no name (the Host app shows "As {brand}" only); other names come
--      from the builder.
--
-- Membership itself is unchanged: staff stay participants, the team mirror
-- trigger still adds them, and every definer function keeps treating them as
-- the brand team.
--
-- INVARIANT issue-4894-guest-chat-staff-hidden: in a brand_guests chat a member for whom issue_4894_is_hidden_staff is true is never returned or counted by issue_4459_list_brand_guest_members or issue_4459_list_my_brand_guest_chats, is readable through conversation_participants only by themselves and other hidden staff, and is never named by issue_4579_brand_guest_post_authors; every chat name in those readers comes from issue_4894_chat_display_name. Enforced by issue_4894_guest_chat_staff_hidden.implementor.pg17.test.sql.

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Drift guard: each body replaced below must still be the one in the repo
--    (md5 of prosrc), or already be this file's own body (a local re-run).
-- ---------------------------------------------------------------------------
DO $drift_guard$
DECLARE r record; v_src text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.issue_4459_list_brand_guest_members(uuid)', '8559d43acdfca86d9c211a37b39fcc22'),
      ('public.issue_4459_list_my_brand_guest_chats()', 'e09e1e0c8d1f35c99a76d39f02cfc60a'),
      ('public.issue_4459_rls_roster_row(uuid,uuid)', '7bffa9e33c91a911a42b901dc4ff616a'),
      ('public.issue_4579_brand_guest_post_authors(uuid,uuid[])', 'e3af21ef118a4b50eb0cd942502d91ba')
    ) AS v(sig, expected_md5)
  LOOP
    SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_src IS NULL THEN
      RAISE EXCEPTION 'issue #4894 drift: % is missing', r.sig;
    END IF;
    IF md5(v_src) IS DISTINCT FROM r.expected_md5 AND position('issue_4894_' IN v_src) = 0 THEN
      RAISE EXCEPTION 'issue #4894 drift: % no longer matches its repository definition', r.sig;
    END IF;
  END LOOP;
  IF to_regprocedure('public.issue_4579_is_mingla_team_member(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'issue #4894 drift: issue_4579_is_mingla_team_member(uuid,uuid) is missing';
  END IF;
END;
$drift_guard$;

-- ---------------------------------------------------------------------------
-- 1. The one owner: is this member hidden Mingla staff on this brand?
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4894_is_hidden_staff(p_brand_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(public.issue_4579_is_mingla_team_member(p_brand_id, p_user_id), false);
$function$;
REVOKE ALL ON FUNCTION public.issue_4894_is_hidden_staff(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4894_is_hidden_staff(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The one chat name builder.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4894_chat_display_name(p_user_id uuid, p_fallback text)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_display text;
  v_full text;
  v_email text;
  v_local text;
  v_user text;
  v_candidate text;
BEGIN
  SELECT btrim(p.display_name),
         btrim(concat_ws(' ', btrim(p.first_name), btrim(p.last_name))),
         lower(btrim(COALESCE(u.email::text, p.email))),
         lower(btrim(p.username))
    INTO v_display, v_full, v_email, v_user
    FROM public.profiles p
    LEFT JOIN auth.users u ON u.id = p.id
   WHERE p.id = p_user_id;
  v_local := NULLIF(split_part(COALESCE(v_email, ''), '@', 1), '');

  FOREACH v_candidate IN ARRAY ARRAY[v_display, v_full] LOOP
    IF v_candidate IS NOT NULL AND v_candidate <> ''
       AND char_length(v_candidate) <= 60
       AND v_candidate !~ '[[:cntrl:]]'
       AND position('@' IN v_candidate) = 0
       AND lower(v_candidate) IS DISTINCT FROM v_email
       AND lower(v_candidate) IS DISTINCT FROM v_local
       AND lower(v_candidate) IS DISTINCT FROM v_user
       -- A one-word handle that differs from the email's first part only by
       -- punctuation ("bbiola.50" for bbiola50@...) is a handle too.
       AND NOT (v_local IS NOT NULL AND position(' ' IN v_candidate) = 0
                AND regexp_replace(lower(v_candidate), '[^a-z0-9]', '', 'g')
                    = regexp_replace(v_local, '[^a-z0-9]', '', 'g'))
    THEN
      RETURN v_candidate;
    END IF;
  END LOOP;
  RETURN p_fallback;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4894_chat_display_name(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4894_chat_display_name(uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The member sheet (Host settings sheet, Explorer info sheet and header).
--    Latest: 20280805004459. Changes: hidden staff are left out of the roster
--    and the total; names come from the builder.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4459_list_brand_guest_members(p_conversation_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_brand_id uuid;
  v_team boolean;
  v_members jsonb;
  v_total integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;
  SELECT c.brand_id INTO v_brand_id FROM public.conversations c
   WHERE c.id = p_conversation_id AND c.linked_entity_type = 'brand_guests';
  IF v_brand_id IS NULL OR NOT public.is_conversation_participant(p_conversation_id, v_uid) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  v_team := public.issue_4459_is_brand_team(v_brand_id, v_uid);
  -- #4894: Mingla staff are hidden members, never counted.
  SELECT count(*)::integer INTO v_total FROM public.conversation_participants cp
   WHERE cp.conversation_id = p_conversation_id
     AND NOT public.issue_4894_is_hidden_staff(v_brand_id, cp.user_id);

  WITH roster AS (
    SELECT cp.user_id, cp.joined_at,
      public.issue_4459_is_brand_team(v_brand_id, cp.user_id) AS is_team,
      (EXISTS (
         SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
          WHERE e.brand_id = v_brand_id AND o.buyer_user_id = cp.user_id
            AND o.payment_status IN ('paid', 'partial_refund') AND o.show_me_as_going IS TRUE)
       OR EXISTS (
         SELECT 1 FROM public.event_rsvps r JOIN public.events e ON e.id = r.event_id
          WHERE e.brand_id = v_brand_id AND r.user_id = cp.user_id
            AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
            AND r.show_me_as_going IS TRUE)) AS shown_as_going
      FROM public.conversation_participants cp
     WHERE cp.conversation_id = p_conversation_id
       AND NOT public.issue_4894_is_hidden_staff(v_brand_id, cp.user_id)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'userId', r.user_id,
           'displayName', public.issue_4894_chat_display_name(
                            r.user_id, CASE WHEN r.is_team THEN 'A teammate' ELSE 'Guest' END),
           'avatarUrl', p.avatar_url,
           'isTeam', r.is_team,
           'shownAsGoing', r.shown_as_going,
           'joinedAt', r.joined_at)
         ORDER BY r.is_team DESC, r.joined_at, r.user_id), '[]'::jsonb)
    INTO v_members
    FROM roster r LEFT JOIN public.profiles p ON p.id = r.user_id
   WHERE v_team OR r.is_team OR r.shown_as_going OR r.user_id = v_uid;

  RETURN jsonb_build_object('total', v_total, 'isTeam', v_team, 'members', v_members);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4459_list_brand_guest_members(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4459_list_brand_guest_members(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. The Host app's Guest chat list. Latest: 20280805004459. Change: the
--    member count leaves hidden staff out.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4459_list_my_brand_guest_chats()
RETURNS TABLE(conversation_id uuid, brand_id uuid, brand_name text, brand_logo_url text,
              is_broadcast_only boolean, member_count integer, last_message_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT c.id, b.id, b.name, b.profile_photo_url, c.is_broadcast_only,
    (SELECT count(*)::integer FROM public.conversation_participants cp
      WHERE cp.conversation_id = c.id
        AND NOT public.issue_4894_is_hidden_staff(c.brand_id, cp.user_id)),
    c.last_message_at
    FROM public.conversations c
    JOIN public.brands b ON b.id = c.brand_id AND b.deleted_at IS NULL
   WHERE c.linked_entity_type = 'brand_guests' AND c.is_enabled IS TRUE
     AND public.issue_4459_is_brand_team(c.brand_id, auth.uid())
   ORDER BY c.last_message_at DESC NULLS LAST, b.name;
$function$;
REVOKE ALL ON FUNCTION public.issue_4459_list_my_brand_guest_chats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4459_list_my_brand_guest_chats() TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Roster rows a member of the Guest chat may read (the restrictive policy
--    conversation_participants_brand_guests_roster). Latest: 20280805004459.
--    Before: your own row, every team row, and (for the team) everyone.
--    Now: a hidden staff row is readable only by that person and by other
--    hidden staff; everything else is as before.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4459_rls_roster_row(p_conversation_id uuid, p_row_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT p_row_user = auth.uid()
      OR (public.issue_4459_rls_my_guest_chat(p_conversation_id)
          AND (
            -- issue_4894_: staff read the whole roster (support).
            public.issue_4894_is_hidden_staff(
              (SELECT c.brand_id FROM public.conversations c WHERE c.id = p_conversation_id), auth.uid())
            OR (NOT public.issue_4894_is_hidden_staff(
                  (SELECT c.brand_id FROM public.conversations c WHERE c.id = p_conversation_id), p_row_user)
                AND (public.issue_4459_is_brand_guest_team(p_conversation_id, auth.uid())
                     OR public.issue_4459_is_brand_guest_team(p_conversation_id, p_row_user)))));
$function$;
REVOKE ALL ON FUNCTION public.issue_4459_rls_roster_row(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4459_rls_roster_row(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Who wrote a brand post (the team's view). Latest: 20281202024579.
--    Changes: a staff post returns no author id and no name, so the Host app
--    shows "As {brand}" only; every other name comes from the builder.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4579_brand_guest_post_authors(p_conversation_id uuid, p_message_ids uuid[])
RETURNS TABLE(message_id uuid, author_id uuid, author_name text, is_mingla_team boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_brand_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.issue_4459_rls_i_run_guest_chat(p_conversation_id) THEN
    RAISE EXCEPTION 'conversation_unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT c.brand_id INTO v_brand_id FROM public.conversations c WHERE c.id = p_conversation_id;
  RETURN QUERY
  SELECT a.message_id,
         CASE WHEN s.hidden THEN NULL::uuid ELSE a.author_id END,
         CASE WHEN s.hidden THEN NULL::text
              ELSE public.issue_4894_chat_display_name(a.author_id, 'A teammate') END,
         s.hidden
    FROM public.brand_guest_post_authors a
    CROSS JOIN LATERAL (
      SELECT public.issue_4894_is_hidden_staff(v_brand_id, a.author_id) AS hidden
    ) s
   WHERE a.conversation_id = p_conversation_id
     AND a.message_id = ANY (coalesce(p_message_ids, ARRAY[]::uuid[]))
     AND a.author_id IS NOT NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4579_brand_guest_post_authors(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4579_brand_guest_post_authors(uuid, uuid[]) TO authenticated;

COMMIT;
