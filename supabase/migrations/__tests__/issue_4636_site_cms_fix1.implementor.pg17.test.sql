\set ON_ERROR_STOP on
-- #4636 fix 1: the QA FAIL defects (issue comment 7243900592), executable PostgreSQL 17 proof, after the replay.
--
-- F-1  P1-1 addresses are compared as the site routes them (site_path_normalise), a chain of deleted pages
--      longer than 5 is refused, and a redirect to a live page or Home is still fine.
-- F-2  P1-3 Restore loads an earlier version into the DRAFT (a new draft revision); the live version does not
--      move until a separate publish; a stale draft rev raises PT409; view-only staff cannot restore.
-- F-3  P1-4 an archived, unused library item is deleted for good (its row goes, the storage objects to remove
--      are returned); refused while a draft, a live page or a share picture uses it, or while not archived.
-- F-4  P1-4 library files with no row are listed as unfinished uploads and the meter's parts add up to its total.
-- F-5  P2-1 a converted page with no published block list: the draft count leaves the sections to the coded diff.
-- F-6  P3 the validators refuse control and bidi characters, duplicate block ids, unknown v:/p: names and
--      unknown page keys; they are no longer callable by signed-in users directly.
-- F-7  P3-5 nobody lists the site buckets anonymously; staff still can.
-- F-8  (fix 2, Retest 1 P1-A/P3-D) Storage deletes: never a registered item's file, an upload in its grace
--      period or another member's #4452 picture; yes for old unregistered files, released files, own pictures.
--      F-1 now also proves chains never grow (P3-C) and F-6 that site_validate_content is not callable (P3-A).
-- F-9  (fix 3, Retest 2) the storage helper answers "no" to non-editors (P3-E); %3F / %23 end the path (P3-F);
--      a release covers only the released file, for ten minutes (P4-B).
--
-- FAILS-ON-REVERT: restoring the raw split_part self-check in admin_site_page_delete fails F-1 (/f-self/ accepted);
-- making admin_site_page_restore_to_draft call site_page_put_live fails F-2 (live moves); removing
-- admin_site_media_delete fails F-3; dropping the duplicate-id check in site_sections_errors fails F-6.

