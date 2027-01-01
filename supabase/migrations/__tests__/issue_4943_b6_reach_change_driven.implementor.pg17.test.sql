\set ON_ERROR_STOP on
-- MINGLA-INVARIANT: I-4943-B-REACH-TTL-READER-PAIRED | issue #4943 | the brand reach reader's freshness follows the writer's stored expiry: issue_1777_refresh_brand_reach stores 24 h plus a fixed per-brand, per-scope offset of under 1 h on every path, and issue_1777_brand_reach_scope_status answers freshness_expired only once that stored expiry has passed.
-- MINGLA-INVARIANT: I-4943-B6-EVERY-REACH-INPUT-MARKS | issue #4943 | every input of the brand reach digest either records its change in the source write (22 triggers queue the brand, 13 append to private.brand_reach_pending, which the minute job resolves) or bounds the stored expiry by its next clock flip (private.issue_4943_b6_reach_next_flip).
-- MINGLA-INVARIANT: I-4943-B6-MARK-NEVER-HOLDS-A-SIGN-IN | issue #4943 | an issue_4943_b6_* trigger only appends to private.brand_reach_pending, under a 250 ms lock_timeout: it reads no table but its own transition rows, and that table has no unique key beyond its id and no foreign key.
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
-- Then every input of the circle, one at a time. R1 to R13 compare the live digest
-- before and after the change, so each proves both that the input moves a circle
-- and that exactly the right brands were queued. A mark takes two steps: the write
-- records what changed in private.brand_reach_pending, and the resolver, which the
-- minute job runs first, turns that into brands. r_check runs the resolver:
--   R0  the functions the digest is built from are the ones these cases cover, all
--       35 source triggers exist and are on, and the 22 older ones still fire on
--       the same columns and mark through the same functions
--   R1  a sign-in session ends            R2  a code sign-in is recorded, removed
--   R3  a ban starts, is lifted           R4  an account is soft-deleted
--   R5  the account's email changes       R6  the account's phone changes
--   R7  a sign-in identity is removed, added, changed
--   R8  an extra contact lapses, is proved again
--   R9  a follow, R10 a block, R11 a reach choice and R12 a switch is re-keyed
--   R13 the buyer contacts on an order change
--   R14 the clock rule: a ban that ends, a proof that lapses, 29 February
--   R15 sign-ins that change nothing about reach queue nothing; a repeat code
--       sign-in marks, a spare refresh
--   R16 marking that breaks never fails a sign-in, a sign-out or a source write, and
--       opens the circuit; a slow brand lookup does not reach the write at all
-- R0 to R16 all fail without the triggers and the clock rule of 20290415004943.
-- Then the mark itself. N1 to N4 use other sessions, so their rows are committed and
-- removed at the end:
--   N1  the guest tables, the queue and the circuit are locked: a code sign-in, a
--       sign-out and a ban come back at once, each with its pending row
--   N2  the pending table is locked: they still come back, and the circuit opens;
--       with the circuit row locked as well they still come back
--   N3  40 people, two overlapping sign-outs each, the resolver running throughout:
--       every brand is marked
--   N4  the resolver does not take an uncommitted change, and takes it after the
--       commit; a resolver that is rolled back leaves the row
--   N5  a row that cannot be worked out queues every live brand, and only once
--   N6  2,000 bans, then 2,000 ended sessions, each in one statement, with 20,000
--       guest orders
--   N7  the sign-in triggers name no column, so the sign-in service can still change
--       a column's type
--   N8  the pending table's shape, rights and lock limit
--   N9  codes that go with their session append nothing of their own
--   N10 R0 goes red when an older trigger is narrowed or a marking function changes
--   N11 each brand lookup runs once per chunk, however many contacts it holds
--   N12 a run with no time left takes one chunk and no more, and takes it quickly, from
--       a pending table whose statistics say it is empty, or nearly, with 20,000 waiting
--   N13 rows another session holds are skipped, not waited for; two runs at once share
--       no row and mark each brand once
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
-- The switches above marked every live brand, those earlier suites left too.
DELETE FROM public.brand_reach_refresh_state WHERE brand_id NOT IN('49430b6c-1000-4000-8000-00000000000a','49430b6c-1000-4000-8000-00000000000b');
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

-- ═══ R cases: every input of the circle marks its brands, or sets the expiry ═══
-- The brands: c, d, e, f each hold one guest RSVP under one contact (c: an email
-- proved only by a code sign-in, d: an email a provider vouched for, e: a phone,
-- f: an extra contact proved by a code); 1 has a follower with two friends; 2 has
-- a guest order; 0 is a bystander that no case but R12 may mark.
CREATE FUNCTION pg_temp.r_u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT ('49430b6c-0000-4000-8000-0000000001'||p)::uuid $f$;
CREATE FUNCTION pg_temp.r_b(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT ('49430b6c-1000-4000-8000-00000000010'||p)::uuid $f$;
-- The sign-in tables. The CI image has a bare auth.users and none of the others,
-- so they are made here in GoTrue's shape; where they exist they are used as is.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone text,ADD COLUMN IF NOT EXISTS banned_until timestamptz,ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE TABLE IF NOT EXISTS auth.identities(
  provider_id text NOT NULL,user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,identity_data jsonb NOT NULL,provider text NOT NULL,
  last_sign_in_at timestamptz,created_at timestamptz,updated_at timestamptz,id uuid PRIMARY KEY DEFAULT gen_random_uuid(),UNIQUE(provider_id,provider));
CREATE TABLE IF NOT EXISTS auth.sessions(
  id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,created_at timestamptz,updated_at timestamptz,refreshed_at timestamp);
CREATE TABLE IF NOT EXISTS auth.mfa_amr_claims(
  session_id uuid NOT NULL REFERENCES auth.sessions(id) ON DELETE CASCADE,created_at timestamptz NOT NULL,updated_at timestamptz NOT NULL,
  authentication_method text NOT NULL,id uuid PRIMARY KEY,UNIQUE(session_id,authentication_method));
ALTER TABLE auth.identities OWNER TO supabase_auth_admin;
ALTER TABLE auth.sessions OWNER TO supabase_auth_admin;
ALTER TABLE auth.mfa_amr_claims OWNER TO supabase_auth_admin;
GRANT ALL ON auth.identities,auth.sessions,auth.mfa_amr_claims TO postgres;
CREATE FUNCTION pg_temp.r_sign_in(p_session uuid,p_user uuid,p_method text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES(p_session,p_user,clock_timestamp(),clock_timestamp());
  INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) VALUES(p_session,clock_timestamp(),clock_timestamp(),p_method,gen_random_uuid());
$f$;
INSERT INTO auth.users(id,email) SELECT pg_temp.r_u(x),'r'||x||'-4943@example.test' FROM unnest(ARRAY['11','12','13','14','15','16','17','18','19','20']) x;
UPDATE auth.users SET phone='15555550113' WHERE id=pg_temp.r_u('13');
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode)
SELECT pg_temp.r_u(x),'Reach','R'||x,'x','b6cd-r'||x,true,true,'friends' FROM unnest(ARRAY['11','12','13','14','15','16','17','18','19','20']) x;
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at)
SELECT pg_temp.r_b(x),'49430b6c-0000-4000-8000-000000000001','B6 R '||x,'issue-4943-b6cd-r'||x,'USD',now(),now() FROM unnest(ARRAY['c','d','e','f','0','1','2']) x;
INSERT INTO public.events(id,brand_id,title,slug,status,event_type)
SELECT ('49430b6c-2000-4000-8000-00000000010'||x)::uuid,pg_temp.r_b(x),'R '||x,'b6cd-r-'||x,'ended','event' FROM unnest(ARRAY['c','d','e','f','2']) x;
INSERT INTO public.event_rsvps(event_id,guest_name,guest_email,guest_phone,rsvp_status,approval_status) VALUES
 ('49430b6c-2000-4000-8000-00000000010c','Code','r11-4943@example.test','+15555550171','going','approved'),
 ('49430b6c-2000-4000-8000-00000000010d','Provider','R12-4943@example.test','+15555550172','going','approved'),
 ('49430b6c-2000-4000-8000-00000000010e','Phone','phone-guest-4943@example.test','+15555550113','going','approved'),
 ('49430b6c-2000-4000-8000-00000000010f','Extra','extra-4943@example.test','+15555550174','going','approved');
INSERT INTO public.orders(id,event_id,buyer_email,payment_status,source) VALUES
 ('49430b6c-3000-4000-8000-000000000102','49430b6c-2000-4000-8000-000000000102','nobody-4943@example.test','paid','manual_import');
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) VALUES
 ('r11',pg_temp.r_u('11'),'email','{"email":"r11-4943@example.test","email_verified":false}',now()-interval '30 days',now()-interval '30 days'),
 ('r12',pg_temp.r_u('12'),'google','{"email":"r12-4943@example.test","email_verified":true}',now()-interval '30 days',now()-interval '30 days'),
 ('r13',pg_temp.r_u('13'),'phone','{}',now()-interval '30 days',now()-interval '30 days');
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000011',pg_temp.r_u('11'),'otp');
INSERT INTO public.account_claim_contacts(user_id,channel,value,verified_via,last_proved_at) VALUES(pg_temp.r_u('14'),'email','extra-4943@example.test','email_code',now()-interval '2 months');
-- 15 follows brand 1; 16 and 18 are friends of 15.
INSERT INTO public.brand_follows(user_id,brand_id) VALUES(pg_temp.r_u('15'),pg_temp.r_b('1'));
INSERT INTO public.friends(user_id,friend_user_id,status) VALUES(pg_temp.r_u('15'),pg_temp.r_u('16'),'accepted'),(pg_temp.r_u('15'),pg_temp.r_u('18'),'accepted');
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='brand_circle_extended_default_on_v1';

CREATE TEMP TABLE t_r(brand_id uuid,scope text,n bigint,d bytea) ON COMMIT DROP;
CREATE FUNCTION pg_temp.r_digests() RETURNS TABLE(brand_id uuid,scope text,n bigint,d bytea) LANGUAGE sql VOLATILE AS $f$
  SELECT b.id,x.scope,t.* FROM public.brands b CROSS JOIN (VALUES('follower'),('extended')) x(scope)
  CROSS JOIN LATERAL public.issue_1777_brand_reach_truth_digest(b.id,x.scope) t WHERE b.id::text LIKE '49430b6c-1000-4000-8000-0000000001%';
$f$;
CREATE FUNCTION pg_temp.r_start() RETURNS void LANGUAGE sql AS $f$
  DELETE FROM public.brand_reach_dirty_queue;
  DELETE FROM private.brand_reach_pending;
  UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL WHERE singleton;
  DELETE FROM t_r; INSERT INTO t_r SELECT * FROM pg_temp.r_digests();
