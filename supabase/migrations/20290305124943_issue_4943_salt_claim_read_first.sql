-- Issue #4943 (step A2.5): the per-brand engagement salt is read before it is
-- written.
--
-- Every public offering page view calls claim_offering_engagement_salt, which
-- went straight to INSERT ... ON CONFLICT DO NOTHING on the brand's one row
-- for the day. On a busy brand page during a sale that is the same row for
-- every view, so every view queued behind the others on that key. The row
-- exists for all but the first view of the brand's day, so the function now
-- reads it first and only falls back to the insert when it is missing. The
-- returned salt, the validation and the first-writer-wins rule are unchanged
-- (two first views still race through ON CONFLICT and both read the winner).
--
-- MINGLA-INVARIANT: I-4943-SALT-READ-FIRST | issue #4943 | offering_engagement_claim_salt_at returns the stored salt for (brand, local day) without writing when it exists, inserts the candidate only when missing, and every caller for that day gets the same salt.

CREATE OR REPLACE FUNCTION public.offering_engagement_claim_salt_at(p_brand_id uuid, p_candidate text, p_now timestamp with time zone)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tz text;
  v_day date;
  v_salt text;
BEGIN
  IF p_brand_id IS NULL OR p_candidate IS NULL OR p_candidate !~ '^[0-9a-f]{64}$' THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p_brand_id AND b.deleted_at IS NULL) THEN
    RETURN NULL;
  END IF;
  v_tz := public.offering_traffic_brand_timezone(p_brand_id);
  v_day := (COALESCE(p_now, now()) AT TIME ZONE v_tz)::date;

  -- #4943: steady state is a plain read; no write, no wait on the brand's row.
  SELECT salt.salt INTO v_salt
  FROM public.offering_engagement_salts salt
  WHERE salt.brand_id = p_brand_id AND salt.local_day = v_day;
  IF v_salt IS NOT NULL THEN
    RETURN v_salt;
  END IF;

  INSERT INTO public.offering_engagement_salts(brand_id, local_day, timezone, salt)
  VALUES (p_brand_id, v_day, v_tz, p_candidate)
  ON CONFLICT (brand_id, local_day) DO NOTHING;

  SELECT salt.salt INTO v_salt
  FROM public.offering_engagement_salts salt
  WHERE salt.brand_id = p_brand_id AND salt.local_day = v_day;
  RETURN v_salt;
END
$function$;
