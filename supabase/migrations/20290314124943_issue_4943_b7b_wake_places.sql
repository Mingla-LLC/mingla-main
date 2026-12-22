-- #4943 step B slice B7b: the place pipeline jobs know when a change needs them (SHADOW).
--
-- WHY
--   * meta_orch_1009_sub_d_ai_score_rescore_sweep (prod job 21, '*/15 * * * *'): looks for place and
--     signal pairs whose AI result is newer than the stored score, about 3.1 s of SQL a run, 96 runs a
--     day. place_scores had zero writes in the 3 days read on 2026-12-22: every run found nothing.
--   * kick_pending_thumb_backfill (prod job 24, '1,11,21,31,41,51 * * * *'): POSTs ensure_auto_run to
--     backfill-place-photo-thumbs on every run (144 edge calls a day) with no backlog check in SQL;
--     the edge function answers 'nothing_to_do' unless a thumbs run is active or a place waits for
--     thumbnails.
--
-- MECHANISM: the B7a guard (20290314114943), extended, not duplicated. Schedules unchanged; each
-- command becomes
--   <its exact prior statement> WHERE public.issue_4943_b7a_wake_guard('<jobname>')
-- Source-table triggers insert one public.ops_wake_mark per transaction through
-- public.ops_wake_mark_on_change (transaction-local flag 'issue_4943.wake_<job>' first in every WHEN,
-- lock_timeout 50ms, an EXCEPTION wrapper: a mark never fails or slows a write). Switches
-- admin_config 'issue_4943_wake_enforce:<job>' are seeded false: both jobs run exactly as today.
--
-- SOURCES (what makes each job have work)
--   rescore <- place_pool: a place inserted, or updated so that it is servable, active and has AI
--                scores, unless it already was and its ai_signal_scores did not change;
--              signal_definitions: a signal inserted or updated that is active with a current version;
--              place_scores: any insert, update or delete. The scorer's own upserts land here, so a
--                sweep that found more than its 500-pair cap (or whose scorer wrote a partial page)
--                wakes the next run; the run that finds nothing writes nothing and the chain stops.
--   thumbs  <- place_pool: a place inserted, or updated in any column the edge backlog probe reads,
--                that is left waiting for thumbnails (servable, parked thumbs_serve_pending, or held
--                with its final check passed; no thumbs_backfilled_at, no thumbs_failed_at, at least
--                one stored photo), exactly the edge function's PENDING_PLACE_SCOPE.
--              CARRY (no write announces it): while the global thumbs run
--                ('ORCH-0957 place-photo thumbs' / 'GLOBAL') is ready or running, the guard says
--                wanted every run. That covers the clock-driven parts of this job: the stale-heartbeat
--                re-kick (> 5 min) and the killed-batch isolation (> 3 min) only touch a running run.
--   Known gaps (P3; the shadow's miss count measures them, enforcing waits on 0):
--     rescore: a new body of pg_meta_orch_1009_sub_d_select_stale_pairs (e.g. lifting the #4276 backlog
--       hold) makes pairs stale with no data write. Whoever changes it inserts one mark
--       (INSERT INTO public.ops_wake_mark (job_key) VALUES ('meta_orch_1009_sub_d_ai_score_rescore_sweep'))
--       or turns the switch off. A scorer that fails every page writes nothing, so its pairs wait for
--       the next source write instead of being retried every 15 minutes.
--     thumbs: an ensure_auto_run refused by the storage headroom guard (507) leaves the backlog with no
--       run; once storage frees, the backlog waits for the next qualifying place write.
--
-- NO KICK. Pickup stays the schedule: rescored places reach the deck at most 15 minutes after the AI
-- result (as today), and a new place's thumbnails start within 10 minutes (as today) while ingest is an
-- admin batch, not something a person waits on. A pg_net kick would add HTTP on hot bulk-ingest tables
-- for no visible gain.
--
-- DROPPED (city pipeline half of prod job 134, city_pipeline_tick '* * * * *'):
--   tg_kick_city_pipeline already returns before any HTTP unless a run is queued or a running run's
--   lease_until or next_attempt_at has passed. What is left is clock-driven (lease expiry, retry
--   backoff), so no source write can stand in for it, and its cost is one EXISTS over an 11-row table.
--   The other half of 134 (issue_4943_build_serving_tick) is B4's own due-guard. Not touched.
--
-- SHADOW (the B7a report, extended): public.issue_4943_b7a_wake_shadow() now lists both jobs.
--   Work evidence (durable tables):
--     rescore: a place_scores row scored within 2 minutes after the run started (the sweep's scorer
--       call lands in seconds; its timeout is 60 s). A scorer write from another path in that window
--       is counted too (conservative: it can only add misses).
--     thumbs: a global thumbs run created within 2 minutes after the run started (only
--       ensure_auto_run creates one).
--   miss = the guard saw no mark (and no carry) and the run did work. safe_to_enforce as B7a: 7
--   snapshot days, covered >= 90 % of expected, 0 misses, 0 unknown.
--
-- SWITCH ONE GUARD ON only when safe:
--   UPDATE public.admin_config SET value = 'true'::jsonb, updated_at = now()
--   WHERE key = 'issue_4943_wake_enforce:<jobname>'
--     AND (SELECT s.safe_to_enforce FROM public.issue_4943_b7a_wake_shadow(24) s WHERE s.job_key = '<jobname>');
--   (0 rows updated = not safe yet.) Instant off: set the value back to 'false'::jsonb.
--
-- ROLLBACK OF B7b ONLY (as postgres):
--   SET lock_timeout = '5s';
--   SELECT public.issue_4943_b7a_rollback_wake_guards(ARRAY['meta_orch_1009_sub_d_ai_score_rescore_sweep',
--     'kick_pending_thumb_backfill']);  -- md5-checked; refuses any mismatch, restores nothing then
--   DROP TRIGGER ops_wake_rescore_place_pool_ins ON public.place_pool;
--   DROP TRIGGER ops_wake_rescore_place_pool_upd ON public.place_pool;
--   DROP TRIGGER ops_wake_rescore_signal_definitions ON public.signal_definitions;
--   DROP TRIGGER ops_wake_rescore_place_scores ON public.place_scores;
--   DROP TRIGGER ops_wake_thumbs_place_pool ON public.place_pool;
--   DELETE FROM public.ops_wake WHERE job_key IN ('meta_orch_1009_sub_d_ai_score_rescore_sweep',
--     'kick_pending_thumb_backfill');  -- cascades to their marks, verdicts and snapshots
--   DELETE FROM public.admin_config WHERE key IN ('issue_4943_wake_enforce:meta_orch_1009_sub_d_ai_score_rescore_sweep',
--     'issue_4943_wake_enforce:kick_pending_thumb_backfill');
--   and restore both registry rows' owner_migration (20260808000000_meta_orch_1009_sub_d_refresh_cron.sql,
--   20280406014275_issue_4275_cron_stagger.sql). The guard's thumbs carry and the window's two evidence
--   branches are inert without the ops_wake rows. A full B7a rollback (its header) runs after this.
-- Production commands before this migration (read 2026-12-22):
--   meta_orch_1009_sub_d_ai_score_rescore_sweep ' SELECT public.tg_meta_orch_1009_sub_d_kick_rescores(); '
--     md5 8f7b2c4f273c912d2b575e0e6bc44174;
--   kick_pending_thumb_backfill ' SELECT public.tg_kick_pending_thumb_backfill(); '
--     md5 e1c7744e09236c3e1bf5623fb47cb094.

