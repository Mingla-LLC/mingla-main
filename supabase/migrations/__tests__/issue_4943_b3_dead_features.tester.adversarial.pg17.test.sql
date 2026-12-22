-- #4943 tester, adversarial: B3 cron trims (20290311004943) and dead-feature
-- removal M1 (20290311014943), on the fully replayed PG17 schema.
--
-- What the implementor suites do not prove, and this one does:
--   TA-1  the kicker procedure, CALLed at top level the way pg_cron runs it,
--         queues the same 8 requests in the same order with the same bodies,
--         headers and timeouts; inside a transaction block it is refused
--         (its per-kick COMMIT is real, not decorative)
--   TA-2  the at-commit trial-run trigger: a rolled-back insert kicks nothing;
--         an insert at the 4-run cap stays queued with no kick; a 2-row insert
--         with free slots gets exactly one kick per run; a tick that runs while
--         the inserting transaction is still open does not kick the run again
--   TA-3  job 15 guard: a paused system run due for resume and an open drift
--         event each let recovery run; a paused run not yet due and a handled
--         event do not; a stuck running run is still reaped by the real reaper
--   TA-4  no function body in ANY schema, no policy, no view and no cron
--         command still names a table M1 dropped; group-table policies name
--         none of them either
--   TA-5  group tables still work for a member through RLS (votes, saved
--         cards, RSVPs, swipe states, presence) and stay closed to a stranger
--   TA-6  the #1647 archive guard: re-applying M1 with a populated
--         _archive_card_pool and no manifest row, or a manifest with the wrong
--         row count, refuses and drops nothing; a matching manifest drops it
--
-- MINGLA-INVARIANT: I-4943-KICKER-ORDER | issue #4943 | CALL private.issue_4943_minutely_kickers() queues exactly eight requests, in this order: notify-outbox-drain, event-cover-video-reaper, rsvp-notify, brand-people-export-worker, venue-order-escalation-sweep, offering-invite-dispatch, brand-group-files, door-pay-code, with their pre-B3 bodies and timeouts.
-- MINGLA-INVARIANT: I-4943-ARCHIVE-EXPORT-BEFORE-DROP | issue #4943 | M1 never drops a populated _archive_card_pool or _archive_card_pool_stops unless issue_1647_archive_export_manifest records the same row count.
--
-- FAILS-ON-REVERT: with the old DO-block job TA-1 finds no procedure; without
-- the trigger TA-2c finds the runs still queued; without the M1 policy rewrite
-- TA-4 finds boards-era names; without the archive guard TA-6 sees the table
-- dropped with no manifest.
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink;
SET client_min_messages = warning;

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'T4943TA FAIL: %', p_label; END IF;
  RAISE WARNING 'PASS %', p_label;
END $f$;

-- ── TA-1: the kicker procedure at top level ────────────────────────────────
DO $ta1$
DECLARE
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user, current_setting('port'));
  v_rows jsonb;
  v_err text;
  v_expected jsonb := jsonb_build_array(
    jsonb_build_array('/functions/v1/notify-outbox-drain', 30000, '{}'),
    jsonb_build_array('/functions/v1/event-cover-video-reaper', 60000, '{}'),
    jsonb_build_array('/functions/v1/rsvp-notify', 30000, '{}'),
    jsonb_build_array('/functions/v1/brand-people-export-worker', 5000, '{}'),
    jsonb_build_array('/functions/v1/venue-order-escalation-sweep', 30000, '{}'),
    jsonb_build_array('/functions/v1/offering-invite-dispatch', 30000, '{"mode": "wizard_worker"}'),
    jsonb_build_array('/functions/v1/brand-group-files', 25000, '{"action": "provision_pending"}'),
    jsonb_build_array('/functions/v1/door-pay-code', 55000, '{"action": "sweep"}'));
  i int;
