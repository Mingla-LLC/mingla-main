-- issue #3281 3e (20290102013281): "I'll send it" always has a way out. The host sends
-- a booking (or every booking on a date) its meeting point; the guest is notified and
-- reads it; while it is unsent the host is reminded and the guest is told who to ask.
-- Runs on the fully replayed PG17 schema; every call runs as the real caller role;
-- everything rolls back.
--
-- MINGLA-INVARIANT: I-3281-MEETING-POINT-NEVER-DEAD-END | issue #3281 | an experience booking whose stop is "I'll send it" always has a way out: the host team (event manager and up) can send it per booking or to every booking on a date, each guest is notified once per revision (the text in email only), the booked view says not_sent / dueSoon from 24 h before the start so the guest is pointed at the host, and the host team is reminded 24 h and 2 h before and at once for a booking made inside 2 h, never after it is sent (S-*, B-*, V-*, P-*, R-*, Q-*, G-*)
--
-- Cases (each fails when its fix lines are reverted):
--   S-1..S-5  per-booking send: row + one outbox row (country code, ids, text for the
--             email); same text sends nothing; an edit is revision 2 + one row; every
--             refusal; no direct writes
--   B-1..B-5  send to everyone on a date: each guest their own row; a per-booking send
--             is kept by a later date send; same text sends nothing; refusals
--   V-1..V-3  the booked view: streets for public / after_booking, area + state for
--             host_sends, dueSoon from 24 h; pg_my_experience_stops only for the buyer
--             or a valid/used ticket holder (transferred ticket: the holder reads it,
--             only the buyer is notified)
--   P-1       table RLS: the guest reads only their own order's row; the team reads all
--   R-1..R-5  24 h / 2 h host reminders per team member (event manager and up),
--             idempotent, none when sent / not needed / cancelled
--   Q-1..Q-3  a booking made inside 2 h: an at-once reminder, once per order, never
--             together with the 2 h one
--   G-1       grants and categories
--   K-1       a cancelled order that still says paid: its buyer and ticket holder read
--             no meeting point, booked view or after-booking street (revert: the
--             cancelled checks in issue_3281_caller_booked_order /
--             issue_3281_caller_booked_experience)
--   E-1..E-3  20290102023281: a buyer with both a phone and an email gets the email on
--             its own row (no user, so no second push), the phone row is unchanged;
--             an email-only or phone-only order still gets exactly one row; an edit
--             sends the email again (revert: the email-only INSERT in
--             issue_3281_write_meeting_point)
--   K-2       meeting point words that are only whitespace, invisible or control
--             characters are refused (revert: issue_3281_meeting_point_text_ok)
--   K-4       meeting point words made only of blank-looking or format characters
--             (Braille blank, Hangul fillers, variation selectors, the combining
--             grapheme joiner, tag characters, soft hyphen, word joiner, bidi
--             isolates) are refused; real words with a variation selector are sent
--             (revert: the listed characters in issue_3281_meeting_point_text_ok)
--   K-3       a live #4473 shared holder reads the booked view and the after-booking
--             street; revoked, or once the order is cancelled, nothing (revert: the
--             shared-holder arm)
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 3e FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

