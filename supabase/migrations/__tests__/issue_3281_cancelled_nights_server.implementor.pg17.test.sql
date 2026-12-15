-- MINGLA-INVARIANT: I-3281-CANCELLED-NIGHTS-SERVER | issue #3281 | the organiser's multi-date When copy (events.theme.business_event.multiDates) marks exactly the entries whose event_dates row is cancelled with "cancelled": true (no other entry carries the key, no entry is added or dropped), after a When save, after a date cancel and after the one-off backfill; and issue_3426_offering_schedule decides Happening now / Upcoming / Past on the nights that are not cancelled, giving no section when every dated night is cancelled.
-- issue #3281 — the server stops leading with a cancelled night
-- (20290119003281_issue_3281_cancelled_nights_server.sql).
-- Run after the full migration chain on PostgreSQL 17.
--
--   B-00  a second run is refused by the drift guard and changes nothing:
--         bodies, a grant the file would revoke, and every event row (atomic)
--   B-01  the two new helpers are SECURITY DEFINER with a pinned search_path,
--         service_role only; the re-emits keep their grants
--   C-1   cancelling the first night marks its entry only; a preview marks
--         nothing; overrides and every other copy field are kept
--   C-2   middle, then last, then every night cancelled; exactly one master
--         stays on the earliest row (is_master is not moved by this change)
--   C-3   a When save after a cancel keeps the mark; a flag a client sends on
--         an active entry never survives the save
--   C-4   the sync is idempotent: a second call writes nothing (xmin kept)
--   C-5   single-date and recurring copies are never touched
--   C-6   the backfill marks a cancelled-before copy and clears a stale flag,
--         counts both, writes nothing on a second run, leaves other theme
--         keys alone, and records no buyer edit notice
--   C-7   rows without a key: matched by d_<id>, or by local date and start;
--         a drifted entry is not guessed at and the backfill reports it; a
--         malformed copy date never raises in a cancel
--   C-8   a cancel as authenticated marks the copy; the anon public view's
--         public_theme carries the mark (address withheld too)
--   C-9   the backfill marks a deleted event's copy without raising
--   S-1   schedule: a cancelled night in progress, a cancelled next night,
--         every future night cancelled (past), every night cancelled (no
--         section), an experience whose dates are all cancelled (no section),
--         an overlap of a cancelled and an active running night, an
--         experience with mixed dates, and an experience with no dates yet
--         (stored date, unchanged)
--
-- Fails on revert: with the pre-20290119003281 bodies, C-1, C-2, C-3, C-6,
-- C-7, C-8 and S-1 fail (no marks; cancelled rows classified), and B-00/B-01 fail (the new
-- helpers do not exist).
\set ON_ERROR_STOP on

-------------------------------------------------------------------------------
-- B-00 (outside any transaction): the migration refuses a second run.
-------------------------------------------------------------------------------
CREATE TEMP TABLE t3281cn_md5 AS
SELECT s AS sig, md5(pg_get_functiondef(s::regprocedure)) AS def_md5
  FROM unnest(ARRAY[
    'public.issue_3281_when_snapshot_from_dates(uuid,text,jsonb,jsonb,text,jsonb)',
    'public.issue_3426_offering_schedule(uuid,text,jsonb)',
    'public.business_cancel_event_date(uuid,uuid,text,boolean)',
    'public.issue_3281_copy_entry_is_date(jsonb,text,uuid,timestamptz,text)',
    'public.issue_3281_sync_cancelled_flags(uuid)',
    'public.issue_3281_backfill_cancelled_flags()']) s;
