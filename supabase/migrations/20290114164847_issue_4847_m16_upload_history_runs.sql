-- #4847 M16 (P6): the host upload link (S10, E12), History with calls and imported WhatsApp
-- (S28.3, S29.7, S30.6), and per-card Pause, Skip and Stop for automation runs (S6.7, S23.20).
--
--   1. crm_upload_link_create (team): a "What we need" link for a card, valid 30 days (Q7). Only the
--      token's sha256 is stored; the raw token is returned once.
--   2. Service-role RPCs for host-setup-upload (E12): read the five items, add a file (path
--      <record>/<file>/<name> in ops-work-files, the existing record-file shape), mark it in, answer
--      a text item. A token only ever touches its own card. 30 days, then 410. 300 actions a token.
--      When all five are in, the owner gets "Build page" in Next up (S10.3).
--   3. crm_history: call rows carry the call (summary, Play, Read transcript, Undo); imported
--      WhatsApp lines show with their original times; email rows say where they came from.
--   4. automation_card_runs and automation_card_run_act (pause, resume, skip the next email, stop).
--   5. outreach_health: Automations › Health's storage, cron, PressOne, call summary, WhatsApp and webhook lines.
--
-- Rollback: DROP the functions added here; restore crm_history from 20290114084847.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Upload link (S10)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_upload_items() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT '[{"key":"logo","label":"Logo","hint":"PNG or JPG, square works best","kind":"file","accept":"image"},
           {"key":"photos","label":"Photos","hint":"At least 5: the space, the food, people","kind":"file","accept":"image"},
           {"key":"menu","label":"Menu or prices","hint":"A photo or PDF is fine","kind":"file","accept":"any"},
           {"key":"team_emails","label":"Team emails","hint":"Who should manage bookings","kind":"text"},
           {"key":"first_paid_date","label":"First paid date","hint":"When your first paid event or booking night is","kind":"date"}]'::jsonb
$$;

CREATE FUNCTION public.crm_upload_link_create(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_token text; v_exp timestamptz := now() + interval '30 days';
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL AND r.pipeline = 'hosts') THEN
    RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  v_token := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_');
  INSERT INTO public.crm_upload_tokens (token_sha256, record_id, expires_at, items, created_by)
  VALUES (encode(extensions.digest(v_token, 'sha256'), 'hex'), p_record, v_exp,
          (SELECT jsonb_agg(i || jsonb_build_object('done', false)) FROM jsonb_array_elements(public.crm_4847_upload_items()) i),
          v.actor_email);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.upload_link', 'crm_record', p_record::text,
                                jsonb_build_object('expires_at', v_exp), 'Made a What we need link');
  RETURN jsonb_build_object('token', v_token, 'url', 'https://host.usemingla.com/setup/' || v_token, 'expires_at', v_exp);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_upload_link_create(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_upload_link_create(uuid) TO authenticated, service_role;

-- The token row for a hash; refuses expired and over-used tokens. Counts one action.
CREATE FUNCTION public.crm_4847_upload_token(p_hash text, p_count boolean) RETURNS public.crm_upload_tokens
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens;
BEGIN
  SELECT * INTO t FROM public.crm_upload_tokens WHERE token_sha256 = lower(p_hash) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: This link is not valid.' USING ERRCODE = 'P0002'; END IF;
  IF t.expires_at <= now() THEN RAISE EXCEPTION 'expired: This link has expired.' USING ERRCODE = 'P0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = t.record_id AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found: This link is not valid.' USING ERRCODE = 'P0002';
  END IF;
  IF p_count THEN
    IF t.used_count >= 300 THEN RAISE EXCEPTION 'rate_limited: Too many uploads on this link. Ask us for a new one.' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.crm_upload_tokens SET used_count = used_count + 1 WHERE token_sha256 = t.token_sha256 RETURNING * INTO t;
  END IF;
  RETURN t;
END;
$$;

CREATE FUNCTION public.crm_4847_upload_view(t public.crm_upload_tokens) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'brand', (SELECT r.name FROM public.crm_records r WHERE r.id = t.record_id),   -- nothing else from the card (E12)
    'expires_at', t.expires_at,
    'items', (SELECT jsonb_agg(jsonb_build_object('key', i->>'key', 'label', i->>'label', 'hint', i->>'hint', 'kind', i->>'kind',
                                                  'accept', i->>'accept', 'done', COALESCE((i->>'done')::boolean, false),
                                                  'files', COALESCE(jsonb_array_length(i->'files'), 0)))
                FROM jsonb_array_elements(t.items) i),
    'done', (SELECT count(*) FROM jsonb_array_elements(t.items) i WHERE COALESCE((i->>'done')::boolean, false)),
    'total', jsonb_array_length(t.items))
