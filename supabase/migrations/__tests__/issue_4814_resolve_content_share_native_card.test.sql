\set ON_ERROR_STOP on

-- Issue #4814: a shared place or curated plan opens as the card in the app.
--
--   C-01  anon cannot execute resolve_content_share_native_card; authenticated can.
--   C-02  a signed-in caller with no auth.uid raises authentication_required (42501).
--   C-03  an active public place link returns its CURRENT version's snapshot
--         (not an older one), with viewer_is_sharer=false for a stranger.
--   C-04  the sharer opening their own link gets viewer_is_sharer=true.
--   C-05  an active curated link resolves.
--   C-06  a revoked link, an expired link, an event link and a malformed code
--         return 0 rows.
--   C-07..C-10 (tester adversarial, appended below): deleted links, no
--         fallback to an older snapshot, anon refused at call time, PUBLIC
--         holds no EXECUTE, SECURITY DEFINER with a pinned search_path, and
--         viewer_is_sharer never NULL.
--
-- MINGLA-INVARIANT: I-4814-NATIVE-CARD-READ-LIVE-ONLY | issue #4814 | The by-code native card read returns only the current version of a live (not revoked, deleted or expired), public place or curated share, and only to signed-in callers.
--
-- FAILS-ON-REVERT: the \ir below is the migration itself. Without it C-01
-- fails (the function does not exist).

\ir ../20290108004814_issue_4814_resolve_content_share_native_card.sql

BEGIN;

INSERT INTO auth.users(id,email) VALUES
  ('48140000-0000-4000-8000-000000000001','i4814-sharer@example.test'),
  ('48140000-0000-4000-8000-000000000002','i4814-viewer@example.test')
ON CONFLICT(id) DO NOTHING;
INSERT INTO public.profiles(id,email,first_name,display_name,username,active,has_completed_onboarding)
VALUES
  ('48140000-0000-4000-8000-000000000001','i4814-sharer@example.test','Ada','Ada','i4814-sharer',true,true),
  ('48140000-0000-4000-8000-000000000002','i4814-viewer@example.test','Bo','Bo','i4814-viewer',true,true)
ON CONFLICT(id) DO NOTHING;

-- Links: place (2 versions), curated, revoked place, expired place, event.
INSERT INTO public.content_share_links(id,short_code,entity_kind,creator_principal,source_key,source_reference,state,revoked_at,expires_at)
VALUES
  ('48140000-0000-4000-8000-0000000000a1','I4814Place000001','place','48140000-0000-4000-8000-000000000001','place:i4814-a','{}'::jsonb,'active',NULL,NULL),
  ('48140000-0000-4000-8000-0000000000a2','I4814Curated0001','curated','48140000-0000-4000-8000-000000000001','curated:i4814-b','{}'::jsonb,'active',NULL,NULL),
  ('48140000-0000-4000-8000-0000000000a3','I4814Revoked0001','place','48140000-0000-4000-8000-000000000001','place:i4814-c','{}'::jsonb,'revoked',now(),NULL),
  ('48140000-0000-4000-8000-0000000000a4','I4814Expired0001','place','48140000-0000-4000-8000-000000000001','place:i4814-d','{}'::jsonb,'active',NULL,now() - interval '1 minute'),
  ('48140000-0000-4000-8000-0000000000a5','I4814Event000001','event','48140000-0000-4000-8000-000000000001','event:i4814-e','{}'::jsonb,'active',NULL,NULL);

INSERT INTO public.content_share_versions(link_id,version,facts,destination_manifest,version_fingerprint)
SELECT l.id, v.version,
  jsonb_build_object('schemaVersion','1','kind',l.entity_kind,'title','Card '||v.version),
  '{}'::jsonb, repeat(to_hex(v.version),64)
FROM public.content_share_links l
CROSS JOIN (VALUES (1),(2)) v(version)
WHERE l.short_code LIKE 'I4814%' AND (v.version = 1 OR l.short_code = 'I4814Place000001');

