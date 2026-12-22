-- #4943 step B slice B7a (20290314114943): ops/admin jobs know when a change needs them.
--   Guard jobs (refresh_admin_place_pool_mv, crm_reconcile_live): source writes leave one mark per
--   transaction; the cron command runs only when the guard finds a mark or the switch is off;
--   any guard error runs the job.
--   Kick job (issue_4238_ad_list_audience_removals_hourly): the dirty mark queues one pg_net kick
--   per 2 minutes; wakes inside the gap are logged; a wake error never fails the write.
--   Shadow: safe_to_enforce is false without 7 measured days, with low coverage or with a miss.
-- Runs after the full chain; BEGIN ... ROLLBACK (nothing is committed, so pg_net sends nothing).
-- Separate transactions are simulated by clearing the transaction-local flag
-- 'issue_4943.wake_<job>' (what a new transaction starts with).
--
-- MINGLA-INVARIANT: I-4943-B7A-ONE-MARK-PER-TXN | issue #4943 | every B7a trigger's WHEN tests the transaction-local flag issue_4943.wake_<job> first, so a transaction leaves at most one wake per job however many rows it writes.
-- MINGLA-INVARIANT: I-4943-B7A-GUARD-FAILS-OPEN | issue #4943 | issue_4943_b7a_wake_guard returns true (the job runs) unless the job's admin_config switch is jsonb true and no committed mark exists; any error returns true.
-- MINGLA-INVARIANT: I-4943-B7A-WAKE-NEVER-FAILS-WRITE | issue #4943 | a B7a mark or kick error is a WARNING; the source insert or update always commits, and a locked ops_wake_mark costs it at most 50 ms (lock_timeout).
-- MINGLA-INVARIANT: I-4943-B7A-ROLLBACK-MD5 | issue #4943 | issue_4943_b7a_rollback_wake_guards restores prior commands only when every prior_command matches the production md5; any mismatch restores nothing.
-- MINGLA-INVARIANT: I-4943-B7A-SAFE-NEEDS-A-WEEK | issue #4943 | safe_to_enforce is true only with 7 snapshot days, covered >= 90 % of expected, 0 misses and 0 unknown.
--
-- FAILS-ON-REVERT: without 20290314114943 W-0 raises (no ops_wake, no triggers, no guard).
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943b7a_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B7A FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

CREATE FUNCTION public.t4943b7a_next_txn(p_job text)
RETURNS void LANGUAGE sql AS $f$ SELECT set_config('issue_4943.wake_' || p_job, '', true) $f$;

CREATE FUNCTION public.t4943b7a_marks(p_job text)
RETURNS bigint LANGUAGE plpgsql AS $f$ BEGIN RETURN (SELECT count(*) FROM public.ops_wake_mark WHERE job_key = p_job); END $f$;

CREATE FUNCTION public.t4943b7a_kicks()
RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN
  RETURN (SELECT count(*) FROM public.ops_wake_log l JOIN net.http_request_queue q ON q.id = l.request_id
          WHERE l.job_key = 'issue_4238_ad_list_audience_removals_hourly' AND l.kicked);
END
$f$;

