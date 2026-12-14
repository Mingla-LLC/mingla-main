-- #4847 M34: upload links (spec Part 3 section T; Seth's decisions on #4847, 12 Dec 2026).
--
--   Staff make a link a host can send files into, from the card's Library tab or the host library panel ("Get upload
--   link"). The host opens host.usemingla.com/u/<code> on a phone: no sign-in, no form, upload only. The page never
--   shows a file, a card field or another link: only the business name, the first name of the person who asked, and
--   the note.
--
--   host_upload_links        one row per link: the card, the sha256 of its 12-character code (the only lookup key),
--                            the plain code (staff Copy link, as setup links keep it; service role only), the note, the
--                            group the files land in (staff pick it every time: there is no default), who made it and
--                            when, the expiry (30 days, any upload restarts the 30 days), upload counts, and a stop.
--   host_upload_batches      one row per sending session on the page (the page makes a batch id): files and bytes in,
--                            the Next up item it raised, and when the card's followers were told.
--   Staff RPCs (crm_ctx())   host_upload_link_create (at most 5 open links per card; the same note to the same group
--                            gives back the open link), host_upload_links (the card's links: open, stopped and
--                            expired, who made each, when, how many files), host_upload_link_stop.
--   Service (host-setup-     host_upload_link_get (the page; opening counts), host_upload_file_add (a host_files row in
--   upload, by hash)         the link's group, source drop_link; the function signs the upload), host_upload_file_done
--                            (the bytes are in at the size we were told: the file counts, the link renews, the batch
--                            grows and raises or updates its Next up item), host_upload_batch_sent (the page finished a
--                            batch: one History line and one push to the card's followers, the owners and watchers,
--                            through crm_4847_alert_notify: the Mentions row, the admin email and the Host app push).
--   host_file_json           the file says which upload link it came by ('link_note').
--
-- Same type and size limits as the library (pictures 15 MB, documents and audio 25 MB, video 100 MB); storage use
-- only warns (host-library-never-refuses-for-storage). A stopped or expired link answers 410 and the page says the link
-- is closed.
--
-- MINGLA-INVARIANT: I-UPLOAD-LINK-SHOWS-NOTHING | issue #4847 | host_upload_link_get answers the business name, the asker's
--   first name, the note, the limits and the expiry; never a file, another card field or another link. Test:
--   issue_4847_upload_links.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-UPLOAD-LINK-STAFF-PICK-GROUP | issue #4847 | an upload link is made only with a group picked by
--   staff (Brand assets › Logo, Photos or Menu and prices, Documents, To sort); there is no default. Test:
--   issue_4847_upload_links.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-UPLOAD-LINK-FIVE-OPEN | issue #4847 | a host card has at most 5 open upload links. Test:
--   issue_4847_upload_links.implementor.pg17.test.sql.
--
-- Probe M34:
--   before: select to_regclass('public.host_upload_links');  -- NULL
--   after:  select count(*) from public.host_upload_links;    -- 0
-- Rollback: DROP every function named host_upload_*; restore host_file_json from
--   20290115094847_issue_4847_m30_host_library.sql; DROP TABLE host_upload_batches, host_upload_links.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────────────────────────── tables ─────────────────────────────
CREATE TABLE public.host_upload_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id       uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  code_sha256     text NOT NULL UNIQUE,
  link_code       text NOT NULL,
  note            text,
  grp             text NOT NULL,
  sub_label       text,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  used_count      integer NOT NULL DEFAULT 0,
  files_count     integer NOT NULL DEFAULT 0,
  bytes           bigint NOT NULL DEFAULT 0,
  first_opened_at timestamptz,
  last_opened_at  timestamptz,
  last_upload_at  timestamptz,
  stopped_at      timestamptz,
  stopped_by      text,
  stop_reason     text,
  CONSTRAINT host_upload_links_hash_check CHECK (code_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT host_upload_links_code_check CHECK (link_code ~ '^[A-Za-z0-9]{12}$'),
  CONSTRAINT host_upload_links_note_check CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 140 AND note !~ '[[:cntrl:]]')),
  CONSTRAINT host_upload_links_grp_check CHECK (grp IN ('brand_assets','documents','to_sort')),
  CONSTRAINT host_upload_links_sub_check CHECK ((grp = 'brand_assets') = (sub_label IS NOT NULL)
                                               AND (sub_label IS NULL OR sub_label IN ('logo','photos','menu'))),
  CONSTRAINT host_upload_links_counts_check CHECK (used_count >= 0 AND files_count >= 0 AND bytes >= 0),
  CONSTRAINT host_upload_links_stop_pair CHECK ((stopped_at IS NULL) = (stopped_by IS NULL)),
  CONSTRAINT host_upload_links_reason_check CHECK (stop_reason IS NULL OR char_length(stop_reason) <= 200)
);
CREATE INDEX host_upload_links_by_record ON public.host_upload_links (record_id, created_at DESC);

