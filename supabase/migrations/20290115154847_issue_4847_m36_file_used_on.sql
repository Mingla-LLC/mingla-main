-- #4847 M36: "Used on" for host library files (Seth, 12 Dec 2026: files said "Not used yet" for ever).
--
--   A library file is used when it is a brand's logo or cover on Mingla, an offering's cover, or kept as a Brand asset.
--   The file preview panel says so ("Used on: Lantern Room · logo") and each use opens the brand or the offering in a
--   side panel.
--
--   host_file_uses           a use written when it happens: Review and apply (setup-request) copies a library file
--                            into a brand's logo or cover and records the public address it wrote
--                            (host_file_use_add, staff, only when the brand really shows that address now).
--   host_file_used_on        what the panel shows, worked out when it is read, so a use that was undone or replaced
--                            disappears by itself:
--                              - the setup item the file was filed against (M33);
--                              - Brand assets copies of a Brand group file (host_file_save_to_assets, M30);
--                              - recorded uses whose brand still shows the address;
--                              - the same bytes found in use: a brand logo or cover, or an offering (event) cover, of
--                                the host's brands, whose stored object has the same content tag (eTag) and size as
--                                the library file (the file was copied, or downloaded and uploaded again unchanged).
--
-- MINGLA-INVARIANT: I-USED-ON-ONLY-CURRENT-USES | issue #4847 | host_file_used_on lists a brand or offering use only while
--   the brand or offering still shows that file (by recorded address or by the same stored bytes). Test:
--   issue_4847_upload_links.implementor.pg17.test.sql.
--
-- Probe M36:
--   before: select to_regclass('public.host_file_uses');  -- NULL
--   after:  select count(*) from public.host_file_uses;    -- 0
-- Rollback: DROP FUNCTION host_file_use_add, host_media_object_tag, host_file_source_tag; restore host_file_used_on from
--   20290115124847_issue_4847_m33_setup_requests.sql; DROP TABLE host_file_uses.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.host_file_uses (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id   uuid NOT NULL REFERENCES public.host_files(id) ON DELETE CASCADE,
  use       text NOT NULL,
  brand_id  uuid REFERENCES public.brands(id) ON DELETE CASCADE,
  event_id  uuid REFERENCES public.events(id) ON DELETE CASCADE,
  url       text NOT NULL,
  used_by   text NOT NULL,
  used_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT host_file_uses_use_check CHECK (use IN ('brand_logo','brand_cover','offering_cover')),
  CONSTRAINT host_file_uses_target_check CHECK (
    (use IN ('brand_logo','brand_cover') AND brand_id IS NOT NULL AND event_id IS NULL)
    OR (use = 'offering_cover' AND event_id IS NOT NULL)),
  CONSTRAINT host_file_uses_url_check CHECK (char_length(url) BETWEEN 9 AND 2000 AND url ~ '^https?://[^[:space:]]+$'),
  CONSTRAINT host_file_uses_one UNIQUE (file_id, use, brand_id, event_id, url)
);
CREATE INDEX host_file_uses_by_file ON public.host_file_uses (file_id);
ALTER TABLE public.host_file_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.host_file_uses FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.host_file_uses TO service_role;
COMMENT ON TABLE public.host_file_uses IS
  'Issue #4847 M36. A library file written to a brand (logo, cover) or an offering (cover), with the address written. Shown as "Used on" only while the brand or offering still shows that address.';

