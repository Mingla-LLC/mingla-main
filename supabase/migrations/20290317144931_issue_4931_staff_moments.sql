-- issue #4931 — moments Mingla staff do not hear about today, as pushes in the Host app.
--
-- Every moment has its own switch in push_moments and all of them start OFF. With a switch off and
-- no testers, each trigger below reads that one row and leaves.
--
-- HOW ONE MOMENT TRAVELS
--   something happens -> trigger -> staff_moment_tell_v1 -> one team_mentions row (the person's
--   Mentions tab in Host and Alerts in Admin) + one notification_outbox row -> the existing drain
--   and dispatcher (preferences, quiet hours, dedupe) -> push.
--   A tap opens mingla-business://team/mention/<id>, which installed Host versions already open.
--
-- RULES (staff_moment_tell_v1 is the only place that queues one)
--   * Only active Mingla staff with a confirmed email. Never a host or a revoked teammate.
--   * Never the person who did it, and never something from before the switch.
--   * Once per event and person.
--   * A failure to notify never fails the action itself: it is a warning in the log.
--
-- WHO IS TOLD when nobody owns the item: active Admin owners. Venue claims: every active Admin
-- owner and admin. A row in staff_moment_people names people for a job instead, e.g.
--   INSERT INTO staff_moment_people (job, email) VALUES ('creators', 'name@usemingla.com');
--
-- RE-CREATED: ops_due_digest (from 20280626014398, guarded below), one line added, so the morning
-- summary needs no new scheduled job.
--
-- Rollback: UPDATE push_moments SET enabled = false WHERE moment LIKE 'staff\_%'; Down path: drop
-- the staff_* triggers and functions, sms_* functions, sms_replies, staff_morning_summaries,
-- staff_group_chat_defaults, staff_moment_people; restore ops_due_digest from 20280626014398; delete the categories and
-- push_moments rows added here.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $precheck$
DECLARE v text;
BEGIN
  IF to_regclass('public.push_moments') IS NULL THEN
    RAISE EXCEPTION '#4931: the push sender (20290317104931) must be applied first';
  END IF;
  SELECT md5(pg_get_functiondef('public.ops_due_digest(timestamptz)'::regprocedure)) INTO v;
  IF v IS DISTINCT FROM 'b2eda03339b8f756284816d2d533c72d' THEN
    RAISE EXCEPTION '#4931: ops_due_digest changed since this was written (got %)', v;
  END IF;
END
$precheck$;

-- ── 1. Switches and kinds ───────────────────────────────────────────────
INSERT INTO public.push_moments (moment, about) VALUES
  ('staff_group_chat',      'Mingla team group chats push quietly from the start; a mute or the person''s own switch still wins'),
  ('staff_card_thread',     'A message in a Work card''s thread reaches the card''s owners and watchers'),
  ('staff_whatsapp',        'WhatsApp from a new number, or a chat given to you'),
  ('staff_text_replies',    'Replies to our texts are kept, shown in Admin messages and pushed'),
  ('staff_support',         'Support ticket given to you, overdue, or with a new internal note'),
  ('staff_creator_replies', 'A Creator or Local writes back to Mingla'),
  ('staff_content_tags',    'You are tagged on a content comment'),
  ('staff_desktop_alerts',  'Desktop alert and sound while Admin is open, for people who ask for it'),
  ('staff_venue_claims',    'A venue claim is waiting for review'),
  ('staff_reports',         'A person, message, post or comment is reported'),
  ('staff_applications',    'Someone applies to be a Creator or a Local'),
  ('staff_urgent_alerts',   'Customer dispute, stuck payout or failing service, beside the email'),
  ('staff_content_work',    'Content is given to you, or is ready to approve'),
  ('staff_new_hosts',       'New host sign-ups, one line in the morning summary'),
  ('staff_status_summary',  'Work card status changes wait for the morning summary instead of alerting one by one');

INSERT INTO public.notification_categories (key, section, is_transactional, urgency, default_channels) VALUES
  ('admin.card_message',        'team',    true, 'low',    ARRAY['inapp','push']),
  ('admin.whatsapp_message',    'team',    true, 'normal', ARRAY['inapp','push']),
  ('admin.text_reply',          'team',    true, 'normal', ARRAY['inapp','push']),
  ('admin.ticket_given',        'support', true, 'normal', ARRAY['inapp','push']),
  ('admin.ticket_late',         'support', true, 'high',   ARRAY['inapp','push']),
  ('admin.ticket_note',         'support', true, 'normal', ARRAY['inapp','push']),
  ('admin.creator_reply',       'team',    true, 'normal', ARRAY['inapp','push']),
  ('admin.content_tag',         'team',    true, 'normal', ARRAY['inapp','push']),
  ('admin.venue_claim',         'team',    true, 'normal', ARRAY['inapp','push']),
  ('admin.report',              'team',    true, 'high',   ARRAY['inapp','push']),
  ('admin.application',         'team',    true, 'normal', ARRAY['inapp','push']),
  ('admin.dispute',             'team',    true, 'high',   ARRAY['inapp','push']),
  ('admin.payout_stuck',        'team',    true, 'high',   ARRAY['inapp','push']),
  ('admin.service_down',        'team',    true, 'high',   ARRAY['inapp','push']),
  ('admin.content_given',       'team',    true, 'low',    ARRAY['inapp','push']),
  ('admin.content_ready',       'team',    true, 'normal', ARRAY['inapp','push']),
  ('admin.morning_summary',     'team',    true, 'low',    ARRAY['inapp','push']);

-- ── 2. Tables ───────────────────────────────────────────────────────────
-- Texts people send back to our number (STOP and HELP are handled elsewhere and never stored here).
CREATE TABLE public.sms_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_sid text NOT NULL UNIQUE CHECK (char_length(provider_sid) BETWEEN 1 AND 64),
  from_e164 text NOT NULL CHECK (from_e164 ~ '^\+[0-9]{6,16}$'),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1600),
  record_id uuid,                            -- the Work board card this number belongs to, when there is one
  received_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX sms_replies_by_number ON public.sms_replies (from_e164, received_at DESC);
CREATE INDEX sms_replies_by_record ON public.sms_replies (record_id) WHERE record_id IS NOT NULL;

-- One row per summary sent, so a day is never told twice and the next one starts where it ended.
CREATE TABLE public.staff_morning_summaries (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day date NOT NULL,
  up_to timestamptz NOT NULL,
  PRIMARY KEY (user_id, day)
);

