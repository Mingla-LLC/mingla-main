\set ON_ERROR_STOP on
-- #4943 slice B2, tester adversarial suite. Tries to make the "skip an
-- unchanged circle" shortcut keep a stale circle or change what readers see.
--   A1  a name change and an avatar change seen ONLY by the digest (source
--       triggers off, no member row deleted, no queue entry) give a new
--       generation carrying the new name / avatar
--   A2  a profile leaving Explorer with source triggers off drops the
--       person on the next expiry refresh (digest only)
--   A3  swap one follower for another (same count, different set) is a change
--   A4  unfollow, block, circle exit (opt-out) and extended opt-out each change
--       the circle through the real trigger + queue + batch path
--   A5  readers (get_brand_circle_reach as the brand owner, scope status,
--       issue_4273_combined_identities followers/extended) return identical
--       rows, counts and generation before and after a skipped refresh, and
--       the skip goes through the production entry point (the cron batch)
--   A6  failed -> recovered, disabled -> enabled flag, and a long-expired scope
--       behave as before (full path; generation materialized; old rows gone)
--   A7  after every step a ready scope has its generation fully materialized
--       (no ready state pointing at a missing or short generation)
-- Each refresh is its own top-level statement so statement_timestamp() moves.
BEGIN;
SET LOCAL client_min_messages=warning;
DELETE FROM public.brand_reach_refresh_state s WHERE NOT EXISTS(SELECT 1 FROM public.brands b WHERE b.id=s.brand_id);
DELETE FROM public.brand_reach_dirty_queue;

INSERT INTO auth.users(id) VALUES
 ('49430b2a-0000-4000-8000-000000000001'),('49430b2a-0000-4000-8000-000000000002'),('49430b2a-0000-4000-8000-000000000003'),
 ('49430b2a-0000-4000-8000-000000000004'),('49430b2a-0000-4000-8000-000000000005'),('49430b2a-0000-4000-8000-000000000006'),
 ('49430b2a-0000-4000-8000-000000000007');
INSERT INTO public.creator_accounts(id,email) VALUES('49430b2a-0000-4000-8000-000000000001','owner-4943-b2-adv@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES
 ('49430b2a-1000-4000-8000-000000000001','49430b2a-0000-4000-8000-000000000001','B2 Adversarial Brand','issue-4943-b2-adv','USD',now(),now());
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,avatar_url,active,has_completed_onboarding,visibility_mode) VALUES
 ('49430b2a-0000-4000-8000-000000000002','Ada','One','x','b2a-one','https://example.test/a1.jpg',true,true,'friends'),
 ('49430b2a-0000-4000-8000-000000000003','Bo','Two','x','b2a-two',NULL,true,true,'friends'),
 ('49430b2a-0000-4000-8000-000000000004','Cy','Three','x','b2a-three',NULL,true,true,'friends'),
 ('49430b2a-0000-4000-8000-000000000005','Di','Friend','x','b2a-friend',NULL,true,true,'friends'),
 ('49430b2a-0000-4000-8000-000000000006','Ed','Swap','x','b2a-swap',NULL,true,true,'friends'),
 ('49430b2a-0000-4000-8000-000000000007','Flo','Friend2','x','b2a-friend2',NULL,true,true,'friends');
INSERT INTO public.brand_follows(user_id,brand_id) VALUES
 ('49430b2a-0000-4000-8000-000000000002','49430b2a-1000-4000-8000-000000000001'),
 ('49430b2a-0000-4000-8000-000000000003','49430b2a-1000-4000-8000-000000000001'),
 ('49430b2a-0000-4000-8000-000000000004','49430b2a-1000-4000-8000-000000000001');
INSERT INTO public.friends(user_id,friend_user_id,status) VALUES
 ('49430b2a-0000-4000-8000-000000000002','49430b2a-0000-4000-8000-000000000005','accepted'),
 ('49430b2a-0000-4000-8000-000000000003','49430b2a-0000-4000-8000-000000000007','accepted');