CREATE FUNCTION pg_temp.act(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_uid IS NULL THEN '' ELSE
      json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
END $$;

-- Runs p_sql as p_uid (authenticated) and returns the error, or NULL.
CREATE FUNCTION pg_temp.err_as(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.act(p_uid);
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;

CREATE FUNCTION pg_temp.send(p_uid uuid, p_order uuid, p_text text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.act(p_uid);
  RETURN public.biz_experience_send_meeting_point(p_order, p_text);
END $$;

CREATE FUNCTION pg_temp.send_date(p_uid uuid, p_event uuid, p_date date, p_text text) RETURNS jsonb
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.act(p_uid);
  RETURN public.biz_experience_send_meeting_point_to_date(p_event, p_date, p_text);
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

-- ---------------------------------------------------------------------------
-- Fixtures. Users: owner a1, event manager a2, scanner a3 (read rank only), another
-- brand's owner a4, buyer a5, ticket holder a6, stranger a7, second buyer a8.
-- X: experience (Africa/Lagos) with stops s0 after_booking, s1 host_sends.
-- N: experience with no host_sends stop. E: an event.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_owner uuid := '32813e00-0000-4000-8000-0000000000a1';
  v_em uuid := '32813e00-0000-4000-8000-0000000000a2';
  v_scanner uuid := '32813e00-0000-4000-8000-0000000000a3';
  v_outsider uuid := '32813e00-0000-4000-8000-0000000000a4';
  v_buyer uuid := '32813e00-0000-4000-8000-0000000000a5';
  v_holder uuid := '32813e00-0000-4000-8000-0000000000a6';
  v_stranger uuid := '32813e00-0000-4000-8000-0000000000a7';
  v_buyer2 uuid := '32813e00-0000-4000-8000-0000000000a8';
  v_brand uuid := '32813e00-0000-4000-8000-0000000000b1';
  v_x uuid := '32813e00-0000-4000-8000-000000000e01';
  v_n uuid := '32813e00-0000-4000-8000-000000000e02';
  v_e uuid := '32813e00-0000-4000-8000-000000000e03';
  v_day3 timestamptz := date_trunc('day', (now() + interval '3 days') AT TIME ZONE 'Africa/Lagos')
                        AT TIME ZONE 'Africa/Lagos' + interval '11 hours';
  u uuid;
  r record;
BEGIN
  FOREACH u IN ARRAY ARRAY[v_owner, v_em, v_scanner, v_outsider, v_buyer, v_holder, v_stranger, v_buyer2] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, 'i3281e-' || u || '@example.test');
    INSERT INTO public.profiles(id, email) VALUES (u, 'i3281e-' || u || '@example.test') ON CONFLICT (id) DO NOTHING;
  END LOOP;
  INSERT INTO public.creator_accounts(id) VALUES (v_owner), (v_outsider) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, country_code)
    VALUES (v_brand, v_owner, 'Meeting point brand', 'i3281e-brand', 'NGN', 'NG'),
           ('32813e00-0000-4000-8000-0000000000b2', v_outsider, 'Other brand', 'i3281e-other', 'NGN', 'NG');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
    VALUES (v_brand, v_em, 'event_manager', now()), (v_brand, v_scanner, 'scanner', now());

  FOR r IN SELECT * FROM (VALUES (v_x, 'x', 'experience'), (v_n, 'n', 'experience'), (v_e, 'e', 'event'))
      AS t(id, k, kind) LOOP
    INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone,
        currency, published_at, experience_intents, theme)
      VALUES (r.id, v_brand, v_owner, 'Meeting ' || r.k, 'i3281e-' || r.k, r.kind, 'scheduled', 'public',
        'Africa/Lagos', 'NGN', now(),
        CASE WHEN r.kind = 'experience' THEN ARRAY['group-fun'] ELSE ARRAY[]::text[] END,
        '{}'::jsonb);
    INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
      VALUES (r.id, now() + interval '1 day', now() + interval '10 days', 'Africa/Lagos', true);
    INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, is_unlimited,
        available_online, display_order)
      VALUES (r.id, 'Free', 0, 'NGN', true, true, true, 0);
  END LOOP;

  INSERT INTO public.experience_stops(event_id, stop_order, place_id, place_name, address, city, country_code,
      lat, lng, address_visibility)
    VALUES (v_x, 0, 'gp-e-x0', 'Market gate', '1 Booked Road', 'Lagos', 'NG', 6.4512345, 3.3912345, 'after_booking'),
           (v_x, 1, 'gp-e-x1', 'The yard', '2 Hidden Yard', 'Lagos', 'NG', 6.4623456, 3.4023456, 'host_sends'),
           (v_n, 0, 'gp-e-n0', 'Open hall', '3 Open Street', 'Lagos', 'NG', 6.5, 3.4, 'after_booking');

  -- Orders on X (k: purpose), all with a valid ticket unless noted.
  FOR r IN SELECT * FROM (VALUES
      ('f01', v_x, v_buyer, 'paid', now() + interval '2 days', v_holder, 'valid'),     -- per-booking send; holder
      ('f02', v_x, NULL::uuid, 'paid', v_day3, NULL::uuid, 'valid'),                  -- date send; guest checkout by phone
      ('f03', v_x, v_buyer, 'paid', v_day3 + interval '2 hours', NULL::uuid, 'valid'),-- date send
      ('f04', v_x, v_buyer, 'paid', v_day3 + interval '1 day', NULL::uuid, 'valid'),  -- another date
      ('f05', v_x, v_buyer, 'cancelled', now() + interval '24 hours' - interval '2 minutes', NULL::uuid, 'void'),
      ('f06', v_x, v_buyer, 'refunded', now() + interval '2 days', v_stranger, 'refunded'),
      ('f08', v_x, v_buyer2, 'paid', now() + interval '24 hours' - interval '2 minutes', NULL::uuid, 'valid'),
      ('f09', v_x, v_buyer2, 'paid', now() + interval '24 hours' - interval '1 minute', NULL::uuid, 'valid'),
      ('f10', v_x, v_buyer2, 'paid', now() + interval '2 hours' - interval '2 minutes', NULL::uuid, 'valid'),
      ('f20', v_n, v_buyer, 'paid', now() + interval '24 hours' - interval '2 minutes', NULL::uuid, 'valid'),
      ('f30', v_e, v_buyer, 'paid', now() + interval '2 days', NULL::uuid, 'valid')
    ) AS t(k, ev, buyer, status, start_at, holder, ticket_status)
  LOOP
    INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, buyer_phone_e164,
        payment_status, source, booked_start_at, created_at)
      VALUES (('32813e00-0000-4000-8000-000000000' || r.k)::uuid, r.ev, r.buyer, 'Ada Obi',
        NULL,  -- a signed-in buyer: reached through the app (no unproved contact on the order)
        CASE WHEN r.buyer IS NULL THEN '+2348012345678' END,
        r.status, 'manual_import', r.start_at, now() - interval '3 days');
    INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code, holder_user_id)
      SELECT ('32813e00-0000-4000-8000-000000000' || r.k)::uuid, r.ev, tt.id, r.ticket_status,
             'i3281e-qr-' || r.k, r.holder
        FROM public.ticket_types tt WHERE tt.event_id = r.ev;
  END LOOP;
  UPDATE public.orders SET cancelled_at = now() WHERE id = '32813e00-0000-4000-8000-000000000f05';
END
$$;

-- ---------------------------------------------------------------------------
-- S-*: one booking.
-- ---------------------------------------------------------------------------
DO $send$
DECLARE
  v_em uuid := '32813e00-0000-4000-8000-0000000000a2';
  v_o1 uuid := '32813e00-0000-4000-8000-000000000f01';
  v_res jsonb;
  v_row record;
BEGIN
  v_res := pg_temp.send(v_em, v_o1, '  Meet at the blue gate, 2 Hidden Yard. Call 0801 234 5678.  ');
  PERFORM pg_temp.ok(v_res->>'status' = 'sent' AND (v_res->>'revision')::int = 1,
    'S-1 the event manager sends a booking its meeting point, got ' || v_res::text);
  SELECT * INTO v_row FROM public.experience_meeting_points WHERE order_id = v_o1;
  PERFORM pg_temp.ok(v_row.meeting_point = 'Meet at the blue gate, 2 Hidden Yard. Call 0801 234 5678.'
    AND v_row.sent_by = v_em AND v_row.source = 'order',
    'S-1 the row holds the trimmed text, who sent it, and source order');
  PERFORM pg_temp.ok(pg_temp.sent_rows(v_o1) = 1, 'S-1 one buyer_meeting_point_sent row');
  SELECT * INTO v_row FROM public.notification_outbox
   WHERE idempotency_key = 'buyer_meeting_point_sent:' || v_o1 || ':1';
  PERFORM pg_temp.ok(v_row.user_id = '32813e00-0000-4000-8000-0000000000a5'
    AND v_row.country_code IS NULL AND v_row.contact IS NULL AND (v_row.payload->>'claimed')::boolean
    AND v_row.payload->>'meeting_point' LIKE 'Meet at the blue gate%'
    AND v_row.payload->>'timezone' = 'Africa/Lagos'
    AND v_row.payload ? 'reserved_for' AND (v_row.payload->>'revision')::int = 1,
    'S-1 the row goes to the buyer (not the holder), with the contact, zone, start and text, got '
    || COALESCE(v_row.user_id::text, '-') || ' ' || COALESCE(v_row.country_code, '-') || ' ' || COALESCE(v_row.payload::text, '-'));

  v_res := pg_temp.send(v_em, v_o1, 'Meet at the blue gate, 2 Hidden Yard. Call 0801 234 5678.');
  PERFORM pg_temp.ok(v_res->>'status' = 'unchanged' AND pg_temp.sent_rows(v_o1) = 1,
    'S-2 the same text sends nothing, got ' || v_res::text);

  v_res := pg_temp.send('32813e00-0000-4000-8000-0000000000a1', v_o1, 'Blue gate moved: use the side door.');
  PERFORM pg_temp.ok(v_res->>'status' = 'updated' AND (v_res->>'revision')::int = 2
    AND pg_temp.sent_rows(v_o1) = 2
    AND EXISTS (SELECT 1 FROM public.notification_outbox
                 WHERE idempotency_key = 'buyer_meeting_point_sent:' || v_o1 || ':2'),
    'S-3 an edit (by the owner) is revision 2 with one more notification');