CREATE OR REPLACE FUNCTION pg_temp.f_assert(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #4636 fix 1 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$a$;
CREATE OR REPLACE FUNCTION pg_temp.f_as(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$a$;
CREATE OR REPLACE FUNCTION pg_temp.f_err(p_sql text)
RETURNS jsonb LANGUAGE plpgsql AS $a$
DECLARE v_state text; v_msg text; v_detail text;
BEGIN
  EXECUTE p_sql;
  RETURN jsonb_build_object('state', 'ok');
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_detail = PG_EXCEPTION_DETAIL;
  RETURN jsonb_build_object('state', v_state, 'message', v_msg, 'detail', v_detail);
END
$a$;
CREATE OR REPLACE FUNCTION pg_temp.f_live(p_path text)
RETURNS text LANGUAGE plpgsql AS $a$
DECLARE v_key text;
BEGIN
  v_key := public.admin_site_page_create(p_path, 'F ' || p_path, 'story',
    '[{"type":"answer","version":1,"content":{"question":"Q?","answer":"A."}}]'::jsonb)->>'page_key';
  PERFORM public.admin_site_page_publish(v_key, 0, 'fix1');
  RETURN v_key;
END
$a$;
-- One block on 'about' as the current user: the error (or ok).
CREATE OR REPLACE FUNCTION pg_temp.f_sections(p_sections jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $a$
BEGIN
  RETURN pg_temp.f_err(format($$SELECT public.admin_site_page_save_draft('about', 0, %L::jsonb)$$, jsonb_build_object('sections', p_sections)));
END
$a$;

BEGIN;
DO $cols$ BEGIN
  -- Only a bare test database lacks these Supabase auth columns; never ALTER the real auth.users (not ours to own).
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'email_confirmed_at') THEN
    ALTER TABLE auth.users ADD COLUMN email_confirmed_at timestamptz;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'raw_user_meta_data') THEN
    ALTER TABLE auth.users ADD COLUMN raw_user_meta_data jsonb;
  END IF;
END $cols$;
DO $t$
DECLARE
  v_web    constant uuid := '46360000-0000-4000-f000-000000000001';
  v_growth constant uuid := '46360000-0000-4000-f000-000000000002';
  v_img    constant uuid := '46360000-0000-4000-f000-0000000000a1';
  v_orph   constant uuid := '46360000-0000-4000-f000-0000000000a2';
  v_fresh  constant uuid := '46360000-0000-4000-f000-0000000000a3';
  v_reg    constant uuid := '46360000-0000-4000-f000-0000000000a4';
  v_rel    constant uuid := '46360000-0000-4000-f000-0000000000a5';
  v_ok     jsonb := '{"type":"answer","version":1,"content":{"question":"Q?","answer":"A."}}'::jsonb;
  v jsonb; v_e jsonb; v_a text; v_b text; v_keys text[] := ARRAY[]::text[]; v_i integer; v_live integer; v_n bigint;
BEGIN
  INSERT INTO auth.users(id, email, email_confirmed_at, raw_user_meta_data) VALUES
    (v_web, 'f4636-web@mingla-fixture.org', now(), '{"full_name":"Fix"}'),
    (v_growth, 'f4636-growth@mingla-fixture.org', now(), '{}');
  INSERT INTO public.admin_team_members(email, role, status, accepted_at) VALUES
    ('f4636-web@mingla-fixture.org', 'website', 'active', now()), ('f4636-growth@mingla-fixture.org', 'growth', 'active', now());

  -- ── F-1: redirect addresses and chains ──
  PERFORM pg_temp.f_assert(public.site_path_normalise('/a/') = '/a' AND public.site_path_normalise('/./a/.') = '/a'
                       AND public.site_path_normalise('//a//b/') = '/a/b' AND public.site_path_normalise('/%61') = '/a'
                       AND public.site_path_normalise('/a%2Db?x=1#y') = '/a-b' AND public.site_path_normalise('/x/../a') = '/a'
                       AND public.site_path_normalise('/') = '/' AND public.site_path_normalise('/%E0') = '/%e0'
                       AND public.site_path_normalise('/A') = '/a' AND public.site_path_normalise('/r-b%2F') = '/r-b',
    'F-1 site_path_normalise reads an address as the site routes it (fix 2: lowercase)');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  v_a := pg_temp.f_live('/f-self');
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_page_delete(%L, '/f-self/')$$, v_a));
  PERFORM pg_temp.f_assert(v_e->>'state' = '22023' AND v_e->>'message' = 'redirect_to_self', 'F-1 /f-self/ is the page itself (redirect_to_self)');
  -- deleted pages, each sending visitors to the one before. Fix 2 (Retest 1 P3-C): every delete stores where
  -- visitors END UP and re-points pages that redirected to the deleted page, so the chain never grows: each
  -- deleted page sends visitors straight to live /f-chain-1, whatever order they were deleted in.
  FOR v_i IN 1 .. 8 LOOP v_keys := v_keys || pg_temp.f_live('/f-chain-' || v_i); END LOOP;
  FOR v_i IN 2 .. 8 LOOP
    v_e := pg_temp.f_err(format($$SELECT public.admin_site_page_delete(%L, %L)$$, v_keys[v_i], '/f-chain-' || (v_i - 1)));
    PERFORM pg_temp.f_assert(v_e->>'state' = 'ok', format('F-1 chain step %s is allowed', v_i));
  END LOOP;
  RESET ROLE;
  PERFORM pg_temp.f_assert((SELECT bool_and(redirect_to = '/f-chain-1') FROM public.site_custom_pages WHERE path ~ '^/f-chain-[2-8]$'),
    'F-1 every deleted page in the chain sends visitors straight to the live end (/f-chain-1)');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  -- head-first order (the retest's P3-C): /f-head-1 -> /f-head-2 (live), then /f-head-2 -> /f-head-3 re-points /f-head-1
  v_a := pg_temp.f_live('/f-head-1'); v_b := pg_temp.f_live('/f-head-2'); PERFORM pg_temp.f_live('/f-head-3');
  PERFORM public.admin_site_page_delete(v_a, '/f-head-2');
  PERFORM public.admin_site_page_delete(v_b, '/F-HEAD-3/');
  RESET ROLE;
  PERFORM pg_temp.f_assert((SELECT redirect_to FROM public.site_custom_pages WHERE path = '/f-head-1') = '/f-head-3'
                       AND (SELECT redirect_to FROM public.site_custom_pages WHERE path = '/f-head-2') = '/f-head-3',
    'F-1 deleting head-first re-points the earlier page to the new end, stored as the site routes it (/F-HEAD-3/ -> /f-head-3)');
  -- a chain left by older data (written straight into the table) still meets the five-hop cap
  UPDATE public.site_custom_pages SET redirect_to = '/f-chain-' || (substring(path FROM '[0-9]+$')::integer - 1) WHERE path ~ '^/f-chain-[2-8]$';
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_page_delete(%L, '/f-chain-8')$$, pg_temp.f_live('/f-chain-9')));
  PERFORM pg_temp.f_assert(v_e->>'message' = 'redirect_chain_too_long', 'F-1 an old seven-hop chain is refused past five hops');
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_page_delete(%L, '/f-chain-6')$$, v_keys[1]));
  PERFORM pg_temp.f_assert(v_e->>'state' = '22023' AND v_e->>'message' = 'redirect_loop', 'F-1 closing the chain into a loop is refused (redirect_loop)');
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_page_delete(%L, '/')$$, v_keys[1]));
  PERFORM pg_temp.f_assert(v_e->>'state' = 'ok', 'F-1 a redirect to Home is fine');

  -- ── F-2: restore loads the version into the draft ──
  v_a := pg_temp.f_live('/f-restore');                                                     -- live v1
  PERFORM public.admin_site_page_save_draft(v_a, 0, '{"sections":[{"type":"answer","version":1,"content":{"question":"Q2?","answer":"Version two."}}]}');
  PERFORM public.admin_site_page_publish(v_a, 1, 'v2');                                    -- live v2
  PERFORM public.admin_site_page_save_draft(v_a, 0, '{"sections":[{"type":"answer","version":1,"content":{"question":"Q3?","answer":"Work in progress."}}]}');
  v := public.admin_site_page_restore_to_draft(v_a, 1, 1);
  PERFORM pg_temp.f_assert((v->>'rev')::integer = 2 AND (v->>'restored_from')::integer = 1, 'F-2 restore makes a new draft revision (rev 2) from version 1');
  RESET ROLE;
  SELECT version INTO v_live FROM public.site_page_live WHERE page_key = v_a;
  PERFORM pg_temp.f_assert(v_live = 2, 'F-2 the live page stays at version 2 (nothing published)');
  PERFORM pg_temp.f_assert((SELECT d.content FROM public.site_page_drafts d WHERE d.page_key = v_a)
                           = (SELECT x.content FROM public.site_page_versions x WHERE x.page_key = v_a AND x.version = 1),
    'F-2 the draft now holds version 1''s content');
  PERFORM pg_temp.f_assert((SELECT count(*) FROM public.site_page_versions x WHERE x.page_key = v_a) = 2, 'F-2 no new version was made');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_page_restore_to_draft(%L, 1, 1)$$, v_a));
  PERFORM pg_temp.f_assert(v_e->>'state' = 'PT409', 'F-2 a stale draft rev raises PT409');
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_page_restore_to_draft(%L, 9, 2)$$, v_a));
  PERFORM pg_temp.f_assert(v_e->>'state' = 'P0002', 'F-2 an unknown version is P0002');
  v := public.admin_site_page_publish(v_a, 2, 'restored v1');
  PERFORM pg_temp.f_assert((v->>'version')::integer = 3, 'F-2 publishing the restored draft is its own step (v3)');
  PERFORM pg_temp.f_as(v_growth);
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_page_restore_to_draft(%L, 1, 0)$$, v_a));
  PERFORM pg_temp.f_assert(v_e->>'state' = '42501', 'F-2 view-only staff cannot restore');

  -- ── F-3: delete for good ──
  PERFORM pg_temp.f_as(v_web);
  INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES
    ('site-media', 'library/' || v_img || '.jpg', v_web, '{"size":"400000","mimetype":"image/jpeg"}'),
    ('site-media', 'library/' || v_img || '_thumb.jpg', v_web, '{"size":"20000","mimetype":"image/jpeg"}');
  PERFORM public.admin_site_media_register(v_img, 'image', 1600, 1000, NULL, 'A rooftop');
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_media_delete(%L)$$, v_img));
  PERFORM pg_temp.f_assert(v_e->>'message' = 'media_not_archived', 'F-3 an item must be archived before it is deleted');
  PERFORM public.admin_site_page_save_draft('about', 0, jsonb_build_object('sections', jsonb_build_array(
    jsonb_build_object('type', 'wideClip', 'version', 1, 'content', jsonb_build_object('media', 'm:' || v_img)))));
  PERFORM public.admin_site_media_archive(v_img);                                           -- only a draft uses it
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_media_delete(%L)$$, v_img));
  PERFORM pg_temp.f_assert(v_e->>'state' = 'PT409' AND v_e->>'message' = 'media_in_use' AND v_e->>'detail' LIKE '%"draft"%',
    'F-3 refused while a draft uses it (media_in_use names the draft)');
  PERFORM public.admin_site_page_discard_draft('about');
  PERFORM pg_temp.f_as(v_growth);
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_media_delete(%L)$$, v_img));
  PERFORM pg_temp.f_assert(v_e->>'state' = '42501', 'F-3 view-only staff cannot delete');
  PERFORM pg_temp.f_as(v_web);
  v := public.admin_site_media_delete(v_img);
  PERFORM pg_temp.f_assert((v->>'deleted')::boolean AND v->'objects' @> jsonb_build_array(
      jsonb_build_object('bucket', 'site-media', 'path', 'library/' || v_img || '.jpg'),
      jsonb_build_object('bucket', 'site-media', 'path', 'library/' || v_img || '_thumb.jpg')),
    'F-3 an archived, unused item is deleted and its two files are returned for removal');
  PERFORM pg_temp.f_assert(jsonb_array_length(public.admin_site_media_list(NULL, true, 200)) = 0, 'F-3 the row is gone');

  -- ── F-4: unfinished uploads and the meter ──
  -- Fix 2 (Retest 1 P1-A): an unregistered file is "unfinished" only after the grace period (or once a delete
  -- released it); a newer one may still be uploading, so it is counted separately and never listed.
  INSERT INTO storage.objects (bucket_id, name, owner, metadata, created_at) VALUES
    ('site-video', 'library/' || v_orph || '.mp4', v_web, '{"size":"3000","mimetype":"video/mp4"}', now() - interval '2 hours'),
    ('site-video', 'library/' || v_fresh || '.mp4', v_web, '{"size":"5000","mimetype":"video/mp4"}', now());
  v := public.admin_site_media_orphans();
  PERFORM pg_temp.f_assert(v @> jsonb_build_array(jsonb_build_object('bucket', 'site-video', 'path', 'library/' || v_orph || '.mp4', 'bytes', 3000))
                       AND v @> jsonb_build_array(jsonb_build_object('path', 'library/' || v_img || '.jpg'))
                       AND NOT v::text LIKE '%' || v_fresh || '%',
    'F-4 an old unregistered upload and the released files of the deleted item are listed; an upload still in its grace period is not');
  PERFORM pg_temp.f_assert(public.admin_site_media_orphans(true)::text LIKE '%' || v_fresh || '%', 'F-4 the recent list holds the upload in progress');
  v := public.admin_site_media_usage();
  PERFORM pg_temp.f_assert((v->>'library_bytes')::bigint + (v->>'archived_bytes')::bigint + (v->>'unfinished_bytes')::bigint
                           + (v->>'uploading_bytes')::bigint + (v->>'other_bytes')::bigint = (v->>'bytes')::bigint
                           AND (v->>'unfinished_bytes')::bigint >= 423000 AND (v->>'uploading_bytes')::bigint >= 5000,
    'F-4 the meter''s parts (library, archived, unfinished, uploading, other) add up to the storage total');
  PERFORM pg_temp.f_as(v_growth);
  PERFORM pg_temp.f_assert(jsonb_array_length(public.admin_site_media_orphans()) >= 3, 'F-4 view-only staff see the same list');

  -- ── F-8 (fix 2, Retest 1 P1-A / P3-D): what an editor may delete straight through Storage ──
  RESET ROLE;   -- fixtures written as the owner (the insert policies are proven elsewhere)
  INSERT INTO storage.objects (bucket_id, name, owner, metadata, created_at) VALUES
    ('site-media', 'library/' || v_reg || '.jpg', v_web, '{"size":"100","mimetype":"image/jpeg"}', now() - interval '3 hours'),
    ('site-media', 'library/' || v_reg || '_thumb.jpg', v_web, '{"size":"10","mimetype":"image/jpeg"}', now() - interval '3 hours'),
    ('site-media', v_growth || '/forms/someone-else.jpg', v_growth, '{"size":"10","mimetype":"image/jpeg"}', now() - interval '3 hours'),
    ('site-media', v_web || '/forms/mine.jpg', v_web, '{"size":"10","mimetype":"image/jpeg"}', now() - interval '3 hours');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  PERFORM set_config('storage.allow_delete_query', 'true', true);   -- what the Storage API sets; RLS then decides
  PERFORM public.admin_site_media_register(v_reg, 'image', 10, 10, NULL, 'Registered and in use');
  WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = 'library/' || v_reg || '.jpg' RETURNING 1) SELECT count(*) INTO v_n FROM d;
  PERFORM pg_temp.f_assert(v_n = 0, 'F-8 an editor cannot delete a REGISTERED item''s file through Storage (S-1)');
  WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-video' AND name = 'library/' || v_fresh || '.mp4' RETURNING 1) SELECT count(*) INTO v_n FROM d;
  PERFORM pg_temp.f_assert(v_n = 0, 'F-8 nor an unregistered upload still in its grace period (S-3)');
  WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = v_growth || '/forms/someone-else.jpg' RETURNING 1) SELECT count(*) INTO v_n FROM d;
  PERFORM pg_temp.f_assert(v_n = 0, 'F-8 nor another staff member''s #4452 page picture (P3-D)');
  WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = v_web || '/forms/mine.jpg' RETURNING 1) SELECT count(*) INTO v_n FROM d;
  PERFORM pg_temp.f_assert(v_n = 1, 'F-8 an editor still removes their own #4452 page picture');
  WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-video' AND name = 'library/' || v_orph || '.mp4' RETURNING 1) SELECT count(*) INTO v_n FROM d;
  PERFORM pg_temp.f_assert(v_n = 1, 'F-8 an unregistered upload older than the grace period can be deleted');
  WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name LIKE 'library/' || v_img || '%' RETURNING 1) SELECT count(*) INTO v_n FROM d;
  PERFORM pg_temp.f_assert(v_n = 2, 'F-8 the files admin_site_media_delete released go at once');
  -- the stale-list race (S-2): a file listed as unfinished is registered before the delete arrives
  RESET ROLE;
  UPDATE storage.objects SET created_at = now() - interval '2 hours' WHERE bucket_id = 'site-video' AND name = 'library/' || v_fresh || '.mp4';
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  PERFORM pg_temp.f_assert(public.admin_site_media_orphans()::text LIKE '%' || v_fresh || '%', 'F-8 (S-2) the old upload is listed as unfinished');
  INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES
    ('site-media', 'library/' || v_fresh || '_poster.jpg', v_web, '{"size":"10","mimetype":"image/jpeg"}');
  PERFORM public.admin_site_media_register(v_fresh, 'video', 640, 360, 3.5, 'Finished after all');
  WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-video' AND name = 'library/' || v_fresh || '.mp4' RETURNING 1) SELECT count(*) INTO v_n FROM d;
  PERFORM pg_temp.f_assert(v_n = 0, 'F-8 (S-2) a delete from the stale list cannot remove it once registered');

  -- ── F-5: a never-published converted page ──
  PERFORM pg_temp.f_as(v_web);
  PERFORM public.admin_site_page_save_draft('about', 0, jsonb_build_object('sections', jsonb_build_array(v_ok)));
  v := public.admin_site_page_create_preview_token('about', jsonb_build_object('sections', jsonb_build_array(v_ok)));
  RESET ROLE;
  SET LOCAL ROLE anon;
  v := public.site_public_preview(v->>'token');
  PERFORM pg_temp.f_assert((v->>'changes')::integer = 0 AND (v->>'coded_baseline')::boolean,
    'F-5 the preview leaves the block list to the coded-sections diff (not "N changes" against nothing)');
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  v := public.admin_site_pages_state();
  PERFORM pg_temp.f_assert(EXISTS (SELECT 1 FROM jsonb_array_elements(v) x WHERE x->>'page_key' = 'about'
                             AND (x->'draft'->>'changes')::integer = 0 AND (x->'draft'->>'coded_baseline')::boolean),
    'F-5 the Admin list says the same');
  PERFORM public.admin_site_page_discard_draft('about');

  -- ── F-6: validators ──
  v_e := pg_temp.f_sections(jsonb_build_array(jsonb_set(v_ok, '{content,answer}', to_jsonb(E'Line\u0007bell'::text))));
  PERFORM pg_temp.f_assert(v_e->>'state' = '22023' AND v_e->>'detail' LIKE '%control or text-direction%', 'F-6 a control character is refused');
  v_e := pg_temp.f_sections(jsonb_build_array(jsonb_set(v_ok, '{content,answer}', to_jsonb(E'Pay \u202Eevil'::text))));
  PERFORM pg_temp.f_assert(v_e->>'state' = '22023' AND v_e->>'detail' LIKE '%control or text-direction%', 'F-6 a bidi override is refused');
  v_e := pg_temp.f_sections(jsonb_build_array(v_ok || '{"id":"same"}', v_ok || '{"id":"same"}'));
  PERFORM pg_temp.f_assert(v_e->>'state' = '22023' AND v_e->>'detail' LIKE '%duplicate_block_id%', 'F-6 two sections with one id are refused');
  v_e := pg_temp.f_sections('[{"type":"wideClip","version":1,"content":{"media":"v:not-a-real-clip"}}]');
  PERFORM pg_temp.f_assert(v_e->>'state' = '22023' AND v_e->>'detail' LIKE '%not one of the site''s clips%', 'F-6 an unknown clip name is refused');
  v_e := pg_temp.f_sections('[{"type":"wideClip","version":1,"content":{"media":"p:nope"}}]');
  PERFORM pg_temp.f_assert(v_e->>'state' = '22023', 'F-6 an unknown photo name is refused');
  v_e := pg_temp.f_sections('[{"type":"wideClip","version":1,"content":{"media":"v:amb-about"}}]');
  PERFORM pg_temp.f_assert(v_e->>'state' = 'ok', 'F-6 a real clip (v:amb-about) is fine');
  PERFORM public.admin_site_page_discard_draft('about');
  v_e := pg_temp.f_err($$SELECT public.admin_site_page_save_draft('zz-not-a-page', 0, '{"blocks":[]}'::jsonb)$$);
  PERFORM pg_temp.f_assert(v_e->>'state' = '22023' AND v_e->>'detail' LIKE '%unknown_page%', 'F-6 an unknown page key cannot be saved');
  v_e := pg_temp.f_err($$SELECT public.admin_site_page_create_preview_token('zz-not-a-page', '{"blocks":[]}'::jsonb)$$);
  PERFORM pg_temp.f_assert(v_e->>'state' = '22023', 'F-6 nor previewed');
  v_e := pg_temp.f_err($$SELECT public.admin_site_page_save_draft('schedule', 0, '{"blocks":[]}'::jsonb)$$);
  PERFORM pg_temp.f_assert(v_e->>'state' = 'ok', 'F-6 a real coded page (schedule) still saves its #4452 spots');
  -- (Checked by privilege, not by a call: a call without EXECUTE crashes some local pg17 images.)
  PERFORM pg_temp.f_assert(NOT has_function_privilege('authenticated', 'public.site_sections_errors(jsonb)', 'EXECUTE')
                       AND NOT has_function_privilege('authenticated', 'public.site_block_errors(jsonb, jsonb)', 'EXECUTE')
                       AND NOT has_function_privilege('authenticated', 'public.site_media_uses(uuid)', 'EXECUTE')
                       AND NOT has_function_privilege('anon', 'public.admin_site_media_delete(uuid)', 'EXECUTE')
                       AND has_function_privilege('authenticated', 'public.admin_site_media_delete(uuid)', 'EXECUTE')
                       AND NOT has_function_privilege('authenticated', 'public.site_validate_content(text, jsonb)', 'EXECUTE')
                       AND NOT has_function_privilege('anon', 'public.site_validate_content(text, jsonb)', 'EXECUTE'),
    'F-6 signed-in users cannot call the library-reading validators directly; anon cannot delete');

  -- ── F-7: no anonymous listing of the site buckets ──
  RESET ROLE;
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_n FROM storage.objects WHERE bucket_id IN ('site-media', 'site-video');
  PERFORM pg_temp.f_assert(v_n = 0, 'F-7 anon lists nothing in site-media or site-video');
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_growth);
  SELECT count(*) INTO v_n FROM storage.objects WHERE bucket_id IN ('site-media', 'site-video');
  PERFORM pg_temp.f_assert(v_n >= 3, 'F-7 staff still list the library files');

  -- ── F-9 (fix 3, Retest 2 comment 7244991777) ──
  -- P3-E: the storage helper is no "is this id registered?" oracle for anyone but editors.
  PERFORM pg_temp.f_assert(NOT public.site_media_storage_deletable('site-media', 'library/' || v_reg || '.jpg', now() - interval '1 day')
                       AND NOT public.site_media_storage_deletable('site-media', 'library/' || gen_random_uuid() || '.jpg', now() - interval '1 day'),
    'F-9 view-only staff get the same "no" for a registered and a made-up library id (P3-E)');
  PERFORM pg_temp.f_as(v_web);
  PERFORM pg_temp.f_assert(NOT public.site_media_storage_deletable('site-media', 'library/' || v_reg || '.jpg', now() - interval '1 day')
                       AND public.site_media_storage_deletable('site-media', 'library/' || gen_random_uuid() || '.jpg', now() - interval '1 day'),
    'F-9 control: for an editor the helper still tells a registered file from an old unregistered one');
  -- P3-F: a decoded ? or # ends the path, so /x%3Fy is /x.
  PERFORM pg_temp.f_assert(public.site_path_normalise('/r-q%3Fx') = '/r-q' AND public.site_path_normalise('/r-q%23top') = '/r-q'
                       AND public.site_path_normalise('/r-q%3F') = '/r-q', 'F-9 %3F and %23 end the path once decoded (P3-F)');
  v_a := pg_temp.f_live('/f9-q');
  v_e := pg_temp.f_err(format($$SELECT public.admin_site_page_delete(%L, '/f9-q%%3Fx')$$, v_a));
  PERFORM pg_temp.f_assert(v_e->>'message' = 'redirect_to_self', 'F-9 /f9-q redirecting to /f9-q%3Fx is refused as a self-redirect (P3-F)');
  -- P4-B: a release covers the released file for a few minutes, never a file uploaded again to that path.
  RESET ROLE;
  INSERT INTO storage.objects (bucket_id, name, owner, metadata, created_at) VALUES
    ('site-media', 'library/' || v_rel || '.jpg', v_web, '{"size":"10","mimetype":"image/jpeg"}', now() - interval '5 minutes'),
    ('site-media', 'library/' || v_rel || '_thumb.jpg', v_web, '{"size":"10","mimetype":"image/jpeg"}', now() - interval '5 minutes');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  PERFORM public.admin_site_media_register(v_rel, 'image', 10, 10, NULL, 'Released then re-uploaded');
  PERFORM public.admin_site_media_archive(v_rel);
  PERFORM public.admin_site_media_delete(v_rel);
  RESET ROLE;
  -- the same path uploaded again (a new object) straight after the release
  UPDATE storage.objects SET created_at = now() WHERE bucket_id = 'site-media' AND name = 'library/' || v_rel || '.jpg';
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = 'library/' || v_rel || '.jpg' RETURNING 1) SELECT count(*) INTO v_n FROM d;
  PERFORM pg_temp.f_assert(v_n = 0, 'F-9 a file uploaded again to a released path is not instantly deletable (P4-B)');
  RESET ROLE;
  UPDATE public.site_media_released SET released_at = now() - interval '11 minutes' WHERE path = 'library/' || v_rel || '_thumb.jpg';
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.f_as(v_web);
  WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = 'library/' || v_rel || '_thumb.jpg' RETURNING 1) SELECT count(*) INTO v_n FROM d;
  PERFORM pg_temp.f_assert(v_n = 0, 'F-9 a release expires after its window: the (young) released file then waits for the grace period (P4-B)');
  RESET ROLE;
END
$t$;
ROLLBACK;
