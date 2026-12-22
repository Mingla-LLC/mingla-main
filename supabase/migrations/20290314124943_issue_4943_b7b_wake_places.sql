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
--     ai_signal_scores), so it is not used. Instead a failed scorer call is retried, matched by request id:
--     tg_meta_orch_1009_sub_d_kick_rescores now records the id net.http_post returns for each scorer call
--     in public.ops_wake_net_request (section 3a; a recording error is a WARNING and never stops the kick;
--     the body is otherwise the production body, md5-checked before the swap). The guard reads only those
--     ids in net._http_response: an answer that is not a 2xx with "success": true (an error status, a
--     timeout, a transport error, or a 200 whose body reports an error) means wanted. A call with no
--     answer yet is carried and still means wanted (fail open) until it is answered or 6 hours pass; then
--     its run is marked reason 'response_unknown' (an unknown in the shadow, never did_work = false).
--     A scorer that fails every page is therefore retried every 15 minutes, as today. Other jobs' pg_net
--     answers are never read. did_work (ops_wake_guard_runs, for the shadow) = the run recorded a call.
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
--     rescore: ops_wake_guard_runs.did_work = the run recorded a scorer call (no place_scores scan); a run
--       whose call was never answered within 6 h is an unknown.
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
--   20280406014275_issue_4275_cron_stagger.sql); then
--   DROP FUNCTION public.issue_4943_b7b_wake_due(text), public.issue_4943_b7b_wake_settle(text, boolean);
--     (first restore the B7a guard body from 20290314114943 section 6, which calls neither)
--   DROP TABLE public.ops_wake_net_request;
--     (first restore tg_meta_orch_1009_sub_d_kick_rescores from 20270104000000_orch_1392_security_definer_grant_sweep.sql,
--     body md5 d2944e5ce0c2dec03af8c2ef2e1ebba7; the recorded body only WARNs when the table is gone)
--   ALTER TABLE public.ops_wake_guard_runs DROP COLUMN did_work;
--   DROP INDEX public.place_pool_thumbs_serve_pending_idx;
--   and put back the B7a shadow window body (20290314114943 section 5).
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