CREATE FUNCTION public.t4943b7a_enforce(p_job text, p_on boolean)
RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.admin_config (key, value, updated_at) VALUES ('issue_4943_wake_enforce:' || p_job, to_jsonb(p_on), now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
$f$;

-- ── Objects, privileges, the rewritten command ──────────────────────────────
-- [TEST-MOD-APPROVED #4943] B7c adds its own jobs and ops_wake_b7c_* triggers: count B7a's.
SELECT public.t4943b7a_ok(
  (SELECT count(*) FROM public.ops_wake WHERE job_key IN ('refresh_admin_place_pool_mv', 'crm_reconcile_live',
                                                          'issue_4238_ad_list_audience_removals_hourly')) = 3
  AND (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'ops\_wake\_%' AND tgname NOT LIKE 'ops\_wake\_b7c\_%' AND NOT tgisinternal) = 14
  AND to_regprocedure('public.issue_4943_b7a_wake_guard(text)') IS NOT NULL
  AND to_regprocedure('public.issue_4943_b7a_wake_shadow(integer)') IS NOT NULL
  AND to_regprocedure('public.ops_wake_run(text)') IS NULL,
  'W-0 three jobs, 14 triggers, the guard and the shadow exist; no PostgREST run RPC');

SELECT public.t4943b7a_ok(
  (SELECT mode FROM public.ops_wake WHERE job_key = 'refresh_admin_place_pool_mv') = 'guard'
  AND (SELECT mode FROM public.ops_wake WHERE job_key = 'crm_reconcile_live') = 'guard'
  AND (SELECT mode || min_gap::text FROM public.ops_wake WHERE job_key = 'issue_4238_ad_list_audience_removals_hourly') = 'kick00:02:00'
  AND NOT EXISTS (SELECT 1 FROM public.ops_wake WHERE job_key IN ('ops_reconcile', 'issue_2725_competitor_intel_worker'))
  AND (SELECT value FROM public.admin_config WHERE key = 'issue_4943_wake_enforce:crm_reconcile_live') = 'false'::jsonb
  AND (SELECT value FROM public.admin_config WHERE key = 'issue_4943_wake_enforce:refresh_admin_place_pool_mv') = 'false'::jsonb,
  'W-1 13 and 90 are guard jobs seeded in shadow, 133 kicks with a 2-minute gap, clock jobs 100 and 65 are not in');

SELECT public.t4943b7a_ok(
  NOT EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
                  unnest(ARRAY['public.issue_4943_b7a_wake_guard(text)', 'public.issue_4943_b7a_rollback_wake_guards()',
                               'public.ops_wake_request(text)', 'public.issue_4943_b7a_wake_housekeeping()',
                               'public.issue_4943_b7a_wake_window(timestamptz,timestamptz)']) f
    WHERE has_function_privilege(r, f, 'execute'))
  AND NOT EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
                  unnest(ARRAY['public.ops_wake', 'public.ops_wake_mark', 'public.ops_wake_log', 'public.ops_wake_guard_runs',
                               'public.ops_wake_shadow_daily']) t,
                  unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
    WHERE has_table_privilege(r, t, p))
  AND NOT has_table_privilege('anon', 'public.ops_wake', 'SELECT')
  AND has_table_privilege('service_role', 'public.ops_wake_guard_runs', 'SELECT')
  AND has_function_privilege('service_role', 'public.issue_4943_b7a_wake_shadow(integer)', 'execute')
  AND NOT has_function_privilege('anon', 'public.issue_4943_b7a_wake_shadow(integer)', 'execute'),
  'W-2 no client role and not service_role may run the guard, rollback, kick or housekeeping, or write the tables; service_role reads');

SELECT public.t4943b7a_ok(
  NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname LIKE 'ops\_wake\_%' AND NOT t.tgisinternal
               AND strpos(pg_get_triggerdef(t.oid), 'issue_4943.wake_') = 0),
  'W-3 every B7a trigger''s WHEN short-circuits on the transaction-local flag');

SELECT public.t4943b7a_ok(
  (SELECT command FROM cron.job WHERE jobname = 'crm_reconcile_live')
     = 'SELECT public.crm_reconcile_live() WHERE public.issue_4943_b7a_wake_guard(''crm_reconcile_live'')'
  AND (SELECT schedule FROM cron.job WHERE jobname = 'crm_reconcile_live') = '6,16,26,36,46,56 * * * *'
  AND (SELECT md5(prior_command) FROM public.ops_wake WHERE job_key = 'crm_reconcile_live') = '569e5dbd9934562eec2bf89aaa13f20a'
  AND (SELECT owner_migration FROM public.ops_cron_registry WHERE jobname = 'crm_reconcile_live') = '20290314114943_issue_4943_b7a_wake_ops.sql'
  AND (SELECT owner_migration FROM public.ops_cron_registry WHERE jobname = 'refresh_admin_place_pool_mv') = '20290314114943_issue_4943_b7a_wake_ops.sql'
  AND NOT EXISTS (SELECT 1 FROM public.issue_4943_cron_registry_drift() WHERE problem <> 'missing'),
  'W-4 crm_reconcile_live is its exact prior statement plus the guard, same schedule, prior md5 kept, registry owned, no drift');

