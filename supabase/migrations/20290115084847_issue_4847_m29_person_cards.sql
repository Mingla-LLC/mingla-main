-- #4847 M29: a host card is a person (Seth's decision on #4847, 12 Dec 2026).
--
--   One host card = one person. crm_records.name stays the card's title, so every search, list, report and the
--   agents still read it; on a host card it is now the person. The business hangs off the card:
--     business_name   text      the business when no brand or place is linked (a typed name, or the card's old
--                               title after the conversion below)
--     person_known    boolean   false: a "contact not known yet" card (cold outreach), titled by its business
--     business_key    text      crm_name_key(business_name), generated
--   The business line shown beside the person is the main brand's name, else the main place's name, else
--   business_name (crm_4847_business_line), and nothing when it is the title itself. Creators are unchanged.
--
--   crm_records_live_name_key        two people may share a name: the key is now the person and the business
--                                    together (pipeline, name_key, business_key). Same index name and predicate.
--   crm_4847_person_name(text)       the person in a "Who you talk to" text ("Femi Adeyemi, owner" -> Femi
--                                    Adeyemi); NULL for an email, a phone, a link, a handle or a role word.
--   crm_4847_person_effective(...)   how a new host card is stored: a person in contact becomes the title and the
--                                    typed name its business; a place-pool, place or brand-named card with no
--                                    person is a "contact not known yet" card. crm_record_create_core uses it,
--                                    so every path that makes a host card (Admin, agents, forms, the place pool,
--                                    a brand that signs up, a booked demo) follows one rule.
--   crm_4847_person_sync (trigger)   a writer that changes contact or name the old way (update_records, an older
--                                    screen) keeps them one: a person typed into contact becomes the title (on a
--                                    "not known yet" card the old title moves to the business); a new title on a
--                                    person card is copied to contact; a new title on a "not known yet" card is
--                                    its business.
--   crm_record_set_person(id, jsonb) a person (or an agent through update_records) adds, changes or clears the
--                                    person and the typed business. History says what changed.
--   crm_record_update                business_name and person_known are read here and passed on; the rest is the
--                                    function before M29 (renamed crm_4847_record_update_fields).
--   crm_stage_proof_missing          a host card with no person cannot move past Contacted ('person'); the
--                                    refusal reads "Add the person you're talking to before moving past ...".
--   crm_record_demos (trigger)       a booked demo linked to a "not known yet" card names its person (the booker).
--   Conversion                       every host card with a person in "Who you talk to" is renamed to that person;
--                                    its old title becomes its business. Each rename writes one History line
--                                    "Renamed to the person: was <old title>." and joins the Review batch "Host
--                                    cards are people now" (crm_person_reviews). A card with nothing usable there
--                                    becomes "contact not known yet" (an email or number alone also joins the batch,
--                                    so a person can name them). Cards stay where they are in every list
--                                    (updated_at is not touched).
--   crm_person_review_queue / _confirm / _fix
--                                    the batch: confirm keeps the card as it is; fix types the person, or marks the
--                                    card "contact not known yet". People only.
--   Search                           crm_duplicate_check, ops_link_search, team_agent_records_find (find_records),
--                                    the demo match (crm_4571_demo_candidates), the brand match (ops_brand_match),
--                                    the beta-lead and inbound-lead matches and crm_record_restore also read the
--                                    business, so a card is found by its person or its business.
--   Reads                            crm_record_json, crm_record_lite_json, crm_4571_records_json, crm_board_list,
--                                    crm_4847_row (Next up), crm_review_queue and the demo candidates carry
--                                    person_known and business.
--
-- Invariant I-CRM-HOST-CARD-IS-A-PERSON (#4847): a host card's title is its person; a card whose
--   person is not known yet (person_known = false) is titled by its business and cannot move past Contacted.
--   Tests: issue_4847_person_cards.implementor.pg17.test.sql.
-- Invariant I-CRM-PERSON-REVIEW-PERSON-ONLY (#4847): crm_person_review_confirm and _fix refuse an
--   agent caller. Test: issue_4847_person_cards.implementor.pg17.test.sql.
--
-- Probe M29:
--   before: select count(*) from information_schema.columns where table_name = 'crm_records' and column_name = 'person_known';  -- 0
--   after:  select count(*) from crm_person_reviews;  -- the renamed host cards plus the unclear ones
-- Rollback: for each crm_person_reviews row put name back to old_name and contact to contact_was; DROP TRIGGER
--   crm_4847_person_sync ON crm_records and crm_4847_demo_person ON crm_record_demos; DROP FUNCTION
--   crm_record_update(uuid, jsonb), ALTER FUNCTION crm_4847_record_update_fields(uuid, jsonb) RENAME TO
--   crm_record_update (re-grant authenticated); DROP the crm_person_review_* and crm_record_set_person functions
--   and the crm_4847_person_* / crm_4847_business_line / crm_4847_clean_business helpers; restore the functions
--   copied below from M28's state; recreate crm_records_live_name_key on (pipeline, name_key); DROP TABLE
--   crm_person_reviews; ALTER TABLE crm_records DROP COLUMN business_key, business_name, person_known.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────────────────────────── columns ─────────────────────────────
ALTER TABLE public.crm_records
  ADD COLUMN business_name text,
  ADD COLUMN person_known boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT crm_records_business_name_check CHECK (
    business_name IS NULL OR (business_name = btrim(business_name) AND char_length(business_name) BETWEEN 1 AND 160)),
  ADD CONSTRAINT crm_records_person_hosts_only CHECK (pipeline = 'hosts' OR (business_name IS NULL AND person_known));
ALTER TABLE public.crm_records
  ADD COLUMN business_key text GENERATED ALWAYS AS (public.crm_name_key(business_name)) STORED;

DROP INDEX public.crm_records_live_name_key;
CREATE UNIQUE INDEX crm_records_live_name_key
  ON public.crm_records (pipeline, name_key, COALESCE(business_key, '')) WHERE deleted_at IS NULL;
CREATE INDEX crm_records_business_key ON public.crm_records (pipeline, business_key)
  WHERE deleted_at IS NULL AND business_key IS NOT NULL;

CREATE TABLE public.crm_person_reviews (
  record_id uuid PRIMARY KEY REFERENCES public.crm_records(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('renamed', 'unclear')),
  old_name text NOT NULL,
  contact_was text,
  state text NOT NULL DEFAULT 'needs_review' CHECK (state IN ('needs_review', 'confirmed', 'fixed')),
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'needs_review') = (reviewed_at IS NULL)));
CREATE INDEX crm_person_reviews_open ON public.crm_person_reviews (state, old_name);
ALTER TABLE public.crm_person_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_person_reviews FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_person_reviews TO service_role;

