-- Issue #4847 M3 (P1): one card in two pipelines; grade, park and review state;
-- owners per pipeline with one main; demo outcomes; call outcomes applied
-- (Spec 3/8 M3; S33, S3.7f, S6.3b, S24, S41; Q9, Q10, Q23, Q24, Q28; Seth
-- 10 Dec: every existing card goes into Needs review with its old stage kept).
--
--   1. crm_record_pipelines: one row per (card, pipeline). The HOME row
--      (is_home, = crm_records.pipeline) mirrors crm_records.stage and
--      stage_reason, which stay the single owner of the home stage: an AFTER
--      trigger copies them, and a BEFORE trigger refuses any other write to the
--      home row's stage (INVARIANT crm-home-stage-single-owner). A non-home
--      row owns its own stage and passes the same validity, demo and proof
--      checks (crm_4847_stage_check, crm_stage_proof_missing).
--   2. Back-fill: one home row per card that is not deleted, with
--      review_state = 'needs_review', legacy_stage = the stage today and a
--      review_batch (1 hosts live/onboarded/meeting, 2 replied/contacted,
--      3 prospect, 4 lost, 5 creators). No stage changes; grades stay empty.
--      The cards are moved by people in the Review queue (P7), never here.
--   3. crm_record_owners gains pipeline (back-filled with the card's pipeline)
--      and is_main (the first owner added). Key: (record_id, pipeline,
--      owner_email) (NULL pipeline = home, for rows written with triggers off);
--      one main per (record_id, pipeline). Triggers fill the
--      pipeline and main for existing writers and promote a new main when the
--      main is removed. crm_record_set_owners and crm_record_set_people now
--      touch only the home pipeline's owners. crm_record_owners_set is the
--      per-pipeline, reasoned RPC (main included).
--      [TRANSITIONAL] crm_record_set_owners and crm_record_set_people keep
--      working without a reason for the current Admin page and the connector.
--      Exit: P4 of #4847 moves Admin to crm_record_owners_set, the connector's
--      set_owners sends a reason, and the two are dropped.
--   4. crm_record_demos gains outcome (yes, not_now, no_show, rescheduled),
--      set by crm_demo_set_outcome with a reason (D-2).
--   5. crm_activity gains pipeline (null = the card's home pipeline) so
--      History can tag Hosts, Creators or Both (moved here from M7).
--   6. RPCs: crm_record_move_stage gains p_pipeline (default home) and
--      p_skip_automations (logged, S24.4 / SC-22); crm_record_pipeline_add,
--      crm_record_park, crm_record_unpark, crm_record_set_grade_by_hand,
--      crm_demo_set_outcome, crm_record_pipelines_json.
--   7. Parked cards come back: crm_4847_park_returns() (pg_cron daily) clears
--      the park and puts the card back on its owner's list; from the third
--      return it asks "Park again or Lost" (Q9).
--      "Back on its owner's list" is the card's next_action and due_on here;
--      M10 (20290114074847, P2 of #4847) replaces crm_4847_park_returns so it
--      is a Next up item (crm_alerts park_return) instead.
--   8. Call outcomes are applied on the server (S24.10, SC-20): the trigger
--      crm_4847_apply_call_outcome on crm_activity (AFTER INSERT of a touch
--      with a call_outcome). crm_record_log is unchanged.
--
-- INVARIANT (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_p1_outreach_model.implementor.pg17.test.sql):
-- MINGLA-INVARIANT: I-CRM-HOME-STAGE-SINGLE-OWNER | issue #4847 | trigger crm_4847_pipeline_row_guard refuses a direct write to the home row's stage
--
-- Probe (read-only):
--   Before: select count(*) from information_schema.tables where table_name='crm_record_pipelines';  -- 0
--   After:  select count(*) from crm_records r where r.deleted_at is null and not exists
--             (select 1 from crm_record_pipelines p where p.record_id=r.id and p.is_home and p.stage=r.stage);  -- 0
--           select review_state, count(*) from crm_record_pipelines group by 1;  -- all needs_review
--           select pipeline, stage, count(*) from crm_records where deleted_at is null group by 1,2;  -- identical to before
--
-- ROLLBACK (manual): unschedule 'crm_4847_park_returns'; drop the triggers and
-- functions added here; restore crm_record_move_stage, crm_record_set_owners
-- and crm_record_set_people from 20281130034571_issue_4571_w3_crm_card_watchers_contacts.sql;
-- ALTER TABLE crm_record_owners DROP CONSTRAINT crm_record_owners_pkey, ADD PRIMARY KEY
-- (record_id, owner_email) (after removing non-home owner rows), DROP COLUMN
-- is_main, DROP COLUMN pipeline; drop the new crm_record_demos and
-- crm_activity columns; DROP TABLE crm_record_pipelines.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------
CREATE TABLE public.crm_record_pipelines (
  record_id              uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  pipeline               text NOT NULL CHECK (pipeline IN ('hosts','creators')),
  is_home                boolean NOT NULL,
  stage                  text NOT NULL,
  stage_reason           text,
  grade                  text CHECK (grade IN ('A','B','C')),
  score                  integer,
  grade_source           text CHECK (grade_source IN ('score','hand')),
  rubric_version_id      uuid,
  graded_at              timestamptz,
  graded_by              text,
  grade_reason           text CHECK (grade_reason IS NULL OR char_length(grade_reason) <= 300),
  parked_until           date,
  parked_reason          text CHECK (parked_reason IS NULL OR char_length(parked_reason) <= 300),
  parked_at              timestamptz,
  parked_by              text,
  park_rounds            smallint NOT NULL DEFAULT 0 CHECK (park_rounds >= 0),
  call_tries             smallint NOT NULL DEFAULT 0 CHECK (call_tries >= 0),
  sequences_paused_until timestamptz,
  review_state           text CHECK (review_state IN ('needs_review','reviewed')),
  legacy_stage           text,
  review_batch           smallint,
  reviewed_at            timestamptz,
  reviewed_by            text,
  joined_reason          text CHECK (joined_reason IS NULL OR char_length(joined_reason) <= 300),
  joined_by              text,
  joined_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, pipeline),
  CHECK ((parked_until IS NULL) = (parked_reason IS NULL)),
  CHECK (grade_source IS DISTINCT FROM 'hand' OR grade_reason IS NOT NULL),
  CHECK ((grade IS NULL) = (grade_source IS NULL)),
  CHECK ((review_state = 'needs_review') <= (legacy_stage IS NOT NULL)),
  CONSTRAINT crm_record_pipelines_reason_check CHECK (
    (stage IN ('lost','passed') AND char_length(btrim(COALESCE(stage_reason,''))) BETWEEN 1 AND 300) OR
    (stage NOT IN ('lost','passed') AND stage_reason IS NULL))
);
CREATE UNIQUE INDEX crm_record_pipelines_one_home ON public.crm_record_pipelines (record_id) WHERE is_home;
CREATE INDEX crm_record_pipelines_board ON public.crm_record_pipelines (pipeline, stage);
CREATE INDEX crm_record_pipelines_review ON public.crm_record_pipelines (review_batch) WHERE review_state = 'needs_review';
CREATE INDEX crm_record_pipelines_parked ON public.crm_record_pipelines (parked_until) WHERE parked_until IS NOT NULL;
ALTER TABLE public.crm_record_pipelines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_record_pipelines FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_record_pipelines TO service_role;

-- The home row is written only by the mirror below (this flag, local to the
-- statement's transaction, says the write comes from it).
CREATE FUNCTION public.crm_4847_home_sync(p_on boolean) RETURNS void
LANGUAGE sql SET search_path = ''
AS $$ SELECT pg_catalog.set_config('mingla.crm4847_home_sync', CASE WHEN p_on THEN 'on' ELSE 'off' END, true) $$;
REVOKE ALL ON FUNCTION public.crm_4847_home_sync(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_home_sync(boolean) TO service_role;

-- #4847 gate for INVARIANT crm-home-stage-single-owner, and the checks every
-- non-home stage write passes (validity, demo rule, proof).
CREATE FUNCTION public.crm_4847_pipeline_row_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE v_sync boolean := COALESCE(current_setting('mingla.crm4847_home_sync', true), '') = 'on'; v_missing text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.record_id <> OLD.record_id OR NEW.pipeline <> OLD.pipeline OR NEW.is_home <> OLD.is_home) AND NOT v_sync THEN
    RAISE EXCEPTION 'pipeline_row_fixed: A card''s pipeline row keeps its card, pipeline and home flag.' USING ERRCODE = '22023';
  END IF;
  IF NEW.is_home THEN
    IF NOT v_sync AND (TG_OP = 'INSERT' OR NEW.stage IS DISTINCT FROM OLD.stage OR NEW.stage_reason IS DISTINCT FROM OLD.stage_reason) THEN
      RAISE EXCEPTION 'home_stage_owned: The home pipeline''s stage is the card''s own stage. Move it with crm_record_move_stage.'
        USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;
  -- A non-home row owns its stage: the same rules as the card.
  PERFORM public.crm_4847_stage_check(NEW.pipeline, CASE WHEN TG_OP = 'UPDATE' THEN OLD.stage END, NEW.stage);
  IF TG_OP = 'UPDATE' AND NEW.stage IS DISTINCT FROM OLD.stage THEN
    v_missing := public.crm_stage_proof_missing(NEW.record_id, NEW.pipeline, OLD.stage, NEW.stage);
  ELSIF TG_OP = 'INSERT' THEN
    v_missing := public.crm_stage_proof_missing(NEW.record_id, NEW.pipeline, NULL, NEW.stage);
  END IF;
  IF v_missing IS NOT NULL THEN
    PERFORM public.crm_4847_proof_refusal(NEW.pipeline, NEW.stage, v_missing);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_pipeline_row_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_pipeline_row_guard BEFORE INSERT OR UPDATE ON public.crm_record_pipelines
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_pipeline_row_guard();

-- The mirror: crm_records -> the home row.
CREATE FUNCTION public.crm_4847_home_mirror() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stage IS NOT DISTINCT FROM OLD.stage AND NEW.stage_reason IS NOT DISTINCT FROM OLD.stage_reason
     AND NEW.pipeline IS NOT DISTINCT FROM OLD.pipeline AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN
    RETURN NULL;
  END IF;
  PERFORM public.crm_4847_home_sync(true);
  IF TG_OP = 'UPDATE' AND NEW.pipeline IS DISTINCT FROM OLD.pipeline THEN
    DELETE FROM public.crm_record_pipelines x WHERE x.record_id = NEW.id AND x.is_home;
  END IF;
  INSERT INTO public.crm_record_pipelines AS x (record_id, pipeline, is_home, stage, stage_reason, joined_by, joined_at)
  VALUES (NEW.id, NEW.pipeline, true, NEW.stage, NEW.stage_reason, NEW.updated_by, now())
  ON CONFLICT (record_id, pipeline) DO UPDATE SET stage = EXCLUDED.stage, stage_reason = EXCLUDED.stage_reason, is_home = true;
  PERFORM public.crm_4847_home_sync(false);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_home_mirror() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Back-fill: every card into Needs review, its old stage kept
-- ---------------------------------------------------------------------------
DO $s$ BEGIN PERFORM public.crm_4847_home_sync(true); END $s$;
INSERT INTO public.crm_record_pipelines (record_id, pipeline, is_home, stage, stage_reason, review_state, legacy_stage, review_batch, joined_by, joined_at)
SELECT r.id, r.pipeline, true, r.stage, r.stage_reason, 'needs_review', r.stage,
       CASE WHEN r.pipeline = 'creators' THEN 5
            WHEN r.stage IN ('live','onboarded','meeting') THEN 1
            WHEN r.stage IN ('replied','contacted') THEN 2
            WHEN r.stage = 'prospect' THEN 3
            ELSE 4 END,
       'system', r.created_at
FROM public.crm_records r
WHERE r.deleted_at IS NULL;
DO $s$ BEGIN PERFORM public.crm_4847_home_sync(false); END $s$;

CREATE TRIGGER crm_4847_home_mirror AFTER INSERT OR UPDATE OF stage, stage_reason, pipeline, deleted_at ON public.crm_records
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_home_mirror();

-- ---------------------------------------------------------------------------
-- 3. Owners per pipeline, one main
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_record_owners ADD COLUMN pipeline text, ADD COLUMN is_main boolean NOT NULL DEFAULT false;
UPDATE public.crm_record_owners o SET pipeline = r.pipeline FROM public.crm_records r WHERE r.id = o.record_id;
UPDATE public.crm_record_owners o SET is_main = true
  FROM (SELECT DISTINCT ON (record_id, pipeline) record_id, pipeline, owner_email
          FROM public.crm_record_owners ORDER BY record_id, pipeline, added_at, owner_email) m
 WHERE o.record_id = m.record_id AND o.pipeline = m.pipeline AND o.owner_email = m.owner_email;
-- pipeline stays nullable: NULL means the card's home pipeline. The trigger
-- below always fills it; only a bulk load with triggers off (a test fixture
-- under session_replication_role = replica) leaves it empty, and every #4847
-- reader treats that as home.
ALTER TABLE public.crm_record_owners
  ADD CONSTRAINT crm_record_owners_pipeline_check CHECK (pipeline IS NULL OR pipeline IN ('hosts','creators')),
  DROP CONSTRAINT crm_record_owners_pkey,
  ADD CONSTRAINT crm_record_owners_key UNIQUE NULLS NOT DISTINCT (record_id, pipeline, owner_email);
CREATE UNIQUE INDEX crm_record_owners_one_main ON public.crm_record_owners (record_id, pipeline) WHERE is_main;

-- Existing writers send neither pipeline nor is_main: the home pipeline, and
-- main when the card has none there yet. A row moved to another card (merge)
-- is main there only if that card has none.
CREATE FUNCTION public.crm_4847_owner_fill() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.pipeline IS NULL OR (TG_OP = 'UPDATE' AND NEW.record_id <> OLD.record_id) THEN
    SELECT c.pipeline INTO NEW.pipeline FROM public.crm_records c WHERE c.id = NEW.record_id;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.record_id <> OLD.record_id OR NEW.pipeline IS DISTINCT FROM OLD.pipeline THEN
    IF EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = NEW.record_id AND o.pipeline IS NOT DISTINCT FROM NEW.pipeline AND o.is_main
                  AND NOT (TG_OP = 'UPDATE' AND o.record_id = OLD.record_id AND o.pipeline IS NOT DISTINCT FROM OLD.pipeline AND o.owner_email = OLD.owner_email)) THEN
      NEW.is_main := false;
    ELSE
      NEW.is_main := true;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_owner_fill() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_owner_fill BEFORE INSERT OR UPDATE OF record_id, pipeline ON public.crm_record_owners
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_owner_fill();

CREATE FUNCTION public.crm_4847_owner_promote() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- A main owner who leaves (deleted, or moved to another card) hands over to
  -- the next owner. An explicit swap of the main flag is the caller's job.
  IF OLD.is_main AND (TG_OP = 'DELETE' OR NEW.record_id <> OLD.record_id OR NEW.pipeline IS DISTINCT FROM OLD.pipeline)
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = OLD.record_id AND o.pipeline IS NOT DISTINCT FROM OLD.pipeline AND o.is_main) THEN
    UPDATE public.crm_record_owners o SET is_main = true
     WHERE (o.record_id, o.owner_email) = (
       SELECT x.record_id, x.owner_email FROM public.crm_record_owners x
        WHERE x.record_id = OLD.record_id AND x.pipeline IS NOT DISTINCT FROM OLD.pipeline
        ORDER BY x.added_at, x.owner_email LIMIT 1)
       AND o.pipeline IS NOT DISTINCT FROM OLD.pipeline;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_owner_promote() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_owner_promote AFTER DELETE OR UPDATE OF record_id, pipeline ON public.crm_record_owners
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_owner_promote();

-- Copied from 20281130034571_issue_4571_w3_crm_card_watchers_contacts.sql; #4847:
-- only the home pipeline's owners (the "AND o.pipeline = v_rec.pipeline" lines).
CREATE OR REPLACE FUNCTION public.crm_record_set_owners(p_id uuid, p_owner_emails text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v        record;
  v_rec    public.crm_records;
  v_new    text[];
  v_old    text[];
  v_now    timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id AND c.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);

  v_new := public.crm_clean_owners(to_jsonb(COALESCE(p_owner_emails, ARRAY[]::text[])));
  SELECT COALESCE(array_agg(o.owner_email ORDER BY o.owner_email), ARRAY[]::text[]) INTO v_old
  FROM public.crm_record_owners o WHERE o.record_id = v_rec.id
    AND COALESCE(o.pipeline, v_rec.pipeline) = v_rec.pipeline;  -- #4847

  -- #4571 W3 gate for INVARIANT crm-record-watchers-optional-not-owner: a
  -- watcher is not also an owner (take them off Watching first).
  PERFORM public.crm_4571_people_overlap(v_rec.id, v_new, NULL);
  IF v_new = v_old THEN
    RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', false);
  END IF;
  IF cardinality(v_old) > 0 AND cardinality(v_new) = 0 THEN
    RAISE EXCEPTION 'last_owner: A card always keeps one owner. Add someone else first, then remove this one.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.crm_record_owners o
   WHERE o.record_id = v_rec.id AND NOT (o.owner_email = ANY (v_new))
     AND COALESCE(o.pipeline, v_rec.pipeline) = v_rec.pipeline;  -- #4847
  INSERT INTO public.crm_record_owners (record_id, pipeline, owner_email, added_by, added_at)
  SELECT v_rec.id, v_rec.pipeline, n.e, v.actor_email, v_now
  FROM unnest(v_new) AS n(e)
  WHERE NOT (n.e = ANY (v_old));
  UPDATE public.crm_records SET updated_by = v.actor_email, updated_at = v_now WHERE id = v_rec.id;
  PERFORM public.crm_audit(v.actor_email, 'crm.owners_set', 'crm_record', v_rec.id::text,
    jsonb_strip_nulls(jsonb_build_object('via', v.via))
      || jsonb_build_object('before', to_jsonb(v_old), 'after', to_jsonb(v_new)));
  IF cardinality(v_old) = 0 AND v_rec.pipeline = 'hosts' THEN
    PERFORM public.ops_host_adopt_cards(v_rec.id, v.actor_email, v.via);
  END IF;

  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id;
  RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', true);
END;
$function$;

-- Copied from 20281130034571_issue_4571_w3_crm_card_watchers_contacts.sql; #4847:
-- only the home pipeline's owners.
CREATE OR REPLACE FUNCTION public.crm_record_set_people(p_id uuid, p_owner_emails text[], p_watcher_emails text[], p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v       record;
  v_rec   public.crm_records;
  v_own   text[];
  v_wat   text[];
  v_old_o text[];
  v_old_w text[];
  v_now   timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id AND c.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);
  IF p_expected_updated_at IS NOT NULL AND v_rec.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'stale: Someone changed this card since you opened it, so nothing was changed. Read it again and try once more.'
      USING ERRCODE = 'PT409';
  END IF;

  v_own := public.crm_clean_owners(to_jsonb(COALESCE(p_owner_emails, ARRAY[]::text[])));
  BEGIN
    v_wat := public.crm_clean_owners(to_jsonb(COALESCE(p_watcher_emails, ARRAY[]::text[])));
  EXCEPTION WHEN invalid_parameter_value THEN
    RAISE EXCEPTION '%', replace(replace(SQLERRM, 'too_many_owners: A card can have at most 10 owners.', 'too_many_watchers: A card can have at most 10 watchers.'),
                                 'unknown_owner:', 'unknown_watcher:') USING ERRCODE = '22023';
  END;
  PERFORM public.crm_4571_people_overlap(v_rec.id, v_own, v_wat);
  SELECT COALESCE(array_agg(o.owner_email ORDER BY o.owner_email), ARRAY[]::text[]) INTO v_old_o
    FROM public.crm_record_owners o WHERE o.record_id = v_rec.id AND COALESCE(o.pipeline, v_rec.pipeline) = v_rec.pipeline;  -- #4847
  SELECT COALESCE(array_agg(w.watcher_email ORDER BY w.watcher_email), ARRAY[]::text[]) INTO v_old_w
    FROM public.crm_record_watchers w WHERE w.record_id = v_rec.id;
  IF v_own = v_old_o AND v_wat = v_old_w THEN
    RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', false);
  END IF;
  IF cardinality(v_old_o) > 0 AND cardinality(v_own) = 0 THEN
    RAISE EXCEPTION 'last_owner: A card always keeps one owner. Add someone else first, then remove this one.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.crm_record_watchers w WHERE w.record_id = v_rec.id AND NOT (w.watcher_email = ANY (v_wat));
  DELETE FROM public.crm_record_owners o WHERE o.record_id = v_rec.id AND NOT (o.owner_email = ANY (v_own))
     AND COALESCE(o.pipeline, v_rec.pipeline) = v_rec.pipeline;  -- #4847
  INSERT INTO public.crm_record_owners (record_id, pipeline, owner_email, added_by, added_at)
  SELECT v_rec.id, v_rec.pipeline, n.e, v.actor_email, v_now FROM unnest(v_own) AS n(e) WHERE NOT (n.e = ANY (v_old_o));
  INSERT INTO public.crm_record_watchers (record_id, watcher_email, added_by, added_at)
  SELECT v_rec.id, n.e, v.actor_email, v_now FROM unnest(v_wat) AS n(e) WHERE NOT (n.e = ANY (v_old_w));
  UPDATE public.crm_records SET updated_by = v.actor_email, updated_at = v_now WHERE id = v_rec.id;
  PERFORM public.crm_audit(v.actor_email, 'crm.people_set', 'crm_record', v_rec.id::text,
    jsonb_strip_nulls(jsonb_build_object('via', v.via))
      || jsonb_build_object('before', jsonb_build_object('owners', to_jsonb(v_old_o), 'watchers', to_jsonb(v_old_w)),
                            'after', jsonb_build_object('owners', to_jsonb(v_own), 'watchers', to_jsonb(v_wat))));
  IF cardinality(v_old_o) = 0 AND cardinality(v_own) > 0 AND v_rec.pipeline = 'hosts' THEN
    PERFORM public.ops_host_adopt_cards(v_rec.id, v.actor_email, v.via);
  END IF;
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id;
  RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', true);
END;
$function$;

-- The card must be in the pipeline (home, or added with crm_record_pipeline_add).
CREATE FUNCTION public.crm_4847_record_in(p_record uuid, p_pipeline text) RETURNS public.crm_records
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_rec public.crm_records;
BEGIN
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_record AND c.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF p_pipeline IS NOT NULL AND p_pipeline <> v_rec.pipeline AND NOT EXISTS (
       SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = p_pipeline) THEN
    RAISE EXCEPTION '%', format('not_in_pipeline: This card is not in %s. Add it to %s first.', p_pipeline, p_pipeline) USING ERRCODE = '22023';
  END IF;
  RETURN v_rec;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_record_in(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_record_in(uuid, text) TO service_role;

-- S26.11 to S26.13: owners of one pipeline, with the main one, and a reason.
CREATE FUNCTION public.crm_record_owners_set(p_id uuid, p_pipeline text, p_owner_emails text[], p_main text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_rec public.crm_records; v_reason text; v_pipe text; v_new text[]; v_old text[]; v_old_main text; v_main text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_reason := public.crm_4847_reason(p_reason);
  v_rec := public.crm_4847_record_in(p_id, p_pipeline);
  v_pipe := COALESCE(p_pipeline, v_rec.pipeline);
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);
  v_new := public.crm_clean_owners(to_jsonb(COALESCE(p_owner_emails, ARRAY[]::text[])));
  v_main := lower(btrim(COALESCE(p_main, '')));
  IF v_main = '' THEN v_main := v_new[1]; END IF;
  IF cardinality(v_new) > 0 AND NOT (v_main = ANY (v_new)) THEN
    RAISE EXCEPTION 'invalid_main: The main owner must be one of the owners.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(array_agg(o.owner_email ORDER BY o.owner_email), ARRAY[]::text[]), max(o.owner_email) FILTER (WHERE o.is_main)
    INTO v_old, v_old_main
    FROM public.crm_record_owners o WHERE o.record_id = p_id AND COALESCE(o.pipeline, v_rec.pipeline) = v_pipe;
  IF cardinality(v_old) > 0 AND cardinality(v_new) = 0 THEN
    RAISE EXCEPTION 'last_owner: A card always keeps one owner. Add someone else first, then remove this one.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.crm_4571_people_overlap(v_rec.id, v_new, NULL);
  DELETE FROM public.crm_record_owners o WHERE o.record_id = p_id AND COALESCE(o.pipeline, v_rec.pipeline) = v_pipe AND NOT (o.owner_email = ANY (v_new));
  INSERT INTO public.crm_record_owners (record_id, pipeline, owner_email, added_by, added_at, is_main)
  SELECT p_id, v_pipe, n.e, v.actor_email, clock_timestamp(), false FROM unnest(v_new) AS n(e) WHERE NOT (n.e = ANY (v_old));
  -- One main: clear it, then set it on the chosen owner.
  UPDATE public.crm_record_owners o SET is_main = false WHERE o.record_id = p_id AND COALESCE(o.pipeline, v_rec.pipeline) = v_pipe AND o.is_main AND o.owner_email <> v_main;
  UPDATE public.crm_record_owners o SET is_main = true WHERE o.record_id = p_id AND COALESCE(o.pipeline, v_rec.pipeline) = v_pipe AND o.owner_email = v_main AND NOT o.is_main;
  UPDATE public.crm_records SET updated_by = v.actor_email, updated_at = clock_timestamp() WHERE id = p_id;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.owners_set', 'crm_record', p_id::text,
    jsonb_strip_nulls(jsonb_build_object('via', v.via, 'pipeline', v_pipe))
      || jsonb_build_object('before', jsonb_build_object('owners', to_jsonb(v_old), 'main', v_old_main),
                            'after', jsonb_build_object('owners', to_jsonb(v_new), 'main', v_main)), v_reason);
  IF cardinality(v_old) = 0 AND cardinality(v_new) > 0 AND v_pipe = 'hosts' AND v_rec.pipeline = 'hosts' THEN
    PERFORM public.ops_host_adopt_cards(v_rec.id, v.actor_email, v.via);
  END IF;
  RETURN jsonb_build_object('record_id', p_id, 'pipeline', v_pipe, 'owners', to_jsonb(v_new), 'main', v_main);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_owners_set(uuid, text, text[], text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_owners_set(uuid, text, text[], text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Demo outcomes (D-2)
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_record_demos
  ADD COLUMN outcome text CHECK (outcome IN ('yes','not_now','no_show','rescheduled')),
  ADD COLUMN outcome_at timestamptz,
  ADD COLUMN outcome_by text,
  ADD COLUMN outcome_reason text CHECK (outcome_reason IS NULL OR char_length(outcome_reason) <= 300),
  ADD CONSTRAINT crm_record_demos_outcome_shape CHECK ((outcome IS NULL) = (outcome_at IS NULL));

CREATE FUNCTION public.crm_demo_set_outcome(p_booking uuid, p_outcome text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; d public.crm_record_demos; v_before text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_reason := public.crm_4847_reason(p_reason);
  IF p_outcome IS NULL OR p_outcome NOT IN ('yes','not_now','no_show','rescheduled') THEN
    RAISE EXCEPTION 'invalid_outcome: A demo outcome is one of yes, not_now, no_show or rescheduled.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO d FROM public.crm_record_demos x WHERE x.booking_id = p_booking FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That demo is not linked to a card.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.ops_claim_assert('crm_record', d.record_id, v.actor_email, v.via);
  IF p_outcome = 'yes' AND NOT EXISTS (SELECT 1 FROM public.book_call_leads k WHERE k.id = p_booking AND k.call_at <= now()
                                          AND k.status NOT IN ('cancelled','declined')) THEN
    RAISE EXCEPTION 'demo_not_held: The demo has not taken place yet, so it has no outcome.' USING ERRCODE = '22023';
  END IF;
  v_before := d.outcome;
  UPDATE public.crm_record_demos SET outcome = p_outcome, outcome_at = clock_timestamp(), outcome_by = v.actor_email, outcome_reason = v_reason
   WHERE booking_id = p_booking;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (d.record_id, 'note', v.actor_email, v.via,
          format('Demo outcome: %s. %s', CASE p_outcome WHEN 'yes' THEN 'Yes' WHEN 'not_now' THEN 'Not now' WHEN 'no_show' THEN 'No show' ELSE 'Rescheduled' END, v_reason),
          clock_timestamp(), clock_timestamp(), 'hosts');
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.demo_outcome', 'crm_record', d.record_id::text,
    jsonb_strip_nulls(jsonb_build_object('booking_id', p_booking, 'before', v_before, 'after', p_outcome, 'via', v.via)), v_reason);
  RETURN jsonb_build_object('record_id', d.record_id, 'booking_id', p_booking, 'outcome', p_outcome);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_demo_set_outcome(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_demo_set_outcome(uuid, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. History tags its pipeline
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_activity ADD COLUMN pipeline text CHECK (pipeline IS NULL OR pipeline IN ('hosts','creators'));
COMMENT ON COLUMN public.crm_activity.pipeline IS
  '#4847: the pipeline this entry belongs to; NULL = the card''s home pipeline (or both, for a touch or a note).';

-- ---------------------------------------------------------------------------
-- 6. Stage moves: p_pipeline and p_skip_automations. Copied from
--    20281130034571_issue_4571_w3_crm_card_watchers_contacts.sql; #4847 edits marked.
-- ---------------------------------------------------------------------------
-- The six-argument form has no defaults, so every existing call (two to four
-- arguments, positional or named) still reaches the four-argument form below,
-- which hands over to it for the home pipeline.
CREATE FUNCTION public.crm_record_move_stage(p_id uuid, p_to text, p_reason text, p_expected_from text,
                                             p_pipeline text, p_skip_automations boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v        record;
  v_rec    public.crm_records;
  v_pipe   text;
  v_from   text;
  v_from_reason text;
  v_to     jsonb;
  v_reason text;
  v_list   text;
  v_act    uuid;
  v_now    timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  -- #4847: the card, in the pipeline asked for (default its home).
  v_rec := public.crm_4847_record_in(p_id, p_pipeline);
  v_pipe := COALESCE(p_pipeline, v_rec.pipeline);
  IF v_pipe = v_rec.pipeline THEN
    v_from := v_rec.stage; v_from_reason := v_rec.stage_reason;
  ELSE
    SELECT x.stage, x.stage_reason INTO v_from, v_from_reason FROM public.crm_record_pipelines x
     WHERE x.record_id = p_id AND x.pipeline = v_pipe FOR UPDATE;
  END IF;
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);

  v_to := public.crm_stage_def(v_pipe, p_to);
  IF v_to IS NULL OR COALESCE((v_to->>'retired')::boolean, false) THEN
    SELECT string_agg(s->>'id', ', ') INTO v_list
    FROM jsonb_array_elements(public.crm_pipeline_def(v_pipe)->'stages') s WHERE NOT COALESCE((s->>'legacy')::boolean, false);
    RAISE EXCEPTION '%', format('invalid_stage: %s is not a stage of %s. Use one of: %s.', COALESCE(p_to, 'nothing'), v_pipe, v_list)
      USING ERRCODE = '22023';
  END IF;
  IF v_from = p_to THEN
    RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', false, 'activity_id', NULL, 'pipeline', v_pipe);
  END IF;
  -- The caller says which stage it last saw the card in. If the card has
  -- moved since, nothing is moved: the caller reads the card again.
  IF p_expected_from IS NOT NULL THEN
    IF public.crm_stage_def(v_pipe, p_expected_from) IS NULL THEN
      SELECT string_agg(s->>'id', ', ') INTO v_list
      FROM jsonb_array_elements(public.crm_pipeline_def(v_pipe)->'stages') s;
      RAISE EXCEPTION '%', format('invalid_stage: %s is not a stage of %s. Use one of: %s.', p_expected_from, v_pipe, v_list)
        USING ERRCODE = '22023';
    END IF;
    IF v_from <> p_expected_from THEN
      RAISE EXCEPTION '%', format('stage_changed: This card is in %s now, not %s, so nothing was moved. Read the card again and move it from where it is.',
          public.crm_stage_def(v_pipe, v_from)->>'label',
          public.crm_stage_def(v_pipe, p_expected_from)->>'label')
        USING ERRCODE = '22023', DETAIL = v_from;
    END IF;
  END IF;
  IF COALESCE((v_to->>'auto')::boolean, false) THEN
    RAISE EXCEPTION 'stage_sets_itself: Live sets itself when the linked brand has a public listing. Move the card to Setting up and link the brand instead.'
      USING ERRCODE = '22023';
  END IF;
  IF v_pipe = 'hosts' AND v_from = 'live' AND p_to <> 'lost' AND (v_to->>'pos')::integer < (public.crm_stage_def('hosts', 'live')->>'pos')::integer THEN
    RAISE EXCEPTION 'stage_is_live: This host has a public listing, so it stays in Live. Mark it as lost if the relationship ended.'
      USING ERRCODE = '22023';
  END IF;
  -- Lost and Passed need a reason; it is normalised and checked by the shared
  -- helper. Any other stage keeps no reason, whatever was sent.
  IF COALESCE((v_to->>'terminal')::boolean, false) THEN
    v_reason := public.crm_validate_fields(v_pipe, jsonb_build_object('stage_reason', p_reason), 'reason')->>'stage_reason';
  END IF;
  -- ONE rule for a creator at Booked or later (every stage from Booked on
  -- that is not the closing stage Passed): the agreement is marked signed.
  IF v_pipe = 'creators'
     AND (v_to->>'pos')::integer >= (public.crm_stage_def('creators', 'booked')->>'pos')::integer
     AND NOT COALESCE((v_to->>'terminal')::boolean, false)
     AND v_rec.agreement IS DISTINCT FROM 'signed' THEN
    RAISE EXCEPTION '%', format('agreement_required: Mark the agreement as signed before moving to %s.', v_to->>'label')
      USING ERRCODE = '22023';
  END IF;

  -- #4847: the home stage is the card's own; another pipeline's is its row's.
  -- Both writes pass the validity, demo and proof guards.
  IF v_pipe = v_rec.pipeline THEN
    UPDATE public.crm_records
       SET stage = p_to, stage_reason = v_reason, updated_by = v.actor_email, updated_at = v_now
     WHERE id = v_rec.id;
  ELSE
    UPDATE public.crm_record_pipelines SET stage = p_to, stage_reason = v_reason
     WHERE record_id = v_rec.id AND pipeline = v_pipe;
    UPDATE public.crm_records SET updated_by = v.actor_email, updated_at = v_now WHERE id = v_rec.id;
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
  VALUES (v_rec.id, 'stage_move', v.actor_email, v.via, v_reason, v_from, p_to, v_now, v_now, v_pipe)
  RETURNING id INTO v_act;
  PERFORM public.crm_audit(v.actor_email, 'crm.stage_move', 'crm_record', v_rec.id::text,
    jsonb_strip_nulls(jsonb_build_object('via', v.via, 'pipeline', CASE WHEN v_pipe <> v_rec.pipeline THEN v_pipe END,
                                         'automations', CASE WHEN p_skip_automations THEN 'skipped' END)) || jsonb_build_object(
      'activity_id', v_act,
      'before', jsonb_build_object('stage', v_from, 'stage_reason', v_from_reason),
      'after', jsonb_build_object('stage', p_to, 'stage_reason', v_reason)));
  -- #4571 W3: the record's watchers hear about it (a person's move pushes).
  PERFORM public.crm_notify_watchers(v_rec.id, v_act, v.actor_email,
    format('%s moved %s to %s', public.ops_name(v.actor_email), v_rec.name, v_to->>'label'), 'status');

  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id;
  RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', true, 'activity_id', v_act, 'pipeline', v_pipe,
                            'automations', CASE WHEN p_skip_automations THEN 'skipped' ELSE 'run' END);
END;
$function$;
REVOKE ALL ON FUNCTION public.crm_record_move_stage(uuid, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_move_stage(uuid, text, text, text, text, boolean) TO authenticated, service_role;

-- Copied in spirit from 20281130034571_issue_4571_w3_crm_card_watchers_contacts.sql
-- (same signature, same grants); #4847: the body is now the six-argument form.
CREATE OR REPLACE FUNCTION public.crm_record_move_stage(p_id uuid, p_to text, p_reason text DEFAULT NULL::text, p_expected_from text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT public.crm_record_move_stage(p_id, p_to, p_reason, p_expected_from, NULL::text, false)
$function$;

-- S33.5: the same card joins the other pipeline at a chosen stage.
CREATE FUNCTION public.crm_record_pipeline_add(p_record uuid, p_pipeline text, p_stage text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_rec public.crm_records; v_act uuid; v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  v_rec := public.crm_4847_record_in(p_record, NULL);
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);
  IF EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = p_pipeline) THEN
    RAISE EXCEPTION '%', format('already_in_pipeline: This card is already in %s.', p_pipeline) USING ERRCODE = '22023';
  END IF;
  IF p_stage IS NULL OR COALESCE((public.crm_stage_def(p_pipeline, p_stage)->>'terminal')::boolean, false) THEN
    RAISE EXCEPTION '%', format('invalid_stage: Pick the %s stage the card starts in (not a closing one).', p_pipeline) USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.crm_record_pipelines (record_id, pipeline, is_home, stage, joined_reason, joined_by, joined_at)
  VALUES (p_record, p_pipeline, false, p_stage, v_reason, v.actor_email, v_now);
  -- The person adding it owns it there too, unless the card's main owner does.
  INSERT INTO public.crm_record_owners (record_id, pipeline, owner_email, added_by, added_at)
  SELECT p_record, p_pipeline, COALESCE(
           (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = p_record AND COALESCE(o.pipeline, v_rec.pipeline) = v_rec.pipeline AND o.is_main),
           v.actor_email), v.actor_email, v_now
  WHERE EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = COALESCE(
           (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = p_record AND COALESCE(o.pipeline, v_rec.pipeline) = v_rec.pipeline AND o.is_main),
           v.actor_email));
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', v.actor_email, v.via,
          format('Added to %s at %s. %s', initcap(p_pipeline), public.crm_stage_def(p_pipeline, p_stage)->>'label', v_reason),
          v_now, v_now, p_pipeline)
  RETURNING id INTO v_act;
  UPDATE public.crm_records SET updated_by = v.actor_email, updated_at = v_now WHERE id = p_record;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.pipeline_add', 'crm_record', p_record::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', p_pipeline, 'stage', p_stage, 'via', v.via, 'activity_id', v_act)), v_reason);
  RETURN jsonb_build_object('record_id', p_record, 'pipelines', public.crm_record_pipelines_json(p_record));
