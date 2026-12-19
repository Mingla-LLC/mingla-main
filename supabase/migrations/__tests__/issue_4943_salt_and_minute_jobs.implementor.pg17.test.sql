-- #4943 steps A2.5 and A2.6 (20290305124943, 20290305134943): the engagement
-- salt is read before it is written, the serving tick skips while another tick
-- runs, and the ten every-minute HTTP kicker jobs are one job.
-- BEGIN ... ROLLBACK; one extra dblink session holds the tick's lock.
--
-- MINGLA-INVARIANT: I-4943-SALT-READ-FIRST | issue #4943 | offering_engagement_claim_salt_at returns the stored salt for (brand, local day) without writing when it exists, inserts the candidate only when missing, and every caller for that day gets the same salt.
-- MINGLA-INVARIANT: I-4943-CRON-SKIP-IF-RUNNING | issue #4943 | issue_4943_build_serving_tick returns without building while another session holds its advisory lock, so a slow tick is never overlapped by the next minute's tick.
-- MINGLA-INVARIANT: I-4943-ONE-KICKER | issue #4943 | the every-minute HTTP kicks run from the single issue_4943_minutely_kickers job; none of the ten kicker jobs it replaced stays scheduled, and each edge function it posts to is still posted to every minute.
--
-- FAILS-ON-REVERT: the old salt claim always attempts the INSERT, so SALT-2
-- raises from the guard trigger. Without the tick guard LOCK-1 sees the tick
-- take no lock check (it builds while the other session holds the key). Without
-- the kicker migration KICK-1 finds no issue_4943_minutely_kickers job.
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

SELECT public.t4943sm_ok(
  public.offering_engagement_claim_salt_at('49430000-0000-4000-5a00-000000000002', repeat('a', 64), now()) = repeat('a', 64)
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

SELECT public.t4943sm_ok(
  public.offering_engagement_claim_salt_at('49430000-0000-4000-5a00-000000000002', repeat('d', 64), now() + interval '2 days') = repeat('d', 64)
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
  PERFORM dblink_exec('t4943sm_b', $q$SELECT pg_advisory_xact_lock(hashtextextended('issue_4943:build_serving_tick', 0))$q$);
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
-- KICK: one job for the ten HTTP kicks.
-- ---------------------------------------------------------------------------
SELECT public.t4943sm_ok(
  (SELECT count(*) FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers' AND schedule = '* * * * *' AND active) = 1
  AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('orch_0815_b_marketing_send','orch_1161_notify_outbox_drain',
    'meta_orch_1270_cover_video_reaper','issue_1447_rsvp_delivery_sweep','issue_1770_brand_people_export_worker',
    'issue_1791_venue_order_escalation_sweep','issue_1780_wizard_invite_dispatch','issue_3720_brand_group_drive_provision',
    'issue_3720_admin_email_campaign_drain','issue_4271_door_pay_code_sweep')),
  'KICK-1 one every-minute kicker job exists and the ten it replaced are gone');

SELECT public.t4943sm_ok(
  (SELECT bool_and(position(p.path || '''' IN j.command) > 0) AND count(*) = 10
   FROM cron.job j
   CROSS JOIN unnest(ARRAY['/functions/v1/marketing-send', '/functions/v1/notify-outbox-drain',
     '/functions/v1/event-cover-video-reaper', '/functions/v1/rsvp-notify', '/functions/v1/brand-people-export-worker',
     '/functions/v1/venue-order-escalation-sweep', '/functions/v1/offering-invite-dispatch', '/functions/v1/brand-group-files',
     '/functions/v1/admin-send-email', '/functions/v1/door-pay-code']) p(path)
   WHERE j.jobname = 'issue_4943_minutely_kickers')
  AND (SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers') LIKE '%''{"mode":"wizard_worker"}''::jsonb%'
  AND (SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers') LIKE '%''{"action":"provision_pending"}''::jsonb, timeout_milliseconds := 25000%'
  AND (SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers') LIKE '%''{"action":"process_due"}''::jsonb, timeout_milliseconds := 60000%'
  AND (SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers') LIKE '%''{"action":"sweep"}''::jsonb, timeout_milliseconds := 55000%'
  AND (SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers') LIKE '%''x-mingla-internal-service-key'', v_key%'
  AND (SELECT length(command) - length(replace(command, 'EXCEPTION WHEN OTHERS', '')) FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers')
      = 10 * length('EXCEPTION WHEN OTHERS'),
  'KICK-2 the kicker posts to all ten functions with their old bodies and timeouts, each in its own sub-transaction');

-- Run the job's own command once. With both vault secrets present it queues
-- ten requests; without them it must fail visibly, not succeed silently.
DO $run$
DECLARE
  v_cmd text := (SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers');
  v_seeded boolean := EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'supabase_url' AND decrypted_secret IS NOT NULL)
                  AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key' AND decrypted_secret IS NOT NULL);
  v_before bigint := (SELECT count(*) FROM net.http_request_queue);
  v_err text;
BEGIN
  BEGIN
    EXECUTE v_cmd;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  IF v_seeded THEN
    PERFORM public.t4943sm_ok(v_err IS NULL AND (SELECT count(*) FROM net.http_request_queue) - v_before = 10,
      'KICK-3 with the vault seeded, one run queues exactly ten requests');
  ELSE
    PERFORM public.t4943sm_ok(v_err LIKE '%no request could be queued%' AND (SELECT count(*) FROM net.http_request_queue) = v_before,
      'KICK-3 with the vault unseeded, the run fails visibly and queues nothing');
  END IF;
END
$run$;

SELECT public.t4943sm_ok(
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1777_brand_reach_refresh'
          AND command = 'SELECT public.issue_1777_refresh_brand_reach_batch(60);')
  OR NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1777_brand_reach_refresh'),
  'KICK-4 the brand reach refresh job and its batch of 60 are untouched');

ROLLBACK;
