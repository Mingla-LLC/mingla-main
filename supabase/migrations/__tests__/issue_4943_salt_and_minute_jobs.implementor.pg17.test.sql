-- #4943 steps A2.5 and A2.6 (20290305124943, 20290305134943): the engagement
-- salt is read before it is written, the serving tick skips while another tick
-- runs, and eight every-minute HTTP kicker jobs are one job.
-- BEGIN ... ROLLBACK; one extra dblink session holds the tick's lock.
--
-- MINGLA-INVARIANT: I-4943-SALT-READ-FIRST | issue #4943 | offering_engagement_claim_salt_at returns the stored salt for (brand, local day) without writing when it exists, inserts the candidate only when missing, and every caller for that day gets the same salt.
-- MINGLA-INVARIANT: I-4943-CRON-SKIP-IF-RUNNING | issue #4943 | issue_4943_build_serving_tick returns without building while another session holds its advisory lock, so a slow tick is never overlapped by the next minute's tick.
-- MINGLA-INVARIANT: I-4943-ONE-KICKER | issue #4943 | eight every-minute HTTP kicks run from the single issue_4943_minutely_kickers job, each queued and committed independently; a run in which any kick cannot be queued fails naming it while the others stay queued; marketing-send and the admin email campaign drain keep their own jobs.
--
-- MINGLA-INVARIANT: I-4943-KICKER-PROCEDURE | issue #4943 | job issue_4943_minutely_kickers stores only `CALL private.issue_4943_minutely_kickers();` (under 300 bytes per run row); the procedure carries the eight kicks, checks cron.use_background_workers before any net.http_post, and is SECURITY INVOKER with no SET clause so its per-kick COMMIT is allowed.
--
-- TEST-MOD-APPROVED #4943 (B3, 20290311004943): KICK-0/KICK-1 now read the kicks
-- from the procedure body instead of the job command, which is a one-line CALL.
-- Every assertion is kept; KICK-5 is added.
--
-- FAILS-ON-REVERT: the old salt claim always attempts the INSERT, so SALT-2
-- raises from the guard trigger. Without the tick guard LOCK-1 sees the tick
-- take no lock check (it builds while the other session holds the key). Without
-- the kicker migration KICK-1 finds no issue_4943_minutely_kickers job.
-- Without B3 (20290311004943) KICK-5 finds the 5.5 KB DO block in the job command
-- and no procedure.
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink;
BEGIN;

CREATE FUNCTION public.t4943sm_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943SM FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- ---------------------------------------------------------------------------
-- SALT
-- ---------------------------------------------------------------------------
INSERT INTO auth.users(id,email) VALUES ('49430000-0000-4000-5a00-000000000001','t4943sm-owner@example.test');
INSERT INTO public.profiles(id,email) VALUES ('49430000-0000-4000-5a00-000000000001','t4943sm-owner@example.test');
INSERT INTO public.creator_accounts(id,created_at,updated_at) VALUES ('49430000-0000-4000-5a00-000000000001',now(),now());
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES
  ('49430000-0000-4000-5a00-000000000002','49430000-0000-4000-5a00-000000000001','T4943SM brand','t4943sm-brand','USD',now(),now()),
  ('49430000-0000-4000-5a00-000000000003','49430000-0000-4000-5a00-000000000001','T4943SM gone','t4943sm-gone','USD',now(),now());
UPDATE public.brands SET deleted_at = now() WHERE id = '49430000-0000-4000-5a00-000000000003';

-- The claim and the row count are two statements: a count in the claim's own statement reads that
-- statement's snapshot, taken before the claim inserted.
CREATE TEMP TABLE t4943sm_claim ON COMMIT DROP AS
  SELECT public.offering_engagement_claim_salt_at('49430000-0000-4000-5a00-000000000002', repeat('a', 64), now()) AS salt;
SELECT public.t4943sm_ok(
  (SELECT salt FROM t4943sm_claim) = repeat('a', 64)
  AND (SELECT count(*) FROM public.offering_engagement_salts WHERE brand_id = '49430000-0000-4000-5a00-000000000002') = 1,
  'SALT-1 the first claim of the day stores and returns its candidate');

-- From here on any INSERT attempt on the salts table raises: the steady-state
-- claim must be a pure read. (A BEFORE INSERT row trigger fires even when ON
-- CONFLICT DO NOTHING would skip the row, so the old body fails here.)
CREATE FUNCTION public.t4943sm_no_insert() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 't4943sm: salt insert attempted for an existing day'; END
$f$;
CREATE TRIGGER t4943sm_no_insert BEFORE INSERT ON public.offering_engagement_salts
  FOR EACH ROW WHEN (NEW.brand_id = '49430000-0000-4000-5a00-000000000002' AND NEW.local_day =
    (now() AT TIME ZONE public.offering_traffic_brand_timezone('49430000-0000-4000-5a00-000000000002'))::date)
  EXECUTE FUNCTION public.t4943sm_no_insert();

