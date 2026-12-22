-- Issue #4572 implementor contract (PostgreSQL 17, runs after full migration replay).
-- public.public_search_source_facts must hand the server-rendered public pages a
-- picture for every cover: a video cover's still frame (cover_media_poster_url),
-- never the video file. Image and gif covers are unchanged.
--
-- V1 event with a video cover            -> imageUrl = poster, imageType = 'image'
-- V2 brand with a video cover            -> imageUrl = poster, imageType = 'image'
-- V3 venue with a video cover            -> imageUrl = poster
-- V4 video cover with no poster          -> no imageUrl at all (never the .mp4)
-- V5 brand: video cover, no poster       -> falls back to the image profile photo
-- V6 image and gif covers                -> unchanged
-- V7 a "gif" whose URL is an .mp4        -> poster
-- V8 revert proof: the pre-#4572 body emits the .mp4 for V1 (so V1 fails on revert)
--
-- One transaction + ROLLBACK: no fixture survives, and V8's temporary
-- CREATE OR REPLACE of the production function is rolled back with everything else.

\set ON_ERROR_STOP on
BEGIN;

INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,created_at,updated_at)
VALUES ('45720000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000000',
        'authenticated','authenticated','owner-i4572@example.test','x',now(),now());
INSERT INTO public.creator_accounts(id) VALUES ('45720000-0000-4000-8000-000000000001');

INSERT INTO public.brands(id,account_id,name,slug,description,kind,claim_status,default_currency,pricing_currency,
                          cover_media_url,cover_media_type,cover_media_poster_url,profile_photo_url,profile_photo_type) VALUES
  ('45720000-0000-4000-8000-000000000010','45720000-0000-4000-8000-000000000001','I4572 Video Brand','i4572video',
   'A live brand whose cover is a video with a still frame.','popup','none','USD','usd',
   'https://cdn.example.test/brand/cover.mp4','video','https://cdn.example.test/brand/cover_poster.jpg',
   'https://cdn.example.test/brand/avatar.png','image'),
  ('45720000-0000-4000-8000-000000000011','45720000-0000-4000-8000-000000000001','I4572 Bare Video Brand','i4572bare',
   'A live brand whose video cover has no still frame yet.','popup','none','USD','usd',
   'https://cdn.example.test/bare/cover.mp4','video',NULL,
   'https://cdn.example.test/bare/avatar.png','image'),
  ('45720000-0000-4000-8000-000000000012','45720000-0000-4000-8000-000000000001','I4572 Gif Brand','i4572gif',
   'A live brand whose cover is an animated gif.','popup','none','USD','usd',
   'https://media.giphy.com/media/abc/giphy.gif','gif','https://cdn.example.test/gif/poster.jpg',NULL,NULL);

INSERT INTO public.events(id,brand_id,created_by,title,description,slug,event_type,visibility,status,timezone,is_online,city,theme,published_at,
                          cover_media_url,cover_media_type,cover_media_poster_url) VALUES
  ('45720000-0000-4000-8000-000000000100','45720000-0000-4000-8000-000000000010','45720000-0000-4000-8000-000000000001',
   'I4572 Video Night','An event with a video cover.','video-night','event','public','scheduled','UTC',false,'Lagos','{}',now(),
   'https://cdn.example.test/event/cover.mp4','video','https://cdn.example.test/event/cover_poster.jpg'),
  ('45720000-0000-4000-8000-000000000101','45720000-0000-4000-8000-000000000010','45720000-0000-4000-8000-000000000001',
   'I4572 Bare Video Night','An event whose video cover has no still yet.','bare-night','event','public','scheduled','UTC',false,'Lagos','{}',now(),
   'https://cdn.example.test/event/bare.webm','video',NULL),
  ('45720000-0000-4000-8000-000000000102','45720000-0000-4000-8000-000000000010','45720000-0000-4000-8000-000000000001',
   'I4572 Photo Night','An event with an image cover.','photo-night','event','public','scheduled','UTC',false,'Lagos','{}',now(),
   'https://cdn.example.test/event/photo.jpg','image','https://cdn.example.test/event/photo.jpg'),
  ('45720000-0000-4000-8000-000000000103','45720000-0000-4000-8000-000000000010','45720000-0000-4000-8000-000000000001',
   'I4572 Giphy Mp4 Night','A gif cover stored as a GIPHY mp4 rendition.','giphy-night','event','public','scheduled','UTC',false,'Lagos','{}',now(),
   'https://media.giphy.com/media/abc/giphy.mp4?cid=1','gif','https://cdn.example.test/event/giphy_poster.jpg'),
  ('45720000-0000-4000-8000-000000000104','45720000-0000-4000-8000-000000000010','45720000-0000-4000-8000-000000000001',
   'I4572 Video Trip','A trip with a video cover.','video-trip','trip','public','scheduled','UTC',false,'Lagos','{}',now(),
   'https://cdn.example.test/trip/cover.mov','video','https://cdn.example.test/trip/cover_poster.webp');

