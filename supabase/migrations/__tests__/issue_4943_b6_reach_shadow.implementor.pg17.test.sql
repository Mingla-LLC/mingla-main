\set ON_ERROR_STOP on
-- #4943 slice B6 (shadow half): every TTL-only brand reach refresh is counted in
-- brand_reach_shadow_daily (one row per UTC day and scope, flushed by the batch)
-- and, only when its circle changed with no dirty mark (a missing trigger),
-- named in brand_reach_shadow. Refresh results are unchanged, and a failing
-- shadow write never fails a refresh or the batch.
--   T1  a TTL-only refresh of an unchanged circle counts with changed=0 and
--       names nothing
--   T2  a source changed with its trigger disabled counts changed=1 and names
--       the brand and scope
--   T3  dirty refreshes count nothing: drained marks, mark_dirty, a source
--       change still in brand_reach_dirty_queue, a failed scope, a disabled scope
--   T4  WITHOUT SHADOW: brand B runs the same steps on the pre-B6 body
--       (production prosrc md5 e598faf3be18a21575aa8343e3185442, embedded
--       verbatim); status, counts, names, generations, member row writes and
--       expiry equal brand A's, and the pre-B6 body counts nothing
--   T5  the batch prunes daily rows and named rows older than 14 days, keeps
--       the rest, and flushes this run's tally
--   T6  locking: only service_role reads; nobody but the owner writes; the
--       flush runs for nobody; anon and authenticated cannot run the report
--   T7  report: safe_to_switch false with no data, true with 14 clean days
--       (positive control), false with one changed digest (counted or named),
--       false with under 14 days; days outside 1..14 rejected
--   T8  the deployed bodies minus the marked B6 blocks are byte-identical to
--       production (refresh e598faf3..., batch 5dde53c4...), and the 5-minute
--       expiry is still there
--   T9  a dropped named-row table, a revoked insert, a broken tally and a
--       dropped daily table each leave the refresh (and the batch) succeeding
--       with its normal result
-- Each refresh is its own top-level statement so statement_timestamp() moves.
-- MINGLA-INVARIANT: I-4943-B6-1 | issue #4943 | every TTL-only brand reach refresh (scope 'ready', no queued dirty mark) is counted in brand_reach_shadow_daily (via the batch flush) and, when its resolved circle differs from the stored one, named in brand_reach_shadow; dirty, failed and disabled refreshes count nothing; a failing shadow write never fails a refresh or the batch; the refresh result is the same with or without the shadow; both shadow tables are readable only by service_role and written only by the owner.
BEGIN;
SET LOCAL client_min_messages=warning;
DELETE FROM public.brand_reach_refresh_state s WHERE NOT EXISTS(SELECT 1 FROM public.brands b WHERE b.id=s.brand_id);
DELETE FROM public.brand_reach_shadow;
DELETE FROM public.brand_reach_shadow_daily;
INSERT INTO auth.users(id) VALUES ('49430b60-0000-4000-8000-000000000001'),('49430b60-0000-4000-8000-a00000000001'),('49430b60-0000-4000-8000-a00000000002'),('49430b60-0000-4000-8000-a00000000003'),('49430b60-0000-4000-8000-a00000000004'),('49430b60-0000-4000-8000-a00000000005'),('49430b60-0000-4000-8000-b00000000001'),('49430b60-0000-4000-8000-b00000000002'),('49430b60-0000-4000-8000-b00000000003'),('49430b60-0000-4000-8000-b00000000004'),('49430b60-0000-4000-8000-b00000000005');
INSERT INTO public.creator_accounts(id,email) VALUES('49430b60-0000-4000-8000-000000000001','owner-4943-b6@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES
 ('49430b60-1000-4000-8000-00000000000a','49430b60-0000-4000-8000-000000000001','B6 Shadow Brand','issue-4943-b6-a','USD',now(),now()),
 ('49430b60-1000-4000-8000-00000000000b','49430b60-0000-4000-8000-000000000001','B6 Base Brand','issue-4943-b6-b','USD',now(),now());
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode) VALUES
 ('49430b60-0000-4000-8000-a00000000001','Follow','One','Ignored','b6-a-f1',true,true,'friends'),
 ('49430b60-0000-4000-8000-a00000000002','Follow','Two','Ignored','b6-a-f2',true,true,'friends'),
 ('49430b60-0000-4000-8000-a00000000003','Follow','Three','Ignored','b6-a-f3',true,true,'friends'),
 ('49430b60-0000-4000-8000-a00000000004','Friend','Extended','Ignored','b6-a-ext',true,true,'friends'),
 ('49430b60-0000-4000-8000-a00000000005','Late','Follower','Ignored','b6-a-late',true,true,'friends'),
 ('49430b60-0000-4000-8000-b00000000001','Follow','One','Ignored','b6-b-f1',true,true,'friends'),
 ('49430b60-0000-4000-8000-b00000000002','Follow','Two','Ignored','b6-b-f2',true,true,'friends'),
 ('49430b60-0000-4000-8000-b00000000003','Follow','Three','Ignored','b6-b-f3',true,true,'friends'),
 ('49430b60-0000-4000-8000-b00000000004','Friend','Extended','Ignored','b6-b-ext',true,true,'friends'),
 ('49430b60-0000-4000-8000-b00000000005','Late','Follower','Ignored','b6-b-late',true,true,'friends');
INSERT INTO public.brand_follows(user_id,brand_id) VALUES
 ('49430b60-0000-4000-8000-a00000000001','49430b60-1000-4000-8000-00000000000a'),('49430b60-0000-4000-8000-a00000000002','49430b60-1000-4000-8000-00000000000a'),('49430b60-0000-4000-8000-a00000000003','49430b60-1000-4000-8000-00000000000a'),('49430b60-0000-4000-8000-b00000000001','49430b60-1000-4000-8000-00000000000b'),('49430b60-0000-4000-8000-b00000000002','49430b60-1000-4000-8000-00000000000b'),('49430b60-0000-4000-8000-b00000000003','49430b60-1000-4000-8000-00000000000b');