END;
$$;

-- The card's pipelines, for the chip "Also Hosts · <stage>" (S33).
CREATE FUNCTION public.crm_record_pipelines_json(p_record uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'pipeline', x.pipeline, 'is_home', x.is_home, 'stage', x.stage,
      'stage_label', public.crm_stage_def(x.pipeline, x.stage)->>'label',
      'grade', x.grade, 'grade_source', x.grade_source,
      'parked_until', x.parked_until, 'parked_reason', x.parked_reason, 'park_rounds', x.park_rounds,
      'call_tries', x.call_tries, 'sequences_paused_until', x.sequences_paused_until,
      'review_state', x.review_state, 'legacy_stage', x.legacy_stage,
      'main_icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = x.record_id AND i.pipeline = x.pipeline AND i.is_main),
      'main_owner', (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = x.record_id
                       AND COALESCE(o.pipeline, CASE WHEN x.is_home THEN x.pipeline END) = x.pipeline AND o.is_main))
    ORDER BY x.is_home DESC, x.pipeline), '[]'::jsonb)
  FROM public.crm_record_pipelines x WHERE x.record_id = p_record
$$;
REVOKE ALL ON FUNCTION public.crm_record_pipelines_json(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_record_pipelines_json(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.crm_record_pipeline_add(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_pipeline_add(uuid, text, text, text) TO authenticated, service_role;

-- What a signed-in team member reads for one card.
CREATE FUNCTION public.crm_record_pipelines_get(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN public.crm_record_pipelines_json(p_record);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_pipelines_get(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_pipelines_get(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Grade by hand (S8.10), park and unpark (Q9, Q10)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_record_set_grade_by_hand(p_record uuid, p_pipeline text, p_grade text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_rec public.crm_records; v_pipe text; v_before text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_reason := public.crm_4847_reason(p_reason);
  IF p_grade IS NULL OR p_grade NOT IN ('A','B','C') THEN
    RAISE EXCEPTION 'invalid_grade: A grade is A, B or C.' USING ERRCODE = '22023';
  END IF;
  v_rec := public.crm_4847_record_in(p_record, p_pipeline);
  v_pipe := COALESCE(p_pipeline, v_rec.pipeline);
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);
  SELECT x.grade INTO v_before FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = v_pipe FOR UPDATE;
  UPDATE public.crm_record_pipelines
     SET grade = p_grade, grade_source = 'hand', grade_reason = v_reason, score = NULL,
         graded_at = clock_timestamp(), graded_by = v.actor_email
   WHERE record_id = p_record AND pipeline = v_pipe;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', v.actor_email, v.via, format('Grade set by hand to %s. %s', p_grade, v_reason), clock_timestamp(), clock_timestamp(), v_pipe);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.grade_by_hand', 'crm_record', p_record::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', v_pipe, 'before', v_before, 'after', p_grade, 'via', v.via)), v_reason);
  RETURN jsonb_build_object('record_id', p_record, 'pipeline', v_pipe, 'grade', p_grade, 'grade_source', 'hand');
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_set_grade_by_hand(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_set_grade_by_hand(uuid, text, text, text) TO authenticated, service_role;

-- The park itself (shared by the RPC and the sixth "No answer").
CREATE FUNCTION public.crm_4847_park_core(p_record uuid, p_pipeline text, p_until date, p_reason text, p_actor text, p_via text) RETURNS date
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_until date := COALESCE(p_until, public.ops_today(NULL) + 90);
BEGIN
  IF v_until <= public.ops_today(NULL) OR v_until > public.ops_today(NULL) + 366 THEN
    RAISE EXCEPTION 'invalid_until: Park until a date after today and within a year.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_record_pipelines
     SET parked_until = v_until, parked_reason = p_reason, parked_at = clock_timestamp(), parked_by = p_actor,
         park_rounds = park_rounds + 1, call_tries = 0
   WHERE record_id = p_record AND pipeline = p_pipeline;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', p_actor, p_via, left(format('Parked until %s. %s', to_char(v_until, 'FMDD Mon YYYY'), p_reason), 4000),
          clock_timestamp(), clock_timestamp(), p_pipeline);
  RETURN v_until;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_park_core(uuid, text, date, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_park_core(uuid, text, date, text, text, text) TO service_role;

-- Q10: the default return date is 90 days from today.
-- [TRANSITIONAL] "or the next paid date, if earlier" needs the paid-date source
-- (UNVERIFIED in Spec 8/8 §11); until then the caller may pass p_until.
CREATE FUNCTION public.crm_record_park(p_record uuid, p_pipeline text, p_until date DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_rec public.crm_records; v_pipe text; v_until date;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_reason := public.crm_4847_reason(p_reason);
  v_rec := public.crm_4847_record_in(p_record, p_pipeline);
  v_pipe := COALESCE(p_pipeline, v_rec.pipeline);
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);
  IF EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = v_pipe AND x.parked_until IS NOT NULL) THEN
    RAISE EXCEPTION 'already_parked: This card is parked already. Unpark it first, or change the date there.' USING ERRCODE = '22023';
  END IF;
  v_until := public.crm_4847_park_core(p_record, v_pipe, p_until, v_reason, v.actor_email, v.via);
  UPDATE public.crm_records SET updated_by = v.actor_email, updated_at = clock_timestamp() WHERE id = p_record;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.park', 'crm_record', p_record::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', v_pipe, 'until', v_until, 'via', v.via)), v_reason);
  RETURN jsonb_build_object('record_id', p_record, 'pipeline', v_pipe, 'parked_until', v_until);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_park(uuid, text, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_park(uuid, text, date, text) TO authenticated, service_role;

CREATE FUNCTION public.crm_record_unpark(p_record uuid, p_pipeline text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_rec public.crm_records; v_pipe text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_reason := public.crm_4847_reason(p_reason);
  v_rec := public.crm_4847_record_in(p_record, p_pipeline);
  v_pipe := COALESCE(p_pipeline, v_rec.pipeline);
  PERFORM public.ops_claim_assert('crm_record', v_rec.id, v.actor_email, v.via);
  UPDATE public.crm_record_pipelines SET parked_until = NULL, parked_reason = NULL
   WHERE record_id = p_record AND pipeline = v_pipe AND parked_until IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_parked: This card is not parked.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', v.actor_email, v.via, format('Unparked. %s', v_reason), clock_timestamp(), clock_timestamp(), v_pipe);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.unpark', 'crm_record', p_record::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', v_pipe, 'via', v.via)), v_reason);
  RETURN jsonb_build_object('record_id', p_record, 'pipeline', v_pipe, 'parked_until', NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_unpark(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_unpark(uuid, text, text) TO authenticated, service_role;

-- On the return date the card comes back to its owner (Q9: from the third
-- return, "Park again or Lost").
CREATE FUNCTION public.crm_4847_park_returns() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r record; v_n integer := 0; v_today date := public.ops_today(NULL);
BEGIN
  FOR r IN SELECT x.record_id, x.pipeline, x.park_rounds, x.is_home FROM public.crm_record_pipelines x
            JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL
           WHERE x.parked_until IS NOT NULL AND x.parked_until <= v_today
           ORDER BY x.parked_until, x.record_id FOR UPDATE OF x SKIP LOCKED LOOP
    UPDATE public.crm_record_pipelines SET parked_until = NULL, parked_reason = NULL WHERE record_id = r.record_id AND pipeline = r.pipeline;
    IF r.is_home THEN
      UPDATE public.crm_records SET due_on = v_today,
             next_action = CASE WHEN r.park_rounds >= 2 THEN 'Back from park again: park again or mark Lost'
                                ELSE 'Back from park: get back in touch' END,
             updated_by = 'system', updated_at = clock_timestamp()
       WHERE id = r.record_id;
    END IF;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (r.record_id, 'note', NULL, 'system',
            CASE WHEN r.park_rounds >= 2 THEN 'Back from park (round ' || r.park_rounds || '). Park again or mark Lost.'
                 ELSE 'Back from park.' END, clock_timestamp(), clock_timestamp(), r.pipeline);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_park_returns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_park_returns() TO service_role;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.schedule('crm_4847_park_returns', '15 5 * * *', 'SELECT public.crm_4847_park_returns()');
  END IF;
END
$cron$;

-- ---------------------------------------------------------------------------
-- 8. Call outcomes applied on the server (S24.10, SC-20)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_apply_call_outcome() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_pipe text; v_rec public.crm_records; v_tries smallint; v_today date := public.ops_today(NULL);
  v_next text; v_due date; v_act uuid; v_phones integer;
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
       WHERE record_id = NEW.record_id AND pipeline = v_pipe RETURNING call_tries INTO v_tries;
      IF v_tries >= 6 THEN
        PERFORM public.crm_4847_park_core(NEW.record_id, v_pipe, NULL, 'No answer 6 times.', COALESCE(NEW.actor_email, 'system'), COALESCE(NEW.via, 'system'));
        v_next := 'Parked after 6 calls with no answer';
        v_due := NULL;
      ELSE
        v_due := public.crm_4571_working_days_after(v_today, 1);
        v_next := CASE WHEN v_tries >= 3 THEN format('No answer %s of 6: send a WhatsApp, then call again', v_tries)
                       ELSE format('No answer %s of 6: call again', v_tries) END;
      END IF;
    WHEN 'call_back' THEN
      v_due := public.crm_4571_working_days_after(v_today, 1);
      v_next := 'Call them back when they asked';
    WHEN 'spoke_follow_up' THEN
      v_due := public.crm_4571_working_days_after(v_today, 2);
      v_next := 'Send a WhatsApp recap of the call, then follow up';
      -- Q28: marketing sequences pause for 7 days in every pipeline the card is in.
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
$$;
REVOKE ALL ON FUNCTION public.crm_4847_apply_call_outcome() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_apply_call_outcome AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.call_outcome IS NOT NULL) EXECUTE FUNCTION public.crm_4847_apply_call_outcome();

-- ---------------------------------------------------------------------------
-- 8b. Linking a brand no longer moves a card into the legacy Onboarded stage.
--     Copied from 20281130114571_issue_4571_final_gate_fixes.sql; #4847: a
--     linked brand moves the card to Setting up only when that stage's proof
--     holds (a demo with the outcome Yes, and its ICP, grade, city and owner);
--     otherwise the link is noted. Live still sets itself (crm_reconcile_live),
--     and a Live card whose brand has no listing goes back to Setting up.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crm_apply_brand_link(p_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  r       public.crm_records;
  v_moved text;
  v_brand text;
  v_now   timestamptz := clock_timestamp();
BEGIN
  -- #4571 final: archived (merged) cards are off the board; nothing moves them.
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_id AND c.deleted_at IS NULL AND c.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND OR r.pipeline <> 'hosts' THEN
    RETURN NULL;
  END IF;
  SELECT b.name INTO v_brand FROM public.brands b WHERE b.id = r.brand_id;

  IF r.stage = 'live' AND NOT public.crm_brand_is_live(r.brand_id) THEN
    UPDATE public.crm_records SET stage = 'setup', updated_at = v_now WHERE id = r.id;  -- #4847: was onboarded
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
    VALUES (r.id, 'stage_move', NULL, 'system',
            CASE WHEN r.brand_id IS NULL
                 THEN 'Brand link removed. Stage moved back to Setting up.'
                 ELSE 'Linked to ' || COALESCE(v_brand, 'a Mingla brand') || ', which has no public listing yet. Stage moved back to Setting up.'
            END,
            'live', 'setup', v_now, v_now, 'hosts');
    RETURN 'setup';
  END IF;

  IF r.brand_id IS NULL THEN
    IF r.stage IN ('onboarded', 'setup') THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
      VALUES (r.id, 'note', NULL, 'system',
              format('Brand link removed. The card stays in %s.', public.crm_stage_def('hosts', r.stage)->>'label'), v_now, v_now, 'hosts');
    END IF;
    RETURN NULL;
  END IF;
  IF (public.crm_stage_def('hosts', r.stage)->>'pos')::integer < (public.crm_stage_def('hosts', 'setup')->>'pos')::integer
     AND r.stage <> 'lost' AND public.crm_stage_proof_allowed(r.id, 'setup') AND public.crm_demo_stage_allowed(r.id, 'setup') THEN
    UPDATE public.crm_records SET stage = 'setup', updated_at = v_now WHERE id = r.id;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
    VALUES (r.id, 'stage_move', NULL, 'system',
            'Linked to ' || COALESCE(v_brand, 'a Mingla brand') || '. Stage moved to Setting up.',
            r.stage, 'setup', v_now, v_now, 'hosts');
    v_moved := 'setup';
  ELSIF r.stage NOT IN ('live', 'first_sale', 'selling') THEN
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (r.id, 'note', NULL, 'system',
            'Linked to ' || COALESCE(v_brand, 'a Mingla brand') || '. The stage moves when its proof is logged.', v_now, v_now, 'hosts');
  END IF;
  IF public.crm_reconcile_live(p_id) > 0 THEN
    v_moved := 'live';
  END IF;
  RETURN v_moved;
END;
$function$;

-- Copied from 20281130104571_issue_4571_w7_brand_counts.sql (pg_get_functiondef);
-- #4847: First sale and Selling are past Live, so the auto-Live never moves them back.
CREATE OR REPLACE FUNCTION public.crm_reconcile_live(p_record_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c            record;
  r            public.crm_records;
  v_n          integer := 0;
  v_failed     integer := 0;
  v_failed_ids uuid[] := ARRAY[]::uuid[];
  v_fp         text;
  v_now        timestamptz;
  v_act        uuid;
BEGIN
  FOR c IN
    SELECT x.id, x.brand_id
    FROM public.crm_records x
    WHERE x.pipeline = 'hosts'
      AND x.deleted_at IS NULL
      AND x.archived_at IS NULL  -- #4571 final
      AND x.brand_id IS NOT NULL
      AND x.stage NOT IN ('live', 'lost', 'first_sale', 'selling')  -- #4847
      AND (p_record_id IS NULL OR x.id = p_record_id)
    ORDER BY x.id
  LOOP
    BEGIN
      IF public.crm_brand_is_live(c.brand_id) THEN
        -- Lock the one host, then look again: it may have moved, been
        -- unlinked or been deleted since the list above was read.
        SELECT * INTO r FROM public.crm_records k WHERE k.id = c.id FOR UPDATE;
        IF FOUND AND r.deleted_at IS NULL AND r.archived_at IS NULL AND r.stage NOT IN ('live', 'lost', 'first_sale', 'selling')  -- #4847
           AND public.crm_brand_is_live(r.brand_id) THEN
          v_now := clock_timestamp();
          UPDATE public.crm_records
             SET stage = 'live', went_live_at = COALESCE(went_live_at, v_now),
                 updated_by = 'system', updated_at = v_now
           WHERE id = r.id;
          INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at)
          VALUES (r.id, 'stage_move', NULL, 'system',
                  'First listing went live. Stage moved to Live automatically.', r.stage, 'live', v_now, v_now)
          RETURNING id INTO v_act;
          PERFORM public.crm_audit('system', 'crm.stage_auto_live', 'crm_record', r.id::text,
            jsonb_build_object('from', r.stage, 'to', 'live', 'brand_id', r.brand_id, 'activity_id', v_act));
          v_n := v_n + 1;
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      -- Everything this host's block did is undone; the others are untouched.
      v_failed := v_failed + 1;
      v_failed_ids := v_failed_ids || c.id;
      RAISE WARNING 'crm_reconcile_live: host % was skipped and will be tried again on the next run (% %)',
        c.id, SQLSTATE, SQLERRM;
    END;
  END LOOP;

  IF v_failed > 0 THEN
    v_fp := md5(array_to_string(ARRAY(SELECT f.id FROM unnest(v_failed_ids) AS f(id) ORDER BY 1), ','));
    IF p_record_id IS NOT NULL THEN
      PERFORM public.crm_audit('system', 'crm.reconcile_failed', 'crm_pipeline', 'hosts',
        jsonb_build_object('failed', v_failed, 'promoted', v_n, 'scope', 'record', 'fingerprint', v_fp));
    ELSIF NOT EXISTS (
            SELECT 1 FROM public.admin_audit_log l
             WHERE l.action = 'crm.reconcile_failed'
               AND l.metadata->>'scope' = 'scheduled'
               AND l.metadata->>'fingerprint' = v_fp
               AND l.created_at > clock_timestamp() - interval '24 hours') THEN
      PERFORM public.crm_audit('system', 'crm.reconcile_failed', 'crm_pipeline', 'hosts',
        jsonb_build_object('failed', v_failed, 'promoted', v_n, 'scope', 'scheduled', 'fingerprint', v_fp));
    END IF;
  END IF;

  IF p_record_id IS NULL THEN
    DELETE FROM public.crm_request_keys k WHERE k.created_at < clock_timestamp() - interval '30 days';
  END IF;
  RETURN v_n;
END;
$function$;

-- Copied from 20281130044571_issue_4571_w4_demo_bookings_stage_rule.sql; #4847:
-- a form automation skips (never forces, and audits) a move into a legacy or
-- retired stage, and one whose proof is missing, as it already skips the demo rule.
CREATE OR REPLACE FUNCTION public.forms_move_stage(p_record uuid, p_stage text, p_via text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_rec public.crm_records;
  v_to  jsonb;
  v_act uuid;
BEGIN
  SELECT * INTO v_rec FROM public.crm_records WHERE id = p_record AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR v_rec.stage = p_stage THEN RETURN; END IF;
  -- #4571 W4: Demo booked and later need a linked booked demo. A move the rule
  -- refuses is skipped (never forced) and the skip is audited.
  IF NOT public.crm_demo_stage_allowed(p_record, p_stage) THEN
    PERFORM public.crm_audit('forms@usemingla.com', 'crm.stage_move_skipped', 'crm_record', p_record::text,
      jsonb_build_object('via', left(p_via, 40), 'from', v_rec.stage, 'to', p_stage, 'reason', 'demo_required'));
    RETURN;
  END IF;
  -- The same guards crm_record_move_stage applies; a move it would refuse is skipped, never forced.
  v_to := public.crm_stage_def(v_rec.pipeline, p_stage);
  IF v_to IS NULL OR COALESCE((v_to->>'auto')::boolean, false) OR COALESCE((v_to->>'terminal')::boolean, false)
     OR v_rec.stage = 'live' THEN
    RETURN;
  END IF;
  -- #4847: no move into a legacy or retired stage, and none without its proof.
  IF COALESCE((v_to->>'legacy')::boolean, false) OR COALESCE((v_to->>'retired')::boolean, false)
     OR NOT public.crm_stage_proof_allowed(p_record, p_stage) THEN
    PERFORM public.crm_audit('forms@usemingla.com', 'crm.stage_move_skipped', 'crm_record', p_record::text,
      jsonb_build_object('via', left(p_via, 40), 'from', v_rec.stage, 'to', p_stage,
                         'reason', CASE WHEN COALESCE((v_to->>'legacy')::boolean, false) THEN 'legacy_stage'
                                        WHEN COALESCE((v_to->>'retired')::boolean, false) THEN 'stage_retired' ELSE 'proof_required' END));
    RETURN;
  END IF;
  IF v_rec.pipeline = 'creators'
     AND (v_to->>'pos')::integer >= (public.crm_stage_def('creators', 'booked')->>'pos')::integer
     AND v_rec.agreement IS DISTINCT FROM 'signed' THEN
    RETURN;
  END IF;
  UPDATE public.crm_records SET stage = p_stage, stage_reason = NULL, updated_by = 'forms@usemingla.com', updated_at = now()
   WHERE id = p_record;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, from_stage, to_stage, body, occurred_at, created_at)
  VALUES (p_record, 'stage_move', 'forms@usemingla.com', left(p_via, 40), v_rec.stage, p_stage, NULL, now(), now())
  RETURNING id INTO v_act;
  PERFORM public.crm_audit('forms@usemingla.com', 'crm.stage_move', 'crm_record', p_record::text,
    jsonb_build_object('via', left(p_via, 40), 'activity_id', v_act,
                       'before', jsonb_build_object('stage', v_rec.stage), 'after', jsonb_build_object('stage', p_stage)));
END;
$function$;

-- Copied from 20271201003980_issue_3980_synced_w3_operations.sql (pg_get_functiondef);
-- #4847: the preview names the stage a new brand-linked card really starts in.
CREATE OR REPLACE FUNCTION public.ops_brand_match(p_brand_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  b record; v_idents jsonb := '[]'::jsonb; v_hits jsonb; v_rec public.crm_records; v_kind text;
  v_names text; v_exact uuid[]; v_contact text; v_how text; v_brand jsonb;
  v_country text; v_rows jsonb; v_match text; v_near_phone boolean; v_near_handle boolean; v_near_words text;
  v_decided public.ops_work_cards; v_new uuid[]; v_reask boolean := false; v_new_names text;
  v_same_digits boolean; v_different boolean; v_unsure boolean; v_name_key text; v_two_countries text;
  v_same_bad text; v_ends_bad text;
BEGIN
  SELECT br.id, br.name, br.contact_email, br.contact_phone, br.account_id, br.social_links INTO b
    FROM public.brands br WHERE br.id = p_brand_id AND br.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'gone', 'brand', jsonb_build_object('id', p_brand_id)); END IF;
  v_brand := jsonb_build_object('id', b.id, 'name', b.name);
  IF EXISTS (SELECT 1 FROM public.crm_records h WHERE h.brand_id = b.id AND h.pipeline = 'hosts' AND h.deleted_at IS NULL) THEN
    RETURN jsonb_build_object('status', 'has_card', 'brand', v_brand);
  END IF;
  v_country := public.ops_brand_country(b.id);
  -- The brand's contact email, contact phone, its account's sign-in email
  -- and the handles on its social links, each handle with its platform.
  v_idents := public.ops_brand_idents(b.id);
  v_hits := CASE WHEN jsonb_array_length(v_idents) > 0 THEN public.crm_identifier_matches('hosts', v_idents, NULL) ELSE '[]'::jsonb END;
  -- Only an exact match links by itself (ops_brand_exact_rows): the same
  -- email in its normal form, the same handle on the same platform, or the
  -- same full international phone number. Anything looser is a candidate for
  -- a person to pick.
  v_rows := public.ops_brand_exact_rows(v_idents, v_country);
  v_exact := ARRAY(SELECT DISTINCT (e->>'id')::uuid FROM jsonb_array_elements(v_rows) e ORDER BY 1);

  -- #3980 W3 rework 3: a person's close of this brand's pick or reopen card
  -- is remembered (an agent's or Mingla's close is not a decision), until a
  -- host card that matches exactly appears that was not on that card when
  -- the person decided. Then a person is asked again on that same card;
  -- nothing links by itself.
  -- #3980 W4 rework 2: "a host card that matches exactly and is not on
  -- that card" is ops_brand_new_exact, the very function the cron asks.
  v_decided := public.ops_brand_decided(b.id);
  IF v_decided.id IS NOT NULL THEN
    v_new := public.ops_brand_new_exact(b.id, v_decided.id);
    IF cardinality(v_new) = 0 THEN
      RETURN jsonb_build_object('status', 'decided', 'brand', v_brand, 'card_id', v_decided.id,
        'closed_by', v_decided.closed_by, 'closed_at', v_decided.closed_at, 'close_kind', v_decided.close_kind);
    END IF;
    v_reask := true;
  END IF;

  -- It links only when that one card is the only candidate at all.
  IF NOT v_reask AND cardinality(v_exact) = 1 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_hits) h
                                                               WHERE (h->'record'->>'id')::uuid <> v_exact[1]) THEN
    SELECT * INTO v_rec FROM public.crm_records c
     WHERE c.id = v_exact[1] AND c.deleted_at IS NULL AND c.pipeline = 'hosts';
    -- The words name the field that matched: email, then phone, then the
    -- handle with its platform.
    SELECT CASE WHEN bool_or(e->>'kind' = 'email') THEN 'email' WHEN bool_or(e->>'kind' = 'phone') THEN 'phone' ELSE 'handle' END,
           CASE WHEN bool_or(e->>'kind' = 'email') THEN 'email' WHEN bool_or(e->>'kind' = 'phone') THEN 'phone'
                ELSE COALESCE(min(CASE e->>'platform' WHEN 'instagram' THEN 'Instagram' WHEN 'tiktok' THEN 'TikTok' WHEN 'x' THEN 'X'
                                    WHEN 'facebook' THEN 'Facebook' WHEN 'youtube' THEN 'YouTube' WHEN 'linkedin' THEN 'LinkedIn' END) || ' handle', 'handle') END
      INTO v_match, v_kind
      FROM jsonb_array_elements(v_rows) e WHERE (e->>'id')::uuid = v_exact[1];
    -- A Lost card is never reopened silently: a person decides.
    IF v_rec.id IS NOT NULL AND v_rec.stage = 'lost' THEN
      RETURN jsonb_build_object('status', 'reopen', 'brand', v_brand, 'matched', v_kind, 'match_kind', v_match,
        'record', jsonb_build_object('id', v_rec.id, 'name', v_rec.name, 'stage', v_rec.stage));
    END IF;
    IF v_rec.id IS NOT NULL AND v_rec.brand_id IS NULL THEN
      RETURN jsonb_build_object('status', 'link', 'brand', v_brand, 'matched', v_kind, 'match_kind', v_match,
        'record', jsonb_build_object('id', v_rec.id, 'name', v_rec.name, 'stage', v_rec.stage));
    END IF;
  END IF;

  -- #3980 W4 rework: a host card's name holds at most 160 characters, so the
  -- new card takes the brand's first 160, and the same-name check reads
  -- exactly that name.
  v_name_key := public.crm_name_key(btrim(left(btrim(b.name), 160)));
  IF jsonb_array_length(v_hits) = 0 AND cardinality(v_exact) = 0
     AND NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL
                        AND c.name_key = v_name_key) THEN
    -- The new card keeps the brand's email or phone as its contact. #4847: it
    -- starts in New lead (a linked brand alone is not proof for Setting up),
    -- or Live when the brand already has a public listing.
    v_contact := COALESCE(NULLIF(btrim(COALESCE(b.contact_email, '')), ''), NULLIF(btrim(COALESCE(b.contact_phone, '')), ''),
                          (SELECT NULLIF(btrim(u.email::text), '') FROM auth.users u WHERE u.id = b.account_id));
    RETURN jsonb_build_object('status', 'create', 'brand', v_brand, 'card_name', btrim(left(btrim(b.name), 160)), 'contact', left(v_contact, 200),
      'stage', CASE WHEN public.crm_brand_is_live(b.id) THEN 'live' ELSE 'prospect' END);  -- #4847: was onboarded
  END IF;

  -- Two or more matches, only near matches, the one match already linked to
  -- another brand, or a card of that name: a person picks from every
  -- candidate.
  SELECT string_agg(h->'record'->>'name', ', ' ORDER BY h->'record'->>'name') INTO v_names
    FROM jsonb_array_elements(COALESCE(v_hits, '[]'::jsonb)) h;
  v_how := CASE WHEN v_names IS NULL AND NOT v_reask THEN 'name' WHEN cardinality(v_exact) = 0 THEN 'near' ELSE 'exact' END;
  SELECT COALESCE(bool_or(m->>'kind' = 'phone'), false), COALESCE(bool_or(m->>'kind' = 'handle'), false)
    INTO v_near_phone, v_near_handle
    FROM jsonb_array_elements(COALESCE(v_hits, '[]'::jsonb)) h
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(h->'matched_on') = 'array' THEN h->'matched_on' ELSE '[]'::jsonb END) m;
  -- #3980 W3 rework 3: the words say plainly why a person must pick. Each
  -- near phone is one of: the very same digits with no country on record to
  -- read them in; a number that ends the same that cannot be read as a full
  -- number (no country on record for one side); or a number that ends the
  -- same and is a different full number. Never "not the same number" when
  -- the digits are the same.
  -- #3980 W4 rework (W3 retest P3): the very same digits read in two
  -- countries on record are two different numbers, and the words name both
  -- countries; "no country is on record" only when one is missing.
  -- #3980 W4 rework 2: a side whose country is on record but whose digits
  -- do not read as a phone number there is said plainly ("they do not read
  -- as a phone number in United States"), never "no country is on record".
  -- ka/kb: that side's country is known (written with its country code and
  -- readable, or a country on record); na/nb: the country it is read in.
  SELECT COALESCE(bool_or(f.same AND NOT (f.ka AND f.kb)), false),
         COALESCE(bool_or(NOT f.same AND f.fa IS NOT NULL AND f.fb IS NOT NULL), false),
         COALESCE(bool_or(NOT f.same AND NOT (f.ka AND f.kb)), false),
         min(CASE WHEN f.same AND f.fa IS NOT NULL AND f.fb IS NOT NULL
                  THEN public.ops_country_words(f.na) || ' and ' || public.ops_country_words(f.nb) END),
         min(CASE WHEN f.same AND f.ka AND f.kb AND (f.fa IS NULL OR f.fb IS NULL) THEN f.bad END),
         min(CASE WHEN NOT f.same AND f.ka AND f.kb AND (f.fa IS NULL OR f.fb IS NULL) THEN f.bad END)
    INTO v_same_digits, v_different, v_unsure, v_two_countries, v_same_bad, v_ends_bad
    FROM jsonb_array_elements(COALESCE(v_hits, '[]'::jsonb)) h
    JOIN public.crm_record_identifiers i ON i.record_id = (h->'record'->>'id')::uuid AND i.kind = 'phone'
    JOIN jsonb_array_elements(v_idents) w ON w->>'kind' = 'phone'
         AND right(public.crm_phone_national(i.value_key), 6) = right(public.crm_phone_national(w->>'value_key'), 6)
    CROSS JOIN LATERAL (SELECT public.ops_record_country(i.record_id) AS na, v_country AS nb) c
    CROSS JOIN LATERAL (SELECT
      public.ops_phone_full(i.value_key, CASE WHEN i.value_key ~ '^[+]' THEN NULL
                                              ELSE public.ops_country_calling_code(c.na) END) AS fa,
      public.ops_phone_full(w->>'value_key', CASE WHEN w->>'value_key' ~ '^[+]' THEN NULL
                                                  ELSE public.ops_country_calling_code(c.nb) END) AS fb) p
    CROSS JOIN LATERAL (SELECT i.value_key = w->>'value_key' AS same, p.fa, p.fb, c.na, c.nb,
      (p.fa IS NOT NULL OR (i.value_key !~ '^[+]' AND c.na IS NOT NULL)) AS ka,
      (p.fb IS NOT NULL OR (w->>'value_key' !~ '^[+]' AND c.nb IS NOT NULL)) AS kb,
      CASE WHEN p.fa IS NULL AND p.fb IS NULL AND c.na IS DISTINCT FROM c.nb
           THEN public.ops_country_words(c.na) || ' or ' || public.ops_country_words(c.nb)
           WHEN p.fa IS NULL THEN public.ops_country_words(c.na) ELSE public.ops_country_words(c.nb) END AS bad) f
   WHERE NOT COALESCE(p.fa = p.fb, false);
  v_near_words := concat_ws(' or ',
    CASE WHEN v_two_countries IS NOT NULL THEN format('the same digits but different numbers in %s', v_two_countries) END,
    CASE WHEN v_same_bad IS NOT NULL THEN format('the same digits, but they do not read as a phone number in %s', v_same_bad) END,
    CASE WHEN v_same_digits THEN 'the same phone number written without a country code, and no country is on record to tell whose number it is' END,
    CASE WHEN v_unsure OR ((v_near_phone OR NOT v_near_handle) AND NOT v_same_digits AND NOT v_different AND v_two_countries IS NULL
                           AND v_same_bad IS NULL AND v_ends_bad IS NULL)
         THEN 'a phone number that ends the same, and no country is on record to tell if it is the same number' END,
    CASE WHEN v_ends_bad IS NOT NULL THEN format('a phone number that ends the same but does not read as a phone number in %s', v_ends_bad) END,
    CASE WHEN v_different THEN 'a phone number that ends the same but is a different full number' END,
    CASE WHEN v_near_handle THEN 'the same handle on another platform' END);
  IF v_reask THEN
    SELECT string_agg(c.name, ', ' ORDER BY c.name) INTO v_new_names FROM public.crm_records c WHERE c.id = ANY (v_new);
  END IF;
  RETURN jsonb_build_object('status', 'pick', 'brand', v_brand, 'how', v_how, 'names', v_names, 'near_words', v_near_words,
    'reask', v_reask, 'card_id', CASE WHEN v_reask THEN v_decided.id END, 'auto_key', CASE WHEN v_reask THEN v_decided.auto_key END,
    'new_names', v_new_names,
    'candidates', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.id)
                              FROM (SELECT DISTINCT (h->'record'->>'id')::uuid AS id, h->'record'->>'name' AS name
                                      FROM jsonb_array_elements(COALESCE(v_hits, '[]'::jsonb)) h
                                    UNION
                                    SELECT c.id, c.name FROM public.crm_records c WHERE c.id = ANY (COALESCE(v_new, ARRAY[]::uuid[]))) x), '[]'::jsonb));