BEGIN;

-- DDL below locks place_pool, place_scores, signal_definitions briefly; never queue behind a long writer.
SET LOCAL lock_timeout = '5s';

DO $precheck$
BEGIN
  IF to_regclass('public.ops_wake_mark') IS NULL
     OR to_regprocedure('public.issue_4943_b7a_wake_guard(text)') IS NULL
     OR to_regprocedure('public.ops_wake_mark_on_change()') IS NULL THEN
    RAISE EXCEPTION '#4943 B7b: the B7a wake objects (20290314114943) must be applied first';
  END IF;
  IF to_regclass('public.ops_cron_registry') IS NULL OR to_regclass('public.admin_config') IS NULL THEN
    RAISE EXCEPTION '#4943 B7b: the B1 cron registry or public.admin_config is missing';
  END IF;
END
$precheck$;

-- ── 1. The two guard jobs ───────────────────────────────────────────────────
INSERT INTO public.ops_wake (job_key, mode, runs_per_hour) VALUES
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', 'guard', 4),
  ('kick_pending_thumb_backfill', 'guard', 6)
ON CONFLICT (job_key) DO UPDATE SET mode = EXCLUDED.mode, runs_per_hour = EXCLUDED.runs_per_hour;

-- ── 2. Triggers (the B7a mark function) ─────────────────────────────────────
-- meta_orch_1009_sub_d_ai_score_rescore_sweep
DROP TRIGGER IF EXISTS ops_wake_rescore_place_pool_ins ON public.place_pool;
CREATE TRIGGER ops_wake_rescore_place_pool_ins
  AFTER INSERT ON public.place_pool
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1'
        AND NEW.ai_signal_scores IS NOT NULL AND NEW.is_servable IS TRUE AND NEW.is_active IS TRUE)
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

