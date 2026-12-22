-- #4943 step B slice B7a (20290314114943): ops/admin jobs are woken by a change.
-- Per family (Admin place pool view, host cards to Live, ad list removals):
--   * a source change queues exactly one pg_net kick to the job's target;
--   * 10 changes inside one second (separate transactions, simulated by clearing the
--     per-transaction mark) still queue exactly one kick (the per-job gap);
--   * a wake that cannot be kicked (Vault rows missing) warns and the source write still lands.
-- Also: a change that cannot lead to work queues nothing (crm precision), the kicked SQL job
-- does not re-kick itself, and the shadow read answers for all three jobs.
-- Runs after the full chain; BEGIN ... ROLLBACK. Nothing here is committed, so the pg_net
-- worker never sends a request.
--
-- MINGLA-INVARIANT: I-4943-B7A-WAKE-ONE-KICK | issue #4943 | a write to a B7a source table queues at most one pg_net kick per job per ops_wake.min_gap (30 s floor) and at most one wake per job per transaction; the kick goes to ops_wake.target with Vault supabase_url and service_role_key.
-- MINGLA-INVARIANT: I-4943-B7A-WAKE-NEVER-FAILS-WRITE | issue #4943 | a B7a wake error is a WARNING; the source insert or update always commits.
-- MINGLA-INVARIANT: I-4943-B7A-BACKSTOP-KEPT | issue #4943 | B7a schedules, unschedules and reschedules no cron job: every woken job keeps its cron backstop (issue_4943_cron_registry_drift unchanged).
--
-- FAILS-ON-REVERT: without 20290314114943 W-0 raises (no ops_wake, no triggers) and every
-- kick count below is 0.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943b7a_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B7A FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- Kicks queued for a job inside this test transaction.
CREATE FUNCTION public.t4943b7a_kicks(p_job text)
RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM public.ops_wake_log l
   JOIN net.http_request_queue q ON q.id = l.request_id
  WHERE l.job_key = p_job AND l.kicked
$f$;

-- A new transaction, as far as the once-per-transaction mark is concerned.
CREATE FUNCTION public.t4943b7a_next_txn(p_job text)
RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('mingla.ops_wake_seen_' || p_job, '', true)
$f$;

CREATE FUNCTION public.t4943b7a_reset(p_job text)
RETURNS void LANGUAGE sql AS $f$
  UPDATE public.ops_wake SET kicked_at = NULL, wanted_at = NULL WHERE job_key = p_job;
  SELECT set_config('mingla.ops_wake_seen_' || p_job, '', true);
$f$;

SELECT public.t4943b7a_ok(
  to_regclass('public.ops_wake') IS NOT NULL
  AND to_regclass('public.ops_wake_log') IS NOT NULL
  AND (SELECT count(*) FROM public.ops_wake) = 3
  AND (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'ops\_wake\_%' AND NOT tgisinternal) = 14
  AND to_regprocedure('public.issue_4943_ops_wake_shadow(integer)') IS NOT NULL,
  'W-0 ops_wake holds the three B7a jobs, 14 triggers exist and the shadow read exists');

SELECT public.t4943b7a_ok(
  NOT EXISTS (SELECT 1 FROM public.ops_wake w WHERE w.job_key IN ('ops_reconcile', 'issue_2725_competitor_intel_worker'))
  AND (SELECT min_gap FROM public.ops_wake WHERE job_key = 'refresh_admin_place_pool_mv') = interval '30 minutes'
  AND (SELECT min_gap FROM public.ops_wake WHERE job_key = 'crm_reconcile_live') = interval '30 seconds'
  AND (SELECT min_gap FROM public.ops_wake WHERE job_key = 'issue_4238_ad_list_audience_removals_hourly') = interval '2 minutes',
  'W-1 clock-driven jobs (ops_reconcile, competitor intel) are not woken; gaps are 30 min / 30 s / 2 min');

