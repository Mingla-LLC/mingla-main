-- #4943 step B, slice B5: public search reconciles what changed, with a nightly
-- full sweep as the backstop. Shadow first.
--
-- WHY
-- * issue_3197_public_search_reconcile (job 84) runs the FULL #3197 reconcile
--   every minute: every search document (Pass 1) and every brand, offering and
--   verified venue (Pass 2), about 0.7 s a run, whether or not anything changed.
-- * issue_3197_public_search_converged (job 85) re-scans everything again every
--   10 minutes (the divergence read), with a 75 second sleep when it sees one.
--
-- WHAT
-- 1. public.public_search_dirty: an append-only queue of (kind, entity_id).
--    AFTER row triggers on every table the search readers read append to it:
--      brands, creator_accounts, events, event_dates, ticket_types,
--      experience_stops, venue_listings, place_pool, public_search_documents.
--    The list comes from the bodies of public_search_source_facts,
--    public_search_source_is_search_ready, issue_4420_experience_venue_line and
--    the #3197 Pass 2 candidate query, read on production 2026-12-21; the B5
--    pg17 suite pins it. The queue has no unique key, so a hot write never
--    waits on another transaction's queue row; a pending (kind, id) is not
--    queued twice (a plain read, never a lock). Each trigger's WHEN clause names
--    the columns the readers read. updated_at is one of them on purpose: it is
--    part of the page's source token (sourceUpdatedAt), and the public resolver
--    serves `stale` (noindex) the moment the token moves, so a write that only
--    moves updated_at still needs a refresh. A column list (UPDATE OF) is used
--    only where it is exact (creator_accounts.deleted_at): on the other tables
--    updated_at is stamped by a BEFORE trigger, which UPDATE OF does not see.
--    Draft and hidden rows that cannot reach a page do not queue on an
--    updated_at-only change (events, ticket types, event dates, venues).
-- 2. public.issue_3197_reconcile_public_search_scoped(entities, paths, write):
--    the #3197 Pass 1 / Pass 2 decisions, unchanged, for the given entities and
--    paths only. With write = false it decides and reports without writing (dry
--    run). The full reconcile function is NOT changed.
-- 3. public.issue_3197_reconcile_public_search_dirty() (job 84, every minute):
--    takes the queue, adds the time-based work (Class C keeps a clock): master
--    dates that ended, ticket sale windows that opened or closed since the last
--    run, and own documents whose 48 h review falls inside the 24 h refresh
--    window. Brands and accounts fan out to their offerings and venues;
--    offerings add their brand. With nothing queued and nothing due it scans
--    nothing.
--    SHADOW (switch off, the default): it decides the scoped set as a dry run,
--    then runs the unchanged full reconcile, which writes exactly as before, and
--    compares decision by decision (by canonical path: promote, refresh, rebind,
--    remove). Agreement and each kind of disagreement are counted per hour in
--    public.public_search_dirty_shadow (14-day retention, at most 20 samples per
--    hour). issue_4943_public_search_shadow_verdict(days) sums them.
--    LIVE (admin_config 'issue_4943_public_search_dirty_live' = JSON true): it
--    writes the scoped set only.
--    In BOTH modes an entity whose reconcile ERRORS (the scoped write when live,
--    the full reconcile in shadow) goes back on the queue carrying the age it
--    was first queued with, so a page that keeps failing ages past the
--    monitor's limit and job 85 names it. An entity that RACED (its source moved
--    under the write, as under sustained sales) goes back as fresh work with a
--    raced streak: a page that converges on any run drops off the queue, and
--    only a streak of 15 consecutive raced runs pages. Queue age therefore
--    measures time since the entity was last processed successfully.
--    The compare keeps two kinds of noise out of the disagreement count:
--    `raced` (the full reconcile backed off with public_search_readiness_incomplete)
--    and `moving` (the page's source changed by a write that committed during
--    the run; that write is already queued for the next run).
--
--    THE QUEUE HANDOFF. A writer's queue row is its own: the trigger appends one
--    row per (transaction, entity) and never reads, locks or merges into another
--    transaction's row. The row becomes visible exactly when the writer's edit
--    commits, so no run can take it before the edit it stands for is readable,
--    and no edit is ever absorbed by a run that read older state. Nothing on the
--    queue is ever locked by a writer, so a run takes every committed row with a
--    plain DELETE ... RETURNING (no SKIP LOCKED, nothing to starve on) and
--    collapses duplicates per entity. Writers never wait on a run (an insert
--    with no unique key takes no row lock anyone else holds), and a run never
--    waits on a writer. Repeated writes in one transaction (50 updates of one
--    tier) keep one row: the trigger remembers its last row in a
--    transaction-local setting and re-checks that row still exists.
-- 4. Nightly full sweep, job issue_3197_public_search_full_sweep at 03:13 UTC:
--    the unchanged full reconcile, waiting for the minute job's lock, counting
--    every page it changes as a correction the minute job missed. 03:33 was the
--    first choice; :33 carries refresh_admin_place_pool_mv (pinned 3,33 by the
--    #4275 stagger) and five of the #4275 every-5/15-minute jobs, and :29 carries
--    mingla_connector_housekeeping (29 3 * * *). Read from production cron.job on
--    2026-12-21, no minute of 03:xx is free of every-5-minute jobs; :13 has no
--    daily, hourly, */10 or */30 job and the fewest starts (the two #1221
--    every-5-minute cleanups plus the every-minute jobs), so the sweep takes :13.
-- 5. Job 85 keeps its name, schedule and command; the monitor it calls now
--    checks: both jobs scheduled, the minute job has run in the last 5 minutes,
--    no queued entity older than 5 minutes (named with its page), and a full
--    sweep succeeded in the last 26 hours. It no longer re-scans everything.
-- 6. ops_cron_registry: job 84 now owned here (class C: it carries the review
--    and sale-window clock), the new sweep job registered.
--
-- MINGLA-INVARIANT: I-4943-B5-SEARCH-DIRTY-COVERS-READERS | issue #4943 | every table read by public_search_source_facts, public_search_source_is_search_ready and the #3197 candidate query carries a public search dirty trigger; the minute job decides only queued or time-due entities, and while the switch is off the unchanged full reconcile still writes every minute.
--
-- SAFE TO APPLY: writes no search document and queues nothing (the triggers are
-- created after the state row). Job 84 keeps its name, schedule and jobid
-- (cron.schedule with an existing name updates that job). Shadow mode is the
-- default, so production writes exactly as before.
--
-- DISK: two small tables (queue drained every minute; shadow counts, one row an
-- hour, 14 days), one singleton row.
--
-- ROLLBACK (as postgres on production):
--   SELECT cron.schedule('issue_3197_public_search_reconcile', '* * * * *',
--     $cron$SELECT public.issue_3197_reconcile_public_search();$cron$);
--   SELECT cron.unschedule('issue_3197_public_search_full_sweep');
--   re-apply the issue_3197_assert_public_search_converged body from
--   20270706003197 (lines 627-688);
--   DROP FUNCTION public.issue_4943_public_search_mark_dirty() CASCADE;  -- drops the 13 triggers
--   DROP FUNCTION public.issue_3197_reconcile_public_search_dirty(),
--     public.issue_3197_reconcile_public_search_full_sweep(),
--     public.issue_3197_reconcile_public_search_scoped(uuid[], text[], boolean),
--     public.issue_4943_public_search_snapshot(),
--     public.issue_4943_public_search_shadow_verdict(integer);
--   DROP TABLE public.public_search_dirty, public.public_search_dirty_shadow,
--     public.public_search_dirty_state;
--   DELETE FROM public.admin_config WHERE key = 'issue_4943_public_search_dirty_live';
--   UPDATE public.ops_cron_registry SET class = 'B',
--     owner_migration = '20270706003197_issue_3197_public_search_auto_promotion.sql'
--     WHERE jobname = 'issue_3197_public_search_reconcile';
--   DELETE FROM public.ops_cron_registry WHERE jobname = 'issue_3197_public_search_full_sweep';

BEGIN;

-- ── 1. Tables ────────────────────────────────────────────────────────────────
CREATE TABLE public.public_search_dirty (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('brand', 'account', 'event', 'venue')),
  entity_id uuid NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  -- true when queued by a write the reconcile run itself made (its own document
  -- deletes); the shadow compare does not read those as concurrent writes.
  by_run boolean NOT NULL DEFAULT false,
  -- consecutive runs in which this entity raced (source moved under the write)
  raced_streak integer NOT NULL DEFAULT 0
);
CREATE INDEX public_search_dirty_entity_idx ON public.public_search_dirty (entity_id, kind);
CREATE INDEX public_search_dirty_queued_at_idx ON public.public_search_dirty (queued_at);
COMMENT ON TABLE public.public_search_dirty IS
  'Issue #4943 B5. Entities whose public search page may have changed, appended by AFTER triggers on the search '
  'source tables; drained every minute by issue_3197_reconcile_public_search_dirty(). No unique key: a hot write never '
  'waits on a queue row. kind event covers every offering type; account and brand fan out at reconcile time.';