BEGIN
  PERFORM dblink_connect('t4943ta', v_conn);
  PERFORM dblink_exec('t4943ta', $s$
    CREATE TABLE public.t4943ta_log (seq bigserial, url text, body text, headers jsonb, timeout_ms int);
    CREATE TABLE public.t4943ta_made_secret (id uuid);
    INSERT INTO public.t4943ta_made_secret SELECT vault.create_secret('http://t4943ta.invalid', 'supabase_url')
      WHERE NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'supabase_url');
    INSERT INTO public.t4943ta_made_secret SELECT vault.create_secret('t4943ta-key', 'service_role_key')
      WHERE NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key');
    CREATE FUNCTION public.t4943ta_trap() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN
      INSERT INTO public.t4943ta_log(url, body, headers, timeout_ms)
        VALUES (NEW.url, convert_from(NEW.body, 'UTF8'), NEW.headers, NEW.timeout_milliseconds);
      RETURN NEW;
    END $f$;
    CREATE TRIGGER t4943ta_trap BEFORE INSERT ON net.http_request_queue
      FOR EACH ROW EXECUTE FUNCTION public.t4943ta_trap();
  $s$);

  PERFORM dblink_exec('t4943ta', 'CALL private.issue_4943_minutely_kickers()');
  SELECT t INTO v_rows FROM dblink('t4943ta',
    $q$SELECT COALESCE(jsonb_agg(jsonb_build_object('url', url, 'body', body, 'auth', headers ? 'Authorization' OR headers ? 'authorization', 'timeout_ms', timeout_ms) ORDER BY seq), '[]'::jsonb)::text FROM public.t4943ta_log$q$) AS r(t jsonb);

  -- Inside an explicit transaction block the per-kick COMMIT must be refused.
  BEGIN
    PERFORM dblink_exec('t4943ta', 'BEGIN; CALL private.issue_4943_minutely_kickers(); COMMIT;');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM dblink_exec('t4943ta', 'ROLLBACK');

  PERFORM dblink_exec('t4943ta', $s$
    DROP TRIGGER t4943ta_trap ON net.http_request_queue;
    DROP FUNCTION public.t4943ta_trap();
    DELETE FROM net.http_request_queue WHERE url LIKE 'http://t4943ta.invalid%';
    DELETE FROM vault.secrets WHERE id IN (SELECT id FROM public.t4943ta_made_secret);
    DROP TABLE public.t4943ta_log;
    DROP TABLE public.t4943ta_made_secret;
  $s$);
  PERFORM dblink_disconnect('t4943ta');

  PERFORM pg_temp.ok('TA-1a CALL queues exactly 8 requests: ' || jsonb_array_length(v_rows), jsonb_array_length(v_rows) = 8);
  FOR i IN 0..7 LOOP
    PERFORM pg_temp.ok(format('TA-1b kick %s is %s with its pre-B3 timeout, body and auth header', i + 1, v_expected->i->>0),
      (v_rows->i->>'url') LIKE '%' || (v_expected->i->>0)
      AND (v_rows->i->>'timeout_ms')::int = (v_expected->i->>1)::int
      AND (v_rows->i->>'body')::jsonb = (v_expected->i->>2)::jsonb
      AND (v_rows->i->>'auth')::boolean);
  END LOOP;
  PERFORM pg_temp.ok('TA-1c the job command is the CALL and nothing else',
    (SELECT command FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers') = 'CALL private.issue_4943_minutely_kickers();');
  PERFORM pg_temp.ok('TA-1d inside a transaction block the procedure is refused (its COMMITs are real): ' || COALESCE(v_err, '<no error>'),
    v_err ILIKE '%invalid transaction termination%');
  PERFORM pg_temp.ok('TA-1e cron.use_background_workers is off and can only change at server start',
    current_setting('cron.use_background_workers', true) = 'off'
    AND (SELECT context FROM pg_settings WHERE name = 'cron.use_background_workers') = 'postmaster');
END
$ta1$;

-- ── TA-2: the at-commit trial-run trigger, across real sessions ────────────
DO $ta2$
DECLARE
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user, current_setting('port'));
  c_city text := '4943ad00-0000-4000-a000-0000000000';
  c_run text := '4943ad00-0000-4000-f000-0000000000';
  v_kicks jsonb;
  v_status jsonb;
BEGIN
  PERFORM dblink_connect('t4943ta_a', v_conn);
  PERFORM dblink_connect('t4943ta_b', v_conn);
  PERFORM dblink_exec('t4943ta_a', format($s$
    CREATE TABLE public.t4943ta_made_secret (id uuid);
    INSERT INTO public.t4943ta_made_secret SELECT vault.create_secret('t4943ta-key', 'service_role_key')
      WHERE NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key');
    CREATE TABLE public.t4943ta_parked AS
      SELECT id, status FROM public.place_intelligence_runs
       WHERE status IN ('pending', 'queued', 'running', 'paused', 'cancelling');
    UPDATE public.place_intelligence_runs SET status = 'complete'
     WHERE id IN (SELECT id FROM public.t4943ta_parked);
    INSERT INTO public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng,
      bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, status)
    SELECT (%1$L || lpad(g::text, 2, '0'))::uuid, 'gp-4943ta-' || g, 'TA ' || g, 'Testland', 'TL', g, g, g, g, g + 0.5, g + 0.5, 'draft'
      FROM generate_series(1, 12) g;
  $s$, c_city));

  -- a) A queued insert that rolls back kicks nothing.
  PERFORM dblink_exec('t4943ta_a', format($s$
    BEGIN;
    INSERT INTO public.place_intelligence_runs (id, city_id, city_name, mode, total_count, status,
      estimated_cost_usd, estimated_minutes, prompt_version, model)
    VALUES ((%1$L || '01')::uuid, (%2$L || '01')::uuid, 'TA 1', 'remainder', 5, 'queued', 1, 1, 'v4', 'm');
    ROLLBACK;
  $s$, c_run, c_city));

  -- b) At the cap (4 running) a queued insert stays queued and is not kicked.
  PERFORM dblink_exec('t4943ta_a', format($s$
    INSERT INTO public.place_intelligence_runs (id, city_id, city_name, mode, total_count, status,
      estimated_cost_usd, estimated_minutes, prompt_version, model, started_at, last_kicked_at, last_heartbeat_at, last_progress_at)
    SELECT (%1$L || lpad(g::text, 2, '0'))::uuid, (%2$L || lpad(g::text, 2, '0'))::uuid, 'TA ' || g, 'remainder', 5, 'running',
           1, 1, 'v4', 'm', now(), now(), now(), now()
      FROM generate_series(2, 5) g;
    INSERT INTO public.place_intelligence_runs (id, city_id, city_name, mode, total_count, status,
      estimated_cost_usd, estimated_minutes, prompt_version, model)
    VALUES ((%1$L || '06')::uuid, (%2$L || '06')::uuid, 'TA 6', 'remainder', 5, 'queued', 1, 1, 'v4', 'm');
  $s$, c_run, c_city));

  -- c) With free slots, one statement inserting two queued runs: one kick each.
  PERFORM dblink_exec('t4943ta_a', format($s$
    UPDATE public.place_intelligence_runs SET status = 'complete'
     WHERE id::text LIKE '4943ad00-%%' AND status IN ('running', 'queued');
    INSERT INTO public.place_intelligence_runs (id, city_id, city_name, mode, total_count, status,
      estimated_cost_usd, estimated_minutes, prompt_version, model)
    VALUES ((%1$L || '07')::uuid, (%2$L || '07')::uuid, 'TA 7', 'remainder', 5, 'queued', 1, 1, 'v4', 'm'),
           ((%1$L || '08')::uuid, (%2$L || '08')::uuid, 'TA 8', 'remainder', 5, 'queued', 1, 1, 'v4', 'm');
  $s$, c_run, c_city));

  -- d) The minute tick runs while the inserting transaction is still open
  --    (its trigger has already promoted and kicked): no second kick, then or after.
  PERFORM dblink_exec('t4943ta_a', format($s$
    BEGIN;
    INSERT INTO public.place_intelligence_runs (id, city_id, city_name, mode, total_count, status,
      estimated_cost_usd, estimated_minutes, prompt_version, model)
    VALUES ((%1$L || '09')::uuid, (%2$L || '09')::uuid, 'TA 9', 'remainder', 5, 'queued', 1, 1, 'v4', 'm');
    SET CONSTRAINTS public.issue_4943_kick_new_trial_run IMMEDIATE;
  $s$, c_run, c_city));
  PERFORM dblink_exec('t4943ta_b', 'DO $x$ BEGIN PERFORM public.tg_kick_pending_trial_runs(); END $x$');
  PERFORM dblink_exec('t4943ta_a', 'COMMIT');
  PERFORM dblink_exec('t4943ta_b', 'DO $x$ BEGIN PERFORM public.tg_kick_pending_trial_runs(); END $x$');

  SELECT t INTO v_kicks FROM dblink('t4943ta_a', format($q$
    SELECT COALESCE(jsonb_object_agg(r, n), '{}'::jsonb)::text FROM (
      SELECT right(convert_from(body, 'UTF8')::jsonb->>'run_id', 2) AS r, count(*) AS n
        FROM net.http_request_queue
       WHERE url LIKE '%%/functions/v1/run-place-intelligence-trial'
         AND convert_from(body, 'UTF8')::jsonb->>'run_id' LIKE %L
       GROUP BY 1) k
  $q$, '4943ad00-0000-4000-f000-%')) AS x(t jsonb);
  SELECT t INTO v_status FROM dblink('t4943ta_a', $q$
    SELECT jsonb_object_agg(right(id::text, 2), status)::text FROM public.place_intelligence_runs WHERE id::text LIKE '4943ad00-%'
  $q$) AS x(t jsonb);

  -- Cleanup (the suite database is reset, but leave it as found).
  PERFORM dblink_exec('t4943ta_a', $s$
    DELETE FROM net.http_request_queue
     WHERE url LIKE '%/functions/v1/run-place-intelligence-trial' AND convert_from(body, 'UTF8') LIKE '%4943ad00-%';
    DELETE FROM public.place_intelligence_runs WHERE id::text LIKE '4943ad00-%';
    DELETE FROM public.seeding_cities WHERE id::text LIKE '4943ad00-%';
    UPDATE public.place_intelligence_runs r SET status = p.status FROM public.t4943ta_parked p WHERE r.id = p.id;
    DELETE FROM vault.secrets WHERE id IN (SELECT id FROM public.t4943ta_made_secret);
    DROP TABLE public.t4943ta_parked;
    DROP TABLE public.t4943ta_made_secret;
  $s$);
  PERFORM dblink_disconnect('t4943ta_a');
  PERFORM dblink_disconnect('t4943ta_b');

  PERFORM pg_temp.ok('TA-2a a rolled-back queued insert kicks nothing: ' || v_kicks::text,
    NOT (v_kicks ? '01') AND NOT (v_status ? '01'));
  PERFORM pg_temp.ok('TA-2b at the 4-run cap a queued insert is not promoted or kicked: ' || v_status::text,
    NOT (v_kicks ? '06') AND v_status->>'06' = 'complete');
  PERFORM pg_temp.ok('TA-2c two queued runs inserted together with free slots: both promoted, one kick each',
    (v_kicks->>'07')::int = 1 AND (v_kicks->>'08')::int = 1
    AND v_status->>'07' = 'running' AND v_status->>'08' = 'running');
  PERFORM pg_temp.ok('TA-2d a tick during and after the inserting transaction does not kick the run a second time',
    (v_kicks->>'09')::int = 1 AND v_status->>'09' = 'running');
