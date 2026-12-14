-- #4847 M37: importing hosts' files from the Mingla Shared Drive into the host library (spec Part 1 sections D and E;
-- Seth's confirmed rules on #4847, 12 Dec 2026).
--
--   1. Dry run. The brand-group-files function reads the Shared Drive's "host details" folder READ-ONLY (a token with
--      the drive.readonly scope only; it never writes, moves, renames or deletes anything on Drive), and puts one row
--      per host folder here with its files, sizes and subfolders. Each folder gets a proposed host card:
--        same_folder   the folder is a brand group's own host folder (brand_group_drive_bindings) and exactly one host
--                      card is on that brand;
--        same_name     the folder's name is a host card's name or business, or the name of a brand a card is on;
--        none          no card, or more than one (each is listed as a conflict and the folder waits for a person).
--      The run also counts the Brand group chat files still on Drive (brand_group_files.provider = 'drive').
--   2. Review (Admin, Work › Library › Import from Drive). Staff decide each folder: Match (the proposed card or one they
--      pick), or Skip. "Match all sure ones" matches only same_folder rows. Nothing is copied before a person matched it.
--   3. Copy, per matched folder (the function): each file is downloaded from Drive (a read), checked, stored in
--      host-library and becomes a host_files row (source drive_import) in the group its subfolder says; contracts and
--      agreements are never copied (they stay in Drive, linked from the library); Google Docs, Sheets and Slides are
--      exported as PDF. The card's brand's Brand group chat files still on Drive (the brand the folder belongs to, else the card's main brand) are
--      copied as library files too
--      (provider_file_id is kept for rollback). Copying is idempotent per Drive file.
--
--   Tables (service role only): host_library_import_runs, host_library_import_folders, host_library_import_files.
--   Service RPCs: host_library_import_run_start, _folder_put, _run_finish, _copy_claim, _file_prepare, _file_done,
--     _chat_prepare, _chat_done, _copy_done.
--   Staff RPCs (crm_ctx()): host_library_import_batch, host_library_import_decide, host_library_import_match_sure,
--     host_library_import_card_search.
--
--   ops_settings.storage.drive_import  where the host-details folder is and which Workspace user the import reads as (domain-wide
--                            delegation on the existing service account): {subject, shared_drive_id, host_details_folder_id}.
--                            A DB setting, not a secret; empty values fall back to the Drive credential bundle's folder.
--
-- MINGLA-INVARIANT: I-DRIVE-IMPORT-NEEDS-A-PERSON | issue #4847 | host_library_import_copy_claim hands out files only for a
--   folder a person matched (decision 'match', decided_by set); contracts are never handed out. Test:
--   issue_4847_upload_links.implementor.pg17.test.sql.
--
-- Probe M37:
--   before: select to_regclass('public.host_library_import_runs');  -- NULL
--   after:  select count(*) from public.host_library_import_runs;    -- 0
-- Rollback: UPDATE ops_settings SET value = value - 'drive_import' WHERE key = 'storage'; DROP every function named host_library_import_*; DROP TABLE host_library_import_files,
--   host_library_import_folders, host_library_import_runs. Copied files are host_files rows with source drive_import
--   (archive them in Admin); chat files copied back: UPDATE brand_group_files SET provider = 'drive' for their ids.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.host_library_import_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_by  text NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  state       text NOT NULL DEFAULT 'running',
  error       text,
  CONSTRAINT host_library_import_runs_state_check CHECK (state IN ('running','done','failed')),
  CONSTRAINT host_library_import_runs_error_check CHECK (error IS NULL OR char_length(error) <= 300)
);

CREATE TABLE public.host_library_import_folders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id           uuid NOT NULL REFERENCES public.host_library_import_runs(id) ON DELETE CASCADE,
  drive_id         text NOT NULL,
  name             text NOT NULL,
  files            integer NOT NULL DEFAULT 0,
  bytes            bigint NOT NULL DEFAULT 0,
  copy_files       integer NOT NULL DEFAULT 0,
  copy_bytes       bigint NOT NULL DEFAULT 0,
  contract_files   integer NOT NULL DEFAULT 0,
  subfolders       jsonb NOT NULL DEFAULT '[]'::jsonb,
  binding_brand_id uuid REFERENCES public.brands(id) ON DELETE SET NULL,
  proposed_record  uuid REFERENCES public.crm_records(id) ON DELETE SET NULL,
  confidence       text NOT NULL DEFAULT 'none',
  conflicts        jsonb NOT NULL DEFAULT '[]'::jsonb,
  decision         text NOT NULL DEFAULT 'pending',
  record_id        uuid REFERENCES public.crm_records(id) ON DELETE SET NULL,
  decided_by       text,
  decided_at       timestamptz,
  copy_state       text,
  copied_files     integer NOT NULL DEFAULT 0,
  copied_at        timestamptz,
  copy_error       text,
  CONSTRAINT host_library_import_folders_one UNIQUE (run_id, drive_id),
  CONSTRAINT host_library_import_folders_conf_check CHECK (confidence IN ('same_folder','same_name','none')),
  CONSTRAINT host_library_import_folders_decision_check CHECK (decision IN ('pending','match','skip')),
  CONSTRAINT host_library_import_folders_match_check CHECK (decision <> 'match' OR (record_id IS NOT NULL AND decided_by IS NOT NULL)),
  CONSTRAINT host_library_import_folders_copy_check CHECK (copy_state IS NULL OR copy_state IN ('copying','copied','failed')),
  CONSTRAINT host_library_import_folders_name_check CHECK (char_length(name) BETWEEN 1 AND 300)
);
CREATE INDEX host_library_import_folders_by_run ON public.host_library_import_folders (run_id, name);

