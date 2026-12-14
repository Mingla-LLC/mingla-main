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
-- MINGLA-INVARIANT: I-CRM-REPLY-NEVER-MOVES | issue #4847 | team_agent_call record_reply branch / issue_4847_p4_admin.implementor.pg17.test.sql
-- MINGLA-INVARIANT: I-CRM-OWNERS-PER-PIPELINE | issue #4847 | crm_record_json and siblings read the home pipeline's owners / same test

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
-- 8 and 9. Full new bodies (CREATE OR REPLACE keeps each function's grants).
--   8. crm_record_json, crm_record_lite_json, crm_4571_records_json and
--      ops_host_json: a card's owners are its home pipeline's
--      (AND COALESCE(o.pipeline, r.pipeline) = r.pipeline); each body is
--      otherwise exactly the one live before this migration.
--   9. team_agent_call: copied from 20290104014794_issue_4794_retire_team_drafts_phase1.sql;
--      the only change is the record_reply branch: a reply never moves a card
--      (S24.1). It is logged, the card stays, and move_note says so. A move_to
--      is still honoured.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crm_record_json(r crm_records)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'id', r.id, 'pipeline', r.pipeline, 'name', r.name, 'icp', r.icp, 'region_id', r.region_id,
    'stage', r.stage, 'stage_reason', r.stage_reason, 'contact', r.contact, 'channel', r.channel,
    'source', r.source, 'next_action', r.next_action, 'due_on', r.due_on,
    'owners', COALESCE((SELECT jsonb_agg(o.owner_email ORDER BY o.owner_email)
                          FROM public.crm_record_owners o WHERE o.record_id = r.id AND COALESCE(o.pipeline, r.pipeline) = r.pipeline), '[]'::jsonb),
    'brand_id', r.brand_id,
    'brand_name', (SELECT b.name FROM public.brands b WHERE b.id = r.brand_id AND b.deleted_at IS NULL),
    'place_pool_id', r.place_id,
    'place_name', (SELECT p.name FROM public.place_pool p WHERE p.id = r.place_id AND p.deleted_at IS NULL),
    'beta_lead_id', r.beta_lead_id, 'followers', r.followers, 'agreement', r.agreement, 'rate', r.rate,
    'went_live_at', r.went_live_at,
    'identifiers', public.crm_identifiers_json(r.id),
    'contact_rule', r.contact_rule, 'contact_rule_reason', r.contact_rule_reason,
    'contact_rule_by', r.contact_rule_by, 'contact_rule_at', r.contact_rule_at,
    'last_touch_at', (SELECT max(a.occurred_at) FROM public.crm_activity a WHERE a.record_id = r.id AND a.kind = 'touch'),
    'touch_count', (SELECT count(*) FROM public.crm_activity a WHERE a.record_id = r.id AND a.kind = 'touch'),
    'created_by', r.created_by, 'created_at', r.created_at, 'updated_at', r.updated_at)
  || jsonb_build_object(  -- #4571 W3
    'watchers', COALESCE((SELECT jsonb_agg(w.watcher_email ORDER BY w.watcher_email)
                            FROM public.crm_record_watchers w WHERE w.record_id = r.id), '[]'::jsonb),
    'last_touch', (SELECT jsonb_build_object('at', a.occurred_at, 'actor_name', public.ops_name(a.actor_email),
                                             'channel', a.channel, 'direction', a.direction, 'outcome', a.call_outcome)
                     FROM public.crm_activity a WHERE a.record_id = r.id AND a.kind = 'touch'
                    ORDER BY a.occurred_at DESC, a.created_at DESC, a.id LIMIT 1),
    'open_work', (SELECT count(*) FROM public.ops_work_cards c
                   WHERE c.id IN (SELECT public.crm_record_work_ids(r.id)) AND c.status <> 'done'))
  || CASE WHEN r.pipeline = 'hosts' THEN jsonb_build_object(  -- #4571 W4
       'next_demo', (SELECT jsonb_build_object('booking_id', k.id, 'call_at', k.call_at, 'status', k.status)
                       FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                      WHERE d.record_id = r.id AND k.status IN ('booked', 'moved') AND k.call_at >= now() - interval '1 hour'
                      ORDER BY k.call_at, k.id LIMIT 1),
       'demo_gate', public.crm_demo_gate(r))
     ELSE '{}'::jsonb END
  || public.crm_4571_w6_json(r)  -- #4571 W6
$function$

;

CREATE OR REPLACE FUNCTION public.crm_record_lite_json(r crm_records)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'id', r.id, 'name', r.name, 'stage', r.stage,
    'contact_rule', r.contact_rule, 'contact_rule_reason', r.contact_rule_reason,
    'owners', COALESCE((SELECT jsonb_agg(o.owner_email ORDER BY o.owner_email)
                          FROM public.crm_record_owners o WHERE o.record_id = r.id AND COALESCE(o.pipeline, r.pipeline) = r.pipeline), '[]'::jsonb),
    'archived', r.archived_at IS NOT NULL, 'merged_into_id', r.merged_into_id,
    'email_count', (SELECT count(DISTINCT e.message_id) FROM public.crm_email_log e WHERE e.record_id = r.id))
$function$

;

