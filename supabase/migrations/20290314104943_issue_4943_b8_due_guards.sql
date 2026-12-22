-- #4943 step B slice B8: "is anything due?" guards on two class C cron jobs,
-- shipped in SHADOW (log-only). No job changes what it does today.
--
-- WHY
-- Most class C clock jobs make an HTTP call to an edge function every few
-- minutes, and most of those calls find nothing to do. Where "is anything due?"
-- is a pure database question, the job can ask the database first and skip the
-- call when the answer is no. The clock stays: every job still runs on its
-- schedule (cron.job_run_details still shows a run every period).
--
-- JOBS GUARDED (found by NAME; ids differ between stacks)
--   orch_0788_notification_retry_sweeper -> notification-retry-sweeper
--     due when a ticket_order_notifications row is
--       failed_retryable, attempt_count < 3, updated_at + 2^attempt_count min <= T, or
--       deferred,         attempt_count < 3, next_attempt_at <= T, or
--       pending,          attempt_count < 3, created_at + 5 min <= T,
--     where T = now() + 60 s, or an order is owed its one "buyer not reached"
--     alert (issue_4422_claim_unreached_guest_alerts, source ticket).
--   issue_4847_recording_retry -> call-recording-fetch
--     due when a crm_calls row is recording_status pending, recording_ref set,
--     recording_tries < 3 (crm_calls_recordings_due).
-- Each predicate is the function's own selection, read from its code, or wider:
-- the guard may say "due" when the function then finds nothing, never the
-- reverse. T looks 60 s ahead because the function runs a moment after the
-- cron transaction (pg_net sends after commit), so a row that ripens in between
-- is still "due". Batch limits are ignored (wider).
--
-- WHAT
-- 1. public.ops_cron_due_guards: the guarded jobs, the function path each one
--    calls, and the job's command before this migration (the rollback).
-- 2. public.ops_cron_due_guard_runs: one row per guarded run: the verdict
--    (due / not due), whether the switch was on, whether the call was made, and
--    (filled in at the job's next run) the request id, HTTP status and the
--    function's own claimed work count, joined through the B1 request tracking
--    (ops_cron_http_requests: same backend pid, same transaction time) to
--    net._http_response. Kept 8 days, pruned by the guard itself.
-- 3. public.issue_4943_b8_job_due(jobname, now, at): the predicates (unknown
--    job = due).
-- 4. public.issue_4943_b8_due_guard(jobname): what the job command calls. It
--    settles earlier runs, evaluates the predicate, records the verdict and
--    returns whether the HTTP call goes ahead. It never blocks the call by
--    accident: an error anywhere = due.
-- 5. Per-job switch in admin_config, key 'issue_4943_due_guard_enforce:<jobname>'
--    (jsonb true/false; absent or anything but true = OFF). Seeded false.
--      OFF (default, SHADOW): the call is made every run, exactly as before;
--        only the verdict is recorded.
--      ON: a "not due" run makes no call (the run still happens and is logged).
-- 6. public.issue_4943_b8_guarded_command(jobname, command): adds the WHERE
--    clause to a single "SELECT <http call>(...)" statement and refuses any
--    other shape. Each job's command becomes
--      <its exact previous statement> WHERE public.issue_4943_b8_due_guard('<jobname>')
--    Schedule unchanged. Re-applying is a no-op for a job already guarded.
-- 7. public.issue_4943_due_guard_shadow(window_hours): per job, runs, verdicts,
--    and misses (guard said not due, function claimed work). Switch a job on only
--    after 7 days with misses = 0.
-- 8. The registry follows: both jobs' owner_migration is this file (schedule,
--    active, class and money unchanged, so issue_4943_cron_registry_drift()
--    stays empty).
--
-- NOT GUARDED (see #4943): money jobs (D-11), external-provider and campaign
-- jobs, pure SQL jobs (no HTTP call to skip), and issue_4111_enquiry_guest_digest
-- (already guarded in its own command).
--
-- TIMING: a row that changes state while a tick is running (after the guard
-- read it) is picked up on the next tick, exactly as the function itself would.
--
-- SWITCH ONE JOB ON only when the shadow read says safe_to_enforce (no miss, no
-- unknown claim on a "not due" run, >= 95 % of runs settled, >= 7 days of runs):
--   UPDATE public.admin_config SET value = 'true'::jsonb, updated_at = now()
--   WHERE key = 'issue_4943_due_guard_enforce:<jobname>'
--     AND (SELECT s.safe_to_enforce FROM public.issue_4943_due_guard_shadow(168) s
--          WHERE s.jobname = '<jobname>');
--   (0 rows updated = not safe yet.)
-- Instant off: set the value back to 'false'::jsonb.
--
-- ROLLBACK (as postgres):
--   SELECT public.issue_4943_b8_rollback_due_guards();
--   It checks md5(prior_command) of every guarded job against the production
--   md5 below and refuses (changes nothing) on any mismatch; otherwise it puts
--   each job's prior command back. Then DROP FUNCTION
--   public.issue_4943_b8_rollback_due_guards(), public.issue_4943_due_guard_shadow(integer),
--   public.issue_4943_b8_due_guard(text), public.issue_4943_b8_settle_due_guard_runs(text),
--   public.issue_4943_b8_prune_due_guard_runs(text),
--   public.issue_4943_b8_job_due(text, timestamptz, timestamptz),
--   public.issue_4943_b8_guarded_command(text, text);
--   DROP TABLE public.ops_cron_due_guard_runs, public.ops_cron_due_guards;
--   DELETE FROM public.admin_config WHERE key LIKE 'issue_4943_due_guard_enforce:%';
--   and restore both registry rows' owner_migration
--   (20280406024275_issue_4275_cron_stagger_more.sql, 20290123004847_issue_4847_m49_call_jobs.sql).
-- Production commands before this migration: md5 89f2d92522305bcb465f206ab43a5877
-- (orch_0788_notification_retry_sweeper, job 16) and 2c987cfa79594ac5de7351ceebbe0996
-- (issue_4847_recording_retry, job 166), read 2026-12-21; the prior_command column
-- holds them verbatim.

DO $precheck$
BEGIN
  IF to_regclass('public.ops_cron_registry') IS NULL OR to_regclass('public.ops_cron_http_requests') IS NULL THEN
    RAISE EXCEPTION '#4943 B8: the B1 cron registry and request tracking (20290309204943) must be applied first';
  END IF;
  -- The predicate tables (ticket_order_notifications, crm_calls,
  -- issue_4422_unreached_guest_alerts) are read only by plpgsql bodies, bound
  -- at first call, so filtered CI replays that skip their migrations still
  -- apply this one; a guard that cannot read its table says "due".
  IF to_regclass('public.admin_config') IS NULL THEN
    RAISE EXCEPTION '#4943 B8: public.admin_config (the switches) is missing';
  END IF;
END
$precheck$;

-- ── 1. Guarded jobs ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ops_cron_due_guards (
  jobname       text PRIMARY KEY,
  function_path text NOT NULL CHECK (function_path ~ '^/functions/v1/[a-z0-9-]+$'),
  prior_command text,
  guarded_at    timestamptz
);

COMMENT ON TABLE public.ops_cron_due_guards IS
  'Issue #4943 B8. Cron jobs whose HTTP call is guarded by issue_4943_b8_due_guard(jobname). prior_command = the job command '
  'before the guard (rollback: cron.alter_job(command := prior_command)). Switch: admin_config issue_4943_due_guard_enforce:<jobname>.';

ALTER TABLE public.ops_cron_due_guards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ops_cron_due_guards FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ops_cron_due_guards TO service_role;

INSERT INTO public.ops_cron_due_guards (jobname, function_path) VALUES
  ('orch_0788_notification_retry_sweeper', '/functions/v1/notification-retry-sweeper'),
  ('issue_4847_recording_retry', '/functions/v1/call-recording-fetch')
ON CONFLICT (jobname) DO NOTHING;

-- ── 2. Verdict log ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ops_cron_due_guard_runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  jobname     text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  pid         integer NOT NULL DEFAULT pg_backend_pid(),
  due         boolean NOT NULL,
  enforced    boolean NOT NULL,
  called      boolean NOT NULL,
  reason      text,
  settled_at  timestamptz,
  request_id  bigint,
  status_code integer,
  claimed     integer
);
CREATE INDEX IF NOT EXISTS ops_cron_due_guard_runs_job_at_idx ON public.ops_cron_due_guard_runs (jobname, at);

