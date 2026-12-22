-- Issue #4572 tester adversarial contract (independent of the implementor's suite).
-- Angles: a video poster that is itself a video, mislabelled covers (type 'image'
-- but an .MP4 URL with query and fragment), a brand whose cover AND profile photo
-- are videos with no still, a venue video with no poster, a real gif event cover
-- unchanged, and the reader's security posture (SECURITY DEFINER, STABLE,
-- search_path, ACL with no anon/authenticated/PUBLIC) plus helper ACLs.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,created_at,updated_at)
VALUES ('45721111-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000000',
        'authenticated','authenticated','adv-i4572@example.test','x',now(),now());
INSERT INTO public.creator_accounts(id) VALUES ('45721111-0000-4000-8000-000000000001');

INSERT INTO public.brands(id,account_id,name,slug,description,kind,claim_status,default_currency,pricing_currency,
                          cover_media_url,cover_media_type,cover_media_poster_url,profile_photo_url,profile_photo_type) VALUES
  ('45721111-0000-4000-8000-000000000010','45721111-0000-4000-8000-000000000001','Adv4572 Brand','adv4572',
   'A brand for adversarial preview checks.','popup','none','USD','usd',
   'https://cdn.example.test/adv/cover.jpg','image',NULL,NULL,NULL),
  ('45721111-0000-4000-8000-000000000011','45721111-0000-4000-8000-000000000001','Adv4572 All Video','adv4572allvideo',
   'Cover and profile photo are both videos with no still.','popup','none','USD','usd',
   'https://cdn.example.test/adv/brand.mp4','video',NULL,
   'https://cdn.example.test/adv/avatar.mov','video'),
  ('45721111-0000-4000-8000-000000000012','45721111-0000-4000-8000-000000000001','Adv4572 Poster Video','adv4572postervideo',
   'Video cover whose poster is itself a video; image profile photo.','popup','none','USD','usd',
   'https://cdn.example.test/adv/brand2.mp4','video','https://cdn.example.test/adv/brand2_poster.mp4',
   'https://cdn.example.test/adv/avatar2.jpg','image');

INSERT INTO public.events(id,brand_id,created_by,title,description,slug,event_type,visibility,status,timezone,is_online,city,theme,published_at,
                          cover_media_url,cover_media_type,cover_media_poster_url) VALUES
  ('45721111-0000-4000-8000-000000000100','45721111-0000-4000-8000-000000000010','45721111-0000-4000-8000-000000000001',
   'Adv poster is mp4','Poster is a video.','poster-mp4','event','public','scheduled','UTC',false,'Lagos','{}',now(),
   'https://cdn.example.test/adv/e1.mp4','video','https://cdn.example.test/adv/e1_poster.MP4?v=2'),
  ('45721111-0000-4000-8000-000000000101','45721111-0000-4000-8000-000000000010','45721111-0000-4000-8000-000000000001',
   'Adv mislabelled','Type says image, URL is an mp4 with query and fragment.','mislabelled','event','public','scheduled','UTC',false,'Lagos','{}',now(),
   'https://cdn.example.test/adv/e2.MP4?token=abc#t=1','image','https://cdn.example.test/adv/e2_poster.png'),
  ('45721111-0000-4000-8000-000000000102','45721111-0000-4000-8000-000000000010','45721111-0000-4000-8000-000000000001',
   'Adv real gif','A real gif cover.','real-gif','event','public','scheduled','UTC',false,'Lagos','{}',now(),
   'https://media.example.test/adv/loop.gif','gif','https://cdn.example.test/adv/loop_poster.jpg'),
  ('45721111-0000-4000-8000-000000000103','45721111-0000-4000-8000-000000000010','45721111-0000-4000-8000-000000000001',
   'Adv m3u8','An HLS stream labelled video.','hls','event','public','scheduled','UTC',false,'Lagos','{}',now(),
   'https://cdn.example.test/adv/stream.m3u8','video','https://cdn.example.test/adv/stream_poster.webp');

INSERT INTO public.venue_listings(id,brand_id,slug,name,city,country_code,lat,lng,venue_category,claim_status,
                                  cover_media_url,cover_media_type,cover_media_poster_url) VALUES
  ('45721111-0000-4000-8000-000000001000','45721111-0000-4000-8000-000000000010','cellar','Adv Cellar','Lagos','NG',6.45,3.39,'restaurant','verified',
   'https://cdn.example.test/adv/venue.webm','video',NULL);

