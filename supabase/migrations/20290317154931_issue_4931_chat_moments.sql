-- #4931: what is left of "every chat, and who hears about it", each behind its own switch, all off.
--
--   plan_cancelled_or_moved   everyone in the plan hears that it is off or has a new time
--   group_join_request        a group's admins hear that somebody wants to join
--   team_chat_team_only       the host team chat alerts the team; Mingla staff added to the brand
--                             hear only when tagged
--   enquiry_own_mute          a customer enquiry has its own mute, apart from the team chat's
--   enquiry_answered_clears   one teammate's answer marks the alert read for the rest
--   event_message_guest_chat  the chat copy of a message to an event's guests goes to the Guest chat
--   gig_steps_owners_admins   creator job steps reach owners and admins, not the whole team
--   community_reply_push      a quiet push for a reply, a normal one for Mingla's answer
--
-- The Explorer moments leave through guest_moment_enqueue_v1 (20290317124931). The Host ones change
-- who is on a row that is queued today, so nothing is sent twice. No new job is added.
-- With every switch off and no testers each trigger is one cheap read and changes nothing.
-- A trigger never stops the message, plan or answer it watches: a failure is a warning in the log.
--
-- Re-created from its latest definition (20271221014111): issue_4111_enqueue_team_notice.
--
-- Rollback: UPDATE push_moments SET enabled = false WHERE moment IN (the names above).
-- Down path: drop the chat_moment_* triggers and functions, brand_enquiry_mute_get/_set, the table
-- brand_enquiry_mutes, the two business.community_* categories and the eight push_moments rows, and
-- restore issue_4111_enqueue_team_notice from 20271221014111.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $precheck$
BEGIN
  IF to_regprocedure('public.guest_moment_enqueue_v1(text,uuid,timestamptz,text,text,text,text,jsonb,text,uuid,jsonb)') IS NULL
     OR to_regprocedure('public.host_moment_zone_v1(text[])') IS NULL THEN
    RAISE EXCEPTION '#4931: the guest and host moments (20290317124931, 20290317134931) must be applied first';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.issue_4111_enqueue_team_notice(uuid,text,uuid,text)'))
     IS DISTINCT FROM '83835b4bca7fc9405c8c55d79a66c9ba' THEN
    RAISE EXCEPTION '#4931: issue_4111_enqueue_team_notice changed since this was written; merge the two first';
  END IF;
END
$precheck$;

INSERT INTO public.push_moments (moment, about) VALUES
  ('plan_cancelled_or_moved', 'Plans with friends: the plan is off, or has a new time'),
  ('group_join_request', 'Group admins: somebody asked to join'),
  ('team_chat_team_only', 'Host team chat: the team only; Mingla staff on a brand hear when tagged'),
  ('enquiry_own_mute', 'Customer enquiries: their own mute, apart from the team chat''s'),
  ('enquiry_answered_clears', 'Customer enquiries: a teammate''s answer marks the alert read for the rest'),
  ('event_message_guest_chat', 'A message to an event''s guests: the chat copy goes to the Guest chat'),
  ('gig_steps_owners_admins', 'Creator job steps: owners and admins only'),
  ('community_reply_push', 'Community: a quiet push for a reply, a normal one for Mingla''s answer');

-- New keys, so business.community_reply keeps exactly the channels it has today.
INSERT INTO public.notification_categories (key, section, is_transactional, urgency, default_channels, reach_mode) VALUES
  ('business.community_new_reply', 'community', true, 'low', ARRAY['inapp','push'], 'reach_once'),
  ('business.community_answer', 'community', true, 'normal', ARRAY['inapp','push'], 'reach_once')
ON CONFLICT (key) DO NOTHING;

-- ── 1. Plans with friends ───────────────────────────────────────────────────

