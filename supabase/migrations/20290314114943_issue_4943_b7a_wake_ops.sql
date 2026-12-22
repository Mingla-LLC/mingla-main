-- #4943 step B slice B7a: three ops/admin jobs know when a change needs them (SHADOW).
--
-- WHY
--   * refresh_admin_place_pool_mv (prod job 13, '3,33 * * * *'): refreshes the Admin place pool
--     view, about 4.5 s a run, 48 runs a day. place_pool and seeding_cities had zero writes in
--     the 22 h read on 2026-12-22.
--   * crm_reconcile_live (prod job 90, every 10 min): moves a host card to Live once its brand
--     has a public listing. 144 runs a day for 0 to 5 promotions a day.
--   * issue_4238_ad_list_audience_removals_hourly (prod job 133, '17 * * * *'): pushes ad list
--     removals after an opt-out marked the audiences dirty. A removal waits up to an hour.
--
-- TWO MECHANISMS
-- A. Pure SQL jobs 13 and 90 (no HTTP call to save; the saving is the SQL work): the B8 guard
--    pattern. Schedule unchanged; each command becomes
--      <its exact prior statement> WHERE public.issue_4943_b7a_wake_guard('<jobname>')
--    Source-table triggers insert ONE row per transaction into public.ops_wake_mark. The guard
--    deletes the job's marks: any deleted = wanted. It records the verdict, sets
--    ops_wake.last_started_at and returns true unless the job's switch
--    admin_config 'issue_4943_wake_enforce:<jobname>' is jsonb true AND nothing was wanted.
--    Any error in the guard = true (the job runs).
--    Why marks and not "UPDATE ops_wake SET wanted_at = now()": a single row updated by every
--    writer serializes all writers of the source tables until commit, and a timestamp written
--    before commit can be older than a guard that started before that commit (the wake would
--    then never count). A mark is an insert (no shared row lock); a mark not yet committed is
--    invisible to the guard's DELETE, so it survives to the next run. A wake that lands while a
--    run is in progress therefore always makes the next run go; nothing is dropped.
--    The guard also sets the transaction-local mark flag, so the job's own writes (a promotion
--    updates crm_records) do not wake it again.
-- B. HTTP job 133: a trigger on the #4238 dirty mark queues one pg_net kick of
--    admin-ad-audiences {"action":"removals"} (same body and timeout as the cron command) at most
--    once per 2 minutes (a 40 s removals pass never overlaps another). ops_wake_request runs with
--    lock_timeout 50ms and SKIP LOCKED; a wake that is not kicked (inside the gap, or the row
--    was locked by a concurrent wake) is logged with its reason. The hourly schedule stays as
--    the backstop and always runs; the shadow report counts the not-kicked wakes.
--
-- LOCKS: ops_wake_mark_on_change runs with lock_timeout 50ms, so a source write facing a locked
-- ops_wake_mark finishes with a WARNING (that mark is lost; the shadow counts it as a miss).
-- Housekeeping deletes the marks of any job with no active cron row (nothing would consume them).
--
-- TRIGGER COST: every trigger is AFTER ... FOR EACH ROW with a WHEN that first checks the
-- transaction-local flag 'issue_4943.wake_<jobname>' (no function call at all once the job is
-- marked in this transaction), then cheap column tests on the row. The first qualifying row
-- runs one plpgsql call with one exception block (one subtransaction per transaction per job);
-- an error there is a WARNING and never fails the source write. No crm_brand_is_live call:
-- crm_reconcile_live checks liveness itself.
--
-- SOURCES
--   refresh_admin_place_pool_mv <- place_pool, seeding_cities: any insert, update or delete.
--   crm_reconcile_live <- events becoming listed (not deleted, scheduled/live, public/discover),
--     brands verified or undeleted, venue_listings verified, stay_settings active, stay_offerings
--     live, new current stay price/policy versions, an eligible host card getting a brand or
--     becoming eligible, a brand link added.
--   Known CRM wake gaps (P3; the shadow's miss count measures them, enforcing waits on 0):
--     crm_brand_is_live also depends on feature flags STAY_PUBLIC_PAGES / STAY_RESERVE_WRITES
--     (feature_flags), pg_brand_can_collect (payment readiness), a pending
--     brand_currency_reconciliations row clearing, a brand default_currency change, and the
--     #1931 private-event block (issue_1931_event_ordinary_read_blocked) being lifted. None of
--     these wakes the job; the cron run (shadow) or, once enforced, a later wake picks them up.
--   issue_4238_ad_list_audience_removals_hourly <- ad_list_audiences: members_refreshed_at goes
--     from a value to NULL on an active audience (the #4238 dirty mark).
--
-- SHADOW
--   Switches seeded false: every job runs exactly as today. public.issue_4943_b7a_wake_shadow()
--   reports per job: expected_runs, backstop_runs, covered_runs, said_not_wanted, did_work_runs,
--   misses, unknown, wakes, kicks, kicks_skipped_gap, kicks_skipped_locked, kicks_unknown,
--   days_measured and safe_to_enforce.
--   Work evidence (durable tables, no command change needed to see it):
--     crm_reconcile_live: crm_activity system promotions (stage_move to live, or the "now the
--       main brand" note) within 2 minutes after the run started.
--     refresh_admin_place_pool_mv: the MV's own change is not measurable after the fact, so
--       "work" = a place_pool or seeding_cities row created or updated (created_at / updated_at)
--       since the previous run. Deletes are not seen.
--     removals: ad_list_audience_sync_runs kind 'removals' with refreshes or removals that
--       started within 2 minutes of the hourly run and not right after a kick.
--   miss (guard jobs) = the guard saw no mark and the run did work.
--   miss (job 133)    = the hourly run did work and no wake (kicked or not) was logged since the
--                       previous hourly run.
--   A daily snapshot (yesterday, UTC) of every job is kept in public.ops_wake_shadow_daily, taken
--   by the guard's housekeeping (crm_reconcile_live runs every 10 minutes), so 7 days can be proven
--   past cron's run-history retention. No new cron job.
--   safe_to_enforce: the last 7 snapshot days are all present and over them covered_runs >= 90 %
--   of expected_runs, misses = 0, unknown = 0 and kicks_unknown = 0.
--
-- SWITCH ONE GUARD ON (13 or 90) only when safe:
--   UPDATE public.admin_config SET value = 'true'::jsonb, updated_at = now()
--   WHERE key = 'issue_4943_wake_enforce:<jobname>'
--     AND (SELECT s.safe_to_enforce FROM public.issue_4943_b7a_wake_shadow(24) s WHERE s.job_key = '<jobname>');
--   (0 rows updated = not safe yet.) Instant off: set the value back to 'false'::jsonb.
-- Job 133 is already hourly: there is nothing to coarsen; its flag proves the kick path.
--
-- Not in B7a: ops_reconcile (100) and issue_2725_competitor_intel_worker (65). Their work is
-- clock-driven (claim expiry after 30 min, Monday sprint rollover, promo 21-day windows, weekly
-- competitor cycles and retry waits), so no source change can stand in for the clock.
--
-- ROLLBACK (as postgres):
--   SET lock_timeout = '5s';
--   SELECT public.issue_4943_b7a_rollback_wake_guards();  -- md5-checked; refuses any mismatch
--   DROP FUNCTION public.ops_wake_mark_on_change() CASCADE;  -- drops its triggers
--   DROP FUNCTION public.ops_wake_kick_on_change() CASCADE;  -- drops its trigger
--   DROP FUNCTION public.issue_4943_b7a_rollback_wake_guards(), public.issue_4943_b7a_wake_shadow(integer),
--     public.issue_4943_b7a_wake_window(timestamptz, timestamptz), public.issue_4943_b7a_wake_housekeeping(),
--     public.issue_4943_b7a_wake_guard(text), public.ops_wake_request(text);
--   DROP TABLE public.ops_wake_shadow_daily, public.ops_wake_guard_runs, public.ops_wake_log,
--     public.ops_wake_mark, public.ops_wake;
--   DELETE FROM public.admin_config WHERE key LIKE 'issue_4943_wake_enforce:%';
--   and restore both registry rows' owner_migration (20280419014276_issue_4276_mv_refresh_slot_comma_minutes.sql,
--   20280406014275_issue_4275_cron_stagger.sql).
-- Production commands before this migration (read 2026-12-22): refresh_admin_place_pool_mv
-- 'SELECT public.cron_refresh_admin_place_pool_mv()' md5 f2775b42fd84b90e29512c4d14942607;
-- crm_reconcile_live 'SELECT public.crm_reconcile_live()' md5 569e5dbd9934562eec2bf89aaa13f20a.

BEGIN;

-- DDL below locks place_pool, events, crm_records ... briefly; never queue behind a long writer.
SET LOCAL lock_timeout = '5s';

DO $precheck$
BEGIN
  IF to_regclass('public.ops_cron_registry') IS NULL THEN
    RAISE EXCEPTION '#4943 B7a: the B1 cron registry (20290309204943) must be applied first';
  END IF;
  IF to_regclass('public.admin_config') IS NULL THEN
    RAISE EXCEPTION '#4943 B7a: public.admin_config (the switches) is missing';
  END IF;
END
$precheck$;

-- ── 1. Tables ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ops_wake (
  job_key         text PRIMARY KEY CHECK (job_key ~ '^[a-z][a-z0-9_]{0,62}$'),
  mode            text NOT NULL CHECK (mode IN ('guard', 'kick')),
  runs_per_hour   integer NOT NULL CHECK (runs_per_hour > 0),
  -- guard mode
  last_started_at timestamptz,
  prior_command   text,
  guarded_at      timestamptz,
  -- kick mode
  kicked_at       timestamptz,
  kick_request_id bigint,
  min_gap         interval CHECK (min_gap IS NULL OR min_gap >= interval '30 seconds'),
  target          text CHECK (target IS NULL OR target ~ '^/functions/v1/[a-z0-9-]+$'),
  body            jsonb,
  timeout_ms      integer CHECK (timeout_ms IS NULL OR timeout_ms BETWEEN 1000 AND 120000),
  installed_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (mode = 'guard' OR (min_gap IS NOT NULL AND target IS NOT NULL AND body IS NOT NULL AND timeout_ms IS NOT NULL))
);

COMMENT ON TABLE public.ops_wake IS
  'Issue #4943 B7a. Jobs that know when a change needs them. mode guard: the cron command is guarded by '
  'issue_4943_b7a_wake_guard (prior_command = rollback). mode kick: a trigger kicks target through pg_net at most once per min_gap; '
  'the schedule is the backstop. Shadow: issue_4943_b7a_wake_shadow().';

CREATE TABLE IF NOT EXISTS public.ops_wake_mark (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_key text NOT NULL REFERENCES public.ops_wake (job_key) ON DELETE CASCADE,
  at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ops_wake_mark_job_idx ON public.ops_wake_mark (job_key);

COMMENT ON TABLE public.ops_wake_mark IS
  'Issue #4943 B7a. One row per transaction that changed a guard job''s source. The guard deletes them (any = wanted).';

CREATE TABLE IF NOT EXISTS public.ops_wake_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_key     text NOT NULL REFERENCES public.ops_wake (job_key) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  kicked      boolean NOT NULL,
  reason      text CHECK (reason IN ('gap', 'locked')),
  request_id  bigint,
  settled_at  timestamptz,
  status_code integer,
  CHECK (kicked = (reason IS NULL))
);
CREATE INDEX IF NOT EXISTS ops_wake_log_job_at_idx ON public.ops_wake_log (job_key, at);

COMMENT ON TABLE public.ops_wake_log IS
  'Issue #4943 B7a. Kick-mode wakes: kicked (request_id; status settled later) or not kicked (reason gap / locked). Kept 8 days.';

CREATE TABLE IF NOT EXISTS public.ops_wake_guard_runs (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_key  text NOT NULL REFERENCES public.ops_wake (job_key) ON DELETE CASCADE,
  at       timestamptz NOT NULL DEFAULT now(),
  marks    integer,
  wanted   boolean,
  enforced boolean NOT NULL,
  ran      boolean NOT NULL,
  reason   text
);
CREATE INDEX IF NOT EXISTS ops_wake_guard_runs_job_at_idx ON public.ops_wake_guard_runs (job_key, at);

COMMENT ON TABLE public.ops_wake_guard_runs IS
  'Issue #4943 B7a. One row per guarded cron run: marks consumed, wanted (null = guard error), switch state, whether the job ran, '
  'reason (guard_error / switch_error). Kept 8 days.';

CREATE TABLE IF NOT EXISTS public.ops_wake_shadow_daily (
  day                  date NOT NULL,
  job_key              text NOT NULL REFERENCES public.ops_wake (job_key) ON DELETE CASCADE,
  expected_runs        integer NOT NULL,
  backstop_runs        integer NOT NULL,
  covered_runs         integer NOT NULL,
  said_not_wanted      integer NOT NULL,
  did_work_runs        integer NOT NULL,
  misses               integer NOT NULL,
  unknown              integer NOT NULL,
  wakes                integer NOT NULL,
  kicks                integer NOT NULL,
  kicks_skipped_gap    integer NOT NULL,
  kicks_skipped_locked integer NOT NULL,
  kicks_unknown        integer NOT NULL,
  taken_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, job_key)
);

COMMENT ON TABLE public.ops_wake_shadow_daily IS
  'Issue #4943 B7a. One row per job per UTC day (yesterday), taken by the guard housekeeping. safe_to_enforce reads the last 7.';

DO $privs$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ops_wake', 'ops_wake_mark', 'ops_wake_log', 'ops_wake_guard_runs', 'ops_wake_shadow_daily'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO service_role', t);
  END LOOP;
  REVOKE ALL ON SEQUENCE public.ops_wake_mark_id_seq, public.ops_wake_log_id_seq, public.ops_wake_guard_runs_id_seq
    FROM PUBLIC, anon, authenticated, service_role;
