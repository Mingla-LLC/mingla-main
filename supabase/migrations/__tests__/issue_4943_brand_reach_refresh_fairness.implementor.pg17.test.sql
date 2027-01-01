\set ON_ERROR_STOP on
-- #4943: the brand circle reach refresh batch serves every brand in turn.
--
-- The batch used to order ready-but-expiring scopes by COALESCE(dirty_at,
-- expires_at). dirty_at is never cleared after a refresh, so a fixed set of
-- brands with the oldest dirty_at won every run and the rest expired for
-- hours. 20290228014943 orders dirty/failed scopes by dirty_at and ready scopes
-- by expires_at, raises the limit ceiling to 80 and runs the cron job at 60.
--
-- Time is simulated: each "minute" shifts every seeded timestamp back one
-- minute, then runs the batch as its own top-level statement (so the batch's
-- statement_timestamp() and its 8 s statement_timeout are per run).
--   S1  the pre-fix ordering starves brands (proves the suite reproduces the bug)
--   S2  the new ordering, overloaded at batch(20): 150 brands (300 scopes) are
--       each refreshed exactly once in 15 runs and exactly twice in 30
--   S3  dirty scopes, then failed, still go first; the remaining slots go to
--       the ready scopes closest to expiry, not the oldest dirty_at
--   S4  capacity: 131 brands with batch(60) never leave a scope expired
--   S5  p_limit 80 is accepted, 0 and 81 are rejected
--   S6  cron job issue_1777_brand_reach_refresh runs batch(60)
-- MINGLA-INVARIANT: I-4943-BR-2 | issue #4943 | issue_1777_refresh_brand_reach_batch orders dirty/failed scopes by dirty_at and ready scopes by expires_at (never by the stale dirty_at), so every brand is refreshed in turn; p_limit is capped at 80 and the every-minute cron job runs batch(60).
BEGIN;
-- The refresh path re-creates its ON COMMIT DROP temp tables on every call;
-- keep their "already exists" notices out of the log.
SET LOCAL client_min_messages=warning;