SELECT public.t4943b7a_ok(
  NOT has_function_privilege('anon', 'public.ops_wake_request(text)', 'execute')
  AND NOT has_function_privilege('authenticated', 'public.ops_wake_request(text)', 'execute')
  AND NOT has_function_privilege('authenticated', 'public.ops_wake_run(text)', 'execute')
  AND has_function_privilege('service_role', 'public.ops_wake_run(text)', 'execute')
  AND NOT has_function_privilege('anon', 'public.issue_4943_ops_wake_shadow(integer)', 'execute'),
  'W-2 only service_role may kick, run or read the shadow');

-- Vault rows the kick needs (a bare stack has none).
DELETE FROM vault.secrets WHERE name IN ('supabase_url', 'service_role_key');
SELECT vault.create_secret('http://wake.invalid', 'supabase_url');
SELECT vault.create_secret('t4943b7a-not-a-key', 'service_role_key');

-- Fixtures with triggers and foreign keys off (they need none of the product's side effects).
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('49430000-0000-4000-b7a0-000000000001', 't4943b7a@test.local');
INSERT INTO public.brands (id, account_id, name, slug, city, default_currency) VALUES
  ('49430000-0000-4000-b7a1-000000000001', '49430000-0000-4000-b7a0-000000000001', 'T4943b7a Brand', 't4943b7a-brand', 'Lagos', 'NGN'),
  ('49430000-0000-4000-b7a1-000000000002', '49430000-0000-4000-b7a0-000000000001', 'T4943b7a No Card', 't4943b7a-no-card', 'Lagos', 'NGN');
INSERT INTO public.crm_records (id, pipeline, name, stage, created_by, updated_by, brand_id) VALUES
  ('49430000-0000-4000-b7a2-000000000001', 'hosts', 'T4943b7a host', 'prospect', 'x', 'x', '49430000-0000-4000-b7a1-000000000001');
SET LOCAL session_replication_role = origin;

-- ── Family 1: refresh_admin_place_pool_mv <- place_pool, seeding_cities ─────
SELECT public.t4943b7a_reset('refresh_admin_place_pool_mv');
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active)
VALUES ('49430000-0000-4000-b7a3-000000000001', 'T4943b7a Place', 6.5, 3.4, 'Lagos', true);
SELECT public.t4943b7a_ok(
  public.t4943b7a_kicks('refresh_admin_place_pool_mv') = 1
  AND EXISTS (SELECT 1 FROM public.ops_wake w JOIN net.http_request_queue q ON q.id = w.kick_request_id
               WHERE w.job_key = 'refresh_admin_place_pool_mv'
                 AND q.url = 'http://wake.invalid/rest/v1/rpc/ops_wake_run'
                 AND convert_from(q.body, 'utf8')::jsonb = '{"p_job_key":"refresh_admin_place_pool_mv"}'::jsonb
                 AND q.headers->>'Authorization' = 'Bearer t4943b7a-not-a-key'),
  'MV-1 a place_pool insert queues one kick to ops_wake_run for the view');

-- One statement, 10 rows; then 10 single-row writes as separate transactions inside 1 s.
SELECT public.t4943b7a_reset('refresh_admin_place_pool_mv');
DELETE FROM public.ops_wake_log WHERE job_key = 'refresh_admin_place_pool_mv';
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active)
SELECT ('49430000-0000-4000-b7a3-1000000000' || lpad(g::text, 2, '0'))::uuid, 'T4943b7a bulk ' || g, 6.5, 3.4, 'Lagos', true
FROM generate_series(1, 10) g;
DO $t$
BEGIN
  FOR g IN 1 .. 10 LOOP
    PERFORM public.t4943b7a_next_txn('refresh_admin_place_pool_mv');
    UPDATE public.place_pool SET name = 'T4943b7a bulk again ' || g
     WHERE id = ('49430000-0000-4000-b7a3-1000000000' || lpad(g::text, 2, '0'))::uuid;
  END LOOP;