CREATE TABLE public.host_upload_batches (
  link_id     uuid NOT NULL REFERENCES public.host_upload_links(id) ON DELETE CASCADE,
  batch       uuid NOT NULL,
  files       integer NOT NULL DEFAULT 0,
  bytes       bigint NOT NULL DEFAULT 0,
  started_at  timestamptz NOT NULL DEFAULT now(),
  alert_id    uuid,
  notified_at timestamptz,
  told        text[] NOT NULL DEFAULT ARRAY[]::text[],
  PRIMARY KEY (link_id, batch)
);

ALTER TABLE public.host_upload_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.host_upload_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.host_upload_links, public.host_upload_batches FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.host_upload_links, public.host_upload_batches TO service_role;
COMMENT ON TABLE public.host_upload_links IS
  'Issue #4847 M34. Upload links: host.usemingla.com/u/<code>. Only the sha256 of the code is the lookup key; link_code is kept for staff Copy link and read only through crm_ctx() RPCs. Upload only: the page never shows files or card fields.';

-- ───────────────────────────── helpers ─────────────────────────────
CREATE FUNCTION public.host_upload_link_url(p_code text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT CASE WHEN p_code IS NULL THEN NULL ELSE 'https://host.usemingla.com/u/' || p_code END $$;

CREATE FUNCTION public.host_upload_link_state(l public.host_upload_links) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT CASE WHEN l.stopped_at IS NOT NULL THEN 'stopped' WHEN l.expires_at <= now() THEN 'expired' ELSE 'open' END $$;

-- One link as staff see it. The code (and so the URL) only while it is open.
CREATE FUNCTION public.host_upload_link_json(l public.host_upload_links) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', l.id, 'record_id', l.record_id, 'note', l.note, 'group', l.grp, 'sub_label', l.sub_label,
    'target_words', public.host_library_group_words(l.grp, l.sub_label),
    'state', public.host_upload_link_state(l),
    'url', CASE WHEN public.host_upload_link_state(l) = 'open' THEN public.host_upload_link_url(l.link_code) END,
    'created_by_name', public.ops_name(l.created_by), 'created_at', l.created_at, 'expires_at', l.expires_at,
    'files_count', l.files_count, 'bytes', l.bytes, 'last_upload_at', l.last_upload_at,
    'first_opened_at', l.first_opened_at, 'last_opened_at', l.last_opened_at,
    'stopped_at', l.stopped_at, 'stopped_by_name', CASE WHEN l.stopped_by IS NOT NULL THEN public.ops_name(l.stopped_by) END,
    'stop_reason', l.stop_reason)
$$;

-- The card's followers: every owner and every watcher (Seth, 12 Dec: an upload tells them all).
CREATE FUNCTION public.host_upload_followers(p_record uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(DISTINCT e ORDER BY e), ARRAY[]::text[]) FROM (
    SELECT o.owner_email AS e FROM public.crm_record_owners o WHERE o.record_id = p_record
    UNION ALL
    SELECT w.watcher_email FROM public.crm_record_watchers w WHERE w.record_id = p_record
  ) x WHERE e IS NOT NULL AND btrim(e) <> ''
$$;

-- The link behind a code's hash, for the page (410 words once stopped or expired). p_count counts an action.
CREATE FUNCTION public.host_upload_link_by_hash(p_hash text, p_count boolean) RETURNS public.host_upload_links
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE l public.host_upload_links;
BEGIN
  SELECT * INTO l FROM public.host_upload_links x WHERE x.code_sha256 = lower(COALESCE(p_hash, '')) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: This link is not valid.' USING ERRCODE = 'P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = l.record_id AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found: This link is not valid.' USING ERRCODE = 'P0002';
  END IF;
  IF l.stopped_at IS NOT NULL THEN RAISE EXCEPTION 'stopped: This link is closed.' USING ERRCODE = 'P0001'; END IF;
  IF l.expires_at <= now() THEN RAISE EXCEPTION 'expired: This link is closed.' USING ERRCODE = 'P0001'; END IF;
  IF p_count THEN
    IF l.used_count >= 2000 THEN
      RAISE EXCEPTION 'rate_limited: Too many uploads on this link. Ask us for a new one.' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.host_upload_links SET used_count = used_count + 1 WHERE id = l.id RETURNING * INTO l;
  END IF;
  RETURN l;
