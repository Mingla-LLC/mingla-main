-- #4737 Hosts can add their own links to their brand page: executable PostgreSQL 17 proof.
--
-- MINGLA-INVARIANT: I-4737-CUSTOM-LINKS-SERVER-CHECK | issue #4737 | public.brands.custom_links is refused with check violation brands_custom_links_valid unless it is an array of at most 10 objects with exactly label and url strings, label 1-80 trimmed chars without control characters, url https:// without whitespace or control characters and at most 1000 chars.
--
--   K-0 the constraint exists on public.brands and calls brand_custom_links_valid.
--   K-1 a valid array of 10 links saves; [] saves.
--   K-2 a javascript: url is refused.
--   K-3 a data: url is refused.
--   K-4 an http:// url is refused.
--   K-5 11 links are refused.
--   K-6 an 81-character label is refused; an 80-character label saves.
--   K-7 an empty (whitespace-only) label is refused.
--   K-8 an extra key is refused.
--   K-9 a url with a space, a label with a newline, a non-object entry, a
--       non-string url and a 1001-char url are refused.
--
-- FAILS-ON-REVERT: without 20290101054737_issue_4737_brand_custom_links_check
-- K-0 fails (no constraint) and K-2..K-9 fail (the writes succeed).
-- Runs after the full replay. Read-only: BEGIN … ROLLBACK.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4737_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4737 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- Returns the violated constraint name, or NULL when the write succeeded.
CREATE FUNCTION public.t4737_try(p_links jsonb)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_constraint text;
BEGIN
  BEGIN
    UPDATE public.brands
    SET custom_links = p_links
    WHERE id = '47370000-0000-4000-9000-000000000010';
    RETURN NULL;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    RETURN COALESCE(v_constraint, '(unnamed)');
  END;
END
$f$;

CREATE FUNCTION public.t4737_links(p_n int)
RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'label', 'Link ' || g, 'url', 'https://example.com/' || g) ORDER BY g), '[]'::jsonb)
  FROM generate_series(1, p_n) AS g;
$f$;

INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at) VALUES
  ('47370000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'custom-links-4737@example.test', now(), now());
INSERT INTO public.creator_accounts (id, email)
VALUES ('47370000-0000-4000-8000-000000000001', 'custom-links-4737@example.test');
INSERT INTO public.brands (
  id, account_id, name, slug, default_currency, payment_provider,
  payment_country, pricing_region, pricing_currency
) VALUES (
  '47370000-0000-4000-9000-000000000010', '47370000-0000-4000-8000-000000000001',
  'Lantern Room 4737', 'lantern-room-4737', 'NGN', 'paystack', 'NG', 'NG', 'NGN'
);

DO $checks$
DECLARE
  c CONSTANT text := 'brands_custom_links_valid';
  v_def text;
BEGIN
  SELECT pg_catalog.pg_get_constraintdef(k.oid)
  INTO v_def
  FROM pg_catalog.pg_constraint k
  JOIN pg_catalog.pg_class t ON t.oid = k.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public' AND t.relname = 'brands'
    AND k.conname = c AND k.contype = 'c' AND k.convalidated;
  PERFORM public.t4737_ok(v_def LIKE '%brand_custom_links_valid(custom_links)%',
    'K-0 validated constraint brands_custom_links_valid calls brand_custom_links_valid');

  PERFORM public.t4737_ok(public.t4737_try(public.t4737_links(10)) IS NULL,
    'K-1 a valid array of 10 links saves');
  PERFORM public.t4737_ok(
    (SELECT jsonb_array_length(custom_links) FROM public.brands
     WHERE id = '47370000-0000-4000-9000-000000000010') = 10,
    'K-1 the 10 links are stored');
  PERFORM public.t4737_ok(public.t4737_try('[]'::jsonb) IS NULL, 'K-1 [] saves');

  PERFORM public.t4737_ok(
    public.t4737_try('[{"label":"Hi","url":"javascript:alert(1)"}]'::jsonb) = c,
    'K-2 javascript: url refused');
  PERFORM public.t4737_ok(
    public.t4737_try('[{"label":"Hi","url":"data:text/html,<b>x</b>"}]'::jsonb) = c,
    'K-3 data: url refused');
  PERFORM public.t4737_ok(
    public.t4737_try('[{"label":"Hi","url":"http://example.com"}]'::jsonb) = c,
    'K-4 http:// url refused');
  PERFORM public.t4737_ok(public.t4737_try(public.t4737_links(11)) = c,
    'K-5 11 links refused');
  PERFORM public.t4737_ok(
    public.t4737_try(jsonb_build_array(jsonb_build_object(
      'label', repeat('a', 81), 'url', 'https://example.com'))) = c,
    'K-6 81-character label refused');
  PERFORM public.t4737_ok(
    public.t4737_try(jsonb_build_array(jsonb_build_object(
      'label', repeat('a', 80), 'url', 'https://example.com'))) IS NULL,
    'K-6 80-character label saves');
  PERFORM public.t4737_ok(
    public.t4737_try('[{"label":"   ","url":"https://example.com"}]'::jsonb) = c,
    'K-7 whitespace-only label refused');
  PERFORM public.t4737_ok(
    public.t4737_try('[{"label":"Hi","url":"https://example.com","icon":"x"}]'::jsonb) = c,
    'K-8 extra key refused');
  PERFORM public.t4737_ok(
    public.t4737_try('[{"label":"Hi","url":"https://exa mple.com"}]'::jsonb) = c,
    'K-9 url with a space refused');
  PERFORM public.t4737_ok(
    public.t4737_try('[{"label":"Hi\nthere","url":"https://example.com"}]'::jsonb) = c,
    'K-9 label with a newline refused');
  PERFORM public.t4737_ok(
    public.t4737_try('["https://example.com"]'::jsonb) = c,
    'K-9 non-object entry refused');
  PERFORM public.t4737_ok(
    public.t4737_try('[{"label":"Hi","url":5}]'::jsonb) = c,
    'K-9 non-string url refused');
  PERFORM public.t4737_ok(
    public.t4737_try(jsonb_build_array(jsonb_build_object(
      'label', 'Hi', 'url', 'https://example.com/' || repeat('a', 981)))) = c,
    'K-9 1001-character url refused');
  PERFORM public.t4737_ok(
    public.t4737_try('{"label":"Hi","url":"https://example.com"}'::jsonb) = c,
    'K-9 an object instead of an array refused');
END
$checks$;

ROLLBACK;
