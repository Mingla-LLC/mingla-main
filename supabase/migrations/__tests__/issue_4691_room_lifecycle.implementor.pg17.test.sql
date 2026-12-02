-- MINGLA-INVARIANT: I-4691-ROOM-QR-SURVIVES-ROOM-EDITS | issue #4691 | Renaming, removing, adding or taking a room out of service changes only that room: every other room keeps its id and QR code; a room a guest holds from today on cannot be removed or taken out of service; a room type with bookings ahead cannot be archived, and an archived room type's room QR codes are off.
\set ON_ERROR_STOP on
-- #4691 room lifecycle, executable proof after the full replay:
--   L-1 replace_units (issue_4691_set_room_names) keeps rooms whose name
--       stays (same id, same QR code), archives a dropped one (spot off),
--       adds a new one, and answers like biz_manage_stay_inventory.
--   L-2 stale version (PT409), duplicate names, too many names.
--   L-3 rename keeps the id and QR code and moves the spot label; a taken
--       name is refused.
--   L-4 a booked room cannot be removed, taken out of service or dropped
--       from the names; a free room is removed and the count drops by one,
--       other rooms keep their QR codes; the last room cannot be removed.
--   L-5 out of service / back in service.
--   L-6 free_units: free, booked (guest name), in_house, out_of_service.
--   L-7 a room type with bookings ahead cannot be archived; one without is,
--       and its rooms and their QR spots switch off.
--   L-8 a stranger is refused everywhere; anon has no EXECUTE.
BEGIN;

-- Lives in public (not pg_temp) because the checks run as `authenticated`;
-- the whole suite rolls back.
CREATE FUNCTION public.issue_4691_l_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4691 room lifecycle FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

-- Runs one statement as the current role; 'ok' or '<SQLSTATE> <message>'.
CREATE FUNCTION public.issue_4691_l_try(p_sql text) RETURNS text
LANGUAGE plpgsql AS $t$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $t$;

CREATE FUNCTION public.issue_4691_l_version(p_offering_id uuid) RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $v$
  SELECT o.version FROM public.stay_offerings o WHERE o.id = p_offering_id;
$v$;

CREATE FUNCTION public.issue_4691_l_unit(p_name text) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $u$
  SELECT u.id FROM public.stay_units u
  WHERE u.venue_id = '00000000-4691-4200-8000-000000000004'::uuid
    AND u.status <> 'archived'
    AND lower(u.name) = lower(p_name);
$u$;

INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at) VALUES
  ('00000000-4691-4200-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'owner-4691-lifecycle@example.test', now(), now()),
  ('00000000-4691-4200-8000-000000000009', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'stranger-4691-lifecycle@example.test', now(), now());
INSERT INTO public.creator_accounts (id, created_at)
VALUES ('00000000-4691-4200-8000-000000000001', now());
INSERT INTO public.brands (
  id, account_id, name, slug, default_currency,
  paystack_subaccount_code, created_at, updated_at
) VALUES (
  '00000000-4691-4200-8000-000000000002',
  '00000000-4691-4200-8000-000000000001',
  'Issue 4691 Lifecycle Brand', 'issue-4691-lifecycle-brand', 'NGN',
  'ACCT_issue4691l', now(), now()
);
INSERT INTO public.venue_listings (
  id, brand_id, slug, name, lat, lng, venue_category, claim_status
) VALUES
  ('00000000-4691-4200-8000-000000000004', '00000000-4691-4200-8000-000000000002',
   'issue4691lifecycle', 'Issue 4691 Lifecycle Resort', 6.45, 3.47, 'stay', 'verified');

SELECT set_config('request.jwt.claim.sub', '00000000-4691-4200-8000-000000000001', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-4691-4200-8000-000000000001', 'role', 'authenticated')::text,
  true
);
SELECT set_config('role', 'authenticated', true);

DO $authoring$
DECLARE
  v_venue uuid := '00000000-4691-4200-8000-000000000004';
BEGIN
  PERFORM public.biz_manage_stay_inventory(
    'save_settings', v_venue,
    '{"propertyKind":"resort","timezone":"Africa/Lagos","defaultBookingMode":"request","bookingState":"active"}'::jsonb,
    NULL, gen_random_uuid()
  );
  PERFORM public.biz_manage_stay_inventory(
    'create_offering', v_venue,
    '{"kind":"room","name":"Deluxe Lagoon Room","description":"Lagoon view","confirmationMode":"request","inventoryBasis":"exclusive_units","unitNamingMode":"named","quantity":4,"maxGuests":2,"maxAdults":2,"maxChildren":0,"units":[{"name":"Room 101"},{"name":"Room 102"},{"name":"Room 103"},{"name":"Room 104"}]}'::jsonb,
    NULL, gen_random_uuid()
  );
  PERFORM public.biz_manage_stay_inventory(
    'create_offering', v_venue,
    '{"kind":"room","name":"Lagoon Suite","description":"Suite","confirmationMode":"request","inventoryBasis":"exclusive_units","unitNamingMode":"named","quantity":1,"maxGuests":2,"maxAdults":2,"maxChildren":0,"units":[{"name":"Suite 1"}]}'::jsonb,
    NULL, gen_random_uuid()
  );
END;
$authoring$;

RESET ROLE;
-- Turn every room spot on, so "off" below is a real change.
UPDATE public.qr_spots s SET is_active = true
  FROM public.stay_units u
 WHERE u.id = s.stay_unit_id
   AND u.venue_id = '00000000-4691-4200-8000-000000000004';
SELECT
  set_config('issue4691l.today', ((now() AT TIME ZONE 'Africa/Lagos')::date)::text, true),
  set_config('issue4691l.deluxe', (SELECT id FROM public.stay_offerings
    WHERE venue_id = '00000000-4691-4200-8000-000000000004' AND name = 'Deluxe Lagoon Room')::text, true),
  set_config('issue4691l.suite', (SELECT id FROM public.stay_offerings
    WHERE venue_id = '00000000-4691-4200-8000-000000000004' AND name = 'Lagoon Suite')::text, true);
CREATE TEMP TABLE l_before ON COMMIT DROP AS
SELECT u.name, u.id AS unit_id, s.id AS spot_id, s.code
FROM public.stay_units u
JOIN public.qr_spots s ON s.stay_unit_id = u.id
WHERE u.venue_id = '00000000-4691-4200-8000-000000000004';
SELECT public.issue_4691_l_assert(
  (SELECT count(*) FROM l_before) = 5
  AND (SELECT count(DISTINCT code) FROM l_before) = 5,
  'L-0 five named rooms, each with its own QR spot');

-- L-1 the room names are diffed.
SELECT set_config('role', 'authenticated', true);
DO $l1$
DECLARE
  v_venue uuid := '00000000-4691-4200-8000-000000000004';
  v_deluxe uuid := current_setting('issue4691l.deluxe')::uuid;
  v_version bigint := public.issue_4691_l_version(current_setting('issue4691l.deluxe')::uuid);
  v jsonb;
BEGIN
  v := public.issue_4691_set_room_names(
    v_venue,
    jsonb_build_object('offeringId', v_deluxe, 'units', jsonb_build_array(
      jsonb_build_object('name', 'Room 101'),
      jsonb_build_object('name', ' room 102 ', 'externalReference', 'PMS-102'),
      jsonb_build_object('name', 'Room 104'),
      jsonb_build_object('name', 'Room 105'))),
    v_version, '00000000-4691-4200-8000-0000000000aa');
  PERFORM public.issue_4691_l_assert(
    v ? 'inventory' AND v->>'offeringId' = v_deluxe::text
    AND v->>'requestId' = '00000000-4691-4200-8000-0000000000aa'
    AND jsonb_typeof(v#>'{inventory,offerings}') = 'array',
    'L-1 the answer has the replace_units shape (inventory, offeringId, requestId)');
  PERFORM public.issue_4691_l_assert(
    public.issue_4691_l_version(v_deluxe) = v_version + 1,
    'L-1 the room type version moves by one');
END;
$l1$;

RESET ROLE;
SELECT public.issue_4691_l_assert(
  (SELECT bool_and(u.id = b.unit_id AND s.code = b.code AND s.id = b.spot_id AND s.is_active)
     FROM l_before b
     JOIN public.stay_units u ON u.id = b.unit_id
     JOIN public.qr_spots s ON s.stay_unit_id = u.id
    WHERE b.name IN ('Room 101', 'Room 102', 'Room 104', 'Suite 1'))
  AND (SELECT count(*) FROM public.stay_units u
        JOIN l_before b ON b.unit_id = u.id
       WHERE b.name IN ('Room 101', 'Room 102', 'Room 104') AND u.status = 'active') = 3,
  'L-1 Room 101, 102, 104 and the Suite keep their room, QR spot and code, still on');
SELECT public.issue_4691_l_assert(
  (SELECT u.name = 'room 102' AND u.external_reference = 'PMS-102'
     FROM public.stay_units u JOIN l_before b ON b.unit_id = u.id WHERE b.name = 'Room 102')
  AND (SELECT s.label FROM public.qr_spots s JOIN l_before b ON b.spot_id = s.id
        WHERE b.name = 'Room 102') = 'room 102',
  'L-1 a case-only change keeps Room 102 and takes the new spelling');
SELECT public.issue_4691_l_assert(
  (SELECT u.status = 'archived' AND NOT s.is_active
     FROM public.stay_units u JOIN l_before b ON b.unit_id = u.id
     JOIN public.qr_spots s ON s.id = b.spot_id
    WHERE b.name = 'Room 103'),
  'L-1 Room 103, no longer listed, is archived and its QR spot is off');
SELECT public.issue_4691_l_assert(
  (SELECT count(*) FROM public.stay_units u
     JOIN public.qr_spots s ON s.stay_unit_id = u.id
    WHERE u.venue_id = '00000000-4691-4200-8000-000000000004'
      AND u.name = 'Room 105' AND u.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM l_before b WHERE b.unit_id = u.id)) = 1,
  'L-1 Room 105 is new, with its own QR spot');

-- L-2 refusals.
SELECT set_config('role', 'authenticated', true);
DO $l2$
DECLARE
  v_venue uuid := '00000000-4691-4200-8000-000000000004';
  v_deluxe uuid := current_setting('issue4691l.deluxe')::uuid;
  v_version bigint := public.issue_4691_l_version(current_setting('issue4691l.deluxe')::uuid);
  v_state text;
BEGIN
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_set_room_names(%L::uuid, %L::jsonb, %s, NULL)',
    v_venue,
    jsonb_build_object('offeringId', v_deluxe, 'units', '[{"name":"Room 101"}]'::jsonb),
    v_version - 1));
  PERFORM public.issue_4691_l_assert(v_state = 'PT409 stay_version_conflict',
    'L-2 a stale version is refused as a PT409 conflict: ' || v_state);
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_set_room_names(%L::uuid, %L::jsonb, %s, NULL)',
    v_venue,
    jsonb_build_object('offeringId', v_deluxe,
      'units', '[{"name":"Room 101"},{"name":"ROOM 101 "}]'::jsonb),
    v_version));
  PERFORM public.issue_4691_l_assert(v_state = '23505 stay_room_name_taken',
    'L-2 the same name twice is refused: ' || v_state);
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_set_room_names(%L::uuid, %L::jsonb, %s, NULL)',
    v_venue,
    jsonb_build_object('offeringId', v_deluxe,
      'units', '[{"name":"A"},{"name":"B"},{"name":"C"},{"name":"D"},{"name":"E"}]'::jsonb),
    v_version));
  PERFORM public.issue_4691_l_assert(v_state = '22023 stay_unit_quantity_exceeded',
    'L-2 more names than rooms is refused: ' || v_state);
  PERFORM public.issue_4691_l_assert(public.issue_4691_l_version(v_deluxe) = v_version,
    'L-2 refusals change nothing');
