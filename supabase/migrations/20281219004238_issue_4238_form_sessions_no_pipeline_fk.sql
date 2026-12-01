-- Issue #4238: form_sessions.crm_record_id is a plain id, like
-- form_submissions.crm_record_id.
--
-- The pipeline tables (crm_*) are kept apart by an executable rule: no foreign
-- key points from a pipeline table at another table, or the other way
-- (issue_3802_wave1_crm_pipelines, W1-12). 20281217004238 gave
-- form_sessions.crm_record_id a foreign key to crm_records; that broke the rule.
-- 20281217004238 is already applied in production, so the fix is this new
-- migration. A pipeline record is soft-deleted (deleted_at), so the id stays
-- meaningful; admin_form_session_link_record already checks the record exists.
--
-- ROLLBACK (manual):
--   ALTER TABLE public.form_sessions ADD CONSTRAINT form_sessions_crm_record_id_fkey
--     FOREIGN KEY (crm_record_id) REFERENCES public.crm_records(id) ON DELETE SET NULL;

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.form_sessions DROP CONSTRAINT IF EXISTS form_sessions_crm_record_id_fkey;

COMMENT ON COLUMN public.form_sessions.crm_record_id IS
  '#4238: the Hosts (or Creators) pipeline record this session was noted on or linked to. A plain id (no foreign key), like form_submissions.crm_record_id: the crm_* tables take no foreign keys from other tables (issue_3802 W1-12).';

COMMIT;
