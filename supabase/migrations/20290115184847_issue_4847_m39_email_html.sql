-- #4847 M39: a card's emails keep their real HTML, so the thread panel shows each email as it arrived.
--
--   crm_email_bodies.body_html       the email's HTML: ours exactly as sent (the MIME text/html part), theirs and
--                                    anything gmail-sync ingests as cleaned on the way in (no scripts, frames,
--                                    forms, event handlers or tracking pixels). Capped at 512 KB (bytes).
--   crm_email_bodies.html_state      kept | text_only (the email had no HTML part) | too_large (over 512 KB: shown as
--                                    text) | gone (Gmail no longer has it). Null: not fetched yet.
--   crm_email_bodies.html_at         when the HTML (or the state) was kept.
--   crm_email_bodies.attachments     [{name, size}] (bytes), when known; attachment_names stays as it was.
--   crm_email_bodies.from_name       the From header's display name ("Tola Testcard"), as their mail app shows it.
--   crm_email_html_keep(...)         service role (admin-send-email, setup-request, the on-demand fetch): keeps an
--                                    email's HTML once. The first HTML kept wins (the email as sent never changes).
--   crm_card_email_html_source(id)   as the caller (Hosts and Creators area): the Gmail mailbox and message id of an
--                                    email on a card that has no HTML yet, so the server can fetch it on demand.
--   gmail_ingest_message             (replaced) also keeps html, html_state, attachments and from_name from p_msg.
--   crm_card_email_thread            (replaced) each message also carries html, html_state, attachments with sizes
--                                    html_fetch (true: its HTML can still be fetched from Gmail) and from_name. An automation
--                                    email with no kept HTML shows the HTML its send rendered.
--
-- MINGLA-INVARIANT: I-CARD-EMAIL-HTML-STAFF-ONLY | issue #4847 | an email's HTML is read only through the crm_ctx
--   team check (crm_card_email_thread, crm_card_email_html_source); only the service role writes it, and the first
--   HTML kept is never replaced. Test: issue_4847_email_html.implementor.pg17.test.sql.
--
-- Probe M39:
--   before: select count(*) from information_schema.columns where table_name = 'crm_email_bodies' and column_name = 'body_html'; -- 0
--   after:  the same -- 1; select html_state, count(*) from public.crm_email_bodies group by 1; -- all null
-- Rollback: DROP FUNCTION crm_card_email_html_source(uuid), crm_email_html_keep(uuid, text, text, jsonb, text);
--   re-run gmail_ingest_message from M8 and crm_card_email_thread from M38; ALTER TABLE crm_email_bodies DROP COLUMN
--   body_html, html_state, html_at, attachments, from_name.

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.crm_email_bodies
  ADD COLUMN body_html text CHECK (body_html IS NULL OR octet_length(body_html) <= 524288),
  ADD COLUMN html_state text CHECK (html_state IS NULL OR html_state IN ('kept', 'text_only', 'too_large', 'gone')),
  ADD COLUMN html_at timestamptz,
  ADD COLUMN attachments jsonb CHECK (attachments IS NULL OR (jsonb_typeof(attachments) = 'array' AND jsonb_array_length(attachments) <= 50)),
  ADD COLUMN from_name text CHECK (from_name IS NULL OR char_length(from_name) <= 200);

-- [{name, size}] from anything: names (text, up to 200) and sizes (whole bytes >= 0, else null); at most 50.
CREATE FUNCTION public.email_4847_attachments(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT NULLIF(COALESCE((
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('name', left(btrim(a->>'name'), 200),
             'size', CASE WHEN (a->>'size') ~ '^[0-9]{1,12}$' THEN (a->>'size')::bigint END)) ORDER BY o)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p) = 'array' THEN p ELSE '[]'::jsonb END) WITH ORDINALITY AS x(a, o)
     WHERE jsonb_typeof(a) = 'object' AND btrim(COALESCE(a->>'name', '')) <> '' AND o <= 50), '[]'::jsonb), '[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.email_4847_attachments(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_4847_attachments(jsonb) TO service_role;