INSERT INTO public.brand_circle_preferences(user_id,extended_brand_reach_enabled,extended_brand_reach_decided_at) VALUES
 ('49430b2a-0000-4000-8000-000000000005',true,now()),('49430b2a-0000-4000-8000-000000000007',true,now());
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
DO $flags$
BEGIN
  IF (SELECT count(*) FROM public.feature_flags WHERE is_enabled AND flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1'))<>4 THEN
    RAISE EXCEPTION 'setup: brand circle flags missing';
  END IF;
END;
$flags$;
DELETE FROM public.brand_reach_dirty_queue;
UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL WHERE singleton;

CREATE FUNCTION pg_temp.b(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT '49430b2a-1000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION pg_temp.u(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('49430b2a-0000-4000-8000-00000000000'||p_n)::uuid $$;
CREATE TEMP TABLE t_adv(label text,scope text,status text,generation_id uuid,member_count bigint,expires_at timestamptz,
  members jsonb,tup_ins bigint,tup_del bigint,PRIMARY KEY(label,scope)) ON COMMIT DROP;
CREATE FUNCTION pg_temp.snap(p_label text) RETURNS void LANGUAGE plpgsql AS $snap$
BEGIN
  INSERT INTO t_adv
  SELECT p_label,x.scope,x.status,x.generation_id,x.member_count,x.expires_at,
    (SELECT COALESCE(jsonb_agg(jsonb_build_array(m.user_id,m.display_name,m.avatar_url) ORDER BY m.user_id),'[]'::jsonb)
       FROM public.brand_reach_members m WHERE m.brand_id=pg_temp.b(1) AND m.ring=x.scope),
    (SELECT n_tup_ins FROM pg_stat_xact_user_tables WHERE relid='public.brand_reach_members'::regclass),
    (SELECT n_tup_del FROM pg_stat_xact_user_tables WHERE relid='public.brand_reach_members'::regclass)
  FROM public.brand_reach_refresh_state s
  CROSS JOIN LATERAL (VALUES
    ('follower',s.followers_status,s.followers_generation_id,s.followers_member_count,s.followers_expires_at),
    ('extended',s.extended_status,s.extended_generation_id,s.extended_member_count,s.extended_expires_at)) x(scope,status,generation_id,member_count,expires_at)
  WHERE s.brand_id=pg_temp.b(1);
END;
$snap$;
-- A7 invariant, checked after every step: ready means the generation holds
-- exactly member_count rows of that ring and nothing else of that ring.
CREATE FUNCTION pg_temp.inv(p_label text) RETURNS void LANGUAGE plpgsql AS $inv$
DECLARE v record;
BEGIN
  FOR v IN SELECT x.* FROM public.brand_reach_refresh_state s CROSS JOIN LATERAL (VALUES
      ('follower',s.followers_status,s.followers_generation_id,s.followers_member_count),
      ('extended',s.extended_status,s.extended_generation_id,s.extended_member_count)) x(scope,status,gen,cnt)
    WHERE s.brand_id=pg_temp.b(1) AND x.status='ready' LOOP
    IF (SELECT count(*) FROM public.brand_reach_members m WHERE m.brand_id=pg_temp.b(1) AND m.ring=v.scope AND m.generation_id=v.gen)<>v.cnt
       OR EXISTS(SELECT 1 FROM public.brand_reach_members m WHERE m.brand_id=pg_temp.b(1) AND m.ring=v.scope AND m.generation_id<>v.gen) THEN
      RAISE EXCEPTION 'A7 FAIL at %: ready % scope not exactly materialized',p_label,v.scope;
    END IF;
  END LOOP;
END;
$inv$;
-- #4943 B6 switch (20290415004943): default was 10 minutes; a 24 h to 25 h window
-- needs 26 hours to expire.
CREATE FUNCTION pg_temp.age(p_minutes integer DEFAULT 1560) RETURNS void LANGUAGE sql AS $age$
  UPDATE public.brand_reach_refresh_state SET
    followers_refreshed_at=followers_refreshed_at-make_interval(mins=>p_minutes),followers_expires_at=followers_expires_at-make_interval(mins=>p_minutes),
    extended_refreshed_at=extended_refreshed_at-make_interval(mins=>p_minutes),extended_expires_at=extended_expires_at-make_interval(mins=>p_minutes)
  WHERE brand_id=pg_temp.b(1) AND followers_status='ready' AND extended_status='ready';
$age$;
CREATE FUNCTION pg_temp.ref() RETURNS void LANGUAGE sql AS $r$
  SELECT public.issue_1777_refresh_brand_reach(pg_temp.b(1),'follower');
  SELECT public.issue_1777_refresh_brand_reach(pg_temp.b(1),'extended');
$r$;
CREATE FUNCTION pg_temp.has(p_label text,p_scope text,p_user integer) RETURNS boolean LANGUAGE sql AS $h$
  SELECT EXISTS(SELECT 1 FROM t_adv t,jsonb_array_elements(t.members) e WHERE t.label=p_label AND t.scope=p_scope AND e->>0=pg_temp.u(p_user)::text);
$h$;
-- Reader capture: what Host "Who gets this?" / People / Blast read. Times
-- (refreshedAt / expiresAt) are expected to move and are stripped.
CREATE TEMP TABLE t_read(label text PRIMARY KEY,circle jsonb,status_f jsonb,status_e jsonb,identities jsonb) ON COMMIT DROP;
CREATE FUNCTION pg_temp.read(p_label text) RETURNS void LANGUAGE plpgsql AS $rd$
DECLARE v_circle jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.u(1),'role','authenticated')::text,true);
  PERFORM set_config('request.jwt.claim.sub',pg_temp.u(1)::text,true);
  v_circle:=public.get_brand_circle_reach(pg_temp.b(1),'all',NULL,100);
  PERFORM set_config('request.jwt.claims','',true);
  PERFORM set_config('request.jwt.claim.sub','',true);
  INSERT INTO t_read VALUES(p_label,
    v_circle #- '{availability,followers,refreshedAt}' #- '{availability,followers,expiresAt}' #- '{availability,extended,refreshedAt}' #- '{availability,extended,expiresAt}',
    (SELECT to_jsonb(s)-'refreshed_at'-'expires_at' FROM public.issue_1777_brand_reach_scope_status(pg_temp.b(1),'follower') s),
    (SELECT to_jsonb(s)-'refreshed_at'-'expires_at' FROM public.issue_1777_brand_reach_scope_status(pg_temp.b(1),'extended') s),
    (SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY to_jsonb(i)::text),'[]'::jsonb) FROM public.issue_4273_combined_identities(pg_temp.b(1),'["followers","extended"]'::jsonb) i));
