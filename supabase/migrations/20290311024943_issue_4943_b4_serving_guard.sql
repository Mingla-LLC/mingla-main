-- #4943 step B slice B4: the serving tick builds only when something is due,
-- and a city's dependency index is written only where it changed. Server only.
--
-- WHAT CHANGES
-- 1. public.issue_4943_serving_tick_due() (new, read-only): returns NULL when
--    the serving tick has nothing to do, else the first reason it found. It
--    mirrors, check for check, every way issue_4943_build_serving and
--    issue_4943_build_discover can find work:
--      place_queue        a row in serving_dirty_keys (place-cell queue)
--      places_backfill    the first full place build is not marked complete
--      discover_queue     a row in serving_discover_queue
--      discover_changes   a row in serving_discover_changes (cold-table log,
--                         which also carries every new or moved event)
--      city_sync          seeding_cities and serving_discover_anchors differ
--                         (a city added, moved, renamed or dropped)
--      unbuilt            an anchor with no snapshot
--      boundary           a snapshot whose valid_until is within a minute or
--                         that is over 9 minutes old (the stored boundaries;
--                         time-driven, Class C: the every-minute clock stays)
--      watermark          a high-write row changed since discover_scan_from
--                         that a city depends on, built after it (the same
--                         indexed watermark read the builder makes)
--      watermark_unset    no discover_scan_from stored yet
--    The watermark and city_sync checks go beyond the two-queue-plus-boundary
--    predicate the slice names: without them a purchase, a ticket-type or
--    date edit, or a newly seeded city would wait for the next 10-minute
--    boundary instead of the next minute.
-- 2. public.issue_4943_build_serving_tick(): after the skip-if-running lock it
--    evaluates the guard. admin_config 'issue_4943_serving_guard_enforce'
--    (jsonb true/false; absent or anything but true = false) decides what the
--    verdict does:
--      false (default, SHADOW): the tick builds every time, exactly as before,
--        and adds the verdict and its outcome to a per-UTC-day counter row in
--        serving_state, key 'serving_guard:YYYY-MM-DD' (rows older than 14
--        days are deleted by the tick): ticks, due, idle, reasons by name,
--        idle_but_built (the guard said idle but the builders did work),
--        idle_but_changed (the guard said idle but a served answer changed:
--        a place cell, a city snapshot version, or the city set) and the last
--        such miss. Switch on only when idle_but_changed stays 0.
--      true (ENFORCED): an idle verdict returns at once and writes nothing; a
--        due verdict builds and is counted as in shadow mode.
--    A guard error counts as due (reason guard_error): the tick never skips a
--    build it cannot prove unnecessary.
-- 3. public.issue_4943_discover_refresh_deps(): the same dependency set, but
--    written as a diff (delete the rows no longer depended on, insert the
--    missing ones) instead of delete-all-then-insert. The resulting
--    serving_discover_deps content is identical for every anchor (pg17 proof);
--    an unchanged city now writes no rows. Live at once, no switch.
-- 4. admin_config row 'issue_4943_serving_guard_enforce' = false is seeded
--    (ON CONFLICT DO NOTHING). Turning enforcement on later is one UPDATE.
--
-- NOT CHANGED: the cron job city_pipeline_tick (found by name below; schedule
-- every minute, command unchanged, so ops_cron_registry and
-- docs/contracts/cron-registry.json are unchanged), the builders' budgets and
-- error trapping, every signature, SECURITY DEFINER, search_path '' and grant.
--
-- ROLLBACK (previous bodies, restore verbatim):
--   issue_4943_build_serving_tick()  20290305134943_issue_4943_minutely_cron_guard_and_kickers.sql
--   issue_4943_discover_refresh_deps(text, text, double precision, double precision, jsonb)
--                                    20290217004943_issue_4943_discover_city_snapshots.sql (section 7)
--   then DROP FUNCTION public.issue_4943_serving_tick_due(); and optionally
--   DELETE FROM public.admin_config WHERE key = 'issue_4943_serving_guard_enforce';
--   DELETE FROM public.serving_state WHERE key LIKE 'serving_guard:%';
-- Instant off without a rollback: the switch defaults to false (shadow), which
-- builds every tick exactly as before.

