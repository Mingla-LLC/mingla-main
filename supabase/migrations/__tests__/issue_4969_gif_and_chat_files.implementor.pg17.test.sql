\set ON_ERROR_STOP on

-- #4969 M1 + M2 (20290310044969, 20290310054969): GIFs by GIPHY reference and
-- files that are checked before anyone else sees them, in the brand Guest
-- chat send and on public.messages itself. Happy and adversarial cases.
-- Everything rolls back.
--
-- MINGLA-INVARIANT: I-4969-GIF-BY-REFERENCE | issue #4969 | a GIF message stores only a GIPHY reference (provider giphy, id, mp4/webp/still on a GIPHY media host, w/h) with no file, no thumbnail and content 'GIF'; the table refuses anything else and an unsent GIF keeps no reference
-- MINGLA-INVARIANT: I-4969-CHAT-FILE-CHECKED | issue #4969 | a file message is born pending whatever a client sends, only the server moves it to ok or refused, and until it is ok no one but its sender (or a brand post's team author) reads the row or the stored file
--
-- FAILS-ON-REVERT: drop messages_gif_shape and G-TABLE-* fail; drop
-- messages_file_checked_for_others and F-HIDDEN fails; remove the #4969
-- block in issue_4114_can_read_chat_attachment and F-STORAGE-HIDDEN fails;
-- remove the insert trigger and F-PENDING fails; put 'application/zip' back
-- in issue_4969_is_chat_document_mime and F-ZIP fails; claim the retry batch
-- oldest-first with no per-sender cap and F-CLAIM-FAIR fails; drop the
-- bookkeeping columns from the guard and F-CLAIM-CLIENT-* fail.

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

