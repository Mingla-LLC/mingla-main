-- Issue #4847 M2 (P1): stages move out of code (Spec 3/8 M2; S35; S24.2, S24.5;
-- Q25, Q31; Seth 10 Dec: Negotiating stays a real creator stage).
--
--   1. crm_stages (the list per pipeline, Locals derived states included) and
--      crm_stage_versions (every saved change as a restorable snapshot).
--      RLS on, no policies, service_role only.
--   2. Seed. Stage ids never change, so links, the connector, the cadence
--      invariant and the demo rule keep working; labels change per the spec.
--      Hosts: replied and onboarded become LEGACY (shown in Reaching out and
--      Setting up until reviewed; nothing can move INTO them); demo_held,
--      setup, first_sale and selling are new. Creators: every stage stays
--      active (Negotiating included, Seth 10 Dec). Locals: six derived ids.
--   3. crm_records_stage_check is dropped; crm_4847_stage_valid checks the stage
--      exists for the pipeline, refuses a retired one as a new value, and
--      refuses any MOVE into a legacy stage (INVARIANT crm-legacy-stage-no-entry;
--      a whole new row, such as an import or a test fixture, may carry one).
--   4. crm_pipeline_def and crm_stage_def read crm_stages. "pos" is
--      crm_stages.position, so crm_4571_demo_move_ok's comparison follows it.
--   5. The proof guard crm_4847_stage_proof_guard (BEFORE UPDATE OF stage, after
--      crm_4571_demo_stage_guard, which is unchanged): a forward move needs the
--      target stage's proof (crm_stage_proof_ok). Refusal: 22023
--      "proof_required: <stage> needs <proof>. Log it first." Moves down, and
--      into Lost or Stopped, need none. A card in a state (Lost, Stopped) has
--      no position, so any move out of it needs the target's proof.
--      Callers that skip rather than raise use crm_stage_proof_allowed.
--   6. RPCs, person only, each with a reason: crm_stage_add, crm_stage_rename,
--      crm_stage_move, crm_stage_retire, crm_stage_restore.
--
-- INVARIANTS (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_p1_outreach_model.implementor.pg17.test.sql):
-- MINGLA-INVARIANT: I-CRM-STAGE-PROOF-FOR-EVERY-WRITER | issue #4847 | trigger crm_4847_stage_proof_guard on crm_records and crm_record_pipelines
-- MINGLA-INVARIANT: I-CRM-STAGE-IDS-NEVER-CHANGE | issue #4847 | crm_stage_rename touches only label and hint; no RPC updates crm_stages.id
-- MINGLA-INVARIANT: I-CRM-LEGACY-STAGE-NO-ENTRY | issue #4847 | trigger crm_4847_stage_valid
--
-- Probe (read-only):
--   Before: select conname from pg_constraint where conname='crm_records_stage_check';  -- 1 row
--           select pipeline, stage, count(*) from crm_records where deleted_at is null group by 1,2;  -- baseline
--   After:  the same count query returns identical numbers (no card moved);
--           select count(*) from crm_records r where not exists
--             (select 1 from crm_stages s where s.pipeline=r.pipeline and s.id=r.stage);  -- 0
--
-- ROLLBACK (manual): drop the triggers crm_4847_stage_valid and
-- crm_4847_stage_proof_guard; restore crm_pipeline_def from
-- 20290114024847_issue_4847_m1_icps_table.sql and crm_stage_def from
-- 20270820003802_issue_3802_wave1_crm_pipelines.sql; re-add
-- crm_records_stage_check from 20270820003802 (fails while a card is in a new
-- stage); drop the functions added here, crm_stage_versions and crm_stages.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.crm_stages (
  pipeline        text NOT NULL CHECK (pipeline IN ('hosts','creators','locals')),
  id              text NOT NULL CHECK (id ~ '^[a-z][a-z0-9_]{1,39}$'),
  label           text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 60 AND label = btrim(label)),
  hint            text CHECK (hint IS NULL OR char_length(hint) <= 200),
  position        integer NOT NULL,
  kind            text NOT NULL DEFAULT 'stage' CHECK (kind IN ('stage','state','derived')),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','legacy','retired')),
  shown_in        text,
  proof_rule      text NOT NULL DEFAULT 'none' CHECK (proof_rule IN
    ('none','first_touch','linked_demo','demo_held','demo_outcome_yes','brand_on_sale','first_paid_order','reason','agreement_signed')),
  required_fields text[] NOT NULL DEFAULT '{}' CHECK (required_fields <@ ARRAY['icp','grade','region_id','owner']),
  is_auto         boolean NOT NULL DEFAULT false,
  is_terminal     boolean NOT NULL DEFAULT false,
  retired_at      timestamptz,
  retired_by      text,
  PRIMARY KEY (pipeline, id),
  CHECK ((status = 'retired') = (retired_at IS NOT NULL)),
  CHECK ((retired_at IS NULL) = (retired_by IS NULL)),
  CHECK (status <> 'legacy' OR shown_in IS NOT NULL),
  CHECK ((kind = 'derived') = (pipeline = 'locals'))
);
CREATE UNIQUE INDEX crm_stages_position ON public.crm_stages (pipeline, position) WHERE status <> 'retired';