END
$ta2$;

BEGIN;

-- ── TA-3: job 15 guard, with the real recovery functions ───────────────────
UPDATE public.place_intelligence_runs SET status = 'complete'
 WHERE status IN ('pending', 'queued', 'running', 'paused', 'cancelling');
UPDATE public.place_drift_queue_events SET handled_at = now() WHERE handled_at IS NULL;
INSERT INTO public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, status)
VALUES ('4943ad01-0000-4000-a000-000000000001', 'gp-4943ta3-1', 'TA3 One', 'Testland', 'TL', 20, 20, 20, 20, 20.5, 20.5, 'draft'),
       ('4943ad01-0000-4000-a000-000000000002', 'gp-4943ta3-2', 'TA3 Two', 'Testland', 'TL', 21, 21, 21, 21, 21.5, 21.5, 'draft');

-- A stuck running run (no progress for 31 minutes, fresh enough kick): the real
-- reaper must still pause it.
INSERT INTO public.place_intelligence_runs (id, city_id, city_name, mode, total_count, processed_count, status,
  estimated_cost_usd, estimated_minutes, prompt_version, model, started_at, last_progress_at, last_progress_count,
  last_kicked_at, last_heartbeat_at)
VALUES ('4943ad01-0000-4000-f000-000000000001', '4943ad01-0000-4000-a000-000000000001', 'TA3 One', 'remainder',
  10, 3, 'running', 1, 1, 'v4', 'm', now() - interval '2 hours', now() - interval '31 minutes', 3, now(), now());