-- ── A write facing a locked ops_wake_mark does not wait (before this transaction touches it) ──
-- A second session (dblink) holds SHARE on ops_wake_mark, which blocks inserts but not reads.
CREATE EXTENSION IF NOT EXISTS dblink;
SELECT dblink_connect('t4943b7a_locker', 'dbname=' || current_database() || ' user=postgres');
SELECT dblink_exec('t4943b7a_locker', 'BEGIN');
SELECT dblink_exec('t4943b7a_locker', 'LOCK TABLE public.ops_wake_mark IN SHARE MODE');
CREATE TEMP TABLE t4943b7a_lock (started timestamptz, finished timestamptz) ON COMMIT DROP;
INSERT INTO t4943b7a_lock (started) VALUES (clock_timestamp());
SELECT public.t4943b7a_next_txn('refresh_admin_place_pool_mv');
-- Without the trigger's lock_timeout this insert would wait on the other session: fail in 5 s instead of hanging.
SET LOCAL statement_timeout = '5s';
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active)
VALUES ('49430000-0000-4000-b7a3-0000000000aa', 'T4943b7a locked', 6.5, 3.4, 'Lagos', true);
SET LOCAL statement_timeout = 0;
UPDATE t4943b7a_lock SET finished = clock_timestamp();
SELECT dblink_exec('t4943b7a_locker', 'ROLLBACK');
SELECT dblink_disconnect('t4943b7a_locker');
SELECT public.t4943b7a_ok(
  EXISTS (SELECT 1 FROM public.place_pool WHERE id = '49430000-0000-4000-b7a3-0000000000aa')
  AND (SELECT finished - started FROM t4943b7a_lock) < interval '1 second'
  AND (SELECT p.proconfig @> ARRAY['lock_timeout=50ms'] FROM pg_proc p WHERE p.oid = 'public.ops_wake_mark_on_change()'::regprocedure),
  'L-1 with ops_wake_mark locked by another session the place_pool insert lands in under 1 s (mark lock_timeout 50ms, WARNING)');

-- ── Fixtures (triggers and foreign keys off) ────────────────────────────────
DELETE FROM vault.secrets WHERE name IN ('supabase_url', 'service_role_key');
SELECT vault.create_secret('http://wake.invalid', 'supabase_url');
SELECT vault.create_secret('t4943b7a-not-a-key', 'service_role_key');

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('49430000-0000-4000-b7a0-000000000001', 't4943b7a@test.local');
INSERT INTO public.brands (id, account_id, name, slug, city, default_currency) VALUES
  ('49430000-0000-4000-b7a1-000000000001', '49430000-0000-4000-b7a0-000000000001', 'T4943b7a Brand', 't4943b7a-brand', 'Lagos', 'NGN');
INSERT INTO public.events (id, brand_id, title, slug, visibility, status, created_by, currency) VALUES
  ('49430000-0000-4000-b7a5-000000000001', '49430000-0000-4000-b7a1-000000000001', 'T4943b7a night', 't4943b7a-night', 'private', 'scheduled',
   '49430000-0000-4000-b7a0-000000000001', 'NGN');
INSERT INTO public.crm_records (id, pipeline, name, stage, created_by, updated_by, brand_id) VALUES
  ('49430000-0000-4000-b7a2-000000000001', 'hosts', 'T4943b7a host', 'prospect', 'x', 'x', '49430000-0000-4000-b7a1-000000000001');
INSERT INTO public.ad_list_audiences (id, audience_key, owner_kind, kind, source, display_name, status, members_refreshed_at)
SELECT ('49430000-0000-4000-b7a6-0000000000' || lpad(g::text, 2, '0'))::uuid, 'mingla:users:t4943b7a_' || g, 'mingla', 'list', 'users',
       'T4943b7a list ' || g, 'active', now()
FROM generate_series(1, 12) g;
SET LOCAL session_replication_role = origin;
DELETE FROM public.ops_wake_mark;
DELETE FROM public.ops_wake_guard_runs;