-- Rescore: the scorer calls a sweep made (its pg_net request ids), until each is answered or 6 h pass.
-- at = the sweep's transaction time, which is also its ops_wake_guard_runs.at.
CREATE TABLE IF NOT EXISTS public.ops_wake_net_request (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_key    text NOT NULL REFERENCES public.ops_wake (job_key) ON DELETE CASCADE,
  request_id bigint NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ops_wake_net_request_job_idx ON public.ops_wake_net_request (job_key, request_id);
ALTER TABLE public.ops_wake_net_request ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ops_wake_net_request FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ops_wake_net_request TO service_role;
REVOKE ALL ON SEQUENCE public.ops_wake_net_request_id_seq FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.ops_wake_net_request IS
  'Issue #4943 B7b. pg_net request ids of the scorer calls a guarded rescore sweep made; the wake guard reads only these '
  'answers. Rows leave once answered, or after 6 hours with no answer (the run is then an unknown).';
-- Rescore: whether the run made a scorer call (null = not settled yet).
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
    -- One of this job's own scorer calls has no good answer (failed, or not answered yet: fail open).
    RETURN EXISTS (SELECT 1 FROM public.ops_wake_net_request q
                   LEFT JOIN net._http_response r ON r.id = q.request_id
                   WHERE q.job_key = p_job_key
                     AND NOT coalesce(r.status_code BETWEEN 200 AND 299 AND r.timed_out IS NOT TRUE AND r.error_msg IS NULL
                                      AND r.content ~ '"success"\s*:\s*true', false));
  END IF;
  RETURN false;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7b_wake_due(text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.issue_4943_b7b_wake_due(text) IS
  'Issue #4943 B7b. Asked by issue_4943_b7a_wake_guard when a B7b job has no mark. thumbs: the global run is ready '
  'or running, or any place is pending (the edge PENDING_PLACE_SCOPE; retries included). rescore: one of its own recorded '
  'scorer calls (ops_wake_net_request) failed or has no answer yet. Any error reaches the guard, which runs the job.';

-- Before this run's verdict row: settle the earlier rescore runs from their own recorded calls.
CREATE OR REPLACE FUNCTION public.issue_4943_b7b_wake_settle(p_job_key text, p_ran boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_job_key <> 'meta_orch_1009_sub_d_ai_score_rescore_sweep' THEN
    RETURN;
  END IF;
  -- did_work: the run recorded a scorer call (its calls are still here: rows leave only below).
  UPDATE public.ops_wake_guard_runs g
  SET did_work = EXISTS (SELECT 1 FROM public.ops_wake_net_request q WHERE q.job_key = g.job_key AND q.at = g.at)
  WHERE g.job_key = p_job_key AND g.ran AND g.did_work IS NULL;
  -- No answer after 6 hours (pg_net keeps answers 6 h): the outcome of that run is unknown.
  UPDATE public.ops_wake_guard_runs g SET reason = 'response_unknown'
  WHERE g.job_key = p_job_key AND g.reason IS NULL
    AND EXISTS (SELECT 1 FROM public.ops_wake_net_request q
                WHERE q.job_key = g.job_key AND q.at = g.at AND q.at < now() - interval '6 hours'
                  AND NOT EXISTS (SELECT 1 FROM net._http_response r WHERE r.id = q.request_id));
  -- Answered calls (good or failed: a failure already made this run wanted) and aged-out calls leave.
  DELETE FROM public.ops_wake_net_request q
  WHERE q.job_key = p_job_key
    AND (EXISTS (SELECT 1 FROM net._http_response r WHERE r.id = q.request_id) OR q.at < now() - interval '6 hours');
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7b_wake_settle(text, boolean) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.issue_4943_b7b_wake_settle(text, boolean) IS
  'Issue #4943 B7b. Called by issue_4943_b7a_wake_guard before the verdict row. rescore only: sets did_work on earlier runs '
  '(they recorded a scorer call), marks a run response_unknown when a call had no answer for 6 hours, and removes answered '
  'or aged-out calls. Reads only this job''s recorded request ids.';

-- ── 3a. The rescore kicker records its scorer calls (production body otherwise unchanged) ──
DO $kick_body$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc
      WHERE oid = 'public.tg_meta_orch_1009_sub_d_kick_rescores()'::regprocedure) <> 'd2944e5ce0c2dec03af8c2ef2e1ebba7'
     AND (SELECT strpos(prosrc, 'ops_wake_net_request') FROM pg_catalog.pg_proc
          WHERE oid = 'public.tg_meta_orch_1009_sub_d_kick_rescores()'::regprocedure) = 0 THEN
    RAISE EXCEPTION '#4943 B7b: tg_meta_orch_1009_sub_d_kick_rescores is not the production body (md5 d2944e5c...); not replaced';
  END IF;
END
$kick_body$;

CREATE OR REPLACE FUNCTION public.tg_meta_orch_1009_sub_d_kick_rescores()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r RECORD;
  worker_url text;
  service_key text;
  per_signal_chunks jsonb := '{}'::jsonb;
  sig text;
  chunk_ids text[];
  v_req bigint;  -- #4943 B7b
BEGIN
  -- Vault secret lookup (same pattern as orch_0788).
  SELECT decrypted_secret INTO service_key
    FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1;
  IF service_key IS NULL THEN
    RAISE NOTICE 'tg_meta_orch_1009_sub_d_kick_rescores: service_role_key not in vault, skipping tick';
    RETURN;
  END IF;
  SELECT decrypted_secret INTO worker_url
    FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1;
  IF worker_url IS NULL THEN
    RAISE NOTICE 'tg_meta_orch_1009_sub_d_kick_rescores: supabase_url not in vault, skipping tick';
    RETURN;
  END IF;
  worker_url := worker_url || '/functions/v1/run-signal-scorer';

  -- Gather stale pairs (cap 500 per tick) and bucket by signal_id so we
  -- fire one HTTP request per signal containing up to N place_ids. Avoids
  -- 16 separate requests when only 2 signals are dirty; keeps the per-signal
  -- request bounded for run-signal-scorer's existing 500-place BATCH_SIZE.
  FOR r IN SELECT * FROM public.pg_meta_orch_1009_sub_d_select_stale_pairs(500)
  LOOP
    per_signal_chunks := jsonb_set(
      per_signal_chunks,
      ARRAY[r.signal_id],
      COALESCE(per_signal_chunks -> r.signal_id, '[]'::jsonb) || to_jsonb(r.place_id::text),
      true
    );
  END LOOP;

  -- Empty = nothing stale; quiet exit (no HTTP fires).
  IF per_signal_chunks = '{}'::jsonb THEN RETURN; END IF;

  -- One HTTP POST per affected signal.
  FOR sig IN SELECT jsonb_object_keys(per_signal_chunks) LOOP
    SELECT array_agg(value) INTO chunk_ids
      FROM jsonb_array_elements_text(per_signal_chunks -> sig);
    v_req := net.http_post(
      url := worker_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || service_key
      ),
      body := jsonb_build_object(
        'signal_id', sig,
        'place_ids', to_jsonb(chunk_ids),
        'source', 'meta-orch-1009-sub-d-stale-sweep'
      ),
      timeout_milliseconds := 60000
    );
    -- #4943 B7b: remember this call so the wake guard reads only its own answers. Never stops the kick.
    BEGIN
      INSERT INTO public.ops_wake_net_request (job_key, request_id)
      VALUES ('meta_orch_1009_sub_d_ai_score_rescore_sweep', v_req);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943 B7b: scorer call % not recorded: %', v_req, SQLERRM;
    END;
  END LOOP;
END;
$function$;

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

  -- B7b hook 2 (before this run's verdict row): settle the earlier rescore runs from their recorded calls.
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