$f$;
-- After one change: exactly these brands are queued under this scope (p_marked,
-- last character of the brand id), exactly these circles moved (p_moved), every
-- circle that moved is queued, and no trigger fell back to opening the circuit.
CREATE FUNCTION pg_temp.r_check(p_test text,p_scope text,p_marked text,p_moved text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_marked text; v_moved text; v_scopes text;
BEGIN
  PERFORM private.issue_4943_b6_resolve_reach_pending();
  SELECT COALESCE(string_agg(DISTINCT right(brand_id::text,1),'' ORDER BY right(brand_id::text,1)),''),string_agg(DISTINCT scope,',') INTO v_marked,v_scopes FROM public.brand_reach_dirty_queue;
  SELECT COALESCE(string_agg(DISTINCT right(a.brand_id::text,1),'' ORDER BY right(a.brand_id::text,1)),'') INTO v_moved
    FROM pg_temp.r_digests() a JOIN t_r b USING(brand_id,scope) WHERE a.d<>b.d;
  IF v_moved<>p_moved THEN RAISE EXCEPTION '% setup: the circles of [%] moved (want [%])',p_test,v_moved,p_moved; END IF;
  IF v_marked<>p_marked OR v_scopes IS DISTINCT FROM p_scope THEN RAISE EXCEPTION '% FAIL: queued [%] under % (want [%] under %)',p_test,v_marked,v_scopes,p_marked,p_scope; END IF;
  IF EXISTS(SELECT 1 FROM pg_temp.r_digests() a JOIN t_r b USING(brand_id,scope) WHERE a.d<>b.d AND NOT EXISTS(
      SELECT 1 FROM public.brand_reach_dirty_queue q WHERE q.brand_id=a.brand_id AND q.scope IN (a.scope,'both'))) THEN RAISE EXCEPTION '% FAIL: a circle moved and its scope is not queued',p_test; END IF;
  IF EXISTS(SELECT 1 FROM public.brand_reach_control WHERE circuit_open) THEN RAISE EXCEPTION '% FAIL: the circuit opened',p_test; END IF;
END;
$f$;
CREATE FUNCTION pg_temp.r_pass(p text) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN RAISE WARNING 'PASS %',p; END $f$;
CREATE FUNCTION pg_temp.r16_writes(p_test text,p_circuit boolean) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_open boolean:=(SELECT circuit_open FROM public.brand_reach_control WHERE singleton);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM auth.mfa_amr_claims WHERE session_id='49430b6c-5000-4000-8000-000000000017' AND authentication_method='otp') THEN RAISE EXCEPTION '% FAIL: the sign-in was lost',p_test; END IF;
  IF EXISTS(SELECT 1 FROM auth.sessions WHERE user_id=pg_temp.r_u('11') AND id<>'49430b6c-5000-4000-8000-000000000017') THEN RAISE EXCEPTION '% FAIL: the sign-out was lost',p_test; END IF;
  IF (SELECT email FROM auth.users WHERE id=pg_temp.r_u('11')) IS DISTINCT FROM 'moved-4943@example.test' THEN RAISE EXCEPTION '% FAIL: the account change was lost',p_test; END IF;
  IF (SELECT buyer_email FROM public.orders WHERE id='49430b6c-3000-4000-8000-000000000102') IS DISTINCT FROM 'moved-4943@example.test' THEN RAISE EXCEPTION '% FAIL: the order change was lost',p_test; END IF;
  IF p_circuit AND v_open IS NOT TRUE THEN RAISE EXCEPTION '% FAIL: the circuit did not open',p_test; END IF;
END;
$f$;
-- As the migration does on a real project: postgres, which does not own them.
SET LOCAL ROLE postgres;
DO $install$ BEGIN
  IF private.issue_4943_b6_install_auth_reach_triggers()<>7 THEN RAISE EXCEPTION 'R setup FAIL: not every sign-in trigger was installed'; END IF;
END $install$;
RESET ROLE;
-- CASE R0: what the digest is built from, and every trigger that reports it.
-- A failure here is not fixed by pasting the new md5. Read what the function now
-- reads: give each new input a trigger that queues its brands, or a flip in
-- issue_4943_b6_reach_next_flip, add its case below, then update the md5.
-- The same holds for an older trigger: a column taken off its list, or a marking
-- function that finds fewer brands, is an input that no longer marks.
-- A function, because N10 runs it again.
CREATE FUNCTION pg_temp.r0() RETURNS void LANGUAGE plpgsql AS $r0$
DECLARE r record; v_n integer:=0; v_b6 integer:=0;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_1777_brand_reach_truth_digest(uuid,text)','1ed810a1d520c3677b4c933c57b0aae2'),
    ('public.issue_1777_resolve_brand_circle_members(uuid,text,uuid[])','d83289156f570470c76f57ef906eceda'),
    ('private.issue_4962_eligible(uuid[])','eae9e42e3816cdab72189b8876a99176'),
    ('private.issue_4962_extended_links(uuid,uuid[])','a888c531297c8be666eb9b813121da6a'),
    ('private.issue_4962_extended_default_on()','b635b1c4ce3608375e4e4bf081e7f439'),
    ('private.issue_4962_brand_attendee_accounts(uuid,uuid[])','45fa8a2e3e326ae0c6845f72409adeea'),
    ('private.issue_4962_brand_attendance(uuid)','95cb2f4c0791549bd7d14a5356c60f79'),
    ('private.issue_4962_owned_contacts(uuid[],text[],text[])','77ad7cab5d144f95b9014cbdbccd033b'),
    ('public.account_owns_contact(uuid,text,text)','c3ce5fd73fa95f4d58cc5b484b7b2ef1'),
    ('public.issue_4273_phone_key(text)','cbaba3aac483731b30e412e5769ab414')) p(fn,want) LOOP
    IF to_regprocedure(r.fn) IS NULL OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure(r.fn)) IS DISTINCT FROM r.want THEN
      RAISE EXCEPTION 'R0 FAIL: % changed (md5 %): check that each of its inputs marks brands dirty or bounds the expiry',r.fn,(SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure(r.fn)); END IF;
  END LOOP;
  FOR r IN SELECT x.rel,x.tg,t.tgenabled FROM (VALUES
    ('public.blocked_users','issue_1777_blocked_users_source'),('public.brand_circle_exits','issue_1777_exits_source'),('public.brand_circle_preferences','issue_1777_preferences_source'),
    ('public.brand_follows','issue_1777_brand_follows_source'),('public.brand_people','issue_1777_brand_people_source'),('public.event_dates','issue_1777_event_dates_source'),
    ('public.events','issue_1777_events_source'),('public.feature_flags','issue_1777_flags_source'),('public.friends','issue_1777_friends_source'),('public.orders','issue_1777_orders_source'),
    ('public.pairings','issue_1777_pairings_source'),('public.profiles','issue_1777_profiles_source'),('public.tickets','issue_1777_tickets_source'),
    ('public.account_claim_contacts','issue_4962_claim_contact_source'),('public.event_rsvp_guests','issue_4962_event_rsvp_guests_source'),('public.event_rsvps','issue_4962_event_rsvps_source'),
    ('public.feature_flags','issue_4962_default_on_flag_source'),('public.guest_comp_entries','issue_4962_guest_comps_source'),('public.reservations','issue_4962_reservations_source'),
    ('public.tickets','issue_4962_ticket_holder_source'),('public.venue_guest_list_entries','issue_4962_guest_list_source'),('public.verified_phone_identities','issue_4962_verified_phone_source'),
    ('public.account_claim_contacts','issue_4943_b6_claim_proof_source'),('public.brand_follows','issue_4943_b6_follow_key_source'),('public.blocked_users','issue_4943_b6_block_key_source'),
    ('public.brand_circle_preferences','issue_4943_b6_preference_key_source'),('public.feature_flags','issue_4943_b6_flag_key_source'),('public.orders','issue_4943_b6_order_contact_source'),
    ('auth.users','issue_4943_b6_users_source'),('auth.identities','issue_4943_b6_identities_source'),('auth.identities','issue_4943_b6_identities_change_source'),('auth.identities','issue_4943_b6_identities_removed_source'),
    ('auth.sessions','issue_4943_b6_sessions_source'),('auth.mfa_amr_claims','issue_4943_b6_amr_source'),('auth.mfa_amr_claims','issue_4943_b6_amr_removed_source')) x(rel,tg)
    LEFT JOIN pg_trigger t ON t.tgrelid=to_regclass(x.rel) AND t.tgname=x.tg AND NOT t.tgisinternal LOOP
    v_n:=v_n+1;
    IF r.tgenabled IS NULL OR r.tgenabled NOT IN ('O','A') THEN RAISE EXCEPTION 'R0 FAIL: source trigger % on % is %',r.tg,r.rel,CASE WHEN r.tgenabled IS NULL THEN 'missing' ELSE 'switched off' END; END IF;
  END LOOP;
  IF v_n<>35 THEN RAISE EXCEPTION 'R0 setup: % triggers listed (want 35)',v_n; END IF;
  FOR r IN SELECT p.oid::regprocedure AS fn,p.prosecdef,p.proname,pg_get_userbyid(p.proowner) AS owner,p.oid FROM pg_proc p WHERE p.proname LIKE 'issue\_4943\_b6\_%' AND p.proname IN
    ('issue_4943_b6_reach_next_flip','issue_4943_b6_open_reach_circuit','issue_4943_b6_resolve_reach_pending','issue_4943_b6_reach_input_change','issue_4943_b6_reach_auth_change','issue_4943_b6_install_auth_reach_triggers') LOOP
    v_b6:=v_b6+1;
    IF r.owner<>'postgres' OR r.prosecdef IS DISTINCT FROM (r.proname<>'issue_4943_b6_install_auth_reach_triggers')
       OR has_function_privilege('anon',r.oid,'EXECUTE') OR has_function_privilege('authenticated',r.oid,'EXECUTE') THEN RAISE EXCEPTION 'R0 FAIL: security shape or grants of %',r.fn; END IF;
  END LOOP;
  IF v_b6<>6 THEN RAISE EXCEPTION 'R0 FAIL: % of the 6 B6 functions exist',v_b6; END IF;
  -- What the 22 older triggers fire on. pg_get_triggerdef names the function as the
  -- search_path sees it, so the md5 holds for a search_path that includes public.
  FOR r IN SELECT x.rel,x.tg,x.want,md5(pg_get_triggerdef(t.oid)) AS got FROM (VALUES
    ('public.account_claim_contacts','issue_4962_claim_contact_source','d67940e25f940cf333dde8772db8eeb3'),
    ('public.blocked_users','issue_1777_blocked_users_source','65dc761405ec41517dc79ff3bbb889fe'),
    ('public.brand_circle_exits','issue_1777_exits_source','87bc3c86c47cd0a2e90c7862b73ef0b1'),
    ('public.brand_circle_preferences','issue_1777_preferences_source','bce5b7da4ff183101e8a9a2524f05dd3'),
    ('public.brand_follows','issue_1777_brand_follows_source','c493fe72086334ed77e47375cb5cc4a6'),
    ('public.brand_people','issue_1777_brand_people_source','ac28d5368da5b0474bafc498a17b0d08'),
    ('public.event_dates','issue_1777_event_dates_source','207368a25ba9d0660759684c36485451'),
    ('public.event_rsvp_guests','issue_4962_event_rsvp_guests_source','7ec6217efa7b169469b1b1365c787c04'),
    ('public.event_rsvps','issue_4962_event_rsvps_source','e71f475c7ee4903f003c1a034123f5d5'),
    ('public.events','issue_1777_events_source','2cffd7cc85f679265870697faf8330b0'),
    ('public.feature_flags','issue_1777_flags_source','f46f9263ae880aee9ca4c5436b1ab91a'),
    ('public.feature_flags','issue_4962_default_on_flag_source','bac1788589f7d38870fd5eda45af4665'),
    ('public.friends','issue_1777_friends_source','0483b73cafb0bdcb287e4edcecfb5a6f'),
    ('public.guest_comp_entries','issue_4962_guest_comps_source','033cc2f9fb07311812991411d164ce3f'),
    ('public.orders','issue_1777_orders_source','cf90b54e1bcd293547d36a6e249e52a9'),
    ('public.pairings','issue_1777_pairings_source','c40dbeac68dd716c2beefd102128d2f6'),
    ('public.profiles','issue_1777_profiles_source','b2218e6f44a355c52936908a30865c31'),
    ('public.reservations','issue_4962_reservations_source','cd09107626d6571de36fce07051ded36'),
    ('public.tickets','issue_1777_tickets_source','bc02e438fd4fec90e68c012edb4d15b3'),
    ('public.tickets','issue_4962_ticket_holder_source','8ecc56995043361b4368dff99ed106b4'),
    ('public.venue_guest_list_entries','issue_4962_guest_list_source','1c400bc243caa5aab169c8c5cba7cb87'),
    ('public.verified_phone_identities','issue_4962_verified_phone_source','41f6c369a0e49fd56ba469728ec3f9dc')) x(rel,tg,want)
    LEFT JOIN pg_trigger t ON t.tgrelid=to_regclass(x.rel) AND t.tgname=x.tg AND NOT t.tgisinternal LOOP
    IF r.got IS DISTINCT FROM r.want THEN RAISE EXCEPTION 'R0 FAIL: older source trigger % on % changed (md5 %): check that every input it reported still marks brands dirty',r.tg,r.rel,r.got; END IF;
  END LOOP;
  -- And the six functions they mark through.
  FOR r IN SELECT x.fn,x.want,(SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure(x.fn)) AS got FROM (VALUES
    ('public.issue_1777_after_source_change()','7364e3fdd093c1b204996f6a94d9ea33'),
    ('public.issue_1777_impacted_brands(uuid[],uuid[],uuid[])','2708ef94d4fba8da1f6229a7a2c1fad8'),
    ('public.issue_1777_mark_brand_reach_dirty(uuid[],text)','7e16d75df01679664c1df0be00d922f0'),
    ('public.issue_4962_attendance_source_change()','39a891ff9ff800d6c1f0d449deb5304b'),
    ('private.issue_4962_attendee_brands(uuid[])','bf6a37f5f499eb579ca78f2b8dbf1701'),
    ('private.issue_4962_contact_brands(text[],text[])','4aaeafbb8473de7ed8ad1838d00979b4')) x(fn,want) LOOP
    IF r.got IS DISTINCT FROM r.want THEN RAISE EXCEPTION 'R0 FAIL: marking function % changed (md5 %): check that it still finds every brand it found',r.fn,r.got; END IF;
  END LOOP;