END
$privs$;

INSERT INTO public.ops_wake (job_key, mode, runs_per_hour, min_gap, target, body, timeout_ms) VALUES
  ('refresh_admin_place_pool_mv', 'guard', 2, NULL, NULL, NULL, NULL),
  ('crm_reconcile_live', 'guard', 6, NULL, NULL, NULL, NULL),
  -- Same function, body and timeout as the cron command of job issue_4238_ad_list_audience_removals_hourly.
  ('issue_4238_ad_list_audience_removals_hourly', 'kick', 1, interval '2 minutes', '/functions/v1/admin-ad-audiences',
     '{"action":"removals"}'::jsonb, 55000)
ON CONFLICT (job_key) DO UPDATE
  SET mode = EXCLUDED.mode, runs_per_hour = EXCLUDED.runs_per_hour, min_gap = EXCLUDED.min_gap,
      target = EXCLUDED.target, body = EXCLUDED.body, timeout_ms = EXCLUDED.timeout_ms;

-- ── 2. Kick (job 133) ───────────────────────────────────────────────────────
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
  SELECT * INTO w FROM public.ops_wake WHERE job_key = p_job_key AND mode = 'kick' FOR UPDATE SKIP LOCKED;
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

COMMENT ON FUNCTION public.ops_wake_request(text) IS
  'Issue #4943 B7a. Kick-mode wake: queues one pg_net kick at most once per ops_wake.min_gap; logs a wake it does not kick '
  '(gap / locked). lock_timeout 50ms, SKIP LOCKED. Called only by ops_wake_kick_on_change.';

