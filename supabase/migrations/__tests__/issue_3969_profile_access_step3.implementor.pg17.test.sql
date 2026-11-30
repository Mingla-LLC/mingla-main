-- MINGLA-INVARIANT: I-3969-PROFILE-PUBLIC-COLUMN-GRANT | issue #3969 | The authenticated role reads public.profiles directly only through the public column list (PUBLIC_PROFILE_COLUMNS); the own full row comes from get_my_profile and scoped reads; a client role cannot create a profile row carrying a phone.
\set ON_ERROR_STOP on

-- Issue #3969 Step 3 — profile access, server step 3 (implementor suite).
--
-- Part A (one transaction, rolled back), on the replayed chain:
--   T-01  privileges: authenticated has no table-level SELECT or MAINTAIN,
--         column SELECT on exactly the 18 public columns, INSERT / UPDATE
--         unchanged; anon has nothing; service_role keeps everything.
--   T-02  as a signed-in caller, any private column of another person AND of
--         the caller's own row is refused (42501), so is `select *` and a
--         filter on a private column.
--   T-03  the 18 public columns of another visible person are readable; a
--         person who blocked the caller stays invisible.
--   T-04  get_my_profile returns the caller's full row.
--   T-05  issue_3969_friend_profile is unchanged: bio and country for anyone
--         visible, location only for self and accepted friends.
--   T-06  own-row edits (bio, location, timezone, onboarding_step,
--         coach_mark_step, visibility_mode) still apply.
--   T-07  phone, email and account-control fields are still refused.
--   T-08  a client INSERT carrying a phone is refused; without one it works;
--         the service role may insert with a phone; an active admin may still
--         change a phone (Step 1 behaviour).
--   T-09  the friends policy on preferences (reads profiles.visibility_mode)
--         still returns the friend's row.
--   T-10  the service role reads private columns.
--
-- Part B (autocommit; restores what it changes), the migration file itself:
--   T-11  the rollback block restores table-level SELECT and the UPDATE-only
--         phone trigger.
--   T-12  the version floor refuses the file when the policies are at 1.3.0,
--         when one row is not enforced, when a row is missing, and when the
--         seeded rows meet existing accounts; the file applies when all four
--         rows enforce 1.3.1 or later (1.10.0 compares as a number).
--
-- FAILS-ON-REVERT (replay the chain without 20281216003969): T-01 fails on the
-- table-level SELECT check, T-02 on its first read (it succeeds), T-08 on the
-- phone INSERT (it succeeds), T-12 (the file under test is missing).

BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.t3969s3_as(p_role text, p_user uuid)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claim.role', p_role, true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN json_build_object('role', p_role)::text
         ELSE json_build_object('sub', p_user, 'role', p_role)::text END, true);
END $fn$;

CREATE TEMP TABLE t3969s3_ids (tag text PRIMARY KEY, id uuid NOT NULL, email text NOT NULL);
GRANT SELECT ON t3969s3_ids TO anon, authenticated, service_role;

-- Fixture: owner, friend, stranger, blocker (blocked the owner), admin,
-- newcomer and newcomer2 (signed up, no profile row yet).
DO $fixture$
DECLARE
  v_tag text;
  v_id uuid;
  v_email text;
  v_n integer := 0;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['owner', 'friend', 'stranger', 'blocker', 'admin', 'newcomer', 'newcomer2'] LOOP
    v_n := v_n + 1;
    v_id := gen_random_uuid();
    v_email := 't3969s3-' || v_tag || '-' || v_id || '@example.test';
    INSERT INTO auth.users(id, email) VALUES (v_id, v_email);
    INSERT INTO t3969s3_ids VALUES (v_tag, v_id, v_email);
  END LOOP;

  DELETE FROM public.profiles WHERE id IN (SELECT id FROM t3969s3_ids WHERE tag LIKE 'newcomer%');
  INSERT INTO public.profiles(id, email)
    SELECT id, email FROM t3969s3_ids WHERE tag NOT LIKE 'newcomer%'
    ON CONFLICT (id) DO NOTHING;

  UPDATE public.profiles p
     SET username = 't3969s3_' || i.tag || '_' || left(i.id::text, 8),
         first_name = initcap(i.tag), last_name = 'Fixture', bio = 'bio ' || i.tag,
         country = 'NG', birthday = DATE '1990-05-17', gender = 'woman',
         location = 'Lagos ' || i.tag, timezone = 'Africa/Lagos',
         phone = '+1555' || lpad((abs(hashtext(i.id::text)) % 10000000)::text, 7, '0'),
         visibility_mode = 'friends', account_type = NULL, active = true
    FROM t3969s3_ids i
   WHERE p.id = i.id;

  INSERT INTO public.admin_users(email, role, status)
    SELECT email, 'admin', 'active' FROM t3969s3_ids WHERE tag = 'admin';
  INSERT INTO public.friends(user_id, friend_user_id, status)
    SELECT o.id, f.id, 'accepted' FROM t3969s3_ids o, t3969s3_ids f
     WHERE o.tag = 'owner' AND f.tag = 'friend';
  INSERT INTO public.blocked_users(blocker_id, blocked_id)
    SELECT b.id, o.id FROM t3969s3_ids b, t3969s3_ids o
     WHERE b.tag = 'blocker' AND o.tag = 'owner';
  INSERT INTO public.preferences(profile_id)
    SELECT id FROM t3969s3_ids WHERE tag = 'friend'
    ON CONFLICT DO NOTHING;
