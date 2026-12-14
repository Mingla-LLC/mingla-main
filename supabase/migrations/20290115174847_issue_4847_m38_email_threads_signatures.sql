-- #4847 M38: email threads on the host card, replies in the same thread, and the signature picker.
--
--   crm_email_log.signature_address        which Gmail signature went under one of our emails: an address the
--                                          sender could use, 'none' (they picked No signature), or null (sent
--                                          before M38, or not by Mingla).
--   crm_upload_tokens.signature_address    the signature picked when a setup request was sent; its reminders
--                                          use the same one.
--   crm_email_thread_reads                 when a teammate last opened a card's email thread (new replies).
--   outreach_email_sent_meta(...)          service role (admin-send-email, setup-request): after Gmail took an
--                                          email, the signature used and the email's own Message-ID (so a later
--                                          reply can thread under it without asking Gmail).
--   setup_request_signature_set / _get     service role: keep and read a setup request's signature (and the
--                                          shared senders, where an alias's signature lives).
--   crm_card_email_reply_target(rec, id)   as the caller (Hosts and Creators area): the email being replied to,
--                                          only when it is on that card. The function never trusts the screen
--                                          for the thread, the Message-ID or the subject.
--   crm_card_email_threads(rec)            as the caller: the card's threads, newest first: subject, how many,
--                                          the last message (who, when, a line of it) and its state (new
--                                          reply, needs a reply, replied, sent).
--   crm_card_email_thread(id)              as the caller: one thread (named by any email in it), every message
--                                          in order with its body, attachments, who on the team sent it, the
--                                          From mailbox and the signature; marks nothing.
--   crm_card_email_thread_read(id)         as the caller: marks that thread read for them.
--
-- MINGLA-INVARIANT: I-CARD-EMAIL-THREAD-STAFF-ONLY | issue #4847 | a card's email threads and their bodies are read
--   only through the crm_ctx team check (Hosts and Creators area); nobody reads crm_email_thread_reads directly;
--   a reply target must be an email on the same card. Test: issue_4847_email_threads.implementor.pg17.test.sql.
--
-- Probe M38:
--   before: select count(*) from information_schema.columns where table_name = 'crm_email_log' and column_name = 'signature_address'; -- 0
--   after:  the same -- 1; select count(*) from public.crm_email_thread_reads; -- 0
-- Rollback: DROP FUNCTION crm_card_email_thread_read(uuid), crm_card_email_thread(uuid), crm_card_email_threads(uuid),
--   crm_card_email_reply_target(uuid, uuid), setup_request_signature_get(uuid), setup_request_signature_set(uuid, text),
--   outreach_email_sent_meta(uuid, text, text); DROP TABLE crm_email_thread_reads; ALTER TABLE crm_email_log and
--   crm_upload_tokens DROP COLUMN signature_address.

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.crm_email_log
  ADD COLUMN signature_address text
    CHECK (signature_address IS NULL OR signature_address = 'none' OR signature_address ~ '^[a-z0-9._%+-]+@usemingla\.com$');
ALTER TABLE public.crm_upload_tokens
  ADD COLUMN signature_address text
    CHECK (signature_address IS NULL OR signature_address = 'none' OR signature_address ~ '^[a-z0-9._%+-]+@usemingla\.com$');

CREATE TABLE public.crm_email_thread_reads (
  record_id uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  thread_key text NOT NULL CHECK (char_length(thread_key) BETWEEN 1 AND 120),
  reader_email text NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, thread_key, reader_email));
ALTER TABLE public.crm_email_thread_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_email_thread_reads FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_email_thread_reads TO service_role;