-- ── 3. Trigger functions ────────────────────────────────────────────────────
-- TG_ARGV = job keys. The WHEN of every trigger already skips a job marked in this transaction;
-- the flag is set here before the exception block, so a failing wake is tried once per transaction.
CREATE OR REPLACE FUNCTION public.ops_wake_mark_on_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
-- A source write never waits behind a lock on ops_wake_mark: after 50 ms the mark is a WARNING.
SET lock_timeout = '50ms'
AS $function$
DECLARE
  i integer;
  v_flag text;
BEGIN
  FOR i IN 0 .. TG_NARGS - 1 LOOP
    v_flag := 'issue_4943.wake_' || TG_ARGV[i];
    CONTINUE WHEN pg_catalog.current_setting(v_flag, true) = '1';
    PERFORM pg_catalog.set_config(v_flag, '1', true);
    BEGIN
      INSERT INTO public.ops_wake_mark (job_key) VALUES (TG_ARGV[i]);
    EXCEPTION WHEN OTHERS THEN
      -- Never fail the source write: the job still runs on its clock while the switch is off,
      -- and a lost mark is a miss the shadow counts.
      RAISE WARNING 'ops_wake: % mark from %.% failed (%): %', TG_ARGV[i], TG_TABLE_SCHEMA, TG_TABLE_NAME, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_mark_on_change() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ops_wake_kick_on_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  i integer;
  v_flag text;
