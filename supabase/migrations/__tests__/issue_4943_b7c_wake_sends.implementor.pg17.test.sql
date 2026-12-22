-- #4943 step B slice B7c (20290314134943): the sends family knows when a change needs it.
--   issue_4847_call_ai (guard): a call queued with a stored recording, a call leaving the queue and
--   a call_ai settings write each leave one mark per transaction; the cron command runs only when
--   the guard finds a mark or the switch is off; any guard error runs the job.
--   orch_1203_rsvp_qr_backfill (kick): an RSVP write that leaves it going + approved with a NULL QR
--   queues one backfill kick per minute; the schedule is untouched and always runs.
--   A wake failure never fails the RSVP or call write, including a real COMMIT in another session.
--   Dropped: issue_2290_brand_person_ingest_worker and issue_4073_city_watch_scan are not in ops_wake.
--   Shadow: safe_to_enforce is false with no data, a not-wanted run that did work is a miss, and a
--   job with no evidence function is unknown.
-- Runs after the full chain; BEGIN ... ROLLBACK, except the dblink session in RC-*, which commits
-- one RSVP fixture and deletes it again. Separate transactions are simulated by clearing the
-- transaction-local flag 'issue_4943.wake_<job>'.
--
-- MINGLA-INVARIANT: I-4943-B7C-RSVP-WAKE-NEVER-FAILS-COMMIT | issue #4943 | ops_wake_rsvp_qr_on_change (AFTER ROW triggers on event_rsvps / event_rsvp_guests, never deferred, so no pending trigger events block a later ALTER TABLE) wraps its read and its kick in exception blocks with lock_timeout 50ms; an RSVP transaction always commits.
-- MINGLA-INVARIANT: I-4943-B7C-RSVP-KICK-ONLY-WHEN-DUE | issue #4943 | the RSVP kick fires only when the written RSVP is going + approved on an rsvp event with a NULL qr on it or a guest (backfill_going_rsvp_qr_codes' own predicate).
-- MINGLA-INVARIANT: I-4943-B7C-CALL-AI-GUARD | issue #4943 | issue_4847_call_ai's command is its exact prior statement (md5 0e4b8015d08cdd74a0a902e80c9e016a) plus WHERE public.issue_4943_b7a_wake_guard('issue_4847_call_ai'); a call leaving the queue wakes the next run, and while any call is queued with a stored recording (crm_calls_ai_due's claim) every run is wanted.
-- MINGLA-INVARIANT: I-4943-B7C-EVIDENCE-FAILS-CLOSED | issue #4943 | a woken job without an ops_wake_work_<job> evidence function is unknown in the shadow and never safe_to_enforce.
--
-- FAILS-ON-REVERT: without 20290314134943 W-0 raises (no B7c jobs, triggers or functions).
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943b7c_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B7C FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

CREATE FUNCTION public.t4943b7c_next_txn(p_job text)
RETURNS void LANGUAGE sql AS $f$ SELECT set_config('issue_4943.wake_' || p_job, '', true) $f$;

CREATE FUNCTION public.t4943b7c_marks()
RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN RETURN (SELECT count(*) FROM public.ops_wake_mark WHERE job_key = 'issue_4847_call_ai'); END
$f$;

CREATE FUNCTION public.t4943b7c_kicks()
RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN
  RETURN (SELECT count(*) FROM public.ops_wake_log l JOIN net.http_request_queue q ON q.id = l.request_id
          WHERE l.job_key = 'orch_1203_rsvp_qr_backfill' AND l.kicked);
END
$f$;

CREATE FUNCTION public.t4943b7c_wakes()
RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN RETURN (SELECT count(*) FROM public.ops_wake_log WHERE job_key = 'orch_1203_rsvp_qr_backfill'); END
$f$;

CREATE FUNCTION public.t4943b7c_calls_queued()
RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN RETURN (SELECT count(*) FROM net.http_request_queue WHERE url LIKE '%/functions/v1/call-transcribe'); END
$f$;

CREATE FUNCTION public.t4943b7c_run_call_ai()
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN EXECUTE (SELECT command FROM cron.job WHERE jobname = 'issue_4847_call_ai'); END
$f$;

CREATE FUNCTION public.t4943b7c_enforce(p_on boolean)
RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.admin_config (key, value, updated_at) VALUES ('issue_4943_wake_enforce:issue_4847_call_ai', to_jsonb(p_on), now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
$f$;

-- ── Objects, privileges ─────────────────────────────────────────────────────
SELECT public.t4943b7c_ok(
  (SELECT count(*) FROM public.ops_wake WHERE job_key IN ('issue_4847_call_ai', 'orch_1203_rsvp_qr_backfill')) = 2
  AND (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'ops\_wake\_b7c\_%' AND NOT tgisinternal) = 6
  AND (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'ops\_wake\_b7c\_rsvp\_qr\_%' AND NOT tgdeferrable) = 3
  AND to_regprocedure('public.ops_wake_rsvp_qr_on_change()') IS NOT NULL
  AND to_regprocedure('public.ops_wake_did_work(text,timestamptz,timestamptz)') IS NOT NULL
  AND to_regprocedure('public.issue_4943_b7c_guard_commands()') IS NOT NULL
  AND to_regprocedure('public.issue_4943_b7c_rollback_wake_guards()') IS NOT NULL
  AND to_regprocedure('public.ops_wake_due_issue_4847_call_ai()') IS NOT NULL,
  'W-0 two B7c jobs, six triggers (none deferred), the RSVP wake, evidence, guard and rollback functions exist');

SELECT public.t4943b7c_ok(
  (SELECT mode || runs_per_hour FROM public.ops_wake WHERE job_key = 'issue_4847_call_ai') = 'guard12'
  AND (SELECT mode || runs_per_hour || min_gap::text || target || body::text || timeout_ms
         FROM public.ops_wake WHERE job_key = 'orch_1203_rsvp_qr_backfill') = 'kick400:01:00/functions/v1/backfill-rsvp-qr-codes{}30000'
  AND (SELECT value FROM public.admin_config WHERE key = 'issue_4943_wake_enforce:issue_4847_call_ai') = 'false'::jsonb
  AND NOT EXISTS (SELECT 1 FROM public.admin_config WHERE key = 'issue_4943_wake_enforce:orch_1203_rsvp_qr_backfill')
  AND NOT EXISTS (SELECT 1 FROM public.ops_wake WHERE job_key IN ('issue_2290_brand_person_ingest_worker', 'issue_4073_city_watch_scan'))
  AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('issue_2290_brand_person_ingest_worker', 'issue_4073_city_watch_scan',
                                                            'orch_1203_rsvp_qr_backfill')
                   AND strpos(command, 'wake_guard') > 0),
  'W-1 call AI guards in shadow, RSVP QR kicks once a minute (no switch), ingest and city watch are dropped and untouched');