SELECT public.tg_kick_pending_trial_runs();
SELECT pg_temp.ok('TA-3a a stuck running run is still reaped (paused, stalled_no_progress)',
  (SELECT status = 'paused' AND error_reason = 'stalled_no_progress'
     FROM public.place_intelligence_runs WHERE id = '4943ad01-0000-4000-f000-000000000001'));

CREATE TEMP TABLE t4943ta_trap (at timestamptz DEFAULT clock_timestamp());
GRANT ALL ON t4943ta_trap TO PUBLIC;
CREATE OR REPLACE FUNCTION public.place_intel_reap_stalled_runs()
RETURNS integer LANGUAGE plpgsql SET search_path TO 'public' AS $f$
BEGIN
  INSERT INTO pg_temp.t4943ta_trap DEFAULT VALUES;
  RETURN 0;
END $f$;

-- The run reaped above is paused by the reaper (error_reason stalled_no_progress),
-- not a provider pause, so it must not count as work.
SELECT public.tg_kick_pending_trial_runs();
SELECT pg_temp.ok('TA-3b a run paused for no progress is not work: recovery skipped',
  (SELECT count(*) FROM t4943ta_trap) = 0);

-- A provider-paused system run NOT yet due for resume: still idle.
UPDATE public.place_intelligence_runs
   SET mode = 'drift_reeval', sample_size = 1, error_reason = 'review_provider_out_of_credits', next_auto_resume_at = now() + interval '1 hour'
 WHERE id = '4943ad01-0000-4000-f000-000000000001';