-- Named people for a job. Empty: Admin owners (claims: owners and admins).
CREATE TABLE public.staff_moment_people (
  job text NOT NULL CHECK (job IN ('claims','reports','creators','locals','money','content','whatsapp','texts')),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND email LIKE '%_@_%'),
  PRIMARY KEY (job, email)
);

-- Who already got the group chat default, so switching it off yourself is final.
CREATE TABLE public.staff_group_chat_defaults (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  made_at timestamptz                       -- null: they had their own choice already
);

DO $tables$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sms_replies','staff_morning_summaries','staff_group_chat_defaults','staff_moment_people'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END
$tables$;

-- ── 3. Who, and the one way to tell them ────────────────────────────────
CREATE FUNCTION public.staff_moment_user_v1(p_email text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
  SELECT u.id FROM auth.users u
   WHERE lower(btrim(u.email)) = lower(btrim(p_email)) AND btrim(COALESCE(p_email, '')) <> ''
     AND public.team_chat_staff(u.id)
   ORDER BY u.created_at LIMIT 1
$f$;

CREATE FUNCTION public.staff_moment_people_v1(p_role text) RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_ids uuid[];
BEGIN
  SELECT array_agg(DISTINCT x.id) INTO v_ids
    FROM (SELECT public.staff_moment_user_v1(n.email) AS id FROM public.staff_moment_people n WHERE n.job = p_role) x WHERE x.id IS NOT NULL;
  IF v_ids IS NULL THEN
    SELECT array_agg(DISTINCT x.id) INTO v_ids
      FROM (SELECT public.staff_moment_user_v1(a.email) AS id FROM public.admin_users a
             WHERE a.status = 'active' AND (a.role = 'owner' OR (p_role = 'claims' AND a.role = 'admin'))) x WHERE x.id IS NOT NULL;
  END IF;
  RETURN QUERY SELECT unnest(COALESCE(v_ids, ARRAY[]::uuid[]));
END
$f$;

-- The people looking after a host, creator or local card, else p_role's people.
CREATE FUNCTION public.staff_moment_card_people_v1(p_record uuid, p_role text) RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_ids uuid[];
BEGIN
  SELECT array_agg(DISTINCT x.id) INTO v_ids
    FROM (SELECT public.staff_moment_user_v1(o.owner_email) AS id FROM public.crm_record_owners o WHERE o.record_id = p_record) x WHERE x.id IS NOT NULL;
  IF v_ids IS NULL THEN RETURN QUERY SELECT public.staff_moment_people_v1(p_role);
  ELSE RETURN QUERY SELECT unnest(v_ids); END IF;
END
$f$;

-- p_key names the event: the same event is told once per person. p_ids: ids for the app, camelCase.
-- p_mention: the notice this person already has (tagged, WhatsApp), so they never get two.
CREATE FUNCTION public.staff_moment_tell_v1(
  p_moment text, p_kind text, p_user uuid, p_actor uuid, p_happened_at timestamptz, p_key text,
  p_title text, p_body text, p_admin_link text, p_ids jsonb DEFAULT '{}',
  p_mention uuid DEFAULT NULL, p_card_event uuid DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_mention uuid := p_mention; v_title text; v_body text;
BEGIN
  IF p_user IS NULL OR p_user = p_actor OR p_user = auth.uid() THEN RETURN false; END IF;
  IF NOT public.push_moment_on_v1(p_moment, p_user, p_happened_at) THEN RETURN false; END IF;
  IF NOT public.team_chat_staff(p_user) THEN RETURN false; END IF;
  v_title := left(COALESCE(public.ops_one_line(p_title), 'Mingla'), 120);
  v_body := left(COALESCE(public.ops_one_line(p_body), 'Open Mingla Host to see it.'), 180);
  IF v_mention IS NULL THEN
    INSERT INTO public.team_mentions (source_kind, source_id, actor_user_id, target_user_id, body_excerpt, deep_link, event_kind, push)
    VALUES (CASE WHEN p_card_event IS NULL THEN 'ops_activity' ELSE 'work_card' END,
            COALESCE(p_card_event, md5(p_kind || ':' || p_key)::uuid), p_actor, p_user,
            left(v_title || ': ' || v_body, 280), p_admin_link, CASE WHEN p_card_event IS NULL THEN 'alert' ELSE 'edit' END, true)
    ON CONFLICT (source_kind, source_id, target_user_id) DO NOTHING
    RETURNING id INTO v_mention;
    IF v_mention IS NULL THEN RETURN false; END IF;
  END IF;
  INSERT INTO public.notification_outbox (category_key, user_id, country_code, payload, idempotency_key, status)
  VALUES (p_kind, p_user, NULL,
    COALESCE(p_ids, '{}') || jsonb_build_object('title', v_title, 'body', v_body, 'mention_id', v_mention,
      'deep_link', 'mingla-business://team/mention/' || v_mention::text),
    p_kind || ':' || v_mention::text, 'pending')
  ON CONFLICT (idempotency_key) DO NOTHING;
  RETURN FOUND;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '#4931 % was not told: % %', p_kind, SQLSTATE, SQLERRM;
  RETURN false;
END
$f$;

-- ── 4. Team group chat: a quiet push from the start ─────────────────────
-- team_chat_enqueue already pushes a group message to whoever has the switch on, and already honours
-- a mute. So the moment only turns that switch on, once per person.
CREATE FUNCTION public.staff_group_chat_sync_v1(p_user uuid DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE r record; v_made timestamptz; v_n integer := 0;
BEGIN
  IF public.push_moment_live_v1('staff_group_chat') THEN
    FOR r IN SELECT DISTINCT m.user_id FROM public.team_thread_members m
              JOIN public.team_threads t ON t.id = m.thread_id AND t.kind <> 'dm'
             WHERE m.left_at IS NULL AND (p_user IS NULL OR m.user_id = p_user)
               AND NOT EXISTS (SELECT 1 FROM public.staff_group_chat_defaults d WHERE d.user_id = m.user_id) LOOP
      CONTINUE WHEN NOT public.push_moment_on_v1('staff_group_chat', r.user_id) OR NOT public.team_chat_staff(r.user_id);
      v_made := NULL;
      INSERT INTO public.notification_channel_prefs (user_id, category_key, channel, enabled)
      VALUES (r.user_id, 'business.team_group_message', 'push', true)
      ON CONFLICT DO NOTHING RETURNING updated_at INTO v_made;
      INSERT INTO public.staff_group_chat_defaults (user_id, made_at) VALUES (r.user_id, v_made);
      v_n := v_n + 1;
    END LOOP;
  END IF;
  -- Switched off again: take back only what we set and the person never touched.
  FOR r IN SELECT d.user_id, d.made_at FROM public.staff_group_chat_defaults d
            WHERE NOT public.push_moment_on_v1('staff_group_chat', d.user_id) LOOP
    DELETE FROM public.notification_channel_prefs p
     WHERE p.user_id = r.user_id AND p.category_key = 'business.team_group_message' AND p.channel = 'push'
       AND p.enabled AND p.updated_at = r.made_at;
    IF FOUND OR r.made_at IS NULL THEN DELETE FROM public.staff_group_chat_defaults d WHERE d.user_id = r.user_id; END IF;
  END LOOP;
  RETURN v_n;
END
$f$;

CREATE FUNCTION public.staff_group_chat_trigger_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
BEGIN
  BEGIN
    IF TG_TABLE_NAME = 'team_thread_members' THEN
      IF public.push_moment_live_v1('staff_group_chat') THEN PERFORM public.staff_group_chat_sync_v1(NEW.user_id); END IF;
    ELSE
      PERFORM public.staff_group_chat_sync_v1();
    END IF;
  EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 group chat default: % %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END
$f$;
CREATE TRIGGER staff_group_chat_switch AFTER UPDATE OF enabled ON public.push_moments
  FOR EACH ROW WHEN (NEW.moment = 'staff_group_chat' AND NEW.enabled IS DISTINCT FROM OLD.enabled) EXECUTE FUNCTION public.staff_group_chat_trigger_v1();
CREATE TRIGGER staff_group_chat_testers AFTER INSERT OR DELETE ON public.push_moment_testers
  FOR EACH STATEMENT EXECUTE FUNCTION public.staff_group_chat_trigger_v1();
CREATE TRIGGER staff_group_chat_joined AFTER INSERT OR UPDATE OF left_at ON public.team_thread_members
  FOR EACH ROW WHEN (NEW.left_at IS NULL) EXECUTE FUNCTION public.staff_group_chat_trigger_v1();

-- ── 5. Work card thread ─────────────────────────────────────────────────
-- Runs at commit, after ops_message_post told whoever was tagged or answered: their notice is the
-- same (work_card, event, person) row, so they are never told twice.
CREATE FUNCTION public.staff_card_message_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_title text; v_actor uuid; v_link text; r record;
BEGIN
  IF NOT public.push_moment_live_v1('staff_card_thread') OR NEW.event_id IS NULL THEN RETURN NULL; END IF;
  SELECT c.title INTO v_title FROM public.ops_work_cards c WHERE c.id = NEW.card_id AND c.archived_at IS NULL;
  IF v_title IS NULL THEN RETURN NULL; END IF;
  v_actor := public.staff_moment_user_v1(NEW.author_email);
  v_link := 'https://admin.usemingla.com/#/work-board?card=' || NEW.card_id::text || '&side=thread:' || NEW.card_id::text;
  FOR r IN SELECT DISTINCT public.staff_moment_user_v1(p.email) AS id FROM public.ops_work_people p
            WHERE p.card_id = NEW.card_id AND p.role IN ('owner','watcher') AND lower(btrim(p.email)) <> NEW.author_email LOOP
    PERFORM public.staff_moment_tell_v1('staff_card_thread', 'admin.card_message', r.id, v_actor, NEW.created_at, NEW.id::text,
      public.ops_name(NEW.author_email) || ' on ' || v_title, COALESCE(NULLIF(btrim(NEW.body_md), ''), 'Sent a file'),
      v_link, jsonb_build_object('cardId', NEW.card_id), NULL, NEW.event_id);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 card message: % %', SQLSTATE, SQLERRM; RETURN NULL;
END
$f$;
CREATE CONSTRAINT TRIGGER staff_card_message AFTER INSERT ON public.ops_work_messages DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.via IS DISTINCT FROM 'system') EXECUTE FUNCTION public.staff_card_message_v1();

-- ── 6. A push beside an email staff already get ─────────────────────────
-- WhatsApp (new number, chat given to you), a content comment tag, a support ticket given or late.
-- Today's email row is untouched; this adds the phone.
CREATE FUNCTION public.staff_beside_email_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_moment text; v_source text := NEW.payload->>'source_kind'; v_link text := NEW.payload->>'deep_link';
        v_mention uuid; v_actor uuid; t public.whatsapp_threads; v_ticket text := COALESCE(NEW.payload->>'ticket_id', NEW.payload->>'item_id');
BEGIN
  v_moment := CASE WHEN NEW.category_key IN ('admin.support_assigned','admin.support_overdue') THEN 'staff_support'
                   WHEN v_source = 'content_calendar_comment' THEN 'staff_content_tags'
                   WHEN v_source = 'crm_record' AND v_link LIKE '%#/messages?tab=whatsapp&wa=%' THEN 'staff_whatsapp' END;
  IF v_moment IS NULL OR NEW.user_id IS NULL OR NOT public.push_moment_live_v1(v_moment) THEN RETURN NULL; END IF;
  IF v_moment = 'staff_support' THEN
    PERFORM public.staff_moment_tell_v1(v_moment,
      CASE NEW.category_key WHEN 'admin.support_assigned' THEN 'admin.ticket_given' ELSE 'admin.ticket_late' END,
      NEW.user_id, NULL, NEW.created_at, NEW.idempotency_key,
      CASE NEW.category_key WHEN 'admin.support_assigned' THEN 'Support request for you' ELSE 'Support request is overdue' END,
      NEW.payload->>'subject', v_link, jsonb_strip_nulls(jsonb_build_object('ticketId', v_ticket)));
    RETURN NULL;
  END IF;
  v_mention := (NEW.payload->>'mention_id')::uuid;
  SELECT m.actor_user_id INTO v_actor FROM public.team_mentions m WHERE m.id = v_mention AND m.target_user_id = NEW.user_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_moment = 'staff_whatsapp' THEN
    SELECT * INTO t FROM public.whatsapp_threads x WHERE x.id = split_part(v_link, 'wa=', 2)::uuid;
    -- Every Admin gets the email; the phone rings only for whoever owns the chat, else Admin owners.
    IF public.staff_moment_user_v1(t.assignee_email) IS NOT NULL THEN
      IF NEW.user_id <> public.staff_moment_user_v1(t.assignee_email) THEN RETURN NULL; END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.staff_moment_card_people_v1(t.record_id, 'whatsapp') p(id) WHERE p.id = NEW.user_id) THEN
      RETURN NULL;
    END IF;
  END IF;
  PERFORM public.staff_moment_tell_v1(v_moment, CASE v_moment WHEN 'staff_whatsapp' THEN 'admin.whatsapp_message' ELSE 'admin.content_tag' END,
    NEW.user_id, v_actor, NEW.created_at, NEW.idempotency_key, NEW.payload->>'title', NEW.payload->>'body', v_link,
    CASE v_moment WHEN 'staff_whatsapp' THEN jsonb_build_object('conversationId', t.id) ELSE '{}'::jsonb END, v_mention);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 beside email: % %', SQLSTATE, SQLERRM; RETURN NULL;
END
$f$;
CREATE TRIGGER staff_beside_email AFTER INSERT ON public.notification_outbox
  FOR EACH ROW WHEN (NEW.category_key IN ('admin.team_mention','admin.support_assigned','admin.support_overdue')) EXECUTE FUNCTION public.staff_beside_email_v1();

-- ── 7. Support: a customer's ticket given to you, and an internal note ──
-- At commit: a hand-off already sends the new owner its own push (business.support_ticket_reply), and wins.
CREATE FUNCTION public.staff_ticket_given_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
BEGIN
  IF NOT public.push_moment_live_v1('staff_support') THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.support_audit_log a WHERE a.ticket_id = NEW.id AND a.created_at >= now()
              AND a.metadata->>'handed_off' = 'true' AND a.metadata->>'to' = NEW.assigned_staff_id::text) THEN RETURN NULL; END IF;
  PERFORM public.staff_moment_tell_v1('staff_support', 'admin.ticket_given', NEW.assigned_staff_id, NULL, now(),
    NEW.id::text || ':' || NEW.assigned_staff_id::text || ':' || extract(epoch FROM now())::text, 'Support request for you', NEW.subject,
    public.issue_3988_admin_link('support_ticket', NEW.id), jsonb_build_object('ticketId', NEW.id));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 ticket given: % %', SQLSTATE, SQLERRM; RETURN NULL;
