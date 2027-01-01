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
-- Second round, on the input triggers and the clock rule:
--   X7  one circle built from every kind of link; each input changed through the
--       role that changes it: never served stale, and one batch run later the
--       stored snapshot is the live circle
--   X8  the clock rule on the real clock, at its edges, and on 400 random proofs
--   X9  writes that change no input queue nothing
--   X10 300 sessions ended in one statement are one mark per brand
--   X11 ten kinds of failure inside the mark, on six writes: the write stays and
--       the circuit opens; with the circuit refused too, the write still stays
--   X12 nobody but the owner can call the new functions or write the queue
-- Third round, two sessions at once: X13, X14 and X18, described there.
-- Fourth round, on the marks that are written down and worked out later:
--   X15  what a row must carry when its source is gone before the job runs
--   X16  a backlog: oldest first, never past one chunk once the time is up, all of
--        it when there is time, and the last row still marks its brand
--   X19  several chunks in one run stand alone: what one chunk found, or failed on, is
--        not marked again by the next, and a bad chunk does not hide a later one
--   X17  a mark that could not be written at all: never a wrong count, and the
--        daily backstop repairs it
--   X18  another run is working: this one leaves at once and takes nothing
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
-- ═══ Second round: the thirteen input triggers and the clock rule ═══
-- Everything above ran on a circle of followers. This round builds one circle out
-- of every kind of link there is, then changes each input through the real path
-- (write, queue, batch, reader) and never looks at which trigger did the work.
CREATE FUNCTION pg_temp.y_u(p integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT ('49430b6d-0000-4000-8000-0000000007'||lpad(p::text,2,'0'))::uuid $f$;
CREATE FUNCTION pg_temp.y_id(p_kind text,p integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT ('49430b6d-'||p_kind||'-4000-8000-0000000007'||lpad(p::text,2,'0'))::uuid $f$;
-- Brand 1 (K) is the circle under test, brand 2 (L) hosts the event both went to.
CREATE FUNCTION pg_temp.y_b(p integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT pg_temp.y_id('1000',p) $f$;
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
GRANT SELECT,INSERT,UPDATE,DELETE ON auth.users TO supabase_auth_admin;
SET LOCAL ROLE postgres;
DO $inst$ BEGIN IF private.issue_4943_b6_install_auth_reach_triggers()<>7 THEN RAISE EXCEPTION 'X7 setup: sign-in triggers not installed'; END IF; END $inst$;
RESET ROLE;
INSERT INTO auth.users(id,email) SELECT pg_temp.y_u(i),'y'||i||'-4943x@example.test' FROM generate_series(1,18) i;
UPDATE auth.users SET phone='15555550714' WHERE id=pg_temp.y_u(14);
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode)
SELECT pg_temp.y_u(i),'Yara','Y'||i,'x','b6y-'||i,true,true,'friends' FROM generate_series(1,18) i;
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at)
SELECT pg_temp.y_b(i),'49430b6d-0000-4000-8000-000000000001','B6Y '||i,'issue-4943-b6y-'||i,'USD',now(),now() FROM generate_series(1,3) i;
INSERT INTO public.events(id,brand_id,title,slug,status,event_type) SELECT pg_temp.y_id('2000',i),pg_temp.y_b(i),'Y'||i,'b6y-e-'||i,'scheduled','event' FROM generate_series(1,3) i;
INSERT INTO public.ticket_types(id,event_id,name) SELECT pg_temp.y_id('2100',i),pg_temp.y_id('2000',i),'GA' FROM generate_series(1,2) i;
-- 1 follows K; 2 is 1's friend, 3 is 2's friend, 4 is paired with 1; 5 went to L's event with 1.
INSERT INTO public.brand_follows(user_id,brand_id) VALUES(pg_temp.y_u(1),pg_temp.y_b(1));
INSERT INTO public.friends(user_id,friend_user_id,status) VALUES(pg_temp.y_u(1),pg_temp.y_u(2),'accepted'),(pg_temp.y_u(2),pg_temp.y_u(3),'accepted');
INSERT INTO public.pair_requests(id,sender_id,receiver_id,status) VALUES(pg_temp.y_id('3000',1),pg_temp.y_u(1),pg_temp.y_u(4),'accepted');
INSERT INTO public.pairings(user_a_id,user_b_id,pair_request_id) VALUES(pg_temp.y_u(1),pg_temp.y_u(4),pg_temp.y_id('3000',1));
INSERT INTO public.orders(id,event_id,buyer_user_id,payment_status,source) VALUES(pg_temp.y_id('3100',1),pg_temp.y_id('2000',2),pg_temp.y_u(1),'paid','manual_import'),(pg_temp.y_id('3100',5),pg_temp.y_id('2000',2),pg_temp.y_u(5),'paid','manual_import');
INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,qr_code,status,approval_status) VALUES
 (pg_temp.y_id('3200',1),pg_temp.y_id('3100',1),pg_temp.y_id('2100',2),pg_temp.y_id('2000',2),'b6y-q1','valid','auto'),(pg_temp.y_id('3200',5),pg_temp.y_id('3100',5),pg_temp.y_id('2100',2),pg_temp.y_id('2000',2),'b6y-q5','valid','auto');
-- K's own guests: 6 by account (so the Book has them, and they are not in the circle until it lets go); 8, 11, 12, 13, 17 by email; 10, 14 by phone; 7 holds a passed-on ticket.
INSERT INTO public.event_rsvps(id,event_id,user_id,guest_name,rsvp_status,approval_status) VALUES(pg_temp.y_id('3300',6),pg_temp.y_id('2000',1),pg_temp.y_u(6),'Six','going','approved');
INSERT INTO public.event_rsvps(id,event_id,guest_name,guest_email,guest_phone,rsvp_status,approval_status) VALUES
 (pg_temp.y_id('3300',13),pg_temp.y_id('2000',1),'Thirteen','y13-4943x@example.test','+15555550771','going','approved'),
 (pg_temp.y_id('3300',14),pg_temp.y_id('2000',1),'Fourteen','fourteen-4943x@example.test','+1 (555) 555-0714','going','approved'),
 (pg_temp.y_id('3300',17),pg_temp.y_id('2000',1),'Seventeen','extra17-4943x@example.test','+15555550772','going','approved');
INSERT INTO public.orders(id,event_id,buyer_email,payment_status,source) VALUES(pg_temp.y_id('3100',12),pg_temp.y_id('2000',1),' Y12-4943x@Example.test','paid','manual_import'),(pg_temp.y_id('3100',18),pg_temp.y_id('2000',1),'nobody-4943x@example.test','paid','manual_import');
INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,qr_code,status,approval_status) VALUES(pg_temp.y_id('3200',12),pg_temp.y_id('3100',12),pg_temp.y_id('2100',1),pg_temp.y_id('2000',1),'b6y-q12','valid','auto');
SET LOCAL session_replication_role=replica;
UPDATE public.tickets SET holder_email='y7-4943x@example.test' WHERE id=pg_temp.y_id('3200',12);
INSERT INTO public.event_rsvp_guests(id,rsvp_id,name,email) VALUES(pg_temp.y_id('3400',8),pg_temp.y_id('3300',6),'Eight','y8-4943x@example.test');
INSERT INTO public.reservations(id,brand_id,venue_id,reserved_for,party_size,status,consumer_user_id) VALUES(pg_temp.y_id('3500',9),pg_temp.y_b(1),pg_temp.y_id('3600',1),now(),2,'completed',pg_temp.y_u(9));
INSERT INTO public.venue_guest_list_entries(id,venue_id,brand_id,local_date,guest_name,phone_e164,added_by_kind,added_by_user,status) VALUES(pg_temp.y_id('3700',10),pg_temp.y_id('3600',1),pg_temp.y_b(1),current_date,'Ten','+15555550710','staff',pg_temp.y_u(1),'on_list');
INSERT INTO public.guest_comp_entries(id,brand_id,event_id,occurrence_at,guest_name,guest_email_norm,source,source_ref,issued_by,status) VALUES(pg_temp.y_id('3800',11),pg_temp.y_b(1),pg_temp.y_id('2000',1),now(),'Eleven','y11-4943x@example.test','host',pg_temp.y_id('3800',99),pg_temp.y_u(1),'active');
SET LOCAL session_replication_role=origin;
INSERT INTO public.verified_phone_identities(user_id,phone_e164) VALUES(pg_temp.y_u(10),'+15555550710');
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at)
 SELECT 'y'||i,pg_temp.y_u(i),'google',jsonb_build_object('email','y'||i||'-4943x@example.test','email_verified',true),now()-interval '9 days',now()-interval '9 days' FROM unnest(ARRAY[7,8,11,12]) i;
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) VALUES
 ('y13',pg_temp.y_u(13),'email','{"email":"y13-4943x@example.test","email_verified":false}',now()-interval '9 days',now()-interval '9 days'),
 ('y14',pg_temp.y_u(14),'phone','{}',now()-interval '9 days',now()-interval '9 days');
INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES(pg_temp.y_id('3900',13),pg_temp.y_u(13),now(),now());
INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) VALUES(pg_temp.y_id('3900',13),now(),now(),'otp',gen_random_uuid());
INSERT INTO public.account_claim_contacts(user_id,channel,value,verified_via,last_proved_at) VALUES(pg_temp.y_u(17),'email','extra17-4943x@example.test','email_code',now()-interval '2 months');
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1','brand_circle_extended_default_on_v1');

CREATE TEMP TABLE t_y(brand_id uuid,scope text,d bytea,n bigint) ON COMMIT DROP;
CREATE FUNCTION pg_temp.y_live() RETURNS TABLE(brand_id uuid,scope text,d bytea,n bigint) LANGUAGE sql VOLATILE AS $f$
  SELECT b.id,x.scope,t.truth_digest,t.member_count FROM public.brands b CROSS JOIN (VALUES('follower'),('extended')) x(scope)
  CROSS JOIN LATERAL public.issue_1777_brand_reach_truth_digest(b.id,x.scope) t WHERE b.id::text LIKE '49430b6d-1000-4000-8000-0000000007%';
$f$;
CREATE FUNCTION pg_temp.y_settled(p_test text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  FOR r IN SELECT l.*,s.scope_state,s.safe_reason,s.member_count,
      CASE l.scope WHEN 'follower' THEN rs.followers_truth_digest ELSE rs.extended_truth_digest END AS stored
    FROM pg_temp.y_live() l JOIN public.brand_reach_refresh_state rs USING(brand_id) CROSS JOIN LATERAL public.issue_1777_brand_reach_scope_status(l.brand_id,l.scope) s LOOP
    IF r.scope_state<>'ready' OR r.member_count<>r.n OR r.stored IS DISTINCT FROM r.d THEN
      RAISE EXCEPTION '% FAIL: after the batch brand % (%) answers %/%/% and the live circle has %',p_test,right(r.brand_id::text,1),r.scope,r.scope_state,r.safe_reason,r.member_count,r.n; END IF;
  END LOOP;
END;
$f$;
-- One change: it must move a circle when p_moves, the reader must not answer ready
-- with the old count for a circle that moved, and one batch run must settle all.
CREATE FUNCTION pg_temp.y_step(p_test text,p_role text,p_sql text,p_moves boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_moved integer; r record;
BEGIN
  DELETE FROM t_y; INSERT INTO t_y SELECT * FROM pg_temp.y_live();
  EXECUTE format('SET LOCAL ROLE %I',p_role);
  EXECUTE p_sql;
  RESET ROLE;
  SELECT count(*) INTO v_moved FROM pg_temp.y_live() a JOIN t_y b USING(brand_id,scope) WHERE a.d<>b.d;
  IF (v_moved>0) IS DISTINCT FROM p_moves THEN RAISE EXCEPTION '% setup: % circles moved (want moved = %)',p_test,v_moved,p_moves; END IF;
  FOR r IN SELECT a.brand_id,a.scope,s.scope_state FROM pg_temp.y_live() a JOIN t_y b USING(brand_id,scope) CROSS JOIN LATERAL public.issue_1777_brand_reach_scope_status(a.brand_id,a.scope) s WHERE a.d<>b.d LOOP
    IF r.scope_state='ready' THEN RAISE EXCEPTION '% FAIL: a circle that moved is still served before the batch',p_test; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM public.brand_reach_control WHERE circuit_open) THEN RAISE EXCEPTION '% FAIL: the change opened the circuit',p_test; END IF;
  PERFORM public.issue_1777_refresh_brand_reach_batch(80);
  PERFORM pg_temp.y_settled(p_test);
END;
$f$;
SELECT public.issue_4943_drain_brand_reach_queue(50000);
DELETE FROM public.brand_reach_refresh_state WHERE brand_id::text NOT LIKE '49430b6d-1000-4000-8000-0000000007%';
UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL;
SELECT public.issue_1777_refresh_brand_reach_batch(80);
DO $x7s$ DECLARE v text;
BEGIN
  PERFORM pg_temp.y_settled('X7 start');
  SELECT string_agg(right(user_id::text,2),',' ORDER BY user_id) INTO v FROM public.issue_1777_resolve_brand_circle_members(pg_temp.y_b(1),'extended',NULL);
  IF v IS DISTINCT FROM '02,03,04,05,07,08,09,10,11,12,13,14,17' THEN RAISE EXCEPTION 'X7 setup: the circle holds % (want every kind of link)',v; END IF;
END $x7s$;

-- CASE X7: every input, there and back.
-- A block also ends the friendship, so lifting it moves nothing by itself.
-- One statement each: the batch leaves its own 8 s statement_timeout behind.
SELECT format('SELECT pg_temp.y_step(%L,%L,%L,%L)','X7 '||label,who,stmt,label NOT LIKE '%, no move') FROM (VALUES
 (1,'a co-attendee is refunded','postgres',$q$UPDATE public.orders SET payment_status='refunded' WHERE id=pg_temp.y_id('3100',5)$q$),
 (2,'order paid again','postgres',$q$UPDATE public.orders SET payment_status='paid' WHERE id=pg_temp.y_id('3100',5)$q$),
 (3,'ticket void','postgres',$q$UPDATE public.tickets SET status='void' WHERE id=pg_temp.y_id('3200',5)$q$),
 (4,'friend removed','postgres',$q$UPDATE public.friends SET deleted_at=now() WHERE user_id=pg_temp.y_u(2) AND friend_user_id=pg_temp.y_u(3)$q$),
 (5,'friend back','postgres',$q$UPDATE public.friends SET deleted_at=NULL WHERE user_id=pg_temp.y_u(2) AND friend_user_id=pg_temp.y_u(3)$q$),
 (6,'middle friend blocks the far one','postgres',$q$INSERT INTO public.blocked_users(blocker_id,blocked_id) VALUES(pg_temp.y_u(3),pg_temp.y_u(2))$q$),
 (7,'block lifted, no move','postgres',$q$DELETE FROM public.blocked_users WHERE blocker_id=pg_temp.y_u(3)$q$),
 (7,'friends again','postgres',$q$DELETE FROM public.friends WHERE pg_temp.y_u(3) IN (user_id,friend_user_id); INSERT INTO public.friends(user_id,friend_user_id,status) VALUES(pg_temp.y_u(3),pg_temp.y_u(2),'accepted')$q$),
 (8,'the follower at the root leaves the circle','postgres',$q$INSERT INTO public.brand_circle_exits(brand_id,user_id,visibility_exited_at,delivery_exited_at) VALUES(pg_temp.y_b(1),pg_temp.y_u(1),now(),now())$q$),
 (9,'and returns','postgres',$q$DELETE FROM public.brand_circle_exits WHERE user_id=pg_temp.y_u(1)$q$),
 (10,'root is banned','supabase_auth_admin',$q$UPDATE auth.users SET banned_until=now()+interval '100 years' WHERE id=pg_temp.y_u(1)$q$),
 (11,'the ban on the root is lifted','supabase_auth_admin',$q$UPDATE auth.users SET banned_until=NULL WHERE id=pg_temp.y_u(1)$q$),
 (12,'a guest leaves the Book','postgres',$q$UPDATE public.brand_people SET record_status='deleted',deleted_at=now() WHERE brand_id=pg_temp.y_b(1) AND linked_user_id=pg_temp.y_u(6)$q$),
 (13,'a guest is in the Book again','postgres',$q$UPDATE public.brand_people SET record_status='active',deleted_at=NULL WHERE brand_id=pg_temp.y_b(1) AND linked_user_id=pg_temp.y_u(6)$q$),
 (14,'a name changes','postgres',$q$UPDATE public.profiles SET first_name='Zed' WHERE id=pg_temp.y_u(12)$q$),
 (15,'a photo changes','postgres',$q$UPDATE public.profiles SET avatar_url='https://example.test/a.png' WHERE id=pg_temp.y_u(14)$q$),
 (16,'two changes to one account at once','supabase_auth_admin',$q$UPDATE auth.users SET banned_until=now()+interval '9 days',email='elsewhere-4943x@example.test' WHERE id=pg_temp.y_u(13)$q$),
 (17,'both undone','supabase_auth_admin',$q$UPDATE auth.users SET banned_until='-infinity',email='y13-4943x@example.test' WHERE id=pg_temp.y_u(13)$q$),
 (18,'a code session ends','supabase_auth_admin',$q$DELETE FROM auth.sessions WHERE user_id=pg_temp.y_u(13)$q$),
 (19,'a recovery link signs in','supabase_auth_admin',$q$INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES(pg_temp.y_id('3900',14),pg_temp.y_u(13),now(),now()); INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) VALUES(pg_temp.y_id('3900',14),now(),now(),'recovery',gen_random_uuid())$q$),
 (20,'a provider identity goes','supabase_auth_admin',$q$DELETE FROM auth.identities WHERE user_id=pg_temp.y_u(12)$q$),
 (21,'a provider vouches with odd case and spaces','supabase_auth_admin',$q$INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) VALUES('y12b',pg_temp.y_u(12),'apple','{"email":" Y12-4943X@example.TEST ","email_verified":"true"}',now(),now())$q$),
 (22,'an identity moves to another account','supabase_auth_admin',$q$UPDATE auth.identities SET user_id=pg_temp.y_u(18) WHERE provider_id='y12b'$q$),
 (23,'the phone on a phone account changes','supabase_auth_admin',$q$UPDATE auth.users SET phone='15555550799' WHERE id=pg_temp.y_u(14)$q$),
 (24,'the phone moves into the identity','supabase_auth_admin',$q$UPDATE auth.identities SET identity_data='{"phone":"+15555550714"}' WHERE provider_id='y14'$q$),
 (25,'the identity stops being a phone','supabase_auth_admin',$q$UPDATE auth.identities SET provider='sso' WHERE provider_id='y14'$q$),
 (26,'an extra contact lapses','postgres',$q$UPDATE public.account_claim_contacts SET last_proved_at=now()-interval '13 months' WHERE user_id=pg_temp.y_u(17)$q$),
 (27,'an extra contact is proved again','postgres',$q$UPDATE public.account_claim_contacts SET last_proved_at=now() WHERE user_id=pg_temp.y_u(17)$q$),
 (28,'a guest order is corrected to an address already counted, no move','postgres',$q$UPDATE public.orders SET buyer_email='y11-4943x@example.test' WHERE id=pg_temp.y_id('3100',18)$q$),
 (29,'the comp behind it is revoked, no move','postgres',$q$UPDATE public.guest_comp_entries SET status='revoked' WHERE id=pg_temp.y_id('3800',11)$q$),
 (30,'the order goes back to an unknown address','postgres',$q$UPDATE public.orders SET buyer_email='nobody-4943x@example.test' WHERE id=pg_temp.y_id('3100',18)$q$),
 (31,'taken off the guest list','postgres',$q$DELETE FROM public.venue_guest_list_entries WHERE id=pg_temp.y_id('3700',10)$q$),
 (32,'a booking is removed','postgres',$q$DELETE FROM public.reservations WHERE id=pg_temp.y_id('3500',9)$q$),
 (33,'a named guest is removed','postgres',$q$DELETE FROM public.event_rsvp_guests WHERE id=pg_temp.y_id('3400',8)$q$),
 (34,'an RSVP is withdrawn','postgres',$q$UPDATE public.event_rsvps SET rsvp_status='not_going' WHERE id=pg_temp.y_id('3300',17)$q$),
 (35,'the pair splits','postgres',$q$DELETE FROM public.pairings WHERE user_a_id=pg_temp.y_u(1)$q$),
 (36,'an account is soft-deleted and scrubbed','supabase_auth_admin',$q$UPDATE auth.users SET deleted_at=now(),email='gone-4943x',phone='gone' WHERE id=pg_temp.y_u(13); DELETE FROM auth.sessions WHERE user_id=pg_temp.y_u(13)$q$),
 (37,'an account is erased','supabase_auth_admin',$q$DELETE FROM auth.users WHERE id=pg_temp.y_u(7)$q$),
 (38,'the event is removed','postgres',$q$UPDATE public.events SET deleted_at=now() WHERE id=pg_temp.y_id('2000',1)$q$)
) v(n,label,who,stmt)
\gexec
DO $x7$ BEGIN RAISE WARNING 'PASS X7'; END $x7$;


