-- Issue #4847 M28: demo tasks are Work cards again, on the board AND on the host card.
--
-- The owner's call (12 Dec): one task, two places. A booked Host demo makes the
-- "Confirm new demo" Work card at booking time and the "Reconfirm demo" Work card
-- 2 hours before the call (due 1 hour before). Each card is linked to the booking
-- and, once the booking is linked to a host card (crm_record_demos), to that host
-- card too (ops_work_links kind 'host', the link the host card's "Tasks and plans"
-- already reads through crm_record_work), so ticking it in either place is the
-- same card. This replaces M6's "demo steps" (crm_alerts kind 'demo_step'), which
-- doubled the same job.
--
--   1. People: the host card's main owner owns the task and the card's other
--      owners watch it. No host card, or no owner: whoever took the call
--      (book_call_leads.assigned_to), else Kunle (the default since #4640). The
--      person who took the call watches when someone else owns it. Seth watches
--      only when nobody else does (Kunle when Seth owns it). People added by hand
--      stay. The people are worked out again when the booking is linked, relinked
--      or unlinked, when the host card's owners change, and on pick-up or hand-on
--      (#4743), while the task is open.
--   2. Words: "Confirm new demo · <venue or name> · <Dy DD Mon, h:mm am>" and
--      "Reconfirm demo · <venue or name> · <h:mm am>", in the TEAM's time zone
--      (booking_scheduler_profiles.time_zone). Done when: "You reached them and
--      they're still coming." plus "Nobody has taken this call yet — pick it up
--      in Calendar." while nobody has it. No name is hard-coded in the words.
--   3. Timing: the reconfirm action is due (the card appears) 2 hours before the
--      call; the card's due date is the day of "1 hour before" and the time is in
--      its title (Work cards have a due date, not a due time). A reschedule moves
--      and retitles both; a cancel or decline closes them with "The demo was
--      cancelled."; the host's Confirm in a reminder email closes the confirm card.
--   4. Closing asks how it went (ops_work_demo_outcome): Confirmed, Moved or No
--      answer, written on the host card's History in plain words.
--   5. M6's demo steps stop: crm_4847_demo_steps_sync no longer raises a
--      'demo_step' alert (it clears any still open, and keeps the cards' people
--      and links in step); the two system automation rows are renamed "Retired: …"
--      and refuse edits; the P7 data move (crm_4847_move_demo_cards) moves nothing.
--   6. The open booking Work cards are converted on apply (titles, people, links);
--      upcoming bookings made while M6 was live get their actions back; a reconfirm
--      card made earlier than 2 hours before its call is archived and comes back on
--      time.
--
-- INVARIANT demo-task-one-card-two-places: gate issue_4847_demo_task_apply (links
--   the card to the booking's host card); test
--   supabase/migrations/__tests__/issue_4847_demo_tasks.implementor.pg17.test.sql
-- INVARIANT demo-task-no-demo-step-alert: gate crm_4847_demo_steps_sync (raises no
--   'demo_step' alert); same test.
-- Supersedes M6's INVARIANT demo-steps-not-work-cards (its test is updated, TEST-MOD #4847 M28).
--
-- ROLLBACK (no down file; in order): restore booking_lifecycle_start,
--   issue_4640_create_work_card, issue_4640_booking_changed, crm_4847_demo_steps_sync,
--   crm_4847_demo_steps_on_link (and its trigger), automation_system_save and
--   crm_4847_move_demo_cards from 20290114084847_issue_4847_m6_automations.sql and
--   20290114184847_issue_4847_m18_review_queue.sql; issue_4743_demo_done_means and
--   issue_4743_booking_cards_follow from 20290101134743_issue_4743_demo_cap_and_pickup.sql;
--   ops_work_get from 20280624014255_issue_4255_work_v2_functions.sql; crm_record_work
--   from 20281130034571_issue_4571_w3_crm_card_watchers_contacts.sql; DROP TRIGGER
--   crm_4847_demo_tasks_on_owners ON crm_record_owners; DROP the issue_4847_demo_*
--   functions and ops_work_demo_outcome; DROP the five booking_work_actions columns;
--   rename the two system automations back.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. What a demo action remembers
-- ---------------------------------------------------------------------------
ALTER TABLE public.booking_work_actions
  -- The people and host card this task last set by itself, so a re-resolve swaps
  -- only those and keeps anyone a person added by hand.
  ADD COLUMN auto_people jsonb CHECK (auto_people IS NULL OR jsonb_typeof(auto_people) = 'object'),
  ADD COLUMN auto_record_id uuid,
  -- How it went, picked when the task is closed.
  ADD COLUMN outcome text CHECK (outcome IS NULL OR outcome IN ('confirmed','moved','no_answer')),
  ADD COLUMN outcome_at timestamptz,
  ADD COLUMN outcome_by text;

-- ---------------------------------------------------------------------------
-- 2. Helpers (service role only)
-- ---------------------------------------------------------------------------
-- The team's time zone for a booking's scheduler.
CREATE FUNCTION public.issue_4847_demo_zone(p_scheduler text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((SELECT NULLIF(btrim(s.time_zone), '') FROM public.booking_scheduler_profiles s WHERE s.key = p_scheduler),
                  'America/New_York')
$$;

-- The host card a booking is linked to (a live host card only).
CREATE FUNCTION public.issue_4847_demo_record(p_booking uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.record_id FROM public.crm_record_demos d JOIN public.crm_records c ON c.id = d.record_id
   WHERE d.booking_id = p_booking AND c.deleted_at IS NULL AND c.pipeline = 'hosts'
   LIMIT 1
$$;

-- "Confirm new demo · Lantern Rooftop Lounge · Wed 16 Dec, 3:08 pm" or
-- "Reconfirm demo · Lantern Rooftop Lounge · 3:08 pm", team time. An open card
-- with the same title elsewhere (open titles are unique) gets the day as well,
-- then the booker's name.
CREATE FUNCTION public.issue_4847_demo_title(p_kind text, p_booking uuid, p_card uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE b public.book_call_leads; v_local timestamp; v_label text; v_try text; v_n integer := 0;
BEGIN
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = p_booking;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_local := b.call_at AT TIME ZONE public.issue_4847_demo_zone(b.scheduler_key);
  v_label := COALESCE(NULLIF(btrim(b.venue), ''), NULLIF(btrim(b.name), ''), 'Host demo');
  LOOP
    v_n := v_n + 1;
    v_try := CASE
      WHEN p_kind = 'booking_confirmation' THEN 'Confirm new demo · ' || v_label || ' · ' || to_char(v_local, 'Dy FMDD Mon, FMHH12:MI am')
      WHEN v_n = 1 THEN 'Reconfirm demo · ' || v_label || ' · ' || to_char(v_local, 'FMHH12:MI am')
      ELSE 'Reconfirm demo · ' || v_label || ' · ' || to_char(v_local, 'Dy FMDD Mon, FMHH12:MI am') END;
    IF v_n >= 3 OR (p_kind = 'booking_confirmation' AND v_n >= 2) THEN
      v_try := v_try || ' · ' || COALESCE(NULLIF(btrim(b.name), ''), left(b.id::text, 8));
    END IF;
    v_try := left(v_try, 160);
    EXIT WHEN v_n >= 3 OR NOT EXISTS (
      SELECT 1 FROM public.ops_work_cards w
       WHERE w.title_key = public.crm_name_key(v_try) AND w.status <> 'done' AND w.archived_at IS NULL
         AND w.parent_id IS NULL AND w.id IS DISTINCT FROM p_card);
  END LOOP;
  RETURN v_try;
END $$;

-- The card's instructions: who to call and how, in plain words.
CREATE FUNCTION public.issue_4847_demo_instructions(p_kind text, p_booking uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE b public.book_call_leads; v_zone text; v_when text; v_place text;
BEGIN
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = p_booking;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_zone := public.issue_4847_demo_zone(b.scheduler_key);
  v_when := to_char(b.call_at AT TIME ZONE v_zone, 'FMDay FMDD Mon "at" FMHH12:MI am');
  v_place := replace(split_part(v_zone, '/', -1), '_', ' ');
  RETURN left(format(
    CASE WHEN p_kind = 'booking_confirmation'
      THEN 'Call %s to check they are still coming to their Mingla demo on %s (%s time). '
      ELSE 'About an hour before the demo, call %s to check they are still coming. It starts %s (%s time). ' END
    || 'Phone: %s. Email: %s. What they run: %s. Social: %s.',
    COALESCE(NULLIF(btrim(b.name), ''), 'the host'), v_when, v_place,
    COALESCE(b.phone_e164, 'not given'), COALESCE(b.email, 'not given'), COALESCE(b.icp, 'not given'),
    COALESCE(b.social_url, 'not given')), 4000);
END $$;

-- Copied from 20290101134743_issue_4743_demo_cap_and_pickup.sql (issue_4743_demo_done_means);
-- #4847 M28: plain words with no name in them, the same for both tasks.
CREATE OR REPLACE FUNCTION public.issue_4743_demo_done_means(p_kind text, p_assigned text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT 'You reached them and they''re still coming.'
         || CASE WHEN p_assigned IS NULL THEN ' Nobody has taken this call yet — pick it up in Calendar.' ELSE '' END
$$;
REVOKE ALL ON FUNCTION public.issue_4743_demo_done_means(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4743_demo_done_means(text, text) TO service_role;

-- Who owns and watches a demo task. p_owners / p_watchers are the card's people
-- now; p_prev is what this task set by itself last time (NULL for a card made
-- before M28: then every owner and the default watchers count as set by the
-- system). auto is what to remember for next time.
CREATE FUNCTION public.issue_4847_demo_task_people(p_booking uuid, p_owners text[], p_watchers text[], p_prev jsonb,
  OUT owners text[], OUT watchers text[], OUT auto jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE b public.book_call_leads; v_rec uuid; v_card_owners text[] := ARRAY[]::text[]; v_owner text;
        v_sys_w text[]; v_prev text[]; v_hand_o text[]; v_hand_w text[]; v_fb text;
BEGIN
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = p_booking;
  v_rec := public.issue_4847_demo_record(p_booking);
  IF v_rec IS NOT NULL THEN
    SELECT COALESCE(array_agg(o.owner_email ORDER BY o.is_main DESC, o.added_at, o.owner_email), ARRAY[]::text[]) INTO v_card_owners
      FROM public.crm_record_owners o WHERE o.record_id = v_rec AND (o.pipeline IS NULL OR o.pipeline = 'hosts');
  END IF;
  v_owner := COALESCE(v_card_owners[1], b.assigned_to, 'kunle@usemingla.com');
  v_sys_w := ARRAY(SELECT x FROM unnest(v_card_owners || ARRAY[b.assigned_to]) WITH ORDINALITY u(x, n)
                    WHERE x IS NOT NULL AND x <> v_owner GROUP BY x ORDER BY min(n));
  IF p_prev IS NULL THEN
    v_prev := COALESCE(p_owners, ARRAY[]::text[]) || ARRAY['seth@usemingla.com', 'kunle@usemingla.com'];
  ELSE
    v_prev := ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_prev->'owners', '[]'::jsonb)))
           || ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_prev->'watchers', '[]'::jsonb)));
  END IF;
  v_hand_o := ARRAY(SELECT x FROM unnest(COALESCE(p_owners, ARRAY[]::text[])) x WHERE NOT x = ANY (v_prev) AND x <> v_owner ORDER BY x);
  v_hand_w := ARRAY(SELECT x FROM unnest(COALESCE(p_watchers, ARRAY[]::text[])) x WHERE NOT x = ANY (v_prev) ORDER BY x);
  owners := (ARRAY[v_owner] || v_hand_o)[1:10];
  watchers := (ARRAY(SELECT x FROM unnest(v_sys_w || v_hand_w) WITH ORDINALITY u(x, n)
                      WHERE NOT x = ANY (owners) GROUP BY x ORDER BY min(n)))[1:10];
  IF cardinality(watchers) = 0 THEN
    v_fb := CASE WHEN 'seth@usemingla.com' = ANY (owners) THEN 'kunle@usemingla.com' ELSE 'seth@usemingla.com' END;
    IF v_fb = ANY (owners) THEN
      -- Seth and Kunle both own it: the last owner added by hand watches instead.
      watchers := ARRAY[owners[cardinality(owners)]];
      owners := owners[1:cardinality(owners) - 1];
    ELSE
      watchers := ARRAY[v_fb];
      v_sys_w := ARRAY[v_fb];
    END IF;
  END IF;
  auto := jsonb_build_object('owners', to_jsonb(ARRAY[v_owner]), 'watchers', to_jsonb(v_sys_w));
END $$;

-- Bring one open demo task in line with its booking: title, words, due date,
-- people and the host card link. Returns -1 (no open card), 0 (nothing to
-- change) or 1 (changed, one event on the card). Lock order: booking, action, card.
CREATE FUNCTION public.issue_4847_demo_task_apply(p_action_id uuid, p_actor text, p_via text, p_note text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE a public.booking_work_actions; b public.book_call_leads; c public.ops_work_cards; v_before jsonb; v_rec uuid;
        v_o text[]; v_w text[]; p record; v_title text; v_instr text; v_done text; v_due date; v_zone text;
        v_people boolean; v_text boolean; v_link boolean := false;
BEGIN
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.id = p_action_id;
  IF NOT FOUND OR a.card_id IS NULL THEN RETURN -1; END IF;
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = a.booking_id;
  SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = a.card_id FOR UPDATE;
  IF NOT FOUND OR c.status = 'done' OR c.archived_at IS NOT NULL THEN RETURN -1; END IF;
  v_before := public.ops_card_snapshot(c.id);
  v_rec := public.issue_4847_demo_record(b.id);
  v_o := public.ops_card_people(c.id, 'owner');
  v_w := public.ops_card_people(c.id, 'watcher');
  SELECT * INTO p FROM public.issue_4847_demo_task_people(b.id, v_o, v_w, a.auto_people);
  v_zone := public.issue_4847_demo_zone(b.scheduler_key);
  v_title := public.issue_4847_demo_title(a.automation_kind, b.id, c.id);
  v_instr := public.issue_4847_demo_instructions(a.automation_kind, b.id);
  v_done := public.issue_4743_demo_done_means(a.automation_kind, b.assigned_to);
  v_due := CASE WHEN a.automation_kind = 'one_hour_confirmation'
                THEN ((b.call_at - interval '1 hour') AT TIME ZONE v_zone)::date ELSE c.due_on END;
  v_people := v_o IS DISTINCT FROM ARRAY(SELECT x FROM unnest(p.owners) x ORDER BY x)
           OR v_w IS DISTINCT FROM ARRAY(SELECT x FROM unnest(p.watchers) x ORDER BY x);
  v_text := c.title IS DISTINCT FROM v_title OR c.instructions IS DISTINCT FROM v_instr
         OR c.done_means IS DISTINCT FROM v_done OR c.due_on IS DISTINCT FROM v_due;
  -- The host card link: the one this task added goes when the booking moves cards.
  IF a.auto_record_id IS NOT NULL AND a.auto_record_id IS DISTINCT FROM v_rec THEN
    DELETE FROM public.ops_work_links l WHERE l.card_id = c.id AND l.kind = 'host' AND l.target_id = a.auto_record_id;
    v_link := FOUND;
  END IF;
  IF v_rec IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ops_work_links l WHERE l.card_id = c.id AND l.kind = 'host' AND l.target_id = v_rec) THEN
    INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via)
    VALUES (c.id, 'host', v_rec, COALESCE(public.ops_link_label('host', v_rec), 'Host card'), 'system@usemingla.com', NULL);
    v_link := true;
  END IF;
  -- The booking link's label carries the call time: it follows a move.
  UPDATE public.ops_work_links l SET label = public.ops_link_label('booking', b.id)
   WHERE l.card_id = c.id AND l.kind = 'booking' AND l.target_id = b.id
     AND public.ops_link_label('booking', b.id) IS NOT NULL AND l.label IS DISTINCT FROM public.ops_link_label('booking', b.id);
  IF FOUND THEN v_link := true; END IF;
  UPDATE public.booking_work_actions x SET auto_people = p.auto, auto_record_id = v_rec, updated_at = now()
   WHERE x.id = a.id AND (x.auto_people IS DISTINCT FROM p.auto OR x.auto_record_id IS DISTINCT FROM v_rec);
  IF NOT (v_people OR v_text OR v_link) THEN RETURN 0; END IF;
  IF v_people THEN PERFORM public.ops_people_set(c.id, p.owners, p.watchers, p_actor, NULL); END IF;
  UPDATE public.ops_work_cards w SET title = v_title, instructions = v_instr, done_means = v_done, due_on = v_due,
         revision = w.revision + 1, updated_by = p_actor, updated_via = p_via, updated_at = now()
   WHERE w.id = c.id;
  PERFORM public.ops_card_event(c.id, p_actor, p_via, CASE WHEN v_people THEN 'people' ELSE 'updated' END,
    COALESCE(p_note, 'The demo task follows its booking and host card.'), v_before, public.ops_card_snapshot(c.id), c.revision, c.revision + 1);
  RETURN 1;
END $$;

-- Close one open demo task by itself (cancelled, or the host confirmed by email).
CREATE FUNCTION public.issue_4847_demo_task_close(p_card uuid, p_reason text, p_result text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.ops_work_cards; v_before jsonb; v_col uuid;
BEGIN
  SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = p_card FOR UPDATE;
  IF NOT FOUND OR c.status = 'done' OR c.archived_at IS NOT NULL THEN RETURN false; END IF;
  SELECT s.id INTO v_col FROM public.ops_work_statuses s WHERE s.grp = 'done' AND s.archived_at IS NULL ORDER BY s.position LIMIT 1;
  v_before := public.ops_card_snapshot(c.id);
  UPDATE public.ops_work_cards w SET status = 'done', status_id = COALESCE(v_col, w.status_id), close_kind = 'system',
         close_reason = p_reason, result = p_result, closed_at = now(), closed_by = 'system@usemingla.com', closed_via = 'system',
         working_by = NULL, working_via = NULL, review_requested_at = NULL, review_requested_by = NULL, review_requested_via = NULL,
         revision = w.revision + 1, updated_by = 'system@usemingla.com', updated_via = 'system', updated_at = now()
   WHERE w.id = c.id;
  PERFORM public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'closed', p_reason, v_before, public.ops_card_snapshot(c.id), c.revision, c.revision + 1);
  RETURN true;
END $$;

-- What Admin shows about a demo task (NULL when the card is not one).
CREATE FUNCTION public.issue_4847_demo_task_json(p_card uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE a public.booking_work_actions; b public.book_call_leads; v_rec uuid; v_zone text; v_phone text; v_name text;
BEGIN
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.card_id = p_card LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = a.booking_id;
  v_rec := public.issue_4847_demo_record(b.id);
  v_zone := public.issue_4847_demo_zone(b.scheduler_key);
  IF v_rec IS NOT NULL THEN
    SELECT r.name INTO v_name FROM public.crm_records r WHERE r.id = v_rec;
    SELECT i.value INTO v_phone FROM public.crm_record_identifiers i
     WHERE i.record_id = v_rec AND i.kind = 'phone' AND i.status = 'ok' ORDER BY i.created_at LIMIT 1;
  END IF;
  RETURN jsonb_build_object(
    'booking_id', b.id,
    'step', CASE a.automation_kind WHEN 'booking_confirmation' THEN 'confirm' ELSE 'reconfirm' END,
    'call_at', b.call_at,
    'time_zone', v_zone,
    'time_label', to_char(b.call_at AT TIME ZONE v_zone, 'FMHH12:MI am'),
    'when_label', to_char(b.call_at AT TIME ZONE v_zone, 'Dy FMDD Mon, FMHH12:MI am'),
    'booking_status', b.status,
    'who', COALESCE(NULLIF(btrim(b.venue), ''), b.name),
    'record', CASE WHEN v_rec IS NULL THEN NULL ELSE jsonb_build_object('id', v_rec, 'name', v_name) END,
    'can_link', v_rec IS NULL AND b.audience = 'host' AND b.status IN ('booked','moved'),
    'outcome', a.outcome,
    'phone', COALESCE(v_phone, b.phone_e164));
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.issue_4847_demo_zone(text)', 'public.issue_4847_demo_record(uuid)',
      'public.issue_4847_demo_title(text,uuid,uuid)', 'public.issue_4847_demo_instructions(text,uuid)',
      'public.issue_4847_demo_task_people(uuid,text[],text[],jsonb)', 'public.issue_4847_demo_task_apply(uuid,text,text,text)',
      'public.issue_4847_demo_task_close(uuid,text,text)', 'public.issue_4847_demo_task_json(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. The card builder and the booking lifecycle
-- ---------------------------------------------------------------------------
-- Copied from 20290101134743_issue_4743_demo_cap_and_pickup.sql (issue_4640_create_work_card,
-- retired by M6). #4847 M28: the card is made again, with M28's title, words and
-- people, linked to the booking and to its host card when there is one.
CREATE OR REPLACE FUNCTION public.issue_4640_create_work_card(p_action_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE a public.booking_work_actions; b public.book_call_leads; c public.ops_work_cards; v_zone text; p record; v_rec uuid;
BEGIN
  -- booking_id never changes, so it is read without a lock to find the booking.
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.id = p_action_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO b FROM public.book_call_leads x WHERE x.id = a.booking_id FOR SHARE;
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.id = p_action_id FOR UPDATE;
  IF NOT FOUND OR a.state = 'cancelled' THEN RETURN NULL; END IF;
  IF a.card_id IS NOT NULL THEN RETURN a.card_id; END IF;
  IF b.id IS NULL OR b.status NOT IN ('booked','moved') OR b.call_at <= now() THEN
    UPDATE public.booking_work_actions SET state = 'cancelled', claimed_at = NULL, updated_at = now() WHERE id = a.id; RETURN NULL;
  END IF;
  v_zone := public.issue_4847_demo_zone(b.scheduler_key);
  v_rec := public.issue_4847_demo_record(b.id);
  INSERT INTO public.ops_work_cards (title, instructions, done_means, status, due_on, due_source, sprint_id, plan,
                                     created_by, created_via, updated_by, updated_via, auto_key)
  VALUES (public.issue_4847_demo_title(a.automation_kind, b.id, NULL),
    public.issue_4847_demo_instructions(a.automation_kind, b.id),
    public.issue_4743_demo_done_means(a.automation_kind, b.assigned_to),
    'todo',
    CASE WHEN a.automation_kind = 'one_hour_confirmation' THEN ((b.call_at - interval '1 hour') AT TIME ZONE v_zone)::date
         ELSE (now() AT TIME ZONE v_zone)::date END,
    'explicit', public.ops_sprint_ensure(public.ops_today(NULL)), '[]'::jsonb,
    'system@usemingla.com', 'system', 'system@usemingla.com', 'system', a.idempotency_key)
  RETURNING * INTO c;
  SELECT * INTO p FROM public.issue_4847_demo_task_people(b.id, ARRAY[]::text[], ARRAY[]::text[], '{"owners":[],"watchers":[]}'::jsonb);
  PERFORM public.ops_people_set(c.id, p.owners, p.watchers, 'system@usemingla.com', NULL);
  INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via)
  VALUES (c.id, 'booking', b.id, public.ops_link_label('booking', b.id), 'system@usemingla.com', NULL) ON CONFLICT DO NOTHING;
  IF v_rec IS NOT NULL THEN
    INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via)
    VALUES (c.id, 'host', v_rec, COALESCE(public.ops_link_label('host', v_rec), 'Host card'), 'system@usemingla.com', NULL) ON CONFLICT DO NOTHING;
  END IF;
  PERFORM public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'added', NULL, NULL, public.ops_card_snapshot(c.id), NULL, c.revision);
  PERFORM public.ops_log_write('system@usemingla.com', 'system', 'auto_added', 'info', c.id, 'work_card', c.id,
    format('Mingla added Card %s: %s', c.number, c.title), jsonb_build_object('auto_key', a.idempotency_key, 'booking_id', b.id, 'call_at', b.call_at));
  UPDATE public.booking_work_actions SET state = 'created', card_id = c.id, claimed_at = NULL, auto_people = p.auto,
         auto_record_id = v_rec, updated_at = now() WHERE id = a.id;
  RETURN c.id;
END $$;
REVOKE ALL ON FUNCTION public.issue_4640_create_work_card(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4640_create_work_card(uuid) TO service_role;

-- Copied from 20290114084847_issue_4847_m6_automations.sql (booking_lifecycle_start);
-- #4847 M28: the two demo actions are queued again ("Confirm new demo" now,
-- "Reconfirm demo" 2 hours before the call) and the confirm card is made at once.
CREATE OR REPLACE FUNCTION public.booking_lifecycle_start(p_booking_key text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE b public.book_call_leads; v_24 timestamptz; v_2 timestamptz; v_15 timestamptz; v_a uuid; v_card uuid;
BEGIN
  SELECT * INTO b FROM public.book_call_leads x WHERE x.booking_key=p_booking_key FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('started',false); END IF;
  v_24 := public.booking_4847_reminder_due('24h', b.call_at);
  v_2  := public.booking_4847_reminder_due('2h', b.call_at);
  v_15 := public.booking_4847_reminder_due('15m', b.call_at);
  INSERT INTO public.booking_reminder_jobs(booking_id,kind,due_at,state) VALUES
    (b.id,'24h',v_24,CASE WHEN v_24 > now() THEN 'pending' ELSE 'skipped' END),
    (b.id,'2h', v_2, CASE WHEN v_2  > now() THEN 'pending' ELSE 'skipped' END),
    (b.id,'15m',v_15,CASE WHEN v_15 > now() THEN 'pending' ELSE 'skipped' END)
  ON CONFLICT (booking_id,kind) DO NOTHING;
  IF b.audience = 'host' THEN
    INSERT INTO public.booking_work_actions(booking_id,automation_kind,due_at,call_at,idempotency_key) VALUES
      (b.id,'booking_confirmation',now(),b.call_at,'demo_booked:'||b.id),
      (b.id,'one_hour_confirmation',b.call_at-interval '2 hours',b.call_at,'demo_hour:'||b.id)
    ON CONFLICT (booking_id,automation_kind) DO NOTHING;
    SELECT id INTO v_a FROM public.booking_work_actions WHERE booking_id=b.id AND automation_kind='booking_confirmation';
    v_card := public.issue_4640_create_work_card(v_a);
  END IF;
  PERFORM public.crm_4847_demo_steps_sync(b.id);
  RETURN jsonb_build_object('started',true,'booking_id',b.id,'immediate_card_id',v_card);
END $$;
REVOKE ALL ON FUNCTION public.booking_lifecycle_start(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_lifecycle_start(text) TO service_role;

-- Copied from 20290114084847_issue_4847_m6_automations.sql (issue_4640_booking_changed);
-- #4847 M28: a move re-times the reconfirm (2 hours before) and retitles both
-- tasks in team time; a cancel or decline closes them with "The demo was cancelled."
CREATE OR REPLACE FUNCTION public.issue_4640_booking_changed() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE a record;
BEGIN
  IF NEW.call_at IS NOT DISTINCT FROM OLD.call_at AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  IF NEW.status IN ('cancelled','declined') THEN
    UPDATE public.booking_reminder_jobs SET state='cancelled',claimed_at=NULL,updated_at=now() WHERE booking_id=NEW.id AND state IN ('pending','claimed');
    UPDATE public.booking_work_actions SET state='cancelled',claimed_at=NULL,updated_at=now() WHERE booking_id=NEW.id AND state IN ('pending','claimed');
    FOR a IN SELECT * FROM public.booking_work_actions x WHERE x.booking_id=NEW.id AND x.card_id IS NOT NULL ORDER BY x.card_id LOOP
      PERFORM public.issue_4847_demo_task_close(a.card_id, 'The demo was cancelled.', 'The demo was cancelled.');
    END LOOP;
  ELSE
    -- #4847: each reminder's time is its system automation's timing.
    UPDATE public.booking_reminder_jobs SET due_at=public.booking_4847_reminder_due(kind, NEW.call_at),
      state=CASE WHEN public.booking_4847_reminder_due(kind, NEW.call_at)>now() THEN 'pending' ELSE 'skipped' END,
      claimed_at=NULL,sent_at=NULL,last_error=NULL,updated_at=now() WHERE booking_id=NEW.id AND state<>'cancelled';
    UPDATE public.booking_work_actions SET due_at=CASE automation_kind WHEN 'one_hour_confirmation' THEN NEW.call_at-interval '2 hours' ELSE due_at END,
      call_at=NEW.call_at,updated_at=now() WHERE booking_id=NEW.id AND state IN ('pending','claimed','created');
    FOR a IN SELECT * FROM public.booking_work_actions x WHERE x.booking_id=NEW.id AND x.card_id IS NOT NULL ORDER BY x.card_id LOOP
      PERFORM public.issue_4847_demo_task_apply(a.id, 'system@usemingla.com', 'system', 'The demo moved; this task moved with it.');
    END LOOP;
  END IF;
  PERFORM public.crm_4847_demo_steps_sync(NEW.id);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.issue_4640_booking_changed() FROM PUBLIC,anon,authenticated;

-- Copied from 20290114084847_issue_4847_m6_automations.sql (crm_4847_demo_steps_sync);
-- #4847 M28: no more 'demo_step' alerts (any still open are cleared). It keeps
-- the booking's open demo tasks in step instead: people, host card link and
-- words; the host's Confirm in a reminder email closes "Confirm new demo".
-- The name stays so every caller (link, confirm, reschedule, system save) keeps working.
CREATE OR REPLACE FUNCTION public.crm_4847_demo_steps_sync(p_booking uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE b public.book_call_leads; r record; v_n integer := 0;
BEGIN
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = p_booking;
  IF NOT FOUND THEN RETURN 0; END IF;
  UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = 'system',
         clear_reason = 'Replaced by the demo task on the Work board.'
   WHERE a.dedupe_key IN ('demo_confirm:' || b.id, 'demo_reconfirm:' || b.id) AND a.cleared_at IS NULL;
  IF b.status IN ('cancelled','declined') THEN RETURN 0; END IF;
  FOR r IN SELECT x.id, x.card_id, x.automation_kind FROM public.booking_work_actions x
            WHERE x.booking_id = b.id AND x.card_id IS NOT NULL ORDER BY x.card_id FOR UPDATE OF x LOOP
    IF r.automation_kind = 'booking_confirmation' AND b.host_confirmed_at IS NOT NULL THEN
      IF public.issue_4847_demo_task_close(r.card_id, 'They confirmed the demo from the reminder email.',
                                           'They confirmed from the reminder email.') THEN
        v_n := v_n + 1;
      END IF;
      CONTINUE;
    END IF;
    IF public.issue_4847_demo_task_apply(r.id, 'system@usemingla.com', 'system',
         'The demo''s host card or people changed; this task follows.') = 1 THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_demo_steps_sync(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_demo_steps_sync(uuid) TO service_role;

-- Copied from 20290114084847_issue_4847_m6_automations.sql (crm_4847_demo_steps_on_link);
-- #4847 M28: a link, relink or unlink re-resolves the booking's demo tasks.
CREATE OR REPLACE FUNCTION public.crm_4847_demo_steps_on_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'UPDATE') THEN PERFORM public.crm_4847_demo_steps_sync(OLD.booking_id); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.booking_id IS DISTINCT FROM OLD.booking_id) THEN
    PERFORM public.crm_4847_demo_steps_sync(NEW.booking_id);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_demo_steps_on_link() FROM PUBLIC, anon, authenticated;
DROP TRIGGER crm_4847_demo_steps_on_link ON public.crm_record_demos;
CREATE TRIGGER crm_4847_demo_steps_on_link AFTER INSERT OR DELETE OR UPDATE OF record_id, booking_id ON public.crm_record_demos
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_demo_steps_on_link();

-- The host card's owners change: its open demo tasks follow.
CREATE FUNCTION public.issue_4847_demo_tasks_on_owners() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT d.booking_id FROM public.crm_record_demos d
            WHERE d.record_id IN (CASE WHEN TG_OP <> 'INSERT' THEN OLD.record_id END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.record_id END)
              AND EXISTS (SELECT 1 FROM public.booking_work_actions a JOIN public.ops_work_cards w ON w.id = a.card_id
                           WHERE a.booking_id = d.booking_id AND w.status <> 'done' AND w.archived_at IS NULL)
            ORDER BY d.booking_id LOOP
    PERFORM public.crm_4847_demo_steps_sync(r.booking_id);
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.issue_4847_demo_tasks_on_owners() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_demo_tasks_on_owners AFTER INSERT OR DELETE OR UPDATE OF owner_email, is_main, record_id, pipeline
  ON public.crm_record_owners FOR EACH ROW EXECUTE FUNCTION public.issue_4847_demo_tasks_on_owners();

-- Copied from 20290101134743_issue_4743_demo_cap_and_pickup.sql (issue_4743_booking_cards_follow);
-- #4847 M28: each open card re-resolves its people the M28 way (the host card's
-- main owner first, then whoever took the call) and its Done when follows.
CREATE OR REPLACE FUNCTION public.issue_4743_booking_cards_follow(p_booking_id uuid, p_old_assigned text, p_actor text)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE b public.book_call_leads; r record; v_n integer := 0;
BEGIN
  SELECT * INTO b FROM public.book_call_leads x WHERE x.id = p_booking_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  FOR r IN SELECT a.id FROM public.booking_work_actions a
            WHERE a.booking_id = b.id AND a.card_id IS NOT NULL ORDER BY a.card_id LOOP
    IF public.issue_4847_demo_task_apply(r.id, p_actor, NULL,
         CASE WHEN b.assigned_to IS NULL THEN 'The demo needs someone to take the call.'
              ELSE format('%s takes the demo call.', public.ops_name(b.assigned_to)) END) >= 0 THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.issue_4743_booking_cards_follow(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4743_booking_cards_follow(uuid, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. How it went (a person, when closing the task)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.ops_work_demo_outcome(p_card_id uuid, p_outcome text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.booking_work_actions; c public.ops_work_cards; v_rec uuid; v_words text; v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v.via IS NOT NULL THEN
    RAISE EXCEPTION 'needs_a_person: A person says how a demo task went, in Admin.' USING ERRCODE = '42501';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('confirmed','moved','no_answer') THEN
    RAISE EXCEPTION 'invalid_arguments: Pick Confirmed, Moved or No answer.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.card_id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_a_demo_task: That card is not a demo task.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = p_card_id;
  IF c.status <> 'done' AND c.review_requested_at IS NULL THEN
    RAISE EXCEPTION 'not_closed: Close the task first, then say how it went.' USING ERRCODE = '22023';
  END IF;
  v_rec := public.issue_4847_demo_record(a.booking_id);
  v_words := CASE a.automation_kind WHEN 'booking_confirmation' THEN
      CASE p_outcome WHEN 'confirmed' THEN 'Confirmed the new demo: they''re still coming.'
                     WHEN 'moved' THEN 'Confirmed the new demo: they asked to move it.'
                     ELSE 'Tried to confirm the new demo: no answer.' END
    ELSE
      CASE p_outcome WHEN 'confirmed' THEN 'Reconfirmed the demo: they''re still coming.'
                     WHEN 'moved' THEN 'Reconfirmed the demo: they asked to move it.'
                     ELSE 'Tried to reconfirm the demo: no answer.' END
    END;
  IF a.outcome IS NOT DISTINCT FROM p_outcome THEN
    RETURN jsonb_build_object('ok', true, 'already', true, 'record_id', v_rec, 'words', v_words);
  END IF;
  UPDATE public.booking_work_actions SET outcome = p_outcome, outcome_at = v_now, outcome_by = v.actor_email, updated_at = now()
   WHERE id = a.id;
  IF v_rec IS NOT NULL THEN
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (v_rec, 'note', v.actor_email, NULL, v_words, v_now, v_now, 'hosts');
  END IF;
  RETURN jsonb_build_object('ok', true, 'already', false, 'record_id', v_rec, 'words', v_words);
END $$;
REVOKE ALL ON FUNCTION public.ops_work_demo_outcome(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ops_work_demo_outcome(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Reads: the card detail and the host card's Tasks and plans carry the demo
-- ---------------------------------------------------------------------------
-- Copied from 20280624014255_issue_4255_work_v2_functions.sql (ops_work_get);
-- #4847 M28: + 'demo' (the call, its host card, the outcome) for a demo task.
CREATE OR REPLACE FUNCTION public.ops_work_get(p_id uuid, p_today date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v record; c public.ops_work_cards; v_today date := public.ops_today(p_today);
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That card is not here.' USING ERRCODE = 'P0002'; END IF;
  -- #4255: the card's subtasks, files and breadcrumb come with it.
  RETURN jsonb_build_object('subtasks', public.ops_subtasks_json(c.id, v_today), 'files', public.ops_files_json(c.id),
                            'ancestors', public.ops_card_ancestors(c.id),
                            'demo', public.issue_4847_demo_task_json(c.id)) || jsonb_build_object(  -- #4847 M28
    -- #4255 rework D: unread messages in the card's thread for me.
    'card', public.ops_card_json(c, v_today) || jsonb_build_object('thread_unread', public.ops_thread_unread(c.id, v.actor_email)),
    'events', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'at', e.at, 'actor_name', public.ops_name(e.actor_email),
        'via', e.via, 'action', e.action, 'body', e.body, 'undone', e.undone_at IS NOT NULL,
        'undoable', (v.via IS NULL AND e.actor_email = v.actor_email AND e.at > clock_timestamp() - interval '60 seconds'
                     AND e.undone_at IS NULL AND c.revision = e.to_revision AND c.archived_at IS NULL
                     AND e.action IN ('updated','started','status','closed','pushed_back','reopened','people','links','plan','blocked','unblocked')))
        ORDER BY e.at DESC)
      FROM (SELECT * FROM public.ops_work_events x WHERE x.card_id = c.id ORDER BY x.at DESC LIMIT 100) e), '[]'::jsonb),
    'log', COALESCE((SELECT jsonb_agg(public.ops_log_entry_json(l) ORDER BY l.id DESC)
      FROM (SELECT * FROM public.ops_agent_log x WHERE x.card_id = c.id ORDER BY x.id DESC LIMIT 50) l), '[]'::jsonb),
    'claims', COALESCE((SELECT jsonb_agg(public.ops_claim_json(k) ORDER BY k.claimed_at)
      FROM public.ops_claims k
     WHERE k.released_at IS NULL AND k.last_seen_at >= clock_timestamp() - interval '30 minutes'
       AND (k.card_id = c.id OR (k.target_kind = 'work_card' AND k.target_id = c.id)
            OR EXISTS (SELECT 1 FROM public.ops_work_links l WHERE l.card_id = c.id AND l.target_id = k.target_id
                         AND k.target_kind = CASE l.kind WHEN 'host' THEN 'crm_record' WHEN 'creator' THEN 'crm_record'
                                                         WHEN 'card' THEN 'work_card' ELSE l.kind END))), '[]'::jsonb));
END;
$function$;

-- Copied from 20281130034571_issue_4571_w3_crm_card_watchers_contacts.sql (crm_record_work);
-- #4847 M28: each card carries 'demo' (the call time) when it is a demo task.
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
               'parent_number', (SELECT pc.number FROM public.ops_work_cards pc WHERE pc.id = c.parent_id),
               'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', public.ops_name(p.email)) ORDER BY p.added_at, p.email)
                                     FROM public.ops_work_people p WHERE p.card_id = c.id AND p.role = 'owner'), '[]'::jsonb),
               'watchers', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', public.ops_name(p.email)) ORDER BY p.added_at, p.email)
                                       FROM public.ops_work_people p WHERE p.card_id = c.id AND p.role = 'watcher'), '[]'::jsonb),
               'demo', public.issue_4847_demo_task_json(c.id) - 'phone')  -- #4847 M28
             ORDER BY (c.status = 'done'), c.due_on NULLS LAST, c.number)
        FROM public.ops_work_cards c
       WHERE c.id IN (SELECT public.crm_record_work_ids(v_rec.id))
         AND (c.status <> 'done' OR c.closed_at > now() - interval '14 days')), '[]'::jsonb),
    'open_count', (SELECT count(*) FROM public.ops_work_cards c
                    WHERE c.id IN (SELECT public.crm_record_work_ids(v_rec.id)) AND c.status <> 'done'));
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. M6's demo steps retire
-- ---------------------------------------------------------------------------
-- The two system rows stay (history), renamed in plain words; they can no longer be edited.
UPDATE public.automations SET name = 'Retired: Confirm new demo is a Work card now', updated_at = now()
 WHERE system_key = 'booking_confirmation';
