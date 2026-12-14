-- Issue #4847 M4 (P2): grading lives in tables (Spec 3/8 M4; S8, S20, S22.5 to
-- S22.8, S26.8, S26.10, S34.3, S37; Q12, Q13, Q15, Q17; Seth 10 Dec: anyone can
-- edit grading questions and rubrics, with a reason, logged).
--
--   1. grading_questions (the bank), grading_rubrics (one per ICP),
--      grading_rubric_versions (append-only: a save is a new version) and
--      crm_grade_answers (a card's answers per pipeline). RLS on, no policies,
--      service_role only; every client path is a SECURITY DEFINER RPC.
--   2. A version keeps a SNAPSHOT of its questions (key, answers and their
--      points), so the score of a version never changes after it is saved
--      (S8.3, S37.11: cards graded earlier keep version n and their grade).
--   3. grading_score(answers, version): score, grade, missing questions and the
--      rule applied. Cut-offs A from 40, B from 30 by default. Rules beat points:
--      a "max" rule (no paid sales: always C) caps the grade, a "min" rule
--      (big sellers never below B) floors it. With a question unanswered the
--      grade is null, unless a max-C rule already decides it.
--   4. crm_4847_regrade: scores a card's confirmed answers on its rubric and
--      writes grade, score, version and source 'score' on its pipeline row
--      (S8.10: answering again goes back to the scored grade). A drop from A or
--      B to C applies the version's grade_actions.C.park (S22.8).
--   5. RPCs: grading_answers_save, grading_rubric_save, grading_question_save,
--      grading_question_retire, grading_rubrics_get, grading_questions_get,
--      grading_card_get. crm_record_set_grade_by_hand is replaced so the score
--      stays as answered (S8.10) and only the grade shows "set by hand".
--   6. Seed: the v21 design's question bank (26 questions) and one rubric per
--      active ICP (7 hosts, 2 creators), version 1, A from 40, B from 30, the
--      default per-grade actions (A: tell the owner, call within 15 minutes;
--      B: Next up only; C: park 90 days). UNVERIFIED (Spec 8/8 §11): the live
--      Paid Host demo forms' exact questions and bands were not read from
--      production in this build; the seed is the design v21 bank (script.js QB
--      and RB), which Seth approved. Anyone can change it in Grading with a reason.
--   7. Closes two P1 [TRANSITIONAL] hooks: crm_icp_add's copy_rubric_from now
--      copies that ICP's live rubric (trigger on crm_icp_events), and a new main
--      ICP re-grades the card on that rubric (trigger on crm_record_icps;
--      answers both rubrics share carry over, S34.3).
--
-- INVARIANTS (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_p2_grading_rotation.implementor.pg17.test.sql):
-- MINGLA-INVARIANT: I-GRADING-VERSIONS-APPEND-ONLY | issue #4847 | trigger grading_4847_versions_frozen refuses UPDATE and DELETE on grading_rubric_versions
-- MINGLA-INVARIANT: I-GRADING-RULES-BEAT-POINTS | issue #4847 | grading_score applies min rules, then max rules, after the cut-offs
--
-- Probe (read-only):
--   Before: select count(*) from information_schema.tables where table_name like 'grading_%';  -- 0
--   After:  select r.pipeline, r.icp, v.version from grading_rubrics r join grading_rubric_versions v on v.id = r.live_version_id;
--             -- one row per active ICP (hosts 7, creators 2), version 1
--           select grading_score('{}'::jsonb, (select live_version_id from grading_rubrics limit 1))->>'grade';  -- null
--           select count(*) from crm_record_pipelines where grade is not null;  -- unchanged (0 on merge day)
--
-- ROLLBACK (manual): drop the triggers crm_4847_icp_rubric_copy and
-- crm_4847_main_icp_regrade; restore crm_record_set_grade_by_hand from
-- 20290114044847_issue_4847_m3_record_pipelines.sql; ALTER TABLE
-- crm_record_pipelines DROP CONSTRAINT crm_record_pipelines_rubric_version_fk;
-- drop the functions added here; DROP TABLE crm_grade_answers,
-- grading_rubric_versions (after rubrics.live_version_id is cleared),
-- grading_rubrics, grading_questions.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.grading_questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text UNIQUE NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  form_wording  text NOT NULL CHECK (char_length(btrim(form_wording)) BETWEEN 1 AND 200),
  call_wording  text NOT NULL CHECK (char_length(btrim(call_wording)) BETWEEN 1 AND 300),
  answers       jsonb NOT NULL,       -- [{key,label,points,ng_band?,us_band?}] exactly 3 (S8.2, S8.15)
  expires_rule  jsonb NOT NULL DEFAULT '{"kind":"never"}',  -- never | months{n} | days{n} | given_date (S22.7)
  retired_at    timestamptz,
  retired_by    text,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text,
  updated_at    timestamptz,
  CHECK ((retired_at IS NULL) = (retired_by IS NULL))
);

CREATE TABLE public.grading_rubrics (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pipeline        text NOT NULL,
  icp             text NOT NULL,
  live_version_id uuid,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (pipeline, icp) REFERENCES public.crm_icps(pipeline, id),
  UNIQUE (pipeline, icp)
);

CREATE TABLE public.grading_rubric_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rubric_id     uuid NOT NULL REFERENCES public.grading_rubrics(id),
  version       integer NOT NULL CHECK (version >= 1),
  questions     jsonb NOT NULL,     -- [{question_id,key,order,points_override?,answers:[{key,points}]}] (snapshot)
  cutoffs       jsonb NOT NULL DEFAULT '{"A":40,"B":30}',
  rules         jsonb NOT NULL DEFAULT '[]',  -- [{if:{question,answer}, max|min:'A'|'B'|'C', label}] (S8.4)
  grade_actions jsonb NOT NULL,     -- {A|B|C:{dest,automation_id,notify:{to,email?},call_by_minutes?,park?}} (S37)
  created_by    text NOT NULL,
  reason        text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rubric_id, version)
);
ALTER TABLE public.grading_rubrics
  ADD CONSTRAINT grading_rubrics_live_version_fk FOREIGN KEY (live_version_id) REFERENCES public.grading_rubric_versions(id);

CREATE TABLE public.crm_grade_answers (
  record_id   uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  pipeline    text NOT NULL CHECK (pipeline IN ('hosts','creators')),
  question_id uuid NOT NULL REFERENCES public.grading_questions(id),
  answer_key  text NOT NULL,
  source      text NOT NULL CHECK (source IN ('form','scheduler','call','panel','connector','transcript','suggested')),
  confirmed   boolean NOT NULL DEFAULT true,        -- suggested answers stay false until a person confirms (S8.20)
  answered_by text,
  answered_at timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz,
  PRIMARY KEY (record_id, pipeline, question_id),
  CHECK (confirmed OR source = 'suggested')
);
CREATE INDEX crm_grade_answers_expiring ON public.crm_grade_answers (expires_at) WHERE expires_at IS NOT NULL;

