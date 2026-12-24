-- Issue #4943 step B, slice B14: every channel the apps open can be private, so the project can
-- stop accepting public Realtime channels.
--
-- Before: most channels in Explorer, Host and Admin were public. Anyone holding the public app key
-- could join chat:<id>, presence:<id>, brand-group-live:<id> or admin-support-thread-<id> and
-- listen or send.
-- Now each channel is one of:
--   feed:<name>                    carries postgres_changes only. Any signed-in person may join; the
--                                  tables' own RLS decides which rows arrive. There is no INSERT
--                                  policy and no server sender, so nothing is ever broadcast on it.
--   chat:<conversation_id>         new_message between the people in a chat (receive and send).
--   brand-group-live:<conversation_id>  typing and read hints between those who can open the group.
--   support-room:<conversation_id> "Ray is viewing" between support staff.
--   typing:<conversation_id>       (B13) participants; now the brand's team may also listen to a
--                                  chat of one of its events, as it can already read that chat.
--
-- Additive: no table, trigger, publication or existing policy changes, so today's apps are
-- unaffected. It must be applied BEFORE an app or web build that opens these topics.
-- Undo (only once no live app opens these topics):
--   DROP POLICY "feed_topic_signed_in_can_join" / "live_room_member_can_receive" /
--   "live_room_member_can_send" / "typing_topic_team_can_receive" ON realtime.messages;
--   DROP FUNCTION public.realtime_live_room_can_join(text), public.realtime_typing_topic_team_can_receive(text);

BEGIN;

CREATE OR REPLACE FUNCTION public.realtime_live_room_can_join(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(CASE
    WHEN (SELECT auth.uid()) IS NULL
      OR p_topic !~ '^(chat|brand-group-live|support-room):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN false
    WHEN split_part(p_topic, ':', 1) = 'chat' THEN
      EXISTS (SELECT 1 FROM public.conversation_participants cp
               WHERE cp.conversation_id = split_part(p_topic, ':', 2)::uuid
                 AND cp.user_id = (SELECT auth.uid()))
    WHEN split_part(p_topic, ':', 1) = 'brand-group-live' THEN
      public.issue_3720_brand_group_can_access(split_part(p_topic, ':', 2)::uuid, (SELECT auth.uid()))
    ELSE
      (public.is_support_staff((SELECT auth.uid())) OR public.is_admin_user())
      AND EXISTS (SELECT 1 FROM public.conversations c
                   WHERE c.id = split_part(p_topic, ':', 2)::uuid
                     AND c.linked_entity_type = 'support')
  END, false)
$$;

-- The same test as the conversations policy "conversations_brand_team_member_read".
CREATE OR REPLACE FUNCTION public.realtime_typing_topic_team_can_receive(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_topic ~ '^typing:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      EXISTS (SELECT 1
                FROM public.conversations c
                JOIN public.events e ON e.id = c.event_id
                JOIN public.brand_team_members m ON m.brand_id = e.brand_id
               WHERE c.id = split_part(p_topic, ':', 2)::uuid
                 AND c.linked_entity_type IN ('trip', 'event')
                 AND m.user_id = (SELECT auth.uid())
                 AND m.accepted_at IS NOT NULL
                 AND m.removed_at IS NULL)
    ELSE false
  END
$$;

REVOKE ALL ON FUNCTION public.realtime_live_room_can_join(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.realtime_typing_topic_team_can_receive(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.realtime_live_room_can_join(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.realtime_typing_topic_team_can_receive(text) TO authenticated;

DO $b14$
BEGIN
  -- The Realtime server creates realtime.messages; a bare Postgres has none.
  IF to_regclass('realtime.messages') IS NULL THEN
    RETURN;
  END IF;

  EXECUTE 'DROP POLICY IF EXISTS "feed_topic_signed_in_can_join" ON realtime.messages';
  EXECUTE $policy$
    CREATE POLICY "feed_topic_signed_in_can_join" ON realtime.messages
      FOR SELECT TO authenticated
      USING (extension = 'broadcast' AND left(topic, 5) = 'feed:')
  $policy$;

  EXECUTE 'DROP POLICY IF EXISTS "live_room_member_can_receive" ON realtime.messages';
  EXECUTE $policy$
    CREATE POLICY "live_room_member_can_receive" ON realtime.messages
      FOR SELECT TO authenticated
      USING (extension IN ('broadcast', 'presence') AND public.realtime_live_room_can_join(topic))
  $policy$;

  EXECUTE 'DROP POLICY IF EXISTS "live_room_member_can_send" ON realtime.messages';
  EXECUTE $policy$
    CREATE POLICY "live_room_member_can_send" ON realtime.messages
      FOR INSERT TO authenticated
      WITH CHECK (extension IN ('broadcast', 'presence') AND public.realtime_live_room_can_join(topic))
  $policy$;

  EXECUTE 'DROP POLICY IF EXISTS "typing_topic_team_can_receive" ON realtime.messages';
  EXECUTE $policy$
    CREATE POLICY "typing_topic_team_can_receive" ON realtime.messages
      FOR SELECT TO authenticated
      USING (extension = 'broadcast' AND public.realtime_typing_topic_team_can_receive(topic))
  $policy$;
END;
$b14$;

COMMIT;