END $r0$;
SAVEPOINT r;
SELECT pg_temp.r0();
SELECT pg_temp.r_pass('R0');
ROLLBACK TO SAVEPOINT r;
-- CASE R1: the last code sign-in session of an account ends; one statement may end many.
SELECT pg_temp.r_start();
SET LOCAL ROLE supabase_auth_admin;
DELETE FROM auth.sessions WHERE user_id='49430b6c-0000-4000-8000-000000000111';
RESET ROLE;
SELECT pg_temp.r_check('R1','extended','c','c');
SELECT pg_temp.r_pass('R1');
ROLLBACK TO SAVEPOINT r;
-- CASE R2: a code sign-in is recorded on, and removed from, a session.
DELETE FROM auth.mfa_amr_claims WHERE session_id='49430b6c-5000-4000-8000-000000000011';
SELECT pg_temp.r_start();
SET LOCAL ROLE supabase_auth_admin;
INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) VALUES('49430b6c-5000-4000-8000-000000000011',now(),now(),'magiclink',gen_random_uuid());
RESET ROLE;
SELECT pg_temp.r_check('R2 added','extended','c','c');
SELECT pg_temp.r_start();
SET LOCAL ROLE supabase_auth_admin;
DELETE FROM auth.mfa_amr_claims WHERE session_id='49430b6c-5000-4000-8000-000000000011';
RESET ROLE;
SELECT pg_temp.r_check('R2 removed','extended','c','c');
SELECT pg_temp.r_pass('R2');
ROLLBACK TO SAVEPOINT r;
-- CASE R3: a ban starts, and is lifted.
SELECT pg_temp.r_start();
UPDATE auth.users SET banned_until=now()+interval '10 days' WHERE id=pg_temp.r_u('15');
SELECT pg_temp.r_check('R3 banned','both','1','1');
SELECT pg_temp.r_start();
UPDATE auth.users SET banned_until=NULL WHERE id=pg_temp.r_u('15');
SELECT pg_temp.r_check('R3 lifted','both','1','1');
SELECT pg_temp.r_start();
UPDATE auth.users SET banned_until=now()+interval '10 days' WHERE id=pg_temp.r_u('12');
SELECT pg_temp.r_check('R3 attendee banned','both','d','d');
SELECT pg_temp.r_pass('R3');
ROLLBACK TO SAVEPOINT r;
-- CASE R4: an account is soft-deleted.
SELECT pg_temp.r_start();
UPDATE auth.users SET deleted_at=now() WHERE id=pg_temp.r_u('16');
SELECT pg_temp.r_check('R4','both','1','1');
SELECT pg_temp.r_pass('R4');
ROLLBACK TO SAVEPOINT r;
-- CASE R5: the address on the account moves away from the proved one.
SELECT pg_temp.r_start();
UPDATE auth.users SET email='moved-4943@example.test' WHERE id=pg_temp.r_u('11');
SELECT pg_temp.r_check('R5 old address','extended','c','c');
SELECT pg_temp.r_start();
UPDATE auth.users SET email='r11-4943@example.test' WHERE id=pg_temp.r_u('11');
SELECT pg_temp.r_check('R5 new address','extended','c','c');
SELECT pg_temp.r_pass('R5');
ROLLBACK TO SAVEPOINT r;
-- CASE R6: the phone on the account changes (GoTrue stores it without the plus).
SELECT pg_temp.r_start();
UPDATE auth.users SET phone='15555550199' WHERE id=pg_temp.r_u('13');
SELECT pg_temp.r_check('R6 old number','extended','e','e');
SELECT pg_temp.r_start();
UPDATE auth.users SET phone='15555550113' WHERE id=pg_temp.r_u('13');
SELECT pg_temp.r_check('R6 new number','extended','e','e');
SELECT pg_temp.r_pass('R6');
ROLLBACK TO SAVEPOINT r;
-- CASE R7: a sign-in provider is removed, added, and changes what it vouches for.
SELECT pg_temp.r_start();
DELETE FROM auth.identities WHERE user_id=pg_temp.r_u('12');
SELECT pg_temp.r_check('R7 removed','extended','d','d');
SELECT pg_temp.r_start();
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) VALUES('r12',pg_temp.r_u('12'),'google','{"email":"r12-4943@example.test","email_verified":true}',now(),now());
SELECT pg_temp.r_check('R7 added','extended','d','d');
SELECT pg_temp.r_start();
UPDATE auth.identities SET identity_data='{"email":"r12-4943@example.test","email_verified":false}' WHERE user_id=pg_temp.r_u('12');
SELECT pg_temp.r_check('R7 no longer vouched for','extended','d','d');
SELECT pg_temp.r_start();
UPDATE auth.identities SET updated_at=now()+interval '1 minute' WHERE user_id=pg_temp.r_u('11');
SELECT pg_temp.r_check('R7 address confirmed again after the code','extended','c','c');
SELECT pg_temp.r_start();
DELETE FROM auth.identities WHERE user_id=pg_temp.r_u('13');
SELECT pg_temp.r_check('R7 phone removed','extended','e','e');
SELECT pg_temp.r_start();
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) VALUES('r13',pg_temp.r_u('13'),'phone','{"phone":"15555550113"}',now(),now());
SELECT pg_temp.r_check('R7 phone added','extended','e','e');
SELECT pg_temp.r_pass('R7');
ROLLBACK TO SAVEPOINT r;
-- CASE R8: an extra contact's proof lapses, and is proved again.
SELECT pg_temp.r_start();
UPDATE public.account_claim_contacts SET last_proved_at=now()-interval '13 months' WHERE user_id=pg_temp.r_u('14');
SELECT pg_temp.r_check('R8 lapsed','extended','f','f');
SELECT pg_temp.r_start();
UPDATE public.account_claim_contacts SET last_proved_at=now() WHERE user_id=pg_temp.r_u('14');
SELECT pg_temp.r_check('R8 proved again','extended','f','f');
SELECT pg_temp.r_pass('R8');
ROLLBACK TO SAVEPOINT r;
-- CASE R9: a follow moves to another brand, and to another person.
SELECT pg_temp.r_start();
UPDATE public.brand_follows SET brand_id=pg_temp.r_b('0') WHERE user_id=pg_temp.r_u('15');
SELECT pg_temp.r_check('R9 brand','both','01','01');
SELECT pg_temp.r_start();
UPDATE public.brand_follows SET user_id=pg_temp.r_u('17') WHERE user_id=pg_temp.r_u('15');
SELECT pg_temp.r_check('R9 person','both','0','0');
SELECT pg_temp.r_pass('R9');
ROLLBACK TO SAVEPOINT r;
-- CASE R10: a block is re-pointed at a friend, and away again.
INSERT INTO public.blocked_users(blocker_id,blocked_id) VALUES(pg_temp.r_u('15'),pg_temp.r_u('17'));
SELECT pg_temp.r_start();
UPDATE public.blocked_users SET blocked_id=pg_temp.r_u('16') WHERE blocker_id=pg_temp.r_u('15');
SELECT pg_temp.r_check('R10 blocked','both','1','1');
SELECT pg_temp.r_start();
UPDATE public.blocked_users SET blocker_id=pg_temp.r_u('19') WHERE blocker_id=pg_temp.r_u('15');
SELECT pg_temp.r_check('R10 blocker','both','1','1');
SELECT pg_temp.r_pass('R10');
ROLLBACK TO SAVEPOINT r;
-- CASE R11: a "switched off" choice moves to another account.
INSERT INTO public.brand_circle_preferences(user_id,extended_brand_reach_enabled,extended_brand_reach_decided_at) VALUES(pg_temp.r_u('20'),false,now());
SELECT pg_temp.r_start();
UPDATE public.brand_circle_preferences SET user_id=pg_temp.r_u('16') WHERE user_id=pg_temp.r_u('20');
SELECT pg_temp.r_check('R11','both','1','1');
SELECT pg_temp.r_pass('R11');
ROLLBACK TO SAVEPOINT r;
-- CASE R12: a switch is renamed, so the circle no longer finds it: every live brand.
SELECT pg_temp.r_start();
UPDATE public.feature_flags SET flag_key='b6cd_renamed' WHERE flag_key='brand_circle_extended_default_on_v1';
SELECT private.issue_4943_b6_resolve_reach_pending();
DO $r12$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_temp.r_digests() a JOIN t_r b USING(brand_id,scope) WHERE a.d<>b.d) THEN RAISE EXCEPTION 'R12 setup: no circle moved'; END IF;
  IF EXISTS(SELECT 1 FROM public.brands b WHERE b.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue q WHERE q.brand_id=b.id AND q.scope='both')) THEN RAISE EXCEPTION 'R12 FAIL: a live brand is not queued'; END IF;
