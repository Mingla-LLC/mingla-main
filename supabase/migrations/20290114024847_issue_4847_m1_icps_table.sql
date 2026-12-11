-- Issue #4847 M1 (P1): ICPs move out of code into a table anyone in Hosts and
-- Creators can edit, with a reason and a version history (Spec 3/8 M1; S26,
-- S27, S34; Q29, Q30).
--
--   1. Shared helpers for every #4847 edit RPC: crm_4847_reason (1 to 300
--      characters after trim, else reason_required), crm_4847_audit (writes
--      admin_audit_log.reason) and crm_4847_person (refuses an agent where a
--      person is required).
--   2. crm_icps (the list), crm_icp_events (its history) and crm_record_icps
--      (several ICPs per card, one main per pipeline). RLS on, no policies,
--      service_role only.
--   3. Seeded from today's crm_pipeline_def lists (same ids, labels, order);
--      crm_record_icps back-filled from crm_records.icp as the main ICP.
--   4. crm_records_icp_check and crm_targets_icp_check are dropped. The trigger
--      crm_4847_icp_valid checks the ICP exists for the pipeline and refuses a
--      retired one as a NEW value (a card that already holds it keeps it).
--   5. crm_records.icp stays the writer of the HOME pipeline's main ICP (every
--      existing writer keeps working); the trigger crm_4847_icp_mirror copies
--      it into crm_record_icps.
--      [TRANSITIONAL] crm_records.icp is a mirror kept for the existing readers
--      (connector, filters, targets). Exit: the P4 Admin UI and the connector
--      read crm_record_icps, then the column is dropped.
--   6. crm_pipeline_def builds "icps" from crm_icps (active, by position), so
--      it and crm_stage_def become STABLE (no index or constraint uses them:
--      probe below).
--   7. RPCs: crm_icp_add, crm_icp_rename, crm_icp_retire, crm_icp_reorder,
--      crm_record_icp_set, crm_icp_create_and_set, crm_icp_similar and the
--      reader crm_icp_users.
--
-- INVARIANT (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_p1_outreach_model.implementor.pg17.test.sql):
--   MINGLA-INVARIANT: crm-one-main-icp-per-pipeline | #4847 | the unique index crm_record_icps_one_main
--   MINGLA-INVARIANT: crm-reason-on-every-edit | #4847 | each #4847 edit RPC raises reason_required without a reason
--
-- Probe (read-only):
--   Before: select pg_get_constraintdef(oid) from pg_constraint where conname='crm_records_icp_check';  -- 1 row
--           select count(*) from pg_index i where pg_get_indexdef(i.indexrelid) ilike '%crm_pipeline_def%';  -- 0
--   After:  select pipeline, count(*) from crm_icps group by 1;  -- hosts 7, creators 2
--           select count(*) from crm_records r where r.icp is not null
--             and not exists (select 1 from crm_record_icps x where x.record_id=r.id and x.pipeline=r.pipeline and x.is_main and x.icp=r.icp);  -- 0
--
-- ROLLBACK (manual, before any ICP is added): drop the triggers
-- crm_4847_icp_valid, crm_4847_icp_mirror and crm_4847_target_icp_valid; drop
-- the functions added here; restore crm_pipeline_def and crm_stage_def from
-- 20281130044571_issue_4571_w4_demo_bookings_stage_rule.sql and
-- 20270820003802_issue_3802_wave1_crm_pipelines.sql; re-add
-- crm_records_icp_check and crm_targets_icp_check from
-- 20270831003802_issue_3802_wave4_agent_write_setup.sql; drop crm_record_icps,
-- crm_icp_events and crm_icps.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Shared helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_reason(p_reason text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE v text := btrim(regexp_replace(COALESCE(p_reason, ''), '\s+', ' ', 'g'));
BEGIN
  IF char_length(v) < 1 OR char_length(v) > 300 THEN
    RAISE EXCEPTION 'reason_required: Say why in a few words (1 to 300 characters). The reason is kept in the history.'
      USING ERRCODE = '22023';
  END IF;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_reason(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_reason(text) TO service_role;

CREATE FUNCTION public.crm_4847_audit(p_actor text, p_action text, p_target_type text, p_target_id text, p_metadata jsonb, p_reason text)
RETURNS void
LANGUAGE sql SET search_path = ''
AS $$
  INSERT INTO public.admin_audit_log (admin_email, action, target_type, target_id, metadata, reason, actor_uid, created_at)
  VALUES (p_actor, p_action, p_target_type, p_target_id, COALESCE(p_metadata, '{}'::jsonb), p_reason,
          CASE WHEN p_actor = 'system' THEN NULL ELSE auth.uid() END, clock_timestamp())
$$;
REVOKE ALL ON FUNCTION public.crm_4847_audit(text, text, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_audit(text, text, text, text, jsonb, text) TO service_role;

-- The caller, refused when an agent acts where a person is required.
CREATE FUNCTION public.crm_4847_person() RETURNS TABLE(actor_email text, via text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v.via IS NOT NULL THEN
    RAISE EXCEPTION 'needs_a_person: Only a person can change this list. Ask your person to do it in Admin.'
      USING ERRCODE = '42501';
  END IF;
  actor_email := v.actor_email;
  via := NULL;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_person() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_person() TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.crm_icps (
  pipeline      text NOT NULL CHECK (pipeline IN ('hosts','creators')),
  id            text NOT NULL CHECK (id ~ '^[a-z][a-z0-9_]{1,39}$'),
  label         text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 60 AND label = btrim(label)),
  position      integer NOT NULL,
  retired_at    timestamptz,
  retired_by    text,
  retire_reason text,
  needs_rubric  boolean NOT NULL DEFAULT false,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pipeline, id),
  CHECK ((retired_at IS NULL) = (retired_by IS NULL))
);
CREATE UNIQUE INDEX crm_icps_live_label ON public.crm_icps (pipeline, lower(label)) WHERE retired_at IS NULL;

CREATE TABLE public.crm_icp_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pipeline    text NOT NULL,
  icp_id      text NOT NULL,
  action      text NOT NULL CHECK (action IN ('add','rename','retire','unretire','reorder','move_cards')),
  before      jsonb,
  after       jsonb,
  actor_email text NOT NULL,
  via         text,
  reason      text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_icp_events_by_icp ON public.crm_icp_events (pipeline, icp_id, at DESC);

CREATE TABLE public.crm_record_icps (
  record_id uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  pipeline  text NOT NULL CHECK (pipeline IN ('hosts','creators')),
  icp       text NOT NULL,
  is_main   boolean NOT NULL DEFAULT false,
  added_by  text NOT NULL,
  added_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, pipeline, icp),
  FOREIGN KEY (pipeline, icp) REFERENCES public.crm_icps(pipeline, id)
);
-- #4847 gate for INVARIANT crm-one-main-icp-per-pipeline.
CREATE UNIQUE INDEX crm_record_icps_one_main ON public.crm_record_icps (record_id, pipeline) WHERE is_main;
CREATE INDEX crm_record_icps_by_icp ON public.crm_record_icps (pipeline, icp);

ALTER TABLE public.crm_icps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_icp_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_record_icps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_icps, public.crm_icp_events, public.crm_record_icps FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_icps, public.crm_icp_events, public.crm_record_icps TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Seed and back-fill (from the definition as it stands before this file)
-- ---------------------------------------------------------------------------
INSERT INTO public.crm_icps (pipeline, id, label, position, created_by)
SELECT p.pipe, i->>'id', i->>'label', o::integer, 'system'
FROM unnest(ARRAY['hosts','creators']) AS p(pipe),
     jsonb_array_elements(public.crm_pipeline_def(p.pipe)->'icps') WITH ORDINALITY AS t(i, o);

INSERT INTO public.crm_record_icps (record_id, pipeline, icp, is_main, added_by, added_at)
SELECT r.id, r.pipeline, r.icp, true, 'system', now()
FROM public.crm_records r
WHERE r.icp IS NOT NULL;

ALTER TABLE public.crm_records DROP CONSTRAINT crm_records_icp_check;
ALTER TABLE public.crm_targets DROP CONSTRAINT crm_targets_icp_check;

-- ---------------------------------------------------------------------------
-- 4. Validity and the mirror
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_icp_valid() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE v_retired timestamptz; v_list text;
BEGIN
  IF NEW.icp IS NULL THEN RETURN NEW; END IF;
  SELECT i.retired_at INTO v_retired FROM public.crm_icps i WHERE i.pipeline = NEW.pipeline AND i.id = NEW.icp;
  IF NOT FOUND THEN
    SELECT string_agg(i.id, ', ' ORDER BY i.position) INTO v_list FROM public.crm_icps i
     WHERE i.pipeline = NEW.pipeline AND i.retired_at IS NULL;
    RAISE EXCEPTION '%', format('invalid_icp: %s is not an ICP for %s. Use one of: %s.', NEW.icp, NEW.pipeline, COALESCE(v_list, 'none'))
      USING ERRCODE = '22023';
  END IF;
  IF v_retired IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.icp IS DISTINCT FROM OLD.icp OR NEW.pipeline IS DISTINCT FROM OLD.pipeline) THEN
    RAISE EXCEPTION '%', format('icp_retired: %s was retired. Pick an ICP that is in use.', NEW.icp) USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_icp_valid() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_icp_valid BEFORE INSERT OR UPDATE OF icp, pipeline ON public.crm_records
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_icp_valid();

