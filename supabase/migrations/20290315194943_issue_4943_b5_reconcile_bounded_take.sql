-- #4943 step B, slice B5 follow-up: the minute search reconcile's queue take is bounded.
--
-- public.issue_3197_reconcile_public_search_dirty() (20290311034943, applied) takes the
-- whole public_search_dirty queue with a DELETE that has no WHERE. That is intended (it
-- takes every row committed in the statement's snapshot; rows committed later wait for
-- the next run), but the #4573 SC-4 catalog gate refuses any DELETE without WHERE in a
-- public function (PostgREST sessions run with safeupdate). This migration replaces the
-- function with its production body byte for byte, except that one DELETE now reads
--
--   DELETE FROM public.public_search_dirty WHERE queued_at <= clock_timestamp() RETURNING ...
--
-- Why clock_timestamp() and not v_now (= now(), this transaction's start): a writer whose
-- transaction began AFTER this run's transaction began, and committed before the DELETE's
-- snapshot, is visible to the old DELETE but has queued_at (its own now()) > v_now; a
-- v_now bound would leave it for a minute later. clock_timestamp() is read per row, after
-- the statement took its snapshot. Every visible row was committed before that snapshot,
-- and its queued_at is either the default now() of the inserting transaction (which began
-- before it committed) or, for the run's own requeue, a past age or that run's v_now. So
-- queued_at <= commit time < snapshot time <= clock_timestamp(): the bound takes exactly
-- the rows the old statement took. (statement_timestamp() is the outer SELECT's start
-- inside plpgsql, no later than now() here, so it has the same hole as v_now.) The only
-- way a visible row escapes is a backwards step of the server clock; such a row is not
-- lost, it is taken by the first run after the clock passes it.
--
-- Owner postgres, SECURITY DEFINER, search_path public, pg_temp, EXECUTE for service_role
-- only, and the comment are kept: CREATE OR REPLACE keeps owner, ACL and comment, and the
-- block at the end asserts all of them.
--
-- Rollback: re-run the CREATE FUNCTION body from 20290311034943 as CREATE OR REPLACE
-- (the #4573 SC-4 gate will then be red again).

BEGIN;

CREATE OR REPLACE FUNCTION public.issue_3197_reconcile_public_search_dirty()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  c_source CONSTANT text := 'issue_3197_auto_policy';
  c_refresh_below CONSTANT interval := interval '24 hours';
  v_now timestamptz := now();
  v_live boolean;
  v_watermark timestamptz;
  v_oldest timestamptz;
  v_brands uuid[];
  v_accounts uuid[];
  v_events uuid[];
  v_venues uuid[];
  v_due uuid[];
  v_crossed uuid[];
  v_queued int := 0;
  v_entities uuid[];
  v_paths text[];
  v_scoped jsonb;
  v_full jsonb;
  v_before jsonb;
  v_after jsonb;
  v_changes jsonb;
  v_dec jsonb;
  v_path text;
  v_f text;
  v_s text;
  v_agree int := 0;
  v_missed int := 0;
  v_extra int := 0;
  v_mismatch int := 0;
  v_samples jsonb := '[]'::jsonb;
  v_requeued int := 0;
  v_ages jsonb := '{}'::jsonb;
  v_streaks jsonb := '{}'::jsonb;
  v_failed jsonb := '[]'::jsonb;
  v_errored jsonb := '[]'::jsonb;
  v_raced_ids jsonb := '[]'::jsonb;
  v_raced_paths jsonb := '[]'::jsonb;
  v_entity text;
  v_raced int := 0;
  v_moving int := 0;
BEGIN
  -- One reconcile at a time, shared with the full reconcile and the sweep.
  IF NOT pg_try_advisory_xact_lock(hashtext('issue_3197_public_search_reconcile')) THEN
    RETURN jsonb_build_object('skipped', 'locked');
  END IF;

  v_live := COALESCE((SELECT a.value = 'true'::jsonb FROM public.admin_config a
                       WHERE a.key = 'issue_4943_public_search_dirty_live'), false);
  SELECT s.watermark INTO v_watermark FROM public.public_search_dirty_state s WHERE s.id FOR UPDATE;
  v_watermark := COALESCE(v_watermark, v_now);
  -- Queue rows written by this run's own writes are marked by_run.
  PERFORM set_config('issue_4943.in_search_reconcile', 'on', true);

  -- 1. Take every committed queue row (no writer ever holds a lock on one).
  --    Rows committed after this statement's snapshot stay for the next run.
  WITH taken AS (
    DELETE FROM public.public_search_dirty WHERE queued_at <= clock_timestamp() RETURNING kind, entity_id, queued_at, raced_streak
  )
  SELECT count(*)::int,
         min(t.queued_at),
         COALESCE(array_agg(DISTINCT t.entity_id) FILTER (WHERE t.kind = 'brand'), ARRAY[]::uuid[]),
         COALESCE(array_agg(DISTINCT t.entity_id) FILTER (WHERE t.kind = 'account'), ARRAY[]::uuid[]),
         COALESCE(array_agg(DISTINCT t.entity_id) FILTER (WHERE t.kind = 'event'), ARRAY[]::uuid[]),
         COALESCE(array_agg(DISTINCT t.entity_id) FILTER (WHERE t.kind = 'venue'), ARRAY[]::uuid[]),
         COALESCE((SELECT jsonb_object_agg(a.e, a.q)
                     FROM (SELECT t2.entity_id::text AS e, min(t2.queued_at) AS q FROM taken t2 GROUP BY 1) a),
                  '{}'::jsonb),
         COALESCE((SELECT jsonb_object_agg(a.e, a.n)
                     FROM (SELECT t3.entity_id::text AS e, max(t3.raced_streak) AS n FROM taken t3 GROUP BY 1) a),
                  '{}'::jsonb)
    INTO v_queued, v_oldest, v_brands, v_accounts, v_events, v_venues, v_ages, v_streaks
    FROM taken t;

  -- 2. Time-based work (Class C keeps a clock): master dates that ended and
  --    sale windows that opened or closed since the last run, and own
  --    documents inside the 24 h review refresh window.
  SELECT COALESCE(array_agg(DISTINCT x.event_id), ARRAY[]::uuid[]) INTO v_crossed
    FROM (
      SELECT d.event_id FROM public.event_dates d
       WHERE d.is_master AND d.end_at > v_watermark AND d.end_at <= v_now
      UNION ALL
      SELECT tt.event_id FROM public.ticket_types tt
       WHERE (tt.sale_start_at > v_watermark AND tt.sale_start_at <= v_now)
          OR (tt.sale_end_at > v_watermark AND tt.sale_end_at <= v_now)
    ) x;
  SELECT COALESCE(array_agg(d.entity_id), ARRAY[]::uuid[]) INTO v_due
    FROM public.public_search_documents d
   WHERE d.change_source = c_source
     AND (d.review_due_at IS NULL OR d.review_due_at <= v_now + c_refresh_below);

  -- 3. Fan out: accounts -> brands; brands -> their offerings and venues;
  --    offerings -> their brand (inventory and source token).
  IF cardinality(v_accounts) > 0 THEN
    v_brands := v_brands || ARRAY(SELECT b.id FROM public.brands b WHERE b.account_id = ANY (v_accounts));
  END IF;
  v_events := v_events || v_crossed;
  SELECT COALESCE(array_agg(DISTINCT x.id) FILTER (WHERE x.id IS NOT NULL), ARRAY[]::uuid[]) INTO v_entities
    FROM (
      SELECT unnest(v_brands || v_events || v_venues || v_due) AS id
      UNION ALL SELECT e.id FROM public.events e WHERE cardinality(v_brands) > 0 AND e.brand_id = ANY (v_brands)
      UNION ALL SELECT v.id FROM public.venue_listings v WHERE cardinality(v_brands) > 0 AND v.brand_id = ANY (v_brands)
      UNION ALL SELECT e.brand_id FROM public.events e WHERE cardinality(v_events) > 0 AND e.id = ANY (v_events)
    ) x;

  IF cardinality(v_entities) > 0 THEN
    SELECT COALESCE(array_agg(DISTINCT p.path) FILTER (WHERE p.path IS NOT NULL), ARRAY[]::text[]) INTO v_paths
      FROM (
        SELECT CASE e.event_type WHEN 'event' THEN '/e/' WHEN 'rsvp' THEN '/e/'
                 WHEN 'trip' THEN '/t/' WHEN 'experience' THEN '/exp/' END || b.slug || '/' || e.slug AS path
          FROM public.events e JOIN public.brands b ON b.id = e.brand_id
         WHERE e.id = ANY (v_entities)
        UNION ALL
        SELECT '/b/' || b.slug FROM public.brands b WHERE b.id = ANY (v_entities)
        UNION ALL
        SELECT '/b/' || b.slug || '/v/' || v.slug
          FROM public.venue_listings v JOIN public.brands b ON b.id = v.brand_id
         WHERE v.id = ANY (v_entities)
      ) p;
  ELSE
    v_paths := ARRAY[]::text[];
  END IF;

  IF v_live THEN
    -- LIVE: write the scoped set only. Nothing queued and nothing due: no scan.
    IF cardinality(v_entities) > 0 THEN
      v_scoped := public.issue_3197_reconcile_public_search_scoped(v_entities, v_paths, true);
      SELECT COALESCE(jsonb_agg(DISTINCT x->>'entityId') FILTER (WHERE x->>'entityId' IS NOT NULL), '[]'::jsonb)
        INTO v_errored FROM jsonb_array_elements(COALESCE(v_scoped->'errors', '[]'::jsonb)) x;
      SELECT COALESCE(jsonb_agg(DISTINCT x->>'entityId') FILTER (WHERE x->>'entityId' IS NOT NULL), '[]'::jsonb)
        INTO v_failed FROM jsonb_array_elements(COALESCE(v_scoped->'raced', '[]'::jsonb)) x;
    ELSE
      v_scoped := public.issue_3197_reconcile_public_search_scoped(ARRAY[]::uuid[], ARRAY[]::text[], true);
    END IF;
  ELSE
    -- SHADOW: decide the scoped set without writing, then the unchanged full
    -- reconcile writes as before, then compare page by page.
    v_scoped := public.issue_3197_reconcile_public_search_scoped(v_entities, v_paths, false);
    v_before := public.issue_4943_public_search_snapshot();
    v_full := public.issue_3197_reconcile_public_search();
    v_after := public.issue_4943_public_search_snapshot();
    -- What the full reconcile could not finish: errors, and raced back-offs.
    SELECT COALESCE(jsonb_agg(DISTINCT x->>'entityId') FILTER (WHERE x->>'entityId' IS NOT NULL), '[]'::jsonb)
      INTO v_errored FROM jsonb_array_elements(COALESCE(v_full->'errors', '[]'::jsonb)) x;
    SELECT COALESCE(jsonb_agg(DISTINCT x->>'entityId') FILTER (WHERE x->>'entityId' IS NOT NULL), '[]'::jsonb)
      INTO v_failed FROM jsonb_array_elements(COALESCE(v_full->'raced', '[]'::jsonb)) x;
    SELECT COALESCE(jsonb_agg(DISTINCT x->>'entityId') FILTER (WHERE x->>'entityId' IS NOT NULL), '[]'::jsonb),
           COALESCE(jsonb_agg(DISTINCT x->>'path') FILTER (WHERE x->>'path' IS NOT NULL), '[]'::jsonb)
      INTO v_raced_ids, v_raced_paths
      FROM jsonb_array_elements(COALESCE(v_full->'raced', '[]'::jsonb)) x;
    v_changes := public.issue_4943_public_search_changes(v_before, v_after);
    v_dec := COALESCE(v_scoped->'decisions', '{}'::jsonb);

    FOR v_path IN
      SELECT k FROM jsonb_object_keys(v_changes) k
      UNION SELECT k FROM jsonb_object_keys(v_dec) k
    LOOP
      v_f := v_changes->>v_path;
      v_s := v_dec->>v_path;
      v_entity := COALESCE(v_after->v_path->>'e', v_before->v_path->>'e',
                           v_scoped->'decisionEntities'->>v_path);
      IF v_f IS NOT DISTINCT FROM v_s THEN
        v_agree := v_agree + 1;
      ELSIF v_raced_paths ? v_path OR (v_entity IS NOT NULL AND v_raced_ids ? v_entity) THEN
        -- The full reconcile backed off (readiness changed under it); retried.
        v_raced := v_raced + 1;
      ELSIF v_entity IS NOT NULL AND EXISTS (
              SELECT 1 FROM public.public_search_dirty q
               WHERE q.entity_id = v_entity::uuid AND NOT q.by_run) THEN
        -- A write that committed during this run moved the page; it is
        -- already queued for the next run.
        v_moving := v_moving + 1;
      ELSE
        IF v_s IS NULL THEN v_missed := v_missed + 1;
        ELSIF v_f IS NULL THEN v_extra := v_extra + 1;
        ELSE v_mismatch := v_mismatch + 1;
        END IF;
        IF jsonb_array_length(v_samples) < 20 THEN
          v_samples := v_samples || jsonb_build_object('at', v_now, 'path', v_path, 'full', v_f, 'scoped', v_s);
        END IF;
      END IF;
    END LOOP;
    -- Pages the scoped run looked at and left alone, that the full run also left alone.
    SELECT v_agree + count(DISTINCT s.path)::int INTO v_agree
      FROM jsonb_array_elements_text(COALESCE(v_scoped->'seen', '[]'::jsonb)) s(path)
     WHERE NOT v_changes ? s.path AND NOT v_dec ? s.path;

    INSERT INTO public.public_search_dirty_shadow AS sh
      (bucket, runs, scoped, agree, missed, extra, mismatch, raced, moving, samples)
    VALUES (date_trunc('hour', v_now), 1, cardinality(v_entities), v_agree, v_missed, v_extra, v_mismatch,
            v_raced, v_moving, v_samples)
    ON CONFLICT (bucket) DO UPDATE SET
      runs = sh.runs + 1,
      raced = sh.raced + EXCLUDED.raced,
      moving = sh.moving + EXCLUDED.moving,
      scoped = sh.scoped + EXCLUDED.scoped,
      agree = sh.agree + EXCLUDED.agree,
      missed = sh.missed + EXCLUDED.missed,
      extra = sh.extra + EXCLUDED.extra,
      mismatch = sh.mismatch + EXCLUDED.mismatch,
      samples = CASE WHEN jsonb_array_length(sh.samples) >= 20 THEN sh.samples
                     ELSE sh.samples || EXCLUDED.samples END;
  END IF;

  -- Both modes, back on the queue: an entity whose reconcile ERRORED keeps the
  -- age it was first queued with (now, if it was not queued), so a page that
  -- keeps failing ages past the limit and job 85 names it. An entity that only
  -- RACED is fresh work with its raced streak + 1: it pages only after 15
  -- consecutive raced runs, and drops off the queue the first run it converges.
  INSERT INTO public.public_search_dirty (kind, entity_id, queued_at, raced_streak)
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.events e WHERE e.id = f.id) THEN 'event'
              WHEN EXISTS (SELECT 1 FROM public.brands b WHERE b.id = f.id) THEN 'brand'
              WHEN EXISTS (SELECT 1 FROM public.venue_listings v WHERE v.id = f.id) THEN 'venue'
              ELSE 'event' END,
         f.id,
         CASE WHEN f.errored THEN COALESCE((v_ages->>f.id::text)::timestamptz, v_now) ELSE v_now END,
         CASE WHEN f.errored THEN 0 ELSE COALESCE((v_streaks->>f.id::text)::int, 0) + 1 END
    FROM (SELECT x.id, bool_or(x.errored) AS errored
            FROM (SELECT e::uuid AS id, true AS errored FROM jsonb_array_elements_text(v_errored) e
                  UNION ALL
                  SELECT r::uuid, false FROM jsonb_array_elements_text(v_failed) r) x
           GROUP BY x.id) f;
  GET DIAGNOSTICS v_requeued = ROW_COUNT;
  PERFORM set_config('issue_4943.in_search_reconcile', 'off', true);

  DELETE FROM public.public_search_dirty_shadow WHERE bucket < v_now - interval '14 days';
  UPDATE public.public_search_dirty_state
     SET watermark = v_now,
         last_dirty_run_at = v_now,
         last_full_sweep_at = CASE WHEN v_full IS NOT NULL AND NOT v_full ? 'skipped' THEN v_now
                                   ELSE last_full_sweep_at END
   WHERE id;

  RETURN jsonb_build_object(
    'mode', CASE WHEN v_live THEN 'live' ELSE 'shadow' END,
    'queued', v_queued,
    'crossed', cardinality(v_crossed),
    'due', cardinality(v_due),
    'entities', cardinality(v_entities),
    'requeued', v_requeued,
    'scoped', v_scoped - 'decisions' - 'decisionEntities' - 'seen',
    'full', v_full,
    'compare', CASE WHEN v_live THEN NULL ELSE jsonb_build_object(
      'agree', v_agree, 'missed', v_missed, 'extra', v_extra, 'mismatch', v_mismatch,
      'raced', v_raced, 'moving', v_moving, 'samples', v_samples) END);
END;
$function$;

DO $assert$
DECLARE
  r record;
BEGIN
  SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, p.provolatile,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_x,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_x,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc_x,
         p.prosrc
    INTO r
    FROM pg_proc p
   WHERE p.oid = 'public.issue_3197_reconcile_public_search_dirty()'::regprocedure;
  IF r.owner <> 'postgres' OR NOT r.prosecdef OR r.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR r.provolatile <> 'v' OR r.anon_x OR r.auth_x OR NOT r.svc_x THEN
    RAISE EXCEPTION 'issue #4943 B5 bounded take: owner, security, search_path or grants drifted (%)', r;
  END IF;
  IF strpos(r.prosrc, 'DELETE FROM public.public_search_dirty WHERE queued_at <= clock_timestamp() RETURNING') = 0 THEN
    RAISE EXCEPTION 'issue #4943 B5 bounded take: the queue take is not bounded';
  END IF;
END
$assert$;

COMMIT;
