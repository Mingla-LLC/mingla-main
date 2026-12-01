-- Issue #4238: the "Where can we see your business online?" question (field
-- type social) accepts what people actually type.
--
-- Paid Host demo leads were quitting on this question: "siroccolagos.com",
-- "www.siroccolagos.com" and "instagram.com/name" were refused, and so was any
-- name with a space or a hyphen. The rule now never refuses a real answer:
--   * a link with or without https://, a domain, an @name or a profile link
--     becomes a working link ({platform, url});
--   * anything else is kept as typed ({platform, text}) for the team to look up;
--   * only an empty answer (invalid) or one over 300 characters (too_long) fails.
--
-- forms_social_value is the SQL mirror of formsContract.ts socialOf (#4452
-- I-4452-ONE-FORM-RULESET); forms_validate_answers is redefined with only its
-- social branch changed. issue_4452_forms_contract_parity proves page, edge
-- and SQL agree on the regenerated vectors.
--
-- ROLLBACK (manual): re-run the forms_validate_answers definition from
-- 20280712004452_issue_4452_forms_core.sql, then
--   DROP FUNCTION public.forms_social_value(text, text);

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.forms_social_value(p_platform text, p_value text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $fn$
DECLARE
  v_s text;
  v_h text;
BEGIN
  IF p_platform IS NULL OR p_value IS NULL
     OR p_platform NOT IN ('instagram','tiktok','youtube','website') THEN
    RETURN jsonb_build_object('code', 'invalid');
  END IF;
  v_s := public.forms_clean_text(p_value, false);
  IF v_s = '' THEN RETURN jsonb_build_object('code', 'invalid'); END IF;
  IF length(v_s) > 300 THEN RETURN jsonb_build_object('code', 'too_long'); END IF;
  IF v_s ~* '^https?://[^ ]+$' THEN RETURN jsonb_build_object('url', v_s); END IF;
  IF p_platform = 'website' THEN
    IF v_s ~* '^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}(/[^ ]*)?$' THEN
      RETURN jsonb_build_object('url', 'https://' || v_s);
    END IF;
    RETURN jsonb_build_object('text', v_s);
  END IF;
  IF v_s ~* '^(www\.|m\.)?(instagram\.com|tiktok\.com|youtube\.com|youtu\.be)(/[^ ]*)?$'
     OR (v_s ~* '^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}(/[^ ]*)?$'
         AND (strpos(v_s, '/') > 0 OR v_s ~* '\.(com|ng|net|org|co|io|africa|biz|info|uk)$')) THEN
    RETURN jsonb_build_object('url', 'https://' || v_s);
  END IF;
  v_h := regexp_replace(v_s, '^@+', '');
  IF v_h ~ '^[A-Za-z0-9_.]{2,30}$' THEN
    RETURN jsonb_build_object('url', CASE p_platform
      WHEN 'instagram' THEN 'https://instagram.com/' || v_h
      WHEN 'tiktok' THEN 'https://tiktok.com/@' || v_h
      ELSE 'https://youtube.com/@' || v_h END);
  END IF;
  RETURN jsonb_build_object('text', v_s);
END;
$fn$;

REVOKE ALL ON FUNCTION public.forms_social_value(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_social_value(text, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.forms_social_value(text, text) IS
  '#4238: the SQL mirror of formsContract.ts socialOf: {url}, {text} (kept as typed) or {code: invalid|too_long}. Pure.';

CREATE OR REPLACE FUNCTION public.forms_validate_answers(p_def jsonb, p_answers jsonb, p_today date) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $fn$
DECLARE
  v_fields jsonb := CASE WHEN jsonb_typeof(p_def->'fields') = 'array' THEN p_def->'fields' ELSE '[]'::jsonb END;
  v_errs   jsonb := '[]'::jsonb;
  v_vals   jsonb := '{}'::jsonb;
  v_f      jsonb;
  v_k      text;
  v_t      text;
  v_v      jsonb;
  v_s      text;
  v_empty  boolean;
  v_email  text;
  v_name   text;
  v_first  text;
  v_phone  jsonb;
  v_consent boolean := false;
  v_domain text;
  v_url    text;
  v_soc    jsonb;
  v_from   text;
  v_to     text;
  v_city   jsonb;
  v_today  text := to_char(p_today, 'YYYY-MM-DD');
BEGIN
  IF p_answers IS NULL OR jsonb_typeof(p_answers) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('key', '_', 'code', 'not_object')));
  END IF;
  -- R-21 backstop (the edge function enforces the exact 16 KB first).
  IF octet_length(p_answers::text) > 20480 THEN
    RETURN jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('key', '_', 'code', 'too_large')));
  END IF;
  -- R-20: unknown keys.
  FOR v_k IN SELECT k FROM jsonb_object_keys(p_answers) k
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_fields) f WHERE f->>'key' = k) LOOP
    v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'unknown_field');
  END LOOP;

  FOR v_f IN SELECT f FROM jsonb_array_elements(v_fields) WITH ORDINALITY AS t(f, o) ORDER BY o LOOP
    IF NOT public.forms_field_visible(v_fields, v_f, p_answers) THEN CONTINUE; END IF;  -- R-19
    v_k := v_f->>'key';
    v_t := v_f->>'type';
    v_v := p_answers->v_k;
    IF v_t = 'consent' THEN
      v_consent := COALESCE(v_v = 'true'::jsonb, false);                                  -- R-18
      v_vals := v_vals || jsonb_build_object(v_k, v_consent);
      CONTINUE;
    END IF;
    v_empty := v_v IS NULL OR jsonb_typeof(v_v) = 'null'
      OR (jsonb_typeof(v_v) = 'string' AND public.forms_clean_text(v_v #>> '{}', v_t = 'long') = '')
      OR (jsonb_typeof(v_v) = 'array' AND jsonb_array_length(v_v) = 0);
    IF v_empty THEN
      IF v_f->'required' = 'true'::jsonb THEN
        v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'required');
      END IF;
      CONTINUE;
    END IF;
    CASE v_t
      WHEN 'name' THEN
        v_s := CASE WHEN jsonb_typeof(v_v) = 'string' THEN public.forms_clean_text(v_v #>> '{}', false) ELSE '' END;
        IF length(v_s) < 2 OR length(v_s) > 80 THEN
          v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'invalid');
        ELSE
          v_vals := v_vals || jsonb_build_object(v_k, v_s);
          v_name := v_s;
          v_first := split_part(v_s, ' ', 1);
        END IF;
      WHEN 'email' THEN
        IF jsonb_typeof(v_v) <> 'string' THEN
          v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'invalid');
        ELSE
          v_s := lower(public.forms_clean_text(v_v #>> '{}', false));
          IF v_s = '' THEN
            v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'required');
          ELSIF length(v_s) > 254 OR v_s !~ E'^[^ \t\n\r\f\x0B@]+@[^ \t\n\r\f\x0B@]+\\.[a-z]{2,}$' THEN
            v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'invalid');
          ELSE
            v_domain := substr(v_s, length(v_s) - strpos(reverse(v_s), '@') + 2);
            IF v_domain IN ('gmial.com','gamil.com','gmal.com','gmail.co','yaho.com','yahooo.com',
                            'hotmial.com','outlok.com','iclod.com') THEN
              v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'typo');           -- R-10
            ELSE
              v_vals := v_vals || jsonb_build_object(v_k, v_s);
              v_email := v_s;
            END IF;
          END IF;
        END IF;
      WHEN 'phone' THEN
        v_phone := public.forms_phone_e164(v_v);
        IF v_phone IS NULL THEN
          v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'invalid');
        ELSE
          v_vals := v_vals || jsonb_build_object(v_k, v_phone->'e164');
        END IF;
      WHEN 'short', 'long' THEN
        IF jsonb_typeof(v_v) <> 'string' THEN
          v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'invalid');
        ELSE
          v_s := public.forms_clean_text(v_v #>> '{}', v_t = 'long');
          IF length(v_s) > (CASE WHEN v_t = 'short' THEN 120 ELSE 2000 END) THEN
            v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'too_long');
          ELSE
            v_vals := v_vals || jsonb_build_object(v_k, v_s);
          END IF;
        END IF;
      WHEN 'single', 'dropdown' THEN
        IF v_t = 'dropdown' AND v_f->'source' = '"google_city"'::jsonb THEN
          IF jsonb_typeof(v_v) <> 'object' OR jsonb_typeof(v_v->'label') IS DISTINCT FROM 'string' THEN
            v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'invalid');
          ELSE
            v_s := public.forms_clean_text(v_v->>'label', false);
            IF length(v_s) < 2 OR length(v_s) > 120 OR EXISTS (
                 SELECT 1 FROM unnest(ARRAY['city','region','country']) c
                  WHERE v_v ? c AND jsonb_typeof(v_v->c) <> 'null'
                    AND (jsonb_typeof(v_v->c) <> 'string' OR length(v_v->>c) > 80)) THEN
              v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'invalid');
            ELSE
              v_city := jsonb_build_object('label', v_s);
              IF jsonb_typeof(v_v->'city') = 'string' THEN v_city := v_city || jsonb_build_object('city', public.forms_clean_text(v_v->>'city', false)); END IF;
              IF jsonb_typeof(v_v->'region') = 'string' THEN v_city := v_city || jsonb_build_object('region', public.forms_clean_text(v_v->>'region', false)); END IF;
              IF jsonb_typeof(v_v->'country') = 'string' THEN v_city := v_city || jsonb_build_object('country', public.forms_clean_text(v_v->>'country', false)); END IF;
              IF v_v->'free' = 'true'::jsonb THEN v_city := v_city || '{"free":true}'::jsonb; END IF;
              v_vals := v_vals || jsonb_build_object(v_k, v_city);
            END IF;
          END IF;
        ELSIF jsonb_typeof(v_v) <> 'string' OR NOT COALESCE(v_f->'options' @> jsonb_build_array(v_v), false) THEN
          v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'bad_option');
        ELSE
          v_vals := v_vals || jsonb_build_object(v_k, v_v);
        END IF;
      WHEN 'multi' THEN
        IF jsonb_typeof(v_v) <> 'array'
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_v) x
                       WHERE jsonb_typeof(x) <> 'string' OR NOT COALESCE(v_f->'options' @> jsonb_build_array(x), false))
           OR (SELECT count(DISTINCT x) FROM jsonb_array_elements(v_v) x) <> jsonb_array_length(v_v) THEN
          v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'bad_option');
        ELSE
          v_vals := v_vals || jsonb_build_object(v_k, v_v);
        END IF;
      WHEN 'social' THEN
        -- #4238: forms_social_value is the mirror of formsContract.ts socialOf.
        v_soc := jsonb_build_object('code', 'invalid');
        IF jsonb_typeof(v_v) = 'object' AND jsonb_typeof(v_v->'value') = 'string'
           AND jsonb_typeof(v_v->'platform') = 'string' THEN
          v_soc := public.forms_social_value(v_v->>'platform', v_v->>'value');
        END IF;
        IF v_soc ? 'code' THEN
          v_errs := v_errs || jsonb_build_object('key', v_k, 'code', v_soc->>'code');
        ELSE
          v_vals := v_vals || jsonb_build_object(v_k, jsonb_build_object('platform', v_v->'platform') || v_soc);
        END IF;
      WHEN 'date' THEN
        v_from := CASE WHEN jsonb_typeof(v_v) = 'string' THEN v_v #>> '{}'
                       WHEN jsonb_typeof(v_v) = 'object' AND jsonb_typeof(v_v->'from') = 'string' THEN v_v->>'from' END;
        v_to := CASE WHEN jsonb_typeof(v_v) = 'object' AND jsonb_typeof(v_v->'to') = 'string' THEN v_v->>'to' END;
        IF v_from IS NULL OR NOT public.forms_real_date(v_from)
           OR (v_to IS NOT NULL AND (NOT public.forms_real_date(v_to) OR v_to < v_from)) THEN
          v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'invalid');
        ELSIF v_from < v_today THEN
          v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'past_date');
        ELSE
          v_vals := v_vals || jsonb_build_object(v_k, CASE WHEN v_to IS NULL THEN jsonb_build_object('from', v_from)
                                                           ELSE jsonb_build_object('from', v_from, 'to', v_to) END);
        END IF;
      ELSE
        v_errs := v_errs || jsonb_build_object('key', v_k, 'code', 'invalid');
    END CASE;
  END LOOP;

  SELECT COALESCE(jsonb_agg(e ORDER BY e->>'key' COLLATE "C", e->>'code' COLLATE "C"), '[]'::jsonb)
    INTO v_errs FROM jsonb_array_elements(v_errs) e;
  IF jsonb_array_length(v_errs) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'errors', v_errs, 'values', '{}'::jsonb, 'email', NULL, 'name', NULL,
      'first_name', NULL, 'phone_e164', NULL, 'phone_country', NULL, 'consent', false);
  END IF;
  RETURN jsonb_build_object('ok', true, 'errors', '[]'::jsonb, 'values', v_vals, 'email', v_email, 'name', v_name,
    'first_name', v_first, 'phone_e164', v_phone->'e164', 'phone_country', v_phone->'country', 'consent', v_consent);
END;
$fn$;

COMMENT ON FUNCTION public.forms_validate_answers(jsonb, jsonb, date) IS '#4452 R-8…R-24: the SQL mirror of formsContract.ts validateAnswers (same codes and normalised values). Pure. #4238: social answers via forms_social_value.';

COMMIT;