END
$fixture$;

-- ── T-01 privileges ────────────────────────────────────────────────────────
DO $t01$
DECLARE
  v_priv text;
  v_cols text;
BEGIN
  IF has_table_privilege('authenticated', 'public.profiles', 'SELECT') THEN
    RAISE EXCEPTION 'T-01: authenticated still holds table-level SELECT on profiles';
  END IF;
  IF has_table_privilege('authenticated', 'public.profiles', 'MAINTAIN') THEN
    RAISE EXCEPTION 'T-01: authenticated still holds MAINTAIN on profiles';
  END IF;
  FOREACH v_priv IN ARRAY ARRAY['INSERT', 'UPDATE'] LOOP
    IF NOT has_table_privilege('authenticated', 'public.profiles', v_priv) THEN
      RAISE EXCEPTION 'T-01: authenticated lost % on profiles', v_priv;
    END IF;
  END LOOP;

  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO v_cols
    FROM pg_attribute a
   WHERE a.attrelid = 'public.profiles'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('authenticated', 'public.profiles', a.attname, 'SELECT');
  IF v_cols IS DISTINCT FROM
     'active,avatar_url,bio,country,created_at,display_name,first_name,id,last_name,photos,'
     'share_budget,share_categories,share_date_time,share_location,show_activity,updated_at,'
     'username,visibility_mode' THEN
    RAISE EXCEPTION 'T-01: readable profile columns are %', v_cols;
  END IF;

  IF has_any_column_privilege('anon', 'public.profiles', 'SELECT')
     OR has_any_column_privilege('anon', 'public.profiles', 'INSERT')
     OR has_any_column_privilege('anon', 'public.profiles', 'UPDATE') THEN
    RAISE EXCEPTION 'T-01: anon holds a privilege on profiles';
  END IF;
  FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
    IF NOT has_table_privilege('service_role', 'public.profiles', v_priv) THEN
      RAISE EXCEPTION 'T-01: service_role lost % on profiles', v_priv;
    END IF;
  END LOOP;
  IF (SELECT tgtype FROM pg_trigger
       WHERE tgrelid = 'public.profiles'::regclass
         AND tgname = 'issue_3969_profiles_phone_server_only') <> 23 THEN
    RAISE EXCEPTION 'T-01: the phone guard is not BEFORE INSERT OR UPDATE ... FOR EACH ROW';
  END IF;
END
$t01$;

-- ── T-02 / T-03 direct reads as a signed-in caller ─────────────────────────
SELECT pg_temp.t3969s3_as('authenticated', (SELECT id FROM t3969s3_ids WHERE tag = 'owner'));
SET LOCAL ROLE authenticated;
DO $t02$
DECLARE
  v_owner uuid := (SELECT id FROM t3969s3_ids WHERE tag = 'owner');
  v_stranger uuid := (SELECT id FROM t3969s3_ids WHERE tag = 'stranger');
  v_target uuid;
  v_col text;
  v_sql text;
  v_n bigint;
  r record;
