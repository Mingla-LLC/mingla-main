\set ON_ERROR_STOP on
-- #4636 tester (independent QA pass): the website CMS address and redirect graph, PostgreSQL 17, after the replay.
-- A different angle from both implementor files (which test one page at a time): what a deleted page's
-- redirect does to the WHOLE site graph, and addresses that only look different to the database.
--
-- T-1  address shapes a browser or Next.js would normalise must be refused as addresses: case, trailing
--      slash, //, unicode look-alikes, percent-encoding, dots, whitespace (else they dodge the reserved list).
-- T-2  a deleted page's redirect never leaves the site: protocol-relative, backslash, scheme, userinfo.
-- T-3  a deleted page cannot redirect to ITSELF through a spelling the browser or Next.js normalises back to
--      its own address (/a/ -> 308 /a, /./a, /a/., %-encoded letters, //): that is an endless 308 loop.
-- T-4  two deleted pages cannot redirect to each other (A -> /b, B -> /a), in either order: endless 308 loop.
-- T-5  storage library paths: no folder, extension or bucket swap outside library/<uuid>(.jpg|_thumb.jpg|
--      _poster.jpg) in site-media and library/<uuid>.mp4 in site-video, even for an editor.
--
-- Every check runs; failures are collected and raised together at the end, so the output lists them all.
-- FAILS-ON-REVERT: T-3 and T-4 fail on 81eb7e010e (admin_site_page_delete only compares the raw redirect
-- with the page's own path, migration 20281208004636 line 958). They pass once the delete RPC refuses
-- normalised self-redirects and redirect cycles. Removing the address regex in site_custom_path_error
-- fails T-1; removing the library path regex in issue_4636_site_media_library_insert fails T-5.

CREATE OR REPLACE FUNCTION pg_temp.t_as(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$a$;
CREATE OR REPLACE FUNCTION pg_temp.t_err(p_sql text)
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
CREATE OR REPLACE FUNCTION pg_temp.t_check(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF COALESCE(p_ok, false) THEN RAISE NOTICE 'PASS  %', p_label;
  ELSE RAISE NOTICE 'FAIL  %', p_label; INSERT INTO t_fail VALUES (p_label); END IF;
END
$a$;
-- A fresh published staff page at p_path (as the current editor); returns its key.
CREATE OR REPLACE FUNCTION pg_temp.t_live(p_path text)
RETURNS text LANGUAGE plpgsql AS $a$
DECLARE v_key text;
BEGIN
  v_key := public.admin_site_page_create(p_path, 'T ' || p_path, 'story',
    '[{"type":"answer","version":1,"content":{"question":"Q?","answer":"A."}}]'::jsonb)->>'page_key';
  PERFORM public.admin_site_page_publish(v_key, 0, 'tester');
  RETURN v_key;
END
$a$;

BEGIN;
CREATE TEMP TABLE t_fail (label text) ON COMMIT DROP;
GRANT ALL ON t_fail TO authenticated;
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
  v_web constant uuid := '46360000-0000-4000-b000-000000000001';
  v_e jsonb; v text; v_a text; v_b text; v_c text; v_status text; v_i integer; v_path text;
BEGIN
  INSERT INTO auth.users(id, email, email_confirmed_at, raw_user_meta_data)
  VALUES (v_web, 't4636-web@mingla-fixture.org', now(), '{"full_name":"Tester"}');
  INSERT INTO public.admin_team_members(email, role, status, accepted_at)
  VALUES ('t4636-web@mingla-fixture.org', 'website', 'active', now());
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_web);
  PERFORM pg_temp.t_check(public.forms_can_edit(), 'control: the website role edits');

  -- ── T-1: addresses that only look different to the database ──
  FOREACH v IN ARRAY ARRAY['/Host', '/HOST', '/host/', '//host', '/host//', '/h%6Fst', '/%68ost', '/host%2Fx',
                           E'/hоst', E'/ho​st', '/ host', '/host ', '/./host', '/host/.', '/a/../host',
                           '/host?x=1', '/host#x', '/host;x', '/blog/', '/API', '/Site-Preview/x'] LOOP
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_create(%L, 'X', 'blank', NULL)$$, v));
    PERFORM pg_temp.t_check(v_e->>'state' <> 'ok', format('T-1 %s is refused as an address (%s)', v, v_e->>'message'));
  END LOOP;

  -- ── T-2: a redirect never leaves the site ──
  v_a := pg_temp.t_live('/t-out');
  FOREACH v IN ARRAY ARRAY['//evil.example', '/\evil.example', E'/\\evil.example', 'https://evil.example',
                           'HTTPS://evil.example', 'javascript:alert(1)', ' /x', '/x y', E'/x\nLocation: //evil.example',
                           '@evil.example', 'evil.example', '/..', '/x/../../y'] LOOP
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, %L)$$, v_a, v));
    PERFORM pg_temp.t_check(v_e->>'state' = '22023', format('T-2 redirect %s is refused (%s)', v, COALESCE(v_e->>'message', 'accepted')));
  END LOOP;

  -- ── T-3: no self-redirect through a spelling the browser or Next.js normalises back ──
  FOR v_i IN 1 .. 9 LOOP
    v_path := '/t-self-' || v_i;
    v := (ARRAY[v_path, v_path || '/', v_path || '//', '/.' || v_path, v_path || '/.',
                '/%74' || substr(v_path, 3), replace(v_path, '-', '%2D'), v_path || '?x=1', v_path || '#top'])[v_i];
    v_b := pg_temp.t_live(v_path);
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, %L)$$, v_b, v));
    PERFORM pg_temp.t_check(v_e->>'state' = '22023', format('T-3 %s redirecting to itself as %s is refused (%s)', v_path, v, COALESCE(v_e->>'message', 'accepted')));
  END LOOP;

  -- ── T-4: no redirect cycles between deleted pages ──
  v_a := pg_temp.t_live('/t-loop-a');
  v_b := pg_temp.t_live('/t-loop-b');
  v_c := pg_temp.t_live('/t-loop-c');
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, '/t-loop-b')$$, v_a));
  PERFORM pg_temp.t_check(v_e->>'state' = 'ok', 'T-4 control: A redirects to a live page B');
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, '/t-loop-a')$$, v_b));
  PERFORM pg_temp.t_check(v_e->>'state' = '22023', format('T-4 B -> /t-loop-a while A -> /t-loop-b is refused (%s)', COALESCE(v_e->>'message', 'accepted')));
  RESET ROLE;
  SELECT status INTO v_status FROM public.site_custom_pages WHERE page_key = v_b;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_web);
  PERFORM pg_temp.t_check(v_status = 'live', 'T-4 the refused page B stays live');
  -- a three-page cycle: B -> /t-loop-c, C -> /t-loop-a (A already -> /t-loop-b)
  IF v_status = 'live' THEN
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, '/t-loop-c')$$, v_b));
    PERFORM pg_temp.t_check(v_e->>'state' = 'ok', 'T-4 control: a chain A -> B -> C (live) is allowed');
  END IF;
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, '/t-loop-a')$$, v_c));
  PERFORM pg_temp.t_check(v_e->>'state' = '22023', format('T-4 closing a three-page cycle is refused (%s)', COALESCE(v_e->>'message', 'accepted')));

  -- ── T-5: storage library paths, even for an editor ──
  FOREACH v IN ARRAY ARRAY['site-media:library/' || gen_random_uuid() || '.png',
                           'site-media:library/' || gen_random_uuid() || '.jpg.html',
                           'site-media:library/x/' || gen_random_uuid() || '.jpg',
                           'site-media:library/../' || gen_random_uuid() || '.jpg',
                           'site-media:Library/' || gen_random_uuid() || '.jpg',
                           'site-media:library/' || upper(gen_random_uuid()::text) || '.jpg',
                           'site-media:library/' || gen_random_uuid() || '_thumb.png',
                           'site-media:library/' || gen_random_uuid() || '.mp4',
                           'site-media:pages/' || gen_random_uuid() || '.jpg',
                           'site-video:library/' || gen_random_uuid() || '_poster.jpg',
                           'site-video:library/' || gen_random_uuid() || '.mov',
                           'site-video:library/' || gen_random_uuid() || '.jpg',
                           'site-video:' || gen_random_uuid() || '.mp4'] LOOP
    v_e := pg_temp.t_err(format($$INSERT INTO storage.objects (bucket_id, name, owner) VALUES (%L, %L, %L)$$,
                                split_part(v, ':', 1), split_part(v, ':', 2), v_web));
    PERFORM pg_temp.t_check(v_e->>'state' = '42501', format('T-5 %s is refused (%s)', regexp_replace(v, '[0-9a-fA-F-]{36}', '<uuid>'), COALESCE(v_e->>'message', 'accepted')));
  END LOOP;
  v_e := pg_temp.t_err(format($$INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('site-media', %L, %L)$$,
                              'library/' || gen_random_uuid() || '.jpg', v_web));
  PERFORM pg_temp.t_check(v_e->>'state' = 'ok', 'T-5 control: an editor uploads library/<uuid>.jpg');
  RESET ROLE;

  IF EXISTS (SELECT 1 FROM t_fail) THEN
    RAISE EXCEPTION 'issue #4636 tester redirects FAIL (%): %', (SELECT count(*) FROM t_fail), (SELECT string_agg(label, ' | ') FROM t_fail);
  END IF;
