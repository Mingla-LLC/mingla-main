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
--       verbatim); status, counts, names, generations and member row writes
--       equal brand A's, and the pre-B6 body counts nothing. Expiry: 24 h to
--       25 h on the deployed body, 5 minutes on the pre-B6 body
--   T5  the batch prunes daily rows and named rows older than 14 days, keeps
--       the rest, and flushes this run's tally
--   T6  locking: only service_role reads; nobody but the owner writes; the
--       flush runs for nobody; anon and authenticated cannot run the report
--   T7  report: safe_to_switch false with no data, true with 14 clean days,
--       weekends and a Blast (positive control); false with one changed digest
--       (counted or named), one failed write, one flush fault, no Blast, a
--       missing Saturday, or under 14 days; days outside 1..14 rejected
--   T8  the deployed bodies minus the marked B6 blocks are byte-identical to
--       production (refresh e598faf3..., batch 5dde53c4...), apart from the
--       four stored expiries the B6 switch moved to 24 h to 25 h
--   T9  a dropped named-row table, a revoked insert, a broken tally and a
--       dropped daily table each leave the refresh (and the batch) succeeding
--       with its normal result; the failed flush leaves a fault row
--   T10 tester case: a follower added with its trigger disabled while the
--       named-row table rejects every row (CHECK(false)) still counts the
--       changed digest and the failed write, and safe_to_switch is false even
--       with 14 clean days before it
--   T11 a tally table forged by service_role is refused: its rows are not
--       counted and the flush is recorded as a fault; service_role cannot write
--       into the refresh's own tally
--   T13 coverage: 14 clean days with 1440 flushes a day (the '* * * * *'
--       schedule) are safe; a day at 97 % gives false; a day at 99 % plus a
--       rolled-back batch run gives true; day -14 short of runs gives false; a
--       shadow broken and staying broken (daily, faults and named-row tables
--       all failing) gives false because the newest flush is stale; a fault
--       at 00:30 on UTC day -14 survives the batch prune and still gives false;
--       a day with 300 flushes stored under the every-minute schedule stays
--       false after the job is changed to */5 (each day keeps its own
--       expected_runs, the larger one when it changed mid-day)
--   T12 (separate transactions, two sessions via dblink) an ACCESS EXCLUSIVE
--       lock held on brand_reach_shadow, then on brand_reach_shadow_daily,
--       delays the batch by under 1 s, the refresh still writes its result,
--       and the blocked write is counted
-- Each refresh is its own top-level statement so statement_timestamp() moves.
-- MINGLA-INVARIANT: I-4943-B6-1 | issue #4943 | every TTL-only brand reach refresh (scope 'ready', no queued dirty mark) is counted in brand_reach_shadow_daily (via the batch flush) and, when its resolved circle differs from the stored one, named in brand_reach_shadow; dirty, failed and disabled refreshes count nothing; a failing shadow write never fails a refresh or the batch; the refresh result is the same with or without the shadow; both shadow tables are readable only by service_role and written only by the owner.
BEGIN;
SET LOCAL client_min_messages=warning;
DELETE FROM public.brand_reach_refresh_state s WHERE NOT EXISTS(SELECT 1 FROM public.brands b WHERE b.id=s.brand_id);
DELETE FROM public.brand_reach_shadow;
DELETE FROM public.brand_reach_shadow_daily;
DELETE FROM public.brand_reach_shadow_faults;
-- The batch's cron job, active and every minute, inside this transaction only.
UPDATE cron.job SET active=true,schedule='* * * * *' WHERE jobname='issue_1777_brand_reach_refresh';
DO $cronjob$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM cron.job WHERE jobname='issue_1777_brand_reach_refresh' AND active AND command ~ 'issue_1777_refresh_brand_reach_batch') THEN RAISE EXCEPTION 'setup: cron job issue_1777_brand_reach_refresh missing'; END IF;
END;
$cronjob$;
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
-- Simulate expiry: push both ready scopes' clocks 26 hours into the past.
-- #4943 B6 switch (20290415004943): was 10 minutes, which no longer expires a
-- 24 h to 25 h window.
CREATE FUNCTION pg_temp.t_b6_age(p_brand uuid) RETURNS void LANGUAGE sql AS $age$
  UPDATE public.brand_reach_refresh_state SET
    followers_refreshed_at=followers_refreshed_at-interval '26 hours',followers_expires_at=followers_expires_at-interval '26 hours',
    extended_refreshed_at=extended_refreshed_at-interval '26 hours',extended_expires_at=extended_expires_at-interval '26 hours'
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
  IF COALESCE((SELECT sum(failed_writes) FROM public.brand_reach_shadow_daily),0)<>0 OR EXISTS(SELECT 1 FROM public.brand_reach_shadow_faults) THEN RAISE EXCEPTION '% FAIL: a shadow write failed',p_label; END IF;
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
      -- #4943 B6 switch (20290415004943): the deployed body stores 24 h to 25 h, the
      -- embedded pre-B6 body still 5 minutes (b0 was written before it was swapped in).
      IF a.expires_at-a.refreshed_at NOT BETWEEN interval '24 hours' AND interval '25 hours'
         OR (v_pair[2]='b0' AND b.expires_at-b.refreshed_at NOT BETWEEN interval '24 hours' AND interval '25 hours')
         OR (v_pair[2]<>'b0' AND b.expires_at-b.refreshed_at<>interval '5 minutes') THEN RAISE EXCEPTION 'T4 FAIL (%/%): expiry % on brand A, % on brand B',v_pair[1],v_scope,a.expires_at-a.refreshed_at,b.expires_at-b.refreshed_at; END IF;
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
DELETE FROM public.brand_reach_shadow_faults;
INSERT INTO public.brand_reach_shadow_daily(day,scope,ttl_only_refreshes,changed_digests,first_at,last_at)
SELECT d,'follower',10,0,statement_timestamp()-interval '30 days',statement_timestamp()-interval '30 days'
  FROM unnest(ARRAY[(statement_timestamp() AT TIME ZONE 'UTC')::date-20,(statement_timestamp() AT TIME ZONE 'UTC')::date-15,(statement_timestamp() AT TIME ZONE 'UTC')::date-14,(statement_timestamp() AT TIME ZONE 'UTC')::date-3]) d;
