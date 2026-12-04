-- Issue #4607 (items 17-19): Mingla Sites serve every venue category, and the
-- Speakeasy design.
--
-- Why: #4490 widened venue_listings.venue_category from four values to nine
-- (bar_lounge, club, cafe, event_space, coworking joined). Every Sites read that
-- decides "does this brand have one verified venue?" still hard-coded the old
-- lists, so a verified bar counted as no venue at all: no menu on the website,
-- no reservation block, no table times, no booking bar.
--
-- Invariant I-SITES-VENUE-CATEGORIES-ONE-OWNER (owned by
-- __tests__/issue_4607_sites_venue_categories.implementor.pg17.test.sql): every
-- Sites SQL read that filters venue categories calls
-- public.brand_site_venue_format(); no brand_site_% function body carries a
-- literal venue_category IN (...) list, and every value of the venue_listings
-- category CHECK maps to a site format.
--
-- What changes (static SQL; no table, column or policy change; one flag row, seeded off):
--   1. public.brand_site_venue_format(text): the ONE owner of category -> site
--      format (Seth, 4 Dec 2026: club -> restaurants, event_space -> play).
--   2. public.brand_site_compose_facts_for_brand(uuid) is replaced: venues are
--      grouped by site FORMAT (restaurants | play | art | hotels), not by raw
--      category. Each format row keeps count, venue_id and reservations_on
--      (one venue only, v2 §4.1 rule 3) and adds `categories` (the raw
--      categories, for the Speakeasy style pick) and `spaces` (active hireable
--      spaces of the one venue). A bar AND a restaurant now count 2 under
--      restaurants. The rest of the body is verbatim from 20280807094453.
--   3. public.brand_site_venue_slots_for_brand(uuid,uuid,integer,integer) and
--      public.brand_site_booking_target(uuid,text,uuid) are replaced with the
--      category list swapped for the mapper (bookable formats: not hotels).
--      Bodies otherwise verbatim (20280807094453, 20280807044453).
--      public.brand_site_venue_slots(uuid,...) is already a wrapper over the
--      brand twin (20280807094453) and is not re-issued.
--   4. public.brand_site_venue_photos_for_brand(uuid) (new): the brand's
--      verified venues' gallery photos (place_pool.business_gallery_urls), at
--      most 24, owner order, only files under this brand's own
--      brand_covers/<brand_id>/ prefix. Service role only.
--   5. public.brand_site_venue_spaces_projection(uuid) (new): the site's one
--      verified venue's active, hireable spaces for the Rooms block (at most
--      6), with the venue and brand slugs; NULL unless exactly one verified
--      venue of a site format. Service role only.
--   6. public.brand_site_design_keys() is replaced to add 'speakeasy' (the
--      I-SITES-DESIGN-KEYS-ONE-LIST list, equal to site-contracts DESIGN_KEYS).
--   7. SITES_VENUE_PHOTOS, seeded OFF (the one data row): while off, Build and
--      "Bring in my brand and venue photos" bring in no venue photos (storage
--      growth stays controlled, Standing hold #1643). brand_site_flag_brands
--      accepts it and brand_site_flag_on(flag, brand) knows it (per-brand
--      allowlist). The other three flags are unchanged.
--
-- Rollout: apply before deploying brand-site-control (designPass.ts reads the
-- format keys) and brand-site-cms-callback (the spaces projection). The edge
-- reader also accepts the old category keys for one release.

BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── 1. The category -> site format owner ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.brand_site_venue_format(p_category text)
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE p_category
    WHEN 'restaurant' THEN 'restaurants'
    WHEN 'bar_lounge' THEN 'restaurants'
    WHEN 'club' THEN 'restaurants'
    WHEN 'cafe' THEN 'restaurants'
    WHEN 'play' THEN 'play'
    WHEN 'coworking' THEN 'play'
    WHEN 'event_space' THEN 'play'
    WHEN 'creative_and_arts' THEN 'art'
    WHEN 'stay' THEN 'hotels'
    ELSE NULL
  END
$function$;

-- ── 2. Composer facts, grouped by site format ─────────────────────────────
CREATE OR REPLACE FUNCTION public.brand_site_compose_facts_for_brand(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_brand record;
  v_venues jsonb;
  v_menu boolean;
  v_stays integer := 0;
  v_reviews bigint;
BEGIN
  IF p_brand_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO v_brand FROM public.brand_site_brand_by_id(p_brand_id);
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Verified venues per site format: the count, and the one venue's id,
  -- reservation switch and hireable spaces only when there is exactly one
  -- (v2 §4.1 rule 3). `categories` names the raw categories (Speakeasy pick).
  SELECT COALESCE(jsonb_object_agg(c.format, jsonb_build_object(
      'count', c.n,
      'venue_id', CASE WHEN c.n = 1 THEN c.only_id END,
      'reservations_on', CASE WHEN c.n = 1 THEN c.only_reservations END,
      'categories', to_jsonb(c.categories),
      'spaces', CASE WHEN c.n = 1 THEN (
        SELECT count(*) FROM public.venue_spaces sp
        WHERE sp.venue_id = c.only_id AND sp.brand_id = v_brand.brand_id
          AND sp.is_active AND sp.archived_at IS NULL AND sp.can_be_hired) END)), '{}'::jsonb)
  INTO v_venues
  FROM (
    SELECT public.brand_site_venue_format(v.venue_category) AS format, count(*) AS n,
      (array_agg(v.id ORDER BY v.id))[1] AS only_id,
      bool_or(COALESCE(r.reservations_enabled, false)) AS only_reservations,
      array_agg(DISTINCT v.venue_category ORDER BY v.venue_category) AS categories
    FROM public.venue_listings v
    LEFT JOIN public.venue_reservation_settings r ON r.venue_id = v.id
    WHERE v.brand_id = v_brand.brand_id AND v.claim_status = 'verified'
      AND public.brand_site_venue_format(v.venue_category) IS NOT NULL
    GROUP BY public.brand_site_venue_format(v.venue_category)
  ) c;

  SELECT EXISTS (
    SELECT 1 FROM public.menus m JOIN public.menu_items i ON i.menu_id = m.id
    WHERE m.brand_id = v_brand.brand_id AND m.is_active)
  INTO v_menu;

  IF public.brand_site_stay_flags_on() THEN
    SELECT count(*) INTO v_stays
    FROM public.stay_offerings o
    WHERE o.brand_id = v_brand.brand_id AND o.status = 'live' AND o.archived_at IS NULL;
  END IF;

  SELECT count(*) INTO v_reviews
  FROM public.place_reviews pr
  WHERE pr.moderation_status = 'approved'
    AND pr.place_pool_id IN (
      SELECT v.place_pool_id FROM public.venue_listings v
      WHERE v.brand_id = v_brand.brand_id AND v.claim_status = 'verified' AND v.place_pool_id IS NOT NULL);

  RETURN jsonb_build_object(
    'venues', v_venues,
    'published_menu', COALESCE(v_menu, false),
    'live_stay_offerings', COALESCE(v_stays, 0),
    'mingla_reviews', COALESCE(v_reviews, 0));
END;
$function$;

-- ── 3a. Table slots by brand (the site read wraps this) ──────────────────
CREATE OR REPLACE FUNCTION public.brand_site_venue_slots_for_brand(
  p_brand_id uuid, p_venue_id uuid, p_party_size integer, p_days integer
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_brand record;
  v_venue record;
  v_tz text;
  v_today date;
  v_days jsonb;
BEGIN
  IF p_brand_id IS NULL OR p_venue_id IS NULL OR p_party_size IS NULL OR p_days IS NULL
     OR p_party_size NOT BETWEEN 1 AND 20 OR p_days NOT BETWEEN 3 AND 14 THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_brand FROM public.brand_site_brand_by_id(p_brand_id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT v.id, v.slug, v.name INTO v_venue
  FROM public.venue_listings v
  JOIN public.venue_reservation_settings r ON r.venue_id = v.id AND r.reservations_enabled
  WHERE v.id = p_venue_id AND v.brand_id = v_brand.brand_id AND v.claim_status = 'verified'
    AND public.brand_site_venue_format(v.venue_category) IN ('restaurants', 'play', 'art');
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT public.brand_site_zone_or_utc(c.iana_timezone) INTO v_tz
  FROM public.venue_availability_config c WHERE c.venue_id = v_venue.id;
  v_tz := COALESCE(v_tz, 'UTC');
  v_today := (now() AT TIME ZONE v_tz)::date;

  SELECT COALESCE(jsonb_agg(d.day ORDER BY d.local_date), '[]'::jsonb) INTO v_days
  FROM (
    SELECT (v_today + g.i) AS local_date,
      jsonb_build_object(
        'local_date', to_char(v_today + g.i, 'YYYY-MM-DD'),
        'slots', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
              'label', left(btrim(s.slot_local_label), 24),
              'start_local', to_char(s.slot_start_utc AT TIME ZONE v_tz, 'YYYY-MM-DD"T"HH24:MI'),
              'state', CASE WHEN s.is_full OR COALESCE(s.remaining, 1) <= 0 THEN 'full'
                            WHEN s.remaining <= 3 THEN 'few' ELSE 'open' END,
              'left', CASE WHEN s.remaining IS NULL THEN NULL ELSE GREATEST(s.remaining, 0) END,
              'price_minor', NULL,
              'currency', NULL,
              'href', CASE WHEN s.is_full OR COALESCE(s.remaining, 1) <= 0 THEN NULL
                ELSE 'https://host.usemingla.com/b/' || v_brand.brand_slug || '/v/' || v_venue.slug
                  || '?tab=book&date=' || to_char(v_today + g.i, 'YYYY-MM-DD')
                  || '&time=' || to_char(s.slot_start_utc AT TIME ZONE v_tz, 'HH24:MI')
                  || '&party=' || p_party_size END
            ) ORDER BY s.slot_start_utc)
          FROM (
            SELECT x.slot_start_utc, x.slot_local_label, x.remaining, x.is_full
            FROM public.pg_venue_available_slots(
              p_date => v_today + g.i, p_party_size => p_party_size, p_venue_id => v_venue.id) x
            WHERE NULLIF(btrim(COALESCE(x.slot_local_label, '')), '') IS NOT NULL
              AND (x.slot_start_utc AT TIME ZONE v_tz)::date = v_today + g.i
            ORDER BY x.slot_start_utc
            LIMIT 24
          ) s
        ), '[]'::jsonb)
      ) AS day
    FROM generate_series(0, p_days - 1) AS g(i)
  ) d;

  RETURN jsonb_build_object(
    'generated_at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'timezone', v_tz,
    'source', 'venue_slots',
    'title', left(v_venue.name, 200),
    'days', v_days
  );
