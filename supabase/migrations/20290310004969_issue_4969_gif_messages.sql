-- Issue #4969 M1: GIFs are sent by reference, never re-uploaded.
--
--   1. public.messages gets `gif jsonb` and message_type gains 'gif'. A GIF row
--      holds a GIPHY reference only: provider, id, the small moving renditions
--      (mp4, webp), a still, and the size. Every url must be on a GIPHY media
--      host. A GIF row has no file, no thumbnail, and content 'GIF' (old app
--      versions that do not know the type show the word "GIF", never a blank).
--      I-4969-GIF-BY-REFERENCE (with the business source test).
--   2. The brand Guest chat send RPC accepts 'gif' in M2
--      (20290310014969_issue_4969_chat_files.sql), which recreates it once for
--      both GIFs and files.
--
--   3. Unsend keeps no reference.
--   4. Team chat: team_messages.gif and team_post_gif (through team_post).
--   5. Brand groups: issue_4969_send_brand_group_gif (through
--      issue_3720_send_brand_group_message) and the list returns `gif`.
--
-- board_messages is retired since ORCH-0898 (collab chats live in
-- public.messages, so they get GIFs from section 2).
--
-- Nothing here backfills or guards existing rows: no row has message_type
-- 'gif' or a gif value yet, so both constraints validate. They are added
-- NOT VALID and validated separately so the scan does not hold the write lock.
-- Read-only probe (run against the target before apply; aggregates only):
--
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'messages_message_type_check';
--     -- expect the 8 values of 20280403044261 (text, image, video, file, card, system, brand_enquiry_card, plan)
--   SELECT count(*) FROM public.messages WHERE message_type = 'gif';   -- expect 0 (the CHECK refuses it today)
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'messages' AND column_name = 'gif';  -- expect no row
--
-- Rollback (a new forward migration): delete gif rows (or leave them: old
-- clients show "GIF"), drop messages_gif_shape, restore the 8-value type
-- CHECK, drop the gif column and the two functions.

