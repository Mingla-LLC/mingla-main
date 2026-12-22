-- #4943 step B slice B8 (20290314104943): "is anything due?" guards on two class C
-- cron jobs, in shadow. Runs after the full chain; BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-B8-GUARD-NEVER-NARROWER | issue #4943 | a guarded job's due predicate (issue_4943_b8_job_due) says due whenever its edge function would find work: a row exactly at the function's boundary is due, every eligible arm (retry ladder, deferred, orphan pending, unreached-buyer alert; pending recording) is covered, and an unknown job or a guard error is due.
-- MINGLA-INVARIANT: I-4943-B8-SHADOW-UNTIL-SWITCHED | issue #4943 | with admin_config issue_4943_due_guard_enforce:<jobname> absent or anything but jsonb true, a guarded job makes its HTTP call on every run exactly as before and only records the verdict; only jsonb true skips the call, and only when nothing is due.
-- MINGLA-INVARIANT: I-4943-B8-CLOCK-KEPT | issue #4943 | a guarded job keeps its schedule and active flag (registry drift stays empty); its command is its exact previous statement plus WHERE public.issue_4943_b8_due_guard('<jobname>'), and prior_command keeps the old text for rollback.
--
-- FAILS-ON-REVERT: narrow any predicate (drop an arm, < for <=, drop the 60 s
-- lookahead, add a condition the function does not have) and the matching DUE-*
-- check fails; make the switch read anything but jsonb true, or skip the call in
-- shadow, and SW-* fails; drop the migration and G-0 raises.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943b8_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B8 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- The verdict the guard computes now (same clock and lookahead as the guard).
CREATE FUNCTION public.t4943b8_due(p_job text)
RETURNS boolean LANGUAGE sql AS $f$
  SELECT public.issue_4943_b8_job_due(p_job, now(), now() + interval '60 seconds');
$f$;

-- ── G-0 objects, switches, registry ─────────────────────────────────────────
SELECT public.t4943b8_ok(
  to_regclass('public.ops_cron_due_guards') IS NOT NULL
  AND to_regclass('public.ops_cron_due_guard_runs') IS NOT NULL
  AND to_regprocedure('public.issue_4943_b8_job_due(text,timestamptz,timestamptz)') IS NOT NULL
  AND to_regprocedure('public.issue_4943_b8_due_guard(text)') IS NOT NULL
  AND to_regprocedure('public.issue_4943_b8_settle_due_guard_runs(text)') IS NOT NULL
  AND to_regprocedure('public.issue_4943_b8_guarded_command(text,text)') IS NOT NULL
  AND to_regprocedure('public.issue_4943_due_guard_shadow(integer)') IS NOT NULL,
  'G-0 guard tables and functions exist');

SELECT public.t4943b8_ok(
  (SELECT array_agg(jobname ORDER BY jobname) FROM public.ops_cron_due_guards)
    = ARRAY['issue_4847_recording_retry', 'orch_0788_notification_retry_sweeper']
  AND (SELECT count(*) FROM public.admin_config
        WHERE key IN ('issue_4943_due_guard_enforce:issue_4847_recording_retry',
                      'issue_4943_due_guard_enforce:orch_0788_notification_retry_sweeper')
          AND value = 'false'::jsonb) = 2,
  'G-1 exactly the two jobs are guarded and both switches start OFF');

SELECT public.t4943b8_ok(
  (SELECT count(*) FROM public.ops_cron_registry
    WHERE owner_migration = '20290314104943_issue_4943_b8_due_guards.sql' AND class = 'C' AND NOT money AND active
      AND ((jobname = 'orch_0788_notification_retry_sweeper' AND schedule = '1,6,11,16,21,26,31,36,41,46,51,56 * * * *')
        OR (jobname = 'issue_4847_recording_retry' AND schedule = '*/5 * * * *'))) = 2
  AND NOT EXISTS (SELECT 1 FROM public.issue_4943_cron_registry_drift() d
                  WHERE d.jobname IN ('orch_0788_notification_retry_sweeper', 'issue_4847_recording_retry')
                    AND d.problem <> 'missing'),
  'G-2 registry rows keep schedule, class C, non-money and active; no schedule or active drift');