-- CASE X8: the clock rule on the real clock. A ban that ends in 3 seconds: the
-- count is served while it holds, never after, and the next batch brings the
-- person back with a normal 24 h window (no loop of instant expiries).
UPDATE public.events SET deleted_at=NULL WHERE id=pg_temp.y_id('2000',1);
UPDATE auth.users SET banned_until=clock_timestamp()+interval '3 seconds' WHERE id=pg_temp.y_u(1);
SELECT public.issue_1777_refresh_brand_reach_batch(80);
DO $x8a$ DECLARE r record; v timestamptz:=(SELECT banned_until FROM auth.users WHERE id=pg_temp.y_u(1));
BEGIN
  FOR r IN SELECT x.* FROM (VALUES('follower'),('extended')) s(scope) CROSS JOIN LATERAL public.issue_1777_brand_reach_scope_status(pg_temp.y_b(1),s.scope) x LOOP
    IF r.scope_state<>'ready' OR r.expires_at<>v THEN RAISE EXCEPTION 'X8 FAIL: %/% expires % and the ban ends %',r.scope_state,r.safe_reason,r.expires_at,v; END IF;
  END LOOP;
END $x8a$;
SELECT pg_sleep_until((SELECT banned_until+interval '20 milliseconds' FROM auth.users WHERE id=pg_temp.y_u(1)));
DO $x8b$ BEGIN
  IF EXISTS(SELECT 1 FROM (VALUES('follower'),('extended')) s(scope) CROSS JOIN LATERAL public.issue_1777_brand_reach_scope_status(pg_temp.y_b(1),s.scope) x WHERE x.scope_state='ready') THEN RAISE EXCEPTION 'X8 FAIL: the count from before the ban ended is still served'; END IF;
