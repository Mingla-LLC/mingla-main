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
-- With no mark the guard asks public.issue_4943_b7b_wake_due(<job>) (section 3, B7b only):
--
--   thumbs: a pure due predicate (B8 style); marks only make the answer come sooner.
--     wanted while the global thumbs run ('ORCH-0957 place-photo thumbs' / GLOBAL) is ready or running
--     (stale-heartbeat re-kick, killed-batch isolation), or while ANY place is pending: the edge
--     function's PENDING_PLACE_SCOPE (servable, parked thumbs_serve_pending, or held with its final
--     check passed; no thumbs_backfilled_at, no thumbs_failed_at, at least one stored photo). The edge
--     retries a failed place on every run until THUMB_MAX_ATTEMPTS (5) sets thumbs_failed_at, with no
--     backoff, so "pending" is exactly "a retry is due". This closes transient failures (only
--     thumbs_attempts moves), a place that turns pending while a run is active, and the storage
--     headroom refusal (507). Three EXISTS, each on a partial index (idx_place_pool_thumbs_pending,
--     idx_place_pool_serving_hold, and place_pool_thumbs_serve_pending_idx added here): about 0.01 ms in
--     production instead of a 100 ms scan.
--   rescore: the stale-pair predicate itself is the 3.1 s scan (it walks every servable place's
--     ai_signal_scores), so it is not used. Instead a failed scorer call is retried: when the sweep runs,
--     the guard records the pg_net request id floor; the next guard settles it from net._http_response
--     (kept 6 hours, read 15 minutes later): any response after the floor within 3 minutes that is an
--     error (status >= 400, timeout or transport error) means wanted. A scorer that fails every page
--     is therefore retried every 15 minutes, as today. Responses from other pg_net callers in that
--     window can only add runs, never drop one. The same settle records whether the run did work
--     (ops_wake_guard_runs.did_work: a scorer answer or an error in the window) for the shadow.
--
-- SOURCES (marks)
--   rescore <- place_pool: a place inserted, or updated in ANY column (not UPDATE OF: the thumb gate's
--                BEFORE trigger sets is_servable when thumbs_backfilled_at is written) so that it is
--                servable, active and has AI scores, unless it already was with the same ai_signal_scores;
--              signal_definitions: a signal inserted, or updated in any column, that is active with a
--                current version, unless it already was with the same version;
--              place_scores: any insert, update, delete or TRUNCATE (statement trigger). The scorer's own
--                upserts land here, so a sweep over its 500-pair cap wakes the next run.
--   thumbs  <- place_pool: a place inserted or updated in any column that is left pending.
--   TRUNCATE of place_pool or signal_definitions creates no work for either job (no trigger).
--   UPDATE OF audit: no B7b trigger uses UPDATE OF; the B7a UPDATE OF triggers have no BEFORE trigger
--   that sets one of their columns behind the statement's back (section 2b).
--   Known gap (P3): a new body of pg_meta_orch_1009_sub_d_select_stale_pairs (e.g. lifting the #4276
--     backlog hold) makes pairs stale with no data write. Whoever changes it inserts one mark
--     (INSERT INTO public.ops_wake_mark (job_key) VALUES ('meta_orch_1009_sub_d_ai_score_rescore_sweep'))
--     or turns the switch off.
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
--   Work evidence:
--     rescore: ops_wake_guard_runs.did_work, settled by the next guard from pg_net (no place_scores scan).
--     thumbs: a global thumbs run created within 2 minutes after the run started (only ensure_auto_run
--       creates one).
--   miss = the guard said not wanted and the run did work. safe_to_enforce as B7a: 7 snapshot days,
--   covered >= 90 % of expected, 0 misses, 0 unknown.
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
--   DROP TRIGGER ops_wake_rescore_signal_definitions_ins ON public.signal_definitions;
--   DROP TRIGGER ops_wake_rescore_signal_definitions_upd ON public.signal_definitions;
--   DROP TRIGGER ops_wake_rescore_place_scores ON public.place_scores;
--   DROP TRIGGER ops_wake_rescore_place_scores_truncate ON public.place_scores;
--   DROP TRIGGER ops_wake_thumbs_place_pool ON public.place_pool;
--   DELETE FROM public.ops_wake WHERE job_key IN ('meta_orch_1009_sub_d_ai_score_rescore_sweep',
--     'kick_pending_thumb_backfill');  -- cascades to their marks, verdicts and snapshots
--   DELETE FROM public.admin_config WHERE key IN ('issue_4943_wake_enforce:meta_orch_1009_sub_d_ai_score_rescore_sweep',
--     'issue_4943_wake_enforce:kick_pending_thumb_backfill');
--   and restore both registry rows' owner_migration (20260808000000_meta_orch_1009_sub_d_refresh_cron.sql,
--   20280406014275_issue_4275_cron_stagger.sql). The guard's B7b hooks, issue_4943_b7b_wake_due/_settle,
--   the two added columns and the index are inert without the ops_wake rows (drop them with the B7a objects).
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