-- ── Family 1: refresh_admin_place_pool_mv (guard) ───────────────────────────
SELECT public.t4943b7a_next_txn('refresh_admin_place_pool_mv');
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active)
SELECT ('49430000-0000-4000-b7a3-1000000000' || lpad(g::text, 2, '0'))::uuid, 'T4943b7a bulk ' || g, 6.5, 3.4, 'Lagos', true
FROM generate_series(1, 10) g;
SELECT public.t4943b7a_ok(public.t4943b7a_marks('refresh_admin_place_pool_mv') = 1,
  'MV-1 a 10-row place_pool insert leaves one mark');

DO $t$ BEGIN
  FOR g IN 1 .. 10 LOOP
    PERFORM public.t4943b7a_next_txn('refresh_admin_place_pool_mv');
    UPDATE public.place_pool SET name = 'T4943b7a again ' || g
     WHERE id = ('49430000-0000-4000-b7a3-1000000000' || lpad(g::text, 2, '0'))::uuid;
  END LOOP;
END $t$;
CREATE TEMP TABLE t4943b7a_g (ran boolean) ON COMMIT DROP;
INSERT INTO t4943b7a_g SELECT public.issue_4943_b7a_wake_guard('refresh_admin_place_pool_mv');
INSERT INTO t4943b7a_g SELECT public.issue_4943_b7a_wake_guard('refresh_admin_place_pool_mv');
SELECT public.t4943b7a_ok(
  public.t4943b7a_marks('refresh_admin_place_pool_mv') = 0
  AND (SELECT array_agg(marks ORDER BY id) FROM public.ops_wake_guard_runs WHERE job_key = 'refresh_admin_place_pool_mv') = ARRAY[11, 0]
  AND (SELECT bool_and(ran) FROM t4943b7a_g),
  'MV-2 10 more writes within 1 s: the next run consumes all 11 marks at once; the run after sees none (shadow: both run)');

-- ── Guard semantics (on crm_reconcile_live) ─────────────────────────────────
SELECT public.t4943b7a_enforce('crm_reconcile_live', true);
DELETE FROM public.ops_wake_mark;
SELECT public.t4943b7a_ok(public.issue_4943_b7a_wake_guard('crm_reconcile_live') IS FALSE,
  'G-1 enforce on and no wake: the guard says skip');
SELECT public.t4943b7a_ok(
  (SELECT NOT ran AND NOT wanted AND enforced FROM public.ops_wake_guard_runs WHERE job_key = 'crm_reconcile_live' ORDER BY id DESC LIMIT 1),
  'G-1b the skip is logged');

-- The real command, enforced, with no wake: the host is not promoted even though its brand is live.
SET LOCAL session_replication_role = replica;
UPDATE public.events SET visibility = 'public' WHERE id = '49430000-0000-4000-b7a5-000000000001';
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE t4943b7a_cmd ON COMMIT DROP AS
  SELECT public.crm_reconcile_live() AS n WHERE public.issue_4943_b7a_wake_guard('crm_reconcile_live');
SELECT public.t4943b7a_ok(
  (SELECT count(*) FROM t4943b7a_cmd) = 0
  AND (SELECT stage FROM public.crm_records WHERE id = '49430000-0000-4000-b7a2-000000000001') = 'prospect',
  'G-2 the guarded command does nothing when enforced and nothing woke it');

-- A wake from another transaction (as during a run in progress) makes the next run go.
SELECT public.t4943b7a_next_txn('crm_reconcile_live');
SET LOCAL session_replication_role = replica;
UPDATE public.events SET visibility = 'private' WHERE id = '49430000-0000-4000-b7a5-000000000001';
SET LOCAL session_replication_role = origin;
UPDATE public.events SET visibility = 'public' WHERE id = '49430000-0000-4000-b7a5-000000000001';
SELECT public.t4943b7a_ok(public.t4943b7a_marks('crm_reconcile_live') = 1,
  'G-3 the event going public leaves a mark');
INSERT INTO t4943b7a_cmd SELECT public.crm_reconcile_live() WHERE public.issue_4943_b7a_wake_guard('crm_reconcile_live');
SELECT public.t4943b7a_ok(
  (SELECT count(*) FROM t4943b7a_cmd) = 1
  AND (SELECT stage FROM public.crm_records WHERE id = '49430000-0000-4000-b7a2-000000000001') = 'live'
  AND public.t4943b7a_marks('crm_reconcile_live') = 0,
  'G-4 the next guarded run goes, promotes the host and consumes the mark');

