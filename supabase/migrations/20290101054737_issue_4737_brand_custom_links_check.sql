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
-- Production held 0 non-empty custom_links on 3 Dec 2026 (126 brands), so the
-- constraint is added and validated in one step.
--
-- Idempotent. Rollback:
--   ALTER TABLE public.brands DROP CONSTRAINT brands_custom_links_valid;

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
        OR (e.value->>'url') !~ '^https://[^[:space:][:cntrl:]]+$'
        OR length(e.value->>'url') > 1000
    );
$function$;

COMMENT ON FUNCTION public.brand_custom_links_valid(jsonb) IS
  '#4737: true only when the value is an array of at most 10 {label, url} objects; label 1-80 trimmed chars without control characters; url https:// without whitespace or control characters, at most 1000 chars.';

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