-- ───────────────────────────── helpers ─────────────────────────────
-- The person in a "Who you talk to" text, or NULL. Takes the first piece (split on · , ; | / and new lines,
-- brackets dropped) that reads as a name: letters, at most two digits, no @, no link, not a role word.
CREATE FUNCTION public.crm_4847_person_name(p_text text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT x.piece FROM (
    SELECT btrim(regexp_replace(t.piece, '\s+', ' ', 'g')) AS piece, t.n
      FROM regexp_split_to_table(regexp_replace(COALESCE(p_text, ''), '\([^)]*\)|\[[^\]]*\]', ' ', 'g'),
                                 '\s*(?:·|,|;|\||/|\n|\r| - | – | — )\s*') WITH ORDINALITY AS t(piece, n)) x
   WHERE char_length(x.piece) BETWEEN 2 AND 80
     AND x.piece ~ '[[:alpha:]]'
     AND x.piece !~ '@'
     AND x.piece !~* '(https?:|www\.|\.com\b|\.ng\b|\.co\b)'
     AND char_length(regexp_replace(x.piece, '[^0-9]', '', 'g')) <= 2
     AND lower(x.piece) NOT IN ('owner', 'the owner', 'manager', 'the manager', 'gm', 'general manager', 'front desk',
                                'reception', 'receptionist', 'info', 'team', 'admin', 'unknown', 'n/a', 'na', 'none', 'tbd',
                                'tba', 'booking', 'bookings', 'events', 'contact', 'staff', 'host', 'dm', 'instagram',
                                'whatsapp', 'email', 'phone', 'no contact', 'not known', 'not sure')
     AND public.crm_name_key(x.piece) <> ''
   ORDER BY x.n
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.crm_4847_person_name(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_person_name(text) TO service_role;

-- The business line under the person: the main brand, else the main place, else the typed business;
-- nothing when that is the card's own title (a "contact not known yet" card is titled by it).
CREATE FUNCTION public.crm_4847_business_line(p_name text, p_brand uuid, p_place uuid, p_business text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN x.b IS NULL OR public.crm_name_key(x.b) = public.crm_name_key(COALESCE(p_name, '')) THEN NULL ELSE x.b END
    FROM (SELECT COALESCE(
            (SELECT b.name FROM public.brands b WHERE b.id = p_brand AND b.deleted_at IS NULL),
            (SELECT p.name FROM public.place_pool p WHERE p.id = p_place AND p.deleted_at IS NULL),
            NULLIF(btrim(COALESCE(p_business, '')), '')) AS b) x
$$;
REVOKE ALL ON FUNCTION public.crm_4847_business_line(text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_business_line(text, uuid, uuid, text) TO service_role;

-- A typed business name, cleaned (one line, 1 to 160 characters), or NULL for null / empty.
CREATE FUNCTION public.crm_4847_clean_business(p_value jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE v text;
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_value) <> 'string' THEN
    RAISE EXCEPTION 'invalid_business_name: Send the business as one line of text.' USING ERRCODE = '22023';
  END IF;
  v := NULLIF(btrim(regexp_replace(normalize(p_value #>> '{}', NFC), '[[:space:]]+', ' ', 'g')), '');
  IF v IS NULL THEN RETURN NULL; END IF;
  IF char_length(v) > 160 OR public.crm_name_key(v) = '' THEN
    RAISE EXCEPTION 'invalid_business_name: Keep the business name to 1 to 160 characters.' USING ERRCODE = '22023';
  END IF;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_clean_business(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_clean_business(jsonb) TO service_role;

-- How a new card is stored. p_known: true / false when the caller said so, NULL when it did not.
CREATE FUNCTION public.crm_4847_person_effective(p_pipeline text, p_name text, p_contact text, p_business text,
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
  v_p := public.crm_4847_person_name(p_contact);
  IF v_p IS NOT NULL THEN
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

-- ───────────────────────────── the sync trigger ─────────────────────────────
CREATE FUNCTION public.crm_4847_person_sync() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE v_p text; e record;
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
  IF NEW.contact IS DISTINCT FROM OLD.contact AND NEW.name IS NOT DISTINCT FROM OLD.name THEN
    v_p := public.crm_4847_person_name(NEW.contact);
    IF v_p IS NOT NULL THEN
      -- The old title was the business (a "not known yet" card, or one whose contact was not its title): it moves
      -- to the business. A person card whose contact was its title is just renamed.
      IF public.crm_name_key(v_p) <> public.crm_name_key(OLD.name)
         AND (NOT OLD.person_known
              OR public.crm_name_key(COALESCE(public.crm_4847_person_name(OLD.contact), '')) IS DISTINCT FROM public.crm_name_key(OLD.name)) THEN
        NEW.business_name := COALESCE(NEW.business_name, OLD.name);
      END IF;
      NEW.name := v_p; NEW.contact := v_p; NEW.person_known := true;
    END IF;
  ELSIF NEW.name IS DISTINCT FROM OLD.name AND NEW.contact IS NOT DISTINCT FROM OLD.contact THEN
    IF NEW.person_known THEN
      NEW.contact := NEW.name;
    ELSE
      NEW.business_name := NEW.name;
    END IF;
  END IF;
  IF NOT NEW.person_known THEN
    NEW.business_name := COALESCE(NEW.business_name, NEW.name);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_person_sync() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_person_sync BEFORE INSERT OR UPDATE OF name, contact, business_name, person_known
  ON public.crm_records FOR EACH ROW EXECUTE FUNCTION public.crm_4847_person_sync();

-- ───────────────────────────── set the person ─────────────────────────────
-- p_changes: {"person": "Femi Adeyemi"} names or renames the person; {"person": null} marks the card "contact not
-- known yet" (it is then titled by its business); {"business_name": "..."} sets the typed business. Both may come
-- together. Writes one History line and an audit row.
CREATE FUNCTION public.crm_4847_set_person_core(p_id uuid, p_changes jsonb, p_actor text, p_via text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  r public.crm_records; v_new public.crm_records; v_person text; v_has_person boolean; v_business text;
  v_line text; v_title text; v_body text; v_label text;
BEGIN
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'object' OR NOT (p_changes ? 'person' OR p_changes ? 'business_name')
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_changes) k WHERE k NOT IN ('person', 'business_name')) THEN
    RAISE EXCEPTION 'invalid_fields: Send {"person": "their name"} (or null when not known yet) and/or {"business_name": "..."}.'
      USING ERRCODE = '22023';
  END IF;
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_id AND c.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF r.pipeline <> 'hosts' THEN
    RAISE EXCEPTION 'not_a_host: A creator card is already the person. Rename it instead.' USING ERRCODE = '22023';
  END IF;
  IF p_via IS NOT NULL AND r.contact_rule IS NOT NULL THEN
    RAISE EXCEPTION '%', format('contact_rule_locked: "%s" carries a contact rule, so its name is a person''s to change. Tell your person what you would change.', r.name)
      USING ERRCODE = '42501';
  END IF;
  v_has_person := p_changes ? 'person';
  IF v_has_person THEN
    IF jsonb_typeof(p_changes->'person') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_person: Send the person''s name as text, or null when not known yet.' USING ERRCODE = '22023';
    END IF;
    v_person := NULLIF(btrim(regexp_replace(normalize(COALESCE(p_changes->>'person', ''), NFC), '[[:space:]]+', ' ', 'g')), '');
    IF v_person IS NOT NULL AND (char_length(v_person) > 160 OR public.crm_name_key(v_person) = '') THEN
      RAISE EXCEPTION 'invalid_person: Add a name between 1 and 160 characters.' USING ERRCODE = '22023';
    END IF;
  END IF;
  v_business := CASE WHEN p_changes ? 'business_name' THEN public.crm_4847_clean_business(p_changes->'business_name') ELSE r.business_name END;
  v_line := public.crm_4847_business_line(NULL, r.brand_id, r.place_id, v_business);

  v_new := r;
  v_new.business_name := v_business;
  IF v_has_person AND v_person IS NOT NULL THEN
    IF NOT r.person_known THEN
      v_new.business_name := COALESCE(v_business, r.name);
      v_body := format('Person added: %s.', v_person);
    ELSIF r.name IS DISTINCT FROM v_person THEN
      v_body := format('Renamed to %s: was %s.', v_person, r.name);
    END IF;
    v_new.name := v_person; v_new.contact := v_person; v_new.person_known := true;
  ELSIF v_has_person THEN
    v_title := COALESCE(v_business, v_line, CASE WHEN NOT r.person_known THEN r.name END);
    IF v_title IS NULL THEN
      RAISE EXCEPTION 'business_needed: Type the business first, so the card keeps a title while the person is not known.'
        USING ERRCODE = '22023';
    END IF;
    IF r.person_known THEN
      v_body := format('Marked contact not known yet: was %s.', r.name);
    END IF;
    v_new.name := left(v_title, 160); v_new.business_name := COALESCE(v_business, left(v_title, 160));
    v_new.contact := NULL; v_new.person_known := false;
  ELSIF NOT r.person_known AND v_business IS NOT NULL THEN
    -- A card with no person is titled by its business.
    v_new.name := v_business;
  END IF;
  IF v_body IS NULL AND v_new.business_name IS DISTINCT FROM r.business_name THEN
    v_body := CASE WHEN v_new.business_name IS NULL THEN 'Business name cleared.' ELSE format('Business set to %s.', v_new.business_name) END;
  END IF;

  IF v_new.name IS NOT DISTINCT FROM r.name AND v_new.contact IS NOT DISTINCT FROM r.contact
     AND v_new.business_name IS NOT DISTINCT FROM r.business_name AND v_new.person_known = r.person_known THEN
    RETURN jsonb_build_object('record', public.crm_record_json(r), 'changed', false);
  END IF;

  v_label := public.crm_pipeline_def(r.pipeline)->>'label';
  PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'off', true);
  BEGIN
    UPDATE public.crm_records
       SET name = v_new.name, contact = v_new.contact, business_name = v_new.business_name, person_known = v_new.person_known,
           updated_by = p_actor, updated_at = clock_timestamp()
     WHERE id = r.id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION '%', format('duplicate_name: "%s%s" is already in %s. Open it instead.', v_new.name,
        COALESCE(' · ' || v_new.business_name, ''), v_label) USING ERRCODE = '22023';
  END;
  PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'on', true);

  IF v_body IS NOT NULL THEN
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (r.id, 'note', p_actor, COALESCE(p_via, 'data_move'), left(v_body, 4000), clock_timestamp(), clock_timestamp(), 'hosts');
  END IF;
  PERFORM public.crm_audit(p_actor, 'crm.record_person', 'crm_record', r.id::text,
    jsonb_strip_nulls(jsonb_build_object('via', p_via))
      || jsonb_build_object('before', jsonb_build_object('name', r.name, 'business_name', r.business_name, 'person_known', r.person_known),
                            'after', jsonb_build_object('name', v_new.name, 'business_name', v_new.business_name, 'person_known', v_new.person_known)));
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_id;
  RETURN jsonb_build_object('record', public.crm_record_json(r), 'changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_set_person_core(uuid, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_set_person_core(uuid, jsonb, text, text) TO service_role;

CREATE FUNCTION public.crm_record_set_person(p_id uuid, p_changes jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  PERFORM public.ops_claim_assert('crm_record', p_id, v.actor_email, v.via);
  RETURN public.crm_4847_set_person_core(p_id, p_changes, v.actor_email, v.via);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_set_person(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_set_person(uuid, jsonb) TO authenticated, service_role;

-- crm_record_update: business_name and person_known are read here; everything else is the function before M29.
ALTER FUNCTION public.crm_record_update(uuid, jsonb) RENAME TO crm_4847_record_update_fields;
REVOKE ALL ON FUNCTION public.crm_4847_record_update_fields(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_record_update_fields(uuid, jsonb) TO service_role;

CREATE FUNCTION public.crm_record_update(p_id uuid, p_changes jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_rest jsonb; v_res jsonb; v_person jsonb := '{}'::jsonb; r public.crm_records; v_changed boolean := false;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' OR NOT (p_changes ? 'business_name' OR p_changes ? 'person_known') THEN
    RETURN public.crm_4847_record_update_fields(p_id, p_changes);
  END IF;
  IF p_changes ? 'person_known' AND jsonb_typeof(p_changes->'person_known') <> 'boolean' THEN
    RAISE EXCEPTION 'invalid_value: "person_known" takes true or false.' USING ERRCODE = '22023';
  END IF;
  v_rest := p_changes - 'business_name' - 'person_known';
  IF v_rest <> '{}'::jsonb THEN
    v_res := public.crm_4847_record_update_fields(p_id, v_rest);
    v_changed := COALESCE((v_res->>'changed')::boolean, false);
  ELSE
    PERFORM public.ops_claim_assert('crm_record', p_id, v.actor_email, v.via);
  END IF;
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_id AND c.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF p_changes ? 'business_name' THEN
    v_person := v_person || jsonb_build_object('business_name', p_changes->'business_name');
  END IF;
  IF p_changes->>'person_known' = 'false' AND r.person_known THEN
    v_person := v_person || jsonb_build_object('person', NULL);
  ELSIF p_changes->>'person_known' = 'true' AND NOT r.person_known THEN
    RAISE EXCEPTION 'person_needed: Send the person''s name in "contact" to add the person to this card.' USING ERRCODE = '22023';
  END IF;
  IF v_person <> '{}'::jsonb THEN
    v_res := public.crm_4847_set_person_core(p_id, v_person, v.actor_email, v.via);
    v_changed := v_changed OR COALESCE((v_res->>'changed')::boolean, false);
  END IF;
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_id;
  RETURN jsonb_build_object('record', public.crm_record_json(r), 'changed', v_changed, 'moved_to', v_res->'moved_to');
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_update(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_update(uuid, jsonb) TO authenticated, service_role;

-- ───────────────────────────── a booked demo names the person ─────────────────────────────
CREATE FUNCTION public.crm_4847_demo_person() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r public.crm_records; v_p text;
BEGIN
  SELECT * INTO r FROM public.crm_records c WHERE c.id = NEW.record_id AND c.deleted_at IS NULL;
  IF NOT FOUND OR r.pipeline <> 'hosts' OR r.person_known THEN RETURN NEW; END IF;
  v_p := public.crm_4847_person_name((SELECT k.name FROM public.book_call_leads k WHERE k.id = NEW.booking_id));
  IF v_p IS NULL THEN RETURN NEW; END IF;
  BEGIN
    PERFORM public.crm_4847_set_person_core(r.id, jsonb_build_object('person', v_p), COALESCE(NEW.linked_by, 'system@usemingla.com'), 'system');
  EXCEPTION WHEN invalid_parameter_value OR insufficient_privilege THEN
    -- Another card is already that person at that business, or the card carries a contact rule: leave the title;
    -- the link stands.
    RETURN NEW;
  END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_demo_person() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_demo_person AFTER INSERT ON public.crm_record_demos
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_demo_person();

-- ───────────────────────────── functions that read the person and the business ─────────────────────────────

-- Copied from the live definition (M28 state); #4847 M29: a host card with no person cannot move past Contacted (rule 'person').
CREATE OR REPLACE FUNCTION public.crm_stage_proof_missing(p_record uuid, p_pipeline text, p_from text, p_to text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- #4847 M29: a host card with no person yet (a "contact not known yet" card) cannot move past Contacted.
  -- A stage the system moves cards into (Live) keeps its own proof.
  IF p_pipeline = 'hosts' AND r.pipeline = 'hosts' AND NOT COALESCE(r.person_known, true) AND NOT t.is_auto
     AND t.position > COALESCE((SELECT s.position FROM public.crm_stages s WHERE s.pipeline = 'hosts' AND s.id = 'contacted'), 2) THEN
    RETURN 'person';
  END IF;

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
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: the person gate's refusal in its own words.
CREATE OR REPLACE FUNCTION public.crm_4847_proof_refusal(p_pipeline text, p_to text, p_rule text)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
BEGIN
  -- #4847 M29: the person gate says what to do in its own words.
  IF p_rule = 'person' THEN
    RAISE EXCEPTION '%', format('proof_required: Add the person you''re talking to before moving past %s.',
        COALESCE((SELECT s.label FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = 'contacted'), 'Contacted'))
      USING ERRCODE = '22023', DETAIL = p_rule;
  END IF;
  RAISE EXCEPTION '%', format('proof_required: %s needs %s. Log it first.',
      COALESCE((SELECT s.label FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = p_to), p_to),
      public.crm_4847_proof_words(p_rule))
    USING ERRCODE = '22023', DETAIL = p_rule;
END;
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: 'person'.
CREATE OR REPLACE FUNCTION public.crm_4847_proof_words(p_rule text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT CASE p_rule
    WHEN 'first_touch'      THEN 'a first touch'
    WHEN 'linked_demo'      THEN 'a demo booked through the scheduler and linked to the card'
    WHEN 'demo_held'        THEN 'a linked demo that has taken place'
    WHEN 'demo_outcome_yes' THEN 'a demo with the outcome Yes'
    WHEN 'brand_on_sale'    THEN 'a linked Mingla brand with something on sale'
    WHEN 'first_paid_order' THEN 'a paid order on the linked brand'
    WHEN 'agreement_signed' THEN 'a signed agreement'
    WHEN 'person'           THEN 'the person you''re talking to'  -- #4847 M29
    WHEN 'required'         THEN 'its ICP, grade, city and an owner'
    ELSE 'proof' END
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: business_name and person_known; a person in contact becomes the title; the duplicate key is the person and the business.
CREATE OR REPLACE FUNCTION public.crm_record_create_core(p_pipeline text, p_fields jsonb, p_actor text, p_via text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_clean    jsonb;
  v_owners   text[];
  v_key      text;
  v_existing public.crm_records;
  v_rec      public.crm_records;
  v_first    text;
  v_moved    text;
  v_now      timestamptz := clock_timestamp();
  v_idents   jsonb;
  v_hits     jsonb;
  v_id       jsonb;
  v_bname    text;      -- #4847 M29
  v_pknown   boolean;   -- #4847 M29
  v_eff      record;    -- #4847 M29
  v_bkey     text;      -- #4847 M29
BEGIN
  -- #4847 M29: a host card is a person. business_name (the business when no brand or place is linked) and
  -- person_known (false: a "contact not known yet" card, titled by its business) are read here, not by
  -- crm_validate_fields.
  IF jsonb_typeof(p_fields) = 'object' AND (p_fields ? 'business_name' OR p_fields ? 'person_known') THEN
    IF p_pipeline <> 'hosts' THEN
      RAISE EXCEPTION 'field_not_for_pipeline: "business_name" and "person_known" only apply to Hosts. Leave them out for a creator.'
        USING ERRCODE = '22023';
    END IF;
    v_bname := public.crm_4847_clean_business(p_fields->'business_name');
    IF p_fields ? 'person_known' THEN
      IF jsonb_typeof(p_fields->'person_known') <> 'boolean' THEN
        RAISE EXCEPTION 'invalid_value: "person_known" takes true or false.' USING ERRCODE = '22023';
      END IF;
      v_pknown := (p_fields->>'person_known')::boolean;
    END IF;
    p_fields := p_fields - 'business_name' - 'person_known';
  END IF;
  v_clean := public.crm_validate_fields(p_pipeline, p_fields, 'create');
  v_owners := CASE
    WHEN jsonb_typeof(v_clean->'owners') = 'array'
      THEN ARRAY(SELECT jsonb_array_elements_text(v_clean->'owners'))
    ELSE ARRAY[p_actor]
  END;
  -- #4847 M29: the card as it will be stored (a person named in "contact" becomes the title, the typed
  -- name its business), and its key: the person and the business together.
  SELECT * INTO v_eff FROM public.crm_4847_person_effective(p_pipeline, v_clean->>'name', v_clean->>'contact', v_bname, v_pknown,
    v_clean->>'source', (v_clean->>'place_pool_id')::uuid, (v_clean->>'brand_id')::uuid);
  v_key := public.crm_name_key(v_eff.name);
  v_bkey := COALESCE(public.crm_name_key(v_eff.business_name), '');

  IF p_via IS NOT NULL AND v_clean ? 'allow_shared_identifier' THEN
    RAISE EXCEPTION 'field_not_for_agents: Only a person can add a second record that shares a contact detail. Ask your person.'
      USING ERRCODE = '22023';
  END IF;
  v_idents := CASE WHEN jsonb_typeof(v_clean->'identifiers') = 'array' THEN v_clean->'identifiers' ELSE '[]'::jsonb END;
  -- One add at a time per contact detail, so two requests that carry the same
  -- one cannot both find it free.
  FOR v_id IN SELECT e FROM jsonb_array_elements(v_idents) AS e ORDER BY e->>'kind', e->>'value_key' LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'crm_ident:' || p_pipeline || ':' || (v_id->>'kind') || ':'
      || CASE WHEN v_id->>'kind' = 'phone'
              THEN right(public.crm_phone_national(v_id->>'value_key'), 7) ELSE v_id->>'value_key' END, 0));
  END LOOP;

  -- An exact duplicate is an answer, not an error. Nothing is written.
  SELECT * INTO v_existing FROM public.crm_records c
   WHERE c.pipeline = p_pipeline AND c.name_key = v_key AND COALESCE(c.business_key, '') = v_bkey AND c.deleted_at IS NULL;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'duplicate', 'reason', 'name', 'existing', public.crm_record_lite_json(v_existing));
  END IF;
  -- #4847 M29: a card already titled by this business with nobody named on it yet (or no business of its own) is
  -- the same card, as before M29; a booked demo or a lead then links to it (a linked demo names its person).
  IF v_eff.business_name IS NOT NULL AND p_pipeline = 'hosts' THEN
    SELECT * INTO v_existing FROM public.crm_records c
     WHERE c.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.name_key = public.crm_name_key(v_eff.business_name)
       AND (NOT c.person_known OR c.business_key IS NULL)
     ORDER BY c.person_known, c.created_at, c.id
     LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('status', 'duplicate', 'reason', 'name', 'existing', public.crm_record_lite_json(v_existing));
    END IF;
  END IF;

  -- A contact detail another record already holds is a duplicate too. A
  -- person may add anyway; an agent may not.
  IF jsonb_array_length(v_idents) > 0 THEN
    v_hits := public.crm_identifier_matches(p_pipeline, v_idents, NULL);
    IF jsonb_array_length(v_hits) > 0
       AND NOT (p_via IS NULL AND COALESCE(v_clean->'allow_shared_identifier' = 'true'::jsonb, false)) THEN
      RETURN jsonb_build_object('status', 'duplicate', 'reason', 'identifier',
                                'existing', v_hits->0->'record', 'matched_on', v_hits->0->'matched_on',
                                'others', jsonb_array_length(v_hits) - 1);
    END IF;
  END IF;

  v_first := public.crm_pipeline_def(p_pipeline)->'stages'->0->>'id';
  BEGIN
    PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'off', true);  -- #4847 M29: stored as computed above
    INSERT INTO public.crm_records (
      pipeline, name, icp, region_id, stage, contact, channel, source, next_action, due_on,
      brand_id, place_id, followers, agreement, rate,
      contact_rule, contact_rule_reason, contact_rule_by, contact_rule_at,
      created_by, created_at, updated_by, updated_at, business_name, person_known)
    VALUES (
      p_pipeline, v_eff.name, v_clean->>'icp', (v_clean->>'region_id')::uuid, v_first,
      v_eff.contact, v_clean->>'channel', v_clean->>'source', v_clean->>'next_action',
      (v_clean->>'due_on')::date, (v_clean->>'brand_id')::uuid, (v_clean->>'place_pool_id')::uuid,
      (v_clean->>'followers')::integer, v_clean->>'agreement', v_clean->>'rate',
      v_clean->>'contact_rule',
      CASE WHEN (v_clean->>'contact_rule') IS NOT NULL THEN v_clean->>'contact_rule_reason' END,
      CASE WHEN (v_clean->>'contact_rule') IS NOT NULL THEN p_actor END,
      CASE WHEN (v_clean->>'contact_rule') IS NOT NULL THEN v_now END,
      p_actor, v_now, p_actor, v_now, v_eff.business_name, v_eff.person_known)
    RETURNING * INTO v_rec;
    PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'on', true);
  EXCEPTION WHEN unique_violation THEN
    -- Two people added the same name at the same moment: the second one gets
    -- the same "duplicate" answer.
    SELECT * INTO v_existing FROM public.crm_records c
     WHERE c.pipeline = p_pipeline AND c.name_key = v_key AND COALESCE(c.business_key, '') = v_bkey AND c.deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'try_again: Another change to the same record happened at the same moment, so nothing was saved. Send the same request again.'
        USING ERRCODE = 'PT409';
    END IF;
    RETURN jsonb_build_object('status', 'duplicate', 'reason', 'name', 'existing', public.crm_record_lite_json(v_existing));
  END;

  INSERT INTO public.crm_record_owners (record_id, owner_email, added_by, added_at)
  SELECT v_rec.id, o.e, p_actor, v_now FROM unnest(v_owners) AS o(e);

  INSERT INTO public.crm_record_identifiers (record_id, kind, platform, value, value_key, created_by, created_at)
  SELECT v_rec.id, e->>'kind', e->>'platform', e->>'value', e->>'value_key', p_actor, v_now
  FROM jsonb_array_elements(v_idents) AS e;

  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
  VALUES (v_rec.id, 'created', p_actor, p_via, 'Added to the pipeline.', v_now, v_now);

  IF v_rec.brand_id IS NOT NULL THEN
    v_moved := public.crm_apply_brand_link(v_rec.id);
  END IF;

  PERFORM public.crm_audit(p_actor, 'crm.record_create', 'crm_record', v_rec.id::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', p_pipeline, 'name', v_rec.name,
                                         'owners', to_jsonb(v_owners), 'moved_to', v_moved, 'via', p_via,
                                         'identifiers', NULLIF(jsonb_array_length(v_idents), 0),
                                         'contact_rule', v_clean->>'contact_rule')));

  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = v_rec.id;
  RETURN jsonb_build_object('status', 'created', 'record', public.crm_record_json(v_rec), 'moved_to', v_moved);
END;
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: person_known, business_name and the business line.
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
    'created_by', r.created_by, 'created_at', r.created_at, 'updated_at', r.updated_at,
    'person_known', r.person_known, 'business_name', r.business_name, 'business', public.crm_4847_business_line(r.name, r.brand_id, r.place_id, r.business_name))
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


-- Copied from the live definition (M28 state); #4847 M29: person_known, business_name and the business line.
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
    'person_known', r.person_known, 'business_name', r.business_name, 'business', public.crm_4847_business_line(r.name, r.brand_id, r.place_id, r.business_name),
    'archived', r.archived_at IS NOT NULL, 'merged_into_id', r.merged_into_id,
    'email_count', (SELECT count(DISTINCT e.message_id) FROM public.crm_email_log e WHERE e.record_id = r.id))
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: person_known, business_name and the business line (Work › Pipeline rows).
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
      'created_by', r.created_by, 'created_at', r.created_at, 'updated_at', r.updated_at,
    'person_known', r.person_known, 'business_name', r.business_name, 'business', public.crm_4847_business_line(r.name, r.brand_id, r.place_id, r.business_name))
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


-- Copied from the live definition (M28 state); #4847 M29: person_known and the business line (board cards).
CREATE OR REPLACE FUNCTION public.crm_board_list(p_pipeline text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      'person_known', c.person_known, 'business', public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name),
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
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: person_known and the business line (Next up).
CREATE OR REPLACE FUNCTION public.crm_4847_row(p_record uuid, p_pipeline text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'record_id', c.id, 'pipeline', p_pipeline, 'name', c.name, 'stage', x.stage,
    'person_known', c.person_known, 'business', public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name),
    'stage_label', public.crm_stage_def(p_pipeline, x.stage)->>'label',
    'grade', x.grade, 'grade_source', x.grade_source,
    'icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = p_pipeline AND i.is_main),
    'city', (SELECT s.name FROM public.seeding_cities s WHERE s.id = c.region_id),
    'source', c.source,
    'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', o.owner_email, 'name', public.ops_name(o.owner_email), 'main', o.is_main)
                                         ORDER BY o.is_main DESC, o.added_at)
                          FROM public.crm_record_owners o WHERE o.record_id = c.id AND COALESCE(o.pipeline, c.pipeline) = p_pipeline), '[]'::jsonb))
  FROM public.crm_records c JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = p_pipeline
  WHERE c.id = p_record
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: person_known and the business line on each row.
CREATE OR REPLACE FUNCTION public.crm_review_queue(p_batch smallint DEFAULT 1, p_show text DEFAULT 'open'::text, p_evidence text DEFAULT 'any'::text, p_offset integer DEFAULT 0, p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; v_show text := COALESCE(p_show, 'open'); v_ev text := COALESCE(p_evidence, 'any');
        v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100); v_off integer := GREATEST(COALESCE(p_offset, 0), 0);
        v_batches jsonb; v_rows jsonb; v_total integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_show NOT IN ('open','done','all') THEN
    RAISE EXCEPTION 'invalid_show: Show open, done or all.' USING ERRCODE = '22023';
  END IF;
  IF v_ev NOT IN ('any','with','none') THEN
    RAISE EXCEPTION 'invalid_evidence: Show any, with evidence or with none.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('batch', b.batch, 'label', public.crm_4847_review_batch_label(b.batch),
                                               'total', b.total, 'done', b.done) ORDER BY b.batch), '[]'::jsonb)
    INTO v_batches
    FROM (SELECT x.review_batch AS batch, count(*) AS total, count(*) FILTER (WHERE x.review_state = 'reviewed') AS done
            FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
           WHERE x.review_state IS NOT NULL AND x.review_batch IS NOT NULL AND c.deleted_at IS NULL AND c.archived_at IS NULL
           GROUP BY x.review_batch) b;

  WITH base AS (
    SELECT x.*, c.name, c.region_id, c.person_known, public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name) AS business, public.crm_4847_review_counts(x.record_id) AS counts,
           (SELECT s.position FROM public.crm_stages s WHERE s.pipeline = x.pipeline AND s.id = x.legacy_stage) AS old_pos
      FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
     WHERE x.review_batch = p_batch AND x.review_state IS NOT NULL AND c.deleted_at IS NULL AND c.archived_at IS NULL
       AND (v_show = 'all' OR (v_show = 'open' AND x.review_state = 'needs_review') OR (v_show = 'done' AND x.review_state = 'reviewed'))
  ), f AS (
    SELECT base.*, public.crm_4847_review_total(base.counts) AS n_ev FROM base
  ), g AS (
    SELECT * FROM f WHERE v_ev = 'any' OR (v_ev = 'with' AND f.n_ev > 0) OR (v_ev = 'none' AND f.n_ev = 0)
  )
  SELECT (SELECT count(*) FROM g),
         COALESCE((SELECT jsonb_agg(row ORDER BY ord) FROM (
           SELECT jsonb_build_object(
                    'record_id', g.record_id, 'pipeline', g.pipeline, 'name', g.name, 'business', g.business, 'person_known', g.person_known, 'review_state', g.review_state,
                    'old_stage', g.legacy_stage, 'old_label', public.crm_stage_def(g.pipeline, g.legacy_stage)->>'label',
                    'stage', g.stage, 'stage_label', public.crm_stage_def(g.pipeline, g.stage)->>'label',
                    'counts', g.counts, 'evidence_total', g.n_ev, 'reviewed_at', g.reviewed_at,
                    'reviewed_by', CASE WHEN g.reviewed_by IS NOT NULL THEN public.ops_name(g.reviewed_by) END,
                    'suggested', (SELECT jsonb_build_object('stage', s->>'stage', 'label', s->>'label', 'proof', s->>'proof', 'proof_rule', s->>'proof_rule')
                                    FROM public.crm_4847_review_suggest(g.record_id, g.pipeline) s)) AS row,
                  row_number() OVER (ORDER BY
                    -- Batch 1: Live, Onboarded, then Demo booked; batch 2: Replied first (they come first on the call list).
                    g.old_pos DESC NULLS LAST, (g.n_ev > 0) DESC, g.name, g.record_id) AS ord
             FROM g ORDER BY ord OFFSET v_off LIMIT v_lim) p), '[]'::jsonb)
    INTO v_total, v_rows;

  RETURN jsonb_build_object('batches', v_batches, 'batch', p_batch, 'label', public.crm_4847_review_batch_label(p_batch),
                            'show', v_show, 'evidence', v_ev, 'total', v_total, 'offset', v_off, 'limit', v_lim, 'rows', v_rows,
                            'can_confirm', v.via IS NULL, 'is_admin', public.is_admin_user());
