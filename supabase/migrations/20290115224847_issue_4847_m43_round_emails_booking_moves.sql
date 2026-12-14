-- Issue #4847 M43: round emails go by themselves after an unanswered call, and every booking linked to a host
-- card moves it to Demo booked (Seth's decisions, 13 Dec 2026).
--
--   1. ROUND EMAILS. The call schedule is 6 rounds; each round is a call, then a follow-up email when they do not
--      pick up. When a round's call is logged as No answer (the existing outcome; busy, switched off and a wrong
--      time are logged as No answer), round n's email is queued (crm_round_emails, one row per card, park round
--      and round: the idempotent send key) and the 5-minute runner sends it from the card owner's own Mingla
--      Gmail with their signature (outreach-runner step round_emails, the same Gmail path as card emails),
--      logs it on the card (History, the email thread, the HTML kept) and the round's closed task says
--      "call logged (no answer) · email sent".
--      Stops (checked when queued and again when sent): Do not contact, Warm intro only, unsubscribed, bounced,
--      no email on the card (the task says so), they replied, a demo booked, the stage moved on, parked (the
--      park the 6th round makes does not stop the 6th email), the card closed, nobody owns it, the owner has no
--      Mingla address, the call schedule off, the automation not live. Never twice for one round. Only Mon to
--      Fri 09:00 to 18:00 in the card's time zone (queued otherwise). At most email_cap (Call schedule setting,
--      default 40) a day from each sender. A blank token holds the email (never sent with a gap).
--      The one more round after a park sends no email (round 6 was the last note); rounds past 6 have none.
--   2. THE WORDS live in Automations as one automation, "Call schedule: follow-up emails" (origin pipeline,
--      trigger call_round), six email steps round_1 to round_6, edited, versioned and previewed like every card
--      automation. It ships as a DRAFT that is not live: nothing sends until a person publishes it (Seth
--      approves every word that goes to hosts); publishing it switches it on. Work › Settings › Call schedule
--      says "Follow-up emails: waiting for approval" and links to it. The generic automation processor never
--      starts it (its trigger kind matches no card event).
--   3. BOOKINGS. Any booking linked to a host card (its scheduler link, a same email or phone suggestion, the
--      demo inbox, a link by hand, a card made from a booking) moves the card to Demo booked when it is still
--      before it (New lead, Reaching out, Replied), or a linked booking that is on again (it was cancelled), through
--      the proof guard, with History, and the stage it came
--      from is kept (crm_booking_moves). Unlinking that booking, or undoing a merge that sends it back to the
--      other card, puts the stage back where it was (Replied is legacy: Reaching out), with History; the unlink
--      and undo-merge refusals stay for a stage a person set. A card at Demo held or later never moves back:
--      the booking is a "Call booked" next action at the booking time (Next line, Tasks, Next up) that closes
--      when the call's outcome is logged. "Move to Demo booked" stays only for a booking the proof guard would
--      not let move the card (for example a card with no person yet). A merge keeps its own stage rule.
--
-- MINGLA-INVARIANT: I-ROUND-EMAIL-ONCE-PER-ROUND | issue #4847 | at most one round email per card, park round and
--   round (unique crm_round_emails_one_per_round); a claimed send is never claimed again.
--   Test: issue_4847_round_emails_booking_moves.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-ROUND-EMAIL-ONLY-WHEN-PUBLISHED | issue #4847 | nothing is queued or sent unless the
--   call_round automation has a published version and is on (crm_round_email_live_step). Same test.
-- MINGLA-INVARIANT: I-BOOKING-MOVE-UNDONE-ON-UNLINK | issue #4847 | a stage the booking moved goes back when the
--   booking is unlinked or a merge undo takes it away, and only then (crm_booking_moves). Same test.
--
-- Probe M43:
--   before: select to_regclass('public.crm_round_emails');   -- NULL
--   after:  select status, live_version from public.automations where trigger->>'kind' = 'call_round';   -- draft | NULL
-- Rollback (no down file; in order): DROP TRIGGER crm_4847_a0_round_email, crm_4847_a0_round_email_later,
--   crm_zzz_round_email_note, crm_zzz_round_email_note_later ON crm_activity; DROP the functions crm_round_email_*,
--   crm_round_emails_claim, crm_engine_book_move, crm_booking_move_undo; restore crm_next_action_compute,
--   crm_engine_close_reason, crm_zz_next_action_on_demo and crm_zz_next_action_on_booking from
--   20290115204847_issue_4847_m41_next_action_engine.sql,
--   crm_call_schedule_cfg from the same file, crm_call_schedule_get and crm_call_schedule_set from
--   20290115214847_issue_4847_m42_call_schedule_escalation.sql, automation_save and automation_publish from
--   20290114084847_issue_4847_m6_automations.sql, crm_demo_unlink from 20281130114571_issue_4571_final_gate_fixes.sql
--   and crm_record_unmerge from 20290115064847_issue_4847_m27_card_links_and_duplicates.sql; DELETE the call_round
--   automation (and its versions); DROP TABLE crm_round_emails, crm_booking_moves.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────────────────────────── 1. the daily cap setting ─────────────────────────────
UPDATE public.ops_settings SET value = jsonb_build_object('email_cap', 40) || value WHERE key = 'call_schedule';

-- Copied from 20290115204847_issue_4847_m41_next_action_engine.sql; #4847 M43: email_cap (round emails a day per sender).
CREATE OR REPLACE FUNCTION public.crm_call_schedule_cfg() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  -- The team is the nightly sweep's own (one list: ops_settings 'cadence_sweep'.team).
  SELECT jsonb_build_object('on', false, 'tasks_on', false, 'rounds', 6, 'gap_days', 2, 'park_days', 60, 'daily_calls', 10, 'lead', NULL,
                            'email_cap', 40)
         || (COALESCE((SELECT s.value FROM public.ops_settings s WHERE s.key = 'call_schedule'), '{}'::jsonb) - 'team')
         || jsonb_build_object('team', COALESCE((SELECT s.value->'team' FROM public.ops_settings s WHERE s.key = 'cadence_sweep'), '[]'::jsonb))
$$;

-- ───────────────────────────── 2. tables ─────────────────────────────
-- One row per card, park round and round: the send key. status: queued (waits for its time), held (a blank),
-- sending (claimed by the runner), sent, skipped (a stop rule, with the reason), failed.
CREATE TABLE public.crm_round_emails (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),     -- also the crm_email_log id and the Gmail send key
  record_id     uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  park_rounds   smallint NOT NULL CHECK (park_rounds >= 0),
  round         smallint NOT NULL CHECK (round BETWEEN 1 AND 20),
  activity_id   uuid,                                          -- the No answer call that made it
  ends_schedule boolean NOT NULL DEFAULT false,                -- this round's call ended the schedule (its park does not stop it)
  status        text NOT NULL CHECK (status IN ('queued', 'held', 'sending', 'sent', 'skipped', 'failed')),
  reason        text CHECK (reason IS NULL OR char_length(reason) BETWEEN 1 AND 300),
  wait_reason   text CHECK (wait_reason IS NULL OR wait_reason IN ('hours', 'cap')),
  zone          text NOT NULL DEFAULT 'Africa/Lagos',
  due_at        timestamptz NOT NULL DEFAULT now(),             -- the earliest it may go (working hours)
  next_try_at   timestamptz NOT NULL DEFAULT now(),
  attempts      smallint NOT NULL DEFAULT 0,
  sender_email  text,
  to_email      text,
  subject       text CHECK (subject IS NULL OR char_length(subject) <= 300),
  version       integer,                                       -- the automation version that went
  gmail_id      text,
  thread_id     text,
  claimed_at    timestamptz,
  sent_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT crm_round_emails_one_per_round UNIQUE (record_id, park_rounds, round),
  CONSTRAINT crm_round_emails_sent_shape CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE INDEX crm_round_emails_due ON public.crm_round_emails (next_try_at) WHERE status IN ('queued', 'held', 'sending');
CREATE INDEX crm_round_emails_sender_day ON public.crm_round_emails (sender_email, sent_at) WHERE status = 'sent';
ALTER TABLE public.crm_round_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_round_emails FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_round_emails TO service_role;

-- A stage a booking moved: where the card was, so an unlink (or a merge undo) can put it back.
CREATE TABLE public.crm_booking_moves (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id   uuid NOT NULL REFERENCES public.book_call_leads(id) ON DELETE CASCADE,
  record_id    uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  from_stage   text NOT NULL,
  to_stage     text NOT NULL DEFAULT 'meeting',
  link_source  text,
  moved_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_at    timestamptz,
  undone_how   text CHECK (undone_how IS NULL OR undone_how IN ('stage_back', 'moved_on', 'another_demo', 'not_back')),
  undone_by    text
);
CREATE UNIQUE INDEX crm_booking_moves_open ON public.crm_booking_moves (booking_id, record_id) WHERE undone_at IS NULL;
ALTER TABLE public.crm_booking_moves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_booking_moves FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_booking_moves TO service_role;

-- ───────────────────────────── 3. the follow-up emails automation (a DRAFT) ─────────────────────────────
CREATE UNIQUE INDEX automations_one_call_round ON public.automations ((trigger->>'kind')) WHERE trigger->>'kind' = 'call_round';

-- The six email steps, round_1 to round_6, in order: from the card's owner, replies to the owner.
CREATE FUNCTION public.crm_round_email_flow_ok(p_flow jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_typeof(p_flow->'steps') = 'array' AND jsonb_array_length(p_flow->'steps') = 6
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_flow->'steps') WITH ORDINALITY s(st, n)
                      WHERE st->>'id' IS DISTINCT FROM 'round_' || n OR st->>'type' IS DISTINCT FROM 'email'
                         OR st->>'from' IS DISTINCT FROM 'owner' OR st->>'reply_to' IS DISTINCT FROM 'owner')
$$;
REVOKE ALL ON FUNCTION public.crm_round_email_flow_ok(jsonb) FROM PUBLIC, anon, authenticated;

INSERT INTO public.automations (form_id, enabled, draft, draft_rev, live_version, updated_by, name, origin, trigger, filters, stops, status)
VALUES (NULL, false,
  jsonb_build_object('v', 1, 'steps', jsonb_build_array(
    jsonb_build_object('id', 'round_1', 'type', 'email', 'name', 'Round 1 email', 'to', 'person', 'from', 'owner', 'reply_to', 'owner',
      'show_answers', false, 'action_bar', 'off',
      'subject', 'Mingla Host for {card_name}',
      'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
        '<p>Hi {first_name},</p>'
        || '<p>I tried calling you today. I''m {owner_first_name} from Mingla, and I''m getting in touch with hosts in {city} like {card_name}.</p>'
        || '<p>Mingla Host is our app for people who run events and experiences. You make a page for each event, sell tickets or take RSVPs, check guests in at the door and get paid out. Each event also has a public page that people can buy from straight from a shared link.</p>'
        || '<p>Could we take 15 minutes this week so I can show you how it would work for {card_name}? Reply with a time that suits you and I''ll call you then.</p>'
        || '<p>Thanks,<br>{owner_first_name}</p>'))),
    jsonb_build_object('id', 'round_2', 'type', 'email', 'name', 'Round 2 email', 'to', 'person', 'from', 'owner', 'reply_to', 'owner',
      'show_answers', false, 'action_bar', 'off',
      'subject', '15 minutes this week, {first_name}?',
      'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
        '<p>Hi {first_name},</p>'
        || '<p>I tried calling again today. I''d still like to show you Mingla Host: tickets, RSVPs, check-in at the door and payouts for {card_name}, in one app.</p>'
        || '<p>Is there a 15-minute slot this week that works for you?</p>'
        || '<p>Thanks,<br>{owner_first_name}</p>'))),
    jsonb_build_object('id', 'round_3', 'type', 'email', 'name', 'Round 3 email', 'to', 'person', 'from', 'owner', 'reply_to', 'owner',
      'show_answers', false, 'action_bar', 'off',
      'subject', 'A quick question about {card_name}',
      'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
        '<p>Hi {first_name},</p>'
        || '<p>I missed you on the phone again. A quick question: how do you sell tickets or take bookings for {card_name} today?</p>'
        || '<p>If it takes more of your time than it should, Mingla Host may help. I can walk you through it in 15 minutes.</p>'
        || '<p>{owner_first_name}</p>'))),
    jsonb_build_object('id', 'round_4', 'type', 'email', 'name', 'Round 4 email', 'to', 'person', 'from', 'owner', 'reply_to', 'owner',
      'show_answers', false, 'action_bar', 'off',
      'subject', 'Whenever suits you, {first_name}',
      'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
        '<p>Hi {first_name},</p>'
        || '<p>I know things get busy. If a call is hard to fit in, reply with a day and time that work for you and I''ll call then.</p>'
        || '<p>Thanks,<br>{owner_first_name}</p>'))),
    jsonb_build_object('id', 'round_5', 'type', 'email', 'name', 'Round 5 email', 'to', 'person', 'from', 'owner', 'reply_to', 'owner',
      'show_answers', false, 'action_bar', 'off',
      'subject', 'Is now a bad time for {card_name}?',
      'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
        '<p>Hi {first_name},</p>'
        || '<p>If Mingla Host isn''t right for {card_name} at the moment, just tell me and I''ll stop calling.</p>'
        || '<p>{owner_first_name}</p>'))),
    jsonb_build_object('id', 'round_6', 'type', 'email', 'name', 'Round 6 email', 'to', 'person', 'from', 'owner', 'reply_to', 'owner',
      'show_answers', false, 'action_bar', 'off',
      'subject', 'My last note for now',
      'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
        '<p>Hi {first_name},</p>'
        || '<p>This is my last note for now, so I''ll stop calling. If you''d like to see Mingla Host for {card_name} later, reply to this email any time and we''ll find a time.</p>'
        || '<p>All the best,<br>{owner_first_name}</p>'))))),
  1, NULL, '00000000-0000-0000-0000-000000000000', 'Call schedule: follow-up emails', 'pipeline',
  '{"kind": "call_round", "pipeline": "hosts", "outcome": "no_answer"}'::jsonb, '{}'::jsonb,
  '{"booked": true, "replied": true, "unsub": true, "stage": true}'::jsonb, 'draft');

