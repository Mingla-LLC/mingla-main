-- #4847 M8 (P6): full email threads and Gmail sync state (S28.6, S31.18; Q32, Q33).
--
--   1. crm_email_log gains the thread, the Gmail id, To and Cc, the source (connector, gmail_sync,
--      mingla_send), who sent it, the automation send, and opens and clicks. Existing rows stay
--      source='connector'.
--   2. crm_email_bodies (plain text, attachments not kept: Q-5 is open) and gmail_sync_state
--      (one row per mailbox; ships with no mailbox enabled).
--   3. gmail_ingest_message (service role, E5): only mail to or from an address on a card is kept;
--      internal-only mail is dropped. An inbound message writes an inbound email touch, which stops
--      or pauses the card's sequences (the existing automation_4847_on_touch rule).
--   4. Team RPCs: the Email inbox, one thread, a card's back-fill progress, and the mailbox list
--      with on and off (admins only).
--
-- Probe M8:
--   before: select count(*), max(created_at) from crm_email_log;
--   after:  select source, count(*) from crm_email_log group by 1;   -- connector only (nothing re-labelled)
--           select count(*) from gmail_sync_state where enabled;      -- 0
-- Rollback: DROP the functions added here; DROP TABLE crm_email_bodies, gmail_sync_state;
--   ALTER TABLE crm_email_log DROP the new columns (record_id stays NOT NULL only if no null rows exist).

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.crm_email_log
  ADD COLUMN thread_id text CHECK (thread_id IS NULL OR thread_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  ADD COLUMN gmail_id text CHECK (gmail_id IS NULL OR gmail_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  ADD COLUMN to_addresses text[], ADD COLUMN cc_addresses text[],
  ADD COLUMN source text NOT NULL DEFAULT 'connector' CHECK (source IN ('connector','gmail_sync','mingla_send')),
  ADD COLUMN sent_by_email text, ADD COLUMN automation_send_id uuid,
  ADD COLUMN opened_at timestamptz, ADD COLUMN clicked_at timestamptz,
  ALTER COLUMN record_id DROP NOT NULL;
CREATE UNIQUE INDEX crm_email_log_gmail ON public.crm_email_log (mailbox, gmail_id, record_id) WHERE gmail_id IS NOT NULL;
CREATE INDEX crm_email_log_by_thread ON public.crm_email_log (thread_id, sent_at) WHERE thread_id IS NOT NULL;

CREATE TABLE public.crm_email_bodies (
  email_id uuid PRIMARY KEY REFERENCES public.crm_email_log(id) ON DELETE CASCADE,
  body_text text CHECK (char_length(body_text) <= 100000),
  has_attachments boolean NOT NULL DEFAULT false,
  attachment_names text[]);

CREATE TABLE public.gmail_sync_state (
  mailbox text PRIMARY KEY CHECK (mailbox = lower(mailbox) AND mailbox ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  enabled boolean NOT NULL DEFAULT false,
  history_id text, watch_expires_at timestamptz,
  backfill_from date, backfill_cursor text, backfill_done_at timestamptz,
  backfill_seen integer NOT NULL DEFAULT 0,
  last_ok_at timestamptz, last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 300),
  updated_by text, updated_at timestamptz NOT NULL DEFAULT now());

ALTER TABLE public.crm_email_bodies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gmail_sync_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_email_bodies, public.gmail_sync_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_email_bodies, public.gmail_sync_state TO service_role;

-- Is this address ours (internal)? From ops_settings.gmail.internal_domains.
CREATE FUNCTION public.gmail_4847_is_internal(p_address text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(split_part(lower(p_address), '@', 2) = ANY (ARRAY(
           SELECT lower(d) FROM public.ops_settings s, jsonb_array_elements_text(COALESCE(s.value->'internal_domains', '[]'::jsonb)) d
            WHERE s.key = 'gmail')), false)
$$;
REVOKE ALL ON FUNCTION public.gmail_4847_is_internal(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gmail_4847_is_internal(text) TO service_role;

-- E5: one Gmail message. p_msg: {gmail_id, thread_id, message_id, from, to[], cc[], subject, sent_at, body, attachment_names[]}
-- Returns how many cards it was logged on. Unmatched or internal-only mail is not stored.
CREATE FUNCTION public.gmail_ingest_message(p_mailbox text, p_msg jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_mailbox text := lower(btrim(p_mailbox));
  -- "Name <a@b>" or "a@b": the address only, lower case.
  v_from text := lower(btrim(COALESCE(substring(p_msg->>'from' FROM '<([^>]+)>'), p_msg->>'from', '')));
  v_to text[] := ARRAY(SELECT lower(btrim(COALESCE(substring(x FROM '<([^>]+)>'), x))) FROM jsonb_array_elements_text(COALESCE(p_msg->'to', '[]'::jsonb)) x);
  v_cc text[] := ARRAY(SELECT lower(btrim(COALESCE(substring(x FROM '<([^>]+)>'), x))) FROM jsonb_array_elements_text(COALESCE(p_msg->'cc', '[]'::jsonb)) x);
  v_dir text; v_addr text; v_rec uuid; v_logged integer := 0; v_id uuid; v_stage text; v_body text;
  v_names text[] := ARRAY(SELECT x FROM jsonb_array_elements_text(COALESCE(p_msg->'attachment_names', '[]'::jsonb)) x);
  v_sent timestamptz := COALESCE((p_msg->>'sent_at')::timestamptz, now());
  v_mid text := left(regexp_replace(COALESCE(NULLIF(p_msg->>'message_id', ''), p_msg->>'gmail_id'), '[^A-Za-z0-9_.:@<>+=-]', '', 'g'), 200);
BEGIN
  IF NULLIF(p_msg->>'gmail_id', '') IS NULL OR v_from = '' THEN RAISE EXCEPTION 'invalid_message' USING ERRCODE = '22023'; END IF;
  v_dir := CASE WHEN public.gmail_4847_is_internal(v_from) OR v_from = v_mailbox THEN 'outbound' ELSE 'inbound' END;
  v_body := left(p_msg->>'body', 100000);
  -- Every outside address on the message, matched to cards through their email identifiers.
  FOR v_addr, v_rec IN
    SELECT DISTINCT a.addr, i.record_id
      FROM unnest(ARRAY[v_from] || v_to || v_cc) AS a(addr)
      JOIN public.crm_record_identifiers i ON i.kind = 'email' AND i.value_key = public.crm_ident_key('email', a.addr)
      JOIN public.crm_records r ON r.id = i.record_id AND r.deleted_at IS NULL AND r.merged_into_id IS NULL
     WHERE a.addr <> '' AND NOT public.gmail_4847_is_internal(a.addr)
  LOOP
    SELECT r.stage INTO v_stage FROM public.crm_records r WHERE r.id = v_rec;
    INSERT INTO public.crm_email_log (message_id, record_id, matched_address, direction, mailbox, from_address, subject, snippet,
                                      sent_at, stage_at, logged_by, logged_via, thread_id, gmail_id, to_addresses, cc_addresses, source)
    VALUES (COALESCE(NULLIF(v_mid, ''), p_msg->>'gmail_id'), v_rec, v_addr, v_dir, v_mailbox, v_from, left(p_msg->>'subject', 500),
            left(regexp_replace(COALESCE(v_body, ''), '\s+', ' ', 'g'), 300), v_sent, v_stage, v_mailbox, 'gmail_sync',
            p_msg->>'thread_id', p_msg->>'gmail_id', v_to, v_cc, 'gmail_sync')
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      v_logged := v_logged + 1;
      INSERT INTO public.crm_email_bodies (email_id, body_text, has_attachments, attachment_names)
      VALUES (v_id, v_body, cardinality(v_names) > 0, NULLIF(v_names, ARRAY[]::text[]));
      -- A reply is a touch: it stops or pauses the card's sequences (S23.17, S28.6).
      IF v_dir = 'inbound' THEN
        INSERT INTO public.crm_activity (record_id, kind, via, channel, direction, message_ref, occurred_at, body)
        VALUES (v_rec, 'touch', 'system', 'email', 'inbound', 'gmail:' || (p_msg->>'gmail_id'), v_sent,
                left('Email: ' || COALESCE(p_msg->>'subject', '(no subject)'), 4000));
      END IF;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('logged', v_logged, 'direction', v_dir);
END;
$$;

-- E5 state writes: history id, watch expiry, back-fill cursor, errors.
CREATE FUNCTION public.gmail_sync_state_set(p_mailbox text, p_patch jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE s public.gmail_sync_state;
BEGIN
  UPDATE public.gmail_sync_state g SET
    history_id = CASE WHEN p_patch ? 'history_id' THEN p_patch->>'history_id' ELSE g.history_id END,
    watch_expires_at = CASE WHEN p_patch ? 'watch_expires_at' THEN (p_patch->>'watch_expires_at')::timestamptz ELSE g.watch_expires_at END,
    backfill_from = CASE WHEN p_patch ? 'backfill_from' THEN (p_patch->>'backfill_from')::date ELSE g.backfill_from END,
    backfill_cursor = CASE WHEN p_patch ? 'backfill_cursor' THEN p_patch->>'backfill_cursor' ELSE g.backfill_cursor END,
    backfill_done_at = CASE WHEN p_patch ? 'backfill_done_at' THEN (p_patch->>'backfill_done_at')::timestamptz ELSE g.backfill_done_at END,
    backfill_seen = g.backfill_seen + COALESCE((p_patch->>'seen_add')::integer, 0),
    last_ok_at = CASE WHEN p_patch ? 'error' THEN g.last_ok_at ELSE now() END,
    last_error = CASE WHEN p_patch ? 'error' THEN left(p_patch->>'error', 300) ELSE NULL END,
    updated_at = now()
   WHERE g.mailbox = lower(btrim(p_mailbox)) RETURNING * INTO s;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  RETURN to_jsonb(s);
END;
$$;

CREATE FUNCTION public.gmail_sync_mailboxes() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(g) ORDER BY g.mailbox), '[]'::jsonb) FROM public.gmail_sync_state g WHERE g.enabled
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.gmail_ingest_message(text,jsonb)', 'public.gmail_sync_state_set(text,jsonb)', 'public.gmail_sync_mailboxes()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$g$;

-- ---------------------------------------------------------------------------
-- Team RPCs
-- ---------------------------------------------------------------------------
-- Messages › Email: one row per thread (or per message without a thread), newest first.
-- p_scope 'mine' keeps threads on cards I own; p_filter 'needs_reply' keeps threads whose last mail came in.
CREATE FUNCTION public.admin_email_inbox(p_scope text DEFAULT 'mine', p_filter text DEFAULT 'all', p_search text DEFAULT NULL,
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
    SELECT jsonb_agg(t.row ORDER BY t.last_at DESC) FROM (
      SELECT DISTINCT ON (COALESCE(e.thread_id, e.id::text))
             COALESCE(e.sent_at, e.created_at) AS last_at,
             jsonb_strip_nulls(jsonb_build_object(
               'thread', COALESCE(e.thread_id, 'id:' || e.id), 'record_id', e.record_id, 'name', r.name,
               'pipeline', r.pipeline, 'subject', e.subject, 'snippet', e.snippet, 'direction', e.direction,
               'last_at', COALESCE(e.sent_at, e.created_at), 'mailbox', e.mailbox, 'source', e.source,
               'opened', e.opened_at IS NOT NULL,
               'owner', (SELECT public.ops_name(o.owner_email) FROM public.crm_record_owners o WHERE o.record_id = e.record_id
                          ORDER BY o.added_at LIMIT 1),
               'count', (SELECT count(*) FROM public.crm_email_log x WHERE x.thread_id = e.thread_id AND x.record_id IS NOT DISTINCT FROM e.record_id))) AS row,
             e.direction
        FROM public.crm_email_log e
        LEFT JOIN public.crm_records r ON r.id = e.record_id
       WHERE (p_scope = 'everyone' OR EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = e.record_id AND o.owner_email = v.actor_email))
         AND (p_filter <> 'unlinked' OR e.record_id IS NULL)
         AND (v_q IS NULL OR lower(COALESCE(r.name, '') || ' ' || COALESCE(e.subject, '') || ' ' || COALESCE(e.snippet, '') || ' ' || e.from_address) LIKE '%' || v_q || '%')
       ORDER BY COALESCE(e.thread_id, e.id::text), COALESCE(e.sent_at, e.created_at) DESC
    ) t
    WHERE p_filter <> 'needs_reply' OR t.direction = 'inbound'
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200)), '[]'::jsonb),
    'mailboxes_on', (SELECT count(*) FROM public.gmail_sync_state g WHERE g.enabled));