BEGIN
  FOREACH v_target IN ARRAY ARRAY[v_stranger, v_owner] LOOP
    FOREACH v_col IN ARRAY ARRAY['email', 'phone', 'birthday', 'gender', 'location', 'preferences',
                                 'referral_code', 'timezone', 'account_type', 'is_beta_tester',
                                 'coach_mark_step', 'preferred_language', 'explorer_deleted_at'] LOOP
      BEGIN
        EXECUTE format('SELECT count(%I) FROM public.profiles WHERE id = $1', v_col) INTO v_n USING v_target;
        RAISE EXCEPTION 'T-02: read profiles.% of %', v_col,
          CASE WHEN v_target = v_owner THEN 'self' ELSE 'another person' END;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END LOOP;
  END LOOP;

  FOREACH v_sql IN ARRAY ARRAY[
    'SELECT count(*) FROM (SELECT p.* FROM public.profiles p WHERE p.id = $1) s',
    'SELECT count(*) FROM (SELECT to_jsonb(p) FROM public.profiles p WHERE p.id = $1) s',
    'SELECT count(*) FROM public.profiles WHERE id = $1 AND email IS NOT NULL',
    'SELECT count(*) FROM (SELECT id FROM public.profiles WHERE id = $1 ORDER BY timezone) s'
  ] LOOP
    BEGIN
      EXECUTE v_sql INTO v_n USING v_stranger;
      RAISE EXCEPTION 'T-02: allowed: %', v_sql;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  -- T-03: the public columns of a visible person.
  SELECT id, display_name, username, first_name, last_name, avatar_url, bio, photos, country,
         visibility_mode, show_activity, share_location, share_budget, share_categories,
         share_date_time, active, created_at, updated_at
    INTO r
    FROM public.profiles WHERE id = v_stranger;
  IF r.id IS DISTINCT FROM v_stranger OR r.bio IS DISTINCT FROM 'bio stranger' OR r.country IS DISTINCT FROM 'NG' THEN
    RAISE EXCEPTION 'T-03: public columns of a visible person not readable (%)', row_to_json(r);
  END IF;
  SELECT count(*) INTO v_n FROM public.profiles
   WHERE id IN (SELECT id FROM t3969s3_ids WHERE tag IN ('friend', 'stranger', 'admin', 'owner'));
  IF v_n <> 4 THEN
    RAISE EXCEPTION 'T-03: expected 4 visible rows, saw %', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM public.profiles WHERE id = (SELECT id FROM t3969s3_ids WHERE tag = 'blocker');
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'T-03: a person who blocked the caller is visible';
  END IF;
END
$t02$;

-- ── T-04 get_my_profile ────────────────────────────────────────────────────
DO $t04$
DECLARE
  r public.profiles%ROWTYPE;
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n FROM public.get_my_profile();
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'T-04: get_my_profile returned % rows', v_n;
  END IF;
  SELECT * INTO r FROM public.get_my_profile();
  IF r.id IS DISTINCT FROM (SELECT id FROM t3969s3_ids WHERE tag = 'owner')
     OR r.email IS DISTINCT FROM (SELECT email FROM t3969s3_ids WHERE tag = 'owner')
     OR r.phone IS NULL OR r.birthday IS DISTINCT FROM DATE '1990-05-17'
     OR r.location IS DISTINCT FROM 'Lagos owner' OR r.timezone IS DISTINCT FROM 'Africa/Lagos'
     OR r.referral_code IS NULL THEN
    RAISE EXCEPTION 'T-04: get_my_profile did not return the full own row';
  END IF;
END
$t04$;

-- ── T-05 friend profile read unchanged ─────────────────────────────────────
DO $t05$
DECLARE
  r record;
BEGIN
  SELECT * INTO r FROM public.issue_3969_friend_profile((SELECT id FROM t3969s3_ids WHERE tag = 'stranger'));
  IF r.id IS NULL OR r.bio IS DISTINCT FROM 'bio stranger' OR r.country IS DISTINCT FROM 'NG'
     OR r.location IS NOT NULL THEN
    RAISE EXCEPTION 'T-05: non-friend sheet changed (%)', row_to_json(r);
  END IF;
  SELECT * INTO r FROM public.issue_3969_friend_profile((SELECT id FROM t3969s3_ids WHERE tag = 'friend'));
  IF r.location IS DISTINCT FROM 'Lagos friend' OR r.bio IS DISTINCT FROM 'bio friend' THEN
    RAISE EXCEPTION 'T-05: friend sheet changed (%)', row_to_json(r);
  END IF;
  SELECT * INTO r FROM public.issue_3969_friend_profile((SELECT id FROM t3969s3_ids WHERE tag = 'blocker'));
  IF r.id IS NOT NULL THEN
    RAISE EXCEPTION 'T-05: blocker visible through the friend sheet';
  END IF;