END $x8b$;
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.y_settled('X8 after the ban');
CREATE TEMP TABLE t_y8 ON COMMIT DROP AS SELECT public.issue_1777_refresh_brand_reach_batch(80) AS again;
SET LOCAL statement_timeout=0;
DO $x8c$ DECLARE r record; v timestamptz; v_lp timestamptz; v_bad timestamptz; i integer;
BEGIN
  IF (SELECT again FROM t_y8)<>0 THEN RAISE EXCEPTION 'X8 FAIL: an ended ban keeps the batch refreshing'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.issue_1777_resolve_brand_circle_members(pg_temp.y_b(1),'follower',NULL) m WHERE m.user_id=pg_temp.y_u(1)) THEN RAISE EXCEPTION 'X8 setup: the person did not return'; END IF;
  -- Ends of time, and ends already past, are never a flip.
  FOREACH v IN ARRAY ARRAY['infinity','-infinity',statement_timestamp(),statement_timestamp()-interval '1 microsecond',statement_timestamp()+interval '25 hours',NULL]::timestamptz[] LOOP
    UPDATE auth.users SET banned_until=v WHERE id=pg_temp.y_u(1);
    IF private.issue_4943_b6_reach_next_flip(pg_temp.y_b(1),'follower') IS NOT NULL THEN RAISE EXCEPTION 'X8 FAIL: a ban until % gave a flip at %',v,private.issue_4943_b6_reach_next_flip(pg_temp.y_b(1),'follower'); END IF;
  END LOOP;
  FOREACH v IN ARRAY ARRAY[statement_timestamp()+interval '1 microsecond',statement_timestamp()+interval '24 hours 59 minutes']::timestamptz[] LOOP
    UPDATE auth.users SET banned_until=v WHERE id=pg_temp.y_u(1);
    IF private.issue_4943_b6_reach_next_flip(pg_temp.y_b(1),'follower') IS DISTINCT FROM v THEN RAISE EXCEPTION 'X8 FAIL: a ban until % is not the next flip',v; END IF;
  END LOOP;
  UPDATE auth.users SET banned_until=NULL WHERE id=pg_temp.y_u(1);
  -- 400 proofs around the 12-month edge: a flip is always ahead, and the contact
  -- test never changes its answer between now and the expiry.
  UPDATE public.event_rsvps SET rsvp_status='going' WHERE id=pg_temp.y_id('3300',17);
  PERFORM setseed(0.4943);
  FOR i IN 1..400 LOOP
    v_lp:=statement_timestamp()-interval '12 months'+(random()*72-44)*interval '1 hour';
    UPDATE public.account_claim_contacts SET last_proved_at=v_lp WHERE user_id=pg_temp.y_u(17);
    v:=private.issue_4943_b6_reach_next_flip(pg_temp.y_b(1),'extended');
    IF v<=statement_timestamp() THEN RAISE EXCEPTION 'X8 FAIL: proved %, the flip % is not ahead',v_lp,v; END IF;
    SELECT min(t) INTO v_bad FROM generate_series(statement_timestamp(),statement_timestamp()+interval '25 hours',interval '7 minutes') t
     WHERE t<COALESCE(v,'infinity') AND (v_lp>=t-interval '12 months') IS DISTINCT FROM (v_lp>=statement_timestamp()-interval '12 months');
    IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'X8 FAIL: proved %, the contact lapses by % and the next flip is %',v_lp,v_bad,v; END IF;
  END LOOP;
  UPDATE public.account_claim_contacts SET last_proved_at='infinity' WHERE user_id=pg_temp.y_u(17);
  IF private.issue_4943_b6_reach_next_flip(pg_temp.y_b(1),'extended') IS NOT NULL THEN RAISE EXCEPTION 'X8 FAIL: a proof without end gave a flip'; END IF;
  UPDATE public.account_claim_contacts SET last_proved_at=now() WHERE user_id=pg_temp.y_u(17);
  RAISE WARNING 'PASS X8';
END $x8c$;

-- CASE X9: writes that change no input queue nothing, in the roles that make them.
DELETE FROM private.brand_reach_pending;
DELETE FROM public.brand_reach_dirty_queue;
SET LOCAL ROLE supabase_auth_admin;
UPDATE auth.users SET banned_until=banned_until,deleted_at=deleted_at,email=email,phone=phone WHERE id::text LIKE '49430b6d-0000-4000-8000-0000000007%';
UPDATE auth.identities SET identity_data=identity_data||'{"name":"n","avatar_url":"u"}',updated_at=now() WHERE provider<>'email';
UPDATE auth.identities SET identity_data=identity_data||'{"name":"n"}',updated_at=updated_at WHERE provider='email';
UPDATE auth.sessions SET updated_at=now(),refreshed_at=now();
INSERT INTO auth.sessions(id,user_id,created_at,updated_at) SELECT pg_temp.y_id('3901',i),pg_temp.y_u(1),now(),now() FROM generate_series(1,9) i;
INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) SELECT pg_temp.y_id('3901',i),now(),now(),(ARRAY['password','oauth','totp','sso/saml','token_refresh','anonymous','web3','passkey','mfa/phone'])[i],gen_random_uuid() FROM generate_series(1,9) i;
DELETE FROM auth.sessions WHERE id::text LIKE '49430b6d-3901-%';
DELETE FROM auth.sessions WHERE false;
RESET ROLE;
UPDATE public.orders SET buyer_email=buyer_email,buyer_phone=buyer_phone,buyer_phone_e164=buyer_phone_e164,buyer_name='New name' WHERE id::text LIKE '49430b6d-3100-%';
UPDATE public.brand_follows SET user_id=user_id,brand_id=brand_id WHERE user_id=pg_temp.y_u(1);
UPDATE public.brand_circle_preferences SET user_id=user_id;
UPDATE public.feature_flags SET flag_key=flag_key;
UPDATE public.account_claim_contacts SET last_proved_at=last_proved_at;
-- Nothing written down either, except one row for the person whose sessions ended: only
-- the job can tell that none of them was a code session.
DO $x9p$ DECLARE v text:=(SELECT string_agg(subject||':'||right(key,3),',') FROM private.brand_reach_pending);
BEGIN
  IF v IS DISTINCT FROM 'session_ended:701' THEN RAISE EXCEPTION 'X9 FAIL: writes that change nothing wrote down [%]',left(v,300); END IF;
END $x9p$;
SELECT private.issue_4943_b6_resolve_reach_pending();
DO $x9$ BEGIN
  IF EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue) THEN RAISE EXCEPTION 'X9 FAIL: % rows queued by writes that change nothing',(SELECT count(*) FROM public.brand_reach_dirty_queue); END IF;
  RAISE WARNING 'PASS X9';
END $x9$;

-- CASE X10: many accounts in one statement are one mark per brand, not one each.
SET LOCAL session_replication_role=replica;
INSERT INTO auth.users(id,email) SELECT ('49430b6d-0000-4000-8000-0000001'||lpad(i::text,5,'0'))::uuid,'v'||i||'-4943x@example.test' FROM generate_series(1,300) i;
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) SELECT 'v'||i,('49430b6d-0000-4000-8000-0000001'||lpad(i::text,5,'0'))::uuid,'email',jsonb_build_object('email','v'||i||'-4943x@example.test'),now()-interval '1 day',now()-interval '1 day' FROM generate_series(1,300) i;
INSERT INTO auth.sessions(id,user_id,created_at,updated_at) SELECT ('49430b6d-3902-4000-8000-0000001'||lpad(i::text,5,'0'))::uuid,('49430b6d-0000-4000-8000-0000001'||lpad(i::text,5,'0'))::uuid,now(),now() FROM generate_series(1,300) i;
INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) SELECT ('49430b6d-3902-4000-8000-0000001'||lpad(i::text,5,'0'))::uuid,now(),now(),'otp',gen_random_uuid() FROM generate_series(1,300) i;
INSERT INTO public.event_rsvps(event_id,guest_name,guest_email,guest_phone,rsvp_status,approval_status) SELECT pg_temp.y_id('2000',1+i%2),'V','v'||i||'-4943x@example.test','+1555556'||lpad(i::text,4,'0'),'going','approved' FROM generate_series(1,300) i;
SET LOCAL session_replication_role=origin;
SET LOCAL ROLE supabase_auth_admin;
DELETE FROM auth.sessions WHERE id::text LIKE '49430b6d-3902-%';
RESET ROLE;
SELECT private.issue_4943_b6_resolve_reach_pending();
DO $x10$ DECLARE v text;
BEGIN
  SELECT string_agg(right(brand_id::text,1)||'/'||scope,',' ORDER BY brand_id) INTO v FROM public.brand_reach_dirty_queue;
  IF v IS DISTINCT FROM '1/extended,2/extended' THEN RAISE EXCEPTION 'X10 FAIL: 300 sessions ended in one statement queued [%]',left(v,200); END IF;
  RAISE WARNING 'PASS X10';
END $x10$;
DELETE FROM public.brand_reach_dirty_queue;
DELETE FROM private.brand_reach_pending;