UPDATE public.automations SET name = 'Retired: Reconfirm demo is a Work card now', updated_at = now()
 WHERE system_key = 'one_hour_confirmation';

-- Copied from 20290114084847_issue_4847_m6_automations.sql (automation_system_save);
-- #4847 M28: the two retired demo steps refuse edits (their tasks are Work cards).
CREATE OR REPLACE FUNCTION public.automation_system_save(p_key text, p_words jsonb, p_timing jsonb, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; a public.automations; v_reason text; v_flow jsonb; v_step jsonb; v_ver integer; k text; v_min integer; v_max integer; v_kind text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF p_key IN ('booking_confirmation', 'one_hour_confirmation') THEN  -- #4847 M28
    RAISE EXCEPTION 'retired: This demo step is a Work card now, on the Work board and the host card. There is nothing to edit here.'
      USING ERRCODE = '22023';
  END IF;
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO a FROM public.automations x WHERE x.system_key = p_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'automation_not_found: That system automation does not exist.' USING ERRCODE = 'P0002'; END IF;
  v_flow := public.automation_4847_live_flow(a.id);
  v_step := v_flow->'steps'->0;
  -- Words: an email's subject and its line; a step's title.
  FOR k IN SELECT jsonb_object_keys(COALESCE(p_words, '{}'::jsonb)) LOOP
    IF v_step->>'type' = 'email' AND k = 'subject' AND public.forms_text_ok(p_words->'subject', 1, 80) THEN
      v_step := jsonb_set(v_step, '{subject}', to_jsonb(btrim(p_words->>'subject')));
    ELSIF v_step->>'type' = 'email' AND k = 'lead' AND public.forms_text_ok(p_words->'lead', 1, 400) THEN
      v_step := jsonb_set(v_step, '{doc}', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'text', btrim(p_words->>'lead'))));
    ELSIF v_step->>'type' = 'task' AND k = 'title' AND public.forms_text_ok(p_words->'title', 1, 120) THEN
      v_step := jsonb_set(jsonb_set(v_step, '{title}', to_jsonb(btrim(p_words->>'title'))), '{name}', to_jsonb(left(btrim(p_words->>'title'), 60)));
    ELSE
      RAISE EXCEPTION 'system_words_only: You can change the subject and line of a reminder, or the title of a demo step, and their timing.'
        USING ERRCODE = '22023', DETAIL = k;
    END IF;
  END LOOP;
  -- Timing, inside sane bounds.
  FOR k IN SELECT jsonb_object_keys(COALESCE(p_timing, '{}'::jsonb)) LOOP
    IF NOT (v_flow->'timing' ? k) THEN
      RAISE EXCEPTION 'system_timing_only: That timing is not one this automation has.' USING ERRCODE = '22023', DETAIL = k;
    END IF;
    v_min := CASE k WHEN 'minutes_after' THEN 0 ELSE 5 END;
    v_max := CASE k WHEN 'minutes_after' THEN 1440 ELSE 10080 END;
    IF (p_timing->>k) !~ '^[0-9]+$' OR (p_timing->>k)::integer NOT BETWEEN v_min AND v_max THEN
      RAISE EXCEPTION '%', format('bad_timing: Pick between %s and %s minutes.', v_min, v_max) USING ERRCODE = '22023';
    END IF;
    v_flow := jsonb_set(v_flow, ARRAY['timing', k], to_jsonb((p_timing->>k)::integer));
  END LOOP;
  v_flow := jsonb_set(v_flow, '{steps,0}', v_step);
  SELECT COALESCE(max(fv.version), 0) + 1 INTO v_ver FROM public.form_automation_versions fv WHERE fv.automation_id = a.id;
  INSERT INTO public.form_automation_versions (form_id, version, flow, stops, published_by, automation_id, reason)
  VALUES (NULL, v_ver, v_flow, a.stops, auth.uid(), a.id, v_reason);
  UPDATE public.automations SET draft = v_flow, draft_rev = draft_rev + 1, live_version = v_ver, updated_by = auth.uid(), updated_at = now()
   WHERE id = a.id;
  -- Waiting reminders follow the new timing.
  v_kind := CASE p_key WHEN 'booking_reminder_24h' THEN '24h' WHEN 'booking_reminder_2h' THEN '2h' WHEN 'booking_reminder_15m' THEN '15m' END;
  IF v_kind IS NOT NULL THEN
    UPDATE public.booking_reminder_jobs j SET due_at = public.booking_4847_reminder_due(j.kind, b.call_at), updated_at = now()
      FROM public.book_call_leads b
     WHERE b.id = j.booking_id AND j.kind = v_kind AND j.state = 'pending'
       AND public.booking_4847_reminder_due(j.kind, b.call_at) > now();
  END IF;
  PERFORM public.crm_4847_audit(v.actor_email, 'automation.system_save', 'automation', a.id::text,
    jsonb_build_object('system_key', p_key, 'version', v_ver, 'words', p_words, 'timing', p_timing), v_reason);
  RETURN jsonb_build_object('version', v_ver, 'flow', v_flow);
