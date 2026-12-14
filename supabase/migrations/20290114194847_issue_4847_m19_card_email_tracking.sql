-- #4847 M19 (P7, E6): email sent through Mingla is tracked on the card (S6.1c, S25).
--
--   crm_card_email_prepare(record, pipeline)   the caller (Hosts and Creators area) asks to email a card: its
--                                              address, its main owner (the sender, by name; the caller when
--                                              the card has none) and the card fields the renderer fills.
--                                              Refused: no email, Do not contact or Warm intro only, an
--                                              unsubscribe from everything, a bounce or a complaint.
--   crm_card_email_log(...)                    service role (admin-send-email card_send): after the provider
--                                              accepts it, the send is a crm_email_log row (source mingla_send,
--                                              sent_by_email) with its plain-text body. Its id is the tracking
--                                              id the links and the pixel carry.
--   forms_finish_send (copied from M6)         an automation email that reaches a card is logged on it too
--                                              (source mingla_send, automation_send_id).
--   forms_record_engagement (copied from #4452) forms-track's open and click update the send AND its log row
--                                              (one tracking base for both kinds of send).
--
-- MINGLA-INVARIANT: I-MINGLA-SEND-LOGGED-AND-TRACKED | issue #4847 | every email Mingla sends to a card is a
--   crm_email_log row with source mingla_send, and an open or a click on it updates that row (and the
--   automation send it came from). Test: issue_4847_card_email.implementor.pg17.test.sql.
--
-- Rollback: DROP FUNCTION crm_card_email_prepare(uuid, text), crm_card_email_log(uuid, uuid, text, text, text, text,
-- text, text, text); re-run forms_finish_send from 20290114084847_issue_4847_m6_automations.sql and
-- forms_record_engagement from 20280712024452_issue_4452_automations.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.crm_card_email_prepare(p_record uuid, p_pipeline text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; c public.crm_records; v_card jsonb; v_to text; v_owner text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL AND r.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF p_pipeline IS NOT NULL THEN PERFORM public.crm_4847_check_pipeline(p_pipeline); END IF;
  IF c.contact_rule = 'do_not_contact' THEN
    RAISE EXCEPTION 'do_not_contact: This card is marked Do not contact, so no email goes from Mingla.' USING ERRCODE = '22023';
  END IF;
  IF c.contact_rule = 'warm_intro_only' THEN
    RAISE EXCEPTION 'warm_intro_only: This card is marked Warm intro only. Ask the person who knows them.' USING ERRCODE = '22023';
  END IF;
  v_card := public.automation_4847_card(p_record, p_pipeline);
  v_to := lower(btrim(COALESCE(v_card->>'email', '')));
  IF v_to = '' THEN
    RAISE EXCEPTION 'no_email: This card has no email address. Add one under Contacts first.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.marketing_unsubscribes u WHERE lower(btrim(u.contact_email)) = v_to AND u.channel IN ('email','all') AND u.scope = 'global')
     OR EXISTS (SELECT 1 FROM public.channel_suppressions s WHERE lower(btrim(s.contact)) = v_to AND s.channel = 'email'
                 AND (s.scope = 'all' OR s.reason IN ('bounce','complaint'))) THEN
    RAISE EXCEPTION 'unsubscribed: This address asked not to get email, or it bounced. Reach them another way.' USING ERRCODE = '22023';
  END IF;
  -- The sender: the card's main owner; else any owner of that pipeline; else the person sending.
  v_owner := COALESCE(v_card->>'owner_email',
               (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = c.id
                  AND COALESCE(o.pipeline, c.pipeline) = COALESCE(p_pipeline, c.pipeline) ORDER BY o.added_at, o.owner_email LIMIT 1),
               v.actor_email);
  RETURN jsonb_build_object('to', v_to, 'sent_by', v.actor_email,
    'card', v_card || jsonb_build_object('owner_email', v_owner, 'owner_name', public.ops_name(v_owner)) - 'paused_until' - 'consent' - 'parked');
END;
$$;
REVOKE ALL ON FUNCTION public.crm_card_email_prepare(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_card_email_prepare(uuid, text) TO authenticated, service_role;

CREATE FUNCTION public.crm_card_email_log(p_id uuid, p_record uuid, p_pipeline text, p_to text, p_sent_by text, p_from text,
                                          p_subject text, p_body text, p_provider_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.crm_records; v_pipe text; v_stage text;
BEGIN
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: card' USING ERRCODE = 'P0002'; END IF;
  v_pipe := COALESCE(p_pipeline, c.pipeline);
  SELECT x.stage INTO v_stage FROM public.crm_record_pipelines x WHERE x.record_id = c.id AND x.pipeline = v_pipe;
  INSERT INTO public.crm_email_log (id, message_id, record_id, matched_address, direction, mailbox, from_address, subject, snippet,
                                    sent_at, stage_at, logged_by, logged_via, source, sent_by_email, to_addresses)
  VALUES (p_id, left(COALESCE(NULLIF(regexp_replace(COALESCE(p_provider_id, ''), '[^A-Za-z0-9_.:@<>+=-]', '', 'g'), ''), 'mingla:' || p_id), 200),
          c.id, lower(btrim(p_to)), 'outbound', lower(btrim(p_sent_by)), lower(btrim(p_from)), left(p_subject, 500),
          left(regexp_replace(COALESCE(p_body, ''), '\s+', ' ', 'g'), 300), clock_timestamp(), COALESCE(v_stage, c.stage),
          lower(btrim(p_sent_by)), 'mingla_send', 'mingla_send', lower(btrim(p_sent_by)), ARRAY[lower(btrim(p_to))])
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.crm_email_bodies (email_id, body_text) VALUES (p_id, left(COALESCE(p_body, ''), 100000)) ON CONFLICT (email_id) DO NOTHING;
  RETURN jsonb_build_object('email_id', p_id, 'record_id', c.id);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_card_email_log(uuid, uuid, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_card_email_log(uuid, uuid, text, text, text, text, text, text, text) TO service_role;

-- Copied from 20280712024452_issue_4452_automations.sql; #4847 M19: the log row of a Mingla send (its own id
-- for a card send, or the automation send it came from) takes the open and the click too.
CREATE OR REPLACE FUNCTION public.forms_record_engagement(p_send_id uuid, p_kind text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  UPDATE public.form_automation_sends
     SET opened_at = CASE WHEN p_kind IN ('open','click') THEN COALESCE(opened_at, now()) ELSE opened_at END,
         clicked_at = CASE WHEN p_kind = 'click' THEN COALESCE(clicked_at, now()) ELSE clicked_at END
   WHERE id = p_send_id AND status = 'sent';
  UPDATE public.crm_email_log                                                                       -- #4847 M19
     SET opened_at = CASE WHEN p_kind IN ('open','click') THEN COALESCE(opened_at, now()) ELSE opened_at END,
         clicked_at = CASE WHEN p_kind = 'click' THEN COALESCE(clicked_at, now()) ELSE clicked_at END
   WHERE source = 'mingla_send' AND (id = p_send_id OR automation_send_id = p_send_id);
$$;

-- Copied from 20290114084847_issue_4847_m6_automations.sql; #4847 M19: a sent automation email that reaches a
-- card (a card run, or a form submission with a card) is logged on that card, linked to its send.
CREATE OR REPLACE FUNCTION public.forms_finish_send(p_send_id uuid, p_status text, p_skip_reason text, p_error text, p_provider_id text,
                                                   p_html text DEFAULT NULL, p_subject text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_send public.form_automation_sends;
  v_run  public.form_automation_runs;                 -- #4847 M19
  v_card uuid;                                         -- #4847 M19
  v_to   text;                                         -- #4847 M19
  v_owner text;                                        -- #4847 M19
BEGIN
  SELECT * INTO v_send FROM public.form_automation_sends WHERE id = p_send_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'send_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_send.status <> 'sending' THEN RETURN jsonb_build_object('status', v_send.status, 'ignored', true); END IF;
  IF p_status = 'retry' AND v_send.attempts < 3 THEN
    -- 429, 5xx or network: back off 15 min, 1 h, 6 h.
    UPDATE public.form_automation_sends SET status = 'scheduled', lease_until = NULL, last_error = left(p_error, 300),
           due_at = now() + CASE v_send.attempts WHEN 1 THEN interval '15 minutes' WHEN 2 THEN interval '1 hour' ELSE interval '6 hours' END
     WHERE id = p_send_id;
    RETURN jsonb_build_object('status', 'scheduled');
  END IF;
  IF p_status = 'sent' THEN
    UPDATE public.form_automation_sends SET status = 'sent', sent_at = now(), lease_until = NULL,
           provider_message_id = left(p_provider_id, 200), last_error = NULL,
           rendered_html = p_html, rendered_subject = left(p_subject, 300)                -- #4847
     WHERE id = p_send_id;
    -- #4847 M19: on the card it reached (never a test, never a team alert).
    SELECT * INTO v_run FROM public.form_automation_runs WHERE id = v_send.run_id;
    v_card := COALESCE(v_run.record_id, (SELECT s.crm_record_id FROM public.form_submissions s WHERE s.id = v_run.submission_id));
    IF v_card IS NOT NULL AND v_run.test_recipient IS NULL AND v_send.email_kind <> 'team_alert' THEN
      v_to := COALESCE((SELECT lower(btrim(s.email)) FROM public.form_submissions s WHERE s.id = v_run.submission_id),
                       lower(btrim(public.automation_4847_card(v_card, v_run.pipeline)->>'email')));
      v_owner := COALESCE(public.automation_4847_card(v_card, v_run.pipeline)->>'owner_email', 'noreply@usemingla.com');
      IF COALESCE(v_to, '') <> '' THEN
        INSERT INTO public.crm_email_log (message_id, record_id, matched_address, direction, mailbox, from_address, subject, snippet,
                                          sent_at, stage_at, logged_by, logged_via, source, sent_by_email, automation_send_id, to_addresses)
        SELECT left(COALESCE(NULLIF(regexp_replace(COALESCE(p_provider_id, ''), '[^A-Za-z0-9_.:@<>+=-]', '', 'g'), ''), 'mingla:' || p_send_id), 200),
               v_card, v_to, 'outbound', lower(v_owner), 'noreply@usemingla.com', left(COALESCE(p_subject, ''), 500), NULL,
               clock_timestamp(), COALESCE((SELECT x.stage FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
                                              WHERE x.record_id = v_card AND x.pipeline = COALESCE(v_run.pipeline, c.pipeline)), 'unknown'),
               'automation@usemingla.com', 'mingla_send', 'mingla_send', NULL, p_send_id, ARRAY[v_to]
         WHERE NOT EXISTS (SELECT 1 FROM public.crm_email_log e WHERE e.automation_send_id = p_send_id);
      END IF;
    END IF;
  ELSE
    UPDATE public.form_automation_sends SET status = 'failed', lease_until = NULL, last_error = left(COALESCE(p_error, 'failed'), 300)
     WHERE id = p_send_id;
  END IF;
  UPDATE public.form_automation_runs SET passed_step_ids = passed_step_ids || v_send.step_id, cursor_step_id = v_send.step_id
   WHERE id = v_send.run_id AND NOT (v_send.step_id = ANY (passed_step_ids));
  PERFORM public.forms_plan_next(v_send.run_id);
  RETURN jsonb_build_object('status', CASE WHEN p_status = 'sent' THEN 'sent' ELSE 'failed' END);
END;
$function$;

COMMIT;