END;
$rd$;

-- Baseline.
SELECT pg_temp.ref();
SELECT pg_temp.snap('base'); SELECT pg_temp.inv('base');
DO $base$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM t_adv WHERE label='base' AND scope='follower';
  IF v.status<>'ready' OR v.member_count<>3 THEN RAISE EXCEPTION 'setup: follower %',row_to_json(v); END IF;
  SELECT * INTO v FROM t_adv WHERE label='base' AND scope='extended';
  IF v.status<>'ready' OR v.member_count<>2 THEN RAISE EXCEPTION 'setup: extended %',row_to_json(v); END IF;
END;
$base$;

-- A5: readers before and after a skipped refresh driven by the cron batch.
SELECT pg_temp.read('a5_before');
SELECT pg_temp.age();
SELECT pg_temp.snap('a5_aged');
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.snap('a5_after'); SELECT pg_temp.inv('a5_after');
SELECT pg_temp.read('a5_after');
DO $a5$
DECLARE r1 record; r2 record; s1 record; s2 record; sc text;
BEGIN
  SELECT * INTO r1 FROM t_read WHERE label='a5_before';
  SELECT * INTO r2 FROM t_read WHERE label='a5_after';
  IF r1.circle->>'state'<>'ready' OR (r1.circle->'counts'->>'followers')::int<>3 OR (r1.circle->'counts'->>'extended')::int<>2 OR jsonb_array_length(r1.circle->'rows')<>5 THEN
    RAISE EXCEPTION 'A5 setup: owner read not ready/complete %',r1.circle;
  END IF;
  IF jsonb_array_length(r1.identities)<5 THEN RAISE EXCEPTION 'A5 setup: combined identities short %',r1.identities; END IF;
  IF r1.circle IS DISTINCT FROM r2.circle THEN RAISE EXCEPTION 'A5 FAIL: get_brand_circle_reach changed across a skipped refresh: % -> %',r1.circle,r2.circle; END IF;
  IF r1.status_f IS DISTINCT FROM r2.status_f OR r1.status_e IS DISTINCT FROM r2.status_e THEN RAISE EXCEPTION 'A5 FAIL: scope status changed % % -> % %',r1.status_f,r1.status_e,r2.status_f,r2.status_e; END IF;
  IF r1.identities IS DISTINCT FROM r2.identities THEN RAISE EXCEPTION 'A5 FAIL: Blast combined identities changed'; END IF;
  FOREACH sc IN ARRAY ARRAY['follower','extended'] LOOP
    SELECT * INTO s1 FROM t_adv WHERE label='a5_aged' AND scope=sc;
    SELECT * INTO s2 FROM t_adv WHERE label='a5_after' AND scope=sc;
    IF s2.generation_id IS DISTINCT FROM s1.generation_id OR s2.tup_ins<>s1.tup_ins OR s2.tup_del<>s1.tup_del THEN
      RAISE EXCEPTION 'A5 FAIL (%): batch refresh of an unchanged circle rewrote it (ins % del %)',sc,s2.tup_ins-s1.tup_ins,s2.tup_del-s1.tup_del;
    END IF;
    IF NOT s2.expires_at>s1.expires_at OR s2.expires_at<=statement_timestamp() THEN RAISE EXCEPTION 'A5 FAIL (%): batch did not extend freshness',sc; END IF;
  END LOOP;
