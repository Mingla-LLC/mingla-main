-- MINGLA-INVARIANT: I-ARI-4637-ROLLOUTS-INERT | issue #4637 | As seeded (a fresh replay), every delivery wave has exactly one candidate runtime and one zero-percent rollout (production may since have piloted one, e.g. the #4599 w2 routing pilot, 20290111004599); replay is idempotent and never overwrites an operator's runtime or rollout state.
-- MINGLA-INVARIANT: I-ARI-POST-APPROVAL-FAILURE-CASED | issue #4637 | A failed post-approval continuation opens one high-severity quality case on the exact originating owner turn, including under confirmation replay.
-- MINGLA-INVARIANT: I-ARI-4637-HEALTH-COHORT-TRUTH | issue #4637 | Completion windows use each owner attempt's accepted time, including in-place retries, while empty-text rates count every durable assistant message including a nonempty stopped prefix.
\set ON_ERROR_STOP on
BEGIN;

DO $initial$
DECLARE
  v_keys text[] := ARRAY[
    'ari-4637-w1-tool-selection','ari-4637-w1-answers','ari-4637-w1-flows',
    'ari-4637-w1-batch','ari-4637-w1-memory','ari-4637-w2-activity',
    'ari-4637-w2-latency','ari-4637-w2-stream','ari-4637-w2-routing',
    'ari-4637-w3-shapes'
  ];
BEGIN
  IF (SELECT count(*) FROM public.ari_runtime_versions
      WHERE version_key=ANY(v_keys)) <> 10 THEN
    RAISE EXCEPTION 'M4 expected exactly ten runtime candidates';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.ari_runtime_versions
    WHERE version_key=ANY(v_keys)
      AND (status <> 'candidate'
        OR config_digest <> encode(sha256(convert_to(config::text,'UTF8')),'hex'))
  ) THEN
    RAISE EXCEPTION 'M4 runtime status or digest is wrong';
  END IF;
  IF (SELECT count(*) FROM public.ari_rollouts r
      JOIN public.ari_runtime_versions v ON v.id=r.runtime_version_id
      WHERE v.version_key=ANY(v_keys) AND r.rollout_key='issue-4637-default'
        AND r.status='draft' AND r.rollout_percent=0 AND r.audience='{}'::jsonb) <> 10 THEN
    RAISE EXCEPTION 'M4 rollouts are not exactly ten inert rows';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ari_runtime_versions
    WHERE version_key='ari-4637-w2-routing'
      AND config->>'daily_budget_micros'='20000000'
      AND config->>'deep_turns_per_brand_per_day'='20'
      AND config ? 'deep_model'
  ) THEN
    RAISE EXCEPTION 'M4 routing defaults are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ari_runtime_versions
    WHERE version_key='ari-4637-w2-activity'
      AND config#>>'{pace,first_word_floor_ms}'='5700'
      AND config#>>'{pace,short_floor_ms}'='2000'
  ) THEN
    RAISE EXCEPTION 'M4 activity pace defaults are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ari_rollouts r
    JOIN public.ari_runtime_versions v ON v.id=r.runtime_version_id
    WHERE v.version_key='ari_pace_legacy_hold'
      AND v.status='active' AND v.config->>'enabled'='true'
      AND r.rollout_key='issue-4637-legacy-client-safety'
      AND r.status='active' AND r.rollout_percent=100
      AND r.rollback_version_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'M4 legacy pace safety rollout is not active/rollbackable';
  END IF;
END;
$initial$;

UPDATE public.ari_runtime_versions
SET status='active', config=config || '{"operator_marker":"keep"}'::jsonb
WHERE version_key='ari-4637-w1-answers';
UPDATE public.ari_rollouts r
SET status='paused', rollout_percent=37,
    audience='{"brand_ids":["46370000-0000-4000-8000-000000000001"]}'::jsonb
FROM public.ari_runtime_versions v
WHERE r.runtime_version_id=v.id
  AND v.version_key='ari-4637-w1-answers'
  AND r.rollout_key='issue-4637-default';

COMMIT;

-- Slice 7 health, scenario conversion, digest and authority coverage. The
-- replay database is suite-owned; age existing measurements inside this
-- transaction so the hand-computed fixture is exact, then roll everything
-- back.
BEGIN;