SELECT public.t4943sm_ok(
  public.offering_engagement_claim_salt_at('49430000-0000-4000-5a00-000000000002', repeat('b', 64), now()) = repeat('a', 64)
  AND public.claim_offering_engagement_salt('49430000-0000-4000-5a00-000000000002', repeat('c', 64)) = repeat('a', 64)
  AND (SELECT count(*) FROM public.offering_engagement_salts WHERE brand_id = '49430000-0000-4000-5a00-000000000002') = 1,
  'SALT-2 later claims that day read the stored salt without attempting a write, and get the same salt');
DROP TRIGGER t4943sm_no_insert ON public.offering_engagement_salts;

CREATE TEMP TABLE t4943sm_claim3 ON COMMIT DROP AS
  SELECT public.offering_engagement_claim_salt_at('49430000-0000-4000-5a00-000000000002', repeat('d', 64), now() + interval '2 days') AS salt;
SELECT public.t4943sm_ok(
  (SELECT salt FROM t4943sm_claim3) = repeat('d', 64)
  AND (SELECT count(*) FROM public.offering_engagement_salts WHERE brand_id = '49430000-0000-4000-5a00-000000000002') = 2,
  'SALT-3 a new local day with no row inserts the new candidate');
SELECT public.t4943sm_ok(
  public.offering_engagement_claim_salt_at('49430000-0000-4000-5a00-000000000002', 'not-hex', now()) IS NULL
  AND public.offering_engagement_claim_salt_at(NULL, repeat('e', 64), now()) IS NULL
  AND public.offering_engagement_claim_salt_at('49430000-0000-4000-5a00-000000000003', repeat('e', 64), now()) IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.offering_engagement_salts WHERE brand_id = '49430000-0000-4000-5a00-000000000003'),
  'SALT-4 bad candidates, no brand and deleted brands still get NULL and write nothing');

-- ---------------------------------------------------------------------------
-- LOCK: the serving tick skips while another session holds its key.
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.t4943sm_tick_locks() RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM pg_locks l
  WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted AND l.objsubid = 1
    AND l.classid = ((hashtextextended('issue_4943:build_serving_tick', 0) >> 32) & 4294967295)::bigint::oid
    AND l.objid = (hashtextextended('issue_4943:build_serving_tick', 0) & 4294967295)::bigint::oid
$f$;

DO $lock$
DECLARE
  -- TCP loopback: the image trusts 127.0.0.1, while its unix socket asks
  -- supabase_admin for a password.
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user, current_setting('port'));
  v_other bigint;
BEGIN
  PERFORM dblink_connect('t4943sm_b', v_conn);
  PERFORM dblink_exec('t4943sm_b', 'BEGIN');
  -- dblink_exec refuses a statement that returns rows, so the lock is taken through dblink().
  PERFORM * FROM dblink('t4943sm_b', $q$SELECT pg_advisory_xact_lock(hashtextextended('issue_4943:build_serving_tick', 0))::text$q$) AS t(x text);
  SELECT count(*) INTO v_other FROM pg_locks l
  WHERE l.locktype = 'advisory' AND l.granted AND l.pid <> pg_backend_pid()
    AND l.objid = (hashtextextended('issue_4943:build_serving_tick', 0) & 4294967295)::bigint::oid;
  PERFORM public.t4943sm_ok(v_other = 1, 'LOCK-0 the other session holds the tick key');

  PERFORM public.issue_4943_build_serving_tick();
  PERFORM public.t4943sm_ok(pg_temp.t4943sm_tick_locks() = 0,
    'LOCK-1 while another tick holds the key, this tick returns without taking it (no build runs)');

  PERFORM dblink_exec('t4943sm_b', 'COMMIT');
  PERFORM dblink_disconnect('t4943sm_b');
  PERFORM public.issue_4943_build_serving_tick();
  PERFORM public.t4943sm_ok(pg_temp.t4943sm_tick_locks() = 1,
    'LOCK-2 once the key is free, the tick takes it for its transaction and runs');
END
$lock$;

SELECT public.t4943sm_ok(
  position('pg_try_advisory_xact_lock(pg_catalog.hashtextextended(''issue_4943:build_serving_tick'', 0))' IN
    pg_get_functiondef('public.issue_4943_build_serving_tick()'::regprocedure))
  < position('issue_4943_build_serving(300' IN pg_get_functiondef('public.issue_4943_build_serving_tick()'::regprocedure))
  AND position('pg_try_advisory_xact_lock' IN pg_get_functiondef('public.issue_4943_build_serving_tick()'::regprocedure)) > 0
  AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'city_pipeline_tick'
              AND command LIKE 'SELECT public.tg_kick_city_pipeline()%; SELECT public.issue_4943_build_serving_tick();'),
  'LOCK-3 the lock check comes before any build, and city_pipeline_tick still runs the tick unchanged');

