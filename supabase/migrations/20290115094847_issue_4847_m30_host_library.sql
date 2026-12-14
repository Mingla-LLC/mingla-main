-- #4847 M30: the host library and the tabbed Contacts read (Seth's decisions on #4847, 12 Dec 2026; spec Part 1
-- sections A and C).
--
--   host-library (bucket)     private; 100 MB a file; pictures, video, audio, PDF, Office, iWork, txt, csv. No image
--                             transformations (#1643): every thumbnail is a small JPEG the browser makes and stores
--                             beside the file (thumb.jpg).
--   host_files                one row per file we hold for a host: a host card's own files (record_id) or a brand's
--                             (brand_id: Brand group chat files, shown on every host card on that brand). Groups:
--                             brand_assets (logo / photos / menu), setup, brand_group, documents, to_sort. A file the
--                             setup link or an older card upload put in ops-work-files is adopted where it lies
--                             (bucket ops-work-files, no byte copy). Delete = archive with a reason; restore for 30
--                             days; then the bytes are purged and the row stays as a tombstone.
--   host_library_usage        bytes and files per scope ('library', 'r:<record>', 'b:<brand>'), kept by a trigger and
--                             reconciled nightly from storage.objects (host_library_reconcile, pg_cron 03:40 UTC).
--   ops_settings.storage      library_meter_bytes (60 GB), library_alert_bytes (40 GB), host_warn_bytes (1 GB),
--                             library_alerted_at. WARNINGS ONLY (Seth, 12 Dec): an upload is never refused for
--                             storage; the api-health-probe emails the ops alert recipients once when the library
--                             passes library_alert_bytes (host_library_storage_due / _mark_alerted).
--   RPCs (staff, crm_ctx())   host_library_list (Work › Library), host_library_get (one host), host_file_get (one
--                             file, for the preview panel), host_file_prepare /
--                             host_file_finish (upload), host_file_sign (5-minute signed links, staff only),
--                             host_file_thumb_prepare (store a thumbnail later), host_file_rename, host_file_move,
--                             host_file_archive (reason 3-300), host_file_restore (30 days), host_file_add_link,
--                             host_file_save_to_assets (a Brand group file kept as a Brand asset: a pointer row, no
--                             second upload), crm_host_contacts (the card's Contacts: the host and their team).
--   Service                   host_library_purge_claim / _purge_done (the brand-group-files sweep removes the bytes),
--                             host_library_reconcile, host_library_storage_due / _mark_alerted.
--   crm_upload_answer         also keeps the answer on the link's item, so the library shows Setup answers.
--   Card deleted              its files are archived ("Card deleted"); a merged card's files move to the card it was
--                             merged into.
--
-- Invariant I-HOST-LIBRARY-STAFF-ONLY (#4847): host_files has RLS on and no grants; every read and
--   write goes through a SECURITY DEFINER RPC gated by crm_ctx() (staff with the crm area) or service_role. Storage
--   objects in host-library are readable only for a live row, by staff. Test:
--   issue_4847_host_library.implementor.pg17.test.sql.
-- Invariant I-HOST-LIBRARY-NEVER-REFUSES-FOR-STORAGE (#4847): host_file_prepare refuses only a wrong type
--   or a file over its kind's size (pictures 15 MB, documents and audio 25 MB, video 100 MB); storage use only
--   warns (Seth, 12 Dec). Test: issue_4847_host_library.implementor.pg17.test.sql.
-- Invariant I-HOST-CONTACTS-TEAM-NO-ADDRESSES (#4847): crm_host_contacts team rows carry a name and a
--   role, never an email or a phone. Test: issue_4847_host_library.implementor.pg17.test.sql.
--
-- Probe M30:
--   before: select to_regclass('public.host_files');  -- NULL
--   after:  select count(*) from public.host_files;    -- the adopted host-card files (0 on a fresh database)
-- Rollback: SELECT cron.unschedule('host_library_reconcile'); DROP TRIGGER host_library_record_gone ON crm_records;
--   DROP TRIGGER host_library_adopt_ops_file ON ops_work_files; DROP POLICY host_library_object_insert,
--   host_library_object_select ON storage.objects; DROP every function named host_library_* / host_file_* and
--   crm_host_contacts; restore crm_upload_answer from 20290114164847_issue_4847_m16_upload_history_runs.sql; DROP
--   TABLE host_library_usage, host_files; DELETE FROM storage.buckets WHERE id = 'host-library' (empty it first);
--   remove the library_* and host_warn_bytes keys from ops_settings.storage.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────────────────────────── the bucket ─────────────────────────────
-- Static SQL only (#1860 C7): the bucket shape is probed, never EXECUTEd. No image transformations (#1643).
DO $bucket$
DECLARE has_public boolean; has_file_size_limit boolean; has_allowed_mime_types boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'public') INTO has_public;
  SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'file_size_limit') INTO has_file_size_limit;
  SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'allowed_mime_types') INTO has_allowed_mime_types;
  IF has_public AND has_file_size_limit AND has_allowed_mime_types THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    -- Pictures, video and audio of any subtype: a Brand group chat file (M31) may be any of them; staff uploads are
    -- narrowed by host_file_prepare (host_library_kind).
    VALUES ('host-library', 'host-library', false, 104857600, ARRAY[
      'image/*','video/*','audio/*','application/csv',
      'application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'text/plain','text/csv','application/vnd.apple.keynote','application/vnd.apple.numbers','application/vnd.apple.pages'])
    ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;
  ELSIF has_public THEN
    INSERT INTO storage.buckets (id, name, public) VALUES ('host-library', 'host-library', false)
    ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public;
  ELSE
    INSERT INTO storage.buckets (id, name) VALUES ('host-library', 'host-library')
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
  END IF;
END
$bucket$;

-- ───────────────────────────── the table ─────────────────────────────
CREATE TABLE public.host_files (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id           uuid REFERENCES public.crm_records(id) ON DELETE CASCADE,
  brand_id            uuid REFERENCES public.brands(id) ON DELETE CASCADE,
  grp                 text NOT NULL,
  sub_label           text,
  kind                text NOT NULL,
  name                text NOT NULL,
  mime                text,
  size_bytes          bigint,
  url                 text,
  bucket              text,
  storage_path        text UNIQUE,
  thumb_path          text UNIQUE,
  width               integer,
  height              integer,
  duration_ms         integer,
  sha256              text,
  source              text NOT NULL,
  brand_group_file_id uuid UNIQUE REFERENCES public.brand_group_files(id) ON DELETE SET NULL,
  ops_file_id         uuid UNIQUE REFERENCES public.ops_work_files(id) ON DELETE SET NULL,
  copy_of             uuid REFERENCES public.host_files(id) ON DELETE CASCADE,
  upload_token_sha256 text,
  visibility          text NOT NULL DEFAULT 'staff',
  added_by            text NOT NULL,
  added_by_name       text,
  added_via           text,
  added_at            timestamptz NOT NULL DEFAULT now(),
  uploaded_at         timestamptz,
  request_key         text,
  archived_at         timestamptz,
  archived_by         text,
  archive_reason      text,
  purge_after         timestamptz,
  purged_at           timestamptz,
  CONSTRAINT host_files_home CHECK (record_id IS NOT NULL OR brand_id IS NOT NULL),
  CONSTRAINT host_files_grp_check CHECK (grp IN ('brand_assets','setup','brand_group','documents','to_sort')),
  CONSTRAINT host_files_sub_label_check CHECK (sub_label IS NULL OR (grp = 'brand_assets' AND sub_label IN ('logo','photos','menu'))),
  CONSTRAINT host_files_kind_check CHECK (kind IN ('image','video','audio','document','link')),
  CONSTRAINT host_files_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 200 AND name !~ '[[:cntrl:]]'),
  CONSTRAINT host_files_mime_check CHECK (mime IS NULL OR (char_length(mime) BETWEEN 3 AND 120 AND mime ~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$')),
  CONSTRAINT host_files_size_check CHECK (size_bytes IS NULL OR size_bytes BETWEEN 1 AND 104857600),
  CONSTRAINT host_files_url_check CHECK (url IS NULL OR (char_length(url) BETWEEN 9 AND 2000 AND url ~ '^https://[^[:space:]]+$')),
  CONSTRAINT host_files_bucket_check CHECK (bucket IS NULL OR bucket IN ('host-library','ops-work-files')),
  CONSTRAINT host_files_where CHECK (
    (kind = 'link' AND url IS NOT NULL AND storage_path IS NULL AND bucket IS NULL AND copy_of IS NULL)
    OR (kind <> 'link' AND copy_of IS NOT NULL AND url IS NULL AND storage_path IS NULL AND bucket IS NULL)
    OR (kind <> 'link' AND copy_of IS NULL AND url IS NULL AND storage_path IS NOT NULL AND bucket IS NOT NULL
        AND mime IS NOT NULL AND size_bytes IS NOT NULL)),
  CONSTRAINT host_files_path_check CHECK (storage_path IS NULL OR
    (bucket = 'host-library' AND storage_path ~ '^(r|b)/[0-9a-f-]{36}/[0-9a-f-]{36}/source$')
    OR (bucket = 'ops-work-files' AND storage_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$')),
  CONSTRAINT host_files_thumb_check CHECK (thumb_path IS NULL OR thumb_path ~ '^(r|b)/[0-9a-f-]{36}/[0-9a-f-]{36}/thumb\.jpg$'),
  CONSTRAINT host_files_dims_check CHECK ((width IS NULL OR width BETWEEN 1 AND 100000) AND (height IS NULL OR height BETWEEN 1 AND 100000)
                                         AND (duration_ms IS NULL OR duration_ms BETWEEN 0 AND 86400000)),
  CONSTRAINT host_files_source_check CHECK (source IN ('staff','setup_link','brand_group','drive_import','legacy_card','drop_link')),
  CONSTRAINT host_files_visibility_check CHECK (visibility IN ('staff','brand')),
  CONSTRAINT host_files_added_by_check CHECK (added_by = lower(btrim(added_by)) AND added_by <> ''),
  CONSTRAINT host_files_added_via_check CHECK (added_via IS NULL OR added_via ~ '^[a-z0-9_-]{1,40}$'),
  CONSTRAINT host_files_request_key_check CHECK (request_key IS NULL OR request_key ~ '^[A-Za-z0-9_-]{8,70}$'),
  CONSTRAINT host_files_archive_pair CHECK ((archived_at IS NULL) = (archived_by IS NULL) AND (archived_at IS NULL) = (purge_after IS NULL)),
  CONSTRAINT host_files_reason_check CHECK (archive_reason IS NULL OR char_length(archive_reason) BETWEEN 3 AND 300),
  CONSTRAINT host_files_purged_archived CHECK (purged_at IS NULL OR archived_at IS NOT NULL)
);
CREATE INDEX host_files_by_record ON public.host_files (record_id, added_at DESC) WHERE record_id IS NOT NULL;
CREATE INDEX host_files_by_brand ON public.host_files (brand_id, added_at DESC) WHERE brand_id IS NOT NULL;
CREATE INDEX host_files_purge_due ON public.host_files (purge_after) WHERE archived_at IS NOT NULL AND purged_at IS NULL;
CREATE INDEX host_files_by_copy ON public.host_files (copy_of) WHERE copy_of IS NOT NULL;
CREATE UNIQUE INDEX host_files_request_key ON public.host_files (added_by, request_key) WHERE request_key IS NOT NULL;
ALTER TABLE public.host_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.host_files FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.host_files TO service_role;
COMMENT ON TABLE public.host_files IS
  'Issue #4847 M30. Every file we hold for a host: a host card''s (record_id) or a brand''s (brand_id, shown on every host card on that brand). Private bucket host-library (or ops-work-files for adopted older files), signed links for staff only, stored thumbnails (no image transformations). Delete is archive with a reason, restorable 30 days, then purged.';

CREATE TABLE public.host_library_usage (
  scope         text PRIMARY KEY,
  bytes         bigint NOT NULL DEFAULT 0,
  files         integer NOT NULL DEFAULT 0,
  reconciled_at timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT host_library_usage_scope_check CHECK (scope = 'library' OR scope ~ '^(r|b):[0-9a-f-]{36}$')
);
ALTER TABLE public.host_library_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.host_library_usage FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.host_library_usage TO service_role;
INSERT INTO public.host_library_usage (scope) VALUES ('library') ON CONFLICT DO NOTHING;

-- Storage settings (no secret; Seth, 12 Dec: meter 60 GB, email at 40 GB, warnings only; 1 GB a host, a warning).
INSERT INTO public.ops_settings (key, value, updated_by)
VALUES ('storage', jsonb_build_object('recording_ceiling_bytes', NULL), 'system@usemingla.com')
ON CONFLICT (key) DO NOTHING;
UPDATE public.ops_settings
   SET value = value || jsonb_build_object(
         'library_meter_bytes', COALESCE(value->'library_meter_bytes', to_jsonb(64424509440::bigint)),
         'library_alert_bytes', COALESCE(value->'library_alert_bytes', to_jsonb(42949672960::bigint)),
         'host_warn_bytes', COALESCE(value->'host_warn_bytes', to_jsonb(1073741824::bigint)),
         'library_alerted_at', COALESCE(value->'library_alerted_at', 'null'::jsonb))
 WHERE key = 'storage';

-- ───────────────────────────── helpers ─────────────────────────────
CREATE FUNCTION public.host_library_setting(p_key text, p_default bigint) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((SELECT CASE WHEN jsonb_typeof(s.value->p_key) = 'number' THEN (s.value->>p_key)::bigint END
                     FROM public.ops_settings s WHERE s.key = 'storage'), p_default)
$$;

-- The kind of a file by its type, or NULL when the library does not take it.
CREATE FUNCTION public.host_library_kind(p_mime text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_mime IN ('image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif') THEN 'image'
    WHEN p_mime IN ('video/mp4','video/quicktime','video/webm') THEN 'video'
    WHEN p_mime IN ('audio/mpeg','audio/mp4','audio/x-m4a','audio/wav','audio/x-wav') THEN 'audio'
    WHEN p_mime IN ('application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'text/plain','text/csv','application/vnd.apple.keynote','application/vnd.apple.numbers','application/vnd.apple.pages') THEN 'document'
    ELSE NULL END
$$;

-- The most a file of a kind may be: pictures 15 MB, documents and audio 25 MB, video 100 MB (the chat rule).
CREATE FUNCTION public.host_library_max_bytes(p_kind text) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_kind WHEN 'image' THEN 15728640 WHEN 'video' THEN 104857600 WHEN 'audio' THEN 26214400
                     WHEN 'document' THEN 26214400 ELSE 0 END::bigint
$$;

-- Every brand a host card is on: brands linked to it (M27), its legacy brand_id, and the brands whose team its
-- Mingla account is on (the account matched by the card's email or phone, crm_record_account_ids).
CREATE FUNCTION public.host_library_brands(p_record uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(DISTINCT x.brand_id) FILTER (WHERE x.brand_id IS NOT NULL), ARRAY[]::uuid[]) FROM (
    SELECT l.brand_id FROM public.crm_record_links l WHERE l.record_id = p_record AND l.kind = 'brand' AND l.removed_at IS NULL
    UNION ALL
    SELECT r.brand_id FROM public.crm_records r WHERE r.id = p_record
    UNION ALL
    SELECT m.brand_id FROM public.brand_team_members m
     WHERE m.user_id = ANY (public.crm_record_account_ids(p_record)) AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
  ) x JOIN public.brands b ON b.id = x.brand_id AND b.deleted_at IS NULL
$$;

-- Whether a live file's bytes are in storage (a setup-link upload that never finished is never shown).
CREATE FUNCTION public.host_file_object_bytes(p_bucket text, p_path text) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((o.metadata->>'size')::bigint, 0) FROM storage.objects o WHERE o.bucket_id = p_bucket AND o.name = p_path
$$;

CREATE FUNCTION public.host_file_is_live(f public.host_files) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT f.archived_at IS NULL AND (
    f.kind = 'link' OR f.copy_of IS NOT NULL OR f.uploaded_at IS NOT NULL
    OR (f.bucket IS NOT NULL AND public.host_file_object_bytes(f.bucket, f.storage_path) IS NOT NULL))
$$;

-- Where a file's bytes are: a copy reads its original's.
CREATE FUNCTION public.host_file_origin(p_id uuid) RETURNS public.host_files
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT o.* FROM public.host_files f JOIN public.host_files o ON o.id = COALESCE(f.copy_of, f.id) WHERE f.id = p_id
$$;

-- Who added it, in words.
CREATE FUNCTION public.host_file_added_name(f public.host_files) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN f.added_by_name IS NOT NULL THEN f.added_by_name
    WHEN f.source = 'setup_link' THEN 'The host, by the setup link'
    WHEN f.source = 'drop_link' THEN 'The host, by an upload link'
    ELSE public.ops_name(f.added_by) END
$$;

-- What a file is used on (Seth: "Used on"): the logo of a brand, when the brand's photo is this file's name.
CREATE FUNCTION public.host_file_used_on(f public.host_files) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT '[]'::jsonb  -- B3 stamps "Logo of <brand> on Mingla" when a library file is applied to a brand.
$$;

CREATE FUNCTION public.host_file_json(f public.host_files, p_record uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', f.id, 'record_id', f.record_id, 'brand_id', f.brand_id,
    'brand_name', (SELECT b.name FROM public.brands b WHERE b.id = f.brand_id),
    'group', f.grp, 'sub_label', f.sub_label, 'kind', o.kind, 'name', f.name, 'mime', o.mime, 'size_bytes', o.size_bytes,
    'url', f.url, 'width', o.width, 'height', o.height, 'duration_ms', o.duration_ms,
    'has_thumb', o.thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', o.thumb_path) IS NOT NULL,
    'source', f.source, 'copy_of', f.copy_of,
    'added_by_name', public.host_file_added_name(f), 'added_at', f.added_at, 'uploaded_at', COALESCE(o.uploaded_at, o.added_at),
    'archived_at', f.archived_at, 'archived_by_name', CASE WHEN f.archived_by IS NOT NULL THEN public.ops_name(f.archived_by) END,
    'archive_reason', f.archive_reason, 'purge_after', f.purge_after,
    'used_on', public.host_file_used_on(f),
    'shared', f.brand_id IS NOT NULL AND f.record_id IS NULL,
    'shared_with', CASE WHEN f.brand_id IS NOT NULL AND f.record_id IS NULL THEN COALESCE((
       SELECT jsonb_agg(jsonb_build_object('record_id', c.id, 'name', c.name) ORDER BY lower(c.name), c.id)
         FROM public.crm_records c
        WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL AND c.id IS DISTINCT FROM p_record
          AND (c.brand_id = f.brand_id OR EXISTS (SELECT 1 FROM public.crm_record_links l WHERE l.record_id = c.id
                AND l.kind = 'brand' AND l.brand_id = f.brand_id AND l.removed_at IS NULL))), '[]'::jsonb) END,
    'chat', CASE WHEN f.brand_group_file_id IS NOT NULL OR o.brand_group_file_id IS NOT NULL THEN (
       SELECT jsonb_build_object('file_id', g.id, 'message_id', g.message_id, 'conversation_id', g.conversation_id,
                                 'sent_at', g.completed_at,
                                 'sender', (SELECT COALESCE(NULLIF(btrim(m.sender_display_name_snapshot), ''), 'A teammate')
                                              FROM public.messages m WHERE m.id = g.message_id))
         FROM public.brand_group_files g WHERE g.id = COALESCE(f.brand_group_file_id, o.brand_group_file_id)) END)
  FROM public.host_files o WHERE o.id = COALESCE(f.copy_of, f.id)
$$;

-- One History line on the card (a note by the person, or the system).
CREATE FUNCTION public.host_library_note(p_record uuid, p_actor text, p_via text, p_body text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_record IS NULL THEN RETURN; END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, pipeline)
  SELECT r.id, 'note', CASE WHEN p_via = 'system' THEN NULL ELSE p_actor END, p_via, left(p_body, 4000), clock_timestamp(), r.pipeline
    FROM public.crm_records r WHERE r.id = p_record;
END;
$$;

CREATE FUNCTION public.host_library_group_words(p_grp text, p_sub text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_grp
    WHEN 'brand_assets' THEN 'Brand assets' || CASE p_sub WHEN 'logo' THEN ' › Logo' WHEN 'photos' THEN ' › Photos'
                                                          WHEN 'menu' THEN ' › Menu and prices' ELSE '' END
    WHEN 'setup' THEN 'Setup answers' WHEN 'brand_group' THEN 'Brand group' WHEN 'documents' THEN 'Documents'
    WHEN 'to_sort' THEN 'To sort' ELSE p_grp END
$$;

-- ───────────────────────────── usage counters ─────────────────────────────
-- A file counts once its bytes are in (uploaded_at), until they are purged. A copy (copy_of) and a link use no bytes.
CREATE FUNCTION public.host_library_counts(f public.host_files) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT f.copy_of IS NULL AND f.kind <> 'link' AND f.uploaded_at IS NOT NULL AND f.purged_at IS NULL
$$;

CREATE FUNCTION public.host_library_usage_add(p_scope text, p_bytes bigint, p_files integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  INSERT INTO public.host_library_usage AS u (scope, bytes, files, updated_at)
  VALUES (p_scope, GREATEST(p_bytes, 0), GREATEST(p_files, 0), now())
  ON CONFLICT (scope) DO UPDATE SET bytes = GREATEST(u.bytes + p_bytes, 0), files = GREATEST(u.files + p_files, 0), updated_at = now()
$$;

CREATE FUNCTION public.host_library_usage_track() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_old boolean := false; v_new boolean := false;
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') THEN v_old := public.host_library_counts(OLD); END IF;
  IF TG_OP IN ('INSERT','UPDATE') THEN v_new := public.host_library_counts(NEW); END IF;
  IF v_old THEN
    PERFORM public.host_library_usage_add('library', -COALESCE(OLD.size_bytes, 0), -1);
    PERFORM public.host_library_usage_add(CASE WHEN OLD.record_id IS NOT NULL THEN 'r:' || OLD.record_id ELSE 'b:' || OLD.brand_id END,
                                          -COALESCE(OLD.size_bytes, 0), -1);
  END IF;
  IF v_new THEN
    PERFORM public.host_library_usage_add('library', COALESCE(NEW.size_bytes, 0), 1);
    PERFORM public.host_library_usage_add(CASE WHEN NEW.record_id IS NOT NULL THEN 'r:' || NEW.record_id ELSE 'b:' || NEW.brand_id END,
                                          COALESCE(NEW.size_bytes, 0), 1);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER host_library_usage_track
  AFTER INSERT OR DELETE OR UPDATE OF uploaded_at, purged_at, size_bytes, record_id, brand_id ON public.host_files
  FOR EACH ROW EXECUTE FUNCTION public.host_library_usage_track();

CREATE FUNCTION public.host_library_used(p_scope text) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((SELECT u.bytes FROM public.host_library_usage u WHERE u.scope = p_scope), 0)
$$;

-- What a host's library uses: its own files and its brands' shared files.
CREATE FUNCTION public.host_library_host_bytes(p_record uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.host_library_used('r:' || p_record)
       + COALESCE((SELECT sum(public.host_library_used('b:' || b)) FROM unnest(public.host_library_brands(p_record)) b), 0)::bigint
$$;

-- The storage words the screens show (never a refusal).
CREATE FUNCTION public.host_library_meter() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'used_bytes', public.host_library_used('library'),
    'meter_bytes', public.host_library_setting('library_meter_bytes', 64424509440),
    'alert_bytes', public.host_library_setting('library_alert_bytes', 42949672960),
    'host_warn_bytes', public.host_library_setting('host_warn_bytes', 1073741824))
$$;

-- ───────────────────────────── storage policies ─────────────────────────────
-- An upload goes only to a path a prepare issued to that person in the last 24 hours (the file, before it is in),
-- or to a live file's thumbnail path. A read (how a signed link is made) only for a live row, by staff.
CREATE FUNCTION public.host_library_can_upload(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND COALESCE(public.admin_team_can('crm'), false)
     AND EXISTS (SELECT 1 FROM public.host_files f
                  WHERE f.archived_at IS NULL
                    AND ((f.storage_path = p_name AND f.bucket = 'host-library' AND f.uploaded_at IS NULL
                          AND f.added_at > now() - interval '24 hours'
                          AND f.added_by = (SELECT lower(btrim(u.email)) FROM auth.users u WHERE u.id = auth.uid()))
                         OR f.thumb_path = p_name))
$$;
REVOKE ALL ON FUNCTION public.host_library_can_upload(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.host_library_can_upload(text) TO authenticated, service_role;

CREATE FUNCTION public.host_library_can_read(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND COALESCE(public.admin_team_can('crm'), false)
     AND EXISTS (SELECT 1 FROM public.host_files f
                  WHERE (f.storage_path = p_name OR f.thumb_path = p_name) AND f.purged_at IS NULL
                    AND EXISTS (SELECT 1 FROM public.host_files v WHERE COALESCE(v.copy_of, v.id) = f.id AND v.archived_at IS NULL))
$$;
REVOKE ALL ON FUNCTION public.host_library_can_read(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.host_library_can_read(text) TO authenticated, service_role;

DROP POLICY IF EXISTS host_library_object_insert ON storage.objects;
CREATE POLICY host_library_object_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'host-library' AND public.host_library_can_upload(name));
DROP POLICY IF EXISTS host_library_object_select ON storage.objects;
CREATE POLICY host_library_object_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'host-library' AND public.host_library_can_read(name));
-- No UPDATE or DELETE policy: a file is never replaced in place; archiving its row stops it being served, and the
-- purge sweep (service role) removes the bytes after 30 days.

-- A library file adopted from ops-work-files (the setup link, an older card upload) is readable while its library row
-- is live, so the library can sign it after the old Files section is gone.
CREATE OR REPLACE FUNCTION public.ops_file_can_read(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND COALESCE(public.admin_team_can('crm'), false)
     AND (EXISTS (SELECT 1 FROM public.ops_work_files f
                   LEFT JOIN public.ops_work_cards w ON w.id = f.card_id
                   LEFT JOIN public.crm_records r ON r.id = f.record_id  -- #4571 W3
                  WHERE f.storage_path = p_name AND f.archived_at IS NULL
                    AND ((f.card_id IS NOT NULL AND w.archived_at IS NULL) OR (f.record_id IS NOT NULL AND r.id IS NOT NULL AND r.deleted_at IS NULL)))
          -- #4847 M30: a live host library row on this path.
          OR EXISTS (SELECT 1 FROM public.host_files h WHERE h.bucket = 'ops-work-files' AND h.storage_path = p_name
                       AND h.archived_at IS NULL))
$$;

-- ───────────────────────────── adopting the older card files ─────────────────────────────
-- A host card's file in ops-work-files (the setup link writes "Logo: x.png", "Photos: …", "Menu Or Prices: …"; staff
-- uploads on the old Files section) becomes a library row where it lies.
CREATE FUNCTION public.host_library_adopt(f public.ops_work_files) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid; v_setup boolean := f.added_by = 'host-upload@usemingla.com'; v_sub text; v_name text := f.name;
BEGIN
  IF f.record_id IS NULL OR f.archived_at IS NOT NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = f.record_id AND r.pipeline = 'hosts') THEN RETURN NULL; END IF;
  IF v_setup THEN
    v_sub := CASE WHEN f.name ~* '^logo: ' THEN 'logo' WHEN f.name ~* '^photos: ' THEN 'photos'
                  WHEN f.name ~* '^menu( or prices)?: ' THEN 'menu' END;
    IF v_sub IS NOT NULL THEN v_name := btrim(regexp_replace(f.name, '^[^:]+:\s*', '')); END IF;
    IF v_name = '' THEN v_name := f.name; END IF;
  END IF;
  INSERT INTO public.host_files (record_id, grp, sub_label, kind, name, mime, size_bytes, url, bucket, storage_path, source,
                                 ops_file_id, added_by, added_via, added_at, uploaded_at)
  VALUES (f.record_id, CASE WHEN v_sub IS NOT NULL THEN 'brand_assets' ELSE 'documents' END, v_sub, f.kind, left(v_name, 200),
          f.mime, f.size_bytes, f.url, CASE WHEN f.kind = 'link' THEN NULL ELSE 'ops-work-files' END,
          CASE WHEN f.kind = 'link' THEN NULL ELSE f.storage_path END,
          CASE WHEN v_setup THEN 'setup_link' ELSE 'legacy_card' END, f.id, f.added_by,
          CASE WHEN f.added_via ~ '^[a-z0-9_-]{1,40}$' THEN f.added_via END, f.added_at,
          CASE WHEN f.kind <> 'link' AND public.host_file_object_bytes('ops-work-files', f.storage_path) IS NOT NULL THEN f.added_at END)
  ON CONFLICT (ops_file_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.host_library_adopt_ops_file() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.host_library_adopt(NEW);
  RETURN NULL;
END;
$$;
CREATE TRIGGER host_library_adopt_ops_file
  AFTER INSERT ON public.ops_work_files
  FOR EACH ROW WHEN (NEW.record_id IS NOT NULL) EXECUTE FUNCTION public.host_library_adopt_ops_file();

SELECT public.host_library_adopt(f) FROM public.ops_work_files f WHERE f.record_id IS NOT NULL AND f.archived_at IS NULL;

-- A card deleted: its files are archived (restorable 30 days). A card merged into another: its files move there.
CREATE FUNCTION public.host_library_record_gone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.merged_into_id IS NOT NULL AND OLD.merged_into_id IS DISTINCT FROM NEW.merged_into_id THEN
    UPDATE public.host_files SET record_id = NEW.merged_into_id WHERE record_id = NEW.id;
  ELSIF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    UPDATE public.host_files SET archived_at = now(), archived_by = COALESCE(NEW.deleted_by, 'system@usemingla.com'),
                                 archive_reason = 'Card deleted', purge_after = now() + interval '30 days'
     WHERE record_id = NEW.id AND archived_at IS NULL;
  ELSIF NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL THEN
    UPDATE public.host_files SET archived_at = NULL, archived_by = NULL, archive_reason = NULL, purge_after = NULL
     WHERE record_id = NEW.id AND archive_reason = 'Card deleted' AND purged_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER host_library_record_gone
  AFTER UPDATE OF deleted_at, merged_into_id ON public.crm_records
  FOR EACH ROW EXECUTE FUNCTION public.host_library_record_gone();

-- ───────────────────────────── reads ─────────────────────────────
-- One host card's library: the card, its brands, usage, every live file (own and its brands' shared ones), the
-- files deleted in the last 30 days (Restore), the setup answers, and the Drive folder for contracts.
CREATE FUNCTION public.host_library_get(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; v_brands uuid[]; v_main uuid;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record AND c.deleted_at IS NULL;
  IF NOT FOUND OR r.pipeline <> 'hosts' THEN
    RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  v_brands := public.host_library_brands(r.id);
  v_main := COALESCE((SELECT l.brand_id FROM public.crm_record_links l WHERE l.record_id = r.id AND l.kind = 'brand'
                        AND l.is_main AND l.removed_at IS NULL), r.brand_id, v_brands[1]);
  RETURN jsonb_build_object(
    'record', jsonb_build_object('id', r.id, 'name', r.name, 'person_known', r.person_known, 'stage', r.stage,
      'business', public.crm_4847_business_line(r.name, v_main,
                    (SELECT l.place_id FROM public.crm_record_links l WHERE l.record_id = r.id AND l.kind = 'place' AND l.is_main AND l.removed_at IS NULL),
                    r.business_name)),
    'brands', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'main', b.id = v_main) ORDER BY b.id = v_main DESC, b.name)
                          FROM public.brands b WHERE b.id = ANY (v_brands)), '[]'::jsonb),
    'usage', jsonb_build_object('host_bytes', public.host_library_host_bytes(r.id)) || public.host_library_meter(),
    'files', COALESCE((SELECT jsonb_agg(public.host_file_json(f, r.id) ORDER BY f.added_at DESC, f.id)
                         FROM public.host_files f
                        WHERE (f.record_id = r.id OR (f.record_id IS NULL AND f.brand_id = ANY (v_brands)))
                          AND public.host_file_is_live(f)), '[]'::jsonb),
    'deleted', COALESCE((SELECT jsonb_agg(public.host_file_json(f, r.id) ORDER BY f.archived_at DESC, f.id)
                           FROM public.host_files f
                          WHERE (f.record_id = r.id OR (f.record_id IS NULL AND f.brand_id = ANY (v_brands)))
                            AND f.archived_at IS NOT NULL AND f.purged_at IS NULL AND f.purge_after > now()), '[]'::jsonb),
    'setup_answers', public.host_library_setup_answers(r.id),
    'contracts_folder', (SELECT 'https://drive.google.com/drive/folders/' || d.host_folder_id
                           FROM public.brand_group_drive_bindings d
                          WHERE d.brand_id = ANY (v_brands) AND d.host_folder_id IS NOT NULL
                          ORDER BY d.brand_id = v_main DESC, d.created_at LIMIT 1));
END;
$$;

-- The text answers from the card's setup links (newest first, one per item), else from the History notes the link wrote.
CREATE FUNCTION public.host_library_setup_answers(p_record uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH from_links AS (
    SELECT DISTINCT ON (i->>'key') i->>'key' AS key, i->>'label' AS label, i->>'value' AS value, t.created_at AS at
      FROM public.crm_upload_tokens t, jsonb_array_elements(t.items) i
     WHERE t.record_id = p_record AND i->>'kind' IN ('text','date') AND NULLIF(btrim(COALESCE(i->>'value', '')), '') IS NOT NULL
     ORDER BY i->>'key', t.created_at DESC
  ), from_notes AS (
    SELECT DISTINCT ON (m[1]) m[1] AS label, m[2] AS value, a.occurred_at AS at
      FROM public.crm_activity a, regexp_match(a.body, '^What we need, ([^:]{1,60}): (.+)$') m
     WHERE a.record_id = p_record AND a.kind = 'note' AND a.via = 'system' AND a.body LIKE 'What we need, %'
     ORDER BY m[1], a.occurred_at DESC
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('label', x.label, 'value', x.value, 'at', x.at) ORDER BY x.label), '[]'::jsonb)
    FROM (SELECT label, value, at FROM from_links
          UNION ALL
          SELECT n.label, n.value, n.at FROM from_notes n WHERE NOT EXISTS (SELECT 1 FROM from_links l WHERE l.label = n.label)) x
$$;

-- Work › Library: one folder per live host card. p_filters: {setup: not_sent|waiting|done, files: yes|no,
-- stage, owner (email), brand_group: yes|no}. p_sort: last_upload (default) | name | most_files | setup.
CREATE FUNCTION public.host_library_list(p_query text DEFAULT NULL, p_filters jsonb DEFAULT '{}'::jsonb,
                                         p_sort text DEFAULT 'last_upload', p_page integer DEFAULT 0, p_page_size integer DEFAULT 60)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_q text := NULLIF(lower(btrim(COALESCE(p_query, ''))), ''); v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
        v_size integer := LEAST(GREATEST(COALESCE(p_page_size, 60), 1), 120); v_page integer := GREATEST(COALESCE(p_page, 0), 0);
        v_rows jsonb; v_total integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF char_length(COALESCE(v_q, '')) > 120 THEN v_q := left(v_q, 120); END IF;
  WITH cards AS (
    SELECT c.* FROM public.crm_records c
     WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL AND c.archived_at IS NULL
       AND (NOT (v_f ? 'stage') OR c.stage = v_f->>'stage')
       AND (NOT (v_f ? 'owner') OR EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = c.id AND o.owner_email = lower(v_f->>'owner')))
  ), card_brands AS (
    SELECT l.record_id, l.brand_id FROM public.crm_record_links l JOIN cards c ON c.id = l.record_id
     WHERE l.kind = 'brand' AND l.removed_at IS NULL
    UNION
    SELECT c.id, c.brand_id FROM cards c WHERE c.brand_id IS NOT NULL
    UNION
    SELECT i.record_id, m.brand_id FROM public.crm_record_identifiers i JOIN cards c ON c.id = i.record_id
      JOIN auth.users u ON u.email = i.value_key
      JOIN public.brand_team_members m ON m.user_id = u.id AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
     WHERE i.kind = 'email' AND i.status = 'ok'
  ), files AS (
    SELECT c.id AS for_record, f.* FROM cards c JOIN public.host_files f ON f.record_id = c.id
     WHERE f.archived_at IS NULL AND (f.kind = 'link' OR f.copy_of IS NOT NULL OR f.uploaded_at IS NOT NULL
           -- a setup-link upload whose bytes are in (marked nightly by host_library_reconcile)
           OR (f.bucket = 'ops-work-files' AND public.host_file_object_bytes(f.bucket, f.storage_path) IS NOT NULL))
    UNION ALL
    SELECT cb.record_id, f.* FROM card_brands cb JOIN public.host_files f ON f.record_id IS NULL AND f.brand_id = cb.brand_id
     WHERE f.archived_at IS NULL AND (f.copy_of IS NOT NULL OR f.uploaded_at IS NOT NULL)
  ), agg AS (
    SELECT x.for_record,
           count(*) AS files,
           count(*) FILTER (WHERE x.kind IN ('image','video') AND x.grp <> 'brand_group') AS pictures,
           count(*) FILTER (WHERE x.kind IN ('document','audio','link') AND x.grp <> 'brand_group') AS docs,
           count(*) FILTER (WHERE x.grp = 'brand_group') AS chat,
           COALESCE(sum(x.size_bytes) FILTER (WHERE x.copy_of IS NULL), 0) AS bytes,
           max(COALESCE(x.uploaded_at, x.added_at)) AS last_upload,
           bool_or(x.grp = 'brand_group') AS has_chat
      FROM files x GROUP BY x.for_record
  ), setup AS (
    SELECT DISTINCT ON (t.record_id) t.record_id, t.expires_at,
           (SELECT count(*) FROM jsonb_array_elements(t.items) i WHERE COALESCE((i->>'done')::boolean, false)) AS done,
           jsonb_array_length(t.items) AS total
      FROM public.crm_upload_tokens t JOIN cards c ON c.id = t.record_id
     ORDER BY t.record_id, t.created_at DESC
  ), rows_ AS (
    SELECT c.id, c.name, c.person_known, c.stage, c.created_at,
           public.crm_4847_business_line(c.name,
             COALESCE((SELECT l.brand_id FROM public.crm_record_links l WHERE l.record_id = c.id AND l.kind = 'brand' AND l.is_main AND l.removed_at IS NULL), c.brand_id),
             (SELECT l.place_id FROM public.crm_record_links l WHERE l.record_id = c.id AND l.kind = 'place' AND l.is_main AND l.removed_at IS NULL),
             c.business_name) AS business,
           COALESCE(a.files, 0) AS files, COALESCE(a.pictures, 0) AS pictures, COALESCE(a.docs, 0) AS docs, COALESCE(a.chat, 0) AS chat,
           COALESCE(a.bytes, 0) AS bytes, a.last_upload, COALESCE(a.has_chat, false) AS has_chat,
           s.done AS setup_done, s.total AS setup_total, s.expires_at AS setup_expires,
           CASE WHEN s.record_id IS NULL THEN 'not_sent' WHEN s.done >= s.total THEN 'done' ELSE 'waiting' END AS setup_state
      FROM cards c LEFT JOIN agg a ON a.for_record = c.id LEFT JOIN setup s ON s.record_id = c.id
  ), filtered AS (
    SELECT x.*,
           CASE COALESCE(p_sort, 'last_upload') WHEN 'most_files' THEN x.files::numeric
                WHEN 'setup' THEN COALESCE(x.setup_done::numeric / NULLIF(x.setup_total, 0), -1)
                WHEN 'name' THEN NULL
                ELSE extract(epoch FROM x.last_upload) END AS ord1
      FROM rows_ x
     WHERE (v_q IS NULL OR position(v_q IN lower(x.name)) > 0 OR position(v_q IN lower(COALESCE(x.business, ''))) > 0
            OR EXISTS (SELECT 1 FROM card_brands cb JOIN public.brands b ON b.id = cb.brand_id
                        WHERE cb.record_id = x.id AND position(v_q IN lower(b.name)) > 0)
            OR EXISTS (SELECT 1 FROM files f WHERE f.for_record = x.id AND position(v_q IN lower(f.name)) > 0))
       AND (NOT (v_f ? 'setup') OR x.setup_state = v_f->>'setup')
       AND (NOT (v_f ? 'files') OR (v_f->>'files' = 'yes') = (x.files > 0))
       AND (NOT (v_f ? 'brand_group') OR (v_f->>'brand_group' = 'yes') = x.has_chat)
  ), page AS (
    SELECT p.* FROM filtered p ORDER BY p.ord1 DESC NULLS LAST, lower(p.name), p.id
     LIMIT v_size OFFSET v_page * v_size
  )
  SELECT (SELECT count(*) FROM filtered),
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
             'record_id', p.id, 'name', p.name, 'person_known', p.person_known, 'stage', p.stage, 'business', p.business,
             'files', p.files, 'pictures', p.pictures, 'documents', p.docs, 'chat', p.chat, 'bytes', p.bytes,
             'last_upload_at', p.last_upload, 'created_at', p.created_at,
             'setup', jsonb_build_object('state', p.setup_state, 'done', p.setup_done, 'total', p.setup_total, 'expires_at', p.setup_expires),
             'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', o.owner_email, 'name', public.ops_name(o.owner_email))
                                                  ORDER BY o.is_main DESC, o.added_at) FROM public.crm_record_owners o WHERE o.record_id = p.id), '[]'::jsonb),
             'thumbs', COALESCE((SELECT jsonb_agg(t.id) FROM (
                 SELECT f.id FROM files f JOIN public.host_files o ON o.id = COALESCE(f.copy_of, f.id)
                  WHERE f.for_record = p.id AND o.kind IN ('image','video') AND o.thumb_path IS NOT NULL
                  ORDER BY COALESCE(f.uploaded_at, f.added_at) DESC LIMIT 4) t), '[]'::jsonb))
             ORDER BY p.ord1 DESC NULLS LAST, lower(p.name), p.id) FROM page p), '[]'::jsonb)
    INTO v_total, v_rows;
  RETURN jsonb_build_object('folders', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_size,
                            'usage', public.host_library_meter());
END;
$$;

-- One file, for the preview panel: the file (live or deleted within 30 days) and the host cards it shows on.
CREATE FUNCTION public.host_file_get(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_id AND x.purged_at IS NULL
     AND (x.archived_at IS NULL OR x.purge_after > now());
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That file is no longer here.' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id),
    'cards', COALESCE((SELECT jsonb_agg(jsonb_build_object('record_id', c.id, 'name', c.name) ORDER BY c.id = f.record_id DESC, lower(c.name), c.id)
                         FROM public.crm_records c
                        WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL
                          AND (c.id = f.record_id OR (f.record_id IS NULL AND (c.brand_id = f.brand_id OR EXISTS (
                                SELECT 1 FROM public.crm_record_links l WHERE l.record_id = c.id AND l.kind = 'brand'
                                   AND l.brand_id = f.brand_id AND l.removed_at IS NULL))))), '[]'::jsonb));
END;
$$;

-- ───────────────────────────── writes ─────────────────────────────
-- Say where a new file goes. Refuses only a wrong type or a file over its kind's size; storage use only warns.
CREATE FUNCTION public.host_file_prepare(p_record uuid, p_group text, p_sub_label text, p_name text, p_mime text, p_size bigint,
                                         p_has_thumb boolean DEFAULT false, p_request_key text DEFAULT NULL,
                                         p_width integer DEFAULT NULL, p_height integer DEFAULT NULL, p_duration_ms integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files; v_id uuid := gen_random_uuid(); v_mime text := lower(split_part(btrim(COALESCE(p_mime, '')), ';', 1));
        v_kind text; v_name text := public.ops_one_line(p_name); v_group text := COALESCE(NULLIF(p_group, ''), 'documents');
        v_sub text := NULLIF(p_sub_label, ''); v_warn jsonb := '[]'::jsonb; v_host bigint; v_lib bigint; v_meter jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_request_key IS NOT NULL THEN
    SELECT * INTO f FROM public.host_files x WHERE x.added_by = v.actor_email AND x.request_key = p_request_key;
    IF FOUND THEN
      RETURN jsonb_build_object('file', public.host_file_json(f, p_record), 'bucket', f.bucket, 'path', f.storage_path,
                                'thumb_path', f.thumb_path, 'max_bytes', public.host_library_max_bytes(f.kind), 'warnings', '[]'::jsonb);
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL AND r.pipeline = 'hosts') THEN
    RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  IF v_group NOT IN ('brand_assets','documents','to_sort') THEN
    RAISE EXCEPTION 'invalid_group: Put it in Brand assets, Documents or To sort.' USING ERRCODE = '22023';
  END IF;
  IF v_group <> 'brand_assets' THEN v_sub := NULL; END IF;
  IF v_sub IS NOT NULL AND v_sub NOT IN ('logo','photos','menu') THEN
    RAISE EXCEPTION 'invalid_group: Pick Logo, Photos or Menu and prices.' USING ERRCODE = '22023';
  END IF;
  IF v_name IS NULL OR char_length(v_name) > 200 THEN
    RAISE EXCEPTION 'invalid_name: Give the file a name of 1 to 200 characters.' USING ERRCODE = '22023';
  END IF;
  v_kind := public.host_library_kind(v_mime);
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'invalid_file: % isn''t a type the library takes. Send a picture, video, audio, PDF, Office or iWork file.', v_name USING ERRCODE = '22023';
  END IF;
  IF p_size IS NULL OR p_size < 1 THEN RAISE EXCEPTION 'invalid_file: % is empty.', v_name USING ERRCODE = '22023'; END IF;
  IF p_size > public.host_library_max_bytes(v_kind) THEN
    RAISE EXCEPTION 'file_too_big: % is over %.', v_name,
      CASE v_kind WHEN 'image' THEN 'the 15 MB a picture can be' WHEN 'video' THEN 'the 100 MB a video can be'
                  ELSE 'the 25 MB a document can be' END USING ERRCODE = '22023';
  END IF;
  -- Storage only warns (Seth, 12 Dec).
  v_meter := public.host_library_meter();
  v_host := public.host_library_host_bytes(p_record);
  v_lib := (v_meter->>'used_bytes')::bigint;
  IF v_host + p_size > (v_meter->>'host_warn_bytes')::bigint THEN
    v_warn := v_warn || jsonb_build_array('This host''s library is over 1 GB. The file still uploads.');
  END IF;
  IF v_lib + p_size > (v_meter->>'alert_bytes')::bigint THEN
    v_warn := v_warn || jsonb_build_array('The library is over its storage alert. The file still uploads; tell Seth.');
  END IF;
  INSERT INTO public.host_files (id, record_id, grp, sub_label, kind, name, mime, size_bytes, bucket, storage_path, thumb_path,
                                 width, height, duration_ms, source, added_by, added_via, request_key)
  VALUES (v_id, p_record, v_group, v_sub, v_kind, v_name, v_mime, p_size, 'host-library',
          'r/' || p_record || '/' || v_id || '/source',
          CASE WHEN COALESCE(p_has_thumb, false) AND v_kind IN ('image','video') THEN 'r/' || p_record || '/' || v_id || '/thumb.jpg' END,
          CASE WHEN p_width BETWEEN 1 AND 100000 THEN p_width END, CASE WHEN p_height BETWEEN 1 AND 100000 THEN p_height END,
          CASE WHEN p_duration_ms BETWEEN 0 AND 86400000 THEN p_duration_ms END,
          'staff', v.actor_email, v.via, p_request_key)
  RETURNING * INTO f;
  RETURN jsonb_build_object('file', public.host_file_json(f, p_record), 'bucket', f.bucket, 'path', f.storage_path,
                            'thumb_path', f.thumb_path, 'max_bytes', public.host_library_max_bytes(v_kind), 'warnings', v_warn);
END;
$$;

-- The upload finished: the bytes are there and the size matches. One History line.
CREATE FUNCTION public.host_file_finish(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files; v_bytes bigint;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_id AND x.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND OR f.bucket IS NULL THEN RAISE EXCEPTION 'not_found: That file is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF f.uploaded_at IS NOT NULL THEN RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', false); END IF;
  v_bytes := public.host_file_object_bytes(f.bucket, f.storage_path);
  IF v_bytes IS NULL THEN RAISE EXCEPTION 'not_uploaded: % didn''t finish uploading. Try again.', f.name USING ERRCODE = '22023'; END IF;
  IF v_bytes <> f.size_bytes THEN RAISE EXCEPTION 'not_uploaded: % arrived at a different size. Try again.', f.name USING ERRCODE = '22023'; END IF;
  UPDATE public.host_files SET uploaded_at = now(),
         thumb_path = CASE WHEN thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', thumb_path) IS NULL THEN NULL ELSE thumb_path END
   WHERE id = f.id RETURNING * INTO f;
  PERFORM public.host_library_note(f.record_id, v.actor_email, v.via,
            format('Added %s to the library (%s).', f.name, public.host_library_group_words(f.grp, f.sub_label)));
  RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', true);
END;
$$;

-- Where to put a thumbnail made later (a file that came in without one: an older upload, a chat file from the Host
-- app). The browser makes it from the file and stores it; the next read shows it.
CREATE FUNCTION public.host_file_thumb_prepare(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  f := public.host_file_origin(p_id);
  IF f.id IS NULL OR f.archived_at IS NOT NULL OR f.kind NOT IN ('image','video') THEN
    RAISE EXCEPTION 'not_found: That file is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  IF f.thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', f.thumb_path) IS NOT NULL THEN
    RETURN jsonb_build_object('bucket', 'host-library', 'path', NULL, 'has_thumb', true);
  END IF;
  UPDATE public.host_files SET thumb_path = CASE WHEN record_id IS NOT NULL THEN 'r/' || record_id ELSE 'b/' || brand_id END || '/' || id || '/thumb.jpg'
   WHERE id = f.id RETURNING * INTO f;
  RETURN jsonb_build_object('bucket', 'host-library', 'path', f.thumb_path, 'has_thumb', false);
END;
$$;

-- Where a file's bytes are, for a 5-minute signed link the browser asks storage for (staff only; host-facing links
-- come later from files.usemingla.com). p_variant: source | thumb.
CREATE FUNCTION public.host_file_sign(p_ids uuid[], p_variant text DEFAULT 'source') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF cardinality(COALESCE(p_ids, ARRAY[]::uuid[])) > 200 THEN
    RAISE EXCEPTION 'too_many: Ask for 200 files at most.' USING ERRCODE = '22023';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', f.id, 'kind', o.kind, 'name', f.name, 'mime', o.mime, 'url', f.url,
                                        'bucket', CASE WHEN p_variant = 'thumb' THEN 'host-library' ELSE o.bucket END,
                                        'path', CASE WHEN p_variant = 'thumb' THEN o.thumb_path ELSE o.storage_path END,
                                        'expires_in', 300))
      FROM public.host_files f JOIN public.host_files o ON o.id = COALESCE(f.copy_of, f.id)
     WHERE f.id = ANY (p_ids) AND f.archived_at IS NULL AND o.purged_at IS NULL
       AND (p_variant <> 'thumb' OR (o.thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', o.thumb_path) IS NOT NULL))), '[]'::jsonb);
END;
$$;

CREATE FUNCTION public.host_file_rename(p_id uuid, p_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files; v_name text := public.ops_one_line(p_name); v_old text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_name IS NULL OR char_length(v_name) > 200 THEN
    RAISE EXCEPTION 'invalid_name: Give the file a name of 1 to 200 characters.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_id AND x.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That file is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF f.name = v_name THEN RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', false); END IF;
  v_old := f.name;
  UPDATE public.host_files SET name = v_name WHERE id = f.id RETURNING * INTO f;
  PERFORM public.host_library_note(f.record_id, v.actor_email, v.via, format('Renamed %s to %s in the library.', v_old, v_name));
  RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', true);
END;
$$;

CREATE FUNCTION public.host_file_move(p_id uuid, p_group text, p_sub_label text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files; v_group text := NULLIF(p_group, ''); v_sub text := NULLIF(p_sub_label, '');
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_group NOT IN ('brand_assets','documents','to_sort') THEN
    RAISE EXCEPTION 'invalid_group: Move it to Brand assets, Documents or To sort.' USING ERRCODE = '22023';
  END IF;
  IF v_group <> 'brand_assets' THEN v_sub := NULL; END IF;
  IF v_sub IS NOT NULL AND v_sub NOT IN ('logo','photos','menu') THEN
    RAISE EXCEPTION 'invalid_group: Pick Logo, Photos or Menu and prices.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_id AND x.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That file is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF f.grp = 'brand_group' THEN
    RAISE EXCEPTION 'chat_file: A Brand group file stays with its chat. Use Save to Brand assets to keep a copy there.' USING ERRCODE = '22023';
  END IF;
  IF f.grp = v_group AND f.sub_label IS NOT DISTINCT FROM v_sub THEN
    RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', false);
  END IF;
  UPDATE public.host_files SET grp = v_group, sub_label = v_sub WHERE id = f.id RETURNING * INTO f;
  PERFORM public.host_library_note(f.record_id, v.actor_email, v.via,
            format('Moved %s to %s in the library.', f.name, public.host_library_group_words(v_group, v_sub)));
  RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', true);
END;
$$;

-- Delete = archive with a reason: it stops showing and being served at once; restorable for 30 days.
CREATE FUNCTION public.host_file_archive(p_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files; v_reason text := public.ops_one_line(p_reason);
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'reason_needed: Say why in 3 to 300 characters.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND OR f.purged_at IS NOT NULL THEN RAISE EXCEPTION 'not_found: That file is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF f.archived_at IS NOT NULL THEN RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', false); END IF;
  UPDATE public.host_files SET archived_at = now(), archived_by = v.actor_email, archive_reason = v_reason,
                               purge_after = now() + interval '30 days'
   WHERE id = f.id RETURNING * INTO f;
  PERFORM public.host_library_note(f.record_id, v.actor_email, v.via, format('Deleted %s from the library: %s', f.name, v_reason));
  RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', true);
END;
$$;

CREATE FUNCTION public.host_file_restore(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That file is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF f.archived_at IS NULL THEN RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', false); END IF;
  IF f.purged_at IS NOT NULL OR f.purge_after <= now() THEN
    RAISE EXCEPTION 'too_late: % was deleted more than 30 days ago and is gone for good.', f.name USING ERRCODE = '22023';
  END IF;
  IF f.copy_of IS NOT NULL AND EXISTS (SELECT 1 FROM public.host_files o WHERE o.id = f.copy_of AND o.purged_at IS NOT NULL) THEN
    RAISE EXCEPTION 'too_late: The original of % is gone for good.', f.name USING ERRCODE = '22023';
  END IF;
  UPDATE public.host_files SET archived_at = NULL, archived_by = NULL, archive_reason = NULL, purge_after = NULL
   WHERE id = f.id RETURNING * INTO f;
  PERFORM public.host_library_note(f.record_id, v.actor_email, v.via, format('Restored %s to the library.', f.name));
  RETURN jsonb_build_object('file', public.host_file_json(f, f.record_id), 'changed', true);
END;
$$;

-- A link into Documents (no page is fetched).
CREATE FUNCTION public.host_file_add_link(p_record uuid, p_url text, p_name text DEFAULT NULL, p_request_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files; v_url text := btrim(COALESCE(p_url, '')); v_name text := public.ops_one_line(p_name);
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_request_key IS NOT NULL THEN
    SELECT * INTO f FROM public.host_files x WHERE x.added_by = v.actor_email AND x.request_key = p_request_key;
    IF FOUND THEN RETURN jsonb_build_object('file', public.host_file_json(f, p_record), 'changed', false); END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL AND r.pipeline = 'hosts') THEN
    RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  IF v_url !~ '^https://[^[:space:]]+$' OR char_length(v_url) > 2000 THEN
    RAISE EXCEPTION 'invalid_url: Paste a full link that starts with https://' USING ERRCODE = '22023';
  END IF;
  v_name := COALESCE(left(v_name, 200), left(COALESCE(NULLIF(substring(v_url FROM '^https://([^/?#]+)'), ''), 'Link'), 200));
  INSERT INTO public.host_files (record_id, grp, kind, name, url, source, added_by, added_via, request_key, uploaded_at)
  VALUES (p_record, 'documents', 'link', v_name, v_url, 'staff', v.actor_email, v.via, p_request_key, now())
  RETURNING * INTO f;
  PERFORM public.host_library_note(f.record_id, v.actor_email, v.via, format('Added the link %s to the library.', v_name));
  RETURN jsonb_build_object('file', public.host_file_json(f, p_record), 'changed', true);
END;
$$;

-- A Brand group file kept as a Brand asset: a pointer row (no second upload), shared on the brand like the chat file.
CREATE FUNCTION public.host_file_save_to_assets(p_id uuid, p_sub_label text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; o public.host_files; f public.host_files; v_sub text := NULLIF(p_sub_label, '');
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_sub IS NULL OR v_sub NOT IN ('logo','photos','menu') THEN
    RAISE EXCEPTION 'invalid_group: Pick Logo, Photos or Menu and prices.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO o FROM public.host_files x WHERE x.id = p_id AND x.archived_at IS NULL AND x.copy_of IS NULL;
  IF NOT FOUND OR o.grp <> 'brand_group' THEN RAISE EXCEPTION 'not_found: That chat file is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO f FROM public.host_files x WHERE x.copy_of = o.id AND x.grp = 'brand_assets' AND x.archived_at IS NULL;
  IF FOUND THEN
    IF f.sub_label IS DISTINCT FROM v_sub THEN UPDATE public.host_files SET sub_label = v_sub WHERE id = f.id RETURNING * INTO f; END IF;
    RETURN jsonb_build_object('file', public.host_file_json(f, NULL), 'changed', false);
  END IF;
  INSERT INTO public.host_files (record_id, brand_id, grp, sub_label, kind, name, mime, size_bytes, width, height, duration_ms,
                                 source, copy_of, visibility, added_by, added_via, uploaded_at)
  VALUES (o.record_id, o.brand_id, 'brand_assets', v_sub, o.kind, o.name, o.mime, o.size_bytes, o.width, o.height, o.duration_ms,
          'brand_group', o.id, 'staff', v.actor_email, v.via, now())
  RETURNING * INTO f;
  RETURN jsonb_build_object('file', public.host_file_json(f, NULL), 'changed', true);
END;
$$;

-- ───────────────────────────── Contacts: the host and their team ─────────────────────────────
-- Team: accepted, not removed members of every brand on the card (host_library_brands), by name and role (never an
-- email or a phone; the #4270 name rule), without the host themself (a member whose account the card resolves to).
-- A member whose account another live host card resolves to carries that card. Then the other live host cards on
-- the same brands. Owners and admins first. At most 30 rows; "more" says how many were left out.
CREATE FUNCTION public.crm_host_contacts(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; v_brands uuid[]; v_self uuid[]; v_team jsonb; v_n integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record AND c.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002'; END IF;
  v_brands := CASE WHEN r.pipeline = 'hosts' THEN public.host_library_brands(r.id) ELSE ARRAY[]::uuid[] END;
  v_self := public.crm_record_account_ids(r.id);
  WITH members AS (
    SELECT DISTINCT ON (m.user_id) m.user_id, m.role, m.brand_id, b.name AS brand_name,
           COALESCE(CASE WHEN position('@' IN COALESCE(p.display_name, '')) = 0 THEN NULLIF(btrim(p.display_name), '') END,
                    CASE WHEN position('@' IN concat_ws(' ', p.first_name, p.last_name)) = 0 THEN NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), '') END,
                    'A teammate') AS name,
           array_position(ARRAY['brand_owner','brand_admin','event_manager','finance_manager','marketing_manager','scanner','venue_staff'], m.role) AS rank
      FROM public.brand_team_members m JOIN public.brands b ON b.id = m.brand_id
      LEFT JOIN public.profiles p ON p.id = m.user_id
     WHERE m.brand_id = ANY (v_brands) AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
       AND NOT (m.user_id = ANY (v_self))
     ORDER BY m.user_id, array_position(ARRAY['brand_owner','brand_admin','event_manager','finance_manager','marketing_manager','scanner','venue_staff'], m.role), m.accepted_at
  ), member_cards AS (
    -- Another live host card whose email is the member's account email (exact, like crm_identifier_accounts).
    SELECT DISTINCT ON (mm.user_id) mm.user_id, c.id AS card_id, c.stage
      FROM members mm JOIN auth.users u ON u.id = mm.user_id
      JOIN public.crm_record_identifiers i ON i.kind = 'email' AND i.status = 'ok' AND i.value_key = u.email
      JOIN public.crm_records c ON c.id = i.record_id AND c.pipeline = 'hosts' AND c.deleted_at IS NULL AND c.archived_at IS NULL
     WHERE c.id <> r.id
     ORDER BY mm.user_id, c.updated_at DESC
  ), rows_ AS (
    SELECT 'm:' || mm.user_id AS key, mm.name, mm.role, mm.brand_id, mm.brand_name, mc.card_id, mc.stage AS card_stage,
           'brand_team' AS source, mm.rank AS rank, lower(mm.name) AS sortname
      FROM members mm LEFT JOIN member_cards mc ON mc.user_id = mm.user_id
    UNION ALL
    SELECT DISTINCT ON (c.id) 'c:' || c.id, c.name, NULL, l.brand_id, b.name, c.id, c.stage, 'card', 100, lower(c.name)
      FROM public.crm_record_links l JOIN public.crm_records c ON c.id = l.record_id
      JOIN public.brands b ON b.id = l.brand_id
     WHERE l.kind = 'brand' AND l.removed_at IS NULL AND l.brand_id = ANY (v_brands)
       AND c.id <> r.id AND c.pipeline = 'hosts' AND c.deleted_at IS NULL AND c.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM member_cards mc WHERE mc.card_id = c.id)
  )
  SELECT count(*), COALESCE(jsonb_agg(jsonb_build_object('key', x.key, 'name', x.name, 'role', x.role, 'brand_id', x.brand_id,
                                             'brand_name', x.brand_name, 'card_id', x.card_id, 'card_stage', x.card_stage,
                                             'source', x.source) ORDER BY x.rank, x.sortname, x.key)
                              FILTER (WHERE x.n <= 30), '[]'::jsonb)
    INTO v_n, v_team
    FROM (SELECT y.*, row_number() OVER (ORDER BY y.rank, y.sortname, y.key) AS n FROM rows_ y) x;
  RETURN jsonb_build_object(
    'host', jsonb_build_object('name', r.name, 'person_known', r.person_known, 'contact_rule', r.contact_rule,
                               'contact_rule_reason', r.contact_rule_reason,
                               'role', (SELECT min(m.role) FROM public.brand_team_members m
                                         WHERE m.user_id = ANY (v_self) AND m.brand_id = ANY (v_brands) AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL),
                               'brands', COALESCE((SELECT jsonb_agg(b.name ORDER BY b.name) FROM public.brands b WHERE b.id = ANY (v_brands)), '[]'::jsonb)),
    'team', v_team, 'more', GREATEST(v_n - 30, 0), 'brand_count', cardinality(v_brands));
END;
$$;

-- ───────────────────────────── setup answers kept on the link ─────────────────────────────
-- From 20290114164847_issue_4847_m16_upload_history_runs.sql:176. #4847 M30: the answer is also kept on the item.
CREATE OR REPLACE FUNCTION public.crm_upload_answer(p_hash text, p_item text, p_value text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_item jsonb; v_val text := btrim(COALESCE(p_value, ''));
BEGIN
  t := public.crm_4847_upload_token(p_hash, true);
  SELECT i INTO v_item FROM jsonb_array_elements(t.items) i WHERE i->>'key' = p_item;
  IF v_item IS NULL OR v_item->>'kind' NOT IN ('text','date') THEN RAISE EXCEPTION 'invalid_item: Pick one of the items on the page.' USING ERRCODE = '22023'; END IF;
  IF char_length(v_val) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'invalid_answer: Fill this in (up to 1,000 characters).' USING ERRCODE = '22023'; END IF;
  IF v_item->>'kind' = 'date' AND v_val !~ '^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'invalid_answer: Pick a date.' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.crm_activity (record_id, kind, via, body, occurred_at, pipeline)
  VALUES (t.record_id, 'note', 'system', left(format('What we need, %s: %s', v_item->>'label', v_val), 4000), clock_timestamp(), 'hosts');
  RETURN public.crm_4847_upload_mark(p_hash, p_item, jsonb_build_object('done', true, 'value', v_val));  -- #4847 M30
END;
$$;

-- ───────────────────────────── service: purge, reconcile, storage alert ─────────────────────────────
-- The files whose 30 days are over (oldest first). The brand-group-files sweep removes their bytes, then marks them.
CREATE FUNCTION public.host_library_purge_claim(p_limit integer DEFAULT 20) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', f.id, 'bucket', f.bucket,
                     'paths', to_jsonb(array_remove(ARRAY[f.storage_path, f.thumb_path], NULL)),
                     'thumb_bucket', 'host-library', 'shared_bytes', false))
      FROM (SELECT x.* FROM public.host_files x
             WHERE x.archived_at IS NOT NULL AND x.purged_at IS NULL AND x.purge_after <= now()
               -- a file a live copy still points at (a chat file saved to Brand assets) keeps its bytes
               AND NOT EXISTS (SELECT 1 FROM public.host_files o WHERE o.copy_of = x.id AND o.archived_at IS NULL)
             ORDER BY x.purge_after, x.id LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100)) f), '[]'::jsonb);
END;
$$;

CREATE FUNCTION public.host_library_purge_done(p_ids uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_n integer;
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  UPDATE public.ops_work_files w SET archived_at = now(), archived_by = 'system@usemingla.com'
    FROM public.host_files f
   WHERE f.id = ANY (p_ids) AND f.ops_file_id = w.id AND w.archived_at IS NULL;
  -- Deleted copies of a purged file go with it (a live copy keeps the original from being claimed at all).
  UPDATE public.host_files c SET purged_at = now()
   WHERE c.copy_of = ANY (p_ids) AND c.purged_at IS NULL AND c.archived_at IS NOT NULL;
  UPDATE public.host_files f SET purged_at = now()
   WHERE f.id = ANY (p_ids) AND f.archived_at IS NOT NULL AND f.purged_at IS NULL AND f.purge_after <= now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- Nightly: the counters from the files and the bytes storage really holds; a setup-link upload that finished is marked in.
CREATE FUNCTION public.host_library_reconcile() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_marked integer;
BEGIN
  UPDATE public.host_files f SET uploaded_at = f.added_at
   WHERE f.uploaded_at IS NULL AND f.bucket IS NOT NULL AND f.archived_at IS NULL
     AND public.host_file_object_bytes(f.bucket, f.storage_path) IS NOT NULL;
  GET DIAGNOSTICS v_marked = ROW_COUNT;
  UPDATE public.host_files f SET size_bytes = o.sz
    FROM (SELECT x.id, public.host_file_object_bytes(x.bucket, x.storage_path) AS sz FROM public.host_files x
           WHERE x.bucket IS NOT NULL AND x.purged_at IS NULL AND x.uploaded_at IS NOT NULL) o
   WHERE o.id = f.id AND o.sz IS NOT NULL AND o.sz BETWEEN 1 AND 104857600 AND o.sz <> f.size_bytes;
  DELETE FROM public.host_library_usage WHERE true;  -- every row; pg-safeupdate refuses a DELETE without WHERE (#4573)
  INSERT INTO public.host_library_usage (scope, bytes, files, reconciled_at, updated_at)
  SELECT 'library', COALESCE(sum(f.size_bytes), 0), count(*), now(), now() FROM public.host_files f WHERE public.host_library_counts(f);
  INSERT INTO public.host_library_usage (scope, bytes, files, reconciled_at, updated_at)
  SELECT CASE WHEN f.record_id IS NOT NULL THEN 'r:' || f.record_id ELSE 'b:' || f.brand_id END, sum(f.size_bytes), count(*), now(), now()
    FROM public.host_files f WHERE public.host_library_counts(f) GROUP BY 1;
  RETURN jsonb_build_object('marked_uploaded', v_marked, 'used_bytes', public.host_library_used('library'));
END;
$$;

-- Once a day (api-health-probe, 13:00 UTC): is the library over its alert line and not yet alerted? Under the line
-- again, the alert is re-armed.
CREATE FUNCTION public.host_library_storage_due() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_meter jsonb := public.host_library_meter(); v_alerted text;
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  SELECT s.value->>'library_alerted_at' INTO v_alerted FROM public.ops_settings s WHERE s.key = 'storage';
  IF (v_meter->>'used_bytes')::bigint < (v_meter->>'alert_bytes')::bigint AND v_alerted IS NOT NULL THEN
    UPDATE public.ops_settings SET value = value || jsonb_build_object('library_alerted_at', NULL), updated_at = now(),
                                   updated_by = 'system@usemingla.com' WHERE key = 'storage';
    v_alerted := NULL;
  END IF;
  RETURN v_meter || jsonb_build_object('due', (v_meter->>'used_bytes')::bigint >= (v_meter->>'alert_bytes')::bigint AND v_alerted IS NULL);
END;
$$;

CREATE FUNCTION public.host_library_storage_mark_alerted(p_used_bytes bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  UPDATE public.ops_settings SET value = value || jsonb_build_object('library_alerted_at', now(), 'library_alerted_bytes', p_used_bytes),
                                 updated_at = now(), updated_by = 'system@usemingla.com'
   WHERE key = 'storage';
END;
$$;

-- ───────────────────────────── grants ─────────────────────────────
DO $g$
DECLARE f text;
BEGIN
  -- Internal helpers: service_role only.
  FOREACH f IN ARRAY ARRAY[
    'public.host_library_setting(text,bigint)', 'public.host_library_brands(uuid)', 'public.host_file_object_bytes(text,text)',
    'public.host_file_is_live(public.host_files)', 'public.host_file_origin(uuid)', 'public.host_file_added_name(public.host_files)',
    'public.host_file_used_on(public.host_files)', 'public.host_file_json(public.host_files,uuid)',
    'public.host_library_note(uuid,text,text,text)', 'public.host_library_usage_add(text,bigint,integer)',
    'public.host_library_usage_track()', 'public.host_library_used(text)', 'public.host_library_host_bytes(uuid)',
    'public.host_library_meter()', 'public.host_library_adopt(public.ops_work_files)', 'public.host_library_adopt_ops_file()',
    'public.host_library_record_gone()', 'public.host_library_setup_answers(uuid)',
    'public.host_library_purge_claim(integer)', 'public.host_library_purge_done(uuid[])', 'public.host_library_reconcile()',
    'public.host_library_storage_due()', 'public.host_library_storage_mark_alerted(bigint)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  -- Pure helpers anyone may call.
  FOREACH f IN ARRAY ARRAY['public.host_library_kind(text)', 'public.host_library_max_bytes(text)',
                           'public.host_library_group_words(text,text)', 'public.host_library_counts(public.host_files)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
  -- The screens (crm_ctx() inside refuses anyone without the crm area).
  FOREACH f IN ARRAY ARRAY[
    'public.host_library_get(uuid)', 'public.host_file_get(uuid)', 'public.host_library_list(text,jsonb,text,integer,integer)',
    'public.host_file_prepare(uuid,text,text,text,text,bigint,boolean,text,integer,integer,integer)',
    'public.host_file_finish(uuid)', 'public.host_file_thumb_prepare(uuid)', 'public.host_file_sign(uuid[],text)',
    'public.host_file_rename(uuid,text)', 'public.host_file_move(uuid,text,text)', 'public.host_file_archive(uuid,text)',
    'public.host_file_restore(uuid)', 'public.host_file_add_link(uuid,text,text,text)',
    'public.host_file_save_to_assets(uuid,text)', 'public.crm_host_contacts(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;
-- crm_upload_answer keeps M16's grants (service_role only); CREATE OR REPLACE keeps them.

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.schedule('host_library_reconcile', '40 3 * * *', 'SELECT public.host_library_reconcile()');
  END IF;
END
$cron$;

COMMIT;
