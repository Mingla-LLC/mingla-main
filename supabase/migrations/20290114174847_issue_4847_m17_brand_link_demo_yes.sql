-- #4847 M17 (P6): the brand-link rule, as Seth decided on 11 Dec 2026 ("Only if demo yes").
--
-- When a brand is linked to a Hosts card:
--   - the card has a demo with the outcome Yes: it moves to Setting up (stage `setup`) through the
--     normal proof guard (crm_stage_proof_allowed and the demo rule);
--   - otherwise (no outcome yet, or the guard refuses): the stage does not move. History gets
--     "Brand linked" and the card's owner gets a Next up reminder (and a Host app alert).
-- The legacy stage `onboarded` is never set. Live still sets itself (crm_reconcile_live), and a Live
-- card whose brand has no listing goes back to Setting up (unchanged from M3).
--
-- MINGLA-INVARIANT: I-CRM-BRAND-LINK-ONLY-IF-DEMO-YES | issue #4847 | linking a brand moves a host card
--   only to Setting up and only with a demo outcome Yes; otherwise it logs Brand linked and reminds
--   the owner; nothing sets onboarded. Test: issue_4847_brand_link.implementor.pg17.test.sql.
--
-- Rollback: re-run crm_apply_brand_link from 20290114044847_issue_4847_m3_record_pipelines.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Copied from 20290114044847_issue_4847_m3_record_pipelines.sql; #4847 M17: only on a demo outcome Yes.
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
  v_yes   boolean;
  v_owner text;
  v_alert uuid;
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
  -- #4847 M17: only a demo with the outcome Yes moves the card (Seth, 11 Dec: "Only if demo yes").
  v_yes := EXISTS (SELECT 1 FROM public.crm_record_demos d WHERE d.record_id = r.id AND d.outcome = 'yes');
  IF v_yes AND (public.crm_stage_def('hosts', r.stage)->>'pos')::integer < (public.crm_stage_def('hosts', 'setup')->>'pos')::integer
     AND r.stage <> 'lost' AND public.crm_stage_proof_allowed(r.id, 'setup') AND public.crm_demo_stage_allowed(r.id, 'setup') THEN
    UPDATE public.crm_records SET stage = 'setup', updated_at = v_now WHERE id = r.id;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
    VALUES (r.id, 'stage_move', NULL, 'system',
            'Linked to ' || COALESCE(v_brand, 'a Mingla brand') || '. Stage moved to Setting up.',
            r.stage, 'setup', v_now, v_now, 'hosts');
    v_moved := 'setup';
  ELSIF r.stage NOT IN ('setup', 'live', 'first_sale', 'selling') THEN
    -- No demo Yes (or the guard refused): the stage stays. History says so; the owner is reminded.
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (r.id, 'note', NULL, 'system',
            format('Brand linked: %s. The stage stays %s until the demo outcome is Yes.', COALESCE(v_brand, 'a Mingla brand'),
                   public.crm_stage_def('hosts', r.stage)->>'label'), v_now, v_now, 'hosts');
    SELECT o.owner_email INTO v_owner FROM public.crm_record_owners o
     WHERE o.record_id = r.id AND COALESCE(o.pipeline, 'hosts') = 'hosts' ORDER BY o.is_main DESC, o.added_at LIMIT 1;
    v_alert := public.crm_4847_alert_raise(r.id, 'hosts', 'task',
                 left(format('Brand linked to %s: set the demo outcome to move it to Setting up', COALESCE(v_brand, 'a Mingla brand')), 200),
                 now(), 'brand_linked:' || r.id || ':' || r.brand_id,
                 jsonb_build_object('verb', CASE WHEN v_yes THEN 'open' ELSE 'set_outcome' END, 'brand_id', r.brand_id));
    IF v_alert IS NOT NULL AND v_owner IS NOT NULL THEN
      PERFORM public.crm_4847_alert_notify(v_alert, ARRAY[v_owner], 'Brand linked: ' || r.name,
                'Their Mingla brand is linked. Set the demo outcome to move the card to Setting up.');
    END IF;
  END IF;
  IF public.crm_reconcile_live(p_id) > 0 THEN
    v_moved := 'live';
  END IF;
  RETURN v_moved;
END;
$function$;

COMMIT;