END $r12$;
SELECT pg_temp.r_pass('R12');
ROLLBACK TO SAVEPOINT r;
-- CASE R13: the buyer contacts on a guest order, one column at a time.
SELECT pg_temp.r_start();
UPDATE public.orders SET buyer_email='r12-4943@example.test' WHERE id='49430b6c-3000-4000-8000-000000000102';
SELECT pg_temp.r_check('R13 buyer_email','extended','2','2');
SELECT pg_temp.r_start();
UPDATE public.orders SET buyer_email='nobody-4943@example.test',buyer_user_id=NULL WHERE id='49430b6c-3000-4000-8000-000000000102';
SELECT pg_temp.r_check('R13 buyer_email back','extended','2','2');
SELECT pg_temp.r_start();
UPDATE public.orders SET buyer_phone='+15555550113' WHERE id='49430b6c-3000-4000-8000-000000000102';
SELECT pg_temp.r_check('R13 buyer_phone','extended','2','2');
SELECT pg_temp.r_start();
UPDATE public.orders SET buyer_phone_e164='+15555550188' WHERE id='49430b6c-3000-4000-8000-000000000102';
SELECT pg_temp.r_check('R13 buyer_phone_e164','extended','2','2');
-- The order also changes owner and event: old and new of both are written down. The
-- contact column is set but keeps its value, so the owner alone makes it count.
UPDATE public.orders SET buyer_email=NULL,buyer_phone=NULL,buyer_phone_e164=NULL,buyer_user_id=pg_temp.r_u('15') WHERE id='49430b6c-3000-4000-8000-000000000102';
SELECT pg_temp.r_start();
UPDATE public.orders SET buyer_email=buyer_email,buyer_user_id=pg_temp.r_u('16'),event_id='49430b6c-2000-4000-8000-00000000010d' WHERE id='49430b6c-3000-4000-8000-000000000102';
DO $r13$ DECLARE v text:=(SELECT string_agg(subject||':'||right(key,3),',' ORDER BY subject,key) FROM private.brand_reach_pending);
BEGIN IF v IS DISTINCT FROM 'account:115,account:116,event:102,event:10d' THEN RAISE EXCEPTION 'R13 FAIL (owner and event): pending [%]',v; END IF; END $r13$;
SELECT pg_temp.r_pass('R13');
ROLLBACK TO SAVEPOINT r;
-- CASE R14: the clock rule. First the stored expiry, on both refresh paths.
-- A ban that ends in 3 hours returns brand 1's follower; one that ends in 3 days
-- must not shorten anything; brand f's contact lapses within a day.
UPDATE auth.users SET banned_until=date_trunc('second',now())+interval '3 hours' WHERE id=pg_temp.r_u('15');
UPDATE auth.users SET banned_until=now()+interval '3 days' WHERE id=pg_temp.r_u('12');
UPDATE public.account_claim_contacts SET last_proved_at=(now()+interval '5 hours')-interval '12 months' WHERE user_id=pg_temp.r_u('14');
CREATE TEMP TABLE t_r14(run integer,brand text,scope text,refreshed_at timestamptz,expires_at timestamptz) ON COMMIT DROP;
CREATE FUNCTION pg_temp.r14_refresh(p_run integer) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE b text; s text;
BEGIN
  FOREACH b IN ARRAY ARRAY['1','d','f'] LOOP FOREACH s IN ARRAY ARRAY['follower','extended'] LOOP
    PERFORM public.issue_1777_refresh_brand_reach(pg_temp.r_b(b),s);
    INSERT INTO t_r14 SELECT p_run,b,s,CASE s WHEN 'follower' THEN followers_refreshed_at ELSE extended_refreshed_at END,CASE s WHEN 'follower' THEN followers_expires_at ELSE extended_expires_at END
      FROM public.brand_reach_refresh_state WHERE brand_id=pg_temp.r_b(b) AND CASE s WHEN 'follower' THEN followers_status ELSE extended_status END='ready';
  END LOOP; END LOOP;
END;
$f$;
SELECT public.issue_4943_drain_brand_reach_queue(50000);
SELECT pg_temp.r14_refresh(1);
SELECT pg_temp.r14_refresh(2);
DO $r14a$
DECLARE r record; v_l timestamptz:=(SELECT last_proved_at FROM public.account_claim_contacts WHERE user_id=pg_temp.r_u('14')); v_first timestamptz;
BEGIN
  IF (SELECT count(*) FROM t_r14)<>12 THEN RAISE EXCEPTION 'R14 setup: not every scope is ready'; END IF;
  FOR r IN SELECT * FROM t_r14 LOOP
    IF r.brand='1' AND r.expires_at<>date_trunc('second',now())+interval '3 hours' THEN RAISE EXCEPTION 'R14 FAIL (run %, 1/%): expiry % is not the end of the ban',r.run,r.scope,r.expires_at; END IF;
    IF (r.brand='d' OR (r.brand='f' AND r.scope='follower')) AND r.expires_at-r.refreshed_at NOT BETWEEN interval '24 hours' AND interval '24 hours 3599 seconds' THEN RAISE EXCEPTION 'R14 FAIL (run %, %/%): a change that is not due shortened the expiry to %',r.run,r.brand,r.scope,r.expires_at-r.refreshed_at; END IF;
    IF r.brand='f' AND r.scope='extended' THEN
      -- The first minute, if any, at which the 12-month test answers differently.
      SELECT min(u) INTO v_first FROM generate_series(r.refreshed_at,r.refreshed_at+interval '24 hours',interval '1 minute') u WHERE (v_l>=u-interval '12 months') IS DISTINCT FROM (v_l>=r.refreshed_at-interval '12 months');
      IF v_first IS NOT NULL AND r.expires_at>v_first THEN RAISE EXCEPTION 'R14 FAIL (run %): the contact lapses by % and the snapshot lives to %',r.run,v_first,r.expires_at; END IF;
    END IF;
  END LOOP;
END $r14a$;
ROLLBACK TO SAVEPOINT r;
-- Then 29 February. The clock cannot be moved, so the function runs here as a copy
-- that reads the time from a setting; nothing else in it differs. account_owns_contact
-- asks last_proved_at >= now() - 12 months, which can turn false, true and false
-- again around a leap day. Whatever moment a snapshot is taken, the test must not
-- change its answer before the snapshot expires.
DO $r14b$
DECLARE v_def text:=pg_get_functiondef('private.issue_4943_b6_reach_next_flip(uuid,text)'::regprocedure);
  v_l timestamptz; v_e timestamptz; t timestamptz; v_until timestamptz; v_flip timestamptz; v_bad timestamptz; v_flips integer; v_back integer:=0;
BEGIN
  SET LOCAL timezone='UTC';
  IF position('statement_timestamp()' IN v_def)=0 THEN RAISE EXCEPTION 'R14 setup: the function no longer reads statement_timestamp()'; END IF;
  EXECUTE replace(replace(v_def,'private.issue_4943_b6_reach_next_flip','pg_temp.r14_next_flip'),'statement_timestamp()','current_setting(''t4943.now'')::timestamptz');
  FOREACH v_l IN ARRAY ARRAY['2027-02-28 10:00+00','2027-02-28 00:00+00','2027-02-28 23:59:59.999999+00','2028-02-29 10:00+00','2028-02-28 10:00+00','2027-03-01 10:00+00','2026-07-15 10:00+00']::timestamptz[] LOOP
    UPDATE public.account_claim_contacts SET last_proved_at=v_l WHERE user_id=pg_temp.r_u('14');
    v_e:=v_l+interval '12 months'; v_flips:=0;
    FOR t IN SELECT u FROM generate_series(v_e-interval '27 hours',v_e+interval '51 hours',interval '3 hours') u
             UNION SELECT v_e+x FROM unnest(ARRAY[interval '-1 microsecond','0','1 microsecond','1 day','1 day 1 microsecond']) x
             UNION SELECT date_trunc('day',v_e)+interval '1 day'+x FROM unnest(ARRAY[interval '-1 microsecond','0']) x LOOP
      PERFORM set_config('t4943.now',t::text,true);
      v_flip:=pg_temp.r14_next_flip(pg_temp.r_b('f'),'extended');
      IF v_flip<=t THEN RAISE EXCEPTION 'R14 FAIL (proved %, now %): the next flip % is not ahead',v_l,t,v_flip; END IF;
      IF pg_temp.r14_next_flip(pg_temp.r_b('f'),'follower') IS NOT NULL OR pg_temp.r14_next_flip(pg_temp.r_b('0'),'extended') IS NOT NULL THEN RAISE EXCEPTION 'R14 FAIL: a circle the contact is not in got a flip'; END IF;
      v_flips:=v_flips+(v_flip IS NOT NULL)::integer;
      v_until:=LEAST(t+interval '24 hours 3599 seconds',v_flip);
      SELECT min(u) INTO v_bad FROM (
        SELECT u FROM generate_series(t,v_until,interval '20 minutes') u
        UNION SELECT v_until-interval '1 microsecond'
        UNION SELECT v_e+x FROM unnest(ARRAY[interval '0','1 microsecond','1 day','1 day 1 microsecond']) x
        UNION SELECT date_trunc('day',v_e)+interval '1 day') p(u)
       WHERE u>=t AND u<v_until AND (v_l>=u-interval '12 months') IS DISTINCT FROM (v_l>=t-interval '12 months');
      IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'R14 FAIL (proved %): a snapshot taken % lives to % but the contact changes at %',v_l,t,v_until,v_bad; END IF;
      v_back:=v_back+(NOT v_l>=t-interval '12 months' AND v_l>=v_flip-interval '12 months')::integer;
    END LOOP;
    IF v_flips=0 THEN RAISE EXCEPTION 'R14 setup: no flip seen for %',v_l; END IF;
  END LOOP;
  IF v_back=0 THEN RAISE EXCEPTION 'R14 setup: the leap-day return was never met'; END IF;