CREATE OR REPLACE FUNCTION public.crm_4571_records_json(p_ids uuid[])
 RETURNS TABLE(id uuid, j jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- Each per-card piece is a LATERAL lookup on an index, run once per card.
  -- The pieces that would otherwise call a function per card (open work and
  -- the touch author's name) are built once as maps keyed by id.
  WITH cfg AS (
    SELECT (public.crm_4571_cadence_config()->>'since')::date AS since,
           jsonb_object_agg(u.t, public.crm_4571_stage_refusal(u.t)) AS refusals,
           jsonb_object_agg(u.t, (public.crm_stage_def('hosts', u.t)->>'pos')::integer) AS pos
      FROM unnest(ARRAY['meeting', 'onboarded', 'live']) u(t)
  ),
  work AS (
    SELECT COALESCE(jsonb_object_agg(w.record_id, w.n), '{}'::jsonb) AS m
      FROM (SELECT p.record_id, count(*) AS n
              FROM public.crm_4571_record_work_pairs(p_ids) p
              JOIN public.ops_work_cards c ON c.id = p.card_id
             WHERE c.status <> 'done'
             GROUP BY p.record_id) w
  ),
  names AS (
    SELECT COALESCE(jsonb_object_agg(e.actor_email, public.ops_name(e.actor_email)) FILTER (WHERE e.actor_email IS NOT NULL), '{}'::jsonb) AS m,
           public.ops_name(NULL) AS null_name
      FROM (SELECT DISTINCT a.actor_email FROM public.crm_activity a
             WHERE a.record_id = ANY (p_ids) AND a.kind = 'touch') e
  )
  SELECT r.id,
    jsonb_build_object(
      'id', r.id, 'pipeline', r.pipeline, 'name', r.name, 'icp', r.icp, 'region_id', r.region_id,
      'stage', r.stage, 'stage_reason', r.stage_reason, 'contact', r.contact, 'channel', r.channel,
      'source', r.source, 'next_action', r.next_action, 'due_on', r.due_on,
      'owners', COALESCE((SELECT jsonb_agg(o.owner_email ORDER BY o.owner_email)
                            FROM public.crm_record_owners o WHERE o.record_id = r.id AND COALESCE(o.pipeline, r.pipeline) = r.pipeline), '[]'::jsonb),
      'brand_id', r.brand_id,
      'brand_name', (SELECT b.name FROM public.brands b WHERE b.id = r.brand_id AND b.deleted_at IS NULL),
      'place_pool_id', r.place_id,
      'place_name', (SELECT p.name FROM public.place_pool p WHERE p.id = r.place_id AND p.deleted_at IS NULL),
      'beta_lead_id', r.beta_lead_id, 'followers', r.followers, 'agreement', r.agreement, 'rate', r.rate,
      'went_live_at', r.went_live_at,
      'identifiers', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', i.kind, 'platform', i.platform, 'value', i.value, 'key', i.value_key,
                                                                   'id', i.id, 'status', i.status, 'bad_reason', i.bad_reason,
                                                                   'bad_at', i.bad_at, 'followers', i.followers, 'followers_at', i.followers_at)
                                                ORDER BY i.kind, i.value_key)
                                 FROM public.crm_record_identifiers i WHERE i.record_id = r.id), '[]'::jsonb),
      'contact_rule', r.contact_rule, 'contact_rule_reason', r.contact_rule_reason,
      'contact_rule_by', r.contact_rule_by, 'contact_rule_at', r.contact_rule_at,
      'last_touch_at', ts.last_at,
      'touch_count', ts.n,
      'created_by', r.created_by, 'created_at', r.created_at, 'updated_at', r.updated_at)
    || jsonb_build_object(
      'watchers', COALESCE((SELECT jsonb_agg(w.watcher_email ORDER BY w.watcher_email)
                              FROM public.crm_record_watchers w WHERE w.record_id = r.id), '[]'::jsonb),
      'last_touch', CASE WHEN t.found THEN
                      jsonb_build_object('at', t.at,
                                         'actor_name', CASE WHEN t.actor_email IS NULL THEN nm.null_name ELSE nm.m->>t.actor_email END,
                                         'channel', t.channel, 'direction', t.direction, 'outcome', t.call_outcome) END,
      'open_work', COALESCE((wk.m->>r.id::text)::bigint, 0))
    || CASE WHEN r.pipeline = 'hosts' THEN jsonb_build_object(
         'next_demo', (SELECT jsonb_build_object('booking_id', k.id, 'call_at', k.call_at, 'status', k.status)
                         FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                        WHERE d.record_id = r.id AND k.status IN ('booked', 'moved') AND k.call_at >= now() - interval '1 hour'
                        ORDER BY k.call_at, k.id LIMIT 1),
         -- crm_demo_gate (20281130114571).
         'demo_gate', jsonb_build_object(
           'locked', r.stage NOT IN ('meeting', 'onboarded', 'live') AND 'meeting' = ANY (gl.locked),
           'reason', CASE WHEN r.stage NOT IN ('meeting', 'onboarded', 'live') AND 'meeting' = ANY (gl.locked)
                          THEN CASE WHEN 'onboarded' = ANY (gl.locked)
                            THEN 'Demo booked means a Google Meet booked through the scheduler and linked here. Send the scheduler link, or link a demo they already booked. Onboarded also opens once the host''s Mingla brand is linked.'
                            ELSE 'Demo booked means a Google Meet booked through the scheduler and linked here. This host''s Mingla brand is linked, so Onboarded is open.' END END,
           'locked_stages', to_jsonb(gl.locked),
           'reasons', COALESCE((SELECT jsonb_object_agg(x, cfg.refusals->>x) FROM unnest(gl.locked) x), '{}'::jsonb),
           'brand_linked', g.brand,
           'exempt', r.demo_rule_exempt_at IS NOT NULL,
           'needs_linking', r.stage IN ('meeting', 'onboarded', 'live') AND NOT g.has_demo AND NOT g.brand_ok,
           'demo_cancelled', NOT g.has_demo AND NOT g.brand_ok AND EXISTS (
               SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                WHERE d.record_id = r.id AND k.status IN ('cancelled', 'declined'))))
       ELSE '{}'::jsonb END
    -- crm_4571_w6_json (20281130084571).
    || jsonb_build_object(
      'archived_at', r.archived_at, 'archived_by', r.archived_by, 'archived_reason', r.archived_reason,
      'merged_into', CASE WHEN r.merged_into_id IS NULL THEN NULL ELSE
        (SELECT jsonb_build_object('id', m.id, 'name', m.name) FROM public.crm_records m WHERE m.id = r.merged_into_id) END,
      -- crm_4571_suggest_replied (20281130074571).
      'suggest_replied', CASE WHEN r.archived_at IS NULL AND r.deleted_at IS NULL
                                AND ((r.pipeline = 'hosts' AND r.stage IN ('prospect', 'contacted'))
                                     OR (r.pipeline = 'creators' AND r.stage IN ('identified', 'contacted')))
        THEN (SELECT jsonb_build_object('at', x.at, 'subject', x.subject, 'channel', x.channel)
                FROM (SELECT e.sent_at AS at, e.subject, 'email'::text AS channel
                        FROM public.crm_email_log e WHERE e.record_id = r.id AND e.direction = 'inbound'
                      UNION ALL
                      SELECT a.occurred_at, NULL, a.channel
                        FROM public.crm_activity a WHERE a.record_id = r.id AND a.kind = 'touch' AND a.direction = 'inbound') x
               WHERE x.at > COALESCE((SELECT max(a.occurred_at) FROM public.crm_activity a
                                       WHERE a.record_id = r.id AND a.kind = 'stage_move'), r.created_at)
               ORDER BY x.at DESC LIMIT 1) END,
      -- crm_4571_cadence (20281130084571).
      'cadence', CASE WHEN r.pipeline = 'hosts' AND r.archived_at IS NULL AND r.deleted_at IS NULL AND r.stage IN ('prospect', 'contacted')
        THEN jsonb_build_object(
          'round', cd.round, 'of', 6, 'rounds_done', cd.rounds,
          'calls', cd.calls, 'emails', cd.emails, 'emails_logged', cd.logged, 'email_days', cd.days,
          'has_phone', cd.phone, 'call_done', cd.calls >= cd.round, 'email_done', cd.emails >= cd.round, 'finished', cd.finished,
          'last_touch_on', cd.last_on, 'since', cfg.since,
          'steps', CASE WHEN cd.finished THEN jsonb_build_array('cadence finished')
                        ELSE jsonb_build_array(
                               CASE WHEN NOT cd.phone THEN 'no phone yet' WHEN cd.calls >= cd.round THEN 'call done' ELSE 'call to make' END,
                               CASE WHEN cd.emails >= cd.round THEN 'email done' ELSE 'email to send' END) END) END)
  FROM public.crm_records r
  CROSS JOIN cfg
  CROSS JOIN work wk
  CROSS JOIN names nm
  CROSS JOIN LATERAL (
    SELECT max(a.occurred_at) AS last_at, count(*) AS n
      FROM public.crm_activity a WHERE a.record_id = r.id AND a.kind = 'touch') ts
  LEFT JOIN LATERAL (
    SELECT a.occurred_at AS at, true AS found, a.actor_email, a.channel, a.direction, a.call_outcome
      FROM public.crm_activity a WHERE a.record_id = r.id AND a.kind = 'touch'
     ORDER BY a.occurred_at DESC, a.created_at DESC, a.id LIMIT 1) t ON true
  -- Demo gate inputs (hosts): crm_record_has_demo and the linked, live brand.
  CROSS JOIN LATERAL (
    SELECT h.has_demo, h.brand, (r.stage IN ('onboarded', 'live') AND h.brand) AS brand_ok
      FROM (SELECT r.pipeline = 'hosts' AND EXISTS (
                     SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                      WHERE d.record_id = r.id AND k.status IN ('booked', 'moved')) AS has_demo,
                   (r.brand_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.brands x WHERE x.id = r.brand_id AND x.deleted_at IS NULL)) AS brand) h) g
  -- crm_4571_stage_move_ok (20281130114571) for the three band stages.
  CROSS JOIN LATERAL (
    SELECT COALESCE(array_agg(u.t ORDER BY u.o), ARRAY[]::text[]) AS locked
      FROM unnest(ARRAY['meeting', 'onboarded', 'live']) WITH ORDINALITY u(t, o)
     WHERE r.pipeline = 'hosts'
       AND u.t IS DISTINCT FROM r.stage
       AND NOT (   (r.demo_rule_exempt_at IS NOT NULL AND r.stage IN ('meeting', 'onboarded', 'live'))
                OR g.has_demo
                OR (u.t IN ('onboarded', 'live') AND g.brand)
                OR COALESCE(r.stage IN ('meeting', 'onboarded', 'live') AND u.t <> 'meeting'
                            AND (cfg.pos->>u.t)::integer < (cfg.pos->>r.stage)::integer, false))) gl
  -- Cadence counts (only read for cards that show a cadence).
  CROSS JOIN LATERAL (
    SELECT c.calls, c.logged, c.days, c.phone, c.last_on, c.emails, c.rounds,
           LEAST(c.rounds + 1, 6) AS round,
           CASE WHEN c.phone THEN c.calls >= 6 AND c.emails >= 6 ELSE c.emails >= 6 END AS finished
      FROM (SELECT b.*, CASE WHEN b.phone THEN LEAST(b.calls, b.emails) ELSE b.emails END AS rounds
              FROM (SELECT a.*, GREATEST(a.logged, a.days) AS emails
                      FROM (SELECT
                         (SELECT count(*) FILTER (WHERE a.channel = 'phone')::integer
                            FROM public.crm_activity a
                           WHERE a.record_id = r.id AND a.kind = 'touch' AND a.direction = 'outbound'
                             AND a.occurred_at >= (cfg.since::timestamp AT TIME ZONE 'UTC') AND a.stage_at IN ('prospect', 'contacted')) AS calls,
                         (SELECT count(*) FILTER (WHERE a.channel = 'email')::integer
                            FROM public.crm_activity a
                           WHERE a.record_id = r.id AND a.kind = 'touch' AND a.direction = 'outbound'
                             AND a.occurred_at >= (cfg.since::timestamp AT TIME ZONE 'UTC') AND a.stage_at IN ('prospect', 'contacted')) AS logged,
                         (SELECT COALESCE(max(x.n), 0)::integer FROM (
                            SELECT e.matched_address, count(DISTINCT (e.sent_at AT TIME ZONE 'UTC')::date) AS n
                              FROM public.crm_email_log e
                             WHERE e.record_id = r.id AND e.direction = 'outbound' AND e.sent_at >= (cfg.since::timestamp AT TIME ZONE 'UTC')
                               AND e.stage_at IN ('prospect', 'contacted')
                             GROUP BY e.matched_address) x) AS days,
                         EXISTS (SELECT 1 FROM public.crm_record_identifiers i WHERE i.record_id = r.id AND i.kind = 'phone') AS phone,
                         (SELECT max((a.occurred_at AT TIME ZONE 'Africa/Lagos')::date)
                            FROM public.crm_activity a
                           WHERE a.record_id = r.id AND a.kind = 'touch' AND a.direction = 'outbound'
                             AND a.occurred_at >= (cfg.since::timestamp AT TIME ZONE 'UTC')) AS last_on
                       WHERE r.pipeline = 'hosts' AND r.archived_at IS NULL AND r.deleted_at IS NULL
                         AND r.stage IN ('prospect', 'contacted')) a) b) c
     UNION ALL
    SELECT NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
     WHERE NOT (r.pipeline = 'hosts' AND r.archived_at IS NULL AND r.deleted_at IS NULL AND r.stage IN ('prospect', 'contacted'))) cd
  WHERE r.id = ANY (p_ids)
