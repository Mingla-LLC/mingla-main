-- #4847 M31: Brand group chat files stay in Supabase and show in the host library (spec Part 1 section D; Seth's
-- decisions on #4847, 12 Dec 2026).
--
--   Today every chat file lands in the brand-group-file-staging bucket and the brand-group-files function copies it to
--   Google Drive. From M31 the function keeps it in Supabase instead: it moves the bytes to host-library at
--   b/<brand>/<file>/source and the file becomes a host_files row (group brand_group, shared on every host card on that
--   brand). The function's API is unchanged, so old Host app builds keep uploading, viewing and loading thumbnails.
--
--   ops_settings.storage.brand_group_files_provider   'supabase' (new chat files) or 'drive' (the old path, for a
--                                                     rollback). No secret.
--   brand_group_files.provider / host_file_id         where a ready file's bytes are; the library row it became.
--   issue_4847_brand_group_provider()                 the setting, for the function (service role).
--   issue_4847_claim_brand_group_file_library         the Drive-free claim: same checks as issue_3720_claim_brand_
--                                                     group_file (uploader, access, staging object and size), no
--                                                     Drive folder needed; names the library path.
--   issue_4847_complete_brand_group_file_library      the library row, then issue_3720_complete_brand_group_file (the
--                                                     chat message, audit, pushes: unchanged), provider 'supabase'.
--   issue_3720_authorize_brand_group_file             also returns provider, bucket, path and thumb_path (additive).
--   issue_4847_brand_group_thumb_ready                the function marks a chat file's thumbnail ready once stored.
--   host_library_chat_files(conversation)             staff: each chat file's library row (In library, saved to Brand
--                                                     assets) and the host cards on the brand (Open library).
--   Existing Drive files stay on Drive (provider 'drive') until the migration job (P7) copies them.
--
-- MINGLA-INVARIANT: I-BRAND-GROUP-FILES-API-STABLE | issue #4847 | the brand-group-files function keeps its request and
--   response shapes for both providers (finalize, GET file, GET variant=thumb), so Host app builds that predate M31
--   keep working. Tests: supabase/functions/brand-group-files/issue_4847_library.implementor.test.ts,
--   issue_4847_host_library.implementor.pg17.test.sql.
--
-- Probe M31:
--   before: select count(*) from information_schema.columns where table_name = 'brand_group_files' and column_name = 'provider';  -- 0
--   after:  select provider, count(*) from brand_group_files group by 1;  -- every existing file is 'drive'
-- Rollback: set ops_settings.storage.brand_group_files_provider to 'drive' (new chat files go to Drive again; files
--   already in the library keep working through provider 'supabase'). Full removal: DROP FUNCTION host_library_chat_files,
--   issue_4847_brand_group_thumb_ready, issue_4847_complete_brand_group_file_library,
--   issue_4847_claim_brand_group_file_library, issue_4847_brand_group_provider; restore issue_3720_authorize_brand_group_file
--   from 20271030003720_issue_3720_brand_group_files_guides.sql; ALTER TABLE brand_group_files DROP COLUMN host_file_id,
--   DROP COLUMN provider (after the library rows are archived).

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.brand_group_files
  ADD COLUMN provider text NOT NULL DEFAULT 'drive',
  ADD COLUMN host_file_id uuid UNIQUE,
  ADD CONSTRAINT brand_group_files_provider_check CHECK (provider IN ('drive','supabase'));

UPDATE public.ops_settings
   SET value = value || jsonb_build_object('brand_group_files_provider', COALESCE(value->'brand_group_files_provider', '"supabase"'::jsonb))
 WHERE key = 'storage';

CREATE FUNCTION public.issue_4847_brand_group_provider() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN (SELECT s.value->>'brand_group_files_provider' FROM public.ops_settings s WHERE s.key = 'storage') = 'drive'
              THEN 'drive' ELSE 'supabase' END
$$;

