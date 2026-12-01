-- MINGLA-INVARIANT: I-4691-ROOM-SERVICE-AND-FRONT-DESK | issue #4691 | Room service (parents Stays and Menu) opens guest ordering for a hotel and switches its own self-serving room QR spots on and off with it, never touching a spot re-pointed at another venue, and the front desk changes a room's status or room only through version-checked, logged RPCs that refuse a room someone else holds.
\set ON_ERROR_STOP on
-- #4691 Rooms module, executable proof after the full replay:
--   R-1 room_service key, parents, built list and the stay preset.
--   R-2 switching Room service on (cascade) turns on Menu, opens ordering,
--       activates the hotel's own room spots, and a room code resolves.
--   R-3 a room added while Room service is on gets an active spot.
--   R-4 switching it off deactivates self-serving room spots only and closes
--       ordering; R-5 switching it on again reactivates them.
--   R-6 a non-Stay venue cannot have Room service, even by cascade.
--   R-7 the stay preset applies menu, room_service, kitchen_screens, till.
--   R-8 the spot kind decides: a room spot needs Room service, other spots
--       and the no-spot page need Table ordering.
--   R-9 the Orders switch (direct legacy write) moves both features.
--   R-10 a room back in service gets its QR spot back.
--   FD-1..FD-12 the front desk: arrivals, room taken, assign, stale version,
--       check in (and retry), undo, invalid transition, no-show, check out,
--       stranger refused; free rooms carry freeThrough, and an early
--       check-out or no-show releases the room's nights from today.
BEGIN;