ALTER TABLE public.crm_record_pipelines
  ADD CONSTRAINT crm_record_pipelines_rubric_version_fk FOREIGN KEY (rubric_version_id) REFERENCES public.grading_rubric_versions(id);

ALTER TABLE public.grading_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grading_rubrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grading_rubric_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_grade_answers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.grading_questions, public.grading_rubrics, public.grading_rubric_versions, public.crm_grade_answers
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.grading_questions, public.grading_rubrics, public.grading_rubric_versions, public.crm_grade_answers
  TO service_role;

-- #4847 gate for INVARIANT grading-versions-append-only.
CREATE FUNCTION public.grading_4847_versions_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'version_frozen: A saved rubric version never changes. Save the rubric again to make a new version.'
    USING ERRCODE = '22023';
END;
$$;
REVOKE ALL ON FUNCTION public.grading_4847_versions_frozen() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER grading_4847_versions_frozen BEFORE UPDATE OR DELETE ON public.grading_rubric_versions
  FOR EACH ROW EXECUTE FUNCTION public.grading_4847_versions_frozen();

-- ---------------------------------------------------------------------------
-- 2. Shape checks
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.grading_4847_grade_rank(p_grade text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT CASE p_grade WHEN 'A' THEN 3 WHEN 'B' THEN 2 WHEN 'C' THEN 1 END $$;
GRANT EXECUTE ON FUNCTION public.grading_4847_grade_rank(text) TO service_role;

-- Three answers, keys a/b/c-like and distinct, labels 1-80, whole points 0-100.
CREATE FUNCTION public.grading_4847_check_answers(p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE a jsonb; v_keys text[] := ARRAY[]::text[];
BEGIN
  IF jsonb_typeof(p_answers) IS DISTINCT FROM 'array' OR jsonb_array_length(p_answers) <> 3 THEN
    RAISE EXCEPTION 'invalid_answers: A question has exactly three answers.' USING ERRCODE = '22023';
  END IF;
  FOR a IN SELECT * FROM jsonb_array_elements(p_answers) LOOP
    IF jsonb_typeof(a) <> 'object' OR COALESCE(a->>'key', '') !~ '^[a-z][a-z0-9_]{0,19}$'
       OR char_length(btrim(COALESCE(a->>'label', ''))) NOT BETWEEN 1 AND 80
       OR jsonb_typeof(a->'points') IS DISTINCT FROM 'number' OR (a->>'points')::numeric NOT BETWEEN 0 AND 100
       OR (a->>'points')::numeric <> trunc((a->>'points')::numeric)
       OR (a ? 'ng_band' AND char_length(btrim(COALESCE(a->>'ng_band', ''))) NOT BETWEEN 1 AND 80)
       OR (a ? 'us_band' AND char_length(btrim(COALESCE(a->>'us_band', ''))) NOT BETWEEN 1 AND 80) THEN
      RAISE EXCEPTION 'invalid_answers: Each answer has a short key, a label of 1 to 80 characters and whole points from 0 to 100.'
        USING ERRCODE = '22023';
    END IF;
    IF a->>'key' = ANY (v_keys) THEN
      RAISE EXCEPTION 'invalid_answers: The three answers need different keys.' USING ERRCODE = '22023';
    END IF;
    v_keys := v_keys || (a->>'key');
  END LOOP;
  RETURN p_answers;
END;
$$;
GRANT EXECUTE ON FUNCTION public.grading_4847_check_answers(jsonb) TO service_role;

CREATE FUNCTION public.grading_4847_check_expires(p_rule jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF jsonb_typeof(p_rule) = 'object' AND (
       (p_rule->>'kind' IN ('never', 'given_date') AND (SELECT count(*) FROM jsonb_object_keys(p_rule)) = 1)
    OR (p_rule->>'kind' IN ('months', 'days') AND jsonb_typeof(p_rule->'n') = 'number'
        AND (p_rule->>'n')::numeric BETWEEN 1 AND 730 AND (p_rule->>'n')::numeric = trunc((p_rule->>'n')::numeric))) THEN
    RETURN p_rule;
  END IF;
  RAISE EXCEPTION 'invalid_expiry: An answer goes stale never, on the date they gave, or after a number of months or days.'
    USING ERRCODE = '22023';
END;
$$;
GRANT EXECUTE ON FUNCTION public.grading_4847_check_expires(jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The score (pure: reads only the version, which never changes)
-- ---------------------------------------------------------------------------
-- p_answers: {"<question key>": "<answer key>", ...}. Returns
-- {score, grade, missing[], rule_applied, version_id}. STABLE rather than the
-- spec's IMMUTABLE: it reads the (append-only) version row, and STABLE is the
-- honest marker for a function that reads a table.
CREATE FUNCTION public.grading_score(p_answers jsonb, p_rubric_version uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v public.grading_rubric_versions; q jsonb; r jsonb; v_ans text; v_pts integer;
  v_score integer := 0; v_missing text[] := ARRAY[]::text[]; v_grade text; v_rule text; v_cap text;
BEGIN
  SELECT * INTO v FROM public.grading_rubric_versions x WHERE x.id = p_rubric_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_version: That rubric version does not exist.' USING ERRCODE = '22023';
  END IF;
  FOR q IN SELECT e FROM jsonb_array_elements(v.questions) e ORDER BY (e->>'order')::integer LOOP
    v_ans := COALESCE(p_answers, '{}'::jsonb)->>(q->>'key');
    SELECT (a->>'points')::integer INTO v_pts FROM jsonb_array_elements(q->'answers') a WHERE a->>'key' = v_ans;
    IF v_ans IS NULL OR v_pts IS NULL THEN
      v_missing := v_missing || (q->>'key');
    ELSE
      v_score := v_score + v_pts;
    END IF;
  END LOOP;
  IF cardinality(v_missing) = 0 THEN
    v_grade := CASE WHEN v_score >= (v.cutoffs->>'A')::integer THEN 'A'
                    WHEN v_score >= (v.cutoffs->>'B')::integer THEN 'B' ELSE 'C' END;
  END IF;
  -- Rules beat points: floors first (only on a full set), then caps.
  FOR r IN SELECT e FROM jsonb_array_elements(v.rules) e LOOP
    CONTINUE WHEN NOT (r ? 'min') OR v_grade IS NULL
               OR COALESCE(p_answers, '{}'::jsonb)->>(r->'if'->>'question') IS DISTINCT FROM r->'if'->>'answer';
    IF public.grading_4847_grade_rank(v_grade) < public.grading_4847_grade_rank(r->>'min') THEN
      v_grade := r->>'min';
      v_rule := r->>'label';
    END IF;
  END LOOP;
  FOR r IN SELECT e FROM jsonb_array_elements(v.rules) e LOOP
    CONTINUE WHEN NOT (r ? 'max')
               OR COALESCE(p_answers, '{}'::jsonb)->>(r->'if'->>'question') IS DISTINCT FROM r->'if'->>'answer';
    v_cap := r->>'max';
    IF v_grade IS NULL AND v_cap = 'C' THEN
      v_grade := 'C';            -- a cap at C decides the grade whatever the other answers are
      v_rule := r->>'label';
    ELSIF v_grade IS NOT NULL AND public.grading_4847_grade_rank(v_grade) > public.grading_4847_grade_rank(v_cap) THEN
      v_grade := v_cap;
      v_rule := r->>'label';
    END IF;
  END LOOP;
  RETURN jsonb_build_object('score', v_score, 'grade', v_grade, 'missing', to_jsonb(v_missing),
                            'answered', jsonb_array_length(v.questions) - cardinality(v_missing),
                            'rule_applied', v_rule, 'version_id', v.id, 'version', v.version);
END;
$$;
REVOKE ALL ON FUNCTION public.grading_score(jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_score(jsonb, uuid) TO authenticated, service_role;

-- A rubric's questions as a snapshot: [{question_id,key,order,points_override,answers:[{key,points}]}].
-- p_items: [{key, points?:[n,n,n]}] in order.
CREATE FUNCTION public.grading_4847_snapshot(p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE it jsonb; o integer := 0; q public.grading_questions; v_out jsonb := '[]'::jsonb; v_seen text[] := ARRAY[]::text[];
        v_ans jsonb; v_over jsonb; i integer;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'invalid_questions: A rubric has 1 to 10 questions from the bank.' USING ERRCODE = '22023';
  END IF;
  FOR it IN SELECT e FROM jsonb_array_elements(p_items) e LOOP
    o := o + 1;
    SELECT * INTO q FROM public.grading_questions x WHERE x.key = it->>'key';
    IF NOT FOUND OR q.retired_at IS NOT NULL THEN
      RAISE EXCEPTION '%', format('invalid_question: %s is not a question in the bank.', COALESCE(it->>'key', '(none)')) USING ERRCODE = '22023';
    END IF;
    IF q.key = ANY (v_seen) THEN
      RAISE EXCEPTION '%', format('invalid_questions: %s is in the rubric twice.', q.key) USING ERRCODE = '22023';
    END IF;
    v_seen := v_seen || q.key;
    v_over := it->'points';
    IF v_over IS NOT NULL AND jsonb_typeof(v_over) <> 'null' THEN
      IF jsonb_typeof(v_over) <> 'array' OR jsonb_array_length(v_over) <> 3
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_over) p WHERE jsonb_typeof(p) <> 'number'
                      OR p::text::numeric NOT BETWEEN 0 AND 100 OR p::text::numeric <> trunc(p::text::numeric)) THEN
        RAISE EXCEPTION 'invalid_points: Points are three whole numbers from 0 to 100.' USING ERRCODE = '22023';
      END IF;
    ELSE
      v_over := NULL;
    END IF;
    v_ans := '[]'::jsonb;
    FOR i IN 0..2 LOOP
      v_ans := v_ans || jsonb_build_array(jsonb_build_object(
        'key', q.answers->i->>'key',
        'points', COALESCE((v_over->>i)::integer, (q.answers->i->>'points')::integer)));
    END LOOP;
    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'question_id', q.id, 'key', q.key, 'order', o, 'points_override', v_over, 'answers', v_ans)));
  END LOOP;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.grading_4847_snapshot(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grading_4847_snapshot(jsonb) TO service_role;

CREATE FUNCTION public.grading_4847_check_rubric(p_questions jsonb, p_cutoffs jsonb, p_rules jsonb, p_actions jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE r jsonb; g text; a jsonb;
BEGIN
  IF jsonb_typeof(p_cutoffs) IS DISTINCT FROM 'object' OR jsonb_typeof(p_cutoffs->'A') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_cutoffs->'B') IS DISTINCT FROM 'number'
     OR (p_cutoffs->>'B')::numeric < 0 OR (p_cutoffs->>'A')::numeric <= (p_cutoffs->>'B')::numeric THEN
    RAISE EXCEPTION 'invalid_cutoffs: Set A above B, both whole numbers from 0.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_rules) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_rules: Rules are a list.' USING ERRCODE = '22023';
  END IF;
  FOR r IN SELECT e FROM jsonb_array_elements(p_rules) e LOOP
    IF jsonb_typeof(r) <> 'object' OR jsonb_typeof(r->'if') IS DISTINCT FROM 'object'
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_questions) q, jsonb_array_elements(q->'answers') x
                       WHERE q->>'key' = r->'if'->>'question' AND x->>'key' = r->'if'->>'answer')
       OR ((r ? 'max') = (r ? 'min'))
       OR COALESCE(r->>'max', r->>'min') NOT IN ('A','B','C')
       OR char_length(btrim(COALESCE(r->>'label', ''))) NOT BETWEEN 1 AND 80 THEN
      RAISE EXCEPTION 'invalid_rules: Each rule names one of the rubric''s answers, a highest or lowest grade, and a short label.'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF jsonb_typeof(p_actions) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid_grade_actions: Say what each grade does (A, B and C).' USING ERRCODE = '22023';
  END IF;
  FOREACH g IN ARRAY ARRAY['A','B','C'] LOOP
    a := p_actions->g;
    IF jsonb_typeof(a) IS DISTINCT FROM 'object'
       OR (a ? 'dest' AND jsonb_typeof(a->'dest') <> 'null' AND (
             jsonb_typeof(a->'dest') <> 'object' OR a->'dest'->>'kind' NOT IN ('scheduler','page','message')
          OR (a->'dest'->>'kind' = 'scheduler' AND COALESCE(a->'dest'->>'scheduler_key', '') = '')
          OR (a->'dest'->>'kind' = 'page' AND COALESCE(a->'dest'->>'url', '') !~ '^https://')
          OR (a->'dest'->>'kind' = 'message' AND COALESCE(a->'dest'->>'template', '') = '')))
       OR jsonb_typeof(a->'notify') IS DISTINCT FROM 'object'
       OR a->'notify'->>'to' NOT IN ('owner','rotation','person','none')
       OR (a->'notify'->>'to' = 'person' AND COALESCE(a->'notify'->>'email', '') = '')
       OR (a ? 'park' AND jsonb_typeof(a->'park') <> 'null' AND (
             jsonb_typeof(a->'park'->'days') IS DISTINCT FROM 'number' OR (a->'park'->>'days')::numeric NOT BETWEEN 1 AND 366))
       OR (a ? 'call_by_minutes' AND jsonb_typeof(a->'call_by_minutes') <> 'null'
           AND (jsonb_typeof(a->'call_by_minutes') <> 'number' OR (a->>'call_by_minutes')::numeric NOT BETWEEN 1 AND 1440)) THEN
      RAISE EXCEPTION '%', format('invalid_grade_actions: Grade %s needs where they go (a scheduler, a page or a message, or none), who is told, and optionally a park length.', g)
        USING ERRCODE = '22023';
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.grading_4847_check_rubric(jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grading_4847_check_rubric(jsonb, jsonb, jsonb, jsonb) TO service_role;

-- Writes version n+1 and makes it live (the one writer of versions).
CREATE FUNCTION public.grading_4847_new_version(p_rubric uuid, p_items jsonb, p_cutoffs jsonb, p_rules jsonb, p_actions jsonb,
                                                p_actor text, p_reason text) RETURNS public.grading_rubric_versions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_snap jsonb; v_n integer; v_row public.grading_rubric_versions;
BEGIN
  v_snap := public.grading_4847_snapshot(p_items);
  PERFORM public.grading_4847_check_rubric(v_snap, p_cutoffs, p_rules, p_actions);
  PERFORM 1 FROM public.grading_rubrics r WHERE r.id = p_rubric FOR UPDATE;
  SELECT COALESCE(max(x.version), 0) + 1 INTO v_n FROM public.grading_rubric_versions x WHERE x.rubric_id = p_rubric;
  INSERT INTO public.grading_rubric_versions (rubric_id, version, questions, cutoffs, rules, grade_actions, created_by, reason)
  VALUES (p_rubric, v_n, v_snap, jsonb_build_object('A', (p_cutoffs->>'A')::integer, 'B', (p_cutoffs->>'B')::integer),
          p_rules, p_actions, p_actor, p_reason)
  RETURNING * INTO v_row;
  UPDATE public.grading_rubrics SET live_version_id = v_row.id WHERE id = p_rubric;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.grading_4847_new_version(uuid, jsonb, jsonb, jsonb, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grading_4847_new_version(uuid, jsonb, jsonb, jsonb, jsonb, text, text) TO service_role;

-- The items of a version, back in the shape grading_rubric_save takes.
CREATE FUNCTION public.grading_4847_items(p_version uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', q->>'key', 'points', q->'points_override'))
                            ORDER BY (q->>'order')::integer), '[]'::jsonb)
    FROM public.grading_rubric_versions v, jsonb_array_elements(v.questions) q
   WHERE v.id = p_version
$$;
REVOKE ALL ON FUNCTION public.grading_4847_items(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grading_4847_items(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. A card's grade
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.grading_4847_main_rubric(p_record uuid, p_pipeline text) RETURNS public.grading_rubrics
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT r.* FROM public.crm_record_icps i
    JOIN public.grading_rubrics r ON r.pipeline = i.pipeline AND r.icp = i.icp
   WHERE i.record_id = p_record AND i.pipeline = p_pipeline AND i.is_main
$$;
REVOKE ALL ON FUNCTION public.grading_4847_main_rubric(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grading_4847_main_rubric(uuid, text) TO service_role;

-- The card's confirmed answers as {question key: answer key}. A stale answer
-- still counts: the grade stays until the question is asked again (S22.5).
CREATE FUNCTION public.grading_4847_card_answers(p_record uuid, p_pipeline text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_object_agg(q.key, a.answer_key), '{}'::jsonb)
    FROM public.crm_grade_answers a JOIN public.grading_questions q ON q.id = a.question_id
   WHERE a.record_id = p_record AND a.pipeline = p_pipeline AND a.confirmed
$$;
REVOKE ALL ON FUNCTION public.grading_4847_card_answers(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grading_4847_card_answers(uuid, text) TO service_role;

-- Re-scores one card in one pipeline. The version: p_version when given (a new
-- main ICP), else the version the card was GRADED on while it belongs to its
-- main ICP's rubric (cards keep the version they were graded on, S37.11), else
-- that rubric's live version (a card not graded yet always uses the live one). Always back to the scored grade (S8.10).
CREATE FUNCTION public.crm_4847_regrade(p_record uuid, p_pipeline text, p_version uuid, p_actor text, p_via text, p_why text)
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
  IF x.grade IN ('A','B') AND v_grade = 'C' AND x.parked_until IS NULL THEN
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
REVOKE ALL ON FUNCTION public.crm_4847_regrade(uuid, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_regrade(uuid, text, uuid, text, text, text) TO service_role;

-- Saves answers ({question key: answer key}) and re-scores once. p_dates:
-- {question key: date} for a "given_date" question (S22.7).
CREATE FUNCTION public.crm_4847_answers_save_core(p_record uuid, p_pipeline text, p_answers jsonb, p_source text,
                                                  p_dates jsonb, p_actor text, p_via text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE k text; v_ans text; q public.grading_questions; v_exp timestamptz; v_now timestamptz := clock_timestamp(); v_n integer := 0;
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
  RETURN jsonb_build_object('saved', v_n) || COALESCE(public.crm_4847_regrade(p_record, p_pipeline, NULL, p_actor, p_via, NULL), '{}'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_answers_save_core(uuid, text, jsonb, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_answers_save_core(uuid, text, jsonb, text, jsonb, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. RPCs
-- ---------------------------------------------------------------------------
-- The panel, a call or the connector answers questions (no reason: answering
-- is logging, not an edit). Agents may answer; their answers say connector.
CREATE FUNCTION public.grading_answers_save(p_record uuid, p_pipeline text, p_answers jsonb, p_source text DEFAULT 'panel',
                                            p_dates jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_rec public.crm_records; v_pipe text; v_res jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_rec := public.crm_4847_record_in(p_record, p_pipeline);
  v_pipe := COALESCE(p_pipeline, v_rec.pipeline);
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);
  IF NOT EXISTS (SELECT 1 FROM public.crm_record_icps i WHERE i.record_id = p_record AND i.pipeline = v_pipe AND i.is_main) THEN
    RAISE EXCEPTION 'needs_icp: Pick an ICP for this card first. Its rubric gives the questions.' USING ERRCODE = '22023';
  END IF;
  v_res := public.crm_4847_answers_save_core(p_record, v_pipe, p_answers,
             CASE WHEN v.via IS NOT NULL AND COALESCE(p_source, 'panel') = 'panel' THEN 'connector' ELSE COALESCE(p_source, 'panel') END,
             p_dates, v.actor_email, v.via);
  UPDATE public.crm_records SET updated_by = v.actor_email, updated_at = clock_timestamp() WHERE id = p_record;
  RETURN v_res || jsonb_build_object('record_id', p_record, 'pipeline', v_pipe);
END;
$$;
REVOKE ALL ON FUNCTION public.grading_answers_save(uuid, text, jsonb, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_answers_save(uuid, text, jsonb, text, jsonb) TO authenticated, service_role;

-- S8.10 (replaces M3's): a grade by hand needs a reason; the score stays as
-- answered and the card shows "set by hand" (grade_source = 'hand').
CREATE OR REPLACE FUNCTION public.crm_record_set_grade_by_hand(p_record uuid, p_pipeline text, p_grade text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_rec public.crm_records; v_pipe text; v_before text; v_score integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_reason := public.crm_4847_reason(p_reason);
  IF p_grade IS NULL OR p_grade NOT IN ('A','B','C') THEN
    RAISE EXCEPTION 'invalid_grade: A grade is A, B or C.' USING ERRCODE = '22023';
  END IF;
  v_rec := public.crm_4847_record_in(p_record, p_pipeline);
  v_pipe := COALESCE(p_pipeline, v_rec.pipeline);
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);
  SELECT x.grade, x.score INTO v_before, v_score FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = v_pipe FOR UPDATE;
  UPDATE public.crm_record_pipelines
     SET grade = p_grade, grade_source = 'hand', grade_reason = v_reason,
         graded_at = clock_timestamp(), graded_by = v.actor_email
   WHERE record_id = p_record AND pipeline = v_pipe;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', v.actor_email, v.via, format('Grade set by hand to %s. %s', p_grade, v_reason), clock_timestamp(), clock_timestamp(), v_pipe);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.grade_by_hand', 'crm_record', p_record::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', v_pipe, 'before', v_before, 'after', p_grade, 'score', v_score, 'via', v.via)), v_reason);
  RETURN jsonb_build_object('record_id', p_record, 'pipeline', v_pipe, 'grade', p_grade, 'grade_source', 'hand', 'score', v_score);
END;
$$;

-- S8.12, S8.13, S8.14, S37.11: saving a rubric makes version n+1 with a
-- reason; a new ICP's first save makes its rubric. Anyone in Hosts and
-- Creators, never an agent (Seth 10 Dec, Q15). Cards keep their version.
CREATE FUNCTION public.grading_rubric_save(p_pipeline text, p_icp text, p_questions jsonb, p_cutoffs jsonb DEFAULT NULL,
                                           p_rules jsonb DEFAULT NULL, p_grade_actions jsonb DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; rb public.grading_rubrics; lv public.grading_rubric_versions; nv public.grading_rubric_versions;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  IF NOT EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = p_icp AND i.retired_at IS NULL) THEN
    RAISE EXCEPTION '%', format('invalid_icp: %s is not an ICP in use for %s.', COALESCE(p_icp, '(none)'), p_pipeline) USING ERRCODE = '22023';
  END IF;
  SELECT * INTO rb FROM public.grading_rubrics r WHERE r.pipeline = p_pipeline AND r.icp = p_icp FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.grading_rubrics (pipeline, icp, created_by) VALUES (p_pipeline, p_icp, v.actor_email) RETURNING * INTO rb;
  END IF;
  SELECT * INTO lv FROM public.grading_rubric_versions x WHERE x.id = rb.live_version_id;
  nv := public.grading_4847_new_version(rb.id, p_questions,
          COALESCE(p_cutoffs, lv.cutoffs, '{"A":40,"B":30}'::jsonb),
          COALESCE(p_rules, lv.rules, '[]'::jsonb),
          COALESCE(p_grade_actions, lv.grade_actions, public.grading_4847_default_actions(p_pipeline)),
          v.actor_email, v_reason);
  UPDATE public.crm_icps SET needs_rubric = false WHERE pipeline = p_pipeline AND id = p_icp AND needs_rubric;
  PERFORM public.crm_4847_audit(v.actor_email, 'grading.rubric_save', 'grading_rubric', rb.id::text,
    jsonb_build_object('pipeline', p_pipeline, 'icp', p_icp, 'version', nv.version, 'version_id', nv.id), v_reason);
  RETURN jsonb_build_object('rubric_id', rb.id, 'pipeline', p_pipeline, 'icp', p_icp, 'version', nv.version, 'version_id', nv.id);
END;
$$;

-- S22.4, S37.8, S37.9 defaults: A tells the owner and asks for a call within
-- 15 minutes; B is Next up only; C parks for 90 days (creators are told and
-- parked the same way; where each grade is SENT stays empty until set).
CREATE FUNCTION public.grading_4847_default_actions(p_pipeline text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'A', jsonb_build_object('dest', NULL, 'automation_id', NULL, 'notify', jsonb_build_object('to', 'owner'), 'call_by_minutes', 15),
    'B', jsonb_build_object('dest', NULL, 'automation_id', NULL, 'notify', jsonb_build_object('to', 'none')),
    'C', jsonb_build_object('dest', NULL, 'automation_id', NULL, 'notify', jsonb_build_object('to', 'none'),
                            'park', jsonb_build_object('days', 90, 'until_next_paid', p_pipeline = 'hosts')))
$$;
GRANT EXECUTE ON FUNCTION public.grading_4847_default_actions(text) TO service_role;

REVOKE ALL ON FUNCTION public.grading_rubric_save(text, text, jsonb, jsonb, jsonb, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_rubric_save(text, text, jsonb, jsonb, jsonb, jsonb, text) TO authenticated, service_role;

-- S8.15, S8.18: add a question to the bank, or change one. Changing a question
-- makes a new version of every rubric whose live version asks it.
CREATE FUNCTION public.grading_question_save(p_key text, p_form_wording text, p_call_wording text, p_answers jsonb,
                                             p_expires_rule jsonb DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; q public.grading_questions; v_new boolean := false; r record; nv public.grading_rubric_versions;
        v_versions jsonb := '[]'::jsonb; v_key text := lower(btrim(COALESCE(p_key, '')));
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  IF v_key !~ '^[a-z][a-z0-9_]{1,39}$' THEN
    RAISE EXCEPTION 'invalid_key: A question key is 2 to 40 lower-case letters, digits or _. It never changes.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.grading_4847_check_answers(p_answers);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('grading_questions', 0));
  SELECT * INTO q FROM public.grading_questions x WHERE x.key = v_key FOR UPDATE;
  IF NOT FOUND THEN
    v_new := true;
    INSERT INTO public.grading_questions (key, form_wording, call_wording, answers, expires_rule, created_by)
    VALUES (v_key, btrim(p_form_wording), btrim(p_call_wording), p_answers,
            public.grading_4847_check_expires(COALESCE(p_expires_rule, '{"kind":"never"}'::jsonb)), v.actor_email)
    RETURNING * INTO q;
  ELSE
    IF q.retired_at IS NOT NULL THEN
      RAISE EXCEPTION '%', format('retired_question: %s is retired. Add a new question instead.', v_key) USING ERRCODE = '22023';
    END IF;
    IF (SELECT array_agg(a->>'key' ORDER BY o) FROM jsonb_array_elements(q.answers) WITH ORDINALITY t(a, o))
       IS DISTINCT FROM (SELECT array_agg(a->>'key' ORDER BY o) FROM jsonb_array_elements(p_answers) WITH ORDINALITY t(a, o)) THEN
      RAISE EXCEPTION 'answer_keys_fixed: Keep the three answer keys (cards hold them). Change labels, bands and points freely.'
        USING ERRCODE = '22023';
    END IF;
    UPDATE public.grading_questions
       SET form_wording = btrim(p_form_wording), call_wording = btrim(p_call_wording), answers = p_answers,
           expires_rule = public.grading_4847_check_expires(COALESCE(p_expires_rule, q.expires_rule)),
           updated_by = v.actor_email, updated_at = clock_timestamp()
     WHERE id = q.id;
    FOR r IN SELECT rb.id AS rubric_id, lv.id AS version_id, lv.cutoffs, lv.rules, lv.grade_actions
               FROM public.grading_rubrics rb JOIN public.grading_rubric_versions lv ON lv.id = rb.live_version_id
              WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(lv.questions) e WHERE e->>'question_id' = q.id::text)
              ORDER BY rb.pipeline, rb.icp LOOP
      nv := public.grading_4847_new_version(r.rubric_id, public.grading_4847_items(r.version_id), r.cutoffs, r.rules, r.grade_actions,
              v.actor_email, left(format('Question %s changed: %s', v_key, v_reason), 300));
      v_versions := v_versions || jsonb_build_array(jsonb_build_object('rubric_id', r.rubric_id, 'version', nv.version));
    END LOOP;
  END IF;
  PERFORM public.crm_4847_audit(v.actor_email, CASE WHEN v_new THEN 'grading.question_add' ELSE 'grading.question_edit' END,
    'grading_question', q.id::text, jsonb_build_object('key', v_key, 'new_versions', v_versions), v_reason);
  RETURN jsonb_build_object('key', v_key, 'id', q.id, 'added', v_new, 'new_versions', v_versions);
END;
$$;
REVOKE ALL ON FUNCTION public.grading_question_save(text, text, text, jsonb, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_question_save(text, text, text, jsonb, jsonb, text) TO authenticated, service_role;

CREATE FUNCTION public.grading_question_retire(p_key text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; q public.grading_questions; v_users text[];
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO q FROM public.grading_questions x WHERE x.key = p_key AND x.retired_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '%', format('invalid_question: %s is not a question in the bank.', COALESCE(p_key, '(none)')) USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(DISTINCT rb.pipeline || ':' || rb.icp ORDER BY rb.pipeline || ':' || rb.icp) INTO v_users
    FROM public.grading_rubrics rb JOIN public.grading_rubric_versions lv ON lv.id = rb.live_version_id
   WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(lv.questions) e WHERE e->>'question_id' = q.id::text);
  IF cardinality(v_users) > 0 THEN
    RAISE EXCEPTION '%', format('question_in_use: %s is asked by the rubrics %s. Take it out of them first.', p_key, array_to_string(v_users, ', '))
      USING ERRCODE = '22023';
  END IF;
  UPDATE public.grading_questions SET retired_at = clock_timestamp(), retired_by = v.actor_email WHERE id = q.id;
  PERFORM public.crm_4847_audit(v.actor_email, 'grading.question_retire', 'grading_question', q.id::text, jsonb_build_object('key', p_key), v_reason);
  RETURN jsonb_build_object('key', p_key, 'retired', true);
END;
$$;
REVOKE ALL ON FUNCTION public.grading_question_retire(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_question_retire(text, text) TO authenticated, service_role;

-- A version, readable: its questions with their wording and answer labels.
CREATE FUNCTION public.grading_4847_version_json(p_version uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', v.id, 'version', v.version, 'cutoffs', v.cutoffs, 'rules', v.rules, 'grade_actions', v.grade_actions,
    'created_by', v.created_by, 'reason', v.reason, 'created_at', v.created_at,
    'questions', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'key', e->>'key', 'order', (e->>'order')::integer, 'form_wording', q.form_wording, 'call_wording', q.call_wording,
        'expires_rule', q.expires_rule, 'points_override', e->'points_override',
        'answers', (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                       'key', sa->>'key', 'points', (sa->>'points')::integer,
                       'label', qa->>'label', 'ng_band', qa->>'ng_band', 'us_band', qa->>'us_band')) ORDER BY so)
                      FROM jsonb_array_elements(e->'answers') WITH ORDINALITY s(sa, so)
                      LEFT JOIN LATERAL (SELECT x AS qa FROM jsonb_array_elements(q.answers) x WHERE x->>'key' = sa->>'key') l ON true))
        ORDER BY (e->>'order')::integer)
      FROM jsonb_array_elements(v.questions) e JOIN public.grading_questions q ON q.id = (e->>'question_id')::uuid), '[]'::jsonb))
  FROM public.grading_rubric_versions v WHERE v.id = p_version
$$;
REVOKE ALL ON FUNCTION public.grading_4847_version_json(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grading_4847_version_json(uuid) TO service_role;

-- S8.11, S26.3: one row per active ICP with its rubric (null = Grading's empty
-- state, Seth's call 6), card counts by main ICP, and version history.
CREATE FUNCTION public.grading_rubrics_get(p_pipeline text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'icp', i.id, 'label', i.label, 'needs_rubric', i.needs_rubric,
      'cards', (SELECT count(*) FROM public.crm_record_icps x JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL
                 WHERE x.pipeline = i.pipeline AND x.icp = i.id AND x.is_main),
      'graded', (SELECT count(*) FROM public.crm_record_icps x JOIN public.crm_record_pipelines p ON p.record_id = x.record_id AND p.pipeline = x.pipeline
                   JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL
                  WHERE x.pipeline = i.pipeline AND x.icp = i.id AND x.is_main AND p.grade IS NOT NULL),
      'rubric', CASE WHEN rb.id IS NULL THEN NULL ELSE jsonb_build_object(
                  'id', rb.id, 'live', public.grading_4847_version_json(rb.live_version_id),
                  'versions', (SELECT jsonb_agg(jsonb_build_object('id', x.id, 'version', x.version, 'created_by', x.created_by,
                                                                   'reason', x.reason, 'created_at', x.created_at) ORDER BY x.version DESC)
                                 FROM public.grading_rubric_versions x WHERE x.rubric_id = rb.id)) END)
      ORDER BY i.position)
    FROM public.crm_icps i LEFT JOIN public.grading_rubrics rb ON rb.pipeline = i.pipeline AND rb.icp = i.id
    WHERE i.pipeline = p_pipeline AND i.retired_at IS NULL), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.grading_rubrics_get(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_rubrics_get(text) TO authenticated, service_role;

-- S8.18: the bank, each question once, with the rubrics that ask it.
CREATE FUNCTION public.grading_questions_get() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'key', q.key, 'form_wording', q.form_wording, 'call_wording', q.call_wording, 'answers', q.answers,
      'expires_rule', q.expires_rule, 'retired', q.retired_at IS NOT NULL,
      'used_by', COALESCE((SELECT jsonb_agg(jsonb_build_object('pipeline', rb.pipeline, 'icp', rb.icp) ORDER BY rb.pipeline, rb.icp)
                             FROM public.grading_rubrics rb JOIN public.grading_rubric_versions lv ON lv.id = rb.live_version_id
                            WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(lv.questions) e WHERE e->>'question_id' = q.id::text)), '[]'::jsonb))
      ORDER BY q.retired_at NULLS FIRST, q.key)
    FROM public.grading_questions q), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.grading_questions_get() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_questions_get() TO authenticated, service_role;

-- The panel's Grade section: the card's rubric questions with its answers
-- (money bands by the card's country), stale marks, the score, the grade and
-- whether it was set by hand; "needs_icp" when the card has no main ICP (S22.1).
CREATE FUNCTION public.grading_card_get(p_record uuid, p_pipeline text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; c public.crm_records; v_pipe text; x public.crm_record_pipelines; rb public.grading_rubrics;
        v_version uuid; v_country text; v_icp text; v_res jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  v_pipe := COALESCE(p_pipeline, c.pipeline);
  SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = p_record AND p.pipeline = v_pipe;
  IF NOT FOUND THEN
    RAISE EXCEPTION '%', format('not_in_pipeline: This card is not in %s. Add it to %s first.', v_pipe, v_pipe) USING ERRCODE = '22023';
  END IF;
  SELECT i.icp INTO v_icp FROM public.crm_record_icps i WHERE i.record_id = p_record AND i.pipeline = v_pipe AND i.is_main;
  SELECT s.country_code INTO v_country FROM public.seeding_cities s WHERE s.id = c.region_id;
  rb := public.grading_4847_main_rubric(p_record, v_pipe);
  v_version := COALESCE((SELECT y.id FROM public.grading_rubric_versions y WHERE y.id = x.rubric_version_id AND y.rubric_id = rb.id AND x.grade IS NOT NULL),
                        rb.live_version_id);
  IF v_version IS NOT NULL THEN
    v_res := public.grading_score(public.grading_4847_card_answers(p_record, v_pipe), v_version);
  END IF;
  RETURN jsonb_build_object(
    'record_id', p_record, 'pipeline', v_pipe, 'icp', v_icp, 'country', v_country,
    'needs_icp', v_icp IS NULL, 'has_rubric', v_version IS NOT NULL,
    'grade', x.grade, 'grade_source', x.grade_source, 'set_by_hand', x.grade_source = 'hand', 'grade_reason', x.grade_reason,
    'score', x.score, 'graded_at', x.graded_at, 'graded_by', x.graded_by,
    'scored', v_res,
    'version', (SELECT y.version FROM public.grading_rubric_versions y WHERE y.id = v_version),
    'live_version', (SELECT y.version FROM public.grading_rubric_versions y WHERE y.id = rb.live_version_id),
    'questions', CASE WHEN v_version IS NULL THEN '[]'::jsonb ELSE COALESCE((
      SELECT jsonb_agg(qj || jsonb_build_object(
               'answers', (SELECT jsonb_agg(aj || jsonb_build_object('shown', COALESCE(CASE v_country WHEN 'NG' THEN aj->>'ng_band' WHEN 'US' THEN aj->>'us_band' END, aj->>'label')))
                             FROM jsonb_array_elements(qj->'answers') aj),
               'answer', (SELECT jsonb_build_object('key', a.answer_key, 'source', a.source, 'confirmed', a.confirmed,
                                                    'answered_at', a.answered_at, 'expires_at', a.expires_at,
                                                    'stale', a.expires_at IS NOT NULL AND a.expires_at <= now())
                            FROM public.crm_grade_answers a JOIN public.grading_questions gq ON gq.id = a.question_id
                           WHERE a.record_id = p_record AND a.pipeline = v_pipe AND gq.key = qj->>'key'))
             ORDER BY (qj->>'order')::integer)
      FROM jsonb_array_elements(public.grading_4847_version_json(v_version)->'questions') qj), '[]'::jsonb) END);
END;
$$;
REVOKE ALL ON FUNCTION public.grading_card_get(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_card_get(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. The P1 hooks: a copied rubric for a new ICP; a new main ICP re-grades
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_icp_rubric_copy() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE src public.grading_rubrics; lv public.grading_rubric_versions; rb uuid;
BEGIN
  SELECT * INTO src FROM public.grading_rubrics r WHERE r.pipeline = NEW.pipeline AND r.icp = NEW.after->>'copy_rubric_from';
  IF NOT FOUND OR src.live_version_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO lv FROM public.grading_rubric_versions x WHERE x.id = src.live_version_id;
  INSERT INTO public.grading_rubrics (pipeline, icp, created_by) VALUES (NEW.pipeline, NEW.icp_id, NEW.actor_email)
  ON CONFLICT (pipeline, icp) DO NOTHING RETURNING id INTO rb;
  IF rb IS NULL THEN RETURN NULL; END IF;
  PERFORM public.grading_4847_new_version(rb, public.grading_4847_items(lv.id), lv.cutoffs, lv.rules, lv.grade_actions, NEW.actor_email,
    left(format('Copied from %s v%s: %s', src.icp, lv.version, NEW.reason), 300));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_icp_rubric_copy() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_icp_rubric_copy AFTER INSERT ON public.crm_icp_events
  FOR EACH ROW WHEN (NEW.action = 'add' AND NEW.after ? 'copy_rubric_from')
  EXECUTE FUNCTION public.crm_4847_icp_rubric_copy();

-- S26.10, S34.3: a new main ICP re-grades on that rubric's live version.
CREATE FUNCTION public.crm_4847_main_icp_regrade() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE rb public.grading_rubrics;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.is_main AND OLD.icp = NEW.icp THEN RETURN NULL; END IF;
  SELECT * INTO rb FROM public.grading_rubrics r WHERE r.pipeline = NEW.pipeline AND r.icp = NEW.icp;
  PERFORM public.crm_4847_regrade(NEW.record_id, NEW.pipeline, rb.live_version_id, NEW.added_by, NULL,
            format('Main ICP is now %s.', NEW.icp));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_main_icp_regrade() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_main_icp_regrade AFTER INSERT OR UPDATE OF is_main, icp ON public.crm_record_icps
  FOR EACH ROW WHEN (NEW.is_main) EXECUTE FUNCTION public.crm_4847_main_icp_regrade();

-- ---------------------------------------------------------------------------
-- 7. Seed: the design v21 question bank and one rubric per active ICP
-- ---------------------------------------------------------------------------
INSERT INTO public.grading_questions (key, form_wording, call_wording, answers, expires_rule, created_by)
SELECT b.key, b.form_wording, COALESCE(NULLIF(b.call_hint, ''), b.form_wording),
       jsonb_build_array(
         jsonb_strip_nulls(jsonb_build_object('key', 'a', 'label', b.a1, 'points', 10, 'ng_band', b.ng1, 'us_band', b.us1)),
         jsonb_strip_nulls(jsonb_build_object('key', 'b', 'label', b.a2, 'points', 5,  'ng_band', b.ng2, 'us_band', b.us2)),
         jsonb_strip_nulls(jsonb_build_object('key', 'c', 'label', b.a3, 'points', 0,  'ng_band', b.ng3, 'us_band', b.us3))),
       b.expires::jsonb, 'system'
FROM (VALUES
  ('dec', 'Who decides, and can they join the call?', 'Ask who signs off and whether they will be on the demo.', 'Decision-maker joining', 'Named, not joining', 'Unknown', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('next', 'When is your next paid event or busy period?', 'Ask for the actual date.', 'Within 14 days', '15 to 45 days', 'None planned', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"given_date"}'),
  ('rb_rev', 'Roughly how much do you take in a month?', 'Revenue band, not profit.', 'The top band', 'The middle band', 'The bottom band', '₦2m or more', '₦300k to ₦2m', 'Under ₦300k', '$20k or more', '$5k to $20k', 'Under $5k', '{"kind":"months","n":6}'),
  ('rb_book', 'Do you take bookings or deposits today?', 'How tables, nights or groups get booked.', 'Yes, and it''s messy (DMs, transfers)', 'Yes, on a tool that works', 'No bookings', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('rb_nights', 'Do you run ticketed or special nights?', 'Brunches, live music, themed nights.', 'Every week', 'Now and then', 'Never', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('eo_size', 'How many tickets do you sell per event?', 'Typical paid attendance.', '300 or more', '50 to 300', 'Under 50 or free', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('eo_freq', 'How many paid events a quarter?', '', '4 or more', '1 to 3', 'None', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"months","n":6}'),
  ('eo_tool', 'How do you sell tickets today?', '', 'Another platform, high fees', 'Transfers and DMs', 'Not selling yet', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('ts_trips', 'How many trips or stays a month?', '', '4 or more', '1 to 3', 'None booked', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('ts_price', 'Typical price per guest?', '', 'The top band', 'The middle band', 'The bottom band', '₦250k or more', '₦50k to ₦250k', 'Under ₦50k', '$500 or more', '$100 to $500', 'Under $100', '{"kind":"months","n":6}'),
  ('ts_pay', 'How do guests pay, including part-payments?', '', 'Instalments by hand, hard to track', 'One payment by transfer', 'Nobody pays yet', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('vg_hire', 'How often is the space hired or ticketed?', '', 'Weekly', 'Monthly', 'Rarely', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('vg_how', 'How are hires and shows booked today?', '', 'Calls and DMs, no deposits', 'A booking tool', 'Not taking bookings', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('ch_paid', 'Are your events paid or free?', '', 'Paid', 'Mixed', 'Free', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('ch_members', 'How many people show up to a typical event?', '', '100 or more', '30 to 100', 'Under 30', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('ex_sessions', 'How many sessions a week?', 'Classes, tastings, tours.', '5 or more', '1 to 4', 'Under 1', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('ex_price', 'Price per person?', '', 'The top band', 'The middle band', 'The bottom band', '₦30k or more', '₦10k to ₦30k', 'Under ₦10k', '$60 or more', '$25 to $60', 'Under $25', '{"kind":"months","n":6}'),
  ('po_bring', 'How many hosts or venues could you bring?', '', '20 or more', '5 to 20', 'Under 5', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('po_sign', 'Who signs a partnership, and when?', '', 'Signer engaged, this month', 'Signer known', 'Unknown', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"days","n":60}'),
  ('cr_reach', 'Followers in their city?', 'Check the profile, not the claim.', '20k or more', '5k to 20k', 'Under 5k', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"months","n":3}'),
  ('cr_fit', 'Do they post about going out?', '', 'Most posts', 'Some posts', 'Rarely', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('cr_eng', 'Typical views or likes on a post?', '', '5% of followers or more', '1 to 5%', 'Under 1%', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"months","n":3}'),
  ('cr_avail', 'Available for the next 30 days?', '', 'Yes, several dates', 'One or two dates', 'No', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"days","n":30}'),
  ('cr_rate', 'Rate per post?', '', 'In budget', 'A stretch', 'Over budget', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('ug_port', 'Portfolio quality?', '', 'Strong, on brand', 'Usable', 'Weak', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}'),
  ('ug_turn', 'Turnaround?', '', '3 days or less', '4 to 7 days', 'Over a week', NULL, NULL, NULL, NULL, NULL, NULL, '{"kind":"never"}')
) AS b(key, form_wording, call_hint, a1, a2, a3, ng1, ng2, ng3, us1, us2, us3, expires);

-- One rubric per ICP that is active now, with the design's questions (an ICP
-- added later starts with Grading's empty state or a copied rubric).
DO $seed$
DECLARE s record; rb uuid;
BEGIN
  FOR s IN
    SELECT d.pipeline, d.icp, d.items, d.rules
      FROM (VALUES
        ('hosts', 'restaurant_bar',  '["rb_rev","rb_book","rb_nights","next","dec"]', '[]'),
        ('hosts', 'event_organizer', '["eo_size","eo_freq","eo_tool","next","dec"]',
           '[{"if":{"question":"eo_tool","answer":"c"},"max":"C","label":"No paid sales"},{"if":{"question":"eo_size","answer":"a"},"min":"B","label":"Big sellers"}]'),
        ('hosts', 'trip_stay_host',  '["ts_trips","ts_price","ts_pay","next","dec"]',
           '[{"if":{"question":"ts_pay","answer":"c"},"max":"C","label":"No paid sales"}]'),
        ('hosts', 'venue_gallery',   '["vg_hire","vg_how","rb_nights","next","dec"]', '[]'),
        ('hosts', 'community_host',  '["ch_paid","ch_members","eo_freq","next","dec"]',
           '[{"if":{"question":"ch_paid","answer":"c"},"max":"C","label":"No paid sales"}]'),
        ('hosts', 'experience_host', '["ex_sessions","ex_price","rb_book","next","dec"]', '[]'),
        ('hosts', 'partner_org',     '["po_bring","po_sign","next","dec","eo_freq"]', '[]'),
        ('creators', 'ambassador',   '["cr_reach","cr_fit","cr_eng","cr_avail","cr_rate"]', '[]'),
        ('creators', 'ugc_one_off',  '["ug_port","ug_turn","cr_fit","cr_avail","cr_rate"]', '[]')
      ) AS d(pipeline, icp, items, rules)
      JOIN public.crm_icps i ON i.pipeline = d.pipeline AND i.id = d.icp AND i.retired_at IS NULL
  LOOP
    INSERT INTO public.grading_rubrics (pipeline, icp, created_by) VALUES (s.pipeline, s.icp, 'system') RETURNING id INTO rb;
    PERFORM public.grading_4847_new_version(rb,
      (SELECT jsonb_agg(jsonb_build_object('key', k) ORDER BY o) FROM jsonb_array_elements_text(s.items::jsonb) WITH ORDINALITY t(k, o)),
      '{"A":40,"B":30}'::jsonb, s.rules::jsonb, public.grading_4847_default_actions(s.pipeline), 'system',
      'First version, from the v21 design (#4847).');
  END LOOP;
END
$seed$;

-- ---------------------------------------------------------------------------
-- 8. Self-check: no policy, no client grant on the new tables.
-- ---------------------------------------------------------------------------
DO $chk$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public'
              AND p.tablename IN ('grading_questions','grading_rubrics','grading_rubric_versions','crm_grade_answers'))
     OR has_table_privilege('authenticated', 'public.crm_grade_answers', 'SELECT')
     OR has_table_privilege('anon', 'public.grading_questions', 'SELECT') THEN
    RAISE EXCEPTION '#4847 M4: a grading table is open to clients';
  END IF;
END
$chk$;

COMMIT;
