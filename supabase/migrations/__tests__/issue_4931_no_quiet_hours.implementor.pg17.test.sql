-- MINGLA-INVARIANT: I-4931-DB-NO-NIGHT-HOLD | issue #4931 | No database function holds a push, an email or a text because it is night, in any country, Nigeria included.
-- issue #4931 — nothing waits because it is night (20290318004931_issue_4931_no_quiet_hours.sql).
-- The rows themselves are checked by issue_4931_host_moments (H-7), issue_4931_chat_moments (7) and
-- issue_4514_brand_forms (T-W4-QUIET). Run after the full chain on PostgreSQL 17, as supabase_admin.
-- FAILS-ON-REVERT: any of the edited functions put back fails N-1.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;

SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    AND (prosrc LIKE '%''22:00''%' OR prosrc LIKE '%''32 hours''%' OR prosrc ~* 'quiet_hours_until|form_text_(window|hold)')),
  'N-1 no function works out a night');
ROLLBACK;
