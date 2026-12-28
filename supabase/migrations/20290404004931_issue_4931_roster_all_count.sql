-- #4931: "All n" on the guest list counts the guests the list shows.
--
-- biz_guest_roster_list still returns removed invites and the Host list never
-- shows them (#4764), but summary.all counted them, so the chip said more
-- guests than the list had.
-- The list comes in pages, so the app cannot count for itself. summary.all now
-- leaves out rows whose status is 'removed'; the rows, every other count, the
-- order and the cursor are unchanged, and installed apps are right as soon as
-- this runs.
--
-- Patched in place from its live definition (20290113003281 + 20290125004931)
-- so nothing else in the function moves; fails closed if the anchor moved.
DO $roster$
DECLARE
  v_def text := pg_get_functiondef(
    'public.biz_guest_roster_list(uuid, text, text, text, jsonb, integer)'::regprocedure);
  v_old constant text := E'''all'',v_count,\n';
BEGIN
  IF position(E'''all'',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE x->>''primaryStatus'' IS DISTINCT FROM ''removed'')' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION '#4931: biz_guest_roster_list summary.all anchor not found exactly once';
  END IF;
  EXECUTE replace(v_def, v_old,
    E'''all'',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE x->>''primaryStatus'' IS DISTINCT FROM ''removed''),\n');
END
$roster$;