END;
$function$;

-- Copied from 20290114184847_issue_4847_m18_review_queue.sql (crm_4847_move_demo_cards);
-- #4847 M28: the P7 data move is retired. Demo tasks stay Work cards (on the
-- board and the host card), so it moves nothing; an admin still runs it safely.
CREATE OR REPLACE FUNCTION public.crm_4847_move_demo_cards(p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text;
BEGIN
  v_actor := public.crm_4847_move_admin();
  RETURN jsonb_build_object('dry_run', p_dry_run IS DISTINCT FROM false, 'run_id', NULL, 'open_cards', 0, 'moved', 0,
                            'no_host_card', 0, 'left_with_a_person', 0, 'older_bookings_with_steps', 0, 'retired', true,
                            'words', 'Retired: demo tasks stay Work cards, on the board and on the host card.');
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Data: clear the demo steps, bring the actions back, convert the open cards
-- ---------------------------------------------------------------------------
UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = 'system',
       clear_reason = 'Replaced by the demo task on the Work board (Confirm new demo, Reconfirm demo).'
 WHERE a.kind = 'demo_step' AND a.cleared_at IS NULL;

DO $$
DECLARE r record; v_now timestamptz := now();
BEGIN
  -- Upcoming Host demos booked while M6 was live have no actions (or retired ones): queue them again.
  INSERT INTO public.booking_work_actions (booking_id, automation_kind, due_at, call_at, idempotency_key)
  SELECT b.id, k.kind, CASE k.kind WHEN 'booking_confirmation' THEN v_now ELSE b.call_at - interval '2 hours' END, b.call_at,
         CASE k.kind WHEN 'booking_confirmation' THEN 'demo_booked:' ELSE 'demo_hour:' END || b.id
    FROM public.book_call_leads b CROSS JOIN (VALUES ('booking_confirmation'), ('one_hour_confirmation')) k(kind)
   WHERE b.audience = 'host' AND b.status IN ('booked','moved') AND b.call_at > v_now
  ON CONFLICT (booking_id, automation_kind) DO NOTHING;
  UPDATE public.booking_work_actions a SET state = 'pending', claimed_at = NULL, updated_at = v_now,
         due_at = CASE a.automation_kind WHEN 'booking_confirmation' THEN v_now ELSE b.call_at - interval '2 hours' END, call_at = b.call_at
    FROM public.book_call_leads b
   WHERE b.id = a.booking_id AND a.state = 'cancelled' AND a.card_id IS NULL
     AND b.audience = 'host' AND b.status IN ('booked','moved') AND b.call_at > v_now;
  -- The reconfirm appears 2 hours before its call.
  UPDATE public.booking_work_actions a SET due_at = b.call_at - interval '2 hours', updated_at = v_now
    FROM public.book_call_leads b
   WHERE b.id = a.booking_id AND a.automation_kind = 'one_hour_confirmation' AND a.state IN ('pending','claimed');
  -- A reconfirm card made earlier than that (and not yet touched by a person) is archived and comes back on time.
  FOR r IN SELECT a.id AS action_id, w.id AS card_id, b.call_at
             FROM public.booking_work_actions a JOIN public.ops_work_cards w ON w.id = a.card_id
             JOIN public.book_call_leads b ON b.id = a.booking_id
            WHERE a.automation_kind = 'one_hour_confirmation' AND w.status = 'todo' AND w.archived_at IS NULL
              AND w.review_requested_at IS NULL AND b.status IN ('booked','moved') AND b.call_at - interval '2 hours' > v_now
              AND NOT EXISTS (SELECT 1 FROM public.ops_work_events e WHERE e.card_id = w.id AND e.actor_email <> 'system@usemingla.com')
  LOOP
    UPDATE public.ops_work_cards w SET archived_at = v_now, archived_by = 'system@usemingla.com',
           archive_reason = 'Made too early: the reconfirm task comes back 2 hours before the call (#4847 M28).',
           updated_by = 'system@usemingla.com', updated_via = 'system', updated_at = v_now, revision = w.revision + 1
     WHERE w.id = r.card_id;
    UPDATE public.booking_work_actions SET card_id = NULL, state = 'pending', due_at = r.call_at - interval '2 hours',
           auto_people = NULL, auto_record_id = NULL, updated_at = v_now WHERE id = r.action_id;
  END LOOP;
  -- Confirm cards that are due and missing, now.
  FOR r IN SELECT a.id FROM public.booking_work_actions a JOIN public.book_call_leads b ON b.id = a.booking_id
            WHERE a.automation_kind = 'booking_confirmation' AND a.state = 'pending' AND a.card_id IS NULL
              AND a.due_at <= v_now AND b.status IN ('booked','moved') AND b.call_at > v_now ORDER BY b.call_at LOOP
    PERFORM public.issue_4640_create_work_card(r.id);
  END LOOP;
  -- Every open demo card: M28 title, words, people and host card link.
  FOR r IN SELECT a.id FROM public.booking_work_actions a JOIN public.ops_work_cards w ON w.id = a.card_id
            WHERE w.status <> 'done' AND w.archived_at IS NULL ORDER BY a.card_id LOOP
    PERFORM public.issue_4847_demo_task_apply(r.id, 'system@usemingla.com', 'system',
      'Converted to the demo task (#4847): new title, people and host card link.');
  END LOOP;
END $$;

COMMIT;