SELECT public.t4943b7c_ok(
  NOT EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
                  unnest(ARRAY['public.ops_wake_rsvp_qr_on_change()', 'public.ops_wake_did_work(text,timestamptz,timestamptz)',
                               'public.ops_wake_work_issue_4847_call_ai(timestamptz,timestamptz)',
                               'public.ops_wake_work_orch_1203_rsvp_qr_backfill(timestamptz,timestamptz)',
                               'public.issue_4943_b7c_guard_commands()', 'public.issue_4943_b7c_rollback_wake_guards()',
                               'public.ops_wake_due(text)', 'public.ops_wake_due_issue_4847_call_ai()',
                               'public.issue_4943_b7a_rollback_wake_guards()', 'public.issue_4943_b7a_rollback_wake_guards(text[])',
                               'public.ops_wake_work_meta_orch_1009_sub_d_ai_score_rescore_sweep(timestamptz,timestamptz)',
                               'public.ops_wake_work_kick_pending_thumb_backfill(timestamptz,timestamptz)',
                               'public.issue_4943_b7a_wake_window(timestamptz,timestamptz)']) f
    WHERE has_function_privilege(r, f, 'execute'))
  AND (SELECT bool_and(p.prosecdef AND p.proconfig @> ARRAY['search_path=""'])
         FROM pg_proc p WHERE p.oid IN ('public.ops_wake_rsvp_qr_on_change()'::regprocedure,
                                        'public.ops_wake_did_work(text,timestamptz,timestamptz)'::regprocedure,
                                        'public.issue_4943_b7c_guard_commands()'::regprocedure))
  AND (SELECT p.proconfig @> ARRAY['lock_timeout=50ms'] FROM pg_proc p WHERE p.oid = 'public.ops_wake_rsvp_qr_on_change()'::regprocedure),
  'W-2 no client role and not service_role may run any B7c function; definer with empty search_path; the RSVP wake waits at most 50 ms');

SELECT public.t4943b7c_ok(
  NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname LIKE 'ops\_wake\_b7c\_%' AND NOT t.tgisinternal
               AND strpos(pg_get_triggerdef(t.oid), 'issue_4943.wake_') = 0),
  'W-3 every B7c trigger''s WHEN short-circuits on the transaction-local flag');

SELECT public.t4943b7c_ok(
  (SELECT owner_migration FROM public.ops_cron_registry WHERE jobname = 'issue_4847_call_ai') = '20290314134943_issue_4943_b7c_wake_sends.sql'
  AND (SELECT schedule FROM public.ops_cron_registry WHERE jobname = 'issue_4847_call_ai') = '2-59/5 * * * *'
  AND (SELECT owner_migration FROM public.ops_cron_registry WHERE jobname = 'orch_1203_rsvp_qr_backfill') = '20280406024275_issue_4275_cron_stagger_more.sql'
  AND NOT EXISTS (SELECT 1 FROM public.issue_4943_cron_registry_drift() WHERE problem <> 'missing'),
  'W-4 the call AI registry row is owned here (schedule unchanged), RSVP QR keeps its owner, no drift');

-- ── Vault for the commands and kicks (rolled back) ──────────────────────────
DELETE FROM vault.secrets WHERE name IN ('supabase_url', 'service_role_key');
SELECT vault.create_secret('http://wake.invalid', 'supabase_url');
SELECT vault.create_secret('t4943b7c-not-a-key', 'service_role_key');

-- ── L: a locked ops_wake_mark costs a call write at most 50 ms and makes the guard run the job ──
-- Before this transaction touches ops_wake_mark: a second session (dblink) holds it ACCESS EXCLUSIVE.
CREATE EXTENSION IF NOT EXISTS dblink;
SELECT public.t4943b7c_enforce(true);
SELECT dblink_connect('t4943b7c_locker', 'dbname=' || current_database() || ' user=postgres');
SELECT dblink_exec('t4943b7c_locker', 'BEGIN');
SELECT dblink_exec('t4943b7c_locker', 'LOCK TABLE public.ops_wake_mark IN ACCESS EXCLUSIVE MODE');
CREATE TEMP TABLE t4943b7c_lock (started timestamptz, finished timestamptz, ran boolean) ON COMMIT DROP;
INSERT INTO t4943b7c_lock (started) VALUES (clock_timestamp());
SET LOCAL statement_timeout = '5s';
SELECT public.t4943b7c_next_txn('issue_4847_call_ai');
INSERT INTO public.crm_calls (id, provider, provider_call_id, direction, started_at, answered, recording_status, ai_status)
VALUES ('49430000-0000-4000-b7c8-0000000000aa', 'pressone', 't4943b7c-locked', 'outbound', now(), true, 'stored', 'queued');
UPDATE t4943b7c_lock SET ran = public.issue_4943_b7a_wake_guard('issue_4847_call_ai');
SET LOCAL statement_timeout = 0;
UPDATE t4943b7c_lock SET finished = clock_timestamp();
SELECT dblink_exec('t4943b7c_locker', 'ROLLBACK');
SELECT dblink_disconnect('t4943b7c_locker');
SELECT public.t4943b7c_ok(
  EXISTS (SELECT 1 FROM public.crm_calls WHERE id = '49430000-0000-4000-b7c8-0000000000aa')
  AND (SELECT finished - started FROM t4943b7c_lock) < interval '2 seconds',
  'L-1 with ops_wake_mark locked by another session a queued call still lands at once (the mark is a WARNING)');