END $r14b$;
SELECT pg_temp.r_pass('R14');
ROLLBACK TO SAVEPOINT r;
-- CASE R15: sign-ins that change nothing about reach queue nothing. First the
-- proof that the triggers are listening: a first code sign-in does queue.
DELETE FROM auth.sessions WHERE user_id=pg_temp.r_u('11');
SELECT pg_temp.r_start();
SET LOCAL ROLE supabase_auth_admin;
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000012','49430b6c-0000-4000-8000-000000000111','otp');
RESET ROLE;
SELECT pg_temp.r_check('R15 first code sign-in','extended','c','c');
SELECT pg_temp.r_start();
SET LOCAL ROLE supabase_auth_admin;
-- A second code sign-in, then that session ends; a password; a provider; a refresh.
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000013','49430b6c-0000-4000-8000-000000000111','otp');
UPDATE auth.users SET last_sign_in_at=now(),updated_at=now() WHERE id='49430b6c-0000-4000-8000-000000000111';
DELETE FROM auth.sessions WHERE id='49430b6c-5000-4000-8000-000000000013';
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000014','49430b6c-0000-4000-8000-000000000111','password');
UPDATE auth.users SET last_sign_in_at=now(),updated_at=now(),email=email,phone=phone,banned_until=banned_until WHERE id='49430b6c-0000-4000-8000-000000000111';
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000015','49430b6c-0000-4000-8000-000000000112','oauth');
UPDATE auth.identities SET identity_data=identity_data||'{"picture":"https://example.test/new.png"}',last_sign_in_at=now(),updated_at=now() WHERE user_id='49430b6c-0000-4000-8000-000000000112';
UPDATE auth.sessions SET refreshed_at=now(),updated_at=now() WHERE id='49430b6c-5000-4000-8000-000000000015';
UPDATE auth.mfa_amr_claims SET updated_at=now() WHERE session_id='49430b6c-5000-4000-8000-000000000015';
DELETE FROM auth.sessions WHERE id='49430b6c-5000-4000-8000-000000000015';
-- A new account with an address nobody has proved, and a code sign-in by someone who attended nothing.
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) VALUES('r17','49430b6c-0000-4000-8000-000000000117','email','{"email":"r11-4943@example.test","email_verified":false}',now(),now());
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000016','49430b6c-0000-4000-8000-000000000117','otp');
RESET ROLE;
SELECT pg_temp.r_check('R15 plain sign-ins',NULL,'','');
-- A repeat code sign-in whose session is still there marks, though nothing moved: a spare refresh, never a lost one.
SELECT pg_temp.r_start();
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000018','49430b6c-0000-4000-8000-000000000111','otp');
SELECT pg_temp.r_check('R15 repeat code sign-in','extended','c','');
SELECT pg_temp.r_pass('R15');
ROLLBACK TO SAVEPOINT r;
-- CASE R16: marking fails. The sign-in, the sign-out and the source write still
-- succeed, and the circuit opens so the batch refreshes every brand.
-- One at a time: each of the four writes must open the circuit by itself.
CREATE TEMP TABLE t_r16(label text,circuit_open boolean) ON COMMIT DROP;
CREATE FUNCTION pg_temp.r16_note(p text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO t_r16 SELECT p,COALESCE((SELECT circuit_open FROM public.brand_reach_control WHERE singleton),false);
  UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL WHERE singleton;
$f$;
SELECT pg_temp.r_start();
ALTER TABLE private.brand_reach_pending RENAME TO b6cd_pending_gone;
DELETE FROM auth.sessions WHERE user_id=pg_temp.r_u('11');
SELECT pg_temp.r16_note('sign-out');
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000017',pg_temp.r_u('11'),'otp');
SELECT pg_temp.r16_note('sign-in');
UPDATE auth.users SET email='moved-4943@example.test' WHERE id=pg_temp.r_u('11');
SELECT pg_temp.r16_note('account change');
UPDATE public.orders SET buyer_email='moved-4943@example.test' WHERE id='49430b6c-3000-4000-8000-000000000102';
SELECT pg_temp.r16_note('order change');
SELECT pg_temp.r16_writes('R16 broken queue',false);
DO $r16$ BEGIN
  IF (SELECT count(*) FROM t_r16 WHERE circuit_open)<>4 THEN RAISE EXCEPTION 'R16 FAIL: the circuit stayed shut after: %',(SELECT string_agg(label,', ') FROM t_r16 WHERE NOT circuit_open); END IF;
END $r16$;
ROLLBACK TO SAVEPOINT r;
-- The circuit cannot be opened either: still no failed sign-in.
SELECT pg_temp.r_start();
ALTER TABLE private.brand_reach_pending RENAME TO b6cd_pending_gone;
ALTER TABLE public.brand_reach_control RENAME TO b6cd_control_gone;
DELETE FROM auth.sessions WHERE user_id=pg_temp.r_u('11');
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000017',pg_temp.r_u('11'),'otp');
UPDATE auth.users SET email='moved-4943@example.test' WHERE id=pg_temp.r_u('11');
UPDATE public.orders SET buyer_email='moved-4943@example.test' WHERE id='49430b6c-3000-4000-8000-000000000102';
ALTER TABLE public.b6cd_control_gone RENAME TO brand_reach_control;
SELECT pg_temp.r16_writes('R16 broken circuit',false);
ROLLBACK TO SAVEPOINT r;
-- Marking is too slow: the statement timeout ends the marking, not the sign-in.
SELECT pg_temp.r_start();
CREATE OR REPLACE FUNCTION private.issue_4962_contact_brands(p_emails text[],p_phones text[]) RETURNS uuid[] LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $f$ BEGIN PERFORM pg_sleep(5); RETURN '{}'::uuid[]; END; $f$;
SET LOCAL statement_timeout='300ms';
CREATE TEMP TABLE t_r16s ON COMMIT DROP AS SELECT clock_timestamp() AS at;
DELETE FROM auth.sessions WHERE user_id=pg_temp.r_u('11');
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000017',pg_temp.r_u('11'),'otp');
UPDATE auth.users SET email='moved-4943@example.test' WHERE id=pg_temp.r_u('11');
SET LOCAL statement_timeout=0;
UPDATE public.orders SET buyer_email='moved-4943@example.test' WHERE id='49430b6c-3000-4000-8000-000000000102';
SELECT pg_temp.r16_writes('R16 slow lookup',false);
DO $r16s$ BEGIN
  IF clock_timestamp()-(SELECT at FROM t_r16s)>interval '1 second' THEN RAISE EXCEPTION 'R16 FAIL: a source write waited for the brand lookup'; END IF;
  IF EXISTS(SELECT 1 FROM public.brand_reach_control WHERE circuit_open) THEN RAISE EXCEPTION 'R16 FAIL: a slow lookup opened the circuit'; END IF;
END $r16s$;
SELECT pg_temp.r_pass('R16');
ROLLBACK TO SAVEPOINT r;
-- ═══ N cases: the mark itself ═══
-- CASE N5: one row that cannot be worked out costs one refresh of every brand, and
-- does not stop later runs.
SELECT pg_temp.r_start();
INSERT INTO private.brand_reach_pending(subject,key) VALUES('email','r11-4943@example.test'),('account','not-a-uuid');
DO $n5$ DECLARE v integer;
BEGIN
  v:=private.issue_4943_b6_resolve_reach_pending();
  IF v<>2 THEN RAISE EXCEPTION 'N5 FAIL: the resolver took % of 2 rows',v; END IF;
  IF EXISTS(SELECT 1 FROM private.brand_reach_pending) THEN RAISE EXCEPTION 'N5 FAIL: the bad row is still pending'; END IF;
  IF EXISTS(SELECT 1 FROM public.brands b WHERE b.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue q WHERE q.brand_id=b.id AND q.scope='both')) THEN RAISE EXCEPTION 'N5 FAIL: a live brand is not queued'; END IF;
END $n5$;
SELECT pg_temp.r_start();
DELETE FROM auth.sessions WHERE user_id=pg_temp.r_u('11');
SELECT pg_temp.r_check('N5 next run','extended','c','c');
SELECT pg_temp.r_pass('N5');
ROLLBACK TO SAVEPOINT r;
-- CASE N6: size. The seed is written with triggers off; the two statements are not.
SET LOCAL session_replication_role=replica;
INSERT INTO auth.users(id,email) SELECT md5('b6cd-n6-'||i)::uuid,'n6-'||i||'-4943@example.test' FROM generate_series(1,2000) i;
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) SELECT 'b6cd-n6-'||i,md5('b6cd-n6-'||i)::uuid,'email',jsonb_build_object('email','n6-'||i||'-4943@example.test'),now()-interval '1 day',now()-interval '1 day' FROM generate_series(1,2000) i;
INSERT INTO auth.sessions(id,user_id,created_at,updated_at) SELECT md5('b6cd-n6-s-'||i)::uuid,md5('b6cd-n6-'||i)::uuid,now(),now() FROM generate_series(1,2000) i;
INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) SELECT md5('b6cd-n6-s-'||i)::uuid,now(),now(),'otp',gen_random_uuid() FROM generate_series(1,2000) i;
INSERT INTO public.orders(id,event_id,buyer_email,payment_status,source) SELECT md5('b6cd-n6-o-'||i)::uuid,'49430b6c-2000-4000-8000-000000000102','n6-'||i||'-4943@example.test','paid','manual_import' FROM generate_series(1,20000) i;
SET LOCAL session_replication_role=origin;
SELECT pg_temp.r_start();
DO $n6$ DECLARE v_at timestamptz; v_ban interval; v_end interval;
BEGIN
  v_at:=clock_timestamp();
  UPDATE auth.users SET banned_until=now()+interval '9 days' WHERE email LIKE 'n6-%-4943@example.test';
  v_ban:=clock_timestamp()-v_at; v_at:=clock_timestamp();
  DELETE FROM auth.sessions WHERE user_id IN (SELECT md5('b6cd-n6-'||i)::uuid FROM generate_series(1,2000) i);
  v_end:=clock_timestamp()-v_at;
  IF (SELECT count(*) FROM private.brand_reach_pending WHERE subject='account')<>2000 OR (SELECT count(*) FROM private.brand_reach_pending WHERE subject='session_ended')<>2000
     OR (SELECT count(*) FROM private.brand_reach_pending)<>4000 THEN RAISE EXCEPTION 'N6 FAIL: not one pending row for each account and each write'; END IF;
  IF v_ban>interval '1 second' OR v_end>interval '1 second' THEN RAISE EXCEPTION 'N6 FAIL: 2,000 bans took % and 2,000 ended sessions % (want under 1 s each)',v_ban,v_end; END IF;
  RAISE WARNING 'N6 timings: 2,000 bans %, 2,000 ended sessions %',v_ban,v_end;
