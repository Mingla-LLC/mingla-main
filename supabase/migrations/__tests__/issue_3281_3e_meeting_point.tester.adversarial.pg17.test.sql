-- issue #3281 3e (20290102013281): tester adversarial cases for the meeting point.
-- Runs on the fully replayed PG17 schema; client calls run as the real anon or
-- authenticated role; everything rolls back.
--
-- Cases (each fails when the named line of the migration is reverted):
--   T-1  roles: anon cannot call either send RPC or pg_my_experience_stops, or read
--        the table; the signed-in team cannot DELETE rows directly
--        (revert: a GRANT to anon, or a DELETE grant / write policy)
--   T-2  a paid order that was cancelled (no-refund tier keeps payment_status paid)
--        takes no per-booking send and is left out of a date send
--        (revert: "OR v_order.cancelled_at IS NOT NULL" / "AND o.cancelled_at IS NULL")
--   T-3  the date send picks bookings by their LOCAL date in the experience's zone
--        (Pacific/Auckland, UTC+13): 00:30 and 23:30 local on the day and an order
--        that only has an event date are in; 00:15 the next local day is out
--        (revert: drop "AT TIME ZONE v_zone", or the event-date fallback)
--   T-4  a per-booking send survives later date sends, including a per-booking send
--        of the very words the date send delivered; one notification per change
--        (revert: the "source = 'order'" flip on an unchanged per-booking send)
--   T-5  text limits count trimmed characters, not bytes
--        (revert: btrim before counting, or char_length -> octet_length)
--   T-6  guests: a buyer reads only their own order's meeting point (table and RPC);
--        refunded buyers and void-ticket holders read nothing; the holder of a
--        transferred ticket reads it but is never notified
--        (revert: the guest policy to "booked any order of the event")
--   T-7  revision and sentAt: unchanged keeps both, an edit moves the revision
--   T-8  date send refusals by role and shape
--   T-9  reminders: 24 h once per eligible member (never a scanner or a removed
--        member), at once for a booking made inside 2 h (once, never with the 2 h
--        one, never from a 24 h run), none once sent, none without a valid ticket
--        (revert: the "now" branch, the prior-2h check, the rank filter)
--   S-*  retest (rework): the #4473 shared-holder arm; see the S-* block
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 3e tester FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