SELECT public.t4943b7c_ok(
  (SELECT ran FROM t4943b7c_lock)
  AND (SELECT reason = 'guard_error' AND ran AND enforced FROM public.ops_wake_guard_runs
        WHERE job_key = 'issue_4847_call_ai' ORDER BY id DESC LIMIT 1),
  'L-2 a guard that cannot read its marks (lock) runs the job even with the switch on, and logs guard_error');
SELECT public.t4943b7c_enforce(false);

-- ── RC: a real COMMIT of an RSVP write in another session while the wake cannot get its lock ──
-- The fixture is committed by the second session (triggers off) and deleted by it afterwards.
SELECT dblink_connect('t4943b7c_rsvp', 'dbname=' || current_database() || ' user=postgres');
SELECT dblink_exec('t4943b7c_rsvp', $q$
  BEGIN;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.brands (id, account_id, name, slug) VALUES
    ('49430000-0000-4000-b7c1-0000000000c1', '49430000-0000-4000-b7c0-0000000000c1', 'T4943b7c commit brand', 't4943b7c-commit-brand');
  INSERT INTO public.events (id, brand_id, title, slug, event_type, status, visibility) VALUES
    ('49430000-0000-4000-b7c5-0000000000c1', '49430000-0000-4000-b7c1-0000000000c1', 'T4943b7c commit night', 't4943b7c-commit-night',
     'rsvp', 'scheduled', 'public');
  INSERT INTO public.event_rsvps (id, event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, qr_code) VALUES
    ('49430000-0000-4000-b7c7-0000000000c1', '49430000-0000-4000-b7c5-0000000000c1', 'T4943b7c commit guest',
     't4943b7c-commit@test.local', '+2348000000001', 'going', 'approved', 't4943b7c-qr-commit');
  COMMIT;
$q$);
-- 1. This session kicks the job first (as a concurrent RSVP does) and so holds its ops_wake row: the
--    other session's wake skips the row and its COMMIT records the wake as 'locked'. (The log row's
--    foreign key needs KEY SHARE on that row, which the kick's row lock must not block.)
DELETE FROM public.ops_wake_log WHERE job_key = 'orch_1203_rsvp_qr_backfill';
UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'orch_1203_rsvp_qr_backfill';
CREATE TEMP TABLE t4943b7c_rc_start ON COMMIT DROP AS SELECT clock_timestamp() AS at;
SELECT public.t4943b7c_ok(public.ops_wake_request('orch_1203_rsvp_qr_backfill') IS NOT NULL,
  'RC-0 this session queues a kick and holds the job row');
CREATE TEMP TABLE t4943b7c_commit (step text, started timestamptz, finished timestamptz, committed boolean) ON COMMIT DROP;
INSERT INTO t4943b7c_commit (step, started) VALUES ('row', clock_timestamp());
SET LOCAL statement_timeout = '10s';
SELECT dblink_exec('t4943b7c_rsvp', $q$
  BEGIN;
  UPDATE public.event_rsvps SET qr_code = NULL WHERE id = '49430000-0000-4000-b7c7-0000000000c1';
  COMMIT;
$q$);
SET LOCAL statement_timeout = 0;
UPDATE t4943b7c_commit SET finished = clock_timestamp(),
  committed = (SELECT q IS NULL FROM dblink('t4943b7c_rsvp',
                 $q$SELECT qr_code FROM public.event_rsvps WHERE id = '49430000-0000-4000-b7c7-0000000000c1'$q$) AS t(q text))
 WHERE step = 'row';
-- 2. This session holds ops_wake ACCESS EXCLUSIVE: the other session's wake errors after 50 ms (WARNING).
LOCK TABLE public.ops_wake IN ACCESS EXCLUSIVE MODE;
SELECT dblink_exec('t4943b7c_rsvp', $q$UPDATE public.event_rsvps SET qr_code = 't4943b7c-qr-again' WHERE id = '49430000-0000-4000-b7c7-0000000000c1'$q$);
INSERT INTO t4943b7c_commit (step, started) VALUES ('table', clock_timestamp());
SET LOCAL statement_timeout = '10s';
SELECT dblink_exec('t4943b7c_rsvp', $q$
  BEGIN;
  UPDATE public.event_rsvps SET qr_code = NULL WHERE id = '49430000-0000-4000-b7c7-0000000000c1';
  COMMIT;
$q$);
SET LOCAL statement_timeout = 0;
UPDATE t4943b7c_commit SET finished = clock_timestamp(),
  committed = (SELECT q IS NULL FROM dblink('t4943b7c_rsvp',
                 $q$SELECT qr_code FROM public.event_rsvps WHERE id = '49430000-0000-4000-b7c7-0000000000c1'$q$) AS t(q text))
 WHERE step = 'table';
CREATE TEMP TABLE t4943b7c_commit_log ON COMMIT DROP AS
  SELECT * FROM dblink('t4943b7c_rsvp',
    format($q$SELECT kicked, reason FROM public.ops_wake_log WHERE job_key = 'orch_1203_rsvp_qr_backfill' AND at > %L$q$,
           (SELECT at FROM t4943b7c_rc_start))) AS t(kicked boolean, reason text);