INSERT INTO public.friends(user_id,friend_user_id,status) VALUES('49430b60-0000-4000-8000-a00000000001','49430b60-0000-4000-8000-a00000000004','accepted'),('49430b60-0000-4000-8000-b00000000001','49430b60-0000-4000-8000-b00000000004','accepted');
INSERT INTO public.brand_circle_preferences(user_id,extended_brand_reach_enabled,extended_brand_reach_decided_at) VALUES('49430b60-0000-4000-8000-a00000000004',true,now()),('49430b60-0000-4000-8000-b00000000004',true,now());
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
DO $flags$
BEGIN
  IF (SELECT count(*) FROM public.feature_flags WHERE is_enabled AND flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1'))<>4 THEN
    RAISE EXCEPTION 'setup: brand circle flags missing';
  END IF;
END;
$flags$;

-- Snapshot of one brand's two scopes plus this transaction's write counters on
-- brand_reach_members.
CREATE TEMP TABLE t_b6_snap(label text,scope text,status text,generation_id uuid,member_count bigint,truth_digest bytea,
  refreshed_at timestamptz,expires_at timestamptz,names text[],tup_ins bigint,tup_del bigint,PRIMARY KEY(label,scope)) ON COMMIT DROP;
CREATE FUNCTION pg_temp.t_b6_snap(p_label text,p_brand uuid) RETURNS void LANGUAGE plpgsql AS $snap$
BEGIN
  INSERT INTO t_b6_snap
  SELECT p_label,x.scope,x.status,x.generation_id,x.member_count,x.digest,x.refreshed_at,x.expires_at,
    ARRAY(SELECT m.display_name FROM public.brand_reach_members m WHERE m.brand_id=p_brand AND m.ring=x.scope AND m.generation_id=x.generation_id ORDER BY m.display_name),
    (SELECT n_tup_ins FROM pg_stat_xact_user_tables WHERE relid='public.brand_reach_members'::regclass),
    (SELECT n_tup_del FROM pg_stat_xact_user_tables WHERE relid='public.brand_reach_members'::regclass)
  FROM public.brand_reach_refresh_state s
  CROSS JOIN LATERAL (VALUES
    ('follower',s.followers_status,s.followers_generation_id,s.followers_member_count,s.followers_truth_digest,s.followers_refreshed_at,s.followers_expires_at),
    ('extended',s.extended_status,s.extended_generation_id,s.extended_member_count,s.extended_truth_digest,s.extended_refreshed_at,s.extended_expires_at)) x(scope,status,generation_id,member_count,digest,refreshed_at,expires_at)
  WHERE s.brand_id=p_brand;
END;
$snap$;
-- Simulate expiry: push both ready scopes' clocks 10 minutes into the past.
CREATE FUNCTION pg_temp.t_b6_age(p_brand uuid) RETURNS void LANGUAGE sql AS $age$
  UPDATE public.brand_reach_refresh_state SET
    followers_refreshed_at=followers_refreshed_at-interval '10 minutes',followers_expires_at=followers_expires_at-interval '10 minutes',
    extended_refreshed_at=extended_refreshed_at-interval '10 minutes',extended_expires_at=extended_expires_at-interval '10 minutes'
  WHERE brand_id=p_brand;
$age$;
-- Flush this session's tally, then the totals per scope over every day.
CREATE FUNCTION pg_temp.t_b6_n(p_scope text,p_changed boolean DEFAULT false) RETURNS bigint LANGUAGE plpgsql AS $n$
BEGIN
  PERFORM public.issue_4943_b6_reach_shadow_flush();
  RETURN COALESCE((SELECT sum(CASE WHEN p_changed THEN changed_digests ELSE ttl_only_refreshes END) FROM public.brand_reach_shadow_daily WHERE scope=p_scope),0);
END;
$n$;
CREATE FUNCTION pg_temp.t_b6_named(p_brand uuid) RETURNS bigint LANGUAGE sql AS $rows$
  SELECT count(*) FROM public.brand_reach_shadow WHERE brand_id=p_brand;
$rows$;
-- Assert the four totals (follower, extended, follower changed, extended changed).
CREATE FUNCTION pg_temp.t_b6_expect(p_label text,f bigint,e bigint,fc bigint,ec bigint) RETURNS void LANGUAGE plpgsql AS $x$
DECLARE v bigint[];
BEGIN
  v:=ARRAY[pg_temp.t_b6_n('follower'),pg_temp.t_b6_n('extended'),pg_temp.t_b6_n('follower',true),pg_temp.t_b6_n('extended',true)];
  IF v<>ARRAY[f,e,fc,ec] THEN RAISE EXCEPTION '% FAIL: totals % (want %)',p_label,v,ARRAY[f,e,fc,ec]; END IF;
END;
$x$;

-- Setup: the fixture writes queued dirty marks; drain them as the batch does,
-- then the first refreshes are dirty refreshes.
SELECT public.issue_4943_drain_brand_reach_queue(5000);
SELECT pg_temp.t_b6_snap('s0_before','49430b60-1000-4000-8000-00000000000a');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','extended');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000b','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000b','extended');
SELECT pg_temp.t_b6_snap('a0','49430b60-1000-4000-8000-00000000000a');
SELECT pg_temp.t_b6_snap('b0','49430b60-1000-4000-8000-00000000000b');
DO $t3a$
BEGIN
  IF (SELECT array_agg(DISTINCT status) FROM t_b6_snap WHERE label='s0_before')<>ARRAY['dirty'] THEN RAISE EXCEPTION 'T3a setup: drained scopes are not dirty'; END IF;
  IF (SELECT count(*) FROM t_b6_snap WHERE label IN ('a0','b0') AND status='ready')<>4 THEN RAISE EXCEPTION 'T3a setup: first refreshes did not reach ready'; END IF;
  IF (SELECT member_count FROM t_b6_snap WHERE label='a0' AND scope='follower')<>3 OR (SELECT member_count FROM t_b6_snap WHERE label='a0' AND scope='extended')<>1 THEN RAISE EXCEPTION 'T3a setup: unexpected circle'; END IF;
  PERFORM pg_temp.t_b6_expect('T3a',0,0,0,0);
  IF (SELECT count(*) FROM public.brand_reach_shadow)<>0 THEN RAISE EXCEPTION 'T3a FAIL: a dirty refresh was named'; END IF;
  RAISE NOTICE 'PASS T3a';
