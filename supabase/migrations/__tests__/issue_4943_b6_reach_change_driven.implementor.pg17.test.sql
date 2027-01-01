\set ON_ERROR_STOP on
-- #4943 slice B6 (the switch): brand reach is change-driven. A refresh stores an
-- expiry 24 h to 25 h ahead (24 h plus a fixed per-brand, per-scope offset), the
-- reader goes by that stored expiry, and only a source change or the daily
-- backstop makes the batch recompute a scope.
--   C1  full rewrite: stored expiry is 24 h to 25 h after refreshed_at, both scopes
--   C2  unchanged path (generation kept): same window, same offset as C1, both scopes
--   C3  full rewrite again after a change: same offset; offsets differ across
--       brands and scopes
--   C4  reader: ready at 6 minutes and at 23 hours old, freshness_expired once
--       the stored expiry is in the past, both scopes
--   C5  no change: a second batch run, and one 6 minutes later, refresh 0 scopes
--   C6  a follow marks the brand dirty and the next batch run refreshes it
--   C7  backstop: the batch refreshes a scope whose stored expiry has passed
--   C8  security shape and grants unchanged
-- Each refresh is its own top-level statement so statement_timestamp() moves.
-- C1, C2, C4 and C5 fail against the 5-minute body of 20290314144943.
-- MINGLA-INVARIANT: I-4943-B-REACH-TTL-READER-PAIRED | issue #4943 | the brand reach reader's freshness follows the writer's stored expiry: issue_1777_refresh_brand_reach stores 24 h plus a fixed per-brand, per-scope offset of under 1 h on every path, and issue_1777_brand_reach_scope_status answers freshness_expired only once that stored expiry has passed.
BEGIN;
SET LOCAL client_min_messages=warning;
-- Only this suite's brands are in play: the batch must have nothing else to do.
DELETE FROM public.brand_reach_dirty_queue;
DELETE FROM public.brand_reach_refresh_state;
INSERT INTO auth.users(id) SELECT ('49430b6c-0000-4000-8000-00000000000'||i)::uuid FROM generate_series(1,6) i;
INSERT INTO public.creator_accounts(id,email) VALUES('49430b6c-0000-4000-8000-000000000001','owner-4943-b6cd@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES
 ('49430b6c-1000-4000-8000-00000000000a','49430b6c-0000-4000-8000-000000000001','B6 Switch A','issue-4943-b6cd-a','USD',now(),now()),
 ('49430b6c-1000-4000-8000-00000000000b','49430b6c-0000-4000-8000-000000000001','B6 Switch B','issue-4943-b6cd-b','USD',now(),now());
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode) VALUES
 ('49430b6c-0000-4000-8000-000000000002','Follow','One','x','b6cd-f1',true,true,'friends'),
 ('49430b6c-0000-4000-8000-000000000003','Friend','Extended','x','b6cd-ext',true,true,'friends'),
 ('49430b6c-0000-4000-8000-000000000004','Late','Follower','x','b6cd-late',true,true,'friends'),
 ('49430b6c-0000-4000-8000-000000000005','Second','Extended','x','b6cd-ext2',true,true,'friends'),
 ('49430b6c-0000-4000-8000-000000000006','Batch','Follower','x','b6cd-batch',true,true,'friends');
INSERT INTO public.brand_follows(user_id,brand_id) VALUES
 ('49430b6c-0000-4000-8000-000000000002','49430b6c-1000-4000-8000-00000000000a'),
 ('49430b6c-0000-4000-8000-000000000002','49430b6c-1000-4000-8000-00000000000b');
INSERT INTO public.friends(user_id,friend_user_id,status) VALUES('49430b6c-0000-4000-8000-000000000002','49430b6c-0000-4000-8000-000000000003','accepted');
INSERT INTO public.brand_circle_preferences(user_id,extended_brand_reach_enabled,extended_brand_reach_decided_at) VALUES
 ('49430b6c-0000-4000-8000-000000000003',true,now()),('49430b6c-0000-4000-8000-000000000005',true,now());
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');