END
$t$;
SELECT public.t4943b7a_ok(
  public.t4943b7a_kicks('refresh_admin_place_pool_mv') = 1
  AND (SELECT count(*) FROM public.ops_wake_log WHERE job_key = 'refresh_admin_place_pool_mv' AND NOT kicked) = 1,
  'MV-2 10 rows in one statement and 10 more writes within 1 s queue one kick (one deferred wake logged)');

SELECT public.t4943b7a_reset('refresh_admin_place_pool_mv');
INSERT INTO public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng,
                                   bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('49430000-0000-4000-b7a4-000000000001', 't4943b7a-city', 'T4943b7a City', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);
SELECT public.t4943b7a_ok(public.t4943b7a_kicks('refresh_admin_place_pool_mv') = 2,
  'MV-3 a seeding_cities insert also wakes the view');

-- A wake that cannot be kicked never fails the write.
DELETE FROM vault.secrets WHERE name = 'service_role_key';
SELECT public.t4943b7a_reset('refresh_admin_place_pool_mv');
INSERT INTO public.place_pool (id, name, lat, lng, city, is_active)
VALUES ('49430000-0000-4000-b7a3-000000000099', 'T4943b7a Broken', 6.5, 3.4, 'Lagos', true);
SELECT public.t4943b7a_ok(
  EXISTS (SELECT 1 FROM public.place_pool WHERE id = '49430000-0000-4000-b7a3-000000000099')
  AND public.t4943b7a_kicks('refresh_admin_place_pool_mv') = 2,
  'MV-4 with Vault incomplete the place_pool insert still lands and no kick is queued');
SELECT vault.create_secret('t4943b7a-not-a-key', 'service_role_key');

-- ── Family 2: crm_reconcile_live <- a brand going live with a host card waiting ─
SELECT public.t4943b7a_reset('crm_reconcile_live');
INSERT INTO public.events (id, brand_id, title, slug, visibility, status, created_by) VALUES
  ('49430000-0000-4000-b7a5-000000000001', '49430000-0000-4000-b7a1-000000000001', 'T4943b7a private', 't4943b7a-private', 'private', 'scheduled',
   '49430000-0000-4000-b7a0-000000000001'),
  ('49430000-0000-4000-b7a5-000000000002', '49430000-0000-4000-b7a1-000000000002', 'T4943b7a no card', 't4943b7a-no-card', 'public', 'scheduled',
   '49430000-0000-4000-b7a0-000000000001');
SELECT public.t4943b7a_ok(public.t4943b7a_kicks('crm_reconcile_live') = 0,
  'CRM-0 a private event, and a public event of a brand with no waiting host card, queue nothing');

UPDATE public.events SET visibility = 'public' WHERE id = '49430000-0000-4000-b7a5-000000000001';
SELECT public.t4943b7a_ok(
  public.t4943b7a_kicks('crm_reconcile_live') = 1
  AND EXISTS (SELECT 1 FROM public.ops_wake w JOIN net.http_request_queue q ON q.id = w.kick_request_id
               WHERE w.job_key = 'crm_reconcile_live' AND q.url = 'http://wake.invalid/rest/v1/rpc/ops_wake_run'
                 AND convert_from(q.body, 'utf8')::jsonb = '{"p_job_key":"crm_reconcile_live"}'::jsonb),
  'CRM-1 the waiting host''s event going public queues one kick');

SELECT public.t4943b7a_reset('crm_reconcile_live');
DELETE FROM public.ops_wake_log WHERE job_key = 'crm_reconcile_live';
DO $t$
BEGIN
  FOR g IN 1 .. 10 LOOP
    PERFORM public.t4943b7a_next_txn('crm_reconcile_live');
    INSERT INTO public.events (id, brand_id, title, slug, visibility, status, created_by)
    VALUES (('49430000-0000-4000-b7a5-1000000000' || lpad(g::text, 2, '0'))::uuid, '49430000-0000-4000-b7a1-000000000001',
            'T4943b7a night ' || g, 't4943b7a-night-' || g, 'public', 'scheduled', '49430000-0000-4000-b7a0-000000000001');
  END LOOP;