END;
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: the venue matches a card's business too; rows carry the business line.
CREATE OR REPLACE FUNCTION public.crm_4571_demo_candidates(p_booking_id uuid, p_viewer text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH k AS (
    SELECT b.* FROM public.book_call_leads b WHERE b.id = p_booking_id AND b.audience = 'host'
  ),
  live AS (
    SELECT c.* FROM public.crm_records c WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL AND c.archived_at IS NULL
  ),
  hits AS (
    -- 1. The viewer's own outbound call, 2 hours before to 15 minutes after the booking was made.
    SELECT l.id AS record_id, 1 AS rank, 'your_call'::text AS reason,
           max(a.occurred_at) AS at,
           round(extract(epoch FROM (k.created_at - max(a.occurred_at))) / 60)::integer AS minutes_before
      FROM k
      JOIN public.crm_activity a ON a.kind = 'touch' AND a.channel = 'phone' AND a.direction = 'outbound'
                                AND a.actor_email = p_viewer
                                AND a.occurred_at BETWEEN k.created_at - interval '2 hours' AND k.created_at + interval '15 minutes'
      JOIN live l ON l.id = a.record_id
     WHERE p_viewer IS NOT NULL
     GROUP BY l.id, k.created_at
    UNION ALL
    -- 2. The booking's email is a working email on the card.
    SELECT l.id, 2, 'email', NULL, NULL
      FROM k
      JOIN public.crm_record_identifiers i ON i.kind = 'email' AND i.status = 'ok'
                                          AND i.value_key = public.crm_ident_key('email', btrim(k.email))
      JOIN live l ON l.id = i.record_id
    UNION ALL
    -- 3. The booking's phone is a working phone on the card (the duplicate check's number rule).
    SELECT l.id, 3, 'phone', NULL, NULL
      FROM k
      CROSS JOIN LATERAL public.crm_identifier_hits('hosts',
        jsonb_build_array(jsonb_build_object('kind', 'phone', 'value_key', public.crm_ident_key('phone', k.phone_e164))), NULL) h
      JOIN public.crm_record_identifiers i ON i.record_id = h.record_id AND i.kind = 'phone'
                                          AND i.value_key = h.value_key AND i.status = 'ok'
      JOIN live l ON l.id = h.record_id
     WHERE k.phone_e164 IS NOT NULL AND public.crm_ident_key('phone', k.phone_e164) IS NOT NULL
    UNION ALL
    -- 4. The venue's name is the card's name (crm_name_key).
    SELECT l.id, 4, 'venue_name', NULL, NULL
      FROM k
      JOIN live l ON public.crm_name_key(btrim(k.venue)) IN (l.name_key, l.business_key)
     WHERE NULLIF(btrim(k.venue), '') IS NOT NULL AND public.crm_name_key(btrim(k.venue)) <> ''
  ),
  best AS (
    SELECT DISTINCT ON (h.record_id) h.record_id, h.rank, h.reason, h.at, h.minutes_before
      FROM hits h
     ORDER BY h.record_id, h.rank, h.at DESC NULLS LAST
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'record_id', c.id, 'name', c.name, 'business', public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name), 'person_known', c.person_known, 'stage', c.stage, 'reason', b.reason,
           'minutes_before', b.minutes_before)
         ORDER BY b.rank, b.at DESC NULLS LAST, lower(c.name), c.id), '[]'::jsonb)
  FROM (SELECT * FROM best ORDER BY rank, at DESC NULLS LAST LIMIT 8) b
  JOIN public.crm_records c ON c.id = b.record_id
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: a host is found by its person or its business; the label is "Person · Business".
CREATE OR REPLACE FUNCTION public.ops_link_search(p_kind text, p_query text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v record; v_q text := public.ops_one_line(p_query); v_like text; v_rows jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_kind IS NULL OR p_kind NOT IN ('host','creator','brand','event','content','expected','card','call','booking') THEN
    RAISE EXCEPTION 'invalid_kind: Search for a host, creator, brand, event, content, expected event, card, call or demo booking.' USING ERRCODE = '22023';
  END IF;
  IF char_length(COALESCE(v_q, '')) < 2 THEN RETURN jsonb_build_object('kind', p_kind, 'results', '[]'::jsonb); END IF;
  v_q := left(v_q, 160);
  -- %, _ and \ are searched for as typed, never as wildcards.
  v_like := replace(replace(replace(v_q, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_');
  IF p_kind IN ('host','creator') THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'label', concat_ws(' · ', x.name, x.business), 'sub', COALESCE(public.crm_stage_def(p_kind || 's', x.stage)->>'label', x.stage)) ORDER BY x.prefix DESC, x.name, x.id), '[]'::jsonb) INTO v_rows
    FROM (SELECT c.id, c.name, c.stage, public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name) AS business,
                  (c.name ILIKE v_like || '%' ESCAPE E'\\') AS prefix FROM public.crm_records c
           WHERE c.deleted_at IS NULL AND c.pipeline = p_kind || 's'
             AND (c.name ILIKE '%' || v_like || '%' ESCAPE E'\\' OR COALESCE(c.business_name, '') ILIKE '%' || v_like || '%' ESCAPE E'\\')
           ORDER BY (c.name ILIKE v_like || '%' ESCAPE E'\\') DESC, c.name, c.id LIMIT 10) x;
  ELSIF p_kind = 'brand' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'label', x.name, 'sub', x.city) ORDER BY x.prefix DESC, x.name, x.id), '[]'::jsonb) INTO v_rows
    FROM (SELECT b.id, b.name, b.city, (b.name ILIKE v_like || '%' ESCAPE E'\\') AS prefix FROM public.brands b
           WHERE b.deleted_at IS NULL AND b.name ILIKE '%' || v_like || '%' ESCAPE E'\\'
           ORDER BY (b.name ILIKE v_like || '%' ESCAPE E'\\') DESC, b.name, b.id LIMIT 10) x;
  ELSIF p_kind = 'event' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'label', x.title,
        'sub', concat_ws(' · ', x.city, CASE WHEN x.start_at IS NOT NULL THEN to_char(x.start_at AT TIME ZONE COALESCE(NULLIF(x.timezone, ''), 'UTC'), 'FMDD Mon YYYY') END,
                         CASE WHEN public.ops_event_public(x.id) THEN 'public' ELSE 'draft' END)) ORDER BY x.start_at NULLS LAST, x.title), '[]'::jsonb) INTO v_rows
    FROM (SELECT e.id, e.title, e.city, e.timezone, public.ops_event_first_start(e.id) AS start_at FROM public.events e
           WHERE e.deleted_at IS NULL AND e.title ILIKE '%' || v_like || '%' ESCAPE E'\\' AND public.ops_event_in_scope(e.id)
           ORDER BY e.created_at DESC LIMIT 10) x;
  ELSIF p_kind = 'content' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'label', x.title, 'sub', x.stage) ORDER BY x.title, x.id), '[]'::jsonb) INTO v_rows
    FROM (SELECT i.id, i.title, i.stage FROM public.content_calendar_items i
           WHERE i.deleted_at IS NULL AND i.title ILIKE '%' || v_like || '%' ESCAPE E'\\' ORDER BY i.title, i.id LIMIT 10) x;
  ELSIF p_kind = 'expected' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'label', x.title, 'sub', to_char(x.expected_on, 'FMDD Mon YYYY')) ORDER BY x.expected_on, x.title), '[]'::jsonb) INTO v_rows
    FROM (SELECT z.id, z.title, z.expected_on FROM public.ops_expected_events z
           WHERE z.status = 'open' AND z.title ILIKE '%' || v_like || '%' ESCAPE E'\\' ORDER BY z.expected_on, z.title LIMIT 10) x;
  ELSIF p_kind = 'call' THEN
    -- #4571 W2: the latest calls (phone touches) of records whose name matches.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'label', public.ops_link_label('call', x.id),
        'sub', concat_ws(' · ', CASE x.pipeline WHEN 'hosts' THEN 'Host' ELSE 'Creator' END, COALESCE(public.crm_stage_def(x.pipeline, x.stage_at)->>'label', x.stage_at))) ORDER BY x.occurred_at DESC, x.id), '[]'::jsonb) INTO v_rows
    FROM (SELECT a.id, a.occurred_at, a.stage_at, c.pipeline FROM public.crm_activity a JOIN public.crm_records c ON c.id = a.record_id
           WHERE c.deleted_at IS NULL AND a.kind = 'touch' AND a.channel = 'phone' AND c.name ILIKE '%' || v_like || '%' ESCAPE E'\\'
           ORDER BY a.occurred_at DESC, a.id LIMIT 10) x;
  ELSIF p_kind = 'booking' THEN
    -- #4571 W2: host demo bookings by venue or booker name; no contact details.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'label', public.ops_link_label('booking', x.id), 'sub', x.status) ORDER BY x.call_at DESC, x.id), '[]'::jsonb) INTO v_rows
    FROM (SELECT b.id, b.call_at, b.status FROM public.book_call_leads b
           WHERE b.audience = 'host' AND (COALESCE(b.venue, '') ILIKE '%' || v_like || '%' ESCAPE E'\\' OR b.name ILIKE '%' || v_like || '%' ESCAPE E'\\')
           ORDER BY b.call_at DESC, b.id LIMIT 10) x;
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'label', x.title, 'sub', 'Card ' || x.number) ORDER BY x.number DESC), '[]'::jsonb) INTO v_rows
    FROM (SELECT w.id, w.title, w.number FROM public.ops_work_cards w
           WHERE w.archived_at IS NULL AND (w.title ILIKE '%' || v_like || '%' ESCAPE E'\\' OR w.number::text = v_q)
           ORDER BY w.number DESC LIMIT 10) x;
  END IF;
  RETURN jsonb_build_object('kind', p_kind, 'results', v_rows);