UPDATE public.agent_turn_attempts
SET counted_at = now() - interval '200 days',
    accepted_at = now() - interval '200 days';
UPDATE public.agent_turn_attempt_history
SET accepted_at = now() - interval '200 days',
    terminal_at = now() - interval '200 days';
UPDATE public.ari_training_turns
SET created_at = now() - interval '200 days';
UPDATE public.agent_messages
SET created_at = now() - interval '200 days';

DO $no_data$
DECLARE
  v_empty jsonb := public.ari_health_window(7,true);
BEGIN
  IF v_empty#>>'{completion,accepted}' <> '0'
     OR v_empty#>'{completion,rate}' <> 'null'::jsonb
     OR v_empty#>'{timing_ms,complete,p50}' <> 'null'::jsonb
     OR v_empty#>'{cost_micros,mean}' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'M4 no-data health values must be zero counts/null rates %', v_empty;
  END IF;
END;
$no_data$;

INSERT INTO auth.users(id,email) VALUES
  ('46370000-0000-4000-8000-0000000000a1','health-a@example.test'),
  ('46370000-0000-4000-8000-0000000000b1','health-b@example.test'),
  ('46370000-0000-4000-8000-0000000000c1','health-admin@example.test'),
  ('46370000-0000-4000-8000-0000000000d1','health-boundary@example.test');
INSERT INTO public.admin_users(email,role,status)
VALUES ('health-admin@example.test','admin','active');
INSERT INTO public.creator_accounts(id,email)
VALUES ('46370000-0000-4000-8000-0000000000d1','health-boundary@example.test');

INSERT INTO public.brands(id,account_id,name,slug)
SELECT gen_random_uuid(),
       '46370000-0000-4000-8000-0000000000d1',
       'Boundary brand ' || n,
       'issue-4637-health-boundary-' || n
FROM generate_series(1,20) n;

INSERT INTO public.agent_conversations(id,user_id,title) VALUES
  ('46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','Health A'),
  ('46370000-0000-4000-8000-0000000000b2','46370000-0000-4000-8000-0000000000b1','Health B'),
  ('46370000-0000-4000-8000-0000000000c2','46370000-0000-4000-8000-0000000000c1','Health C');

INSERT INTO public.agent_messages(
  id,conversation_id,user_id,role,content,client_turn_id,
  prompt_version,model_version,created_at
) VALUES
  ('46370000-0000-4000-8000-000000000101','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','user','{"text":"A one"}','46370000-0000-4000-8000-000000000111','v45','fixture',now()-interval '3 days'),
  ('46370000-0000-4000-8000-000000000102','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','assistant','{"text":"answer"}','46370000-0000-4000-8000-000000000111','v45','fixture',now()-interval '3 days'+interval '1 second'),
  ('46370000-0000-4000-8000-000000000103','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','user','{"text":"A two"}','46370000-0000-4000-8000-000000000112','v45','fixture',now()-interval '2 days'),
  ('46370000-0000-4000-8000-000000000104','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','assistant','{"text":""}','46370000-0000-4000-8000-000000000112','v45','fixture',now()-interval '2 days'+interval '1 second'),
  ('46370000-0000-4000-8000-000000000105','46370000-0000-4000-8000-0000000000b2','46370000-0000-4000-8000-0000000000b1','user','{"text":"B one"}','46370000-0000-4000-8000-000000000113','v45','fixture',now()-interval '1 day'),
  ('46370000-0000-4000-8000-000000000106','46370000-0000-4000-8000-0000000000c2','46370000-0000-4000-8000-0000000000c1','user','{"text":"C one"}','46370000-0000-4000-8000-000000000114','v45','fixture',now()-interval '3 days'),
  ('46370000-0000-4000-8000-000000000107','46370000-0000-4000-8000-0000000000c2','46370000-0000-4000-8000-0000000000c1','assistant','{"text":"answer"}','46370000-0000-4000-8000-000000000114','v45','fixture',now()-interval '3 days'+interval '1 second'),
  ('46370000-0000-4000-8000-000000000108','46370000-0000-4000-8000-0000000000c2','46370000-0000-4000-8000-0000000000c1','user','{"text":"C two"}','46370000-0000-4000-8000-000000000115','v45','fixture',now()-interval '2 days'),
  ('46370000-0000-4000-8000-000000000109','46370000-0000-4000-8000-0000000000c2','46370000-0000-4000-8000-0000000000c1','assistant','{"text":"answer"}','46370000-0000-4000-8000-000000000115','v45','fixture',now()-interval '2 days'+interval '1 second'),
  ('46370000-0000-4000-8000-000000000110','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','user','{"text":"engine continuation"}','46370000-0000-4000-8000-000000000116','v45','fixture',now()-interval '1 day'),
  ('46370000-0000-4000-8000-000000000120','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','user','{"text":"stopped owner"}','46370000-0000-4000-8000-000000000117','v45','fixture',now()-interval '1 day'),
  ('46370000-0000-4000-8000-000000000122','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','assistant','{"text":"Partial answer before stop"}','46370000-0000-4000-8000-000000000117','v45','fixture',now()-interval '1 day'+interval '1 second'),
  ('46370000-0000-4000-8000-000000000121','46370000-0000-4000-8000-0000000000b2','46370000-0000-4000-8000-0000000000b1','user','{"text":"B stopped first day"}','46370000-0000-4000-8000-000000000118','v45','fixture',now()-interval '3 days');