DROP TRIGGER IF EXISTS ops_wake_rescore_place_pool_upd ON public.place_pool;
CREATE TRIGGER ops_wake_rescore_place_pool_upd
  AFTER UPDATE OF ai_signal_scores, is_servable, is_active ON public.place_pool
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1'
        AND NEW.ai_signal_scores IS NOT NULL AND NEW.is_servable IS TRUE AND NEW.is_active IS TRUE
        AND NOT COALESCE(OLD.is_servable AND OLD.is_active
                         AND OLD.ai_signal_scores IS NOT DISTINCT FROM NEW.ai_signal_scores, false))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

DROP TRIGGER IF EXISTS ops_wake_rescore_signal_definitions ON public.signal_definitions;
CREATE TRIGGER ops_wake_rescore_signal_definitions
  AFTER INSERT OR UPDATE OF is_active, current_version_id ON public.signal_definitions
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1'
        AND NEW.is_active AND NEW.current_version_id IS NOT NULL)
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

DROP TRIGGER IF EXISTS ops_wake_rescore_place_scores ON public.place_scores;
CREATE TRIGGER ops_wake_rescore_place_scores
  AFTER INSERT OR UPDATE OR DELETE ON public.place_scores
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1')
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

-- kick_pending_thumb_backfill: the edge function's PENDING_PLACE_SCOPE, row by row.
DROP TRIGGER IF EXISTS ops_wake_thumbs_place_pool ON public.place_pool;
CREATE TRIGGER ops_wake_thumbs_place_pool
  AFTER INSERT OR UPDATE OF is_servable, thumbs_serve_pending, serving_hold, held_final_check_passed,
                            thumbs_backfilled_at, thumbs_failed_at, stored_photo_urls ON public.place_pool
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_kick_pending_thumb_backfill', true) IS DISTINCT FROM '1'
        AND NEW.thumbs_backfilled_at IS NULL AND NEW.thumbs_failed_at IS NULL
        AND COALESCE(cardinality(NEW.stored_photo_urls), 0) > 0
        AND (NEW.is_servable IS TRUE OR NEW.thumbs_serve_pending IS TRUE
             OR (NEW.serving_hold IS TRUE AND NEW.held_final_check_passed IS TRUE)))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('kick_pending_thumb_backfill');