-- A signature choice as stored: 'none', a usemingla.com address (lower case), else null.
CREATE FUNCTION public.email_4847_signature_value(p_value text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN lower(btrim(COALESCE(p_value, ''))) = 'none' THEN 'none'
              WHEN lower(btrim(COALESCE(p_value, ''))) ~ '^[a-z0-9._%+-]+@usemingla\.com$' THEN lower(btrim(p_value))
              ELSE NULL END
$$;
REVOKE ALL ON FUNCTION public.email_4847_signature_value(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_4847_signature_value(text) TO service_role;

-- After Gmail took one of our emails: the signature used and its RFC Message-ID ("<...@...>" only).
CREATE FUNCTION public.outreach_email_sent_meta(p_id uuid, p_signature text, p_message_id text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_sig text := public.email_4847_signature_value(p_signature); v_mid text := btrim(COALESCE(p_message_id, ''));
BEGIN
  UPDATE public.crm_email_log e
     SET signature_address = COALESCE(v_sig, e.signature_address),
         message_id = CASE WHEN v_mid ~ '^<[^<>[:space:]]{3,240}>$' THEN v_mid ELSE e.message_id END
   WHERE e.id = p_id AND e.source = 'mingla_send';
  RETURN jsonb_build_object('updated', FOUND, 'signature', v_sig);
END;
$$;
REVOKE ALL ON FUNCTION public.outreach_email_sent_meta(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outreach_email_sent_meta(uuid, text, text) TO service_role;

CREATE FUNCTION public.setup_request_signature_set(p_request uuid, p_signature text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_sig text := public.email_4847_signature_value(p_signature);
BEGIN
  UPDATE public.crm_upload_tokens t SET signature_address = v_sig WHERE t.id = p_request AND t.kind = 'setup';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That setup request is no longer here.' USING ERRCODE = 'P0002'; END IF;
  RETURN v_sig;
END;
$$;
REVOKE ALL ON FUNCTION public.setup_request_signature_set(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.setup_request_signature_set(uuid, text) TO service_role;

-- A reminder's signature (null: the sender's own, as before M38) and the shared senders switched on (an alias's
-- signature is kept on the shared mailbox it belongs to).
CREATE FUNCTION public.setup_request_signature_get(p_request uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'signature', (SELECT t.signature_address FROM public.crm_upload_tokens t WHERE t.id = p_request AND t.kind = 'setup'),
    'hosts', COALESCE((SELECT jsonb_agg(s.address ORDER BY s.address) FROM public.outreach_email_senders s WHERE s.enabled), '[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.setup_request_signature_get(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.setup_request_signature_get(uuid) TO service_role;

-- The email a reply answers: only one on this card. Its mailbox, Gmail ids, Message-ID and subject.
CREATE FUNCTION public.crm_card_email_reply_target(p_record uuid, p_email uuid) RETURNS jsonb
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
    'message_id', e.message_id, 'subject', e.subject, 'direction', e.direction, 'from', e.from_address));
END;
$$;

-- A thread's key on a card: Gmail's thread id, or the one email when it has none.
CREATE FUNCTION public.crm_4847_thread_key(e public.crm_email_log) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT COALESCE(e.thread_id, 'id:' || e.id::text) $$;
REVOKE ALL ON FUNCTION public.crm_4847_thread_key(public.crm_email_log) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_thread_key(public.crm_email_log) TO service_role;

-- Who a message is from, in words: a teammate by name, else the address.
CREATE FUNCTION public.crm_4847_email_who(e public.crm_email_log) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN e.direction = 'inbound' THEN e.from_address
              WHEN e.source = 'mingla_send' AND e.automation_send_id IS NOT NULL THEN public.ops_name(e.sent_by_email) || ' (automation)'
              ELSE public.ops_name(COALESCE(e.sent_by_email, CASE WHEN e.source = 'connector' THEN e.logged_by END, e.mailbox)) END
$$;
REVOKE ALL ON FUNCTION public.crm_4847_email_who(public.crm_email_log) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_email_who(public.crm_email_log) TO service_role;

CREATE FUNCTION public.crm_card_email_threads(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('threads', COALESCE((
    SELECT jsonb_agg(t.row ORDER BY t.last_at DESC) FROM (
      SELECT k.last_at, jsonb_strip_nulls(jsonb_build_object(
               'open_id', k.last_id, 'subject', COALESCE(k.first_subject, '(no subject)'), 'count', k.n,
               'last_at', k.last_at, 'last_direction', k.last_direction, 'last_who', k.last_who, 'last_line', k.last_line,
               'replied', k.inbound > 0,
               'state', CASE WHEN k.last_direction = 'inbound' AND (rd.read_at IS NULL OR rd.read_at < k.last_at) THEN 'new_reply'
                             WHEN k.last_direction = 'inbound' THEN 'needs_reply'
                             WHEN k.inbound > 0 THEN 'replied'
                             ELSE 'sent' END)) AS row
        FROM (
          SELECT public.crm_4847_thread_key(e) AS key, count(*) AS n,
                 count(*) FILTER (WHERE e.direction = 'inbound') AS inbound,
                 (array_agg(e.id ORDER BY COALESCE(e.sent_at, e.created_at) DESC, e.id DESC))[1] AS last_id,
                 max(COALESCE(e.sent_at, e.created_at)) AS last_at,
                 (array_agg(e.direction ORDER BY COALESCE(e.sent_at, e.created_at) DESC, e.id DESC))[1] AS last_direction,
                 (array_agg(public.crm_4847_email_who(e) ORDER BY COALESCE(e.sent_at, e.created_at) DESC, e.id DESC))[1] AS last_who,
                 (array_agg(left(e.snippet, 140) ORDER BY COALESCE(e.sent_at, e.created_at) DESC, e.id DESC))[1] AS last_line,
                 (array_agg(e.subject ORDER BY COALESCE(e.sent_at, e.created_at), e.id))[1] AS first_subject
            FROM public.crm_email_log e WHERE e.record_id = p_record
           GROUP BY 1) k
        LEFT JOIN public.crm_email_thread_reads rd ON rd.record_id = p_record AND rd.thread_key = k.key AND rd.reader_email = v.actor_email
    ) t), '[]'::jsonb));
END;
$$;

CREATE FUNCTION public.crm_card_email_thread(p_email uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; e0 public.crm_email_log; c public.crm_records; v_key text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO e0 FROM public.crm_email_log x WHERE x.id = p_email AND x.record_id IS NOT NULL;
  IF FOUND THEN SELECT * INTO c FROM public.crm_records r WHERE r.id = e0.record_id AND r.deleted_at IS NULL; END IF;
  IF e0.id IS NULL OR c.id IS NULL THEN
    RAISE EXCEPTION 'not_found: That email is no longer on a card.' USING ERRCODE = 'P0002';
  END IF;
  v_key := public.crm_4847_thread_key(e0);
  RETURN jsonb_build_object(
    'record', jsonb_build_object('id', c.id, 'name', c.name, 'pipeline', c.pipeline,
      -- The address a reply goes to: the card's first working email (as crm_card_email_prepare picks it).
      'email', (SELECT i.value FROM public.crm_record_identifiers i WHERE i.record_id = c.id AND i.kind = 'email' AND i.status = 'ok'
                 ORDER BY i.created_at, i.id LIMIT 1)),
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
               'opened_at', e.opened_at))
             ORDER BY COALESCE(e.sent_at, e.created_at), e.id)
        FROM public.crm_email_log e LEFT JOIN public.crm_email_bodies b ON b.email_id = e.id
       WHERE e.record_id = c.id AND public.crm_4847_thread_key(e) = v_key), '[]'::jsonb));
END;
$$;

CREATE FUNCTION public.crm_card_email_thread_read(p_email uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; e0 public.crm_email_log;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO e0 FROM public.crm_email_log x WHERE x.id = p_email AND x.record_id IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That email is no longer on a card.' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO public.crm_email_thread_reads (record_id, thread_key, reader_email, read_at)
  VALUES (e0.record_id, public.crm_4847_thread_key(e0), v.actor_email, now())
  ON CONFLICT (record_id, thread_key, reader_email) DO UPDATE SET read_at = now();
  RETURN jsonb_build_object('read', true);
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.crm_card_email_reply_target(uuid,uuid)', 'public.crm_card_email_threads(uuid)',
                           'public.crm_card_email_thread(uuid)', 'public.crm_card_email_thread_read(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;

COMMIT;