END
$send$;

SELECT pg_temp.ok(
  pg_temp.err_as(w.uid, format('SELECT public.biz_experience_send_meeting_point(%L, %L)', w.ord, w.txt)) LIKE '%' || w.expect || '%',
  'S-4 ' || w.label || ' -> ' || w.expect || ', got '
  || COALESCE(pg_temp.err_as(w.uid, format('SELECT public.biz_experience_send_meeting_point(%L, %L)', w.ord, w.txt)), 'accepted'))
FROM (VALUES
  ('signed out', NULL::uuid, '32813e00-0000-4000-8000-000000000f01'::uuid, 'Hi', 'not_authenticated'),
  ('another brand', '32813e00-0000-4000-8000-0000000000a4', '32813e00-0000-4000-8000-000000000f01', 'Hi', 'order_not_found'),
  ('a guest', '32813e00-0000-4000-8000-0000000000a5', '32813e00-0000-4000-8000-000000000f01', 'Hi', 'order_not_found'),
  ('scanner', '32813e00-0000-4000-8000-0000000000a3', '32813e00-0000-4000-8000-000000000f01', 'Hi', 'meeting_point_forbidden'),
  ('unknown order', '32813e00-0000-4000-8000-0000000000a2', gen_random_uuid(), 'Hi', 'order_not_found'),
  ('no host_sends stop', '32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f20', 'Hi', 'meeting_point_not_needed'),
  ('an event', '32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f30', 'Hi', 'meeting_point_not_experience'),
  ('cancelled order', '32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f05', 'Hi', 'meeting_point_order_inactive'),
  ('refunded order', '32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f06', 'Hi', 'meeting_point_order_inactive'),
  ('blank text', '32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f04', '   ', 'meeting_point_text_invalid'),
  ('501 characters', '32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f04', repeat('a', 501), 'meeting_point_text_invalid')
) AS w(label, uid, ord, txt, expect);

