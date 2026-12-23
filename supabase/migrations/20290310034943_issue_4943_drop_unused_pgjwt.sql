-- Issue #4943 step A5: the Postgres upgrade refuses to run while the pgjwt extension
-- is installed (Supabase upgrade eligibility: unsupported_extension pgjwt).
-- Nothing uses it: no function, view or cron command calls its sign()/verify(),
-- and no object depends on it (pg_depend, 21 Dec 2026). Auth signs tokens itself.
-- Rollback: CREATE EXTENSION IF NOT EXISTS pgjwt WITH SCHEMA extensions;
BEGIN;
DROP EXTENSION IF EXISTS pgjwt;
DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pgjwt') THEN
    RAISE EXCEPTION 'issue_4943_pgjwt_still_installed';
  END IF;
END
$check$;
COMMIT;