CREATE TEMP TABLE t_cd(label text,brand text,scope text,status text,generation_id uuid,member_count bigint,ttl interval,ahead interval,PRIMARY KEY(label,brand,scope)) ON COMMIT DROP;
CREATE FUNCTION pg_temp.cd_snap(p_label text) RETURNS void LANGUAGE sql AS $snap$
  INSERT INTO t_cd SELECT p_label,right(s.brand_id::text,1),x.scope,x.status,x.generation_id,x.member_count,x.expires_at-x.refreshed_at,x.expires_at-statement_timestamp()
  FROM public.brand_reach_refresh_state s
  CROSS JOIN LATERAL (VALUES
    ('follower',s.followers_status,s.followers_generation_id,s.followers_member_count,s.followers_refreshed_at,s.followers_expires_at),
    ('extended',s.extended_status,s.extended_generation_id,s.extended_member_count,s.extended_refreshed_at,s.extended_expires_at)) x(scope,status,generation_id,member_count,refreshed_at,expires_at)
  WHERE s.brand_id IN ('49430b6c-1000-4000-8000-00000000000a','49430b6c-1000-4000-8000-00000000000b');
$snap$;
-- Time passes: both clocks of every scope move back together.
CREATE FUNCTION pg_temp.cd_age(p_by interval) RETURNS void LANGUAGE sql AS $age$
  UPDATE public.brand_reach_refresh_state SET
    followers_refreshed_at=followers_refreshed_at-p_by,followers_expires_at=followers_expires_at-p_by,
    extended_refreshed_at=extended_refreshed_at-p_by,extended_expires_at=extended_expires_at-p_by;
$age$;
CREATE FUNCTION pg_temp.cd_window(p_test text,p_label text) RETURNS void LANGUAGE plpgsql AS $w$
DECLARE r record;
BEGIN
  IF (SELECT count(*) FROM t_cd WHERE label=p_label AND status='ready')<>4 THEN RAISE EXCEPTION '% setup: not every scope is ready',p_test; END IF;
  FOR r IN SELECT * FROM t_cd WHERE label=p_label ORDER BY brand,scope LOOP
    IF r.ttl<interval '24 hours' OR r.ttl>interval '25 hours' THEN RAISE EXCEPTION '% FAIL (%/%): stored expiry is % after the refresh (want 24 h to 25 h)',p_test,r.brand,r.scope,r.ttl; END IF;
  END LOOP;
END;
$w$;
CREATE FUNCTION pg_temp.cd_reader(p_test text,p_state text,p_reason text) RETURNS void LANGUAGE plpgsql AS $r$
DECLARE v_scope text; r record;
BEGIN
  FOREACH v_scope IN ARRAY ARRAY['follower','extended'] LOOP
    SELECT * INTO r FROM public.issue_1777_brand_reach_scope_status('49430b6c-1000-4000-8000-00000000000a',v_scope);
    IF r.scope_state IS DISTINCT FROM p_state OR r.safe_reason IS DISTINCT FROM p_reason THEN
      RAISE EXCEPTION '% FAIL (%): reader answered %/% (want %/%)',p_test,v_scope,r.scope_state,r.safe_reason,p_state,p_reason;
    END IF;
  END LOOP;
END;
$r$;

-- C1: first refreshes write a generation (full path).
SELECT public.issue_4943_drain_brand_reach_queue(5000);
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000a','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000a','extended');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000b','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000b','extended');
SELECT pg_temp.cd_snap('full');
DO $c1$ BEGIN
  IF EXISTS(SELECT 1 FROM t_cd WHERE label='full' AND (member_count<>1 OR generation_id IS NULL)) THEN RAISE EXCEPTION 'C1 setup: unexpected circle'; END IF;
  PERFORM pg_temp.cd_window('C1','full');
  RAISE WARNING 'PASS C1';
END $c1$;

