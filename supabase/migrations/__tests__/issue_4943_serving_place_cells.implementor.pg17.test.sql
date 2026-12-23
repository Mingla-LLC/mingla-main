-- #4943 step 1 (20290211004943): executable PostgreSQL 17 proof. BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-A1 | issue #4943 | a "near you" answer served from serving_place_cells (the cells covering the radius, then radius, mood floor, exclusions, price filter, order and limit applied after the snapshot) is the legacy issue_1384_query_servable_places_by_signal answer, row for row and in order.
-- MINGLA-INVARIANT: I-4943-A2 | issue #4943 | a write to place_pool, place_scores or place_discovery_price_ranges only appends its (signal, cell) keys to serving_dirty_keys; no snapshot changes inside the writer's transaction; the builder applies it, bumps version only when the payload changed, and records a cell:<signal>:<cell> tag in serving_changes.
-- MINGLA-INVARIANT: I-4943-A3 | issue #4943 | the snapshot read tells a built cell (possibly zero rows; a cell that empties keeps a zero-row snapshot) from an empty one (no row after the first full build) and from an unbuilt one (no row while the first full build is still running), so the deck never serves an unbuilt cell as empty; cell ids outside the grid bounds read as nothing.
-- MINGLA-INVARIANT: I-4943-A4 | issue #4943 | the builder adds no every-minute cron slot: it rides the existing city_pipeline_tick job through an error-trapped wrapper that never aborts the host job, and an idle tick writes nothing.
-- MINGLA-INVARIANT: I-4943-ORDER-ONLY | issue #4943 | the public snapshot payload carries order only: each row is [id, lat, lng, order key, review_count, 120-floor flag, price status, min, max, currency]; the order key ranks exactly like the score (strictly increasing) but is not the score nor an affine function of it; the anon-callable read returns no score field and does not read place_scores; the transform table is service-role only.
-- MINGLA-INVARIANT: I-4943-G2 | issue #4943 | every function classified "shared" in docs/contracts/read-path-classification.json has no EXECUTE for anon or authenticated; the builder and queue are service-role only; the only anon-callable serving function is the primary-key snapshot read.
--
-- FAILS-ON-REVERT: without 20290211004943 every block fails (the tables, triggers,
-- builder and read do not exist). Dropping a dirty trigger turns R-1 red (shown in R-1 itself).
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- ---------------------------------------------------------------------------
-- Fixture. Two cities (Raleigh-like, USD; Lagos-like, NGN), 90 places each
-- half spread over +/- 0.3 degrees and half over +/- 0.05 (so both the level-0 and level-1 radii see many rows), three signals with deterministic scores 60..200,
-- a few unservable places, price ranges in the local currency (some open-ended,
-- some legacy_unresolved, some absent) and one active FX snapshot.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943_city (city text PRIMARY KEY, lat float8, lng float8, cur char(3), unit bigint, salt int) ON COMMIT DROP;
INSERT INTO t4943_city VALUES ('a', 35.7796, -78.6382, 'USD', 1, 0), ('b', 6.4550, 3.3941, 'NGN', 1500, 1);

CREATE TEMP TABLE t4943_place ON COMMIT DROP AS
SELECT c.city, i,
       ('49430000-0000-4000-a000-' || lpad(to_hex(c.salt * 1000 + i), 12, '0'))::uuid AS id,
       c.lat + (((i * 37) % 61) - 30) / CASE WHEN i % 2 = 0 THEN 600.0 ELSE 100.0 END AS lat,
       c.lng + (((i * 53) % 67) - 33) / CASE WHEN i % 2 = 0 THEN 600.0 ELSE 100.0 END AS lng,
       c.cur, c.unit
FROM t4943_city c CROSS JOIN generate_series(1, 90) AS i;

INSERT INTO public.place_pool (id, name, lat, lng, is_active, is_servable, stored_photo_urls, review_count, thumbs_backfilled_at)
SELECT id, 'T4943 ' || city || i, lat, lng, true, (i % 11 <> 0),
       CASE WHEN i % 13 = 0 THEN ARRAY['__backfill_failed__'] ELSE ARRAY['https://x.supabase.co/storage/v1/object/public/place-photos/t4943/4943.jpg'] END,
       CASE WHEN i % 17 = 0 THEN NULL ELSE 1000 + i * 3 END,
       now()
FROM t4943_place;

