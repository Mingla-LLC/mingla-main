-- #4847 M14 (P5, Spec 8/8 §10): the ICP doors table, forms round robin on the lead rotation,
-- and the website scheduler's questions step (S19.14 to S19.17, SC-29).
--
--   1. crm_icp_doors: which ICP each door value lands on (the form router's `icp` answer,
--      a creator form, the scheduler's booking ICP). It replaces the lists that were
--      written in code (forms_route_submission, crm_4571_booking_icp, crm_icp_users), so an
--      ICP can be retired once no door points at it (the P1 report's note 3).
--   2. forms_route_submission: the ICP from the doors table; round robin reads the
--      country's lead rotation (crm_rotation_next), so paused people are skipped and a lead
--      with no country waits in Up for grabs (Q4). form_owner_rotation is no longer written.
--   3. scheduler_qualify(...): the scheduler's questions step. It asks only the rubric
--      questions the card (found from the form submission) has not answered, scores the
--      answers on the ICP's live rubric and answers WHERE TO GO, never the grade: A and B
--      get their grade's scheduler (S37: 30-minute and 20-minute demos), C gets the
--      walkthrough page and a 15-minute "Talk to someone anyway" scheduler. Service role
--      only: growth-tools-book's `qualify` action calls it.
--   4. book_call_leads.qualify_answers + a trigger on crm_record_demos: when the booking's
--      card is linked, its answers are saved on the card as scheduler answers (the card is
--      graded by the server, the same way as a form or a call).
--
-- Rollback: restore forms_route_submission, crm_4571_booking_icp and crm_icp_users from
-- 20280712004452 / 20281130044571 / 20290114024847; DROP the trigger crm_4847_demo_answers,
-- the functions crm_4847_door_icp, crm_4847_submission_country, scheduler_qualify,
-- crm_4847_demo_answers; DROP TABLE crm_icp_doors; ALTER TABLE book_call_leads DROP COLUMN
-- qualify_answers.
--
-- MINGLA-INVARIANT: I-ICP-DOORS-IN-TABLE | issue #4847 | no ICP list is written in a routing function / issue_4847_p5_doors_scheduler.implementor.pg17.test.sql
-- MINGLA-INVARIANT: I-SCHEDULER-NEVER-SHOWS-GRADE | issue #4847 | scheduler_qualify returns a destination, never a grade or a score / issue_4847_p5_doors_scheduler.implementor.pg17.test.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. Doors.
CREATE TABLE public.crm_icp_doors (
  door       text NOT NULL CHECK (door IN ('form_icp','form_creator','booking_icp')),
  value      text NOT NULL CHECK (value ~ '^[a-z*][a-z0-9_]{0,39}$'),
  pipeline   text NOT NULL CHECK (pipeline IN ('hosts','creators')),
  icp        text NOT NULL,
  updated_by text NOT NULL DEFAULT 'system',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (door, value),
  FOREIGN KEY (pipeline, icp) REFERENCES public.crm_icps(pipeline, id)
);
ALTER TABLE public.crm_icp_doors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_icp_doors FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_icp_doors TO service_role;
COMMENT ON TABLE public.crm_icp_doors IS
  '#4847 M14: which ICP a form answer, a creator form or a scheduler booking ICP lands on. value * is the door''s default.';

-- The same mapping the code held (forms_route_submission, crm_4571_booking_icp), now rows.
INSERT INTO public.crm_icp_doors (door, value, pipeline, icp)
SELECT d.door, d.value, d.pipeline, d.icp
  FROM (VALUES
    ('form_icp', 'restaurant_bar', 'hosts', 'restaurant_bar'),
    ('form_icp', 'venue_gallery', 'hosts', 'venue_gallery'),
    ('form_icp', 'event_organizer', 'hosts', 'event_organizer'),
    ('form_icp', 'trip_stay_host', 'hosts', 'trip_stay_host'),
    ('form_icp', 'partner_org', 'hosts', 'partner_org'),
    ('form_icp', '*', 'hosts', 'community_host'),
    ('form_creator', '*', 'creators', 'ugc_one_off'),
    ('booking_icp', 'restaurants', 'hosts', 'restaurant_bar'),
    ('booking_icp', 'events', 'hosts', 'event_organizer'),
    ('booking_icp', 'trips', 'hosts', 'trip_stay_host'),
    ('booking_icp', 'hotels', 'hosts', 'trip_stay_host'),
    ('booking_icp', 'experiences', 'hosts', 'experience_host'),
    ('booking_icp', 'art', 'hosts', 'venue_gallery'),
    ('booking_icp', 'play', 'hosts', 'venue_gallery')
  ) AS d(door, value, pipeline, icp)
 WHERE EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = d.pipeline AND i.id = d.icp);

CREATE FUNCTION public.crm_4847_door_icp(p_door text, p_value text, p_pipeline text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.icp FROM public.crm_icp_doors d
    JOIN public.crm_icps i ON i.pipeline = d.pipeline AND i.id = d.icp AND i.retired_at IS NULL
   WHERE d.door = p_door AND d.pipeline = p_pipeline AND d.value IN (COALESCE(p_value, ''), '*')
   ORDER BY (d.value = '*')
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.crm_4847_door_icp(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_door_icp(text, text, text) TO service_role;

-- The scheduler's booking ICP, now read from the doors (NULL when it does not say).
CREATE OR REPLACE FUNCTION public.crm_4571_booking_icp(p_icp text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.icp FROM public.crm_icp_doors d
    JOIN public.crm_icps i ON i.pipeline = d.pipeline AND i.id = d.icp AND i.retired_at IS NULL
   WHERE d.door = 'booking_icp' AND d.value = p_icp
$$;
REVOKE EXECUTE ON FUNCTION public.crm_4571_booking_icp(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4571_booking_icp(text) TO service_role;

-- Who still points at an ICP: live forms (as before) and every door row.
CREATE OR REPLACE FUNCTION public.crm_icp_users(p_pipeline text, p_id text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(u.name ORDER BY u.ord, u.name), ARRAY[]::text[]) FROM (
    SELECT 1 AS ord, format('the form %s', f.name) AS name
      FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id
     WHERE f.status = 'live'
       AND jsonb_path_exists(v.definition, 'strict $.**.icp ? (@ == $x)', jsonb_build_object('x', p_id))
    UNION ALL
    SELECT 2, CASE d.door WHEN 'booking_icp' THEN format('the scheduler (booking %s)', d.value)
                          ELSE format('the form-to-pipeline router (%s)', CASE WHEN d.value = '*' THEN 'every other answer' ELSE d.value END) END
      FROM public.crm_icp_doors d WHERE d.pipeline = p_pipeline AND d.icp = p_id
  ) u
$$;
REVOKE ALL ON FUNCTION public.crm_icp_users(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_icp_users(text, text) TO service_role;

-- 2. A submission's country: its phone's country, else a Nigeria or US time zone.
CREATE FUNCTION public.crm_4847_submission_country(p_s public.form_submissions) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_s.phone_country IN ('NG','US') THEN p_s.phone_country
    WHEN p_s.phone_e164 LIKE '+234%' THEN 'NG'
    WHEN p_s.phone_e164 LIKE '+1%' THEN 'US'
    WHEN p_s.time_zone = 'Africa/Lagos' THEN 'NG'
    WHEN p_s.time_zone LIKE 'America/%' THEN 'US'
    ELSE NULL END
$$;
REVOKE ALL ON FUNCTION public.crm_4847_submission_country(public.form_submissions) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_submission_country(public.form_submissions) TO service_role;

-- Copied from 20280712004452_issue_4452_forms_core.sql; #4847 M14 changes only the round robin
-- (the lead rotation) and the ICP (the doors table).
CREATE OR REPLACE FUNCTION public.forms_route_submission(p_submission_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_s public.form_submissions;
  v_f public.forms;
  v_def jsonb;
  v_card jsonb;
  v_pipeline text;
  v_owners jsonb := '[]'::jsonb;
  v_owner jsonb;
  v_pick text;
  v_fields jsonb;
  v_res jsonb;
  v_rec uuid;
  v_status text;
  v_icp text;
  v_idents jsonb;
BEGIN
  SELECT * INTO v_s FROM public.form_submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'submission_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_f FROM public.forms WHERE id = v_s.form_id;
  SELECT definition INTO v_def FROM public.form_versions WHERE id = v_s.form_version_id;
  v_card := v_def->'routing'->'card';
  IF v_s.is_test OR v_card->'on' IS DISTINCT FROM 'true'::jsonb THEN
    UPDATE public.form_submissions SET routing_status = 'lead_only', updated_at = now() WHERE id = p_submission_id;
    RETURN jsonb_build_object('routing_status', 'lead_only');
  END IF;
  v_pipeline := v_card->>'pipeline';
  v_owner := v_def->'routing'->'owner';
  IF v_owner->>'mode' = 'person' THEN
    v_owners := jsonb_build_array(lower(v_owner->'emails'->>0));
  ELSIF v_owner->>'mode' = 'round_robin' THEN
    -- #4847 M14: round robin reads the country's lead rotation (S38, the P2 rotation): paused
    -- people are skipped and two leads in one second go to two people. No country (no
    -- phone country and no Nigeria or US time zone): no owner, the card waits in Up for grabs (Q4).
    v_pick := public.crm_rotation_next(public.crm_4847_submission_country(v_s), false);
    v_owners := CASE WHEN v_pick IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_pick) END;
  END IF;
  -- #4847 M14: the ICP comes from the doors table (crm_icp_doors), not a list in code.
  v_icp := public.crm_4847_door_icp(CASE WHEN v_pipeline = 'creators' THEN 'form_creator' ELSE 'form_icp' END,
                                    COALESCE(v_s.answers->>'icp', ''), v_pipeline);
  v_idents := jsonb_build_array(jsonb_build_object('kind', 'email', 'value', v_s.email));
  IF v_s.phone_e164 IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_object('kind', 'phone', 'value', v_s.phone_e164);
  END IF;
  v_fields := jsonb_build_object(
    'name', COALESCE(v_s.name, split_part(v_s.email, '@', 1)),
    'contact', v_s.email, 'channel', 'email',
    'source', 'inbound',
    'icp', v_icp, 'identifiers', v_idents, 'owners', v_owners);
  BEGIN
    v_res := public.crm_record_create_core(v_pipeline, v_fields, 'forms@usemingla.com', left('form-' || v_f.key, 40));
    IF v_res->>'status' = 'created' THEN
      v_rec := (v_res->'record'->>'id')::uuid;
      v_status := 'routed';
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || v_f.key, 40),
              left(format('Came from the form ''%s'' on %s', v_f.name, v_s.page_path), 4000), now(), now());
    ELSE
      v_rec := (v_res->'existing'->>'id')::uuid;
      v_status := 'noted_existing';
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || v_f.key, 40),
              left(format('Sent the form ''%s'' from %s', v_f.name, v_s.page_path), 4000), now(), now());
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- The submission still stands; staff can Add to pipeline from Leads.
    RAISE WARNING '[forms_route_submission] failed sub=% sqlstate=%', p_submission_id, SQLSTATE;
    UPDATE public.form_submissions SET routing_status = 'failed', updated_at = now() WHERE id = p_submission_id;
    RETURN jsonb_build_object('routing_status', 'failed');
  END;
  UPDATE public.form_submissions SET routing_status = v_status, crm_record_id = v_rec, updated_at = now()
   WHERE id = p_submission_id;
  -- A1.3: link the person's lead to the card (M5), unless it is already linked.
  IF to_regclass('public.leads') IS NOT NULL THEN
    UPDATE public.leads SET crm_record_id = v_rec, crm_pipeline = v_pipeline, updated_at = now()
     WHERE email_key = v_s.email AND crm_record_id IS NULL;
  END IF;
  RETURN jsonb_build_object('routing_status', v_status, 'crm_record_id', v_rec);
END;
$fn$;
REVOKE ALL ON FUNCTION public.forms_route_submission(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_route_submission(uuid) TO service_role;

-- 3. The scheduler's questions step.
CREATE FUNCTION public.scheduler_qualify(p_booking_icp text, p_answers jsonb, p_form_submission uuid DEFAULT NULL,
                                         p_country text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_icp text; rb public.grading_rubrics; v_version uuid; v_rec uuid; v_known jsonb := '{}'::jsonb;
        v_all jsonb; v_ask jsonb; v_country text; v_score jsonb; v_act jsonb; v_talk jsonb;
BEGIN
  v_icp := public.crm_4571_booking_icp(p_booking_icp);
  IF v_icp IS NULL THEN
    RETURN jsonb_build_object('questions', '[]'::jsonb, 'next', jsonb_build_object('kind', 'slots'));   -- no ICP: the page's own scheduler
  END IF;
  SELECT * INTO rb FROM public.grading_rubrics r WHERE r.pipeline = 'hosts' AND r.icp = v_icp;
  v_version := rb.live_version_id;
  IF v_version IS NULL THEN
    RETURN jsonb_build_object('questions', '[]'::jsonb, 'next', jsonb_build_object('kind', 'slots'));
  END IF;
  -- Came from a form: the card's answers carry over, so only what is missing is asked.
  IF p_form_submission IS NOT NULL THEN
    SELECT s.crm_record_id INTO v_rec FROM public.form_submissions s WHERE s.id = p_form_submission;
    IF v_rec IS NOT NULL THEN
      SELECT COALESCE(jsonb_object_agg(q.key, a.answer_key), '{}'::jsonb) INTO v_known
        FROM public.crm_grade_answers a JOIN public.grading_questions q ON q.id = a.question_id
       WHERE a.record_id = v_rec AND a.pipeline = 'hosts' AND a.confirmed
         AND (a.expires_at IS NULL OR a.expires_at > now());
    END IF;
  END IF;
  v_all := public.grading_4847_version_json(v_version)->'questions';
  -- Only real answers to this rubric's questions count; anything else is asked again.
  SELECT v_known || COALESCE(jsonb_object_agg(x.key, x.value), '{}'::jsonb) INTO v_known
    FROM jsonb_each(CASE WHEN jsonb_typeof(p_answers) = 'object' THEN p_answers ELSE '{}'::jsonb END) x
   WHERE jsonb_typeof(x.value) = 'string'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_all) e, jsonb_array_elements(e->'answers') a
                  WHERE e->>'key' = x.key AND a->>'key' = x.value #>> '{}');
  v_country := CASE WHEN p_country IN ('NG','US') THEN p_country ELSE 'NG' END;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', e->>'key', 'wording', e->>'form_wording',
           'answers', (SELECT jsonb_agg(jsonb_build_object('key', a->>'key',
                         'label', COALESCE(CASE v_country WHEN 'US' THEN a->>'us_band' ELSE a->>'ng_band' END, a->>'label'))
                         ORDER BY o) FROM jsonb_array_elements(e->'answers') WITH ORDINALITY x(a, o)))
           ORDER BY (e->>'order')::integer), '[]'::jsonb)
    INTO v_ask
    FROM jsonb_array_elements(v_all) e
   WHERE NOT (v_known ? (e->>'key'));
  IF jsonb_array_length(v_ask) > 0 THEN
    RETURN jsonb_build_object('questions', v_ask, 'next', NULL);
  END IF;
  v_score := public.grading_score(v_known, v_version);
  IF v_score->>'grade' IS NULL THEN
    RETURN jsonb_build_object('questions', '[]'::jsonb, 'next', jsonb_build_object('kind', 'slots'));
  END IF;
  SELECT x.grade_actions->(v_score->>'grade') INTO v_act FROM public.grading_rubric_versions x WHERE x.id = v_version;
  IF v_score->>'grade' IN ('A','B') THEN
    RETURN jsonb_build_object('questions', '[]'::jsonb, 'answers', v_known,
      'next', jsonb_build_object('kind', 'slots', 'scheduler_key', CASE WHEN v_act->'dest'->>'kind' = 'scheduler' THEN v_act->'dest'->>'scheduler_key' END));
  END IF;
  -- C: the walkthrough, Start free and a small 15-minute "Talk to someone anyway" (Q13).
  SELECT x.grade_actions->'C'->'talk' INTO v_talk FROM public.grading_rubric_versions x WHERE x.id = v_version;
  RETURN jsonb_build_object('questions', '[]'::jsonb, 'answers', v_known,
    'next', jsonb_build_object('kind', 'walkthrough',
      'url', CASE WHEN v_act->'dest'->>'kind' = 'page' THEN v_act->'dest'->>'url' ELSE 'https://usemingla.com/start' END,
      'talk_scheduler_key', COALESCE(CASE WHEN v_act->'dest'->>'kind' = 'scheduler' THEN v_act->'dest'->>'scheduler_key' END, 'host-talk-15')));