-- ── 3. The guard, with the thumbs carry ─────────────────────────────────────
-- Same body as B7a plus one branch: with no mark, kick_pending_thumb_backfill is still wanted while the
-- global thumbs run is ready or running. Privileges are kept by CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION public.issue_4943_b7a_wake_guard(p_job_key text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '100ms'
AS $function$
DECLARE
  v_marks   integer;
  v_wanted  boolean;
  v_reason  text;
  v_enforce boolean := false;
  v_run     boolean;
BEGIN
  -- The job's own writes in this transaction (a promotion updates crm_records) do not wake it.
  PERFORM pg_catalog.set_config('issue_4943.wake_' || p_job_key, '1', true);

  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.ops_wake w WHERE w.job_key = p_job_key AND w.mode = 'guard') THEN
      RAISE EXCEPTION 'not a guard job';
    END IF;
    -- Committed marks only: a mark from a transaction still in progress stays for the next run.
    WITH gone AS (DELETE FROM public.ops_wake_mark m WHERE m.job_key = p_job_key RETURNING 1)
    SELECT count(*)::integer INTO v_marks FROM gone;
    v_wanted := v_marks > 0;
    -- #4943 B7b carry: an active global thumbs run needs every run (re-kick, stale heartbeat, killed batch).
    IF NOT v_wanted AND p_job_key = 'kick_pending_thumb_backfill' THEN
      v_wanted := EXISTS (SELECT 1 FROM public.photo_backfill_runs r
                          WHERE r.city = 'ORCH-0957 place-photo thumbs' AND r.country = 'GLOBAL'
                            AND r.status IN ('ready', 'running'));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_marks := NULL;
    v_wanted := NULL;
    v_reason := 'guard_error';
  END;

  -- After the marks are read: housekeeping prunes marks of jobs with no active cron row.
  BEGIN
    PERFORM public.issue_4943_b7a_wake_housekeeping();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4943 B7a: housekeeping failed: %', SQLERRM;
  END;

  BEGIN
    SELECT c.value = 'true'::jsonb INTO v_enforce
    FROM public.admin_config c WHERE c.key = 'issue_4943_wake_enforce:' || p_job_key;
    v_enforce := coalesce(v_enforce, false);
  EXCEPTION WHEN OTHERS THEN
    v_enforce := false;
    v_reason := coalesce(v_reason, 'switch_error');
  END;

  v_run := coalesce(v_wanted, true) OR NOT v_enforce;

  BEGIN
    UPDATE public.ops_wake SET last_started_at = now() WHERE job_key = p_job_key;
    INSERT INTO public.ops_wake_guard_runs (job_key, marks, wanted, enforced, ran, reason)
    SELECT p_job_key, v_marks, v_wanted, v_enforce, v_run, v_reason
    WHERE EXISTS (SELECT 1 FROM public.ops_wake w WHERE w.job_key = p_job_key);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4943 B7a: could not record the verdict for %: %', p_job_key, SQLERRM;
  END;

  RETURN v_run;
END;
$function$;

COMMENT ON FUNCTION public.issue_4943_b7a_wake_guard(text) IS
  'Issue #4943 B7a/B7b. Called in the WHERE clause of a guarded cron job. Consumes the job''s marks, records the verdict and '
  'last_started_at, and returns true (run) when a mark was found (or, for kick_pending_thumb_backfill, the global thumbs run '
  'is ready or running) or the switch (admin_config issue_4943_wake_enforce:<job>) is not jsonb true. Any error = true.';