END;
$l2$;

-- L-3 rename one room.
DO $l3$
DECLARE
  v_venue uuid := '00000000-4691-4200-8000-000000000004';
  v_deluxe uuid := current_setting('issue4691l.deluxe')::uuid;
  v_u101 uuid := public.issue_4691_l_unit('Room 101');
  v_state text;
BEGIN
  PERFORM public.issue_4691_stay_room_action(v_venue,
    jsonb_build_object('unitId', v_u101, 'op', 'rename', 'name', '  Room 101 Lagoon  '),
    public.issue_4691_l_version(v_deluxe), NULL);
  PERFORM public.issue_4691_l_assert(public.issue_4691_l_unit('Room 101 Lagoon') = v_u101,
    'L-3 the renamed room keeps its id');
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_stay_room_action(%L::uuid, %L::jsonb, %s, NULL)',
    v_venue, jsonb_build_object('unitId', v_u101, 'op', 'rename', 'name', 'ROOM 104'),
    public.issue_4691_l_version(v_deluxe)));
  PERFORM public.issue_4691_l_assert(v_state = '23505 stay_room_name_taken',
    'L-3 a name another room has is refused: ' || v_state);
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_stay_room_action(%L::uuid, %L::jsonb, %s, NULL)',
    v_venue, jsonb_build_object('unitId', v_u101, 'op', 'rename', 'name', repeat('x', 61)),
    public.issue_4691_l_version(v_deluxe)));
  PERFORM public.issue_4691_l_assert(v_state = '22023 stay_invalid_payload',
    'L-3 a name longer than 60 characters is refused: ' || v_state);