-- CASE X15: three people at brand 3, each proved one way, and the source of the
-- proof taken away or moved before the job runs. 20 also keeps a code session from
-- before the address was last confirmed: it proves nothing, so it must not hide the end
-- of the newer one.
INSERT INTO auth.users(id,email) SELECT pg_temp.y_u(i),'y'||i||'-4943x@example.test' FROM generate_series(20,22) i;
UPDATE auth.users SET phone='15555550722' WHERE id=pg_temp.y_u(22);
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode)
SELECT pg_temp.y_u(i),'Yara','Y'||i,'x','b6y-'||i,true,true,'friends' FROM generate_series(20,22) i
ON CONFLICT(id) DO UPDATE SET first_name='Yara',last_name=EXCLUDED.last_name,active=true,has_completed_onboarding=true,visibility_mode='friends';
INSERT INTO public.event_rsvps(event_id,guest_name,guest_email,guest_phone,rsvp_status,approval_status) VALUES
 (pg_temp.y_id('2000',3),'Twenty','y20-4943x@example.test','+15555550780','going','approved'),
 (pg_temp.y_id('2000',3),'Twenty-one','y21-4943x@example.test','+15555550781','going','approved'),
 (pg_temp.y_id('2000',3),'Twenty-two','nobody22-4943x@example.test','+15555550722','going','approved');
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) VALUES
 ('y20',pg_temp.y_u(20),'email','{"email":"y20-4943x@example.test","email_verified":false}',now()-interval '9 days',now()-interval '1 day'),
 ('y21',pg_temp.y_u(21),'google','{"email":"y21-4943x@example.test","email_verified":true}',now()-interval '9 days',now()-interval '9 days'),
 ('y22',pg_temp.y_u(22),'phone','{}',now()-interval '9 days',now()-interval '9 days');
INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES(pg_temp.y_id('3900',20),pg_temp.y_u(20),now()-interval '2 days',now()),(pg_temp.y_id('3900',21),pg_temp.y_u(20),now(),now());
INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) SELECT pg_temp.y_id('3900',i),now(),now(),'otp',gen_random_uuid() FROM generate_series(20,21) i;
-- X10 wrote its guests with the triggers off.
INSERT INTO public.brand_reach_dirty_queue(brand_id,scope) SELECT pg_temp.y_b(i),'both' FROM generate_series(1,3) i;
SELECT public.issue_1777_refresh_brand_reach_batch(80);
DO $x15s$ DECLARE v text;
BEGIN
  PERFORM pg_temp.y_settled('X15 start');
  SELECT string_agg(right(user_id::text,2),',' ORDER BY user_id) INTO v FROM public.issue_1777_resolve_brand_circle_members(pg_temp.y_b(3),'extended',NULL);
  IF v IS DISTINCT FROM '20,21,22' THEN RAISE EXCEPTION 'X15 setup: brand 3 holds % (want 20,21,22)',v; END IF;
END $x15s$;
SELECT format('SELECT pg_temp.y_step(%L,%L,%L,%L)','X15 '||label,'supabase_auth_admin',stmt,label NOT LIKE '%, no move') FROM (VALUES
 (1,'the code session that proves ends, an older one that does not stays',$q$DELETE FROM auth.sessions WHERE id=pg_temp.y_id('3900',21)$q$),
 (2,'signed in again',$q$INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES(pg_temp.y_id('3900',22),pg_temp.y_u(20),now(),now()); INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) VALUES(pg_temp.y_id('3900',22),now(),now(),'magiclink',gen_random_uuid())$q$),
 (3,'in and out again with a code before the job runs, no move',$q$INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES(pg_temp.y_id('3900',23),pg_temp.y_u(20),now(),now()); INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) VALUES(pg_temp.y_id('3900',23),now(),now(),'otp',gen_random_uuid()); DELETE FROM auth.sessions WHERE id=pg_temp.y_id('3900',23)$q$),
 (4,'code, session, identity and address all gone before the job runs',$q$DELETE FROM auth.mfa_amr_claims WHERE session_id=pg_temp.y_id('3900',22); DELETE FROM auth.sessions WHERE user_id=pg_temp.y_u(20); DELETE FROM auth.identities WHERE provider_id='y20'; UPDATE auth.users SET email='later20-4943x@example.test' WHERE id=pg_temp.y_u(20)$q$),
 (5,'a provider identity changes its address twice before the job runs',$q$UPDATE auth.identities SET identity_data='{"email":"mid21-4943x@example.test","email_verified":true}' WHERE provider_id='y21'; UPDATE auth.identities SET identity_data='{"email":"end21-4943x@example.test","email_verified":true}' WHERE provider_id='y21'$q$),
 (6,'the phone identity goes, then the number on the account',$q$DELETE FROM auth.identities WHERE provider_id='y22'; UPDATE auth.users SET phone=NULL WHERE id=pg_temp.y_u(22)$q$)
) v(n,label,stmt) ORDER BY n
\gexec
-- The older triggers do not fire on a moved block, so its old side must be in the row.
INSERT INTO public.blocked_users(blocker_id,blocked_id) VALUES(pg_temp.y_u(20),pg_temp.y_u(21));
DELETE FROM private.brand_reach_pending;
UPDATE public.blocked_users SET blocker_id=pg_temp.y_u(22) WHERE blocker_id=pg_temp.y_u(20);
DO $x15$ DECLARE v text:=(SELECT string_agg(subject||':'||right(key,2),',' ORDER BY key) FROM private.brand_reach_pending);
BEGIN
  IF v IS DISTINCT FROM 'account:20,account:21,account:22' THEN RAISE EXCEPTION 'X15 FAIL: a moved block wrote down [%]',v; END IF;
  RAISE WARNING 'PASS X15';
END $x15$;
DELETE FROM public.blocked_users WHERE blocker_id=pg_temp.y_u(22);

-- CASE X16: a backlog of 2,500 rows in chunks of 1,000, arriving in the table's normal
-- state: emptied by the job and then vacuumed, so its statistics say zero rows. The
-- planner then joins with a nested loop, which runs a LIMIT ... SKIP LOCKED subquery
-- again for every row: the limit must hold for the statement, not for each of those.
DELETE FROM private.brand_reach_pending;
UPDATE pg_class SET relpages=1,reltuples=0,relallvisible=1 WHERE oid='private.brand_reach_pending'::regclass;
DELETE FROM public.brand_reach_dirty_queue;
INSERT INTO private.brand_reach_pending(subject,key) SELECT 'email',CASE i WHEN 2500 THEN 'Y20-4943x@example.test ' ELSE 'junk'||i||'-4943x@example.test' END FROM generate_series(1,2500) i ORDER BY i;
DO $x16$ DECLARE v_first integer; v_rest integer; v_left text;
BEGIN
  v_first:=private.issue_4943_b6_resolve_reach_pending(1000,interval '0');
  SELECT count(*)||' from '||min(NULLIF(regexp_replace(key,'^junk(\d+)-.*$','\1'),key)::integer) INTO v_left FROM private.brand_reach_pending;
  IF v_first<>1000 OR v_left IS DISTINCT FROM '1500 from 1001' THEN RAISE EXCEPTION 'X16 FAIL: with no time left a run took % and left [%] (want 1000, oldest first)',v_first,v_left; END IF;
  IF EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue) THEN RAISE EXCEPTION 'X16 FAIL: addresses of nobody marked a brand'; END IF;
  v_rest:=private.issue_4943_b6_resolve_reach_pending(1000,interval '1 minute');
  IF v_rest<>1500 OR EXISTS(SELECT 1 FROM private.brand_reach_pending) THEN RAISE EXCEPTION 'X16 FAIL: with time left a run took % of 1500',v_rest; END IF;
  IF (SELECT string_agg(right(brand_id::text,1)||'/'||scope,',') FROM public.brand_reach_dirty_queue) IS DISTINCT FROM '3/extended' THEN RAISE EXCEPTION 'X16 FAIL: the last row of the backlog did not mark its brand'; END IF;
  RAISE WARNING 'PASS X16';
END $x16$;
DELETE FROM public.brand_reach_dirty_queue;

