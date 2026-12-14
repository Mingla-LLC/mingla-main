-- #4847 M47: fixes from the outreach CRM audit (WhatsApp, Email, data and board). Every function here is a
-- CREATE OR REPLACE of its latest definition (named on each), or a new RPC; grants, SECURITY DEFINER and
-- search_path follow the function it replaces. Re-running the file changes nothing more.
--
-- WhatsApp
--   A  whatsapp_ingest_message: a message from a number on no card now tells the owners and admins (and the chat's
--      assignee) once per unanswered stretch, through the same Mentions + admin.team_mention path as a card alert
--      (crm_alerts needs a card, so the mention carries the chat instead). whatsapp_unread_count: the Messages tab
--      badge (chats with unread messages, linked or not).
--   B  whatsapp_templates.twilio_content_sid (HX + 32 hex, nullable). whatsapp_templates_list: on the Twilio route
--      only templates with a Content SID are listed (each carries content_sid); the price is the person's own
--      country (+1 US, +234 NG, else no price; no fall back to Nigeria). whatsapp_thread: each template message
--      carries its stored language and its name, so Retry re-sends the same template.
--   D  crm_card_phone_search: cards by phone digits (Link to a card). whatsapp_thread_link also keeps the chat's
--      number on the card as a phone identifier when no identifier on the card already matches it.
--   E  whatsapp_send_check / whatsapp_inbox: the provider, and a disconnected reason that does not name Meta on the
--      Twilio route.
--   F  whatsapp_inbox_live_set: owners and admins switch the WhatsApp inbox on or off (logged as setting_changed).
--   L  whatsapp_import_lines skips an imported "their" line that is a quote of one of our lines; the quote copies
--      already imported are deleted (imported, inbound, longer than 40 characters, and an outbound message at or
--      before it in the same chat starts with the same 40 characters).
-- Email
--   G  admin_email_inbox: the row limit applies inside (one row per thread, newest first), counts come from one
--      grouped pass, the owner shown is the main owner first, and every row carries email_id (for Link to a card).
--   H  crm_4847_thread_key: Gmail's thread id when an email has one (md5 past 100 characters); an email with none joins
--      the Gmail conversation on its card with the same subject, else the card and an md5 of the subject; off a card,
--      the one email. Known limits: two connector-only emails on one card with the same subject ("Hello") are one thread; a thread's
--      read mark (crm_email_thread_reads) keyed the old way is not found, so a thread may show "New reply" once.
--   I  crm_card_email_thread and crm_card_email_reply_target carry reply_to: the last address that wrote to us in
--      the thread (not a Mingla address), else the card's email. admin-send-email sends a reply there.
--   J  crm_email_link: an email on no card (and the rest of its Gmail thread) goes onto a card.
-- Board
--   M  crm_board_list: the card's preview line skips notes written by the data move ("Name put back to ...",
--      via = 'data_move'); they stay in History.
--   N  crm_review_confirm_unchanged: a person confirms every Needs review card whose suggested stage is the stage
--      it is in already (up to 500 a call), with one reason; each card is audited as a confirm; returns the count.
--   O  host_library_list: sort last_activity (the newest of the last upload and the card's last touch, note or
--      move), returned as last_activity_at.
--
-- Probe M47:
--   select count(*) from information_schema.columns where table_name = 'whatsapp_templates' and column_name = 'twilio_content_sid'; -- 1
--   select max(char_length(public.crm_4847_thread_key(e))) from public.crm_email_log e;   -- at most 74 with a card
-- Rollback: re-run the definitions named on each function (M9, M12/M29, M18, M30, M38, M39, M46); DROP FUNCTION
--   whatsapp_4847_notify_unlinked, whatsapp_unread_count, crm_card_phone_search, whatsapp_inbox_live_set,
--   crm_email_link, crm_review_confirm_unchanged; ALTER TABLE whatsapp_templates DROP COLUMN twilio_content_sid.
--   The deleted quote copies are not restored (re-importing the export adds them back).

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- B. A Twilio template is sent by its Content SID
-- ---------------------------------------------------------------------------
ALTER TABLE public.whatsapp_templates ADD COLUMN IF NOT EXISTS twilio_content_sid text;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_templates_twilio_content_sid_check') THEN
    ALTER TABLE public.whatsapp_templates ADD CONSTRAINT whatsapp_templates_twilio_content_sid_check
      CHECK (twilio_content_sid IS NULL OR twilio_content_sid ~ '^HX[0-9a-fA-F]{32}$');
  END IF;
END
$c$;

-- ---------------------------------------------------------------------------
-- A. A message from a number on no card tells the owners and admins
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.whatsapp_4847_notify_unlinked(t public.whatsapp_threads, m public.whatsapp_messages) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_email text; v_uid uuid; v_mention uuid; v_told text[] := ARRAY[]::text[]; v_src uuid; v_who text;
        v_title text; v_body text; v_link text := 'https://admin.usemingla.com/#/messages?tab=whatsapp';