-- The job's own writes (in the guard's transaction) do not wake it again.
INSERT INTO public.crm_records (id, pipeline, name, stage, created_by, updated_by, brand_id) VALUES
  ('49430000-0000-4000-b7a2-000000000002', 'hosts', 'T4943b7a own write', 'prospect', 'x', 'x', '49430000-0000-4000-b7a1-000000000001');
SELECT public.t4943b7a_ok(public.t4943b7a_marks('crm_reconcile_live') = 0,
  'G-5 a qualifying write in the guard''s own transaction leaves no mark');

-- 10,000 host cards in one statement (a new transaction): one mark.
SELECT public.t4943b7a_next_txn('crm_reconcile_live');
INSERT INTO public.crm_records (pipeline, name, stage, created_by, updated_by, brand_id)
SELECT 'hosts', 'T4943b7a bulk host ' || g, 'prospect', 'x', 'x', '49430000-0000-4000-b7a1-000000000001'
FROM generate_series(1, 10000) g;
SELECT public.t4943b7a_ok(public.t4943b7a_marks('crm_reconcile_live') = 1,
  'G-6 10,000 host-card inserts leave one mark (the flag short-circuits every later row)');

-- Any guard error runs the job: a kick-mode key is not a guard job, even with its switch on.
SELECT public.t4943b7a_enforce('issue_4238_ad_list_audience_removals_hourly', true);
SELECT public.t4943b7a_ok(public.issue_4943_b7a_wake_guard('issue_4238_ad_list_audience_removals_hourly') IS TRUE,
  'G-7 a guard error means the job runs, even with the switch on');
SELECT public.t4943b7a_ok(
  (SELECT reason FROM public.ops_wake_guard_runs WHERE job_key = 'issue_4238_ad_list_audience_removals_hourly'
    ORDER BY id DESC LIMIT 1) = 'guard_error'
  AND public.issue_4943_b7a_wake_guard('t4943b7a_no_such_job') IS TRUE,
  'G-7b the error is logged, and an unknown job runs too');
DELETE FROM public.admin_config WHERE key = 'issue_4943_wake_enforce:issue_4238_ad_list_audience_removals_hourly';

-- A failed mark never fails the write.
ALTER TABLE public.ops_wake_mark ADD CONSTRAINT t4943b7a_refuse CHECK (job_key <> 'crm_reconcile_live') NOT VALID;
SELECT public.t4943b7a_next_txn('crm_reconcile_live');
INSERT INTO public.crm_records (id, pipeline, name, stage, created_by, updated_by, brand_id) VALUES
  ('49430000-0000-4000-b7a2-000000000003', 'hosts', 'T4943b7a broken mark', 'prospect', 'x', 'x', '49430000-0000-4000-b7a1-000000000001');
SELECT public.t4943b7a_ok(
  EXISTS (SELECT 1 FROM public.crm_records WHERE id = '49430000-0000-4000-b7a2-000000000003'),
  'G-8 when the mark cannot be written the host card insert still lands');
ALTER TABLE public.ops_wake_mark DROP CONSTRAINT t4943b7a_refuse;
SELECT public.t4943b7a_enforce('crm_reconcile_live', false);

-- Housekeeping prunes marks of a job with no active cron row, and keeps the others.
SELECT cron.alter_job(j.jobid, active := false) FROM cron.job j WHERE j.jobname = 'refresh_admin_place_pool_mv';
DELETE FROM public.ops_wake_mark;
INSERT INTO public.ops_wake_mark (job_key) VALUES ('refresh_admin_place_pool_mv'), ('crm_reconcile_live');
SELECT public.issue_4943_b7a_wake_housekeeping();
SELECT public.t4943b7a_ok(
  public.t4943b7a_marks('refresh_admin_place_pool_mv') = 0 AND public.t4943b7a_marks('crm_reconcile_live') = 1,
  'HK-1 housekeeping prunes the marks of a job with no active cron row and keeps an active job''s mark');
DELETE FROM public.ops_wake_mark;