COMMENT ON TABLE public.ops_cron_due_guard_runs IS
  'Issue #4943 B8. One row per guarded cron run: verdict (due), switch state (enforced), whether the HTTP call was made (called), '
  'and, settled at the next run, the request id, HTTP status and the function''s own claimed work count (null = unknown). '
  'at = the cron transaction time, the same value ops_cron_http_requests.at records. Kept 8 days.';

ALTER TABLE public.ops_cron_due_guard_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ops_cron_due_guard_runs FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.ops_cron_due_guard_runs_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ops_cron_due_guard_runs TO service_role;

-- ── 3. The predicates ────────────────────────────────────────────────────────
-- p_now: the guard's clock (cutoffs that EXCLUDE work use it, so they are never
-- later than the function's). p_at: p_now plus the 60 s lookahead (thresholds
-- that INCLUDE work use it).
CREATE OR REPLACE FUNCTION public.issue_4943_b8_job_due(
  p_jobname text,
  p_now     timestamptz,
  p_at      timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_jobname = 'orch_0788_notification_retry_sweeper' THEN
    -- notification-retry-sweeper/logic.ts isEligible + the .in(status)/.lt(attempt_count, 3) query.
    RETURN EXISTS (
             SELECT 1 FROM public.ticket_order_notifications t
             WHERE t.status = 'failed_retryable' AND t.attempt_count < 3
               AND t.updated_at <= p_at - make_interval(secs => power(2, t.attempt_count) * 60))
        OR EXISTS (
             SELECT 1 FROM public.ticket_order_notifications t
             WHERE t.status = 'deferred' AND t.attempt_count < 3
               AND t.next_attempt_at IS NOT NULL AND t.next_attempt_at <= p_at)
        OR EXISTS (
             SELECT 1 FROM public.ticket_order_notifications t
             WHERE t.status = 'pending' AND t.attempt_count < 3
               AND t.created_at <= p_at - interval '300 seconds')
        -- alertUnreachedGuests(..., 'ticket') -> issue_4422_claim_unreached_guest_alerts('ticket'):
        -- an order with a failed_terminal row, no row still in flight or delivered, no row
        -- older than 14 days, and no alert yet.
        OR EXISTS (
             SELECT 1 FROM public.ticket_order_notifications t
             WHERE t.order_id IS NOT NULL AND t.status = 'failed_terminal'
               AND NOT EXISTS (
                 SELECT 1 FROM public.issue_4422_unreached_guest_alerts a
                 WHERE a.source = 'ticket' AND a.subject_id = t.order_id)
               AND NOT EXISTS (
                 SELECT 1 FROM public.ticket_order_notifications s
                 WHERE s.order_id = t.order_id
                   AND (s.status IN ('sent', 'delivered', 'pending', 'sending', 'deferred', 'failed_retryable')
                        OR s.created_at <= p_now - interval '14 days')));
  ELSIF p_jobname = 'issue_4847_recording_retry' THEN
    -- call-recording-fetch -> crm_calls_recordings_due.
    RETURN EXISTS (
      SELECT 1 FROM public.crm_calls c
      WHERE c.recording_status = 'pending' AND c.recording_ref IS NOT NULL AND c.recording_tries < 3);
  END IF;
  RETURN true;  -- a job with no predicate is always due
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b8_job_due(text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_b8_job_due(text, timestamptz, timestamptz) TO service_role;

COMMENT ON FUNCTION public.issue_4943_b8_job_due(text, timestamptz, timestamptz) IS
  'Issue #4943 B8. True when the guarded job''s function would find work at p_at (equal to or wider than the function''s own '
  'selection). Unknown job = true.';

-- ── 4a. Settle earlier runs: the function's own claimed count ────────────────
CREATE OR REPLACE FUNCTION public.issue_4943_b8_settle_due_guard_runs(p_jobname text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_settled integer;
BEGIN
  WITH todo AS (
    SELECT r.id, r.at, r.pid, r.called
    FROM public.ops_cron_due_guard_runs r
    WHERE r.jobname = p_jobname AND r.settled_at IS NULL AND r.at < now() - interval '3 minutes'
    ORDER BY r.at
    LIMIT 100
  ),
  req AS (
    SELECT DISTINCT ON (t.id) t.id, q.request_id
    FROM todo t
    JOIN public.ops_cron_due_guards g ON g.jobname = p_jobname
    JOIN public.ops_cron_http_requests q
      ON q.pid = t.pid AND q.at = t.at AND q.url LIKE '%' || g.function_path
    WHERE t.called
    ORDER BY t.id, q.request_id
  ),
  resp AS (
    SELECT q.id, q.request_id, h.status_code,
           CASE WHEN h.content IS NOT NULL AND pg_catalog.pg_input_is_valid(h.content, 'jsonb')
                THEN h.content::jsonb END AS body
    FROM req q
    LEFT JOIN net._http_response h ON h.id = q.request_id
  ),
  claimed AS (
    SELECT s.id, s.request_id, s.status_code,
           CASE
             WHEN s.status_code IS NULL OR s.status_code < 200 OR s.status_code >= 300
                  OR pg_catalog.jsonb_typeof(s.body) IS DISTINCT FROM 'object' THEN NULL
             WHEN p_jobname = 'orch_0788_notification_retry_sweeper' THEN
               CASE WHEN pg_catalog.jsonb_typeof(s.body -> 'eligible') = 'number'
                    THEN (s.body ->> 'eligible')::numeric::integer
                         + (SELECT count(*)::integer FROM public.issue_4422_unreached_guest_alerts a
                            WHERE a.source = 'ticket' AND a.alerted_at >= t.at AND a.alerted_at < t.at + interval '3 minutes')
               END
             WHEN p_jobname = 'issue_4847_recording_retry' THEN
               CASE WHEN pg_catalog.jsonb_typeof(s.body -> 'stored') = 'number'
                    THEN (s.body ->> 'stored')::numeric::integer
                         + CASE WHEN pg_catalog.jsonb_typeof(s.body -> 'failed') = 'number' THEN (s.body ->> 'failed')::numeric::integer ELSE 0 END
                         + CASE WHEN pg_catalog.jsonb_typeof(s.body -> 'held') = 'number' THEN (s.body ->> 'held')::numeric::integer ELSE 0 END
               END
           END AS n
    FROM resp s
    JOIN todo t ON t.id = s.id
  )
  UPDATE public.ops_cron_due_guard_runs r
  SET settled_at = now(), request_id = c.request_id, status_code = c.status_code, claimed = c.n
  FROM todo t
  LEFT JOIN claimed c ON c.id = t.id
  WHERE r.id = t.id;
  GET DIAGNOSTICS v_settled = ROW_COUNT;
  RETURN v_settled;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b8_settle_due_guard_runs(text) FROM PUBLIC, anon, authenticated, service_role;

-- Retention, on its own so a settle failure never stops it.
CREATE OR REPLACE FUNCTION public.issue_4943_b8_prune_due_guard_runs(p_jobname text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.ops_cron_due_guard_runs r
  WHERE r.jobname = p_jobname AND r.at < now() - interval '8 days';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b8_prune_due_guard_runs(text) FROM PUBLIC, anon, authenticated, service_role;

-- ── 4b. The guard the job command calls ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4943_b8_due_guard(p_jobname text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '100ms'
AS $function$
DECLARE
  v_due     boolean;
  v_reason  text;
  v_enforce boolean := false;
BEGIN
  BEGIN
    PERFORM public.issue_4943_b8_prune_due_guard_runs(p_jobname);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4943 B8: could not prune runs of %: %', p_jobname, SQLERRM;
  END;

  BEGIN
    PERFORM public.issue_4943_b8_settle_due_guard_runs(p_jobname);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4943 B8: could not settle runs of %: %', p_jobname, SQLERRM;
  END;

  BEGIN
    v_due := public.issue_4943_b8_job_due(p_jobname, now(), now() + interval '60 seconds');
  EXCEPTION WHEN OTHERS THEN
    v_due := NULL;
    v_reason := 'guard_error';
  END;
  v_due := coalesce(v_due, true);

  BEGIN
    SELECT c.value = 'true'::jsonb INTO v_enforce
    FROM public.admin_config c WHERE c.key = 'issue_4943_due_guard_enforce:' || p_jobname;
    v_enforce := coalesce(v_enforce, false);
  EXCEPTION WHEN OTHERS THEN
    v_enforce := false;
    v_reason := coalesce(v_reason, 'switch_error');
  END;

  BEGIN
    INSERT INTO public.ops_cron_due_guard_runs (jobname, due, enforced, called, reason)
    VALUES (p_jobname, v_due, v_enforce, v_due OR NOT v_enforce, v_reason);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4943 B8: could not record the verdict for %: %', p_jobname, SQLERRM;
  END;

  RETURN v_due OR NOT v_enforce;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b8_due_guard(text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.issue_4943_b8_due_guard(text) IS
  'Issue #4943 B8. Called in the WHERE clause of a guarded cron job. Records the verdict; returns true (make the call) when the '
  'job is due or its switch (admin_config issue_4943_due_guard_enforce:<jobname>) is not jsonb true. Any error = true.';

-- ── 5. The switches (off = shadow) ───────────────────────────────────────────
INSERT INTO public.admin_config (key, value, updated_at) VALUES
  ('issue_4943_due_guard_enforce:orch_0788_notification_retry_sweeper', 'false'::jsonb, now()),
  ('issue_4943_due_guard_enforce:issue_4847_recording_retry', 'false'::jsonb, now())
ON CONFLICT (key) DO NOTHING;

-- ── 6. The command rewrite ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4943_b8_guarded_command(p_jobname text, p_command text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $function$
DECLARE
  v_body  text;
  v_depth integer := 0;
  v_quote boolean := false;
  v_ch    text;
  i       integer;
BEGIN
  IF p_command IS NULL OR p_jobname IS NULL OR p_jobname !~ '^[A-Za-z0-9_-]+$' THEN
    RAISE EXCEPTION '#4943 B8: bad job name or command for %', p_jobname;
  END IF;
  IF strpos(p_command, 'issue_4943_b8_due_guard(') > 0 THEN
    RETURN p_command;  -- already guarded
  END IF;
  v_body := regexp_replace(p_command, '[[:space:];]+$', '');
  IF v_body !~* '^[[:space:]]*select[[:space:]]+net\.http_post[[:space:]]*\('
     OR strpos(v_body, '$') > 0 OR strpos(v_body, '--') > 0 OR strpos(v_body, '/*') > 0 THEN
    RAISE EXCEPTION '#4943 B8: % is not a single SELECT of one HTTP call; not guarded', p_jobname;
  END IF;
  -- The call's opening parenthesis must close exactly at the end: one statement,
  -- no FROM / WHERE / second statement after it.
  FOR i IN 1 .. length(v_body) LOOP
    v_ch := substr(v_body, i, 1);
    IF v_ch = '''' THEN
      v_quote := NOT v_quote;
    ELSIF NOT v_quote THEN
      IF v_ch = ';' THEN
        RAISE EXCEPTION '#4943 B8: % has more than one statement; not guarded', p_jobname;
      ELSIF v_ch = '(' THEN
        v_depth := v_depth + 1;
      ELSIF v_ch = ')' THEN
        v_depth := v_depth - 1;
        IF v_depth = 0 AND i < length(v_body) THEN
          RAISE EXCEPTION '#4943 B8: % has text after its HTTP call; not guarded', p_jobname;
        END IF;
      END IF;
    END IF;
  END LOOP;
  IF v_quote OR v_depth <> 0 THEN
    RAISE EXCEPTION '#4943 B8: % has unbalanced quotes or parentheses; not guarded', p_jobname;
  END IF;
  RETURN v_body || E'\n  WHERE public.issue_4943_b8_due_guard(' || quote_literal(p_jobname) || ')';
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b8_guarded_command(text, text) FROM PUBLIC, anon, authenticated, service_role;

DO $guard$
DECLARE
  v_job record;
  v_new text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE '#4943 B8: pg_cron unavailable; no job guarded';
    RETURN;
  END IF;
  FOR v_job IN
    SELECT g.jobname, g.function_path, j.jobid, j.command
    FROM public.ops_cron_due_guards g
    LEFT JOIN cron.job j ON j.jobname = g.jobname
    WHERE g.jobname IN ('orch_0788_notification_retry_sweeper', 'issue_4847_recording_retry')
    ORDER BY g.jobname
  LOOP
    IF v_job.jobid IS NULL THEN
      -- A stack without Vault rows never scheduled it (production has both).
      RAISE NOTICE '#4943 B8: % not scheduled here; nothing to guard', v_job.jobname;
      CONTINUE;
    END IF;
    IF strpos(v_job.command, v_job.function_path) = 0 THEN
      RAISE EXCEPTION '#4943 B8: % does not call %; not guarded', v_job.jobname, v_job.function_path;
    END IF;
    v_new := public.issue_4943_b8_guarded_command(v_job.jobname, v_job.command);
    IF v_new = v_job.command THEN
      CONTINUE;  -- already guarded (re-apply)
    END IF;
    UPDATE public.ops_cron_due_guards
    SET prior_command = coalesce(prior_command, v_job.command), guarded_at = now()
    WHERE jobname = v_job.jobname;
    PERFORM cron.alter_job(job_id := v_job.jobid, command := v_new);
  END LOOP;
END
$guard$;

-- ── 7. The shadow read ───────────────────────────────────────────────────────
-- safe_to_enforce is true only when the shadow actually measured: no miss, no
-- "not due" run whose claim is unknown, >= 95 % of runs settled, and runs
-- going back at least 7 days. A job with no measurements is never safe.
DROP FUNCTION IF EXISTS public.issue_4943_due_guard_shadow(integer);
CREATE FUNCTION public.issue_4943_due_guard_shadow(p_window_hours integer DEFAULT 168)
RETURNS TABLE (
  jobname           text,
  enforced_now      boolean,
  runs              bigint,
  said_due          bigint,
  said_not_due      bigint,
  skipped_calls     bigint,
  settled           bigint,
  unknown_claim     bigint,
  unknown_not_due   bigint,
  due_but_no_work   bigint,
  missed_work       bigint,
  last_missed_at    timestamptz,
  first_run_at      timestamptz,
  safe_to_enforce   boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH agg AS (
    SELECT g.jobname,
           coalesce((SELECT c.value = 'true'::jsonb FROM public.admin_config c
                     WHERE c.key = 'issue_4943_due_guard_enforce:' || g.jobname), false) AS enforced_now,
           count(r.id) AS runs,
           count(r.id) FILTER (WHERE r.due) AS said_due,
           count(r.id) FILTER (WHERE NOT r.due) AS said_not_due,
           count(r.id) FILTER (WHERE NOT r.called) AS skipped_calls,
           count(r.id) FILTER (WHERE r.settled_at IS NOT NULL) AS settled,
           count(r.id) FILTER (WHERE r.settled_at IS NOT NULL AND r.called AND r.claimed IS NULL) AS unknown_claim,
           count(r.id) FILTER (WHERE r.settled_at IS NOT NULL AND r.called AND NOT r.due AND r.claimed IS NULL) AS unknown_not_due,
           count(r.id) FILTER (WHERE r.due AND r.claimed = 0) AS due_but_no_work,
           count(r.id) FILTER (WHERE NOT r.due AND r.claimed > 0) AS missed_work,
           max(r.at) FILTER (WHERE NOT r.due AND r.claimed > 0) AS last_missed_at,
           (SELECT min(f.at) FROM public.ops_cron_due_guard_runs f WHERE f.jobname = g.jobname) AS first_run_at
    FROM public.ops_cron_due_guards g
    LEFT JOIN public.ops_cron_due_guard_runs r
      ON r.jobname = g.jobname AND r.at > now() - make_interval(hours => GREATEST(p_window_hours, 1))
    GROUP BY g.jobname
  )
  SELECT a.jobname, a.enforced_now, a.runs, a.said_due, a.said_not_due, a.skipped_calls, a.settled,
         a.unknown_claim, a.unknown_not_due, a.due_but_no_work, a.missed_work, a.last_missed_at, a.first_run_at,
         (a.runs > 0
          AND a.missed_work = 0
          AND a.unknown_not_due = 0
          AND a.settled >= 0.95 * a.runs
          AND a.first_run_at <= now() - interval '7 days')
  FROM agg a
  ORDER BY a.jobname;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_due_guard_shadow(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_due_guard_shadow(integer) TO service_role;

COMMENT ON FUNCTION public.issue_4943_due_guard_shadow(integer) IS
  'Issue #4943 B8. Per guarded job over the window: runs, verdicts, skipped calls, missed_work (guard said not due, function '
  'claimed work) and safe_to_enforce (no miss, no unknown claim on a not-due run, >= 95 % settled, >= 7 days of runs). '
  'Pass a window of at least 168 hours. Switch a job on only when safe_to_enforce.';

-- ── 7b. Rollback, refusing an unexpected prior command ───────────────────────
CREATE OR REPLACE FUNCTION public.issue_4943_b8_rollback_due_guards()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_row record;
  v_restored integer := 0;
BEGIN
  -- Check every row first: a single mismatch restores nothing.
  FOR v_row IN
    SELECT g.jobname, g.prior_command,
           CASE g.jobname
             WHEN 'orch_0788_notification_retry_sweeper' THEN '89f2d92522305bcb465f206ab43a5877'
             WHEN 'issue_4847_recording_retry' THEN '2c987cfa79594ac5de7351ceebbe0996'
           END AS expected_md5
    FROM public.ops_cron_due_guards g
    WHERE g.prior_command IS NOT NULL
  LOOP
    IF v_row.expected_md5 IS NULL OR md5(v_row.prior_command) <> v_row.expected_md5 THEN
      RAISE EXCEPTION '#4943 B8 rollback refused: prior_command of % has md5 %, expected %',
        v_row.jobname, md5(v_row.prior_command), coalesce(v_row.expected_md5, '(none)');
    END IF;
  END LOOP;
  FOR v_row IN
    SELECT j.jobid, g.prior_command
    FROM public.ops_cron_due_guards g JOIN cron.job j ON j.jobname = g.jobname
    WHERE g.prior_command IS NOT NULL
  LOOP
    PERFORM cron.alter_job(job_id := v_row.jobid, command := v_row.prior_command);
    v_restored := v_restored + 1;
  END LOOP;
  RETURN v_restored;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b8_rollback_due_guards() FROM PUBLIC, anon, authenticated, service_role;

-- ── 8. Registry: the command now lives here ──────────────────────────────────
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
  ('issue_4847_recording_retry', '*/5 * * * *', true, 'C', false, '20290314104943_issue_4943_b8_due_guards.sql', 'live'),
  ('orch_0788_notification_retry_sweeper', '1,6,11,16,21,26,31,36,41,46,51,56 * * * *', true, 'C', false, '20290314104943_issue_4943_b8_due_guards.sql', 'live')
ON CONFLICT (jobname) DO UPDATE
  SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
      money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