END
$t$;
-- ── Retest 1 (fix 1, 8f3f6e5565): a fresh angle on the new surfaces ──
-- T-6  redirect spellings the fix's normaliser must fold: %2F/%2f, %5C (backslash), encoded dots, mixed hex case;
--      chains built by deleting pages in different orders never close a loop.
-- T-7  restore_to_draft: editors only; only the page's own version; the draft revision is honoured (PT409).
-- T-8  delete for good: refused while live, a draft (any spelling of the id) or a share picture uses the item;
--      editors only; the orphan list never names a registered item's files.
-- T-9  a non-staff signed-in user cannot learn whether a library item exists (validator probe).
-- T-10 the storage layer: an editor's direct DELETE cannot remove a registered item's file or an upload in progress.
-- FAILS at 8f3f6e5565 (Retest 1): T-9 (site_validate_content is SECURITY DEFINER and granted to authenticated by
-- #4452, so the P3-2 revoke is bypassed) and T-10 x2 (issue_4452_site_media_editor_delete and
-- issue_4636_site_video_editor_delete let any editor delete any object in the two buckets). T-6..T-8 pass.
-- T-11 (Retest 2, 0d35e7b318): the new storage DELETE policy and "released" mark (no forging, no backdating, no
--      non-editor use, a released path registered again is protected), the policy helper as a registered-id
--      oracle, and %3F / %23 self-redirects. FAILS at 0d35e7b318: the oracle (site_media_storage_deletable is
--      granted to authenticated and answers for anyone) and the three %3F / %23 self-redirects (the normaliser
--      decodes them into the path, so '/a%3Fx' is stored as the self-redirect '/a?x').
-- T-12 (Retest 3, 6f29d7941f): more ?/# spellings (lowercase hex, double-encoded, NUL, bad UTF-8, ; and \), the
--      one-shot 10-minute release (a new upload at a released path, an expired release) and view-only probing.
DO $t2$
DECLARE
  v_web constant uuid := '46360000-0000-4000-b000-000000000001';
  v_grow constant uuid := '46360000-0000-4000-b000-000000000002';
  v_str constant uuid := '46360000-0000-4000-b000-000000000003';
  v_img uuid := gen_random_uuid();
  v_img2 uuid := gen_random_uuid();
  v_e jsonb; v jsonb; s text; v_a text; v_b text; v_c text; v_x text; v_y text; v_i integer; v_keys text[] := ARRAY[]::text[];
  v_hops integer; v_cur text; v_live integer;