CREATE FUNCTION pg_temp.act(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_uid IS NULL THEN '' ELSE
      json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
END $$;

-- Runs p_sql as p_uid under role p_role; returns the error text or NULL.
CREATE FUNCTION pg_temp.err_as(p_role text, p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_err text;
BEGIN
  PERFORM pg_temp.act(p_uid);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  RESET ROLE;
  RETURN v_err;
END $$;

-- Calls a send RPC as p_uid under the authenticated role; returns its jsonb.
CREATE FUNCTION pg_temp.call_as(p_uid uuid, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.act(p_uid);
  SET LOCAL ROLE authenticated;
  EXECUTE p_sql INTO v;
  RESET ROLE;
  RETURN v;
END $$;

CREATE FUNCTION pg_temp.sent_rows(p_order uuid) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer FROM public.notification_outbox
   WHERE category_key = 'buyer_meeting_point_sent' AND payload->>'order_id' = p_order::text
$$;
CREATE FUNCTION pg_temp.due_rows(p_order uuid, p_bucket text DEFAULT NULL) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer FROM public.notification_outbox
   WHERE category_key = 'business.meeting_point_due' AND payload->>'order_id' = p_order::text
     AND (p_bucket IS NULL OR payload->>'lead_bucket' = p_bucket)
$$;
CREATE FUNCTION pg_temp.mp(p_order uuid) RETURNS public.experience_meeting_points LANGUAGE sql STABLE AS $$
  SELECT * FROM public.experience_meeting_points WHERE order_id = p_order
$$;
CREATE FUNCTION pg_temp.o(p_k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('32813f00-0000-4000-8000-000000000' || p_k)::uuid
$$;

-- ---------------------------------------------------------------------------
-- Fixtures. Users: owner a1, event manager a2, scanner a3, removed event manager
-- a4, other brand owner a5, buyers a6 / a7 / a8, holder a9.
--   A: Pacific/Auckland experience, stop 0 host_sends (the date and isolation cases)
--   R: UTC experience, stop 0 host_sends (the reminders)
--   N: UTC experience without a host_sends stop
--   E: an event
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_brand uuid := '32813f00-0000-4000-8000-0000000000b1';
  u uuid;
  r record;
BEGIN
  FOREACH u IN ARRAY ARRAY[
    '32813f00-0000-4000-8000-0000000000a1', '32813f00-0000-4000-8000-0000000000a2',
    '32813f00-0000-4000-8000-0000000000a3', '32813f00-0000-4000-8000-0000000000a4',
    '32813f00-0000-4000-8000-0000000000a5', '32813f00-0000-4000-8000-0000000000a6',
    '32813f00-0000-4000-8000-0000000000a7', '32813f00-0000-4000-8000-0000000000a8',
    '32813f00-0000-4000-8000-0000000000a9']::uuid[] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, 'i3281f-' || u || '@example.test');
    INSERT INTO public.profiles(id, email) VALUES (u, 'i3281f-' || u || '@example.test') ON CONFLICT (id) DO NOTHING;
  END LOOP;
  INSERT INTO public.creator_accounts(id)
    VALUES ('32813f00-0000-4000-8000-0000000000a1'), ('32813f00-0000-4000-8000-0000000000a5')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, country_code)
    VALUES (v_brand, '32813f00-0000-4000-8000-0000000000a1', 'Tester brand', 'i3281f-brand', 'USD', 'NZ'),
           ('32813f00-0000-4000-8000-0000000000b2', '32813f00-0000-4000-8000-0000000000a5', 'Other', 'i3281f-other', 'USD', 'NZ');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at, removed_at)
    VALUES (v_brand, '32813f00-0000-4000-8000-0000000000a2', 'event_manager', now(), NULL),
           (v_brand, '32813f00-0000-4000-8000-0000000000a3', 'scanner', now(), NULL),
           (v_brand, '32813f00-0000-4000-8000-0000000000a4', 'event_manager', now() - interval '9 days', now() - interval '1 day');

  FOR r IN SELECT * FROM (VALUES
      ('32813f00-0000-4000-8000-000000000e01'::uuid, 'a', 'experience', 'Pacific/Auckland'),
      ('32813f00-0000-4000-8000-000000000e02'::uuid, 'r', 'experience', 'UTC'),
      ('32813f00-0000-4000-8000-000000000e03'::uuid, 'n', 'experience', 'UTC'),
      ('32813f00-0000-4000-8000-000000000e04'::uuid, 'e', 'event', 'UTC')) AS t(id, k, kind, zone) LOOP
    INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone,
        currency, published_at, experience_intents, theme)
      VALUES (r.id, v_brand, '32813f00-0000-4000-8000-0000000000a1', 'Tester ' || r.k, 'i3281f-' || r.k, r.kind,
        'scheduled', 'public', r.zone, 'USD', now(),
        CASE WHEN r.kind = 'experience' THEN ARRAY['group-fun'] ELSE ARRAY[]::text[] END, '{}'::jsonb);
    INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, is_unlimited, available_online, display_order)
      VALUES (r.id, 'Free', 0, 'USD', true, true, true, 0);
  END LOOP;
  -- A's dates: the master date, and a dated slot at 12:00 local on 10 Jan 2030.
  INSERT INTO public.event_dates(id, event_id, start_at, end_at, timezone, is_master)
    VALUES ('32813f00-0000-4000-8000-0000000000d1', '32813f00-0000-4000-8000-000000000e01',
            timestamptz '2030-01-10 12:00 Pacific/Auckland', timestamptz '2030-01-10 15:00 Pacific/Auckland',
            'Pacific/Auckland', true);
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
    SELECT id, now() + interval '1 day', now() + interval '10 days', 'UTC', true
      FROM public.events WHERE id IN ('32813f00-0000-4000-8000-000000000e02',
                                      '32813f00-0000-4000-8000-000000000e03',
                                      '32813f00-0000-4000-8000-000000000e04');

  INSERT INTO public.experience_stops(event_id, stop_order, place_id, place_name, address, city, country_code,
      lat, lng, address_visibility)
    VALUES ('32813f00-0000-4000-8000-000000000e01', 0, 'gp-f-a0', 'Wharf', '1 Secret Wharf', 'Auckland', 'NZ', -36.84, 174.76, 'host_sends'),
           ('32813f00-0000-4000-8000-000000000e01', 1, 'gp-f-a1', 'Bar', '2 After Lane', 'Auckland', 'NZ', -36.85, 174.77, 'after_booking'),
           ('32813f00-0000-4000-8000-000000000e02', 0, 'gp-f-r0', 'Gate', '3 Secret Gate', 'London', 'GB', 51.5, -0.1, 'host_sends'),
           ('32813f00-0000-4000-8000-000000000e03', 0, 'gp-f-n0', 'Hall', '4 Open Hall', 'London', 'GB', 51.6, -0.2, 'after_booking');

  -- Orders: k, event, buyer, payment status, booked start, event date, made, cancelled, ticket holder, ticket status
  FOR r IN SELECT * FROM (VALUES
      -- A (date cases)
      ('f01', 'e01', 'a6', 'paid', timestamptz '2030-01-10 00:30 Pacific/Auckland', NULL, NULL::interval, false, NULL, 'valid'),
      ('f02', 'e01', 'a7', 'paid', timestamptz '2030-01-10 23:30 Pacific/Auckland', NULL, NULL, false, 'a9', 'valid'),
      ('f03', 'e01', 'a8', 'paid', timestamptz '2030-01-11 00:15 Pacific/Auckland', NULL, NULL, false, NULL, 'valid'),
      ('f04', 'e01', 'a6', 'paid', NULL::timestamptz, 'd1', NULL, false, NULL, 'valid'),
      ('f05', 'e01', 'a8', 'paid', timestamptz '2030-01-10 18:00 Pacific/Auckland', NULL, NULL, true, NULL, 'void'),
      ('f06', 'e01', 'a7', 'refunded', timestamptz '2030-01-10 19:00 Pacific/Auckland', NULL, NULL, false, 'a9', 'void'),
      -- R (reminders); made = how long before now the booking was made
      ('f11', 'e02', 'a6', 'paid', now() + interval '24 hours' - interval '2 minutes', NULL, interval '3 days', false, NULL, 'valid'),
      ('f12', 'e02', 'a7', 'paid', now() + interval '50 minutes', NULL, interval '10 minutes', false, NULL, 'valid'),
      ('f13', 'e02', 'a8', 'paid', now() + interval '118 minutes', NULL, interval '1 minute', false, NULL, 'valid'),
      ('f14', 'e02', 'a6', 'paid', now() + interval '40 minutes', NULL, interval '5 minutes', false, NULL, 'valid'),
      ('f15', 'e02', 'a7', 'paid', now() + interval '45 minutes', NULL, interval '5 minutes', false, NULL, 'void'),
      ('f16', 'e02', 'a8', 'paid', now() + interval '70 minutes', NULL, interval '20 minutes', false, NULL, 'valid'),
      ('f17', 'e03', 'a6', 'paid', now() + interval '30 minutes', NULL, interval '5 minutes', false, NULL, 'valid'),
      -- E
      ('f21', 'e04', 'a6', 'paid', now() + interval '2 days', NULL, NULL, false, NULL, 'valid')
    ) AS t(k, ev, buyer, status, start_at, ed, made, cancelled, holder, ticket_status)
  LOOP
    INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, payment_status, source,
        booked_start_at, event_date_id, created_at, cancelled_at)
      VALUES (pg_temp.o(r.k), ('32813f00-0000-4000-8000-000000000' || r.ev)::uuid,
        ('32813f00-0000-4000-8000-0000000000' || r.buyer)::uuid, 'Tama Rangi', r.status, 'manual_import',
        r.start_at,
        CASE WHEN r.ed IS NULL THEN NULL ELSE ('32813f00-0000-4000-8000-0000000000' || r.ed)::uuid END,
        now() - COALESCE(r.made, interval '3 days'),
        CASE WHEN r.cancelled THEN now() END);
    INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code, holder_user_id)
      SELECT pg_temp.o(r.k), tt.event_id, tt.id, r.ticket_status, 'i3281f-qr-' || r.k,
             CASE WHEN r.holder IS NULL THEN NULL ELSE ('32813f00-0000-4000-8000-0000000000' || r.holder)::uuid END
        FROM public.ticket_types tt WHERE tt.event_id = ('32813f00-0000-4000-8000-000000000' || r.ev)::uuid;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- T-1 roles.