BEGIN
  FOR i IN 0 .. TG_NARGS - 1 LOOP
    v_flag := 'issue_4943.wake_' || TG_ARGV[i];
    CONTINUE WHEN pg_catalog.current_setting(v_flag, true) = '1';
    PERFORM pg_catalog.set_config(v_flag, '1', true);
    BEGIN
      PERFORM public.ops_wake_request(TG_ARGV[i]);
    EXCEPTION WHEN OTHERS THEN
      -- Never fail the source write: the hourly backstop still runs the job.
      RAISE WARNING 'ops_wake: % wake from %.% failed (%): %', TG_ARGV[i], TG_TABLE_SCHEMA, TG_TABLE_NAME, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_kick_on_change() FROM PUBLIC, anon, authenticated, service_role;

-- ── 4. Triggers ─────────────────────────────────────────────────────────────
-- refresh_admin_place_pool_mv
DROP TRIGGER IF EXISTS ops_wake_mv_place_pool ON public.place_pool;
CREATE TRIGGER ops_wake_mv_place_pool
  AFTER INSERT OR UPDATE OR DELETE ON public.place_pool
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_refresh_admin_place_pool_mv', true) IS DISTINCT FROM '1')
  EXECUTE FUNCTION public.ops_wake_mark_on_change('refresh_admin_place_pool_mv');