-- ── 1. The two guard jobs, the rescore retry state, the thumbs index ────────
INSERT INTO public.ops_wake (job_key, mode, runs_per_hour) VALUES
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', 'guard', 4),
  ('kick_pending_thumb_backfill', 'guard', 6)
ON CONFLICT (job_key) DO UPDATE SET mode = EXCLUDED.mode, runs_per_hour = EXCLUDED.runs_per_hour;

-- Rescore: the pg_net request id before the last run that went, and when (settled by the next guard).
ALTER TABLE public.ops_wake ADD COLUMN IF NOT EXISTS net_floor bigint;
ALTER TABLE public.ops_wake ADD COLUMN IF NOT EXISTS net_floor_at timestamptz;
-- Rescore: whether the run fired the scorer (a response or an error after its floor); null = not settled.
ALTER TABLE public.ops_wake_guard_runs ADD COLUMN IF NOT EXISTS did_work boolean;

-- The parked branch of the thumbs due predicate (the other two branches already have partial indexes).
-- Production holds 0 such rows: the build is one pass over place_pool and the index stays tiny.
CREATE INDEX IF NOT EXISTS place_pool_thumbs_serve_pending_idx ON public.place_pool (id)
  WHERE thumbs_serve_pending AND thumbs_backfilled_at IS NULL AND thumbs_failed_at IS NULL;

-- ── 2. Triggers (the B7a mark function; no UPDATE OF anywhere) ──────────────
-- meta_orch_1009_sub_d_ai_score_rescore_sweep
DROP TRIGGER IF EXISTS ops_wake_rescore_place_pool_ins ON public.place_pool;
CREATE TRIGGER ops_wake_rescore_place_pool_ins
  AFTER INSERT ON public.place_pool
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1'
        AND NEW.ai_signal_scores IS NOT NULL AND NEW.is_servable IS TRUE AND NEW.is_active IS TRUE)
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

-- Plain AFTER UPDATE: the thumb gate's BEFORE trigger sets is_servable when only thumbs_backfilled_at
-- is in the statement, which UPDATE OF ai_signal_scores, is_servable, is_active would never see.
DROP TRIGGER IF EXISTS ops_wake_rescore_place_pool_upd ON public.place_pool;
CREATE TRIGGER ops_wake_rescore_place_pool_upd
  AFTER UPDATE ON public.place_pool
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1'
        AND NEW.ai_signal_scores IS NOT NULL AND NEW.is_servable IS TRUE AND NEW.is_active IS TRUE
        AND NOT COALESCE(OLD.is_servable AND OLD.is_active
                         AND OLD.ai_signal_scores IS NOT DISTINCT FROM NEW.ai_signal_scores, false))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

DROP TRIGGER IF EXISTS ops_wake_rescore_signal_definitions ON public.signal_definitions;
DROP TRIGGER IF EXISTS ops_wake_rescore_signal_definitions_ins ON public.signal_definitions;
CREATE TRIGGER ops_wake_rescore_signal_definitions_ins
  AFTER INSERT ON public.signal_definitions
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1'
        AND NEW.is_active AND NEW.current_version_id IS NOT NULL)
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

DROP TRIGGER IF EXISTS ops_wake_rescore_signal_definitions_upd ON public.signal_definitions;
CREATE TRIGGER ops_wake_rescore_signal_definitions_upd
  AFTER UPDATE ON public.signal_definitions
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1'
        AND NEW.is_active AND NEW.current_version_id IS NOT NULL
        AND NOT COALESCE(OLD.is_active AND OLD.current_version_id IS NOT DISTINCT FROM NEW.current_version_id, false))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

DROP TRIGGER IF EXISTS ops_wake_rescore_place_scores ON public.place_scores;
CREATE TRIGGER ops_wake_rescore_place_scores
  AFTER INSERT OR UPDATE OR DELETE ON public.place_scores
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1')
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

-- A TRUNCATE of place_scores makes every pair new.
DROP TRIGGER IF EXISTS ops_wake_rescore_place_scores_truncate ON public.place_scores;
CREATE TRIGGER ops_wake_rescore_place_scores_truncate
  AFTER TRUNCATE ON public.place_scores
  FOR EACH STATEMENT
  WHEN (current_setting('issue_4943.wake_meta_orch_1009_sub_d_ai_score_rescore_sweep', true) IS DISTINCT FROM '1')
  EXECUTE FUNCTION public.ops_wake_mark_on_change('meta_orch_1009_sub_d_ai_score_rescore_sweep');

