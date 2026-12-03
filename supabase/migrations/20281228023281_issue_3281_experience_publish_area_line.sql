-- issue #3281 — experience stop addresses follow the host's hide setting on
-- every read path.
--
-- #4420 (20280722004420) made the experience writers store, in
-- theme.experience_meta.venue_text, the first stop's area line while the host
-- hides the address (issue_4420_stored_venue_text), by an exact, counted
-- substitution in each writer. biz_publish_experience can be left without that
-- substitution when its last full definition (20280625003281) is applied after
-- #4420, so it keeps storing the first stop's street.
--
-- This file re-applies the same counted substitution to biz_publish_experience
-- through issue_3281_experience_venue_area_line_repair() (kept so the pg17 suite
-- can prove it), then re-runs issue_4420_backfill_experience_venue_text(), which
-- rewrites every hidden-address experience, draft or published, to the area line.
--
-- Drift guard: the body must be either the known body without #4420's line
-- (md5 below, read from production on 2 Dec 2026) or already carry #4420's line
-- and not the street (an in-order replay); anything else aborts. CREATE OR
-- REPLACE from the live definition keeps the signature, attributes and ACL.
-- Applied by Seth with the guarded exact-file helper. Static SQL in the
-- migration; the one dynamic statement is the #4420 counted rewrite of a live
-- definition. Raises no 40001; no conflict is possible here, so no PT409.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.issue_3281_experience_venue_area_line_repair()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sig regprocedure := 'public.biz_publish_experience(uuid,jsonb,boolean)'::regprocedure;
  v_old text := $old$COALESCE(NULLIF(v_stops->0->>'address', ''), '')$old$;
  v_new text := $new$public.issue_4420_stored_venue_text(theme, v_stops->0)$new$;
  v_def text;
  v_old_count integer;
  v_new_count integer;
BEGIN
  v_def := pg_get_functiondef(v_sig);
  v_old_count := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  v_new_count := (length(v_def) - length(replace(v_def, v_new, ''))) / length(v_new);
  IF v_old_count = 0 AND v_new_count = 1 THEN
    NULL;  -- already carries #4420's line (an in-order replay)
  ELSIF md5(v_def) = 'afd8549974954f542696d6e42cc26e9d' AND v_old_count = 1 AND v_new_count = 0 THEN
    EXECUTE replace(v_def, v_old, v_new);
  ELSE
    RAISE EXCEPTION 'issue #3281 experience venue drift: biz_publish_experience md5 %, % street expression(s), % area-line call(s)',
      md5(v_def), v_old_count, v_new_count;
  END IF;

  v_def := pg_get_functiondef(v_sig);
  IF position('issue_4420_stored_venue_text' IN v_def) = 0 OR position(v_old IN v_def) > 0 THEN
    RAISE EXCEPTION 'issue #3281 experience venue: biz_publish_experience does not store the area line';
  END IF;

  RETURN public.issue_4420_backfill_experience_venue_text();
END
$function$;

COMMENT ON FUNCTION public.issue_3281_experience_venue_area_line_repair() IS
  'issue #3281 — re-applies #4420''s area-line substitution to biz_publish_experience when '
  'missing (guarded by md5), then rewrites hidden-address experiences, draft or published. '
  'Idempotent. Not callable by app clients.';
REVOKE ALL ON FUNCTION public.issue_3281_experience_venue_area_line_repair() FROM PUBLIC, anon, authenticated;

DO $repair$
DECLARE
  v_count integer;
BEGIN
  v_count := public.issue_3281_experience_venue_area_line_repair();
  RAISE NOTICE 'issue #3281: % hidden-address experience venue line(s) rewritten', v_count;
END
$repair$;

-- biz_publish_experience keeps its ACL and attributes: CREATE OR REPLACE from
-- its own live definition changes neither, so no grant is restated here.

COMMIT;