-- C2: nothing changed, so the generation is kept and only freshness moves.
SELECT pg_temp.cd_age(interval '2 hours');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000a','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000a','extended');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000b','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000b','extended');
SELECT pg_temp.cd_snap('kept');
DO $c2$ BEGIN
  IF EXISTS(SELECT 1 FROM t_cd k JOIN t_cd f USING(brand,scope) WHERE k.label='kept' AND f.label='full' AND k.generation_id IS DISTINCT FROM f.generation_id) THEN RAISE EXCEPTION 'C2 setup: an unchanged circle was rewritten'; END IF;
  PERFORM pg_temp.cd_window('C2','kept');
  IF EXISTS(SELECT 1 FROM t_cd WHERE label='kept' AND ahead<interval '23 hours 59 minutes') THEN RAISE EXCEPTION 'C2 FAIL: freshness did not move forward'; END IF;
  IF EXISTS(SELECT 1 FROM t_cd k JOIN t_cd f USING(brand,scope) WHERE k.label='kept' AND f.label='full' AND k.ttl<>f.ttl) THEN RAISE EXCEPTION 'C2 FAIL: the offset changed between refreshes'; END IF;
  RAISE WARNING 'PASS C2';
END $c2$;

-- C3: both circles change, so every scope is rewritten.
INSERT INTO public.brand_follows(user_id,brand_id) VALUES
 ('49430b6c-0000-4000-8000-000000000004','49430b6c-1000-4000-8000-00000000000a'),
 ('49430b6c-0000-4000-8000-000000000004','49430b6c-1000-4000-8000-00000000000b');
INSERT INTO public.friends(user_id,friend_user_id,status) VALUES('49430b6c-0000-4000-8000-000000000002','49430b6c-0000-4000-8000-000000000005','accepted');
SELECT public.issue_4943_drain_brand_reach_queue(5000);
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000a','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000a','extended');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000b','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b6c-1000-4000-8000-00000000000b','extended');
SELECT pg_temp.cd_snap('changed');
DO $c3$ BEGIN
  IF EXISTS(SELECT 1 FROM t_cd c JOIN t_cd f USING(brand,scope) WHERE c.label='changed' AND f.label='full' AND (c.generation_id=f.generation_id OR c.member_count<>2)) THEN RAISE EXCEPTION 'C3 setup: a changed circle was not rewritten'; END IF;
  PERFORM pg_temp.cd_window('C3','changed');
  IF EXISTS(SELECT 1 FROM t_cd c JOIN t_cd f USING(brand,scope) WHERE c.label='changed' AND f.label='full' AND c.ttl<>f.ttl) THEN RAISE EXCEPTION 'C3 FAIL: the offset changed between refreshes'; END IF;
  IF (SELECT count(DISTINCT ttl) FROM t_cd WHERE label='changed')<>4 THEN RAISE EXCEPTION 'C3 FAIL: brands and scopes share an expiry offset'; END IF;
  RAISE WARNING 'PASS C3';
END $c3$;

-- C4: the reader goes by the stored expiry.
SAVEPOINT c4;
SELECT pg_temp.cd_age(interval '6 minutes');
SELECT pg_temp.cd_reader('C4 6 minutes','ready',NULL);
SELECT pg_temp.cd_age(interval '22 hours 54 minutes');
SELECT pg_temp.cd_reader('C4 23 hours','ready',NULL);
SELECT pg_temp.cd_age(interval '2 hours');
SELECT pg_temp.cd_reader('C4 25 hours','unavailable','freshness_expired');
ROLLBACK TO SAVEPOINT c4;
UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=statement_timestamp()-interval '6 minutes',extended_refreshed_at=statement_timestamp()-interval '6 minutes',
  followers_expires_at=statement_timestamp()-interval '1 second',extended_expires_at=statement_timestamp()-interval '1 second' WHERE brand_id='49430b6c-1000-4000-8000-00000000000a';
SELECT pg_temp.cd_reader('C4 stored expiry past','unavailable','freshness_expired');
ROLLBACK TO SAVEPOINT c4;
DO $c4$ BEGIN RAISE WARNING 'PASS C4'; END $c4$;