-- ---------------------------------------------------------------------------
-- KICK: one job for eight HTTP kicks; marketing-send and the admin campaign
-- drain keep their own jobs.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943sm_kick (job text, path text, timeout_ms int) ON COMMIT DROP;
INSERT INTO t4943sm_kick VALUES
  ('orch_1161_notify_outbox_drain','/functions/v1/notify-outbox-drain',30000),
  ('meta_orch_1270_cover_video_reaper','/functions/v1/event-cover-video-reaper',60000),
  ('issue_1447_rsvp_delivery_sweep','/functions/v1/rsvp-notify',30000),
  ('issue_1770_brand_people_export_worker','/functions/v1/brand-people-export-worker',5000),
  ('issue_1791_venue_order_escalation_sweep','/functions/v1/venue-order-escalation-sweep',30000),
  ('issue_1780_wizard_invite_dispatch','/functions/v1/offering-invite-dispatch',30000),
  ('issue_3720_brand_group_drive_provision','/functions/v1/brand-group-files',25000),
  ('issue_4271_door_pay_code_sweep','/functions/v1/door-pay-code',55000);

-- #4943 B3: the kicks live in the procedure the job CALLs.
CREATE TEMP TABLE t4943sm_body ON COMMIT DROP AS
  SELECT pg_get_functiondef('private.issue_4943_minutely_kickers()'::regprocedure) AS def;