SELECT public.tg_kick_pending_trial_runs();
SELECT pg_temp.ok('TA-3c a provider-paused run not yet due: recovery skipped', (SELECT count(*) FROM t4943ta_trap) = 0);

-- The same run once due: recovery runs.
UPDATE public.place_intelligence_runs SET next_auto_resume_at = now() - interval '1 minute'
 WHERE id = '4943ad01-0000-4000-f000-000000000001';
SELECT public.tg_kick_pending_trial_runs();
SELECT pg_temp.ok('TA-3d a provider-paused system run due for resume: recovery runs', (SELECT count(*) FROM t4943ta_trap) = 1);
UPDATE public.place_intelligence_runs SET status = 'complete' WHERE id = '4943ad01-0000-4000-f000-000000000001';

-- An open drift event: recovery runs; once handled: idle again.
INSERT INTO public.place_drift_queue_events (id, place_id, city_id, drift_kind, outcome)
OVERRIDING SYSTEM VALUE
VALUES (-49430001, gen_random_uuid(), '4943ad01-0000-4000-a000-000000000002', 'ta', 'skipped_active_run');
-- Keep the requeue step from creating a run: it is guarded by provider health and
-- the daily cap; the trap only records that recovery was entered.
SELECT public.tg_kick_pending_trial_runs();
SELECT pg_temp.ok('TA-3e an open drift event: recovery runs', (SELECT count(*) FROM t4943ta_trap) = 2);
UPDATE public.place_drift_queue_events SET handled_at = now() WHERE id = -49430001;
SELECT public.tg_kick_pending_trial_runs();
SELECT pg_temp.ok('TA-3f the event handled: idle again', (SELECT count(*) FROM t4943ta_trap) = 2);

ROLLBACK;

-- ── TA-4: nothing anywhere still names a dropped table ─────────────────────
CREATE TEMP TABLE t4943ta_dropped(name text PRIMARY KEY);
INSERT INTO t4943ta_dropped VALUES
  ('leaderboard_presence'), ('seed_map_presence'), ('user_taste_matches'), ('tag_along_requests'),
  ('board_threads'), ('board_typing_indicators'), ('board_cards'), ('user_location_history'),
  ('_backup_user_sessions'), ('_backup_profiles'), ('_backup_messages'), ('_backup_friends'),
  ('_orch_0588_dead_cards_backup'), ('_orch_0588_dead_stops_backup'), ('_archive_orch_0734_signal_anchors'),
  ('admin_backfill_log_archive_orch_0671'), ('_archive_card_pool_stops'), ('_archive_card_pool');