CREATE FUNCTION pg_temp.adv_expect(p_label text, p_path text, p_kind text, p_url text, p_type text)
RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v jsonb := public.public_search_source_facts(p_path, p_kind);
BEGIN
  IF v->>'sourceState' IS DISTINCT FROM 'visible' THEN
    RAISE EXCEPTION 'ADV-4572 % FAIL: % not visible: %', p_label, p_path, v;
  END IF;
  IF v->'facts'->>'imageUrl' IS DISTINCT FROM p_url OR v->'facts'->>'imageType' IS DISTINCT FROM p_type THEN
    RAISE EXCEPTION 'ADV-4572 % FAIL: % imageUrl/imageType = %/% expected %/%', p_label, p_path,
      v->'facts'->>'imageUrl', v->'facts'->>'imageType', p_url, p_type;
  END IF;
  IF coalesce(v->'facts'->>'imageUrl', '') ~* '\.(mp4|m4v|mov|qt|webm|m3u8|mpd)([?#]|$)' THEN
    RAISE EXCEPTION 'ADV-4572 % FAIL: % imageUrl is a video', p_label, p_path;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$f$;

-- A1 poster that is itself an mp4 (uppercase, with query) -> no picture
SELECT pg_temp.adv_expect('A1 poster-is-mp4', '/e/adv4572/poster-mp4', 'event', NULL, NULL);
-- A2 cover typed image but URL is an .MP4 with query+fragment -> the still
SELECT pg_temp.adv_expect('A2 mislabelled mp4', '/e/adv4572/mislabelled', 'event',
  'https://cdn.example.test/adv/e2_poster.png', 'image');
-- A3 real gif unchanged
SELECT pg_temp.adv_expect('A3 gif unchanged', '/e/adv4572/real-gif', 'event',
  'https://media.example.test/adv/loop.gif', 'gif');
-- A4 HLS stream -> still
SELECT pg_temp.adv_expect('A4 m3u8 -> still', '/e/adv4572/hls', 'event',
  'https://cdn.example.test/adv/stream_poster.webp', 'image');
-- A5 brand: video cover + video profile photo, no stills -> no picture (imageType falls back to 'image' label only)
DO $a5$
DECLARE v jsonb := public.public_search_source_facts('/b/adv4572allvideo', 'brand');
BEGIN
  IF v->'facts' ? 'imageUrl' THEN
    RAISE EXCEPTION 'ADV-4572 A5 FAIL: all-video brand still emits imageUrl %', v->'facts'->>'imageUrl';
  END IF;
  RAISE NOTICE 'PASS  A5 all-video brand emits no imageUrl (imageType=%)', v->'facts'->>'imageType';
END;
$a5$;
-- A6 brand: video cover whose poster is a video -> falls back to image profile photo
SELECT pg_temp.adv_expect('A6 brand poster-is-video -> profile photo', '/b/adv4572postervideo', 'brand',
  'https://cdn.example.test/adv/avatar2.jpg', 'image');
-- A7 venue video, no poster -> no picture
SELECT pg_temp.adv_expect('A7 venue video no poster', '/b/adv4572/v/cellar', 'venue', NULL, NULL);
-- A8 plain image brand unchanged
SELECT pg_temp.adv_expect('A8 image brand unchanged', '/b/adv4572', 'brand',
  'https://cdn.example.test/adv/cover.jpg', 'image');

-- A9 security posture of the reader and helpers
DO $acl$
DECLARE r record;
BEGIN
  SELECT p.prosecdef, p.provolatile, array_to_string(p.proconfig, ',') AS cfg,
         pg_get_userbyid(p.proowner) AS owner, p.proacl::text AS acl
    INTO r
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'public_search_source_facts';
  RAISE NOTICE 'INFO  public_search_source_facts secdef=% volatile=% cfg=% owner=% acl=%',
    r.prosecdef, r.provolatile, r.cfg, r.owner, r.acl;
  IF NOT r.prosecdef OR r.provolatile <> 's' OR r.cfg <> 'search_path=public, pg_temp' THEN
    RAISE EXCEPTION 'ADV-4572 A9 FAIL: reader posture drifted';
  END IF;
  IF r.acl ~ '(^|[{,])=' OR r.acl ~ 'anon=' OR r.acl ~ 'authenticated=' THEN
    RAISE EXCEPTION 'ADV-4572 A9 FAIL: reader granted to PUBLIC/anon/authenticated: %', r.acl;
  END IF;
  IF has_function_privilege('authenticated','public.issue_4572_cover_is_video(text,text)','EXECUTE')
     OR has_function_privilege('anon','public.issue_4572_cover_preview_type(text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.issue_4572_cover_preview_url(text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'ADV-4572 A9 FAIL: a helper is executable by anon/authenticated';
  END IF;
  -- service_role really can read a page through the reader
  SET LOCAL ROLE service_role;
  PERFORM public.public_search_source_facts('/b/adv4572', 'brand');
  RESET ROLE;
  RAISE NOTICE 'PASS  A9 reader SECURITY DEFINER/STABLE/search_path/ACL intact; helpers service-only; service_role reads';
END;
$acl$;

ROLLBACK;