END;
$$;
REVOKE ALL ON FUNCTION public.scheduler_qualify(text, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scheduler_qualify(text, jsonb, uuid, text) TO service_role;

-- 4. The booking keeps the answers; its card gets them once linked.
ALTER TABLE public.book_call_leads ADD COLUMN qualify_answers jsonb
  CHECK (qualify_answers IS NULL OR (jsonb_typeof(qualify_answers) = 'object' AND octet_length(qualify_answers::text) <= 2000));

CREATE FUNCTION public.crm_4847_demo_answers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_answers jsonb; v_pipe text;
BEGIN
  SELECT b.qualify_answers INTO v_answers FROM public.book_call_leads b WHERE b.id = NEW.booking_id;
  IF v_answers IS NULL OR v_answers = '{}'::jsonb THEN RETURN NULL; END IF;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.crm_record_pipelines p WHERE p.record_id = NEW.record_id AND p.pipeline = 'hosts')
              THEN 'hosts' END INTO v_pipe;
  IF v_pipe IS NULL THEN RETURN NULL; END IF;
  BEGIN
    PERFORM public.crm_4847_answers_save_core(NEW.record_id, v_pipe, v_answers, 'scheduler', NULL, 'scheduler@usemingla.com', 'scheduler');
  EXCEPTION WHEN OTHERS THEN
    -- The link stands; a stale or retired answer is left for the owner to ask again.
    RAISE WARNING '[crm_4847_demo_answers] answers not saved booking=% sqlstate=%', NEW.booking_id, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_demo_answers() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_demo_answers AFTER INSERT ON public.crm_record_demos
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_demo_answers();

COMMIT;