END;
$l3$;

RESET ROLE;
SELECT public.issue_4691_l_assert(
  (SELECT s.code = b.code AND s.label = 'Room 101 Lagoon' AND s.is_active
     FROM l_before b JOIN public.qr_spots s ON s.id = b.spot_id WHERE b.name = 'Room 101'),
  'L-3 the renamed room keeps its QR code; the spot label follows the name');

-- Booking fixtures: inserted as the admin with replication triggers off, so
-- this suite does not need a full quote and payment to make a booking exist.
--   Ada   tonight and tomorrow, Room 104 (booked nights).
--   Bola  arrived yesterday, leaves tomorrow, Room 105, in house.
SET LOCAL session_replication_role = replica;
INSERT INTO public.stay_reservation_groups (
  id, public_reference, quote_id, actor_key_hash, venue_id, brand_id,
  currency_code, mode, state, guest_snapshot, source_subtotal_minor,
  fee_total_minor, tax_total_minor, total_minor, idempotency_key, request_hash
) VALUES
  ('00000000-4691-4200-a000-000000000001', 'ST-4691L0000000000000A1', gen_random_uuid(), repeat('a', 64),
   '00000000-4691-4200-8000-000000000004', '00000000-4691-4200-8000-000000000002',
   'NGN', 'instant', 'confirmed', '{"name":"Ada Obi"}'::jsonb, 0, 0, 0, 0, 'issue4691-l-ada', repeat('1', 64)),
  ('00000000-4691-4200-a000-000000000002', 'ST-4691L0000000000000B2', gen_random_uuid(), repeat('a', 64),
   '00000000-4691-4200-8000-000000000004', '00000000-4691-4200-8000-000000000002',
   'NGN', 'instant', 'confirmed', '{"name":"Bola Ade"}'::jsonb, 0, 0, 0, 0, 'issue4691-l-bola', repeat('2', 64));
INSERT INTO public.stay_reservation_lines (
  id, group_id, quote_line_id, offering_id, kind, state,
  room_check_in, room_check_out, room_quantity, adults, children,
  base_minor, fee_minor, tax_minor, total_minor,
  offering_snapshot, price_snapshot, policy_snapshot
)
SELECT v.line_id, v.group_id, gen_random_uuid(), current_setting('issue4691l.deluxe')::uuid,
       'room', 'confirmed',
       current_setting('issue4691l.today')::date + v.in_offset,
       current_setting('issue4691l.today')::date + v.out_offset, 1, 2, 0,
       0, 0, 0, 0, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb
FROM (VALUES
  ('00000000-4691-4200-b000-000000000001'::uuid, '00000000-4691-4200-a000-000000000001'::uuid, 0, 2),
  ('00000000-4691-4200-b000-000000000002'::uuid, '00000000-4691-4200-a000-000000000002'::uuid, -1, 1)
) AS v(line_id, group_id, in_offset, out_offset);
INSERT INTO public.stay_inventory_commitments (
  group_id, reservation_line_id, resource_type, offering_id,
  room_date, quantity, exclusive_unit_id, state
)
SELECT '00000000-4691-4200-a000-000000000001'::uuid, '00000000-4691-4200-b000-000000000001'::uuid,
       'room_night', current_setting('issue4691l.deluxe')::uuid,
       current_setting('issue4691l.today')::date + v.night_offset, 1,
       public.issue_4691_l_unit('Room 104'), 'active'
FROM (VALUES (0), (1)) AS v(night_offset);
SET LOCAL session_replication_role = origin;
INSERT INTO public.stay_room_occupancies (
  group_id, line_id, ordinal, brand_id, offering_id, unit_id,
  status, checked_in_at, checked_in_by
) VALUES (
  '00000000-4691-4200-a000-000000000002'::uuid, '00000000-4691-4200-b000-000000000002'::uuid, 1,
  '00000000-4691-4200-8000-000000000002'::uuid,
  current_setting('issue4691l.deluxe')::uuid, public.issue_4691_l_unit('Room 105'),
  'in_house', now() - interval '1 day', '00000000-4691-4200-8000-000000000001'::uuid
);

-- L-4 remove.
SELECT set_config('role', 'authenticated', true);
DO $l4$
DECLARE
  v_venue uuid := '00000000-4691-4200-8000-000000000004';
  v_deluxe uuid := current_setting('issue4691l.deluxe')::uuid;
  v_suite uuid := current_setting('issue4691l.suite')::uuid;
  v_version bigint;
  v_state text;
  v_op text;
  v_room text;
BEGIN
  FOREACH v_room IN ARRAY ARRAY['Room 104', 'Room 105'] LOOP
    FOREACH v_op IN ARRAY ARRAY['remove', 'out_of_service'] LOOP
      v_state := public.issue_4691_l_try(format(
        'SELECT public.issue_4691_stay_room_action(%L::uuid, %L::jsonb, %s, NULL)',
        v_venue, jsonb_build_object('unitId', public.issue_4691_l_unit(v_room), 'op', v_op),
        public.issue_4691_l_version(v_deluxe)));
      PERFORM public.issue_4691_l_assert(v_state = '55000 stay_room_booked',
        format('L-4 %s (a guest holds it) cannot be %s: %s', v_room, v_op, v_state));
    END LOOP;
  END LOOP;
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_set_room_names(%L::uuid, %L::jsonb, %s, NULL)',
    v_venue,
    jsonb_build_object('offeringId', v_deluxe,
      'units', '[{"name":"Room 101 Lagoon"},{"name":"Room 102"},{"name":"Room 105"}]'::jsonb),
    public.issue_4691_l_version(v_deluxe)));
  PERFORM public.issue_4691_l_assert(v_state = '55000 stay_room_booked',
    'L-4 dropping booked Room 104 from the names is refused: ' || v_state);

  v_version := public.issue_4691_l_version(v_deluxe);
  PERFORM public.issue_4691_stay_room_action(v_venue,
    jsonb_build_object('unitId', public.issue_4691_l_unit('Room 102'), 'op', 'remove'),
    v_version, NULL);
  PERFORM public.issue_4691_l_assert(
    public.issue_4691_l_unit('Room 102') IS NULL
    AND public.issue_4691_l_version(v_deluxe) > v_version,
    'L-4 free Room 102 is removed');

  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_stay_room_action(%L::uuid, %L::jsonb, %s, NULL)',
    v_venue, jsonb_build_object('unitId', public.issue_4691_l_unit('Suite 1'), 'op', 'remove'),
    public.issue_4691_l_version(v_suite)));
  PERFORM public.issue_4691_l_assert(v_state = '55000 stay_room_last_room',
    'L-4 a room type''s only room cannot be removed: ' || v_state);
END;
$l4$;

RESET ROLE;
SELECT public.issue_4691_l_assert(
  (SELECT quantity FROM public.stay_offerings WHERE id = current_setting('issue4691l.deluxe')::uuid) = 3
  AND (SELECT count(*) FROM public.stay_units
        WHERE offering_id = current_setting('issue4691l.deluxe')::uuid AND status <> 'archived') = 3,
  'L-4 removing a room lowers the room count from 4 to 3');