-- ---------------------------------------------------------------------------
SELECT pg_temp.ok(
  pg_temp.err_as('anon', NULL, format('SELECT public.biz_experience_send_meeting_point(%L, %L)', pg_temp.o('f01'), 'Hi')) LIKE '%permission denied%'
  AND pg_temp.err_as('anon', NULL, format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)',
        '32813f00-0000-4000-8000-000000000e01', '2030-01-10', 'Hi')) LIKE '%permission denied%'
  AND pg_temp.err_as('anon', NULL, format('SELECT public.pg_my_experience_stops(%L)', pg_temp.o('f01'))) LIKE '%permission denied%'
  AND pg_temp.err_as('anon', NULL, 'SELECT count(*) FROM public.experience_meeting_points') LIKE '%permission denied%',
  'T-1 anon cannot send, read the booked view or read the table');
SELECT pg_temp.ok(
  pg_temp.err_as('authenticated', '32813f00-0000-4000-8000-0000000000a1',
    'DELETE FROM public.experience_meeting_points') LIKE '%permission denied%',
  'T-1 the signed-in owner cannot delete meeting points directly');

-- ---------------------------------------------------------------------------
-- T-2 cancelled but still "paid".
-- ---------------------------------------------------------------------------
SELECT pg_temp.ok(
  pg_temp.err_as('authenticated', '32813f00-0000-4000-8000-0000000000a2',
    format('SELECT public.biz_experience_send_meeting_point(%L, %L)', pg_temp.o('f05'), 'Hi'))
    LIKE '%meeting_point_order_inactive%',
  'T-2 a cancelled order whose payment is still paid takes no meeting point');

-- ---------------------------------------------------------------------------
-- T-3 + T-4 the date send near midnight, and the per-booking override.
-- ---------------------------------------------------------------------------
DO $date$
DECLARE
  v_em uuid := '32813f00-0000-4000-8000-0000000000a2';
  v_ev uuid := '32813f00-0000-4000-8000-000000000e01';
  v jsonb;
