-- #4847 M9 (P6): the WhatsApp Cloud API store (S30, S39, S40).
--
--   1. whatsapp_threads (one per number; the card; who answers; the reply window; STOP),
--      whatsapp_messages (keyed on Meta's wamid; imported lines keyed on a hash), whatsapp_templates,
--      whatsapp_imports, whatsapp_ringing (incoming WhatsApp calls, ring order: owner, then everyone
--      with calls on after 10 s). Private bucket whatsapp-media, no storage policy.
--   2. Service-role RPCs for whatsapp-webhook (E7), whatsapp-send (E8) and whatsapp-import (E9).
--      whatsapp_send_check is THE server rule (invariant whatsapp-24h-window-server): text and media
--      only within 24 h of the person's last message; templates outside it; nothing after STOP or
--      when the card says Do not contact.
--   3. Team RPCs: the inbox, a thread, read, assign, link, templates with Meta's price by country,
--      ringing for me, answer and decline.
--   4. ops_settings 'whatsapp' (M7) ships inbox_live=false and calls_live=false.
--
-- Probe M9: before, none of the five tables exist. After:
--   select (value->>'inbox_live') from ops_settings where key='whatsapp';   -- false
-- Rollback: DROP the functions added here; DROP TABLE whatsapp_ringing, whatsapp_imports, whatsapp_templates,
--   whatsapp_messages, whatsapp_threads; DELETE FROM storage.buckets WHERE id='whatsapp-media' (while empty).

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.whatsapp_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wa_e164 text UNIQUE NOT NULL CHECK (wa_e164 ~ '^\+[0-9]{6,16}$'),
  profile_name text CHECK (profile_name IS NULL OR char_length(profile_name) <= 120),
  record_id uuid REFERENCES public.crm_records(id) ON DELETE SET NULL,
  assignee_email text,
  last_inbound_at timestamptz, last_message_at timestamptz,
  unread integer NOT NULL DEFAULT 0 CHECK (unread >= 0),
  opted_out_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX whatsapp_threads_recent ON public.whatsapp_threads (last_message_at DESC NULLS LAST);
CREATE INDEX whatsapp_threads_by_record ON public.whatsapp_threads (record_id) WHERE record_id IS NOT NULL;

CREATE TABLE public.whatsapp_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.whatsapp_threads(id) ON DELETE CASCADE,
  wamid text UNIQUE CHECK (wamid IS NULL OR char_length(wamid) <= 200),     -- null for imported lines
  import_key text UNIQUE,                                                   -- thread, time, author, text hash
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  kind text NOT NULL CHECK (kind IN ('text','image','document','audio','video','template','call','system')),
  body text CHECK (body IS NULL OR char_length(body) <= 4096),
  media_path text, media_ref text, template_name text,
  status text CHECK (status IN ('sending','sent','delivered','read','failed')),
  error text CHECK (error IS NULL OR char_length(error) <= 300),
  sent_by_email text, imported boolean NOT NULL DEFAULT false, import_author text,
  occurred_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (imported = (import_key IS NOT NULL)));
CREATE INDEX whatsapp_messages_by_thread ON public.whatsapp_messages (thread_id, occurred_at);

CREATE TABLE public.whatsapp_templates (
  name text NOT NULL, language text NOT NULL, category text, status text, body jsonb, synced_at timestamptz,
  PRIMARY KEY (name, language));

CREATE TABLE public.whatsapp_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), file_name text, wa_e164 text, record_id uuid,
  thread_id uuid REFERENCES public.whatsapp_threads(id) ON DELETE SET NULL,
  lines integer, added integer, media integer, status text CHECK (status IN ('imported','needs_linking','failed')),
  imported_by text, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE public.whatsapp_ringing (
  call_id text PRIMARY KEY CHECK (char_length(call_id) BETWEEN 1 AND 200),
  thread_id uuid REFERENCES public.whatsapp_threads(id) ON DELETE CASCADE,
  wa_e164 text NOT NULL, record_id uuid, owner_email text,
  offer_sdp text CHECK (offer_sdp IS NULL OR char_length(offer_sdp) <= 20000),
  started_at timestamptz NOT NULL DEFAULT now(),
  answered_by text, answered_at timestamptz, ended_at timestamptz,
  declined_by text[] NOT NULL DEFAULT ARRAY[]::text[]);

DO $t$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['whatsapp_threads','whatsapp_messages','whatsapp_templates','whatsapp_imports','whatsapp_ringing'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END
$t$;

DO $bucket$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'public') THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit)
    VALUES ('whatsapp-media', 'whatsapp-media', false, 25 * 1024 * 1024) ON CONFLICT (id) DO NOTHING;
  ELSE
    INSERT INTO storage.buckets (id, name) VALUES ('whatsapp-media', 'whatsapp-media') ON CONFLICT (id) DO NOTHING;
  END IF;