-- Lives in public (not pg_temp) because the checks run as `authenticated`;
-- the whole suite rolls back.
CREATE FUNCTION public.issue_4691_r_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4691 rooms module FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at) VALUES
  ('00000000-4691-4100-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'owner-4691-rooms@example.test', now(), now()),
  ('00000000-4691-4100-8000-000000000009', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'stranger-4691-rooms@example.test', now(), now());
INSERT INTO public.creator_accounts (id, created_at)
VALUES ('00000000-4691-4100-8000-000000000001', now());
INSERT INTO public.brands (
  id, account_id, name, slug, default_currency,
  paystack_subaccount_code, created_at, updated_at
) VALUES (
  '00000000-4691-4100-8000-000000000002',
  '00000000-4691-4100-8000-000000000001',
  'Issue 4691 Rooms Brand', 'issue-4691-rooms-brand', 'NGN',
  'ACCT_issue4691r', now(), now()
);
INSERT INTO public.venue_listings (
  id, brand_id, slug, name, lat, lng, venue_category, claim_status
) VALUES
  ('00000000-4691-4100-8000-000000000004', '00000000-4691-4100-8000-000000000002',
   'issue4691rooms', 'Issue 4691 Rooms Resort', 6.45, 3.47, 'stay', 'verified'),
  ('00000000-4691-4100-8000-000000000005', '00000000-4691-4100-8000-000000000002',
   'issue4691kitchen', 'Issue 4691 Kitchen', 6.46, 3.48, 'restaurant', 'verified'),
  ('00000000-4691-4100-8000-000000000006', '00000000-4691-4100-8000-000000000002',
   'issue4691lodge', 'Issue 4691 Lodge', 6.47, 3.49, 'stay', 'verified');

-- R-1 the key lists and the preset.
SELECT public.issue_4691_r_assert(
  'room_service' = ANY(public.issue_4490_feature_keys())
  AND array_position(public.issue_4490_feature_keys(), 'room_service')
      > array_position(public.issue_4490_feature_keys(), 'stays')
  AND array_position(public.issue_4490_feature_keys(), 'room_service')
      > array_position(public.issue_4490_feature_keys(), 'menu')
  AND public.issue_4490_feature_parents('room_service') = ARRAY['stays', 'menu']
  AND 'room_service' = ANY(public.issue_4490_built_features())
  AND public.issue_4490_feature_preset('stay')
      = ARRAY['stays', 'menu', 'room_service', 'kitchen_screens', 'till'],
  'R-1 room_service is a built key after its parents (stays, menu); the stay preset starts with it');
SELECT public.issue_4691_r_assert(
  NOT (SELECT enabled FROM public.issue_4490_venue_feature_rows('00000000-4691-4100-8000-000000000004')
       WHERE feature_key = 'room_service')
  AND NOT (SELECT enabled FROM public.issue_4490_venue_feature_rows('00000000-4691-4100-8000-000000000004')
           WHERE feature_key = 'menu'),
  'R-1 a Stay with no stored rows reads Room service off and (no menu) Menu off');

SELECT set_config('request.jwt.claim.sub', '00000000-4691-4100-8000-000000000001', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-4691-4100-8000-000000000001', 'role', 'authenticated')::text,
  true
);
SELECT set_config('role', 'authenticated', true);

DO $authoring$
DECLARE
  v_venue uuid := '00000000-4691-4100-8000-000000000004';
BEGIN
  PERFORM public.biz_manage_stay_inventory(
    'save_settings', v_venue,
    '{"propertyKind":"resort","timezone":"Africa/Lagos","defaultBookingMode":"request","bookingState":"active"}'::jsonb,
    NULL, gen_random_uuid()
  );
  PERFORM public.biz_manage_stay_inventory(
    'create_offering', v_venue,
    '{"kind":"room","name":"Deluxe Lagoon Room","description":"Lagoon view","confirmationMode":"request","inventoryBasis":"exclusive_units","unitNamingMode":"named","quantity":4,"maxGuests":2,"maxAdults":2,"maxChildren":0,"units":[{"name":"Room 101"},{"name":"Room 102"},{"name":"Room 103"}]}'::jsonb,
    NULL, gen_random_uuid()
  );
END;
$authoring$;

RESET ROLE;
SELECT public.issue_4691_r_assert(
  (SELECT count(*) FROM public.qr_spots s
     JOIN public.stay_units u ON u.id = s.stay_unit_id
    WHERE u.venue_id = '00000000-4691-4100-8000-000000000004'
      AND s.kind = 'room_unit' AND NOT s.is_active) = 3,
  'R-2 before Room service each named room has an inactive room spot');
SELECT set_config('role', 'authenticated', true);

-- R-2 switch Room service on; the cascade turns Menu on first.
DO $on$
DECLARE
  v jsonb;
  v_state text;
BEGIN
  BEGIN
    PERFORM public.issue_4490_set_venue_feature('00000000-4691-4100-8000-000000000004',
      'room_service', true, NULL, NULL, NULL, 'r2-room-service-no-cascade');
    v_state := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM;
  END;
  PERFORM public.issue_4691_r_assert(v_state = 'feature_requires:menu',
    'R-2 without cascade Room service asks for Menu (Stays is already on): ' || v_state);
  v := public.issue_4490_set_venue_feature('00000000-4691-4100-8000-000000000004',
    'room_service', true, NULL, NULL, NULL, 'r2-room-service-on', true);
  PERFORM public.issue_4691_r_assert(v->'changed_keys' = '["menu", "room_service"]'::jsonb,
    'R-2 the cascade switches Menu then Room service on: ' || (v->'changed_keys')::text);
END;
$on$;

RESET ROLE;
SELECT public.issue_4691_r_assert(
  (SELECT ordering_enabled FROM public.venue_ordering_settings
    WHERE venue_id = '00000000-4691-4100-8000-000000000004')
  AND (SELECT NOT enabled FROM public.venue_features
        WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND feature_key = 'table_ordering')
  AND NOT (SELECT enabled FROM public.issue_4490_venue_feature_rows('00000000-4691-4100-8000-000000000004')
           WHERE feature_key = 'table_ordering'),
  'R-2 ordering is open for the rooms while Table ordering stays off (stored, not derived)');
SELECT public.issue_4691_r_assert(
  (SELECT count(*) FROM public.qr_spots s
     JOIN public.stay_units u ON u.id = s.stay_unit_id
    WHERE u.venue_id = '00000000-4691-4100-8000-000000000004'
      AND s.kind = 'room_unit' AND s.is_active
      AND s.serving_venue_id = '00000000-4691-4100-8000-000000000004') = 3,
  'R-2 Room service activates the three self-serving room spots');
SELECT public.issue_4691_r_assert(
  (SELECT r->>'state' = 'on' AND r->>'spot_state' = 'ok' AND r#>>'{spot,kind}' = 'room_unit'
     FROM (SELECT public.pg_public_venue_ordering_state(
             'issue-4691-rooms-brand', 'issue4691rooms',
             (SELECT s.code FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
               WHERE u.venue_id = '00000000-4691-4100-8000-000000000004' AND u.name = 'Room 101')) AS r) x),
  'R-2 a guest scanning Room 101 reaches an open ordering page for that room');

-- R-3 a room added now gets an active spot at once.
INSERT INTO public.stay_units (offering_id, brand_id, venue_id, name)
SELECT o.id, o.brand_id, o.venue_id, 'Room 104'
FROM public.stay_offerings o
WHERE o.venue_id = '00000000-4691-4100-8000-000000000004' AND o.name = 'Deluxe Lagoon Room';
SELECT public.issue_4691_r_assert(
  (SELECT s.is_active FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
    WHERE u.venue_id = '00000000-4691-4100-8000-000000000004' AND u.name = 'Room 104'),
  'R-3 a room added while Room service is on gets an active spot');

-- R-4 one room is re-pointed at the sibling kitchen; switching off leaves it.
UPDATE public.qr_spots s
   SET serving_venue_id = '00000000-4691-4100-8000-000000000005', is_active = true
  FROM public.stay_units u
 WHERE u.id = s.stay_unit_id AND u.name = 'Room 103'
   AND u.venue_id = '00000000-4691-4100-8000-000000000004';
SELECT set_config('role', 'authenticated', true);
SELECT public.issue_4490_set_venue_feature('00000000-4691-4100-8000-000000000004',
  'room_service', false, NULL, NULL, NULL, 'r4-room-service-off') IS NOT NULL AS room_service_off;
RESET ROLE;
SELECT public.issue_4691_r_assert(
  (SELECT count(*) FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
    WHERE u.venue_id = '00000000-4691-4100-8000-000000000004'
      AND s.serving_venue_id = '00000000-4691-4100-8000-000000000004' AND s.is_active) = 0
  AND (SELECT s.is_active FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
        WHERE u.venue_id = '00000000-4691-4100-8000-000000000004' AND u.name = 'Room 103'),
  'R-4 off deactivates every self-serving room spot and leaves the re-pointed one');
SELECT public.issue_4691_r_assert(
  NOT (SELECT ordering_enabled FROM public.venue_ordering_settings
        WHERE venue_id = '00000000-4691-4100-8000-000000000004')
  AND (SELECT r->>'spot_state' = 'unknown'
         FROM (SELECT public.pg_public_venue_ordering_state(
                 'issue-4691-rooms-brand', 'issue4691rooms',
                 (SELECT s.code FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
                   WHERE u.venue_id = '00000000-4691-4100-8000-000000000004' AND u.name = 'Room 101')) AS r) x),
  'R-4 with Room service and Table ordering off, ordering closes and the room code no longer resolves');

-- R-5 on again.
SELECT set_config('role', 'authenticated', true);
SELECT public.issue_4490_set_venue_feature('00000000-4691-4100-8000-000000000004',
  'room_service', true, NULL, NULL, NULL, 'r5-room-service-on-again') IS NOT NULL AS room_service_on_again;
RESET ROLE;
SELECT public.issue_4691_r_assert(
  (SELECT count(*) FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
    WHERE u.venue_id = '00000000-4691-4100-8000-000000000004'
      AND s.serving_venue_id = '00000000-4691-4100-8000-000000000004' AND s.is_active) = 3
  AND (SELECT ordering_enabled FROM public.venue_ordering_settings
        WHERE venue_id = '00000000-4691-4100-8000-000000000004'),
  'R-5 on again reactivates the three self-serving spots and reopens ordering');

-- R-8 the spot kind decides: with Room service on and Table ordering off,
-- a room spot orders, a custom (bar) spot and the no-spot page do not.
INSERT INTO public.qr_spots (
  brand_id, venue_id, kind, label, serving_venue_id, serving_menu_id,
  code, is_active, auto_provisioned, sort_order
) VALUES (
  '00000000-4691-4100-8000-000000000002', '00000000-4691-4100-8000-000000000004', 'custom', 'Pool bar',
  '00000000-4691-4100-8000-000000000004', NULL, 'pending0aa', true, false, 0
);
SELECT public.issue_4691_r_assert(
  public.issue_4691_guest_ordering_serves('00000000-4691-4100-8000-000000000004', 'room_unit', '00000000-4691-4100-8000-000000000004')
  AND NOT public.issue_4691_guest_ordering_serves('00000000-4691-4100-8000-000000000004', 'custom', '00000000-4691-4100-8000-000000000004')
  AND NOT public.issue_4691_guest_ordering_serves('00000000-4691-4100-8000-000000000004', 'table', '00000000-4691-4100-8000-000000000004')
  AND NOT public.issue_4691_guest_ordering_serves('00000000-4691-4100-8000-000000000004', NULL, NULL)
  AND public.issue_4691_guest_ordering_serves('00000000-4691-4100-8000-000000000005', 'room_unit', '00000000-4691-4100-8000-000000000004'),
  'R-8 a hotel''s own room spot needs Room service; other spots and no spot need Table ordering; a re-pointed room spot is its kitchen''s call');
SELECT public.issue_4691_r_assert(
  (SELECT ordering_enabled FROM public.venue_ordering_settings WHERE venue_id = '00000000-4691-4100-8000-000000000004')
  AND (SELECT r->>'state' = 'on'
         FROM (SELECT public.pg_public_venue_ordering_state(
                 'issue-4691-rooms-brand', 'issue4691rooms',
                 (SELECT s.code FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
                   WHERE u.venue_id = '00000000-4691-4100-8000-000000000004' AND u.name = 'Room 101')) AS r) x)
  AND (SELECT r->>'state' = 'off' AND r->>'spot_state' = 'ok' AND r#>>'{spot,kind}' = 'custom'
         FROM (SELECT public.pg_public_venue_ordering_state(
                 'issue-4691-rooms-brand', 'issue4691rooms',
                 (SELECT s.code FROM public.qr_spots s
                   WHERE s.venue_id = '00000000-4691-4100-8000-000000000004' AND s.label = 'Pool bar')) AS r) x)
  AND (SELECT r->>'state' = 'off' AND r->>'spot_state' = 'none'
         FROM (SELECT public.pg_public_venue_ordering_state(
                 'issue-4691-rooms-brand', 'issue4691rooms', NULL) AS r) x),
  'R-8 Room service on, Table ordering off: Room 101 reads on, the pool bar spot and the no-spot page read off');

-- R-9 the Orders switch (a direct write of the legacy column) keeps both
-- features consistent. Fixture: Table ordering's row was last written
-- earlier than Room service's (the suite runs in one transaction, so now()
-- never moves on its own).
UPDATE public.venue_features SET updated_at = now() - interval '1 day'
 WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND feature_key = 'table_ordering';