END $n6$;
SELECT pg_temp.r_pass('N6');
ROLLBACK TO SAVEPOINT r;
-- CASE N7: Postgres refuses to change the type of a column that a trigger names in
-- its column list or its WHEN clause, which would stop a sign-in service upgrade.
DO $n7$ DECLARE r record; v_n integer:=0;
BEGIN
  FOR r IN SELECT t.tgname,t.tgrelid::regclass AS rel,t.tgattr::text AS cols,t.tgqual::text AS qual FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    WHERE c.relnamespace='auth'::regnamespace AND t.tgname LIKE 'issue\_4943\_b6\_%' AND NOT t.tgisinternal LOOP
    v_n:=v_n+1;
    IF r.cols<>'' OR COALESCE(r.qual,'') LIKE '%{VAR %' THEN RAISE EXCEPTION 'N7 FAIL: trigger % on % names a column',r.tgname,r.rel; END IF;
  END LOOP;
  IF v_n<>7 THEN RAISE EXCEPTION 'N7 FAIL: % sign-in triggers (want 7)',v_n; END IF;
  BEGIN
    ALTER TABLE auth.users ALTER COLUMN phone TYPE varchar(40);
  EXCEPTION WHEN feature_not_supported THEN RAISE EXCEPTION 'N7 FAIL: the sign-in service cannot change a column: %',SQLERRM; END;
