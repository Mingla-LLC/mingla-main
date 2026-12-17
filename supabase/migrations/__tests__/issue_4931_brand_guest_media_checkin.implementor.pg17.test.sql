\set ON_ERROR_STOP on

-- #4931 wave 2 (20290125004931): brand Guest chat photos, videos and GIFs,
-- brand reactions, guest-room media reads, by-hand check-in and undo, and the
-- roster's checked-in count. Happy and adversarial cases. Everything rolls back.
--
-- MINGLA-INVARIANT: I-4931-BRAND-MEDIA-OWNERLESS | issue #4931 | once a brand team member's photo, video or GIF lands in a brand Guest chat, its message-attachments object and thumbnail have owner (and owner_id where present) NULL, so no guest read path (rows, storage list, signed URL) names the team member who uploaded it; guests' own objects keep their owner
-- MINGLA-INVARIANT: I-4931-BRAND-REACTION-NAMELESS | issue #4931 | a brand team member reacts in a brand Guest chat only as the brand (brand_guest_brand_reactions, no person column); a team member's own direct_message_reactions row there is refused
--
-- FAILS-ON-REVERT: delete the "UPDATE storage.objects SET owner = NULL" step
-- from issue_4459_send_brand_guest_message and M-OWNERLESS fails; drop
-- direct_message_reactions_brand_guests_team_as_brand and R-TEAM-DIRECT fails;
-- give issue_4931_undo_roster_check_in the scan rule and C-UNDO-SCANNER fails.
-- S-* pin that #4456's live-message read rule covers Guest chat media.

BEGIN;

DO $realtime_stub$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    ALTER TABLE public.collaboration_sessions
      DISABLE TRIGGER tr_collaboration_sessions_broadcast_session_updated;
  END IF;
END $realtime_stub$;

CREATE TEMP TABLE k(tag text PRIMARY KEY, id uuid NOT NULL);
GRANT SELECT ON k TO authenticated;
CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM k WHERE tag = p_tag $f$;
CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_label; END IF;
  RAISE NOTICE 'PASS %', p_label;
