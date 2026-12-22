-- #4943 step B slice B7b (20290314124943): the place pipeline jobs know when a change needs them.
--   rescore (meta_orch_1009_sub_d_ai_score_rescore_sweep) and thumbs (kick_pending_thumb_backfill) use the
--   B7a guard: source writes leave one mark per transaction; the cron command runs only when the guard
--   finds a mark (thumbs also while the global thumbs run is ready or running) or the switch is off;
--   any guard error runs the job. city_pipeline_tick is not guarded (clock-driven).
-- Per job: a source write leaves a mark; enforced with no mark the job skips; a mark committed while a
-- run is in progress makes the next run go (a second session, dblink); a guard error runs the job; the
-- revokes hold; the rollback refuses an md5 mismatch; safe_to_enforce is false with no data.
-- Runs after the full chain; BEGIN ... ROLLBACK (pg_net sends nothing). The two marks the second session
-- commits are removed after the ROLLBACK. Separate transactions in this session are simulated by clearing
-- the transaction-local flag 'issue_4943.wake_<job>' (what a new transaction starts with).
--
-- MINGLA-INVARIANT: I-4943-B7B-THUMBS-CARRY | issue #4943 | issue_4943_b7a_wake_guard says wanted for kick_pending_thumb_backfill while the global thumbs run ('ORCH-0957 place-photo thumbs' / GLOBAL) is ready or running, even with no mark, so the stale-heartbeat re-kick and killed-batch isolation never wait for a write.
-- MINGLA-INVARIANT: I-4943-B7B-ROLLBACK-BY-KEY | issue #4943 | issue_4943_b7a_rollback_wake_guards(text[]) restores only the named guarded jobs and refuses (restoring nothing) when any named prior_command misses its production md5; the zero-argument form covers every guarded job.
--
-- FAILS-ON-REVERT: without 20290314124943 O-0 raises (no B7b ops_wake rows, triggers or guarded commands).
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943b7b_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B7B FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

CREATE FUNCTION public.t4943b7b_next_txn(p_job text)
RETURNS void LANGUAGE sql AS $f$ SELECT set_config('issue_4943.wake_' || p_job, '', true) $f$;

CREATE FUNCTION public.t4943b7b_marks(p_job text)
RETURNS bigint LANGUAGE plpgsql AS $f$ BEGIN RETURN (SELECT count(*) FROM public.ops_wake_mark WHERE job_key = p_job); END $f$;

CREATE FUNCTION public.t4943b7b_enforce(p_job text, p_on boolean)
RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.admin_config (key, value, updated_at) VALUES ('issue_4943_wake_enforce:' || p_job, to_jsonb(p_on), now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
$f$;

CREATE FUNCTION public.t4943b7b_requests(p_fn text)
RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN RETURN (SELECT count(*) FROM net.http_request_queue q WHERE q.url LIKE '%/functions/v1/' || p_fn); END
$f$;

CREATE FUNCTION public.t4943b7b_verdict(p_job text)
RETURNS public.ops_wake_guard_runs LANGUAGE sql AS $f$
  SELECT * FROM public.ops_wake_guard_runs WHERE job_key = p_job ORDER BY id DESC LIMIT 1
$f$;

-- ── Objects, the rewritten commands, registry ───────────────────────────────
SELECT public.t4943b7b_ok(
  (SELECT mode || runs_per_hour FROM public.ops_wake WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep') = 'guard4'
  AND (SELECT mode || runs_per_hour FROM public.ops_wake WHERE job_key = 'kick_pending_thumb_backfill') = 'guard6'
  AND NOT EXISTS (SELECT 1 FROM public.ops_wake WHERE job_key = 'city_pipeline_tick')
  AND (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('ops_wake_rescore_place_pool_ins',
        'ops_wake_rescore_place_pool_upd', 'ops_wake_rescore_signal_definitions_ins', 'ops_wake_rescore_signal_definitions_upd',
        'ops_wake_rescore_place_scores', 'ops_wake_rescore_place_scores_truncate', 'ops_wake_thumbs_place_pool')) = 7
  -- No UPDATE OF: a BEFORE trigger (the thumb gate) can change a column the statement never named.
  AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname ~ '^ops_wake_(rescore|thumbs)_' AND NOT t.tgisinternal
                   AND strpos(pg_get_triggerdef(t.oid), 'UPDATE OF') > 0)
  AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname ~ '^ops_wake_(rescore|thumbs)_' AND NOT t.tgisinternal
                   AND (strpos(pg_get_triggerdef(t.oid), 'issue_4943.wake_') = 0
                        OR strpos(pg_get_triggerdef(t.oid), 'ops_wake_mark_on_change') = 0))
  AND (SELECT value FROM public.admin_config WHERE key = 'issue_4943_wake_enforce:meta_orch_1009_sub_d_ai_score_rescore_sweep') = 'false'::jsonb
  AND (SELECT value FROM public.admin_config WHERE key = 'issue_4943_wake_enforce:kick_pending_thumb_backfill') = 'false'::jsonb,
  'O-0 two guard jobs (4 and 6 runs an hour), seven mark triggers short-circuiting on the flag, none UPDATE OF, switches seeded off; 134 not in');