INSERT INTO public.place_scores (place_id, signal_id, score, contributions)
SELECT p.id, s.sig, 60 + ((p.i * s.k + s.off + p.unit::int % 7) % 141), '{}'::jsonb
FROM t4943_place p
CROSS JOIN (VALUES ('t4943_a', 7, 3), ('t4943_b', 11, 5), ('t4943_c', 19, 1)) AS s(sig, k, off);

INSERT INTO public.place_discovery_price_ranges
  (place_pool_id, status, source_min_minor, source_max_minor, source_currency_code, source_type)
SELECT id,
       CASE WHEN i % 3 = 0 THEN 'active' ELSE 'legacy_unresolved' END,
       CASE WHEN i % 3 = 0 THEN ((i * 137) % 6000 + 200) * unit END,
       CASE WHEN i % 3 = 0 AND i % 6 <> 0 THEN ((i * 137) % 6000 + 2200) * unit END,
       CASE WHEN i % 3 = 0 THEN cur END,
       CASE WHEN i % 3 = 0 THEN 'provider' ELSE 'legacy_unresolved' END
FROM t4943_place
WHERE i % 3 <> 2;

INSERT INTO public.fx_rate_snapshots (id, provider, base_currency_code, provider_updated_at,
  provider_next_update_at, provider_eol_at, stale_after, expires_at, payload_sha256, status)
VALUES ('49430000-0000-4000-f000-000000000001', 'exchange_rate_api_open_v6', 'USD', now() - interval '1 hour',
  now() + interval '23 hours', now() + interval '30 days', now() + interval '1 day', now() + interval '2 days',
  't4943-sha', 'active');
INSERT INTO public.fx_rates (snapshot_id, currency_code, rate_per_base)
SELECT '49430000-0000-4000-f000-000000000001', code, CASE code WHEN 'NGN' THEN 1500 WHEN 'GBP' THEN 0.8 ELSE 1 END
FROM public.supported_brand_currencies WHERE active;

-- ---------------------------------------------------------------------------
-- U. Before the first full build finishes, a missing cell is 'unbuilt', not empty.
-- ---------------------------------------------------------------------------
DELETE FROM public.serving_state;
SELECT public.issue_4943_enqueue_all_place_cells() \g /dev/null
SELECT public.t4943_ok(public.issue_4943_serving_place_cell('t4943_a', '0:1:1') ->> 'state' = 'unbuilt'
  AND public.issue_4943_serving_place_cell('t4943_a', (SELECT public.issue_4943_cell_id(0, lat, lng) FROM t4943_place WHERE city = 'a' AND i = 1)) ->> 'state' = 'unbuilt',
  'U-1 while the first full build runs, a cell with no snapshot reads as unbuilt');

-- ---------------------------------------------------------------------------
-- Q. The fixture's writes only queued keys (I-4943-A2).
-- ---------------------------------------------------------------------------
SELECT public.t4943_ok(
  (SELECT count(*) FROM public.serving_dirty_keys) > 0
  AND NOT EXISTS (SELECT 1 FROM public.serving_place_cells WHERE signal_id LIKE 't4943_%'),
  'Q-1 source writes queued keys and built nothing in the writer''s transaction');
SELECT public.t4943_ok(
  (SELECT count(*) FROM public.serving_dirty_keys
    WHERE signal_id = 't4943_a' AND cell_id = (SELECT public.issue_4943_cell_id(0, lat, lng) FROM t4943_place WHERE city = 'a' AND i = 1)) >= 1,
  'Q-2 a score write queues exactly its (signal, level-0 cell) key');
SELECT public.t4943_ok(
  NOT EXISTS (SELECT 1 FROM public.serving_dirty_keys
    WHERE signal_id NOT IN ('*', 't4943_a', 't4943_b', 't4943_c')),
  'Q-3 no foreign signal was queued');

-- ---------------------------------------------------------------------------
-- B. Build.
-- ---------------------------------------------------------------------------
SELECT public.t4943_ok((public.issue_4943_build_serving(100000) ->> 'queued_after')::int = 0, 'B-1 the builder drains the queue');
SELECT public.t4943_ok(public.issue_4943_serving_place_cell('t4943_a', '0:1:1') ->> 'state' = 'empty'
  AND public.issue_4943_serving_place_cell('t4943_a', (SELECT cell_id FROM public.serving_place_cells WHERE signal_id = 't4943_a' ORDER BY cell_id LIMIT 1)) ->> 'state' = 'built'
  AND EXISTS (SELECT 1 FROM public.serving_state WHERE key = 'places_backfill_complete_at'),
  'U-2 after the first full build, a missing cell is empty and a populated cell is built');