INSERT INTO public.brand_reach_shadow(brand_id,scope,at,digest_changed) VALUES
 ('49430b60-2000-4000-8000-000000000005','follower',statement_timestamp()-interval '20 days',true),
 ('49430b60-2000-4000-8000-000000000005','extended',(((statement_timestamp() AT TIME ZONE 'UTC')::date-14)::timestamp AT TIME ZONE 'UTC')-interval '1 minute',true),
 ('49430b60-2000-4000-8000-000000000005','follower',(((statement_timestamp() AT TIME ZONE 'UTC')::date-14)::timestamp AT TIME ZONE 'UTC')+interval '30 minutes',true),
 ('49430b60-2000-4000-8000-000000000005','extended',statement_timestamp()-interval '1 hour',true);
INSERT INTO public.brand_reach_shadow_faults(at,stage,sql_state) VALUES((((statement_timestamp() AT TIME ZONE 'UTC')::date-14)::timestamp AT TIME ZONE 'UTC')-interval '1 minute','flush','T5old'),((((statement_timestamp() AT TIME ZONE 'UTC')::date-14)::timestamp AT TIME ZONE 'UTC')+interval '30 minutes','flush','T5kept');
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
-- A pending tally row (a TTL-only refresh outside the batch) the batch must flush.
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','extended');
SELECT public.issue_1777_refresh_brand_reach_batch(1);
DO $t5$
DECLARE v_left interval[]; v_days integer[]; v_today date:=(statement_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
  v_left:=ARRAY(SELECT statement_timestamp()-at FROM public.brand_reach_shadow WHERE brand_id='49430b60-2000-4000-8000-000000000005' ORDER BY at);
  IF cardinality(v_left)<>2 OR (SELECT min(at) FROM public.brand_reach_shadow WHERE brand_id='49430b60-2000-4000-8000-000000000005')<>(((statement_timestamp() AT TIME ZONE 'UTC')::date-14)::timestamp AT TIME ZONE 'UTC')+interval '30 minutes' THEN RAISE EXCEPTION 'T5 FAIL: named rows left after prune %',v_left; END IF;
  IF ARRAY(SELECT sql_state FROM public.brand_reach_shadow_faults ORDER BY at)<>ARRAY['T5kept'] THEN RAISE EXCEPTION 'T5 FAIL: faults left after prune %',ARRAY(SELECT sql_state FROM public.brand_reach_shadow_faults ORDER BY at); END IF;
  IF (SELECT array_agg(DISTINCT expected_runs) FROM public.brand_reach_shadow_daily WHERE day=v_today)<>ARRAY[1440::numeric] THEN RAISE EXCEPTION 'T5 FAIL: the flush did not store the expected runs'; END IF;
  IF (SELECT min(flushes) FROM public.brand_reach_shadow_daily WHERE day=v_today)<1 OR (SELECT min(last_flush_at) FROM public.brand_reach_shadow_daily WHERE day=v_today) IS NULL THEN RAISE EXCEPTION 'T5 FAIL: the flush was not counted on both scopes'; END IF;
  v_days:=ARRAY(SELECT v_today-day FROM public.brand_reach_shadow_daily WHERE day<v_today ORDER BY day);
  IF v_days<>ARRAY[14,3] THEN RAISE EXCEPTION 'T5 FAIL: daily rows left %',v_days; END IF;
  IF COALESCE((SELECT ttl_only_refreshes FROM public.brand_reach_shadow_daily WHERE day=v_today AND scope='extended'),0)<1 THEN RAISE EXCEPTION 'T5 FAIL: the batch did not flush the tally'; END IF;
  IF EXISTS(SELECT 1 FROM pg_temp.issue_4943_b6_shadow_tally) THEN RAISE EXCEPTION 'T5 FAIL: tally not emptied by the flush'; END IF;
  IF EXISTS(SELECT 1 FROM public.brand_reach_shadow_faults WHERE sql_state<>'T5kept') OR (SELECT sum(failed_writes) FROM public.brand_reach_shadow_daily)<>0 THEN RAISE EXCEPTION 'T5 FAIL: a clean batch recorded a failure'; END IF;
  RAISE NOTICE 'PASS T5';
END;
$t5$;

-- T6: locking.
DO $t6$
DECLARE v_role text; v_priv text; v_tbl text;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['public.brand_reach_shadow','public.brand_reach_shadow_daily','public.brand_reach_shadow_faults'] LOOP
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
  IF EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename IN ('brand_reach_shadow','brand_reach_shadow_daily','brand_reach_shadow_faults')) THEN RAISE EXCEPTION 'T6 FAIL: a policy exists'; END IF;
  IF has_function_privilege('anon','public.issue_4943_b6_reach_shadow_report(integer)','EXECUTE') OR has_function_privilege('authenticated','public.issue_4943_b6_reach_shadow_report(integer)','EXECUTE') OR has_function_privilege('public','public.issue_4943_b6_reach_shadow_report(integer)','EXECUTE') THEN RAISE EXCEPTION 'T6 FAIL: client roles can run the report'; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role','public'] LOOP
    IF has_function_privilege(v_role,'public.issue_4943_b6_reach_shadow_flush()','EXECUTE') THEN RAISE EXCEPTION 'T6 FAIL: % can run the flush',v_role; END IF;
    IF has_function_privilege(v_role,'public.issue_4943_b6_reach_shadow_note_failure(text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'T6 FAIL: % can run note_failure',v_role; END IF;
  END LOOP;
  IF has_function_privilege('anon','public.issue_1777_refresh_brand_reach(uuid,text)','EXECUTE') OR has_function_privilege('authenticated','public.issue_1777_refresh_brand_reach_batch(integer)','EXECUTE') THEN RAISE EXCEPTION 'T6 FAIL: refresh grants leaked'; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role','public'] LOOP
    IF has_function_privilege(v_role,'public.issue_4943_b6_cron_runs_per_day(text)','EXECUTE') THEN RAISE EXCEPTION 'T6 FAIL: % can run the cron helper',v_role; END IF;
  END LOOP;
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
DELETE FROM public.brand_reach_shadow_faults;
TRUNCATE pg_temp.issue_4943_b6_shadow_tally;
DELETE FROM public.marketing_campaigns WHERE status='sent';
UPDATE public.marketing_send_groups SET started_at=NULL WHERE started_at IS NOT NULL;
DO $t7a$
DECLARE v record; n integer:=0;
BEGIN
  FOR v IN SELECT * FROM public.issue_4943_b6_reach_shadow_report(14) LOOP
    n:=n+1;
    IF v.safe_to_switch OR v.ttl_only_refreshes<>0 OR v.changed_digests<>0 OR v.failed_writes<>0 OR v.blasts_in_window<>0 OR v.first_at IS NOT NULL OR v.expected_runs_per_day<>1440 THEN RAISE EXCEPTION 'T7a FAIL: no data gave %',row_to_json(v); END IF;
  END LOOP;
  IF n<>2 THEN RAISE EXCEPTION 'T7a FAIL: % scope rows (want 2)',n; END IF;
  RAISE NOTICE 'PASS T7a';
END;
$t7a$;
-- 15 clean UTC days (today-14 .. today), 100 refreshes and every scheduled
-- flush (1440) a day per scope; today's newest flush is now.
INSERT INTO public.brand_reach_shadow_daily(day,scope,ttl_only_refreshes,changed_digests,flushes,expected_runs,first_at,last_at,last_flush_at)
SELECT d::date,sc,100,0,1440,1440,d+interval '1 hour',d+interval '23 hours',CASE WHEN d::date=(statement_timestamp() AT TIME ZONE 'UTC')::date THEN statement_timestamp() ELSE d+interval '23 hours' END
  FROM generate_series(((statement_timestamp() AT TIME ZONE 'UTC')::date-14)::timestamp,((statement_timestamp() AT TIME ZONE 'UTC')::date)::timestamp,interval '1 day') g(dd)
  CROSS JOIN LATERAL (SELECT g.dd AT TIME ZONE 'UTC' AS d) x
  CROSS JOIN (VALUES('follower'),('extended')) s(sc);
-- One Blast sent yesterday.
INSERT INTO public.marketing_audiences(id,account_id,brand_id,name,query_definition)
VALUES('49430b60-3000-4000-8000-000000000002','49430b60-0000-4000-8000-000000000001','49430b60-1000-4000-8000-00000000000a','B6 audience','{"kind":"manual_group"}'::jsonb);
INSERT INTO public.marketing_campaigns(id,account_id,brand_id,audience_id,name,channel,channel_payload,status,sent_at)
VALUES('49430b60-3000-4000-8000-000000000001','49430b60-0000-4000-8000-000000000001','49430b60-1000-4000-8000-00000000000a','49430b60-3000-4000-8000-000000000002','B6 blast','push','{"kind":"push","body":"hi"}'::jsonb,'sent',statement_timestamp()-interval '1 day');
DO $t7b$
DECLARE v record;
BEGIN
  FOR v IN SELECT * FROM public.issue_4943_b6_reach_shadow_report(14) LOOP
    IF NOT v.safe_to_switch OR v.expected_runs_per_day<>1440 OR v.ttl_only_refreshes<>1400 OR v.changed_digests<>0 OR v.failed_writes<>0 OR v.blasts_in_window<>1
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
-- One failed write, one flush fault, no Blast, a missing Saturday: each alone is not safe.
CREATE FUNCTION pg_temp.t_b6_safe() RETURNS boolean[] LANGUAGE sql AS $s$
  SELECT ARRAY(SELECT safe_to_switch FROM public.issue_4943_b6_reach_shadow_report(14) ORDER BY scope DESC);
$s$;
DO $t7e$
BEGIN
  IF pg_temp.t_b6_safe()<>ARRAY[true,true] THEN RAISE EXCEPTION 'T7e setup: not back to safe %',pg_temp.t_b6_safe(); END IF;
  UPDATE public.brand_reach_shadow_daily SET failed_writes=1 WHERE scope='extended' AND day=(statement_timestamp() AT TIME ZONE 'UTC')::date-5;
  IF pg_temp.t_b6_safe()<>ARRAY[true,false] THEN RAISE EXCEPTION 'T7e FAIL: one failed write gave %',pg_temp.t_b6_safe(); END IF;
  IF (SELECT failed_writes FROM public.issue_4943_b6_reach_shadow_report(14) WHERE scope='extended')<>1 THEN RAISE EXCEPTION 'T7e FAIL: failed_writes not reported'; END IF;
  UPDATE public.brand_reach_shadow_daily SET failed_writes=0;
  INSERT INTO public.brand_reach_shadow_faults(at,stage,sql_state) VALUES(statement_timestamp()-interval '3 days','flush','55P03');
  IF pg_temp.t_b6_safe()<>ARRAY[false,false] THEN RAISE EXCEPTION 'T7e FAIL: a flush fault gave %',pg_temp.t_b6_safe(); END IF;
  DELETE FROM public.brand_reach_shadow_faults;
  UPDATE public.marketing_campaigns SET status='failed',sent_at=NULL WHERE id='49430b60-3000-4000-8000-000000000001';
  IF pg_temp.t_b6_safe()<>ARRAY[false,false] THEN RAISE EXCEPTION 'T7e FAIL: no Blast gave %',pg_temp.t_b6_safe(); END IF;
  UPDATE public.marketing_campaigns SET status='sent',sent_at=statement_timestamp()-interval '1 day' WHERE id='49430b60-3000-4000-8000-000000000001';
  UPDATE public.brand_reach_shadow_daily SET ttl_only_refreshes=0 WHERE scope='follower' AND day=(SELECT max(day) FROM public.brand_reach_shadow_daily WHERE extract(isodow FROM day)=6 AND day<(statement_timestamp() AT TIME ZONE 'UTC')::date);
  IF pg_temp.t_b6_safe()<>ARRAY[false,true] THEN RAISE EXCEPTION 'T7e FAIL: a missing Saturday gave %',pg_temp.t_b6_safe(); END IF;
  UPDATE public.brand_reach_shadow_daily SET ttl_only_refreshes=100;
  IF pg_temp.t_b6_safe()<>ARRAY[true,true] THEN RAISE EXCEPTION 'T7e FAIL: not safe again %',pg_temp.t_b6_safe(); END IF;
  RAISE NOTICE 'PASS T7e';
END;
$t7e$;
-- T13: coverage. Starts safe (T7e).
CREATE FUNCTION pg_temp.t_b6_fresh() RETURNS void LANGUAGE sql AS $f$
  UPDATE public.brand_reach_shadow_daily SET last_flush_at=statement_timestamp() WHERE day=(statement_timestamp() AT TIME ZONE 'UTC')::date;
$f$;
SAVEPOINT t13;
DO $t13a$
DECLARE v_d date:=(statement_timestamp() AT TIME ZONE 'UTC')::date-3;
BEGIN
  PERFORM pg_temp.t_b6_fresh();
  IF pg_temp.t_b6_safe()<>ARRAY[true,true] THEN RAISE EXCEPTION 'T13 setup: not safe %',pg_temp.t_b6_safe(); END IF;
  UPDATE public.brand_reach_shadow_daily SET flushes=1397 WHERE scope='follower' AND day=v_d;
  IF pg_temp.t_b6_safe()<>ARRAY[false,true] THEN RAISE EXCEPTION 'T13a FAIL: a day at 97 pct gave %',pg_temp.t_b6_safe(); END IF;
  UPDATE public.brand_reach_shadow_daily SET flushes=1426 WHERE scope='follower' AND day=v_d;
  IF pg_temp.t_b6_safe()<>ARRAY[true,true] THEN RAISE EXCEPTION 'T13a FAIL: a day at 99 pct gave %',pg_temp.t_b6_safe(); END IF;
  RAISE NOTICE 'PASS T13a';
END;
$t13a$;
-- A rolled-back batch run changes nothing.
SAVEPOINT t13_rb;
SELECT public.issue_1777_refresh_brand_reach_batch(1);
ROLLBACK TO SAVEPOINT t13_rb;
DO $t13b$
BEGIN
  PERFORM pg_temp.t_b6_fresh();
  IF pg_temp.t_b6_safe()<>ARRAY[true,true] THEN RAISE EXCEPTION 'T13b FAIL: 99 pct and a rolled-back run gave %',pg_temp.t_b6_safe(); END IF;
  -- Day -14 is a full day and is judged on coverage.
  UPDATE public.brand_reach_shadow_daily SET flushes=1000 WHERE scope='extended' AND day=(statement_timestamp() AT TIME ZONE 'UTC')::date-14;
  IF pg_temp.t_b6_safe()<>ARRAY[true,false] THEN RAISE EXCEPTION 'T13b FAIL: day -14 short of runs gave %',pg_temp.t_b6_safe(); END IF;
  UPDATE public.brand_reach_shadow_daily SET flushes=1440 WHERE day=(statement_timestamp() AT TIME ZONE 'UTC')::date-14;
  IF pg_temp.t_b6_safe()<>ARRAY[true,true] THEN RAISE EXCEPTION 'T13b FAIL: not safe again %',pg_temp.t_b6_safe(); END IF;
  RAISE NOTICE 'PASS T13b';
END;
$t13b$;
-- A normal batch run keeps it safe and counts one flush per scope.
SELECT sum(flushes) AS t13_before FROM public.brand_reach_shadow_daily WHERE day=(statement_timestamp() AT TIME ZONE 'UTC')::date \gset
SELECT public.issue_1777_refresh_brand_reach_batch(1);
CREATE TEMP TABLE t_b6_t13(before bigint) ON COMMIT DROP;
INSERT INTO t_b6_t13 VALUES(:t13_before);
DO $t13c$
BEGIN
  IF (SELECT sum(flushes) FROM public.brand_reach_shadow_daily WHERE day=(statement_timestamp() AT TIME ZONE 'UTC')::date)<>(SELECT before FROM t_b6_t13)+2 THEN RAISE EXCEPTION 'T13c FAIL: a batch run did not count one flush per scope'; END IF;
  IF pg_temp.t_b6_safe()<>ARRAY[true,true] THEN RAISE EXCEPTION 'T13c FAIL: a normal run gave %',pg_temp.t_b6_safe(); END IF;
  RAISE NOTICE 'PASS T13c';
END;
$t13c$;
-- Broken and staying broken: the newest flush is 6 minutes old and this run
-- loses everything (daily, faults and named rows all fail).
UPDATE public.brand_reach_shadow_daily SET last_flush_at=statement_timestamp()-interval '6 minutes' WHERE day>=(statement_timestamp() AT TIME ZONE 'UTC')::date-1;
ALTER TABLE public.brand_reach_shadow_daily ADD CONSTRAINT t_b6_f CHECK (false) NOT VALID;
ALTER TABLE public.brand_reach_shadow_faults ADD CONSTRAINT t_b6_f CHECK (false) NOT VALID;
ALTER TABLE public.brand_reach_shadow ADD CONSTRAINT t_b6_f CHECK (false) NOT VALID;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
ALTER TABLE public.brand_follows DISABLE TRIGGER issue_1777_brand_follows_source;
DELETE FROM public.brand_follows WHERE user_id='49430b60-0000-4000-8000-a00000000001' AND brand_id='49430b60-1000-4000-8000-00000000000a';
ALTER TABLE public.brand_follows ENABLE TRIGGER issue_1777_brand_follows_source;
SELECT public.issue_1777_refresh_brand_reach_batch(80);
ALTER TABLE public.brand_reach_shadow_daily DROP CONSTRAINT t_b6_f;
ALTER TABLE public.brand_reach_shadow_faults DROP CONSTRAINT t_b6_f;
ALTER TABLE public.brand_reach_shadow DROP CONSTRAINT t_b6_f;
DO $t13d$
BEGIN
  IF EXISTS(SELECT 1 FROM public.brand_reach_shadow_faults) OR (SELECT sum(changed_digests)+sum(failed_writes) FROM public.brand_reach_shadow_daily)<>0 THEN RAISE EXCEPTION 'T13d setup: the lost run left a record'; END IF;
  IF pg_temp.t_b6_safe()<>ARRAY[false,false] THEN RAISE EXCEPTION 'T13d FAIL: a broken shadow with a stale flush gave %',pg_temp.t_b6_safe(); END IF;
  PERFORM pg_temp.t_b6_fresh();
  IF pg_temp.t_b6_safe()<>ARRAY[true,true] THEN RAISE EXCEPTION 'T13d FAIL: a fresh flush did not restore %',pg_temp.t_b6_safe(); END IF;
  RAISE NOTICE 'PASS T13d';
END;
$t13d$;
ROLLBACK TO SAVEPOINT t13;
-- A day judged by the schedule in force on that day, not today's.
SAVEPOINT t13f;
UPDATE public.brand_reach_shadow_daily SET flushes=300 WHERE scope='follower' AND day=(statement_timestamp() AT TIME ZONE 'UTC')::date-3;
UPDATE cron.job SET schedule='*/5 * * * *' WHERE jobname='issue_1777_brand_reach_refresh';
SELECT public.issue_1777_refresh_brand_reach_batch(1);
DO $t13f$
BEGIN
  IF (SELECT max(expected_runs_per_day) FROM public.issue_4943_b6_reach_shadow_report(14))<>288 THEN RAISE EXCEPTION 'T13f setup: schedule not */5'; END IF;
  IF (SELECT expected_runs FROM public.brand_reach_shadow_daily WHERE scope='follower' AND day=(statement_timestamp() AT TIME ZONE 'UTC')::date)<>1440 THEN RAISE EXCEPTION 'T13f FAIL: a mid-day schedule change lowered today''s expected runs'; END IF;
  IF pg_temp.t_b6_safe()<>ARRAY[false,true] THEN RAISE EXCEPTION 'T13f FAIL: 300 flushes under an every-minute day gave % after */5',pg_temp.t_b6_safe(); END IF;
  RAISE NOTICE 'PASS T13f';
END;
$t13f$;
ROLLBACK TO SAVEPOINT t13f;
-- A fault at 00:30 on UTC day -14 survives the batch prune and keeps it unsafe.
SAVEPOINT t13e;
INSERT INTO public.brand_reach_shadow_faults(at,stage,sql_state) VALUES((((statement_timestamp() AT TIME ZONE 'UTC')::date-14)::timestamp AT TIME ZONE 'UTC')+interval '30 minutes','flush','T13e');
SELECT public.issue_1777_refresh_brand_reach_batch(1);
DO $t13e$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_shadow_faults WHERE sql_state='T13e') THEN RAISE EXCEPTION 'T13e FAIL: the prune removed a fault the report still counts'; END IF;
  IF pg_temp.t_b6_safe()<>ARRAY[false,false] THEN RAISE EXCEPTION 'T13e FAIL: a day -14 fault gave %',pg_temp.t_b6_safe(); END IF;
  DELETE FROM public.brand_reach_shadow_faults WHERE sql_state='T13e';
  IF pg_temp.t_b6_safe()<>ARRAY[true,true] THEN RAISE EXCEPTION 'T13e FAIL: not safe without the fault %',pg_temp.t_b6_safe(); END IF;
  RAISE NOTICE 'PASS T13e';