-- S-5: no direct writes, even by the team.
SELECT pg_temp.act('32813e00-0000-4000-8000-0000000000a2');
SET LOCAL ROLE authenticated;
CREATE FUNCTION pg_temp.direct(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN 'wrote'; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END $$;
SELECT pg_temp.ok(
  pg_temp.direct($q$INSERT INTO public.experience_meeting_points(order_id, event_id, meeting_point, sent_at, sent_by)
    VALUES ('32813e00-0000-4000-8000-000000000f04', '32813e00-0000-4000-8000-000000000e01', 'x', now(),
            '32813e00-0000-4000-8000-0000000000a2')$q$) LIKE '%permission denied%'
  AND pg_temp.direct($q$UPDATE public.experience_meeting_points SET meeting_point = 'x'$q$) LIKE '%permission denied%',
  'S-5 the table takes no direct INSERT or UPDATE from app clients');
RESET ROLE;

-- ---------------------------------------------------------------------------
-- B-*: every booking on one date.
-- ---------------------------------------------------------------------------
DO $bulk$
DECLARE
  v_em uuid := '32813e00-0000-4000-8000-0000000000a2';
  v_x uuid := '32813e00-0000-4000-8000-000000000e01';
  v_o2 uuid := '32813e00-0000-4000-8000-000000000f02';
  v_o3 uuid := '32813e00-0000-4000-8000-000000000f03';
  v_o4 uuid := '32813e00-0000-4000-8000-000000000f04';
  v_day date := ((now() + interval '3 days') AT TIME ZONE 'Africa/Lagos')::date;
  v_res jsonb;
BEGIN
  v_res := pg_temp.send_date(v_em, v_x, v_day, 'Everyone meet at the market gate.');
  PERFORM pg_temp.ok((v_res->>'orders')::int = 2 AND (v_res->>'sent')::int = 2 AND (v_res->>'kept')::int = 0,
    'B-1 the date send reaches the two bookings on that date, got ' || v_res::text);
  PERFORM pg_temp.ok(pg_temp.sent_rows(v_o2) = 1 AND pg_temp.sent_rows(v_o3) = 1 AND pg_temp.sent_rows(v_o4) = 0
    AND (SELECT count(DISTINCT COALESCE(user_id::text, contact)) FROM public.notification_outbox
          WHERE category_key = 'buyer_meeting_point_sent' AND payload->>'order_id' IN (v_o2::text, v_o3::text)) = 2,
    'B-1 each guest gets their own notification; the other date gets none');
  PERFORM pg_temp.ok((SELECT country_code = 'NG' AND contact = '+2348012345678' AND user_id IS NULL
                        FROM public.notification_outbox
                       WHERE idempotency_key = 'buyer_meeting_point_sent:' || v_o2 || ':1'),
    'B-1 a guest who checked out by phone is reached by text: contact and country code (NG)');
  PERFORM pg_temp.ok((SELECT bool_and(source = 'date') FROM public.experience_meeting_points
                       WHERE order_id IN (v_o2, v_o3)), 'B-1 the rows say they came from a date send');

  v_res := pg_temp.send(v_em, v_o2, 'Ada, I will meet you at the bus stop.');
  PERFORM pg_temp.ok(v_res->>'status' = 'updated'
    AND (SELECT source FROM public.experience_meeting_points WHERE order_id = v_o2) = 'order',
    'B-2 a per-booking send overrides the date send for that booking');

  v_res := pg_temp.send_date(v_em, v_x, v_day, 'Everyone: the market gate, north side.');
  PERFORM pg_temp.ok((v_res->>'updated')::int = 1 AND (v_res->>'kept')::int = 1
    AND (SELECT meeting_point FROM public.experience_meeting_points WHERE order_id = v_o2)
        = 'Ada, I will meet you at the bus stop.'
    AND (SELECT meeting_point FROM public.experience_meeting_points WHERE order_id = v_o3)
        = 'Everyone: the market gate, north side.'
    AND pg_temp.sent_rows(v_o2) = 2 AND pg_temp.sent_rows(v_o3) = 2,
    'B-3 a later date send keeps the per-booking one and updates the rest, got ' || v_res::text);

  v_res := pg_temp.send_date(v_em, v_x, v_day, 'Everyone: the market gate, north side.');
  PERFORM pg_temp.ok(v_res->>'status' = 'unchanged' AND (v_res->>'unchanged')::int = 1
    AND pg_temp.sent_rows(v_o3) = 2,
    'B-4 the same date text sends nothing, got ' || v_res::text);
END
$bulk$;

SELECT pg_temp.ok(
  pg_temp.err_as(w.uid, format('SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', w.ev, w.d, w.txt))
    LIKE '%' || w.expect || '%',
  'B-5 ' || w.label || ' -> ' || w.expect)
FROM (VALUES
  ('no booking that date', '32813e00-0000-4000-8000-0000000000a2'::uuid, '32813e00-0000-4000-8000-000000000e01'::uuid,
    (now() + interval '9 days')::date, 'Hi', 'meeting_point_no_bookings'),
  ('scanner', '32813e00-0000-4000-8000-0000000000a3', '32813e00-0000-4000-8000-000000000e01',
    (now() + interval '3 days')::date, 'Hi', 'meeting_point_forbidden'),
  ('another brand', '32813e00-0000-4000-8000-0000000000a4', '32813e00-0000-4000-8000-000000000e01',
    (now() + interval '3 days')::date, 'Hi', 'experience_not_found'),
  ('no host_sends stop', '32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000e02',
    (now() + interval '1 day')::date, 'Hi', 'meeting_point_not_needed'),
  ('blank text', '32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000e01',
    (now() + interval '3 days')::date, ' ', 'meeting_point_text_invalid')
) AS w(label, uid, ev, d, txt, expect);

-- ---------------------------------------------------------------------------
-- V-*: the booked view.
-- ---------------------------------------------------------------------------
SELECT pg_temp.act(NULL);
DO $view$
DECLARE
  v jsonb;
BEGIN
  v := public.issue_3281_booked_experience_stops('32813e00-0000-4000-8000-000000000f08');
  PERFORM pg_temp.ok(
    v->'stops'->0->>'address' = '1 Booked Road' AND (v->'stops'->0->>'lat')::numeric = 6.4512345
    AND v->'stops'->1->>'address' IS NULL AND v->'stops'->1->>'lat' IS NULL
    AND v->'stops'->1->>'areaLine' = 'Lagos, NG' AND v->'stops'->1->>'addressVisibility' = 'host_sends'
    AND v::text NOT LIKE '%2 Hidden Yard%' AND v::text NOT LIKE '%6.4623%',
    'V-1 the booked view: street and pin for after_booking, area only for host_sends, got ' || v::text);
  PERFORM pg_temp.ok(v->'meetingPoint'->>'state' = 'not_sent' AND (v->'meetingPoint'->>'dueSoon')::boolean,
    'V-1 unsent within 24 h: not_sent and dueSoon');
  v := public.issue_3281_booked_experience_stops('32813e00-0000-4000-8000-000000000f04');
  PERFORM pg_temp.ok(v->'meetingPoint'->>'state' = 'not_sent' AND NOT (v->'meetingPoint'->>'dueSoon')::boolean,
    'V-1 unsent more than 24 h out: not dueSoon');
  v := public.issue_3281_booked_experience_stops('32813e00-0000-4000-8000-000000000f01');
  PERFORM pg_temp.ok(v->'meetingPoint'->>'state' = 'sent'
    AND v->'meetingPoint'->>'text' = 'Blue gate moved: use the side door.'
    AND (v->'meetingPoint'->>'revision')::int = 2,
    'V-1 sent: the text and revision');
  v := public.issue_3281_booked_experience_stops('32813e00-0000-4000-8000-000000000f20');
  PERFORM pg_temp.ok(v->'meetingPoint'->>'state' = 'not_needed' AND v->'meetingPoint'->>'text' IS NULL,
    'V-1 an experience without host_sends: not_needed');
  PERFORM pg_temp.ok(public.issue_3281_booked_experience_stops('32813e00-0000-4000-8000-000000000f30') IS NULL,
    'V-1 an event order is not an experience order (NULL)');
END
$view$;

SELECT pg_temp.ok(
  CASE WHEN w.expect = 'ok'
    THEN pg_temp.err_as(w.uid, format('SELECT public.pg_my_experience_stops(%L)', w.ord)) IS NULL
    ELSE pg_temp.err_as(w.uid, format('SELECT public.pg_my_experience_stops(%L)', w.ord)) LIKE '%' || w.expect || '%' END,
  'V-2 pg_my_experience_stops: ' || w.label || ' -> ' || w.expect)
FROM (VALUES
  ('the buyer', '32813e00-0000-4000-8000-0000000000a5'::uuid, '32813e00-0000-4000-8000-000000000f01'::uuid, 'ok'),
  ('the holder of a transferred ticket', '32813e00-0000-4000-8000-0000000000a6', '32813e00-0000-4000-8000-000000000f01', 'ok'),
  ('another order''s buyer', '32813e00-0000-4000-8000-0000000000a8', '32813e00-0000-4000-8000-000000000f01', 'order_not_found'),
  ('a stranger', '32813e00-0000-4000-8000-0000000000a7', '32813e00-0000-4000-8000-000000000f01', 'order_not_found'),
  ('the holder of a refunded ticket', '32813e00-0000-4000-8000-0000000000a7', '32813e00-0000-4000-8000-000000000f06', 'order_not_found'),
  ('the buyer of a refunded order', '32813e00-0000-4000-8000-0000000000a5', '32813e00-0000-4000-8000-000000000f06', 'order_not_found'),
  ('an unknown id', '32813e00-0000-4000-8000-0000000000a5', gen_random_uuid(), 'order_not_found'),
  ('signed out', NULL, '32813e00-0000-4000-8000-000000000f01', 'not_authenticated')
) AS w(label, uid, ord, expect);

SELECT pg_temp.act('32813e00-0000-4000-8000-0000000000a6');
SET LOCAL ROLE authenticated;
SELECT pg_temp.ok(
  (public.pg_my_experience_stops('32813e00-0000-4000-8000-000000000f01')->'meetingPoint'->>'text')
    = 'Blue gate moved: use the side door.',
  'V-3 the holder of a transferred ticket reads the meeting point in the app');
RESET ROLE;
SELECT pg_temp.ok(
  NOT EXISTS (SELECT 1 FROM public.notification_outbox WHERE category_key = 'buyer_meeting_point_sent'
               AND user_id = '32813e00-0000-4000-8000-0000000000a6'),
  'V-3 only the buyer is notified');

-- ---------------------------------------------------------------------------
-- P-1: table RLS.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE seen(who text, n integer, orders text);
GRANT ALL ON seen TO anon, authenticated;
CREATE FUNCTION pg_temp.look(p_who text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO pg_temp.seen
    SELECT p_who, count(*)::integer, string_agg(right(order_id::text, 3), ',' ORDER BY order_id)
      FROM public.experience_meeting_points WHERE event_id = '32813e00-0000-4000-8000-000000000e01'
$$;
SELECT pg_temp.act('32813e00-0000-4000-8000-0000000000a5'); SET LOCAL ROLE authenticated; SELECT pg_temp.look('buyer'); RESET ROLE;
SELECT pg_temp.act('32813e00-0000-4000-8000-0000000000a6'); SET LOCAL ROLE authenticated; SELECT pg_temp.look('holder'); RESET ROLE;
SELECT pg_temp.act('32813e00-0000-4000-8000-0000000000a7'); SET LOCAL ROLE authenticated; SELECT pg_temp.look('stranger'); RESET ROLE;
SELECT pg_temp.act('32813e00-0000-4000-8000-0000000000a3'); SET LOCAL ROLE authenticated; SELECT pg_temp.look('scanner'); RESET ROLE;
SELECT pg_temp.act('32813e00-0000-4000-8000-0000000000a4'); SET LOCAL ROLE authenticated; SELECT pg_temp.look('outsider'); RESET ROLE;
SELECT pg_temp.act(NULL);
SELECT pg_temp.ok(
  (SELECT orders FROM seen WHERE who = 'buyer') = 'f01,f03'
  AND (SELECT orders FROM seen WHERE who = 'holder') = 'f01'
  AND (SELECT n FROM seen WHERE who = 'stranger') = 0
  AND (SELECT n FROM seen WHERE who = 'outsider') = 0
  AND (SELECT n FROM seen WHERE who = 'scanner') = 3,
  'P-1 guests read only their own orders'' meeting points; the team reads all; got '
  || (SELECT string_agg(who || '=' || COALESCE(orders, '-'), ' ') FROM seen));
SELECT pg_temp.ok(NOT has_table_privilege('anon', 'public.experience_meeting_points', 'SELECT'),
  'P-1 anon cannot read the table');

-- ---------------------------------------------------------------------------
-- R-*: host reminders (the notify-reminders edge function runs these every 5 minutes
-- with the service role).
-- ---------------------------------------------------------------------------
-- f09 is inside the 24 h window but already sent.
SELECT pg_temp.send('32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f09', 'Sent early');

SET LOCAL ROLE service_role;
SELECT public.pg_notify_reminders_enqueue(24, '24h', 30);
RESET ROLE;
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f08', '24h') = 2
  AND (SELECT array_agg(user_id::text ORDER BY user_id::text) FROM public.notification_outbox
        WHERE category_key = 'business.meeting_point_due'
          AND payload->>'order_id' = '32813e00-0000-4000-8000-000000000f08')
      = ARRAY['32813e00-0000-4000-8000-0000000000a1', '32813e00-0000-4000-8000-0000000000a2'],
  'R-1 the 24 h reminder goes to the owner and the event manager, not the scanner');
SELECT pg_temp.ok(
  (SELECT payload->>'body' FROM public.notification_outbox
    WHERE idempotency_key = 'business.meeting_point_due:32813e00-0000-4000-8000-000000000f08:'
                            || '32813e00-0000-4000-8000-0000000000a2:24h')
    = 'Send the meeting point to Ada for '
      || to_char((now() + interval '24 hours' - interval '2 minutes') AT TIME ZONE 'Africa/Lagos', 'Dy FMDD Mon, HH24:MI')
  AND (SELECT payload->>'deep_link' FROM public.notification_outbox
        WHERE idempotency_key = 'business.meeting_point_due:32813e00-0000-4000-8000-000000000f08:'
                                || '32813e00-0000-4000-8000-0000000000a2:24h')
    = 'mingla-business://event/32813e00-0000-4000-8000-000000000e01/orders/32813e00-0000-4000-8000-000000000f08',
  'R-1 the reminder names the guest and the booked time, and opens the order');
SELECT pg_temp.ok((SELECT bool_and((payload->>'valid_until')::timestamptz = public.issue_3281_order_booked_start((payload->>'order_id')::uuid)) IS TRUE
  FROM public.notification_outbox WHERE category_key = 'business.meeting_point_due'), 'R-1 #4931 and it is true until the start');
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f09') = 0,
  'R-2 none once the meeting point is sent');
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f20') = 0,
  'R-3 none for an experience without an I''ll send it stop');
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f05') = 0,
  'R-4 none for a cancelled order');