-- ── 4. Shadow window: work evidence for the two jobs ────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4943_b7a_wake_window(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (
  job_key              text,
  expected_runs        integer,
  backstop_runs        integer,
  covered_runs         integer,
  said_not_wanted      integer,
  did_work_runs        integer,
  misses               integer,
  unknown              integer,
  wakes                integer,
  kicks                integer,
  kicks_skipped_gap    integer,
  kicks_skipped_locked integer,
  kicks_unknown        integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH jobs AS (
    SELECT w.job_key, w.mode,
           floor(w.runs_per_hour * GREATEST(0, extract(epoch FROM (least(p_to, now()) - greatest(p_from, w.installed_at))) / 3600))::integer AS expected
    FROM public.ops_wake w
  ),
  -- Guard jobs: one row per guarded run, with the previous run's time.
  g AS (
    SELECT r.job_key, r.at, r.marks, r.wanted, r.reason,
           lag(r.at) OVER (PARTITION BY r.job_key ORDER BY r.at) AS prev_at
    FROM public.ops_wake_guard_runs r
    WHERE r.at > p_from - interval '1 day' AND r.at <= p_to
  ),
  -- #4943 B7b: place_scores has no scored_at index; read the window's score times once.
  scored AS MATERIALIZED (
    SELECT DISTINCT ps.scored_at
    FROM public.place_scores ps
    WHERE EXISTS (SELECT 1 FROM g WHERE g.job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep')
      AND ps.scored_at > p_from AND ps.scored_at <= p_to + interval '2 minutes'
  ),
  g_in AS (
    SELECT g.*,
           CASE g.job_key
             WHEN 'crm_reconcile_live' THEN EXISTS (
               SELECT 1 FROM public.crm_activity a
               WHERE a.via = 'system' AND a.occurred_at >= g.at AND a.occurred_at < g.at + interval '2 minutes'
                 AND ((a.kind = 'stage_move' AND a.to_stage = 'live')
                      OR (a.kind = 'note' AND a.body LIKE '%so it is now the main brand.')))
             WHEN 'refresh_admin_place_pool_mv' THEN g.prev_at IS NOT NULL AND (
               EXISTS (SELECT 1 FROM public.place_pool p
                       WHERE (p.updated_at > g.prev_at AND p.updated_at <= g.at) OR (p.created_at > g.prev_at AND p.created_at <= g.at))
               OR EXISTS (SELECT 1 FROM public.seeding_cities c
                       WHERE (c.updated_at > g.prev_at AND c.updated_at <= g.at) OR (c.created_at > g.prev_at AND c.created_at <= g.at)))
             WHEN 'meta_orch_1009_sub_d_ai_score_rescore_sweep' THEN EXISTS (
               SELECT 1 FROM scored s WHERE s.scored_at > g.at AND s.scored_at <= g.at + interval '2 minutes')
             WHEN 'kick_pending_thumb_backfill' THEN EXISTS (
               SELECT 1 FROM public.photo_backfill_runs b
               WHERE b.city = 'ORCH-0957 place-photo thumbs' AND b.country = 'GLOBAL'
                 AND b.created_at > g.at AND b.created_at <= g.at + interval '2 minutes')
             ELSE false
           END AS did_work
    FROM g
    WHERE g.at > p_from
  ),
  g_agg AS (
    SELECT g_in.job_key,
           count(*)::integer AS runs,
           count(*) FILTER (WHERE g_in.reason IS NULL
                              AND (g_in.job_key <> 'refresh_admin_place_pool_mv' OR g_in.prev_at IS NOT NULL))::integer AS covered,
           count(*) FILTER (WHERE g_in.wanted IS FALSE)::integer AS not_wanted,
           count(*) FILTER (WHERE g_in.did_work)::integer AS did_work,
           count(*) FILTER (WHERE g_in.wanted IS FALSE AND g_in.did_work)::integer AS misses,
           count(*) FILTER (WHERE g_in.reason IS NOT NULL)::integer AS unknown,
           coalesce(sum(g_in.marks), 0)::integer AS wakes
    FROM g_in GROUP BY g_in.job_key
  ),
  -- Kick job: the hourly backstop runs, from cron history.
  k_runs AS (
    SELECT w.job_key, d.start_time,
           lag(d.start_time) OVER (PARTITION BY w.job_key ORDER BY d.start_time) AS prev_start
    FROM public.ops_wake w
    JOIN cron.job j ON j.jobname = w.job_key
    JOIN cron.job_run_details d ON d.jobid = j.jobid
    WHERE w.mode = 'kick' AND d.start_time > p_from - interval '2 hours' AND d.start_time <= p_to
  ),
  k_in AS (
    SELECT k.*,
           EXISTS (SELECT 1 FROM public.ad_list_audience_sync_runs s
                   WHERE s.kind = 'removals' AND s.started_at >= k.start_time AND s.started_at <= k.start_time + interval '2 minutes'
                     AND (coalesce(s.audiences_refreshed, 0) > 0 OR coalesce(s.removes, 0) > 0)
                     AND NOT EXISTS (SELECT 1 FROM public.ops_wake_log l
                                     WHERE l.job_key = k.job_key AND l.kicked
                                       AND l.at BETWEEN s.started_at - interval '2 minutes' AND s.started_at)) AS did_work,
           EXISTS (SELECT 1 FROM public.ops_wake_log l
                   WHERE l.job_key = k.job_key AND l.at > k.prev_start AND l.at <= k.start_time) AS woke
    FROM k_runs k
    WHERE k.start_time > p_from AND k.prev_start IS NOT NULL
  ),
  k_agg AS (
    SELECT k_in.job_key, count(*)::integer AS runs,
           count(*) FILTER (WHERE k_in.did_work)::integer AS did_work,
           count(*) FILTER (WHERE k_in.did_work AND NOT k_in.woke)::integer AS misses
    FROM k_in GROUP BY k_in.job_key
  ),
  l_agg AS (
    SELECT l.job_key, count(*)::integer AS wakes,
           count(*) FILTER (WHERE l.kicked)::integer AS kicks,
           count(*) FILTER (WHERE l.reason = 'gap')::integer AS gap,
           count(*) FILTER (WHERE l.reason = 'locked')::integer AS locked,
           count(*) FILTER (WHERE l.kicked AND l.settled_at IS NOT NULL AND l.status_code IS NULL)::integer AS unknown
    FROM public.ops_wake_log l
    WHERE l.at > p_from AND l.at <= p_to
    GROUP BY l.job_key
  )
  SELECT j.job_key, j.expected,
         CASE j.mode WHEN 'guard' THEN coalesce(ga.runs, 0) ELSE coalesce(ka.runs, 0) END,
         CASE j.mode WHEN 'guard' THEN coalesce(ga.covered, 0) ELSE coalesce(ka.runs, 0) END,
         coalesce(ga.not_wanted, 0),
         CASE j.mode WHEN 'guard' THEN coalesce(ga.did_work, 0) ELSE coalesce(ka.did_work, 0) END,
         CASE j.mode WHEN 'guard' THEN coalesce(ga.misses, 0) ELSE coalesce(ka.misses, 0) END,
         coalesce(ga.unknown, 0),
         CASE j.mode WHEN 'guard' THEN coalesce(ga.wakes, 0) ELSE coalesce(la.wakes, 0) END,
         coalesce(la.kicks, 0), coalesce(la.gap, 0), coalesce(la.locked, 0), coalesce(la.unknown, 0)
  FROM jobs j
  LEFT JOIN g_agg ga ON ga.job_key = j.job_key
  LEFT JOIN k_agg ka ON ka.job_key = j.job_key
  LEFT JOIN l_agg la ON la.job_key = j.job_key
  ORDER BY j.job_key;
END;
$function$;

-- ── 5. Rollback: one md5-checked restore for every guarded job, optionally by key ──
CREATE OR REPLACE FUNCTION public.issue_4943_b7a_rollback_wake_guards(p_job_keys text[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $function$
DECLARE
  v_row record;
  v_restored integer := 0;
BEGIN
  -- Check every selected row first: a single mismatch restores nothing.
  FOR v_row IN
    SELECT w.job_key, w.prior_command,
           CASE w.job_key
             WHEN 'refresh_admin_place_pool_mv' THEN 'f2775b42fd84b90e29512c4d14942607'
             WHEN 'crm_reconcile_live' THEN '569e5dbd9934562eec2bf89aaa13f20a'
             WHEN 'meta_orch_1009_sub_d_ai_score_rescore_sweep' THEN '8f7b2c4f273c912d2b575e0e6bc44174'
             WHEN 'kick_pending_thumb_backfill' THEN 'e1c7744e09236c3e1bf5623fb47cb094'
           END AS expected_md5
    FROM public.ops_wake w
    WHERE w.mode = 'guard' AND w.prior_command IS NOT NULL
      AND (p_job_keys IS NULL OR w.job_key = ANY (p_job_keys))
  LOOP
    IF v_row.expected_md5 IS NULL OR md5(v_row.prior_command) <> v_row.expected_md5 THEN
      RAISE EXCEPTION '#4943 B7a rollback refused: prior_command of % has md5 %, expected %',
        v_row.job_key, md5(v_row.prior_command), coalesce(v_row.expected_md5, '(none)');
    END IF;
  END LOOP;
  FOR v_row IN
    SELECT j.jobid, w.prior_command
    FROM public.ops_wake w JOIN cron.job j ON j.jobname = w.job_key
    WHERE w.mode = 'guard' AND w.prior_command IS NOT NULL
      AND (p_job_keys IS NULL OR w.job_key = ANY (p_job_keys))
  LOOP
    PERFORM cron.alter_job(job_id := v_row.jobid, command := v_row.prior_command);
    v_restored := v_restored + 1;
  END LOOP;
  RETURN v_restored;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7a_rollback_wake_guards(text[]) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.issue_4943_b7a_rollback_wake_guards(text[]) IS
  'Issue #4943 B7a/B7b. Restores the prior command of the guarded jobs named (NULL = all) only when every one matches its '
  'production md5; any mismatch restores nothing.';

-- The B7a entry point: every guarded job (B7a and B7b), same refusal.
CREATE OR REPLACE FUNCTION public.issue_4943_b7a_rollback_wake_guards()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $function$
  SELECT public.issue_4943_b7a_rollback_wake_guards(NULL::text[]);
$function$;

-- ── 6. Switches (off = shadow) ──────────────────────────────────────────────
INSERT INTO public.admin_config (key, value, updated_at) VALUES
  ('issue_4943_wake_enforce:meta_orch_1009_sub_d_ai_score_rescore_sweep', 'false'::jsonb, now()),
  ('issue_4943_wake_enforce:kick_pending_thumb_backfill', 'false'::jsonb, now())
ON CONFLICT (key) DO NOTHING;

-- ── 7. Guard the two commands (exact prior statement + WHERE guard) ─────────
DO $guard$
DECLARE
  v_job      record;
  v_expected text;
  v_body     text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE '#4943 B7b: pg_cron unavailable; no job guarded';
    RETURN;
  END IF;
  FOR v_job IN
    SELECT w.job_key, j.jobid, j.command
    FROM public.ops_wake w LEFT JOIN cron.job j ON j.jobname = w.job_key
    WHERE w.job_key IN ('meta_orch_1009_sub_d_ai_score_rescore_sweep', 'kick_pending_thumb_backfill')
    ORDER BY w.job_key
  LOOP
    v_expected := CASE v_job.job_key
                    WHEN 'meta_orch_1009_sub_d_ai_score_rescore_sweep' THEN 'SELECT public.tg_meta_orch_1009_sub_d_kick_rescores()'
                    WHEN 'kick_pending_thumb_backfill' THEN 'SELECT public.tg_kick_pending_thumb_backfill()'
                  END;
    IF v_job.jobid IS NULL THEN
      RAISE NOTICE '#4943 B7b: % not scheduled here; nothing to guard', v_job.job_key;
      CONTINUE;
    END IF;
    IF strpos(v_job.command, 'issue_4943_b7a_wake_guard(') > 0 THEN
      CONTINUE;  -- already guarded (re-apply)
    END IF;
    v_body := regexp_replace(regexp_replace(v_job.command, '[[:space:];]+$', ''), '^[[:space:]]+', '');
    IF v_body IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION '#4943 B7b: % command is not % (found %); not guarded', v_job.job_key, v_expected, v_job.command;
    END IF;
    UPDATE public.ops_wake
    SET prior_command = coalesce(prior_command, v_job.command), guarded_at = now()
    WHERE job_key = v_job.job_key;
    PERFORM cron.alter_job(job_id := v_job.jobid,
      command := v_body || ' WHERE public.issue_4943_b7a_wake_guard(' || quote_literal(v_job.job_key) || ')');
  END LOOP;
END
$guard$;

-- ── 8. Registry: the two guarded commands now live here (schedules unchanged) ──
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
  ('kick_pending_thumb_backfill', '1,11,21,31,41,51 * * * *', true, 'B', false, '20290314124943_issue_4943_b7b_wake_places.sql', 'live'),
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', '*/15 * * * *', true, 'B', false, '20290314124943_issue_4943_b7b_wake_places.sql', 'live')
ON CONFLICT (jobname) DO UPDATE
  SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
      money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;

COMMIT;