END;
$$;

-- One thread: every message with its body, who sent it (the team member, or an automation as them), opened.
CREATE FUNCTION public.admin_email_thread(p_thread text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object('thread', p_thread, 'messages', COALESCE((
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'id', e.id, 'record_id', e.record_id, 'direction', e.direction, 'from', e.from_address, 'to', e.to_addresses,
             'cc', e.cc_addresses, 'subject', e.subject, 'at', COALESCE(e.sent_at, e.created_at),
             'body', COALESCE(b.body_text, e.snippet), 'attachments', b.attachment_names, 'source', e.source,
             'sent_by', CASE WHEN e.source = 'mingla_send' AND e.automation_send_id IS NOT NULL
                             THEN public.ops_name(e.sent_by_email) || ' (automation)'
                             WHEN e.direction = 'outbound' THEN public.ops_name(COALESCE(e.sent_by_email, e.mailbox)) END,
             'opened_at', e.opened_at, 'clicked_at', e.clicked_at)) ORDER BY COALESCE(e.sent_at, e.created_at))
      FROM public.crm_email_log e LEFT JOIN public.crm_email_bodies b ON b.email_id = e.id
     WHERE (e.thread_id = p_thread OR ('id:' || e.id) = p_thread)), '[]'::jsonb));
END;
$$;