END;
$a5$;

-- A1: name and avatar change seen only by the digest. Source triggers off so
-- no member row is deleted and nothing is queued: the skip must still notice.
SET LOCAL session_replication_role=replica;
UPDATE public.profiles SET first_name='Adaeze' WHERE id=pg_temp.u(2);
UPDATE public.profiles SET avatar_url='https://example.test/d2.jpg' WHERE id=pg_temp.u(5);
SET LOCAL session_replication_role=origin;
SELECT pg_temp.age();
SELECT pg_temp.snap('a1_before');
SELECT pg_temp.ref();
SELECT pg_temp.snap('a1'); SELECT pg_temp.inv('a1');
DO $a1$
DECLARE b record; a record;
BEGIN
  IF (SELECT count(*) FROM public.brand_reach_dirty_queue)<>0 THEN RAISE EXCEPTION 'A1 setup: triggers fired'; END IF;
  SELECT * INTO b FROM t_adv WHERE label='a1_before' AND scope='follower';
  SELECT * INTO a FROM t_adv WHERE label='a1' AND scope='follower';
  IF a.generation_id IS NOT DISTINCT FROM b.generation_id THEN RAISE EXCEPTION 'A1 FAIL: name change kept the old follower generation'; END IF;
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(a.members) e WHERE e->>0=pg_temp.u(2)::text AND e->>1='Adaeze One') THEN RAISE EXCEPTION 'A1 FAIL: new name not materialized %',a.members; END IF;
  SELECT * INTO b FROM t_adv WHERE label='a1_before' AND scope='extended';
  SELECT * INTO a FROM t_adv WHERE label='a1' AND scope='extended';
  IF a.generation_id IS NOT DISTINCT FROM b.generation_id THEN RAISE EXCEPTION 'A1 FAIL: avatar change kept the old extended generation'; END IF;
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(a.members) e WHERE e->>0=pg_temp.u(5)::text AND e->>2='https://example.test/d2.jpg') THEN RAISE EXCEPTION 'A1 FAIL: new avatar not materialized %',a.members; END IF;
  IF (SELECT scope_state FROM public.issue_1777_brand_reach_scope_status(pg_temp.b(1),'follower'))<>'ready'
     OR (SELECT scope_state FROM public.issue_1777_brand_reach_scope_status(pg_temp.b(1),'extended'))<>'ready' THEN RAISE EXCEPTION 'A1 FAIL: reader not ready after rewrite'; END IF;
END;
$a1$;

-- A2: a profile leaving Explorer, written with source triggers off (no row
-- deleted, nothing queued), drops the person on the next expiry refresh.
SET LOCAL session_replication_role=replica;
UPDATE public.profiles SET explorer_deleted_at=now() WHERE id=pg_temp.u(4);
SET LOCAL session_replication_role=origin;
SELECT pg_temp.age();
SELECT pg_temp.snap('a2_before');
SELECT pg_temp.ref();
SELECT pg_temp.snap('a2'); SELECT pg_temp.inv('a2');
DO $a2$
DECLARE a record; b record;
BEGIN
  SELECT * INTO b FROM t_adv WHERE label='a2_before' AND scope='follower';
  SELECT * INTO a FROM t_adv WHERE label='a2' AND scope='follower';
  IF a.generation_id IS NOT DISTINCT FROM b.generation_id OR a.member_count<>2 OR pg_temp.has('a2','follower',4) THEN RAISE EXCEPTION 'A2 FAIL: banned follower kept %',row_to_json(a); END IF;
END;
$a2$;
SET LOCAL session_replication_role=replica;
UPDATE public.profiles SET explorer_deleted_at=NULL WHERE id=pg_temp.u(4);
SET LOCAL session_replication_role=origin;