INSERT INTO public.venue_listings(id,brand_id,slug,name,city,country_code,lat,lng,venue_category,claim_status,
                                  cover_media_url,cover_media_type,cover_media_poster_url) VALUES
  ('45720000-0000-4000-8000-000000001000','45720000-0000-4000-8000-000000000010','roof','I4572 Roof','Lagos','NG',6.45,3.39,'restaurant','verified',
   'https://cdn.example.test/venue/cover.mp4','video','https://cdn.example.test/venue/cover_poster.jpg');

CREATE FUNCTION pg_temp.i4572_expect(p_label text, p_path text, p_kind text, p_url text, p_type text)
RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v jsonb := public.public_search_source_facts(p_path, p_kind);
BEGIN
  IF v->>'sourceState' IS DISTINCT FROM 'visible' THEN
    RAISE EXCEPTION 'ISSUE-4572 % FAIL: % is not visible: %', p_label, p_path, v;
  END IF;
  IF v->'facts'->>'imageUrl' IS DISTINCT FROM p_url OR v->'facts'->>'imageType' IS DISTINCT FROM p_type THEN
    RAISE EXCEPTION 'ISSUE-4572 % FAIL: % imageUrl/imageType = %/% expected %/%', p_label, p_path,
      v->'facts'->>'imageUrl', v->'facts'->>'imageType', p_url, p_type;
  END IF;
  IF (v->'facts')::text ~* '\.(mp4|webm|mov|m3u8)' THEN
    RAISE EXCEPTION 'ISSUE-4572 % FAIL: % facts still carry a video URL: %', p_label, p_path, v;
  END IF;
END;
$f$;

-- V1 / V2 / V3
SELECT pg_temp.i4572_expect('V1', '/e/i4572video/video-night', 'event',
  'https://cdn.example.test/event/cover_poster.jpg', 'image');
SELECT pg_temp.i4572_expect('V1-trip', '/t/i4572video/video-trip', 'trip',
  'https://cdn.example.test/trip/cover_poster.webp', 'image');
SELECT pg_temp.i4572_expect('V2', '/b/i4572video', 'brand',
  'https://cdn.example.test/brand/cover_poster.jpg', 'image');
SELECT pg_temp.i4572_expect('V3', '/b/i4572video/v/roof', 'venue',
  'https://cdn.example.test/venue/cover_poster.jpg', 'image');
-- V4: no still -> no picture (both keys stripped as NULL by jsonb_strip_nulls)
SELECT pg_temp.i4572_expect('V4', '/e/i4572video/bare-night', 'event', NULL, NULL);
-- V5
SELECT pg_temp.i4572_expect('V5', '/b/i4572bare', 'brand',
  'https://cdn.example.test/bare/avatar.png', 'image');
-- V6
SELECT pg_temp.i4572_expect('V6-image', '/e/i4572video/photo-night', 'event',
  'https://cdn.example.test/event/photo.jpg', 'image');
SELECT pg_temp.i4572_expect('V6-gif', '/b/i4572gif', 'brand',
  'https://media.giphy.com/media/abc/giphy.gif', 'gif');
-- V7
SELECT pg_temp.i4572_expect('V7', '/e/i4572video/giphy-night', 'event',
  'https://cdn.example.test/event/giphy_poster.jpg', 'image');

-- V8 revert proof: put the pre-#4572 event line back and V1 must see the .mp4.
DO $revert$
DECLARE
  v_fixed text := pg_get_functiondef('public.public_search_source_facts(text,text)'::regprocedure);
  v_reverted text;
  v jsonb;
BEGIN
  v_reverted := replace(v_fixed,
    $n$'imageUrl',public.issue_4572_cover_preview_url(e.cover_media_url,e.cover_media_type,e.cover_media_poster_url),'imageType',public.issue_4572_cover_preview_type(e.cover_media_url,e.cover_media_type,e.cover_media_poster_url),$n$,
    $o$'imageUrl',e.cover_media_url,'imageType',e.cover_media_type,$o$);
  IF v_reverted = v_fixed THEN
    RAISE EXCEPTION 'ISSUE-4572 V8 FAIL: the shipped event image line was not found, so revert cannot be proven';
  END IF;
  EXECUTE v_reverted;
  v := public.public_search_source_facts('/e/i4572video/video-night', 'event');
  IF v->'facts'->>'imageUrl' IS DISTINCT FROM 'https://cdn.example.test/event/cover.mp4' THEN
    RAISE EXCEPTION 'ISSUE-4572 V8 FAIL: the pre-#4572 body did not reproduce the video og:image: %', v;
  END IF;
  EXECUTE v_fixed;
END;
$revert$;

-- The reader stays service-only.
DO $acl$
BEGIN
  IF has_function_privilege('anon','public.public_search_source_facts(text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.public_search_source_facts(text,text)','EXECUTE')
     OR has_function_privilege('anon','public.issue_4572_cover_preview_url(text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'ISSUE-4572 ACL FAIL: a #4572 reader is directly executable by anon/authenticated';
  END IF;
END;
$acl$;

ROLLBACK;
