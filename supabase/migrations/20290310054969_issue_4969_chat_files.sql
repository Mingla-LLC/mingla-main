-- Issue #4969 M2: files in chats are checked before anyone else sees them,
-- and the brand Guest chat takes files and GIFs.
--
--   1. message-attachments allows photos, videos and one document list (PDF,
--      Word, Excel, PowerPoint, plain text, CSV). ZIP and audio leave the
--      bucket. The document list is issue_4969_is_chat_document_mime and
--      CHAT_DOCUMENT_MIME_TYPES in packages/offering-rendering/chatFiles.ts
--      (a regression test compares them).
--   2. messages.file_check_status: 'pending' | 'ok' | 'refused'. A new file
--      message is always born 'pending' (whatever a client sent); only the
--      server (the chat-file-verify edge function, service role) changes it.
--      Older file rows keep NULL and read as checked.
--   3. I-4969-CHAT-FILE-CHECKED: a file message that is not 'ok' is read only by
--      its sender (or, for a brand Guest chat post, its team author). Enforced
--      on every read of public.messages (a restrictive SELECT policy, so old
--      app versions are covered too) and on the file itself in storage.
--   4. A file may carry a thumbnail (a PDF's first page, made on the sender's
--      phone), the same sibling path as photo thumbnails.
--   5. issue_4459_send_brand_guest_message: dropped and recreated with the 13
--      existing arguments plus p_file_name and p_gif (both defaulted, so every
--      existing call still resolves). It accepts 'gif' (a GIPHY reference, no
--      file; see M1) and 'file' (the document list, checked against the stored
--      object) for the team and guests (D7). Team posts stay ownerless
--      (I-4931-BRAND-MEDIA-OWNERLESS).
--   6. pg_cron 'chat-file-verify-retry' every 2 minutes re-checks files still
--      pending after 60 seconds (old app versions and dropped calls), with the
--      vault service_role_key like every other cron here. No new secret.
--      The retry CLAIMS its batch (issue_4969_claim_pending_file_checks,
--      service role only): never-tried files first, then newest first, at most
--      two per sender a run, and each claim counts a try
--      (messages.file_check_attempts, file_check_claimed_at; server-owned like
--      the status). The function refuses a file still unreadable on its fifth
--      try or after an hour, so rows with no stored object cannot hold the
--      queue and newer files are always reached (Rework 1, P2-2).
--   7. The job is registered in public.ops_cron_registry (#4943 B1: class B
--      wake-up kick, no money), so issue_4943_cron_registry_drift() stays empty.
--
-- Read-only probe (run against the target before apply; aggregates only):
--
--   SELECT pg_get_function_identity_arguments(oid) FROM pg_proc
--    WHERE proname = 'issue_4459_send_brand_guest_message';
--     -- expect the 13 arguments of 20290125004931
--   SELECT allowed_mime_types FROM storage.buckets WHERE id = 'message-attachments';
--   SELECT count(*) FROM public.messages WHERE message_type = 'file';        -- legacy rows stay NULL (readable)
--   SELECT count(*) FROM storage.objects WHERE bucket_id = 'message-attachments'
--      AND lower(metadata->>'mimetype') IN ('application/zip', 'audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav');
--     -- existing objects stay readable; only new uploads are refused
--   SELECT policyname, permissive, cmd FROM pg_policies WHERE schemaname = 'public' AND tablename = 'messages';
--   SELECT jobname FROM cron.job WHERE jobname = 'chat-file-verify-retry';   -- expect no row
--   SELECT name FROM vault.decrypted_secrets WHERE name IN ('supabase_url', 'service_role_key');  -- expect both
--
-- Rollback (a new forward migration): restore the 13-argument RPC body from
-- 20290125004931, the storage read and shape bodies from 20280721004456, drop
-- messages_file_checked_for_others, the two triggers, the claim function, the
-- three columns and the cron job and its ops_cron_registry row, and restore the
-- bucket list of 20271230034114.

