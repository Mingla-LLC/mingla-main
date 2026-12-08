\set ON_ERROR_STOP on

-- Issue #3281 (one-day-left events) — TESTER adversarial suite for
-- 20290107003281_issue_3281_when_save_single_owner.sql. Angles the implementor
-- suite does not cover:
--   a1  recurring -> multi-date: flags, rule and copy all follow the new mode
--   a2  multi-date with one CANCELLED date and one live date: a re-save keeps
--       copy == rows (cancelled row included), the repair leaves it alone;
--       then multi -> single on the live date leaves one row and a single copy
--   a3  sold event: a refused mode switch changes NOTHING (columns, copy,
--       rows); an acknowledged switch to the sold day is consistent
--   a4  draft event: the live save refuses and changes nothing; the repair
--       and the watch ignore a broken-shaped draft
--   a5  local-date copy: a 00:30 Lagos start (23:30 UTC the day before) is
--       copied as the LOCAL date, on both the multi and the single path
--   a6  repair guard: a multi-date event whose only row is CANCELLED is not
--       repaired; a recurring-flagged one is not repaired
-- Fails on revert: with the pre-20290107003281 body, a1/a2/a3b/a5 fail.
-- Runs after the full chain on PostgreSQL 17. Everything rolls back.

BEGIN;

CREATE FUNCTION pg_temp.ta_assert(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 tester FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

CREATE FUNCTION pg_temp.ta_day(p_k integer) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT to_char((now() AT TIME ZONE 'Africa/Lagos')::date + 29 + p_k, 'YYYY-MM-DD')
$$;
CREATE FUNCTION pg_temp.ta_at(p_k integer, p_hhmm text) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT (pg_temp.ta_day(p_k) || ' ' || p_hhmm || ':00')::timestamp AT TIME ZONE 'Africa/Lagos'
$$;

-- A scheduled free event with hand-placed Lagos dates (the #3285 fixture
-- shape). p_slots: [[dayIndex,"HH:MM","HH:MM"],...]. The copy is written the
-- way the wizard writes it, so a stale copy can be compared later.
CREATE FUNCTION pg_temp.ta_event(p_tag text, p_multi boolean, p_slots jsonb,
  OUT o_event uuid, OUT o_owner uuid, OUT o_tt uuid) LANGUAGE plpgsql AS $$
DECLARE v_brand uuid := gen_random_uuid(); v_slot jsonb; v_first boolean := true; v_md jsonb := '[]'::jsonb; v_ord int := 0;
BEGIN
  o_event := gen_random_uuid(); o_owner := gen_random_uuid();
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO auth.users(id) VALUES (o_owner);
  INSERT INTO public.creator_accounts(id) VALUES (o_owner);
  INSERT INTO public.brands(id, account_id, name, slug) VALUES (v_brand, o_owner, 'ta ' || p_tag, 'ta-' || p_tag || '-' || v_brand);
  FOR v_slot IN SELECT value FROM jsonb_array_elements(p_slots) LOOP
    v_ord := v_ord + 1;
    v_md := v_md || jsonb_build_array(jsonb_build_object('id', 'k' || v_ord, 'date', pg_temp.ta_day((v_slot->>0)::int),
      'startTime', v_slot->>1, 'endTime', v_slot->>2));
  END LOOP;
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, is_multi_date, theme)
    VALUES (o_event, v_brand, o_owner, 'ta ' || p_tag, 'ta-' || p_tag || '-' || o_event, 'event', 'draft', 'draft',
            'Africa/Lagos', p_multi,
            jsonb_build_object('business_event', jsonb_build_object('whenMode', CASE WHEN p_multi THEN 'multi_date' ELSE 'single' END,
              'multiDates', CASE WHEN p_multi THEN v_md END, 'title', 'ta ' || p_tag, 'requestedVisibility', 'public')));
  v_ord := 0;
  FOR v_slot IN SELECT value FROM jsonb_array_elements(p_slots) LOOP
    v_ord := v_ord + 1;
    INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master, occurrence_key)
      VALUES (o_event, pg_temp.ta_at((v_slot->>0)::int, v_slot->>1), pg_temp.ta_at((v_slot->>0)::int, v_slot->>2),
              'Africa/Lagos', v_first, CASE WHEN p_multi THEN 'k' || v_ord END);
    v_first := false;
  END LOOP;
  INSERT INTO public.ticket_types(event_id, name, price_cents, is_free, quantity_total, min_purchase_qty,
                                  available_online, available_in_person, display_order)
    VALUES (o_event, 'Entry', 0, true, 500, 1, true, true, 0) RETURNING id INTO o_tt;
  PERFORM set_config('mingla.publish_free_only', 'on', true);
  UPDATE public.events SET status = 'scheduled', visibility = 'public', published_at = now() WHERE id = o_event;
  PERFORM set_config('mingla.publish_free_only', '', true);