SELECT public.t4943b7b_ok(
  (SELECT command FROM cron.job WHERE jobname = 'meta_orch_1009_sub_d_ai_score_rescore_sweep')
     = 'SELECT public.tg_meta_orch_1009_sub_d_kick_rescores() WHERE public.issue_4943_b7a_wake_guard(''meta_orch_1009_sub_d_ai_score_rescore_sweep'')'
  AND (SELECT command FROM cron.job WHERE jobname = 'kick_pending_thumb_backfill')
     = 'SELECT public.tg_kick_pending_thumb_backfill() WHERE public.issue_4943_b7a_wake_guard(''kick_pending_thumb_backfill'')'
  AND (SELECT schedule FROM cron.job WHERE jobname = 'meta_orch_1009_sub_d_ai_score_rescore_sweep') = '*/15 * * * *'
  AND (SELECT schedule FROM cron.job WHERE jobname = 'kick_pending_thumb_backfill') = '1,11,21,31,41,51 * * * *'
  AND (SELECT md5(prior_command) FROM public.ops_wake WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep') = '8f7b2c4f273c912d2b575e0e6bc44174'
  AND (SELECT md5(prior_command) FROM public.ops_wake WHERE job_key = 'kick_pending_thumb_backfill') = 'e1c7744e09236c3e1bf5623fb47cb094'
  AND strpos((SELECT command FROM cron.job WHERE jobname = 'city_pipeline_tick'), 'wake_guard') = 0
  AND (SELECT count(*) FROM public.ops_cron_registry WHERE jobname IN ('meta_orch_1009_sub_d_ai_score_rescore_sweep', 'kick_pending_thumb_backfill')
        AND owner_migration = '20290314124943_issue_4943_b7b_wake_places.sql') = 2
  AND NOT EXISTS (SELECT 1 FROM public.issue_4943_cron_registry_drift() WHERE problem <> 'missing'),
  'O-1 each command is its exact prior statement plus the guard, schedules unchanged, prior md5 kept, registry owned, no drift');

SELECT public.t4943b7b_ok(
  NOT EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
                  unnest(ARRAY['public.issue_4943_b7a_wake_guard(text)', 'public.issue_4943_b7a_rollback_wake_guards()',
                               'public.issue_4943_b7a_rollback_wake_guards(text[])', 'public.ops_wake_mark_on_change()',
                               'public.issue_4943_b7a_wake_housekeeping()',
                               'public.issue_4943_b7a_wake_window(timestamptz,timestamptz)',
                               'public.issue_4943_b7b_wake_due(text)', 'public.issue_4943_b7b_wake_settle(text,boolean)']) f
    WHERE has_function_privilege(r, f, 'execute'))
  AND NOT EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
                  unnest(ARRAY['public.ops_wake', 'public.ops_wake_mark', 'public.ops_wake_guard_runs', 'public.ops_wake_shadow_daily',
                               'public.ops_wake_net_request']) t,
                  unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
    WHERE has_table_privilege(r, t, p))
  AND has_function_privilege('service_role', 'public.issue_4943_b7a_wake_shadow(integer)', 'execute')
  AND NOT has_function_privilege('anon', 'public.issue_4943_b7a_wake_shadow(integer)', 'execute'),
  'P-1 no client role and not service_role may run the guard, either rollback, the mark function, housekeeping or the window, or write the tables');

-- ── Fixtures ────────────────────────────────────────────────────────────────
DELETE FROM vault.secrets WHERE name IN ('supabase_url', 'service_role_key');
SELECT vault.create_secret('http://wake.invalid', 'supabase_url');
SELECT vault.create_secret('t4943b7b-not-a-key', 'service_role_key');
INSERT INTO storage.buckets (id, name) VALUES ('place-photos', 'place-photos') ON CONFLICT (id) DO NOTHING;

SET LOCAL session_replication_role = replica;
INSERT INTO public.signal_definitions (id, label, kind, is_active, current_version_id)
VALUES ('t4943b7b_sig', 'T4943b7b signal', 'quality-grounded', true, '49430000-0000-4000-b7b1-000000000001');
INSERT INTO public.signal_definition_versions (id, signal_id, version_label, config)
VALUES ('49430000-0000-4000-b7b1-000000000001', 't4943b7b_sig', 'v1', '{}'::jsonb);
-- A servable place with a new AI result and no score: one stale pair for the sweep.
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active, is_servable, stored_photo_urls, thumbs_backfilled_at, ai_signal_scores)
VALUES ('49430000-0000-4000-b7b2-000000000001', 'T4943b7b stale', 6.5, 3.4, 'Lagos', true, true,
        ARRAY['https://x.supabase.co/storage/v1/object/public/place-photos/t4943b7b/1.jpg'], now(),
        '{"t4943b7b_sig": {"evaluated_at": "2026-12-01T00:00:00Z"}}'::jsonb);
SET LOCAL session_replication_role = origin;
DELETE FROM public.ops_wake_mark;
DELETE FROM public.ops_wake_guard_runs;
UPDATE public.photo_backfill_runs SET status = 'completed'
 WHERE city = 'ORCH-0957 place-photo thumbs' AND country = 'GLOBAL' AND status IN ('ready', 'running');

-- ── Both jobs: a mark committed while a run is in progress makes the next run go ──
-- A second session opens a transaction and leaves a mark it has not committed; the run in progress
-- (the guard) cannot see it and says skip; the session commits; the next run sees it and goes.
-- Runs before any ALTER TABLE here: this transaction must not hold a lock that blocks the second session.
SELECT public.t4943b7b_enforce('meta_orch_1009_sub_d_ai_score_rescore_sweep', true);
SELECT public.t4943b7b_enforce('kick_pending_thumb_backfill', true);
CREATE EXTENSION IF NOT EXISTS dblink;
SELECT dblink_connect('t4943b7b_writer', 'dbname=' || current_database() || ' user=postgres');
CREATE TEMP TABLE t4943b7b_race (job text, during boolean, after boolean) ON COMMIT DROP;
DO $t$
DECLARE v_job text;
BEGIN
  FOREACH v_job IN ARRAY ARRAY['meta_orch_1009_sub_d_ai_score_rescore_sweep', 'kick_pending_thumb_backfill'] LOOP
    PERFORM dblink_exec('t4943b7b_writer', 'BEGIN');
    PERFORM dblink_exec('t4943b7b_writer', format('INSERT INTO public.ops_wake_mark (job_key) VALUES (%L)', v_job));
    INSERT INTO t4943b7b_race (job, during) VALUES (v_job, public.issue_4943_b7a_wake_guard(v_job));
    PERFORM dblink_exec('t4943b7b_writer', 'COMMIT');
    UPDATE t4943b7b_race SET after = public.issue_4943_b7a_wake_guard(v_job) WHERE job = v_job;
  END LOOP;
