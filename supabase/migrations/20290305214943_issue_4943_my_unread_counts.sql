-- Issue #4943 (toward, chat list): unread counts per conversation for the signed-in person, read
-- from their own conversations only.
--
-- Before: app-mobile messagingService.getConversations (the Chats list, via chatListLoad) read
--   messages?select=conversation_id,message_reads()
--     &or=(sender_id.neq.<me>,sender_id.is.null)&deleted_at=is.null
--     &message_reads.user_id=eq.<me>&message_reads=is.null
-- with NO conversation filter, so the database walked the WHOLE messages table and ran the 7
-- permissive and 4 restrictive messages read policies (and the participants policies nested in
-- them) on every row, then counted per conversation on the phone. Its cost grew with every chat on
-- Mingla, not with the caller's chats.
--
-- public.my_unread_counts() returns (conversation_id, unread_count) for every conversation with at
-- least one unread message, with exactly the rule the old read applied:
--   unread  = sent by someone else or by the system (sender_id IS DISTINCT FROM me),
--             not deleted (deleted_at IS NULL), and no message_reads row of mine;
--   visible = what the messages read policies let me see, applied explicitly:
--     permissive (any one): I am a participant; issue_4111_enquiry_can_read;
--       issue_3720_brand_group_can_access; a brand-visible support ticket of a brand I am a member
--       of (issue_4382_is_brand_member); is_conversation_brand_team_member; a support conversation
--       when I am support staff or an active admin. Every one of these depends only on the
--       conversation (deleted_at is already required), so it is decided once per conversation.
--     restrictive (all): not at or before my cleared_at for that chat; not hidden for me; not
--       before my history_visible_from; and is_internal only for support staff or admins
--       (is_internal must be FALSE otherwise; NULL hides the row as the policy does).
--   The tables those policies read (participants, lifecycle, hidden-for, support tickets,
--   conversations) only ever need the caller's own rows or rows their own policy already shows
--   under the same condition, so nested row security adds nothing the explicit rules miss.
--
-- SECURITY DEFINER (not INVOKER) on purpose: under INVOKER every message row would still re-run the
-- 11 policies and the participants policies inside them, which is the cost being removed. The
-- function takes no arguments and reads only auth.uid(), so a caller can never ask about anyone
-- else; without a signed-in user it returns no rows.
--
-- Candidate conversations are a superset built from the caller's own rows (participant rows, brand
-- team rows, enquiries where they are the guest, plus every brand and support chat for support
-- staff / admins); the exact permissive helpers then decide each candidate, and messages are read
-- per conversation through idx_messages_conversation_created.

CREATE OR REPLACE FUNCTION public.my_unread_counts()
RETURNS TABLE (conversation_id uuid, unread_count bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_uid uuid := auth.uid();
  v_support_or_admin boolean;
  v_staffish boolean;
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  -- messages_support_staff_read and messages_support_internal_read_guard.
  v_support_or_admin := public.is_support_staff(v_uid) OR public.is_admin_user();
  -- Every staff / admin test any permissive path uses (brand group and enquiry use the
  -- case-insensitive admin match inside issue_4111_is_mingla_staff). Used only to widen the
  -- candidate set; the exact helpers still decide.
  v_staffish := v_support_or_admin OR public.issue_4111_is_mingla_staff(v_uid);

  RETURN QUERY
  WITH my_team_brands AS MATERIALIZED (
    SELECT DISTINCT m.brand_id
    FROM public.brand_team_members m
    WHERE m.user_id = v_uid
  ),
  candidates AS MATERIALIZED (
    SELECT cp.conversation_id AS id
    FROM public.conversation_participants cp
    WHERE cp.user_id = v_uid
    UNION
    SELECT be.conversation_id
    FROM public.brand_enquiries be
    WHERE be.guest_user_id = v_uid
       OR be.brand_id IN (SELECT brand_id FROM my_team_brands)
       OR (v_staffish AND be.reported_at IS NOT NULL AND be.report_dismissed_at IS NULL)
    UNION
    SELECT c.id
    FROM public.conversations c
    WHERE c.linked_entity_type = 'brand'
      AND (v_staffish OR c.brand_id IN (SELECT brand_id FROM my_team_brands))
    UNION
    SELECT st.conversation_id
    FROM public.support_tickets st
    WHERE st.visibility = 'brand'
      AND st.brand_id IN (SELECT brand_id FROM my_team_brands)
    UNION
    SELECT c.id
    FROM public.conversations c
    JOIN public.events e ON e.id = c.event_id
    WHERE c.linked_entity_type IN ('trip', 'event')
      AND e.brand_id IN (SELECT brand_id FROM my_team_brands)
    UNION
    SELECT c.id
    FROM public.conversations c
    WHERE v_support_or_admin
      AND c.linked_entity_type = 'support'
  ),
  visible AS MATERIALIZED (
    SELECT cand.id
    FROM candidates cand
    WHERE cand.id IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM public.conversation_participants cp
          WHERE cp.conversation_id = cand.id AND cp.user_id = v_uid
        )
        OR public.issue_4111_enquiry_can_read(cand.id, v_uid)
        OR public.issue_3720_brand_group_can_access(cand.id, v_uid)
        OR EXISTS (
          SELECT 1 FROM public.support_tickets ticket
          WHERE ticket.conversation_id = cand.id
            AND ticket.visibility = 'brand'
            AND public.issue_4382_is_brand_member(ticket.brand_id, v_uid)
        )
        OR public.is_conversation_brand_team_member(cand.id, v_uid)
        OR (
          v_support_or_admin
          AND EXISTS (
            SELECT 1 FROM public.conversations c
            WHERE c.id = cand.id AND c.linked_entity_type = 'support'
          )
        )
      )
  )
  SELECT m.conversation_id, count(*)::bigint
  FROM visible v
  JOIN public.messages m ON m.conversation_id = v.id
  WHERE m.deleted_at IS NULL
    AND m.sender_id IS DISTINCT FROM v_uid
    AND (m.is_internal IS FALSE OR v_support_or_admin)
    AND NOT EXISTS (
      SELECT 1 FROM public.message_reads r
      WHERE r.message_id = m.id AND r.user_id = v_uid
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.conversation_participant_lifecycle l
      WHERE l.conversation_id = m.conversation_id
        AND l.user_id = v_uid
        AND l.cleared_at IS NOT NULL
        AND m.created_at <= l.cleared_at
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.message_hidden_for h
      WHERE h.message_id = m.id AND h.user_id = v_uid
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.conversation_participants cp
      WHERE cp.conversation_id = m.conversation_id
        AND cp.user_id = v_uid
        AND cp.history_visible_from IS NOT NULL
        AND m.created_at < cp.history_visible_from
    )
  GROUP BY m.conversation_id;
END;
$$;

ALTER FUNCTION public.my_unread_counts() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.my_unread_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_unread_counts() TO authenticated;

COMMENT ON FUNCTION public.my_unread_counts() IS
  '#4943: per-conversation unread counts for auth.uid() only (sender not me, not deleted, no read '
  'row of mine), applying the messages read policies explicitly once per conversation instead of '
  'per message across the whole table. No arguments; zero rows without a signed-in user.';