BEGIN
  v := pg_temp.call_as(v_em, format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)',
         v_ev, '2030-01-10', 'Pier 3, by the blue crane'));
  PERFORM pg_temp.ok((v->>'orders')::int = 3 AND (v->>'sent')::int = 3,
    'T-3 the local day holds exactly three bookings (00:30, 23:30 and the event date), got ' || v::text);
  PERFORM pg_temp.ok(pg_temp.mp(pg_temp.o('f01')) IS NOT NULL AND (pg_temp.mp(pg_temp.o('f02'))).order_id IS NOT NULL
    AND (pg_temp.mp(pg_temp.o('f04'))).order_id IS NOT NULL,
    'T-3 00:30 local, 23:30 local and the event-date booking are in');
  PERFORM pg_temp.ok((pg_temp.mp(pg_temp.o('f03'))).order_id IS NULL,
    'T-3 00:15 on the next local day is out (it is still 10 Jan in UTC)');
  PERFORM pg_temp.ok((pg_temp.mp(pg_temp.o('f05'))).order_id IS NULL AND (pg_temp.mp(pg_temp.o('f06'))).order_id IS NULL,
    'T-2 the date send leaves out the cancelled-but-paid and the refunded booking');
  PERFORM pg_temp.ok(pg_temp.sent_rows(pg_temp.o('f01')) = 1 AND pg_temp.sent_rows(pg_temp.o('f02')) = 1
    AND pg_temp.sent_rows(pg_temp.o('f04')) = 1 AND pg_temp.sent_rows(pg_temp.o('f03')) = 0,
    'T-4 each booking on the day gets exactly one notification');

  -- f01 gets its own words.
  v := pg_temp.call_as(v_em, format('SELECT public.biz_experience_send_meeting_point(%L, %L)',
         pg_temp.o('f01'), 'Side door on Quay St'));
  PERFORM pg_temp.ok(v->>'status' = 'updated' AND (v->>'revision')::int = 2 AND pg_temp.sent_rows(pg_temp.o('f01')) = 2
    AND (pg_temp.mp(pg_temp.o('f01'))).source = 'order',
    'T-4 a per-booking edit after the date send is revision 2, one more notification, source order');

  -- f02 is sent the very words the date send gave it: nothing to send, but it is now its own.
  v := pg_temp.call_as(v_em, format('SELECT public.biz_experience_send_meeting_point(%L, %L)',
         pg_temp.o('f02'), '  Pier 3, by the blue crane '));
  PERFORM pg_temp.ok(v->>'status' = 'unchanged' AND (v->>'revision')::int = 1 AND pg_temp.sent_rows(pg_temp.o('f02')) = 1
    AND (pg_temp.mp(pg_temp.o('f02'))).source = 'order',
    'T-4 the same words per booking send nothing and make the booking its own, got ' || v::text);

  v := pg_temp.call_as(v_em, format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)',
         v_ev, '2030-01-10', 'Pier 4 now'));
  PERFORM pg_temp.ok((v->>'orders')::int = 3 AND (v->>'kept')::int = 2 AND (v->>'updated')::int = 1,
    'T-4 a later date send keeps both per-booking sends and updates the rest, got ' || v::text);
  PERFORM pg_temp.ok((pg_temp.mp(pg_temp.o('f01'))).meeting_point = 'Side door on Quay St'
    AND (pg_temp.mp(pg_temp.o('f02'))).meeting_point = 'Pier 3, by the blue crane'
    AND (pg_temp.mp(pg_temp.o('f04'))).meeting_point = 'Pier 4 now'
    AND pg_temp.sent_rows(pg_temp.o('f01')) = 2 AND pg_temp.sent_rows(pg_temp.o('f02')) = 1
    AND pg_temp.sent_rows(pg_temp.o('f04')) = 2,
    'T-4 the per-booking words win and only the changed booking is notified again');

  -- T-7 revision and sentAt on the booked view.
  PERFORM pg_temp.ok((pg_temp.mp(pg_temp.o('f04'))).revision = 2 AND (pg_temp.mp(pg_temp.o('f04'))).sent_at = now()
    AND (pg_temp.mp(pg_temp.o('f04'))).source = 'date',
    'T-7 a date edit moves the revision to 2 and stamps sentAt');
END
$date$;

-- ---------------------------------------------------------------------------
-- T-5 text limits.
-- ---------------------------------------------------------------------------
DO $text$
DECLARE
  v_em uuid := '32813f00-0000-4000-8000-0000000000a2';
  v jsonb;
  v_err text;