END;
$function$;

-- ---------------------------------------------------------------------------
-- 9. Self-check
-- ---------------------------------------------------------------------------
DO $check$
DECLARE v_n bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'crm_record_pipelines') THEN
    RAISE EXCEPTION 'issue 4847 M3 self-check: a policy exists on crm_record_pipelines';
  END IF;
  IF has_table_privilege('anon', 'public.crm_record_pipelines', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.crm_record_pipelines', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'issue 4847 M3 self-check: a client role holds a privilege on crm_record_pipelines';
  END IF;
  SELECT count(*) INTO v_n FROM public.crm_records r WHERE r.deleted_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.crm_record_pipelines p WHERE p.record_id = r.id AND p.is_home AND p.stage = r.stage);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'issue 4847 M3 self-check: % card(s) have no matching home row', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM public.crm_record_pipelines p WHERE p.review_state IS DISTINCT FROM 'needs_review' OR p.legacy_stage IS DISTINCT FROM p.stage;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'issue 4847 M3 self-check: % back-filled row(s) are not in Needs review with their old stage', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM (SELECT record_id, pipeline FROM public.crm_record_owners GROUP BY 1, 2 HAVING count(*) FILTER (WHERE is_main) <> 1) x;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'issue 4847 M3 self-check: % card pipeline(s) do not have exactly one main owner', v_n;
  END IF;
END
$check$;

COMMIT;