END;
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: find_records' q also matches the business.
CREATE OR REPLACE FUNCTION public.team_agent_records_find(p_query jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v         record;
  q         jsonb := CASE WHEN jsonb_typeof(p_query) = 'object' THEN p_query ELSE '{}'::jsonb END;
  v_lim     jsonb := public.team_agent_limits();
  v_pipe    text := q->>'pipeline';
  v_def     jsonb;
  v_q       text := btrim(COALESCE(q->>'q', ''));
  v_like    text;
  v_qe      text;
  v_qp      text;
  v_qh      text;
  v_qd      text;
  v_qf      text;
  v_rule    text := q->>'contact_rule';
  v_stages  text[];
  v_icps    text[];
  v_regions uuid[];
  v_owner   text;
  v_due     text := q->>'due';
  v_reply   boolean := COALESCE(q->'needs_reply' = 'true'::jsonb, false);
  v_notouch boolean := COALESCE(q->'no_touch' = 'true'::jsonb, false);
  v_since   timestamptz;
  v_by      text[];
  v_limit   integer;
  v_cur_at  timestamptz;
  v_cur_id  uuid;
  v_raw     text;
  v_today   date := (now() AT TIME ZONE 'UTC')::date;
  v_monday  date;
  v_ids     uuid[];
  v_total   integer;
  v_rows    jsonb;
  v_last    record;
  v_bad     text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();

  IF v_pipe IS NULL OR v_pipe NOT IN ('hosts', 'creators') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts or creators.' USING ERRCODE = '22023';
  END IF;
  v_def := public.crm_pipeline_def(v_pipe);

  IF char_length(v_q) > 160 THEN
    RAISE EXCEPTION 'invalid_arguments: "q" is too long. Search for at most 160 characters of a name.' USING ERRCODE = '22023';
  END IF;
  IF v_q <> '' THEN
    -- %, _ and \ are searched for as typed, never as wildcards.
    v_like := replace(replace(replace(v_q, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_');
    -- The same text as an email, a phone number or a handle, in its normal
    -- form; its digits when it holds at least seven; and, from three
    -- characters on, as part of an email or a handle.
    v_qe := public.crm_ident_key('email', v_q);
    v_qp := public.crm_ident_key('phone', v_q);
    v_qh := public.crm_ident_key('handle', v_q);
    v_qd := regexp_replace(v_q, '[^0-9]', '', 'g');
    IF char_length(v_qd) < 7 THEN
      v_qd := NULL;
    END IF;
    v_qf := regexp_replace(lower(v_q), '^@', '');
    IF char_length(v_qf) < 3 THEN
      v_qf := NULL;
    END IF;
  END IF;

  IF q ? 'stage' AND jsonb_typeof(q->'stage') <> 'null' THEN
    IF jsonb_typeof(q->'stage') <> 'array' OR jsonb_array_length(q->'stage') > 20 THEN
      RAISE EXCEPTION 'invalid_arguments: "stage" is missing or the wrong kind. Send a list of stage ids from get_started.' USING ERRCODE = '22023';
    END IF;
    v_stages := ARRAY(SELECT jsonb_array_elements_text(q->'stage'));
    SELECT s INTO v_bad FROM unnest(v_stages) AS s
     WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_def->'stages') d WHERE d->>'id' = s) LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION '%', format('invalid_stage: %s is not a stage of %s. Use one of: %s.', left(COALESCE(v_bad, 'nothing'), 40), v_pipe,
        (SELECT string_agg(d->>'id', ', ') FROM jsonb_array_elements(v_def->'stages') d)) USING ERRCODE = '22023';
    END IF;
  END IF;

  IF q ? 'icp' AND jsonb_typeof(q->'icp') <> 'null' THEN
    IF jsonb_typeof(q->'icp') <> 'array' OR jsonb_array_length(q->'icp') > 20 THEN
      RAISE EXCEPTION 'invalid_arguments: "icp" is missing or the wrong kind. Send a list of ICP ids from get_started.' USING ERRCODE = '22023';
    END IF;
    v_icps := ARRAY(SELECT jsonb_array_elements_text(q->'icp'));
    SELECT s INTO v_bad FROM unnest(v_icps) AS s
     WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_def->'icps') d WHERE d->>'id' = s) LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION '%', format('invalid_icp: %s is not an ICP for %s. Use one of: %s.', left(COALESCE(v_bad, 'nothing'), 40), v_pipe,
        (SELECT string_agg(d->>'id', ', ') FROM jsonb_array_elements(v_def->'icps') d)) USING ERRCODE = '22023';
    END IF;
  END IF;

  IF q ? 'region_id' AND jsonb_typeof(q->'region_id') <> 'null' THEN
    IF jsonb_typeof(q->'region_id') <> 'array' OR jsonb_array_length(q->'region_id') > 50
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(q->'region_id') e
                   WHERE jsonb_typeof(e) <> 'string'
                      OR (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      RAISE EXCEPTION 'invalid_arguments: "region_id" is missing or the wrong kind. Send a list of region ids from get_started (regions).' USING ERRCODE = '22023';
    END IF;
    v_regions := ARRAY(SELECT (jsonb_array_elements_text(q->'region_id'))::uuid);
  END IF;

  IF q ? 'owner' AND jsonb_typeof(q->'owner') <> 'null' THEN
    v_owner := lower(btrim(COALESCE(q->>'owner', '')));
    IF jsonb_typeof(q->'owner') <> 'string' OR v_owner = '' OR char_length(v_owner) > 254 THEN
      RAISE EXCEPTION 'invalid_arguments: "owner" is missing or the wrong kind. Send me, none, or a team email address from get_started (team).' USING ERRCODE = '22023';
    END IF;
    IF v_owner = 'me' THEN
      v_owner := v.actor_email;
    END IF;
  END IF;

  -- "Today" is the caller's own date when the gateway worked one out.
  IF jsonb_typeof(q->'today') = 'string' AND (q->>'today') ~ '^\d{4}-\d{2}-\d{2}$' THEN
    BEGIN
      v_today := (q->>'today')::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid_arguments: "today" is missing or the wrong kind. Send a date such as 2026-10-13.' USING ERRCODE = '22023';
    END;
  END IF;
  v_monday := date_trunc('week', v_today::timestamp)::date;

  IF v_due IS NOT NULL AND v_due NOT IN ('overdue', 'today', 'this_week', 'none') THEN
    RAISE EXCEPTION 'invalid_arguments: "due" is missing or the wrong kind. Send overdue, today, this_week or none.' USING ERRCODE = '22023';
  END IF;

  IF q ? 'contact_rule' AND jsonb_typeof(q->'contact_rule') <> 'null'
     AND (jsonb_typeof(q->'contact_rule') <> 'string'
          OR v_rule NOT IN ('any', 'none', 'do_not_contact', 'warm_intro_only')) THEN
    RAISE EXCEPTION 'invalid_arguments: "contact_rule" is missing or the wrong kind. Send any, none, do_not_contact or warm_intro_only.' USING ERRCODE = '22023';
  END IF;

  IF q ? 'updated_since' AND jsonb_typeof(q->'updated_since') <> 'null' THEN
    BEGIN
      IF jsonb_typeof(q->'updated_since') <> 'string' OR (q->>'updated_since') !~ '^\d{4}-\d{2}-\d{2}' THEN
        RAISE EXCEPTION 'bad' USING ERRCODE = '22007';
      END IF;
      v_since := (q->>'updated_since')::timestamptz;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid_arguments: "updated_since" is missing or the wrong kind. Send a time such as 2026-10-13T09:00:00Z.' USING ERRCODE = '22023';
    END;
  END IF;

  IF q ? 'count_by' AND jsonb_typeof(q->'count_by') <> 'null' THEN
    IF jsonb_typeof(q->'count_by') <> 'array' OR jsonb_array_length(q->'count_by') NOT BETWEEN 1 AND 4
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(q->'count_by') e
                   WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') NOT IN ('stage', 'icp', 'region', 'owner')) THEN
      RAISE EXCEPTION 'invalid_arguments: "count_by" is missing or the wrong kind. Send any of stage, icp, region, owner.' USING ERRCODE = '22023';
    END IF;
    v_by := ARRAY(SELECT jsonb_array_elements_text(q->'count_by'));
  END IF;

  v_limit := (v_lim->>'find_page_default')::integer;
  IF q ? 'limit' AND jsonb_typeof(q->'limit') <> 'null' THEN
    IF jsonb_typeof(q->'limit') <> 'number' OR (q->>'limit') !~ '^\d{1,3}$'
       OR (q->>'limit')::integer NOT BETWEEN 1 AND (v_lim->>'find_page_max')::integer THEN
      RAISE EXCEPTION '%', format('invalid_arguments: "limit" is missing or the wrong kind. Send a whole number from 1 to %s.', v_lim->>'find_page_max') USING ERRCODE = '22023';
    END IF;
    v_limit := (q->>'limit')::integer;
  END IF;

  IF q ? 'cursor' AND jsonb_typeof(q->'cursor') <> 'null' THEN
    BEGIN
      IF jsonb_typeof(q->'cursor') <> 'string' OR (q->>'cursor') !~ '^[A-Za-z0-9+/=]{20,200}$' THEN
        RAISE EXCEPTION 'bad' USING ERRCODE = '22007';
      END IF;
      v_raw := convert_from(decode(q->>'cursor', 'base64'), 'UTF8');
      v_cur_at := (split_part(v_raw, '|', 1) || '+00')::timestamptz;
      v_cur_id := split_part(v_raw, '|', 2)::uuid;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid_cursor: That cursor cannot be used. Send the request again without a cursor.' USING ERRCODE = '22023';
    END;
  END IF;

  -- Every record that matches, by id.
  SELECT COALESCE(array_agg(c.id), ARRAY[]::uuid[]) INTO v_ids
  FROM public.crm_records c
  WHERE c.pipeline = v_pipe AND c.deleted_at IS NULL
    AND (v_like IS NULL OR c.name ILIKE '%' || v_like || '%' ESCAPE E'\\'
         OR COALESCE(c.business_name, '') ILIKE '%' || v_like || '%' ESCAPE E'\\'
         OR EXISTS (SELECT 1 FROM public.crm_record_identifiers i
                     WHERE i.record_id = c.id
                       AND ((i.kind = 'email' AND i.value_key = v_qe)
                            OR (i.kind = 'phone' AND i.value_key = v_qp)
                            OR (i.kind = 'handle' AND i.value_key = v_qh)
                            OR (i.kind = 'phone' AND v_qd IS NOT NULL
                                AND (position(v_qd IN i.value_key) > 0
                                     OR (char_length(v_qd) >= 9 AND i.tail9 = right(v_qd, 9))))
                            OR (i.kind IN ('email', 'handle') AND v_qf IS NOT NULL
                                AND (position(v_qf IN lower(i.value_key)) > 0
                                     OR position(v_qf IN lower(i.value)) > 0)))))
    AND (v_rule IS NULL
         OR (v_rule = 'any' AND c.contact_rule IS NOT NULL)
         OR (v_rule = 'none' AND c.contact_rule IS NULL)
         OR c.contact_rule = v_rule)
    AND (v_stages IS NULL OR c.stage = ANY (v_stages))
    AND (v_icps IS NULL OR c.icp = ANY (v_icps))
    AND (v_regions IS NULL OR c.region_id = ANY (v_regions))
    AND (v_owner IS NULL
         OR (v_owner = 'none' AND NOT EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = c.id))
         OR (v_owner <> 'none' AND EXISTS (SELECT 1 FROM public.crm_record_owners o
                                            WHERE o.record_id = c.id AND o.owner_email = v_owner)))
    AND (v_due IS NULL
         OR (v_due = 'overdue' AND c.due_on < v_today)
         OR (v_due = 'today' AND c.due_on = v_today)
         OR (v_due = 'this_week' AND c.due_on BETWEEN v_monday AND v_monday + 6)
         OR (v_due = 'none' AND c.due_on IS NULL))
    AND (NOT v_reply OR COALESCE((SELECT a.direction FROM public.crm_activity a
                                   WHERE a.record_id = c.id AND a.kind = 'touch'
                                   ORDER BY a.occurred_at DESC, a.created_at DESC, a.id LIMIT 1) = 'inbound', false))
    AND (NOT v_notouch OR NOT EXISTS (SELECT 1 FROM public.crm_activity a
                                       WHERE a.record_id = c.id AND a.kind = 'touch'))
    AND (v_since IS NULL OR c.updated_at >= v_since);
  v_total := cardinality(v_ids);

  IF v_by IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(
             (jsonb_build_object('stage', g.stage, 'icp', g.icp, 'region_id', g.region_id,
                                 'region', (SELECT s.name FROM public.seeding_cities s WHERE s.id = g.region_id),
                                 'owner', g.owner)
                - ARRAY(SELECT k FROM unnest(ARRAY['stage','icp','region_id','region','owner']) AS k
                         WHERE NOT (CASE k WHEN 'region_id' THEN 'region' ELSE k END = ANY (v_by))))
             || jsonb_build_object('count', g.n)
             ORDER BY g.n DESC, g.stage NULLS LAST, g.icp NULLS LAST, g.region_id NULLS LAST, g.owner NULLS LAST), '[]'::jsonb)
      INTO v_rows
    FROM (SELECT CASE WHEN 'stage' = ANY (v_by) THEN c.stage END AS stage,
                 CASE WHEN 'icp' = ANY (v_by) THEN c.icp END AS icp,
                 CASE WHEN 'region' = ANY (v_by) THEN c.region_id END AS region_id,
                 o.owner_email AS owner,
                 count(*) AS n
            FROM public.crm_records c
            LEFT JOIN public.crm_record_owners o ON o.record_id = c.id AND 'owner' = ANY (v_by)
           WHERE c.id = ANY (v_ids)
           GROUP BY 1, 2, 3, 4) g;
    RETURN jsonb_build_object('pipeline', v_pipe, 'counts', v_rows, 'total', v_total);
  END IF;

  SELECT COALESCE(jsonb_agg(
           public.crm_record_json(x)
           || jsonb_build_object(
                'last_touch', (SELECT jsonb_build_object('at', a.occurred_at, 'channel', a.channel, 'direction', a.direction,
                                                         'by', a.actor_email, 'via', a.via, 'message_ref', a.message_ref,
                                                         'text', left(a.body, 280))
                                 FROM public.crm_activity a
                                WHERE a.record_id = x.id AND a.kind = 'touch'
                                ORDER BY a.occurred_at DESC, a.created_at DESC, a.id LIMIT 1),
                'last_reply', (SELECT jsonb_build_object('at', a.occurred_at, 'channel', a.channel, 'direction', a.direction,
                                                         'by', a.actor_email, 'via', a.via, 'message_ref', a.message_ref,
                                                         'text', left(a.body, 280))
                                 FROM public.crm_activity a
                                WHERE a.record_id = x.id AND a.kind = 'touch' AND a.direction = 'inbound'
                                ORDER BY a.occurred_at DESC, a.created_at DESC, a.id LIMIT 1))
           ORDER BY x.updated_at DESC, x.id DESC), '[]'::jsonb)
    INTO v_rows
  FROM (SELECT c.* FROM public.crm_records c
         WHERE c.id = ANY (v_ids)
           AND (v_cur_at IS NULL OR (c.updated_at, c.id) < (v_cur_at, v_cur_id))
         ORDER BY c.updated_at DESC, c.id DESC
         LIMIT v_limit) x;

  -- The cursor names the last row of this page, when more rows follow it.
  SELECT c.updated_at, c.id INTO v_last
  FROM public.crm_records c
  WHERE c.id = ((v_rows -> (jsonb_array_length(v_rows) - 1)) ->> 'id')::uuid;
  IF FOUND AND EXISTS (SELECT 1 FROM public.crm_records c
                        WHERE c.id = ANY (v_ids) AND (c.updated_at, c.id) < (v_last.updated_at, v_last.id)) THEN
    v_raw := translate(encode(convert_to(
               to_char(v_last.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || v_last.id::text,
               'UTF8'), 'base64'), E'\n', '');
  ELSE
    v_raw := NULL;
  END IF;

  RETURN jsonb_build_object('pipeline', v_pipe, 'records', v_rows, 'next_cursor', v_raw, 'total', v_total);
END;
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: a card whose business is the brand's name counts as a same-name card.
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
  -- #4847 M27: a brand linked to a host card as an extra brand has a card too.
  IF EXISTS (SELECT 1 FROM public.crm_records h WHERE h.brand_id = b.id AND h.pipeline = 'hosts' AND h.deleted_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.crm_record_links l JOIN public.crm_records h ON h.id = l.record_id
                 WHERE l.kind = 'brand' AND l.brand_id = b.id AND l.removed_at IS NULL
                   AND h.pipeline = 'hosts' AND h.deleted_at IS NULL) THEN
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
    -- #4847 M27: a card that already has a brand gets this one as another brand (extra true).
    IF v_rec.id IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'link', 'brand', v_brand, 'matched', v_kind, 'match_kind', v_match,
        'extra', v_rec.brand_id IS NOT NULL,
        'record', jsonb_build_object('id', v_rec.id, 'name', v_rec.name, 'stage', v_rec.stage));
    END IF;
  END IF;

  -- #3980 W4 rework: a host card's name holds at most 160 characters, so the
  -- new card takes the brand's first 160, and the same-name check reads
  -- exactly that name.
  v_name_key := public.crm_name_key(btrim(left(btrim(b.name), 160)));
  IF jsonb_array_length(v_hits) = 0 AND cardinality(v_exact) = 0
     AND NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL
                        AND v_name_key IN (c.name_key, c.business_key)) THEN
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
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: a beta lead's brand name matches a card's business too.
CREATE OR REPLACE FUNCTION public.crm_home_summary(p_today date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v         record;
  v_utc     date := (now() AT TIME ZONE 'UTC')::date;
  v_today   date;
  v_month   date;
  v_new     bigint;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_today := CASE WHEN p_today BETWEEN v_utc - 1 AND v_utc + 1 THEN p_today ELSE v_utc END;
  v_month := date_trunc('month', v_utc::timestamp)::date;
  IF COALESCE(public.admin_team_can('beta_leads'), false) THEN
    SELECT count(*) INTO v_new
    FROM public.beta_access_leads l
    WHERE NOT EXISTS (
      SELECT 1 FROM public.crm_records r
       WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL
         AND (r.beta_lead_id = l.id OR public.crm_name_key(l.brand_name) IN (r.name_key, r.business_key)));
  END IF;
  RETURN jsonb_build_object(
    'me', jsonb_build_object(
      'email', v.actor_email,
      'display_name', public.crm_display_name(v.actor_email),
      'role', public.admin_team_role()),
    'today', v_today,
    'month_start', v_month,
    'can_set_targets', public.is_admin_user(),
    'stages', public.crm_stage_counts_json(),
    'due', jsonb_build_object(
      'mine', public.crm_due_json(v.actor_email, v_today, 50),
      'team', public.crm_due_json(NULL, v_today, 0)),
    'targets', public.crm_targets_json(v_month),
    'beta_leads_new', v_new);
END;
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: a beta lead's brand name matches a card's business too.
CREATE OR REPLACE FUNCTION public.crm_team_summary(p_today date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v        record;
  v_utc    date := (now() AT TIME ZONE 'UTC')::date;
  v_today  date;
  v_month  date;
  v_week   timestamptz;
  v_new    bigint;
  v_people jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden: Only an owner or admin can open the team dashboard.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.crm_ctx();
  v_today := CASE WHEN p_today BETWEEN v_utc - 1 AND v_utc + 1 THEN p_today ELSE v_utc END;
  v_month := date_trunc('month', v_utc::timestamp)::date;
  v_week  := date_trunc('week', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

  SELECT count(*) INTO v_new
  FROM public.beta_access_leads l
  WHERE NOT EXISTS (
    SELECT 1 FROM public.crm_records r
     WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL
       AND (r.beta_lead_id = l.id OR public.crm_name_key(l.brand_name) IN (r.name_key, r.business_key)));

  -- Every teammate, then anyone else who logged something this week (so no
  -- logged activity is hidden). The system is not a person.
  WITH people AS (
    SELECT d.email, d.role, d.status, 0 AS grp, (d.role = 'owner') AS is_owner
    FROM public.admin_team_directory() d
    UNION ALL
    SELECT DISTINCT a.actor_email, NULL::text, 'former'::text, 1, false
    FROM public.crm_activity a
    WHERE a.actor_email IS NOT NULL
      AND a.created_at >= v_week
      AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = a.actor_email)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'email', p.email,
           'display_name', public.crm_display_name(p.email),
           'role', p.role,
           'status', p.status,
           'touches', (SELECT count(*) FROM public.crm_activity a
                        WHERE a.actor_email = p.email AND a.kind = 'touch' AND a.created_at >= v_week),
           'touches_by', jsonb_build_object(
             'person', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'touch' AND a.created_at >= v_week AND a.via IS NULL),
             'claude', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'touch' AND a.created_at >= v_week AND a.via = 'claude'),
             'codex', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'touch' AND a.created_at >= v_week AND a.via = 'codex')),
           'stage_moves', (SELECT count(*) FROM public.crm_activity a
                            WHERE a.actor_email = p.email AND a.kind = 'stage_move' AND a.created_at >= v_week),
           'stage_moves_by', jsonb_build_object(
             'person', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'stage_move' AND a.created_at >= v_week AND a.via IS NULL),
             'claude', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'stage_move' AND a.created_at >= v_week AND a.via = 'claude'),
             'codex', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'stage_move' AND a.created_at >= v_week AND a.via = 'codex')),
           'added', (SELECT count(*) FROM public.crm_activity a
                      WHERE a.actor_email = p.email AND a.kind = 'created' AND a.created_at >= v_week),
           'added_by', jsonb_build_object(
             'person', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'created' AND a.created_at >= v_week AND a.via IS NULL),
             'claude', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'created' AND a.created_at >= v_week AND a.via = 'claude'),
             'codex', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'created' AND a.created_at >= v_week AND a.via = 'codex')),
           'overdue', (SELECT count(*) FROM public.crm_records r
                        JOIN public.crm_record_owners o ON o.record_id = r.id AND o.owner_email = p.email
                       WHERE r.deleted_at IS NULL AND r.due_on < v_today
                         AND NOT COALESCE((public.crm_stage_def(r.pipeline, r.stage)->>'terminal')::boolean, false)),
           'due_today', (SELECT count(*) FROM public.crm_records r
                          JOIN public.crm_record_owners o ON o.record_id = r.id AND o.owner_email = p.email
                         WHERE r.deleted_at IS NULL AND r.due_on = v_today
                           AND NOT COALESCE((public.crm_stage_def(r.pipeline, r.stage)->>'terminal')::boolean, false)))
         ORDER BY p.grp, p.is_owner DESC, p.email), '[]'::jsonb)
    INTO v_people
  FROM people p;

  RETURN jsonb_build_object(
    'me', jsonb_build_object(
      'email', v.actor_email,
      'display_name', public.crm_display_name(v.actor_email),
      'role', public.admin_team_role()),
    'today', v_today,
    'month_start', v_month,
    'week_start', v_week,
    'stages', public.crm_stage_counts_json(),
    'due', public.crm_due_json(NULL, v_today, 200),
    'by_person', v_people,
    'targets', public.crm_targets_json(v_month),
    'beta_leads_new', v_new);