CREATE FUNCTION public.crm_4847_target_icp_valid() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = NEW.pipeline AND i.id = NEW.icp
                    AND (i.retired_at IS NULL OR (TG_OP = 'UPDATE' AND NEW.icp = OLD.icp))) THEN
    RAISE EXCEPTION '%', format('invalid_icp: %s is not an ICP in use for %s.', NEW.icp, NEW.pipeline) USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_target_icp_valid() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_target_icp_valid BEFORE INSERT OR UPDATE OF icp, pipeline ON public.crm_targets
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_target_icp_valid();

CREATE FUNCTION public.crm_4847_icp_mirror() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.icp IS NOT DISTINCT FROM OLD.icp AND NEW.pipeline IS NOT DISTINCT FROM OLD.pipeline THEN
    RETURN NULL;
  END IF;
  UPDATE public.crm_record_icps x SET is_main = false
   WHERE x.record_id = NEW.id AND x.pipeline = NEW.pipeline AND x.is_main AND x.icp IS DISTINCT FROM NEW.icp;
  IF NEW.icp IS NOT NULL THEN
    INSERT INTO public.crm_record_icps (record_id, pipeline, icp, is_main, added_by, added_at)
    VALUES (NEW.id, NEW.pipeline, NEW.icp, true, NEW.updated_by, now())
    ON CONFLICT (record_id, pipeline, icp) DO UPDATE SET is_main = true;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_icp_mirror() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_icp_mirror AFTER INSERT OR UPDATE OF icp, pipeline ON public.crm_records
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_icp_mirror();