-- Bounded: if a revert left a lock in the way, the cleanup fails within 10 s instead of hanging.
SELECT dblink_exec('t4943b7c_rsvp', $q$
  BEGIN;
  SET LOCAL lock_timeout = '10s';
  SET LOCAL statement_timeout = '10s';
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.ops_wake_log WHERE job_key = 'orch_1203_rsvp_qr_backfill' AND reason = 'locked';
  DELETE FROM public.guest_roster_change_events WHERE event_id = '49430000-0000-4000-b7c5-0000000000c1';
  DELETE FROM public.brand_person_ingest_outbox WHERE source_id = '49430000-0000-4000-b7c7-0000000000c1';
  DELETE FROM public.event_rsvps WHERE id = '49430000-0000-4000-b7c7-0000000000c1';
  DELETE FROM public.events WHERE id = '49430000-0000-4000-b7c5-0000000000c1';
  DELETE FROM public.brands WHERE id = '49430000-0000-4000-b7c1-0000000000c1';
  COMMIT;
$q$);
SELECT dblink_disconnect('t4943b7c_rsvp');
SELECT public.t4943b7c_ok(
  (SELECT committed FROM t4943b7c_commit WHERE step = 'row')
  AND (SELECT finished - started FROM t4943b7c_commit WHERE step = 'row') < interval '2 seconds'
  AND (SELECT count(*) FROM t4943b7c_commit_log WHERE NOT kicked AND reason = 'locked') = 1
  AND (SELECT count(*) FROM t4943b7c_commit_log) = 1,
  'RC-1 an RSVP made due COMMITs in another session at once while a concurrent kick holds the job row; the wake is logged locked');
SELECT public.t4943b7c_ok(
  (SELECT committed FROM t4943b7c_commit WHERE step = 'table')
  AND (SELECT finished - started FROM t4943b7c_commit WHERE step = 'table') < interval '2 seconds',
  'RC-2 an RSVP made due COMMITs in another session within 2 s while its wake cannot lock ops_wake at all (WARNING, no kick)');

-- ── Fixtures (triggers off) ─────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;
INSERT INTO public.brands (id, account_id, name, slug) VALUES
  ('49430000-0000-4000-b7c1-000000000001', '49430000-0000-4000-b7c0-000000000001', 'T4943b7c Brand', 't4943b7c-brand');
INSERT INTO public.events (id, brand_id, title, slug, event_type, status, visibility) VALUES
  ('49430000-0000-4000-b7c5-000000000001', '49430000-0000-4000-b7c1-000000000001', 'T4943b7c rsvp night', 't4943b7c-rsvp', 'rsvp', 'scheduled', 'public'),
  ('49430000-0000-4000-b7c5-000000000002', '49430000-0000-4000-b7c1-000000000001', 'T4943b7c ticketed', 't4943b7c-tix', 'event', 'scheduled', 'public');
-- 01..11 pending with no QR on the rsvp event; 12 approved with a QR; 13 pending on a ticketed event.
INSERT INTO public.event_rsvps (id, event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, qr_code)
SELECT ('49430000-0000-4000-b7c7-0000000000' || lpad(g::text, 2, '0'))::uuid,
       CASE WHEN g = 13 THEN '49430000-0000-4000-b7c5-000000000002' ELSE '49430000-0000-4000-b7c5-000000000001' END::uuid,
       'T4943b7c guest ' || g, 't4943b7c-' || g || '@test.local', '+23480000000' || lpad(g::text, 2, '0'), 'going',
       CASE WHEN g = 12 THEN 'approved' ELSE 'pending' END, CASE WHEN g = 12 THEN 't4943b7c-qr-12' END
FROM generate_series(1, 13) g;
SET LOCAL session_replication_role = origin;
-- Only the B7c triggers fire on the RSVP tables below (the RSVP product triggers have their own suites).
ALTER TABLE public.event_rsvps DISABLE TRIGGER USER;
ALTER TABLE public.event_rsvps ENABLE TRIGGER ops_wake_b7c_rsvp_qr_ins;
ALTER TABLE public.event_rsvps ENABLE TRIGGER ops_wake_b7c_rsvp_qr_upd;
ALTER TABLE public.event_rsvp_guests DISABLE TRIGGER USER;
ALTER TABLE public.event_rsvp_guests ENABLE TRIGGER ops_wake_b7c_rsvp_qr_guest;
UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'orch_1203_rsvp_qr_backfill';
DELETE FROM public.ops_wake_log WHERE job_key = 'orch_1203_rsvp_qr_backfill';

-- ── Family 1: orch_1203_rsvp_qr_backfill (kick) ─────────────────────────────
SELECT public.t4943b7c_next_txn('orch_1203_rsvp_qr_backfill');
UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = '49430000-0000-4000-b7c7-000000000001';
SELECT public.t4943b7c_ok(
  public.t4943b7c_kicks() = 1
  AND EXISTS (SELECT 1 FROM public.ops_wake w JOIN net.http_request_queue q ON q.id = w.kick_request_id
               WHERE w.job_key = 'orch_1203_rsvp_qr_backfill'
                 AND q.url = 'http://wake.invalid/functions/v1/backfill-rsvp-qr-codes'
                 AND convert_from(q.body, 'utf8')::jsonb = '{}'::jsonb
                 AND q.timeout_milliseconds = 30000),
  'RQ-1 an approval that leaves a going RSVP without a QR queues one backfill kick (cron body and timeout)');

