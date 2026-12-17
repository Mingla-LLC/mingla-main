-- Issue #4847 M52: Flows, the server rules (build stage S2 of the approved Flows spec, its 23-gap addendum, the
-- build plan and its three corrections; comments on #4847, 16 Dec 2026). Runs on M51 (forms.kind = 'flow').
--
-- What it adds (each item names the gap it closes):
--   1. ONE SERVER STEP (flows_step, service role; forms-submit action "flow"). For a live flow it records the
--      response (a form_submissions row made when About you is finished; its idempotency key is the response key),
--      its entry point, path, step reached, ending and booking key, and the response's own source_detail
--      (entry point, utm, ad set, click id, flow, version). Route is evaluated HERE, never in the browser
--      (flows_route_pick: first match wins, Otherwise last; conditions grade (the response's own; no grade only
--      reaches Otherwise), answer, host type, entry point or source, country, city, card stage (crm_stages ids),
--      contact rule). It returns the next step and never a grade or a score. It stamps the outreach link token's
--      first use and issues a hand-off token (flow_token_issue_system) when the way ends on a hand-off.
--      The same person, the same flow, within 24 hours continues the same response (form_submission_keys).
--   2. CARDS (flows_card_for_response; gaps 2, 3, 15). Email or phone first (crm_identifier_matches), the flow's
--      pipeline then the other one, which adds a pipeline row (as crm_record_pipeline_add does; never a second
--      card). A name alone never matches (it only feeds crm_duplicate_candidates; a clash of names gets a
--      second card that keeps the person's real name as its title, with a hidden twin mark in the live-name key (never a
--      phone or a random mark in the title), and only a contact-detail duplicate ever returns an existing card). Else a card at New lead (Found for creators) owned by
--      the flow's new_card_owner_rule (person, crm_rotation_next by country, or up for grabs). A matched card keeps
--      its owner and its first source. Region from the city answer. Locals keep the response and lead, no card.
--   3. GRADES (flows_grade_response; gaps 7, 8, 9). Answers go through crm_4847_answers_save_core with source form;
--      a call or panel answer is never overwritten; a skipped question gives no grade; a grade set by hand is kept
--      (History "re-scored: old -> new"; Q1: every automated re-score keeps it, only a person's call or panel answer
--      changes it); a flow's first grade C parks by the question set's C rule (Q2); the grade actions stay (A alert, C park)
--      and crm_4847_regrade no longer parks at Demo booked or later; an older card that comes back as A gets a
--      "came back as A" alert, once per response.
--   4. BOOKINGS (flows_booking_link trigger on book_call_leads; gap 6). A booking made inside a response with a host
--      card links that card on the server (crm_record_demos, link_source and linked_via 'flow'), which fires M43
--      (Demo booked by proof, the stage kept for undo) and M28 (Confirm new demo). At Demo held or later the
--      engine's "Call booked" applies and History gets a note. No card: it stays in Demos to link. A creator card
--      gets a note only (the Host demo calendar is not theirs).
--      Linking a booking or a PAST CALL is never a new call try and never auto-parks: the call-outcome and
--      round-email triggers skip a no-answer touch for a call that was linked after the fact or back-filled
--      (flows_call_is_history), so the four-card auto-park of 16 Dec cannot recur.
--   5. RETURNING PEOPLE (gap 10). Lost or Stopped: back to New lead (Found) with History "came back through <flow>";
--      parked: unparked (as crm_record_unpark does) and a follow up; Live or later: a History note only.
--   6. UNFINISHED (gap 14). forms_session_make_card never makes a second card for a flow whose About you already
--      made one: it raises follow up on that card. A flow response stopped after About you gets one follow up
--      (flows_unfinished_sweep, every 10 minutes). Anonymous flow runs are deleted after 30 days
--      (flows_anonymous_purge, nightly job issue_4847_flows_anonymous_purge).
--   7. DO NOT CONTACT / WARM INTRO ONLY (gap 19). A History note only: no follow up, no run, no Route automation;
--      the automation sender stops every card email but a form's own confirmation (automation_4847_card now
--      carries contact_rule). Booking confirmations and reminders are not automations and still go.
--   8. ADS. ad_match_contexts keeps gbraid and wbraid; crm_4847_ad_subject reads them. A grade made before the
--      response's Lead stored its ad context is queued for HostQualifiedLead afterwards (flows_qualified_lead_queue).
--   9. HISTORY (gap 22). crm_history gains the 'flows' filter: each response is a 'flow' row, and every note a flow
--      writes (via 'flow-<key>') files under Flows.
--  10. Q1 (review of S1): a flow with an About you step must have an audience (Hosts, Creators or Locals); a Booking
--      step's calendar must be the flow's audience; a card-stage condition must name a live stage
--      (flows_definition_problems with the audience).
--  11. LEADS. A flow response is a lead event with source 'flow'; the Leads counts and filter count it.
--      admin_form_archive refuses a flow (admin_flow_set_status takes the reason); admin_form_duplicate copies a
--      flow as a draft flow.
--
-- INVARIANTS (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_flows_server_rules.implementor.pg17.test.sql):
-- Invariant I-4847-FLOW-MATCH-IDENTIFIER-FIRST (#4847): a flow response matches a card by email or phone in either pipeline before it makes one; a name alone never matches
-- Invariant I-4847-FLOW-NO-SCORE-TO-VISITOR (#4847): flows_step never returns a grade, a score or a question set result
-- Invariant I-4847-LINKED-HISTORY-NOT-A-TRY (#4847): linking a booking or a past call never adds a call try and never auto-parks
-- Invariant I-4847-FLOW-HAND-GRADE-KEPT (#4847): a flow answer never overwrites a call or panel answer or a grade set by hand
--
-- Probe (read-only, before apply; every count must be 0 or null):
--   select count(*) from public.crm_record_demos where link_source not in ('card_link','confirmed_suggestion','picked','created_from_booking');
--   select to_regprocedure('public.flows_step(jsonb)');                                  -- null
--   select count(*) from public.forms where kind = 'flow' and audience = 'none';        -- 0 (no flow rows yet)
--
-- ROLLBACK (manual, in order): DROP the jobs issue_4847_flows_unfinished and issue_4847_flows_anonymous_purge;
--   DROP TRIGGER flows_booking_link ON book_call_leads; DROP FUNCTION flows_step(jsonb), flows_session_save(jsonb),
--   flows_route_pick(jsonb,jsonb), flows_condition_match(jsonb,jsonb), flows_route_context(uuid,jsonb),
--   flows_card_for_response(uuid), flows_grade_response(uuid,jsonb), flows_booking_link(), flows_call_is_history(uuid,timestamptz),
--   flows_unfinished_sweep(), flows_anonymous_purge(), flows_step_number(uuid,text), flows_answers_grade(jsonb,jsonb), flows_qualified_lead_queue(uuid), flows_entry_source(text), flows_entry_word(text),
--   flows_note(uuid,text,text,text), flows_definition_problems(jsonb,boolean,text);
--   restore from their files: flows_forms_guard, flows_versions_guard, admin_flow_save_draft and the forms_flow_guard
--   trigger (20290202104847), crm_4847_regrade and crm_4847_answers_save_core (20290114054847), crm_history (20290114184847), forms_session_make_card
--   (20290115024847), lead_ingest, leads_filter_scan, admin_leads_list (20280712044452), admin_form_archive
--   (20290114084847), admin_form_duplicate (20280712004452), automation_4847_card (20290115234847), crm_4847_ad_subject
--   (20290114104847), crm_engine_book_move (20290115224847), crm_record_create_core (20290115084847) and the call triggers (20290114044847, 20290114134847,
--   20290115224847); DROP the new columns (form_submissions source_detail, flow_grade, card_action, followed_up_at,
--   ended_at; ad_match_contexts gbraid, wbraid) and restore crm_record_demos' link_source checks; first rename or delete
--   any twin card (crm_records.name_twin IS NOT NULL) whose name and business another live card holds, DROP TRIGGER
--   crm_4847_zz_twin_key ON crm_records and FUNCTION crm_4847_twin_key(), restore crm_record_restore from
--   20290115084847_issue_4847_m29_person_cards.sql, then recreate
--   crm_records_live_name_key on (pipeline, name_key, COALESCE(business_key, '')) WHERE deleted_at IS NULL and DROP
--   COLUMN crm_records.name_twin.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 0. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.form_submissions
  ADD COLUMN source_detail jsonb CHECK (source_detail IS NULL OR (jsonb_typeof(source_detail) = 'object' AND octet_length(source_detail::text) <= 4096)),
  ADD COLUMN flow_grade text CHECK (flow_grade IS NULL OR flow_grade IN ('A','B','C')),
  ADD COLUMN card_action text CHECK (card_action IS NULL OR card_action IN
    ('made','matched','pipeline_added','reopened','unparked','noted','no_pipeline','test')),
  ADD COLUMN followed_up_at timestamptz,
  ADD COLUMN ended_at timestamptz;
COMMENT ON COLUMN public.form_submissions.source_detail IS
  '#4847 M52 gap 15: this response''s own source (entry point, utm, ad set, click id, flow, version). The card keeps its first source.';
COMMENT ON COLUMN public.form_submissions.flow_grade IS
  '#4847 M52: the grade of this response''s own graded answers (Route reads it). Staff only; never sent to the visitor.';
CREATE INDEX form_submissions_flow_open_idx ON public.form_submissions (updated_at)
  WHERE ending IS NULL AND crm_record_id IS NOT NULL AND followed_up_at IS NULL AND NOT is_test;

ALTER TABLE public.ad_match_contexts
  ADD COLUMN gbraid text CHECK (gbraid IS NULL OR gbraid ~ '^[A-Za-z0-9._~-]{10,200}$'),
  ADD COLUMN wbraid text CHECK (wbraid IS NULL OR wbraid ~ '^[A-Za-z0-9._~-]{10,200}$');
COMMENT ON COLUMN public.ad_match_contexts.gbraid IS '#4847 M52: the Google iOS app-campaign click id the visit arrived with. Never kept with ads off.';
COMMENT ON COLUMN public.ad_match_contexts.wbraid IS '#4847 M52: the Google web-to-app click id the visit arrived with. Never kept with ads off.';

-- Final gate 3 P2-F4-4: two people may share a name (and business). A card's title is the person's name only, never a
-- phone or a random mark. The live-name key keeps one card per person name and business for everyone (Admin, agents,
-- imports), and a hidden twin mark joins the key only on a card a flow made for a second person whose name another
-- live card already holds (crm_record_create_core sets it, for the flows actor only). No screen, list, search, email
-- or agent reads name_twin; crm_duplicate_candidates pairs a twin with its namesake ("Possible duplicate"). The
-- unfinished-form sweep (forms_session_make_card) makes its name-clash cards the same way. Existing rows are untouched.
ALTER TABLE public.crm_records ADD COLUMN name_twin uuid;
COMMENT ON COLUMN public.crm_records.name_twin IS
  '#4847 M52: hidden. Set only on a card a flow made for a second person with a live card''s name (and business), so both keep their real name as the title. Part of crm_records_live_name_key; never shown.';
DROP INDEX public.crm_records_live_name_key;
CREATE UNIQUE INDEX crm_records_live_name_key
  ON public.crm_records (pipeline, name_key, COALESCE(business_key, ''), COALESCE(name_twin::text, '')) WHERE deleted_at IS NULL;

-- Final gate 4 P3-F5-2: a twin is a twin of one name and business. Renamed (its person or its business), it is an
-- ordinary card again: the mark is cleared, so the live-name key refuses a rename onto a name and business another live
-- card holds (duplicate_name, through each writer's own unique_violation answer), exactly as for an ordinary card. Only
-- twin rows run it (WHEN), and it runs after the person sync (name order), so a rename made by a contact change counts.
CREATE FUNCTION public.crm_4847_twin_key() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  IF NEW.pipeline IS DISTINCT FROM OLD.pipeline
     OR public.crm_name_key(NEW.name) IS DISTINCT FROM OLD.name_key
     OR COALESCE(public.crm_name_key(NEW.business_name), '') IS DISTINCT FROM COALESCE(OLD.business_key, '') THEN
    NEW.name_twin := NULL;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.crm_4847_twin_key() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_zz_twin_key BEFORE UPDATE ON public.crm_records
  FOR EACH ROW WHEN (OLD.name_twin IS NOT NULL) EXECUTE FUNCTION public.crm_4847_twin_key();

ALTER TABLE public.crm_record_demos DROP CONSTRAINT crm_record_demos_link_source_check,
  ADD CONSTRAINT crm_record_demos_link_source_check
    CHECK (link_source IN ('card_link', 'confirmed_suggestion', 'picked', 'created_from_booking', 'flow'));
ALTER TABLE public.crm_record_demos DROP CONSTRAINT crm_record_demos_linked_by_check,
  ADD CONSTRAINT crm_record_demos_linked_by_check CHECK ((link_source IN ('card_link', 'flow')) = (linked_by IS NULL));

-- ---------------------------------------------------------------------------
-- 1. Small helpers
-- ---------------------------------------------------------------------------
-- The card source for an entry point (the card keeps the first one).
CREATE FUNCTION public.flows_entry_source(p_entry text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_entry
    WHEN 'own_page' THEN 'website' WHEN 'website_block' THEN 'website' WHEN 'popup' THEN 'website'
    WHEN 'outreach_link' THEN 'outreach' WHEN 'ad' THEN 'ad' WHEN 'qr' THEN 'qr' WHEN 'tool_report' THEN 'free_tool'
    WHEN 'host_app' THEN 'host_app' WHEN 'call' THEN 'call' WHEN 'agent' THEN 'agent' ELSE 'flow' END
$$;

-- Retest 2 (P2-RT2-1 sweep): an entry point in words for History ("Came through the flow 'X' (Meta ad)"), never its key.
CREATE FUNCTION public.flows_entry_word(p_entry text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_entry
    WHEN 'own_page' THEN 'own page' WHEN 'website_block' THEN 'website block' WHEN 'popup' THEN 'pop-up'
    WHEN 'outreach_link' THEN 'outreach link' WHEN 'ad' THEN 'Meta ad' WHEN 'qr' THEN 'QR code' WHEN 'tool_report' THEN 'tool report'
    WHEN 'host_app' THEN 'Host app' WHEN 'call' THEN 'on a call' WHEN 'agent' THEN 'agent' ELSE 'a link' END
$$;

-- A History line written by a flow: via 'flow-<key>' files it under Flows.
CREATE FUNCTION public.flows_note(p_record uuid, p_pipeline text, p_form_key text, p_body text) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', 'flows@usemingla.com', left('flow-' || COALESCE(p_form_key, 'flow'), 40), left(p_body, 4000),
          clock_timestamp(), clock_timestamp(), p_pipeline)
  RETURNING id
$$;

-- A call touch is history when its call was back-filled or linked to the card after it arrived (its activity was
-- made in a later transaction than the call row). A live call's touch is made with the call.
CREATE FUNCTION public.flows_call_is_history(p_call uuid, p_activity_created timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((SELECT k.via = 'backfill' OR k.created_at < p_activity_created
                     FROM public.crm_calls k WHERE k.id = p_call), false)
$$;

-- ---------------------------------------------------------------------------
-- 2. Q1 and the audience rules (publish checks that need the flow's audience)
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER (final test P0-1), with the same guard as the 2-argument check in M51: it reads
-- booking_scheduler_profiles (closed to signed-in users) and Admin calls it as the signed-in user.
CREATE FUNCTION public.flows_definition_problems(p jsonb, p_publish boolean, p_audience text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_err jsonb;
  v_s jsonb; v_i integer := 0; v_pipe text; v_c jsonb; v_v text; v_cal text;
BEGIN
  IF pg_catalog.pg_trigger_depth() = 0 AND auth.uid() IS NOT NULL AND NOT COALESCE(public.forms_can_edit(), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  v_err := public.flows_definition_problems(p, p_publish);
  IF jsonb_typeof(p->'steps') IS DISTINCT FROM 'array' THEN RETURN v_err; END IF;
  v_pipe := CASE p_audience WHEN 'host' THEN 'hosts' WHEN 'creator' THEN 'creators' END;
  FOR v_s IN SELECT value FROM jsonb_array_elements(p->'steps') LOOP
    -- Q1: About you makes a lead, and a lead needs a label.
    IF v_s->>'type' = 'details' AND COALESCE(p_audience, 'none') NOT IN ('host','creator','local') THEN
      v_err := v_err || jsonb_build_object('path', format('steps.%s', v_i), 'code', 'details_needs_audience');
    END IF;
    IF p_publish AND v_s->>'type' = 'booking' AND p_audience IN ('host','creator','local') THEN
      SELECT b.audience INTO v_cal FROM public.booking_scheduler_profiles b WHERE b.key = v_s->>'calendar_key';
      IF v_cal IS NOT NULL AND v_cal <> p_audience THEN
        v_err := v_err || jsonb_build_object('path', format('steps.%s.calendar_key', v_i), 'code', 'calendar_wrong_audience');
      END IF;
    END IF;
    IF p_publish AND v_s->>'type' = 'route' AND jsonb_typeof(v_s->'paths') = 'array' THEN
      FOR v_c IN SELECT c.value FROM jsonb_array_elements(v_s->'paths') pa,
                        jsonb_array_elements(CASE WHEN jsonb_typeof(pa.value->'conditions') = 'array' THEN pa.value->'conditions' ELSE '[]'::jsonb END) c
                  WHERE c.value->>'kind' = 'card_stage' LOOP
        FOR v_v IN SELECT x FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_c->'in') = 'array' THEN v_c->'in' ELSE '[]'::jsonb END) x LOOP
          IF v_v <> 'none' AND (v_pipe IS NULL OR NOT EXISTS (
               SELECT 1 FROM public.crm_stages st WHERE st.pipeline = v_pipe AND st.id = v_v AND st.retired_at IS NULL)) THEN
            v_err := v_err || jsonb_build_object('path', format('steps.%s.paths', v_i), 'code', 'stage_unknown');
          END IF;
        END LOOP;
      END LOOP;
    END IF;
    v_i := v_i + 1;
  END LOOP;
  RETURN v_err;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_definition_problems(jsonb, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_definition_problems(jsonb, boolean, text) TO authenticated, service_role;

-- Copied from 20290202104847_issue_4847_m51_flows_foundation.sql; #4847 M52: an audience change is checked too: a
-- published flow with About you cannot lose its audience (Q1).
CREATE OR REPLACE FUNCTION public.flows_forms_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE v_problems jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.kind = 'flow' AND NEW.kind <> 'flow' THEN
    RAISE EXCEPTION 'flow_kind_fixed' USING ERRCODE = '22023';
  END IF;
  IF NEW.kind = 'flow' THEN
    v_problems := public.flows_definition_problems(NEW.draft, false);
    IF jsonb_array_length(v_problems) > 0 THEN
      RAISE EXCEPTION 'flow_definition_invalid' USING ERRCODE = '22023', DETAIL = v_problems::text;
    END IF;
    IF NEW.audience = 'none' AND NEW.live_version_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.form_versions v, jsonb_array_elements(v.definition->'steps') s
          WHERE v.id = NEW.live_version_id AND s->>'type' = 'details') THEN
      RAISE EXCEPTION 'details_needs_audience' USING ERRCODE = '22023';
    END IF;
  ELSIF NEW.draft->>'schema' = 'flow/1' THEN
    RAISE EXCEPTION 'flow_definition_on_form' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$fn$;
DROP TRIGGER forms_flow_guard ON public.forms;
CREATE TRIGGER forms_flow_guard BEFORE INSERT OR UPDATE OF kind, draft, audience ON public.forms
  FOR EACH ROW EXECUTE FUNCTION public.flows_forms_guard();

-- Copied from 20290202104847_issue_4847_m51_flows_foundation.sql; #4847 M52: the publish rules include the audience ones.
CREATE OR REPLACE FUNCTION public.flows_versions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE v_kind text; v_aud text; v_problems jsonb;
BEGIN
  SELECT f.kind, f.audience INTO v_kind, v_aud FROM public.forms f WHERE f.id = NEW.form_id;
  IF v_kind = 'flow' THEN
    IF NEW.publish_reason IS NULL THEN
      RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
    END IF;
    v_problems := public.flows_definition_problems(NEW.definition, true, v_aud);
    IF jsonb_array_length(v_problems) > 0 THEN
      RAISE EXCEPTION 'publish_check_failed' USING ERRCODE = '22023', DETAIL = v_problems::text;
    END IF;
  ELSIF NEW.definition->>'schema' = 'flow/1' THEN
    RAISE EXCEPTION 'flow_definition_on_form' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Route, on the server (spec section 3; gaps 4, 7, 10)
-- ---------------------------------------------------------------------------
-- One condition against the response's context. A value missing from the context never matches (no grade: only
-- Otherwise; no card: card_stage 'none'; no rule: contact_rule 'none').
CREATE FUNCTION public.flows_condition_match(c jsonb, ctx jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $fn$
DECLARE v_in jsonb; v_val jsonb; v_kind text := c->>'kind';
BEGIN
  v_in := CASE WHEN jsonb_typeof(c->'in') = 'array' THEN c->'in'
               WHEN c ? 'eq' THEN jsonb_build_array(c->'eq') ELSE '[]'::jsonb END;
  v_val := CASE v_kind
    WHEN 'grade' THEN ctx->'grade'
    WHEN 'answer' THEN ctx->'answers'->(c->>'key')
    WHEN 'host_type' THEN ctx->'icp'
    WHEN 'entry_point' THEN jsonb_build_array(ctx->'entry_point', ctx->'entry_point_id', ctx->'source')
    WHEN 'country' THEN to_jsonb(upper(ctx->>'country'))
    WHEN 'city' THEN to_jsonb(lower(btrim(ctx->>'city')))
    WHEN 'card_stage' THEN to_jsonb(COALESCE(ctx->>'card_stage', 'none'))
    WHEN 'contact_rule' THEN to_jsonb(COALESCE(ctx->>'contact_rule', 'none'))
    ELSE NULL END;
  IF v_val IS NULL OR jsonb_typeof(v_val) = 'null' THEN RETURN false; END IF;
  IF v_kind = 'city' THEN
    v_in := COALESCE((SELECT jsonb_agg(to_jsonb(lower(btrim(x)))) FROM jsonb_array_elements_text(v_in) x), '[]'::jsonb);
  ELSIF v_kind = 'country' THEN
    v_in := COALESCE((SELECT jsonb_agg(to_jsonb(upper(x))) FROM jsonb_array_elements_text(v_in) x), '[]'::jsonb);
  END IF;
  IF jsonb_typeof(v_val) = 'array' THEN   -- a multi-choice answer, or the entry point's three names
    RETURN EXISTS (SELECT 1 FROM jsonb_array_elements(v_val) a, jsonb_array_elements(v_in) w
                    WHERE jsonb_typeof(a) <> 'null' AND a = w);
  END IF;
  RETURN EXISTS (SELECT 1 FROM jsonb_array_elements(v_in) w WHERE w = v_val);
END;
$fn$;

-- The first path whose conditions all match; Otherwise (last) always matches. {id, next, actions}.
CREATE FUNCTION public.flows_route_pick(p_step jsonb, p_ctx jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $fn$
DECLARE v_p jsonb;
BEGIN
  FOR v_p IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_step->'paths') = 'array' THEN p_step->'paths' ELSE '[]'::jsonb END) LOOP
    IF v_p->'otherwise' = 'true'::jsonb OR (
         jsonb_typeof(v_p->'conditions') = 'array' AND jsonb_array_length(v_p->'conditions') > 0
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p->'conditions') c WHERE NOT public.flows_condition_match(c, p_ctx))) THEN
      RETURN jsonb_build_object('id', v_p->>'id', 'next', v_p->>'next',
                                'actions', CASE WHEN jsonb_typeof(v_p->'actions') = 'array' THEN v_p->'actions' ELSE '[]'::jsonb END);
    END IF;
  END LOOP;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_condition_match(jsonb, jsonb), public.flows_route_pick(jsonb, jsonb),
  public.flows_entry_source(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_condition_match(jsonb, jsonb), public.flows_route_pick(jsonb, jsonb),
  public.flows_entry_source(text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.flows_note(uuid, text, text, text), public.flows_call_is_history(uuid, timestamptz), public.flows_entry_word(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_note(uuid, text, text, text), public.flows_call_is_history(uuid, timestamptz), public.flows_entry_word(text) TO service_role;

-- What Route reads for a response (and its card), plus the answers given in this step.
CREATE FUNCTION public.flows_route_context(p_submission uuid, p_extra jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE s public.form_submissions; f public.forms; v_pipe text; v_ans jsonb := '{}'::jsonb; v_k text; v_v jsonb;
        c public.crm_records; x public.crm_record_pipelines; v_icp text;
BEGIN
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission;
  IF FOUND THEN
    SELECT * INTO f FROM public.forms WHERE id = s.form_id;
    -- Every step's answers, flattened (the newest step wins a shared key).
    FOR v_k, v_v IN SELECT e.key, e.value FROM jsonb_each(s.answers) e LOOP
      IF jsonb_typeof(v_v) = 'object' THEN v_ans := v_ans || v_v; ELSE v_ans := v_ans || jsonb_build_object(v_k, v_v); END IF;
    END LOOP;
    v_pipe := CASE f.audience WHEN 'creator' THEN 'creators' WHEN 'host' THEN 'hosts' END;
    IF s.crm_record_id IS NOT NULL THEN
      SELECT * INTO c FROM public.crm_records r WHERE r.id = s.crm_record_id AND r.deleted_at IS NULL;
      SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = s.crm_record_id AND p.pipeline = v_pipe;
      SELECT i.icp INTO v_icp FROM public.crm_record_icps i WHERE i.record_id = s.crm_record_id AND i.pipeline = v_pipe AND i.is_main;
    END IF;
  END IF;
  IF jsonb_typeof(p_extra->'answers') = 'object' THEN v_ans := v_ans || (p_extra->'answers'); END IF;
  RETURN jsonb_build_object(
    'grade', s.flow_grade,
    'answers', v_ans,
    'icp', COALESCE(v_ans->>'icp', v_ans->>'host_type', v_icp),
    'entry_point', COALESCE(s.entry_point, p_extra->>'entry_point'),
    'entry_point_id', COALESCE(s.source_detail->>'entry_point_id', p_extra->>'entry_point_id'),
    'source', public.flows_entry_source(COALESCE(s.entry_point, p_extra->>'entry_point')),
    'country', COALESCE(s.phone_country, v_ans->>'country', p_extra->>'country'),
    'city', COALESCE(v_ans->>'city', p_extra->>'city'),
    'card_stage', COALESCE(x.stage, CASE WHEN c.id IS NOT NULL THEN c.stage END, p_extra->>'card_stage'),
    'contact_rule', COALESCE(c.contact_rule, p_extra->>'contact_rule'));
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_route_context(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_route_context(uuid, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Cards: match by email or phone first, then make one (gaps 2, 3, 10, 13, 15, 19)
-- ---------------------------------------------------------------------------
-- Returns {record_id, action, pipeline}. Idempotent: a response that has its card keeps it.
CREATE FUNCTION public.flows_card_for_response(p_submission uuid, p_token_card uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  s public.form_submissions; f public.forms; c public.crm_records; x public.crm_record_pipelines;
  v_pipe text; v_other text; v_idents jsonb := '[]'::jsonb; v_hits jsonb; v_rec uuid; v_action text; v_first text;
  v_owner text; v_country text; v_fields jsonb; v_res jsonb; v_region uuid; v_name text; v_home text;
  v_label text; v_ctx jsonb; v_stage_pos integer; v_live_pos integer; v_ok boolean; v_due timestamptz := now() + interval '2 hours';
  v_business text;
BEGIN
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO f FROM public.forms WHERE id = s.form_id;
  IF s.crm_record_id IS NOT NULL THEN
    RETURN jsonb_build_object('record_id', s.crm_record_id, 'action', COALESCE(s.card_action, 'matched'), 'repeat', true);
  END IF;
  IF s.is_test THEN
    UPDATE public.form_submissions SET routing_status = 'lead_only', card_action = 'test', updated_at = now() WHERE id = s.id;
    RETURN jsonb_build_object('record_id', NULL, 'action', 'test');
  END IF;
  v_pipe := CASE f.audience WHEN 'host' THEN 'hosts' WHEN 'creator' THEN 'creators' END;
  IF v_pipe IS NULL THEN   -- Locals or no audience: the response and the lead stay, no card (spec section 6)
    UPDATE public.form_submissions SET routing_status = 'lead_only', card_action = 'no_pipeline', updated_at = now() WHERE id = s.id;
    RETURN jsonb_build_object('record_id', NULL, 'action', 'no_pipeline');
  END IF;
  v_other := CASE v_pipe WHEN 'hosts' THEN 'creators' ELSE 'hosts' END;

  -- A known entry point (the card's own outreach link) is that card.
  IF p_token_card IS NOT NULL THEN
    SELECT * INTO c FROM public.crm_records r WHERE r.id = p_token_card AND r.deleted_at IS NULL;
    IF FOUND THEN v_rec := c.id; v_action := 'matched'; END IF;
  END IF;

  -- Email or phone first: this flow's pipeline, then the other one (gap 2). A name alone never matches here.
  IF v_rec IS NULL THEN
    v_idents := jsonb_build_array(jsonb_build_object('kind', 'email', 'value', s.email, 'value_key', public.crm_ident_key('email', s.email)));
    IF s.phone_e164 IS NOT NULL THEN
      v_idents := v_idents || jsonb_build_object('kind', 'phone', 'value', s.phone_e164, 'value_key', public.crm_ident_key('phone', s.phone_e164));
    END IF;
    v_hits := public.crm_identifier_matches(v_pipe, v_idents, NULL);
    IF jsonb_array_length(v_hits) > 0 THEN
      v_rec := (v_hits->0->'record'->>'id')::uuid; v_action := 'matched';
    ELSE
      v_hits := public.crm_identifier_matches(v_other, v_idents, NULL);
      IF jsonb_array_length(v_hits) > 0 THEN v_rec := (v_hits->0->'record'->>'id')::uuid; v_action := 'pipeline_added'; END IF;
    END IF;
  END IF;

  v_first := public.crm_pipeline_def(v_pipe)->'stages'->0->>'id';
  v_ctx := public.flows_route_context(s.id, '{}'::jsonb);
  v_country := COALESCE(s.phone_country, upper(v_ctx->>'country'), public.crm_4847_submission_country(s));
  IF v_rec IS NULL THEN
    -- A new card at New lead (Found for creators), owned by the flow's rule (gap 3).
    v_owner := CASE f.new_card_owner_rule
                 WHEN 'person' THEN f.new_card_owner_email
                 WHEN 'country_rotation' THEN public.crm_rotation_next(CASE WHEN v_country IN ('NG','US') THEN v_country END, false)
                 ELSE NULL END;
    IF v_owner IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_owner) THEN v_owner := NULL; END IF;
    -- Region from the city answer (seeding cities), only on a new card.
    SELECT sc.id INTO v_region FROM public.seeding_cities sc
     WHERE lower(sc.name) = lower(btrim(COALESCE(v_ctx->>'city', '')))
       AND (v_country IS NULL OR sc.country_code = v_country)
     ORDER BY sc.created_at LIMIT 1;
    v_fields := jsonb_strip_nulls(jsonb_build_object(
      'name', COALESCE(s.name, split_part(s.email, '@', 1)), 'contact', COALESCE(s.name, s.email),
      'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END,
      'source', public.flows_entry_source(s.entry_point), 'region_id', v_region,
      'identifiers', (SELECT jsonb_agg(e - 'value_key') FROM jsonb_array_elements(v_idents) e), 'owners', CASE WHEN v_owner IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_owner) END));
    v_res := public.crm_record_create_core(v_pipe, v_fields, 'flows@usemingla.com', left('flow-' || f.key, 40));
    IF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'name' THEN
      -- A name clash is not a match (gap 2): a second card for this person. Final gate 3 P2-F4-4: its title is the
      -- person's real name, never their contact or a random mark; a hidden twin mark (crm_records.name_twin) keeps the
      -- live-name key unique, and crm_duplicate_candidates shows the pair as a possible duplicate.
      v_res := public.crm_record_create_core(v_pipe, v_fields || jsonb_build_object('name_twin', true), 'flows@usemingla.com', left('flow-' || f.key, 40));
    END IF;
    IF v_res->>'status' = 'created' THEN
      v_rec := (v_res->'record'->>'id')::uuid; v_action := 'made';
      UPDATE public.crm_records SET source_detail = s.source_detail WHERE id = v_rec AND source_detail IS NULL;
      PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Came through the flow ''%s'' (%s).', f.name,
                                public.flows_entry_word(s.entry_point)));
    ELSIF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'identifier' THEN
      v_rec := NULLIF(v_res->'existing'->>'id', '')::uuid;  -- an identifier raced in: that card
      v_action := 'matched';
    END IF;   -- anything else: no card, and the raise below marks the response failed
  END IF;
  IF v_rec IS NULL THEN RAISE EXCEPTION 'flows_card: the pipeline did not take the card' USING ERRCODE = 'P0001'; END IF;
  -- Final test P2-5: the business name typed in About you (business; a moved form's venue or brand) shows on a host
  -- card. It fills an empty business name only; a name already on the card (typed by a person, or from a brand or
  -- place) is never overwritten.
  IF v_pipe = 'hosts' THEN
    SELECT left(btrim(regexp_replace(a.v, '[[:cntrl:][:space:]]+', ' ', 'g')), 160) INTO v_business
      FROM jsonb_each(CASE WHEN jsonb_typeof(s.answers) = 'object' THEN s.answers ELSE '{}'::jsonb END) st,
           LATERAL (SELECT st.value->>k AS v, o FROM unnest(ARRAY['business','venue','brand']) WITH ORDINALITY u(k, o)) a
     WHERE jsonb_typeof(st.value) = 'object' AND NULLIF(btrim(COALESCE(a.v, '')), '') IS NOT NULL
     ORDER BY a.o LIMIT 1;
    -- Retest P0-R1: two people may share a name. When another live card already holds this person's name with this
    -- business (crm_records_live_name_key: pipeline, name, business), the fill would make that index refuse the
    -- write and the response would lose its card. The match stays by email or phone (a name alone never matches),
    -- so the response keeps the card found or made above, the business is not filled in, and History says so.
    IF v_business IS NOT NULL THEN
      v_ok := false;
      IF EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = v_rec AND r.pipeline = 'hosts'
                    AND NULLIF(btrim(COALESCE(r.business_name, '')), '') IS NULL) THEN
        IF NOT EXISTS (SELECT 1 FROM public.crm_records r JOIN public.crm_records o
                          ON o.pipeline = r.pipeline AND o.name_key = r.name_key AND o.id <> r.id AND o.deleted_at IS NULL
                         WHERE r.id = v_rec AND COALESCE(o.business_key, '') = COALESCE(public.crm_name_key(v_business), '')) THEN
          BEGIN
            UPDATE public.crm_records SET business_name = v_business, updated_by = 'flows@usemingla.com', updated_at = clock_timestamp()
             WHERE id = v_rec AND NULLIF(btrim(COALESCE(business_name, '')), '') IS NULL;
            v_ok := FOUND;
          EXCEPTION WHEN unique_violation THEN
            v_ok := false;   -- the same name and business were saved on another card at the same moment
          END;
        END IF;
        IF NOT v_ok THEN
          PERFORM public.flows_note(v_rec, v_pipe, f.key, left(format(
            'Said their business is %s. Another card already has this name with that business, so it was not added here: it may be the same person.',
            v_business), 4000));
        END IF;
      END IF;
    END IF;
  END IF;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = v_rec;

  -- The other pipeline's card joins this pipeline (crm_record_pipeline_add's rule; the system is the actor).
  IF v_action IN ('matched', 'pipeline_added') AND NOT EXISTS (
       SELECT 1 FROM public.crm_record_pipelines p WHERE p.record_id = v_rec AND p.pipeline = v_pipe) THEN
    INSERT INTO public.crm_record_pipelines (record_id, pipeline, is_home, stage, joined_reason, joined_by, joined_at)
    VALUES (v_rec, v_pipe, false, v_first, left(format('Came through the flow ''%s''.', f.name), 300), 'flows@usemingla.com', clock_timestamp());
    SELECT o.owner_email INTO v_owner FROM public.crm_record_owners o
     WHERE o.record_id = v_rec AND COALESCE(o.pipeline, c.pipeline) = c.pipeline AND o.is_main LIMIT 1;
    IF v_owner IS NOT NULL AND EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_owner) THEN
      INSERT INTO public.crm_record_owners (record_id, pipeline, owner_email, added_by, added_at)
      VALUES (v_rec, v_pipe, v_owner, 'flows@usemingla.com', clock_timestamp());
    END IF;
    PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Added to %s at %s: came through the flow ''%s''.', initcap(v_pipe),
                              public.crm_stage_def(v_pipe, v_first)->>'label', f.name));
    v_action := 'pipeline_added';
  ELSIF v_action = 'matched' THEN
    -- A returning person (gap 10). Do not contact and Warm intro only: a note only (gap 19).
    SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = v_rec AND p.pipeline = v_pipe;
    v_stage_pos := (public.crm_stage_def(v_pipe, x.stage)->>'pos')::integer;
    v_live_pos := (public.crm_stage_def(v_pipe, CASE v_pipe WHEN 'hosts' THEN 'live' ELSE 'booked' END)->>'pos')::integer;
    IF c.contact_rule IN ('do_not_contact', 'warm_intro_only') THEN
      PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Answered the flow ''%s''. %s: nothing is sent and nobody is alerted.',
                                f.name, CASE c.contact_rule WHEN 'do_not_contact' THEN 'Do not contact' ELSE 'Warm intro only' END));
      v_action := 'noted';
    ELSIF x.stage IN ('lost', 'passed') THEN
      v_label := public.crm_stage_def(v_pipe, v_first)->>'label';
      BEGIN
        IF v_pipe = 'hosts' AND c.pipeline = 'hosts' THEN
          v_ok := public.crm_engine_move(v_rec, ARRAY['lost'], v_first, format('they came back through the flow ''%s''', f.name), NULL);
        ELSE
          v_ok := false;
          IF c.pipeline = v_pipe THEN
            UPDATE public.crm_records SET stage = v_first, stage_reason = NULL, updated_by = 'flows@usemingla.com', updated_at = clock_timestamp()
             WHERE id = v_rec;
          ELSE
            UPDATE public.crm_record_pipelines SET stage = v_first WHERE record_id = v_rec AND pipeline = v_pipe;
          END IF;
          INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
          VALUES (v_rec, 'stage_move', 'flows@usemingla.com', left('flow-' || f.key, 40),
                  left(format('Came back through the flow ''%s''.', f.name), 4000), x.stage, v_first, clock_timestamp(), clock_timestamp(), v_pipe);
          v_ok := true;
        END IF;
      EXCEPTION WHEN others THEN
        v_ok := false;
      END;
      PERFORM public.flows_note(v_rec, v_pipe, f.key, CASE WHEN v_ok
        THEN format('Came back through the flow ''%s'': back to %s.', f.name, v_label)
        ELSE format('Came back through the flow ''%s''. The card stays closed: move it to %s if they are back.', f.name, v_label) END);
      PERFORM public.crm_4847_alert_raise(v_rec, v_pipe, 'follow_up', left(format('Came back: %s answered %s', c.name, f.name), 200), v_due,
                                          'follow_up:flow:' || s.id::text, jsonb_build_object('form_key', f.key, 'submission_id', s.id));
      v_action := 'reopened';
    ELSIF x.parked_until IS NOT NULL THEN
      -- crm_record_unpark's rule, with the system as the actor.
      UPDATE public.crm_record_pipelines SET parked_until = NULL, parked_reason = NULL WHERE record_id = v_rec AND pipeline = v_pipe;
      PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Unparked: came back through the flow ''%s''.', f.name));
      PERFORM public.crm_4847_alert_raise(v_rec, v_pipe, 'follow_up', left(format('Back from park: %s answered %s', c.name, f.name), 200), v_due,
                                          'follow_up:flow:' || s.id::text, jsonb_build_object('form_key', f.key, 'submission_id', s.id));
      v_action := 'unparked';
    ELSIF v_stage_pos >= v_live_pos THEN
      PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Answered the flow ''%s'' (already %s).', f.name, public.crm_stage_def(v_pipe, x.stage)->>'label'));
      v_action := 'noted';
    ELSE
      PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Came back through the flow ''%s'' (%s).', f.name, public.flows_entry_word(s.entry_point)));
    END IF;
  END IF;

  UPDATE public.form_submissions
     SET crm_record_id = v_rec, card_action = v_action,
         routing_status = CASE WHEN v_action = 'made' THEN 'routed' ELSE 'noted_existing' END, updated_at = now()
   WHERE id = s.id;
  -- The person's lead points at the card (as forms_route_submission does).
  UPDATE public.leads SET crm_record_id = v_rec, crm_pipeline = v_pipe, updated_at = now()
   WHERE email_key = s.email AND crm_record_id IS NULL;
  RETURN jsonb_build_object('record_id', v_rec, 'action', v_action, 'pipeline', v_pipe);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_card_for_response(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_card_for_response(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Grades (gaps 7, 8, 9)
-- ---------------------------------------------------------------------------
-- Scores this response's own answers to a graded step (Route reads the result), and saves them on the card through
-- crm_4847_answers_save_core (source form) unless a call or panel answer is there. Returns the response's grade or NULL.
CREATE FUNCTION public.flows_grade_response(p_submission uuid, p_step jsonb) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  s public.form_submissions; f public.forms; v_pipe text; v_ver uuid; v_q jsonb; v_key text; v_ans jsonb;
  v_keep jsonb := '{}'::jsonb; v_res jsonb; v_grade text; x public.crm_record_pipelines; y public.crm_record_pipelines;
  c public.crm_records; v_new text; v_icp text; v_park jsonb;
BEGIN
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO f FROM public.forms WHERE id = s.form_id;
  v_pipe := CASE f.audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END;
  SELECT rv.id INTO v_ver FROM public.grading_rubric_versions rv
   WHERE rv.rubric_id::text = p_step->>'question_set_id' AND rv.version::text = p_step->>'question_set_version';
  IF v_ver IS NULL THEN RETURN NULL; END IF;
  v_ans := s.answers->(p_step->>'id');
  IF jsonb_typeof(v_ans) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
  -- Only answers this question set has; a skipped question is left out (no grade from nothing).
  FOR v_q IN SELECT q FROM jsonb_array_elements(public.grading_4847_version_json(v_ver)->'questions') q LOOP
    v_key := v_q->>'key';
    IF jsonb_typeof(v_ans->v_key) = 'string'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_q->'answers') a WHERE a->>'key' = v_ans->>v_key) THEN
      v_keep := v_keep || jsonb_build_object(v_key, v_ans->>v_key);
    END IF;
  END LOOP;
  IF v_keep = '{}'::jsonb THEN
    UPDATE public.form_submissions SET flow_grade = NULL, updated_at = now() WHERE id = s.id;
    RETURN NULL;
  END IF;
  v_res := public.grading_score(v_keep, v_ver);
  v_grade := CASE WHEN COALESCE((v_res->>'answered')::integer, 0) > 0 THEN v_res->>'grade' END;
  UPDATE public.form_submissions SET flow_grade = v_grade, updated_at = now() WHERE id = s.id;

  IF s.crm_record_id IS NULL OR s.is_test THEN RETURN v_grade; END IF;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = s.crm_record_id;
  SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = s.crm_record_id AND p.pipeline = v_pipe;
  -- The question set's host type becomes the card's main one when it has none (as the form qualifier does, M20),
  -- so the card is graded on this question set.
  SELECT r.icp INTO v_icp FROM public.grading_rubrics r JOIN public.grading_rubric_versions rv ON rv.rubric_id = r.id
   WHERE rv.id = v_ver AND r.pipeline = v_pipe;
  IF v_icp IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_record_icps i WHERE i.record_id = s.crm_record_id AND i.pipeline = v_pipe AND i.is_main) THEN
    PERFORM public.crm_4847_record_icp_set_core(s.crm_record_id, v_pipe, ARRAY[v_icp], v_icp, 'flows@usemingla.com');
  END IF;
  -- A call or panel answer on the card is never overwritten by a form answer.
  v_keep := v_keep - ARRAY(SELECT q.key FROM public.crm_grade_answers a JOIN public.grading_questions q ON q.id = a.question_id
                            WHERE a.record_id = s.crm_record_id AND a.pipeline = v_pipe AND a.confirmed AND a.source IN ('call', 'panel'));
  IF v_keep = '{}'::jsonb THEN RETURN v_grade; END IF;
  -- Source form: a grade set by hand is kept (crm_4847_answers_save_core, Q1).
  BEGIN
    v_res := public.crm_4847_answers_save_core(s.crm_record_id, v_pipe, v_keep, 'form', NULL, 'flows@usemingla.com', left('flow-' || f.key, 40));
  EXCEPTION WHEN others THEN
    RAISE WARNING '[flows_grade_response] answers not saved sub=% sqlstate=%', s.id, SQLSTATE;
    RETURN v_grade;
  END;
  -- Q2: the card's FIRST grade, C, from a flow parks it by the question set's C rule, never at Demo booked or later.
  SELECT * INTO y FROM public.crm_record_pipelines p WHERE p.record_id = s.crm_record_id AND p.pipeline = v_pipe;
  IF x.grade IS NULL AND y.grade = 'C' AND y.parked_until IS NULL AND y.stage NOT IN ('lost', 'passed')
     AND COALESCE((public.crm_stage_def(v_pipe, y.stage)->>'pos')::integer, 0)
         < COALESCE((public.crm_stage_def(v_pipe, CASE v_pipe WHEN 'hosts' THEN 'meeting' ELSE 'booked' END)->>'pos')::integer, 2147483647) THEN
    SELECT rv.grade_actions->'C'->'park' INTO v_park FROM public.grading_rubric_versions rv WHERE rv.id = y.rubric_version_id;
    IF jsonb_typeof(v_park) IS DISTINCT FROM 'object' THEN v_park := public.grading_4847_default_actions(v_pipe)->'C'->'park'; END IF;
    IF jsonb_typeof(v_park) = 'object' THEN
      -- [TRANSITIONAL] "or their next paid date if sooner" (until_next_paid) waits on the paid-date source, as in
      -- crm_4847_regrade's Grade C park. Exit: the source is named and crm_4847_park_core reads it.
      PERFORM public.crm_4847_park_core(s.crm_record_id, v_pipe, public.ops_today(NULL) + COALESCE((v_park->>'days')::integer, 90),
        left(format('Grade C from the flow ''%s''', f.name), 300), 'flows@usemingla.com', left('flow-' || f.key, 40));
    END IF;
  END IF;
  -- Came back as A (gap 9): an older card (the A-lead alert covers its first 2 hours), once per response.
  SELECT p.grade INTO v_new FROM public.crm_record_pipelines p WHERE p.record_id = s.crm_record_id AND p.pipeline = v_pipe;
  IF v_grade = 'A' AND x.joined_at < now() - interval '2 hours' AND c.contact_rule IS NULL AND x.parked_until IS NULL
     AND (public.crm_stage_def(v_pipe, x.stage)->>'pos')::integer
         < (public.crm_stage_def(v_pipe, CASE v_pipe WHEN 'hosts' THEN 'live' ELSE 'booked' END)->>'pos')::integer
     AND x.stage NOT IN ('lost', 'passed') THEN
    PERFORM public.crm_4847_alert_raise(s.crm_record_id, v_pipe, 'a_lead', left(format('Came back as A: call %s', c.name), 200),
              now() + interval '15 minutes', 'a_lead_back:' || s.id::text,
              jsonb_build_object('came_back', true, 'submission_id', s.id, 'form_key', f.key));
    PERFORM public.flows_note(s.crm_record_id, v_pipe, f.key, format('Came back as A through the flow ''%s''. Call them within 15 minutes.', f.name));
  END IF;
  RETURN v_grade;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_grade_response(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_grade_response(uuid, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. The one server step (spec sections 2, 3, 6, 7; gaps 1, 5, 16, 20)
-- ---------------------------------------------------------------------------
-- The grade of a set of answers to a graded step (only the question set's own questions and answers). NULL when
-- nothing was answered: Route then reaches Otherwise.
CREATE FUNCTION public.flows_answers_grade(p_answers jsonb, p_step jsonb) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_ver uuid; v_q jsonb; v_key text; v_keep jsonb := '{}'::jsonb; v_res jsonb;
BEGIN
  IF jsonb_typeof(p_answers) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
  SELECT rv.id INTO v_ver FROM public.grading_rubric_versions rv
   WHERE rv.rubric_id::text = p_step->>'question_set_id' AND rv.version::text = p_step->>'question_set_version';
  IF v_ver IS NULL THEN RETURN NULL; END IF;
  FOR v_q IN SELECT q FROM jsonb_array_elements(public.grading_4847_version_json(v_ver)->'questions') q LOOP
    v_key := v_q->>'key';
    IF jsonb_typeof(p_answers->v_key) = 'string'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_q->'answers') a WHERE a->>'key' = p_answers->>v_key) THEN
      v_keep := v_keep || jsonb_build_object(v_key, p_answers->>v_key);
    END IF;
  END LOOP;
  IF v_keep = '{}'::jsonb THEN RETURN NULL; END IF;
  v_res := public.grading_score(v_keep, v_ver);
  RETURN CASE WHEN COALESCE((v_res->>'answered')::integer, 0) > 0 THEN v_res->>'grade' END;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_answers_grade(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_answers_grade(jsonb, jsonb) TO service_role;

-- p: {form_id, response_key, step_id, answers, contact {name, email, phone_e164, phone_country}, consent,
--     consent_text, entry_point, entry_point_id, page_path, utm {source, medium, campaign, content, term, id},
--     click_source, click_id, ad_set, referrer_host, ads_allowed, token, is_test, time_zone, time_zone_source,
--     booking_key, path (the steps before About you), prior_answers (answers before About you), action ('handoff')}.
-- Returns {response_id, next_step {id, type}, ending, handoff_token, lead_send, lead_label, form_key, run_id}.
-- Never a grade, a score or a question set result (I-4847-FLOW-NO-SCORE-TO-VISITOR).
CREATE FUNCTION public.flows_step(p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  c_entry constant text[] := ARRAY['own_page','website_block','popup','outreach_link','ad','qr','tool_report','host_app','call','agent'];
  v_key uuid; v_form uuid; f public.forms; v_ver public.form_versions; s public.form_submissions; v_steps jsonb; v_step jsonb;
  v_had boolean := false; v_new boolean := false; v_email text; v_name text; v_phone text; v_pc text; v_entry text;
  v_ans jsonb; v_path jsonb := '[]'::jsonb; v_next text; v_nstep jsonb; v_pick jsonb; v_ctx jsonb; v_grade text;
  v_card jsonb; v_token_card uuid; v_test boolean; v_lead_send boolean := false; v_ending text; v_handoff text;
  v_run uuid; v_hops integer := 0; v_consent boolean; v_a jsonb; v_pipe text; v_detail jsonb; v_rule text;
  v_owner text; v_tc public.crm_records; v_stage text; v_x text; v_prior jsonb;
BEGIN
  BEGIN
    v_key := (p->>'response_key')::uuid;
    v_form := (p->>'form_id')::uuid;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'validation' USING ERRCODE = '22023';
  END;
  IF v_key IS NULL OR v_form IS NULL OR COALESCE(p->>'step_id', '') !~ '^[a-z][a-z0-9_]{0,39}$' THEN
    RAISE EXCEPTION 'validation' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO f FROM public.forms WHERE id = v_form;
  IF NOT FOUND OR f.kind <> 'flow' OR f.status NOT IN ('live', 'paused') THEN RAISE EXCEPTION 'flow_closed' USING ERRCODE = '22023'; END IF;
  IF f.status = 'paused' THEN RAISE EXCEPTION 'flow_paused' USING ERRCODE = '22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('flows_step:' || v_key::text, 0));

  -- The response: this key, or a key that joined an earlier response of the same person (24 hours).
  SELECT * INTO s FROM public.form_submissions x WHERE x.idempotency_key = v_key;
  IF NOT FOUND THEN
    SELECT x.* INTO s FROM public.form_submission_keys k JOIN public.form_submissions x ON x.id = k.submission_id
     WHERE k.idempotency_key = v_key;
  END IF;
  v_had := s.id IS NOT NULL;
  IF v_had AND s.form_id <> f.id THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023'; END IF;
  -- A response finishes on the version it started (spec section 7).
  SELECT * INTO v_ver FROM public.form_versions v WHERE v.id = CASE WHEN v_had THEN s.form_version_id ELSE f.live_version_id END;
  v_steps := v_ver.definition->'steps';
  SELECT st INTO v_step FROM jsonb_array_elements(v_steps) st WHERE st->>'id' = p->>'step_id';
  IF v_step IS NULL THEN RAISE EXCEPTION 'flow_changed' USING ERRCODE = '22023'; END IF;
  IF v_step->>'type' = 'route' THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023'; END IF;   -- Route runs here, never in the browser
  v_ans := CASE WHEN jsonb_typeof(p->'answers') = 'object' THEN p->'answers' ELSE '{}'::jsonb END;
  v_prior := CASE WHEN jsonb_typeof(p->'prior_answers') = 'object' THEN p->'prior_answers' ELSE '{}'::jsonb END;
  IF octet_length(v_ans::text) + octet_length(v_prior::text) > 16384 THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023'; END IF;
  v_entry := CASE WHEN p->>'entry_point' = ANY (c_entry) THEN p->>'entry_point' END;
  v_test := COALESCE(p->'is_test' = 'true'::jsonb, false);

  -- A known entry point: the card's own outreach link (unguessable, unexpired, not revoked, this flow).
  IF COALESCE(p->>'token', '') ~ '^[A-Za-z0-9_-]{43}$' THEN
    SELECT t.crm_record_id INTO v_token_card FROM public.flow_link_tokens t
     WHERE t.token_sha256 = encode(sha256(convert_to(p->>'token', 'UTF8')), 'hex')
       AND t.revoked_at IS NULL AND t.expires_at > now() AND t.form_id = f.id AND t.kind = 'outreach';
    IF v_token_card IS NOT NULL THEN
      SELECT * INTO v_tc FROM public.crm_records r WHERE r.id = v_token_card AND r.deleted_at IS NULL;
    END IF;
  END IF;

  -- The steps before this one (an anonymous visitor's path is kept by the browser until About you).
  IF v_had AND jsonb_typeof(s.path) = 'array' THEN
    v_path := s.path;
  ELSIF jsonb_typeof(p->'path') = 'array' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY o), '[]'::jsonb) INTO v_path
      FROM jsonb_array_elements_text(p->'path') WITH ORDINALITY AS t(e, o)
     WHERE o <= 39 AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_steps) st WHERE st->>'id' = e);
  END IF;
  IF v_path->>-1 IS DISTINCT FROM v_step->>'id' THEN v_path := v_path || to_jsonb(v_step->>'id'); END IF;

  v_detail := jsonb_strip_nulls(jsonb_build_object(
    'entry_point', v_entry, 'entry_point_id', CASE WHEN COALESCE(p->>'entry_point_id', '') ~ '^[a-z][a-z0-9_]{0,39}$' THEN p->>'entry_point_id' END,
    'utm', CASE WHEN jsonb_typeof(p->'utm') = 'object' THEN (SELECT jsonb_object_agg(k, left(v, 150)) FROM jsonb_each_text(p->'utm') e(k, v)
                                                             WHERE k IN ('source','medium','campaign','content','term','id')) END,
    'ad_set', left(p->>'ad_set', 150), 'click_id', left(p->>'click_id', 200),
    'click_source', CASE WHEN p->>'click_source' IN ('meta','google','tiktok','snap','reddit') THEN p->>'click_source' END,
    'flow', f.key, 'flow_id', f.id, 'version', v_ver.version, 'version_id', v_ver.id));

  IF v_step->>'type' = 'details' THEN
    -- About you: the person becomes a lead and a response with contact details (gap 11: an email is required).
    v_email := lower(btrim(COALESCE(p->'contact'->>'email', '')));
    IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR length(v_email) > 254 THEN
      RAISE EXCEPTION 'validation' USING ERRCODE = '22023', DETAIL = 'email';
    END IF;
    v_name := NULLIF(btrim(regexp_replace(COALESCE(p->'contact'->>'name', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), '');
    IF v_name IS NOT NULL AND length(v_name) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023', DETAIL = 'name'; END IF;
    v_phone := NULLIF(btrim(COALESCE(p->'contact'->>'phone_e164', '')), '');
    IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023', DETAIL = 'phone'; END IF;
    v_pc := CASE WHEN COALESCE(p->'contact'->>'phone_country', '') ~ '^[A-Z]{2}$' THEN p->'contact'->>'phone_country' END;
    IF f.audience NOT IN ('host','creator','local') THEN RAISE EXCEPTION 'details_needs_audience' USING ERRCODE = '22023'; END IF;
    v_test := v_test OR COALESCE(public.inbound_lead_is_test(v_email, v_name), false);
    v_consent := COALESCE(p->'consent' = 'true'::jsonb, false);
    IF NOT v_had AND NOT v_test THEN
      -- The same person and flow within 24 hours continues that response (spec section 7).
      SELECT * INTO s FROM public.form_submissions x
       WHERE x.form_id = f.id AND x.email = v_email AND x.created_at > now() - interval '24 hours' AND NOT x.is_test
       ORDER BY x.created_at DESC LIMIT 1;
      IF FOUND THEN
        INSERT INTO public.form_submission_keys (idempotency_key, submission_id) VALUES (v_key, s.id) ON CONFLICT (idempotency_key) DO NOTHING;
        v_had := true;
      END IF;
    END IF;
    IF NOT v_had THEN
      INSERT INTO public.form_submissions (
        form_id, form_version_id, lead_label, idempotency_key, email, name, phone_e164, phone_country, answers, time_zone,
        page_path, placement, utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id, click_source, referrer_host,
        ads_allowed, marketing_consent, consent_text, consent_at, is_test, entry_point, path, step_reached, source_detail)
      VALUES (
        f.id, v_ver.id, f.audience, v_key, v_email, v_name, v_phone, v_pc,
        CASE WHEN v_prior = '{}'::jsonb THEN '{}'::jsonb ELSE jsonb_build_object('before', v_prior) END || jsonb_build_object(v_step->>'id', v_ans),
        left(p->>'time_zone', 64),
        CASE WHEN COALESCE(p->>'page_path', '') ~ '^/' THEN left(p->>'page_path', 300) ELSE '/' END,
        CASE v_entry WHEN 'website_block' THEN 'inline' WHEN 'popup' THEN 'popup' ELSE 'form_page' END,
        left(p->'utm'->>'source', 100), left(p->'utm'->>'medium', 100), left(p->'utm'->>'campaign', 150),
        left(p->'utm'->>'content', 150), left(p->'utm'->>'term', 150), left(p->'utm'->>'id', 100),
        v_detail->>'click_source', left(p->>'referrer_host', 253), COALESCE(p->'ads_allowed' = 'true'::jsonb, false),
        v_consent, CASE WHEN v_consent THEN left(COALESCE(NULLIF(p->>'consent_text', ''), 'Yes'), 300) END, CASE WHEN v_consent THEN now() END,
        v_test, v_entry, v_path, v_step->>'id', v_detail)
      RETURNING * INTO s;
      v_new := true;
    ELSE
      UPDATE public.form_submissions x SET
        name = COALESCE(v_name, x.name), phone_e164 = COALESCE(v_phone, x.phone_e164), phone_country = COALESCE(v_pc, x.phone_country),
        answers = x.answers || jsonb_build_object(v_step->>'id', v_ans),
        marketing_consent = x.marketing_consent OR v_consent,
        consent_text = CASE WHEN x.marketing_consent THEN x.consent_text WHEN v_consent THEN left(COALESCE(NULLIF(p->>'consent_text', ''), 'Yes'), 300) ELSE x.consent_text END,
        consent_at = CASE WHEN x.marketing_consent THEN x.consent_at WHEN v_consent THEN now() ELSE x.consent_at END,
        resubmit_count = x.resubmit_count + CASE WHEN x.idempotency_key = v_key THEN 0 ELSE 1 END,
        last_resubmitted_at = CASE WHEN x.idempotency_key = v_key THEN x.last_resubmitted_at ELSE now() END,
        updated_at = now()
       WHERE x.id = s.id RETURNING * INTO s;
    END IF;
    -- One Lead per response, keyed on the response (gap 16): only while it has none.
    v_lead_send := NOT s.is_test AND s.lead_event_id IS NULL;
    -- The card (gaps 2, 3, 10, 15). A failure never loses the response: it shows as not routed.
    IF NOT s.is_test THEN
      BEGIN
        v_card := public.flows_card_for_response(s.id, v_token_card);
      EXCEPTION WHEN others THEN
        RAISE WARNING '[flows_step] card not made sub=% sqlstate=%', s.id, SQLSTATE;
        UPDATE public.form_submissions SET routing_status = 'failed', updated_at = now() WHERE id = s.id;
      END;
      SELECT * INTO s FROM public.form_submissions WHERE id = s.id;
    END IF;
    -- The flow's own automation, once per response; never for Do not contact or Warm intro only (gap 19).
    SELECT r.contact_rule INTO v_rule FROM public.crm_records r WHERE r.id = s.crm_record_id;
    IF v_new AND NOT s.is_test AND v_rule IS NULL AND to_regprocedure('public.forms_start_run(uuid,text,text)') IS NOT NULL THEN
      BEGIN
        v_run := public.forms_start_run(s.id, p->>'time_zone', COALESCE(NULLIF(p->>'time_zone_source', ''), 'fallback_utc'));
      EXCEPTION WHEN others THEN
        RAISE WARNING '[flows_step] run not started sub=% sqlstate=%', s.id, SQLSTATE;
      END;
    END IF;
  ELSE
    -- A known door makes the response from its card (Question set only behind an outreach link).
    IF NOT v_had AND v_tc.id IS NOT NULL AND f.audience IN ('host','creator','local') THEN
      v_email := (SELECT i.value_key FROM public.crm_record_identifiers i WHERE i.record_id = v_tc.id AND i.kind = 'email'
                   ORDER BY i.created_at, i.id LIMIT 1);
      IF v_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
        INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path,
                                             placement, ads_allowed, is_test, entry_point, path, step_reached, source_detail)
        VALUES (f.id, v_ver.id, f.audience, v_key, v_email,
                CASE WHEN length(btrim(COALESCE(public.crm_4847_person_name(v_tc.contact), v_tc.name))) BETWEEN 2 AND 80
                     THEN btrim(COALESCE(public.crm_4847_person_name(v_tc.contact), v_tc.name)) END,
                jsonb_build_object(v_step->>'id', v_ans),
                CASE WHEN COALESCE(p->>'page_path', '') ~ '^/' THEN left(p->>'page_path', 300) ELSE '/' END,
                'form_page', COALESCE(p->'ads_allowed' = 'true'::jsonb, false), v_test, COALESCE(v_entry, 'outreach_link'),
                v_path, v_step->>'id', v_detail)
        RETURNING * INTO s;
        v_had := true; v_new := true;
        IF NOT s.is_test THEN
          BEGIN
            v_card := public.flows_card_for_response(s.id, v_tc.id);
          EXCEPTION WHEN others THEN
            RAISE WARNING '[flows_step] card not linked sub=% sqlstate=%', s.id, SQLSTATE;
          END;
        END IF;
      END IF;
    ELSIF v_had THEN
      UPDATE public.form_submissions x SET answers = x.answers || jsonb_build_object(v_step->>'id', v_ans), updated_at = now()
       WHERE x.id = s.id RETURNING * INTO s;
    END IF;
  END IF;

  -- Graded questions: the response's own grade (Route reads it; the visitor never sees it).
  IF v_step->>'type' = 'questions' AND v_step->>'mode' = 'graded' THEN
    IF s.id IS NOT NULL THEN
      v_grade := public.flows_grade_response(s.id, v_step);
    ELSE
      v_grade := public.flows_answers_grade(v_ans, v_step);
    END IF;
  END IF;
  IF v_step->>'type' = 'booking' AND s.id IS NOT NULL AND length(COALESCE(p->>'booking_key', '')) BETWEEN 3 AND 120 THEN
    UPDATE public.form_submissions x SET booking_key = COALESCE(x.booking_key, p->>'booking_key'), updated_at = now() WHERE x.id = s.id;
  END IF;

  -- What comes next: Route on the server, first match wins, Otherwise last.
  IF s.id IS NOT NULL THEN
    SELECT * INTO s FROM public.form_submissions WHERE id = s.id;
    v_ctx := public.flows_route_context(s.id, jsonb_build_object('entry_point', v_entry, 'answers', v_prior));
  ELSE
    v_ctx := jsonb_build_object('grade', v_grade, 'answers', v_prior || v_ans,
      'icp', COALESCE((v_prior || v_ans)->>'icp', (v_prior || v_ans)->>'host_type'),
      'entry_point', v_entry, 'entry_point_id', v_detail->>'entry_point_id', 'source', public.flows_entry_source(v_entry),
      'country', COALESCE((v_prior || v_ans)->>'country', p->'contact'->>'phone_country'), 'city', (v_prior || v_ans)->>'city',
      'card_stage', (SELECT x.stage FROM public.crm_record_pipelines x WHERE x.record_id = v_tc.id
                      AND x.pipeline = CASE f.audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END),
      'contact_rule', v_tc.contact_rule);
  END IF;
  v_pipe := CASE f.audience WHEN 'creator' THEN 'creators' WHEN 'host' THEN 'hosts' END;
  SELECT r.contact_rule INTO v_rule FROM public.crm_records r WHERE r.id = s.crm_record_id;
  v_next := CASE WHEN v_step->>'type' = 'page' AND p->>'action' = 'next'
                 THEN (SELECT b->'to'->>'next' FROM jsonb_array_elements(COALESCE(v_step->'blocks', '[]'::jsonb)) b
                        WHERE b->>'type' = 'button' AND b->'to'->>'next' IS NOT NULL LIMIT 1)
                 ELSE NULLIF(v_step->>'next', '') END;
  IF v_step->>'type' = 'page' AND p->>'action' = 'next' AND v_next IS NULL THEN v_next := NULLIF(v_step->>'next', ''); END IF;
  LOOP
    EXIT WHEN v_next IS NULL;
    SELECT st INTO v_nstep FROM jsonb_array_elements(v_steps) st WHERE st->>'id' = v_next;
    IF v_nstep IS NULL THEN RAISE EXCEPTION 'flow_changed' USING ERRCODE = '22023'; END IF;
    EXIT WHEN v_nstep->>'type' <> 'route';
    v_hops := v_hops + 1;
    IF v_hops > 40 THEN RAISE EXCEPTION 'flow_changed' USING ERRCODE = '22023'; END IF;
    v_path := v_path || to_jsonb(v_next);
    v_pick := public.flows_route_pick(v_nstep, v_ctx);
    IF v_pick IS NULL THEN RAISE EXCEPTION 'flow_changed' USING ERRCODE = '22023'; END IF;
    -- Flow-only actions (gap 8). Never for a test, and never with Do not contact or Warm intro only (gap 19).
    IF s.crm_record_id IS NOT NULL AND NOT s.is_test AND v_rule IS NULL AND v_pipe IS NOT NULL THEN
      FOR v_a IN SELECT value FROM jsonb_array_elements(v_pick->'actions') LOOP
        BEGIN
          IF v_a->>'kind' = 'assign_if_no_owner' AND NOT EXISTS (
               SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = s.crm_record_id AND COALESCE(o.pipeline, v_pipe) = v_pipe) THEN
            v_owner := CASE WHEN v_a->>'to' = 'person' THEN lower(btrim(v_a->>'email'))
                            ELSE public.crm_rotation_next(CASE WHEN v_ctx->>'country' IN ('NG','US') THEN v_ctx->>'country' END, false) END;
            IF v_owner IS NOT NULL AND EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_owner) THEN
              INSERT INTO public.crm_record_owners (record_id, pipeline, owner_email, added_by, added_at)
              VALUES (s.crm_record_id, v_pipe, v_owner, 'flows@usemingla.com', clock_timestamp());
              PERFORM public.flows_note(s.crm_record_id, v_pipe, f.key, format('Given to %s by the flow ''%s'' (it had no owner).', public.ops_name(v_owner), f.name));
            END IF;
          ELSIF v_a->>'kind' = 'start_automation' AND COALESCE(v_a->>'automation_id', '') ~ '^[0-9a-f-]{36}$' THEN
            PERFORM public.automation_4847_start_card_run((v_a->>'automation_id')::uuid, s.crm_record_id, v_pipe,
                      jsonb_build_object('kind', 'flow_route', 'flow', f.key, 'path', v_pick->>'id', 'submission_id', s.id));
          END IF;
          -- 'ad_event': HostQualifiedLead goes from the grade (M13), once per card; nothing more is sent here.
        EXCEPTION WHEN others THEN
          RAISE WARNING '[flows_step] route action skipped sub=% kind=% sqlstate=%', s.id, v_a->>'kind', SQLSTATE;
        END;
      END LOOP;
    END IF;
    v_next := v_pick->>'next';
  END LOOP;
  v_nstep := NULL;
  IF v_next IS NOT NULL THEN SELECT st INTO v_nstep FROM jsonb_array_elements(v_steps) st WHERE st->>'id' = v_next; END IF;

  -- The ending: this step when the way stops here, or the next step when it is a page or hand-off that stops.
  IF v_next IS NULL AND v_step->>'type' IN ('page', 'booking', 'handoff') THEN
    v_ending := v_step->>'id';
  ELSIF v_nstep->>'type' = 'handoff' AND NULLIF(v_nstep->>'next', '') IS NULL THEN
    v_ending := v_next;
  ELSIF v_nstep->>'type' = 'page' AND NULLIF(v_nstep->>'next', '') IS NULL AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(COALESCE(v_nstep->'blocks', '[]'::jsonb)) b WHERE b->>'type' = 'button' AND b->'to'->>'next' IS NOT NULL) THEN
    v_ending := v_next;
  END IF;
  -- A hand-off carries a hand-off token (gap 5; never the staff set-up request), only for a real response.
  IF s.id IS NOT NULL AND NOT s.is_test AND (v_nstep->>'type' = 'handoff' OR v_step->>'type' = 'handoff' OR p->>'action' = 'handoff') THEN
    v_handoff := public.flow_token_issue_system('handoff', f.id, s.crm_record_id, s.id, NULL)->>'token';
  END IF;
  -- The outreach link's first use (kept on later uses).
  IF COALESCE(p->>'token', '') ~ '^[A-Za-z0-9_-]{43}$' THEN PERFORM public.flow_token_mark_used(p->>'token'); END IF;
  IF v_next IS NOT NULL THEN v_x := v_next; ELSE v_x := v_step->>'id'; END IF;
  IF s.id IS NOT NULL THEN
    IF jsonb_array_length(v_path) > 40 THEN
      v_path := (SELECT jsonb_agg(e ORDER BY o) FROM jsonb_array_elements(v_path) WITH ORDINALITY t(e, o) WHERE o > jsonb_array_length(v_path) - 40);
    END IF;
    UPDATE public.form_submissions x
       SET path = v_path, step_reached = v_x, ending = COALESCE(v_ending, x.ending),
           ended_at = CASE WHEN v_ending IS NOT NULL THEN COALESCE(x.ended_at, now()) ELSE x.ended_at END,
           entry_point = COALESCE(x.entry_point, v_entry), source_detail = COALESCE(x.source_detail, v_detail), updated_at = now()
     WHERE x.id = s.id;
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'response_id', s.id,
    'next_step', CASE WHEN v_next IS NOT NULL THEN jsonb_build_object('id', v_next, 'type', v_nstep->>'type') END,
    'ending', v_ending, 'handoff_token', v_handoff, 'lead_send', v_lead_send, 'lead_label', f.audience,
    'form_key', f.key, 'run_id', v_run, 'new_response', v_new));
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_step(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_step(jsonb) TO service_role;

-- Save as they type (contact first): one session per response key. It holds the contact before About you is
-- finished, so the unfinished sweep can follow up; it never makes a card itself.
CREATE FUNCTION public.flows_session_save(p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_key uuid; v_form uuid; f public.forms; v_id uuid; v_email text; v_name text; v_phone text; v_step text; v_entry text;
BEGIN
  BEGIN
    v_key := (p->>'response_key')::uuid; v_form := (p->>'form_id')::uuid;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023';
  END;
  SELECT * INTO f FROM public.forms WHERE id = v_form;
  IF NOT FOUND OR f.kind <> 'flow' OR f.status <> 'live' THEN RAISE EXCEPTION 'flow_closed' USING ERRCODE = '22023'; END IF;
  v_email := lower(btrim(COALESCE(p->'contact'->>'email', '')));
  IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR length(v_email) > 254 THEN v_email := NULL; END IF;
  v_name := NULLIF(btrim(regexp_replace(COALESCE(p->'contact'->>'name', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), '');
  IF length(v_name) NOT BETWEEN 2 AND 80 THEN v_name := NULL; END IF;
  v_phone := CASE WHEN COALESCE(p->'contact'->>'phone_e164', '') ~ '^\+[1-9][0-9]{6,14}$' THEN p->'contact'->>'phone_e164' END;
  v_step := CASE WHEN COALESCE(p->>'step_id', '') ~ '^[a-z][a-z0-9_]{0,39}$' THEN p->>'step_id' END;
  v_entry := CASE WHEN p->>'entry_point' IN ('own_page','website_block','popup','outreach_link','ad','qr','tool_report','host_app','call','agent')
                  THEN p->>'entry_point' END;
  INSERT INTO public.form_sessions AS x (form_id, form_version_id, session_key, name, email, phone_e164, phone_country, page_path,
                                         is_test, entry_point, step_reached, contact_saved_at, utm_source, utm_medium, utm_campaign)
  VALUES (f.id, f.live_version_id, v_key, v_name, v_email, v_phone,
          CASE WHEN COALESCE(p->'contact'->>'phone_country', '') ~ '^[A-Z]{2}$' THEN p->'contact'->>'phone_country' END,
          CASE WHEN COALESCE(p->>'page_path', '') ~ '^/' THEN left(p->>'page_path', 300) ELSE '/' END,
          COALESCE(p->'is_test' = 'true'::jsonb, false), v_entry, v_step,
          CASE WHEN v_email IS NOT NULL OR v_phone IS NOT NULL THEN now() END,
          left(p->'utm'->>'source', 100), left(p->'utm'->>'medium', 100), left(p->'utm'->>'campaign', 150))
  ON CONFLICT (form_id, session_key) DO UPDATE
     SET name = COALESCE(EXCLUDED.name, x.name), email = COALESCE(EXCLUDED.email, x.email),
         phone_e164 = COALESCE(EXCLUDED.phone_e164, x.phone_e164), phone_country = COALESCE(EXCLUDED.phone_country, x.phone_country),
         step_reached = COALESCE(EXCLUDED.step_reached, x.step_reached), entry_point = COALESCE(x.entry_point, EXCLUDED.entry_point),
         contact_saved_at = COALESCE(x.contact_saved_at, EXCLUDED.contact_saved_at),
         save_count = x.save_count + 1, last_activity_at = now(),
         status = CASE WHEN x.status = 'unfinished' THEN 'open' ELSE x.status END,
         came_back = x.came_back OR x.status = 'unfinished'
     WHERE x.status <> 'finished'
  RETURNING x.id INTO v_id;
  RETURN jsonb_build_object('saved', v_id IS NOT NULL);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_session_save(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_session_save(jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 7. Bookings link the card on the server (gap 6)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_booking_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE s public.form_submissions; f public.forms; c public.crm_records; x public.crm_record_pipelines; v_pipe text;
BEGIN
  IF NEW.form_submission_id IS NULL THEN RETURN NULL; END IF;
  BEGIN
    SELECT * INTO s FROM public.form_submissions WHERE id = NEW.form_submission_id;
    SELECT * INTO f FROM public.forms WHERE id = s.form_id;
    IF f.kind IS DISTINCT FROM 'flow' OR s.is_test THEN RETURN NULL; END IF;
    UPDATE public.form_submissions SET booking_key = COALESCE(booking_key, left(NEW.booking_key, 120)), updated_at = now() WHERE id = s.id;
    IF s.crm_record_id IS NULL THEN RETURN NULL; END IF;   -- no card: it stays in Demos to link
    SELECT * INTO c FROM public.crm_records r WHERE r.id = s.crm_record_id AND r.deleted_at IS NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    -- The booker's social (a handle or a URL, checked by growth-tools-book) is kept on the card as an identifier;
    -- it never goes into the invite.
    IF COALESCE(NEW.social_url, '') ~ '^https://[^[:space:]]+$' AND NEW.social_url !~ '^https://www\.google\.com/search' THEN
      BEGIN
        INSERT INTO public.crm_record_identifiers (record_id, kind, platform, value, value_key, created_by)
        VALUES (c.id, CASE WHEN NEW.social_platform = 'website' THEN 'website' ELSE 'handle' END,
                CASE WHEN NEW.social_platform = 'website' THEN NULL ELSE NEW.social_platform END, NEW.social_url,
                public.crm_ident_key(CASE WHEN NEW.social_platform = 'website' THEN 'website' ELSE 'handle' END, NEW.social_url),
                'flows@usemingla.com')
        ON CONFLICT (record_id, kind, value_key) DO NOTHING;
      EXCEPTION WHEN others THEN
        RAISE WARNING '[flows_booking_link] social not kept booking=% sqlstate=%', NEW.id, SQLSTATE;
      END;
    END IF;
    v_pipe := CASE f.audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END;
    SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = c.id AND p.pipeline = 'hosts';
    IF NEW.audience IS DISTINCT FROM 'host' OR x.record_id IS NULL THEN
      PERFORM public.flows_note(c.id, v_pipe, f.key, format('Booked a call through the flow ''%s'' for %s UTC.', f.name,
                                to_char(NEW.call_at AT TIME ZONE 'UTC', 'Dy DD Mon HH24:MI')));
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM public.crm_record_demos d WHERE d.booking_id = NEW.id) THEN RETURN NULL; END IF;
    -- M43 moves a card before Demo booked on this proof (the stage it left is kept for undo); M28 raises
    -- Confirm new demo. At Demo held or later the engine shows Call booked; the stage never moves back.
    INSERT INTO public.crm_record_demos (booking_id, record_id, link_source, linked_by, linked_via)
    VALUES (NEW.id, c.id, 'flow', NULL, 'flow') ON CONFLICT (booking_id) DO NOTHING;
    PERFORM public.flows_note(c.id, 'hosts', f.key,
      CASE WHEN (public.crm_stage_def('hosts', x.stage)->>'pos')::integer >= (public.crm_stage_def('hosts', 'demo_held')->>'pos')::integer
           THEN format('Booked a call through the flow ''%s'' for %s UTC (already %s: a call, not a new demo).', f.name,
                       to_char(NEW.call_at AT TIME ZONE 'UTC', 'Dy DD Mon HH24:MI'), public.crm_stage_def('hosts', x.stage)->>'label')
           ELSE format('Booked a demo through the flow ''%s'' for %s UTC.', f.name, to_char(NEW.call_at AT TIME ZONE 'UTC', 'Dy DD Mon HH24:MI')) END);
  EXCEPTION WHEN others THEN
    RAISE WARNING '[flows_booking_link] not linked booking=% sqlstate=%', NEW.id, SQLSTATE;   -- never fails the booking
  END;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_booking_link() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER flows_booking_link AFTER INSERT OR UPDATE OF form_submission_id ON public.book_call_leads
  FOR EACH ROW EXECUTE FUNCTION public.flows_booking_link();

-- Linking a booking or a past call is never a new call try and never auto-parks (build-plan correction 2).
DROP TRIGGER crm_4847_apply_call_outcome ON public.crm_activity;
CREATE TRIGGER crm_4847_apply_call_outcome AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.call_outcome IS NOT NULL AND NOT (NEW.call_outcome = 'no_answer' AND NEW.call_id IS NOT NULL
                     AND public.flows_call_is_history(NEW.call_id, NEW.created_at)))
  EXECUTE FUNCTION public.crm_4847_apply_call_outcome();
DROP TRIGGER crm_4847_apply_call_outcome_later ON public.crm_activity;
CREATE TRIGGER crm_4847_apply_call_outcome_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (OLD.call_outcome IS NULL AND NEW.call_outcome IS NOT NULL AND NOT (NEW.call_outcome = 'no_answer'
                     AND NEW.call_id IS NOT NULL AND public.flows_call_is_history(NEW.call_id, NEW.created_at)))
  EXECUTE FUNCTION public.crm_4847_apply_call_outcome();
DROP TRIGGER crm_4847_a0_round_email ON public.crm_activity;
CREATE TRIGGER crm_4847_a0_round_email AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'touch' AND NEW.call_outcome = 'no_answer' AND NOT (NEW.call_id IS NOT NULL
                     AND public.flows_call_is_history(NEW.call_id, NEW.created_at)))
  EXECUTE FUNCTION public.crm_round_email_on_call();
DROP TRIGGER crm_4847_a0_round_email_later ON public.crm_activity;
CREATE TRIGGER crm_4847_a0_round_email_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (OLD.call_outcome IS NULL AND NEW.call_outcome = 'no_answer' AND NEW.kind = 'touch' AND NOT (NEW.call_id IS NOT NULL
                     AND public.flows_call_is_history(NEW.call_id, NEW.created_at)))
  EXECUTE FUNCTION public.crm_round_email_on_call();
DROP TRIGGER automation_4847_event_from_activity ON public.crm_activity;
CREATE TRIGGER automation_4847_event_from_activity AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'stage_move' OR (NEW.kind = 'touch' AND NEW.call_outcome IS NOT NULL AND NOT (NEW.call_outcome = 'no_answer'
                     AND NEW.call_id IS NOT NULL AND public.flows_call_is_history(NEW.call_id, NEW.created_at))))
  EXECUTE FUNCTION public.automation_4847_event_from_activity();
DROP TRIGGER automation_4847_event_from_activity_later ON public.crm_activity;
CREATE TRIGGER automation_4847_event_from_activity_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (OLD.call_outcome IS NULL AND NEW.call_outcome IS NOT NULL AND NOT (NEW.call_outcome = 'no_answer'
                     AND NEW.call_id IS NOT NULL AND public.flows_call_is_history(NEW.call_id, NEW.created_at)))
  EXECUTE FUNCTION public.automation_4847_event_from_activity();

-- ---------------------------------------------------------------------------
-- 8. Unfinished and anonymous runs (gap 14)
-- ---------------------------------------------------------------------------
-- The step's number in its version (1 = the first step), for the follow-up title.
CREATE FUNCTION public.flows_step_number(p_version uuid, p_step text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT o::integer FROM public.form_versions v, jsonb_array_elements(v.definition->'steps') WITH ORDINALITY t(st, o)
   WHERE v.id = p_version AND t.st->>'id' = p_step LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.flows_step_number(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_step_number(uuid, text) TO service_role;

-- A flow response that stopped after About you (card made or matched) gets one follow up after 30 minutes idle.
CREATE FUNCTION public.flows_unfinished_sweep() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE s public.form_submissions; f public.forms; c public.crm_records; v_pipe text; v_n integer := 0;
BEGIN
  FOR s IN SELECT x.* FROM public.form_submissions x JOIN public.forms fo ON fo.id = x.form_id AND fo.kind = 'flow'
            WHERE x.ending IS NULL AND x.crm_record_id IS NOT NULL AND x.followed_up_at IS NULL AND NOT x.is_test
              AND x.updated_at < now() - interval '30 minutes' AND x.updated_at > now() - interval '7 days'
            ORDER BY x.updated_at LIMIT 200 FOR UPDATE OF x SKIP LOCKED LOOP
    BEGIN
      SELECT * INTO f FROM public.forms WHERE id = s.form_id;
      SELECT * INTO c FROM public.crm_records r WHERE r.id = s.crm_record_id AND r.deleted_at IS NULL;
      v_pipe := CASE f.audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END;
      IF c.id IS NOT NULL THEN
        PERFORM public.flows_note(c.id, v_pipe, f.key, format('Stopped the flow ''%s'' at step %s.', f.name, COALESCE(public.flows_step_number(s.form_version_id, s.step_reached), 1)));  -- retest P3: the step number, never its id
        IF c.contact_rule IS NULL THEN
          PERFORM public.crm_4847_alert_raise(c.id, v_pipe, 'follow_up',
                    left(format('Follow up: stopped at step %s of %s', COALESCE(public.flows_step_number(s.form_version_id, s.step_reached), 1), f.name), 200),
                    now() + interval '2 hours', 'follow_up:flow_stopped:' || s.id::text,
                    jsonb_build_object('form_key', f.key, 'submission_id', s.id, 'step', s.step_reached,
                                       'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END));
        END IF;
      END IF;
      UPDATE public.form_submissions SET followed_up_at = now() WHERE id = s.id;
      v_n := v_n + 1;
    EXCEPTION WHEN others THEN
      RAISE WARNING '[flows_unfinished_sweep] skipped sub=% sqlstate=%', s.id, SQLSTATE;
    END;
  END LOOP;
  RETURN v_n;
END;
$fn$;

-- A flow run with no name, email or phone is anonymous: Results only, deleted after 30 days (F3).
CREATE FUNCTION public.flows_anonymous_purge() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_n integer;
BEGIN
  DELETE FROM public.form_sessions x USING public.forms f
   WHERE f.id = x.form_id AND f.kind = 'flow' AND x.submission_id IS NULL AND x.crm_record_id IS NULL AND x.work_card_id IS NULL
     AND x.name IS NULL AND x.email IS NULL AND x.phone_e164 IS NULL AND x.created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_unfinished_sweep(), public.flows_anonymous_purge() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_unfinished_sweep(), public.flows_anonymous_purge() TO service_role;

-- ---------------------------------------------------------------------------
-- 9. Ads: a grade made before the response's Lead stored its ad context still feeds HostQualifiedLead (M13)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_qualified_lead_queue(p_submission uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE s public.form_submissions; x public.crm_record_pipelines; v_subject jsonb; v_n integer := 0;
BEGIN
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission;
  IF NOT FOUND OR s.crm_record_id IS NULL OR s.is_test THEN RETURN 0; END IF;
  FOR x IN SELECT * FROM public.crm_record_pipelines p WHERE p.record_id = s.crm_record_id AND p.grade IN ('A','B') LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.crm_qualified_leads q WHERE q.record_id = x.record_id AND q.pipeline = x.pipeline);
    v_subject := public.crm_4847_ad_subject(x.record_id);
    CONTINUE WHEN v_subject IS NULL;
    INSERT INTO public.crm_qualified_leads (record_id, pipeline, event_id, grade, label, subject_id, gclid)
    VALUES (x.record_id, x.pipeline, 'qualified:' || x.record_id::text || ':' || x.pipeline, x.grade,
            CASE x.pipeline WHEN 'creators' THEN 'creator' WHEN 'locals' THEN 'local' ELSE 'host' END,
            v_subject->>'subject_id', v_subject->>'gclid')
    ON CONFLICT (record_id, pipeline) DO NOTHING;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_qualified_lead_queue(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_qualified_lead_queue(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 10. The jobs (SQL only; no secret, no network)
-- ---------------------------------------------------------------------------
DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN RETURN; END IF;
  -- Jobs are scheduled only from the database pg_cron reads (a copied test database skips them).
  IF current_database() <> COALESCE(current_setting('cron.database_name', true), 'postgres') THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4847_flows_unfinished') THEN PERFORM cron.unschedule('issue_4847_flows_unfinished'); END IF;
  PERFORM cron.schedule('issue_4847_flows_unfinished', '*/10 * * * *', 'SELECT public.flows_unfinished_sweep()');
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4847_flows_anonymous_purge') THEN PERFORM cron.unschedule('issue_4847_flows_anonymous_purge'); END IF;
  PERFORM cron.schedule('issue_4847_flows_anonymous_purge', '23 3 * * *', 'SELECT public.flows_anonymous_purge()');
END
$cron$;

-- ---------------------------------------------------------------------------
-- 11. Existing functions extended in place (each copied from its latest file, the change marked #4847 M52)
-- ---------------------------------------------------------------------------
-- Copied from 20290115084847_issue_4847_m29_person_cards.sql (its latest file); #4847 M52 (final gate 3 P2-F4-4): the
-- flows actor may ask for a twin (name_twin true): the person's real name stays the title, the hidden mark joins the
-- live-name key, and the name checks are skipped for that one card. Everything else is the M29 function unchanged.
CREATE OR REPLACE FUNCTION public.crm_record_create_core(p_pipeline text, p_fields jsonb, p_actor text, p_via text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_clean    jsonb;
  v_owners   text[];
  v_key      text;
  v_existing public.crm_records;
  v_rec      public.crm_records;
  v_first    text;
  v_moved    text;
  v_now      timestamptz := clock_timestamp();
  v_idents   jsonb;
  v_hits     jsonb;
  v_id       jsonb;
  v_bname    text;      -- #4847 M29
  v_pknown   boolean;   -- #4847 M29
  v_eff      record;    -- #4847 M29
  v_bkey     text;      -- #4847 M29
  v_twin     uuid;      -- #4847 M52 (final gate 3 P2-F4-4)
BEGIN
  -- #4847 M29: a host card is a person. business_name (the business when no brand or place is linked) and
  -- person_known (false: a "contact not known yet" card, titled by its business) are read here, not by
  -- crm_validate_fields.
  IF jsonb_typeof(p_fields) = 'object' AND (p_fields ? 'business_name' OR p_fields ? 'person_known') THEN
    IF p_pipeline <> 'hosts' THEN
      RAISE EXCEPTION 'field_not_for_pipeline: "business_name" and "person_known" only apply to Hosts. Leave them out for a creator.'
        USING ERRCODE = '22023';
    END IF;
    v_bname := public.crm_4847_clean_business(p_fields->'business_name');
    IF p_fields ? 'person_known' THEN
      IF jsonb_typeof(p_fields->'person_known') <> 'boolean' THEN
        RAISE EXCEPTION 'invalid_value: "person_known" takes true or false.' USING ERRCODE = '22023';
      END IF;
      v_pknown := (p_fields->>'person_known')::boolean;
    END IF;
    p_fields := p_fields - 'business_name' - 'person_known';
  END IF;
  -- #4847 M52 (final gate 3 P2-F4-4): a flow (or the unfinished-form sweep) that found a person's name (and business)
  -- on another live card asks for a twin: the card keeps the real name as its title and a hidden mark joins the
  -- live-name key. These system callers only: the flows actor on a flow- channel; the sweep's system actor on the
  -- system channel; (final gate 4 P3-F5-7) the tools actor on a tool- channel (tool_report_card) and the leads-into-cards
  -- data move on its own lead-match channel (crm_4847_match_leads). No signed-in caller reaches any of them: a person's
  -- via is NULL and an agent's is claude or codex (crm_ctx). For anyone else the key is left in place and refused as an
  -- unknown field, as before.
  IF jsonb_typeof(p_fields) = 'object' AND p_fields ? 'name_twin'
     AND ((p_actor = 'flows@usemingla.com' AND COALESCE(p_via, '') LIKE 'flow-%')
          OR (p_actor = 'system@usemingla.com' AND p_via = 'system')
          OR (p_actor = 'tools@usemingla.com' AND COALESCE(p_via, '') LIKE 'tool-%')
          OR p_via = 'lead-match') THEN
    IF p_fields->'name_twin' = 'true'::jsonb THEN v_twin := pg_catalog.gen_random_uuid(); END IF;
    p_fields := p_fields - 'name_twin';
  END IF;
  v_clean := public.crm_validate_fields(p_pipeline, p_fields, 'create');
  v_owners := CASE
    WHEN jsonb_typeof(v_clean->'owners') = 'array'
      THEN ARRAY(SELECT jsonb_array_elements_text(v_clean->'owners'))
    ELSE ARRAY[p_actor]
  END;
  -- #4847 M29: the card as it will be stored (a person named in "contact" becomes the title, the typed
  -- name its business), and its key: the person and the business together.
  SELECT * INTO v_eff FROM public.crm_4847_person_effective(p_pipeline, v_clean->>'name', v_clean->>'contact', v_bname, v_pknown,
    v_clean->>'source', (v_clean->>'place_pool_id')::uuid, (v_clean->>'brand_id')::uuid);
  v_key := public.crm_name_key(v_eff.name);
  v_bkey := COALESCE(public.crm_name_key(v_eff.business_name), '');

  IF p_via IS NOT NULL AND v_clean ? 'allow_shared_identifier' THEN
    RAISE EXCEPTION 'field_not_for_agents: Only a person can add a second record that shares a contact detail. Ask your person.'
      USING ERRCODE = '22023';
  END IF;
  v_idents := CASE WHEN jsonb_typeof(v_clean->'identifiers') = 'array' THEN v_clean->'identifiers' ELSE '[]'::jsonb END;
  -- One add at a time per contact detail, so two requests that carry the same
  -- one cannot both find it free.
  FOR v_id IN SELECT e FROM jsonb_array_elements(v_idents) AS e ORDER BY e->>'kind', e->>'value_key' LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'crm_ident:' || p_pipeline || ':' || (v_id->>'kind') || ':'
      || CASE WHEN v_id->>'kind' = 'phone'
              THEN right(public.crm_phone_national(v_id->>'value_key'), 7) ELSE v_id->>'value_key' END, 0));
  END LOOP;

  -- An exact duplicate is an answer, not an error. Nothing is written.
  SELECT * INTO v_existing FROM public.crm_records c
   WHERE c.pipeline = p_pipeline AND c.name_key = v_key AND COALESCE(c.business_key, '') = v_bkey AND c.deleted_at IS NULL
     AND v_twin IS NULL;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'duplicate', 'reason', 'name', 'existing', public.crm_record_lite_json(v_existing));
  END IF;
  -- #4847 M29: a card already titled by this business with nobody named on it yet (or no business of its own) is
  -- the same card, as before M29; a booked demo or a lead then links to it (a linked demo names its person).
  IF v_eff.business_name IS NOT NULL AND p_pipeline = 'hosts' AND v_twin IS NULL THEN
    SELECT * INTO v_existing FROM public.crm_records c
     WHERE c.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.name_key = public.crm_name_key(v_eff.business_name)
       AND (NOT c.person_known OR c.business_key IS NULL)
     ORDER BY c.person_known, c.created_at, c.id
     LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('status', 'duplicate', 'reason', 'name', 'existing', public.crm_record_lite_json(v_existing));
    END IF;
  END IF;

  -- A contact detail another record already holds is a duplicate too. A
  -- person may add anyway; an agent may not.
  IF jsonb_array_length(v_idents) > 0 THEN
    v_hits := public.crm_identifier_matches(p_pipeline, v_idents, NULL);
    IF jsonb_array_length(v_hits) > 0
       AND NOT (p_via IS NULL AND COALESCE(v_clean->'allow_shared_identifier' = 'true'::jsonb, false)) THEN
      RETURN jsonb_build_object('status', 'duplicate', 'reason', 'identifier',
                                'existing', v_hits->0->'record', 'matched_on', v_hits->0->'matched_on',
                                'others', jsonb_array_length(v_hits) - 1);
    END IF;
  END IF;

  v_first := public.crm_pipeline_def(p_pipeline)->'stages'->0->>'id';
  BEGIN
    PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'off', true);  -- #4847 M29: stored as computed above
    INSERT INTO public.crm_records (
      pipeline, name, icp, region_id, stage, contact, channel, source, next_action, due_on,
      brand_id, place_id, followers, agreement, rate,
      contact_rule, contact_rule_reason, contact_rule_by, contact_rule_at,
      created_by, created_at, updated_by, updated_at, business_name, person_known, name_twin)
    VALUES (
      p_pipeline, v_eff.name, v_clean->>'icp', (v_clean->>'region_id')::uuid, v_first,
      v_eff.contact, v_clean->>'channel', v_clean->>'source', v_clean->>'next_action',
      (v_clean->>'due_on')::date, (v_clean->>'brand_id')::uuid, (v_clean->>'place_pool_id')::uuid,
      (v_clean->>'followers')::integer, v_clean->>'agreement', v_clean->>'rate',
      v_clean->>'contact_rule',
      CASE WHEN (v_clean->>'contact_rule') IS NOT NULL THEN v_clean->>'contact_rule_reason' END,
      CASE WHEN (v_clean->>'contact_rule') IS NOT NULL THEN p_actor END,
      CASE WHEN (v_clean->>'contact_rule') IS NOT NULL THEN v_now END,
      p_actor, v_now, p_actor, v_now, v_eff.business_name, v_eff.person_known, v_twin)
    RETURNING * INTO v_rec;
    PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'on', true);
  EXCEPTION WHEN unique_violation THEN
    -- Two people added the same name at the same moment: the second one gets
    -- the same "duplicate" answer.
    SELECT * INTO v_existing FROM public.crm_records c
     WHERE c.pipeline = p_pipeline AND c.name_key = v_key AND COALESCE(c.business_key, '') = v_bkey AND c.deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'try_again: Another change to the same record happened at the same moment, so nothing was saved. Send the same request again.'
        USING ERRCODE = 'PT409';
    END IF;
    RETURN jsonb_build_object('status', 'duplicate', 'reason', 'name', 'existing', public.crm_record_lite_json(v_existing));
  END;

  INSERT INTO public.crm_record_owners (record_id, owner_email, added_by, added_at)
  SELECT v_rec.id, o.e, p_actor, v_now FROM unnest(v_owners) AS o(e);

  INSERT INTO public.crm_record_identifiers (record_id, kind, platform, value, value_key, created_by, created_at)
  SELECT v_rec.id, e->>'kind', e->>'platform', e->>'value', e->>'value_key', p_actor, v_now
  FROM jsonb_array_elements(v_idents) AS e;

  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
  VALUES (v_rec.id, 'created', p_actor, p_via, 'Added to the pipeline.', v_now, v_now);

  IF v_rec.brand_id IS NOT NULL THEN
    v_moved := public.crm_apply_brand_link(v_rec.id);
  END IF;

  PERFORM public.crm_audit(p_actor, 'crm.record_create', 'crm_record', v_rec.id::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', p_pipeline, 'name', v_rec.name,
                                         'owners', to_jsonb(v_owners), 'moved_to', v_moved, 'via', p_via,
                                         'identifiers', NULLIF(jsonb_array_length(v_idents), 0),
                                         'contact_rule', v_clean->>'contact_rule')));

  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = v_rec.id;
  RETURN jsonb_build_object('status', 'created', 'record', public.crm_record_json(v_rec), 'moved_to', v_moved);
END;
$function$
;

REVOKE EXECUTE ON FUNCTION public.crm_record_create_core(text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_record_create_core(text, jsonb, text, text) TO service_role;

-- Copied from 20290115084847_issue_4847_m29_person_cards.sql (its latest file); #4847 M52 (final gate 4 P3-F5-5): the
-- same-name pre-check is the live-name key itself, hidden twin mark included, so a deleted twin is restored (keeping its
-- mark) while its namesake is live. Everything else is the M29 function unchanged.
CREATE OR REPLACE FUNCTION public.crm_record_restore(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v       record;
  v_rec   public.crm_records;
  v_other public.crm_records;
  v_label text;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden: Only an owner or admin can restore a deleted record.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record does not exist.' USING ERRCODE = 'P0002';
  END IF;
  IF v_rec.deleted_at IS NULL THEN
    RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', false);
  END IF;

  v_label := public.crm_pipeline_def(v_rec.pipeline)->>'label';
  SELECT * INTO v_other FROM public.crm_records c
   WHERE c.pipeline = v_rec.pipeline AND c.deleted_at IS NULL AND c.name_key = v_rec.name_key AND COALESCE(c.business_key, '') = COALESCE(v_rec.business_key, '')
     AND COALESCE(c.name_twin::text, '') = COALESCE(v_rec.name_twin::text, '');   -- #4847 M52: the live-name key, twin mark included
  IF FOUND THEN
    RAISE EXCEPTION '%', format('duplicate_name: "%s" is already in %s. Open it instead.', v_other.name, v_label)
      USING ERRCODE = '22023', DETAIL = v_other.id::text;
  END IF;

  BEGIN
    UPDATE public.crm_records
       SET deleted_at = NULL, deleted_by = NULL, updated_by = v.actor_email, updated_at = clock_timestamp()
     WHERE id = v_rec.id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION '%', format('duplicate_name: "%s" is already in %s, or its beta lead was added again. Open the existing record instead.', v_rec.name, v_label)
      USING ERRCODE = '22023';
  END;
  PERFORM public.crm_audit(v.actor_email, 'crm.record_restore', 'crm_record', v_rec.id::text,
    jsonb_strip_nulls(jsonb_build_object('name', v_rec.name, 'pipeline', v_rec.pipeline, 'via', v.via)));

  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id;
  RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', true);
END;
$function$
;

-- Copied from 20290202104847_issue_4847_m51_flows_foundation.sql; #4847 M52: the problems it returns include the audience rules (Q1).
CREATE OR REPLACE FUNCTION public.admin_flow_save_draft(p_form_id uuid, p_expected_rev integer, p_draft jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.flows_actor_email();
  v_reason text := public.crm_4847_reason(p_reason);
  v_f public.forms; v_problems jsonb;
BEGIN
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id FOR UPDATE;
  IF NOT FOUND OR v_f.kind <> 'flow' THEN RAISE EXCEPTION 'flow_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_f.status = 'archived' THEN RAISE EXCEPTION 'flow_archived' USING ERRCODE = '22023'; END IF;
  IF v_f.draft_rev <> p_expected_rev THEN RAISE EXCEPTION 'flow_draft_conflict' USING ERRCODE = 'PT409'; END IF;
  v_problems := public.flows_definition_problems(p_draft, false);
  IF jsonb_array_length(v_problems) > 0 THEN
    RAISE EXCEPTION 'flow_definition_invalid' USING ERRCODE = '22023', DETAIL = v_problems::text;
  END IF;
  UPDATE public.forms SET draft = p_draft, draft_rev = draft_rev + 1, updated_by = auth.uid(), updated_at = now()
   WHERE id = p_form_id;
  PERFORM public.crm_4847_audit(v_actor, 'flow.save_draft', 'flow', p_form_id::text,
    jsonb_build_object('draft_rev', v_f.draft_rev + 1), v_reason);
  RETURN jsonb_build_object('draft_rev', v_f.draft_rev + 1, 'problems', public.flows_definition_problems(p_draft, true, v_f.audience));
END;
$fn$;

-- Copied from 20290114054847_issue_4847_m4_grading.sql; #4847 M52: an automated re-score keeps a grade set by hand (History "re-scored: old -> new"; gap 7), and the Grade C park never happens at Demo booked or later.
CREATE OR REPLACE FUNCTION public.crm_4847_regrade(p_record uuid, p_pipeline text, p_version uuid, p_actor text, p_via text, p_why text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  x public.crm_record_pipelines; rb public.grading_rubrics; v_version uuid; v_res jsonb; v_grade text; v_actions jsonb;
  v_park jsonb; v_body text; v_actor text := COALESCE(p_actor, 'system'); v_via text; v_score integer;
BEGIN
  SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = p_record AND p.pipeline = p_pipeline FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  rb := public.grading_4847_main_rubric(p_record, p_pipeline);
  IF rb.id IS NULL THEN
    RETURN jsonb_build_object('status', CASE WHEN EXISTS (SELECT 1 FROM public.crm_record_icps i WHERE i.record_id = p_record AND i.pipeline = p_pipeline AND i.is_main)
                                             THEN 'no_rubric' ELSE 'needs_icp' END, 'changed', false);
  END IF;
  v_version := COALESCE(p_version,
    (SELECT v.id FROM public.grading_rubric_versions v WHERE v.id = x.rubric_version_id AND v.rubric_id = rb.id AND x.grade IS NOT NULL),
    rb.live_version_id);
  IF v_version IS NULL THEN
    RETURN jsonb_build_object('status', 'no_rubric', 'changed', false);
  END IF;
  v_res := public.grading_score(public.grading_4847_card_answers(p_record, p_pipeline), v_version);
  v_grade := v_res->>'grade';
  v_score := CASE WHEN (v_res->>'answered')::integer > 0 THEN (v_res->>'score')::integer END;
  -- #4847 M52 (Q1): an automated re-score (form, flow, scheduler, connector, transcript, suggestion) keeps a grade set by
  -- hand; only a person (call or panel answers, or the card) changes it. History says what the score says now.
  IF x.grade_source = 'hand' AND COALESCE(current_setting('mingla.keep_hand_grade', true), '') = 'on' THEN
    IF v_grade IS DISTINCT FROM x.grade THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
      VALUES (p_record, 'note', CASE WHEN p_actor IS NULL OR p_actor = 'system' THEN NULL ELSE p_actor END,
              CASE WHEN p_actor IS NULL OR p_actor = 'system' THEN 'system' ELSE p_via END,
              left(format('Re-scored: %s → %s (score %s, rubric v%s). The grade set by hand is kept.', x.grade, COALESCE(v_grade, 'not graded'),
                          COALESCE(v_res->>'score', '0'), v_res->>'version'), 4000), clock_timestamp(), clock_timestamp(), p_pipeline);
    END IF;
    RETURN v_res || jsonb_build_object('status', 'kept_hand', 'changed', false, 'before', x.grade);
  END IF;
  IF v_grade IS NOT DISTINCT FROM x.grade AND x.grade_source IS NOT DISTINCT FROM (CASE WHEN v_grade IS NULL THEN NULL ELSE 'score' END)
     AND v_score IS NOT DISTINCT FROM x.score AND v_version IS NOT DISTINCT FROM x.rubric_version_id THEN
    RETURN v_res || jsonb_build_object('status', 'unchanged', 'changed', false);
  END IF;
  UPDATE public.crm_record_pipelines
     SET grade = v_grade, score = v_score,
         grade_source = CASE WHEN v_grade IS NULL THEN NULL ELSE 'score' END, grade_reason = NULL,
         rubric_version_id = v_version,
         graded_at = CASE WHEN v_grade IS DISTINCT FROM x.grade THEN clock_timestamp() ELSE graded_at END,
         graded_by = CASE WHEN v_grade IS DISTINCT FROM x.grade THEN v_actor ELSE graded_by END
   WHERE record_id = p_record AND pipeline = p_pipeline;
  v_via := CASE WHEN p_actor IS NULL OR p_actor = 'system' THEN 'system' ELSE p_via END;
  IF v_grade IS DISTINCT FROM x.grade OR x.grade_source = 'hand' THEN
    v_body := format('Grade %s → %s (score %s, rubric v%s%s).%s',
                     COALESCE(x.grade, 'none') || CASE WHEN x.grade_source = 'hand' THEN ' set by hand' ELSE '' END,
                     COALESCE(v_grade, 'not graded yet'), v_res->>'score', v_res->>'version',
                     CASE WHEN v_res->>'rule_applied' IS NOT NULL THEN ', rule: ' || (v_res->>'rule_applied') ELSE '' END,
                     CASE WHEN jsonb_array_length(v_res->'missing') > 0
                          THEN ' To ask: ' || (SELECT string_agg(m, ', ') FROM jsonb_array_elements_text(v_res->'missing') m) || '.' ELSE '' END)
              || CASE WHEN p_why IS NOT NULL THEN ' ' || p_why ELSE '' END;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (p_record, 'note', CASE WHEN v_via = 'system' THEN NULL ELSE p_actor END, v_via, left(v_body, 4000),
            clock_timestamp(), clock_timestamp(), p_pipeline);
  END IF;
  -- S22.8: a drop from A or B to C parks the card with the Grade C reason.
  IF x.grade IN ('A','B') AND v_grade = 'C' AND x.parked_until IS NULL
     -- #4847 M52 (gap 7): never parked at Demo booked or later.
     AND COALESCE((public.crm_stage_def(p_pipeline, x.stage)->>'pos')::integer, 0)
         < COALESCE((public.crm_stage_def(p_pipeline, CASE p_pipeline WHEN 'hosts' THEN 'meeting' ELSE 'booked' END)->>'pos')::integer, 2147483647) THEN
    SELECT v.grade_actions INTO v_actions FROM public.grading_rubric_versions v WHERE v.id = v_version;
    v_park := v_actions->'C'->'park';
    IF jsonb_typeof(v_park) = 'object' THEN
      -- [TRANSITIONAL] "or their next paid date if sooner" (until_next_paid)
      -- waits on the paid-date source (UNVERIFIED, Spec 8/8 §11), as in M3's
      -- park. Exit: the source is named and crm_4847_park_core reads it.
      PERFORM public.crm_4847_park_core(p_record, p_pipeline, public.ops_today(NULL) + COALESCE((v_park->>'days')::integer, 90),
        left('Grade C: ' || COALESCE(v_res->>'rule_applied', 'score ' || (v_res->>'score')), 300), v_actor, v_via);
    END IF;
  END IF;
  RETURN v_res || jsonb_build_object('status', 'graded', 'changed', true, 'before', x.grade);
END;
$$;

-- Copied from 20290114054847_issue_4847_m4_grading.sql; #4847 M52: answers from an automated source (form, flow, scheduler, connector, transcript, suggestion) never change a grade set by hand; call and panel answers (a person) still do (Q1).
CREATE OR REPLACE FUNCTION public.crm_4847_answers_save_core(p_record uuid, p_pipeline text, p_answers jsonb, p_source text,
                                                  p_dates jsonb, p_actor text, p_via text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE k text; v_ans text; q public.grading_questions; v_exp timestamptz; v_now timestamptz := clock_timestamp(); v_n integer := 0; v_guard text; v_res jsonb;
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('form','scheduler','call','panel','connector','transcript','suggested') THEN
    RAISE EXCEPTION 'invalid_source: Say where the answers came from.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_answers) IS DISTINCT FROM 'object' OR p_answers = '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_answers: Send at least one answer as {question: answer}.' USING ERRCODE = '22023';
  END IF;
  FOR k, v_ans IN SELECT e.key, e.value FROM jsonb_each_text(p_answers) e LOOP
    SELECT * INTO q FROM public.grading_questions x WHERE x.key = k AND x.retired_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION '%', format('invalid_question: %s is not a question in the bank.', k) USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(q.answers) a WHERE a->>'key' = v_ans) THEN
      RAISE EXCEPTION '%', format('invalid_answer: %s is not an answer to %s.', COALESCE(v_ans, '(none)'), k) USING ERRCODE = '22023';
    END IF;
    v_exp := CASE q.expires_rule->>'kind'
               WHEN 'months' THEN v_now + make_interval(months => (q.expires_rule->>'n')::integer)
               WHEN 'days' THEN v_now + make_interval(days => (q.expires_rule->>'n')::integer)
               WHEN 'given_date' THEN CASE WHEN COALESCE(p_dates, '{}'::jsonb)->>k ~ '^\d{4}-\d{2}-\d{2}$'
                                           THEN ((p_dates->>k)::date + 1)::timestamptz END
               ELSE NULL END;
    INSERT INTO public.crm_grade_answers AS a (record_id, pipeline, question_id, answer_key, source, confirmed, answered_by, answered_at, expires_at)
    VALUES (p_record, p_pipeline, q.id, v_ans, p_source, p_source <> 'suggested', p_actor, v_now, v_exp)
    ON CONFLICT (record_id, pipeline, question_id) DO UPDATE
      SET answer_key = EXCLUDED.answer_key, source = EXCLUDED.source, confirmed = EXCLUDED.confirmed,
          answered_by = EXCLUDED.answered_by, answered_at = EXCLUDED.answered_at, expires_at = EXCLUDED.expires_at
      -- a suggestion never overwrites a confirmed answer (S8.20)
      WHERE NOT (EXCLUDED.source = 'suggested' AND a.confirmed);
    v_n := v_n + 1;
  END LOOP;
  -- #4847 M52 (Q1): crm_4847_regrade keeps a hand grade while this switch is on (this transaction only).
  v_guard := COALESCE(current_setting('mingla.keep_hand_grade', true), '');
  IF p_source NOT IN ('call', 'panel') THEN PERFORM set_config('mingla.keep_hand_grade', 'on', true); END IF;
  v_res := COALESCE(public.crm_4847_regrade(p_record, p_pipeline, NULL, p_actor, p_via, NULL), '{}'::jsonb);
  PERFORM set_config('mingla.keep_hand_grade', v_guard, true);
  RETURN jsonb_build_object('saved', v_n) || v_res;
END;
$$;

-- Copied from 20290115224847_issue_4847_m43_round_emails_booking_moves.sql; #4847 M52: a booking a flow linked (link_source flow) is its own proof and carries no person.
CREATE OR REPLACE FUNCTION public.crm_engine_book_move(p_record uuid, p_booking uuid, p_source text, p_actor text) RETURNS boolean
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
    WHEN 'flow' THEN 'they booked a demo through a flow'
    ELSE 'a booked demo was linked to the card' END;
  IF NOT public.crm_engine_move(p_record, ARRAY['prospect', 'contacted', 'replied'], 'meeting', v_proof, CASE WHEN p_source IN ('card_link', 'flow') THEN NULL ELSE p_actor END) THEN
    RETURN false;
  END IF;
  INSERT INTO public.crm_booking_moves (booking_id, record_id, from_stage, to_stage, link_source)
  VALUES (p_booking, p_record, c.stage, 'meeting', p_source)
  ON CONFLICT (booking_id, record_id) WHERE undone_at IS NULL DO NOTHING;
  RETURN true;
END $$;

-- Copied from 20290114184847_issue_4847_m18_review_queue.sql; #4847 M52: the Flows filter (gap 22): each flow response is a row, and every note a flow writes files under Flows.
CREATE OR REPLACE FUNCTION public.crm_history(p_record uuid, p_filter text DEFAULT 'all'::text, p_pipeline text DEFAULT NULL::text, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; c public.crm_records; v_filter text := COALESCE(p_filter, 'all'); v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
        v_before timestamptz := COALESCE(p_before, 'infinity'::timestamptz); v_rows jsonb; v_more boolean; v_hear boolean;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF v_filter NOT IN ('all','calls_messages','emails','changes','automations','flows') THEN
    RAISE EXCEPTION 'invalid_filter: Show all, calls and messages, emails, changes, automations or flows.' USING ERRCODE = '22023';
  END IF;
  IF p_pipeline IS NOT NULL THEN PERFORM public.crm_4847_check_pipeline(p_pipeline); END IF;
  v_hear := public.crm_4847_can_hear(p_record);

  WITH h AS (
    -- Activity: calls, messages, notes, stage moves, the created row. A call row carries its call (S29.7).
    (SELECT a.occurred_at AS at, 'activity:' || a.id AS id, a.kind AS kind,
            CASE WHEN a.via LIKE 'flow-%' THEN 'flows'
                 WHEN a.kind = 'touch' THEN 'calls_messages'
                 WHEN a.via = 'system' OR a.actor_email IS NULL THEN 'automations'
                 ELSE 'changes' END AS filter,
            CASE WHEN a.pipeline IS NOT NULL THEN a.pipeline WHEN a.kind = 'stage_move' THEN c.pipeline ELSE 'both' END AS pipe,
            jsonb_strip_nulls(jsonb_build_object(
              'what', CASE a.kind
                        WHEN 'created' THEN 'Card made'
                        WHEN 'stage_move' THEN format('%s stage: %s → %s', initcap(COALESCE(a.pipeline, c.pipeline)),
                                                      public.crm_stage_def(COALESCE(a.pipeline, c.pipeline), a.from_stage)->>'label',
                                                      public.crm_stage_def(COALESCE(a.pipeline, c.pipeline), a.to_stage)->>'label')
                        WHEN 'touch' THEN CASE WHEN a.call_outcome IS NOT NULL THEN 'Call: ' || replace(a.call_outcome, '_', ' ')
                                               WHEN a.call_id IS NOT NULL THEN initcap(a.direction) || ' call'
                                               ELSE initcap(a.direction) || ' ' || replace(a.channel, '_', ' ') END
                        ELSE 'Note' END,
              'detail', a.body, 'channel', a.channel, 'direction', a.direction, 'call_outcome', a.call_outcome,
              'duration_seconds', a.duration_seconds,
              'who', CASE WHEN a.actor_email IS NULL OR a.via = 'system' THEN 'Mingla' ELSE public.ops_name(a.actor_email) END,
              'via', a.via,
              -- #4847 M18: a review's row carries its id while it can still be undone (S41.9, later from History).
              'review_id', (SELECT z.id FROM public.crm_review_events z WHERE z.activity_id = a.id AND z.undone_at IS NULL
                               AND z.id = (SELECT max(y.id) FROM public.crm_review_events y WHERE y.record_id = z.record_id AND y.pipeline = z.pipeline)),
              'call', (SELECT public.crm_4847_call_row(k) || jsonb_build_object('can_hear', v_hear)
                         FROM public.crm_calls k WHERE k.id = a.call_id))) AS row
       FROM public.crm_activity a WHERE a.record_id = p_record AND a.occurred_at < v_before
      ORDER BY a.occurred_at DESC LIMIT v_lim + 1)
    UNION ALL
    (SELECT l.created_at, 'audit:' || l.id, 'change', 'changes',
            COALESCE(l.metadata->>'pipeline', 'both'),
            jsonb_strip_nulls(jsonb_build_object('what', replace(replace(l.action, 'crm.', ''), '_', ' '), 'reason', l.reason,
              'detail', l.metadata - 'via', 'who', public.ops_name(l.admin_email), 'via', l.metadata->>'via'))
       FROM public.admin_audit_log l
      WHERE l.target_type = 'crm_record' AND l.target_id = p_record::text AND l.created_at < v_before
        AND NOT (l.metadata ? 'activity_id')
        AND l.action NOT IN ('crm.stage_move','crm.stage_auto_live','crm.log_add','crm.record_create','crm.pipeline_add',
                             'crm.park','crm.unpark','crm.grade_by_hand','crm.demo_outcome')
      ORDER BY l.created_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- Emails in and out (S28.6), with where they came from and opens.
    (SELECT COALESCE(e.sent_at, e.created_at), 'email:' || e.id, 'email', 'emails', 'both',
            jsonb_strip_nulls(jsonb_build_object('what', initcap(e.direction) || ' email: ' || COALESCE(e.subject, '(no subject)'),
              'detail', e.snippet, 'direction', e.direction, 'mailbox', e.mailbox, 'source', e.source, 'thread', e.thread_id,
              'opened_at', e.opened_at,
              'who', CASE WHEN e.direction = 'inbound' THEN e.from_address
                          ELSE public.ops_name(COALESCE(e.sent_by_email, CASE WHEN e.source = 'connector' THEN e.logged_by END, e.mailbox)) END))
       FROM public.crm_email_log e WHERE e.record_id = p_record AND COALESCE(e.sent_at, e.created_at) < v_before
      ORDER BY COALESCE(e.sent_at, e.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    (SELECT COALESCE(s.sent_at, s.due_at, s.created_at), 'send:' || s.id, 'automation_send', 'automations', COALESCE(ru.pipeline, 'both'),
            jsonb_strip_nulls(jsonb_build_object('what', format('Automation email %s: %s', s.status, COALESCE(f.name, au.name)),
              'detail', COALESCE(s.held_reason, s.skip_reason), 'status', s.status, 'opened_at', s.opened_at, 'clicked_at', s.clicked_at,
              'who', 'Mingla', 'send_id', s.id, 'automation_id', ru.automation_id, 'has_copy', s.rendered_html IS NOT NULL))
       FROM public.form_automation_sends s
       JOIN public.form_automation_runs ru ON ru.id = s.run_id
       JOIN public.automations au ON au.id = ru.automation_id
       LEFT JOIN public.form_submissions fs ON fs.id = ru.submission_id
       LEFT JOIN public.forms f ON f.id = ru.form_id
      WHERE (fs.crm_record_id = p_record OR ru.record_id = p_record) AND ru.test_recipient IS NULL
        AND COALESCE(s.sent_at, s.due_at, s.created_at) < v_before
      ORDER BY COALESCE(s.sent_at, s.due_at, s.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    (SELECT al.created_at, 'alert:' || al.id, 'alert', 'automations', al.pipeline,
            jsonb_strip_nulls(jsonb_build_object('what', al.title, 'who', 'Mingla',
              'told', (SELECT jsonb_agg(public.ops_name(t)) FROM jsonb_array_elements_text(al.meta->'told') t),
              'cleared_at', al.cleared_at, 'cleared_by', CASE WHEN al.cleared_by = 'system' THEN 'Mingla' ELSE public.ops_name(al.cleared_by) END,
              'detail', al.clear_reason))
       FROM public.crm_alerts al WHERE al.record_id = p_record AND al.created_at < v_before
      ORDER BY al.created_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- Old WhatsApp chats from the phone exports (S30.6): original times, who wrote each line.
    (SELECT m.occurred_at, 'wa_import:' || m.id, 'whatsapp_import', 'calls_messages', 'both',
            jsonb_strip_nulls(jsonb_build_object('what', 'WhatsApp (imported): ' || COALESCE(m.import_author, ''), 'detail', m.body,
              'channel', 'whatsapp', 'direction', m.direction, 'who', m.import_author, 'imported', true))
       FROM public.whatsapp_messages m JOIN public.whatsapp_threads t ON t.id = m.thread_id
      WHERE t.record_id = p_record AND m.imported AND m.occurred_at < v_before
      ORDER BY m.occurred_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- #4847 M52: one row per flow response (staff only; the visitor never sees a grade).
    (SELECT fs.created_at, 'flow:' || fs.id, 'flow', 'flows', CASE fo.audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END,
            jsonb_strip_nulls(jsonb_build_object('what', 'Flow: ' || fo.name,
              'detail', concat_ws(' · ', 'from ' || replace(COALESCE(fs.entry_point, 'a link'), '_', ' '),
                                  CASE WHEN fs.ending IS NOT NULL THEN 'ended at ' || fs.ending ELSE 'stopped at ' || COALESCE(fs.step_reached, 'the start') END,
                                  CASE WHEN fs.booking_key IS NOT NULL THEN 'booked a call' END),
              'grade', fs.flow_grade, 'who', COALESCE(fs.name, fs.email), 'flow_id', fo.id, 'response_id', fs.id,
              'entry_point', fs.entry_point, 'ending', fs.ending, 'path', fs.path))
       FROM public.form_submissions fs JOIN public.forms fo ON fo.id = fs.form_id AND fo.kind = 'flow'
      WHERE fs.crm_record_id = p_record AND NOT fs.is_test AND fs.created_at < v_before
      ORDER BY fs.created_at DESC LIMIT v_lim + 1)
  ), f AS (
    SELECT * FROM h
     WHERE (v_filter = 'all' OR h.filter = v_filter)
       AND (p_pipeline IS NULL OR h.pipe IN (p_pipeline, 'both'))
     ORDER BY h.at DESC, h.id DESC
     LIMIT v_lim + 1
  )
  SELECT COALESCE(jsonb_agg(f.row || jsonb_build_object('id', f.id, 'at', f.at, 'kind', f.kind, 'filter', f.filter,
                                                        'pipeline', CASE f.pipe WHEN 'both' THEN 'Both' ELSE initcap(f.pipe) END)
                            ORDER BY f.at DESC, f.id DESC) FILTER (WHERE f.rn <= v_lim), '[]'::jsonb),
         count(*) > v_lim
    INTO v_rows, v_more
    FROM (SELECT f.*, row_number() OVER (ORDER BY f.at DESC, f.id DESC) AS rn FROM f) f;
  RETURN jsonb_build_object('record_id', p_record, 'filter', v_filter, 'pipeline', p_pipeline, 'items', v_rows,
                            'next_before', CASE WHEN v_more THEN v_rows->-1->>'at' END);
END;
$function$;

-- Copied from 20290115024847_issue_4847_m23_retire_form_owner_rotation.sql; #4847 M52: a flow whose About you already made or matched a card never gets a second one: the sweep raises follow up on it (gap 14); a name clash makes a twin card titled by the real name (final gate 3 follow-up), never "Name (contact)".
CREATE OR REPLACE FUNCTION public.forms_session_make_card(p_session_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s public.form_sessions;
  f public.forms;
  v_def jsonb;
  v_owner jsonb;
  v_pick text;
  v_pipeline text;
  v_answers text;
  v_due timestamptz;
  v_idents jsonb := '[]'::jsonb;
  v_fields jsonb;
  v_res jsonb;
  v_rec uuid;
  v_name text;
  v_next text;
BEGIN
  SELECT * INTO s FROM public.form_sessions x WHERE x.id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.crm_record_id IS NOT NULL AND s.outcome IN ('card_made', 'card_found') THEN RETURN s.crm_record_id; END IF;
  SELECT * INTO f FROM public.forms x WHERE x.id = s.form_id;
  SELECT definition INTO v_def FROM public.form_versions v WHERE v.id = s.form_version_id;
  v_pipeline := CASE WHEN f.audience = 'creator' THEN 'creators' ELSE 'hosts' END;
  -- #4847 M52 (gap 14): a flow response's card is the card; this session only raises follow up on it.
  IF f.kind = 'flow' THEN
    SELECT fs.crm_record_id INTO v_rec FROM public.form_submissions fs
     WHERE fs.form_id = s.form_id AND fs.crm_record_id IS NOT NULL AND NOT fs.is_test
       AND (fs.idempotency_key = s.session_key OR fs.id = s.submission_id
            OR (s.email IS NOT NULL AND fs.email = s.email) OR (s.phone_e164 IS NOT NULL AND fs.phone_e164 = s.phone_e164))
     ORDER BY fs.created_at DESC LIMIT 1;
    IF v_rec IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = v_rec AND r.contact_rule IS NOT NULL) THEN
        PERFORM public.crm_4847_alert_raise(v_rec, v_pipeline, 'follow_up', left(format('Follow up: stopped at step %s of %s', COALESCE(public.flows_step_number(s.form_version_id, s.step_reached), 1), f.name), 200),
                  now() + interval '2 hours', 'follow_up:form_session:' || s.id::text, jsonb_build_object('form_key', f.key, 'form_session_id', s.id));
      END IF;
      UPDATE public.form_sessions SET crm_record_id = v_rec, outcome = 'card_found', last_error = NULL WHERE id = s.id;
      RETURN v_rec;
    END IF;
  END IF;

  -- Owner: the form's routing owner (a person, or the next in its round
  -- robin); otherwise NOBODY (Up for grabs), and only a team member.
  v_owner := v_def->'routing'->'owner';
  IF v_owner->>'mode' = 'person' AND jsonb_typeof(v_owner->'emails') = 'array' THEN
    v_pick := lower(btrim(v_owner->'emails'->>0));
  ELSIF v_owner->>'mode' = 'round_robin' THEN
    -- #4847 M23: round robin reads the country's lead rotation, as forms_route_submission does (M14):
    -- paused people are skipped; no country (no Nigeria or US phone) means no owner, Up for grabs (Q4).
    v_pick := public.crm_rotation_next(CASE WHEN s.phone_country IN ('NG','US') THEN s.phone_country
                                            WHEN s.phone_e164 LIKE '+234%' THEN 'NG'
                                            WHEN s.phone_e164 LIKE '+1%' THEN 'US' END, false);
  END IF;
  IF v_pick IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_pick) THEN
    v_pick := NULL;
  END IF;

  SELECT string_agg(format('- %s: %s', COALESCE(fl->>'label', fl->>'key'),
           CASE jsonb_typeof(s.answers->(fl->>'key'))
             WHEN 'string' THEN s.answers->>(fl->>'key')
             WHEN 'array' THEN (SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(s.answers->(fl->>'key')) x)
             WHEN 'object' THEN COALESCE(s.answers->(fl->>'key')->>'label', s.answers->(fl->>'key')->>'url',
                                         s.answers->(fl->>'key')->>'from', (s.answers->(fl->>'key'))::text)
             ELSE s.answers->>(fl->>'key') END), E'\n' ORDER BY o)
    INTO v_answers
    FROM jsonb_array_elements(v_def->'fields') WITH ORDINALITY AS t(fl, o)
   WHERE s.answers ? (fl->>'key');

  -- #4847 M10: due within two hours (it was a date on the card).
  v_due := now() + interval '2 hours';
  v_next := CASE WHEN s.phone_e164 IS NOT NULL
                 THEN format('WhatsApp them: they stopped the %s form at step %s of %s', f.name, s.answered_count, s.field_count)
                 ELSE format('Email them: they stopped the %s form at step %s of %s', f.name, s.answered_count, s.field_count) END;

  IF s.phone_e164 IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', s.phone_e164));
  END IF;
  IF s.email IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_array(jsonb_build_object('kind', 'email', 'value', s.email));
  END IF;
  -- #4847 M10: no next_action or due_on on the card; the follow-up is a Next up item below.
  v_fields := jsonb_build_object(
    'name', s.name,
    'source', 'unfinished_form',
    'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END,
    'contact', COALESCE(s.email, s.phone_e164),
    'owners', CASE WHEN v_pick IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_pick) END,
    'identifiers', v_idents);
  v_res := public.crm_record_create_core(v_pipeline, v_fields, 'system@usemingla.com', 'system');
  -- #4847 M52 (final gate 3 follow-up): a name clash is a second person, not this card. Their card keeps the real name as its
  -- title (never "Name (phone or email)"), with the hidden twin mark in the live-name key; crm_duplicate_candidates shows
  -- the pair. Cards made before this change keep their titles.
  IF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'name' THEN
    v_res := public.crm_record_create_core(v_pipeline, v_fields || jsonb_build_object('name_twin', true), 'system@usemingla.com', 'system');
  END IF;

  IF v_res->>'status' = 'created' THEN
    v_rec := (v_res->'record'->>'id')::uuid;
    UPDATE public.crm_records SET source_detail = jsonb_strip_nulls(jsonb_build_object(
        'form_key', f.key, 'form_session_id', s.id, 'page_path', s.page_path,
        'utm_source', s.utm_source, 'utm_medium', s.utm_medium, 'utm_campaign', s.utm_campaign,
        'utm_content', s.utm_content, 'utm_term', s.utm_term))
     WHERE id = v_rec;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
    VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || f.key, 40),
            left(format(E'Started the form ''%s'' on %s and stopped at step %s of %s. They have not sent it.\n\nWhat they answered:\n%s',
                        f.name, s.page_path, s.answered_count, s.field_count, COALESCE(v_answers, '- nothing else yet')), 4000),
            now(), now());
    -- #4847 M10: the follow-up, in the owner's Next up (Up for grabs with no owner).
    PERFORM public.crm_4847_alert_raise(v_rec, v_pipeline, 'follow_up', v_next, v_due,
              'follow_up:form_session:' || s.id::text, jsonb_build_object('form_key', f.key, 'form_session_id', s.id,
                                                                          'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END));
    UPDATE public.form_sessions SET crm_record_id = v_rec, card_made_at = now(), outcome = 'card_made', last_error = NULL
     WHERE id = s.id;
    RETURN v_rec;
  END IF;

  v_rec := NULLIF(v_res->'existing'->>'id', '')::uuid;
  IF v_rec IS NULL THEN
    RAISE EXCEPTION 'forms_session_make_card: the pipeline did not take the card (%).', COALESCE(v_res->>'status', 'no answer')
      USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
  VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || f.key, 40),
          left(format('Started the form ''%s'' on %s and stopped at %s of %s.', f.name, s.page_path, s.answered_count, s.field_count), 4000),
          now(), now());
  UPDATE public.form_sessions SET crm_record_id = v_rec, outcome = 'card_found', last_error = NULL WHERE id = s.id;
  RETURN v_rec;
END;
$$;

-- Copied from 20280712044452_issue_4452_leads.sql; #4847 M52: a flow response is a lead event with source flow (gap 11).
CREATE OR REPLACE FUNCTION public.lead_ingest(p_table text, p_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_s  public.form_submissions;
  v_k  public.book_call_leads;
  v_t  public.tool_leads;
  v_b  public.beta_access_leads;
  v_e  public.explorer_app_leads;
  v_form text;
BEGIN
  CASE p_table
    WHEN 'form_submissions' THEN
      SELECT * INTO v_s FROM public.form_submissions WHERE id = p_id;
      IF NOT FOUND THEN PERFORM public.lead_forget(p_table, p_id); RETURN NULL; END IF;
      SELECT name INTO v_form FROM public.forms WHERE id = v_s.form_id;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', CASE WHEN (SELECT x.kind FROM public.forms x WHERE x.id = v_s.form_id) = 'flow' THEN 'flow' ELSE 'form' END,
        'source_table', p_table, 'source_id', v_s.id, 'email', v_s.email, 'label', v_s.lead_label,
        'form_id', v_s.form_id, 'page_path', v_s.page_path, 'utm_source', v_s.utm_source, 'utm_medium', v_s.utm_medium,
        'utm_campaign', v_s.utm_campaign, 'click_source', v_s.click_source, 'marketing_consent', v_s.marketing_consent,
        'is_test', v_s.is_test, 'occurred_at', v_s.created_at,
        'summary', jsonb_build_object('name', v_s.name, 'form_name', v_form, 'spot_key', v_s.spot_key,
                                      'placement', v_s.placement, 'resubmit_count', v_s.resubmit_count)));
    WHEN 'book_call_leads' THEN
      SELECT * INTO v_k FROM public.book_call_leads WHERE id = p_id;
      IF NOT FOUND THEN PERFORM public.lead_forget(p_table, p_id); RETURN NULL; END IF;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', 'book_a_call', 'source_table', p_table, 'source_id', v_k.id, 'email', v_k.email, 'label', v_k.audience,
        'form_id', (SELECT s.form_id FROM public.form_submissions s WHERE s.id = v_k.form_submission_id),
        'page_path', CASE v_k.audience WHEN 'creator' THEN '/schedule/creators' WHEN 'local' THEN '/schedule/locals' ELSE '/schedule' END,
        'utm_source', v_k.utm_source, 'utm_medium', v_k.utm_medium, 'utm_campaign', v_k.utm_campaign,
        'click_source', v_k.click_source, 'marketing_consent', v_k.marketing_consent,
        'is_test', public.inbound_lead_is_test(v_k.email, COALESCE(NULLIF(btrim(v_k.venue), ''), v_k.name)),
        'occurred_at', v_k.created_at,
        'summary', jsonb_build_object('name', v_k.name, 'business', v_k.venue, 'city', v_k.city, 'icp', v_k.icp,
                                      'call_at', v_k.call_at, 'status', v_k.status)));
    WHEN 'tool_leads' THEN
      SELECT * INTO v_t FROM public.tool_leads WHERE id = p_id;
      IF NOT FOUND OR v_t.lane IS DISTINCT FROM 'web' OR NULLIF(btrim(v_t.email), '') IS NULL THEN
        PERFORM public.lead_forget(p_table, p_id); RETURN NULL;
      END IF;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', 'tool', 'source_table', p_table, 'source_id', v_t.id, 'email', v_t.email, 'label', 'host',
        'page_path', CASE v_t.tool WHEN 'venues' THEN '/tools/venues' WHEN 'events' THEN '/tools/events'
                                   WHEN 'trips' THEN '/tools/trips' WHEN 'experiences' THEN '/tools/pricing' ELSE NULL END,
        'utm_source', CASE WHEN jsonb_typeof(v_t.utm) = 'object' THEN v_t.utm->>'utm_source' END,
        'utm_medium', CASE WHEN jsonb_typeof(v_t.utm) = 'object' THEN v_t.utm->>'utm_medium' END,
        'utm_campaign', CASE WHEN jsonb_typeof(v_t.utm) = 'object' THEN v_t.utm->>'utm_campaign' END,
        'marketing_consent', v_t.marketing_consent,
        'is_test', public.inbound_lead_is_test(v_t.email, v_t.input->>'name'),
        'occurred_at', v_t.created_at,
        'summary', jsonb_build_object('business', v_t.input->>'name', 'city', v_t.input->>'city',
                                      'tool', v_t.tool, 'status', v_t.status)));
    WHEN 'beta_access_leads' THEN
      SELECT * INTO v_b FROM public.beta_access_leads WHERE id = p_id;
      IF NOT FOUND THEN PERFORM public.lead_forget(p_table, p_id); RETURN NULL; END IF;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', 'beta', 'source_table', p_table, 'source_id', v_b.id, 'email', v_b.email, 'label', 'host',
        'marketing_consent', false,   -- the beta box is not shown to be a marketing-email agreement (probe on #4452)
        'is_test', public.inbound_lead_is_test(v_b.email, v_b.brand_name),
        'occurred_at', v_b.created_at,
        'summary', jsonb_build_object('name', v_b.contact_name, 'business', v_b.brand_name, 'city', v_b.city,
                                      'sub_source', v_b.source)));
    WHEN 'explorer_app_leads' THEN
      SELECT * INTO v_e FROM public.explorer_app_leads WHERE id = p_id;
      IF NOT FOUND THEN PERFORM public.lead_forget(p_table, p_id); RETURN NULL; END IF;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', 'beta', 'source_table', p_table, 'source_id', v_e.id, 'email', v_e.email, 'label', 'explorer',
        'marketing_consent', false,   -- same rule as beta
        'is_test', public.inbound_lead_is_test(v_e.email, v_e.name),
        'occurred_at', v_e.created_at,
        'summary', jsonb_build_object('name', v_e.name, 'city', v_e.city, 'interest', to_jsonb(v_e.interest),
                                      'platform', v_e.platform, 'sub_source', 'explorer_app')));
    ELSE
      RAISE EXCEPTION 'unknown_source_table' USING ERRCODE = '22023';
  END CASE;