END
$bucket$;

-- Meta's prices (1 Oct 2026 card, S39.6). Config, not code: kept in ops_settings.
UPDATE public.ops_settings SET value = value || jsonb_build_object('prices', jsonb_build_object(
    'NG', jsonb_build_object('marketing', 0.0516, 'utility', 0.0067, 'authentication', 0.0067),
    'US', jsonb_build_object('marketing', 0.0250, 'utility', 0.0034, 'authentication', 0.0034)))
 WHERE key = 'whatsapp' AND NOT (value ? 'prices');

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.whatsapp_4847_country(p_e164 text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT CASE WHEN p_e164 LIKE '+234%' THEN 'NG' WHEN p_e164 LIKE '+1%' THEN 'US' ELSE 'OTHER' END $$;

-- Find or make the thread for a number; links the card when exactly one card has the number.
CREATE FUNCTION public.whatsapp_4847_thread(p_e164 text, p_name text DEFAULT NULL) RETURNS public.whatsapp_threads
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; v_cards uuid[]; v_owner text;
BEGIN
  SELECT * INTO t FROM public.whatsapp_threads WHERE wa_e164 = p_e164 FOR UPDATE;
  IF FOUND THEN
    IF p_name IS NOT NULL AND t.profile_name IS DISTINCT FROM left(p_name, 120) THEN
      UPDATE public.whatsapp_threads SET profile_name = left(p_name, 120) WHERE id = t.id RETURNING * INTO t;
    END IF;
    RETURN t;
  END IF;
  v_cards := public.crm_4847_cards_for_phone(p_e164);
  IF cardinality(v_cards) = 1 THEN
    SELECT o.owner_email INTO v_owner FROM public.crm_record_owners o WHERE o.record_id = v_cards[1]
     ORDER BY o.is_main DESC, o.added_at LIMIT 1;
  END IF;
  INSERT INTO public.whatsapp_threads (wa_e164, profile_name, record_id, assignee_email)
  VALUES (p_e164, left(p_name, 120), CASE WHEN cardinality(v_cards) = 1 THEN v_cards[1] END, v_owner)
  ON CONFLICT (wa_e164) DO UPDATE SET profile_name = COALESCE(EXCLUDED.profile_name, public.whatsapp_threads.profile_name)
  RETURNING * INTO t;
  RETURN t;
END;
$$;

CREATE FUNCTION public.whatsapp_4847_touch(t public.whatsapp_threads, m public.whatsapp_messages) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_known boolean;
BEGIN
  IF t.record_id IS NULL OR m.imported OR m.kind IN ('system','call') THEN RETURN; END IF;
  v_known := m.sent_by_email IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.admin_users a WHERE lower(a.email) = m.sent_by_email AND a.status = 'active'
    UNION ALL SELECT 1 FROM public.admin_team_members x WHERE lower(x.email) = m.sent_by_email AND x.status = 'active');
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, channel, direction, message_ref, occurred_at, body)
  VALUES (t.record_id, 'touch', CASE WHEN v_known THEN m.sent_by_email END, CASE WHEN v_known THEN 'whatsapp' ELSE 'system' END,
          'whatsapp', m.direction, 'wa:' || m.id, m.occurred_at,
          left(CASE WHEN m.kind = 'template' THEN 'Template: ' || COALESCE(m.template_name, '') ELSE COALESCE(m.body, initcap(m.kind)) END, 4000));
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.whatsapp_4847_thread(text,text)', 'public.whatsapp_4847_touch(public.whatsapp_threads,public.whatsapp_messages)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$g$;