$$;

CREATE FUNCTION public.crm_upload_get(p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN public.crm_4847_upload_view(public.crm_4847_upload_token(p_hash, false));
END;
$$;

-- When the last item comes in: "Build page" for the owner, once (S10.3).
CREATE FUNCTION public.crm_4847_upload_mark(p_hash text, p_item text, p_patch jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_done integer; v_name text; v_alert uuid; v_owner text;
BEGIN
  UPDATE public.crm_upload_tokens SET items = (
           SELECT jsonb_agg(CASE WHEN i->>'key' = p_item THEN i || p_patch ELSE i END ORDER BY n)
             FROM jsonb_array_elements(items) WITH ORDINALITY AS x(i, n))
   WHERE token_sha256 = lower(p_hash) RETURNING * INTO t;
  SELECT count(*) INTO v_done FROM jsonb_array_elements(t.items) i WHERE COALESCE((i->>'done')::boolean, false);
  IF v_done = jsonb_array_length(t.items) THEN
    SELECT r.name INTO v_name FROM public.crm_records r WHERE r.id = t.record_id;
    v_alert := public.crm_4847_alert_raise(t.record_id, 'hosts', 'task', left('Build page: all five uploads are in for ' || v_name, 200),
                 now() + interval '48 hours', 'build_page:' || t.record_id, jsonb_build_object('verb', 'open', 'source', 'upload_link'));
    IF v_alert IS NOT NULL THEN
      SELECT o.owner_email INTO v_owner FROM public.crm_record_owners o WHERE o.record_id = t.record_id ORDER BY o.is_main DESC, o.added_at LIMIT 1;
      IF v_owner IS NOT NULL THEN
        PERFORM public.crm_4847_alert_notify(v_alert, ARRAY[v_owner], 'Build page: ' || v_name, 'All five uploads are in. Build their page within 48 hours.');
      END IF;
    END IF;
  END IF;
  RETURN public.crm_4847_upload_view(t);
END;
$$;

-- A file for one item: the record-file row (added by the system for the host); the function signs the upload.
CREATE FUNCTION public.crm_upload_file_add(p_hash text, p_item text, p_name text, p_mime text, p_size bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_item jsonb; v_kind text; v_name text := public.ops_one_line(p_name); v_mime text := lower(btrim(COALESCE(p_mime, '')));
        v_safe text; v_id uuid := gen_random_uuid(); f public.ops_work_files;
BEGIN
  t := public.crm_4847_upload_token(p_hash, true);
  SELECT i INTO v_item FROM jsonb_array_elements(t.items) i WHERE i->>'key' = p_item;
  IF v_item IS NULL OR v_item->>'kind' <> 'file' THEN RAISE EXCEPTION 'invalid_item: Pick one of the items on the page.' USING ERRCODE = '22023'; END IF;
  IF p_size IS NULL OR p_size < 1 THEN RAISE EXCEPTION 'invalid_file: That file is empty.' USING ERRCODE = '22023'; END IF;
  IF p_size > 26214400 THEN RAISE EXCEPTION 'file_too_big: That file is over 25 MB. Send a smaller one.' USING ERRCODE = '22023'; END IF;
  v_kind := CASE WHEN v_mime LIKE 'image/%' THEN 'image' ELSE 'document' END;
  IF (v_item->>'accept' = 'image' AND v_kind <> 'image') OR NOT public.ops_file_mime_ok(v_kind, v_mime) THEN
    RAISE EXCEPTION '%', CASE WHEN v_item->>'accept' = 'image' THEN 'invalid_file: Send a picture: JPEG, PNG, WebP, GIF or HEIC.'
                              ELSE 'invalid_file: Send a picture or a PDF.' END USING ERRCODE = '22023';
  END IF;
  IF v_name IS NULL OR char_length(v_name) > 200 THEN v_name := initcap(p_item); END IF;
  IF (SELECT count(*) FROM public.ops_work_files x WHERE x.record_id = t.record_id AND x.archived_at IS NULL) >= 50 THEN
    RAISE EXCEPTION 'too_many_files: We have enough files for now. Reply to our email if something is missing.' USING ERRCODE = '22023';
  END IF;
  v_safe := left(btrim(regexp_replace(v_name, '[^A-Za-z0-9._-]+', '_', 'g'), '_.'), 120);
  IF v_safe IS NULL OR v_safe = '' THEN v_safe := 'file'; END IF;
  INSERT INTO public.ops_work_files (id, card_id, record_id, kind, name, mime, size_bytes, storage_path, added_by, added_via)
  VALUES (v_id, NULL, t.record_id, v_kind, left(initcap(replace(p_item, '_', ' ')) || ': ' || v_name, 200), v_mime, p_size,
          t.record_id::text || '/' || v_id::text || '/' || v_safe, 'host-upload@usemingla.com', 'system')
  RETURNING * INTO f;
  RETURN jsonb_build_object('file_id', f.id, 'bucket', 'ops-work-files', 'path', f.storage_path, 'max_bytes', 26214400);
END;
$$;

-- The upload finished (the function checked the object exists): the item is in.
CREATE FUNCTION public.crm_upload_file_done(p_hash text, p_item text, p_file uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; f public.ops_work_files; v_files jsonb;
BEGIN
  t := public.crm_4847_upload_token(p_hash, true);
  SELECT * INTO f FROM public.ops_work_files x WHERE x.id = p_file AND x.record_id = t.record_id AND x.archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That upload is not on this link.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.ops_file_uploaded(f.storage_path) THEN
    RAISE EXCEPTION 'not_uploaded: The file did not finish uploading. Try again.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(i->'files', '[]'::jsonb) INTO v_files FROM jsonb_array_elements(t.items) i WHERE i->>'key' = p_item;
  IF v_files IS NULL THEN RAISE EXCEPTION 'invalid_item: Pick one of the items on the page.' USING ERRCODE = '22023'; END IF;
  IF NOT v_files @> jsonb_build_array(p_file::text) THEN v_files := v_files || jsonb_build_array(p_file::text); END IF;
  INSERT INTO public.crm_activity (record_id, kind, via, body, occurred_at, pipeline)
  VALUES (t.record_id, 'note', 'system', left('Uploaded through the What we need link: ' || f.name, 4000), clock_timestamp(), 'hosts');
  RETURN public.crm_4847_upload_mark(p_hash, p_item, jsonb_build_object('done', true, 'files', v_files));
END;
$$;

-- A text or date item: kept on the card as a note (never bank details: the page says so).
CREATE FUNCTION public.crm_upload_answer(p_hash text, p_item text, p_value text) RETURNS jsonb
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
  RETURN public.crm_4847_upload_mark(p_hash, p_item, jsonb_build_object('done', true));
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.crm_4847_upload_token(text,boolean)', 'public.crm_4847_upload_view(public.crm_upload_tokens)',
                           'public.crm_upload_get(text)', 'public.crm_4847_upload_mark(text,text,jsonb)',
                           'public.crm_upload_file_add(text,text,text,text,bigint)', 'public.crm_upload_file_done(text,text,uuid)',
                           'public.crm_upload_answer(text,text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$g$;

-- ---------------------------------------------------------------------------
-- 3. History (copied from 20290114084847_issue_4847_m6_automations.sql; #4847 M16: calls, imported WhatsApp, email source)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crm_history(p_record uuid, p_filter text DEFAULT 'all'::text, p_pipeline text DEFAULT NULL::text, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; c public.crm_records; v_filter text := COALESCE(p_filter, 'all'); v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
        v_before timestamptz := COALESCE(p_before, 'infinity'::timestamptz); v_rows jsonb; v_more boolean; v_hear boolean;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF v_filter NOT IN ('all','calls_messages','emails','changes','automations') THEN
    RAISE EXCEPTION 'invalid_filter: Show all, calls and messages, emails, changes or automations.' USING ERRCODE = '22023';
  END IF;
  IF p_pipeline IS NOT NULL THEN PERFORM public.crm_4847_check_pipeline(p_pipeline); END IF;
  v_hear := public.crm_4847_can_hear(p_record);

  WITH h AS (
    -- Activity: calls, messages, notes, stage moves, the created row. A call row carries its call (S29.7).
    (SELECT a.occurred_at AS at, 'activity:' || a.id AS id, a.kind AS kind,
            CASE WHEN a.kind = 'touch' THEN 'calls_messages'
                 WHEN a.via = 'system' OR a.actor_email IS NULL THEN 'automations'
                 ELSE 'changes' END AS filter,
            CASE WHEN a.pipeline IS NOT NULL THEN a.pipeline WHEN a.kind = 'stage_move' THEN c.pipeline ELSE 'both' END AS pipe,
            jsonb_strip_nulls(jsonb_build_object(
              'what', CASE a.kind
                        WHEN 'created' THEN 'Card made'
                        WHEN 'stage_move' THEN format('%s stage: %s → %s', initcap(COALESCE(a.pipeline, c.pipeline)),
                                                      public.crm_stage_def(COALESCE(a.pipeline, c.pipeline), a.from_stage)->>'label',
                                                      public.crm_stage_def(COALESCE(a.pipeline, c.pipeline), a.to_stage)->>'label')
                        WHEN 'touch' THEN CASE WHEN a.call_outcome IS NOT NULL THEN 'Call: ' || replace(a.call_outcome, '_', ' ')
                                               WHEN a.call_id IS NOT NULL THEN initcap(a.direction) || ' call'
                                               ELSE initcap(a.direction) || ' ' || replace(a.channel, '_', ' ') END
                        ELSE 'Note' END,
              'detail', a.body, 'channel', a.channel, 'direction', a.direction, 'call_outcome', a.call_outcome,
              'duration_seconds', a.duration_seconds,
              'who', CASE WHEN a.actor_email IS NULL OR a.via = 'system' THEN 'Mingla' ELSE public.ops_name(a.actor_email) END,
              'via', a.via,
              'call', (SELECT public.crm_4847_call_row(k) || jsonb_build_object('can_hear', v_hear)
                         FROM public.crm_calls k WHERE k.id = a.call_id))) AS row
       FROM public.crm_activity a WHERE a.record_id = p_record AND a.occurred_at < v_before
      ORDER BY a.occurred_at DESC LIMIT v_lim + 1)
    UNION ALL
    (SELECT l.created_at, 'audit:' || l.id, 'change', 'changes',
            COALESCE(l.metadata->>'pipeline', 'both'),
            jsonb_strip_nulls(jsonb_build_object('what', replace(replace(l.action, 'crm.', ''), '_', ' '), 'reason', l.reason,
              'detail', l.metadata - 'via', 'who', public.ops_name(l.admin_email), 'via', l.metadata->>'via'))
       FROM public.admin_audit_log l
      WHERE l.target_type = 'crm_record' AND l.target_id = p_record::text AND l.created_at < v_before
        AND NOT (l.metadata ? 'activity_id')
        AND l.action NOT IN ('crm.stage_move','crm.stage_auto_live','crm.log_add','crm.record_create','crm.pipeline_add',
                             'crm.park','crm.unpark','crm.grade_by_hand','crm.demo_outcome')
      ORDER BY l.created_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- Emails in and out (S28.6), with where they came from and opens.
    (SELECT COALESCE(e.sent_at, e.created_at), 'email:' || e.id, 'email', 'emails', 'both',
            jsonb_strip_nulls(jsonb_build_object('what', initcap(e.direction) || ' email: ' || COALESCE(e.subject, '(no subject)'),
              'detail', e.snippet, 'direction', e.direction, 'mailbox', e.mailbox, 'source', e.source, 'thread', e.thread_id,
              'opened_at', e.opened_at,
              'who', CASE WHEN e.direction = 'inbound' THEN e.from_address
                          ELSE public.ops_name(COALESCE(e.sent_by_email, CASE WHEN e.source = 'connector' THEN e.logged_by END, e.mailbox)) END))
       FROM public.crm_email_log e WHERE e.record_id = p_record AND COALESCE(e.sent_at, e.created_at) < v_before
      ORDER BY COALESCE(e.sent_at, e.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    (SELECT COALESCE(s.sent_at, s.due_at, s.created_at), 'send:' || s.id, 'automation_send', 'automations', COALESCE(ru.pipeline, 'both'),
            jsonb_strip_nulls(jsonb_build_object('what', format('Automation email %s: %s', s.status, COALESCE(f.name, au.name)),
              'detail', COALESCE(s.held_reason, s.skip_reason), 'status', s.status, 'opened_at', s.opened_at, 'clicked_at', s.clicked_at,
              'who', 'Mingla', 'send_id', s.id, 'automation_id', ru.automation_id, 'has_copy', s.rendered_html IS NOT NULL))
       FROM public.form_automation_sends s
       JOIN public.form_automation_runs ru ON ru.id = s.run_id
       JOIN public.automations au ON au.id = ru.automation_id
       LEFT JOIN public.form_submissions fs ON fs.id = ru.submission_id
       LEFT JOIN public.forms f ON f.id = ru.form_id
      WHERE (fs.crm_record_id = p_record OR ru.record_id = p_record) AND ru.test_recipient IS NULL
        AND COALESCE(s.sent_at, s.due_at, s.created_at) < v_before
      ORDER BY COALESCE(s.sent_at, s.due_at, s.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    (SELECT al.created_at, 'alert:' || al.id, 'alert', 'automations', al.pipeline,
            jsonb_strip_nulls(jsonb_build_object('what', al.title, 'who', 'Mingla',
              'told', (SELECT jsonb_agg(public.ops_name(t)) FROM jsonb_array_elements_text(al.meta->'told') t),
              'cleared_at', al.cleared_at, 'cleared_by', CASE WHEN al.cleared_by = 'system' THEN 'Mingla' ELSE public.ops_name(al.cleared_by) END,
              'detail', al.clear_reason))
       FROM public.crm_alerts al WHERE al.record_id = p_record AND al.created_at < v_before
      ORDER BY al.created_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- Old WhatsApp chats from the phone exports (S30.6): original times, who wrote each line.
    (SELECT m.occurred_at, 'wa_import:' || m.id, 'whatsapp_import', 'calls_messages', 'both',
            jsonb_strip_nulls(jsonb_build_object('what', 'WhatsApp (imported): ' || COALESCE(m.import_author, ''), 'detail', m.body,
              'channel', 'whatsapp', 'direction', m.direction, 'who', m.import_author, 'imported', true))
       FROM public.whatsapp_messages m JOIN public.whatsapp_threads t ON t.id = m.thread_id
      WHERE t.record_id = p_record AND m.imported AND m.occurred_at < v_before
      ORDER BY m.occurred_at DESC LIMIT v_lim + 1)
  ), f AS (
    SELECT * FROM h
     WHERE (v_filter = 'all' OR h.filter = v_filter)
       AND (p_pipeline IS NULL OR h.pipe IN (p_pipeline, 'both'))
     ORDER BY h.at DESC, h.id DESC
     LIMIT v_lim + 1
  )
  SELECT COALESCE(jsonb_agg(f.row || jsonb_build_object('id', f.id, 'at', f.at, 'kind', f.kind, 'filter', f.filter,
                                                        'pipeline', CASE f.pipe WHEN 'both' THEN 'Both' ELSE initcap(f.pipe) END)
                            ORDER BY f.at DESC, f.id DESC) FILTER (WHERE f.rn <= v_lim), '[]'::jsonb),
         count(*) > v_lim
    INTO v_rows, v_more
    FROM (SELECT f.*, row_number() OVER (ORDER BY f.at DESC, f.id DESC) AS rn FROM f) f;
  RETURN jsonb_build_object('record_id', p_record, 'filter', v_filter, 'pipeline', p_pipeline, 'items', v_rows,
                            'next_before', CASE WHEN v_more THEN v_rows->-1->>'at' END);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Per-card Pause, Skip and Stop (S6.7, S23.20)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.automation_card_runs(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'run_id', r.id, 'automation_id', r.automation_id, 'automation', a.name, 'pipeline', r.pipeline,
      'paused_until', CASE WHEN r.paused_until > now() THEN r.paused_until END, 'paused_by', public.ops_name(r.paused_by),
      'next', (SELECT jsonb_build_object('send_id', s.id, 'due_at', s.due_at, 'status', s.status, 'subject', s.rendered_subject, 'step_id', s.step_id)
                 FROM public.form_automation_sends s WHERE s.run_id = r.id AND s.status IN ('scheduled','held')
                ORDER BY s.due_at LIMIT 1))) ORDER BY r.started_at)
    FROM public.form_automation_runs r
    JOIN public.automations a ON a.id = r.automation_id
    LEFT JOIN public.form_submissions fs ON fs.id = r.submission_id
   WHERE r.status = 'active' AND r.test_recipient IS NULL AND (r.record_id = p_record OR fs.crm_record_id = p_record)), '[]'::jsonb);
END;
$$;

CREATE FUNCTION public.automation_card_run_act(p_run uuid, p_action text, p_days integer DEFAULT 7, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.form_automation_runs; v_rec uuid; s public.form_automation_sends; v_reason text := btrim(COALESCE(p_reason, ''));
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_action NOT IN ('pause','resume','skip','stop') THEN
    RAISE EXCEPTION 'invalid_action: Pause, resume, skip or stop.' USING ERRCODE = '22023';
  END IF;
  IF p_action IN ('skip','stop') AND char_length(v_reason) < 1 THEN
    RAISE EXCEPTION 'reason_required: Say why.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO r FROM public.form_automation_runs x WHERE x.id = p_run FOR UPDATE;
  IF NOT FOUND OR r.status <> 'active' THEN RAISE EXCEPTION 'not_running: That automation is no longer running on this card.' USING ERRCODE = '22023'; END IF;
  v_rec := COALESCE(r.record_id, (SELECT fs.crm_record_id FROM public.form_submissions fs WHERE fs.id = r.submission_id));
  IF p_action = 'pause' THEN
    IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'invalid_days: Pause for 1 to 90 days.' USING ERRCODE = '22023'; END IF;
    UPDATE public.form_automation_runs SET paused_until = now() + make_interval(days => p_days), paused_by = v.actor_email WHERE id = r.id;
  ELSIF p_action = 'resume' THEN
    UPDATE public.form_automation_runs SET paused_until = NULL, paused_by = v.actor_email WHERE id = r.id;
  ELSIF p_action = 'skip' THEN
    SELECT * INTO s FROM public.form_automation_sends x WHERE x.run_id = r.id AND x.status IN ('scheduled','held') ORDER BY x.due_at LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'nothing_to_skip: No email is waiting.' USING ERRCODE = '22023'; END IF;
    UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'person_skipped', skip_by = v.actor_email,
           held_reason = NULL, lease_until = NULL WHERE id = s.id;
    UPDATE public.form_automation_runs SET passed_step_ids = passed_step_ids || s.step_id, cursor_step_id = s.step_id WHERE id = r.id;
    PERFORM public.forms_plan_next(r.id);
  ELSE
    UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'staff_stopped', skip_by = v.actor_email,
           held_reason = NULL, lease_until = NULL
     WHERE run_id = r.id AND status IN ('scheduled','held');
    PERFORM public.forms_stop_run(r.id, 'staff_stopped');
  END IF;
  IF v_rec IS NOT NULL THEN
    PERFORM public.crm_4847_audit(v.actor_email, 'crm.automation_' || p_action, 'crm_record', v_rec::text,
                                  jsonb_build_object('run_id', r.id, 'automation_id', r.automation_id, 'days', CASE WHEN p_action = 'pause' THEN p_days END),
                                  COALESCE(NULLIF(v_reason, ''), initcap(p_action)));
  END IF;
  RETURN jsonb_build_object('run_id', r.id, 'action', p_action);
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.automation_card_runs(uuid)', 'public.automation_card_run_act(uuid,text,integer,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;

-- ---------------------------------------------------------------------------
-- 5. Automations › Health: storage, cron, PressOne, Gmail, WhatsApp and webhook lines (S29.3, U7)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.outreach_health() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_cron jsonb := '[]'::jsonb; v_used bigint; v_ceiling bigint;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT NULLIF(s.value->>'recording_ceiling_bytes', '')::bigint INTO v_ceiling FROM public.ops_settings s WHERE s.key = 'storage';
  SELECT COALESCE(sum(NULLIF(o.metadata->>'size', '')::bigint), 0) INTO v_used FROM storage.objects o;
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(jsonb_build_object('job', j.jobname, 'schedule', j.schedule, 'active', j.active,
               'last_status', (SELECT d.status FROM cron.job_run_details d WHERE d.jobid = j.jobid ORDER BY d.start_time DESC LIMIT 1),
               'last_at', (SELECT d.start_time FROM cron.job_run_details d WHERE d.jobid = j.jobid ORDER BY d.start_time DESC LIMIT 1),
               'failed_24h', (SELECT count(*) FROM cron.job_run_details d WHERE d.jobid = j.jobid AND d.status = 'failed' AND d.start_time > now() - interval '24 hours'))
             ORDER BY j.jobname), '[]'::jsonb)
        FROM cron.job j
       WHERE j.jobname IN ('forms-sessions-sweep', 'issue_4571_crm_cadence_sweep', 'crm_4847_park_returns', 'issue_4847_outreach_runner',
                           'issue_4847_pressone_extensions', 'issue_4847_gmail_watch_renew', 'issue_4847_recording_retry', 'issue_4847_whatsapp_templates')$q$
      INTO v_cron;
  END IF;
  RETURN jsonb_build_object(
    'storage', jsonb_build_object('used_bytes', v_used, 'ceiling_bytes', v_ceiling,
       'recordings_month_bytes', (SELECT COALESCE(sum(c.recording_bytes), 0) FROM public.crm_calls c
                                   WHERE c.recording_status = 'stored' AND c.updated_at >= date_trunc('month', now())),
       'recordings_stored', (SELECT count(*) FROM public.crm_calls c WHERE c.recording_status = 'stored'),
       'recordings_waiting', (SELECT count(*) FROM public.crm_calls c WHERE c.recording_status = 'pending'),
       'recordings_failed', (SELECT count(*) FROM public.crm_calls c WHERE c.recording_status = 'failed')),
    'cron', v_cron,
    'pressone', (SELECT jsonb_build_object('mode', s.value->>'mode', 'account_set', NULLIF(s.value->>'account_id', '') IS NOT NULL,
                   'backfill_done_at', s.value->>'backfill_done_at', 'backfill_started', s.value ? 'backfill_used',
                   'calls_30d', (SELECT count(*) FROM public.crm_calls c WHERE c.provider = 'pressone' AND c.started_at > now() - interval '30 days'),
                   'unlinked', (SELECT count(*) FROM public.crm_calls c WHERE c.record_id IS NULL))
                 FROM public.ops_settings s WHERE s.key = 'pressone'),
    'call_ai', (SELECT jsonb_build_object('on', COALESCE((s.value->>'on')::boolean, false),
                   'failed', (SELECT count(*) FROM public.crm_calls c WHERE c.ai_status = 'failed'),
                   'waiting', (SELECT count(*) FROM public.crm_calls c WHERE c.ai_status = 'queued'))
                FROM public.ops_settings s WHERE s.key = 'call_ai'),
    'whatsapp', (SELECT jsonb_build_object('inbox_live', COALESCE((s.value->>'inbox_live')::boolean, false),
                   'calls_live', COALESCE((s.value->>'calls_live')::boolean, false),
                   'disconnected', s.value->>'disconnected_at' IS NOT NULL, 'disconnected_reason', s.value->>'disconnected_reason')
                 FROM public.ops_settings s WHERE s.key = 'whatsapp'),
    'webhooks', COALESCE((SELECT jsonb_agg(jsonb_build_object('provider', w.provider, 'received', w.n, 'refused', w.refused, 'failed', w.failed) ORDER BY w.provider)
                  FROM (SELECT e.provider, count(*) AS n, count(*) FILTER (WHERE NOT e.signature_ok) AS refused,
                               count(*) FILTER (WHERE e.error IS NOT NULL) AS failed
                          FROM public.provider_webhook_events e WHERE e.received_at > now() - interval '24 hours' GROUP BY e.provider) w), '[]'::jsonb),
    'is_admin', public.is_admin_user());
END;
$$;
REVOKE ALL ON FUNCTION public.outreach_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outreach_health() TO authenticated, service_role;

COMMIT;