DO $precheck$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'city_pipeline_tick'
                 AND command LIKE '%public.issue_4943_build_serving_tick()%') THEN
    RAISE EXCEPTION '#4943 B4: cron job city_pipeline_tick (found by name) does not call issue_4943_build_serving_tick()';
  END IF;
END
$precheck$;

-- ── 1. The guard ──────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_serving_tick_due()
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_since timestamptz;
BEGIN
  -- Places (issue_4943_build_serving).
  IF EXISTS (SELECT 1 FROM public.serving_dirty_keys) THEN RETURN 'place_queue'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.serving_state WHERE key = 'places_backfill_complete_at')
     AND EXISTS (SELECT 1 FROM public.serving_state WHERE key = 'places_full_enqueue') THEN
    RETURN 'places_backfill';
  END IF;

  -- Discover (issue_4943_build_discover).
  IF EXISTS (SELECT 1 FROM public.serving_discover_queue) THEN RETURN 'discover_queue'; END IF;
  IF EXISTS (SELECT 1 FROM public.serving_discover_changes) THEN RETURN 'discover_changes'; END IF;

  -- The same city set issue_4943_discover_sync_cities() derives.
  IF EXISTS (
    WITH cities AS (
      SELECT DISTINCT ON (k.key) k.key, c.center_lat::float8 AS lat, c.center_lng::float8 AS lng
      FROM public.seeding_cities c
      CROSS JOIN LATERAL (SELECT public.issue_4943_discover_city_key(c.name, pg_catalog.upper(c.country_code)) AS key) k
      WHERE c.status IN ('seeded', 'launched') AND k.key IS NOT NULL AND c.center_lat IS NOT NULL AND c.center_lng IS NOT NULL
      ORDER BY k.key, c.created_at, c.id
    )
    SELECT 1 FROM cities c
    WHERE NOT EXISTS (SELECT 1 FROM public.serving_discover_anchors a
                      WHERE a.anchor_key = c.key AND NOT ((a.lat, a.lng) IS DISTINCT FROM (c.lat, c.lng)))
    UNION ALL
    SELECT 1 FROM public.serving_discover_anchors a
    WHERE NOT EXISTS (SELECT 1 FROM cities c WHERE c.key = a.anchor_key)
  ) THEN
    RETURN 'city_sync';
  END IF;

  IF EXISTS (SELECT 1 FROM public.serving_discover_anchors a
             WHERE NOT EXISTS (SELECT 1 FROM public.serving_discover_snapshots s WHERE s.anchor_key = a.anchor_key)) THEN
    RETURN 'unbuilt';
  END IF;
  IF EXISTS (SELECT 1 FROM public.serving_discover_snapshots s
             WHERE s.valid_until <= pg_catalog.now() + interval '1 minute'
                OR s.built_at < pg_catalog.now() - interval '9 minutes') THEN
    RETURN 'boundary';
  END IF;

  SELECT (value->>'at')::timestamptz INTO v_since FROM public.serving_state WHERE key = 'discover_scan_from';
  IF v_since IS NULL THEN RETURN 'watermark_unset'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.issue_4943_discover_changed_keys(v_since, pg_catalog.clock_timestamp()) c
    JOIN public.serving_discover_deps d ON d.kind = c.kind AND d.id = c.id
    JOIN public.serving_discover_snapshots s ON s.anchor_key = d.anchor_key
    WHERE c.id IS NOT NULL AND c.at >= s.built_at - interval '30 seconds'
  ) THEN
    RETURN 'watermark';
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_serving_tick_due() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_serving_tick_due() TO service_role;

-- ── 2. The tick ───────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_build_serving_tick()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_reason text;
  v_enforce boolean;
  v_places jsonb;
  v_discover jsonb;
  v_before text;
  v_after text;
  v_built boolean := false;
  v_changed boolean := false;
  v_key text := 'serving_guard:' || pg_catalog.to_char(pg_catalog.now() AT TIME ZONE 'UTC', 'YYYY-MM-DD');