END;
$fn$;

-- Copied from 20280712044452_issue_4452_leads.sql; #4847 M52: the Leads counts count flow responses (fs_flow). A new column, so it is dropped first.
DROP FUNCTION public.leads_filter_scan(jsonb);
CREATE OR REPLACE FUNCTION public.leads_filter_scan(p_f jsonb)
RETURNS TABLE(lead_id uuid, last_seen_at timestamptz, hit boolean, hit_with_test boolean,
              fl_host boolean, fl_creator boolean, fl_local boolean, fl_explorer boolean,
              fs_form boolean, fs_book_a_call boolean, fs_tool boolean, fs_beta boolean, fs_flow boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  f jsonb := public.leads_filter_normalize(p_f);
  v_test boolean := COALESCE(f->'show_test' = 'true'::jsonb, false);
  v_ev boolean := f ?| ARRAY['labels','sources','form_id','page_path','utm_source','utm_campaign','click_source','from','to'];
  v_q text := CASE WHEN f ? 'q' THEN '%' || replace(replace(replace(f->>'q', '\', '\\'), '%', '\%'), '_', '\_') || '%' END;
  v_labels text[] := CASE WHEN f ? 'labels' THEN ARRAY(SELECT jsonb_array_elements_text(f->'labels')) END;
  v_sources text[] := CASE WHEN f ? 'sources' THEN ARRAY(SELECT jsonb_array_elements_text(f->'sources')) END;
  v_form uuid := (f->>'form_id')::uuid;
  v_from timestamptz := CASE WHEN f ? 'from' THEN (f->>'from')::date::timestamp AT TIME ZONE 'UTC' END;
  v_to timestamptz := CASE WHEN f ? 'to' THEN ((f->>'to')::date + 1)::timestamp AT TIME ZONE 'UTC' END;
BEGIN
  RETURN QUERY
  SELECT l.id, l.last_seen_at,
         (v_test OR NOT l.is_test) AND (NOT v_ev OR COALESCE(bool_or(m.c AND m.pl AND m.ps AND m.t), false)),
         (NOT v_ev OR COALESCE(bool_or(m.c AND m.pl AND m.ps), false)),
         (v_test OR NOT l.is_test) AND COALESCE(bool_or(m.c AND m.ps AND m.t AND m.label = 'host'), false),
         (v_test OR NOT l.is_test) AND COALESCE(bool_or(m.c AND m.ps AND m.t AND m.label = 'creator'), false),
         (v_test OR NOT l.is_test) AND COALESCE(bool_or(m.c AND m.ps AND m.t AND m.label = 'local'), false),
         (v_test OR NOT l.is_test) AND COALESCE(bool_or(m.c AND m.ps AND m.t AND m.label = 'explorer'), false),
         (v_test OR NOT l.is_test) AND COALESCE(bool_or(m.c AND m.pl AND m.t AND m.source = 'form'), false),
         (v_test OR NOT l.is_test) AND COALESCE(bool_or(m.c AND m.pl AND m.t AND m.source = 'book_a_call'), false),
         (v_test OR NOT l.is_test) AND COALESCE(bool_or(m.c AND m.pl AND m.t AND m.source = 'tool'), false),
         (v_test OR NOT l.is_test) AND COALESCE(bool_or(m.c AND m.pl AND m.t AND m.source = 'beta'), false),
         (v_test OR NOT l.is_test) AND COALESCE(bool_or(m.c AND m.pl AND m.t AND m.source = 'flow'), false)
    FROM public.leads l
    LEFT JOIN (
      SELECT e.lead_id, e.label, e.source,
             (v_test OR NOT e.is_test) AS t,
             (v_labels IS NULL OR e.label = ANY (v_labels)) AS pl,
             (v_sources IS NULL OR e.source = ANY (v_sources)) AS ps,
             ((v_form IS NULL OR e.form_id = v_form)
              AND (NOT (f ? 'page_path') OR e.page_path = f->>'page_path')
              AND (NOT (f ? 'utm_source') OR lower(e.utm_source) = f->>'utm_source')
              AND (NOT (f ? 'utm_campaign') OR lower(e.utm_campaign) = f->>'utm_campaign')
              AND (NOT (f ? 'click_source') OR e.click_source = f->>'click_source')
              AND (v_from IS NULL OR e.occurred_at >= v_from)
              AND (v_to IS NULL OR e.occurred_at < v_to)) AS c
        FROM public.lead_events e
    ) m ON m.lead_id = l.id
   WHERE (v_q IS NULL OR l.email_key LIKE v_q ESCAPE '\' OR lower(COALESCE(l.name, '')) LIKE v_q ESCAPE '\')
     AND (NOT (f ? 'consent') OR l.marketing_consent = (f->>'consent' = 'yes'))
     AND (NOT (f ? 'in_pipeline') OR (l.crm_record_id IS NOT NULL) = (f->>'in_pipeline' = 'yes'))
     AND (NOT (f ? 'email_status')
          OR l.id IN (SELECT st.lead_id FROM public.leads_email_status_all() st WHERE st.email_status = f->>'email_status'))
   GROUP BY l.id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.leads_filter_scan(jsonb) FROM PUBLIC, anon, authenticated;

-- Copied from 20280712044452_issue_4452_leads.sql; #4847 M52: the Leads summary counts flow responses.
CREATE OR REPLACE FUNCTION public.admin_leads_list(p_filter jsonb DEFAULT '{}'::jsonb, p_after jsonb DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  f jsonb;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_after_at timestamptz;
  v_after_id uuid;
  v_rows jsonb;
  v_next jsonb;
  v_total bigint;
  v_with_test bigint;
  v_flabels jsonb;
  v_fsources jsonb;
BEGIN
  IF NOT public.leads_can_view() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  f := public.leads_filter_normalize(p_filter);
  IF p_after IS NOT NULL AND jsonb_typeof(p_after) <> 'null' THEN
    BEGIN
      v_after_at := (p_after->>'last_seen_at')::timestamptz;
      v_after_id := (p_after->>'id')::uuid;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'bad_cursor' USING ERRCODE = '22023';
    END;
    IF v_after_at IS NULL OR v_after_id IS NULL THEN RAISE EXCEPTION 'bad_cursor' USING ERRCODE = '22023'; END IF;
  END IF;

  -- One scan answers the page, the total, the facets and test_hidden (A1.4 budget).
  WITH s AS MATERIALIZED (
    SELECT * FROM public.leads_filter_scan(f)
  ), page AS (
    SELECT l.* FROM s JOIN public.leads l ON l.id = s.lead_id
     WHERE s.hit
       AND (v_after_at IS NULL OR (s.last_seen_at, s.lead_id) < (v_after_at, v_after_id))
     ORDER BY s.last_seen_at DESC, s.lead_id DESC
     LIMIT v_limit + 1
  ), numbered AS (
    SELECT p.*, row_number() OVER (ORDER BY p.last_seen_at DESC, p.id DESC) AS rn FROM page p
  ), counts AS (
    SELECT count(*) FILTER (WHERE s.hit) AS total,
           count(*) FILTER (WHERE s.hit_with_test) AS with_test,
           jsonb_build_object('host', count(*) FILTER (WHERE s.fl_host), 'creator', count(*) FILTER (WHERE s.fl_creator),
                              'local', count(*) FILTER (WHERE s.fl_local), 'explorer', count(*) FILTER (WHERE s.fl_explorer)) AS labels,
           jsonb_build_object('form', count(*) FILTER (WHERE s.fs_form), 'book_a_call', count(*) FILTER (WHERE s.fs_book_a_call),
                              'tool', count(*) FILTER (WHERE s.fs_tool), 'beta', count(*) FILTER (WHERE s.fs_beta),
                              'flow', count(*) FILTER (WHERE s.fs_flow)) AS sources
      FROM s
  )
  SELECT
    COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id', n.id, 'name', n.name, 'email', n.email_key, 'primary_label', n.primary_label, 'labels', to_jsonb(n.labels),
      'sources', to_jsonb(n.sources), 'event_count', n.event_count, 'first_seen_at', n.first_seen_at,
      'last_seen_at', n.last_seen_at,
      'latest', (SELECT jsonb_build_object('source', e.source, 'label', e.label, 'form_id', e.form_id,
                        'form_name', (SELECT fo.name FROM public.forms fo WHERE fo.id = e.form_id),
                        'page_path', e.page_path, 'spot_key', e.summary->>'spot_key', 'utm_source', e.utm_source,
                        'utm_campaign', e.utm_campaign, 'occurred_at', e.occurred_at)
                   FROM public.lead_events e WHERE e.lead_id = n.id ORDER BY e.occurred_at DESC, e.id DESC LIMIT 1),
      'marketing_consent', n.marketing_consent,
      'email_status', public.lead_email_status(n.email_key, n.id),
      'crm', CASE WHEN n.crm_record_id IS NULL THEN NULL ELSE public.lead_crm_json(n.crm_record_id) END,
      'is_test', n.is_test) ORDER BY n.last_seen_at DESC, n.id DESC) FROM numbered n WHERE n.rn <= v_limit), '[]'::jsonb),
    (SELECT jsonb_build_object('last_seen_at', m.last_seen_at, 'id', m.id) FROM numbered m
      WHERE m.rn = v_limit AND (SELECT count(*) FROM numbered) > v_limit),
    c.total, c.with_test, c.labels, c.sources
  INTO v_rows, v_next, v_total, v_with_test, v_flabels, v_fsources
  FROM counts c;

  RETURN jsonb_build_object(
    'rows', v_rows,
    'next', v_next,
    'total', v_total,
    'facets', jsonb_build_object('labels', v_flabels, 'sources', v_fsources),
    'test_hidden', CASE WHEN f ? 'show_test' THEN 0 ELSE v_with_test - v_total END,
    'can', jsonb_build_object('email', public.leads_can_view(), 'export', public.leads_can_export(),
                              'add_to_pipeline', public.is_admin_user() OR COALESCE(public.admin_team_can('crm'), false)),
    'as_of', now());
END;
$fn$;

-- Copied from 20290114084847_issue_4847_m6_automations.sql; #4847 M52: a flow is archived through admin_flow_set_status (it takes the reason and the audit entry).
CREATE OR REPLACE FUNCTION public.admin_form_archive(p_form_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.forms_can_edit() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.forms WHERE id = p_form_id AND kind = 'flow') THEN
    RAISE EXCEPTION 'flow_use_set_status' USING ERRCODE = '22023';
  END IF;
  UPDATE public.forms SET status = 'archived', archived_at = now(), updated_by = auth.uid(), updated_at = now()
   WHERE id = p_form_id AND status <> 'archived';
  IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM public.forms WHERE id = p_form_id) THEN
    RAISE EXCEPTION 'form_not_found' USING ERRCODE = 'P0002';
  END IF;
  -- Its own page closes (the slug stays reserved in history).
  UPDATE public.form_page_slugs SET is_current = false, retired_at = now() WHERE form_id = p_form_id AND is_current;
  -- Its automation pauses (M3; nothing new enters, scheduled sends wait).
  IF to_regclass('public.automations') IS NOT NULL THEN
    UPDATE public.automations SET enabled = false, updated_by = auth.uid(), updated_at = now() WHERE form_id = p_form_id;
  END IF;
  RETURN jsonb_build_object('status', 'archived');
END;
$function$;

-- Copied from 20280712004452_issue_4452_forms_core.sql; #4847 M52: a flow is copied as a draft flow (its steps, design and settings; never its own page).
CREATE OR REPLACE FUNCTION public.admin_form_duplicate(p_form_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_f public.forms;
  v_res jsonb;
  v_draft jsonb;
BEGIN
  IF NOT public.forms_can_edit() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'form_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_f.kind = 'flow' THEN
    v_res := public.admin_flow_create(left(v_f.name, 73) || ' (copy)', v_f.audience, 'Duplicated from ' || v_f.key);
    v_draft := jsonb_set(v_f.draft, '{entry_points}', COALESCE((SELECT jsonb_agg(e) FROM jsonb_array_elements(COALESCE(v_f.draft->'entry_points', '[]'::jsonb)) e
                                                                WHERE e->>'kind' <> 'own_page'), '[]'::jsonb));
    UPDATE public.forms SET draft = v_draft, new_card_owner_rule = v_f.new_card_owner_rule, new_card_owner_email = v_f.new_card_owner_email,
                            watcher_emails = v_f.watcher_emails WHERE id = (v_res->>'id')::uuid;
    RETURN v_res || jsonb_build_object('kind', 'flow');
  END IF;
  v_res := public.admin_form_create(left(v_f.name, 73) || ' (copy)', v_f.audience,
                                    CASE WHEN v_f.template = 'tool' THEN NULL ELSE v_f.template END);
  -- No own page on the copy (a slug belongs to one form).
  v_draft := jsonb_set(v_f.draft, '{own_page}', jsonb_build_object('on', false, 'index', false, 'bg', 'night'));
  UPDATE public.forms SET draft = v_draft WHERE id = (v_res->>'id')::uuid;
  RETURN v_res;
END;
$fn$;

-- Copied from 20290115234847_issue_4847_m44_card_tokens.sql; #4847 M52: the card carries its contact rule, so the sender stops card emails for Do not contact and Warm intro only (gap 19).
CREATE OR REPLACE FUNCTION public.automation_4847_card(p_record uuid, p_pipeline text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    -- #4847 M29: on a host card the title is the person; an automation's "card name" stays the business it talks
    -- about (the business line, else the title), and the person is the contact.
    'id', c.id,
    'name', CASE WHEN c.pipeline = 'hosts' THEN COALESCE(public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name), c.name) ELSE c.name END,
    'contact', CASE WHEN c.pipeline = 'hosts' AND c.person_known THEN c.name ELSE NULLIF(btrim(COALESCE(c.contact, '')), '') END,
    'person_known', c.person_known,
    'contact_rule', c.contact_rule,
    'pipeline', COALESCE(p_pipeline, c.pipeline),
    'label', CASE COALESCE(p_pipeline, c.pipeline) WHEN 'creators' THEN 'creator' ELSE 'host' END,
    'email', (SELECT i.value FROM public.crm_record_identifiers i
               WHERE i.record_id = c.id AND i.kind = 'email' AND i.status = 'ok' ORDER BY i.created_at, i.id LIMIT 1),
    'city', (SELECT s.name FROM public.seeding_cities s WHERE s.id = c.region_id),
    'country', public.crm_4847_card_country(c.id),
    'zone', public.crm_4847_card_zone(c.id),
    'icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = COALESCE(p_pipeline, c.pipeline) AND i.is_main),
    'grade', x.grade, 'stage', x.stage, 'parked', x.parked_until IS NOT NULL,
    'paused_until', x.sequences_paused_until,
    'owner_email', o.owner_email,
    'owner_name', CASE WHEN o.owner_email IS NOT NULL THEN public.ops_name(o.owner_email) END,
    'consent', EXISTS (SELECT 1 FROM public.form_submissions s WHERE s.crm_record_id = c.id AND s.marketing_consent AND NOT s.is_test)
               OR EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                           WHERE d.record_id = c.id AND k.marketing_consent),
    -- #4847 M44: the token values (crm_4847_card_tokens; the sender is the card's main owner).
    'tokens', public.crm_4847_card_tokens(c.id, COALESCE(p_pipeline, c.pipeline), NULL, o.owner_email)->'values')
    FROM public.crm_records c
    LEFT JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = COALESCE(p_pipeline, c.pipeline)
    LEFT JOIN LATERAL (SELECT ow.owner_email FROM public.crm_record_owners ow
                        WHERE ow.record_id = c.id AND COALESCE(ow.pipeline, c.pipeline) = COALESCE(p_pipeline, c.pipeline) AND ow.is_main
                        LIMIT 1) o ON true
   WHERE c.id = p_record AND c.deleted_at IS NULL