SELECT pg_temp.ok('TA-4a no function or procedure in any schema names a dropped table: ' || COALESCE((
    SELECT string_agg(DISTINCT n.nspname || '.' || p.proname || '->' || d.name, ', ')
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN t4943ta_dropped d ON p.prosrc ~ ('\m' || d.name || '\M')
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND p.proname NOT IN ('audit_overbroad_table_grants', 'issue_1647_drop_expired_archives', 'issue_1647_record_archive_export')), 'none'),
  NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN t4943ta_dropped d ON p.prosrc ~ ('\m' || d.name || '\M')
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND p.proname NOT IN ('audit_overbroad_table_grants', 'issue_1647_drop_expired_archives', 'issue_1647_record_archive_export')));
SELECT pg_temp.ok('TA-4b no policy, view or cron command names a dropped table',
  NOT EXISTS (SELECT 1 FROM pg_policies p JOIN t4943ta_dropped d
               ON coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '') ~ ('\m' || d.name || '\M'))
  AND NOT EXISTS (SELECT 1 FROM pg_views v JOIN t4943ta_dropped d ON v.definition ~ ('\m' || d.name || '\M')
                   WHERE v.schemaname NOT IN ('pg_catalog', 'information_schema'))
  AND NOT EXISTS (SELECT 1 FROM pg_matviews v JOIN t4943ta_dropped d ON v.definition ~ ('\m' || d.name || '\M'))
  AND NOT EXISTS (SELECT 1 FROM cron.job j JOIN t4943ta_dropped d ON j.command ~ ('\m' || d.name || '\M')));
SELECT pg_temp.ok('TA-4c the live group tables keep their realtime publication entries',
  (SELECT count(*) FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
    AND tablename IN ('board_saved_cards', 'board_votes', 'board_card_rsvps', 'board_participant_presence',
                      'collaboration_sessions', 'collaboration_invites', 'session_participants')) = 7);