DROP TRIGGER IF EXISTS ops_wake_mv_seeding_cities ON public.seeding_cities;
CREATE TRIGGER ops_wake_mv_seeding_cities
  AFTER INSERT OR UPDATE OR DELETE ON public.seeding_cities
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_refresh_admin_place_pool_mv', true) IS DISTINCT FROM '1')
  EXECUTE FUNCTION public.ops_wake_mark_on_change('refresh_admin_place_pool_mv');

-- crm_reconcile_live
DROP TRIGGER IF EXISTS ops_wake_crm_events_ins ON public.events;
CREATE TRIGGER ops_wake_crm_events_ins
  AFTER INSERT ON public.events
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.brand_id IS NOT NULL AND NEW.deleted_at IS NULL
        AND NEW.status IN ('scheduled', 'live') AND NEW.visibility IN ('public', 'discover'))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_events_upd ON public.events;
CREATE TRIGGER ops_wake_crm_events_upd
  AFTER UPDATE OF status, visibility, deleted_at, brand_id ON public.events
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.brand_id IS NOT NULL AND NEW.deleted_at IS NULL
        AND NEW.status IN ('scheduled', 'live') AND NEW.visibility IN ('public', 'discover')
        AND NOT COALESCE(OLD.deleted_at IS NULL AND OLD.status IN ('scheduled', 'live')
                         AND OLD.visibility IN ('public', 'discover')
                         AND OLD.brand_id IS NOT DISTINCT FROM NEW.brand_id, false))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_brands ON public.brands;
CREATE TRIGGER ops_wake_crm_brands
  AFTER UPDATE OF claim_status, deleted_at ON public.brands
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.deleted_at IS NULL
        AND (OLD.deleted_at IS NOT NULL OR NEW.claim_status IS DISTINCT FROM OLD.claim_status))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_venue_listings ON public.venue_listings;
CREATE TRIGGER ops_wake_crm_venue_listings
  AFTER INSERT OR UPDATE OF claim_status, brand_id, venue_category ON public.venue_listings
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.claim_status = 'verified' AND NEW.brand_id IS NOT NULL)
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_stay_settings ON public.stay_settings;
CREATE TRIGGER ops_wake_crm_stay_settings
  AFTER INSERT OR UPDATE OF booking_state ON public.stay_settings
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.booking_state = 'active')
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_stay_offerings ON public.stay_offerings;
CREATE TRIGGER ops_wake_crm_stay_offerings
  AFTER INSERT OR UPDATE OF status ON public.stay_offerings
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.status = 'live')
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_stay_price_versions ON public.stay_price_versions;
CREATE TRIGGER ops_wake_crm_stay_price_versions
  AFTER INSERT ON public.stay_price_versions
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.effective_to IS NULL)
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_stay_policy_versions ON public.stay_policy_versions;
CREATE TRIGGER ops_wake_crm_stay_policy_versions
  AFTER INSERT ON public.stay_policy_versions
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.effective_to IS NULL)
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_records_ins ON public.crm_records;
CREATE TRIGGER ops_wake_crm_records_ins
  AFTER INSERT ON public.crm_records
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.pipeline = 'hosts' AND NEW.brand_id IS NOT NULL AND NEW.deleted_at IS NULL AND NEW.archived_at IS NULL
        AND NEW.stage NOT IN ('live', 'lost', 'first_sale', 'selling'))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_records_upd ON public.crm_records;