END $t$;
SELECT dblink_disconnect('t4943b7b_writer');
SELECT public.t4943b7b_ok(
  (SELECT count(*) FROM t4943b7b_race WHERE during IS FALSE AND after IS TRUE) = 2,
  'C-1 per job: a mark not yet committed during a run is left for the next run, which goes once it commits');
SELECT public.t4943b7b_enforce('meta_orch_1009_sub_d_ai_score_rescore_sweep', false);
SELECT public.t4943b7b_enforce('kick_pending_thumb_backfill', false);
DELETE FROM public.ops_wake_guard_runs;

-- ── Rescore: sources ────────────────────────────────────────────────────────
SELECT public.t4943b7b_next_txn('meta_orch_1009_sub_d_ai_score_rescore_sweep');
UPDATE public.place_pool SET name = 'T4943b7b renamed', ai_signal_scores = ai_signal_scores
 WHERE id = '49430000-0000-4000-b7b2-000000000001';
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active, ai_signal_scores)
VALUES ('49430000-0000-4000-b7b2-000000000002', 'T4943b7b not servable', 6.5, 3.4, 'Lagos', true, '{"t4943b7b_sig": {}}'::jsonb);
SELECT public.t4943b7b_ok(public.t4943b7b_marks('meta_orch_1009_sub_d_ai_score_rescore_sweep') = 0,
  'R-1 a rename, an unchanged AI result and a place that is not servable leave no rescore mark');

UPDATE public.place_pool SET ai_signal_scores = '{"t4943b7b_sig": {"evaluated_at": "2026-12-02T00:00:00Z"}}'::jsonb
 WHERE id = '49430000-0000-4000-b7b2-000000000001';
SELECT public.t4943b7b_ok(public.t4943b7b_marks('meta_orch_1009_sub_d_ai_score_rescore_sweep') = 1,
  'R-2 a new AI result on a servable place leaves one rescore mark');

SELECT public.t4943b7b_next_txn('meta_orch_1009_sub_d_ai_score_rescore_sweep');
UPDATE public.signal_definitions SET label = 'T4943b7b renamed' WHERE id = 't4943b7b_sig';  -- unchanged: no mark
UPDATE public.signal_definitions SET is_active = false WHERE id = 't4943b7b_sig';           -- inactive: no mark
SELECT public.t4943b7b_next_txn('meta_orch_1009_sub_d_ai_score_rescore_sweep');
UPDATE public.signal_definitions SET is_active = true WHERE id = 't4943b7b_sig';
SELECT public.t4943b7b_next_txn('meta_orch_1009_sub_d_ai_score_rescore_sweep');
DELETE FROM public.place_scores WHERE signal_id = 't4943b7b_sig';  -- no rows: no mark
SELECT public.t4943b7b_ok(public.t4943b7b_marks('meta_orch_1009_sub_d_ai_score_rescore_sweep') = 2,
  'R-3 a signal turned active with a current version leaves a mark; a rename, a deactivation and a delete of nothing do not');

-- 10,000 score rows in one statement (a scorer page): one mark.
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active)
SELECT ('49430000-0000-4000-b7b3-' || lpad(g::text, 12, '0'))::uuid, 'T4943b7b bulk ' || g, 6.5, 3.4, 'Lagos', true
FROM generate_series(1, 10000) g;
DELETE FROM public.ops_wake_mark;
SELECT public.t4943b7b_next_txn('meta_orch_1009_sub_d_ai_score_rescore_sweep');
INSERT INTO public.place_scores (place_id, signal_id, score, scored_at)
SELECT ('49430000-0000-4000-b7b3-' || lpad(g::text, 12, '0'))::uuid, 't4943b7b_sig', 50, now() - interval '1 day'
FROM generate_series(1, 10000) g;
SELECT public.t4943b7b_ok(public.t4943b7b_marks('meta_orch_1009_sub_d_ai_score_rescore_sweep') = 1,
  'R-4 10,000 place_scores rows in one statement leave one mark (the scorer''s own page wakes the next sweep)');

-- ── Rescore: guard semantics with the real command ──────────────────────────
DELETE FROM public.ops_wake_mark;
SELECT public.t4943b7b_enforce('meta_orch_1009_sub_d_ai_score_rescore_sweep', true);
-- No scorer call of this job is waiting for an answer.
DELETE FROM public.ops_wake_net_request WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep';
CREATE TEMP TABLE t4943b7b_cmd (job text, n integer) ON COMMIT DROP;
CREATE TEMP TABLE t4943b7b_n (job text, before bigint) ON COMMIT DROP;
INSERT INTO t4943b7b_n VALUES ('rescore', public.t4943b7b_requests('run-signal-scorer'));
INSERT INTO t4943b7b_cmd SELECT 'rescore', 1 FROM (
  SELECT public.tg_meta_orch_1009_sub_d_kick_rescores() WHERE public.issue_4943_b7a_wake_guard('meta_orch_1009_sub_d_ai_score_rescore_sweep')) x;
