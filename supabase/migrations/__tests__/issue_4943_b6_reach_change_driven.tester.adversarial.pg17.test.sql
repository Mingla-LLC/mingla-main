\set ON_ERROR_STOP on
-- #4943 slice B6 (the switch), independent adversarial suite. The implementor
-- suite (C1-C8) proves the window on two brands; this one attacks the spread,
-- the hand-over from stored 5-minute rows, and every way a day-long window could
-- serve a stale or failed answer.
--   X1  200 brands refreshed: every offset is a whole 0 to 3599 s, on both the
--       full and the unchanged path, equal on a second refresh, and spread out
--   X2  rows stored with the old 5-minute expiry are left alone while fresh,
--       taken by the batch when within a minute of expiry, and then get 24 h
--   X3  follow, unfollow, rename and block inside the window: the reader stops
--       answering ready at once and the next batch run brings the new count
--   X4  a failed refresh stores no new expiry, is not ready, and is retried by
--       the next batch run without waiting for the window
--   X5  a switched-off scope still clears its expiry and is never picked; its
--       members are gone; switched on again it returns with a 24 h expiry
--   X6  a source change that no trigger reported is never served: the reader
--       recomputes the live circle, whatever the stored expiry says
-- X1, X2, X4 and X5 fail against the 5-minute body of 20290314144943. X3 and X6
-- pass on both: they guard what the longer window must not break.
BEGIN;
SET LOCAL client_min_messages=warning;
-- A replay database runs its own batch every minute. Hold the batch's writer lock
-- for this transaction (re-entrant here) so that run cannot take the drain from us.
SELECT pg_advisory_xact_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0));
DELETE FROM public.brand_reach_dirty_queue;
DELETE FROM public.brand_reach_refresh_state;
INSERT INTO auth.users(id) SELECT ('49430b6d-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,5) i;
INSERT INTO public.creator_accounts(id,email) VALUES('49430b6d-0000-4000-8000-000000000001','owner-4943-b6x@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at)
SELECT ('49430b6d-1000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'49430b6d-0000-4000-8000-000000000001','B6X '||i,'issue-4943-b6x-'||i,'USD',now(),now() FROM generate_series(1,200) i;
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode)
SELECT ('49430b6d-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'Person','Number'||i,'x','b6x-'||i,true,true,'friends' FROM generate_series(2,5) i;
-- Odd brands have a follower (unchanged path on the second refresh); even brands
-- have an empty circle (always the full path).
INSERT INTO public.brand_follows(user_id,brand_id)
SELECT '49430b6d-0000-4000-8000-000000000002',('49430b6d-1000-4000-8000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,200,2) i;
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
SELECT public.issue_4943_drain_brand_reach_queue(50000);
DELETE FROM public.brand_reach_refresh_state WHERE brand_id::text NOT LIKE '49430b6d-1000-%';

CREATE TEMP TABLE t_x(label text,brand_id uuid,scope text,status text,generation_id uuid,refreshed_at timestamptz,expires_at timestamptz,PRIMARY KEY(label,brand_id,scope)) ON COMMIT DROP;
CREATE TEMP TABLE t_x_batch(label text PRIMARY KEY,done integer) ON COMMIT DROP;
CREATE FUNCTION pg_temp.x_snap(p_label text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO t_x SELECT p_label,s.brand_id,x.* FROM public.brand_reach_refresh_state s CROSS JOIN LATERAL (VALUES
    ('follower',s.followers_status,s.followers_generation_id,s.followers_refreshed_at,s.followers_expires_at),
    ('extended',s.extended_status,s.extended_generation_id,s.extended_refreshed_at,s.extended_expires_at)) x;
$f$;
CREATE FUNCTION pg_temp.x_reader(p_scope text,OUT state text,OUT reason text,OUT n bigint) LANGUAGE sql AS $f$
  SELECT scope_state,safe_reason,member_count FROM public.issue_1777_brand_reach_scope_status('49430b6d-1000-4000-8000-000000000001',p_scope);
$f$;
CREATE FUNCTION pg_temp.x_expect(p_test text,p_state text,p_reason text,p_n bigint) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM pg_temp.x_reader('follower');
  IF r.state IS DISTINCT FROM p_state OR r.reason IS DISTINCT FROM p_reason OR r.n IS DISTINCT FROM p_n THEN
    RAISE EXCEPTION '% FAIL: reader answered %/%/% (want %/%/%)',p_test,r.state,r.reason,r.n,p_state,p_reason,p_n;
  END IF;
END;
$f$;

-- X1: one statement refreshes every brand, so only the offset can differ.
SELECT count(public.issue_1777_refresh_brand_reach(s.brand_id,x.scope)) FROM (SELECT brand_id FROM public.brand_reach_refresh_state ORDER BY brand_id) s CROSS JOIN (VALUES('follower'),('extended')) x(scope);
SELECT pg_temp.x_snap('one');
SELECT count(public.issue_1777_refresh_brand_reach(s.brand_id,x.scope)) FROM (SELECT brand_id FROM public.brand_reach_refresh_state ORDER BY brand_id) s CROSS JOIN (VALUES('follower'),('extended')) x(scope);
SELECT pg_temp.x_snap('two');
DO $x1$
DECLARE v_scope text; r record;
BEGIN
  IF (SELECT count(*) FROM t_x WHERE label='one' AND status='ready')<>400 THEN RAISE EXCEPTION 'X1 setup: not every scope is ready'; END IF;
  IF (SELECT count(DISTINCT refreshed_at) FROM t_x WHERE label='one')<>1 THEN RAISE EXCEPTION 'X1 setup: not one statement time'; END IF;
  IF (SELECT count(*) FROM t_x a JOIN t_x b USING(brand_id,scope) WHERE a.label='one' AND b.label='two' AND a.generation_id=b.generation_id)<>100 THEN RAISE EXCEPTION 'X1 setup: want 100 kept and 300 rewritten scopes'; END IF;
  FOR r IN SELECT brand_id,scope,extract(epoch FROM expires_at-refreshed_at)-86400 AS off FROM t_x LOOP
    IF r.off<0 OR r.off>3599 OR r.off<>trunc(r.off) THEN RAISE EXCEPTION 'X1 FAIL (%/%): offset % s is not a whole 0 to 3599',r.brand_id,r.scope,r.off; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM t_x a JOIN t_x b USING(brand_id,scope) WHERE a.label='one' AND b.label='two' AND a.expires_at-a.refreshed_at<>b.expires_at-b.refreshed_at) THEN RAISE EXCEPTION 'X1 FAIL: an offset changed on the second refresh'; END IF;
  FOREACH v_scope IN ARRAY ARRAY['follower','extended'] LOOP
    SELECT count(DISTINCT expires_at) AS d,count(DISTINCT floor(extract(epoch FROM expires_at-refreshed_at-interval '24 hours')/600)) AS tenths,
      (SELECT max(c) FROM (SELECT count(*) c FROM t_x WHERE label='one' AND scope=v_scope GROUP BY floor(extract(epoch FROM expires_at-refreshed_at)/60)) m) AS peak
      INTO r FROM t_x WHERE label='one' AND scope=v_scope;
    IF r.d<150 OR r.tenths<>6 OR r.peak>20 THEN RAISE EXCEPTION 'X1 FAIL (%): % distinct expiries, % of 6 ten-minute slots, % in one minute',v_scope,r.d,r.tenths,r.peak; END IF;
  END LOOP;
  RAISE WARNING 'PASS X1';
END $x1$;
-- Keep two brands: a later profile or flag change must not dirty the other 198.
DELETE FROM public.brand_follows WHERE user_id='49430b6d-0000-4000-8000-000000000002' AND brand_id<>'49430b6d-1000-4000-8000-000000000001';
-- Only this suite's: an earlier suite's brand with events refuses a delete.
UPDATE public.brands SET deleted_at=now() WHERE id::text LIKE '49430b6d-1000-%' AND id NOT IN('49430b6d-1000-4000-8000-000000000001','49430b6d-1000-4000-8000-000000000002');
DELETE FROM public.brand_reach_dirty_queue;
DELETE FROM public.brand_reach_refresh_state WHERE brand_id NOT IN('49430b6d-1000-4000-8000-000000000001','49430b6d-1000-4000-8000-000000000002');

-- X2: rows written before the migration keep 5 minutes until their next refresh.
UPDATE public.brand_reach_refresh_state SET followers_expires_at=followers_refreshed_at+interval '5 minutes',extended_expires_at=extended_refreshed_at+interval '5 minutes';
INSERT INTO t_x_batch SELECT 'old_fresh',public.issue_1777_refresh_brand_reach_batch(80);
UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=statement_timestamp()-interval '4 minutes 30 seconds',followers_expires_at=statement_timestamp()+interval '30 seconds',
  extended_refreshed_at=statement_timestamp()-interval '4 minutes 30 seconds',extended_expires_at=statement_timestamp()+interval '30 seconds';
INSERT INTO t_x_batch SELECT 'old_due',public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_snap('handed');
INSERT INTO t_x_batch SELECT 'old_after',public.issue_1777_refresh_brand_reach_batch(80);
DO $x2$ BEGIN
  IF (SELECT done FROM t_x_batch WHERE label='old_fresh')<>0 THEN RAISE EXCEPTION 'X2 FAIL: a fresh 5-minute row was refreshed early'; END IF;
  IF (SELECT done FROM t_x_batch WHERE label='old_due')<>4 THEN RAISE EXCEPTION 'X2 FAIL: the batch took % of 4 due scopes',(SELECT done FROM t_x_batch WHERE label='old_due'); END IF;
  IF EXISTS(SELECT 1 FROM t_x WHERE label='handed' AND (status<>'ready' OR expires_at-refreshed_at NOT BETWEEN interval '24 hours' AND interval '24 hours 3599 seconds')) THEN RAISE EXCEPTION 'X2 FAIL: an old 5-minute row did not move to 24 h'; END IF;
  IF (SELECT done FROM t_x_batch WHERE label='old_after')<>0 THEN RAISE EXCEPTION 'X2 FAIL: a handed-over scope was picked again'; END IF;
  RAISE WARNING 'PASS X2';
END $x2$;

-- X3: changes inside the window, each followed by one batch run.
SELECT pg_temp.x_expect('X3 start','ready',NULL,1);
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b6d-0000-4000-8000-000000000003','49430b6d-1000-4000-8000-000000000001');
SELECT pg_temp.x_expect('X3 follow, before the batch','unavailable','refresh_pending',NULL);
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_expect('X3 follow, after the batch','ready',NULL,2);
UPDATE public.profiles SET last_name='Renamed' WHERE id='49430b6d-0000-4000-8000-000000000003';
SELECT pg_temp.x_expect('X3 rename, before the batch','unavailable','refresh_pending',NULL);
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_expect('X3 rename, after the batch','ready',NULL,2);
DELETE FROM public.brand_follows WHERE user_id='49430b6d-0000-4000-8000-000000000003' AND brand_id='49430b6d-1000-4000-8000-000000000001';
SELECT pg_temp.x_expect('X3 unfollow, before the batch','unavailable','refresh_pending',NULL);
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_expect('X3 unfollow, after the batch','ready',NULL,1);
UPDATE public.profiles SET visibility_mode='private' WHERE id='49430b6d-0000-4000-8000-000000000002';
SELECT pg_temp.x_expect('X3 gone private, before the batch','unavailable','refresh_pending',NULL);
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_expect('X3 gone private, after the batch','ready',NULL,0);
UPDATE public.profiles SET visibility_mode='friends' WHERE id='49430b6d-0000-4000-8000-000000000002';
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_expect('X3 end','ready',NULL,1);
DO $x3$ BEGIN RAISE WARNING 'PASS X3'; END $x3$;

-- X4: the refresh itself breaks.
SELECT pg_temp.x_snap('before_fail');
SAVEPOINT x4;
CREATE OR REPLACE FUNCTION public.issue_1777_resolve_brand_circle_members(p_brand_id uuid,p_ring text,p_candidate_user_ids uuid[] DEFAULT NULL)
RETURNS TABLE(user_id uuid,ring text,display_name text,avatar_url text,reason_code text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,extensions,pg_temp
AS $f$ BEGIN RAISE EXCEPTION 'x4_injected'; END; $f$;
SELECT public.issue_1777_refresh_brand_reach('49430b6d-1000-4000-8000-000000000001','follower');
SELECT pg_temp.x_snap('failed');
INSERT INTO t_x_batch SELECT 'failed_retry',public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_snap('failed_again');
DO $x4$ BEGIN
  IF EXISTS(SELECT 1 FROM t_x f JOIN t_x b USING(brand_id,scope) WHERE f.label IN('failed','failed_again') AND b.label='before_fail' AND f.scope='follower'
      AND f.brand_id='49430b6d-1000-4000-8000-000000000001' AND (f.status<>'failed' OR f.expires_at IS DISTINCT FROM b.expires_at OR f.refreshed_at IS DISTINCT FROM b.refreshed_at)) THEN
    RAISE EXCEPTION 'X4 FAIL: a failed refresh moved the expiry or was not marked failed'; END IF;
  IF (SELECT state FROM pg_temp.x_reader('follower'))<>'unavailable' THEN RAISE EXCEPTION 'X4 FAIL: a failed scope is served'; END IF;
  IF (SELECT done FROM t_x_batch WHERE label='failed_retry')<>1 THEN RAISE EXCEPTION 'X4 FAIL: the batch tried % scopes (want only the failed one)',(SELECT done FROM t_x_batch WHERE label='failed_retry'); END IF;
END $x4$;
-- Put the real resolver back, mark the scope failed again, then let the batch run.
ROLLBACK TO SAVEPOINT x4;
UPDATE public.brand_reach_refresh_state SET followers_status='failed',followers_member_count=NULL,followers_truth_digest=NULL,followers_last_safe_error_code='circle_refresh_failed' WHERE brand_id='49430b6d-1000-4000-8000-000000000001';
SELECT pg_temp.x_expect('X4 failed inside the window','unavailable','refresh_failed',NULL);
-- Nothing but the failed scope may be due: the window holds for the other three.
UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=followers_refreshed_at-interval '10 minutes',followers_expires_at=followers_expires_at-interval '10 minutes',
  extended_refreshed_at=extended_refreshed_at-interval '10 minutes',extended_expires_at=extended_expires_at-interval '10 minutes';
INSERT INTO t_x_batch SELECT 'recovered',public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_expect('X4 recovered','ready',NULL,1);
DO $x4b$ BEGIN
  IF (SELECT done FROM t_x_batch WHERE label='recovered')<>1 THEN RAISE EXCEPTION 'X4 FAIL: % scopes refreshed after recovery (want 1)',(SELECT done FROM t_x_batch WHERE label='recovered'); END IF;
  RAISE WARNING 'PASS X4';
END $x4b$;

-- X5: switched off, then on again.
UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='brand_circle_followers_v1';
SELECT public.issue_1777_refresh_brand_reach_batch(80);
INSERT INTO t_x_batch SELECT 'disabled_again',public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_snap('disabled');
DO $x5$ BEGIN
  IF EXISTS(SELECT 1 FROM t_x WHERE label='disabled' AND scope='follower' AND (status<>'disabled' OR expires_at IS NOT NULL OR refreshed_at IS NOT NULL OR generation_id IS NOT NULL)) THEN RAISE EXCEPTION 'X5 FAIL: a switched-off scope kept state'; END IF;
  IF EXISTS(SELECT 1 FROM public.brand_reach_members WHERE brand_id='49430b6d-1000-4000-8000-000000000001' AND ring='follower') THEN RAISE EXCEPTION 'X5 FAIL: a switched-off scope kept members'; END IF;
  IF (SELECT done FROM t_x_batch WHERE label='disabled_again')<>0 THEN RAISE EXCEPTION 'X5 FAIL: a switched-off scope was picked again'; END IF;
END $x5$;
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='brand_circle_followers_v1';
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_expect('X5 switched on again','ready',NULL,1);
SELECT pg_temp.x_snap('enabled');
DO $x5b$ BEGIN
  IF EXISTS(SELECT 1 FROM t_x WHERE label='enabled' AND scope='follower' AND expires_at-refreshed_at NOT BETWEEN interval '24 hours' AND interval '24 hours 3599 seconds') THEN RAISE EXCEPTION 'X5 FAIL: the returning scope has no 24 h expiry'; END IF;
  RAISE WARNING 'PASS X5';
END $x5b$;

-- X6: the trigger never fired. The count must not be served, at any age.
ALTER TABLE public.brand_follows DISABLE TRIGGER issue_1777_brand_follows_source;
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b6d-0000-4000-8000-000000000004','49430b6d-1000-4000-8000-000000000001');
ALTER TABLE public.brand_follows ENABLE TRIGGER issue_1777_brand_follows_source;
SELECT pg_temp.x_expect('X6 silent change','unavailable','refresh_pending',NULL);
UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=followers_refreshed_at-interval '26 hours',followers_expires_at=followers_expires_at-interval '26 hours';
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.x_expect('X6 after the daily backstop','ready',NULL,2);
DO $x6$ BEGIN RAISE WARNING 'PASS X6'; END $x6$;
ROLLBACK;
