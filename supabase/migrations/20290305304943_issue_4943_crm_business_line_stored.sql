-- #4943 (A2, item 4): the Admin board's business line is stored on the card instead of worked out per row.
--
--   crm_records.business_line   the line shown under the person on a host card: the main brand's name, else the
--                               place's name, else the typed business, and nothing when that is the card's own
--                               title. It is exactly public.crm_4847_business_line(name, brand_id, place_id,
--                               business_name); this migration only stores the answer.
--   crm_zz_4943_business_line   BEFORE INSERT OR UPDATE on crm_records: recomputes the line when the title, the brand,
--                               the place or the typed business changes (or a writer sets the column itself). It
--                               sorts after every crm_4847_* BEFORE trigger, so it sees the title and business the
--                               person-card sync already settled.
--   brands / place_pool         a renamed, deleted or restored brand or place refreshes the cards that point at it.
--                               The triggers fire only when name or deleted_at really changes (or the row is
--                               removed), so checkout, payouts and the place-pool batch writes never reach them.
--   backfill                    one pass over the cards (about 2.3k rows).
--
-- Leaves alone: the #4964 checkout lock statements, the #4955 brand_reach_dirty_queue triggers, every crm_4847_*
-- trigger. Safe to re-run.
--
-- Rollback: DROP TRIGGER crm_zz_4943_business_line ON public.crm_records; DROP TRIGGER crm_4943_business_line_brand_upd
-- / _brand_del ON public.brands; DROP TRIGGER crm_4943_business_line_place_upd / _place_del ON public.place_pool;
-- DROP FUNCTION public.crm_4943_business_line_set(), public.crm_4943_business_line_refresh();
-- ALTER TABLE public.crm_records DROP COLUMN business_line; DROP INDEX public.crm_records_place;
-- (restore crm_board_list from 20290116104847_issue_4847_m47_audit_fixes.sql first).

ALTER TABLE public.crm_records ADD COLUMN IF NOT EXISTS business_line text;
COMMENT ON COLUMN public.crm_records.business_line IS
  '#4943: stored crm_4847_business_line(name, brand_id, place_id, business_name); kept by crm_zz_4943_business_line and the brand/place refresh triggers.';

CREATE INDEX IF NOT EXISTS crm_records_place ON public.crm_records (place_id) WHERE place_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.crm_4943_business_line_set() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT'
     OR NEW.name IS DISTINCT FROM OLD.name
     OR NEW.brand_id IS DISTINCT FROM OLD.brand_id
     OR NEW.place_id IS DISTINCT FROM OLD.place_id
     OR NEW.business_name IS DISTINCT FROM OLD.business_name
     OR NEW.business_line IS DISTINCT FROM OLD.business_line THEN
    NEW.business_line := public.crm_4847_business_line(NEW.name, NEW.brand_id, NEW.place_id, NEW.business_name);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4943_business_line_set() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS crm_zz_4943_business_line ON public.crm_records;
CREATE TRIGGER crm_zz_4943_business_line BEFORE INSERT OR UPDATE ON public.crm_records
  FOR EACH ROW EXECUTE FUNCTION public.crm_4943_business_line_set();

-- A brand or place changed name, was deleted or restored, or was removed: refresh the cards that point at it.
-- TG_ARGV[0] is 'brand' or 'place'.
CREATE OR REPLACE FUNCTION public.crm_4943_business_line_refresh() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
BEGIN
  IF TG_ARGV[0] = 'brand' THEN
    UPDATE public.crm_records c
       SET business_line = public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name)
     WHERE c.brand_id = v_id
       AND c.business_line IS DISTINCT FROM public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name);
  ELSE
    UPDATE public.crm_records c
       SET business_line = public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name)
     WHERE c.place_id = v_id
       AND c.business_line IS DISTINCT FROM public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4943_business_line_refresh() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS crm_4943_business_line_brand_upd ON public.brands;
CREATE TRIGGER crm_4943_business_line_brand_upd AFTER UPDATE OF name, deleted_at ON public.brands
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION public.crm_4943_business_line_refresh('brand');
DROP TRIGGER IF EXISTS crm_4943_business_line_brand_del ON public.brands;
CREATE TRIGGER crm_4943_business_line_brand_del AFTER DELETE ON public.brands
  FOR EACH ROW EXECUTE FUNCTION public.crm_4943_business_line_refresh('brand');

DROP TRIGGER IF EXISTS crm_4943_business_line_place_upd ON public.place_pool;
CREATE TRIGGER crm_4943_business_line_place_upd AFTER UPDATE OF name, deleted_at ON public.place_pool
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION public.crm_4943_business_line_refresh('place');
DROP TRIGGER IF EXISTS crm_4943_business_line_place_del ON public.place_pool;
CREATE TRIGGER crm_4943_business_line_place_del AFTER DELETE ON public.place_pool
  FOR EACH ROW EXECUTE FUNCTION public.crm_4943_business_line_refresh('place');

-- Backfill. Only rows whose stored line differs are written (a re-run writes nothing).
UPDATE public.crm_records c
   SET business_line = public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name)
 WHERE c.business_line IS DISTINCT FROM public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name);
