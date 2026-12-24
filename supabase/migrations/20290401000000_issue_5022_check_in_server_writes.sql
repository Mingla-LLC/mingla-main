-- Issue #5022, step 1a: check-in records are written by the server only.
--
-- Every scan, name admit, roster check-in, door sale and RSVP scan already goes
-- through a SECURITY DEFINER function, and no app or edge function writes these
-- tables as a signed-in person. The client write path on scan_events is removed
-- so there is one way in. Reads do not change: the brand team read policy and
-- the SELECT grants stay as they are. rsvp_scan_events already had no client
-- grants or policies; the revoke below only states the same rule for both.
--
-- MINGLA-INVARIANT: I-5022-CHECK-IN-SERVER-WRITES | issue #5022 | scan_events and rsvp_scan_events are written only by server functions; anon and authenticated hold no INSERT, UPDATE, DELETE or TRUNCATE on them and no write policy exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Scanners insert own scan_events" ON public.scan_events;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.scan_events, public.rsvp_scan_events
  FROM PUBLIC, anon, authenticated;

DO $post$
DECLARE
  v_table regclass;
  v_role text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['public.scan_events', 'public.rsvp_scan_events']::regclass[] LOOP
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_table_privilege(v_role, v_table, 'INSERT, UPDATE, DELETE, TRUNCATE')
         OR has_any_column_privilege(v_role, v_table, 'INSERT, UPDATE') THEN
        RAISE EXCEPTION 'issue_5022: % can still write %', v_role, v_table;
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = v_table AND p.polcmd <> 'r') THEN
      RAISE EXCEPTION 'issue_5022: a write policy remains on %', v_table;
    END IF;
  END LOOP;
END
$post$;

COMMIT;