END
$f$;
CREATE CONSTRAINT TRIGGER staff_ticket_given AFTER UPDATE OF assigned_staff_id ON public.support_tickets DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.assigned_staff_id IS NOT NULL AND NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id AND NEW.visibility <> 'internal')
  EXECUTE FUNCTION public.staff_ticket_given_v1();

-- Messages: an internal note on a ticket, or a Creator or Local writing to Mingla.
CREATE FUNCTION public.staff_ticket_note_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE st public.support_tickets;
BEGIN
  IF NOT public.push_moment_live_v1('staff_support') THEN RETURN NULL; END IF;
  SELECT * INTO st FROM public.support_tickets x WHERE x.conversation_id = NEW.conversation_id AND x.assigned_staff_id IS NOT NULL
   ORDER BY x.created_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- The line a hand-off writes is not a note: its new owner has the hand-off's own push.
  IF EXISTS (SELECT 1 FROM public.support_audit_log a WHERE a.ticket_id = st.id AND a.created_at >= now()
              AND a.metadata->>'handed_off' = 'true' AND a.metadata->>'from' = NEW.sender_id::text) THEN RETURN NULL; END IF;
  PERFORM public.staff_moment_tell_v1('staff_support', 'admin.ticket_note', st.assigned_staff_id, NEW.sender_id, now(), NEW.id::text,
    COALESCE(NULLIF(btrim(NEW.sender_display_name_snapshot), ''), 'A teammate') || ' left a note', st.subject,
    public.issue_3988_admin_link('support_ticket', st.id), jsonb_build_object('ticketId', st.id));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 ticket note: % %', SQLSTATE, SQLERRM; RETURN NULL;