-- kick_pending_thumb_backfill: the edge function's PENDING_PLACE_SCOPE, row by row (any column).
DROP TRIGGER IF EXISTS ops_wake_thumbs_place_pool ON public.place_pool;
CREATE TRIGGER ops_wake_thumbs_place_pool
  AFTER INSERT OR UPDATE ON public.place_pool
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_kick_pending_thumb_backfill', true) IS DISTINCT FROM '1'
        AND NEW.thumbs_backfilled_at IS NULL AND NEW.thumbs_failed_at IS NULL
        AND COALESCE(cardinality(NEW.stored_photo_urls), 0) > 0
        AND (NEW.is_servable IS TRUE OR NEW.thumbs_serve_pending IS TRUE
             OR (NEW.serving_hold IS TRUE AND NEW.held_final_check_passed IS TRUE)))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('kick_pending_thumb_backfill');

-- ── 2b. UPDATE OF audit of the live B7a triggers ────────────────────────────
-- Read 2026-12-22 on the full replay: every BEFORE trigger on events, brands, venue_listings,
-- stay_settings, stay_offerings, crm_records, crm_record_links and ad_list_audiences, checked for an
-- assignment to a column named in a B7a UPDATE OF list. One hit: crm_4847_links_sync (BEFORE UPDATE OF
-- brand_id, place_id ON crm_records) sets NEW.brand_id, but only when brand_id is already in the
-- statement, so ops_wake_crm_records_upd (UPDATE OF brand_id, ...) fires for that statement too.
-- No BEFORE trigger sets status, visibility, deleted_at, claim_status, venue_category, booking_state,
-- stage, pipeline, archived_at, kind, removed_at or members_refreshed_at. No B7a trigger changes here.