-- A suite that deletes a brand with session_replication_role=replica skips the
-- ON DELETE CASCADE, so a state row the every-minute refresh cron wrote for that
-- brand can outlive it. t4943_seed updates every state row twice in this
-- transaction, and the second update re-checks the foreign key of a row this
-- transaction already wrote, so drop such orphans first (rolled back below).
DELETE FROM public.brand_reach_refresh_state s WHERE NOT EXISTS(SELECT 1 FROM public.brands b WHERE b.id=s.brand_id);
INSERT INTO auth.users(id) VALUES('49431000-0000-4000-8000-000000000000');
INSERT INTO public.creator_accounts(id,email) VALUES('49431000-0000-4000-8000-000000000000','fairness-4943@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at)
SELECT ('49431000-1000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'49431000-0000-4000-8000-000000000000',
       'Fairness Brand '||i,'issue-4943-fair-'||i,'USD',now(),now()
FROM generate_series(1,150) i;
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
DO $flags$
BEGIN
  IF (SELECT count(*) FROM public.feature_flags WHERE is_enabled AND flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1'))<>4 THEN
    RAISE EXCEPTION 'setup: brand circle flags missing';
  END IF;
END;
$flags$;
SELECT public.issue_4943_drain_brand_reach_queue(50000);

CREATE TEMP TABLE t4943_fair_brand(i integer PRIMARY KEY,brand_id uuid NOT NULL UNIQUE) ON COMMIT DROP;
INSERT INTO t4943_fair_brand SELECT i,('49431000-1000-4000-8000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,150) i;
CREATE TEMP TABLE t4943_fair_seen(run integer,brand_id uuid,scope text,generation_id uuid,PRIMARY KEY(brand_id,scope,generation_id)) ON COMMIT DROP;
CREATE TEMP TABLE t4943_fair_expired(run integer,expired integer) ON COMMIT DROP;
CREATE TEMP TABLE t4943_fair_run(n integer NOT NULL) ON COMMIT DROP;
INSERT INTO t4943_fair_run VALUES(0);

-- Seed: brands 1..p_brands get both scopes READY with a sentinel generation,
-- expiry staggered by brand (lower i expires first) and an old dirty_at in the
-- OPPOSITE order (lower i was dirtied most recently). Every other state row is
-- disabled so nothing else competes. p_spread_seconds=0 puts every scope
-- 15 minutes past expiry; otherwise expiries are spread over the next
-- p_spread_seconds (a steady state).
CREATE FUNCTION pg_temp.t4943_seed(p_brands integer,p_spread_seconds integer) RETURNS void LANGUAGE plpgsql AS $seed$
DECLARE v_t timestamptz:=statement_timestamp(); v_n integer:=p_brands*2;
BEGIN
  DELETE FROM public.brand_reach_dirty_queue;
  UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL WHERE singleton;
  UPDATE public.brand_reach_refresh_state SET
    followers_status='disabled',followers_member_count=NULL,followers_truth_digest=NULL,
    extended_status='disabled',extended_member_count=NULL,extended_truth_digest=NULL;
  INSERT INTO public.brand_reach_refresh_state(brand_id,followers_status,extended_status)
  SELECT brand_id,'disabled','disabled' FROM t4943_fair_brand ON CONFLICT(brand_id) DO NOTHING;
  UPDATE public.brand_reach_refresh_state s SET
    followers_status='ready',followers_generation_id='00000000-0000-4000-8000-000000004943',followers_member_count=0,followers_truth_digest='\x00'::bytea,
    followers_dirty_at=v_t-interval '30 days'+(p_brands+1-b.i)*interval '1 minute',
    followers_refreshed_at=v_t-interval '20 minutes',
    followers_expires_at=CASE WHEN p_spread_seconds=0 THEN v_t-interval '15 minutes'+b.i*interval '1 second'
                              ELSE v_t+((2*b.i-1)*p_spread_seconds/v_n::numeric)*interval '1 second' END,
    extended_status='ready',extended_generation_id='00000000-0000-4000-8000-000000004943',extended_member_count=0,extended_truth_digest='\x00'::bytea,
    extended_dirty_at=v_t-interval '30 days'+(p_brands+1-b.i)*interval '1 minute'+interval '30 seconds',
    extended_refreshed_at=v_t-interval '20 minutes',
    extended_expires_at=CASE WHEN p_spread_seconds=0 THEN v_t-interval '15 minutes'+b.i*interval '1 second'+interval '500 milliseconds'
                             ELSE v_t+((2*b.i)*p_spread_seconds/v_n::numeric)*interval '1 second' END
  FROM t4943_fair_brand b WHERE b.brand_id=s.brand_id AND b.i<=p_brands;
  DELETE FROM t4943_fair_seen; DELETE FROM t4943_fair_expired; UPDATE t4943_fair_run SET n=0;
END;
$seed$;

-- One simulated minute: shift the clock, run the batch, record refreshes and
-- how many seeded ready scopes are expired right after the run.
CREATE FUNCTION pg_temp.t4943_minute(p_limit integer) RETURNS integer LANGUAGE plpgsql AS $minute$
DECLARE v_done integer; v_run integer;
BEGIN
  UPDATE t4943_fair_run SET n=n+1 RETURNING n INTO v_run;
  UPDATE public.brand_reach_refresh_state s SET
    followers_dirty_at=followers_dirty_at-interval '1 minute',followers_refreshed_at=followers_refreshed_at-interval '1 minute',followers_expires_at=followers_expires_at-interval '1 minute',
    extended_dirty_at=extended_dirty_at-interval '1 minute',extended_refreshed_at=extended_refreshed_at-interval '1 minute',extended_expires_at=extended_expires_at-interval '1 minute'
  FROM t4943_fair_brand b WHERE b.brand_id=s.brand_id;
  v_done:=public.issue_1777_refresh_brand_reach_batch(p_limit);
  -- #4943 B6 switch (20290415004943): a refresh now stores 24 h to 25 h, so in 30
  -- simulated minutes nothing would expire twice and the batch would never be
  -- overloaded. Shorten what this run wrote back to 5 minutes to keep the load.
  UPDATE public.brand_reach_refresh_state s SET
    followers_expires_at=CASE WHEN s.followers_expires_at>=s.followers_refreshed_at+interval '24 hours' THEN s.followers_refreshed_at+interval '5 minutes' ELSE s.followers_expires_at END,
    extended_expires_at=CASE WHEN s.extended_expires_at>=s.extended_refreshed_at+interval '24 hours' THEN s.extended_refreshed_at+interval '5 minutes' ELSE s.extended_expires_at END
  FROM t4943_fair_brand b WHERE b.brand_id=s.brand_id;
  INSERT INTO t4943_fair_seen
  SELECT v_run,s.brand_id,x.scope,x.generation_id FROM public.brand_reach_refresh_state s
  JOIN t4943_fair_brand b ON b.brand_id=s.brand_id
  CROSS JOIN LATERAL (VALUES('follower',s.followers_status,s.followers_generation_id),('extended',s.extended_status,s.extended_generation_id)) x(scope,status,generation_id)
  WHERE x.status='ready' AND x.generation_id<>'00000000-0000-4000-8000-000000004943'
  ON CONFLICT DO NOTHING;
  INSERT INTO t4943_fair_expired
  SELECT v_run,count(*) FROM public.brand_reach_refresh_state s
  JOIN t4943_fair_brand b ON b.brand_id=s.brand_id
  CROSS JOIN LATERAL (VALUES(s.followers_status,s.followers_expires_at),(s.extended_status,s.extended_expires_at)) x(status,expires_at)
  WHERE x.status='ready' AND x.expires_at<=statement_timestamp();
  RETURN v_done;
END;
$minute$;

-- S1: the pre-fix body (20290218004943, verbatim) starves brands.
SAVEPOINT s1_old_order;
CREATE OR REPLACE FUNCTION public.issue_1777_refresh_brand_reach_batch(p_limit integer DEFAULT 20)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp
AS $function$
DECLARE
  v_row record; v_done integer:=0; v_started timestamptz:=clock_timestamp(); v_opened timestamptz;
  v_redirtied timestamptz; v_writer boolean:=false; v_redirty_done boolean:=false; v_all uuid[];
BEGIN
  IF p_limit IS NULL OR p_limit<1 OR p_limit>20 THEN RAISE EXCEPTION 'circle_limit_invalid'; END IF;
  v_writer:=pg_try_advisory_xact_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0));
  IF v_writer THEN
    BEGIN
      PERFORM public.issue_4943_drain_brand_reach_queue(5000);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_brand_reach_queue_drain_failed: %',SQLSTATE;
    END;
  END IF;
  SELECT opened_at,redirtied_for INTO v_opened,v_redirtied FROM public.brand_reach_control WHERE singleton AND circuit_open;
  IF v_opened IS NOT NULL AND v_writer AND v_redirtied IS DISTINCT FROM v_opened THEN
    v_all:=array(SELECT id FROM public.brands WHERE deleted_at IS NULL ORDER BY id);
    PERFORM 1 FROM public.brand_reach_refresh_state s WHERE s.brand_id=ANY(v_all) ORDER BY s.brand_id FOR UPDATE;
    PERFORM public.issue_1777_mark_brand_reach_dirty(v_all,'both');
    v_redirty_done:=true;
  END IF;
  FOR v_row IN
    SELECT s.brand_id,x.scope FROM public.brand_reach_refresh_state s
    CROSS JOIN LATERAL (VALUES('follower',s.followers_status,s.followers_dirty_at,s.followers_expires_at),('extended',s.extended_status,s.extended_dirty_at,s.extended_expires_at)) x(scope,status,dirty_at,expires_at)
    WHERE x.status IN ('dirty','failed') OR (x.status='ready' AND x.expires_at<statement_timestamp()+interval '1 minute')
    ORDER BY CASE x.status WHEN 'dirty' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,COALESCE(x.dirty_at,x.expires_at)
    LIMIT p_limit FOR UPDATE OF s SKIP LOCKED
  LOOP
    EXIT WHEN clock_timestamp()-v_started>=interval '45 seconds';
    BEGIN
      PERFORM set_config('statement_timeout','8s',true);
      PERFORM public.issue_1777_refresh_brand_reach(v_row.brand_id,v_row.scope);
      v_done:=v_done+1;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END LOOP;
  IF v_opened IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.brand_reach_refresh_state s WHERE
      s.followers_status IN ('dirty','failed') OR s.extended_status IN ('dirty','failed') OR
      (s.followers_status='ready' AND s.followers_refreshed_at<v_opened) OR (s.extended_status='ready' AND s.extended_refreshed_at<v_opened)
  ) THEN UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL,updated_at=statement_timestamp() WHERE singleton; END IF;
  IF v_redirty_done THEN
    UPDATE public.brand_reach_control SET redirtied_for=v_opened WHERE singleton AND circuit_open AND opened_at=v_opened;
  END IF;
  RETURN v_done;
END;
$function$;
SELECT pg_temp.t4943_seed(150,0);
SELECT 'SELECT pg_temp.t4943_minute(20)' FROM generate_series(1,30) \gexec
DO $s1$
DECLARE v_starved integer; v_touched integer;
BEGIN
  SELECT count(*) INTO v_touched FROM (SELECT DISTINCT brand_id,scope FROM t4943_fair_seen) t;
  v_starved:=300-v_touched;
  PERFORM set_config('client_min_messages','notice',true);
  RAISE NOTICE 'S1 old ordering: % of 300 scopes refreshed in 30 runs, % never',v_touched,v_starved;
  IF v_starved<200 THEN RAISE EXCEPTION 'S1 FAIL: the pre-fix ordering did not reproduce the starvation (% starved)',v_starved; END IF;
END;
$s1$;
ROLLBACK TO SAVEPOINT s1_old_order;

DO $migration_body$
BEGIN
  IF (SELECT prosrc FROM pg_proc WHERE oid='public.issue_1777_refresh_brand_reach_batch(integer)'::regprocedure) LIKE '%COALESCE(x.dirty_at,x.expires_at)%' THEN
    RAISE EXCEPTION 'setup: the migration body is not in place after the S1 rollback';
  END IF;
END;
$migration_body$;

-- S2: new ordering, overloaded (300 scopes, 20 a minute): strict round robin.
SELECT pg_temp.t4943_seed(150,0);
SELECT 'SELECT pg_temp.t4943_minute(20)' FROM generate_series(1,15) \gexec
DO $s2_first_round$
DECLARE v_once integer; v_more integer;
BEGIN
  SELECT count(*) FILTER(WHERE c=1),count(*) FILTER(WHERE c>1) INTO v_once,v_more
  FROM (SELECT brand_id,scope,count(*) c FROM t4943_fair_seen GROUP BY 1,2) t;
  IF v_once<>300 OR v_more<>0 THEN RAISE EXCEPTION 'S2 FAIL: after 15 runs of 20, % scopes refreshed once and % more than once (want 300 and 0)',v_once,v_more; END IF;
END;
$s2_first_round$;
SELECT 'SELECT pg_temp.t4943_minute(20)' FROM generate_series(1,15) \gexec
DO $s2_second_round$
DECLARE v_twice integer; v_other integer;
BEGIN
  SELECT count(*) FILTER(WHERE c=2),count(*) FILTER(WHERE c<>2) INTO v_twice,v_other
  FROM (SELECT brand_id,scope,count(*) c FROM t4943_fair_seen GROUP BY 1,2) t;
  IF v_twice<>300 OR v_other<>0 THEN RAISE EXCEPTION 'S2 FAIL: after 30 runs, % scopes refreshed twice and % not (want 300 and 0)',v_twice,v_other; END IF;
END;
$s2_second_round$;

-- S3: dirty first, then failed, then ready by expires_at (not by dirty_at).
SELECT pg_temp.t4943_seed(150,0);
SELECT public.issue_1777_mark_brand_reach_dirty(ARRAY(SELECT brand_id FROM t4943_fair_brand WHERE i IN (148,149,150)),'both');
UPDATE public.brand_reach_refresh_state s SET followers_status='failed',followers_member_count=NULL,followers_truth_digest=NULL
FROM t4943_fair_brand b WHERE b.brand_id=s.brand_id AND b.i IN (146,147);
CREATE TEMP TABLE t4943_fair_expect ON COMMIT DROP AS
SELECT s.brand_id,x.scope FROM public.brand_reach_refresh_state s
JOIN t4943_fair_brand b ON b.brand_id=s.brand_id
CROSS JOIN LATERAL (VALUES('follower',s.followers_status,s.followers_expires_at),('extended',s.extended_status,s.extended_expires_at)) x(scope,status,expires_at)
WHERE x.status IN ('dirty','failed')
UNION ALL
SELECT brand_id,scope FROM (
  SELECT s.brand_id,x.scope FROM public.brand_reach_refresh_state s
  JOIN t4943_fair_brand b ON b.brand_id=s.brand_id
  CROSS JOIN LATERAL (VALUES('follower',s.followers_status,s.followers_expires_at),('extended',s.extended_status,s.extended_expires_at)) x(scope,status,expires_at)
  WHERE x.status='ready' ORDER BY x.expires_at LIMIT 12
) r;
SELECT pg_temp.t4943_minute(20);
DO $s3$
DECLARE v_missing integer; v_extra integer;
BEGIN
  IF (SELECT count(*) FROM t4943_fair_expect)<>20 THEN RAISE EXCEPTION 'S3 setup: expected set has % rows',(SELECT count(*) FROM t4943_fair_expect); END IF;
  SELECT count(*) INTO v_missing FROM t4943_fair_expect e WHERE NOT EXISTS(SELECT 1 FROM t4943_fair_seen s WHERE s.brand_id=e.brand_id AND s.scope=e.scope);
  SELECT count(*) INTO v_extra FROM t4943_fair_seen s WHERE NOT EXISTS(SELECT 1 FROM t4943_fair_expect e WHERE s.brand_id=e.brand_id AND s.scope=e.scope);
  IF v_missing<>0 OR v_extra<>0 THEN RAISE EXCEPTION 'S3 FAIL: % expected scopes not refreshed, % unexpected scopes refreshed',v_missing,v_extra; END IF;
  IF EXISTS(SELECT 1 FROM public.brand_reach_refresh_state s JOIN t4943_fair_brand b ON b.brand_id=s.brand_id WHERE b.i IN (146,147,148,149,150) AND (s.followers_status<>'ready' OR (b.i>=148 AND s.extended_status<>'ready'))) THEN
    RAISE EXCEPTION 'S3 FAIL: a dirty or failed scope is still waiting';
  END IF;
END;
$s3$;

-- S4: capacity. 131 brands (262 scopes) in steady state with batch(60): no
-- seeded scope is ever left expired after a run.
SELECT pg_temp.t4943_seed(131,300);
SELECT 'SELECT pg_temp.t4943_minute(60)' FROM generate_series(1,20) \gexec
DO $s4$
DECLARE v_worst integer; v_runs integer; v_refreshed integer;
BEGIN
  SELECT max(expired),count(*) INTO v_worst,v_runs FROM t4943_fair_expired;
  SELECT count(DISTINCT (brand_id,scope)) INTO v_refreshed FROM t4943_fair_seen;
  IF v_runs<>20 THEN RAISE EXCEPTION 'S4 setup: % runs recorded',v_runs; END IF;
  IF v_worst<>0 THEN RAISE EXCEPTION 'S4 FAIL: % scopes were left expired after a batch(60) run',v_worst; END IF;
  IF v_refreshed<>262 THEN RAISE EXCEPTION 'S4 FAIL: % of 262 scopes refreshed in 20 minutes',v_refreshed; END IF;
END;
$s4$;

-- S5: the limit ceiling.
SELECT public.issue_1777_refresh_brand_reach_batch(80);
DO $s5$
BEGIN
  BEGIN PERFORM public.issue_1777_refresh_brand_reach_batch(81); RAISE EXCEPTION 'S5 FAIL: p_limit 81 accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'circle_limit_invalid' THEN RAISE; END IF; END;
  BEGIN PERFORM public.issue_1777_refresh_brand_reach_batch(0); RAISE EXCEPTION 'S5 FAIL: p_limit 0 accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'circle_limit_invalid' THEN RAISE; END IF; END;
  BEGIN PERFORM public.issue_1777_refresh_brand_reach_batch(NULL); RAISE EXCEPTION 'S5 FAIL: p_limit NULL accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'circle_limit_invalid' THEN RAISE; END IF; END;
END;
$s5$;

-- S6: the cron job asks for 60, and the function keeps its security shape.
DO $s6$
DECLARE v_fn regprocedure:='public.issue_1777_refresh_brand_reach_batch(integer)'::regprocedure; v_command text;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    SELECT command INTO v_command FROM cron.job WHERE jobname='issue_1777_brand_reach_refresh';
    IF v_command IS NULL THEN RAISE EXCEPTION 'S6 FAIL: cron job issue_1777_brand_reach_refresh is missing'; END IF;
    IF v_command<>'SELECT public.issue_1777_refresh_brand_reach_batch(60);' THEN RAISE EXCEPTION 'S6 FAIL: cron job runs %',v_command; END IF;
    IF EXISTS(SELECT 1 FROM cron.job WHERE command ~ 'issue_1777_refresh_brand_reach_batch\(\s*20\s*\)') THEN RAISE EXCEPTION 'S6 FAIL: a cron job still runs batch(20)'; END IF;
  ELSE
    RAISE NOTICE 'S6: pg_cron not installed here; cron command not checked';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_fn AND prosecdef AND pg_get_userbyid(proowner)='postgres' AND proconfig=ARRAY['search_path=public, pg_temp']) THEN RAISE EXCEPTION 'S6 FAIL: batch security shape drifted'; END IF;
  IF has_function_privilege('anon',v_fn,'EXECUTE') OR has_function_privilege('authenticated',v_fn,'EXECUTE') THEN RAISE EXCEPTION 'S6 FAIL: batch grant leaked'; END IF;
  IF NOT has_function_privilege('service_role',v_fn,'EXECUTE') THEN RAISE EXCEPTION 'S6 FAIL: service_role lost EXECUTE'; END IF;
END;
$s6$;

ROLLBACK;
SELECT 'issue_4943_brand_reach_refresh_fairness: PASS' AS result;