-- Approving ten in one statement: still one kick (the flag), one wake logged.
UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'orch_1203_rsvp_qr_backfill';
DELETE FROM public.ops_wake_log WHERE job_key = 'orch_1203_rsvp_qr_backfill';
SELECT public.t4943b7c_next_txn('orch_1203_rsvp_qr_backfill');
UPDATE public.event_rsvps SET approval_status = 'approved'
 WHERE id BETWEEN '49430000-0000-4000-b7c7-000000000002' AND '49430000-0000-4000-b7c7-000000000011';
SELECT public.t4943b7c_ok(public.t4943b7c_kicks() = 1 AND public.t4943b7c_wakes() = 1,
  'RQ-2 ten approvals in one transaction queue one kick');

-- Another transaction within the minute: logged as skipped by the gap, not kicked.
SELECT public.t4943b7c_next_txn('orch_1203_rsvp_qr_backfill');
UPDATE public.event_rsvps SET qr_code = NULL WHERE id = '49430000-0000-4000-b7c7-000000000002';
SELECT public.t4943b7c_ok(
  public.t4943b7c_kicks() = 1
  AND (SELECT count(*) FROM public.ops_wake_log WHERE job_key = 'orch_1203_rsvp_qr_backfill' AND reason = 'gap') = 1,
  'RQ-3 a wake inside the 1-minute gap is logged, not kicked');

-- No deferred trigger events: an ALTER TABLE after an RSVP write in the same transaction works (#4508 suite).
UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'orch_1203_rsvp_qr_backfill';
DELETE FROM public.ops_wake_log WHERE job_key = 'orch_1203_rsvp_qr_backfill';
SELECT public.t4943b7c_next_txn('orch_1203_rsvp_qr_backfill');
UPDATE public.event_rsvps SET qr_code = NULL WHERE id = '49430000-0000-4000-b7c7-000000000012';
INSERT INTO public.event_rsvp_guests (id, rsvp_id, name) VALUES
  ('49430000-0000-4000-b7c9-000000000012', '49430000-0000-4000-b7c7-000000000012', 'T4943b7c plus one');
ALTER TABLE public.event_rsvps DISABLE TRIGGER ops_wake_b7c_rsvp_qr_ins;
ALTER TABLE public.event_rsvps ENABLE TRIGGER ops_wake_b7c_rsvp_qr_ins;
UPDATE public.event_rsvps SET qr_code = 't4943b7c-qr-12b' WHERE id = '49430000-0000-4000-b7c7-000000000012';
UPDATE public.event_rsvp_guests SET qr_code = 't4943b7c-qr-12g' WHERE id = '49430000-0000-4000-b7c9-000000000012';
SELECT public.t4943b7c_ok(public.t4943b7c_kicks() = 1 AND public.t4943b7c_wakes() = 1,
  'RQ-4 a row written without a QR and minted later in the same transaction kicks once (known trade-off), and ALTER TABLE after it is not blocked');

UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'orch_1203_rsvp_qr_backfill';
DELETE FROM public.ops_wake_log WHERE job_key = 'orch_1203_rsvp_qr_backfill';
SELECT public.t4943b7c_next_txn('orch_1203_rsvp_qr_backfill');
UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = '49430000-0000-4000-b7c7-000000000013';
UPDATE public.event_rsvps SET rsvp_status = 'waitlisted', approval_status = 'pending'
 WHERE id = '49430000-0000-4000-b7c7-000000000003';
UPDATE public.event_rsvps SET qr_code = NULL WHERE id = '49430000-0000-4000-b7c7-000000000003';
SELECT public.t4943b7c_ok(public.t4943b7c_wakes() = 0,
  'RQ-5 a ticketed-event approval and a waitlisted RSVP without a QR do not kick');

-- A guest added without a QR to an approved RSVP is due.
SELECT public.t4943b7c_next_txn('orch_1203_rsvp_qr_backfill');
INSERT INTO public.event_rsvp_guests (id, rsvp_id, name) VALUES
  ('49430000-0000-4000-b7c9-000000000013', '49430000-0000-4000-b7c7-000000000012', 'T4943b7c late plus one');
SELECT public.t4943b7c_ok(public.t4943b7c_kicks() = 1,
  'RQ-6 a guest added without a QR to an approved RSVP queues a kick');

-- A broken kick and a broken read never fail the RSVP write.
SAVEPOINT t4943b7c_broken;
CREATE OR REPLACE FUNCTION public.ops_wake_request(p_job_key text) RETURNS bigint
LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 't4943b7c broken kick'; END $f$;
UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'orch_1203_rsvp_qr_backfill';
SELECT public.t4943b7c_next_txn('orch_1203_rsvp_qr_backfill');
UPDATE public.event_rsvps SET approval_status = 'approved', rsvp_status = 'going' WHERE id = '49430000-0000-4000-b7c7-000000000003';
SELECT public.t4943b7c_ok(
  (SELECT approval_status = 'approved' FROM public.event_rsvps WHERE id = '49430000-0000-4000-b7c7-000000000003')
  AND current_setting('issue_4943.wake_orch_1203_rsvp_qr_backfill', true) = '1',
  'RQ-7 when the kick raises, the approval still commits (WARNING) and is tried once per transaction');
ALTER TABLE public.events RENAME COLUMN event_type TO t4943b7c_event_type;
SELECT public.t4943b7c_next_txn('orch_1203_rsvp_qr_backfill');
UPDATE public.event_rsvps SET qr_code = NULL WHERE id = '49430000-0000-4000-b7c7-000000000004';
SELECT public.t4943b7c_ok(
  (SELECT qr_code IS NULL FROM public.event_rsvps WHERE id = '49430000-0000-4000-b7c7-000000000004'),
  'RQ-8 when the wake''s read itself errors, the RSVP write still commits (WARNING)');
ROLLBACK TO SAVEPOINT t4943b7c_broken;

-- ── Family 2: issue_4847_call_ai (guard) ────────────────────────────────────
-- Bare CI stacks have no Vault at replay, so the job is scheduled here with the exact M49 command.
-- As postgres, the production owner of every job (the guard function runs as postgres).
SET LOCAL ROLE postgres;
SELECT cron.schedule('issue_4847_call_ai', '2-59/5 * * * *', $job$SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/call-transcribe',
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)$job$)
WHERE NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4847_call_ai');
RESET ROLE;
CREATE TEMP TABLE t4943b7c_guarded ON COMMIT DROP AS
  SELECT public.issue_4943_b7c_guard_commands() AS first, public.issue_4943_b7c_guard_commands() AS second;