BEGIN
  -- #4943: a tick that is still running keeps the lock; this one skips.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('issue_4943:build_serving_tick', 0)) THEN
    RETURN;
  END IF;

  -- #4943 B4: is anything due? Any error counts as due.
  BEGIN
    v_reason := public.issue_4943_serving_tick_due();
  EXCEPTION WHEN OTHERS THEN
    v_reason := 'guard_error';
  END;
  SELECT c.value = 'true'::jsonb INTO v_enforce FROM public.admin_config c WHERE c.key = 'issue_4943_serving_guard_enforce';
  IF v_reason IS NULL AND v_enforce IS TRUE THEN
    RETURN;
  END IF;

  -- What a reader can see: city set, city snapshot versions.
  SELECT pg_catalog.md5(COALESCE(pg_catalog.string_agg(a.anchor_key || ':' || COALESCE(s.version::text, '-'), ',' ORDER BY a.anchor_key), ''))
  INTO v_before
  FROM public.serving_discover_anchors a LEFT JOIN public.serving_discover_snapshots s ON s.anchor_key = a.anchor_key;

  BEGIN
    v_places := public.issue_4943_build_serving(300, interval '25 seconds');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('places_last_error', pg_catalog.jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM, 'at', pg_catalog.now()), pg_catalog.now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END;
  BEGIN
    v_discover := public.issue_4943_build_discover(interval '15 seconds', 40);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('discover_last_error', pg_catalog.jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM, 'at', pg_catalog.now()), pg_catalog.now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END;

  SELECT pg_catalog.md5(COALESCE(pg_catalog.string_agg(a.anchor_key || ':' || COALESCE(s.version::text, '-'), ',' ORDER BY a.anchor_key), ''))
  INTO v_after
  FROM public.serving_discover_anchors a LEFT JOIN public.serving_discover_snapshots s ON s.anchor_key = a.anchor_key;

  v_built := COALESCE((v_places->>'keys')::integer, 0) > 0 OR COALESCE((v_discover->>'built')::integer, 0) > 0;
  v_changed := COALESCE((v_places->>'changed')::integer, 0) > 0 OR v_before IS DISTINCT FROM v_after;

  -- Shadow counters: one row per UTC day, 14 days kept.
  INSERT INTO public.serving_state AS st (key, value, updated_at)
  VALUES (v_key, pg_catalog.jsonb_build_object(
      'ticks', 1,
      'due', CASE WHEN v_reason IS NULL THEN 0 ELSE 1 END,
      'idle', CASE WHEN v_reason IS NULL THEN 1 ELSE 0 END,
      'idle_but_built', CASE WHEN v_reason IS NULL AND v_built THEN 1 ELSE 0 END,
      'idle_but_changed', CASE WHEN v_reason IS NULL AND v_changed THEN 1 ELSE 0 END,
      'due_and_built', CASE WHEN v_reason IS NOT NULL AND v_built THEN 1 ELSE 0 END,
      'reasons', CASE WHEN v_reason IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object(v_reason, 1) END,
      'enforced', COALESCE(v_enforce, false),
      'last_idle_but_changed', CASE WHEN v_reason IS NULL AND v_changed THEN pg_catalog.jsonb_build_object(
          'at', pg_catalog.now(), 'places', v_places, 'discover', v_discover) END),
    pg_catalog.now())
  ON CONFLICT (key) DO UPDATE SET
    value = st.value || pg_catalog.jsonb_build_object(
      'ticks', COALESCE((st.value->>'ticks')::bigint, 0) + 1,
      'due', COALESCE((st.value->>'due')::bigint, 0) + (EXCLUDED.value->>'due')::bigint,
      'idle', COALESCE((st.value->>'idle')::bigint, 0) + (EXCLUDED.value->>'idle')::bigint,
      'idle_but_built', COALESCE((st.value->>'idle_but_built')::bigint, 0) + (EXCLUDED.value->>'idle_but_built')::bigint,
      'idle_but_changed', COALESCE((st.value->>'idle_but_changed')::bigint, 0) + (EXCLUDED.value->>'idle_but_changed')::bigint,
      'due_and_built', COALESCE((st.value->>'due_and_built')::bigint, 0) + (EXCLUDED.value->>'due_and_built')::bigint,
      'reasons', CASE WHEN v_reason IS NULL THEN COALESCE(st.value->'reasons', '{}'::jsonb)
        ELSE COALESCE(st.value->'reasons', '{}'::jsonb) || pg_catalog.jsonb_build_object(v_reason,
          COALESCE((st.value->'reasons'->>v_reason)::bigint, 0) + 1) END,
      'enforced', EXCLUDED.value->'enforced',
      'last_idle_but_changed', COALESCE(NULLIF(EXCLUDED.value->'last_idle_but_changed', 'null'::jsonb), st.value->'last_idle_but_changed')),
    updated_at = EXCLUDED.updated_at;
  DELETE FROM public.serving_state
  WHERE key LIKE 'serving\_guard:%' AND updated_at < pg_catalog.now() - interval '14 days';
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_build_serving_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_build_serving_tick() TO service_role;