END;
$t13e$;
ROLLBACK TO SAVEPOINT t13e;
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
  v_expiry text:='LEAST(statement_timestamp()+interval ''24 hours''+abs(hashtextextended(p_brand_id::text||'':''||p_scope,0)%3600)*interval ''1 second'',private.issue_4943_b6_reach_next_flip(p_brand_id,p_scope))';
BEGIN
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure;
  -- #4943 B6 switch (20290415004943): the four stored expiries moved from 5 minutes to
  -- 24 h plus the fixed per-brand, per-scope offset, or the circle's next clock
  -- flip when that comes sooner. Put the 5 minutes back in those four places and
  -- the body must still be the production pre-B6 body.
  IF (length(v_src)-length(replace(v_src,v_expiry,'')))/length(v_expiry)<>4 OR position('interval ''5 minutes''' IN v_src)>0 THEN RAISE EXCEPTION 'T8 FAIL: the 24-hour expiry is not in exactly the four places'; END IF;
  v_src:=replace(v_src,v_expiry,'statement_timestamp()+interval ''5 minutes''');
  v_a:=position('  -- #4943 B6 shadow:' IN v_src);
  v_b:=position(E'  IF v_prev_status=''ready'' AND v_count>0' IN v_src);
  IF v_a=0 OR v_b<=v_a THEN RAISE EXCEPTION 'T8 FAIL: refresh shadow block not found'; END IF;
  IF md5(substr(v_src,1,v_a-1)||substr(v_src,v_b))<>'e598faf3be18a21575aa8343e3185442' THEN RAISE EXCEPTION 'T8 FAIL: refresh changed outside the shadow block and the expiry'; END IF;
  IF (SELECT count(*) FROM regexp_matches(v_src,'interval ''5 minutes''','g'))<>4 THEN RAISE EXCEPTION 'T8 FAIL: an expiry other than the four changed'; END IF;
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
SELECT (SELECT count(*) FROM public.brand_reach_shadow_faults WHERE stage='flush') AS t9d_faults \gset
SELECT followers_status AS t9d_s,COALESCE(followers_member_count,-1) AS t9d_n,:t9d_done AS t9d_e FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000a'\gset
ROLLBACK TO SAVEPOINT t9c;
INSERT INTO t_b6_t9 VALUES('t9a',:'t9a_s',:t9a_n,:t9a_e),('t9b',:'t9b_s',:t9b_n,:t9b_e),('t9c',:'t9c_s',:t9c_n,:t9c_e),('t9d',:'t9d_s',:t9d_n,:t9d_e),('t9d_faults','ready',:t9d_faults,1);
DO $t9$
DECLARE v record;
BEGIN
  IF (SELECT count(*) FROM t_b6_t9)<>5 THEN RAISE EXCEPTION 'T9 FAIL: only % of 5 cases recorded a refreshed state (%)',(SELECT count(*) FROM t_b6_t9),(SELECT array_agg(label) FROM t_b6_t9); END IF;
  FOR v IN SELECT * FROM t_b6_t9 WHERE label IN ('t9a','t9b','t9c') LOOP
    IF v.status<>'ready' OR v.member_count<>v.expected THEN RAISE EXCEPTION 'T9 FAIL (%): refresh result %',v.label,row_to_json(v); END IF;
  END LOOP;
  IF (SELECT member_count FROM t_b6_t9 WHERE label='t9a')<>2 OR (SELECT member_count FROM t_b6_t9 WHERE label='t9b')<>2 THEN RAISE EXCEPTION 'T9a FAIL: the changed circle was not written'; END IF;
  IF (SELECT expected FROM t_b6_t9 WHERE label='t9d')<1 OR (SELECT status FROM t_b6_t9 WHERE label='t9d')<>'ready' THEN RAISE EXCEPTION 'T9d FAIL: the batch refreshed nothing %',(SELECT row_to_json(t) FROM t_b6_t9 t WHERE label='t9d'); END IF;
  IF (SELECT member_count FROM t_b6_t9 WHERE label='t9d_faults')<1 THEN RAISE EXCEPTION 'T9d FAIL: the failed flush left no fault row'; END IF;
  RAISE NOTICE 'PASS T9';