-- Every guarded job present here: its command = guarded(prior), schedule unchanged.
SELECT public.t4943b8_ok(
  NOT EXISTS (
    SELECT 1 FROM cron.job j JOIN public.ops_cron_due_guards g USING (jobname)
    WHERE g.prior_command IS NULL
       OR j.command <> public.issue_4943_b8_guarded_command(j.jobname, g.prior_command)
       OR j.command <> regexp_replace(g.prior_command, '[[:space:];]+$', '')
                       || E'\n  WHERE public.issue_4943_b8_due_guard(' || quote_literal(j.jobname) || ')'
       OR strpos(j.command, g.function_path) = 0)
  AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'orch_0788_notification_retry_sweeper'
              AND schedule = '1,6,11,16,21,26,31,36,41,46,51,56 * * * *' AND active
              AND command LIKE '%WHERE public.issue_4943_b8_due_guard(''orch_0788_notification_retry_sweeper'')'),
  'G-3 each scheduled guarded job runs its exact previous statement plus the guard, on the same clock');

-- ── CMD: the rewrite accepts one HTTP SELECT and nothing else ────────────────
CREATE TEMP TABLE t4943b8_m49(cmd text) ON COMMIT DROP;
INSERT INTO t4943b8_m49 VALUES ($job$SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/call-recording-fetch',
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)$job$);
SELECT public.t4943b8_ok(
  (SELECT public.issue_4943_b8_guarded_command('issue_4847_recording_retry', cmd) = cmd || E'\n  WHERE public.issue_4943_b8_due_guard(''issue_4847_recording_retry'')'
     FROM t4943b8_m49)
  AND (SELECT public.issue_4943_b8_guarded_command('issue_4847_recording_retry', cmd || E';\n  ') = cmd || E'\n  WHERE public.issue_4943_b8_due_guard(''issue_4847_recording_retry'')'
     FROM t4943b8_m49)
  AND (SELECT public.issue_4943_b8_guarded_command('x', public.issue_4943_b8_guarded_command('x', cmd))
            = public.issue_4943_b8_guarded_command('x', cmd) FROM t4943b8_m49),
  'CMD-1 the M49 command gains only the WHERE clause (trailing ; and space dropped); re-guarding is a no-op');

DO $d$
DECLARE
  v_bad text[] := ARRAY[
    'SELECT 1',
    'SELECT net.http_post(url := ''http://x/functions/v1/a''); SELECT 2',
    'SELECT net.http_post(url := ''http://x/functions/v1/a'') FROM pg_class',
    'SELECT net.http_post(url := ''http://x/functions/v1/a'') WHERE false',
    'SELECT net.http_post(url := ''http://x/functions/v1/a'' -- c' || E'\n' || ')',
    'SELECT net.http_post(url := $u$http://x$u$)',
    'SELECT net.http_post(url := ''http://x/functions/v1/a)'''];
  v text;
  v_refused integer := 0;
BEGIN
  FOREACH v IN ARRAY v_bad LOOP
    BEGIN
      PERFORM public.issue_4943_b8_guarded_command('x', v);
    EXCEPTION WHEN OTHERS THEN
      v_refused := v_refused + 1;
    END;
  END LOOP;
  PERFORM public.t4943b8_ok(v_refused = array_length(v_bad, 1),
    'CMD-2 refuses anything but one SELECT of one HTTP call (second statement, FROM, WHERE, comment, dollar quote, unbalanced)');
END
$d$;

-- ── Fixtures: an empty world (triggers and FK checks off while seeding) ─────
SET LOCAL session_replication_role = replica;
DELETE FROM public.issue_4422_unreached_guest_alerts;
DELETE FROM public.ticket_order_notifications;
UPDATE public.crm_calls SET recording_status = 'none' WHERE recording_status = 'pending';
SET LOCAL session_replication_role = origin;

CREATE FUNCTION public.t4943b8_note(p_status text, p_attempts integer, p_created timestamptz, p_updated timestamptz,
                                    p_next timestamptz DEFAULT NULL, p_order uuid DEFAULT gen_random_uuid())
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_id uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.ticket_order_notifications
    (order_id, event_id, channel, recipient, status, idempotency_key, attempt_count, created_at, updated_at, next_attempt_at)
  VALUES (p_order, gen_random_uuid(), 'email', 't4943b8@example.test', p_status, 't4943b8:' || gen_random_uuid(),
          p_attempts, p_created, p_updated, p_next)
  RETURNING id INTO v_id;
  SET LOCAL session_replication_role = origin;
  RETURN v_id;
