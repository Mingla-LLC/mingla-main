-- Issue #3281 (one-day-left events) — one owner for an event's dates.
--
-- The Lagos Edition was cut from two days to one on a live event. The live
-- When-save (business_patch_event_when) deleted the dropped day's event_dates
-- row correctly, but its step 11 refreshed events.is_multi_date and the
-- organiser's copy (theme.business_event.whenMode / when / multiDates) only
-- when the save involved recurring. The event stayed "multi-date" with a
-- two-day copy, so the public page and Explorer showed "We couldn't load the
-- event days" instead of tickets, and Host's editor re-offered the deleted day.
--
-- 1. issue_3281_when_snapshot_from_dates(): the organiser's When copy rebuilt
--    from the event_dates rows. Internal: no client role can call it.
-- 2. business_patch_event_when: body copied from
--    20280228003281_issue_3281_day_limited_tickets.sql, changed ONLY in step 11
--    (and the one variable it needs). Every live When-save now sets
--    is_multi_date / is_recurring / recurrence_rules from the saved mode and
--    stores the copy rebuilt from event_dates. Grants, SECURITY DEFINER and
--    search_path are unchanged (CREATE OR REPLACE keeps the ACL).
-- 3. A narrowly guarded, idempotent repair: an on-sale (scheduled/live),
--    non-recurring event marked multi-date that has exactly ONE event_dates
--    row, and that row active, becomes a single-date event with a matching
--    copy. Nothing else is touched (no date row, no ticket, no order). A second
--    run finds nothing. On 8 Dec 2026 a read-only production query found no
--    event in this state (the Lagos Edition had been returned to draft), so
--    the repair is expected to update 0 rows; it re-checks when it runs.
-- 4. ops_unsellable_published_events(): read-only, service_role only. Exactly
--    what the fixed page and Explorer refuse: an on-sale event with no live
--    date, a one-day event with several live dates, or a saved date mode that
--    disagrees with the columns. One live date beside cancelled ones sells, so
--    it is not listed (and the repair leaves it multi-date). The hourly api-health-probe reads it for
--    the new "Events buyers can't buy" tile (registered below) and alerts
--    through the existing ops alert rail.
--
-- MINGLA-INVARIANT: I-3281-WHEN-SAVE-SINGLE-OWNER | issue #3281 | every live When-save sets is_multi_date/is_recurring from the saved mode and rebuilds theme.business_event.whenMode/when/multiDates from event_dates; enforced by supabase/migrations/__tests__/issue_3281_when_save_single_owner.pg17.test.sql.
-- MINGLA-INVARIANT: I-3281-UNSELLABLE-EVENTS-WATCHED | issue #3281 | ops_unsellable_published_events() lists on-sale events with no live date, single-date events with several live dates, and events whose saved whenMode disagrees with their columns; one live date beside cancelled ones is not listed; the hourly api-health-probe reports it as the unsellable_events tile.

BEGIN;

