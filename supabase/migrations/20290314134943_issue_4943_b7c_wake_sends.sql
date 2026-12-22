-- #4943 step B slice B7c: the sends family knows when a change needs it (SHADOW). Extends B7a
-- (20290314114943): same ops_wake tables, mark and kick paths, guard, shadow, snapshots and switches.
--
-- KEPT
--   * issue_4847_call_ai (prod job 167, '2-59/5 * * * *', 288 HTTP calls a day to call-transcribe).
--     Work = crm_calls with ai_status 'queued' and recording_status 'stored', while ops_settings
--     call_ai is on; each run takes at most 5. Prod, 14 days to 2026-12-22: 85 calls in 19
--     five-minute windows (about 1.4 work runs a day).
--     B7a guard: the command becomes its exact prior statement plus
--       WHERE public.issue_4943_b7a_wake_guard('issue_4847_call_ai')
--     (schedule unchanged; a skipped run queues no HTTP request at all). Switch
--     admin_config 'issue_4943_wake_enforce:issue_4847_call_ai' seeded false (every run goes).
--     Marks (ops_wake_mark_on_change, one per transaction, lock_timeout 50ms, exception-wrapped):
--       - a call inserted or updated INTO queued + stored (crm_call_recording_set queues it);
--       - a call leaving queued (done / failed / skipped). call-transcribe finishes each call in its
--         own transaction, so a run that processed a call wakes the next run: a backlog over the
--         5-per-run limit keeps draining, and the last wake costs one empty run;
--       - any write to ops_settings key call_ai (switching it on releases calls a run skipped as off).
--     Due predicate (B7c hook in the guard): with no mark the run is still wanted while any call is
--     queued with a stored recording (crm_calls_ai_due's own claim, minus the call_ai switch, so
--     wider). A run that fails before touching any call (GEMINI_API_KEY missing, the function down,
--     the request lost) therefore keeps the job running every 5 minutes, as today.
--   * orch_1203_rsvp_qr_backfill (prod job 29, '12,27,42,57 * * * *'): mints the QR and sends the
--     pass of every going + approved RSVP (or guest) of an RSVP event whose qr_code is NULL. Admin
--     approval (admin_set_rsvp_approval), roster approval (biz_guest_roster_set_rsvp_approval) and
--     waitlist promotion (fn_rsvp_drain_on_capacity_freed) leave the QR to this job, so today an
--     approved guest waits up to 15 minutes for their pass. KICK (B7a's job 133 path):
--     a written row that is due (the backfill's own predicate) queues one pg_net kick of backfill-rsvp-qr-codes (same body
--     and timeout as the cron command) at most once a minute; the wake inside the gap or behind a
--     locked ops_wake row is logged. The 15-minute schedule stays and always runs: it is the job's
--     own reason to exist (QRs minted once the env-only pepper is restored, which no write marks),
--     so it is never guarded. Faster pickup, no saving.
--     Plain AFTER ROW triggers, not commit-time (deferred) ones: a deferred trigger leaves pending
--     events on event_rsvps, and any later ALTER TABLE on it in the same transaction (a migration
--     backfill, a test) then fails. Trade-off: submit_event_rsvp, rsvp_guest_bring and
--     enqueue_rsvp_pass write a row with a NULL qr and mint it later in the same transaction, so an
--     ordinary going + approved submit also kicks once (the backfill then finds nothing; at most
--     once a minute; prod has about one RSVP a day). ops_wake_rsvp_qr_on_change re-reads the RSVP
--     (event type, guests) and kicks only if
--     it is still due. The ordinary submit therefore never kicks.
--
-- DROPPED (cannot meet the zero-miss rule; the cron rows are untouched)
--   * issue_2290_brand_person_ingest_worker (job 61): clock-driven. Failed rows retry at
--     next_attempt_at (15 s x 2^n backoff, up to 6 h) and a 'processing' lease is reclaimed after
--     15 minutes; neither is a write. It also has work in most runs (5,119 outbox rows in 7 days).
--   * issue_4073_city_watch_scan (job 115): clock-driven. It notifies a watch once
--     discover_v2_facets counts plans in the city; that count depends on discover date windows
--     (now()), feature flags, payment readiness and the serving read model rebuilt every minute,
--     so no single source write stands in. (B8 candidate: skip while no watch is open; prod has 0.)
--
-- B7a FIX (ops_wake_request): the kick locked its ops_wake row FOR UPDATE, which blocks the FOR KEY
--   SHARE that a concurrent wake's ops_wake_log insert takes through its foreign key, so a second
--   wake waited out its 50 ms and was lost as a WARNING instead of being logged 'locked'. It now
--   locks FOR NO KEY UPDATE (kicks still serialise). Proven by RC-1 with a real second session.
--
-- RSVP / CHECKOUT SAFETY
--   No trigger is added on a checkout, order or ticket table. The RSVP wake takes no
--   row lock on events, brands or event_rsvps (plain reads), and its only lock is the ops_wake row
--   taken by ops_wake_request with SKIP LOCKED under lock_timeout 50ms; the read and the kick are
--   each wrapped in an exception block, so a wake failure is a WARNING and the RSVP commits. The
--   #4943 checkout lock order (events FOR NO KEY UPDATE, then brands FOR SHARE) is not touched.
--
-- SHADOW (extends B7a's and B7b's)
--   issue_4943_b7a_wake_window (as live after B7b) now asks public.ops_wake_did_work(job, run_at,
--   prev_run_at) for any job other than B7a's three; it calls public.ops_wake_work_<job_key>(timestamptz, timestamptz)
--   when that function exists. No evidence function, or an error in it = unknown, so the job is
--   never safe_to_enforce (fail closed). Kick jobs now count unknown too. B7b's two window branches
--   become ops_wake_work_meta_orch_1009_sub_d_ai_score_rescore_sweep and
--   ops_wake_work_kick_pending_thumb_backfill with the same logic (no change in their counts).
--   Evidence: issue_4847_call_ai = a call finished (done / failed) within 5 minutes after the run
--   started; orch_1203_rsvp_qr_backfill = an rsvp_pass notification created within 2 minutes after
--   the backstop run started and not within 2 minutes after a kick. An inline submit in that window
--   can also count (over-counts misses: fails closed).
--
-- SWITCH ON (issue_4847_call_ai only, when safe):
--   UPDATE public.admin_config SET value = 'true'::jsonb, updated_at = now()
--   WHERE key = 'issue_4943_wake_enforce:issue_4847_call_ai'
--     AND (SELECT s.safe_to_enforce FROM public.issue_4943_b7a_wake_shadow(24) s WHERE s.job_key = 'issue_4847_call_ai');
--   Instant off: set it back to 'false'::jsonb.
--
-- ROLLBACK (as postgres):
--   SET lock_timeout = '5s';
--   SELECT public.issue_4943_b7c_rollback_wake_guards();  -- B7c's job only; md5-checked; refuses any mismatch
--   (issue_4943_b7a_rollback_wake_guards() with no argument restores every guarded job, B7a/B7b/B7c)
--   DROP FUNCTION public.ops_wake_rsvp_qr_on_change() CASCADE;  -- drops the RSVP triggers
--   DROP TRIGGER ops_wake_b7c_call_ai_calls_ins ON public.crm_calls;
--   DROP TRIGGER ops_wake_b7c_call_ai_calls_upd ON public.crm_calls;
--   DROP TRIGGER ops_wake_b7c_call_ai_settings ON public.ops_settings;
--   re-apply 20290314124943's issue_4943_b7a_wake_guard, issue_4943_b7a_wake_window and
--   issue_4943_b7a_rollback_wake_guards(text[]) bodies (drops the B7c hook, evidence lookup and md5 line);
--   DROP FUNCTION public.ops_wake_due(text), public.ops_wake_due_issue_4847_call_ai();
--   DROP FUNCTION public.issue_4943_b7c_rollback_wake_guards(), public.issue_4943_b7c_guard_commands(),
--     public.ops_wake_work_issue_4847_call_ai(timestamptz, timestamptz),
--     public.ops_wake_work_orch_1203_rsvp_qr_backfill(timestamptz, timestamptz),
--     public.ops_wake_work_meta_orch_1009_sub_d_ai_score_rescore_sweep(timestamptz, timestamptz),
--     public.ops_wake_work_kick_pending_thumb_backfill(timestamptz, timestamptz), public.ops_wake_did_work(text, timestamptz, timestamptz);
--   DELETE FROM public.ops_wake WHERE job_key IN ('issue_4847_call_ai', 'orch_1203_rsvp_qr_backfill');  -- cascades marks, logs, runs, snapshots
--   DELETE FROM public.admin_config WHERE key = 'issue_4943_wake_enforce:issue_4847_call_ai';
--   restore issue_4847_call_ai's registry owner_migration (20290123004847_issue_4847_m49_call_jobs.sql);
--   to undo the kick fix too, re-apply 20290314114943's ops_wake_request body.
-- Production command before this migration (read 2026-12-22): issue_4847_call_ai md5
-- 0e4b8015d08cdd74a0a902e80c9e016a (identical to 20290123004847's literal). orch_1203_rsvp_qr_backfill
-- md5 c861da3d2f04d3378bc5e36563bee875 is not changed.

BEGIN;

-- DDL below locks event_rsvps, event_rsvp_guests, crm_calls and ops_settings briefly.
SET LOCAL lock_timeout = '5s';

DO $precheck$
BEGIN
  IF to_regclass('public.ops_wake') IS NULL OR to_regprocedure('public.issue_4943_b7a_wake_guard(text)') IS NULL THEN
    RAISE EXCEPTION '#4943 B7c: B7a (20290314114943) must be applied first';
  END IF;
  IF to_regprocedure('public.issue_4943_b7b_wake_due(text)') IS NULL
     OR to_regprocedure('public.issue_4943_b7a_rollback_wake_guards(text[])') IS NULL THEN
    RAISE EXCEPTION '#4943 B7c: B7b (20290314124943) must be applied first';
  END IF;
END
$precheck$;

-- ── 1. Jobs ─────────────────────────────────────────────────────────────────
INSERT INTO public.ops_wake (job_key, mode, runs_per_hour, min_gap, target, body, timeout_ms) VALUES
  ('issue_4847_call_ai', 'guard', 12, NULL, NULL, NULL, NULL),
  -- Same function, body and timeout as the cron command of job orch_1203_rsvp_qr_backfill.
  ('orch_1203_rsvp_qr_backfill', 'kick', 4, interval '1 minute', '/functions/v1/backfill-rsvp-qr-codes', '{}'::jsonb, 30000)
ON CONFLICT (job_key) DO UPDATE
  SET mode = EXCLUDED.mode, runs_per_hour = EXCLUDED.runs_per_hour, min_gap = EXCLUDED.min_gap,
      target = EXCLUDED.target, body = EXCLUDED.body, timeout_ms = EXCLUDED.timeout_ms;

INSERT INTO public.admin_config (key, value, updated_at) VALUES
  ('issue_4943_wake_enforce:issue_4847_call_ai', 'false'::jsonb, now())
ON CONFLICT (key) DO NOTHING;

-- ── 1b. B7a's kick: lock the job row FOR NO KEY UPDATE (was FOR UPDATE) ─────
-- A second wake that finds the row locked logs itself as 'locked'; that log row's foreign key takes
-- FOR KEY SHARE on the same ops_wake row, which FOR UPDATE blocks (the insert then waited out the 50 ms
-- and the wake was lost as a WARNING). FOR NO KEY UPDATE still serialises kicks and lets the log land.
-- Body otherwise identical to 20290314114943.
CREATE OR REPLACE FUNCTION public.ops_wake_request(p_job_key text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '50ms'
AS $function$
DECLARE
  w      public.ops_wake;
  v_now  timestamptz := clock_timestamp();
  v_url  text;
  v_key  text;
  v_req  bigint;
BEGIN
  -- SKIP LOCKED: a writer never waits on another wake; the skipped wake is logged.
  SELECT * INTO w FROM public.ops_wake WHERE job_key = p_job_key AND mode = 'kick' FOR NO KEY UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.ops_wake WHERE job_key = p_job_key AND mode = 'kick') THEN
      INSERT INTO public.ops_wake_log (job_key, at, kicked, reason) VALUES (p_job_key, v_now, false, 'locked');
    END IF;
    RETURN NULL;
  END IF;

  IF w.kicked_at IS NOT NULL AND w.kicked_at > v_now - w.min_gap THEN
    INSERT INTO public.ops_wake_log (job_key, at, kicked, reason) VALUES (p_job_key, v_now, false, 'gap');
    RETURN NULL;
  END IF;

  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1;
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1;
  IF v_url IS NULL OR v_key IS NULL THEN
    RAISE EXCEPTION 'ops_wake: Vault supabase_url or service_role_key is missing, % not kicked', p_job_key;
  END IF;

  -- Queued now, sent by the pg_net worker only after this transaction commits.
  v_req := net.http_post(
    url := v_url || w.target,
    body := w.body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    timeout_milliseconds := w.timeout_ms);

  UPDATE public.ops_wake SET kicked_at = v_now, kick_request_id = v_req WHERE job_key = p_job_key;
  INSERT INTO public.ops_wake_log (job_key, at, kicked, request_id) VALUES (p_job_key, v_now, true, v_req);
  RETURN v_req;
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_request(text) FROM PUBLIC, anon, authenticated, service_role;

-- ── 2. issue_4847_call_ai marks (B7a's ops_wake_mark_on_change) ─────────────
DROP TRIGGER IF EXISTS ops_wake_b7c_call_ai_calls_ins ON public.crm_calls;
CREATE TRIGGER ops_wake_b7c_call_ai_calls_ins
  AFTER INSERT ON public.crm_calls
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_issue_4847_call_ai', true) IS DISTINCT FROM '1'
        AND NEW.ai_status = 'queued' AND NEW.recording_status = 'stored')
  EXECUTE FUNCTION public.ops_wake_mark_on_change('issue_4847_call_ai');

DROP TRIGGER IF EXISTS ops_wake_b7c_call_ai_calls_upd ON public.crm_calls;
CREATE TRIGGER ops_wake_b7c_call_ai_calls_upd
  AFTER UPDATE OF ai_status, recording_status ON public.crm_calls
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_issue_4847_call_ai', true) IS DISTINCT FROM '1'
        AND ((NEW.ai_status = 'queued' AND NEW.recording_status = 'stored'
              AND NOT COALESCE(OLD.ai_status = 'queued' AND OLD.recording_status = 'stored', false))
             OR (OLD.ai_status = 'queued' AND NEW.ai_status IS DISTINCT FROM 'queued')))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('issue_4847_call_ai');

DROP TRIGGER IF EXISTS ops_wake_b7c_call_ai_settings ON public.ops_settings;
CREATE TRIGGER ops_wake_b7c_call_ai_settings
  AFTER INSERT OR UPDATE ON public.ops_settings
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_issue_4847_call_ai', true) IS DISTINCT FROM '1'
        AND NEW.key = 'call_ai')
  EXECUTE FUNCTION public.ops_wake_mark_on_change('issue_4847_call_ai');