SELECT public.t4943_ok(
  (SELECT count(*) FROM public.serving_place_cells WHERE signal_id = 't4943_a' AND cell_id LIKE '0:%') > 1
  AND (SELECT count(*) FROM public.serving_place_cells WHERE signal_id = 't4943_a' AND cell_id LIKE '1:%') >= 2,
  'B-2 both grid levels are built');
SELECT public.t4943_ok(
  (SELECT sum(row_count) FROM public.serving_place_cells WHERE signal_id = 't4943_b' AND cell_id LIKE '0:%')
  = (SELECT count(*) FROM t4943_place p JOIN public.place_scores ps ON ps.place_id = p.id AND ps.signal_id = 't4943_b'
     WHERE ps.score >= 80 AND p.i % 11 <> 0 AND p.i % 13 <> 0)
  AND (SELECT sum(row_count) FROM public.serving_place_cells WHERE signal_id = 't4943_b' AND cell_id LIKE '0:%')
    = (SELECT sum(row_count) FROM public.serving_place_cells WHERE signal_id = 't4943_b' AND cell_id LIKE '1:%'),
  'B-3 every servable place at or above the floor is in exactly one cell per level; unservable and below-floor places are not');
SELECT public.t4943_ok(NOT EXISTS (
  SELECT 1 FROM public.serving_place_cells s, jsonb_array_elements(s.payload) e
  WHERE s.signal_id LIKE 't4943_%' AND public.issue_4943_cell_id(left(s.cell_id, 1)::int, (e->>1)::float8, (e->>2)::float8) <> s.cell_id),
  'B-4 every row sits in the cell it is filed under');

-- ---------------------------------------------------------------------------
-- O. The public payload carries order only.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943_okeys ON COMMIT DROP AS
SELECT s.signal_id, (e->>0)::uuid AS id, jsonb_array_length(e) AS n, (e->>3)::numeric AS okey, (e->>5)::int AS p120, ps.score
FROM public.serving_place_cells s
CROSS JOIN jsonb_array_elements(s.payload) e
JOIN public.place_scores ps ON ps.place_id = (e->>0)::uuid AND ps.signal_id = s.signal_id
WHERE s.signal_id LIKE 't4943_%' AND s.cell_id LIKE '0:%';
SELECT public.t4943_ok((SELECT count(*) FROM t4943_okeys) > 100 AND NOT EXISTS (SELECT 1 FROM t4943_okeys WHERE n <> 10),
  'O-1 every row has the order-only shape (10 fields)');
SELECT public.t4943_ok(NOT EXISTS (SELECT 1 FROM t4943_okeys WHERE okey = score),
  'O-2 no row carries its score where the order key goes');
SELECT public.t4943_ok(NOT EXISTS (SELECT 1 FROM t4943_okeys a JOIN t4943_okeys b ON a.signal_id = b.signal_id
    WHERE (a.score < b.score AND a.okey >= b.okey) OR (a.score = b.score AND a.okey <> b.okey)),
  'O-3 the order key ranks exactly like the score (strictly increasing)');
SELECT public.t4943_ok((SELECT count(DISTINCT round((okey - k.b0) / NULLIF(score - k.s0, 0), 3))
    FROM t4943_okeys, (SELECT okey AS b0, score AS s0 FROM t4943_okeys ORDER BY score LIMIT 1) k WHERE score <> k.s0) > 5,
  'O-4 the order key is not an affine function of the score');
SELECT public.t4943_ok(NOT EXISTS (SELECT 1 FROM t4943_okeys WHERE p120 <> CASE WHEN score >= 120 THEN 1 ELSE 0 END),
  'O-5 the floor flag says exactly whether the score is at least 120');
