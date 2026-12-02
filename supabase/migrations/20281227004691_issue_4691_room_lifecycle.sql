-- #4691 — hotel room lifecycle: rename, remove, out of service, search.
--
-- 1. `issue_4691_set_room_names` (the edge action `replace_units` now routes
--    here). The old body archived EVERY room of a room type and inserted new
--    ones, so one rename or removal gave every room a new QR code. The room
--    list is now diffed by trimmed, case-insensitive name: a room whose name
--    stays keeps its id and QR code; a name no longer listed is archived
--    (refused with `stay_room_booked` while a guest holds that room from
--    today on); a new name is inserted (its QR spot is provisioned by the
--    #1789 trigger). Same version check, same count rule, same answer.
-- 2. `issue_4691_stay_room_action`: one room out of service, back in service,
--    removed (archived, and the room type's count lowered by one), or renamed
--    (same id, same QR code; the #1789 trigger moves the spot label).
-- 3. `issue_4691_stay_free_units` (read): each room of the hotel, free or
--    not for a date range, with why (booked / in_house / out_of_service) and,
--    for front-desk staff only, the guest's name.
-- 4. Removing a whole room type (status -> archived) is refused while it has
--    bookings ahead, live holds or a guest in house
--    (`stay_inventory_has_bookings`); once archived, its rooms are archived
--    too so their QR codes switch off and Room service cannot switch them
--    back on.
--
-- Functions and triggers only: no new table or column (#2099 seal).
-- Static SQL. Conflicts raise PT409. Seth applies before merge.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Helpers.
-- ---------------------------------------------------------------------------
-- The hotel's today (its Stay time zone; UTC when it has none), as the shape
-- guard reads it.
CREATE OR REPLACE FUNCTION public.issue_4691_stay_today(p_venue_id uuid)
RETURNS date
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RETURN (
    now() AT TIME ZONE COALESCE((
      SELECT NULLIF(pg_catalog.btrim(s.timezone), '')
      FROM public.stay_settings s
      WHERE s.venue_id = p_venue_id
    ), 'UTC')
  )::date;
END;
$function$;

-- A guest holds this room from p_today on: an active booked night, a live
-- hold, a guest in house (even past check-out), or a front-desk assignment
-- of a confirmed stay that has not ended.
CREATE OR REPLACE FUNCTION public.issue_4691_room_unit_booked(
  p_unit_id uuid,
  p_today date
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RETURN EXISTS (
    SELECT 1
    FROM public.stay_inventory_commitments commitment
    WHERE commitment.exclusive_unit_id = p_unit_id
      AND commitment.resource_type = 'room_night'
      AND commitment.state = 'active'
      AND commitment.room_date >= p_today
  ) OR EXISTS (
    SELECT 1
    FROM public.stay_inventory_hold_slices slice_row
    JOIN public.stay_inventory_holds hold_row
      ON hold_row.id = slice_row.hold_id
    WHERE slice_row.exclusive_unit_id = p_unit_id
      AND slice_row.resource_type = 'room_night'
      AND slice_row.room_date >= p_today
      AND (
        (hold_row.state = 'active' AND hold_row.expires_at > now())
        OR hold_row.state = 'reconciliation_required'
      )
  ) OR EXISTS (
    SELECT 1
    FROM public.stay_room_occupancies occ
    JOIN public.stay_reservation_lines line_row
      ON line_row.id = occ.line_id
    WHERE occ.unit_id = p_unit_id
      AND (
        occ.status = 'in_house'
        OR (
          occ.status = 'expected'
          AND line_row.state = 'confirmed'
          AND line_row.room_check_out > p_today
        )
      )
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 1. Room names: keep the rooms whose name stays.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4691_set_room_names(
  p_venue_id uuid,
  p_payload jsonb,
  p_expected_version bigint,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_venue public.venue_listings%ROWTYPE;
  v_offering public.stay_offerings%ROWTYPE;
  v_offering_id uuid;
  v_units jsonb;
  v_item jsonb;
  v_name text;
  v_names text[] := '{}'::text[];
  v_keys text[] := '{}'::text[];
  v_exts text[] := '{}'::text[];
  v_matched text[] := '{}'::text[];
  v_archive uuid[] := '{}'::uuid[];
  v_keep_ids uuid[] := '{}'::uuid[];
  v_keep_pos integer[] := '{}'::integer[];
  v_unit record;
  v_key text;
  v_pos integer;
  v_today date;
  v_k integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_venue
  FROM public.venue_listings
  WHERE id = p_venue_id
  FOR UPDATE;
  IF NOT FOUND OR v_venue.venue_category <> 'stay' THEN
    RAISE EXCEPTION 'stay_venue_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.issue_1387_has_brand_capability(v_venue.brand_id, v_uid, 'inventory') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NOT NULL THEN
    PERFORM set_config('mingla.request_id', p_request_id, true);
  END IF;

  IF jsonb_typeof(COALESCE(p_payload, '{}'::jsonb)) <> 'object'
     OR COALESCE(p_payload->>'offeringId', '') !~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'stay_invalid_payload' USING ERRCODE = '22023';
  END IF;
  v_offering_id := (p_payload->>'offeringId')::uuid;
  SELECT * INTO v_offering
  FROM public.stay_offerings
  WHERE id = v_offering_id
    AND venue_id = p_venue_id
    AND inventory_basis = 'exclusive_units'
    AND unit_naming_mode = 'named'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stay_named_unit_not_allowed' USING ERRCODE = '22023';
  END IF;
  IF p_expected_version IS NULL OR v_offering.version <> p_expected_version THEN
    RAISE EXCEPTION 'stay_version_conflict' USING ERRCODE = 'PT409';
  END IF;
  v_units := COALESCE(p_payload->'units', '[]'::jsonb);
  IF jsonb_typeof(v_units) <> 'array'
     OR jsonb_array_length(v_units) > v_offering.quantity THEN
    RAISE EXCEPTION 'stay_unit_quantity_exceeded' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_units) LOOP
    IF jsonb_typeof(v_item) <> 'object'
       OR jsonb_typeof(v_item->'name') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'stay_invalid_payload' USING ERRCODE = '22023';
    END IF;
    v_name := pg_catalog.btrim(v_item->>'name');
    IF char_length(v_name) NOT BETWEEN 1 AND 120 THEN
      RAISE EXCEPTION 'stay_invalid_payload' USING ERRCODE = '22023';
    END IF;
    IF lower(v_name) = ANY(v_keys) THEN
      RAISE EXCEPTION 'stay_room_name_taken' USING ERRCODE = '23505';
    END IF;
    v_names := v_names || v_name;
    v_keys := v_keys || lower(v_name);
    v_exts := v_exts || NULLIF(pg_catalog.btrim(v_item->>'externalReference'), '');
  END LOOP;

  -- Match the current rooms (oldest first) to the listed names.
  FOR v_unit IN
    SELECT u.id, u.name
    FROM public.stay_units u
    WHERE u.offering_id = v_offering_id
      AND u.status <> 'archived'
    ORDER BY u.created_at, u.id
    FOR UPDATE
  LOOP
    v_key := lower(pg_catalog.btrim(v_unit.name));
    v_pos := array_position(v_keys, v_key);
    IF v_pos IS NULL OR v_key = ANY(v_matched) THEN
      v_archive := v_archive || v_unit.id;
    ELSE
      v_matched := v_matched || v_key;
      v_keep_ids := v_keep_ids || v_unit.id;
      v_keep_pos := v_keep_pos || v_pos;
    END IF;
  END LOOP;

  v_today := public.issue_4691_stay_today(p_venue_id);
  IF EXISTS (
    SELECT 1 FROM unnest(v_archive) AS gone(id)
    WHERE public.issue_4691_room_unit_booked(gone.id, v_today)
  ) THEN
    RAISE EXCEPTION 'stay_room_booked' USING ERRCODE = '55000';
  END IF;

  -- Archive first (frees the count and the name), then keep, then add.
  UPDATE public.stay_units
    SET status = 'archived', updated_by = v_uid, updated_at = now(),
        version = version + 1
    WHERE id = ANY(v_archive);

  FOR v_k IN 1..COALESCE(array_length(v_keep_ids, 1), 0) LOOP
    UPDATE public.stay_units
      SET name = v_names[v_keep_pos[v_k]],
          external_reference = v_exts[v_keep_pos[v_k]],
          updated_by = v_uid, updated_at = now(),
          version = version + 1
      WHERE id = v_keep_ids[v_k]
        AND (
          name IS DISTINCT FROM v_names[v_keep_pos[v_k]]
          OR external_reference IS DISTINCT FROM v_exts[v_keep_pos[v_k]]
        );
  END LOOP;

  FOR v_k IN 1..COALESCE(array_length(v_keys, 1), 0) LOOP
    IF NOT (v_keys[v_k] = ANY(v_matched)) THEN
      INSERT INTO public.stay_units (
        offering_id, brand_id, venue_id, name, external_reference,
        created_by, updated_by
      ) VALUES (
        v_offering_id, v_venue.brand_id, p_venue_id,
        v_names[v_k], v_exts[v_k], v_uid, v_uid
      );
    END IF;
  END LOOP;

  UPDATE public.stay_offerings
    SET version = version + 1, updated_by = v_uid, updated_at = now()
    WHERE id = v_offering_id;

  RETURN jsonb_build_object(
    'inventory', public.issue_1387_stay_inventory_snapshot(p_venue_id),
    'offeringId', v_offering_id,
    'requestId', p_request_id
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 2. One room: out of service, back in service, remove, rename.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4691_stay_room_action(
  p_venue_id uuid,
  p_payload jsonb,
  p_expected_version bigint,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_venue public.venue_listings%ROWTYPE;
  v_offering public.stay_offerings%ROWTYPE;
  v_unit public.stay_units%ROWTYPE;
  v_unit_id uuid;
  v_op text;
  v_name text;
  v_today date;
  v_changed boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_venue
  FROM public.venue_listings
  WHERE id = p_venue_id
  FOR UPDATE;
  IF NOT FOUND OR v_venue.venue_category <> 'stay' THEN
    RAISE EXCEPTION 'stay_venue_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.issue_1387_has_brand_capability(v_venue.brand_id, v_uid, 'inventory') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NOT NULL THEN
    PERFORM set_config('mingla.request_id', p_request_id, true);
  END IF;

  v_op := lower(pg_catalog.btrim(COALESCE(p_payload->>'op', '')));
  IF jsonb_typeof(COALESCE(p_payload, '{}'::jsonb)) <> 'object'
     OR v_op NOT IN ('out_of_service', 'back_in_service', 'remove', 'rename')
     OR COALESCE(p_payload->>'unitId', '') !~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'stay_invalid_payload' USING ERRCODE = '22023';
  END IF;
  v_unit_id := (p_payload->>'unitId')::uuid;

  SELECT o.* INTO v_offering
  FROM public.stay_offerings o
  JOIN public.stay_units u ON u.offering_id = o.id
  WHERE u.id = v_unit_id
    AND u.venue_id = p_venue_id
    AND o.venue_id = p_venue_id
  FOR UPDATE OF o;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stay_room_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_unit
  FROM public.stay_units
  WHERE id = v_unit_id
  FOR UPDATE;
  IF v_unit.status = 'archived' THEN
    RAISE EXCEPTION 'stay_room_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF p_expected_version IS NULL OR v_offering.version <> p_expected_version THEN
    RAISE EXCEPTION 'stay_version_conflict' USING ERRCODE = 'PT409';
  END IF;
  v_today := public.issue_4691_stay_today(p_venue_id);

  IF v_op = 'out_of_service' THEN
    IF v_unit.status = 'active' THEN
      IF public.issue_4691_room_unit_booked(v_unit.id, v_today) THEN
        RAISE EXCEPTION 'stay_room_booked' USING ERRCODE = '55000';
      END IF;
      UPDATE public.stay_units
        SET status = 'out_of_service', updated_by = v_uid, updated_at = now(),
            version = version + 1
        WHERE id = v_unit.id;
      v_changed := true;
    END IF;
  ELSIF v_op = 'back_in_service' THEN
    IF v_unit.status = 'out_of_service' THEN
      UPDATE public.stay_units
        SET status = 'active', updated_by = v_uid, updated_at = now(),
            version = version + 1
        WHERE id = v_unit.id;
      v_changed := true;
    END IF;
  ELSIF v_op = 'remove' THEN
    IF public.issue_4691_room_unit_booked(v_unit.id, v_today) THEN
      RAISE EXCEPTION 'stay_room_booked' USING ERRCODE = '55000';
    END IF;
    IF COALESCE(v_offering.quantity, 0) <= 1
       OR NOT EXISTS (
         SELECT 1 FROM public.stay_units other
         WHERE other.offering_id = v_offering.id
           AND other.id <> v_unit.id
           AND other.status = 'active'
       ) THEN
      RAISE EXCEPTION 'stay_room_last_room' USING ERRCODE = '55000';
    END IF;
    -- Archive first so the count guard sees one room fewer, then lower the
    -- count (the shape guard lowers open nights above it).
    UPDATE public.stay_units
      SET status = 'archived', updated_by = v_uid, updated_at = now(),
          version = version + 1
      WHERE id = v_unit.id;
    UPDATE public.stay_offerings
      SET quantity = quantity - 1, updated_by = v_uid, updated_at = now()
      WHERE id = v_offering.id;
    v_changed := true;
  ELSE
    IF jsonb_typeof(p_payload->'name') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'stay_invalid_payload' USING ERRCODE = '22023';
    END IF;
    v_name := pg_catalog.btrim(p_payload->>'name');
    IF char_length(v_name) NOT BETWEEN 1 AND 60 THEN
      RAISE EXCEPTION 'stay_invalid_payload' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.stay_units other
      WHERE other.offering_id = v_offering.id
        AND other.id <> v_unit.id
        AND other.status <> 'archived'
        AND lower(pg_catalog.btrim(other.name)) = lower(v_name)
    ) THEN
      RAISE EXCEPTION 'stay_room_name_taken' USING ERRCODE = '23505';
    END IF;
    IF v_unit.name IS DISTINCT FROM v_name THEN
      -- Same id, same QR code: tg_issue_1789_sync_spot_from_unit moves the
      -- auto-provisioned spot's label unless the operator renamed the spot.
      UPDATE public.stay_units
        SET name = v_name, updated_by = v_uid, updated_at = now(),
            version = version + 1
        WHERE id = v_unit.id;
      v_changed := true;
    END IF;
  END IF;

  IF v_changed THEN
    UPDATE public.stay_offerings
      SET version = version + 1, updated_by = v_uid, updated_at = now()
      WHERE id = v_offering.id;
  END IF;

  RETURN jsonb_build_object(
    'inventory', public.issue_1387_stay_inventory_snapshot(p_venue_id),
    'offeringId', v_offering.id,
    'requestId', p_request_id
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Which rooms are free for a date range (read).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4691_stay_free_units(
  p_venue_id uuid,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_venue public.venue_listings%ROWTYPE;
  v_front_desk boolean;
  v_offering_id uuid;
  v_in date;
  v_out date;
  v_today date;
  v_units jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_venue
  FROM public.venue_listings
  WHERE id = p_venue_id;
  IF NOT FOUND OR v_venue.venue_category <> 'stay' THEN
    RAISE EXCEPTION 'stay_venue_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_front_desk := COALESCE(public.issue_4691_front_desk_allowed(p_venue_id, v_uid), false);
  IF NOT v_front_desk
     AND NOT public.issue_1387_has_brand_capability(v_venue.brand_id, v_uid, 'inventory') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF jsonb_typeof(COALESCE(p_payload, '{}'::jsonb)) <> 'object'
     OR COALESCE(p_payload->>'checkIn', '') !~ '^\d{4}-\d{2}-\d{2}$'
     OR COALESCE(p_payload->>'checkOut', '') !~ '^\d{4}-\d{2}-\d{2}$'
     OR (
       NULLIF(p_payload->>'offeringId', '') IS NOT NULL
       AND p_payload->>'offeringId' !~*
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     ) THEN
    RAISE EXCEPTION 'stay_invalid_payload' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_in := (p_payload->>'checkIn')::date;
    v_out := (p_payload->>'checkOut')::date;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'stay_invalid_payload' USING ERRCODE = '22023';
  END;
  IF v_out <= v_in THEN
    RAISE EXCEPTION 'stay_invalid_payload' USING ERRCODE = '22023';
  END IF;
  IF v_out - v_in > 366 THEN
    RAISE EXCEPTION 'stay_date_range_too_large' USING ERRCODE = '22023';
  END IF;
  v_offering_id := NULLIF(p_payload->>'offeringId', '')::uuid;
  IF v_offering_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.stay_offerings o
    WHERE o.id = v_offering_id
      AND o.venue_id = p_venue_id
      AND o.kind = 'room'
      AND o.status <> 'archived'
  ) THEN
    RAISE EXCEPTION 'stay_offering_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_today := public.issue_4691_stay_today(p_venue_id);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'unitId', r.unit_id,
      'offeringId', r.offering_id,
      'offeringName', r.offering_name,
      'name', r.unit_name,
      'status', r.unit_status,
      'free', r.reason IS NULL,
      'reason', r.reason,
      'guestName', CASE
        WHEN v_front_desk AND r.reason IN ('booked', 'in_house')
        THEN NULLIF(pg_catalog.btrim(COALESCE(r.guest_name, '')), '')
        ELSE NULL
      END
    ) ORDER BY r.offering_name, r.offering_id, r.name_number NULLS LAST,
               lower(r.unit_name), r.unit_id), '[]'::jsonb)
  INTO v_units
  FROM (
    SELECT
      unit_row.id AS unit_id,
      unit_row.name AS unit_name,
      unit_row.status AS unit_status,
      offering.id AS offering_id,
      offering.name AS offering_name,
      NULLIF(substring(unit_row.name FROM '[0-9]{1,12}'), '')::numeric AS name_number,
      CASE
        WHEN unit_row.status = 'out_of_service' THEN 'out_of_service'
        WHEN in_house.hit THEN 'in_house'
        WHEN booked.hit THEN 'booked'
        ELSE NULL
      END AS reason,
      CASE
        WHEN unit_row.status = 'out_of_service' THEN NULL
        WHEN in_house.hit THEN in_house.guest_name
        WHEN booked.hit THEN booked.guest_name
        ELSE NULL
      END AS guest_name
    FROM public.stay_units unit_row
    JOIN public.stay_offerings offering ON offering.id = unit_row.offering_id
    LEFT JOIN LATERAL (
      SELECT true AS hit, grp.guest_snapshot->>'name' AS guest_name
      FROM public.stay_room_occupancies occ
      JOIN public.stay_reservation_lines line_row ON line_row.id = occ.line_id
      JOIN public.stay_reservation_groups grp ON grp.id = occ.group_id
      WHERE occ.unit_id = unit_row.id
        AND occ.status = 'in_house'
        AND line_row.room_check_in < v_out
        -- A guest still in house after check-out keeps the room through today.
        AND GREATEST(line_row.room_check_out, v_today + 1) > v_in
      ORDER BY line_row.room_check_in, occ.id
      LIMIT 1
    ) in_house ON true
    LEFT JOIN LATERAL (
      SELECT true AS hit, taken.guest_name
      FROM (
        SELECT commitment.room_date AS taken_date,
               grp.guest_snapshot->>'name' AS guest_name
        FROM public.stay_inventory_commitments commitment
        LEFT JOIN public.stay_reservation_groups grp ON grp.id = commitment.group_id
        WHERE commitment.exclusive_unit_id = unit_row.id
          AND commitment.resource_type = 'room_night'
          AND commitment.state = 'active'
          AND commitment.room_date >= v_in
          AND commitment.room_date < v_out
        UNION ALL
        SELECT slice_row.room_date, NULL::text
        FROM public.stay_inventory_hold_slices slice_row
        JOIN public.stay_inventory_holds hold_row ON hold_row.id = slice_row.hold_id
        WHERE slice_row.exclusive_unit_id = unit_row.id
          AND slice_row.resource_type = 'room_night'
          AND slice_row.room_date >= v_in
          AND slice_row.room_date < v_out
          AND (
            (hold_row.state = 'active' AND hold_row.expires_at > now())
            OR hold_row.state = 'reconciliation_required'
          )
        UNION ALL
        SELECT GREATEST(line_row.room_check_in, v_in),
               grp.guest_snapshot->>'name'
        FROM public.stay_room_occupancies occ
        JOIN public.stay_reservation_lines line_row ON line_row.id = occ.line_id
        JOIN public.stay_reservation_groups grp ON grp.id = occ.group_id
        WHERE occ.unit_id = unit_row.id
          AND occ.status = 'expected'
          AND line_row.state = 'confirmed'
          AND line_row.room_check_in < v_out
          AND line_row.room_check_out > v_in
      ) taken
      ORDER BY taken.taken_date, taken.guest_name NULLS LAST
      LIMIT 1
    ) booked ON true
    WHERE unit_row.venue_id = p_venue_id
      AND unit_row.status <> 'archived'
      AND offering.venue_id = p_venue_id
      AND offering.kind = 'room'
      AND offering.status <> 'archived'
      AND (v_offering_id IS NULL OR offering.id = v_offering_id)
  ) r;

  RETURN jsonb_build_object(
    'checkIn', v_in,
    'checkOut', v_out,
    'units', v_units
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Removing a whole room type.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4691_guard_stay_archive()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_today date;
BEGIN
  IF NEW.status <> 'archived' OR OLD.status = 'archived' THEN
    RETURN NEW;
  END IF;
  v_today := public.issue_4691_stay_today(NEW.venue_id);
  IF EXISTS (
    SELECT 1
    FROM public.stay_inventory_hold_slices slice_row
    JOIN public.stay_inventory_holds hold_row
      ON hold_row.id = slice_row.hold_id
    WHERE slice_row.offering_id = NEW.id
      AND (
        (hold_row.state = 'active' AND hold_row.expires_at > now())
        OR hold_row.state = 'reconciliation_required'
      )
  ) OR EXISTS (
    SELECT 1
    FROM public.stay_inventory_commitments commitment
    LEFT JOIN public.stay_place_windows place_window
      ON place_window.id = commitment.place_window_id
    WHERE commitment.offering_id = NEW.id
      AND commitment.state = 'active'
      AND (
        (
          commitment.resource_type = 'room_night'
          AND commitment.room_date >= v_today
        )
        OR (
          commitment.resource_type = 'place_window'
          AND place_window.ends_at > now()
        )
      )
  ) OR EXISTS (
    SELECT 1
    FROM public.stay_room_occupancies occ
    WHERE occ.offering_id = NEW.id
      AND occ.status = 'in_house'
  ) THEN
    RAISE EXCEPTION 'stay_inventory_has_bookings' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS stay_offering_archive_guard ON public.stay_offerings;
CREATE TRIGGER stay_offering_archive_guard
  BEFORE UPDATE OF status
  ON public.stay_offerings
  FOR EACH ROW
  WHEN (NEW.status = 'archived' AND OLD.status IS DISTINCT FROM 'archived')
  EXECUTE FUNCTION public.issue_4691_guard_stay_archive();

-- An archived room type's rooms are archived too: their QR spots switch off
-- (tg_issue_1789_sync_spot_from_unit) and Room service never switches them
-- back on (issue_4691_room_service_spots only wakes spots of active rooms).
CREATE OR REPLACE FUNCTION public.issue_4691_archive_offering_rooms()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.status = 'archived'
     AND OLD.status IS DISTINCT FROM 'archived'
     AND NEW.inventory_basis = 'exclusive_units'
     AND NEW.unit_naming_mode = 'named' THEN
    UPDATE public.stay_units unit_row
       SET status = 'archived',
           updated_by = COALESCE(NEW.updated_by, unit_row.updated_by),
           updated_at = now(),
           version = unit_row.version + 1
     WHERE unit_row.offering_id = NEW.id
       AND unit_row.status <> 'archived';
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS stay_offering_archive_rooms ON public.stay_offerings;
CREATE TRIGGER stay_offering_archive_rooms
  AFTER UPDATE OF status
  ON public.stay_offerings
  FOR EACH ROW
  WHEN (NEW.status = 'archived' AND OLD.status IS DISTINCT FROM 'archived')
  EXECUTE FUNCTION public.issue_4691_archive_offering_rooms();

-- ---------------------------------------------------------------------------
-- Grants: the three room RPCs are signed-in only; helpers and trigger
-- functions are internal.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.issue_4691_stay_today(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4691_stay_today(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4691_room_unit_booked(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4691_room_unit_booked(uuid, date) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4691_guard_stay_archive() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4691_archive_offering_rooms() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4691_set_room_names(uuid, jsonb, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4691_set_room_names(uuid, jsonb, bigint, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.issue_4691_stay_room_action(uuid, jsonb, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4691_stay_room_action(uuid, jsonb, bigint, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.issue_4691_stay_free_units(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4691_stay_free_units(uuid, jsonb) TO authenticated, service_role;

COMMIT;