SELECT public.issue_4691_l_assert(
  (SELECT NOT s.is_active FROM public.qr_spots s JOIN l_before b ON b.spot_id = s.id
    WHERE b.name = 'Room 102')
  AND (SELECT bool_and(s.is_active AND s.code = b.code)
         FROM l_before b JOIN public.qr_spots s ON s.id = b.spot_id
        WHERE b.name IN ('Room 101', 'Room 104', 'Suite 1')),
  'L-4 the removed room''s QR spot is off; the other rooms keep theirs, on');

-- L-5 / L-6 out of service, then which rooms are free tonight and tomorrow.
SELECT set_config('role', 'authenticated', true);
DO $l5$
DECLARE
  v_venue uuid := '00000000-4691-4200-8000-000000000004';
  v_deluxe uuid := current_setting('issue4691l.deluxe')::uuid;
  v_today date := current_setting('issue4691l.today')::date;
  v_u101 uuid := public.issue_4691_l_unit('Room 101 Lagoon');
  v jsonb;
  v_state text;
BEGIN
  PERFORM public.issue_4691_stay_room_action(v_venue,
    jsonb_build_object('unitId', v_u101, 'op', 'out_of_service'),
    public.issue_4691_l_version(v_deluxe), NULL);

  v := public.issue_4691_stay_free_units(v_venue, jsonb_build_object(
    'checkIn', v_today::text, 'checkOut', (v_today + 2)::text));
  PERFORM public.issue_4691_l_assert(
    (SELECT jsonb_object_agg(e->>'name', jsonb_build_array(e->'free', e->'reason', e->'guestName', e->>'status'))
       FROM jsonb_array_elements(v->'units') e)
    = jsonb_build_object(
        'Room 101 Lagoon', '[false, "out_of_service", null, "out_of_service"]'::jsonb,
        'Room 104', '[false, "booked", "Ada Obi", "active"]'::jsonb,
        'Room 105', '[false, "in_house", "Bola Ade", "active"]'::jsonb,
        'Suite 1', '[true, null, null, "active"]'::jsonb),
    'L-6 free rooms tonight and tomorrow, with reasons and (front desk) guest names: ' || (v->'units')::text);
  v := public.issue_4691_stay_free_units(v_venue, jsonb_build_object(
    'offeringId', v_deluxe, 'checkIn', (v_today + 2)::text, 'checkOut', (v_today + 3)::text));
  PERFORM public.issue_4691_l_assert(
    (SELECT jsonb_object_agg(e->>'name', e->'free') FROM jsonb_array_elements(v->'units') e)
    = '{"Room 101 Lagoon": false, "Room 104": true, "Room 105": true}'::jsonb,
    'L-6 one room type, two nights on: Room 104 and Room 105 are free again: ' || (v->'units')::text);
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_stay_free_units(%L::uuid, %L::jsonb)',
    v_venue, jsonb_build_object('checkIn', v_today::text, 'checkOut', v_today::text)));
  PERFORM public.issue_4691_l_assert(v_state = '22023 stay_invalid_payload',
    'L-6 an empty date range is refused: ' || v_state);

  PERFORM public.issue_4691_stay_room_action(v_venue,
    jsonb_build_object('unitId', v_u101, 'op', 'back_in_service'),
    public.issue_4691_l_version(v_deluxe), NULL);
  PERFORM public.issue_4691_l_assert(public.issue_4691_l_unit('Room 101 Lagoon') = v_u101,
    'L-5 Room 101 is back in service, same room');
END;
$l5$;

RESET ROLE;
SELECT public.issue_4691_l_assert(
  (SELECT u.status = 'active' FROM public.stay_units u JOIN l_before b ON b.unit_id = u.id
    WHERE b.name = 'Room 101')
  AND (SELECT s.code = b.code FROM l_before b JOIN public.qr_spots s ON s.id = b.spot_id
        WHERE b.name = 'Room 101'),
  'L-5 out of service and back keeps Room 101''s QR code');

