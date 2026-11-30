-- Issue #4637 — server-owned, brand-provenanced conversation brief.

BEGIN;

ALTER TABLE public.agent_conversations
  ADD COLUMN IF NOT EXISTS brief jsonb,
  ADD COLUMN IF NOT EXISTS brief_brand_id uuid
    REFERENCES public.brands(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS brief_revision integer NOT NULL DEFAULT 0
    CHECK (brief_revision >= 0);

ALTER TABLE public.agent_conversations
  DROP CONSTRAINT IF EXISTS agent_conversations_brief_object_check;
ALTER TABLE public.agent_conversations
  ADD CONSTRAINT agent_conversations_brief_object_check
  CHECK (brief IS NULL OR jsonb_typeof(brief) = 'object');

COMMENT ON COLUMN public.agent_conversations.brief IS
  'Issue #4637: deterministic server-owned Ari conversation facts; never model-authored prose.';
COMMENT ON COLUMN public.agent_conversations.brief_brand_id IS
  'Issue #4637: the brand provenance required before the brief may enter a prompt.';

DROP FUNCTION IF EXISTS public.commit_agent_chat_assistant_turn(
  uuid, integer, uuid, uuid, bigint, jsonb, text, uuid, jsonb, jsonb,
  uuid, text, text, timestamptz, jsonb, uuid
);
DROP FUNCTION IF EXISTS public.commit_agent_chat_assistant_turn(
  uuid, integer, uuid, uuid, bigint, jsonb, text, uuid, jsonb, jsonb,
  uuid, text, text, timestamptz
);

CREATE FUNCTION public.commit_agent_chat_assistant_turn(
  p_attempt_id uuid,
  p_attempt_number integer,
  p_user_id uuid,
  p_conversation_id uuid,
  p_expected_revision bigint,
  p_task_state jsonb,
  p_summary text,
  p_assistant_message_id uuid,
  p_content jsonb,
  p_tool_calls jsonb,
  p_client_turn_id uuid,
  p_prompt_version text,
  p_model_version text,
  p_now timestamptz,
  p_brief jsonb DEFAULT NULL,
  p_brief_brand_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_attempt public.agent_turn_attempts%ROWTYPE;
  v_updated integer;
BEGIN
  SELECT * INTO v_attempt
  FROM public.agent_turn_attempts turn_attempt
  WHERE turn_attempt.id = p_attempt_id
    AND turn_attempt.user_id = p_user_id
    AND turn_attempt.conversation_id = p_conversation_id
    AND turn_attempt.client_turn_id = p_client_turn_id
  FOR UPDATE;
  IF NOT FOUND OR v_attempt.attempt_number <> p_attempt_number
    OR v_attempt.status <> 'running'
  THEN
    RETURN false;
  END IF;

  UPDATE public.agent_conversations
  SET task_state = p_task_state,
      task_state_revision = p_expected_revision + 1,
      task_state_updated_at = p_now,
      updated_at = p_now,
      summary = p_summary,
      summary_through_message_id = p_assistant_message_id,
      summary_updated_at = p_now,
      title_source = CASE WHEN title_source = 'provisional' THEN 'generated' ELSE title_source END,
      title_generation_version = CASE WHEN title_source = 'provisional' THEN 'safe-taxonomy-v1' ELSE title_generation_version END,
      title_generated_at = CASE WHEN title_source = 'provisional' THEN p_now ELSE title_generated_at END
  WHERE id = p_conversation_id
    AND user_id = p_user_id
    AND task_state_revision = p_expected_revision;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN RETURN false; END IF;

  -- Brief maintenance is subordinate to the accepted turn. A malformed or
  -- stale-provenance brief must never roll back the assistant message/task CAS;
  -- the prior valid brief remains available for the next turn.
  IF p_brief IS NOT NULL THEN
    BEGIN
      IF jsonb_typeof(p_brief) <> 'object'
         OR p_brief_brand_id IS NULL
         OR p_brief->'brand'->>'id' IS DISTINCT FROM p_brief_brand_id::text
      THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'brief provenance invalid';
      END IF;
      UPDATE public.agent_conversations
      SET brief = p_brief,
          brief_brand_id = p_brief_brand_id,
          brief_revision = brief_revision + 1
      WHERE id = p_conversation_id
        AND user_id = p_user_id
        AND brand_id = p_brief_brand_id;
      GET DIAGNOSTICS v_updated = ROW_COUNT;
      IF v_updated <> 1 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'brief brand mismatch';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4637 brief write skipped: %', SQLSTATE;
    END;
  END IF;

  INSERT INTO public.agent_messages(
    id, conversation_id, user_id, role, content, tool_calls,
    client_turn_id, prompt_version, model_version, created_at
  ) VALUES (
    p_assistant_message_id, p_conversation_id, p_user_id, 'assistant',
    p_content, p_tool_calls, p_client_turn_id, p_prompt_version,
    p_model_version, clock_timestamp()
  );

  UPDATE public.agent_turn_attempts
  SET status = 'completed', terminal_at = p_now, updated_at = p_now
  WHERE id = p_attempt_id;
  PERFORM public.append_agent_activity_event(
    p_attempt_id, p_user_id, p_attempt_number, 'response_ready', p_now
  );
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.commit_agent_chat_assistant_turn(
  uuid, integer, uuid, uuid, bigint, jsonb, text, uuid, jsonb, jsonb,
  uuid, text, text, timestamptz, jsonb, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_agent_chat_assistant_turn(
  uuid, integer, uuid, uuid, bigint, jsonb, text, uuid, jsonb, jsonb,
  uuid, text, text, timestamptz, jsonb, uuid
) TO service_role;

DROP FUNCTION IF EXISTS public.commit_agent_task_assistant_turn(
  uuid, uuid, bigint, jsonb, text, uuid, jsonb, jsonb, uuid, text, text,
  timestamptz, jsonb, uuid
);
DROP FUNCTION IF EXISTS public.commit_agent_task_assistant_turn(
  uuid, uuid, bigint, jsonb, text, uuid, jsonb, jsonb, uuid, text, text, timestamptz
);

CREATE FUNCTION public.commit_agent_task_assistant_turn(
  p_user_id uuid,
  p_conversation_id uuid,
  p_expected_revision bigint,
  p_task_state jsonb,
  p_summary text,
  p_assistant_message_id uuid,
  p_content jsonb,
  p_tool_calls jsonb,
  p_client_turn_id uuid,
  p_prompt_version text,
  p_model_version text,
  p_now timestamptz,
  p_brief jsonb DEFAULT NULL,
  p_brief_brand_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_updated integer;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'user_id required';
  END IF;

  UPDATE public.agent_conversations
  SET task_state = p_task_state,
      task_state_revision = p_expected_revision + 1,
      task_state_updated_at = p_now,
      updated_at = p_now,
      summary = p_summary,
      summary_through_message_id = p_assistant_message_id,
      summary_updated_at = p_now
  WHERE id = p_conversation_id
    AND user_id = p_user_id
    AND task_state_revision = p_expected_revision;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    RETURN false;
  END IF;

  IF p_brief IS NOT NULL THEN
    BEGIN
      IF jsonb_typeof(p_brief) <> 'object'
         OR p_brief_brand_id IS NULL
         OR p_brief->'brand'->>'id' IS DISTINCT FROM p_brief_brand_id::text
      THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'brief provenance invalid';
      END IF;
      UPDATE public.agent_conversations
      SET brief = p_brief,
          brief_brand_id = p_brief_brand_id,
          brief_revision = brief_revision + 1
      WHERE id = p_conversation_id
        AND user_id = p_user_id
        AND brand_id = p_brief_brand_id;
      GET DIAGNOSTICS v_updated = ROW_COUNT;
      IF v_updated <> 1 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'brief brand mismatch';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4637 task brief write skipped: %', SQLSTATE;
    END;
  END IF;

  INSERT INTO public.agent_messages(
    id, conversation_id, user_id, role, content, tool_calls,
    client_turn_id, prompt_version, model_version, created_at
  ) VALUES (
    p_assistant_message_id, p_conversation_id, p_user_id, 'assistant',
    p_content, p_tool_calls, p_client_turn_id, p_prompt_version,
    p_model_version, clock_timestamp()
  );
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.commit_agent_task_assistant_turn(
  uuid, uuid, bigint, jsonb, text, uuid, jsonb, jsonb, uuid, text, text,
  timestamptz, jsonb, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_agent_task_assistant_turn(
  uuid, uuid, bigint, jsonb, text, uuid, jsonb, jsonb, uuid, text, text,
  timestamptz, jsonb, uuid
) TO service_role;

DROP FUNCTION IF EXISTS public.commit_agent_task_outcome(
  uuid, uuid, bigint, jsonb, text, uuid, timestamptz, jsonb, uuid
);
DROP FUNCTION IF EXISTS public.commit_agent_task_outcome(
  uuid, uuid, bigint, jsonb, text, uuid, timestamptz
);

CREATE FUNCTION public.commit_agent_task_outcome(
  p_user_id uuid,
  p_conversation_id uuid,
  p_expected_revision bigint,
  p_task_state jsonb,
  p_summary text,
  p_summary_through_message_id uuid,
  p_now timestamptz,
  p_brief jsonb DEFAULT NULL,
  p_brief_brand_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_updated integer;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'user_id required';
  END IF;

  UPDATE public.agent_conversations
  SET task_state = p_task_state,
      task_state_revision = p_expected_revision + 1,
      task_state_updated_at = p_now,
      updated_at = p_now,
      summary = p_summary,
      summary_through_message_id = COALESCE(
        p_summary_through_message_id,
        summary_through_message_id
      ),
      summary_updated_at = p_now
  WHERE id = p_conversation_id
    AND user_id = p_user_id
    AND task_state_revision = p_expected_revision;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN RETURN false; END IF;

  IF p_brief IS NOT NULL THEN
    BEGIN
      IF jsonb_typeof(p_brief) <> 'object'
         OR p_brief_brand_id IS NULL
         OR p_brief->'brand'->>'id' IS DISTINCT FROM p_brief_brand_id::text
      THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'brief provenance invalid';
      END IF;
      UPDATE public.agent_conversations
      SET brief = p_brief,
          brief_brand_id = p_brief_brand_id,
          brief_revision = brief_revision + 1
      WHERE id = p_conversation_id
        AND user_id = p_user_id
        AND brand_id = p_brief_brand_id;
      GET DIAGNOSTICS v_updated = ROW_COUNT;
      IF v_updated <> 1 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'brief brand mismatch';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4637 outcome brief write skipped: %', SQLSTATE;
    END;
  END IF;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.commit_agent_task_outcome(
  uuid, uuid, bigint, jsonb, text, uuid, timestamptz, jsonb, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_agent_task_outcome(
  uuid, uuid, bigint, jsonb, text, uuid, timestamptz, jsonb, uuid
) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