SELECT public.t4943b7b_ok(
  EXISTS (SELECT 1 FROM public.pg_meta_orch_1009_sub_d_select_stale_pairs(500) s
           WHERE s.place_id = '49430000-0000-4000-b7b2-000000000001' AND s.signal_id = 't4943b7b_sig')
  AND (SELECT count(*) FROM t4943b7b_cmd WHERE job = 'rescore') = 0
  AND public.t4943b7b_requests('run-signal-scorer') = (SELECT before FROM t4943b7b_n WHERE job = 'rescore')
  AND (SELECT NOT ran AND NOT wanted AND enforced AND marks = 0
         FROM public.t4943b7b_verdict('meta_orch_1009_sub_d_ai_score_rescore_sweep')),
  'R-5 enforced with no mark the guarded sweep skips (a stale pair waits, no scorer call) and the skip is logged');

SELECT public.t4943b7b_next_txn('meta_orch_1009_sub_d_ai_score_rescore_sweep');
UPDATE public.place_pool SET ai_signal_scores = '{"t4943b7b_sig": {"evaluated_at": "2026-12-03T00:00:00Z"}}'::jsonb
 WHERE id = '49430000-0000-4000-b7b2-000000000001';
INSERT INTO t4943b7b_cmd SELECT 'rescore', 1 FROM (
  SELECT public.tg_meta_orch_1009_sub_d_kick_rescores() WHERE public.issue_4943_b7a_wake_guard('meta_orch_1009_sub_d_ai_score_rescore_sweep')) x;
SELECT public.t4943b7b_ok(
  (SELECT count(*) FROM t4943b7b_cmd WHERE job = 'rescore') = 1
  AND public.t4943b7b_requests('run-signal-scorer') = (SELECT before FROM t4943b7b_n WHERE job = 'rescore') + 1
  AND EXISTS (SELECT 1 FROM net.http_request_queue q
               WHERE q.url = 'http://wake.invalid/functions/v1/run-signal-scorer'
                 AND convert_from(q.body, 'utf8')::jsonb @> '{"signal_id": "t4943b7b_sig", "place_ids": ["49430000-0000-4000-b7b2-000000000001"]}'::jsonb)
  AND public.t4943b7b_marks('meta_orch_1009_sub_d_ai_score_rescore_sweep') = 0
  AND (SELECT array_agg(n.request_id) FROM public.ops_wake_net_request n
        WHERE n.job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep')
      = (SELECT array_agg(q.id) FROM net.http_request_queue q WHERE q.url LIKE '%/functions/v1/run-signal-scorer'),
  'R-6 a new AI result wakes the next run: it goes, calls the scorer for the stale pair (its request id recorded) and consumes the mark');

-- The job's own writes (in the guard's transaction) do not wake it again.
UPDATE public.place_pool SET ai_signal_scores = '{"t4943b7b_sig": {"evaluated_at": "2026-12-04T00:00:00Z"}}'::jsonb
 WHERE id = '49430000-0000-4000-b7b2-000000000001';
SELECT public.t4943b7b_ok(public.t4943b7b_marks('meta_orch_1009_sub_d_ai_score_rescore_sweep') = 0,
  'R-7 a qualifying write in the guard''s own transaction leaves no mark');

