-- Issue #4943 (step A2.1): the Explorer deck read stops walking every place
-- worldwide.
--
-- issue_1384_query_servable_places_by_signal had no predicate the planner
-- could use for location: the only distance test was the haversine
-- expression, so every servable place (~36.5k) was opened and measured, and
-- place_discovery_range_for_viewer ran once per candidate row even when no
-- price filter was set. Measured read-only on production with a generic plan
-- (Lagos, 10 km, no price filter): 2,316 ms, 19.8k buffers read.
--
-- This migration changes only two things in that function:
--   1. A latitude/longitude box that contains the whole radius is added in
--      front of the unchanged haversine test, plus the explicit
--      `pp.is_active = true` that the place rule already implies, so the
--      existing partial index idx_place_pool_geo (lat, lng) WHERE is_active
--      is used. The box is a superset of the circle (exact spherical bounds
--      with a small outward margin), the haversine test still decides, so the
--      rows are identical. When the circle reaches a pole, crosses the
--      antimeridian, or the radius is half the globe or more, the box falls
--      back to (-inf, +inf) on the axis that cannot be bounded.
--   2. The per-row price function runs only when a price filter is set
--      (LEFT JOIN LATERAL with a one-time filter on p_price_filter_currency).
--      It always returns exactly one row, so the old CROSS JOIN and the new
--      LEFT JOIN keep the same rows; without a filter its columns were never
--      read.
-- Same signature, return shape, ORDER BY and LIMIT; grants are kept by
-- CREATE OR REPLACE. Same probe with the new body: 44-166 ms.