-- CASE X19: chunks of two in one run. The first has an account and an event, the second
-- nobody, the third one guest of brand 3. The brands found are kept in variables, so a
-- chunk that looks nothing up must not mark the brands of the chunk before it again.
-- Then the same with a key that is no uuid in the first chunk: every live brand once,
-- and the guest in the third chunk still marks brand 3.
CREATE FUNCTION pg_temp.y_chunks(p_first text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_n integer;
BEGIN
  DELETE FROM private.brand_reach_pending; DELETE FROM public.brand_reach_dirty_queue;
  INSERT INTO private.brand_reach_pending(subject,key) SELECT r.subject,r.key FROM (VALUES(1,'account',p_first),(2,'event',pg_temp.y_id('2000',2)::text),
    (3,'email','junk3-4943x@example.test'),(4,'phone','+15555550999'),(5,'email','y21-4943x@example.test'),(6,'email','junk6-4943x@example.test'),(7,'email','junk7-4943x@example.test')) r(n,subject,key) ORDER BY r.n;
  v_n:=private.issue_4943_b6_resolve_reach_pending(2,interval '1 minute');
  IF v_n<>7 OR EXISTS(SELECT 1 FROM private.brand_reach_pending) THEN RAISE EXCEPTION 'X19 FAIL: a run took % of 7 rows',v_n; END IF;
  RETURN (SELECT string_agg(q.scope||' '||q.brands||'/'||q.marks,', ' ORDER BY q.scope) FROM (SELECT scope,count(DISTINCT brand_id) AS brands,count(*) AS marks FROM public.brand_reach_dirty_queue GROUP BY scope) q);
END $f$;
DO $x19$ DECLARE v_account integer; v_event integer; v_live integer; v_want text; v text;
BEGIN
  SELECT count(DISTINCT b) INTO v_account FROM unnest(public.issue_1777_impacted_brands(ARRAY[pg_temp.y_u(1)],NULL,NULL)) b;
  -- The event's brands, without brand 3: the guest of the third chunk marks that one.
  SELECT count(DISTINCT b) INTO v_event FROM unnest(public.issue_1777_impacted_brands(NULL,NULL,ARRAY[pg_temp.y_id('2000',2)])) b WHERE b<>pg_temp.y_b(3);
  SELECT count(*) INTO v_live FROM public.brands WHERE deleted_at IS NULL;
  IF v_account=0 OR v_event=0 THEN RAISE EXCEPTION 'X19 setup: the account or the event touches no brand'; END IF;
  v_want:=format('both %1$s/%1$s, extended %2$s/%2$s',v_account,v_event+1);
  v:=pg_temp.y_chunks(pg_temp.y_u(1)::text);
  IF v IS DISTINCT FROM v_want THEN RAISE EXCEPTION 'X19 FAIL: four chunks marked [%] brands/marks (want [%])',v,v_want; END IF;
  v_want:=format('both %1$s/%1$s, extended 1/1',v_live);
  v:=pg_temp.y_chunks('no-uuid');
  IF v IS DISTINCT FROM v_want THEN RAISE EXCEPTION 'X19 FAIL: after a bad first chunk [%] brands/marks (want [%])',v,v_want; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue WHERE brand_id=pg_temp.y_b(3) AND scope='extended') THEN RAISE EXCEPTION 'X19 FAIL: a bad first chunk hid the guest of brand 3'; END IF;
  RAISE WARNING 'PASS X19';
END $x19$;
DELETE FROM public.brand_reach_dirty_queue;

-- CASE X11: every kind of failure inside the mark, in the role the sign-in service
-- uses. The write stays and the circuit opens; with the circuit refused as well,
-- the write still stays.
CREATE FUNCTION pg_temp.y_break(p_code text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE format($d$CREATE FUNCTION private.x11_break() RETURNS trigger LANGUAGE plpgsql AS $b$ BEGIN RAISE EXCEPTION 'x11' USING ERRCODE=%L; END $b$ $d$,p_code);
  CREATE TRIGGER x11_break BEFORE INSERT ON private.brand_reach_pending FOR EACH STATEMENT EXECUTE FUNCTION private.x11_break();
END;
$f$;
DO $x11$
DECLARE v_kind text; v_part text; v_n integer:=0; v_writes text[][]:=ARRAY[
  ['code sign-in','supabase_auth_admin',$q$INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES(pg_temp.y_id('3903',1),pg_temp.y_u(13),clock_timestamp(),now()); INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) VALUES(pg_temp.y_id('3903',1),now(),now(),'otp',pg_temp.y_id('3904',1))$q$,$q$SELECT count(*)=1 FROM auth.mfa_amr_claims WHERE id=pg_temp.y_id('3904',1)$q$],
  ['sign-out','supabase_auth_admin',$q$DELETE FROM auth.sessions WHERE id=pg_temp.y_id('3903',1)$q$,$q$SELECT count(*)=0 FROM auth.sessions WHERE id=pg_temp.y_id('3903',1)$q$],
  ['ban','supabase_auth_admin',$q$UPDATE auth.users SET banned_until=now()+interval '5 days' WHERE id=pg_temp.y_u(2)$q$,$q$SELECT banned_until IS NOT NULL FROM auth.users WHERE id=pg_temp.y_u(2)$q$],
  ['provider identity','supabase_auth_admin',$q$INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) VALUES('x11',pg_temp.y_u(3),'google','{"email":"y13-4943x@example.test","email_verified":true}',now(),now())$q$,$q$SELECT count(*)=1 FROM auth.identities WHERE provider_id='x11'$q$],
  ['order contact','postgres',$q$UPDATE public.orders SET buyer_email='x11@example.test' WHERE id=pg_temp.y_id('3100',18)$q$,$q$SELECT buyer_email='x11@example.test' FROM public.orders WHERE id=pg_temp.y_id('3100',18)$q$],
  ['contact proof','postgres',$q$UPDATE public.account_claim_contacts SET last_proved_at=now()-interval '3 months' WHERE user_id=pg_temp.y_u(17)$q$,$q$SELECT last_proved_at<now()-interval '2 months' FROM public.account_claim_contacts WHERE user_id=pg_temp.y_u(17)$q$]];
  i integer; v_ok boolean; v_open boolean;
BEGIN
  UPDATE auth.users SET deleted_at=NULL,email='y13-4943x@example.test' WHERE id=pg_temp.y_u(13);
  FOREACH v_kind IN ARRAY ARRAY['P0001','57014','55P03','40P01','42501','42P01','53200','54001','22P02','40001','circuit refused'] LOOP
    BEGIN
      UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL;
      IF v_kind='circuit refused' THEN
        PERFORM pg_temp.y_break('P0001'); ALTER TABLE public.brand_reach_control ADD CONSTRAINT x11_never_open CHECK(NOT circuit_open);
      ELSE PERFORM pg_temp.y_break(v_kind); END IF;
      FOR i IN 1..array_length(v_writes,1) LOOP
        UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL;
        EXECUTE format('SET LOCAL ROLE %I',v_writes[i][2]); EXECUTE v_writes[i][3]; RESET ROLE;
        EXECUTE v_writes[i][4] INTO v_ok; SELECT circuit_open INTO v_open FROM public.brand_reach_control WHERE singleton;
        IF v_ok IS NOT TRUE THEN RAISE EXCEPTION 'X11 FAIL (%): the write was lost: %',v_kind,v_writes[i][1]; END IF;
        IF v_open IS DISTINCT FROM (v_kind<>'circuit refused') THEN RAISE EXCEPTION 'X11 FAIL (%): circuit open = % after %',v_kind,v_open,v_writes[i][1]; END IF;
        v_n:=v_n+1;
      END LOOP;
      RAISE EXCEPTION 'undo' USING ERRCODE='ZX011';
    EXCEPTION WHEN SQLSTATE 'ZX011' THEN NULL;
    END;
  END LOOP;
  IF v_n<>66 THEN RAISE EXCEPTION 'X11 setup: % of 66 writes ran',v_n; END IF;
  RAISE WARNING 'PASS X11';
