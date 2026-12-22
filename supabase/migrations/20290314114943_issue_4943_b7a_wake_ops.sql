-- #4943 step B slice B7a: ops/admin jobs wake on a change instead of only on a clock (SHADOW).
--
-- WHY
-- Three ops/admin jobs run on a clock whether or not anything changed:
--   * refresh_admin_place_pool_mv (prod job 13, '3,33 * * * *'): refreshes the Admin place
--     pool view, about 4.5 s a run, 48 runs a day. place_pool and seeding_cities had zero
--     writes in the 22 h read on 2026-12-22.
--   * crm_reconcile_live (prod job 90, every 10 min): moves a host card to Live once its
--     brand has a public listing. 144 runs a day for 0 to 5 promotions a day.
--   * issue_4238_ad_list_audience_removals_hourly (prod job 133, '17 * * * *'): pushes ad
--     list removals after an opt-out marked the audiences dirty. A removal waits up to an hour.
--
-- WHAT
-- 1. public.ops_wake: one row per job (job_key = the cron jobname), with wanted_at (last
--    change that needs the job), kicked_at (last kick), min_gap (kicks per job are at least
--    this far apart), and the HTTP target the kick calls. Decision D-10: a small table, not
--    pgmq.
-- 2. public.ops_wake_log: one row per kick, and one per FIRST change that arrived inside the
--    gap after a kick (a "deferred" wake). Kept 8 days (purged on the kick path, no job).
-- 3. public.ops_wake_request(job_key): locks the job's row with SKIP LOCKED (a concurrent
--    writer never waits; the one holding the row records the wake), sets wanted_at, and
--    when the gap since the last kick has passed queues ONE pg_net request to the target
--    (Vault supabase_url + service_role_key, as the cron commands do).
-- 4. Triggers. Every trigger is AFTER ... FOR EACH ROW with a WHEN on the row's own columns
--    (cannot fail), and calls a SECURITY DEFINER function that:
--      * returns at once when this transaction already woke the job (a txn-local setting:
--        a 10,000-row statement makes one wake, and no subtransaction per row);
--      * does everything else inside BEGIN ... EXCEPTION WHEN OTHERS -> WARNING, so a wake
--        error never fails the source write (pattern of B9's whatsapp_ringing trigger).
--    refresh_admin_place_pool_mv <- place_pool, seeding_cities (insert, update, delete).
--      min_gap 30 minutes: a pipeline burst never refreshes more often than today's clock.
--    crm_reconcile_live <- events (becomes listed: not deleted, scheduled/live,
--      public/discover), brands (verified or undeleted), venue_listings (verified), stay
--      settings/offerings/price/policy (made active/live/current), crm_records (eligible host
--      gets a brand or becomes eligible), crm_record_links (brand link added). Inside the
--      wrapped block the wake fires only when crm_brand_is_live(brand) is true AND a host card
--      is waiting for that brand, so a kick means a promotion. min_gap 30 s.
--    issue_4238_ad_list_audience_removals_hourly <- ad_list_audiences when
--      members_refreshed_at goes from a value to NULL (the #4238 dirty mark) on an active
--      audience. min_gap 2 minutes (a removals pass may take its 40 s budget; two never overlap).
-- 5. public.ops_wake_run(job_key): the PostgREST RPC a kick calls for the two SQL jobs. It
--    marks the job as already woken in its own transaction (its own writes never re-kick it)
--    and runs the job's existing function unchanged. service_role only.
-- 6. public.issue_4943_ops_wake_shadow(window_hours): per backstop run of each job, whether it
--    found work and whether any wake arrived since the previous backstop run.
--      miss = the backstop found work and no wake was logged since the previous run (the
--             trigger missed it). Coarsen only at 0 misses over 7 days.
--      late = the backstop found work although a wake was logged (a deferred wake inside the
--             gap, or a kick that failed). Not computed for the MV (its evidence is "source
--             changed", which a kick has normally already handled).
--    Work evidence (all durable, no command change):
--      MV: place_pool / seeding_cities rows created or updated since the previous run.
--      crm: crm_activity rows written by the system promotion inside the backstop run.
--      removals: ad_list_audience_sync_runs kind 'removals' with refreshes or removals,
--                started within 2 minutes of the backstop run and not after a kick.
--    Bounded by cron.job_run_details retention (3 days): read with p_window_hours <= 72 on
--    day 3 and day 7.
--
-- SHADOW: no cron job is scheduled, unscheduled, rescheduled or changed here; the registry
-- is untouched (issue_4943_cron_registry_drift() stays 0). Coarsening is a later, separate
-- migration (SQL on #4943).
--
-- Jobs left out of B7a: ops_reconcile (100) and issue_2725_competitor_intel_worker (65).
-- Their work is clock-driven (claim expiry after 30 min, Monday sprint rollover, promo
-- 21-day windows, weekly competitor cycles and retry waits), so no source-table trigger can
-- stand in for the clock and a backstop would always find work.
--
-- Rollback (as postgres on production):
--   DROP FUNCTION public.ops_wake_on_change() CASCADE;      -- drops its triggers
--   DROP FUNCTION public.ops_wake_crm_on_change() CASCADE;  -- drops its triggers
--   DROP FUNCTION public.issue_4943_ops_wake_shadow(integer), public.ops_wake_run(text),
--     public.ops_wake_request(text), public.ops_wake_crm_should_wake(uuid, uuid);
--   DROP TABLE public.ops_wake_log, public.ops_wake;
--   NOTIFY pgrst, 'reload schema';
-- Nothing else depends on them; the cron jobs keep running as before.

BEGIN;

-- ── 1. Tables ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ops_wake (
  job_key         text PRIMARY KEY CHECK (job_key ~ '^[a-z][a-z0-9_]{0,62}$'),
  wanted_at       timestamptz,
  kicked_at       timestamptz,
  kick_request_id bigint,
  min_gap         interval NOT NULL DEFAULT interval '30 seconds' CHECK (min_gap >= interval '30 seconds'),
  target          text NOT NULL CHECK (target ~ '^/(functions/v1|rest/v1/rpc)/[a-z0-9_-]+$'),
  body            jsonb NOT NULL DEFAULT '{}'::jsonb,
  timeout_ms      integer NOT NULL DEFAULT 55000 CHECK (timeout_ms BETWEEN 1000 AND 120000),
  enabled         boolean NOT NULL DEFAULT true,
  wakes           bigint NOT NULL DEFAULT 0,
  kicks           bigint NOT NULL DEFAULT 0,
  installed_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.ops_wake IS
  'Issue #4943 B7a. One row per job woken by a change (job_key = cron jobname). A trigger sets wanted_at and kicks '
  'target through pg_net at most once per min_gap. The cron schedule is the backstop. Shadow: issue_4943_ops_wake_shadow().';

ALTER TABLE public.ops_wake ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ops_wake FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ops_wake TO service_role;

CREATE TABLE IF NOT EXISTS public.ops_wake_log (
  id         bigserial PRIMARY KEY,
  job_key    text NOT NULL REFERENCES public.ops_wake (job_key) ON DELETE CASCADE,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  kicked     boolean NOT NULL,
  request_id bigint
);
CREATE INDEX IF NOT EXISTS ops_wake_log_job_at_idx ON public.ops_wake_log (job_key, at);

COMMENT ON TABLE public.ops_wake_log IS
  'Issue #4943 B7a. One row per kick (kicked, request_id) and per first deferred wake after a kick. Kept 8 days.';

ALTER TABLE public.ops_wake_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ops_wake_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ops_wake_log TO service_role;
REVOKE ALL ON SEQUENCE public.ops_wake_log_id_seq FROM PUBLIC, anon, authenticated;

INSERT INTO public.ops_wake (job_key, target, body, min_gap, timeout_ms) VALUES
  ('refresh_admin_place_pool_mv', '/rest/v1/rpc/ops_wake_run',
     '{"p_job_key":"refresh_admin_place_pool_mv"}'::jsonb, interval '30 minutes', 60000),
  ('crm_reconcile_live', '/rest/v1/rpc/ops_wake_run',
     '{"p_job_key":"crm_reconcile_live"}'::jsonb, interval '30 seconds', 30000),
  -- Same function, body and timeout as the cron command of job issue_4238_ad_list_audience_removals_hourly.
  ('issue_4238_ad_list_audience_removals_hourly', '/functions/v1/admin-ad-audiences',
     '{"action":"removals"}'::jsonb, interval '2 minutes', 55000)
ON CONFLICT (job_key) DO UPDATE
  SET target = EXCLUDED.target, body = EXCLUDED.body, min_gap = EXCLUDED.min_gap, timeout_ms = EXCLUDED.timeout_ms;

-- ── 2. Wake and kick ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ops_wake_request(p_job_key text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  w      public.ops_wake;
  v_now  timestamptz := clock_timestamp();
  v_url  text;
  v_key  text;
  v_req  bigint;
BEGIN
  -- SKIP LOCKED: a writer never waits on another writer; the one holding the row records the wake.
  SELECT * INTO w FROM public.ops_wake WHERE job_key = p_job_key FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR NOT w.enabled THEN
    RETURN NULL;
  END IF;

  IF w.kicked_at IS NOT NULL AND w.kicked_at > v_now - w.min_gap THEN
    -- Inside the gap: record that work is wanted (the first such wake after a kick is logged).
    IF w.wanted_at IS NULL OR w.wanted_at <= w.kicked_at THEN
      INSERT INTO public.ops_wake_log (job_key, at, kicked) VALUES (p_job_key, v_now, false);
    END IF;
    UPDATE public.ops_wake SET wanted_at = v_now, wakes = wakes + 1 WHERE job_key = p_job_key;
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
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_key,
      'apikey', v_key),
    timeout_milliseconds := w.timeout_ms);

  UPDATE public.ops_wake
     SET wanted_at = v_now, kicked_at = v_now, kick_request_id = v_req, wakes = wakes + 1, kicks = kicks + 1
   WHERE job_key = p_job_key;
  INSERT INTO public.ops_wake_log (job_key, at, kicked, request_id) VALUES (p_job_key, v_now, true, v_req);
  DELETE FROM public.ops_wake_log l
   WHERE l.id IN (SELECT o.id FROM public.ops_wake_log o
                   WHERE o.job_key = p_job_key AND o.at < v_now - interval '8 days'
                   ORDER BY o.at LIMIT 500);
  RETURN v_req;
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_request(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ops_wake_request(text) TO service_role;

COMMENT ON FUNCTION public.ops_wake_request(text) IS
  'Issue #4943 B7a. Records a wake for the job and, at most once per ops_wake.min_gap, queues one pg_net kick to its target. '
  'Called by the B7a triggers inside an exception block.';

-- Generic trigger: TG_ARGV = job keys. Used where the WHEN clause alone decides.
CREATE OR REPLACE FUNCTION public.ops_wake_on_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  i integer;
  v_seen text;
BEGIN
  FOR i IN 0 .. TG_NARGS - 1 LOOP
    v_seen := 'mingla.ops_wake_seen_' || TG_ARGV[i];
    -- One wake per job per transaction; set outside the exception block so a failing wake
    -- is not retried (and does not open a subtransaction) for every row of a bulk write.
    CONTINUE WHEN current_setting(v_seen, true) = '1';
    PERFORM set_config(v_seen, '1', true);
    BEGIN
      PERFORM public.ops_wake_request(TG_ARGV[i]);
    EXCEPTION WHEN OTHERS THEN
      -- Never fail the source write: the cron backstop still runs the job.
      RAISE WARNING 'ops_wake: % wake from %.% failed (%): %', TG_ARGV[i], TG_TABLE_SCHEMA, TG_TABLE_NAME, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_on_change() FROM PUBLIC, anon, authenticated;

-- crm_reconcile_live: wake only when a promotion will follow (the brand is live and a host
-- card is waiting for it). p_record_id narrows to one card (crm_records / crm_record_links).
CREATE OR REPLACE FUNCTION public.ops_wake_crm_should_wake(p_brand_id uuid, p_record_id uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  -- plpgsql, not sql: the body is not validated at CREATE time, so the filtered CI replays
  -- (which skip #1931 and some #4847 bodies) can apply this migration.
  RETURN p_brand_id IS NOT NULL
     AND (
       EXISTS (SELECT 1 FROM public.crm_records x
                WHERE x.brand_id = p_brand_id AND x.pipeline = 'hosts'
                  AND x.deleted_at IS NULL AND x.archived_at IS NULL
                  AND x.stage NOT IN ('live', 'lost', 'first_sale', 'selling')
                  AND (p_record_id IS NULL OR x.id = p_record_id))
       OR EXISTS (SELECT 1 FROM public.crm_record_links l JOIN public.crm_records x ON x.id = l.record_id
                   WHERE l.brand_id = p_brand_id AND l.kind = 'brand' AND l.removed_at IS NULL
                     AND x.pipeline = 'hosts' AND x.deleted_at IS NULL AND x.archived_at IS NULL
                     AND x.stage NOT IN ('live', 'lost', 'first_sale', 'selling')
                     AND (p_record_id IS NULL OR x.id = p_record_id)))
     AND public.crm_brand_is_live(p_brand_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_crm_should_wake(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ops_wake_crm_on_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  c_seen constant text := 'mingla.ops_wake_seen_crm_reconcile_live';
  v_wake boolean := false;
BEGIN
  IF current_setting(c_seen, true) = '1' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF TG_TABLE_NAME = 'crm_records' THEN
      v_wake := public.crm_brand_is_live(NEW.brand_id)
             OR EXISTS (SELECT 1 FROM public.crm_record_links l
                         WHERE l.record_id = NEW.id AND l.kind = 'brand' AND l.removed_at IS NULL
                           AND public.crm_brand_is_live(l.brand_id));
    ELSIF TG_TABLE_NAME = 'crm_record_links' THEN
      v_wake := public.ops_wake_crm_should_wake(NEW.brand_id, NEW.record_id);
    ELSIF TG_TABLE_NAME = 'brands' THEN
      v_wake := public.ops_wake_crm_should_wake(NEW.id);
    ELSE  -- events, venue_listings, stay_* : the row carries brand_id
      v_wake := public.ops_wake_crm_should_wake(NEW.brand_id);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ops_wake: crm_reconcile_live wake check from %.% failed (%): %', TG_TABLE_SCHEMA, TG_TABLE_NAME, SQLSTATE, SQLERRM;
    RETURN NULL;
  END;
  IF NOT COALESCE(v_wake, false) THEN
    RETURN NULL;
  END IF;
  -- Marked outside the exception block, so a failing kick is tried once per transaction.
  PERFORM set_config(c_seen, '1', true);
  BEGIN
    PERFORM public.ops_wake_request('crm_reconcile_live');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ops_wake: crm_reconcile_live wake from %.% failed (%): %', TG_TABLE_SCHEMA, TG_TABLE_NAME, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_crm_on_change() FROM PUBLIC, anon, authenticated;

-- ── 3. Triggers ─────────────────────────────────────────────────────────────
-- refresh_admin_place_pool_mv. The WHEN skips the function call entirely for every row after
-- the first in a transaction (place_pool is the largest table here).
DROP TRIGGER IF EXISTS ops_wake_mv_place_pool ON public.place_pool;
CREATE TRIGGER ops_wake_mv_place_pool
  AFTER INSERT OR UPDATE OR DELETE ON public.place_pool
  FOR EACH ROW
  WHEN (current_setting('mingla.ops_wake_seen_refresh_admin_place_pool_mv', true) IS DISTINCT FROM '1')
  EXECUTE FUNCTION public.ops_wake_on_change('refresh_admin_place_pool_mv');

DROP TRIGGER IF EXISTS ops_wake_mv_seeding_cities ON public.seeding_cities;
CREATE TRIGGER ops_wake_mv_seeding_cities
  AFTER INSERT OR UPDATE OR DELETE ON public.seeding_cities
  FOR EACH ROW
  WHEN (current_setting('mingla.ops_wake_seen_refresh_admin_place_pool_mv', true) IS DISTINCT FROM '1')
  EXECUTE FUNCTION public.ops_wake_on_change('refresh_admin_place_pool_mv');

-- crm_reconcile_live.
DROP TRIGGER IF EXISTS ops_wake_crm_events_ins ON public.events;
CREATE TRIGGER ops_wake_crm_events_ins
  AFTER INSERT ON public.events
  FOR EACH ROW
  WHEN (NEW.brand_id IS NOT NULL AND NEW.deleted_at IS NULL
        AND NEW.status IN ('scheduled', 'live') AND NEW.visibility IN ('public', 'discover'))
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_events_upd ON public.events;
CREATE TRIGGER ops_wake_crm_events_upd
  AFTER UPDATE OF status, visibility, deleted_at, brand_id ON public.events
  FOR EACH ROW
  WHEN (NEW.brand_id IS NOT NULL AND NEW.deleted_at IS NULL
        AND NEW.status IN ('scheduled', 'live') AND NEW.visibility IN ('public', 'discover')
        AND NOT COALESCE(OLD.deleted_at IS NULL AND OLD.status IN ('scheduled', 'live')
                         AND OLD.visibility IN ('public', 'discover')
                         AND OLD.brand_id IS NOT DISTINCT FROM NEW.brand_id, false))
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_brands ON public.brands;
CREATE TRIGGER ops_wake_crm_brands
  AFTER UPDATE OF claim_status, deleted_at ON public.brands
  FOR EACH ROW
  WHEN (NEW.deleted_at IS NULL
        AND (OLD.deleted_at IS NOT NULL OR NEW.claim_status IS DISTINCT FROM OLD.claim_status))
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_venue_listings ON public.venue_listings;
CREATE TRIGGER ops_wake_crm_venue_listings
  AFTER INSERT OR UPDATE OF claim_status, brand_id, venue_category ON public.venue_listings
  FOR EACH ROW
  WHEN (NEW.claim_status = 'verified' AND NEW.brand_id IS NOT NULL)
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_stay_settings ON public.stay_settings;
CREATE TRIGGER ops_wake_crm_stay_settings
  AFTER INSERT OR UPDATE OF booking_state ON public.stay_settings
  FOR EACH ROW
  WHEN (NEW.booking_state = 'active')
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_stay_offerings ON public.stay_offerings;
CREATE TRIGGER ops_wake_crm_stay_offerings
  AFTER INSERT OR UPDATE OF status ON public.stay_offerings
  FOR EACH ROW
  WHEN (NEW.status = 'live')
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_stay_price_versions ON public.stay_price_versions;
CREATE TRIGGER ops_wake_crm_stay_price_versions
  AFTER INSERT ON public.stay_price_versions
  FOR EACH ROW
  WHEN (NEW.effective_to IS NULL)
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_stay_policy_versions ON public.stay_policy_versions;
CREATE TRIGGER ops_wake_crm_stay_policy_versions
  AFTER INSERT ON public.stay_policy_versions
  FOR EACH ROW
  WHEN (NEW.effective_to IS NULL)
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_records_ins ON public.crm_records;
CREATE TRIGGER ops_wake_crm_records_ins
  AFTER INSERT ON public.crm_records
  FOR EACH ROW
  WHEN (NEW.pipeline = 'hosts' AND NEW.brand_id IS NOT NULL AND NEW.deleted_at IS NULL AND NEW.archived_at IS NULL
        AND NEW.stage NOT IN ('live', 'lost', 'first_sale', 'selling'))
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_records_upd ON public.crm_records;
CREATE TRIGGER ops_wake_crm_records_upd
  AFTER UPDATE OF brand_id, stage, pipeline, deleted_at, archived_at ON public.crm_records
  FOR EACH ROW
  WHEN (NEW.pipeline = 'hosts' AND NEW.brand_id IS NOT NULL AND NEW.deleted_at IS NULL AND NEW.archived_at IS NULL
        AND NEW.stage NOT IN ('live', 'lost', 'first_sale', 'selling')
        AND NOT COALESCE(OLD.pipeline = 'hosts' AND OLD.deleted_at IS NULL AND OLD.archived_at IS NULL
                         AND OLD.stage NOT IN ('live', 'lost', 'first_sale', 'selling')
                         AND OLD.brand_id IS NOT DISTINCT FROM NEW.brand_id, false))
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

DROP TRIGGER IF EXISTS ops_wake_crm_record_links ON public.crm_record_links;
CREATE TRIGGER ops_wake_crm_record_links
  AFTER INSERT OR UPDATE OF brand_id, kind, removed_at ON public.crm_record_links
  FOR EACH ROW
  WHEN (NEW.kind = 'brand' AND NEW.removed_at IS NULL AND NEW.brand_id IS NOT NULL)
  EXECUTE FUNCTION public.ops_wake_crm_on_change();

-- issue_4238_ad_list_audience_removals_hourly: the #4238 dirty mark (members_refreshed_at -> NULL).
DROP TRIGGER IF EXISTS ops_wake_audience_dirty ON public.ad_list_audiences;
CREATE TRIGGER ops_wake_audience_dirty
  AFTER UPDATE OF members_refreshed_at ON public.ad_list_audiences
  FOR EACH ROW
  WHEN (OLD.members_refreshed_at IS NOT NULL AND NEW.members_refreshed_at IS NULL AND NEW.status = 'active')
  EXECUTE FUNCTION public.ops_wake_on_change('issue_4238_ad_list_audience_removals_hourly');

-- ── 4. The RPC a kick calls for the SQL jobs ────────────────────────────────
CREATE OR REPLACE FUNCTION public.ops_wake_run(p_job_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_claimed integer;
BEGIN
  -- The job's own writes must not wake it again.
  PERFORM set_config('mingla.ops_wake_seen_' || p_job_key, '1', true);
  IF p_job_key = 'refresh_admin_place_pool_mv' THEN
    PERFORM public.cron_refresh_admin_place_pool_mv();
  ELSIF p_job_key = 'crm_reconcile_live' THEN
    v_claimed := public.crm_reconcile_live();
  ELSE
    RAISE EXCEPTION 'ops_wake_run: unknown job %', p_job_key USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('job_key', p_job_key, 'claimed', v_claimed);
END;
$function$;

REVOKE ALL ON FUNCTION public.ops_wake_run(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ops_wake_run(text) TO service_role;

COMMENT ON FUNCTION public.ops_wake_run(text) IS
  'Issue #4943 B7a. Runs a woken SQL job (refresh_admin_place_pool_mv, crm_reconcile_live) through PostgREST. service_role only.';

-- ── 5. Shadow read ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4943_ops_wake_shadow(p_window_hours integer DEFAULT 72)
RETURNS TABLE (
  job_key        text,
  backstop_runs  bigint,
  runs_with_work bigint,
  misses         bigint,
  late           bigint,
  wakes          bigint,
  kicks          bigint,
  kicks_bad      bigint,
  last_miss_at   timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
#variable_conflict use_column
BEGIN
  -- plpgsql so the body (cron, net, crm and audience tables) is not validated at CREATE time.
  RETURN QUERY
  WITH win AS (
    SELECT now() - make_interval(hours => GREATEST(p_window_hours, 1)) AS since
  ),
  runs AS (
    SELECT w.job_key, d.start_time, coalesce(d.end_time, now()) AS end_time,
           lag(d.start_time) OVER (PARTITION BY w.job_key ORDER BY d.start_time) AS prev_start,
           w.installed_at
    FROM public.ops_wake w
    JOIN cron.job j ON j.jobname = w.job_key
    JOIN cron.job_run_details d ON d.jobid = j.jobid
    WHERE d.start_time > (SELECT since FROM win) - interval '2 hours'
  ),
  runs_in AS (
    -- Only intervals that began after the triggers were installed.
    SELECT * FROM runs r
    WHERE r.prev_start IS NOT NULL AND r.prev_start >= r.installed_at AND r.start_time > (SELECT since FROM win)
  ),
  mv_changes AS (
    SELECT greatest(p.created_at, p.updated_at) AS t FROM public.place_pool p
     WHERE p.updated_at > (SELECT since FROM win) - interval '2 hours' OR p.created_at > (SELECT since FROM win) - interval '2 hours'
    UNION ALL
    SELECT greatest(c.created_at, c.updated_at) FROM public.seeding_cities c
     WHERE c.updated_at > (SELECT since FROM win) - interval '2 hours' OR c.created_at > (SELECT since FROM win) - interval '2 hours'
  ),
  crm_work AS (
    SELECT a.occurred_at AS t FROM public.crm_activity a
     WHERE a.via = 'system' AND a.occurred_at > (SELECT since FROM win) - interval '2 hours'
       AND ((a.kind = 'stage_move' AND a.to_stage = 'live')
            OR (a.kind = 'note' AND a.body LIKE '%so it is now the main brand.'))
  ),
  aud_work AS (
    SELECT s.started_at AS t FROM public.ad_list_audience_sync_runs s
     WHERE s.kind = 'removals' AND s.started_at > (SELECT since FROM win) - interval '2 hours'
       AND (coalesce(s.audiences_refreshed, 0) > 0 OR coalesce(s.removes, 0) > 0)
       AND NOT EXISTS (SELECT 1 FROM public.ops_wake_log l
                        WHERE l.job_key = 'issue_4238_ad_list_audience_removals_hourly' AND l.kicked
                          AND l.at BETWEEN s.started_at - interval '2 minutes' AND s.started_at)
  ),
  verdicts AS (
    SELECT r.job_key, r.start_time,
           CASE r.job_key
             WHEN 'refresh_admin_place_pool_mv' THEN
               EXISTS (SELECT 1 FROM mv_changes m WHERE m.t > r.prev_start AND m.t <= r.start_time)
             WHEN 'crm_reconcile_live' THEN
               EXISTS (SELECT 1 FROM crm_work c WHERE c.t >= r.start_time AND c.t <= r.end_time + interval '1 second')
             WHEN 'issue_4238_ad_list_audience_removals_hourly' THEN
               EXISTS (SELECT 1 FROM aud_work a WHERE a.t >= r.start_time AND a.t <= r.start_time + interval '2 minutes')
             ELSE false
           END AS work,
           EXISTS (SELECT 1 FROM public.ops_wake_log l
                    WHERE l.job_key = r.job_key AND l.at > r.prev_start AND l.at <= r.start_time) AS woke
    FROM runs_in r
  ),
  per_run AS (
    SELECT v.job_key, count(*) AS backstop_runs,
           count(*) FILTER (WHERE v.work) AS runs_with_work,
           count(*) FILTER (WHERE v.work AND NOT v.woke) AS misses,
           count(*) FILTER (WHERE v.work AND v.woke AND v.job_key <> 'refresh_admin_place_pool_mv') AS late,
           max(v.start_time) FILTER (WHERE v.work AND NOT v.woke) AS last_miss_at
    FROM verdicts v GROUP BY v.job_key
  ),
  per_log AS (
    SELECT l.job_key, count(*) AS wakes, count(*) FILTER (WHERE l.kicked) AS kicks,
           count(*) FILTER (WHERE l.kicked AND resp.id IS NOT NULL
                              AND (resp.timed_out IS TRUE OR resp.error_msg IS NOT NULL OR resp.status_code IS NULL
                                   OR resp.status_code < 200 OR resp.status_code >= 400)) AS kicks_bad
    FROM public.ops_wake_log l
    LEFT JOIN net._http_response resp ON resp.id = l.request_id
    WHERE l.at > (SELECT since FROM win)
    GROUP BY l.job_key
  )
  SELECT w.job_key,
         coalesce(r.backstop_runs, 0), coalesce(r.runs_with_work, 0), coalesce(r.misses, 0), coalesce(r.late, 0),
         coalesce(g.wakes, 0), coalesce(g.kicks, 0), coalesce(g.kicks_bad, 0), r.last_miss_at
  FROM public.ops_wake w
  LEFT JOIN per_run r ON r.job_key = w.job_key
  LEFT JOIN per_log g ON g.job_key = w.job_key
  ORDER BY w.job_key;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_ops_wake_shadow(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_ops_wake_shadow(integer) TO service_role;

COMMENT ON FUNCTION public.issue_4943_ops_wake_shadow(integer) IS
  'Issue #4943 B7a shadow. Per woken job over the window (<= 72 h, cron history retention): backstop runs, runs that found '
  'work, misses (work and no wake since the previous run), late (work although a wake was logged), wakes, kicks, bad kick '
  'responses (pg_net keeps 6 h). Coarsen a job only at 0 misses over 7 days.';

NOTIFY pgrst, 'reload schema';

COMMIT;