END;
$t9$;

-- T10: tester case. Brand A ready; a follower added with its trigger disabled
-- while brand_reach_shadow rejects every row.
SAVEPOINT t10;
DELETE FROM public.brand_reach_shadow_daily;
DELETE FROM public.brand_reach_shadow_faults;
DELETE FROM public.brand_reach_shadow;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
ALTER TABLE public.brand_follows DISABLE TRIGGER issue_1777_brand_follows_source;
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b60-0000-4000-8000-a00000000004','49430b60-1000-4000-8000-00000000000a');
ALTER TABLE public.brand_follows ENABLE TRIGGER issue_1777_brand_follows_source;
ALTER TABLE public.brand_reach_shadow ADD CONSTRAINT t_b6_full CHECK (false) NOT VALID;
SELECT public.issue_1777_refresh_brand_reach_batch(80);
INSERT INTO public.brand_reach_shadow_daily(day,scope,ttl_only_refreshes,changed_digests,failed_writes,first_at,last_at)
SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date-d,sc,1000,0,0,statement_timestamp()-d*interval '1 day',statement_timestamp()-d*interval '1 day'
  FROM generate_series(1,14) d CROSS JOIN (VALUES('follower'),('extended')) s(sc);
DO $t10$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.brand_reach_shadow_daily WHERE scope='follower' AND day=(statement_timestamp() AT TIME ZONE 'UTC')::date;
  IF v.changed_digests IS NULL OR v.changed_digests<1 OR v.failed_writes<1 THEN RAISE EXCEPTION 'T10 FAIL: today follower row %',row_to_json(v); END IF;
  IF (SELECT followers_member_count FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000a')<>(SELECT count(*) FROM public.issue_1777_resolve_brand_circle_members('49430b60-1000-4000-8000-00000000000a','follower',NULL)) THEN RAISE EXCEPTION 'T10 FAIL: refresh result not written'; END IF;
  IF (SELECT safe_to_switch FROM public.issue_4943_b6_reach_shadow_report(14) WHERE scope='follower') THEN RAISE EXCEPTION 'T10 FAIL: safe_to_switch is true after a lost named row'; END IF;
  RAISE NOTICE 'PASS T10';
END;
$t10$;
ROLLBACK TO SAVEPOINT t10;

-- T11: forged tally.
SAVEPOINT t11;
DELETE FROM public.brand_reach_shadow_daily;
DELETE FROM public.brand_reach_shadow_faults;
SELECT pg_temp.t_b6_age('49430b60-1000-4000-8000-00000000000a');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000a','extended');
DO $t11a$
BEGIN
  IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid=to_regclass('pg_temp.issue_4943_b6_shadow_tally'))<>'postgres' THEN RAISE EXCEPTION 'T11 setup: tally not owned by postgres'; END IF;
  SET LOCAL ROLE service_role;
  BEGIN
    INSERT INTO pg_temp.issue_4943_b6_shadow_tally VALUES('follower',current_date,false,now());
    RAISE EXCEPTION 'T11 FAIL: service_role wrote into the tally';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'PASS T11a';