END;
$function$;

-- ── 3b. The hero booking bar's target ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.brand_site_booking_target(p_site_id uuid, p_kind text, p_target_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_brand record;
  v_row record;
BEGIN
  IF p_site_id IS NULL OR p_target_id IS NULL OR p_kind NOT IN ('venue_table', 'stay', 'experience') THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_brand FROM public.brand_site_booking_brand(p_site_id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_kind = 'venue_table' THEN
    SELECT v.id, v.name AS title, v.slug, public.brand_site_zone_or_utc(c.iana_timezone) AS tz INTO v_row
    FROM public.venue_listings v
    JOIN public.venue_reservation_settings r ON r.venue_id = v.id AND r.reservations_enabled
    LEFT JOIN public.venue_availability_config c ON c.venue_id = v.id
    WHERE v.id = p_target_id AND v.brand_id = v_brand.brand_id AND v.claim_status = 'verified'
      AND public.brand_site_venue_format(v.venue_category) IN ('restaurants', 'play', 'art');
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('kind', 'venue_table', 'id', v_row.id, 'title', left(v_row.title, 200),
      'base_url', 'https://host.usemingla.com/b/' || v_brand.brand_slug || '/v/' || v_row.slug,
      'timezone', v_row.tz, 'min_price_minor', NULL, 'currency', NULL);
  ELSIF p_kind = 'stay' THEN
    IF NOT public.brand_site_stay_flags_on() THEN RETURN NULL; END IF;
    SELECT o.id, o.name AS title, v.slug, public.brand_site_zone_or_utc(ss.timezone) AS tz,
      night.price_minor, night.currency INTO v_row
    FROM public.stay_offerings o
    JOIN public.venue_listings v ON v.id = o.venue_id AND v.brand_id = o.brand_id
    LEFT JOIN public.stay_settings ss ON ss.venue_id = v.id
    LEFT JOIN LATERAL (
      SELECT COALESCE(n.price_override_minor, pv.amount_minor) AS price_minor,
             COALESCE(n.currency_code, pv.currency_code)::text AS currency
      FROM public.stay_room_nights n
      LEFT JOIN LATERAL (
        SELECT p.amount_minor, p.currency_code FROM public.stay_price_versions p
        WHERE p.offering_id = n.offering_id AND p.pricing_unit = 'room_night'
          AND p.effective_from <= now() AND (p.effective_to IS NULL OR p.effective_to > now())
        ORDER BY p.version_number DESC LIMIT 1
      ) pv ON true
      WHERE n.offering_id = o.id AND public.stay_room_night_available(n.offering_id, n.local_date) > 0
        AND n.local_date BETWEEN (now() AT TIME ZONE public.brand_site_zone_or_utc(ss.timezone))::date
                             AND (now() AT TIME ZONE public.brand_site_zone_or_utc(ss.timezone))::date + 60
        AND COALESCE(n.price_override_minor, pv.amount_minor) IS NOT NULL
      ORDER BY COALESCE(n.price_override_minor, pv.amount_minor) ASC
      LIMIT 1
    ) night ON true
    WHERE o.id = p_target_id AND o.brand_id = v_brand.brand_id AND o.status = 'live'
      AND o.archived_at IS NULL AND v.claim_status = 'verified';
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('kind', 'stay', 'id', v_row.id, 'title', left(v_row.title, 200),
      'base_url', 'https://host.usemingla.com/b/' || v_brand.brand_slug || '/v/' || v_row.slug,
      'timezone', v_row.tz, 'min_price_minor', v_row.price_minor,
      'currency', CASE WHEN v_row.currency ~ '^[A-Z]{3}$' THEN v_row.currency END);
  END IF;
  SELECT e.id, e.title, e.slug, public.brand_site_zone_or_utc(e.timezone) AS tz INTO v_row
  FROM public.events e
  WHERE e.id = p_target_id AND e.brand_id = v_brand.brand_id AND e.event_type = 'experience'
    AND e.visibility = 'public' AND e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL
    AND e.slug IS NOT NULL
    AND public.pg_offering_passes_visibility_gate(e.id, 'direct');
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('kind', 'experience', 'id', v_row.id, 'title', left(v_row.title, 200),
    'base_url', 'https://host.usemingla.com/exp/' || v_brand.brand_slug || '/' || v_row.slug,
    'timezone', v_row.tz, 'min_price_minor', NULL, 'currency', NULL);
END;
$function$;

-- ── 4. The brand's venue photos for the website library ──────────────────
-- Public gallery URLs of this brand's verified venues (owner order, venues by
-- name), at most 24, and only files under this brand's own storage prefix
-- (brand_covers/<brand_id>/...): the bucket's RLS writes by brand prefix and
-- this re-checks the tenant on read. Returns the storage PATH (the Studio
-- import reads Mingla's public storage by path), never a foreign URL.
CREATE OR REPLACE FUNCTION public.brand_site_venue_photos_for_brand(p_brand_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('path', x.path, 'venue_name', x.venue_name, 'n', x.n)
           ORDER BY x.venue_order, x.n), '[]'::jsonb)
  FROM (
    SELECT p.path, left(btrim(p.venue_name), 80) AS venue_name, p.n, p.venue_order
    FROM (
      -- (PostgreSQL caps a regex repeat at 255, so the length is checked on its own below.)
      SELECT substring(g.url FROM '/storage/v1/object/public/(brand_covers/' || p_brand_id::text || '/[A-Za-z0-9._/-]+)$') AS path,
        v.name AS venue_name, g.n,
        dense_rank() OVER (ORDER BY v.name, v.id) AS venue_order
      FROM public.venue_listings v
      JOIN public.place_pool pp ON pp.id = v.place_pool_id
      CROSS JOIN LATERAL unnest(pp.business_gallery_urls) WITH ORDINALITY AS g(url, n)
      WHERE p_brand_id IS NOT NULL AND v.brand_id = p_brand_id AND v.claim_status = 'verified'
        AND public.brand_site_venue_format(v.venue_category) IS NOT NULL
    ) p
    WHERE p.path IS NOT NULL AND char_length(p.path) <= 450 AND p.path !~ '(^|/)\.\.?(/|$)' AND p.path !~ '//'
    ORDER BY p.venue_order, p.n
    LIMIT 24
  ) x;