CREATE OR REPLACE FUNCTION public.issue_4943_deck_box_bound(
  p_lat double precision,
  p_lng double precision,
  p_radius_m double precision,
  p_part text
)
RETURNS double precision
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $function$
  -- MINGLA-INVARIANT: I-4943-DECK-BOX | issue #4943 | the deck's lat/lng box always contains every point the haversine radius test keeps (spherical cap bounds, outward margin, +/-inf at poles, antimeridian and half-globe radii), so adding it never changes the deck's rows.
  SELECT CASE
    WHEN p_radius_m IS NULL THEN NULL
    WHEN b.rad >= pg_catalog.pi() / 2.0 THEN
      CASE WHEN p_part IN ('lat_lo', 'lng_lo') THEN '-Infinity'::double precision ELSE 'Infinity'::double precision END
    WHEN p_part = 'lat_lo' THEN p_lat - b.dlat
    WHEN p_part = 'lat_hi' THEN p_lat + b.dlat
    WHEN pg_catalog.sin(b.rad) >= pg_catalog.cos(pg_catalog.radians(p_lat))
      OR p_lng - b.dlng < -180.0
      OR p_lng + b.dlng > 180.0 THEN
      CASE WHEN p_part = 'lng_lo' THEN '-Infinity'::double precision ELSE 'Infinity'::double precision END
    WHEN p_part = 'lng_lo' THEN p_lng - b.dlng
    ELSE p_lng + b.dlng
  END
  FROM (
    SELECT r.rad,
      pg_catalog.degrees(r.rad) * 1.000001 + 1e-9 AS dlat,
      CASE
        WHEN r.rad >= pg_catalog.pi() / 2.0
          OR pg_catalog.sin(r.rad) >= pg_catalog.cos(pg_catalog.radians(p_lat)) THEN NULL
        ELSE pg_catalog.degrees(pg_catalog.asin(pg_catalog.sin(r.rad) / pg_catalog.cos(pg_catalog.radians(p_lat)))) * 1.000001 + 1e-9
      END AS dlng
    FROM (
      SELECT LEAST(GREATEST(p_radius_m, 0.0) / 6371000.0, pg_catalog.pi()) AS rad
    ) r
  ) b
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_deck_box_bound(double precision, double precision, double precision, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_deck_box_bound(double precision, double precision, double precision, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.issue_1384_query_servable_places_by_signal(p_signal_id text, p_filter_min numeric, p_lat double precision, p_lng double precision, p_radius_m double precision, p_exclude_place_ids uuid[] DEFAULT '{}'::uuid[], p_limit integer DEFAULT 20, p_price_filter_min_minor bigint DEFAULT NULL::bigint, p_price_filter_max_minor bigint DEFAULT NULL::bigint, p_price_filter_currency character DEFAULT NULL::bpchar, p_fx_snapshot_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(place_id uuid, google_place_id text, name text, address text, lat double precision, lng double precision, rating numeric, review_count integer, price_level text, price_range_start_cents integer, price_range_end_cents integer, opening_hours jsonb, website text, photos jsonb, stored_photo_urls text[], types text[], primary_type text, generative_summary text, signal_score numeric, signal_contributions jsonb, ai_reasoning jsonb, ai_score_raw numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT
    pp.id,
    pp.google_place_id,
    pp.name,
    pp.address,
    pp.lat,
    pp.lng,
    pp.rating,
    pp.review_count,
    pp.price_level,
    pp.price_range_start_cents,
    pp.price_range_end_cents,
    pp.opening_hours,
    pp.website,
    pp.photos,
    pp.stored_photo_urls,
    pp.types,
    pp.primary_type,
    pp.generative_summary,
    ps.score,
    ps.contributions,
    pp.ai_signal_scores -> p_signal_id,
    NULLIF(
      pp.ai_signal_scores -> p_signal_id ->> 'score_0_to_100',
      ''
    )::numeric
  FROM public.place_pool pp
  JOIN public.place_scores ps
    ON ps.place_id = pp.id
   AND ps.signal_id = p_signal_id
  -- #4943: priced only when a price filter is set (OFFSET 0 keeps the
  -- one-time filter in front of the function call).
  LEFT JOIN LATERAL (
    SELECT r.*
    FROM public.place_discovery_range_for_viewer(
      pp.id,
      p_price_filter_currency,
      p_fx_snapshot_id
    ) r
    WHERE p_price_filter_currency IS NOT NULL
    OFFSET 0
  ) filtered_price ON true
  WHERE public.issue_4490_place_is_servable(pp.is_servable, pp.is_active, pp.stored_photo_urls)
    -- #4943: implied by the place rule; lets the partial geo index apply.
    AND pp.is_active = true
    -- #4943: a box that contains the whole radius, so idx_place_pool_geo is used.
    AND pp.lat BETWEEN public.issue_4943_deck_box_bound(p_lat, p_lng, p_radius_m, 'lat_lo')
                   AND public.issue_4943_deck_box_bound(p_lat, p_lng, p_radius_m, 'lat_hi')
    AND pp.lng BETWEEN public.issue_4943_deck_box_bound(p_lat, p_lng, p_radius_m, 'lng_lo')
                   AND public.issue_4943_deck_box_bound(p_lat, p_lng, p_radius_m, 'lng_hi')
    AND ps.score >= p_filter_min
    AND (
      6371000.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(pp.lat - p_lat) / 2.0), 2) +
        pg_catalog.cos(pg_catalog.radians(p_lat)) *
        pg_catalog.cos(pg_catalog.radians(pp.lat)) *
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(pp.lng - p_lng) / 2.0), 2)
      ))
    ) <= p_radius_m
    AND NOT (pp.id = ANY(COALESCE(p_exclude_place_ids, '{}'::uuid[])))
    AND (
      p_price_filter_currency IS NULL
      OR (
        filtered_price.price_range_status = 'active'
        AND COALESCE(
          filtered_price.display_currency_code,
          filtered_price.source_currency_code
        ) = p_price_filter_currency
        AND (
          COALESCE(
            filtered_price.display_max_minor,
            filtered_price.source_max_minor
          ) IS NULL
          OR COALESCE(
              filtered_price.display_max_minor,
              filtered_price.source_max_minor
            ) >= COALESCE(p_price_filter_min_minor, 0)
        )
        AND (
          p_price_filter_max_minor IS NULL
          OR COALESCE(
            filtered_price.display_min_minor,
            filtered_price.source_min_minor
          ) <= p_price_filter_max_minor
        )
      )
    )
  ORDER BY ps.score DESC, pp.review_count DESC NULLS LAST
  LIMIT p_limit;
$function$;
