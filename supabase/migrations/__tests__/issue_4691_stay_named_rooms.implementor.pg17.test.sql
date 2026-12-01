-- MINGLA-INVARIANT: I-4691-STAY-SHAPE-SWITCH-GUARD | issue #4691 | A Stay offering cannot switch inventory_basis or unit_naming_mode while it has a live hold or a booking that has not ended, a room type's count cannot drop below what is held or booked on any night from today, and open room-night availability above a lowered count is lowered to it.
\set ON_ERROR_STOP on
-- #4691: hotels can name their rooms. Executable proof after the full replay:
--   N-1 positive control: names on a pooled room are refused (the old editor).
--   N-2 an existing pooled room switches to exclusive + named through
--       update_offering, then replace_units adds the names, and each name
--       gets an inactive room QR spot waiting for its kitchen.
--   N-3 a new room type created as exclusive + named saves with its names.
--   N-4 lowering a room count lowers open availability to the new count.
--   N-5 a switch is refused while a booking is active; allowed once released.
--   N-6 the count cannot drop below what is booked on a night.
BEGIN;

-- Lives in public (not pg_temp) because the checks run as `authenticated`;
-- the whole suite rolls back.
CREATE FUNCTION public.issue_4691_n_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4691 named rooms FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
VALUES (
  '00000000-4691-4000-8000-000000000001',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'owner-4691@example.test', now(), now()
);
INSERT INTO public.creator_accounts (id, created_at)
VALUES ('00000000-4691-4000-8000-000000000001', now());
INSERT INTO public.brands (
  id, account_id, name, slug, default_currency,
  paystack_subaccount_code, created_at, updated_at
) VALUES (
  '00000000-4691-4000-8000-000000000002',
  '00000000-4691-4000-8000-000000000001',
  'Issue 4691 Resort Brand', 'issue-4691-resort-brand', 'NGN',
  'ACCT_issue4691', now(), now()
);
INSERT INTO public.venue_listings (
  id, brand_id, slug, name, lat, lng, venue_category, claim_status
) VALUES (
  '00000000-4691-4000-8000-000000000004',
  '00000000-4691-4000-8000-000000000002',
  'issue4691resort', 'Issue 4691 Resort', 6.45, 3.47, 'stay', 'verified'
);

SELECT set_config('request.jwt.claim.sub', '00000000-4691-4000-8000-000000000001', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-4691-4000-8000-000000000001', 'role', 'authenticated')::text,
  true
);
SELECT set_config('role', 'authenticated', true);

DO $authoring$
DECLARE
  v_venue uuid := '00000000-4691-4000-8000-000000000004';
  v_result jsonb;
  v_room uuid;
  v_pooled uuid;
  v_new uuid;
  v_version bigint;
  v_state text;