$function$;

-- ── 5. The site's rooms (Rooms block, filled at publish) ──────────────────
-- The site's one verified venue (of any site format) and its active, hireable
-- spaces in the owner's order (at most 6): name, capacities, up to 8 features
-- (amenities), the first https picture. NULL without exactly one verified
-- venue or without a space. `hire_on` says whether the venue's private-hire
-- feature is on (the private-hire tab exists). `venue_photos_on` says whether
-- SITES_VENUE_PHOTOS covers the brand (Studio then gives a room with no picture
-- of its own one of the venue's photos from the site library).
CREATE OR REPLACE FUNCTION public.brand_site_venue_spaces_projection(p_site_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_brand record;
  v_venue record;
  v_count integer;
  v_spaces jsonb;
BEGIN
  IF p_site_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO v_brand FROM public.brand_site_booking_brand(p_site_id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*) INTO v_count
  FROM public.venue_listings v
  WHERE v.brand_id = v_brand.brand_id AND v.claim_status = 'verified'
    AND public.brand_site_venue_format(v.venue_category) IS NOT NULL;
  IF v_count <> 1 THEN RETURN NULL; END IF;
  SELECT v.id, v.slug INTO v_venue
  FROM public.venue_listings v
  WHERE v.brand_id = v_brand.brand_id AND v.claim_status = 'verified'
    AND public.brand_site_venue_format(v.venue_category) IS NOT NULL;
  IF v_venue.slug IS NULL OR v_venue.slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN RETURN NULL; END IF;

  SELECT COALESCE(jsonb_agg(s.row ORDER BY s.sort_order, s.name, s.id), '[]'::jsonb) INTO v_spaces
  FROM (
    SELECT sp.id, sp.sort_order, sp.name,
      jsonb_strip_nulls(jsonb_build_object(
        'id', sp.id,
        'name', left(btrim(sp.name), 80),
        'capacity_standing', sp.capacity_standing,
        'capacity_seated', sp.capacity_seated,
        'features', (SELECT COALESCE(jsonb_agg(left(btrim(a.f), 60) ORDER BY a.n), '[]'::jsonb)
                     FROM (SELECT f, n FROM unnest(sp.amenities) WITH ORDINALITY AS u(f, n)
                           WHERE NULLIF(btrim(f), '') IS NOT NULL ORDER BY n LIMIT 8) a),
        'photo_url', (SELECT ph->>'url' FROM jsonb_array_elements(sp.photos) WITH ORDINALITY AS e(ph, n)
                      WHERE ph->>'url' ~ '^https://[^/\s]+/\S+$' ORDER BY e.n LIMIT 1),
        'photo_alt', (SELECT left(btrim(ph->>'alt'), 240) FROM jsonb_array_elements(sp.photos) WITH ORDINALITY AS e(ph, n)
                      WHERE ph->>'url' ~ '^https://[^/\s]+/\S+$' AND NULLIF(btrim(COALESCE(ph->>'alt', '')), '') IS NOT NULL
                      ORDER BY e.n LIMIT 1)
      )) AS row
    FROM public.venue_spaces sp
    WHERE sp.venue_id = v_venue.id AND sp.brand_id = v_brand.brand_id
      AND sp.is_active AND sp.archived_at IS NULL AND sp.can_be_hired
    ORDER BY sp.sort_order, sp.name, sp.id
    LIMIT 6
  ) s;
  IF jsonb_array_length(v_spaces) = 0 THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'venue_id', v_venue.id,
    'venue_slug', v_venue.slug,
    'brand_slug', v_brand.brand_slug,
    'hire_on', EXISTS (SELECT 1 FROM public.venue_features f
                       WHERE f.venue_id = v_venue.id AND f.feature_key = 'private_hire' AND f.enabled),
    'venue_photos_on', public.brand_site_flag_on('SITES_VENUE_PHOTOS', v_brand.brand_id),
    'spaces', v_spaces);
END;
$function$;

-- ── 6. Design keys: Speakeasy joins the one list ──────────────────────────
CREATE OR REPLACE FUNCTION public.brand_site_design_keys()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT ARRAY['atelier','voyage','nocturne','haven','maison','journal','grid','terra','pop','sunset','pulse','speakeasy']::text[]
$function$;

-- ── 7. SITES_VENUE_PHOTOS (off), its allowlist and its read ───────────────
INSERT INTO public.feature_flags (flag_key, is_enabled, description)
SELECT 'SITES_VENUE_PHOTOS', false,
  '#4607 C.1.5 — a website''s library brings in the brand''s verified venue photos (up to 20) with Build and "Bring in my brand and venue photos". Brands in brand_site_flag_brands get it while this is off.'
WHERE NOT EXISTS (SELECT 1 FROM public.feature_flags WHERE flag_key = 'SITES_VENUE_PHOTOS');

ALTER TABLE public.brand_site_flag_brands DROP CONSTRAINT IF EXISTS brand_site_flag_brands_flag_key_check;
ALTER TABLE public.brand_site_flag_brands ADD CONSTRAINT brand_site_flag_brands_flag_key_check
  CHECK (flag_key IN ('SITES_ARI_DESIGN_PASS', 'SITES_STYLE_LIBRARY', 'SITES_ARI_ADD_PAGE', 'SITES_VENUE_PHOTOS'));

CREATE OR REPLACE FUNCTION public.brand_site_flag_on(p_flag text, p_brand_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_flag IN ('SITES_ARI_DESIGN_PASS', 'SITES_STYLE_LIBRARY', 'SITES_ARI_ADD_PAGE', 'SITES_VENUE_PHOTOS') AND (
    COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = p_flag LIMIT 1), false)
    OR EXISTS (SELECT 1 FROM public.brand_site_flag_brands l
               WHERE l.flag_key = p_flag AND l.brand_id = p_brand_id));