END
$f$;
CREATE CONSTRAINT TRIGGER staff_ticket_note AFTER INSERT ON public.messages DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.is_internal AND NEW.sender_id IS NOT NULL AND NEW.message_type::text <> 'system') EXECUTE FUNCTION public.staff_ticket_note_v1();

-- ── 8. A Creator or Local writes back ───────────────────────────────────
CREATE FUNCTION public.staff_creator_reply_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_kind text; v_record uuid; v_who text; r record;
BEGIN
  IF NOT public.push_moment_live_v1('staff_creator_replies') THEN RETURN NULL; END IF;
  SELECT c.program_kind INTO v_kind FROM public.conversations c
   WHERE c.id = NEW.conversation_id AND c.program_kind IS NOT NULL AND c.program_target_user_id = NEW.sender_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT k.record_id INTO v_record FROM public.creator_program_cards k WHERE k.creator_account_id = NEW.sender_id;
  SELECT COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.username), '')) INTO v_who FROM public.profiles p WHERE p.id = NEW.sender_id;
  FOR r IN SELECT DISTINCT x.id FROM public.staff_moment_card_people_v1(v_record, CASE v_kind WHEN 'local' THEN 'locals' ELSE 'creators' END) x(id) LOOP
    PERFORM public.staff_moment_tell_v1('staff_creator_replies', 'admin.creator_reply', r.id, NEW.sender_id, now(), NEW.id::text,
      COALESCE(v_who, 'Someone') || CASE v_kind WHEN 'local' THEN ' (Mingla Local)' ELSE ' (Creator)' END,
      CASE WHEN NEW.view_once OR NEW.message_type::text NOT IN ('text') THEN 'Sent something other than text' ELSE NEW.content END,
      CASE WHEN v_record IS NOT NULL THEN 'https://admin.usemingla.com/#/creators?card=' || v_record::text
           WHEN v_kind = 'local' THEN 'https://admin.usemingla.com/#/program-locals' ELSE 'https://admin.usemingla.com/#/program-creators' END,
      jsonb_build_object('conversationId', NEW.conversation_id, 'creatorId', NEW.sender_id));
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 creator reply: % %', SQLSTATE, SQLERRM; RETURN NULL;
END
$f$;
CREATE TRIGGER staff_creator_reply AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.sender_id IS NOT NULL AND NOT NEW.is_internal AND NEW.deleted_at IS NULL AND NEW.message_type::text <> 'system') EXECUTE FUNCTION public.staff_creator_reply_v1();

-- ── 9. Waiting for Mingla: claims, reports, applications ────────────────
CREATE FUNCTION public.staff_waiting_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_row jsonb := to_jsonb(NEW); v_moment text; v_kind text; v_role text; v_key text; v_title text; v_body text; v_link text; v_ids jsonb := '{}'; r record;
        v_base text := 'https://admin.usemingla.com/#/'; v_actor uuid := auth.uid(); v_who uuid;