END;
$t3a$;

-- T1: TTL-only refresh, circle unchanged.
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
SELECT pg_temp.t_b6_snap('a1_before','49430b60-1000-4000-8000-00000000000a');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','extended');
SELECT pg_temp.t_b6_snap('a1','49430b60-1000-4000-8000-00000000000a');
DO $t1$
BEGIN
  PERFORM pg_temp.t_b6_expect('T1',1,1,0,0);
  IF pg_temp.t_b6_named('49430b60-1000-4000-8000-00000000000a')<>0 THEN RAISE EXCEPTION 'T1 FAIL: an unchanged circle was named'; END IF;
  IF (SELECT first_at FROM public.brand_reach_shadow_daily WHERE scope='follower')<>(SELECT refreshed_at FROM t_b6_snap WHERE label='a1' AND scope='follower') THEN RAISE EXCEPTION 'T1 FAIL: first_at is not the refresh time'; END IF;
  IF EXISTS(SELECT 1 FROM t_b6_snap a JOIN t_b6_snap o ON o.label='a0' AND o.scope=a.scope WHERE a.label='a1' AND a.generation_id IS DISTINCT FROM o.generation_id) THEN RAISE EXCEPTION 'T1 FAIL: B2 skip path lost (new generation)'; END IF;
  RAISE NOTICE 'PASS T1';
END;
$t1$;

-- T2: a follow inserted with its dirty trigger disabled (a missing trigger).
ALTER TABLE public.brand_follows DISABLE TRIGGER issue_1777_brand_follows_source;
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b60-0000-4000-8000-a00000000005','49430b60-1000-4000-8000-00000000000a');
ALTER TABLE public.brand_follows ENABLE TRIGGER issue_1777_brand_follows_source;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
SELECT pg_temp.t_b6_snap('a2_before','49430b60-1000-4000-8000-00000000000a');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','extended');
SELECT pg_temp.t_b6_snap('a2','49430b60-1000-4000-8000-00000000000a');
DO $t2$
DECLARE v record;
BEGIN
  IF EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue WHERE brand_id='49430b60-1000-4000-8000-00000000000a') THEN RAISE EXCEPTION 'T2 setup: the follow was queued (trigger not disabled)'; END IF;
  PERFORM pg_temp.t_b6_expect('T2',2,2,1,0);
  IF pg_temp.t_b6_named('49430b60-1000-4000-8000-00000000000a')<>1 THEN RAISE EXCEPTION 'T2 FAIL: % named rows (want 1)',pg_temp.t_b6_named('49430b60-1000-4000-8000-00000000000a'); END IF;
  SELECT * INTO v FROM public.brand_reach_shadow WHERE brand_id='49430b60-1000-4000-8000-00000000000a';
  IF v.scope<>'follower' OR NOT v.digest_changed OR v.at<>(SELECT refreshed_at FROM t_b6_snap WHERE label='a2' AND scope='follower') THEN RAISE EXCEPTION 'T2 FAIL: named row %',row_to_json(v); END IF;
  IF (SELECT member_count FROM t_b6_snap WHERE label='a2' AND scope='follower')<>4 THEN RAISE EXCEPTION 'T2 FAIL: the refresh did not pick up the new follower'; END IF;
  RAISE NOTICE 'PASS T2';
END;
$t2$;

-- T3: dirty refreshes log nothing.
-- T3b mark_dirty
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
SELECT public.issue_1777_mark_brand_reach_dirty(ARRAY['49430b60-1000-4000-8000-00000000000a']::uuid[],'follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
DO $t3b$
BEGIN
  PERFORM pg_temp.t_b6_expect('T3b',2,2,1,0);
  RAISE NOTICE 'PASS T3b';
END;
$t3b$;
-- T3c a source change still in the queue (trigger on, not drained yet), both scopes ready and expired
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','extended');
DELETE FROM public.brand_follows WHERE user_id='49430b60-0000-4000-8000-a00000000002' AND brand_id='49430b60-1000-4000-8000-00000000000a';
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
SELECT pg_temp.t_b6_snap('a3c_before','49430b60-1000-4000-8000-00000000000a');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','extended');
DO $t3c$
BEGIN
  IF (SELECT count(*) FROM t_b6_snap WHERE label='a3c_before' AND status='ready')<>2 THEN RAISE EXCEPTION 'T3c setup: scopes not ready'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue WHERE brand_id='49430b60-1000-4000-8000-00000000000a') THEN RAISE EXCEPTION 'T3c setup: nothing queued'; END IF;
  PERFORM pg_temp.t_b6_expect('T3c',2,3,1,0);
  IF pg_temp.t_b6_named('49430b60-1000-4000-8000-00000000000a')<>1 THEN RAISE EXCEPTION 'T3c FAIL: a queued change was named'; END IF;
  RAISE NOTICE 'PASS T3c';
