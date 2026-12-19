-- #4943 thumbnails are airtight at the source.
--
-- WHAT THIS DOES
--   1. A place cannot be served (is_servable = true) without a photo in our storage, or with a URL outside it
--      (empty, the __backfill_failed__ marker and foreign URLs do not count).
--   2. A place whose photos live in the place-photos bucket is only served once its thumbnails are
--      flagged ready (thumbs_backfilled_at). Instead of rejecting a write, the gate parks the place:
--      is_servable goes false and thumbs_serve_pending goes true. The thumbnail job still finds it
--      (the job's scope gains `thumbs_serve_pending.eq.true`), and when the job sets
--      thumbs_backfilled_at the trigger turns is_servable back on. Every reader of is_servable
--      (deck, discover, search, public pages, admin) is therefore covered with no change to any of them.
--   3. Replacing the bucket photos clears thumbs_backfilled_at (only on a real change to the bucket
--      photo list), so the job re-thumbs and the place is parked until it is done.
--   4. Monitor: issue_4943_servable_thumb_gaps() lists every served place that breaks (1) or (2).
--
-- WHY A COLUMN, NOT A READER CHANGE: is_servable is read by ~55 functions and several indexes. Folding the
-- thumb condition into the one column keeps them all correct. The thumbs_serve_pending column records
-- "was live, waiting for thumbs", so the trigger can restore it. An explicit is_servable = false write
-- clears that intent, so an admin or the bouncer switching a place off is never undone.
--
-- Our own image buckets (place-photos, brand_covers) are thumbed and gate serving. A place with a URL outside our
-- storage, or with no photo in it, cannot be served (production had none of those besides the 25 marker-only places).
-- NOT touched: the #4964 checkout locks, the #4955 brand_reach_dirty_queue triggers, Image Transformations.

ALTER TABLE public.place_pool
  ADD COLUMN IF NOT EXISTS thumbs_serve_pending boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.place_pool.thumbs_serve_pending IS
  '#4943 — the place should be live but is parked (is_servable = false) until its thumbnails are ready. '
  'The thumbnail job includes these places; setting thumbs_backfilled_at turns is_servable back on.';

CREATE OR REPLACE FUNCTION public.issue_4943_tg_place_pool_thumb_gate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $fn$
DECLARE
  v_mode      text := TG_ARGV[0];  -- 'servable' (is_servable written) | 'photos' (photos or flag written)
  v_has_real  boolean;  -- at least one photo in OUR storage, and no URL that is not ours (the marker is ignored)
  v_needs     boolean;
  v_bucket_changed boolean := false;
BEGIN
  v_needs := EXISTS (
    SELECT 1 FROM unnest(COALESCE(NEW.stored_photo_urls, '{}'::text[])) u
     WHERE (u LIKE '%/storage/v1/object/public/place-photos/%' OR u LIKE '%/storage/v1/object/public/brand_covers/%'));
  v_has_real := v_needs AND NOT EXISTS (
    SELECT 1 FROM unnest(COALESCE(NEW.stored_photo_urls, '{}'::text[])) u
     WHERE btrim(u) <> '' AND u <> '__backfill_failed__' AND NOT (u LIKE '%/storage/v1/object/public/place-photos/%' OR u LIKE '%/storage/v1/object/public/brand_covers/%'));

  IF v_mode = 'servable' THEN
    -- is_servable was written explicitly: that is a fresh decision, so any parked intent is dropped.
    IF NEW.is_servable IS NOT TRUE THEN
      NEW.thumbs_serve_pending := false;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.is_servable IS TRUE THEN
      RETURN NEW;  -- already live: the photo trigger owns later changes
    END IF;
    IF NOT v_has_real THEN
      NEW.is_servable := false;
      NEW.thumbs_serve_pending := false;
    ELSIF v_needs AND NEW.thumbs_backfilled_at IS NULL THEN
      NEW.is_servable := false;
      NEW.thumbs_serve_pending := true;
    ELSE
      NEW.thumbs_serve_pending := false;
    END IF;
    RETURN NEW;
  END IF;

  -- mode 'photos' (UPDATE only)
  IF NEW.stored_photo_urls IS DISTINCT FROM OLD.stored_photo_urls THEN
    v_bucket_changed :=
      (SELECT array_agg(u ORDER BY u) FROM unnest(COALESCE(NEW.stored_photo_urls, '{}'::text[])) u
        WHERE (u LIKE '%/storage/v1/object/public/place-photos/%' OR u LIKE '%/storage/v1/object/public/brand_covers/%'))
      IS DISTINCT FROM
      (SELECT array_agg(u ORDER BY u) FROM unnest(COALESCE(OLD.stored_photo_urls, '{}'::text[])) u
        WHERE (u LIKE '%/storage/v1/object/public/place-photos/%' OR u LIKE '%/storage/v1/object/public/brand_covers/%'));
  END IF;

  -- (3) real change to the bucket photos: thumbnails must be redone. The job's own flag write is left alone.
  IF v_bucket_changed AND NEW.thumbs_backfilled_at IS NOT DISTINCT FROM OLD.thumbs_backfilled_at THEN
    NEW.thumbs_backfilled_at := NULL;
    NEW.thumbs_failed_at := NULL;
    NEW.thumbs_attempts := 0;
    NEW.thumbs_last_error := NULL;
  END IF;

  IF NEW.is_servable IS TRUE THEN
    IF NOT v_has_real THEN
      NEW.is_servable := false;
      NEW.thumbs_serve_pending := false;
    ELSIF v_needs AND NEW.thumbs_backfilled_at IS NULL THEN
      NEW.is_servable := false;
      NEW.thumbs_serve_pending := true;
    END IF;
  ELSIF NEW.thumbs_serve_pending THEN
    IF NOT v_has_real OR NEW.deleted_at IS NOT NULL THEN
      NEW.thumbs_serve_pending := false;
    ELSIF NEW.thumbs_backfilled_at IS NOT NULL OR NOT v_needs THEN
      NEW.is_servable := true;
      NEW.thumbs_serve_pending := false;
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

COMMENT ON FUNCTION public.issue_4943_tg_place_pool_thumb_gate() IS
  '#4943 thumb gate. See migration 20290305404943. Parks a place instead of rejecting the write.';

-- A trigger function needs no EXECUTE grant to fire; nobody calls it directly.
REVOKE ALL ON FUNCTION public.issue_4943_tg_place_pool_thumb_gate() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS place_pool_thumb_gate_servable ON public.place_pool;
CREATE TRIGGER place_pool_thumb_gate_servable
  BEFORE INSERT OR UPDATE OF is_servable ON public.place_pool
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_tg_place_pool_thumb_gate('servable');

DROP TRIGGER IF EXISTS place_pool_thumb_gate_photos ON public.place_pool;
CREATE TRIGGER place_pool_thumb_gate_photos
  BEFORE UPDATE OF stored_photo_urls, thumbs_backfilled_at ON public.place_pool
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_tg_place_pool_thumb_gate('photos');

-- Monitor: every served place must have a real photo, and (when its photos are in the bucket) the ready flag
-- AND a thumb object for each bucket photo. Zero rows is healthy. Cheap enough to run on a schedule: one pass
-- over served places plus a lookup per bucket photo.
CREATE OR REPLACE FUNCTION public.issue_4943_servable_thumb_gaps()
RETURNS TABLE (place_id uuid, reason text, photo_url text)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $fn$
  -- every served place: at least one photo in our storage and no URL outside it
  SELECT p.id, 'no_photo_in_our_storage_or_foreign_url', NULL::text
    FROM public.place_pool p
   WHERE p.is_servable
     AND (NOT EXISTS (SELECT 1 FROM unnest(COALESCE(p.stored_photo_urls, '{}'::text[])) u WHERE (u LIKE '%/storage/v1/object/public/place-photos/%' OR u LIKE '%/storage/v1/object/public/brand_covers/%'))
          OR EXISTS (SELECT 1 FROM unnest(COALESCE(p.stored_photo_urls, '{}'::text[])) u
                      WHERE btrim(u) <> '' AND u <> '__backfill_failed__' AND NOT (u LIKE '%/storage/v1/object/public/place-photos/%' OR u LIKE '%/storage/v1/object/public/brand_covers/%')))
  UNION ALL
  SELECT p.id, 'thumbs_not_flagged_ready', NULL::text
    FROM public.place_pool p
   WHERE p.is_servable AND p.thumbs_backfilled_at IS NULL
     AND EXISTS (SELECT 1 FROM unnest(COALESCE(p.stored_photo_urls, '{}'::text[])) u WHERE (u LIKE '%/storage/v1/object/public/place-photos/%' OR u LIKE '%/storage/v1/object/public/brand_covers/%'))
  UNION ALL
  SELECT p.id, 'thumb_object_missing', u.url
    FROM public.place_pool p
    CROSS JOIN LATERAL unnest(COALESCE(p.stored_photo_urls, '{}'::text[])) AS u(url)
    CROSS JOIN LATERAL (SELECT substring(u.url FROM '/storage/v1/object/public/(place-photos|brand_covers)/') AS bucket,
                               substring(u.url FROM '/storage/v1/object/public/(?:place-photos|brand_covers)/([^?#]+)') AS path) o
   WHERE p.is_servable AND o.bucket IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM storage.objects so
        WHERE so.bucket_id = o.bucket
          AND so.name = regexp_replace(o.path, '\.[^./]+$', '') || '_thumb.jpg');
$fn$;

REVOKE ALL ON FUNCTION public.issue_4943_servable_thumb_gaps() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_servable_thumb_gaps() TO service_role;
