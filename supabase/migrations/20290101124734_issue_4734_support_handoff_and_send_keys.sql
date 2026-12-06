-- #4734: Hand to a teammate, and support sends that cannot post twice.
--
-- 1. issue_4734_support_send_keys: one row per (sender, request key) that
--    support-send was asked to post with. Service role only; RLS on with no
--    policies; not in the Realtime publication. Each sender's rows older
--    than 30 days are pruned on that sender's next keyed send.
-- 2. issue_4734_post_support_message: the keyed send. Same arguments as
--    support-send passes issue_4382_post_support_message today, plus
--    p_request_key and p_holder_check (both optional).
--      - A key already used by this sender on this conversation returns the
--        message it made ({replayed: true}) and writes nothing.
--      - The same key on another conversation is refused (PT409
--        request_key_conflict).
--      - p_holder_check on a staff send refuses (PT409 held_by_other, DETAIL
--        the holder's name) when another staff member has the conversation.
--        A host send is never refused for this.
--    Otherwise it calls issue_4382_post_support_message unchanged.
-- 3. issue_4734_hand_support_ticket: Hand to a teammate. The person who has
--    the conversation, or any staff member while nobody has it, hands it to
--    an enabled rota teammate. Row-locked; a third holder is refused (PT409
--    claimed_by_other), a repeat returns already_theirs and writes nothing.
--    Writes a team-only note "{from} handed this to {to}.", tells the host
--    "{to} from Mingla joined" (not on internal conversations), and the
--    request's owners follow through issue_4677_assignee_follow. The new
--    owner gets one support alert (push on) through issue_3988_enqueue_alert,
--    category business.support_ticket_reply with handed_off: true, so the
--    push opens the thread in staff view and follows that category's
--    preferences. Nothing is enqueued on already_theirs or a refusal.
-- 4. issue_4734_support_teammates: the enabled rota minus the caller, with
--    Available or Away, available first. Service role only.
--
-- Conflicts raise PT409, never 40001. Safe to run twice.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ─────────────────────────────────────────────────────────────────────────
-- 1. Send keys
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.issue_4734_support_send_keys (
  sender_id uuid NOT NULL,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9:_-]{8,128}$'),
  ticket_id uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  message_id uuid,              -- no FK: the messages delete path stays as it is
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sender_id, request_key)
);
CREATE INDEX IF NOT EXISTS issue_4734_support_send_keys_ticket_idx
  ON public.issue_4734_support_send_keys (ticket_id);
ALTER TABLE public.issue_4734_support_send_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.issue_4734_support_send_keys FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.issue_4734_support_send_keys TO service_role;
COMMENT ON TABLE public.issue_4734_support_send_keys IS
  '#4734: the request key of each keyed support send and the message it made, so a retried send returns that message instead of posting again. Service role only; not published to Realtime; pruned per sender after 30 days.';

