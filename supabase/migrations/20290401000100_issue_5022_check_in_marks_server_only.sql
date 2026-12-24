-- Issue #5022, step 1a: the marks a check-in leaves are written by the server
-- only. Ships with 20290401000000, which does the same for the check-in records.
--
-- A check-in also marks the ticket, the RSVP or the RSVP's guest it admitted:
--   tickets            status, used_at, used_by_scanner_id
--   event_rsvps        checked_in_at, checked_in_by
--   event_rsvp_guests  checked_in_at, checked_in_by
-- Every scan, admit, roster check-in, undo and door sale writes them inside a
-- SECURITY DEFINER function, and no app writes them itself. These triggers say
-- so: a direct client write that changes one of them is refused.
--
-- Nothing else changes. A guest still changes their own RSVP, a client may send
-- these columns back unchanged, and server functions and the service role write
-- them as before (the check looks at who runs the statement, like
-- issue_4459_tg_rsvp_client_guard).
--
-- Invariant I-5022-CHECK-IN-MARKS-SERVER-WRITES | issue #5022 | enforced by
--   supabase/migrations/__tests__/issue_5022_check_in_marks_server_only.implementor.pg17.test.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.issue_5022_check_in_marks_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  -- The triggers below fire only when a mark is set or changed.
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'check_in_server_only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
COMMENT ON FUNCTION public.issue_5022_check_in_marks_guard() IS
  '#5022: check-in marks on tickets, RSVPs and their guests are written by server functions only.';
REVOKE ALL ON FUNCTION public.issue_5022_check_in_marks_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_5022_check_in_marks_ins ON public.tickets;
CREATE TRIGGER issue_5022_check_in_marks_ins
BEFORE INSERT ON public.tickets
FOR EACH ROW
WHEN (NEW.status = 'used' OR NEW.used_at IS NOT NULL OR NEW.used_by_scanner_id IS NOT NULL)
EXECUTE FUNCTION public.issue_5022_check_in_marks_guard();

DROP TRIGGER IF EXISTS issue_5022_check_in_marks_upd ON public.tickets;
CREATE TRIGGER issue_5022_check_in_marks_upd
BEFORE UPDATE ON public.tickets
FOR EACH ROW
WHEN (NEW.status IS DISTINCT FROM OLD.status
   OR NEW.used_at IS DISTINCT FROM OLD.used_at
   OR NEW.used_by_scanner_id IS DISTINCT FROM OLD.used_by_scanner_id)
EXECUTE FUNCTION public.issue_5022_check_in_marks_guard();

DO $rsvp$
DECLARE
  v_table regclass;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['public.event_rsvps', 'public.event_rsvp_guests']::regclass[] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS issue_5022_check_in_marks_ins ON %s', v_table);
    EXECUTE format($sql$CREATE TRIGGER issue_5022_check_in_marks_ins
      BEFORE INSERT ON %s
      FOR EACH ROW
      WHEN (NEW.checked_in_at IS NOT NULL OR NEW.checked_in_by IS NOT NULL)
      EXECUTE FUNCTION public.issue_5022_check_in_marks_guard()$sql$, v_table);
    EXECUTE format('DROP TRIGGER IF EXISTS issue_5022_check_in_marks_upd ON %s', v_table);
    EXECUTE format($sql$CREATE TRIGGER issue_5022_check_in_marks_upd
      BEFORE UPDATE ON %s
      FOR EACH ROW
      WHEN (NEW.checked_in_at IS DISTINCT FROM OLD.checked_in_at
         OR NEW.checked_in_by IS DISTINCT FROM OLD.checked_in_by)
      EXECUTE FUNCTION public.issue_5022_check_in_marks_guard()$sql$, v_table);
  END LOOP;
END
$rsvp$;

COMMIT;