-- ── 3. orch_1203_rsvp_qr_backfill kick ──────────────────────────────────────
-- TG_ARGV[0] = 'rsvp' (NEW is an event_rsvps row) or 'guest' (an event_rsvp_guests row).
CREATE OR REPLACE FUNCTION public.ops_wake_rsvp_qr_on_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '50ms'
AS $function$
DECLARE
  v_flag constant text := 'issue_4943.wake_orch_1203_rsvp_qr_backfill';
  v_rsvp uuid;
  v_due  boolean;
BEGIN
  IF pg_catalog.current_setting(v_flag, true) = '1' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF TG_ARGV[0] = 'guest' THEN
      v_rsvp := NEW.rsvp_id;
    ELSE
      v_rsvp := NEW.id;
    END IF;
    -- The backfill's own selection (backfill_going_rsvp_qr_codes), for this RSVP.
    SELECT EXISTS (
      SELECT 1 FROM public.event_rsvps r JOIN public.events e ON e.id = r.event_id
      WHERE r.id = v_rsvp AND r.rsvp_status = 'going' AND r.approval_status = 'approved' AND e.event_type = 'rsvp'
        AND (r.qr_code IS NULL OR EXISTS (SELECT 1 FROM public.event_rsvp_guests g WHERE g.rsvp_id = r.id AND g.qr_code IS NULL)))
    INTO v_due;
  EXCEPTION WHEN OTHERS THEN
    -- Never fail the RSVP: the 15-minute backstop still mints the QR.
    RAISE WARNING 'ops_wake: orch_1203_rsvp_qr_backfill check from %.% failed (%): %', TG_TABLE_SCHEMA, TG_TABLE_NAME, SQLSTATE, SQLERRM;
    RETURN NULL;
  END;
  IF NOT v_due THEN
    RETURN NULL;
  END IF;
  -- One kick attempt per transaction (set before the block: a failing kick is not retried per row).
  -- A literal setting name (#3801 T7-02: no function sets a setting from a computed name).
  PERFORM pg_catalog.set_config('issue_4943.wake_orch_1203_rsvp_qr_backfill', '1', true);
  BEGIN
    PERFORM public.ops_wake_request('orch_1203_rsvp_qr_backfill');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ops_wake: orch_1203_rsvp_qr_backfill wake from %.% failed (%): %', TG_TABLE_SCHEMA, TG_TABLE_NAME, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_rsvp_qr_on_change() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.ops_wake_rsvp_qr_on_change() IS
  'Issue #4943 B7c. RSVP wake: when the written RSVP is going + approved on an rsvp event with a NULL qr on it or a '
  'guest, queues one backfill-rsvp-qr-codes kick (ops_wake_request, once per minute). Errors are WARNINGs; the RSVP commits.';

DROP TRIGGER IF EXISTS ops_wake_b7c_rsvp_qr_ins ON public.event_rsvps;
CREATE TRIGGER ops_wake_b7c_rsvp_qr_ins
  AFTER INSERT ON public.event_rsvps
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_orch_1203_rsvp_qr_backfill', true) IS DISTINCT FROM '1'
        AND NEW.rsvp_status = 'going' AND NEW.approval_status = 'approved' AND NEW.qr_code IS NULL)
  EXECUTE FUNCTION public.ops_wake_rsvp_qr_on_change('rsvp');

