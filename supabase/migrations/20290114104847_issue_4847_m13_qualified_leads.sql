-- #4847 M13 (P5, Spec 8/8 §10): the qualified-lead ad event (E11), the Google
-- click id kept from now on, and the Grading page's Every door / How grades did read.
--
--   1. ad_conversions.event_type gains 'qualified_lead' (HostQualifiedLead,
--      CreatorQualifiedLead, LocalQualifiedLead: _shared/adEventCatalog.ts).
--   2. ad_match_contexts.gclid: the Google click id a form or the scheduler
--      arrived with (Seth's Q7: captured from now on; older leads are not sent).
--   3. crm_qualified_leads: one row per card and pipeline, made the FIRST time
--      the card is graded A or B, only when the card came from an ad (its form
--      or booking has browser match keys, ads allowed). Its event id is
--      qualified:<record>:<pipeline>, so a regrade never sends twice and C
--      never sends (SC-28). The row holds the ad subject (form:<id> or the
--      booking id) whose match keys and identity the conversion uses.
--   4. crm_qualified_leads_claim / crm_qualified_lead_finish: the outreach
--      runner's qualified_leads step claims queued rows (gated by
--      ops_settings.outreach_runner.on, which ships false), fires each one
--      through fireAdConversion and records the result. Service role only.
--   5. grading_doors(pipeline): Every door (cards per source in 90 days, by
--      grade) and How grades did (cards graded 4+ weeks ago, by grade and
--      door: how many reached First sale or Selling) (S8.6, S19.1).
--
-- Rollback: DROP the trigger crm_4847_qualified_lead ON crm_record_pipelines and the
-- functions in 3-5; DROP TABLE crm_qualified_leads; ALTER TABLE ad_match_contexts
-- DROP COLUMN gclid; restore ad_conversions_event_type_check without 'qualified_lead'.
--
-- MINGLA-INVARIANT: I-QUALIFIED-LEAD-ONCE | issue #4847 | crm_qualified_leads PK (record_id, pipeline) + event id qualified:<record>:<pipeline> / issue_4847_p5_qualified.implementor.pg17.test.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. The new conversion kind.
ALTER TABLE public.ad_conversions DROP CONSTRAINT ad_conversions_event_type_check;
ALTER TABLE public.ad_conversions ADD CONSTRAINT ad_conversions_event_type_check
  CHECK (event_type = ANY (ARRAY['purchase','reservation','lead','view','host_signup','host_first_publish',
                                 'host_first_sale','call_booked','qualified_lead']));

-- 2. The Google click id, from now on.
ALTER TABLE public.ad_match_contexts ADD COLUMN gclid text
  CHECK (gclid IS NULL OR gclid ~ '^[A-Za-z0-9._~-]{10,200}$');
COMMENT ON COLUMN public.ad_match_contexts.gclid IS
  '#4847 E11 (Q7): the Google click id the form or scheduler visit arrived with. Never kept with ads off.';

-- 3. The queue.
CREATE TABLE public.crm_qualified_leads (
  record_id   uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  pipeline    text NOT NULL CHECK (pipeline IN ('hosts','creators','locals')),
  event_id    text NOT NULL UNIQUE,
  grade       text NOT NULL CHECK (grade IN ('A','B')),
  label       text NOT NULL CHECK (label IN ('host','creator','local')),
  subject_id  text NOT NULL CHECK (char_length(subject_id) BETWEEN 1 AND 220),
  gclid       text,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','skipped','failed')),
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 200),
  tries       smallint NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  PRIMARY KEY (record_id, pipeline),
  CHECK (event_id = 'qualified:' || record_id::text || ':' || pipeline)
);
CREATE INDEX crm_qualified_leads_queued ON public.crm_qualified_leads (created_at) WHERE status IN ('queued','sending');
ALTER TABLE public.crm_qualified_leads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_qualified_leads FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_qualified_leads TO service_role;
COMMENT ON TABLE public.crm_qualified_leads IS
  '#4847 E11: one qualified-lead ad event per card and pipeline (first A or B grade, ad cards only). SC-28.';