END $n7$;
SELECT pg_temp.r_start();
UPDATE auth.users SET phone='15555550199' WHERE id=pg_temp.r_u('13');
SELECT pg_temp.r_check('N7 after the type change','extended','e','e');
SELECT pg_temp.r_pass('N7');
ROLLBACK TO SAVEPOINT r;
-- CASE N8: nothing about the pending table can make a writer wait for another one.
DO $n8$ DECLARE v_t regclass:=to_regclass('private.brand_reach_pending'); v_role text; r record;
BEGIN
  IF v_t IS NULL THEN RAISE EXCEPTION 'N8 FAIL: there is no pending table'; END IF;
  IF (SELECT count(*) FROM pg_index WHERE indrelid=v_t)<>1 OR NOT EXISTS(SELECT 1 FROM pg_index WHERE indrelid=v_t AND indisprimary) THEN RAISE EXCEPTION 'N8 FAIL: an index other than the primary key'; END IF;
  IF EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=v_t AND contype NOT IN ('p','c','n')) THEN RAISE EXCEPTION 'N8 FAIL: a foreign key, unique or exclusion constraint'; END IF;
  IF EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=v_t) THEN RAISE EXCEPTION 'N8 FAIL: a trigger on the pending table'; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=v_t AND relrowsecurity AND pg_get_userbyid(relowner)='postgres' AND 'vacuum_truncate=false'=ANY(reloptions)) OR EXISTS(SELECT 1 FROM pg_policy WHERE polrelid=v_t) THEN RAISE EXCEPTION 'N8 FAIL: row security, owner or storage settings'; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role','supabase_auth_admin'] LOOP
    IF has_table_privilege(v_role,v_t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_sequence_privilege(v_role,pg_get_serial_sequence('private.brand_reach_pending','id'),'USAGE,SELECT,UPDATE') THEN RAISE EXCEPTION 'N8 FAIL: % has rights on the pending table',v_role; END IF;
  END LOOP;
  FOR r IN SELECT x.fn,p.proconfig FROM unnest(ARRAY['public.issue_4943_b6_reach_input_change()','public.issue_4943_b6_reach_auth_change()','private.issue_4943_b6_open_reach_circuit()']) x(fn) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(x.fn) LOOP
    IF NOT COALESCE('lock_timeout=250ms'=ANY(r.proconfig),false) THEN RAISE EXCEPTION 'N8 FAIL: % has no 250 ms lock limit',r.fn; END IF;
  END LOOP;
END $n8$;
SELECT pg_temp.r_pass('N8');
ROLLBACK TO SAVEPOINT r;
-- CASE N9: the code records go with their session, once per session; the session's
-- own row already covers them. A code removed by itself still has its row.
CREATE FUNCTION pg_temp.n9(p_test text,p_want text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text:=(SELECT string_agg(subject||':'||right(key,3),',' ORDER BY subject,key) FROM private.brand_reach_pending);
BEGIN IF v IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'N9 FAIL (%): pending [%] (want [%])',p_test,v,p_want; END IF; END;
$f$;
SELECT pg_temp.r_sign_in(('49430b6c-5000-4000-8000-00000000003'||i)::uuid,pg_temp.r_u(CASE WHEN i<3 THEN '11' ELSE '17' END),'otp') FROM generate_series(1,4) i;
SELECT pg_temp.r_start();
DELETE FROM auth.sessions WHERE user_id IN (pg_temp.r_u('11'),pg_temp.r_u('17'));
SELECT pg_temp.n9('five sessions of two people','session_ended:111,session_ended:117');
SELECT pg_temp.r_check('N9 sessions ended','extended','c','c');
SELECT pg_temp.r_sign_in('49430b6c-5000-4000-8000-000000000035',pg_temp.r_u('11'),'otp');
SELECT pg_temp.r_start();
DELETE FROM auth.mfa_amr_claims WHERE session_id='49430b6c-5000-4000-8000-000000000035';
SELECT pg_temp.n9('a code removed by itself','code_removed:035');
SELECT pg_temp.r_check('N9 code removed','extended','c','c');
SELECT pg_temp.r_pass('N9');
ROLLBACK TO SAVEPOINT r;
-- CASE N10: R0 itself. Each break must turn it red and name what broke.
CREATE FUNCTION pg_temp.n10(p_what text,p_sql text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  BEGIN
    EXECUTE p_sql;
    PERFORM pg_temp.r0();
    v:='R0 still passes';
    RAISE EXCEPTION 'undo' USING ERRCODE='ZX010';
  EXCEPTION WHEN SQLSTATE 'ZX010' THEN NULL; WHEN raise_exception THEN v:=SQLERRM; END;
  IF v NOT LIKE 'R0 FAIL: % '||p_what||' %' THEN RAISE EXCEPTION 'N10 FAIL (%): %',p_what,v; END IF;
END;
$f$;
SELECT pg_temp.r0();
SELECT pg_temp.n10('issue_1777_orders_source','CREATE OR REPLACE TRIGGER issue_1777_orders_source AFTER INSERT OR DELETE OR UPDATE OF event_id,buyer_user_id ON public.orders FOR EACH ROW EXECUTE FUNCTION public.issue_1777_after_source_change()');
SELECT pg_temp.n10('issue_4962_event_rsvps_source','CREATE OR REPLACE TRIGGER issue_4962_event_rsvps_source AFTER INSERT OR DELETE OR UPDATE OF event_id,user_id,rsvp_status,approval_status,guest_email ON public.event_rsvps FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change()');
SELECT pg_temp.n10('public.issue_1777_after_source_change()','CREATE OR REPLACE FUNCTION public.issue_1777_after_source_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $b$ BEGIN RETURN NULL; END $b$');
SELECT pg_temp.r_pass('N10');
ROLLBACK TO SAVEPOINT r;
-- CASE N11: the lookups are counted, not timed. A STABLE function inside unnest(...) in
-- a FROM clause or a target list is run by the planner too, to guess how many rows come
-- out, and one contact lookup reads every guest order.
SET LOCAL track_functions='all';
CREATE FUNCTION pg_temp.n11(p_test text,p_fn text,p_subject text,p_keys text[],p_want bigint,p_marked text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_before bigint; v_n bigint; i integer;
BEGIN
  -- The minute job is a new session every time, so start without kept plans, as it does:
  -- a changed function is compiled again. Seven runs, as a plan may be kept after five.
  ALTER FUNCTION private.issue_4943_b6_resolve_reach_pending(integer,interval) COST 100;
  FOR i IN 1..7 LOOP
    PERFORM pg_temp.r_start();
    INSERT INTO private.brand_reach_pending(subject,key) SELECT p_subject,k FROM unnest(p_keys) k;
    v_before:=COALESCE(pg_stat_get_xact_function_calls(to_regprocedure(p_fn)),0);
    PERFORM private.issue_4943_b6_resolve_reach_pending();
    v_n:=COALESCE(pg_stat_get_xact_function_calls(to_regprocedure(p_fn)),0)-v_before;
    IF v_n<>p_want THEN RAISE EXCEPTION 'N11 FAIL (%): run % called % % times (want %)',p_test,i,p_fn,v_n,p_want; END IF;
    IF (SELECT string_agg(DISTINCT right(brand_id::text,1),'' ORDER BY right(brand_id::text,1)) FROM public.brand_reach_dirty_queue) IS DISTINCT FROM p_marked THEN RAISE EXCEPTION 'N11 FAIL (%): the wrong brands are queued',p_test; END IF;
  END LOOP;
END;
$f$;
SELECT pg_temp.n11('one address','private.issue_4962_contact_brands(text[],text[])','email',ARRAY['r11-4943@example.test'],1,'c');
SELECT pg_temp.n11('three addresses','private.issue_4962_contact_brands(text[],text[])','email',ARRAY['r11-4943@example.test','r12-4943@example.test','extra-4943@example.test'],1,'cdf');
SELECT pg_temp.n11('one number','private.issue_4962_contact_brands(text[],text[])','phone',ARRAY['+15555550113'],1,'e');
SELECT pg_temp.n11('one account','public.issue_1777_impacted_brands(uuid[],uuid[],uuid[])','account',ARRAY[pg_temp.r_u('15')::text],1,'1');
SELECT pg_temp.n11('one event','public.issue_1777_impacted_brands(uuid[],uuid[],uuid[])','event',ARRAY['49430b6c-2000-4000-8000-000000000102'],1,'2');
SELECT pg_temp.n11('no account and no event','public.issue_1777_impacted_brands(uuid[],uuid[],uuid[])','email',ARRAY['r11-4943@example.test'],0,'c');
SELECT pg_temp.r_pass('N11');
ROLLBACK TO SAVEPOINT r;
ROLLBACK;

-- CASE N12: the pending table as the minute job leaves it, emptied and vacuumed for
-- real (VACUUM runs outside a transaction; only the rows it clears are committed). Its
-- statistics then say zero rows, whatever arrives next. Then the same with statistics
-- taken while three rows were waiting. The biggest chunk is timed: it takes
-- milliseconds, but seconds if each pending row is compared with each picked one.
CREATE FUNCTION pg_temp.n12(p_test text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_chunk integer; v_left bigint; v_n integer; v_at timestamptz; v_took interval;
BEGIN
  INSERT INTO private.brand_reach_pending(subject,key) SELECT 'email','n12-'||i||'-4943n@example.test' FROM generate_series(1,20000) i;
  FOREACH v_chunk IN ARRAY ARRAY[5000,1,300,1000,1000] LOOP
    v_left:=(SELECT count(*) FROM private.brand_reach_pending); v_at:=clock_timestamp();
    v_n:=private.issue_4943_b6_resolve_reach_pending(v_chunk,interval '0');
    v_took:=clock_timestamp()-v_at; v_left:=v_left-(SELECT count(*) FROM private.brand_reach_pending);
    IF v_n<>v_chunk OR v_left<>v_chunk THEN RAISE EXCEPTION 'N12 FAIL (%): a chunk of % took % rows and removed %',p_test,v_chunk,v_n,v_left; END IF;
    IF v_took>interval '2 seconds' THEN RAISE EXCEPTION 'N12 FAIL (%): a chunk of % took %',p_test,v_chunk,v_took; END IF;
    RAISE WARNING 'N12 timings (%): a chunk of % took %',p_test,v_chunk,v_took;
  END LOOP;
END;
$f$;
INSERT INTO private.brand_reach_pending(subject,key) SELECT 'email','n12-'||i||'-4943n@example.test' FROM generate_series(1,2500) i;
DELETE FROM private.brand_reach_pending WHERE key LIKE 'n12-%-4943n@example.test';
VACUUM private.brand_reach_pending;
BEGIN; SELECT pg_temp.n12('emptied and vacuumed'); ROLLBACK;
INSERT INTO private.brand_reach_pending(subject,key) SELECT 'email','n12-'||i||'-4943n@example.test' FROM generate_series(1,3) i;
VACUUM ANALYZE private.brand_reach_pending;
DELETE FROM private.brand_reach_pending WHERE key LIKE 'n12-%-4943n@example.test';
BEGIN; SELECT pg_temp.n12('statistics from three rows'); ROLLBACK;
DO $n12$ BEGIN RAISE WARNING 'PASS N12'; END $n12$;

-- ═══ N1 to N4 and N13: other sessions, so these rows are committed and removed ═══
-- The results are collected first and raised after the clean-up.
CREATE EXTENSION IF NOT EXISTS dblink;
CREATE TEMP TABLE t_n(had_tables boolean,had_columns text[]);
INSERT INTO t_n SELECT to_regclass('auth.identities') IS NOT NULL,array(SELECT attname::text FROM pg_attribute WHERE attrelid='auth.users'::regclass AND NOT attisdropped);
CREATE TEMP TABLE t_n_result(test text PRIMARY KEY,problem text);
BEGIN;
SET LOCAL client_min_messages=warning;
SELECT had_tables FROM t_n \gset
\if :had_tables
\else
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone text,ADD COLUMN IF NOT EXISTS banned_until timestamptz,ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE TABLE auth.identities(
  provider_id text NOT NULL,user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,identity_data jsonb NOT NULL,provider text NOT NULL,
  last_sign_in_at timestamptz,created_at timestamptz,updated_at timestamptz,id uuid PRIMARY KEY DEFAULT gen_random_uuid(),UNIQUE(provider_id,provider));
CREATE TABLE auth.sessions(
  id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,created_at timestamptz,updated_at timestamptz,refreshed_at timestamp);
CREATE TABLE auth.mfa_amr_claims(
  session_id uuid NOT NULL REFERENCES auth.sessions(id) ON DELETE CASCADE,created_at timestamptz NOT NULL,updated_at timestamptz NOT NULL,
  authentication_method text NOT NULL,id uuid PRIMARY KEY,UNIQUE(session_id,authentication_method));
ALTER TABLE auth.identities OWNER TO supabase_auth_admin;
ALTER TABLE auth.sessions OWNER TO supabase_auth_admin;
ALTER TABLE auth.mfa_amr_claims OWNER TO supabase_auth_admin;
GRANT ALL ON auth.identities,auth.sessions,auth.mfa_amr_claims TO postgres;
GRANT SELECT,INSERT,UPDATE,DELETE ON auth.users TO supabase_auth_admin;
SET LOCAL ROLE postgres;
SELECT private.issue_4943_b6_install_auth_reach_triggers();
RESET ROLE;
\endif
-- 40 people with two code sessions and one guest RSVP each, at 40 brands; the 41st signs in, out and is banned.
CREATE FUNCTION pg_temp.n_id(p_kind text,i integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT ('49430b6c-'||p_kind||'-4000-8000-000000000'||(900+i))::uuid $f$;
SET LOCAL session_replication_role=replica;
INSERT INTO auth.users(id,email) SELECT pg_temp.n_id('0000',i),'n'||i||'-4943n@example.test' FROM generate_series(1,41) i;
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) SELECT 'b6cd-n'||i,pg_temp.n_id('0000',i),'email',jsonb_build_object('email','n'||i||'-4943n@example.test'),now()-interval '1 day',now()-interval '1 day' FROM generate_series(1,41) i;
INSERT INTO auth.sessions(id,user_id,created_at,updated_at) SELECT pg_temp.n_id('590'||j,i),pg_temp.n_id('0000',i),now(),now() FROM generate_series(1,40) i,generate_series(1,2) j;
INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) SELECT pg_temp.n_id('590'||j,i),now(),now(),'otp',gen_random_uuid() FROM generate_series(1,40) i,generate_series(1,2) j;
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) SELECT pg_temp.n_id('1000',i),pg_temp.n_id('0000',41),'B6N '||i,'issue-4943-b6n-'||i,'USD',now(),now() FROM generate_series(1,40) i;
INSERT INTO public.events(id,brand_id,title,slug,status,event_type) SELECT pg_temp.n_id('2000',i),pg_temp.n_id('1000',i),'N','b6n-e-'||i,'ended','event' FROM generate_series(1,40) i;
INSERT INTO public.event_rsvps(event_id,guest_name,guest_email,guest_phone,rsvp_status,approval_status) SELECT pg_temp.n_id('2000',i),'N','n'||i||'-4943n@example.test','+155555508'||(10+i),'going','approved' FROM generate_series(1,40) i;
SET LOCAL session_replication_role=origin;
COMMIT;
-- a holds the locks, b is the sign-in service, c runs the resolver and resets. c also
-- holds the batch's writer lock, so a scheduled run cannot take the marks first.
DO $n_open$ DECLARE c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['n_a','n_b','n_c'] LOOP
    PERFORM dblink_connect(c,format('dbname=%L user=%L host=127.0.0.1 port=%L',current_database(),current_user,current_setting('port')));
  END LOOP;
  PERFORM dblink_exec('n_b','SET ROLE supabase_auth_admin');
  PERFORM * FROM dblink('n_c',$q$SELECT 1 FROM pg_advisory_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0))$q$) t(x integer);
END $n_open$;
-- Collects every result of a query that was sent; NULL, or the error.
CREATE FUNCTION pg_temp.n_finish(p_conn text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  LOOP
    BEGIN PERFORM * FROM dblink_get_result(p_conn) AS t(r text); EXIT WHEN NOT FOUND;
    EXCEPTION WHEN OTHERS THEN v:=SQLERRM; END;
  END LOOP;
  RETURN v;
END;
$f$;
-- A code sign-in, a sign-out and a ban by the sign-in service while n_a holds p_locks.
CREATE FUNCTION pg_temp.n_writes(p_locks text[],p_limit interval,p_circuit boolean) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE i integer; v_at timestamptz; v_ok boolean; v_lock text; v text; v_slowest interval:='0';
  v_ban timestamptz:=date_trunc('second',clock_timestamp())+interval '9 days';
  v_w text[][]:=ARRAY[
    ['a code sign-in',$q$INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES('49430b6c-5903-4000-8000-000000000941','49430b6c-0000-4000-8000-000000000941',now(),now());
      INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) VALUES('49430b6c-5903-4000-8000-000000000941',now(),now(),'otp',gen_random_uuid());
      UPDATE auth.users SET last_sign_in_at=now() WHERE id='49430b6c-0000-4000-8000-000000000941'$q$,$q$SELECT count(*)=1 FROM auth.mfa_amr_claims WHERE session_id='49430b6c-5903-4000-8000-000000000941'$q$],
    ['a sign-out',$q$DELETE FROM auth.sessions WHERE user_id='49430b6c-0000-4000-8000-000000000941'$q$,$q$SELECT count(*)=0 FROM auth.sessions WHERE user_id='49430b6c-0000-4000-8000-000000000941'$q$],
    ['a ban',format($q$UPDATE auth.users SET banned_until=%L WHERE id='49430b6c-0000-4000-8000-000000000941'$q$,v_ban),format($q$SELECT banned_until=%L FROM auth.users WHERE id='49430b6c-0000-4000-8000-000000000941'$q$,v_ban)]];
BEGIN
  PERFORM dblink_exec('n_c',$q$DELETE FROM auth.sessions WHERE user_id='49430b6c-0000-4000-8000-000000000941'$q$);
  PERFORM dblink_exec('n_c',$q$UPDATE auth.users SET banned_until=NULL WHERE id='49430b6c-0000-4000-8000-000000000941'$q$);
  IF to_regclass('private.brand_reach_pending') IS NOT NULL THEN PERFORM dblink_exec('n_c','DELETE FROM private.brand_reach_pending'); END IF;
  PERFORM dblink_exec('n_c','UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL');
  PERFORM dblink_exec('n_a','BEGIN');
  FOREACH v_lock IN ARRAY p_locks LOOP PERFORM dblink_exec('n_a',v_lock); END LOOP;
  FOR i IN 1..3 LOOP
    v_at:=clock_timestamp();
    PERFORM dblink_send_query('n_b',v_w[i][2]);
    WHILE dblink_is_busy('n_b')=1 AND clock_timestamp()-v_at<p_limit LOOP PERFORM pg_sleep(0.01); END LOOP;
    v_slowest:=GREATEST(v_slowest,clock_timestamp()-v_at);
    IF dblink_is_busy('n_b')=1 THEN v:=v_w[i][1]||' waited more than '||p_limit; EXIT; END IF;
    v:=pg_temp.n_finish('n_b'); IF v IS NOT NULL THEN v:=v_w[i][1]||' failed: '||v; EXIT; END IF;
    EXECUTE v_w[i][3] INTO v_ok; IF v_ok IS NOT TRUE THEN v:=v_w[i][1]||' was lost'; EXIT; END IF;
    IF p_circuit THEN
      IF NOT EXISTS(SELECT 1 FROM public.brand_reach_control WHERE circuit_open) THEN v:=v_w[i][1]||' could not be marked and the circuit stayed shut'; EXIT; END IF;
      PERFORM dblink_exec('n_c','UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL');
    END IF;
  END LOOP;
  PERFORM dblink_exec('n_a','ROLLBACK'); PERFORM pg_temp.n_finish('n_b');
  IF v IS NULL THEN RAISE WARNING 'slowest of three sign-in writes: %',v_slowest; END IF;
  RETURN v;
END;
$f$;
CREATE FUNCTION pg_temp.n_resolve() RETURNS integer LANGUAGE sql VOLATILE AS $f$ SELECT n FROM dblink('n_c','SELECT private.issue_4943_b6_resolve_reach_pending()') t(n integer) $f$;
-- The limits are twice what was approved, for a busy CI host: 1 s, and 2 s with both tables blocked.
DO $n1$ DECLARE v text;
BEGIN
  v:=pg_temp.n_writes(ARRAY['LOCK TABLE public.orders,public.tickets,public.guest_comp_entries,public.brand_reach_dirty_queue,public.brand_reach_control IN ACCESS EXCLUSIVE MODE'],interval '2 seconds',false);
  IF v IS NULL AND (SELECT string_agg(subject||':'||right(key,3),',' ORDER BY id) FROM private.brand_reach_pending) IS DISTINCT FROM 'code_added:941,session_ended:941,account:941' THEN
    v:='the three writes did not leave exactly their three pending rows'; END IF;
  INSERT INTO t_n_result VALUES('N1',v);
END $n1$;
DO $n2$ DECLARE v text;
BEGIN
  IF to_regclass('private.brand_reach_pending') IS NULL THEN INSERT INTO t_n_result VALUES('N2','there is no pending table'); RETURN; END IF;
  v:=pg_temp.n_writes(ARRAY['LOCK TABLE private.brand_reach_pending IN ACCESS EXCLUSIVE MODE'],interval '2 seconds',true);
  IF v IS NULL THEN v:='with the circuit row locked too, '||pg_temp.n_writes(ARRAY['LOCK TABLE private.brand_reach_pending IN ACCESS EXCLUSIVE MODE','UPDATE public.brand_reach_control SET updated_at=now()'],interval '4 seconds',false); END IF;
  INSERT INTO t_n_result VALUES('N2',v);
END $n2$;
-- Each delete is made while the other is open, so each still sees the other's session.
DO $n3$ DECLARE i integer; v_has boolean:=to_regprocedure('private.issue_4943_b6_resolve_reach_pending(integer,interval)') IS NOT NULL; v_missed integer; v_proved integer;
BEGIN
  IF v_has THEN PERFORM dblink_exec('n_c','DELETE FROM private.brand_reach_pending'); END IF;
  PERFORM dblink_exec('n_c','DELETE FROM public.brand_reach_dirty_queue'); PERFORM dblink_exec('n_a','SET ROLE supabase_auth_admin');
  FOR i IN 1..40 LOOP
    PERFORM dblink_exec('n_a','BEGIN'); PERFORM dblink_exec('n_b','BEGIN');
    PERFORM dblink_exec('n_a',format('DELETE FROM auth.sessions WHERE id=%L',pg_temp.n_id('5901',i)));
    PERFORM dblink_exec('n_b',format('DELETE FROM auth.sessions WHERE id=%L',pg_temp.n_id('5902',i)));
    IF v_has THEN PERFORM pg_temp.n_resolve(); END IF;
    PERFORM dblink_exec(CASE WHEN i%2=0 THEN 'n_a' ELSE 'n_b' END,'COMMIT');
    IF v_has AND i%4<2 THEN PERFORM pg_temp.n_resolve(); END IF;
    PERFORM dblink_exec(CASE WHEN i%2=0 THEN 'n_b' ELSE 'n_a' END,'COMMIT');
  END LOOP;
  PERFORM dblink_exec('n_a','RESET ROLE');
  IF v_has THEN PERFORM pg_temp.n_resolve(); END IF;
  SELECT count(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue q WHERE q.brand_id=pg_temp.n_id('1000',g) AND q.scope='extended')),
         count(*) FILTER(WHERE public.account_owns_contact(pg_temp.n_id('0000',g),'n'||g||'-4943n@example.test',NULL)) INTO v_missed,v_proved FROM generate_series(1,40) g;
  INSERT INTO t_n_result VALUES('N3',CASE WHEN v_proved>0 THEN 'setup: '||v_proved||' addresses are still proved' WHEN v_missed>0 THEN v_missed||' of 40 brands were never marked' END);