END;
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: a beta lead's brand name matches a card's business too.
CREATE OR REPLACE FUNCTION public.crm_beta_leads_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v       record;
  v_total bigint;
  v_new   bigint;
  v_rows  jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF NOT COALESCE(public.admin_team_can('beta_leads'), false) THEN
    RAISE EXCEPTION 'forbidden: Your account cannot open Beta leads. Ask the owner to give you team access.' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_total FROM public.beta_access_leads;
  SELECT count(*) INTO v_new
  FROM public.beta_access_leads l
  WHERE NOT EXISTS (
    SELECT 1 FROM public.crm_records r
     WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL
       AND (r.beta_lead_id = l.id OR public.crm_name_key(l.brand_name) IN (r.name_key, r.business_key)));

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', x.id, 'created_at', x.created_at, 'brand_types', to_jsonb(x.brand_type),
           'brand_name', x.brand_name, 'contact_name', x.contact_name, 'email', x.email,
           'city', x.city, 'source', x.source,
           'suggested', jsonb_build_object(
             'icp', x.icp->>'icp',
             'icp_label', (SELECT i->>'label' FROM jsonb_array_elements(public.crm_pipeline_def('hosts')->'icps') i
                            WHERE i->>'id' = x.icp->>'icp'),
             'icp_note', x.icp->>'note',
             'region_id', x.region->>'region_id',
             'region_name', (SELECT c.name FROM public.seeding_cities c WHERE c.id = (x.region->>'region_id')::uuid),
             'region_note', x.region->>'note'),
           'host', COALESCE(
             (SELECT jsonb_build_object('id', r.id, 'name', r.name, 'stage', r.stage, 'linked', true)
                FROM public.crm_records r
               WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL AND r.beta_lead_id = x.id),
             (SELECT jsonb_build_object('id', r.id, 'name', r.name, 'stage', r.stage, 'linked', false)
                FROM public.crm_records r
               WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL
                 AND public.crm_name_key(x.brand_name) IN (r.name_key, r.business_key))))
         ORDER BY x.created_at DESC, x.id), '[]'::jsonb)
    INTO v_rows
  FROM (SELECT l.id, l.created_at, l.brand_type, l.brand_name, l.contact_name, l.email, l.city, l.source,
               public.crm_beta_icp(l.brand_type) AS icp,
               public.crm_city_region(l.city) AS region
          FROM public.beta_access_leads l
         ORDER BY l.created_at DESC, l.id
         LIMIT 1000) x;

  RETURN jsonb_build_object('leads', v_rows, 'total', v_total, 'new_count', v_new, 'truncated', v_total > 1000);