INSERT INTO public.content_share_native_snapshots(link_id,version,contract,kind,snapshot,preview,snapshot_fingerprint,snapshot_bytes,preview_bytes)
SELECT l.id, v.version, 'native_content_card_snapshot_v1', l.entity_kind,
  jsonb_build_object('kind',l.entity_kind,'title','Card '||v.version),
  jsonb_build_object('cardType', CASE WHEN l.entity_kind='curated' THEN 'curated' ELSE 'single' END),
  repeat(to_hex(v.version + 10),64), 40, 20
FROM public.content_share_versions v
JOIN public.content_share_links l ON l.id = v.link_id
WHERE l.short_code LIKE 'I4814%' AND l.entity_kind IN ('place','curated');

UPDATE public.content_share_links SET current_version = CASE WHEN short_code='I4814Place000001' THEN 2 ELSE 1 END
WHERE short_code LIKE 'I4814%';

DO $test$
DECLARE
  v_rows integer;
  v_version integer;
  v_title text;
  v_sharer boolean;
  v_kind text;
BEGIN
  -- C-01 grants.
  IF has_function_privilege('anon','public.resolve_content_share_native_card(text)','EXECUTE') THEN
    RAISE EXCEPTION 'C-01 FAIL: anon can execute resolve_content_share_native_card';
  END IF;
  IF NOT has_function_privilege('authenticated','public.resolve_content_share_native_card(text)','EXECUTE') THEN
    RAISE EXCEPTION 'C-01 FAIL: authenticated cannot execute resolve_content_share_native_card';
  END IF;

  -- C-02 no auth.uid raises 42501.
  PERFORM set_config('request.jwt.claim.sub','',true);
  PERFORM set_config('request.jwt.claims','{}',true);
  BEGIN
    PERFORM * FROM public.resolve_content_share_native_card('I4814Place000001');
    RAISE EXCEPTION 'C-02 FAIL: no auth.uid did not raise';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'authentication_required' THEN RAISE EXCEPTION 'C-02 FAIL: wrong error %', SQLERRM; END IF;
  END;

  -- C-03 stranger gets the current version of a place.
  PERFORM set_config('request.jwt.claim.sub','48140000-0000-4000-8000-000000000002',true);
  PERFORM set_config('request.jwt.claims','{"sub":"48140000-0000-4000-8000-000000000002","role":"authenticated"}',true);
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('I4814Place000001');
  SELECT r.version, r.snapshot->>'title', r.viewer_is_sharer, r.kind INTO v_version, v_title, v_sharer, v_kind
    FROM public.resolve_content_share_native_card('I4814Place000001') r;
  IF v_rows <> 1 OR v_version <> 2 OR v_title <> 'Card 2' OR v_kind <> 'place' OR v_sharer IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'C-03 FAIL: rows=% version=% title=% kind=% sharer=%', v_rows, v_version, v_title, v_kind, v_sharer;
  END IF;

  -- C-05 curated resolves.
  SELECT r.kind INTO v_kind FROM public.resolve_content_share_native_card('I4814Curated0001') r;
  IF v_kind IS DISTINCT FROM 'curated' THEN RAISE EXCEPTION 'C-05 FAIL: curated kind=%', v_kind; END IF;

  -- C-06 gone, expired, other kinds and malformed codes return nothing.
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('I4814Revoked0001');
  IF v_rows <> 0 THEN RAISE EXCEPTION 'C-06 FAIL: revoked returned % rows', v_rows; END IF;
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('I4814Expired0001');
  IF v_rows <> 0 THEN RAISE EXCEPTION 'C-06 FAIL: expired returned % rows', v_rows; END IF;
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('I4814Event000001');
  IF v_rows <> 0 THEN RAISE EXCEPTION 'C-06 FAIL: event returned % rows', v_rows; END IF;
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('bad code!');
  IF v_rows <> 0 THEN RAISE EXCEPTION 'C-06 FAIL: malformed code returned % rows', v_rows; END IF;
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card(NULL);
  IF v_rows <> 0 THEN RAISE EXCEPTION 'C-06 FAIL: null code returned % rows', v_rows; END IF;

  -- C-04 the sharer sees viewer_is_sharer=true.
  PERFORM set_config('request.jwt.claim.sub','48140000-0000-4000-8000-000000000001',true);
  PERFORM set_config('request.jwt.claims','{"sub":"48140000-0000-4000-8000-000000000001","role":"authenticated"}',true);
  SELECT r.viewer_is_sharer INTO v_sharer FROM public.resolve_content_share_native_card('I4814Place000001') r;
  IF v_sharer IS DISTINCT FROM true THEN RAISE EXCEPTION 'C-04 FAIL: sharer flag=%', v_sharer; END IF;