END $$;

CREATE FUNCTION pg_temp.ta_payload(p_mode text, p_slots jsonb, p_ack boolean DEFAULT false) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_mode = 'multi_date' THEN
    jsonb_build_object('whenMode', 'multi_date', 'timezone', 'Africa/Lagos', 'when', NULL, 'recurrenceRule', NULL,
      'acknowledgeSoldImpact', p_ack,
      'multiDates', (SELECT jsonb_agg(jsonb_build_object('id', 'k' || ord, 'date', pg_temp.ta_day((s->>0)::int),
          'startTime', s->>1, 'endTime', s->>2) ORDER BY ord) FROM jsonb_array_elements(p_slots) WITH ORDINALITY AS x(s, ord)))
  ELSE
    jsonb_build_object('whenMode', p_mode, 'timezone', 'Africa/Lagos', 'multiDates', NULL, 'recurrenceRule', NULL,
      'acknowledgeSoldImpact', p_ack,
      'when', jsonb_build_object('date', pg_temp.ta_day((p_slots->0->>0)::int), 'doorsOpen', p_slots->0->>1, 'endsAt', p_slots->0->>2))
  END
$$;

CREATE FUNCTION pg_temp.ta_patch(p_event uuid, p_actor uuid, p_payload jsonb) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_err text;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_actor::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM public.business_patch_event_when(p_event, p_payload, 'issue 3281 tester adversarial edit', NULL);
    v_err := NULL;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RETURN v_err;
END $$;

-- The full observable state of an event's When: columns, copy, rows.
CREATE FUNCTION pg_temp.ta_state(p_event uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'multi', e.is_multi_date, 'recurring', e.is_recurring, 'rule', e.recurrence_rules,
    'copy', e.theme->'business_event',
    'rows', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', d.id, 's', d.start_at, 'e', d.end_at, 'st', d.status, 'k', d.occurrence_key) ORDER BY d.start_at, d.id), '[]')
               FROM public.event_dates d WHERE d.event_id = e.id))
  FROM public.events e WHERE e.id = p_event
$$;