-- ─────────────────────────────────────────────────────────────────────────
-- 2. The keyed send
-- ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4734_post_support_message(
  p_ticket_id uuid,
  p_sender_id uuid,
  p_as_staff boolean,
  p_content text,
  p_attachment_ids uuid[] DEFAULT ARRAY[]::uuid[],
  p_is_internal boolean DEFAULT false,
  p_wait_until timestamptz DEFAULT NULL,
  p_wait_note text DEFAULT NULL,
  p_sender_display_name text DEFAULT NULL,
  p_request_key text DEFAULT NULL,
  p_holder_check boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_key public.issue_4734_support_send_keys%ROWTYPE;
  v_ticket public.support_tickets%ROWTYPE;
  v_message_id uuid;
  v_message_internal boolean;
  v_posted jsonb;
BEGIN
  IF p_sender_id IS NULL OR p_ticket_id IS NULL THEN
    RAISE EXCEPTION 'sender_and_ticket_required' USING ERRCODE = '22023';
  END IF;

  IF p_request_key IS NOT NULL THEN
    IF p_request_key !~ '^[A-Za-z0-9:_-]{8,128}$' THEN
      RAISE EXCEPTION 'requestKey_invalid' USING ERRCODE = '22023';
    END IF;
    DELETE FROM public.issue_4734_support_send_keys k
     WHERE k.sender_id = p_sender_id AND k.created_at < now() - interval '30 days';
    INSERT INTO public.issue_4734_support_send_keys (sender_id, request_key, ticket_id)
    VALUES (p_sender_id, p_request_key, p_ticket_id)
    ON CONFLICT (sender_id, request_key) DO NOTHING;
    IF NOT FOUND THEN
      -- This sender used this key before (a concurrent first send has
      -- committed by now: the insert waited for it).
      SELECT * INTO v_key FROM public.issue_4734_support_send_keys k
       WHERE k.sender_id = p_sender_id AND k.request_key = p_request_key
       FOR UPDATE;
      IF v_key.sender_id IS NOT NULL AND v_key.ticket_id IS DISTINCT FROM p_ticket_id THEN
        RAISE EXCEPTION 'request_key_conflict' USING ERRCODE = 'PT409';
      END IF;
      IF v_key.message_id IS NOT NULL THEN
        SELECT m.id, m.is_internal INTO v_message_id, v_message_internal
          FROM public.messages m WHERE m.id = v_key.message_id;
      END IF;
      IF v_message_id IS NOT NULL THEN
        RETURN jsonb_build_object(
          'message_id', v_message_id,
          'ticket_id', p_ticket_id,
          'is_internal', COALESCE(v_message_internal, false),
          'status', (SELECT st.status FROM public.support_tickets st WHERE st.id = p_ticket_id),
          'replayed', true
        );
      END IF;
      -- The message it made is gone: the key starts again.
      DELETE FROM public.issue_4734_support_send_keys k
       WHERE k.sender_id = p_sender_id AND k.request_key = p_request_key;
      INSERT INTO public.issue_4734_support_send_keys (sender_id, request_key, ticket_id)
      VALUES (p_sender_id, p_request_key, p_ticket_id);
    END IF;
  END IF;

  SELECT * INTO v_ticket FROM public.support_tickets st WHERE st.id = p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ticket_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF COALESCE(p_holder_check, false) AND COALESCE(p_as_staff, false)
     AND v_ticket.assigned_staff_id IS NOT NULL AND v_ticket.assigned_staff_id <> p_sender_id THEN
    RAISE EXCEPTION 'held_by_other' USING ERRCODE = 'PT409',
      DETAIL = public.issue_4677_staff_name(v_ticket.assigned_staff_id);
  END IF;

  v_posted := public.issue_4382_post_support_message(
    p_ticket_id => p_ticket_id,
    p_sender_id => p_sender_id,
    p_as_staff => p_as_staff,
    p_content => p_content,
    p_attachment_ids => p_attachment_ids,
    p_is_internal => p_is_internal,
    p_wait_until => p_wait_until,
    p_wait_note => p_wait_note,
    p_sender_display_name => p_sender_display_name
  );

  IF p_request_key IS NOT NULL THEN
    UPDATE public.issue_4734_support_send_keys k
       SET message_id = (v_posted->>'message_id')::uuid
     WHERE k.sender_id = p_sender_id AND k.request_key = p_request_key;
  END IF;

  RETURN v_posted || jsonb_build_object('replayed', false);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4734_post_support_message(uuid, uuid, boolean, text, uuid[], boolean, timestamptz, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4734_post_support_message(uuid, uuid, boolean, text, uuid[], boolean, timestamptz, text, text, text, boolean) TO service_role;
COMMENT ON FUNCTION public.issue_4734_post_support_message(uuid, uuid, boolean, text, uuid[], boolean, timestamptz, text, text, text, boolean) IS
  '#4734: support-send with a request key and an optional holder check (service role only). A repeated key from the same sender returns the first message (replayed) and writes nothing; the same key on another conversation is PT409 request_key_conflict; a staff send with p_holder_check into a conversation another staff member has is PT409 held_by_other (DETAIL the holder''s name). Otherwise issue_4382_post_support_message, unchanged.';

-- ─────────────────────────────────────────────────────────────────────────
-- 3. Hand to a teammate
-- ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4734_hand_support_ticket(p_ticket_id uuid, p_from uuid, p_to uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  st public.support_tickets;
  v_from_name text;
  v_to_name text;
  v_note_id uuid;
BEGIN
  IF p_ticket_id IS NULL OR p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'ticket_from_and_to_required' USING ERRCODE = '22023';
  END IF;
  IF p_from = p_to THEN
    RAISE EXCEPTION 'cannot_hand_to_self' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE(public.issue_4382_is_staff(p_from), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO st FROM public.support_tickets x WHERE x.id = p_ticket_id FOR UPDATE;
  IF st.id IS NULL OR st.conversation_id IS NULL THEN
    RAISE EXCEPTION 'ticket_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF st.status = 'closed' THEN
    RAISE EXCEPTION 'ticket_closed' USING ERRCODE = 'PT409';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.support_staff s WHERE s.user_id = p_to AND s.enabled)
     OR NOT COALESCE(public.is_support_staff(p_to), false) THEN
    RAISE EXCEPTION 'teammate_unavailable' USING ERRCODE = '22023';
  END IF;
  v_to_name := public.issue_4677_staff_name(p_to);
  IF st.assigned_staff_id = p_to THEN
    RETURN jsonb_build_object('status', 'already_theirs', 'ticket_id', st.id,
      'assigned_staff_id', p_to, 'handed_to_name', v_to_name);
  END IF;
  IF st.assigned_staff_id IS NOT NULL AND st.assigned_staff_id <> p_from THEN
    RAISE EXCEPTION 'claimed_by_other' USING ERRCODE = 'PT409',
      DETAIL = public.issue_4677_staff_name(st.assigned_staff_id), HINT = st.assigned_staff_id::text;
  END IF;

  v_from_name := public.issue_4677_staff_name(p_from);
  UPDATE public.support_tickets x
     SET assigned_staff_id = p_to, status = CASE WHEN x.status = 'new' THEN 'open' ELSE x.status END
   WHERE x.id = st.id;
  INSERT INTO public.conversation_participants (conversation_id, user_id) VALUES (st.conversation_id, p_to)
  ON CONFLICT (conversation_id, user_id) DO NOTHING;
  INSERT INTO public.messages (conversation_id, sender_id, content, message_type, is_internal,
                               sender_display_name_snapshot, sender_role_snapshot, created_at)
  VALUES (st.conversation_id, p_from, format('%s handed this to %s.', v_from_name, v_to_name), 'text', true,
          v_from_name, 'Mingla Support', clock_timestamp())
  RETURNING id INTO v_note_id;
  PERFORM public.issue_4677_joined_line(st.id, p_to);
  -- The new owner's alert: the staff support type (push on, as the assignee
  -- of a Host reply gets it), keyed by this hand-off's note so it is queued
  -- once. Ids, subject and priority only.
  PERFORM public.issue_3988_enqueue_alert(
    'business.support_ticket_reply',
    p_to,
    'business.support_ticket_reply:handed:' || st.id::text || ':' || v_note_id::text,
    jsonb_build_object(
      'ticket_id', st.id,
      'message_id', v_note_id,
      'subject', st.subject,
      'priority', st.priority,
      'push', true,
      'handed_off', true,
      'deep_link', 'mingla-business://support/' || st.id::text,
      'admin_link', public.issue_3988_admin_link('support_ticket', st.id)
    )
  );
  INSERT INTO public.support_audit_log (actor_user_id, action, ticket_id, metadata)
  VALUES (p_from, 'ticket_claimed', st.id, jsonb_build_object('handed_off', true, 'from', p_from, 'to', p_to));

  RETURN jsonb_build_object('status', 'handed_off', 'ticket_id', st.id, 'assigned_staff_id', p_to,
    'handed_from_name', v_from_name, 'handed_to_name', v_to_name);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4734_hand_support_ticket(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4734_hand_support_ticket(uuid, uuid, uuid) TO service_role;
COMMENT ON FUNCTION public.issue_4734_hand_support_ticket(uuid, uuid, uuid) IS
  '#4734: Hand to a teammate (service role only; the support-claim edge function passes the verified caller as p_from). The holder, or any staff member while nobody holds it, hands the conversation to an enabled rota teammate. PT409 claimed_by_other (DETAIL holder name) when a third person holds it, PT409 ticket_closed, 22023 cannot_hand_to_self / teammate_unavailable; a repeat returns already_theirs and writes nothing. A real hand-off queues one business.support_ticket_reply alert (push on, handed_off) for the new owner only.';

-- ─────────────────────────────────────────────────────────────────────────
-- 4. Teammates for the Hand to a teammate sheet
-- ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4734_support_teammates(p_caller uuid)
RETURNS TABLE(user_id uuid, name text, available boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT r.user_id, public.issue_4677_staff_name(r.user_id), COALESCE(r.available, false)
    FROM public.issue_3988_support_roster() r
   WHERE p_caller IS NOT NULL
     AND COALESCE(public.issue_4382_is_staff(p_caller), false)
     AND r.user_id <> p_caller
   ORDER BY COALESCE(r.available, false) DESC, public.issue_4677_staff_name(r.user_id), r.user_id
$function$;
REVOKE ALL ON FUNCTION public.issue_4734_support_teammates(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4734_support_teammates(uuid) TO service_role;
COMMENT ON FUNCTION public.issue_4734_support_teammates(uuid) IS
  '#4734: the enabled Support rota minus the caller, with names (never an email) and Available or Away, available first. Service role only; empty for a caller who is not staff.';

COMMIT;