INSERT INTO public.agent_turn_attempts(
  id,user_id,conversation_id,user_message_id,client_turn_id,
  request_digest,manifest_digest,status,origin,counted_at,accepted_at,
  terminal_at,updated_at
) VALUES
  ('46370000-0000-4000-8000-000000000201','46370000-0000-4000-8000-0000000000a1','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-000000000101','46370000-0000-4000-8000-000000000111',repeat('1',64),repeat('a',64),'completed','owner',now()-interval '3 days',now()-interval '3 days',now()-interval '3 days'+interval '2 seconds',now()),
  ('46370000-0000-4000-8000-000000000202','46370000-0000-4000-8000-0000000000a1','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-000000000103','46370000-0000-4000-8000-000000000112',repeat('2',64),repeat('b',64),'completed','owner',now()-interval '2 days',now()-interval '2 days',now()-interval '2 days'+interval '2 seconds',now()),
  ('46370000-0000-4000-8000-000000000203','46370000-0000-4000-8000-0000000000b1','46370000-0000-4000-8000-0000000000b2','46370000-0000-4000-8000-000000000105','46370000-0000-4000-8000-000000000113',repeat('3',64),repeat('c',64),'failed','owner',now()-interval '1 day',now()-interval '1 day',now()-interval '1 day'+interval '2 seconds',now()),
  ('46370000-0000-4000-8000-000000000204','46370000-0000-4000-8000-0000000000c1','46370000-0000-4000-8000-0000000000c2','46370000-0000-4000-8000-000000000106','46370000-0000-4000-8000-000000000114',repeat('4',64),repeat('d',64),'completed','owner',now()-interval '3 days',now()-interval '3 days',now()-interval '3 days'+interval '2 seconds',now()),
  ('46370000-0000-4000-8000-000000000205','46370000-0000-4000-8000-0000000000c1','46370000-0000-4000-8000-0000000000c2','46370000-0000-4000-8000-000000000108','46370000-0000-4000-8000-000000000115',repeat('5',64),repeat('e',64),'completed','owner',now()-interval '2 days',now()-interval '2 days',now()-interval '2 days'+interval '2 seconds',now()),
  ('46370000-0000-4000-8000-000000000206','46370000-0000-4000-8000-0000000000a1','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-000000000110','46370000-0000-4000-8000-000000000116',repeat('6',64),repeat('f',64),'completed','engine',now()-interval '1 day',now()-interval '1 day',now()-interval '1 day'+interval '2 seconds',now()),
  ('46370000-0000-4000-8000-000000000207','46370000-0000-4000-8000-0000000000a1','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-000000000120','46370000-0000-4000-8000-000000000117',repeat('7',64),repeat('0',64),'stopped','owner',now()-interval '1 day',now()-interval '1 day',now()-interval '1 day'+interval '2 seconds',now()),
  ('46370000-0000-4000-8000-000000000208','46370000-0000-4000-8000-0000000000b1','46370000-0000-4000-8000-0000000000b2','46370000-0000-4000-8000-000000000121','46370000-0000-4000-8000-000000000118',repeat('8',64),repeat('9',64),'stopped','owner',now()-interval '3 days',now()-interval '3 days',now()-interval '3 days'+interval '2 seconds',now());