DROP TRIGGER IF EXISTS ops_wake_b7c_rsvp_qr_upd ON public.event_rsvps;
CREATE TRIGGER ops_wake_b7c_rsvp_qr_upd
  AFTER UPDATE OF rsvp_status, approval_status, qr_code ON public.event_rsvps
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_orch_1203_rsvp_qr_backfill', true) IS DISTINCT FROM '1'
        AND NEW.rsvp_status = 'going' AND NEW.approval_status = 'approved'
        AND (NEW.qr_code IS NULL OR OLD.rsvp_status IS DISTINCT FROM 'going' OR OLD.approval_status IS DISTINCT FROM 'approved'))
  EXECUTE FUNCTION public.ops_wake_rsvp_qr_on_change('rsvp');

DROP TRIGGER IF EXISTS ops_wake_b7c_rsvp_qr_guest ON public.event_rsvp_guests;
CREATE TRIGGER ops_wake_b7c_rsvp_qr_guest
  AFTER INSERT OR UPDATE OF qr_code, rsvp_id ON public.event_rsvp_guests
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_orch_1203_rsvp_qr_backfill', true) IS DISTINCT FROM '1'
        AND NEW.qr_code IS NULL)
  EXECUTE FUNCTION public.ops_wake_rsvp_qr_on_change('guest');