SELECT pg_temp.ok('TA-4d GPS collection kept: user_map_settings exists with RLS on',
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.user_map_settings'::regclass));

-- ── TA-5: group tables for a member and a stranger, through RLS ────────────
BEGIN;
DO $realtime_stub$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    ALTER TABLE public.collaboration_sessions DISABLE TRIGGER tr_collaboration_sessions_broadcast_session_updated;
  END IF;
END $realtime_stub$;
DELETE FROM public.app_config WHERE config_key = 'global_plus_access';
INSERT INTO public.app_config(config_key, config_value) VALUES ('global_plus_access', 'true');

CREATE TEMP TABLE k4943ta(tag text PRIMARY KEY, id uuid NOT NULL);
GRANT ALL ON k4943ta TO PUBLIC;
CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM k4943ta WHERE tag = p_tag $f$;
CREATE FUNCTION pg_temp.run_as(p_tag text, p_sql text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE r bigint; v uuid := pg_temp.u(p_tag);
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  BEGIN
    EXECUTE p_sql INTO r;
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN
    r := -1;   -- refused by RLS
  END;
  PERFORM set_config('role', 'postgres', true);
  RETURN r;
END $f$;

DO $fixture$
DECLARE v_tag text; v_id uuid; r jsonb;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['a', 'b', 'x'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users(id, email) VALUES (v_id, 'ta-' || v_tag || '-' || v_id || '@example.test');
    INSERT INTO public.profiles(id, email, first_name, display_name)
      VALUES (v_id, 'ta-' || v_tag || '-' || v_id || '@example.test', initcap(v_tag), initcap(v_tag))
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO k4943ta VALUES (v_tag, v_id);
  END LOOP;
  INSERT INTO public.friends(user_id, friend_user_id, status) VALUES
    (pg_temp.u('a'), pg_temp.u('b'), 'accepted'), (pg_temp.u('b'), pg_temp.u('a'), 'accepted');
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u('a')::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('a'), 'role', 'authenticated')::text, true);
  r := public.create_group_chat('TA crew', ARRAY[pg_temp.u('b')]);
  INSERT INTO k4943ta VALUES ('s', (r->>'sessionId')::uuid);
  INSERT INTO k4943ta VALUES ('conv', (r->>'conversationId')::uuid);
END $fixture$;

SELECT pg_temp.ok('TA-5a create_group_chat: a live group with its group conversation and both members',
  (SELECT status FROM public.collaboration_sessions WHERE id = pg_temp.u('s')) = 'active'
  AND pg_temp.u('conv') IS NOT NULL
  AND (SELECT count(*) FROM public.session_participants WHERE session_id = pg_temp.u('s') AND has_accepted) = 2);

-- Saved cards are written by the swipe trigger or the service role only
-- (bsc_insert_trigger_or_service_only); write it that way, then read it as a member.
INSERT INTO public.board_saved_cards(session_id, experience_id, card_data, saved_by)
VALUES (pg_temp.u('s'), 'ta-card', '{"title":"TA"}', pg_temp.u('b'));
SELECT pg_temp.ok('TA-5b a member reads the group saved card through RLS',
  pg_temp.run_as('a', format('SELECT count(*) FROM public.board_saved_cards WHERE session_id = %L', pg_temp.u('s'))) = 1);
INSERT INTO k4943ta SELECT 'card', id FROM public.board_saved_cards WHERE session_id = pg_temp.u('s') AND experience_id = 'ta-card';

SELECT pg_temp.ok('TA-5c a member votes on the saved card through RLS (session insert policy) and reads it',
  pg_temp.run_as('a', format($q$WITH i AS (INSERT INTO public.board_votes(session_id, saved_card_id, user_id, vote_type)
     VALUES (%L, %L, %L, 'up') RETURNING 1) SELECT count(*) FROM i$q$, pg_temp.u('s'), pg_temp.u('card'), pg_temp.u('a'))) = 1
  AND pg_temp.run_as('b', format('SELECT count(*) FROM public.board_votes WHERE session_id = %L', pg_temp.u('s'))) = 1);
SELECT pg_temp.ok('TA-5d the vote upsert path (update own vote) works for the voter',
  pg_temp.run_as('a', format($q$WITH u AS (UPDATE public.board_votes SET vote_type = 'down'
     WHERE session_id = %L AND user_id = %L RETURNING 1) SELECT count(*) FROM u$q$, pg_temp.u('s'), pg_temp.u('a'))) = 1);

SELECT pg_temp.ok('TA-5e a member RSVPs, records a swipe state and presence through RLS',
  pg_temp.run_as('b', format($q$WITH i AS (INSERT INTO public.board_card_rsvps(session_id, saved_card_id, user_id, rsvp_status)
     VALUES (%L, %L, %L, 'attending') RETURNING 1) SELECT count(*) FROM i$q$, pg_temp.u('s'), pg_temp.u('card'), pg_temp.u('b'))) = 1
  AND pg_temp.run_as('b', format($q$WITH i AS (INSERT INTO public.board_user_swipe_states(session_id, user_id, experience_id, swipe_state)
     VALUES (%L, %L, 'ta-card', 'swiped_right') RETURNING 1) SELECT count(*) FROM i$q$, pg_temp.u('s'), pg_temp.u('b'))) = 1
  AND pg_temp.run_as('b', format($q$WITH i AS (INSERT INTO public.board_participant_presence(session_id, user_id, is_online)
     VALUES (%L, %L, true) ON CONFLICT (session_id, user_id) DO UPDATE SET is_online = true, last_seen_at = now()
     RETURNING 1) SELECT count(*) FROM i$q$, pg_temp.u('s'), pg_temp.u('b'))) = 1);
SELECT pg_temp.ok('TA-5f the other member sees the saved card, the RSVP and the presence row',
  pg_temp.run_as('a', format('SELECT count(*) FROM public.board_saved_cards WHERE session_id = %L', pg_temp.u('s'))) = 1
  AND pg_temp.run_as('a', format('SELECT count(*) FROM public.board_card_rsvps WHERE session_id = %L', pg_temp.u('s'))) = 1
  AND pg_temp.run_as('a', format('SELECT count(*) FROM public.board_participant_presence WHERE session_id = %L AND user_id = %L AND is_online', pg_temp.u('s'), pg_temp.u('b'))) = 1);
SELECT pg_temp.ok('TA-5g a stranger sees none of the group rows (votes, cards, RSVPs, presence)',
  COALESCE(pg_temp.run_as('x', format('SELECT count(*) FROM public.board_votes WHERE session_id = %L', pg_temp.u('s'))), 0) = 0
  AND COALESCE(pg_temp.run_as('x', format('SELECT count(*) FROM public.board_saved_cards WHERE session_id = %L', pg_temp.u('s'))), 0) = 0
  AND COALESCE(pg_temp.run_as('x', format('SELECT count(*) FROM public.board_card_rsvps WHERE session_id = %L', pg_temp.u('s'))), 0) = 0
  AND COALESCE(pg_temp.run_as('x', format('SELECT count(*) FROM public.board_participant_presence WHERE session_id = %L', pg_temp.u('s'))), 0) = 0);

-- Session lifecycle writes still pass every trigger on collaboration_sessions.
UPDATE public.collaboration_sessions SET status = 'completed' WHERE id = pg_temp.u('s');
UPDATE public.collaboration_sessions SET status = 'archived', archived_at = now() WHERE id = pg_temp.u('s')
  AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
              AND table_name = 'collaboration_sessions' AND column_name = 'archived_at');
