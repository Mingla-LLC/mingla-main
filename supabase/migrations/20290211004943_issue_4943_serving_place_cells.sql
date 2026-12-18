-- Issue #4943 step 1 (A, "near you"): a location-keyed serving layer for the
-- deck's shared read, rebuilt on change instead of computed per request.
--
-- Today every deck open calls issue_1384_query_servable_places_by_signal once
-- per chip. With no usable spatial predicate it walks every place WORLDWIDE
-- that scores above the floor for that signal, heap-fetches each one from
-- place_pool, and only then drops the ones outside the radius (Raleigh +
-- drinks: 1,800 rows opened, 50 kept, ~0.95 s cold). That answer is the same
-- for everyone standing in the same area.
--
-- This migration adds, without dropping or changing anything that exists:
--   1. A fixed geo grid. Level 0 cells are 0.1 x 0.1 degrees, level 1 cells
--      0.5 x 0.5 degrees and nest exactly (5 x 5 level-0 cells). The id is
--      '<level>:<floor(lat/size)>:<floor(lng/size)>'. A plain degree grid is
--      used (no cos(lat) scaling, a deliberate deviation from the spec text):
--      it keeps the levels nested, so one place change marks exactly one cell
--      per level dirty, and it only means more, narrower cells at high latitude.
--   2. serving_place_cells(signal_id, cell_id): every servable place in that
--      cell scoring at least the serving floor (80, the lowest chip floor) for
--      that signal, as a compact ordered index: [place id, lat, lng, order key,
--      review_count, passes the 120 floor (0/1), price status, source min,
--      source max, source currency]. The public payload carries order only:
--      the order key is a fixed, non-public, strictly increasing transform of
--      the score (serving_order_transform), so it ranks places exactly like the
--      score does without revealing score values. Real scores are read
--      server-side by the deck for the few rows it keeps.
--      Card fields are NOT copied: the deck already hydrates the few rows it
--      keeps with one primary-key read, so the snapshot stays small enough to
--      sit in a CDN (a dense 0.5-degree cell is a few hundred KB, not MB).
--   3. serving_dirty_keys: an append-only queue. Triggers on place_pool,
--      place_scores and place_discovery_price_ranges only INSERT the affected
--      (signal, cell) keys here; they never rebuild inside the writer's
--      transaction.
--   4. issue_4943_build_serving(limit): the one builder (service role only).
--      Drains the queue, rebuilds those cells, bumps version only when the
--      payload changed, and records (tag, changed_at) in serving_changes for
--      a CDN purge.
--   5. issue_4943_serving_place_cell(signal, cell): the only read. A primary
--      key lookup of an already-built snapshot for the Vercel route
--      (api/explore/v1/places.js), which serves it through the CDN. It says
--      whether a cell is built, empty or not built yet: until the first full
--      build has finished a missing cell is 'unbuilt' (the deck then uses the
--      legacy RPC for that chip), afterwards a missing cell is 'empty'. A cell
--      that empties out keeps a zero-row snapshot.
--   6. pg_cron: no new every-minute slot. The builder rides the existing
--      every-minute city_pipeline_tick job (after the city pipeline kick, in
--      its own error-trapped block), plus a nightly full re-enqueue at 03:23 as
--      the safety net. The first run is a backfill (every populated cell queued).
--
-- Nothing reads these tables until admin_config
-- 'issue_4943_places_snapshot_pct' is raised above 0 (default absent = 0),
-- so applying this migration changes no live behaviour. Rollback: set the
-- pct to 0; the legacy RPC is untouched.

BEGIN;

-- ── 1. Grid ──────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_cell_size(p_level integer)
RETURNS double precision
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $function$
  SELECT CASE p_level WHEN 0 THEN 0.1::double precision
                      WHEN 1 THEN 0.5::double precision END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_cell_id(
  p_level integer,
  p_lat double precision,
  p_lng double precision
)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN p_lat IS NULL OR p_lng IS NULL OR public.issue_4943_cell_size(p_level) IS NULL THEN NULL
    ELSE p_level::text
      || ':' || pg_catalog.floor(p_lat / public.issue_4943_cell_size(p_level))::bigint::text
      || ':' || pg_catalog.floor(p_lng / public.issue_4943_cell_size(p_level))::bigint::text
  END;