BEGIN
  v_moment := CASE TG_TABLE_NAME WHEN 'venue_listings' THEN 'staff_venue_claims'
                WHEN 'user_reports' THEN 'staff_reports' WHEN 'community_content_reports' THEN 'staff_reports' ELSE 'staff_applications' END;
  IF NOT public.push_moment_live_v1(v_moment) THEN RETURN NULL; END IF;
  CASE TG_TABLE_NAME
    WHEN 'venue_listings' THEN
      v_kind := 'admin.venue_claim'; v_role := 'claims'; v_title := 'Venue claim to review';
      v_body := concat_ws(', ', v_row->>'name', NULLIF(btrim(v_row->>'city'), '')); v_link := v_base || 'claims'; v_ids := jsonb_build_object('venueId', v_row->>'id');
      v_key := (v_row->>'id') || ':' || extract(epoch FROM now())::text;
    WHEN 'user_reports' THEN
      v_kind := 'admin.report'; v_role := 'reports'; v_actor := (v_row->>'reporter_id')::uuid; v_who := (v_row->>'reported_user_id')::uuid;
      v_title := CASE WHEN v_row->>'message_id' IS NULL THEN 'Someone was reported' ELSE 'A message was reported' END;
      v_body := 'Reason: ' || replace(v_row->>'reason', '_', ' ');
      v_link := v_base || 'people?view=record&userId=' || v_who::text; v_key := v_row->>'id';
    WHEN 'community_content_reports' THEN
      v_kind := 'admin.report'; v_role := 'reports'; v_actor := (v_row->>'reporter_user_id')::uuid;
      v_title := CASE v_row->>'target_type' WHEN 'post' THEN 'A community post was reported' ELSE 'A community comment was reported' END;
      v_body := 'Reason: ' || (v_row->>'reason'); v_link := v_base || 'community'; v_key := v_row->>'id';
    WHEN 'creator_profiles' THEN
      v_kind := 'admin.application'; v_role := 'creators'; v_who := (v_row->>'creator_account_id')::uuid; v_title := 'New Creator application';
      v_body := v_row->>'display_name'; v_link := v_base || 'program-creators'; v_ids := jsonb_build_object('creatorId', v_who);
      v_key := v_who::text || ':' || extract(epoch FROM now())::text;
    ELSE
      v_kind := 'admin.application'; v_role := 'locals'; v_who := (v_row->>'user_id')::uuid; v_title := 'New Mingla Local application';
      SELECT COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.username), '')) INTO v_body FROM public.profiles p WHERE p.id = v_who;
      v_body := COALESCE(v_body, 'Open Admin to read it.'); v_link := v_base || 'program-locals'; v_key := v_row->>'id';
  END CASE;
  -- A staff member who is the person reported, or the applicant, is never the one told about it.
  FOR r IN SELECT DISTINCT x.id FROM public.staff_moment_people_v1(v_role) x(id) WHERE x.id IS DISTINCT FROM v_who LOOP
    PERFORM public.staff_moment_tell_v1(v_moment, v_kind, r.id, v_actor, now(), v_key, v_title, v_body, v_link, v_ids);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 waiting for Mingla (%): % %', TG_TABLE_NAME, SQLSTATE, SQLERRM; RETURN NULL;
END
$f$;
CREATE TRIGGER staff_venue_claim_new AFTER INSERT ON public.venue_listings
  FOR EACH ROW WHEN (NEW.claim_status = 'pending_review') EXECUTE FUNCTION public.staff_waiting_v1();
CREATE TRIGGER staff_venue_claim_again AFTER UPDATE OF claim_status ON public.venue_listings
  FOR EACH ROW WHEN (NEW.claim_status = 'pending_review' AND OLD.claim_status IS DISTINCT FROM NEW.claim_status) EXECUTE FUNCTION public.staff_waiting_v1();
CREATE TRIGGER staff_user_report AFTER INSERT ON public.user_reports FOR EACH ROW EXECUTE FUNCTION public.staff_waiting_v1();
CREATE TRIGGER staff_content_report AFTER INSERT ON public.community_content_reports FOR EACH ROW EXECUTE FUNCTION public.staff_waiting_v1();
CREATE TRIGGER staff_creator_application_new AFTER INSERT ON public.creator_profiles
  FOR EACH ROW WHEN (NEW.verification = 'review') EXECUTE FUNCTION public.staff_waiting_v1();
CREATE TRIGGER staff_creator_application AFTER UPDATE OF verification ON public.creator_profiles
  FOR EACH ROW WHEN (NEW.verification = 'review' AND OLD.verification IS DISTINCT FROM NEW.verification) EXECUTE FUNCTION public.staff_waiting_v1();
CREATE TRIGGER staff_local_application AFTER INSERT ON public.local_applications
  FOR EACH ROW WHEN (NEW.status = 'submitted') EXECUTE FUNCTION public.staff_waiting_v1();

-- ── 10. Money and services: beside the email ────────────────────────────
CREATE FUNCTION public.staff_urgent_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_row jsonb := to_jsonb(NEW); v_kind text; v_title text; v_body text; v_link text := 'https://admin.usemingla.com/#/business-payments';
        v_key text := v_row->>'id'; v_ids jsonb := '{}'; v_brand text; v_due timestamptz; r record;
BEGIN
  IF NOT public.push_moment_live_v1('staff_urgent_alerts') THEN RETURN NULL; END IF;
  SELECT b.name INTO v_brand FROM public.brands b WHERE b.id = (v_row->>'brand_id')::uuid;
  CASE TG_TABLE_NAME
    WHEN 'stripe_disputes', 'paystack_disputes' THEN
      IF v_row->'raw_event'->>'livemode' = 'false' THEN RETURN NULL; END IF;
      v_kind := 'admin.dispute'; v_ids := jsonb_build_object('disputeId', NEW.id);
      v_due := COALESCE(v_row->>'evidence_due_by', v_row->>'response_due_by')::timestamptz;
      v_title := 'Customer dispute: ' || public.issue_4430_money_words(COALESCE(v_row->>'amount', v_row->>'amount_cents')::bigint, v_row->>'currency');
      v_body := concat_ws('. ', v_brand, 'Answer by ' || to_char(v_due AT TIME ZONE 'UTC', 'FMDD Mon'));
      v_body := COALESCE(NULLIF(v_body, ''), 'Open Admin to answer it.');
    WHEN 'payout_release_alert_outbox' THEN
      v_kind := 'admin.payout_stuck'; v_ids := jsonb_strip_nulls(jsonb_build_object('payoutId', v_row->>'release_id'));
      v_title := CASE v_row->>'alert_kind'
        WHEN 'paystack_float_shortfall' THEN 'Paystack balance is too low for payouts'
        WHEN 'paystack_balance_blocked' THEN 'A payout is blocked by the Paystack balance'
        WHEN 'paystack_otp_blocked' THEN 'A payout is waiting for a code'
        WHEN 'waiting_for_bank' THEN 'A payout is waiting for the bank'
        WHEN 'stripe_attempt_cap' THEN 'A payout keeps failing' WHEN 'paystack_attempt_cap' THEN 'A payout keeps failing'
        ELSE 'A payout needs a look' END;
      v_body := COALESCE(v_brand, 'Open Admin to see it.');
      v_key := v_key || ':' || COALESCE(v_row->>'alert_revision', '1');
    ELSE
      v_kind := 'admin.service_down'; v_link := 'https://admin.usemingla.com/#/platform-health';
      SELECT s.display_name INTO v_title FROM public.api_health_services s WHERE s.service_key = v_row->>'service_key';
      v_title := COALESCE(v_title, v_row->>'service_key') || ' is failing'; v_body := 'Platform health has the details.';
      v_key := (v_row->>'service_key') || ':' || (v_row->>'last_alert_at');
  END CASE;
  FOR r IN SELECT DISTINCT x.id FROM public.staff_moment_people_v1('money') x(id) LOOP
    PERFORM public.staff_moment_tell_v1('staff_urgent_alerts', v_kind, r.id, NULL, now(), v_key, v_title, v_body, v_link, v_ids);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 urgent alert (%): % %', TG_TABLE_NAME, SQLSTATE, SQLERRM; RETURN NULL;