-- C5: no change, no work.
SELECT public.issue_1777_refresh_brand_reach_batch(80);
CREATE TEMP TABLE t_cd_batch(label text PRIMARY KEY,done integer) ON COMMIT DROP;
INSERT INTO t_cd_batch SELECT 'again',public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.cd_age(interval '6 minutes');
INSERT INTO t_cd_batch SELECT 'six_minutes',public.issue_1777_refresh_brand_reach_batch(80);
DO $c5$ BEGIN
  IF (SELECT done FROM t_cd_batch WHERE label='again')<>0 THEN RAISE EXCEPTION 'C5 FAIL: a second batch run refreshed % scopes',(SELECT done FROM t_cd_batch WHERE label='again'); END IF;
  IF (SELECT done FROM t_cd_batch WHERE label='six_minutes')<>0 THEN RAISE EXCEPTION 'C5 FAIL: 6 minutes later with no change the batch refreshed % scopes',(SELECT done FROM t_cd_batch WHERE label='six_minutes'); END IF;
  RAISE WARNING 'PASS C5';
END $c5$;

-- C6: a follow is picked up by the next batch run, and only for its brand.
SELECT pg_temp.cd_snap('before_follow');
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b6c-0000-4000-8000-000000000006','49430b6c-1000-4000-8000-00000000000a');
DO $c6q$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue WHERE brand_id='49430b6c-1000-4000-8000-00000000000a') THEN RAISE EXCEPTION 'C6 FAIL: the follow queued no dirty mark'; END IF;
END $c6q$;
INSERT INTO t_cd_batch SELECT 'follow',public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.cd_snap('after_follow');
DO $c6$ BEGIN
  IF (SELECT done FROM t_cd_batch WHERE label='follow') NOT BETWEEN 1 AND 2 THEN RAISE EXCEPTION 'C6 FAIL: the batch refreshed % scopes (want this brand only)',(SELECT done FROM t_cd_batch WHERE label='follow'); END IF;
  IF (SELECT member_count FROM t_cd WHERE label='after_follow' AND brand='a' AND scope='follower' AND status='ready') IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'C6 FAIL: the new follower is not in the refreshed circle'; END IF;
  IF EXISTS(SELECT 1 FROM t_cd x JOIN t_cd y USING(brand,scope) WHERE x.label='before_follow' AND y.label='after_follow' AND brand='b' AND x.generation_id IS DISTINCT FROM y.generation_id) THEN RAISE EXCEPTION 'C6 FAIL: an unrelated brand was rewritten'; END IF;
  PERFORM pg_temp.cd_window('C6','after_follow');
  PERFORM pg_temp.cd_reader('C6','ready',NULL);
  RAISE WARNING 'PASS C6';
END $c6$;

-- C7: the daily backstop still refreshes an expired scope.
SELECT pg_temp.cd_age(interval '26 hours');
INSERT INTO t_cd_batch SELECT 'backstop',public.issue_1777_refresh_brand_reach_batch(80);
DO $c7$ BEGIN
  IF (SELECT done FROM t_cd_batch WHERE label='backstop')<>4 THEN RAISE EXCEPTION 'C7 FAIL: the batch refreshed % of 4 expired scopes',(SELECT done FROM t_cd_batch WHERE label='backstop'); END IF;
  PERFORM pg_temp.cd_reader('C7','ready',NULL);
  RAISE WARNING 'PASS C7';
END $c7$;

-- C8: security shape and grants.
DO $c8$
DECLARE v_fn regprocedure:='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_fn AND prosecdef AND pg_get_userbyid(proowner)='postgres' AND proconfig=ARRAY['search_path=public, extensions, pg_temp']) THEN RAISE EXCEPTION 'C8 FAIL: security shape drifted'; END IF;
  IF has_function_privilege('anon',v_fn,'EXECUTE') OR has_function_privilege('authenticated',v_fn,'EXECUTE') OR NOT has_function_privilege('service_role',v_fn,'EXECUTE') THEN RAISE EXCEPTION 'C8 FAIL: grants drifted'; END IF;
  RAISE WARNING 'PASS C8';
END $c8$;
ROLLBACK;
