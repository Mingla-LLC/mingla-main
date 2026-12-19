-- #4959 follow-up: the four audience writes answer a stale revision with PT409 (one HTTP 409), not 40001.
--
-- 20290302004959 raised 'stale_revision' with SQLSTATE 40001. PostgREST retries 40001 without limit (#4134),
-- so a stale save could loop. The bodies below are 20290302004959's, unchanged except ERRCODE '40001' ->
-- 'PT409'; the message text ('stale_revision' and its detail) is the same, so Admin's handling is unchanged.
-- Grants are restated as they were. 20290302004959 is already applied in production and is not edited.

CREATE OR REPLACE FUNCTION public.admin_audience_save(p_id uuid, p_expected_revision integer, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_row public.admin_audiences;
  v_old jsonb;
  v_kind text;
  v_name text;
  v_desc text;
  v_message text;
  v_goal_label text;
  v_group uuid;
  v_def jsonb;
  v_goal jsonb;
  v_action text;
  v_changed jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN RAISE EXCEPTION 'audience_payload_invalid' USING ERRCODE = '22023'; END IF;
  v_name := btrim(regexp_replace(COALESCE(p_payload ->> 'name', ''), '\s+', ' ', 'g'));
  IF char_length(v_name) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'audience_name_invalid' USING ERRCODE = '22023'; END IF;
  v_desc := btrim(COALESCE(p_payload ->> 'description', ''));
  IF char_length(v_desc) > 200 THEN RAISE EXCEPTION 'audience_description_invalid' USING ERRCODE = '22023'; END IF;
  v_message := btrim(COALESCE(p_payload ->> 'message', ''));
  IF char_length(v_message) > 500 THEN RAISE EXCEPTION 'audience_message_invalid' USING ERRCODE = '22023'; END IF;
  v_goal_label := NULLIF(btrim(COALESCE(p_payload ->> 'goal_label', '')), '');
  IF char_length(v_goal_label) > 60 THEN RAISE EXCEPTION 'audience_goal_label_invalid' USING ERRCODE = '22023'; END IF;
  v_def := public.admin_audience_definition_check(p_payload -> 'definition');
  v_goal := p_payload -> 'goal';
  IF v_goal IS NULL OR jsonb_typeof(v_goal) = 'null' OR public.admin_audience_filter_is_empty(v_goal) THEN
    v_goal := NULL;
  ELSE
    v_goal := public.admin_audience_filter_check(v_goal);
  END IF;

  IF p_id IS NULL THEN
    v_kind := p_payload ->> 'kind';
    IF v_kind IS NULL OR v_kind NOT IN ('play', 'audience') THEN RAISE EXCEPTION 'audience_kind_invalid' USING ERRCODE = '22023'; END IF;
  ELSE
    SELECT * INTO v_row FROM public.admin_audiences a WHERE a.id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'audience_not_found' USING ERRCODE = 'P0002'; END IF;
    IF v_row.revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'stale_revision' USING ERRCODE = 'PT409',
        DETAIL = jsonb_build_object('revision', v_row.revision, 'updated_by', COALESCE(v_row.updated_by, v_row.created_by),
                                    'updated_by_name', public.ops_name(COALESCE(v_row.updated_by, v_row.created_by)),
                                    'updated_at', v_row.updated_at)::text;
    END IF;
    IF v_row.archived_at IS NOT NULL THEN RAISE EXCEPTION 'audience_archived' USING ERRCODE = '22023'; END IF;
    v_kind := v_row.kind;
  END IF;

  IF v_kind = 'play' THEN
    IF COALESCE(p_payload ->> 'group_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR NOT EXISTS (SELECT 1 FROM public.admin_play_groups g WHERE g.id = (p_payload ->> 'group_id')::uuid) THEN
      RAISE EXCEPTION 'audience_group_invalid' USING ERRCODE = '22023';
    END IF;
    v_group := (p_payload ->> 'group_id')::uuid;
  ELSE
    v_group := NULL;
  END IF;

  BEGIN
    IF p_id IS NULL THEN
      INSERT INTO public.admin_audiences (kind, name, description, group_id, definition, goal, goal_label, message,
                                          created_by, updated_by)
      VALUES (v_kind, v_name, v_desc, v_group, v_def, v_goal, v_goal_label, v_message, v_actor, v_actor)
      RETURNING * INTO v_row;
      v_action := CASE WHEN p_payload ->> 'source' = 'migrate' THEN 'migrate' ELSE 'create' END;
      v_changed := '["name","description","group","definition","goal","goal_label","message"]'::jsonb;
    ELSE
      v_old := public.admin_audience_snapshot(v_row);
      UPDATE public.admin_audiences a
         SET name = v_name, description = v_desc, group_id = v_group, definition = v_def, goal = v_goal,
             goal_label = v_goal_label, message = v_message, revision = a.revision + 1,
             updated_by = v_actor, updated_at = now()
       WHERE a.id = p_id
      RETURNING * INTO v_row;
      v_action := 'edit';
      SELECT COALESCE(jsonb_agg(k ORDER BY k), '[]'::jsonb) INTO v_changed
        FROM unnest(ARRAY['name', 'description', 'group_id', 'definition', 'goal', 'goal_label', 'message']) k
       WHERE (v_old -> k) IS DISTINCT FROM (public.admin_audience_snapshot(v_row) -> k);
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'name_taken' USING ERRCODE = '23505';
  END;

  INSERT INTO public.admin_audience_revisions (audience_id, revision, action, snapshot, changed_by)
  VALUES (v_row.id, v_row.revision, v_action, public.admin_audience_snapshot(v_row), v_actor);
  PERFORM public.admin_audience_audit(v_actor, 'email_audience_' || CASE WHEN p_id IS NULL THEN 'create' ELSE 'edit' END,
                                      'email_audience', v_row.id, jsonb_build_object('fields', v_changed, 'kind', v_row.kind,
                                                                                      'revision', v_row.revision));
  RETURN public.admin_audience_json(v_row);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_save(uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_save(uuid, integer, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_audience_archive(p_id uuid, p_expected_revision integer, p_archived boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_row public.admin_audiences;
BEGIN
  SELECT * INTO v_row FROM public.admin_audiences a WHERE a.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'audience_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_row.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'stale_revision' USING ERRCODE = 'PT409',
      DETAIL = jsonb_build_object('revision', v_row.revision, 'updated_by', COALESCE(v_row.updated_by, v_row.created_by),
                                  'updated_by_name', public.ops_name(COALESCE(v_row.updated_by, v_row.created_by)),
                                  'updated_at', v_row.updated_at)::text;
  END IF;
  IF (v_row.archived_at IS NOT NULL) = COALESCE(p_archived, true) THEN RETURN public.admin_audience_json(v_row); END IF;
  IF NOT COALESCE(p_archived, true) THEN
    -- Unarchive: its lists must still be live.
    PERFORM public.admin_audience_definition_check(v_row.definition);
  END IF;
  BEGIN
    UPDATE public.admin_audiences a
       SET archived_at = CASE WHEN COALESCE(p_archived, true) THEN now() END,
           archived_by = CASE WHEN COALESCE(p_archived, true) THEN v_actor END,
           revision = a.revision + 1, updated_by = v_actor, updated_at = now()
     WHERE a.id = p_id
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'name_taken' USING ERRCODE = '23505';
  END;
  INSERT INTO public.admin_audience_revisions (audience_id, revision, action, snapshot, changed_by)
  VALUES (v_row.id, v_row.revision, CASE WHEN COALESCE(p_archived, true) THEN 'archive' ELSE 'unarchive' END,
          public.admin_audience_snapshot(v_row), v_actor);
  PERFORM public.admin_audience_audit(v_actor,
    'email_audience_' || CASE WHEN COALESCE(p_archived, true) THEN 'archive' ELSE 'unarchive' END,
    'email_audience', v_row.id, jsonb_build_object('fields', jsonb_build_array('archived'), 'revision', v_row.revision));
  RETURN public.admin_audience_json(v_row);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_archive(uuid, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_archive(uuid, integer, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_audience_restore(p_id uuid, p_revision integer, p_expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_row public.admin_audiences;
  v_snap jsonb;
  v_def jsonb;
  v_goal jsonb;
  v_group uuid;
BEGIN
  SELECT * INTO v_row FROM public.admin_audiences a WHERE a.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'audience_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_row.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'stale_revision' USING ERRCODE = 'PT409',
      DETAIL = jsonb_build_object('revision', v_row.revision, 'updated_by', COALESCE(v_row.updated_by, v_row.created_by),
                                  'updated_by_name', public.ops_name(COALESCE(v_row.updated_by, v_row.created_by)),
                                  'updated_at', v_row.updated_at)::text;
  END IF;
  SELECT r.snapshot INTO v_snap FROM public.admin_audience_revisions r WHERE r.audience_id = p_id AND r.revision = p_revision;
  IF v_snap IS NULL THEN RAISE EXCEPTION 'revision_not_found' USING ERRCODE = 'P0002'; END IF;
  v_def := public.admin_audience_definition_check(v_snap -> 'definition');
  v_goal := CASE WHEN jsonb_typeof(v_snap -> 'goal') = 'object' AND NOT public.admin_audience_filter_is_empty(v_snap -> 'goal')
                 THEN public.admin_audience_filter_check(v_snap -> 'goal') END;
  v_group := CASE WHEN v_row.kind = 'play' THEN COALESCE((v_snap ->> 'group_id')::uuid, v_row.group_id) END;
  BEGIN
    UPDATE public.admin_audiences a
       SET name = v_snap ->> 'name', description = COALESCE(v_snap ->> 'description', ''), group_id = v_group,
           definition = v_def, goal = v_goal, goal_label = v_snap ->> 'goal_label',
           message = COALESCE(v_snap ->> 'message', ''), revision = a.revision + 1, updated_by = v_actor, updated_at = now()
     WHERE a.id = p_id
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'name_taken' USING ERRCODE = '23505';
  END;
  INSERT INTO public.admin_audience_revisions (audience_id, revision, action, snapshot, changed_by, restored_from)
  VALUES (v_row.id, v_row.revision, 'restore', public.admin_audience_snapshot(v_row), v_actor, p_revision);
  PERFORM public.admin_audience_audit(v_actor, 'email_audience_restore', 'email_audience', v_row.id,
    jsonb_build_object('restored_from', p_revision, 'revision', v_row.revision));
  RETURN public.admin_audience_json(v_row);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_restore(uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_restore(uuid, integer, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_audience_list_rebuild(p_list_id uuid, p_expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_list public.admin_audience_lists;
  v_rows jsonb;
  v_counts record;
  v_added integer;
  v_removed integer;
BEGIN
  SELECT * INTO v_list FROM public.admin_audience_lists l WHERE l.id = p_list_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_list.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'stale_revision' USING ERRCODE = 'PT409',
      DETAIL = jsonb_build_object('revision', v_list.revision, 'updated_by', v_list.built_by,
                                  'updated_by_name', public.ops_name(v_list.built_by), 'updated_at', v_list.built_at)::text;
  END IF;
  IF v_list.archived_at IS NOT NULL THEN RAISE EXCEPTION 'list_archived' USING ERRCODE = '22023'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('email', m.input_email, 'phone', m.input_phone,
                                               'first_name', m.input_first_name) ORDER BY m.row_no), '[]'::jsonb)
    INTO v_rows
    FROM public.admin_audience_list_members m WHERE m.list_id = p_list_id AND m.revision = v_list.revision;

  IF to_regclass('pg_temp.tmp_4959_rows') IS NULL THEN
    CREATE TEMP TABLE tmp_4959_rows (row_no integer, input_email text, input_phone text,
      input_first_name text, status text, person_key text, matched_email text) ON COMMIT DROP;
  END IF;
  TRUNCATE tmp_4959_rows;
  INSERT INTO tmp_4959_rows SELECT * FROM public.admin_audience_list_match(v_rows);
  SELECT count(*) AS total, count(*) FILTER (WHERE t.status = 'matched') AS matched,
         count(*) FILTER (WHERE t.status = 'not_found') AS not_found,
         count(*) FILTER (WHERE t.status = 'invalid') AS invalid,
         count(*) FILTER (WHERE t.status = 'duplicate') AS duplicate
    INTO v_counts FROM tmp_4959_rows t;
  SELECT count(DISTINCT t.person_key) INTO v_added FROM tmp_4959_rows t
   WHERE t.status = 'matched' AND NOT EXISTS (
     SELECT 1 FROM public.admin_audience_list_members m
      WHERE m.list_id = p_list_id AND m.revision = v_list.revision AND m.status = 'matched' AND m.person_key = t.person_key);
  SELECT count(DISTINCT m.person_key) INTO v_removed FROM public.admin_audience_list_members m
   WHERE m.list_id = p_list_id AND m.revision = v_list.revision AND m.status = 'matched'
     AND NOT EXISTS (SELECT 1 FROM tmp_4959_rows t WHERE t.status = 'matched' AND t.person_key = m.person_key);

  UPDATE public.admin_audience_lists l
     SET revision = l.revision + 1, built_at = now(), built_by = v_actor, rows_total = v_counts.total,
         matched = v_counts.matched, not_found = v_counts.not_found, invalid = v_counts.invalid,
         duplicate = v_counts.duplicate
   WHERE l.id = p_list_id
  RETURNING * INTO v_list;
  INSERT INTO public.admin_audience_list_members (list_id, revision, row_no, input_email, input_phone, input_first_name,
                                                  status, person_key, matched_email)
  SELECT v_list.id, v_list.revision, t.row_no, t.input_email, t.input_phone, t.input_first_name, t.status, t.person_key,
         t.matched_email
    FROM tmp_4959_rows t;
  PERFORM public.admin_audience_audit(v_actor, 'email_list_rebuild', 'email_list', v_list.id,
    jsonb_build_object('revision', v_list.revision, 'matched', v_counts.matched, 'added', v_added, 'removed', v_removed));
  RETURN jsonb_build_object('list', public.admin_audience_list_json(v_list), 'rows_total', v_counts.total,
                            'matched', v_counts.matched, 'not_found', v_counts.not_found, 'invalid', v_counts.invalid,
                            'duplicate', v_counts.duplicate, 'added', v_added, 'removed', v_removed);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_rebuild(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_rebuild(uuid, integer) TO authenticated;

