-- #4943 step A2.1 (20290305104943): the deck read's lat/lng box changes no rows.
-- BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-DECK-BOX | issue #4943 | the deck's lat/lng box always contains every point the haversine radius test keeps (spherical cap bounds, outward margin, +/-inf at poles, antimeridian and half-globe radii), so adding it never changes the deck's rows.
--
-- The legacy body below is the production definition read with
-- pg_get_functiondef before 20290305104943 (19 Dec 2026), unchanged except for
-- its name. Every case compares the new function with it, row for row and in
-- order.
--
-- FAILS-ON-REVERT: without 20290305104943, B-1 fails (no box function) and S-1
-- fails (no box in the body). A box that is too narrow (for example the
-- radius / 111320 m-per-degree shortcut) drops the ring places and fails P-1.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943bb_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943BB FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- The production body before this change (name changed only).
CREATE FUNCTION public.t4943bb_legacy(p_signal_id text, p_filter_min numeric, p_lat double precision, p_lng double precision, p_radius_m double precision, p_exclude_place_ids uuid[] DEFAULT '{}'::uuid[], p_limit integer DEFAULT 20, p_price_filter_min_minor bigint DEFAULT NULL::bigint, p_price_filter_max_minor bigint DEFAULT NULL::bigint, p_price_filter_currency character DEFAULT NULL::bpchar, p_fx_snapshot_id uuid DEFAULT NULL::uuid)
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
  CROSS JOIN LATERAL public.place_discovery_range_for_viewer(
    pp.id,
    p_price_filter_currency,
    p_fx_snapshot_id
  ) filtered_price
  WHERE public.issue_4490_place_is_servable(pp.is_servable, pp.is_active, pp.stored_photo_urls)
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

-- ---------------------------------------------------------------------------
-- Fixture. Five centres: Lagos (NGN), Raleigh (USD), near the North Pole,
-- straddling the antimeridian, and on the equator. Around each: a cloud of
-- places, plus rings exactly on, just inside and just outside 500 m, 5 km and
-- 50 km at 36 bearings (the box edges are where a wrong box would drop rows).
-- Scores and review counts are unique per signal, so the order is total.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943bb_centre (c text PRIMARY KEY, lat float8, lng float8, cur char(3), unit bigint, k int) ON COMMIT DROP;
INSERT INTO t4943bb_centre VALUES
  ('lagos', 6.4550, 3.3941, 'NGN', 1500, 1),
  ('raleigh', 35.7796, -78.6382, 'USD', 1, 2),
  ('pole', 89.9500, 10.0000, 'USD', 1, 3),
  ('dateline', -17.7000, 179.9800, 'USD', 1, 4),
  ('equator', 0.0000, 0.0000, 'USD', 1, 5);

CREATE TEMP TABLE t4943bb_pt ON COMMIT DROP AS
WITH cloud AS (
  SELECT c.c, c.cur, c.unit, c.k,
         LEAST(GREATEST(c.lat + (((i * 37) % 61) - 30) / 60.0, -89.99), 89.99) AS lat,
         CASE WHEN c.lng + (((i * 53) % 67) - 33) / 40.0 > 180 THEN c.lng + (((i * 53) % 67) - 33) / 40.0 - 360
              ELSE c.lng + (((i * 53) % 67) - 33) / 40.0 END AS lng
  FROM t4943bb_centre c CROSS JOIN generate_series(1, 60) i
), ring AS (
  -- Direct problem on the sphere: the point at distance r*f on bearing b.
  SELECT c.c, c.cur, c.unit, c.k, d.lat2 AS lat,
         CASE WHEN d.lng2 > 180 THEN d.lng2 - 360 WHEN d.lng2 < -180 THEN d.lng2 + 360 ELSE d.lng2 END AS lng
  FROM t4943bb_centre c
  CROSS JOIN (VALUES (500.0), (5000.0), (50000.0)) r(m)
  CROSS JOIN (VALUES (0.999999), (1.0), (1.000002)) f(f)
  CROSS JOIN generate_series(0, 350, 10) b
  CROSS JOIN LATERAL (
    SELECT degrees(asin(sin(radians(c.lat)) * cos(r.m * f.f / 6371000.0)
                 + cos(radians(c.lat)) * sin(r.m * f.f / 6371000.0) * cos(radians(b)))) AS lat2
  ) l
  CROSS JOIN LATERAL (
    SELECT l.lat2,
           c.lng + degrees(atan2(sin(radians(b)) * sin(r.m * f.f / 6371000.0) * cos(radians(c.lat)),
                                 cos(r.m * f.f / 6371000.0) - sin(radians(c.lat)) * sin(radians(l.lat2)))) AS lng2
  ) d
)
SELECT row_number() OVER (ORDER BY c, lat, lng) AS n, *
FROM (SELECT * FROM cloud UNION ALL SELECT * FROM ring) x;