CREATE TRIGGER ops_wake_crm_records_upd
  AFTER UPDATE OF brand_id, stage, pipeline, deleted_at, archived_at ON public.crm_records
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.pipeline = 'hosts' AND NEW.brand_id IS NOT NULL AND NEW.deleted_at IS NULL AND NEW.archived_at IS NULL
        AND NEW.stage NOT IN ('live', 'lost', 'first_sale', 'selling')
        AND NOT COALESCE(OLD.pipeline = 'hosts' AND OLD.deleted_at IS NULL AND OLD.archived_at IS NULL
                         AND OLD.stage NOT IN ('live', 'lost', 'first_sale', 'selling')
                         AND OLD.brand_id IS NOT DISTINCT FROM NEW.brand_id, false))
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

DROP TRIGGER IF EXISTS ops_wake_crm_record_links ON public.crm_record_links;
CREATE TRIGGER ops_wake_crm_record_links
  AFTER INSERT OR UPDATE OF brand_id, kind, removed_at ON public.crm_record_links
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_crm_reconcile_live', true) IS DISTINCT FROM '1'
        AND NEW.kind = 'brand' AND NEW.removed_at IS NULL AND NEW.brand_id IS NOT NULL)
  EXECUTE FUNCTION public.ops_wake_mark_on_change('crm_reconcile_live');

-- issue_4238_ad_list_audience_removals_hourly
DROP TRIGGER IF EXISTS ops_wake_audience_dirty ON public.ad_list_audiences;
CREATE TRIGGER ops_wake_audience_dirty
  AFTER UPDATE OF members_refreshed_at ON public.ad_list_audiences
  FOR EACH ROW
  WHEN (current_setting('issue_4943.wake_issue_4238_ad_list_audience_removals_hourly', true) IS DISTINCT FROM '1'
        AND OLD.members_refreshed_at IS NOT NULL AND NEW.members_refreshed_at IS NULL AND NEW.status = 'active')
  EXECUTE FUNCTION public.ops_wake_kick_on_change('issue_4238_ad_list_audience_removals_hourly');

-- ── 5. Shadow window, snapshot and housekeeping ─────────────────────────────
-- plpgsql (not sql) so the body is not validated at CREATE time on stacks missing a read table.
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

