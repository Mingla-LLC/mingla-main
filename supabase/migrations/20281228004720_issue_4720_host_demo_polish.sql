-- Issue #4720 (Host demo polish), items 8 and 9.
--
-- Item 8: removing the cover photo of a live room no longer fails while the
-- room has another ready photo. The next ready photo (lowest sort order) is
-- made the cover in the same transaction. Removing the last ready photo of a
-- live room is still refused with stay_live_cover_required. Draft rooms are
-- unchanged.
--
-- Item 9: claiming a place_pool row whose google_place_id is NULL (legal
-- since the supply feeder) no longer fails with
-- place_pool_google_place_id_mismatch when the client sends no Google id.
-- A pool row that has a Google id still refuses a blank or different id.
--
-- Both functions carry cumulative in-place patches (#4490 gaps patched
-- biz_manage_stay_inventory after #4134 wrote it), so the change is applied
-- as checked patches on the installed definition rather than a re-copy of an
-- older body. Ownership, grants, comments, SECURITY DEFINER and search_path
-- are preserved by CREATE OR REPLACE from pg_get_functiondef. A drifted
-- definition fails the migration instead of silently dropping a fix.
-- Static SQL. Local stack only until Seth approves a production migration.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION pg_temp.issue_4720_patch(
  p_sig regprocedure,
  p_old text,
  p_new text
)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_old_count integer;
BEGIN
  v_old_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_old_count <> 1 THEN
    RAISE EXCEPTION 'issue_4720 patch precondition failed for %: old %',
      p_sig, v_old_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

-- Item 8: a live room keeps a cover when its cover photo is removed.
-- The ready-cover unique index (stay_offering_one_ready_cover_idx) allows one
-- ready cover per offering, so the old cover is deleted first and the next
-- ready photo is promoted afterwards.
SELECT pg_temp.issue_4720_patch(
  'public.biz_manage_stay_inventory(text,uuid,jsonb,bigint,uuid)'::regprocedure,
  $old$    IF EXISTS (
      SELECT 1
      FROM public.stay_offering_media m
      JOIN public.stay_offerings o ON o.id = m.offering_id
      WHERE m.id = v_media_id AND o.venue_id = p_venue_id
        AND o.status = 'live' AND m.is_cover
    ) THEN
      RAISE EXCEPTION 'stay_live_cover_required' USING ERRCODE = 'P0001';
    END IF;
    DELETE FROM public.stay_offering_media m
    USING public.stay_offerings o
    WHERE m.id = v_media_id
      AND o.id = m.offering_id
      AND o.venue_id = p_venue_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'stay_media_not_found' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.stay_offerings
      SET version = version + 1, updated_by = v_uid, updated_at = now()
      WHERE id = v_offering.id;
  ELSIF v_action = 'bulk_create' THEN$old$,
  $new$    IF EXISTS (
      SELECT 1
      FROM public.stay_offering_media m
      JOIN public.stay_offerings o ON o.id = m.offering_id
      WHERE m.id = v_media_id AND o.venue_id = p_venue_id
        AND o.status = 'live' AND m.is_cover
    ) AND NOT EXISTS (
      SELECT 1
      FROM public.stay_offering_media other
      WHERE other.offering_id = v_offering.id
        AND other.id <> v_media_id
        AND other.status = 'ready'
    ) THEN
      RAISE EXCEPTION 'stay_live_cover_required' USING ERRCODE = 'P0001';
    END IF;
    DELETE FROM public.stay_offering_media m
    USING public.stay_offerings o
    WHERE m.id = v_media_id
      AND o.id = m.offering_id
      AND o.venue_id = p_venue_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'stay_media_not_found' USING ERRCODE = 'P0002';
    END IF;
    -- #4720: a live room never loses its cover; the next ready photo takes it.
    IF v_offering.status = 'live' AND NOT EXISTS (
      SELECT 1
      FROM public.stay_offering_media m
      WHERE m.offering_id = v_offering.id
        AND m.status = 'ready' AND m.is_cover
    ) THEN
      UPDATE public.stay_offering_media
        SET is_cover = true, updated_at = now()
        WHERE id = (
          SELECT m.id
          FROM public.stay_offering_media m
          WHERE m.offering_id = v_offering.id
            AND m.status = 'ready'
          ORDER BY m.sort_order, m.created_at, m.id
          LIMIT 1
        );
    END IF;
    UPDATE public.stay_offerings
      SET version = version + 1, updated_by = v_uid, updated_at = now()
      WHERE id = v_offering.id;
  ELSIF v_action = 'bulk_create' THEN$new$
);

-- Item 9: a pool row with no Google id matches a claim with no Google id.
-- v_google is nullif(trim(p_google_place_id), ''), so blank and NULL are the
-- same; a blank pool id is normalised the same way. NULL vs NULL passes; a
-- pool id that is set still refuses a blank or different client id.
SELECT pg_temp.issue_4720_patch(
  'public.biz_create_venue_listing(uuid,text,text,text,text,double precision,double precision,text,text,text,text,text,text,text,text,jsonb,uuid,text,text,text,text,text,text)'::regprocedure,
  $old$    IF v_google IS NULL OR trim(v_pool_google) IS DISTINCT FROM v_google THEN
      RAISE EXCEPTION 'place_pool_google_place_id_mismatch';$old$,
  $new$    IF nullif(trim(v_pool_google), '') IS DISTINCT FROM v_google THEN
      RAISE EXCEPTION 'place_pool_google_place_id_mismatch';$new$
);

-- Drop the transaction-local helper explicitly so a later migration in the
-- same connection can define its own helper of the same name.
DROP FUNCTION pg_temp.issue_4720_patch(regprocedure, text, text);

COMMIT;