UPDATE public.venue_ordering_settings SET ordering_enabled = false WHERE venue_id = '00000000-4691-4100-8000-000000000004';
SELECT public.issue_4691_r_assert(
  NOT (SELECT enabled FROM public.venue_features WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND feature_key = 'room_service')
  AND NOT (SELECT enabled FROM public.venue_features WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND feature_key = 'table_ordering')
  AND (SELECT count(*) FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
        WHERE u.venue_id = '00000000-4691-4100-8000-000000000004' AND s.serving_venue_id = '00000000-4691-4100-8000-000000000004' AND s.is_active) = 0,
  'R-9 Orders off turns Room service (and its room spots) off with Table ordering');
UPDATE public.venue_ordering_settings SET ordering_enabled = true WHERE venue_id = '00000000-4691-4100-8000-000000000004';
SELECT public.issue_4691_r_assert(
  (SELECT enabled FROM public.venue_features WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND feature_key = 'room_service')
  AND NOT (SELECT enabled FROM public.venue_features WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND feature_key = 'table_ordering')
  AND (SELECT count(*) FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
        WHERE u.venue_id = '00000000-4691-4100-8000-000000000004' AND s.serving_venue_id = '00000000-4691-4100-8000-000000000004' AND s.is_active) = 3,
  'R-9 Orders on restores Room service (the one that was on), not Table ordering, and its room spots');

