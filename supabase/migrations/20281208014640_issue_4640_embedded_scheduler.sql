-- Issue #4640: the paid Host form and the canonical scheduler are one secure,
-- idempotent journey. Public form data exposes only the non-secret after-send
-- routing fields; booking defaults remain server-side.
BEGIN;

CREATE OR REPLACE FUNCTION public.site_public_form(p_def jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'v', p_def->'v',
    'audience', p_def->'audience',
    'fields', p_def->'fields',
    'design', p_def->'design',
    'own_page', p_def->'own_page',
    'prefill', p_def->'prefill',
    'ads', jsonb_build_object(
      'lead_on', p_def->'ads'->'lead_on',
      'goal', p_def->'ads'->'goal'),
    'after_submit', CASE
      WHEN jsonb_typeof(p_def->'after_submit') = 'object' THEN
        jsonb_strip_nulls(jsonb_build_object(
          'action', p_def->'after_submit'->'action',
          'scheduler_key', CASE WHEN p_def->'after_submit'->>'action' = 'book_call'
            THEN p_def->'after_submit'->'scheduler_key' END,
          'url', CASE WHEN p_def->'after_submit'->>'action' = 'link'
            THEN p_def->'after_submit'->'url' END))
      ELSE NULL
    END))
$$;
REVOKE ALL ON FUNCTION public.site_public_form(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_public_form(jsonb) TO service_role;

-- Keep the #4452 validator as the base and extend only #4640's after-send
-- settings. booking_defaults is private form configuration; only the ICP key
-- is accepted so an Admin edit can never smuggle arbitrary data into a handoff.
CREATE OR REPLACE FUNCTION public.forms_validate_definition(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v jsonb := public.forms_validate_definition_4452(p);
  v_err jsonb;
  v_after jsonb;
  v_defaults jsonb;
  v_phones integer;
BEGIN
  v_err := COALESCE(v->'errors', '[]'::jsonb);
  IF p->>'audience' = 'host' THEN
    SELECT count(*) INTO v_phones
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p->'fields') = 'array' THEN p->'fields' ELSE '[]'::jsonb END) f
     WHERE f->>'type' = 'phone' AND f->'required' = 'true'::jsonb;
    IF v_phones <> 1 THEN
      v_err := v_err || jsonb_build_object('path','fields','code','host_phone_required');
    END IF;
  END IF;

  v_after := p->'after_submit';
  IF v_after IS NOT NULL AND jsonb_typeof(v_after) <> 'null' THEN
    IF jsonb_typeof(v_after) <> 'object' OR jsonb_typeof(v_after->'action') <> 'string'
       OR v_after->>'action' NOT IN ('thank_you','book_call','link') THEN
      v_err := v_err || jsonb_build_object('path','after_submit','code','bad_after_submit');
    ELSIF v_after->>'action' = 'book_call' AND (jsonb_typeof(v_after->'scheduler_key') <> 'string'
       OR v_after->>'scheduler_key' !~ '^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$') THEN
      v_err := v_err || jsonb_build_object('path','after_submit.scheduler_key','code','bad_after_submit');
    ELSIF v_after->>'action' = 'link' AND (jsonb_typeof(v_after->'url') <> 'string'
       OR length(v_after->>'url') > 500 OR v_after->>'url' !~ '^(https://[^[:space:]]+|/[A-Za-z0-9][^[:space:]]*)$') THEN
      v_err := v_err || jsonb_build_object('path','after_submit.url','code','bad_after_submit');
    END IF;

    v_defaults := v_after->'booking_defaults';
    IF v_defaults IS NOT NULL AND jsonb_typeof(v_defaults) <> 'null' THEN
      IF jsonb_typeof(v_defaults) <> 'object'
         OR NOT (v_defaults ? 'icp')
         OR jsonb_typeof(v_defaults->'icp') <> 'string'
         OR v_defaults->>'icp' NOT IN ('events','trips','experiences','restaurants','hotels','art','play','other')
         OR (SELECT count(*) FROM jsonb_object_keys(v_defaults)) <> 1 THEN
        v_err := v_err || jsonb_build_object(
          'path','after_submit.booking_defaults.icp','code','bad_after_submit');
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', jsonb_array_length(v_err) = 0, 'errors', v_err);
END;
$$;
REVOKE ALL ON FUNCTION public.forms_validate_definition(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_validate_definition(jsonb) TO authenticated, service_role;

ALTER TABLE public.booking_form_handoffs
  ADD COLUMN claimed_at timestamptz,
  ADD COLUMN claim_id uuid;

CREATE FUNCTION public.booking_handoff_claim(
  p_token_sha256 text,
  p_scheduler_key text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  h public.booking_form_handoffs;
  s public.booking_scheduler_profiles;
BEGIN
  IF p_token_sha256 !~ '^[0-9a-f]{64}$' OR p_scheduler_key IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE public.booking_form_handoffs x
     SET claimed_at = now(), claim_id = extensions.gen_random_uuid()
   WHERE x.token_sha256 = p_token_sha256
     AND x.scheduler_key = p_scheduler_key
     AND x.expires_at > now()
     AND x.used_at IS NULL
     AND (x.claimed_at IS NULL OR x.claimed_at < now() - interval '2 minutes')
  RETURNING x.* INTO h;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO s
    FROM public.booking_scheduler_profiles x
   WHERE x.key = h.scheduler_key AND x.enabled;
  IF NOT FOUND THEN
    UPDATE public.booking_form_handoffs
       SET claimed_at = NULL, claim_id = NULL
     WHERE token_sha256 = h.token_sha256 AND claim_id = h.claim_id AND used_at IS NULL;
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'submission_id', h.form_submission_id,
    'claim_id', h.claim_id,
    'scheduler', jsonb_build_object(
      'key',s.key,'name',s.name,'audience',s.audience,'calendar_id',s.calendar_id,
      'time_zone',s.time_zone,'notify_to',s.notify_to,'duration_minutes',s.duration_minutes,
      'availability',s.availability),
    'payload', h.payload);
END;
$$;
REVOKE ALL ON FUNCTION public.booking_handoff_claim(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_handoff_claim(text, text) TO service_role;

CREATE FUNCTION public.booking_handoff_release(
  p_token_sha256 text,
  p_claim_id uuid
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.booking_form_handoffs
     SET claimed_at = NULL, claim_id = NULL
   WHERE token_sha256 = p_token_sha256
     AND claim_id = p_claim_id
     AND used_at IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_handoff_release(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_handoff_release(text, uuid) TO service_role;

-- A replay sees only the already-created booking summary. It can never recover
-- the saved answers from a consumed bearer.
CREATE FUNCTION public.booking_handoff_booked(p_token_sha256 text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('start', b.call_at, 'meet_url', b.meet_url)
    FROM public.booking_form_handoffs h
    JOIN public.book_call_leads b ON b.form_submission_id = h.form_submission_id
   WHERE h.token_sha256 = p_token_sha256
     AND h.used_at IS NOT NULL
     AND b.status <> 'cancelled'
   ORDER BY b.created_at DESC, b.id DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.booking_handoff_booked(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_handoff_booked(text) TO service_role;

CREATE UNIQUE INDEX book_call_leads_one_active_form_booking
  ON public.book_call_leads(form_submission_id)
  WHERE form_submission_id IS NOT NULL AND status <> 'cancelled';

CREATE OR REPLACE FUNCTION public.booking_handoff_mark_used(p_token_sha256 text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.booking_form_handoffs
     SET used_at = now(), claimed_at = NULL, claim_id = NULL
   WHERE token_sha256 = p_token_sha256 AND used_at IS NULL AND expires_at > now();
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_handoff_mark_used(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_handoff_mark_used(text) TO service_role;

COMMENT ON FUNCTION public.site_public_form(jsonb) IS
  '#4640: the public form projection includes only allowlisted after-submit routing; private booking defaults stay server-side.';
COMMENT ON FUNCTION public.booking_handoff_claim(text, text) IS
  '#4640: atomically claims one unexpired, unused form handoff for one scheduler for two minutes.';
COMMENT ON FUNCTION public.booking_handoff_release(text, uuid) IS
  '#4640: releases only the matching unused handoff claim after a pre-calendar booking failure.';
COMMENT ON FUNCTION public.booking_handoff_booked(text) IS
  '#4640: idempotent replay returns only an existing non-cancelled booking summary for a used handoff.';

COMMIT;