BEGIN
  PERFORM public.biz_manage_stay_inventory(
    'save_settings', v_venue,
    '{"propertyKind":"resort","timezone":"Africa/Lagos","defaultBookingMode":"request","bookingState":"active"}'::jsonb,
    NULL, gen_random_uuid()
  );

  -- A pooled room type, as every hotel has today.
  v_result := public.biz_manage_stay_inventory(
    'create_offering', v_venue,
    '{"kind":"room","name":"Deluxe Lagoon Room","description":"Lagoon view","confirmationMode":"request","inventoryBasis":"pooled_units","unitNamingMode":"interchangeable","quantity":3,"maxGuests":2,"maxAdults":2,"maxChildren":0}'::jsonb,
    NULL, gen_random_uuid()
  );
  v_room := (v_result->>'offeringId')::uuid;
  PERFORM public.biz_manage_stay_inventory(
    'upsert_room_nights', v_venue,
    jsonb_build_object('offeringId', v_room, 'nights', jsonb_build_array(
      jsonb_build_object('localDate', (current_date + 2)::text, 'sellableQuantity', 3),
      jsonb_build_object('localDate', (current_date + 3)::text, 'sellableQuantity', 3)
    )),
    NULL, gen_random_uuid()
  );

  -- N-1 positive control: the old editor's call on a pooled room.
  SELECT version INTO v_version FROM public.stay_offerings WHERE id = v_room;
  BEGIN
    PERFORM public.biz_manage_stay_inventory(
      'replace_units', v_venue,
      jsonb_build_object('offeringId', v_room, 'units', '[{"name":"Room 101"}]'::jsonb),
      v_version, gen_random_uuid()
    );
    v_state := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM;
  END;
  PERFORM public.issue_4691_n_assert(v_state = 'stay_named_unit_not_allowed',
    'N-1 names on a pooled room are refused (the pre-fix editor path)');
  BEGIN
    PERFORM public.biz_manage_stay_inventory(
      'create_offering', v_venue,
      '{"kind":"room","name":"Old editor suite","inventoryBasis":"pooled_units","unitNamingMode":"named","quantity":1,"maxGuests":2,"maxAdults":2,"maxChildren":0,"units":[{"name":"Suite 1"}]}'::jsonb,
      NULL, gen_random_uuid()
    );
    v_state := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLSTATE;
  END;
  PERFORM public.issue_4691_n_assert(v_state = '23514',
    'N-1 creating a pooled + named room is refused (the pre-fix create path)');

  -- N-2 the fixed editor: switch the shape, then add the names.
  v_result := public.biz_manage_stay_inventory(
    'update_offering', v_venue,
    jsonb_build_object('offeringId', v_room, 'name', 'Deluxe Lagoon Room',
      'inventoryBasis', 'exclusive_units', 'unitNamingMode', 'named', 'quantity', 3),
    v_version, gen_random_uuid()
  );
  SELECT version INTO v_version FROM public.stay_offerings WHERE id = v_room;
  PERFORM public.biz_manage_stay_inventory(
    'replace_units', v_venue,
    jsonb_build_object('offeringId', v_room,
      'units', '[{"name":"Room 101"},{"name":"Room 102"},{"name":"Room 103"}]'::jsonb),
    v_version, gen_random_uuid()
  );
  PERFORM public.issue_4691_n_assert(
    (SELECT inventory_basis = 'exclusive_units' AND unit_naming_mode = 'named' AND quantity = 3
       FROM public.stay_offerings WHERE id = v_room),
    'N-2 an existing pooled room switches to exclusive + named');
  PERFORM public.issue_4691_n_assert(
    (SELECT count(*) FROM public.stay_units WHERE offering_id = v_room AND status = 'active') = 3,
    'N-2 Room 101-103 exist as active units');
  PERFORM public.issue_4691_n_assert(
    (SELECT count(*) FROM public.qr_spots s
       JOIN public.stay_units u ON u.id = s.stay_unit_id
      WHERE u.offering_id = v_room AND s.kind = 'room_unit'
        AND NOT s.is_active AND s.serving_menu_id IS NULL) = 3,
    'N-2 each named room gets an inactive room QR spot waiting for its kitchen');

  -- N-3 a new named room type saves in one call.
  v_result := public.biz_manage_stay_inventory(
    'create_offering', v_venue,
    '{"kind":"room","name":"Lagoon Suite","description":"Suite","confirmationMode":"request","inventoryBasis":"exclusive_units","unitNamingMode":"named","quantity":2,"maxGuests":2,"maxAdults":2,"maxChildren":0,"units":[{"name":"Suite 1"},{"name":"Suite 2"}]}'::jsonb,
    NULL, gen_random_uuid()
  );
  v_new := (v_result->>'offeringId')::uuid;
  PERFORM public.issue_4691_n_assert(
    (SELECT count(*) FROM public.stay_units WHERE offering_id = v_new AND status = 'active') = 2,
    'N-3 a new exclusive + named room type saves with its names');

  -- N-4 a lower count lowers open availability.
  v_result := public.biz_manage_stay_inventory(
    'create_offering', v_venue,
    '{"kind":"room","name":"Garden Room","description":"Garden","confirmationMode":"request","inventoryBasis":"pooled_units","unitNamingMode":"interchangeable","quantity":5,"maxGuests":2,"maxAdults":2,"maxChildren":0}'::jsonb,
    NULL, gen_random_uuid()
  );
  v_pooled := (v_result->>'offeringId')::uuid;
  PERFORM public.biz_manage_stay_inventory(
    'upsert_room_nights', v_venue,
    jsonb_build_object('offeringId', v_pooled, 'nights', jsonb_build_array(
      jsonb_build_object('localDate', (current_date + 2)::text, 'sellableQuantity', 5),
      jsonb_build_object('localDate', (current_date + 3)::text, 'sellableQuantity', 2)
    )),
    NULL, gen_random_uuid()
  );
  SELECT version INTO v_version FROM public.stay_offerings WHERE id = v_pooled;
  PERFORM public.biz_manage_stay_inventory(
    'update_offering', v_venue,
    jsonb_build_object('offeringId', v_pooled, 'quantity', 4),
    v_version, gen_random_uuid()
  );
  PERFORM public.issue_4691_n_assert(
    (SELECT sellable_quantity FROM public.stay_room_nights
      WHERE offering_id = v_pooled AND local_date = current_date + 2) = 4
    AND (SELECT sellable_quantity FROM public.stay_room_nights
      WHERE offering_id = v_pooled AND local_date = current_date + 3) = 2,
    'N-4 open availability above the new count drops to it; lower nights stay');
END;
$authoring$;

-- Booking fixtures: inserted as the admin with replication triggers off, so
-- this suite does not need a full quote and payment to make a booking exist.
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO public.stay_inventory_commitments (
  id, group_id, reservation_line_id, resource_type, offering_id,
  room_date, quantity, state
)
SELECT '00000000-4691-4000-8000-000000000091'::uuid, gen_random_uuid(), gen_random_uuid(),
       'room_night', (SELECT id FROM public.stay_offerings WHERE venue_id = '00000000-4691-4000-8000-000000000004' AND name = 'Deluxe Lagoon Room'), current_date + 2, 1, 'active'