END
$f$;
CREATE TRIGGER staff_stripe_dispute AFTER INSERT ON public.stripe_disputes FOR EACH ROW EXECUTE FUNCTION public.staff_urgent_v1();
CREATE TRIGGER staff_paystack_dispute AFTER INSERT ON public.paystack_disputes FOR EACH ROW EXECUTE FUNCTION public.staff_urgent_v1();
CREATE TRIGGER staff_payout_stuck AFTER INSERT ON public.payout_release_alert_outbox FOR EACH ROW EXECUTE FUNCTION public.staff_urgent_v1();
-- A refreshed alert is emailed again, so it is pushed again.
CREATE TRIGGER staff_payout_stuck_again AFTER UPDATE OF alert_revision ON public.payout_release_alert_outbox
  FOR EACH ROW WHEN (NEW.alert_revision > COALESCE(OLD.alert_revision, 1)) EXECUTE FUNCTION public.staff_urgent_v1();
CREATE TRIGGER staff_service_down AFTER UPDATE OF last_alert_at ON public.api_health_alert_state
  FOR EACH ROW WHEN (NEW.last_alert_at IS DISTINCT FROM OLD.last_alert_at AND NEW.current_state = 'alerting') EXECUTE FUNCTION public.staff_urgent_v1();

-- ── 11. Content given to you, or ready to approve ───────────────────────
-- Ready to approve: a Designed item whose finished design (the Drive link) is in, waiting for the go.
CREATE FUNCTION public.staff_content_work_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_actor uuid; v_old text[] := '{}'; v_was_ready boolean := false; r record;
        v_link text := 'https://admin.usemingla.com/#/content-calendar?card=' || NEW.id::text; v_at text := extract(epoch FROM now())::text;
BEGIN
  IF NOT public.push_moment_live_v1('staff_content_work') THEN RETURN NULL; END IF;
  v_actor := public.staff_moment_user_v1(NEW.updated_by);
  IF TG_OP = 'UPDATE' THEN
    v_old := OLD.owner_emails; v_was_ready := OLD.stage = 'design' AND btrim(COALESCE(OLD.drive_url, '')) <> '';
  END IF;
  IF NEW.stage <> 'published' THEN
    FOR r IN SELECT DISTINCT public.staff_moment_user_v1(e) AS id FROM unnest(NEW.owner_emails) e
              WHERE lower(btrim(e)) NOT IN (SELECT lower(btrim(o)) FROM unnest(v_old) o) LOOP
      PERFORM public.staff_moment_tell_v1('staff_content_work', 'admin.content_given', r.id, v_actor, now(), NEW.id::text || ':' || v_at,
        'Content for you', NEW.title, v_link);
    END LOOP;
  END IF;
  IF NEW.stage = 'design' AND btrim(COALESCE(NEW.drive_url, '')) <> '' AND NOT v_was_ready THEN
    FOR r IN SELECT DISTINCT x.id FROM public.staff_moment_people_v1('content') x(id) LOOP
      PERFORM public.staff_moment_tell_v1('staff_content_work', 'admin.content_ready', r.id, v_actor, now(), NEW.id::text || ':' || v_at,
        'Ready for your go', NEW.title, v_link);
    END LOOP;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 content work: % %', SQLSTATE, SQLERRM; RETURN NULL;
END
$f$;
CREATE TRIGGER staff_content_work AFTER INSERT OR UPDATE OF owner_emails, stage, drive_url ON public.content_calendar_items
  FOR EACH ROW WHEN (NEW.deleted_at IS NULL) EXECUTE FUNCTION public.staff_content_work_v1();

-- ── 12. The morning summary ─────────────────────────────────────────────
-- Status changes stop alerting one by one only for a person whose switch is on. The notice itself
-- stays in their list; tags, decisions, reviews and assignments are untouched.
CREATE FUNCTION public.staff_status_hold_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
BEGIN
  IF NOT public.push_moment_live_v1('staff_status_summary') OR NOT public.push_moment_on_v1('staff_status_summary', NEW.user_id) THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.team_mentions m WHERE m.id = (NEW.payload->>'mention_id')::uuid AND m.target_user_id = NEW.user_id
              AND m.source_kind = 'work_card' AND m.event_kind = 'status' AND NOT m.decision) THEN RETURN NULL; END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 status summary: % %', SQLSTATE, SQLERRM; RETURN NEW;
END
$f$;
CREATE TRIGGER staff_status_hold BEFORE INSERT ON public.notification_outbox
  FOR EACH ROW WHEN (NEW.category_key IN ('admin.team_mention','business.team_mention') AND NEW.payload->>'source_kind' = 'work_card')
  EXECUTE FUNCTION public.staff_status_hold_v1();