-- ── Family 3: issue_4238_ad_list_audience_removals_hourly (kick) ────────────
UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'issue_4238_ad_list_audience_removals_hourly';
DELETE FROM public.ops_wake_log;
SELECT public.t4943b7a_next_txn('issue_4238_ad_list_audience_removals_hourly');
UPDATE public.ad_list_audiences SET members_refreshed_at = NULL
 WHERE audience_key LIKE 'mingla:users:t4943b7a_%' AND audience_key <> 'mingla:users:t4943b7a_12';
SELECT public.t4943b7a_ok(
  public.t4943b7a_kicks() = 1
  AND EXISTS (SELECT 1 FROM public.ops_wake w JOIN net.http_request_queue q ON q.id = w.kick_request_id
               WHERE w.job_key = 'issue_4238_ad_list_audience_removals_hourly'
                 AND q.url = 'http://wake.invalid/functions/v1/admin-ad-audiences'
                 AND convert_from(q.body, 'utf8')::jsonb = '{"action":"removals"}'::jsonb
                 AND q.timeout_milliseconds = 55000),
  'AUD-1 eleven audiences marked dirty in one statement queue one removals kick (cron body and timeout)');

DO $t$ BEGIN
  FOR g IN 1 .. 10 LOOP
    PERFORM public.t4943b7a_next_txn('issue_4238_ad_list_audience_removals_hourly');
    UPDATE public.ad_list_audiences SET members_refreshed_at = now()
     WHERE id = ('49430000-0000-4000-b7a6-0000000000' || lpad(g::text, 2, '0'))::uuid;
    UPDATE public.ad_list_audiences SET members_refreshed_at = NULL
     WHERE id = ('49430000-0000-4000-b7a6-0000000000' || lpad(g::text, 2, '0'))::uuid;
  END LOOP;
END $t$;
SELECT public.t4943b7a_ok(
  public.t4943b7a_kicks() = 1
  AND (SELECT count(*) FROM public.ops_wake_log WHERE reason = 'gap') = 10
  AND (SELECT s.kicks_skipped_gap FROM public.issue_4943_b7a_wake_shadow(1) s
        WHERE s.job_key = 'issue_4238_ad_list_audience_removals_hourly') = 10,
  'AUD-2 10 more dirty marks within 1 s: still one kick; the 10 wakes skipped by the gap are logged and reported');

SELECT public.t4943b7a_ok(
  (SELECT p.proconfig @> ARRAY['lock_timeout=50ms'] FROM pg_proc p WHERE p.oid = 'public.ops_wake_request(text)'::regprocedure),
  'AUD-3 the kick runs with lock_timeout 50ms');

DELETE FROM vault.secrets WHERE name = 'supabase_url';
UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'issue_4238_ad_list_audience_removals_hourly';
SELECT public.t4943b7a_next_txn('issue_4238_ad_list_audience_removals_hourly');
UPDATE public.ad_list_audiences SET members_refreshed_at = NULL WHERE id = '49430000-0000-4000-b7a6-000000000012';
SELECT public.t4943b7a_ok(
  (SELECT members_refreshed_at FROM public.ad_list_audiences WHERE id = '49430000-0000-4000-b7a6-000000000012') IS NULL
  AND public.t4943b7a_kicks() = 1,
  'AUD-4 with Vault incomplete the dirty mark still lands and no kick is queued');

-- ── Rollback refuses an md5 mismatch, restores on a match ───────────────────
UPDATE public.ops_wake SET prior_command = prior_command || ' ' WHERE job_key = 'crm_reconcile_live';
DO $t$ BEGIN
  PERFORM public.issue_4943_b7a_rollback_wake_guards();
  RAISE EXCEPTION 'T4943B7A FAIL: RB-1 rollback accepted a changed prior command';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE '#4943 B7a rollback refused%' THEN RAISE; END IF;
  RAISE NOTICE 'PASS  RB-1 rollback refuses a prior command whose md5 does not match production';
END $t$;
SELECT public.t4943b7a_ok(
  strpos((SELECT command FROM cron.job WHERE jobname = 'crm_reconcile_live'), 'issue_4943_b7a_wake_guard') > 0,
  'RB-2 the refused rollback changed nothing');