-- ── 3. Dependencies as a diff ─────────────────────────────────────────────────

-- Everything a city snapshot can depend on among the high-write tables:
-- every event that could be listed there (any kind, before the buyable and
-- bookable rules), their brands, the venues and stay offerings in cover, and
-- their membership plans. Same set as 20290217004943; only the changed rows
-- are written.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_refresh_deps(
  p_anchor_key text, p_name text, p_lat double precision, p_lng double precision, p_payload jsonb
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  WITH ev AS (
    SELECT e.id, e.brand_id FROM public.events e
    WHERE e.deleted_at IS NULL AND e.status IN ('scheduled', 'live')
      AND (e.event_type IN ('trip', 'experience') OR e.is_online IS TRUE OR e.city = p_name
        OR (e.location_geo IS NOT NULL AND 6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[1] - p_lat) / 2.0), 2) +
           pg_catalog.cos(pg_catalog.radians(p_lat)) * pg_catalog.cos(pg_catalog.radians((e.location_geo)[1])) *
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[0] - p_lng) / 2.0), 2)))
           <= public.issue_4943_discover_cover_km(50) + 3)
        OR e.venue_id IN (SELECT (v->>'venueId')::uuid FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(p_payload->'venues') = 'array' THEN p_payload->'venues' ELSE '[]'::jsonb END) v))
  ), venues AS (
    SELECT v.id, v.brand_id FROM public.venue_public_view v
    WHERE v.city = p_name OR (v.lat IS NOT NULL AND v.lng IS NOT NULL AND
      6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lat - p_lat) / 2.0), 2) +
        pg_catalog.cos(pg_catalog.radians(p_lat)) * pg_catalog.cos(pg_catalog.radians(v.lat)) *
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lng - p_lng) / 2.0), 2)))
        <= public.issue_4943_discover_cover_km(100) + 3)
  ), offerings AS (
    SELECT o.id FROM public.stay_offerings o JOIN venues v ON v.id = o.venue_id
  ), want AS (
    SELECT DISTINCT x.kind, x.id FROM (
      SELECT 'e'::"char" AS kind, id FROM ev
      UNION ALL SELECT 'b', brand_id FROM ev WHERE brand_id IS NOT NULL
      UNION ALL SELECT 'b', brand_id FROM venues WHERE brand_id IS NOT NULL
      UNION ALL SELECT 'o', id FROM offerings
      UNION ALL SELECT 'p', p.id FROM public.venue_membership_plans p JOIN offerings o ON o.id = p.offering_id
    ) x
  ), gone AS (
    DELETE FROM public.serving_discover_deps d
    WHERE d.anchor_key = p_anchor_key
      AND NOT EXISTS (SELECT 1 FROM want w WHERE w.kind = d.kind AND w.id = d.id)
  )
  INSERT INTO public.serving_discover_deps (kind, id, anchor_key)
  SELECT w.kind, w.id, p_anchor_key FROM want w
  WHERE NOT EXISTS (SELECT 1 FROM public.serving_discover_deps d
                    WHERE d.anchor_key = p_anchor_key AND d.kind = w.kind AND d.id = w.id)
  ON CONFLICT (kind, id, anchor_key) DO NOTHING;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_discover_refresh_deps(text, text, double precision, double precision, jsonb)
  FROM PUBLIC, anon, authenticated;

-- ── 4. The switch (off = shadow) ──────────────────────────────────────────────

INSERT INTO public.admin_config (key, value, updated_at)
VALUES ('issue_4943_serving_guard_enforce', 'false'::jsonb, now())
ON CONFLICT (key) DO NOTHING;