END;
$t11a$;
DROP TABLE pg_temp.issue_4943_b6_shadow_tally;
SET LOCAL ROLE service_role;
CREATE TEMP TABLE issue_4943_b6_shadow_tally(scope text,day date,changed boolean,at timestamptz) ON COMMIT DROP;
INSERT INTO pg_temp.issue_4943_b6_shadow_tally SELECT 'follower',(statement_timestamp() AT TIME ZONE 'UTC')::date,false,statement_timestamp() FROM generate_series(1,5000);
RESET ROLE;
SELECT public.issue_1777_refresh_brand_reach_batch(1);
DO $t11b$
BEGIN
  IF COALESCE((SELECT sum(ttl_only_refreshes) FROM public.brand_reach_shadow_daily),0)>=5000 THEN RAISE EXCEPTION 'T11 FAIL: forged rows were counted'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_shadow_faults WHERE stage='flush' AND sql_state='42501') THEN RAISE EXCEPTION 'T11 FAIL: the refused flush left no fault'; END IF;
  IF (SELECT bool_or(safe_to_switch) FROM public.issue_4943_b6_reach_shadow_report(14)) THEN RAISE EXCEPTION 'T11 FAIL: safe with a fault'; END IF;
  RAISE NOTICE 'PASS T11b';
END;
$t11b$;
ROLLBACK TO SAVEPOINT t11;