END
$t$;
SELECT public.t4943b7a_ok(public.t4943b7a_kicks('crm_reconcile_live') = 1,
  'CRM-2 10 public events within 1 s queue one kick');

-- The kicked run promotes the host and does not wake itself.
SELECT public.t4943b7a_reset('crm_reconcile_live');
CREATE TEMP TABLE t4943b7a_run ON COMMIT DROP AS SELECT public.ops_wake_run('crm_reconcile_live') AS r;
SELECT public.t4943b7a_ok(
  (SELECT (r->>'claimed')::int FROM t4943b7a_run) >= 1
  AND (SELECT stage FROM public.crm_records WHERE id = '49430000-0000-4000-b7a2-000000000001') = 'live'
  AND public.t4943b7a_kicks('crm_reconcile_live') = 1,
  'CRM-3 ops_wake_run runs crm_reconcile_live (host moves to Live) and queues no kick of its own');

DO $t$
BEGIN
  PERFORM public.ops_wake_run('ops_reconcile');
  RAISE EXCEPTION 'T4943B7A FAIL: CRM-4 ops_wake_run accepted a job it does not run';
EXCEPTION WHEN invalid_parameter_value THEN
  RAISE NOTICE 'PASS  CRM-4 ops_wake_run refuses any other job';
END
$t$;

-- A host card added for a brand that is already live wakes the job (crm_records trigger) ...
SELECT public.t4943b7a_reset('crm_reconcile_live');
INSERT INTO public.crm_records (id, pipeline, name, stage, created_by, updated_by, brand_id) VALUES
  ('49430000-0000-4000-b7a2-000000000002', 'hosts', 'T4943b7a second host', 'prospect', 'x', 'x', '49430000-0000-4000-b7a1-000000000002');
SELECT public.t4943b7a_ok(public.t4943b7a_kicks('crm_reconcile_live') = 2,
  'CRM-5 a host card added for an already-live brand queues a kick');

-- ... and when the wake cannot be kicked, the card still lands.
DELETE FROM vault.secrets WHERE name = 'supabase_url';
SELECT public.t4943b7a_reset('crm_reconcile_live');
INSERT INTO public.crm_records (id, pipeline, name, stage, created_by, updated_by, brand_id) VALUES
  ('49430000-0000-4000-b7a2-000000000003', 'hosts', 'T4943b7a third host', 'prospect', 'x', 'x', '49430000-0000-4000-b7a1-000000000002');
SELECT public.t4943b7a_ok(
  EXISTS (SELECT 1 FROM public.crm_records WHERE id = '49430000-0000-4000-b7a2-000000000003')
  AND public.t4943b7a_kicks('crm_reconcile_live') = 2,
  'CRM-6 with Vault incomplete the host card insert still lands and no kick is queued');
SELECT vault.create_secret('http://wake.invalid', 'supabase_url');

-- ── Family 3: issue_4238_ad_list_audience_removals_hourly <- the dirty mark ──
SET LOCAL session_replication_role = replica;
INSERT INTO public.ad_list_audiences (id, audience_key, owner_kind, kind, source, display_name, status, members_refreshed_at)
SELECT ('49430000-0000-4000-b7a6-0000000000' || lpad(g::text, 2, '0'))::uuid, 'mingla:users:t4943b7a_' || g, 'mingla', 'list', 'users',
       'T4943b7a list ' || g, 'active', now()
FROM generate_series(1, 11) g;
SET LOCAL session_replication_role = origin;

