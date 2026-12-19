-- #4943: place_pool.raw_google_data without photos, reviews and regularOpeningHours.
--
-- Those three keys are about 94% of the stored raw JSON and each already has its
-- own column (photos, reviews, opening_hours). No SQL object and no app reads
-- them from raw_google_data; the three Google writers now store the slim shape
-- (slimGoogleRaw in supabase/functions/_shared/placeGoogleMerge.ts).
--
-- Business-owned places are never touched: a claimed or business-authored place
-- keeps raw_google_data exactly as it is, because there it holds the only copy of
-- the archived Google values (business_claim_diff) or the authoring markers.
--
-- WHY NOT ONE UPDATE IN THIS MIGRATION: ~97k rows and ~1.3 GB of TOAST in one
-- transaction would hold row locks on every place for minutes and can hit the
-- statement timeout. The migration only creates the tools; an operator runs
--   SET statement_timeout = 0;
--   CALL public.issue_4943_strip_place_raw_all(2000);
-- from psql (CALL outside a transaction block), which commits after every batch
-- of 2000 rows, in primary-key order. It is idempotent: a re-run finds nothing.
--
-- MINGLA-INVARIANT: I-4943-RAW-GOOGLE-SLIM | issue #4943 | the raw_google_data strip never changes a business-owned place (is_claimed, claimed_by, business_author_brand_id, or a business_claim_diff / source / not_google_reviewed / business_authored_inputs_hash key)

-- The strip must not bump place_pool.updated_at: public_search_source_facts
-- reports it as a venue's sourceUpdatedAt, so a bump would mark search documents
-- changed when nothing a reader sees has changed. The place_pool trigger keeps its
-- name and behaviour, but skips the bump while the transaction-local setting
-- mingla.issue_4943_raw_strip is 'on' (set only inside the strip batch below).
CREATE OR REPLACE FUNCTION public.issue_4943_place_pool_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF coalesce(current_setting('mingla.issue_4943_raw_strip', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  NEW.updated_at = now();
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_place_pool_touch_updated_at() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER update_place_pool_updated_at
  BEFORE UPDATE ON public.place_pool
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_place_pool_touch_updated_at();

CREATE OR REPLACE FUNCTION public.issue_4943_place_raw_is_protected(
  p_is_claimed boolean,
  p_claimed_by uuid,
  p_business_author_brand_id uuid,
  p_raw jsonb
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $function$
  SELECT coalesce(p_is_claimed, false)
      OR p_claimed_by IS NOT NULL
      OR p_business_author_brand_id IS NOT NULL
      OR (jsonb_typeof(p_raw) = 'object'
          AND p_raw ?| ARRAY['business_claim_diff','source','not_google_reviewed','business_authored_inputs_hash']);
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_strip_place_raw_batch(
  p_after uuid DEFAULT NULL,
  p_limit integer DEFAULT 2000
)
RETURNS TABLE(last_id uuid, scanned integer, stripped integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_last uuid;
  v_scanned integer;
  v_stripped integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5000 THEN
    RAISE EXCEPTION 'issue #4943: batch size must be between 1 and 5000 (got %)', p_limit;
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS issue_4943_strip_page(id uuid PRIMARY KEY) ON COMMIT DROP;
  TRUNCATE issue_4943_strip_page;
  INSERT INTO issue_4943_strip_page(id)
  SELECT p.id FROM public.place_pool p
  WHERE p_after IS NULL OR p.id > p_after
  ORDER BY p.id
  LIMIT p_limit;
  GET DIAGNOSTICS v_scanned = ROW_COUNT;

  SELECT s.id INTO v_last FROM issue_4943_strip_page s ORDER BY s.id DESC LIMIT 1;

  PERFORM set_config('mingla.issue_4943_raw_strip', 'on', true);
  UPDATE public.place_pool p
     SET raw_google_data = p.raw_google_data - 'photos' - 'reviews' - 'regularOpeningHours'
    FROM issue_4943_strip_page s
   WHERE p.id = s.id
     AND jsonb_typeof(p.raw_google_data) = 'object'
     AND p.raw_google_data ?| ARRAY['photos','reviews','regularOpeningHours']
     AND NOT public.issue_4943_place_raw_is_protected(
           p.is_claimed, p.claimed_by, p.business_author_brand_id, p.raw_google_data);
  GET DIAGNOSTICS v_stripped = ROW_COUNT;
  PERFORM set_config('mingla.issue_4943_raw_strip', 'off', true);

  DROP TABLE IF EXISTS issue_4943_strip_page;
  RETURN QUERY SELECT v_last, v_scanned, v_stripped;
END;
$function$;

-- A procedure may COMMIT between batches when it is CALLed outside a transaction
-- block. It cannot be SECURITY DEFINER for that reason, so it runs as the caller.
CREATE OR REPLACE PROCEDURE public.issue_4943_strip_place_raw_all(
  p_batch integer DEFAULT 2000,
  p_pause_ms integer DEFAULT 100
)
LANGUAGE plpgsql
AS $procedure$
DECLARE
  v_after uuid;
  v_row record;
  v_total bigint := 0;
  v_batches integer := 0;
BEGIN
  LOOP
    SELECT * INTO v_row FROM public.issue_4943_strip_place_raw_batch(v_after, p_batch);
    EXIT WHEN v_row.last_id IS NULL;
    v_after := v_row.last_id;
    v_total := v_total + v_row.stripped;
    v_batches := v_batches + 1;
    COMMIT;
    IF p_pause_ms > 0 THEN
      PERFORM pg_sleep(p_pause_ms / 1000.0);
    END IF;
  END LOOP;
  RAISE NOTICE 'issue #4943: stripped raw_google_data on % places in % batches', v_total, v_batches;
END;
$procedure$;

REVOKE ALL ON FUNCTION public.issue_4943_place_raw_is_protected(boolean, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_strip_place_raw_batch(uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON PROCEDURE public.issue_4943_strip_place_raw_all(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_strip_place_raw_batch(uuid, integer) TO service_role;

COMMENT ON FUNCTION public.issue_4943_strip_place_raw_batch(uuid, integer) IS
  'Issue #4943. Removes photos, reviews and regularOpeningHours from place_pool.raw_google_data '
  'for the next p_limit places after p_after (primary-key order), skipping business-owned places. '
  'Returns the last id scanned (NULL when done). Driven by issue_4943_strip_place_raw_all.';