-- ── 1. The document list and the bucket ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4969_is_chat_document_mime(p_mime text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT lower(COALESCE(p_mime, '')) = ANY (ARRAY[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv'
  ]::text[]);
$function$;
REVOKE ALL ON FUNCTION public.issue_4969_is_chat_document_mime(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4969_is_chat_document_mime(text) TO authenticated, service_role;
COMMENT ON FUNCTION public.issue_4969_is_chat_document_mime(text) IS
  '#4969: the one chat document list (PDF, Word, Excel, PowerPoint, text, CSV). Keep in step with CHAT_DOCUMENT_MIME_TYPES in packages/offering-rendering/chatFiles.ts.';

DO $bucket$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL AND EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'allowed_mime_types'
  ) THEN
    EXECUTE $q$
      UPDATE storage.buckets
         SET allowed_mime_types =
           -- Photos and videos as before, then CHAT_DOCUMENT_MIME_TYPES (no zip, no audio).
           ARRAY[
             'image/jpeg','image/png','image/gif','image/webp','image/heic','image/heif',
             'video/mp4','video/quicktime','video/x-m4v','video/3gpp','video/webm',
             'application/pdf',
             'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
             'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
             'application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation',
             'text/plain','text/csv'
           ]::text[]
       WHERE id = 'message-attachments'
    $q$;
  END IF;
END
$bucket$;

-- ── 2. file_check_status, born pending, changed only by the server ──────────
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS file_check_status text NULL;
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_file_check_status_check;
ALTER TABLE public.messages ADD CONSTRAINT messages_file_check_status_check
  CHECK (file_check_status IS NULL OR file_check_status IN ('pending', 'ok', 'refused'));
COMMENT ON COLUMN public.messages.file_check_status IS
  '#4969 I-4969-CHAT-FILE-CHECKED: a file message is pending until chat-file-verify reads its first bytes (ok or refused). NULL on messages from before #4969 and on every other type.';

-- The retry's bookkeeping (Rework 1, P2-2): how many times the retry has
-- claimed a pending file, and when it last did. Server-owned like the status.
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS file_check_attempts smallint NOT NULL DEFAULT 0;
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS file_check_claimed_at timestamptz NULL;
COMMENT ON COLUMN public.messages.file_check_attempts IS
  '#4969: times the chat-file-verify retry claimed this pending file (issue_4969_claim_pending_file_checks). Server-owned.';
COMMENT ON COLUMN public.messages.file_check_claimed_at IS
  '#4969: when the chat-file-verify retry last claimed this pending file. Server-owned.';

CREATE INDEX IF NOT EXISTS messages_file_check_pending_idx
  ON public.messages (created_at)
  WHERE file_check_status = 'pending';

CREATE OR REPLACE FUNCTION public.issue_4969_file_check_status_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  -- App clients (and the SECURITY DEFINER RPCs they call) run as
  -- authenticated or anon; the edge function and migrations do not.
  v_client boolean := COALESCE(auth.role(), '') IN ('authenticated', 'anon');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.message_type = 'file' THEN
      NEW.file_check_status := CASE WHEN v_client THEN 'pending'
                                    ELSE COALESCE(NEW.file_check_status, 'pending') END;
    ELSIF v_client THEN
      NEW.file_check_status := NULL;
    END IF;
    -- The retry's bookkeeping starts clean whatever a client sent.
    IF v_client THEN
      NEW.file_check_attempts := 0;
      NEW.file_check_claimed_at := NULL;
    END IF;
    RETURN NEW;
  END IF;
  IF v_client AND (
       NEW.file_check_status IS DISTINCT FROM OLD.file_check_status
    OR NEW.file_check_attempts IS DISTINCT FROM OLD.file_check_attempts
    OR NEW.file_check_claimed_at IS DISTINCT FROM OLD.file_check_claimed_at
  ) THEN
    RAISE EXCEPTION 'file_check_is_server_owned' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4969_file_check_status_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_4969_file_check_status_insert ON public.messages;
CREATE TRIGGER issue_4969_file_check_status_insert
  BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.issue_4969_file_check_status_guard();
DROP TRIGGER IF EXISTS issue_4969_file_check_status_update ON public.messages;
CREATE TRIGGER issue_4969_file_check_status_update
  BEFORE UPDATE OF file_check_status, file_check_attempts, file_check_claimed_at ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.issue_4969_file_check_status_guard();

-- The retry's batch, claimed in one statement (Rework 1, P2-2). Pending, not
-- deleted, older than p_min_age_seconds, not claimed in the last
-- p_retry_after_seconds; never-tried rows first, then newest first; at most
-- two per sender (a brand post counts by its chat), so one sender's rows can
-- never fill a run; each claimed row's try count goes up by one. The caller
-- (chat-file-verify) refuses a file still unreadable on its fifth try.
CREATE OR REPLACE FUNCTION public.issue_4969_claim_pending_file_checks(
  p_limit integer,
  p_min_age_seconds integer,
  p_retry_after_seconds integer
)
RETURNS TABLE (
  id uuid,
  conversation_id uuid,
  sender_id uuid,
  message_type text,
  file_url text,
  thumb_path text,
  file_check_status text,
  deleted_at timestamptz,
  created_at timestamptz,
  file_check_attempts smallint
)
LANGUAGE sql
VOLATILE
SET search_path = public, pg_temp
AS $function$
  WITH eligible AS (
    SELECT m.id, m.created_at, m.file_check_claimed_at,
           row_number() OVER (
             PARTITION BY COALESCE(m.sender_id, m.conversation_id)
             ORDER BY m.file_check_claimed_at ASC NULLS FIRST, m.created_at DESC, m.id
           ) AS per_sender
      FROM public.messages m
     WHERE m.file_check_status = 'pending'
       AND m.deleted_at IS NULL
       AND m.created_at < now() - make_interval(secs => GREATEST(p_min_age_seconds, 0))
       AND (m.file_check_claimed_at IS NULL
            OR m.file_check_claimed_at < now() - make_interval(secs => GREATEST(p_retry_after_seconds, 0)))
  ), picked AS (
    SELECT e.id
      FROM eligible e
     WHERE e.per_sender <= 2
     ORDER BY e.file_check_claimed_at ASC NULLS FIRST, e.created_at DESC, e.id
     LIMIT LEAST(GREATEST(p_limit, 0), 100)
  )
  UPDATE public.messages m
     SET file_check_attempts = LEAST(m.file_check_attempts + 1, 32767),
         file_check_claimed_at = now()
    FROM picked
   WHERE m.id = picked.id
     AND m.file_check_status = 'pending'
  RETURNING m.id, m.conversation_id, m.sender_id, m.message_type::text, m.file_url::text, m.thumb_path::text,
            m.file_check_status::text, m.deleted_at, m.created_at, m.file_check_attempts;
$function$;
REVOKE ALL ON FUNCTION public.issue_4969_claim_pending_file_checks(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4969_claim_pending_file_checks(integer, integer, integer) TO service_role;
COMMENT ON FUNCTION public.issue_4969_claim_pending_file_checks(integer, integer, integer) IS
  '#4969 chat-file-verify retry batch: never-tried first, newest first, at most two per sender, one try counted per claim. Service role only.';

-- ── 3. I-4969-CHAT-FILE-CHECKED: unchecked files are the sender's alone ────
-- A brand Guest chat post has no sender_id (#4459); its team author is kept
-- in brand_guest_post_authors, which only the team reads, so the author check
-- runs with the definer's rights. It is reached only for a file that is not
-- ok and not the reader's own by sender_id (rare), never on ordinary rows.
CREATE OR REPLACE FUNCTION public.issue_4969_is_brand_post_author(p_message_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- plpgsql, so the table is looked up when the function runs, not when it is
  -- created (the pre-#1931 replay lanes create it before the #4459 table exists).
  RETURN p_user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.brand_guest_post_authors a
     WHERE a.message_id = p_message_id AND a.author_id = p_user_id
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4969_is_brand_post_author(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4969_is_brand_post_author(uuid, uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS messages_file_checked_for_others ON public.messages;
CREATE POLICY messages_file_checked_for_others ON public.messages AS RESTRICTIVE FOR SELECT
  USING (
    (message_type)::text IS DISTINCT FROM 'file'
    OR file_check_status IS NULL
    OR file_check_status = 'ok'
    OR sender_id = (SELECT auth.uid())
    OR (sender_id IS NULL AND public.issue_4969_is_brand_post_author(id, (SELECT auth.uid())))
  );

-- ── 4. Message shape: a file may carry its preview thumbnail ────────────────
-- Body copied from 20280721004456_issue_4456_unsend_and_delete_for_me.sql;
-- only the #4969 thumbnail line is new.
CREATE OR REPLACE FUNCTION public.issue_4114_enforce_view_once_shape()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_path_conversation uuid;
  v_is_path boolean := NEW.file_url IS NOT NULL AND NOT (NEW.file_url ~* '^https?://');
  v_client boolean := COALESCE(auth.role(), '') IN ('authenticated', 'anon');
BEGIN
  -- Server-owned send time and final purges (clients only; migrations and
  -- service code keep theirs).
  IF v_client THEN
    IF TG_OP = 'INSERT' THEN
      -- clock_timestamp(), not now(): two messages written in one transaction
      -- (#4111's enquiry RPCs stamp clock_timestamp() for thread order) keep
      -- their order instead of sharing the transaction's start time.
      NEW.created_at := clock_timestamp();
      IF NEW.view_once_purged_at IS NOT NULL THEN
        RAISE EXCEPTION 'view_once_purge_is_server_owned' USING ERRCODE = '23514';
      END IF;
      IF NEW.media_expired_at IS NOT NULL THEN
        RAISE EXCEPTION 'media_expiry_is_server_owned' USING ERRCODE = '23514';
      END IF;
      -- #4456: a new message is never born a tombstone.
      IF NEW.unsent_at IS NOT NULL OR NEW.unsent_kind IS NOT NULL OR NEW.unsent_by IS NOT NULL THEN
        RAISE EXCEPTION 'unsend_is_server_owned' USING ERRCODE = '23514';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'message_created_at_is_server_owned' USING ERRCODE = '23514';
      END IF;
      IF NEW.view_once_purged_at IS DISTINCT FROM OLD.view_once_purged_at THEN
        IF OLD.view_once_purged_at IS NOT NULL THEN
          RAISE EXCEPTION 'view_once_purge_is_final' USING ERRCODE = '23514';
        END IF;
        RAISE EXCEPTION 'view_once_purge_is_server_owned' USING ERRCODE = '23514';
      END IF;
      IF OLD.view_once_purged_at IS NOT NULL
         AND OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
        RAISE EXCEPTION 'view_once_purge_is_final' USING ERRCODE = '23514';
      END IF;
      IF NEW.media_expired_at IS DISTINCT FROM OLD.media_expired_at THEN
        RAISE EXCEPTION 'media_expiry_is_server_owned' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  -- #4456: a tombstone has no file to check.
  IF TG_OP = 'UPDATE' AND NEW.unsent_at IS NOT NULL AND NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- An update that leaves the path columns alone (an unsend, a purge mark, an
  -- expiry mark, an edit) is not re-checked.
  IF TG_OP = 'UPDATE'
     AND NEW.view_once IS NOT DISTINCT FROM OLD.view_once
     AND NEW.file_url IS NOT DISTINCT FROM OLD.file_url
     AND NEW.thumb_path IS NOT DISTINCT FROM OLD.thumb_path
     AND NEW.message_type IS NOT DISTINCT FROM OLD.message_type
     AND NEW.conversation_id IS NOT DISTINCT FROM OLD.conversation_id
     AND NEW.sender_id IS NOT DISTINCT FROM OLD.sender_id THEN
    RETURN NEW;
  END IF;

  IF v_is_path THEN
    v_path_conversation := public.issue_4114_chat_attachment_conversation(NEW.file_url);
    -- A message's own file is never a thumbnail name.
    IF v_path_conversation IS NULL OR public.issue_4114_is_chat_thumb_path(NEW.file_url) THEN
      RAISE EXCEPTION 'attachment_path_not_canonical' USING ERRCODE = '23514';
    END IF;
    IF v_path_conversation IS DISTINCT FROM NEW.conversation_id THEN
      RAISE EXCEPTION 'attachment_path_outside_conversation' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.file_url = NEW.file_url
        AND m.id IS DISTINCT FROM NEW.id
        AND m.sender_id IS DISTINCT FROM NEW.sender_id
    ) THEN
      RAISE EXCEPTION 'attachment_path_in_use' USING ERRCODE = '23514';
    END IF;
    -- #4456: an unsent message's file is never reused by a new message.
    IF EXISTS (
      SELECT 1 FROM public.message_unsend_evidence e
      WHERE e.file_path = NEW.file_url OR e.thumb_path = NEW.file_url
    ) THEN
      RAISE EXCEPTION 'attachment_path_in_use' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.view_once IS TRUE THEN
    IF NEW.message_type IS DISTINCT FROM 'image' AND NEW.message_type IS DISTINCT FROM 'video' THEN
      RAISE EXCEPTION 'view_once_requires_photo_or_video' USING ERRCODE = '23514';
    END IF;
    IF NOT v_is_path OR split_part(NEW.file_url, '/', 2) IS DISTINCT FROM 'once' THEN
      RAISE EXCEPTION 'view_once_requires_once_folder' USING ERRCODE = '23514';
    END IF;
    -- View once never has a thumbnail (the private placeholder stays as designed).
    IF NEW.thumb_path IS NOT NULL THEN
      RAISE EXCEPTION 'view_once_never_has_thumbnail' USING ERRCODE = '23514';
    END IF;
  ELSIF v_is_path AND split_part(NEW.file_url, '/', 2) = 'once' THEN
    RAISE EXCEPTION 'once_folder_requires_view_once' USING ERRCODE = '23514';
  END IF;

  -- A thumbnail is exactly the sibling of the message's own file, in its own
  -- conversation folder, on an ordinary photo or video, or (#4969) a file's
  -- first-page preview.
  IF NEW.thumb_path IS NOT NULL THEN
    IF NEW.message_type IS DISTINCT FROM 'image' AND NEW.message_type IS DISTINCT FROM 'video'
       AND NEW.message_type IS DISTINCT FROM 'file' THEN
      RAISE EXCEPTION 'thumbnail_requires_photo_or_video' USING ERRCODE = '23514';
    END IF;
    IF NOT public.issue_4114_is_chat_thumb_path(NEW.thumb_path)
       OR public.issue_4114_chat_attachment_conversation(NEW.thumb_path) IS DISTINCT FROM NEW.conversation_id THEN
      RAISE EXCEPTION 'thumbnail_path_not_canonical' USING ERRCODE = '23514';
    END IF;
    IF NOT v_is_path OR public.issue_4114_chat_thumb_sibling(NEW.file_url) IS DISTINCT FROM NEW.thumb_path THEN
      RAISE EXCEPTION 'thumbnail_path_not_sibling' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- Legacy public-bucket URLs (old messages) pass through untouched.
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4114_enforce_view_once_shape() FROM PUBLIC, anon, authenticated;

-- ── 3b. Storage read: an unchecked file is its uploader's alone ─────────────
-- Body copied from 20280721004456_issue_4456_unsend_and_delete_for_me.sql;
-- only the #4969 lines are new.
CREATE OR REPLACE FUNCTION public.issue_4114_can_read_chat_attachment(p_name text, p_owner uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_conversation uuid := public.issue_4114_chat_attachment_conversation(p_name);
  v_once boolean;
BEGIN
  IF p_user_id IS NULL OR v_conversation IS NULL THEN
    RETURN false;
  END IF;
  v_once := split_part(p_name, '/', 2) = 'once';

  -- #4456: unsent, kept privately for the 30-day store.
  IF EXISTS (
    SELECT 1 FROM public.message_unsend_evidence e
    WHERE e.file_path = p_name OR e.thumb_path = p_name
  ) THEN
    RETURN false;
  END IF;

  IF public.is_message_conversation_participant(v_conversation, p_user_id) THEN
    IF p_owner IS NOT NULL AND p_owner = p_user_id THEN
      RETURN true;
    END IF;
    IF v_once THEN
      RETURN false;
    END IF;
    -- #4969 I-4969-CHAT-FILE-CHECKED: a file not yet checked (or refused) is
    -- not read by anyone but its uploader.
    IF EXISTS (
      SELECT 1 FROM public.messages m
      WHERE (m.file_url = p_name OR m.thumb_path = p_name)
        AND m.message_type = 'file'
        AND m.file_check_status IN ('pending', 'refused')
    ) THEN
      RETURN false;
    END IF;
    -- #4456: only while a live message in this chat points at it.
    RETURN EXISTS (
      SELECT 1 FROM public.messages m
      WHERE (m.file_url = p_name OR m.thumb_path = p_name)
        AND m.conversation_id = v_conversation
        AND m.deleted_at IS NULL
    ) AND NOT EXISTS (
      SELECT 1 FROM public.messages m
      WHERE (m.file_url = p_name OR m.thumb_path = p_name)
        AND m.view_once
    );
  END IF;

  IF v_once THEN
    RETURN false;
  END IF;
  IF NOT public.issue_4114_is_event_chat_team_member(v_conversation, p_user_id) THEN
    RETURN false;
  END IF;
  -- #4969: the same for the event's brand team.
  IF EXISTS (
    SELECT 1 FROM public.messages m
    WHERE (m.file_url = p_name OR m.thumb_path = p_name)
      AND m.message_type = 'file'
      AND m.file_check_status IN ('pending', 'refused')
  ) THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.messages m
    WHERE (m.file_url = p_name OR m.thumb_path = p_name)
      AND m.conversation_id = v_conversation
      AND m.deleted_at IS NULL
      AND NOT m.view_once
  ) AND NOT EXISTS (
    SELECT 1 FROM public.messages m
    WHERE (m.file_url = p_name OR m.thumb_path = p_name)
      AND m.view_once
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4114_can_read_chat_attachment(text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4114_can_read_chat_attachment(text, uuid, uuid) TO authenticated, service_role;

-- ── 5. Guest chat send: + file and GIF ──────────────────────────────────────
-- Body copied from 20290125004931_issue_4931_brand_guest_media_checkin.sql;
-- the #4969 lines are new (types 'file' and 'gif', p_file_name, p_gif, the
-- document check, and the file thumbnail).
DROP FUNCTION IF EXISTS public.issue_4459_send_brand_guest_message(uuid, text, uuid, uuid, jsonb, text, text, text, text, bigint, integer, integer, integer);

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
  p_duration_ms integer DEFAULT NULL,
  p_file_name text DEFAULT NULL,
  p_gif jsonb DEFAULT NULL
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
  v_file_name text;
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

  -- #4931 D7: text, or a photo / video. #4969: a file (D7: team and guests)
  -- or a GIF by reference (no stored file).
  IF v_type NOT IN ('text', 'image', 'video', 'file', 'gif') THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'message_type';
  END IF;
  v_media := v_type IN ('image', 'video', 'file');
  IF v_type = 'gif' THEN
    -- I-4969-GIF-BY-REFERENCE: a GIF names no file and carries only a GIPHY reference.
    IF p_file_path IS NOT NULL OR p_thumb_path IS NOT NULL OR NOT public.issue_4969_gif_ref_is_valid(p_gif) THEN
      RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'gif';
    END IF;
    v_content := 'GIF';
  ELSIF p_gif IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'gif';
  ELSIF v_media THEN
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
  -- allowed photo / video / (#4969) document type and within the bucket's
  -- size, that no message (in any chat) already points at. The thumbnail is
  -- its sibling or nothing (#4969: for a file, only a PDF's first page).
  IF v_media THEN
    IF p_file_path IS NULL
       OR p_file_path !~ ('^' || p_conversation_id::text
         || CASE WHEN v_type = 'file'
              THEN '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|csv)$'
              ELSE '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|gif|webp|heic|heif|mp4|mov|m4v)$'
            END) THEN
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
       OR (v_type = 'file' AND NOT public.issue_4969_is_chat_document_mime(v_object_mime))
       OR (v_type = 'file' AND p_thumb_path IS NOT NULL AND v_object_mime <> 'application/pdf')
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
    v_width := CASE WHEN v_type <> 'file' AND p_width BETWEEN 1 AND 20000 AND p_height BETWEEN 1 AND 20000 THEN p_width END;
    v_height := CASE WHEN v_width IS NOT NULL THEN p_height END;
    v_duration := CASE WHEN v_type = 'video' AND p_duration_ms BETWEEN 0 AND 3600000 THEN p_duration_ms END;
    -- #4969: a file keeps the name the sender picked (one line, no folders,
    -- at most 255 characters); the object path is the fallback.
    v_file_name := NULLIF(btrim(regexp_replace(COALESCE(p_file_name, ''), '[/\\[:cntrl:]]', '', 'g')), '');
    IF v_type <> 'file' OR v_file_name IS NULL THEN
      v_file_name := split_part(p_file_path, '/', 2);
    END IF;
    v_file_name := left(v_file_name, 255);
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
  -- #4969: a file is born pending (issue_4969_file_check_status_guard).
  INSERT INTO public.messages(
    conversation_id, sender_id, content, message_type, reply_to_id, client_id,
    mentions, sender_kind, sender_display_name_snapshot, sender_role_snapshot,
    file_url, file_name, file_size, thumb_path, media_width, media_height, media_duration_ms, view_once,
    gif
  ) VALUES (
    p_conversation_id, CASE WHEN v_team THEN NULL ELSE v_uid END, v_content, v_type, p_reply_to_id, p_client_id,
    v_mentions, CASE WHEN v_team THEN 'brand' ELSE 'guest' END, v_display,
    CASE WHEN v_team THEN 'brand' ELSE NULL END,
    CASE WHEN v_media THEN p_file_path END,
    CASE WHEN v_media THEN v_file_name END,
    CASE WHEN v_media THEN v_object_size END,
    CASE WHEN v_media THEN p_thumb_path END,
    v_width, v_height, v_duration, false,
    CASE WHEN v_type = 'gif' THEN p_gif END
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
REVOKE ALL ON FUNCTION public.issue_4459_send_brand_guest_message(uuid, text, uuid, uuid, jsonb, text, text, text, text, bigint, integer, integer, integer, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4459_send_brand_guest_message(uuid, text, uuid, uuid, jsonb, text, text, text, text, bigint, integer, integer, integer, text, jsonb) TO authenticated;
COMMENT ON FUNCTION public.issue_4459_send_brand_guest_message(uuid, text, uuid, uuid, jsonb, text, text, text, text, bigint, integer, integer, integer, text, jsonb) IS
  '#4459 send to a brand Guest chat; #4931 D7 adds photos and videos; #4969 adds documents (checked by chat-file-verify before others see them) and GIFs by GIPHY reference. Team posts carry no sender and their media objects no owner (I-4931-BRAND-MEDIA-OWNERLESS).';

-- ── 6. Re-check files still pending (old app versions, dropped calls) ───────
-- Invoked the way every pg_cron edge call here is (vault supabase_url +
-- service_role_key; no new secret). The function re-checks at most a batch of
-- files pending for over 60 seconds and leaves errors pending for next time.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'chat-file-verify-retry') THEN
    PERFORM cron.unschedule('chat-file-verify-retry');
  END IF;
  PERFORM cron.schedule('chat-file-verify-retry', '*/2 * * * *', $job$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1)
             || '/functions/v1/chat-file-verify',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets
                                        WHERE name = 'service_role_key' LIMIT 1)),
      body := '{"action":"sweep"}'::jsonb,
      timeout_milliseconds := 60000)
  $job$);
END
$cron$;

-- ── 7. Register the job in the #4943 cron registry ──────────────────────────
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status)
VALUES ('chat-file-verify-retry', '*/2 * * * *', true, 'B', false, '20290310054969_issue_4969_chat_files.sql', 'live')
ON CONFLICT (jobname) DO UPDATE
  SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
      money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