BEGIN
  v := pg_temp.call_as(v_em, format('SELECT public.biz_experience_send_meeting_point(%L, %L)',
         pg_temp.o('f03'), '   ' || repeat('x', 500) || '   '));
  PERFORM pg_temp.ok(v->>'status' = 'sent' AND char_length((pg_temp.mp(pg_temp.o('f03'))).meeting_point) = 500,
    'T-5 500 characters with spaces around them are accepted and stored trimmed');
  v := pg_temp.call_as(v_em, format('SELECT public.biz_experience_send_meeting_point(%L, %L)',
         pg_temp.o('f03'), repeat('é', 500)));
  PERFORM pg_temp.ok(v->>'status' = 'updated',
    'T-5 500 two-byte characters are 500 characters, not 1000 bytes');
  v_err := pg_temp.err_as('authenticated', v_em, format('SELECT public.biz_experience_send_meeting_point(%L, %L)',
         pg_temp.o('f03'), repeat('é', 501)));
  PERFORM pg_temp.ok(v_err LIKE '%meeting_point_text_invalid%', 'T-5 501 characters are refused, got ' || COALESCE(v_err, 'accepted'));
  v_err := pg_temp.err_as('authenticated', v_em, format('SELECT public.biz_experience_send_meeting_point(%L, NULL)', pg_temp.o('f03')));
  PERFORM pg_temp.ok(v_err LIKE '%meeting_point_text_invalid%', 'T-5 NULL text is refused, got ' || COALESCE(v_err, 'accepted'));
  PERFORM pg_temp.ok(pg_temp.sent_rows(pg_temp.o('f03')) = 2, 'T-5 refusals notify nobody');
END
$text$;

-- ---------------------------------------------------------------------------
-- T-6 guests read only their own.
-- ---------------------------------------------------------------------------
DO $guest$
DECLARE
  v_a6 uuid := '32813f00-0000-4000-8000-0000000000a6';
  v_a7 uuid := '32813f00-0000-4000-8000-0000000000a7';
  v_a9 uuid := '32813f00-0000-4000-8000-0000000000a9';
  v_ids text;
  v jsonb;
BEGIN
  -- a6 bought f01 and f04 on A; f02 (a7) and f03 (a8) also have rows.
  PERFORM pg_temp.act(v_a6);
  SET LOCAL ROLE authenticated;
  SELECT string_agg(right(order_id::text, 3), ',' ORDER BY order_id) INTO v_ids FROM public.experience_meeting_points;
  RESET ROLE;
  PERFORM pg_temp.ok(v_ids = 'f01,f04', 'T-6 a buyer reads only their own orders'' meeting points, got ' || COALESCE(v_ids, 'none'));
  PERFORM pg_temp.ok(
    pg_temp.err_as('authenticated', v_a6, format('SELECT public.pg_my_experience_stops(%L)', pg_temp.o('f02'))) LIKE '%order_not_found%',
    'T-6 a buyer cannot open another buyer''s booked view on the same experience');
  -- a7: refunded buyer of f06 (and buyer of f02).
  PERFORM pg_temp.ok(
    pg_temp.err_as('authenticated', v_a7, format('SELECT public.pg_my_experience_stops(%L)', pg_temp.o('f06'))) LIKE '%order_not_found%',
    'T-6 a refunded buyer cannot open the refunded order''s booked view');
  -- a9 holds a valid ticket on f02 (transferred) and a void one on f06.
  v := pg_temp.call_as(v_a9, format('SELECT public.pg_my_experience_stops(%L)', pg_temp.o('f02')));
  PERFORM pg_temp.ok(v#>>'{meetingPoint,text}' = 'Pier 3, by the blue crane'
    AND v#>>'{stops,0,address}' IS NULL AND v#>>'{stops,0,lat}' IS NULL
    AND v#>>'{stops,1,address}' = '2 After Lane',
    'T-6 the holder of a transferred ticket reads the meeting point, never the host_sends street, got ' || COALESCE(v::text, 'NULL'));
  PERFORM pg_temp.ok(
    pg_temp.err_as('authenticated', v_a9, format('SELECT public.pg_my_experience_stops(%L)', pg_temp.o('f06'))) LIKE '%order_not_found%',
    'T-6 a void ticket opens nothing');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox
                                  WHERE category_key = 'buyer_meeting_point_sent' AND user_id = v_a9),
    'T-6 only the buyer is notified, never the ticket holder');
  -- The holder sees no host_sends row in the table either.
  PERFORM pg_temp.act(v_a9);
  SET LOCAL ROLE authenticated;
  SELECT string_agg(place_name, ',' ORDER BY stop_order) INTO v_ids FROM public.experience_stops
   WHERE event_id = '32813f00-0000-4000-8000-000000000e01';
  RESET ROLE;
  PERFORM pg_temp.ok(v_ids = 'Bar', 'T-6 the holder reads the after-booking row only, got ' || COALESCE(v_ids, 'none'));
END
$guest$;

-- ---------------------------------------------------------------------------
-- T-8 date send refusals.
-- ---------------------------------------------------------------------------
SELECT pg_temp.ok(
  pg_temp.err_as('authenticated', w.uid, w.q) LIKE '%' || w.expect || '%',
  'T-8 ' || w.label || ' -> ' || w.expect || ', got ' || COALESCE(pg_temp.err_as('authenticated', w.uid, w.q), 'accepted'))
