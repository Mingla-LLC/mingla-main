-- Issue #4943 step B, slice B13, group 2 (chat): private Realtime broadcasts for chat, side by side
-- with postgres_changes.
--
-- Before: the Explorer app (open chat, Chats list, typing) and the Host app (brand Guest chat,
-- brand groups) watch messages, direct_message_reactions, message_media_views,
-- conversation_participants, conversation_presence, conversations and
-- conversation_participant_lifecycle through postgres_changes (Realtime decodes the whole WAL for
-- every subscriber), and send typing on PUBLIC broadcast channels (presence:<id>,
-- brand-group-live:<id>, chat:<id>).
-- Now: every chat change also sends one PRIVATE broadcast that carries ids only:
--   conv:<conversation_id>  (only current participants may join; see the policies below)
--     message_created | message_updated | message_deleted
--         {message_id, conversation_id, op, created_at}
--         UPDATE sends only when a column the chat shows changed (content, deleted_at, unsent_*,
--         is_read, read_at, card_payload, file_*, thumb_path, gif, mentions, card_tags,
--         plan_quote, reply_to_id, conversation_id, is_internal). Retention sweeps
--         (media_expired_at, view_once_purged_at) and file-check bookkeeping (attempts,
--         claimed_at) send nothing. is_internal (support staff notes) rows send nothing.
--         A conversation_id change sends deleted to the old chat and created to the new one.
--     reaction_changed   {reaction_id, message_id, conversation_id, op}
--     participant_changed{conversation_id, op}             (no person id: #4459 team privacy)
--     read_changed       {conversation_id, op}             (last_read_at moved; no person id)
--     presence_changed   {conversation_id, op}             (is_online flipped; a heartbeat that
--                                                          re-writes it unchanged sends nothing)
--   typing:<conversation_id>  (participants only, read AND write): typing_start, typing_stop,
--     typing and presence sent by the apps themselves; the server never writes it.
--   user:<uid>  (the B13 group 1 policy user_topic_owner_can_receive: owner only)
--     chat_list_changed  {conversation_id, op}  the person's Chats list or unread changed: their
--         membership, read pointer, mute or lifecycle row, or (fan-out, one row per participant,
--         capped at 1000 participants) any conversations UPDATE (every new message bumps it)
--     media_viewed       {message_id, conversation_id, op}  to the SENDER only (a view-once or
--         media open; message_media_views is readable by the viewer and the sender only)
-- Each app fetches the rows by id through its own RLS, as it already enriches today, so a forged
-- or stale id reveals nothing.
--
-- What is added (all idempotent):
--   * public.chat_broadcast_send(topic, event, payload) writes one row into realtime.messages
--     exactly as production's realtime.send does (md5 f8a348d03258ab91cfe163840e9f3d2f, pinned by
--     the suite): a generated uuid as row id AND as payload 'id', SET LOCAL realtime.topic,
--     extension 'broadcast', private. It raises; the callers catch.
--   * public.chat_broadcast_fanout(conversation, event, payload): the same row shape, one per
--     participant's user:<uid>, in ONE insert (no per-row subtransaction); nothing above 1000
--     participants (those lists recover on the app's rejoin read). At most ONE fan-out per
--     conversation per 5 s: public.chat_list_fanout_state holds the last fan-out time and is
--     claimed with one INSERT .. ON CONFLICT .. WHERE (row lock, lock_timeout 50 ms). Nothing is
--     lost: every app that receives chat_list_changed re-reads its Chats list at once AND once
--     more 6 s later, so a change suppressed inside the window (it happened at most 5 s after a
--     fan-out that the app received) is in that second read. No cron job, no trailing sweep.
--   * public.chat_broadcast_enabled(): false while mingla.chat_broadcast = 'off' (set by the first
--     failure in a transaction, or by a bulk job), while issue_4459.backfill = 'on' (the guest
--     chat backfill), or when feature flag realtime_broadcast_chat is explicitly false (read once
--     per transaction, cached in GUC mingla.chat_broadcast_flag).
--   * Trigger functions chat_broadcast_messages / _reactions / _media_views / _participants /
--     _presence / _conversations / _lifecycle, each SECURITY DEFINER, search_path '',
--     lock_timeout 50ms, and each wrapped: any error (a lock held on realtime.messages for more
--     than 50 ms, Realtime absent, anything) is a WARNING, sets mingla.chat_broadcast = 'off' for
--     the rest of the transaction, and the chat write commits. The apps' catch-up on join and
--     rejoin recovers what was skipped.
--   * public.realtime_conv_topic_is_participant(topic): true only for a topic of the exact shape
--     'conv:<lowercase uuid>' or 'typing:<lowercase uuid>' whose conversation has a conversation_participants row for
--     auth.uid() (one probe of the unique (conversation_id, user_id) index; the same row test as
--     the messages read policy "Users can view messages in their conversations"). A person who
--     left or was removed has no row, so is refused, exactly as for reading the messages.
--   * Policy "conv_topic_participant_can_receive" on realtime.messages (SELECT TO authenticated):
--     extension broadcast or presence on conv:<id> or typing:<id>, and the helper above.
--   * Policy "typing_topic_participant_can_send" (INSERT TO authenticated): broadcast or presence
--     on typing:<id> only, and the helper above. Realtime evaluates a write policy once per
--     socket (on its first send), never per event, so an event-name filter cannot stop a forged
--     message_created; instead conv:<id> has NO INSERT policy at all and only the server writes
--     it. Typing (typing_start, typing_stop, typing) and presence move to typing:<id>, where every
--     event is a hint the apps never trust for data.
--   * public.feature_flags row 'realtime_broadcast_chat' = true (ON CONFLICT DO NOTHING).
--
-- Why nothing is widened. Existing realtime.messages policies (read 2026-12-22):
--   session_participants_can_receive_board_session_broadcasts (SELECT, topic LIKE 'board_session:%')
--   wa_ringing_calls_on_can_receive (SELECT, topic = 'wa-ringing')
--   user_topic_owner_can_receive (SELECT, topic = 'user:' || auth.uid())
-- The new policies only match topics that satisfy '^(conv|typing):<uuid>$', which none of those
-- topics can, and they are permissive: they add conv:/typing: access for participants and change
-- nothing for any other topic. There was no INSERT policy before; the new one admits only
-- typing:<id> of chats the sender is in (never conv:). The suite proves a participant still cannot
-- read or send on user:, board_session: or wa-ringing topics, cannot write conv:<id> at all, and
-- cannot use conv:/typing: topics with a suffix, upper case or a list.
--
-- Rollback (comment only; no down file):
--   DROP TRIGGER IF EXISTS chat_broadcast_messages_ins ON public.messages; (and _upd, _del)
--   DROP TRIGGER IF EXISTS chat_broadcast_reactions ON public.direct_message_reactions;
--   DROP TRIGGER IF EXISTS chat_broadcast_media_views ON public.message_media_views;
--   DROP TRIGGER IF EXISTS chat_broadcast_participants ON public.conversation_participants; (and _upd)
--   DROP TRIGGER IF EXISTS chat_broadcast_presence ON public.conversation_presence;
--   DROP TRIGGER IF EXISTS chat_broadcast_conversations ON public.conversations;
--   DROP TRIGGER IF EXISTS chat_broadcast_lifecycle ON public.conversation_participant_lifecycle;
--   DROP POLICY IF EXISTS "conv_topic_participant_can_receive" ON realtime.messages;
--   DROP POLICY IF EXISTS "typing_topic_participant_can_send" ON realtime.messages;
--   DROP TRIGGER IF EXISTS chat_broadcast_presence_upd ON public.conversation_presence;
--   DROP TABLE IF EXISTS public.chat_list_fanout_state;
--   then the functions. Or, without a deploy: set feature flag realtime_broadcast_chat false
--   (the server sends nothing and the apps open no chat channel).
--
-- Safe to apply while today's apps are live: they do not join conv: topics; postgres_changes and
-- the supabase_realtime publication are unchanged.
--
-- MINGLA-INVARIANT: I-CONV-TOPIC-PARTICIPANT-ONLY | issue #4943 | private 'conv:<id>' and
--   'typing:<id>' topics are received only by a current participant of that conversation; a
--   non-participant, a person who left or was removed, and anon cannot. No client may write
--   conv:<id> (server only); a participant may write typing:<id> only.
--   Enforced by supabase/migrations/__tests__/issue_4943_b13_chat_broadcast.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-CHAT-BROADCAST-IDS-ONLY | issue #4943 | chat broadcasts carry row and
--   conversation ids, op and created_at only: no content, no person id. Same suite.
-- MINGLA-INVARIANT: I-CHAT-BROADCAST-NEVER-FAILS-THE-WRITE | issue #4943 | a chat broadcast
--   failure is a WARNING, the chat write commits, and the rest of that transaction skips the
--   broadcast (one 50 ms wait at most behind a held lock). Same suite.

BEGIN;

CREATE OR REPLACE FUNCTION public.chat_broadcast_enabled() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_flag text;
BEGIN
  IF current_setting('mingla.chat_broadcast', true) = 'off'
     OR COALESCE(current_setting('issue_4459.backfill', true), '') = 'on' THEN
    RETURN false;
  END IF;
  -- Kill switch, read once per transaction.
  v_flag := current_setting('mingla.chat_broadcast_flag', true);
  IF v_flag IS NULL OR v_flag = '' THEN
    SELECT CASE WHEN f.is_enabled = false THEN 'off' ELSE 'on' END INTO v_flag
      FROM public.feature_flags f WHERE f.flag_key = 'realtime_broadcast_chat';
    v_flag := COALESCE(v_flag, 'on');
    PERFORM set_config('mingla.chat_broadcast_flag', v_flag, true);
  END IF;
  RETURN v_flag = 'on';
END;
$$;

CREATE OR REPLACE FUNCTION public.chat_broadcast_send(p_topic text, p_event text, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_msg_id uuid := gen_random_uuid();
BEGIN
  -- Production's realtime.send, inline (see header): same id, payload id, topic GUC and columns.
  EXECUTE format('SET LOCAL realtime.topic TO %L', p_topic);
  INSERT INTO realtime.messages (id, payload, event, topic, private, extension)
  VALUES (v_msg_id, p_payload || jsonb_build_object('id', v_msg_id), p_event, p_topic, true, 'broadcast');
END;
$$;

-- One Chats-list fan-out per conversation per 5 s (see header: the apps re-read once more after
-- the window, so a change inside it is never lost).
CREATE TABLE IF NOT EXISTS public.chat_list_fanout_state (
  conversation_id uuid PRIMARY KEY REFERENCES public.conversations(id) ON DELETE CASCADE,
  last_sent_at timestamptz NOT NULL
);
ALTER TABLE public.chat_list_fanout_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.chat_list_fanout_state FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.chat_list_fanout_state IS
  'Issue #4943 B13: when each conversation last fanned chat_list_changed out to its participants (at most once per 5 s). Server-only; no policies.';

CREATE OR REPLACE FUNCTION public.chat_broadcast_fanout(p_conversation uuid, p_event text, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_due boolean;
BEGIN
  -- Claim the window atomically: only the first change in 5 s fans out. A row held by another
  -- sender's open transaction waits at most lock_timeout, then the caller's handler skips.
  INSERT INTO public.chat_list_fanout_state AS s (conversation_id, last_sent_at)
  VALUES (p_conversation, clock_timestamp())
  ON CONFLICT (conversation_id) DO UPDATE SET last_sent_at = EXCLUDED.last_sent_at
    WHERE s.last_sent_at <= EXCLUDED.last_sent_at - interval '5 seconds'
  RETURNING true INTO v_due;
  IF v_due IS NOT TRUE THEN
    RETURN;
  END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM public.conversation_participants cp
                             WHERE cp.conversation_id = p_conversation LIMIT 1001) x) > 1000 THEN
    RETURN;
  END IF;
  -- One row per participant's user topic, each the realtime.send shape (row id = payload id).
  INSERT INTO realtime.messages (id, payload, event, topic, private, extension)
  SELECT g.id, p_payload || jsonb_build_object('id', g.id), p_event, 'user:' || g.user_id::text, true, 'broadcast'
    FROM (SELECT gen_random_uuid() AS id, cp.user_id
            FROM public.conversation_participants cp
           WHERE cp.conversation_id = p_conversation AND cp.user_id IS NOT NULL) g;
END;
$$;

REVOKE ALL ON FUNCTION public.chat_broadcast_enabled() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.chat_broadcast_send(text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.chat_broadcast_fanout(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;

-- ── messages ──
CREATE OR REPLACE FUNCTION public.chat_broadcast_messages() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
BEGIN
  IF current_setting('mingla.chat_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.chat_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.is_internal IS NOT TRUE THEN
        PERFORM public.chat_broadcast_send('conv:' || NEW.conversation_id::text, 'message_created',
          jsonb_build_object('message_id', NEW.id, 'conversation_id', NEW.conversation_id, 'op', 'created', 'created_at', NEW.created_at));
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      IF OLD.is_internal IS NOT TRUE THEN
        PERFORM public.chat_broadcast_send('conv:' || OLD.conversation_id::text, 'message_deleted',
          jsonb_build_object('message_id', OLD.id, 'conversation_id', OLD.conversation_id, 'op', 'deleted', 'created_at', OLD.created_at));
      END IF;
    ELSIF OLD.conversation_id IS DISTINCT FROM NEW.conversation_id THEN
      IF OLD.is_internal IS NOT TRUE THEN
        PERFORM public.chat_broadcast_send('conv:' || OLD.conversation_id::text, 'message_deleted',
          jsonb_build_object('message_id', OLD.id, 'conversation_id', OLD.conversation_id, 'op', 'deleted', 'created_at', OLD.created_at));
      END IF;
      IF NEW.is_internal IS NOT TRUE THEN
        PERFORM public.chat_broadcast_send('conv:' || NEW.conversation_id::text, 'message_created',
          jsonb_build_object('message_id', NEW.id, 'conversation_id', NEW.conversation_id, 'op', 'created', 'created_at', NEW.created_at));
      END IF;
    ELSIF NEW.is_internal IS TRUE AND OLD.is_internal IS NOT TRUE THEN
      -- A message turned into a staff note leaves the participants' view: a server-only delete
      -- (apps ignore an update they cannot read; only a delete removes a row).
      PERFORM public.chat_broadcast_send('conv:' || NEW.conversation_id::text, 'message_deleted',
        jsonb_build_object('message_id', NEW.id, 'conversation_id', NEW.conversation_id, 'op', 'deleted', 'created_at', NEW.created_at));
    ELSIF NEW.is_internal IS NOT TRUE THEN
      PERFORM public.chat_broadcast_send('conv:' || NEW.conversation_id::text, 'message_updated',
        jsonb_build_object('message_id', NEW.id, 'conversation_id', NEW.conversation_id, 'op', 'updated', 'created_at', NEW.created_at));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.chat_broadcast', 'off', true);
    RAISE WARNING 'chat_broadcast_messages: broadcast skipped for the rest of this transaction (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- ── reactions ──
CREATE OR REPLACE FUNCTION public.chat_broadcast_reactions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_row record;
  v_conv uuid;
BEGIN
  IF current_setting('mingla.chat_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.chat_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
    -- A reaction removed with its message (cascade) has no chat left to tell.
    SELECT m.conversation_id INTO v_conv FROM public.messages m
     WHERE m.id = v_row.message_id AND m.is_internal IS NOT TRUE;
    IF v_conv IS NOT NULL THEN
      PERFORM public.chat_broadcast_send('conv:' || v_conv::text, 'reaction_changed',
        jsonb_build_object('reaction_id', v_row.id, 'message_id', v_row.message_id, 'conversation_id', v_conv,
                           'op', CASE TG_OP WHEN 'DELETE' THEN 'deleted' ELSE 'created' END));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.chat_broadcast', 'off', true);
    RAISE WARNING 'chat_broadcast_reactions: skipped (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- ── media views: to the sender only ──
CREATE OR REPLACE FUNCTION public.chat_broadcast_media_views() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_conv uuid;
  v_sender uuid;
BEGIN
  IF current_setting('mingla.chat_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.chat_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    SELECT m.conversation_id, m.sender_id INTO v_conv, v_sender FROM public.messages m WHERE m.id = NEW.message_id;
    IF v_sender IS NOT NULL AND v_sender IS DISTINCT FROM NEW.user_id THEN
      PERFORM public.chat_broadcast_send('user:' || v_sender::text, 'media_viewed',
        jsonb_build_object('message_id', NEW.message_id, 'conversation_id', v_conv, 'op', 'created'));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.chat_broadcast', 'off', true);
    RAISE WARNING 'chat_broadcast_media_views: skipped (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- ── participants: the chat (membership, read pointer) and the person's own Chats list ──
CREATE OR REPLACE FUNCTION public.chat_broadcast_participants() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_row record;
  v_op text := CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'DELETE' THEN 'deleted' ELSE 'updated' END;
BEGIN
  IF current_setting('mingla.chat_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.chat_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
    IF TG_OP = 'UPDATE' THEN
      IF OLD.last_read_at IS DISTINCT FROM NEW.last_read_at THEN
        PERFORM public.chat_broadcast_send('conv:' || NEW.conversation_id::text, 'read_changed',
          jsonb_build_object('conversation_id', NEW.conversation_id, 'op', 'updated'));
      END IF;
    ELSE
      PERFORM public.chat_broadcast_send('conv:' || v_row.conversation_id::text, 'participant_changed',
        jsonb_build_object('conversation_id', v_row.conversation_id, 'op', v_op));
    END IF;
    IF v_row.user_id IS NOT NULL THEN
      PERFORM public.chat_broadcast_send('user:' || v_row.user_id::text, 'chat_list_changed',
        jsonb_build_object('conversation_id', v_row.conversation_id, 'op', v_op));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.chat_broadcast', 'off', true);
    RAISE WARNING 'chat_broadcast_participants: skipped (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- ── presence (online / offline) ──
CREATE OR REPLACE FUNCTION public.chat_broadcast_presence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
BEGIN
  IF current_setting('mingla.chat_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.chat_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    PERFORM public.chat_broadcast_send('conv:' || NEW.conversation_id::text, 'presence_changed',
      jsonb_build_object('conversation_id', NEW.conversation_id, 'op', CASE TG_OP WHEN 'INSERT' THEN 'created' ELSE 'updated' END));
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.chat_broadcast', 'off', true);
    RAISE WARNING 'chat_broadcast_presence: skipped (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- ── conversations: every participant's Chats list (one insert) ──
CREATE OR REPLACE FUNCTION public.chat_broadcast_conversations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
BEGIN
  IF current_setting('mingla.chat_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.chat_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    PERFORM public.chat_broadcast_fanout(NEW.id, 'chat_list_changed',
      jsonb_build_object('conversation_id', NEW.id, 'op', 'updated'));
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.chat_broadcast', 'off', true);
    RAISE WARNING 'chat_broadcast_conversations: skipped (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- ── my own Chats-list state (hidden, archived, pinned, marked unread, cleared) ──
CREATE OR REPLACE FUNCTION public.chat_broadcast_lifecycle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
BEGIN
  IF current_setting('mingla.chat_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.chat_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    IF NEW.user_id IS NOT NULL THEN
      PERFORM public.chat_broadcast_send('user:' || NEW.user_id::text, 'chat_list_changed',
        jsonb_build_object('conversation_id', NEW.conversation_id, 'op', CASE TG_OP WHEN 'INSERT' THEN 'created' ELSE 'updated' END));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.chat_broadcast', 'off', true);
    RAISE WARNING 'chat_broadcast_lifecycle: skipped (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.chat_broadcast_messages() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.chat_broadcast_reactions() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.chat_broadcast_media_views() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.chat_broadcast_participants() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.chat_broadcast_presence() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.chat_broadcast_conversations() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.chat_broadcast_lifecycle() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS chat_broadcast_messages_ins ON public.messages;
CREATE TRIGGER chat_broadcast_messages_ins
  AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.chat_broadcast_messages();

DROP TRIGGER IF EXISTS chat_broadcast_messages_upd ON public.messages;
CREATE TRIGGER chat_broadcast_messages_upd
  AFTER UPDATE OF content, deleted_at, unsent_at, unsent_by, unsent_kind, is_read, read_at, card_payload,
                  file_url, file_name, file_check_status, thumb_path, gif, mentions, card_tags, plan_quote,
                  reply_to_id, conversation_id, is_internal
  ON public.messages
  FOR EACH ROW
  WHEN (OLD.content IS DISTINCT FROM NEW.content
     OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
     OR OLD.unsent_at IS DISTINCT FROM NEW.unsent_at
     OR OLD.unsent_by IS DISTINCT FROM NEW.unsent_by
     OR OLD.unsent_kind IS DISTINCT FROM NEW.unsent_kind
     OR OLD.is_read IS DISTINCT FROM NEW.is_read
     OR OLD.read_at IS DISTINCT FROM NEW.read_at
     OR OLD.card_payload IS DISTINCT FROM NEW.card_payload
     OR OLD.file_url IS DISTINCT FROM NEW.file_url
     OR OLD.file_name IS DISTINCT FROM NEW.file_name
     OR OLD.file_check_status IS DISTINCT FROM NEW.file_check_status
     OR OLD.thumb_path IS DISTINCT FROM NEW.thumb_path
     OR OLD.gif IS DISTINCT FROM NEW.gif
     OR OLD.mentions IS DISTINCT FROM NEW.mentions
     OR OLD.card_tags IS DISTINCT FROM NEW.card_tags
     OR OLD.plan_quote IS DISTINCT FROM NEW.plan_quote
     OR OLD.reply_to_id IS DISTINCT FROM NEW.reply_to_id
     OR OLD.conversation_id IS DISTINCT FROM NEW.conversation_id
     OR OLD.is_internal IS DISTINCT FROM NEW.is_internal)
  EXECUTE FUNCTION public.chat_broadcast_messages();

DROP TRIGGER IF EXISTS chat_broadcast_messages_del ON public.messages;
CREATE TRIGGER chat_broadcast_messages_del
  AFTER DELETE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.chat_broadcast_messages();

DROP TRIGGER IF EXISTS chat_broadcast_reactions ON public.direct_message_reactions;
CREATE TRIGGER chat_broadcast_reactions
  AFTER INSERT OR DELETE ON public.direct_message_reactions
  FOR EACH ROW EXECUTE FUNCTION public.chat_broadcast_reactions();

DROP TRIGGER IF EXISTS chat_broadcast_media_views ON public.message_media_views;
CREATE TRIGGER chat_broadcast_media_views
  AFTER INSERT ON public.message_media_views
  FOR EACH ROW EXECUTE FUNCTION public.chat_broadcast_media_views();

DROP TRIGGER IF EXISTS chat_broadcast_participants ON public.conversation_participants;
CREATE TRIGGER chat_broadcast_participants
  AFTER INSERT OR DELETE ON public.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION public.chat_broadcast_participants();

DROP TRIGGER IF EXISTS chat_broadcast_participants_upd ON public.conversation_participants;
CREATE TRIGGER chat_broadcast_participants_upd
  AFTER UPDATE OF last_read_at, notifications_muted, history_visible_from ON public.conversation_participants
  FOR EACH ROW
  WHEN (OLD.last_read_at IS DISTINCT FROM NEW.last_read_at
     OR OLD.notifications_muted IS DISTINCT FROM NEW.notifications_muted
     OR OLD.history_visible_from IS DISTINCT FROM NEW.history_visible_from)
  EXECUTE FUNCTION public.chat_broadcast_participants();

DROP TRIGGER IF EXISTS chat_broadcast_presence ON public.conversation_presence;
CREATE TRIGGER chat_broadcast_presence
  AFTER INSERT ON public.conversation_presence
  FOR EACH ROW
  WHEN (NEW.is_online IS NOT NULL)
  EXECUTE FUNCTION public.chat_broadcast_presence();

-- A heartbeat re-writes is_online unchanged: only a real flip sends.
DROP TRIGGER IF EXISTS chat_broadcast_presence_upd ON public.conversation_presence;
CREATE TRIGGER chat_broadcast_presence_upd
  AFTER UPDATE OF is_online ON public.conversation_presence
  FOR EACH ROW
  WHEN (OLD.is_online IS DISTINCT FROM NEW.is_online)
  EXECUTE FUNCTION public.chat_broadcast_presence();

DROP TRIGGER IF EXISTS chat_broadcast_conversations ON public.conversations;
CREATE TRIGGER chat_broadcast_conversations
  AFTER UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.chat_broadcast_conversations();

DROP TRIGGER IF EXISTS chat_broadcast_lifecycle ON public.conversation_participant_lifecycle;
CREATE TRIGGER chat_broadcast_lifecycle
  AFTER INSERT OR UPDATE ON public.conversation_participant_lifecycle
  FOR EACH ROW EXECUTE FUNCTION public.chat_broadcast_lifecycle();

INSERT INTO public.feature_flags (flag_key, is_enabled, description)
VALUES ('realtime_broadcast_chat', true,
        'Issue #4943 B13: chat changes are also broadcast on private conv:<id> and user:<uid> topics and the Explorer and Host apps listen (side by side with postgres_changes). Set false to stop both without an app update.')
ON CONFLICT (flag_key) DO NOTHING;

-- Who may join conv:<id> or typing:<id>: a current participant (row in conversation_participants).
CREATE OR REPLACE FUNCTION public.realtime_conv_topic_is_participant(p_topic text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_topic ~ '^(conv|typing):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      EXISTS (SELECT 1 FROM public.conversation_participants cp
               WHERE cp.conversation_id = split_part(p_topic, ':', 2)::uuid
                 AND cp.user_id = (SELECT auth.uid()))
    ELSE false
  END
$$;

REVOKE ALL ON FUNCTION public.realtime_conv_topic_is_participant(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.realtime_conv_topic_is_participant(text) TO authenticated;

DO $b13c$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'realtime' AND table_name = 'messages') THEN
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'realtime.messages'::regclass) THEN
      EXECUTE 'ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY';
    END IF;
    EXECUTE 'DROP POLICY IF EXISTS "conv_topic_participant_can_receive" ON realtime.messages';
    EXECUTE $policy$
      CREATE POLICY "conv_topic_participant_can_receive"
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          extension IN ('broadcast', 'presence')
          AND public.realtime_conv_topic_is_participant(topic)
        )
    $policy$;
    -- Realtime checks a write policy once, on a socket's first send, never per event; so clients
    -- may write only to typing:<id>, a topic whose every event is a hint. conv:<id> has no
    -- INSERT policy: only the server (the triggers above) writes it.
    EXECUTE 'DROP POLICY IF EXISTS "conv_topic_participant_can_send_typing" ON realtime.messages';
    EXECUTE 'DROP POLICY IF EXISTS "typing_topic_participant_can_send" ON realtime.messages';
    EXECUTE $policy$
      CREATE POLICY "typing_topic_participant_can_send"
        ON realtime.messages
        FOR INSERT
        TO authenticated
        WITH CHECK (
          extension IN ('broadcast', 'presence')
          AND left(topic, 7) = 'typing:'
          AND public.realtime_conv_topic_is_participant(topic)
        )
    $policy$;
    BEGIN
      EXECUTE $comment$
        COMMENT ON POLICY "conv_topic_participant_can_receive" ON realtime.messages IS
          'Issue #4943 B13: only a current participant of the conversation may receive conv:<id> (server events) and typing:<id> (typing, presence).'
      $comment$;
      EXECUTE $comment$
        COMMENT ON POLICY "typing_topic_participant_can_send" ON realtime.messages IS
          'Issue #4943 B13: a current participant may send on typing:<id> only; conv:<id> is written by the server alone.'
      $comment$;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'Skipping COMMENT ON POLICY for the chat topics: % (%)', SQLERRM, SQLSTATE;
    END;
  ELSE
    RAISE NOTICE 'Skipping the chat-topic realtime.messages policies: realtime.messages is not present (CI/baseline env)';
  END IF;
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL
     AND md5(pg_get_functiondef(to_regprocedure('realtime.send(jsonb,text,text,boolean)'))) <> 'f8a348d03258ab91cfe163840e9f3d2f' THEN
    RAISE WARNING 'issue_4943_b13_chat: realtime.send differs from the copy in chat_broadcast_send; re-check its shape';
  END IF;
END
$b13c$;

COMMIT;