-- A3: swap one follower for another (count unchanged). Triggers off, so only
-- the digest can tell.
SET LOCAL session_replication_role=replica;
DELETE FROM public.brand_follows WHERE user_id=pg_temp.u(4) AND brand_id=pg_temp.b(1);
DELETE FROM public.brand_follows WHERE user_id=pg_temp.u(3) AND brand_id=pg_temp.b(1);
INSERT INTO public.brand_follows(user_id,brand_id) VALUES(pg_temp.u(6),pg_temp.b(1));
SET LOCAL session_replication_role=origin;
SELECT pg_temp.age();
SELECT pg_temp.snap('a3_before');
SELECT public.issue_1777_refresh_brand_reach(pg_temp.b(1),'follower');
SELECT pg_temp.snap('a3'); SELECT pg_temp.inv('a3');
DO $a3$
DECLARE a record; b record;
BEGIN
  SELECT * INTO b FROM t_adv WHERE label='a3_before' AND scope='follower';
  SELECT * INTO a FROM t_adv WHERE label='a3' AND scope='follower';
  IF b.member_count<>2 OR a.member_count<>2 THEN RAISE EXCEPTION 'A3 setup: counts % %',b.member_count,a.member_count; END IF;
  IF a.generation_id IS NOT DISTINCT FROM b.generation_id OR pg_temp.has('a3','follower',3) OR NOT pg_temp.has('a3','follower',6) THEN
    RAISE EXCEPTION 'A3 FAIL: same-count swap kept the stale circle %',a.members;
  END IF;
END;
$a3$;
-- Restore follows (with triggers) and settle through the batch.
INSERT INTO public.brand_follows(user_id,brand_id) VALUES(pg_temp.u(3),pg_temp.b(1)),(pg_temp.u(4),pg_temp.b(1));
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.snap('a4_base'); SELECT pg_temp.inv('a4_base');

-- A4: unfollow, block, circle exit and extended opt-out, each through the real
-- trigger -> queue -> batch path.
DELETE FROM public.brand_follows WHERE user_id=pg_temp.u(6) AND brand_id=pg_temp.b(1);
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.snap('a4_unfollow'); SELECT pg_temp.inv('a4_unfollow');
INSERT INTO public.blocked_users(blocker_id,blocked_id) VALUES(pg_temp.u(1),pg_temp.u(4));
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.snap('a4_block'); SELECT pg_temp.inv('a4_block');
SELECT pg_temp.read('a4_block');
INSERT INTO public.brand_circle_exits(brand_id,user_id,visibility_exited_at) VALUES(pg_temp.b(1),pg_temp.u(3),now());
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.snap('a4_exit'); SELECT pg_temp.inv('a4_exit');
UPDATE public.brand_circle_preferences SET extended_brand_reach_enabled=false,extended_brand_reach_decided_at=now() WHERE user_id=pg_temp.u(7);
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.snap('a4_optout'); SELECT pg_temp.inv('a4_optout');
DO $a4$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM t_adv WHERE label='a4_base' AND scope='follower';
  IF v.status<>'ready' OR v.member_count<>4 THEN RAISE EXCEPTION 'A4 setup: %',row_to_json(v); END IF;
  SELECT * INTO v FROM t_adv WHERE label='a4_unfollow' AND scope='follower';
  IF v.status<>'ready' OR pg_temp.has('a4_unfollow','follower',6) OR v.member_count<>(SELECT member_count FROM t_adv WHERE label='a4_base' AND scope='follower')-1 THEN RAISE EXCEPTION 'A4 FAIL unfollow: %',row_to_json(v); END IF;
  -- The block is between the owner and u4: reach rows are owner-blind, but
  -- the trigger drops u4 and the refresh must put back exactly the circle.
  SELECT * INTO v FROM t_adv WHERE label='a4_block' AND scope='follower';
  IF v.status<>'ready' OR v.member_count<>3 OR NOT pg_temp.has('a4_block','follower',4) THEN RAISE EXCEPTION 'A4 FAIL block: %',row_to_json(v); END IF;
  IF (SELECT circle FROM t_read WHERE label='a4_block')->'rows' @> jsonb_build_array(jsonb_build_object('displayName','Cy Three')) THEN RAISE EXCEPTION 'A4 FAIL block: owner still sees the blocked person'; END IF;
  SELECT * INTO v FROM t_adv WHERE label='a4_exit' AND scope='follower';
  IF v.status<>'ready' OR pg_temp.has('a4_exit','follower',3) THEN RAISE EXCEPTION 'A4 FAIL exit: %',row_to_json(v); END IF;
  SELECT * INTO v FROM t_adv WHERE label='a4_optout' AND scope='extended';
  IF v.status<>'ready' OR pg_temp.has('a4_optout','extended',7) OR NOT pg_temp.has('a4_optout','extended',5) THEN RAISE EXCEPTION 'A4 FAIL extended opt-out: %',row_to_json(v); END IF;
  IF (SELECT count(*) FROM public.brand_reach_dirty_queue)<>0 THEN RAISE EXCEPTION 'A4 FAIL: queue not drained'; END IF;