-- Everyone in the chat who should hear about it: not the person who did it, not somebody who
-- muted the chat or that person, not across a block.
CREATE FUNCTION public.chat_moment_people_v1(p_conversation_id uuid, p_actor uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT cp.user_id
  FROM public.conversation_participants cp
  JOIN public.conversations c ON c.id = cp.conversation_id
  WHERE cp.conversation_id = p_conversation_id
    AND cp.user_id IS DISTINCT FROM p_actor
    AND cp.notifications_muted IS NOT TRUE
    AND NOT EXISTS (SELECT 1 FROM public.session_participants sp
                     WHERE sp.session_id = c.session_id AND sp.user_id = cp.user_id
                       AND sp.notifications_muted IS TRUE)
    AND (p_actor IS NULL OR (
      NOT EXISTS (SELECT 1 FROM public.muted_users mu WHERE mu.muter_id = cp.user_id AND mu.muted_id = p_actor)
      AND NOT public.has_block_between(cp.user_id, p_actor)))
$$;

CREATE FUNCTION public.chat_moment_link_v1(p_conversation_id uuid, p_message_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT 'mingla://chat/' || c.id || '?type=' || c.type
    || COALESCE('&sessionId=' || c.session_id, '') || COALESCE('&messageId=' || p_message_id, '')
  FROM public.conversations c WHERE c.id = p_conversation_id
$$;

CREATE FUNCTION public.chat_moment_plan_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_who text;
  v_plan text := COALESCE(NULLIF(btrim(NEW.title), ''), 'your plan');
  v_off boolean := NEW.status = 'cancelled';
  v_moved text := 'plan_moved:' || NEW.id || ':';
  v_soon boolean;
  v_zone text;
  v_user uuid;
BEGIN
  IF NOT public.push_moment_live_v1('plan_cancelled_or_moved') THEN RETURN NULL; END IF;
  v_who := CASE WHEN v_actor IS NOT NULL THEN public.issue_4114_first_name(v_actor) END;
  v_soon := OLD.scheduled_at BETWEEN now() AND now() + interval '12 hours'
         OR (NOT v_off AND NEW.scheduled_at BETWEEN now() AND now() + interval '12 hours');
  FOR v_user IN SELECT p FROM public.chat_moment_people_v1(NEW.conversation_id, v_actor) p
                 WHERE NOT EXISTS (SELECT 1 FROM public.chat_plan_rsvps r
                                    WHERE r.plan_id = NEW.id AND r.user_id = p AND r.status = 'cant')
  LOOP
    -- An older word on this plan that is still waiting is no longer true.
    PERFORM public.guest_moment_withdraw_v1(s.key) FROM public.guest_moment_sends s
      WHERE s.user_id = v_user AND s.moment = 'plan_cancelled_or_moved' AND starts_with(s.key, v_moved);
    CONTINUE WHEN (CASE WHEN v_off THEN OLD.scheduled_at ELSE NEW.scheduled_at END) < now();
    v_zone := COALESCE((SELECT p.timezone FROM public.profiles p WHERE p.id = v_user), 'America/New_York');
    PERFORM public.guest_moment_enqueue_v1(
      'plan_cancelled_or_moved', v_user, now(),
      CASE WHEN v_off THEN 'plan_cancelled:' || NEW.id || ':' || v_user
           ELSE v_moved || (extract(epoch FROM now()) * 1000)::bigint || ':' || v_user END,
      CASE WHEN v_off THEN 'plan_cancelled' ELSE 'plan_moved' END,
      CASE WHEN v_off THEN v_plan || ' is off' ELSE 'New time for ' || v_plan END,
      CASE WHEN v_off THEN COALESCE(v_who || ' cancelled the plan.', 'The plan was cancelled.')
           ELSE COALESCE(v_who || ' moved it to ', 'It is now ')
             || to_char(public.guest_moment_local_v1(NEW.scheduled_at, v_zone), 'FMDy FMDD Mon, FMHH12:MI AM') || '.' END,
      jsonb_build_object('conversationId', NEW.conversation_id, 'messageId', NEW.message_id,
        'sessionId', (SELECT c.session_id FROM public.conversations c WHERE c.id = NEW.conversation_id),
        'userId', v_actor),
      public.chat_moment_link_v1(NEW.conversation_id, NEW.message_id),
      NULL, CASE WHEN v_soon THEN '{"at_night": true}'::jsonb ELSE '{}'::jsonb END);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'chat moment plan failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER chat_moment_plan_cancelled AFTER UPDATE OF status ON public.chat_plans
  FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status <> 'cancelled')
  EXECUTE FUNCTION public.chat_moment_plan_v1();
-- Nothing in the apps moves a scheduled plan yet; this is ready for the day something does.
CREATE TRIGGER chat_moment_plan_moved AFTER UPDATE OF scheduled_at ON public.chat_plans
  FOR EACH ROW WHEN (OLD.status = 'scheduled' AND NEW.status = 'scheduled'
    AND NEW.scheduled_at IS NOT NULL AND OLD.scheduled_at IS DISTINCT FROM NEW.scheduled_at)
  EXECUTE FUNCTION public.chat_moment_plan_v1();

-- ── 2. Somebody asks to join a group ────────────────────────────────────────

CREATE FUNCTION public.chat_moment_join_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_chat record;
  v_user uuid;
BEGIN
  IF NEW.status <> 'pending' THEN
    -- Somebody decided: take back the ones that have not gone out.
    PERFORM public.guest_moment_withdraw_v1(s.key) FROM public.guest_moment_sends s
      WHERE s.moment = 'group_join_request' AND s.group_key = NEW.id::text;
    RETURN NULL;
  END IF;
  IF NOT public.push_moment_live_v1('group_join_request') THEN RETURN NULL; END IF;
  SELECT c.session_id, COALESCE(NULLIF(btrim(c.name), ''), 'the group') AS name INTO v_chat
    FROM public.conversations c WHERE c.id = NEW.conversation_id;
  FOR v_user IN SELECT p FROM public.chat_moment_people_v1(NEW.conversation_id, NEW.user_id) p
                 WHERE public.chat_group_is_admin(NEW.conversation_id, p)
  LOOP
    PERFORM public.guest_moment_enqueue_v1(
      'group_join_request', v_user, NEW.created_at, 'group_join_request:' || NEW.id || ':' || v_user,
      'group_join_request', public.issue_4114_first_name(NEW.user_id) || ' wants to join',
      'Open ' || v_chat.name || ' to answer.',
      jsonb_build_object('requestId', NEW.id, 'conversationId', NEW.conversation_id,
        'messageId', NEW.message_id, 'sessionId', v_chat.session_id, 'userId', NEW.user_id),
      public.chat_moment_link_v1(NEW.conversation_id, NEW.message_id),
      NULL, jsonb_build_object('group', NEW.id));
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'chat moment join failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

-- The request gets its message a moment after it is made, and the push opens that message.
CREATE TRIGGER chat_moment_join_asked AFTER UPDATE OF message_id ON public.group_join_requests
  FOR EACH ROW WHEN (NEW.status = 'pending' AND OLD.message_id IS NULL AND NEW.message_id IS NOT NULL)
  EXECUTE FUNCTION public.chat_moment_join_v1();
CREATE TRIGGER chat_moment_join_decided AFTER UPDATE OF status ON public.group_join_requests
  FOR EACH ROW WHEN (OLD.status = 'pending' AND NEW.status <> 'pending')
  EXECUTE FUNCTION public.chat_moment_join_v1();

-- ── 3. Who is on a Host row that is queued today ────────────────────────────

CREATE FUNCTION public.chat_moment_host_row_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_moment text := CASE NEW.category_key WHEN 'business.brand_group_message' THEN 'team_chat_team_only'
    WHEN 'business.community_reply' THEN 'community_reply_push' ELSE 'gig_steps_owners_admins' END;
  v_comment record;
  v_zone text;
  v_local timestamp;
BEGIN
  IF NOT public.push_moment_live_v1(v_moment) OR NOT public.push_moment_on_v1(v_moment, NEW.user_id, now()) THEN
    RETURN NEW;
  END IF;

  IF v_moment = 'team_chat_team_only' THEN
    IF (NEW.payload->'mentioned') IS DISTINCT FROM 'true'::jsonb
       AND NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = NEW.brand_id AND b.account_id = NEW.user_id)
       AND NOT EXISTS (SELECT 1 FROM public.brand_team_members m
                        WHERE m.brand_id = NEW.brand_id AND m.user_id = NEW.user_id
                          AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
                          AND m.granted_via IS DISTINCT FROM 'mingla_admin') THEN
      RETURN NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF v_moment = 'gig_steps_owners_admins' THEN
    -- Only a teammate without the role is left out; anyone else on the row stays.
    IF EXISTS (SELECT 1 FROM public.brand_team_members m
                WHERE m.brand_id = NEW.brand_id AND m.user_id = NEW.user_id
                  AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.brand_team_members m
                WHERE m.brand_id = NEW.brand_id AND m.user_id = NEW.user_id
                  AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
                  AND m.role IN ('brand_owner', 'brand_admin')) THEN
      RETURN NULL;
    END IF;
    RETURN NEW;
  END IF;

  -- A Community reply: the same row, on a kind that also pushes.
  SELECT c.staff_answer, c.author_user_id INTO v_comment FROM public.community_post_comments c
   WHERE c.id = (NEW.payload->>'comment_id')::uuid;
  IF NOT FOUND OR v_comment.author_user_id = NEW.user_id THEN RETURN NEW; END IF;
  v_zone := public.host_moment_zone_v1((SELECT p.timezone FROM public.profiles p WHERE p.id = NEW.user_id));
  v_local := now() AT TIME ZONE v_zone;
  NEW.category_key := CASE WHEN v_comment.staff_answer THEN 'business.community_answer' ELSE 'business.community_new_reply' END;
  NEW.payload := NEW.payload || jsonb_build_object('type', NEW.category_key);
  IF NEW.status = 'pending' AND (v_local::time >= '22:00' OR v_local::time < '08:00') THEN
    NEW.status := 'retry_wait';
    NEW.next_attempt_at := (date_trunc('day', v_local) + CASE WHEN v_local::time >= '22:00'
      THEN interval '32 hours' ELSE interval '8 hours' END) AT TIME ZONE v_zone;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'chat moment host row failed (%): %', SQLSTATE, SQLERRM;
  RETURN NEW;