INSERT INTO public.place_pool (id, name, lat, lng, is_active, is_servable, stored_photo_urls, review_count, thumbs_backfilled_at)
SELECT ('49430000-0000-4000-b000-' || lpad(to_hex(n), 12, '0'))::uuid, 'T4943BB ' || n, lat, lng,
       (n % 29 <> 0), (n % 11 <> 0),
       CASE WHEN n % 13 = 0 THEN ARRAY['__backfill_failed__'] ELSE ARRAY['https://x.supabase.co/storage/v1/object/public/place-photos/t4943bb/0.jpg'] END,
       CASE WHEN n % 17 = 0 THEN NULL ELSE 100000 - n END,
       now()
FROM t4943bb_pt;

INSERT INTO public.place_scores (place_id, signal_id, score, contributions)
SELECT ('49430000-0000-4000-b000-' || lpad(to_hex(n), 12, '0'))::uuid, s.sig,
       -- place_scores.score is checked to 0..200: spread the distinct values over that range.
       (s.base + ((n * s.k) % 7919))::numeric / 40, '{}'::jsonb
FROM t4943bb_pt CROSS JOIN (VALUES ('t4943bb_a', 7, 0), ('t4943bb_b', 13, 50)) s(sig, k, base);

INSERT INTO public.place_discovery_price_ranges
  (place_pool_id, status, source_min_minor, source_max_minor, source_currency_code, source_type)
SELECT ('49430000-0000-4000-b000-' || lpad(to_hex(n), 12, '0'))::uuid,
       CASE WHEN n % 3 = 0 THEN 'active' ELSE 'legacy_unresolved' END,
       CASE WHEN n % 3 = 0 THEN ((n * 137) % 6000 + 200) * unit END,
       CASE WHEN n % 3 = 0 AND n % 6 <> 0 THEN ((n * 137) % 6000 + 2200) * unit END,
       CASE WHEN n % 3 = 0 THEN cur END,
       CASE WHEN n % 3 = 0 THEN 'provider' ELSE 'legacy_unresolved' END
FROM t4943bb_pt WHERE n % 3 <> 2;

INSERT INTO public.fx_rate_snapshots (id, provider, base_currency_code, provider_updated_at,
  provider_next_update_at, provider_eol_at, stale_after, expires_at, payload_sha256, status)
VALUES ('49430000-0000-4000-b0f0-000000000001', 'exchange_rate_api_open_v6', 'USD', now() - interval '1 hour',
  now() + interval '23 hours', now() + interval '30 days', now() + interval '1 day', now() + interval '2 days',
  't4943bb-sha', 'active');
INSERT INTO public.fx_rates (snapshot_id, currency_code, rate_per_base)
SELECT '49430000-0000-4000-b0f0-000000000001', code, CASE code WHEN 'NGN' THEN 1500 WHEN 'GBP' THEN 0.8 ELSE 1 END
FROM public.supported_brand_currencies WHERE active;