$function$;

-- The lowest mood floor any deck chip uses (Movies / Flowers = 80; every
-- other chip is 120). The serving client refuses a lower floor.
CREATE OR REPLACE FUNCTION public.issue_4943_place_cell_score_floor()
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$ SELECT 80::numeric $function$;

-- ── 2. Tables ────────────────────────────────────────────────────────────────

-- The order-key transform: 200 unit segments with random positive slopes, so
-- key(score) is strictly increasing but its values say nothing about scores.
-- Service-role only. Not a credential; regenerating it only re-keys snapshots
-- (follow with issue_4943_enqueue_all_place_cells()).
CREATE TABLE public.serving_order_transform (
  segment integer PRIMARY KEY CHECK (segment BETWEEN 0 AND 200),
  base numeric NOT NULL,
  slope numeric NOT NULL CHECK (slope > 0)
);
INSERT INTO public.serving_order_transform (segment, base, slope)
SELECT seg, COALESCE(SUM(sl) OVER (ORDER BY seg ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), sl
FROM (SELECT seg, round((1 + random() * 99)::numeric, 6) AS sl FROM generate_series(0, 200) AS seg) t;
ALTER TABLE public.serving_order_transform ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.serving_order_transform FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.serving_order_transform TO service_role;

CREATE OR REPLACE FUNCTION public.issue_4943_order_key(p_score numeric)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT round(t.base + t.slope * (p_score - t.segment), 10)
  FROM public.serving_order_transform t
  WHERE t.segment = LEAST(200, GREATEST(0, pg_catalog.floor(p_score)::integer));
$function$;

CREATE SEQUENCE public.serving_version_seq;

CREATE TABLE public.serving_place_cells (
  signal_id text NOT NULL,
  cell_id text NOT NULL CHECK (cell_id ~ '^[01]:-?[0-9]{1,4}:-?[0-9]{1,4}$'),
  version bigint NOT NULL,
  payload jsonb NOT NULL,
  row_count integer NOT NULL CHECK (row_count >= 0),
  built_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (signal_id, cell_id)
);
CREATE INDEX serving_place_cells_cell_idx ON public.serving_place_cells (cell_id);

CREATE TABLE public.serving_dirty_keys (
  id bigserial PRIMARY KEY,
  scope text NOT NULL CHECK (scope IN ('place_cell')),
  -- '*' = every signal of that cell (a place moved, changed servability or price)
  signal_id text NOT NULL,
  cell_id text NOT NULL,
  enqueued_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.serving_changes (
  id bigserial PRIMARY KEY,
  tag text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX serving_changes_changed_at_idx ON public.serving_changes (changed_at);

CREATE TABLE public.serving_state (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.serving_place_cells ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.serving_dirty_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.serving_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.serving_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.serving_place_cells, public.serving_dirty_keys,
  public.serving_changes, public.serving_state FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.serving_version_seq, public.serving_dirty_keys_id_seq,
  public.serving_changes_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.serving_place_cells, public.serving_dirty_keys,
  public.serving_changes, public.serving_state TO service_role;

-- ── 3. Dirty-key triggers (enqueue only; never rebuild in-transaction) ───────

-- I-4943-A2: a source write marks exactly its keys dirty and does no other work.
CREATE OR REPLACE FUNCTION public.issue_4943_enqueue_place_cells(
  p_signal_id text,
  p_lat double precision,
  p_lng double precision
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  INSERT INTO public.serving_dirty_keys (scope, signal_id, cell_id)
  SELECT 'place_cell', p_signal_id, public.issue_4943_cell_id(l, p_lat, p_lng)
  FROM pg_catalog.unnest(ARRAY[0, 1]) AS l
  WHERE p_lat IS NOT NULL AND p_lng IS NOT NULL;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_place_pool_dirty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.issue_4943_enqueue_place_cells('*', OLD.lat, OLD.lng);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE')
     AND (TG_OP = 'INSERT'
          OR OLD.lat IS DISTINCT FROM NEW.lat
          OR OLD.lng IS DISTINCT FROM NEW.lng) THEN
    PERFORM public.issue_4943_enqueue_place_cells('*', NEW.lat, NEW.lng);
  END IF;
  RETURN NULL;
END;
$function$;

CREATE TRIGGER issue_4943_place_pool_dirty_ins
AFTER INSERT ON public.place_pool
FOR EACH ROW
WHEN (NEW.is_servable IS TRUE AND NEW.is_active IS TRUE AND NEW.lat IS NOT NULL)
EXECUTE FUNCTION public.issue_4943_place_pool_dirty();

-- Only the columns the snapshot carries or that decide servability.
CREATE TRIGGER issue_4943_place_pool_dirty_upd
AFTER UPDATE OF lat, lng, is_servable, is_active, stored_photo_urls, review_count
ON public.place_pool
FOR EACH ROW
WHEN (
  (OLD.lat, OLD.lng, OLD.is_servable, OLD.is_active, OLD.stored_photo_urls, OLD.review_count)
  IS DISTINCT FROM
  (NEW.lat, NEW.lng, NEW.is_servable, NEW.is_active, NEW.stored_photo_urls, NEW.review_count)
)
EXECUTE FUNCTION public.issue_4943_place_pool_dirty();

CREATE TRIGGER issue_4943_place_pool_dirty_del
AFTER DELETE ON public.place_pool
FOR EACH ROW
WHEN (OLD.lat IS NOT NULL)
EXECUTE FUNCTION public.issue_4943_place_pool_dirty();

-- place_scores is written in bulk by the scoring pipeline: statement-level
-- with transition tables, one INSERT ... SELECT per statement.
CREATE OR REPLACE FUNCTION public.issue_4943_place_scores_dirty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.serving_dirty_keys (scope, signal_id, cell_id)
    SELECT DISTINCT 'place_cell', n.signal_id, public.issue_4943_cell_id(l, pp.lat, pp.lng)
    FROM issue_4943_new_rows n
    JOIN public.place_pool pp ON pp.id = n.place_id
    CROSS JOIN pg_catalog.unnest(ARRAY[0, 1]) AS l
    WHERE n.score >= public.issue_4943_place_cell_score_floor()
      AND pp.lat IS NOT NULL AND pp.lng IS NOT NULL;
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO public.serving_dirty_keys (scope, signal_id, cell_id)
    SELECT DISTINCT 'place_cell', k.signal_id, public.issue_4943_cell_id(l, pp.lat, pp.lng)
    FROM issue_4943_old_rows o
    JOIN issue_4943_new_rows n ON n.id = o.id
    CROSS JOIN LATERAL (VALUES (o.signal_id, o.place_id), (n.signal_id, n.place_id)) AS k(signal_id, place_id)
    JOIN public.place_pool pp ON pp.id = k.place_id
    CROSS JOIN pg_catalog.unnest(ARRAY[0, 1]) AS l
    WHERE (o.score, o.signal_id, o.place_id) IS DISTINCT FROM (n.score, n.signal_id, n.place_id)
      AND GREATEST(o.score, n.score) >= public.issue_4943_place_cell_score_floor()
      AND pp.lat IS NOT NULL AND pp.lng IS NOT NULL;
  ELSE
    INSERT INTO public.serving_dirty_keys (scope, signal_id, cell_id)
    SELECT DISTINCT 'place_cell', o.signal_id, public.issue_4943_cell_id(l, pp.lat, pp.lng)
    FROM issue_4943_old_rows o
    JOIN public.place_pool pp ON pp.id = o.place_id
    CROSS JOIN pg_catalog.unnest(ARRAY[0, 1]) AS l
    WHERE o.score >= public.issue_4943_place_cell_score_floor()
      AND pp.lat IS NOT NULL AND pp.lng IS NOT NULL;
  END IF;
  RETURN NULL;
END;
$function$;

CREATE TRIGGER issue_4943_place_scores_dirty_ins
AFTER INSERT ON public.place_scores
REFERENCING NEW TABLE AS issue_4943_new_rows
FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_place_scores_dirty();
CREATE TRIGGER issue_4943_place_scores_dirty_upd
AFTER UPDATE ON public.place_scores
REFERENCING OLD TABLE AS issue_4943_old_rows NEW TABLE AS issue_4943_new_rows
FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_place_scores_dirty();
CREATE TRIGGER issue_4943_place_scores_dirty_del
AFTER DELETE ON public.place_scores
REFERENCING OLD TABLE AS issue_4943_old_rows
FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_place_scores_dirty();

-- A host editing a venue's price range changes the price fields in the index.
CREATE OR REPLACE FUNCTION public.issue_4943_price_range_dirty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_place uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.place_pool_id ELSE NEW.place_pool_id END;
BEGIN
  PERFORM public.issue_4943_enqueue_place_cells('*', pp.lat, pp.lng)
  FROM public.place_pool pp
  WHERE pp.id = v_place;
  RETURN NULL;
END;
$function$;

CREATE TRIGGER issue_4943_price_range_dirty
AFTER INSERT OR UPDATE OR DELETE ON public.place_discovery_price_ranges
FOR EACH ROW EXECUTE FUNCTION public.issue_4943_price_range_dirty();

-- ── 4. Builder ───────────────────────────────────────────────────────────────

-- Rebuilds one cell for one signal ('*' = every signal). Returns the number of
-- (signal, cell) snapshots whose payload changed (inserted, replaced or removed).
CREATE OR REPLACE FUNCTION public.issue_4943_build_place_cell(
  p_cell_id text,
  p_signal_id text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_level integer;
  v_lat_idx bigint;
  v_lng_idx bigint;
  v_size double precision;
  v_changed integer := 0;
  v_removed integer := 0;
BEGIN
  IF p_cell_id IS NULL OR p_cell_id !~ '^[01]:-?[0-9]{1,4}:-?[0-9]{1,4}$' THEN
    RETURN 0;
  END IF;
  v_level := pg_catalog.split_part(p_cell_id, ':', 1)::integer;
  v_lat_idx := pg_catalog.split_part(p_cell_id, ':', 2)::bigint;
  v_lng_idx := pg_catalog.split_part(p_cell_id, ':', 3)::bigint;
  v_size := public.issue_4943_cell_size(v_level);

  CREATE TEMP TABLE IF NOT EXISTS issue_4943_cell_build (
    signal_id text PRIMARY KEY,
    payload jsonb NOT NULL,
    row_count integer NOT NULL
  ) ON COMMIT DROP;
  TRUNCATE issue_4943_cell_build;

  -- Location first: the bounding box rides idx_place_pool_geo (lat, lng)
  -- WHERE is_active; the exact cell test then removes float edge cases. The
  -- order is the legacy RPC's (score DESC, review_count DESC NULLS LAST) with
  -- the place id as a deterministic final tie-break.
  INSERT INTO issue_4943_cell_build (signal_id, payload, row_count)
  SELECT
    ps.signal_id,
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_array(
        pp.id, pp.lat, pp.lng, public.issue_4943_order_key(ps.score), pp.review_count,
        CASE WHEN ps.score >= 120 THEN 1 ELSE 0 END,
        r.status, r.source_min_minor, r.source_max_minor, r.source_currency_code
      )
      ORDER BY ps.score DESC, pp.review_count DESC NULLS LAST, pp.id
    ),
    pg_catalog.count(*)::integer
  FROM public.place_pool pp
  JOIN public.place_scores ps ON ps.place_id = pp.id
  LEFT JOIN public.place_discovery_price_ranges r ON r.place_pool_id = pp.id
  WHERE pp.is_active = true
    AND pp.lat >= v_lat_idx * v_size - 1e-9
    AND pp.lat < (v_lat_idx + 1) * v_size + 1e-9
    AND pp.lng >= v_lng_idx * v_size - 1e-9
    AND pp.lng < (v_lng_idx + 1) * v_size + 1e-9
    AND public.issue_4943_cell_id(v_level, pp.lat, pp.lng) = p_cell_id
    AND public.issue_4490_place_is_servable(pp.is_servable, pp.is_active, pp.stored_photo_urls)
    AND ps.score >= public.issue_4943_place_cell_score_floor()
    AND (p_signal_id = '*' OR ps.signal_id = p_signal_id)
  GROUP BY ps.signal_id;

  WITH upserted AS (
    INSERT INTO public.serving_place_cells AS s
      (signal_id, cell_id, version, payload, row_count, built_at)
    SELECT b.signal_id, p_cell_id, pg_catalog.nextval('public.serving_version_seq'),
           b.payload, b.row_count, pg_catalog.now()
    FROM issue_4943_cell_build b
    ON CONFLICT (signal_id, cell_id) DO UPDATE
      SET version = EXCLUDED.version,
          payload = EXCLUDED.payload,
          row_count = EXCLUDED.row_count,
          built_at = EXCLUDED.built_at
      WHERE s.payload IS DISTINCT FROM EXCLUDED.payload
    RETURNING s.signal_id
  ), tagged AS (
    INSERT INTO public.serving_changes (tag)
    SELECT 'cell:' || u.signal_id || ':' || p_cell_id FROM upserted u
    RETURNING 1
  )
  SELECT pg_catalog.count(*) INTO v_changed FROM tagged;

  -- A cell that emptied keeps a zero-row snapshot, so "built and empty" stays
  -- distinguishable from "never built".
  WITH removed AS (
    UPDATE public.serving_place_cells s
    SET version = pg_catalog.nextval('public.serving_version_seq'),
        payload = '[]'::jsonb,
        row_count = 0,
        built_at = pg_catalog.now()
    WHERE s.cell_id = p_cell_id
      AND (p_signal_id = '*' OR s.signal_id = p_signal_id)
      AND s.row_count > 0
      AND NOT EXISTS (SELECT 1 FROM issue_4943_cell_build b WHERE b.signal_id = s.signal_id)
    RETURNING s.signal_id
  ), tagged AS (
    INSERT INTO public.serving_changes (tag)
    SELECT 'cell:' || r.signal_id || ':' || p_cell_id FROM removed r
    RETURNING 1
  )
  SELECT pg_catalog.count(*) INTO v_removed FROM tagged;

  RETURN v_changed + v_removed;
END;
$function$;

-- Every populated cell (both levels), plus every cell that already has a
-- snapshot (so a cell that emptied out is cleared). Index-only friendly.
CREATE OR REPLACE FUNCTION public.issue_4943_enqueue_all_place_cells()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count integer;
  v_max_id bigint;
BEGIN
  WITH cells AS (
    SELECT DISTINCT public.issue_4943_cell_id(l, pp.lat, pp.lng) AS cell_id
    FROM public.place_pool pp
    CROSS JOIN pg_catalog.unnest(ARRAY[0, 1]) AS l
    WHERE pp.is_active = true AND pp.lat IS NOT NULL AND pp.lng IS NOT NULL
    UNION
    SELECT DISTINCT s.cell_id FROM public.serving_place_cells s
  ), ins AS (
    INSERT INTO public.serving_dirty_keys (scope, signal_id, cell_id)
    SELECT 'place_cell', '*', c.cell_id FROM cells c WHERE c.cell_id IS NOT NULL
    RETURNING id
  )
  SELECT pg_catalog.count(*), pg_catalog.max(id) INTO v_count, v_max_id FROM ins;
  INSERT INTO public.serving_state (key, value, updated_at)
  VALUES ('places_full_enqueue', pg_catalog.jsonb_build_object('cells', v_count, 'max_id', COALESCE(v_max_id, 0), 'at', pg_catalog.now()), pg_catalog.now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  RETURN v_count;
END;
$function$;

-- The one builder. Takes up to p_limit queued keys (deduplicated; a '*' key
-- for a cell absorbs that cell's per-signal keys), rebuilds them one by one and
-- removes each key only after its cell is rebuilt, so a run cut short by its
-- time budget (or a statement timeout) loses nothing. Keys queued after the run
-- started stay queued for the next run. One run at a time (advisory lock).
-- Measured on production data (read-only, 2026-12-17): the densest level-1 cell
-- (Raleigh, all 16 signals, 8,544 rows) builds in about 1.3 s, so the default
-- budget of 25 s covers a normal minute's changes and the backfill drains over
-- a few minutes.
CREATE OR REPLACE FUNCTION public.issue_4943_build_serving(
  p_limit integer DEFAULT 300,
  p_budget interval DEFAULT interval '25 seconds'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_key record;
  v_max_id bigint;
  v_keys integer := 0;
  v_changed integer := 0;
  v_left bigint;
  v_started timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(4943001) THEN
    RETURN pg_catalog.jsonb_build_object('skipped', 'locked');
  END IF;

  SELECT pg_catalog.max(d.id) INTO v_max_id FROM public.serving_dirty_keys d;

  FOR v_key IN
    WITH picked AS (
      SELECT d.id, d.signal_id, d.cell_id
      FROM public.serving_dirty_keys d
      WHERE d.id <= v_max_id
      ORDER BY d.id
      LIMIT GREATEST(COALESCE(p_limit, 300), 1)
    )
    SELECT p.signal_id, p.cell_id, pg_catalog.min(p.id) AS first_id
    FROM picked p
    WHERE p.signal_id = '*'
       OR NOT EXISTS (SELECT 1 FROM picked w WHERE w.cell_id = p.cell_id AND w.signal_id = '*')
    GROUP BY p.signal_id, p.cell_id
    ORDER BY first_id
  LOOP
    EXIT WHEN v_keys > 0 AND pg_catalog.clock_timestamp() - v_started > COALESCE(p_budget, interval '25 seconds');
    v_keys := v_keys + 1;
    v_changed := v_changed + public.issue_4943_build_place_cell(v_key.cell_id, v_key.signal_id);
    DELETE FROM public.serving_dirty_keys d
    WHERE d.id <= v_max_id
      AND d.cell_id = v_key.cell_id
      AND (v_key.signal_id = '*' OR d.signal_id = v_key.signal_id);
  END LOOP;

  SELECT pg_catalog.count(*) INTO v_left FROM public.serving_dirty_keys;

  -- The first full build is complete once nothing queued by the last full
  -- enqueue is left. From then on a cell with no snapshot row reads as empty.
  IF NOT EXISTS (SELECT 1 FROM public.serving_state WHERE key = 'places_backfill_complete_at')
     AND EXISTS (SELECT 1 FROM public.serving_state WHERE key = 'places_full_enqueue')
     AND NOT EXISTS (
       SELECT 1 FROM public.serving_dirty_keys d
       WHERE d.id <= (SELECT (value ->> 'max_id')::bigint FROM public.serving_state WHERE key = 'places_full_enqueue')
     ) THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('places_backfill_complete_at', pg_catalog.to_jsonb(pg_catalog.now()), pg_catalog.now());
  END IF;

  -- An idle tick writes nothing (no WAL, no row churn).
  IF v_keys = 0 THEN
    RETURN pg_catalog.jsonb_build_object('keys', 0, 'changed', 0, 'queued_after', v_left);
  END IF;

  DELETE FROM public.serving_changes WHERE changed_at < pg_catalog.now() - interval '1 day';

  INSERT INTO public.serving_state (key, value, updated_at)
  VALUES ('places_last_build', pg_catalog.jsonb_build_object(
      'keys', v_keys, 'changed', v_changed, 'queued_after', v_left,
      'ms', (EXTRACT(epoch FROM pg_catalog.clock_timestamp() - v_started) * 1000)::integer,
      'at', pg_catalog.now()), pg_catalog.now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  IF v_left = 0 THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('places_queue_empty_at', pg_catalog.to_jsonb(pg_catalog.now()), pg_catalog.now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END IF;

  RETURN pg_catalog.jsonb_build_object('keys', v_keys, 'changed', v_changed, 'queued_after', v_left);
END;
$function$;

-- ── 5. The read the CDN route makes (only on a CDN miss) ─────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_cell_id_in_bounds(p_cell_id text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT p_cell_id ~ '^[01]:-?[0-9]{1,4}:-?[0-9]{1,4}$'
    AND CASE pg_catalog.split_part(p_cell_id, ':', 1)
      WHEN '0' THEN pg_catalog.split_part(p_cell_id, ':', 2)::integer BETWEEN -900 AND 900
                AND pg_catalog.split_part(p_cell_id, ':', 3)::integer BETWEEN -1800 AND 1800
      ELSE pg_catalog.split_part(p_cell_id, ':', 2)::integer BETWEEN -180 AND 180
       AND pg_catalog.split_part(p_cell_id, ':', 3)::integer BETWEEN -360 AND 360
    END;
$function$;

-- state: 'built' (a snapshot row, possibly zero rows), 'empty' (no row, and the
-- first full build has finished, so the cell has no servable places) or
-- 'unbuilt' (no row yet and the first full build is still running: the caller
-- must not treat it as empty).
CREATE OR REPLACE FUNCTION public.issue_4943_serving_place_cell(
  p_signal_id text,
  p_cell_id text
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'contract', 2,
    'signal', p_signal_id,
    'cell', p_cell_id,
    'state', CASE
      WHEN s.signal_id IS NOT NULL THEN 'built'
      WHEN EXISTS (SELECT 1 FROM public.serving_state st WHERE st.key = 'places_backfill_complete_at') THEN 'empty'
      ELSE 'unbuilt' END,
    'version', s.version,
    'builtAt', s.built_at,
    'rows', COALESCE(s.payload, '[]'::jsonb)
  )
  FROM (SELECT 1) AS one
  LEFT JOIN public.serving_place_cells s
    ON s.signal_id = p_signal_id AND s.cell_id = p_cell_id
  WHERE p_signal_id ~ '^[a-z][a-z0-9_]{0,63}$'
    AND public.issue_4943_cell_id_in_bounds(p_cell_id);
$function$;

-- ── 6. Grants ────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.issue_4943_enqueue_place_cells(text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_place_pool_dirty() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_place_scores_dirty() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_price_range_dirty() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_build_place_cell(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_enqueue_all_place_cells() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_build_serving(integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_build_place_cell(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_4943_enqueue_all_place_cells() TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_4943_build_serving(integer, interval) TO service_role;

REVOKE ALL ON FUNCTION public.issue_4943_cell_id_in_bounds(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_order_key(numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_order_key(numeric) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4943_serving_place_cell(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_4943_serving_place_cell(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.issue_4943_cell_size(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_cell_id(integer, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_place_cell_score_floor() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_cell_size(integer),
  public.issue_4943_cell_id(integer, double precision, double precision),
  public.issue_4943_place_cell_score_floor() TO service_role;

-- ── 7. Backfill request + schedule ───────────────────────────────────────────

SELECT public.issue_4943_enqueue_all_place_cells();

-- Error-trapped entry point for the cron host job: a failure here is recorded
-- in serving_state and never aborts the job it rides with. No statement
-- timeout is set on the host job; the builder's own 25 s budget bounds it.
CREATE OR REPLACE FUNCTION public.issue_4943_build_serving_tick()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM public.issue_4943_build_serving(300, interval '25 seconds');
EXCEPTION WHEN OTHERS THEN
  INSERT INTO public.serving_state (key, value, updated_at)
  VALUES ('places_last_error', pg_catalog.jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM, 'at', pg_catalog.now()), pg_catalog.now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4943_build_serving_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_build_serving_tick() TO service_role;

DO $cron$
DECLARE
  v_job record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE '#4943: serving builder not scheduled; pg_cron is unavailable';
    RETURN;
  END IF;
  -- No new every-minute slot: ride the existing every-minute city pipeline tick.
  SELECT jobid, command INTO v_job FROM cron.job WHERE jobname = 'city_pipeline_tick';
  IF v_job.jobid IS NULL THEN
    RAISE WARNING '#4943: city_pipeline_tick is missing; the serving builder is not scheduled';
  ELSIF position('issue_4943_build_serving_tick' IN v_job.command) = 0 THEN
    PERFORM cron.alter_job(
      job_id := v_job.jobid,
      command := pg_catalog.rtrim(pg_catalog.btrim(v_job.command), ';')
        || '; SELECT public.issue_4943_build_serving_tick();'
    );
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4943_nightly_full_enqueue') THEN
    PERFORM cron.unschedule('issue_4943_nightly_full_enqueue');
  END IF;
  PERFORM cron.schedule('issue_4943_nightly_full_enqueue', '23 3 * * *',
    $job$SELECT public.issue_4943_enqueue_all_place_cells()$job$);
END
$cron$;

COMMIT;