END;
$a4$;

-- A6a: failed -> recovered. A failed scope keeps its old generation id; the
-- next refresh with an unchanged circle must take the full path.
UPDATE public.brand_reach_refresh_state SET followers_status='failed',followers_member_count=NULL,followers_truth_digest=NULL,followers_last_safe_error_code='circle_refresh_failed' WHERE brand_id=pg_temp.b(1);
SELECT pg_temp.snap('a6_failed');
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.snap('a6_recovered'); SELECT pg_temp.inv('a6_recovered');
-- A6b: disabled -> enabled followers flag.
UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='brand_circle_followers_v1';
SELECT public.issue_1777_refresh_brand_reach(pg_temp.b(1),'follower');
SELECT pg_temp.snap('a6_disabled');
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='brand_circle_followers_v1';
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.snap('a6_enabled'); SELECT pg_temp.inv('a6_enabled');
-- A6c: a scope expired for a day still skips (same circle) and is fresh after.
-- #4943 B6 switch (20290415004943): was 1440 minutes.
SELECT pg_temp.age(2880);
SELECT pg_temp.snap('a6_expired');
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.snap('a6_fresh'); SELECT pg_temp.inv('a6_fresh');
DO $a6$
DECLARE f record; r record; d record; e record; x record; n record; sc text;
BEGIN
  SELECT * INTO f FROM t_adv WHERE label='a6_failed' AND scope='follower';
  SELECT * INTO r FROM t_adv WHERE label='a6_recovered' AND scope='follower';
  IF f.status<>'failed' OR f.generation_id IS NULL THEN RAISE EXCEPTION 'A6 setup failed: %',row_to_json(f); END IF;
  IF r.status<>'ready' OR r.generation_id IS NOT DISTINCT FROM f.generation_id OR r.tup_ins-f.tup_ins<>r.member_count THEN RAISE EXCEPTION 'A6 FAIL failed->recovered skipped the full path: %',row_to_json(r); END IF;
  IF (SELECT followers_last_safe_error_code FROM public.brand_reach_refresh_state WHERE brand_id=pg_temp.b(1)) IS NOT NULL THEN RAISE EXCEPTION 'A6 FAIL: error code kept after recovery'; END IF;
  SELECT * INTO d FROM t_adv WHERE label='a6_disabled' AND scope='follower';
  IF d.status<>'disabled' OR d.generation_id IS NOT NULL OR d.members<>'[]'::jsonb THEN RAISE EXCEPTION 'A6 FAIL disabled: %',row_to_json(d); END IF;
  SELECT * INTO e FROM t_adv WHERE label='a6_enabled' AND scope='follower';
  IF e.status<>'ready' OR e.generation_id IS NULL OR e.member_count<>r.member_count OR jsonb_array_length(e.members)<>r.member_count THEN RAISE EXCEPTION 'A6 FAIL re-enabled: %',row_to_json(e); END IF;
  FOREACH sc IN ARRAY ARRAY['follower','extended'] LOOP
    SELECT * INTO x FROM t_adv WHERE label='a6_expired' AND scope=sc;
    SELECT * INTO n FROM t_adv WHERE label='a6_fresh' AND scope=sc;
    IF x.expires_at>=statement_timestamp()-interval '1 hour' THEN RAISE EXCEPTION 'A6 setup: not expired'; END IF;
    IF n.status<>'ready' OR n.expires_at<=statement_timestamp() OR n.generation_id IS DISTINCT FROM x.generation_id OR n.tup_ins<>x.tup_ins OR n.tup_del<>x.tup_del THEN
      RAISE EXCEPTION 'A6 FAIL expired %: %',sc,row_to_json(n);
    END IF;
    IF (SELECT scope_state FROM public.issue_1777_brand_reach_scope_status(pg_temp.b(1),sc))<>'ready' THEN RAISE EXCEPTION 'A6 FAIL: % reader not ready after expiry skip',sc; END IF;
  END LOOP;
END;
$a6$;

ROLLBACK;
\echo 'issue_4943_b2_reach_skip_unchanged tester adversarial: A1-A7 PASS'