$function$;

REVOKE ALL ON FUNCTION public.brand_site_flag_on(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brand_site_flag_on(text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.brand_site_venue_format(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brand_site_venue_format(text) TO service_role;
REVOKE ALL ON FUNCTION public.brand_site_compose_facts_for_brand(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brand_site_compose_facts_for_brand(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brand_site_venue_slots_for_brand(uuid,uuid,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brand_site_venue_slots_for_brand(uuid,uuid,integer,integer) TO service_role;
REVOKE ALL ON FUNCTION public.brand_site_booking_target(uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brand_site_booking_target(uuid,text,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brand_site_venue_photos_for_brand(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brand_site_venue_photos_for_brand(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brand_site_venue_spaces_projection(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brand_site_venue_spaces_projection(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brand_site_design_keys() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.brand_site_design_keys() TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.brand_site_venue_format(text) IS
  '#4607 I-SITES-VENUE-CATEGORIES-ONE-OWNER: the site format a venue category belongs to (restaurant, bar_lounge, club, cafe -> restaurants; play, coworking, event_space -> play; creative_and_arts -> art; stay -> hotels; else NULL). Every Sites read that filters venue categories calls this. Service role only.';
COMMENT ON FUNCTION public.brand_site_compose_facts_for_brand(uuid) IS
  '#4453 M10, #4607 — the ONE body of the composer facts, by brand: verified venues grouped by site format (count; venue_id, reservations_on and hireable spaces for exactly one; the raw categories), the menu, live rooms and Mingla reviews. Counts and booleans only. Service role only.';
COMMENT ON FUNCTION public.brand_site_venue_slots_for_brand(uuid,uuid,integer,integer) IS
  '#4453 M10, #4607 — open table slots of the brand''s own verified, bookable venue (any bookable site format), each linking to its Mingla booking page. Service role only.';
COMMENT ON FUNCTION public.brand_site_booking_target(uuid,text,uuid) IS
  '#4453 M5, #4607 — the Mingla page the hero booking bar hands off to (venue of any bookable site format, room or experience of the site''s own brand). Service role only.';
COMMENT ON FUNCTION public.brand_site_venue_photos_for_brand(uuid) IS
  '#4607 C.1.5 — up to 24 gallery photos of the brand''s verified venues as storage paths under brand_covers/<brand_id>/ only (owner order), for the website library. Service role only.';
COMMENT ON FUNCTION public.brand_site_venue_spaces_projection(uuid) IS
  '#4607 C.2.2 — the site''s one verified venue''s active, hireable spaces (at most 6) with the venue and brand slugs and whether private hire is on, for the Rooms block at publish. NULL unless exactly one verified venue with a space. Service role only.';
COMMENT ON FUNCTION public.brand_site_flag_on(text, uuid) IS
  '#4453 milestones 7 and 11, #4607 — SITES_ARI_DESIGN_PASS, SITES_STYLE_LIBRARY, SITES_ARI_ADD_PAGE or SITES_VENUE_PHOTOS is on for this brand: the flag is on, or the brand is in brand_site_flag_brands. Any other key is false. Service role only.';
COMMENT ON FUNCTION public.brand_site_design_keys() IS
  '#4453 I-SITES-DESIGN-KEYS-ONE-LIST: the website design keys, equal to site-contracts DESIGN_KEYS. Replaced (never edited) by each design PR; #4607 adds speakeasy.';

COMMIT;