UNION ALL
SELECT '00000000-4691-4000-8000-000000000092'::uuid, gen_random_uuid(), gen_random_uuid(),
       'room_night', (SELECT id FROM public.stay_offerings WHERE venue_id = '00000000-4691-4000-8000-000000000004' AND name = 'Garden Room'), current_date + 2, 3, 'active';
SET LOCAL session_replication_role = origin;
SELECT set_config('role', 'authenticated', true);

DO $guards$
DECLARE
  v_venue uuid := '00000000-4691-4000-8000-000000000004';
  v_room uuid := (SELECT id FROM public.stay_offerings WHERE venue_id = '00000000-4691-4000-8000-000000000004' AND name = 'Deluxe Lagoon Room');
  v_pooled uuid := (SELECT id FROM public.stay_offerings WHERE venue_id = '00000000-4691-4000-8000-000000000004' AND name = 'Garden Room');
  v_version bigint;
  v_state text;
BEGIN
  -- N-5 a switch under an active booking is refused.
  SELECT version INTO v_version FROM public.stay_offerings WHERE id = v_pooled;
  BEGIN
    PERFORM public.biz_manage_stay_inventory(
      'update_offering', v_venue,
      jsonb_build_object('offeringId', v_pooled,
        'inventoryBasis', 'exclusive_units', 'unitNamingMode', 'named', 'quantity', 4),
      v_version, gen_random_uuid()
    );
    v_state := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM;
  END;
  PERFORM public.issue_4691_n_assert(v_state = 'stay_inventory_has_bookings',
    'N-5 switching to named rooms under an active booking is refused');

  -- N-6 the count cannot drop below what is booked (3 booked on one night).
  BEGIN
    PERFORM public.biz_manage_stay_inventory(
      'update_offering', v_venue,
      jsonb_build_object('offeringId', v_pooled, 'quantity', 2),
      v_version, gen_random_uuid()
    );
    v_state := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLERRM;
  END;
  PERFORM public.issue_4691_n_assert(v_state = 'stay_room_count_below_bookings',
    'N-6 the count cannot drop below what is already booked');
  PERFORM public.biz_manage_stay_inventory(
    'update_offering', v_venue,
    jsonb_build_object('offeringId', v_pooled, 'quantity', 3),
    v_version, gen_random_uuid()
  );
  PERFORM public.issue_4691_n_assert(
    (SELECT quantity FROM public.stay_offerings WHERE id = v_pooled) = 3,
    'N-6 a count equal to the bookings is allowed');
END;
$guards$;

-- Released the same way it was made: with replication triggers off, because the
-- fixture has no reservation behind it and the #1388 scope trigger would refuse it.
RESET ROLE;
SET LOCAL session_replication_role = replica;
UPDATE public.stay_inventory_commitments
  SET state = 'released', released_at = now(), release_reason = 'test'
  WHERE id = '00000000-4691-4000-8000-000000000091';
SET LOCAL session_replication_role = origin;
SELECT set_config('role', 'authenticated', true);

DO $released$
DECLARE
  v_venue uuid := '00000000-4691-4000-8000-000000000004';
  v_room uuid := (SELECT id FROM public.stay_offerings WHERE venue_id = '00000000-4691-4000-8000-000000000004' AND name = 'Deluxe Lagoon Room');
  v_version bigint;
BEGIN
  -- Leaving named rooms: archive the names first, then switch back.
  SELECT version INTO v_version FROM public.stay_offerings WHERE id = v_room;
  PERFORM public.biz_manage_stay_inventory(
    'replace_units', v_venue,
    jsonb_build_object('offeringId', v_room, 'units', '[]'::jsonb),
    v_version, gen_random_uuid()
  );
  SELECT version INTO v_version FROM public.stay_offerings WHERE id = v_room;
  PERFORM public.biz_manage_stay_inventory(
    'update_offering', v_venue,
    jsonb_build_object('offeringId', v_room,
      'inventoryBasis', 'pooled_units', 'unitNamingMode', 'interchangeable'),
    v_version, gen_random_uuid()
  );
  PERFORM public.issue_4691_n_assert(
    (SELECT inventory_basis = 'pooled_units' AND unit_naming_mode = 'interchangeable'
       FROM public.stay_offerings WHERE id = v_room)
    AND (SELECT count(*) FROM public.qr_spots s
           JOIN public.stay_units u ON u.id = s.stay_unit_id
          WHERE u.offering_id = v_room AND s.is_active) = 0,
    'N-5 once the booking is released the switch back is allowed; no room QR stays active');
END;
$released$;

ROLLBACK;