END
$t05$;

-- ── T-06 / T-07 own-row writes ─────────────────────────────────────────────
DO $t06$
DECLARE
  v_owner uuid := (SELECT id FROM t3969s3_ids WHERE tag = 'owner');
  v_stmt text;
  v_n integer;
BEGIN
  FOREACH v_stmt IN ARRAY ARRAY[
    'UPDATE public.profiles SET bio = ''t3969s3 bio'' WHERE id = $1',
    'UPDATE public.profiles SET location = ''t3969s3 Abuja'' WHERE id = $1',
    'UPDATE public.profiles SET timezone = ''Europe/London'' WHERE id = $1',
    'UPDATE public.profiles SET onboarding_step = 4 WHERE id = $1',
    'UPDATE public.profiles SET coach_mark_step = 3 WHERE id = $1',
    'UPDATE public.profiles SET visibility_mode = ''public'' WHERE id = $1',
    'UPDATE public.profiles SET has_completed_onboarding = true, gender = ''man'', birthday = DATE ''1991-01-01'', preferred_language = ''en'' WHERE id = $1',
    'UPDATE public.profiles SET first_name = ''T3969'', updated_at = now() WHERE id = $1 AND first_name IS NOT NULL'
  ] LOOP
    EXECUTE v_stmt USING v_owner;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'T-06: own edit changed % rows: %', v_n, v_stmt;
    END IF;
  END LOOP;

  FOREACH v_stmt IN ARRAY ARRAY[
    'UPDATE public.profiles SET phone = ''+15550001111'' WHERE id = $1',
    'UPDATE public.profiles SET email = ''t3969s3-elsewhere@example.test'' WHERE id = $1',
    'UPDATE public.profiles SET account_type = ''business'' WHERE id = $1',
    'UPDATE public.profiles SET referral_code = ''MGL-T3969S3'' WHERE id = $1'
  ] LOOP
    BEGIN
      EXECUTE v_stmt USING v_owner;
      RAISE EXCEPTION 'T-07: allowed: %', v_stmt;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  -- Another person's row: RLS matches nothing (unchanged behaviour).
  UPDATE public.profiles SET bio = 'hijack' WHERE id = (SELECT id FROM t3969s3_ids WHERE tag = 'stranger');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'T-06: updated another person''s row';
  END IF;
END
$t06$;
RESET ROLE;

DO $t06_check$
DECLARE
  r public.profiles%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.profiles WHERE id = (SELECT id FROM t3969s3_ids WHERE tag = 'owner');
  IF r.bio IS DISTINCT FROM 't3969s3 bio' OR r.location IS DISTINCT FROM 't3969s3 Abuja'
     OR r.timezone IS DISTINCT FROM 'Europe/London' OR r.onboarding_step IS DISTINCT FROM 4
     OR r.coach_mark_step IS DISTINCT FROM 3 OR r.visibility_mode IS DISTINCT FROM 'public'
     OR r.first_name IS DISTINCT FROM 'T3969' THEN
    RAISE EXCEPTION 'T-06: own edits did not land';
  END IF;
  IF (SELECT bio FROM public.profiles WHERE id = (SELECT id FROM t3969s3_ids WHERE tag = 'stranger'))
       IS DISTINCT FROM 'bio stranger' THEN
    RAISE EXCEPTION 'T-06: another person''s row changed';
  END IF;
END
$t06_check$;

-- ── T-08 inserts and the phone guard ───────────────────────────────────────
SELECT pg_temp.t3969s3_as('authenticated', (SELECT id FROM t3969s3_ids WHERE tag = 'newcomer'));
SET LOCAL ROLE authenticated;
DO $t08$
DECLARE
  v_me t3969s3_ids%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM t3969s3_ids WHERE tag = 'newcomer';
  BEGIN
    INSERT INTO public.profiles(id, email, phone) VALUES (v_me.id, v_me.email, '+15550002222');
    RAISE EXCEPTION 'T-08: a client inserted a profile carrying a phone';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- The ordinary client insert (useAuthSimple shape) still works.
  INSERT INTO public.profiles(id, email, display_name, first_name, last_name, created_at, updated_at)
  VALUES (v_me.id, v_me.email, 'newcomer', 'newcomer', '', now(), now());