FROM (VALUES
  ('another brand''s owner', '32813f00-0000-4000-8000-0000000000a5'::uuid,
   format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813f00-0000-4000-8000-000000000e01', '2030-01-10', 'x'),
   'experience_not_found'),
  ('a removed event manager', '32813f00-0000-4000-8000-0000000000a4',
   format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813f00-0000-4000-8000-000000000e01', '2030-01-10', 'x'),
   'experience_not_found'),
  ('a scanner', '32813f00-0000-4000-8000-0000000000a3',
   format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813f00-0000-4000-8000-000000000e01', '2030-01-10', 'x'),
   'meeting_point_forbidden'),
  ('a guest', '32813f00-0000-4000-8000-0000000000a6',
   format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813f00-0000-4000-8000-000000000e01', '2030-01-10', 'x'),
   'experience_not_found'),
  ('an event', '32813f00-0000-4000-8000-0000000000a2',
   format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813f00-0000-4000-8000-000000000e04', '2030-01-10', 'x'),
   'meeting_point_not_experience'),
  ('no host_sends stop', '32813f00-0000-4000-8000-0000000000a2',
   format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813f00-0000-4000-8000-000000000e03', '2030-01-10', 'x'),
   'meeting_point_not_needed'),
  ('no date', '32813f00-0000-4000-8000-0000000000a2',
   format('SELECT public.biz_experience_send_meeting_point_to_date(%L, NULL, %L)', '32813f00-0000-4000-8000-000000000e01', 'x'),
   'meeting_point_date_invalid'),
  ('an empty day', '32813f00-0000-4000-8000-0000000000a2',
   format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813f00-0000-4000-8000-000000000e01', '2030-02-01', 'x'),
   'meeting_point_no_bookings'),
  ('blank words', '32813f00-0000-4000-8000-0000000000a2',
   format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813f00-0000-4000-8000-000000000e01', '2030-01-10', '    '),
   'meeting_point_text_invalid'),
  ('a removed event manager, one booking', '32813f00-0000-4000-8000-0000000000a4',
   format('SELECT public.biz_experience_send_meeting_point(%L, %L)', pg_temp.o('f03'), 'x'),
   'order_not_found')
) AS w(label, uid, q, expect);

-- ---------------------------------------------------------------------------
-- T-9 reminders (experience R, UTC). f11: 24 h window. f12: made 10 min before a
-- start 50 min away. f13: made 1 min before a start 118 min away (inside this run's
-- 2 h window). f14: sent already. f15: no valid ticket. f16: a 2 h reminder already
-- went out. f17: no host_sends stop.
-- ---------------------------------------------------------------------------
INSERT INTO public.notification_outbox(category_key, user_id, brand_id, payload, idempotency_key)
SELECT 'business.meeting_point_due', u, '32813f00-0000-4000-8000-0000000000b1',
       jsonb_build_object('order_id', pg_temp.o('f16'), 'lead_bucket', '2h'),
       'business.meeting_point_due:' || pg_temp.o('f16') || ':' || u || ':2h'
  FROM unnest(ARRAY['32813f00-0000-4000-8000-0000000000a1', '32813f00-0000-4000-8000-0000000000a2']::uuid[]) u;
SELECT pg_temp.call_as('32813f00-0000-4000-8000-0000000000a2',
  format('SELECT public.biz_experience_send_meeting_point(%L, %L)', pg_temp.o('f14'), 'Gate 2'));

SELECT public.pg_notify_reminders_enqueue(24, '24h', 30);
SELECT pg_temp.ok(pg_temp.due_rows(pg_temp.o('f11'), '24h') = 2
  AND (SELECT array_agg(user_id ORDER BY user_id) FROM public.notification_outbox
        WHERE category_key = 'business.meeting_point_due' AND payload->>'order_id' = pg_temp.o('f11')::text)
      = ARRAY['32813f00-0000-4000-8000-0000000000a1', '32813f00-0000-4000-8000-0000000000a2']::uuid[],
  'T-9 the 24 h reminder reaches the owner and the event manager only (no scanner, no removed member)');
SELECT pg_temp.ok(pg_temp.due_rows(pg_temp.o('f12')) = 0 AND pg_temp.due_rows(pg_temp.o('f13')) = 0,
  'T-9 a 24 h run never sends the at-once reminder');

SELECT public.pg_notify_reminders_enqueue(2, '2h', 30);
SELECT public.pg_notify_reminders_enqueue(2, '2h', 30);
SELECT public.pg_notify_reminders_enqueue(24, '24h', 30);
SELECT pg_temp.ok(pg_temp.due_rows(pg_temp.o('f12'), 'now') = 2 AND pg_temp.due_rows(pg_temp.o('f12')) = 2,
  'T-9 a booking made inside 2 h gets one at-once reminder per member across repeated runs');