SET LOCAL ROLE service_role;
SELECT public.pg_notify_reminders_enqueue(24, '24h', 30);
SELECT public.pg_notify_reminders_enqueue(2, '2h', 30);
RESET ROLE;
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f08') = 2,
  'R-1 a second run adds nothing (idempotent)');
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f10', '2h') = 2
  AND pg_temp.due_rows('32813e00-0000-4000-8000-000000000f10', 'now') = 0,
  'R-5 the 2 h reminder fires for the 2 h window');

-- ---------------------------------------------------------------------------
-- Q-*: a booking made less than 2 h before its start.
-- ---------------------------------------------------------------------------
INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, payment_status, source, booked_start_at, created_at)
  VALUES ('32813e00-0000-4000-8000-000000000f40', '32813e00-0000-4000-8000-000000000e01',
          '32813e00-0000-4000-8000-0000000000a8', 'Bola Ade', 'paid', 'manual_import',
          now() + interval '90 minutes', now() - interval '10 minutes'),
         ('32813e00-0000-4000-8000-000000000f41', '32813e00-0000-4000-8000-000000000e01',
          '32813e00-0000-4000-8000-0000000000a8', 'Bola Ade', 'paid', 'manual_import',
          now() + interval '3 hours', now() - interval '10 minutes'),
         ('32813e00-0000-4000-8000-000000000f42', '32813e00-0000-4000-8000-000000000e01',
          '32813e00-0000-4000-8000-0000000000a8', 'Bola Ade', 'paid', 'manual_import',
          now() + interval '118 minutes', now() - interval '1 minute');
INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code)
  SELECT o.id, o.event_id, tt.id, 'valid', 'i3281e-qr-' || right(o.id::text, 3)
    FROM public.orders o JOIN public.ticket_types tt ON tt.event_id = o.event_id
   WHERE o.id IN ('32813e00-0000-4000-8000-000000000f40', '32813e00-0000-4000-8000-000000000f41',
                  '32813e00-0000-4000-8000-000000000f42');

SET LOCAL ROLE service_role;
SELECT public.pg_notify_reminders_enqueue(24, '24h', 30);
RESET ROLE;
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f40') = 0,
  'Q-1 the 24 h run does not send the at-once reminder');
SET LOCAL ROLE service_role;
SELECT public.pg_notify_reminders_enqueue(2, '2h', 30);
RESET ROLE;
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f40', 'now') = 2
  AND (SELECT payload->>'body' FROM public.notification_outbox
        WHERE idempotency_key = 'business.meeting_point_due:32813e00-0000-4000-8000-000000000f40:'
                                || '32813e00-0000-4000-8000-0000000000a1:now') LIKE 'Send the meeting point to Bola for %',
  'Q-1 a booking made 100 minutes before its start reminds the host team at once');
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f41') = 0,
  'Q-2 a booking made more than 2 h before its start waits for its reminders');
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f42', '2h') = 2
  AND pg_temp.due_rows('32813e00-0000-4000-8000-000000000f42', 'now') = 0,
  'Q-3 a booking inside the 2 h window gets the 2 h reminder, not both');
SET LOCAL ROLE service_role;
SELECT public.pg_notify_reminders_enqueue(2, '2h', 30);
RESET ROLE;
SELECT pg_temp.ok(pg_temp.due_rows('32813e00-0000-4000-8000-000000000f40') = 2
  AND pg_temp.due_rows('32813e00-0000-4000-8000-000000000f42') = 2,
  'Q-1 once per order and member, across runs');

-- ---------------------------------------------------------------------------
-- G-1: grants and categories.
-- ---------------------------------------------------------------------------
SELECT pg_temp.ok(
  NOT has_function_privilege('anon', 'public.biz_experience_send_meeting_point(uuid,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.biz_experience_send_meeting_point_to_date(uuid,date,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.pg_my_experience_stops(uuid)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.biz_experience_send_meeting_point(uuid,text)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.pg_my_experience_stops(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_3281_booked_experience_stops(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_3281_write_meeting_point(uuid,text,text,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_3281_enqueue_meeting_point_due(text,timestamp with time zone,timestamp with time zone)', 'EXECUTE'),
  'G-1 only signed-in callers reach the send and read RPCs; the writer and the view are internal');
SELECT pg_temp.ok(
  (SELECT default_channels = ARRAY['inapp', 'push', 'email', 'sms'] AND section = 'Purchases'
     FROM public.notification_categories WHERE key = 'buyer_meeting_point_sent')
  AND (SELECT default_channels = ARRAY['inapp', 'push'] FROM public.notification_categories
        WHERE key = 'business.meeting_point_due'),
  'G-1 the two notification categories exist with their channels');

-- ---------------------------------------------------------------------------
-- K-*: rework (tester P3-1, P3-2, #4473 shared holders).
-- Users: cancelled buyer a9 + holder aa (order f50), shared order owner ab and
-- shared holder ac (order f51).
-- ---------------------------------------------------------------------------
DO $k_fix$
DECLARE
  v_x uuid := '32813e00-0000-4000-8000-000000000e01';
  u uuid;
  r record;
BEGIN
  FOREACH u IN ARRAY ARRAY['32813e00-0000-4000-8000-0000000000a9', '32813e00-0000-4000-8000-0000000000aa',
                           '32813e00-0000-4000-8000-0000000000ab', '32813e00-0000-4000-8000-0000000000ac']::uuid[] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, 'i3281e-' || u || '@example.test');
    INSERT INTO public.profiles(id, email) VALUES (u, 'i3281e-' || u || '@example.test') ON CONFLICT (id) DO NOTHING;
  END LOOP;
  INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via) VALUES
    ('32813e00-0000-4000-8000-0000000000ab', 'email', 'i3281e-shared@example.test', 'email_code'),
    ('32813e00-0000-4000-8000-0000000000ac', 'email', 'i3281e-shared@example.test', 'email_code');
  FOR r IN SELECT * FROM (VALUES
      ('f50', '32813e00-0000-4000-8000-0000000000a9'::uuid, NULL::text, '32813e00-0000-4000-8000-0000000000aa'::uuid),
      ('f51', '32813e00-0000-4000-8000-0000000000ab', 'i3281e-shared@example.test', NULL::uuid)) AS t(k, buyer, email, holder)
  LOOP
    INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, payment_status, source,
        booked_start_at, created_at)
      VALUES (('32813e00-0000-4000-8000-000000000' || r.k)::uuid, v_x, r.buyer, 'Kemi Ade', r.email, 'paid',
        'manual_import', now() + interval '20 hours', now() - interval '3 days');
    INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code, holder_user_id)
      SELECT ('32813e00-0000-4000-8000-000000000' || r.k)::uuid, v_x, tt.id, 'valid', 'i3281e-qr-' || r.k, r.holder
        FROM public.ticket_types tt WHERE tt.event_id = v_x;
  END LOOP;
  INSERT INTO public.purchase_shared_holders(kind, source_id, user_id)
    VALUES ('order', '32813e00-0000-4000-8000-000000000f51', '32813e00-0000-4000-8000-0000000000ac');