-- S31.18: while the 12-month back-fill runs, a card shows how many mailboxes are done.
CREATE FUNCTION public.crm_email_backfill_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object(
    'on', (SELECT count(*) FROM public.gmail_sync_state g WHERE g.enabled),
    'done', (SELECT count(*) FROM public.gmail_sync_state g WHERE g.enabled AND g.backfill_done_at IS NOT NULL),
    'running', EXISTS (SELECT 1 FROM public.gmail_sync_state g WHERE g.enabled AND g.backfill_done_at IS NULL));
END;
$$;

-- Admins list mailboxes and switch sync on or off (Automations › Health).
CREATE FUNCTION public.gmail_sync_admin(p_mailbox text DEFAULT NULL, p_enabled boolean DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_box text := lower(btrim(COALESCE(p_mailbox, '')));
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_mailbox IS NOT NULL THEN
    IF NOT public.is_admin_user() THEN
      RAISE EXCEPTION 'forbidden: Only admins switch mailbox sync on or off.' USING ERRCODE = '42501';
    END IF;
    IF v_box !~ '^[^@[:space:]]+@[^@[:space:]]+$' OR NOT public.gmail_4847_is_internal(v_box) THEN
      RAISE EXCEPTION 'invalid_mailbox: Use a Mingla mailbox address.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.gmail_sync_state (mailbox, enabled, backfill_from, updated_by)
    VALUES (v_box, COALESCE(p_enabled, false), (now() - interval '12 months')::date, v.actor_email)
    ON CONFLICT (mailbox) DO UPDATE SET enabled = COALESCE(p_enabled, public.gmail_sync_state.enabled),
      updated_by = v.actor_email, updated_at = now();
  END IF;
  RETURN COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('mailbox', g.mailbox, 'enabled', g.enabled,
            'backfill_done', g.backfill_done_at IS NOT NULL, 'backfill_seen', g.backfill_seen, 'last_ok_at', g.last_ok_at,
            'last_error', g.last_error, 'watch_expires_at', g.watch_expires_at)) ORDER BY g.mailbox)
    FROM public.gmail_sync_state g), '[]'::jsonb);
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_email_inbox(text,text,text,integer)', 'public.admin_email_thread(text)',
                           'public.crm_email_backfill_status()', 'public.gmail_sync_admin(text,boolean)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;

COMMIT;