$function$;

-- Copied from 20290114104847_issue_4847_m13_qualified_leads.sql; #4847 M52: a Google gbraid or wbraid counts as a click too.
CREATE OR REPLACE FUNCTION public.crm_4847_ad_subject(p_record uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT x FROM (
    SELECT jsonb_build_object('subject_id', 'form:' || s.id::text, 'gclid', m.gclid, 'source', 'form') AS x, s.created_at AS at
      FROM public.form_submissions s
      JOIN public.ad_match_contexts m ON m.subject_type = 'lead' AND m.subject_id = 'form:' || s.id::text
     WHERE s.crm_record_id = p_record AND NOT COALESCE(s.is_test, false)
       AND NOT m.ad_tracking_opt_out
       AND COALESCE(m.click_id, m.fbc, m.fbp, m.ttp, m.scid, m.gclid, m.gbraid, m.wbraid) IS NOT NULL
    UNION ALL
    SELECT jsonb_build_object('subject_id', b.id::text, 'gclid', m.gclid, 'source', 'booking'), b.created_at
      FROM public.crm_record_demos d
      JOIN public.book_call_leads b ON b.id = d.booking_id
      JOIN public.ad_match_contexts m ON m.subject_type = 'lead' AND m.subject_id = b.id::text
     WHERE d.record_id = p_record
       AND NOT m.ad_tracking_opt_out
       AND COALESCE(m.click_id, m.fbc, m.fbp, m.ttp, m.scid, m.gclid, m.gbraid, m.wbraid) IS NOT NULL
  ) q
  ORDER BY q.at DESC
  LIMIT 1
$$;

COMMIT;