END
$f$;

CREATE FUNCTION public.t4943b8_clear() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.ticket_order_notifications;
  DELETE FROM public.issue_4422_unreached_guest_alerts;
  SET LOCAL session_replication_role = origin;
END
$f$;

-- ── DUE: notification retry sweeper ──────────────────────────────────────────
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-A0 nothing in the table: not due');

-- failed_retryable: due when updated_at + 2^attempts min <= now + 60 s.
SELECT public.t4943b8_note('failed_retryable', 1, now() - interval '1 hour', now() + interval '60 seconds' - interval '120 seconds');
SELECT public.t4943b8_ok(public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-A1 failed_retryable, attempt 1, exactly at its 2-minute backoff: due');
SELECT public.t4943b8_clear();
SELECT public.t4943b8_note('failed_retryable', 1, now() - interval '1 hour', now() + interval '60 seconds' - interval '120 seconds' + interval '1 millisecond');
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-A2 failed_retryable 1 ms short of its backoff: not due');
SELECT public.t4943b8_clear();
SELECT public.t4943b8_note('failed_retryable', 0, now() - interval '1 hour', now());
SELECT public.t4943b8_ok(public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-A3 failed_retryable, attempt 0, updated now: due within the 60 s lookahead (its backoff is 60 s)');
SELECT public.t4943b8_clear();
SELECT public.t4943b8_note('failed_retryable', 2, now() - interval '1 hour', now() + interval '60 seconds' - interval '240 seconds');
SELECT public.t4943b8_ok(public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-A4 failed_retryable, attempt 2, exactly at its 4-minute backoff: due');
SELECT public.t4943b8_clear();
SELECT public.t4943b8_note('failed_retryable', 3, now() - interval '1 day', now() - interval '1 day');
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-A5 failed_retryable with 3 attempts (the cap): not due');
SELECT public.t4943b8_clear();

-- deferred: due when next_attempt_at <= now + 60 s; never without a deadline.
SELECT public.t4943b8_note('deferred', 0, now() - interval '1 hour', now() - interval '1 hour', now() + interval '60 seconds');
SELECT public.t4943b8_ok(public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-B1 deferred exactly at its deadline: due');
SELECT public.t4943b8_clear();
SELECT public.t4943b8_note('deferred', 0, now() - interval '1 hour', now() - interval '1 hour', now() + interval '60 seconds' + interval '1 millisecond');
SELECT public.t4943b8_note('deferred', 0, now() - interval '1 hour', now() - interval '1 hour', NULL);
SELECT public.t4943b8_note('deferred', 3, now() - interval '1 hour', now() - interval '1 hour', now() - interval '1 hour');
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-B2 deferred before its deadline, with no deadline, or at the attempt cap: not due');
SELECT public.t4943b8_clear();

-- pending: an orphan once 5 minutes old.
SELECT public.t4943b8_note('pending', 0, now() + interval '60 seconds' - interval '300 seconds', now());
SELECT public.t4943b8_ok(public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-C1 pending exactly 5 minutes old (at the lookahead): due');
SELECT public.t4943b8_clear();
SELECT public.t4943b8_note('pending', 0, now() + interval '60 seconds' - interval '300 seconds' + interval '1 millisecond', now());
SELECT public.t4943b8_note('sent', 0, now() - interval '1 day', now() - interval '1 day');
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-C2 pending younger than 5 minutes, and a sent row: not due');
SELECT public.t4943b8_clear();

-- Unreached buyer alert (issue_4422_claim_unreached_guest_alerts, ticket).
CREATE TEMP TABLE t4943b8_o(k text PRIMARY KEY, id uuid) ON COMMIT DROP;
INSERT INTO t4943b8_o VALUES ('a', gen_random_uuid());
SELECT public.t4943b8_note('failed_terminal', 1, now() - interval '14 days' + interval '1 millisecond', now(), NULL, (SELECT id FROM t4943b8_o WHERE k = 'a'));
SELECT public.t4943b8_note('skipped', 0, now() - interval '1 day', now(), NULL, (SELECT id FROM t4943b8_o WHERE k = 'a'));
SELECT public.t4943b8_ok(public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-D1 an order with a failed_terminal row just inside 14 days and nothing in flight: due (its alert is owed)');

SET LOCAL session_replication_role = replica;
INSERT INTO public.issue_4422_unreached_guest_alerts(source, subject_id) SELECT 'ticket', id FROM t4943b8_o WHERE k = 'a';
SET LOCAL session_replication_role = origin;
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-D2 the same order already alerted: not due');
SET LOCAL session_replication_role = replica;
DELETE FROM public.issue_4422_unreached_guest_alerts;
INSERT INTO public.issue_4422_unreached_guest_alerts(source, subject_id) SELECT 'rsvp', id FROM t4943b8_o WHERE k = 'a';
SET LOCAL session_replication_role = origin;
SELECT public.t4943b8_ok(public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-D3 an RSVP alert with the same id does not count: due');

SELECT public.t4943b8_note('sent', 0, now() - interval '1 day', now(), NULL, (SELECT id FROM t4943b8_o WHERE k = 'a'));
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-D4 a sibling row was sent (buyer reached): not due');
SELECT public.t4943b8_clear();

INSERT INTO t4943b8_o VALUES ('b', gen_random_uuid());
SELECT public.t4943b8_note('failed_terminal', 1, now() - interval '1 day', now(), NULL, (SELECT id FROM t4943b8_o WHERE k = 'b'));
SELECT public.t4943b8_note('failed_terminal', 1, now() - interval '14 days', now(), NULL, (SELECT id FROM t4943b8_o WHERE k = 'b'));
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-D5 an order whose first row is 14 days old: not due');

-- The guard and the real claim agree on the alert arm (claim runs last: it writes the ledger).
SELECT public.t4943b8_clear();
INSERT INTO t4943b8_o VALUES ('c', gen_random_uuid());
SELECT public.t4943b8_note('failed_terminal', 1, now() - interval '2 days', now(), NULL, (SELECT id FROM t4943b8_o WHERE k = 'c'));
-- (separate statements: a STABLE predicate sees its statement's snapshot)
SELECT public.t4943b8_ok(public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-D6a an order the claim would alert: due');
SELECT public.t4943b8_ok((SELECT count(*) FROM public.issue_4422_claim_unreached_guest_alerts('ticket', 50)) = 1,
  'DUE-D6b issue_4422_claim_unreached_guest_alerts does claim that order');
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper'),
  'DUE-D6c after the claim: not due');
SELECT public.t4943b8_clear();

-- ── DUE: call recording retry ────────────────────────────────────────────────
CREATE FUNCTION public.t4943b8_call(p_status text, p_ref text, p_tries integer)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_id uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.crm_calls (provider, provider_call_id, direction, started_at, answered, recording_status, recording_ref, recording_tries)
  VALUES ('pressone', 't4943b8-' || gen_random_uuid(), 'outbound', now() - interval '1 hour', true, p_status, p_ref, p_tries)
  RETURNING id INTO v_id;
  SET LOCAL session_replication_role = origin;
  RETURN v_id;
END
$f$;

SELECT public.t4943b8_call('pending', NULL, 0);
SELECT public.t4943b8_call('pending', 'rec-cap', 3);
SELECT public.t4943b8_call('failed', 'rec-failed', 1);
SELECT public.t4943b8_call('stored', 'rec-stored', 1);
SELECT public.t4943b8_ok(
  NOT public.t4943b8_due('issue_4847_recording_retry')
  AND jsonb_array_length(public.crm_calls_recordings_due(10) -> 'calls') = 0,
  'DUE-R1 pending with no ref, pending at the 3-try cap, failed and stored: not due (and the function finds none)');
SELECT public.t4943b8_call('pending', 'rec-due', 2);
SELECT public.t4943b8_ok(
  public.t4943b8_due('issue_4847_recording_retry')
  AND jsonb_array_length(public.crm_calls_recordings_due(10) -> 'calls') = 1,
  'DUE-R2 pending with a ref at 2 tries (the last allowed): due, and the function finds it');

SELECT public.t4943b8_ok(public.t4943b8_due('some_unguarded_job'), 'DUE-U an unknown job is always due');

-- ── SW: the switch ────────────────────────────────────────────────────────────
-- A guarded statement of the real shape, aimed at a closed local port.
CREATE FUNCTION public.t4943b8_run(p_job text, p_path text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE
  v_before bigint;
  v_url text := 'http://127.0.0.1:9' || p_path;
BEGIN
  SELECT count(*) INTO v_before FROM net.http_request_queue WHERE url = v_url;
  EXECUTE public.issue_4943_b8_guarded_command(p_job,
    'SELECT net.http_post(url := ' || quote_literal(v_url) || ', headers := ''{}''::jsonb, body := ''{}''::jsonb, timeout_milliseconds := 1000);');
  RETURN (SELECT count(*) FROM net.http_request_queue WHERE url = v_url) - v_before;
END
$f$;

-- Nothing is due for either job now (recording row 'rec-due' cleared below).
UPDATE public.crm_calls SET recording_status = 'none' WHERE recording_ref = 'rec-due';
SELECT public.t4943b8_ok(NOT public.t4943b8_due('orch_0788_notification_retry_sweeper') AND NOT public.t4943b8_due('issue_4847_recording_retry'),
  'SW-0 nothing due for either job');

DELETE FROM public.ops_cron_due_guard_runs;
SELECT public.t4943b8_ok(
  public.t4943b8_run('orch_0788_notification_retry_sweeper', '/functions/v1/notification-retry-sweeper') = 1
  AND public.t4943b8_run('issue_4847_recording_retry', '/functions/v1/call-recording-fetch') = 1,
  'SW-1a switch OFF (shadow), nothing due: the HTTP call is still made');
SELECT public.t4943b8_ok((SELECT count(*) FROM public.ops_cron_due_guard_runs WHERE NOT due AND NOT enforced AND called) = 2,
  'SW-1b ... and the verdict "not due" is recorded for both runs');

DELETE FROM public.admin_config WHERE key = 'issue_4943_due_guard_enforce:orch_0788_notification_retry_sweeper';
INSERT INTO public.admin_config(key, value) VALUES ('issue_4943_due_guard_enforce:issue_4847_recording_retry', '"true"'::jsonb)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
SELECT public.t4943b8_ok(
  public.t4943b8_run('orch_0788_notification_retry_sweeper', '/functions/v1/notification-retry-sweeper') = 1
  AND public.t4943b8_run('issue_4847_recording_retry', '/functions/v1/call-recording-fetch') = 1,
  'SW-2 a missing switch or the string "true" is OFF: the call is made');

INSERT INTO public.admin_config(key, value) VALUES
  ('issue_4943_due_guard_enforce:orch_0788_notification_retry_sweeper', 'true'::jsonb),
  ('issue_4943_due_guard_enforce:issue_4847_recording_retry', 'true'::jsonb)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
DELETE FROM public.ops_cron_due_guard_runs;
SELECT public.t4943b8_ok(
  public.t4943b8_run('orch_0788_notification_retry_sweeper', '/functions/v1/notification-retry-sweeper') = 0
  AND public.t4943b8_run('issue_4847_recording_retry', '/functions/v1/call-recording-fetch') = 0,
  'SW-3a switch ON, nothing due: no HTTP call');
SELECT public.t4943b8_ok((SELECT count(*) FROM public.ops_cron_due_guard_runs WHERE NOT due AND enforced AND NOT called) = 2,
  'SW-3b ... and both skipped runs are still recorded');

SELECT public.t4943b8_note('pending', 0, now() - interval '10 minutes', now());
UPDATE public.crm_calls SET recording_status = 'pending' WHERE recording_ref = 'rec-due';
SELECT public.t4943b8_ok(
  public.t4943b8_run('orch_0788_notification_retry_sweeper', '/functions/v1/notification-retry-sweeper') = 1
  AND public.t4943b8_run('issue_4847_recording_retry', '/functions/v1/call-recording-fetch') = 1,
  'SW-4 switch ON, something due: the call is made');

-- The guard itself looks 60 s ahead: a retry that ripens within the minute is due.
SELECT public.t4943b8_clear();
SELECT public.t4943b8_note('failed_retryable', 0, now() - interval '1 hour', now());
SELECT public.t4943b8_ok(
  public.t4943b8_run('orch_0788_notification_retry_sweeper', '/functions/v1/notification-retry-sweeper') = 1,
  'SW-6 switch ON, a retry whose 60 s backoff ends within the lookahead: the call is made');

-- A guard that cannot read its predicate still lets the call through.
ALTER TABLE public.ticket_order_notifications RENAME TO t4943b8_hidden;
SELECT public.t4943b8_ok(
  public.t4943b8_run('orch_0788_notification_retry_sweeper', '/functions/v1/notification-retry-sweeper') = 1,
  'SW-5a switch ON and the predicate errors: treated as due, the call is made');
SELECT public.t4943b8_ok(EXISTS (SELECT 1 FROM public.ops_cron_due_guard_runs WHERE reason = 'guard_error' AND due AND called),
  'SW-5b ... recorded with reason guard_error');
ALTER TABLE public.t4943b8_hidden RENAME TO ticket_order_notifications;

-- ── SH: settle + shadow read ─────────────────────────────────────────────────
DELETE FROM public.ops_cron_due_guard_runs;
SET LOCAL session_replication_role = replica;
DELETE FROM public.issue_4422_unreached_guest_alerts;
SET LOCAL session_replication_role = origin;
-- Four past runs of the sweeper on pids 9101..9104, each with its tracked request and response:
--   9101 said due,     function claimed eligible 2       -> settled, claimed 2
--   9102 said not due, function claimed eligible 0       -> claimed 0
--   9103 said not due, function claimed eligible 0 but an unreached alert was written in that run -> MISS
--   9104 said not due, response not JSON                 -> unknown
INSERT INTO public.ops_cron_due_guard_runs(jobname, at, pid, due, enforced, called) VALUES
  ('orch_0788_notification_retry_sweeper', now() - interval '20 minutes', 9101, true, false, true),
  ('orch_0788_notification_retry_sweeper', now() - interval '15 minutes', 9102, false, false, true),
  ('orch_0788_notification_retry_sweeper', now() - interval '10 minutes', 9103, false, false, true),
  ('orch_0788_notification_retry_sweeper', now() - interval '5 minutes', 9104, false, false, true),
  ('orch_0788_notification_retry_sweeper', now() - interval '1 minute', 9105, false, false, true),
  ('issue_4847_recording_retry', now() - interval '5 minutes', 9201, false, false, true),
  ('issue_4847_recording_retry', now() - interval '10 minutes', 9202, true, false, true);
INSERT INTO public.ops_cron_http_requests(request_id, pid, url, at) VALUES
  (-9101, 9101, 'http://h/functions/v1/notification-retry-sweeper', now() - interval '20 minutes'),
  (-9102, 9102, 'http://h/functions/v1/notification-retry-sweeper', now() - interval '15 minutes'),
  (-9103, 9103, 'http://h/functions/v1/notification-retry-sweeper', now() - interval '10 minutes'),
  (-9104, 9104, 'http://h/functions/v1/notification-retry-sweeper', now() - interval '5 minutes'),
  (-9201, 9201, 'http://h/functions/v1/call-recording-fetch', now() - interval '5 minutes'),
  (-9202, 9202, 'http://h/functions/v1/call-recording-fetch', now() - interval '10 minutes');
INSERT INTO net._http_response(id, status_code, content_type, headers, content, timed_out, error_msg, created) VALUES
  (-9101, 200, 'application/json', '{}'::jsonb, '{"scanned":3,"eligible":2,"results":[]}', false, NULL, now()),
  (-9102, 200, 'application/json', '{}'::jsonb, '{"scanned":0,"eligible":0,"results":[]}', false, NULL, now()),
  (-9103, 200, 'application/json', '{}'::jsonb, '{"scanned":0,"eligible":0,"results":[]}', false, NULL, now()),
  (-9104, 502, 'text/html', '{}'::jsonb, '<html>bad gateway</html>', false, NULL, now()),
  (-9201, 200, 'application/json', '{}'::jsonb, '{"ok":true,"stored":0,"held":3,"why_not":"no_ceiling"}', false, NULL, now()),
  (-9202, 200, 'application/json', '{}'::jsonb, '{"ok":true,"stored":1,"failed":1}', false, NULL, now());
SET LOCAL session_replication_role = replica;
INSERT INTO public.issue_4422_unreached_guest_alerts(source, subject_id, alerted_at)
VALUES ('ticket', gen_random_uuid(), now() - interval '10 minutes' + interval '2 seconds');
SET LOCAL session_replication_role = origin;

SELECT public.issue_4943_b8_settle_due_guard_runs('orch_0788_notification_retry_sweeper');
SELECT public.issue_4943_b8_settle_due_guard_runs('issue_4847_recording_retry');
SELECT public.t4943b8_ok(
  (SELECT claimed FROM public.ops_cron_due_guard_runs WHERE pid = 9101) = 2
  AND (SELECT claimed FROM public.ops_cron_due_guard_runs WHERE pid = 9102) = 0
  AND (SELECT claimed FROM public.ops_cron_due_guard_runs WHERE pid = 9103) = 1
  AND (SELECT claimed IS NULL AND status_code = 502 AND settled_at IS NOT NULL FROM public.ops_cron_due_guard_runs WHERE pid = 9104)
  AND (SELECT settled_at IS NULL FROM public.ops_cron_due_guard_runs WHERE pid = 9105)
  AND (SELECT claimed = 3 AND request_id = -9201 FROM public.ops_cron_due_guard_runs WHERE pid = 9201)
  AND (SELECT claimed = 2 FROM public.ops_cron_due_guard_runs WHERE pid = 9202),
  'SH-1 settling joins each run to its request and response: eligible (+ alerts written in the run), stored+failed+held; non-JSON = unknown; a run under 3 minutes old waits');

SELECT public.t4943b8_ok(
  EXISTS (SELECT 1 FROM public.issue_4943_due_guard_shadow(168) s
          WHERE s.jobname = 'orch_0788_notification_retry_sweeper'
            AND s.runs = 5 AND s.said_due = 1 AND s.said_not_due = 4 AND s.settled = 4
            AND s.unknown_claim = 1 AND s.missed_work = 1 AND s.due_but_no_work = 0 AND s.enforced_now
            AND NOT s.safe_to_enforce)
  AND EXISTS (SELECT 1 FROM public.issue_4943_due_guard_shadow(168) s
          WHERE s.jobname = 'issue_4847_recording_retry' AND s.runs = 2 AND s.missed_work = 1),
  'SH-2 the shadow read counts verdicts and names a miss (said not due, function claimed work)');

INSERT INTO public.ops_cron_due_guard_runs(jobname, at, pid, due, enforced, called)
VALUES ('issue_4847_recording_retry', now() - interval '9 days', 9301, true, false, true);
SELECT public.issue_4943_b8_prune_due_guard_runs('issue_4847_recording_retry');
SELECT public.t4943b8_ok(NOT EXISTS (SELECT 1 FROM public.ops_cron_due_guard_runs WHERE pid = 9301),
  'SH-3 runs older than 8 days are pruned');

-- ── SAFE: safe_to_enforce only when the shadow really measured ─────────────
DELETE FROM public.ops_cron_due_guard_runs;
-- 7.3 days of settled runs every 5 minutes for the sweeper, all clean.
INSERT INTO public.ops_cron_due_guard_runs(jobname, at, pid, due, enforced, called, settled_at, claimed)
SELECT 'orch_0788_notification_retry_sweeper', now() - make_interval(mins => 5 * g), 1, g % 2 = 0, false, true, now(),
       CASE WHEN g % 2 = 0 THEN 1 ELSE 0 END
FROM generate_series(1, 2100) g;
SELECT public.t4943b8_ok(
  (SELECT safe_to_enforce AND missed_work = 0 AND unknown_not_due = 0 FROM public.issue_4943_due_guard_shadow(168)
    WHERE jobname = 'orch_0788_notification_retry_sweeper')
  AND NOT (SELECT safe_to_enforce FROM public.issue_4943_due_guard_shadow(168) WHERE jobname = 'issue_4847_recording_retry'),
  'SAFE-1 seven clean, settled days: safe; a job with no runs: not safe');
UPDATE public.ops_cron_due_guard_runs SET claimed = NULL WHERE id = (
  SELECT min(id) FROM public.ops_cron_due_guard_runs WHERE NOT due);
SELECT public.t4943b8_ok(
  (SELECT NOT safe_to_enforce AND unknown_not_due = 1 AND missed_work = 0 FROM public.issue_4943_due_guard_shadow(168)
    WHERE jobname = 'orch_0788_notification_retry_sweeper'),
  'SAFE-2 one "not due" run with an unknown claim: not safe (missed_work alone reads 0)');
UPDATE public.ops_cron_due_guard_runs SET claimed = 0 WHERE claimed IS NULL;
UPDATE public.ops_cron_due_guard_runs SET settled_at = NULL WHERE id IN (
  SELECT id FROM public.ops_cron_due_guard_runs ORDER BY id LIMIT 120);
SELECT public.t4943b8_ok(
  (SELECT NOT safe_to_enforce FROM public.issue_4943_due_guard_shadow(168) WHERE jobname = 'orch_0788_notification_retry_sweeper'),
  'SAFE-3 under 95 % of runs settled: not safe');
UPDATE public.ops_cron_due_guard_runs SET settled_at = now();
DELETE FROM public.ops_cron_due_guard_runs WHERE at < now() - interval '6 days';
SELECT public.t4943b8_ok(
  (SELECT NOT safe_to_enforce FROM public.issue_4943_due_guard_shadow(168) WHERE jobname = 'orch_0788_notification_retry_sweeper'),
  'SAFE-4 under 7 days of runs: not safe');

-- ── PRUNE runs even when settle fails ────────────────────────────────────────
DELETE FROM public.ops_cron_due_guard_runs;
INSERT INTO public.ops_cron_due_guard_runs(jobname, at, pid, due, enforced, called)
VALUES ('issue_4847_recording_retry', now() - interval '9 days', 9401, true, false, true);
ALTER TABLE public.ops_cron_http_requests RENAME TO t4943b8_hidden_requests;
SELECT public.t4943b8_ok(public.issue_4943_b8_due_guard('issue_4847_recording_retry'),
  'PRUNE-1a the guard still answers while settle cannot read the request log');
ALTER TABLE public.t4943b8_hidden_requests RENAME TO ops_cron_http_requests;
SELECT public.t4943b8_ok(NOT EXISTS (SELECT 1 FROM public.ops_cron_due_guard_runs WHERE pid = 9401),
  'PRUNE-1b ... and the 9-day-old run was pruned anyway');

-- ── ROLLBACK refuses an unexpected prior command ─────────────────────────────
CREATE TEMP TABLE t4943b8_cmd AS SELECT jobname, command FROM cron.job;
UPDATE public.ops_cron_due_guards SET prior_command = 'SELECT 1' WHERE jobname = 'orch_0788_notification_retry_sweeper';
DO $d$
DECLARE v_refused boolean := false;
BEGIN
  BEGIN
    PERFORM public.issue_4943_b8_rollback_due_guards();
  EXCEPTION WHEN OTHERS THEN
    v_refused := SQLERRM LIKE '%rollback refused%';
  END;
  PERFORM public.t4943b8_ok(v_refused, 'RB-1 rollback refuses when prior_command md5 is not production''s');
END
$d$;
SELECT public.t4943b8_ok(
  NOT EXISTS (SELECT 1 FROM cron.job j JOIN t4943b8_cmd c USING (jobname) WHERE j.command IS DISTINCT FROM c.command),
  'RB-2 ... and no job command changed');

-- ── ACL ──────────────────────────────────────────────────────────────────────
SELECT public.t4943b8_ok(
  NOT has_function_privilege('anon', 'public.issue_4943_b8_due_guard(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_4943_b8_due_guard(text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.issue_4943_due_guard_shadow(integer)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_4943_b8_job_due(text,timestamptz,timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.issue_4943_b8_settle_due_guard_runs(text)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.issue_4943_due_guard_shadow(integer)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.issue_4943_b8_due_guard(text)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.issue_4943_b8_settle_due_guard_runs(text)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.issue_4943_b8_prune_due_guard_runs(text)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.issue_4943_b8_rollback_due_guards()', 'EXECUTE')
  AND NOT has_column_privilege('service_role', 'public.ops_cron_due_guards', 'prior_command', 'UPDATE')
  AND NOT has_table_privilege('service_role', 'public.ops_cron_due_guards', 'INSERT,UPDATE,DELETE,TRUNCATE')
  AND NOT has_table_privilege('service_role', 'public.ops_cron_due_guard_runs', 'INSERT,UPDATE,DELETE,TRUNCATE')
  AND NOT has_table_privilege('anon', 'public.ops_cron_due_guard_runs', 'INSERT,UPDATE,DELETE,TRUNCATE')
  AND has_table_privilege('service_role', 'public.ops_cron_due_guard_runs', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.ops_cron_due_guard_runs', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.ops_cron_due_guards', 'SELECT')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ops_cron_due_guard_runs'::regclass)
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ops_cron_due_guards'::regclass),
  'ACL-1 guard, predicate and settle are not callable by app roles; shadow read is service_role only; RLS on');

ROLLBACK;