CREATE TABLE public.host_library_import_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  folder_id    uuid NOT NULL REFERENCES public.host_library_import_folders(id) ON DELETE CASCADE,
  drive_id     text NOT NULL,
  name         text NOT NULL,
  mime         text,
  size_bytes   bigint,
  modified_at  timestamptz,
  subpath      text NOT NULL DEFAULT '',
  treat        text NOT NULL,
  export_mime  text,
  skip_reason  text,
  state        text NOT NULL DEFAULT 'pending',
  host_file_id uuid REFERENCES public.host_files(id) ON DELETE SET NULL,
  error        text,
  CONSTRAINT host_library_import_files_one UNIQUE (folder_id, drive_id),
  CONSTRAINT host_library_import_files_treat_check CHECK (treat IN ('logo','photos','menu','documents','contract','skip')),
  CONSTRAINT host_library_import_files_state_check CHECK (state IN ('pending','copied','failed','skipped'))
);

ALTER TABLE public.host_library_import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.host_library_import_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.host_library_import_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.host_library_import_runs, public.host_library_import_folders, public.host_library_import_files FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.host_library_import_runs, public.host_library_import_folders, public.host_library_import_files TO service_role;
COMMENT ON TABLE public.host_library_import_folders IS
  'Issue #4847 M37. One Drive host-details folder from a dry run: its files, the proposed host card and why, and the person''s decision. Files are copied only after a person matched the folder; Drive is only ever read.';

-- The Drive import's folder and account live in the storage setting (ops_settings.storage.drive_import).
UPDATE public.ops_settings
   SET value = value || jsonb_build_object('drive_import', COALESCE(value->'drive_import',
                 jsonb_build_object('subject', NULL, 'shared_drive_id', NULL, 'host_details_folder_id', NULL)))
 WHERE key = 'storage';

