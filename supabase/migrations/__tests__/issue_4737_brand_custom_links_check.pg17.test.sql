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
--   K-11 (rework, P3-4) a label with U+202E (bidi override) or U+200B (zero
--        width space), and a url with U+200B or U+200D, are refused; a label
--        with an emoji ZWJ sequence (U+200D) saves.
--   A-1 (rework, P2-2) ari_update_brand_context calls brand_custom_links_valid
--       and no longer carries its own looser url rule.
--   A-2 Ari refuses a url with a space after https://, a label with a control
--       character and a label with a bidi override as invalid_custom_links
--       (its friendly error), never a raw 23514; a valid link still saves.
--
-- FAILS-ON-REVERT: without 20290101104737_issue_4737_brand_custom_links_check
-- K-0 fails (no constraint) and K-2..K-11 fail (the writes succeed); without
-- the Ari patch A-1 fails and A-2 sees a raw 23514, not invalid_custom_links.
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

  PERFORM public.t4737_ok(
    public.t4737_try(jsonb_build_array(jsonb_build_object(
      'label', 'Menu' || U&'\202E' || 'unem', 'url', 'https://example.com'))) = c,
    'K-11 label with a bidi override refused');
  PERFORM public.t4737_ok(
    public.t4737_try(jsonb_build_array(jsonb_build_object(
      'label', 'Me' || U&'\200B' || 'nu', 'url', 'https://example.com'))) = c,
    'K-11 label with a zero-width space refused');
  PERFORM public.t4737_ok(
    public.t4737_try(jsonb_build_array(jsonb_build_object(
      'label', 'Menu', 'url', 'https://exam' || U&'\200B' || 'ple.com'))) = c,
    'K-11 url with a zero-width space refused');
  PERFORM public.t4737_ok(
    public.t4737_try(jsonb_build_array(jsonb_build_object(
      'label', 'Menu', 'url', 'https://exam' || U&'\200D' || 'ple.com'))) = c,
    'K-11 url with a zero-width joiner refused');
  PERFORM public.t4737_ok(
    public.t4737_try(jsonb_build_array(jsonb_build_object(
      'label', 'Family night ' || U&'\+01F468\200D\+01F469\200D\+01F467',
      'url', 'https://example.com'))) IS NULL,
    'K-11 label with an emoji ZWJ sequence saves');
END
$checks$;

-- A-1 / A-2: Ari refuses exactly what the table refuses, with its own error.
DO $ari$
DECLARE
  v_sig regprocedure := to_regprocedure(
    'public.ari_update_brand_context(uuid,uuid,integer,text,jsonb,jsonb,jsonb)');
  v_def text;
  v_owner uuid := '47370000-0000-4000-8000-000000000001';
  v_admin uuid := '47370000-0000-4000-8000-000000000002';
  v_brand uuid := '47370000-0000-4000-9000-000000000010';
  v_conversation uuid := '47370000-0000-4000-a000-000000000021';
  v_op uuid;
  v_rev text;
  v_plan integer := 1;
  v_patch jsonb;
  v_case record;
  v_err text;
  v_state text;