-- The content tag of a stored object behind a storage address (".../storage/v1/object/<public|sign|authenticated>/<bucket>/<path>"),
-- as "<etag>:<size>"; NULL when the address is not ours or the object is not there.
CREATE FUNCTION public.host_media_object_tag(p_url text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT NULLIF(btrim(COALESCE(o.metadata->>'eTag', ''), '"'), '') || ':' || COALESCE(o.metadata->>'size', '')
    FROM (SELECT regexp_match(split_part(COALESCE(p_url, ''), '?', 1), '/storage/v1/object/(?:public|sign|authenticated)/([^/]+)/(.+)$') AS m) x
    JOIN storage.objects o ON o.bucket_id = x.m[1] AND o.name = x.m[2]
   WHERE x.m IS NOT NULL
$$;

-- The content tag of a library file's own bytes.
CREATE FUNCTION public.host_file_source_tag(f public.host_files) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT NULLIF(btrim(COALESCE(o.metadata->>'eTag', ''), '"'), '') || ':' || COALESCE(o.metadata->>'size', '')
    FROM storage.objects o WHERE o.bucket_id = f.bucket AND o.name = f.storage_path
$$;

-- Copied from 20290115124847_issue_4847_m33_setup_requests.sql; #4847 M36: brand and offering uses and Brand assets copies.
CREATE OR REPLACE FUNCTION public.host_file_used_on(f public.host_files) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE o public.host_files; v_out jsonb := '[]'::jsonb; v_brands uuid[]; v_tag text; u record;
BEGIN
  IF f.setup_item_key IS NOT NULL THEN
    v_out := v_out || jsonb_build_array(jsonb_build_object('kind', 'setup', 'words',
      'From setup: ' || COALESCE((SELECT i.label FROM public.setup_items i WHERE i.key = f.setup_item_key), f.setup_item_key)));
  END IF;
  SELECT * INTO o FROM public.host_files x WHERE x.id = COALESCE(f.copy_of, f.id);
  IF o.id IS NULL OR o.kind = 'link' THEN RETURN v_out; END IF;
  -- Kept as a Brand asset (a Brand group file's pointer row).
  IF f.copy_of IS NULL THEN
    FOR u IN SELECT c.id, c.sub_label FROM public.host_files c
              WHERE c.copy_of = f.id AND c.grp = 'brand_assets' AND c.archived_at IS NULL ORDER BY c.added_at LOOP
      v_out := v_out || jsonb_build_array(jsonb_build_object('kind', 'assets', 'file_id', u.id,
        'words', public.host_library_group_words('brand_assets', u.sub_label)));
    END LOOP;
  END IF;
  IF o.kind NOT IN ('image','video') THEN RETURN v_out; END IF;
  v_brands := CASE WHEN o.record_id IS NOT NULL THEN public.host_library_brands(o.record_id) ELSE ARRAY[o.brand_id] END;
  v_brands := v_brands || ARRAY(SELECT x.brand_id FROM public.host_file_uses x WHERE x.file_id = o.id AND x.brand_id IS NOT NULL);
  v_tag := public.host_file_source_tag(o);
  FOR u IN
    WITH media AS (
      SELECT 'brand'::text AS kind, 'logo'::text AS role, b.id AS brand_id, NULL::uuid AS event_id, b.name AS label, b.profile_photo_url AS url
        FROM public.brands b WHERE b.id = ANY (v_brands) AND b.deleted_at IS NULL AND b.profile_photo_url IS NOT NULL
      UNION ALL
      SELECT 'brand', 'cover', b.id, NULL, b.name, b.cover_media_url
        FROM public.brands b WHERE b.id = ANY (v_brands) AND b.deleted_at IS NULL AND b.cover_media_url IS NOT NULL
      UNION ALL
      SELECT 'offering', 'cover', e.brand_id, e.id, COALESCE(NULLIF(btrim(e.title), ''), 'An offering'), e.cover_media_url
        FROM public.events e WHERE e.brand_id = ANY (v_brands) AND e.deleted_at IS NULL AND e.cover_media_url IS NOT NULL
    )
    SELECT DISTINCT ON (m.kind, m.role, m.brand_id, m.event_id) m.* FROM media m
     WHERE EXISTS (SELECT 1 FROM public.host_file_uses x WHERE x.file_id = o.id AND x.url = m.url
                     AND ((m.kind = 'brand' AND x.brand_id = m.brand_id AND x.use = 'brand_' || m.role)
                          OR (m.kind = 'offering' AND x.event_id = m.event_id)))
        OR (v_tag IS NOT NULL AND public.host_media_object_tag(m.url) = v_tag)
     ORDER BY m.kind, m.role, m.brand_id, m.event_id
  LOOP
    v_out := v_out || jsonb_build_array(jsonb_build_object('kind', u.kind, 'role', u.role, 'brand_id', u.brand_id, 'event_id', u.event_id,
      'words', u.label || ' · ' || CASE WHEN u.kind = 'offering' THEN 'offering cover' ELSE u.role END));
  END LOOP;
  RETURN v_out;
END;
$$;

-- A library file was written to a brand (Review and apply): kept only when the brand shows that address now.
CREATE FUNCTION public.host_file_use_add(p_file uuid, p_use text, p_target uuid, p_url text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files; v_ok boolean;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_file AND x.archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That file is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF p_use NOT IN ('brand_logo','brand_cover','offering_cover') THEN
    RAISE EXCEPTION 'invalid_use: brand_logo, brand_cover or offering_cover' USING ERRCODE = '22023';
  END IF;
  v_ok := CASE p_use
    WHEN 'brand_logo' THEN EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p_target AND b.profile_photo_url = p_url)
    WHEN 'brand_cover' THEN EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p_target AND b.cover_media_url = p_url)
    ELSE EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_target AND e.cover_media_url = p_url) END;
  IF NOT v_ok THEN RAISE EXCEPTION 'not_used: That brand or offering does not show this file.' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.host_file_uses (file_id, use, brand_id, event_id, url, used_by)
  VALUES (COALESCE(f.copy_of, f.id), p_use,
          CASE WHEN p_use = 'offering_cover' THEN (SELECT e.brand_id FROM public.events e WHERE e.id = p_target) ELSE p_target END,
          CASE WHEN p_use = 'offering_cover' THEN p_target END, p_url, v.actor_email)
  ON CONFLICT ON CONSTRAINT host_file_uses_one DO NOTHING;
  RETURN jsonb_build_object('file_id', f.id, 'used_on', public.host_file_used_on(f));
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.host_media_object_tag(text)', 'public.host_file_source_tag(public.host_files)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  EXECUTE 'REVOKE ALL ON FUNCTION public.host_file_use_add(uuid,text,uuid,text) FROM PUBLIC, anon';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.host_file_use_add(uuid,text,uuid,text) TO authenticated, service_role';
END
$g$;
-- host_file_used_on keeps M30's grants (service_role only).

COMMIT;