-- L-7 removing a whole room type.
SELECT set_config('role', 'authenticated', true);
DO $l7$
DECLARE
  v_venue uuid := '00000000-4691-4200-8000-000000000004';
  v_deluxe uuid := current_setting('issue4691l.deluxe')::uuid;
  v_suite uuid := current_setting('issue4691l.suite')::uuid;
  v_state text;
BEGIN
  v_state := public.issue_4691_l_try(format(
    'SELECT public.biz_manage_stay_inventory(%L, %L::uuid, %L::jsonb, %s, NULL)',
    'change_status', v_venue,
    jsonb_build_object('offeringId', v_deluxe, 'status', 'archived'),
    public.issue_4691_l_version(v_deluxe)));
  PERFORM public.issue_4691_l_assert(v_state = '55000 stay_inventory_has_bookings',
    'L-7 a room type with bookings ahead cannot be removed: ' || v_state);
  PERFORM public.biz_manage_stay_inventory('change_status', v_venue,
    jsonb_build_object('offeringId', v_suite, 'status', 'archived'),
    public.issue_4691_l_version(v_suite), NULL);
END;
$l7$;

RESET ROLE;
SELECT public.issue_4691_l_assert(
  (SELECT status FROM public.stay_offerings WHERE id = current_setting('issue4691l.suite')::uuid) = 'archived'
  AND (SELECT u.status = 'archived' AND NOT s.is_active
         FROM l_before b JOIN public.stay_units u ON u.id = b.unit_id
         JOIN public.qr_spots s ON s.id = b.spot_id WHERE b.name = 'Suite 1')
  AND (SELECT status FROM public.stay_offerings WHERE id = current_setting('issue4691l.deluxe')::uuid) <> 'archived',
  'L-7 the Suite type is removed and its room''s QR spot is off; the Deluxe type stays');

-- L-8 a stranger, and anon.
SELECT set_config('request.jwt.claim.sub', '00000000-4691-4200-8000-000000000009', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-4691-4200-8000-000000000009', 'role', 'authenticated')::text,
  true
);
SELECT set_config('role', 'authenticated', true);
DO $stranger$
DECLARE
  v_venue uuid := '00000000-4691-4200-8000-000000000004';
  v_deluxe uuid := current_setting('issue4691l.deluxe')::uuid;
  v_today date := current_setting('issue4691l.today')::date;
  v_state text;
BEGIN
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_set_room_names(%L::uuid, %L::jsonb, %s, NULL)',
    v_venue, jsonb_build_object('offeringId', v_deluxe, 'units', '[]'::jsonb),
    public.issue_4691_l_version(v_deluxe)));
  PERFORM public.issue_4691_l_assert(v_state = '42501 forbidden',
    'L-8 a stranger cannot set room names: ' || v_state);
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_stay_room_action(%L::uuid, %L::jsonb, %s, NULL)',
    v_venue, jsonb_build_object('unitId', public.issue_4691_l_unit('Room 101 Lagoon'), 'op', 'remove'),
    public.issue_4691_l_version(v_deluxe)));
  PERFORM public.issue_4691_l_assert(v_state = '42501 forbidden',
    'L-8 a stranger cannot remove a room: ' || v_state);
  v_state := public.issue_4691_l_try(format(
    'SELECT public.issue_4691_stay_free_units(%L::uuid, %L::jsonb)',
    v_venue, jsonb_build_object('checkIn', v_today::text, 'checkOut', (v_today + 1)::text)));
  PERFORM public.issue_4691_l_assert(v_state = '42501 forbidden',
    'L-8 a stranger cannot read which rooms are free: ' || v_state);
END;
$stranger$;

RESET ROLE;
SELECT public.issue_4691_l_assert(
  NOT has_function_privilege('anon', 'public.issue_4691_set_room_names(uuid, jsonb, bigint, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.issue_4691_stay_room_action(uuid, jsonb, bigint, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.issue_4691_stay_free_units(uuid, jsonb)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.issue_4691_stay_free_units(uuid, jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_4691_room_unit_booked(uuid, date)', 'EXECUTE'),
  'L-8 the room RPCs are signed-in only; the booked-room helper is internal');

ROLLBACK;