-- R-10 a room back in service gets its QR spot back.
UPDATE public.stay_units SET status = 'out_of_service'
 WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND name = 'Room 102';
SELECT public.issue_4691_r_assert(
  NOT (SELECT s.is_active FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
        WHERE u.venue_id = '00000000-4691-4100-8000-000000000004' AND u.name = 'Room 102'),
  'R-10 Room 102 out of service: its spot is off');
UPDATE public.stay_units SET status = 'active'
 WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND name = 'Room 102';
SELECT public.issue_4691_r_assert(
  (SELECT s.is_active FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
    WHERE u.venue_id = '00000000-4691-4100-8000-000000000004' AND u.name = 'Room 102'),
  'R-10 Room 102 back in service with Room service on: its spot is active again');

-- R-6 / R-7.
SELECT set_config('role', 'authenticated', true);
DO $other$
DECLARE
  v jsonb;
  v_state text;
BEGIN
  BEGIN
    PERFORM public.issue_4490_set_venue_feature('00000000-4691-4100-8000-000000000005',
      'room_service', true, NULL, NULL, NULL, 'r6-restaurant-room-service', true);
    v_state := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM;
  END;
  PERFORM public.issue_4691_r_assert(v_state = 'feature_requires:stays',
    'R-6 a restaurant cannot switch Room service on, even by cascade: ' || v_state);

  v := public.issue_4490_apply_feature_preset('00000000-4691-4100-8000-000000000006', 'stay', 'r7-stay-preset');
  PERFORM public.issue_4691_r_assert(
    v->'applied' = '["menu", "room_service", "kitchen_screens", "till"]'::jsonb
    AND v->'skipped' = '[{"key":"stays","reason":"already_on"}]'::jsonb,
    'R-7 the stay preset applies Menu, Room service, Kitchen screens and the Till: '
      || (v->'applied')::text || ' ' || (v->'skipped')::text);
END;
$other$;

-- Booking fixtures: inserted as the admin with replication triggers off, so
-- this suite does not need a full quote and payment to make a booking exist.
--   Ada   arrives today for 2 nights, Room 101.
--   Bola  arrives today for 2 nights, Room 102.
--   Chidi arrived 2 nights ago, leaves today, Room 103, already in house.
--   Dayo  arrives tomorrow for 2 nights, Room 103.
RESET ROLE;
-- Ids travel to the `authenticated` blocks as transaction-local settings.
SELECT
  set_config('issue4691.today', ((now() AT TIME ZONE 'Africa/Lagos')::date)::text, true),
  set_config('issue4691.offering', (SELECT id FROM public.stay_offerings
    WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND name = 'Deluxe Lagoon Room')::text, true),
  set_config('issue4691.u101', (SELECT id FROM public.stay_units
    WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND name = 'Room 101')::text, true),
  set_config('issue4691.u102', (SELECT id FROM public.stay_units
    WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND name = 'Room 102')::text, true),
  set_config('issue4691.u103', (SELECT id FROM public.stay_units
    WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND name = 'Room 103')::text, true),
  set_config('issue4691.u104', (SELECT id FROM public.stay_units
    WHERE venue_id = '00000000-4691-4100-8000-000000000004' AND name = 'Room 104')::text, true);
CREATE TEMP VIEW fd_ids AS
SELECT
  current_setting('issue4691.today')::date AS today,
  current_setting('issue4691.offering')::uuid AS offering_id,
  current_setting('issue4691.u101')::uuid AS u101,
  current_setting('issue4691.u102')::uuid AS u102,
  current_setting('issue4691.u103')::uuid AS u103,
  current_setting('issue4691.u104')::uuid AS u104;