BEGIN
  INSERT INTO auth.users(id, email, email_confirmed_at, raw_user_meta_data) VALUES
    (v_grow, 't4636-grow@mingla-fixture.org', now(), '{"full_name":"Viewer"}'),
    (v_str, 't4636-str@mingla-fixture.org', now(), '{"full_name":"Stranger"}');
  INSERT INTO public.admin_team_members(email, role, status, accepted_at)
  VALUES ('t4636-grow@mingla-fixture.org', 'growth', 'active', now());
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_web);

  -- ── T-6: new spellings of the page's own address ──
  FOR v_i IN 1 .. 9 LOOP
    s := '/t6-self-' || v_i;
    v := to_jsonb((ARRAY[s || '%2F', s || '%2f', '/%2F' || substr(s, 2), '/%5C' || substr(s, 2), s || '/%2E',
                         '/x/%2e%2e' || s, '/%2E%2E' || s, '/%54' || substr(s, 3), replace(s, 't6', '%74%36')])[v_i]);
    v_a := pg_temp.t_live(s);
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, %L)$$, v_a, v #>> '{}'));
    -- Fix 2 (Retest 1 P3-B, coordinator-directed) changed the case rule this control pinned: addresses are now
    -- compared and redirected lowercase (every staff address and coded route is lowercase, so /R-B lands on
    -- /r-b instead of a 404). %54 ("T") is therefore the page itself and is refused like the other spellings.
    IF v_i = 8 THEN
      PERFORM pg_temp.t_check(v_e->>'state' = '22023' AND v_e->>'message' = 'redirect_to_self',
        format('T-6 %s -> %s (capital T) is the page itself since fix 2 (lowercase addresses)', s, v #>> '{}'));
    ELSE
      PERFORM pg_temp.t_check(v_e->>'state' = '22023' AND v_e->>'message' IN ('redirect_to_self', 'bad_redirect'),
        format('T-6 %s redirecting to itself as %s is refused (%s)', s, v #>> '{}', COALESCE(v_e->>'message', 'accepted')));
    END IF;
  END LOOP;
  -- the same loop through another deleted page, spelt differently on each side
  v_a := pg_temp.t_live('/t6-x'); v_b := pg_temp.t_live('/t6-y');
  PERFORM public.admin_site_page_delete(v_a, '/t6-y%2F?from=x');
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, '/%%74%%36-x/.')$$, v_b));
  PERFORM pg_temp.t_check(v_e->>'message' = 'redirect_loop', format('T-6 A -> /t6-y%%2F, B -> /%%74%%36-x/. is a loop (%s)', COALESCE(v_e->>'message', 'accepted')));
  -- deletion order: head first (A->B, then B->C, ...) and tail first must both leave no loop
  FOR v_i IN 1 .. 8 LOOP v_keys := v_keys || pg_temp.t_live('/t6-h' || v_i); END LOOP;
  FOR v_i IN 1 .. 7 LOOP
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, %L)$$, v_keys[v_i], '/t6-h' || (v_i + 1)));
  END LOOP;
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, '/t6-h1')$$, v_keys[8]));
  PERFORM pg_temp.t_check(v_e->>'state' = '22023', format('T-6 closing an 8-page chain built head first is refused (%s)', COALESCE(v_e->>'message', 'accepted')));
  -- INFO only: how long a chain head-first deletion leaves (the delete check walks downstream only; the site sends > 5 hops to Home)
  RESET ROLE;
  v_cur := '/t6-h1'; v_hops := 0;
  LOOP
    SELECT redirect_to INTO v_x FROM public.site_custom_pages WHERE path = v_cur AND status = 'unpublished';
    EXIT WHEN NOT FOUND OR v_hops > 20;
    v_hops := v_hops + 1; v_cur := public.site_path_normalise(v_x);
  END LOOP;
  RAISE NOTICE 'INFO  T-6 head-first deletion left a % hop chain from /t6-h1 (the delete RPC caps 5 only downstream)', v_hops;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_web);
  v_keys := ARRAY[]::text[];
  FOR v_i IN 1 .. 3 LOOP v_keys := v_keys || pg_temp.t_live('/t6-t' || v_i); END LOOP;
  PERFORM public.admin_site_page_delete(v_keys[3], '/t6-t1');                        -- tail first: C -> A (A live)
  PERFORM public.admin_site_page_delete(v_keys[2], '/t6-t3');                        -- B -> C
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, '/t6-t2/')$$, v_keys[1]));
  PERFORM pg_temp.t_check(v_e->>'message' = 'redirect_loop', format('T-6 tail-first A -> /t6-t2/ closing C -> A, B -> C is refused (%s)', COALESCE(v_e->>'message', 'accepted')));

  -- ── T-7: restore_to_draft ──
  v_x := pg_temp.t_live('/t7-x');                                                    -- X v1
  PERFORM public.admin_site_page_save_draft(v_x, 0, '{"sections":[{"type":"answer","version":1,"content":{"question":"X2?","answer":"X two."}}]}');
  PERFORM public.admin_site_page_publish(v_x, 1, 'x2');                               -- X v2
  PERFORM public.admin_site_page_save_draft(v_x, 0, '{"sections":[{"type":"answer","version":1,"content":{"question":"X3?","answer":"X three."}}]}');
  PERFORM public.admin_site_page_publish(v_x, 2, 'x3');                               -- X v3
  v_y := pg_temp.t_live('/t7-y');                                                    -- Y v1 only
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_restore_to_draft(%L, 3, 0)$$, v_y));
  PERFORM pg_temp.t_check(v_e->>'state' = 'P0002', format('T-7 Y cannot load X''s version 3 (%s)', COALESCE(v_e->>'message', 'accepted')));
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_restore_to_draft(%L, 1, 5)$$, v_y));
  PERFORM pg_temp.t_check(v_e->>'state' = 'PT409', 'T-7 no draft yet but expected_rev 5 is PT409');
  v := public.admin_site_page_restore_to_draft(v_x, 1, 0);
  PERFORM pg_temp.t_check((v->>'rev')::integer = 1, 'T-7 control: X v1 loads into a fresh draft (rev 1)');
  FOREACH v_i IN ARRAY ARRAY[0, 2, -1] LOOP
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_restore_to_draft(%L, 2, %s)$$, v_x, v_i));
    PERFORM pg_temp.t_check(v_e->>'state' = 'PT409', format('T-7 a draft at rev 1 refuses expected_rev %s (PT409)', v_i));
  END LOOP;
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_restore_to_draft(%L, 2, NULL)$$, v_x));
  PERFORM pg_temp.t_check(v_e->>'state' = 'PT409', 'T-7 a draft at rev 1 refuses expected_rev NULL (PT409)');
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_restore_to_draft(%L, 1, 0)$$, 'about'));
  PERFORM pg_temp.t_check(v_e->>'state' = 'P0002', 'T-7 a page with no versions has nothing to restore (P0002)');
  FOREACH v_c IN ARRAY ARRAY[v_grow::text, v_str::text] LOOP
    PERFORM pg_temp.t_as(v_c::uuid);
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_restore_to_draft(%L, 2, 1)$$, v_x));
    PERFORM pg_temp.t_check(v_e->>'state' = '42501', format('T-7 %s cannot restore (%s)', CASE WHEN v_c = v_grow::text THEN 'view-only staff' ELSE 'a non-staff user' END, v_e->>'state'));
  END LOOP;
  PERFORM pg_temp.t_as(v_web);
  RESET ROLE;
  SELECT l.version INTO v_live FROM public.site_page_live l WHERE l.page_key = v_x;
  PERFORM pg_temp.t_check(v_live = 3 AND (SELECT d.rev FROM public.site_page_drafts d WHERE d.page_key = v_x) = 1
                          AND (SELECT d.content FROM public.site_page_drafts d WHERE d.page_key = v_x) =
                              (SELECT x.content FROM public.site_page_versions x WHERE x.page_key = v_x AND x.version = 1),
    'T-7 refused calls changed nothing: X live v3, its draft rev 1 holds v1');
  PERFORM pg_temp.t_check(NOT has_function_privilege('anon', 'public.admin_site_page_restore_to_draft(text, integer, integer)', 'EXECUTE'),
    'T-7 anon has no EXECUTE on restore_to_draft');

  -- ── T-8: delete for good ──
  INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES
    ('site-media', 'library/' || v_img || '.jpg', v_web, '{"size":"1000","mimetype":"image/jpeg"}'),
    ('site-media', 'library/' || v_img || '_thumb.jpg', v_web, '{"size":"100","mimetype":"image/jpeg"}'),
    ('site-media', 'library/' || v_img2 || '.jpg', v_web, '{"size":"1000","mimetype":"image/jpeg"}'),
    ('site-media', 'library/' || v_img2 || '_thumb.jpg', v_web, '{"size":"100","mimetype":"image/jpeg"}');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_web);
  PERFORM public.admin_site_media_register(v_img, 'image', 100, 100, NULL, 'One');
  PERFORM public.admin_site_media_register(v_img2, 'image', 100, 100, NULL, 'Two');
  v := public.admin_site_media_orphans();
  PERFORM pg_temp.t_check(NOT (v::text LIKE '%' || v_img || '%') AND NOT (v::text LIKE '%' || v_img2 || '%'),
    'T-8 the orphan list never names a registered item''s files');
  -- live use: publish a page that uses the item, then archive it behind the page's back
  v_a := pg_temp.t_live('/t8-live');
  PERFORM public.admin_site_page_save_draft(v_a, 0, jsonb_build_object('sections', jsonb_build_array(
    jsonb_build_object('type', 'wideClip', 'version', 1, 'content', jsonb_build_object('media', 'm:' || v_img)))));
  PERFORM public.admin_site_page_publish(v_a, 1, 'uses img');
  RESET ROLE;
  UPDATE public.site_media SET archived_at = now() WHERE id IN (v_img, v_img2);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_web);
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_media_delete(%L)$$, v_img));
  PERFORM pg_temp.t_check(v_e->>'message' = 'media_in_use' AND v_e->>'detail' LIKE '%live%', format('T-8 refused while a live page uses it (%s)', COALESCE(v_e->>'message', 'deleted')));
  -- a draft that names the item in capitals (same uuid): is it accepted, and does delete still see it?
  RESET ROLE; UPDATE public.site_media SET archived_at = NULL WHERE id = v_img2;
  SET LOCAL ROLE authenticated; PERFORM pg_temp.t_as(v_web);
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_save_draft('about', 0, %L::jsonb)$$, jsonb_build_object('sections', jsonb_build_array(
    jsonb_build_object('type', 'wideClip', 'version', 1, 'content', jsonb_build_object('media', 'm:' || upper(v_img2::text)))))));
  IF v_e->>'state' = 'ok' THEN
    RESET ROLE; UPDATE public.site_media SET archived_at = now() WHERE id = v_img2;
    SET LOCAL ROLE authenticated; PERFORM pg_temp.t_as(v_web);
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_media_delete(%L)$$, v_img2));
    PERFORM pg_temp.t_check(v_e->>'message' = 'media_in_use', format('T-8 a draft naming the item as m:<UPPERCASE uuid> still blocks delete (%s)', COALESCE(v_e->>'message', 'deleted')));
  ELSE
    PERFORM pg_temp.t_check(true, format('T-8 a draft naming the item as m:<UPPERCASE uuid> is refused (%s)', v_e->>'message'));
  END IF;
  PERFORM public.admin_site_page_discard_draft('about');
  -- share picture of a deleted (unpublished) page
  RESET ROLE; UPDATE public.site_media SET archived_at = NULL WHERE id = v_img2;
  SET LOCAL ROLE authenticated; PERFORM pg_temp.t_as(v_web);
  v_b := pg_temp.t_live('/t8-share');
  PERFORM public.admin_site_page_update_meta(v_b, jsonb_build_object('share_media_id', v_img2));
  PERFORM public.admin_site_page_delete(v_b, '/');
  PERFORM public.admin_site_media_archive(v_img2);
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_media_delete(%L)$$, v_img2));
  PERFORM pg_temp.t_check(v_e->>'message' = 'media_in_use' AND v_e->>'detail' LIKE '%share%', format('T-8 refused while a deleted page''s share picture uses it (%s)', COALESCE(v_e->>'message', 'deleted')));
  FOREACH v_c IN ARRAY ARRAY[v_grow::text, v_str::text] LOOP
    PERFORM pg_temp.t_as(v_c::uuid);
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_media_delete(%L)$$, v_img2));
    PERFORM pg_temp.t_check(v_e->>'state' = '42501', format('T-8 %s cannot delete (%s)', CASE WHEN v_c = v_grow::text THEN 'view-only staff' ELSE 'a non-staff user' END, v_e->>'state'));
    v_e := pg_temp.t_err($$SELECT public.admin_site_media_orphans()$$);
    PERFORM pg_temp.t_check(v_c = v_grow::text OR v_e->>'state' = '42501', 'T-8 a non-staff user cannot list unfinished uploads');
  END LOOP;

  -- ── T-9: a non-staff signed-in user learns nothing about the library ──
  RESET ROLE; UPDATE public.site_media SET archived_at = NULL WHERE id = v_img2;   -- a current library item
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_str);
  -- (granted to authenticated by #4452, SECURITY DEFINER, so it runs the revoked library validators as owner)
  BEGIN
    v_e := public.site_validate_content('about', jsonb_build_object('sections', jsonb_build_array(
      jsonb_build_object('type', 'wideClip', 'version', 1, 'content', jsonb_build_object('media', 'm:' || v_img2)))));
    v := public.site_validate_content('about', jsonb_build_object('sections', jsonb_build_array(
      jsonb_build_object('type', 'wideClip', 'version', 1, 'content', jsonb_build_object('media', 'm:' || gen_random_uuid())))));
  EXCEPTION WHEN insufficient_privilege THEN v_e := '{"refused":true}'; v := v_e;
  END;
  PERFORM pg_temp.t_check(v_e = v, format('T-9 a non-staff user gets the same validator answer for a real and a made-up library id (real: ok=%s, made-up: ok=%s)', v_e->>'ok', v->>'ok'));

  -- ── T-10: the storage layer itself (the Admin "Delete" for unfinished uploads calls the Storage API directly) ──
  -- An editor's storage DELETE must not remove a REGISTERED item's file (it stays in the library and on pages),
  -- nor a library upload that is still in progress (no row yet, uploaded moments ago by someone else).
  RESET ROLE;
  INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES
    ('site-media', 'library/' || v_img || '_poster.jpg', v_grow, '{"size":"10","mimetype":"image/jpeg"}'),
    ('site-media', v_grow || '/qa-page-picture.jpg', v_grow, '{"size":"10","mimetype":"image/jpeg"}');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_web);
  PERFORM set_config('storage.allow_delete_query', 'true', true);   -- what the Storage API sets; RLS then decides
  EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$,
                 'library/' || v_img2 || '.jpg') INTO v_i;
  PERFORM pg_temp.t_check(v_i = 0, format('T-10 an editor cannot delete a registered library item''s file through storage (%s row(s) deleted)', v_i));
  EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$,
                 'library/' || v_img || '_poster.jpg') INTO v_i;
  PERFORM pg_temp.t_check(v_i = 0, format('T-10 an editor cannot delete another upload that is still in progress (%s row(s) deleted)', v_i));
  EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$,
                 v_grow || '/qa-page-picture.jpg') INTO v_i;
  RAISE NOTICE 'INFO  T-10 an editor deleting another staff member''s #4452 page picture (outside library/) through storage: % row(s) (#4452 policy issue_4452_site_media_editor_delete)', v_i;
  RESET ROLE;

  -- ── T-11 (Retest 2, fix 2 0d35e7b318): the new delete policy, the "released" mark and the lowercase normaliser ──
  RESET ROLE;
  PERFORM pg_temp.t_check(NOT has_table_privilege('authenticated', 'public.site_media_released', 'SELECT')
                          AND NOT has_table_privilege('authenticated', 'public.site_media_released', 'INSERT')
                          AND NOT has_table_privilege('authenticated', 'public.site_media_released', 'UPDATE')
                          AND NOT has_table_privilege('anon', 'public.site_media_released', 'INSERT'),
    'T-11 nobody signed in can read or forge a "released" mark');
  -- an old unregistered library file (past the grace period) and a fresh one (an upload in progress)
  v_x := 'library/' || gen_random_uuid() || '.jpg';
  v_y := 'library/' || gen_random_uuid() || '.jpg';
  INSERT INTO storage.objects (bucket_id, name, owner, metadata, created_at) VALUES
    ('site-media', v_x, v_grow, '{"size":"10","mimetype":"image/jpeg"}', now() - interval '2 hours'),
    ('site-media', v_y, v_grow, '{"size":"10","mimetype":"image/jpeg"}', now());
  SET LOCAL ROLE authenticated;
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  FOREACH v_c IN ARRAY ARRAY[v_grow::text, v_str::text] LOOP
    PERFORM pg_temp.t_as(v_c::uuid);
    EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$, v_x) INTO v_i;
    PERFORM pg_temp.t_check(v_i = 0, format('T-11 %s cannot delete even an old unfinished upload (%s deleted)', CASE WHEN v_c = v_grow::text THEN 'view-only staff' ELSE 'a non-staff user' END, v_i));
  END LOOP;
  PERFORM pg_temp.t_as(v_web);
  EXECUTE format($$WITH u AS (UPDATE storage.objects SET created_at = now() - interval '2 hours', metadata = '{"size":"10","mimetype":"image/jpeg","created_at":"2000-01-01"}' WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM u$$, v_y) INTO v_i;
  PERFORM pg_temp.t_check(v_i = 0, format('T-11 an editor cannot backdate an upload in progress to skip the grace period (%s updated)', v_i));
  EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$, v_y) INTO v_i;
  PERFORM pg_temp.t_check(v_i = 0, format('T-11 so the upload in progress still cannot be deleted (%s deleted)', v_i));
  EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$, v_x) INTO v_i;
  PERFORM pg_temp.t_check(v_i = 1, format('T-11 control: an editor deletes an unfinished upload past the grace period (%s deleted)', v_i));
  -- a released mark is not a standing permission: the same id uploaded and registered again is protected
  RESET ROLE;
  INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES
    ('site-media', 'library/' || v_img2 || '.jpg', v_web, '{"size":"1000","mimetype":"image/jpeg"}')
    ON CONFLICT DO NOTHING;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_web);
  PERFORM public.admin_site_page_update_meta(v_b, '{"share_media_id": null}'::jsonb);
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_media_delete(%L)$$, v_img2));
  RESET ROLE;
  UPDATE public.site_media SET archived_at = now() WHERE id = v_img2;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.t_as(v_web);
  v_e := pg_temp.t_err(format($$SELECT public.admin_site_media_delete(%L)$$, v_img2));
  PERFORM pg_temp.t_check(v_e->>'state' = 'ok', format('T-11 control: delete for good releases the files (%s)', COALESCE(v_e->>'message', 'ok')));
  PERFORM public.admin_site_media_register(v_img2, 'image', 100, 100, NULL, 'Registered again');
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$, 'library/' || v_img2 || '.jpg') INTO v_i;
  PERFORM pg_temp.t_check(v_i = 0, format('T-11 a released path registered again is protected again (%s deleted)', v_i));
  -- a non-staff user cannot use the policy helper as a "is this library id registered?" oracle
  PERFORM pg_temp.t_as(v_str);
  v_e := pg_temp.t_err(format($$SELECT public.site_media_storage_deletable('site-media', %L, now() - interval '1 day')$$, 'library/' || v_img2 || '.jpg'));
  v := pg_temp.t_err(format($$SELECT public.site_media_storage_deletable('site-media', %L, now() - interval '1 day')$$, 'library/' || gen_random_uuid() || '.jpg'));
  IF v_e->>'state' = 'ok' THEN
    EXECUTE format($$SELECT to_jsonb(public.site_media_storage_deletable('site-media', %L, now() - interval '1 day'))$$, 'library/' || v_img2 || '.jpg') INTO v_e;
    EXECUTE format($$SELECT to_jsonb(public.site_media_storage_deletable('site-media', %L, now() - interval '1 day'))$$, 'library/' || gen_random_uuid() || '.jpg') INTO v;
  END IF;
  PERFORM pg_temp.t_check(v_e = v, format('T-11 a non-staff user gets the same storage-helper answer for a registered and a made-up library id (registered: %s, made-up: %s)', v_e, v));
  -- the lowercase normaliser decodes %3F / %23 into the PATH, then stores it: a self-redirect must still be refused
  PERFORM pg_temp.t_as(v_web);
  FOREACH s IN ARRAY ARRAY['%3Fx', '%23top', '%3F'] LOOP
    v_a := pg_temp.t_live('/t11-q' || length(s));
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, %L)$$, v_a, '/t11-q' || length(s) || s));
    PERFORM pg_temp.t_check(v_e->>'state' = '22023', format('T-11 /t11-q%s redirecting to itself as /t11-q%s%s is refused (%s)', length(s), length(s), s, COALESCE(v_e->>'message', 'accepted')));
  END LOOP;

  -- ── T-12 (Retest 3, fix 3 6f29d7941f): more spellings around ? and #, and the one-shot release ──
  -- self-spellings that must be refused: lowercase hex, encoded ? after an encoded dot segment, backslash and NUL tricks
  FOREACH s IN ARRAY ARRAY['%3fx', '%3F%3F', '/%2e%3Fx', '%23', '%5C', '%5C%3Fx', '%2F%23a'] LOOP
    v_a := pg_temp.t_live('/t12-s' || md5(s)::text);
    v_x := '/t12-s' || md5(s)::text;
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, %L)$$, v_a, v_x || s));
    PERFORM pg_temp.t_check(v_e->>'state' = '22023', format('T-12 %s redirecting to itself as <self>%s is refused (%s)', v_x, s, COALESCE(v_e->>'message', 'accepted')));
  END LOOP;
  -- spellings that are NOT the page (another address in every reading) are accepted, and never stored as the page itself
  FOREACH s IN ARRAY ARRAY['%253Fx', '%00', '%3F%FF', '%3Bx'] LOOP
    v_a := pg_temp.t_live('/t12-o' || md5(s)::text);
    v_x := '/t12-o' || md5(s)::text;
    v_e := pg_temp.t_err(format($$SELECT public.admin_site_page_delete(%L, %L)$$, v_a, v_x || s));
    RESET ROLE;
    SELECT redirect_to INTO v_y FROM public.site_custom_pages WHERE page_key = v_a;
    SET LOCAL ROLE authenticated; PERFORM pg_temp.t_as(v_web);
    -- never a stored loop: the stored address is not the page as the DB first reads it. A double-encoded
    -- %253F is stored decoded once ('%3f'), which a SECOND normalise (the site's guard) reads as the page:
    -- the site then answers 404 (its self-redirect guard), the same outcome as following '/<self>%253Fx'. INFO only.
    PERFORM pg_temp.t_check(v_e->>'state' <> 'ok' OR v_y <> v_x, format('T-12 <self>%s is refused or stored as another address (%s, stored %s)', s, COALESCE(v_e->>'message', 'ok'), COALESCE(v_y, '-')));
    IF v_e->>'state' = 'ok' AND public.site_path_normalise(v_y) = v_x THEN
      RAISE NOTICE 'INFO  T-12 <self>% is stored as % which normalises AGAIN to the page itself (site: 404, no loop)', s, v_y;
    END IF;
  END LOOP;
  -- the release is one-shot: only THAT object, only for the window
  v_c := gen_random_uuid()::text;
  RESET ROLE;
  INSERT INTO storage.objects (bucket_id, name, owner, metadata, created_at) VALUES
    ('site-media', 'library/' || v_c || '.jpg', v_web, '{"size":"10","mimetype":"image/jpeg"}', now() - interval '5 minutes'),
    ('site-media', 'library/' || v_c || '_thumb.jpg', v_web, '{"size":"1","mimetype":"image/jpeg"}', now() - interval '5 minutes');
  SET LOCAL ROLE authenticated; PERFORM pg_temp.t_as(v_web);
  PERFORM public.admin_site_media_register(v_c::uuid, 'image', 10, 10, NULL, 'Twelve');
  PERFORM public.admin_site_media_archive(v_c::uuid);
  PERFORM public.admin_site_media_delete(v_c::uuid);
  -- the released object is replaced by a NEW upload at the same path (the old one removed, a new one sent)
  RESET ROLE;
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = 'library/' || v_c || '.jpg';
  INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES
    ('site-media', 'library/' || v_c || '.jpg', v_grow, '{"size":"10","mimetype":"image/jpeg"}');
  SET LOCAL ROLE authenticated; PERFORM pg_temp.t_as(v_web);
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$, 'library/' || v_c || '.jpg') INTO v_i;
  PERFORM pg_temp.t_check(v_i = 0, format('T-12 a new upload at a just-released path is not released (%s deleted)', v_i));
  -- the thumb (still the released object) goes at once; after the window it would wait for the grace period
  RESET ROLE;
  UPDATE public.site_media_released SET released_at = now() - interval '11 minutes' WHERE path = 'library/' || v_c || '_thumb.jpg';
  SET LOCAL ROLE authenticated; PERFORM pg_temp.t_as(v_web);
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$, 'library/' || v_c || '_thumb.jpg') INTO v_i;
  PERFORM pg_temp.t_check(v_i = 0, format('T-12 a release older than the window no longer skips the grace period (%s deleted)', v_i));
  RESET ROLE;
  UPDATE public.site_media_released SET released_at = now() WHERE path = 'library/' || v_c || '_thumb.jpg';
  SET LOCAL ROLE authenticated; PERFORM pg_temp.t_as(v_web);
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  EXECUTE format($$WITH d AS (DELETE FROM storage.objects WHERE bucket_id = 'site-media' AND name = %L RETURNING 1) SELECT count(*) FROM d$$, 'library/' || v_c || '_thumb.jpg') INTO v_i;
  PERFORM pg_temp.t_check(v_i = 1, format('T-12 control: within the window the released object goes at once (%s deleted)', v_i));
  -- view-only staff probing the helper get "no" for everything, even an old unregistered file
  PERFORM pg_temp.t_as(v_grow);
  PERFORM pg_temp.t_check(NOT public.site_media_storage_deletable('site-media', 'library/' || gen_random_uuid() || '.jpg', now() - interval '1 day')
                          AND NOT public.site_media_storage_deletable('site-media', v_grow || '/x.jpg', now()),
    'T-12 view-only staff get the same "no" from the storage helper for any file');
  RESET ROLE;

  IF EXISTS (SELECT 1 FROM t_fail) THEN
    RAISE EXCEPTION 'issue #4636 tester retest FAIL (%): %', (SELECT count(*) FROM t_fail), (SELECT string_agg(label, ' | ') FROM t_fail);
  END IF;
END
$t2$;
ROLLBACK;
