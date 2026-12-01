-- #4691 — hotels can name their rooms (Room 101 … Room 120).
--
-- The Host editor now switches an existing room type between "Any one will do"
-- (pooled_units + interchangeable) and "Each one is named" (exclusive_units +
-- named) through `update_offering`, and sets the room count to the number of
-- names. `update_offering` already accepted those fields; nothing guarded what
-- a switch or a smaller count does to bookings and open availability. This
-- trigger does, for every writer of `stay_offerings`:
--
-- 1. A switch of inventory_basis or unit_naming_mode is refused while the
--    offering has a live hold or an active booking that has not ended. Those
--    bookings were made under the old shape (a pooled booking holds no named
--    room), so switching under them would leave guests without a room.
--    Code: `stay_inventory_has_bookings`.
-- 2. A room type's count cannot drop below what is already held or booked on
--    any night from today on. Code: `stay_room_count_below_bookings`.
-- 3. Open availability above the new count is lowered to the new count, so a
--    smaller count can never sell more rooms than exist. (The room-night row
--    guard only checks `sellable_quantity <= quantity` when a night is written,
--    so without this a lowered count left older nights over-selling.)

CREATE OR REPLACE FUNCTION public.issue_4691_guard_stay_shape_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_today date;
BEGIN
  v_today := (
    now() AT TIME ZONE COALESCE((
      SELECT s.timezone
      FROM public.stay_settings s
      WHERE s.venue_id = NEW.venue_id
    ), 'UTC')
  )::date;

  IF NEW.inventory_basis IS DISTINCT FROM OLD.inventory_basis
     OR NEW.unit_naming_mode IS DISTINCT FROM OLD.unit_naming_mode THEN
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
    ) THEN
      RAISE EXCEPTION 'stay_inventory_has_bookings' USING ERRCODE = '55000';
    END IF;
  END IF;

  IF NEW.kind = 'room'
     AND NEW.quantity IS NOT NULL
     AND OLD.quantity IS NOT NULL
     AND NEW.quantity < OLD.quantity THEN
    IF EXISTS (
      SELECT 1
      FROM (
        SELECT slice_row.room_date AS room_date, slice_row.quantity AS quantity
        FROM public.stay_inventory_hold_slices slice_row
        JOIN public.stay_inventory_holds hold_row
          ON hold_row.id = slice_row.hold_id
        WHERE slice_row.offering_id = NEW.id
          AND slice_row.resource_type = 'room_night'
          AND slice_row.room_date >= v_today
          AND (
            (hold_row.state = 'active' AND hold_row.expires_at > now())
            OR hold_row.state = 'reconciliation_required'
          )
        UNION ALL
        SELECT commitment.room_date, commitment.quantity
        FROM public.stay_inventory_commitments commitment
        WHERE commitment.offering_id = NEW.id
          AND commitment.resource_type = 'room_night'
          AND commitment.state = 'active'
          AND commitment.room_date >= v_today
      ) taken
      GROUP BY taken.room_date
      HAVING sum(taken.quantity) > NEW.quantity
    ) THEN
      RAISE EXCEPTION 'stay_room_count_below_bookings' USING ERRCODE = '55000';
    END IF;

    UPDATE public.stay_room_nights night
      SET sellable_quantity = NEW.quantity,
          version = night.version + 1,
          updated_by = NEW.updated_by,
          updated_at = now()
      WHERE night.offering_id = NEW.id
        AND night.local_date >= v_today
        AND night.sellable_quantity > NEW.quantity;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4691_guard_stay_shape_change()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS stay_offering_shape_change_guard ON public.stay_offerings;
CREATE TRIGGER stay_offering_shape_change_guard
  BEFORE UPDATE OF inventory_basis, unit_naming_mode, quantity
  ON public.stay_offerings
  FOR EACH ROW
  EXECUTE FUNCTION public.issue_4691_guard_stay_shape_change();