END;
$test$;

ROLLBACK;
\echo 'issue_4814_resolve_content_share_native_card: all cases passed'

-- Tester adversarial cases (mingla-tester, #4814): angles the implementor's
-- cases do not cover.
--   C-07  a 'deleted' link, and an active link whose CURRENT version has no
--         native snapshot (an older version does), return 0 rows: the read
--         never falls back to an older card.
--   C-08  the anon role really cannot call it (permission denied at call
--         time, not only has_function_privilege), and PUBLIC holds no EXECUTE.
--   C-09  SECURITY DEFINER with a pinned search_path of public, pg_temp.
--   C-10  viewer_is_sharer is false (never NULL) when the link has no sharer
--         and no creator, and true when only sharer_user_id is the caller.
BEGIN;

INSERT INTO auth.users(id,email) VALUES
  ('48140000-0000-4000-8000-000000000001','i4814-sharer@example.test'),
  ('48140000-0000-4000-8000-000000000002','i4814-viewer@example.test'),
  ('48140000-0000-4000-8000-000000000003','i4814-adv@example.test')
ON CONFLICT(id) DO NOTHING;
INSERT INTO public.profiles(id,email,first_name,display_name,username,active,has_completed_onboarding)
VALUES
  ('48140000-0000-4000-8000-000000000001','i4814-sharer@example.test','Ada','Ada','i4814-sharer',true,true),
  ('48140000-0000-4000-8000-000000000002','i4814-viewer@example.test','Bo','Bo','i4814-viewer',true,true),
  ('48140000-0000-4000-8000-000000000003','i4814-adv@example.test','Cy','Cy','i4814-adv',true,true)
ON CONFLICT(id) DO NOTHING;

INSERT INTO public.content_share_links(id,short_code,entity_kind,creator_principal,source_key,source_reference,state,deleted_at)
VALUES
  ('48140000-0000-4000-8000-0000000000b1','I4814Deleted0001','place','48140000-0000-4000-8000-000000000001','place:i4814-f','{}'::jsonb,'deleted',now()),
  ('48140000-0000-4000-8000-0000000000b2','I4814NoSnapV2001','place','48140000-0000-4000-8000-000000000001','place:i4814-g','{}'::jsonb,'active',NULL),
  ('48140000-0000-4000-8000-0000000000b3','I4814Orphan00001','curated',NULL,'curated:i4814-h','{"serverCreated":true}'::jsonb,'active',NULL);

INSERT INTO public.content_share_versions(link_id,version,facts,destination_manifest,version_fingerprint)
SELECT l.id, v.version,
  jsonb_build_object('schemaVersion','1','kind',l.entity_kind,'title','Adv '||v.version),
  '{}'::jsonb, repeat(to_hex(v.version),64)
FROM public.content_share_links l
CROSS JOIN (VALUES (1),(2)) v(version)
WHERE l.short_code IN ('I4814Deleted0001','I4814NoSnapV2001','I4814Orphan00001')
  AND (v.version = 1 OR l.short_code = 'I4814NoSnapV2001');

-- Snapshots for version 1 only: the no-snap link's current version 2 has none.
INSERT INTO public.content_share_native_snapshots(link_id,version,contract,kind,snapshot,preview,snapshot_fingerprint,snapshot_bytes,preview_bytes)
SELECT l.id, 1, 'native_content_card_snapshot_v1', l.entity_kind,
  jsonb_build_object('kind',l.entity_kind,'title','Adv 1'),
  jsonb_build_object('cardType', CASE WHEN l.entity_kind='curated' THEN 'curated' ELSE 'single' END),
  repeat('b',64), 40, 20
FROM public.content_share_links l
WHERE l.short_code IN ('I4814Deleted0001','I4814NoSnapV2001','I4814Orphan00001');

UPDATE public.content_share_links SET current_version = CASE WHEN short_code='I4814NoSnapV2001' THEN 2 ELSE 1 END
WHERE short_code IN ('I4814Deleted0001','I4814NoSnapV2001','I4814Orphan00001');
UPDATE public.content_share_links SET sharer_user_id='48140000-0000-4000-8000-000000000003'
WHERE short_code='I4814NoSnapV2001';

DO $adv$
DECLARE
  v_rows integer;
  v_sharer boolean;
  v_def boolean;
  v_config text[];
BEGIN
  PERFORM set_config('request.jwt.claim.sub','48140000-0000-4000-8000-000000000002',true);
  PERFORM set_config('request.jwt.claims','{"sub":"48140000-0000-4000-8000-000000000002","role":"authenticated"}',true);

  -- C-07 deleted, and no fallback to an older snapshot.
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('I4814Deleted0001');
  IF v_rows <> 0 THEN RAISE EXCEPTION 'C-07 FAIL: deleted link returned % rows', v_rows; END IF;
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('I4814NoSnapV2001');
  IF v_rows <> 0 THEN RAISE EXCEPTION 'C-07 FAIL: current version without a snapshot returned % rows (older card leaked)', v_rows; END IF;

  -- C-09 definer and pinned search_path.
  SELECT p.prosecdef, p.proconfig INTO v_def, v_config
    FROM pg_proc p WHERE p.oid = 'public.resolve_content_share_native_card(text)'::regprocedure;
  IF v_def IS DISTINCT FROM true OR NOT COALESCE(v_config @> ARRAY['search_path=public, pg_temp'], false) THEN
    RAISE EXCEPTION 'C-09 FAIL: prosecdef=% proconfig=%', v_def, v_config;
  END IF;

  -- C-08 PUBLIC holds no EXECUTE.
  IF EXISTS (
    SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
    WHERE p.oid = 'public.resolve_content_share_native_card(text)'::regprocedure
      AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'C-08 FAIL: PUBLIC can execute resolve_content_share_native_card';
  END IF;

  -- C-10 no sharer and no creator: false, not NULL.
  SELECT r.viewer_is_sharer INTO v_sharer FROM public.resolve_content_share_native_card('I4814Orphan00001') r;
  IF v_sharer IS DISTINCT FROM false THEN RAISE EXCEPTION 'C-10 FAIL: orphan link sharer flag=%', v_sharer; END IF;
END;
$adv$;

-- C-10 only sharer_user_id matches the caller: true. Point the no-snap link at
-- version 1 so it resolves, and call as the sharer.
UPDATE public.content_share_links SET current_version = 1 WHERE short_code='I4814NoSnapV2001';
DO $adv2$
DECLARE v_sharer boolean;
BEGIN
  PERFORM set_config('request.jwt.claim.sub','48140000-0000-4000-8000-000000000003',true);
  PERFORM set_config('request.jwt.claims','{"sub":"48140000-0000-4000-8000-000000000003","role":"authenticated"}',true);
  SELECT r.viewer_is_sharer INTO v_sharer FROM public.resolve_content_share_native_card('I4814NoSnapV2001') r;
  IF v_sharer IS DISTINCT FROM true THEN RAISE EXCEPTION 'C-10 FAIL: sharer_user_id caller flag=%', v_sharer; END IF;
END;
$adv2$;

-- C-08 the anon role is refused at call time.
SET LOCAL ROLE anon;
DO $adv3$
BEGIN
  BEGIN
    PERFORM * FROM public.resolve_content_share_native_card('I4814Deleted0001');
    RAISE EXCEPTION 'C-08 FAIL: anon called resolve_content_share_native_card';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE 'permission denied%' THEN RAISE EXCEPTION 'C-08 FAIL: anon got % instead of permission denied', SQLERRM; END IF;
  END;
END;
$adv3$;
RESET ROLE;

ROLLBACK;
\echo 'issue_4814_resolve_content_share_native_card: tester adversarial cases passed'

-- Rework P3-1 (#4814): C-11 a link still marked 'active' but carrying a
-- revoked_at or deleted_at stamp is gone, matching the shared-card edge read.
-- FAILS-ON-REVERT: drop `AND l.revoked_at IS NULL AND l.deleted_at IS NULL`
-- from the function and C-11 returns 1 row.
BEGIN;
INSERT INTO auth.users(id,email) VALUES ('48140000-0000-4000-8000-000000000001','i4814-sharer@example.test') ON CONFLICT(id) DO NOTHING;
INSERT INTO auth.users(id,email) VALUES ('48140000-0000-4000-8000-000000000002','i4814-viewer@example.test') ON CONFLICT(id) DO NOTHING;
INSERT INTO public.profiles(id,email,first_name,display_name,username,active,has_completed_onboarding)
VALUES ('48140000-0000-4000-8000-000000000001','i4814-sharer@example.test','Ada','Ada','i4814-sharer',true,true)
ON CONFLICT(id) DO NOTHING;
INSERT INTO public.content_share_links(id,short_code,entity_kind,creator_principal,source_key,source_reference,state,revoked_at,deleted_at)
VALUES
  ('48140000-0000-4000-8000-0000000000c1','I4814StampRevk01','place','48140000-0000-4000-8000-000000000001','place:i4814-r','{}'::jsonb,'active',now(),NULL),
  ('48140000-0000-4000-8000-0000000000c2','I4814StampDelt01','place','48140000-0000-4000-8000-000000000001','place:i4814-s','{}'::jsonb,'active',NULL,now()),
  ('48140000-0000-4000-8000-0000000000c3','I4814StampNone01','place','48140000-0000-4000-8000-000000000001','place:i4814-t','{}'::jsonb,'active',NULL,NULL);
INSERT INTO public.content_share_versions(link_id,version,facts,destination_manifest,version_fingerprint)
SELECT l.id, 1, jsonb_build_object('schemaVersion','1','kind','place','title','Stamp'), '{}'::jsonb, repeat('1',64)
FROM public.content_share_links l WHERE l.short_code LIKE 'I4814Stamp%';
INSERT INTO public.content_share_native_snapshots(link_id,version,contract,kind,snapshot,preview,snapshot_fingerprint,snapshot_bytes,preview_bytes)
SELECT l.id, 1, 'native_content_card_snapshot_v1', 'place', jsonb_build_object('kind','place','title','Stamp'),
  jsonb_build_object('cardType','single'), repeat('c',64), 40, 20
FROM public.content_share_links l WHERE l.short_code LIKE 'I4814Stamp%';
UPDATE public.content_share_links SET current_version = 1 WHERE short_code LIKE 'I4814Stamp%';
DO $c11$
DECLARE v_rows integer;
BEGIN
  PERFORM set_config('request.jwt.claim.sub','48140000-0000-4000-8000-000000000002',true);
  PERFORM set_config('request.jwt.claims','{"sub":"48140000-0000-4000-8000-000000000002","role":"authenticated"}',true);
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('I4814StampRevk01');
  IF v_rows <> 0 THEN RAISE EXCEPTION 'C-11 FAIL: active link with revoked_at returned % rows', v_rows; END IF;
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('I4814StampDelt01');
  IF v_rows <> 0 THEN RAISE EXCEPTION 'C-11 FAIL: active link with deleted_at returned % rows', v_rows; END IF;
  SELECT count(*) INTO v_rows FROM public.resolve_content_share_native_card('I4814StampNone01');
  IF v_rows <> 1 THEN RAISE EXCEPTION 'C-11 FAIL: clean active link returned % rows', v_rows; END IF;
END;
$c11$;
ROLLBACK;
\echo 'issue_4814_resolve_content_share_native_card: C-11 passed'