-- One logical owner turn retried in place: both accepted attempts belong in
-- completion, while the one user message belongs in no-reply only once. Its
-- first claim predates the health windows, so the current retry must be
-- bucketed by its own accepted_at rather than the immutable counted_at.
UPDATE public.agent_turn_attempts
SET attempt_number=2,
    status='completed',
    error_code=NULL,
    counted_at=now()-interval '200 days',
    accepted_at=now()-interval '1 day'
WHERE id='46370000-0000-4000-8000-000000000203';
INSERT INTO public.agent_turn_attempt_history(
  attempt_id,user_id,conversation_id,client_turn_id,attempt_number,origin,
  status,error_code,accepted_at,terminal_at
) VALUES (
  '46370000-0000-4000-8000-000000000203',
  '46370000-0000-4000-8000-0000000000b1',
  '46370000-0000-4000-8000-0000000000b2',
  '46370000-0000-4000-8000-000000000113',1,'owner','failed','FIXTURE_RETRY',
  now()-interval '2 days',now()-interval '2 days'+interval '2 seconds'
);

INSERT INTO public.ari_training_turns(
  archive_conversation_key,source_user_id,source_conversation_id,
  source_user_message_id,source_assistant_message_id,
  sanitized_user_text,sanitized_assistant_text,attempt_status,
  first_progress_ms,first_word_shown_ms,complete_ms,
  estimated_cost_micros,route_tier,created_at
) VALUES
  ('46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-000000000101','46370000-0000-4000-8000-000000000102','A one','answer','completed',100,200,500,100,'quick',now()-interval '3 days'),
  ('46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-0000000000a1','46370000-0000-4000-8000-0000000000a2','46370000-0000-4000-8000-000000000103','46370000-0000-4000-8000-000000000104','A two','','completed',300,400,900,300,'deep',now()-interval '2 days'),
  ('46370000-0000-4000-8000-0000000000c2','46370000-0000-4000-8000-0000000000c1','46370000-0000-4000-8000-0000000000c2','46370000-0000-4000-8000-000000000106','46370000-0000-4000-8000-000000000107','C older','answer','completed',1000,1200,1500,1000,'deep',now()-interval '14 days');

INSERT INTO public.agent_pending_actions(
  id,user_id,conversation_id,origin_client_turn_id,tool_name,tool_args,
  status,source,server_proposed_at
) VALUES (
  '46370000-0000-4000-8000-000000000401',
  '46370000-0000-4000-8000-0000000000a1',
  '46370000-0000-4000-8000-0000000000a2',
  '46370000-0000-4000-8000-000000000111',
  'update_brand','{}'::jsonb,'executed','ari',clock_timestamp()
);

DO $post_approval_signal$
DECLARE
  v_first boolean;
  v_second boolean;
  v_training_id uuid;