-- ── 1. The shape of a GIF reference ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4969_is_giphy_media_url(p_url text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT p_url IS NOT NULL
     AND char_length(p_url) BETWEEN 1 AND 2048
     AND p_url ~ '^https://(media[0-9]*\.giphy\.com|i\.giphy\.com)/[^[:space:]"<>\\]+$';
$function$;
REVOKE ALL ON FUNCTION public.issue_4969_is_giphy_media_url(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4969_is_giphy_media_url(text) TO authenticated, service_role;
COMMENT ON FUNCTION public.issue_4969_is_giphy_media_url(text) IS
  '#4969: true for an https url on a GIPHY media host (media*.giphy.com or i.giphy.com).';

CREATE OR REPLACE FUNCTION public.issue_4969_gif_ref_is_valid(p_gif jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF p_gif IS NULL OR jsonb_typeof(p_gif) <> 'object' THEN
    RETURN false;
  END IF;
  -- Only the known keys; title is optional.
  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_gif) AS k(key)
     WHERE k.key NOT IN ('provider', 'id', 'mp4', 'webp', 'still', 'w', 'h', 'title')
  ) THEN
    RETURN false;
  END IF;
  IF p_gif->>'provider' IS DISTINCT FROM 'giphy'
     OR jsonb_typeof(p_gif->'id') IS DISTINCT FROM 'string'
     OR (p_gif->>'id') !~ '^[A-Za-z0-9]{1,64}$' THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(p_gif->'mp4') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_gif->'webp') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_gif->'still') IS DISTINCT FROM 'string'
     OR NOT public.issue_4969_is_giphy_media_url(p_gif->>'mp4')
     OR NOT public.issue_4969_is_giphy_media_url(p_gif->>'webp')
     OR NOT public.issue_4969_is_giphy_media_url(p_gif->>'still') THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(p_gif->'w') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_gif->'h') IS DISTINCT FROM 'number'
     OR (p_gif->>'w') !~ '^[0-9]{1,4}$'
     OR (p_gif->>'h') !~ '^[0-9]{1,4}$'
     OR (p_gif->>'w')::integer NOT BETWEEN 1 AND 4096
     OR (p_gif->>'h')::integer NOT BETWEEN 1 AND 4096 THEN
    RETURN false;
  END IF;
  IF p_gif ? 'title' AND (
       jsonb_typeof(p_gif->'title') IS DISTINCT FROM 'string'
       OR char_length(p_gif->>'title') > 140) THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4969_gif_ref_is_valid(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4969_gif_ref_is_valid(jsonb) TO authenticated, service_role;
COMMENT ON FUNCTION public.issue_4969_gif_ref_is_valid(jsonb) IS
  '#4969 I-4969-GIF-BY-REFERENCE: a GIF message''s reference is {provider:"giphy", id, mp4, webp, still, w, h[, title]} with every url on a GIPHY media host.';

-- ── 2. messages.gif and the 'gif' type ──────────────────────────────────────
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS gif jsonb NULL;
COMMENT ON COLUMN public.messages.gif IS
  '#4969: a GIPHY reference for message_type ''gif'' (never a stored file). See issue_4969_gif_ref_is_valid.';

ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_message_type_check;
ALTER TABLE public.messages ADD CONSTRAINT messages_message_type_check
  CHECK ((message_type)::text = ANY (ARRAY['text'::text, 'image'::text, 'video'::text, 'file'::text,
    'card'::text, 'system'::text, 'brand_enquiry_card'::text, 'plan'::text, 'gif'::text])) NOT VALID;
ALTER TABLE public.messages VALIDATE CONSTRAINT messages_message_type_check;

-- I-4969-GIF-BY-REFERENCE: 'gif' <=> a valid reference, and then no file, no
-- thumbnail, not view once, and the text fallback 'GIF'. An unsent GIF is a
-- tombstone like any other message: its reference is scrubbed (section 3).
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_gif_shape;
ALTER TABLE public.messages ADD CONSTRAINT messages_gif_shape
  CHECK (
    CASE
      WHEN (message_type)::text IS DISTINCT FROM 'gif' THEN gif IS NULL
      WHEN unsent_at IS NOT NULL THEN gif IS NULL
      ELSE public.issue_4969_gif_ref_is_valid(gif)
        AND file_url IS NULL
        AND thumb_path IS NULL
        AND view_once IS NOT TRUE
        AND content = 'GIF'
    END
  ) NOT VALID;
ALTER TABLE public.messages VALIDATE CONSTRAINT messages_gif_shape;

-- ── 3. A GIF can be unsent, and its tombstone keeps nothing ─────────────────
-- issue_4456_is_unsendable_type gains 'gif' (body otherwise unchanged from
-- 20280721004456). The #4456 tombstone trigger scrubs content and file
-- columns; this trigger (named to run after issue_4456_tombstone, triggers of
-- one timing fire in name order) also clears the GIF reference
-- (I-4456-UNSEND-SCRUBS for GIFs).
CREATE OR REPLACE FUNCTION public.issue_4456_is_unsendable_type(p_type text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(p_type, 'text') IN ('text', 'image', 'video', 'file', 'card', 'gif')
$$;
REVOKE ALL ON FUNCTION public.issue_4456_is_unsendable_type(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4456_is_unsendable_type(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.issue_4969_tombstone_scrubs_gif()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NEW.unsent_at IS NOT NULL AND NEW.gif IS NOT NULL THEN
    NEW.gif := NULL;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4969_tombstone_scrubs_gif() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_4969_tombstone_scrubs_gif ON public.messages;
CREATE TRIGGER issue_4969_tombstone_scrubs_gif
  BEFORE UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.issue_4969_tombstone_scrubs_gif();

-- ── 4. Team chat GIFs (#4969 SC-1.4) ────────────────────────────────────────
-- team_messages.gif: a GIPHY reference; the text is 'GIF' (the inbox excerpt
-- and old app versions read it). A deleted message keeps no reference, and a
-- GIF's words cannot be edited into something else.
ALTER TABLE public.team_messages ADD COLUMN IF NOT EXISTS gif jsonb NULL;
COMMENT ON COLUMN public.team_messages.gif IS
  '#4969: a GIF''s GIPHY reference (never a stored file). Written only by team_post_gif.';
ALTER TABLE public.team_messages DROP CONSTRAINT IF EXISTS team_messages_gif_shape;
ALTER TABLE public.team_messages ADD CONSTRAINT team_messages_gif_shape
  CHECK (gif IS NULL OR (deleted_at IS NULL AND body_md = 'GIF' AND public.issue_4969_gif_ref_is_valid(gif))) NOT VALID;
ALTER TABLE public.team_messages VALIDATE CONSTRAINT team_messages_gif_shape;

CREATE OR REPLACE FUNCTION public.issue_4969_team_delete_scrubs_gif()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND NEW.gif IS NOT NULL THEN
    NEW.gif := NULL;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4969_team_delete_scrubs_gif() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS issue_4969_team_delete_scrubs_gif ON public.team_messages;
CREATE TRIGGER issue_4969_team_delete_scrubs_gif
  BEFORE UPDATE ON public.team_messages
  FOR EACH ROW EXECUTE FUNCTION public.issue_4969_team_delete_scrubs_gif();

-- Body copied from 20280624034255_issue_4255_team_chat_functions.sql; only
-- the #4969 'gif' key is new.
CREATE OR REPLACE FUNCTION public.team_message_json(m public.team_messages, p_me uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', m.id, 'thread_id', m.thread_id, 'author_id', m.author_id,
    'author_name', public.team_chat_name(m.author_id),
    'body', CASE WHEN m.deleted_at IS NULL THEN m.body_md END,
    'mentions', CASE WHEN m.deleted_at IS NULL THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id', x, 'name', public.team_chat_name(x)) ORDER BY x) FROM unnest(m.mentions) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'everyone', m.mention_everyone AND m.deleted_at IS NULL,
    'reply_to', CASE WHEN m.reply_to_id IS NOT NULL THEN (SELECT jsonb_build_object('id', r.id, 'author_name', public.team_chat_name(r.author_id),
                    'excerpt', CASE WHEN r.deleted_at IS NULL THEN left(COALESCE(public.ops_one_line(r.body_md), ''), 120) END, 'deleted', r.deleted_at IS NOT NULL)
                  FROM public.team_messages r WHERE r.id = m.reply_to_id) END,
    'created_at', m.created_at, 'edited_at', m.edited_at, 'deleted', m.deleted_at IS NOT NULL, 'revision', m.revision,
    'mine', m.author_id = p_me,
    'reactions', CASE WHEN m.deleted_at IS NULL THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('emoji', r.emoji, 'count', r.n, 'mine', r.mine, 'names', r.names) ORDER BY r.first_at)
       FROM (SELECT x.emoji, count(*) AS n, bool_or(x.user_id = p_me) AS mine, min(x.created_at) AS first_at,
                    jsonb_agg(public.team_chat_name(x.user_id) ORDER BY x.created_at) AS names
               FROM public.team_message_reactions x WHERE x.message_id = m.id GROUP BY x.emoji) r), '[]'::jsonb) ELSE '[]'::jsonb END,
    'attachments', CASE WHEN m.deleted_at IS NULL THEN COALESCE((SELECT jsonb_agg(public.team_attachment_json(a) ORDER BY a.created_at, a.id)
       FROM public.team_message_attachments a WHERE a.message_id = m.id AND a.archived_at IS NULL), '[]'::jsonb) ELSE '[]'::jsonb END,
    -- #4969: a GIF's GIPHY reference (gone once deleted).
    'gif', CASE WHEN m.deleted_at IS NULL THEN m.gif END)
$$;

-- team_post_gif: the same post (membership, archive, reply, request key,
-- notices) through team_post with the words 'GIF', then the reference on that
-- row, in one transaction. A replayed request key returns the stored message.
CREATE OR REPLACE FUNCTION public.team_post_gif(p_thread_id uuid, p_gif jsonb, p_reply_to_id uuid DEFAULT NULL, p_request_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_result jsonb;
  v_id uuid;
  m public.team_messages;
BEGIN
  IF NOT public.issue_4969_gif_ref_is_valid(p_gif) THEN
    RAISE EXCEPTION 'invalid_message: That GIF could not be sent.' USING ERRCODE = '22023';
  END IF;
  v_result := public.team_post(p_thread_id, 'GIF', '{}'::uuid[], p_reply_to_id, NULL, false, p_request_key);
  v_id := (v_result->'message'->>'id')::uuid;
  IF COALESCE((v_result->>'replayed')::boolean, false) THEN
    RETURN v_result;
  END IF;
  UPDATE public.team_messages x SET gif = p_gif WHERE x.id = v_id RETURNING * INTO m;
  RETURN v_result || jsonb_build_object('message', public.team_message_json(m, m.author_id));
END;
$function$;
REVOKE ALL ON FUNCTION public.team_post_gif(uuid, jsonb, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.team_post_gif(uuid, jsonb, uuid, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.team_post_gif(uuid, jsonb, uuid, text) IS
  '#4969 I-4969-GIF-BY-REFERENCE: post a GIF in a team chat as its GIPHY reference (words ''GIF''), through team_post.';

-- ── 5. Brand group GIFs (#4969 SC-1.4) ──────────────────────────────────────
-- Brand groups live in public.messages (P3), so section 2's column and rule
-- apply. The send goes through issue_3720_send_brand_group_message with the
-- words 'GIF' (every access, actor-mode, mention and push rule unchanged),
-- then turns that row into the GIF in the same transaction.
CREATE OR REPLACE FUNCTION public.issue_4969_send_brand_group_gif(
  p_conversation_id uuid,
  p_gif jsonb,
  p_reply_to_id uuid DEFAULT NULL,
  p_actor_mode text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_id uuid;
BEGIN
  IF NOT public.issue_4969_gif_ref_is_valid(p_gif) THEN
    RAISE EXCEPTION 'invalid_message' USING ERRCODE = '22023';
  END IF;
  v_id := public.issue_3720_send_brand_group_message(p_conversation_id, 'GIF', p_reply_to_id, '{}'::uuid[], p_actor_mode, '{}'::uuid[]);
  UPDATE public.messages SET message_type = 'gif', gif = p_gif WHERE id = v_id;
  RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4969_send_brand_group_gif(uuid, jsonb, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4969_send_brand_group_gif(uuid, jsonb, uuid, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.issue_4969_send_brand_group_gif(uuid, jsonb, uuid, text) IS
  '#4969 I-4969-GIF-BY-REFERENCE: a GIF in a brand group, through issue_3720_send_brand_group_message, stored as its GIPHY reference.';

-- The list returns the reference (RETURNS TABLE gains `gif`, so drop and
-- recreate). Body copied from 20281202024579_issue_4579_mingla_admin_brand_access.sql;
-- only the #4969 column is new.
DROP FUNCTION IF EXISTS public.issue_3720_list_brand_group_messages(uuid, integer, timestamp with time zone);
CREATE FUNCTION public.issue_3720_list_brand_group_messages(p_conversation_id uuid, p_limit integer DEFAULT 80, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(id uuid, conversation_id uuid, sender_id uuid, content text, created_at timestamp with time zone, reply_to_id uuid, related_message_ids uuid[], sender_display_name text, sender_role text, reply_content text, reply_sender_display_name text, message_type text, file_id uuid, file_name text, file_size bigint, file_mime text, card_payload jsonb, sender_is_mingla_team boolean, reply_sender_is_mingla_team boolean, gif jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_brand_id uuid;
BEGIN
  IF NOT public.issue_3720_brand_group_can_access(p_conversation_id,auth.uid()) THEN
    RAISE EXCEPTION 'conversation_unavailable' USING ERRCODE='42501';
  END IF;
  SELECT c.brand_id INTO v_brand_id FROM public.conversations c WHERE c.id = p_conversation_id;
  RETURN QUERY
  SELECT m.id,m.conversation_id,m.sender_id,m.content,m.created_at,m.reply_to_id,m.related_message_ids,
    CASE WHEN sender_mt.is_mingla_team THEN public.issue_4579_admin_public_name(m.sender_id)
    ELSE COALESCE(NULLIF(btrim(m.sender_display_name_snapshot),''),NULLIF(btrim(p.display_name),''),
      NULLIF(btrim(concat_ws(' ',p.first_name,p.last_name)),''),NULLIF(btrim(p.username),''),'Mingla member') END,
    NULLIF(btrim(m.sender_role_snapshot),''),reply.content,
    CASE WHEN reply_mt.is_mingla_team THEN public.issue_4579_admin_public_name(reply.sender_id)
    ELSE COALESCE(NULLIF(btrim(reply.sender_display_name_snapshot),''),NULLIF(btrim(reply_profile.display_name),''),
      NULLIF(btrim(concat_ws(' ',reply_profile.first_name,reply_profile.last_name)),''),
      NULLIF(btrim(reply_profile.username),''),'Mingla member') END,
    m.message_type::text,f.id,f.original_filename,f.verified_size_bytes,f.verified_mime,
    CASE WHEN m.message_type::text = 'brand_enquiry_card'
      THEN jsonb_build_object(
        'kind', 'brand_enquiry_card',
        'enquiry_id', m.card_payload->>'enquiry_id',
        'topic_label', m.card_payload->>'topic_label')
    END,
    sender_mt.is_mingla_team,
    coalesce(reply_mt.is_mingla_team, false),
    -- #4969: a GIF's GIPHY reference.
    m.gif
  FROM public.messages m
  LEFT JOIN public.profiles p ON p.id=m.sender_id
  LEFT JOIN public.messages reply ON reply.id=m.reply_to_id AND reply.conversation_id=m.conversation_id
  LEFT JOIN public.profiles reply_profile ON reply_profile.id=reply.sender_id
  LEFT JOIN public.brand_group_files f ON f.message_id=m.id AND f.state='ready'
  CROSS JOIN LATERAL (
    SELECT coalesce(m.sender_role_snapshot, '') <> 'Mingla Support'
       AND public.issue_4579_is_mingla_team_member(v_brand_id, m.sender_id) AS is_mingla_team
  ) sender_mt
  LEFT JOIN LATERAL (
    SELECT coalesce(reply.sender_role_snapshot, '') <> 'Mingla Support'
       AND public.issue_4579_is_mingla_team_member(v_brand_id, reply.sender_id) AS is_mingla_team
     WHERE reply.id IS NOT NULL
  ) reply_mt ON true
  WHERE m.conversation_id=p_conversation_id AND m.deleted_at IS NULL
    AND (p_before IS NULL OR m.created_at<p_before)
  ORDER BY m.created_at DESC,m.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit,80),1),200);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_3720_list_brand_group_messages(uuid, integer, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_3720_list_brand_group_messages(uuid, integer, timestamp with time zone) TO authenticated, service_role;