-- The call_round automation, and its live step for a round: NULL unless it has a published version and is on.
CREATE FUNCTION public.crm_round_email_live_step(p_round integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT (SELECT st FROM jsonb_array_elements(v.flow->'steps') st WHERE st->>'id' = 'round_' || p_round)
         || jsonb_build_object('version', v.version, 'automation_id', a.id)
    FROM public.automations a JOIN public.form_automation_versions v ON v.automation_id = a.id AND v.version = a.live_version
   WHERE a.trigger->>'kind' = 'call_round' AND a.enabled AND a.status IN ('on', 'failing')
$$;
REVOKE ALL ON FUNCTION public.crm_round_email_live_step(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_round_email_live_step(integer) TO service_role;

CREATE FUNCTION public.crm_round_email_live() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.automations a WHERE a.trigger->>'kind' = 'call_round' AND a.enabled
                   AND a.live_version IS NOT NULL AND a.status IN ('on', 'failing'))
$$;
REVOKE ALL ON FUNCTION public.crm_round_email_live() FROM PUBLIC, anon, authenticated;

-- ───────────────────────────── 4. round email helpers ─────────────────────────────
-- Working hours: Monday to Friday, 09:00 to 18:00 in the card's time zone. The moment itself, or the next start.
CREATE FUNCTION public.crm_round_email_window(p_t timestamptz, p_zone text) RETURNS timestamptz
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE v_local timestamp := p_t AT TIME ZONE p_zone; v_day date := (p_t AT TIME ZONE p_zone)::date;
BEGIN
  IF extract(isodow FROM v_day) < 6 AND v_local::time >= time '09:00' AND v_local::time < time '18:00' THEN RETURN p_t; END IF;
  IF extract(isodow FROM v_day) < 6 AND v_local::time < time '09:00' THEN RETURN public.crm_engine_at(v_day, time '09:00', p_zone); END IF;
  RETURN public.crm_engine_at(public.crm_4571_working_days_after(v_day, 1), time '09:00', p_zone);
END $$;
REVOKE ALL ON FUNCTION public.crm_round_email_window(timestamptz, text) FROM PUBLIC, anon, authenticated;

-- Why a round email must not go now (NULL: it may). Read when it is queued and again before it is sent.
CREATE FUNCTION public.crm_round_email_stop(p_record uuid, p_since timestamptz, p_park_rounds integer, p_ends boolean) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.crm_records; x public.crm_record_pipelines; v_to text; v_owner text; v_cfg jsonb := public.crm_call_schedule_cfg();
BEGIN
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record;
  IF NOT FOUND OR c.deleted_at IS NOT NULL OR c.archived_at IS NOT NULL OR c.merged_into_id IS NOT NULL THEN RETURN 'card_closed'; END IF;
  SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = p_record AND p.pipeline = 'hosts';
  IF NOT FOUND THEN RETURN 'card_closed'; END IF;
  IF NOT public.crm_round_email_live() THEN RETURN 'not_live'; END IF;
  IF NOT COALESCE((v_cfg->>'on')::boolean, false) THEN RETURN 'schedule_off'; END IF;
  IF c.contact_rule = 'do_not_contact' THEN RETURN 'do_not_contact'; END IF;
  IF c.contact_rule = 'warm_intro_only' THEN RETURN 'warm_intro_only'; END IF;
  IF x.stage NOT IN ('prospect', 'contacted') THEN RETURN 'stage_moved'; END IF;
  IF EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
              WHERE d.record_id = p_record AND k.status IN ('booked', 'moved') AND d.outcome IS NULL) THEN RETURN 'booked'; END IF;
  -- The park this very round made (the 6th no answer) does not stop its own email; any other park does.
  IF x.parked_until IS NOT NULL AND NOT (p_ends AND x.park_rounds = p_park_rounds + 1 AND x.parked_at >= p_since) THEN RETURN 'parked'; END IF;
  IF EXISTS (SELECT 1 FROM public.crm_alerts a WHERE a.record_id = p_record AND a.pipeline = 'hosts' AND a.kind = 'follow_up' AND a.cleared_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.crm_activity t WHERE t.record_id = p_record AND t.kind = 'touch' AND t.direction = 'inbound' AND t.occurred_at >= p_since)
     OR EXISTS (SELECT 1 FROM public.crm_email_log e WHERE e.record_id = p_record AND e.direction = 'inbound' AND e.sent_at >= p_since) THEN
    RETURN 'replied';
  END IF;
  v_to := lower(btrim(COALESCE(public.automation_4847_card(p_record, 'hosts')->>'email', '')));
  IF v_to = '' THEN RETURN 'no_email'; END IF;
  IF EXISTS (SELECT 1 FROM public.marketing_unsubscribes u WHERE lower(btrim(u.contact_email)) = v_to AND u.channel IN ('email', 'all') AND u.scope = 'global')
     OR EXISTS (SELECT 1 FROM public.channel_suppressions s WHERE lower(btrim(s.contact)) = v_to AND s.channel = 'email' AND s.scope = 'all'
                  AND s.reason NOT IN ('bounce', 'complaint')) THEN
    RETURN 'unsubscribed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.channel_suppressions s WHERE lower(btrim(s.contact)) = v_to AND s.channel = 'email' AND s.reason IN ('bounce', 'complaint')) THEN
    RETURN 'bounced';
  END IF;
  v_owner := lower(btrim(COALESCE(public.automation_4847_card(p_record, 'hosts')->>'owner_email', '')));
  IF v_owner = '' THEN RETURN 'no_owner'; END IF;
  IF v_owner !~ '@usemingla\.com$' THEN RETURN 'sender_not_mingla'; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.crm_round_email_stop(uuid, timestamptz, integer, boolean) FROM PUBLIC, anon, authenticated;

-- What a row says, in plain words (the round task's close reason and History).
CREATE FUNCTION public.crm_round_email_words(r public.crm_round_emails) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE r.status
    WHEN 'sent' THEN 'email sent'
    WHEN 'sending' THEN 'email sending'
    WHEN 'queued' THEN CASE WHEN r.due_at > now() + interval '2 minutes'
                            THEN 'email goes ' || public.crm_engine_when(r.due_at, r.zone) ELSE 'email goes by itself' END
    WHEN 'held' THEN 'email held: ' || COALESCE(r.reason, 'a blank on the card')
    WHEN 'failed' THEN 'email not sent: ' || COALESCE(r.reason, 'Gmail refused it')
    ELSE CASE r.reason
      WHEN 'not_live' THEN 'follow-up emails wait for approval'
      WHEN 'schedule_off' THEN 'no email: the call schedule is off'
      WHEN 'after_park' THEN 'no email after a park (round 6 was the last note)'
      WHEN 'no_step' THEN format('no email for round %s', r.round)
      WHEN 'no_email' THEN 'no email: the card has no email address'
      WHEN 'do_not_contact' THEN 'no email: the card is Do not contact'
      WHEN 'warm_intro_only' THEN 'no email: the card is Warm intro only'
      WHEN 'unsubscribed' THEN 'no email: they unsubscribed'
      WHEN 'bounced' THEN 'no email: their address bounced'
      WHEN 'replied' THEN 'no email: they replied'
      WHEN 'booked' THEN 'no email: a demo is booked'
      WHEN 'stage_moved' THEN 'no email: the card moved on'
      WHEN 'parked' THEN 'no email: the card is parked'
      WHEN 'card_closed' THEN 'no email: the card is closed'
      WHEN 'no_owner' THEN 'no email: nobody owns the card'
      WHEN 'sender_not_mingla' THEN 'no email: the owner has no Mingla address'
      WHEN 'superseded' THEN 'no email: the next round came first'
      WHEN 'expired' THEN 'no email: it waited too long'
      ELSE 'no email: ' || COALESCE(r.reason, 'skipped') END END
$$;
REVOKE ALL ON FUNCTION public.crm_round_email_words(public.crm_round_emails) FROM PUBLIC, anon, authenticated;

-- The round's task (closed by its logged call) says what happened to the email: "call logged (no answer) · email sent".
CREATE FUNCTION public.crm_round_email_note(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r public.crm_round_emails; v_card uuid;
BEGIN
  SELECT * INTO r FROM public.crm_round_emails x WHERE x.id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT w.id INTO v_card FROM public.ops_work_cards w
   WHERE w.engine_record_id = r.record_id AND w.engine_action_key = format('call_round:%s:%s', r.park_rounds, r.round)
     AND w.status = 'done' AND w.close_reason IS NOT NULL
   ORDER BY w.closed_at DESC NULLS LAST LIMIT 1;
  IF v_card IS NULL THEN RETURN; END IF;
  PERFORM set_config('mingla.engine_close', 'on', true);
  UPDATE public.ops_work_cards w
     SET close_reason = left(regexp_replace(w.close_reason, ' · (email|no email|follow-up emails)\M.*$', '') || ' · ' || public.crm_round_email_words(r), 500)
   WHERE w.id = v_card;
  PERFORM set_config('mingla.engine_close', '', true);
END $$;
REVOKE ALL ON FUNCTION public.crm_round_email_note(uuid) FROM PUBLIC, anon, authenticated;

-- History on the host card for what happened to a round email (only the ones a person should see).
CREATE FUNCTION public.crm_round_email_history(r public.crm_round_emails) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF r.status = 'sent' THEN
    PERFORM public.crm_engine_history(r.record_id, format('Round %s email sent by itself from %s to %s: %s', r.round, r.sender_email, r.to_email, COALESCE(r.subject, '')));
  ELSIF r.status = 'held' THEN
    PERFORM public.crm_engine_history(r.record_id, format('Round %s email held: %s. Fill it on the card and it goes on the next run, until the next round.', r.round, COALESCE(r.reason, 'a blank')));
  ELSIF r.status = 'failed' THEN
    PERFORM public.crm_engine_history(r.record_id, format('Round %s email not sent: %s. Send it from the card if it still makes sense.', r.round, COALESCE(r.reason, 'Gmail refused it')));
  ELSIF r.status = 'skipped' AND r.reason NOT IN ('not_live', 'schedule_off', 'after_park', 'no_step') THEN
    PERFORM public.crm_engine_history(r.record_id, format('Round %s email not sent: %s.', r.round, regexp_replace(public.crm_round_email_words(r), '^no email: ', '')));
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.crm_round_email_history(public.crm_round_emails) FROM PUBLIC, anon, authenticated;

-- ───────────────────────────── 5. queued when a round's call is logged as No answer ─────────────────────────────
-- Runs before crm_4847_apply_call_outcome (trigger names sort), so call_tries is still the round's own count.
CREATE FUNCTION public.crm_round_email_on_call() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c public.crm_records; x public.crm_record_pipelines; v_round integer; v_rounds integer; v_stop text; v_zone text;
  v_id uuid; r public.crm_round_emails; v_now timestamptz := clock_timestamp();
BEGIN
  BEGIN
    SELECT * INTO c FROM public.crm_records y WHERE y.id = NEW.record_id AND y.deleted_at IS NULL;
    IF NOT FOUND OR COALESCE(NEW.pipeline, c.pipeline) <> 'hosts' THEN RETURN NULL; END IF;
    SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = NEW.record_id AND p.pipeline = 'hosts';
    IF NOT FOUND OR x.stage NOT IN ('prospect', 'contacted') THEN RETURN NULL; END IF;   -- only a call round
    v_round := x.call_tries + 1;
    v_rounds := CASE WHEN x.park_rounds >= 1 THEN 1 ELSE GREATEST(1, COALESCE((public.crm_call_schedule_cfg()->>'rounds')::integer, 6)) END;
    v_zone := public.crm_engine_zone(NEW.record_id);
    v_stop := CASE WHEN x.park_rounds >= 1 THEN 'after_park'
                   WHEN v_round > 6 THEN 'no_step'
                   ELSE public.crm_round_email_stop(NEW.record_id, v_now, x.park_rounds, v_round >= v_rounds) END;
    -- The park the 6th no answer is about to make is not a stop (the card is not parked yet at this point).
    INSERT INTO public.crm_round_emails (record_id, park_rounds, round, activity_id, ends_schedule, status, reason, zone, due_at, next_try_at, created_at, updated_at)
    VALUES (NEW.record_id, x.park_rounds, v_round, NEW.id, x.park_rounds = 0 AND v_round >= v_rounds,
            CASE WHEN v_stop IS NULL THEN 'queued' ELSE 'skipped' END, v_stop, v_zone,
            public.crm_round_email_window(v_now, v_zone), public.crm_round_email_window(v_now, v_zone), v_now, v_now)
    ON CONFLICT ON CONSTRAINT crm_round_emails_one_per_round DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RETURN NULL; END IF;     -- this round's email was decided already: never twice
    -- An older round still waiting does not go: the next round came first.
    FOR r IN UPDATE public.crm_round_emails e SET status = 'skipped', reason = 'superseded', updated_at = v_now
              WHERE e.record_id = NEW.record_id AND e.id <> v_id AND e.status IN ('queued', 'held') RETURNING * LOOP
      PERFORM public.crm_round_email_history(r);
      PERFORM public.crm_round_email_note(r.id);
    END LOOP;
    SELECT * INTO r FROM public.crm_round_emails e WHERE e.id = v_id;
    PERFORM public.crm_round_email_history(r);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'round email not queued for %: %', NEW.record_id, SQLERRM;   -- never blocks the person logging the call
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.crm_round_email_on_call() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_a0_round_email AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'touch' AND NEW.call_outcome = 'no_answer') EXECUTE FUNCTION public.crm_round_email_on_call();
CREATE TRIGGER crm_4847_a0_round_email_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (OLD.call_outcome IS NULL AND NEW.call_outcome = 'no_answer' AND NEW.kind = 'touch') EXECUTE FUNCTION public.crm_round_email_on_call();

-- After the engine closed the round's task (crm_zz_next_action_on_activity sorts before this), the task says
-- what happens to its email.
CREATE FUNCTION public.crm_round_email_after_call() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v uuid;
BEGIN
  BEGIN
    SELECT e.id INTO v FROM public.crm_round_emails e WHERE e.activity_id = NEW.id ORDER BY e.created_at DESC LIMIT 1;
    IF v IS NOT NULL THEN PERFORM public.crm_round_email_note(v); END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'round email note skipped for %: %', NEW.record_id, SQLERRM;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.crm_round_email_after_call() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_zzz_round_email_note AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'touch' AND NEW.call_outcome = 'no_answer') EXECUTE FUNCTION public.crm_round_email_after_call();
