-- #4847 M35: share links for library files on our own domain (spec Part 3 section U; Seth's decision on #4847,
-- 12 Dec 2026: files.usemingla.com, no paid Supabase custom domain).
--
--   Staff share one file ("Copy share link" in the file preview panel) or a group of a host's library (the library
--   panel) as https://files.usemingla.com/f/<code>. The page there (Host web, mingla-business api/file-share) lists the
--   files with a Download button and streams every byte through our own domain, so neither Supabase nor its project
--   address is ever shown to the person who opens it.
--
--   host_file_shares        one row per share link: the card, the sha256 of its 12-character code (the lookup key),
--                           the plain code (staff Copy link; service role only), the page title, the files (a fixed
--                           list taken when the link is made, at most 100, never files added later), when it ends (1 to
--                           90 days), who made it, opens and downloads, and a stop.
--   Staff RPCs (crm_ctx())  host_file_share_create, host_file_shares (a card's links), host_file_share_stop.
--   Service (by hash)       host_file_share_get (the page: the title and the files' names, types and sizes; opening
--                           counts), host_file_share_file (where one shared, still-live file's bytes or thumbnail are,
--                           for the page's server to stream; a download counts).
--
-- MINGLA-INVARIANT: I-SHARE-LINK-ONLY-ITS-FILES | issue #4847 | a share link reads only the files listed on it when it was
--   made, only while each is live, only until it ends or is stopped. Test:
--   issue_4847_upload_links.implementor.pg17.test.sql.
--
-- Probe M35:
--   before: select to_regclass('public.host_file_shares');  -- NULL
--   after:  select count(*) from public.host_file_shares;    -- 0
-- Rollback: DROP every function named host_file_share*; DROP TABLE host_file_shares.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.host_file_shares (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id      uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  code_sha256    text NOT NULL UNIQUE,
  link_code      text NOT NULL,
  label          text NOT NULL,
  folder         text,
  file_ids       uuid[] NOT NULL,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  opened_count   integer NOT NULL DEFAULT 0,
  last_opened_at timestamptz,
  downloads      integer NOT NULL DEFAULT 0,
  used_count     integer NOT NULL DEFAULT 0,
  stopped_at     timestamptz,
  stopped_by     text,
  CONSTRAINT host_file_shares_hash_check CHECK (code_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT host_file_shares_code_check CHECK (link_code ~ '^[A-Za-z0-9]{12}$'),
  CONSTRAINT host_file_shares_label_check CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 120 AND label !~ '[[:cntrl:]]'),
  CONSTRAINT host_file_shares_folder_check CHECK (folder IS NULL OR folder ~ '^(brand_assets(:(logo|photos|menu))?|brand_group|documents|to_sort)$'),
  CONSTRAINT host_file_shares_files_check CHECK (cardinality(file_ids) BETWEEN 1 AND 100),
  CONSTRAINT host_file_shares_counts_check CHECK (opened_count >= 0 AND downloads >= 0 AND used_count >= 0),
  CONSTRAINT host_file_shares_stop_pair CHECK ((stopped_at IS NULL) = (stopped_by IS NULL))
);
CREATE INDEX host_file_shares_by_record ON public.host_file_shares (record_id, created_at DESC);
ALTER TABLE public.host_file_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.host_file_shares FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.host_file_shares TO service_role;
COMMENT ON TABLE public.host_file_shares IS
  'Issue #4847 M35. Share links for library files: files.usemingla.com/f/<code>, streamed through our own web. Only the sha256 of the code is the lookup key; the files are fixed when the link is made.';

CREATE FUNCTION public.host_file_share_url(p_code text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT CASE WHEN p_code IS NULL THEN NULL ELSE 'https://files.usemingla.com/f/' || p_code END $$;

CREATE FUNCTION public.host_file_share_state(s public.host_file_shares) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT CASE WHEN s.stopped_at IS NOT NULL THEN 'stopped' WHEN s.expires_at <= now() THEN 'expired' ELSE 'open' END $$;

-- The shared files that are still live, in the order they were shared.
CREATE FUNCTION public.host_file_share_live(s public.host_file_shares) RETURNS SETOF public.host_files
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT f.* FROM unnest(s.file_ids) WITH ORDINALITY AS u(id, n) JOIN public.host_files f ON f.id = u.id
   WHERE public.host_file_is_live(f) AND f.kind <> 'link' ORDER BY u.n
$$;

CREATE FUNCTION public.host_file_share_json(s public.host_file_shares) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', s.id, 'record_id', s.record_id, 'label', s.label, 'folder', s.folder,
    'files', (SELECT count(*) FROM public.host_file_share_live(s)), 'file_ids', to_jsonb(s.file_ids),
    'state', public.host_file_share_state(s),
    'url', CASE WHEN public.host_file_share_state(s) = 'open' THEN public.host_file_share_url(s.link_code) END,
    'created_by_name', public.ops_name(s.created_by), 'created_at', s.created_at, 'expires_at', s.expires_at,
    'opened_count', s.opened_count, 'last_opened_at', s.last_opened_at, 'downloads', s.downloads,
    'stopped_at', s.stopped_at, 'stopped_by_name', CASE WHEN s.stopped_by IS NOT NULL THEN public.ops_name(s.stopped_by) END)
$$;

CREATE FUNCTION public.host_file_share_by_hash(p_hash text) RETURNS public.host_file_shares
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE s public.host_file_shares;
BEGIN
  SELECT * INTO s FROM public.host_file_shares x WHERE x.code_sha256 = lower(COALESCE(p_hash, '')) FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = s.record_id AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found: This link is not valid.' USING ERRCODE = 'P0002';
  END IF;
  IF s.stopped_at IS NOT NULL THEN RAISE EXCEPTION 'stopped: This link is closed.' USING ERRCODE = 'P0001'; END IF;
  IF s.expires_at <= now() THEN RAISE EXCEPTION 'expired: This link is closed.' USING ERRCODE = 'P0001'; END IF;
  IF s.used_count >= 5000 THEN RAISE EXCEPTION 'rate_limited: This link has been used a lot. Ask us for a new one.' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.host_file_shares SET used_count = used_count + 1 WHERE id = s.id RETURNING * INTO s;
  RETURN s;
END;
$$;

-- ───────────────────────────── staff ─────────────────────────────
-- A share link for files in this host's library (its own files and its brands' shared ones), 1 to 90 days.
CREATE FUNCTION public.host_file_share_create(p_record uuid, p_files uuid[], p_label text, p_days integer DEFAULT 7,
                                              p_folder text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; s public.host_file_shares; v_brands uuid[]; v_ids uuid[]; v_label text := public.ops_one_line(p_label);
        v_code text; v_days integer := COALESCE(p_days, 7);
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO r FROM public.crm_records x WHERE x.id = p_record AND x.deleted_at IS NULL AND x.pipeline = 'hosts';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF v_days NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'invalid_days: A share link can last 1 to 90 days.' USING ERRCODE = '22023'; END IF;
  IF v_label IS NULL OR char_length(v_label) > 120 THEN
    RAISE EXCEPTION 'invalid_label: Give the link a title of 1 to 120 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_folder IS NOT NULL AND p_folder !~ '^(brand_assets(:(logo|photos|menu))?|brand_group|documents|to_sort)$' THEN
    RAISE EXCEPTION 'invalid_folder: Pick a group of the library.' USING ERRCODE = '22023';
  END IF;
  v_brands := public.host_library_brands(r.id);
  SELECT array_agg(f.id ORDER BY u.n) INTO v_ids
    FROM (SELECT DISTINCT ON (x) x, n FROM unnest(COALESCE(p_files, ARRAY[]::uuid[])) WITH ORDINALITY AS t(x, n) ORDER BY x, n) u
    JOIN public.host_files f ON f.id = u.x
   WHERE (f.record_id = r.id OR (f.record_id IS NULL AND f.brand_id = ANY (v_brands)))
     AND public.host_file_is_live(f) AND f.kind <> 'link';
  IF COALESCE(cardinality(v_ids), 0) = 0 THEN RAISE EXCEPTION 'nothing_to_share: Pick at least one file in this library.' USING ERRCODE = '22023'; END IF;
  IF cardinality(v_ids) <> cardinality(ARRAY(SELECT DISTINCT x FROM unnest(p_files) x)) THEN
    RAISE EXCEPTION 'not_found: One of those files is no longer in this library.' USING ERRCODE = 'P0002';
  END IF;
  IF cardinality(v_ids) > 100 THEN RAISE EXCEPTION 'too_many_files: Share at most 100 files in one link.' USING ERRCODE = '22023'; END IF;
  v_code := public.setup_code_new();
  INSERT INTO public.host_file_shares (record_id, code_sha256, link_code, label, folder, file_ids, created_by, expires_at)
  VALUES (r.id, encode(extensions.digest(v_code, 'sha256'), 'hex'), v_code, v_label, p_folder, v_ids, v.actor_email,
          now() + make_interval(days => v_days))
  RETURNING * INTO s;
  PERFORM public.host_library_note(r.id, v.actor_email, v.via,
    format('Made a share link "%s" (%s file%s, %s day%s).', v_label, cardinality(v_ids), CASE WHEN cardinality(v_ids) = 1 THEN '' ELSE 's' END,
           v_days, CASE WHEN v_days = 1 THEN '' ELSE 's' END));
  RETURN jsonb_build_object('share', public.host_file_share_json(s), 'url', public.host_file_share_url(v_code));
END;
$$;

CREATE FUNCTION public.host_file_shares(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object(
    'open', COALESCE((SELECT jsonb_agg(public.host_file_share_json(s) ORDER BY s.created_at DESC)
                        FROM public.host_file_shares s WHERE s.record_id = p_record AND s.stopped_at IS NULL AND s.expires_at > now()), '[]'::jsonb),
    'closed', COALESCE((SELECT jsonb_agg(public.host_file_share_json(x) ORDER BY COALESCE(x.stopped_at, x.expires_at) DESC)
                          FROM (SELECT s.* FROM public.host_file_shares s WHERE s.record_id = p_record AND (s.stopped_at IS NOT NULL OR s.expires_at <= now())
                                 ORDER BY COALESCE(s.stopped_at, s.expires_at) DESC LIMIT 10) x), '[]'::jsonb));
END;
$$;

CREATE FUNCTION public.host_file_share_stop(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; s public.host_file_shares;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO s FROM public.host_file_shares x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That share link is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF s.stopped_at IS NULL THEN
    UPDATE public.host_file_shares SET stopped_at = now(), stopped_by = v.actor_email WHERE id = s.id RETURNING * INTO s;
    PERFORM public.host_library_note(s.record_id, v.actor_email, v.via, format('Stopped the share link "%s".', s.label));
  END IF;
  RETURN public.host_file_share_json(s);
END;
$$;

-- ───────────────────────────── the page's server (service role, host-setup-upload) ─────────────────────────────
CREATE FUNCTION public.host_file_share_get(p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE s public.host_file_shares;
BEGIN
  s := public.host_file_share_by_hash(p_hash);
  UPDATE public.host_file_shares SET opened_count = opened_count + 1, last_opened_at = now() WHERE id = s.id RETURNING * INTO s;
  RETURN jsonb_build_object('version', 'share', 'title', s.label, 'expires_at', s.expires_at,
    'files', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'kind', o.kind, 'mime', o.mime, 'size_bytes', o.size_bytes,
                         'has_thumb', o.thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', o.thumb_path) IS NOT NULL))
                         FROM public.host_file_share_live(s) f JOIN public.host_files o ON o.id = COALESCE(f.copy_of, f.id)), '[]'::jsonb));
END;
$$;

-- Where one shared file's bytes (or thumbnail) are. Only a file on this link, only while it is live.
CREATE FUNCTION public.host_file_share_file(p_hash text, p_file uuid, p_variant text DEFAULT 'source') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE s public.host_file_shares; f public.host_files; o public.host_files;
BEGIN
  IF p_variant NOT IN ('source','thumb') THEN RAISE EXCEPTION 'invalid_variant: source or thumb' USING ERRCODE = '22023'; END IF;
  s := public.host_file_share_by_hash(p_hash);
  SELECT * INTO f FROM public.host_file_share_live(s) x WHERE x.id = p_file;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That file is not on this link.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO o FROM public.host_files x WHERE x.id = COALESCE(f.copy_of, f.id);
  IF p_variant = 'thumb' THEN
    IF o.thumb_path IS NULL OR public.host_file_object_bytes('host-library', o.thumb_path) IS NULL THEN
      RAISE EXCEPTION 'not_found: No thumbnail.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object('bucket', 'host-library', 'path', o.thumb_path, 'name', f.name, 'mime', 'image/jpeg');
  END IF;
  UPDATE public.host_file_shares SET downloads = downloads + 1 WHERE id = s.id;
  RETURN jsonb_build_object('bucket', o.bucket, 'path', o.storage_path, 'name', f.name, 'mime', o.mime, 'size_bytes', o.size_bytes);
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.host_file_share_state(public.host_file_shares)', 'public.host_file_share_live(public.host_file_shares)',
    'public.host_file_share_json(public.host_file_shares)', 'public.host_file_share_by_hash(text)',
    'public.host_file_share_get(text)', 'public.host_file_share_file(text,uuid,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  EXECUTE 'REVOKE ALL ON FUNCTION public.host_file_share_url(text) FROM PUBLIC, anon';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.host_file_share_url(text) TO authenticated, service_role';
  FOREACH f IN ARRAY ARRAY['public.host_file_share_create(uuid,uuid[],text,integer,text)', 'public.host_file_shares(uuid)',
                           'public.host_file_share_stop(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;

COMMIT;
