-- Issue #4931 wave 2: brand Guest chat media and reactions, and by-hand
-- check-in from the Host guest list.
--
--   1. issue_4459_send_brand_guest_message takes a photo, video or GIF (D7):
--      the same membership, enabled, broadcast, mentions, reply, idempotency and
--      guest rate-limit checks, then a canonical path in the conversation's own
--      folder of message-attachments, an object the caller uploaded, an allowed
--      type and size, and no other message pointing at it. View once stays off.
--   2. I-4931-BRAND-MEDIA-OWNERLESS: once a team member's media post lands, its
--      storage object (and thumbnail) has no owner, so no guest can read which
--      team member uploaded it. A per-author 24-hour byte cap replaces the
--      per-owner storage cap those objects leave.
--   3. Guest-room media reads need no new policy (#4456 already reads an object
--      only while a live message points at it); the tests pin it.
--   4. G2: brand reactions. A team member reacts as the brand
--      (brand_guest_brand_reactions holds no person), and a team member's own
--      reaction row in a Guest chat is refused (it would name them).
--   5. G1: by-hand check-in from the guest list (whole party, tickets and RSVP),
--      an undo for it, and an undo for an RSVP plus-one's by-hand check-in.
--   6. G5: the roster summary counts checked-in rows.
--
-- Nothing here runs a backfill or a guard over existing rows. Read-only probe
-- (run against the target before apply; production only with Seth's go,
-- aggregates only). Step 2 needs the definer able to UPDATE storage.objects;
-- if the first SELECT below is false, stop and amend before applying.
--
--   SELECT pg_get_function_identity_arguments(oid) FROM pg_proc
--    WHERE proname = 'issue_4459_send_brand_guest_message';
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'messages_message_type_check';
--   SELECT has_table_privilege('postgres', 'storage.objects', 'UPDATE'),
--          (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'postgres'),
--          (SELECT array_agg(tgname) FROM pg_trigger
--            WHERE tgrelid = 'storage.objects'::regclass AND NOT tgisinternal);
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema = 'storage' AND table_name = 'objects' AND column_name IN ('owner', 'owner_id');
--   SELECT policyname, cmd, permissive FROM pg_policies
--    WHERE schemaname = 'storage' AND policyname LIKE 'message_attachments%';
--   SELECT count(*) FROM public.message_reads r JOIN public.messages m ON m.id = r.message_id
--     JOIN public.conversations c ON c.id = m.conversation_id WHERE c.linked_entity_type = 'brand_guests';
--   SELECT count(*) FROM public.direct_message_reactions x JOIN public.messages m ON m.id = x.message_id
--     JOIN public.conversations c ON c.id = m.conversation_id
--    WHERE c.linked_entity_type = 'brand_guests'
--      AND public.issue_4459_is_brand_guest_team(c.id, x.user_id);   -- expect 0
--   SELECT bucket_id, pg_size_pretty(sum((metadata->>'size')::bigint)) FROM storage.objects GROUP BY 1;

-- ── 1 + 2. Send, with media ──────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.issue_4459_send_brand_guest_message(uuid, text, uuid, uuid, jsonb);