SELECT public.t4943_ok(
  NOT (public.issue_4943_serving_place_cell('t4943_a', (SELECT cell_id FROM public.serving_place_cells WHERE signal_id = 't4943_a' ORDER BY cell_id LIMIT 1)) ?| ARRAY['score', 'scores', 'contributions'])
  AND position('place_scores' IN pg_get_functiondef('public.issue_4943_serving_place_cell(text, text)'::regprocedure)) = 0
  AND position('score' IN lower(pg_get_functiondef('public.issue_4943_serving_place_cell(text, text)'::regprocedure))) = 0
  AND NOT has_table_privilege('anon', 'public.serving_order_transform', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.serving_order_transform', 'SELECT')
  AND NOT has_function_privilege('anon', 'public.issue_4943_order_key(numeric)', 'EXECUTE'),
  'O-6 the anon-callable read has no score field and never reads scores; the transform is service-role only');

-- ---------------------------------------------------------------------------
-- A. I-4943-A1 parity: snapshot + overlay == legacy RPC. 2 cities x 3 signals x
-- 2 price filters x 2 radii (level 0 and level 1), with exclusions and a limit.
-- The overlay mirrors supabase/functions/_shared/servingClient.ts.
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.t4943_cover(p_lat float8, p_lng float8, p_radius float8)
RETURNS SETOF text LANGUAGE plpgsql AS $f$
DECLARE
  v_level int := CASE WHEN p_radius <= 10000 THEN 0 ELSE 1 END;
  v_size float8 := public.issue_4943_cell_size(CASE WHEN p_radius <= 10000 THEN 0 ELSE 1 END);
  v_dlat float8 := p_radius / 110000;
  v_latmin float8 := greatest(-90, p_lat - p_radius / 110000);
  v_latmax float8 := least(90, p_lat + p_radius / 110000);
  v_dlng float8;
  la bigint; lo bigint;
BEGIN
  v_dlng := p_radius / (110000 * cos(radians(least(89.9, greatest(abs(v_latmin), abs(v_latmax))))));
  FOR la IN floor(v_latmin / v_size)::bigint .. floor(v_latmax / v_size)::bigint LOOP
    FOR lo IN floor((p_lng - v_dlng) / v_size)::bigint .. floor((p_lng + v_dlng) / v_size)::bigint LOOP
      RETURN NEXT v_level || ':' || la || ':' || lo;
    END LOOP;
  END LOOP;
END
$f$;

CREATE FUNCTION pg_temp.t4943_overlay(p_signal text, p_min numeric, p_lat float8, p_lng float8, p_radius float8,
  p_exclude uuid[], p_limit int, p_cur char(3), p_pmin bigint, p_pmax bigint, p_fx uuid)
RETURNS uuid[] LANGUAGE sql AS $f$
  WITH rows AS (
    SELECT (e->>0)::uuid id, (e->>1)::float8 lat, (e->>2)::float8 lng, (e->>3)::numeric okey,
           (e->>4)::int reviews, (e->>5)::int p120
    FROM pg_temp.t4943_cover(p_lat, p_lng, p_radius) c(cell)
    JOIN public.serving_place_cells s ON s.signal_id = p_signal AND s.cell_id = c.cell
    CROSS JOIN jsonb_array_elements(s.payload) e
  )
  SELECT array_agg(r.id ORDER BY r.okey DESC, r.reviews DESC NULLS LAST, r.id)
  FROM (
    SELECT r.* FROM rows r
    CROSS JOIN LATERAL public.place_discovery_range_for_viewer(r.id, p_cur, p_fx) fp
    WHERE (p_min <= 80 OR r.p120 = 1)
      AND NOT (r.id = ANY(p_exclude))
      AND 6371000.0 * 2.0 * asin(sqrt(power(sin(radians(r.lat - p_lat) / 2.0), 2)
          + cos(radians(p_lat)) * cos(radians(r.lat)) * power(sin(radians(r.lng - p_lng) / 2.0), 2))) <= p_radius
      AND (p_cur IS NULL OR (fp.price_range_status = 'active'
        AND COALESCE(fp.display_currency_code, fp.source_currency_code) = p_cur
        AND (COALESCE(fp.display_max_minor, fp.source_max_minor) IS NULL
             OR COALESCE(fp.display_max_minor, fp.source_max_minor) >= COALESCE(p_pmin, 0))
        AND (p_pmax IS NULL OR COALESCE(fp.display_min_minor, fp.source_min_minor) <= p_pmax)))
    ORDER BY r.okey DESC, r.reviews DESC NULLS LAST, r.id
    LIMIT p_limit
  ) r;
$f$;

CREATE TEMP TABLE t4943_parity ON COMMIT DROP AS
SELECT c.city, s.sig, pf.label AS price, rad.r AS radius,
       (SELECT array_agg(l.place_id ORDER BY l.ord) FROM public.issue_1384_query_servable_places_by_signal(
          s.sig, s.fmin, c.lat + 0.02, c.lng - 0.03, rad.r,
          ARRAY(SELECT id FROM t4943_place WHERE city = c.city AND i IN (2, 5, 8)), 20,
          pf.pmin, pf.pmax, pf.cur, pf.fx) WITH ORDINALITY AS l(place_id, google_place_id, name, address, lat, lng,
          rating, review_count, price_level, price_range_start_cents, price_range_end_cents, opening_hours, website,
          photos, stored_photo_urls, types, primary_type, generative_summary, signal_score, signal_contributions,
          ai_reasoning, ai_score_raw, ord)) AS legacy,
       pg_temp.t4943_overlay(s.sig, s.fmin, c.lat + 0.02, c.lng - 0.03, rad.r,
          ARRAY(SELECT id FROM t4943_place WHERE city = c.city AND i IN (2, 5, 8)), 20,
          pf.cur, pf.pmin, pf.pmax, pf.fx) AS served
FROM t4943_city c
CROSS JOIN (VALUES ('t4943_a', 120::numeric), ('t4943_b', 120), ('t4943_c', 80)) AS s(sig, fmin)
CROSS JOIN (VALUES ('none', NULL::char(3), NULL::bigint, NULL::bigint, NULL::uuid),
                   ('usd_1000_4000', 'USD', 1000, 4000, '49430000-0000-4000-f000-000000000001'::uuid)) AS pf(label, cur, pmin, pmax, fx)
CROSS JOIN (VALUES (8000::float8), (40000::float8)) AS rad(r);

DO $d$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM t4943_parity ORDER BY city, sig, price, radius LOOP
    RAISE NOTICE 'parity % % % % m: legacy=% served=%', r.city, r.sig, r.price, r.radius,
      COALESCE(array_length(r.legacy, 1), 0), COALESCE(array_length(r.served, 1), 0);
  END LOOP;
END
$d$;
SELECT public.t4943_ok((SELECT count(*) FROM t4943_parity) = 24, 'A-0 24 parity cases ran');
SELECT public.t4943_ok(NOT EXISTS (SELECT 1 FROM t4943_parity WHERE legacy IS DISTINCT FROM served),
  'A-1 every case: snapshot + overlay returns the legacy rows in the legacy order');
SELECT public.t4943_ok((SELECT count(*) FROM t4943_parity WHERE COALESCE(array_length(legacy, 1), 0) > 0) >= 20,
  'A-2 the cases are not vacuous (non-empty answers)');
SELECT public.t4943_ok((SELECT count(*) FROM t4943_parity WHERE price <> 'none' AND city = 'b' AND COALESCE(array_length(legacy, 1), 0) > 0) >= 1,
  'A-3 the cross-currency price filter (NGN places, USD filter) is exercised');

-- ---------------------------------------------------------------------------
-- R. Rebuild on change (the freshness path).
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943_target ON COMMIT DROP AS
SELECT p.id, public.issue_4943_cell_id(0, p.lat, p.lng) AS cell
FROM t4943_place p JOIN public.place_scores ps ON ps.place_id = p.id AND ps.signal_id = 't4943_a'
WHERE p.city = 'a' AND p.i % 11 <> 0 AND p.i % 13 <> 0 AND ps.score >= 80
ORDER BY p.i LIMIT 1;
CREATE TEMP TABLE t4943_before ON COMMIT DROP AS
SELECT version, payload FROM public.serving_place_cells WHERE signal_id = 't4943_a' AND cell_id = (SELECT cell FROM t4943_target);

-- R-1 the trigger is what makes it fresh: with it dropped, a takedown queues nothing.
SAVEPOINT r1;
DROP TRIGGER issue_4943_place_pool_dirty_upd ON public.place_pool;
UPDATE public.place_pool SET is_servable = false WHERE id = (SELECT id FROM t4943_target);
SELECT public.t4943_ok(NOT EXISTS (SELECT 1 FROM public.serving_dirty_keys), 'R-1a with the trigger dropped, a takedown queues nothing (rollback proof)');
ROLLBACK TO SAVEPOINT r1;

UPDATE public.place_pool SET is_servable = false WHERE id = (SELECT id FROM t4943_target);
SELECT public.t4943_ok(
  EXISTS (SELECT 1 FROM public.serving_dirty_keys WHERE signal_id = '*' AND cell_id = (SELECT cell FROM t4943_target))
  AND (SELECT payload FROM public.serving_place_cells WHERE signal_id = 't4943_a' AND cell_id = (SELECT cell FROM t4943_target))
      = (SELECT payload FROM t4943_before),
  'R-1 a takedown queues its cell and changes no snapshot in the same transaction');
SELECT public.issue_4943_build_serving(1000);
SELECT public.t4943_ok(
  NOT EXISTS (SELECT 1 FROM public.serving_place_cells s, jsonb_array_elements(s.payload) e
              WHERE s.signal_id LIKE 't4943_%' AND (e->>0)::uuid = (SELECT id FROM t4943_target))
  AND COALESCE((SELECT version FROM public.serving_place_cells WHERE signal_id = 't4943_a' AND cell_id = (SELECT cell FROM t4943_target)), 0)
      <> (SELECT version FROM t4943_before)
  AND EXISTS (SELECT 1 FROM public.serving_changes WHERE tag = 'cell:t4943_a:' || (SELECT cell FROM t4943_target)),
  'R-2 after the builder runs the place is gone from every snapshot, the version moved and a purge tag was recorded');

-- R-3 an unchanged rebuild does not bump the version (no needless CDN churn).
CREATE TEMP TABLE t4943_v ON COMMIT DROP AS
SELECT signal_id, cell_id, version FROM public.serving_place_cells WHERE signal_id LIKE 't4943_%';
SELECT public.issue_4943_enqueue_all_place_cells();
SELECT public.issue_4943_build_serving(100000);
SELECT public.t4943_ok(NOT EXISTS (
  SELECT 1 FROM t4943_v v JOIN public.serving_place_cells s USING (signal_id, cell_id) WHERE s.version <> v.version),
  'R-3 a full rebuild with no source change keeps every version');

-- R-4 a score change re-orders the cell; a host price edit re-files the price.
UPDATE public.place_scores SET score = 200 WHERE signal_id = 't4943_a'
  AND place_id = (SELECT p.id FROM t4943_place p JOIN public.place_scores ps ON ps.place_id = p.id AND ps.signal_id = 't4943_a'
                  WHERE p.city = 'a' AND p.i % 11 <> 0 AND p.i % 13 <> 0 AND ps.score BETWEEN 80 AND 150
                    AND p.id <> (SELECT id FROM t4943_target) ORDER BY p.i LIMIT 1);
UPDATE public.place_discovery_price_ranges SET source_min_minor = 1, source_max_minor = 2
  WHERE place_pool_id = (SELECT id FROM t4943_place WHERE city = 'a' AND i = 6);
SELECT public.t4943_ok(
  EXISTS (SELECT 1 FROM public.serving_dirty_keys WHERE signal_id = 't4943_a')
  AND EXISTS (SELECT 1 FROM public.serving_dirty_keys WHERE signal_id = '*'
              AND cell_id = (SELECT public.issue_4943_cell_id(0, lat, lng) FROM t4943_place WHERE city = 'a' AND i = 6)),
  'R-4a a score write and a price edit each queue their keys');
SELECT public.issue_4943_build_serving(1000);
SELECT public.t4943_ok(EXISTS (
  SELECT 1 FROM public.serving_place_cells s, jsonb_array_elements(s.payload) e
  WHERE s.signal_id = 't4943_a' AND (e->>0)::uuid = (SELECT id FROM t4943_place WHERE city = 'a' AND i = 6)
    AND (e->>7)::bigint = 1 AND (e->>8)::bigint = 2),
  'R-4b the rebuilt snapshot carries the new price');
SELECT public.t4943_ok(NOT EXISTS (SELECT 1 FROM t4943_parity p WHERE p.legacy IS DISTINCT FROM pg_temp.t4943_overlay(
  p.sig, CASE p.sig WHEN 't4943_c' THEN 80 ELSE 120 END,
  (SELECT lat FROM t4943_city WHERE city = p.city) + 0.02, (SELECT lng FROM t4943_city WHERE city = p.city) - 0.03, p.radius,
  ARRAY(SELECT id FROM t4943_place WHERE city = p.city AND i IN (2, 5, 8)), 20,
  CASE WHEN p.price = 'none' THEN NULL ELSE 'USD' END, CASE WHEN p.price = 'none' THEN NULL ELSE 1000 END,
  CASE WHEN p.price = 'none' THEN NULL ELSE 4000 END,
  CASE WHEN p.price = 'none' THEN NULL ELSE '49430000-0000-4000-f000-000000000001'::uuid END)
  AND p.legacy IS NOT DISTINCT FROM (SELECT array_agg(l.place_id ORDER BY l.ord) FROM public.issue_1384_query_servable_places_by_signal(
    p.sig, CASE p.sig WHEN 't4943_c' THEN 80 ELSE 120 END,
    (SELECT lat FROM t4943_city WHERE city = p.city) + 0.02, (SELECT lng FROM t4943_city WHERE city = p.city) - 0.03, p.radius,
    ARRAY(SELECT id FROM t4943_place WHERE city = p.city AND i IN (2, 5, 8)), 20,
    CASE WHEN p.price = 'none' THEN NULL::bigint ELSE 1000 END, CASE WHEN p.price = 'none' THEN NULL::bigint ELSE 4000 END,
    CASE WHEN p.price = 'none' THEN NULL::char(3) ELSE 'USD' END,
    CASE WHEN p.price = 'none' THEN NULL ELSE '49430000-0000-4000-f000-000000000001'::uuid END) WITH ORDINALITY AS l(place_id, a2, a3, a4, a5, a6,
    a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17, a18, a19, a20, a21, a22, ord))),
  'R-5 after the changes, served and legacy still agree in every case');

-- E-1 a cell that empties keeps a zero-row snapshot (still 'built', never 'unbuilt').
CREATE TEMP TABLE t4943_ecell ON COMMIT DROP AS
SELECT s.cell_id FROM public.serving_place_cells s WHERE s.signal_id = 't4943_a' AND s.cell_id LIKE '0:%' AND s.row_count > 0
ORDER BY s.row_count, s.cell_id LIMIT 1;
UPDATE public.place_pool SET is_servable = false
WHERE id IN (SELECT id FROM t4943_place WHERE public.issue_4943_cell_id(0, lat, lng) = (SELECT cell_id FROM t4943_ecell));
SELECT public.issue_4943_build_serving(1000) \g /dev/null
SELECT public.t4943_ok(
  (SELECT row_count FROM public.serving_place_cells WHERE signal_id = 't4943_a' AND cell_id = (SELECT cell_id FROM t4943_ecell)) = 0
  AND public.issue_4943_serving_place_cell('t4943_a', (SELECT cell_id FROM t4943_ecell)) ->> 'state' = 'built'
  AND jsonb_array_length(public.issue_4943_serving_place_cell('t4943_a', (SELECT cell_id FROM t4943_ecell)) -> 'rows') = 0
  AND EXISTS (SELECT 1 FROM public.serving_changes WHERE tag = 'cell:t4943_a:' || (SELECT cell_id FROM t4943_ecell)),
  'E-1 an emptied cell keeps a zero-row built snapshot and records a purge tag');

-- C. Scheduling (I-4943-A4).
SELECT public.t4943_ok(
  -- issue_4943_minutely_kickers (20290305134943) is not a new slot: it replaces eight existing every-minute
  -- HTTP kick jobs with one, and never calls the serving builder.
  NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname LIKE 'issue_4943%' AND schedule = '* * * * *'
              AND jobname <> 'issue_4943_minutely_kickers')
  AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers' AND command LIKE '%issue_4943_build_serving%')
  AND (SELECT count(*) FROM cron.job WHERE command LIKE '%issue_4943_build_serving%') = 1
  AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'city_pipeline_tick'
              AND command LIKE 'SELECT public.tg_kick_city_pipeline()%; SELECT public.issue_4943_build_serving_tick();'),
  'C-1 no new every-minute slot: the builder rides city_pipeline_tick, after the city pipeline kick');