-- Keeps an email's HTML once (service role). p_state: kept (with p_html), text_only, too_large or gone. HTML over
-- 512 KB is not kept: the state is too_large. The first HTML kept is never replaced; a state without HTML may be
-- replaced by HTML later. p_text fills the words only when none were kept.
CREATE FUNCTION public.crm_email_html_keep(p_id uuid, p_html text, p_state text DEFAULT NULL, p_attachments jsonb DEFAULT NULL,
                                           p_text text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_html text := NULLIF(p_html, '');
  v_state text;
  v_att jsonb := public.email_4847_attachments(p_attachments);
  b public.crm_email_bodies;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.crm_email_log e WHERE e.id = p_id) THEN
    RAISE EXCEPTION 'not_found: That email is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  IF v_html IS NOT NULL AND octet_length(v_html) > 524288 THEN v_html := NULL; v_state := 'too_large';
  ELSIF v_html IS NOT NULL THEN v_state := 'kept';
  ELSIF p_state IN ('text_only', 'too_large', 'gone') THEN v_state := p_state;
  ELSE RAISE EXCEPTION 'invalid: Say why there is no HTML (text_only, too_large or gone).' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.crm_email_bodies AS x (email_id, body_text, has_attachments, attachment_names, body_html, html_state, html_at, attachments)
  VALUES (p_id, left(NULLIF(p_text, ''), 100000), COALESCE(jsonb_array_length(v_att), 0) > 0,
          (SELECT NULLIF(array_agg(a->>'name'), ARRAY[]::text[]) FROM jsonb_array_elements(COALESCE(v_att, '[]'::jsonb)) a),
          v_html, v_state, now(), v_att)
  ON CONFLICT (email_id) DO UPDATE SET
    body_html = COALESCE(x.body_html, EXCLUDED.body_html),
    html_state = CASE WHEN x.html_state = 'kept' THEN 'kept' ELSE EXCLUDED.html_state END,
    html_at = CASE WHEN x.html_state = 'kept' THEN x.html_at ELSE now() END,
    attachments = COALESCE(x.attachments, EXCLUDED.attachments),
    has_attachments = x.has_attachments OR EXCLUDED.has_attachments,
    attachment_names = COALESCE(x.attachment_names, EXCLUDED.attachment_names),
    body_text = CASE WHEN COALESCE(x.body_text, '') = '' THEN EXCLUDED.body_text ELSE x.body_text END
  RETURNING * INTO b;
  RETURN jsonb_build_object('state', b.html_state, 'kept', b.body_html IS NOT NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_email_html_keep(uuid, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_email_html_keep(uuid, text, text, jsonb, text) TO service_role;

-- As the caller: where an email on a card lives in Gmail, so its HTML can be fetched (and kept) on demand.
CREATE FUNCTION public.crm_card_email_html_source(p_email uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; e public.crm_email_log; b public.crm_email_bodies;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT x.* INTO e FROM public.crm_email_log x JOIN public.crm_records r ON r.id = x.record_id AND r.deleted_at IS NULL
   WHERE x.id = p_email;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That email is no longer on a card.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO b FROM public.crm_email_bodies y WHERE y.email_id = e.id;
  RETURN jsonb_strip_nulls(jsonb_build_object('id', e.id, 'mailbox', e.mailbox, 'gmail_id', e.gmail_id,
    'state', b.html_state, 'has_html', b.body_html IS NOT NULL,
    'fetchable', b.body_html IS NULL AND COALESCE(b.html_state, '') NOT IN ('gone', 'too_large', 'text_only')
                 AND e.gmail_id IS NOT NULL AND e.mailbox IS NOT NULL));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_card_email_html_source(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_card_email_html_source(uuid) TO authenticated, service_role;

-- Copied from 20290114144847_issue_4847_m8_email_sync.sql; #4847 M39: the HTML (as cleaned by gmail-sync), its state
-- and the attachments with their sizes are kept too.
-- E5: one Gmail message. p_msg: {gmail_id, thread_id, message_id, from, to[], cc[], subject, sent_at, body, attachment_names[],
--   html, html_state, attachments[{name, size}], from_name}
-- Returns how many cards it was logged on. Unmatched or internal-only mail is not stored.
CREATE OR REPLACE FUNCTION public.gmail_ingest_message(p_mailbox text, p_msg jsonb) RETURNS jsonb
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
  v_html text := NULLIF(p_msg->>'html', '');                                                         -- #4847 M39
  v_html_state text;                                                                                 -- #4847 M39
  v_att jsonb := public.email_4847_attachments(p_msg->'attachments');                                -- #4847 M39
  v_from_name text := left(NULLIF(btrim(regexp_replace(COALESCE(p_msg->>'from_name', ''), '[[:cntrl:]"<>]', '', 'g')), ''), 200); -- #4847 M39
BEGIN
  IF NULLIF(p_msg->>'gmail_id', '') IS NULL OR v_from = '' THEN RAISE EXCEPTION 'invalid_message' USING ERRCODE = '22023'; END IF;
  v_dir := CASE WHEN public.gmail_4847_is_internal(v_from) OR v_from = v_mailbox THEN 'outbound' ELSE 'inbound' END;
  v_body := left(p_msg->>'body', 100000);
  -- #4847 M39: over 512 KB the HTML is not kept (shown as text); no HTML part: text_only.
  IF v_html IS NOT NULL AND octet_length(v_html) > 524288 THEN v_html := NULL; v_html_state := 'too_large';
  ELSIF v_html IS NOT NULL THEN v_html_state := 'kept';
  ELSIF p_msg->>'html_state' IN ('too_large', 'text_only') THEN v_html_state := p_msg->>'html_state';
  END IF;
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
      INSERT INTO public.crm_email_bodies (email_id, body_text, has_attachments, attachment_names, body_html, html_state, html_at, attachments,
                                           from_name)
      VALUES (v_id, v_body, cardinality(v_names) > 0, NULLIF(v_names, ARRAY[]::text[]),
              v_html, v_html_state, CASE WHEN v_html_state IS NOT NULL THEN now() END, v_att, v_from_name); -- #4847 M39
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

-- Copied from 20290115174847_issue_4847_m38_email_threads_signatures.sql; #4847 M39: each message also carries its
-- HTML (kept, or an automation send's rendered HTML), the HTML state, attachments with sizes and html_fetch.
CREATE OR REPLACE FUNCTION public.crm_card_email_thread(p_email uuid) RETURNS jsonb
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
               'opened_at', e.opened_at,
               -- #4847 M39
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

COMMIT;