CREATE TABLE public.public_search_dirty_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  watermark timestamptz NOT NULL DEFAULT now(),
  last_dirty_run_at timestamptz,
  last_full_sweep_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.public_search_dirty_state (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
COMMENT ON TABLE public.public_search_dirty_state IS
  'Issue #4943 B5. Singleton: watermark = time-based crossings scanned up to; last minute run; last full sweep.';

CREATE TABLE public.public_search_dirty_shadow (
  bucket timestamptz PRIMARY KEY,
  runs integer NOT NULL DEFAULT 0,
  scoped integer NOT NULL DEFAULT 0,
  agree integer NOT NULL DEFAULT 0,
  missed integer NOT NULL DEFAULT 0,
  extra integer NOT NULL DEFAULT 0,
  mismatch integer NOT NULL DEFAULT 0,
  raced integer NOT NULL DEFAULT 0,
  moving integer NOT NULL DEFAULT 0,
  sweep_corrections integer NOT NULL DEFAULT 0,
  samples jsonb NOT NULL DEFAULT '[]'::jsonb
);
COMMENT ON TABLE public.public_search_dirty_shadow IS
  'Issue #4943 B5. Per-hour comparison of the scoped (dirty) search decisions against the full reconcile, by page: '
  'agree, missed (full changed a page the scoped run did not), extra (scoped would change a page the full did not), '
  'mismatch (both changed it differently); not disagreements: raced (the full reconcile backed off on '
  'public_search_readiness_incomplete), moving (a write committed during the run changed the page and is queued '
  'for the next run); sweep_corrections (pages the nightly full sweep changed). Counts only, at most '
  '20 samples an hour, 14-day retention.';

ALTER TABLE public.public_search_dirty ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.public_search_dirty_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.public_search_dirty_shadow ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.public_search_dirty, public.public_search_dirty_state, public.public_search_dirty_shadow
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.public_search_dirty, public.public_search_dirty_state, public.public_search_dirty_shadow
  TO service_role;

-- The switch. Off (shadow) by default; JSON true turns the scoped writes on.
INSERT INTO public.admin_config (key, value)
VALUES ('issue_4943_public_search_dirty_live', 'false'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ── 2. The queue writer (one function, per-table mode) ──────────────────────
CREATE FUNCTION public.issue_4943_public_search_mark_dirty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_mode text := TG_ARGV[0];
  v_kind text;
  v_ids uuid[];
  v_id uuid;
  v_last text;
  v_row_id bigint;
BEGIN
  -- Each table's fields are read only in its own branch (PL/pgSQL resolves a
  -- record field when the expression runs, whichever CASE arm is taken).
  IF v_mode = 'place' THEN
    -- Only a place behind a venue listing feeds a search page.
    v_kind := 'venue';
    IF TG_OP = 'DELETE' THEN
      SELECT array_agg(v.id) INTO v_ids FROM public.venue_listings v WHERE v.place_pool_id = OLD.id;
    ELSE
      SELECT array_agg(v.id) INTO v_ids FROM public.venue_listings v WHERE v.place_pool_id = NEW.id;
    END IF;
  ELSIF v_mode = 'event_child' THEN
    v_kind := 'event';
    IF TG_OP <> 'DELETE' THEN v_ids := ARRAY[NEW.event_id]; END IF;
    IF TG_OP <> 'INSERT' THEN v_ids := COALESCE(v_ids, ARRAY[]::uuid[]) || OLD.event_id; END IF;
  ELSIF v_mode = 'document' THEN
    IF TG_OP = 'DELETE' THEN
      v_kind := OLD.entity_kind;
      v_ids := ARRAY[OLD.entity_id];
    ELSE
      v_kind := NEW.entity_kind;
      v_ids := ARRAY[NEW.entity_id];
      IF TG_OP = 'UPDATE' THEN v_ids := v_ids || OLD.entity_id; END IF;
    END IF;
    v_kind := CASE WHEN v_kind IN ('event', 'trip', 'experience') THEN 'event' ELSE v_kind END;
  ELSE
    v_kind := v_mode;
    IF TG_OP <> 'DELETE' THEN v_ids := ARRAY[NEW.id]; END IF;
    IF TG_OP <> 'INSERT' THEN v_ids := COALESCE(v_ids, ARRAY[]::uuid[]) || OLD.id; END IF;
  END IF;

  -- One row per (transaction, entity): never read, lock or merge into another
  -- transaction's row (see THE QUEUE HANDOFF). Within this transaction, skip
  -- only when the last row it queued is for the same entity and still exists.
  FOREACH v_id IN ARRAY COALESCE(v_ids, ARRAY[]::uuid[]) LOOP
    CONTINUE WHEN v_id IS NULL;
    v_last := COALESCE(current_setting('issue_4943.search_dirty_last', true), '');
    IF v_last <> '' AND split_part(v_last, '|', 1) = v_kind AND split_part(v_last, '|', 2) = v_id::text
       AND EXISTS (SELECT 1 FROM public.public_search_dirty q WHERE q.id = split_part(v_last, '|', 3)::bigint) THEN
      CONTINUE;
    END IF;
    INSERT INTO public.public_search_dirty (kind, entity_id, by_run)
    VALUES (v_kind, v_id, COALESCE(current_setting('issue_4943.in_search_reconcile', true), '') = 'on')
    RETURNING id INTO v_row_id;
    PERFORM set_config('issue_4943.search_dirty_last', v_kind || '|' || v_id::text || '|' || v_row_id::text, true);
  END LOOP;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4943_public_search_mark_dirty() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.issue_4943_public_search_mark_dirty() IS
  'Issue #4943 B5. AFTER row trigger body: appends one (kind, entity_id) row per transaction and entity to '
  'public_search_dirty; never reads, locks or merges into another transaction''s row, so no edit is absorbed by a run. '
  'TG_ARGV[0]: brand | account | event | event_child (event_id) | venue | place (venue listings on that place) | '
  'document (operator writes to public_search_documents).';

-- ── 3. The scoped #3197 reconcile (Pass 1 / Pass 2 for given entities) ───────
CREATE FUNCTION public.issue_3197_reconcile_public_search_scoped(
  p_entities uuid[], p_paths text[], p_write boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  c_source CONSTANT text := 'issue_3197_auto_policy';
  c_policy CONSTANT text := 'All #2986 checklist keys for this kind are asserted true by product policy (Seth, 2026-09-12, #3197), not individually verified.';
  c_review CONSTANT interval := interval '48 hours';
  c_refresh_below CONSTANT interval := interval '24 hours';
  v_entities uuid[] := COALESCE(p_entities, ARRAY[]::uuid[]);
  v_paths text[] := COALESCE(p_paths, ARRAY[]::text[]);
  v_row record;
  v_cand record;
  v_d jsonb;
  v_heir jsonb;
  v_src jsonb;
  v_why text;
  v_rows int := 0;
  v_candidates int := 0;
  v_promoted int := 0;
  v_refreshed int := 0;
  v_rebound int := 0;
  v_demoted int := 0;
  v_cleared int := 0;
  v_unchanged int := 0;
  v_held int := 0;
  v_foreign int := 0;
  v_skipped_path int := 0;
  v_raced jsonb := '[]'::jsonb;
  v_errors jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_failed uuid[] := ARRAY[]::uuid[];
  v_decisions jsonb := '{}'::jsonb;
  v_entity_of jsonb := '{}'::jsonb;
  v_seen text[] := ARRAY[]::text[];
  -- Dry-run bookkeeping: what Pass 1 removed or handed to an heir, so Pass 2
  -- sees the same table a writing run would. (In a writing run these mirror
  -- the table exactly, so the checks below read the same either way.)
  v_gone uuid[] := ARRAY[]::uuid[];
  v_moved uuid[] := ARRAY[]::uuid[];
  v_heirs uuid[] := ARRAY[]::uuid[];
BEGIN
  IF cardinality(v_entities) = 0 AND cardinality(v_paths) = 0 THEN
    RETURN jsonb_build_object('policy', c_source, 'write', p_write, 'rows', 0, 'candidates', 0,
      'promoted', 0, 'refreshed', 0, 'rebound', 0, 'demoted', 0, 'cleared', 0, 'unchanged', 0,
      'held', 0, 'foreignUntouched', 0, 'skippedPath', 0, 'skippedPaths', '[]'::jsonb,
      'raced', '[]'::jsonb, 'errors', '[]'::jsonb, 'failed', '[]'::jsonb,
      'decisions', '{}'::jsonb, 'decisionEntities', '{}'::jsonb, 'seen', '[]'::jsonb);
  END IF;

  -- Pass 1: the documents of these entities, and any document on their paths
  -- (an heir taking over a path).
  FOR v_row IN
    SELECT d.id, d.entity_kind, d.entity_id, d.canonical_path, d.lifecycle_state,
           d.change_source, d.validation_checks, d.source_updated_at, d.review_due_at
      FROM public.public_search_documents d
     WHERE d.entity_id = ANY (v_entities) OR d.canonical_path = ANY (v_paths)
     ORDER BY d.canonical_path
  LOOP
    v_rows := v_rows + 1;
    v_seen := v_seen || v_row.canonical_path;
    BEGIN
      v_src := public.public_search_source_facts(v_row.canonical_path, v_row.entity_kind);

      IF v_src->>'sourceState' = 'visible'
         AND (v_src->'facts'->>'id') IS DISTINCT FROM v_row.entity_id::text THEN
        v_heir := public.issue_3197_public_search_decide(
          v_row.entity_kind, (v_src->'facts'->>'id')::uuid);
        IF (v_heir->>'eligible')::boolean
           AND v_heir->>'path' = v_row.canonical_path
           AND NOT ((v_heir->>'entityId')::uuid = ANY (v_heirs))
           AND NOT EXISTS (
             SELECT 1 FROM public.public_search_documents o
              WHERE o.entity_kind = v_row.entity_kind
                AND o.entity_id = (v_heir->>'entityId')::uuid
                AND o.lifecycle_state <> 'redirected'
                AND o.id <> v_row.id
                AND o.id <> ALL (v_gone)
                AND o.id <> ALL (v_moved)) THEN
          IF p_write THEN
            UPDATE public.public_search_documents
               SET entity_id = (v_heir->>'entityId')::uuid,
                   lifecycle_state = 'search_ready',
                   redirect_target_path = NULL,
                   validation_checks = v_heir->'checks',
                   source_updated_at = (v_heir->>'sourceUpdatedAt')::timestamptz,
                   verified_at = now(),
                   review_due_at = now() + c_review,
                   search_ready_at = NULL,
                   change_reason = 'Path reassigned by the #3197 auto policy from entity '
                     || v_row.entity_id::text || ' to ' || (v_heir->>'entityId')
                     || '; the new owner passed the #2986 content floor. ' || c_policy,
                   change_source = c_source,
                   updated_by = NULL,
                   is_test_record = false
             WHERE id = v_row.id;
          END IF;
          v_rebound := v_rebound + 1;
          v_moved := v_moved || v_row.id;
          v_heirs := v_heirs || (v_heir->>'entityId')::uuid;
          v_decisions := v_decisions || jsonb_build_object(v_row.canonical_path, 'rebind');
          v_entity_of := v_entity_of || jsonb_build_object(v_row.canonical_path, (v_heir->>'entityId'));
        ELSE
          IF p_write THEN
            DELETE FROM public.public_search_documents WHERE id = v_row.id;
          END IF;
          v_cleared := v_cleared + 1;
          v_gone := v_gone || v_row.id;
          v_decisions := v_decisions || jsonb_build_object(v_row.canonical_path, 'remove');
          v_entity_of := v_entity_of || jsonb_build_object(v_row.canonical_path, v_row.entity_id);
        END IF;

      ELSIF v_row.change_source = c_source THEN
        v_d := public.issue_3197_public_search_decide(v_row.entity_kind, v_row.entity_id);
        IF (v_d->>'eligible')::boolean AND v_d->>'path' = v_row.canonical_path THEN
          IF v_row.lifecycle_state = 'search_ready'
             AND v_row.source_updated_at IS NOT DISTINCT FROM (v_d->>'sourceUpdatedAt')::timestamptz
             AND v_row.validation_checks = v_d->'checks'
             AND v_row.review_due_at > now() + c_refresh_below THEN
            v_unchanged := v_unchanged + 1;
          ELSE
            v_why := CASE
              WHEN v_row.lifecycle_state <> 'search_ready' THEN 'state_restored'
              WHEN v_row.source_updated_at IS DISTINCT FROM (v_d->>'sourceUpdatedAt')::timestamptz THEN 'source_changed'
              WHEN v_row.validation_checks <> v_d->'checks' THEN 'checks_changed'
              ELSE 'review_refresh' END;
            IF p_write THEN
              UPDATE public.public_search_documents
                 SET lifecycle_state = 'search_ready',
                     redirect_target_path = NULL,
                     validation_checks = v_d->'checks',
                     source_updated_at = (v_d->>'sourceUpdatedAt')::timestamptz,
                     verified_at = now(),
                     review_due_at = now() + c_review,
                     change_reason = 'Re-indexed by the #3197 auto policy (' || v_why
                       || '): the #2986 content floor passed. ' || c_policy,
                     change_source = c_source,
                     updated_by = NULL,
                     is_test_record = false
               WHERE id = v_row.id;
            END IF;
            v_refreshed := v_refreshed + 1;
            v_decisions := v_decisions || jsonb_build_object(v_row.canonical_path, 'refresh');
            v_entity_of := v_entity_of || jsonb_build_object(v_row.canonical_path, v_row.entity_id);
          END IF;
        ELSE
          IF p_write THEN
            UPDATE public.public_search_documents
               SET lifecycle_state = 'public_noindex',
                   redirect_target_path = NULL,
                   verified_at = NULL,
                   review_due_at = NULL,
                   change_reason = left('Removed from search by the #3197 auto policy: '
                     || COALESCE(CASE WHEN (v_d->>'eligible')::boolean THEN 'path_changed'
                                      ELSE (SELECT string_agg(b, ',') FROM jsonb_array_elements_text(v_d->'blockers') b) END,
                                 'not_eligible')
                     || '. ' || c_policy, 500),
                   change_source = c_source,
                   updated_by = NULL
             WHERE id = v_row.id;
            DELETE FROM public.public_search_documents WHERE id = v_row.id;
          END IF;
          v_demoted := v_demoted + 1;
          v_gone := v_gone || v_row.id;
          v_decisions := v_decisions || jsonb_build_object(v_row.canonical_path, 'remove');
          v_entity_of := v_entity_of || jsonb_build_object(v_row.canonical_path, v_row.entity_id);
        END IF;

      ELSIF v_src->>'sourceState' = 'visible' THEN
        v_held := v_held + 1;
      ELSE
        v_foreign := v_foreign + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed || v_row.entity_id;
      IF SQLSTATE = '22023' AND SQLERRM = 'public_search_readiness_incomplete' THEN
        v_raced := v_raced || jsonb_build_object('path', v_row.canonical_path, 'entityId', v_row.entity_id);
      ELSE
        v_errors := v_errors || jsonb_build_object(
          'phase', 'row', 'path', v_row.canonical_path, 'kind', v_row.entity_kind,
          'entityId', v_row.entity_id, 'sqlstate', SQLSTATE, 'message', left(SQLERRM, 200));
      END IF;
    END;
  END LOOP;

  -- Pass 2: the #3197 candidate query, restricted to these entities.
  FOR v_cand IN
    SELECT 'brand'::text AS kind, b.id AS entity_id
      FROM public.brands b
      JOIN public.creator_accounts ca ON ca.id = b.account_id AND ca.deleted_at IS NULL
     WHERE b.deleted_at IS NULL
       AND b.id = ANY (v_entities)
    UNION ALL
    SELECT CASE WHEN e.event_type IN ('event','rsvp') THEN 'event' ELSE e.event_type END, e.id
      FROM public.events e
      JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL
      JOIN public.creator_accounts ca ON ca.id = b.account_id AND ca.deleted_at IS NULL
     WHERE e.deleted_at IS NULL
       AND e.event_type IN ('event','rsvp','trip','experience')
       AND e.status IN ('scheduled','live')
       AND public.pg_offering_visibility_gate(e.visibility, e.deleted_at, 'listing')
       AND e.id = ANY (v_entities)
    UNION ALL
    SELECT 'venue'::text, v.id
      FROM public.venue_listings v
      JOIN public.brands b ON b.id = v.brand_id AND b.deleted_at IS NULL
      JOIN public.creator_accounts ca ON ca.id = b.account_id AND ca.deleted_at IS NULL
     WHERE v.claim_status = 'verified'
       AND v.id = ANY (v_entities)
     ORDER BY 1, 2
  LOOP
    v_candidates := v_candidates + 1;
    BEGIN
      IF NOT (v_cand.entity_id = ANY (v_heirs)) AND NOT EXISTS (
           SELECT 1 FROM public.public_search_documents d
            WHERE d.entity_kind = v_cand.kind
              AND d.entity_id = v_cand.entity_id
              AND d.lifecycle_state <> 'redirected'
              AND d.id <> ALL (v_gone)
              AND d.id <> ALL (v_moved)) THEN
        v_d := public.issue_3197_public_search_decide(v_cand.kind, v_cand.entity_id);
        IF v_d->>'path' IS NOT NULL THEN
          v_seen := v_seen || (v_d->>'path');
        END IF;
        IF NOT (v_d->>'pathValid')::boolean THEN
          v_skipped_path := v_skipped_path + 1;
          IF jsonb_array_length(v_skipped) < 20 THEN
            v_skipped := v_skipped || jsonb_build_object('kind', v_cand.kind, 'entityId', v_cand.entity_id, 'path', v_d->>'path');
          END IF;
        ELSIF (v_d->>'eligible')::boolean THEN
          IF EXISTS (SELECT 1 FROM public.public_search_documents d
                      WHERE d.canonical_path = v_d->>'path'
                        AND d.id <> ALL (v_gone)) THEN
            v_held := v_held + 1;
          ELSE
            IF p_write THEN
              INSERT INTO public.public_search_documents(
                entity_kind, entity_id, canonical_path, lifecycle_state, redirect_target_path,
                validation_checks, source_updated_at, verified_at, review_due_at,
                change_reason, change_source, updated_by, is_test_record)
              VALUES (
                v_cand.kind, v_cand.entity_id, v_d->>'path', 'search_ready', NULL,
                v_d->'checks', (v_d->>'sourceUpdatedAt')::timestamptz, now(), now() + c_review,
                'Indexed by the #3197 auto policy: the #2986 content floor passed'
                  || CASE WHEN v_cand.kind = 'brand' THEN ' with at least one upcoming indexable offering' ELSE '' END
                  || '. ' || c_policy,
                c_source, NULL, false);
            END IF;
            v_promoted := v_promoted + 1;
            v_decisions := v_decisions || jsonb_build_object(v_d->>'path', 'promote');
            v_entity_of := v_entity_of || jsonb_build_object(v_d->>'path', v_cand.entity_id);
          END IF;
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed || v_cand.entity_id;
      IF SQLSTATE = '22023' AND SQLERRM = 'public_search_readiness_incomplete' THEN
        v_raced := v_raced || jsonb_build_object('kind', v_cand.kind, 'entityId', v_cand.entity_id);
      ELSE
        v_errors := v_errors || jsonb_build_object(
          'phase', 'candidate', 'kind', v_cand.kind, 'entityId', v_cand.entity_id,
          'sqlstate', SQLSTATE, 'message', left(SQLERRM, 200));
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'policy', c_source,
    'write', p_write,
    'rows', v_rows,
    'candidates', v_candidates,
    'promoted', v_promoted,
    'refreshed', v_refreshed,
    'rebound', v_rebound,
    'demoted', v_demoted,
    'cleared', v_cleared,
    'unchanged', v_unchanged,
    'held', v_held,
    'foreignUntouched', v_foreign,
    'skippedPath', v_skipped_path,
    'skippedPaths', v_skipped,
    'raced', v_raced,
    'errors', v_errors,
    'failed', to_jsonb(v_failed),
    'decisions', v_decisions,
    'decisionEntities', v_entity_of,
    'seen', to_jsonb(v_seen));
END;
$function$;
COMMENT ON FUNCTION public.issue_3197_reconcile_public_search_scoped(uuid[], text[], boolean) IS
  'Issue #4943 B5. The #3197 Pass 1 / Pass 2 decisions for the given entities and paths only. p_write false = dry run: '
  'decides, writes nothing, returns decisions (canonical path -> promote | refresh | rebind | remove) and seen paths. '
  'Called by issue_3197_reconcile_public_search_dirty() under the reconcile advisory lock.';

-- ── 4. Snapshot of the search documents (for the decision compare) ──────────
CREATE FUNCTION public.issue_4943_public_search_snapshot()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(jsonb_object_agg(d.canonical_path,
           jsonb_build_object('e', d.entity_id, 'r', to_jsonb(d))), '{}'::jsonb)
    FROM public.public_search_documents d;
$function$;

-- Classify what the full reconcile did to each page, from two snapshots.
CREATE FUNCTION public.issue_4943_public_search_changes(p_before jsonb, p_after jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(jsonb_object_agg(k.path, k.action) FILTER (WHERE k.action IS NOT NULL), '{}'::jsonb)
    FROM (
      SELECT p.path,
             CASE
               WHEN p_before ? p.path AND NOT p_after ? p.path THEN 'remove'
               WHEN p_after ? p.path AND NOT p_before ? p.path THEN 'promote'
               WHEN (p_before->p.path->>'e') IS DISTINCT FROM (p_after->p.path->>'e') THEN 'rebind'
               WHEN (p_before->p.path) IS DISTINCT FROM (p_after->p.path) THEN 'refresh'
             END AS action
        FROM (SELECT jsonb_object_keys(p_before) AS path
              UNION SELECT jsonb_object_keys(p_after)) p
    ) k;
$function$;

-- ── 5. The minute job ───────────────────────────────────────────────────────
CREATE FUNCTION public.issue_3197_reconcile_public_search_dirty()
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
    DELETE FROM public.public_search_dirty RETURNING kind, entity_id, queued_at, raced_streak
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
COMMENT ON FUNCTION public.issue_3197_reconcile_public_search_dirty() IS
  'Issue #4943 B5. Job issue_3197_public_search_reconcile, every minute. Decides only queued entities plus time-due work '
  '(ended master dates, opened or closed sale windows, own documents inside the 24 h review refresh window). '
  'admin_config issue_4943_public_search_dirty_live = true: writes the scoped set. Otherwise (shadow, default): dry-runs '
  'the scoped set, runs the unchanged full reconcile (which writes), and counts agreement in public_search_dirty_shadow.';

-- ── 6. The nightly full sweep ───────────────────────────────────────────────
CREATE FUNCTION public.issue_3197_reconcile_public_search_full_sweep()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_before jsonb;
  v_full jsonb;
  v_changes jsonb;
  v_n int;
  v_samples jsonb;
BEGIN
  -- Wait for the minute job (a run takes about a second), then hold the lock;
  -- the full reconcile's own try-lock re-enters it.
  PERFORM pg_advisory_xact_lock(hashtext('issue_3197_public_search_reconcile'));
  v_before := public.issue_4943_public_search_snapshot();
  v_full := public.issue_3197_reconcile_public_search();
  IF v_full ? 'skipped' THEN
    RAISE EXCEPTION 'issue_3197_public_search_full_sweep_skipped: %', v_full;
  END IF;
  v_changes := public.issue_4943_public_search_changes(v_before, public.issue_4943_public_search_snapshot());
  SELECT count(*)::int,
         COALESCE(jsonb_agg(jsonb_build_object('at', now(), 'path', c.key, 'full', c.value, 'scoped', 'sweep'))
                  FILTER (WHERE c.rn <= 20), '[]'::jsonb)
    INTO v_n, v_samples
    FROM (SELECT e.key, e.value #>> '{}' AS value, row_number() OVER (ORDER BY e.key) AS rn
            FROM jsonb_each(v_changes) e) c;

  INSERT INTO public.public_search_dirty_shadow AS sh (bucket, sweep_corrections, samples)
  VALUES (date_trunc('hour', now()), v_n, v_samples)
  ON CONFLICT (bucket) DO UPDATE SET
    sweep_corrections = sh.sweep_corrections + EXCLUDED.sweep_corrections,
    samples = CASE WHEN jsonb_array_length(sh.samples) >= 20 THEN sh.samples
                   ELSE sh.samples || EXCLUDED.samples END;
  UPDATE public.public_search_dirty_state SET last_full_sweep_at = now() WHERE id;
  RETURN v_full || jsonb_build_object('corrections', v_n);
END;
$function$;
COMMENT ON FUNCTION public.issue_3197_reconcile_public_search_full_sweep() IS
  'Issue #4943 B5. Job issue_3197_public_search_full_sweep, 03:13 UTC. The unchanged full #3197 reconcile as a backstop; '
  'every page it changes is counted as a sweep correction in public_search_dirty_shadow.';

-- ── 7. Shadow verdict (read-only, for the parity note on the Work card) ─────
CREATE FUNCTION public.issue_4943_public_search_shadow_verdict(p_days integer DEFAULT 7)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'days', p_days,
    'hours', count(*),
    'runs', COALESCE(sum(s.runs), 0),
    'agree', COALESCE(sum(s.agree), 0),
    'missed', COALESCE(sum(s.missed), 0),
    'extra', COALESCE(sum(s.extra), 0),
    'mismatch', COALESCE(sum(s.mismatch), 0),
    'raced', COALESCE(sum(s.raced), 0),
    'moving', COALESCE(sum(s.moving), 0),
    'sweepCorrections', COALESCE(sum(s.sweep_corrections), 0),
    'disagreements', COALESCE(sum(s.missed + s.extra + s.mismatch), 0),
    'firstBucket', min(s.bucket),
    'lastBucket', max(s.bucket))
    FROM public.public_search_dirty_shadow s
   WHERE s.bucket >= now() - make_interval(days => p_days);
$function$;

-- ── 8. Job 85's monitor, redefined (same name, signature and job) ───────────
CREATE OR REPLACE FUNCTION public.issue_3197_assert_public_search_converged(
  p_recheck_after interval DEFAULT interval '75 seconds',
  p_max_reconcile_age interval DEFAULT interval '5 minutes')
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  -- p_recheck_after is kept for the job's signature; nothing sleeps any more.
  v_age interval := COALESCE(p_max_reconcile_age, interval '5 minutes');
  v_state record;
  v_stuck jsonb;
  v_oldest timestamptz;
BEGIN
  IF (SELECT count(*) FROM cron.job j
       WHERE j.jobname = 'issue_3197_public_search_reconcile'
         AND j.active
         AND j.schedule = '* * * * *'
         AND j.command = 'SELECT public.issue_3197_reconcile_public_search_dirty();') <> 1 THEN
    RAISE EXCEPTION 'issue_3197_public_search_reconciler_unscheduled';
  END IF;
  IF (SELECT count(*) FROM cron.job j
       WHERE j.jobname = 'issue_3197_public_search_full_sweep'
         AND j.active
         AND j.schedule = '13 3 * * *'
         AND j.command = 'SELECT public.issue_3197_reconcile_public_search_full_sweep();') <> 1 THEN
    RAISE EXCEPTION 'issue_3197_public_search_full_sweep_unscheduled';
  END IF;

  SELECT s.last_dirty_run_at, s.last_full_sweep_at, s.created_at INTO v_state
    FROM public.public_search_dirty_state s WHERE s.id;

  -- The minute job has run recently (a job that has never run was scheduled
  -- moments ago).
  IF p_max_reconcile_age IS NOT NULL AND v_state.last_dirty_run_at IS NOT NULL
     AND v_state.last_dirty_run_at < now() - p_max_reconcile_age THEN
    RAISE EXCEPTION 'issue_3197_public_search_reconciler_stalled: last run %', v_state.last_dirty_run_at;
  END IF;

  -- Nothing waits in the queue longer than the limit (age = time since the
  -- entity was last processed successfully; an erroring page keeps its first
  -- age), and no page has raced 15 runs in a row.
  SELECT min(q.queued_at) INTO v_oldest FROM public.public_search_dirty q;
  IF (v_oldest IS NOT NULL AND v_oldest < now() - v_age)
     OR EXISTS (SELECT 1 FROM public.public_search_dirty q WHERE q.raced_streak >= 15) THEN
    SELECT COALESCE(jsonb_agg(x ORDER BY x->>'queuedAt'), '[]'::jsonb) INTO v_stuck
      FROM (
        SELECT jsonb_build_object(
                 'kind', q.kind, 'entityId', q.entity_id, 'queuedAt', min(q.queued_at),
                 'racedStreak', max(q.raced_streak),
                 'path', COALESCE(
                   (SELECT CASE e.event_type WHEN 'event' THEN '/e/' WHEN 'rsvp' THEN '/e/'
                             WHEN 'trip' THEN '/t/' WHEN 'experience' THEN '/exp/' END || b.slug || '/' || e.slug
                      FROM public.events e JOIN public.brands b ON b.id = e.brand_id WHERE e.id = q.entity_id),
                   (SELECT '/b/' || b.slug || '/v/' || v.slug
                      FROM public.venue_listings v JOIN public.brands b ON b.id = v.brand_id WHERE v.id = q.entity_id),
                   (SELECT '/b/' || b.slug FROM public.brands b WHERE b.id = q.entity_id))) AS x
          FROM public.public_search_dirty q
         WHERE q.queued_at < now() - v_age OR q.raced_streak >= 15
         GROUP BY q.kind, q.entity_id
         LIMIT 50
      ) s;
    RAISE EXCEPTION 'issue_3197_public_search_diverged: %', left(v_stuck::text, 4000);
  END IF;

  -- A full sweep succeeded in the last 26 hours (grace from when B5 applied).
  IF COALESCE(v_state.last_full_sweep_at, v_state.created_at) < now() - interval '26 hours' THEN
    RAISE EXCEPTION 'issue_3197_public_search_full_sweep_stale: last success %', v_state.last_full_sweep_at;
  END IF;

  RETURN jsonb_build_object(
    'converged', true,
    'mode', CASE WHEN COALESCE((SELECT a.value = 'true'::jsonb FROM public.admin_config a
                                 WHERE a.key = 'issue_4943_public_search_dirty_live'), false)
                 THEN 'live' ELSE 'shadow' END,
    'oldestQueued', v_oldest,
    'lastDirtyRunAt', v_state.last_dirty_run_at,
    'lastFullSweepAt', v_state.last_full_sweep_at);
END;
$function$;
COMMENT ON FUNCTION public.issue_3197_assert_public_search_converged(interval,interval) IS
  '#3197 convergence monitor, redefined by #4943 B5. Raises when the minute job or the nightly full sweep is unscheduled, '
  'the minute job has not run within p_max_reconcile_age, a queued page has waited longer than that (named with its '
  'path), or no full sweep has succeeded in 26 hours. p_recheck_after is kept for the signature and unused.';

-- ── 9. Ownership and grants (same posture as the #3197 functions) ───────────
ALTER FUNCTION public.issue_4943_public_search_mark_dirty() OWNER TO postgres;
ALTER FUNCTION public.issue_3197_reconcile_public_search_scoped(uuid[], text[], boolean) OWNER TO postgres;
ALTER FUNCTION public.issue_4943_public_search_snapshot() OWNER TO postgres;
ALTER FUNCTION public.issue_4943_public_search_changes(jsonb, jsonb) OWNER TO postgres;
ALTER FUNCTION public.issue_3197_reconcile_public_search_dirty() OWNER TO postgres;
ALTER FUNCTION public.issue_3197_reconcile_public_search_full_sweep() OWNER TO postgres;
ALTER FUNCTION public.issue_4943_public_search_shadow_verdict(integer) OWNER TO postgres;
ALTER FUNCTION public.issue_3197_assert_public_search_converged(interval,interval) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.issue_3197_reconcile_public_search_scoped(uuid[], text[], boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_public_search_snapshot() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_public_search_changes(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_3197_reconcile_public_search_dirty() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_3197_reconcile_public_search_full_sweep() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_public_search_shadow_verdict(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_3197_assert_public_search_converged(interval,interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3197_reconcile_public_search_dirty() TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_3197_reconcile_public_search_full_sweep() TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_4943_public_search_shadow_verdict(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_3197_assert_public_search_converged(interval,interval) TO service_role;

-- ── 10. The triggers (after the state row, so this migration queues nothing) ─
CREATE TRIGGER issue_4943_search_dirty_ins_del AFTER INSERT OR DELETE ON public.brands
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('brand');
CREATE TRIGGER issue_4943_search_dirty_upd AFTER UPDATE ON public.brands
  FOR EACH ROW WHEN (
    OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
    OR (NEW.deleted_at IS NULL AND (
      OLD.updated_at IS DISTINCT FROM NEW.updated_at
      OR OLD.slug IS DISTINCT FROM NEW.slug OR OLD.name IS DISTINCT FROM NEW.name
      OR OLD.description IS DISTINCT FROM NEW.description
      OR OLD.cover_media_url IS DISTINCT FROM NEW.cover_media_url
      OR OLD.cover_media_type IS DISTINCT FROM NEW.cover_media_type
      OR OLD.profile_photo_url IS DISTINCT FROM NEW.profile_photo_url
      OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.claim_status IS DISTINCT FROM NEW.claim_status
      OR OLD.account_id IS DISTINCT FROM NEW.account_id)))
  EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('brand');

CREATE TRIGGER issue_4943_search_dirty_del AFTER DELETE ON public.creator_accounts
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('account');
CREATE TRIGGER issue_4943_search_dirty_upd AFTER UPDATE OF deleted_at ON public.creator_accounts
  FOR EACH ROW WHEN (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('account');

CREATE TRIGGER issue_4943_search_dirty_ins_del AFTER INSERT OR DELETE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('event');
CREATE TRIGGER issue_4943_search_dirty_upd AFTER UPDATE ON public.events
  FOR EACH ROW WHEN (
    OLD.status IS DISTINCT FROM NEW.status OR OLD.visibility IS DISTINCT FROM NEW.visibility
    OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at OR OLD.event_type IS DISTINCT FROM NEW.event_type
    OR OLD.slug IS DISTINCT FROM NEW.slug OR OLD.brand_id IS DISTINCT FROM NEW.brand_id
    OR (NEW.status <> 'draft' AND NEW.deleted_at IS NULL AND NEW.visibility IN ('public', 'hidden') AND (
      OLD.updated_at IS DISTINCT FROM NEW.updated_at
      OR OLD.title IS DISTINCT FROM NEW.title OR OLD.description IS DISTINCT FROM NEW.description
      OR OLD.cover_media_url IS DISTINCT FROM NEW.cover_media_url
      OR OLD.cover_media_type IS DISTINCT FROM NEW.cover_media_type
      OR OLD.cover_media_alt IS DISTINCT FROM NEW.cover_media_alt
      OR OLD.is_online IS DISTINCT FROM NEW.is_online OR OLD.location_text IS DISTINCT FROM NEW.location_text
      OR OLD.city IS DISTINCT FROM NEW.city OR OLD.theme IS DISTINCT FROM NEW.theme
      OR OLD.timezone IS DISTINCT FROM NEW.timezone
      OR OLD.destination_text IS DISTINCT FROM NEW.destination_text
      OR OLD.departure_text IS DISTINCT FROM NEW.departure_text)))
  EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('event');

CREATE TRIGGER issue_4943_search_dirty_ins_del AFTER INSERT OR DELETE ON public.event_dates
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('event_child');
CREATE TRIGGER issue_4943_search_dirty_upd AFTER UPDATE ON public.event_dates
  FOR EACH ROW WHEN (
    OLD.is_master IS DISTINCT FROM NEW.is_master OR OLD.event_id IS DISTINCT FROM NEW.event_id
    OR (NEW.is_master AND (
      OLD.updated_at IS DISTINCT FROM NEW.updated_at
      OR OLD.start_at IS DISTINCT FROM NEW.start_at OR OLD.end_at IS DISTINCT FROM NEW.end_at
      OR OLD.timezone IS DISTINCT FROM NEW.timezone)))
  EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('event_child');

CREATE TRIGGER issue_4943_search_dirty_ins_del AFTER INSERT OR DELETE ON public.ticket_types
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('event_child');
CREATE TRIGGER issue_4943_search_dirty_upd AFTER UPDATE ON public.ticket_types
  FOR EACH ROW WHEN (
    OLD.event_id IS DISTINCT FROM NEW.event_id OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
    OR OLD.is_hidden IS DISTINCT FROM NEW.is_hidden OR OLD.is_disabled IS DISTINCT FROM NEW.is_disabled
    OR OLD.available_online IS DISTINCT FROM NEW.available_online
    OR OLD.sale_start_at IS DISTINCT FROM NEW.sale_start_at OR OLD.sale_end_at IS DISTINCT FROM NEW.sale_end_at
    OR OLD.price_cents IS DISTINCT FROM NEW.price_cents OR OLD.currency IS DISTINCT FROM NEW.currency
    OR OLD.is_free IS DISTINCT FROM NEW.is_free OR OLD.display_order IS DISTINCT FROM NEW.display_order
    OR (NEW.deleted_at IS NULL AND NOT NEW.is_hidden AND NOT NEW.is_disabled AND NEW.available_online
        AND OLD.updated_at IS DISTINCT FROM NEW.updated_at))
  EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('event_child');

CREATE TRIGGER issue_4943_search_dirty_ins_del AFTER INSERT OR DELETE ON public.experience_stops
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('event_child');
CREATE TRIGGER issue_4943_search_dirty_upd AFTER UPDATE ON public.experience_stops
  FOR EACH ROW WHEN (
    OLD.event_id IS DISTINCT FROM NEW.event_id OR OLD.updated_at IS DISTINCT FROM NEW.updated_at
    OR OLD.stop_order IS DISTINCT FROM NEW.stop_order OR OLD.address IS DISTINCT FROM NEW.address
    OR OLD.address_visibility IS DISTINCT FROM NEW.address_visibility
    OR OLD.place_name IS DISTINCT FROM NEW.place_name OR OLD.city IS DISTINCT FROM NEW.city
    OR OLD.region IS DISTINCT FROM NEW.region OR OLD.country_code IS DISTINCT FROM NEW.country_code)
  EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('event_child');

CREATE TRIGGER issue_4943_search_dirty_ins_del AFTER INSERT OR DELETE ON public.venue_listings
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('venue');
CREATE TRIGGER issue_4943_search_dirty_upd AFTER UPDATE ON public.venue_listings
  FOR EACH ROW WHEN (
    OLD.claim_status IS DISTINCT FROM NEW.claim_status
    OR OLD.brand_id IS DISTINCT FROM NEW.brand_id OR OLD.slug IS DISTINCT FROM NEW.slug
    OR (NEW.claim_status = 'verified' AND (
      OLD.updated_at IS DISTINCT FROM NEW.updated_at
      OR OLD.name IS DISTINCT FROM NEW.name OR OLD.city IS DISTINCT FROM NEW.city
      OR OLD.country_code IS DISTINCT FROM NEW.country_code
      OR OLD.cover_media_url IS DISTINCT FROM NEW.cover_media_url
      OR OLD.cover_media_type IS DISTINCT FROM NEW.cover_media_type
      OR OLD.place_pool_id IS DISTINCT FROM NEW.place_pool_id)))
  EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('venue');

-- place_pool is large and busy: the WHEN clause keeps the function off every
-- write that moves neither the summary nor the token, and the function only
-- queues when a venue listing sits on the place.
CREATE TRIGGER issue_4943_search_dirty_del AFTER DELETE ON public.place_pool
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('place');
CREATE TRIGGER issue_4943_search_dirty_upd AFTER UPDATE ON public.place_pool
  FOR EACH ROW WHEN (
    OLD.generative_summary IS DISTINCT FROM NEW.generative_summary
    OR OLD.updated_at IS DISTINCT FROM NEW.updated_at)
  EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('place');

-- Operator rows (written through the #2986 RPC) decide whether this policy
-- holds back; any change to one, and any delete, re-decides that entity.
CREATE TRIGGER issue_4943_search_dirty_doc AFTER INSERT OR UPDATE ON public.public_search_documents
  FOR EACH ROW WHEN (NEW.change_source IS DISTINCT FROM 'issue_3197_auto_policy')
  EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('document');
CREATE TRIGGER issue_4943_search_dirty_doc_del AFTER DELETE ON public.public_search_documents
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_public_search_mark_dirty('document');

-- ── 11. Jobs, by name ───────────────────────────────────────────────────────
-- cron.schedule with an existing name updates that job in place (same jobid).
SELECT cron.schedule('issue_3197_public_search_reconcile', '* * * * *',
  $cron$SELECT public.issue_3197_reconcile_public_search_dirty();$cron$);

SELECT cron.unschedule('issue_3197_public_search_full_sweep')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_3197_public_search_full_sweep');
SELECT cron.schedule('issue_3197_public_search_full_sweep', '13 3 * * *',
  $cron$SELECT public.issue_3197_reconcile_public_search_full_sweep();$cron$);

-- ── 12. Registry (B1's table; the drift check reads it) ─────────────────────
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
  ('issue_3197_public_search_full_sweep', '13 3 * * *', true, 'A', false, '20290311034943_issue_4943_b5_public_search_dirty.sql', 'live'),
  ('issue_3197_public_search_reconcile', '* * * * *', true, 'C', false, '20290311034943_issue_4943_b5_public_search_dirty.sql', 'live')
ON CONFLICT (jobname) DO UPDATE SET
  schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class, money = EXCLUDED.money,
  owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;

-- ── 13. Apply-time proof ────────────────────────────────────────────────────
DO $check$
DECLARE
  v_fn text;
BEGIN
  IF (SELECT count(*) FROM public.public_search_dirty) <> 0 THEN
    RAISE EXCEPTION 'issue_4943 B5: the migration queued search work';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'issue_3197_public_search_reconcile' AND active
        AND schedule = '* * * * *' AND command = 'SELECT public.issue_3197_reconcile_public_search_dirty();') <> 1
     OR (SELECT count(*) FROM cron.job WHERE jobname = 'issue_3197_public_search_reconcile') <> 1 THEN
    RAISE EXCEPTION 'issue_4943 B5: the minute job is not scheduled exactly once with its literal command';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'issue_3197_public_search_full_sweep' AND active
        AND schedule = '13 3 * * *' AND command = 'SELECT public.issue_3197_reconcile_public_search_full_sweep();') <> 1 THEN
    RAISE EXCEPTION 'issue_4943 B5: the full sweep is not scheduled exactly once with its literal command';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY[
    'public.issue_3197_reconcile_public_search_scoped(uuid[],text[],boolean)',
    'public.issue_3197_reconcile_public_search_dirty()',
    'public.issue_3197_reconcile_public_search_full_sweep()',
    'public.issue_3197_assert_public_search_converged(interval,interval)',
    'public.issue_4943_public_search_snapshot()',
    'public.issue_4943_public_search_shadow_verdict(integer)'
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.prosecdef
                     AND pg_get_userbyid(p.proowner) = 'postgres'
                     AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
      RAISE EXCEPTION 'issue_4943 B5: % security posture drifted', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'issue_4943 B5: % is executable by anon or authenticated', v_fn;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.issue_4943_public_search_mark_dirty()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.issue_4943_public_search_mark_dirty()', 'EXECUTE') THEN
    RAISE EXCEPTION 'issue_4943 B5: the trigger function is executable by anon or authenticated';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t
       WHERE NOT t.tgisinternal
         AND t.tgfoid = 'public.issue_4943_public_search_mark_dirty()'::regprocedure) <> 18 THEN
    RAISE EXCEPTION 'issue_4943 B5: expected 18 search dirty triggers, found %',
      (SELECT count(*) FROM pg_trigger t WHERE NOT t.tgisinternal
         AND t.tgfoid = 'public.issue_4943_public_search_mark_dirty()'::regprocedure);
  END IF;
END
$check$;

COMMIT;
