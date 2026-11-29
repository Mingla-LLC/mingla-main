-- MINGLA-INVARIANT: I-ARI-STREAM-STOP-PREFIX | issue #4637 | Cooperative Stop may publish only the already truth-gated streamed prefix for the exact stopped attempt; it never advances task state and only service_role may invoke the commit boundary.

CREATE OR REPLACE FUNCTION public.commit_agent_chat_stopped_stream(
  p_attempt_id uuid,
  p_attempt_number integer,
  p_user_id uuid,
  p_conversation_id uuid,
  p_client_turn_id uuid,
  p_assistant_message_id uuid,
  p_content jsonb,
  p_prompt_version text,
  p_model_version text,
  p_now timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_attempt public.agent_turn_attempts%ROWTYPE;
  v_existing_id uuid;
BEGIN
  IF p_attempt_id IS NULL OR p_attempt_number < 1 OR p_user_id IS NULL
     OR p_conversation_id IS NULL OR p_client_turn_id IS NULL
     OR p_assistant_message_id IS NULL OR p_now IS NULL
     OR jsonb_typeof(p_content) <> 'object'
     OR NULLIF(btrim(p_content->>'text'), '') IS NULL
     OR p_content#>>'{structured,stream,mode}' IS DISTINCT FROM 'streamed'
     OR p_content#>>'{structured,stream,state}' IS DISTINCT FROM 'stopped'
     OR NULLIF(btrim(p_prompt_version), '') IS NULL
     OR NULLIF(btrim(p_model_version), '') IS NULL
  THEN
    RETURN false;
  END IF;

  SELECT * INTO v_attempt
  FROM public.agent_turn_attempts turn_attempt
  WHERE turn_attempt.id = p_attempt_id
    AND turn_attempt.user_id = p_user_id
    AND turn_attempt.conversation_id = p_conversation_id
    AND turn_attempt.client_turn_id = p_client_turn_id
  FOR UPDATE;
  IF NOT FOUND OR v_attempt.attempt_number <> p_attempt_number
     OR v_attempt.status <> 'stopped'
  THEN
    RETURN false;
  END IF;

  SELECT message.id INTO v_existing_id
  FROM public.agent_messages message
  WHERE message.conversation_id = p_conversation_id
    AND message.user_id = p_user_id
    AND message.client_turn_id = p_client_turn_id
    AND message.role = 'assistant';
  IF FOUND THEN
    RETURN true;
  END IF;

  INSERT INTO public.agent_messages(
    id, conversation_id, user_id, role, content, tool_calls,
    client_turn_id, prompt_version, model_version, created_at
  ) VALUES (
    p_assistant_message_id, p_conversation_id, p_user_id, 'assistant',
    p_content, NULL, p_client_turn_id, p_prompt_version, p_model_version,
    clock_timestamp()
  );

  UPDATE public.agent_conversations
  SET updated_at = p_now
  WHERE id = p_conversation_id AND user_id = p_user_id;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.commit_agent_chat_stopped_stream(
  uuid, integer, uuid, uuid, uuid, uuid, jsonb, text, text, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_agent_chat_stopped_stream(
  uuid, integer, uuid, uuid, uuid, uuid, jsonb, text, text, timestamptz
) TO service_role;

-- Retrying is the one legitimate replacement for a stopped streamed prefix.
-- Remove that presentation row under the same attempt lock that creates the
-- next attempt, so the normal final commit can retain its unique assistant row.
CREATE OR REPLACE FUNCTION public.retry_agent_chat_terminal_turn(
  p_attempt_id uuid,
  p_attempt_number integer,
  p_user_id uuid,
  p_now timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_attempt public.agent_turn_attempts%ROWTYPE;
BEGIN
  IF p_attempt_id IS NULL OR p_attempt_number < 1 OR p_user_id IS NULL
     OR p_now IS NULL
  THEN
    RETURN false;
  END IF;

  SELECT * INTO v_attempt
  FROM public.agent_turn_attempts turn_attempt
  WHERE turn_attempt.id = p_attempt_id
    AND turn_attempt.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND OR v_attempt.attempt_number <> p_attempt_number
     OR v_attempt.status NOT IN (
       'stopped', 'failed', 'reconciliation_required'
     )
  THEN
    RETURN false;
  END IF;

  DELETE FROM public.agent_messages message
  WHERE message.user_id = v_attempt.user_id
    AND message.conversation_id = v_attempt.conversation_id
    AND message.client_turn_id = v_attempt.client_turn_id
    AND message.role = 'assistant'
    AND (
      message.content#>>'{structured,failure,v}' = '1'
      OR (
        message.content#>>'{structured,stream,mode}' = 'streamed'
        AND message.content#>>'{structured,stream,state}' IN ('stopped', 'failed')
      )
    );

  UPDATE public.agent_turn_attempts
  SET attempt_number = p_attempt_number + 1,
      status = 'accepted',
      error_code = NULL,
      accepted_at = p_now,
      started_at = NULL,
      terminal_at = NULL,
      updated_at = p_now
  WHERE id = p_attempt_id;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.retry_agent_chat_terminal_turn(
  uuid, integer, uuid, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_agent_chat_terminal_turn(
  uuid, integer, uuid, timestamptz
) TO service_role;