CREATE TEMP TABLE t3281cn_events AS SELECT id, xmin::text AS x FROM public.events;
-- The drift guard alone (read from the migration file) names the moved body.
\set t3281cn_drift `sed -n '/^DO \$drift\$$/,/^\$drift\$;$/p' supabase/migrations/20290119003281_issue_3281_cancelled_nights_server.sql`
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
:t3281cn_drift
\set ON_ERROR_STOP on
SELECT set_config('t3281cn.guard_error', :'LAST_ERROR_MESSAGE', false);
-- The whole file: refused (its first error aborts its own transaction).
GRANT EXECUTE ON FUNCTION public.issue_3281_sync_cancelled_flags(uuid) TO authenticated;
\set ON_ERROR_STOP off
\ir ../20290119003281_issue_3281_cancelled_nights_server.sql
\set ON_ERROR_STOP on
-- The verdict is recorded first and the probe grant revoked before it can
-- fail, so a failing B-00 never leaves the helper executable by authenticated.
DO $b00$
DECLARE v_fail text := '';
BEGIN
  IF current_setting('t3281cn.guard_error') NOT LIKE 'issue #3281 cancelled nights drift: public.issue_3281_when_snapshot_from_dates(uuid,text,jsonb,jsonb,text,jsonb) expected 557678c1eddff820b00cbfb59120f726, got %' THEN
    v_fail := 'the drift guard did not refuse: ' || current_setting('t3281cn.guard_error');
  ELSIF EXISTS (SELECT 1 FROM t3281cn_md5 t WHERE md5(pg_get_functiondef(t.sig::regprocedure)) IS DISTINCT FROM t.def_md5) THEN
    v_fail := 'a refused second run changed a definition';
  ELSIF NOT has_function_privilege('authenticated', 'public.issue_3281_sync_cancelled_flags(uuid)', 'EXECUTE') THEN
    v_fail := 'a refused second run still revoked a grant (not atomic)';
  ELSIF EXISTS (SELECT 1 FROM public.events e JOIN t3281cn_events t ON t.id = e.id WHERE e.xmin::text <> t.x) THEN
    v_fail := 'a refused second run wrote an event row';
  END IF;
  PERFORM set_config('t3281cn.b00', v_fail, false);
END;
$b00$;
REVOKE EXECUTE ON FUNCTION public.issue_3281_sync_cancelled_flags(uuid) FROM authenticated;
DO $b00v$
BEGIN
  IF current_setting('t3281cn.b00') <> '' THEN
    RAISE EXCEPTION 'B-00 FAIL: %', current_setting('t3281cn.b00');
  END IF;
  RAISE NOTICE 'PASS  B-00 a second run is refused whole';
END;
$b00v$;
DROP TABLE t3281cn_md5;
DROP TABLE t3281cn_events;

BEGIN;