-- ── 1. The When copy, rebuilt from event_dates ─────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_3281_when_snapshot_from_dates(
  p_event_id uuid,
  p_when_mode text,
  p_when jsonb,
  p_multi_dates jsonb,
  p_timezone text,
  p_rule jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_master record;
  v_when jsonb;
  v_multi jsonb;
  v_given jsonb := CASE WHEN jsonb_typeof(p_multi_dates) = 'array'
    THEN p_multi_dates ELSE '[]'::jsonb END;
BEGIN
  IF p_when_mode = 'recurring' THEN
    -- Recurring keeps exactly what issue #3313 stored: the saved anchor and rule.
    RETURN jsonb_build_object(
      'whenMode', 'recurring',
      'when', p_when,
      'multiDates', p_multi_dates,
      'recurrenceRule', p_rule
    );
  END IF;

  IF p_when_mode = 'multi_date' THEN
    -- One entry per row, in date order. A row keeps the saved entry that has
    -- its key (title/place overrides and any other field ride along); its
    -- date and times always come from the row.
    SELECT COALESCE(jsonb_agg(
             COALESCE(
               (SELECT g.value FROM jsonb_array_elements(v_given) g
                 WHERE d.occurrence_key IS NOT NULL AND g.value->>'id' = d.occurrence_key
                 LIMIT 1),
               jsonb_build_object('overrides', jsonb_build_object(
                 'title', NULL, 'description', NULL, 'venueName', NULL,
                 'address', NULL, 'onlineUrl', NULL)))
             || jsonb_build_object(
                  'id', COALESCE(d.occurrence_key, 'd_' || replace(d.id::text, '-', '')),
                  'date', to_char(d.start_at AT TIME ZONE d.timezone, 'YYYY-MM-DD'),
                  'startTime', to_char(d.start_at AT TIME ZONE d.timezone, 'HH24:MI'),
                  'endTime', to_char(d.end_at AT TIME ZONE d.timezone, 'HH24:MI'))
             ORDER BY d.start_at, d.id), '[]'::jsonb)
      INTO v_multi
      FROM public.event_dates d
     WHERE d.event_id = p_event_id;
    RETURN jsonb_build_object(
      'whenMode', 'multi_date',
      'when', COALESCE(CASE WHEN jsonb_typeof(p_when) = 'object' THEN p_when END, '{}'::jsonb)
              || jsonb_build_object('date', NULL, 'doorsOpen', NULL, 'endsAt', NULL,
                                    'timezone', p_timezone),
      'multiDates', v_multi,
      'recurrenceRule', NULL
    );
  END IF;

  -- Single: the master row is the date.
  SELECT d.start_at, d.end_at, d.timezone INTO v_master
    FROM public.event_dates d
   WHERE d.event_id = p_event_id
   ORDER BY d.is_master DESC, d.start_at, d.id
   LIMIT 1;
  v_when := COALESCE(CASE WHEN jsonb_typeof(p_when) = 'object' THEN p_when END, '{}'::jsonb)
    || jsonb_build_object('timezone', COALESCE(v_master.timezone, p_timezone));
  IF v_master.start_at IS NOT NULL THEN
    v_when := v_when || jsonb_build_object(
      'date', to_char(v_master.start_at AT TIME ZONE v_master.timezone, 'YYYY-MM-DD'),
      'doorsOpen', to_char(v_master.start_at AT TIME ZONE v_master.timezone, 'HH24:MI'),
      'endsAt', to_char(v_master.end_at AT TIME ZONE v_master.timezone, 'HH24:MI'));
  END IF;
  RETURN jsonb_build_object(
    'whenMode', 'single',
    'when', v_when,
    'multiDates', NULL,
    'recurrenceRule', NULL
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.issue_3281_when_snapshot_from_dates(uuid, text, jsonb, jsonb, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_3281_when_snapshot_from_dates(uuid, text, jsonb, jsonb, text, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.issue_3281_when_snapshot_from_dates(uuid, text, jsonb, jsonb, text, jsonb) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_when_snapshot_from_dates(uuid, text, jsonb, jsonb, text, jsonb) TO service_role;

-- ── 2. business_patch_event_when ───────────────────────────────────────────
-- Drift guard (as the earlier #3281 re-emits do): the body below is copied
-- from 20280228003281. If the database's body is no longer that one (a hotfix
-- after 8 Dec 2026), stop rather than silently overwrite it.
DO $drift_guard$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'public.business_patch_event_when(uuid,jsonb,text,integer)'::regprocedure)
     IS DISTINCT FROM 'ac8bb9a9628026b841cf0365fcf4a357' THEN
    RAISE EXCEPTION 'issue #3281 re-emit drift: public.business_patch_event_when(uuid,jsonb,text,integer) no longer matches its repository definition (20280228003281)';
  END IF;
END;
$drift_guard$;

CREATE OR REPLACE FUNCTION public.business_patch_event_when(p_event_id uuid, p_when_payload jsonb, p_reason text, p_client_revision integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid;
  v_event public.events%ROWTYPE;
  v_now timestamptz := now();
  v_trimmed_reason text;
  v_reason_len integer;
  v_when_mode text;
  v_old_when_mode text;
  v_when jsonb;
  v_multi_dates jsonb;
  v_date_iso text;
  v_doors text;
  v_ends text;
  v_timezone text;
  v_start timestamptz;
  v_end timestamptz;
  v_min_start timestamptz;
  v_date_entry jsonb;
  v_sold_count integer;
  v_old_recurrence jsonb;
  v_new_recurrence jsonb;
  v_old_master_dates date[];
  v_new_payload_dates date[];
  v_updated public.events%ROWTYPE;
  v_event_is_paid_online boolean; -- ORCH-1075: event currently online-paid?
  v_max_end timestamptz;          -- ORCH-1075: latest end_at after the patch
  -- #3285: reconcile state. Targets (t_*) are the payload occurrences; rows
  -- (e_*) are the event's existing event_dates, locked FOR UPDATE below.
  v_ack boolean;
  v_t_dates date[] := '{}'::date[];
  v_t_starts timestamptz[] := '{}'::timestamptz[];
  v_t_ends timestamptz[] := '{}'::timestamptz[];
  v_t_match uuid[] := '{}'::uuid[];
  v_n_t integer := 0;
  v_e_ids uuid[];
  v_e_keys text[]; -- issue #3281
  v_t_keys text[] := '{}'::text[]; -- issue #3281
  v_e_starts timestamptz[];
  v_e_ends timestamptz[];
  v_e_days date[];
  v_e_matched boolean[];
  v_n_e integer := 0;
  v_i integer;
  v_j integer;
  v_cand integer;
  v_cand_count integer;
  v_t_on_day integer;
  v_e_on_day integer;
  v_removed uuid[] := '{}'::uuid[];
  v_hold text;
  v_master_id uuid;
  -- issue #3313: a recurring event's targets are every date of its rule.
  v_rule jsonb;
  v_cover_through timestamptz;
  v_occ record;
  v_when_shape jsonb; -- issue #3281: the When copy rebuilt from event_dates
BEGIN
  -- 1. Authentication
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  -- 2. Fetch + lock the events row (concurrent edit/publish protection)
  SELECT *
  INTO v_event
  FROM public.events
  WHERE id = p_event_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;

  -- 3. Soft-delete guard
  IF v_event.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'event_deleted';
  END IF;

  -- 4. Status guard — only scheduled/live events are editable
  IF v_event.status NOT IN ('scheduled', 'live') THEN
    RAISE EXCEPTION 'event_not_editable_status';
  END IF;

  -- 5. Permission — event_manager+ for the brand
  IF public.biz_brand_effective_rank(v_event.brand_id, v_user_id)
       < public.biz_role_rank('event_manager'::text) THEN
    RAISE EXCEPTION 'insufficient_event_permission';
  END IF;

  -- #3285: lock the complete schedule before any guard reads it. A concurrent
  -- scan or mint takes FOR KEY SHARE on the date row it references, so it
  -- serialises behind this edit: the "held" check below cannot be raced by a
  -- success scan or a pass that commits between the check and the write.
  -- Mirrors business_unpublish_event_to_draft.
  PERFORM 1 FROM public.event_dates WHERE event_id = p_event_id ORDER BY id FOR UPDATE;


  -- 6. Reason validation (mirror publishedEventEditGuards.ts:26-32 — trim ∈ [10, 200])
  IF p_reason IS NULL THEN
    RAISE EXCEPTION 'missing_edit_reason';
  END IF;
  v_trimmed_reason := btrim(p_reason);
  IF length(v_trimmed_reason) = 0 THEN
    RAISE EXCEPTION 'missing_edit_reason';
  END IF;
  v_reason_len := length(v_trimmed_reason);
  IF v_reason_len < 10 OR v_reason_len > 200 THEN
    RAISE EXCEPTION 'invalid_edit_reason';
  END IF;

  -- 7. Client revision check (NO-OP — events.client_revision column does
  --    not exist yet; param reserved for future optimistic-concurrency
  --    extension. Service still passes the param per SPEC §4.8 contract.)
  IF p_client_revision IS NOT NULL THEN
    -- Future: SELECT client_revision FROM events WHERE id = p_event_id;
    -- and raise stale_client_revision on mismatch. Currently a no-op.
    NULL;
  END IF;

  -- 8. whenMode validation
  v_when_mode := COALESCE(NULLIF(p_when_payload->>'whenMode', ''), 'single');
  v_when := p_when_payload->'when';
  v_multi_dates := p_when_payload->'multiDates';
  v_timezone := COALESCE(NULLIF(p_when_payload->>'timezone', ''), v_event.timezone, 'UTC');

  IF v_when_mode NOT IN ('single', 'multi_date', 'recurring') THEN
    RAISE EXCEPTION 'event_date_required';
  END IF;

  -- 9. Buyer-protection (CONSERVATIVE) — block structural changes when sold>0
  SELECT count(*)::integer INTO v_sold_count
  FROM public.orders
  WHERE event_id = p_event_id
    AND payment_status IN ('paid', 'partial_refund');

  v_old_when_mode := CASE
    WHEN v_event.is_multi_date THEN 'multi_date'
    WHEN v_event.is_recurring THEN 'recurring'
    ELSE 'single'
  END;

  -- ORCH-1047 "Refund all & proceed": when the payload carries
  -- "acknowledgeSoldImpact": true (organiser chose to refund all buyers and
  -- change anyway), bypass every sold-ticket structural block below. Carried
  -- inside p_when_payload (not a new param) so this stays a CREATE OR REPLACE
  -- with no signature change / no DROP. Absent/false preserves the
  -- conservative refund-first behaviour for all other callers. The client only
  -- sets this true AFTER attempting to refund every order for the event.
  IF v_sold_count > 0 AND NOT COALESCE((p_when_payload->>'acknowledgeSoldImpact')::boolean, false) THEN
    -- Block whenMode change
    IF v_when_mode <> v_old_when_mode THEN
      RAISE EXCEPTION 'when_mode_drops_active_date';
    END IF;

    -- Block recurrenceRule structural change in recurring mode
    IF v_when_mode = 'recurring' THEN
      v_old_recurrence := v_event.recurrence_rules;
      v_new_recurrence := p_when_payload->'recurrenceRule';
      IF COALESCE(v_old_recurrence::text, '') <> COALESCE(v_new_recurrence::text, '') THEN
        RAISE EXCEPTION 'recurrence_drops_occurrence';
      END IF;
    END IF;

    -- Block multi-date structural removal OR single-mode date change
    IF v_when_mode = 'multi_date' THEN
      -- Compare existing event_dates dates with payload dates
      SELECT array_agg(DISTINCT (start_at AT TIME ZONE v_timezone)::date ORDER BY (start_at AT TIME ZONE v_timezone)::date)
      INTO v_old_master_dates
      FROM public.event_dates
      WHERE event_id = p_event_id;

      SELECT array_agg(DISTINCT (entry->>'date')::date ORDER BY (entry->>'date')::date)
      INTO v_new_payload_dates
      FROM jsonb_array_elements(v_multi_dates) entry
      WHERE NULLIF(entry->>'date', '') IS NOT NULL;

      -- Reject if any existing date is missing from new payload
      IF v_old_master_dates IS NOT NULL AND v_new_payload_dates IS NOT NULL THEN
        IF EXISTS (
          SELECT 1 FROM unnest(v_old_master_dates) AS d
          WHERE d <> ALL(v_new_payload_dates)
        ) THEN
          RAISE EXCEPTION 'multi_date_remove_with_sales';
        END IF;
      END IF;
    END IF;

    IF v_when_mode = 'single' THEN
      -- Reject date change in single mode with sold>0
      v_date_iso := NULLIF(v_when->>'date', '');
      IF v_date_iso IS NOT NULL THEN
        IF EXISTS (
          SELECT 1 FROM public.event_dates
          WHERE event_id = p_event_id
            AND is_master = true
            AND (start_at AT TIME ZONE v_timezone)::date <> v_date_iso::date
        ) THEN
          RAISE EXCEPTION 'multi_date_remove_with_sales';
        END IF;
        -- ORCH-1047 buyer protection: a TIME / timezone change (same calendar
        -- day) is just as material to a ticket holder as a date move — the
        -- event they paid for is moving — so it must also pass through the
        -- refund-first process rather than saving silently. Compute the
        -- proposed master start/end instant (mirror the §10 midnight-wrap) and
        -- reject if it differs from the current master row.
        v_doors := COALESCE(NULLIF(v_when->>'doorsOpen', ''), '00:00');
        v_ends := COALESCE(NULLIF(v_when->>'endsAt', ''), v_doors);
        v_start := (v_date_iso || ' ' || v_doors || ':00')::timestamp AT TIME ZONE v_timezone;
        v_end := (v_date_iso || ' ' || v_ends || ':00')::timestamp AT TIME ZONE v_timezone;
        IF v_end <= v_start THEN
          v_end := v_end + INTERVAL '1 day';
        END IF;
        IF EXISTS (
          SELECT 1 FROM public.event_dates
          WHERE event_id = p_event_id
            AND is_master = true
            AND (start_at <> v_start OR end_at <> v_end)
        ) THEN
          RAISE EXCEPTION 'schedule_change_with_sales';
        END IF;
      END IF;
    END IF;
  END IF;

  -- ═════════════════════════════════════════════════════════════════════════
  -- 10. #3285 — RECONCILE event_dates IN PLACE. NEVER DELETE-AND-REINSERT.
  --
  -- The previous body ran `DELETE` over every row for the event and
  -- re-inserted them with new ids. Three things point at those ids:
  -- ticket_event_dates (the days a pass admits), orders.event_date_id (the
  -- payout anchor) and scan_events.event_date_id (the admitting day, which is
  -- what de-duplicates a multi-day pass at the door). Adding a day or
  -- retiming one passed the old guard, so every sold pass silently became an
  -- any-day pass, every anchor went NULL, and every in-flight checkout was
  -- revoked, on a save that changed nothing a guest holds.
  --
  -- An occurrence is now matched to its existing row and updated in place:
  --   P1 same start instant (exactly one candidate);
  --   P2 same local calendar day, row day in the row's own stored zone,
  --      when exactly one unmatched target and one unmatched row share it;
  --   P3 single/recurring only: the one occurrence is the same occurrence
  --      even when its date moves.
  -- A multi-date day is NEVER matched across dates: Friday -> Saturday is
  -- remove Friday + add Saturday, so a Friday pass cannot become a Saturday
  -- pass. A day with unmatched targets AND unmatched rows after P2 is
  -- ambiguous (e.g. two same-day sessions both retimed).
  -- ═════════════════════════════════════════════════════════════════════════
  v_ack := COALESCE((p_when_payload->>'acknowledgeSoldImpact')::boolean, false);

  -- 10.1 Build and validate the targets (same codes, same order as before).
  IF v_when_mode IN ('single', 'recurring') THEN
    v_date_iso := NULLIF(v_when->>'date', '');
    IF v_date_iso IS NULL THEN
      RAISE EXCEPTION 'event_date_required';
    END IF;
    v_doors := COALESCE(NULLIF(v_when->>'doorsOpen', ''), '00:00');
    v_ends := COALESCE(NULLIF(v_when->>'endsAt', ''), v_doors);
    v_start := (v_date_iso || ' ' || v_doors || ':00')::timestamp AT TIME ZONE v_timezone;
    v_end := (v_date_iso || ' ' || v_ends || ':00')::timestamp AT TIME ZONE v_timezone;
    -- Midnight wrap — IDENTICAL to business_publish_event_draft:292-294
    IF v_end <= v_start THEN
      v_end := v_end + INTERVAL '1 day';
    END IF;
    -- Zero-duration rejection (defensive — wizard should prevent this client-side)
    IF v_end = v_start THEN
      RAISE EXCEPTION 'event_end_must_differ_from_start';
    END IF;
    -- issue #3313 — A RECURRING EVENT'S TARGETS ARE EVERY DATE OF ITS RULE.
    -- #3285 built ONE target here for recurring, so the in-place reconcile
    -- below would have deleted every other date nothing held. The rule is the
    -- one the organiser just saved, else the stored one. The window is every
    -- date since the anchor that has already started, up to 52 upcoming dates,
    -- and — when the rule is unchanged — every date the top-up has already
    -- added, so an unchanged save matches every existing row and writes
    -- nothing. No rule at all keeps the single #3285 target.
    IF v_when_mode = 'recurring' THEN
      v_rule := CASE
        WHEN jsonb_typeof(p_when_payload->'recurrenceRule') = 'object'
          THEN p_when_payload->'recurrenceRule'
        WHEN jsonb_typeof(v_event.recurrence_rules) = 'object'
          THEN v_event.recurrence_rules
        ELSE NULL
      END;
    END IF;
    IF v_rule IS NULL THEN
      v_t_dates := ARRAY[v_date_iso::date];
      v_t_starts := ARRAY[v_start];
      v_t_ends := ARRAY[v_end];
    ELSE
      IF v_rule IS NOT DISTINCT FROM v_event.recurrence_rules THEN
        SELECT max(ed.start_at) INTO v_cover_through
          FROM public.event_dates ed
         WHERE ed.event_id = p_event_id;
      END IF;
      FOR v_occ IN
        SELECT o.start_at, o.end_at
          FROM public.issue_3313_recurrence_occurrences(
                 v_start, v_end, v_rule, v_timezone, v_now, 52, v_cover_through
               ) o
         ORDER BY o.occurrence_index
      LOOP
        v_t_dates := v_t_dates || (v_occ.start_at AT TIME ZONE v_timezone)::date;
        v_t_starts := v_t_starts || v_occ.start_at;
        v_t_ends := v_t_ends || v_occ.end_at;
      END LOOP;
    END IF;

  ELSIF v_when_mode = 'multi_date' THEN
    IF v_multi_dates IS NULL
      OR jsonb_typeof(v_multi_dates) IS DISTINCT FROM 'array'
      OR jsonb_array_length(v_multi_dates) = 0
    THEN
      RAISE EXCEPTION 'event_date_required';
    END IF;

    SELECT min(
      (entry->>'date' || ' ' || COALESCE(NULLIF(entry->>'startTime', ''), '00:00') || ':00')::timestamp AT TIME ZONE v_timezone
    )
    INTO v_min_start
    FROM jsonb_array_elements(v_multi_dates) entry
    WHERE NULLIF(entry->>'date', '') IS NOT NULL;

    IF v_min_start IS NULL THEN
      RAISE EXCEPTION 'event_date_required';
    END IF;

    FOR v_date_entry IN SELECT value FROM jsonb_array_elements(v_multi_dates)
    LOOP
      v_date_iso := NULLIF(v_date_entry->>'date', '');
      IF v_date_iso IS NULL THEN
        RAISE EXCEPTION 'event_date_required';
      END IF;
      v_doors := COALESCE(NULLIF(v_date_entry->>'startTime', ''), '00:00');
      v_ends := COALESCE(NULLIF(v_date_entry->>'endTime', ''), v_doors);
      v_start := (v_date_iso || ' ' || v_doors || ':00')::timestamp AT TIME ZONE v_timezone;
      v_end := (v_date_iso || ' ' || v_ends || ':00')::timestamp AT TIME ZONE v_timezone;
      -- Per-entry midnight wrap — IDENTICAL to business_publish_event_draft:327-329
      IF v_end <= v_start THEN
        v_end := v_end + INTERVAL '1 day';
      END IF;
      IF v_end = v_start THEN
        RAISE EXCEPTION 'event_end_must_differ_from_start';
      END IF;
      -- Two occurrences starting at the same instant cannot be told apart, so
      -- they cannot be matched. The wizard already refuses duplicate
      -- date+startTime; this is the server's own refusal.
      IF v_start = ANY (v_t_starts) THEN
        RAISE EXCEPTION 'event_date_duplicate';
      END IF;
      v_t_dates := v_t_dates || v_date_iso::date;
      v_t_starts := v_t_starts || v_start;
      v_t_ends := v_t_ends || v_end;
      v_t_keys := v_t_keys || NULLIF(v_date_entry->>'id', '');
    END LOOP;
  END IF;

  v_n_t := COALESCE(array_length(v_t_starts, 1), 0);
  v_t_match := array_fill(NULL::uuid, ARRAY[v_n_t]);

  -- 10.2 The existing rows (already locked).
  SELECT COALESCE(array_agg(ed.id ORDER BY ed.start_at, ed.id), '{}'::uuid[]),
         COALESCE(array_agg(ed.start_at ORDER BY ed.start_at, ed.id), '{}'::timestamptz[]),
         COALESCE(array_agg(ed.end_at ORDER BY ed.start_at, ed.id), '{}'::timestamptz[]),
         COALESCE(array_agg((ed.start_at AT TIME ZONE ed.timezone)::date ORDER BY ed.start_at, ed.id), '{}'::date[]),
         COALESCE(array_agg(ed.occurrence_key ORDER BY ed.start_at, ed.id), '{}'::text[])
    INTO v_e_ids, v_e_starts, v_e_ends, v_e_days, v_e_keys
    FROM public.event_dates ed
   WHERE ed.event_id = p_event_id;
  v_n_e := COALESCE(array_length(v_e_ids, 1), 0);
  v_e_matched := array_fill(false, ARRAY[v_n_e]);

  -- 10.3 P0, issue #3281 — a keyed date is that date, so a retime beside a new
  -- date at the old time cannot swap their rows. Still never across local days.
  FOR v_i IN 1 .. v_n_t LOOP
    FOR v_j IN 1 .. v_n_e LOOP
      IF NOT v_e_matched[v_j] AND v_t_match[v_i] IS NULL
         AND v_e_keys[v_j] = v_t_keys[v_i]
         AND v_e_days[v_j] = v_t_dates[v_i] THEN
        v_t_match[v_i] := v_e_ids[v_j];
        v_e_matched[v_j] := true;
      END IF;
    END LOOP;
  END LOOP;

  -- 10.3 P1 — same start instant.
  FOR v_i IN 1 .. v_n_t LOOP
    CONTINUE WHEN v_t_match[v_i] IS NOT NULL;
    v_cand := NULL;
    v_cand_count := 0;
    FOR v_j IN 1 .. v_n_e LOOP
      IF NOT v_e_matched[v_j] AND v_e_starts[v_j] = v_t_starts[v_i] THEN
        v_cand := v_j;
        v_cand_count := v_cand_count + 1;
      END IF;
    END LOOP;
    IF v_cand_count = 1 THEN
      v_t_match[v_i] := v_e_ids[v_cand];
      v_e_matched[v_cand] := true;
    END IF;
  END LOOP;

  -- 10.3 P2 — same local calendar day, only when it is 1:1.
  FOR v_i IN 1 .. v_n_t LOOP
    CONTINUE WHEN v_t_match[v_i] IS NOT NULL;
    v_t_on_day := 0;
    FOR v_j IN 1 .. v_n_t LOOP
      IF v_t_match[v_j] IS NULL AND v_t_dates[v_j] = v_t_dates[v_i] THEN
        v_t_on_day := v_t_on_day + 1;
      END IF;
    END LOOP;
    v_e_on_day := 0;
    v_cand := NULL;
    FOR v_j IN 1 .. v_n_e LOOP
      IF NOT v_e_matched[v_j] AND v_e_days[v_j] = v_t_dates[v_i] THEN
        v_e_on_day := v_e_on_day + 1;
        v_cand := v_j;
      END IF;
    END LOOP;
    IF v_t_on_day = 1 AND v_e_on_day = 1 THEN
      v_t_match[v_i] := v_e_ids[v_cand];
      v_e_matched[v_cand] := true;
    END IF;
  END LOOP;

  -- 10.3 P3 — a single/recurring event's one occurrence is the same
  -- occurrence when its date moves.
  IF v_when_mode IN ('single', 'recurring') AND v_n_t = 1 AND v_t_match[1] IS NULL THEN
    v_e_on_day := 0;
    v_cand := NULL;
    FOR v_j IN 1 .. v_n_e LOOP
      IF NOT v_e_matched[v_j] THEN
        v_e_on_day := v_e_on_day + 1;
        v_cand := v_j;
      END IF;
    END LOOP;
    IF v_e_on_day = 1 THEN
      v_t_match[1] := v_e_ids[v_cand];
      v_e_matched[v_cand] := true;
    END IF;
  END IF;

  -- 10.4 Removed = every existing row nothing matched.
  FOR v_j IN 1 .. v_n_e LOOP
    IF NOT v_e_matched[v_j] THEN
      v_removed := v_removed || v_e_ids[v_j];
    END IF;
  END LOOP;

  -- 10.5a The multi-date twin of ORCH-1047's single-date rule. With sales and
  -- no "Refund all & proceed", guests who bought a day must not find it moved
  -- or gone. Adding a day is allowed: no holder's day changes.
  -- issue #3313 — recurring joins multi_date: with sales, a guest's night must
  -- not move or disappear without "Refund all & proceed".
  IF v_sold_count > 0 AND NOT v_ack AND v_when_mode IN ('multi_date', 'recurring') THEN
    -- A day removed outright: its local day has no unmatched target.
    FOR v_j IN 1 .. v_n_e LOOP
      CONTINUE WHEN v_e_matched[v_j];
      v_t_on_day := 0;
      FOR v_i IN 1 .. v_n_t LOOP
        IF v_t_match[v_i] IS NULL AND v_t_dates[v_i] = v_e_days[v_j] THEN
          v_t_on_day := v_t_on_day + 1;
        END IF;
      END LOOP;
      IF v_t_on_day = 0 THEN
        RAISE EXCEPTION 'multi_date_remove_with_sales';
      END IF;
    END LOOP;
    -- A matched day whose start or end moved.
    FOR v_i IN 1 .. v_n_t LOOP
      CONTINUE WHEN v_t_match[v_i] IS NULL;
      FOR v_j IN 1 .. v_n_e LOOP
        IF v_e_ids[v_j] = v_t_match[v_i]
           AND (v_e_starts[v_j], v_e_ends[v_j]) IS DISTINCT FROM (v_t_starts[v_i], v_t_ends[v_i]) THEN
          RAISE EXCEPTION 'schedule_change_with_sales';
        END IF;
      END LOOP;
    END LOOP;
    -- Anything still unmatched shares its day with an unmatched target: an
    -- ambiguous same-day change, which is a schedule change.
    IF COALESCE(array_length(v_removed, 1), 0) > 0 THEN
      RAISE EXCEPTION 'schedule_change_with_sales';
    END IF;
  END IF;

  -- 10.5b ALWAYS, including "Refund all & proceed" and sold_count = 0: an
  -- occurrence that something still holds is never deleted.
  FOR v_j IN 1 .. v_n_e LOOP
    CONTINUE WHEN v_e_matched[v_j];
    v_hold := public.issue_3285_event_date_hold_reason(v_e_ids[v_j]);
    CONTINUE WHEN v_hold IS NULL;
    v_t_on_day := 0;
    FOR v_i IN 1 .. v_n_t LOOP
      IF v_t_match[v_i] IS NULL AND v_t_dates[v_i] = v_e_days[v_j] THEN
        v_t_on_day := v_t_on_day + 1;
      END IF;
    END LOOP;
    IF v_t_on_day > 0 THEN
      RAISE EXCEPTION 'event_date_match_ambiguous'
        USING DETAIL = format('issue #3285: occurrence %s is held (%s) and its day cannot be matched to exactly one new time', v_e_ids[v_j], v_hold);
    END IF;
    RAISE EXCEPTION 'multi_date_remove_with_sales'
      USING DETAIL = format('issue #3285: occurrence %s is held (%s)', v_e_ids[v_j], v_hold);
  END LOOP;

  -- 10.6 Writes. Only rows whose values actually change are touched, so the
  -- #1930 revocation trigger and the #1777 reach trigger fire on real changes
  -- only.
  IF COALESCE(array_length(v_removed, 1), 0) > 0 THEN
    -- W1 Dead entitlements only (void/refunded passes) for days being removed.
    -- A live one cannot reach here (10.5b); if one ever did, the RESTRICT FK
    -- refuses the delete below instead of orphaning it.
    DELETE FROM public.ticket_event_dates ted
     USING public.tickets t
     WHERE t.id = ted.ticket_id
       AND ted.event_date_id = ANY (v_removed)
       AND t.status NOT IN ('valid', 'used', 'transferred', 'refund_pending');
    -- W2
    DELETE FROM public.event_dates WHERE id = ANY (v_removed);
  END IF;

  -- W3 Retime matched rows in place. The id — and everything pointing at it —
  -- survives.
  FOR v_i IN 1 .. v_n_t LOOP
    CONTINUE WHEN v_t_match[v_i] IS NULL;
    UPDATE public.event_dates
       SET start_at = v_t_starts[v_i],
           end_at = v_t_ends[v_i]
     WHERE id = v_t_match[v_i]
       AND (start_at, end_at) IS DISTINCT FROM (v_t_starts[v_i], v_t_ends[v_i]);
  END LOOP;

  -- W4 Zone relabel.
  UPDATE public.event_dates
     SET timezone = v_timezone
   WHERE event_id = p_event_id
     AND timezone IS DISTINCT FROM v_timezone;

  -- W5 Genuinely new occurrences.
  FOR v_i IN 1 .. v_n_t LOOP
    CONTINUE WHEN v_t_match[v_i] IS NOT NULL;
    INSERT INTO public.event_dates (event_id, start_at, end_at, timezone, is_master)
    VALUES (p_event_id, v_t_starts[v_i], v_t_ends[v_i], v_timezone, false);
  END LOOP;

  -- W6 Exactly one master = the earliest occurrence. Clear before set:
  -- event_dates_master_unique is a non-deferrable partial unique index.
  SELECT ed.id INTO v_master_id
    FROM public.event_dates ed
   WHERE ed.event_id = p_event_id
   ORDER BY ed.start_at, ed.id
   LIMIT 1;
  UPDATE public.event_dates
     SET is_master = false
   WHERE event_id = p_event_id
     AND is_master
     AND id <> v_master_id;
  UPDATE public.event_dates
     SET is_master = true
   WHERE id = v_master_id
     AND NOT is_master;


  -- issue #3281 many-dates — per-date title/place are owned by
  -- business_set_event_date_override (Host Dates). When-save must NOT write
  -- them: CreatorStep2When always initializes a blank `overrides` object, and
  -- theme.business_event.multiDates can be stale relative to event_dates after
  -- a Dates-screen edit. Schedule-only When patches therefore leave overrides alone.

  -- ORCH-1075 paid-publish integrity guard (event-edit family — Guard B only).
  -- business_patch_event_when patches WHEN (dates) only; it never writes
  -- price_cents / available_online, so a free<->paid transition is impossible
  -- here and Guard A (Stripe readiness) is N/A. But editing dates CAN push an
  -- already-PAID online event onto a past date, so reject that. FREE events and
  -- in-person-only paid events are exempt (paid-only, mirrors checkout).
  --   Stripe charges_enabled: https://docs.stripe.com/api/accounts/object
  v_event_is_paid_online := EXISTS (
    SELECT 1 FROM public.ticket_types t
     WHERE t.event_id = p_event_id
       AND t.deleted_at IS NULL
       AND t.available_online = true
       AND t.price_cents > 0
  );
  IF v_event_is_paid_online THEN
    SELECT max(ed.end_at) INTO v_max_end
      FROM public.event_dates ed
     WHERE ed.event_id = p_event_id;
    IF v_max_end IS NULL OR v_max_end <= v_now THEN
      RAISE EXCEPTION 'offering_date_past';
    END IF;
  END IF;

  -- issue #3281 — dates keep their stable key, and a ticket never keeps a
  -- removed date in its day list. Emptying a list is refused, never widened.
  PERFORM public.issue_3281_sync_occurrence_keys(
    p_event_id, CASE WHEN v_when_mode = 'multi_date' THEN v_multi_dates ELSE NULL END
  );

  PERFORM public.issue_3281_strip_removed_days(p_event_id);

  -- 11. Update events row (timezone may have changed; updated_at bump)
  -- issue #3313 stored the When shape only when a save involved recurring.
  -- issue #3281 (one-day-left events): EVERY live When-save now stores it. A
  -- multi-date event cut to one day, or switched to a single date, kept
  -- is_multi_date and a two-day theme.business_event copy, so the public page
  -- and Explorer asked buyers to pick days that did not exist and Host's
  -- editor re-offered the deleted day. The mode flags come from the saved
  -- mode; the organiser's copy is rebuilt from the event_dates rows this save
  -- just wrote (issue_3281_when_snapshot_from_dates), so it cannot drift.
  v_when_shape := public.issue_3281_when_snapshot_from_dates(
    p_event_id, v_when_mode, v_when, v_multi_dates, v_timezone,
    CASE WHEN v_when_mode = 'recurring' THEN v_rule ELSE NULL END
  );
  UPDATE public.events
  SET
    timezone = v_timezone,
    is_recurring = v_when_mode = 'recurring',
    is_multi_date = v_when_mode = 'multi_date',
    recurrence_rules = CASE WHEN v_when_mode = 'recurring' THEN v_rule ELSE NULL END,
    theme = COALESCE(theme, '{}'::jsonb) || jsonb_build_object(
      'business_event',
      CASE WHEN jsonb_typeof(theme->'business_event') = 'object'
        THEN theme->'business_event' ELSE '{}'::jsonb END
      || v_when_shape),
    updated_at = v_now
  WHERE id = p_event_id
    AND status IN ('scheduled', 'live')
    AND deleted_at IS NULL
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_editable_race';
  END IF;

  -- 12. Return canonical shape (mirror business_patch_event_taxonomy)
  RETURN jsonb_build_object(
    'event', to_jsonb(v_updated),
    'when_mode', v_when_mode,
    'sold_count', v_sold_count,
    'updated_at', v_now
  );
END;
$function$;

-- ── 3. Repair: on-sale events marked multi-date with one date left ──────────
CREATE OR REPLACE FUNCTION public.issue_3281_repair_one_date_multi_events()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_count integer;
BEGIN
  WITH target AS (
    SELECT e.id, d.start_at, d.end_at, d.timezone
      FROM public.events e
      JOIN public.event_dates d ON d.event_id = e.id
     WHERE e.deleted_at IS NULL
       AND e.event_type = 'event'
       AND e.status IN ('scheduled', 'live')
       AND e.is_multi_date
       AND NOT COALESCE(e.is_recurring, false)
       AND d.status = 'active'
       AND (SELECT count(*) FROM public.event_dates x WHERE x.event_id = e.id) = 1
  ), repaired AS (
    UPDATE public.events e
       SET is_multi_date = false,
           theme = COALESCE(e.theme, '{}'::jsonb) || jsonb_build_object(
             'business_event',
             CASE WHEN jsonb_typeof(e.theme->'business_event') = 'object'
               THEN e.theme->'business_event' ELSE '{}'::jsonb END
             || jsonb_build_object(
                  'whenMode', 'single',
                  'when', COALESCE(CASE WHEN jsonb_typeof(e.theme #> '{business_event,when}') = 'object'
                                     THEN e.theme #> '{business_event,when}' END, '{}'::jsonb)
                          || jsonb_build_object(
                               'date', to_char(t.start_at AT TIME ZONE t.timezone, 'YYYY-MM-DD'),
                               'doorsOpen', to_char(t.start_at AT TIME ZONE t.timezone, 'HH24:MI'),
                               'endsAt', to_char(t.end_at AT TIME ZONE t.timezone, 'HH24:MI'),
                               'timezone', t.timezone),
                  'multiDates', NULL))
      FROM target t
     WHERE e.id = t.id
    RETURNING e.id
  )
  SELECT count(*)::integer INTO v_count FROM repaired;
  RETURN v_count;
END;
$fn$;

REVOKE ALL ON FUNCTION public.issue_3281_repair_one_date_multi_events() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_3281_repair_one_date_multi_events() FROM anon;
REVOKE ALL ON FUNCTION public.issue_3281_repair_one_date_multi_events() FROM authenticated;
REVOKE ALL ON FUNCTION public.issue_3281_repair_one_date_multi_events() FROM service_role;

DO $repair$
BEGIN
  RAISE NOTICE 'issue #3281: % on-sale event(s) with one date left set to single-date',
    public.issue_3281_repair_one_date_multi_events();
END
$repair$;

-- ── 4. The watch: on-sale events buyers can't buy ──────────────────────────
CREATE OR REPLACE FUNCTION public.ops_unsellable_published_events()
RETURNS TABLE (
  event_id uuid,
  title text,
  brand_id uuid,
  reason text,
  live_dates integer,
  date_rows integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
  WITH on_sale AS (
    -- Published, not ended: some date still to come, or no date row at all.
    SELECT e.id, e.title, e.brand_id,
           COALESCE(e.is_multi_date, false) AS multi,
           COALESCE(e.is_recurring, false) AS recurring,
           CASE WHEN jsonb_typeof(e.theme->'business_event') = 'object'
             THEN e.theme->'business_event' END AS copy
      FROM public.events e
     WHERE e.deleted_at IS NULL
       AND e.event_type = 'event'
       AND e.status IN ('scheduled', 'live')
       AND (EXISTS (SELECT 1 FROM public.event_dates d
                     WHERE d.event_id = e.id AND d.end_at > now())
            OR NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id))
  ), counted AS (
    SELECT o.*,
           (SELECT count(*)::integer FROM public.event_dates d
             WHERE d.event_id = o.id AND d.status = 'active') AS live_n,
           (SELECT count(*)::integer FROM public.event_dates d
             WHERE d.event_id = o.id) AS all_n
      FROM on_sale o
  )
  SELECT c.id, c.title, c.brand_id, r.reason, c.live_n, c.all_n
    FROM counted c
   CROSS JOIN LATERAL (VALUES
     -- Matches what the fixed page and Explorer refuse (issue #3281 rework):
     -- one live date sells, even beside cancelled ones, so it is not listed.
     (CASE WHEN c.live_n = 0 THEN 'no_live_dates' END),
     (CASE WHEN NOT c.multi AND NOT c.recurring AND c.live_n > 1 THEN 'single_date_several_dates' END),
     (CASE WHEN c.copy->>'whenMode' IS NOT NULL
             AND c.copy->>'whenMode' IS DISTINCT FROM
                 CASE WHEN c.multi THEN 'multi_date' WHEN c.recurring THEN 'recurring' ELSE 'single' END
           THEN 'copy_mode_differs' END)
   ) AS r(reason)
   WHERE r.reason IS NOT NULL
   ORDER BY c.title, c.id, r.reason;
$fn$;

COMMENT ON FUNCTION public.ops_unsellable_published_events() IS
  'issue #3281 — read-only: on-sale events buyers cannot buy now (no live date, a one-day event with several live dates) or whose saved date mode disagrees with its columns. Read hourly by api-health-probe (unsellable_events tile). service_role only.';

REVOKE ALL ON FUNCTION public.ops_unsellable_published_events() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ops_unsellable_published_events() FROM anon;
REVOKE ALL ON FUNCTION public.ops_unsellable_published_events() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.ops_unsellable_published_events() TO service_role;

-- The Admin API Health tile. Category `platform` already exists, so
-- admin_get_api_health picks it up. Both rows are seeded: the probe's alert
-- state machine skips a service with no state row (issue #1647's lesson).
INSERT INTO public.api_health_services
  (service_key, display_name, category, sort_order, monitoring_class, depletion_signal)
VALUES
  ('unsellable_events', 'Events buyers can''t buy', 'platform', 75, 'E', '{}'::jsonb)
ON CONFLICT (service_key) DO UPDATE
  SET display_name     = EXCLUDED.display_name,
      category         = EXCLUDED.category,
      monitoring_class = EXCLUDED.monitoring_class;

INSERT INTO public.api_health_alert_state
  (service_key, current_state, consecutive_failures, last_balance_state, updated_at)
VALUES
  ('unsellable_events', 'ok', 0, 'unknown', now())
ON CONFLICT (service_key) DO NOTHING;

COMMIT;