-- One summary per person per day, from 8 AM on their clock, only when there is something to say.
CREATE FUNCTION public.staff_morning_summary_v1(p_now timestamptz DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_now timestamptz := COALESCE(p_now, clock_timestamp()); r record; v_local timestamp; v_from timestamptz; v_cards integer; v_hosts integer; v_names text;
        v_body text; v_told integer := 0; v_hosts_live boolean := public.push_moment_live_v1('staff_new_hosts'); v_cards_live boolean := public.push_moment_live_v1('staff_status_summary');
BEGIN
  IF NOT v_hosts_live AND NOT v_cards_live THEN RETURN 0; END IF;
  FOR r IN SELECT x.id, bool_or(x.lead) AS lead, COALESCE((SELECT z.name FROM pg_catalog.pg_timezone_names z WHERE z.name = btrim(min(p.timezone))), 'America/New_York') AS tz
             FROM (SELECT public.staff_moment_user_v1(d.email) AS id, d.role IN ('owner','admin') AS lead FROM public.admin_team_directory() d WHERE d.status = 'active') x
             LEFT JOIN public.profiles p ON p.id = x.id WHERE x.id IS NOT NULL GROUP BY x.id LOOP
    BEGIN
      v_local := v_now AT TIME ZONE r.tz;
      -- 8 AM, or the next run before noon if that one was missed.
      CONTINUE WHEN extract(hour FROM v_local) NOT BETWEEN 8 AND 11;
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.staff_morning_summaries s WHERE s.user_id = r.id AND s.day = v_local::date);
      SELECT GREATEST(COALESCE(max(s.up_to), v_now - interval '1 day'), v_now - interval '3 days') INTO v_from FROM public.staff_morning_summaries s WHERE s.user_id = r.id;
      v_cards := 0; v_hosts := 0; v_names := NULL;
      IF v_cards_live THEN
        SELECT count(DISTINCT e.card_id) INTO v_cards FROM public.team_mentions m JOIN public.ops_work_events e ON e.id = m.source_id
         WHERE m.target_user_id = r.id AND m.source_kind = 'work_card' AND m.event_kind = 'status' AND NOT m.decision AND m.read_at IS NULL
           AND m.created_at > v_from AND m.created_at <= v_now AND public.push_moment_on_v1('staff_status_summary', r.id, m.created_at);
      END IF;
      IF v_hosts_live AND r.lead THEN
        SELECT count(*), string_agg(q.name, ', ' ORDER BY q.created_at DESC) FILTER (WHERE q.n <= 3) INTO v_hosts, v_names
          FROM (SELECT b.name, b.created_at, row_number() OVER (ORDER BY b.created_at DESC) AS n FROM public.brands b
                 WHERE b.created_at > v_from AND b.created_at <= v_now AND b.deleted_at IS NULL AND NOT public.admin_brand_is_internal(b.id)
                   AND public.push_moment_on_v1('staff_new_hosts', r.id, b.created_at)) q;
      END IF;
      INSERT INTO public.staff_morning_summaries (user_id, day, up_to) VALUES (r.id, v_local::date, v_now);
      CONTINUE WHEN v_cards = 0 AND v_hosts = 0;
      v_body := concat_ws('. ', CASE v_cards WHEN 0 THEN NULL WHEN 1 THEN '1 card changed status' ELSE v_cards || ' cards changed status' END,
                  CASE v_hosts WHEN 0 THEN NULL WHEN 1 THEN '1 new host: ' || v_names ELSE v_hosts || ' new hosts: ' || v_names || CASE WHEN v_hosts > 3 THEN ' and more' ELSE '' END END);
      IF public.staff_moment_tell_v1(CASE WHEN v_cards > 0 THEN 'staff_status_summary' ELSE 'staff_new_hosts' END, 'admin.morning_summary', r.id, NULL, v_now,
           v_local::date::text, 'Since yesterday', v_body,
           'https://admin.usemingla.com/#/' || CASE WHEN v_cards > 0 THEN 'messages' ELSE 'brands' END) THEN v_told := v_told + 1; END IF;
    EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 morning summary: % %', SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN v_told;
EXCEPTION WHEN OTHERS THEN RAISE WARNING '#4931 morning summary: % %', SQLSTATE, SQLERRM; RETURN v_told;
END
$f$;

CREATE OR REPLACE FUNCTION public.ops_due_digest(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := COALESCE(p_now, clock_timestamp());
  r record; v_local timestamp; v_day date; v_due integer; v_late integer; v_titles text; v_review integer; -- #4398
  v_excerpt text; v_mention uuid; v_push_ok boolean; v_inapp_ok boolean; v_told integer := 0;
BEGIN
  FOR r IN
    SELECT DISTINCT ON (u.id) u.id AS uid, lower(btrim(u.email)) AS email,
           COALESCE((SELECT z.name FROM pg_catalog.pg_timezone_names z WHERE z.name = btrim(p.timezone)), 'America/New_York') AS tz
      FROM public.admin_team_directory() d
      JOIN auth.users u ON lower(btrim(u.email)) = lower(btrim(d.email))
      LEFT JOIN public.profiles p ON p.id = u.id
     WHERE d.status = 'active'
     ORDER BY u.id
  LOOP
    v_local := v_now AT TIME ZONE r.tz;
    CONTINUE WHEN extract(hour FROM v_local) <> 9;
    CONTINUE WHEN NOT public.team_chat_staff(r.uid);
    v_day := v_local::date;
    SELECT count(*) FILTER (WHERE c.due_on = v_day), count(*) FILTER (WHERE c.due_on < v_day),
           string_agg(c.title, ', ' ORDER BY c.due_on, c.number)
      INTO v_due, v_late, v_titles
      FROM public.ops_work_cards c
     WHERE c.archived_at IS NULL AND c.status <> 'done' AND c.due_on IS NOT NULL AND c.due_on <= v_day
       AND EXISTS (SELECT 1 FROM public.ops_work_people w WHERE w.card_id = c.id AND w.role = 'owner' AND lower(btrim(w.email)) = r.email);
    -- #4398 (C): cards waiting for this person's confirm are in the notice too.
    SELECT count(*) INTO v_review FROM public.ops_work_cards c
     WHERE c.archived_at IS NULL AND c.status <> 'done' AND c.review_requested_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.ops_work_people w WHERE w.card_id = c.id AND w.role = 'watcher' AND lower(btrim(w.email)) = r.email);
    CONTINUE WHEN COALESCE(v_due, 0) + COALESCE(v_late, 0) + COALESCE(v_review, 0) = 0;
    v_excerpt := left(concat_ws(' · ',
                   CASE WHEN v_due = 1 THEN '1 due today' WHEN v_due > 1 THEN v_due || ' due today' END,
                   CASE WHEN v_late = 1 THEN '1 late' WHEN v_late > 1 THEN v_late || ' late' END,
                   CASE WHEN v_review = 1 THEN '1 waiting for your confirm' WHEN v_review > 1 THEN v_review || ' waiting for your confirm' END)
                 || COALESCE(': ' || public.ops_one_line(v_titles), ''), 280);
    v_mention := NULL;
    INSERT INTO public.team_mentions (source_kind, source_id, actor_user_id, target_user_id, body_excerpt, deep_link)
    VALUES ('work_due', md5('work_due:' || r.uid::text || ':' || v_day::text)::uuid, NULL, r.uid, v_excerpt,
            'https://admin.usemingla.com/#/work-board?view=today&who=mine')
    ON CONFLICT (source_kind, source_id, target_user_id) DO NOTHING
    RETURNING id INTO v_mention;
    CONTINUE WHEN v_mention IS NULL;
    v_push_ok := public.can_send(r.uid, 'business.team_due', 'push', NULL);
    v_inapp_ok := public.can_send(r.uid, 'business.team_due', 'inapp', NULL);
    IF v_push_ok OR v_inapp_ok THEN
      INSERT INTO public.notification_outbox (category_key, user_id, country_code, payload, idempotency_key, status)
      VALUES ('business.team_due', r.uid, NULL,
        jsonb_build_object('source_kind', 'work_due', 'reason', 'due', 'mention_id', v_mention,
          'due_today', v_due, 'late', v_late, 'inapp', v_inapp_ok,
          'deep_link', 'mingla-business://team/mention/' || v_mention::text),
        'business.team_due:' || v_mention::text, 'pending')
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
    v_told := v_told + 1;
  END LOOP;
  -- #4931: the staff morning summary shares this hourly run. It keeps its own errors.
  PERFORM public.staff_morning_summary_v1(v_now);
  RETURN v_told;