-- ---------------------------------------------------------------------------
-- S. Shape: the box is in the body, the old rule and order are untouched.
-- ---------------------------------------------------------------------------
SELECT public.t4943bb_ok(
  pg_get_functiondef('public.issue_1384_query_servable_places_by_signal(text,numeric,double precision,double precision,double precision,uuid[],integer,bigint,bigint,character,uuid)'::regprocedure)
    LIKE '%pp.lat BETWEEN public.issue_4943_deck_box_bound(p_lat, p_lng, p_radius_m, ''lat_lo'')%'
  AND pg_get_functiondef('public.issue_1384_query_servable_places_by_signal(text,numeric,double precision,double precision,double precision,uuid[],integer,bigint,bigint,character,uuid)'::regprocedure)
    LIKE '%pp.lng BETWEEN public.issue_4943_deck_box_bound(p_lat, p_lng, p_radius_m, ''lng_lo'')%'
  AND pg_get_functiondef('public.issue_1384_query_servable_places_by_signal(text,numeric,double precision,double precision,double precision,uuid[],integer,bigint,bigint,character,uuid)'::regprocedure)
    LIKE '%WHERE p_price_filter_currency IS NOT NULL%'
  AND pg_get_functiondef('public.issue_1384_query_servable_places_by_signal(text,numeric,double precision,double precision,double precision,uuid[],integer,bigint,bigint,character,uuid)'::regprocedure)
    NOT LIKE '%CROSS JOIN LATERAL public.place_discovery_range_for_viewer%',
  'S-1 the deck read has the lat/lng box and prices only under a price filter');
SELECT public.t4943bb_ok(
  NOT has_function_privilege('anon', 'public.issue_4943_deck_box_bound(double precision,double precision,double precision,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_4943_deck_box_bound(double precision,double precision,double precision,text)', 'EXECUTE'),
  'S-2 the box helper is not callable by anon or authenticated');

-- ---------------------------------------------------------------------------
-- B. The box itself.
-- ---------------------------------------------------------------------------
SELECT public.t4943bb_ok(
  public.issue_4943_deck_box_bound(6.455, 3.394, 5000, 'lat_lo') < 6.455 - degrees(5000 / 6371000.0)
  AND public.issue_4943_deck_box_bound(6.455, 3.394, 5000, 'lat_hi') > 6.455 + degrees(5000 / 6371000.0)
  AND public.issue_4943_deck_box_bound(6.455, 3.394, 5000, 'lat_hi') < 6.455 + degrees(5000 / 6371000.0) * 1.0001
  AND public.issue_4943_deck_box_bound(6.455, 3.394, 5000, 'lng_lo') < 3.394 - degrees(5000 / 6371000.0)
  AND public.issue_4943_deck_box_bound(6.455, 3.394, 5000, 'lng_hi') > 3.394 + degrees(5000 / 6371000.0) / cos(radians(6.455))
  AND public.issue_4943_deck_box_bound(6.455, 3.394, 5000, 'lng_hi') < 3.5,
  'B-1 a city radius gives a finite box just outside the exact spherical bounds');
SELECT public.t4943bb_ok(
  public.issue_4943_deck_box_bound(89.95, 10, 50000, 'lng_lo') = '-Infinity'::float8
  AND public.issue_4943_deck_box_bound(89.95, 10, 50000, 'lng_hi') = 'Infinity'::float8
  AND public.issue_4943_deck_box_bound(-17.7, 179.98, 5000, 'lng_lo') = '-Infinity'::float8
  AND public.issue_4943_deck_box_bound(-17.7, 179.98, 5000, 'lng_hi') = 'Infinity'::float8
  AND public.issue_4943_deck_box_bound(0, 0, 20015087, 'lat_lo') = '-Infinity'::float8
  AND public.issue_4943_deck_box_bound(0, 0, 'Infinity', 'lat_hi') = 'Infinity'::float8
  AND public.issue_4943_deck_box_bound(0, 0, 'NaN', 'lng_hi') = 'Infinity'::float8,
  'B-2 pole, antimeridian, half-globe, infinite and NaN radii leave the unboundable axis open');