CREATE OR REPLACE FUNCTION public.issue_4459_send_brand_guest_message(
  p_conversation_id uuid,
  p_content text,
  p_reply_to_id uuid DEFAULT NULL,
  p_client_id uuid DEFAULT NULL,
  p_mentions jsonb DEFAULT '[]'::jsonb,
  p_message_type text DEFAULT 'text',
  p_file_path text DEFAULT NULL,
  p_thumb_path text DEFAULT NULL,
  p_mime text DEFAULT NULL,
  p_file_size bigint DEFAULT NULL,
  p_width integer DEFAULT NULL,
  p_height integer DEFAULT NULL,
  p_duration_ms integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_conversation public.conversations%ROWTYPE;
  v_team boolean;
  v_type text := COALESCE(NULLIF(btrim(p_message_type), ''), 'text');
  v_media boolean;
  v_content text := btrim(COALESCE(p_content, ''));
  v_mentions jsonb := COALESCE(p_mentions, '[]'::jsonb);
  v_brand_name text;
  v_display text;
  v_row public.messages%ROWTYPE;
  v_object_owner uuid;
  v_object_mime text;
  v_object_size bigint;
  v_thumb_owner uuid;
  v_thumb_size bigint;
  v_size_cap bigint;
  v_used bigint;
  v_width integer;
  v_height integer;
  v_duration integer;
  v_has_owner_id boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO v_conversation FROM public.conversations
   WHERE id = p_conversation_id AND linked_entity_type = 'brand_guests';
  IF NOT FOUND OR NOT public.is_conversation_participant(p_conversation_id, v_uid) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  IF v_conversation.is_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'chat_disabled' USING ERRCODE = '42501';
  END IF;
  v_team := public.issue_4459_is_brand_guest_team(p_conversation_id, v_uid);
  IF v_conversation.is_broadcast_only AND NOT v_team THEN
    RAISE EXCEPTION 'announcements_only' USING ERRCODE = '42501';
  END IF;

  -- #4931 D7: text, or a photo / video (a GIF is a photo with mime image/gif).
  IF v_type NOT IN ('text', 'image', 'video') THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'message_type';
  END IF;
  v_media := v_type <> 'text';
  IF v_media THEN
    IF char_length(v_content) > 4000 THEN
      RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'content';
    END IF;
  ELSIF char_length(v_content) < 1 OR char_length(v_content) > 4000 THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'content';
  ELSIF p_file_path IS NOT NULL OR p_thumb_path IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'file';
  END IF;

  IF jsonb_typeof(v_mentions) <> 'array' OR jsonb_array_length(v_mentions) > 10 THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'mentions';
  END IF;
  -- Mentions name only current members; across a block they are dropped.
  SELECT COALESCE(jsonb_agg(m.value ORDER BY m.ordinality), '[]'::jsonb) INTO v_mentions
    FROM jsonb_array_elements(v_mentions) WITH ORDINALITY AS m(value, ordinality)
   WHERE CASE
     WHEN jsonb_typeof(m.value) = 'object'
          AND (m.value->>'userId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       THEN public.is_conversation_participant(p_conversation_id, (m.value->>'userId')::uuid)
            AND NOT public.has_block_between(v_uid, (m.value->>'userId')::uuid)
     ELSE false END;
  IF p_reply_to_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.messages r
     WHERE r.id = p_reply_to_id AND r.conversation_id = p_conversation_id
  ) THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'reply_to';
  END IF;

  -- Idempotent retry: the same client id returns the stored row.
  IF p_client_id IS NOT NULL THEN
    SELECT m.* INTO v_row FROM public.messages m
     WHERE m.conversation_id = p_conversation_id AND m.client_id = p_client_id
       AND (m.sender_id = v_uid OR EXISTS (
         SELECT 1 FROM public.brand_guest_post_authors a
          WHERE a.message_id = m.id AND a.author_id = v_uid));
    IF FOUND THEN
      RETURN to_jsonb(v_row) || CASE WHEN v_team THEN jsonb_build_object('author_id', v_uid) ELSE '{}'::jsonb END;
    END IF;
  END IF;

  -- Guests: at most 20 messages (media included) per 10 minutes.
  IF NOT v_team THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('issue_4459_rate:' || p_conversation_id::text || ':' || v_uid::text, 0));
    IF (SELECT count(*) FROM public.messages m
         WHERE m.conversation_id = p_conversation_id AND m.sender_id = v_uid
           AND m.created_at > now() - interval '10 minutes') >= 20 THEN
      RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'PT409';
    END IF;
  END IF;

  -- #4931 D7: the file. Exactly <conversation_id>/<uuid>.<ext> in this chat's
  -- folder (never once/), an object the caller uploaded and still owns, of an
  -- allowed photo / video type and within the bucket's size, that no message
  -- (in any chat) already points at. The thumbnail is its sibling or nothing.
  IF v_media THEN
    IF p_file_path IS NULL
       OR p_file_path !~ ('^' || p_conversation_id::text
         || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|gif|webp|heic|heif|mp4|mov|m4v)$') THEN
      RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'file';
    END IF;
    IF p_thumb_path IS NOT NULL AND p_thumb_path IS DISTINCT FROM public.issue_4114_chat_thumb_sibling(p_file_path) THEN
      RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'thumb';
    END IF;
    IF to_regclass('storage.objects') IS NULL THEN
      RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'file';
    END IF;
    EXECUTE $q$
      SELECT o.owner, lower(o.metadata->>'mimetype'),
             CASE WHEN o.metadata->>'size' ~ '^[0-9]{1,15}$' THEN (o.metadata->>'size')::bigint END
        FROM storage.objects o
       WHERE o.bucket_id = 'message-attachments' AND o.name = $1
       FOR UPDATE
    $q$ INTO v_object_owner, v_object_mime, v_object_size USING p_file_path;
    -- The bucket's own size limit (25 MB, #4114) where the column exists.
    v_size_cap := 26214400;
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'file_size_limit') THEN
      EXECUTE $q$SELECT COALESCE((SELECT b.file_size_limit::bigint FROM storage.buckets b WHERE b.id = 'message-attachments'), 26214400)$q$
        INTO v_size_cap;
    END IF;
    IF v_object_owner IS NULL OR v_object_owner <> v_uid
       OR v_object_size IS NULL OR v_object_size < 1 OR v_object_size > v_size_cap
       OR v_object_mime IS NULL
       OR (v_type = 'image' AND v_object_mime NOT IN ('image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif'))
       OR (v_type = 'video' AND v_object_mime NOT IN ('video/mp4', 'video/quicktime', 'video/x-m4v'))
       OR (p_mime IS NOT NULL AND lower(p_mime) IS DISTINCT FROM v_object_mime) THEN
      RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'file';
    END IF;
    IF EXISTS (SELECT 1 FROM public.messages m
                WHERE m.file_url = p_file_path OR m.thumb_path = p_file_path
                   OR (p_thumb_path IS NOT NULL AND (m.file_url = p_thumb_path OR m.thumb_path = p_thumb_path))) THEN
      RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'file';
    END IF;
    IF p_thumb_path IS NOT NULL THEN
      EXECUTE $q$
        SELECT o.owner,
               CASE WHEN o.metadata->>'size' ~ '^[0-9]{1,15}$' THEN (o.metadata->>'size')::bigint ELSE 0 END
          FROM storage.objects o
         WHERE o.bucket_id = 'message-attachments' AND o.name = $1
         FOR UPDATE
      $q$ INTO v_thumb_owner, v_thumb_size USING p_thumb_path;
      IF v_thumb_owner IS NULL OR v_thumb_owner <> v_uid THEN
        RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'thumb';
      END IF;
    END IF;
    -- Media facts, clamped as Explorer's mediaFactsForInsert does.
    v_width := CASE WHEN p_width BETWEEN 1 AND 20000 AND p_height BETWEEN 1 AND 20000 THEN p_width END;
    v_height := CASE WHEN v_width IS NOT NULL THEN p_height END;
    v_duration := CASE WHEN v_type = 'video' AND p_duration_ms BETWEEN 0 AND 3600000 THEN p_duration_ms END;
  END IF;

  SELECT b.name INTO v_brand_name FROM public.brands b WHERE b.id = v_conversation.brand_id;
  IF v_team THEN
    v_display := COALESCE(NULLIF(btrim(v_brand_name), ''), v_conversation.name);
  ELSE
    SELECT COALESCE(NULLIF(btrim(p.display_name), ''),
                    NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''),
                    NULLIF(btrim(p.username), ''))
      INTO v_display FROM public.profiles p WHERE p.id = v_uid;
  END IF;

  -- A brand post carries the brand only: sender_id stays NULL on the message
  -- (every guest read path: rows, realtime, previews, list RPCs) and the
  -- author is kept in brand_guest_post_authors, which only the team reads.
  INSERT INTO public.messages(
    conversation_id, sender_id, content, message_type, reply_to_id, client_id,
    mentions, sender_kind, sender_display_name_snapshot, sender_role_snapshot,
    file_url, file_name, file_size, thumb_path, media_width, media_height, media_duration_ms, view_once
  ) VALUES (
    p_conversation_id, CASE WHEN v_team THEN NULL ELSE v_uid END, v_content, v_type, p_reply_to_id, p_client_id,
    v_mentions, CASE WHEN v_team THEN 'brand' ELSE 'guest' END, v_display,
    CASE WHEN v_team THEN 'brand' ELSE NULL END,
    CASE WHEN v_media THEN p_file_path END,
    CASE WHEN v_media THEN split_part(p_file_path, '/', 2) END,
    CASE WHEN v_media THEN v_object_size END,
    CASE WHEN v_media THEN p_thumb_path END,
    v_width, v_height, v_duration, false
  )
  RETURNING * INTO v_row;

  IF v_team THEN
    INSERT INTO public.brand_guest_post_authors(message_id, conversation_id, author_id)
    VALUES (v_row.id, p_conversation_id, v_uid);

    IF v_media THEN
      -- I-4931-BRAND-MEDIA-OWNERLESS: the object names no team member.
      SELECT EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema = 'storage' AND table_name = 'objects' AND column_name = 'owner_id')
        INTO v_has_owner_id;
      IF v_has_owner_id THEN
        EXECUTE $q$
          UPDATE storage.objects SET owner = NULL, owner_id = NULL
           WHERE bucket_id = 'message-attachments' AND name = ANY ($1)
        $q$ USING ARRAY[p_file_path, p_thumb_path];
      ELSE
        EXECUTE $q$
          UPDATE storage.objects SET owner = NULL
           WHERE bucket_id = 'message-attachments' AND name = ANY ($1)
        $q$ USING ARRAY[p_file_path, p_thumb_path];
      END IF;

      -- The per-owner storage cap no longer sees these bytes, so the author's
      -- brand posts in the last 24 hours count here, with what they still own.
      PERFORM pg_advisory_xact_lock(hashtextextended('issue_4114_chat_media_daily:' || v_uid::text, 0));
      v_used := public.issue_4114_chat_media_bytes_last_24h(v_uid, now())
        + COALESCE((SELECT sum(COALESCE(m.file_size, 0))
                      FROM public.brand_guest_post_authors a
                      JOIN public.messages m ON m.id = a.message_id
                     WHERE a.author_id = v_uid AND m.id <> v_row.id
                       AND m.created_at > now() - interval '24 hours'), 0);
      IF v_used + v_object_size + COALESCE(v_thumb_size, 0) > public.issue_4114_chat_media_daily_limit_bytes() THEN
        RAISE EXCEPTION 'chat_media_daily_limit'
          USING ERRCODE = 'P0001',
                HINT = 'You''ve reached today''s limit for photos and videos.';
      END IF;
    END IF;
    RETURN to_jsonb(v_row) || jsonb_build_object('author_id', v_uid);
  END IF;
  RETURN to_jsonb(v_row);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4459_send_brand_guest_message(uuid, text, uuid, uuid, jsonb, text, text, text, text, bigint, integer, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4459_send_brand_guest_message(uuid, text, uuid, uuid, jsonb, text, text, text, text, bigint, integer, integer, integer) TO authenticated;
COMMENT ON FUNCTION public.issue_4459_send_brand_guest_message(uuid, text, uuid, uuid, jsonb, text, text, text, text, bigint, integer, integer, integer) IS
  '#4459 send to a brand Guest chat; #4931 D7 adds photos, videos and GIFs (image/gif). Team posts carry no sender and their media objects no owner (I-4931-BRAND-MEDIA-OWNERLESS).';

-- ── 3. Guest-room media reads ────────────────────────────────────────────────
-- No new storage policy: message_attachments_select already reads through
-- issue_4114_can_read_chat_attachment, which since #4456 lets a member read an
-- object only while a live message in that chat points at it (or they own it),
-- and never an unsent one. The #4931 pg17 suite pins that for Guest chats
-- (S-UNSENT-UPLOAD, S-LIVE, S-UNSENT, S-OUTSIDER).

-- ── 4. G2: reactions as the brand ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.brand_guest_brand_reactions (
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  emoji text NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 16),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, emoji)
);
COMMENT ON TABLE public.brand_guest_brand_reactions IS
  'Issue #4931 G2: a brand''s reactions in its Guest chat. One row per message and emoji, naming no person, so guests see the brand react without learning which team member did. Written only by issue_4931_toggle_brand_guest_reaction.';