END;
$$;

-- The words on a batch's Next up item.
CREATE FUNCTION public.host_upload_batch_title(l public.host_upload_links, p_files integer) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT left(format('%s %s new file%s from %s%s',
    CASE WHEN l.grp = 'to_sort' THEN 'Sort' ELSE 'Look at' END, p_files, CASE WHEN p_files = 1 THEN '' ELSE 's' END,
    COALESCE(NULLIF((public.setup_card_tokens(l.record_id))->>'business', ''), (SELECT r.name FROM public.crm_records r WHERE r.id = l.record_id), 'the host'),
    CASE WHEN l.note IS NOT NULL THEN ' (' || l.note || ')' ELSE '' END), 200)
$$;

-- ───────────────────────────── staff ─────────────────────────────
-- A new link (or the open one with the same note and group). The group is needed: staff pick it every time.
CREATE FUNCTION public.host_upload_link_create(p_record uuid, p_note text, p_target text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; l public.host_upload_links; v_note text := public.ops_one_line(p_note);
        v_grp text := split_part(COALESCE(p_target, ''), ':', 1); v_sub text := NULLIF(split_part(COALESCE(p_target, ''), ':', 2), '');
        v_code text; v_open integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO r FROM public.crm_records x WHERE x.id = p_record AND x.deleted_at IS NULL AND x.pipeline = 'hosts';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF v_grp = '' THEN RAISE EXCEPTION 'pick_group: Pick where the files go.' USING ERRCODE = '22023'; END IF;
  IF v_grp NOT IN ('brand_assets','documents','to_sort') OR (v_grp = 'brand_assets') <> (v_sub IS NOT NULL)
     OR (v_sub IS NOT NULL AND v_sub NOT IN ('logo','photos','menu')) THEN
    RAISE EXCEPTION 'pick_group: Pick Brand assets › Logo, Photos or Menu and prices, Documents or To sort.' USING ERRCODE = '22023';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 140 THEN
    RAISE EXCEPTION 'invalid_note: Keep the note to 140 characters.' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.crm_records x WHERE x.id = r.id FOR UPDATE;  -- one create at a time per card (the cap)
  SELECT * INTO l FROM public.host_upload_links x
   WHERE x.record_id = r.id AND x.stopped_at IS NULL AND x.expires_at > now()
     AND lower(COALESCE(x.note, '')) = lower(COALESCE(v_note, '')) AND x.grp = v_grp AND x.sub_label IS NOT DISTINCT FROM v_sub
   ORDER BY x.created_at DESC LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('link', public.host_upload_link_json(l), 'url', public.host_upload_link_url(l.link_code), 'existing', true);
  END IF;
  SELECT count(*) INTO v_open FROM public.host_upload_links x WHERE x.record_id = r.id AND x.stopped_at IS NULL AND x.expires_at > now();
  IF v_open >= 5 THEN
    RAISE EXCEPTION 'too_many_links: This card has 5 open upload links. Stop one first.' USING ERRCODE = '22023';
  END IF;
  v_code := public.setup_code_new();
  INSERT INTO public.host_upload_links (record_id, code_sha256, link_code, note, grp, sub_label, created_by, expires_at)
  VALUES (r.id, encode(extensions.digest(v_code, 'sha256'), 'hex'), v_code, v_note, v_grp, v_sub, v.actor_email, now() + interval '30 days')
  RETURNING * INTO l;
  PERFORM public.host_library_note(r.id, v.actor_email, v.via,
    format('Made an upload link%s. Files go to %s.', CASE WHEN v_note IS NOT NULL THEN ' "' || v_note || '"' ELSE '' END,
           public.host_library_group_words(v_grp, v_sub)));
  RETURN jsonb_build_object('link', public.host_upload_link_json(l), 'url', public.host_upload_link_url(v_code), 'existing', false);
END;
$$;

-- The card's links: open first, then the last 10 stopped or expired.
CREATE FUNCTION public.host_upload_links(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF NOT EXISTS (SELECT 1 FROM public.crm_records x WHERE x.id = p_record AND x.deleted_at IS NULL AND x.pipeline = 'hosts') THEN
    RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object(
    'open', COALESCE((SELECT jsonb_agg(public.host_upload_link_json(l) ORDER BY l.created_at DESC)
                        FROM public.host_upload_links l WHERE l.record_id = p_record AND l.stopped_at IS NULL AND l.expires_at > now()), '[]'::jsonb),
    'closed', COALESCE((SELECT jsonb_agg(public.host_upload_link_json(x) ORDER BY COALESCE(x.stopped_at, x.expires_at) DESC)
                          FROM (SELECT l.* FROM public.host_upload_links l
                                 WHERE l.record_id = p_record AND (l.stopped_at IS NOT NULL OR l.expires_at <= now())
                                 ORDER BY COALESCE(l.stopped_at, l.expires_at) DESC LIMIT 10) x), '[]'::jsonb),
    'max_open', 5);
END;
$$;

-- Stop a link at once. Files already sent stay.
CREATE FUNCTION public.host_upload_link_stop(p_id uuid, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; l public.host_upload_links;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO l FROM public.host_upload_links x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That upload link is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF l.stopped_at IS NULL THEN
    UPDATE public.host_upload_links SET stopped_at = now(), stopped_by = v.actor_email,
           stop_reason = left(public.ops_one_line(p_reason), 200) WHERE id = l.id RETURNING * INTO l;
    PERFORM public.host_library_note(l.record_id, v.actor_email, v.via,
      format('Stopped the upload link%s. %s file%s came by it.', CASE WHEN l.note IS NOT NULL THEN ' "' || l.note || '"' ELSE '' END,
             l.files_count, CASE WHEN l.files_count = 1 THEN '' ELSE 's' END));
  END IF;
  RETURN public.host_upload_link_json(l);
END;
$$;

-- ───────────────────────────── the host page (service role, host-setup-upload) ─────────────────────────────
-- What the page shows: the business, the asker's first name, the note, the limits, the expiry. Opening counts.
CREATE FUNCTION public.host_upload_link_get(p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE l public.host_upload_links; k jsonb;
BEGIN
  l := public.host_upload_link_by_hash(p_hash, false);
  UPDATE public.host_upload_links SET first_opened_at = COALESCE(first_opened_at, now()), last_opened_at = now()
   WHERE id = l.id RETURNING * INTO l;
  k := public.setup_card_tokens(l.record_id);
  RETURN jsonb_build_object(
    'version', 'upload', 'business', COALESCE(NULLIF(k->>'business', ''), 'your business'),
    'asker_first_name', NULLIF(split_part(btrim(COALESCE(public.ops_name(l.created_by), '')), ' ', 1), ''),
    'note', l.note, 'expires_at', l.expires_at,
    'limits', jsonb_build_object('image', public.host_library_max_bytes('image'), 'video', public.host_library_max_bytes('video'),
                                 'audio', public.host_library_max_bytes('audio'), 'document', public.host_library_max_bytes('document')));
END;
$$;

-- One file: a host_files row in the link's group; the function signs the upload (and the thumbnail beside it).
CREATE FUNCTION public.host_upload_file_add(p_hash text, p_name text, p_mime text, p_size bigint, p_has_thumb boolean DEFAULT false,
                                            p_batch uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE l public.host_upload_links; v_mime text := lower(split_part(btrim(COALESCE(p_mime, '')), ';', 1)); v_kind text;
        v_name text := public.ops_one_line(p_name); v_id uuid := gen_random_uuid(); f public.host_files;
BEGIN
  l := public.host_upload_link_by_hash(p_hash, true);
  v_kind := public.host_library_kind(v_mime);
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'invalid_file: Send a picture, a video, a PDF or an Office file.' USING ERRCODE = '22023';
  END IF;
  IF p_size IS NULL OR p_size < 1 THEN RAISE EXCEPTION 'invalid_file: That file is empty.' USING ERRCODE = '22023'; END IF;
  IF p_size > public.host_library_max_bytes(v_kind) THEN
    RAISE EXCEPTION 'file_too_big: %', CASE v_kind WHEN 'image' THEN 'A picture can be up to 15 MB.' WHEN 'video' THEN 'A video can be up to 100 MB.'
                                                  ELSE 'A file can be up to 25 MB.' END USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.host_files x WHERE x.upload_token_sha256 = l.code_sha256) >= 500 THEN
    RAISE EXCEPTION 'too_many_files: We have enough files on this link. Ask us for a new one.' USING ERRCODE = '22023';
  END IF;
  IF v_name IS NULL OR char_length(v_name) > 200 THEN v_name := 'File from the upload link'; END IF;
  INSERT INTO public.host_files (id, record_id, grp, sub_label, kind, name, mime, size_bytes, bucket, storage_path, thumb_path,
                                 source, upload_token_sha256, added_by, added_via)
  VALUES (v_id, l.record_id, l.grp, l.sub_label, v_kind, v_name, v_mime, p_size, 'host-library',
          'r/' || l.record_id || '/' || v_id || '/source',
          CASE WHEN COALESCE(p_has_thumb, false) AND v_kind IN ('image','video') THEN 'r/' || l.record_id || '/' || v_id || '/thumb.jpg' END,
          'drop_link', l.code_sha256, 'host-upload@usemingla.com', 'drop_link')
  RETURNING * INTO f;
  IF p_batch IS NOT NULL THEN
    INSERT INTO public.host_upload_batches (link_id, batch) VALUES (l.id, p_batch) ON CONFLICT DO NOTHING;
  END IF;
  RETURN jsonb_build_object('file_id', f.id, 'bucket', 'host-library', 'path', f.storage_path, 'thumb_path', f.thumb_path,
                            'max_bytes', public.host_library_max_bytes(v_kind));
END;
$$;

-- The bytes are in at the size we were told: the file counts, the link renews to 30 days, the batch grows and its
-- Next up item is raised (first file) or its count updated.
CREATE FUNCTION public.host_upload_file_done(p_hash text, p_file uuid, p_batch uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE l public.host_upload_links; f public.host_files; v_bytes bigint; b public.host_upload_batches; v_alert uuid;
BEGIN
  l := public.host_upload_link_by_hash(p_hash, true);
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_file AND x.record_id = l.record_id AND x.upload_token_sha256 = l.code_sha256
     AND x.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That upload is not on this link.' USING ERRCODE = 'P0002'; END IF;
  IF f.uploaded_at IS NOT NULL THEN
    RETURN jsonb_build_object('file_id', f.id, 'done', true, 'files', l.files_count);
  END IF;
  v_bytes := public.host_file_object_bytes(f.bucket, f.storage_path);
  IF v_bytes IS NULL OR v_bytes <> f.size_bytes THEN
    RAISE EXCEPTION 'not_uploaded: The file did not finish uploading. Try again.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.host_files SET uploaded_at = now(),
         thumb_path = CASE WHEN thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', thumb_path) IS NULL THEN NULL ELSE thumb_path END
   WHERE id = f.id;
  UPDATE public.host_upload_links SET files_count = files_count + 1, bytes = bytes + f.size_bytes, last_upload_at = now(),
         expires_at = GREATEST(expires_at, now() + interval '30 days')
   WHERE id = l.id RETURNING * INTO l;
  IF p_batch IS NOT NULL THEN
    INSERT INTO public.host_upload_batches AS x (link_id, batch, files, bytes) VALUES (l.id, p_batch, 1, f.size_bytes)
    ON CONFLICT (link_id, batch) DO UPDATE SET files = x.files + 1, bytes = x.bytes + EXCLUDED.bytes
    RETURNING * INTO b;
    IF b.alert_id IS NULL THEN
      v_alert := public.crm_4847_alert_raise(l.record_id, 'hosts', 'task', public.host_upload_batch_title(l, b.files), now() + interval '24 hours',
                   'upload_link:' || l.id || ':' || p_batch,
                   jsonb_build_object('verb', 'open', 'source', 'upload_link', 'link_id', l.id, 'batch', p_batch));
      UPDATE public.host_upload_batches SET alert_id = v_alert WHERE link_id = l.id AND batch = p_batch;
    ELSE
      UPDATE public.crm_alerts SET title = public.host_upload_batch_title(l, b.files) WHERE id = b.alert_id AND cleared_at IS NULL;
    END IF;
  END IF;
  RETURN jsonb_build_object('file_id', f.id, 'done', true, 'files', l.files_count);
END;
$$;

-- The page finished a batch: one History line and one push to the card's followers (once per batch).
CREATE FUNCTION public.host_upload_batch_sent(p_hash text, p_batch uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE l public.host_upload_links; b public.host_upload_batches; v_title text; v_told text[]; k jsonb; v_who text;
BEGIN
  l := public.host_upload_link_by_hash(p_hash, true);
  SELECT * INTO b FROM public.host_upload_batches x WHERE x.link_id = l.id AND x.batch = p_batch FOR UPDATE;
  IF NOT FOUND OR b.files = 0 THEN RETURN jsonb_build_object('files', 0, 'told', 0); END IF;
  IF b.notified_at IS NOT NULL THEN RETURN jsonb_build_object('files', b.files, 'told', cardinality(b.told)); END IF;
  k := public.setup_card_tokens(l.record_id);
  v_who := COALESCE(NULLIF(k->>'first_name', ''), NULLIF(k->>'business', ''), 'The host');
  PERFORM public.host_library_note(l.record_id, NULL, 'system',
    format('%s sent %s file%s through the upload link%s. They are in %s.', v_who, b.files, CASE WHEN b.files = 1 THEN '' ELSE 's' END,
           CASE WHEN l.note IS NOT NULL THEN ' "' || l.note || '"' ELSE '' END, public.host_library_group_words(l.grp, l.sub_label)));
  v_title := public.host_upload_batch_title(l, b.files);
  IF b.alert_id IS NOT NULL THEN
    v_told := public.crm_4847_alert_notify(b.alert_id, public.host_upload_followers(l.record_id), v_title,
                format('%s sent %s file%s to %s.', v_who, b.files, CASE WHEN b.files = 1 THEN '' ELSE 's' END,
                       public.host_library_group_words(l.grp, l.sub_label)));
  END IF;
  UPDATE public.host_upload_batches SET notified_at = now(), told = COALESCE(v_told, ARRAY[]::text[])
   WHERE link_id = l.id AND batch = p_batch;
  RETURN jsonb_build_object('files', b.files, 'told', cardinality(COALESCE(v_told, ARRAY[]::text[])));
END;
$$;

-- ───────────────────────────── the library says which link a file came by ─────────────────────────────
-- Copied from 20290115094847_issue_4847_m30_host_library.sql; #4847 M34: 'link_note' (the upload link's note).
CREATE OR REPLACE FUNCTION public.host_file_json(f public.host_files, p_record uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', f.id, 'record_id', f.record_id, 'brand_id', f.brand_id,
    'brand_name', (SELECT b.name FROM public.brands b WHERE b.id = f.brand_id),
    'group', f.grp, 'sub_label', f.sub_label, 'kind', o.kind, 'name', f.name, 'mime', o.mime, 'size_bytes', o.size_bytes,
    'url', f.url, 'width', o.width, 'height', o.height, 'duration_ms', o.duration_ms,
    'has_thumb', o.thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', o.thumb_path) IS NOT NULL,
    'source', f.source, 'copy_of', f.copy_of,
    'link_note', CASE WHEN f.source = 'drop_link' THEN (SELECT l.note FROM public.host_upload_links l WHERE l.code_sha256 = f.upload_token_sha256) END,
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
CREATE INDEX IF NOT EXISTS host_files_by_upload_token ON public.host_files (upload_token_sha256) WHERE upload_token_sha256 IS NOT NULL;

-- ───────────────────────────── grants ─────────────────────────────
DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.host_upload_link_state(public.host_upload_links)', 'public.host_upload_link_json(public.host_upload_links)',
    'public.host_upload_followers(uuid)', 'public.host_upload_link_by_hash(text,boolean)',
    'public.host_upload_batch_title(public.host_upload_links,integer)',
    'public.host_upload_link_get(text)', 'public.host_upload_file_add(text,text,text,bigint,boolean,uuid)',
    'public.host_upload_file_done(text,uuid,uuid)', 'public.host_upload_batch_sent(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  EXECUTE 'REVOKE ALL ON FUNCTION public.host_upload_link_url(text) FROM PUBLIC, anon';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.host_upload_link_url(text) TO authenticated, service_role';
  FOREACH f IN ARRAY ARRAY['public.host_upload_link_create(uuid,text,text)', 'public.host_upload_links(uuid)',
                           'public.host_upload_link_stop(uuid,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;
-- host_file_json keeps M30's grants (service_role only).

COMMIT;