-- A scorer that fails every page writes nothing (no mark), yet the next sweep retries it: N-3, this job's own 500.
INSERT INTO net._http_response (id, status_code, content, created)
SELECT n.request_id, 500, '{"error":"page failed"}', now()
FROM public.ops_wake_net_request n WHERE n.job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep';
DELETE FROM public.ops_wake_mark;
CREATE TEMP TABLE t4943b7b_g (job text, ran boolean) ON COMMIT DROP;
INSERT INTO t4943b7b_g SELECT 'n3', public.issue_4943_b7a_wake_guard('meta_orch_1009_sub_d_ai_score_rescore_sweep');
SELECT public.t4943b7b_ok(
  (SELECT ran FROM t4943b7b_g WHERE job = 'n3')
  AND (SELECT ran AND wanted AND marks = 0 FROM public.t4943b7b_verdict('meta_orch_1009_sub_d_ai_score_rescore_sweep'))
  AND (SELECT did_work FROM public.ops_wake_guard_runs WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep' AND ran
        ORDER BY id DESC OFFSET 1 LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM public.ops_wake_net_request WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep'),
  'N-3 this job''s own scorer call answering 500 wakes the next sweep (enforced, no mark); the failed run did work; the answered call leaves');

-- N-1 and N-2: the sweep that just went made no scorer call; another job's pg_net answers (a 200, then a 500)
-- never count for this job.
INSERT INTO net._http_response (id, status_code, content, created)
VALUES (nextval('net.http_request_queue_id_seq'), 200, '{"success":true}', now());
INSERT INTO t4943b7b_g SELECT 'n1', public.issue_4943_b7a_wake_guard('meta_orch_1009_sub_d_ai_score_rescore_sweep');
SELECT public.t4943b7b_ok(
  (SELECT NOT ran FROM t4943b7b_g WHERE job = 'n1')
  AND (SELECT did_work IS FALSE FROM public.ops_wake_guard_runs WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep' AND ran
        ORDER BY id DESC LIMIT 1),
  'N-1 another job''s 200 does not mark the rescore run as having done work (its run settles did_work = false; next skips)');
-- A sweep goes (a mark) and makes no scorer call; meanwhile another job's call fails.
INSERT INTO public.ops_wake_mark (job_key) VALUES ('meta_orch_1009_sub_d_ai_score_rescore_sweep');
INSERT INTO t4943b7b_g SELECT 'n2-run', public.issue_4943_b7a_wake_guard('meta_orch_1009_sub_d_ai_score_rescore_sweep');
INSERT INTO net._http_response (id, status_code, content, created)
VALUES (nextval('net.http_request_queue_id_seq'), 500, 'other job', now());
INSERT INTO t4943b7b_g SELECT 'n2', public.issue_4943_b7a_wake_guard('meta_orch_1009_sub_d_ai_score_rescore_sweep');
SELECT public.t4943b7b_ok((SELECT ran FROM t4943b7b_g WHERE job = 'n2-run') AND (SELECT NOT ran FROM t4943b7b_g WHERE job = 'n2'),
  'N-2 another job''s 500 does not wake the rescore (enforced, no mark: skip)');

-- A 200 whose body reports an error is a failed call too.
INSERT INTO public.ops_wake_net_request (job_key, request_id) VALUES ('meta_orch_1009_sub_d_ai_score_rescore_sweep', nextval('net.http_request_queue_id_seq'));
INSERT INTO net._http_response (id, status_code, content, created)
SELECT max(request_id), 200, '{"error":"scorer failed","scored":0}', now() FROM public.ops_wake_net_request;
INSERT INTO t4943b7b_g SELECT 'n5', public.issue_4943_b7a_wake_guard('meta_orch_1009_sub_d_ai_score_rescore_sweep');
SELECT public.t4943b7b_ok((SELECT ran FROM t4943b7b_g WHERE job = 'n5'),
  'N-5 this job''s call answering 200 with an error body wakes the next sweep');

-- N-4: a call with no answer is carried (and wakes, fail open) until answered or 6 h pass; then its run is an unknown.
INSERT INTO public.ops_wake_guard_runs (job_key, at, marks, wanted, enforced, ran)
VALUES ('meta_orch_1009_sub_d_ai_score_rescore_sweep', now() - interval '7 hours', 1, true, true, true),
       ('meta_orch_1009_sub_d_ai_score_rescore_sweep', now() - interval '1 hour', 1, true, true, true);
INSERT INTO public.ops_wake_net_request (job_key, request_id, at) VALUES
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', nextval('net.http_request_queue_id_seq'), now() - interval '7 hours'),
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', nextval('net.http_request_queue_id_seq'), now() - interval '1 hour');
INSERT INTO t4943b7b_g SELECT 'n4', public.issue_4943_b7a_wake_guard('meta_orch_1009_sub_d_ai_score_rescore_sweep');
SELECT public.t4943b7b_ok(
  (SELECT ran FROM t4943b7b_g WHERE job = 'n4')
  AND (SELECT reason = 'response_unknown' AND did_work FROM public.ops_wake_guard_runs
        WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep' AND at = now() - interval '7 hours')
  AND (SELECT reason IS NULL AND did_work FROM public.ops_wake_guard_runs
        WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep' AND at = now() - interval '1 hour')
  AND (SELECT array_agg(at) FROM public.ops_wake_net_request WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep')
      = ARRAY[now() - interval '1 hour'],
  'N-4 an unanswered call wakes the next sweep; after 6 h its run counts as unknown (not did_work = false) and the call leaves; a 1-hour-old one is carried');
SELECT public.t4943b7b_ok(
  (SELECT s.unknown >= 1 FROM public.issue_4943_b7a_wake_shadow(8) s WHERE s.job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep'),
  'N-4b the shadow reports that run as unknown');
DELETE FROM public.ops_wake_net_request WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep';

-- A3: a parked place with AI scores becomes servable when the thumb job writes its flag; only the thumb
-- gate's BEFORE trigger sets is_servable, the statement names thumbs_backfilled_at alone.
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active, is_servable, stored_photo_urls)
VALUES ('49430000-0000-4000-b7b2-000000000003', 'T4943b7b parked', 6.5, 3.4, 'Lagos', true, true,
        ARRAY['https://x.supabase.co/storage/v1/object/public/place-photos/t4943b7b/a3.jpg']);
UPDATE public.place_pool SET ai_signal_scores = '{"t4943b7b_sig": {"evaluated_at": "2026-12-05T00:00:00Z"}}'::jsonb
 WHERE id = '49430000-0000-4000-b7b2-000000000003';
SELECT public.t4943b7b_next_txn('meta_orch_1009_sub_d_ai_score_rescore_sweep');
DELETE FROM public.ops_wake_mark;
UPDATE public.place_pool SET thumbs_backfilled_at = now() WHERE id = '49430000-0000-4000-b7b2-000000000003';
SELECT public.t4943b7b_ok(
  (SELECT is_servable FROM public.place_pool WHERE id = '49430000-0000-4000-b7b2-000000000003')
  AND public.t4943b7b_marks('meta_orch_1009_sub_d_ai_score_rescore_sweep') = 1,
  'A3 a place the thumb gate makes servable (the statement names only thumbs_backfilled_at) wakes the rescore');

-- Any guard error runs the job, even enforced.
ALTER TABLE public.ops_wake_mark RENAME TO t4943b7b_gone;
SELECT public.t4943b7b_ok(
  public.issue_4943_b7a_wake_guard('meta_orch_1009_sub_d_ai_score_rescore_sweep') IS TRUE
  AND (SELECT ran AND wanted IS NULL AND reason = 'guard_error'
         FROM public.t4943b7b_verdict('meta_orch_1009_sub_d_ai_score_rescore_sweep')),
  'R-8 a guard error (no mark table) means the sweep runs, enforced, and the error is logged');
ALTER TABLE public.t4943b7b_gone RENAME TO ops_wake_mark;

-- A failed mark never fails the write.
ALTER TABLE public.ops_wake_mark ADD CONSTRAINT t4943b7b_refuse
  CHECK (job_key <> 'meta_orch_1009_sub_d_ai_score_rescore_sweep') NOT VALID;
SELECT public.t4943b7b_next_txn('meta_orch_1009_sub_d_ai_score_rescore_sweep');
INSERT INTO public.place_scores (place_id, signal_id, score)
VALUES ('49430000-0000-4000-b7b2-000000000001', 't4943b7b_sig', 70);
SELECT public.t4943b7b_ok(
  EXISTS (SELECT 1 FROM public.place_scores WHERE place_id = '49430000-0000-4000-b7b2-000000000001' AND score = 70),
  'R-9 when the mark cannot be written the score write still lands');
ALTER TABLE public.ops_wake_mark DROP CONSTRAINT t4943b7b_refuse;

-- ── Thumbs: sources ─────────────────────────────────────────────────────────
DELETE FROM public.ops_wake_mark;
SELECT public.t4943b7b_next_txn('kick_pending_thumb_backfill');
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active, is_servable, stored_photo_urls, thumbs_backfilled_at) VALUES
  ('49430000-0000-4000-b7b4-000000000001', 'T4943b7b no photos', 6.5, 3.4, 'Lagos', true, false, '{}'::text[], NULL),
  ('49430000-0000-4000-b7b4-000000000002', 'T4943b7b thumbed', 6.5, 3.4, 'Lagos', true, true,
   ARRAY['https://x.supabase.co/storage/v1/object/public/place-photos/t4943b7b/2.jpg'], now());
UPDATE public.place_pool SET name = 'T4943b7b renamed again' WHERE id = '49430000-0000-4000-b7b4-000000000002';
SELECT public.t4943b7b_ok(public.t4943b7b_marks('kick_pending_thumb_backfill') = 0,
  'T-1 a place without photos, an already-thumbed place and a rename leave no thumbs mark');

INSERT INTO public.place_pool (id, name, lat, lng, city, is_active, is_servable, stored_photo_urls)
VALUES ('49430000-0000-4000-b7b4-000000000003', 'T4943b7b needs thumbs', 6.5, 3.4, 'Lagos', true, true,
        ARRAY['https://x.supabase.co/storage/v1/object/public/place-photos/t4943b7b/3.jpg']);
SELECT public.t4943b7b_ok(
  (SELECT thumbs_serve_pending AND NOT is_servable FROM public.place_pool WHERE id = '49430000-0000-4000-b7b4-000000000003')
  AND public.t4943b7b_marks('kick_pending_thumb_backfill') = 1,
  'T-2 a new place with stored photos and no thumbnails (parked by the thumb gate) leaves one thumbs mark');

DELETE FROM public.ops_wake_mark;
SELECT public.t4943b7b_next_txn('kick_pending_thumb_backfill');
UPDATE public.place_pool SET thumbs_failed_at = NULL, thumbs_backfilled_at = NULL,
       stored_photo_urls = ARRAY['https://x.supabase.co/storage/v1/object/public/place-photos/t4943b7b/b.jpg']
 WHERE id::text LIKE '49430000-0000-4000-b7b3-%';
SELECT public.t4943b7b_ok(
  public.t4943b7b_marks('kick_pending_thumb_backfill') = 0,
  'T-3 10,000 places given photos but never made servable or parked leave no mark');
SELECT public.t4943b7b_next_txn('kick_pending_thumb_backfill');
UPDATE public.place_pool SET thumbs_serve_pending = true WHERE id::text LIKE '49430000-0000-4000-b7b3-%';
SELECT public.t4943b7b_ok(
  public.t4943b7b_marks('kick_pending_thumb_backfill') = 1,
  'T-4 10,000 places parked for thumbnails in one statement leave one mark');

-- ── Thumbs: guard semantics with the real command ───────────────────────────
-- Nothing pending: every test place gets its thumbnails or a terminal failure.
UPDATE public.place_pool SET thumbs_failed_at = now()
 WHERE id::text LIKE '49430000-0000-4000-b7b%' AND thumbs_backfilled_at IS NULL AND thumbs_failed_at IS NULL;
DELETE FROM public.ops_wake_mark;
SELECT public.t4943b7b_enforce('kick_pending_thumb_backfill', true);
INSERT INTO t4943b7b_n VALUES ('thumbs', public.t4943b7b_requests('backfill-place-photo-thumbs'));
INSERT INTO t4943b7b_cmd SELECT 'thumbs', 1 FROM (
  SELECT public.tg_kick_pending_thumb_backfill() WHERE public.issue_4943_b7a_wake_guard('kick_pending_thumb_backfill')) x;
SELECT public.t4943b7b_ok(
  (SELECT count(*) FROM t4943b7b_cmd WHERE job = 'thumbs') = 0
  AND public.t4943b7b_requests('backfill-place-photo-thumbs') = (SELECT before FROM t4943b7b_n WHERE job = 'thumbs')
  AND (SELECT NOT ran AND NOT wanted AND enforced FROM public.t4943b7b_verdict('kick_pending_thumb_backfill')),
  'T-5 enforced with no mark, no active run and no pending place the guarded kicker skips (no ensure_auto_run call), logged');

-- Carry: an active global thumbs run needs every run, mark or not.
INSERT INTO public.photo_backfill_runs (id, city, country, total_places, total_batches, status, mode)
VALUES ('49430000-0000-4000-b7b5-000000000001', 'ORCH-0957 place-photo thumbs', 'GLOBAL', 1, 1, 'running', 'pre_photo_passed');
SELECT public.t4943b7b_ok(
  public.issue_4943_b7a_wake_guard('kick_pending_thumb_backfill') IS TRUE
  AND (SELECT ran AND wanted AND marks = 0 FROM public.t4943b7b_verdict('kick_pending_thumb_backfill')),
  'T-6 with the global thumbs run running and no mark the guard still says run (carry)');
UPDATE public.photo_backfill_runs SET status = 'paused' WHERE id = '49430000-0000-4000-b7b5-000000000001';
SELECT public.t4943b7b_ok(public.issue_4943_b7a_wake_guard('kick_pending_thumb_backfill') IS FALSE,
  'T-7 a paused run is no carry: enforced with no mark the guard says skip');
UPDATE public.photo_backfill_runs SET status = 'completed' WHERE id = '49430000-0000-4000-b7b5-000000000001';

SELECT public.t4943b7b_next_txn('kick_pending_thumb_backfill');
UPDATE public.place_pool SET thumbs_failed_at = NULL WHERE id = '49430000-0000-4000-b7b4-000000000003';
INSERT INTO t4943b7b_cmd SELECT 'thumbs', 1 FROM (
  SELECT public.tg_kick_pending_thumb_backfill() WHERE public.issue_4943_b7a_wake_guard('kick_pending_thumb_backfill')) x;
SELECT public.t4943b7b_ok(
  (SELECT count(*) FROM t4943b7b_cmd WHERE job = 'thumbs') = 1
  AND EXISTS (SELECT 1 FROM net.http_request_queue q
               WHERE q.url LIKE '%/functions/v1/backfill-place-photo-thumbs'
                 AND convert_from(q.body, 'utf8')::jsonb = '{"action": "ensure_auto_run"}'::jsonb)
  AND public.t4943b7b_marks('kick_pending_thumb_backfill') = 0,
  'T-8 a place waiting for thumbnails wakes the next run: it goes, calls ensure_auto_run and consumes the mark');

UPDATE public.place_pool SET thumbs_failed_at = NULL WHERE id = '49430000-0000-4000-b7b4-000000000003';
SELECT public.t4943b7b_ok(public.t4943b7b_marks('kick_pending_thumb_backfill') = 0,
  'T-9 a qualifying write in the guard''s own transaction leaves no mark');

-- B: a transient failure (the edge only bumps thumbs_attempts; the place stays pending) is retried with no mark.
SELECT public.t4943b7b_next_txn('kick_pending_thumb_backfill');
UPDATE public.place_pool SET thumbs_attempts = coalesce(thumbs_attempts, 0) + 1, thumbs_last_error = 'timeout'
 WHERE id = '49430000-0000-4000-b7b4-000000000003';
DELETE FROM public.ops_wake_mark;
SELECT public.t4943b7b_ok(
  public.issue_4943_b7a_wake_guard('kick_pending_thumb_backfill') IS TRUE
  AND (SELECT ran AND wanted AND marks = 0 FROM public.t4943b7b_verdict('kick_pending_thumb_backfill')),
  'B a place still pending after a failed attempt is retried by the next run (enforced, no mark)');

-- C2: a place turns pending while a run is active; the carry tick consumes its mark; the run completes
-- without it. The next run still goes.
UPDATE public.place_pool SET thumbs_failed_at = now() WHERE id = '49430000-0000-4000-b7b4-000000000003';
UPDATE public.photo_backfill_runs SET status = 'running' WHERE id = '49430000-0000-4000-b7b5-000000000001';
SELECT public.t4943b7b_next_txn('kick_pending_thumb_backfill');
UPDATE public.place_pool SET thumbs_failed_at = NULL WHERE id = '49430000-0000-4000-b7b4-000000000003';
SELECT public.t4943b7b_ok(public.issue_4943_b7a_wake_guard('kick_pending_thumb_backfill') IS TRUE
  AND public.t4943b7b_marks('kick_pending_thumb_backfill') = 0,
  'C2-a the carry tick during the run consumes the new place''s mark');
UPDATE public.photo_backfill_runs SET status = 'completed' WHERE id = '49430000-0000-4000-b7b5-000000000001';
SELECT public.t4943b7b_ok(
  public.issue_4943_b7a_wake_guard('kick_pending_thumb_backfill') IS TRUE
  AND (SELECT ran AND wanted AND marks = 0 FROM public.t4943b7b_verdict('kick_pending_thumb_backfill')),
  'C2 after the run completes the place still pending is served by the next run (enforced, no mark)');
UPDATE public.place_pool SET thumbs_failed_at = now() WHERE id = '49430000-0000-4000-b7b4-000000000003';

ALTER TABLE public.photo_backfill_runs RENAME TO t4943b7b_runs_gone;
SELECT public.t4943b7b_ok(
  public.issue_4943_b7a_wake_guard('kick_pending_thumb_backfill') IS TRUE
  AND (SELECT ran AND wanted IS NULL AND reason = 'guard_error' FROM public.t4943b7b_verdict('kick_pending_thumb_backfill')),
  'T-10 a guard error (the due predicate cannot be read) means the kicker runs, enforced, and the error is logged');
ALTER TABLE public.t4943b7b_runs_gone RENAME TO photo_backfill_runs;

-- ── Rollback by key, refusing an md5 mismatch ───────────────────────────────
UPDATE public.ops_wake SET prior_command = prior_command || ' ' WHERE job_key = 'kick_pending_thumb_backfill';
DO $t$ BEGIN
  PERFORM public.issue_4943_b7a_rollback_wake_guards(ARRAY['meta_orch_1009_sub_d_ai_score_rescore_sweep', 'kick_pending_thumb_backfill']);
  RAISE EXCEPTION 'T4943B7B FAIL: RB-1 rollback accepted a changed prior command';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE '#4943 B7a rollback refused%' THEN RAISE; END IF;
  RAISE NOTICE 'PASS  RB-1 the B7b rollback refuses a prior command whose md5 does not match production';
END $t$;
DO $t$ BEGIN
  PERFORM public.issue_4943_b7a_rollback_wake_guards();
  RAISE EXCEPTION 'T4943B7B FAIL: RB-2 the all-jobs rollback accepted a changed B7b prior command';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE '#4943 B7a rollback refused%' THEN RAISE; END IF;
  RAISE NOTICE 'PASS  RB-2 the all-jobs rollback refuses it too';
END $t$;
SELECT public.t4943b7b_ok(
  strpos((SELECT command FROM cron.job WHERE jobname = 'meta_orch_1009_sub_d_ai_score_rescore_sweep'), 'wake_guard') > 0
  AND strpos((SELECT command FROM cron.job WHERE jobname = 'kick_pending_thumb_backfill'), 'wake_guard') > 0,
  'RB-3 a refused rollback changed nothing (both commands still guarded)');

-- Drop the one added space (the production command itself ends with a space).
UPDATE public.ops_wake SET prior_command = left(prior_command, length(prior_command) - 1) WHERE job_key = 'kick_pending_thumb_backfill';
CREATE TEMP TABLE t4943b7b_rb ON COMMIT DROP AS
  SELECT public.issue_4943_b7a_rollback_wake_guards(ARRAY['meta_orch_1009_sub_d_ai_score_rescore_sweep', 'kick_pending_thumb_backfill']) AS n;
SELECT public.t4943b7b_ok(
  (SELECT n FROM t4943b7b_rb) = 2
  AND (SELECT command FROM cron.job WHERE jobname = 'meta_orch_1009_sub_d_ai_score_rescore_sweep') = ' SELECT public.tg_meta_orch_1009_sub_d_kick_rescores(); '
  AND (SELECT command FROM cron.job WHERE jobname = 'kick_pending_thumb_backfill') = ' SELECT public.tg_kick_pending_thumb_backfill(); '
  AND strpos((SELECT command FROM cron.job WHERE jobname = 'crm_reconcile_live'), 'issue_4943_b7a_wake_guard') > 0,
  'RB-4 with matching md5 the B7b rollback restores both exact prior commands and leaves the B7a guards in place');

-- TRUNCATE of place_scores makes every pair new: one mark (statement trigger).
DELETE FROM public.ops_wake_mark;
SELECT public.t4943b7b_next_txn('meta_orch_1009_sub_d_ai_score_rescore_sweep');
TRUNCATE public.place_scores;
SELECT public.t4943b7b_ok(public.t4943b7b_marks('meta_orch_1009_sub_d_ai_score_rescore_sweep') = 1,
  'TR-1 a TRUNCATE of place_scores leaves one rescore mark');

-- ── Shadow ──────────────────────────────────────────────────────────────────
DELETE FROM public.ops_wake_shadow_daily;
SELECT public.t4943b7b_ok(
  (SELECT count(*) FROM public.issue_4943_b7a_wake_shadow(24) s
    WHERE s.job_key IN ('meta_orch_1009_sub_d_ai_score_rescore_sweep', 'kick_pending_thumb_backfill')
      AND NOT s.safe_to_enforce AND s.days_measured = 0) = 2,
  'SH-1 with no measured days neither job is safe to enforce');

-- A miss is counted: the guard saw no mark but the run did work (a score written, a global run created).
DELETE FROM public.ops_wake_guard_runs;
INSERT INTO public.ops_wake_guard_runs (job_key, at, marks, wanted, enforced, ran) VALUES
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', now() - interval '40 minutes', 0, false, false, true),
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', now() - interval '25 minutes', 0, false, false, true),
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', now() - interval '10 minutes', 1, true, false, true),
  ('kick_pending_thumb_backfill', now() - interval '40 minutes', 0, false, false, true),
  ('kick_pending_thumb_backfill', now() - interval '25 minutes', 1, true, false, true);
-- Rescore evidence is the settled did_work (pg_net), not a scan of place_scores.
UPDATE public.ops_wake_guard_runs SET did_work = true
 WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep' AND at IN (now() - interval '40 minutes', now() - interval '10 minutes');
INSERT INTO public.photo_backfill_runs (city, country, total_places, total_batches, status, mode, created_at)
VALUES ('ORCH-0957 place-photo thumbs', 'GLOBAL', 1, 1, 'completed', 'pre_photo_passed', now() - interval '39 minutes'),
       ('ORCH-0957 place-photo thumbs', 'GLOBAL', 1, 1, 'completed', 'pre_photo_passed', now() - interval '24 minutes');
SELECT public.t4943b7b_ok(
  (SELECT misses = 1 AND did_work_runs = 2 AND said_not_wanted = 2 AND backstop_runs = 3
     FROM public.issue_4943_b7a_wake_shadow(1) WHERE job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep')
  AND (SELECT misses = 1 AND did_work_runs = 2 AND said_not_wanted = 1
     FROM public.issue_4943_b7a_wake_shadow(1) WHERE job_key = 'kick_pending_thumb_backfill'),
  'SH-2 a not-wanted run that fired the scorer or created a global thumbs run is a miss; a wanted run that did work is not');

ROLLBACK;

-- The second session committed two marks (consumed inside the rolled-back transaction); remove them.
DELETE FROM public.ops_wake_mark
WHERE job_key IN ('meta_orch_1009_sub_d_ai_score_rescore_sweep', 'kick_pending_thumb_backfill');