ALTER TABLE public.brand_guest_brand_reactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brand_guest_brand_reactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.brand_guest_brand_reactions TO authenticated;
GRANT ALL ON public.brand_guest_brand_reactions TO service_role;
DROP POLICY IF EXISTS brand_guest_brand_reactions_members_read ON public.brand_guest_brand_reactions;
CREATE POLICY brand_guest_brand_reactions_members_read ON public.brand_guest_brand_reactions
  FOR SELECT TO authenticated
  USING (public.is_conversation_participant(conversation_id, (SELECT auth.uid())));
CREATE INDEX IF NOT EXISTS brand_guest_brand_reactions_conversation_idx
  ON public.brand_guest_brand_reactions (conversation_id);

DO $publication$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                      WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
                        AND tablename = 'brand_guest_brand_reactions') THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.brand_guest_brand_reactions';
  END IF;
END
$publication$;

CREATE OR REPLACE FUNCTION public.issue_4931_toggle_brand_guest_reaction(p_message_id uuid, p_emoji text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_conversation uuid;
  v_emoji text := btrim(COALESCE(p_emoji, ''));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;
  IF char_length(v_emoji) < 1 OR char_length(v_emoji) > 16 THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'emoji';
  END IF;
  SELECT m.conversation_id INTO v_conversation
    FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id
   WHERE m.id = p_message_id AND c.linked_entity_type = 'brand_guests' AND m.deleted_at IS NULL;
  IF v_conversation IS NULL
     OR NOT public.is_conversation_participant(v_conversation, v_uid)
     OR NOT public.issue_4459_is_brand_guest_team(v_conversation, v_uid) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.brand_guest_brand_reactions WHERE message_id = p_message_id AND emoji = v_emoji;
  IF FOUND THEN
    RETURN jsonb_build_object('reacted', false, 'emoji', v_emoji);
  END IF;
  INSERT INTO public.brand_guest_brand_reactions(message_id, conversation_id, emoji)
  VALUES (p_message_id, v_conversation, v_emoji)
  ON CONFLICT (message_id, emoji) DO NOTHING;
  RETURN jsonb_build_object('reacted', true, 'emoji', v_emoji);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_toggle_brand_guest_reaction(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4931_toggle_brand_guest_reaction(uuid, text) TO authenticated;

-- A team member's own reaction row in a Guest chat would carry their user id
-- to every guest; they react as the brand instead.
CREATE OR REPLACE FUNCTION public.issue_4931_is_team_reaction_in_guest_room(p_message_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id
     WHERE m.id = p_message_id AND c.linked_entity_type = 'brand_guests'
       AND public.issue_4459_is_brand_guest_team(c.id, p_user_id)
  );
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_is_team_reaction_in_guest_room(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4931_is_team_reaction_in_guest_room(uuid, uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS direct_message_reactions_brand_guests_team_as_brand ON public.direct_message_reactions;
CREATE POLICY direct_message_reactions_brand_guests_team_as_brand ON public.direct_message_reactions
  AS RESTRICTIVE
  FOR INSERT TO authenticated
  WITH CHECK (NOT public.issue_4931_is_team_reaction_in_guest_room(message_id, (SELECT auth.uid())));

-- ── 5. G1: by-hand check-in from the guest list, and undo ───────────────────
-- The same people who may scan (biz_ticket_scan, host_check_in_rsvp_guest)
-- may check in by hand. Undo is event manager and up: an undo turns a used
-- ticket back to valid, which biz_tickets_enforce_update allows only for
-- finance-and-up ranks, never for scanners.
CREATE OR REPLACE FUNCTION public.issue_4931_can_check_in(p_event_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT p_user_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event_id
             AND public.biz_brand_effective_rank(e.brand_id, p_user_id) >= public.biz_role_rank('event_manager'))
    OR EXISTS (SELECT 1 FROM public.event_scanners es WHERE es.event_id = p_event_id
                AND es.user_id = p_user_id AND es.removed_at IS NULL
                AND COALESCE((es.permissions->>'scan')::boolean, true))
    OR EXISTS (SELECT 1 FROM public.events e JOIN public.brand_team_members m ON m.brand_id = e.brand_id
                WHERE e.id = p_event_id AND m.user_id = p_user_id AND m.role = 'scanner'
                  AND m.removed_at IS NULL AND m.accepted_at IS NOT NULL)
  );
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_can_check_in(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.issue_4931_can_undo_check_in(p_event_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT p_user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.events e WHERE e.id = p_event_id
       AND public.biz_brand_effective_rank(e.brand_id, p_user_id) >= public.biz_role_rank('event_manager'));
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_can_undo_check_in(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Is the event open for entry now (the scan windows: 120 min before a date's
-- start to 360 min after its end; an event with no dates is always open)?
CREATE OR REPLACE FUNCTION public.issue_4931_event_entry_window(p_event_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id) THEN 'open'
    WHEN EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id
                  AND now() BETWEEN d.start_at - interval '120 minutes' AND d.end_at + interval '360 minutes') THEN 'open'
    WHEN EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id
                  AND d.start_at - interval '120 minutes' > now()) THEN 'not_yet_open'
    ELSE 'event_ended'
  END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_event_entry_window(uuid) FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.issue_4931_manual_check_ins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  roster_key text NOT NULL,
  actor_id uuid NOT NULL,
  checked_in_at timestamptz NOT NULL,
  ticket_ids uuid[] NOT NULL DEFAULT '{}',
  rsvp_id uuid NULL,
  guest_ids uuid[] NOT NULL DEFAULT '{}',
  undone_at timestamptz NULL,
  undone_by uuid NULL
);
COMMENT ON TABLE public.issue_4931_manual_check_ins IS
  'Issue #4931 G1: each by-hand check-in from the Host guest list (what it admitted, so an undo reverts exactly that). Written and read only by the #4931 check-in RPCs.';
ALTER TABLE public.issue_4931_manual_check_ins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.issue_4931_manual_check_ins FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.issue_4931_manual_check_ins TO service_role;
CREATE INDEX IF NOT EXISTS issue_4931_manual_check_ins_event_idx
  ON public.issue_4931_manual_check_ins (event_id, checked_in_at DESC);

-- Checks in everyone on one guest-list row who can come in now: each live,
-- single-admission ticket (a day-by-day pass is scanned), and for an approved
-- going RSVP the booker and every unclaimed plus-one. Answers result
-- success | duplicate | not_yet_open | event_ended | revoked | not_eligible |
-- scan_needed, the check-in id (for undo) and how many came in.
CREATE OR REPLACE FUNCTION public.issue_4931_roster_check_in(p_event_id uuid, p_roster_key text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_now timestamptz := now();
  v_match text[];
  v_kind text;
  v_id uuid;
  v_event public.events%ROWTYPE;
  v_window text;
  v_tickets uuid[] := '{}';
  v_day_passes integer := 0;
  v_pending_tickets integer := 0;
  v_used_tickets integer := 0;
  v_ticket record;
  v_rsvp public.event_rsvps%ROWTYPE;
  v_rsvp_found boolean := false;
  v_rsvp_in boolean := false;
  v_guests uuid[] := '{}';
  v_pending_rsvp integer := 0;
  v_outside text;
  v_check_in_id uuid;
  v_admitted integer;
BEGIN
  IF v_actor IS NULL OR NOT public.issue_4931_can_check_in(p_event_id, v_actor) THEN
    RAISE EXCEPTION 'scanner_not_authorized' USING ERRCODE = '42501';
  END IF;
  v_match := regexp_match(COALESCE(p_roster_key, ''),
    '^(person|rsvp|order):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
  IF v_match IS NULL THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'roster_key';
  END IF;
  v_kind := v_match[1];
  v_id := v_match[2]::uuid;

  SELECT * INTO v_event FROM public.events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'scanner_not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_event.deleted_at IS NOT NULL OR v_event.status = 'cancelled' THEN
    RETURN jsonb_build_object('result', 'revoked', 'admitted', 0);
  END IF;
  v_window := public.issue_4931_event_entry_window(p_event_id);

  -- Tickets on the row (the roster's own person / order rules), locked.
  FOR v_ticket IN
    SELECT t.id, t.status, o.payment_status, o.booked_start_at, o.event_date_id,
           EXISTS (SELECT 1 FROM public.ticket_event_dates ted WHERE ted.ticket_id = t.id) AS day_pass
      FROM public.tickets t JOIN public.orders o ON o.id = t.order_id
     WHERE t.event_id = p_event_id
       AND CASE v_kind
         WHEN 'order' THEN o.id = v_id
         WHEN 'person' THEN (
           EXISTS (SELECT 1 FROM public.brand_person_source_links holder
                    WHERE holder.brand_person_id = v_id AND holder.source_kind = 'ticket_holder'
                      AND holder.source_id = t.id AND holder.detached_at IS NULL)
           OR (EXISTS (SELECT 1 FROM public.brand_person_source_links buyer
                        WHERE buyer.brand_person_id = v_id AND buyer.source_kind = 'order'
                          AND buyer.source_id = o.id AND buyer.detached_at IS NULL)
               AND NOT EXISTS (SELECT 1 FROM public.brand_person_source_links holder
                                WHERE holder.source_kind = 'ticket_holder' AND holder.source_id = t.id
                                  AND holder.detached_at IS NULL)))
         ELSE false END
     ORDER BY t.id
     FOR UPDATE OF t
  LOOP
    IF v_ticket.payment_status = 'paid' AND v_ticket.status = 'used' THEN
      v_used_tickets := v_used_tickets + 1;
    END IF;
    CONTINUE WHEN v_ticket.payment_status <> 'paid' OR v_ticket.status <> 'valid';
    v_pending_tickets := v_pending_tickets + 1;
    IF v_ticket.day_pass THEN
      v_day_passes := v_day_passes + 1;
      CONTINUE;
    END IF;
    IF v_event.event_type = 'experience' AND v_ticket.booked_start_at IS NOT NULL THEN
      DECLARE
        v_len interval;
      BEGIN
        SELECT GREATEST(COALESCE(d.end_at - d.start_at, interval '2 hours'), interval '2 hours') INTO v_len
          FROM public.event_dates d WHERE d.id = v_ticket.event_date_id;
        v_len := COALESCE(v_len, interval '2 hours');
        IF v_now < v_ticket.booked_start_at - interval '120 minutes' THEN
          v_outside := COALESCE(v_outside, 'not_yet_open');
          CONTINUE;
        ELSIF v_now > v_ticket.booked_start_at + v_len + interval '360 minutes' THEN
          v_outside := COALESCE(v_outside, 'event_ended');
          CONTINUE;
        END IF;
      END;
    ELSIF v_window <> 'open' THEN
      v_outside := COALESCE(v_outside, v_window);
      CONTINUE;
    END IF;
    v_tickets := v_tickets || v_ticket.id;
  END LOOP;

  -- The RSVP on the row: approved and going only.
  IF v_kind IN ('person', 'rsvp') THEN
    IF v_kind = 'rsvp' THEN
      SELECT r.* INTO v_rsvp FROM public.event_rsvps r WHERE r.id = v_id AND r.event_id = p_event_id FOR UPDATE;
    ELSE
      SELECT r.* INTO v_rsvp FROM public.brand_person_source_links l
        JOIN public.event_rsvps r ON l.source_kind = 'event_rsvp' AND r.id = l.source_id
       WHERE l.brand_person_id = v_id AND l.detached_at IS NULL AND r.event_id = p_event_id
       ORDER BY r.updated_at DESC, r.id DESC LIMIT 1 FOR UPDATE OF r;
    END IF;
    v_rsvp_found := FOUND;
    IF v_rsvp_found AND v_rsvp.rsvp_status = 'going' AND v_rsvp.approval_status = 'approved' THEN
      v_pending_rsvp := (CASE WHEN v_rsvp.checked_in_at IS NULL THEN 1 ELSE 0 END)
        + (SELECT count(*)::integer FROM public.event_rsvp_guests g
            WHERE g.rsvp_id = v_rsvp.id AND g.checked_in_at IS NULL AND g.claimed_at IS NULL);
      IF v_pending_rsvp > 0 THEN
        IF v_window <> 'open' THEN
          v_outside := COALESCE(v_outside, v_window);
        ELSE
          v_rsvp_in := v_rsvp.checked_in_at IS NULL;
          SELECT COALESCE(array_agg(g.id ORDER BY g.id), '{}') INTO v_guests
            FROM public.event_rsvp_guests g
           WHERE g.rsvp_id = v_rsvp.id AND g.checked_in_at IS NULL AND g.claimed_at IS NULL;
        END IF;
      END IF;
    END IF;
  END IF;

  v_admitted := cardinality(v_tickets) + (CASE WHEN v_rsvp_in THEN 1 ELSE 0 END) + cardinality(v_guests);
  IF v_admitted = 0 THEN
    RETURN jsonb_build_object('admitted', 0, 'result', CASE
      WHEN v_outside IS NOT NULL THEN v_outside
      WHEN v_day_passes > 0 THEN 'scan_needed'
      WHEN v_pending_tickets = 0 AND v_pending_rsvp = 0
           AND (v_used_tickets > 0
                OR (v_rsvp_found AND v_rsvp.rsvp_status = 'going' AND v_rsvp.approval_status = 'approved')) THEN 'duplicate'
      ELSE 'not_eligible' END);
  END IF;

  INSERT INTO public.issue_4931_manual_check_ins(event_id, roster_key, actor_id, checked_in_at, ticket_ids, rsvp_id, guest_ids)
  VALUES (p_event_id, p_roster_key, v_actor, v_now, v_tickets, CASE WHEN v_rsvp_in THEN v_rsvp.id END, v_guests)
  RETURNING id INTO v_check_in_id;

  IF cardinality(v_tickets) > 0 THEN
    UPDATE public.tickets SET status = 'used', used_at = v_now, used_by_scanner_id = v_actor
     WHERE id = ANY (v_tickets);
    INSERT INTO public.scan_events(ticket_id, event_id, scanner_user_id, scan_result, client_offline, synced_at, metadata)
    SELECT x, p_event_id, v_actor, 'success', false, v_now,
           jsonb_build_object('source', 'host-manual', 'checkInId', v_check_in_id)
      FROM unnest(v_tickets) AS x;
  END IF;
  IF v_rsvp_in THEN
    UPDATE public.event_rsvps SET checked_in_at = v_now, checked_in_by = v_actor WHERE id = v_rsvp.id;
    INSERT INTO public.rsvp_scan_events(requested_event_id, matched_event_id, rsvp_id, guest_id, scanner_user_id, outcome, metadata)
    VALUES (p_event_id, p_event_id, v_rsvp.id, NULL, v_actor, 'success',
            jsonb_build_object('source', 'host-manual', 'checkInId', v_check_in_id));
  END IF;
  IF cardinality(v_guests) > 0 THEN
    UPDATE public.event_rsvp_guests SET checked_in_at = v_now, checked_in_by = v_actor WHERE id = ANY (v_guests);
    INSERT INTO public.rsvp_scan_events(requested_event_id, matched_event_id, rsvp_id, guest_id, scanner_user_id, outcome, metadata)
    SELECT p_event_id, p_event_id, NULL, g, v_actor, 'success',
           jsonb_build_object('source', 'host-manual', 'checkInId', v_check_in_id)
      FROM unnest(v_guests) AS g;
  END IF;

  RETURN jsonb_build_object('result', 'success', 'checkInId', v_check_in_id, 'admitted', v_admitted,
    'scanNeeded', v_day_passes);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_roster_check_in(uuid, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.issue_4931_roster_check_in(uuid, text) TO authenticated;

-- Undo one by-hand check-in within 10 minutes: only what it admitted, and only
-- while each is still exactly as it left it (a later scan or change stays).
CREATE OR REPLACE FUNCTION public.issue_4931_undo_roster_check_in(p_check_in_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_row public.issue_4931_manual_check_ins%ROWTYPE;
  v_reverted integer := 0;
  v_n integer;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO v_row FROM public.issue_4931_manual_check_ins WHERE id = p_check_in_id FOR UPDATE;
  IF NOT FOUND OR NOT public.issue_4931_can_undo_check_in(v_row.event_id, v_actor) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  IF v_row.undone_at IS NOT NULL THEN
    RETURN jsonb_build_object('result', 'already_undone', 'reverted', 0);
  END IF;
  IF v_row.checked_in_at < now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'undo_expired' USING ERRCODE = '22023', DETAIL = 'undo_window';
  END IF;

  UPDATE public.tickets SET status = 'valid', used_at = NULL, used_by_scanner_id = NULL
   WHERE id = ANY (v_row.ticket_ids) AND status = 'used'
     AND used_at = v_row.checked_in_at AND used_by_scanner_id = v_row.actor_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_reverted := v_reverted + v_n;
  -- An RSVP check-in is recorded once (rsvp_scan_events_*_success_once), so
  -- the undone success row goes too: a later scan or tap can admit them again.
  IF v_row.rsvp_id IS NOT NULL THEN
    UPDATE public.event_rsvps SET checked_in_at = NULL, checked_in_by = NULL
     WHERE id = v_row.rsvp_id AND checked_in_at = v_row.checked_in_at;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 THEN
      DELETE FROM public.rsvp_scan_events WHERE rsvp_id = v_row.rsvp_id AND outcome = 'success';
    END IF;
    v_reverted := v_reverted + v_n;
  END IF;
  WITH reverted AS (
    UPDATE public.event_rsvp_guests SET checked_in_at = NULL, checked_in_by = NULL
     WHERE id = ANY (v_row.guest_ids) AND checked_in_at = v_row.checked_in_at
    RETURNING id
  ), cleared AS (
    DELETE FROM public.rsvp_scan_events e USING reverted r
     WHERE e.guest_id = r.id AND e.outcome = 'success'
  )
  SELECT count(*) INTO v_n FROM reverted;
  v_reverted := v_reverted + v_n;

  UPDATE public.issue_4931_manual_check_ins SET undone_at = now(), undone_by = v_actor WHERE id = v_row.id;
  RETURN jsonb_build_object('result', 'undone', 'reverted', v_reverted);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_undo_roster_check_in(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.issue_4931_undo_roster_check_in(uuid) TO authenticated;

-- Undo an RSVP plus-one's check-in (host_check_in_rsvp_guest or a scan) within
-- 10 minutes of it.
CREATE OR REPLACE FUNCTION public.issue_4931_undo_rsvp_guest_check_in(p_guest_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_event uuid;
  v_guest public.event_rsvp_guests%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;
  SELECT r.event_id INTO v_event
    FROM public.event_rsvp_guests g JOIN public.event_rsvps r ON r.id = g.rsvp_id
   WHERE g.id = p_guest_id;
  IF v_event IS NULL OR NOT public.issue_4931_can_undo_check_in(v_event, v_actor) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_guest FROM public.event_rsvp_guests WHERE id = p_guest_id FOR UPDATE;
  IF v_guest.checked_in_at IS NULL THEN
    RETURN jsonb_build_object('result', 'not_checked_in');
  END IF;
  IF v_guest.checked_in_at < now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'undo_expired' USING ERRCODE = '22023', DETAIL = 'undo_window';
  END IF;
  UPDATE public.event_rsvp_guests SET checked_in_at = NULL, checked_in_by = NULL WHERE id = p_guest_id;
  -- Recorded once per plus-one: the success row goes so they can come in again.
  DELETE FROM public.rsvp_scan_events WHERE guest_id = p_guest_id AND outcome = 'success';
  RETURN jsonb_build_object('result', 'undone');
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_undo_rsvp_guest_check_in(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.issue_4931_undo_rsvp_guest_check_in(uuid) TO authenticated;

-- ── 6. G5: checked-in count in the roster summary ───────────────────────────
-- biz_guest_roster_list (20290113003281) gains summary.checkedIn: rows with
-- anyone checked in. Patched in place from its live definition so nothing
-- else in the 240-line function changes; fails closed if the anchor moved.
DO $roster$
DECLARE
  v_def text := pg_get_functiondef(
    'public.biz_guest_roster_list(uuid, text, text, text, jsonb, integer)'::regprocedure);
  v_anchor constant text := E'''all'',v_count,\n';
BEGIN
  IF position('''checkedIn'',(SELECT count(*) FROM jsonb_array_elements(v_all)' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION '#4931: biz_guest_roster_list summary anchor not found exactly once';
  END IF;
  EXECUTE replace(v_def, v_anchor,
    v_anchor || E'    ''checkedIn'',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE (x->>''checkedIn'')::boolean),\n');
END
$roster$;