CREATE TRIGGER crm_zzz_round_email_note_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (OLD.call_outcome IS NULL AND NEW.call_outcome = 'no_answer' AND NEW.kind = 'touch') EXECUTE FUNCTION public.crm_round_email_after_call();

-- ───────────────────────────── 6. the runner: claim and finish ─────────────────────────────
-- The round emails that may go now, claimed (status sending). Each is checked again against every stop; a queued
-- one outside working hours, or over its sender's daily cap, waits. A send left "sending" for 30 minutes is
-- settled from its Gmail send key: sent if Gmail took it, failed if that is unknown (never sent twice), queued
-- again if it never started. Service role only (the 5-minute runner).
CREATE FUNCTION public.crm_round_emails_claim(p_limit integer DEFAULT 20, p_now timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  cfg jsonb := public.crm_call_schedule_cfg(); v_cap integer; r public.crm_round_emails; v_stop text; v_card jsonb; v_step jsonb;
  v_sender text; v_sent integer; v_jobs jsonb := '[]'::jsonb; v_n integer := 0; v_skipped integer := 0; v_waiting integer := 0;
  v_on boolean; v_claim public.outreach_email_claims; v_szone text;
BEGIN
  SELECT COALESCE((s.value->>'on')::boolean, false) INTO v_on FROM public.ops_settings s WHERE s.key = 'outreach_runner';
  IF NOT COALESCE(v_on, false) THEN RETURN jsonb_build_object('skipped', 'off', 'jobs', '[]'::jsonb); END IF;
  v_cap := GREATEST(1, COALESCE((cfg->>'email_cap')::integer, 40));

  -- Settle sends a runner left behind.
  FOR r IN SELECT * FROM public.crm_round_emails e WHERE e.status = 'sending' AND e.claimed_at < p_now - interval '30 minutes' FOR UPDATE SKIP LOCKED LOOP
    SELECT * INTO v_claim FROM public.outreach_email_claims oc WHERE oc.id = r.id;
    UPDATE public.crm_round_emails e
       SET status = CASE WHEN v_claim.sent_at IS NOT NULL THEN 'sent' WHEN v_claim.id IS NOT NULL THEN 'failed' ELSE 'queued' END,
           reason = CASE WHEN v_claim.sent_at IS NULL AND v_claim.id IS NOT NULL THEN 'Gmail may or may not have taken it, so it is not sent again' END,
           sent_at = CASE WHEN v_claim.sent_at IS NOT NULL THEN v_claim.sent_at END, updated_at = p_now
     WHERE e.id = r.id RETURNING * INTO r;
    IF r.status <> 'queued' THEN PERFORM public.crm_round_email_history(r); PERFORM public.crm_round_email_note(r.id); END IF;
  END LOOP;

  FOR r IN SELECT * FROM public.crm_round_emails e WHERE e.status IN ('queued', 'held') AND e.next_try_at <= p_now
            ORDER BY e.created_at LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 20), 100)) * 5 FOR UPDATE SKIP LOCKED LOOP
    EXIT WHEN v_n >= GREATEST(1, LEAST(COALESCE(p_limit, 20), 100));
    v_stop := CASE WHEN r.created_at < now() - interval '5 days' THEN 'expired'
                   ELSE public.crm_round_email_stop(r.record_id, r.created_at, r.park_rounds, r.ends_schedule) END;
    v_step := public.crm_round_email_live_step(r.round);
    IF v_stop IS NULL AND v_step IS NULL THEN v_stop := 'not_live'; END IF;
    IF v_stop IS NOT NULL THEN
      UPDATE public.crm_round_emails e SET status = 'skipped', reason = v_stop, updated_at = p_now WHERE e.id = r.id RETURNING * INTO r;
      PERFORM public.crm_round_email_history(r);
      PERFORM public.crm_round_email_note(r.id);
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    IF public.crm_round_email_window(p_now, r.zone) > p_now THEN
      UPDATE public.crm_round_emails e SET due_at = public.crm_round_email_window(p_now, r.zone), next_try_at = public.crm_round_email_window(p_now, r.zone),
             wait_reason = 'hours', updated_at = p_now WHERE e.id = r.id;
      v_waiting := v_waiting + 1;
      CONTINUE;
    END IF;
    v_card := public.automation_4847_card(r.record_id, 'hosts');
    v_sender := lower(btrim(v_card->>'owner_email'));
    v_szone := COALESCE((SELECT s.time_zone FROM public.outreach_person_settings s WHERE s.email = v_sender), 'Africa/Lagos');
    SELECT count(*) INTO v_sent FROM public.crm_round_emails e
     WHERE e.sender_email = v_sender AND ((e.status = 'sent' AND (e.sent_at AT TIME ZONE v_szone)::date = (p_now AT TIME ZONE v_szone)::date)
                                          OR e.status = 'sending');
    IF v_sent >= v_cap THEN
      UPDATE public.crm_round_emails e
         SET wait_reason = 'cap', next_try_at = public.crm_engine_at(public.crm_4571_working_days_after((p_now AT TIME ZONE v_szone)::date, 1), time '09:00', v_szone),
             updated_at = p_now
       WHERE e.id = r.id;
      v_waiting := v_waiting + 1;
      CONTINUE;
    END IF;
    UPDATE public.crm_round_emails e
       SET status = 'sending', attempts = e.attempts + 1, claimed_at = p_now, sender_email = v_sender, to_email = lower(btrim(v_card->>'email')),
           version = (v_step->>'version')::integer, wait_reason = NULL, updated_at = p_now
     WHERE e.id = r.id;
    v_jobs := v_jobs || jsonb_build_array(jsonb_build_object(
      'id', r.id, 'record_id', r.record_id, 'round', r.round, 'to', lower(btrim(v_card->>'email')), 'sender', v_sender,
      'sender_name', public.ops_name(v_sender), 'step', v_step - 'version' - 'automation_id',
      'card', v_card - 'paused_until' - 'consent' - 'parked'));
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('jobs', v_jobs, 'claimed', v_n, 'skipped_now', v_skipped, 'waiting', v_waiting, 'cap', v_cap);
END $$;
REVOKE ALL ON FUNCTION public.crm_round_emails_claim(integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_round_emails_claim(integer, timestamptz) TO service_role;

-- The runner says how a claimed send went: sent (Gmail took it; the email is logged on the card), held (a blank),
-- retry (Gmail refused it for now: queued again, failed after 3 tries) or failed. History and the round's task follow.
CREATE FUNCTION public.crm_round_email_finish(p_id uuid, p_status text, p_reason text DEFAULT NULL, p_subject text DEFAULT NULL,
                                              p_gmail_id text DEFAULT NULL, p_thread_id text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r public.crm_round_emails; v_was text; v_now timestamptz := clock_timestamp();
BEGIN
  IF p_status NOT IN ('sent', 'held', 'retry', 'failed') THEN
    RAISE EXCEPTION 'invalid_status: sent, held, retry or failed.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO r FROM public.crm_round_emails e WHERE e.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That round email is not here.' USING ERRCODE = 'P0002'; END IF;
  IF r.status <> 'sending' THEN
    RETURN jsonb_build_object('id', r.id, 'status', r.status, 'unchanged', true);   -- settled already: never twice
  END IF;
  v_was := r.status;
  UPDATE public.crm_round_emails e
     SET status = CASE p_status WHEN 'retry' THEN CASE WHEN e.attempts >= 3 THEN 'failed' ELSE 'queued' END ELSE p_status END,
         reason = CASE WHEN p_status = 'sent' THEN NULL ELSE left(COALESCE(NULLIF(btrim(p_reason), ''), CASE p_status WHEN 'held' THEN 'a blank on the card' ELSE 'Gmail refused it' END), 300) END,
         next_try_at = CASE p_status WHEN 'retry' THEN v_now + interval '15 minutes' WHEN 'held' THEN v_now + interval '1 hour' ELSE e.next_try_at END,
         subject = COALESCE(left(p_subject, 300), e.subject),
         gmail_id = CASE WHEN COALESCE(p_gmail_id, '') ~ '^[A-Za-z0-9_-]{1,100}$' THEN p_gmail_id END,
         thread_id = CASE WHEN COALESCE(p_thread_id, '') ~ '^[A-Za-z0-9_-]{1,100}$' THEN p_thread_id END,
         sent_at = CASE WHEN p_status = 'sent' THEN v_now END, updated_at = v_now
   WHERE e.id = p_id RETURNING * INTO r;
  -- A hold writes History once; a retry that is queued again writes nothing yet.
  IF r.status IN ('sent', 'failed') OR (r.status = 'held' AND NOT EXISTS (
       SELECT 1 FROM public.crm_activity a WHERE a.record_id = r.record_id AND a.kind = 'note' AND a.body LIKE format('Round %s email held:%%', r.round)
          AND a.occurred_at >= r.created_at)) THEN
    PERFORM public.crm_round_email_history(r);
  END IF;
  PERFORM public.crm_round_email_note(r.id);
  RETURN jsonb_build_object('id', r.id, 'status', r.status, 'was', v_was);
END $$;
REVOKE ALL ON FUNCTION public.crm_round_email_finish(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_round_email_finish(uuid, text, text, text, text, text) TO service_role;

-- ───────────────────────────── 7. editing and publishing the follow-up emails ─────────────────────────────
-- Copied from 20290114084847_issue_4847_m6_automations.sql; #4847 M43: the call schedule's follow-up emails (trigger
-- call_round) keep their trigger and their six email steps, round_1 to round_6; no second one is made.
CREATE OR REPLACE FUNCTION public.automation_save(p_id uuid, p_name text, p_origin text, p_trigger jsonb, p_filters jsonb, p_flow jsonb,
                                       p_stops jsonb, p_expected_rev integer, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.automations; v_reason text; v_check jsonb; v_stops jsonb; v_pipe text := p_trigger->>'pipeline'; v_id uuid;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  -- #4847 M43: the follow-up emails keep what starts them (a call round with no answer) and their six steps.
  IF p_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.automations x WHERE x.id = p_id AND x.trigger->>'kind' = 'call_round') THEN
    p_trigger := (SELECT x.trigger FROM public.automations x WHERE x.id = p_id);
    p_filters := '{}'::jsonb;
    IF NOT public.crm_round_email_flow_ok(p_flow) THEN
      RAISE EXCEPTION 'round_emails_shape: The follow-up emails are six emails, one per round, from the card''s owner. Change their words, not the steps.'
        USING ERRCODE = '22023';
    END IF;
    IF NOT (p_flow ? 'v') THEN p_flow := p_flow || '{"v": 1}'::jsonb; END IF;
  ELSIF p_trigger->>'kind' = 'call_round' THEN
    RAISE EXCEPTION 'bad_trigger: The call schedule already has its follow-up emails. Open them in Automations.' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_trigger->>'kind', '') NOT IN ('stage_entered','grade_set','call_outcome','call_round')
     OR (p_trigger->>'kind' = 'stage_entered' AND (v_pipe NOT IN ('hosts','creators')
         OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.crm_pipeline_def(v_pipe)->'stages') st WHERE st->>'id' = p_trigger->>'stage')))
     OR (p_trigger->>'kind' = 'grade_set' AND COALESCE(p_trigger->>'grade', '') NOT IN ('A','B','C'))
     OR (p_trigger->>'kind' = 'call_outcome' AND COALESCE(p_trigger->>'outcome', '') NOT IN
         ('no_answer','call_back','spoke_follow_up','wrong_number','not_interested','demo_booked')) THEN
    RAISE EXCEPTION 'bad_trigger: Pick what starts it: a stage, a grade or a call outcome.' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_origin, 'pipeline') NOT IN ('pipeline','grading') THEN
    RAISE EXCEPTION 'bad_origin: Form automations are edited in the form; system ones only change words and timing.' USING ERRCODE = '22023';
  END IF;
  v_check := public.automation_validate_flow(p_flow, v_pipe);
  IF NOT (v_check->>'ok')::boolean THEN
    RAISE EXCEPTION 'invalid_flow' USING ERRCODE = '22023', DETAIL = (v_check->'errors')::text;
  END IF;
  v_stops := jsonb_build_object('booked', COALESCE(p_stops->'booked' <> 'false'::jsonb, true),
                                'replied', COALESCE(p_stops->'replied' <> 'false'::jsonb, true), 'unsub', true,
                                'stage', COALESCE(p_stops->'stage' <> 'false'::jsonb, true));
  IF p_id IS NULL THEN
    INSERT INTO public.automations (form_id, enabled, draft, draft_rev, updated_by, name, origin, trigger, filters, stops)
    VALUES (NULL, false, p_flow, 1, auth.uid(), btrim(p_name), COALESCE(p_origin, 'pipeline'), p_trigger, COALESCE(p_filters, '{}'::jsonb), v_stops)
    RETURNING id INTO v_id;
  ELSE
    SELECT * INTO a FROM public.automations x WHERE x.id = p_id FOR UPDATE;
    IF NOT FOUND OR a.origin NOT IN ('pipeline','grading') THEN
      RAISE EXCEPTION 'automation_not_found: That automation is not a pipeline or grading automation.' USING ERRCODE = 'P0002';
    END IF;
    IF a.draft_rev <> p_expected_rev THEN RAISE EXCEPTION 'automation_draft_conflict' USING ERRCODE = 'PT409'; END IF;
    UPDATE public.automations SET name = btrim(p_name), origin = COALESCE(p_origin, a.origin), trigger = p_trigger,
           filters = COALESCE(p_filters, '{}'::jsonb), draft = p_flow, stops = v_stops, draft_rev = draft_rev + 1,
           updated_by = auth.uid(), updated_at = now()
     WHERE id = p_id;
    v_id := p_id;
  END IF;
  PERFORM public.crm_4847_audit(v.actor_email, 'automation.save', 'automation', v_id::text,
    jsonb_build_object('name', p_name, 'trigger', p_trigger), v_reason);
  RETURN jsonb_build_object('id', v_id, 'draft_rev', (SELECT draft_rev FROM public.automations WHERE id = v_id));