END;
$t3c$;
-- T3d a failed scope, T3e a disabled scope
SELECT public.issue_4943_drain_brand_reach_queue(5000);
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','extended');
UPDATE public.brand_reach_refresh_state SET followers_status='failed',followers_member_count=NULL,followers_truth_digest=NULL WHERE brand_id='49430b60-1000-4000-8000-00000000000a';
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
SAVEPOINT t3e;
UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='brand_circle_followers_v1';
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
DO $t3e$
BEGIN
  PERFORM pg_temp.t_b6_expect('T3d/e',2,3,1,0);
  IF (SELECT followers_status FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000a')<>'disabled' THEN RAISE EXCEPTION 'T3e setup: not disabled'; END IF;
  RAISE NOTICE 'PASS T3d T3e';
END;
$t3e$;
ROLLBACK TO SAVEPOINT t3e;

-- T4: WITHOUT SHADOW. Brand B, same steps as T1 and T2, on the pre-B6 body.
SAVEPOINT t4_base;
CREATE TEMP TABLE t_b6_t4(f bigint,e bigint,fc bigint,ec bigint) ON COMMIT DROP;
INSERT INTO t_b6_t4 SELECT pg_temp.t_b6_n('follower'),pg_temp.t_b6_n('extended'),pg_temp.t_b6_n('follower',true),pg_temp.t_b6_n('extended',true);
-- PRE-B6 BODY START (verbatim from 20290310064943; production prosrc md5 e598faf3be18a21575aa8343e3185442)
CREATE OR REPLACE FUNCTION public.issue_1777_refresh_brand_reach(p_brand_id uuid,p_scope text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,extensions,pg_temp
AS $function$
DECLARE
  v_started timestamptz:=clock_timestamp(); v_generation uuid:=gen_random_uuid();
  v_count bigint; v_digest bytea; v_material_count bigint; v_material_digest bytea;
  v_enabled boolean;
  v_prev_status text; v_prev_generation uuid; v_prev_count bigint; v_prev_digest bytea;
  v_stored_count bigint; v_stored_digest bytea;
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
  -- #4943 B2: the circle has not changed since the current generation was
  -- written, and that generation's stored rows still hash to the same count
  -- and digest (same expression as the equivalence check below), so only
  -- extend its freshness. No brand_reach_members row is written or deleted.
  -- Rows that drifted take the full path and are rewritten. Empty circles keep
  -- the full path: it writes no member rows anyway.
  IF p_scope='follower' THEN
    SELECT followers_status,followers_generation_id,followers_member_count,followers_truth_digest
      INTO v_prev_status,v_prev_generation,v_prev_count,v_prev_digest
      FROM public.brand_reach_refresh_state WHERE brand_id=p_brand_id;
  ELSE
    SELECT extended_status,extended_generation_id,extended_member_count,extended_truth_digest
      INTO v_prev_status,v_prev_generation,v_prev_count,v_prev_digest
      FROM public.brand_reach_refresh_state WHERE brand_id=p_brand_id;
  END IF;
  IF v_prev_status='ready' AND v_count>0 AND v_prev_generation IS NOT NULL
     AND v_prev_count=v_count AND v_prev_digest=v_digest THEN
    SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
      INTO v_stored_count,v_stored_digest FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_prev_generation AND ring=p_scope;
  END IF;
  IF v_stored_count IS NOT NULL AND v_stored_count=v_count AND v_stored_digest=v_digest THEN
    IF p_scope='follower' THEN
      UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=statement_timestamp(),followers_expires_at=statement_timestamp()+interval '5 minutes',followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
      WHERE brand_id=p_brand_id AND followers_status='ready' AND followers_generation_id=v_prev_generation AND followers_truth_digest=v_digest;
    ELSE
      UPDATE public.brand_reach_refresh_state SET extended_refreshed_at=statement_timestamp(),extended_expires_at=statement_timestamp()+interval '5 minutes',extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
      WHERE brand_id=p_brand_id AND extended_status='ready' AND extended_generation_id=v_prev_generation AND extended_truth_digest=v_digest;
    END IF;
    IF FOUND THEN RETURN; END IF;
  END IF;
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
-- PRE-B6 BODY END
DO $t4md5$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure)<>'e598faf3be18a21575aa8343e3185442' THEN
    RAISE EXCEPTION 'T4 setup: the embedded pre-B6 body is not the production body';
  END IF;
END;
$t4md5$;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000b');
SELECT pg_temp.t_b6_snap('b1_before','49430b60-1000-4000-8000-00000000000b');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000b','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000b','extended');
SELECT pg_temp.t_b6_snap('b1','49430b60-1000-4000-8000-00000000000b');
ALTER TABLE public.brand_follows DISABLE TRIGGER issue_1777_brand_follows_source;
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b60-0000-4000-8000-b00000000005','49430b60-1000-4000-8000-00000000000b');
ALTER TABLE public.brand_follows ENABLE TRIGGER issue_1777_brand_follows_source;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000b');
SELECT pg_temp.t_b6_snap('b2_before','49430b60-1000-4000-8000-00000000000b');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000b','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000b','extended');
SELECT pg_temp.t_b6_snap('b2','49430b60-1000-4000-8000-00000000000b');
DO $t4$
DECLARE v_pair text[]; v_scope text; a record; b record; ab record; bb record; a0 record; b0 record;
BEGIN
  IF pg_temp.t_b6_named('49430b60-1000-4000-8000-00000000000b')<>0 THEN RAISE EXCEPTION 'T4 setup: the pre-B6 body named rows'; END IF;
  PERFORM pg_temp.t_b6_expect('T4 setup (pre-B6 body counts nothing)',(SELECT f FROM t_b6_t4),(SELECT e FROM t_b6_t4),(SELECT fc FROM t_b6_t4),(SELECT ec FROM t_b6_t4));
  FOREACH v_pair SLICE 1 IN ARRAY ARRAY[['a0','b0','a0','b0'],['a1','b1','a1_before','b1_before'],['a2','b2','a2_before','b2_before']] LOOP
    FOREACH v_scope IN ARRAY ARRAY['follower','extended'] LOOP
      SELECT * INTO a FROM t_b6_snap WHERE label=v_pair[1] AND scope=v_scope;
      SELECT * INTO b FROM t_b6_snap WHERE label=v_pair[2] AND scope=v_scope;
      SELECT * INTO ab FROM t_b6_snap WHERE label=v_pair[3] AND scope=v_scope;
      SELECT * INTO bb FROM t_b6_snap WHERE label=v_pair[4] AND scope=v_scope;
      IF a.status IS DISTINCT FROM b.status OR a.member_count IS DISTINCT FROM b.member_count OR a.names IS DISTINCT FROM b.names THEN
        RAISE EXCEPTION 'T4 FAIL (%/%): with shadow % % %, without % % %',v_pair[1],v_scope,a.status,a.member_count,a.names,b.status,b.member_count,b.names;
      END IF;
      IF a.expires_at-a.refreshed_at<>interval '5 minutes' OR b.expires_at-b.refreshed_at<>interval '5 minutes' THEN RAISE EXCEPTION 'T4 FAIL (%/%): expiry differs from 5 minutes',v_pair[1],v_scope; END IF;
      IF (a.truth_digest IS NULL)<>(b.truth_digest IS NULL) THEN RAISE EXCEPTION 'T4 FAIL (%/%): digest presence differs',v_pair[1],v_scope; END IF;
      IF v_pair[1]<>'a0' THEN
        IF (a.generation_id IS DISTINCT FROM ab.generation_id)<>(b.generation_id IS DISTINCT FROM bb.generation_id) THEN RAISE EXCEPTION 'T4 FAIL (%/%): generation kept/changed differs',v_pair[1],v_scope; END IF;
        IF a.refreshed_at<=ab.refreshed_at OR b.refreshed_at<=bb.refreshed_at THEN RAISE EXCEPTION 'T4 FAIL (%/%): freshness did not move',v_pair[1],v_scope; END IF;
      END IF;
    END LOOP;
  END LOOP;
  -- Member row writes per step (both scopes of one brand together).
  FOREACH v_pair SLICE 1 IN ARRAY ARRAY[['a1','b1','a1_before','b1_before'],['a2','b2','a2_before','b2_before']] LOOP
    SELECT * INTO a FROM t_b6_snap WHERE label=v_pair[1] AND scope='extended';
    SELECT * INTO b FROM t_b6_snap WHERE label=v_pair[2] AND scope='extended';
    SELECT * INTO ab FROM t_b6_snap WHERE label=v_pair[3] AND scope='follower';
    SELECT * INTO bb FROM t_b6_snap WHERE label=v_pair[4] AND scope='follower';
    IF a.tup_ins-ab.tup_ins<>b.tup_ins-bb.tup_ins OR a.tup_del-ab.tup_del<>b.tup_del-bb.tup_del THEN
      RAISE EXCEPTION 'T4 FAIL (%): member row writes with shadow % / %, without % / %',v_pair[1],a.tup_ins-ab.tup_ins,a.tup_del-ab.tup_del,b.tup_ins-bb.tup_ins,b.tup_del-bb.tup_del;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS T4';
END;
$t4$;
ROLLBACK TO SAVEPOINT t4_base;

-- T5: prune and flush. Marker rows on days and a brand id no fixture uses.
DELETE FROM public.brand_reach_shadow_daily;
INSERT INTO public.brand_reach_shadow_daily(day,scope,ttl_only_refreshes,changed_digests,first_at,last_at)
SELECT d,'follower',10,0,statement_timestamp()-interval '30 days',statement_timestamp()-interval '30 days'
  FROM unnest(ARRAY[(statement_timestamp() AT TIME ZONE 'UTC')::date-20,(statement_timestamp() AT TIME ZONE 'UTC')::date-15,(statement_timestamp() AT TIME ZONE 'UTC')::date-14,(statement_timestamp() AT TIME ZONE 'UTC')::date-3]) d;
INSERT INTO public.brand_reach_shadow(brand_id,scope,at,digest_changed) VALUES
 ('49430b60-2000-4000-8000-000000000005','follower',statement_timestamp()-interval '20 days',true),
 ('49430b60-2000-4000-8000-000000000005','extended',statement_timestamp()-interval '14 days 1 minute',true),
 ('49430b60-2000-4000-8000-000000000005','follower',statement_timestamp()-interval '13 days 23 hours',true),
 ('49430b60-2000-4000-8000-000000000005','extended',statement_timestamp()-interval '1 hour',true);
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
-- A pending tally row the batch must flush.
CREATE TEMP TABLE IF NOT EXISTS issue_4943_b6_shadow_tally(scope text,day date,changed boolean,at timestamptz) ON COMMIT DROP;
INSERT INTO pg_temp.issue_4943_b6_shadow_tally VALUES('extended',(statement_timestamp() AT TIME ZONE 'UTC')::date,false,statement_timestamp());
SELECT public.issue_1777_refresh_brand_reach_batch(1);
DO $t5$
DECLARE v_left interval[]; v_days integer[]; v_today date:=(statement_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
  v_left:=ARRAY(SELECT statement_timestamp()-at FROM public.brand_reach_shadow WHERE brand_id='49430b60-2000-4000-8000-000000000005' ORDER BY at);
  IF cardinality(v_left)<>2 OR v_left[1]>interval '14 days' THEN RAISE EXCEPTION 'T5 FAIL: named rows left after prune %',v_left; END IF;
  v_days:=ARRAY(SELECT v_today-day FROM public.brand_reach_shadow_daily WHERE day<v_today ORDER BY day);
  IF v_days<>ARRAY[14,3] THEN RAISE EXCEPTION 'T5 FAIL: daily rows left %',v_days; END IF;
  IF COALESCE((SELECT ttl_only_refreshes FROM public.brand_reach_shadow_daily WHERE day=v_today AND scope='extended'),0)<1 THEN RAISE EXCEPTION 'T5 FAIL: the batch did not flush the tally'; END IF;
  IF EXISTS(SELECT 1 FROM pg_temp.issue_4943_b6_shadow_tally) THEN RAISE EXCEPTION 'T5 FAIL: tally not emptied by the flush'; END IF;
  RAISE NOTICE 'PASS T5';
END;
$t5$;

-- T6: locking.
DO $t6$
DECLARE v_role text; v_priv text; v_tbl text;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['public.brand_reach_shadow','public.brand_reach_shadow_daily'] LOOP
    FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role','public'] LOOP
      FOREACH v_priv IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
        IF has_table_privilege(v_role,v_tbl,v_priv) THEN RAISE EXCEPTION 'T6 FAIL: % has % on %',v_role,v_priv,v_tbl; END IF;
      END LOOP;
    END LOOP;
    IF has_table_privilege('anon',v_tbl,'SELECT') OR has_table_privilege('authenticated',v_tbl,'SELECT') OR has_table_privilege('public',v_tbl,'SELECT') THEN RAISE EXCEPTION 'T6 FAIL: % is readable by a client role',v_tbl; END IF;
    IF NOT has_table_privilege('service_role',v_tbl,'SELECT') THEN RAISE EXCEPTION 'T6 FAIL: service_role cannot read %',v_tbl; END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=v_tbl::regclass) THEN RAISE EXCEPTION 'T6 FAIL: RLS off on %',v_tbl; END IF;
    IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid=v_tbl::regclass)<>'postgres' THEN RAISE EXCEPTION 'T6 FAIL: owner of %',v_tbl; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename IN ('brand_reach_shadow','brand_reach_shadow_daily')) THEN RAISE EXCEPTION 'T6 FAIL: a policy exists'; END IF;
  IF has_function_privilege('anon','public.issue_4943_b6_reach_shadow_report(integer)','EXECUTE') OR has_function_privilege('authenticated','public.issue_4943_b6_reach_shadow_report(integer)','EXECUTE') OR has_function_privilege('public','public.issue_4943_b6_reach_shadow_report(integer)','EXECUTE') THEN RAISE EXCEPTION 'T6 FAIL: client roles can run the report'; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role','public'] LOOP
    IF has_function_privilege(v_role,'public.issue_4943_b6_reach_shadow_flush()','EXECUTE') THEN RAISE EXCEPTION 'T6 FAIL: % can run the flush',v_role; END IF;
  END LOOP;
  IF has_function_privilege('anon','public.issue_1777_refresh_brand_reach(uuid,text)','EXECUTE') OR has_function_privilege('authenticated','public.issue_1777_refresh_brand_reach_batch(integer)','EXECUTE') THEN RAISE EXCEPTION 'T6 FAIL: refresh grants leaked'; END IF;
  SET LOCAL ROLE service_role;
  PERFORM count(*) FROM public.brand_reach_shadow;
  PERFORM count(*) FROM public.brand_reach_shadow_daily;
  PERFORM * FROM public.issue_4943_b6_reach_shadow_report(14);
  BEGIN
    INSERT INTO public.brand_reach_shadow(brand_id,scope,at,digest_changed) VALUES(gen_random_uuid(),'follower',now(),true);
    RAISE EXCEPTION 'T6 FAIL: service_role inserted a named row';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.brand_reach_shadow_daily SET changed_digests=0;
    RAISE EXCEPTION 'T6 FAIL: service_role updated the daily counters';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.issue_4943_b6_reach_shadow_flush();
    RAISE EXCEPTION 'T6 FAIL: service_role ran the flush';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM count(*) FROM public.brand_reach_shadow_daily;
    RAISE EXCEPTION 'T6 FAIL: authenticated read the daily counters';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.issue_4943_b6_reach_shadow_report(14);
    RAISE EXCEPTION 'T6 FAIL: authenticated ran the report';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM * FROM public.issue_4943_b6_reach_shadow_report(14);
    RAISE EXCEPTION 'T6 FAIL: anon ran the report';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'PASS T6';
