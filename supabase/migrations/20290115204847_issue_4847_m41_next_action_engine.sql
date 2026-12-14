-- Issue #4847 M41: the next-action engine (design approved by Seth on 13 Dec 2026).
--
-- Every open host card has ONE next action, with a due time and an owner. The server works it out
-- from the stage and the facts (crm_next_action_compute), keeps it in crm_next_actions (one row per
-- open host card, the single read for the host card's Next line, Next up and the Pipeline board),
-- makes it a real Work card (ops_work_cards.engine_record_id, at most one open per host card) and
-- closes it by itself, with the reason, when the thing is done. Stage moves happen only on proof
-- and are written to History with it.
--
--   1. Settings      ops_settings 'call_schedule': on (the call schedule), tasks_on (the engine makes
--                    Work cards and the 5-minute sweep runs), rounds 6, gap 2 working days, park 60
--                    days, daily calls, lead; the team is the nightly sweep's own list ('cadence_sweep'). Ships with both switches off: applying this makes
--                    no Work card until a person turns tasks on in Work › Settings › Call schedule.
--   2. crm_next_actions  one row per open hosts card: action, key, title, verb, due, owner, what closes
--                    it, the Work card, push (new time + reason), hand (to another person), lead told.
--   3. ops_work_cards gains engine_record_id + engine_action_key. An engine card cannot be closed,
--                    archived or deleted by hand (it closes by its condition); it can be pushed. Its people:
--                    the action's owner owns it; the host card's other owners, else the team lead, watch.
--   4. The rules (crm_next_action_compute), per stage:
--        Prospect · Contacted   Call round n of R (grade first when ungraded; a new A-lead is due within
--                               the hour); due on the date the schedule set, 17:00 in the card's time zone.
--                               After the schedule: Park (M42); after the one more round: decide (park
--                               again or Lost by hand).
--        Replied (legacy)       Answer them and book the demo, 1 working day after the reply.
--        Demo booked            the open demo Work card (Confirm / Reconfirm, #4640, not doubled), then
--                               Log how the demo went, 2 h after the call. No booking: book or link it.
--        Demo held              Send setup request, same day 18:00 (one click, the owner sends).
--                               Not now: follow up or park, 1 working day.
--        Setting up             Chase what's missing (reminders go by themselves day 3 and 7; the call is
--                               day 10) · Review and apply · Get the first event live (7 days after apply).
--        Onboarded (legacy)     Get the first event live, 7 days.
--        Live                   Check-in call at 7 days live with no paid order.
--        First sale · Selling   Check-in call when there is no sale in 60 days.
--        No owner               Assign it (now). Parked: no action, back by itself.
--        Any open alert (They replied, Missed call, Call promise, Setup review, the day-10 call…) is the
--        action while it is open.
--   5. Stage moves on proof (History says what proved it): demo outcome Yes or Not now -> Demo held;
--      No show -> back to Reaching out with "Rebook the demo" (Replied is a legacy stage no card may
--      enter, INVARIANT crm-legacy-stage-no-entry); a linked booking -> Demo booked; setup request
--      sent -> Setting up; a first paid order on a Live card -> First sale. Setup applied keeps the card
--      in Setting up (Onboarded is legacy) with "Get the first event live"; Live still sets itself.
--   6. Triggers on touches, stage, park, owners, demos, bookings, alerts, setup requests and applies
--      re-work a card's action at once (a failure never blocks the person: the sweep catches up).
--   7. Reads: crm_next_action_get (the host card), work_next_up (four boxes: Overdue, Due today, Coming
--      up, Needs an owner / a date; scopes mine, person, team), crm_next_actions_board (Pipeline marks
--      and column counts), crm_record_work and ops_card_lite say which cards are Auto.
--   8. Person actions: crm_next_action_push (a new time, with a reason), crm_next_action_hand.
--
-- Invariant I-NEXT-ACTION-ONE-OPEN-TASK-PER-CARD (#4847): at most one open engine Work card
--   per host card (unique index ops_work_cards_engine_open); a changed action closes the old card with its
--   reason before the new one opens. Test: issue_4847_next_action_engine.implementor.pg17.test.sql.
-- Invariant I-NEXT-ACTION-ENGINE-TASK-CLOSES-BY-CONDITION (#4847): an engine Work card is
--   never closed, archived or deleted by hand (ops_work_cards_engine_guard); only the engine closes it.
--   Same test.
-- Invariant I-NEXT-ACTION-STAGE-MOVES-ON-PROOF (#4847): the engine moves a stage only through
--   the proof guard and writes the proof to History. Same test.
--
-- Probe M41:
--   before: select to_regclass('public.crm_next_actions');   -- NULL
--   after:  select count(*) from public.crm_next_actions;     -- 0 until the first sync
-- Rollback (no down file; in order): DROP the triggers named crm_zz_next_action_*, ops_4398_a_engine_guard and
--   ops_work_cards_engine_guard_delete; DROP the functions named crm_next_action_*, crm_engine_*,
--   crm_call_schedule_cfg and crm_next_actions_board; restore work_next_up from
--   20290114084847_issue_4847_m6_automations.sql, crm_record_work from
--   20290115074847_issue_4847_m28_demo_tasks.sql and ops_card_lite from
--   20280624014255_issue_4255_work_v2_functions.sql; DROP TABLE crm_next_actions; DROP the two
--   ops_work_cards columns; DELETE the 'call_schedule' setting.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────────────────────────── 1. settings ─────────────────────────────
-- The settings key list (last set in 20290114134847_issue_4847_m7_calls.sql) gains 'call_schedule'.
ALTER TABLE public.ops_settings DROP CONSTRAINT ops_settings_key_check;
ALTER TABLE public.ops_settings ADD CONSTRAINT ops_settings_key_check CHECK (key = ANY (ARRAY['auto_steps', 'brand_auto_cards', 'brand_auto_since',
  'marketing_owner', 'follow_through_since', 'auto_promo_cards', 'tap_to_pay_release', 'auto_card_routes', 'native_connect_onboarding',
  'cadence_sweep', 'outreach_runner', 'pressone', 'call_ai', 'storage', 'whatsapp', 'gmail', 'call_schedule']));
INSERT INTO public.ops_settings (key, value, updated_by)
VALUES ('call_schedule',
        jsonb_build_object('on', false, 'tasks_on', false, 'rounds', 6, 'gap_days', 2, 'park_days', 60, 'daily_calls', 10,
                           'lead', NULL, 'off_reason', NULL, 'off_by', NULL, 'off_at', NULL),
        'system')
ON CONFLICT (key) DO NOTHING;

CREATE FUNCTION public.crm_call_schedule_cfg() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  -- The team is the nightly sweep's own (one list: ops_settings 'cadence_sweep'.team).
  SELECT jsonb_build_object('on', false, 'tasks_on', false, 'rounds', 6, 'gap_days', 2, 'park_days', 60, 'daily_calls', 10, 'lead', NULL)
         || (COALESCE((SELECT s.value FROM public.ops_settings s WHERE s.key = 'call_schedule'), '{}'::jsonb) - 'team')
         || jsonb_build_object('team', COALESCE((SELECT s.value->'team' FROM public.ops_settings s WHERE s.key = 'cadence_sweep'), '[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.crm_call_schedule_cfg() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_call_schedule_cfg() TO service_role;

-- ───────────────────────────── 2. the one next action per card ─────────────────────────────
CREATE TABLE public.crm_next_actions (
  record_id      uuid PRIMARY KEY REFERENCES public.crm_records(id) ON DELETE CASCADE,
  pipeline       text NOT NULL DEFAULT 'hosts' CHECK (pipeline = 'hosts'),
  action         text NOT NULL CHECK (action ~ '^[a-z_]{2,30}$'),
  action_key     text NOT NULL CHECK (char_length(action_key) BETWEEN 2 AND 200),
  stage          text NOT NULL,
  title          text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  verb           text NOT NULL DEFAULT 'open',
  due_at         timestamptz,                 -- the effective due (a push wins)
  base_due_at    timestamptz,                 -- what the rules said
  owner_email    text,                        -- the effective owner (a hand-over wins)
  closes         text NOT NULL DEFAULT '',
  meta           jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(meta) = 'object'),
  card_id        uuid,                        -- the engine Work card, or the demo Work card it points at
  makes_card     boolean NOT NULL DEFAULT false,
  zone           text NOT NULL DEFAULT 'Africa/Lagos',
  since          timestamptz NOT NULL DEFAULT now(),   -- when this action (this key) started
  pushed_due_at  timestamptz,
  pushed_reason  text CHECK (pushed_reason IS NULL OR char_length(pushed_reason) BETWEEN 3 AND 300),
  pushed_by      text,
  pushed_at      timestamptz,
  handed_to      text,
  handed_by      text,
  handed_at      timestamptz,
  lead_told_at   timestamptz,
  lead_told_to   text,
  synced_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_next_actions_push_set CHECK ((pushed_due_at IS NULL) = (pushed_reason IS NULL))
);
CREATE INDEX crm_next_actions_by_owner ON public.crm_next_actions (owner_email, due_at);
CREATE INDEX crm_next_actions_by_due ON public.crm_next_actions (due_at) WHERE action NOT IN ('parked','none');
CREATE INDEX crm_next_actions_by_card ON public.crm_next_actions (card_id) WHERE card_id IS NOT NULL;
ALTER TABLE public.crm_next_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_next_actions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_next_actions TO service_role;

-- ───────────────────────────── 3. engine Work cards ─────────────────────────────
ALTER TABLE public.ops_work_cards
  ADD COLUMN engine_record_id uuid REFERENCES public.crm_records(id) ON DELETE SET NULL,
  ADD COLUMN engine_action_key text CHECK (engine_action_key IS NULL OR char_length(engine_action_key) BETWEEN 2 AND 200);
CREATE UNIQUE INDEX ops_work_cards_engine_open ON public.ops_work_cards (engine_record_id)
  WHERE engine_record_id IS NOT NULL AND status <> 'done' AND archived_at IS NULL;
CREATE INDEX ops_work_cards_engine_any ON public.ops_work_cards (engine_record_id, closed_at DESC) WHERE engine_record_id IS NOT NULL;

-- An engine card closes by its condition only (the engine sets mingla.engine_close for its own writes).
CREATE FUNCTION public.ops_work_cards_engine_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE v_closes text;
BEGIN
  IF COALESCE(current_setting('mingla.engine_close', true), '') = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  SELECT n.closes INTO v_closes FROM public.crm_next_actions n WHERE n.record_id = OLD.engine_record_id;
  IF TG_OP = 'DELETE' OR (NEW.status = 'done' AND OLD.status <> 'done') OR (NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL) THEN
    RAISE EXCEPTION '%', 'engine_task: This task closes by itself. ' || COALESCE(NULLIF(v_closes, ''), 'It closes when the thing is done.')
      || ' Push it to a new time instead.' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
-- No column list: a board drag changes status_id and ops_4255_a_status_sync (it runs first, by name) sets status.
-- Named to run after that and before ops_4398_review_guard, so the refusal says why.
CREATE TRIGGER ops_4398_a_engine_guard BEFORE UPDATE ON public.ops_work_cards
  FOR EACH ROW WHEN (OLD.engine_record_id IS NOT NULL AND OLD.status <> 'done' AND (NEW.status = 'done' OR NEW.archived_at IS NOT NULL))
  EXECUTE FUNCTION public.ops_work_cards_engine_guard();
CREATE TRIGGER ops_work_cards_engine_guard_delete BEFORE DELETE ON public.ops_work_cards
  FOR EACH ROW WHEN (OLD.engine_record_id IS NOT NULL AND OLD.status <> 'done') EXECUTE FUNCTION public.ops_work_cards_engine_guard();

-- ───────────────────────────── 4. helpers ─────────────────────────────
CREATE FUNCTION public.crm_engine_zone(p_record uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT COALESCE(public.crm_4847_card_zone(p_record), 'Africa/Lagos') $$;

-- A local day and time in a zone, as a moment.
CREATE FUNCTION public.crm_engine_at(p_day date, p_time time, p_zone text) RETURNS timestamptz
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT (p_day + p_time) AT TIME ZONE p_zone $$;

-- n working days (Mon to Fri) after a moment, same local time.
CREATE FUNCTION public.crm_engine_wd_after(p_t timestamptz, p_n integer, p_zone text) RETURNS timestamptz
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT (public.crm_4571_working_days_after((p_t AT TIME ZONE p_zone)::date, p_n) + (p_t AT TIME ZONE p_zone)::time) AT TIME ZONE p_zone $$;

-- The end of the 5th working day from today: the Coming up window and the Work card horizon.
CREATE FUNCTION public.crm_engine_window_end(p_zone text, p_now timestamptz DEFAULT now()) RETURNS timestamptz
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT (public.crm_4571_working_days_after((p_now AT TIME ZONE p_zone)::date, 5) + time '23:59:59') AT TIME ZONE p_zone $$;

-- When the card entered the stage it is in.
CREATE FUNCTION public.crm_engine_stage_since(p_record uuid, p_stage text) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT max(a.occurred_at) FROM public.crm_activity a
      WHERE a.record_id = p_record AND a.kind = 'stage_move' AND a.to_stage = p_stage AND COALESCE(a.pipeline, 'hosts') = 'hosts'),
    (SELECT x.joined_at FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = 'hosts'),
    (SELECT c.created_at FROM public.crm_records c WHERE c.id = p_record))
$$;

-- A paid order on the brand (since a moment, or ever).
CREATE FUNCTION public.crm_engine_paid(p_brand uuid, p_since timestamptz DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p_brand IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
     WHERE e.brand_id = p_brand AND o.payment_status IN ('paid', 'partially_refunded', 'partial_refund')
       AND (p_since IS NULL OR o.created_at >= p_since))
$$;

-- "Tue 15 Dec, 12:00" in the card's zone.
CREATE FUNCTION public.crm_engine_when(p_t timestamptz, p_zone text) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT CASE WHEN p_t IS NULL THEN 'no date' ELSE to_char(p_t AT TIME ZONE p_zone, 'FMDy FMDD Mon, HH24:MI') END $$;

-- The card's latest linked demo (cancelled and declined ones do not count).
CREATE FUNCTION public.crm_engine_demo(p_record uuid)
RETURNS TABLE (booking_id uuid, call_at timestamptz, status text, outcome text, outcome_at timestamptz, outcome_by text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT k.id, k.call_at, k.status, d.outcome, d.outcome_at, d.outcome_by
    FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
   WHERE d.record_id = p_record AND k.status NOT IN ('cancelled', 'declined')
   ORDER BY k.call_at DESC NULLS LAST LIMIT 1
$$;

-- A History line on the host card (system, no actor).
CREATE FUNCTION public.crm_engine_history(p_record uuid, p_body text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', NULL, 'system', left(p_body, 4000), clock_timestamp(), clock_timestamp(), 'hosts')
$$;

-- The rule helpers run only inside the engine's own SECURITY DEFINER functions: nobody calls them directly.
REVOKE ALL ON FUNCTION public.crm_engine_zone(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.crm_engine_stage_since(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.crm_engine_paid(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.crm_engine_demo(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.crm_engine_history(uuid, text) FROM PUBLIC, anon, authenticated;
-- The four time helpers (plain SQL, no owner rights) were left with the default PUBLIC EXECUTE; every crm_
-- helper is service-role only (found by the #3802 XA-1 catalog check, as M24 did for two earlier helpers).
REVOKE ALL ON FUNCTION public.crm_engine_at(date, time, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_engine_at(date, time, text) TO service_role;
REVOKE ALL ON FUNCTION public.crm_engine_wd_after(timestamptz, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_engine_wd_after(timestamptz, integer, text) TO service_role;
REVOKE ALL ON FUNCTION public.crm_engine_window_end(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_engine_window_end(text, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.crm_engine_when(timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_engine_when(timestamptz, text) TO service_role;

-- ───────────────────────────── 5. the rules ─────────────────────────────
-- What the card's one next action is now. NULL: the card is not open (Lost, Passed, gone).
-- Keys: action, key, title, verb, due_at (null with due_now = "from when it started"), owner, closes,
-- make (the engine makes a Work card), card_id (an existing card it points at), meta.
CREATE FUNCTION public.crm_next_action_compute(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c public.crm_records; x public.crm_record_pipelines; cfg jsonb := public.crm_call_schedule_cfg();
  v_zone text; v_now timestamptz := now(); v_owner text; v_since timestamptz; v_rounds integer; v_round integer;
  a public.crm_alerts; d record; t public.crm_upload_tokens; v_applied timestamptz; v_due timestamptz; v_called boolean;
  v_in timestamptz; w public.ops_work_cards; v_call_day integer; v_last_sale timestamptz;
  v_out jsonb; v_title text;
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

  -- A demo linked by hand to a card below Demo booked: move it (the scheduler link moves it by itself).
  IF x.stage IN ('prospect', 'contacted', 'replied') AND d.booking_id IS NOT NULL AND d.outcome IS NULL AND d.call_at > v_now THEN
    RETURN jsonb_build_object('action', 'move_to_demo', 'key', 'move_to_demo:' || d.booking_id, 'title', 'Move to Demo booked · a demo is linked',
      'verb', 'open', 'due_at', NULL, 'due_now', true, 'owner', v_owner, 'make', true,
      'closes', 'Closes when the card is in Demo booked.', 'meta', jsonb_build_object('booking_id', d.booking_id, 'call_at', d.call_at));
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

-- Why the old action is over, in plain words (for History and the closed card).
CREATE FUNCTION public.crm_engine_close_reason(o public.crm_next_actions, p_new jsonb) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_who text; v_text text; v_stage text; a public.crm_alerts;
BEGIN
  IF p_new IS NULL THEN RETURN 'the card closed'; END IF;
  IF p_new->>'action' = 'parked' THEN RETURN 'the card was parked'; END IF;
  IF o.action IN ('call_round', 'check_in') THEN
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

-- An engine Work card closes (the engine's own write: the guard lets it through).
CREATE FUNCTION public.crm_engine_card_close(p_card uuid, p_reason text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_ok boolean;
BEGIN
  PERFORM set_config('mingla.engine_close', 'on', true);
  v_ok := public.issue_4847_demo_task_close(p_card, left('Closed by: ' || p_reason, 500), NULL);
  PERFORM set_config('mingla.engine_close', '', true);
  RETURN v_ok;
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_card_close(uuid, text) FROM PUBLIC, anon, authenticated;

-- A unique open-card title (Work card titles are unique among open cards).
CREATE FUNCTION public.crm_engine_card_title(p_title text, p_name text, p_record uuid, p_card uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v text := left(btrim(regexp_replace(p_title || ' · ' || COALESCE(NULLIF(btrim(p_name), ''), 'Host card'), '[\r\n]+', ' ', 'g')), 150);
BEGIN
  IF EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.title_key = public.crm_name_key(v) AND w.status <> 'done'
               AND w.archived_at IS NULL AND w.parent_id IS NULL AND w.id IS DISTINCT FROM p_card) THEN
    v := left(v, 150) || ' · ' || left(p_record::text, 4);
  END IF;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_card_title(text, text, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Who is on an engine Work card. Every open Work card needs an owner and a watcher, never the same person
-- (ops_4571_card_people_check). Owner: the action's owner; nobody owns the host card: the team lead (to
-- assign it), else the first of the call team, else an owner of Admin. Watchers: the host card's other
-- owners, else the team lead, else the first other person on the call team, else an owner of Admin.
CREATE FUNCTION public.crm_engine_card_people(p_record uuid, p_owner text, OUT owners text[], OUT watchers text[])
RETURNS record
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE cfg jsonb := public.crm_call_schedule_cfg(); v_lead text := NULLIF(lower(btrim(COALESCE(public.crm_call_schedule_cfg()->>'lead', ''))), '');
        v_team text[]; v_admins text[]; v_owner text;
BEGIN
  v_team := ARRAY(SELECT lower(btrim(e)) FROM jsonb_array_elements_text(COALESCE(cfg->'team', '[]')) e);
  v_admins := ARRAY(SELECT lower(u.email) FROM public.admin_users u WHERE u.role = 'owner' AND u.status = 'active' ORDER BY u.accepted_at NULLS LAST, u.email);
  v_owner := COALESCE(NULLIF(lower(btrim(p_owner)), ''), v_lead, v_team[1], v_admins[1]);
  owners := CASE WHEN v_owner IS NULL THEN ARRAY[]::text[] ELSE ARRAY[v_owner] END;
  watchers := ARRAY(SELECT o.owner_email FROM public.crm_record_owners o
                     WHERE o.record_id = p_record AND (o.pipeline IS NULL OR o.pipeline = 'hosts') AND o.owner_email IS DISTINCT FROM v_owner
                     ORDER BY o.is_main DESC, o.added_at LIMIT 9);
  IF cardinality(watchers) = 0 THEN
    watchers := ARRAY(SELECT x FROM unnest(ARRAY[v_lead] || v_team || v_admins) WITH ORDINALITY u(x, n)
                       WHERE x IS NOT NULL AND x IS DISTINCT FROM v_owner GROUP BY x ORDER BY min(n) LIMIT 1);
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_card_people(uuid, text) FROM PUBLIC, anon, authenticated;

-- ───────────────────────────── 6. sync: make, re-date, close ─────────────────────────────
CREATE FUNCTION public.crm_next_action_sync(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  n jsonb; o public.crm_next_actions; r public.crm_next_actions; w public.ops_work_cards; cfg jsonb := public.crm_call_schedule_cfg();
  v_guard text := COALESCE(current_setting('mingla.engine_sync', true), ''); v_reason text; v_key text; v_zone text;
  v_owner text; v_due timestamptz; v_make boolean; v_name text; v_title text; v_card uuid; v_stage text; v_fresh boolean := false;
  v_before jsonb; v_people record;
BEGIN
  IF p_record IS NULL OR position(p_record::text IN v_guard) > 0 THEN RETURN NULL; END IF;
  PERFORM set_config('mingla.engine_sync', v_guard || ',' || p_record::text, true);
  PERFORM pg_advisory_xact_lock(hashtextextended('crm_next_action:' || p_record::text, 4847));
  n := public.crm_next_action_compute(p_record);
  SELECT * INTO o FROM public.crm_next_actions a WHERE a.record_id = p_record FOR UPDATE;
  SELECT * INTO w FROM public.ops_work_cards c WHERE c.engine_record_id = p_record AND c.status <> 'done' AND c.archived_at IS NULL;
  v_zone := public.crm_engine_zone(p_record);

  IF n IS NULL THEN
    IF w.id IS NOT NULL THEN
      v_reason := CASE WHEN o.record_id IS NOT NULL THEN public.crm_engine_close_reason(o, NULL) ELSE 'the card closed' END;
      PERFORM public.crm_engine_card_close(w.id, v_reason);
      PERFORM public.crm_engine_history(p_record, format('Task closed by itself: %s · closed because: %s', COALESCE(o.title, w.title), v_reason));
    END IF;
    DELETE FROM public.crm_next_actions a WHERE a.record_id = p_record;
    PERFORM set_config('mingla.engine_sync', v_guard, true);
    RETURN NULL;
  END IF;

  v_key := n->>'key';
  v_stage := (SELECT x.stage FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = 'hosts');
  -- Same action, but its condition was met again (a call logged on the same round): it closed.
  IF o.record_id IS NOT NULL AND o.action_key = v_key AND o.action IN ('call_round', 'check_in')
     AND EXISTS (SELECT 1 FROM public.crm_activity t WHERE t.record_id = p_record AND t.kind = 'touch' AND t.call_outcome IS NOT NULL AND t.occurred_at >= o.since) THEN
    v_fresh := true;
  END IF;

  IF o.record_id IS NULL OR o.action_key <> v_key OR v_fresh THEN
    IF o.record_id IS NOT NULL THEN
      v_reason := public.crm_engine_close_reason(o, n);
      IF w.id IS NOT NULL THEN
        -- History only for a task that was a real Work card.
        PERFORM public.crm_engine_card_close(w.id, v_reason);
        PERFORM public.crm_engine_history(p_record, format('Task closed by itself: %s · closed because: %s', o.title, v_reason));
        w := NULL;
      END IF;
    END IF;
    INSERT INTO public.crm_next_actions AS a (record_id, action, action_key, stage, title, verb, closes, meta, since, zone)
    VALUES (p_record, n->>'action', v_key, v_stage, left(n->>'title', 200), COALESCE(n->>'verb', 'open'), COALESCE(n->>'closes', ''), COALESCE(n->'meta', '{}'::jsonb), clock_timestamp(), v_zone)
    ON CONFLICT (record_id) DO UPDATE SET action = EXCLUDED.action, action_key = EXCLUDED.action_key, stage = EXCLUDED.stage, since = EXCLUDED.since,
      pushed_due_at = NULL, pushed_reason = NULL, pushed_by = NULL, pushed_at = NULL,
      handed_to = NULL, handed_by = NULL, handed_at = NULL, lead_told_at = NULL, lead_told_to = NULL, card_id = NULL;
    SELECT * INTO o FROM public.crm_next_actions a WHERE a.record_id = p_record;
  END IF;

  v_owner := COALESCE(o.handed_to, n->>'owner');
  v_due := COALESCE(o.pushed_due_at, (n->>'due_at')::timestamptz, CASE WHEN COALESCE((n->>'due_now')::boolean, false) THEN o.since END);
  v_make := COALESCE((n->>'make')::boolean, false);
  UPDATE public.crm_next_actions a SET title = left(n->>'title', 200), verb = COALESCE(n->>'verb', 'open'), stage = v_stage,
         base_due_at = COALESCE((n->>'due_at')::timestamptz, CASE WHEN COALESCE((n->>'due_now')::boolean, false) THEN o.since END),
         due_at = v_due, owner_email = v_owner, closes = COALESCE(n->>'closes', ''), meta = COALESCE(n->'meta', '{}'::jsonb),
         makes_card = v_make, zone = v_zone, synced_at = clock_timestamp(),
         card_id = CASE WHEN NOT v_make THEN (n->>'card_id')::uuid ELSE a.card_id END
   WHERE a.record_id = p_record RETURNING * INTO r;

  -- The Work card: made when tasks are on and it is due within the Coming up window (5 working days).
  IF NOT v_make THEN
    IF w.id IS NOT NULL THEN
      PERFORM public.crm_engine_card_close(w.id, COALESCE(v_reason, 'No longer needed'));
    END IF;
  ELSIF w.id IS NULL THEN
    IF COALESCE((cfg->>'tasks_on')::boolean, false) AND v_due IS NOT NULL AND v_due <= public.crm_engine_window_end(v_zone) THEN
      v_name := (SELECT c.name FROM public.crm_records c WHERE c.id = p_record);
      v_title := public.crm_engine_card_title(r.title, v_name, p_record, NULL);
      INSERT INTO public.ops_work_cards (title, instructions, done_means, status, due_on, due_source, sprint_id, plan,
                                         created_by, created_via, updated_by, updated_via, auto_key, engine_record_id, engine_action_key)
      VALUES (v_title,
              left(format('The next action on %s''s host card (%s). %s', COALESCE(v_name, 'this'), COALESCE(public.crm_stage_def('hosts', v_stage)->>'label', v_stage), r.closes), 4000),
              left(regexp_replace(COALESCE(NULLIF(r.closes, ''), 'Closes by itself when the thing is done.'), '[\r\n]+', ' ', 'g'), 300),
              'todo', (v_due AT TIME ZONE v_zone)::date, 'explicit', public.ops_sprint_ensure(public.ops_today(NULL)), '[]'::jsonb,
              'system@usemingla.com', 'system', 'system@usemingla.com', 'system',
              'engine:' || p_record::text || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS'), p_record, v_key)
      RETURNING id INTO v_card;
      SELECT * INTO v_people FROM public.crm_engine_card_people(p_record, v_owner);
      PERFORM public.ops_people_set(v_card, v_people.owners, v_people.watchers, 'system@usemingla.com', NULL);
      INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via)
      VALUES (v_card, 'host', p_record, COALESCE(public.ops_link_label('host', p_record), 'Host card'), 'system@usemingla.com', NULL) ON CONFLICT DO NOTHING;
      PERFORM public.ops_card_event(v_card, 'system@usemingla.com', 'system', 'added', NULL, NULL, public.ops_card_snapshot(v_card), NULL, 1);
      UPDATE public.crm_next_actions a SET card_id = v_card WHERE a.record_id = p_record;
      PERFORM public.crm_engine_history(p_record, format('Task made: %s, due %s, for %s', r.title, public.crm_engine_when(v_due, v_zone),
                                                         CASE WHEN v_owner IS NULL THEN 'nobody yet (the team lead is told)' ELSE public.ops_name(v_owner) END));
    END IF;
  ELSE
    -- Keep the open card in step: title, due day, owner.
    v_name := (SELECT c.name FROM public.crm_records c WHERE c.id = p_record);
    v_title := public.crm_engine_card_title(r.title, v_name, p_record, w.id);
    IF w.title IS DISTINCT FROM v_title OR w.due_on IS DISTINCT FROM (v_due AT TIME ZONE v_zone)::date THEN
      v_before := public.ops_card_snapshot(w.id);
      UPDATE public.ops_work_cards c SET title = v_title, due_on = COALESCE((v_due AT TIME ZONE v_zone)::date, c.due_on),
             revision = c.revision + 1, updated_by = 'system@usemingla.com', updated_via = 'system', updated_at = now()
       WHERE c.id = w.id;
      PERFORM public.ops_card_event(w.id, 'system@usemingla.com', 'system', 'updated', 'The next action moved.', v_before, public.ops_card_snapshot(w.id), w.revision, w.revision + 1);
    END IF;
    SELECT * INTO v_people FROM public.crm_engine_card_people(p_record, v_owner);
    IF v_people.owners[1] IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'owner' AND p.email = v_people.owners[1]) THEN
      PERFORM public.ops_people_set(w.id, v_people.owners, v_people.watchers, 'system@usemingla.com', NULL);
    END IF;
    UPDATE public.crm_next_actions a SET card_id = w.id WHERE a.record_id = p_record AND a.card_id IS DISTINCT FROM w.id;
  END IF;

  PERFORM set_config('mingla.engine_sync', v_guard, true);
  RETURN (SELECT to_jsonb(a) FROM public.crm_next_actions a WHERE a.record_id = p_record);
END $$;
REVOKE ALL ON FUNCTION public.crm_next_action_sync(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_next_action_sync(uuid) TO service_role;

-- The trigger-side call: never blocks the person's own change (the 5-minute sweep catches up).
CREATE FUNCTION public.crm_engine_touch(p_record uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_record IS NULL OR NOT EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = 'hosts') THEN
    RETURN;
  END IF;
  BEGIN
    PERFORM public.crm_next_action_sync(p_record);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'next action sync deferred for %: %', p_record, SQLERRM;
  END;
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_touch(uuid) FROM PUBLIC, anon, authenticated;

-- ───────────────────────────── 7. stage moves on proof ─────────────────────────────
-- Moves the hosts card from one of p_from to p_to through the proof guard; History says what proved it.
CREATE FUNCTION public.crm_engine_move(p_record uuid, p_from text[], p_to text, p_proof text, p_actor text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.crm_records; v_from text; v_now timestamptz := clock_timestamp(); v_guard text := COALESCE(current_setting('mingla.engine_sync', true), '');
BEGIN
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL AND r.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND OR c.pipeline <> 'hosts' OR NOT c.stage = ANY (p_from) OR c.stage = p_to THEN RETURN false; END IF;
  v_from := c.stage;
  -- The action is re-worked once, after the move and its History line are both in.
  PERFORM set_config('mingla.engine_sync', v_guard || ',' || p_record::text, true);
  BEGIN
    UPDATE public.crm_records SET stage = p_to, stage_reason = NULL, updated_by = COALESCE(p_actor, 'system'), updated_at = v_now WHERE id = p_record;
  EXCEPTION WHEN others THEN
    PERFORM set_config('mingla.engine_sync', v_guard, true);
    PERFORM public.crm_engine_history(p_record, format('The card stays in %s: %s did not move it (%s).',
      COALESCE(public.crm_stage_def('hosts', v_from)->>'label', v_from), p_proof,
      CASE WHEN public.crm_stage_proof_missing(p_record, 'hosts', v_from, p_to) = 'required'
           THEN 'it needs ' || array_to_string((SELECT s2.required_fields FROM public.crm_stages s2 WHERE s2.pipeline = 'hosts' AND s2.id = p_to), ', ')
           WHEN public.crm_stage_proof_missing(p_record, 'hosts', v_from, p_to) IS NOT NULL
           THEN 'it needs ' || lower(left(public.crm_4847_proof_words(public.crm_stage_proof_missing(p_record, 'hosts', v_from, p_to)), 1))
                || substr(public.crm_4847_proof_words(public.crm_stage_proof_missing(p_record, 'hosts', v_from, p_to)), 2)
           ELSE split_part(SQLERRM, ':', 1) END));
    RETURN false;
  END;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
  VALUES (p_record, 'stage_move', NULL, 'system', left('On proof: ' || p_proof, 4000), v_from, p_to, v_now, v_now, 'hosts');
  PERFORM set_config('mingla.engine_sync', v_guard, true);
  PERFORM public.crm_engine_touch(p_record);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_move(uuid, text[], text, text, text) FROM PUBLIC, anon, authenticated;

-- ───────────────────────────── 8. triggers ─────────────────────────────
CREATE FUNCTION public.crm_zz_next_action_on_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.crm_engine_touch(NEW.record_id);
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_activity AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind IN ('touch', 'stage_move')) EXECUTE FUNCTION public.crm_zz_next_action_on_activity();

CREATE FUNCTION public.crm_zz_next_action_on_pipeline() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.pipeline = 'hosts' THEN PERFORM public.crm_engine_touch(NEW.record_id); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_pipeline AFTER INSERT OR UPDATE OF stage, parked_until, call_tries, grade, park_rounds ON public.crm_record_pipelines
  FOR EACH ROW EXECUTE FUNCTION public.crm_zz_next_action_on_pipeline();

CREATE FUNCTION public.crm_zz_next_action_on_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.crm_engine_touch(NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_record AFTER UPDATE OF due_on, archived_at, deleted_at, brand_id, went_live_at ON public.crm_records
  FOR EACH ROW EXECUTE FUNCTION public.crm_zz_next_action_on_record();

CREATE FUNCTION public.crm_zz_next_action_on_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN PERFORM public.crm_engine_touch(OLD.record_id); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.record_id IS DISTINCT FROM OLD.record_id) THEN PERFORM public.crm_engine_touch(NEW.record_id); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_owner AFTER INSERT OR DELETE OR UPDATE ON public.crm_record_owners
  FOR EACH ROW EXECUTE FUNCTION public.crm_zz_next_action_on_owner();

-- Demo outcome and booking link: the stage moves on proof, then the action.
CREATE FUNCTION public.crm_zz_next_action_on_demo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_who text;
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM public.crm_engine_touch(OLD.record_id); RETURN NULL; END IF;
  v_who := COALESCE(public.ops_name(NEW.outcome_by), 'someone');
  IF NEW.outcome IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.outcome END) THEN
    IF NEW.outcome IN ('yes', 'not_now') THEN
      PERFORM public.crm_engine_move(NEW.record_id, ARRAY['prospect','contacted','replied','meeting'], 'demo_held',
        format('%s logged the demo as held (%s)', v_who, CASE NEW.outcome WHEN 'yes' THEN 'they want to go ahead' ELSE 'not now' END), NEW.outcome_by);
    ELSIF NEW.outcome = 'no_show' THEN
      PERFORM public.crm_engine_move(NEW.record_id, ARRAY['meeting'], 'contacted', format('%s logged that they did not come to the demo; rebook it', v_who), NEW.outcome_by);
    END IF;
  ELSIF TG_OP = 'INSERT' AND NEW.link_source = 'card_link' THEN
    -- They booked through the card's own scheduler link: that is the proof. A link a person makes by hand
    -- (Needs linking, a merge moving demos) leaves the stage to the person: the action says to move it.
    IF EXISTS (SELECT 1 FROM public.book_call_leads k WHERE k.id = NEW.booking_id AND k.status IN ('booked', 'moved')) THEN
      PERFORM public.crm_engine_move(NEW.record_id, ARRAY['prospect','contacted','replied'], 'meeting', 'they booked a demo through the card''s scheduler link', NULL);
    END IF;
  END IF;
  PERFORM public.crm_engine_touch(NEW.record_id);
  IF TG_OP = 'UPDATE' AND OLD.record_id IS DISTINCT FROM NEW.record_id THEN PERFORM public.crm_engine_touch(OLD.record_id); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_demo AFTER INSERT OR DELETE OR UPDATE OF outcome, booking_id, record_id ON public.crm_record_demos
  FOR EACH ROW EXECUTE FUNCTION public.crm_zz_next_action_on_demo();

CREATE FUNCTION public.crm_zz_next_action_on_booking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v uuid;
BEGIN
  FOR v IN SELECT d.record_id FROM public.crm_record_demos d WHERE d.booking_id = NEW.id LOOP
    PERFORM public.crm_engine_touch(v);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_booking AFTER UPDATE OF status, call_at ON public.book_call_leads
  FOR EACH ROW EXECUTE FUNCTION public.crm_zz_next_action_on_booking();

CREATE FUNCTION public.crm_zz_next_action_on_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.pipeline = 'hosts' THEN PERFORM public.crm_engine_touch(NEW.record_id); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_alert AFTER INSERT OR UPDATE OF cleared_at, due_by ON public.crm_alerts
  FOR EACH ROW EXECUTE FUNCTION public.crm_zz_next_action_on_alert();

-- A setup request sent moves Demo held to Setting up (the proof guard still decides).
CREATE FUNCTION public.crm_zz_next_action_on_setup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.kind = 'setup' AND NEW.sent_at IS NOT NULL AND OLD.sent_at IS NULL THEN
    PERFORM public.crm_engine_move(NEW.record_id, ARRAY['demo_held'], 'setup',
      format('setup request sent by %s', CASE WHEN 'email' = ANY (NEW.sent_via) THEN 'email'
                                              WHEN NEW.sent_via && ARRAY['whatsapp','whatsapp_manual'] THEN 'WhatsApp' ELSE 'link' END), NEW.created_by);
  END IF;
  PERFORM public.crm_engine_touch(NEW.record_id);
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_setup AFTER UPDATE OF sent_at, finished_at, revoked_at ON public.crm_upload_tokens
  FOR EACH ROW EXECUTE FUNCTION public.crm_zz_next_action_on_setup();

CREATE FUNCTION public.crm_zz_next_action_on_apply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.crm_engine_touch(NEW.record_id);
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_apply AFTER INSERT OR UPDATE OF undone_at ON public.setup_applies
  FOR EACH ROW EXECUTE FUNCTION public.crm_zz_next_action_on_apply();

-- A demo Work card the engine points at closed: the card's action moves on.
CREATE FUNCTION public.crm_zz_next_action_on_card() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v uuid;
BEGIN
  FOR v IN SELECT n.record_id FROM public.crm_next_actions n WHERE n.card_id = NEW.id AND NOT n.makes_card LOOP
    PERFORM public.crm_engine_touch(v);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER crm_zz_next_action_on_card AFTER UPDATE OF status, archived_at ON public.ops_work_cards
  FOR EACH ROW WHEN (NEW.engine_record_id IS NULL AND (NEW.status = 'done' OR NEW.archived_at IS NOT NULL))
  EXECUTE FUNCTION public.crm_zz_next_action_on_card();

-- The ten trigger functions run only as triggers (no EXECUTE check when a trigger fires): nobody may call them
-- directly. They were left with the default PUBLIC EXECUTE (found by the #3802 XA-1 catalog check).
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_activity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_activity() TO service_role;
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_pipeline() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_pipeline() TO service_role;
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_record() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_record() TO service_role;
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_owner() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_owner() TO service_role;
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_demo() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_demo() TO service_role;
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_booking() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_booking() TO service_role;
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_alert() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_alert() TO service_role;
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_setup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_setup() TO service_role;
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_apply() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_apply() TO service_role;
REVOKE ALL ON FUNCTION public.crm_zz_next_action_on_card() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_zz_next_action_on_card() TO service_role;

-- ───────────────────────────── 9. reads ─────────────────────────────
-- One next action as Admin shows it.
CREATE FUNCTION public.crm_next_action_json(n public.crm_next_actions) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'record_id', n.record_id, 'action', n.action, 'key', n.action_key, 'stage', n.stage, 'what', n.title, 'verb', n.verb,
    'due', n.due_at, 'base_due', n.base_due_at, 'zone', n.zone, 'closes', n.closes, 'meta', n.meta, 'since', n.since,
    'owner', CASE WHEN n.owner_email IS NULL THEN NULL ELSE jsonb_build_object('email', n.owner_email, 'name', public.ops_name(n.owner_email)) END,
    'card_id', n.card_id, 'number', (SELECT w.number FROM public.ops_work_cards w WHERE w.id = n.card_id), 'auto', n.makes_card,
    'overdue', n.due_at IS NOT NULL AND n.due_at < now() AND n.action NOT IN ('parked', 'none'),
    'pushed', CASE WHEN n.pushed_due_at IS NULL THEN NULL ELSE jsonb_build_object('reason', n.pushed_reason, 'by', public.ops_name(n.pushed_by), 'at', n.pushed_at) END,
    'handed', CASE WHEN n.handed_to IS NULL THEN NULL ELSE jsonb_build_object('to', public.ops_name(n.handed_to), 'by', public.ops_name(n.handed_by), 'at', n.handed_at) END,
    'lead_told', CASE WHEN n.lead_told_at IS NULL THEN NULL ELSE jsonb_build_object('at', n.lead_told_at, 'to', public.ops_name(n.lead_told_to)) END)
$$;
REVOKE ALL ON FUNCTION public.crm_next_action_json(public.crm_next_actions) FROM PUBLIC, anon, authenticated;

-- The host card's Next line (re-worked when missing or older than 5 minutes).
CREATE FUNCTION public.crm_next_action_get(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; n public.crm_next_actions;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.id = p_record AND c.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO n FROM public.crm_next_actions a WHERE a.record_id = p_record;
  IF NOT FOUND OR n.synced_at < now() - interval '5 minutes' THEN
    PERFORM public.crm_engine_touch(p_record);
    SELECT * INTO n FROM public.crm_next_actions a WHERE a.record_id = p_record;
  END IF;
  IF n.record_id IS NULL THEN RETURN jsonb_build_object('record_id', p_record, 'action', NULL); END IF;
  RETURN public.crm_next_action_json(n) || jsonb_build_object(
    'lead', (SELECT CASE WHEN public.crm_call_schedule_cfg()->>'lead' IS NULL THEN NULL
                         ELSE jsonb_build_object('email', public.crm_call_schedule_cfg()->>'lead', 'name', public.ops_name(public.crm_call_schedule_cfg()->>'lead')) END),
    'tasks_on', COALESCE((public.crm_call_schedule_cfg()->>'tasks_on')::boolean, false));
END $$;
REVOKE ALL ON FUNCTION public.crm_next_action_get(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_next_action_get(uuid) TO authenticated, service_role;

-- Push: a new time, with a reason (the reason shows to the lead). An engine task cannot be deleted.
CREATE FUNCTION public.crm_next_action_push(p_record uuid, p_due timestamptz, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; n public.crm_next_actions;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO n FROM public.crm_next_actions a WHERE a.record_id = p_record FOR UPDATE;
  IF NOT FOUND OR n.action IN ('parked', 'none') THEN
    RAISE EXCEPTION 'not_found: This card has no next action to push.' USING ERRCODE = 'P0002';
  END IF;
  IF p_due IS NULL OR p_due <= now() OR p_due > now() + interval '90 days' THEN
    RAISE EXCEPTION 'invalid_due: Push it to a time after now and within 90 days.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_next_actions a SET pushed_due_at = p_due, pushed_reason = left(v_reason, 300), pushed_by = v.actor_email, pushed_at = now(),
         lead_told_at = NULL, lead_told_to = NULL
   WHERE a.record_id = p_record;
  PERFORM public.crm_engine_history(p_record, format('Task pushed: %s, to %s by %s. Why: %s', n.title, public.crm_engine_when(p_due, n.zone),
                                                     public.ops_name(v.actor_email), v_reason));
  PERFORM public.crm_next_action_sync(p_record);
  RETURN public.crm_next_action_json((SELECT a FROM public.crm_next_actions a WHERE a.record_id = p_record));
END $$;
REVOKE ALL ON FUNCTION public.crm_next_action_push(uuid, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_next_action_push(uuid, timestamptz, text) TO authenticated, service_role;

-- Hand to: another team member does this one action (the card's owners stay).
CREATE FUNCTION public.crm_next_action_hand(p_record uuid, p_email text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; n public.crm_next_actions; v_to text := lower(btrim(COALESCE(p_email, '')));
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  SELECT * INTO n FROM public.crm_next_actions a WHERE a.record_id = p_record FOR UPDATE;
  IF NOT FOUND OR n.action IN ('parked', 'none') THEN
    RAISE EXCEPTION 'not_found: This card has no next action to hand over.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.admin_users u WHERE lower(u.email) = v_to AND u.status = 'active')
     AND NOT EXISTS (SELECT 1 FROM public.admin_team_members m WHERE lower(m.email) = v_to AND m.status = 'active') THEN
    RAISE EXCEPTION 'invalid_person: Hand it to someone on the team.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_next_actions a SET handed_to = v_to, handed_by = v.actor_email, handed_at = now(), lead_told_at = NULL, lead_told_to = NULL
   WHERE a.record_id = p_record;
  PERFORM public.crm_engine_history(p_record, format('Task handed to %s: %s, by %s%s', public.ops_name(v_to), n.title, public.ops_name(v.actor_email),
                                                     COALESCE('. Why: ' || NULLIF(btrim(p_reason), ''), '')));
  PERFORM public.crm_next_action_sync(p_record);
  RETURN public.crm_next_action_json((SELECT a FROM public.crm_next_actions a WHERE a.record_id = p_record));
END $$;
REVOKE ALL ON FUNCTION public.crm_next_action_hand(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_next_action_hand(uuid, text, text) TO authenticated, service_role;

-- Pipeline board: each open card's next action and when, and per stage how many are overdue and due today.
CREATE FUNCTION public.crm_next_actions_board() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_now timestamptz := now();
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object(
    'cards', COALESCE((SELECT jsonb_object_agg(n.record_id, jsonb_build_object('what', n.title, 'due', n.due_at, 'action', n.action, 'zone', n.zone,
                         'overdue', n.due_at < v_now AND n.action NOT IN ('parked', 'none'),
                         'today', n.due_at >= v_now AND (n.due_at AT TIME ZONE n.zone)::date = (v_now AT TIME ZONE n.zone)::date,
                         'owner', n.owner_email))
                         FROM public.crm_next_actions n), '{}'::jsonb),
    'stages', COALESCE((SELECT jsonb_object_agg(s.stage, jsonb_build_object('overdue', s.o, 'today', s.t)) FROM (
                SELECT n.stage, count(*) FILTER (WHERE n.due_at < v_now AND n.action NOT IN ('parked', 'none')) AS o,
                       count(*) FILTER (WHERE n.due_at >= v_now AND (n.due_at AT TIME ZONE n.zone)::date = (v_now AT TIME ZONE n.zone)::date) AS t
                  FROM public.crm_next_actions n GROUP BY n.stage) s), '{}'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.crm_next_actions_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_next_actions_board() TO authenticated, service_role;

-- Copied from 20280624014255_issue_4255_work_v2_functions.sql; #4847 M41: says when a card is an engine task.
CREATE OR REPLACE FUNCTION public.ops_card_lite(c ops_work_cards)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('id', c.id, 'number', c.number, 'title', c.title, 'status', c.status, 'blocked', c.blocked,
    'blocked_reason', c.blocked_reason, 'person_reason', c.person_reason, 'tag', c.person_reason, 'files_url', c.files_url,
    'on_brand_plan', c.on_brand_plan, 'brand_plan_source', c.brand_plan_source, 'kind', c.kind, 'kit_step', c.kit_step,
    'due_on', c.due_on, 'close_kind', c.close_kind, 'anchor_kind', c.anchor_kind, 'anchor_id', c.anchor_id)
    || jsonb_build_object('status_id', c.status_id, 'parent_id', c.parent_id, 'depth', c.depth, 'position', c.position,
                          'estimate_minutes', c.estimate_minutes, 'goal_id', c.goal_id)  -- #4255
    || CASE WHEN c.engine_record_id IS NULL THEN '{}'::jsonb   -- #4847 M41: an engine task (Auto) and why it closed
            ELSE jsonb_build_object('auto', true, 'engine_record_id', c.engine_record_id, 'close_reason', c.close_reason) END
$function$;

-- Copied from 20290115074847_issue_4847_m28_demo_tasks.sql; #4847 M41: each card says Auto, its due time and what closes it.
CREATE OR REPLACE FUNCTION public.crm_record_work(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v       record;
  v_rec   public.crm_records;
  v_today date;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id AND c.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  v_today := public.ops_today(NULL);
  RETURN jsonb_build_object(
    'record_id', v_rec.id,
    'cards', COALESCE((
      SELECT jsonb_agg(public.ops_card_lite(c) || jsonb_build_object(
               'overdue', c.status <> 'done' AND c.due_on < v_today,
               'closed_at', c.closed_at,
               'close_reason', c.close_reason,
               'parent_number', (SELECT pc.number FROM public.ops_work_cards pc WHERE pc.id = c.parent_id),
               'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', public.ops_name(p.email)) ORDER BY p.added_at, p.email)
                                     FROM public.ops_work_people p WHERE p.card_id = c.id AND p.role = 'owner'), '[]'::jsonb),
               'watchers', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', public.ops_name(p.email)) ORDER BY p.added_at, p.email)
                                       FROM public.ops_work_people p WHERE p.card_id = c.id AND p.role = 'watcher'), '[]'::jsonb),
               'demo', public.issue_4847_demo_task_json(c.id) - 'phone',  -- #4847 M28
               'auto', c.engine_record_id IS NOT NULL,                     -- #4847 M41
               'due_at', (SELECT n.due_at FROM public.crm_next_actions n WHERE n.card_id = c.id AND c.status <> 'done'),
               'closes', (SELECT n.closes FROM public.crm_next_actions n WHERE n.card_id = c.id AND c.status <> 'done'))
             ORDER BY (c.status = 'done'), c.due_on NULLS LAST, c.number)
        FROM public.ops_work_cards c
       WHERE c.id IN (SELECT public.crm_record_work_ids(v_rec.id))
         AND (c.status <> 'done' OR c.closed_at > now() - interval '14 days')), '[]'::jsonb),
    'open_count', (SELECT count(*) FROM public.ops_work_cards c
                    WHERE c.id IN (SELECT public.crm_record_work_ids(v_rec.id)) AND c.status <> 'done'));
END;
$function$;

-- ───────────────────────────── 10. Next up: four boxes ─────────────────────────────
-- Replaces M6's twelve sections. Overdue (oldest first), Due today (by time), Coming up (the next 5
-- working days), Needs an owner (Team: cards nobody owns) or Needs a date (mine / a person: my undated
-- actions). Rows: every host card's next action, Creators alerts, and Work cards with a due date (in
-- every scope, Team too). 'closed' lists engine tasks closed in the last 10 minutes, so a row that just
-- left can fade out with its reason. 'sections' carries the boxes (the same key as before).
CREATE OR REPLACE FUNCTION public.work_next_up(p_owner text DEFAULT NULL::text, p_scope text DEFAULT 'mine'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v record; v_scope text := COALESCE(p_scope, 'mine'); v_who text; v_zone text; v_today date; v_now timestamptz := now();
  v_end timestamptz; v_boxes jsonb := '[]'::jsonb; v_key text; v_title text; v_badge integer; v_items jsonb; v_count integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_scope NOT IN ('mine', 'person', 'team') THEN
    RAISE EXCEPTION 'invalid_scope: Show mine, a person''s or the team''s.' USING ERRCODE = '22023';
  END IF;
  v_who := CASE v_scope WHEN 'mine' THEN v.actor_email WHEN 'person' THEN lower(btrim(COALESCE(p_owner, ''))) END;
  IF v_scope = 'person' AND v_who = '' THEN
    RAISE EXCEPTION 'invalid_owner: Pick the person.' USING ERRCODE = '22023';
  END IF;
  SELECT s.time_zone INTO v_zone FROM public.outreach_person_settings s WHERE s.email = COALESCE(v_who, v.actor_email);
  v_zone := COALESCE(v_zone, 'Africa/Lagos');
  v_today := (v_now AT TIME ZONE v_zone)::date;
  v_end := public.crm_engine_window_end(v_zone, v_now);

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.w4847_items (box text, item jsonb, due timestamptz, ord text) ON COMMIT DROP;
  TRUNCATE pg_temp.w4847_items;

  -- Host cards: their one next action.
  INSERT INTO pg_temp.w4847_items
  SELECT CASE WHEN n.action = 'assign' THEN CASE WHEN v_who IS NULL THEN 'need' END
              WHEN n.due_at IS NULL THEN 'need'
              WHEN n.due_at < v_now THEN 'overdue'
              WHEN (n.due_at AT TIME ZONE v_zone)::date = v_today THEN 'today'
              WHEN n.due_at <= v_end THEN 'soon' END,
         public.crm_4847_row(n.record_id, 'hosts') || public.crm_next_action_json(n) || jsonb_build_object('kind', 'next_action'),
         n.due_at, COALESCE(to_char(n.since, 'YYYYMMDDHH24MISS'), '')
    FROM public.crm_next_actions n
    JOIN public.crm_records c ON c.id = n.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
   WHERE n.action NOT IN ('parked', 'none')
     AND (v_who IS NULL OR n.owner_email = v_who);

  -- Creators (and any other pipeline): their open alerts, as before.
  INSERT INTO pg_temp.w4847_items
  SELECT CASE WHEN a.due_by IS NULL THEN 'need' WHEN a.due_by < v_now THEN 'overdue'
              WHEN (a.due_by AT TIME ZONE v_zone)::date = v_today THEN 'today' WHEN a.due_by <= v_end THEN 'soon' END,
         public.crm_4847_row(a.record_id, a.pipeline) || jsonb_build_object('kind', 'alert', 'alert_id', a.id, 'action', 'alert', 'what', a.title,
           'due', a.due_by, 'meta', a.meta - 'told', 'auto', false,
           'verb', CASE a.kind WHEN 'a_lead' THEN 'call' WHEN 'grade' THEN 'grade' WHEN 'answer_stale' THEN 'ask_again'
                               WHEN 'follow_up' THEN 'follow_up' ELSE COALESCE(a.meta->>'verb', 'open') END, 'alert_kind', a.kind),
         a.due_by, to_char(a.created_at, 'YYYYMMDDHH24MISS')
    FROM public.crm_alerts a
    JOIN public.crm_records c ON c.id = a.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
   WHERE a.cleared_at IS NULL AND a.pipeline <> 'hosts' AND a.kind NOT IN ('demo_step')
     AND (v_who IS NULL OR EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = a.record_id
                                    AND COALESCE(o.pipeline, c.pipeline) = a.pipeline AND o.owner_email = v_who));

  -- Work cards with a due date (not engine cards, not a demo card a host action already shows).
  INSERT INTO pg_temp.w4847_items
  SELECT CASE WHEN w.due_on < v_today THEN 'overdue' WHEN w.due_on = v_today THEN 'today' ELSE 'soon' END,
         jsonb_build_object('kind', 'work_card', 'card_id', w.id, 'number', w.number, 'name', w.title,
           'what', 'Work card #' || w.number, 'due', w.due_on, 'status', w.status, 'verb', 'open', 'auto', false,
           'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', p.email, 'name', public.ops_name(p.email)) ORDER BY p.added_at)
                                 FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'owner'), '[]'::jsonb),
           'hosts', (SELECT count(*) FROM public.ops_work_links l WHERE l.card_id = w.id AND l.kind = 'host')),
         (w.due_on + time '17:00') AT TIME ZONE v_zone, lpad(w.number::text, 10, '0')
    FROM public.ops_work_cards w
   WHERE w.archived_at IS NULL AND w.status IN ('todo', 'doing') AND w.due_on IS NOT NULL AND w.engine_record_id IS NULL
     AND w.due_on <= (v_end AT TIME ZONE v_zone)::date
     AND NOT EXISTS (SELECT 1 FROM public.crm_next_actions n WHERE n.card_id = w.id)
     AND (v_who IS NULL OR EXISTS (SELECT 1 FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'owner' AND p.email = v_who));

  FOR v_key, v_title IN SELECT * FROM (VALUES ('overdue', 'Overdue'), ('today', 'Due today'), ('soon', 'Coming up'),
                                              ('need', CASE WHEN v_who IS NULL THEN 'Needs an owner' ELSE 'Needs a date' END)) s(k, t) LOOP
    SELECT count(*) INTO v_count FROM pg_temp.w4847_items i WHERE i.box = v_key;
    SELECT COALESCE(jsonb_agg(i.item ORDER BY i.due NULLS LAST, i.ord), '[]'::jsonb) INTO v_items
      FROM (SELECT * FROM pg_temp.w4847_items i WHERE i.box = v_key ORDER BY i.due NULLS LAST, i.ord LIMIT 150) i;
    v_boxes := v_boxes || jsonb_build_array(jsonb_build_object('key', v_key, 'title', v_title, 'count', v_count, 'items', v_items));
  END LOOP;

  SELECT count(*) INTO v_badge FROM pg_temp.w4847_items i WHERE i.box IN ('overdue', 'today');
  RETURN jsonb_build_object('today', v_today, 'time_zone', v_zone, 'scope', v_scope, 'owner', v_who, 'now', v_now,
    'count', LEAST(CASE WHEN v_scope = 'mine' THEN v_badge ELSE 0 END, 99), 'count_capped', v_badge > 99,
    'boxes', v_boxes, 'sections', v_boxes,
    'tasks_on', COALESCE((public.crm_call_schedule_cfg()->>'tasks_on')::boolean, false),
    'lead', public.crm_call_schedule_cfg()->>'lead',
    'closed', COALESCE((SELECT jsonb_agg(jsonb_build_object('record_id', w.engine_record_id, 'card_id', w.id, 'what', w.title,
                                                            'reason', regexp_replace(COALESCE(w.close_reason, ''), '^Closed by: ', ''), 'at', w.closed_at)
                                         ORDER BY w.closed_at DESC)
                          FROM public.ops_work_cards w
                         WHERE w.engine_record_id IS NOT NULL AND w.status = 'done' AND w.closed_at > v_now - interval '10 minutes'
                           AND (v_who IS NULL OR EXISTS (SELECT 1 FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'owner' AND p.email = v_who))), '[]'::jsonb));
END;
$function$;

COMMIT;