END;
$$;
REVOKE ALL ON FUNCTION public.automation_save(uuid, text, text, jsonb, jsonb, jsonb, jsonb, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_save(uuid, text, text, jsonb, jsonb, jsonb, jsonb, integer, text) TO authenticated, service_role;

-- Saving makes a version: cards already in it keep what they were sent and get
-- new steps from their next step (S23.12, today's rule).
-- Copied from 20290114084847_issue_4847_m6_automations.sql; #4847 M43: publishing the call schedule's follow-up
-- emails is the approval: it switches them on (they ship as a draft that is not live).
CREATE OR REPLACE FUNCTION public.automation_publish(p_id uuid, p_expected_rev integer, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.automations; v_reason text; v_check jsonb; v_ver integer;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO a FROM public.automations x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND OR a.origin NOT IN ('pipeline','grading') THEN
    RAISE EXCEPTION 'automation_not_found: That automation is not a pipeline or grading automation.' USING ERRCODE = 'P0002';
  END IF;
  IF a.draft_rev <> p_expected_rev THEN RAISE EXCEPTION 'automation_draft_conflict' USING ERRCODE = 'PT409'; END IF;
  v_check := public.automation_validate_flow(a.draft, a.trigger->>'pipeline');
  IF NOT (v_check->>'ok')::boolean THEN
    RAISE EXCEPTION 'invalid_flow' USING ERRCODE = '22023', DETAIL = (v_check->'errors')::text;
  END IF;
  IF a.trigger->>'kind' = 'call_round' AND NOT public.crm_round_email_flow_ok(a.draft) THEN
    RAISE EXCEPTION 'round_emails_shape: The follow-up emails are six emails, one per round, from the card''s owner.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(max(fv.version), 0) + 1 INTO v_ver FROM public.form_automation_versions fv WHERE fv.automation_id = a.id;
  INSERT INTO public.form_automation_versions (form_id, version, flow, stops, published_by, automation_id, reason)
  VALUES (NULL, v_ver, a.draft, a.stops, auth.uid(), a.id, v_reason);
  UPDATE public.automations SET live_version = v_ver, updated_by = auth.uid(), updated_at = now(),
         enabled = CASE WHEN a.trigger->>'kind' = 'call_round' THEN true ELSE enabled END   -- #4847 M43
   WHERE id = a.id;
  PERFORM public.crm_4847_audit(v.actor_email, 'automation.publish', 'automation', a.id::text, jsonb_build_object('version', v_ver), v_reason);
  RETURN jsonb_build_object('version', v_ver,
    'active_runs', (SELECT count(*) FROM public.form_automation_runs r WHERE r.automation_id = a.id AND r.status = 'active'));
END;
$$;
REVOKE ALL ON FUNCTION public.automation_publish(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_publish(uuid, integer, text) TO authenticated, service_role;

-- ───────────────────────────── 8. Work › Settings › Call schedule ─────────────────────────────
-- Copied from 20290115214847_issue_4847_m42_call_schedule_escalation.sql; #4847 M43: follow_up (the call schedule's
-- follow-up emails: waiting for approval or on, and what they did today) replaces round_emails.
CREATE OR REPLACE FUNCTION public.crm_call_schedule_get() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; cfg jsonb := public.crm_call_schedule_cfg(); v_tomorrow date := public.crm_4571_working_days_after((now() AT TIME ZONE 'Africa/Lagos')::date, 1);
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object(
    'config', cfg || jsonb_build_object('lead_name', CASE WHEN cfg->>'lead' IS NOT NULL THEN public.ops_name(cfg->>'lead') END,
                                        'off_by_name', CASE WHEN cfg->>'off_by' IS NOT NULL THEN public.ops_name(cfg->>'off_by') END),
    'team', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', e, 'name', public.ops_name(e), 'lead', e = cfg->>'lead') ORDER BY e = cfg->>'lead' DESC, public.ops_name(e))
                        FROM jsonb_array_elements_text(COALESCE(cfg->'team', '[]')) e), '[]'::jsonb),
    'can_edit', v.via IS NULL AND (public.admin_team_role() IN ('owner', 'admin') OR v.actor_email = cfg->>'lead'),
    'runner_on', COALESCE((SELECT (s.value->>'on')::boolean FROM public.ops_settings s WHERE s.key = 'outreach_runner'), false),
    'nightly', (SELECT jsonb_build_object('at', x.started_at, 'dry_run', x.dry_run, 'counts', x.counts, 'summary', x.summary, 'error', x.error)
                  FROM public.crm_cadence_sweep_runs x ORDER BY x.started_at DESC LIMIT 1),
    'runner', (SELECT jsonb_build_object('at', x.started_at, 'counts', x.counts, 'error', x.error)
                 FROM public.crm_engine_runs x WHERE x.kind = 'sweep' ORDER BY x.started_at DESC LIMIT 1),
    'escalate', (SELECT jsonb_build_object('at', x.started_at, 'counts', x.counts)
                   FROM public.crm_engine_runs x WHERE x.kind = 'escalate' ORDER BY x.started_at DESC LIMIT 1),
    'follow_up', (SELECT jsonb_build_object('id', a.id, 'name', a.name, 'status', a.status, 'on', a.enabled AND a.status IN ('on', 'failing'),
                            'live_version', a.live_version, 'draft_rev', a.draft_rev,
                            'waiting_approval', a.live_version IS NULL OR (NOT a.enabled AND a.status = 'draft'),
                            'sent_today', (SELECT count(*) FROM public.crm_round_emails e WHERE e.status = 'sent'
                                             AND (e.sent_at AT TIME ZONE 'Africa/Lagos')::date = (now() AT TIME ZONE 'Africa/Lagos')::date),
                            'waiting', (SELECT count(*) FROM public.crm_round_emails e WHERE e.status IN ('queued', 'sending')),
                            'held', (SELECT count(*) FROM public.crm_round_emails e WHERE e.status = 'held'),
                            'cap', COALESCE((cfg->>'email_cap')::integer, 40))
                    FROM public.automations a WHERE a.trigger->>'kind' = 'call_round' LIMIT 1),
    'tomorrow', jsonb_build_object('day', v_tomorrow,
      'people', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', t.owner_email, 'name', COALESCE(public.ops_name(t.owner_email), 'No owner'),
                                   'count', t.n, 'rounds', t.rounds) ORDER BY t.owner_email NULLS LAST)
                            FROM (SELECT n.owner_email, count(*) AS n,
                                         (SELECT jsonb_object_agg(k.r, k.c) FROM (SELECT (n2.meta->>'round') AS r, count(*) AS c FROM public.crm_next_actions n2
                                            WHERE n2.action = 'call_round' AND n2.owner_email IS NOT DISTINCT FROM n.owner_email
                                              AND (n2.due_at AT TIME ZONE n2.zone)::date = v_tomorrow GROUP BY 1) k) AS rounds
                                    FROM public.crm_next_actions n
                                   WHERE n.action IN ('call_round', 'assign') AND (n.due_at AT TIME ZONE n.zone)::date = v_tomorrow
                                   GROUP BY n.owner_email) t), '[]'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION public.crm_call_schedule_get() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_call_schedule_get() TO authenticated, service_role;

-- Copied from 20290115214847_issue_4847_m42_call_schedule_escalation.sql; #4847 M43: email_cap (round emails a day
-- from each sender, 5 to 200).
CREATE OR REPLACE FUNCTION public.crm_call_schedule_set(p_patch jsonb, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record; v_before jsonb := public.crm_call_schedule_cfg(); v_after jsonb; k text; v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_team jsonb; v_lead text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF NOT (public.admin_team_role() IN ('owner', 'admin') OR v.actor_email = v_before->>'lead') THEN
    RAISE EXCEPTION 'forbidden: Only the owner, an admin or the team lead can change the call schedule.' USING ERRCODE = '42501';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'invalid_setting: Nothing to change.' USING ERRCODE = '22023';
  END IF;
  FOR k IN SELECT jsonb_object_keys(p_patch) LOOP
    IF k NOT IN ('on', 'tasks_on', 'rounds', 'gap_days', 'park_days', 'daily_calls', 'lead', 'team', 'email_cap') THEN
      RAISE EXCEPTION 'invalid_setting: % is not a call schedule setting.', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF p_patch ? 'rounds' AND (p_patch->>'rounds')::integer NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'invalid_setting: Rounds are 1 to 10.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'gap_days' AND (p_patch->>'gap_days')::integer NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'invalid_setting: The gap is 1 to 5 working days.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'park_days' AND (p_patch->>'park_days')::integer NOT BETWEEN 15 AND 120 THEN RAISE EXCEPTION 'invalid_setting: Park is 15 to 120 days.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'email_cap' AND (p_patch->>'email_cap')::integer NOT BETWEEN 5 AND 200 THEN RAISE EXCEPTION 'invalid_setting: Round emails a day are 5 to 200 per sender.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'daily_calls' AND (p_patch->>'daily_calls')::integer NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'invalid_setting: Daily calls are 1 to 60.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'team' THEN
    IF jsonb_typeof(p_patch->'team') <> 'array' OR jsonb_array_length(p_patch->'team') NOT BETWEEN 1 AND 20
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_patch->'team') e
                   WHERE NOT public.crm_engine_on_team(e)) THEN
      RAISE EXCEPTION 'invalid_setting: The team is 1 to 20 people on the Admin team.' USING ERRCODE = '22023';
    END IF;
    v_team := (SELECT jsonb_agg(DISTINCT lower(btrim(e))) FROM jsonb_array_elements_text(p_patch->'team') e);
  END IF;
  IF p_patch ? 'lead' AND jsonb_typeof(p_patch->'lead') <> 'null' THEN
    v_lead := lower(btrim(p_patch->>'lead'));
    IF NOT public.crm_engine_on_team(v_lead) THEN
      RAISE EXCEPTION 'invalid_setting: The lead is someone on the Admin team.' USING ERRCODE = '22023';
    END IF;
  END IF;
  -- Turning the schedule (or tasks) off asks why.
  IF ((p_patch ? 'on' AND NOT (p_patch->>'on')::boolean AND COALESCE((v_before->>'on')::boolean, false))
      OR (p_patch ? 'tasks_on' AND NOT (p_patch->>'tasks_on')::boolean AND COALESCE((v_before->>'tasks_on')::boolean, false)))
     AND (v_reason IS NULL OR char_length(v_reason) < 3) THEN
    RAISE EXCEPTION 'reason_required: Say why you are turning it off (the team sees it).' USING ERRCODE = '22023';
  END IF;
  v_after := (v_before - 'team') || (p_patch - 'team' - 'lead')
             || CASE WHEN p_patch ? 'lead' THEN jsonb_build_object('lead', v_lead) ELSE '{}'::jsonb END;
  IF p_patch ? 'on' AND NOT (p_patch->>'on')::boolean THEN
    v_after := v_after || jsonb_build_object('off_reason', v_reason, 'off_by', v.actor_email, 'off_at', now());
  ELSIF p_patch ? 'on' AND (p_patch->>'on')::boolean THEN
    v_after := v_after || jsonb_build_object('off_reason', NULL, 'off_by', NULL, 'off_at', NULL);
  END IF;
  INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('call_schedule', v_after, v.actor_email)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
  -- The nightly sweep follows the switch (and the team); its cron job exists only while it is on.
  IF v_team IS NOT NULL THEN
    INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('cadence_sweep', jsonb_build_object('mode', 'off', 'team', v_team), v.actor_email)
    ON CONFLICT (key) DO UPDATE SET value = public.ops_settings.value || jsonb_build_object('team', v_team), updated_by = EXCLUDED.updated_by, updated_at = now();
  END IF;
  IF p_patch ? 'on' THEN
    INSERT INTO public.ops_settings (key, value, updated_by)
    VALUES ('cadence_sweep', jsonb_build_object('mode', CASE WHEN (v_after->>'on')::boolean THEN 'apply' ELSE 'off' END), v.actor_email)
    ON CONFLICT (key) DO UPDATE SET value = public.ops_settings.value || jsonb_build_object('mode', CASE WHEN (v_after->>'on')::boolean THEN 'apply' ELSE 'off' END),
           updated_by = EXCLUDED.updated_by, updated_at = now();
    IF to_regnamespace('cron') IS NOT NULL THEN
      IF NOT (v_after->>'on')::boolean THEN
        PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'issue_4571_crm_cadence_sweep';
      ELSIF NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = 'issue_4571_crm_cadence_sweep') THEN
        PERFORM cron.schedule('issue_4571_crm_cadence_sweep', '0 20 * * 1-5', 'SELECT public.crm_cadence_sweep_cron()');
      END IF;
    END IF;
  END IF;
  PERFORM public.ops_log_write(v.actor_email, NULL, 'setting_changed', 'info', NULL, NULL, NULL,
    left(format('%s changed the call schedule%s.', public.ops_name(v.actor_email), COALESCE(': ' || v_reason, '')), 500),
    jsonb_build_object('key', 'call_schedule', 'before', v_before, 'after', v_after));
  -- Turning on dates the undated rounds now and re-works every card's action.
  IF p_patch ? 'on' AND (p_patch->>'on')::boolean AND NOT COALESCE((v_before->>'on')::boolean, false) THEN
    PERFORM public.crm_call_schedule_plan(false);
  END IF;
  RETURN public.crm_call_schedule_get();