BEGIN
  IF t.record_id IS NOT NULL OR m.imported OR m.direction <> 'inbound' THEN RETURN v_told; END IF;
  v_who := COALESCE(NULLIF(btrim(t.profile_name), ''), t.wa_e164);
  -- Once per unanswered stretch: the stretch is named by our last reply in the chat.
  v_src := md5('wa_unlinked:' || t.id::text || ':' || to_char(COALESCE(
             (SELECT max(x.occurred_at) FROM public.whatsapp_messages x WHERE x.thread_id = t.id AND x.direction = 'outbound'),
             'epoch'::timestamptz), 'YYYYMMDDHH24MISSUS'))::uuid;
  v_title := left(public.ops_one_line('WhatsApp from ' || v_who || ' (needs linking)'), 150);
  v_body := left(COALESCE(public.ops_one_line(CASE WHEN m.kind = 'text' THEN m.body ELSE 'Sent a ' || m.kind END), v_title), 280);
  FOR v_email IN
    SELECT DISTINCT lower(btrim(e)) FROM (
      SELECT a.email AS e FROM public.admin_users a WHERE a.status = 'active' AND a.role IN ('owner', 'admin')
      UNION ALL SELECT t.assignee_email) s
     WHERE btrim(COALESCE(e, '')) <> '' ORDER BY 1
  LOOP
    v_uid := NULL;
    SELECT u.id INTO v_uid FROM auth.users u
     WHERE lower(btrim(u.email)) = v_email AND public.issue_3720_active_team_member(u.id)
     ORDER BY u.created_at LIMIT 1;
    CONTINUE WHEN v_uid IS NULL;
    v_mention := NULL;
    INSERT INTO public.team_mentions (source_kind, source_id, actor_user_id, target_user_id, body_excerpt, deep_link, event_kind, push)
    VALUES ('crm_record', v_src, NULL, v_uid, v_body, v_link, 'alert', true)
    ON CONFLICT (source_kind, source_id, target_user_id) DO NOTHING
    RETURNING id INTO v_mention;
    CONTINUE WHEN v_mention IS NULL;
    INSERT INTO public.notification_outbox (category_key, user_id, country_code, payload, idempotency_key, status)
    VALUES ('admin.team_mention', v_uid, NULL,
      jsonb_build_object('title', v_title, 'body', v_body, 'mention_id', v_mention, 'source_kind', 'crm_record',
                         'source_id', v_src, 'deep_link', v_link, 'record_name', v_who, 'alert_kind', 'follow_up'),
      'admin.team_mention:' || v_mention::text, 'pending')
    ON CONFLICT (idempotency_key) DO NOTHING;
    v_told := v_told || v_email;
  END LOOP;
  RETURN v_told;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_4847_notify_unlinked(public.whatsapp_threads, public.whatsapp_messages) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_4847_notify_unlinked(public.whatsapp_threads, public.whatsapp_messages) TO service_role;

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M47: a chat on no card tells the owners and admins.
CREATE OR REPLACE FUNCTION public.whatsapp_ingest_message(p jsonb) RETURNS jsonb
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
  ELSE
    -- #4847 M47: nobody owns a number on no card yet, so the owners and admins hear about it (and link it).
    PERFORM public.whatsapp_4847_notify_unlinked(t, m);
  END IF;
  RETURN jsonb_build_object('thread_id', t.id, 'message_id', m.id, 'record_id', t.record_id, 'duplicate', false, 'stop', v_stop);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_ingest_message(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_ingest_message(jsonb) TO service_role;

-- The Messages › WhatsApp tab badge: chats with unread messages (linked or not).
CREATE OR REPLACE FUNCTION public.whatsapp_unread_count() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object(
    'threads', (SELECT count(*) FROM public.whatsapp_threads t WHERE t.unread > 0),
    'unlinked', (SELECT count(*) FROM public.whatsapp_threads t WHERE t.unread > 0 AND t.record_id IS NULL));
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_unread_count() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_unread_count() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- E. The send rule names the right provider
-- ---------------------------------------------------------------------------
-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M47: on the Twilio route the disconnected reason does
-- not name Meta's token.
CREATE OR REPLACE FUNCTION public.whatsapp_send_check(p_thread uuid, p_kind text) RETURNS jsonb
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
    RETURN jsonb_build_object('ok', false, 'code', 'disconnected', 'message', 'WhatsApp sending is paused: ' ||
      COALESCE(s->>'disconnected_reason', CASE WHEN s->>'provider' = 'twilio' THEN 'Twilio refused the send.' ELSE 'Meta refused the token.' END));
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
REVOKE ALL ON FUNCTION public.whatsapp_send_check(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_send_check(uuid, text) TO service_role;

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M47: the provider and the unread count.
CREATE OR REPLACE FUNCTION public.whatsapp_inbox(p_scope text DEFAULT 'mine', p_filter text DEFAULT 'all', p_search text DEFAULT NULL) RETURNS jsonb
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
    'provider', CASE WHEN s->>'provider' = 'twilio' THEN 'twilio' ELSE 'meta' END,
    'disconnected', s->>'disconnected_at' IS NOT NULL, 'disconnected_reason', s->>'disconnected_reason',
    'imports_unlinked', (SELECT count(*) FROM public.whatsapp_imports i WHERE i.status = 'needs_linking'),
    'unread_threads', (SELECT count(*) FROM public.whatsapp_threads t WHERE t.unread > 0),
    'items', COALESCE((
      SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'id', t.id, 'number', t.wa_e164, 'name', COALESCE(r.name, t.profile_name), 'record_id', t.record_id,
               'profile_name', t.profile_name,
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
REVOKE ALL ON FUNCTION public.whatsapp_inbox(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_inbox(text, text, text) TO authenticated, service_role;

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M47: the provider and profile name on the thread,
-- and each template message's stored language and name (Retry re-sends the same template).
CREATE OR REPLACE FUNCTION public.whatsapp_thread(p_thread uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; t public.whatsapp_threads; r public.crm_records; x public.crm_record_pipelines; v_provider text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO t FROM public.whatsapp_threads WHERE id = p_thread;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That chat is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO r FROM public.crm_records WHERE id = t.record_id;
  SELECT * INTO x FROM public.crm_record_pipelines WHERE record_id = t.record_id AND is_home;
  SELECT CASE WHEN s.value->>'provider' = 'twilio' THEN 'twilio' ELSE 'meta' END INTO v_provider
    FROM public.ops_settings s WHERE s.key = 'whatsapp';
  RETURN jsonb_build_object(
    'thread', jsonb_strip_nulls(jsonb_build_object('id', t.id, 'number', t.wa_e164, 'name', COALESCE(r.name, t.profile_name),
                'profile_name', t.profile_name, 'provider', COALESCE(v_provider, 'meta'),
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
                  'template_language', tp.language, 'template_label', tp.name,
                  'status', m.status, 'error', m.error, 'at', m.occurred_at, 'imported', m.imported, 'author', m.import_author,
                  'has_media', m.media_path IS NOT NULL OR m.media_ref IS NOT NULL,
                  'sent_by', public.ops_name(m.sent_by_email))) ORDER BY m.imported DESC, m.occurred_at)
                  FROM public.whatsapp_messages m
                  LEFT JOIN LATERAL (SELECT w.name, w.language FROM public.whatsapp_templates w
                                      WHERE m.template_name IS NOT NULL AND (w.name = m.template_name OR w.twilio_content_sid = m.template_name)
                                      ORDER BY (w.twilio_content_sid = m.template_name) DESC NULLS LAST, w.language LIMIT 1) tp ON true
                 WHERE m.thread_id = t.id), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_thread(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_thread(uuid) TO authenticated, service_role;

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M47: on Twilio only templates with a Content SID;
-- the price is the person's own country (none for a country without a price).
CREATE OR REPLACE FUNCTION public.whatsapp_templates_list(p_thread uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_country text; v_prices jsonb; v_twilio boolean;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT public.whatsapp_4847_country(t.wa_e164) INTO v_country FROM public.whatsapp_threads t WHERE t.id = p_thread;
  SELECT s.value->'prices', COALESCE(s.value->>'provider' = 'twilio', false) INTO v_prices, v_twilio
    FROM public.ops_settings s WHERE s.key = 'whatsapp';
  v_twilio := COALESCE(v_twilio, false);
  RETURN jsonb_build_object('country', v_country, 'provider', CASE WHEN v_twilio THEN 'twilio' ELSE 'meta' END,
    'hidden_without_sid', CASE WHEN v_twilio THEN (SELECT count(*) FROM public.whatsapp_templates w
                                                    WHERE w.status = 'approved' AND w.twilio_content_sid IS NULL) END,
    'items', COALESCE((
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('name', w.name, 'language', w.language, 'category', w.category,
             'body', w.body, 'content_sid', w.twilio_content_sid,
             'price_usd', CASE WHEN v_country IN ('NG', 'US') THEN v_prices->v_country->>COALESCE(w.category, 'marketing') END)) ORDER BY w.name)
      FROM public.whatsapp_templates w
     WHERE w.status = 'approved' AND (NOT v_twilio OR w.twilio_content_sid IS NOT NULL)), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_templates_list(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_templates_list(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- D. Linking: find a card by its number; keep the number on the card
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crm_card_phone_search(p_query text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_d text := regexp_replace(COALESCE(p_query, ''), '[^0-9]', '', 'g');
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_d := ltrim(v_d, '0');                     -- 0803… (a national number) matches +234803…
  IF char_length(v_d) < 6 THEN RETURN jsonb_build_object('items', '[]'::jsonb); END IF;
  v_d := left(v_d, 16);
  RETURN jsonb_build_object('items', COALESCE((
    SELECT jsonb_agg(public.crm_record_lite_json(r) || jsonb_build_object('pipeline', r.pipeline, 'phone', q.value) ORDER BY r.name, r.id)
      FROM (SELECT DISTINCT ON (i.record_id) i.record_id, i.value
              FROM public.crm_record_identifiers i
             WHERE i.kind = 'phone' AND regexp_replace(i.value_key, '[^0-9]', '', 'g') LIKE '%' || v_d || '%'
             ORDER BY i.record_id, i.created_at
             LIMIT 50) q
      JOIN public.crm_records r ON r.id = q.record_id
     WHERE r.deleted_at IS NULL AND r.archived_at IS NULL AND r.merged_into_id IS NULL AND r.pipeline IN ('hosts', 'creators')), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_card_phone_search(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_card_phone_search(text) TO authenticated, service_role;

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M47: the chat's number goes onto the card as a phone
-- identifier when no phone on the card matches it yet.
CREATE OR REPLACE FUNCTION public.whatsapp_thread_link(p_thread uuid, p_record uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; t public.whatsapp_threads; m public.whatsapp_messages; v_added boolean := false;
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
  IF NOT (p_record = ANY (public.crm_4847_cards_for_phone(t.wa_e164))) THEN
    INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    VALUES (p_record, 'phone', t.wa_e164, public.crm_ident_key('phone', t.wa_e164), v.actor_email)
    ON CONFLICT (record_id, kind, value_key) DO NOTHING;
    v_added := FOUND;
  END IF;
  FOR m IN SELECT * FROM public.whatsapp_messages x WHERE x.thread_id = t.id AND NOT x.imported ORDER BY x.occurred_at LOOP
    PERFORM public.whatsapp_4847_touch(t, m);
  END LOOP;
  UPDATE public.whatsapp_imports SET record_id = p_record, status = 'imported' WHERE thread_id = t.id AND status = 'needs_linking';
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.whatsapp_link', 'crm_record', p_record::text,
                                jsonb_build_object('thread_id', t.id, 'phone_added', v_added), 'Linked a WhatsApp chat from Needs linking');
  RETURN jsonb_build_object('thread_id', t.id, 'record_id', p_record, 'phone_added', v_added);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_thread_link(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_thread_link(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- F. Owners and admins switch the WhatsApp inbox on or off
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.whatsapp_inbox_live_set(p_on boolean, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_before jsonb; v_after jsonb; v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF public.admin_team_role() IS DISTINCT FROM 'owner' AND public.admin_team_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'forbidden: Only the owner or an admin can switch the WhatsApp inbox on or off.' USING ERRCODE = '42501';
  END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'invalid_setting: Say on or off.' USING ERRCODE = '22023'; END IF;
  SELECT s.value INTO v_before FROM public.ops_settings s WHERE s.key = 'whatsapp' FOR UPDATE;
  v_after := COALESCE(v_before, '{}'::jsonb) || jsonb_build_object('inbox_live', p_on);
  INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('whatsapp', v_after, v.actor_email)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
  PERFORM public.ops_log_write(v.actor_email, NULL, 'setting_changed', 'info', NULL, NULL, NULL,
    left(format('%s switched the WhatsApp inbox %s%s.', public.ops_name(v.actor_email), CASE WHEN p_on THEN 'on' ELSE 'off' END,
                COALESCE(': ' || v_reason, '')), 500),
    jsonb_build_object('key', 'whatsapp', 'field', 'inbox_live',
                       'before', COALESCE((v_before->>'inbox_live')::boolean, false), 'after', p_on));
  RETURN jsonb_build_object('inbox_live', p_on);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_inbox_live_set(boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_inbox_live_set(boolean, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- L. Quote copies in imported chats
-- ---------------------------------------------------------------------------
-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M47: a "their" line longer than 40 characters whose
-- first 40 characters are an earlier (or same-minute) line of ours in the chat is a quote of ours, not a message: skipped.
CREATE OR REPLACE FUNCTION public.whatsapp_import_lines(p_e164 text, p_file_name text, p_lines jsonb, p_actor text, p_record uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; l jsonb; v_added integer := 0; v_n integer := 0; v_media integer := 0; v_id uuid;
        v_key text; v_status text; v_imp uuid; v_us boolean; v_text text; v_quotes integer := 0;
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
    v_text := COALESCE(l->>'text', '');
    IF NOT v_us AND char_length(v_text) > 40 AND EXISTS (
         SELECT 1 FROM public.whatsapp_messages o
          WHERE o.thread_id = t.id AND o.direction = 'outbound' AND o.occurred_at <= (l->>'at')::timestamptz
            AND left(COALESCE(o.body, ''), 40) = left(v_text, 40)) THEN
      v_quotes := v_quotes + 1;
      CONTINUE;
    END IF;
    v_key := md5(t.id::text || '|' || (l->>'at') || '|' || COALESCE(l->>'author', '') || '|' || v_text || '|' || COALESCE(l->>'media', ''));
    INSERT INTO public.whatsapp_messages (thread_id, import_key, direction, kind, body, imported, import_author, occurred_at, media_ref)
    VALUES (t.id, v_key, CASE WHEN v_us THEN 'outbound' ELSE 'inbound' END,
            CASE WHEN l->>'media' IS NOT NULL THEN 'document' ELSE 'text' END,
            left(v_text, 4096), true, left(l->>'author', 120), (l->>'at')::timestamptz, l->>'media')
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
                            'lines', v_n, 'added', v_added, 'media', v_media, 'quotes_skipped', v_quotes);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_import_lines(text, text, jsonb, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_import_lines(text, text, jsonb, text, uuid) TO service_role;

-- The quote copies already imported (about 20 rows in production when written).
DELETE FROM public.whatsapp_messages m
 WHERE m.imported AND m.direction = 'inbound' AND char_length(COALESCE(m.body, '')) > 40
   AND EXISTS (SELECT 1 FROM public.whatsapp_messages o
                WHERE o.thread_id = m.thread_id AND o.direction = 'outbound' AND o.id <> m.id
                  AND o.occurred_at <= m.occurred_at AND left(COALESCE(o.body, ''), 40) = left(m.body, 40));

-- ---------------------------------------------------------------------------
-- H. Bounded email thread keys
-- ---------------------------------------------------------------------------
-- Replaces 20290116094847_issue_4847_m46_one_email_thread.sql.
-- Normalised subject: no Re:/Fwd:/Aw: prefixes, spaces collapsed, lower case.
CREATE OR REPLACE FUNCTION public.crm_4847_norm_subject(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT lower(btrim(regexp_replace(regexp_replace(COALESCE(p, ''), '\s+', ' ', 'g'),
                                    '^\s*((re|fwd?|aw)\s*(\[[0-9]+\])?\s*:\s*)+', '', 'i')))
$$;
REVOKE ALL ON FUNCTION public.crm_4847_norm_subject(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_norm_subject(text) TO service_role;

-- Gmail's thread id is the conversation whenever an email has one (bounded with md5 past 100 characters), so two
-- Gmail conversations with the same subject on one card stay apart. An email with no thread id (logged by the
-- connector) joins the Gmail conversation on the same card with the same subject, if there is one; otherwise the
-- card and an md5 of the subject; off a card, the email alone.
CREATE OR REPLACE FUNCTION public.crm_4847_thread_key(e public.crm_email_log) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN NULLIF(e.thread_id, '') IS NOT NULL THEN
      CASE WHEN char_length(e.thread_id) <= 100 THEN e.thread_id ELSE 'gt:' || md5(e.thread_id) END
    WHEN e.record_id IS NOT NULL AND s.subj <> '' THEN COALESCE(
      (SELECT CASE WHEN char_length(o.thread_id) <= 100 THEN o.thread_id ELSE 'gt:' || md5(o.thread_id) END
         FROM public.crm_email_log o
        WHERE o.record_id = e.record_id AND NULLIF(o.thread_id, '') IS NOT NULL
          AND public.crm_4847_norm_subject(o.subject) = s.subj
        ORDER BY COALESCE(o.sent_at, o.created_at), o.id LIMIT 1),
      'subj:' || e.record_id::text || ':' || md5(s.subj))
    ELSE 'id:' || e.id::text END
  FROM (SELECT public.crm_4847_norm_subject(e.subject) AS subj) s
$$;
REVOKE ALL ON FUNCTION public.crm_4847_thread_key(public.crm_email_log) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_thread_key(public.crm_email_log) TO service_role;

-- ---------------------------------------------------------------------------
-- G, J. Messages › Email
-- ---------------------------------------------------------------------------
-- Replaces 20290116094847_issue_4847_m46_one_email_thread.sql.
CREATE OR REPLACE FUNCTION public.admin_email_inbox(p_scope text DEFAULT 'mine', p_filter text DEFAULT 'all', p_search text DEFAULT NULL,
                                                    p_limit integer DEFAULT 100) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_q text := lower(NULLIF(btrim(p_search), ''));
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF COALESCE(p_scope, 'mine') NOT IN ('mine','everyone') OR COALESCE(p_filter, 'all') NOT IN ('all','needs_reply','unlinked') THEN
    RAISE EXCEPTION 'invalid_filter: Show mine or everyone''s; all, needs a reply or needs linking.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('items', COALESCE((
    WITH newest AS (
      SELECT DISTINCT ON (k.key) k.key, e.id, e.record_id, COALESCE(e.sent_at, e.created_at) AS last_at, e.direction
        FROM public.crm_email_log e
        CROSS JOIN LATERAL (SELECT public.crm_4847_thread_key(e) AS key) k
        LEFT JOIN public.crm_records r ON r.id = e.record_id
       WHERE (p_scope = 'everyone' OR EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = e.record_id AND o.owner_email = v.actor_email))
         AND (p_filter <> 'unlinked' OR e.record_id IS NULL)
         AND (v_q IS NULL OR lower(COALESCE(r.name, '') || ' ' || COALESCE(e.subject, '') || ' ' || COALESCE(e.snippet, '') || ' ' || e.from_address) LIKE '%' || v_q || '%')
       ORDER BY k.key, COALESCE(e.sent_at, e.created_at) DESC, e.id DESC
    ), page AS (
      SELECT n.* FROM newest n
       WHERE p_filter <> 'needs_reply' OR n.direction = 'inbound'
       ORDER BY n.last_at DESC, n.id DESC
       LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200)
    ), counts AS (
      SELECT p.key, count(*) AS n
        FROM page p JOIN public.crm_email_log x
          ON x.record_id IS NOT DISTINCT FROM p.record_id
         AND (p.record_id IS NOT NULL OR x.id = p.id OR x.thread_id = p.key)
         AND public.crm_4847_thread_key(x) = p.key
       GROUP BY p.key
    )
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'thread', p.key, 'open_id', CASE WHEN e.record_id IS NOT NULL THEN e.id END, 'email_id', e.id,
             'record_id', e.record_id, 'name', r.name,
             'pipeline', r.pipeline, 'subject', e.subject, 'snippet', e.snippet, 'direction', e.direction,
             'from', CASE WHEN e.direction = 'inbound' THEN e.from_address END,
             'last_at', p.last_at, 'mailbox', e.mailbox, 'source', e.source,
             'opened', e.opened_at IS NOT NULL,
             'owner', (SELECT public.ops_name(o.owner_email) FROM public.crm_record_owners o WHERE o.record_id = e.record_id
                        ORDER BY o.is_main DESC, o.added_at LIMIT 1),
             'count', COALESCE(c.n, 1))) ORDER BY p.last_at DESC, p.id DESC)
      FROM page p JOIN public.crm_email_log e ON e.id = p.id
      LEFT JOIN public.crm_records r ON r.id = e.record_id
      LEFT JOIN counts c ON c.key = p.key), '[]'::jsonb),
    'mailboxes_on', (SELECT count(*) FROM public.gmail_sync_state g WHERE g.enabled));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_email_inbox(text, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_email_inbox(text, text, text, integer) TO authenticated, service_role;

-- J: an email on no card (and the rest of its Gmail thread on no card) goes onto a card.
CREATE OR REPLACE FUNCTION public.crm_email_link(p_email uuid, p_record uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; e0 public.crm_email_log; c public.crm_records; v_n integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That card is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO e0 FROM public.crm_email_log x WHERE x.id = p_email;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That email is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF e0.record_id IS NOT NULL THEN RAISE EXCEPTION 'already_linked: That email is already on a card.' USING ERRCODE = '22023'; END IF;
  UPDATE public.crm_email_log x SET record_id = p_record, stage_at = COALESCE(x.stage_at, c.stage)
   WHERE x.record_id IS NULL
     AND (x.id = e0.id OR (e0.thread_id IS NOT NULL AND x.thread_id = e0.thread_id))
     -- the same email already on that card stays once
     AND NOT EXISTS (SELECT 1 FROM public.crm_email_log y WHERE y.record_id = p_record AND y.message_id = x.message_id)
     -- one copy of an email logged twice off a card (two mailboxes) moves; the other stays off the card
     AND NOT EXISTS (SELECT 1 FROM public.crm_email_log z
                      WHERE z.record_id IS NULL AND z.message_id = x.message_id AND z.id < x.id
                        AND (z.id = e0.id OR (e0.thread_id IS NOT NULL AND z.thread_id = e0.thread_id)));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.email_link', 'crm_record', p_record::text,
                                jsonb_build_object('email_id', e0.id, 'emails', v_n), 'Linked an email from Needs linking');
  RETURN jsonb_build_object('record_id', p_record, 'linked', v_n, 'open_id', e0.id);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_email_link(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_email_link(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- I. A reply goes to whoever last wrote to us in the thread
-- ---------------------------------------------------------------------------
-- The thread's last inbound sender that is not a Mingla address (null: none).
CREATE OR REPLACE FUNCTION public.crm_4847_thread_reply_to(p_record uuid, p_key text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT lower(btrim(x.from_address)) FROM public.crm_email_log x
   WHERE x.record_id = p_record AND x.direction = 'inbound' AND public.crm_4847_thread_key(x) = p_key
     AND btrim(COALESCE(x.from_address, '')) ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
     AND NOT public.gmail_4847_is_internal(lower(btrim(x.from_address)))
   ORDER BY COALESCE(x.sent_at, x.created_at) DESC, x.id DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.crm_4847_thread_reply_to(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_thread_reply_to(uuid, text) TO service_role;

-- Copied from 20290115174847_issue_4847_m38_email_threads_signatures.sql; #4847 M47: reply_to.
CREATE OR REPLACE FUNCTION public.crm_card_email_reply_target(p_record uuid, p_email uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; e public.crm_email_log;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT x.* INTO e FROM public.crm_email_log x JOIN public.crm_records r ON r.id = x.record_id AND r.deleted_at IS NULL
   WHERE x.id = p_email AND x.record_id = p_record;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That email is no longer on this card, so the reply can''t go in its thread.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('id', e.id, 'mailbox', e.mailbox, 'gmail_id', e.gmail_id, 'thread_id', e.thread_id,
    'message_id', e.message_id, 'subject', e.subject, 'direction', e.direction, 'from', e.from_address,
    'reply_to', public.crm_4847_thread_reply_to(p_record, public.crm_4847_thread_key(e))));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_card_email_reply_target(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_card_email_reply_target(uuid, uuid) TO authenticated, service_role;

-- Copied from 20290115184847_issue_4847_m39_email_html.sql; #4847 M47: reply_to (the last address that wrote to us in
-- the thread, else the card's email).
CREATE OR REPLACE FUNCTION public.crm_card_email_thread(p_email uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; e0 public.crm_email_log; c public.crm_records; v_key text; v_card_email text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO e0 FROM public.crm_email_log x WHERE x.id = p_email AND x.record_id IS NOT NULL;
  IF FOUND THEN SELECT * INTO c FROM public.crm_records r WHERE r.id = e0.record_id AND r.deleted_at IS NULL; END IF;
  IF e0.id IS NULL OR c.id IS NULL THEN
    RAISE EXCEPTION 'not_found: That email is no longer on a card.' USING ERRCODE = 'P0002';
  END IF;
  v_key := public.crm_4847_thread_key(e0);
  -- The card's first working email (as crm_card_email_prepare picks it).
  SELECT i.value INTO v_card_email FROM public.crm_record_identifiers i WHERE i.record_id = c.id AND i.kind = 'email' AND i.status = 'ok'
   ORDER BY i.created_at, i.id LIMIT 1;
  RETURN jsonb_build_object(
    'record', jsonb_build_object('id', c.id, 'name', c.name, 'pipeline', c.pipeline, 'email', v_card_email),
    'reply_to', COALESCE(public.crm_4847_thread_reply_to(c.id, v_key), v_card_email),
    'subject', (SELECT x.subject FROM public.crm_email_log x WHERE x.record_id = c.id AND public.crm_4847_thread_key(x) = v_key
                 ORDER BY COALESCE(x.sent_at, x.created_at), x.id LIMIT 1),
    'messages', COALESCE((
      SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'id', e.id, 'direction', e.direction, 'from', e.from_address, 'to', e.to_addresses, 'cc', e.cc_addresses,
               'subject', e.subject, 'at', COALESCE(e.sent_at, e.created_at), 'body', COALESCE(b.body_text, e.snippet),
               'attachments', b.attachment_names, 'source', e.source, 'mailbox', e.mailbox,
               'who', public.crm_4847_email_who(e),
               'sent_by', CASE WHEN e.direction = 'outbound' THEN public.ops_name(COALESCE(e.sent_by_email, e.mailbox)) END,
               'signature', CASE WHEN e.direction = 'outbound' THEN e.signature_address END,
               'opened_at', e.opened_at,
               'html', COALESCE(b.body_html, s.rendered_html), 'from_name', b.from_name,
               'html_state', CASE WHEN b.body_html IS NULL AND s.rendered_html IS NOT NULL THEN 'kept' ELSE b.html_state END,
               'files', COALESCE(b.attachments,
                          (SELECT jsonb_agg(jsonb_build_object('name', n)) FROM unnest(b.attachment_names) n)),
               'html_fetch', b.body_html IS NULL AND s.rendered_html IS NULL AND e.gmail_id IS NOT NULL AND e.mailbox IS NOT NULL
                             AND COALESCE(b.html_state, '') NOT IN ('gone', 'too_large', 'text_only')))
             ORDER BY COALESCE(e.sent_at, e.created_at), e.id)
        FROM public.crm_email_log e LEFT JOIN public.crm_email_bodies b ON b.email_id = e.id
        LEFT JOIN public.form_automation_sends s ON s.id = e.automation_send_id
       WHERE e.record_id = c.id AND public.crm_4847_thread_key(e) = v_key), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_card_email_thread(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_card_email_thread(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- M. The board's preview line skips the data move's notes
-- ---------------------------------------------------------------------------
-- Copied from 20290115084847_issue_4847_m29_person_cards.sql; #4847 M47: 'last' skips via = 'data_move'.
CREATE OR REPLACE FUNCTION public.crm_board_list(p_pipeline text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; v_rows jsonb; v_total integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_pipeline IS NULL OR p_pipeline NOT IN ('hosts', 'creators') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts or creators.' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_total
    FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
   WHERE x.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.archived_at IS NULL;
  SELECT COALESCE(jsonb_agg(q.j ORDER BY q.updated_at DESC, q.id), '[]'::jsonb) INTO v_rows FROM (
    SELECT c.id, c.updated_at, jsonb_build_object(
      'id', c.id, 'name', c.name, 'pipeline', p_pipeline, 'home', x.is_home,
      'person_known', c.person_known, 'business', public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name),
      'stage', x.stage,
      'column', COALESCE(st.shown_in, x.stage),
      'stage_label', st.label,
      'legacy', st.status = 'legacy',
      'stage_reason', x.stage_reason,
      'review_state', x.review_state, 'legacy_stage', x.legacy_stage,
      'grade', x.grade, 'grade_source', x.grade_source, 'score', x.score,
      'parked_until', x.parked_until, 'parked_reason', x.parked_reason,
      'call_tries', x.call_tries,
      'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', o.owner_email, 'name', public.ops_name(o.owner_email), 'main', o.is_main)
                                           ORDER BY o.is_main DESC, o.added_at, o.owner_email)
                            FROM public.crm_record_owners o
                           WHERE o.record_id = c.id AND COALESCE(o.pipeline, c.pipeline) = p_pipeline), '[]'::jsonb),
      'icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = p_pipeline AND i.is_main),
      'icps', COALESCE((SELECT jsonb_agg(i.icp ORDER BY i.is_main DESC, i.icp) FROM public.crm_record_icps i
                         WHERE i.record_id = c.id AND i.pipeline = p_pipeline), '[]'::jsonb),
      'region_id', c.region_id,
      'city', s.name, 'country', s.country_code,
      'source', c.source,
      'due_on', c.due_on, 'next_action', c.next_action,
      'contact_rule', c.contact_rule,
      'brand_id', c.brand_id,
      -- #4847 M47: the data move's own notes ("Name put back to ...") are History, not the card's latest word.
      'last', (SELECT jsonb_build_object('at', a.occurred_at, 'kind', a.kind, 'body', left(COALESCE(a.body, ''), 140),
                                         'by', public.ops_name(a.actor_email), 'outcome', a.call_outcome, 'channel', a.channel)
                 FROM public.crm_activity a WHERE a.record_id = c.id AND a.kind IN ('touch', 'note', 'stage_move')
                  AND a.via IS DISTINCT FROM 'data_move'
                ORDER BY a.occurred_at DESC, a.created_at DESC LIMIT 1),
      'other', COALESCE((SELECT jsonb_agg(jsonb_build_object('pipeline', y.pipeline, 'stage', y.stage,
                                                             'stage_label', public.crm_stage_def(y.pipeline, y.stage)->>'label'))
                           FROM public.crm_record_pipelines y WHERE y.record_id = c.id AND y.pipeline <> p_pipeline), '[]'::jsonb),
      'updated_at', c.updated_at) AS j
      FROM public.crm_record_pipelines x
      JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
      LEFT JOIN public.crm_stages st ON st.pipeline = p_pipeline AND st.id = x.stage
      LEFT JOIN public.seeding_cities s ON s.id = c.region_id
     WHERE x.pipeline = p_pipeline
     ORDER BY c.updated_at DESC, c.id
     LIMIT 5000) q;
  RETURN jsonb_build_object('pipeline', p_pipeline, 'records', v_rows, 'total', v_total, 'truncated', v_total > 5000,
                            'today', public.ops_today(NULL));
END;
$function$;
REVOKE ALL ON FUNCTION public.crm_board_list(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_board_list(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- N. Confirm every card whose stage would not change
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crm_review_confirm_unchanged(p_reason text DEFAULT NULL, p_limit integer DEFAULT 500) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_reason text; v_bulk uuid := gen_random_uuid(); r record; v_sug jsonb; v_n integer := 0; v_skipped integer := 0;
        v_left integer;
BEGIN
  v_actor := public.crm_4847_review_person();
  v_reason := public.crm_4847_reason(p_reason);
  FOR r IN SELECT x.record_id, x.pipeline, x.stage FROM public.crm_record_pipelines x
             JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL
            WHERE x.review_state = 'needs_review'
            ORDER BY x.record_id, x.pipeline
  LOOP
    EXIT WHEN v_n >= LEAST(GREATEST(COALESCE(p_limit, 500), 1), 500);
    v_sug := public.crm_4847_review_suggest(r.record_id, r.pipeline);
    CONTINUE WHEN v_sug->>'stage' IS DISTINCT FROM r.stage;
    BEGIN
      PERFORM public.crm_4847_review_apply(v_actor, r.record_id, r.pipeline, r.stage, '[]'::jsonb, v_reason, v_bulk);
      v_n := v_n + 1;
    EXCEPTION WHEN OTHERS THEN
      -- claimed by someone else, or its stage needs proof the card does not have: left for a person to review
      v_skipped := v_skipped + 1;
    END;
  END LOOP;
  SELECT count(*) INTO v_left FROM public.crm_record_pipelines x WHERE x.review_state = 'needs_review';
  PERFORM public.crm_4847_audit(v_actor, 'crm.review_confirm_unchanged', 'crm_record', NULL,
                                jsonb_build_object('bulk_id', v_bulk, 'confirmed', v_n, 'skipped', v_skipped), v_reason);
  RETURN jsonb_build_object('confirmed', v_n, 'skipped', v_skipped, 'bulk_id', v_bulk, 'still_needs_review', v_left);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_review_confirm_unchanged(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_review_confirm_unchanged(text, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- O. Library folders sort by last activity
-- ---------------------------------------------------------------------------
-- Copied from 20290115094847_issue_4847_m30_host_library.sql; #4847 M47: sort last_activity and last_activity_at.
CREATE OR REPLACE FUNCTION public.host_library_list(p_query text DEFAULT NULL, p_filters jsonb DEFAULT '{}'::jsonb,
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
           -- #4847 M47: the newest of the last upload and the card's last touch, note or move (not the data move's notes)
           GREATEST(a.last_upload, (SELECT a2.occurred_at FROM public.crm_activity a2
                                     WHERE a2.record_id = c.id AND a2.kind IN ('touch', 'note', 'stage_move') AND a2.via IS DISTINCT FROM 'data_move'
                                     ORDER BY a2.occurred_at DESC, a2.created_at DESC LIMIT 1), c.created_at) AS last_activity,
           s.done AS setup_done, s.total AS setup_total, s.expires_at AS setup_expires,
           CASE WHEN s.record_id IS NULL THEN 'not_sent' WHEN s.done >= s.total THEN 'done' ELSE 'waiting' END AS setup_state
      FROM cards c LEFT JOIN agg a ON a.for_record = c.id LEFT JOIN setup s ON s.record_id = c.id
  ), filtered AS (
    SELECT x.*,
           CASE COALESCE(p_sort, 'last_upload') WHEN 'most_files' THEN x.files::numeric
                WHEN 'setup' THEN COALESCE(x.setup_done::numeric / NULLIF(x.setup_total, 0), -1)
                WHEN 'name' THEN NULL
                WHEN 'last_activity' THEN extract(epoch FROM x.last_activity)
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
             'last_upload_at', p.last_upload, 'last_activity_at', p.last_activity, 'created_at', p.created_at,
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

COMMIT;