ROLLBACK;

-- T12: lock timeouts, two sessions. Each round is its own transaction so the
-- locker takes ACCESS EXCLUSIVE before this session touches the table.
CREATE EXTENSION IF NOT EXISTS dblink;
SELECT n.nspname AS b6_dblink_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='dblink' \gset
SET search_path = public, extensions, :"b6_dblink_schema";
BEGIN;
SET LOCAL client_min_messages=warning;
SET LOCAL statement_timeout='15s';
DELETE FROM public.brand_reach_refresh_state s WHERE NOT EXISTS(SELECT 1 FROM public.brands b WHERE b.id=s.brand_id);
INSERT INTO auth.users(id) VALUES('49430b60-0000-4000-8000-c00000000001'),('49430b60-0000-4000-8000-c00000000002'),('49430b60-0000-4000-8000-c00000000003');
INSERT INTO public.creator_accounts(id,email) VALUES('49430b60-0000-4000-8000-c00000000001','owner-4943-b6c@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES('49430b60-1000-4000-8000-00000000000c','49430b60-0000-4000-8000-c00000000001','B6 Lock Brand','issue-4943-b6-c','USD',now(),now());
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode) VALUES
 ('49430b60-0000-4000-8000-c00000000002','Lock','One','x','b6-c-1',true,true,'friends'),('49430b60-0000-4000-8000-c00000000003','Lock','Two','x','b6-c-2',true,true,'friends');
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b60-0000-4000-8000-c00000000002','49430b60-1000-4000-8000-00000000000c');
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
SELECT public.issue_4943_drain_brand_reach_queue(5000);
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000c','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000c','extended');
UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=followers_refreshed_at-interval '26 hours',followers_expires_at=followers_expires_at-interval '26 hours',
  extended_refreshed_at=extended_refreshed_at-interval '26 hours',extended_expires_at=extended_expires_at-interval '26 hours' WHERE brand_id='49430b60-1000-4000-8000-00000000000c';