END;
$t6$;

-- T7: report verdicts.
DELETE FROM public.brand_reach_shadow;
DELETE FROM public.brand_reach_shadow_daily;
TRUNCATE pg_temp.issue_4943_b6_shadow_tally;
DO $t7a$
DECLARE v record; n integer:=0;
BEGIN
  FOR v IN SELECT * FROM public.issue_4943_b6_reach_shadow_report(14) LOOP
    n:=n+1;
    IF v.safe_to_switch OR v.ttl_only_refreshes<>0 OR v.changed_digests<>0 OR v.first_at IS NOT NULL THEN RAISE EXCEPTION 'T7a FAIL: no data gave %',row_to_json(v); END IF;
  END LOOP;
  IF n<>2 THEN RAISE EXCEPTION 'T7a FAIL: % scope rows (want 2)',n; END IF;
  RAISE NOTICE 'PASS T7a';
END;
$t7a$;
-- 15 clean UTC days (today-14 .. today), 100 refreshes a day per scope.
INSERT INTO public.brand_reach_shadow_daily(day,scope,ttl_only_refreshes,changed_digests,first_at,last_at)
SELECT d::date,sc,100,0,d+interval '1 hour',d+interval '23 hours'
  FROM generate_series(((statement_timestamp() AT TIME ZONE 'UTC')::date-14)::timestamp,((statement_timestamp() AT TIME ZONE 'UTC')::date)::timestamp,interval '1 day') g(dd)
  CROSS JOIN LATERAL (SELECT g.dd AT TIME ZONE 'UTC' AS d) x
  CROSS JOIN (VALUES('follower'),('extended')) s(sc);