SELECT pg_temp.ok(
  (SELECT bool_and(payload->>'body' LIKE 'Send the meeting point to Tama for %'
                   AND payload->>'deep_link' = 'mingla-business://event/32813f00-0000-4000-8000-000000000e02/orders/' || pg_temp.o('f12'))
     FROM public.notification_outbox WHERE category_key = 'business.meeting_point_due' AND payload->>'order_id' = pg_temp.o('f12')::text),
  'T-9 the at-once reminder names the guest and opens the order');
SELECT pg_temp.ok(pg_temp.due_rows(pg_temp.o('f13'), '2h') = 2 AND pg_temp.due_rows(pg_temp.o('f13'), 'now') = 0,
  'T-9 inside the 2 h window it is the 2 h reminder, never both');
SELECT pg_temp.ok(pg_temp.due_rows(pg_temp.o('f16'), 'now') = 0,
  'T-9 no at-once reminder after a 2 h one for the same member');
SELECT pg_temp.ok(pg_temp.due_rows(pg_temp.o('f14')) = 0 AND pg_temp.due_rows(pg_temp.o('f15')) = 0
  AND pg_temp.due_rows(pg_temp.o('f17')) = 0 AND pg_temp.due_rows(pg_temp.o('f11')) = 2,
  'T-9 none once sent, none without a valid ticket, none without a host_sends stop; no duplicates');

-- ---------------------------------------------------------------------------
-- S-*: retest of the #4473 shared-holder arm (3d experience_stops policy and 3e
-- issue_3281_caller_booked_order). On A (stop 0 host_sends, stop 1 after_booking).
-- Users: order owner b1, live proven holder b2, wrong-kind holder b4, refunded-order
-- holder b5, holder of an order on R b6.
--   S-1  a live proven holder reads its own order's booked view and the after-booking
--        street, never the "I'll send it" street, and never another order's meeting
--        point or booked view (revert: s.source_id = p_order_id)
--   S-2  once the holder no longer proves the purchase contact (not revoked yet), it
--        reads nothing (revert: issue_4473_holder_proves in either arm)
--   S-3  a holder row of another kind that names the order reads nothing
--        (revert: s.kind = 'order' in either arm)
--   S-4  a holder of a refunded order reads nothing (revert: the payment_status check)
--   S-5  a holder of an order on another experience reads none of A's streets
--        (revert: o.event_id = e.id in the 3d arm)
-- ---------------------------------------------------------------------------
DO $s_fix$
DECLARE
  u uuid;
  r record;
BEGIN
  FOREACH u IN ARRAY ARRAY['32813f00-0000-4000-8000-0000000000b3', '32813f00-0000-4000-8000-0000000000b4',
                           '32813f00-0000-4000-8000-0000000000b5', '32813f00-0000-4000-8000-0000000000b6',
                           '32813f00-0000-4000-8000-0000000000b7', '32813f00-0000-4000-8000-0000000000b8']::uuid[] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, 'i3281s-' || u || '@example.test');
    INSERT INTO public.profiles(id, email) VALUES (u, 'i3281s-' || u || '@example.test') ON CONFLICT (id) DO NOTHING;
  END LOOP;
  -- b3 owns the orders; b4..b8 prove the purchase contact.
  INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via)
    SELECT x.uid, 'email', 'i3281s-shared@example.test', 'email_code'
      FROM unnest(ARRAY['32813f00-0000-4000-8000-0000000000b3', '32813f00-0000-4000-8000-0000000000b4',
                        '32813f00-0000-4000-8000-0000000000b5', '32813f00-0000-4000-8000-0000000000b6',
                        '32813f00-0000-4000-8000-0000000000b7', '32813f00-0000-4000-8000-0000000000b8']::uuid[]) AS x(uid);
  FOR r IN SELECT * FROM (VALUES
      ('c31', 'e01', 'paid'), ('c32', 'e01', 'refunded'), ('c33', 'e02', 'paid')) AS t(k, ev, status)
  LOOP
    INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, payment_status, source,
        booked_start_at, created_at)
      VALUES (('32813f00-0000-4000-8000-000000000' || r.k)::uuid, ('32813f00-0000-4000-8000-000000000' || r.ev)::uuid,
        '32813f00-0000-4000-8000-0000000000b3', 'Ada Obi', 'i3281s-shared@example.test', r.status,
        'manual_import', timestamptz '2030-01-10 13:00 Pacific/Auckland', now() - interval '3 days');
    INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code)
      SELECT ('32813f00-0000-4000-8000-000000000' || r.k)::uuid, tt.event_id, tt.id,
             CASE WHEN r.status = 'paid' THEN 'valid' ELSE 'void' END, 'i3281s-qr-' || r.k
        FROM public.ticket_types tt WHERE tt.event_id = ('32813f00-0000-4000-8000-000000000' || r.ev)::uuid;
  END LOOP;
  INSERT INTO public.purchase_shared_holders(kind, source_id, user_id) VALUES
    ('order', '32813f00-0000-4000-8000-000000000c31', '32813f00-0000-4000-8000-0000000000b4'),
    ('order', '32813f00-0000-4000-8000-000000000c31', '32813f00-0000-4000-8000-0000000000b8'),
    ('order', '32813f00-0000-4000-8000-000000000c32', '32813f00-0000-4000-8000-0000000000b6'),
    ('order', '32813f00-0000-4000-8000-000000000c33', '32813f00-0000-4000-8000-0000000000b7');