CREATE TEMP SEQUENCE i4969_phone START 1000000;
-- A person with a proved phone (an order's owner must own its contact, #4063).
CREATE FUNCTION pg_temp.person(p_tag text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v, 'i4969-' || p_tag || '-' || v || '@example.test');
  INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (v, '+1555' || nextval('i4969_phone'));
  INSERT INTO k VALUES (p_tag, v);
  RETURN v;
END $f$;
-- A brand with its owner (the owner joins the team through the brand trigger).
CREATE FUNCTION pg_temp.brand(p_tag text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_owner uuid := pg_temp.person(p_tag || '_owner'); v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.creator_accounts(id) VALUES (v_owner);
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider)
    VALUES (v, v_owner, 'Brand ' || p_tag, 'i4969-' || p_tag || '-' || v, 'stripe');
  INSERT INTO k VALUES (p_tag, v);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.listing(p_tag text, p_brand text, p_type text, p_start interval DEFAULT interval '2 days')
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility,
                            timezone, is_multi_date, is_recurring)
    VALUES (v, pg_temp.u(p_brand), 'Listing ' || p_tag, 'i4969-' || p_tag || '-' || v,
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
-- A GIPHY reference; p_url overrides every url.
CREATE FUNCTION pg_temp.gif(p_url text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'provider', 'giphy', 'id', 'abc123XYZ',
    'mp4', COALESCE(p_url, 'https://media2.giphy.com/media/v1.Y2lk/abc123XYZ/200w.mp4?cid=1&ct=g'),
    'webp', COALESCE(p_url, 'https://media2.giphy.com/media/v1.Y2lk/abc123XYZ/200w.webp?cid=1&ct=g'),
    'still', COALESCE(p_url, 'https://media2.giphy.com/media/v1.Y2lk/abc123XYZ/200w_s.gif?cid=1&ct=g'),
    'w', 200, 'h', 150, 'title', 'Party dance')
$f$;
CREATE FUNCTION pg_temp.send_gif(p_tag text, p_conv uuid, p_gif jsonb, p_path text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.rpc_as(p_tag, format(
    'SELECT public.issue_4459_send_brand_guest_message(p_conversation_id => %L, p_content => %L, p_message_type => %L, p_file_path => %L, p_gif => %L::jsonb)',
    p_conv, 'ignored', 'gif', p_path, p_gif::text))
$f$;
CREATE FUNCTION pg_temp.send_file(p_tag text, p_conv uuid, p_path text, p_mime text, p_name text DEFAULT NULL, p_thumb text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.rpc_as(p_tag, format(
    'SELECT public.issue_4459_send_brand_guest_message(p_conversation_id => %L, p_content => %L, p_message_type => %L, p_file_path => %L, p_thumb_path => %L, p_mime => %L, p_file_name => %L)',
    p_conv, '', 'file', p_path, p_thumb, p_mime, p_name))
$f$;
-- Rows of the messages table p_tag reads under RLS for one id.
CREATE FUNCTION pg_temp.sees(p_tag text, p_id uuid) RETURNS boolean LANGUAGE sql AS $f$
  SELECT pg_temp.count_as(p_tag, format('SELECT count(*) FROM public.messages WHERE id = %L', p_id)) = 1
$f$;
CREATE FUNCTION pg_temp.sees_object(p_tag text, p_name text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT pg_temp.count_as(p_tag, format('SELECT count(*) FROM storage.objects WHERE bucket_id = ''message-attachments'' AND name = %L', p_name)) = 1
$f$;

SELECT pg_temp.as_server();
SELECT pg_temp.brand('b1');
SELECT pg_temp.listing('ev', 'b1', 'event');
SELECT pg_temp.person(t) FROM unnest(ARRAY['ana', 'ben', 'mgr', 'zed']) AS t;
INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at)
  VALUES (pg_temp.u('b1'), pg_temp.u('mgr'), 'event_manager', now(), now());
SELECT pg_temp.paid_order('ev', 'ana');
SELECT pg_temp.paid_order('ev', 'ben');
UPDATE public.conversations SET is_broadcast_only = false WHERE linked_entity_type = 'brand_guests';

-- ── GIFs (M1 + the RPC) ─────────────────────────────────────────────────────
DO $g$
DECLARE v jsonb; v_conv uuid := pg_temp.chat('b1'); v_id uuid; v_state text;
BEGIN
  PERFORM pg_temp.ok('G-SETUP the guests and the manager are in the Guest chat',
    pg_temp.member('b1', 'ana') AND pg_temp.member('b1', 'ben') AND pg_temp.member('b1', 'mgr') AND NOT pg_temp.member('b1', 'zed'));

  v := pg_temp.send_gif('ana', v_conv, pg_temp.gif());
  v_id := (v->>'id')::uuid;
  PERFORM pg_temp.ok('G-GUEST a guest GIF is stored by reference: ' || v::text,
    v->>'message_type' = 'gif' AND v->>'content' = 'GIF' AND v->>'file_url' IS NULL
    AND v->'gif' = pg_temp.gif() AND (v->>'sender_id')::uuid = pg_temp.u('ana'));
  PERFORM pg_temp.ok('G-GUEST-READ the other guest and the team read it', pg_temp.sees('ben', v_id) AND pg_temp.sees('mgr', v_id));

  v := pg_temp.send_gif('mgr', v_conv, pg_temp.gif());
  PERFORM pg_temp.ok('G-TEAM a team GIF lands as the brand: ' || v::text,
    v->>'message_type' = 'gif' AND v->>'sender_id' IS NULL AND v->>'sender_kind' = 'brand');

  v := pg_temp.send_gif('zed', v_conv, pg_temp.gif());
  PERFORM pg_temp.ok('G-NON-MEMBER a non-member is refused: ' || v::text, v::text LIKE '%42501%not_allowed%');
  v := pg_temp.send_gif('ana', v_conv, pg_temp.gif('https://evil.example.com/x.gif'));
  PERFORM pg_temp.ok('G-NOT-GIPHY a url off GIPHY is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_gif('ana', v_conv, pg_temp.gif('http://media2.giphy.com/media/x.gif'));
  PERFORM pg_temp.ok('G-NOT-HTTPS a plain-http GIPHY url is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_gif('ana', v_conv, pg_temp.gif() || '{"extra":"x"}'::jsonb);
  PERFORM pg_temp.ok('G-EXTRA-KEY an unknown key is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_gif('ana', v_conv, pg_temp.gif() || '{"w":0}'::jsonb);
  PERFORM pg_temp.ok('G-BAD-SIZE a zero width is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_gif('ana', v_conv, pg_temp.gif(), pg_temp.obj(v_conv, 'ana', 'gif', 'image/gif'));
  PERFORM pg_temp.ok('G-WITH-FILE a GIF that names a file is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.rpc_as('ana', format(
    'SELECT public.issue_4459_send_brand_guest_message(p_conversation_id => %L, p_content => %L, p_gif => %L::jsonb)',
    v_conv, 'hi', pg_temp.gif()::text));
  PERFORM pg_temp.ok('G-TEXT-WITH-GIF a text send carrying a GIF is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');

  -- The table itself (any writer, any path).
  BEGIN
    INSERT INTO public.messages(conversation_id, sender_id, content, message_type)
      VALUES (v_conv, pg_temp.u('ana'), 'GIF', 'gif');
    v_state := 'ok';
  EXCEPTION WHEN check_violation THEN v_state := 'refused'; END;
  PERFORM pg_temp.ok('G-TABLE-NO-REF a gif row without a reference is refused', v_state = 'refused');
  BEGIN
    INSERT INTO public.messages(conversation_id, sender_id, content, message_type, gif)
      VALUES (v_conv, pg_temp.u('ana'), 'GIF', 'gif', pg_temp.gif('https://example.com/a.gif'));
    v_state := 'ok';
  EXCEPTION WHEN check_violation THEN v_state := 'refused'; END;
  PERFORM pg_temp.ok('G-TABLE-NOT-GIPHY a gif row off GIPHY is refused', v_state = 'refused');
  BEGIN
    INSERT INTO public.messages(conversation_id, sender_id, content, message_type, gif, file_url)
      VALUES (v_conv, pg_temp.u('ana'), 'GIF', 'gif', pg_temp.gif(), v_conv::text || '/' || gen_random_uuid() || '.gif');
    v_state := 'ok';
  EXCEPTION WHEN check_violation THEN v_state := 'refused'; END;
  PERFORM pg_temp.ok('G-TABLE-FILE a gif row with a file is refused', v_state = 'refused');
  BEGIN
    INSERT INTO public.messages(conversation_id, sender_id, content, message_type, gif)
      VALUES (v_conv, pg_temp.u('ana'), 'look', 'gif', pg_temp.gif());
    v_state := 'ok';
  EXCEPTION WHEN check_violation THEN v_state := 'refused'; END;
  PERFORM pg_temp.ok('G-TABLE-CONTENT a gif row must read "GIF"', v_state = 'refused');
  BEGIN
    INSERT INTO public.messages(conversation_id, sender_id, content, message_type, gif)
      VALUES (v_conv, pg_temp.u('ana'), 'hello', 'text', pg_temp.gif());
    v_state := 'ok';
  EXCEPTION WHEN check_violation THEN v_state := 'refused'; END;
  PERFORM pg_temp.ok('G-TABLE-TEXT-REF a text row carrying a GIF reference is refused', v_state = 'refused');

  -- Unsend: the tombstone keeps no reference.
  v := pg_temp.rpc_as('ana', format('SELECT public.unsend_messages(ARRAY[%L]::uuid[])', v_id));
  PERFORM pg_temp.ok('G-UNSEND a guest unsends her GIF and nothing of it is kept: ' || v::text,
    (SELECT gif IS NULL AND content = '' AND unsent_at IS NOT NULL FROM public.messages WHERE id = v_id));
END $g$;

-- ── Files (M2) ──────────────────────────────────────────────────────────────
DO $f$
DECLARE v jsonb; v_conv uuid := pg_temp.chat('b1'); v_id uuid; v_path text; v_thumb text; v_team uuid; v_state text;
  v_mime text; v_ext text; v_ok integer := 0;
BEGIN
  -- A guest's PDF with its first-page preview.
  v_path := pg_temp.obj(v_conv, 'ana', 'pdf', 'application/pdf');
  v_thumb := pg_temp.thumb(v_path, 'ana');
  v := pg_temp.send_file('ana', v_conv, v_path, 'application/pdf', 'Menu / Dec.pdf', v_thumb);
  v_id := (v->>'id')::uuid;
  PERFORM pg_temp.ok('F-GUEST-PDF a guest PDF lands with its name and preview: ' || v::text,
    v->>'message_type' = 'file' AND v->>'file_url' = v_path AND v->>'thumb_path' = v_thumb
    AND v->>'file_name' = 'Menu  Dec.pdf');
  PERFORM pg_temp.ok('F-PENDING it is born pending', (SELECT file_check_status FROM public.messages WHERE id = v_id) = 'pending');

  PERFORM pg_temp.ok('F-SENDER-SEES the sender reads her pending file row', pg_temp.sees('ana', v_id));
  PERFORM pg_temp.ok('F-HIDDEN no other guest and no team member reads the pending row',
    NOT pg_temp.sees('ben', v_id) AND NOT pg_temp.sees('mgr', v_id) AND NOT pg_temp.sees('b1_owner', v_id));
  PERFORM pg_temp.ok('F-STORAGE-HIDDEN nor the stored file or its preview',
    NOT pg_temp.sees_object('ben', v_path) AND NOT pg_temp.sees_object('ben', v_thumb)
    AND NOT pg_temp.sees_object('mgr', v_path) AND pg_temp.sees_object('ana', v_path));

  v_state := pg_temp.try_as('ana', format('UPDATE public.messages SET file_check_status = %L WHERE id = %L', 'ok', v_id));
  PERFORM pg_temp.ok('F-CLIENT-CANNOT-SET the sender cannot mark her own file checked: ' || v_state, v_state <> 'ok');
  PERFORM pg_temp.ok('F-STILL-PENDING it is still pending', (SELECT file_check_status FROM public.messages WHERE id = v_id) = 'pending');

  -- The server (chat-file-verify, service-role claims) marks it ok.
  PERFORM pg_temp.as_server();
  UPDATE public.messages SET file_check_status = 'ok' WHERE id = v_id;
  PERFORM pg_temp.ok('F-OK once ok, the other guest and the team read the row and the file',
    pg_temp.sees('ben', v_id) AND pg_temp.sees('mgr', v_id)
    AND pg_temp.sees_object('ben', v_path) AND pg_temp.sees_object('ben', v_thumb));

  -- Refused stays the sender's alone.
  v_path := pg_temp.obj(v_conv, 'ana', 'docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  v := pg_temp.send_file('ana', v_conv, v_path, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Plan.docx');
  v_id := (v->>'id')::uuid;
  PERFORM pg_temp.as_server();
  UPDATE public.messages SET file_check_status = 'refused' WHERE id = v_id;
  PERFORM pg_temp.ok('F-REFUSED a refused file is read by its sender only',
    pg_temp.sees('ana', v_id) AND NOT pg_temp.sees('ben', v_id) AND NOT pg_temp.sees('mgr', v_id)
    AND NOT pg_temp.sees_object('ben', v_path));

  -- A team post: no sender_id; its author (and only its author) reads it while pending.
  v_path := pg_temp.obj(v_conv, 'mgr', 'xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  v := pg_temp.send_file('mgr', v_conv, v_path, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Seating.xlsx');
  v_team := (v->>'id')::uuid;
  PERFORM pg_temp.ok('F-TEAM a team file lands as the brand, ownerless and pending: ' || v::text,
    v->>'sender_id' IS NULL AND v->>'sender_kind' = 'brand'
    AND (SELECT owner IS NULL FROM storage.objects WHERE bucket_id = 'message-attachments' AND name = v_path)
    AND (SELECT file_check_status FROM public.messages WHERE id = v_team) = 'pending');
  PERFORM pg_temp.ok('F-TEAM-AUTHOR its author reads it; the other team member and the guests do not',
    pg_temp.sees('mgr', v_team) AND NOT pg_temp.sees('b1_owner', v_team)
    AND NOT pg_temp.sees('ana', v_team) AND NOT pg_temp.sees('ben', v_team));

  -- Every document type on the list is accepted, by the team (no guest rate limit).
  FOR v_mime, v_ext IN SELECT * FROM (VALUES
      ('application/pdf', 'pdf'), ('application/msword', 'doc'),
      ('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'),
      ('application/vnd.ms-excel', 'xls'),
      ('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'),
      ('application/vnd.ms-powerpoint', 'ppt'),
      ('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'),
      ('text/plain', 'txt'), ('text/csv', 'csv')) AS t(m, e)
  LOOP
    v := pg_temp.send_file('mgr', v_conv, pg_temp.obj(v_conv, 'mgr', v_ext, v_mime), v_mime, 'f.' || v_ext);
    IF v->>'message_type' = 'file' THEN v_ok := v_ok + 1; END IF;
  END LOOP;
  PERFORM pg_temp.ok('F-LIST every document type on the list is accepted (' || v_ok || '/9)', v_ok = 9);

  v := pg_temp.send_file('ana', v_conv, pg_temp.obj(v_conv, 'ana', 'zip', 'application/zip'), 'application/zip');
  PERFORM pg_temp.ok('F-ZIP a zip is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_file('ana', v_conv, pg_temp.obj(v_conv, 'ana', 'pdf', 'application/zip'), NULL);
  PERFORM pg_temp.ok('F-ZIP-AS-PDF a zip stored under .pdf is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_file('ana', v_conv, pg_temp.obj(v_conv, 'ana', 'pdf', 'text/html'), NULL);
  PERFORM pg_temp.ok('F-HTML an html object is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_file('ana', v_conv, pg_temp.obj(v_conv, 'ana', 'exe', 'application/pdf'), 'application/pdf');
  PERFORM pg_temp.ok('F-EXE-PATH an .exe path is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v_path := pg_temp.obj(v_conv, 'ana', 'docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  v := pg_temp.send_file('ana', v_conv, v_path, NULL, 'x.docx', pg_temp.thumb(v_path, 'ana'));
  PERFORM pg_temp.ok('F-THUMB-NOT-PDF only a PDF may carry a preview: ' || v::text, v::text LIKE '%22023%invalid_input%');
  v := pg_temp.send_file('zed', v_conv, pg_temp.obj(v_conv, 'zed', 'pdf', 'application/pdf'), 'application/pdf');
  PERFORM pg_temp.ok('F-NON-MEMBER a non-member is refused: ' || v::text, v::text LIKE '%42501%not_allowed%');
  v := pg_temp.send_file('ana', v_conv, pg_temp.obj(v_conv, 'ben', 'pdf', 'application/pdf'), 'application/pdf');
  PERFORM pg_temp.ok('F-NOT-OWNER someone else''s object is refused: ' || v::text, v::text LIKE '%22023%invalid_input%');

  -- The bucket follows the same list (no zip, no audio).
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'allowed_mime_types')
     AND EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'message-attachments') THEN
    PERFORM pg_temp.ok('F-BUCKET the bucket refuses zip and audio and allows every document type',
      (SELECT NOT ('application/zip' = ANY (allowed_mime_types)) AND NOT ('audio/mpeg' = ANY (allowed_mime_types))
              AND ARRAY['application/pdf', 'text/csv',
                        'application/vnd.openxmlformats-officedocument.presentationml.presentation']::text[] <@ allowed_mime_types
         FROM storage.buckets WHERE id = 'message-attachments'));
  END IF;

  -- Old two-argument text send and the 13-argument media send still resolve.
  v := pg_temp.rpc_as('ben', format('SELECT public.issue_4459_send_brand_guest_message(%L, %L)', v_conv, 'See you there'));
  PERFORM pg_temp.ok('F-OLD-TEXT the two-argument call still works: ' || v::text, v->>'message_type' = 'text' AND v->>'file_check_status' IS NULL);
  v := pg_temp.rpc_as('ben', format(
    'SELECT public.issue_4459_send_brand_guest_message(%L, %L, NULL, NULL, ''[]''::jsonb, %L, %L, NULL, %L, NULL, 800, 600, NULL)',
    v_conv, '', 'image', pg_temp.obj(v_conv, 'ben', 'jpg', 'image/jpeg'), 'image/jpeg'));
  PERFORM pg_temp.ok('F-OLD-MEDIA the 13-argument photo call still works: ' || v::text, v->>'message_type' = 'image');
END $f$;

-- ── Brand group GIFs (M1 section 5) ─────────────────────────────────────────
DO $bg$
DECLARE v_conv uuid; v_id uuid; v jsonb; v_list text; v_state text;
BEGIN
  SELECT c.id INTO v_conv FROM public.conversations c
   WHERE c.brand_id = pg_temp.u('b1') AND c.linked_entity_type = 'brand' LIMIT 1;
  IF v_conv IS NULL THEN
    RAISE NOTICE 'SKIP BG-* no brand group conversation in this replay';
    RETURN;
  END IF;
  v := pg_temp.rpc_as('b1_owner', format(
    'SELECT to_jsonb(public.issue_4969_send_brand_group_gif(%L, %L::jsonb))', v_conv, pg_temp.gif()::text));
  v_id := (v #>> '{}')::uuid;
  PERFORM pg_temp.ok('BG-SEND a brand team member posts a GIF by reference: ' || v::text,
    (SELECT message_type = 'gif' AND content = 'GIF' AND gif = pg_temp.gif() AND file_url IS NULL
       FROM public.messages WHERE id = v_id));
  v_list := pg_temp.read_as('b1_owner', format(
    'SELECT string_agg(x.gif::text, '','') FROM public.issue_3720_list_brand_group_messages(%L) x WHERE x.id = %L', v_conv, v_id));
  PERFORM pg_temp.ok('BG-LIST the list returns the reference', position('abc123XYZ' IN v_list) > 0);
  v := pg_temp.rpc_as('b1_owner', format(
    'SELECT to_jsonb(public.issue_4969_send_brand_group_gif(%L, %L::jsonb))', v_conv, pg_temp.gif('https://evil.example.com/a.gif')::text));
  PERFORM pg_temp.ok('BG-NOT-GIPHY a url off GIPHY is refused: ' || v::text, v::text LIKE '%22023%');
  v := pg_temp.rpc_as('zed', format(
    'SELECT to_jsonb(public.issue_4969_send_brand_group_gif(%L, %L::jsonb))', v_conv, pg_temp.gif()::text));
  PERFORM pg_temp.ok('BG-OUTSIDER someone outside the brand is refused: ' || v::text, v::text LIKE '%42501%');
END $bg$;

-- ── Team chat GIF shape (M1 section 4) ──────────────────────────────────────
DO $tm$
BEGIN
  PERFORM pg_temp.ok('TM-SHAPE team_messages refuses a GIF that is not a GIPHY reference or not worded GIF',
    (SELECT pg_get_constraintdef(oid) LIKE '%issue_4969_gif_ref_is_valid%' AND pg_get_constraintdef(oid) LIKE '%''GIF''%'
       FROM pg_constraint WHERE conname = 'team_messages_gif_shape'));
  PERFORM pg_temp.ok('TM-RPC team_post_gif exists for signed-in members only',
    has_function_privilege('authenticated', 'public.team_post_gif(uuid, jsonb, uuid, text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.team_post_gif(uuid, jsonb, uuid, text)', 'EXECUTE'));
END $tm$;

-- ── The retry's claim (Rework 1, P2-2) ──────────────────────────────────────
-- Rows whose object never existed must not hold the queue: the claim takes
-- never-tried rows first, newest first, at most two per sender, counts a try
-- on each claim, skips deleted and too-young rows, and only the server may
-- touch its bookkeeping.
DO $claim$
DECLARE v jsonb; v_conv uuid := pg_temp.chat('b1'); v_ben uuid; v_ana uuid; v_young uuid; v_gone uuid;
  v_first uuid[]; v_second uuid[]; v_third uuid[]; v_team_newest uuid[]; v_state text; v_n integer;
BEGIN
  PERFORM pg_temp.as_server();
  -- Ben's file: the OLDEST pending row of all (an old app version's file).
  v := pg_temp.send_file('ben', v_conv, pg_temp.obj(v_conv, 'ben', 'pdf', 'application/pdf'), 'application/pdf', 'Old.pdf');
  v_ben := (v->>'id')::uuid;
  -- Ana's file, then one she unsends (deleted), then a just-sent one (too young).
  v := pg_temp.send_file('ana', v_conv, pg_temp.obj(v_conv, 'ana', 'pdf', 'application/pdf'), 'application/pdf', 'A.pdf');
  v_ana := (v->>'id')::uuid;
  v := pg_temp.send_file('ana', v_conv, pg_temp.obj(v_conv, 'ana', 'pdf', 'application/pdf'), 'application/pdf', 'Gone.pdf');
  v_gone := (v->>'id')::uuid;
  PERFORM pg_temp.as_server();
  UPDATE public.messages SET deleted_at = now() WHERE id = v_gone;

  -- Every pending row is made old enough; the team's ten files (no sender_id,
  -- one "sender": the chat) are newer than Ben's and Ana's.
  UPDATE public.messages SET created_at = now() - interval '30 minutes' WHERE id = v_ben;
  UPDATE public.messages SET created_at = now() - interval '20 minutes' WHERE id IN (v_ana, v_gone);
  UPDATE public.messages m SET created_at = now() - interval '10 minutes' + (x.n * interval '1 second')
    FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM public.messages
           WHERE conversation_id = v_conv AND file_check_status = 'pending' AND sender_id IS NULL) x
   WHERE m.id = x.id;
  SELECT array_agg(id ORDER BY created_at DESC) INTO v_team_newest FROM (
    SELECT id, created_at FROM public.messages
     WHERE conversation_id = v_conv AND file_check_status = 'pending' AND sender_id IS NULL
     ORDER BY created_at DESC LIMIT 2) t;
  v := pg_temp.send_file('ana', v_conv, pg_temp.obj(v_conv, 'ana', 'pdf', 'application/pdf'), 'application/pdf', 'Young.pdf');
  v_young := (v->>'id')::uuid;
  PERFORM pg_temp.as_server();
  SELECT count(*) INTO v_n FROM public.messages WHERE conversation_id = v_conv AND file_check_status = 'pending' AND sender_id IS NULL;
  PERFORM pg_temp.ok('F-CLAIM-SETUP the team has more pending files than one run takes (' || v_n || ')', v_n >= 3);

  SELECT array_agg(c.id) INTO v_first FROM public.issue_4969_claim_pending_file_checks(25, 60, 100) c;
  PERFORM pg_temp.ok('F-CLAIM-FAIR one sender (the team) gets two slots, the newest; Ben''s oldest file and Ana''s still get theirs',
    cardinality(v_first) = 4 AND v_ben = ANY (v_first) AND v_ana = ANY (v_first)
    AND v_first @> v_team_newest);
  PERFORM pg_temp.ok('F-CLAIM-SKIPS deleted and too-young files are never claimed',
    NOT (v_gone = ANY (v_first)) AND NOT (v_young = ANY (v_first)));
  PERFORM pg_temp.ok('F-CLAIM-COUNTS each claim counts one try and stamps the claim',
    (SELECT bool_and(file_check_attempts = 1 AND file_check_claimed_at IS NOT NULL) FROM public.messages WHERE id = ANY (v_first))
    AND (SELECT file_check_attempts = 0 FROM public.messages WHERE id = v_young));

  SELECT array_agg(c.id) INTO v_second FROM public.issue_4969_claim_pending_file_checks(25, 60, 100) c;
  PERFORM pg_temp.ok('F-CLAIM-ROTATES a run right after does not re-claim; it takes the next two team files',
    cardinality(v_second) = 2 AND NOT (v_second && v_first));

  -- Two cron ticks later (now() is fixed inside this transaction, so the
  -- earlier claims are moved back instead): re-tries are due again.
  UPDATE public.messages SET file_check_claimed_at = file_check_claimed_at - interval '5 minutes'
   WHERE conversation_id = v_conv AND file_check_claimed_at IS NOT NULL;
  SELECT array_agg(c.id) INTO v_third FROM public.issue_4969_claim_pending_file_checks(25, 60, 100) c;
  PERFORM pg_temp.ok('F-CLAIM-NEVER-TRIED-FIRST once re-tries are due, the team''s two slots still go to never-tried files; Ben and Ana are re-tried',
    (SELECT count(*) = 2 AND bool_and(file_check_attempts = 1) FROM public.messages
      WHERE id = ANY (v_third) AND sender_id IS NULL)
    AND NOT (v_third && v_team_newest)
    AND (SELECT bool_and(file_check_attempts = 2) FROM public.messages WHERE id IN (v_ben, v_ana))
    AND v_ben = ANY (v_third) AND v_ana = ANY (v_third));

  -- Only the server touches the bookkeeping.
  v_state := pg_temp.try_as('ana', format('UPDATE public.messages SET file_check_claimed_at = NULL WHERE id = %L', v_ana));
  PERFORM pg_temp.ok('F-CLAIM-CLIENT-RESET the sender cannot clear her file''s claim: ' || v_state,
    v_state <> 'ok' AND (SELECT file_check_claimed_at IS NOT NULL FROM public.messages WHERE id = v_ana));
  v_state := pg_temp.try_as('ana', format('UPDATE public.messages SET file_check_attempts = 0 WHERE id = %L', v_ana));
  PERFORM pg_temp.ok('F-CLAIM-CLIENT-COUNT nor reset its try count: ' || v_state,
    v_state <> 'ok' AND (SELECT file_check_attempts = 2 FROM public.messages WHERE id = v_ana));
  PERFORM pg_temp.ok('F-CLAIM-GRANTS only the service role may claim',
    has_function_privilege('service_role', 'public.issue_4969_claim_pending_file_checks(integer, integer, integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_4969_claim_pending_file_checks(integer, integer, integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_4969_claim_pending_file_checks(integer, integer, integer)', 'EXECUTE'));
END $claim$;

ROLLBACK;