-- ---------------------------------------------------------------------------
-- 5. The definition reads the list. Copied from
--    20281130044571_issue_4571_w4_demo_bookings_stage_rule.sql:222; #4847:
--    "icps" comes from crm_icps, so the function is STABLE. (M2 replaces it
--    again to read the stages from crm_stages.)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crm_4847_icps_json(p_pipeline text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', i.id, 'label', i.label) ORDER BY i.position, i.id), '[]'::jsonb)
  FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.retired_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.crm_4847_icps_json(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_icps_json(text) TO service_role;

CREATE OR REPLACE FUNCTION public.crm_pipeline_def(p_pipeline text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE p_pipeline
    WHEN 'hosts' THEN $j${
      "id": "hosts", "label": "Hosts", "singular": "host",
      "stages": [
        {"id": "prospect",  "label": "Prospect",  "hint": "Not contacted yet"},
        {"id": "contacted", "label": "Contacted", "hint": "First message sent"},
        {"id": "replied",   "label": "Replied",   "hint": "They answered"},
        {"id": "meeting",   "label": "Demo booked (Google Meet)", "hint": "A Google Meet booked through the scheduler is linked"},
        {"id": "onboarded", "label": "Onboarded", "hint": "Has a Mingla account"},
        {"id": "live",      "label": "Live",      "hint": "Has a public listing", "auto": true},
        {"id": "lost",      "label": "Lost",      "hint": "Not now, with a reason", "terminal": true}
      ],
      "reached_stages": ["onboarded", "live"]
    }$j$::jsonb || jsonb_build_object('icps', public.crm_4847_icps_json('hosts'))
    WHEN 'creators' THEN $j${
      "id": "creators", "label": "Creators", "singular": "creator",
      "stages": [
        {"id": "identified",  "label": "Identified",  "hint": "Not contacted yet"},
        {"id": "contacted",   "label": "Contacted",   "hint": "First message sent"},
        {"id": "replied",     "label": "Replied",     "hint": "They answered"},
        {"id": "negotiating", "label": "Negotiating", "hint": "Talking terms"},
        {"id": "booked",      "label": "Booked",      "hint": "Agreement signed"},
        {"id": "posted",      "label": "Posted",      "hint": "First post is up"},
        {"id": "passed",      "label": "Passed",      "hint": "Not now, with a reason", "terminal": true}
      ],
      "reached_stages": ["booked", "posted"]
    }$j$::jsonb || jsonb_build_object('icps', public.crm_4847_icps_json('creators'))
    ELSE NULL
  END
$$;
REVOKE EXECUTE ON FUNCTION public.crm_pipeline_def(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_pipeline_def(text) TO service_role;

-- crm_stage_def calls a STABLE function now, so it is STABLE too.
ALTER FUNCTION public.crm_stage_def(text, text) STABLE;

-- ---------------------------------------------------------------------------
-- 6. RPCs
-- ---------------------------------------------------------------------------
-- Who points at an ICP: live forms (any "icp" value in the live definition)
-- and the system mappings that write it (the form router and the scheduler).
CREATE FUNCTION public.crm_icp_users(p_pipeline text, p_id text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(u.name ORDER BY u.ord, u.name), ARRAY[]::text[]) FROM (
    SELECT 1 AS ord, format('the form %s', f.name) AS name
      FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id
     WHERE f.status = 'live'
       AND jsonb_path_exists(v.definition, 'strict $.**.icp ? (@ == $x)', jsonb_build_object('x', p_id))
    UNION ALL
    SELECT 2, 'the form-to-pipeline router (forms_route_to_pipeline)'
     WHERE (p_pipeline = 'hosts' AND p_id IN ('restaurant_bar','venue_gallery','event_organizer','trip_stay_host','partner_org','community_host'))
        OR (p_pipeline = 'creators' AND p_id = 'ugc_one_off')
    UNION ALL
    SELECT 3, 'the scheduler (crm_4571_booking_icp)'
     WHERE p_pipeline = 'hosts' AND p_id IN ('restaurant_bar','event_organizer','trip_stay_host','experience_host','venue_gallery')
  ) u
$$;
REVOKE ALL ON FUNCTION public.crm_icp_users(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_icp_users(text, text) TO service_role;

CREATE FUNCTION public.crm_4847_check_pipeline(p_pipeline text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_pipeline IS NULL OR p_pipeline NOT IN ('hosts','creators') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts or creators.' USING ERRCODE = '22023';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_check_pipeline(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_check_pipeline(text) TO service_role;

CREATE FUNCTION public.crm_icp_add(p_pipeline text, p_label text, p_id text DEFAULT NULL, p_copy_rubric_from text DEFAULT NULL,
                                   p_reason text DEFAULT NULL, p_needs_rubric boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record; v_reason text; v_label text; v_id text; v_pos integer; v_row public.crm_icps;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  v_label := btrim(regexp_replace(COALESCE(p_label, ''), '\s+', ' ', 'g'));
  IF char_length(v_label) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'invalid_label: Give the ICP a name of 1 to 60 characters.' USING ERRCODE = '22023';
  END IF;
  v_id := COALESCE(NULLIF(btrim(p_id), ''),
                   left(btrim(regexp_replace(lower(v_label), '[^a-z0-9]+', '_', 'g'), '_'), 40));
  IF v_id !~ '^[a-z][a-z0-9_]{1,39}$' THEN
    RAISE EXCEPTION 'invalid_id: The short id is 2 to 40 lower-case letters, digits or _, starting with a letter. It never changes.'
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = v_id) THEN
    RAISE EXCEPTION '%', format('icp_exists: %s already exists for %s (ids are never reused).', v_id, p_pipeline) USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.retired_at IS NULL AND lower(i.label) = lower(v_label)) THEN
    RAISE EXCEPTION '%', format('icp_exists: %s is already an ICP for %s.', v_label, p_pipeline) USING ERRCODE = '22023';
  END IF;
  IF p_copy_rubric_from IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = p_copy_rubric_from) THEN
    RAISE EXCEPTION '%', format('invalid_icp: %s is not an ICP for %s.', p_copy_rubric_from, p_pipeline) USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_icps:' || p_pipeline, 0));
  SELECT COALESCE(max(i.position), 0) + 1 INTO v_pos FROM public.crm_icps i WHERE i.pipeline = p_pipeline;
  -- [TRANSITIONAL] copy_rubric_from is recorded on the event; the rubric copy
  -- itself is made by M4 (P2 of #4847), which reads this event.
  INSERT INTO public.crm_icps (pipeline, id, label, position, needs_rubric, created_by)
  VALUES (p_pipeline, v_id, v_label, v_pos, COALESCE(p_needs_rubric, false), v.actor_email)
  RETURNING * INTO v_row;
  INSERT INTO public.crm_icp_events (pipeline, icp_id, action, before, after, actor_email, via, reason)
  VALUES (p_pipeline, v_id, 'add', NULL,
          jsonb_strip_nulls(jsonb_build_object('label', v_label, 'position', v_pos, 'copy_rubric_from', p_copy_rubric_from)),
          v.actor_email, v.via, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.icp_add', 'crm_icp', p_pipeline || ':' || v_id,
    jsonb_strip_nulls(jsonb_build_object('label', v_label, 'copy_rubric_from', p_copy_rubric_from)), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'id', v_id, 'label', v_label, 'position', v_pos,
                            'icps', public.crm_4847_icps_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_icp_add(text, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_icp_add(text, text, text, text, text, boolean) TO authenticated, service_role;

CREATE FUNCTION public.crm_icp_rename(p_pipeline text, p_id text, p_label text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_label text; v_old public.crm_icps;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  v_label := btrim(regexp_replace(COALESCE(p_label, ''), '\s+', ' ', 'g'));
  IF char_length(v_label) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'invalid_label: Give the ICP a name of 1 to 60 characters.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_old FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '%', format('invalid_icp: %s is not an ICP for %s.', p_id, p_pipeline) USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id <> p_id AND i.retired_at IS NULL AND lower(i.label) = lower(v_label)) THEN
    RAISE EXCEPTION '%', format('icp_exists: %s is already an ICP for %s.', v_label, p_pipeline) USING ERRCODE = '22023';
  END IF;
  -- Only the label changes; the id never does (S26.6).
  UPDATE public.crm_icps SET label = v_label WHERE pipeline = p_pipeline AND id = p_id;
  INSERT INTO public.crm_icp_events (pipeline, icp_id, action, before, after, actor_email, via, reason)
  VALUES (p_pipeline, p_id, 'rename', jsonb_build_object('label', v_old.label), jsonb_build_object('label', v_label), v.actor_email, v.via, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.icp_rename', 'crm_icp', p_pipeline || ':' || p_id,
    jsonb_build_object('before', v_old.label, 'after', v_label), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'id', p_id, 'label', v_label, 'icps', public.crm_4847_icps_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_icp_rename(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_icp_rename(text, text, text, text) TO authenticated, service_role;

CREATE FUNCTION public.crm_icp_retire(p_pipeline text, p_id text, p_move_to text DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record; v_reason text; v_old public.crm_icps; v_users text[]; v_moved integer := 0; r record;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO v_old FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = p_id FOR UPDATE;
  IF NOT FOUND OR v_old.retired_at IS NOT NULL THEN
    RAISE EXCEPTION '%', format('invalid_icp: %s is not an ICP in use for %s.', p_id, p_pipeline) USING ERRCODE = '22023';
  END IF;
  -- S26.7: never while a form or the scheduler points at it.
  v_users := public.crm_icp_users(p_pipeline, p_id);
  IF cardinality(v_users) > 0 THEN
    RAISE EXCEPTION '%', format('icp_in_use: %s is used by %s. Point them at another ICP first.', v_old.label, array_to_string(v_users, ', '))
      USING ERRCODE = '22023', DETAIL = array_to_string(v_users, '; ');
  END IF;
  IF p_move_to IS NOT NULL THEN
    IF p_move_to = p_id OR NOT EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = p_move_to AND i.retired_at IS NULL) THEN
      RAISE EXCEPTION '%', format('invalid_icp: %s is not another ICP in use for %s.', p_move_to, p_pipeline) USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id <> p_id AND i.retired_at IS NULL) THEN
    RAISE EXCEPTION 'last_icp: A pipeline keeps at least one ICP.' USING ERRCODE = '22023';
  END IF;

  IF p_move_to IS NOT NULL THEN
    -- S26.10: the cards move to the other ICP. The home main goes through
    -- crm_records.icp (its mirror moves the main row).
    FOR r IN SELECT x.record_id, x.is_main, c.pipeline AS home
               FROM public.crm_record_icps x JOIN public.crm_records c ON c.id = x.record_id
              WHERE x.pipeline = p_pipeline AND x.icp = p_id
              ORDER BY x.record_id FOR UPDATE OF x LOOP
      IF r.is_main AND r.home = p_pipeline THEN
        UPDATE public.crm_records SET icp = p_move_to, updated_by = v.actor_email, updated_at = clock_timestamp() WHERE id = r.record_id;
      ELSIF r.is_main THEN
        UPDATE public.crm_record_icps SET is_main = false WHERE record_id = r.record_id AND pipeline = p_pipeline AND icp = p_id;
        INSERT INTO public.crm_record_icps (record_id, pipeline, icp, is_main, added_by)
        VALUES (r.record_id, p_pipeline, p_move_to, true, v.actor_email)
        ON CONFLICT (record_id, pipeline, icp) DO UPDATE SET is_main = true;
      ELSE
        INSERT INTO public.crm_record_icps (record_id, pipeline, icp, is_main, added_by)
        VALUES (r.record_id, p_pipeline, p_move_to, false, v.actor_email) ON CONFLICT DO NOTHING;
      END IF;
      DELETE FROM public.crm_record_icps WHERE record_id = r.record_id AND pipeline = p_pipeline AND icp = p_id;
      v_moved := v_moved + 1;
    END LOOP;
    UPDATE public.crm_targets t SET icp = p_move_to, updated_by = v.actor_email, updated_at = now()
     WHERE t.pipeline = p_pipeline AND t.icp = p_id
       AND NOT EXISTS (SELECT 1 FROM public.crm_targets o WHERE o.pipeline = t.pipeline AND o.region_id = t.region_id AND o.icp = p_move_to);
    INSERT INTO public.crm_icp_events (pipeline, icp_id, action, before, after, actor_email, via, reason)
    VALUES (p_pipeline, p_id, 'move_cards', NULL, jsonb_build_object('move_to', p_move_to, 'cards', v_moved), v.actor_email, v.via, v_reason);
    -- [TRANSITIONAL] each moved card is re-graded and put in its owner's Next
    -- up under Grade by P2 of #4847 (M4 grading, M10 Next up), which reads
    -- this move_cards event.
  END IF;

  UPDATE public.crm_icps SET retired_at = now(), retired_by = v.actor_email, retire_reason = v_reason
   WHERE pipeline = p_pipeline AND id = p_id;
  INSERT INTO public.crm_icp_events (pipeline, icp_id, action, before, after, actor_email, via, reason)
  VALUES (p_pipeline, p_id, 'retire', jsonb_build_object('label', v_old.label), jsonb_build_object('retired', true), v.actor_email, v.via, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.icp_retire', 'crm_icp', p_pipeline || ':' || p_id,
    jsonb_strip_nulls(jsonb_build_object('move_to', p_move_to, 'cards_moved', v_moved)), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'id', p_id, 'retired', true, 'cards_moved', v_moved,
                            'icps', public.crm_4847_icps_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_icp_retire(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_icp_retire(text, text, text, text) TO authenticated, service_role;

CREATE FUNCTION public.crm_icp_reorder(p_pipeline text, p_ids text[], p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_before jsonb; v_active text[];
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_icps:' || p_pipeline, 0));
  SELECT array_agg(i.id ORDER BY i.id) INTO v_active FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.retired_at IS NULL;
  IF p_ids IS NULL OR (SELECT array_agg(x ORDER BY x) FROM unnest(p_ids) x) IS DISTINCT FROM v_active
     OR cardinality(p_ids) <> (SELECT count(DISTINCT x) FROM unnest(p_ids) x) THEN
    RAISE EXCEPTION 'invalid_order: Send every ICP in use exactly once, in the new order.' USING ERRCODE = '22023';
  END IF;
  v_before := public.crm_4847_icps_json(p_pipeline);
  UPDATE public.crm_icps i SET position = o.ord::integer
    FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
   WHERE i.pipeline = p_pipeline AND i.id = o.id;
  INSERT INTO public.crm_icp_events (pipeline, icp_id, action, before, after, actor_email, via, reason)
  VALUES (p_pipeline, '*', 'reorder', v_before, public.crm_4847_icps_json(p_pipeline), v.actor_email, v.via, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.icp_reorder', 'crm_pipeline', p_pipeline, jsonb_build_object('order', to_jsonb(p_ids)), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'icps', public.crm_4847_icps_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_icp_reorder(text, text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_icp_reorder(text, text[], text) TO authenticated, service_role;

-- The card's ICPs in one pipeline: the whole list and the main one.
CREATE FUNCTION public.crm_4847_record_icp_set_core(p_record uuid, p_pipeline text, p_icps text[], p_main text, p_actor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_rec public.crm_records; v_list text[]; v_bad text; v_before jsonb;
BEGIN
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_record AND c.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF v_rec.pipeline <> p_pipeline AND (to_regclass('public.crm_record_pipelines') IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = p_record AND x.pipeline = p_pipeline)) THEN
    RAISE EXCEPTION '%', format('not_in_pipeline: This card is not in %s. Add it to %s first.', p_pipeline, p_pipeline) USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(array_agg(DISTINCT btrim(x) ORDER BY btrim(x)), ARRAY[]::text[]) INTO v_list
    FROM unnest(COALESCE(p_icps, ARRAY[]::text[])) x WHERE btrim(x) <> '';
  IF p_main IS NOT NULL AND NOT (p_main = ANY (v_list)) THEN
    v_list := v_list || p_main;
  END IF;
  IF cardinality(v_list) > 0 AND p_main IS NULL THEN
    RAISE EXCEPTION 'main_required: Mark one ICP as the main one.' USING ERRCODE = '22023';
  END IF;
  -- Every ICP exists; a retired one only if the card already holds it.
  SELECT x INTO v_bad FROM unnest(v_list) x
   WHERE NOT EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = x
                       AND (i.retired_at IS NULL OR EXISTS (SELECT 1 FROM public.crm_record_icps r
                                                             WHERE r.record_id = p_record AND r.pipeline = p_pipeline AND r.icp = x)))
   LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '%', format('invalid_icp: %s is not an ICP in use for %s.', v_bad, p_pipeline) USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('icp', r.icp, 'main', r.is_main) ORDER BY r.icp), '[]'::jsonb) INTO v_before
    FROM public.crm_record_icps r WHERE r.record_id = p_record AND r.pipeline = p_pipeline;
  DELETE FROM public.crm_record_icps r WHERE r.record_id = p_record AND r.pipeline = p_pipeline AND NOT (r.icp = ANY (v_list));
  UPDATE public.crm_record_icps r SET is_main = false WHERE r.record_id = p_record AND r.pipeline = p_pipeline AND r.is_main;
  INSERT INTO public.crm_record_icps (record_id, pipeline, icp, is_main, added_by)
  SELECT p_record, p_pipeline, x, false, p_actor FROM unnest(v_list) x
  ON CONFLICT DO NOTHING;
  IF p_main IS NOT NULL THEN
    UPDATE public.crm_record_icps r SET is_main = true WHERE r.record_id = p_record AND r.pipeline = p_pipeline AND r.icp = p_main;
  END IF;
  IF v_rec.pipeline = p_pipeline AND v_rec.icp IS DISTINCT FROM p_main THEN
    UPDATE public.crm_records SET icp = p_main, updated_by = p_actor, updated_at = clock_timestamp() WHERE id = p_record;
  END IF;
  RETURN jsonb_build_object('before', v_before, 'after', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('icp', r.icp, 'main', r.is_main) ORDER BY r.icp), '[]'::jsonb)
      FROM public.crm_record_icps r WHERE r.record_id = p_record AND r.pipeline = p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_record_icp_set_core(uuid, text, text[], text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_record_icp_set_core(uuid, text, text[], text, text) TO service_role;

CREATE FUNCTION public.crm_record_icp_set(p_record uuid, p_pipeline text, p_icps text[], p_main text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_res jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  PERFORM public.ops_claim_assert('crm_record', p_record, v.actor_email, v.via);
  v_res := public.crm_4847_record_icp_set_core(p_record, p_pipeline, p_icps, p_main, v.actor_email);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.record_icps_set', 'crm_record', p_record::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', p_pipeline, 'via', v.via)) || v_res, v_reason);
  -- [TRANSITIONAL] a new main ICP re-grades the card on that rubric in P2 of #4847 (M4).
  RETURN v_res || jsonb_build_object('record_id', p_record, 'pipeline', p_pipeline);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_icp_set(uuid, text, text[], text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_icp_set(uuid, text, text[], text, text) TO authenticated, service_role;

-- S27.3: a new ICP made from a card, and put on the card, in one transaction.
CREATE FUNCTION public.crm_icp_create_and_set(p_record uuid, p_pipeline text, p_label text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_add jsonb; v_main text; v_list text[]; v_res jsonb; v_reason text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  v_add := public.crm_icp_add(p_pipeline, p_label, NULL, NULL, v_reason, true);
  SELECT r.icp INTO v_main FROM public.crm_record_icps r WHERE r.record_id = p_record AND r.pipeline = p_pipeline AND r.is_main;
  SELECT COALESCE(array_agg(r.icp), ARRAY[]::text[]) INTO v_list FROM public.crm_record_icps r WHERE r.record_id = p_record AND r.pipeline = p_pipeline;
  v_res := public.crm_record_icp_set(p_record, p_pipeline, v_list || (v_add->>'id'), COALESCE(v_main, v_add->>'id'), v_reason);
  RETURN jsonb_build_object('icp', v_add - 'icps', 'card', v_res, 'icps', public.crm_4847_icps_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_icp_create_and_set(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_icp_create_and_set(uuid, text, text, text) TO authenticated, service_role;

-- S27.4: "Did you mean": up to 5 ICPs in use whose label is like the text.
CREATE FUNCTION public.crm_icp_similar(p_pipeline text, p_text text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', s.id, 'label', s.label, 'score', round(s.score::numeric, 2)) ORDER BY s.score DESC, s.label)
    FROM (SELECT i.id, i.label, extensions.similarity(lower(i.label), lower(btrim(COALESCE(p_text, '')))) AS score
            FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.retired_at IS NULL) s
    WHERE s.score >= 0.3
    LIMIT 5), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_icp_similar(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_icp_similar(text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Self-check (the #3802 W1 shape): no policy, no client grant on the new tables.
-- ---------------------------------------------------------------------------
DO $check$
DECLARE v_t text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['public.crm_icps','public.crm_icp_events','public.crm_record_icps'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p WHERE p.schemaname || '.' || p.tablename = v_t) THEN
      RAISE EXCEPTION 'issue 4847 M1 self-check: a policy exists on %', v_t;
    END IF;
    IF has_table_privilege('anon', v_t, 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', v_t, 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'issue 4847 M1 self-check: a client role holds a privilege on %', v_t;
    END IF;
    IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = v_t::regclass) THEN
      RAISE EXCEPTION 'issue 4847 M1 self-check: row security is off on %', v_t;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.crm_records r WHERE r.icp IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.crm_record_icps x WHERE x.record_id = r.id AND x.pipeline = r.pipeline AND x.is_main AND x.icp = r.icp)) <> 0 THEN
    RAISE EXCEPTION 'issue 4847 M1 self-check: a card''s ICP is missing from crm_record_icps';
  END IF;
END
$check$;

COMMIT;