-- copy.multiDates dates (sorted) vs every row's LOCAL date (sorted).
CREATE FUNCTION pg_temp.ta_copy_matches_rows(p_event uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (SELECT array_agg(x->>'date' || ' ' || (x->>'startTime') ORDER BY x->>'date', x->>'startTime')
            FROM public.events e, jsonb_array_elements(e.theme #> '{business_event,multiDates}') x WHERE e.id = p_event)
     IS NOT DISTINCT FROM
         (SELECT array_agg(to_char(d.start_at AT TIME ZONE d.timezone, 'YYYY-MM-DD HH24:MI') ORDER BY d.start_at)
            FROM public.event_dates d WHERE d.event_id = p_event)
$$;

-- a1: recurring -> multi-date.
DO $a1$
DECLARE v_owner uuid := gen_random_uuid(); v_brand uuid := gen_random_uuid(); v_event uuid := gen_random_uuid();
        v_rule jsonb := '{"preset":"weekly","byDay":"TU","termination":{"kind":"count","count":4}}'::jsonb;
        v_date text; v_err text; v_s jsonb;
BEGIN
  v_date := to_char((now() AT TIME ZONE 'UTC')::date + 14 + ((9 - extract(isodow FROM (now() AT TIME ZONE 'UTC')::date + 14)::int) % 7), 'YYYY-MM-DD');
  INSERT INTO auth.users(id) VALUES (v_owner);
  INSERT INTO public.creator_accounts(id) VALUES (v_owner);
  INSERT INTO public.brands(id, account_id, name, slug) VALUES (v_brand, v_owner, 'ta rec', 'ta-rec-' || v_brand);
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme)
    VALUES (v_event, v_brand, v_owner, 'ta rec', 'draft-ta-rec-' || v_event, 'event', 'draft', 'draft', 'UTC',
            jsonb_build_object('business_draft', jsonb_build_object('clientRevision', 0, 'requestedVisibility', 'public')));
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM public.issue_1719_publish_event_with_poster(v_event, jsonb_build_object(
    'title', 'ta rec', 'timezone', 'UTC', 'is_online', true, 'online_url', 'https://meet.example.test/ta',
    'is_recurring', true, 'recurrence_rules', v_rule,
    'theme', jsonb_build_object('business_draft', jsonb_build_object(
      'format', 'online', 'requestedVisibility', 'public', 'clientRevision', 1,
      'tickets', jsonb_build_array(jsonb_build_object('name', 'Seat', 'isFree', true, 'price', 0, 'capacity', 50)),
      'partyTypes', jsonb_build_array('festival'), 'vibeTags', jsonb_build_array('social'),
      'whenMode', 'recurring', 'recurrenceRule', v_rule,
      'when', jsonb_build_object('date', v_date, 'doorsOpen', '19:00', 'endsAt', '23:00')))), 1);
  PERFORM pg_temp.ta_assert((SELECT is_recurring FROM public.events WHERE id = v_event)
    AND (SELECT count(*) FROM public.event_dates WHERE event_id = v_event) = 4, 'a1 fixture: recurring, 4 nights');
  v_err := pg_temp.ta_patch(v_event, v_owner, jsonb_build_object('whenMode', 'multi_date', 'timezone', 'UTC',
    'when', NULL, 'recurrenceRule', NULL, 'multiDates', jsonb_build_array(
      jsonb_build_object('id', 'm1', 'date', to_char((now() AT TIME ZONE 'UTC')::date + 40, 'YYYY-MM-DD'), 'startTime', '18:00', 'endTime', '22:00'),
      jsonb_build_object('id', 'm2', 'date', to_char((now() AT TIME ZONE 'UTC')::date + 41, 'YYYY-MM-DD'), 'startTime', '18:00', 'endTime', '22:00'))));
  v_s := pg_temp.ta_state(v_event);
  PERFORM pg_temp.ta_assert(v_err IS NULL, 'a1: recurring -> multi save succeeds (' || COALESCE(v_err, 'ok') || ')');
  PERFORM pg_temp.ta_assert((v_s->>'multi')::boolean AND NOT (v_s->>'recurring')::boolean
    AND jsonb_typeof(v_s->'rule') = 'null', 'a1: columns say multi-date, not recurring, no rule (' || (v_s - 'copy' - 'rows')::text || ')');
  PERFORM pg_temp.ta_assert(v_s #>> '{copy,whenMode}' = 'multi_date' AND jsonb_typeof(v_s #> '{copy,recurrenceRule}') = 'null'
    AND jsonb_array_length(v_s #> '{copy,multiDates}') = 2 AND jsonb_array_length(v_s->'rows') = 2,
    'a1: copy is multi-date with exactly the 2 rows (' || (v_s->'copy')::text || ')');
  PERFORM pg_temp.ta_assert(pg_temp.ta_copy_matches_rows(v_event), 'a1: copy dates == row dates');
  PERFORM pg_temp.ta_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u WHERE u.event_id = v_event),
    'a1: the watch does not flag it');
END $a1$;

-- a2: multi-date, one cancelled + one live.
DO $a2$
DECLARE f record; v_err text; v_cancel uuid; v_s jsonb; v_watch text;
BEGIN
  SELECT * INTO f FROM pg_temp.ta_event('cxl', true, '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  SELECT id INTO v_cancel FROM public.event_dates WHERE event_id = f.o_event ORDER BY start_at LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub', f.o_owner::text, true);
  PERFORM public.business_cancel_event_date(f.o_event, v_cancel, 'Tester cancels the first night', false);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  -- A re-save of the same two dates (what Host sends when the host saves When).
  v_err := pg_temp.ta_patch(f.o_event, f.o_owner, pg_temp.ta_payload('multi_date', '[[1,"18:00","22:00"],[2,"18:00","22:00"]]'));
  v_s := pg_temp.ta_state(f.o_event);
  PERFORM pg_temp.ta_assert(v_err IS NULL, 'a2: re-save with a cancelled date succeeds (' || COALESCE(v_err, 'ok') || ')');
  PERFORM pg_temp.ta_assert((SELECT status FROM public.event_dates WHERE id = v_cancel) = 'cancelled',
    'a2: the cancelled row stays cancelled after the save');
  PERFORM pg_temp.ta_assert((v_s->>'multi')::boolean AND pg_temp.ta_copy_matches_rows(f.o_event),
    'a2: still multi-date; copy == rows (cancelled row included) (' || (v_s->'copy')::text || ')');
  PERFORM pg_temp.ta_assert(public.issue_3281_repair_one_date_multi_events() = 0
    AND (SELECT is_multi_date FROM public.events WHERE id = f.o_event), 'a2: the repair leaves a 1-live/1-cancelled event alone');
  SELECT string_agg(reason, ',') INTO v_watch FROM public.ops_unsellable_published_events() u WHERE u.event_id = f.o_event;
  -- Rework (P2-1): one live date sells, so the watch lists nothing.
  PERFORM pg_temp.ta_assert(v_watch IS NULL,
    'a2: the watch does not list one cancelled + one live date (' || COALESCE(v_watch, '(none)') || ')');
  -- Now make it a one-day event on the live date (what the new Host sheet sends).
  v_err := pg_temp.ta_patch(f.o_event, f.o_owner, pg_temp.ta_payload('single', '[[2,"18:00","22:00"]]'));
  v_s := pg_temp.ta_state(f.o_event);
  PERFORM pg_temp.ta_assert(v_err IS NULL, 'a2b: multi -> single on the live date succeeds (' || COALESCE(v_err, 'ok') || ')');
  PERFORM pg_temp.ta_assert(NOT (v_s->>'multi')::boolean AND v_s #>> '{copy,whenMode}' = 'single'
    AND v_s #>> '{copy,when,date}' = pg_temp.ta_day(2) AND jsonb_typeof(v_s #> '{copy,multiDates}') = 'null',
    'a2b: single on day 2, copy single (' || (v_s->'copy')::text || ')');
  PERFORM pg_temp.ta_assert((SELECT count(*) FROM public.event_dates WHERE event_id = f.o_event AND status = 'active') = 1,
    'a2b: one active row (' || (v_s->'rows')::text || ')');
  PERFORM pg_temp.ta_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u WHERE u.event_id = f.o_event),
    'a2b: the watch is clear');
