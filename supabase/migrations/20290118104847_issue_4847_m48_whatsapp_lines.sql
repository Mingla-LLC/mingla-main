-- #4847 M48: two WhatsApp lines in Admin. Mingla US (Twilio, live) and Mingla Nigeria (Meta Cloud API direct,
-- coexistence: the number stays in the WhatsApp Business app on a teammate's phone; connected later).
--
--   1. whatsapp_lines (one row per number; the US row is the truth for the US line, seeded from
--      ops_settings 'whatsapp', which stays readable) and whatsapp_line_senders (who may send as a line).
--      whatsapp_can_send(line, email): an admin, or a listed sender, or the US line while it lists nobody.
--   2. whatsapp_threads.line_id (NOT NULL, default the US line): a chat is (line, number). The old unique key on the
--      number alone is replaced by (line_id, wa_e164). Back-fill: a chat whose messages are all imported (the
--      WhatsApp Web exports from the Nigerian phone) moves to Mingla Nigeria; every other chat stays on Mingla US.
--   3. whatsapp_messages.source: admin | phone | history | import | contact (back-filled: imported rows import,
--      inbound contact, outbound admin). Echoes of messages typed on the phone (smb_message_echoes) are outbound
--      'phone' rows, deduped on the wamid. History rows (Meta's one-time history sync) are imported 'history' rows,
--      skipped when the same chat already has a message with the same direction and body within 2 minutes (that
--      message came from the earlier export).
--   4. whatsapp_ingest_message finds the line from line_key, to_e164 (Twilio's To) or phone_number_id (Meta's
--      metadata); a hint that matches no line returns {ok:false, reason:'unknown_line'} and stores nothing (the raw
--      event is already in provider_webhook_events). No hint at all is the US line (internal callers and the suites
--      written before two lines). It stamps whatsapp_lines.last_webhook_at.
--   5. whatsapp_send_check(thread, kind, sender) returns the line's provider, from number and phone_number_id;
--      refuses not_a_sender and line_not_connected (sends are allowed while history imports). The two-argument form
--      stays for its callers and passes no sender (so only a line open to everyone answers yes).
--   6. Admin: whatsapp_thread_open (Send from), whatsapp_inbox (line filter, line on each row, unread per line),
--      whatsapp_thread (line, can_send, the other line's chat, each message's source), whatsapp_lines_list,
--      whatsapp_line_update (admins: label, owner, senders), whatsapp_inbox_live_set (per line, default US).
--   7. A chat given to another person tells them (the M47 unlinked-alert path, whatsapp_4847_notify_unlinked); a
--      new chat on no card on a line with an owner is that owner's.
--
-- Every replaced function is copied from its latest definition (named on each) with the minimal change.
-- Probe M48:
--   select key, provider, status, inbox_live from public.whatsapp_lines order by key;    -- ng meta not_connected false; us twilio online <ops>
--   select count(*) from public.whatsapp_threads where line_id is null;                  -- 0
-- Rollback: DROP the functions added here; re-run the M9/M47 definitions named on each replaced function (the
--   inbox and the live switch at their old signatures); ALTER TABLE whatsapp_threads DROP CONSTRAINT
--   whatsapp_threads_line_number_key, ADD UNIQUE (wa_e164) (only while no number is on both lines), DROP COLUMN
--   line_id; ALTER TABLE whatsapp_messages DROP COLUMN source; DROP TABLE whatsapp_line_senders, whatsapp_lines.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Lines and senders
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE CHECK (key ~ '^[a-z]{2,12}$'),
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 40),
  short_label text NOT NULL CHECK (char_length(short_label) BETWEEN 1 AND 4),
  e164 text UNIQUE CHECK (e164 IS NULL OR e164 ~ '^\+[0-9]{6,16}$'),
  provider text NOT NULL CHECK (provider IN ('twilio', 'meta')),
  phone_number_id text UNIQUE CHECK (phone_number_id IS NULL OR phone_number_id ~ '^[0-9]{1,30}$'),
  waba_id text CHECK (waba_id IS NULL OR waba_id ~ '^[0-9]{1,30}$'),
  mode text NOT NULL DEFAULT 'api' CHECK (mode IN ('api', 'coexistence')),
  owner_email text CHECK (owner_email IS NULL OR owner_email = lower(btrim(owner_email))),
  status text NOT NULL DEFAULT 'not_connected'
    CHECK (status IN ('not_connected', 'connecting', 'history_importing', 'online', 'disconnected')),
  status_reason text CHECK (status_reason IS NULL OR char_length(status_reason) <= 200),
  inbox_live boolean NOT NULL DEFAULT false,
  last_webhook_at timestamptz,
  history_progress integer CHECK (history_progress IS NULL OR history_progress BETWEEN 0 AND 100),
  history_imported_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS public.whatsapp_line_senders (
  line_id uuid NOT NULL REFERENCES public.whatsapp_lines(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  added_by text, added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (line_id, email));

DO $t$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['whatsapp_lines', 'whatsapp_line_senders'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END
$t$;

-- Two fixed ids, so the thread default and the suites can name the lines.
INSERT INTO public.whatsapp_lines (id, key, label, short_label, e164, provider, phone_number_id, waba_id, mode, status, inbox_live)
SELECT '48480000-0000-4000-8000-000000000001'::uuid, 'us', 'Mingla US', 'US',
       CASE WHEN COALESCE(s.value->>'from_e164', '') ~ '^\+[0-9]{6,16}$' THEN s.value->>'from_e164' END,
       CASE WHEN s.value->>'provider' = 'twilio' THEN 'twilio' ELSE 'meta' END,
       CASE WHEN s.value->>'provider' IS DISTINCT FROM 'twilio' AND COALESCE(s.value->>'phone_number_id', '') ~ '^[0-9]{1,30}$'
            THEN s.value->>'phone_number_id' END,
       CASE WHEN COALESCE(s.value->>'waba_id', '') ~ '^[0-9]{1,30}$' THEN s.value->>'waba_id' END,
       'api', 'online', COALESCE((s.value->>'inbox_live')::boolean, false)
  FROM (SELECT (SELECT o.value FROM public.ops_settings o WHERE o.key = 'whatsapp') AS value) s
ON CONFLICT (key) DO NOTHING;
INSERT INTO public.whatsapp_lines (id, key, label, short_label, provider, mode, status, inbox_live)
VALUES ('48480000-0000-4000-8000-000000000002'::uuid, 'ng', 'Mingla Nigeria', 'NG', 'meta', 'coexistence', 'not_connected', false)
ON CONFLICT (key) DO NOTHING;

-- Who may send as a line: admins always; a listed sender; the US line while it lists nobody (anyone who can reply
-- today still can). An email, because whatsapp-send asks as the server for the signed-in sender.
CREATE OR REPLACE FUNCTION public.whatsapp_can_send(p_line uuid, p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.admin_users a
                  WHERE lower(btrim(a.email)) = lower(btrim(p_email)) AND a.status = 'active')
      OR EXISTS (SELECT 1 FROM public.whatsapp_line_senders s
                  WHERE s.line_id = p_line AND s.email = lower(btrim(p_email)))
      OR EXISTS (SELECT 1 FROM public.whatsapp_lines l
                  WHERE l.id = p_line AND l.key = 'us'
                    AND NOT EXISTS (SELECT 1 FROM public.whatsapp_line_senders s WHERE s.line_id = l.id))
$$;
REVOKE ALL ON FUNCTION public.whatsapp_can_send(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_can_send(uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Threads per line
-- ---------------------------------------------------------------------------
ALTER TABLE public.whatsapp_threads ADD COLUMN IF NOT EXISTS line_id uuid;
UPDATE public.whatsapp_threads t
   SET line_id = CASE
         WHEN EXISTS (SELECT 1 FROM public.whatsapp_messages m WHERE m.thread_id = t.id AND m.imported)
          AND NOT EXISTS (SELECT 1 FROM public.whatsapp_messages m WHERE m.thread_id = t.id AND NOT m.imported)
         THEN '48480000-0000-4000-8000-000000000002'::uuid
         ELSE '48480000-0000-4000-8000-000000000001'::uuid END
 WHERE t.line_id IS NULL;
ALTER TABLE public.whatsapp_threads ALTER COLUMN line_id SET DEFAULT '48480000-0000-4000-8000-000000000001'::uuid;
ALTER TABLE public.whatsapp_threads ALTER COLUMN line_id SET NOT NULL;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_threads_line_id_fkey') THEN
    ALTER TABLE public.whatsapp_threads ADD CONSTRAINT whatsapp_threads_line_id_fkey
      FOREIGN KEY (line_id) REFERENCES public.whatsapp_lines(id);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_threads_wa_e164_key') THEN
    ALTER TABLE public.whatsapp_threads DROP CONSTRAINT whatsapp_threads_wa_e164_key;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_threads_line_number_key') THEN
    ALTER TABLE public.whatsapp_threads ADD CONSTRAINT whatsapp_threads_line_number_key UNIQUE (line_id, wa_e164);
  END IF;
END
$c$;
CREATE INDEX IF NOT EXISTS whatsapp_threads_by_number ON public.whatsapp_threads (wa_e164);

-- ---------------------------------------------------------------------------
-- 3. Where a message came from
-- ---------------------------------------------------------------------------
ALTER TABLE public.whatsapp_messages ADD COLUMN IF NOT EXISTS source text;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_messages_source_check') THEN
    ALTER TABLE public.whatsapp_messages ADD CONSTRAINT whatsapp_messages_source_check
      CHECK (source IS NULL OR source IN ('admin', 'phone', 'history', 'import', 'contact'));
  END IF;
END
$c$;
UPDATE public.whatsapp_messages
   SET source = CASE WHEN imported THEN 'import' WHEN direction = 'inbound' THEN 'contact' ELSE 'admin' END
 WHERE source IS NULL;

-- ---------------------------------------------------------------------------
-- Helpers: the line of an event, the chat on a line
-- ---------------------------------------------------------------------------
-- p: {line_key | to_e164 | phone_number_id}. No hint: the US line. A hint that matches nothing: null.
CREATE OR REPLACE FUNCTION public.whatsapp_line_for(p jsonb) RETURNS public.whatsapp_lines
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE l public.whatsapp_lines;
BEGIN
  IF NULLIF(p->>'line_key', '') IS NOT NULL THEN
    SELECT * INTO l FROM public.whatsapp_lines x WHERE x.key = p->>'line_key';
  ELSIF NULLIF(p->>'phone_number_id', '') IS NOT NULL THEN
    SELECT * INTO l FROM public.whatsapp_lines x WHERE x.phone_number_id = p->>'phone_number_id';
  ELSIF NULLIF(p->>'to_e164', '') IS NOT NULL THEN
    SELECT * INTO l FROM public.whatsapp_lines x WHERE x.e164 = p->>'to_e164';
  ELSE
    SELECT * INTO l FROM public.whatsapp_lines x WHERE x.key = 'us';
  END IF;
  RETURN l;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_line_for(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_line_for(jsonb) TO service_role;

-- Copied from whatsapp_4847_thread (20290114154847_issue_4847_m9_whatsapp.sql); #4847 M48: the chat is (line, number);
-- a new chat on no card is the line owner's.
CREATE OR REPLACE FUNCTION public.whatsapp_line_thread(p_line uuid, p_e164 text, p_name text DEFAULT NULL) RETURNS public.whatsapp_threads
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; v_cards uuid[]; v_owner text;
BEGIN
  SELECT * INTO t FROM public.whatsapp_threads WHERE line_id = p_line AND wa_e164 = p_e164 FOR UPDATE;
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
  ELSE
    SELECT l.owner_email INTO v_owner FROM public.whatsapp_lines l WHERE l.id = p_line;
  END IF;
  INSERT INTO public.whatsapp_threads (line_id, wa_e164, profile_name, record_id, assignee_email)
  VALUES (p_line, p_e164, left(p_name, 120), CASE WHEN cardinality(v_cards) = 1 THEN v_cards[1] END, v_owner)
  ON CONFLICT (line_id, wa_e164) DO UPDATE SET profile_name = COALESCE(EXCLUDED.profile_name, public.whatsapp_threads.profile_name)
  RETURNING * INTO t;
  RETURN t;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_line_thread(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_line_thread(uuid, text, text) TO service_role;

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M48: the US line's chat for a number.
CREATE OR REPLACE FUNCTION public.whatsapp_4847_thread(p_e164 text, p_name text DEFAULT NULL) RETURNS public.whatsapp_threads
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT * FROM public.whatsapp_line_thread((SELECT l.id FROM public.whatsapp_lines l WHERE l.key = 'us'), p_e164, p_name) $$;
REVOKE ALL ON FUNCTION public.whatsapp_4847_thread(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_4847_thread(text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 7. Alerts: the M47 unlinked path also tells a person a chat was given to them
-- ---------------------------------------------------------------------------
-- Copied from 20290116104847_issue_4847_m47_audit_fixes.sql; #4847 M48: when m is the assignment notice that
-- whatsapp_thread_assign builds (kind system, outbound, import_author 'assigned', never stored), only the new
-- assignee is told, once per assignment. The deep link opens the chat.
CREATE OR REPLACE FUNCTION public.whatsapp_4847_notify_unlinked(t public.whatsapp_threads, m public.whatsapp_messages) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_email text; v_uid uuid; v_mention uuid; v_told text[] := ARRAY[]::text[]; v_src uuid; v_who text;
        v_title text; v_body text; v_link text := 'https://admin.usemingla.com/#/messages?tab=whatsapp&thread=' || t.id::text;
        v_assign boolean := m.kind = 'system' AND m.direction = 'outbound' AND m.import_author = 'assigned';
BEGIN
  IF NOT v_assign AND (t.record_id IS NOT NULL OR m.imported OR m.direction <> 'inbound') THEN RETURN v_told; END IF;
  IF v_assign AND btrim(COALESCE(t.assignee_email, '')) = '' THEN RETURN v_told; END IF;
  v_who := COALESCE(NULLIF(btrim(t.profile_name), ''), t.wa_e164);
  IF v_assign THEN
    v_who := COALESCE((SELECT r.name FROM public.crm_records r WHERE r.id = t.record_id), v_who);
    v_src := md5('wa_assigned:' || t.id::text || ':' || lower(t.assignee_email) || ':' || to_char(m.occurred_at, 'YYYYMMDDHH24MISSUS'))::uuid;
    v_title := left(public.ops_one_line('WhatsApp chat given to you: ' || v_who), 150);
  ELSE
    -- Once per unanswered stretch: the stretch is named by our last reply in the chat.
    v_src := md5('wa_unlinked:' || t.id::text || ':' || to_char(COALESCE(
               (SELECT max(x.occurred_at) FROM public.whatsapp_messages x WHERE x.thread_id = t.id AND x.direction = 'outbound'),
               'epoch'::timestamptz), 'YYYYMMDDHH24MISSUS'))::uuid;
    v_title := left(public.ops_one_line('WhatsApp from ' || v_who || ' (needs linking)'), 150);
  END IF;
  v_body := left(COALESCE(public.ops_one_line(CASE WHEN m.kind IN ('text', 'system') THEN m.body ELSE 'Sent a ' || m.kind END), v_title), 280);
  FOR v_email IN
    SELECT DISTINCT lower(btrim(e)) FROM (
      SELECT a.email AS e FROM public.admin_users a WHERE NOT v_assign AND a.status = 'active' AND a.role IN ('owner', 'admin')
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

-- ---------------------------------------------------------------------------
-- 4. Ingest: the line, echoes from the phone, history
-- ---------------------------------------------------------------------------
-- Copied from 20290116104847_issue_4847_m47_audit_fixes.sql; #4847 M48:
--   p: {wamid, from, name, kind, body, media_ref, occurred_at} as before, plus the line (line_key | to_e164 |
--   phone_number_id), source ('contact' default | 'phone' | 'history'), contact (the other person's number: for an
--   echo or a history row; default from) and direction (history only).
CREATE OR REPLACE FUNCTION public.whatsapp_ingest_message(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; m public.whatsapp_messages; v_kind text := COALESCE(p->>'kind', 'text');
        v_stop boolean; v_alert uuid; v_owner text; v_pipe text; v_name text; l public.whatsapp_lines;
        v_source text := COALESCE(NULLIF(p->>'source', ''), 'contact');
        v_contact text := COALESCE(NULLIF(p->>'contact', ''), p->>'from');
        v_dir text; v_at timestamptz;
BEGIN
  IF v_source NOT IN ('contact', 'phone', 'history') THEN RAISE EXCEPTION 'invalid_message' USING ERRCODE = '22023'; END IF;
  IF NULLIF(p->>'wamid', '') IS NULL OR COALESCE(v_contact, '') !~ '^\+[0-9]{6,16}$' THEN
    RAISE EXCEPTION 'invalid_message' USING ERRCODE = '22023';
  END IF;
  IF v_kind NOT IN ('text','image','document','audio','video','template','call','system') THEN v_kind := 'system'; END IF;
  l := public.whatsapp_line_for(p);
  IF l.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unknown_line');
  END IF;
  UPDATE public.whatsapp_lines SET last_webhook_at = now() WHERE id = l.id;
  v_at := COALESCE((p->>'occurred_at')::timestamptz, now());
  v_dir := CASE v_source WHEN 'phone' THEN 'outbound' WHEN 'history' THEN
             CASE WHEN p->>'direction' = 'outbound' THEN 'outbound' ELSE 'inbound' END ELSE 'inbound' END;
  t := public.whatsapp_line_thread(l.id, v_contact, CASE WHEN v_dir = 'inbound' THEN NULLIF(p->>'name', '') END);

  IF v_source = 'history' THEN
    -- The same words in the same direction within 2 minutes are already here (the WhatsApp Web export): skip.
    IF EXISTS (SELECT 1 FROM public.whatsapp_messages x
                WHERE x.thread_id = t.id AND x.direction = v_dir
                  AND btrim(COALESCE(x.body, '')) = btrim(COALESCE(p->>'body', ''))
                  AND x.occurred_at BETWEEN v_at - interval '2 minutes' AND v_at + interval '2 minutes') THEN
      RETURN jsonb_build_object('ok', true, 'thread_id', t.id, 'line_key', l.key, 'duplicate', true, 'skipped', 'already_imported');
    END IF;
    INSERT INTO public.whatsapp_messages (thread_id, wamid, import_key, direction, kind, body, media_ref, imported, import_author,
                                          source, sent_by_email, occurred_at)
    VALUES (t.id, p->>'wamid', 'history:' || (p->>'wamid'), v_dir, v_kind, left(p->>'body', 4096), NULLIF(p->>'media_ref', ''), true,
            left(CASE WHEN v_dir = 'outbound' THEN l.label ELSE COALESCE(t.profile_name, t.wa_e164) END, 120),
            'history', CASE WHEN v_dir = 'outbound' THEN l.owner_email END, v_at)
    ON CONFLICT DO NOTHING RETURNING * INTO m;
    IF m.id IS NULL THEN RETURN jsonb_build_object('ok', true, 'thread_id', t.id, 'line_key', l.key, 'duplicate', true); END IF;
    UPDATE public.whatsapp_threads
       SET last_message_at = GREATEST(COALESCE(last_message_at, m.occurred_at), m.occurred_at),
           last_inbound_at = CASE WHEN v_dir = 'inbound' THEN GREATEST(COALESCE(last_inbound_at, m.occurred_at), m.occurred_at) ELSE last_inbound_at END
     WHERE id = t.id;
    RETURN jsonb_build_object('ok', true, 'thread_id', t.id, 'message_id', m.id, 'line_key', l.key, 'duplicate', false);
  END IF;

  IF v_source = 'phone' THEN
    -- Typed on the line's phone: ours, sent; the person who answered is the line owner.
    INSERT INTO public.whatsapp_messages (thread_id, wamid, direction, kind, body, media_ref, status, source, sent_by_email, occurred_at)
    VALUES (t.id, p->>'wamid', 'outbound', v_kind, left(p->>'body', 4096), NULLIF(p->>'media_ref', ''), 'sent', 'phone', l.owner_email, v_at)
    ON CONFLICT (wamid) DO NOTHING RETURNING * INTO m;
    IF m.id IS NULL THEN RETURN jsonb_build_object('ok', true, 'thread_id', t.id, 'line_key', l.key, 'duplicate', true); END IF;
    UPDATE public.whatsapp_threads SET last_message_at = GREATEST(COALESCE(last_message_at, m.occurred_at), m.occurred_at), unread = 0
     WHERE id = t.id RETURNING * INTO t;
    PERFORM public.whatsapp_4847_touch(t, m);
    IF t.record_id IS NOT NULL THEN
      UPDATE public.crm_alerts SET cleared_at = clock_timestamp(), cleared_by = COALESCE(l.owner_email, 'whatsapp-phone'),
             clear_reason = 'Replied on WhatsApp from the phone.'
       WHERE record_id = t.record_id AND dedupe_key LIKE 'wa_reply:' || t.id || ':%' AND cleared_at IS NULL;
    END IF;
    RETURN jsonb_build_object('ok', true, 'thread_id', t.id, 'message_id', m.id, 'record_id', t.record_id, 'line_key', l.key,
                              'duplicate', false);
  END IF;

  INSERT INTO public.whatsapp_messages (thread_id, wamid, direction, kind, body, media_ref, source, occurred_at)
  VALUES (t.id, p->>'wamid', 'inbound', v_kind, left(p->>'body', 4096), NULLIF(p->>'media_ref', ''), 'contact', v_at)
  ON CONFLICT (wamid) DO NOTHING RETURNING * INTO m;
  IF m.id IS NULL THEN RETURN jsonb_build_object('thread_id', t.id, 'line_key', l.key, 'duplicate', true); END IF;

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
  RETURN jsonb_build_object('thread_id', t.id, 'message_id', m.id, 'record_id', t.record_id, 'line_key', l.key,
                            'duplicate', false, 'stop', v_stop);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_ingest_message(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_ingest_message(jsonb) TO service_role;

-- History sync progress (Meta's history webhook: history[].metadata.progress, 0 to 100). 100 means done.
CREATE OR REPLACE FUNCTION public.whatsapp_line_history_progress(p jsonb, p_progress integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE l public.whatsapp_lines; v_p integer := LEAST(GREATEST(COALESCE(p_progress, 0), 0), 100);
BEGIN
  l := public.whatsapp_line_for(p);
  IF l.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'unknown_line'); END IF;
  UPDATE public.whatsapp_lines
     SET history_progress = GREATEST(COALESCE(history_progress, 0), v_p),
         history_imported_at = CASE WHEN v_p >= 100 THEN COALESCE(history_imported_at, now()) ELSE history_imported_at END,
         status = CASE WHEN status = 'disconnected' THEN status WHEN v_p >= 100 THEN 'online' ELSE 'history_importing' END,
         last_webhook_at = now()
   WHERE id = l.id RETURNING * INTO l;
  RETURN jsonb_build_object('ok', true, 'line_key', l.key, 'status', l.status, 'progress', l.history_progress);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_line_history_progress(jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_line_history_progress(jsonb, integer) TO service_role;

-- A Meta refusal of the token on one line marks that line disconnected (the old two-argument form keeps the
-- whole-WhatsApp flag in ops_settings).
CREATE OR REPLACE FUNCTION public.whatsapp_set_connection(p_ok boolean, p_reason text, p_line_key text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  UPDATE public.whatsapp_lines
     SET status = CASE WHEN p_ok THEN CASE WHEN status = 'disconnected' THEN 'online' ELSE status END ELSE 'disconnected' END,
         status_reason = CASE WHEN p_ok THEN NULL ELSE left(p_reason, 200) END
   WHERE key = p_line_key
$$;
REVOKE ALL ON FUNCTION public.whatsapp_set_connection(boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_set_connection(boolean, text, text) TO service_role;

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M48: an Admin send is source 'admin'.
CREATE OR REPLACE FUNCTION public.whatsapp_record_outbound(p_thread uuid, p_kind text, p_body text, p_template text, p_wamid text,
                                                p_sender text, p_status text, p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; m public.whatsapp_messages;
BEGIN
  SELECT * INTO t FROM public.whatsapp_threads WHERE id = p_thread FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO public.whatsapp_messages (thread_id, wamid, direction, kind, body, template_name, status, error, sent_by_email, source, occurred_at)
  VALUES (t.id, NULLIF(p_wamid, ''), 'outbound', p_kind, left(p_body, 4096), p_template, p_status, left(p_error, 300),
          lower(btrim(p_sender)), 'admin', clock_timestamp())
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
REVOKE ALL ON FUNCTION public.whatsapp_record_outbound(uuid, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_record_outbound(uuid, text, text, text, text, text, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Sending
-- ---------------------------------------------------------------------------
-- Copied from 20290116104847_issue_4847_m47_audit_fixes.sql (two arguments); #4847 M48: the thread's line decides
-- the provider, the from number and phone_number_id; the line must be on and connected (history importing is fine);
-- the sender must be allowed to send as the line (whatsapp_can_send).
CREATE OR REPLACE FUNCTION public.whatsapp_send_check(p_thread uuid, p_kind text, p_sender text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; v_rule text; v_left integer; s jsonb; l public.whatsapp_lines;
BEGIN
  SELECT * INTO t FROM public.whatsapp_threads WHERE id = p_thread;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'That chat is no longer here.'); END IF;
  SELECT * INTO l FROM public.whatsapp_lines WHERE id = t.line_id;
  SELECT value INTO s FROM public.ops_settings WHERE key = 'whatsapp';
  IF NOT l.inbox_live THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_live', 'line_key', l.key,
      'message', CASE WHEN l.key = 'us' THEN 'WhatsApp moves into Admin on launch day.' ELSE 'Replies from ' || l.label || ' are switched off.' END);
  END IF;
  IF s->>'disconnected_at' IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'disconnected', 'message', 'WhatsApp sending is paused: ' ||
      COALESCE(s->>'disconnected_reason', CASE WHEN l.provider = 'twilio' THEN 'Twilio refused the send.' ELSE 'Meta refused the token.' END));
  END IF;
  IF l.status NOT IN ('online', 'history_importing') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'line_not_connected', 'line_key', l.key,
      'message', CASE WHEN l.status = 'disconnected' THEN l.label || ' is disconnected' || COALESCE(': ' || l.status_reason, '.')
                      ELSE l.label || ' isn''t connected yet.' END);
  END IF;
  IF NOT public.whatsapp_can_send(l.id, p_sender) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_a_sender', 'line_key', l.key,
                              'message', 'Only the line''s senders can send from ' || l.label || '.');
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
  RETURN jsonb_build_object('ok', true, 'wa_e164', t.wa_e164, 'window_left_seconds', v_left, 'record_id', t.record_id,
                            'line_key', l.key, 'provider', l.provider, 'from_e164', l.e164, 'phone_number_id', l.phone_number_id,
                            'can_send', true);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_send_check(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_send_check(uuid, text, text) TO service_role;

-- The two-argument form names no sender: only a line open to everyone (the US line with no senders) says yes.
CREATE OR REPLACE FUNCTION public.whatsapp_send_check(p_thread uuid, p_kind text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT public.whatsapp_send_check(p_thread, p_kind, NULL::text) $$;
REVOKE ALL ON FUNCTION public.whatsapp_send_check(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_send_check(uuid, text) TO service_role;

-- New chat (Send from): find or make the chat for (line, number); only someone who may send as the line.
CREATE OR REPLACE FUNCTION public.whatsapp_thread_open(p_line_key text, p_e164 text, p_record uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; l public.whatsapp_lines; t public.whatsapp_threads; v_new boolean;
        v_e164 text := '+' || regexp_replace(COALESCE(p_e164, ''), '[^0-9]', '', 'g');
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO l FROM public.whatsapp_lines x WHERE x.key = p_line_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That WhatsApp line is not here.' USING ERRCODE = 'P0002'; END IF;
  IF v_e164 !~ '^\+[0-9]{6,16}$' THEN RAISE EXCEPTION 'invalid_number: Type the number with its country code.' USING ERRCODE = '22023'; END IF;
  IF NOT public.whatsapp_can_send(l.id, v.actor_email) THEN
    RAISE EXCEPTION 'not_a_sender: Only the line''s senders can send from %.', l.label USING ERRCODE = '42501';
  END IF;
  IF p_record IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found: That card is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  v_new := NOT EXISTS (SELECT 1 FROM public.whatsapp_threads x WHERE x.line_id = l.id AND x.wa_e164 = v_e164);
  t := public.whatsapp_line_thread(l.id, v_e164, NULL);
  IF t.record_id IS NULL AND p_record IS NOT NULL THEN
    UPDATE public.whatsapp_threads SET record_id = p_record,
           assignee_email = COALESCE(assignee_email, (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = p_record
                                                       ORDER BY o.is_main DESC, o.added_at LIMIT 1))
     WHERE id = t.id RETURNING * INTO t;
  END IF;
  IF v_new AND t.assignee_email IS NULL THEN
    UPDATE public.whatsapp_threads SET assignee_email = v.actor_email WHERE id = t.id RETURNING * INTO t;
  END IF;
  RETURN jsonb_build_object('thread_id', t.id, 'line_key', l.key, 'created', v_new, 'record_id', t.record_id);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_thread_open(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_thread_open(text, text, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. Admin reads
-- ---------------------------------------------------------------------------
-- Copied from 20290116104847_issue_4847_m47_audit_fixes.sql; #4847 M48: an optional line filter; each row carries
-- its line; unread chats per line; live and provider are the filtered line's (else any line on / the US line's).
DROP FUNCTION IF EXISTS public.whatsapp_inbox(text, text, text);
CREATE OR REPLACE FUNCTION public.whatsapp_inbox(p_scope text DEFAULT 'mine', p_filter text DEFAULT 'all', p_search text DEFAULT NULL,
                                                 p_line text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; s jsonb; v_q text := lower(NULLIF(btrim(p_search), '')); v_line public.whatsapp_lines; v_us public.whatsapp_lines;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF COALESCE(p_scope, 'mine') NOT IN ('mine','everyone') OR COALESCE(p_filter, 'all') NOT IN ('all','needs_reply','unlinked') THEN
    RAISE EXCEPTION 'invalid_filter: Show mine or everyone''s; all, needs a reply or needs linking.' USING ERRCODE = '22023';
  END IF;
  IF NULLIF(p_line, '') IS NOT NULL THEN
    SELECT * INTO v_line FROM public.whatsapp_lines x WHERE x.key = p_line;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_filter: That WhatsApp line is not here.' USING ERRCODE = '22023'; END IF;
  END IF;
  SELECT * INTO v_us FROM public.whatsapp_lines x WHERE x.key = 'us';
  SELECT value INTO s FROM public.ops_settings WHERE key = 'whatsapp';
  RETURN jsonb_build_object(
    'live', CASE WHEN v_line.id IS NOT NULL THEN v_line.inbox_live ELSE COALESCE((SELECT bool_or(x.inbox_live) FROM public.whatsapp_lines x), false) END,
    'calls_live', COALESCE((s->>'calls_live')::boolean, false),
    'provider', COALESCE(v_line.provider, v_us.provider, CASE WHEN s->>'provider' = 'twilio' THEN 'twilio' ELSE 'meta' END),
    'disconnected', s->>'disconnected_at' IS NOT NULL, 'disconnected_reason', s->>'disconnected_reason',
    'imports_unlinked', (SELECT count(*) FROM public.whatsapp_imports i WHERE i.status = 'needs_linking'),
    'unread_threads', (SELECT count(*) FROM public.whatsapp_threads t WHERE t.unread > 0),
    'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', x.key, 'label', x.label, 'short_label', x.short_label,
                         'status', x.status, 'inbox_live', x.inbox_live, 'provider', x.provider, 'mode', x.mode,
                         'unread', (SELECT count(*) FROM public.whatsapp_threads t WHERE t.line_id = x.id AND t.unread > 0),
                         'can_send', public.whatsapp_can_send(x.id, v.actor_email)) ORDER BY x.key = 'us' DESC, x.key)
                        FROM public.whatsapp_lines x), '[]'::jsonb),
    'items', COALESCE((
      SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'id', t.id, 'number', t.wa_e164, 'name', COALESCE(r.name, t.profile_name), 'record_id', t.record_id,
               'profile_name', t.profile_name,
               'line_key', ln.key, 'line_label', ln.label, 'line_short', ln.short_label,
               'pipeline', r.pipeline, 'unread', t.unread, 'last_at', t.last_message_at,
               'last', (SELECT CASE WHEN m.kind = 'text' THEN m.body WHEN m.kind = 'template' THEN 'Template: ' || m.template_name
                                    ELSE initcap(m.kind) END
                          FROM public.whatsapp_messages m WHERE m.thread_id = t.id ORDER BY m.occurred_at DESC LIMIT 1),
               'assignee', CASE WHEN t.assignee_email IS NOT NULL THEN public.ops_name(t.assignee_email) END, 'assignee_email', t.assignee_email,
               'window_left_seconds', CASE WHEN t.last_inbound_at IS NULL THEN 0
                                            ELSE GREATEST(0, floor(extract(epoch FROM (t.last_inbound_at + interval '24 hours' - now())))::integer) END,
               'opted_out', t.opted_out_at IS NOT NULL)) ORDER BY t.last_message_at DESC NULLS LAST)
        FROM public.whatsapp_threads t JOIN public.whatsapp_lines ln ON ln.id = t.line_id
        LEFT JOIN public.crm_records r ON r.id = t.record_id
       WHERE (v_line.id IS NULL OR t.line_id = v_line.id)
         AND (p_scope = 'everyone' OR t.assignee_email = v.actor_email
              OR EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = t.record_id AND o.owner_email = v.actor_email))
         AND (p_filter <> 'unlinked' OR t.record_id IS NULL)
         AND (p_filter <> 'needs_reply' OR (t.last_inbound_at IS NOT NULL AND t.last_inbound_at >= COALESCE(
               (SELECT max(m.occurred_at) FROM public.whatsapp_messages m WHERE m.thread_id = t.id AND m.direction = 'outbound' AND NOT m.imported), 'epoch')))
         AND (v_q IS NULL OR lower(COALESCE(r.name, '') || ' ' || COALESCE(t.profile_name, '') || ' ' || t.wa_e164) LIKE '%' || v_q || '%')), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_inbox(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_inbox(text, text, text, text) TO authenticated, service_role;

-- Copied from 20290116104847_issue_4847_m47_audit_fixes.sql; #4847 M48: the line, whether the reader may send as it,
-- the same number's chat on the other line ("Also on …"), and each message's source.
CREATE OR REPLACE FUNCTION public.whatsapp_thread(p_thread uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; t public.whatsapp_threads; r public.crm_records; x public.crm_record_pipelines; l public.whatsapp_lines;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO t FROM public.whatsapp_threads WHERE id = p_thread;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That chat is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO r FROM public.crm_records WHERE id = t.record_id;
  SELECT * INTO x FROM public.crm_record_pipelines WHERE record_id = t.record_id AND is_home;
  SELECT * INTO l FROM public.whatsapp_lines WHERE id = t.line_id;
  RETURN jsonb_build_object(
    'thread', jsonb_strip_nulls(jsonb_build_object('id', t.id, 'number', t.wa_e164, 'name', COALESCE(r.name, t.profile_name),
                'profile_name', t.profile_name, 'provider', l.provider,
                'record_id', t.record_id, 'assignee_email', t.assignee_email, 'assignee', CASE WHEN t.assignee_email IS NOT NULL THEN public.ops_name(t.assignee_email) END,
                'opted_out', t.opted_out_at IS NOT NULL, 'country', public.whatsapp_4847_country(t.wa_e164),
                'can_send', public.whatsapp_can_send(l.id, v.actor_email),
                'window_left_seconds', CASE WHEN t.last_inbound_at IS NULL THEN 0
                                             ELSE GREATEST(0, floor(extract(epoch FROM (t.last_inbound_at + interval '24 hours' - now())))::integer) END)),
    'line', jsonb_strip_nulls(jsonb_build_object('key', l.key, 'label', l.label, 'short_label', l.short_label, 'e164', l.e164,
                'provider', l.provider, 'mode', l.mode, 'status', l.status, 'inbox_live', l.inbox_live,
                'owner_email', l.owner_email, 'owner', CASE WHEN l.owner_email IS NOT NULL THEN public.ops_name(l.owner_email) END)),
    'other_lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('thread_id', o.id, 'key', ol.key, 'label', ol.label, 'short_label', ol.short_label,
                    'messages', (SELECT count(*) FROM public.whatsapp_messages m WHERE m.thread_id = o.id)) ORDER BY ol.key)
                  FROM public.whatsapp_threads o JOIN public.whatsapp_lines ol ON ol.id = o.line_id
                 WHERE o.wa_e164 = t.wa_e164 AND o.id <> t.id), '[]'::jsonb),
    'card', CASE WHEN r.id IS NULL THEN NULL ELSE jsonb_strip_nulls(jsonb_build_object('id', r.id, 'pipeline', r.pipeline, 'name', r.name,
                'stage', public.crm_stage_def(r.pipeline, x.stage)->>'label', 'grade', x.grade, 'next_action', r.next_action, 'due_on', r.due_on,
                'contact_rule', r.contact_rule,
                'owner', (SELECT public.ops_name(o.owner_email) FROM public.crm_record_owners o WHERE o.record_id = r.id ORDER BY o.is_main DESC, o.added_at LIMIT 1))) END,
    'messages', COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                  'id', m.id, 'direction', m.direction, 'kind', m.kind, 'body', m.body, 'template', m.template_name,
                  'template_language', tp.language, 'template_label', tp.name,
                  'status', m.status, 'error', m.error, 'at', m.occurred_at, 'imported', m.imported, 'author', m.import_author,
                  'source', COALESCE(m.source, CASE WHEN m.imported THEN 'import' WHEN m.direction = 'inbound' THEN 'contact' ELSE 'admin' END),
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

-- Copied from 20290116104847_issue_4847_m47_audit_fixes.sql; #4847 M48: the provider is the thread's line's.
CREATE OR REPLACE FUNCTION public.whatsapp_templates_list(p_thread uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_country text; v_prices jsonb; v_twilio boolean;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT public.whatsapp_4847_country(t.wa_e164), l.provider = 'twilio' INTO v_country, v_twilio
    FROM public.whatsapp_threads t JOIN public.whatsapp_lines l ON l.id = t.line_id WHERE t.id = p_thread;
  IF v_twilio IS NULL THEN
    SELECT l.provider = 'twilio' INTO v_twilio FROM public.whatsapp_lines l WHERE l.key = 'us';
  END IF;
  SELECT s.value->'prices' INTO v_prices FROM public.ops_settings s WHERE s.key = 'whatsapp';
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

-- Copied from 20290116104847_issue_4847_m47_audit_fixes.sql; #4847 M48: unread chats per line too.
CREATE OR REPLACE FUNCTION public.whatsapp_unread_count() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object(
    'threads', (SELECT count(*) FROM public.whatsapp_threads t WHERE t.unread > 0),
    'unlinked', (SELECT count(*) FROM public.whatsapp_threads t WHERE t.unread > 0 AND t.record_id IS NULL),
    'lines', COALESCE((SELECT jsonb_object_agg(l.key, (SELECT count(*) FROM public.whatsapp_threads t WHERE t.line_id = l.id AND t.unread > 0))
                         FROM public.whatsapp_lines l), '{}'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_unread_count() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_unread_count() TO authenticated, service_role;

-- Automations › Health and the line settings: every line, its state, owner, senders and unread chats.
CREATE OR REPLACE FUNCTION public.whatsapp_lines_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object(
    'is_admin', COALESCE(public.admin_team_role() IN ('owner', 'admin'), false),
    'items', COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'key', l.key, 'label', l.label, 'short_label', l.short_label, 'e164', l.e164, 'provider', l.provider, 'mode', l.mode,
        'status', l.status, 'status_reason', l.status_reason, 'inbox_live', l.inbox_live,
        'last_webhook_at', l.last_webhook_at, 'history_progress', l.history_progress, 'history_imported_at', l.history_imported_at,
        'last_message_in_at', (SELECT max(t.last_inbound_at) FROM public.whatsapp_threads t WHERE t.line_id = l.id),
        'owner_email', l.owner_email, 'owner', CASE WHEN l.owner_email IS NOT NULL THEN public.ops_name(l.owner_email) END,
        'senders', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', s.email, 'name', public.ops_name(s.email)) ORDER BY s.email)
                               FROM public.whatsapp_line_senders s WHERE s.line_id = l.id), '[]'::jsonb),
        'open_to_everyone', l.key = 'us' AND NOT EXISTS (SELECT 1 FROM public.whatsapp_line_senders s WHERE s.line_id = l.id),
        'unread', (SELECT count(*) FROM public.whatsapp_threads t WHERE t.line_id = l.id AND t.unread > 0),
        'threads', (SELECT count(*) FROM public.whatsapp_threads t WHERE t.line_id = l.id),
        'can_send', public.whatsapp_can_send(l.id, v.actor_email))) ORDER BY l.key = 'us' DESC, l.key)
      FROM public.whatsapp_lines l), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_lines_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_lines_list() TO authenticated, service_role;

-- Owners and admins: a line's name, owner and senders (logged as setting_changed).
CREATE OR REPLACE FUNCTION public.whatsapp_line_update(p_key text, p_patch jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; l public.whatsapp_lines; v_label text; v_owner text; e text; v_senders text[];
        v_before jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF public.admin_team_role() IS DISTINCT FROM 'owner' AND public.admin_team_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'forbidden: Only the owner or an admin can change a WhatsApp line.' USING ERRCODE = '42501';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN RAISE EXCEPTION 'invalid_setting: Nothing to change.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO l FROM public.whatsapp_lines x WHERE x.key = p_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That WhatsApp line is not here.' USING ERRCODE = 'P0002'; END IF;
  v_before := jsonb_build_object('label', l.label, 'owner_email', l.owner_email,
    'senders', COALESCE((SELECT jsonb_agg(s.email ORDER BY s.email) FROM public.whatsapp_line_senders s WHERE s.line_id = l.id), '[]'::jsonb));
  IF p_patch ? 'label' THEN
    v_label := btrim(COALESCE(p_patch->>'label', ''));
    IF char_length(v_label) NOT BETWEEN 1 AND 40 THEN RAISE EXCEPTION 'invalid_label: Name the line (up to 40 characters).' USING ERRCODE = '22023'; END IF;
    UPDATE public.whatsapp_lines SET label = v_label WHERE id = l.id;
  END IF;
  IF p_patch ? 'owner_email' THEN
    v_owner := NULLIF(lower(btrim(COALESCE(p_patch->>'owner_email', ''))), '');
    IF v_owner IS NOT NULL AND NOT public.crm_engine_on_team(v_owner) THEN
      RAISE EXCEPTION 'invalid_person: Pick someone on the team.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.whatsapp_lines SET owner_email = v_owner WHERE id = l.id;
  END IF;
  IF p_patch ? 'senders' THEN
    IF jsonb_typeof(p_patch->'senders') <> 'array' THEN RAISE EXCEPTION 'invalid_senders: Send a list of people.' USING ERRCODE = '22023'; END IF;
    SELECT COALESCE(array_agg(DISTINCT lower(btrim(x))), ARRAY[]::text[]) INTO v_senders
      FROM jsonb_array_elements_text(p_patch->'senders') x WHERE btrim(x) <> '';
    FOREACH e IN ARRAY v_senders LOOP
      IF NOT public.crm_engine_on_team(e) THEN RAISE EXCEPTION 'invalid_person: % is not on the team.', e USING ERRCODE = '22023'; END IF;
    END LOOP;
    DELETE FROM public.whatsapp_line_senders s WHERE s.line_id = l.id AND NOT (s.email = ANY (v_senders));
    INSERT INTO public.whatsapp_line_senders (line_id, email, added_by)
    SELECT l.id, x, v.actor_email FROM unnest(v_senders) x ON CONFLICT (line_id, email) DO NOTHING;
  END IF;
  SELECT * INTO l FROM public.whatsapp_lines x WHERE x.id = l.id;
  PERFORM public.ops_log_write(v.actor_email, NULL, 'setting_changed', 'info', NULL, NULL, NULL,
    left(format('%s changed the WhatsApp line %s.', public.ops_name(v.actor_email), l.label), 500),
    jsonb_build_object('key', 'whatsapp_line', 'line', l.key, 'before', v_before,
      'after', jsonb_build_object('label', l.label, 'owner_email', l.owner_email,
        'senders', COALESCE((SELECT jsonb_agg(s.email ORDER BY s.email) FROM public.whatsapp_line_senders s WHERE s.line_id = l.id), '[]'::jsonb))));
  RETURN jsonb_build_object('key', l.key, 'label', l.label, 'owner_email', l.owner_email,
    'senders', COALESCE((SELECT jsonb_agg(s.email ORDER BY s.email) FROM public.whatsapp_line_senders s WHERE s.line_id = l.id), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_line_update(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_line_update(text, jsonb) TO authenticated, service_role;

-- Copied from 20290116104847_issue_4847_m47_audit_fixes.sql; #4847 M48: per line (default US). The US line also
-- keeps ops_settings 'whatsapp'.inbox_live in step, which older readers (setup requests, Health) still read.
DROP FUNCTION IF EXISTS public.whatsapp_inbox_live_set(boolean, text);
CREATE OR REPLACE FUNCTION public.whatsapp_inbox_live_set(p_on boolean, p_reason text DEFAULT NULL, p_line_key text DEFAULT 'us') RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_before jsonb; v_after jsonb; v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), ''); l public.whatsapp_lines;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF public.admin_team_role() IS DISTINCT FROM 'owner' AND public.admin_team_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'forbidden: Only the owner or an admin can switch the WhatsApp inbox on or off.' USING ERRCODE = '42501';
  END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'invalid_setting: Say on or off.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO l FROM public.whatsapp_lines x WHERE x.key = COALESCE(p_line_key, 'us') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That WhatsApp line is not here.' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.whatsapp_lines SET inbox_live = p_on WHERE id = l.id;
  IF l.key = 'us' THEN
    SELECT s.value INTO v_before FROM public.ops_settings s WHERE s.key = 'whatsapp' FOR UPDATE;
    v_after := COALESCE(v_before, '{}'::jsonb) || jsonb_build_object('inbox_live', p_on);
    INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('whatsapp', v_after, v.actor_email)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
  END IF;
  PERFORM public.ops_log_write(v.actor_email, NULL, 'setting_changed', 'info', NULL, NULL, NULL,
    left(format('%s switched replies from %s %s%s.', public.ops_name(v.actor_email), l.label, CASE WHEN p_on THEN 'on' ELSE 'off' END,
                COALESCE(': ' || v_reason, '')), 500),
    jsonb_build_object('key', 'whatsapp', 'field', 'inbox_live', 'line', l.key, 'before', l.inbox_live, 'after', p_on));
  RETURN jsonb_build_object('inbox_live', p_on, 'line_key', l.key);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_inbox_live_set(boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_inbox_live_set(boolean, text, text) TO authenticated, service_role;

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M48: a chat given to another person tells them (the
-- M47 alert path; the notice itself is never stored as a message).
CREATE OR REPLACE FUNCTION public.whatsapp_thread_assign(p_thread uuid, p_email text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_to text := lower(btrim(COALESCE(p_email, ''))); t public.whatsapp_threads; v_was text; n public.whatsapp_messages;
        v_label text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_to <> '' AND NOT EXISTS (SELECT 1 FROM public.admin_users a WHERE lower(a.email) = v_to AND a.status = 'active'
                                UNION ALL SELECT 1 FROM public.admin_team_members m WHERE lower(m.email) = v_to AND m.status = 'active') THEN
    RAISE EXCEPTION 'invalid_person: Pick someone on the team.' USING ERRCODE = '22023';
  END IF;
  SELECT x.assignee_email INTO v_was FROM public.whatsapp_threads x WHERE x.id = p_thread FOR UPDATE;
  UPDATE public.whatsapp_threads SET assignee_email = NULLIF(v_to, '') WHERE id = p_thread RETURNING * INTO t;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That chat is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF v_to <> '' AND v_to IS DISTINCT FROM lower(btrim(COALESCE(v_was, ''))) AND v_to <> v.actor_email THEN
    SELECT l.label INTO v_label FROM public.whatsapp_lines l WHERE l.id = t.line_id;
    n.kind := 'system'; n.direction := 'outbound'; n.import_author := 'assigned'; n.imported := false;
    n.occurred_at := clock_timestamp();
    n.body := public.ops_name(v.actor_email) || ' gave you this chat on ' || COALESCE(v_label, 'WhatsApp') || '.';
    PERFORM public.whatsapp_4847_notify_unlinked(t, n);
  END IF;
  RETURN jsonb_build_object('thread_id', p_thread, 'assignee', public.ops_name(NULLIF(v_to, '')));
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_thread_assign(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_thread_assign(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Imports and calls find their line
-- ---------------------------------------------------------------------------
-- Copied from 20290116104847_issue_4847_m47_audit_fixes.sql; #4847 M48: a WhatsApp Web export comes from the
-- phone, so it files on the phone's line (the coexistence line; the US line when there is none).
CREATE OR REPLACE FUNCTION public.whatsapp_import_lines(p_e164 text, p_file_name text, p_lines jsonb, p_actor text, p_record uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; l jsonb; v_added integer := 0; v_n integer := 0; v_media integer := 0; v_id uuid;
        v_key text; v_status text; v_imp uuid; v_us boolean; v_text text; v_quotes integer := 0; v_line uuid;
BEGIN
  IF COALESCE(p_e164, '') !~ '^\+[0-9]{6,16}$' THEN
    -- No number in the export: it waits in Needs linking.
    INSERT INTO public.whatsapp_imports (file_name, wa_e164, lines, added, media, status, imported_by)
    VALUES (left(p_file_name, 200), NULL, jsonb_array_length(p_lines), 0, 0, 'needs_linking', p_actor) RETURNING id INTO v_imp;
    RETURN jsonb_build_object('import_id', v_imp, 'status', 'needs_linking', 'added', 0);
  END IF;
  SELECT x.id INTO v_line FROM public.whatsapp_lines x ORDER BY (x.mode = 'coexistence') DESC, (x.key = 'us') DESC, x.key LIMIT 1;
  t := public.whatsapp_line_thread(v_line, p_e164, NULL);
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
    INSERT INTO public.whatsapp_messages (thread_id, import_key, direction, kind, body, imported, import_author, occurred_at, media_ref, source)
    VALUES (t.id, v_key, CASE WHEN v_us THEN 'outbound' ELSE 'inbound' END,
            CASE WHEN l->>'media' IS NOT NULL THEN 'document' ELSE 'text' END,
            left(v_text, 4096), true, left(l->>'author', 120), (l->>'at')::timestamptz, l->>'media', 'import')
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

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4847 M48: the call's line (phone_number_id); a call to a
-- number on no line is not rung.
CREATE OR REPLACE FUNCTION public.whatsapp_call_event(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.whatsapp_threads; g public.whatsapp_ringing; v_owner text; v_call jsonb; v_pipe text; v_name text; v_alert uuid;
        ln public.whatsapp_lines;
BEGIN
  IF COALESCE(p->>'from', '') !~ '^\+[0-9]{6,16}$' OR NULLIF(p->>'call_id', '') IS NULL THEN
    RAISE EXCEPTION 'invalid_call' USING ERRCODE = '22023';
  END IF;
  ln := public.whatsapp_line_for(p);
  IF ln.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'unknown_line'); END IF;
  t := public.whatsapp_line_thread(ln.id, p->>'from', NULLIF(p->>'name', ''));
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
  INSERT INTO public.whatsapp_messages (thread_id, wamid, direction, kind, body, source, occurred_at)
  VALUES (t.id, 'call:' || (p->>'call_id'), 'inbound', 'call',
          CASE WHEN g.answered_by IS NULL THEN 'Missed WhatsApp call' ELSE 'WhatsApp call' END, 'contact', COALESCE(g.started_at, now()))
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
REVOKE ALL ON FUNCTION public.whatsapp_call_event(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_call_event(jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 10. Self-check
-- ---------------------------------------------------------------------------
DO $m48check$
DECLARE f text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.whatsapp_threads WHERE line_id IS NULL) THEN
    RAISE EXCEPTION '#4847 M48: a WhatsApp chat has no line';
  END IF;
  IF (SELECT count(*) FROM public.whatsapp_lines WHERE key IN ('us', 'ng')) <> 2 THEN
    RAISE EXCEPTION '#4847 M48: the two lines are not seeded';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_threads_wa_e164_key')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_threads_line_number_key' AND contype = 'u') THEN
    RAISE EXCEPTION '#4847 M48: a chat must be unique on (line, number), not the number alone';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.whatsapp_lines'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.whatsapp_line_senders'::regclass)
     OR has_table_privilege('authenticated', 'public.whatsapp_lines', 'select')
     OR has_table_privilege('anon', 'public.whatsapp_line_senders', 'select') THEN
    RAISE EXCEPTION '#4847 M48: the line tables are read through functions only';
  END IF;
  FOREACH f IN ARRAY ARRAY['public.whatsapp_can_send(uuid,text)', 'public.whatsapp_line_for(jsonb)',
                           'public.whatsapp_line_thread(uuid,text,text)', 'public.whatsapp_send_check(uuid,text,text)',
                           'public.whatsapp_send_check(uuid,text)', 'public.whatsapp_ingest_message(jsonb)',
                           'public.whatsapp_line_history_progress(jsonb,integer)', 'public.whatsapp_set_connection(boolean,text,text)'] LOOP
    IF has_function_privilege('authenticated', f, 'execute') OR has_function_privilege('anon', f, 'execute') THEN
      RAISE EXCEPTION '#4847 M48: % is for the server only', f;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.whatsapp_thread_open(text,text,uuid)', 'public.whatsapp_inbox(text,text,text,text)',
                           'public.whatsapp_lines_list()', 'public.whatsapp_line_update(text,jsonb)',
                           'public.whatsapp_inbox_live_set(boolean,text,text)', 'public.whatsapp_thread(uuid)'] LOOP
    IF NOT has_function_privilege('authenticated', f, 'execute') OR has_function_privilege('anon', f, 'execute') THEN
      RAISE EXCEPTION '#4847 M48: % is for signed-in teammates only', f;
    END IF;
  END LOOP;
END
$m48check$;

COMMIT;
