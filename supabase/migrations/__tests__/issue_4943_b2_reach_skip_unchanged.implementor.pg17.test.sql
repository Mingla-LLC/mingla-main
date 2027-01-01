\set ON_ERROR_STOP on
-- #4943 slice B2: a brand reach refresh with no change to the circle keeps the
-- current generation and writes no brand_reach_members rows; it only moves
-- refreshed_at / expires_at forward (24 h to 25 h since the
-- #4943 B6 switch, 20290415004943; it was 5 minutes). A changed circle
-- still writes a new generation exactly as before.
--   R1  first refresh writes a generation (3 followers, 1 extended)
--   R2  two more refreshes with no change: same generation_id, same member
--       rows, zero inserts and zero deletes, expires_at moves forward
--   R2b a stored member row that drifted (same count, tampered display_name)
--       is not skipped: the next refresh writes a new generation with the
--       right name, so drifted rows repair themselves as before
--   R3  a new follow: new generation, right count, old generation removed
--   R4  a scope marked dirty, or a generation missing rows, takes the full path
--   R5  an empty circle keeps the full path (it writes no member rows anyway)
--   R6  ROLLBACK BODY: the previous body (md5 49dc0147ba98a8e254fcf15adb793008,
--       verbatim from 20270626001777 and production) brings back a rewrite on
--       every refresh, so R2 fails against it
--   R7  security shape and grants unchanged
-- Each refresh is its own top-level statement so statement_timestamp() moves.
-- MINGLA-INVARIANT: I-4943-BR-3 | issue #4943 | issue_1777_refresh_brand_reach writes no brand_reach_members rows and keeps the generation when the scope is ready and the resolved circle digest and count equal the stored ones with the generation still materialized; any change takes the full rewrite path with its circle_refresh_equivalence_failed check.
BEGIN;
SET LOCAL client_min_messages=warning;
DELETE FROM public.brand_reach_refresh_state s WHERE NOT EXISTS(SELECT 1 FROM public.brands b WHERE b.id=s.brand_id);

INSERT INTO auth.users(id) VALUES
 ('49430b20-0000-4000-8000-000000000001'),('49430b20-0000-4000-8000-000000000002'),('49430b20-0000-4000-8000-000000000003'),
 ('49430b20-0000-4000-8000-000000000004'),('49430b20-0000-4000-8000-000000000005'),('49430b20-0000-4000-8000-000000000006');
INSERT INTO public.creator_accounts(id,email) VALUES('49430b20-0000-4000-8000-000000000001','owner-4943-b2@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES
 ('49430b20-1000-4000-8000-000000000001','49430b20-0000-4000-8000-000000000001','B2 Circle Brand','issue-4943-b2-circle','USD',now(),now()),
 ('49430b20-1000-4000-8000-000000000002','49430b20-0000-4000-8000-000000000001','B2 Empty Brand','issue-4943-b2-empty','USD',now(),now());
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode) VALUES
 ('49430b20-0000-4000-8000-000000000002','Follow','One','Ignored','b2-follow-one',true,true,'friends'),
 ('49430b20-0000-4000-8000-000000000003','Follow','Two','Ignored','b2-follow-two',true,true,'friends'),
 ('49430b20-0000-4000-8000-000000000004','Follow','Three','Ignored','b2-follow-three',true,true,'friends'),
 ('49430b20-0000-4000-8000-000000000005','Friend','Extended','Ignored','b2-friend-ext',true,true,'friends'),
 ('49430b20-0000-4000-8000-000000000006','Late','Follower','Ignored','b2-late',true,true,'friends');
INSERT INTO public.brand_follows(user_id,brand_id) VALUES
 ('49430b20-0000-4000-8000-000000000002','49430b20-1000-4000-8000-000000000001'),('49430b20-0000-4000-8000-000000000003','49430b20-1000-4000-8000-000000000001'),('49430b20-0000-4000-8000-000000000004','49430b20-1000-4000-8000-000000000001');
INSERT INTO public.friends(user_id,friend_user_id,status) VALUES('49430b20-0000-4000-8000-000000000002','49430b20-0000-4000-8000-000000000005','accepted');
INSERT INTO public.brand_circle_preferences(user_id,extended_brand_reach_enabled,extended_brand_reach_decided_at) VALUES('49430b20-0000-4000-8000-000000000005',true,now());
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
DO $flags$
BEGIN
  IF (SELECT count(*) FROM public.feature_flags WHERE is_enabled AND flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1'))<>4 THEN
    RAISE EXCEPTION 'setup: brand circle flags missing';
  END IF;
END;
$flags$;

-- Snapshots: one row per (label, scope) with the state and this transaction's
-- insert/delete counters on brand_reach_members.
CREATE TEMP TABLE t_b2_snap(label text,scope text,status text,generation_id uuid,member_count bigint,refreshed_at timestamptz,expires_at timestamptz,
  member_ids uuid[],tup_ins bigint,tup_del bigint,PRIMARY KEY(label,scope)) ON COMMIT DROP;
CREATE FUNCTION pg_temp.t_b2_snap(p_label text,p_brand uuid) RETURNS void LANGUAGE plpgsql AS $snap$
BEGIN
  INSERT INTO t_b2_snap
  SELECT p_label,x.scope,x.status,x.generation_id,x.member_count,x.refreshed_at,x.expires_at,
    ARRAY(SELECT m.member_id FROM public.brand_reach_members m WHERE m.brand_id=p_brand AND m.ring=x.scope ORDER BY m.member_id),
    (SELECT n_tup_ins FROM pg_stat_xact_user_tables WHERE relid='public.brand_reach_members'::regclass),
    (SELECT n_tup_del FROM pg_stat_xact_user_tables WHERE relid='public.brand_reach_members'::regclass)
  FROM public.brand_reach_refresh_state s
  CROSS JOIN LATERAL (VALUES
    ('follower',s.followers_status,s.followers_generation_id,s.followers_member_count,s.followers_refreshed_at,s.followers_expires_at),
    ('extended',s.extended_status,s.extended_generation_id,s.extended_member_count,s.extended_refreshed_at,s.extended_expires_at)) x(scope,status,generation_id,member_count,refreshed_at,expires_at)
  WHERE s.brand_id=p_brand;
END;
$snap$;
-- Simulate expiry: push both scopes' clocks 26 hours into the past.
-- #4943 B6 switch (20290415004943): was 10 minutes.
CREATE FUNCTION pg_temp.t_b2_age(p_brand uuid) RETURNS void LANGUAGE sql AS $age$
  UPDATE public.brand_reach_refresh_state SET
    followers_refreshed_at=followers_refreshed_at-interval '26 hours',followers_expires_at=followers_expires_at-interval '26 hours',
    extended_refreshed_at=extended_refreshed_at-interval '26 hours',extended_expires_at=extended_expires_at-interval '26 hours'
  WHERE brand_id=p_brand AND followers_status='ready' AND extended_status='ready';
$age$;

-- R1: the first refresh writes a generation.
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','extended');
SELECT pg_temp.t_b2_snap('r1','49430b20-1000-4000-8000-000000000001');
DO $r1$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM t_b2_snap WHERE label='r1' AND scope='follower';
  IF v.status<>'ready' OR v.member_count<>3 OR cardinality(v.member_ids)<>3 THEN RAISE EXCEPTION 'R1 FAIL: follower scope %',row_to_json(v); END IF;
  SELECT * INTO v FROM t_b2_snap WHERE label='r1' AND scope='extended';
  IF v.status<>'ready' OR v.member_count<>1 OR cardinality(v.member_ids)<>1 THEN RAISE EXCEPTION 'R1 FAIL: extended scope %',row_to_json(v); END IF;
END;
$r1$;

-- R2: two refreshes with no change.
SELECT pg_temp.t_b2_age('49430b20-1000-4000-8000-000000000001');
SELECT pg_temp.t_b2_snap('r2_aged','49430b20-1000-4000-8000-000000000001');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','extended');
SELECT pg_temp.t_b2_snap('r2_a','49430b20-1000-4000-8000-000000000001');
SELECT pg_temp.t_b2_age('49430b20-1000-4000-8000-000000000001');
SELECT pg_temp.t_b2_snap('r2_aged2','49430b20-1000-4000-8000-000000000001');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','extended');
SELECT pg_temp.t_b2_snap('r2_b','49430b20-1000-4000-8000-000000000001');
DO $r2$
DECLARE v_first record; v_aged record; v_after record; v_scope text; v_pair text[];
BEGIN
  FOREACH v_scope IN ARRAY ARRAY['follower','extended'] LOOP
    SELECT * INTO v_first FROM t_b2_snap WHERE label='r1' AND scope=v_scope;
    FOREACH v_pair SLICE 1 IN ARRAY ARRAY[['r2_aged','r2_a'],['r2_aged2','r2_b']] LOOP
      SELECT * INTO v_aged FROM t_b2_snap WHERE label=v_pair[1] AND scope=v_scope;
      SELECT * INTO v_after FROM t_b2_snap WHERE label=v_pair[2] AND scope=v_scope;
      IF v_after.generation_id IS DISTINCT FROM v_first.generation_id THEN RAISE EXCEPTION 'R2 FAIL (%/%): unchanged circle got a new generation',v_scope,v_pair[2]; END IF;
      IF v_after.member_ids IS DISTINCT FROM v_first.member_ids THEN RAISE EXCEPTION 'R2 FAIL (%/%): member rows were rewritten',v_scope,v_pair[2]; END IF;
      IF v_after.tup_ins<>v_aged.tup_ins OR v_after.tup_del<>v_aged.tup_del THEN
        RAISE EXCEPTION 'R2 FAIL (%/%): % inserts and % deletes on brand_reach_members for an unchanged circle',v_scope,v_pair[2],v_after.tup_ins-v_aged.tup_ins,v_after.tup_del-v_aged.tup_del;
      END IF;
      IF v_after.status<>'ready' OR v_after.member_count<>v_first.member_count THEN RAISE EXCEPTION 'R2 FAIL (%/%): state drifted %',v_scope,v_pair[2],row_to_json(v_after); END IF;
      IF NOT (v_after.expires_at>v_aged.expires_at AND v_after.refreshed_at>v_aged.refreshed_at) THEN RAISE EXCEPTION 'R2 FAIL (%/%): freshness did not move forward',v_scope,v_pair[2]; END IF;
      -- #4943 B6 switch (20290415004943): was exactly 5 minutes.
      IF v_after.expires_at-v_after.refreshed_at NOT BETWEEN interval '24 hours' AND interval '25 hours' THEN RAISE EXCEPTION 'R2 FAIL (%/%): expiry is not 24 h to 25 h',v_scope,v_pair[2]; END IF;
    END LOOP;
  END LOOP;
END;
$r2$;

-- R2b: tamper one stored row (count unchanged, state digest unchanged).
UPDATE public.brand_reach_members SET display_name='Tampered Name'
WHERE brand_id='49430b20-1000-4000-8000-000000000001' AND ring='follower' AND user_id='49430b20-0000-4000-8000-000000000003';
SELECT pg_temp.t_b2_age('49430b20-1000-4000-8000-000000000001');
SELECT pg_temp.t_b2_snap('r2t_before','49430b20-1000-4000-8000-000000000001');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','follower');
SELECT pg_temp.t_b2_snap('r2t','49430b20-1000-4000-8000-000000000001');
DO $r2t$
DECLARE v_b record; v_a record; v_name text; v_want text;
BEGIN
  SELECT * INTO v_b FROM t_b2_snap WHERE label='r2t_before' AND scope='follower';
  SELECT * INTO v_a FROM t_b2_snap WHERE label='r2t' AND scope='follower';
  IF cardinality(v_b.member_ids)<>3 THEN RAISE EXCEPTION 'R2b setup: count changed'; END IF;
  IF v_a.generation_id IS NOT DISTINCT FROM v_b.generation_id THEN RAISE EXCEPTION 'R2b FAIL: a drifted stored row was skipped and kept the tampered name'; END IF;
  IF v_a.status<>'ready' OR v_a.member_count<>3 OR v_a.tup_ins-v_b.tup_ins<>3 OR v_a.tup_del-v_b.tup_del<>3 THEN RAISE EXCEPTION 'R2b FAIL: full path not taken %',row_to_json(v_a); END IF;
  SELECT display_name INTO v_name FROM public.brand_reach_members WHERE brand_id='49430b20-1000-4000-8000-000000000001' AND generation_id=v_a.generation_id AND user_id='49430b20-0000-4000-8000-000000000003';
  SELECT display_name INTO v_want FROM public.issue_1777_resolve_brand_circle_members('49430b20-1000-4000-8000-000000000001','follower',NULL) WHERE user_id='49430b20-0000-4000-8000-000000000003';
  IF v_name IS DISTINCT FROM v_want OR v_name='Tampered Name' THEN RAISE EXCEPTION 'R2b FAIL: name is % (want %)',v_name,v_want; END IF;
END;
$r2t$;

-- R3: a new follow is a changed circle: new generation, right count, old gone.
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b20-0000-4000-8000-000000000006','49430b20-1000-4000-8000-000000000001');
SELECT pg_temp.t_b2_snap('r3_before','49430b20-1000-4000-8000-000000000001');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','follower');
SELECT pg_temp.t_b2_snap('r3','49430b20-1000-4000-8000-000000000001');
DO $r3$
DECLARE v_before record; v_after record;
BEGIN
  SELECT * INTO v_before FROM t_b2_snap WHERE label='r3_before' AND scope='follower';
  SELECT * INTO v_after FROM t_b2_snap WHERE label='r3' AND scope='follower';
  IF v_after.generation_id IS NOT DISTINCT FROM v_before.generation_id THEN RAISE EXCEPTION 'R3 FAIL: a new follow kept the old generation'; END IF;
  IF v_after.status<>'ready' OR v_after.member_count<>4 OR cardinality(v_after.member_ids)<>4 THEN RAISE EXCEPTION 'R3 FAIL: %',row_to_json(v_after); END IF;
  IF v_after.tup_ins-v_before.tup_ins<>4 OR v_after.tup_del-v_before.tup_del<>3 THEN RAISE EXCEPTION 'R3 FAIL: % inserts, % deletes (want 4 and 3)',v_after.tup_ins-v_before.tup_ins,v_after.tup_del-v_before.tup_del; END IF;
  IF EXISTS(SELECT 1 FROM public.brand_reach_members WHERE brand_id='49430b20-1000-4000-8000-000000000001' AND ring='follower' AND generation_id<>v_after.generation_id) THEN RAISE EXCEPTION 'R3 FAIL: old generation rows left behind'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_members WHERE brand_id='49430b20-1000-4000-8000-000000000001' AND generation_id=v_after.generation_id AND user_id='49430b20-0000-4000-8000-000000000006') THEN RAISE EXCEPTION 'R3 FAIL: the new follower is missing'; END IF;
END;
$r3$;

-- R4: a dirty scope, and a ready scope whose generation lost a row, both take
-- the full path even though the resolved circle is unchanged.
SELECT public.issue_1777_mark_brand_reach_dirty(ARRAY['49430b20-1000-4000-8000-000000000001']::uuid[],'follower');
SELECT pg_temp.t_b2_snap('r4_dirty_before','49430b20-1000-4000-8000-000000000001');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','follower');
SELECT pg_temp.t_b2_snap('r4_dirty','49430b20-1000-4000-8000-000000000001');
DELETE FROM public.brand_reach_members WHERE member_id=(SELECT member_id FROM public.brand_reach_members WHERE brand_id='49430b20-1000-4000-8000-000000000001' AND ring='extended' LIMIT 1);
SELECT pg_temp.t_b2_snap('r4_gap_before','49430b20-1000-4000-8000-000000000001');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','extended');
SELECT pg_temp.t_b2_snap('r4_gap','49430b20-1000-4000-8000-000000000001');
DO $r4$
DECLARE v_b record; v_a record;
BEGIN
  SELECT * INTO v_b FROM t_b2_snap WHERE label='r4_dirty_before' AND scope='follower';
  SELECT * INTO v_a FROM t_b2_snap WHERE label='r4_dirty' AND scope='follower';
  IF v_b.status<>'dirty' THEN RAISE EXCEPTION 'R4 setup: scope not dirty (%)',v_b.status; END IF;
  IF v_a.status<>'ready' OR v_a.generation_id IS NOT DISTINCT FROM v_b.generation_id OR v_a.member_count<>4 OR v_a.tup_ins-v_b.tup_ins<>4 THEN RAISE EXCEPTION 'R4 FAIL: dirty scope did not take the full path %',row_to_json(v_a); END IF;
  SELECT * INTO v_b FROM t_b2_snap WHERE label='r4_gap_before' AND scope='extended';
  SELECT * INTO v_a FROM t_b2_snap WHERE label='r4_gap' AND scope='extended';
  IF cardinality(v_b.member_ids)<>0 OR v_b.status<>'ready' THEN RAISE EXCEPTION 'R4 setup: extended generation still has rows'; END IF;
  IF v_a.status<>'ready' OR v_a.generation_id IS NOT DISTINCT FROM v_b.generation_id OR cardinality(v_a.member_ids)<>1 OR v_a.member_count<>1 THEN RAISE EXCEPTION 'R4 FAIL: a generation missing a row was kept %',row_to_json(v_a); END IF;
END;
$r4$;

-- R5: an empty circle keeps the full path (no member rows either way).
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000002','follower');
SELECT pg_temp.t_b2_snap('r5_a','49430b20-1000-4000-8000-000000000002');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000002','follower');
SELECT pg_temp.t_b2_snap('r5_b','49430b20-1000-4000-8000-000000000002');
DO $r5$
DECLARE v_a record; v_b record;
BEGIN
  SELECT * INTO v_a FROM t_b2_snap WHERE label='r5_a' AND scope='follower';
  SELECT * INTO v_b FROM t_b2_snap WHERE label='r5_b' AND scope='follower';
  IF v_a.status<>'ready' OR v_a.member_count<>0 OR v_b.status<>'ready' OR v_b.member_count<>0 THEN RAISE EXCEPTION 'R5 FAIL: empty circle not ready'; END IF;
  IF v_b.generation_id IS NOT DISTINCT FROM v_a.generation_id THEN RAISE EXCEPTION 'R5 FAIL: empty circle skipped the full path'; END IF;
  IF v_b.tup_ins<>v_a.tup_ins THEN RAISE EXCEPTION 'R5 FAIL: empty circle wrote member rows'; END IF;
END;
$r5$;

-- R6: ROLLBACK BODY. This is the previous body, verbatim from
-- 20270626001777_issue_1777_brand_circle_reach.sql (production prosrc md5
-- 49dc0147ba98a8e254fcf15adb793008 on 2026-12-20). To roll B2 back, apply this
-- CREATE OR REPLACE as its own migration.
SAVEPOINT r6_rollback_body;
-- ROLLBACK BODY START
CREATE OR REPLACE FUNCTION public.issue_1777_refresh_brand_reach(p_brand_id uuid,p_scope text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,extensions,pg_temp
AS $function$
DECLARE
  v_started timestamptz:=clock_timestamp(); v_generation uuid:=gen_random_uuid();
  v_count bigint; v_digest bytea; v_material_count bigint; v_material_digest bytea;
  v_enabled boolean;
BEGIN
  IF p_scope NOT IN ('follower','extended') THEN RAISE EXCEPTION 'circle_scope_invalid'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('issue_1777:'||p_brand_id::text||':'||p_scope,0));
  IF p_scope='follower' THEN
    SELECT COALESCE(bool_and(is_enabled),false) INTO v_enabled FROM public.feature_flags WHERE flag_key='brand_circle_followers_v1';
  ELSE
    SELECT count(*)=3 AND bool_and(is_enabled) INTO v_enabled FROM public.feature_flags WHERE flag_key IN ('brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
  END IF;
  INSERT INTO public.brand_reach_refresh_state(brand_id) VALUES(p_brand_id) ON CONFLICT(brand_id) DO NOTHING;
  IF NOT COALESCE(v_enabled,false) THEN
    DELETE FROM public.brand_reach_members WHERE brand_id=p_brand_id AND ring=p_scope;
    IF p_scope='follower' THEN
      UPDATE public.brand_reach_refresh_state SET followers_status='disabled',followers_generation_id=NULL,followers_member_count=NULL,followers_truth_digest=NULL,followers_refreshed_at=NULL,followers_expires_at=NULL,followers_last_safe_error_code=NULL,updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
    ELSE
      UPDATE public.brand_reach_refresh_state SET extended_status='disabled',extended_generation_id=NULL,extended_member_count=NULL,extended_truth_digest=NULL,extended_refreshed_at=NULL,extended_expires_at=NULL,extended_last_safe_error_code=NULL,updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
    END IF;
    RETURN;
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS issue_1777_circle_resolved(
    user_id uuid,ring text,display_name text,avatar_url text,reason_code text
  ) ON COMMIT DROP;
  TRUNCATE pg_temp.issue_1777_circle_resolved;
  INSERT INTO pg_temp.issue_1777_circle_resolved SELECT * FROM public.issue_1777_resolve_brand_circle_members(p_brand_id,p_scope,NULL);
  SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
    INTO v_count,v_digest FROM pg_temp.issue_1777_circle_resolved;
  INSERT INTO public.brand_reach_members(brand_id,generation_id,user_id,ring,ring_order,display_name,avatar_url,reason_code)
  SELECT p_brand_id,v_generation,user_id,ring,CASE ring WHEN 'follower' THEN 2 ELSE 3 END,display_name,avatar_url,reason_code
  FROM pg_temp.issue_1777_circle_resolved;
  SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
    INTO v_material_count,v_material_digest FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_generation AND ring=p_scope;
  IF v_count<>v_material_count OR v_digest IS DISTINCT FROM v_material_digest THEN RAISE EXCEPTION 'circle_refresh_equivalence_failed'; END IF;
  IF p_scope='follower' THEN
    UPDATE public.brand_reach_refresh_state SET followers_status='ready',followers_generation_id=v_generation,followers_member_count=v_count,followers_truth_digest=v_digest,followers_refreshed_at=statement_timestamp(),followers_expires_at=statement_timestamp()+interval '5 minutes',followers_last_safe_error_code=NULL,followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  ELSE
    UPDATE public.brand_reach_refresh_state SET extended_status='ready',extended_generation_id=v_generation,extended_member_count=v_count,extended_truth_digest=v_digest,extended_refreshed_at=statement_timestamp(),extended_expires_at=statement_timestamp()+interval '5 minutes',extended_last_safe_error_code=NULL,extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  END IF;
  DELETE FROM public.brand_reach_members WHERE brand_id=p_brand_id AND ring=p_scope AND generation_id<>v_generation;
EXCEPTION WHEN OTHERS THEN
  DELETE FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_generation;
  IF p_scope='follower' THEN
    UPDATE public.brand_reach_refresh_state SET followers_status='failed',followers_member_count=NULL,followers_truth_digest=NULL,followers_last_safe_error_code='circle_refresh_failed',followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  ELSIF p_scope='extended' THEN
    UPDATE public.brand_reach_refresh_state SET extended_status='failed',extended_member_count=NULL,extended_truth_digest=NULL,extended_last_safe_error_code='circle_refresh_failed',extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  END IF;
END;
$function$;
-- ROLLBACK BODY END
DO $r6_body$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure)<>'49dc0147ba98a8e254fcf15adb793008' THEN
    RAISE EXCEPTION 'R6 FAIL: the rollback body is not byte-identical to the previous body';
  END IF;
END;
$r6_body$;
SELECT pg_temp.t_b2_age('49430b20-1000-4000-8000-000000000001');
SELECT pg_temp.t_b2_snap('r6_before','49430b20-1000-4000-8000-000000000001');
SELECT public.issue_1777_refresh_brand_reach('49430b20-1000-4000-8000-000000000001','follower');
SELECT pg_temp.t_b2_snap('r6','49430b20-1000-4000-8000-000000000001');
DO $r6$
DECLARE v_b record; v_a record;
BEGIN
  SELECT * INTO v_b FROM t_b2_snap WHERE label='r6_before' AND scope='follower';
  SELECT * INTO v_a FROM t_b2_snap WHERE label='r6' AND scope='follower';
  IF v_a.generation_id IS NOT DISTINCT FROM v_b.generation_id OR v_a.tup_ins-v_b.tup_ins<>4 OR v_a.tup_del-v_b.tup_del<>4 THEN
    RAISE EXCEPTION 'R6 FAIL: the rollback body did not bring back the rewrite (generation kept=%, ins=%, del=%)',v_a.generation_id=v_b.generation_id,v_a.tup_ins-v_b.tup_ins,v_a.tup_del-v_b.tup_del;
  END IF;
END;
$r6$;
ROLLBACK TO SAVEPOINT r6_rollback_body;
DO $r6_restored$
BEGIN
  IF position('v_prev_digest=v_digest' IN (SELECT prosrc FROM pg_proc WHERE oid='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure))=0 THEN
    RAISE EXCEPTION 'R6 setup: the B2 body is not back after the savepoint rollback';
  END IF;
END;
$r6_restored$;

-- R7: security shape and grants.
DO $r7$
DECLARE v_fn regprocedure:='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_fn AND prosecdef AND pg_get_userbyid(proowner)='postgres' AND proconfig=ARRAY['search_path=public, extensions, pg_temp']) THEN RAISE EXCEPTION 'R7 FAIL: security shape drifted'; END IF;
  IF has_function_privilege('anon',v_fn,'EXECUTE') OR has_function_privilege('authenticated',v_fn,'EXECUTE') THEN RAISE EXCEPTION 'R7 FAIL: grant leaked'; END IF;
  IF NOT has_function_privilege('service_role',v_fn,'EXECUTE') THEN RAISE EXCEPTION 'R7 FAIL: service_role lost EXECUTE'; END IF;
END;
$r7$;

ROLLBACK;
SELECT 'issue_4943_b2_reach_skip_unchanged: PASS' AS result;
