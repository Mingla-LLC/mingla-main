-- Issue #4847 M45: a host card is never renamed from its "Who you talk to" text.
--
-- M29 renamed each host card to the person read from its contact text (crm_4847_person_name). On production that
-- text holds cities, websites, street addresses and notes as often as names, so 1,205 cards got titles like
-- "Abuja" or "instagram.com". Seth had them put back on 14 Dec 2026 (old name and contact from
-- crm_person_reviews; History line "Name put back to ..."). This migration stops the rule:
--
--   crm_4847_person_effective   a new host card takes the person in its contact only when that reads as a name by
--                               the greeting's own test (crm_4847_greeting_name, M44): a capitalised word of letters,
--                               not a city, an acronym, a role, a link, an address or the business's own first word.
--                               Anything else stays the contact as typed and the title stays the name given. A card
--                               marked "not known yet", or named after its venue or brand with nobody named, is
--                               still titled by its business (unchanged).
--   crm_4847_person_sync        editing the contact never renames the card, and renaming the card never
--                               overwrites the contact. A "not known yet" card still keeps its title as its
--                               business (unchanged).
--   Restore                     the production put-back, repeated for any renamed card still in the Review
--                               batch untouched (none on production after 14 Dec; it keeps every replay equal).
--
-- Unchanged: crm_4847_person_name (still used for the greeting token in M44, which filters it again), naming a
-- person on purpose (crm_4847_set_person_core, the Review batch's fix), and the booked-demo person (the booker).
--
-- Verification:
--   select count(*) from crm_person_reviews r join crm_records c on c.id = r.record_id
--    where r.kind = 'renamed' and c.name is distinct from r.old_name;  -- 0
-- Rollback: recreate crm_4847_person_effective and crm_4847_person_sync from M29.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.crm_4847_person_effective(p_pipeline text, p_name text, p_contact text, p_business text,
                                                            p_known boolean, p_source text, p_place uuid, p_brand uuid)
RETURNS TABLE (name text, contact text, business_name text, person_known boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_p text;
BEGIN
  name := p_name; contact := p_contact; business_name := NULLIF(btrim(COALESCE(p_business, '')), ''); person_known := true;
  IF p_pipeline IS DISTINCT FROM 'hosts' THEN
    business_name := NULL; RETURN NEXT; RETURN;
  END IF;
  IF p_known IS FALSE THEN
    -- A "contact not known yet" card: titled by its business.
    business_name := COALESCE(business_name, p_name); person_known := false;
    RETURN NEXT; RETURN;
  END IF;
  -- A person typed in the contact names a new card only when it reads as a name by the greeting's own test
  -- (crm_4847_greeting_name, M44): never a city, an acronym, a link, an address, a role or a note.
  v_p := public.crm_4847_person_name(p_contact);
  IF v_p IS NOT NULL AND public.crm_4847_greeting_name(p_contact, p_name) IS NOT NULL THEN
    IF public.crm_name_key(v_p) <> public.crm_name_key(COALESCE(p_name, '')) THEN
      business_name := COALESCE(business_name, p_name);
      name := v_p;
    END IF;
    contact := v_p;
  ELSIF p_known IS NULL AND business_name IS NULL
     AND (p_source = 'place_pool' OR p_place IS NOT NULL
          OR (p_brand IS NOT NULL AND public.crm_name_key(COALESCE(p_name, '')) =
                public.crm_name_key(COALESCE((SELECT b.name FROM public.brands b WHERE b.id = p_brand), '')))) THEN
    -- Named after a venue or a brand, with nobody named: cold outreach.
    business_name := p_name; person_known := false;
  END IF;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_person_effective(text, text, text, text, boolean, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_person_effective(text, text, text, text, boolean, text, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.crm_4847_person_sync() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE e record;
BEGIN
  IF NEW.pipeline <> 'hosts' OR COALESCE(pg_catalog.current_setting('mingla.crm4847_person_sync', true), '') = 'off' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO e FROM public.crm_4847_person_effective(NEW.pipeline, NEW.name, NEW.contact, NEW.business_name,
      CASE WHEN NEW.person_known THEN NULL ELSE false END, NEW.source, NEW.place_id, NEW.brand_id);
    NEW.name := e.name; NEW.contact := e.contact; NEW.business_name := e.business_name; NEW.person_known := e.person_known;
    RETURN NEW;
  END IF;
  -- A "not known yet" card is titled by its business: a new title is the new business.
  IF NOT NEW.person_known AND NEW.name IS DISTINCT FROM OLD.name AND NEW.business_name IS NOT DISTINCT FROM OLD.business_name THEN
    NEW.business_name := NEW.name;
  END IF;
  IF NOT NEW.person_known THEN
    NEW.business_name := COALESCE(NEW.business_name, NEW.name);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_person_sync() FROM PUBLIC, anon, authenticated;

-- The put-back, for any renamed card still untouched in the Review batch.
DO $$
BEGIN
  PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'off', true);
  CREATE TEMP TABLE m45_fix ON COMMIT DROP AS
    SELECT c.id, c.name AS bad_name, r.old_name, r.contact_was
      FROM public.crm_records c JOIN public.crm_person_reviews r ON r.record_id = c.id
     WHERE r.kind = 'renamed' AND r.state = 'needs_review' AND c.pipeline = 'hosts' AND c.deleted_at IS NULL
       AND c.business_name = r.old_name AND c.name = c.contact;
  UPDATE public.crm_records c SET name = f.old_name, contact = f.contact_was, business_name = NULL, person_known = true
    FROM m45_fix f WHERE f.id = c.id;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  SELECT f.id, 'note', 'system@usemingla.com', 'data_move',
         left(format('Name put back to %s. The earlier rename to "%s" read the wrong text.', f.old_name, f.bad_name), 4000),
         clock_timestamp(), clock_timestamp(), 'hosts'
    FROM m45_fix f;
  UPDATE public.crm_person_reviews r SET state = 'fixed', reviewed_by = 'system@usemingla.com', reviewed_at = clock_timestamp()
    FROM m45_fix f WHERE f.id = r.record_id;
  PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'on', true);
END $$;

COMMIT;