-- ───────────────────────────── helpers ─────────────────────────────
-- A name for matching: lower case, letters and digits only.
CREATE FUNCTION public.host_library_name_key(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT NULLIF(regexp_replace(lower(normalize(COALESCE(p, ''), NFKD)), '[^a-z0-9]+', '', 'g'), '') $$;

-- How a file is treated, by its subfolder and name: contracts stay in Drive; logos, photos and menus are Brand assets.
CREATE FUNCTION public.host_library_import_treat(p_subpath text, p_name text, p_mime text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    -- Whole words only ("Standard menu" is not an NDA).
    WHEN lower(COALESCE(p_subpath, '') || '/' || COALESCE(p_name, '')) ~ '(^|[^a-z])(contracts?|agreements?|signed|nda|invoices?|terms)([^a-z]|$)' THEN 'contract'
    WHEN p_mime IS NULL THEN 'skip'
    WHEN p_mime LIKE 'application/vnd.google-apps.%' AND p_mime NOT IN ('application/vnd.google-apps.document',
         'application/vnd.google-apps.spreadsheet','application/vnd.google-apps.presentation') THEN 'skip'
    WHEN lower(COALESCE(p_subpath, '') || '/' || COALESCE(p_name, '')) ~ 'logo' AND p_mime LIKE 'image/%' THEN 'logo'
    WHEN lower(COALESCE(p_subpath, '') || '/' || COALESCE(p_name, '')) ~ '(menu|price)' THEN 'menu'
    WHEN p_mime LIKE 'image/%' OR p_mime LIKE 'video/%' THEN 'photos'
    ELSE 'documents' END
$$;

-- The host cards on a brand (linked, legacy brand_id, or the team of their account).
CREATE FUNCTION public.host_library_import_brand_cards(p_brand uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(DISTINCT c.id), ARRAY[]::uuid[]) FROM public.crm_records c
   WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL
     AND (c.brand_id = p_brand OR EXISTS (SELECT 1 FROM public.crm_record_links l WHERE l.record_id = c.id AND l.kind = 'brand'
                                            AND l.brand_id = p_brand AND l.removed_at IS NULL))
$$;

CREATE FUNCTION public.host_library_import_card_json(p_record uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('record_id', r.id, 'name', r.name, 'person_known', r.person_known, 'stage', r.stage,
           'business', public.crm_4847_business_line(r.name,
             COALESCE((SELECT l.brand_id FROM public.crm_record_links l WHERE l.record_id = r.id AND l.kind = 'brand' AND l.is_main AND l.removed_at IS NULL), r.brand_id),
             (SELECT l.place_id FROM public.crm_record_links l WHERE l.record_id = r.id AND l.kind = 'place' AND l.is_main AND l.removed_at IS NULL),
             r.business_name))
    FROM public.crm_records r WHERE r.id = p_record
$$;

-- The brands whose Brand group chat files go with a folder: the brand the folder belongs to (its brand group binding),
-- else the matched (or proposed) card's main brand. Never every brand the card's account is on.
CREATE FUNCTION public.host_library_import_folder_brands(x public.host_library_import_folders) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN x.binding_brand_id IS NOT NULL THEN ARRAY[x.binding_brand_id]
              WHEN public.setup_main_brand(COALESCE(x.record_id, x.proposed_record)) IS NOT NULL
                THEN ARRAY[public.setup_main_brand(COALESCE(x.record_id, x.proposed_record))]
              ELSE ARRAY[]::uuid[] END
$$;

-- Chat files still on Drive for those brands.
CREATE FUNCTION public.host_library_import_chat(p_brands uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('files', count(*), 'bytes', COALESCE(sum(g.verified_size_bytes), 0))
    FROM public.brand_group_files g
   WHERE g.brand_id = ANY (COALESCE(p_brands, ARRAY[]::uuid[]))
     AND g.provider = 'drive' AND g.state = 'ready' AND g.provider_file_id IS NOT NULL
$$;

CREATE FUNCTION public.host_library_import_folder_json(x public.host_library_import_folders) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', x.id, 'name', x.name, 'files', x.files, 'bytes', x.bytes, 'copy_files', x.copy_files, 'copy_bytes', x.copy_bytes,
    'contract_files', x.contract_files, 'subfolders', x.subfolders, 'confidence', x.confidence, 'conflicts', x.conflicts,
    'proposed', CASE WHEN x.proposed_record IS NOT NULL THEN public.host_library_import_card_json(x.proposed_record) END,
    'decision', x.decision, 'card', CASE WHEN x.record_id IS NOT NULL THEN public.host_library_import_card_json(x.record_id) END,
    'decided_by_name', CASE WHEN x.decided_by IS NOT NULL THEN public.ops_name(x.decided_by) END, 'decided_at', x.decided_at,
    'chat', public.host_library_import_chat(public.host_library_import_folder_brands(x)),
    'copy_state', x.copy_state, 'copied_files', x.copied_files, 'copied_at', x.copied_at, 'copy_error', x.copy_error,
    'drive_url', 'https://drive.google.com/drive/folders/' || x.drive_id)
$$;

-- ───────────────────────────── the dry run (service role) ─────────────────────────────
CREATE FUNCTION public.host_library_import_run_start(p_by text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid;
BEGIN
  UPDATE public.host_library_import_runs SET state = 'failed', finished_at = now(), error = 'Stopped: it did not finish within 30 minutes.'
   WHERE state = 'running' AND started_at < now() - interval '30 minutes';
  IF EXISTS (SELECT 1 FROM public.host_library_import_runs WHERE state = 'running') THEN
    RAISE EXCEPTION 'busy: A dry run is already going. Wait for it to finish.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.host_library_import_runs (started_by) VALUES (lower(btrim(COALESCE(p_by, 'system@usemingla.com')))) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- One host folder with its files ({drive_id, name, files: [{drive_id, name, mime, size, modified, subpath}]}). The
-- proposed card and the conflicts are worked out here. A decision made on the same Drive folder in an earlier run is
-- carried over.
CREATE FUNCTION public.host_library_import_folder_put(p_run uuid, p_folder jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE x public.host_library_import_folders; v_drive text := btrim(COALESCE(p_folder->>'drive_id', '')); v_name text;
        v_brand uuid; v_cards uuid[]; v_key text; v_conf text := 'none'; v_prop uuid; v_conflicts jsonb := '[]'::jsonb; e jsonb;
        prev public.host_library_import_folders;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.host_library_import_runs r WHERE r.id = p_run AND r.state = 'running') THEN
    RAISE EXCEPTION 'not_found: That dry run is not going.' USING ERRCODE = 'P0002';
  END IF;
  IF v_drive !~ '^[A-Za-z0-9_-]{8,200}$' THEN RAISE EXCEPTION 'invalid_folder: bad Drive id' USING ERRCODE = '22023'; END IF;
  v_name := left(COALESCE(public.ops_one_line(p_folder->>'name'), 'Untitled folder'), 300);
  -- (a) a brand group's own host folder.
  SELECT d.brand_id INTO v_brand FROM public.brand_group_drive_bindings d WHERE d.host_folder_id = v_drive LIMIT 1;
  IF v_brand IS NOT NULL THEN
    v_cards := public.host_library_import_brand_cards(v_brand);
    IF cardinality(v_cards) = 1 THEN v_conf := 'same_folder'; v_prop := v_cards[1];
    ELSIF cardinality(v_cards) > 1 THEN
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('words', format('%s host cards are on this brand. Pick one.', cardinality(v_cards)),
                       'cards', (SELECT jsonb_agg(public.host_library_import_card_json(c)) FROM unnest(v_cards) c)));
    ELSE
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('words', 'The brand has no host card yet.'));
    END IF;
  END IF;
  -- (b) the same name as a card, its business, or a brand it is on.
  IF v_prop IS NULL AND jsonb_array_length(v_conflicts) = 0 THEN
    v_key := public.host_library_name_key(v_name);
    SELECT COALESCE(array_agg(DISTINCT c.id), ARRAY[]::uuid[]) INTO v_cards
      FROM public.crm_records c
     WHERE v_key IS NOT NULL AND c.pipeline = 'hosts' AND c.deleted_at IS NULL
       AND (public.host_library_name_key(c.name) = v_key OR public.host_library_name_key(c.business_name) = v_key
            OR EXISTS (SELECT 1 FROM public.brands b WHERE b.id = ANY (public.host_library_brands(c.id)) AND public.host_library_name_key(b.name) = v_key));
    IF cardinality(v_cards) = 1 THEN v_conf := 'same_name'; v_prop := v_cards[1];
    ELSIF cardinality(v_cards) > 1 THEN
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('words', format('%s host cards have this name. Pick one.', cardinality(v_cards)),
                       'cards', (SELECT jsonb_agg(public.host_library_import_card_json(c)) FROM unnest(v_cards) c)));
    END IF;
  END IF;
  INSERT INTO public.host_library_import_folders (run_id, drive_id, name, binding_brand_id, proposed_record, confidence, conflicts)
  VALUES (p_run, v_drive, v_name, v_brand, v_prop, v_conf, v_conflicts)
  ON CONFLICT (run_id, drive_id) DO UPDATE SET name = EXCLUDED.name
  RETURNING * INTO x;
  FOR e IN SELECT y FROM jsonb_array_elements(COALESCE(p_folder->'files', '[]'::jsonb)) y LOOP
    CONTINUE WHEN COALESCE(e->>'drive_id', '') !~ '^[A-Za-z0-9_-]{8,200}$';
    INSERT INTO public.host_library_import_files (folder_id, drive_id, name, mime, size_bytes, modified_at, subpath, treat, export_mime, skip_reason, state)
    SELECT x.id, e->>'drive_id', left(COALESCE(public.ops_one_line(e->>'name'), 'file'), 200), NULLIF(e->>'mime', ''),
           CASE WHEN (e->>'size') ~ '^[0-9]{1,15}$' THEN (e->>'size')::bigint END,
           CASE WHEN (e->>'modified') ~ '^\d{4}-\d\d-\d\dT' THEN (e->>'modified')::timestamptz END,
           left(COALESCE(e->>'subpath', ''), 500), t.treat,
           CASE e->>'mime' WHEN 'application/vnd.google-apps.document' THEN 'application/pdf'
                           WHEN 'application/vnd.google-apps.spreadsheet' THEN 'application/pdf'
                           WHEN 'application/vnd.google-apps.presentation' THEN 'application/pdf' END,
           CASE t.treat WHEN 'contract' THEN 'Contracts stay in Drive' WHEN 'skip' THEN 'A Drive type the library does not take' END,
           CASE WHEN t.treat IN ('contract','skip') THEN 'skipped' ELSE 'pending' END
      FROM (SELECT public.host_library_import_treat(e->>'subpath', e->>'name', NULLIF(e->>'mime', '')) AS treat) t
    ON CONFLICT (folder_id, drive_id) DO NOTHING;
  END LOOP;
  -- A Brand group chat file the old Drive path stored here is copied with the chat (as a Brand group file), not twice.
  UPDATE public.host_library_import_files f SET treat = 'skip', state = 'skipped',
         skip_reason = 'A Brand group chat file: it is copied with the chat'
   WHERE f.folder_id = x.id AND f.state = 'pending'
     AND EXISTS (SELECT 1 FROM public.brand_group_files g WHERE g.provider_file_id = f.drive_id);
  -- A file the library cannot take (type or size) is skipped with the reason.
  UPDATE public.host_library_import_files f SET treat = 'skip', state = 'skipped',
         skip_reason = CASE WHEN public.host_library_kind(COALESCE(f.export_mime, f.mime)) IS NULL THEN 'A type the library does not take'
                            ELSE 'Over the size the library takes' END
   WHERE f.folder_id = x.id AND f.state = 'pending'
     AND (public.host_library_kind(COALESCE(f.export_mime, f.mime)) IS NULL
          OR (f.export_mime IS NULL AND COALESCE(f.size_bytes, 0) > public.host_library_max_bytes(public.host_library_kind(f.mime))));
  UPDATE public.host_library_import_folders y SET
    files = s.files, bytes = s.bytes, copy_files = s.copy_files, copy_bytes = s.copy_bytes, contract_files = s.contracts,
    subfolders = s.subs
  FROM (SELECT count(*) AS files, COALESCE(sum(f.size_bytes), 0) AS bytes,
               count(*) FILTER (WHERE f.state = 'pending') AS copy_files,
               COALESCE(sum(f.size_bytes) FILTER (WHERE f.state = 'pending'), 0) AS copy_bytes,
               count(*) FILTER (WHERE f.treat = 'contract') AS contracts,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('name', z.sub, 'files', z.n, 'bytes', z.b, 'contracts', z.c) ORDER BY z.sub)
                           FROM (SELECT split_part(g.subpath, '/', 1) AS sub, count(*) AS n, COALESCE(sum(g.size_bytes), 0) AS b,
                                        count(*) FILTER (WHERE g.treat = 'contract') AS c
                                   FROM public.host_library_import_files g WHERE g.folder_id = x.id AND g.subpath <> '' GROUP BY 1) z), '[]'::jsonb) AS subs
          FROM public.host_library_import_files f WHERE f.folder_id = x.id) s
  WHERE y.id = x.id RETURNING * INTO x;
  -- Carry over a decision made on the same Drive folder in the run before.
  SELECT * INTO prev FROM public.host_library_import_folders p
   WHERE p.drive_id = v_drive AND p.run_id <> p_run AND p.decision <> 'pending' ORDER BY p.decided_at DESC NULLS LAST LIMIT 1;
  IF FOUND AND x.decision = 'pending' THEN
    UPDATE public.host_library_import_folders SET decision = prev.decision, record_id = prev.record_id, decided_by = prev.decided_by,
           decided_at = prev.decided_at, copy_state = prev.copy_state, copied_files = prev.copied_files, copied_at = prev.copied_at
     WHERE id = x.id RETURNING * INTO x;
  END IF;
  RETURN jsonb_build_object('id', x.id, 'files', x.files, 'confidence', x.confidence);