END $a2$;

-- a3: an event with paid orders.
DO $a3$
DECLARE f record; v_err text; v_before jsonb; v_after jsonb; v_d1 uuid; v_order uuid;
BEGIN
  SELECT * INTO f FROM pg_temp.ta_event('sold', true, '[[1,"18:00","22:00"],[2,"18:00","22:00"]]');
  SELECT id INTO v_d1 FROM public.event_dates WHERE event_id = f.o_event ORDER BY start_at LIMIT 1;
  INSERT INTO public.orders(id, event_id, buyer_email, buyer_name, buyer_phone_e164, total_cents, currency,
                            payment_method, payment_status, source, event_date_id)
    VALUES (gen_random_uuid(), f.o_event, 'ta@example.com', 'Guest', '+15550003281', 0, NULL, 'free', 'paid', 'online_checkout', v_d1)
    RETURNING id INTO v_order;
  INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, qr_token_hash, status, approval_status)
    VALUES (gen_random_uuid(), v_order, f.o_tt, f.o_event, 'mingla:v1:ticket:' || gen_random_uuid()::text,
            md5(gen_random_uuid()::text), 'valid', 'auto');
  v_before := pg_temp.ta_state(f.o_event);
  -- (a) unacknowledged switch to one day on the UNSOLD day: refused, nothing moves.
  v_err := pg_temp.ta_patch(f.o_event, f.o_owner, pg_temp.ta_payload('single', '[[2,"18:00","22:00"]]'));
  v_after := pg_temp.ta_state(f.o_event);
  PERFORM pg_temp.ta_assert(v_err IS NOT NULL, 'a3a: switch to one day with sales is refused (' || COALESCE(v_err, 'NO ERROR') || ')');
  PERFORM pg_temp.ta_assert(v_after = v_before, 'a3a: a refused save changes no column, copy or row');
  -- (b) acknowledged ("Refund all & proceed") switch to the SOLD day.
  v_err := pg_temp.ta_patch(f.o_event, f.o_owner, pg_temp.ta_payload('single', '[[1,"18:00","22:00"]]', true));
  v_after := pg_temp.ta_state(f.o_event);
  RAISE NOTICE 'OBSERVE a3b: acknowledged switch to the sold day: %', COALESCE(v_err, 'accepted');
  IF v_err IS NULL THEN
    PERFORM pg_temp.ta_assert(NOT (v_after->>'multi')::boolean AND v_after #>> '{copy,whenMode}' = 'single'
      AND v_after #>> '{copy,when,date}' = pg_temp.ta_day(1) AND jsonb_array_length(v_after->'rows') = 1
      AND (v_after #>> '{rows,0,id}')::uuid = v_d1,
      'a3b: accepted -> single on the sold day, same row id kept (' || v_after::text || ')');
    PERFORM pg_temp.ta_assert((SELECT event_date_id FROM public.orders WHERE id = v_order) = v_d1, 'a3b: the order anchor is kept');
  ELSE
    PERFORM pg_temp.ta_assert(v_after = v_before, 'a3b: refused -> nothing moved (' || v_err || ')');
  END IF;
END $a3$;

-- a4: a draft event.
DO $a4$
DECLARE f record; v_err text; v_before jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.ta_event('draft', true, '[[1,"18:00","22:00"]]');
  UPDATE public.events SET status = 'draft', visibility = 'draft' WHERE id = f.o_event;
  v_before := pg_temp.ta_state(f.o_event);
  v_err := pg_temp.ta_patch(f.o_event, f.o_owner, pg_temp.ta_payload('single', '[[1,"18:00","22:00"]]'));
  PERFORM pg_temp.ta_assert(v_err IS NOT NULL AND pg_temp.ta_state(f.o_event) = v_before,
    'a4: the live save refuses a draft and changes nothing (' || COALESCE(v_err, 'NO ERROR') || ')');
  PERFORM public.issue_3281_repair_one_date_multi_events();
  PERFORM pg_temp.ta_assert(pg_temp.ta_state(f.o_event) = v_before, 'a4: the repair ignores a broken-shaped draft');
  PERFORM pg_temp.ta_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u WHERE u.event_id = f.o_event),
    'a4: the watch ignores a draft');