SELECT updated_at AS t4943_last_build_at FROM public.serving_state WHERE key = 'places_last_build' \gset
SELECT public.t4943_ok((public.issue_4943_build_serving(1000) ->> 'keys')::int = 0, 'C-2a an idle tick builds nothing');
SELECT public.t4943_ok((SELECT updated_at FROM public.serving_state WHERE key = 'places_last_build') = :'t4943_last_build_at'::timestamptz,
  'C-2 an idle tick writes nothing');
SAVEPOINT c3;
-- pg_cron's own city_pipeline_tick runs every minute in the replay database. Take the tick's lock BEFORE this
-- test writes anything: a running tick finishes first, and no tick can then start or wait on rows written here.
-- (Taking it after the writes let a running tick wait on this transaction's rows while this waited on the
-- tick's lock: a deadlock that failed unrelated PRs.) The tick's try-lock is re-entrant for this session.
SELECT pg_advisory_xact_lock(hashtextextended('issue_4943:build_serving_tick', 0));
SELECT public.issue_4943_enqueue_place_cells('t4943_a', 35.78, -78.64);
ALTER FUNCTION public.issue_4943_build_place_cell(text, text) RENAME TO t4943_moved_away;
SELECT public.issue_4943_build_serving_tick();
SELECT public.t4943_ok((SELECT value ->> 'sqlstate' FROM public.serving_state WHERE key = 'places_last_error') IS NOT NULL,
  'C-3 a builder failure inside the tick is recorded and does not raise into the host job');
ROLLBACK TO SAVEPOINT c3;

-- R-6 a run cut short by its time budget keeps every key it did not build.
SELECT public.issue_4943_enqueue_all_place_cells() AS t4943_queued \gset
SELECT (public.issue_4943_build_serving(100000, interval '0 seconds') ->> 'keys')::int AS t4943_built \gset
SELECT public.t4943_ok(:t4943_built = 1 AND (SELECT count(*) FROM public.serving_dirty_keys) = :t4943_queued - 1,
  'R-6 a zero budget builds one key and leaves every other key queued');
SELECT public.t4943_ok((public.issue_4943_build_serving(100000) ->> 'queued_after')::int = 0, 'R-6b the next run drains the rest');

-- ---------------------------------------------------------------------------
-- G. I-4943-G2 authority.
-- ---------------------------------------------------------------------------
-- The shared list is the "shared" entries of docs/contracts/read-path-classification.json
-- (the Node G1 test asserts this list matches that file).
-- G2-SHARED-FUNCTIONS: issue_1384_query_servable_places_by_signal,discover_v2_facets,discover_v2_facets_exact,discover_v2_option_count,discover_v2_items,discover_v2_city_context
SELECT public.t4943_ok(NOT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(role)
  WHERE n.nspname = 'public'
    AND p.proname = ANY(ARRAY['issue_1384_query_servable_places_by_signal', 'discover_v2_facets', 'discover_v2_facets_exact',
                              'discover_v2_option_count', 'discover_v2_items', 'discover_v2_city_context'])
    AND has_function_privilege(r.role, p.oid, 'EXECUTE')),
  'G-1 no shared function is executable by anon or authenticated');
