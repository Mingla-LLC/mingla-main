-- #4995: a published event keeps no copy of its host draft.
--
-- Publishing an RSVP event stores the draft's own theme inside business_event, and
-- that theme still carries the draft (business_event.theme.business_draft). #2489 and
-- #4420 already keep the draft out of a published event's stored theme and out of
-- every public read, but only at the top level. The same rule now covers the inner
-- copy, in the same two places:
--   * issue_4420_withhold_event_location: no writer can store it on a non-draft event;
--   * issue_2489_public_theme: no public read can return it.
-- Existing events are cleaned once. Their old copy moves to the private table
-- (event_withheld_location.business_draft), where #4420 keeps leftover drafts.
-- Drafts and trips are untouched. No signature, owner or grant changes.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- The theme without the inner draft copy; anything else is returned as given.
CREATE OR REPLACE FUNCTION public.issue_4995_theme_without_inner_draft(p_theme jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN pg_catalog.jsonb_typeof(p_theme) = 'object'
     AND pg_catalog.jsonb_typeof(p_theme -> 'business_event') = 'object'
     AND pg_catalog.jsonb_typeof(p_theme #> '{business_event,theme}') = 'object'
      THEN (p_theme #- '{business_event,theme,business_draft}') #- '{business_event,theme,business_event}'
    ELSE p_theme
  END
$function$;
COMMENT ON FUNCTION public.issue_4995_theme_without_inner_draft(jsonb) IS
  '#4995 — an event theme without the copy of the host draft inside business_event.theme.';
-- Pure and reveals nothing; issue_2489_public_theme (granted to anon) calls it.
REVOKE ALL ON FUNCTION public.issue_4995_theme_without_inner_draft(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_4995_theme_without_inner_draft(jsonb)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.issue_2489_public_theme(p_theme jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_theme IS NULL THEN NULL
    WHEN pg_catalog.jsonb_typeof(p_theme) IS DISTINCT FROM 'object' THEN '{}'::jsonb
    WHEN public.issue_2489_address_withheld(p_theme) THEN
      -- #4420: an experience's venue_text is its first stop's street (written at
      -- publish), so it is withheld with the address. `#-` on a missing path is
      -- a no-op, so a theme without experience_meta is unchanged.
      -- #4420 (20280724004420): the street, map place id, pin and combined label
      -- leave business_event together (issue_4420_location_strip).
      CASE WHEN pg_catalog.jsonb_typeof(s.theme -> 'business_event') = 'object'
             THEN ((s.theme - 'business_draft')
                   || pg_catalog.jsonb_build_object('business_event',
                        public.issue_4420_location_strip(s.theme -> 'business_event')))
                  #- '{experience_meta,venue_text}'
           ELSE (s.theme - 'business_draft') #- '{experience_meta,venue_text}'
      END
    ELSE (s.theme - 'business_draft')
  END
  -- #4995: the inner draft copy never leaves, whether the address is hidden or shown.
  FROM (SELECT public.issue_4995_theme_without_inner_draft(p_theme) AS theme) s
$function$;

CREATE OR REPLACE FUNCTION public.issue_4420_withhold_event_location()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_theme jsonb := NEW.theme;
  v_be jsonb;
  v_stored public.event_withheld_location%ROWTYPE;
  v_has_stored boolean := false;
  v_secret jsonb;
  v_draft jsonb;
  v_old_withheld boolean := false;
BEGIN
  IF NEW.event_type = 'trip' OR pg_catalog.jsonb_typeof(v_theme) IS DISTINCT FROM 'object' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_stored FROM public.event_withheld_location w WHERE w.event_id = NEW.id;
  v_has_stored := FOUND;
  v_draft := CASE WHEN v_has_stored THEN v_stored.business_draft END;

  -- A non-draft row never stores the host's draft blob.
  IF NEW.status IS DISTINCT FROM 'draft' AND v_theme ? 'business_draft' THEN
    v_draft := v_theme -> 'business_draft';
    v_theme := v_theme - 'business_draft';
  END IF;
  -- #4995: nor the copy of it inside business_event.
  IF NEW.status IS DISTINCT FROM 'draft' THEN
    v_theme := public.issue_4995_theme_without_inner_draft(v_theme);
  END IF;

  IF pg_catalog.jsonb_typeof(v_theme -> 'business_event') = 'object' THEN
    v_be := v_theme -> 'business_event';
    -- The stored theme was withheld: the writer never saw these keys, so a key it
    -- omits keeps the private value.
    IF TG_OP = 'UPDATE' THEN
      v_old_withheld := OLD.event_type IS DISTINCT FROM 'trip'
        AND OLD.status IS DISTINCT FROM 'draft'
        AND public.issue_2489_address_withheld(OLD.theme);
    END IF;
    IF v_old_withheld AND v_has_stored THEN
      v_be := public.issue_4420_location_restore(v_be, v_stored.business_event);
    END IF;
    v_secret := public.issue_4420_location_secret(v_be);

    IF NEW.status IS DISTINCT FROM 'draft' AND public.issue_2489_address_withheld(v_theme) THEN
      v_be := public.issue_4420_location_strip(v_be);
    END IF;
    v_theme := v_theme || pg_catalog.jsonb_build_object('business_event', v_be);
  ELSE
    -- No business_event object: nothing to withhold; keep what is stored.
    v_secret := CASE WHEN v_has_stored THEN v_stored.business_event ELSE '{}'::jsonb END;
  END IF;

  IF v_has_stored THEN
    IF v_stored.business_event IS DISTINCT FROM v_secret
       OR v_stored.business_draft IS DISTINCT FROM v_draft THEN
      UPDATE public.event_withheld_location
         SET business_event = v_secret, business_draft = v_draft, updated_at = pg_catalog.now()
       WHERE event_id = NEW.id;
    END IF;
  ELSIF v_secret <> '{}'::jsonb OR v_draft IS NOT NULL THEN
    INSERT INTO public.event_withheld_location(event_id, business_event, business_draft)
      VALUES (NEW.id, v_secret, v_draft);
  END IF;

  IF v_theme IS DISTINCT FROM NEW.theme THEN
    NEW.theme := v_theme;
  END IF;
  RETURN NEW;
END
$function$;

-- The #4420 cleaner now covers the inner copy too. The trigger does the cleaning.
-- Status, dates and place are unchanged, and the edit-notice capture compares the
-- theme before the trigger rewrites it, so no guest is messaged. Idempotent.
CREATE OR REPLACE FUNCTION public.issue_4420_backfill_event_withheld_location()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  -- #4995: keep the old inner copy in the private table before it leaves theme.
  INSERT INTO public.event_withheld_location AS w (event_id, business_draft)
  SELECT e.id, e.theme #> '{business_event,theme,business_draft}'
    FROM public.events e
   WHERE e.event_type IS DISTINCT FROM 'trip'
     AND e.status IS DISTINCT FROM 'draft'
     AND pg_catalog.jsonb_typeof(e.theme #> '{business_event,theme,business_draft}') = 'object'
  ON CONFLICT (event_id) DO UPDATE
    SET business_draft = COALESCE(w.business_draft, EXCLUDED.business_draft);

  UPDATE public.events e
     SET theme = e.theme
   WHERE e.event_type IS DISTINCT FROM 'trip'
     AND e.status IS DISTINCT FROM 'draft'
     AND pg_catalog.jsonb_typeof(e.theme) = 'object'
     AND (e.theme ? 'business_draft'
          OR public.issue_4995_theme_without_inner_draft(e.theme) IS DISTINCT FROM e.theme
          OR (public.issue_2489_address_withheld(e.theme)
              AND public.issue_4420_location_secret(e.theme -> 'business_event') <> '{}'::jsonb));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$function$;

DO $clean$
DECLARE
  v_count integer;
BEGIN
  v_count := public.issue_4420_backfill_event_withheld_location();
  IF EXISTS (SELECT 1 FROM public.events e
              WHERE e.event_type IS DISTINCT FROM 'trip' AND e.status IS DISTINCT FROM 'draft'
                AND public.issue_4995_theme_without_inner_draft(e.theme) IS DISTINCT FROM e.theme) THEN
    RAISE EXCEPTION '#4995: a published event still stores a copy of its draft';
  END IF;
  RAISE NOTICE '#4995: % published event(s) cleaned', v_count;
END
$clean$;
COMMIT;