SELECT public.t4943b7c_ok(
  (SELECT command FROM cron.job WHERE jobname = 'issue_4847_call_ai')
     = (SELECT prior_command FROM public.ops_wake WHERE job_key = 'issue_4847_call_ai')
       || ' WHERE public.issue_4943_b7a_wake_guard(''issue_4847_call_ai'')'
  AND (SELECT md5(prior_command) FROM public.ops_wake WHERE job_key = 'issue_4847_call_ai') = '0e4b8015d08cdd74a0a902e80c9e016a'
  AND (SELECT schedule FROM cron.job WHERE jobname = 'issue_4847_call_ai') = '2-59/5 * * * *'
  AND (SELECT second FROM t4943b7c_guarded) = 0,
  'CA-0 the call AI command is its exact prior statement plus the guard, same schedule; guarding again changes nothing');

DELETE FROM public.ops_wake_mark WHERE job_key = 'issue_4847_call_ai';
SELECT public.t4943b7c_next_txn('issue_4847_call_ai');
INSERT INTO public.crm_calls (provider, provider_call_id, direction, started_at, answered, recording_status, ai_status)
SELECT 'pressone', 't4943b7c-bulk-' || g, 'outbound', now(), true, 'stored', 'queued' FROM generate_series(1, 10) g;
SELECT public.t4943b7c_ok(public.t4943b7c_marks() = 1, 'CA-1 ten queued calls in one transaction leave one mark');

DELETE FROM public.ops_wake_mark WHERE job_key = 'issue_4847_call_ai';
SELECT public.t4943b7c_next_txn('issue_4847_call_ai');
INSERT INTO public.crm_calls (id, provider, provider_call_id, direction, started_at, answered, recording_status, ai_status)
VALUES ('49430000-0000-4000-b7c8-000000000001', 'pressone', 't4943b7c-none', 'outbound', now(), false, 'none', 'none');
UPDATE public.crm_calls SET recording_status = 'pending' WHERE id = '49430000-0000-4000-b7c8-000000000001';
SELECT public.t4943b7c_ok(public.t4943b7c_marks() = 0, 'CA-2 a call with no recording to transcribe leaves no mark');

-- The due predicate is the claim: compare it with crm_calls_ai_due itself (call_ai on) in each queue state.
INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('call_ai', '{"on": true}'::jsonb, 't4943b7c')
ON CONFLICT (key) DO UPDATE SET value = jsonb_set(public.ops_settings.value, '{on}', 'true'::jsonb);
CREATE TEMP TABLE t4943b7c_eq (state text, due boolean, claims integer) ON COMMIT DROP;
INSERT INTO t4943b7c_eq SELECT 'ten queued', public.ops_wake_due_issue_4847_call_ai(),
  jsonb_array_length(public.crm_calls_ai_due(20) -> 'calls');
UPDATE public.crm_calls SET recording_status = 'pending' WHERE ai_status = 'queued';
INSERT INTO t4943b7c_eq SELECT 'queued, recording pending', public.ops_wake_due_issue_4847_call_ai(),
  jsonb_array_length(public.crm_calls_ai_due(20) -> 'calls');
UPDATE public.crm_calls SET recording_status = 'stored', ai_status = 'done' WHERE ai_status = 'queued';
INSERT INTO t4943b7c_eq SELECT 'nothing queued', public.ops_wake_due_issue_4847_call_ai(),
  jsonb_array_length(public.crm_calls_ai_due(20) -> 'calls');
SELECT public.t4943b7c_ok(
  (SELECT bool_and(due = (claims > 0)) FROM t4943b7c_eq) AND (SELECT count(*) FROM t4943b7c_eq WHERE due) = 1
  AND strpos(pg_get_functiondef('public.crm_calls_ai_due(integer)'::regprocedure),
             'x.ai_status = ''queued'' AND x.recording_status = ''stored''') > 0
  AND public.ops_wake_due('crm_reconcile_live') IS NULL,
  'EQ-1 the call AI due predicate says wanted exactly when crm_calls_ai_due would claim a call; B7a jobs keep marks only');

-- Enforced with no mark and an empty queue: the real command queues no request.
DELETE FROM public.ops_wake_mark WHERE job_key = 'issue_4847_call_ai';
SELECT public.t4943b7c_enforce(true);
CREATE TEMP TABLE t4943b7c_n (before bigint) ON COMMIT DROP;
INSERT INTO t4943b7c_n SELECT public.t4943b7c_calls_queued();
SELECT public.t4943b7c_run_call_ai();
SELECT public.t4943b7c_ok(
  public.t4943b7c_calls_queued() = (SELECT before FROM t4943b7c_n)
  AND (SELECT NOT ran AND wanted IS FALSE AND enforced FROM public.ops_wake_guard_runs
        WHERE job_key = 'issue_4847_call_ai' ORDER BY id DESC LIMIT 1),
  'CA-3 enforce on and nothing woke it: the cron command sends no request and the skip is logged');

