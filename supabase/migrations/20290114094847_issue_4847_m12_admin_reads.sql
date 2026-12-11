-- #4847 P4 (Spec 8/8 §10): the reads and small writes the rebuilt Admin Work
-- screens need. No new table; one new column (outreach_person_settings.weekly_call_target).
--
--   1. crm_board_list(pipeline)          Pipeline board rows, one per card in that pipeline: its stage
--                                        there (a legacy stage sits in its shown_in column with Needs
--                                        review), grade, parked, owners of THAT pipeline (main first),
--                                        ICPs, source, due, last note, and its stage in the other pipeline (S3, S33.2).
--   2. crm_move_preview(record, pipeline, to)
--                                        Before a move: the proof still missing, and the automations the
--                                        move starts, in words ("What we need (email in 1 hour)") (S24.2, S24.6).
--   3. crm_calls_list(scope, owner, country)
--                                        The widened Calls queue: every open unparked card, all stages until
--                                        Lost, no date = today; Place pool new, Win-back, At risk; weekly
--                                        progress against the caller's target (S4).
--   4. crm_place_pool_load / crm_winback Add from place pool and Bring back Lost, each with a dry run that
--                                        gives the exact counts the sheet shows (S4.7, S4.8, S4.12).
--   5. crm_record_pick_up / crm_record_assign / crm_owner_loads
--                                        Up for grabs: Pick up (you own it; a demo's taker too) and Assign
--                                        (a Messages notification), with each person's open load (S15.3-S15.6).
--   6. crm_stages_admin(pipeline)        Work › Settings › Stages: every stage with its cards now, the
--                                        automations that start on it and the saved versions (S35).
--   7. outreach_call_target_set          The weekly call target the Calls progress reads (S4.1).
--   8. Owners per pipeline in the older card readers (crm_record_json, crm_record_lite_json,
--      crm_4571_records_json, ops_host_json): a card's owners are those of its home pipeline only.
--   9. team_agent_call record_reply: a reply never moves a card (S24.1); it is logged and the card stays.
--
-- Rollback: DROP the functions in 1-7; ALTER TABLE outreach_person_settings DROP COLUMN weekly_call_target;
-- restore 8 and 9 from 20290114084847 / 20281130074571 / 20290104014794 (the bodies they patch).
--
-- MINGLA-INVARIANT: crm-reply-never-moves | #4847 | team_agent_call record_reply branch | issue_4847_p4_admin.implementor.pg17.test.sql
-- MINGLA-INVARIANT: crm-owners-per-pipeline | #4847 | crm_record_json and siblings read the home pipeline's owners | same test

ALTER TABLE public.outreach_person_settings
  ADD COLUMN IF NOT EXISTS weekly_call_target smallint NOT NULL DEFAULT 60 CHECK (weekly_call_target BETWEEN 1 AND 1000);

-- ---------------------------------------------------------------------------
-- 1. Pipeline board rows
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_board_list(p_pipeline text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_rows jsonb; v_total integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_pipeline IS NULL OR p_pipeline NOT IN ('hosts', 'creators') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts or creators.' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_total
    FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
   WHERE x.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.archived_at IS NULL;
  SELECT COALESCE(jsonb_agg(q.j ORDER BY q.updated_at DESC, q.id), '[]'::jsonb) INTO v_rows FROM (
    SELECT c.id, c.updated_at, jsonb_build_object(
      'id', c.id, 'name', c.name, 'pipeline', p_pipeline, 'home', x.is_home,
      'stage', x.stage,
      'column', COALESCE(st.shown_in, x.stage),
      'stage_label', st.label,
      'legacy', st.status = 'legacy',
      'stage_reason', x.stage_reason,
      'review_state', x.review_state, 'legacy_stage', x.legacy_stage,
      'grade', x.grade, 'grade_source', x.grade_source, 'score', x.score,
      'parked_until', x.parked_until, 'parked_reason', x.parked_reason,
      'call_tries', x.call_tries,
      'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', o.owner_email, 'name', public.ops_name(o.owner_email), 'main', o.is_main)
                                           ORDER BY o.is_main DESC, o.added_at, o.owner_email)
                            FROM public.crm_record_owners o
                           WHERE o.record_id = c.id AND COALESCE(o.pipeline, c.pipeline) = p_pipeline), '[]'::jsonb),
      'icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = p_pipeline AND i.is_main),
      'icps', COALESCE((SELECT jsonb_agg(i.icp ORDER BY i.is_main DESC, i.icp) FROM public.crm_record_icps i
                         WHERE i.record_id = c.id AND i.pipeline = p_pipeline), '[]'::jsonb),
      'region_id', c.region_id,
      'city', s.name, 'country', s.country_code,
      'source', c.source,
      'due_on', c.due_on, 'next_action', c.next_action,
      'contact_rule', c.contact_rule,
      'brand_id', c.brand_id,
      'last', (SELECT jsonb_build_object('at', a.occurred_at, 'kind', a.kind, 'body', left(COALESCE(a.body, ''), 140),
                                         'by', public.ops_name(a.actor_email), 'outcome', a.call_outcome, 'channel', a.channel)
                 FROM public.crm_activity a WHERE a.record_id = c.id AND a.kind IN ('touch', 'note', 'stage_move')
                ORDER BY a.occurred_at DESC, a.created_at DESC LIMIT 1),
      'other', COALESCE((SELECT jsonb_agg(jsonb_build_object('pipeline', y.pipeline, 'stage', y.stage,
                                                             'stage_label', public.crm_stage_def(y.pipeline, y.stage)->>'label'))
                           FROM public.crm_record_pipelines y WHERE y.record_id = c.id AND y.pipeline <> p_pipeline), '[]'::jsonb),
      'updated_at', c.updated_at) AS j
      FROM public.crm_record_pipelines x
      JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
      LEFT JOIN public.crm_stages st ON st.pipeline = p_pipeline AND st.id = x.stage
      LEFT JOIN public.seeding_cities s ON s.id = c.region_id
     WHERE x.pipeline = p_pipeline
     ORDER BY c.updated_at DESC, c.id
     LIMIT 5000) q;
  RETURN jsonb_build_object('pipeline', p_pipeline, 'records', v_rows, 'total', v_total, 'truncated', v_total > 5000,
                            'today', public.ops_today(NULL));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_board_list(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_board_list(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. What a move needs and what it starts
-- ---------------------------------------------------------------------------
-- "email in 1 hour", "WhatsApp task now": the first thing an automation does.
CREATE FUNCTION public.crm_4847_flow_first(p_flow jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE s jsonb; v_wait integer := 0; v_unit text; v_n integer; v_what text;
BEGIN
  FOR s IN SELECT e FROM jsonb_array_elements(COALESCE(p_flow->'steps', '[]'::jsonb)) e LOOP
    IF s->>'type' = 'wait' THEN
      v_n := COALESCE((s->>'n')::integer, 1);
      v_unit := COALESCE(s->>'unit', 'hours');
      v_wait := v_wait + v_n * CASE v_unit WHEN 'minutes' THEN 1 WHEN 'hours' THEN 60 WHEN 'days' THEN 1440 ELSE 60 END;
      CONTINUE;
    END IF;
    v_what := CASE s->>'type' WHEN 'email' THEN 'email' WHEN 'task' THEN 'task for the owner' ELSE COALESCE(s->>'type', 'step') END;
    RETURN v_what || CASE
      WHEN v_wait = 0 THEN ' now'
      WHEN v_wait < 60 THEN format(' in %s minutes', v_wait)
      WHEN v_wait < 1440 THEN format(' in %s %s', v_wait / 60, CASE WHEN v_wait / 60 = 1 THEN 'hour' ELSE 'hours' END)
      ELSE format(' in %s %s', v_wait / 1440, CASE WHEN v_wait / 1440 = 1 THEN 'day' ELSE 'days' END) END;
  END LOOP;
  RETURN 'nothing to send yet';
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_flow_first(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_flow_first(jsonb) TO service_role;

CREATE FUNCTION public.crm_move_preview(p_record uuid, p_pipeline text, p_to text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; v_pipe text; v_from text; v_to jsonb; v_missing text; v_card jsonb; v_starts jsonb := '[]'::jsonb; a record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record AND c.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That card is not here any more.' USING ERRCODE = 'P0002'; END IF;
  v_pipe := COALESCE(p_pipeline, r.pipeline);
  SELECT x.stage INTO v_from FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = v_pipe;
  IF v_from IS NULL THEN RAISE EXCEPTION 'not_in_pipeline: This card is not in that pipeline.' USING ERRCODE = '22023'; END IF;
  v_to := public.crm_stage_def(v_pipe, p_to);
  IF v_to IS NULL THEN RAISE EXCEPTION 'invalid_stage: Pick a stage of this pipeline.' USING ERRCODE = '22023'; END IF;
  v_missing := public.crm_stage_proof_missing(p_record, v_pipe, v_from, p_to);
  v_card := public.automation_4847_card(p_record, v_pipe);
  FOR a IN SELECT x.id, x.name, fv.flow FROM public.automations x
             JOIN public.form_automation_versions fv ON fv.automation_id = x.id AND fv.version = x.live_version
            WHERE x.enabled AND x.live_version IS NOT NULL AND x.origin IN ('pipeline', 'grading')
              AND public.automation_4847_matches(x, 'stage_entered', v_pipe, jsonb_build_object('stage', p_to), v_card)
            ORDER BY x.name, x.id LOOP
    v_starts := v_starts || jsonb_build_array(jsonb_build_object('id', a.id, 'name', a.name, 'first', public.crm_4847_flow_first(a.flow)));
  END LOOP;
  RETURN jsonb_build_object(
    'record_id', p_record, 'pipeline', v_pipe, 'from', v_from, 'to', p_to, 'to_label', v_to->>'label',
    'terminal', COALESCE((v_to->>'terminal')::boolean, false),
    'proof_missing', v_missing,
    'proof_words', CASE WHEN v_missing IS NOT NULL THEN public.crm_4847_proof_words(v_missing) END,
    'starts', v_starts);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_move_preview(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_move_preview(uuid, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The widened Calls queue
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_calls_list(p_scope text DEFAULT 'mine', p_owner text DEFAULT NULL, p_country text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_scope text := COALESCE(p_scope, 'mine'); v_who text; v_today date; v_monday date; v_zone text;
        v_sections jsonb := '[]'::jsonb; v_done integer; v_target integer; v_country text := upper(NULLIF(btrim(COALESCE(p_country, '')), ''));
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_scope NOT IN ('mine', 'person', 'team') THEN
    RAISE EXCEPTION 'invalid_scope: Show mine, a person''s or the team''s.' USING ERRCODE = '22023';
  END IF;
  v_who := CASE v_scope WHEN 'mine' THEN v.actor_email WHEN 'person' THEN lower(btrim(COALESCE(p_owner, ''))) END;
  IF v_scope = 'person' AND v_who = '' THEN RAISE EXCEPTION 'invalid_owner: Pick the person.' USING ERRCODE = '22023'; END IF;
  SELECT s.time_zone, s.weekly_call_target INTO v_zone, v_target FROM public.outreach_person_settings s WHERE s.email = COALESCE(v_who, v.actor_email);
  v_zone := COALESCE(v_zone, 'Africa/Lagos'); v_target := COALESCE(v_target, 60);
  v_today := (now() AT TIME ZONE v_zone)::date;
  v_monday := v_today - (extract(isodow FROM v_today)::integer - 1);

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.w4847_calls (section text, j jsonb, ord date, nm text) ON COMMIT DROP;
  TRUNCATE pg_temp.w4847_calls;
  INSERT INTO pg_temp.w4847_calls
  SELECT sec.k,
         public.crm_4847_row(c.id, x.pipeline) || jsonb_build_object(
           'due_on', COALESCE(c.due_on, v_today), 'no_date', c.due_on IS NULL, 'tries', x.call_tries,
           'country', s.country_code, 'next_action', c.next_action,
           'phone', (SELECT i.value FROM public.crm_record_identifiers i WHERE i.record_id = c.id AND i.kind = 'phone' ORDER BY i.created_at LIMIT 1),
           'last', (SELECT jsonb_build_object('at', a.occurred_at, 'outcome', a.call_outcome, 'channel', a.channel, 'by', public.ops_name(a.actor_email))
                      FROM public.crm_activity a WHERE a.record_id = c.id AND a.kind = 'touch' ORDER BY a.occurred_at DESC LIMIT 1),
           'section', sec.k),
         COALESCE(c.due_on, v_today), lower(c.name)
    FROM public.crm_record_pipelines x
    JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
    LEFT JOIN public.seeding_cities s ON s.id = c.region_id
    CROSS JOIN LATERAL (SELECT CASE
        WHEN x.pipeline = 'hosts' AND x.stage IN ('live', 'selling') AND c.brand_id IS NOT NULL
             AND ((x.stage = 'live' AND c.went_live_at <= now() - interval '7 days'
                   AND NOT EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
                                    WHERE e.brand_id = c.brand_id AND o.payment_status IN ('paid', 'partial_refund')))
               OR (x.stage = 'selling' AND NOT EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
                                    WHERE e.brand_id = c.brand_id AND o.payment_status IN ('paid', 'partial_refund')
                                      AND o.created_at >= now() - interval '60 days'))) THEN 'at_risk'
        WHEN c.source = 'place_pool' AND x.joined_at >= (v_monday::timestamp AT TIME ZONE v_zone) AND x.stage = 'prospect' THEN 'place_pool'
        WHEN c.source = 'winback' AND x.stage IN ('prospect', 'contacted') THEN 'winback'
        WHEN COALESCE(c.due_on, v_today) <= v_today THEN 'due_today'
        END AS k) sec
   WHERE x.is_home AND x.stage NOT IN ('lost', 'passed') AND x.parked_until IS NULL
     AND x.review_state IS DISTINCT FROM 'needs_review'
     AND c.contact_rule IS DISTINCT FROM 'do_not_contact'
     AND sec.k IS NOT NULL
     AND (v_country IS NULL OR s.country_code = v_country)
     AND (v_who IS NULL OR EXISTS (SELECT 1 FROM public.crm_record_owners o
                                   WHERE o.record_id = c.id AND COALESCE(o.pipeline, c.pipeline) = x.pipeline AND o.owner_email = v_who));

  SELECT count(*) INTO v_done FROM public.crm_activity a
   WHERE a.kind = 'touch' AND a.channel = 'phone' AND a.direction = 'outbound'
     AND a.occurred_at >= (v_monday::timestamp AT TIME ZONE v_zone)
     AND (v_who IS NULL OR a.actor_email = v_who);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', k.k, 'title', k.t,
           'count', (SELECT count(*) FROM pg_temp.w4847_calls c WHERE c.section = k.k),
           'items', COALESCE((SELECT jsonb_agg(z.j ORDER BY z.ord, z.nm) FROM (SELECT * FROM pg_temp.w4847_calls c WHERE c.section = k.k
                                ORDER BY c.ord, c.nm LIMIT 200) z), '[]'::jsonb)) ORDER BY k.o), '[]'::jsonb)
    INTO v_sections
    FROM (VALUES ('due_today', 'Due today', 1), ('place_pool', 'Place pool, new', 2), ('winback', 'Win-back', 3), ('at_risk', 'Live not selling, at risk', 4)) k(k, t, o);

  RETURN jsonb_build_object('today', v_today, 'time_zone', v_zone, 'scope', v_scope, 'owner', v_who,
                            'week', jsonb_build_object('done', v_done, 'target', v_target, 'from', v_monday),
                            'sections', v_sections);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_calls_list(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_calls_list(text, text, text) TO authenticated, service_role;

CREATE FUNCTION public.outreach_call_target_set(p_email text, p_target integer, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_email text := lower(btrim(COALESCE(p_email, ''))); v_old integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v.via IS NOT NULL THEN RAISE EXCEPTION 'people_only: Only a person can change a call target.' USING ERRCODE = '42501'; END IF;
  v_reason := public.crm_4847_reason(p_reason);
  IF p_target IS NULL OR p_target NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'invalid_target: A weekly target is 1 to 1000 calls.' USING ERRCODE = '22023';
  END IF;
  SELECT weekly_call_target INTO v_old FROM public.outreach_person_settings WHERE email = v_email;
  INSERT INTO public.outreach_person_settings (email, weekly_call_target, updated_by) VALUES (v_email, p_target, v.actor_email)
  ON CONFLICT (email) DO UPDATE SET weekly_call_target = EXCLUDED.weekly_call_target, updated_at = now(), updated_by = v.actor_email;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.call_target_set', 'outreach_person', v_email,
    jsonb_build_object('before', v_old, 'after', p_target), v_reason);
  RETURN jsonb_build_object('email', v_email, 'weekly_call_target', p_target);
END;
$$;
REVOKE ALL ON FUNCTION public.outreach_call_target_set(text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outreach_call_target_set(text, integer, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Add from place pool, Bring back Lost
-- ---------------------------------------------------------------------------
-- A place's score is its best signal score (place_scores). Places already on a
-- card, inactive or without a phone are never offered.
CREATE FUNCTION public.crm_place_pool_load(p_city uuid, p_min_score numeric, p_n integer, p_reason text, p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_cities jsonb; v_avail integer; v_at integer; v_n integer := LEAST(GREATEST(COALESCE(p_n, 0), 0), 200);
        p record; v_res jsonb; v_added integer := 0; v_dupes integer := 0; v_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.w4847_pool (place_id uuid, city_id uuid, name text, phone text, score numeric) ON COMMIT DROP;
  TRUNCATE pg_temp.w4847_pool;
  INSERT INTO pg_temp.w4847_pool
  SELECT pp.id, pp.city_id, pp.name, pp.national_phone_number,
         COALESCE((SELECT max(ps.score) FROM public.place_scores ps WHERE ps.place_id = pp.id), 0)
    FROM public.place_pool pp
   WHERE COALESCE(pp.is_active, true) AND pp.city_id IS NOT NULL AND btrim(COALESCE(pp.national_phone_number, '')) <> ''
     AND NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.place_id = pp.id AND c.deleted_at IS NULL);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'country', s.country_code,
           'available', (SELECT count(*) FROM pg_temp.w4847_pool w WHERE w.city_id = s.id),
           'at_score', (SELECT count(*) FROM pg_temp.w4847_pool w WHERE w.city_id = s.id AND w.score >= COALESCE(p_min_score, 0)))
           ORDER BY s.name), '[]'::jsonb) INTO v_cities
    FROM public.seeding_cities s WHERE EXISTS (SELECT 1 FROM pg_temp.w4847_pool w WHERE w.city_id = s.id);
  SELECT count(*), count(*) FILTER (WHERE w.score >= COALESCE(p_min_score, 0)) INTO v_avail, v_at FROM pg_temp.w4847_pool w WHERE w.city_id = p_city;
  IF COALESCE(p_dry_run, true) OR p_city IS NULL THEN
    RETURN jsonb_build_object('dry_run', true, 'cities', v_cities, 'available', COALESCE(v_avail, 0), 'at_score', COALESCE(v_at, 0),
                              'will_add', LEAST(COALESCE(v_at, 0), v_n));
  END IF;
  IF v.via IS NOT NULL THEN RAISE EXCEPTION 'people_only: Only a person can load cards from the place pool.' USING ERRCODE = '42501'; END IF;
  v_reason := public.crm_4847_reason(p_reason);
  IF v_n < 1 THEN RAISE EXCEPTION 'invalid_count: Add at least one.' USING ERRCODE = '22023'; END IF;
  FOR p IN SELECT * FROM pg_temp.w4847_pool w WHERE w.city_id = p_city AND w.score >= COALESCE(p_min_score, 0)
            ORDER BY w.score DESC, w.name, w.place_id LIMIT v_n LOOP
    v_res := public.crm_record_create_core('hosts', jsonb_build_object(
               'name', left(btrim(p.name), 160), 'region_id', p.city_id, 'source', 'place_pool', 'place_pool_id', p.place_id,
               'owners', jsonb_build_array(v.actor_email),
               'identifiers', jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', p.phone))), v.actor_email, NULL);
    IF v_res->>'status' = 'created' THEN
      v_added := v_added + 1; v_ids := v_ids || ((v_res->'record'->>'id')::uuid);
    ELSE
      v_dupes := v_dupes + 1;
    END IF;
  END LOOP;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.place_pool_load', 'seeding_city', p_city::text,
    jsonb_build_object('min_score', p_min_score, 'asked', v_n, 'added', v_added, 'duplicates', v_dupes), v_reason);
  RETURN jsonb_build_object('dry_run', false, 'added', v_added, 'duplicates', v_dupes, 'ids', to_jsonb(v_ids));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_place_pool_load(uuid, numeric, integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_place_pool_load(uuid, numeric, integer, text, boolean) TO authenticated, service_role;

CREATE FUNCTION public.crm_winback(p_reasons text[], p_n integer, p_reason text, p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_reasons jsonb; v_n integer := LEAST(GREATEST(COALESCE(p_n, 0), 0), 200); v_c record;
        v_back integer := 0; v_with_phone integer; v_match integer; v_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT COALESCE(jsonb_agg(jsonb_build_object('reason', z.r, 'count', z.n, 'with_phone', z.p) ORDER BY z.n DESC, z.r), '[]'::jsonb) INTO v_reasons
    FROM (SELECT c.stage_reason AS r, count(*) AS n,
                 count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.crm_record_identifiers i WHERE i.record_id = c.id AND i.kind = 'phone')) AS p
            FROM public.crm_records c
           WHERE c.pipeline = 'hosts' AND c.stage = 'lost' AND c.deleted_at IS NULL AND c.archived_at IS NULL
             AND c.contact_rule IS DISTINCT FROM 'do_not_contact'
           GROUP BY c.stage_reason) z;
  SELECT count(*), count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.crm_record_identifiers i WHERE i.record_id = c.id AND i.kind = 'phone'))
    INTO v_match, v_with_phone
    FROM public.crm_records c
   WHERE c.pipeline = 'hosts' AND c.stage = 'lost' AND c.deleted_at IS NULL AND c.archived_at IS NULL
     AND c.contact_rule IS DISTINCT FROM 'do_not_contact' AND c.stage_reason = ANY (COALESCE(p_reasons, ARRAY[]::text[]));
  IF COALESCE(p_dry_run, true) THEN
    RETURN jsonb_build_object('dry_run', true, 'reasons', v_reasons, 'matching', v_match, 'with_phone', v_with_phone,
                              'will_bring_back', LEAST(v_with_phone, v_n));
  END IF;
  IF v.via IS NOT NULL THEN RAISE EXCEPTION 'people_only: Only a person can bring cards back from Lost.' USING ERRCODE = '42501'; END IF;
  v_reason := public.crm_4847_reason(p_reason);
  IF v_n < 1 THEN RAISE EXCEPTION 'invalid_count: Bring back at least one.' USING ERRCODE = '22023'; END IF;
  FOR v_c IN SELECT r.id FROM public.crm_records r
            WHERE r.pipeline = 'hosts' AND r.stage = 'lost' AND r.deleted_at IS NULL AND r.archived_at IS NULL
              AND r.contact_rule IS DISTINCT FROM 'do_not_contact' AND r.stage_reason = ANY (p_reasons)
              AND EXISTS (SELECT 1 FROM public.crm_record_identifiers i WHERE i.record_id = r.id AND i.kind = 'phone')
            ORDER BY r.updated_at DESC, r.id LIMIT v_n LOOP
    PERFORM public.crm_record_move_stage(v_c.id, 'prospect', NULL, 'lost', 'hosts', false);
    UPDATE public.crm_records SET source = 'winback', due_on = NULL, updated_by = v.actor_email, updated_at = clock_timestamp() WHERE id = v_c.id;
    v_back := v_back + 1; v_ids := v_ids || v_c.id;
  END LOOP;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.winback', 'crm_pipeline', 'hosts',
    jsonb_build_object('reasons', to_jsonb(p_reasons), 'asked', v_n, 'brought_back', v_back), v_reason);
  RETURN jsonb_build_object('dry_run', false, 'brought_back', v_back, 'ids', to_jsonb(v_ids));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_winback(text[], integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_winback(text[], integer, text, boolean) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Up for grabs: Pick up, Assign, load per person
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_record_pick_up(p_record uuid, p_pipeline text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_res jsonb; v_owners integer; v_takes integer := 0;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v.via IS NOT NULL THEN RAISE EXCEPTION 'people_only: A person picks up a card. Ask your person.' USING ERRCODE = '42501'; END IF;
  SELECT count(*) INTO v_owners FROM public.crm_record_owners o JOIN public.crm_records c ON c.id = o.record_id
   WHERE o.record_id = p_record AND COALESCE(o.pipeline, c.pipeline) = p_pipeline;
  IF v_owners > 0 THEN
    RAISE EXCEPTION 'already_owned: Someone picked this up first. It is in their Next up now.' USING ERRCODE = '22023';
  END IF;
  v_res := public.crm_record_owners_set(p_record, p_pipeline, ARRAY[v.actor_email], v.actor_email, 'Picked up from Up for grabs');
  -- S15.3: a demo with nobody taking it gets this person as its taker.
  IF p_pipeline = 'hosts' THEN
    UPDATE public.book_call_leads k SET assigned_to = v.actor_email
      FROM public.crm_record_demos d
     WHERE d.record_id = p_record AND d.booking_id = k.id AND k.call_at > now()
       AND k.status NOT IN ('cancelled', 'declined') AND NULLIF(btrim(COALESCE(k.assigned_to, '')), '') IS NULL;
    GET DIAGNOSTICS v_takes = ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('record_id', p_record, 'pipeline', p_pipeline, 'owner', v.actor_email, 'demos_taken', v_takes);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_pick_up(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_pick_up(uuid, text) TO authenticated, service_role;

CREATE FUNCTION public.crm_record_assign(p_record uuid, p_pipeline text, p_email text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; c public.crm_records; v_email text := lower(btrim(COALESCE(p_email, ''))); v_uid uuid; v_actor uuid;
        v_told boolean := false; v_mention uuid;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That card is not here any more.' USING ERRCODE = 'P0002'; END IF;
  SELECT u.id INTO v_uid FROM auth.users u WHERE lower(btrim(u.email)) = v_email AND public.issue_3720_active_team_member(u.id)
   ORDER BY u.created_at LIMIT 1;
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_on_team: Pick someone on the team.' USING ERRCODE = '22023'; END IF;
  PERFORM public.crm_record_owners_set(p_record, p_pipeline, ARRAY[v_email], v_email,
                                       COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Assigned from Up for grabs'));
  SELECT u.id INTO v_actor FROM auth.users u WHERE u.id = auth.uid();
  IF v_email <> v.actor_email THEN
    INSERT INTO public.team_mentions (source_kind, source_id, actor_user_id, target_user_id, body_excerpt, deep_link, event_kind, push)
    VALUES ('crm_record', gen_random_uuid(), v_actor, v_uid,
            left(format('%s gave you %s. It is in your Next up.', public.ops_name(v.actor_email), c.name), 280),
            'https://admin.usemingla.com/#/work-board?view=next_up&panels=' || CASE WHEN p_pipeline = 'creators' THEN 'creator' ELSE 'host' END || ':' || c.id::text,
            'assigned', true)
    RETURNING id INTO v_mention;
    v_told := v_mention IS NOT NULL;
  END IF;
  RETURN jsonb_build_object('record_id', p_record, 'pipeline', p_pipeline, 'owner', v_email, 'told', v_told);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_assign(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_assign(uuid, text, text, text) TO authenticated, service_role;

-- S15.6: each teammate's open cards now (not Lost, not parked), for the Assign list.
CREATE FUNCTION public.crm_owner_loads() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_rows jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT COALESCE(jsonb_agg(jsonb_build_object('email', t.email, 'name', public.ops_name(t.email), 'open', t.n) ORDER BY t.n, t.email), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT lower(btrim(u.email)) AS email,
                 (SELECT count(DISTINCT (o.record_id, COALESCE(o.pipeline, c.pipeline)))
                    FROM public.crm_record_owners o
                    JOIN public.crm_records c ON c.id = o.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
                    JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = COALESCE(o.pipeline, c.pipeline)
                   WHERE o.owner_email = lower(btrim(u.email)) AND x.stage NOT IN ('lost', 'passed') AND x.parked_until IS NULL) AS n
            FROM auth.users u WHERE public.issue_3720_active_team_member(u.id) AND btrim(COALESCE(u.email, '')) <> '') t;
  RETURN jsonb_build_object('people', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_owner_loads() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_owner_loads() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Work › Settings › Stages
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_stages_admin(p_pipeline text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_stages jsonb; v_versions jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_pipeline IS NULL OR p_pipeline NOT IN ('hosts', 'creators', 'locals') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts, creators or locals.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', s.id, 'label', s.label, 'hint', s.hint, 'position', s.position, 'kind', s.kind, 'status', s.status,
           'shown_in', s.shown_in, 'proof_rule', s.proof_rule, 'proof_words', public.crm_4847_proof_words(s.proof_rule),
           'required_fields', to_jsonb(s.required_fields), 'auto', s.is_auto, 'terminal', s.is_terminal,
           'built_in', s.kind = 'state' OR s.is_auto,
           'cards', (SELECT count(*) FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
                      WHERE x.pipeline = s.pipeline AND x.stage = s.id AND c.deleted_at IS NULL AND c.archived_at IS NULL),
           'automations', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'on', a.enabled) ORDER BY a.name)
                                      FROM public.automations a
                                     WHERE a.trigger->>'kind' = 'stage_entered' AND a.trigger->>'pipeline' = s.pipeline AND a.trigger->>'stage' = s.id), '[]'::jsonb))
           ORDER BY s.status = 'retired', s.position), '[]'::jsonb)
    INTO v_stages FROM public.crm_stages s WHERE s.pipeline = p_pipeline;
  SELECT COALESCE(jsonb_agg(z.j ORDER BY z.at DESC), '[]'::jsonb) INTO v_versions FROM (
    SELECT to_jsonb(sv) - 'snapshot' AS j, sv.at AS at FROM public.crm_stage_versions sv
     WHERE sv.pipeline = p_pipeline ORDER BY sv.at DESC, sv.id DESC LIMIT 50) z;
  RETURN jsonb_build_object('pipeline', p_pipeline, 'stages', v_stages, 'versions', v_versions);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stages_admin(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_stages_admin(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6b. Outreach › Automations, the list (the builder and Sends are P5/U7).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.automations_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_rows jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', a.id, 'name', a.name, 'origin', a.origin, 'trigger', a.trigger, 'on', a.enabled, 'status', a.status,
           'system', a.system_key IS NOT NULL, 'live_version', a.live_version, 'failing_since', a.failing_since,
           'form_id', a.form_id) ORDER BY a.system_key IS NOT NULL, a.name, a.id), '[]'::jsonb)
    INTO v_rows FROM public.automations a;
  RETURN jsonb_build_object('automations', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.automations_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automations_list() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8 and 9. Patches to existing bodies, each checked: the exact text must be
-- there once, or the migration stops (nothing is half-applied).
-- ---------------------------------------------------------------------------
DO $patch$
DECLARE
  v_fn text; v_def text; v_old text; v_new text; v_alias text;
BEGIN
  -- 8. A card's owners are its home pipeline's (owners of another pipeline are read per pipeline).
  FOREACH v_fn IN ARRAY ARRAY['public.crm_record_json(public.crm_records)', 'public.crm_record_lite_json(public.crm_records)',
                              'public.crm_4571_records_json(uuid[])', 'public.ops_host_json(uuid)'] LOOP
    v_def := pg_get_functiondef(v_fn::regprocedure);
    v_alias := CASE WHEN v_fn LIKE 'public.ops_host_json%' THEN 'c' ELSE 'r' END;
    v_old := format('FROM public.crm_record_owners o WHERE o.record_id = %s.id)', v_alias);
    v_new := format('FROM public.crm_record_owners o WHERE o.record_id = %1$s.id AND COALESCE(o.pipeline, %1$s.pipeline) = %1$s.pipeline)', v_alias);
    IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
      RAISE EXCEPTION '4847_m12_patch: % does not read its owners the expected way', v_fn;
    END IF;
    EXECUTE replace(v_def, v_old, v_new);
  END LOOP;

  -- 9. record_reply: a reply never moves a card (S24.1). It is logged; the card
  -- stays where it is and the answer says so. A move_to is still honoured.
  v_def := pg_get_functiondef('public.team_agent_call(text,text,jsonb,text)'::regprocedure);
  v_old := $o$                      ELSIF (public.crm_stage_def(v_pipe, v_stage)->>'pos')::integer
                              < (public.crm_stage_def(v_pipe, 'replied')->>'pos')::integer THEN
                        v_to := 'replied';
                      ELSIF v_stage <> 'replied' THEN
                        v_note := format('Already in %s, so the card stayed where it is.',
                                         public.crm_stage_def(v_pipe, v_stage)->>'label');
                      END IF;$o$;
  v_new := $n$                      ELSE
                        -- #4847 S24.1: a reply never moves a card; sequences on it stop (both pipelines).
                        v_note := format('A reply never moves a card. It stays in %s, and any emails running on it have stopped.',
                                         public.crm_stage_def(v_pipe, v_stage)->>'label');
                      END IF;$n$;
  IF position(v_old IN v_def) = 0 THEN
    RAISE EXCEPTION '4847_m12_patch: team_agent_call record_reply branch not found';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END;
$patch$;