-- The card's ad subject: its newest form submission, else its newest linked
-- booking, whose stored browser match keys allow ads and carry a click id or a
-- cookie. NULL when the card did not come from an ad.
CREATE FUNCTION public.crm_4847_ad_subject(p_record uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT x FROM (
    SELECT jsonb_build_object('subject_id', 'form:' || s.id::text, 'gclid', m.gclid, 'source', 'form') AS x, s.created_at AS at
      FROM public.form_submissions s
      JOIN public.ad_match_contexts m ON m.subject_type = 'lead' AND m.subject_id = 'form:' || s.id::text
     WHERE s.crm_record_id = p_record AND NOT COALESCE(s.is_test, false)
       AND NOT m.ad_tracking_opt_out
       AND COALESCE(m.click_id, m.fbc, m.fbp, m.ttp, m.scid, m.gclid) IS NOT NULL
    UNION ALL
    SELECT jsonb_build_object('subject_id', b.id::text, 'gclid', m.gclid, 'source', 'booking'), b.created_at
      FROM public.crm_record_demos d
      JOIN public.book_call_leads b ON b.id = d.booking_id
      JOIN public.ad_match_contexts m ON m.subject_type = 'lead' AND m.subject_id = b.id::text
     WHERE d.record_id = p_record
       AND NOT m.ad_tracking_opt_out
       AND COALESCE(m.click_id, m.fbc, m.fbp, m.ttp, m.scid, m.gclid) IS NOT NULL
  ) q
  ORDER BY q.at DESC
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.crm_4847_ad_subject(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_ad_subject(uuid) TO service_role;

-- The first A or B grade of a card from an ad queues one event. A later grade
-- (A to B, B to C and back) finds the row and adds nothing.
CREATE FUNCTION public.crm_4847_qualified_lead() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_subject jsonb;
BEGIN
  IF NEW.grade NOT IN ('A','B') OR (TG_OP = 'UPDATE' AND NEW.grade IS NOT DISTINCT FROM OLD.grade) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_qualified_leads q WHERE q.record_id = NEW.record_id AND q.pipeline = NEW.pipeline) THEN
    RETURN NULL;
  END IF;
  v_subject := public.crm_4847_ad_subject(NEW.record_id);
  IF v_subject IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.crm_qualified_leads (record_id, pipeline, event_id, grade, label, subject_id, gclid)
  VALUES (NEW.record_id, NEW.pipeline, 'qualified:' || NEW.record_id::text || ':' || NEW.pipeline, NEW.grade,
          CASE NEW.pipeline WHEN 'creators' THEN 'creator' WHEN 'locals' THEN 'local' ELSE 'host' END,
          v_subject->>'subject_id', v_subject->>'gclid')
  ON CONFLICT (record_id, pipeline) DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_qualified_lead() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_qualified_lead AFTER INSERT OR UPDATE OF grade ON public.crm_record_pipelines
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_qualified_lead();

-- 4. The runner's step. Off until ops_settings.outreach_runner.on is true.
CREATE FUNCTION public.crm_qualified_leads_claim(p_limit integer DEFAULT 25) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_on boolean; v_rows jsonb;
BEGIN
  SELECT COALESCE((s.value->>'on')::boolean, false) INTO v_on FROM public.ops_settings s WHERE s.key = 'outreach_runner';
  IF NOT COALESCE(v_on, false) THEN
    RETURN jsonb_build_object('skipped', 'off', 'rows', '[]'::jsonb);
  END IF;
  WITH picked AS (
    SELECT q.record_id, q.pipeline FROM public.crm_qualified_leads q
     WHERE (q.status = 'queued' OR (q.status = 'sending' AND q.updated_at < now() - interval '15 minutes'))
       AND q.tries < 5
     ORDER BY q.created_at
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 25), 100))
     FOR UPDATE SKIP LOCKED
  ), done AS (
    UPDATE public.crm_qualified_leads q SET status = 'sending', tries = q.tries + 1, updated_at = now()
      FROM picked WHERE q.record_id = picked.record_id AND q.pipeline = picked.pipeline
    RETURNING q.event_id, q.record_id, q.pipeline, q.grade, q.label, q.subject_id
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(done)), '[]'::jsonb) INTO v_rows FROM done;
  RETURN jsonb_build_object('rows', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_qualified_leads_claim(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_qualified_leads_claim(integer) TO service_role;

CREATE FUNCTION public.crm_qualified_lead_finish(p_event_id text, p_status text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE q public.crm_qualified_leads;
BEGIN
  IF p_status NOT IN ('sent','skipped','failed') THEN
    RAISE EXCEPTION 'invalid_status: sent, skipped or failed.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_qualified_leads x
     SET status = CASE WHEN p_status = 'failed' AND x.tries < 5 THEN 'queued' ELSE p_status END,
         reason = left(p_reason, 200), updated_at = now(),
         sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE x.sent_at END
   WHERE x.event_id = p_event_id AND x.status = 'sending'
  RETURNING * INTO q;
  RETURN jsonb_build_object('event_id', p_event_id, 'status', q.status);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_qualified_lead_finish(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_qualified_lead_finish(text, text, text) TO service_role;

-- 5. Every door and How grades did.
CREATE FUNCTION public.grading_doors(p_pipeline text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  RETURN jsonb_build_object(
    'doors', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('source', d.source, 'cards', d.cards, 'a', d.a, 'b', d.b, 'c', d.c, 'ungraded', d.ungraded)
                       ORDER BY d.cards DESC, d.source)
        FROM (SELECT c.source, count(*) AS cards,
                     count(*) FILTER (WHERE p.grade = 'A') AS a, count(*) FILTER (WHERE p.grade = 'B') AS b,
                     count(*) FILTER (WHERE p.grade = 'C') AS c, count(*) FILTER (WHERE p.grade IS NULL) AS ungraded
                FROM public.crm_record_pipelines p JOIN public.crm_records c ON c.id = p.record_id
               WHERE p.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.merged_into_id IS NULL
                 AND c.created_at >= now() - interval '90 days'
               GROUP BY c.source) d), '[]'::jsonb),
    'grades', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('grade', g.grade, 'source', g.source, 'graded', g.graded, 'first_sale', g.first_sale)
                       ORDER BY g.grade, g.source NULLS FIRST)
        FROM (SELECT p.grade, CASE WHEN GROUPING(c.source) = 1 THEN NULL ELSE COALESCE(c.source, 'unknown') END AS source,
                     count(*) AS graded, count(*) FILTER (WHERE p.stage IN ('first_sale','selling')) AS first_sale
                FROM public.crm_record_pipelines p JOIN public.crm_records c ON c.id = p.record_id
               WHERE p.pipeline = p_pipeline AND p.grade IS NOT NULL AND p.graded_at <= now() - interval '28 days'
                 AND c.deleted_at IS NULL AND c.merged_into_id IS NULL
               GROUP BY GROUPING SETS ((p.grade), (p.grade, c.source))) g), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.grading_doors(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_doors(text) TO authenticated, service_role;

COMMIT;