END;
$function$;

-- ── 13. Replies to our texts ────────────────────────────────────────────
-- Called by twilio-inbound-sms after STOP and HELP. Off: nothing is kept, as today.
CREATE FUNCTION public.sms_reply_record_v1(p_from text, p_body text, p_sid text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_id uuid; v_cards uuid[]; v_record uuid; v_who text; v_waiting boolean; v_body text := left(btrim(COALESCE(p_body, '')), 1600); r record;
BEGIN
  IF NOT public.push_moment_live_v1('staff_text_replies') THEN RETURN false; END IF;
  IF p_from IS NULL OR p_from !~ '^\+[0-9]{6,16}$' OR btrim(COALESCE(p_sid, '')) = '' THEN RETURN false; END IF;
  v_body := COALESCE(NULLIF(v_body, ''), 'Sent a picture');
  v_cards := public.crm_4847_cards_for_phone(p_from);
  IF cardinality(v_cards) = 1 THEN v_record := v_cards[1]; END IF;
  v_waiting := EXISTS (SELECT 1 FROM public.sms_replies s WHERE s.from_e164 = p_from AND s.read_at IS NULL AND s.received_at > now() - interval '1 day');
  INSERT INTO public.sms_replies (provider_sid, from_e164, body, record_id) VALUES (left(p_sid, 64), p_from, v_body, v_record)
  ON CONFLICT (provider_sid) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN false; END IF;
  -- One push until someone reads it, so nobody can flood a phone by texting us.
  IF v_waiting THEN RETURN true; END IF;
  SELECT c.name INTO v_who FROM public.crm_records c WHERE c.id = v_record;
  FOR r IN SELECT DISTINCT x.id FROM public.staff_moment_card_people_v1(v_record, 'texts') x(id) LOOP
    PERFORM public.staff_moment_tell_v1('staff_text_replies', 'admin.text_reply', r.id, NULL, now(), v_id::text,
      'Text from ' || COALESCE(v_who, p_from), v_body, 'https://admin.usemingla.com/#/messages?tab=texts', jsonb_build_object('messageId', v_id));
  END LOOP;
  RETURN true;
END
$f$;

-- Admin messages > Texts. The same people who can open WhatsApp there (crm_ctx).
CREATE FUNCTION public.sms_replies_inbox() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $f$
BEGIN
  PERFORM 1 FROM public.crm_ctx();
  IF NOT public.push_moment_on_v1('staff_text_replies', auth.uid()) THEN RETURN jsonb_build_object('on', false, 'unread', 0, 'items', '[]'::jsonb); END IF;
  RETURN jsonb_build_object('on', true,
    'unread', (SELECT count(DISTINCT s.from_e164) FROM public.sms_replies s WHERE s.read_at IS NULL),
    'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('number', n.from_e164, 'name', c.name, 'record_id', c.id, 'pipeline', c.pipeline,
        'unread', n.unread, 'last_at', n.last_at,
        'messages', (SELECT jsonb_agg(jsonb_build_object('id', q.id, 'body', q.body, 'at', q.received_at) ORDER BY q.received_at)
                       FROM (SELECT * FROM public.sms_replies s WHERE s.from_e164 = n.from_e164 ORDER BY s.received_at DESC LIMIT 50) q)) ORDER BY n.last_at DESC)
      FROM (SELECT s.from_e164, max(s.received_at) AS last_at, count(*) FILTER (WHERE s.read_at IS NULL) AS unread,
                   (array_agg(s.record_id ORDER BY s.received_at DESC))[1] AS record_id
              FROM public.sms_replies s GROUP BY s.from_e164 ORDER BY 2 DESC LIMIT 100) n
      LEFT JOIN public.crm_records c ON c.id = n.record_id), '[]'::jsonb));
END
$f$;

CREATE FUNCTION public.sms_replies_mark_read(p_number text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_n integer;
BEGIN
  PERFORM 1 FROM public.crm_ctx();
  UPDATE public.sms_replies SET read_at = now() WHERE from_e164 = p_number AND read_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$f$;

-- ── 14. What Admin shows this person: the new switches, texts and desktop alerts ──
CREATE FUNCTION public.staff_moments_mine() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL OR NOT public.team_chat_staff(v_me) THEN RAISE EXCEPTION 'team_access_required' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT jsonb_build_object('on', COALESCE(jsonb_agg(m.moment ORDER BY m.moment), '[]'::jsonb))
            FROM public.push_moments m WHERE m.moment LIKE 'staff\_%' AND public.push_moment_on_v1(m.moment, v_me));
END
$f$;

-- ── 15. Grants ──────────────────────────────────────────────────────────
DO $grants$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
            AND (p.proname ~ '^staff_.*_v1$' OR p.proname IN ('staff_moments_mine','sms_reply_record_v1','sms_replies_inbox','sms_replies_mark_read')) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END
$grants$;
GRANT EXECUTE ON FUNCTION public.sms_reply_record_v1(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.staff_moments_mine(), public.sms_replies_inbox(), public.sms_replies_mark_read(text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