BEGIN
  IF has_function_privilege(
       'authenticated',
       'public.ari_mark_pending_action_quality_signal(uuid,uuid,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'service_role',
       'public.ari_mark_pending_action_quality_signal(uuid,uuid,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'M4 post-approval quality signal grants are wrong';
  END IF;
  SET LOCAL ROLE service_role;
  v_first := public.ari_mark_pending_action_quality_signal(
    '46370000-0000-4000-8000-000000000401',
    '46370000-0000-4000-8000-0000000000a1',
    'action_continuation_failed'
  );
  v_second := public.ari_mark_pending_action_quality_signal(
    '46370000-0000-4000-8000-000000000401',
    '46370000-0000-4000-8000-0000000000a1',
    'action_continuation_failed'
  );
  RESET ROLE;
  SELECT id INTO v_training_id
  FROM public.ari_training_turns
  WHERE source_user_message_id='46370000-0000-4000-8000-000000000101';
  IF v_first IS DISTINCT FROM true OR v_second IS DISTINCT FROM false
     OR NOT EXISTS (
       SELECT 1 FROM public.ari_training_turns
       WHERE id=v_training_id
         AND signal_codes @> ARRAY['action_continuation_failed']::text[]
     )
     OR (SELECT count(*) FROM public.ari_quality_cases
         WHERE training_turn_id=v_training_id
           AND severity='high'
           AND signal_codes @> ARRAY['action_continuation_failed']::text[]) <> 1 THEN
    RAISE EXCEPTION 'M4 post-approval quality signal was not exact/idempotent';
  END IF;
END;
$post_approval_signal$;

DO $health$
DECLARE
  v_all jsonb := public.ari_health_window(7,false);
  v_out jsonb := public.ari_health_window(7,true);
  v_all_28 jsonb := public.ari_health_window(28,false);
BEGIN
  IF public.ari_health_user_is_outside_host('46370000-0000-4000-8000-0000000000c1')
     OR public.ari_health_user_is_outside_host('46370000-0000-4000-8000-0000000000d1')
     OR NOT public.ari_health_user_is_outside_host('46370000-0000-4000-8000-0000000000a1') THEN
    RAISE EXCEPTION 'M4 outside-host boundary is wrong';
  END IF;
  IF v_all#>>'{completion,rate}' <> '0.8333'
     OR v_out#>>'{completion,rate}' <> '0.7500'
     OR v_all#>>'{second_day_return,rate}' <> '1.0000'
     OR v_out#>>'{second_day_return,rate}' <> '1.0000'
     OR v_all#>>'{no_reply,rate}' <> '0.2000'
     OR v_out#>>'{no_reply,rate}' <> '0.3333'
     OR v_all#>>'{empty_text,rate}' <> '0.2000'
     OR v_out#>>'{empty_text,rate}' <> '0.3333' THEN
    RAISE EXCEPTION 'M4 health rates wrong all=% outside=%', v_all, v_out;
  END IF;
  IF v_out#>>'{timing_ms,first_progress,p50}' <> '100'
     OR v_out#>>'{timing_ms,first_progress,p90}' <> '300'
     OR v_out#>>'{timing_ms,first_word,p50}' <> '200'
     OR v_out#>>'{timing_ms,first_word,p90}' <> '400'
     OR v_out#>>'{timing_ms,complete,p50}' <> '500'
     OR v_out#>>'{timing_ms,complete,p90}' <> '900'
     OR v_out#>>'{cost_micros,mean}' <> '200'
     OR v_out#>>'{cost_micros,p90}' <> '300' THEN
    RAISE EXCEPTION 'M4 health timing/cost wrong %', v_out;
  END IF;
  IF v_all#>>'{cost_micros,mean}' <> '200'
     OR v_all_28#>>'{cost_micros,mean}' <> '467'
     OR v_all_28#>>'{cost_micros,p90}' <> '1000' THEN
    RAISE EXCEPTION 'M4 7d/28d windows are not independent % %', v_all, v_all_28;
  END IF;
END;
$health$;

CREATE OR REPLACE FUNCTION pg_temp.issue4637_as_admin() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub','46370000-0000-4000-8000-0000000000c1',true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object(
    'sub','46370000-0000-4000-8000-0000000000c1',
    'role','authenticated',
    'email','health-admin@example.test'
  )::text,true);
END;
$$;

INSERT INTO public.ari_quality_cases(
  id,source_user_id,status,severity,title,redacted_summary,
  sanitized_transcript,signal_codes
) VALUES (
  '46370000-0000-4000-8000-000000000301',
  '46370000-0000-4000-8000-0000000000a1',
  'new','critical','Ari returned no answer','Sanitized summary',
  '[{"role":"user","text":"Please show the event settings"},{"role":"assistant","text":""}]'::jsonb,
  ARRAY['empty_reply']::text[]
);

DO $conversion$
DECLARE
  v_first jsonb;
  v_second jsonb;
  v_health jsonb;