-- ---------------------------------------------------------------------------
-- Service-role RPCs (E7, E8, E9)
-- ---------------------------------------------------------------------------
-- E7: one inbound message. p: {wamid, from, name, kind, body, media_ref, occurred_at}
CREATE FUNCTION public.whatsapp_ingest_message(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; m public.whatsapp_messages; v_kind text := COALESCE(p->>'kind', 'text');
        v_stop boolean; v_alert uuid; v_owner text; v_pipe text; v_name text;
BEGIN
  IF NULLIF(p->>'wamid', '') IS NULL OR COALESCE(p->>'from', '') !~ '^\+[0-9]{6,16}$' THEN
    RAISE EXCEPTION 'invalid_message' USING ERRCODE = '22023';
  END IF;
  IF v_kind NOT IN ('text','image','document','audio','video','template','call','system') THEN v_kind := 'system'; END IF;
  t := public.whatsapp_4847_thread(p->>'from', NULLIF(p->>'name', ''));
  INSERT INTO public.whatsapp_messages (thread_id, wamid, direction, kind, body, media_ref, occurred_at)
  VALUES (t.id, p->>'wamid', 'inbound', v_kind, left(p->>'body', 4096), NULLIF(p->>'media_ref', ''),
          COALESCE((p->>'occurred_at')::timestamptz, now()))
  ON CONFLICT (wamid) DO NOTHING RETURNING * INTO m;
  IF m.id IS NULL THEN RETURN jsonb_build_object('thread_id', t.id, 'duplicate', true); END IF;

  v_stop := v_kind = 'text' AND upper(btrim(COALESCE(m.body, ''))) IN ('STOP','STOP.','UNSUBSCRIBE');
  UPDATE public.whatsapp_threads SET last_inbound_at = GREATEST(COALESCE(last_inbound_at, m.occurred_at), m.occurred_at),
         last_message_at = GREATEST(COALESCE(last_message_at, m.occurred_at), m.occurred_at), unread = unread + 1,
         opted_out_at = CASE WHEN v_stop THEN COALESCE(opted_out_at, now()) ELSE opted_out_at END
   WHERE id = t.id RETURNING * INTO t;
  PERFORM public.whatsapp_4847_touch(t, m);

  IF t.record_id IS NOT NULL THEN
    SELECT r.pipeline, r.name INTO v_pipe, v_name FROM public.crm_records r WHERE r.id = t.record_id;
    IF v_stop THEN
      -- S39.11: STOP means Do not contact on WhatsApp. The thread refuses sends; the card says why.
      INSERT INTO public.crm_activity (record_id, kind, via, body, occurred_at)
      VALUES (t.record_id, 'note', 'system', 'Wrote STOP on WhatsApp: do not contact them on WhatsApp.', clock_timestamp());
    END IF;
    -- The owner hears about it (Host app alert), once per unanswered stretch.
    v_owner := COALESCE(t.assignee_email, (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = t.record_id
                                            ORDER BY o.is_main DESC, o.added_at LIMIT 1));
    v_alert := public.crm_4847_alert_raise(t.record_id, v_pipe, 'follow_up', left('Reply on WhatsApp: ' || v_name, 200), now(),
                 'wa_reply:' || t.id || ':' || to_char(COALESCE(
                   (SELECT max(x.occurred_at) FROM public.whatsapp_messages x WHERE x.thread_id = t.id AND x.direction = 'outbound'),
                   'epoch'::timestamptz), 'YYYYMMDDHH24MISSUS'),
                 jsonb_build_object('verb', 'whatsapp', 'thread_id', t.id));
    IF v_alert IS NOT NULL AND v_owner IS NOT NULL THEN
      PERFORM public.crm_4847_alert_notify(v_alert, ARRAY[v_owner], 'WhatsApp from ' || v_name,
                CASE WHEN v_kind = 'text' THEN left(m.body, 200) ELSE 'Sent a ' || v_kind END);
    END IF;
  END IF;
  RETURN jsonb_build_object('thread_id', t.id, 'message_id', m.id, 'record_id', t.record_id, 'duplicate', false, 'stop', v_stop);
END;
$$;

-- E7: a send state from Meta (S31.22). States only move forward; failed carries Meta's reason.
CREATE FUNCTION public.whatsapp_status_update(p_wamid text, p_status text, p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE m public.whatsapp_messages;
BEGIN
  IF p_status NOT IN ('sent','delivered','read','failed') THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023'; END IF;
  UPDATE public.whatsapp_messages x SET status = p_status, error = CASE WHEN p_status = 'failed' THEN left(COALESCE(p_error, 'Not sent'), 300) END
   WHERE x.wamid = p_wamid
     AND (p_status = 'failed' OR array_position(ARRAY['sending','sent','delivered','read'], COALESCE(x.status, 'sending'))
                                  < array_position(ARRAY['sending','sent','delivered','read'], p_status))
  RETURNING * INTO m;
  RETURN jsonb_build_object('found', m.id IS NOT NULL, 'status', m.status);
END;
$$;

-- E8: may this go out? The one server rule for the 24-hour window, STOP and Do not contact.
CREATE FUNCTION public.whatsapp_send_check(p_thread uuid, p_kind text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; v_rule text; v_left integer; s jsonb;
BEGIN
  SELECT * INTO t FROM public.whatsapp_threads WHERE id = p_thread;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'That chat is no longer here.'); END IF;
  SELECT value INTO s FROM public.ops_settings WHERE key = 'whatsapp';
  IF NOT COALESCE((s->>'inbox_live')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_live', 'message', 'WhatsApp moves into Admin on launch day.');
  END IF;
  IF s->>'disconnected_at' IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'disconnected', 'message', 'WhatsApp is disconnected: ' || COALESCE(s->>'disconnected_reason', 'Meta refused the token.'));
  END IF;
  IF t.opted_out_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'opted_out', 'message', 'They wrote STOP. Do not contact them on WhatsApp.');
  END IF;
  SELECT r.contact_rule INTO v_rule FROM public.crm_records r WHERE r.id = t.record_id;
  IF v_rule = 'do_not_contact' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'do_not_contact', 'message', 'This card says Do not contact.');
  END IF;
  v_left := CASE WHEN t.last_inbound_at IS NULL THEN 0
                 ELSE GREATEST(0, floor(extract(epoch FROM (t.last_inbound_at + interval '24 hours' - clock_timestamp())))::integer) END;
  IF p_kind <> 'template' AND v_left <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'window_closed', 'window_left_seconds', 0,
                              'message', 'Their last message was more than 24 hours ago. Send a template.');
  END IF;
  RETURN jsonb_build_object('ok', true, 'wa_e164', t.wa_e164, 'window_left_seconds', v_left, 'record_id', t.record_id);