CREATE TABLE public.crm_stage_versions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pipeline    text NOT NULL,
  snapshot    jsonb NOT NULL,
  action      text NOT NULL CHECK (action IN ('seed','add','rename','move','retire','restore')),
  actor_email text NOT NULL,
  reason      text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_stage_versions_by_pipeline ON public.crm_stage_versions (pipeline, id DESC);

ALTER TABLE public.crm_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_stage_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_stages, public.crm_stage_versions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_stages, public.crm_stage_versions TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Seed
-- ---------------------------------------------------------------------------
INSERT INTO public.crm_stages (pipeline, id, label, hint, position, kind, status, shown_in, proof_rule, required_fields, is_auto, is_terminal) VALUES
  ('hosts', 'prospect',   'New lead',     'Not contacted yet',                                   1, 'stage', 'active', NULL,        'none',             '{}', false, false),
  ('hosts', 'contacted',  'Reaching out', 'First message sent',                                  2, 'stage', 'active', NULL,        'first_touch',      '{}', false, false),
  ('hosts', 'replied',    'Replied',      'They answered (shown in Reaching out until reviewed)', 3, 'stage', 'legacy', 'contacted', 'none',             '{}', false, false),
  ('hosts', 'meeting',    'Demo booked',  'A Google Meet booked through the scheduler is linked', 4, 'stage', 'active', NULL,        'linked_demo',      '{}', false, false),
  ('hosts', 'demo_held',  'Demo held',    'The demo took place',                                 5, 'stage', 'active', NULL,        'demo_held',        '{}', false, false),
  ('hosts', 'setup',      'Setting up',   'Said yes; setting up their account',                  6, 'stage', 'active', NULL,        'demo_outcome_yes', '{icp,grade,region_id,owner}', false, false),
  ('hosts', 'onboarded',  'Onboarded',    'Has a Mingla account (shown in Setting up until reviewed)', 7, 'stage', 'legacy', 'setup', 'none',           '{}', false, false),
  ('hosts', 'live',       'Live',         'Has a public listing',                                8, 'stage', 'active', NULL,        'brand_on_sale',    '{}', true,  false),
  ('hosts', 'first_sale', 'First sale',   'Their first paid order',                              9, 'stage', 'active', NULL,        'first_paid_order', '{}', false, false),
  ('hosts', 'selling',    'Selling',      'Selling regularly',                                  10, 'stage', 'active', NULL,        'first_paid_order', '{}', false, false),
  ('hosts', 'lost',       'Lost',         'Not now, with a reason',                             11, 'state', 'active', NULL,        'reason',           '{}', false, true),
  ('creators', 'identified',  'Found',     'Not contacted yet',    1, 'stage', 'active', NULL, 'none',             '{}', false, false),
  ('creators', 'contacted',   'Contacted', 'First message sent',   2, 'stage', 'active', NULL, 'first_touch',      '{}', false, false),
  ('creators', 'replied',     'Replied',   'They answered',        3, 'stage', 'active', NULL, 'none',             '{}', false, false),
  ('creators', 'negotiating', 'In talks',  'Talking terms',        4, 'stage', 'active', NULL, 'none',             '{}', false, false),
  ('creators', 'booked',      'Booked',    'Agreement signed',     5, 'stage', 'active', NULL, 'agreement_signed', '{}', false, false),
  ('creators', 'posted',      'Posted',    'First post is up',     6, 'stage', 'active', NULL, 'none',             '{}', false, false),
  ('creators', 'passed',      'Stopped',   'Not now, with a reason', 7, 'state', 'active', NULL, 'reason',         '{}', false, true),
  ('locals', 'applied',         'Applied',         'Sent an application',          1, 'derived', 'active', NULL, 'none', '{}', false, false),
  ('locals', 'shortlisted',     'Shortlisted',     'On the shortlist',             2, 'derived', 'active', NULL, 'none', '{}', false, false),
  ('locals', 'invitation_sent', 'Invitation sent', 'Invited to take a seat',       3, 'derived', 'active', NULL, 'none', '{}', false, false),
  ('locals', 'seat_active',     'Seat active',     'Holding a seat this month',    4, 'derived', 'active', NULL, 'none', '{}', false, false),
  ('locals', 'review_due',      'Review due',      'Their monthly review is due',  5, 'derived', 'active', NULL, 'none', '{}', false, false),
  ('locals', 'payout_due',      'Payout due',      'Their payout is due',          6, 'derived', 'active', NULL, 'none', '{}', false, false);