END
$k_fix$;

-- The meeting point is sent while f50 is active; then it is cancelled with no refund.
SELECT pg_temp.send('32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f50', 'Gate C, 2 Hidden Yard.');
SELECT pg_temp.send('32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f51', 'Gate D, 2 Hidden Yard.');
SELECT pg_temp.ok(pg_temp.err_as('32813e00-0000-4000-8000-0000000000a9',
    $q$SELECT public.pg_my_experience_stops('32813e00-0000-4000-8000-000000000f50')$q$) IS NULL,
  'K-1 setup: the active order''s buyer reads the booked view');
UPDATE public.orders SET cancelled_at = now() WHERE id = '32813e00-0000-4000-8000-000000000f50';

CREATE FUNCTION pg_temp.k_reads(p_uid uuid, p_order uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_points integer;
  v_stops text;
BEGIN
  PERFORM pg_temp.act(p_uid);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_points FROM public.experience_meeting_points WHERE order_id = p_order;
  SELECT COALESCE(string_agg(address, '|' ORDER BY stop_order), '') INTO v_stops
    FROM public.experience_stops WHERE event_id = '32813e00-0000-4000-8000-000000000e01';
  RESET ROLE;
  RETURN v_points || ':' || v_stops;
END $$;

SELECT pg_temp.ok(
  pg_temp.err_as(w.uid, $q$SELECT public.pg_my_experience_stops('32813e00-0000-4000-8000-000000000f50')$q$)
    LIKE '%order_not_found%'
  AND pg_temp.k_reads(w.uid, '32813e00-0000-4000-8000-000000000f50') = '0:',
  'K-1 a cancelled order that still says paid: ' || w.label
  || ' reads no meeting point, booked view or after-booking street, got '
  || pg_temp.k_reads(w.uid, '32813e00-0000-4000-8000-000000000f50'))
FROM (VALUES ('its buyer', '32813e00-0000-4000-8000-0000000000a9'::uuid),
             ('its ticket holder', '32813e00-0000-4000-8000-0000000000aa')) AS w(label, uid);

SELECT pg_temp.ok(
  pg_temp.err_as('32813e00-0000-4000-8000-0000000000a2', format(
    'SELECT public.biz_experience_send_meeting_point(%L, %L)', '32813e00-0000-4000-8000-000000000f01', w.txt))
    LIKE '%meeting_point_text_invalid%'
  AND pg_temp.err_as('32813e00-0000-4000-8000-0000000000a2', format(
    'SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813e00-0000-4000-8000-000000000e01',
    (now() + interval '3 days')::date, w.txt))
    LIKE '%meeting_point_text_invalid%',
  'K-2 meeting point words that are only ' || w.label || ' are refused')
FROM (VALUES ('newlines and tabs', E'\n\t \n'),
             ('a carriage return and a form feed', E'\r\f'),
             ('zero-width and no-break spaces', U&'\200B\00A0\FEFF'),
             ('control characters', E'\x01\x02\x7f')) AS w(label, txt);
SELECT pg_temp.ok((pg_temp.send('32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f01',
    E'\tSide door\n')->>'status') = 'updated',
  'K-2 words with real characters around whitespace are still sent');

SELECT pg_temp.ok(
  pg_temp.err_as('32813e00-0000-4000-8000-0000000000ac',
    $q$SELECT public.pg_my_experience_stops('32813e00-0000-4000-8000-000000000f51')$q$) IS NULL
  AND pg_temp.k_reads('32813e00-0000-4000-8000-0000000000ac', '32813e00-0000-4000-8000-000000000f51') = '1:1 Booked Road',
  'K-3 a live shared holder reads the booked view, the meeting point and the after-booking street, got '
  || pg_temp.k_reads('32813e00-0000-4000-8000-0000000000ac', '32813e00-0000-4000-8000-000000000f51'));
UPDATE public.purchase_shared_holders SET revoked_at = now(), revoked_reason = 'contact_lost'
 WHERE source_id = '32813e00-0000-4000-8000-000000000f51' AND user_id = '32813e00-0000-4000-8000-0000000000ac';
SELECT pg_temp.ok(
  pg_temp.err_as('32813e00-0000-4000-8000-0000000000ac',
    $q$SELECT public.pg_my_experience_stops('32813e00-0000-4000-8000-000000000f51')$q$) LIKE '%order_not_found%'
  AND pg_temp.k_reads('32813e00-0000-4000-8000-0000000000ac', '32813e00-0000-4000-8000-000000000f51') = '0:',
  'K-3 a revoked shared holder reads nothing');
UPDATE public.purchase_shared_holders SET revoked_at = NULL, revoked_reason = NULL
 WHERE source_id = '32813e00-0000-4000-8000-000000000f51' AND user_id = '32813e00-0000-4000-8000-0000000000ac';
UPDATE public.orders SET cancelled_at = now() WHERE id = '32813e00-0000-4000-8000-000000000f51';
SELECT pg_temp.ok(
  pg_temp.err_as('32813e00-0000-4000-8000-0000000000ac',
    $q$SELECT public.pg_my_experience_stops('32813e00-0000-4000-8000-000000000f51')$q$) LIKE '%order_not_found%'
  AND pg_temp.k_reads('32813e00-0000-4000-8000-0000000000ac', '32813e00-0000-4000-8000-000000000f51') = '0:',
  'K-3 a shared holder of a cancelled order reads nothing');

-- K-4 invisible and format characters (tester retest N-3).
SELECT pg_temp.ok(
  pg_temp.err_as('32813e00-0000-4000-8000-0000000000a2', format(
    'SELECT public.biz_experience_send_meeting_point(%L, %L)', '32813e00-0000-4000-8000-000000000f01', w.txt))
    LIKE '%meeting_point_text_invalid%'
  AND pg_temp.err_as('32813e00-0000-4000-8000-0000000000a2', format(
    'SELECT public.biz_experience_send_meeting_point_to_date(%L, %L, %L)', '32813e00-0000-4000-8000-000000000e01',
    (now() + interval '3 days')::date, w.txt))
    LIKE '%meeting_point_text_invalid%',
  'K-4 meeting point words that are only ' || w.label || ' are refused')
FROM (VALUES ('Braille blanks', U&'\2800\2800\2800'),
             ('Hangul fillers', U&'\115F\1160\3164\FFA0'),
             ('variation selectors', U&'\FE0F\FE00\+0E0100\+0E01EF'),
             ('a combining grapheme joiner', U&'\034F\034F'),
             ('tag characters', U&'\+0E0001\+0E0020\+0E0041\+0E007F'),
             ('a soft hyphen, word joiner and bidi isolates', U&'\00AD\2060\2066\2069')) AS w(label, txt);
SELECT pg_temp.ok((pg_temp.send('32813e00-0000-4000-8000-0000000000a2', '32813e00-0000-4000-8000-000000000f01',
    U&'Fountain \26F2\FE0F by the side door')->>'status') = 'updated',
  'K-4 real words with a variation selector are still sent');

-- ---------------------------------------------------------------------------
-- E-*: a buyer with both a phone and an email (live check 6 Dec 2026: email skipped).
-- ---------------------------------------------------------------------------
DO $both$
DECLARE
  v_x uuid := '32813e00-0000-4000-8000-000000000e01';
  r record;
BEGIN
  -- The buyer owns both contacts (proved), so the order keeps them as its buyer
  -- (tg_orders_4063_owner_and_arm moves an unproved buyer to purchased_by).
  INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via)
  VALUES ('32813e00-0000-4000-8000-0000000000a5', 'email', 'ada.obi@example.com', 'email_code'),
         ('32813e00-0000-4000-8000-0000000000a5', 'phone', '+2348012345670', 'twilio_verify');
  FOR r IN SELECT * FROM (VALUES
      ('f60', '32813e00-0000-4000-8000-0000000000a5'::uuid, 'Ada.Obi@Example.com ', '+2348012345670'),
      ('f61', NULL::uuid, 'guest61@example.com', NULL::text),
      ('f62', NULL::uuid, NULL::text, '+2348012345672')
    ) AS t(k, buyer, email, phone)
  LOOP
    INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, buyer_phone_e164,
        payment_status, source, booked_start_at, created_at)
      VALUES (('32813e00-0000-4000-8000-000000000' || r.k)::uuid, v_x, r.buyer, 'Ada Obi', r.email, r.phone,
        'paid', 'manual_import', now() + interval '5 days', now() - interval '3 days');
    INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code)
      SELECT ('32813e00-0000-4000-8000-000000000' || r.k)::uuid, v_x, tt.id, 'valid', 'i3281e-qr-' || r.k
        FROM public.ticket_types tt WHERE tt.event_id = v_x;
  END LOOP;