END $x11$;
-- CASE X17: neither the row nor the circuit could be written, so nothing reported the
-- ban. No run repairs it early, no run serves the old count, the backstop does repair it.
SAVEPOINT x17;
UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL;
INSERT INTO public.brand_reach_dirty_queue(brand_id,scope) SELECT pg_temp.y_b(i),'both' FROM generate_series(1,3) i;
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.y_settled('X17 start');
SELECT pg_temp.y_break('P0001');
ALTER TABLE public.brand_reach_control ADD CONSTRAINT x17_never_open CHECK(NOT circuit_open);
SET LOCAL ROLE supabase_auth_admin;
UPDATE auth.users SET banned_until=now()+interval '100 years' WHERE id=pg_temp.y_u(1);
RESET ROLE;
SELECT public.issue_1777_refresh_brand_reach_batch(80);
DO $x17$ DECLARE r record;
BEGIN
  IF EXISTS(SELECT 1 FROM private.brand_reach_pending) THEN RAISE EXCEPTION 'X17 setup: the mark was written'; END IF;
  FOR r IN SELECT x.* FROM (VALUES('follower'),('extended')) s(scope) CROSS JOIN LATERAL public.issue_1777_brand_reach_scope_status(pg_temp.y_b(1),s.scope) x LOOP
    IF r.scope_state<>'unavailable' OR r.safe_reason<>'refresh_pending' OR r.member_count IS NOT NULL THEN RAISE EXCEPTION 'X17 FAIL: a lost mark is answered %/%/%',r.scope_state,r.safe_reason,r.member_count; END IF;
  END LOOP;
END $x17$;
UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=followers_refreshed_at-interval '26 hours',followers_expires_at=followers_expires_at-interval '26 hours',extended_refreshed_at=extended_refreshed_at-interval '26 hours',extended_expires_at=extended_expires_at-interval '26 hours';
SELECT public.issue_1777_refresh_brand_reach_batch(80);
SELECT pg_temp.y_settled('X17 after the backstop');
DO $x17p$ BEGIN RAISE WARNING 'PASS X17'; END $x17p$;
ROLLBACK TO SAVEPOINT x17;
-- An opened circuit is not served, and the batch closes it after refreshing everyone.
UPDATE public.brand_reach_control SET circuit_open=true,opened_at=statement_timestamp(),safe_reason_code='authority_unavailable';

-- CASE X12: nobody but the owner can reach the new functions or the queue.
DO $x12$ DECLARE r record; v_role text;
BEGIN
  FOR r IN SELECT p.oid,p.oid::regprocedure AS fn,p.prosecdef,p.proconfig,p.proname,pg_get_userbyid(p.proowner) AS owner FROM pg_proc p WHERE p.proname IN
    ('issue_4943_b6_reach_next_flip','issue_4943_b6_open_reach_circuit','issue_4943_b6_resolve_reach_pending','issue_4943_b6_reach_input_change','issue_4943_b6_reach_auth_change','issue_4943_b6_install_auth_reach_triggers') LOOP
    IF r.owner<>'postgres' OR NOT (array_to_string(r.proconfig,',') LIKE '%search\_path=%') THEN RAISE EXCEPTION 'X12 FAIL: owner or search_path of %',r.fn; END IF;
    FOREACH v_role IN ARRAY ARRAY['anon','authenticated','supabase_auth_admin'] LOOP
      IF has_function_privilege(v_role,r.oid,'EXECUTE') THEN RAISE EXCEPTION 'X12 FAIL: % may call %',v_role,r.fn; END IF;
    END LOOP;
  END LOOP;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','supabase_auth_admin'] LOOP
    IF has_table_privilege(v_role,'public.brand_reach_dirty_queue','INSERT,UPDATE,DELETE') OR has_table_privilege(v_role,'public.brand_reach_control','INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'X12 FAIL: % may write the queue or the circuit',v_role; END IF;
  END LOOP;
  -- The pending table holds addresses and numbers: nobody but its owner, service_role
  -- included, reads or writes it, or calls what works on it.
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role','supabase_auth_admin'] LOOP
    IF has_table_privilege(v_role,'private.brand_reach_pending','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN RAISE EXCEPTION 'X12 FAIL: % may use the pending table',v_role; END IF;
    FOR r IN SELECT p.oid::regprocedure AS fn,p.oid FROM pg_proc p WHERE p.pronamespace='private'::regnamespace AND p.proname LIKE 'issue\_4943\_b6\_%' LOOP
      IF has_function_privilege(v_role,r.oid,'EXECUTE') THEN RAISE EXCEPTION 'X12 FAIL: % may call %',v_role,r.fn; END IF;
    END LOOP;
    IF v_role<>'service_role' AND has_function_privilege(v_role,'public.issue_4943_drain_brand_reach_queue(integer)','EXECUTE') THEN RAISE EXCEPTION 'X12 FAIL: % may run the drain',v_role; END IF;
  END LOOP;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='private.brand_reach_pending'::regclass) THEN RAISE EXCEPTION 'X12 FAIL: row security is off on the pending table'; END IF;
  RAISE WARNING 'PASS X12';
END $x12$;
ROLLBACK;

-- ═══ Third round: two sessions at once, so these rows are committed and removed ═══
--   X13  two devices sign out at the same moment: each delete sees the other's
--        session, yet the address is no longer proved afterwards, so the brand
--        must be marked by at least one of them
--   X14  a code sign-in while another session holds a table the mark reads: the
--        sign-in must come back well inside the sign-in service's 10 second
--        request limit, or that service cancels it and the person is not signed in
--   X18  while another run holds the writer lock the resolver returns at once, takes
--        nothing, and the rows are there for the next run
-- The results are collected first and raised after the clean-up.
CREATE EXTENSION IF NOT EXISTS dblink;
CREATE TEMP TABLE t_z(had_tables boolean,had_columns text[],race text,lock_wait text,busy text);
INSERT INTO t_z(had_tables,had_columns) SELECT to_regclass('auth.identities') IS NOT NULL,array(SELECT attname::text FROM pg_attribute WHERE attrelid='auth.users'::regclass AND NOT attisdropped);
BEGIN;
SET LOCAL client_min_messages=warning;
SELECT had_tables FROM t_z \gset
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
SET LOCAL ROLE postgres;
SELECT private.issue_4943_b6_install_auth_reach_triggers();
RESET ROLE;
\endif
SET LOCAL session_replication_role=replica;
INSERT INTO auth.users(id,email) VALUES('49430b6d-0000-4000-8000-000000000801','z1-4943x@example.test');
INSERT INTO auth.identities(provider_id,user_id,provider,identity_data,created_at,updated_at) VALUES('z1','49430b6d-0000-4000-8000-000000000801','email','{"email":"z1-4943x@example.test"}',now()-interval '1 day',now()-interval '1 day');
INSERT INTO auth.sessions(id,user_id,created_at,updated_at) SELECT ('49430b6d-3900-4000-8000-00000000080'||i)::uuid,'49430b6d-0000-4000-8000-000000000801',now(),now() FROM generate_series(1,2) i;
INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) SELECT ('49430b6d-3900-4000-8000-00000000080'||i)::uuid,now(),now(),'otp',gen_random_uuid() FROM generate_series(1,2) i;
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES('49430b6d-1000-4000-8000-000000000801','49430b6d-0000-4000-8000-000000000801','B6Z','issue-4943-b6z','USD',now(),now());
INSERT INTO public.events(id,brand_id,title,slug,status,event_type) VALUES('49430b6d-2000-4000-8000-000000000801','49430b6d-1000-4000-8000-000000000801','Z','b6z-e','ended','event');
INSERT INTO public.event_rsvps(event_id,guest_name,guest_email,guest_phone,rsvp_status,approval_status) VALUES('49430b6d-2000-4000-8000-000000000801','Z','z1-4943x@example.test','+15555550881','going','approved');
COMMIT;
DO $x13$
DECLARE v_conn text:=format('dbname=%L user=%L host=127.0.0.1 port=%L',current_database(),current_user,current_setting('port')); i integer:=0;
BEGIN
  IF NOT public.account_owns_contact('49430b6d-0000-4000-8000-000000000801','z1-4943x@example.test',NULL) THEN UPDATE t_z SET race='setup: the address is not proved'; RETURN; END IF;
  PERFORM dblink_connect('x13_a',v_conn); PERFORM dblink_connect('x13_b',v_conn);
  PERFORM dblink_exec('x13_a','SET ROLE supabase_auth_admin'); PERFORM dblink_exec('x13_b','SET ROLE supabase_auth_admin');
  PERFORM dblink_exec('x13_a','BEGIN'); PERFORM dblink_exec('x13_b','BEGIN');
  PERFORM dblink_exec('x13_a',$q$DELETE FROM auth.sessions WHERE id='49430b6d-3900-4000-8000-000000000801'$q$);
  -- Sent, not waited for: a fix may make the second one queue behind the first.
  PERFORM dblink_send_query('x13_b',$q$DELETE FROM auth.sessions WHERE id='49430b6d-3900-4000-8000-000000000802'$q$);
  WHILE dblink_is_busy('x13_b')=1 AND i<10 LOOP PERFORM pg_sleep(0.1); i:=i+1; END LOOP;
  PERFORM dblink_exec('x13_a','COMMIT');
  PERFORM * FROM dblink_get_result('x13_b') AS t(r text); PERFORM * FROM dblink_get_result('x13_b') AS t(r text);
  PERFORM dblink_exec('x13_b','COMMIT');
  PERFORM dblink_disconnect('x13_a'); PERFORM dblink_disconnect('x13_b');
