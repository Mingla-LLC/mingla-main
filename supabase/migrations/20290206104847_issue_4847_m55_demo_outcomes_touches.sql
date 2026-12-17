-- Issue #4847 M55: demo outcomes and every-channel touches (Flows build stage S8; Seth's stand-up rules of 16 Dec 2026
-- and the Admin Work chat's reconciliation, #4847 comment 7785367201; investigation #4847 comment 7788283315).
--
-- What it adds:
--   1. DEMO OUTCOMES. crm_demo_set_outcome takes an optional note (was a required reason) and refuses Held or No-show for
--      a demo that has not started. Held and yes moves the card to Demo held on its proof (History names "demo outcome
--      Yes"); Held and not now moves it to Demo held and its next action is the follow-up; No-show keeps the existing
--      machine (Demo booked goes back to Reaching out) and the next action is Rebook. "Log how the demo went" is the next
--      action once the demo's END time (call_at + duration) passes with no outcome, at any stage before Demo held (was:
--      Demo booked only, from the start time). The card's demo list (crm_record_demos_json) carries the outcome.
--      demo_outcome_needing(scope) lists every linked demo past its end with no outcome ("Needs an outcome").
--      A trigger writes the automation event demo_outcome {outcome} (automation_4847_event_from_demo); automation_save
--      and automation_4847_matches accept it. ONE ready automation, "No-show: send a rebook link", ships as a draft that
--      is not live and not on (publishing is Seth's approval of its words; switching it on is his go).
--   2. EVERY CHANNEL IS A TOUCH (counted from now: ops_settings 'touch_rules'.counting_since is this migration's apply
--      time; history is never counted here). One touch per outbound call (live only, M52's history rule), email (one per
--      Gmail message; a hand-logged email touch within 2 hours of a logged email on the same card is the same send) and
--      WhatsApp or other message. A hand-logged touch logged more than 2 days after it happened is history. A reply
--      (an inbound email that is not an automatic reply, an inbound message or call, an answered call) resets the count.
--      touches_summary(record, since) counts; touches_dry_run(since) is the read-only count for the later back-fill.
--      The first counted touch moves New lead to Reaching out on its proof (crm_engine_move). Triggers: crm_4847_touch_on_email
--      (crm_email_log), crm_4847_touch_on_activity and _later (crm_activity).
--   3. AUTOMATIC REPLIES. gmail-sync passes the Auto-Submitted, X-Autoreply, X-Autorespond and Precedence headers; the
--      ingest marks crm_email_log.auto_reply from them and from the sender patterns in 'touch_rules' (a settings list).
--      An automatic reply never resets the count.
--   4. SIX TOUCHES, NO REPLY. At 'touch_rules'.lost_after (6) the card's next action is "No reply after N touches: mark
--      Lost?" (suggest_lost), with History once. touches_lost_decide confirms (the normal Lost move, reason prefilled) or
--      dismisses (snoozed for 'touch_rules'.snooze_touches more touches). Nothing ever moves a card to Lost by itself.
--      The call schedule's park also reads the touch count (while the call schedule is on). Final gate 3 P3-F4-8: while
--      "mark Lost?" is due the card is never parked by itself (neither by the touch count nor by the schedule's last
--      no-answer call, crm_4847_apply_call_outcome): the suggestion is its next action; a dismissal lets the next
--      no-answer call park it as before.
--   5. SETTINGS. touches_rules_get / touches_rules_set (owner, admin or the call schedule's team lead, with a reason).
--
-- The #3802 crm_ seal: M55 adds no crm_ function and no crm_ table (new functions are touches_* and demo_outcome_*,
-- like flows_*); it replaces crm_4847_apply_call_outcome, crm_demo_set_outcome, crm_record_demos_json, crm_next_action_compute,
-- crm_engine_close_reason and crm_zz_next_action_on_demo in place, and adds columns only. Its new functions write
-- neither crm_records nor crm_activity directly (moves go through crm_engine_move and crm_record_move_stage, History
-- through crm_engine_history).
--
-- INVARIANTS (declared and enforced in supabase/migrations/__tests__/issue_4847_m55_demo_outcomes_touches.implementor.pg17.test.sql):
-- Invariant I-4847-EVERY-CHANNEL-TOUCH-ONCE (#4847): an outbound call, email or message counts as one touch; history never counts
-- Invariant I-4847-LOST-ONLY-BY-A-PERSON (#4847): six touches with no reply only suggest Lost; a person confirms it
-- Kept: I-CRM-STAGE-PROOF-FOR-EVERY-WRITER (every move goes through the proof guard with its proof in History),
--       I-NEXT-ACTION-ONE-OPEN-TASK-PER-CARD (the new actions are engine actions: one per card), I-4847-LINKED-HISTORY-NOT-A-TRY.
--
-- Probe (read-only, before apply):
--   select count(*) from public.ops_settings where key = 'touch_rules';                               -- 0
--   select count(*) from public.crm_record_demos where outcome is not null;                           -- (any; nothing is changed)
--   select count(*) from public.automations where trigger->>'kind' = 'demo_outcome';                 -- 0
--
-- ROLLBACK (manual, in order): DROP TRIGGER crm_4847_touch_on_email ON crm_email_log; DROP TRIGGER crm_4847_touch_on_activity,
--   crm_4847_touch_on_activity_later ON crm_activity; DROP TRIGGER automation_4847_event_from_demo ON crm_record_demos;
--   DELETE the 'No-show: send a rebook link' automation (and its runs); DROP FUNCTION touches_rules_cfg(), touches_rules_get(),
--   touches_rules_set(jsonb,text), touches_is_auto_reply(text,jsonb), touches_counts(public.crm_activity,timestamptz),
--   touches_summary(uuid,timestamptz), touches_apply(uuid,boolean,boolean,text), touches_on_email(), touches_on_activity(),
--   touches_card(uuid), touches_lost_decide(uuid,text,text), touches_dry_run(timestamptz,integer), demo_outcome_needing(text), touches_lost_due(uuid),
--   automation_4847_event_from_demo(); restore crm_4847_apply_call_outcome (20290115214847), crm_demo_set_outcome (20290114044847), crm_record_demos_json (20281130044571),
--   crm_next_action_compute, crm_engine_close_reason and crm_zz_next_action_on_demo (20290115224847), gmail_ingest_message
--   (20290115184847), automation_4847_matches (20290114084847), automation_save (20290115224847); DELETE the 'touch_rules'
--   setting and put back ops_settings_key_check (20290115204847) and outreach_events_kind_check (20290114084847); DROP the
--   columns crm_email_log.auto_reply, crm_record_pipelines.lost_suggest_from and lost_suggest_at.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 0. Columns and settings
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_email_log ADD COLUMN auto_reply boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.crm_email_log.auto_reply IS
  '#4847 M55: an inbound automatic reply (out of office, ticket, meeting recap), from its headers or the touch_rules sender list. Never a reply for the touch count.';
ALTER TABLE public.crm_record_pipelines
  ADD COLUMN lost_suggest_from smallint CHECK (lost_suggest_from IS NULL OR lost_suggest_from BETWEEN 1 AND 200),
  ADD COLUMN lost_suggest_at timestamptz;
COMMENT ON COLUMN public.crm_record_pipelines.lost_suggest_from IS
  '#4847 M55: the touch count at which "mark Lost?" shows (null: touch_rules.lost_after). A dismissal snoozes it; a reply clears it.';
COMMENT ON COLUMN public.crm_record_pipelines.lost_suggest_at IS '#4847 M55: when the open "mark Lost?" suggestion was written to History.';

-- The settings key list (last set in 20290115204847_issue_4847_m41_next_action_engine.sql) gains 'touch_rules'.
ALTER TABLE public.ops_settings DROP CONSTRAINT ops_settings_key_check;
ALTER TABLE public.ops_settings ADD CONSTRAINT ops_settings_key_check CHECK (key = ANY (ARRAY['auto_steps', 'brand_auto_cards', 'brand_auto_since',
  'marketing_owner', 'follow_through_since', 'auto_promo_cards', 'tap_to_pay_release', 'auto_card_routes', 'native_connect_onboarding',
  'cadence_sweep', 'outreach_runner', 'pressone', 'call_ai', 'storage', 'whatsapp', 'gmail', 'call_schedule', 'touch_rules']));
INSERT INTO public.ops_settings (key, value, updated_by)
VALUES ('touch_rules', jsonb_build_object(
  'lost_after', 6, 'snooze_touches', 3,
  -- Touches count from here on; earlier mail, calls and messages are history (a back-fill is a later step, with Seth's go).
  'counting_since', to_jsonb(now()),
  'auto_reply', jsonb_build_object(
    'headers', jsonb_build_array('auto_submitted', 'x_autoreply', 'x_autorespond', 'precedence'),
    'precedence', jsonb_build_array('auto_reply', 'bulk', 'junk'),
    'senders', jsonb_build_array(
      '^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster)[^@]*@',
      '@([a-z0-9-]+\.)*(zendesk|freshdesk|helpscout|intercom-mail|zohodesk)\.',
      '^calendar-notification@google\.com$',
      '@([a-z0-9-]+\.)*(fireflies\.ai|otter\.ai|read\.ai|fathom\.video|tldv\.io)$'))),
  'system')
ON CONFLICT (key) DO NOTHING;

-- The automation event kinds gain demo_outcome.
ALTER TABLE public.outreach_events DROP CONSTRAINT outreach_events_kind_check;
ALTER TABLE public.outreach_events ADD CONSTRAINT outreach_events_kind_check CHECK (kind IN ('stage_entered','grade_set','call_outcome','demo_outcome'));

-- ---------------------------------------------------------------------------
-- 1. Touch rules
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.touches_rules_cfg() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('lost_after', 6, 'snooze_touches', 3, 'counting_since', NULL, 'auto_reply', '{}'::jsonb)
         || COALESCE((SELECT s.value FROM public.ops_settings s WHERE s.key = 'touch_rules'), '{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.touches_rules_cfg() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touches_rules_cfg() TO service_role;

-- Work › Settings › Touches: the rules, who last changed them, and whether this person may.
CREATE FUNCTION public.touches_rules_get() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; s public.ops_settings;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO s FROM public.ops_settings x WHERE x.key = 'touch_rules';
  RETURN jsonb_build_object('config', public.touches_rules_cfg(),
    'updated_by', s.updated_by, 'updated_by_name', public.ops_name(s.updated_by), 'updated_at', s.updated_at,
    'can_edit', COALESCE(public.admin_team_role() IN ('owner', 'admin'), false)
                OR COALESCE(v.actor_email = public.crm_call_schedule_cfg()->>'lead', false));
END $$;
REVOKE ALL ON FUNCTION public.touches_rules_get() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.touches_rules_get() TO authenticated, service_role;

CREATE FUNCTION public.touches_rules_set(p_patch jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_before jsonb := public.touches_rules_cfg(); v_after jsonb; k text; p text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  -- COALESCE: with no lead set, "= lead" is NULL, and NOT (false OR NULL) would let anyone through.
  IF NOT (COALESCE(public.admin_team_role() IN ('owner', 'admin'), false)
          OR COALESCE(v.actor_email = public.crm_call_schedule_cfg()->>'lead', false)) THEN
    RAISE EXCEPTION 'forbidden: Only the owner, an admin or the team lead can change the touch rules.' USING ERRCODE = '42501';
  END IF;
  v_reason := public.crm_4847_reason(p_reason);
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' OR p_patch = '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_setting: Nothing to change.' USING ERRCODE = '22023';
  END IF;
  FOR k IN SELECT jsonb_object_keys(p_patch) LOOP
    IF k NOT IN ('lost_after', 'snooze_touches', 'auto_reply_senders') THEN
      RAISE EXCEPTION 'invalid_setting: % is not a touch rule.', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF p_patch ? 'lost_after' AND (jsonb_typeof(p_patch->'lost_after') <> 'number' OR (p_patch->>'lost_after') !~ '^[0-9]+$'
                                 OR (p_patch->>'lost_after')::integer NOT BETWEEN 2 AND 30) THEN
    RAISE EXCEPTION 'invalid_setting: Suggest Lost after 2 to 30 touches.' USING ERRCODE = '22023';
  END IF;
  IF p_patch ? 'snooze_touches' AND (jsonb_typeof(p_patch->'snooze_touches') <> 'number' OR (p_patch->>'snooze_touches') !~ '^[0-9]+$'
                                     OR (p_patch->>'snooze_touches')::integer NOT BETWEEN 1 AND 20) THEN
    RAISE EXCEPTION 'invalid_setting: A dismissal snoozes for 1 to 20 more touches.' USING ERRCODE = '22023';
  END IF;
  IF p_patch ? 'auto_reply_senders' THEN
    IF jsonb_typeof(p_patch->'auto_reply_senders') <> 'array' OR jsonb_array_length(p_patch->'auto_reply_senders') > 40 THEN
      RAISE EXCEPTION 'invalid_setting: Automatic reply senders are a list of at most 40 patterns.' USING ERRCODE = '22023';
    END IF;
    FOR p IN SELECT e FROM jsonb_array_elements_text(p_patch->'auto_reply_senders') e LOOP
      IF char_length(btrim(p)) NOT BETWEEN 3 AND 200 THEN
        RAISE EXCEPTION 'invalid_setting: Each sender pattern is 3 to 200 characters.' USING ERRCODE = '22023';
      END IF;
      BEGIN
        PERFORM 'x@example.com' ~* p;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'invalid_setting: "%" is not a pattern Mingla can read.', left(p, 60) USING ERRCODE = '22023';
      END;
    END LOOP;
  END IF;
  v_after := COALESCE((SELECT s.value FROM public.ops_settings s WHERE s.key = 'touch_rules'), '{}'::jsonb)
             || (p_patch - 'auto_reply_senders');
  IF p_patch ? 'auto_reply_senders' THEN
    v_after := jsonb_set(v_after, '{auto_reply}', COALESCE(v_after->'auto_reply', '{}'::jsonb)
                                                    || jsonb_build_object('senders', p_patch->'auto_reply_senders'));
  END IF;
  INSERT INTO public.ops_settings (key, value, updated_by, updated_at) VALUES ('touch_rules', v_after, v.actor_email, now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.touch_rules', 'ops_settings', 'touch_rules',
    jsonb_build_object('before', v_before - 'counting_since', 'after', public.touches_rules_cfg() - 'counting_since'), v_reason);
  PERFORM public.ops_log_write(v.actor_email, NULL, 'setting_changed', 'info', NULL, NULL, NULL,
    left(format('%s changed the touch rules: %s.', public.ops_name(v.actor_email), v_reason), 500),
    jsonb_build_object('key', 'touch_rules', 'before', v_before, 'after', public.touches_rules_cfg()));
  RETURN public.touches_rules_get();
END $$;
REVOKE ALL ON FUNCTION public.touches_rules_set(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.touches_rules_set(jsonb, text) TO authenticated, service_role;

-- An inbound email is an automatic reply: its headers say so (Auto-Submitted other than "no", X-Autoreply, X-Autorespond,
-- Precedence auto_reply, bulk or junk), or its sender matches a pattern in the touch rules.
CREATE FUNCTION public.touches_is_auto_reply(p_from text, p_headers jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE cfg jsonb := public.touches_rules_cfg()->'auto_reply'; h jsonb := CASE WHEN jsonb_typeof(p_headers) = 'object' THEN p_headers ELSE '{}'::jsonb END;
        v_hit boolean := false; p text;
BEGIN
  IF NULLIF(btrim(h->>'auto_submitted'), '') IS NOT NULL AND lower(btrim(h->>'auto_submitted')) <> 'no' THEN RETURN true; END IF;
  IF NULLIF(btrim(h->>'x_autoreply'), '') IS NOT NULL OR NULLIF(btrim(h->>'x_autorespond'), '') IS NOT NULL THEN RETURN true; END IF;
  IF lower(btrim(COALESCE(h->>'precedence', ''))) IN (SELECT lower(e) FROM jsonb_array_elements_text(COALESCE(cfg->'precedence', '[]'::jsonb)) e) THEN
    RETURN true;
  END IF;
  FOR p IN SELECT e FROM jsonb_array_elements_text(COALESCE(cfg->'senders', '[]'::jsonb)) e LOOP
    BEGIN
      IF lower(COALESCE(p_from, '')) ~* p THEN v_hit := true; EXIT; END IF;
    EXCEPTION WHEN others THEN
      NULL;   -- a pattern that cannot be read matches nothing (touches_rules_set refuses new ones)
    END;
  END LOOP;
  RETURN v_hit;
END $$;
REVOKE ALL ON FUNCTION public.touches_is_auto_reply(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touches_is_auto_reply(text, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Counting
-- ---------------------------------------------------------------------------
-- Does this History row count as a touch? An outbound touch on or after p_since; a call only when it is live (M52:
-- not back-filled, not linked after the fact); a hand-logged touch logged within 2 days of when it happened; a
-- hand-logged email touch only when no email is logged on the card within 2 hours of it (else it is that email).
CREATE FUNCTION public.touches_counts(a public.crm_activity, p_since timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT a.kind = 'touch' AND a.direction = 'outbound' AND a.occurred_at >= p_since
     AND NOT (a.call_id IS NOT NULL AND public.flows_call_is_history(a.call_id, a.created_at))
     AND (a.call_id IS NOT NULL OR a.created_at - a.occurred_at <= interval '2 days')
     AND NOT (a.channel = 'email' AND EXISTS (
           SELECT 1 FROM public.crm_email_log e
            WHERE e.record_id = a.record_id AND e.direction = 'outbound'
              AND e.sent_at BETWEEN a.occurred_at - interval '2 hours' AND a.occurred_at + interval '2 hours'))
$$;
REVOKE ALL ON FUNCTION public.touches_counts(public.crm_activity, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touches_counts(public.crm_activity, timestamptz) TO service_role;

-- A card's touches since p_since (default: the touch rules' counting_since): touches (with no reply since), total,
-- the last touch's channel and time, the last reply and the first unanswered touch.
CREATE FUNCTION public.touches_summary(p_record uuid, p_since timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_since timestamptz := COALESCE(p_since, (public.touches_rules_cfg()->>'counting_since')::timestamptz, now());
  v_reply timestamptz; v_out jsonb;
BEGIN
  SELECT max(r.at) INTO v_reply FROM (
    SELECT e.sent_at AS at FROM public.crm_email_log e
     WHERE e.record_id = p_record AND e.direction = 'inbound' AND NOT e.auto_reply AND e.sent_at >= v_since
    UNION ALL
    -- A message, call or reply logged in. Gmail's own mirror rows are the emails above (with the automatic flag).
    SELECT a.occurred_at FROM public.crm_activity a
     WHERE a.record_id = p_record AND a.kind = 'touch' AND a.direction = 'inbound' AND a.occurred_at >= v_since
       AND COALESCE(a.message_ref, '') NOT LIKE 'gmail:%'
    UNION ALL
    -- A call they answered.
    SELECT a.occurred_at FROM public.crm_activity a LEFT JOIN public.crm_calls k ON k.id = a.call_id
     WHERE a.record_id = p_record AND a.kind = 'touch' AND a.direction = 'outbound' AND a.occurred_at >= v_since
       AND (k.answered OR a.call_outcome IN ('call_back', 'spoke_follow_up', 'not_interested', 'demo_booked'))) r;

  WITH t AS (
    (SELECT DISTINCT ON (COALESCE(e.gmail_id, e.message_id)) 'email'::text AS channel, e.sent_at AS at
       FROM public.crm_email_log e
      WHERE e.record_id = p_record AND e.direction = 'outbound' AND e.sent_at >= v_since
      ORDER BY COALESCE(e.gmail_id, e.message_id), e.sent_at)
    UNION ALL
    SELECT COALESCE(CASE WHEN a.call_id IS NOT NULL OR a.call_outcome IS NOT NULL THEN 'call' END, a.channel, 'other'), a.occurred_at
      FROM public.crm_activity a
     WHERE a.record_id = p_record AND a.kind = 'touch' AND a.direction = 'outbound' AND public.touches_counts(a, v_since))
  SELECT jsonb_build_object(
    'since', v_since, 'total', count(*), 'last_reply_at', v_reply,
    'touches', count(*) FILTER (WHERE t.at > COALESCE(v_reply, '-infinity'::timestamptz)),
    'no_reply_since', min(t.at) FILTER (WHERE t.at > COALESCE(v_reply, '-infinity'::timestamptz)),
    'last_at', max(t.at),
    'last_channel', (array_agg(t.channel ORDER BY t.at DESC))[1],
    'channels', COALESCE((SELECT jsonb_object_agg(y.channel, y.n) FROM (SELECT t2.channel, count(*) AS n FROM t t2 GROUP BY 1) y), '{}'::jsonb))
    INTO v_out
    FROM t;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.touches_summary(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touches_summary(uuid, timestamptz) TO service_role;

-- What a touch or a reply does to a host card: a first touch moves New lead to Reaching out on its proof; a reply
-- clears an open "mark Lost?"; at the touch rules' count the suggestion goes into History once; the call schedule's
-- park (while the schedule is on) reads the same count. Never Lost. Then the next action is worked out again.
CREATE FUNCTION public.touches_apply(p_record uuid, p_touch boolean, p_reply boolean, p_channel text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c public.crm_records; x public.crm_record_pipelines; s jsonb; cfg jsonb := public.touches_rules_cfg();
  sched jsonb := public.crm_call_schedule_cfg(); v_n integer; v_th integer; v_rounds integer;
  v_words text := CASE p_channel WHEN 'email' THEN 'an email' WHEN 'whatsapp' THEN 'a WhatsApp message' WHEN 'call' THEN 'a call'
                                 WHEN 'phone' THEN 'a call' ELSE 'a message' END;
BEGIN
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL AND r.archived_at IS NULL AND r.merged_into_id IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = p_record AND p.pipeline = 'hosts';
  IF NOT FOUND THEN RETURN; END IF;
  IF p_touch AND x.stage = 'prospect' THEN
    IF public.crm_engine_move(p_record, ARRAY['prospect'], 'contacted', 'a first touch (' || v_words || ' sent)', NULL) THEN
      SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = p_record AND p.pipeline = 'hosts';
    END IF;
  END IF;
  IF p_reply THEN
    UPDATE public.crm_record_pipelines SET lost_suggest_from = NULL, lost_suggest_at = NULL
     WHERE record_id = p_record AND pipeline = 'hosts' AND (lost_suggest_from IS NOT NULL OR lost_suggest_at IS NOT NULL);
  ELSIF p_touch AND x.stage IN ('prospect', 'contacted') THEN
    s := public.touches_summary(p_record, NULL);
    v_n := COALESCE((s->>'touches')::integer, 0);
    v_th := COALESCE(x.lost_suggest_from, (cfg->>'lost_after')::integer, 6);
    IF v_n >= v_th AND x.lost_suggest_at IS NULL THEN
      UPDATE public.crm_record_pipelines SET lost_suggest_at = clock_timestamp() WHERE record_id = p_record AND pipeline = 'hosts';
      PERFORM public.crm_engine_history(p_record, format(
        'No reply after %s touches (calls, emails, WhatsApp): Mark Lost is suggested. Nothing moves until someone confirms it.', v_n));
      -- The audit row names its History line, so History shows the line once.
      PERFORM public.crm_4847_audit('system', 'crm.lost_suggested', 'crm_record', p_record::text,
        jsonb_build_object('touches', v_n, 'threshold', v_th, 'activity_id',
          (SELECT a.id FROM public.crm_activity a WHERE a.record_id = p_record AND a.kind = 'note' ORDER BY a.created_at DESC LIMIT 1)), NULL);
    END IF;
    v_rounds := GREATEST(1, COALESCE((sched->>'rounds')::integer, 6));
    -- Final gate 3 P3-F4-8: never while "mark Lost?" is due (v_n at or past v_th): the person decides first.
    IF COALESCE((sched->>'on')::boolean, false) AND x.parked_until IS NULL AND x.park_rounds = 0 AND v_n >= v_rounds AND v_n < v_th THEN
      PERFORM public.crm_4847_park_core(p_record, 'hosts', public.ops_today(NULL) + GREATEST(1, COALESCE((sched->>'park_days')::integer, 60)),
        format('No reply after %s touches. One more round when the card comes back.', v_n), 'system', 'system');
    END IF;
  END IF;
  PERFORM public.crm_engine_touch(p_record);
END $$;
REVOKE ALL ON FUNCTION public.touches_apply(uuid, boolean, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touches_apply(uuid, boolean, boolean, text) TO service_role;

-- Final gate 3 P3-F4-8: is "mark Lost?" due on this host card now (at Prospect or Contacted, the touches at or past the
-- touch rules' count, not dismissed past it)? The same rule crm_next_action_compute shows it by. Internal.
CREATE FUNCTION public.touches_lost_due(p_record uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((SELECT x.stage IN ('prospect', 'contacted')
                      AND COALESCE((public.touches_summary(p_record, NULL)->>'touches')::integer, 0)
                          >= COALESCE(x.lost_suggest_from, (public.touches_rules_cfg()->>'lost_after')::integer, 6)
                     FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = 'hosts'), false)
$$;
REVOKE ALL ON FUNCTION public.touches_lost_due(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touches_lost_due(uuid) TO service_role;

-- Copied from 20290115214847_issue_4847_m42_call_schedule_escalation.sql (its latest file; M52 only re-made its triggers);
-- #4847 M55 (final gate 3 P3-F4-8): when the schedule's last no-answer call is also the touch that makes "mark Lost?" due,
-- the card is not parked by itself: the suggestion is its next action, so a person sees it and decides.
CREATE OR REPLACE FUNCTION public.crm_4847_apply_call_outcome()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_pipe text; v_rec public.crm_records; v_tries smallint; v_today date := public.ops_today(NULL);
  v_next text; v_due date; v_act uuid; v_phones integer; cfg jsonb := public.crm_call_schedule_cfg(); v_rounds integer; v_park_rounds smallint;
BEGIN
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = NEW.record_id AND c.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_pipe := COALESCE(NEW.pipeline, v_rec.pipeline);
  IF NOT EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = NEW.record_id AND x.pipeline = v_pipe) THEN
    RETURN NULL;
  END IF;

  CASE NEW.call_outcome
    WHEN 'no_answer' THEN
      UPDATE public.crm_record_pipelines SET call_tries = call_tries + 1
       WHERE record_id = NEW.record_id AND pipeline = v_pipe RETURNING call_tries, park_rounds INTO v_tries, v_park_rounds;
      v_rounds := CASE WHEN v_park_rounds >= 1 THEN 1 ELSE GREATEST(1, COALESCE((cfg->>'rounds')::integer, 6)) END;
      IF v_tries >= v_rounds AND v_park_rounds = 0 AND v_pipe = 'hosts' AND public.touches_lost_due(NEW.record_id) THEN
        -- #4847 M55 (final gate 3 P3-F4-8): six touches with no reply suggest Lost first (spec S8 item 4): the card stays
        -- on the board with "mark Lost?" and is not parked by itself. Dismissing the suggestion lets the next no-answer
        -- call park it as before; confirming is the normal Lost move.
        v_next := format('No reply after %s touches: mark Lost?', COALESCE((public.touches_summary(NEW.record_id, NULL)->>'touches')::integer, v_tries));
        v_due := v_today;
      ELSIF v_tries >= v_rounds AND v_park_rounds = 0 THEN
        PERFORM public.crm_4847_park_core(NEW.record_id, v_pipe, v_today + GREATEST(1, COALESCE((cfg->>'park_days')::integer, 60)),
          format('No answer %s times. One more round when the card comes back.', v_tries), COALESCE(NEW.actor_email, 'system'), COALESCE(NEW.via, 'system'));
        v_next := format('Parked after %s calls with no answer; one more round when it comes back', v_tries);
        v_due := NULL;
      ELSIF v_tries >= v_rounds THEN
        v_next := 'Schedule finished: park again or mark Lost';
        v_due := v_today;
      ELSE
        v_due := public.crm_4571_working_days_after(v_today, GREATEST(1, COALESCE((cfg->>'gap_days')::integer, 2)));
        v_next := CASE WHEN v_tries >= 3 THEN format('No answer %s of %s: send a WhatsApp, then call again', v_tries, v_rounds)
                       ELSE format('No answer %s of %s: call again', v_tries, v_rounds) END;
      END IF;
    WHEN 'call_back' THEN
      v_due := public.crm_4571_working_days_after(v_today, 1);
      v_next := 'Call them back when they asked';
    WHEN 'spoke_follow_up' THEN
      v_due := public.crm_4571_working_days_after(v_today, 2);
      v_next := 'Send a WhatsApp recap of the call, then follow up';
      UPDATE public.crm_record_pipelines SET sequences_paused_until = GREATEST(COALESCE(sequences_paused_until, now()), now() + interval '7 days'),
             call_tries = 0
       WHERE record_id = NEW.record_id;
    WHEN 'wrong_number' THEN
      SELECT count(*) INTO v_phones FROM public.crm_record_identifiers i
       WHERE i.record_id = NEW.record_id AND i.kind = 'phone' AND i.bad_at IS NULL;
      v_due := v_today;
      v_next := CASE WHEN v_phones > 0 THEN 'Wrong number: try their other number' ELSE 'Wrong number: find another number, or mark Lost' END;
    WHEN 'not_interested' THEN
      v_due := v_today;
      v_next := 'Not interested: mark Lost or park them';
    WHEN 'demo_booked' THEN
      IF v_pipe = 'hosts' AND v_rec.pipeline = 'hosts' AND v_rec.stage <> 'meeting'
         AND public.crm_demo_stage_allowed(NEW.record_id, 'meeting')
         AND public.crm_stage_proof_allowed(NEW.record_id, 'meeting')
         AND (public.crm_stage_def('hosts', v_rec.stage)->>'pos')::integer < (public.crm_stage_def('hosts', 'meeting')->>'pos')::integer
         AND v_rec.stage <> 'lost' THEN
        UPDATE public.crm_records SET stage = 'meeting', updated_by = COALESCE(NEW.actor_email, 'system'), updated_at = clock_timestamp()
         WHERE id = NEW.record_id;
        INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
        VALUES (NEW.record_id, 'stage_move', NEW.actor_email, COALESCE(NEW.via, CASE WHEN NEW.actor_email IS NULL THEN 'system' END),
                'Demo booked on the call.', v_rec.stage, 'meeting', clock_timestamp(), clock_timestamp(), 'hosts')
        RETURNING id INTO v_act;
        v_next := NULL;
      ELSE
        v_next := 'Demo booked on the call: link the booking to the card';
        v_due := v_today;
      END IF;
    ELSE
      RETURN NULL;
  END CASE;

  IF v_pipe = v_rec.pipeline AND (v_next IS NOT NULL OR NEW.call_outcome = 'no_answer') THEN
    UPDATE public.crm_records SET next_action = left(v_next, 200), due_on = v_due, updated_at = clock_timestamp()
     WHERE id = NEW.record_id;
  END IF;
  RETURN NULL;
END;
$function$;

-- Every writer of crm_email_log: the Gmail sync, the card composer, the automation and round emails (through the sync),
-- the agent's Mail logging. Never fails the writer.
CREATE FUNCTION public.touches_on_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_since timestamptz := (public.touches_rules_cfg()->>'counting_since')::timestamptz;
BEGIN
  BEGIN
    IF NEW.sent_at >= COALESCE(v_since, 'infinity'::timestamptz) THEN
      IF NEW.direction = 'outbound' THEN
        PERFORM public.touches_apply(NEW.record_id, true, false, 'email');
      ELSIF NOT NEW.auto_reply THEN
        PERFORM public.touches_apply(NEW.record_id, false, true, 'email');
      END IF;
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING '[touches_on_email] not counted email=% sqlstate=%', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.touches_on_email() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touches_on_email() TO service_role;
CREATE TRIGGER crm_4847_touch_on_email AFTER INSERT ON public.crm_email_log
  FOR EACH ROW WHEN (NEW.record_id IS NOT NULL) EXECUTE FUNCTION public.touches_on_email();

-- Every touch row (calls from PressOne or WhatsApp, WhatsApp messages, hand-logged touches and replies). An outcome set
-- later (an answered call logged as "spoke") is a reply then.
CREATE FUNCTION public.touches_on_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_since timestamptz := (public.touches_rules_cfg()->>'counting_since')::timestamptz; v_reached boolean; v_counts boolean;
BEGIN
  BEGIN
    IF v_since IS NULL OR NEW.occurred_at < v_since THEN RETURN NULL; END IF;
    IF NEW.direction = 'inbound' THEN
      IF COALESCE(NEW.message_ref, '') NOT LIKE 'gmail:%' THEN
        PERFORM public.touches_apply(NEW.record_id, false, true, NEW.channel);
      END IF;
    ELSIF NEW.direction = 'outbound' THEN
      v_reached := NEW.call_outcome IN ('call_back', 'spoke_follow_up', 'not_interested', 'demo_booked')
                   OR EXISTS (SELECT 1 FROM public.crm_calls k WHERE k.id = NEW.call_id AND k.answered);
      v_counts := TG_OP = 'INSERT' AND public.touches_counts(NEW, v_since);
      IF v_counts OR COALESCE(v_reached, false) THEN
        PERFORM public.touches_apply(NEW.record_id, v_counts, COALESCE(v_reached, false),
          CASE WHEN NEW.call_id IS NOT NULL OR NEW.call_outcome IS NOT NULL THEN 'call' ELSE NEW.channel END);
      END IF;
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING '[touches_on_activity] not counted activity=% sqlstate=%', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.touches_on_activity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touches_on_activity() TO service_role;
CREATE TRIGGER crm_4847_touch_on_activity AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'touch' AND NEW.record_id IS NOT NULL) EXECUTE FUNCTION public.touches_on_activity();
CREATE TRIGGER crm_4847_touch_on_activity_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'touch' AND OLD.call_outcome IS DISTINCT FROM NEW.call_outcome) EXECUTE FUNCTION public.touches_on_activity();

-- The card's touch line: "Touches: 4, last email Tue 16 Dec, no reply since Mon 8 Dec", and the suggestion's state.
CREATE FUNCTION public.touches_card(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; x public.crm_record_pipelines; cfg jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found: That card is gone.' USING ERRCODE = 'P0002';
  END IF;
  cfg := public.touches_rules_cfg();
  SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = p_record AND p.pipeline = 'hosts';
  RETURN public.touches_summary(p_record, NULL) || jsonb_build_object(
    'threshold', COALESCE(x.lost_suggest_from, (cfg->>'lost_after')::integer, 6),
    'snoozed', x.lost_suggest_from IS NOT NULL, 'snooze_touches', (cfg->>'snooze_touches')::integer,
    'stage', x.stage);
END $$;
REVOKE ALL ON FUNCTION public.touches_card(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.touches_card(uuid) TO authenticated, service_role;

-- Confirm (the normal Lost move, through the stage guard, the reason prefilled) or dismiss (snoozed for the touch rules'
-- snooze_touches more touches). A person only; both leave a History line and an audit row with the person.
CREATE FUNCTION public.touches_lost_decide(p_record uuid, p_decision text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; x public.crm_record_pipelines; s jsonb; cfg jsonb := public.touches_rules_cfg(); v_n integer; v_th integer;
        v_reason text; v_from integer; v_note uuid;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF p_decision IS NULL OR p_decision NOT IN ('confirm', 'dismiss') THEN
    RAISE EXCEPTION 'invalid_decision: Confirm Lost or dismiss the suggestion.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO x FROM public.crm_record_pipelines p
   WHERE p.record_id = p_record AND p.pipeline = 'hosts'
     AND EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = p.record_id AND r.deleted_at IS NULL AND r.archived_at IS NULL)
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That host card is gone.' USING ERRCODE = 'P0002'; END IF;
  s := public.touches_summary(p_record, NULL);
  v_n := COALESCE((s->>'touches')::integer, 0);
  v_th := COALESCE(x.lost_suggest_from, (cfg->>'lost_after')::integer, 6);
  IF x.stage NOT IN ('prospect', 'contacted') OR v_n < v_th THEN
    RAISE EXCEPTION 'not_suggested: Mark Lost is not suggested on this card now (they replied, it moved on, or it was dismissed).' USING ERRCODE = '22023';
  END IF;
  v_reason := left(NULLIF(btrim(regexp_replace(COALESCE(p_reason, ''), '\s+', ' ', 'g')), ''), 300);
  IF p_decision = 'confirm' THEN
    v_reason := COALESCE(v_reason, format('No reply after %s touches (calls, emails, WhatsApp)', v_n));
    PERFORM public.crm_record_move_stage(p_record, 'lost', v_reason, x.stage);
    PERFORM public.crm_4847_audit(v.actor_email, 'crm.lost_suggestion_confirmed', 'crm_record', p_record::text,
      jsonb_build_object('touches', v_n, 'threshold', v_th, 'activity_id',
        (SELECT a.id FROM public.crm_activity a WHERE a.record_id = p_record AND a.kind = 'stage_move' ORDER BY a.created_at DESC LIMIT 1)), v_reason);
    RETURN jsonb_build_object('record_id', p_record, 'decision', 'confirm', 'stage', 'lost', 'touches', v_n);
  END IF;
  v_from := v_n + GREATEST(1, COALESCE((cfg->>'snooze_touches')::integer, 3));
  UPDATE public.crm_record_pipelines SET lost_suggest_from = v_from, lost_suggest_at = NULL WHERE record_id = p_record AND pipeline = 'hosts';
  PERFORM public.crm_engine_history(p_record, format('%s dismissed "Mark Lost" after %s touches: it comes back after %s touches with no reply.%s',
    COALESCE(public.ops_name(v.actor_email), v.actor_email), v_n, v_from, COALESCE(' ' || v_reason, '')));
  SELECT a.id INTO v_note FROM public.crm_activity a WHERE a.record_id = p_record AND a.kind = 'note' ORDER BY a.created_at DESC LIMIT 1;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.lost_suggestion_dismissed', 'crm_record', p_record::text,
    jsonb_build_object('touches', v_n, 'threshold', v_th, 'snoozed_to', v_from, 'activity_id', v_note), v_reason);
  PERFORM public.crm_engine_touch(p_record);
  RETURN jsonb_build_object('record_id', p_record, 'decision', 'dismiss', 'touches', v_n, 'comes_back_at', v_from);
END $$;
REVOKE ALL ON FUNCTION public.touches_lost_decide(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.touches_lost_decide(uuid, text, text) TO authenticated, service_role;

-- For the later back-fill (with Seth's go): what counting from p_since would do, without changing anything.
CREATE FUNCTION public.touches_dry_run(p_since timestamptz, p_limit integer DEFAULT 5000) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r record; s jsonb; v_move integer := 0; v_suggest integer := 0; v_cards integer := 0; v_th integer;
BEGIN
  IF p_since IS NULL THEN RAISE EXCEPTION 'invalid_since: Say from when to count.' USING ERRCODE = '22023'; END IF;
  FOR r IN SELECT x.record_id, x.stage, x.lost_suggest_from FROM public.crm_record_pipelines x
             JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL AND c.merged_into_id IS NULL
            WHERE x.pipeline = 'hosts' AND x.stage IN ('prospect', 'contacted')
            ORDER BY x.record_id LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 5000), 20000)) LOOP
    v_cards := v_cards + 1;
    s := public.touches_summary(r.record_id, p_since);
    IF r.stage = 'prospect' AND COALESCE((s->>'total')::integer, 0) > 0 THEN v_move := v_move + 1; END IF;
    v_th := COALESCE(r.lost_suggest_from, (public.touches_rules_cfg()->>'lost_after')::integer, 6);
    IF COALESCE((s->>'touches')::integer, 0) >= v_th THEN v_suggest := v_suggest + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('since', p_since, 'cards_read', v_cards, 'would_move_to_reaching_out', v_move, 'would_suggest_lost', v_suggest, 'dry_run', true);
END $$;
REVOKE ALL ON FUNCTION public.touches_dry_run(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touches_dry_run(timestamptz, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Demo outcomes
-- ---------------------------------------------------------------------------
-- Copied from 20290114044847_issue_4847_m3_record_pipelines.sql; #4847 M55: the note is optional (was a required
-- reason); Held (yes, not now) and No-show need a demo that has started; setting the same outcome again changes nothing.
CREATE OR REPLACE FUNCTION public.crm_demo_set_outcome(p_booking uuid, p_outcome text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_note text; d public.crm_record_demos; v_before text; v_words text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_note := NULLIF(btrim(regexp_replace(COALESCE(p_reason, ''), '\s+', ' ', 'g')), '');
  IF char_length(v_note) > 300 THEN
    RAISE EXCEPTION 'note_too_long: Keep the note to 300 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('yes','not_now','no_show','rescheduled') THEN
    RAISE EXCEPTION 'invalid_outcome: A demo outcome is one of yes, not_now, no_show or rescheduled.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO d FROM public.crm_record_demos x WHERE x.booking_id = p_booking FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That demo is not linked to a card.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.ops_claim_assert('crm_record', d.record_id, v.actor_email, v.via);
  IF p_outcome IN ('yes', 'not_now', 'no_show') AND NOT EXISTS (SELECT 1 FROM public.book_call_leads k WHERE k.id = p_booking AND k.call_at <= now()
                                                                   AND k.status NOT IN ('cancelled','declined')) THEN
    RAISE EXCEPTION 'demo_not_held: The demo has not started yet, so it has no outcome.' USING ERRCODE = '22023';
  END IF;
  v_before := d.outcome;
  IF v_before IS NOT DISTINCT FROM p_outcome THEN
    RETURN jsonb_build_object('record_id', d.record_id, 'booking_id', p_booking, 'outcome', p_outcome, 'unchanged', true);
  END IF;
  v_words := CASE p_outcome WHEN 'yes' THEN 'Held, they want to go ahead' WHEN 'not_now' THEN 'Held, not now' WHEN 'no_show' THEN 'No-show'
                            ELSE 'Moved to another time' END;
  UPDATE public.crm_record_demos SET outcome = p_outcome, outcome_at = clock_timestamp(), outcome_by = v.actor_email, outcome_reason = v_note
   WHERE booking_id = p_booking;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (d.record_id, 'note', v.actor_email, v.via,
          format('Demo outcome: %s.%s', v_words, COALESCE(' ' || v_note, '')),
          clock_timestamp(), clock_timestamp(), 'hosts');
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.demo_outcome', 'crm_record', d.record_id::text,
    jsonb_strip_nulls(jsonb_build_object('booking_id', p_booking, 'before', v_before, 'after', p_outcome, 'via', v.via)), v_note);
  RETURN jsonb_build_object('record_id', d.record_id, 'booking_id', p_booking, 'outcome', p_outcome);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_demo_set_outcome(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_demo_set_outcome(uuid, text, text) TO authenticated, service_role;

-- Copied from 20281130044571_issue_4571_w4_demo_bookings_stage_rule.sql; #4847 M55: each demo carries its outcome, who
-- set it and when, its note, its end time and whether it needs an outcome.
CREATE OR REPLACE FUNCTION public.crm_record_demos_json(p_record_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'booking_id', k.id, 'call_at', k.call_at, 'original_call_at', k.original_call_at,
           'status', k.status, 'link_source', d.link_source, 'linked_at', d.linked_at,
           'linked_by_name', CASE WHEN d.linked_by IS NULL THEN NULL ELSE public.ops_name(d.linked_by) END,
           'meet_url', k.meet_url,
           'ends_at', k.call_at + make_interval(mins => COALESCE(k.duration_minutes, 30)::integer),
           'outcome', d.outcome, 'outcome_at', d.outcome_at, 'outcome_reason', d.outcome_reason,
           'outcome_by_name', CASE WHEN d.outcome_by IS NULL THEN NULL ELSE public.ops_name(d.outcome_by) END,
           'needs_outcome', d.outcome IS NULL AND k.status IN ('booked', 'moved')
                            AND k.call_at + make_interval(mins => COALESCE(k.duration_minutes, 30)::integer) <= now())
         ORDER BY k.call_at DESC, k.id), '[]'::jsonb)
  FROM public.crm_record_demos d
  JOIN public.book_call_leads k ON k.id = d.booking_id
  WHERE d.record_id = p_record_id
$$;
REVOKE EXECUTE ON FUNCTION public.crm_record_demos_json(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_record_demos_json(uuid) TO service_role;

-- Needs an outcome: every linked demo past its end with no outcome (mine: cards I own; team: every card).
CREATE FUNCTION public.demo_outcome_needing(p_scope text DEFAULT 'mine') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF COALESCE(p_scope, 'mine') NOT IN ('mine', 'team') THEN
    RAISE EXCEPTION 'invalid_scope: Mine or team.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('items', COALESCE((
    SELECT jsonb_agg(q.j ORDER BY q.call_at DESC) FROM (
      SELECT k.call_at, jsonb_build_object(
               'booking_id', k.id, 'record_id', c.id, 'name', c.name, 'pipeline', 'hosts', 'call_at', k.call_at,
               'ends_at', k.call_at + make_interval(mins => COALESCE(k.duration_minutes, 30)::integer),
               'stage', c.stage, 'stage_label', public.crm_stage_def('hosts', c.stage)->>'label',
               -- Final test P3: a card with no owner says so (Admin shows "no owner"); ops_name(NULL) is "A teammate".
               'owner_email', o.owner_email, 'owner_name', CASE WHEN o.owner_email IS NULL THEN NULL ELSE public.ops_name(o.owner_email) END) AS j
        FROM public.crm_record_demos d
        JOIN public.book_call_leads k ON k.id = d.booking_id
        JOIN public.crm_records c ON c.id = d.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL AND c.merged_into_id IS NULL
        LEFT JOIN LATERAL (SELECT o2.owner_email FROM public.crm_record_owners o2
                            WHERE o2.record_id = c.id AND COALESCE(o2.pipeline, c.pipeline) = 'hosts'
                            ORDER BY o2.is_main DESC, o2.added_at LIMIT 1) o ON true
       WHERE d.outcome IS NULL AND k.status IN ('booked', 'moved')
         AND k.call_at + make_interval(mins => COALESCE(k.duration_minutes, 30)::integer) <= now()
         AND (p_scope = 'team' OR o.owner_email = v.actor_email)
       ORDER BY k.call_at DESC LIMIT 200) q), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.demo_outcome_needing(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.demo_outcome_needing(text) TO authenticated, service_role;

-- The automation event: a demo outcome set (any writer), with the outcome.
CREATE FUNCTION public.automation_4847_event_from_demo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.outcome IS NOT NULL AND NEW.outcome IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.outcome END)
     AND EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = NEW.record_id AND x.pipeline = 'hosts') THEN
    INSERT INTO public.outreach_events (record_id, pipeline, kind, detail, actor)
    VALUES (NEW.record_id, 'hosts', 'demo_outcome', jsonb_build_object('outcome', NEW.outcome, 'booking_id', NEW.booking_id),
            COALESCE(NEW.outcome_by, 'system'));
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.automation_4847_event_from_demo() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automation_4847_event_from_demo() TO service_role;
CREATE TRIGGER automation_4847_event_from_demo AFTER INSERT OR UPDATE OF outcome ON public.crm_record_demos
  FOR EACH ROW EXECUTE FUNCTION public.automation_4847_event_from_demo();

-- Copied from 20290114084847_issue_4847_m6_automations.sql; #4847 M55: a demo outcome starts an automation on that outcome.
CREATE OR REPLACE FUNCTION public.automation_4847_matches(p_a public.automations, p_kind text, p_pipeline text, p_detail jsonb, p_card jsonb)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p_a.trigger->>'kind' = p_kind
     AND COALESCE(p_a.trigger->>'pipeline', p_pipeline) = p_pipeline
     AND CASE p_kind
           WHEN 'stage_entered' THEN p_a.trigger->>'stage' = p_detail->>'stage'
           WHEN 'grade_set' THEN p_a.trigger->>'grade' = p_detail->>'grade'
           WHEN 'call_outcome' THEN p_a.trigger->>'outcome' = p_detail->>'outcome'
           WHEN 'demo_outcome' THEN p_a.trigger->>'outcome' = p_detail->>'outcome'
           ELSE false END
     AND (NOT (p_a.filters ? 'icp') OR p_a.filters->'icp' @> to_jsonb(COALESCE(p_card->>'icp', '')))
     AND (NOT (p_a.filters ? 'country') OR p_a.filters->'country' @> to_jsonb(COALESCE(p_card->>'country', '')))
     AND (NOT (p_a.filters ? 'grade') OR p_a.filters->'grade' @> to_jsonb(COALESCE(p_card->>'grade', '')))
$$;
REVOKE ALL ON FUNCTION public.automation_4847_matches(public.automations, text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automation_4847_matches(public.automations, text, text, jsonb, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. The engine, the outcome trigger, the Gmail ingest and the automation editor (replaced in place)
-- ---------------------------------------------------------------------------
-- Copied from 20290115224847_issue_4847_m43_round_emails_booking_moves.sql; #4847 M55: "No reply after N touches: mark Lost?"
-- (suggest_lost) on a New lead or Reaching out card at the touch rules' count, shown even while the call schedule has it
-- parked; "Log how the demo went" once the demo's END time passes with no outcome, at any stage before Demo held.
CREATE OR REPLACE FUNCTION public.crm_next_action_compute(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c public.crm_records; x public.crm_record_pipelines; cfg jsonb := public.crm_call_schedule_cfg();
  v_zone text; v_now timestamptz := now(); v_owner text; v_since timestamptz; v_rounds integer; v_round integer;
  a public.crm_alerts; d record; t public.crm_upload_tokens; v_applied timestamptz; v_due timestamptz; v_called boolean;
  v_in timestamptz; w public.ops_work_cards; v_call_day integer; v_last_sale timestamptz;
  v_out jsonb; v_title text; v_cb_id uuid; v_cb_at timestamptz;
  v_t jsonb; v_th integer; v_end timestamptz;                                                        -- #4847 M55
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

  -- #4847 M55: six touches with no reply (the touch rules' count) suggest Lost. A person confirms or dismisses it; it is
  -- never applied. It shows even while the call schedule has the card parked.
  IF x.stage IN ('prospect', 'contacted') THEN
    v_t := public.touches_summary(p_record, NULL);
    v_th := COALESCE(x.lost_suggest_from, (public.touches_rules_cfg()->>'lost_after')::integer, 6);
    IF COALESCE((v_t->>'touches')::integer, 0) >= v_th THEN
      RETURN jsonb_build_object('action', 'suggest_lost', 'key', 'suggest_lost:' || v_th,
        'title', format('No reply after %s touches: mark Lost?', v_t->>'touches'), 'verb', 'suggest_lost',
        'due_at', NULL, 'due_now', true, 'owner', v_owner, 'make', true,
        'closes', format('Closes when Lost is confirmed or the suggestion is dismissed (it comes back after %s more touches), or when they reply.',
                         COALESCE((public.touches_rules_cfg()->>'snooze_touches')::integer, 3)),
        'meta', jsonb_build_object('touches', (v_t->>'touches')::integer, 'threshold', v_th, 'last_channel', v_t->>'last_channel',
                                   'last_at', v_t->'last_at', 'no_reply_since', v_t->'no_reply_since', 'parked', x.parked_until IS NOT NULL,
                                   'reason', format('No reply after %s touches (calls, emails, WhatsApp)', v_t->>'touches')));
    END IF;
  END IF;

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

  -- #4847 M55: once the demo's end time passes with no outcome, before Demo held: Log how the demo went.
  IF d.booking_id IS NOT NULL THEN
    v_end := d.call_at + make_interval(mins => COALESCE((SELECT k.duration_minutes FROM public.book_call_leads k WHERE k.id = d.booking_id), 30)::integer);
  END IF;
  IF x.stage IN ('prospect', 'contacted', 'replied', 'meeting') AND d.booking_id IS NOT NULL AND d.outcome IS NULL
     AND d.status IN ('booked', 'moved') AND v_end <= v_now THEN
    RETURN jsonb_build_object('action', 'log_demo', 'key', 'log_demo:' || d.booking_id, 'title', 'Log how the demo went', 'verb', 'set_outcome',
      'due_at', d.call_at + interval '2 hours', 'owner', v_owner, 'make', true,
      'closes', 'Closes when the demo outcome is set. Held moves the card to Demo held; No-show asks to rebook.',
      'meta', jsonb_build_object('booking_id', d.booking_id, 'call_at', d.call_at, 'ends_at', v_end));
  END IF;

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
    -- #4847 M55: Log how the demo went is above (from the demo's end time); until then the demo's own task or Hold the demo.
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

-- Copied from 20290115224847_issue_4847_m43_round_emails_booking_moves.sql; #4847 M55: a "mark Lost?" closes as dismissed
-- or as they replied.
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
  IF o.action = 'suggest_lost' AND p_new->>'action' IS DISTINCT FROM 'suggest_lost' THEN                    -- #4847 M55
    IF EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = o.record_id AND x.pipeline = 'hosts'
                AND x.lost_suggest_from > COALESCE((o.meta->>'threshold')::integer, 0)) THEN
      RETURN 'dismissed: it comes back after more touches with no reply';
    END IF;
    IF (SELECT x.stage FROM public.crm_record_pipelines x WHERE x.record_id = o.record_id AND x.pipeline = 'hosts') = o.stage THEN
      RETURN 'they replied';
    END IF;
  END IF;
  v_stage := (SELECT x.stage FROM public.crm_record_pipelines x WHERE x.record_id = o.record_id AND x.pipeline = 'hosts');
  IF v_stage IS DISTINCT FROM o.stage THEN
    RETURN 'No longer needed: the card moved to ' || COALESCE(public.crm_stage_def('hosts', v_stage)->>'label', v_stage);
  END IF;
  RETURN 'No longer needed';
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_close_reason(public.crm_next_actions, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_engine_close_reason(public.crm_next_actions, jsonb) TO service_role;

-- Copied from 20290115224847_issue_4847_m43_round_emails_booking_moves.sql; #4847 M55: History names the proof (demo outcome Yes,
-- or Held, not now; a No-show goes back to Reaching out with Rebook, the existing machine).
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
        format('%s logged the demo as held (%s): demo outcome %s', v_who, CASE NEW.outcome WHEN 'yes' THEN 'they want to go ahead' ELSE 'not now' END,
               CASE NEW.outcome WHEN 'yes' THEN 'Yes' ELSE 'Not now' END), NEW.outcome_by);
    ELSIF NEW.outcome = 'no_show' THEN
      PERFORM public.crm_engine_move(NEW.record_id, ARRAY['meeting'], 'contacted', format('%s logged that they did not come to the demo (demo outcome No-show); rebook it', v_who), NEW.outcome_by);
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    -- #4847 M43: any booking linked to the card is the proof (its scheduler link, a suggestion, the inbox, by hand).
    PERFORM public.crm_engine_book_move(NEW.record_id, NEW.booking_id, NEW.link_source, NEW.linked_by);
  END IF;
  PERFORM public.crm_engine_touch(NEW.record_id);
  IF TG_OP = 'UPDATE' AND OLD.record_id IS DISTINCT FROM NEW.record_id THEN PERFORM public.crm_engine_touch(OLD.record_id); END IF;
  RETURN NULL;
END $$;

-- Copied from 20290115184847_issue_4847_m39_email_html.sql; #4847 M55: an inbound automatic reply (its headers, p_msg.auto, or a
-- sender in the touch rules) is marked auto_reply, so it never counts as a reply.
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
  v_auto boolean := false;                                                                           -- #4847 M55
BEGIN
  IF NULLIF(p_msg->>'gmail_id', '') IS NULL OR v_from = '' THEN RAISE EXCEPTION 'invalid_message' USING ERRCODE = '22023'; END IF;
  v_dir := CASE WHEN public.gmail_4847_is_internal(v_from) OR v_from = v_mailbox THEN 'outbound' ELSE 'inbound' END;
  IF v_dir = 'inbound' THEN v_auto := public.touches_is_auto_reply(v_from, p_msg->'auto'); END IF;   -- #4847 M55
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
                                      sent_at, stage_at, logged_by, logged_via, thread_id, gmail_id, to_addresses, cc_addresses, source,
                                      auto_reply)
    VALUES (COALESCE(NULLIF(v_mid, ''), p_msg->>'gmail_id'), v_rec, v_addr, v_dir, v_mailbox, v_from, left(p_msg->>'subject', 500),
            left(regexp_replace(COALESCE(v_body, ''), '\s+', ' ', 'g'), 300), v_sent, v_stage, v_mailbox, 'gmail_sync',
            p_msg->>'thread_id', p_msg->>'gmail_id', v_to, v_cc, 'gmail_sync', v_auto)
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

-- Copied from 20290115224847_issue_4847_m43_round_emails_booking_moves.sql; #4847 M55: a demo outcome (Held and yes, Held and
-- not now, No-show) starts an automation too.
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
  IF COALESCE(p_trigger->>'kind', '') NOT IN ('stage_entered','grade_set','call_outcome','call_round','demo_outcome')
     OR (p_trigger->>'kind' = 'demo_outcome' AND (COALESCE(v_pipe, 'hosts') <> 'hosts' OR COALESCE(p_trigger->>'outcome', '') NOT IN ('yes','not_now','no_show')))
     OR (p_trigger->>'kind' = 'stage_entered' AND (v_pipe NOT IN ('hosts','creators')
         OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.crm_pipeline_def(v_pipe)->'stages') st WHERE st->>'id' = p_trigger->>'stage')))
     OR (p_trigger->>'kind' = 'grade_set' AND COALESCE(p_trigger->>'grade', '') NOT IN ('A','B','C'))
     OR (p_trigger->>'kind' = 'call_outcome' AND COALESCE(p_trigger->>'outcome', '') NOT IN
         ('no_answer','call_back','spoke_follow_up','wrong_number','not_interested','demo_booked')) THEN
    RAISE EXCEPTION 'bad_trigger: Pick what starts it: a stage, a grade, a call outcome or a demo outcome.' USING ERRCODE = '22023';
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

-- ---------------------------------------------------------------------------
-- 5. The one ready automation: "No-show: send a rebook link" (a draft, not live, not on)
-- ---------------------------------------------------------------------------
-- Its words wait for Seth: publishing them is the approval, and switching it on is his go. From the card's owner, replies
-- to the owner, with one button to the host demo scheduler. Stops when they book, reply or the card moves on.
INSERT INTO public.automations (form_id, enabled, draft, draft_rev, live_version, updated_by, name, origin, trigger, filters, stops, status)
VALUES (NULL, false,
  jsonb_build_object('v', 1, 'steps', jsonb_build_array(
    jsonb_build_object('id', 'rebook', 'type', 'email', 'name', 'Rebook link', 'to', 'person', 'from', 'owner', 'reply_to', 'owner',
      'show_answers', false, 'action_bar', 'off',
      'subject', 'Sorry we missed you, {first_name|there}',
      'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
        '<p>Hi {first_name|there},</p>'
        || '<p>We had a call booked to show you Mingla Host for {business_name|your events}, and it looks like the time didn''t work out. No problem.</p>'
        || '<p>Pick a new time that suits you and I''ll call you then.</p>'
        || '<p>Thanks,<br>{sender_first_name}</p>')),
      'button', jsonb_build_object('text', 'Pick a new time', 'to', jsonb_build_object('kind', 'scheduler:host-demo'))))),
  1, NULL, '00000000-0000-0000-0000-000000000000', 'No-show: send a rebook link', 'pipeline',
  '{"kind":"demo_outcome","pipeline":"hosts","outcome":"no_show"}'::jsonb, '{}'::jsonb,
  '{"booked":true,"replied":true,"unsub":true,"stage":true}'::jsonb, 'draft');

-- ---------------------------------------------------------------------------
-- 6. Self-checks
-- ---------------------------------------------------------------------------
DO $chk$
DECLARE v_flow jsonb;
BEGIN
  SELECT a.draft INTO v_flow FROM public.automations a WHERE a.name = 'No-show: send a rebook link' AND a.trigger->>'kind' = 'demo_outcome';
  IF NOT (public.automation_validate_flow(v_flow, 'hosts')->>'ok')::boolean THEN
    RAISE EXCEPTION 'M55: the rebook automation''s flow does not validate: %', public.automation_validate_flow(v_flow, 'hosts');
  END IF;
  IF EXISTS (SELECT 1 FROM public.automations a WHERE a.trigger->>'kind' = 'demo_outcome' AND (a.enabled OR a.live_version IS NOT NULL OR a.status <> 'draft')) THEN
    RAISE EXCEPTION 'M55: the rebook automation must ship off and not live';
  END IF;
  IF (SELECT (value->>'counting_since') FROM public.ops_settings WHERE key = 'touch_rules') IS NULL THEN
    RAISE EXCEPTION 'M55: touch_rules.counting_since is missing';
  END IF;
END
$chk$;

COMMIT;