-- ── 3. B7b due and settle (called by the guard; B7b jobs only) ──────────────
-- Is there work no mark announced? Any error propagates to the guard, which then runs the job.
CREATE OR REPLACE FUNCTION public.issue_4943_b7b_wake_due(p_job_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_floor    bigint;
  v_floor_at timestamptz;
BEGIN
  IF p_job_key = 'kick_pending_thumb_backfill' THEN
    RETURN EXISTS (SELECT 1 FROM public.photo_backfill_runs r
                   WHERE r.city = 'ORCH-0957 place-photo thumbs' AND r.country = 'GLOBAL'
                     AND r.status IN ('ready', 'running'))
        -- PENDING_PLACE_SCOPE, one EXISTS per branch so each uses its partial index.
        OR EXISTS (SELECT 1 FROM public.place_pool p
                   WHERE p.is_servable = true AND p.thumbs_backfilled_at IS NULL AND p.thumbs_failed_at IS NULL
                     AND cardinality(p.stored_photo_urls) > 0)
        OR EXISTS (SELECT 1 FROM public.place_pool p
                   WHERE p.thumbs_serve_pending AND p.thumbs_backfilled_at IS NULL AND p.thumbs_failed_at IS NULL
                     AND cardinality(p.stored_photo_urls) > 0)
        OR EXISTS (SELECT 1 FROM public.place_pool p
                   WHERE p.serving_hold AND p.held_final_check_passed IS TRUE
                     AND p.thumbs_backfilled_at IS NULL AND p.thumbs_failed_at IS NULL
                     AND cardinality(p.stored_photo_urls) > 0);
  ELSIF p_job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep' THEN
    SELECT w.net_floor, w.net_floor_at INTO v_floor, v_floor_at
    FROM public.ops_wake w WHERE w.job_key = p_job_key;
    IF v_floor IS NULL THEN
      RETURN false;
    END IF;
    -- The last sweep that went: did a scorer call fail? Retry it, as the 15-minute clock did.
    RETURN EXISTS (SELECT 1 FROM net._http_response r
                   WHERE r.id > v_floor AND r.created <= v_floor_at + interval '3 minutes'
                     AND (r.timed_out IS TRUE OR r.error_msg IS NOT NULL
                          OR r.status_code IS NULL OR r.status_code >= 400));
  END IF;
  RETURN false;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7b_wake_due(text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.issue_4943_b7b_wake_due(text) IS
  'Issue #4943 B7b. Asked by issue_4943_b7a_wake_guard when a B7b job has no mark. thumbs: the global run is ready '
  'or running, or any place is pending (the edge PENDING_PLACE_SCOPE; retries included). rescore: a scorer call after '
  'the last sweep''s pg_net floor failed. Any error reaches the guard, which runs the job.';

-- After the verdict: settle the previous rescore run's evidence and record this run's floor.
CREATE OR REPLACE FUNCTION public.issue_4943_b7b_wake_settle(p_job_key text, p_ran boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_floor    bigint;
  v_floor_at timestamptz;
  v_last     bigint;
BEGIN
  IF p_job_key <> 'meta_orch_1009_sub_d_ai_score_rescore_sweep' THEN
    RETURN;
  END IF;
  SELECT w.net_floor, w.net_floor_at INTO v_floor, v_floor_at
  -- NO KEY UPDATE: a writer inserting a mark holds KEY SHARE on this row until it commits.
  FROM public.ops_wake w WHERE w.job_key = p_job_key FOR NO KEY UPDATE;
  IF v_floor IS NOT NULL THEN
    UPDATE public.ops_wake_guard_runs g
    SET did_work = EXISTS (SELECT 1 FROM net._http_response r
                           WHERE r.id > v_floor AND r.created <= v_floor_at + interval '3 minutes')
    -- The previous run that went (this run's verdict row is written after this call).
    WHERE g.id = (SELECT max(g2.id) FROM public.ops_wake_guard_runs g2 WHERE g2.job_key = p_job_key AND g2.ran);
  END IF;
  IF p_ran THEN
    SELECT pg_catalog.pg_sequence_last_value('net.http_request_queue_id_seq'::regclass) INTO v_last;
    UPDATE public.ops_wake SET net_floor = coalesce(v_last, 0), net_floor_at = now() WHERE job_key = p_job_key;
  ELSE
    UPDATE public.ops_wake SET net_floor = NULL, net_floor_at = NULL WHERE job_key = p_job_key;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7b_wake_settle(text, boolean) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.issue_4943_b7b_wake_settle(text, boolean) IS
  'Issue #4943 B7b. Called by issue_4943_b7a_wake_guard after the verdict. rescore only: marks the previous run that went '
  'did_work when a pg_net response followed its floor, and records the floor of this run (or clears it when skipped).';

-- ── 4. The guard: B7a body plus two B7b hooks (marked "B7b hook") ───────────
-- Privileges are kept by CREATE OR REPLACE.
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
    -- B7b hook 1: work no mark announced (thumbs due predicate, rescore failed-call retry).
    IF NOT v_wanted AND p_job_key IN ('meta_orch_1009_sub_d_ai_score_rescore_sweep', 'kick_pending_thumb_backfill') THEN
      v_wanted := public.issue_4943_b7b_wake_due(p_job_key);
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

  -- B7b hook 2 (before this run's verdict row): settle the previous rescore run, record this run's pg_net floor.
  IF p_job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep' THEN
    BEGIN
      PERFORM public.issue_4943_b7b_wake_settle(p_job_key, v_run);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943 B7b: could not settle %: %', p_job_key, SQLERRM;
    END;
  END IF;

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

COMMENT ON FUNCTION public.issue_4943_b7a_wake_guard(p_job_key text) IS
  'Issue #4943 B7a/B7b. Called in the WHERE clause of a guarded cron job. Consumes the job''s marks, records the verdict and '
  'last_started_at, and returns true (run) when a mark was found, issue_4943_b7b_wake_due says a B7b job has work, or the '
  'switch (admin_config issue_4943_wake_enforce:<job>) is not jsonb true. Any error = true.';

-- ── 5. Shadow window: work evidence for the two jobs ────────────────────────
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
    SELECT r.job_key, r.at, r.marks, r.wanted, r.reason, r.did_work AS settled_work,
           lag(r.at) OVER (PARTITION BY r.job_key ORDER BY r.at) AS prev_at
    FROM public.ops_wake_guard_runs r
    WHERE r.at > p_from - interval '1 day' AND r.at <= p_to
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
             -- #4943 B7b: settled by the next guard from pg_net (no scan of the score table).
             WHEN 'meta_orch_1009_sub_d_ai_score_rescore_sweep' THEN coalesce(g.settled_work, false)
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



-- ── 6. Rollback: one md5-checked restore for every guarded job, optionally by key ──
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

-- ── 7. Switches (off = shadow) ──────────────────────────────────────────────
INSERT INTO public.admin_config (key, value, updated_at) VALUES
  ('issue_4943_wake_enforce:meta_orch_1009_sub_d_ai_score_rescore_sweep', 'false'::jsonb, now()),
  ('issue_4943_wake_enforce:kick_pending_thumb_backfill', 'false'::jsonb, now())
ON CONFLICT (key) DO NOTHING;

-- ── 8. Guard the two commands (exact prior statement + WHERE guard) ─────────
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

-- ── 9. Registry: the two guarded commands now live here (schedules unchanged) ──
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
  ('kick_pending_thumb_backfill', '1,11,21,31,41,51 * * * *', true, 'B', false, '20290314124943_issue_4943_b7b_wake_places.sql', 'live'),
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', '*/15 * * * *', true, 'B', false, '20290314124943_issue_4943_b7b_wake_places.sql', 'live')
ON CONFLICT (jobname) DO UPDATE
  SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
      money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;

COMMIT;