-- ---------------------------------------------------------------------------
-- 3. Definition readers
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_stage_json(s public.crm_stages) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object('id', s.id, 'label', s.label, 'hint', s.hint)
    || CASE WHEN s.is_auto THEN jsonb_build_object('auto', true) ELSE '{}'::jsonb END
    || CASE WHEN s.is_terminal THEN jsonb_build_object('terminal', true) ELSE '{}'::jsonb END
    || CASE WHEN s.status = 'legacy' THEN jsonb_build_object('legacy', true, 'shown_in', s.shown_in) ELSE '{}'::jsonb END
    || CASE WHEN s.status = 'retired' THEN jsonb_build_object('retired', true) ELSE '{}'::jsonb END
    || CASE WHEN s.kind <> 'stage' THEN jsonb_build_object('kind', s.kind) ELSE '{}'::jsonb END
    || CASE WHEN s.proof_rule NOT IN ('none', 'reason') THEN jsonb_build_object('proof', s.proof_rule) ELSE '{}'::jsonb END
    || CASE WHEN cardinality(s.required_fields) > 0 THEN jsonb_build_object('required', to_jsonb(s.required_fields)) ELSE '{}'::jsonb END
$$;
REVOKE ALL ON FUNCTION public.crm_4847_stage_json(public.crm_stages) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_stage_json(public.crm_stages) TO service_role;

CREATE FUNCTION public.crm_4847_stages_json(p_pipeline text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(public.crm_4847_stage_json(s) ORDER BY s.position), '[]'::jsonb)
  FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.status <> 'retired'