DO $t7b$
DECLARE v record;
BEGIN
  FOR v IN SELECT * FROM public.issue_4943_b6_reach_shadow_report(14) LOOP
    IF NOT v.safe_to_switch OR v.ttl_only_refreshes<>1400 OR v.changed_digests<>0
       OR v.first_at IS DISTINCT FROM (SELECT min(x.first_at) FROM public.brand_reach_shadow_daily x WHERE x.scope=v.scope AND x.day>(statement_timestamp() AT TIME ZONE 'UTC')::date-14) THEN
      RAISE EXCEPTION 'T7b FAIL (positive control): %',row_to_json(v);
    END IF;
  END LOOP;
  FOR v IN SELECT * FROM public.issue_4943_b6_reach_shadow_report(1) LOOP
    IF v.ttl_only_refreshes<>100 OR NOT v.safe_to_switch THEN RAISE EXCEPTION 'T7b FAIL: 1-day window %',row_to_json(v); END IF;
  END LOOP;
  RAISE NOTICE 'PASS T7b';
END;
$t7b$;
UPDATE public.brand_reach_shadow_daily SET changed_digests=1 WHERE scope='follower' AND day=(statement_timestamp() AT TIME ZONE 'UTC')::date-2;
DO $t7c$
BEGIN
  IF (SELECT safe_to_switch FROM public.issue_4943_b6_reach_shadow_report(14) WHERE scope='follower') THEN RAISE EXCEPTION 'T7c FAIL: one counted changed digest still safe'; END IF;
  IF (SELECT changed_digests FROM public.issue_4943_b6_reach_shadow_report(14) WHERE scope='follower')<>1 THEN RAISE EXCEPTION 'T7c FAIL: changed count'; END IF;
  IF NOT (SELECT safe_to_switch FROM public.issue_4943_b6_reach_shadow_report(14) WHERE scope='extended') THEN RAISE EXCEPTION 'T7c FAIL: the clean scope lost its verdict'; END IF;
  RAISE NOTICE 'PASS T7c';
