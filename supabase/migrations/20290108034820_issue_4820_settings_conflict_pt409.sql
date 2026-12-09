-- Issue #4820 (CI fix, forward only): Outreach › Booking's stale save answers
-- PT409, never 40001. #4134's rule (I-4134-NO-RETRYABLE-APPLICATION-CONFLICTS):
-- PostgREST retries 40001 without limit, so a save made against an older
-- updated_at, which can never succeed, would loop. PT409 is one HTTP 409.
--
-- 20290108024820 is already applied in production as reviewed, so it is not
-- edited: this is a checked in-place patch of the INSTALLED
-- admin_scheduler_settings_save (the pg_temp patch pattern from
-- 20290106004810). The anchor must be there exactly once, else this migration
-- fails and changes nothing. The message, guard, grants and comment are kept
-- (CREATE OR REPLACE keeps the ACL; restated below anyway).
--
-- Rollback: rerun the patch the other way (PT409 back to 40001), which #4134's
-- catalogue test would then refuse.
--
-- Test: supabase/migrations/__tests__/issue_4820_scheduler_settings.implementor.pg17.test.sql
-- (SAVE: a stale save is PT409) and issue_4134_pt409_application_conflicts.implementor.pg17.test.sql (A-01).

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION pg_temp.issue_4820_pt409_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_old_count integer;
BEGIN
  v_old_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_old_count <> 1 THEN
    RAISE EXCEPTION 'issue_4820 pt409 patch precondition failed for %: old %', p_sig, v_old_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

SELECT pg_temp.issue_4820_pt409_patch(
  'public.admin_scheduler_settings_save(text, jsonb, timestamptz)'::regprocedure,
  $old$USING ERRCODE = '40001'$old$,
  $new$USING ERRCODE = 'PT409'$new$
);

DO $check$
DECLARE v_def text := pg_get_functiondef('public.admin_scheduler_settings_save(text, jsonb, timestamptz)'::regprocedure);
BEGIN
  IF position('''40001''' IN v_def) > 0 OR position('''PT409''' IN v_def) = 0 THEN
    RAISE EXCEPTION 'issue_4820: admin_scheduler_settings_save still raises 40001 after the patch';
  END IF;
END;
$check$;

COMMENT ON FUNCTION public.admin_scheduler_settings_save(text, jsonb, timestamptz) IS
  'Issue #4820. Saves the settings sent (only the known keys; any other key is refused) on one scheduler. Every value is checked (22023, the field in DETAIL); p_expected_updated_at must be the saved updated_at (else PT409 changed_since, one HTTP 409, #4134). Each change is audited as scheduler_settings_update with {changed: {field: {from, to}}}. Owners and admins only (42501). Returns the scheduler card.';
REVOKE ALL ON FUNCTION public.admin_scheduler_settings_save(text, jsonb, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_scheduler_settings_save(text, jsonb, timestamptz) TO authenticated;

COMMIT;