END;
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: a lead's or booking's business matches a card's business too.
CREATE OR REPLACE FUNCTION public.admin_inbound_leads(p_show_test boolean DEFAULT false, p_limit integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tools boolean;
  v_beta  boolean;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 1000);
  v_out   jsonb;
BEGIN
  IF NOT (public.is_admin_user() OR COALESCE(public.admin_team_can('beta_leads'), false)) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  -- Each half only to whoever could open its old page; bookings go with beta.
  v_tools := public.is_admin_user();
  v_beta  := v_tools OR COALESCE(public.admin_team_can('beta_leads'), false);

  WITH leads AS MATERIALIZED (
    SELECT b.id, 'beta'::text AS source, b.created_at, NULLIF(btrim(b.brand_name), '') AS business,
           NULLIF(btrim(b.city), '') AS city, NULL::text AS tool,
           (NULLIF(btrim(b.email), '') IS NOT NULL) AS has_email,
           public.inbound_lead_is_test(b.email, b.brand_name) AS is_test,
           COALESCE(
             (SELECT jsonb_build_object('id', r.id, 'name', r.name, 'stage', r.stage)
                FROM public.crm_records r
               WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL AND r.beta_lead_id = b.id LIMIT 1),
             (SELECT jsonb_build_object('id', r.id, 'name', r.name, 'stage', r.stage)
                FROM public.crm_records r
               WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL
                 AND public.crm_name_key(b.brand_name) IN (r.name_key, r.business_key) LIMIT 1)) AS host,
           NULL::jsonb AS booking
      FROM public.beta_access_leads b
     WHERE v_beta
    UNION ALL
    SELECT l.id, 'tool', l.created_at, NULLIF(btrim(l.input ->> 'name'), ''),
           NULLIF(btrim(l.input ->> 'city'), ''), l.tool,
           (NULLIF(btrim(l.email), '') IS NOT NULL),
           public.inbound_lead_is_test(l.email, l.input ->> 'name'),
           CASE WHEN NULLIF(btrim(l.input ->> 'name'), '') IS NULL THEN NULL ELSE
             (SELECT jsonb_build_object('id', r.id, 'name', r.name, 'stage', r.stage)
                FROM public.crm_records r
               WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL
                 AND public.crm_name_key(l.input ->> 'name') IN (r.name_key, r.business_key) LIMIT 1) END,
           NULL::jsonb
      FROM public.tool_leads l
     WHERE v_tools AND l.lane = 'web'
    UNION ALL
    SELECT k.id, 'book_a_call', k.created_at, COALESCE(NULLIF(btrim(k.venue), ''), btrim(k.name)),
           NULLIF(btrim(k.city), ''), NULL::text,
           true,
           public.inbound_lead_is_test(k.email, COALESCE(NULLIF(btrim(k.venue), ''), k.name)),
           -- Only a Host call can already be a host card; a Creator or Local is not a host.
           CASE WHEN k.audience <> 'host' THEN NULL ELSE
           (SELECT jsonb_build_object('id', r.id, 'name', r.name, 'stage', r.stage)
              FROM public.crm_records r
             WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL
               AND public.crm_name_key(COALESCE(NULLIF(btrim(k.venue), ''), k.name)) IN (r.name_key, r.business_key) LIMIT 1) END,
           jsonb_build_object(
             'audience', k.audience,
             'icp', k.icp,
             'city', k.city,
             'creator_makes', k.creator_makes,
             'work_url', k.work_url,
             'first_place', k.first_place,
             'social_platform', k.social_platform,
             'social_handle', k.social_handle,
             'social_url', k.social_url,
             'website', k.website,
             'call_at', k.call_at,
             'status', k.status,
             'status_changed_at', k.status_changed_at,
             'original_call_at', k.original_call_at,
             'booker_time_zone', k.booker_time_zone,
             'meet_url', k.meet_url,
             'source', k.source)
      FROM public.book_call_leads k
     WHERE v_beta
  ), real AS (
    SELECT * FROM leads WHERE NOT is_test
  )
  SELECT jsonb_build_object(
    'can_see', jsonb_build_object('beta', v_beta, 'tools', v_tools, 'book_a_call', v_beta),
    'summary', jsonb_build_object(
      'total', (SELECT count(*) FROM real),
      'beta', (SELECT count(*) FROM real WHERE source = 'beta'),
      'tools', (SELECT count(*) FROM real WHERE source = 'tool'),
      'book_a_call', (SELECT count(*) FROM real WHERE source = 'book_a_call'),
      'with_email', (SELECT count(*) FROM real WHERE has_email),
      'in_hosts', (SELECT count(*) FROM real WHERE host IS NOT NULL),
      'last_30_days', (SELECT count(*) FROM real WHERE created_at >= now() - interval '30 days'),
      'last_lead_at', (SELECT max(created_at) FROM real),
      'test_hidden', (SELECT count(*) FROM leads WHERE is_test)),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', x.id, 'source', x.source, 'created_at', x.created_at, 'business', x.business,
        'city', x.city, 'tool', x.tool, 'has_email', x.has_email, 'is_test', x.is_test, 'host', x.host,
        'booking', x.booking)
        ORDER BY x.created_at DESC, x.id)
      FROM (SELECT * FROM leads WHERE p_show_test OR NOT is_test
             ORDER BY created_at DESC, id LIMIT v_limit) x), '[]'::jsonb),
    'truncated', (SELECT count(*) FROM leads WHERE p_show_test OR NOT is_test) > v_limit,
    'as_of', now()
  ) INTO v_out;

  RETURN v_out;