END;
$$;

-- E8: what we sent (after Meta accepted it, or with the failure). Writes the outbound touch and clears the reply item.
CREATE FUNCTION public.whatsapp_record_outbound(p_thread uuid, p_kind text, p_body text, p_template text, p_wamid text,
                                                p_sender text, p_status text, p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; m public.whatsapp_messages;
BEGIN
  SELECT * INTO t FROM public.whatsapp_threads WHERE id = p_thread FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO public.whatsapp_messages (thread_id, wamid, direction, kind, body, template_name, status, error, sent_by_email, occurred_at)
  VALUES (t.id, NULLIF(p_wamid, ''), 'outbound', p_kind, left(p_body, 4096), p_template, p_status, left(p_error, 300),
          lower(btrim(p_sender)), clock_timestamp())
  RETURNING * INTO m;
  UPDATE public.whatsapp_threads SET last_message_at = m.occurred_at, unread = 0 WHERE id = t.id RETURNING * INTO t;
  IF p_status <> 'failed' THEN
    PERFORM public.whatsapp_4847_touch(t, m);
    IF t.record_id IS NOT NULL THEN
      UPDATE public.crm_alerts SET cleared_at = clock_timestamp(), cleared_by = lower(btrim(p_sender)), clear_reason = 'Replied on WhatsApp.'
       WHERE record_id = t.record_id AND dedupe_key LIKE 'wa_reply:' || t.id || ':%' AND cleared_at IS NULL;
    END IF;
  END IF;
  RETURN jsonb_build_object('message_id', m.id, 'status', m.status);
END;
$$;

-- E9: one chat export. Lines: [{at, author, text, media}]. The same line twice is added once.
CREATE FUNCTION public.whatsapp_import_lines(p_e164 text, p_file_name text, p_lines jsonb, p_actor text, p_record uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; l jsonb; v_added integer := 0; v_n integer := 0; v_media integer := 0; v_id uuid;
        v_key text; v_status text; v_imp uuid; v_us boolean;
BEGIN
  IF COALESCE(p_e164, '') !~ '^\+[0-9]{6,16}$' THEN
    -- No number in the export: it waits in Needs linking.
    INSERT INTO public.whatsapp_imports (file_name, wa_e164, lines, added, media, status, imported_by)
    VALUES (left(p_file_name, 200), NULL, jsonb_array_length(p_lines), 0, 0, 'needs_linking', p_actor) RETURNING id INTO v_imp;
    RETURN jsonb_build_object('import_id', v_imp, 'status', 'needs_linking', 'added', 0);
  END IF;
  t := public.whatsapp_4847_thread(p_e164, NULL);
  IF t.record_id IS NULL AND p_record IS NOT NULL THEN
    UPDATE public.whatsapp_threads SET record_id = p_record WHERE id = t.id RETURNING * INTO t;
  END IF;
  FOR l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_n := v_n + 1;
    v_us := COALESCE((l->>'ours')::boolean, false);
    v_key := md5(t.id::text || '|' || (l->>'at') || '|' || COALESCE(l->>'author', '') || '|' || COALESCE(l->>'text', '') || '|' || COALESCE(l->>'media', ''));
    INSERT INTO public.whatsapp_messages (thread_id, import_key, direction, kind, body, imported, import_author, occurred_at, media_ref)
    VALUES (t.id, v_key, CASE WHEN v_us THEN 'outbound' ELSE 'inbound' END,
            CASE WHEN l->>'media' IS NOT NULL THEN 'document' ELSE 'text' END,
            left(COALESCE(l->>'text', ''), 4096), true, left(l->>'author', 120), (l->>'at')::timestamptz, l->>'media')
    ON CONFLICT (import_key) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      v_added := v_added + 1;
      IF l->>'media' IS NOT NULL THEN v_media := v_media + 1; END IF;
    END IF;
  END LOOP;
  UPDATE public.whatsapp_threads SET last_message_at = GREATEST(last_message_at,
         (SELECT max(occurred_at) FROM public.whatsapp_messages x WHERE x.thread_id = t.id)) WHERE id = t.id;
  v_status := CASE WHEN t.record_id IS NULL THEN 'needs_linking' ELSE 'imported' END;
  INSERT INTO public.whatsapp_imports (file_name, wa_e164, record_id, thread_id, lines, added, media, status, imported_by)
  VALUES (left(p_file_name, 200), p_e164, t.record_id, t.id, v_n, v_added, v_media, v_status, p_actor) RETURNING id INTO v_imp;
  RETURN jsonb_build_object('import_id', v_imp, 'thread_id', t.id, 'record_id', t.record_id, 'status', v_status,
                            'lines', v_n, 'added', v_added, 'media', v_media);
END;
$$;

-- E7 calls (S40): connect rings; terminate logs the call; nobody answered is a missed call in Next up.
CREATE FUNCTION public.whatsapp_call_event(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; g public.whatsapp_ringing; v_owner text; v_call jsonb; v_pipe text; v_name text; v_alert uuid;
BEGIN
  IF COALESCE(p->>'from', '') !~ '^\+[0-9]{6,16}$' OR NULLIF(p->>'call_id', '') IS NULL THEN
    RAISE EXCEPTION 'invalid_call' USING ERRCODE = '22023';
  END IF;
  t := public.whatsapp_4847_thread(p->>'from', NULLIF(p->>'name', ''));
  IF p->>'event' = 'connect' THEN
    v_owner := COALESCE(t.assignee_email, (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = t.record_id
                                            ORDER BY o.is_main DESC, o.added_at LIMIT 1));
    INSERT INTO public.whatsapp_ringing (call_id, thread_id, wa_e164, record_id, owner_email, offer_sdp, started_at)
    VALUES (p->>'call_id', t.id, t.wa_e164, t.record_id, v_owner, left(p->>'sdp', 20000), COALESCE((p->>'at')::timestamptz, now()))
    ON CONFLICT (call_id) DO NOTHING;
    RETURN jsonb_build_object('ringing', true, 'thread_id', t.id, 'owner', v_owner);
  END IF;
  -- terminate
  UPDATE public.whatsapp_ringing SET ended_at = COALESCE(ended_at, now()) WHERE call_id = p->>'call_id' RETURNING * INTO g;
  v_call := public.crm_call_ingest('whatsapp', jsonb_build_object(
              'call_id', p->>'call_id', 'direction', 'inbound', 'number', t.wa_e164, 'team_email', g.answered_by,
              'started_at', COALESCE(g.started_at, (p->>'at')::timestamptz, now()),
              'answered', g.answered_by IS NOT NULL, 'duration_seconds', NULLIF(p->>'duration', '')::integer));
  INSERT INTO public.whatsapp_messages (thread_id, wamid, direction, kind, body, occurred_at)
  VALUES (t.id, 'call:' || (p->>'call_id'), 'inbound', 'call',
          CASE WHEN g.answered_by IS NULL THEN 'Missed WhatsApp call' ELSE 'WhatsApp call' END, COALESCE(g.started_at, now()))
  ON CONFLICT (wamid) DO NOTHING;
  IF g.answered_by IS NULL AND t.record_id IS NOT NULL THEN
    SELECT r.pipeline, r.name INTO v_pipe, v_name FROM public.crm_records r WHERE r.id = t.record_id;
    v_alert := public.crm_4847_alert_raise(t.record_id, v_pipe, 'missed_wa_call', left('Missed WhatsApp call: ' || v_name, 200), now(),
                 'missed_wa_call:' || (p->>'call_id'), jsonb_build_object('verb', 'call', 'number', t.wa_e164, 'thread_id', t.id));
    IF v_alert IS NOT NULL AND g.owner_email IS NOT NULL THEN
      PERFORM public.crm_4847_alert_notify(v_alert, ARRAY[g.owner_email], 'Missed WhatsApp call', v_name || ' called on WhatsApp. Call back on PressOne.');
    END IF;
  END IF;
  RETURN jsonb_build_object('ended', true, 'answered', g.answered_by IS NOT NULL, 'call', v_call);
END;
$$;

CREATE FUNCTION public.whatsapp_set_connection(p_ok boolean, p_reason text DEFAULT NULL) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  UPDATE public.ops_settings SET value = value || jsonb_build_object(
           'disconnected_at', CASE WHEN p_ok THEN NULL ELSE COALESCE(value->>'disconnected_at', now()::text) END,
           'disconnected_reason', CASE WHEN p_ok THEN NULL ELSE left(p_reason, 200) END),
         updated_by = 'system', updated_at = now()
   WHERE key = 'whatsapp'
$$;

CREATE FUNCTION public.whatsapp_templates_sync(p_templates jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_n integer;
BEGIN
  INSERT INTO public.whatsapp_templates (name, language, category, status, body, synced_at)
  SELECT x->>'name', x->>'language', lower(x->>'category'), lower(x->>'status'), x->'components', now()
    FROM jsonb_array_elements(p_templates) x WHERE x->>'name' IS NOT NULL AND x->>'language' IS NOT NULL
  ON CONFLICT (name, language) DO UPDATE SET category = EXCLUDED.category, status = EXCLUDED.status, body = EXCLUDED.body, synced_at = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- E7: the stored copy of a message's photo or file.
CREATE FUNCTION public.whatsapp_media_set(p_message uuid, p_path text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ UPDATE public.whatsapp_messages SET media_path = p_path WHERE id = p_message $$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.whatsapp_ingest_message(jsonb)', 'public.whatsapp_status_update(text,text,text)',
                           'public.whatsapp_send_check(uuid,text)',
                           'public.whatsapp_record_outbound(uuid,text,text,text,text,text,text,text)',
                           'public.whatsapp_import_lines(text,text,jsonb,text,uuid)', 'public.whatsapp_call_event(jsonb)',
                           'public.whatsapp_set_connection(boolean,text)', 'public.whatsapp_templates_sync(jsonb)',
                           'public.whatsapp_media_set(uuid,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$g$;

-- ---------------------------------------------------------------------------
-- Team RPCs (Admin)
-- ---------------------------------------------------------------------------
-- E8, E9: who is sending (the Hosts and creators area), for the signature line and the log.
CREATE FUNCTION public.outreach_whoami() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object('email', v.actor_email, 'name', public.ops_name(v.actor_email), 'via', v.via);
END;
$$;

CREATE FUNCTION public.whatsapp_inbox(p_scope text DEFAULT 'mine', p_filter text DEFAULT 'all', p_search text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; s jsonb; v_q text := lower(NULLIF(btrim(p_search), ''));
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF COALESCE(p_scope, 'mine') NOT IN ('mine','everyone') OR COALESCE(p_filter, 'all') NOT IN ('all','needs_reply','unlinked') THEN
    RAISE EXCEPTION 'invalid_filter: Show mine or everyone''s; all, needs a reply or needs linking.' USING ERRCODE = '22023';
  END IF;
  SELECT value INTO s FROM public.ops_settings WHERE key = 'whatsapp';
  RETURN jsonb_build_object(
    'live', COALESCE((s->>'inbox_live')::boolean, false), 'calls_live', COALESCE((s->>'calls_live')::boolean, false),
    'disconnected', s->>'disconnected_at' IS NOT NULL, 'disconnected_reason', s->>'disconnected_reason',
    'imports_unlinked', (SELECT count(*) FROM public.whatsapp_imports i WHERE i.status = 'needs_linking'),
    'items', COALESCE((
      SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'id', t.id, 'number', t.wa_e164, 'name', COALESCE(r.name, t.profile_name), 'record_id', t.record_id,
               'pipeline', r.pipeline, 'unread', t.unread, 'last_at', t.last_message_at,
               'last', (SELECT CASE WHEN m.kind = 'text' THEN m.body WHEN m.kind = 'template' THEN 'Template: ' || m.template_name
                                    ELSE initcap(m.kind) END
                          FROM public.whatsapp_messages m WHERE m.thread_id = t.id ORDER BY m.occurred_at DESC LIMIT 1),
               'assignee', CASE WHEN t.assignee_email IS NOT NULL THEN public.ops_name(t.assignee_email) END, 'assignee_email', t.assignee_email,
               'window_left_seconds', CASE WHEN t.last_inbound_at IS NULL THEN 0
                                            ELSE GREATEST(0, floor(extract(epoch FROM (t.last_inbound_at + interval '24 hours' - now())))::integer) END,
               'opted_out', t.opted_out_at IS NOT NULL)) ORDER BY t.last_message_at DESC NULLS LAST)
        FROM public.whatsapp_threads t LEFT JOIN public.crm_records r ON r.id = t.record_id
       WHERE (p_scope = 'everyone' OR t.assignee_email = v.actor_email
              OR EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = t.record_id AND o.owner_email = v.actor_email))
         AND (p_filter <> 'unlinked' OR t.record_id IS NULL)
         AND (p_filter <> 'needs_reply' OR (t.last_inbound_at IS NOT NULL AND t.last_inbound_at >= COALESCE(
               (SELECT max(m.occurred_at) FROM public.whatsapp_messages m WHERE m.thread_id = t.id AND m.direction = 'outbound' AND NOT m.imported), 'epoch')))
         AND (v_q IS NULL OR lower(COALESCE(r.name, '') || ' ' || COALESCE(t.profile_name, '') || ' ' || t.wa_e164) LIKE '%' || v_q || '%')), '[]'::jsonb));
END;
$$;

CREATE FUNCTION public.whatsapp_thread(p_thread uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; t public.whatsapp_threads; r public.crm_records; x public.crm_record_pipelines;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO t FROM public.whatsapp_threads WHERE id = p_thread;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That chat is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO r FROM public.crm_records WHERE id = t.record_id;
  SELECT * INTO x FROM public.crm_record_pipelines WHERE record_id = t.record_id AND is_home;
  RETURN jsonb_build_object(
    'thread', jsonb_strip_nulls(jsonb_build_object('id', t.id, 'number', t.wa_e164, 'name', COALESCE(r.name, t.profile_name),
                'record_id', t.record_id, 'assignee_email', t.assignee_email, 'assignee', CASE WHEN t.assignee_email IS NOT NULL THEN public.ops_name(t.assignee_email) END,
                'opted_out', t.opted_out_at IS NOT NULL, 'country', public.whatsapp_4847_country(t.wa_e164),
                'window_left_seconds', CASE WHEN t.last_inbound_at IS NULL THEN 0
                                             ELSE GREATEST(0, floor(extract(epoch FROM (t.last_inbound_at + interval '24 hours' - now())))::integer) END)),
    'card', CASE WHEN r.id IS NULL THEN NULL ELSE jsonb_strip_nulls(jsonb_build_object('id', r.id, 'pipeline', r.pipeline, 'name', r.name,
                'stage', public.crm_stage_def(r.pipeline, x.stage)->>'label', 'grade', x.grade, 'next_action', r.next_action, 'due_on', r.due_on,
                'contact_rule', r.contact_rule,
                'owner', (SELECT public.ops_name(o.owner_email) FROM public.crm_record_owners o WHERE o.record_id = r.id ORDER BY o.is_main DESC, o.added_at LIMIT 1))) END,
    'messages', COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                  'id', m.id, 'direction', m.direction, 'kind', m.kind, 'body', m.body, 'template', m.template_name,
                  'status', m.status, 'error', m.error, 'at', m.occurred_at, 'imported', m.imported, 'author', m.import_author,
                  'has_media', m.media_path IS NOT NULL OR m.media_ref IS NOT NULL,
                  'sent_by', public.ops_name(m.sent_by_email))) ORDER BY m.imported DESC, m.occurred_at)
                  FROM public.whatsapp_messages m WHERE m.thread_id = t.id), '[]'::jsonb));