$function$

;

CREATE OR REPLACE FUNCTION public.ops_host_json(p_record_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('record_id', c.id, 'name', c.name,
    'owners', COALESCE((SELECT jsonb_agg(public.ops_name(o.owner_email) ORDER BY o.owner_email)
                          FROM public.crm_record_owners o WHERE o.record_id = c.id AND COALESCE(o.pipeline, c.pipeline) = c.pipeline), '[]'::jsonb))
    FROM public.crm_records c
   WHERE c.id = p_record_id AND c.deleted_at IS NULL AND c.pipeline = 'hosts'
$function$

;

CREATE OR REPLACE FUNCTION public.team_agent_call(p_key_hash text, p_tool text, p_args jsonb, p_client text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '25s'
AS $function$
DECLARE
  c_tools constant text[] := ARRAY[
    'get_started', 'my_day', 'find_records', 'get_record', 'check_names',
    'find_mingla_link', 'check_contactable', 'list_beta_leads', 'team_summary',
    'add_records', 'upsert_record', 'update_records',
    'move_stage', 'set_owners', 'log_activity', 'record_reply', 'log_emails'];
  c_writes constant text[] := ARRAY[
    'add_records', 'upsert_record', 'update_records',
    'move_stage', 'set_owners', 'log_activity', 'record_reply', 'log_emails'];
  c_plumbing constant text[] := ARRAY[
    'mcp:initialize', 'mcp:ping', 'mcp:tools/list', 'mcp:resources/list', 'mcp:resources/read',
    'mcp:prompts/list', 'mcp:prompts/get', 'mcp:notification', 'mcp:other'];
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_rk constant text := '^[A-Za-z0-9_-]{8,70}$';
  -- The argument that holds the list, for each tool that takes one.
  c_lists constant jsonb := '{"add_records": "records", "update_records": "updates", "move_stage": "moves",
                              "set_owners": "items", "log_activity": "entries", "record_reply": "replies", "log_emails": "messages"}';
  v_auth    jsonb;
  v_key     uuid;
  v_owner   text;
  v_uid     uuid;
  v_agent   text;
  v_me      jsonb;
  v_lim     jsonb := public.team_agent_limits();
  v_args    jsonb := CASE WHEN jsonb_typeof(p_args) = 'object' THEN p_args ELSE '{}'::jsonb END;
  v_tool    text;
  v_started timestamptz := clock_timestamp();
  v_day     timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_n       bigint;
  v_oldest  timestamptz;
  v_retry   integer;
  v_token   text;
  v_words   text;
  v_call    uuid;
  v_client  text;
  v_result  jsonb;
  v_ok      boolean := false;
  v_m       text[];
  v_g       jsonb;
  v_date    date;
  v_int     integer;
  v_bool    boolean;
  v_name    jsonb;
  v_rows    jsonb;
  v_utc     date := (now() AT TIME ZONE 'UTC')::date;
  v_zone    text;
  v_zfrom   text;
  v_dfrom   text;
  v_dates   jsonb;
  v_lock_before text;
  v_field   text;
  v_list    jsonb;
  v_item    jsonb;
  v_idx     integer;
  v_id      uuid;
  v_one     jsonb;
  v_two     jsonb;
  v_row     jsonb;
  v_touch   jsonb;
  v_rk      text;
  v_stage   text;
  v_pipe    text;
  v_to      text;
  v_note    text;
  v_moved   text;
  v_replay  boolean;
  v_items   integer := 0;
  v_sum     jsonb := '{}'::jsonb;
  v_c1      integer := 0;
  v_c2      integer := 0;
  v_c3      integer := 0;
  v_c4      integer := 0;
  v_c5      integer := 0;
  v_want    integer := 0;
  v_cand    jsonb;
  v_chk     jsonb;
BEGIN
  -- A setup code, not a key: handed straight on. Nothing else here runs.
  IF p_tool = 'setup:redeem' THEN
    RETURN public.team_agent_setup_redeem(p_key_hash, p_client);
  END IF;

  v_auth := public.team_agent_resolve(p_key_hash);
  IF v_auth->>'auth' IS DISTINCT FROM 'ok' THEN
    RETURN '{"auth":"invalid"}'::jsonb;
  END IF;
  v_key   := (v_auth->>'key_id')::uuid;
  v_owner := v_auth->>'owner_email';
  v_uid   := (v_auth->>'uid')::uuid;
  v_agent := v_auth->>'agent';
  v_me    := jsonb_build_object('role', v_auth->>'role', 'agent', v_agent);
  -- Only a name from the fixed lists is ever stored.
  v_tool  := CASE WHEN p_tool = ANY (c_tools) OR p_tool = ANY (c_plumbing) THEN p_tool ELSE 'unknown' END;

  -- Limits. A refused request is recorded and does not count against the key.
  -- One request at a time per key from here to the end of the transaction, so
  -- the count below and the row written after it are one step: two requests
  -- arriving together can never both be "the last one allowed". A request
  -- waits for its turn for a bounded time only.
  v_lock_before := current_setting('lock_timeout');
  BEGIN
    PERFORM set_config('lock_timeout', (v_lim->>'key_wait_ms') || 'ms', true);
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('team_agent_limit:' || v_key::text, 0));
    PERFORM set_config('lock_timeout', v_lock_before, true);
  EXCEPTION WHEN lock_not_available THEN
    PERFORM set_config('lock_timeout', v_lock_before, true);
    INSERT INTO public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at, duration_ms, outcome)
    VALUES (v_key, v_owner, v_uid, v_agent, v_tool, pg_current_xact_id(), v_started,
            LEAST(2147483647, GREATEST(0, round(extract(epoch FROM (clock_timestamp() - v_started)) * 1000)))::integer,
            'limited');
    RETURN jsonb_build_object('limited',
      jsonb_build_object('retry_after_s', 2, 'token', 'busy',
        'message', 'Another request from your agent is still running. Wait 2 seconds, then send this one again. Nothing was lost.'),
      'me', v_me);
  END;
  SELECT count(*), min(c.started_at) INTO v_n, v_oldest
  FROM public.team_agent_calls c
  WHERE c.key_id = v_key AND c.started_at > v_started - interval '60 seconds' AND c.outcome <> 'limited';
  IF v_n >= (v_lim->>'requests_per_minute')::integer THEN
    v_retry := GREATEST(1, LEAST(60, ceil(60 - extract(epoch FROM (v_started - v_oldest)))::integer));
    v_token := 'rate_limited';
    v_words := format('Your agent has made a lot of requests in the last minute. Wait %s seconds, then carry on. Nothing was lost.', v_retry);
  ELSIF v_tool NOT LIKE 'mcp:%' THEN
    SELECT count(*) INTO v_n
    FROM public.team_agent_calls c
    WHERE c.key_id = v_key AND c.started_at >= v_day AND c.outcome <> 'limited' AND c.tool NOT LIKE 'mcp:%';
    IF v_n >= (v_lim->>'tool_calls_per_day')::integer THEN
      v_retry := GREATEST(1, ceil(extract(epoch FROM (v_day + interval '1 day' - v_started)))::integer);
      v_token := 'daily_limit';
      v_words := format('Your agent reached today''s limit of %s requests. It resets at midnight UTC. Ask the owner if you need more.', v_lim->>'tool_calls_per_day');
    ELSIF v_tool = ANY (c_writes) THEN
      SELECT COALESCE(sum(c.items), 0) INTO v_n
      FROM public.team_agent_calls c
      WHERE c.key_id = v_key AND c.started_at >= v_day AND c.outcome <> 'limited';
      -- The most this request could write, counted before it writes anything,
      -- so the day's limit is never passed part-way through a request.
      v_list := v_args->COALESCE(c_lists->>v_tool, 'record');
      v_want := CASE
        WHEN v_tool = 'upsert_record' THEN 1 + COALESCE((jsonb_typeof(v_args->'touch') = 'object')::integer, 0)
        WHEN jsonb_typeof(v_list) IS DISTINCT FROM 'array' THEN 1
        WHEN v_tool = 'add_records' THEN jsonb_array_length(v_list)
          + (SELECT count(*)::integer FROM jsonb_array_elements(v_list) AS e
              WHERE jsonb_typeof(e) = 'object' AND jsonb_typeof(e->'first_touch') = 'object')
        ELSE jsonb_array_length(v_list) END;
      v_list := NULL;
      IF v_n >= (v_lim->>'records_written_per_day')::integer THEN
        v_retry := GREATEST(1, ceil(extract(epoch FROM (v_day + interval '1 day' - v_started)))::integer);
        v_token := 'daily_limit';
        v_words := format('Your agent reached today''s limit of %s records written. It resets at midnight UTC. Ask the owner if you need more.', v_lim->>'records_written_per_day');
      ELSIF v_n + v_want > (v_lim->>'records_written_per_day')::integer THEN
        v_retry := GREATEST(1, ceil(extract(epoch FROM (v_day + interval '1 day' - v_started)))::integer);
        v_token := 'daily_limit';
        v_words := format('This request could write %s records and your agent has %s left of today''s %s. Nothing was written. Send fewer in one request, or wait: the count starts again at midnight UTC.',
          v_want, (v_lim->>'records_written_per_day')::integer - v_n, v_lim->>'records_written_per_day');
      END IF;
    END IF;
  END IF;
  IF v_token IS NOT NULL THEN
    INSERT INTO public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at, duration_ms, outcome)
    VALUES (v_key, v_owner, v_uid, v_agent, v_tool, pg_current_xact_id(), v_started, 0, 'limited');
    RETURN jsonb_build_object('limited',
      jsonb_build_object('retry_after_s', v_retry, 'token', v_token, 'message', v_words), 'me', v_me);
  END IF;

  -- The request row. From here on, crm_ctx() answers "via" this agent for
  -- this person, in this transaction only.
  INSERT INTO public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at)
  VALUES (v_key, v_owner, v_uid, v_agent, v_tool, pg_current_xact_id(), v_started)
  RETURNING id INTO v_call;

  v_client := NULLIF(left(regexp_replace(COALESCE(p_client, ''), '[[:cntrl:]]', '', 'g'), 120), '');
  UPDATE public.team_agent_keys
     SET last_used_at = v_started, last_used_client = v_client
   WHERE id = v_key AND (last_used_at IS NULL OR last_used_at < v_started - interval '60 seconds');

  BEGIN
    IF v_tool LIKE 'mcp:%' THEN
      v_result := CASE
        WHEN v_tool IN ('mcp:resources/read', 'mcp:prompts/list', 'mcp:prompts/get') THEN public.team_agent_guide()
        ELSE '{}'::jsonb
      END;
    ELSE
      -- The gate, before anything else: the person must hold the crm area.
      PERFORM 1 FROM public.crm_ctx();

      -- "Today", for the tools that depend on a date: the date the request
      -- names, else today in the zone the request names, else today in the
      -- zone the key remembers, else today in UTC. The answer says which.
      IF v_tool IN ('my_day', 'team_summary', 'find_records') THEN
        v_zone := v_auth->>'time_zone';
        v_zfrom := 'your key';
        IF v_args ? 'time_zone' AND jsonb_typeof(v_args->'time_zone') <> 'null' THEN
          IF jsonb_typeof(v_args->'time_zone') <> 'string' OR (v_args->>'time_zone') !~ '^[A-Za-z0-9_+/-]{1,64}$'
             OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = v_args->>'time_zone') THEN
            RAISE EXCEPTION 'invalid_arguments: "time_zone" is missing or the wrong kind. Send a zone name such as America/New_York.' USING ERRCODE = '22023';
          END IF;
          v_zone := v_args->>'time_zone';
          v_zfrom := 'this request';
        END IF;
        BEGIN
          v_date := (clock_timestamp() AT TIME ZONE COALESCE(v_zone, 'UTC'))::date;
        EXCEPTION WHEN others THEN
          v_zone := NULL;      -- a remembered zone this server no longer knows
          v_date := v_utc;
        END;
        IF v_zone IS NULL THEN
          v_zone := 'UTC';
          v_zfrom := 'no zone is recorded for your key, so UTC';
        END IF;
        v_dfrom := 'the clock';
        IF v_args ? 'today' AND jsonb_typeof(v_args->'today') <> 'null' THEN
          BEGIN
            IF jsonb_typeof(v_args->'today') <> 'string' OR (v_args->>'today') !~ '^\d{4}-\d{2}-\d{2}$' THEN
              RAISE EXCEPTION 'bad' USING ERRCODE = '22007';
            END IF;
            v_date := (v_args->>'today')::date;
          EXCEPTION WHEN others THEN
            RAISE EXCEPTION 'invalid_arguments: "today" is missing or the wrong kind. Send a date such as 2026-10-13.' USING ERRCODE = '22023';
          END;
          IF v_date NOT BETWEEN v_utc - 1 AND v_utc + 1 THEN
            RAISE EXCEPTION 'invalid_arguments: "today" is missing or the wrong kind. Send your person''s own date today (it is within a day of the date in UTC), or leave it out.' USING ERRCODE = '22023';
          END IF;
          v_dfrom := 'this request';
        END IF;
        v_dates := jsonb_build_object('today', v_date, 'time_zone', v_zone, 'zone_from', v_zfrom, 'date_from', v_dfrom);
      END IF;

      -- A tool that takes a list: the list is there, holds 1 to 50 objects.
      v_field := c_lists->>v_tool;
      IF v_field IS NOT NULL THEN
        v_list := v_args->v_field;
        IF jsonb_typeof(v_list) IS DISTINCT FROM 'array' OR jsonb_array_length(v_list) < 1
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_list) AS e WHERE jsonb_typeof(e) <> 'object') THEN
          RAISE EXCEPTION '%', format('invalid_arguments: "%s" is missing or the wrong kind. Send a list of 1 to 50 valid items.', v_field)
            USING ERRCODE = '22023';
        END IF;
        IF jsonb_array_length(v_list) > (v_lim->>'items_per_request')::integer THEN
          RAISE EXCEPTION 'too_many_items: Send at most 50 items in one request. Split the rest into another request.' USING ERRCODE = '22023';
        END IF;
      END IF;
      -- A tool that adds or logs: the request key that makes a repeat safe.
      IF v_tool IN ('add_records', 'upsert_record', 'log_activity', 'record_reply', 'log_emails') THEN
        IF jsonb_typeof(v_args->'request_key') IS DISTINCT FROM 'string' OR (v_args->>'request_key') !~ c_rk THEN
          RAISE EXCEPTION 'request_key_required: Send a request_key (8 to 70 letters, digits, - or _) with this request, and the same one if you repeat it, so a repeat changes nothing.'
            USING ERRCODE = '22023';
        END IF;
        v_rk := v_args->>'request_key';
        -- The key belongs to this tool and these arguments. Another use of it
        -- stops here, before anything is written.
        PERFORM public.crm_request_claim(v_rk || '-claim', 'agent:' || v_tool, v_args);
      END IF;

      CASE v_tool
        WHEN 'get_started' THEN
          v_g := public.team_agent_guide();
          v_result := jsonb_build_object(
            'me', (v_g->'config'->'me') - 'can_delete' - 'can_add_region',
            'role', v_auth->>'role',
            'agent', v_agent,
            'can', jsonb_build_object('delete', false,
                                      'set_targets', public.is_admin_user(),
                                      'see_team_dashboard', public.is_admin_user()),
            'status', v_g->'guide'->'status',
            'pipelines', v_g->'config'->'pipelines',
            'channels', v_g->'config'->'channels',
            'sources', v_g->'config'->'sources',
            'reply_classes', v_g->'config'->'reply_classes',
            'agreements', v_g->'config'->'agreements',
            'regions', v_g->'config'->'regions',
            'team', v_g->'config'->'team',
            'limits', v_g->'limits',
            'rules', v_g->'guide'->'rules',
            'routines', v_g->'guide'->'routines',
            'coming_next', v_g->'guide'->'coming_next');

        WHEN 'my_day', 'team_summary' THEN
          v_result := CASE v_tool WHEN 'my_day' THEN public.crm_home_summary(v_date)
                                                       || jsonb_build_object('calls_due', public.crm_calls_queue(v_date)->'count')  -- #4571 W3
                                  ELSE public.crm_team_summary(v_date) END;

        WHEN 'find_records' THEN
          v_result := public.team_agent_records_find((v_args - 'time_zone') || jsonb_build_object('today', v_date));

        WHEN 'get_record' THEN
          IF jsonb_typeof(v_args->'id') IS DISTINCT FROM 'string' OR (v_args->>'id') !~* c_uuid THEN
            RAISE EXCEPTION '%', format('invalid_id: "%s" is not a record id. Use an id returned by find_records.',
              left(COALESCE(v_args->>'id', ''), 60)) USING ERRCODE = '22023';
          END IF;
          v_int := (v_lim->>'record_log_default')::integer;
          IF v_args ? 'activity_limit' AND jsonb_typeof(v_args->'activity_limit') <> 'null' THEN
            IF jsonb_typeof(v_args->'activity_limit') <> 'number' OR (v_args->>'activity_limit') !~ '^\d{1,3}$'
               OR (v_args->>'activity_limit')::integer NOT BETWEEN 1 AND (v_lim->>'record_log_max')::integer THEN
              RAISE EXCEPTION '%', format('invalid_arguments: "activity_limit" is missing or the wrong kind. Send a whole number from 1 to %s.',
                v_lim->>'record_log_max') USING ERRCODE = '22023';
            END IF;
            v_int := (v_args->>'activity_limit')::integer;
          END IF;
          v_g := public.crm_record_get((v_args->>'id')::uuid);
          v_result := jsonb_build_object(
            'record', v_g->'record',
            'links', v_g->'links',
            'demos', COALESCE(v_g->'demos', '[]'::jsonb),  -- #4571 W4: call_at, status, link source; never an email or the token
            'activity', COALESCE((SELECT jsonb_agg(e ORDER BY ord)
                                    FROM jsonb_array_elements(v_g->'activity') WITH ORDINALITY AS t(e, ord)
                                   WHERE ord <= v_int), '[]'::jsonb),
            'activity_shown', LEAST(v_int, jsonb_array_length(v_g->'activity')),
            'more_activity', jsonb_array_length(v_g->'activity') > v_int);

        WHEN 'check_names' THEN
          IF jsonb_typeof(v_args->'names') IS DISTINCT FROM 'array'
             OR jsonb_array_length(v_args->'names') < 1
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_args->'names') e
                         WHERE jsonb_typeof(e) <> 'string' OR char_length(e #>> '{}') > 160) THEN
            RAISE EXCEPTION 'invalid_arguments: "names" is missing or the wrong kind. Send a list of 1 to 50 names, each at most 160 characters.' USING ERRCODE = '22023';
          END IF;
          IF jsonb_array_length(v_args->'names') > (v_lim->>'items_per_request')::integer THEN
            RAISE EXCEPTION 'too_many_items: Send at most 50 items in one request. Split the rest into another request.' USING ERRCODE = '22023';
          END IF;
          v_rows := '[]'::jsonb;
          FOR v_name IN SELECT e FROM jsonb_array_elements(v_args->'names') WITH ORDINALITY AS t(e, ord) ORDER BY ord LOOP
            v_rows := v_rows || jsonb_build_array(
              jsonb_build_object('name', v_name #>> '{}')
              || public.crm_duplicate_check(v_args->>'pipeline', v_name #>> '{}', NULL));
          END LOOP;
          v_result := jsonb_build_object('pipeline', v_args->>'pipeline', 'names', v_rows);

        WHEN 'find_mingla_link' THEN
          IF jsonb_typeof(v_args->'query') IS DISTINCT FROM 'string' OR char_length(v_args->>'query') > 160 THEN
            RAISE EXCEPTION 'invalid_arguments: "query" is missing or the wrong kind. Send at least 2 and at most 160 characters of a name.' USING ERRCODE = '22023';
          END IF;
          v_result := public.crm_link_search(v_args->>'kind', v_args->>'query');

        WHEN 'list_beta_leads' THEN
          v_bool := true;
          IF v_args ? 'only_new' AND jsonb_typeof(v_args->'only_new') <> 'null' THEN
            IF jsonb_typeof(v_args->'only_new') <> 'boolean' THEN
              RAISE EXCEPTION 'invalid_arguments: "only_new" is missing or the wrong kind. Send true or false.' USING ERRCODE = '22023';
            END IF;
            v_bool := (v_args->>'only_new')::boolean;
          END IF;
          v_int := (v_lim->>'find_page_default')::integer;
          IF v_args ? 'limit' AND jsonb_typeof(v_args->'limit') <> 'null' THEN
            IF jsonb_typeof(v_args->'limit') <> 'number' OR (v_args->>'limit') !~ '^\d{1,3}$'
               OR (v_args->>'limit')::integer NOT BETWEEN 1 AND (v_lim->>'find_page_max')::integer THEN
              RAISE EXCEPTION '%', format('invalid_arguments: "limit" is missing or the wrong kind. Send a whole number from 1 to %s.',
                v_lim->>'find_page_max') USING ERRCODE = '22023';
            END IF;
            v_int := (v_args->>'limit')::integer;
          END IF;
          v_g := public.crm_beta_leads_list();
          SELECT COALESCE(jsonb_agg(e ORDER BY ord), '[]'::jsonb) INTO v_rows
          FROM (SELECT e, ord FROM jsonb_array_elements(v_g->'leads') WITH ORDINALITY AS t(e, ord)
                 WHERE NOT v_bool OR jsonb_typeof(e->'host') IS DISTINCT FROM 'object'
                 ORDER BY ord LIMIT v_int) s;
          v_result := jsonb_build_object('leads', v_rows, 'total', v_g->'total', 'new_count', v_g->'new_count',
                                         'only_new', v_bool, 'shown', jsonb_array_length(v_rows));

        WHEN 'check_contactable' THEN
          v_result := public.crm_contact_check(v_args->>'pipeline', v_args->'candidates');

        WHEN 'log_emails' THEN
          -- #4571 W6b: mail an agent read with its own Gmail access, matched
          -- to cards by email address. Mingla stores no mail key.
          IF jsonb_typeof(v_args->'mailbox') IS DISTINCT FROM 'string' THEN
            RAISE EXCEPTION 'invalid_arguments: "mailbox" is missing or the wrong kind. Send the address of the mailbox you read, such as info@usemingla.com.' USING ERRCODE = '22023';
          END IF;
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_args) AS k WHERE k NOT IN ('mailbox', 'messages', 'request_key')) THEN
            RAISE EXCEPTION 'unknown_field: log_emails takes mailbox, messages and request_key, nothing else.' USING ERRCODE = '22023';
          END IF;
          v_result := public.crm_email_log_ingest(v_args->>'mailbox', v_list);
          v_items := COALESCE((v_result->'counts'->>'logged')::integer, 0);
          v_sum := v_result->'counts';

        WHEN 'add_records' THEN
          -- The bulk add the browser uses, then one log entry for each new
          -- record that came with a first touch.
          v_g := public.crm_records_bulk_create(
            v_args->>'pipeline',
            (SELECT jsonb_agg(t.e - 'first_touch' ORDER BY t.ord) FROM jsonb_array_elements(v_list) WITH ORDINALITY AS t(e, ord)),
            v_rk || '-a');
          v_replay := COALESCE((v_g->>'replayed')::boolean, false);
          v_rows := '[]'::jsonb;
          FOR v_idx IN 0 .. jsonb_array_length(v_list) - 1 LOOP
            v_item := v_list->v_idx;
            v_touch := NULL;
            SELECT e INTO v_one FROM jsonb_array_elements(v_g->'created') AS e WHERE (e->>'index')::integer = v_idx;
            IF FOUND THEN
              v_c1 := v_c1 + 1;
              v_row := jsonb_build_object('index', v_idx, 'status', 'created', 'record', v_one->'record');
              IF v_item ? 'first_touch' AND jsonb_typeof(v_item->'first_touch') <> 'null' THEN
                BEGIN
                  IF jsonb_typeof(v_item->'first_touch') <> 'object' THEN
                    RAISE EXCEPTION 'invalid_entry: Send first_touch as one object with a channel, a direction and the message.' USING ERRCODE = '22023';
                  END IF;
                  v_two := public.crm_record_log((v_one->'record'->>'id')::uuid,
                             (v_item->'first_touch') || jsonb_build_object('kind', 'touch'),
                             v_rk || '-t' || v_idx);
                  IF COALESCE((v_two->>'replayed')::boolean, false) THEN
                    v_touch := jsonb_build_object('status', 'replayed', 'activity', v_two->'activity');
                  ELSE
                    v_touch := jsonb_build_object('status', 'logged', 'activity', v_two->'activity');
                    v_c4 := v_c4 + 1;
                  END IF;
                  v_row := v_row || jsonb_build_object('record', v_two->'record');
                EXCEPTION
                  WHEN invalid_parameter_value OR no_data_found OR insufficient_privilege THEN
                    v_m := regexp_match(SQLERRM, '^([a-z_]+): (.+)$');
                    v_touch := jsonb_build_object('status', 'refused', 'error', jsonb_build_object(
                      'token', COALESCE(v_m[1], 'refused'), 'message', COALESCE(v_m[2], 'That touch could not be logged.')));
                    v_c5 := v_c5 + 1;
                  WHEN others THEN
                    RAISE WARNING 'team_agent_call: add_records item % stopped the request (% %)', v_idx, SQLSTATE, SQLERRM;
                    RAISE EXCEPTION '%', format('try_again: Something went wrong on our side at item %s, so nothing in this request was saved. Send the same request again.', v_idx + 1)
                      USING ERRCODE = 'PT409';
                END;
              END IF;
            ELSE
              SELECT e INTO v_one FROM jsonb_array_elements(v_g->'skipped') AS e WHERE (e->>'index')::integer = v_idx;
              IF FOUND THEN
                v_c2 := v_c2 + 1;
                v_row := jsonb_build_object('index', v_idx, 'status', 'exists', 'existing', v_one->'existing',
                  'reason', CASE WHEN public.crm_name_key(regexp_replace(btrim(COALESCE(v_item->>'name', '')), '\s+', ' ', 'g'))
                                      = public.crm_name_key(COALESCE(v_one->'existing'->>'name', ''))
                                 THEN 'name' ELSE 'identifier' END);
                -- Every record this one matches is weighed: the strictest
                -- contact rule on any of them is the verdict.
                v_chk := NULL;
                BEGIN
                  v_chk := public.crm_contact_check(v_args->>'pipeline', jsonb_build_array(jsonb_strip_nulls(
                             jsonb_build_object('name', v_item->'name', 'identifiers', v_item->'identifiers'))))->'results'->0;
                EXCEPTION WHEN invalid_parameter_value THEN
                  v_chk := NULL;
                END;
                IF v_chk->>'verdict' IN ('exists', 'do_not_contact', 'warm_intro_only') THEN
                  v_row := v_row || jsonb_build_object('verdict', v_chk->'verdict', 'matches', v_chk->'matches');
                  IF v_row->>'reason' = 'identifier' THEN
                    v_row := v_row || jsonb_build_object('matched_on', (
                      SELECT m->'matched_on' FROM jsonb_array_elements(v_chk->'matches') AS m
                       WHERE m->'record'->>'id' = v_one->'existing'->>'id'));
                  END IF;
                END IF;
                IF v_item ? 'first_touch' AND jsonb_typeof(v_item->'first_touch') <> 'null' THEN
                  v_touch := jsonb_build_object('status', 'refused', 'error', jsonb_build_object('token', 'exists',
                    'message', 'This record was already there, so the touch was not logged. Use upsert_record or log_activity if it still applies.'));
                  v_c5 := v_c5 + 1;
                END IF;
              ELSE
                SELECT e INTO v_one FROM jsonb_array_elements(v_g->'invalid') AS e WHERE (e->>'index')::integer = v_idx;
                v_c3 := v_c3 + 1;
                v_m := regexp_match(COALESCE(v_one->>'error', ''), '^([a-z_]+): (.+)$');
                v_row := jsonb_build_object('index', v_idx, 'status', 'invalid', 'error', jsonb_build_object(
                  'token', COALESCE(v_m[1], 'invalid'), 'message', COALESCE(v_m[2], 'That record could not be added.')));
              END IF;
            END IF;
            IF v_touch IS NOT NULL THEN
              v_row := v_row || jsonb_build_object('touch', v_touch);
            END IF;
            v_rows := v_rows || jsonb_build_array(v_row);
          END LOOP;
          v_result := jsonb_build_object('results', v_rows,
            'counts', jsonb_build_object('created', v_c1, 'exists', v_c2, 'invalid', v_c3,
                                         'touches_logged', v_c4, 'touches_refused', v_c5),
            'replayed', v_replay);
          v_items := CASE WHEN v_replay THEN 0 ELSE v_c1 END + v_c4;
          v_sum := jsonb_build_object('created', CASE WHEN v_replay THEN 0 ELSE v_c1 END, 'exists', v_c2,
                                      'refused', v_c3 + v_c5, 'logged', v_c4, 'replayed', v_replay::integer);

        WHEN 'upsert_record' THEN
          -- Add it, or find it, and log this touch on it. A record that is
          -- already there is never changed by this tool.
          IF jsonb_typeof(v_args->'record') IS DISTINCT FROM 'object' THEN
            RAISE EXCEPTION 'invalid_arguments: "record" is missing or the wrong kind. Send one record as an object with at least a name.' USING ERRCODE = '22023';
          END IF;
          v_g := public.crm_record_create(v_args->>'pipeline', v_args->'record', v_rk || '-c');
          v_replay := COALESCE((v_g->>'replayed')::boolean, false);
          IF v_g->>'status' = 'created' THEN
            v_id := (v_g->'record'->>'id')::uuid;
            v_result := jsonb_build_object('status', 'created', 'record', v_g->'record', 'moved_to', v_g->'moved_to');
            v_c1 := CASE WHEN v_replay THEN 0 ELSE 1 END;
          ELSE
            v_id := (v_g->'existing'->>'id')::uuid;
            v_result := jsonb_strip_nulls(jsonb_build_object('reason', v_g->'reason', 'matched_on', v_g->'matched_on'))
                        || jsonb_build_object('status', 'exists', 'record', public.crm_record_get(v_id)->'record');
            v_c2 := 1;
            -- Every record this one matches is weighed: the strictest contact
            -- rule on any of them is the verdict.
            BEGIN
              v_chk := public.crm_contact_check(v_args->>'pipeline', jsonb_build_array(jsonb_strip_nulls(
                         jsonb_build_object('name', v_args->'record'->'name', 'identifiers', v_args->'record'->'identifiers'))))->'results'->0;
            EXCEPTION WHEN invalid_parameter_value THEN
              v_chk := NULL;
            END;
            IF v_chk->>'verdict' IN ('exists', 'do_not_contact', 'warm_intro_only') THEN
              v_result := v_result || jsonb_build_object('verdict', v_chk->'verdict', 'matches', v_chk->'matches');
            END IF;
          END IF;
          IF v_args ? 'touch' AND jsonb_typeof(v_args->'touch') <> 'null' THEN
            BEGIN
              IF jsonb_typeof(v_args->'touch') <> 'object' THEN
                RAISE EXCEPTION 'invalid_entry: Send touch as one object with a channel, a direction and the message.' USING ERRCODE = '22023';
              END IF;
              -- A first message is not logged when any record this one
              -- matches carries a contact rule.
              IF v_chk->>'verdict' IN ('do_not_contact', 'warm_intro_only')
                 AND (v_args->'touch'->>'direction') IS DISTINCT FROM 'inbound' THEN
                RAISE EXCEPTION '%', format('%s: "%s" is marked %s: %s. Nothing was logged. %s',
                    v_chk->>'verdict', v_chk->'record'->>'name',
                    CASE v_chk->>'verdict' WHEN 'do_not_contact' THEN 'Do not contact' ELSE 'Warm intro only' END,
                    v_chk->'record'->>'contact_rule_reason',
                    CASE v_chk->>'verdict' WHEN 'do_not_contact' THEN 'Do not message them; tell your person.'
                                           ELSE 'Ask your person to make the introduction.' END)
                  USING ERRCODE = '42501';
              END IF;
              v_two := public.crm_record_log(v_id, (v_args->'touch') || jsonb_build_object('kind', 'touch'), v_rk || '-u');
              IF COALESCE((v_two->>'replayed')::boolean, false) THEN
                v_touch := jsonb_build_object('status', 'replayed', 'activity', v_two->'activity');
              ELSE
                v_touch := jsonb_build_object('status', 'logged', 'activity', v_two->'activity');
                v_c4 := 1;
              END IF;
              v_result := v_result || jsonb_build_object('record', v_two->'record');
            EXCEPTION
              WHEN invalid_parameter_value OR no_data_found OR insufficient_privilege THEN
                v_m := regexp_match(SQLERRM, '^([a-z_]+): (.+)$');
                v_touch := jsonb_build_object('status', 'refused', 'error', jsonb_build_object(
                  'token', COALESCE(v_m[1], 'refused'), 'message', COALESCE(v_m[2], 'That touch could not be logged.')));
                v_c5 := 1;
            END;
            v_result := v_result || jsonb_build_object('touch', v_touch);
          END IF;
          v_result := v_result || jsonb_build_object('replayed', v_replay);
          v_items := v_c1 + v_c4;
          v_sum := jsonb_build_object('created', v_c1, 'exists', v_c2, 'logged', v_c4, 'refused', v_c5,
                                      'replayed', v_replay::integer);

        WHEN 'update_records', 'move_stage', 'set_owners', 'log_activity', 'record_reply' THEN
          v_rows := '[]'::jsonb;
          FOR v_idx IN 0 .. jsonb_array_length(v_list) - 1 LOOP
            v_item := v_list->v_idx;
            BEGIN
              IF jsonb_typeof(v_item->'id') IS DISTINCT FROM 'string' OR (v_item->>'id') !~* c_uuid THEN
                RAISE EXCEPTION '%', format('invalid_id: "%s" is not a record id. Use an id returned by find_records.',
                  left(COALESCE(v_item->>'id', ''), 60)) USING ERRCODE = '22023';
              END IF;
              v_id := (v_item->>'id')::uuid;
              v_row := jsonb_build_object('index', v_idx, 'id', v_id);

              IF v_tool = 'update_records' THEN
                  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) AS k WHERE k NOT IN ('id', 'changes')) THEN
                    RAISE EXCEPTION 'unknown_field: An update takes id and changes, nothing else.' USING ERRCODE = '22023';
                  END IF;
                  v_one := public.crm_record_update(v_id, v_item->'changes');
                  IF COALESCE((v_one->>'changed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'updated', 'record', v_one->'record', 'moved_to', v_one->'moved_to');
                    v_c1 := v_c1 + 1;
                  ELSE
                    v_row := v_row || jsonb_build_object('status', 'unchanged', 'record', v_one->'record');
                    v_c2 := v_c2 + 1;
                  END IF;

                ELSIF v_tool = 'move_stage' THEN
                  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) AS k WHERE k NOT IN ('id', 'to', 'expected_from', 'reason')) THEN
                    RAISE EXCEPTION 'unknown_field: A move takes id, to, expected_from and reason, nothing else.' USING ERRCODE = '22023';
                  END IF;
                  IF jsonb_typeof(v_item->'expected_from') IS DISTINCT FROM 'string' OR btrim(v_item->>'expected_from') = '' THEN
                    RAISE EXCEPTION '%', format('invalid_arguments: "moves[%s].expected_from" is missing or the wrong kind. Send the stage you saw the card in.', v_idx)
                      USING ERRCODE = '22023';
                  END IF;
                  v_one := public.crm_record_move_stage(v_id, v_item->>'to', v_item->>'reason', v_item->>'expected_from');
                  IF COALESCE((v_one->>'changed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'moved', 'record', v_one->'record', 'activity_id', v_one->'activity_id');
                    v_c1 := v_c1 + 1;
                  ELSE
                    v_row := v_row || jsonb_build_object('status', 'already_there', 'record', v_one->'record');
                    v_c2 := v_c2 + 1;
                  END IF;

                ELSIF v_tool = 'set_owners' THEN
                  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) AS k WHERE k NOT IN ('id', 'owner_emails', 'watcher_emails'))  -- #4571 W3
                     OR jsonb_typeof(v_item->'owner_emails') IS DISTINCT FROM 'array'
                     OR jsonb_array_length(v_item->'owner_emails') > 10
                     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_item->'owner_emails') AS e WHERE jsonb_typeof(e) <> 'string') THEN
                    RAISE EXCEPTION 'invalid_owners: Send owner_emails as a list of at most 10 team email addresses. An empty list means unassigned.' USING ERRCODE = '22023';
                  END IF;
                  -- #4571 W3: watcher_emails (optional, 0 to 10) is the whole watcher list; both lists are written in one step.
                  IF v_item ? 'watcher_emails' AND (jsonb_typeof(v_item->'watcher_emails') IS DISTINCT FROM 'array'
                     OR jsonb_array_length(v_item->'watcher_emails') > 10
                     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_item->'watcher_emails') AS e WHERE jsonb_typeof(e) <> 'string')) THEN
                    RAISE EXCEPTION 'invalid_watchers: Send watcher_emails as a list of at most 10 team email addresses. An empty list means nobody watches.' USING ERRCODE = '22023';
                  END IF;
                  v_one := CASE WHEN v_item ? 'watcher_emails'
                    THEN public.crm_record_set_people(v_id, ARRAY(SELECT jsonb_array_elements_text(v_item->'owner_emails')),
                                                     ARRAY(SELECT jsonb_array_elements_text(v_item->'watcher_emails')), NULL)
                    ELSE public.crm_record_set_owners(v_id, ARRAY(SELECT jsonb_array_elements_text(v_item->'owner_emails'))) END;
                  IF COALESCE((v_one->>'changed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'updated', 'record', v_one->'record');
                    v_c1 := v_c1 + 1;
                  ELSE
                    v_row := v_row || jsonb_build_object('status', 'unchanged', 'record', v_one->'record');
                    v_c2 := v_c2 + 1;
                  END IF;

                ELSIF v_tool = 'log_activity' THEN
                  v_one := public.crm_record_log(v_id, v_item - 'id', v_rk || '-l' || v_idx);
                  IF COALESCE((v_one->>'replayed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'replayed', 'activity', v_one->'activity', 'record', v_one->'record');
                    v_c3 := v_c3 + 1;
                  ELSE
                    v_row := v_row || jsonb_build_object('status', 'logged', 'activity', v_one->'activity', 'record', v_one->'record');
                    v_c1 := v_c1 + 1;
                  END IF;
                  -- #4571 W6b (carry-over from W2): the next stage crm_record_log
                  -- suggests goes back to the agent. It is never applied.
                  v_row := v_row || jsonb_strip_nulls(jsonb_build_object('suggest_stage', v_one->'suggest_stage'));

                ELSE
                  -- record_reply: the inbound touch, then the card moves to
                  -- Replied (or to the stage asked for) when that applies.
                  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) AS k
                              WHERE k NOT IN ('id', 'channel', 'body', 'occurred_at', 'reply_class', 'message_ref', 'move_to', 'reason')) THEN
                    RAISE EXCEPTION 'unknown_field: A reply takes id, channel, body, occurred_at, reply_class, message_ref, move_to and reason, nothing else.' USING ERRCODE = '22023';
                  END IF;
                  IF jsonb_typeof(v_item->'body') IS DISTINCT FROM 'string' OR btrim(v_item->>'body') = '' THEN
                    RAISE EXCEPTION 'invalid_body: Record what they said, word for word.' USING ERRCODE = '22023';
                  END IF;
                  v_one := public.crm_record_log(v_id,
                    jsonb_strip_nulls(jsonb_build_object(
                      'kind', 'touch', 'direction', 'inbound', 'channel', v_item->'channel', 'body', v_item->'body',
                      'occurred_at', v_item->'occurred_at', 'reply_class', v_item->'reply_class',
                      'message_ref', v_item->'message_ref')),
                    v_rk || '-r' || v_idx);
                  v_moved := NULL;
                  v_note := NULL;
                  IF COALESCE((v_one->>'replayed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'replayed', 'activity', v_one->'activity',
                                                         'record', v_one->'record', 'moved_to', NULL);
                    v_c3 := v_c3 + 1;
                  ELSE
                    v_pipe  := v_one->'record'->>'pipeline';
                    v_stage := v_one->'record'->>'stage';
                    v_to    := NULLIF(btrim(COALESCE(v_item->>'move_to', '')), '');
                    IF v_to IS NULL THEN
                      IF COALESCE((public.crm_stage_def(v_pipe, v_stage)->>'terminal')::boolean, false) THEN
                        v_note := format('This card is in %s, so it stayed there. Move it yourself if they are back.',
                                         public.crm_stage_def(v_pipe, v_stage)->>'label');
                      ELSE
                        -- #4847 S24.1: a reply never moves a card; sequences on it stop (both pipelines).
                        v_note := format('A reply never moves a card. It stays in %s, and any emails running on it have stopped.',
                                         public.crm_stage_def(v_pipe, v_stage)->>'label');
                      END IF;
                    END IF;
                    v_two := NULL;
                    IF v_to IS NOT NULL THEN
                      BEGIN
                        v_two := public.crm_record_move_stage(v_id, v_to, v_item->>'reason', v_stage);
                        IF COALESCE((v_two->>'changed')::boolean, false) THEN
                          v_moved := v_to;
                          v_c2 := v_c2 + 1;
                        END IF;
                      EXCEPTION WHEN invalid_parameter_value OR no_data_found OR insufficient_privilege THEN
                        v_two := NULL;
                        v_note := SQLERRM;
                      END;
                    END IF;
                    v_row := v_row || jsonb_build_object('status', 'logged', 'activity', v_one->'activity',
                      'record', COALESCE(v_two->'record', v_one->'record'), 'moved_to', v_moved)
                      || jsonb_strip_nulls(jsonb_build_object('move_note', v_note));
                    v_c1 := v_c1 + 1;
                  END IF;
              END IF;
            EXCEPTION
              WHEN invalid_parameter_value OR no_data_found OR insufficient_privilege THEN
                v_m := regexp_match(SQLERRM, '^([a-z_]+): (.+)$');
                v_row := jsonb_build_object('index', v_idx, 'id', v_item->'id', 'status', 'error',
                  'error', jsonb_build_object('token', COALESCE(v_m[1], 'refused'),
                                              'message', COALESCE(v_m[2], 'That item was refused.')));
                v_c4 := v_c4 + 1;
              WHEN others THEN
                RAISE WARNING 'team_agent_call: % item % stopped the request (% %)', v_tool, v_idx, SQLSTATE, SQLERRM;
                RAISE EXCEPTION '%', format('try_again: Something went wrong on our side at item %s, so nothing in this request was saved. Send the same request again.', v_idx + 1)
                  USING ERRCODE = 'PT409';
            END;
            v_rows := v_rows || jsonb_build_array(v_row);
          END LOOP;
          v_result := jsonb_build_object('results', v_rows, 'counts', CASE v_tool
            WHEN 'update_records' THEN jsonb_build_object('updated', v_c1, 'unchanged', v_c2, 'error', v_c4)
            WHEN 'move_stage'     THEN jsonb_build_object('moved', v_c1, 'already_there', v_c2, 'error', v_c4)
            WHEN 'set_owners'     THEN jsonb_build_object('updated', v_c1, 'unchanged', v_c2, 'error', v_c4)
            WHEN 'log_activity'   THEN jsonb_build_object('logged', v_c1, 'replayed', v_c3, 'error', v_c4)
            ELSE jsonb_build_object('logged', v_c1, 'moved', v_c2, 'replayed', v_c3, 'error', v_c4) END);
          v_items := v_c1;
          v_sum := CASE v_tool
            WHEN 'update_records' THEN jsonb_build_object('updated', v_c1, 'unchanged', v_c2, 'refused', v_c4)
            WHEN 'move_stage'     THEN jsonb_build_object('moved', v_c1, 'unchanged', v_c2, 'refused', v_c4)
            WHEN 'set_owners'     THEN jsonb_build_object('updated', v_c1, 'unchanged', v_c2, 'refused', v_c4)
            WHEN 'log_activity'   THEN jsonb_build_object('logged', v_c1, 'replayed', v_c3, 'refused', v_c4)
            ELSE jsonb_build_object('logged', v_c1, 'moved', v_c2, 'replayed', v_c3, 'refused', v_c4) END;

        ELSE
          RAISE EXCEPTION 'unknown_tool: That tool does not exist. Call tools/list to see what is available.' USING ERRCODE = '22023';
      END CASE;
    END IF;
    v_ok := true;
  EXCEPTION WHEN others THEN
    v_items := 0;
    v_sum := '{}'::jsonb;
    v_m := regexp_match(SQLERRM, '^([a-z_]+): (.+)$');
    IF v_m IS NOT NULL THEN
      v_token := v_m[1];
      v_words := v_m[2];
    ELSE
      v_token := 'server_error';
      v_words := 'Something went wrong on our side. Nothing was saved. Send the same request again.';
      RAISE WARNING 'team_agent_call: tool % ended with an unexpected error (% %)', v_tool, SQLSTATE, SQLERRM;
    END IF;
  END;

  -- Counts only: never a name, an argument or a result.
  UPDATE public.team_agent_calls
     SET outcome = CASE WHEN v_ok THEN 'ok' ELSE left(v_token, 60) END,
         items = v_items,
         summary = v_sum,
         duration_ms = LEAST(2147483647, GREATEST(0, round(extract(epoch FROM (clock_timestamp() - v_started)) * 1000)))::integer
   WHERE id = v_call;

  IF v_ok THEN
    -- "dates" is there for a tool that depends on a date: the date and the
    -- time zone that answer was worked out for.
    RETURN jsonb_strip_nulls(jsonb_build_object('dates', v_dates))
           || jsonb_build_object('ok', true, 'result', v_result, 'me', v_me);
  END IF;
  RETURN jsonb_build_object('ok', false, 'error', jsonb_build_object('token', v_token, 'message', v_words), 'me', v_me);
END;
$function$

;

