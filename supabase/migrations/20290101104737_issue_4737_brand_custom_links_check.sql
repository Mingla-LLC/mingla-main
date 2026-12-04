-- #4737 Hosts can add their own links to their brand page.
--
-- The Host editor writes brands.custom_links straight through PostgREST
-- (brandsService.updateBrand, RLS "Brand admin plus can update brands"), so a
-- client-only rule is bypassable. This adds the server-side guard the design
-- promises: an array of at most 10 {label, url} objects, each label 1-80
-- trimmed characters with no control characters, each url https:// only, no
-- whitespace or control characters, at most 1000 characters.
--
-- 10 / 80 (not the editor's 8 / 40) because ari_update_brand_context already
-- writes up to 10 links with 80-character labels (Seth, 3 Dec 2026: server
-- 10 / 80, editor 8 / 40, Ari unchanged).
--
-- #4737 rework (tester P3-4): invisible bidi controls (U+202A-U+202E,
-- U+2066-U+2069) and zero-width characters (U+200B, U+200C, U+200E, U+200F,
-- U+2060-U+2064, U+FEFF) are refused in labels; urls also refuse U+200D.
-- U+200D (zero-width joiner) stays legal in a label because emoji sequences
-- need it. The client rules (packages/brand-rendering/customLinks.ts) match.
--
-- #4737 rework (tester P2-2): ari_update_brand_context used to accept links
-- this check refuses (a url with a space after https://, a label with a
-- control character), which would now surface as a raw 23514. Its own
-- custom_links validation is patched in place to call brand_custom_links_valid,
-- so Ari refuses exactly what the table refuses, with its normal
-- invalid_custom_links error (mapped to friendly copy in agentSiteTools).
--
-- Production held 0 non-empty custom_links on 3 Dec 2026 (126 brands), so the
-- constraint is added and validated in one step.
--
-- Idempotent. Rollback:
--   ALTER TABLE public.brands DROP CONSTRAINT brands_custom_links_valid;
--   and re-apply ari_update_brand_context from
--   20280430011023_issue_1023_theme_fonts_and_gradients.sql.

CREATE OR REPLACE FUNCTION public.brand_custom_links_valid(p jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT p IS NOT NULL
    AND jsonb_typeof(p) = 'array'
    AND jsonb_array_length(p) <= 10
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(p) AS e(value)
      WHERE jsonb_typeof(e.value) IS DISTINCT FROM 'object'
        OR EXISTS (
          SELECT 1 FROM jsonb_object_keys(
            CASE WHEN jsonb_typeof(e.value) = 'object' THEN e.value ELSE '{}'::jsonb END
          ) AS k(key)
          WHERE k.key NOT IN ('label', 'url')
        )
        OR jsonb_typeof(e.value->'label') IS DISTINCT FROM 'string'
        OR jsonb_typeof(e.value->'url') IS DISTINCT FROM 'string'
        OR length(btrim(e.value->>'label')) NOT BETWEEN 1 AND 80
        OR (e.value->>'label') ~ '[[:cntrl:]]'
        OR (e.value->>'label') ~ '[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]'
        OR (e.value->>'url') !~ '^https://[^[:space:][:cntrl:]]+$'
        OR (e.value->>'url') ~ '[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]'
        OR length(e.value->>'url') > 1000
    );
$function$;

COMMENT ON FUNCTION public.brand_custom_links_valid(jsonb) IS
  '#4737: true only when the value is an array of at most 10 {label, url} objects; label 1-80 trimmed chars without control, bidi-override or zero-width characters (U+200D allowed for emoji); url https:// without whitespace, control, bidi or zero-width characters, at most 1000 chars.';

DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'brands'
      AND c.conname = 'brands_custom_links_valid'
  ) THEN
    ALTER TABLE public.brands
      ADD CONSTRAINT brands_custom_links_valid
      CHECK (public.brand_custom_links_valid(custom_links));
  END IF;
END
$do$;

COMMENT ON CONSTRAINT brands_custom_links_valid ON public.brands IS
  '#4737: custom links are at most 10 {label, url} objects with https urls; the Host editor caps at 8 links / 40-character labels, Ari at 10 / 80.';

-- #4737 rework (P2-2): Ari's custom_links validation becomes the table's own
-- rule. Checked in-place patch of the installed definition (the #4720
-- pattern): the old block must occur exactly once, or the migration fails.
-- CREATE OR REPLACE from pg_get_functiondef keeps owner, grants, comment,
-- SECURITY DEFINER and search_path.
-- (Statement-level function, the #4720 pattern: a DO block that EXECUTEs a
-- built-up statement is refused by the #1860 RLS gate, C7.)
CREATE FUNCTION pg_temp.issue_4737_patch(
  p_sig regprocedure,
  p_marker text,
  p_old text,
  p_new text
)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef(p_sig);
  v_count integer;
BEGIN
  IF position(p_marker IN v_def) > 0 THEN
    RETURN; -- already patched (re-run)
  END IF;
  v_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'issue_4737 patch precondition failed for %: old block found % times', p_sig, v_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

SELECT pg_temp.issue_4737_patch(
  'public.ari_update_brand_context(uuid,uuid,integer,text,jsonb,jsonb,jsonb)'::regprocedure,
  'public.brand_custom_links_valid(p_patch->''custom_links'')',
  $old$  IF p_patch ? 'custom_links' AND jsonb_typeof(p_patch->'custom_links') <> 'null' AND (
    jsonb_typeof(p_patch->'custom_links') <> 'array'
    OR jsonb_array_length(p_patch->'custom_links') > 10 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_patch->'custom_links') e
      WHERE jsonb_typeof(e) <> 'object'
        OR NOT public.brand_site_json_keys_allowed(e,ARRAY['label','url'])
        OR jsonb_typeof(e->'label') <> 'string'
        OR jsonb_typeof(e->'url') <> 'string'
        OR length(btrim(COALESCE(e->>'label',''))) NOT BETWEEN 1 AND 80
        OR COALESCE(e->>'url','') !~ '^https://' OR length(e->>'url') > 1000
    )) THEN RAISE EXCEPTION 'invalid_custom_links' USING ERRCODE = '22023'; END IF;$old$,
  $new$  -- #4737: the same rule as the brands_custom_links_valid check.
  IF p_patch ? 'custom_links' AND jsonb_typeof(p_patch->'custom_links') <> 'null'
    AND NOT public.brand_custom_links_valid(p_patch->'custom_links')
  THEN RAISE EXCEPTION 'invalid_custom_links' USING ERRCODE = '22023'; END IF;$new$
);

DROP FUNCTION pg_temp.issue_4737_patch(regprocedure, text, text, text);