SELECT pg_temp.ok('TA-5h completing and archiving the session pass every collaboration_sessions trigger',
  (SELECT status FROM public.collaboration_sessions WHERE id = pg_temp.u('s')) IN ('completed', 'archived'));
SELECT pg_temp.ok('TA-5i no trigger on collaboration_sessions calls a function that names a dropped table',
  NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid JOIN t4943ta_dropped d ON p.prosrc ~ ('\m' || d.name || '\M')
               WHERE t.tgrelid = 'public.collaboration_sessions'::regclass AND NOT t.tgisinternal));
ROLLBACK;

-- ── TA-6: the #1647 export-then-drop guard in M1 ───────────────────────────
BEGIN;
CREATE TABLE public._archive_card_pool (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), note text);
INSERT INTO public._archive_card_pool(note) VALUES ('ta-1'), ('ta-2');
DELETE FROM public.issue_1647_archive_export_manifest WHERE table_name IN ('_archive_card_pool', '_archive_card_pool_stops');

-- 6a: no manifest row.
SAVEPOINT ta6a;
\set ON_ERROR_STOP off
\ir ../20290311014943_issue_4943_dead_features_m1.sql
\set ON_ERROR_STOP on
ROLLBACK TO SAVEPOINT ta6a;
SELECT pg_temp.ok('TA-6a no export on record: M1 refuses and _archive_card_pool survives (' || :'LAST_ERROR_MESSAGE' || ')',
  :'LAST_ERROR_MESSAGE' LIKE '%_archive_card_pool holds 2 rows but the export manifest records no export%'
  AND to_regclass('public._archive_card_pool') IS NOT NULL);

-- 6b: a stale manifest (wrong row count).
INSERT INTO public.issue_1647_archive_export_manifest(table_name, row_count, byte_count, sha256, destination)
VALUES ('_archive_card_pool', 1, 10, repeat('a', 64), 'ta://stale');
SAVEPOINT ta6b;
\set ON_ERROR_STOP off
\ir ../20290311014943_issue_4943_dead_features_m1.sql
\set ON_ERROR_STOP on
ROLLBACK TO SAVEPOINT ta6b;
SELECT pg_temp.ok('TA-6b a stale export (1 recorded, 2 live): M1 refuses and the table survives',
  :'LAST_ERROR_MESSAGE' LIKE '%_archive_card_pool holds 2 rows but the export manifest records 1%'
  AND to_regclass('public._archive_card_pool') IS NOT NULL);

-- 6c: a matching manifest lets M1 drop it.
UPDATE public.issue_1647_archive_export_manifest SET row_count = 2 WHERE table_name = '_archive_card_pool';
\ir ../20290311014943_issue_4943_dead_features_m1.sql
SELECT pg_temp.ok('TA-6c with a matching export on record M1 drops the archive', to_regclass('public._archive_card_pool') IS NULL);
ROLLBACK;