END;
$$;

CREATE FUNCTION public.whatsapp_thread_read(p_thread uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  UPDATE public.whatsapp_threads SET unread = 0 WHERE id = p_thread;
END;
$$;

CREATE FUNCTION public.whatsapp_thread_assign(p_thread uuid, p_email text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_to text := lower(btrim(COALESCE(p_email, '')));
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_to <> '' AND NOT EXISTS (SELECT 1 FROM public.admin_users a WHERE lower(a.email) = v_to AND a.status = 'active'
                                UNION ALL SELECT 1 FROM public.admin_team_members m WHERE lower(m.email) = v_to AND m.status = 'active') THEN
    RAISE EXCEPTION 'invalid_person: Pick someone on the team.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.whatsapp_threads SET assignee_email = NULLIF(v_to, '') WHERE id = p_thread;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That chat is no longer here.' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('thread_id', p_thread, 'assignee', public.ops_name(NULLIF(v_to, '')));
END;
$$;

-- Needs linking → Link to a card (S39.3). Its live messages become touches on the card then.
CREATE FUNCTION public.whatsapp_thread_link(p_thread uuid, p_record uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; t public.whatsapp_threads; m public.whatsapp_messages;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found: That card is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.whatsapp_threads SET record_id = p_record,
         assignee_email = COALESCE(assignee_email, (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = p_record
                                                     ORDER BY o.is_main DESC, o.added_at LIMIT 1))
   WHERE id = p_thread AND record_id IS NULL RETURNING * INTO t;
  IF NOT FOUND THEN RAISE EXCEPTION 'already_linked: That chat is already on a card.' USING ERRCODE = '22023'; END IF;
  FOR m IN SELECT * FROM public.whatsapp_messages x WHERE x.thread_id = t.id AND NOT x.imported ORDER BY x.occurred_at LOOP
    PERFORM public.whatsapp_4847_touch(t, m);
  END LOOP;
  UPDATE public.whatsapp_imports SET record_id = p_record, status = 'imported' WHERE thread_id = t.id AND status = 'needs_linking';
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.whatsapp_link', 'crm_record', p_record::text,
                                jsonb_build_object('thread_id', t.id), 'Linked a WhatsApp chat from Needs linking');
  RETURN jsonb_build_object('thread_id', t.id, 'record_id', p_record);
END;
$$;

-- Approved templates with Meta's price for the person's country (S39.6).
CREATE FUNCTION public.whatsapp_templates_list(p_thread uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_country text; v_prices jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT public.whatsapp_4847_country(t.wa_e164) INTO v_country FROM public.whatsapp_threads t WHERE t.id = p_thread;
  SELECT s.value->'prices' INTO v_prices FROM public.ops_settings s WHERE s.key = 'whatsapp';
  RETURN jsonb_build_object('country', v_country, 'items', COALESCE((
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('name', w.name, 'language', w.language, 'category', w.category,
             'body', w.body, 'price_usd', v_prices->COALESCE(v_country, 'NG')->>COALESCE(w.category, 'marketing'))) ORDER BY w.name)
      FROM public.whatsapp_templates w WHERE w.status = 'approved'), '[]'::jsonb));
END;
$$;

-- Ringing for me (S40.2): the owner first; everyone with calls on after 10 seconds; first to answer takes it.
CREATE FUNCTION public.whatsapp_ringing_for_me() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_on boolean; v_live boolean;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT COALESCE((s.value->>'calls_live')::boolean, false) INTO v_live FROM public.ops_settings s WHERE s.key = 'whatsapp';
  SELECT COALESCE(p.whatsapp_calls_on, false) INTO v_on FROM public.outreach_person_settings p WHERE p.email = v.actor_email;
  IF NOT COALESCE(v_live, false) OR NOT COALESCE(v_on, false) THEN
    RETURN jsonb_build_object('on', false, 'items', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('on', true, 'items', COALESCE((
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('call_id', g.call_id, 'thread_id', g.thread_id, 'number', g.wa_e164,
             'name', (SELECT r.name FROM public.crm_records r WHERE r.id = g.record_id), 'record_id', g.record_id,
             'started_at', g.started_at, 'mine', g.owner_email = v.actor_email)) ORDER BY g.started_at)
      FROM public.whatsapp_ringing g
     WHERE g.ended_at IS NULL AND g.answered_by IS NULL AND NOT (v.actor_email = ANY (g.declined_by))
       AND g.started_at > now() - interval '90 seconds'
       AND (g.owner_email = v.actor_email OR g.owner_email IS NULL OR g.started_at <= now() - interval '10 seconds')), '[]'::jsonb));
