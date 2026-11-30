-- ===========================================================================
-- #3969 Step 3 — profile access, server step 3
--
-- Nothing visible changes in any app. Released apps (1.3.1 and later) read
-- other people's profiles only through the public column list
-- (app-mobile/src/constants/profileColumns.ts, PUBLIC_PROFILE_COLUMNS) and
-- read their own full row through get_my_profile().
--
-- 1. Version floor. The file refuses to apply unless every app/platform
--    policy row (explorer and business, ios and android) is enforced at
--    1.3.1 or later. The one exception is a freshly replayed database (all
--    four rows still at the seeded 1.1.4 / observe and no accounts at all),
--    which is how every CI and local replay sees this file.
-- 2. Direct reads by `authenticated` are limited to the public columns.
--    Everything else is read through the existing SECURITY DEFINER reads
--    (get_my_profile, the scoped people reads and the admin reads). INSERT /
--    UPDATE privileges and every RLS policy are unchanged; service_role is
--    unchanged; anon already holds nothing (Step 1).
-- 3. The Step 1 phone guard also covers INSERT: a client role (non-admin)
--    cannot create a profile row that already carries a phone. Service role,
--    SECURITY DEFINER code (handle_new_user) and active admins are not
--    affected, as in Step 1.
--
-- Read-only pre-apply probe (run on production before applying):
--   SELECT app_id, platform, minimum_version, enforcement_mode
--     FROM public.app_version_policies ORDER BY 1, 2;
--   SELECT has_table_privilege('authenticated', 'public.profiles', 'MAINTAIN');
-- ===========================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';

-- ── 1. Version floor ───────────────────────────────────────────────────────
DO $floor$
DECLARE
  v_rows integer;
  v_ready integer;
  v_seeded integer;
BEGIN
  SELECT count(*),
         count(*) FILTER (
           WHERE enforcement_mode = 'enforce'
             AND string_to_array(minimum_version, '.')::int[] >= ARRAY[1, 3, 1]
         ),
         count(*) FILTER (
           WHERE minimum_version = '1.1.4' AND enforcement_mode = 'observe'
         )
    INTO v_rows, v_ready, v_seeded
    FROM public.app_version_policies
   WHERE (app_id, platform) IN (('explorer', 'ios'), ('explorer', 'android'),
                                ('business', 'ios'), ('business', 'android'));

  IF v_rows = 4
     AND (SELECT count(*) FROM public.app_version_policies) = 4
     AND v_ready = 4 THEN
    RETURN;
  END IF;

  -- A fresh replay: the seeded policy rows and no accounts.
  IF v_rows = 4
     AND v_seeded = 4
     AND (SELECT count(*) FROM public.app_version_policies) = 4
     AND NOT EXISTS (SELECT 1 FROM auth.users)
     AND NOT EXISTS (SELECT 1 FROM public.profiles) THEN
    RETURN;
  END IF;

  RAISE EXCEPTION 'issue_3969_step3_version_floor: every app version policy must enforce 1.3.1 or later before this applies'
    USING ERRCODE = '55000';
END
$floor$;

-- ── 2. Direct reads: public columns only ───────────────────────────────────
-- Revoking the table privilege also removes any per-column SELECT grants.
REVOKE SELECT ON TABLE public.profiles FROM authenticated;
REVOKE MAINTAIN ON TABLE public.profiles FROM authenticated;

-- Must equal PUBLIC_PROFILE_COLUMNS (app-mobile/src/constants/profileColumns.ts);
-- app-mobile/src/constants/__tests__/issue_3969_profile_grant_matches_columns
-- .implementor.test.ts fails when they differ.
GRANT SELECT (
  id,
  display_name,
  username,
  first_name,
  last_name,
  avatar_url,
  bio,
  photos,
  country,
  visibility_mode,
  show_activity,
  share_location,
  share_budget,
  share_categories,
  share_date_time,
  active,
  created_at,
  updated_at
) ON public.profiles TO authenticated;

-- ── 3. Phone guard covers INSERT ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_3969_profiles_phone_server_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.phone IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.phone IS NOT DISTINCT FROM OLD.phone THEN
    RETURN NEW;
  END IF;

  -- current_user is the role the statement runs as: `service_role` for the
  -- server, the function owner inside SECURITY DEFINER code, and
  -- `authenticated` / `anon` for a direct client request.
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF current_user = 'authenticated' AND public.is_admin_user() THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'profiles.phone can only be changed through phone verification'
    USING ERRCODE = '42501',
          HINT = 'Verify the number with the send-otp / verify-otp flow.';
END;
$function$;

COMMENT ON FUNCTION public.issue_3969_profiles_phone_server_only() IS
  'issue #3969 — BEFORE INSERT / UPDATE OF phone on public.profiles: a client role may '
  'not set or change phone (active admins excepted); the server sets it after verification.';

REVOKE ALL ON FUNCTION public.issue_3969_profiles_phone_server_only() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_3969_profiles_phone_server_only ON public.profiles;
CREATE TRIGGER issue_3969_profiles_phone_server_only
  BEFORE INSERT OR UPDATE OF phone ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.issue_3969_profiles_phone_server_only();

-- ── 4. Self-check ──────────────────────────────────────────────────────────
DO $check$
DECLARE
  v_cols text;
BEGIN
  IF has_table_privilege('authenticated', 'public.profiles', 'SELECT') THEN
    RAISE EXCEPTION 'issue_3969_step3: authenticated still holds table-level SELECT on profiles';
  END IF;

  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO v_cols
    FROM pg_attribute a
   WHERE a.attrelid = 'public.profiles'::regclass
     AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('authenticated', 'public.profiles', a.attname, 'SELECT');

  IF v_cols IS DISTINCT FROM
     'active,avatar_url,bio,country,created_at,display_name,first_name,id,last_name,photos,'
     'share_budget,share_categories,share_date_time,share_location,show_activity,updated_at,'
     'username,visibility_mode' THEN
    RAISE EXCEPTION 'issue_3969_step3: unexpected readable profile columns: %', v_cols;
  END IF;
END
$check$;

COMMIT;

-- ===========================================================================
-- ROLLBACK (restores the state before this file)
--
-- BEGIN;
-- SET LOCAL lock_timeout = '3s';
-- REVOKE SELECT (id, display_name, username, first_name, last_name, avatar_url,
--   bio, photos, country, visibility_mode, show_activity, share_location,
--   share_budget, share_categories, share_date_time, active, created_at,
--   updated_at) ON public.profiles FROM authenticated;
-- GRANT SELECT ON TABLE public.profiles TO authenticated;
-- -- only if the pre-apply probe showed MAINTAIN:
-- -- GRANT MAINTAIN ON TABLE public.profiles TO authenticated;
-- DROP TRIGGER IF EXISTS issue_3969_profiles_phone_server_only ON public.profiles;
-- CREATE TRIGGER issue_3969_profiles_phone_server_only
--   BEFORE UPDATE OF phone ON public.profiles
--   FOR EACH ROW
--   EXECUTE FUNCTION public.issue_3969_profiles_phone_server_only();
-- -- The function body stays as it is: with the UPDATE-only trigger its
-- -- INSERT branch never runs, so the Step 1 behaviour is restored exactly.
-- COMMIT;
-- ===========================================================================