END;
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: an automation's card name stays the business; the person is the contact.
CREATE OR REPLACE FUNCTION public.automation_4847_card(p_record uuid, p_pipeline text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    -- #4847 M29: on a host card the title is the person; an automation's "card name" stays the business it talks
    -- about (the business line, else the title), and the person is the contact.
    'id', c.id,
    'name', CASE WHEN c.pipeline = 'hosts' THEN COALESCE(public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name), c.name) ELSE c.name END,
    'contact', CASE WHEN c.pipeline = 'hosts' AND c.person_known THEN c.name ELSE NULLIF(btrim(COALESCE(c.contact, '')), '') END,
    'person_known', c.person_known,
    'pipeline', COALESCE(p_pipeline, c.pipeline),
    'label', CASE COALESCE(p_pipeline, c.pipeline) WHEN 'creators' THEN 'creator' ELSE 'host' END,
    'email', (SELECT i.value FROM public.crm_record_identifiers i
               WHERE i.record_id = c.id AND i.kind = 'email' AND i.status = 'ok' ORDER BY i.created_at, i.id LIMIT 1),
    'city', (SELECT s.name FROM public.seeding_cities s WHERE s.id = c.region_id),
    'country', public.crm_4847_card_country(c.id),
    'zone', public.crm_4847_card_zone(c.id),
    'icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = COALESCE(p_pipeline, c.pipeline) AND i.is_main),
    'grade', x.grade, 'stage', x.stage, 'parked', x.parked_until IS NOT NULL,
    'paused_until', x.sequences_paused_until,
    'owner_email', o.owner_email,
    'owner_name', CASE WHEN o.owner_email IS NOT NULL THEN public.ops_name(o.owner_email) END,
    'consent', EXISTS (SELECT 1 FROM public.form_submissions s WHERE s.crm_record_id = c.id AND s.marketing_consent AND NOT s.is_test)
               OR EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                           WHERE d.record_id = c.id AND k.marketing_consent))
    FROM public.crm_records c
    LEFT JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = COALESCE(p_pipeline, c.pipeline)
    LEFT JOIN LATERAL (SELECT ow.owner_email FROM public.crm_record_owners ow
                        WHERE ow.record_id = c.id AND COALESCE(ow.pipeline, c.pipeline) = COALESCE(p_pipeline, c.pipeline) AND ow.is_main
                        LIMIT 1) o ON true
   WHERE c.id = p_record AND c.deleted_at IS NULL
$function$
;


-- Copied from the live definition (M28 state); #4847 M29: the same-name check is the person and the business together.
CREATE OR REPLACE FUNCTION public.crm_record_restore(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v       record;
  v_rec   public.crm_records;
  v_other public.crm_records;
  v_label text;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden: Only an owner or admin can restore a deleted record.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record does not exist.' USING ERRCODE = 'P0002';
  END IF;
  IF v_rec.deleted_at IS NULL THEN
    RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', false);
  END IF;

  v_label := public.crm_pipeline_def(v_rec.pipeline)->>'label';
  SELECT * INTO v_other FROM public.crm_records c
   WHERE c.pipeline = v_rec.pipeline AND c.deleted_at IS NULL AND c.name_key = v_rec.name_key AND COALESCE(c.business_key, '') = COALESCE(v_rec.business_key, '');
  IF FOUND THEN
    RAISE EXCEPTION '%', format('duplicate_name: "%s" is already in %s. Open it instead.', v_other.name, v_label)
      USING ERRCODE = '22023', DETAIL = v_other.id::text;
  END IF;

  BEGIN
    UPDATE public.crm_records
       SET deleted_at = NULL, deleted_by = NULL, updated_by = v.actor_email, updated_at = clock_timestamp()
     WHERE id = v_rec.id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION '%', format('duplicate_name: "%s" is already in %s, or its beta lead was added again. Open the existing record instead.', v_rec.name, v_label)
      USING ERRCODE = '22023';
  END;
  PERFORM public.crm_audit(v.actor_email, 'crm.record_restore', 'crm_record', v_rec.id::text,
    jsonb_strip_nulls(jsonb_build_object('name', v_rec.name, 'pipeline', v_rec.pipeline, 'via', v.via)));

  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id;
  RETURN jsonb_build_object('record', public.crm_record_json(v_rec), 'changed', true);
END;
$function$
;


-- Copied from the live definition (20271016003802 lineage); #4847 M29: a card is found by its person or its business.
-- "exact" is the card whose person (first) or business has that name; the rest with that name, and close names,
-- are "similar".
CREATE OR REPLACE FUNCTION public.crm_duplicate_check(p_pipeline text, p_name text, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v       record;
  v_key   text;
  v_exact public.crm_records;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_pipeline IS NULL OR p_pipeline NOT IN ('hosts', 'creators') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts or creators.' USING ERRCODE = '22023';
  END IF;
  v_key := public.crm_name_key(regexp_replace(btrim(COALESCE(p_name, '')), '\s+', ' ', 'g'));
  IF v_key IS NULL OR v_key = '' THEN
    RETURN jsonb_build_object('exact', NULL, 'similar', '[]'::jsonb);
  END IF;
  SELECT c.* INTO v_exact FROM public.crm_records c
   WHERE c.pipeline = p_pipeline AND c.deleted_at IS NULL AND (c.name_key = v_key OR c.business_key = v_key)
     AND (p_exclude IS NULL OR c.id <> p_exclude)
   ORDER BY (c.name_key = v_key) DESC, c.updated_at DESC, c.id
   LIMIT 1;
  RETURN jsonb_build_object(
    'exact', CASE WHEN v_exact.id IS NOT NULL THEN public.crm_record_lite_json(v_exact) END,
    'similar', COALESCE((
      SELECT jsonb_agg(public.crm_record_lite_json(s) ORDER BY s.name, s.id)
      FROM (SELECT c.* FROM public.crm_records c
             WHERE c.pipeline = p_pipeline AND c.deleted_at IS NULL
               AND c.id IS DISTINCT FROM v_exact.id
               AND (p_exclude IS NULL OR c.id <> p_exclude)
               AND (c.name_key = v_key OR c.business_key = v_key
                    OR (char_length(v_key) >= 3 AND char_length(c.name_key) >= 3
                        AND (position(v_key IN c.name_key) > 0 OR position(c.name_key IN v_key) > 0))
                    OR (char_length(v_key) >= 3 AND char_length(COALESCE(c.business_key, '')) >= 3
                        AND (position(v_key IN c.business_key) > 0 OR position(c.business_key IN v_key) > 0)))
             ORDER BY c.name, c.id
             LIMIT 8) s), '[]'::jsonb));
END;
$function$
;

-- ───────────────────────────── the Review batch ─────────────────────────────
CREATE FUNCTION public.crm_4847_person_review_row(p public.crm_person_reviews) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'record_id', c.id, 'name', c.name, 'person_known', c.person_known,
    'business', public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name),
    'business_name', c.business_name,
    'stage', c.stage, 'stage_label', public.crm_stage_def('hosts', c.stage)->>'label',
    'kind', p.kind, 'old_name', p.old_name, 'contact_was', p.contact_was, 'state', p.state,
    'reviewed_at', p.reviewed_at,
    'reviewed_by', CASE WHEN p.reviewed_by IS NOT NULL THEN public.ops_name(p.reviewed_by) END)
    FROM public.crm_records c WHERE c.id = p.record_id
$$;
REVOKE ALL ON FUNCTION public.crm_4847_person_review_row(public.crm_person_reviews) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_person_review_row(public.crm_person_reviews) TO service_role;