END
$t08$;
RESET ROLE;

SELECT pg_temp.t3969s3_as('service_role', NULL);
SET LOCAL ROLE service_role;
INSERT INTO public.profiles(id, email, phone)
  SELECT id, email, '+15550003333' FROM t3969s3_ids WHERE tag = 'newcomer2';
RESET ROLE;

SELECT pg_temp.t3969s3_as('authenticated', (SELECT id FROM t3969s3_ids WHERE tag = 'admin'));
SET LOCAL ROLE authenticated;
DO $t08_admin$
DECLARE
  v_n integer;
BEGIN
  UPDATE public.profiles SET phone = '+15550004444' WHERE id = (SELECT id FROM t3969s3_ids WHERE tag = 'admin');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'T-08: active admin could not change a phone';
  END IF;
END
$t08_admin$;
RESET ROLE;

DO $t08_check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = (SELECT id FROM t3969s3_ids WHERE tag = 'newcomer') AND phone IS NULL) THEN
    RAISE EXCEPTION 'T-08: the ordinary client insert did not land';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = (SELECT id FROM t3969s3_ids WHERE tag = 'newcomer2') AND phone = '+15550003333') THEN
    RAISE EXCEPTION 'T-08: the service role insert with a phone did not land';
  END IF;
END
$t08_check$;

-- ── T-09 the preferences friends policy ────────────────────────────────────
SELECT pg_temp.t3969s3_as('authenticated', (SELECT id FROM t3969s3_ids WHERE tag = 'owner'));
SET LOCAL ROLE authenticated;
DO $t09$
DECLARE
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n FROM public.preferences
   WHERE profile_id = (SELECT id FROM t3969s3_ids WHERE tag = 'friend');
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'T-09: friend preferences not readable (% rows)', v_n;
  END IF;
END
$t09$;
RESET ROLE;

-- ── T-10 service role ──────────────────────────────────────────────────────
SELECT pg_temp.t3969s3_as('service_role', NULL);
SET LOCAL ROLE service_role;
DO $t10$
BEGIN
  IF (SELECT count(email) + count(birthday) + count(location)
        FROM public.profiles
       WHERE id = (SELECT id FROM t3969s3_ids WHERE tag = 'stranger')) <> 3 THEN
    RAISE EXCEPTION 'T-10: service role cannot read private columns';
  END IF;
END
$t10$;
RESET ROLE;

ROLLBACK;

-- ===========================================================================
-- Part B — the migration file itself (autocommit; everything is restored).
-- ===========================================================================
CREATE TEMP TABLE t3969s3_saved_policies AS SELECT * FROM public.app_version_policies;