END;
$t7c$;
UPDATE public.brand_reach_shadow_daily SET changed_digests=0;
INSERT INTO public.brand_reach_shadow(brand_id,scope,at,digest_changed) VALUES('49430b60-2000-4000-8000-000000000007','extended',statement_timestamp()-interval '1 day',true);
DO $t7c2$
BEGIN
  IF (SELECT safe_to_switch FROM public.issue_4943_b6_reach_shadow_report(14) WHERE scope='extended') THEN RAISE EXCEPTION 'T7c FAIL: a named changed digest still safe'; END IF;
  IF NOT (SELECT safe_to_switch FROM public.issue_4943_b6_reach_shadow_report(14) WHERE scope='follower') THEN RAISE EXCEPTION 'T7c FAIL: the clean scope lost its verdict'; END IF;
  RAISE NOTICE 'PASS T7c2';
END;
$t7c2$;
DELETE FROM public.brand_reach_shadow;
DELETE FROM public.brand_reach_shadow_daily WHERE day<(statement_timestamp() AT TIME ZONE 'UTC')::date-13;
DO $t7d$
DECLARE v record;
BEGIN
  FOR v IN SELECT * FROM public.issue_4943_b6_reach_shadow_report(14) LOOP
    IF v.safe_to_switch THEN RAISE EXCEPTION 'T7d FAIL: under 14 days of data is safe %',row_to_json(v); END IF;
  END LOOP;
  BEGIN PERFORM * FROM public.issue_4943_b6_reach_shadow_report(0); RAISE EXCEPTION 'T7d FAIL: days=0 accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM * FROM public.issue_4943_b6_reach_shadow_report(15); RAISE EXCEPTION 'T7d FAIL: days=15 accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM * FROM public.issue_4943_b6_reach_shadow_report(NULL); RAISE EXCEPTION 'T7d FAIL: days=NULL accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  RAISE NOTICE 'PASS T7d';
END;
$t7d$;