-- The batch "Host cards are people now": done of total (read live), and a page of rows.
CREATE FUNCTION public.crm_person_review_queue(p_show text DEFAULT 'open', p_offset integer DEFAULT 0, p_limit integer DEFAULT 25)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_show text := COALESCE(p_show, 'open'); v_off integer := GREATEST(COALESCE(p_offset, 0), 0);
        v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100); v_total integer; v_done integer; v_n integer; v_rows jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_show NOT IN ('open', 'done', 'all') THEN
    RAISE EXCEPTION 'invalid_show: Use open, done or all.' USING ERRCODE = '22023';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE p.state <> 'needs_review') INTO v_total, v_done
    FROM public.crm_person_reviews p JOIN public.crm_records c ON c.id = p.record_id
   WHERE c.deleted_at IS NULL AND c.archived_at IS NULL;
  SELECT count(*), COALESCE(jsonb_agg(x.j ORDER BY x.ord) FILTER (WHERE x.ord > v_off AND x.ord <= v_off + v_lim), '[]'::jsonb)
    INTO v_n, v_rows
    FROM (SELECT public.crm_4847_person_review_row(p) AS j,
                 row_number() OVER (ORDER BY (p.state = 'needs_review') DESC, (p.kind = 'unclear') DESC, lower(p.old_name), p.record_id) AS ord
            FROM public.crm_person_reviews p JOIN public.crm_records c ON c.id = p.record_id
           WHERE c.deleted_at IS NULL AND c.archived_at IS NULL
             AND (v_show = 'all' OR (v_show = 'open' AND p.state = 'needs_review') OR (v_show = 'done' AND p.state <> 'needs_review'))) x;
  RETURN jsonb_build_object('batch', 'people', 'label', 'Host cards are people now', 'total', v_total, 'done', v_done,
                            'show', v_show, 'count', v_n, 'offset', v_off, 'limit', v_lim, 'rows', v_rows,
                            'can_confirm', v.via IS NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_person_review_queue(text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_person_review_queue(text, integer, integer) TO authenticated, service_role;

-- Confirm: the card stays as it is. Up to 25 at once (a page).
CREATE FUNCTION public.crm_person_review_confirm(p_records uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_n integer;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF p_records IS NULL OR cardinality(p_records) NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION 'invalid_records: Confirm 1 to 25 cards at a time.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_person_reviews p SET state = 'confirmed', reviewed_by = v.actor_email, reviewed_at = clock_timestamp()
   WHERE p.record_id = ANY (p_records) AND p.state = 'needs_review';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN
    PERFORM public.crm_audit(v.actor_email, 'crm.person_review_confirm', 'crm_record', NULL,
      jsonb_build_object('records', to_jsonb(p_records), 'confirmed', v_n));
  END IF;
  RETURN jsonb_build_object('confirmed', v_n);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_person_review_confirm(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_person_review_confirm(uuid[]) TO authenticated, service_role;

-- Fix: type the person (p_person), or NULL for "contact not known yet". The card's History says what changed.
CREATE FUNCTION public.crm_person_review_fix(p_record uuid, p_person text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; p public.crm_person_reviews; v_res jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  SELECT * INTO p FROM public.crm_person_reviews x WHERE x.record_id = p_record FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_in_review: This card is not in the batch.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.ops_claim_assert('crm_record', p_record, v.actor_email, NULL);
  v_res := public.crm_4847_set_person_core(p_record,
    jsonb_build_object('person', NULLIF(btrim(COALESCE(p_person, '')), ''))
      || CASE WHEN NULLIF(btrim(COALESCE(p_person, '')), '') IS NULL
                   AND (SELECT c.business_name FROM public.crm_records c WHERE c.id = p_record) IS NULL
              THEN jsonb_build_object('business_name', p.old_name) ELSE '{}'::jsonb END,
    v.actor_email, NULL);
  UPDATE public.crm_person_reviews x SET state = 'fixed', reviewed_by = v.actor_email, reviewed_at = clock_timestamp()
   WHERE x.record_id = p_record;
  SELECT * INTO p FROM public.crm_person_reviews x WHERE x.record_id = p_record;
  RETURN jsonb_build_object('row', public.crm_4847_person_review_row(p), 'changed', v_res->'changed');
END;
$$;
REVOKE ALL ON FUNCTION public.crm_person_review_fix(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_person_review_fix(uuid, text) TO authenticated, service_role;

-- ───────────────────────────── convert today's host cards ─────────────────────────────
-- Run once, by this migration (p_only NULL: every host card). p_only limits it to the given cards (the suite's
-- fixtures). Service role only. Returns the counts.
CREATE FUNCTION public.crm_4847_person_cards_convert(p_only uuid[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_counts jsonb; v_n integer;
BEGIN
  PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'off', true);
  CREATE TEMP TABLE IF NOT EXISTS m29_conv (id uuid PRIMARY KEY, old_name text, contact text, person text, active boolean, kind text) ON COMMIT DROP;
  TRUNCATE m29_conv;
  INSERT INTO m29_conv (id, old_name, contact, person, active)
  SELECT c.id, c.name, c.contact, public.crm_4847_person_name(c.contact), c.archived_at IS NULL
    FROM public.crm_records c
   WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL AND (p_only IS NULL OR c.id = ANY (p_only));
  UPDATE m29_conv SET kind = CASE
    WHEN person IS NOT NULL AND public.crm_name_key(person) <> public.crm_name_key(old_name) THEN 'renamed'
    WHEN person IS NOT NULL THEN 'same'
    WHEN NULLIF(btrim(COALESCE(contact, '')), '') IS NOT NULL THEN 'unclear'
    ELSE 'none' END
   WHERE true;  -- every row; pg-safeupdate refuses an UPDATE without WHERE (#4573)

  -- Renamed: the person is the title, the old title the business. Names were unique per pipeline before, so the
  -- person and the old title together are unique too.
  UPDATE public.crm_records c SET name = m.person, contact = m.person, business_name = m.old_name, person_known = true
    FROM m29_conv m WHERE m.id = c.id AND m.kind = 'renamed';
  -- Nobody usable named: a "contact not known yet" card, titled by its business (the title it had).
  UPDATE public.crm_records c SET business_name = m.old_name, person_known = false
    FROM m29_conv m WHERE m.id = c.id AND m.kind IN ('unclear', 'none');

  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  SELECT m.id, 'note', 'system@usemingla.com', 'data_move', left(format('Renamed to the person: was %s.', m.old_name), 4000),
         clock_timestamp(), clock_timestamp(), 'hosts'
    FROM m29_conv m WHERE m.kind = 'renamed';

  INSERT INTO public.crm_person_reviews (record_id, kind, old_name, contact_was)
  SELECT m.id, m.kind, m.old_name, m.contact FROM m29_conv m WHERE m.kind IN ('renamed', 'unclear') AND m.active
  ON CONFLICT (record_id) DO NOTHING;

  SELECT jsonb_build_object('renamed', count(*) FILTER (WHERE kind = 'renamed'), 'same', count(*) FILTER (WHERE kind = 'same'),
                            'unclear', count(*) FILTER (WHERE kind = 'unclear'), 'not_known', count(*) FILTER (WHERE kind = 'none')),
         count(*) FILTER (WHERE kind <> 'same')
    INTO v_counts, v_n FROM m29_conv;
  IF v_n > 0 THEN
    PERFORM public.crm_audit('system', 'crm.person_cards_convert', 'crm_records', 'hosts', v_counts || jsonb_build_object('issue', '#4847 M29'));
  END IF;
  PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'on', true);
  RETURN v_counts;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_person_cards_convert(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_person_cards_convert(uuid[]) TO service_role;

DO $$ BEGIN PERFORM public.crm_4847_person_cards_convert(NULL); END $$;

-- ───────────────────────────── self-check ─────────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_records c WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL
              AND NOT c.person_known AND c.business_name IS NULL) THEN
    RAISE EXCEPTION 'issue 4847 M29 self-check: a "contact not known yet" card has no business';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_person_reviews p JOIN public.crm_records c ON c.id = p.record_id
              WHERE p.kind = 'renamed' AND (c.business_name IS DISTINCT FROM p.old_name OR NOT c.person_known
                                            OR NOT EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = c.id AND a.via = 'data_move'
                                                             AND a.body = left(format('Renamed to the person: was %s.', p.old_name), 4000)))) THEN
    RAISE EXCEPTION 'issue 4847 M29 self-check: a renamed card does not carry its old title as its business, or has no History line';
  END IF;
  IF has_function_privilege('anon', 'public.crm_record_set_person(uuid, jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.crm_person_review_fix(uuid, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.crm_4847_record_update_fields(uuid, jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.crm_4847_person_cards_convert(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'issue 4847 M29 self-check: a person-card function is open to the wrong role';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.crm_record_update(uuid, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'issue 4847 M29 self-check: crm_record_update lost its grant';
  END IF;
END;
$$;

-- Seth 13 Dec: possible duplicates by similar name were flooded by labels standing in for a person (161 cards
-- named "Abuja", campuses, import lists): 20,309 host pairs. Now that a card has a business (business_key), the
-- name rule matches a label card on its business, needs 5 letters before "one name inside the other" counts, and
-- never pairs two people at two different businesses. Grants are kept (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION public.crm_duplicate_candidates(p_pipeline text, p_record uuid DEFAULT NULL)
RETURNS TABLE (a_id uuid, b_id uuid, reason text, rank integer, detail text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH live AS (
    SELECT c.id, c.name_key, NULLIF(c.business_key, '') AS business_key FROM public.crm_records c
     WHERE c.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.archived_at IS NULL
  ),
  -- Seth 13 Dec: a "name" five or more live cards share is a label (a city like Abuja, a campus, an import list),
  -- not a person; such a card is matched on its business instead, or not at all.
  shared AS (
    SELECT l.name_key FROM live l WHERE l.name_key IS NOT NULL GROUP BY l.name_key HAVING count(*) >= 5
  ),
  keyed AS (
    SELECT l.id, l.business_key,
           CASE WHEN l.name_key IS NULL OR l.name_key LIKE 'lagosicplist%' OR EXISTS (SELECT 1 FROM shared s WHERE s.name_key = l.name_key)
                THEN l.business_key ELSE l.name_key END AS k
      FROM live l
  ),
  by_ident AS (
    SELECT LEAST(a.record_id, b.record_id) AS a_id, GREATEST(a.record_id, b.record_id) AS b_id,
           'shared_' || a.kind AS reason, 1 AS rank, NULL::text AS detail
      FROM public.crm_record_identifiers a
      JOIN public.crm_record_identifiers b ON b.kind = a.kind AND b.value_key = a.value_key AND b.record_id <> a.record_id
      JOIN live la ON la.id = a.record_id
      JOIN live lb ON lb.id = b.record_id
     WHERE a.status = 'ok' AND b.status = 'ok' AND (p_record IS NULL OR a.record_id = p_record)
  ),
  acct AS MATERIALIZED (
    SELECT x.record_id, x.user_id FROM public.crm_identifier_accounts(p_pipeline, p_record) x
  ),
  by_account AS (
    SELECT LEAST(a.record_id, b.record_id), GREATEST(a.record_id, b.record_id), 'same_account', 2, NULL::text
      FROM acct a JOIN acct b ON b.user_id = a.user_id AND b.record_id <> a.record_id
     WHERE p_record IS NULL OR a.record_id = p_record
  ),
  -- Similar: the same key, or one inside the other when the shorter has 5 or more letters ("ade" is in too many).
  -- Two people at two different businesses are not duplicates (M29), so when both cards name a business, the
  -- businesses must match too.
  by_name AS (
    SELECT LEAST(a.id, b.id), GREATEST(a.id, b.id), 'similar_name', 3, NULL::text
      FROM keyed a JOIN keyed b ON CASE WHEN p_record IS NULL THEN a.id < b.id ELSE a.id = p_record AND b.id <> a.id END
     WHERE char_length(a.k) >= 3 AND char_length(b.k) >= 3
       AND (a.k = b.k
            OR (LEAST(char_length(a.k), char_length(b.k)) >= 5
                AND (position(a.k IN b.k) > 0 OR position(b.k IN a.k) > 0)))
       AND (a.business_key IS NULL OR b.business_key IS NULL OR a.business_key = b.business_key
            OR (LEAST(char_length(a.business_key), char_length(b.business_key)) >= 5
                AND (position(a.business_key IN b.business_key) > 0 OR position(b.business_key IN a.business_key) > 0)))
  ),
  pairs AS (
    SELECT DISTINCT ON (x.a_id, x.b_id) x.a_id, x.b_id, x.reason, x.rank, x.detail
      FROM (SELECT * FROM by_ident UNION ALL SELECT * FROM by_account UNION ALL SELECT * FROM by_name) x
     ORDER BY x.a_id, x.b_id, x.rank, x.reason
  )
  SELECT p.a_id, p.b_id, p.reason, p.rank, p.detail FROM pairs p
   WHERE NOT EXISTS (SELECT 1 FROM public.crm_duplicate_dismissals d WHERE d.a_id = p.a_id AND d.b_id = p.b_id)
$$;

COMMIT;