-- The recording lands (crm_call_recording_set queues the call) in another transaction: the next run goes.
SELECT public.t4943b7c_next_txn('issue_4847_call_ai');
UPDATE public.crm_calls SET recording_status = 'stored', ai_status = 'queued' WHERE id = '49430000-0000-4000-b7c8-000000000001';
SELECT public.t4943b7c_ok(public.t4943b7c_marks() = 1, 'CA-4 a call queued with its stored recording leaves a mark');
SELECT public.t4943b7c_run_call_ai();
SELECT public.t4943b7c_ok(
  public.t4943b7c_calls_queued() = (SELECT before FROM t4943b7c_n) + 1
  AND public.t4943b7c_marks() = 0
  AND (SELECT ran AND wanted FROM public.ops_wake_guard_runs WHERE job_key = 'issue_4847_call_ai' ORDER BY id DESC LIMIT 1),
  'CA-5 the next run (enforced) sends exactly one call-transcribe request and consumes the mark');

-- The call is still queued (that run failed before touching it): no new mark, and the job still runs.
SELECT public.t4943b7c_run_call_ai();
SELECT public.t4943b7c_ok(
  public.t4943b7c_calls_queued() = (SELECT before FROM t4943b7c_n) + 2
  AND public.t4943b7c_marks() = 0
  AND (SELECT ran AND wanted AND marks = 0 FROM public.ops_wake_guard_runs WHERE job_key = 'issue_4847_call_ai' ORDER BY id DESC LIMIT 1),
  'CA-5b a call still queued with no new mark keeps the enforced job running (due predicate)');

-- A call finished in its own transaction wakes the next run (a backlog over 5 keeps draining).
SELECT public.t4943b7c_next_txn('issue_4847_call_ai');
UPDATE public.crm_calls SET ai_status = 'done', updated_at = now() WHERE id = '49430000-0000-4000-b7c8-000000000001';
SELECT public.t4943b7c_ok(public.t4943b7c_marks() = 1, 'CA-6 a call leaving the queue wakes the next run');

DELETE FROM public.ops_wake_mark WHERE job_key = 'issue_4847_call_ai';
SELECT public.t4943b7c_next_txn('issue_4847_call_ai');
UPDATE public.ops_settings SET updated_by = 't4943b7c' WHERE key = 'pressone';
SELECT public.t4943b7c_ok(public.t4943b7c_marks() = 0, 'CA-7a another settings key leaves no mark');
INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('call_ai', '{"on": true}'::jsonb, 't4943b7c')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
SELECT public.t4943b7c_ok(public.t4943b7c_marks() = 1, 'CA-7b switching call_ai on leaves a mark');

-- A mark committed while a run is in progress survives to the next run.
SELECT public.issue_4943_b7a_wake_guard('issue_4847_call_ai');
SELECT public.t4943b7c_next_txn('issue_4847_call_ai');
UPDATE public.crm_calls SET ai_status = 'queued' WHERE id = '49430000-0000-4000-b7c8-000000000001';
SELECT public.t4943b7c_ok(
  public.t4943b7c_marks() = 1 AND public.issue_4943_b7a_wake_guard('issue_4847_call_ai') IS TRUE,
  'CA-8 a wake landing after a run consumed the marks makes the next run go');
UPDATE public.crm_calls SET ai_status = 'done' WHERE id = '49430000-0000-4000-b7c8-000000000001';
DELETE FROM public.ops_wake_mark WHERE job_key = 'issue_4847_call_ai';
SELECT public.t4943b7c_ok(public.issue_4943_b7a_wake_guard('issue_4847_call_ai') IS FALSE,
  'CA-9 with the queue empty and nothing new, the next run skips (enforced)');

-- A failed mark never fails the call write.
ALTER TABLE public.ops_wake_mark ADD CONSTRAINT t4943b7c_refuse CHECK (job_key <> 'issue_4847_call_ai') NOT VALID;
SELECT public.t4943b7c_next_txn('issue_4847_call_ai');
UPDATE public.crm_calls SET ai_status = 'failed' WHERE id = '49430000-0000-4000-b7c8-000000000001';
SELECT public.t4943b7c_ok(
  (SELECT ai_status FROM public.crm_calls WHERE id = '49430000-0000-4000-b7c8-000000000001') = 'failed',
  'CA-10 when the mark cannot be written the call update still lands');
ALTER TABLE public.ops_wake_mark DROP CONSTRAINT t4943b7c_refuse;
SELECT public.t4943b7c_enforce(false);

-- ── Rollback refuses an md5 mismatch; each slice restores only its own jobs; no argument = all ──
UPDATE public.ops_wake SET prior_command = prior_command || ' ' WHERE job_key = 'issue_4847_call_ai';
DO $t$ BEGIN
  PERFORM public.issue_4943_b7c_rollback_wake_guards();
  RAISE EXCEPTION 'T4943B7C FAIL: RB-1 rollback accepted a changed prior command';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE '#4943 B7a rollback refused: prior_command of issue_4847_call_ai%' THEN RAISE; END IF;
  RAISE NOTICE 'PASS  RB-1 rollback refuses a prior command whose md5 does not match production';
END $t$;
UPDATE public.ops_wake SET prior_command = rtrim(prior_command, ' ') WHERE job_key = 'issue_4847_call_ai';
SAVEPOINT t4943b7c_rb_all;
SELECT public.issue_4943_b7a_rollback_wake_guards(ARRAY['refresh_admin_place_pool_mv', 'crm_reconcile_live']);
SELECT public.t4943b7c_ok(
  strpos((SELECT command FROM cron.job WHERE jobname = 'issue_4847_call_ai'), 'issue_4943_b7a_wake_guard') > 0,
  'RB-2 the refused rollback changed nothing, and B7a''s own restore leaves the call AI guard alone');