END $n3$;
DO $n4$ DECLARE v_open integer; v_after integer; v_left integer; v_again integer;
BEGIN
  IF to_regclass('private.brand_reach_pending') IS NULL THEN INSERT INTO t_n_result VALUES('N4','there is no pending table or resolver'); RETURN; END IF;
  PERFORM dblink_exec('n_c','DELETE FROM private.brand_reach_pending');
  PERFORM dblink_exec('n_b','BEGIN'); PERFORM dblink_exec('n_b',$q$UPDATE auth.users SET banned_until=now()+interval '4 days' WHERE id='49430b6c-0000-4000-8000-000000000941'$q$);
  v_open:=pg_temp.n_resolve();
  PERFORM dblink_exec('n_b','COMMIT');
  PERFORM dblink_exec('n_c','BEGIN'); v_after:=pg_temp.n_resolve(); PERFORM dblink_exec('n_c','ROLLBACK');
  SELECT count(*) INTO v_left FROM private.brand_reach_pending;
  v_again:=pg_temp.n_resolve();
  INSERT INTO t_n_result VALUES('N4',CASE WHEN (v_open,v_after,v_left,v_again)<>(0,1,1,1) OR EXISTS(SELECT 1 FROM private.brand_reach_pending)
    THEN format('taken while open %s (want 0), after the commit %s (want 1), left by a rolled back run %s (want 1), then taken %s (want 1)',v_open,v_after,v_left,v_again) END);
END $n4$;
-- 3,000 rows; every 50th of the first 2,500 is the address of a guest at one of brands 1 to 40
-- (the first 500 hold none). n_a and n_b run the resolver without its writer lock, so
-- that what keeps them apart is the way the rows are taken; X18 covers the lock.
DO $n13$ DECLARE c text; v_a integer; v_b integer; v_c integer; v_left text; v_marks text;
BEGIN
  IF to_regclass('private.brand_reach_pending') IS NULL THEN INSERT INTO t_n_result VALUES('N13','there is no pending table or resolver'); RETURN; END IF;
  PERFORM dblink_exec('n_c','DELETE FROM private.brand_reach_pending'); PERFORM dblink_exec('n_c','DELETE FROM public.brand_reach_dirty_queue');
  PERFORM dblink_exec('n_c',$q$INSERT INTO private.brand_reach_pending(subject,key) SELECT 'email',CASE WHEN i>500 AND i<=2500 AND i%50=0 THEN 'n'||(i-500)/50 ELSE 'n13-'||i END||'-4943n@example.test' FROM generate_series(1,3000) i ORDER BY i$q$);
  PERFORM dblink_exec('n_b','RESET ROLE');
  FOREACH c IN ARRAY ARRAY['n_a','n_b'] LOOP
    PERFORM dblink_exec(c,$q$SET lock_timeout='2s'$q$);
    PERFORM dblink_exec(c,$q$DO $copy$ DECLARE v text:=pg_get_functiondef('private.issue_4943_b6_resolve_reach_pending(integer,interval)'::regprocedure); w text;
    BEGIN
      w:=regexp_replace(replace(v,'private.issue_4943_b6_resolve_reach_pending','pg_temp.n13_resolve'),'IF NOT pg_try_advisory_xact_lock[^;]*;[^;]*;','');
      IF w LIKE '%advisory%' OR length(v)-length(w)<80 THEN RAISE EXCEPTION 'N13 setup: the writer lock is still in the copy'; END IF;
      EXECUTE w;
    END $copy$$q$);
  END LOOP;
  PERFORM dblink_exec('n_c','BEGIN'); PERFORM dblink_exec('n_a','BEGIN'); PERFORM dblink_exec('n_b','BEGIN');
  PERFORM * FROM dblink('n_c','SELECT id FROM private.brand_reach_pending ORDER BY id LIMIT 500 FOR UPDATE') t(id bigint);
  BEGIN
    SELECT n INTO v_a FROM dblink('n_a',$q$SELECT pg_temp.n13_resolve(1000,interval '0')$q$) t(n integer);
    SELECT n INTO v_b FROM dblink('n_b',$q$SELECT pg_temp.n13_resolve(1000,interval '0')$q$) t(n integer);
    PERFORM dblink_exec('n_b','COMMIT'); PERFORM dblink_exec('n_a','COMMIT'); PERFORM dblink_exec('n_c','COMMIT');
    SELECT count(*)||' from '||min(NULLIF(regexp_replace(key,'^n13-(\d+)-.*$','\1'),key)::integer) INTO v_left FROM private.brand_reach_pending;
    SELECT count(DISTINCT brand_id)||'/'||count(*) INTO v_marks FROM public.brand_reach_dirty_queue WHERE brand_id::text LIKE '49430b6c-1000-4000-8000-0000000009__';
    v_c:=pg_temp.n_resolve();
    INSERT INTO t_n_result VALUES('N13',CASE WHEN (v_a,v_b,v_left,v_marks,v_c) IS DISTINCT FROM (1000,1000,'1000 from 1','40/40',1000)
      THEN format('two runs took %s and %s (want 1000 each), left [%s] (want 1000 from 1), brands/marks %s (want 40/40), the next run took %s (want 1000)',v_a,v_b,v_left,v_marks,v_c) END);
  EXCEPTION WHEN OTHERS THEN
    FOREACH c IN ARRAY ARRAY['n_a','n_b','n_c'] LOOP PERFORM dblink_exec(c,'ROLLBACK',false); END LOOP;
    PERFORM dblink_exec('n_c','DELETE FROM private.brand_reach_pending');
    INSERT INTO t_n_result VALUES('N13',SQLERRM);
  END;
END $n13$;
DO $n_close$ BEGIN PERFORM dblink_disconnect(c) FROM unnest(ARRAY['n_a','n_b','n_c']) c; END $n_close$;
BEGIN;
SET LOCAL client_min_messages=warning;
SET LOCAL session_replication_role=replica;
DELETE FROM auth.mfa_amr_claims WHERE session_id::text LIKE '49430b6c-590_-4000-8000-0000000009__';
DELETE FROM auth.sessions WHERE user_id::text LIKE '49430b6c-0000-4000-8000-0000000009__';
DELETE FROM auth.identities WHERE user_id::text LIKE '49430b6c-0000-4000-8000-0000000009__';
DELETE FROM auth.users WHERE id::text LIKE '49430b6c-0000-4000-8000-0000000009__';
DELETE FROM public.event_rsvps WHERE event_id::text LIKE '49430b6c-2000-4000-8000-0000000009__';
DELETE FROM public.events WHERE id::text LIKE '49430b6c-2000-4000-8000-0000000009__';
DELETE FROM public.brand_reach_dirty_queue WHERE brand_id::text LIKE '49430b6c-1000-4000-8000-0000000009__';
DELETE FROM public.brands WHERE id::text LIKE '49430b6c-1000-4000-8000-0000000009__';
UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL WHERE circuit_open;
SET LOCAL session_replication_role=origin;
\if :had_tables
\else
DROP TABLE auth.mfa_amr_claims,auth.sessions,auth.identities;
DROP TRIGGER issue_4943_b6_users_source ON auth.users;
SELECT format('ALTER TABLE auth.users DROP COLUMN %I',c) FROM t_n,unnest(ARRAY['phone','banned_until','deleted_at']) c WHERE c<>ALL(had_columns)
\gexec
\endif
COMMIT;
DO $n1234$ DECLARE r record; v text;
BEGIN
  FOR r IN SELECT x.test,COALESCE(t.problem,CASE WHEN t.test IS NULL THEN 'did not run' END) AS problem FROM unnest(ARRAY['N1','N2','N3','N4','N13']) x(test) LEFT JOIN t_n_result t USING(test) ORDER BY 1 LOOP
    IF r.problem IS NULL THEN RAISE WARNING 'PASS %',r.test; ELSE RAISE WARNING '% FAIL: %',r.test,r.problem; v:=concat_ws(' | ',v,r.test||': '||r.problem); END IF;
  END LOOP;
  IF v IS NOT NULL THEN RAISE EXCEPTION 'issue_4943_b6 N1 to N4, N13 FAIL: %',v; END IF;
END $n1234$;