END $$;
REVOKE ALL ON FUNCTION public.crm_call_schedule_set(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_call_schedule_set(jsonb, text) TO authenticated, service_role;

-- ───────────────────────────── 11. bookings move cards to Demo booked ─────────────────────────────
-- A booking linked to a host card before Demo booked moves it there (through the proof guard, History says how it
-- was linked), and the stage it came from is kept so an unlink can put it back.
CREATE FUNCTION public.crm_engine_book_move(p_record uuid, p_booking uuid, p_source text, p_actor text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.crm_records; v_who text := COALESCE(public.ops_name(p_actor), 'Someone'); v_proof text;
BEGIN
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL AND r.archived_at IS NULL;
  IF NOT FOUND OR c.pipeline <> 'hosts' OR c.stage NOT IN ('prospect', 'contacted', 'replied') THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.book_call_leads k WHERE k.id = p_booking AND k.status IN ('booked', 'moved')) THEN RETURN false; END IF;
  v_proof := CASE p_source
    WHEN 'card_link' THEN 'they booked a demo through the card''s scheduler link'
    WHEN 'confirmed_suggestion' THEN format('%s linked their booked demo (the same email or phone)', v_who)
    WHEN 'picked' THEN format('%s linked a booked demo to the card', v_who)
    WHEN 'created_from_booking' THEN 'the card was made from their booked demo'
    ELSE 'a booked demo was linked to the card' END;
  IF NOT public.crm_engine_move(p_record, ARRAY['prospect', 'contacted', 'replied'], 'meeting', v_proof, CASE WHEN p_source = 'card_link' THEN NULL ELSE p_actor END) THEN
    RETURN false;
  END IF;
  INSERT INTO public.crm_booking_moves (booking_id, record_id, from_stage, to_stage, link_source)
  VALUES (p_booking, p_record, c.stage, 'meeting', p_source)
  ON CONFLICT (booking_id, record_id) WHERE undone_at IS NULL DO NOTHING;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_book_move(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;

-- The booking that moved the card to Demo booked is going: the card goes back to where it was (Replied is legacy:
-- Reaching out), with History. It stays when another booked demo holds the stage, or when it has moved on since.
-- Answers what happened: stage_back, another_demo, moved_on, or none (this booking moved nothing).
CREATE FUNCTION public.crm_booking_move_undo(p_record uuid, p_booking uuid, p_why text, p_actor text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  m public.crm_booking_moves; c public.crm_records; v_to text; v_now timestamptz := clock_timestamp();
  v_guard text := COALESCE(current_setting('mingla.engine_sync', true), '');
BEGIN
  SELECT * INTO m FROM public.crm_booking_moves x WHERE x.booking_id = p_booking AND x.record_id = p_record AND x.undone_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record FOR UPDATE;
  IF c.stage IS DISTINCT FROM m.to_stage THEN
    UPDATE public.crm_booking_moves x SET undone_at = v_now, undone_how = 'moved_on', undone_by = p_actor WHERE x.id = m.id;
    RETURN 'moved_on';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
              WHERE d.record_id = p_record AND d.booking_id <> p_booking AND k.status IN ('booked', 'moved')) THEN
    UPDATE public.crm_booking_moves x SET undone_at = v_now, undone_how = 'another_demo', undone_by = p_actor WHERE x.id = m.id;
    RETURN 'another_demo';
  END IF;
  v_to := CASE WHEN m.from_stage IN ('prospect', 'contacted') THEN m.from_stage ELSE 'contacted' END;
  -- The action is re-worked once, after the move and its History line are both in.
  PERFORM set_config('mingla.engine_sync', v_guard || ',' || p_record::text, true);
  UPDATE public.crm_records SET stage = v_to, stage_reason = NULL, updated_by = COALESCE(p_actor, 'system'), updated_at = v_now WHERE id = p_record;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
  VALUES (p_record, 'stage_move', p_actor, CASE WHEN p_actor IS NULL THEN 'system' END,
          left(format('Back to %s: %s (that booking had moved the card to Demo booked).', public.crm_stage_def('hosts', v_to)->>'label', p_why), 4000),
          m.to_stage, v_to, v_now, v_now, 'hosts');
  UPDATE public.crm_booking_moves x SET undone_at = v_now, undone_how = 'stage_back', undone_by = p_actor WHERE x.id = m.id;
  PERFORM set_config('mingla.engine_sync', v_guard, true);
  PERFORM public.crm_engine_touch(p_record);
  RETURN 'stage_back';
END $$;
REVOKE ALL ON FUNCTION public.crm_booking_move_undo(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;

-- Copied from 20290115204847_issue_4847_m41_next_action_engine.sql; #4847 M43: every link (not only the card's
-- scheduler link) moves a card before Demo booked there; a demo removed outside an unlink puts back the stage it
-- moved. A merge or its undo moving demos between cards keeps its own stage rule (crm_record_unmerge).
CREATE OR REPLACE FUNCTION public.crm_zz_next_action_on_demo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_who text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    BEGIN
      PERFORM public.crm_booking_move_undo(OLD.record_id, OLD.booking_id, 'the booked demo was removed from the card', NULL);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'booking move not undone for %: %', OLD.record_id, SQLERRM;
    END;
    PERFORM public.crm_engine_touch(OLD.record_id);
    RETURN NULL;
  END IF;
  v_who := COALESCE(public.ops_name(NEW.outcome_by), 'someone');
  IF NEW.outcome IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.outcome END) THEN
    IF NEW.outcome IN ('yes', 'not_now') THEN
      PERFORM public.crm_engine_move(NEW.record_id, ARRAY['prospect','contacted','replied','meeting'], 'demo_held',
        format('%s logged the demo as held (%s)', v_who, CASE NEW.outcome WHEN 'yes' THEN 'they want to go ahead' ELSE 'not now' END), NEW.outcome_by);
    ELSIF NEW.outcome = 'no_show' THEN
      PERFORM public.crm_engine_move(NEW.record_id, ARRAY['meeting'], 'contacted', format('%s logged that they did not come to the demo; rebook it', v_who), NEW.outcome_by);
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    -- #4847 M43: any booking linked to the card is the proof (its scheduler link, a suggestion, the inbox, by hand).
    PERFORM public.crm_engine_book_move(NEW.record_id, NEW.booking_id, NEW.link_source, NEW.linked_by);
  END IF;
  PERFORM public.crm_engine_touch(NEW.record_id);
  IF TG_OP = 'UPDATE' AND OLD.record_id IS DISTINCT FROM NEW.record_id THEN PERFORM public.crm_engine_touch(OLD.record_id); END IF;
  RETURN NULL;
END $$;

-- Copied from 20290115204847_issue_4847_m41_next_action_engine.sql; #4847 M43: a linked booking that is on again (it
-- was cancelled or declined, now booked or moved) moves a card before Demo booked, like a new link.
CREATE OR REPLACE FUNCTION public.crm_zz_next_action_on_booking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  FOR v IN SELECT d.record_id, d.link_source, d.linked_by FROM public.crm_record_demos d WHERE d.booking_id = NEW.id LOOP
    IF NEW.status IN ('booked', 'moved') AND OLD.status NOT IN ('booked', 'moved') THEN
      PERFORM public.crm_engine_book_move(v.record_id, NEW.id, v.link_source, v.linked_by);
    END IF;
    PERFORM public.crm_engine_touch(v.record_id);
  END LOOP;
  RETURN NULL;
END $$;