SET LOCAL session_replication_role = replica;
INSERT INTO public.stay_reservation_groups (
  id, public_reference, quote_id, actor_key_hash, venue_id, brand_id,
  currency_code, mode, state, guest_snapshot, source_subtotal_minor,
  fee_total_minor, tax_total_minor, total_minor, idempotency_key, request_hash
) VALUES
  ('00000000-4691-4100-a000-000000000001', 'ST-4691A0000000000000A1', gen_random_uuid(), repeat('a', 64),
   '00000000-4691-4100-8000-000000000004', '00000000-4691-4100-8000-000000000002',
   'NGN', 'instant', 'confirmed', '{"name":"Ada Obi"}'::jsonb, 0, 0, 0, 0, 'issue4691-fd-ada', repeat('1', 64)),
  ('00000000-4691-4100-a000-000000000002', 'ST-4691A0000000000000B2', gen_random_uuid(), repeat('a', 64),
   '00000000-4691-4100-8000-000000000004', '00000000-4691-4100-8000-000000000002',
   'NGN', 'instant', 'confirmed', '{"name":"Bola Ade"}'::jsonb, 0, 0, 0, 0, 'issue4691-fd-bola', repeat('2', 64)),
  ('00000000-4691-4100-a000-000000000003', 'ST-4691A0000000000000C3', gen_random_uuid(), repeat('a', 64),
   '00000000-4691-4100-8000-000000000004', '00000000-4691-4100-8000-000000000002',
   'NGN', 'instant', 'confirmed', '{"name":"Chidi Eze"}'::jsonb, 0, 0, 0, 0, 'issue4691-fd-chidi', repeat('3', 64)),
  ('00000000-4691-4100-a000-000000000004', 'ST-4691A0000000000000D4', gen_random_uuid(), repeat('a', 64),
   '00000000-4691-4100-8000-000000000004', '00000000-4691-4100-8000-000000000002',
   'NGN', 'instant', 'confirmed', '{"name":"Dayo Ola"}'::jsonb, 0, 0, 0, 0, 'issue4691-fd-dayo', repeat('4', 64));
INSERT INTO public.stay_reservation_lines (
  id, group_id, quote_line_id, offering_id, kind, state,
  room_check_in, room_check_out, room_quantity, adults, children,
  base_minor, fee_minor, tax_minor, total_minor,
  offering_snapshot, price_snapshot, policy_snapshot
)
SELECT v.line_id, v.group_id, gen_random_uuid(), f.offering_id, 'room', 'confirmed',
       f.today + v.in_offset, f.today + v.out_offset, 1, 2, 0,
       0, 0, 0, 0, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb
FROM fd_ids f
CROSS JOIN (VALUES
  ('00000000-4691-4100-b000-000000000001'::uuid, '00000000-4691-4100-a000-000000000001'::uuid, 0, 2),
  ('00000000-4691-4100-b000-000000000002'::uuid, '00000000-4691-4100-a000-000000000002'::uuid, 0, 2),
  ('00000000-4691-4100-b000-000000000003'::uuid, '00000000-4691-4100-a000-000000000003'::uuid, -2, 0),
  ('00000000-4691-4100-b000-000000000004'::uuid, '00000000-4691-4100-a000-000000000004'::uuid, 1, 3)
) AS v(line_id, group_id, in_offset, out_offset);
INSERT INTO public.stay_inventory_commitments (
  group_id, reservation_line_id, resource_type, offering_id,
  room_date, quantity, exclusive_unit_id, state
)
SELECT v.group_id, v.line_id, 'room_night', f.offering_id,
       f.today + v.night_offset, 1,
       CASE v.room WHEN 101 THEN f.u101 WHEN 102 THEN f.u102 ELSE f.u103 END, 'active'
FROM fd_ids f
CROSS JOIN (VALUES
  ('00000000-4691-4100-a000-000000000001'::uuid, '00000000-4691-4100-b000-000000000001'::uuid, 101, 0),
  ('00000000-4691-4100-a000-000000000001'::uuid, '00000000-4691-4100-b000-000000000001'::uuid, 101, 1),
  ('00000000-4691-4100-a000-000000000002'::uuid, '00000000-4691-4100-b000-000000000002'::uuid, 102, 0),
  ('00000000-4691-4100-a000-000000000002'::uuid, '00000000-4691-4100-b000-000000000002'::uuid, 102, 1),
  ('00000000-4691-4100-a000-000000000003'::uuid, '00000000-4691-4100-b000-000000000003'::uuid, 103, -2),
  ('00000000-4691-4100-a000-000000000003'::uuid, '00000000-4691-4100-b000-000000000003'::uuid, 103, -1),
  ('00000000-4691-4100-a000-000000000004'::uuid, '00000000-4691-4100-b000-000000000004'::uuid, 103, 1),
  ('00000000-4691-4100-a000-000000000004'::uuid, '00000000-4691-4100-b000-000000000004'::uuid, 103, 2)
) AS v(group_id, line_id, room, night_offset);
SET LOCAL session_replication_role = origin;
INSERT INTO public.stay_room_occupancies (
  group_id, line_id, ordinal, venue_id, brand_id, offering_id, unit_id,
  status, checked_in_at, checked_in_by
)
SELECT '00000000-4691-4100-a000-000000000003', '00000000-4691-4100-b000-000000000003', 1,
       '00000000-4691-4100-8000-000000000004', '00000000-4691-4100-8000-000000000002',
       f.offering_id, f.u103, 'in_house', now() - interval '2 days',
       '00000000-4691-4100-8000-000000000001'