UPDATE public.ops_wake SET prior_command = rtrim(prior_command, ' ') WHERE job_key = 'crm_reconcile_live';
CREATE TEMP TABLE t4943b7a_rb ON COMMIT DROP AS SELECT public.issue_4943_b7a_rollback_wake_guards() AS n;
SELECT public.t4943b7a_ok(
  (SELECT n FROM t4943b7a_rb) >= 1
  AND (SELECT command FROM cron.job WHERE jobname = 'crm_reconcile_live') = 'SELECT public.crm_reconcile_live()',
  'RB-3 with matching md5 the rollback restores the exact prior command');

-- ── Shadow: safe only after a measured week ─────────────────────────────────
DELETE FROM public.ops_wake_shadow_daily;
SELECT public.t4943b7a_ok(
  NOT EXISTS (SELECT 1 FROM public.issue_4943_b7a_wake_shadow(24) WHERE safe_to_enforce)
  -- [TEST-MOD-APPROVED #4943] B7c adds its own jobs to the shadow: count B7a's.
  AND (SELECT count(*) FROM public.issue_4943_b7a_wake_shadow(24)
        WHERE job_key IN ('refresh_admin_place_pool_mv', 'crm_reconcile_live', 'issue_4238_ad_list_audience_removals_hourly')) = 3,
  'SH-1 with no measured days no job is safe');

INSERT INTO public.ops_wake_shadow_daily (day, job_key, expected_runs, backstop_runs, covered_runs, said_not_wanted, did_work_runs,
  misses, unknown, wakes, kicks, kicks_skipped_gap, kicks_skipped_locked, kicks_unknown)
SELECT (now() AT TIME ZONE 'UTC')::date - d, 'crm_reconcile_live', 144, 144, 120, 140, 2, 0, 0, 4, 0, 0, 0, 0
FROM generate_series(1, 7) d;
SELECT public.t4943b7a_ok(
  (SELECT NOT safe_to_enforce AND days_measured = 7 FROM public.issue_4943_b7a_wake_shadow(24) WHERE job_key = 'crm_reconcile_live'),
  'SH-2 seven days at 83 % coverage are not safe');

UPDATE public.ops_wake_shadow_daily SET covered_runs = 140 WHERE job_key = 'crm_reconcile_live';
SELECT public.t4943b7a_ok(
  (SELECT safe_to_enforce FROM public.issue_4943_b7a_wake_shadow(24) WHERE job_key = 'crm_reconcile_live'),
  'SH-3 seven days at 97 % coverage, 0 misses, 0 unknown are safe');

UPDATE public.ops_wake_shadow_daily SET misses = 1 WHERE job_key = 'crm_reconcile_live' AND day = (now() AT TIME ZONE 'UTC')::date - 3;
SELECT public.t4943b7a_ok(
  (SELECT NOT safe_to_enforce FROM public.issue_4943_b7a_wake_shadow(24) WHERE job_key = 'crm_reconcile_live'),
  'SH-4 one miss in the week is not safe');

UPDATE public.ops_wake_shadow_daily SET misses = 0;
DELETE FROM public.ops_wake_shadow_daily WHERE day = (now() AT TIME ZONE 'UTC')::date - 5;
SELECT public.t4943b7a_ok(
  (SELECT NOT safe_to_enforce FROM public.issue_4943_b7a_wake_shadow(24) WHERE job_key = 'crm_reconcile_live'),
  'SH-5 a missing day is not safe');

-- A miss is counted: the guard saw no mark but the run promoted a host.
DELETE FROM public.ops_wake_guard_runs;
INSERT INTO public.ops_wake_guard_runs (job_key, at, marks, wanted, enforced, ran)
VALUES ('crm_reconcile_live', now() - interval '30 minutes', 0, false, false, true);
INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at)
VALUES ('49430000-0000-4000-b7a2-000000000002', 'stage_move', NULL, 'system', 'First listing went live. Stage moved to Live automatically.',
        'prospect', 'live', now() - interval '29 minutes', now() - interval '29 minutes');
SELECT public.t4943b7a_ok(
  (SELECT misses = 1 AND did_work_runs = 1 AND said_not_wanted = 1 FROM public.issue_4943_b7a_wake_shadow(1)
    WHERE job_key = 'crm_reconcile_live'),
  'SH-6 a run the guard called not wanted that promoted a host is a miss');

ROLLBACK;
