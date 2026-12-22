-- =====================================================================================
-- Issue #4572 — a shared link to a page with a video cover previews the cover's still
-- frame, not the video file.
--
-- public.public_search_source_facts feeds every server-rendered public page (/b, /e,
-- trip, experience and venue pages via mingla-business/server/publicSearchDocument.js).
-- Its facts.imageUrl became og:image, twitter:image, the JSON-LD image and the visible
-- cover. It read cover_media_url only, so a video cover handed crawlers an .mp4 and
-- link previews came out blank (regression since #3014). Every video/gif cover carries
-- an authoritative still in cover_media_poster_url (#1719); it was never read here.
--
-- After this file:
--   video cover            imageUrl = cover_media_poster_url, imageType = 'image'
--                          (no poster -> no image; a video URL is never emitted)
--   gif cover              unchanged: a gif is a picture every preview reader accepts.
--                          Only when a "gif" cover's URL is really a video file (a
--                          GIPHY .mp4/.webm rendition) is the still used instead.
--   image cover            unchanged.
--   brand                  cover first, then the profile photo, each through the same
--                          rule (a video profile photo is never emitted either).
--
-- One owner for the rule: public.issue_4572_cover_preview_url / _type (pure, IMMUTABLE,
-- service_role only, like the #3281 helpers). public_search_source_facts is rewritten
-- in place from its live definition by exact, counted substitutions (the #4174 / #4420
-- / #3281 pattern): CREATE OR REPLACE keeps the signature, return shape, SECURITY
-- DEFINER, search_path and ACL. A count mismatch aborts with PT409 instead of leaving
-- the reader half-changed. facts.sourceUpdatedAt (the freshness token) is untouched.
--
-- Source body: 20270624003193 (whole), patched by 20280722004420 and 20290102003281
-- (venue lines only; neither touches the three image lines replaced here).
--
-- Static SQL only. No data changes.
--
-- ORDERING: strictly greater than 20290314000100 and 20290313124943 (the newest prefix
-- on origin/main and in every sibling worktree when this file was created).
-- =====================================================================================

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── 1. The rule (one owner) ───────────────────────────────────────────────────────────
-- A cover is a video when its type says so or its URL path ends in a video file
-- extension (query and fragment ignored).
CREATE OR REPLACE FUNCTION public.issue_4572_cover_is_video(p_url text, p_type text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT p_type IS NOT DISTINCT FROM 'video'
      OR COALESCE(split_part(split_part(p_url, '#', 1), '?', 1), '')
           OPERATOR(pg_catalog.~*) '\.(mp4|m4v|mov|qt|webm|m3u8|mpd)$'
$function$;

-- The picture a link preview may show for a cover: the cover itself when it is not a
-- video, else its still frame when that still is itself not a video, else NULL.
CREATE OR REPLACE FUNCTION public.issue_4572_cover_preview_url(p_url text, p_type text, p_poster text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN NULLIF(pg_catalog.btrim(p_url), '') IS NULL THEN NULL
    WHEN NOT public.issue_4572_cover_is_video(p_url, p_type) THEN p_url
    WHEN NULLIF(pg_catalog.btrim(p_poster), '') IS NOT NULL
         AND NOT public.issue_4572_cover_is_video(p_poster, NULL) THEN p_poster
    ELSE NULL
  END
$function$;

-- The type of that picture: the cover's own type when the cover is used, 'image' when
-- the still is used, NULL when there is no picture.
CREATE OR REPLACE FUNCTION public.issue_4572_cover_preview_type(p_url text, p_type text, p_poster text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN public.issue_4572_cover_preview_url(p_url, p_type, p_poster) IS NULL THEN NULL
    WHEN NOT public.issue_4572_cover_is_video(p_url, p_type) THEN p_type
    ELSE 'image'
  END
$function$;

REVOKE ALL ON FUNCTION public.issue_4572_cover_is_video(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4572_cover_preview_url(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4572_cover_preview_type(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4572_cover_is_video(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_4572_cover_preview_url(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_4572_cover_preview_type(text, text, text) TO service_role;

-- ── 2. Exact, counted in-place rewrites of the live definition ────────────────────────
CREATE OR REPLACE FUNCTION pg_temp.issue_4572_patch(
  p_signature text,
  p_old text,
  p_new text,
  p_expected integer
) RETURNS void
LANGUAGE plpgsql
AS $function$
DECLARE
  v_def text;
  v_old_count integer;
BEGIN
  v_def := pg_get_functiondef(p_signature::regprocedure);
  v_old_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_old_count <> p_expected THEN
    RAISE EXCEPTION 'issue_4572_shape_mismatch: % expected % match(es), found %',
      p_signature, p_expected, v_old_count USING ERRCODE = 'PT409';
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$function$;

-- 2a. Events, trips and experiences.
SELECT pg_temp.issue_4572_patch(
  'public.public_search_source_facts(text,text)',
  $old$'imageUrl',e.cover_media_url,'imageType',e.cover_media_type,$old$,
  $new$'imageUrl',public.issue_4572_cover_preview_url(e.cover_media_url,e.cover_media_type,e.cover_media_poster_url),'imageType',public.issue_4572_cover_preview_type(e.cover_media_url,e.cover_media_type,e.cover_media_poster_url),$new$,
  1);

-- 2b. Brands: the cover, else the profile photo, each a picture or nothing.
SELECT pg_temp.issue_4572_patch(
  'public.public_search_source_facts(text,text)',
  $old$'imageUrl',COALESCE(b.cover_media_url,b.profile_photo_url),
        'imageType',COALESCE(b.cover_media_type,'image'),$old$,
  $new$'imageUrl',COALESCE(
          public.issue_4572_cover_preview_url(b.cover_media_url,b.cover_media_type,b.cover_media_poster_url),
          public.issue_4572_cover_preview_url(b.profile_photo_url,b.profile_photo_type,NULL)),
        'imageType',CASE
          WHEN public.issue_4572_cover_preview_url(b.cover_media_url,b.cover_media_type,b.cover_media_poster_url) IS NOT NULL
            THEN COALESCE(public.issue_4572_cover_preview_type(b.cover_media_url,b.cover_media_type,b.cover_media_poster_url),'image')
          WHEN public.issue_4572_cover_preview_url(b.profile_photo_url,b.profile_photo_type,NULL) IS NOT NULL
            THEN COALESCE(public.issue_4572_cover_preview_type(b.profile_photo_url,b.profile_photo_type,NULL),'image')
          ELSE 'image' END,$new$,
  1);

-- 2c. Venues.
SELECT pg_temp.issue_4572_patch(
  'public.public_search_source_facts(text,text)',
  $old$'imageUrl',v.cover_media_url,
        'imageType',v.cover_media_type,$old$,
  $new$'imageUrl',public.issue_4572_cover_preview_url(v.cover_media_url,v.cover_media_type,v.cover_media_poster_url),
        'imageType',public.issue_4572_cover_preview_type(v.cover_media_url,v.cover_media_type,v.cover_media_poster_url),$new$,
  1);

-- ── 3. Self-verify ────────────────────────────────────────────────────────────────────
DO $verify$
DECLARE
  v_def text := pg_get_functiondef('public.public_search_source_facts(text,text)'::regprocedure);
BEGIN
  IF (length(v_def) - length(replace(v_def, 'public.issue_4572_cover_preview_url(', '')))
       / length('public.issue_4572_cover_preview_url(') <> 6 THEN
    RAISE EXCEPTION '#4572 public_search_source_facts does not route every cover through the preview rule';
  END IF;
  IF position('''imageUrl'',e.cover_media_url' IN v_def) > 0
     OR position('''imageUrl'',v.cover_media_url' IN v_def) > 0
     OR position('COALESCE(b.cover_media_url,b.profile_photo_url)' IN v_def) > 0 THEN
    RAISE EXCEPTION '#4572 public_search_source_facts still emits a raw cover URL';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'public_search_source_facts'
       AND p.prosecdef AND p.provolatile = 's'
       AND pg_get_function_result(p.oid) = 'jsonb'
       AND array_to_string(p.proconfig, ',') LIKE '%search_path=public, pg_temp%'
  ) THEN
    RAISE EXCEPTION '#4572 public_search_source_facts security posture drifted';
  END IF;
  IF has_function_privilege('anon', 'public.public_search_source_facts(text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.public_search_source_facts(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION '#4572 public_search_source_facts became directly executable';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.public_search_source_facts(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION '#4572 service_role lost EXECUTE on public_search_source_facts';
  END IF;
  -- The rule itself.
  IF public.issue_4572_cover_preview_url('https://x.test/a.mp4', 'video', 'https://x.test/a.jpg') IS DISTINCT FROM 'https://x.test/a.jpg'
     OR public.issue_4572_cover_preview_type('https://x.test/a.mp4', 'video', 'https://x.test/a.jpg') IS DISTINCT FROM 'image'
     OR public.issue_4572_cover_preview_url('https://x.test/a.mp4', 'video', NULL) IS NOT NULL
     OR public.issue_4572_cover_preview_url('https://x.test/a.mp4', 'video', 'https://x.test/b.mov') IS NOT NULL
     OR public.issue_4572_cover_preview_url('https://x.test/a.gif', 'gif', 'https://x.test/a.jpg') IS DISTINCT FROM 'https://x.test/a.gif'
     OR public.issue_4572_cover_preview_url('https://x.test/g.mp4?x=1', 'gif', 'https://x.test/g.jpg') IS DISTINCT FROM 'https://x.test/g.jpg'
     OR public.issue_4572_cover_preview_url('https://x.test/a.jpg', 'image', NULL) IS DISTINCT FROM 'https://x.test/a.jpg'
     OR public.issue_4572_cover_preview_type('https://x.test/a.jpg', 'image', NULL) IS DISTINCT FROM 'image' THEN
    RAISE EXCEPTION '#4572 cover preview rule self-check failed';
  END IF;
END;
$verify$;

COMMIT;
