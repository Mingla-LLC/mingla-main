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
DECLARE v_state text; v_msg text;
BEGIN
  EXECUTE p_sql;
  RETURN jsonb_build_object('state', 'ok');
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  RETURN jsonb_build_object('state', v_state, 'message', v_msg);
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
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_user_meta_data jsonb;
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
ROLLBACK;
