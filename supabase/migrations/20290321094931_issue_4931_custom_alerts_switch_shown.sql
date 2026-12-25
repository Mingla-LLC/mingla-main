-- #4931: Admin's Automatic list says whether custom alerts are running at all.
--
-- push_settings.custom_alerts_on stops every custom alert at once, and nothing on the page showed it.
-- admin_push_alerts_v1 now answers custom_on. Everything else it answers stays the same.
--
-- Edited in place: the migration stops if the words it replaces are not there exactly once.
-- Down path: take the custom_on line out of admin_push_alerts_v1 the same way.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.admin_push_alerts_v1()'::regprocedure);
  v_was constant text := $was$    'custom_ready', true,
$was$;
BEGIN
  IF length(v_def) - length(replace(v_def, v_was, '')) <> length(v_was) THEN
    RAISE EXCEPTION '#4931: admin_push_alerts_v1 changed since this was written';
  END IF;
  EXECUTE replace(v_def, v_was, v_was || $new$    'custom_on', (SELECT s.custom_alerts_on FROM public.push_settings s),
$new$);
END
$edit$;

COMMIT;
