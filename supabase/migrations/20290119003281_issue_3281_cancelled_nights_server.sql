-- Issue #3281 — the server stops leading with a cancelled night.
--
-- A multi-date event whose night is cancelled (business_cancel_event_date)
-- kept that night in two server answers buyers see:
--
-- 1. The organiser's When copy (events.theme.business_event.multiDates) had no
--    cancelled marks, because issue_3281_when_snapshot_from_dates rebuilt it
--    without the row's status and the cancel never touched it. The web brand
--    page (/b/<brand>) reads that copy, so a cancelled first night still led
--    the card. Its reader already skips `cancelled: true` entries
--    (eventDateDisplay.ts), so marking the copy is the whole fix:
--      - issue_3281_when_snapshot_from_dates: a cancelled row's entry carries
--        `"cancelled": true`; no other entry carries the key, and a flag sent
--        back by a client on a multi-date save never survives (Host's type is
--        `cancelled?: true`). A recurring copy is the client's rule list and
--        is stored as sent, as before; Host strips the flag before sending.
--      - issue_3281_sync_cancelled_flags(): new, internal. Re-marks the copy
--        from the rows, writing only when something changed. Only a
--        multi_date copy is touched; entries are never added or dropped.
--        issue_3281_copy_entry_is_date() (new, internal) matches an entry to
--        its row: by key or d_<id>, or, for a row with no key, by start.
--      - business_cancel_event_date: calls it after the cancel.
--      - issue_3281_backfill_cancelled_flags(): new, internal, run once below,
--        so events cancelled before this migration are marked too. It locks
--        each event (ordered by id) before writing, as the cancel does, and
--        reports (WARNING) any cancelled night it has no copy entry to mark.
-- 2. issue_3426_offering_schedule, which puts an offering in the brand page's
--    Happening now / Upcoming / Past sections (and Explorer's Happening now),
--    counted cancelled rows: a cancelled night in progress read "happening
--    now" and a cancelled next night set the upcoming start. It now decides on
--    the nights that are not cancelled. Rows that are all cancelled give no
--    section (no stored publish-time date stands in for them).
--
-- Not changed, on purpose: event_dates.is_master (and so master_start_at)
-- stays the earliest row. Moving it off a cancelled night changes the Mingla
-- Sites date strips, which leave the master row out (#3381 lane), and the
-- recurring and experience editors that read the master as their anchor. That
-- is its own change.
--
-- Every re-emitted body is its latest earlier definition plus the hunks in
-- supabase/migrations/__tests__/issue_3281_cancelled_nights_reemit_hunks.ts.
-- Invariant I-3281-CANCELLED-NIGHTS-SERVER is declared beside its enforcing
-- test, supabase/migrations/__tests__/issue_3281_cancelled_nights_server.implementor.pg17.test.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Drift guard: every function below is re-emitted in full, so refuse to run if
-- a live body differs from its latest repository definition (a hotfix would
-- otherwise be overwritten silently).
DO $drift$
DECLARE
  r record;
  v_md5 text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.issue_3281_when_snapshot_from_dates(uuid,text,jsonb,jsonb,text,jsonb)', '557678c1eddff820b00cbfb59120f726'),
      ('public.issue_3426_offering_schedule(uuid,text,jsonb)', 'a184b0259dbcbeb5a8dfcaa8f1933375'),
      ('public.business_cancel_event_date(uuid,uuid,text,boolean)', '4a48b5b92bd9cf866efe42ca1e463224')
    ) AS v(sig, expected_md5)
  LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = r.sig::regprocedure;
    IF v_md5 IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 cancelled nights drift: % expected %, got %',
        r.sig, r.expected_md5, v_md5;
    END IF;
  END LOOP;
END;
$drift$;

-- ── 1. Re-mark the organiser's When copy from the rows ─────────────────────
-- Is this copy entry that date row? The id the snapshot writes is the row's
-- occurrence_key, or d_<row id> for a row without one. A row still without a
-- key (published before keys existed) is matched the way
-- issue_3281_sync_occurrence_keys matches it: the entry's local date and start
-- time, in the row's zone, equal the row's start (compared as text, so a
-- malformed date in the copy never raises inside a cancel).
CREATE FUNCTION public.issue_3281_copy_entry_is_date(
  p_entry jsonb, p_key text, p_date_id uuid, p_start_at timestamptz, p_timezone text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $fn$
  SELECT jsonb_typeof(p_entry) = 'object'
     AND (p_entry->>'id' = COALESCE(p_key, 'd_' || replace(p_date_id::text, '-', ''))
          OR (p_key IS NULL
              AND to_char(p_start_at AT TIME ZONE p_timezone, 'YYYY-MM-DD') = p_entry->>'date'
              AND to_char(p_start_at AT TIME ZONE p_timezone, 'HH24:MI:SS')
                  = COALESCE(NULLIF(p_entry->>'startTime', ''), '00:00') || ':00'));
$fn$;

CREATE FUNCTION public.issue_3281_sync_cancelled_flags(p_event_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_copy jsonb;
  v_marked jsonb;
BEGIN
  SELECT e.theme #> '{business_event,multiDates}'
    INTO v_copy
    FROM public.events e
   WHERE e.id = p_event_id
     AND e.theme #>> '{business_event,whenMode}' = 'multi_date';
  IF NOT FOUND OR jsonb_typeof(v_copy) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;

  -- Same entries, same order; each object entry loses any old flag and gets
  -- `cancelled: true` only when its row is cancelled.
  SELECT COALESCE(jsonb_agg(
           CASE WHEN jsonb_typeof(m.value) = 'object' THEN
             (m.value - 'cancelled')
             || CASE WHEN EXISTS (
                  SELECT 1 FROM public.event_dates d
                   WHERE d.event_id = p_event_id
                     AND d.status = 'cancelled'
                     AND public.issue_3281_copy_entry_is_date(m.value, d.occurrence_key, d.id, d.start_at, d.timezone))
                THEN jsonb_build_object('cancelled', true) ELSE '{}'::jsonb END
           ELSE m.value END
           ORDER BY m.n), '[]'::jsonb)
    INTO v_marked
    FROM jsonb_array_elements(v_copy) WITH ORDINALITY m(value, n);

  IF v_marked = v_copy THEN
    RETURN false;
  END IF;
  UPDATE public.events
     SET theme = jsonb_set(theme, '{business_event,multiDates}', v_marked)
   WHERE id = p_event_id;
  RETURN true;
END;
$fn$;

-- ── 2. The When copy rebuilt from the rows carries the marks ───────────────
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
               (SELECT g.value - 'cancelled' FROM jsonb_array_elements(v_given) g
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
             -- issue #3281: readers of this copy (the web brand page) skip a
             -- cancelled night. Host's type is `cancelled?: true`.
             || CASE WHEN d.status = 'cancelled'
                     THEN jsonb_build_object('cancelled', true) ELSE '{}'::jsonb END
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

-- ── 3. Brand page sections decide on the nights that are not cancelled ─────
CREATE OR REPLACE FUNCTION public.issue_3426_offering_schedule(
  p_event_id uuid,
  p_event_type text,
  p_theme jsonb
)
RETURNS TABLE (
  section text,
  start_at timestamptz,
  end_at timestamptz
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  WITH all_rows AS (
    SELECT d.start_at, d.end_at, d.status
    FROM public.event_dates d
    WHERE d.event_id = p_event_id
  ),
  -- issue #3281: a cancelled night is never happening now, never the next
  -- night and never the last one.
  occurrences AS (
    SELECT r.start_at AS o_start, r.end_at AS o_end
    FROM all_rows r
    WHERE r.status IS DISTINCT FROM 'cancelled'
  ),
  shape AS (
    SELECT
      count(*) AS n_total,
      count(*) FILTER (
        WHERE o.o_start IS NULL OR o.o_end IS NULL OR o.o_end <= o.o_start
      ) AS n_invalid,
      COALESCE(bool_or(o.o_start <= now() AND o.o_end > now()), false) AS any_running,
      COALESCE(bool_or(o.o_start > now()), false) AS any_future
    FROM occurrences o
  ),
  stored AS (
    -- Experiences published before their dates were materialised carry only this
    -- publish-time field. Parsed defensively: a malformed value is ignored rather
    -- than raising and taking the whole brand feed down with it.
    SELECT CASE
      WHEN p_event_type = 'experience'
       AND jsonb_typeof(p_theme) = 'object'
       AND (p_theme #>> '{experience_meta,next_occurrence_at}')
             ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}'
      THEN (p_theme #>> '{experience_meta,next_occurrence_at}')::timestamptz
    END AS stored_next
  ),
  placed AS (
    SELECT
      CASE
        WHEN s.n_total > 0 AND s.n_invalid = 0 AND s.any_running THEN 'happening_now'
        WHEN s.n_total > 0 AND s.n_invalid = 0 AND s.any_future THEN 'upcoming'
        WHEN s.n_total > 0 AND s.n_invalid = 0 THEN 'past'
        -- issue #3281: an experience whose dates are all cancelled does not
        -- fall back to its publish-time next date.
        WHEN s.n_total = 0 AND st.stored_next > now()
         AND NOT EXISTS (SELECT 1 FROM all_rows) THEN 'upcoming'
      END AS section,
      st.stored_next
    FROM shape s
    CROSS JOIN stored st
  )
  SELECT
    p.section,
    CASE p.section
      WHEN 'happening_now' THEN (
        SELECT min(o.o_start) FROM occurrences o
         WHERE o.o_start <= now() AND o.o_end > now()
      )
      WHEN 'upcoming' THEN COALESCE(
        (SELECT min(o.o_start) FROM occurrences o WHERE o.o_start > now()),
        p.stored_next
      )
      WHEN 'past' THEN (SELECT max(o.o_start) FROM occurrences o)
    END AS start_at,
    CASE p.section
      WHEN 'happening_now' THEN (
        SELECT max(o.o_end) FROM occurrences o
         WHERE o.o_start <= now() AND o.o_end > now()
      )
      WHEN 'upcoming' THEN (
        SELECT o.o_end FROM occurrences o
         WHERE o.o_start > now()
         ORDER BY o.o_start ASC, o.o_end ASC
         LIMIT 1
      )
      WHEN 'past' THEN (SELECT max(o.o_end) FROM occurrences o)
    END AS end_at
  FROM placed p
  WHERE p.section IS NOT NULL;
$function$;

-- ── 4. A cancel marks the copy ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.business_cancel_event_date(
  p_event_id uuid,
  p_event_date_id uuid,
  p_reason text,
  p_preview boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_brand uuid;
  v_event_status text;
  v_is_pass boolean;
  v_buyer_count integer := 0;
  v_amount_cents bigint := 0;
  v_currency text;
  v_row public.event_dates%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 10 OR length(btrim(p_reason)) > 200 THEN
    RAISE EXCEPTION 'invalid_edit_reason';
  END IF;

  -- Lock event first (matches business_patch_event_when / issue_1930 order).
  SELECT e.brand_id,
         e.status,
         (e.is_multi_date IS TRUE AND e.is_recurring IS NOT TRUE
          AND COALESCE(e.multi_date_pricing_mode, 'per_day') = 'all_days'),
         e.currency
    INTO v_brand, v_event_status, v_is_pass, v_currency
    FROM public.events e
   WHERE e.id = p_event_id AND e.deleted_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;
  IF v_event_status IS DISTINCT FROM 'scheduled'
     AND v_event_status IS DISTINCT FROM 'live' THEN
    RAISE EXCEPTION 'event_not_editable';
  END IF;
  IF public.biz_brand_effective_rank(v_brand, v_uid)
       < public.biz_role_rank('event_manager'::text) THEN
    RAISE EXCEPTION 'insufficient_event_permission';
  END IF;

  SELECT * INTO v_row
    FROM public.event_dates d
   WHERE d.id = p_event_date_id AND d.event_id = p_event_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'occurrence_not_found';
  END IF;
  IF v_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'occurrence_already_cancelled';
  END IF;

  -- Affected tickets: explicit binding to this date OR legacy unscoped
  -- (zero ticket_event_dates rows = any-occurrence), matching
  -- issue_3313_ticket_type_occurrence_sold. Include partial_refund orders.
  -- Amount basis = buyer_total_cents (fees + tax) minus already refunded.
  -- All-days passes: remaining / covered dates (bindings, else active dates).
  -- Per-day: remaining / live tickets on the order (never the full order total
  -- for one of several day tickets). Cap by remaining refundable on the order.
  WITH affected AS (
    SELECT o.id AS order_id,
           tk.id AS ticket_id,
           GREATEST(
             0,
             COALESCE(o.buyer_total_cents, o.total_cents, 0)
               - COALESCE(o.refunded_amount_cents, 0)
           )::bigint AS remaining_cents,
           GREATEST(
             1,
             CASE
               WHEN EXISTS (
                 SELECT 1 FROM public.ticket_event_dates ted_any
                  WHERE ted_any.ticket_id = tk.id
               ) THEN (
                 SELECT count(*)::integer
                   FROM public.ticket_event_dates ted_all
                  WHERE ted_all.ticket_id = tk.id
               )
               ELSE (
                 SELECT count(*)::integer
                   FROM public.event_dates d_cov
                  WHERE d_cov.event_id = p_event_id
                    AND COALESCE(d_cov.status, 'active') = 'active'
               )
             END
           )::integer AS covered_dates,
           GREATEST(
             1,
             (
               SELECT count(*)::integer
                 FROM public.tickets tk_ord
                WHERE tk_ord.order_id = o.id
                  AND tk_ord.status = ANY (
                    ARRAY['valid'::text, 'used'::text, 'transferred'::text]
                  )
             )
           )::integer AS order_live_tickets
      FROM public.orders o
      JOIN public.tickets tk ON tk.order_id = o.id
     WHERE o.event_id = p_event_id
       AND o.payment_status = ANY (ARRAY['paid'::text, 'partial_refund'::text])
       AND tk.status = ANY (ARRAY['valid'::text, 'used'::text, 'transferred'::text])
       AND (
         EXISTS (
           SELECT 1 FROM public.ticket_event_dates ted
            WHERE ted.ticket_id = tk.id AND ted.event_date_id = p_event_date_id
         )
         OR NOT EXISTS (
           SELECT 1 FROM public.ticket_event_dates ted
            WHERE ted.ticket_id = tk.id
         )
       )
  ),
  per_ticket AS (
    SELECT order_id,
           ticket_id,
           remaining_cents,
           CASE
             WHEN v_is_pass THEN
               (remaining_cents / covered_dates)
             ELSE
               (remaining_cents / order_live_tickets)
           END::bigint AS share_cents
      FROM affected
  ),
  capped AS (
    SELECT order_id,
           least(
             sum(share_cents),
             max(remaining_cents)
           )::bigint AS order_share
      FROM per_ticket
     GROUP BY order_id
  )
  SELECT count(*)::integer,
         COALESCE(sum(order_share), 0)::bigint
    INTO v_buyer_count, v_amount_cents
    FROM capped;

  IF p_preview IS TRUE THEN
    RETURN jsonb_build_object(
      'ok', true,
      'preview', true,
      'eventDateId', p_event_date_id,
      'buyerCount', COALESCE(v_buyer_count, 0),
      'amountCents', COALESCE(v_amount_cents, 0),
      'currency', v_currency,
      'passProration', v_is_pass
    );
  END IF;

  UPDATE public.event_dates
     SET status = 'cancelled',
         cancelled_at = now(),
         cancel_reason = left(btrim(p_reason), 200)
   WHERE id = p_event_date_id
     AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'occurrence_already_cancelled';
  END IF;

  -- issue #3281: checkouts already under way must not complete for a date
  -- that no longer happens. Same path a date's time change takes (the #1930
  -- date trigger): every open checkout on the event is revoked and re-quotes;
  -- one already charged is refunded by the late-reversal path. The event row
  -- is locked above, so the lock order matches that trigger.
  PERFORM public.issue_1930_revoke_event_checkout_admissions(
    p_event_id, 'inventory_changed');

  -- issue #3281: the organiser's When copy marks this night cancelled, so
  -- the public brand page stops leading with it.
  PERFORM public.issue_3281_sync_cancelled_flags(p_event_id);

  RETURN jsonb_build_object(
    'ok', true,
    'preview', false,
    'eventDateId', p_event_date_id,
    'buyerCount', COALESCE(v_buyer_count, 0),
    'amountCents', COALESCE(v_amount_cents, 0),
    'currency', v_currency,
    'passProration', v_is_pass,
    'status', 'cancelled'
  );
END;
$fn$;

-- ── 5. Mark copies of nights cancelled before this migration ──────────────
-- Returns how many copies it marked and how many cancelled nights it could not
-- mark: a row without a key whose copy entry carries neither its d_<id> nor
-- its start (a copy that drifted from the rows) has no entry to mark.
CREATE FUNCTION public.issue_3281_backfill_cancelled_flags(
  OUT marked integer, OUT unmatched integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  r record;
BEGIN
  marked := 0;
  FOR r IN
    SELECT e.id
      FROM public.events e
     WHERE e.theme #>> '{business_event,whenMode}' = 'multi_date'
       AND jsonb_typeof(e.theme #> '{business_event,multiDates}') = 'array'
       AND (EXISTS (SELECT 1 FROM public.event_dates d
                     WHERE d.event_id = e.id AND d.status = 'cancelled')
            OR jsonb_path_exists(e.theme #> '{business_event,multiDates}',
                                 '$[*] ? (exists(@.cancelled))'))
     ORDER BY e.id
  LOOP
    -- The cancel and the When save lock the event before its dates; so does
    -- this. NO KEY UPDATE serialises with them without blocking the key-share
    -- locks that checkouts and notice fan-outs take on the event.
    PERFORM 1 FROM public.events WHERE id = r.id FOR NO KEY UPDATE;
    IF public.issue_3281_sync_cancelled_flags(r.id) THEN
      marked := marked + 1;
    END IF;
  END LOOP;

  SELECT count(*)::integer INTO unmatched
    FROM public.events e
    JOIN public.event_dates d ON d.event_id = e.id AND d.status = 'cancelled'
   WHERE e.theme #>> '{business_event,whenMode}' = 'multi_date'
     AND jsonb_typeof(e.theme #> '{business_event,multiDates}') = 'array'
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(e.theme #> '{business_event,multiDates}') m
        WHERE public.issue_3281_copy_entry_is_date(m.value, d.occurrence_key, d.id, d.start_at, d.timezone));
END;
$fn$;

REVOKE ALL ON FUNCTION public.issue_3281_copy_entry_is_date(jsonb, text, uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_copy_entry_is_date(jsonb, text, uuid, timestamptz, text) TO service_role;
REVOKE ALL ON FUNCTION public.issue_3281_sync_cancelled_flags(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_sync_cancelled_flags(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.issue_3281_backfill_cancelled_flags() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_backfill_cancelled_flags() TO service_role;

COMMENT ON FUNCTION public.issue_3426_offering_schedule(uuid, text, jsonb) IS
  '#3426 — the ONE date classifier for a public brand page: happening_now / '
  'upcoming / past from the offering''s event_dates that are not cancelled '
  '(#3281: when every dated row is cancelled the offering gets no section; '
  'experiences with no dates at all fall back to a FUTURE stored '
  'next_occurrence_at as upcoming only). Zero rows when the offering cannot be '
  'placed. Never reads events.status. Not executable by anon or authenticated; '
  'called only from pg_public_brand_offering_section and '
  'pg_public_brand_upcoming.';

DO $backfill$
DECLARE
  v record;
BEGIN
  SELECT * INTO v FROM public.issue_3281_backfill_cancelled_flags();
  RAISE NOTICE 'issue #3281 cancelled nights: % event copies marked', v.marked;
  IF v.unmatched > 0 THEN
    RAISE WARNING 'issue #3281 cancelled nights: % cancelled nights match no entry in their When copy and stay unmarked', v.unmatched;
  END IF;
END;
$backfill$;

COMMIT;