SELECT public.t4943bb_ok(
  public.issue_4943_deck_box_bound(10, 10, -5, 'lat_hi') - 10 < 1e-6
  AND public.issue_4943_deck_box_bound(10, 10, NULL, 'lat_lo') IS NULL
  AND public.issue_4943_deck_box_bound(NULL, 10, 5000, 'lng_lo') IS NULL,
  'B-3 a negative radius clamps to a point; NULL inputs give NULL (no rows, as before)');

-- ---------------------------------------------------------------------------
-- P. Parity with the legacy body, row for row and in order.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943bb_case ON COMMIT DROP AS
SELECT row_number() OVER () AS case_id, *
FROM (
  SELECT s.sig, s.fmin, c.lat, c.lng, r.m AS radius, ex.ids AS excl, lim.l AS lim,
         pf.pmin, pf.pmax, pf.cur, pf.snap
  FROM t4943bb_centre c
  CROSS JOIN (VALUES ('t4943bb_a', 0::numeric), ('t4943bb_b', 0::numeric), ('t4943bb_a', 62.5::numeric)) s(sig, fmin)
  CROSS JOIN (VALUES (500.0::float8), (5000.0), (50000.0), (49999.99), (1000000.0), (20015087.0), (0.0), (-1.0), (NULL)) r(m)
  CROSS JOIN (VALUES ('{}'::uuid[]), (ARRAY['49430000-0000-4000-b000-000000000005'::uuid, '49430000-0000-4000-b000-000000000040'::uuid]), (NULL::uuid[])) ex(ids)
  CROSS JOIN (VALUES (7), (500)) lim(l)
  CROSS JOIN (VALUES
    (NULL::bigint, NULL::bigint, NULL::char(3), NULL::uuid),
    (NULL, NULL, 'USD', '49430000-0000-4000-b0f0-000000000001'::uuid),
    (1000, 3000000, 'NGN', '49430000-0000-4000-b0f0-000000000001'::uuid),
    (NULL, 2500, 'USD', NULL),
    (3000, NULL, 'GBP', '49430000-0000-4000-b0f0-000000000001'::uuid)
  ) pf(pmin, pmax, cur, snap)
) x;

CREATE TEMP TABLE t4943bb_result ON COMMIT DROP AS
SELECT k.case_id,
  (SELECT array_agg(n.place_id ORDER BY n.ord) FROM public.issue_1384_query_servable_places_by_signal(
     k.sig, k.fmin, k.lat, k.lng, k.radius, k.excl, k.lim, k.pmin, k.pmax, k.cur, k.snap) WITH ORDINALITY n(place_id, a, b, c, d, e, f, g, h, i, j, kk, l, m, o, p, q, r, s, t, u, v, ord)) AS new_ids,
  (SELECT array_agg(o.place_id ORDER BY o.ord) FROM public.t4943bb_legacy(
     k.sig, k.fmin, k.lat, k.lng, k.radius, k.excl, k.lim, k.pmin, k.pmax, k.cur, k.snap) WITH ORDINALITY o(place_id, a, b, c, d, e, f, g, h, i, j, kk, l, m, oo, p, q, r, s, t, u, v, ord)) AS old_ids,
  -- Whole rows (every column) on a sample of the cases.
  CASE WHEN k.case_id % 25 = 0 THEN (SELECT jsonb_agg(to_jsonb(n) ORDER BY n.place_id) FROM public.issue_1384_query_servable_places_by_signal(
     k.sig, k.fmin, k.lat, k.lng, k.radius, k.excl, k.lim, k.pmin, k.pmax, k.cur, k.snap) n) END AS new_rows,
  CASE WHEN k.case_id % 25 = 0 THEN (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.place_id) FROM public.t4943bb_legacy(
     k.sig, k.fmin, k.lat, k.lng, k.radius, k.excl, k.lim, k.pmin, k.pmax, k.cur, k.snap) o) END AS old_rows
FROM t4943bb_case k;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM t4943bb_result WHERE new_ids IS DISTINCT FROM old_ids OR new_rows IS DISTINCT FROM old_rows ORDER BY case_id LIMIT 5 LOOP
    RAISE WARNING 'case % differs: new % old %', r.case_id, r.new_ids, r.old_ids;
  END LOOP;