CREATE OR REPLACE FUNCTION pg_temp.t3969s3_applied() RETURNS boolean LANGUAGE sql AS $fn$
  SELECT NOT has_table_privilege('authenticated', 'public.profiles', 'SELECT')
     AND (SELECT tgtype FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass
           AND tgname = 'issue_3969_profiles_phone_server_only') = 23;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.t3969s3_expect(p_applied boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  IF pg_temp.t3969s3_applied() IS DISTINCT FROM p_applied THEN
    RAISE EXCEPTION 'T-12: % (expected applied = %)', p_label, p_applied;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$fn$;

-- T-11: the rollback block from the migration footer.
BEGIN;
SET LOCAL lock_timeout = '3s';
REVOKE SELECT (id, display_name, username, first_name, last_name, avatar_url,
  bio, photos, country, visibility_mode, show_activity, share_location,
  share_budget, share_categories, share_date_time, active, created_at,
  updated_at) ON public.profiles FROM authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;
DROP TRIGGER IF EXISTS issue_3969_profiles_phone_server_only ON public.profiles;
CREATE TRIGGER issue_3969_profiles_phone_server_only
  BEFORE UPDATE OF phone ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.issue_3969_profiles_phone_server_only();
COMMIT;

DO $t11$
BEGIN
  IF NOT has_table_privilege('authenticated', 'public.profiles', 'SELECT') THEN
    RAISE EXCEPTION 'T-11: rollback did not restore table-level SELECT';
  END IF;
  IF (SELECT tgtype FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass
       AND tgname = 'issue_3969_profiles_phone_server_only') <> 19 THEN
    RAISE EXCEPTION 'T-11: rollback did not restore the UPDATE-only phone trigger';
  END IF;
END
$t11$;

-- T-12: a stand-in account, so the fresh-replay exception cannot apply.
INSERT INTO auth.users(id, email) VALUES ('00000000-0000-4000-8000-000000003969', 't3969s3-floor@example.test');

-- Seeded rows (1.1.4 / observe) with an account present: refused.
UPDATE public.app_version_policies SET minimum_version = '1.1.4', enforcement_mode = 'observe';
\set ON_ERROR_STOP off
\ir ../20281216003969_issue_3969_profile_access_step3.sql
\set ON_ERROR_STOP on
SELECT pg_temp.t3969s3_expect(false, 'T-12a seeded policy rows with accounts present are refused');

-- 1.3.0 enforced everywhere: refused.
UPDATE public.app_version_policies SET minimum_version = '1.3.0', enforcement_mode = 'enforce';
\set ON_ERROR_STOP off
\ir ../20281216003969_issue_3969_profile_access_step3.sql
\set ON_ERROR_STOP on
SELECT pg_temp.t3969s3_expect(false, 'T-12b a 1.3.0 floor is refused');

-- One platform below 1.3.1: refused.
UPDATE public.app_version_policies SET minimum_version = '1.3.1';
UPDATE public.app_version_policies SET minimum_version = '1.3.0' WHERE app_id = 'business' AND platform = 'android';
\set ON_ERROR_STOP off
\ir ../20281216003969_issue_3969_profile_access_step3.sql
\set ON_ERROR_STOP on
SELECT pg_temp.t3969s3_expect(false, 'T-12c one platform below 1.3.1 is refused');

-- One row observed, not enforced: refused.
UPDATE public.app_version_policies SET minimum_version = '1.3.1', enforcement_mode = 'enforce';
UPDATE public.app_version_policies SET enforcement_mode = 'observe' WHERE app_id = 'explorer' AND platform = 'ios';
\set ON_ERROR_STOP off
\ir ../20281216003969_issue_3969_profile_access_step3.sql
\set ON_ERROR_STOP on
SELECT pg_temp.t3969s3_expect(false, 'T-12d one observed row is refused');

-- A missing row: refused.
UPDATE public.app_version_policies SET enforcement_mode = 'enforce';
DELETE FROM public.app_version_policies WHERE app_id = 'explorer' AND platform = 'android';
\set ON_ERROR_STOP off
\ir ../20281216003969_issue_3969_profile_access_step3.sql
\set ON_ERROR_STOP on
SELECT pg_temp.t3969s3_expect(false, 'T-12e a missing policy row is refused');

-- All four enforced at 1.3.1 or later (1.10.0 compares as a number): applies.
INSERT INTO public.app_version_policies(app_id, platform, minimum_version, store_url, enforcement_mode)
  SELECT app_id, platform, '1.10.0', store_url, 'enforce'
    FROM t3969s3_saved_policies WHERE app_id = 'explorer' AND platform = 'android';
\ir ../20281216003969_issue_3969_profile_access_step3.sql
SELECT pg_temp.t3969s3_expect(true, 'T-12f all four rows enforced at 1.3.1 or later apply');

-- Restore.
DELETE FROM public.profiles WHERE id = '00000000-0000-4000-8000-000000003969';
DELETE FROM auth.users WHERE id = '00000000-0000-4000-8000-000000003969';
DELETE FROM public.app_version_policies;
INSERT INTO public.app_version_policies SELECT * FROM t3969s3_saved_policies;

DO $restore$
BEGIN
  IF NOT pg_temp.t3969s3_applied() THEN
    RAISE EXCEPTION 'T-12: the suite did not leave the migration applied';
  END IF;
  IF (SELECT count(*) FROM public.app_version_policies) <> (SELECT count(*) FROM t3969s3_saved_policies) THEN
    RAISE EXCEPTION 'T-12: policy rows not restored';
  END IF;
END
$restore$;

\echo 'issue #3969 step 3 implementor suite: PASS'