-- T8: shadow logging only.
DO $t8$
DECLARE v_src text; v_a integer; v_b integer;
BEGIN
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure;
  v_a:=position('  -- #4943 B6 shadow:' IN v_src);
  v_b:=position(E'  IF v_prev_status=''ready'' AND v_count>0' IN v_src);
  IF v_a=0 OR v_b<=v_a THEN RAISE EXCEPTION 'T8 FAIL: refresh shadow block not found'; END IF;
  IF md5(substr(v_src,1,v_a-1)||substr(v_src,v_b))<>'e598faf3be18a21575aa8343e3185442' THEN RAISE EXCEPTION 'T8 FAIL: refresh changed outside the shadow block'; END IF;
  IF (SELECT count(*) FROM regexp_matches(v_src,'interval ''5 minutes''','g'))<>4 THEN RAISE EXCEPTION 'T8 FAIL: the 5-minute expiry moved'; END IF;
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid='public.issue_1777_refresh_brand_reach_batch(integer)'::regprocedure;
  v_a:=position('  -- #4943 B6 shadow flush' IN v_src);
  v_b:=position(E'  RETURN v_done;' IN v_src);
  IF v_a=0 OR v_b<=v_a THEN RAISE EXCEPTION 'T8 FAIL: batch flush block not found'; END IF;
  v_src:=substr(v_src,1,v_a-1)||substr(v_src,v_b);
  v_a:=position('    -- #4943 B6 shadow retention' IN v_src);
  v_b:=position(E'  END IF;\n  SELECT opened_at,redirtied_for' IN v_src);
  IF v_a=0 OR v_b<=v_a THEN RAISE EXCEPTION 'T8 FAIL: batch prune block not found'; END IF;
  IF md5(substr(v_src,1,v_a-1)||substr(v_src,v_b))<>'5dde53c4213c03b5ef6780f27c07125d' THEN RAISE EXCEPTION 'T8 FAIL: batch changed outside the B6 blocks'; END IF;
  IF (SELECT proconfig FROM pg_proc WHERE oid='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure)<>ARRAY['search_path=public, extensions, pg_temp'] THEN RAISE EXCEPTION 'T8 FAIL: refresh search_path'; END IF;
  RAISE NOTICE 'PASS T8';
END;
$t8$;

-- T9: a broken shadow never fails a refresh or the batch.
-- Brand A is ready; each case removes a follower with the trigger disabled
-- (a changed circle, so both the tally and the named row are attempted).
CREATE TEMP TABLE t_b6_t9(label text PRIMARY KEY,status text,member_count bigint,expected bigint) ON COMMIT DROP;
-- T9a the named-row table is dropped
SAVEPOINT t9a;
DROP TABLE public.brand_reach_shadow;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
ALTER TABLE public.brand_follows DISABLE TRIGGER issue_1777_brand_follows_source;
DELETE FROM public.brand_follows WHERE user_id='49430b60-0000-4000-8000-a00000000003' AND brand_id='49430b60-1000-4000-8000-00000000000a';
ALTER TABLE public.brand_follows ENABLE TRIGGER issue_1777_brand_follows_source;
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
SELECT followers_status AS t9a_s,COALESCE(followers_member_count,-1) AS t9a_n,(SELECT count(*) FROM public.issue_1777_resolve_brand_circle_members('49430b60-1000-4000-8000-00000000000a','follower',NULL)) AS t9a_e FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000a'\gset
ROLLBACK TO SAVEPOINT t9a;
-- T9b the owner lost INSERT on the named-row table (a locked-out table)
SAVEPOINT t9b;
REVOKE INSERT ON public.brand_reach_shadow FROM postgres;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
ALTER TABLE public.brand_follows DISABLE TRIGGER issue_1777_brand_follows_source;
DELETE FROM public.brand_follows WHERE user_id='49430b60-0000-4000-8000-a00000000003' AND brand_id='49430b60-1000-4000-8000-00000000000a';
ALTER TABLE public.brand_follows ENABLE TRIGGER issue_1777_brand_follows_source;
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
SELECT followers_status AS t9b_s,COALESCE(followers_member_count,-1) AS t9b_n,(SELECT count(*) FROM public.issue_1777_resolve_brand_circle_members('49430b60-1000-4000-8000-00000000000a','follower',NULL)) AS t9b_e FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000a'\gset
ROLLBACK TO SAVEPOINT t9b;
-- T9c the session tally is broken (wrong shape)
SAVEPOINT t9c;
DROP TABLE IF EXISTS pg_temp.issue_4943_b6_shadow_tally;
CREATE TEMP TABLE issue_4943_b6_shadow_tally(broken integer NOT NULL) ON COMMIT DROP;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','follower');
SELECT CASE WHEN followers_refreshed_at>statement_timestamp()-interval '10 seconds' THEN followers_status ELSE 'not refreshed' END AS t9c_s,COALESCE(followers_member_count,-1) AS t9c_n,(SELECT count(*) FROM public.issue_1777_resolve_brand_circle_members('49430b60-1000-4000-8000-00000000000a','follower',NULL)) AS t9c_e FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000a'\gset
-- T9d the daily table is dropped: the batch still runs and returns
DROP TABLE public.brand_reach_shadow_daily;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
SELECT public.issue_1777_refresh_brand_reach_batch(2) AS t9d_done \gset
SELECT followers_status AS t9d_s,COALESCE(followers_member_count,-1) AS t9d_n,:t9d_done AS t9d_e FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000a'\gset
ROLLBACK TO SAVEPOINT t9c;
INSERT INTO t_b6_t9 VALUES('t9a',:'t9a_s',:t9a_n,:t9a_e),('t9b',:'t9b_s',:t9b_n,:t9b_e),('t9c',:'t9c_s',:t9c_n,:t9c_e),('t9d',:'t9d_s',:t9d_n,:t9d_e);
DO $t9$
DECLARE v record;
BEGIN
  IF (SELECT count(*) FROM t_b6_t9)<>4 THEN RAISE EXCEPTION 'T9 FAIL: only % of 4 cases recorded a refreshed state (%)',(SELECT count(*) FROM t_b6_t9),(SELECT array_agg(label) FROM t_b6_t9); END IF;
  FOR v IN SELECT * FROM t_b6_t9 WHERE label IN ('t9a','t9b','t9c') LOOP
    IF v.status<>'ready' OR v.member_count<>v.expected THEN RAISE EXCEPTION 'T9 FAIL (%): refresh result %',v.label,row_to_json(v); END IF;
  END LOOP;
  IF (SELECT member_count FROM t_b6_t9 WHERE label='t9a')<>2 OR (SELECT member_count FROM t_b6_t9 WHERE label='t9b')<>2 THEN RAISE EXCEPTION 'T9a FAIL: the changed circle was not written'; END IF;
  IF (SELECT expected FROM t_b6_t9 WHERE label='t9d')<1 OR (SELECT status FROM t_b6_t9 WHERE label='t9d')<>'ready' THEN RAISE EXCEPTION 'T9d FAIL: the batch refreshed nothing %',(SELECT row_to_json(t) FROM t_b6_t9 t WHERE label='t9d'); END IF;
  RAISE NOTICE 'PASS T9';
END;
$t9$;

ROLLBACK;