END $$;

CREATE TRIGGER chat_moment_host_row BEFORE INSERT ON public.notification_outbox
  FOR EACH ROW WHEN (NEW.user_id IS NOT NULL AND (
    NEW.category_key IN ('business.brand_group_message', 'business.community_reply')
    OR (NEW.brand_id IS NOT NULL AND starts_with(NEW.category_key, 'business.gig.'))))
  EXECUTE FUNCTION public.chat_moment_host_row_v1();

-- ── 4. Customer enquiries ───────────────────────────────────────────────────

-- A row means: this person muted this enquiry.
CREATE TABLE public.brand_enquiry_mutes (
  enquiry_id uuid NOT NULL REFERENCES public.brand_enquiries(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (enquiry_id, user_id)
);
CREATE INDEX brand_enquiry_mutes_user_idx ON public.brand_enquiry_mutes (user_id);
ALTER TABLE public.brand_enquiry_mutes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brand_enquiry_mutes FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brand_enquiry_mute_get(p_enquiry_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brand_enquiries e WHERE e.id = p_enquiry_id
                   AND public.issue_4111_is_enquiry_team_member(e.brand_id, auth.uid())) THEN
    RAISE EXCEPTION 'enquiry_unavailable' USING ERRCODE = '42501';
  END IF;
  -- Null while the mute would do nothing for this person: the app then shows no button.
  IF NOT public.push_moment_on_v1('enquiry_own_mute', auth.uid(), now()) THEN RETURN NULL; END IF;
  RETURN EXISTS (SELECT 1 FROM public.brand_enquiry_mutes m WHERE m.enquiry_id = p_enquiry_id AND m.user_id = auth.uid());
END $$;

CREATE FUNCTION public.brand_enquiry_mute_set(p_enquiry_id uuid, p_muted boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_muted IS NULL THEN RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023'; END IF;
  PERFORM public.brand_enquiry_mute_get(p_enquiry_id); -- signed in, and on this brand's team
  IF p_muted THEN
    INSERT INTO public.brand_enquiry_mutes (enquiry_id, user_id) VALUES (p_enquiry_id, auth.uid()) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.brand_enquiry_mutes m WHERE m.enquiry_id = p_enquiry_id AND m.user_id = auth.uid();
  END IF;
  RETURN p_muted;
END $$;

-- As 20271221014111, except which mute counts: the enquiry's own once the switch is on for that person.
CREATE OR REPLACE FUNCTION public.issue_4111_enqueue_team_notice(p_enquiry_id uuid, p_category text, p_message_id uuid, p_body text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_enquiry public.brand_enquiries%ROWTYPE;
  v_brand_name text;
  v_group uuid;
  v_count integer;
  v_own boolean := public.push_moment_live_v1('enquiry_own_mute');
BEGIN
  SELECT * INTO v_enquiry FROM public.brand_enquiries WHERE id = p_enquiry_id;
  IF NOT FOUND OR v_enquiry.spam_flag THEN RETURN 0; END IF;
  SELECT name INTO v_brand_name FROM public.brands WHERE id = v_enquiry.brand_id;
  SELECT c.id INTO v_group FROM public.conversations c
  WHERE c.linked_entity_type = 'brand' AND c.brand_id = v_enquiry.brand_id;

  INSERT INTO public.notification_outbox(
    category_key, user_id, brand_id, country_code, payload, idempotency_key, status
  )
  SELECT p_category, member.user_id, v_enquiry.brand_id, NULL,
    jsonb_build_object(
      'enquiry_id', v_enquiry.id,
      'conversation_id', v_enquiry.conversation_id,
      'message_id', p_message_id,
      'brand_id', v_enquiry.brand_id,
      'brand_name', v_brand_name,
      'guest_name', v_enquiry.guest_name,
      'topic_label', v_enquiry.topic_label,
      'body', left(btrim(COALESCE(p_body, '')), 180),
      'deep_link', 'mingla-business://messages/' || v_enquiry.conversation_id::text
    ),
    p_category || ':' || p_message_id::text || ':' || member.user_id::text,
    'pending'
  FROM (
    SELECT DISTINCT m.user_id FROM public.brand_team_members m
    WHERE m.brand_id = v_enquiry.brand_id
      AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL AND m.role <> 'scanner'
  ) member
  LEFT JOIN public.brand_group_reads reads
    ON reads.conversation_id = v_group AND reads.user_id = member.user_id
  WHERE CASE WHEN v_own AND public.push_moment_on_v1('enquiry_own_mute', member.user_id, now())
    THEN NOT EXISTS (SELECT 1 FROM public.brand_enquiry_mutes em
                      WHERE em.enquiry_id = p_enquiry_id AND em.user_id = member.user_id)
    ELSE COALESCE(reads.muted, false) IS NOT TRUE END
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

-- Answered: what is waiting to be sent about it is dropped, what arrived is marked read.
CREATE FUNCTION public.chat_moment_enquiry_answered_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_kinds text[] := ARRAY['business.brand_enquiry_new', 'business.brand_enquiry_message', 'business.brand_enquiry_nudge'];
  v_people uuid[];
BEGIN
  IF NOT public.push_moment_live_v1('enquiry_answered_clears') THEN RETURN NULL; END IF;
  SELECT array_agg(DISTINCT m.user_id) INTO v_people FROM public.brand_team_members m
   WHERE m.brand_id = NEW.brand_id AND m.user_id IS NOT NULL
     AND public.push_moment_on_v1('enquiry_answered_clears', m.user_id, now());
  IF v_people IS NULL THEN RETURN NULL; END IF;
  UPDATE public.notification_outbox o
     SET status = 'done', processed_at = now(), next_attempt_at = NULL, last_error = 'answered'
   WHERE o.user_id = ANY (v_people) AND o.category_key = ANY (v_kinds)
     AND o.status IN ('pending', 'retry_wait') AND o.payload->>'enquiry_id' = NEW.id::text;
  UPDATE public.notifications n SET is_read = true, read_at = now()
   WHERE n.user_id = ANY (v_people) AND n.type = ANY (v_kinds) AND n.is_read IS NOT TRUE
     AND n.data->>'enquiry_id' = NEW.id::text;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'chat moment enquiry answered failed (%): %', SQLSTATE, SQLERRM;
  RETURN NULL;
END $$;

CREATE TRIGGER chat_moment_enquiry_answered AFTER UPDATE OF last_brand_at ON public.brand_enquiries
  FOR EACH ROW WHEN (NEW.last_brand_at IS NOT NULL AND NEW.last_brand_at IS DISTINCT FROM OLD.last_brand_at)
  EXECUTE FUNCTION public.chat_moment_enquiry_answered_v1();

-- ── 5. A message sent to an event's guests ──────────────────────────────────

-- Posts the chat copy as the brand in its Guest chat, once per campaign, with no push: the guests
-- already have the message. Answers 'off' when the caller should do what it does today. While only
-- testers are on, it posts only where everyone in the Guest chat is a tester.
CREATE FUNCTION public.chat_moment_event_copy_v1(p_campaign_id uuid, p_event_id uuid, p_content text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_campaign record;
  v_title text;
  v_chat uuid;
  v_message uuid;
  v_at timestamptz;
BEGIN
  IF NOT public.push_moment_live_v1('event_message_guest_chat') OR btrim(COALESCE(p_content, '')) = '' THEN RETURN 'off'; END IF;
  SELECT mc.brand_id, mc.account_id, b.name INTO v_campaign FROM public.marketing_campaigns mc
    JOIN public.brands b ON b.id = mc.brand_id AND b.deleted_at IS NULL WHERE mc.id = p_campaign_id;
  IF NOT FOUND THEN RETURN 'off'; END IF;
  SELECT COALESCE(NULLIF(btrim(e.title), ''), 'this event') INTO v_title FROM public.events e WHERE e.id = p_event_id AND e.brand_id = v_campaign.brand_id;
  -- An event or trip chat that is still open keeps its copy.
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.conversations c WHERE c.event_id = p_event_id AND c.is_enabled) THEN
    RETURN 'off';
  END IF;
  v_at := COALESCE((SELECT min(mm.created_at) FROM public.marketing_messages mm WHERE mm.campaign_id = p_campaign_id), now());
  SELECT c.id INTO v_chat FROM public.conversations c
   WHERE c.brand_id = v_campaign.brand_id AND c.linked_entity_type = 'brand_guests';
  IF NOT EXISTS (SELECT 1 FROM public.push_moments m WHERE m.moment = 'event_message_guest_chat'
                   AND m.enabled AND v_at >= m.enabled_at)
     AND (v_chat IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.conversation_participants cp WHERE cp.conversation_id = v_chat)
       OR EXISTS (SELECT 1 FROM public.conversation_participants cp WHERE cp.conversation_id = v_chat
                   AND NOT public.push_moment_on_v1('event_message_guest_chat', cp.user_id, v_at))) THEN
    RETURN 'off';
  END IF;
  IF v_chat IS NULL THEN v_chat := public.issue_4459_ensure_brand_guest_chat(v_campaign.brand_id); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = v_chat AND c.is_enabled) THEN RETURN 'off'; END IF;

  -- The Guest chat is the brand's, not the event's, so the copy says which event it is about.
  INSERT INTO public.messages (conversation_id, sender_id, content, message_type, marketing_campaign_id,
    sender_kind, sender_display_name_snapshot, sender_role_snapshot)
  VALUES (v_chat, NULL, left('For guests of ' || v_title || E'\n\n' || replace(btrim(p_content), '{event_name}', v_title), 4000),
    'text', p_campaign_id, 'brand', v_campaign.name, 'brand')
  ON CONFLICT (conversation_id, marketing_campaign_id) WHERE marketing_campaign_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_message;
  IF v_message IS NULL THEN RETURN 'already'; END IF;
  INSERT INTO public.brand_guest_post_authors (message_id, conversation_id, author_id)
  VALUES (v_message, v_chat, v_campaign.account_id);
  RETURN 'posted';
END $$;

-- ── 6. Who may call what ────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.chat_moment_people_v1(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.chat_moment_link_v1(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.chat_moment_plan_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.chat_moment_join_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.chat_moment_host_row_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.chat_moment_enquiry_answered_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.issue_4111_enqueue_team_notice(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4111_enqueue_team_notice(uuid, text, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.chat_moment_event_copy_v1(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chat_moment_event_copy_v1(uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brand_enquiry_mute_get(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brand_enquiry_mute_set(uuid, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brand_enquiry_mute_get(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brand_enquiry_mute_set(uuid, boolean) TO authenticated;

COMMIT;