END $f$;
CREATE FUNCTION pg_temp.as_user(p_tag text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid := pg_temp.u(p_tag);
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);
END $f$;
CREATE FUNCTION pg_temp.as_server() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
END $f$;
-- Runs p_sql as the signed-in p_tag; returns 'ok' or the SQLSTATE and message.
CREATE FUNCTION pg_temp.try_as(p_tag text, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_state text; v_msg text;
BEGIN
  BEGIN
    PERFORM pg_temp.as_user(p_tag);
    PERFORM set_config('role', 'authenticated', true);
    EXECUTE p_sql;
    PERFORM set_config('role', 'postgres', true);
    PERFORM pg_temp.as_server();
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    RETURN v_state || ' ' || v_msg;
  END;
END $f$;
-- A jsonb RPC result as p_tag (or the SQLSTATE and message as a json string).
CREATE FUNCTION pg_temp.rpc_as(p_tag text, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb; v_state text; v_msg text;
BEGIN
  BEGIN
    PERFORM pg_temp.as_user(p_tag);
    PERFORM set_config('role', 'authenticated', true);
    EXECUTE p_sql INTO r;
    PERFORM set_config('role', 'postgres', true);
    PERFORM pg_temp.as_server();
    RETURN r;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    RETURN to_jsonb(v_state || ' ' || v_msg);
  END;
END $f$;
-- Count of rows p_sql (a SELECT count(*)) returns as p_tag under RLS.
CREATE FUNCTION pg_temp.count_as(p_tag text, p_sql text) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE r integer;
BEGIN
  PERFORM pg_temp.as_user(p_tag);
  PERFORM set_config('role', 'authenticated', true);
  EXECUTE p_sql INTO r;
  PERFORM set_config('role', 'postgres', true);
  PERFORM pg_temp.as_server();
  RETURN r;
END $f$;

CREATE TEMP SEQUENCE i4931_phone START 1000000;
-- A person with a proved phone (an order's owner must own its contact, #4063).
CREATE FUNCTION pg_temp.person(p_tag text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v, 'i4931-' || p_tag || '-' || v || '@example.test');
  INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (v, '+1555' || nextval('i4931_phone'));
  INSERT INTO k VALUES (p_tag, v);
  RETURN v;
END $f$;
-- A brand with its owner (the owner joins the team through the brand trigger).
CREATE FUNCTION pg_temp.brand(p_tag text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_owner uuid := pg_temp.person(p_tag || '_owner'); v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.creator_accounts(id) VALUES (v_owner);
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider)
    VALUES (v, v_owner, 'Brand ' || p_tag, 'i4931-' || p_tag || '-' || v, 'stripe');
  INSERT INTO k VALUES (p_tag, v);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.listing(p_tag text, p_brand text, p_type text, p_start interval DEFAULT interval '2 days')
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility,
                            timezone, is_multi_date, is_recurring)
    VALUES (v, pg_temp.u(p_brand), 'Listing ' || p_tag, 'i4931-' || p_tag || '-' || v,
            p_type, 'draft', 'draft', 'UTC', false, false);
  INSERT INTO k VALUES (p_tag, v);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.paid_order(p_listing text, p_buyer text, p_status text DEFAULT 'paid',
  p_source text DEFAULT 'online_checkout') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, buyer_phone_e164, payment_status, payment_method,
                            total_cents, source, door_payment_method)
    VALUES (v, pg_temp.u(p_listing), pg_temp.u(p_buyer), NULL,
            (SELECT phone_e164 FROM public.verified_phone_identities WHERE user_id = pg_temp.u(p_buyer)), p_status,
            CASE WHEN p_source = 'door_sale' THEN 'cash' ELSE 'free' END, 0, p_source,
            CASE WHEN p_source = 'door_sale' THEN 'cash' END);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.chat(p_brand text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT c.id FROM public.conversations c
   WHERE c.brand_id = pg_temp.u(p_brand) AND c.linked_entity_type = 'brand_guests'
$f$;
CREATE FUNCTION pg_temp.chats(p_brand text) RETURNS integer LANGUAGE sql AS $f$
  SELECT count(*)::integer FROM public.conversations c
   WHERE c.brand_id = pg_temp.u(p_brand) AND c.linked_entity_type = 'brand_guests'
$f$;
CREATE FUNCTION pg_temp.member(p_brand text, p_person text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM public.conversation_participants cp
                  WHERE cp.conversation_id = pg_temp.chat(p_brand) AND cp.user_id = pg_temp.u(p_person))
$f$;
CREATE FUNCTION pg_temp.in_one(p_brand text, p_person text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT pg_temp.chats(p_brand) = 1 AND pg_temp.member(p_brand, p_person)
$f$;

-- A message-attachments object as if the Storage API stored it for p_owner.
CREATE FUNCTION pg_temp.obj(p_conv uuid, p_owner text, p_ext text, p_mime text, p_size bigint DEFAULT 1000)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text := p_conv::text || '/' || gen_random_uuid()::text || '.' || p_ext;
BEGIN
  INSERT INTO storage.objects(bucket_id, name, owner, metadata)
  VALUES ('message-attachments', v, pg_temp.u(p_owner), jsonb_build_object('mimetype', p_mime, 'size', p_size));
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.thumb(p_file text, p_owner text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text := public.issue_4114_chat_thumb_sibling(p_file);
BEGIN
  INSERT INTO storage.objects(bucket_id, name, owner, metadata)
  VALUES ('message-attachments', v, pg_temp.u(p_owner), jsonb_build_object('mimetype', 'image/jpeg', 'size', 100));
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.send_media(p_tag text, p_conv uuid, p_type text, p_path text, p_thumb text DEFAULT NULL, p_mime text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.rpc_as(p_tag, format(
    'SELECT public.issue_4459_send_brand_guest_message(%L, %L, NULL, NULL, ''[]''::jsonb, %L, %L, %L, %L, NULL, 800, 600, NULL)',
    p_conv, 'caption', p_type, p_path, p_thumb, p_mime))
$f$;

SELECT pg_temp.as_server();
SELECT pg_temp.brand('b1');
SELECT pg_temp.brand('b2');
SELECT pg_temp.listing('ev', 'b1', 'event');
SELECT pg_temp.listing('ev2', 'b2', 'event');
SELECT pg_temp.person(t) FROM unnest(ARRAY['ana', 'ben', 'mgr', 'scn', 'zed', 'cal']) AS t;
INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at)
  VALUES (pg_temp.u('b1'), pg_temp.u('mgr'), 'event_manager', now(), now());
INSERT INTO public.event_scanners(event_id, user_id, assigned_by)
  VALUES (pg_temp.u('ev'), pg_temp.u('scn'), pg_temp.u('b1_owner'));
SELECT pg_temp.paid_order('ev', 'ana');
SELECT pg_temp.paid_order('ev', 'ben');
SELECT pg_temp.paid_order('ev2', 'cal');
UPDATE public.conversations SET is_broadcast_only = false WHERE linked_entity_type = 'brand_guests';

CREATE FUNCTION pg_temp.team_ids() RETURNS text[] LANGUAGE sql AS $f$
  SELECT array_agg(m.user_id::text) FROM public.brand_team_members m WHERE m.brand_id = pg_temp.u('b1')
$f$;
CREATE FUNCTION pg_temp.leaks(p_json text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM unnest(pg_temp.team_ids()) t WHERE position(t IN p_json) > 0)
$f$;
CREATE FUNCTION pg_temp.read_as(p_tag text, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text;
BEGIN
  PERFORM pg_temp.as_user(p_tag);
  PERFORM set_config('role', 'authenticated', true);
  EXECUTE p_sql INTO r;
  PERFORM set_config('role', 'postgres', true);
  PERFORM pg_temp.as_server();
  RETURN COALESCE(r, '');
END $f$;

-- ── Media: happy ─────────────────────────────────────────────────────────────
DO $m$
DECLARE v jsonb; v_conv uuid := pg_temp.chat('b1'); v_path text; v_thumb text; v_blob text; v_id uuid;
BEGIN
  PERFORM pg_temp.ok('M-SETUP both guests and the manager are in the Guest chat',
    pg_temp.member('b1', 'ana') AND pg_temp.member('b1', 'mgr') AND NOT pg_temp.member('b1', 'zed'));

  -- A team photo with its thumbnail.
  v_path := pg_temp.obj(v_conv, 'mgr', 'jpg', 'image/jpeg');
  v_thumb := pg_temp.thumb(v_path, 'mgr');
  v := pg_temp.send_media('mgr', v_conv, 'image', v_path, v_thumb, 'image/jpeg');
  v_id := (v->>'id')::uuid;
  PERFORM pg_temp.ok('M-TEAM-IMAGE a team photo lands as the brand: ' || v::text,
    v_id IS NOT NULL AND (SELECT sender_id IS NULL AND sender_kind = 'brand' AND message_type = 'image'
      AND file_url = v_path AND thumb_path = v_thumb AND NOT view_once AND file_size = 1000
      AND media_width = 800 AND media_height = 600 FROM public.messages WHERE id = v_id));
  PERFORM pg_temp.ok('M-AUTHOR the author is kept team-only',
    (SELECT author_id FROM public.brand_guest_post_authors WHERE message_id = v_id) = pg_temp.u('mgr'));
  PERFORM pg_temp.ok('M-OWNERLESS the team photo and its thumbnail have no owner (I-4931-BRAND-MEDIA-OWNERLESS)',
    (SELECT bool_and(owner IS NULL) AND count(*) = 2 FROM storage.objects
      WHERE bucket_id = 'message-attachments' AND name IN (v_path, v_thumb)));
  v_blob := pg_temp.read_as('ben', format(
    'SELECT string_agg(to_jsonb(o)::text, '','') FROM storage.objects o WHERE o.bucket_id = ''message-attachments'' AND o.name IN (%L, %L)', v_path, v_thumb));
  PERFORM pg_temp.ok('M-GUEST-READ a guest reads both objects and finds no team id',
    length(v_blob) > 0 AND position(v_thumb IN v_blob) > 0 AND NOT pg_temp.leaks(v_blob));
  v_blob := pg_temp.read_as('ben', format('SELECT to_jsonb(m)::text FROM public.messages m WHERE m.id = %L', v_id));
  PERFORM pg_temp.ok('M-GUEST-ROW the media row names no team member', length(v_blob) > 0 AND NOT pg_temp.leaks(v_blob));

  -- A guest photo keeps its sender and its owner.
  v_path := pg_temp.obj(v_conv, 'ana', 'jpg', 'image/jpeg');
  v := pg_temp.send_media('ana', v_conv, 'image', v_path);
  PERFORM pg_temp.ok('M-GUEST-IMAGE a guest photo carries its guest: ' || v::text,
    (v->>'sender_id')::uuid = pg_temp.u('ana') AND v->>'sender_kind' = 'guest'
    AND (SELECT owner FROM storage.objects WHERE bucket_id = 'message-attachments' AND name = v_path) = pg_temp.u('ana'));

  -- A GIF is a photo with mime image/gif; a video is a video.
  v := pg_temp.send_media('mgr', v_conv, 'image', pg_temp.obj(v_conv, 'mgr', 'gif', 'image/gif'), NULL, 'image/gif');
  PERFORM pg_temp.ok('M-GIF a GIF goes in as image/gif: ' || v::text, v->>'message_type' = 'image' AND v->>'file_url' LIKE '%.gif');
  v := pg_temp.send_media('ana', v_conv, 'video', pg_temp.obj(v_conv, 'ana', 'mp4', 'video/mp4'));
  PERFORM pg_temp.ok('M-VIDEO a guest video lands: ' || v::text, v->>'message_type' = 'video');
  -- Plain text still works with the 2-argument call the Host makes.
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4459_send_brand_guest_message(%L, %L)', v_conv, 'Doors at 8'));
  PERFORM pg_temp.ok('M-TEXT the two-argument text send still works', v->>'message_type' = 'text');
END $m$;

-- ── Media: adversarial ──────────────────────────────────────────────────────
DO $a$
DECLARE v jsonb; v_conv uuid := pg_temp.chat('b1'); v_other uuid := pg_temp.chat('b2'); v_path text; i integer;
BEGIN
  v := pg_temp.send_media('zed', v_conv, 'image', pg_temp.obj(v_conv, 'zed', 'jpg', 'image/jpeg'));
  PERFORM pg_temp.ok('A-NON-MEMBER a non-member is refused: ' || v::text, v::text LIKE '%42501%not_allowed%');

  v := pg_temp.send_media('ana', v_conv, 'image', pg_temp.obj(v_other, 'ana', 'jpg', 'image/jpeg'));
  PERFORM pg_temp.ok('A-OTHER-CHAT another chat''s folder is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_media('ana', v_conv, 'image', v_conv::text || '/once/' || gen_random_uuid() || '.jpg');
  PERFORM pg_temp.ok('A-ONCE a once/ path is refused', v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_media('ana', v_conv, 'image', v_conv::text || '/' || gen_random_uuid() || '.jpg');
  PERFORM pg_temp.ok('A-MISSING a path with no stored object is refused', v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_media('ana', v_conv, 'image', pg_temp.obj(v_conv, 'ben', 'jpg', 'image/jpeg'));
  PERFORM pg_temp.ok('A-NOT-MINE someone else''s object is refused', v::text LIKE '%22023%invalid_input%');
  v_path := pg_temp.obj(v_conv, 'ana', 'jpg', 'image/jpeg');
  PERFORM pg_temp.send_media('ana', v_conv, 'image', v_path);
  v := pg_temp.send_media('ana', v_conv, 'image', v_path);
  PERFORM pg_temp.ok('A-REUSED a path another message already points at is refused', v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_media('ana', v_conv, 'video', pg_temp.obj(v_conv, 'ana', 'mp4', 'image/jpeg'));
  PERFORM pg_temp.ok('A-MIME a video whose object is not a video is refused', v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_media('ana', v_conv, 'image', pg_temp.obj(v_conv, 'ana', 'pdf', 'application/pdf'));
  PERFORM pg_temp.ok('A-EXT a non-media extension is refused', v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_media('ana', v_conv, 'file', pg_temp.obj(v_conv, 'ana', 'jpg', 'image/jpeg'));
  PERFORM pg_temp.ok('A-TYPE a file message is refused', v::text LIKE '%22023%invalid_input%');
  v := pg_temp.rpc_as('ana', format(
    'SELECT public.issue_4459_send_brand_guest_message(%L, %L, NULL, NULL, ''[]''::jsonb, ''text'', %L)', v_conv, 'hi',
    pg_temp.obj(v_conv, 'ana', 'jpg', 'image/jpeg')));
  PERFORM pg_temp.ok('A-TEXT-FILE a text message cannot carry a file', v::text LIKE '%22023%invalid_input%');
  v_path := pg_temp.obj(v_conv, 'ana', 'jpg', 'image/jpeg');
  v := pg_temp.send_media('ana', v_conv, 'image', v_path, regexp_replace(v_path, '\.jpg$', '') || '_x_thumb.jpg');
  PERFORM pg_temp.ok('A-THUMB a thumbnail that is not the sibling is refused', v::text LIKE '%22023%invalid_input%');

  -- Broadcast: guests read only.
  UPDATE public.conversations SET is_broadcast_only = true WHERE id = v_conv;
  v := pg_temp.send_media('ben', v_conv, 'image', pg_temp.obj(v_conv, 'ben', 'jpg', 'image/jpeg'));
  PERFORM pg_temp.ok('A-BROADCAST a guest in Broadcast is refused: ' || v::text, v::text LIKE '%announcements_only%');
  UPDATE public.conversations SET is_broadcast_only = false WHERE id = v_conv;

  -- The guest rate limit counts media: ben's 21st message in 10 minutes.
  FOR i IN 1..20 LOOP
    PERFORM pg_temp.rpc_as('ben', format('SELECT public.issue_4459_send_brand_guest_message(%L, %L)', v_conv, 'm' || i));
  END LOOP;
  v := pg_temp.send_media('ben', v_conv, 'image', pg_temp.obj(v_conv, 'ben', 'jpg', 'image/jpeg'));
  PERFORM pg_temp.ok('A-RATE the 21st guest message (a photo) is rate limited: ' || v::text, v::text LIKE '%PT409%rate_limited%');
END $a$;

-- ── Media: the per-author daily cap and guest-room reads ───────────────────
DO $c$
DECLARE v jsonb; v_conv uuid := pg_temp.chat('b1'); i integer; v_path text; v_id uuid; v_orphan text;
BEGIN
  -- 25 MB a post: eight fit in the 200 MB day, the ninth does not.
  FOR i IN 1..8 LOOP
    v := pg_temp.send_media('b1_owner', v_conv, 'video', pg_temp.obj(v_conv, 'b1_owner', 'mp4', 'video/mp4', 26214400));
    IF v->>'id' IS NULL THEN RAISE EXCEPTION 'FAIL C-CAP setup post % refused: %', i, v; END IF;
  END LOOP;
  v_path := pg_temp.obj(v_conv, 'b1_owner', 'mp4', 'video/mp4', 26214400);
  v := pg_temp.send_media('b1_owner', v_conv, 'video', v_path);
  PERFORM pg_temp.ok('C-CAP the author''s ninth 25 MB brand post in a day is refused: ' || v::text, v::text LIKE '%chat_media_daily_limit%');
  PERFORM pg_temp.ok('C-CAP-ROLLBACK the refused post leaves its object owned and no message',
    (SELECT owner FROM storage.objects WHERE bucket_id = 'message-attachments' AND name = v_path) = pg_temp.u('b1_owner')
    AND NOT EXISTS (SELECT 1 FROM public.messages WHERE file_url = v_path));

  -- An upload nobody sent is the uploader's alone.
  v_orphan := pg_temp.obj(v_conv, 'ana', 'jpg', 'image/jpeg');
  PERFORM pg_temp.ok('S-UNSENT-UPLOAD another member cannot read or list an upload no message points at',
    pg_temp.count_as('ben', format('SELECT count(*) FROM storage.objects WHERE name = %L', v_orphan)) = 0
    AND pg_temp.count_as('ana', format('SELECT count(*) FROM storage.objects WHERE name = %L', v_orphan)) = 1);
  PERFORM pg_temp.ok('S-OUTSIDER a non-member reads nothing in the Guest chat folder',
    pg_temp.count_as('zed', format('SELECT count(*) FROM storage.objects WHERE name LIKE %L', v_conv::text || '/%')) = 0);

  -- Unsend: the brand removes its photo; its file is then unreadable.
  v_path := pg_temp.obj(v_conv, 'mgr', 'jpg', 'image/jpeg');
  v := pg_temp.send_media('mgr', v_conv, 'image', v_path);
  v_id := (v->>'id')::uuid;
  PERFORM pg_temp.ok('S-LIVE a guest reads a live brand photo',
    pg_temp.count_as('ben', format('SELECT count(*) FROM storage.objects WHERE name = %L', v_path)) = 1);
  PERFORM pg_temp.rpc_as('mgr', format('SELECT public.unsend_messages(ARRAY[%L]::uuid[])', v_id));
  PERFORM pg_temp.ok('S-UNSENT an unsent brand photo is unreadable to guests and the team',
    pg_temp.count_as('ben', format('SELECT count(*) FROM storage.objects WHERE name = %L', v_path)) = 0
    AND pg_temp.count_as('mgr', format('SELECT count(*) FROM storage.objects WHERE name = %L', v_path)) = 0);
END $c$;

-- ── Reactions as the brand (G2) ─────────────────────────────────────────────
DO $r$
DECLARE v jsonb; v_conv uuid := pg_temp.chat('b1'); v_msg uuid; v_blob text;
BEGIN
  v := pg_temp.rpc_as('ana', format('SELECT public.issue_4459_send_brand_guest_message(%L, %L)', v_conv, 'Can I bring a friend?'));
  v_msg := (v->>'id')::uuid;
  -- Reactions name a profile; make sure both people have one.
  INSERT INTO public.profiles(id) VALUES (pg_temp.u('mgr')), (pg_temp.u('ben')) ON CONFLICT (id) DO NOTHING;
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_toggle_brand_guest_reaction(%L, %L)', v_msg, '❤️'));
  PERFORM pg_temp.ok('R-TEAM a team member reacts as the brand: ' || v::text, (v->>'reacted')::boolean);
  v_blob := pg_temp.read_as('ben', format('SELECT string_agg(to_jsonb(x)::text, '','') FROM public.brand_guest_brand_reactions x WHERE x.message_id = %L', v_msg));
  PERFORM pg_temp.ok('R-GUEST-READ a guest sees the brand''s heart and no team id', position('❤️' IN v_blob) > 0 AND NOT pg_temp.leaks(v_blob));
  PERFORM pg_temp.ok('R-OUTSIDER a non-member reads no brand reaction',
    pg_temp.count_as('zed', 'SELECT count(*) FROM public.brand_guest_brand_reactions') = 0);
  v := pg_temp.rpc_as('b1_owner', format('SELECT public.issue_4931_toggle_brand_guest_reaction(%L, %L)', v_msg, '❤️'));
  PERFORM pg_temp.ok('R-TOGGLE any team member takes the brand''s heart back', NOT (v->>'reacted')::boolean
    AND NOT EXISTS (SELECT 1 FROM public.brand_guest_brand_reactions WHERE message_id = v_msg));
  v := pg_temp.rpc_as('ana', format('SELECT public.issue_4931_toggle_brand_guest_reaction(%L, %L)', v_msg, '🔥'));
  PERFORM pg_temp.ok('R-GUEST-RPC a guest cannot react as the brand', v::text LIKE '%42501%');
  PERFORM pg_temp.ok('R-TEAM-DIRECT a team member''s own reaction row in a Guest chat is refused',
    pg_temp.try_as('mgr', format('INSERT INTO public.direct_message_reactions(message_id, user_id, emoji) VALUES (%L, %L, %L)', v_msg, pg_temp.u('mgr'), '👍')) LIKE '42501%row-level security%');
  PERFORM pg_temp.ok('R-GUEST-DIRECT a guest still reacts as themselves',
    pg_temp.try_as('ben', format('INSERT INTO public.direct_message_reactions(message_id, user_id, emoji) VALUES (%L, %L, %L)', v_msg, pg_temp.u('ben'), '👍')) = 'ok');
  PERFORM pg_temp.ok('R-WRITE no client writes brand reactions directly',
    pg_temp.try_as('mgr', format('INSERT INTO public.brand_guest_brand_reactions(message_id, conversation_id, emoji) VALUES (%L, %L, %L)', v_msg, v_conv, '😂')) LIKE '42501%');
END $r$;

-- ── By-hand check-in and undo (G1) ──────────────────────────────────────────
DO $k$
DECLARE v jsonb; v_tt uuid; v_order uuid; v_rsvp uuid; v_g uuid; v_g2 uuid; v_id text; v_key text;
BEGIN
  INSERT INTO public.ticket_types(event_id, name) VALUES (pg_temp.u('ev'), 'GA') RETURNING id INTO v_tt;
  v_order := pg_temp.paid_order('ev', 'cal');
  INSERT INTO public.tickets(order_id, ticket_type_id, event_id, qr_code, status)
    VALUES (v_order, v_tt, pg_temp.u('ev'), 'i4931-q1-' || v_order, 'valid'),
           (v_order, v_tt, pg_temp.u('ev'), 'i4931-q2-' || v_order, 'valid');
  v_key := 'order:' || v_order;

  v := pg_temp.rpc_as('ana', format('SELECT public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('ev'), v_key));
  PERFORM pg_temp.ok('C-GUEST a guest cannot check anyone in: ' || v::text, v::text LIKE '%42501%');
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('ev'), 'order:not-a-uuid'));
  PERFORM pg_temp.ok('C-KEY a malformed row key is refused', v::text LIKE '%22023%');
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('ev2'), v_key));
  PERFORM pg_temp.ok('C-OTHER-BRAND a manager cannot check in at another brand''s event', v::text LIKE '%42501%');

  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('ev'), v_key));
  PERFORM pg_temp.ok('C-TICKETS the manager checks in both tickets on the row: ' || v::text,
    v->>'result' = 'success' AND (v->>'admitted')::integer = 2
    AND (SELECT bool_and(status = 'used' AND used_by_scanner_id = pg_temp.u('mgr')) FROM public.tickets WHERE order_id = v_order)
    AND (SELECT count(*) FROM public.scan_events WHERE ticket_id IN (SELECT id FROM public.tickets WHERE order_id = v_order)
          AND scan_result = 'success' AND metadata->>'source' = 'host-manual') = 2);
  v_id := v->>'checkInId';
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('ev'), v_key));
  PERFORM pg_temp.ok('C-DUPLICATE a second tap answers duplicate and changes nothing: ' || v::text, v->>'result' = 'duplicate');

  v := pg_temp.rpc_as('scn', format('SELECT public.issue_4931_undo_roster_check_in(%L)', v_id));
  PERFORM pg_temp.ok('C-UNDO-SCANNER a scanner cannot undo: ' || v::text, v::text LIKE '%42501%');
  v := pg_temp.rpc_as('ben', format('SELECT public.issue_4931_undo_roster_check_in(%L)', v_id));
  PERFORM pg_temp.ok('C-UNDO-GUEST a guest cannot undo', v::text LIKE '%42501%');
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_undo_roster_check_in(%L)', v_id));
  PERFORM pg_temp.ok('C-UNDO the manager undoes: both tickets are valid again: ' || v::text,
    v->>'result' = 'undone' AND (v->>'reverted')::integer = 2
    AND (SELECT bool_and(status = 'valid' AND used_at IS NULL) FROM public.tickets WHERE order_id = v_order));
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_undo_roster_check_in(%L)', v_id));
  PERFORM pg_temp.ok('C-UNDO-TWICE a second undo changes nothing', v->>'result' = 'already_undone');

  -- A scanner checks in by hand; an undo after 10 minutes is refused.
  v := pg_temp.rpc_as('scn', format('SELECT public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('ev'), v_key));
  PERFORM pg_temp.ok('C-SCANNER an event scanner checks in by hand: ' || v::text, v->>'result' = 'success');
  UPDATE public.issue_4931_manual_check_ins SET checked_in_at = checked_in_at - interval '11 minutes' WHERE id = (v->>'checkInId')::uuid;
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_undo_roster_check_in(%L)', v->>'checkInId'));
  PERFORM pg_temp.ok('C-UNDO-EXPIRED an undo after 10 minutes is refused: ' || v::text, v::text LIKE '%undo_expired%');

  -- An RSVP row: the booker and the plus-one come in together; undo reverts both.
  ALTER TABLE public.event_rsvps DISABLE TRIGGER issue_4764_rsvp_invite_gate;
  INSERT INTO public.event_rsvps(event_id, user_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, plus_count)
    VALUES (pg_temp.u('ev'), NULL, 'Dee', 'dee-4931@example.test', '+15550493101', 'going', 'approved', 2)
    RETURNING id INTO v_rsvp;
  ALTER TABLE public.event_rsvps ENABLE TRIGGER issue_4764_rsvp_invite_gate;
  INSERT INTO public.event_rsvp_guests(rsvp_id, phone) VALUES (v_rsvp, '+15550493102') RETURNING id INTO v_g;
  INSERT INTO public.event_rsvp_guests(rsvp_id, phone, claimed_at) VALUES (v_rsvp, '+15550493103', now()) RETURNING id INTO v_g2;
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('ev'), 'rsvp:' || v_rsvp));
  PERFORM pg_temp.ok('C-RSVP the booker and the unclaimed plus-one come in (a claimed one scans): ' || v::text,
    v->>'result' = 'success' AND (v->>'admitted')::integer = 2
    AND (SELECT checked_in_at IS NOT NULL FROM public.event_rsvps WHERE id = v_rsvp)
    AND (SELECT checked_in_at IS NOT NULL FROM public.event_rsvp_guests WHERE id = v_g)
    AND (SELECT checked_in_at IS NULL FROM public.event_rsvp_guests WHERE id = v_g2));
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_undo_roster_check_in(%L)', v->>'checkInId'));
  PERFORM pg_temp.ok('C-RSVP-UNDO the undo reverts the booker and the plus-one',
    (v->>'reverted')::integer = 2
    AND (SELECT checked_in_at IS NULL FROM public.event_rsvps WHERE id = v_rsvp)
    AND (SELECT checked_in_at IS NULL FROM public.event_rsvp_guests WHERE id = v_g));

  -- RSVP plus-one by-hand check-in (#4508) now has an undo.
  v := pg_temp.rpc_as('mgr', format('SELECT public.host_check_in_rsvp_guest(%L)', v_g));
  PERFORM pg_temp.ok('C-PLUS-IN a plus-one checked in by hand: ' || v::text, v->>'result' = 'success');
  v := pg_temp.rpc_as('scn', format('SELECT public.issue_4931_undo_rsvp_guest_check_in(%L)', v_g));
  PERFORM pg_temp.ok('C-PLUS-UNDO-SCANNER a scanner cannot undo it', v::text LIKE '%42501%');
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_undo_rsvp_guest_check_in(%L)', v_g));
  PERFORM pg_temp.ok('C-PLUS-UNDO the manager undoes it',
    v->>'result' = 'undone' AND (SELECT checked_in_at IS NULL FROM public.event_rsvp_guests WHERE id = v_g));
  v := pg_temp.rpc_as('mgr', format('SELECT public.host_check_in_rsvp_guest(%L)', v_g));
  PERFORM pg_temp.ok('C-PLUS-READMIT an undone plus-one can be checked in again: ' || v::text, v->>'result' = 'success');
  PERFORM pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_undo_rsvp_guest_check_in(%L)', v_g));

  -- G5: the roster summary counts checked-in rows.
  INSERT INTO public.feature_flags(flag_key, is_enabled) VALUES ('guest_roster_read_enabled', true)
    ON CONFLICT (flag_key) DO UPDATE SET is_enabled = true;
  v := pg_temp.rpc_as('mgr', format('SELECT public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('ev'), 'rsvp:' || v_rsvp));
  PERFORM pg_temp.ok('C-READMIT an undone RSVP row checks in again: ' || v::text, v->>'result' = 'success' AND (v->>'admitted')::integer = 2);
  v := pg_temp.rpc_as('mgr', format('SELECT public.biz_guest_roster_list(%L)', pg_temp.u('ev')));
  PERFORM pg_temp.ok('C-SUMMARY the roster summary counts checked-in rows: ' || COALESCE(v->>'summary', v::text),
    (v->'summary'->>'checkedIn')::integer = (SELECT count(*) FROM jsonb_array_elements(v->'rows') x WHERE (x->>'checkedIn')::boolean)
    AND (v->'summary'->>'checkedIn')::integer >= 1);
END $k$;

ROLLBACK;