END;
$$;

-- Answer: first to answer takes it (returns the offer for the browser); Decline: stops ringing for me.
CREATE FUNCTION public.whatsapp_call_take(p_call_id text, p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; g public.whatsapp_ringing;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_action = 'decline' THEN
    UPDATE public.whatsapp_ringing SET declined_by = array_append(declined_by, v.actor_email)
     WHERE call_id = p_call_id AND NOT (v.actor_email = ANY (declined_by));
    RETURN jsonb_build_object('declined', true);
  ELSIF p_action <> 'answer' THEN
    RAISE EXCEPTION 'invalid_action' USING ERRCODE = '22023';
  END IF;
  UPDATE public.whatsapp_ringing SET answered_by = v.actor_email, answered_at = now()
   WHERE call_id = p_call_id AND answered_by IS NULL AND ended_at IS NULL RETURNING * INTO g;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'taken: Someone else answered, or the call ended.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('call_id', g.call_id, 'offer_sdp', g.offer_sdp, 'record_id', g.record_id, 'thread_id', g.thread_id);
END;
$$;

-- Media opens in place: the path, for whatsapp-send to sign for 5 minutes.
CREATE FUNCTION public.whatsapp_media_access(p_message uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; m public.whatsapp_messages;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO m FROM public.whatsapp_messages WHERE id = p_message;
  IF NOT FOUND OR m.media_path IS NULL THEN RAISE EXCEPTION 'no_media: This message has no stored file.' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('bucket', 'whatsapp-media', 'path', m.media_path);
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.whatsapp_inbox(text,text,text)', 'public.whatsapp_thread(uuid)', 'public.whatsapp_thread_read(uuid)',
                           'public.whatsapp_thread_assign(uuid,text)', 'public.whatsapp_thread_link(uuid,uuid)',
                           'public.whatsapp_templates_list(uuid)', 'public.whatsapp_ringing_for_me()',
                           'public.whatsapp_call_take(text,text)', 'public.whatsapp_media_access(uuid)', 'public.outreach_whoami()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;

COMMIT;
