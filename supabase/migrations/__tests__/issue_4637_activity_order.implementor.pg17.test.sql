-- MINGLA-INVARIANT: I-ARI-ACTIVITY-ORDER | issue #4637 | The attempt row lock serializes sequence assignment and the activity wall clock is sampled only after that lock, so a later sequence cannot carry an earlier created_at; detail remains a bounded optional object.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_definition text;
  v_commit_definition text;
  v_lock_at integer;
  v_clock_at integer;
BEGIN
  SELECT pg_get_functiondef(
    'public.append_agent_activity_event(uuid,uuid,integer,text,timestamptz,jsonb)'::regprocedure
  ) INTO v_definition;
  v_lock_at := strpos(v_definition, 'FOR UPDATE');
  v_clock_at := strpos(v_definition, 'clock_timestamp()');
  IF v_lock_at = 0 OR v_clock_at <= v_lock_at THEN
    RAISE EXCEPTION 'activity clock must be sampled after the attempt lock';
  END IF;
  IF strpos(v_definition, 'octet_length(p_detail::text) > 2048') = 0
     OR strpos(v_definition, 'jsonb_typeof(p_detail) <> ''object''') = 0 THEN
    RAISE EXCEPTION 'activity detail bound is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='agent_activity_events'
      AND column_name='detail' AND data_type='jsonb'
  ) THEN
    RAISE EXCEPTION 'activity detail column is missing';
  END IF;
  SELECT pg_get_functiondef(
    'public.commit_agent_chat_assistant_turn(uuid,integer,uuid,uuid,bigint,jsonb,text,uuid,jsonb,jsonb,uuid,text,text,timestamptz,jsonb,uuid)'::regprocedure
  ) INTO v_commit_definition;
  IF strpos(v_commit_definition, 'clock_timestamp()') = 0
     OR strpos(v_commit_definition, '''response_ready''') = 0 THEN
    RAISE EXCEPTION 'assistant commit must timestamp its message at commit and append response_ready';
  END IF;
END;
$test$;

ROLLBACK;
