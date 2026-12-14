-- Issue #4847 M44: the email short codes (merge tokens) mean one thing everywhere, read well for a person who has
-- many brands, and never greet someone with a label (Seth, 13 Dec 2026: "make sure the short codes make sense and
-- are in context").
--
--   1. ONE RESOLUTION. crm_4847_card_tokens(record, pipeline, brand, sender) is the only place a card's token values
--      are worked out. The card email, the setup request and every card automation (the round follow-up emails
--      included) read it:
--        first_name         the person's first name, only when it reads as a name (crm_4847_greeting_name): never a
--                           city ("Abuja"), an import label ("Lagos ICP 3"), a role, a handle, a word in lower case,
--                           an all-caps acronym, or the business's own first word. Otherwise blank.
--        name               their full name (blank when first_name is).
--        business_name      the business this email is about: the brand chosen for it (a person can be on many
--                           brands; the main brand when none is chosen), else the main place, else the typed business
--                           name. On a host card whose title is the person it is never the person's own name (the old
--                           {card_name} fell back to the card's title, so it read "for Ada Obi").
--        brand_name         the chosen (else main) Mingla brand only; blank when no brand is linked.
--        city               the card's city (region).
--        sender_first_name, sender_name   who the email is from: the person sending (a card email or setup request)
--                           or the card's owner (an automation, which sends as the owner). Never "A teammate".
--      Old names keep working: {card_name} and {business} mean business_name, {owner_first_name} and {owner_name}
--      mean the sender (in a card email the person sending is the one who signs, not the card's owner).
--   2. THE BRANDS a person is on (linked, and the team brands from their Mingla account), the main one first, come
--      back with the values so the card email can offer a Brand choice when there is more than one.
--   3. FALLBACKS. A token may carry words to use when it is blank: {first_name|there}. A token without them holds the
--      email when blank (never sent with a gap), as before. automation_validate_flow accepts the new names, the old
--      ones and a fallback of 1 to 40 characters with no braces, bars or angle brackets.
--   4. THE ROUND EMAIL DRAFT (still a draft, never published) reads well with no name, no business or no city.
--
-- Copied from the live definitions (M43 state): automation_4847_card, crm_card_email_prepare, setup_card_tokens,
-- automation_validate_flow. Only the parts named above change.

-- ───────────────────────────── 1. the greeting name ─────────────────────────────
-- The first name to greet someone by, or NULL when the "who you talk to" text does not read as a person's name.
CREATE FUNCTION public.crm_4847_greeting_name(p_contact text, p_business text DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN w.v IS NULL THEN NULL
    -- an import label ("Lagos ICP 3 · Restaurants")
    WHEN w.v ~* '\micp\M' THEN NULL
    -- a title: greet with the title and the surname ("Mr Bello")
    WHEN lower(w.f) IN ('mr', 'mrs', 'ms', 'miss', 'dr', 'chief', 'engr', 'pastor', 'prof', 'sir', 'madam', 'alhaji', 'hajia', 'barr')
      THEN CASE WHEN w.s ~ '^[[:upper:]][[:alpha:]''’-]{1,24}$' AND w.s !~ '^[[:upper:]''’-]{3,}$' THEN initcap(w.f) || ' ' || w.s END
    -- a name starts with a capital and is letters only (no "official", "Lagos.", "x.y", "Last:")
    WHEN w.f !~ '^[[:upper:]][[:alpha:]''’-]{1,24}$' THEN NULL
    -- an acronym (UNILAG, LASU)
    WHEN w.f ~ '^[[:upper:]''’-]{3,}$' THEN NULL
    -- a city (Abuja, Lagos, Raleigh)
    WHEN EXISTS (SELECT 1 FROM public.seeding_cities c WHERE lower(c.name) = lower(w.f) OR lower(split_part(c.name, ' ', 1)) = lower(w.f)) THEN NULL
    WHEN lower(w.f) IN ('ikeja', 'lekki', 'ikoyi', 'victoria', 'yaba', 'surulere', 'ajah', 'port', 'island', 'mainland', 'abuja', 'lagos',
                        'nigeria', 'ghana', 'usa', 'america', 'the', 'no', 'yes', 'official', 'last', 'first', 'identity', 'instagram',
                        'facebook', 'tiktok', 'twitter', 'eventbrite', 'call', 'whatsapp', 'email', 'phone', 'restaurant', 'hotel',
                        'lounge', 'club', 'bar', 'cafe', 'events', 'event', 'team', 'owner', 'manager', 'booking', 'bookings', 'info',
                        'hello', 'hi', 'contact', 'admin', 'support', 'sales', 'marketing', 'management', 'founder', 'ceo', 'director',
                        'coordinator', 'unknown', 'reception', 'front', 'general', 'staff', 'host', 'mingla')
      THEN NULL
    -- the business's own first word ("Harmattan" on Harmattan Club)
    WHEN NULLIF(btrim(COALESCE(p_business, '')), '') IS NOT NULL AND lower(w.f) = lower(split_part(btrim(p_business), ' ', 1)) THEN NULL
    ELSE w.f END
  FROM (SELECT p.v, split_part(p.v, ' ', 1) AS f, split_part(p.v, ' ', 2) AS s
          FROM (SELECT public.crm_4847_person_name(p_contact) AS v) p) w
$$;
REVOKE ALL ON FUNCTION public.crm_4847_greeting_name(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_greeting_name(text, text) TO service_role;

-- ───────────────────────────── 2. one resolution ─────────────────────────────
-- A card's token values, its brands and the brand the email is about. p_brand: the brand picked for this email
-- (ignored unless it is one of theirs). p_sender: who the email is from (NULL: the card's main owner).
CREATE FUNCTION public.crm_4847_card_tokens(p_record uuid, p_pipeline text DEFAULT NULL, p_brand uuid DEFAULT NULL,
                                            p_sender text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c public.crm_records; v_pipe text; v_users uuid[]; v_brands jsonb; v_brand jsonb; v_place text; v_business text;
  v_contact text; v_first text; v_person text; v_sender text; v_sname text;
BEGIN
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_pipe := COALESCE(p_pipeline, c.pipeline);
  v_users := public.crm_record_account_ids(p_record);
  -- Their brands: the card's links, then the brands whose team their Mingla account is on; the main one first.
  WITH linked AS (
    SELECT l.brand_id AS id, l.is_main AS main, false AS team, l.linked_at AS at
      FROM public.crm_record_links l
     WHERE l.record_id = p_record AND l.kind = 'brand' AND l.removed_at IS NULL
  ), team AS (
    SELECT DISTINCT m.brand_id AS id, false AS main, true AS team, NULL::timestamptz AS at
      FROM public.brand_team_members m
     WHERE m.user_id = ANY (COALESCE(v_users, ARRAY[]::uuid[])) AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM linked x WHERE x.id = m.brand_id)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', b.id, 'name', btrim(b.name), 'main', a.main, 'team', a.team)
                            ORDER BY a.main DESC, a.team, a.at NULLS LAST, lower(b.name), b.id), '[]'::jsonb)
    INTO v_brands
    FROM (SELECT * FROM linked UNION ALL SELECT * FROM team) a
    JOIN public.brands b ON b.id = a.id AND b.deleted_at IS NULL AND btrim(COALESCE(b.name, '')) <> '';
  -- The brand this email is about: the one picked, else the main link, else the card's brand, else their only one.
  IF p_brand IS NOT NULL THEN
    SELECT e INTO v_brand FROM jsonb_array_elements(v_brands) e WHERE e->>'id' = p_brand::text LIMIT 1;
  END IF;
  IF v_brand IS NULL THEN
    SELECT e INTO v_brand FROM jsonb_array_elements(v_brands) e WHERE (e->>'main')::boolean LIMIT 1;
  END IF;
  IF v_brand IS NULL AND c.brand_id IS NOT NULL THEN
    SELECT e INTO v_brand FROM jsonb_array_elements(v_brands) e WHERE e->>'id' = c.brand_id::text LIMIT 1;
  END IF;
  IF v_brand IS NULL AND jsonb_array_length(v_brands) = 1 THEN v_brand := v_brands->0; END IF;
  v_place := (SELECT NULLIF(btrim(p.name), '') FROM public.place_pool p
               WHERE p.deleted_at IS NULL
                 AND p.id = COALESCE((SELECT l.place_id FROM public.crm_record_links l WHERE l.record_id = c.id AND l.kind = 'place'
                                        AND l.is_main AND l.removed_at IS NULL LIMIT 1), c.place_id));
  -- The business: the brand, the place, the typed business; the card's title only when it is not the person.
  -- (A creator card is the creator: its title is the person, never a business.)
  v_business := COALESCE(v_brand->>'name', v_place, NULLIF(btrim(COALESCE(c.business_name, '')), ''),
                         CASE WHEN c.pipeline = 'hosts' AND NOT c.person_known THEN NULLIF(btrim(c.name), '') END);
  v_contact := CASE WHEN c.pipeline = 'hosts' AND c.person_known THEN c.name
                    WHEN c.pipeline = 'hosts' THEN NULLIF(btrim(COALESCE(c.contact, '')), '')
                    ELSE COALESCE(NULLIF(btrim(COALESCE(c.contact, '')), ''), c.name) END;
  v_first := public.crm_4847_greeting_name(v_contact, v_business);
  v_person := CASE WHEN v_first IS NOT NULL THEN public.crm_4847_person_name(v_contact) END;
  v_sender := COALESCE(NULLIF(lower(btrim(COALESCE(p_sender, ''))), ''),
                       (SELECT ow.owner_email FROM public.crm_record_owners ow
                         WHERE ow.record_id = c.id AND COALESCE(ow.pipeline, c.pipeline) = v_pipe AND ow.is_main LIMIT 1));
  v_sname := CASE WHEN v_sender IS NOT NULL THEN NULLIF(btrim(public.ops_name(v_sender)), 'A teammate') END;
  RETURN jsonb_build_object(
    'values', jsonb_build_object(
      'first_name', COALESCE(v_first, ''),
      'name', COALESCE(v_person, ''),
      'business_name', COALESCE(v_business, ''),
      'brand_name', COALESCE(v_brand->>'name', ''),
      'city', COALESCE((SELECT s.name FROM public.seeding_cities s WHERE s.id = c.region_id), ''),
      'sender_name', COALESCE(v_sname, ''),
      'sender_first_name', COALESCE(split_part(v_sname, ' ', 1), '')),
    'brands', v_brands,
    'brand_id', v_brand->>'id');
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_card_tokens(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_card_tokens(uuid, text, uuid, text) TO service_role;

-- An automation's card carries its token values (the sender is the card's owner: an automation sends as them).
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
                           WHERE d.record_id = c.id AND k.marketing_consent),
    -- #4847 M44: the token values (crm_4847_card_tokens; the sender is the card's main owner).
    'tokens', public.crm_4847_card_tokens(c.id, COALESCE(p_pipeline, c.pipeline), NULL, o.owner_email)->'values')
    FROM public.crm_records c
    LEFT JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = COALESCE(p_pipeline, c.pipeline)
    LEFT JOIN LATERAL (SELECT ow.owner_email FROM public.crm_record_owners ow
                        WHERE ow.record_id = c.id AND COALESCE(ow.pipeline, c.pipeline) = COALESCE(p_pipeline, c.pipeline) AND ow.is_main
                        LIMIT 1) o ON true
   WHERE c.id = p_record AND c.deleted_at IS NULL
$function$;

-- A card email: the token values with the person sending as the sender and the brand they picked; the brands come
-- back so the sheet can offer the choice.
DROP FUNCTION public.crm_card_email_prepare(uuid, text);
CREATE FUNCTION public.crm_card_email_prepare(p_record uuid, p_pipeline text DEFAULT NULL, p_brand uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; c public.crm_records; v_card jsonb; v_to text; v_owner text; v_tok jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL AND r.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF p_pipeline IS NOT NULL THEN PERFORM public.crm_4847_check_pipeline(p_pipeline); END IF;
  IF c.contact_rule = 'do_not_contact' THEN
    RAISE EXCEPTION 'do_not_contact: This card is marked Do not contact, so no email goes from Mingla.' USING ERRCODE = '22023';
  END IF;
  IF c.contact_rule = 'warm_intro_only' THEN
    RAISE EXCEPTION 'warm_intro_only: This card is marked Warm intro only. Ask the person who knows them.' USING ERRCODE = '22023';
  END IF;
  v_card := public.automation_4847_card(p_record, p_pipeline);
  v_to := lower(btrim(COALESCE(v_card->>'email', '')));
  IF v_to = '' THEN
    RAISE EXCEPTION 'no_email: This card has no email address. Add one under Contacts first.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.marketing_unsubscribes u WHERE lower(btrim(u.contact_email)) = v_to AND u.channel IN ('email','all') AND u.scope = 'global')
     OR EXISTS (SELECT 1 FROM public.channel_suppressions s WHERE lower(btrim(s.contact)) = v_to AND s.channel = 'email'
                 AND (s.scope = 'all' OR s.reason IN ('bounce','complaint'))) THEN
    RAISE EXCEPTION 'unsubscribed: This address asked not to get email, or it bounced. Reach them another way.' USING ERRCODE = '22023';
  END IF;
  -- The sender: the card's main owner; else any owner of that pipeline; else the person sending.
  v_owner := COALESCE(v_card->>'owner_email',
               (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = c.id
                  AND COALESCE(o.pipeline, c.pipeline) = COALESCE(p_pipeline, c.pipeline) ORDER BY o.added_at, o.owner_email LIMIT 1),
               v.actor_email);
  -- #4847 M44: the person writing signs the email ({sender_first_name}, and the old {owner_first_name}); the brand picked.
  v_tok := public.crm_4847_card_tokens(p_record, p_pipeline, p_brand, v.actor_email);
  RETURN jsonb_build_object('to', v_to, 'sent_by', v.actor_email,
    'card', v_card || jsonb_build_object('owner_email', v_owner, 'owner_name', public.ops_name(v_owner),
                                         'tokens', v_tok->'values', 'brands', v_tok->'brands', 'brand_id', v_tok->'brand_id')
            - 'paused_until' - 'consent' - 'parked');
END;
$function$;
REVOKE ALL ON FUNCTION public.crm_card_email_prepare(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_card_email_prepare(uuid, text, uuid) TO authenticated, service_role;

-- The setup request's words: the same values (business = business_name, the main brand: a setup request sets up the
-- main brand). The old keys stay for the setup page and the upload links.
CREATE OR REPLACE FUNCTION public.setup_card_tokens(p_record uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'first_name', COALESCE(t->>'first_name', ''),
    'name', COALESCE(t->>'name', ''),
    'business', COALESCE(t->>'business_name', ''),
    'business_name', COALESCE(t->>'business_name', ''),
    'brand_name', COALESCE(t->>'brand_name', ''),
    'city', COALESCE(t->>'city', ''),
    'owner_email', COALESCE(c->>'owner_email', ''),
    'owner_name', COALESCE(t->>'sender_name', ''),
    'owner_first_name', COALESCE(t->>'sender_first_name', ''),
    'sender_name', COALESCE(t->>'sender_name', ''),
    'sender_first_name', COALESCE(t->>'sender_first_name', ''),
    'email', COALESCE(c->>'email', ''),
    'country', COALESCE(c->>'country', ''))
  FROM (SELECT public.automation_4847_card(p_record, 'hosts') AS c) x, LATERAL (SELECT x.c->'tokens' AS t) y
$function$;

-- ───────────────────────────── 3. the names and fallbacks an automation may use ─────────────────────────────
CREATE OR REPLACE FUNCTION public.automation_validate_flow(p_flow jsonb, p_pipeline text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE v_err jsonb := '[]'::jsonb; v_ids text[]; v_bad jsonb; v_tok text;
BEGIN
  IF jsonb_typeof(p_flow) IS DISTINCT FROM 'object' OR jsonb_typeof(p_flow->'steps') IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('path', '', 'code', 'bad_flow')));
  END IF;
  v_ids := public.forms_flow_step_ids(p_flow->'steps');
  IF cardinality(v_ids) > 30 THEN v_err := v_err || jsonb_build_object('path', 'steps', 'code', 'too_many_steps'); END IF;
  IF (SELECT count(DISTINCT i) FROM unnest(v_ids) i) <> cardinality(v_ids)
     OR EXISTS (SELECT 1 FROM unnest(v_ids) i WHERE i IS NULL OR i !~ '^[a-z0-9_-]{2,40}$') THEN
    v_err := v_err || jsonb_build_object('path', 'steps', 'code', 'duplicate_id');
  END IF;
  FOR v_bad IN
    WITH RECURSIVE walk(s) AS (
      SELECT e FROM jsonb_array_elements(p_flow->'steps') e
      UNION ALL
      SELECT e FROM walk w, jsonb_array_elements(
        CASE WHEN jsonb_typeof(w.s) = 'object' AND w.s->>'type' = 'branch'
             THEN (CASE WHEN jsonb_typeof(w.s->'yes') = 'array' THEN w.s->'yes' ELSE '[]'::jsonb END)
               || (CASE WHEN jsonb_typeof(w.s->'no') = 'array' THEN w.s->'no' ELSE '[]'::jsonb END)
             ELSE '[]'::jsonb END) e
    )
    SELECT s FROM walk
     WHERE (jsonb_typeof(s) = 'object' AND CASE s->>'type'
         WHEN 'email' THEN public.forms_text_ok(s->'name', 1, 60) AND s->>'to' = 'person'
              AND COALESCE(s->>'from', '') IN ('creators','locals','hosts','seth','owner')
              AND COALESCE(s->>'reply_to', '') IN ('team','owner')
              AND public.forms_text_ok(s->'subject', 1, 80)
              AND jsonb_typeof(s->'doc') = 'array'
              AND EXISTS (SELECT 1 FROM jsonb_path_query(s->'doc', 'strict $.**') t
                           WHERE jsonb_typeof(t) = 'string' AND public.forms_clean_text(t #>> '{}', true) <> '')
              AND jsonb_typeof(s->'show_answers') = 'boolean'
              AND (NOT (s ? 'versions') OR (jsonb_typeof(s->'versions') = 'object'
                   AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(s->'versions') k WHERE k NOT IN ('ng','us'))))
              AND (NOT (s ? 'action_bar') OR s->>'action_bar' IN ('auto','host','creator','local','off'))
         WHEN 'team' THEN public.forms_text_ok(s->'name', 1, 60)
              AND COALESCE(s->>'to', '') IN ('creators_inbox','locals_inbox','hosts_inbox','owner','seth')
              AND jsonb_typeof(s->'include_answers') = 'boolean'
         WHEN 'wait' THEN jsonb_typeof(s->'n') = 'number' AND (s->>'n') ~ '^[0-9]+$' AND (s->>'n')::integer BETWEEN 1 AND 60
              AND COALESCE(s->>'unit', '') IN ('hours','days','weeks')
              AND jsonb_typeof(s->'at10') = 'boolean' AND jsonb_typeof(s->'skip_weekends') = 'boolean'
         WHEN 'task' THEN public.forms_text_ok(s->'name', 1, 60) AND public.forms_text_ok(s->'title', 1, 120)
              AND (NOT (s ? 'due_hours') OR ((s->>'due_hours') ~ '^[0-9]+$' AND (s->>'due_hours')::integer BETWEEN 0 AND 720))
              AND (NOT (s ? 'verb') OR s->>'verb' IN ('call','whatsapp','ask_again','open'))
         WHEN 'branch' THEN jsonb_typeof(s->'cond') = 'object'
              -- #4847 M21: a card branch reads the last email, a demo booked, a reply, the five uploads or the grade.
              AND COALESCE(s->'cond'->>'on', '') IN ('opened_last','clicked_last','booked','replied','uploads_done','grade')
              AND COALESCE(s->'cond'->>'op', '') IN ('is','is_not')
              AND (s->'cond'->>'on' <> 'grade' OR COALESCE(s->'cond'->>'value', '') IN ('A','B','C'))
              AND jsonb_typeof(s->'yes') = 'array' AND jsonb_typeof(s->'no') = 'array'
         WHEN 'stage' THEN p_pipeline IS NOT NULL
              AND EXISTS (SELECT 1 FROM jsonb_array_elements(public.crm_pipeline_def(p_pipeline)->'stages') st WHERE st->>'id' = s->>'stage')
         ELSE false END) IS NOT TRUE
  LOOP
    v_err := v_err || jsonb_build_object('path', 'steps', 'code', 'bad_step:' || COALESCE(v_bad->>'id', '?'));
  END LOOP;
  -- #4847 M44: the card tokens (new names and the old ones they replace); {token|words} uses the words when blank.
  WITH texts AS (SELECT j #>> '{}' AS s FROM jsonb_path_query(p_flow, 'strict $.**') j WHERE jsonb_typeof(j) = 'string'),
       used AS (SELECT DISTINCT m[1] AS t, m[2] AS fb
                  FROM texts, regexp_matches(texts.s, '\{([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)(?:\|([^{}]*))?\}', 'g') m)
  SELECT min(u.t) INTO v_tok FROM used u
   WHERE u.t NOT IN ('first_name','name','business_name','brand_name','city','sender_first_name','sender_name',
                     'card_name','owner_name','owner_first_name');
  IF v_tok IS NOT NULL THEN v_err := v_err || jsonb_build_object('path', 'steps', 'code', 'unknown_token:' || v_tok); END IF;
  WITH texts AS (SELECT j #>> '{}' AS s FROM jsonb_path_query(p_flow, 'strict $.**') j WHERE jsonb_typeof(j) = 'string'),
       used AS (SELECT DISTINCT m[1] AS t, m[2] AS fb
                  FROM texts, regexp_matches(texts.s, '\{([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)(?:\|([^{}]*))?\}', 'g') m)
  SELECT min(u.t) INTO v_tok FROM used u
   WHERE u.fb IS NOT NULL AND (char_length(btrim(u.fb)) NOT BETWEEN 1 AND 40 OR u.fb ~ '[|<>]');
  IF v_tok IS NOT NULL THEN v_err := v_err || jsonb_build_object('path', 'steps', 'code', 'bad_fallback:' || v_tok); END IF;
  RETURN jsonb_build_object('ok', jsonb_array_length(v_err) = 0, 'errors', v_err);
END;
$function$;

-- ───────────────────────────── 4. the round email draft reads well with blanks ─────────────────────────────
-- Only while it is still the unpublished draft (nothing published, never live): Seth approves the words before it goes.
-- {first_name|there}: "Hi there," when the card has no name to greet; {business_name|...}: their business, else "you"
-- or "your events"; {city|your city}; {sender_first_name}: the card's owner (who it comes from; no owner, no email).
UPDATE public.automations a
   SET draft = jsonb_set(a.draft, '{steps}', (
         SELECT jsonb_agg(CASE st->>'id'
           WHEN 'round_1' THEN st || jsonb_build_object(
             'subject', 'Mingla Host for {business_name|your events}',
             'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
               '<p>Hi {first_name|there},</p>'
               || '<p>I tried calling you today. I''m {sender_first_name} from Mingla, and I''m getting in touch with event hosts in {city|your city}.</p>'
               || '<p>Mingla Host is our app for people who run events and experiences. You make a page for each event, sell tickets or take RSVPs, check guests in at the door and get paid out. Each event also has a public page that people can buy from straight from a shared link.</p>'
               || '<p>Could we take 15 minutes this week so I can show you how it would work for {business_name|you}? Reply with a time that suits you and I''ll call you then.</p>'
               || '<p>Thanks,<br>{sender_first_name}</p>')))
           WHEN 'round_2' THEN st || jsonb_build_object(
             'subject', '15 minutes this week?',
             'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
               '<p>Hi {first_name|there},</p>'
               || '<p>I tried calling again today. I''d still like to show you Mingla Host: tickets, RSVPs, check-in at the door and payouts for {business_name|your events}, in one app.</p>'
               || '<p>Is there a 15-minute slot this week that works for you?</p>'
               || '<p>Thanks,<br>{sender_first_name}</p>')))
           WHEN 'round_3' THEN st || jsonb_build_object(
             'subject', 'A quick question about {business_name|your events}',
             'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
               '<p>Hi {first_name|there},</p>'
               || '<p>I missed you on the phone again. A quick question: how do you sell tickets or take bookings for {business_name|your events} today?</p>'
               || '<p>If it takes more of your time than it should, Mingla Host may help. I can walk you through it in 15 minutes.</p>'
               || '<p>{sender_first_name}</p>')))
           WHEN 'round_4' THEN st || jsonb_build_object(
             'subject', 'Whenever suits you',
             'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
               '<p>Hi {first_name|there},</p>'
               || '<p>I know things get busy. If a call is hard to fit in, reply with a day and time that work for you and I''ll call then.</p>'
               || '<p>Thanks,<br>{sender_first_name}</p>')))
           WHEN 'round_5' THEN st || jsonb_build_object(
             'subject', 'Is now a bad time?',
             'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
               '<p>Hi {first_name|there},</p>'
               || '<p>If Mingla Host isn''t right for {business_name|you} at the moment, just tell me and I''ll stop calling.</p>'
               || '<p>{sender_first_name}</p>')))
           WHEN 'round_6' THEN st || jsonb_build_object(
             'subject', 'My last note for now',
             'doc', jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html',
               '<p>Hi {first_name|there},</p>'
               || '<p>This is my last note for now, so I''ll stop calling. If you''d like to see Mingla Host for {business_name|your events} later, reply to this email any time and we''ll find a time.</p>'
               || '<p>All the best,<br>{sender_first_name}</p>')))
           ELSE st END ORDER BY n)
         FROM jsonb_array_elements(a.draft->'steps') WITH ORDINALITY s(st, n))),
       draft_rev = a.draft_rev + 1
 WHERE a.trigger->>'kind' = 'call_round' AND a.live_version IS NULL AND a.status = 'draft'
   AND jsonb_typeof(a.draft->'steps') = 'array';