SELECT public.t4943b7a_reset('issue_4238_ad_list_audience_removals_hourly');
UPDATE public.ad_list_audiences SET members_refreshed_at = NULL WHERE id = '49430000-0000-4000-b7a6-000000000001';
SELECT public.t4943b7a_ok(
  public.t4943b7a_kicks('issue_4238_ad_list_audience_removals_hourly') = 1
  AND EXISTS (SELECT 1 FROM public.ops_wake w JOIN net.http_request_queue q ON q.id = w.kick_request_id
               WHERE w.job_key = 'issue_4238_ad_list_audience_removals_hourly'
                 AND q.url = 'http://wake.invalid/functions/v1/admin-ad-audiences'
                 AND convert_from(q.body, 'utf8')::jsonb = '{"action":"removals"}'::jsonb
                 AND q.timeout_milliseconds = 55000),
  'AUD-1 an audience marked dirty queues one removals kick (same body and timeout as the cron job)');

UPDATE public.ad_list_audiences SET members_refreshed_at = now() WHERE id = '49430000-0000-4000-b7a6-000000000001';
SELECT public.t4943b7a_reset('issue_4238_ad_list_audience_removals_hourly');
DELETE FROM public.ops_wake_log WHERE job_key = 'issue_4238_ad_list_audience_removals_hourly';
UPDATE public.ad_list_audiences SET updated_at = now() WHERE audience_key LIKE 'mingla:users:t4943b7a_%';
SELECT public.t4943b7a_ok(public.t4943b7a_kicks('issue_4238_ad_list_audience_removals_hourly') = 0,
  'AUD-2 an audience update that is not a dirty mark queues nothing');

-- The #4238 mark: one statement dirties every active audience; then more marks inside 1 s.
UPDATE public.ad_list_audiences SET members_refreshed_at = NULL
 WHERE audience_key LIKE 'mingla:users:t4943b7a_%' AND audience_key <> 'mingla:users:t4943b7a_11';
DO $t$
BEGIN
  FOR g IN 1 .. 10 LOOP
    PERFORM public.t4943b7a_next_txn('issue_4238_ad_list_audience_removals_hourly');
    UPDATE public.ad_list_audiences SET members_refreshed_at = now()
     WHERE id = ('49430000-0000-4000-b7a6-0000000000' || lpad(g::text, 2, '0'))::uuid;
    UPDATE public.ad_list_audiences SET members_refreshed_at = NULL
     WHERE id = ('49430000-0000-4000-b7a6-0000000000' || lpad(g::text, 2, '0'))::uuid;
  END LOOP;
END
$t$;
SELECT public.t4943b7a_ok(public.t4943b7a_kicks('issue_4238_ad_list_audience_removals_hourly') = 1,
  'AUD-3 10 audiences dirtied in one statement and 10 more marks within 1 s queue one kick');

DELETE FROM vault.secrets WHERE name = 'supabase_url';
SELECT public.t4943b7a_reset('issue_4238_ad_list_audience_removals_hourly');
UPDATE public.ad_list_audiences SET members_refreshed_at = NULL WHERE id = '49430000-0000-4000-b7a6-000000000011';
SELECT public.t4943b7a_ok(
  (SELECT members_refreshed_at FROM public.ad_list_audiences WHERE id = '49430000-0000-4000-b7a6-000000000011') IS NULL
  AND public.t4943b7a_kicks('issue_4238_ad_list_audience_removals_hourly') = 1,
  'AUD-4 with Vault incomplete the dirty mark still lands and no kick is queued');

-- ── Shadow read and backstops ───────────────────────────────────────────────
SELECT public.t4943b7a_ok(
  (SELECT count(*) FROM public.issue_4943_ops_wake_shadow(72)) = 3
  AND (SELECT sum(misses) FROM public.issue_4943_ops_wake_shadow(72)) = 0,
  'SH-1 the shadow read answers for the three jobs');

SELECT public.t4943b7a_ok(
  NOT EXISTS (SELECT 1 FROM public.ops_wake w
               WHERE NOT EXISTS (SELECT 1 FROM public.ops_cron_registry r WHERE r.jobname = w.job_key)),
  'SH-2 every woken job is a registered cron job (its backstop)');

ROLLBACK;