ROLLBACK TO SAVEPOINT t4943b7c_rb_all;
CREATE TEMP TABLE t4943b7c_rb ON COMMIT DROP AS SELECT public.issue_4943_b7c_rollback_wake_guards() AS n;
SELECT public.t4943b7c_ok(
  (SELECT n FROM t4943b7c_rb) = 1
  AND md5((SELECT command FROM cron.job WHERE jobname = 'issue_4847_call_ai')) = '0e4b8015d08cdd74a0a902e80c9e016a'
  AND strpos((SELECT command FROM cron.job WHERE jobname = 'crm_reconcile_live'), 'issue_4943_b7a_wake_guard') > 0,
  'RB-3 B7c''s rollback restores the exact prior call AI command and nothing else');
ROLLBACK TO SAVEPOINT t4943b7c_rb_all;
SELECT public.issue_4943_b7a_rollback_wake_guards();
SELECT public.t4943b7c_ok(
  md5((SELECT command FROM cron.job WHERE jobname = 'issue_4847_call_ai')) = '0e4b8015d08cdd74a0a902e80c9e016a'
  AND (SELECT command FROM cron.job WHERE jobname = 'crm_reconcile_live') = 'SELECT public.crm_reconcile_live()',
  'RB-4 the no-argument rollback restores every guarded job, call AI included');

-- ── Shadow ──────────────────────────────────────────────────────────────────
DELETE FROM public.ops_wake_shadow_daily;
DELETE FROM public.ops_wake_guard_runs;
SELECT public.t4943b7c_ok(
  (SELECT count(*) FROM public.issue_4943_b7a_wake_shadow(24)
    WHERE job_key IN ('issue_4847_call_ai', 'orch_1203_rsvp_qr_backfill') AND NOT safe_to_enforce AND days_measured = 0) = 2,
  'SH-1 with no measured days neither B7c job is safe');

-- A run the guard called not wanted, and a call finished 2 minutes later: a miss.
INSERT INTO public.ops_wake_guard_runs (job_key, at, marks, wanted, enforced, ran)
VALUES ('issue_4847_call_ai', now() - interval '30 minutes', 0, false, false, true);
UPDATE public.crm_calls SET ai_status = 'done', updated_at = now() - interval '28 minutes'
 WHERE id = '49430000-0000-4000-b7c8-000000000001';
SELECT public.t4943b7c_ok(
  (SELECT misses = 1 AND did_work_runs = 1 AND said_not_wanted = 1 AND unknown = 0
     FROM public.issue_4943_b7a_wake_shadow(1) WHERE job_key = 'issue_4847_call_ai'),
  'SH-2 a run called not wanted that was followed by a finished call is a miss');

-- B7b's evidence, moved into functions, reads exactly what its window branches read.
INSERT INTO public.ops_wake_guard_runs (job_key, at, marks, wanted, enforced, ran, did_work) VALUES
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', now() - interval '40 minutes', 1, true, false, true, true),
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', now() - interval '35 minutes', 1, true, false, true, NULL);
SELECT public.t4943b7c_ok(
  public.ops_wake_work_meta_orch_1009_sub_d_ai_score_rescore_sweep(now() - interval '40 minutes', NULL) IS TRUE
  AND public.ops_wake_work_meta_orch_1009_sub_d_ai_score_rescore_sweep(now() - interval '35 minutes', NULL) IS FALSE
  AND public.ops_wake_work_kick_pending_thumb_backfill(now() - interval '1 hour', NULL) IS FALSE
  AND (SELECT did_work_runs = 1 AND unknown = 0 FROM public.issue_4943_b7a_wake_shadow(1)
        WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep'),
  'EV-1 B7b rescore evidence is the settled did_work (not settled = false), thumbs needs a new run row; no unknowns');

-- A woken job with no evidence function is unknown, so never safe.
INSERT INTO public.ops_wake (job_key, mode, runs_per_hour) VALUES ('t4943b7c_no_evidence', 'guard', 1);
INSERT INTO public.ops_wake_guard_runs (job_key, at, marks, wanted, enforced, ran)
VALUES ('t4943b7c_no_evidence', now() - interval '10 minutes', 1, true, false, true);
SELECT public.t4943b7c_ok(
  (SELECT unknown = 1 FROM public.issue_4943_b7a_wake_shadow(1) WHERE job_key = 't4943b7c_no_evidence')
  AND public.ops_wake_did_work('t4943b7c_no_evidence', now(), now()) IS NULL
  AND public.ops_wake_did_work('x; drop table y', now(), now()) IS NULL,
  'SH-3 a job without an evidence function counts as unknown (fails closed)');

INSERT INTO public.ops_wake_shadow_daily (day, job_key, expected_runs, backstop_runs, covered_runs, said_not_wanted, did_work_runs,
  misses, unknown, wakes, kicks, kicks_skipped_gap, kicks_skipped_locked, kicks_unknown)
SELECT (now() AT TIME ZONE 'UTC')::date - d, 'issue_4847_call_ai', 288, 288, 288, 280, 3, 0, 0, 6, 0, 0, 0, 0
FROM generate_series(1, 7) d;
SELECT public.t4943b7c_ok(
  (SELECT safe_to_enforce FROM public.issue_4943_b7a_wake_shadow(24) WHERE job_key = 'issue_4847_call_ai'),
  'SH-4 seven clean days make call AI safe');
UPDATE public.ops_wake_shadow_daily SET unknown = 1 WHERE job_key = 'issue_4847_call_ai' AND day = (now() AT TIME ZONE 'UTC')::date - 2;
SELECT public.t4943b7c_ok(
  (SELECT NOT safe_to_enforce FROM public.issue_4943_b7a_wake_shadow(24) WHERE job_key = 'issue_4847_call_ai'),
  'SH-5 one unknown run in the week is not safe');

ROLLBACK;