-- The Drive-free claim. Same checks and lease as issue_3720_claim_brand_group_file.
CREATE FUNCTION public.issue_4847_claim_brand_group_file_library(p_file_id uuid, p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, storage, pg_temp
AS $function$
DECLARE v_file public.brand_group_files%ROWTYPE; v_object record; v_hf uuid;
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_file FROM public.brand_group_files WHERE id = p_file_id FOR UPDATE;
  IF NOT FOUND OR v_file.uploader_user_id <> p_user_id
     OR NOT public.issue_3720_brand_group_can_access(v_file.conversation_id, p_user_id) THEN
    RAISE EXCEPTION 'file_unavailable' USING ERRCODE = '42501';
  END IF;
  IF v_file.state = 'ready' THEN
    RETURN jsonb_build_object('state', 'ready', 'file_id', v_file.id, 'message_id', v_file.message_id, 'host_file_id', v_file.host_file_id);
  END IF;
  IF v_file.state = 'transferring' AND v_file.lease_expires_at >= now() THEN
    RETURN jsonb_build_object('state', 'transferring', 'file_id', v_file.id);
  END IF;
  IF v_file.state NOT IN ('prepared','failed','transferring') THEN
    RAISE EXCEPTION 'file_unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT metadata INTO v_object FROM storage.objects
   WHERE bucket_id = 'brand-group-file-staging' AND name = v_file.storage_path;
  IF NOT FOUND OR COALESCE((v_object.metadata->>'size')::bigint, 0) <> v_file.declared_size_bytes THEN
    RAISE EXCEPTION 'upload_incomplete' USING ERRCODE = '22023';
  END IF;
  v_hf := COALESCE(v_file.host_file_id, gen_random_uuid());
  UPDATE public.brand_group_files SET state = 'transferring', attempt_count = attempt_count + 1, host_file_id = v_hf,
         lease_expires_at = now() + interval '5 minutes', last_error_code = NULL, updated_at = now()
   WHERE id = v_file.id;
  RETURN jsonb_build_object(
    'state', 'transferring', 'file_id', v_file.id, 'conversation_id', v_file.conversation_id,
    'brand_id', v_file.brand_id, 'uploader_user_id', v_file.uploader_user_id, 'actor_mode', v_file.actor_mode,
    'name', v_file.original_filename, 'mime_type', v_file.declared_mime, 'size_bytes', v_file.declared_size_bytes,
    'storage_path', v_file.storage_path, 'host_file_id', v_hf, 'library_bucket', 'host-library',
    'library_path', 'b/' || v_file.brand_id || '/' || v_hf || '/source',
    'thumb_path', 'b/' || v_file.brand_id || '/' || v_hf || '/thumb.jpg');
END;
$function$;

-- The bytes are in host-library: the library row, then the chat message exactly as the Drive path makes it.
CREATE FUNCTION public.issue_4847_complete_brand_group_file_library(p_file_id uuid, p_verified_mime text, p_verified_size bigint,
                                                                    p_width integer DEFAULT NULL, p_height integer DEFAULT NULL,
                                                                    p_duration_ms integer DEFAULT NULL, p_has_thumb boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, storage, pg_temp
AS $function$
DECLARE v_file public.brand_group_files%ROWTYPE; v_mime text := lower(split_part(btrim(COALESCE(p_verified_mime, '')), ';', 1));
        v_kind text; v_email text; v_name text; v_message uuid; v_path text; v_thumb text; v_bytes bigint;
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_file FROM public.brand_group_files WHERE id = p_file_id FOR UPDATE;
  IF NOT FOUND OR v_file.host_file_id IS NULL THEN RAISE EXCEPTION 'file_unavailable' USING ERRCODE = 'P0002'; END IF;
  IF v_file.state = 'ready' AND v_file.message_id IS NOT NULL THEN
    RETURN jsonb_build_object('message_id', v_file.message_id, 'host_file_id', v_file.host_file_id);
  END IF;
  v_path := 'b/' || v_file.brand_id || '/' || v_file.host_file_id || '/source';
  v_thumb := 'b/' || v_file.brand_id || '/' || v_file.host_file_id || '/thumb.jpg';
  SELECT (o.metadata->>'size')::bigint INTO v_bytes FROM storage.objects o WHERE o.bucket_id = 'host-library' AND o.name = v_path;
  IF v_bytes IS NULL OR v_bytes <> v_file.declared_size_bytes OR p_verified_size <> v_file.declared_size_bytes THEN
    RAISE EXCEPTION 'provider_verification_failed' USING ERRCODE = '22023';
  END IF;
  v_kind := CASE WHEN v_mime LIKE 'image/%' THEN 'image' WHEN v_mime LIKE 'video/%' THEN 'video'
                 WHEN v_mime LIKE 'audio/%' THEN 'audio' ELSE 'document' END;
  SELECT lower(btrim(u.email)) INTO v_email FROM auth.users u WHERE u.id = v_file.uploader_user_id;
  -- The chat message (and its sender's name, the audit line and the pushes) exactly as the Drive path makes it.
  v_message := public.issue_3720_complete_brand_group_file(p_file_id, 'sb:' || v_file.host_file_id, v_mime, p_verified_size);
  SELECT COALESCE(NULLIF(btrim(m.sender_display_name_snapshot), ''), 'A teammate') INTO v_name FROM public.messages m WHERE m.id = v_message;
  INSERT INTO public.host_files (id, brand_id, grp, kind, name, mime, size_bytes, bucket, storage_path, thumb_path, width, height,
                                 duration_ms, source, brand_group_file_id, visibility, added_by, added_by_name, added_at, uploaded_at)
  VALUES (v_file.host_file_id, v_file.brand_id, 'brand_group', v_kind,
          left(COALESCE(NULLIF(public.ops_one_line(v_file.original_filename), ''), 'file'), 200), v_mime, p_verified_size,
          'host-library', v_path,
          CASE WHEN COALESCE(p_has_thumb, false) OR EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'host-library' AND o.name = v_thumb) THEN v_thumb END,
          CASE WHEN p_width > 0 THEN p_width END, CASE WHEN p_height > 0 THEN p_height END, CASE WHEN p_duration_ms >= 0 THEN p_duration_ms END,
          'brand_group', v_file.id, 'brand', COALESCE(NULLIF(v_email, ''), 'brand-group@usemingla.com'), v_name, v_file.created_at, now())
  ON CONFLICT (id) DO NOTHING;
  UPDATE public.brand_group_files SET provider = 'supabase', updated_at = now() WHERE id = p_file_id;
  PERFORM public.issue_3988_set_brand_group_file_media(p_file_id, CASE WHEN p_width > 0 THEN p_width END, CASE WHEN p_height > 0 THEN p_height END,
            CASE WHEN p_duration_ms >= 0 THEN p_duration_ms END,
            CASE WHEN v_kind NOT IN ('image','video') THEN 'none'
                 WHEN (SELECT h.thumb_path FROM public.host_files h WHERE h.id = v_file.host_file_id) IS NOT NULL
                      OR (v_kind = 'image' AND p_verified_size <= 5242880) THEN 'ready'
                 ELSE 'pending' END);
  RETURN jsonb_build_object('message_id', v_message, 'host_file_id', v_file.host_file_id);
END;
$function$;

-- A chat file's thumbnail was stored (by a browser, later): the Host app's gallery may ask for it.
CREATE FUNCTION public.issue_4847_brand_group_thumb_ready(p_file_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  UPDATE public.brand_group_files SET thumb_state = 'ready', thumb_checked_at = now(), updated_at = now()
   WHERE id = p_file_id AND provider = 'supabase' AND thumb_state <> 'ready'
$$;

-- From 20271030003720_issue_3720_brand_group_files_guides.sql:542. #4847 M31: also where the bytes are (additive).
CREATE OR REPLACE FUNCTION public.issue_3720_authorize_brand_group_file(p_file_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT CASE WHEN auth.role() = 'service_role' THEN (
    SELECT jsonb_build_object(
      'file_id', f.id, 'conversation_id', f.conversation_id, 'provider_file_id', f.provider_file_id,
      'name', f.original_filename, 'mime_type', f.verified_mime, 'size_bytes', f.verified_size_bytes,
      -- #4847 M31
      'provider', f.provider, 'host_file_id', f.host_file_id,
      'bucket', h.bucket, 'path', h.storage_path,
      'thumb_path', CASE WHEN h.thumb_path IS NOT NULL
                          AND EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'host-library' AND o.name = h.thumb_path)
                         THEN h.thumb_path END,
      'archived', h.archived_at IS NOT NULL)
    FROM public.brand_group_files f LEFT JOIN public.host_files h ON h.id = f.host_file_id AND f.provider = 'supabase'
    WHERE f.id = p_file_id AND f.state = 'ready' AND f.provider_file_id IS NOT NULL
      AND (f.provider = 'drive' OR (h.id IS NOT NULL AND h.purged_at IS NULL))
      AND public.issue_3720_brand_group_can_access(f.conversation_id, p_user_id)
  ) ELSE NULL END;
$function$;

-- Staff: each file of a Brand group chat and where it is in the library, and the host cards on the brand.
CREATE FUNCTION public.host_library_chat_files(p_conversation_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_brand uuid;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT c.brand_id INTO v_brand FROM public.conversations c WHERE c.id = p_conversation_id AND c.linked_entity_type = 'brand';
  IF v_brand IS NULL THEN RAISE EXCEPTION 'not_found: That Brand group is no longer here.' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object(
    'files', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'file_id', g.id, 'message_id', g.message_id, 'provider', g.provider, 'host_file_id', h.id,
               'kind', h.kind, 'mime', COALESCE(h.mime, g.verified_mime), 'size_bytes', COALESCE(h.size_bytes, g.verified_size_bytes),
               'in_library', h.id IS NOT NULL AND h.archived_at IS NULL,
               'has_thumb', h.thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', h.thumb_path) IS NOT NULL,
               'saved', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'sub_label', s.sub_label) ORDER BY s.added_at)
                                    FROM public.host_files s WHERE s.copy_of = h.id AND s.archived_at IS NULL), '[]'::jsonb))
             ORDER BY g.created_at)
        FROM public.brand_group_files g LEFT JOIN public.host_files h ON h.id = g.host_file_id
       WHERE g.conversation_id = p_conversation_id AND g.state = 'ready'), '[]'::jsonb),
    'cards', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('record_id', c.id, 'name', c.name, 'stage', c.stage) ORDER BY lower(c.name), c.id)
        FROM public.crm_records c
       WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL AND c.archived_at IS NULL
         AND (c.brand_id = v_brand OR EXISTS (SELECT 1 FROM public.crm_record_links l WHERE l.record_id = c.id AND l.kind = 'brand'
                                                AND l.brand_id = v_brand AND l.removed_at IS NULL))), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public.issue_4847_brand_group_provider() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4847_brand_group_provider() TO service_role;
REVOKE ALL ON FUNCTION public.issue_4847_claim_brand_group_file_library(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4847_claim_brand_group_file_library(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4847_complete_brand_group_file_library(uuid,text,bigint,integer,integer,integer,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4847_complete_brand_group_file_library(uuid,text,bigint,integer,integer,integer,boolean) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4847_brand_group_thumb_ready(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4847_brand_group_thumb_ready(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.issue_3720_authorize_brand_group_file(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3720_authorize_brand_group_file(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.host_library_chat_files(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.host_library_chat_files(uuid) TO authenticated, service_role;

COMMIT;
