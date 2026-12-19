-- #4943 data fix for the 30 served places without thumbnails. APPLY BEFORE THE CLIENT THAT DROPS THE
-- "retry the original" fallback ships. Reversible from public.issue_4943_thumb_fix_log (old values kept).
-- No storage file is deleted.
--
--   A. 25 places whose only "photo" is the __backfill_failed__ marker (or nothing real): not served.
--      Undo: UPDATE place_pool SET is_servable = true, stored_photo_urls = l.old_urls FROM the log rows.
--   B. 4 places where one original photo cannot be decoded (no thumb can exist): that URL leaves
--      stored_photo_urls (the file stays in storage) and the ready flag is set, because every remaining
--      bucket photo has its thumb (checked below).
--   C. Place e53a17e8 (20 Host brand-cover images) is NOT changed: brand_covers images are thumbed by the
--      function now, and the monitor lists the place until they are.

CREATE TABLE IF NOT EXISTS public.issue_4943_thumb_fix_log (
  place_id   uuid NOT NULL,
  action     text NOT NULL,
  old_servable boolean,
  old_urls   text[],
  at         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.issue_4943_thumb_fix_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.issue_4943_thumb_fix_log FROM PUBLIC, anon, authenticated;

-- A. servable with no real photo
WITH a AS (
  SELECT p.id, p.is_servable, p.stored_photo_urls
    FROM public.place_pool p
   WHERE p.is_servable
     AND NOT EXISTS (SELECT 1 FROM unnest(COALESCE(p.stored_photo_urls, '{}'::text[])) u
                      WHERE u LIKE '%/storage/v1/object/public/place-photos/%' OR u LIKE '%/storage/v1/object/public/brand_covers/%')
), logged AS (
  INSERT INTO public.issue_4943_thumb_fix_log (place_id, action, old_servable, old_urls)
  SELECT id, 'unserve_no_real_photo', is_servable, stored_photo_urls FROM a RETURNING place_id
)
UPDATE public.place_pool p SET is_servable = false
  FROM logged l WHERE p.id = l.place_id;

-- B. servable, unflagged, bucket photos where some originals have no thumb object
WITH b AS (
  SELECT p.id, p.stored_photo_urls,
         (SELECT array_agg(u ORDER BY ord) FROM unnest(p.stored_photo_urls) WITH ORDINALITY t(u, ord)
           WHERE NOT (u LIKE '%/storage/v1/object/public/place-photos/%'
                      AND NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-photos'
                         AND o.name = regexp_replace(substring(u FROM '/place-photos/([^?#]+)'), '\.[^./]+$', '') || '_thumb.jpg'))
         ) AS kept
    FROM public.place_pool p
   WHERE p.is_servable AND p.thumbs_backfilled_at IS NULL
     AND p.thumbs_last_error LIKE '%failed to decode%'
), logged AS (
  INSERT INTO public.issue_4943_thumb_fix_log (place_id, action, old_servable, old_urls)
  SELECT id, 'drop_undecodable_photo', true, stored_photo_urls FROM b
   WHERE kept IS NOT NULL AND array_length(kept, 1) >= 1 AND kept <> stored_photo_urls
  RETURNING place_id
)
UPDATE public.place_pool p
   SET stored_photo_urls = b.kept,
       thumbs_backfilled_at = now(),   -- same statement as the URL change, so the gate keeps it
       thumbs_failed_at = NULL, thumbs_last_error = NULL
  FROM b JOIN logged l ON l.place_id = b.id
 WHERE p.id = b.id;