END $$;
SELECT public.t4943bb_ok(
  (SELECT count(*) FROM t4943bb_result) = (SELECT count(*) FROM t4943bb_case)
  AND (SELECT count(*) FROM t4943bb_case) = 5 * 3 * 9 * 3 * 2 * 5
  AND (SELECT count(*) FROM t4943bb_result WHERE new_rows IS NOT NULL) > 100
  AND NOT EXISTS (SELECT 1 FROM t4943bb_result WHERE new_ids IS DISTINCT FROM old_ids OR new_rows IS DISTINCT FROM old_rows),
  'P-1 every case (5 centres x 3 signal/floor pairs x 9 radii x 3 exclusions x 2 limits x 5 price filters; every column on 1 in 25) returns the legacy rows in the legacy order');

-- Anti-vacuity: the cases really exercise rings, poles, the antimeridian and price filters.
SELECT public.t4943bb_ok(
  (SELECT count(*) FROM t4943bb_result WHERE cardinality(old_ids) > 0) > 500
  AND (SELECT max(cardinality(old_ids)) FROM t4943bb_result) >= 100
  AND EXISTS (SELECT 1 FROM t4943bb_result r JOIN t4943bb_case k USING (case_id)
              WHERE k.lat = 89.95 AND k.radius = 50000 AND k.lim = 500 AND k.cur IS NULL
                -- points exactly on the meridian (sign 0) are on neither side
                AND (SELECT count(DISTINCT sign(p.lng - 10)) FROM public.place_pool p WHERE p.id = ANY(r.old_ids) AND p.lng <> 10) = 2)
  AND EXISTS (SELECT 1 FROM t4943bb_result r JOIN t4943bb_case k USING (case_id)
              WHERE k.lng = 179.98 AND k.radius = 50000 AND k.lim = 500 AND k.cur IS NULL
                AND EXISTS (SELECT 1 FROM public.place_pool p WHERE p.id = ANY(r.old_ids) AND p.lng < 0)
                AND EXISTS (SELECT 1 FROM public.place_pool p WHERE p.id = ANY(r.old_ids) AND p.lng > 0))
  AND EXISTS (SELECT 1 FROM t4943bb_result r JOIN t4943bb_case k USING (case_id)
              WHERE k.cur IS NOT NULL AND cardinality(r.old_ids) > 0)
  AND EXISTS (SELECT 1 FROM t4943bb_result r JOIN t4943bb_case k USING (case_id)
              WHERE k.cur IS NOT NULL AND k.lim = 500
                AND cardinality(r.old_ids) < (SELECT cardinality(r2.old_ids) FROM t4943bb_result r2 JOIN t4943bb_case k2 USING (case_id)
                                               WHERE k2.sig = k.sig AND k2.fmin = k.fmin AND k2.lat = k.lat AND k2.radius IS NOT DISTINCT FROM k.radius
                                                 AND k2.excl IS NOT DISTINCT FROM k.excl AND k2.lim = 500 AND k2.cur IS NULL)),
  'P-2 non-vacuous: many non-empty answers, a pole cap on both sides of its meridian, the antimeridian both sides, and price filters that drop rows');

-- The ring at exactly 5 km straddles the haversine edge both ways: some of the
-- just-inside points are kept and the just-outside ones never are.
SELECT public.t4943bb_ok(
  (SELECT count(*) FROM public.issue_1384_query_servable_places_by_signal('t4943bb_a', 0, 6.4550, 3.3941, 5000, '{}', 100000) q
     JOIN public.place_pool p ON p.id = q.place_id
     WHERE 6371000.0 * 2.0 * asin(sqrt(power(sin(radians(p.lat - 6.4550) / 2.0), 2)
       + cos(radians(6.4550)) * cos(radians(p.lat)) * power(sin(radians(p.lng - 3.3941) / 2.0), 2))) > 4999.99) >= 20,
  'P-3 points on the 5 km edge are kept by the new read (the box does not clip the circle)');

ROLLBACK;