BEGIN
  IF v_sig IS NULL OR to_regclass('public.agent_pending_actions') IS NULL THEN
    -- Only the stub-schema smoke run lands here; CI runs after the full replay.
    RAISE NOTICE 'SKIP  A-1/A-2 (no Ari schema in this database)';
    RETURN;
  END IF;
  v_def := pg_catalog.pg_get_functiondef(v_sig);
  PERFORM public.t4737_ok(
    position('public.brand_custom_links_valid(p_patch->''custom_links'')' IN v_def) > 0
      AND position('COALESCE(e->>''url'','''') !~ ''^https://''' IN v_def) = 0,
    'A-1 ari_update_brand_context uses brand_custom_links_valid');

  INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at) VALUES
    (v_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'custom-links-admin-4737@example.test', now(), now());
  INSERT INTO public.admin_users (email, role, status, accepted_at)
  VALUES ('custom-links-admin-4737@example.test', 'admin', 'active', now());
  INSERT INTO public.agent_conversations (id, user_id, brand_id) VALUES (v_conversation, v_owner, v_brand);
  DELETE FROM public.brand_site_service_config;
  INSERT INTO public.brand_site_service_config (
    config_key, cms_origin, public_runtime_origin, public_host_suffix,
    configured_by, configured_at, updated_by, updated_at
  ) VALUES (
    'sites_v1', 'https://studio.sites.usemingla.com', 'https://www.sites.usemingla.com',
    'sites.usemingla.com', v_admin, now(), v_admin, now());
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin)::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM public.brand_site_admin_grant(v_brand, 'rollout', NULL);
  INSERT INTO public.brand_site_plans (brand_id, revision, offerings_selected, story, started_by, updated_by)
  VALUES (v_brand, 1, ARRAY[]::text[],
    '{"who":"Neighbours","why":"Owner-led nights","main_action":"Join the next event"}', v_owner, v_owner);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner)::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);

  FOR v_case IN
    SELECT * FROM (VALUES
      ('A-2 url with a space after https://',
       jsonb_build_array(jsonb_build_object('label', 'Menu', 'url', 'https://example.com/a b'))),
      ('A-2 label with a control character',
       jsonb_build_array(jsonb_build_object('label', 'Me' || chr(7) || 'nu', 'url', 'https://example.com'))),
      ('A-2 label with a bidi override',
       jsonb_build_array(jsonb_build_object('label', 'Menu' || U&'\202E', 'url', 'https://example.com')))
    ) AS t(label, links)
  LOOP
    v_patch := jsonb_build_object('custom_links', v_case.links);
    v_rev := public.brand_context_completeness_internal(v_brand)->>'context_revision';
    v_op := gen_random_uuid();
    INSERT INTO public.agent_pending_actions (id, user_id, conversation_id, tool_name, tool_args, status,
      source, related_brand_id, server_proposed_at, execution_attested_at)
    VALUES (v_op, v_owner, v_conversation, 'update_brand_context',
      jsonb_build_object('brand_id', v_brand, 'expected_plan_revision', v_plan,
        'expected_context_revision', v_rev, 'patch', v_patch, 'exceptions', '[]'::jsonb,
        'evidence', '{"source_type":"owner"}'::jsonb),
      'executing', 'ari', v_brand, now(), now());
    v_err := NULL;
    v_state := NULL;
    BEGIN
      PERFORM public.ari_update_brand_context(v_op, v_brand, v_plan, v_rev, v_patch, '[]'::jsonb,
        '{"source_type":"owner"}'::jsonb);
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
      v_state := SQLSTATE;
    END;
    PERFORM public.t4737_ok(v_err = 'invalid_custom_links' AND v_state = '22023',
      v_case.label || ' refused as invalid_custom_links (got ' || COALESCE(v_state, 'no error')
        || ' ' || COALESCE(v_err, '') || ')');
  END LOOP;

  v_patch := jsonb_build_object('custom_links',
    jsonb_build_array(jsonb_build_object('label', 'Menu', 'url', 'https://example.com/menu')));
  v_rev := public.brand_context_completeness_internal(v_brand)->>'context_revision';
  v_op := gen_random_uuid();
  INSERT INTO public.agent_pending_actions (id, user_id, conversation_id, tool_name, tool_args, status,
    source, related_brand_id, server_proposed_at, execution_attested_at)
  VALUES (v_op, v_owner, v_conversation, 'update_brand_context',
    jsonb_build_object('brand_id', v_brand, 'expected_plan_revision', v_plan,
      'expected_context_revision', v_rev, 'patch', v_patch, 'exceptions', '[]'::jsonb,
      'evidence', '{"source_type":"owner"}'::jsonb),
    'executing', 'ari', v_brand, now(), now());
  PERFORM public.ari_update_brand_context(v_op, v_brand, v_plan, v_rev, v_patch, '[]'::jsonb,
    '{"source_type":"owner"}'::jsonb);
  PERFORM public.t4737_ok(
    (SELECT custom_links FROM public.brands WHERE id = v_brand)
      = '[{"label":"Menu","url":"https://example.com/menu"}]'::jsonb,
    'A-2 a valid link still saves through Ari');

  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$ari$;

ROLLBACK;