ALTER TABLE public.brand_follows DISABLE TRIGGER issue_1777_brand_follows_source;
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b60-0000-4000-8000-c00000000003','49430b60-1000-4000-8000-00000000000c');
ALTER TABLE public.brand_follows ENABLE TRIGGER issue_1777_brand_follows_source;
DO $lock_named$
DECLARE v_conn text:=format('dbname=%L user=%L host=127.0.0.1 port=%L',current_database(),current_user,current_setting('port'));
  v_t0 timestamptz; v_ms numeric; v_done integer;
BEGIN
  PERFORM dblink_connect('b6_locker',v_conn);
  PERFORM dblink_exec('b6_locker','BEGIN');
  PERFORM dblink_exec('b6_locker','LOCK TABLE public.brand_reach_shadow IN ACCESS EXCLUSIVE MODE');
  v_t0:=clock_timestamp();
  v_done:=public.issue_1777_refresh_brand_reach_batch(80);
  v_ms:=extract(epoch FROM clock_timestamp()-v_t0)*1000;
  PERFORM dblink_exec('b6_locker','ROLLBACK');
  PERFORM dblink_disconnect('b6_locker');
  IF v_ms>=1000 THEN RAISE EXCEPTION 'T12 FAIL (named): the batch took % ms behind the lock',round(v_ms); END IF;
  IF v_done<1 OR (SELECT followers_status FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000c')<>'ready'
     OR (SELECT followers_member_count FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000c')<>2 THEN RAISE EXCEPTION 'T12 FAIL (named): refresh result not written'; END IF;
  IF COALESCE((SELECT failed_writes FROM public.brand_reach_shadow_daily WHERE scope='follower' AND day=(statement_timestamp() AT TIME ZONE 'UTC')::date),0)<1
     OR COALESCE((SELECT changed_digests FROM public.brand_reach_shadow_daily WHERE scope='follower' AND day=(statement_timestamp() AT TIME ZONE 'UTC')::date),0)<1 THEN RAISE EXCEPTION 'T12 FAIL (named): the blocked named row was not counted'; END IF;
  RAISE WARNING 'PASS T12 named (% ms)',round(v_ms);
END;
$lock_named$;
ROLLBACK;
BEGIN;
SET LOCAL client_min_messages=warning;
SET LOCAL statement_timeout='15s';
DELETE FROM public.brand_reach_refresh_state s WHERE NOT EXISTS(SELECT 1 FROM public.brands b WHERE b.id=s.brand_id);
INSERT INTO auth.users(id) VALUES('49430b60-0000-4000-8000-c00000000001'),('49430b60-0000-4000-8000-c00000000002'),('49430b60-0000-4000-8000-c00000000003');
INSERT INTO public.creator_accounts(id,email) VALUES('49430b60-0000-4000-8000-c00000000001','owner-4943-b6c@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES('49430b60-1000-4000-8000-00000000000c','49430b60-0000-4000-8000-c00000000001','B6 Lock Brand','issue-4943-b6-c','USD',now(),now());
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode) VALUES
 ('49430b60-0000-4000-8000-c00000000002','Lock','One','x','b6-c-1',true,true,'friends'),('49430b60-0000-4000-8000-c00000000003','Lock','Two','x','b6-c-2',true,true,'friends');
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b60-0000-4000-8000-c00000000002','49430b60-1000-4000-8000-00000000000c');
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
SELECT public.issue_4943_drain_brand_reach_queue(5000);
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000c','follower');
SELECT public.issue_1777_refresh_brand_reach('49430b60-1000-4000-8000-00000000000c','extended');
UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=followers_refreshed_at-interval '26 hours',followers_expires_at=followers_expires_at-interval '26 hours',
  extended_refreshed_at=extended_refreshed_at-interval '26 hours',extended_expires_at=extended_expires_at-interval '26 hours' WHERE brand_id='49430b60-1000-4000-8000-00000000000c';
ALTER TABLE public.brand_follows DISABLE TRIGGER issue_1777_brand_follows_source;
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430b60-0000-4000-8000-c00000000003','49430b60-1000-4000-8000-00000000000c');
ALTER TABLE public.brand_follows ENABLE TRIGGER issue_1777_brand_follows_source;
DO $lock_daily$
DECLARE v_conn text:=format('dbname=%L user=%L host=127.0.0.1 port=%L',current_database(),current_user,current_setting('port'));
  v_t0 timestamptz; v_ms numeric; v_done integer;
BEGIN
  PERFORM dblink_connect('b6_locker',v_conn);
  PERFORM dblink_exec('b6_locker','BEGIN');
  PERFORM dblink_exec('b6_locker','LOCK TABLE public.brand_reach_shadow_daily IN ACCESS EXCLUSIVE MODE');
  v_t0:=clock_timestamp();
  v_done:=public.issue_1777_refresh_brand_reach_batch(80);
  v_ms:=extract(epoch FROM clock_timestamp()-v_t0)*1000;
  PERFORM dblink_exec('b6_locker','ROLLBACK');
  PERFORM dblink_disconnect('b6_locker');
  IF v_ms>=1000 THEN RAISE EXCEPTION 'T12 FAIL (daily): the batch took % ms behind the lock',round(v_ms); END IF;
  IF v_done<1 OR (SELECT followers_status FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000c')<>'ready'
     OR (SELECT followers_member_count FROM public.brand_reach_refresh_state WHERE brand_id='49430b60-1000-4000-8000-00000000000c')<>2 THEN RAISE EXCEPTION 'T12 FAIL (daily): refresh result not written'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_shadow_faults WHERE stage='flush' AND sql_state='55P03') THEN RAISE EXCEPTION 'T12 FAIL (daily): the blocked flush left no fault'; END IF;
  RAISE WARNING 'PASS T12 daily (% ms)',round(v_ms);
END;
$lock_daily$;
ROLLBACK;