-- ── 4. Work evidence: one function per job, found by name ───────────────────
CREATE OR REPLACE FUNCTION public.ops_wake_did_work(p_job_key text, p_at timestamptz, p_prev timestamptz)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_name text := 'ops_wake_work_' || p_job_key;
  v_out  boolean;
BEGIN
  IF p_job_key !~ '^[a-z][a-z0-9_]{0,62}$' OR length(v_name) > 63
     OR to_regprocedure('public.' || v_name || '(timestamptz,timestamptz)') IS NULL THEN
    RETURN NULL;  -- no evidence = unknown
  END IF;
  EXECUTE format('SELECT public.%I($1, $2)', v_name) INTO v_out USING p_at, p_prev;
  RETURN v_out;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_did_work(text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.ops_wake_did_work(text, timestamptz, timestamptz) IS
  'Issue #4943 B7c. Shadow work evidence for a woken job run (run start, previous run start): calls '
  'public.ops_wake_work_<job_key>(timestamptz, timestamptz). NULL (unknown, never safe) when it is missing or errors.';

CREATE OR REPLACE FUNCTION public.ops_wake_work_issue_4847_call_ai(p_at timestamptz, p_prev timestamptz)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.crm_calls c
                 WHERE c.ai_status IN ('done', 'failed')
                   AND c.updated_at >= p_at AND c.updated_at < p_at + interval '5 minutes');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ops_wake_work_orch_1203_rsvp_qr_backfill(p_at timestamptz, p_prev timestamptz)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.rsvp_notifications n
                 WHERE n.template_key = 'rsvp_pass'
                   AND n.created_at >= p_at AND n.created_at <= p_at + interval '2 minutes'
                   AND NOT EXISTS (SELECT 1 FROM public.ops_wake_log l
                                   WHERE l.job_key = 'orch_1203_rsvp_qr_backfill' AND l.kicked
                                     AND l.at BETWEEN n.created_at - interval '2 minutes' AND n.created_at));
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_work_issue_4847_call_ai(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.ops_wake_work_orch_1203_rsvp_qr_backfill(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- B7b's two window branches, moved here unchanged in logic (were CASE arms in B7b's window).
CREATE OR REPLACE FUNCTION public.ops_wake_work_meta_orch_1009_sub_d_ai_score_rescore_sweep(p_at timestamptz, p_prev timestamptz)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- Settled by the next guard from pg_net (issue_4943_b7b_wake_settle); not settled yet = false (as before).
  RETURN EXISTS (SELECT 1 FROM public.ops_wake_guard_runs r
                 WHERE r.job_key = 'meta_orch_1009_sub_d_ai_score_rescore_sweep' AND r.at = p_at AND r.did_work IS TRUE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ops_wake_work_kick_pending_thumb_backfill(p_at timestamptz, p_prev timestamptz)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.photo_backfill_runs b
                 WHERE b.city = 'ORCH-0957 place-photo thumbs' AND b.country = 'GLOBAL'
                   AND b.created_at > p_at AND b.created_at <= p_at + interval '2 minutes');
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_work_meta_orch_1009_sub_d_ai_score_rescore_sweep(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.ops_wake_work_kick_pending_thumb_backfill(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- The window as live after B7b (20290314124943), with these changes only: jobs other than B7a's three take
-- their evidence from ops_wake_did_work (B7b's two through the functions above, same logic), and unknown
-- evidence counts as unknown for guard and kick jobs. B7a's and B7b's evidence is never NULL: no change for them.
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
             -- #4943 B7c: every other job (B7b's included) from its ops_wake_work_<job> function; none = unknown.
             ELSE public.ops_wake_did_work(g.job_key, g.at, g.prev_at)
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
           count(*) FILTER (WHERE g_in.reason IS NOT NULL OR g_in.did_work IS NULL)::integer AS unknown,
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
           CASE k.job_key
             WHEN 'issue_4238_ad_list_audience_removals_hourly' THEN EXISTS (
               SELECT 1 FROM public.ad_list_audience_sync_runs s
               WHERE s.kind = 'removals' AND s.started_at >= k.start_time AND s.started_at <= k.start_time + interval '2 minutes'
                 AND (coalesce(s.audiences_refreshed, 0) > 0 OR coalesce(s.removes, 0) > 0)
                 AND NOT EXISTS (SELECT 1 FROM public.ops_wake_log l
                                 WHERE l.job_key = k.job_key AND l.kicked
                                   AND l.at BETWEEN s.started_at - interval '2 minutes' AND s.started_at))
             -- #4943 B7c: other kick jobs from their ops_wake_work_<job> function; none = unknown.
             ELSE public.ops_wake_did_work(k.job_key, k.start_time, k.prev_start)
           END AS did_work,
           EXISTS (SELECT 1 FROM public.ops_wake_log l
                   WHERE l.job_key = k.job_key AND l.at > k.prev_start AND l.at <= k.start_time) AS woke
    FROM k_runs k
    WHERE k.start_time > p_from AND k.prev_start IS NOT NULL
  ),
  k_agg AS (
    SELECT k_in.job_key, count(*)::integer AS runs,
           count(*) FILTER (WHERE k_in.did_work)::integer AS did_work,
           count(*) FILTER (WHERE k_in.did_work AND NOT k_in.woke)::integer AS misses,
           count(*) FILTER (WHERE k_in.did_work IS NULL)::integer AS unknown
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
         CASE j.mode WHEN 'guard' THEN coalesce(ga.unknown, 0) ELSE coalesce(ka.unknown, 0) END,
         CASE j.mode WHEN 'guard' THEN coalesce(ga.wakes, 0) ELSE coalesce(la.wakes, 0) END,
         coalesce(la.kicks, 0), coalesce(la.gap, 0), coalesce(la.locked, 0), coalesce(la.unknown, 0)
  FROM jobs j
  LEFT JOIN g_agg ga ON ga.job_key = j.job_key
  LEFT JOIN k_agg ka ON ka.job_key = j.job_key
  LEFT JOIN l_agg la ON la.job_key = j.job_key
  ORDER BY j.job_key;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7a_wake_window(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- ── 4b. Due predicates: work no mark announced keeps the job wanted ─────────
-- The guard asks public.ops_wake_due(<job>) when no mark was found; it calls
-- public.ops_wake_due_<job_key>() when that function exists (NULL = no predicate = marks only).
CREATE OR REPLACE FUNCTION public.ops_wake_due(p_job_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_name text := 'ops_wake_due_' || p_job_key;
  v_out  boolean;
BEGIN
  IF p_job_key !~ '^[a-z][a-z0-9_]{0,62}$' OR length(v_name) > 63
     OR to_regprocedure('public.' || v_name || '()') IS NULL THEN
    RETURN NULL;
  END IF;
  -- Errors propagate: inside the guard they are a guard_error, and the job runs.
  EXECUTE format('SELECT public.%I()', v_name) INTO v_out;
  RETURN v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_due(text) FROM PUBLIC, anon, authenticated, service_role;

-- call-transcribe claims through crm_calls_ai_due: ai_status = 'queued' AND recording_status = 'stored',
-- only while ops_settings call_ai.on. The switch is left out here, so this is wider (equal or more runs).
-- Failures are terminal (ai_status 'failed'): there is no retry counter or attempt limit to mirror.
-- Index: the existing partial crm_calls_ai_due (created_at) WHERE ai_status = 'queued' (prod: 312 rows, 456 kB).
CREATE OR REPLACE FUNCTION public.ops_wake_due_issue_4847_call_ai()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.crm_calls x WHERE x.ai_status = 'queued' AND x.recording_status = 'stored')
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_due_issue_4847_call_ai() FROM PUBLIC, anon, authenticated, service_role;

-- Refuse to install if crm_calls_ai_due no longer claims exactly queued + stored calls
-- (a change there must revisit ops_wake_due_issue_4847_call_ai).
DO $due_check$
BEGIN
  IF to_regprocedure('public.crm_calls_ai_due(integer)') IS NOT NULL
     AND strpos(pg_get_functiondef('public.crm_calls_ai_due(integer)'::regprocedure),
                'x.ai_status = ''queued'' AND x.recording_status = ''stored''') = 0 THEN
    RAISE EXCEPTION '#4943 B7c: crm_calls_ai_due no longer claims queued + stored calls; revisit ops_wake_due_issue_4847_call_ai';
  END IF;
END
$due_check$;

-- The guard as live after B7b (20290314124943, both "B7b hook"s intact) plus one "B7c hook": no mark and no
-- B7b due work, but the job's ops_wake_due_<job> predicate finds work = wanted.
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
    -- B7c hook: work no mark announced (a job's ops_wake_due_<job> predicate; none = marks only).
    IF NOT v_wanted THEN
      v_wanted := coalesce(public.ops_wake_due(p_job_key), false);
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
  'Issue #4943 B7a/B7b/B7c. Called in the WHERE clause of a guarded cron job. Consumes the job''s marks, records the verdict and '
  'last_started_at, and returns true (run) when a mark was found, issue_4943_b7b_wake_due says a B7b job has work, the job''s '
  'ops_wake_due_<job> predicate finds work (B7c), or the switch (admin_config issue_4943_wake_enforce:<job>) is not jsonb true. '
  'Any error = true.';

-- ── 5. Guard issue_4847_call_ai (exact prior statement + WHERE guard) ────────
-- A function so a stack that schedules the job later (Vault-gated) can guard it the same way.
CREATE OR REPLACE FUNCTION public.issue_4943_b7c_guard_commands()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $function$
DECLARE
  v_job     record;
  v_body    text;
  v_guarded integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE '#4943 B7c: pg_cron unavailable; no job guarded';
    RETURN 0;
  END IF;
  FOR v_job IN
    SELECT w.job_key, j.jobid, j.command
    FROM public.ops_wake w LEFT JOIN cron.job j ON j.jobname = w.job_key
    WHERE w.job_key = 'issue_4847_call_ai' AND w.mode = 'guard'
  LOOP
    IF v_job.jobid IS NULL THEN
      -- Vault-gated on a bare stack (production has it).
      RAISE NOTICE '#4943 B7c: % not scheduled here; nothing to guard', v_job.job_key;
      CONTINUE;
    END IF;
    IF strpos(v_job.command, 'issue_4943_b7a_wake_guard(') > 0 THEN
      CONTINUE;  -- already guarded (re-apply)
    END IF;
    v_body := regexp_replace(regexp_replace(v_job.command, '[[:space:];]+$', ''), '^[[:space:]]+', '');
    IF md5(v_body) IS DISTINCT FROM '0e4b8015d08cdd74a0a902e80c9e016a' THEN
      RAISE EXCEPTION '#4943 B7c: % command has md5 %, expected 0e4b8015d08cdd74a0a902e80c9e016a; not guarded',
        v_job.job_key, md5(v_body);
    END IF;
    UPDATE public.ops_wake
    SET prior_command = coalesce(prior_command, v_job.command), guarded_at = now()
    WHERE job_key = v_job.job_key;
    PERFORM cron.alter_job(job_id := v_job.jobid,
      command := v_body || ' WHERE public.issue_4943_b7a_wake_guard(' || quote_literal(v_job.job_key) || ')');
    v_guarded := v_guarded + 1;
  END LOOP;
  RETURN v_guarded;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7c_guard_commands() FROM PUBLIC, anon, authenticated, service_role;

SELECT public.issue_4943_b7c_guard_commands();

-- ── 6. Rollback: one md5-checked restore; each slice names its own jobs, no argument = all ──
-- B7b's keyed restore with the call AI md5 added (that line only). issue_4943_b7a_rollback_wake_guards()
-- (no argument) stays B7b's: every guarded job, B7c's included.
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
             WHEN 'issue_4847_call_ai' THEN '0e4b8015d08cdd74a0a902e80c9e016a'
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
  'Issue #4943 B7a/B7b/B7c. Restores the prior command of the guarded jobs named (NULL = all) only when every one matches its '
  'production md5; any mismatch restores nothing.';

-- B7c's own jobs only (B7a: ARRAY['refresh_admin_place_pool_mv','crm_reconcile_live'];
-- B7b: ARRAY['meta_orch_1009_sub_d_ai_score_rescore_sweep','kick_pending_thumb_backfill']).
CREATE OR REPLACE FUNCTION public.issue_4943_b7c_rollback_wake_guards()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $function$
  SELECT public.issue_4943_b7a_rollback_wake_guards(ARRAY['issue_4847_call_ai']);
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7c_rollback_wake_guards() FROM PUBLIC, anon, authenticated, service_role;

-- ── 7. Registry: the guarded command now lives here (schedule unchanged) ─────
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
  ('issue_4847_call_ai', '2-59/5 * * * *', true, 'B', false, '20290314134943_issue_4943_b7c_wake_sends.sql', 'live')
ON CONFLICT (jobname) DO UPDATE
  SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
      money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;

COMMIT;