-- ───────────────────────────── 9. the engine: Call booked ─────────────────────────────
-- Copied from 20290115204847_issue_4847_m41_next_action_engine.sql; #4847 M43: a card at Demo held or later with a
-- booking linked has "Call booked" at the booking time (until the call's outcome is logged); "Move to Demo booked"
-- stays only for a booking the proof guard would not let move the card.
CREATE OR REPLACE FUNCTION public.crm_next_action_compute(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c public.crm_records; x public.crm_record_pipelines; cfg jsonb := public.crm_call_schedule_cfg();
  v_zone text; v_now timestamptz := now(); v_owner text; v_since timestamptz; v_rounds integer; v_round integer;
  a public.crm_alerts; d record; t public.crm_upload_tokens; v_applied timestamptz; v_due timestamptz; v_called boolean;
  v_in timestamptz; w public.ops_work_cards; v_call_day integer; v_last_sale timestamptz;
  v_out jsonb; v_title text; v_cb_id uuid; v_cb_at timestamptz;
BEGIN
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record;
  IF NOT FOUND OR c.deleted_at IS NOT NULL OR c.archived_at IS NOT NULL OR c.merged_into_id IS NOT NULL THEN RETURN NULL; END IF;
  SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = p_record AND p.pipeline = 'hosts';
  IF NOT FOUND OR x.stage IN ('lost', 'passed') THEN RETURN NULL; END IF;
  v_zone := public.crm_engine_zone(p_record);
  v_since := public.crm_engine_stage_since(p_record, x.stage);
  -- The stage changed in this very write and its History line is not in yet: it started now.
  IF EXISTS (SELECT 1 FROM public.crm_next_actions n WHERE n.record_id = p_record AND n.stage IS DISTINCT FROM x.stage) THEN
    v_since := GREATEST(v_since, now());
  END IF;
  v_owner := (SELECT o.owner_email FROM public.crm_record_owners o
               WHERE o.record_id = p_record AND COALESCE(o.pipeline, c.pipeline) = 'hosts'
               ORDER BY o.is_main DESC, o.added_at LIMIT 1);

  IF x.parked_until IS NOT NULL THEN
    RETURN jsonb_build_object('action', 'parked', 'key', 'parked:' || x.parked_until, 'title', 'Parked until ' || to_char(x.parked_until, 'FMDD Mon'),
      'verb', 'unpark', 'due_at', NULL, 'owner', v_owner, 'make', false,
      'closes', CASE WHEN x.park_rounds <= 1 THEN 'No action while parked. The card comes back by itself with one more round.'
                     ELSE 'No action while parked. The card comes back by itself.' END,
      'meta', jsonb_build_object('until', x.parked_until, 'reason', x.parked_reason, 'one_more_round', x.park_rounds <= 1));
  END IF;

  IF v_owner IS NULL THEN
    -- A card made in this very write gets its owners next (crm_record_create_core): no card for a moment's gap.
    RETURN jsonb_build_object('action', 'assign', 'key', 'assign', 'title', 'Assign it', 'verb', 'pick_up', 'due_at', NULL, 'due_now', true,
      'owner', NULL, 'make', c.created_at < now(), 'closes', 'Closes when someone owns the card.', 'meta', '{}'::jsonb);
  END IF;

  -- An open alert is the action while it is open (They replied, Missed call, Call promise, Setup review,
  -- the day-10 setup call, Answers gone stale). A-lead, grade and back-from-park alerts are the call round.
  SELECT * INTO a FROM public.crm_alerts al
   WHERE al.record_id = p_record AND al.pipeline = 'hosts' AND al.cleared_at IS NULL
     AND al.kind NOT IN ('a_lead', 'grade', 'park_return', 'demo_step')
   ORDER BY al.due_by NULLS LAST, al.created_at LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('action', 'alert', 'key', 'alert:' || a.id, 'title', a.title,
      'verb', COALESCE(a.meta->>'verb', CASE a.kind WHEN 'follow_up' THEN 'reply' WHEN 'missed_wa_call' THEN 'call'
                                                    WHEN 'answer_stale' THEN 'ask_again' ELSE 'open' END),
      'due_at', COALESCE(a.due_by, a.created_at), 'owner', v_owner, 'make', true,
      'closes', CASE a.kind WHEN 'follow_up' THEN 'Closes when you answer them (a message or a call logged).'
                            WHEN 'missed_wa_call' THEN 'Closes when you call them back or message them.'
                            ELSE 'Closes when it is done.' END,
      'meta', jsonb_build_object('alert_id', a.id, 'alert_kind', a.kind) || (a.meta - 'told'));
  END IF;

  SELECT * INTO d FROM public.crm_engine_demo(p_record);

  -- #4847 M43: a card at Demo held or later never moves back. A booking linked to it is a booked call (a check-in or
  -- support call) at its time, until the call's outcome is logged (a call logged from 2 hours before it, or the
  -- booking's outcome). A booking from before the card reached its stage counts only if it was linked since.
  IF x.stage IN ('demo_held', 'setup', 'onboarded', 'live', 'first_sale', 'selling') THEN
    SELECT k.id, k.call_at INTO v_cb_id, v_cb_at
      FROM public.crm_record_demos d2 JOIN public.book_call_leads k ON k.id = d2.booking_id
     WHERE d2.record_id = p_record AND k.status IN ('booked', 'moved') AND d2.outcome IS NULL
       AND (k.call_at >= v_since OR d2.linked_at >= v_since)
       AND NOT EXISTS (SELECT 1 FROM public.crm_activity t4 WHERE t4.record_id = p_record AND t4.kind = 'touch' AND t4.call_outcome IS NOT NULL
                         AND t4.occurred_at >= GREATEST(d2.linked_at, k.call_at - interval '2 hours'))
     ORDER BY k.call_at LIMIT 1;
    IF v_cb_id IS NOT NULL THEN
      RETURN jsonb_build_object('action', 'call_booked', 'key', 'call_booked:' || v_cb_id, 'title', 'Call booked · ' || public.crm_engine_when(v_cb_at, v_zone),
        'verb', 'call', 'due_at', v_cb_at, 'owner', v_owner, 'make', true,
        'closes', 'Closes when the call''s outcome is logged.', 'meta', jsonb_build_object('booking_id', v_cb_id, 'call_at', v_cb_at));
    END IF;
  END IF;

  -- A booking linked to a card below Demo booked moves it by itself (#4847 M43). It is still here only when the
  -- proof guard would not let it move (History says what it needs): the owner moves it.
  IF x.stage IN ('prospect', 'contacted', 'replied') AND d.booking_id IS NOT NULL AND d.outcome IS NULL AND d.call_at > v_now THEN
    RETURN jsonb_build_object('action', 'move_to_demo', 'key', 'move_to_demo:' || d.booking_id, 'title', 'Move to Demo booked · the booking could not move it',
      'verb', 'open', 'due_at', NULL, 'due_now', true, 'owner', v_owner, 'make', true,
      'closes', 'Closes when the card is in Demo booked. History says what it needs first.', 'meta', jsonb_build_object('booking_id', d.booking_id, 'call_at', d.call_at));
  END IF;

  IF x.stage IN ('prospect', 'contacted') THEN
    -- A demo they missed: rebook it.
    IF d.booking_id IS NOT NULL AND d.outcome = 'no_show' THEN
      RETURN jsonb_build_object('action', 'rebook', 'key', 'rebook:' || d.booking_id, 'title', 'Rebook the demo · they did not come',
        'verb', 'reply', 'due_at', public.crm_engine_wd_after(COALESCE(d.outcome_at, v_now), 1, v_zone), 'owner', v_owner, 'make', true,
        'closes', 'Closes when a new demo is booked.', 'meta', jsonb_build_object('booking_id', d.booking_id));
    END IF;
    v_rounds := CASE WHEN x.park_rounds >= 1 THEN 1 ELSE GREATEST(1, COALESCE((cfg->>'rounds')::integer, 6)) END;
    IF x.call_tries >= v_rounds THEN
      RETURN jsonb_build_object('action', 'decide', 'key', 'decide:' || x.park_rounds, 'title',
          CASE WHEN x.park_rounds >= 1 THEN 'Schedule finished: park again or mark Lost' ELSE 'No answer after every round: park them' END,
        'verb', 'open', 'due_at', NULL, 'due_now', true, 'owner', v_owner, 'make', true,
        'closes', 'Closes when the card is parked or moved. Lost only by hand, with a reason.', 'meta', jsonb_build_object('park_rounds', x.park_rounds));
    END IF;
    v_round := x.call_tries + 1;
    v_called := EXISTS (SELECT 1 FROM public.crm_activity t2 WHERE t2.record_id = p_record AND t2.kind = 'touch'
                          AND t2.direction = 'outbound' AND t2.channel = 'phone');
    v_due := CASE WHEN c.pipeline = 'hosts' AND c.due_on IS NOT NULL THEN public.crm_engine_at(c.due_on, time '17:00', v_zone) END;
    IF x.grade = 'A' AND NOT v_called AND x.park_rounds = 0 THEN
      v_due := LEAST(COALESCE(v_due, 'infinity'::timestamptz), GREATEST(x.joined_at, v_since) + interval '1 hour');
    END IF;
    v_title := format('Call round %s of %s', v_round, v_rounds)
      || CASE WHEN x.grade IS NULL THEN ' · grade first' WHEN x.park_rounds >= 1 THEN ' · back from park'
              WHEN x.grade = 'A' AND NOT v_called THEN ' · new A-lead' ELSE '' END;
    RETURN jsonb_build_object('action', 'call_round', 'key', format('call_round:%s:%s', x.park_rounds, v_round), 'title', v_title,
      'verb', CASE WHEN x.grade IS NULL THEN 'grade' ELSE 'call' END, 'due_at', v_due, 'owner', v_owner, 'make', true,
      'closes', 'Closes when a call is logged (any outcome). The round email goes by itself after no answer.',
      'meta', jsonb_build_object('round', v_round, 'of', v_rounds, 'grade', x.grade, 'park_rounds', x.park_rounds));
  END IF;

  IF x.stage = 'replied' THEN
    v_in := GREATEST(
      (SELECT max(t3.occurred_at) FROM public.crm_activity t3 WHERE t3.record_id = p_record AND t3.kind = 'touch' AND t3.direction = 'inbound'),
      (SELECT max(e.sent_at) FROM public.crm_email_log e WHERE e.record_id = p_record AND e.direction = 'inbound'));
    RETURN jsonb_build_object('action', 'answer', 'key', 'answer', 'title', 'Answer them and book the demo', 'verb', 'reply',
      'due_at', public.crm_engine_wd_after(GREATEST(COALESCE(v_in, v_since), v_since), 1, v_zone), 'owner', v_owner, 'make', true,
      'closes', 'Closes when a demo is booked, or the card is parked.', 'meta', '{}'::jsonb);
  END IF;

  IF x.stage = 'meeting' AND (d.booking_id IS NULL OR d.outcome IS NULL OR d.outcome = 'rescheduled') THEN
    IF d.booking_id IS NULL OR d.outcome = 'rescheduled' THEN
      RETURN jsonb_build_object('action', 'link_demo', 'key', 'link_demo', 'title', 'Book the demo or link the booking', 'verb', 'open',
        'due_at', NULL, 'due_now', true, 'owner', v_owner, 'make', true, 'closes', 'Closes when a booking is linked to the card.', 'meta', '{}'::jsonb);
    END IF;
    IF d.call_at <= v_now THEN
      RETURN jsonb_build_object('action', 'log_demo', 'key', 'log_demo:' || d.booking_id, 'title', 'Log how the demo went', 'verb', 'set_outcome',
        'due_at', d.call_at + interval '2 hours', 'owner', v_owner, 'make', true,
        'closes', 'Closes when the demo outcome is set. Held moves the card to Demo held.',
        'meta', jsonb_build_object('booking_id', d.booking_id, 'call_at', d.call_at));
    END IF;
    -- The demo's own Work card (#4640 Confirm / Reconfirm) is the task: never doubled.
    SELECT w2.* INTO w FROM public.booking_work_actions b JOIN public.ops_work_cards w2 ON w2.id = b.card_id
     WHERE b.booking_id = d.booking_id AND w2.status <> 'done' AND w2.archived_at IS NULL
     ORDER BY b.due_at LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('action', 'demo_task', 'key', 'demo_task:' || w.id, 'title', w.title, 'verb', 'confirm_demo',
        'due_at', CASE WHEN w.title ILIKE 'Reconfirm%' THEN d.call_at - interval '1 hour'
                       ELSE LEAST(d.call_at, public.crm_engine_at(w.due_on, time '17:00', v_zone)) END,
        'owner', v_owner, 'make', false, 'card_id', w.id,
        'closes', 'Closes when a touch is logged or sent.', 'meta', jsonb_build_object('booking_id', d.booking_id, 'call_at', d.call_at));
    END IF;
    RETURN jsonb_build_object('action', 'hold_demo', 'key', 'hold_demo:' || d.booking_id, 'title', 'Hold the demo', 'verb', 'open',
      'due_at', d.call_at, 'owner', v_owner, 'make', false, 'closes', 'Then log how it went.',
      'meta', jsonb_build_object('booking_id', d.booking_id, 'call_at', d.call_at));
  END IF;

  IF x.stage IN ('meeting', 'demo_held') AND d.outcome = 'no_show' THEN
    RETURN jsonb_build_object('action', 'rebook', 'key', 'rebook:' || d.booking_id, 'title', 'Rebook the demo · they did not come',
      'verb', 'reply', 'due_at', public.crm_engine_wd_after(COALESCE(d.outcome_at, v_now), 1, v_zone), 'owner', v_owner, 'make', true,
      'closes', 'Closes when a new demo is booked.', 'meta', jsonb_build_object('booking_id', d.booking_id));
  END IF;

  IF x.stage IN ('meeting', 'demo_held') AND d.outcome = 'not_now' THEN
    RETURN jsonb_build_object('action', 'not_now', 'key', 'not_now:' || d.booking_id, 'title', 'They said not now: follow up or park',
      'verb', 'open', 'due_at', public.crm_engine_wd_after(COALESCE(d.outcome_at, v_now), 1, v_zone), 'owner', v_owner, 'make', true,
      'closes', 'Closes when the card is parked or moves on.', 'meta', jsonb_build_object('booking_id', d.booking_id));
  END IF;

  IF x.stage IN ('meeting', 'demo_held', 'setup', 'onboarded') THEN
    SELECT max(s.applied_at) INTO v_applied FROM public.setup_applies s WHERE s.record_id = p_record AND s.undone_at IS NULL;
    IF v_applied IS NOT NULL OR x.stage = 'onboarded' THEN
      RETURN jsonb_build_object('action', 'first_event', 'key', 'first_event', 'title', 'Get the first event live', 'verb', 'open',
        'due_at', COALESCE(v_applied, v_since) + interval '7 days', 'owner', v_owner, 'make', true,
        'closes', 'Closes when their first event is published (the card moves to Live by itself).', 'meta', '{}'::jsonb);
    END IF;
    SELECT * INTO t FROM public.crm_upload_tokens u
     WHERE u.record_id = p_record AND u.kind = 'setup' AND u.sent_at IS NOT NULL AND u.revoked_at IS NULL
     ORDER BY u.sent_at DESC LIMIT 1;
    IF t.id IS NOT NULL AND t.finished_at IS NOT NULL THEN
      RETURN jsonb_build_object('action', 'review_setup', 'key', 'review_setup:' || t.id, 'title', 'Review and apply setup', 'verb', 'review_setup',
        'due_at', t.finished_at + interval '48 hours', 'owner', v_owner, 'make', true,
        'closes', 'Closes when the setup is applied to their page.', 'meta', jsonb_build_object('request_id', t.id));
    END IF;
    IF t.id IS NOT NULL AND t.expires_at > v_now THEN
      v_call_day := COALESCE((SELECT (pv.reminders->>'call_day')::integer FROM public.setup_pack_versions pv
                               WHERE pv.pack_id = t.pack_id AND pv.version = t.pack_version), 10);
      RETURN jsonb_build_object('action', 'chase_setup', 'key', 'chase_setup:' || t.id, 'title', 'Chase what''s missing', 'verb', 'open',
        'due_at', t.sent_at + make_interval(days => v_call_day), 'owner', v_owner, 'make', true,
        'closes', format('Reminders go by themselves on day 3 and day 7; the call is day %s. Closes when every needed item is in.', v_call_day),
        'meta', jsonb_build_object('request_id', t.id, 'sent_at', t.sent_at, 'reminders_sent', t.reminders_sent, 'call_day', v_call_day));
    END IF;
    -- Demo held (or Setting up with no request yet): the one-click setup request (Seth's decision B).
    v_due := public.crm_engine_at((v_since AT TIME ZONE v_zone)::date, time '18:00', v_zone);
    IF v_due < v_since THEN v_due := public.crm_engine_at(public.crm_4571_working_days_after((v_since AT TIME ZONE v_zone)::date, 1), time '18:00', v_zone); END IF;
    RETURN jsonb_build_object('action', 'send_setup', 'key', 'send_setup', 'title', 'Send setup request', 'verb', 'send_setup',
      'due_at', v_due, 'owner', v_owner, 'make', true,
      'closes', 'Closes by itself when the setup request is sent. The card then moves to Setting up.', 'meta', '{}'::jsonb);
  END IF;

  IF x.stage = 'live' THEN
    IF public.crm_engine_paid(c.brand_id) THEN
      RETURN jsonb_build_object('action', 'none', 'key', 'none:first_sale', 'title', 'First sale is in', 'verb', 'open', 'due_at', NULL,
        'owner', v_owner, 'make', false, 'closes', 'The card moves to First sale by itself.', 'meta', '{}'::jsonb);
    END IF;
    RETURN jsonb_build_object('action', 'check_in', 'key', 'check_in:live', 'title', 'Check-in call · live, no sale yet', 'verb', 'call',
      'due_at', COALESCE(c.went_live_at, v_since) + interval '7 days', 'owner', v_owner, 'make', true,
      'closes', 'Closes when a call is logged, or on their first sale.', 'meta', '{}'::jsonb);
  END IF;

  IF x.stage IN ('first_sale', 'selling') THEN
    SELECT max(o.created_at) INTO v_last_sale FROM public.orders o JOIN public.events e ON e.id = o.event_id
     WHERE e.brand_id = c.brand_id AND o.payment_status IN ('paid', 'partially_refunded', 'partial_refund');
    IF v_last_sale IS NOT NULL AND v_last_sale >= v_now - interval '60 days' THEN
      RETURN jsonb_build_object('action', 'none', 'key', 'none:selling', 'title', 'Selling · nothing due', 'verb', 'open', 'due_at', NULL,
        'owner', v_owner, 'make', false, 'closes', 'A check-in call comes up after 60 days with no sale.', 'meta', jsonb_build_object('last_sale', v_last_sale));
    END IF;
    RETURN jsonb_build_object('action', 'check_in', 'key', 'check_in:quiet', 'title', 'Check-in call · no sale in 60 days', 'verb', 'call',
      'due_at', COALESCE(v_last_sale + interval '60 days', v_since + interval '60 days'), 'owner', v_owner, 'make', true,
      'closes', 'Closes when a call is logged, or on a new sale.', 'meta', '{}'::jsonb);
  END IF;

  -- A stage added later from the board: the owner sets the next step.
  RETURN jsonb_build_object('action', 'date_it', 'key', 'date_it:' || x.stage, 'title', 'Set the next step', 'verb', 'open', 'due_at', NULL,
    'owner', v_owner, 'make', false, 'closes', 'Closes when the card moves on.', 'meta', '{}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.crm_next_action_compute(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_next_action_compute(uuid) TO service_role;

-- Copied from 20290115204847_issue_4847_m41_next_action_engine.sql; #4847 M43: Call booked closes as a call logged, or
-- the call outcome set.
CREATE OR REPLACE FUNCTION public.crm_engine_close_reason(o public.crm_next_actions, p_new jsonb) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_who text; v_text text; v_stage text; a public.crm_alerts;
BEGIN
  IF p_new IS NULL THEN RETURN 'the card closed'; END IF;
  IF p_new->>'action' = 'parked' THEN RETURN 'the card was parked'; END IF;
  IF o.action IN ('call_round', 'check_in', 'call_booked') THEN
    SELECT t.actor_email, replace(t.call_outcome, '_', ' ') INTO v_who, v_text FROM public.crm_activity t
     WHERE t.record_id = o.record_id AND t.kind = 'touch' AND t.call_outcome IS NOT NULL AND t.occurred_at >= o.since
     ORDER BY t.occurred_at DESC LIMIT 1;
    IF v_text IS NOT NULL THEN RETURN 'call logged (' || v_text || ')' || COALESCE(' by ' || public.ops_name(v_who), ''); END IF;
  END IF;
  IF o.action = 'alert' THEN
    SELECT * INTO a FROM public.crm_alerts x WHERE x.id = (o.meta->>'alert_id')::uuid;
    IF a.cleared_at IS NOT NULL THEN RETURN lower(left(COALESCE(NULLIF(rtrim(a.clear_reason, '.'), ''), 'done'), 1)) || substr(COALESCE(NULLIF(rtrim(a.clear_reason, '.'), ''), 'done'), 2); END IF;
  END IF;
  IF o.action = 'log_demo' AND EXISTS (SELECT 1 FROM public.crm_record_demos d WHERE d.booking_id = (o.meta->>'booking_id')::uuid AND d.outcome IS NOT NULL) THEN
    RETURN 'demo outcome set';
  END IF;
  IF o.action = 'call_booked' THEN
    IF EXISTS (SELECT 1 FROM public.crm_record_demos d WHERE d.booking_id = (o.meta->>'booking_id')::uuid AND d.outcome IS NOT NULL) THEN RETURN 'call outcome set'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                    WHERE d.booking_id = (o.meta->>'booking_id')::uuid AND d.record_id = o.record_id AND k.status IN ('booked', 'moved')) THEN
      RETURN 'the booking was cancelled or unlinked';
    END IF;
  END IF;
  IF o.action = 'send_setup' AND EXISTS (SELECT 1 FROM public.crm_upload_tokens u WHERE u.record_id = o.record_id AND u.kind = 'setup' AND u.sent_at >= o.since) THEN
    RETURN 'setup request sent' || COALESCE(' by ' || (SELECT CASE WHEN 'email' = ANY (u.sent_via) THEN 'email' WHEN u.sent_via && ARRAY['whatsapp','whatsapp_manual'] THEN 'WhatsApp' ELSE 'link' END
                                                         FROM public.crm_upload_tokens u WHERE u.record_id = o.record_id AND u.kind = 'setup' AND u.sent_at IS NOT NULL ORDER BY u.sent_at DESC LIMIT 1), '');
  END IF;
  IF o.action = 'chase_setup' AND p_new->>'action' = 'review_setup' THEN RETURN 'every needed item is in'; END IF;
  IF o.action = 'review_setup' AND p_new->>'action' = 'first_event' THEN RETURN 'setup applied'; END IF;
  IF o.action = 'assign' THEN RETURN 'someone owns it now'; END IF;
  IF o.action IN ('answer', 'rebook', 'link_demo', 'move_to_demo', 'call_round') AND p_new->>'action' IN ('demo_task', 'hold_demo', 'log_demo', 'move_to_demo') THEN RETURN 'demo booked'; END IF;
  IF o.action = 'check_in' AND p_new->>'action' = 'none' THEN RETURN 'first sale'; END IF;
  IF o.action = 'decide' THEN RETURN 'decided'; END IF;
  v_stage := (SELECT x.stage FROM public.crm_record_pipelines x WHERE x.record_id = o.record_id AND x.pipeline = 'hosts');
  IF v_stage IS DISTINCT FROM o.stage THEN
    RETURN 'No longer needed: the card moved to ' || COALESCE(public.crm_stage_def('hosts', v_stage)->>'label', v_stage);
  END IF;
  RETURN 'No longer needed';
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_close_reason(public.crm_next_actions, jsonb) FROM PUBLIC, anon, authenticated;

-- ───────────────────────────── 10. unlink and undo-merge put the stage back ─────────────────────────────
-- Copied from 20281130114571_issue_4571_final_gate_fixes.sql; #4847 M43: a stage this booking moved goes back first
-- (with History), so the card is never left in Demo booked without its demo; the refusal stays for a stage a person set.
CREATE OR REPLACE FUNCTION public.crm_demo_unlink(p_booking_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v    record;
  v_me text;
  v_d  public.crm_record_demos;
  v_r  public.crm_records;
  v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v.via IS NOT NULL THEN
    RAISE EXCEPTION 'needs_a_person: A person links booked demos to cards, in Admin.' USING ERRCODE = '42501';
  END IF;
  v_me := v.actor_email;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_demo:' || p_booking_id::text, 0));
  SELECT * INTO v_d FROM public.crm_record_demos d WHERE d.booking_id = p_booking_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That demo is not linked to a card.' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_r FROM public.crm_records c WHERE c.id = v_d.record_id FOR UPDATE;
  PERFORM public.ops_claim_assert('crm_record', v_r.id, v_me, NULL);
  -- #4847 M43: the booking moved the card to Demo booked: back to where it was.
  IF v_r.deleted_at IS NULL THEN
    PERFORM public.crm_booking_move_undo(v_r.id, p_booking_id, 'the booked demo was unlinked', v_me);
    SELECT * INTO v_r FROM public.crm_records c WHERE c.id = v_r.id;
  END IF;
  IF v_r.deleted_at IS NULL AND v_r.stage IN ('meeting', 'onboarded', 'live') AND v_r.demo_rule_exempt_at IS NULL
     -- #4571 W7: a brand-linked host at Onboarded or Live stands on its brand.
     AND NOT (v_r.stage IN ('onboarded', 'live') AND v_r.brand_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM public.brands b WHERE b.id = v_r.brand_id AND b.deleted_at IS NULL))
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                      WHERE d.record_id = v_r.id AND d.booking_id <> p_booking_id AND k.status IN ('booked', 'moved')) THEN
    RAISE EXCEPTION '%', format('demo_in_use: %s is in %s on this demo. Move the card back first, then unlink the demo.',
      v_r.name, public.crm_stage_def('hosts', v_r.stage)->>'label') USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.crm_record_demos d WHERE d.booking_id = p_booking_id;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
  VALUES (v_r.id, 'note', v_me, NULL, 'A booked demo was unlinked from this card.', v_now, v_now);
  PERFORM public.crm_audit(v_me, 'crm.demo_unlink', 'crm_record', v_r.id::text,
    jsonb_build_object('booking_id', p_booking_id, 'link_source', v_d.link_source));
  SELECT * INTO v_r FROM public.crm_records c WHERE c.id = v_r.id;
  RETURN jsonb_build_object('record', public.crm_record_json(v_r), 'booking_id', p_booking_id);
END;
$function$;

-- Copied from 20290115064847_issue_4847_m27_card_links_and_duplicates.sql; #4847 M43: when the demo going back to the
-- duplicate is the booking that moved the kept card to Demo booked (on the kept card, or on the duplicate before the
-- merge), the kept card goes back to where it was (with History) instead of refusing the undo.
CREATE OR REPLACE FUNCTION public.crm_record_unmerge(p_merge_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v record; v_actor text; v_now timestamptz := clock_timestamp();
  m public.crm_record_merges; v_keep public.crm_records; v_drop public.crm_records; v_kind text; l jsonb; n public.ops_work_cards;
  v_brand uuid; v_restore boolean := false; v_target text; v_brand_ok boolean;
  v_place uuid; v_prev_manual text; rl jsonb; v_next uuid; v_back text;   -- #4847 M43
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_actor := public.crm_4571_person_ctx();
  SELECT * INTO m FROM public.crm_record_merges x WHERE x.id = p_merge_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That merge is not here.' USING ERRCODE = 'P0002'; END IF;
  IF m.unmerged_at IS NOT NULL THEN
    RAISE EXCEPTION 'already_undone: This merge was already undone.' USING ERRCODE = '22023';
  END IF;
  IF m.merged_at < v_now - interval '7 days' THEN
    RAISE EXCEPTION 'too_late: A merge can be undone for 7 days. Move what you need by hand; the merge log lists every row it moved.' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.crm_records c WHERE c.id IN (m.keep_id, m.drop_id) ORDER BY c.id FOR UPDATE;
  SELECT * INTO v_keep FROM public.crm_records c WHERE c.id = m.keep_id;
  SELECT * INTO v_drop FROM public.crm_records c WHERE c.id = m.drop_id;
  IF v_keep.deleted_at IS NOT NULL OR v_drop.deleted_at IS NOT NULL OR v_drop.merged_into_id IS DISTINCT FROM v_keep.id THEN
    RAISE EXCEPTION 'cannot_undo: One of the two cards changed since (deleted, or no longer merged), so the merge cannot be undone.' USING ERRCODE = '22023';
  END IF;
  v_kind := CASE v_keep.pipeline WHEN 'hosts' THEN 'host' ELSE 'creator' END;
  -- #4571 final (P2-2): the Mingla brand the merge moved goes back to the
  -- duplicate. If the kept card's brand changed since, nothing is written.
  v_brand := (m.moved->>'brand_id')::uuid;
  IF v_brand IS NOT NULL AND v_keep.brand_id IS DISTINCT FROM v_brand THEN
    RAISE EXCEPTION '%', format('brand_conflict: The Mingla brand on %s changed since the merge, so the merge cannot be undone. Link %s''s brand back on %s first, or move what you need by hand.',
      v_keep.name, v_drop.name, v_keep.name) USING ERRCODE = '22023';
  END IF;
  -- The kept card goes back to the stage it had before the merge when it is
  -- still where the merge (and its brand) left it.
  v_restore := v_brand IS NOT NULL AND v_keep.stage IS NOT DISTINCT FROM m.moved->>'keep_stage_after'
               AND v_keep.stage IS DISTINCT FROM m.moved->>'keep_stage_before';
  v_target := CASE WHEN v_restore THEN m.moved->>'keep_stage_before' ELSE v_keep.stage END;
  -- The brand that stays on the kept card (#4571 final: one that exists).
  v_brand_ok := v_brand IS NULL AND v_keep.brand_id IS NOT NULL
                AND EXISTS (SELECT 1 FROM public.brands b WHERE b.id = v_keep.brand_id AND b.deleted_at IS NULL);
  -- #4571 rework gate for INVARIANT crm-demo-before-demo-booked (the
  -- crm_demo_unlink rule): the demos go back to the duplicate, so a kept host
  -- in Demo booked, Onboarded or Live that would be left with no booked demo
  -- (and is not grandfathered) is refused. The undo writes nothing then; the
  -- person moves the kept card back first, as for an unlink.
  -- #4847 M43: the demo going back is the booking that put the kept card in Demo booked: it goes back where it was.
  IF v_keep.pipeline = 'hosts' AND v_keep.stage = 'meeting' AND v_target = 'meeting' AND v_keep.demo_rule_exempt_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                      WHERE d.record_id = v_keep.id AND k.status IN ('booked', 'moved')
                        AND d.booking_id NOT IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e)) THEN
    v_back := COALESCE(
      (SELECT bm.from_stage FROM public.crm_booking_moves bm
        WHERE bm.record_id = v_keep.id AND bm.undone_at IS NULL
          AND bm.booking_id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e)
        ORDER BY bm.moved_at DESC LIMIT 1),
      CASE WHEN m.moved->>'keep_stage_before' IN ('prospect', 'contacted', 'replied')
                AND EXISTS (SELECT 1 FROM public.crm_booking_moves bm
                             WHERE bm.record_id = v_drop.id AND bm.undone_at IS NULL
                               AND bm.booking_id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e))
           THEN m.moved->>'keep_stage_before' END);
    IF v_back IS NOT NULL THEN
      v_back := CASE WHEN v_back IN ('prospect', 'contacted') THEN v_back ELSE 'contacted' END;   -- Replied is legacy
      v_target := v_back;
    END IF;
  END IF;
  -- #4571 final: the stage the kept card is left in, and the brand it keeps.
  IF v_keep.pipeline = 'hosts' AND v_target IN ('meeting', 'onboarded', 'live') AND v_keep.demo_rule_exempt_at IS NULL
     -- #4571 W7: a kept host at Onboarded or Live with its brand linked stays valid.
     AND NOT (v_target IN ('onboarded', 'live') AND v_brand_ok)
     AND EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                  WHERE d.record_id = v_keep.id AND k.status IN ('booked', 'moved')
                    AND d.booking_id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e))
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                      WHERE d.record_id = v_keep.id AND k.status IN ('booked', 'moved')
                        AND d.booking_id NOT IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e)) THEN
    RAISE EXCEPTION '%', format('demo_in_use: %s is in %s on the demo that came from %s, and undoing the merge sends that demo back. Move %s back to %s first, then undo the merge.',
      v_keep.name, public.crm_stage_def('hosts', v_keep.stage)->>'label', v_drop.name, v_keep.name,
      COALESCE(public.crm_stage_def('hosts', CASE WHEN m.moved->>'keep_stage_before' IN ('meeting', 'onboarded', 'live') THEN 'replied'
                                                ELSE m.moved->>'keep_stage_before' END)->>'label', 'Replied'))
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.crm_activity a SET record_id = v_drop.id
   WHERE a.record_id = v_keep.id AND a.id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'activity') e);
  UPDATE public.crm_record_identifiers i SET record_id = v_drop.id
   WHERE i.record_id = v_keep.id AND i.id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'identifiers') e)
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_identifiers d WHERE d.record_id = v_drop.id AND d.kind = i.kind AND d.value_key = i.value_key);
  UPDATE public.crm_record_owners o SET record_id = v_drop.id
   WHERE o.record_id = v_keep.id AND o.owner_email IN (SELECT e #>> '{}' FROM jsonb_array_elements(m.moved->'owners') e)
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_owners d WHERE d.record_id = v_drop.id AND d.owner_email = o.owner_email);
  UPDATE public.crm_record_watchers w SET record_id = v_drop.id
   WHERE w.record_id = v_keep.id AND w.watcher_email IN (SELECT e #>> '{}' FROM jsonb_array_elements(m.moved->'watchers') e)
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_watchers d WHERE d.record_id = v_drop.id AND d.watcher_email = w.watcher_email);
  UPDATE public.crm_record_demos d SET record_id = v_drop.id
   WHERE d.record_id = v_keep.id AND d.booking_id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e);
  -- #4847 M43: the kept card back to where it was before the booking moved it.
  IF v_back IS NOT NULL THEN
    UPDATE public.crm_records SET stage = v_back, stage_reason = NULL, updated_by = v_actor, updated_at = v_now
     WHERE id = v_keep.id AND stage = 'meeting';
    IF FOUND THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, body, from_stage, to_stage, occurred_at, created_at, pipeline)
      VALUES (v_keep.id, 'stage_move', v_actor,
              format('Back to %s: undoing the merge sent the booked demo back to %s (that booking had moved the card to Demo booked).',
                     public.crm_stage_def('hosts', v_back)->>'label', v_drop.name),
              'meeting', v_back, v_now, v_now, 'hosts');
    END IF;
    UPDATE public.crm_booking_moves bm SET undone_at = v_now, undone_how = 'stage_back', undone_by = v_actor
     WHERE bm.record_id = v_keep.id AND bm.undone_at IS NULL
       AND bm.booking_id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e);
  END IF;
  UPDATE public.crm_email_log e SET record_id = v_drop.id
   WHERE e.record_id = v_keep.id AND e.id IN (SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(COALESCE(m.moved->'emails', '[]'::jsonb)) x)
     AND NOT EXISTS (SELECT 1 FROM public.crm_email_log d WHERE d.record_id = v_drop.id AND d.message_id = e.message_id);
  UPDATE public.crm_record_sources s SET record_id = v_drop.id
   WHERE s.record_id = v_keep.id
     AND (s.source_system, s.source_id) IN (SELECT e->>'system', e->>'id' FROM jsonb_array_elements(m.moved->'sources') e);
  UPDATE public.ops_work_files f SET record_id = v_drop.id
   WHERE f.record_id = v_keep.id AND f.id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'files') e);
  FOR l IN SELECT e FROM jsonb_array_elements(m.moved->'links') e LOOP
    UPDATE public.ops_work_links w SET target_id = v_drop.id, label = l->>'label'
     WHERE w.card_id = (l->>'card_id')::uuid AND w.kind = v_kind AND w.target_id = v_keep.id;
    UPDATE public.ops_work_cards c SET revision = revision + 1, updated_by = v_actor, updated_via = NULL, updated_at = v_now
     WHERE c.id = (l->>'card_id')::uuid RETURNING * INTO n;
    IF n.id IS NOT NULL THEN
      PERFORM public.ops_card_event(n.id, v_actor, NULL, 'links', format('Undid the merge: this card links %s again', v_drop.name),
        NULL, jsonb_build_object('kind', v_kind, 'id', v_drop.id), n.revision - 1, n.revision);
    END IF;
  END LOOP;
  INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via, added_at)
  SELECT (e->>'card_id')::uuid, e->>'kind', (e->>'target_id')::uuid, e->>'label', e->>'added_by', e->>'added_via', (e->>'added_at')::timestamptz
    FROM jsonb_array_elements(m.moved->'removed_links') e
   WHERE EXISTS (SELECT 1 FROM public.ops_work_cards c WHERE c.id = (e->>'card_id')::uuid)
  ON CONFLICT DO NOTHING;
  UPDATE public.ops_work_cards c SET anchor_id = v_drop.id
   WHERE c.anchor_kind = v_kind AND c.anchor_id = v_keep.id
     AND c.id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'anchors') e);

  -- #4847 M27: the brand and place links the merge moved go back: the ones it added to the kept card are
  -- taken off, the duplicate's own are restored as they were (main or not).
  v_place := (m.moved->>'place_id')::uuid;
  v_prev_manual := current_setting('mingla.crm_links_manual', true);
  PERFORM set_config('mingla.crm_links_manual', 'on', true);
  FOR rl IN SELECT e FROM jsonb_array_elements(COALESCE(m.moved->'record_links', '[]'::jsonb)) e LOOP
    IF (rl->>'added')::boolean THEN
      DELETE FROM public.crm_record_links x WHERE x.id = (rl->>'keep_link')::uuid AND x.record_id = v_keep.id;
    END IF;
  END LOOP;
  FOR rl IN SELECT e FROM jsonb_array_elements(COALESCE(m.moved->'record_links', '[]'::jsonb)) e
             ORDER BY (e->>'was_main')::boolean LOOP
    UPDATE public.crm_record_links x SET removed_at = NULL, removed_by = NULL, removed_reason = NULL,
           is_main = (rl->>'was_main')::boolean
     WHERE x.id = (rl->>'drop_link')::uuid AND x.record_id = v_drop.id
       AND NOT EXISTS (SELECT 1 FROM public.crm_record_links y
                        WHERE y.record_id = v_drop.id AND y.kind = x.kind AND y.removed_at IS NULL
                          AND COALESCE(y.brand_id, y.place_id) = COALESCE(x.brand_id, x.place_id));
  END LOOP;
  IF v_place IS NOT NULL THEN
    UPDATE public.crm_records SET place_id = NULL, updated_at = v_now WHERE id = v_keep.id AND place_id = v_place;
  END IF;
  IF m.moved ? 'drop_brand_id' THEN
    UPDATE public.crm_records SET brand_id = (m.moved->>'drop_brand_id')::uuid, place_id = (m.moved->>'drop_place_id')::uuid,
           updated_at = v_now
     WHERE id = v_drop.id;
  END IF;

  -- #4571 final (P2-2): the brand back to the duplicate; the kept card back
  -- to its stage (and went_live_at) from before the merge, or, when a person
  -- moved it since, the brand rule decides as for any unlink.
  IF v_brand IS NOT NULL THEN
    UPDATE public.crm_records
       SET brand_id = NULL, stage = v_target,
           went_live_at = CASE WHEN v_restore THEN (m.moved->>'keep_went_live_before')::timestamptz ELSE went_live_at END,
           updated_by = v_actor, updated_at = v_now
     WHERE id = v_keep.id;
    UPDATE public.crm_records SET brand_id = v_brand, updated_at = v_now WHERE id = v_drop.id;
    IF v_restore THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, body, from_stage, to_stage, occurred_at, created_at)
      VALUES (v_keep.id, 'stage_move', v_actor,
              format('Undid the merge: the Mingla brand went back to %s. Stage moved back to %s.', v_drop.name,
                     public.crm_stage_def(v_keep.pipeline, v_target)->>'label'),
              v_keep.stage, v_target, v_now, v_now);
    ELSE
      PERFORM public.crm_apply_brand_link(v_keep.id);
    END IF;
  END IF;

  PERFORM set_config('mingla.crm_links_manual', COALESCE(NULLIF(v_prev_manual, ''), 'off'), true);
  -- #4847 M27: a kept card left with no main brand or place, but with others linked by hand since the
  -- merge, gets one of those as its main (the brand rule runs as for any link).
  v_next := public.crm_links_next_main(v_keep.id, 'place');
  IF v_next IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.id = v_keep.id AND c.place_id IS NOT NULL) THEN
    PERFORM public.crm_links_apply_main(v_keep.id, 'place', v_next, v_actor);
  END IF;
  v_next := public.crm_links_next_main(v_keep.id, 'brand');
  IF v_next IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.id = v_keep.id AND c.brand_id IS NOT NULL) THEN
    PERFORM public.crm_links_apply_main(v_keep.id, 'brand', v_next, v_actor);
  END IF;
  UPDATE public.crm_records SET archived_at = NULL, archived_by = NULL, archived_reason = NULL, merged_into_id = NULL,
         updated_by = v_actor, updated_at = v_now WHERE id = v_drop.id;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, body, occurred_at, created_at) VALUES
    (v_keep.id, 'note', v_actor, format('Undid the merge of %s.', v_drop.name), v_now, v_now),
    (v_drop.id, 'note', v_actor, format('Undid the merge into %s. This card is back on the board.', v_keep.name), v_now, v_now);
  UPDATE public.crm_record_merges SET unmerged_at = v_now, unmerged_by = v_actor WHERE id = m.id;
  PERFORM public.crm_audit(v_actor, 'crm.unmerge', 'crm_record', v_keep.id::text,
    jsonb_build_object('merge_id', m.id, 'drop_id', v_drop.id));
  SELECT * INTO v_drop FROM public.crm_records c WHERE c.id = m.drop_id;
  SELECT * INTO v_keep FROM public.crm_records c WHERE c.id = m.keep_id;
  RETURN jsonb_build_object('record', public.crm_record_json(v_drop), 'kept', public.crm_record_json(v_keep),
    'stage_note', CASE WHEN v_back IS NOT NULL   -- #4847 M43
      THEN format('%s is back in %s, where it was before the booking moved it: the demo went back to %s.', v_keep.name,
                  public.crm_stage_def(v_keep.pipeline, v_keep.stage)->>'label', v_drop.name)
      WHEN v_restore
      THEN format('%s is back in %s, where it was before the merge, and %s has its Mingla brand again.', v_keep.name,
                  public.crm_stage_def(v_keep.pipeline, v_keep.stage)->>'label', v_drop.name)
      WHEN m.moved->>'stage_to' IS NOT NULL
      THEN format('%s stays in %s, where the merge moved it. Move it back yourself if that was wrong.', v_keep.name,
                  public.crm_stage_def(v_keep.pipeline, v_keep.stage)->>'label') END);
END;
$function$;

COMMIT;