END;
$$;

CREATE FUNCTION public.host_library_import_run_finish(p_run uuid, p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE public.host_library_import_runs SET state = CASE WHEN p_error IS NULL THEN 'done' ELSE 'failed' END, finished_at = now(),
         error = left(p_error, 300)
   WHERE id = p_run AND state = 'running';
  RETURN jsonb_build_object('run_id', p_run, 'folders', (SELECT count(*) FROM public.host_library_import_folders f WHERE f.run_id = p_run));
END;
$$;

-- ───────────────────────────── review (staff) ─────────────────────────────
CREATE FUNCTION public.host_library_import_batch(p_run uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.host_library_import_runs;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO r FROM public.host_library_import_runs x WHERE (p_run IS NULL OR x.id = p_run) ORDER BY x.started_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('run', NULL, 'folders', '[]'::jsonb); END IF;
  RETURN jsonb_build_object(
    'run', jsonb_build_object('id', r.id, 'state', r.state, 'started_at', r.started_at, 'finished_at', r.finished_at,
                              'started_by_name', public.ops_name(r.started_by), 'error', r.error),
    'totals', (SELECT jsonb_build_object('folders', count(*), 'files', COALESCE(sum(f.files), 0), 'bytes', COALESCE(sum(f.bytes), 0),
                 'copy_files', COALESCE(sum(f.copy_files), 0), 'copy_bytes', COALESCE(sum(f.copy_bytes), 0),
                 'contract_files', COALESCE(sum(f.contract_files), 0),
                 'to_decide', count(*) FILTER (WHERE f.decision = 'pending'), 'matched', count(*) FILTER (WHERE f.decision = 'match'),
                 'skipped', count(*) FILTER (WHERE f.decision = 'skip'), 'sure', count(*) FILTER (WHERE f.decision = 'pending' AND f.confidence = 'same_folder'),
                 'same_name', count(*) FILTER (WHERE f.confidence = 'same_name'), 'no_match', count(*) FILTER (WHERE f.confidence = 'none'),
                 'conflicts', count(*) FILTER (WHERE jsonb_array_length(f.conflicts) > 0),
                 'matched_bytes', COALESCE(sum(f.copy_bytes) FILTER (WHERE f.decision = 'match' AND f.copy_state IS DISTINCT FROM 'copied'), 0),
                 'copied', count(*) FILTER (WHERE f.copy_state = 'copied'))
                 FROM public.host_library_import_folders f WHERE f.run_id = r.id),
    'chat', (SELECT jsonb_build_object('files', count(*), 'bytes', COALESCE(sum(g.verified_size_bytes), 0), 'brands', count(DISTINCT g.brand_id))
               FROM public.brand_group_files g WHERE g.provider = 'drive' AND g.state = 'ready' AND g.provider_file_id IS NOT NULL),
    'usage', public.host_library_meter(),
    'folders', COALESCE((SELECT jsonb_agg(public.host_library_import_folder_json(f)
                           ORDER BY CASE f.decision WHEN 'pending' THEN 0 WHEN 'match' THEN 1 ELSE 2 END,
                                    CASE f.confidence WHEN 'same_folder' THEN 0 WHEN 'same_name' THEN 1 ELSE 2 END, lower(f.name))
                           FROM public.host_library_import_folders f WHERE f.run_id = r.id), '[]'::jsonb));
END;
$$;

-- Match (to the proposed card, or one picked), Skip, or back to pending. A copied folder stays as it is.
CREATE FUNCTION public.host_library_import_decide(p_folder uuid, p_decision text, p_record uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; x public.host_library_import_folders; v_rec uuid;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO x FROM public.host_library_import_folders f WHERE f.id = p_folder FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That Drive folder is no longer in the batch.' USING ERRCODE = 'P0002'; END IF;
  IF x.copy_state IN ('copying','copied') THEN RAISE EXCEPTION 'already_copied: This folder was copied already.' USING ERRCODE = '22023'; END IF;
  IF p_decision NOT IN ('match','skip','pending') THEN RAISE EXCEPTION 'invalid_decision: Match, Skip or undo.' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'match' THEN
    v_rec := COALESCE(p_record, x.proposed_record);
    IF v_rec IS NULL OR NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = v_rec AND r.deleted_at IS NULL AND r.pipeline = 'hosts') THEN
      RAISE EXCEPTION 'pick_card: Pick the host card this folder belongs to.' USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.host_library_import_folders SET decision = p_decision, record_id = CASE WHEN p_decision = 'match' THEN v_rec END,
         decided_by = CASE WHEN p_decision = 'pending' THEN NULL ELSE v.actor_email END,
         decided_at = CASE WHEN p_decision = 'pending' THEN NULL ELSE now() END, copy_state = NULL, copy_error = NULL
   WHERE id = x.id RETURNING * INTO x;
  RETURN public.host_library_import_folder_json(x);
END;
$$;

CREATE FUNCTION public.host_library_import_match_sure(p_run uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_n integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  UPDATE public.host_library_import_folders SET decision = 'match', record_id = proposed_record, decided_by = v.actor_email, decided_at = now()
   WHERE run_id = p_run AND decision = 'pending' AND confidence = 'same_folder' AND proposed_record IS NOT NULL
     AND jsonb_array_length(conflicts) = 0;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('matched', v_n);
END;
$$;

CREATE FUNCTION public.host_library_import_card_search(p_query text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_q text := public.ops_one_line(p_query);
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_q IS NULL OR char_length(v_q) < 2 THEN RETURN '[]'::jsonb; END IF;
  RETURN COALESCE((SELECT jsonb_agg(public.host_library_import_card_json(c.id) ORDER BY lower(c.name))
                     FROM (SELECT r.id, r.name FROM public.crm_records r
                            WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL
                              AND (r.name ILIKE '%' || v_q || '%' OR r.business_name ILIKE '%' || v_q || '%'
                                   OR EXISTS (SELECT 1 FROM public.crm_record_links l JOIN public.brands b ON b.id = l.brand_id
                                               WHERE l.record_id = r.id AND l.kind = 'brand' AND l.removed_at IS NULL AND b.name ILIKE '%' || v_q || '%'))
                            ORDER BY lower(r.name) LIMIT 10) c), '[]'::jsonb);
END;
$$;

-- ───────────────────────────── copy (service role) ─────────────────────────────
-- A matched folder's files to copy, and its card's Brand group chat files still on Drive. Only a folder a person matched.
CREATE FUNCTION public.host_library_import_copy_claim(p_folder uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE x public.host_library_import_folders;
BEGIN
  SELECT * INTO x FROM public.host_library_import_folders f WHERE f.id = p_folder FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That Drive folder is no longer in the batch.' USING ERRCODE = 'P0002'; END IF;
  IF x.decision <> 'match' OR x.record_id IS NULL OR x.decided_by IS NULL THEN
    RAISE EXCEPTION 'not_matched: Match this folder to a host card first.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.host_library_import_folders SET copy_state = 'copying', copy_error = NULL WHERE id = x.id RETURNING * INTO x;
  RETURN jsonb_build_object('folder_id', x.id, 'record_id', x.record_id, 'name', x.name,
    'files', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'drive_id', f.drive_id, 'name', f.name, 'mime', f.mime,
                         'export_mime', f.export_mime, 'size_bytes', f.size_bytes, 'treat', f.treat) ORDER BY f.subpath, f.name)
                         FROM public.host_library_import_files f WHERE f.folder_id = x.id AND f.state IN ('pending','failed')
                          AND f.treat NOT IN ('contract','skip')), '[]'::jsonb),
    'chat', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'drive_id', g.provider_file_id, 'name', g.original_filename,
                        'mime', g.verified_mime, 'size_bytes', g.verified_size_bytes, 'brand_id', g.brand_id) ORDER BY g.created_at)
                        FROM public.brand_group_files g
                       WHERE g.brand_id = ANY (public.host_library_import_folder_brands(x)) AND g.provider = 'drive' AND g.state = 'ready'
                         AND g.provider_file_id IS NOT NULL), '[]'::jsonb));
