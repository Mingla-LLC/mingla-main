-- #4847 M40: a setup request keeps the words the person wrote for its email (Seth 13 Dec: "even when you select a
-- template you should be able to edit it"). The card Email sheet's "Setup request" template and the Send setup
-- request composer let the person edit the subject, the headline and the words before and after the setup link; the
-- pack version stays the source of the link, the checklist, the button and the reminders.
--
--   crm_upload_tokens.email_words        {subject?, headline?, before?, after?} as sent (rich_text blocks), or null
--                                        when the pack's own words went. Capped at 64 KB.
--   setup_request_words_set(req, words)  service role (setup-request send): keeps them on a setup request.
--
-- MINGLA-INVARIANT: I-SETUP-EMAIL-WORDS-SERVICE-ONLY | issue #4847 | only the service role writes a setup request's
--   own email words (setup_request_words_set); a person cannot; the words are an object of the four known parts
--   only. Test: issue_4847_setup_email_words.implementor.pg17.test.sql.
--
-- Probe M40:
--   before: select count(*) from information_schema.columns where table_name = 'crm_upload_tokens' and column_name = 'email_words'; -- 0
--   after:  the same -- 1; select count(*) from public.crm_upload_tokens where email_words is not null; -- 0
-- Rollback: DROP FUNCTION setup_request_words_set(uuid, jsonb); ALTER TABLE crm_upload_tokens DROP COLUMN email_words.

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.crm_upload_tokens
  ADD COLUMN email_words jsonb
    CHECK (email_words IS NULL OR (jsonb_typeof(email_words) = 'object'
           AND email_words - ARRAY['subject', 'headline', 'before', 'after'] = '{}'::jsonb
           AND octet_length(email_words::text) <= 65536));

CREATE FUNCTION public.setup_request_words_set(p_request uuid, p_words jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_words IS NOT NULL AND (jsonb_typeof(p_words) <> 'object'
      OR p_words - ARRAY['subject', 'headline', 'before', 'after'] <> '{}'::jsonb) THEN
    RAISE EXCEPTION 'invalid_words: The setup email words are subject, headline, before and after only.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_upload_tokens t SET email_words = NULLIF(p_words, '{}'::jsonb) WHERE t.id = p_request AND t.kind = 'setup';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That setup request is no longer here.' USING ERRCODE = 'P0002'; END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.setup_request_words_set(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.setup_request_words_set(uuid, jsonb) TO service_role;

COMMIT;