END
$s_fix$;

-- A wrong-kind row cannot be written through the #4473 guard; written here past it.
ALTER TABLE public.purchase_shared_holders DISABLE TRIGGER purchase_shared_holders_4473_guard;
INSERT INTO public.purchase_shared_holders(kind, source_id, user_id)
  VALUES ('reservation', '32813f00-0000-4000-8000-000000000c31', '32813f00-0000-4000-8000-0000000000b5');
ALTER TABLE public.purchase_shared_holders ENABLE TRIGGER purchase_shared_holders_4473_guard;
-- b8 stops proving the purchase contact (the sweep has not revoked it yet).
DELETE FROM public.account_claim_contacts
 WHERE user_id = '32813f00-0000-4000-8000-0000000000b8' AND value = 'i3281s-shared@example.test';
-- Both A orders get a meeting point.
SELECT pg_temp.call_as('32813f00-0000-4000-8000-0000000000a2',
  format('SELECT public.biz_experience_send_meeting_point(%L, %L)', '32813f00-0000-4000-8000-000000000c31', 'Shared gate.')) IS NOT NULL;
SELECT pg_temp.call_as('32813f00-0000-4000-8000-0000000000a2',
  format('SELECT public.biz_experience_send_meeting_point(%L, %L)', pg_temp.o('f01'), 'Own gate.')) IS NOT NULL;

-- What p_uid reads: A's streets directly, the meeting points of p_order and f01, and
-- whether pg_my_experience_stops answers for p_order and f01.
CREATE FUNCTION pg_temp.s_reads(p_uid uuid, p_order uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_streets text; v_mine integer; v_other integer; v_rpc text; v_rpc_other text;
BEGIN
  PERFORM pg_temp.act(p_uid);
  SET LOCAL ROLE authenticated;
  SELECT COALESCE(string_agg(address, '|' ORDER BY stop_order), '') INTO v_streets
    FROM public.experience_stops WHERE event_id = '32813f00-0000-4000-8000-000000000e01';
  SELECT count(*) INTO v_mine FROM public.experience_meeting_points WHERE order_id = p_order;
  SELECT count(*) INTO v_other FROM public.experience_meeting_points WHERE order_id = pg_temp.o('f01');
  RESET ROLE;
  v_rpc := COALESCE(pg_temp.err_as('authenticated', p_uid,
    format('SELECT public.pg_my_experience_stops(%L)', p_order)), 'ok');
  v_rpc_other := COALESCE(pg_temp.err_as('authenticated', p_uid,
    format('SELECT public.pg_my_experience_stops(%L)', pg_temp.o('f01'))), 'ok');
  RETURN v_streets || ' mp=' || v_mine || ' other_mp=' || v_other
    || ' rpc=' || CASE WHEN v_rpc = 'ok' THEN 'ok' ELSE 'refused' END
    || ' other_rpc=' || CASE WHEN v_rpc_other = 'ok' THEN 'ok' ELSE 'refused' END;
END $$;

SELECT pg_temp.ok(pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b4', '32813f00-0000-4000-8000-000000000c31')
    = '2 After Lane mp=1 other_mp=0 rpc=ok other_rpc=refused',
  'S-1 a live proven holder reads its order and the after-booking street only, got '
  || pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b4', '32813f00-0000-4000-8000-000000000c31'));
SELECT pg_temp.ok(pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b8', '32813f00-0000-4000-8000-000000000c31')
    = ' mp=0 other_mp=0 rpc=refused other_rpc=refused',
  'S-2 a holder that no longer proves the contact reads nothing, got '
  || pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b8', '32813f00-0000-4000-8000-000000000c31'));
SELECT pg_temp.ok(pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b5', '32813f00-0000-4000-8000-000000000c31')
    = ' mp=0 other_mp=0 rpc=refused other_rpc=refused',
  'S-3 a holder row of another kind reads nothing, got '
  || pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b5', '32813f00-0000-4000-8000-000000000c31'));
SELECT pg_temp.ok(pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b6', '32813f00-0000-4000-8000-000000000c32')
    = ' mp=0 other_mp=0 rpc=refused other_rpc=refused',
  'S-4 a holder of a refunded order reads nothing, got '
  || pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b6', '32813f00-0000-4000-8000-000000000c32'));
SELECT pg_temp.ok(pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b7', '32813f00-0000-4000-8000-000000000c33')
    LIKE ' mp=0 other_mp=0 %other_rpc=refused',
  'S-5 a holder of an order on another experience reads none of A''s streets, got '
  || pg_temp.s_reads('32813f00-0000-4000-8000-0000000000b7', '32813f00-0000-4000-8000-000000000c33'));

ROLLBACK;