BEGIN
  IF has_function_privilege('anon','public.ari_admin_quality_case_to_eval(uuid,text)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.ari_admin_quality_case_to_eval(uuid,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.ari_health_window(integer,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'M4 health/eval grants are wrong';
  END IF;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.issue4637_as_admin();
  v_health := public.ari_admin_quality_metrics(28)->'health';
  v_first := public.ari_admin_quality_case_to_eval(
    '46370000-0000-4000-8000-000000000301',
    'Creating a regression from sanitized evidence'
  );
  v_second := public.ari_admin_quality_case_to_eval(
    '46370000-0000-4000-8000-000000000301',
    'Confirming idempotent conversion'
  );
  IF v_health#>>'{7d,outside_hosts,completion,rate}' <> '0.7500'
     OR v_health#>>'{28d,all,completion,rate}' <> '0.8333' THEN
    RAISE EXCEPTION 'M4 admin health wrapper missing cohorts %', v_health;
  END IF;
  IF v_first->>'created' <> 'true'
     OR v_second->>'created' <> 'false'
     OR v_first->>'id' IS DISTINCT FROM v_second->>'id'
     OR v_first->>'scenario_key' !~ '^CASE-[0-9A-F]{12}$' THEN
    RAISE EXCEPTION 'M4 quality-case conversion is not idempotent % %', v_first, v_second;
  END IF;
  RESET ROLE;
  IF (SELECT status FROM public.ari_quality_cases
      WHERE id='46370000-0000-4000-8000-000000000301') <> 'evaluating'
     OR (SELECT input_fixture->>'message' FROM public.ari_evaluation_scenarios
         WHERE source_case_id='46370000-0000-4000-8000-000000000301') <>
        'Please show the event settings' THEN
    RAISE EXCEPTION 'M4 conversion did not preserve sanitized evidence/status';
  END IF;
END;
$conversion$;

DO $digest$
DECLARE
  v_digest jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  v_digest := public.ari_gap_weekly_digest(date_trunc('week',now())::date);
  RESET ROLE;
  IF (v_digest->>'new_quality_cases')::integer < 1
     OR jsonb_array_length(v_digest->'severe_cases') < 1
     OR v_digest#>>'{severe_cases,0,severity}' <> 'critical' THEN
    RAISE EXCEPTION 'M4 weekly digest omitted quality cases %', v_digest;
  END IF;
END;
$digest$;

ROLLBACK;
\ir ../20281207034637_issue_4637_ari_runtime_versions_and_health.sql

DO $replay$
BEGIN
  IF (SELECT count(*) FROM public.ari_runtime_versions
      WHERE version_key LIKE 'ari-4637-%') <> 10
     OR (SELECT status FROM public.ari_runtime_versions
         WHERE version_key='ari-4637-w1-answers') <> 'active'
     OR (SELECT config->>'operator_marker' FROM public.ari_runtime_versions
         WHERE version_key='ari-4637-w1-answers') <> 'keep' THEN
    RAISE EXCEPTION 'M4 replay mutated or duplicated runtime state';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ari_rollouts r
    JOIN public.ari_runtime_versions v ON v.id=r.runtime_version_id
    WHERE v.version_key='ari-4637-w1-answers'
      AND r.rollout_key='issue-4637-default' AND r.status='paused'
      AND r.rollout_percent=37
      AND r.audience->'brand_ids' ? '46370000-0000-4000-8000-000000000001'
  ) THEN
    RAISE EXCEPTION 'M4 replay overwrote operator rollout state';
  END IF;
END;
$replay$;

-- Restore the replay database because the migration's own COMMIT necessarily
-- ended the surrounding test transaction.
BEGIN;
UPDATE public.ari_runtime_versions
SET status='candidate',
    config=config-'operator_marker',
    config_digest=encode(sha256(convert_to((config-'operator_marker')::text,'UTF8')),'hex')
WHERE version_key='ari-4637-w1-answers';
UPDATE public.ari_rollouts r
SET status='draft', rollout_percent=0, audience='{}'::jsonb
FROM public.ari_runtime_versions v
WHERE r.runtime_version_id=v.id
  AND v.version_key='ari-4637-w1-answers'
  AND r.rollout_key='issue-4637-default';
COMMIT;