END $a4$;

-- a5: local dates around UTC midnight (Lagos is UTC+1).
DO $a5$
DECLARE f record; v_err text; v_s jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.ta_event('midnight', true, '[[1,"00:30","04:00"],[2,"00:30","04:00"]]');
  v_err := pg_temp.ta_patch(f.o_event, f.o_owner, pg_temp.ta_payload('multi_date', '[[1,"00:30","04:00"],[3,"00:30","04:00"]]'));
  v_s := pg_temp.ta_state(f.o_event);
  PERFORM pg_temp.ta_assert(v_err IS NULL AND pg_temp.ta_copy_matches_rows(f.o_event)
    AND v_s #>> '{copy,multiDates,0,date}' = pg_temp.ta_day(1) AND v_s #>> '{copy,multiDates,0,startTime}' = '00:30',
    'a5: multi copy uses the LOCAL date/time (' || COALESCE(v_err, '') || (v_s #> '{copy,multiDates}')::text || ')');
  v_err := pg_temp.ta_patch(f.o_event, f.o_owner, pg_temp.ta_payload('single', '[[3,"00:30","04:00"]]'));
  v_s := pg_temp.ta_state(f.o_event);
  PERFORM pg_temp.ta_assert(v_err IS NULL AND v_s #>> '{copy,when,date}' = pg_temp.ta_day(3)
    AND v_s #>> '{copy,when,doorsOpen}' = '00:30' AND v_s #>> '{copy,when,timezone}' = 'Africa/Lagos',
    'a5b: single copy uses the LOCAL date/time (' || COALESCE(v_err, '') || (v_s #> '{copy,when}')::text || ')');
END $a5$;

-- a6: repair guards.
DO $a6$
DECLARE f record; g record; v_fb jsonb; v_gb jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.ta_event('onlycxl', true, '[[1,"18:00","22:00"]]');
  UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now() WHERE event_id = f.o_event;
  SELECT * INTO g FROM pg_temp.ta_event('recflag', true, '[[1,"18:00","22:00"]]');
  UPDATE public.events SET is_recurring = true WHERE id = g.o_event;
  v_fb := pg_temp.ta_state(f.o_event); v_gb := pg_temp.ta_state(g.o_event);
  PERFORM public.issue_3281_repair_one_date_multi_events();
  PERFORM pg_temp.ta_assert(pg_temp.ta_state(f.o_event) = v_fb, 'a6: a multi-date event whose only row is cancelled is not repaired');
  PERFORM pg_temp.ta_assert(pg_temp.ta_state(g.o_event) = v_gb, 'a6: a recurring-flagged event is not repaired');
  PERFORM pg_temp.ta_assert(EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u
      WHERE u.event_id = f.o_event AND u.reason = 'no_live_dates' AND u.live_dates = 0),
    'a6: the watch flags zero live dates');
END $a6$;

ROLLBACK;