$$;
REVOKE ALL ON FUNCTION public.crm_4847_stages_json(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_stages_json(text) TO service_role;

-- Copied from 20290114024847_issue_4847_m1_icps_table.sql; #4847 M2: the stages
-- come from crm_stages (retired ones left out; legacy ones flagged).
CREATE OR REPLACE FUNCTION public.crm_pipeline_def(p_pipeline text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE p_pipeline
    WHEN 'hosts' THEN jsonb_build_object(
      'id', 'hosts', 'label', 'Hosts', 'singular', 'host',
      'stages', public.crm_4847_stages_json('hosts'),
      'icps', public.crm_4847_icps_json('hosts'),
      'reached_stages', jsonb_build_array('onboarded', 'live'))
    WHEN 'creators' THEN jsonb_build_object(
      'id', 'creators', 'label', 'Creators', 'singular', 'creator',
      'stages', public.crm_4847_stages_json('creators'),
      'icps', public.crm_4847_icps_json('creators'),
      'reached_stages', jsonb_build_array('booked', 'posted'))
    WHEN 'locals' THEN jsonb_build_object(
      'id', 'locals', 'label', 'Mingla Locals', 'singular', 'local',
      'stages', public.crm_4847_stages_json('locals'), 'icps', '[]'::jsonb, 'reached_stages', '[]'::jsonb)
    ELSE NULL
  END
$$;
REVOKE EXECUTE ON FUNCTION public.crm_pipeline_def(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_pipeline_def(text) TO service_role;

-- Copied from 20270820003802_issue_3802_wave1_crm_pipelines.sql; #4847 M2: reads
-- crm_stages (a retired or legacy stage is still described, so a card that
-- holds one shows its label); "pos" is crm_stages.position.
CREATE OR REPLACE FUNCTION public.crm_stage_def(p_pipeline text, p_stage text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT public.crm_4847_stage_json(s) || jsonb_build_object('pos', s.position)
  FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = p_stage
$$;
REVOKE EXECUTE ON FUNCTION public.crm_stage_def(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_stage_def(text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Validity (replaces crm_records_stage_check)
-- ---------------------------------------------------------------------------
-- Shared by crm_records and crm_record_pipelines: raises when p_to may not be
-- written over p_from (p_from NULL = a new row).
CREATE FUNCTION public.crm_4847_stage_check(p_pipeline text, p_from text, p_to text, p_new_row boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE s public.crm_stages; v_list text; v_shown text;
BEGIN
  SELECT * INTO s FROM public.crm_stages x WHERE x.pipeline = p_pipeline AND x.id = p_to;
  IF NOT FOUND OR s.kind = 'derived' THEN
    SELECT string_agg(x.id, ', ' ORDER BY x.position) INTO v_list FROM public.crm_stages x
     WHERE x.pipeline = p_pipeline AND x.status = 'active';
    RAISE EXCEPTION '%', format('invalid_stage: %s is not a stage of %s. Use one of: %s.', COALESCE(p_to, 'nothing'), p_pipeline, COALESCE(v_list, 'none'))
      USING ERRCODE = '23514';
  END IF;
  IF p_from IS NOT DISTINCT FROM p_to THEN RETURN; END IF;
  IF s.status = 'retired' THEN
    RAISE EXCEPTION '%', format('stage_retired: %s is no longer a stage. Pick another.', s.label) USING ERRCODE = '22023';
  END IF;
  -- #4847 gate for INVARIANT crm-legacy-stage-no-entry: no card MOVES into a
  -- legacy stage. A row written whole (an import or a restore of an old card)
  -- may carry one.
  IF s.status = 'legacy' AND NOT p_new_row THEN
    SELECT x.label INTO v_shown FROM public.crm_stages x WHERE x.pipeline = p_pipeline AND x.id = s.shown_in;
    RAISE EXCEPTION '%', format('legacy_stage: %s is kept only for cards that were already there. Move the card to %s or another stage.', s.label, COALESCE(v_shown, 'another stage'))
      USING ERRCODE = '22023';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_stage_check(text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_stage_check(text, text, text, boolean) TO service_role;

CREATE FUNCTION public.crm_4847_stage_valid() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  PERFORM public.crm_4847_stage_check(NEW.pipeline,
    CASE WHEN TG_OP = 'UPDATE' AND NEW.pipeline = OLD.pipeline THEN OLD.stage END, NEW.stage, TG_OP = 'INSERT');
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_stage_valid() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.crm_records DROP CONSTRAINT crm_records_stage_check;
CREATE TRIGGER crm_4847_stage_valid BEFORE INSERT OR UPDATE OF stage, pipeline ON public.crm_records
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_stage_valid();

-- ---------------------------------------------------------------------------
-- 5. Proof on stage moves (S24.2, S24.5, Q25)
-- ---------------------------------------------------------------------------
-- The words a refusal uses for each proof.
CREATE FUNCTION public.crm_4847_proof_words(p_rule text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_rule
    WHEN 'first_touch'      THEN 'a first touch'
    WHEN 'linked_demo'      THEN 'a demo booked through the scheduler and linked to the card'
    WHEN 'demo_held'        THEN 'a linked demo that has taken place'
    WHEN 'demo_outcome_yes' THEN 'a demo with the outcome Yes'
    WHEN 'brand_on_sale'    THEN 'a linked Mingla brand with something on sale'
    WHEN 'first_paid_order' THEN 'a paid order on the linked brand'
    WHEN 'agreement_signed' THEN 'a signed agreement'
    WHEN 'required'         THEN 'its ICP, grade, city and an owner'
    ELSE 'proof' END
$$;
REVOKE ALL ON FUNCTION public.crm_4847_proof_words(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_proof_words(text) TO service_role;

-- NULL when the move needs no more proof, else the missing proof's rule.
-- plpgsql so the M3 columns it reads (crm_record_demos.outcome,
-- crm_record_pipelines.grade) resolve when it runs.
CREATE FUNCTION public.crm_stage_proof_missing(p_record uuid, p_pipeline text, p_from text, p_to text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  t public.crm_stages; f public.crm_stages; r public.crm_records; v_from_pos integer; v_ok boolean; v_f text;
BEGIN
  IF p_from IS NOT DISTINCT FROM p_to THEN RETURN NULL; END IF;
  SELECT * INTO t FROM public.crm_stages x WHERE x.pipeline = p_pipeline AND x.id = p_to;
  IF NOT FOUND OR t.kind <> 'stage' THEN RETURN NULL; END IF;   -- states (Lost, Stopped) need only their reason
  SELECT * INTO f FROM public.crm_stages x WHERE x.pipeline = p_pipeline AND x.id = p_from;
  v_from_pos := CASE WHEN NOT FOUND OR f.kind <> 'stage' THEN 0 ELSE f.position END;
  IF t.position <= v_from_pos THEN RETURN NULL; END IF;          -- a move down needs no proof
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record;

  v_ok := CASE t.proof_rule
    WHEN 'none' THEN true
    WHEN 'reason' THEN true
    WHEN 'first_touch' THEN
      EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = p_record AND a.kind = 'touch' AND a.direction = 'outbound')
      OR EXISTS (SELECT 1 FROM public.crm_email_log e WHERE e.record_id = p_record AND e.direction = 'outbound')
    WHEN 'linked_demo' THEN
      public.crm_4571_demo_move_ok(p_record, p_pipeline, p_from, p_to,
        CASE WHEN r.pipeline = p_pipeline THEN r.demo_rule_exempt_at END)
    WHEN 'demo_held' THEN
      EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
               WHERE d.record_id = p_record AND k.status NOT IN ('cancelled', 'declined') AND k.call_at <= now())
    WHEN 'demo_outcome_yes' THEN
      EXISTS (SELECT 1 FROM public.crm_record_demos d WHERE d.record_id = p_record AND d.outcome = 'yes')
    WHEN 'brand_on_sale' THEN
      r.brand_id IS NOT NULL AND public.crm_brand_is_live(r.brand_id)
    WHEN 'first_paid_order' THEN
      r.brand_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
         WHERE e.brand_id = r.brand_id AND o.payment_status IN ('paid', 'partially_refunded'))
    WHEN 'agreement_signed' THEN r.agreement = 'signed'
    ELSE false END;
  IF NOT COALESCE(v_ok, false) THEN RETURN t.proof_rule; END IF;

  -- S24.7: the fields a stage needs before a card can enter it.
  FOREACH v_f IN ARRAY t.required_fields LOOP
    v_ok := CASE v_f
      WHEN 'icp' THEN EXISTS (SELECT 1 FROM public.crm_record_icps x WHERE x.record_id = p_record AND x.pipeline = p_pipeline AND x.is_main)
      WHEN 'region_id' THEN r.region_id IS NOT NULL
      WHEN 'owner' THEN EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = p_record AND COALESCE(o.pipeline, r.pipeline) = p_pipeline)
      WHEN 'grade' THEN EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = p_pipeline AND x.grade IS NOT NULL)
      ELSE true END;
    IF NOT v_ok THEN RETURN 'required'; END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stage_proof_missing(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_stage_proof_missing(uuid, text, text, text) TO service_role;

-- For callers that skip a refused move instead of raising (like crm_demo_stage_allowed).
CREATE FUNCTION public.crm_stage_proof_allowed(p_record uuid, p_to text, p_pipeline text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN COALESCE((
    SELECT public.crm_stage_proof_missing(c.id, COALESCE(p_pipeline, c.pipeline),
             CASE WHEN p_pipeline IS NULL OR p_pipeline = c.pipeline THEN c.stage
                  ELSE (SELECT x.stage FROM public.crm_record_pipelines x WHERE x.record_id = c.id AND x.pipeline = p_pipeline) END,
             p_to) IS NULL
      FROM public.crm_records c WHERE c.id = p_record), true);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stage_proof_allowed(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_stage_proof_allowed(uuid, text, text) TO service_role;

CREATE FUNCTION public.crm_4847_proof_refusal(p_pipeline text, p_to text, p_rule text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION '%', format('proof_required: %s needs %s. Log it first.',
      COALESCE((SELECT s.label FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = p_to), p_to),
      public.crm_4847_proof_words(p_rule))
    USING ERRCODE = '22023', DETAIL = p_rule;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_proof_refusal(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_proof_refusal(text, text, text) TO service_role;

-- #4847 gate for INVARIANT crm-stage-proof-for-every-writer (home pipeline).
-- Named after crm_4571_demo_stage_guard so it runs second.
CREATE FUNCTION public.crm_4847_stage_proof_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE v_missing text;
BEGIN
  IF NEW.stage IS NOT DISTINCT FROM OLD.stage OR NEW.pipeline IS DISTINCT FROM OLD.pipeline THEN
    RETURN NEW;
  END IF;
  v_missing := public.crm_stage_proof_missing(NEW.id, NEW.pipeline, OLD.stage, NEW.stage);
  IF v_missing IS NOT NULL THEN
    PERFORM public.crm_4847_proof_refusal(NEW.pipeline, NEW.stage, v_missing);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_stage_proof_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_stage_proof_guard BEFORE UPDATE OF stage ON public.crm_records
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_stage_proof_guard();

-- ---------------------------------------------------------------------------
-- 6. RPCs: edit the list (person only, with a reason, versioned)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_stage_snapshot(p_pipeline text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.position, s.id), '[]'::jsonb) FROM public.crm_stages s WHERE s.pipeline = p_pipeline
$$;
REVOKE ALL ON FUNCTION public.crm_4847_stage_snapshot(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_stage_snapshot(text) TO service_role;

CREATE FUNCTION public.crm_4847_stage_version(p_pipeline text, p_action text, p_actor text, p_reason text) RETURNS bigint
LANGUAGE sql SET search_path = ''
AS $$
  INSERT INTO public.crm_stage_versions (pipeline, snapshot, action, actor_email, reason)
  VALUES (p_pipeline, public.crm_4847_stage_snapshot(p_pipeline), p_action, p_actor, p_reason)
  RETURNING id
$$;
REVOKE ALL ON FUNCTION public.crm_4847_stage_version(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_stage_version(text, text, text, text) TO service_role;

INSERT INTO public.crm_stage_versions (pipeline, snapshot, action, actor_email, reason)
SELECT p, public.crm_4847_stage_snapshot(p), 'seed', 'system', '#4847: stages moved out of code'
FROM unnest(ARRAY['hosts','creators','locals']) AS p;

CREATE FUNCTION public.crm_4847_stage_pipeline(p_pipeline text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_pipeline IS NULL OR p_pipeline NOT IN ('hosts','creators','locals') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts, creators or locals.' USING ERRCODE = '22023';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_stage_pipeline(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_stage_pipeline(text) TO service_role;

CREATE FUNCTION public.crm_stage_add(p_pipeline text, p_label text, p_after text, p_hint text DEFAULT NULL,
                                     p_proof_rule text DEFAULT 'none', p_id text DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_label text; v_id text; v_pos integer; v_ver bigint;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_stage_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  IF p_pipeline = 'locals' THEN
    RAISE EXCEPTION 'derived_stages: Mingla Locals stages follow the Locals queue. Rename or reorder them; they cannot be added.' USING ERRCODE = '22023';
  END IF;
  v_label := btrim(regexp_replace(COALESCE(p_label, ''), '\s+', ' ', 'g'));
  IF char_length(v_label) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'invalid_label: Give the stage a name of 1 to 60 characters.' USING ERRCODE = '22023';
  END IF;
  v_id := COALESCE(NULLIF(btrim(p_id), ''), left(btrim(regexp_replace(lower(v_label), '[^a-z0-9]+', '_', 'g'), '_'), 40));
  IF v_id !~ '^[a-z][a-z0-9_]{1,39}$' THEN
    RAISE EXCEPTION 'invalid_id: The short id is 2 to 40 lower-case letters, digits or _, starting with a letter. It never changes.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = v_id) THEN
    RAISE EXCEPTION '%', format('stage_exists: %s already exists for %s (ids are never reused).', v_id, p_pipeline) USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_proof_rule, 'none') NOT IN ('none','first_touch','linked_demo','demo_held','demo_outcome_yes','brand_on_sale','first_paid_order','agreement_signed') THEN
    RAISE EXCEPTION 'invalid_proof: Pick one of the proof rules shown.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_stages:' || p_pipeline, 0));
  SELECT s.position + 1 INTO v_pos FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = p_after AND s.status = 'active' AND s.kind = 'stage';
  IF v_pos IS NULL THEN
    RAISE EXCEPTION '%', format('invalid_stage: %s is not an active stage of %s to put the new one after.', COALESCE(p_after, 'nothing'), p_pipeline) USING ERRCODE = '22023';
  END IF;
  -- Make room (retired rows keep their old position, outside the unique index).
  UPDATE public.crm_stages s SET position = -s.position WHERE s.pipeline = p_pipeline AND s.status <> 'retired' AND s.position >= v_pos;
  UPDATE public.crm_stages s SET position = -s.position + 1 WHERE s.pipeline = p_pipeline AND s.status <> 'retired' AND s.position < 0;
  INSERT INTO public.crm_stages (pipeline, id, label, hint, position, proof_rule)
  VALUES (p_pipeline, v_id, v_label, NULLIF(btrim(COALESCE(p_hint, '')), ''), v_pos, COALESCE(p_proof_rule, 'none'));
  v_ver := public.crm_4847_stage_version(p_pipeline, 'add', v.actor_email, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.stage_add', 'crm_stage', p_pipeline || ':' || v_id,
    jsonb_build_object('label', v_label, 'after', p_after, 'version_id', v_ver), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'id', v_id, 'version_id', v_ver, 'stages', public.crm_4847_stages_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stage_add(text, text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_stage_add(text, text, text, text, text, text, text) TO authenticated, service_role;

-- #4847 gate for INVARIANT crm-stage-ids-never-change: only label and hint change.
CREATE FUNCTION public.crm_stage_rename(p_pipeline text, p_id text, p_label text, p_hint text DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_label text; v_old public.crm_stages; v_ver bigint;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_stage_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  v_label := btrim(regexp_replace(COALESCE(p_label, ''), '\s+', ' ', 'g'));
  IF char_length(v_label) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'invalid_label: Give the stage a name of 1 to 60 characters.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_old FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = p_id FOR UPDATE;
  IF NOT FOUND OR v_old.status = 'retired' THEN
    RAISE EXCEPTION '%', format('invalid_stage: %s is not a stage of %s.', COALESCE(p_id, 'nothing'), p_pipeline) USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_stages SET label = v_label, hint = COALESCE(NULLIF(btrim(COALESCE(p_hint, '')), ''), hint)
   WHERE pipeline = p_pipeline AND id = p_id;
  v_ver := public.crm_4847_stage_version(p_pipeline, 'rename', v.actor_email, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.stage_rename', 'crm_stage', p_pipeline || ':' || p_id,
    jsonb_build_object('before', v_old.label, 'after', v_label, 'version_id', v_ver), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'id', p_id, 'label', v_label, 'version_id', v_ver,
                            'stages', public.crm_4847_stages_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stage_rename(text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_stage_rename(text, text, text, text, text) TO authenticated, service_role;

-- Reorder: the whole list of stages that are not retired, in the new order.
CREATE FUNCTION public.crm_stage_move(p_pipeline text, p_ids text[], p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_have text[]; v_ver bigint; v_bad text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_stage_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_stages:' || p_pipeline, 0));
  SELECT array_agg(s.id ORDER BY s.id) INTO v_have FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.status <> 'retired';
  IF p_ids IS NULL OR (SELECT array_agg(x ORDER BY x) FROM unnest(p_ids) x) IS DISTINCT FROM v_have
     OR cardinality(p_ids) <> (SELECT count(DISTINCT x) FROM unnest(p_ids) x) THEN
    RAISE EXCEPTION 'invalid_order: Send every stage exactly once, in the new order.' USING ERRCODE = '22023';
  END IF;
  -- Lost and Stopped stay last (a state is not on the path).
  SELECT o.id INTO v_bad FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
    JOIN public.crm_stages s ON s.pipeline = p_pipeline AND s.id = o.id
   WHERE s.kind = 'state' AND o.ord <> cardinality(p_ids) LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '%', format('state_stays_last: %s stays at the end.', v_bad) USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_stages s SET position = -o.ord::integer FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
   WHERE s.pipeline = p_pipeline AND s.id = o.id;
  UPDATE public.crm_stages s SET position = -s.position WHERE s.pipeline = p_pipeline AND s.position < 0;
  v_ver := public.crm_4847_stage_version(p_pipeline, 'move', v.actor_email, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.stage_move_list', 'crm_pipeline', p_pipeline,
    jsonb_build_object('order', to_jsonb(p_ids), 'version_id', v_ver), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'version_id', v_ver, 'stages', public.crm_4847_stages_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stage_move(text, text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_stage_move(text, text[], text) TO authenticated, service_role;

CREATE FUNCTION public.crm_stage_retire(p_pipeline text, p_id text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_old public.crm_stages; v_n bigint; v_ver bigint;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_stage_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO v_old FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = p_id FOR UPDATE;
  IF NOT FOUND OR v_old.status = 'retired' THEN
    RAISE EXCEPTION '%', format('invalid_stage: %s is not a stage of %s.', COALESCE(p_id, 'nothing'), p_pipeline) USING ERRCODE = '22023';
  END IF;
  IF v_old.kind <> 'stage' OR v_old.is_auto OR v_old.position = 1 THEN
    RAISE EXCEPTION '%', format('stage_required: %s cannot be retired.', v_old.label) USING ERRCODE = '22023';
  END IF;
  -- S35.6: never while cards sit in it. (Automations that start on it are
  -- checked here too once M6 of #4847 lands.)
  SELECT count(*) INTO v_n FROM public.crm_records c WHERE c.pipeline = p_pipeline AND c.stage = p_id AND c.deleted_at IS NULL;
  IF v_n = 0 AND to_regclass('public.crm_record_pipelines') IS NOT NULL THEN
    SELECT count(*) INTO v_n FROM public.crm_record_pipelines x WHERE x.pipeline = p_pipeline AND x.stage = p_id;
  END IF;
  IF v_n > 0 THEN
    RAISE EXCEPTION '%', format('stage_in_use: %s cards are in %s. Move them first.', v_n, v_old.label) USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_stages SET status = 'retired', retired_at = now(), retired_by = v.actor_email, position = -1000 - position
   WHERE pipeline = p_pipeline AND id = p_id;
  v_ver := public.crm_4847_stage_version(p_pipeline, 'retire', v.actor_email, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.stage_retire', 'crm_stage', p_pipeline || ':' || p_id,
    jsonb_build_object('label', v_old.label, 'version_id', v_ver), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'id', p_id, 'retired', true, 'version_id', v_ver,
                            'stages', public.crm_4847_stages_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stage_retire(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_stage_retire(text, text, text) TO authenticated, service_role;

-- S35.9: put a saved version back. Labels, hints, order and retirement are
-- restored; ids never change, and a stage that holds cards is never retired.
CREATE FUNCTION public.crm_stage_restore(p_version_id bigint, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_snap public.crm_stage_versions; e jsonb; v_ver bigint; v_n bigint;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO v_snap FROM public.crm_stage_versions x WHERE x.id = p_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That version is not here.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_stages:' || v_snap.pipeline, 0));
  FOR e IN SELECT x FROM jsonb_array_elements(v_snap.snapshot) x LOOP
    IF e->>'status' = 'retired' THEN
      SELECT count(*) INTO v_n FROM public.crm_records c WHERE c.pipeline = v_snap.pipeline AND c.stage = e->>'id' AND c.deleted_at IS NULL;
      IF v_n > 0 THEN
        RAISE EXCEPTION '%', format('stage_in_use: %s cards are in %s, so that version cannot be restored. Move them first.', v_n, e->>'label')
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;
  -- Stages added after the version keep existing but go to the end.
  UPDATE public.crm_stages s SET position = -1 - s.position WHERE s.pipeline = v_snap.pipeline AND s.position >= 0;
  UPDATE public.crm_stages s
     SET label = e->>'label', hint = e->>'hint', status = e->>'status', retired_at = (e->>'retired_at')::timestamptz,
         retired_by = e->>'retired_by', position = (e->>'position')::integer
    FROM jsonb_array_elements(v_snap.snapshot) e
   WHERE s.pipeline = v_snap.pipeline AND s.id = e->>'id';
  UPDATE public.crm_stages s SET position = 1000 + (-1 - s.position) WHERE s.pipeline = v_snap.pipeline AND s.position < 0 AND s.status <> 'retired';
  v_ver := public.crm_4847_stage_version(v_snap.pipeline, 'restore', v.actor_email, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.stage_restore', 'crm_pipeline', v_snap.pipeline,
    jsonb_build_object('restored_version_id', p_version_id, 'version_id', v_ver), v_reason);
  RETURN jsonb_build_object('pipeline', v_snap.pipeline, 'version_id', v_ver, 'stages', public.crm_4847_stages_json(v_snap.pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stage_restore(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_stage_restore(bigint, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Self-check
-- ---------------------------------------------------------------------------
DO $check$
DECLARE v_t text; v_n bigint;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['public.crm_stages','public.crm_stage_versions'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p WHERE p.schemaname || '.' || p.tablename = v_t) THEN
      RAISE EXCEPTION 'issue 4847 M2 self-check: a policy exists on %', v_t;
    END IF;
    IF has_table_privilege('anon', v_t, 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', v_t, 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'issue 4847 M2 self-check: a client role holds a privilege on %', v_t;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM public.crm_records r
   WHERE NOT EXISTS (SELECT 1 FROM public.crm_stages s WHERE s.pipeline = r.pipeline AND s.id = r.stage);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'issue 4847 M2 self-check: % card(s) hold a stage that is not in crm_stages', v_n;
  END IF;
  IF public.crm_pipeline_def('hosts')->'stages'->0->>'id' <> 'prospect' OR public.crm_pipeline_def('creators')->'stages'->0->>'id' <> 'identified' THEN
    RAISE EXCEPTION 'issue 4847 M2 self-check: the first stage moved';
  END IF;
END
$check$;

COMMIT;