CREATE FUNCTION pg_temp.cn_assert(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 cancelled nights FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

-------------------------------------------------------------------------------
-- B-01 grants and security
-------------------------------------------------------------------------------
DO $b01$
DECLARE v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY['public.issue_3281_sync_cancelled_flags(uuid)',
                               'public.issue_3281_backfill_cancelled_flags()'] LOOP
    PERFORM pg_temp.cn_assert(
      (SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp']
         FROM pg_proc p WHERE p.oid = v_sig::regprocedure),
      'B-01 ' || v_sig || ' is SECURITY DEFINER with a pinned search_path');
    PERFORM pg_temp.cn_assert(
      NOT has_function_privilege('anon', v_sig, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', v_sig, 'EXECUTE')
      AND has_function_privilege('service_role', v_sig, 'EXECUTE'),
      'B-01 ' || v_sig || ' is service_role only');
  END LOOP;
  PERFORM pg_temp.cn_assert(
    NOT has_function_privilege('anon', 'public.issue_3281_copy_entry_is_date(jsonb,text,uuid,timestamptz,text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_3281_copy_entry_is_date(jsonb,text,uuid,timestamptz,text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.issue_3281_copy_entry_is_date(jsonb,text,uuid,timestamptz,text)', 'EXECUTE'),
    'B-01 the entry matcher is service_role only');
  PERFORM pg_temp.cn_assert(
    NOT has_function_privilege('anon', 'public.issue_3281_when_snapshot_from_dates(uuid,text,jsonb,jsonb,text,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_3281_when_snapshot_from_dates(uuid,text,jsonb,jsonb,text,jsonb)', 'EXECUTE'),
    'B-01 the snapshot stays internal');
  PERFORM pg_temp.cn_assert(
    has_function_privilege('authenticated', 'public.business_cancel_event_date(uuid,uuid,text,boolean)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.business_cancel_event_date(uuid,uuid,text,boolean)', 'EXECUTE'),
    'B-01 the cancel keeps its grants (authenticated, not anon)');
END $b01$;

-------------------------------------------------------------------------------
-- Fixtures (the #3281 when-save tester shape): a scheduled free multi-date
-- event in Lagos, rows keyed k1..kN, copy written the way the wizard writes it.
-------------------------------------------------------------------------------
CREATE FUNCTION pg_temp.cn_day(p_k integer) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT to_char((now() AT TIME ZONE 'Africa/Lagos')::date + 29 + p_k, 'YYYY-MM-DD')
$$;
CREATE FUNCTION pg_temp.cn_at(p_k integer, p_hhmm text) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT (pg_temp.cn_day(p_k) || ' ' || p_hhmm || ':00')::timestamp AT TIME ZONE 'Africa/Lagos'
$$;

CREATE FUNCTION pg_temp.cn_event(p_tag text, p_slots jsonb,
  OUT o_event uuid, OUT o_owner uuid) LANGUAGE plpgsql AS $$
DECLARE v_brand uuid := gen_random_uuid(); v_slot jsonb; v_first boolean := true; v_md jsonb := '[]'::jsonb; v_ord int := 0;
BEGIN
  o_event := gen_random_uuid(); o_owner := gen_random_uuid();
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO auth.users(id) VALUES (o_owner);
  INSERT INTO public.creator_accounts(id) VALUES (o_owner);
  INSERT INTO public.brands(id, account_id, name, slug) VALUES (v_brand, o_owner, 'cn ' || p_tag, 'cn-' || p_tag || '-' || v_brand);
  FOR v_slot IN SELECT value FROM jsonb_array_elements(p_slots) LOOP
    v_ord := v_ord + 1;
    v_md := v_md || jsonb_build_array(jsonb_build_object('id', 'k' || v_ord, 'date', pg_temp.cn_day((v_slot->>0)::int),
      'startTime', v_slot->>1, 'endTime', v_slot->>2,
      'overrides', jsonb_build_object('title', 'Night ' || v_ord, 'description', NULL, 'venueName', NULL,
                                      'address', NULL, 'onlineUrl', NULL)));
  END LOOP;
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, is_multi_date, theme)
    VALUES (o_event, v_brand, o_owner, 'cn ' || p_tag, 'cn-' || p_tag || '-' || o_event, 'event', 'draft', 'draft',
            'Africa/Lagos', true,
            jsonb_build_object('heroColor', '#123456',
              'business_event', jsonb_build_object('whenMode', 'multi_date', 'multiDates', v_md,
                'title', 'cn ' || p_tag, 'requestedVisibility', 'public')));
  v_ord := 0;
  FOR v_slot IN SELECT value FROM jsonb_array_elements(p_slots) LOOP
    v_ord := v_ord + 1;
    INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master, occurrence_key)
      VALUES (o_event, pg_temp.cn_at((v_slot->>0)::int, v_slot->>1), pg_temp.cn_at((v_slot->>0)::int, v_slot->>2),
              'Africa/Lagos', v_first, 'k' || v_ord);
    v_first := false;
  END LOOP;
  INSERT INTO public.ticket_types(event_id, name, price_cents, is_free, quantity_total, min_purchase_qty,
                                  available_online, available_in_person, display_order)
    VALUES (o_event, 'Entry', 0, true, 500, 1, true, true, 0);
  PERFORM set_config('mingla.publish_free_only', 'on', true);
  UPDATE public.events SET status = 'scheduled', visibility = 'public', published_at = now() WHERE id = o_event;
  PERFORM set_config('mingla.publish_free_only', '', true);
END $$;

-- The date row with key k<n>.
CREATE FUNCTION pg_temp.cn_row(p_event uuid, p_n int) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM public.event_dates WHERE event_id = p_event AND occurrence_key = 'k' || p_n
$$;

CREATE FUNCTION pg_temp.cn_cancel(p_event uuid, p_owner uuid, p_n int, p_preview boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_owner::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  v := public.business_cancel_event_date(p_event, pg_temp.cn_row(p_event, p_n), 'The venue cancelled this night', p_preview);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RETURN v;
END $$;

-- The ids of the copy's entries marked cancelled, in copy order ('' when none).
CREATE FUNCTION pg_temp.cn_marked(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(string_agg(x.value->>'id', ',' ORDER BY x.n) FILTER (WHERE x.value ? 'cancelled'), '')
    FROM public.events e, jsonb_array_elements(e.theme #> '{business_event,multiDates}') WITH ORDINALITY x(value, n)
   WHERE e.id = p_event
$$;

-- Every flag present is exactly `true`.
CREATE FUNCTION pg_temp.cn_flags_true(p_event uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(bool_and(x.value->'cancelled' = 'true'::jsonb) FILTER (WHERE x.value ? 'cancelled'), true)
    FROM public.events e, jsonb_array_elements(e.theme #> '{business_event,multiDates}') x
   WHERE e.id = p_event
$$;

CREATE FUNCTION pg_temp.cn_copy_ids(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(x.value->>'id', ',' ORDER BY x.n)
    FROM public.events e, jsonb_array_elements(e.theme #> '{business_event,multiDates}') WITH ORDINALITY x(value, n)
   WHERE e.id = p_event
$$;

CREATE FUNCTION pg_temp.cn_notices(p_event uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM public.event_edit_notices WHERE event_id = p_event)
       + (SELECT count(*) FROM public.event_edit_notice_pending WHERE event_id = p_event)
$$;

-------------------------------------------------------------------------------
-- C-1 cancelling the first night
-------------------------------------------------------------------------------
DO $c1$
DECLARE f record; v_before jsonb; v_after jsonb; v_res jsonb; v_x text;
BEGIN
  SELECT * INTO f FROM pg_temp.cn_event('c1', '[[1,"18:00","22:00"],[2,"18:00","22:00"],[3,"18:00","22:00"]]');
  SELECT theme INTO v_before FROM public.events WHERE id = f.o_event;
  SELECT xmin::text INTO v_x FROM public.events WHERE id = f.o_event;

  v_res := pg_temp.cn_cancel(f.o_event, f.o_owner, 1, true);
  PERFORM pg_temp.cn_assert((v_res->>'preview')::boolean
    AND (SELECT xmin::text FROM public.events WHERE id = f.o_event) = v_x
    AND pg_temp.cn_marked(f.o_event) = '',
    'C-1 a preview marks nothing and writes no event row');

  v_res := pg_temp.cn_cancel(f.o_event, f.o_owner, 1);
  SELECT theme INTO v_after FROM public.events WHERE id = f.o_event;
  PERFORM pg_temp.cn_assert(v_res->>'status' = 'cancelled', 'C-1 the cancel succeeds');
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(f.o_event) = 'k1' AND pg_temp.cn_flags_true(f.o_event),
    'C-1 only the first entry is marked, with true (' || pg_temp.cn_marked(f.o_event) || ')');
  PERFORM pg_temp.cn_assert(pg_temp.cn_copy_ids(f.o_event) = 'k1,k2,k3', 'C-1 no entry is added or dropped');
  PERFORM pg_temp.cn_assert(
    (v_after #> '{business_event,multiDates,0}') - 'cancelled' = v_before #> '{business_event,multiDates,0}'
    AND v_after #> '{business_event,multiDates,1}' = v_before #> '{business_event,multiDates,1}'
    AND v_after #> '{business_event,multiDates,0,overrides,title}' = '"Night 1"'::jsonb,
    'C-1 the entries are otherwise unchanged (overrides kept)');
  PERFORM pg_temp.cn_assert(
    (v_after - 'business_event') = (v_before - 'business_event')
    AND (v_after->'business_event') - 'multiDates' = (v_before->'business_event') - 'multiDates',
    'C-1 every other theme and copy field is unchanged');
END $c1$;

-------------------------------------------------------------------------------
-- C-2 middle, last, then every night; master unchanged
-------------------------------------------------------------------------------
DO $c2$
DECLARE f record; v_master uuid;
BEGIN
  SELECT * INTO f FROM pg_temp.cn_event('c2', '[[1,"18:00","22:00"],[2,"18:00","22:00"],[3,"18:00","22:00"]]');
  SELECT id INTO v_master FROM public.event_dates WHERE event_id = f.o_event AND is_master;
  PERFORM pg_temp.cn_cancel(f.o_event, f.o_owner, 2);
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(f.o_event) = 'k2', 'C-2 the middle night is marked');
  PERFORM pg_temp.cn_cancel(f.o_event, f.o_owner, 3);
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(f.o_event) = 'k2,k3', 'C-2 then the last night too');
  PERFORM pg_temp.cn_cancel(f.o_event, f.o_owner, 1);
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(f.o_event) = 'k1,k2,k3' AND pg_temp.cn_flags_true(f.o_event),
    'C-2 every night cancelled: every entry marked');
  PERFORM pg_temp.cn_assert(
    (SELECT count(*) FROM public.event_dates WHERE event_id = f.o_event AND is_master) = 1
    AND (SELECT id FROM public.event_dates WHERE event_id = f.o_event AND is_master) = v_master,
    'C-2 exactly one master, still the earliest row (is_master is not moved here)');
END $c2$;

-------------------------------------------------------------------------------
-- C-3 a When save keeps the mark and drops a spoofed one
-------------------------------------------------------------------------------
CREATE FUNCTION pg_temp.cn_save(p_event uuid, p_owner uuid, p_multi jsonb) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_err text;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM public.business_patch_event_when(p_event,
      jsonb_build_object('whenMode', 'multi_date', 'timezone', 'Africa/Lagos', 'when', NULL,
                         'recurrenceRule', NULL, 'acknowledgeSoldImpact', false, 'multiDates', p_multi),
      'issue 3281 cancelled nights save', NULL);
    v_err := NULL;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RETURN v_err;
END $$;

DO $c3$
DECLARE f record; v_err text; v_payload jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.cn_event('c3', '[[1,"18:00","22:00"],[2,"18:00","22:00"],[3,"18:00","22:00"]]');
  PERFORM pg_temp.cn_cancel(f.o_event, f.o_owner, 1);
  -- What Host sends: every date, without the display-only flag...
  SELECT jsonb_agg(x.value - 'cancelled' ORDER BY x.n) INTO v_payload
    FROM public.events e, jsonb_array_elements(e.theme #> '{business_event,multiDates}') WITH ORDINALITY x(value, n)
   WHERE e.id = f.o_event;
  -- ...plus a client that wrongly marks an active night.
  v_payload := jsonb_set(v_payload, '{2,cancelled}', 'true'::jsonb);
  v_err := pg_temp.cn_save(f.o_event, f.o_owner, v_payload);
  PERFORM pg_temp.cn_assert(v_err IS NULL, 'C-3 the When save succeeds (' || COALESCE(v_err, 'ok') || ')');
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(f.o_event) = 'k1' AND pg_temp.cn_flags_true(f.o_event),
    'C-3 the cancelled night keeps its mark; the spoofed mark on k3 is gone (' || pg_temp.cn_marked(f.o_event) || ')');
  PERFORM pg_temp.cn_assert(pg_temp.cn_copy_ids(f.o_event) = 'k1,k2,k3'
    AND (SELECT theme #>> '{business_event,multiDates,1,overrides,title}' FROM public.events WHERE id = f.o_event) = 'Night 2',
    'C-3 the copy keeps every entry and its overrides');
END $c3$;

-------------------------------------------------------------------------------
-- C-4 idempotent sync; C-5 other modes untouched
-------------------------------------------------------------------------------
DO $c4$
DECLARE f record; v_x text; v_ev uuid; v_theme jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.cn_event('c4', '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  PERFORM pg_temp.cn_cancel(f.o_event, f.o_owner, 2);
  SELECT xmin::text INTO v_x FROM public.events WHERE id = f.o_event;
  PERFORM pg_temp.cn_assert(NOT public.issue_3281_sync_cancelled_flags(f.o_event)
    AND (SELECT xmin::text FROM public.events WHERE id = f.o_event) = v_x,
    'C-4 a second sync reports no change and writes nothing');

  -- C-5: a single-date copy and a recurring copy, each beside a cancelled row.
  SELECT * INTO f FROM pg_temp.cn_event('c5', '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'fixture'
   WHERE id = pg_temp.cn_row(f.o_event, 2);
  FOREACH v_theme IN ARRAY ARRAY[
      '{"business_event":{"whenMode":"single","multiDates":[{"id":"k2","date":"x"}]}}'::jsonb,
      '{"business_event":{"whenMode":"recurring","multiDates":[{"id":"k2","date":"x"}]}}'::jsonb,
      '{"business_event":{"whenMode":"multi_date","multiDates":null}}'::jsonb,
      '{"other":1}'::jsonb] LOOP
    UPDATE public.events SET theme = v_theme WHERE id = f.o_event;
    PERFORM pg_temp.cn_assert(NOT public.issue_3281_sync_cancelled_flags(f.o_event)
      AND (SELECT theme FROM public.events WHERE id = f.o_event) = v_theme,
      'C-5 not a multi-date copy: untouched (' || v_theme::text || ')');
  END LOOP;
  -- A copy with a non-object entry keeps it as it is.
  UPDATE public.events SET theme = '{"business_event":{"whenMode":"multi_date","multiDates":["odd",{"id":"k2"}]}}'
   WHERE id = f.o_event;
  PERFORM public.issue_3281_sync_cancelled_flags(f.o_event);
  PERFORM pg_temp.cn_assert((SELECT theme #> '{business_event,multiDates}' FROM public.events WHERE id = f.o_event)
    = '["odd",{"id":"k2","cancelled":true}]'::jsonb, 'C-5 a non-object entry is kept as it is');
  -- No such event: nothing.
  v_ev := gen_random_uuid();
  PERFORM pg_temp.cn_assert(NOT public.issue_3281_sync_cancelled_flags(v_ev), 'C-5 an unknown event is a no-op');
END $c4$;

-------------------------------------------------------------------------------
-- C-6 the backfill
-------------------------------------------------------------------------------
DO $c6$
DECLARE a record; b record; c record; v_n record; v_xa text; v_xb text; v_xc text; v_notices bigint;
BEGIN
  -- a: a night cancelled before this migration (row cancelled, copy unmarked).
  SELECT * INTO a FROM pg_temp.cn_event('c6a', '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'before the fix'
   WHERE id = pg_temp.cn_row(a.o_event, 1);
  -- b: a stale flag on an active night.
  SELECT * INTO b FROM pg_temp.cn_event('c6b', '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  UPDATE public.events SET theme = jsonb_set(theme, '{business_event,multiDates,1,cancelled}', 'true')
   WHERE id = b.o_event;
  -- c: already right (nothing to do).
  SELECT * INTO c FROM pg_temp.cn_event('c6c', '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  PERFORM pg_temp.cn_cancel(c.o_event, c.o_owner, 2);
  SELECT xmin::text INTO v_xc FROM public.events WHERE id = c.o_event;
  -- Settle the fixture's own edit notices now (they are deferred to commit)
  -- and keep settling at each statement, so only the backfill's writes are
  -- left to record one.
  SET CONSTRAINTS ALL IMMEDIATE;
  PERFORM pg_temp.cn_assert((SELECT count(*) FROM public.event_edit_notice_pending
                              WHERE event_id IN (a.o_event, b.o_event)) = 0,
    'C-6 the fixture''s own notices are settled, so the notice check below can fail');
  SELECT pg_temp.cn_notices(a.o_event) + pg_temp.cn_notices(b.o_event) INTO v_notices;

  SELECT * INTO v_n FROM public.issue_3281_backfill_cancelled_flags();
  SET CONSTRAINTS ALL IMMEDIATE;
  PERFORM pg_temp.cn_assert(v_n.marked >= 2, 'C-6 the backfill counts what it marked (' || v_n.marked || ')');
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(a.o_event) = 'k1', 'C-6 a cancelled-before night is marked');
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(b.o_event) = '', 'C-6 a stale flag on an active night is cleared');
  PERFORM pg_temp.cn_assert((SELECT xmin::text FROM public.events WHERE id = c.o_event) = v_xc,
    'C-6 an event already right is not written');
  PERFORM pg_temp.cn_assert((SELECT theme->>'heroColor' FROM public.events WHERE id = a.o_event) = '#123456'
    AND (SELECT theme #>> '{business_event,title}' FROM public.events WHERE id = a.o_event) = 'cn c6a',
    'C-6 other theme keys are untouched');
  PERFORM pg_temp.cn_assert(pg_temp.cn_notices(a.o_event) + pg_temp.cn_notices(b.o_event) = v_notices,
    'C-6 no buyer edit notice is recorded');

  SELECT xmin::text INTO v_xa FROM public.events WHERE id = a.o_event;
  SELECT xmin::text INTO v_xb FROM public.events WHERE id = b.o_event;
  SELECT * INTO v_n FROM public.issue_3281_backfill_cancelled_flags();
  PERFORM pg_temp.cn_assert(v_n.marked = 0
    AND (SELECT xmin::text FROM public.events WHERE id = a.o_event) = v_xa
    AND (SELECT xmin::text FROM public.events WHERE id = b.o_event) = v_xb,
    'C-6 a second run marks nothing and writes nothing (' || v_n.marked || ')');
END $c6$;

-------------------------------------------------------------------------------
-- C-7 rows without an occurrence_key (published before keys existed)
-------------------------------------------------------------------------------
CREATE FUNCTION pg_temp.cn_cancel_id(p_event uuid, p_owner uuid, p_date uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_owner::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  v := public.business_cancel_event_date(p_event, p_date, 'The venue cancelled this night', false);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RETURN v;
END $$;

-- Drop row k<n>'s key and give its copy entry (index n-1) another id / fields.
CREATE FUNCTION pg_temp.cn_unkey(p_event uuid, p_n int, p_entry_patch jsonb) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE v_id uuid := pg_temp.cn_row(p_event, p_n);
BEGIN
  UPDATE public.event_dates SET occurrence_key = NULL WHERE id = v_id;
  UPDATE public.events
     SET theme = jsonb_set(theme, ARRAY['business_event', 'multiDates', (p_n - 1)::text],
                           (theme #> ARRAY['business_event', 'multiDates', (p_n - 1)::text])
                           || replace(p_entry_patch::text, '$ROW', 'd_' || replace(v_id::text, '-', ''))::jsonb)
   WHERE id = p_event;
  RETURN v_id;
END $$;

DO $c7$
DECLARE f record; d1 uuid; d2 uuid; d3 uuid; v_res jsonb; v_bf record; v_before integer;
BEGIN
  SELECT * INTO f FROM pg_temp.cn_event('c7', '[[1,"18:00","22:00"],[2,"18:00","22:00"],[3,"18:00","22:00"]]');
  d1 := pg_temp.cn_unkey(f.o_event, 1, '{"id":"$ROW"}');   -- the d_<id> the snapshot writes
  d2 := pg_temp.cn_unkey(f.o_event, 2, '{"id":"h2"}');     -- the client's own id, start still matches
  d3 := pg_temp.cn_unkey(f.o_event, 3, '{"id":"h3","startTime":"19:00"}'); -- the copy drifted from the row

  PERFORM pg_temp.cn_cancel_id(f.o_event, f.o_owner, d1);
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(f.o_event) = 'd_' || replace(d1::text, '-', ''),
    'C-7 a keyless row is matched by its d_<id> (' || pg_temp.cn_marked(f.o_event) || ')');
  PERFORM pg_temp.cn_cancel_id(f.o_event, f.o_owner, d2);
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(f.o_event) = 'd_' || replace(d1::text, '-', '') || ',h2',
    'C-7 a keyless row is matched by its local date and start time (' || pg_temp.cn_marked(f.o_event) || ')');

  SELECT unmatched INTO v_before FROM public.issue_3281_backfill_cancelled_flags();
  v_res := pg_temp.cn_cancel_id(f.o_event, f.o_owner, d3);
  PERFORM pg_temp.cn_assert(v_res->>'status' = 'cancelled' AND pg_temp.cn_marked(f.o_event) NOT LIKE '%h3%',
    'C-7 a drifted copy entry is not guessed at; the cancel still succeeds');
  SELECT * INTO v_bf FROM public.issue_3281_backfill_cancelled_flags();
  PERFORM pg_temp.cn_assert(v_bf.unmatched = v_before + 1,
    'C-7 the backfill reports the night it could not mark (' || v_before || ' -> ' || v_bf.unmatched || ')');

  -- A malformed date in the copy never raises inside a cancel.
  SELECT * INTO f FROM pg_temp.cn_event('c7m', '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  d1 := pg_temp.cn_unkey(f.o_event, 1, '{"id":"h1","date":"2026-02-31","startTime":"25:99"}');
  v_res := pg_temp.cn_cancel_id(f.o_event, f.o_owner, d1);
  PERFORM pg_temp.cn_assert(v_res->>'status' = 'cancelled' AND pg_temp.cn_marked(f.o_event) = '',
    'C-7 a malformed copy date: the cancel succeeds and marks nothing');
END $c7$;

-------------------------------------------------------------------------------
-- C-8 end to end: a host cancels as authenticated; the buyer-facing view shows
-- the mark (also with the address withheld until a ticket)
-------------------------------------------------------------------------------
DO $c8$
DECLARE f record; v_pt jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.cn_event('c8', '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  UPDATE public.events SET theme = jsonb_set(theme, '{business_event,hideAddressUntilTicket}', 'true')
   WHERE id = f.o_event;
  PERFORM set_config('request.jwt.claim.sub', f.o_owner::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;
  PERFORM public.business_cancel_event_date(f.o_event, pg_temp.cn_row(f.o_event, 1), 'The venue cancelled this night', false);
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(f.o_event) = 'k1',
    'C-8 a cancel as authenticated marks the copy through the internal helper');
  SET LOCAL ROLE anon;
  SELECT public_theme INTO v_pt FROM public.business_public_events_view WHERE id = f.o_event;
  RESET ROLE;
  PERFORM pg_temp.cn_assert(v_pt #> '{business_event,multiDates,0,cancelled}' = 'true'::jsonb
    AND NOT (v_pt #> '{business_event,multiDates,1}') ? 'cancelled',
    'C-8 business_public_events_view.public_theme carries the mark to the web (' || COALESCE(v_pt #>> '{business_event,multiDates}', 'null') || ')');
END $c8$;

-------------------------------------------------------------------------------
-- C-9 the backfill marks a deleted event's copy too (the copy follows the rows
-- whatever the event's state; nothing raises)
-------------------------------------------------------------------------------
DO $c9$
DECLARE f record;
BEGIN
  SELECT * INTO f FROM pg_temp.cn_event('c9', '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'before the fix'
   WHERE id = pg_temp.cn_row(f.o_event, 2);
  UPDATE public.events SET deleted_at = now() WHERE id = f.o_event;
  PERFORM public.issue_3281_backfill_cancelled_flags();
  PERFORM pg_temp.cn_assert(pg_temp.cn_marked(f.o_event) = 'k2', 'C-9 a deleted event''s copy is marked');
END $c9$;

-------------------------------------------------------------------------------
-- S-1 brand page sections decide on the nights that are not cancelled
-------------------------------------------------------------------------------
-- An event (or experience) with rows relative to now: [[start_h, end_h, status]].
CREATE FUNCTION pg_temp.cn_sched_event(p_type text, p_rows jsonb, p_theme jsonb DEFAULT '{}'::jsonb)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_event uuid := gen_random_uuid(); v_owner uuid := gen_random_uuid(); v_brand uuid := gen_random_uuid();
        v_r jsonb; v_first boolean := true;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_owner);
  INSERT INTO public.creator_accounts(id) VALUES (v_owner);
  INSERT INTO public.brands(id, account_id, name, slug) VALUES (v_brand, v_owner, 'cn s', 'cn-s-' || v_brand);
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme)
    VALUES (v_event, v_brand, v_owner, 'cn s', 'cn-s-' || v_event, p_type, 'draft', 'draft', 'Africa/Lagos', p_theme);
  FOR v_r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master, status, cancelled_at, cancel_reason)
      VALUES (v_event, now() + make_interval(hours => (v_r->>0)::int), now() + make_interval(hours => (v_r->>1)::int),
              'Africa/Lagos', v_first, v_r->>2,
              CASE WHEN v_r->>2 = 'cancelled' THEN now() END, CASE WHEN v_r->>2 = 'cancelled' THEN 'fixture' END);
    v_first := false;
  END LOOP;
  RETURN v_event;
END $$;

CREATE FUNCTION pg_temp.cn_sched(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT s.section || '@' || round(extract(epoch FROM s.start_at - now()) / 3600)::text
                     || '..' || COALESCE(round(extract(epoch FROM s.end_at - now()) / 3600)::text, 'null')
                     FROM public.events e, public.issue_3426_offering_schedule(e.id, e.event_type, e.theme) s
                    WHERE e.id = p_event), '(none)')
$$;

DO $s1$
DECLARE v uuid; v_next jsonb := jsonb_build_object('experience_meta',
  jsonb_build_object('next_occurrence_at', to_char((now() + interval '48 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
BEGIN
  -- Control: the same shape with nothing cancelled reads happening now.
  v := pg_temp.cn_sched_event('event', '[[-1,1,"active"],[23,25,"active"]]');
  PERFORM pg_temp.cn_assert(pg_temp.cn_sched(v) = 'happening_now@-1..1', 'S-1 control: a night in progress (' || pg_temp.cn_sched(v) || ')');

  v := pg_temp.cn_sched_event('event', '[[-1,1,"cancelled"],[23,25,"active"]]');
  PERFORM pg_temp.cn_assert(pg_temp.cn_sched(v) = 'upcoming@23..25',
    'S-1 a cancelled night in progress is not happening now; upcoming starts at the next night (' || pg_temp.cn_sched(v) || ')');

  v := pg_temp.cn_sched_event('event', '[[23,25,"cancelled"],[47,49,"active"]]');
  PERFORM pg_temp.cn_assert(pg_temp.cn_sched(v) = 'upcoming@47..49',
    'S-1 a cancelled next night is skipped (' || pg_temp.cn_sched(v) || ')');

  v := pg_temp.cn_sched_event('event', '[[-49,-47,"active"],[23,25,"cancelled"]]');
  PERFORM pg_temp.cn_assert(pg_temp.cn_sched(v) = 'past@-49..-47',
    'S-1 every future night cancelled: past, ending with the last night that ran (' || pg_temp.cn_sched(v) || ')');

  v := pg_temp.cn_sched_event('event', '[[-1,1,"cancelled"],[23,25,"cancelled"]]');
  PERFORM pg_temp.cn_assert(pg_temp.cn_sched(v) = '(none)', 'S-1 every night cancelled: no section (' || pg_temp.cn_sched(v) || ')');

  v := pg_temp.cn_sched_event('experience', '[[23,25,"cancelled"]]', v_next);
  PERFORM pg_temp.cn_assert(pg_temp.cn_sched(v) = '(none)',
    'S-1 an experience whose dates are all cancelled does not fall back to its stored date (' || pg_temp.cn_sched(v) || ')');

  -- Overlap: a cancelled night that started earlier and ends later than the
  -- running active night gives neither the start nor the end.
  v := pg_temp.cn_sched_event('event', '[[-2,3,"cancelled"],[-1,1,"active"]]');
  PERFORM pg_temp.cn_assert(pg_temp.cn_sched(v) = 'happening_now@-1..1',
    'S-1 overlap: happening now runs on the active night only (' || pg_temp.cn_sched(v) || ')');

  v := pg_temp.cn_sched_event('experience', '[[23,25,"cancelled"],[47,49,"active"]]', v_next);
  PERFORM pg_temp.cn_assert(pg_temp.cn_sched(v) = 'upcoming@47..49',
    'S-1 an experience with a cancelled and an active date reads its active date (' || pg_temp.cn_sched(v) || ')');

  v := pg_temp.cn_sched_event('experience', '[]', v_next);
  PERFORM pg_temp.cn_assert(pg_temp.cn_sched(v) LIKE 'upcoming@48..%',
    'S-1 an experience with no dates yet still uses its stored date (' || pg_temp.cn_sched(v) || ')');
END $s1$;

ROLLBACK;