END
$both$;

DO $email$
DECLARE
  v_em uuid := '32813e00-0000-4000-8000-0000000000a2';
  v_both uuid := '32813e00-0000-4000-8000-000000000f60';
  v_mail uuid := '32813e00-0000-4000-8000-000000000f61';
  v_phone uuid := '32813e00-0000-4000-8000-000000000f62';
  v_main record;
  v_mailrow record;
BEGIN
  PERFORM pg_temp.ok(pg_temp.send(v_em, v_both, 'Meet at the blue gate.')->>'status' = 'sent', 'E-1 the send works');
  SELECT * INTO v_main FROM public.notification_outbox
   WHERE idempotency_key = 'buyer_meeting_point_sent:' || v_both || ':1';
  SELECT * INTO v_mailrow FROM public.notification_outbox
   WHERE idempotency_key = 'buyer_meeting_point_sent:' || v_both || ':1:email';
  PERFORM pg_temp.ok(v_main.contact = '+2348012345670'
    AND v_main.user_id = '32813e00-0000-4000-8000-0000000000a5',
    'E-1 the first row is unchanged: the phone, and the buyer for push and in-app, got '
    || COALESCE(to_jsonb(v_main)::text, 'no row'));
  PERFORM pg_temp.ok(v_mailrow.contact = 'ada.obi@example.com' AND v_mailrow.user_id IS NULL
    AND v_mailrow.category_key = 'buyer_meeting_point_sent'
    AND v_mailrow.payload->>'meeting_point' = 'Meet at the blue gate.'
    AND (v_mailrow.payload->>'revision')::int = 1 AND v_mailrow.country_code = 'NG',
    'E-1 the email goes on its own row with the words, no user (no second push), got '
    || COALESCE(to_jsonb(v_mailrow)::text, 'no row'));
  PERFORM pg_temp.ok(pg_temp.sent_rows(v_both) = 2, 'E-1 exactly two rows for the booking');

  PERFORM pg_temp.send(v_em, v_mail, 'Meet at the blue gate.');
  PERFORM pg_temp.send(v_em, v_phone, 'Meet at the blue gate.');
  PERFORM pg_temp.ok(pg_temp.sent_rows(v_mail) = 1 AND pg_temp.sent_rows(v_phone) = 1
    AND (SELECT contact FROM public.notification_outbox
          WHERE idempotency_key = 'buyer_meeting_point_sent:' || v_mail || ':1') = 'guest61@example.com',
    'E-2 an email-only or phone-only booking still gets exactly one row');

  PERFORM pg_temp.send(v_em, v_both, 'Gate moved: use the side door.');
  PERFORM pg_temp.ok(pg_temp.sent_rows(v_both) = 4
    AND EXISTS (SELECT 1 FROM public.notification_outbox
                 WHERE idempotency_key = 'buyer_meeting_point_sent:' || v_both || ':2:email'
                   AND payload->>'meeting_point' = 'Gate moved: use the side door.'),
    'E-3 an edit sends the email again with the new words');
END
$email$;

ROLLBACK;