REVOKE ALL ON FUNCTION public.issue_4943_b7a_wake_window(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.issue_4943_b7a_wake_shadow(p_window_hours integer DEFAULT 24)
RETURNS TABLE (
  job_key              text,
  mode                 text,
  enforced_now         boolean,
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
  kicks_unknown        integer,
  days_measured        integer,
  safe_to_enforce      boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
#variable_conflict use_column
DECLARE
  v_yesterday date := (now() AT TIME ZONE 'UTC')::date - 1;
BEGIN
  RETURN QUERY
  WITH live AS (
    -- clock_timestamp(): wakes are stamped with the clock, and may be later than this transaction's start.
    SELECT * FROM public.issue_4943_b7a_wake_window(clock_timestamp() - make_interval(hours => GREATEST(p_window_hours, 1)), clock_timestamp())
  ),
  week AS (
    SELECT d.job_key, count(*)::integer AS days,
           sum(d.expected_runs) AS expected, sum(d.covered_runs) AS covered, sum(d.misses) AS misses,
           sum(d.unknown) AS unknown, sum(d.kicks_unknown) AS kicks_unknown
    FROM public.ops_wake_shadow_daily d
    WHERE d.day > v_yesterday - 7 AND d.day <= v_yesterday
    GROUP BY d.job_key
  )
  SELECT l.job_key, w.mode,
         coalesce((SELECT c.value = 'true'::jsonb FROM public.admin_config c
                   WHERE c.key = 'issue_4943_wake_enforce:' || l.job_key), false),
         l.expected_runs, l.backstop_runs, l.covered_runs, l.said_not_wanted, l.did_work_runs, l.misses, l.unknown,
         l.wakes, l.kicks, l.kicks_skipped_gap, l.kicks_skipped_locked, l.kicks_unknown,
         coalesce(k.days, 0),
         coalesce(k.days = 7 AND k.expected > 0 AND k.covered >= 0.9 * k.expected
                  AND k.misses = 0 AND k.unknown = 0 AND k.kicks_unknown = 0, false)
  FROM live l
  JOIN public.ops_wake w ON w.job_key = l.job_key
  LEFT JOIN week k ON k.job_key = l.job_key
  ORDER BY l.job_key;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7a_wake_shadow(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_b7a_wake_shadow(integer) TO service_role;

COMMENT ON FUNCTION public.issue_4943_b7a_wake_shadow(integer) IS
  'Issue #4943 B7a shadow. Live window per job (expected and backstop runs, coverage, not-wanted verdicts, runs that did work, '
  'misses, unknowns, wakes, kicks and kicks skipped by the gap or a lock) plus safe_to_enforce from the last 7 daily snapshots '
  '(all 7 days present, covered >= 90 % of expected, 0 misses, 0 unknown).';

-- Settles kick statuses, prunes, and takes yesterday's snapshot once. Called by the guard.
CREATE OR REPLACE FUNCTION public.issue_4943_b7a_wake_housekeeping()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '100ms'
AS $function$
DECLARE
  v_yesterday date := (now() AT TIME ZONE 'UTC')::date - 1;
  v_from timestamptz := (v_yesterday::timestamp AT TIME ZONE 'UTC');
BEGIN
  UPDATE public.ops_wake_log l
  SET settled_at = now(), status_code = h.status_code
  FROM net._http_response h
  WHERE l.kicked AND l.settled_at IS NULL AND h.id = l.request_id;
  -- No response row after 7 hours (pg_net keeps 6): the outcome is unknown.
  UPDATE public.ops_wake_log l SET settled_at = now()
  WHERE l.kicked AND l.settled_at IS NULL AND l.at < now() - interval '7 hours';

  -- Marks of a job with no active cron row would pile up forever (nothing consumes them).
  DELETE FROM public.ops_wake_mark m
  WHERE NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = m.job_key AND j.active);

  DELETE FROM public.ops_wake_log WHERE at < now() - interval '8 days';
  DELETE FROM public.ops_wake_guard_runs WHERE at < now() - interval '8 days';
  DELETE FROM public.ops_wake_shadow_daily WHERE day < v_yesterday - 30;

  IF NOT EXISTS (SELECT 1 FROM public.ops_wake_shadow_daily d WHERE d.day = v_yesterday) THEN
    INSERT INTO public.ops_wake_shadow_daily (day, job_key, expected_runs, backstop_runs, covered_runs, said_not_wanted,
      did_work_runs, misses, unknown, wakes, kicks, kicks_skipped_gap, kicks_skipped_locked, kicks_unknown)
    SELECT v_yesterday, x.job_key, x.expected_runs, x.backstop_runs, x.covered_runs, x.said_not_wanted, x.did_work_runs,
           x.misses, x.unknown, x.wakes, x.kicks, x.kicks_skipped_gap, x.kicks_skipped_locked, x.kicks_unknown
    FROM public.issue_4943_b7a_wake_window(v_from, v_from + interval '1 day') x
    -- Only days the triggers covered whole.
    JOIN public.ops_wake w ON w.job_key = x.job_key AND w.installed_at <= v_from
    ON CONFLICT (day, job_key) DO NOTHING;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7a_wake_housekeeping() FROM PUBLIC, anon, authenticated, service_role;

-- ── 6. The guard the job command calls ──────────────────────────────────────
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

REVOKE ALL ON FUNCTION public.issue_4943_b7a_wake_guard(text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.issue_4943_b7a_wake_guard(text) IS
  'Issue #4943 B7a. Called in the WHERE clause of a guarded cron job. Consumes the job''s marks, records the verdict and '
  'last_started_at, and returns true (run) when a mark was found or the switch (admin_config issue_4943_wake_enforce:<job>) '
  'is not jsonb true. Any error = true.';

-- ── 7. Switches (off = shadow) ──────────────────────────────────────────────
INSERT INTO public.admin_config (key, value, updated_at) VALUES
  ('issue_4943_wake_enforce:refresh_admin_place_pool_mv', 'false'::jsonb, now()),
  ('issue_4943_wake_enforce:crm_reconcile_live', 'false'::jsonb, now())
ON CONFLICT (key) DO NOTHING;

-- ── 8. Guard the two commands (exact prior statement + WHERE guard) ─────────
DO $guard$
DECLARE
  v_job      record;
  v_expected text;
  v_body     text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE '#4943 B7a: pg_cron unavailable; no job guarded';
    RETURN;
  END IF;
  FOR v_job IN
    SELECT w.job_key, j.jobid, j.command
    FROM public.ops_wake w LEFT JOIN cron.job j ON j.jobname = w.job_key
    WHERE w.mode = 'guard'
    ORDER BY w.job_key
  LOOP
    v_expected := CASE v_job.job_key
                    WHEN 'refresh_admin_place_pool_mv' THEN 'SELECT public.cron_refresh_admin_place_pool_mv()'
                    WHEN 'crm_reconcile_live' THEN 'SELECT public.crm_reconcile_live()'
                  END;
    IF v_job.jobid IS NULL THEN
      -- refresh_admin_place_pool_mv is Vault-gated on a bare stack (production has it).
      RAISE NOTICE '#4943 B7a: % not scheduled here; nothing to guard', v_job.job_key;
      CONTINUE;
    END IF;
    IF strpos(v_job.command, 'issue_4943_b7a_wake_guard(') > 0 THEN
      CONTINUE;  -- already guarded (re-apply)
    END IF;
    v_body := regexp_replace(regexp_replace(v_job.command, '[[:space:];]+$', ''), '^[[:space:]]+', '');
    IF v_body IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION '#4943 B7a: % command is not % (found %); not guarded', v_job.job_key, v_expected, v_job.command;
    END IF;
    UPDATE public.ops_wake
    SET prior_command = coalesce(prior_command, v_job.command), guarded_at = now()
    WHERE job_key = v_job.job_key;
    PERFORM cron.alter_job(job_id := v_job.jobid,
      command := v_body || ' WHERE public.issue_4943_b7a_wake_guard(' || quote_literal(v_job.job_key) || ')');
  END LOOP;
END
$guard$;

-- ── 9. Rollback, refusing an unexpected prior command ───────────────────────
CREATE OR REPLACE FUNCTION public.issue_4943_b7a_rollback_wake_guards()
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
  -- Check every row first: a single mismatch restores nothing.
  FOR v_row IN
    SELECT w.job_key, w.prior_command,
           CASE w.job_key
             WHEN 'refresh_admin_place_pool_mv' THEN 'f2775b42fd84b90e29512c4d14942607'
             WHEN 'crm_reconcile_live' THEN '569e5dbd9934562eec2bf89aaa13f20a'
           END AS expected_md5
    FROM public.ops_wake w
    WHERE w.mode = 'guard' AND w.prior_command IS NOT NULL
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
  LOOP
    PERFORM cron.alter_job(job_id := v_row.jobid, command := v_row.prior_command);
    v_restored := v_restored + 1;
  END LOOP;
  RETURN v_restored;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b7a_rollback_wake_guards() FROM PUBLIC, anon, authenticated, service_role;

-- ── 10. Registry: the two guarded commands now live here ────────────────────
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
  ('crm_reconcile_live', '6,16,26,36,46,56 * * * *', true, 'B', false, '20290314114943_issue_4943_b7a_wake_ops.sql', 'live'),
  ('refresh_admin_place_pool_mv', '3,33 * * * *', true, 'B', false, '20290314114943_issue_4943_b7a_wake_ops.sql', 'live')
ON CONFLICT (jobname) DO UPDATE
  SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
      money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;

COMMIT;