END;
$$;

-- One Drive file becomes a library row (bytes not in yet). Idempotent: the same Drive file gives back its row.
CREATE FUNCTION public.host_library_import_file_prepare(p_file uuid, p_mime text, p_size bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE i public.host_library_import_files; x public.host_library_import_folders; h public.host_files; v_id uuid := gen_random_uuid();
        v_mime text := lower(split_part(btrim(COALESCE(p_mime, '')), ';', 1)); v_kind text;
BEGIN
  SELECT * INTO i FROM public.host_library_import_files f WHERE f.id = p_file FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: file' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO x FROM public.host_library_import_folders f WHERE f.id = i.folder_id;
  IF x.decision <> 'match' OR x.record_id IS NULL OR i.treat IN ('contract','skip') THEN
    RAISE EXCEPTION 'not_matched: Not a file to copy.' USING ERRCODE = '22023';
  END IF;
  IF i.host_file_id IS NOT NULL THEN
    SELECT * INTO h FROM public.host_files f WHERE f.id = i.host_file_id;
    IF FOUND THEN RETURN jsonb_build_object('host_file_id', h.id, 'bucket', h.bucket, 'path', h.storage_path, 'done', h.uploaded_at IS NOT NULL); END IF;
  END IF;
  v_kind := public.host_library_kind(v_mime);
  IF v_kind IS NULL THEN RAISE EXCEPTION 'invalid_file: A type the library does not take.' USING ERRCODE = '22023'; END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > public.host_library_max_bytes(v_kind) THEN
    RAISE EXCEPTION 'file_too_big: Over the size the library takes.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.host_files (id, record_id, grp, sub_label, kind, name, mime, size_bytes, bucket, storage_path, source, added_by, added_via)
  VALUES (v_id, x.record_id, CASE WHEN i.treat IN ('logo','photos','menu') THEN 'brand_assets' ELSE 'documents' END,
          CASE WHEN i.treat IN ('logo','photos','menu') THEN i.treat END, v_kind,
          CASE WHEN i.export_mime IS NOT NULL AND i.name !~* '\.pdf$' THEN left(i.name, 196) || '.pdf' ELSE i.name END,
          v_mime, p_size, 'host-library', 'r/' || x.record_id || '/' || v_id || '/source', 'drive_import', 'drive-import@usemingla.com', 'drive_import')
  RETURNING * INTO h;
  UPDATE public.host_library_import_files SET host_file_id = h.id WHERE id = i.id;
  RETURN jsonb_build_object('host_file_id', h.id, 'bucket', h.bucket, 'path', h.storage_path, 'done', false);
END;
$$;

-- The bytes are in (or the copy failed). A stored thumbnail (Drive's own) may sit beside it.
CREATE FUNCTION public.host_library_import_file_done(p_file uuid, p_ok boolean, p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE i public.host_library_import_files; h public.host_files; v_bytes bigint; v_thumb text;
BEGIN
  SELECT * INTO i FROM public.host_library_import_files f WHERE f.id = p_file FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: file' USING ERRCODE = 'P0002'; END IF;
  IF NOT COALESCE(p_ok, false) OR i.host_file_id IS NULL THEN
    UPDATE public.host_library_import_files SET state = 'failed', error = left(COALESCE(p_error, 'The copy failed.'), 300) WHERE id = i.id;
    RETURN jsonb_build_object('ok', false);
  END IF;
  SELECT * INTO h FROM public.host_files f WHERE f.id = i.host_file_id FOR UPDATE;
  v_bytes := public.host_file_object_bytes(h.bucket, h.storage_path);
  IF v_bytes IS NULL OR v_bytes <> h.size_bytes THEN
    UPDATE public.host_library_import_files SET state = 'failed', error = 'The bytes did not arrive.' WHERE id = i.id;
    RETURN jsonb_build_object('ok', false);
  END IF;
  v_thumb := 'r/' || h.record_id || '/' || h.id || '/thumb.jpg';
  UPDATE public.host_files SET uploaded_at = COALESCE(uploaded_at, now()),
         thumb_path = CASE WHEN public.host_file_object_bytes('host-library', v_thumb) IS NOT NULL THEN v_thumb ELSE thumb_path END
   WHERE id = h.id;
  UPDATE public.host_library_import_files SET state = 'copied', error = NULL WHERE id = i.id;
  RETURN jsonb_build_object('ok', true, 'host_file_id', h.id);
END;
$$;

-- A Brand group chat file still on Drive: its library row's path (the bytes go there), once.
CREATE FUNCTION public.host_library_import_chat_prepare(p_chat uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE g public.brand_group_files; v_id uuid;
BEGIN
  SELECT * INTO g FROM public.brand_group_files x WHERE x.id = p_chat FOR UPDATE;
  IF NOT FOUND OR g.state <> 'ready' OR g.provider <> 'drive' THEN RAISE EXCEPTION 'not_found: chat file' USING ERRCODE = 'P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.host_library_import_folders f
                  WHERE f.decision = 'match' AND f.decided_by IS NOT NULL AND g.brand_id = ANY (public.host_library_import_folder_brands(f))) THEN
    RAISE EXCEPTION 'not_matched: No matched folder covers this brand.' USING ERRCODE = '22023';
  END IF;
  v_id := COALESCE(g.host_file_id, gen_random_uuid());
  IF g.host_file_id IS NULL THEN UPDATE public.brand_group_files SET host_file_id = v_id, updated_at = now() WHERE id = g.id; END IF;
  RETURN jsonb_build_object('host_file_id', v_id, 'bucket', 'host-library', 'path', 'b/' || g.brand_id || '/' || v_id || '/source',
                            'thumb_path', 'b/' || g.brand_id || '/' || v_id || '/thumb.jpg');
END;
$$;

-- The chat file's bytes are in the library: its host_files row, and reads now come from the library (provider_file_id kept).
CREATE FUNCTION public.host_library_import_chat_done(p_chat uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE g public.brand_group_files; v_path text; v_thumb text; v_bytes bigint; v_mime text; v_kind text;
BEGIN
  SELECT * INTO g FROM public.brand_group_files x WHERE x.id = p_chat FOR UPDATE;
  IF NOT FOUND OR g.host_file_id IS NULL THEN RAISE EXCEPTION 'not_found: chat file' USING ERRCODE = 'P0002'; END IF;
  IF g.provider = 'supabase' THEN RETURN jsonb_build_object('ok', true, 'host_file_id', g.host_file_id); END IF;
  v_path := 'b/' || g.brand_id || '/' || g.host_file_id || '/source';
  v_thumb := 'b/' || g.brand_id || '/' || g.host_file_id || '/thumb.jpg';
  v_bytes := public.host_file_object_bytes('host-library', v_path);
  IF v_bytes IS NULL OR v_bytes <> COALESCE(g.verified_size_bytes, g.declared_size_bytes) THEN
    RAISE EXCEPTION 'not_uploaded: The bytes did not arrive.' USING ERRCODE = '22023';
  END IF;
  v_mime := lower(COALESCE(g.verified_mime, g.declared_mime, 'application/octet-stream'));
  v_kind := CASE WHEN v_mime LIKE 'image/%' THEN 'image' WHEN v_mime LIKE 'video/%' THEN 'video'
                 WHEN v_mime LIKE 'audio/%' THEN 'audio' ELSE 'document' END;
  INSERT INTO public.host_files (id, brand_id, grp, kind, name, mime, size_bytes, bucket, storage_path, thumb_path, width, height,
                                 duration_ms, source, brand_group_file_id, visibility, added_by, added_by_name, added_at, uploaded_at)
  VALUES (g.host_file_id, g.brand_id, 'brand_group', v_kind,
          left(COALESCE(NULLIF(public.ops_one_line(g.original_filename), ''), 'file'), 200), v_mime, v_bytes, 'host-library', v_path,
          CASE WHEN public.host_file_object_bytes('host-library', v_thumb) IS NOT NULL THEN v_thumb END,
          g.media_width, g.media_height, g.media_duration_ms, 'brand_group', g.id, 'brand',
          COALESCE((SELECT lower(btrim(u.email)) FROM auth.users u WHERE u.id = g.uploader_user_id), 'brand-group@usemingla.com'),
          (SELECT COALESCE(NULLIF(btrim(m.sender_display_name_snapshot), ''), 'A teammate') FROM public.messages m WHERE m.id = g.message_id),
          COALESCE(g.completed_at, g.created_at), now())
  ON CONFLICT (id) DO NOTHING;
  UPDATE public.brand_group_files SET provider = 'supabase', updated_at = now() WHERE id = g.id;
  RETURN jsonb_build_object('ok', true, 'host_file_id', g.host_file_id);
END;
$$;

-- The folder is done: counts, one History line on the card.
CREATE FUNCTION public.host_library_import_copy_done(p_folder uuid, p_chat integer DEFAULT 0, p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE x public.host_library_import_folders; v_n integer; v_failed integer;
BEGIN
  SELECT * INTO x FROM public.host_library_import_folders f WHERE f.id = p_folder FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: folder' USING ERRCODE = 'P0002'; END IF;
  SELECT count(*) FILTER (WHERE state = 'copied'), count(*) FILTER (WHERE state = 'failed') INTO v_n, v_failed
    FROM public.host_library_import_files WHERE folder_id = x.id;
  UPDATE public.host_library_import_folders SET copied_files = v_n,
         copy_state = CASE WHEN p_error IS NOT NULL OR v_failed > 0 THEN 'failed' ELSE 'copied' END,
         copied_at = CASE WHEN p_error IS NULL AND v_failed = 0 THEN now() END,
         copy_error = CASE WHEN p_error IS NOT NULL THEN left(p_error, 300) WHEN v_failed > 0 THEN format('%s file%s did not copy. Copy again to retry them.', v_failed, CASE WHEN v_failed = 1 THEN '' ELSE 's' END) END
   WHERE id = x.id RETURNING * INTO x;
  PERFORM public.host_library_note(x.record_id, NULL, 'system',
    format('Copied %s file%s from the Drive folder "%s"%s into the library. Contracts stay in Drive.', v_n, CASE WHEN v_n = 1 THEN '' ELSE 's' END, x.name,
           CASE WHEN COALESCE(p_chat, 0) > 0 THEN format(', and %s Brand group chat file%s', p_chat, CASE WHEN p_chat = 1 THEN '' ELSE 's' END) ELSE '' END));
  RETURN public.host_library_import_folder_json(x);
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.host_library_import_brand_cards(uuid)', 'public.host_library_import_card_json(uuid)', 'public.host_library_import_chat(uuid[])',
    'public.host_library_import_folder_brands(public.host_library_import_folders)',
    'public.host_library_import_folder_json(public.host_library_import_folders)', 'public.host_library_import_run_start(text)',
    'public.host_library_import_folder_put(uuid,jsonb)', 'public.host_library_import_run_finish(uuid,text)',
    'public.host_library_import_copy_claim(uuid)', 'public.host_library_import_file_prepare(uuid,text,bigint)',
    'public.host_library_import_file_done(uuid,boolean,text)', 'public.host_library_import_chat_prepare(uuid)',
    'public.host_library_import_chat_done(uuid)', 'public.host_library_import_copy_done(uuid,integer,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.host_library_name_key(text)', 'public.host_library_import_treat(text,text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.host_library_import_batch(uuid)', 'public.host_library_import_decide(uuid,text,uuid)',
                           'public.host_library_import_match_sure(uuid)', 'public.host_library_import_card_search(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;

COMMIT;