SELECT public.t4943sm_ok(
  (SELECT count(*) FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers' AND schedule = '* * * * *' AND active) = 1
  AND NOT EXISTS (SELECT 1 FROM cron.job j JOIN t4943sm_kick k ON k.job = j.jobname)
  AND (SELECT bool_and(position(k.path || '''' IN b.def) > 0 AND position(k.job IN b.def) > 0) AND count(*) = 8
       FROM t4943sm_body b CROSS JOIN t4943sm_kick k)
  AND (SELECT def FROM t4943sm_body) NOT LIKE '%/functions/v1/marketing-send%'
  AND (SELECT def FROM t4943sm_body) NOT LIKE '%/functions/v1/admin-send-email%',
  'KICK-1 one every-minute job carries the eight kicks (named by their old jobs); the eight old jobs are gone');

-- cron.use_background_workers is a server-start setting the suite cannot flip,
-- so KICK-0 proves the guard is in place both ways: the migration ran (it
-- raises unless the setting is off) and the job's command checks it first.
SELECT public.t4943sm_ok(
  current_setting('cron.use_background_workers', true) = 'off'
  AND position('IF current_setting(''cron.use_background_workers'', true) IS DISTINCT FROM ''off'' THEN' IN
        (SELECT def FROM t4943sm_body)) > 0
  AND position('IF current_setting(''cron.use_background_workers'', true) IS DISTINCT FROM ''off'' THEN' IN
        (SELECT def FROM t4943sm_body))
      < position('net.http_post' IN (SELECT def FROM t4943sm_body))
  AND (SELECT def FROM t4943sm_body) LIKE '%requires cron.use_background_workers = off%',
  'KICK-0 the job runs only with cron.use_background_workers off: checked by the migration and first thing in every run');

-- Campaign sending keeps its own every-minute jobs (when the replay created them).
SELECT public.t4943sm_ok(
  NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('orch_0815_b_marketing_send','issue_3720_admin_email_campaign_drain')
              AND (schedule <> '* * * * *' OR NOT active))
  AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'orch_0815_b_marketing_send' AND command NOT LIKE '%/functions/v1/marketing-send%')
  AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_3720_admin_email_campaign_drain' AND command NOT LIKE '%/functions/v1/admin-send-email%')
  AND (SELECT count(*) FROM cron.job WHERE command LIKE '%/functions/v1/marketing-send%') <= 1,
  'KICK-2 marketing-send and the admin email campaign drain are untouched, separate every-minute jobs');

-- KICK-3: run the job's command the way pg_cron does (a top-level statement in
-- its own session, here over dblink) with one kick forced to fail. Every
-- queue insert is recorded by a trigger, so the check does not race the pg_net
-- worker. The run must fail naming that kick, and the other seven must stay
-- queued, each with its own timeout.
DO $run$
DECLARE
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user, current_setting('port'));
  v_cmd text := (SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers');
  v_err text;
  v_rows jsonb;
BEGIN
  PERFORM dblink_connect('t4943sm_k', v_conn);
  PERFORM dblink_exec('t4943sm_k', $s$
    CREATE TABLE public.t4943sm_kick_log (url text, timeout_ms int, at timestamptz DEFAULT clock_timestamp());
    CREATE TABLE public.t4943sm_made_secret (id uuid);
    INSERT INTO public.t4943sm_made_secret SELECT vault.create_secret('http://t4943sm.invalid', 'supabase_url')
      WHERE NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'supabase_url');
    INSERT INTO public.t4943sm_made_secret SELECT vault.create_secret('t4943sm-key', 'service_role_key')
      WHERE NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key');
    CREATE FUNCTION public.t4943sm_kick_trap() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN
      IF NEW.url LIKE '%/functions/v1/rsvp-notify' THEN RAISE EXCEPTION 't4943sm forced failure'; END IF;
      INSERT INTO public.t4943sm_kick_log(url, timeout_ms) VALUES (NEW.url, NEW.timeout_milliseconds);
      RETURN NEW;
    END $f$;
    CREATE TRIGGER t4943sm_kick_trap BEFORE INSERT ON net.http_request_queue
      FOR EACH ROW EXECUTE FUNCTION public.t4943sm_kick_trap();
  $s$);
  BEGIN
    PERFORM dblink_exec('t4943sm_k', v_cmd);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  SELECT t INTO v_rows FROM dblink('t4943sm_k',
    $q$SELECT COALESCE(jsonb_agg(jsonb_build_object('url', url, 'timeout_ms', timeout_ms)), '[]'::jsonb)::text FROM public.t4943sm_kick_log$q$) AS r(t jsonb);
  PERFORM dblink_exec('t4943sm_k', $s$
    DROP TRIGGER t4943sm_kick_trap ON net.http_request_queue;
    DROP FUNCTION public.t4943sm_kick_trap();
    DELETE FROM net.http_request_queue q USING public.t4943sm_kick_log l WHERE q.url = l.url AND l.url LIKE 'http://t4943sm.invalid%';
    DELETE FROM vault.secrets WHERE id IN (SELECT id FROM public.t4943sm_made_secret);
    DROP TABLE public.t4943sm_kick_log;
    DROP TABLE public.t4943sm_made_secret;
  $s$);
  PERFORM dblink_disconnect('t4943sm_k');

  PERFORM public.t4943sm_ok(
    v_err LIKE '%1 of 8 kicks not queued%' AND v_err LIKE '%issue_1447_rsvp_delivery_sweep%'
    AND v_err NOT LIKE '%issue_4271_door_pay_code_sweep%',
    'KICK-3a a run with one failed kick fails visibly and names exactly that kick: ' || COALESCE(v_err, '<no error>'));
  PERFORM public.t4943sm_ok(
    jsonb_array_length(v_rows) = 7
    AND (SELECT bool_and(EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r
                                 WHERE r->>'url' LIKE '%' || k.path AND (r->>'timeout_ms')::int = k.timeout_ms))
         FROM t4943sm_kick k WHERE k.job <> 'issue_1447_rsvp_delivery_sweep')
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r WHERE r->>'url' LIKE '%/rsvp-notify'),
    'KICK-3b the seven other kicks stay queued (committed one by one), each with its own timeout, including those after the failed one');
END
$run$;

-- KICK-5 (#4943 B3): the job stores a one-line CALL, the procedure can COMMIT
-- (invoker, no SET clause), and only the cron owner can run it.
SELECT public.t4943sm_ok(
  (SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers') = 'CALL private.issue_4943_minutely_kickers();'
  AND octet_length((SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers')) < 300
  AND (SELECT p.prokind = 'p' AND NOT p.prosecdef AND p.proconfig IS NULL
       FROM pg_proc p WHERE p.oid = 'private.issue_4943_minutely_kickers()'::regprocedure)
  AND NOT has_function_privilege('anon', 'private.issue_4943_minutely_kickers()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'private.issue_4943_minutely_kickers()', 'EXECUTE')
  AND (SELECT count(*) FROM regexp_matches((SELECT def FROM t4943sm_body), 'COMMIT;', 'g')) = 8,
  'KICK-5 the job command is a CALL under 300 bytes; the procedure is invoker-rights with no SET clause, COMMITs after each of the 8 kicks, and anon/authenticated cannot run it');

SELECT public.t4943sm_ok(
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1777_brand_reach_refresh'
          AND command = 'SELECT public.issue_1777_refresh_brand_reach_batch(60);')
  OR NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1777_brand_reach_refresh'),
  'KICK-4 the brand reach refresh job and its batch of 60 are untouched');

ROLLBACK;