FROM fd_ids f;

SELECT set_config('role', 'authenticated', true);
DO $front_desk$
DECLARE
  v_venue uuid := '00000000-4691-4100-8000-000000000004';
  v_ada uuid := '00000000-4691-4100-b000-000000000001';
  v_bola uuid := '00000000-4691-4100-b000-000000000002';
  v_chidi uuid := '00000000-4691-4100-b000-000000000003';
  v_u101 uuid := current_setting('issue4691.u101')::uuid;
  v_u102 uuid := current_setting('issue4691.u102')::uuid;
  v_u104 uuid := current_setting('issue4691.u104')::uuid;
  v_today date := current_setting('issue4691.today')::date;
  v jsonb;
  v_state text;
  v_code text;
BEGIN
  -- FD-1 the day.
  v := public.issue_4691_front_desk_day(v_venue);
  PERFORM public.issue_4691_r_assert(
    v->>'localDate' = v_today::text AND v->>'timezone' = 'Africa/Lagos'
    AND v->>'checkInTime' = '15:00' AND v->>'checkOutTime' = '11:00',
    'FD-1 the day defaults to today in the hotel''s time zone, with its check-in and check-out times');
  PERFORM public.issue_4691_r_assert(
    (v#>>'{totals,rooms}')::int = 4 AND (v#>>'{totals,occupiedTonight}')::int = 2
    AND (v#>>'{totals,freeTonight}')::int = 2 AND (v#>>'{totals,arriving}')::int = 2
    AND (v#>>'{totals,inHouse}')::int = 0 AND (v#>>'{totals,leaving}')::int = 1,
    'FD-1 totals: 4 rooms, 2 taken tonight, 2 free, 2 arriving, 1 leaving: ' || (v->'totals')::text);
  PERFORM public.issue_4691_r_assert(
    (SELECT jsonb_agg(jsonb_build_array(e->>'guestName', e->>'unitName', e->>'status', e->>'reference')
                      ORDER BY e->>'reference')
       FROM jsonb_array_elements(v->'arriving') e)
    = '[["Ada Obi","Room 101","expected","ST-4691A0000000000000A1"],["Bola Ade","Room 102","expected","ST-4691A0000000000000B2"]]'::jsonb
    AND (v#>>'{arriving,0,nights}')::int = 2 AND (v#>>'{arriving,0,guests}')::int = 2
    AND (v#>>'{arriving,0,ordinal}')::int = 1 AND (v#>>'{arriving,0,version}')::int = 1,
    'FD-1 Ada and Bola arrive in the rooms their bookings hold: ' || (v->'arriving')::text);
  PERFORM public.issue_4691_r_assert(
    v#>>'{leaving,0,guestName}' = 'Chidi Eze' AND v#>>'{leaving,0,unitName}' = 'Room 103'
    AND v#>>'{leaving,0,status}' = 'in_house',
    'FD-1 Chidi is leaving from Room 103');
  PERFORM public.issue_4691_r_assert(
    (SELECT jsonb_agg(e->>'name' ORDER BY e->>'name') FROM jsonb_array_elements(v->'freeUnits') e)
      = '["Room 103", "Room 104"]'::jsonb,
    'FD-1 free tonight: Room 103 (Chidi leaves) and Room 104: ' || (v->'freeUnits')::text);
  PERFORM public.issue_4691_r_assert(
    (SELECT e->>'freeThrough' FROM jsonb_array_elements(v->'freeUnits') e WHERE e->>'name' = 'Room 103')
      = (v_today + 1)::text
    AND (SELECT e->'freeThrough' FROM jsonb_array_elements(v->'freeUnits') e WHERE e->>'name' = 'Room 104')
      = 'null'::jsonb,
    'FD-1 Room 103 is free only through tonight (Dayo arrives tomorrow); Room 104 has nothing ahead: '
      || (v->'freeUnits')::text);

  -- FD-2 a room another booking holds is refused.
  BEGIN
    PERFORM public.issue_4691_front_desk_action('assign', v_ada, 1, v_u102, 1);
    v_state := 'ok'; v_code := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM; v_code := SQLSTATE;
  END;
  PERFORM public.issue_4691_r_assert(v_state = 'front_desk_unit_taken' AND v_code = 'PT409',
    'FD-2 giving Ada Bola''s Room 102 is refused as taken (PT409): ' || v_state);
  BEGIN
    PERFORM public.issue_4691_front_desk_action('assign', v_ada, 1, current_setting('issue4691.u103')::uuid, 1);
    v_state := 'ok'; v_code := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM; v_code := SQLSTATE;
  END;
  PERFORM public.issue_4691_r_assert(v_state = 'front_desk_unit_taken' AND v_code = 'PT409',
    'FD-2 Room 103 (free tonight, taken tomorrow, so not free through Ada''s stay) is refused: ' || v_state);

  -- FD-3 move Ada to Room 104.
  v := public.issue_4691_front_desk_action('assign', v_ada, 1, v_u104, 1);
  PERFORM public.issue_4691_r_assert(
    (SELECT e->>'unitName' = 'Room 104' AND (e->>'version')::int = 2
       FROM jsonb_array_elements(v->'arriving') e WHERE (e->>'lineId')::uuid = v_ada),
    'FD-3 Ada now has Room 104 (version 2)');
  PERFORM public.issue_4691_r_assert(
    (SELECT jsonb_agg(e->>'name' ORDER BY e->>'name') FROM jsonb_array_elements(v->'freeUnits') e)
      = '["Room 101", "Room 103"]'::jsonb,
    'FD-3 Room 101 is free again: ' || (v->'freeUnits')::text);

  -- FD-4 a stale version is refused with PT409.
  BEGIN
    PERFORM public.issue_4691_front_desk_action('check_in', v_ada, 1, NULL, 1);
    v_state := 'ok'; v_code := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM; v_code := SQLSTATE;
  END;
  PERFORM public.issue_4691_r_assert(v_state = 'stale_write' AND v_code = 'PT409',
    'FD-4 a check-in against version 1 is a stale write (PT409): ' || v_state || ' ' || COALESCE(v_code, ''));

  -- FD-5 check in; FD-6 the retry is harmless.
  v := public.issue_4691_front_desk_action('check_in', v_ada, 1, NULL, 2);
  PERFORM public.issue_4691_r_assert(
    jsonb_array_length(v->'inHouse') = 1 AND v#>>'{inHouse,0,guestName}' = 'Ada Obi'
    AND v#>>'{inHouse,0,unitName}' = 'Room 104' AND (v#>>'{inHouse,0,version}')::int = 3
    AND jsonb_array_length(v->'arriving') = 1,
    'FD-5 Ada is in house in Room 104; only Bola is still arriving');
  v := public.issue_4691_front_desk_action('check_in', v_ada, 1, NULL, 2);
  PERFORM public.issue_4691_r_assert(
    (v#>>'{inHouse,0,version}')::int = 3 AND v#>>'{inHouse,0,status}' = 'in_house',
    'FD-6 retrying the same check-in answers with the day and changes nothing');

  -- FD-7 undo, then check in again.
  v := public.issue_4691_front_desk_action('undo_check_in', v_ada, 1, NULL, 3);
  PERFORM public.issue_4691_r_assert(
    jsonb_array_length(v->'inHouse') = 0 AND jsonb_array_length(v->'arriving') = 2,
    'FD-7 undoing the check-in puts Ada back with the arrivals');
  v := public.issue_4691_front_desk_action('check_in', v_ada, 1, NULL, 4);
  PERFORM public.issue_4691_r_assert(jsonb_array_length(v->'inHouse') = 1,
    'FD-7 Ada checks in again');

  -- FD-8 checking out a guest who never arrived is refused.
  BEGIN
    PERFORM public.issue_4691_front_desk_action('check_out', v_bola, 1, NULL, 1);
    v_state := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM;
  END;
  PERFORM public.issue_4691_r_assert(v_state = 'front_desk_invalid_state',
    'FD-8 Bola cannot be checked out before checking in: ' || v_state);

  -- FD-9 Bola is a no-show; FD-10 Chidi checks out; FD-11 Ada checks out.
  v := public.issue_4691_front_desk_action('no_show', v_bola, 1, NULL, 1);
  PERFORM public.issue_4691_r_assert(jsonb_array_length(v->'arriving') = 0,
    'FD-9 Bola marked no-show leaves the arrivals');
  v := public.issue_4691_front_desk_action('check_out', v_chidi, 1, NULL, 1);
  PERFORM public.issue_4691_r_assert(jsonb_array_length(v->'leaving') = 0,
    'FD-10 Chidi checked out leaves the departures');
  v := public.issue_4691_front_desk_action('check_out', v_ada, 1, NULL, 5);
  PERFORM public.issue_4691_r_assert(jsonb_array_length(v->'inHouse') = 0
    AND (v#>>'{totals,occupiedTonight}')::int = 0,
    'FD-11 Ada checked out; nobody is in tonight');
  PERFORM public.issue_4691_r_assert(
    (v#>>'{totals,freeTonight}')::int = 4 AND jsonb_array_length(v->'freeUnits') = 4,
    'FD-11 the early check-out and the no-show freed their rooms: freeTonight and freeUnits agree on 4: '
      || (v->'totals')::text || ' ' || (v->'freeUnits')::text);
END;
$front_desk$;

RESET ROLE;
SELECT public.issue_4691_r_assert(
  (SELECT count(*) FROM public.stay_inventory_commitments c, fd_ids f
    WHERE c.reservation_line_id = '00000000-4691-4100-b000-000000000001'
      AND c.exclusive_unit_id = f.u101 AND c.state = 'released'
      AND c.release_reason = 'unit_reassigned') = 2
  AND (SELECT count(*) FROM public.stay_inventory_commitments c, fd_ids f
        WHERE c.reservation_line_id = '00000000-4691-4100-b000-000000000001'
          AND c.exclusive_unit_id = f.u104) = 2,
  'FD-3 the move released Ada''s two Room 101 nights and committed two Room 104 nights');
SELECT public.issue_4691_r_assert(
  (SELECT count(*) FROM public.stay_inventory_commitments c, fd_ids f
    WHERE c.reservation_line_id = '00000000-4691-4100-b000-000000000001'
      AND c.exclusive_unit_id = f.u104 AND c.state = 'released'
      AND c.release_reason = 'checked_out_early' AND c.released_at IS NOT NULL
      AND c.room_date >= f.today) = 2
  AND (SELECT count(*) FROM public.stay_inventory_commitments c, fd_ids f
        WHERE c.reservation_line_id = '00000000-4691-4100-b000-000000000002'
          AND c.exclusive_unit_id = f.u102 AND c.state = 'released'
          AND c.release_reason = 'no_show' AND c.room_date >= f.today) = 2
  AND (SELECT count(*) FROM public.stay_inventory_commitments c
        WHERE c.reservation_line_id = '00000000-4691-4100-b000-000000000003'
          AND c.state = 'active') = 2
  AND (SELECT count(*) FROM public.stay_inventory_commitments c
        WHERE c.reservation_line_id = '00000000-4691-4100-b000-000000000004'
          AND c.state = 'active') = 2,
  'FD-9/FD-11 Ada''s early check-out and Bola''s no-show released their nights from today; Chidi''s past nights and Dayo''s booking are untouched');
SELECT public.issue_4691_r_assert(
  (SELECT array_agg(e.event_type ORDER BY e.created_at, e.event_type)
     FROM public.stay_reservation_events e
    WHERE e.group_id = '00000000-4691-4100-a000-000000000001') @> ARRAY[
      'stay_room_unit_assigned', 'stay_room_checked_in', 'stay_room_check_in_undone', 'stay_room_checked_out']
  AND EXISTS (SELECT 1 FROM public.stay_reservation_events e
               WHERE e.group_id = '00000000-4691-4100-a000-000000000002' AND e.event_type = 'stay_room_no_show')
  AND (SELECT count(*) FROM public.stay_reservation_events e
        WHERE e.group_id = '00000000-4691-4100-a000-000000000001' AND e.event_type = 'stay_room_checked_in') = 2,
  'FD-3..11 every change is logged once on the booking (the retry logged nothing)');
SELECT public.issue_4691_r_assert(
  (SELECT status = 'checked_out' AND checked_in_at IS NOT NULL AND checked_out_at IS NOT NULL
          AND checked_out_by = '00000000-4691-4100-8000-000000000001'
     FROM public.stay_room_occupancies
    WHERE line_id = '00000000-4691-4100-b000-000000000001' AND ordinal = 1),
  'FD-11 the occupancy records who checked Ada out and when');

-- FD-12 a stranger gets nothing.
SELECT set_config('request.jwt.claim.sub', '00000000-4691-4100-8000-000000000009', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-4691-4100-8000-000000000009', 'role', 'authenticated')::text,
  true
);
SELECT set_config('role', 'authenticated', true);
DO $stranger$
DECLARE
  v_state text;
  v_code text;
BEGIN
  BEGIN
    PERFORM public.issue_4691_front_desk_day('00000000-4691-4100-8000-000000000004');
    v_state := 'ok'; v_code := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM; v_code := SQLSTATE;
  END;
  PERFORM public.issue_4691_r_assert(v_state = 'front_desk_forbidden' AND v_code = '42501',
    'FD-12 a stranger cannot read the front desk: ' || v_state);
  BEGIN
    PERFORM public.issue_4691_front_desk_action('check_in',
      '00000000-4691-4100-b000-000000000002', 1, NULL, NULL);
    v_state := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM;
  END;
  PERFORM public.issue_4691_r_assert(v_state = 'front_desk_forbidden',
    'FD-12 a stranger cannot act at the front desk: ' || v_state);
END;
$stranger$;

RESET ROLE;
SELECT public.issue_4691_r_assert(
  NOT has_table_privilege('authenticated', 'public.stay_room_occupancies', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.stay_room_occupancies', 'SELECT')
  AND NOT has_function_privilege('anon', 'public.issue_4691_front_desk_day(uuid, date)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.issue_4691_front_desk_action(text, uuid, integer, uuid, bigint)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.issue_4691_front_desk_action(text, uuid, integer, uuid, bigint)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_4691_line_units(uuid)', 'EXECUTE')
  AND (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
        WHERE oid = 'public.stay_room_occupancies'::regclass),
  'FD-12 occupancies are RPC-only (RLS forced, no client grants); the RPCs are signed-in only');

ROLLBACK;
