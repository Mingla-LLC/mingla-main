-- Issue #4969 M1: GIFs are sent by reference, never re-uploaded.
--
--   1. public.messages gets `gif jsonb` and message_type gains 'gif'. A GIF row
--      holds a GIPHY reference only: provider, id, the small moving renditions
--      (mp4, webp), a still, and the size. Every url must be on a GIPHY media
--      host. A GIF row has no file, no thumbnail, and content 'GIF' (old app
--      versions that do not know the type show the word "GIF", never a blank).
--      I-4969-GIF-BY-REFERENCE (with the business source test).
--   2. The brand Guest chat send RPC accepts 'gif' in M2
--      (20290308014969_issue_4969_chat_files.sql), which recreates it once for
--      both GIFs and files.
--
-- Not here (recorded on #4969): board_messages is retired since ORCH-0898
-- (collab chats live in public.messages, so they get GIFs from this column);
-- Team chat (team_messages) and brand groups keep their own send paths and
-- get GIFs in a follow-up.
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