SELECT public.t4943_ok((SELECT count(DISTINCT p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = ANY(ARRAY['issue_1384_query_servable_places_by_signal', 'discover_v2_facets',
    'discover_v2_facets_exact', 'discover_v2_option_count', 'discover_v2_items', 'discover_v2_city_context'])) = 6,
  'G-1b every listed shared function exists (the list is not stale)');
SELECT public.t4943_ok(NOT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(role)
  WHERE n.nspname = 'public' AND p.proname LIKE 'issue_4943_%'
    AND p.proname NOT IN ('issue_4943_serving_place_cell', 'issue_4943_serving_discover')
    AND has_function_privilege(r.role, p.oid, 'EXECUTE')),
  'G-2 the builder, queue and trigger functions are not executable by anon or authenticated');
SELECT public.t4943_ok(
  has_function_privilege('anon', 'public.issue_4943_serving_place_cell(text, text)', 'EXECUTE')
  AND NOT has_table_privilege('anon', 'public.serving_place_cells', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.serving_place_cells', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.serving_dirty_keys', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.serving_changes', 'SELECT'),
  'G-3 anon may only call the snapshot read; the tables are closed');

SELECT cell_id AS t4943_busy_cell FROM public.serving_place_cells
  WHERE signal_id = 't4943_a' AND cell_id LIKE '0:%' ORDER BY row_count DESC, cell_id LIMIT 1 \gset
SET LOCAL ROLE anon;
SELECT public.t4943_ok(
  jsonb_array_length(public.issue_4943_serving_place_cell('t4943_a', :'t4943_busy_cell') -> 'rows') > 0,
  'G-4 anon reads a built cell through the snapshot read');
SELECT public.t4943_ok(
  public.issue_4943_serving_place_cell('t4943_a', '0:1:1') ->> 'version' IS NULL
  AND jsonb_array_length(public.issue_4943_serving_place_cell('t4943_a', '0:1:1') -> 'rows') = 0,
  'G-5 an empty cell reads as zero rows, not an error');
SELECT public.t4943_ok(public.issue_4943_serving_place_cell('x; drop', '0:1:1') IS NULL
  AND public.issue_4943_serving_place_cell('t4943_a', '9:1:1') IS NULL
  AND public.issue_4943_serving_place_cell('t4943_a', '0:9999:1') IS NULL
  AND public.issue_4943_serving_place_cell('t4943_a', '1:200:1') IS NULL
  AND public.issue_4943_serving_place_cell('t4943_a', '0:-901:1') IS NULL,
  'G-6 malformed keys return nothing');
RESET ROLE;

ROLLBACK;