END $x13$;
SELECT private.issue_4943_b6_resolve_reach_pending();
UPDATE t_z SET race=CASE
  WHEN race IS NOT NULL THEN race
  WHEN public.account_owns_contact('49430b6d-0000-4000-8000-000000000801','z1-4943x@example.test',NULL) THEN 'setup: the address is still proved'
  WHEN EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue WHERE brand_id='49430b6d-1000-4000-8000-000000000801') OR EXISTS(SELECT 1 FROM public.brand_reach_control WHERE circuit_open) THEN 'ok'
  ELSE 'two sign-outs at once ended the proof and neither marked the brand: its count is missing until the daily backstop' END;
DO $x14$
DECLARE v_conn text:=format('dbname=%L user=%L host=127.0.0.1 port=%L',current_database(),current_user,current_setting('port')); i integer:=0; v text;
BEGIN
  PERFORM dblink_connect('x14_a',v_conn); PERFORM dblink_connect('x14_b',v_conn);
  PERFORM dblink_exec('x14_b','SET ROLE supabase_auth_admin');
  PERFORM dblink_exec('x14_a','BEGIN'); PERFORM dblink_exec('x14_a','LOCK TABLE public.guest_comp_entries IN ACCESS EXCLUSIVE MODE');
  PERFORM dblink_exec('x14_b',$q$INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES('49430b6d-3900-4000-8000-000000000803','49430b6d-0000-4000-8000-000000000801',now(),now())$q$);
  PERFORM dblink_send_query('x14_b',$q$INSERT INTO auth.mfa_amr_claims(session_id,created_at,updated_at,authentication_method,id) VALUES('49430b6d-3900-4000-8000-000000000803',now(),now(),'otp',gen_random_uuid())$q$);
  WHILE dblink_is_busy('x14_b')=1 AND i<50 LOOP PERFORM pg_sleep(0.1); i:=i+1; END LOOP;
  IF dblink_is_busy('x14_b')=1 THEN
    PERFORM dblink_cancel_query('x14_b'); v:='a code sign-in waited more than 5 seconds for a table the reach mark reads';
  END IF;
  PERFORM dblink_exec('x14_a','ROLLBACK');
  PERFORM dblink_disconnect('x14_a'); PERFORM dblink_disconnect('x14_b');
  UPDATE t_z SET lock_wait=COALESCE(v,'ok');
END $x14$;
DO $x18$
DECLARE v_conn text:=format('dbname=%L user=%L host=127.0.0.1 port=%L',current_database(),current_user,current_setting('port')); i integer:=0; v_n integer; v text;
BEGIN
  -- Pending: at least the code sign-in of X14.
  v_n:=(SELECT count(*) FROM private.brand_reach_pending);
  PERFORM dblink_connect('x18_a',v_conn); PERFORM dblink_connect('x18_b',v_conn);
  PERFORM * FROM dblink('x18_a',$q$SELECT 1 FROM pg_advisory_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0))$q$) t(x integer);
  PERFORM dblink_send_query('x18_b','SELECT private.issue_4943_b6_resolve_reach_pending()');
  WHILE dblink_is_busy('x18_b')=1 AND i<30 LOOP PERFORM pg_sleep(0.1); i:=i+1; END LOOP;
  IF v_n=0 THEN v:='setup: nothing is pending';
  ELSIF dblink_is_busy('x18_b')=1 THEN PERFORM dblink_cancel_query('x18_b'); v:='the resolver waits for another run';
  ELSIF (SELECT n FROM dblink_get_result('x18_b') AS t(n integer))<>0 OR (SELECT count(*) FROM private.brand_reach_pending)<>v_n THEN v:='the resolver took rows while another run was working'; END IF;
  PERFORM dblink_disconnect('x18_b'); PERFORM dblink_disconnect('x18_a');
  UPDATE t_z SET busy=COALESCE(v,'ok');
END $x18$;
UPDATE t_z SET lock_wait='the sign-in was lost' WHERE lock_wait='ok' AND NOT EXISTS(SELECT 1 FROM auth.mfa_amr_claims WHERE session_id='49430b6d-3900-4000-8000-000000000803');
BEGIN;
SET LOCAL client_min_messages=warning;
SET LOCAL session_replication_role=replica;
DELETE FROM auth.mfa_amr_claims WHERE session_id::text LIKE '49430b6d-3900-4000-8000-00000000080_';
DELETE FROM auth.sessions WHERE user_id='49430b6d-0000-4000-8000-000000000801';
DELETE FROM auth.identities WHERE user_id='49430b6d-0000-4000-8000-000000000801';
DELETE FROM auth.users WHERE id='49430b6d-0000-4000-8000-000000000801';
DELETE FROM public.event_rsvps WHERE event_id='49430b6d-2000-4000-8000-000000000801';
DELETE FROM public.events WHERE id='49430b6d-2000-4000-8000-000000000801';
DELETE FROM public.brand_reach_dirty_queue WHERE brand_id='49430b6d-1000-4000-8000-000000000801';
DELETE FROM private.brand_reach_pending WHERE key LIKE '49430b6d-3900-4000-8000-00000000080_';
DELETE FROM public.brands WHERE id='49430b6d-1000-4000-8000-000000000801';
UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL WHERE circuit_open;
SET LOCAL session_replication_role=origin;
\if :had_tables
\else
DROP TABLE auth.mfa_amr_claims,auth.sessions,auth.identities;
DROP TRIGGER issue_4943_b6_users_source ON auth.users;
SELECT format('ALTER TABLE auth.users DROP COLUMN %I',c) FROM t_z,unnest(ARRAY['phone','banned_until','deleted_at']) c WHERE c<>ALL(had_columns)
\gexec
\endif
COMMIT;
DO $x1314$ DECLARE r record;
BEGIN
  SELECT * INTO r FROM t_z;
  IF r.race='ok' THEN RAISE WARNING 'PASS X13'; ELSE RAISE WARNING 'X13 FAIL: %',r.race; END IF;
  IF r.lock_wait='ok' THEN RAISE WARNING 'PASS X14'; ELSE RAISE WARNING 'X14 FAIL: %',r.lock_wait; END IF;
  IF r.busy='ok' THEN RAISE WARNING 'PASS X18'; ELSE RAISE WARNING 'X18 FAIL: %',r.busy; END IF;
  IF r.race<>'ok' OR r.lock_wait<>'ok' OR r.busy IS DISTINCT FROM 'ok' THEN RAISE EXCEPTION 'issue_4943_b6 X13/X14/X18 FAIL: % | % | %',r.race,r.lock_wait,r.busy; END IF;
END $x1314$;
