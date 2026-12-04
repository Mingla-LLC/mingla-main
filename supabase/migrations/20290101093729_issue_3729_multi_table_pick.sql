-- Issue #3729: a guest may pick several tables for one booking.
--
-- Seth's rulings (#3729, approval 2026-12-03):
--  * the chosen tables' seats must cover the party AND every table must be
--    needed (sum(seats) >= party AND sum(seats) - min(seats) < party);
--  * no table-count limit, no same-area or "combinable" rule: the party size
--    is the only bound (a party is at most 100, a table seats at least 1);
--  * money: minimum spends and flat / share holds add up across the tables;
--    a per-guest hold is the highest per-guest rate among them x the party;
--  * staff-choose tables are never guest-selectable; preset pairs stay;
--  * a party larger than any single table may book a group directly (D-8),
--    so the times list counts a group when no single table or pair is free,
--    and a booking that only fits as a group must name its tables.
--
-- Static SQL. Local stack only until Seth approves a production migration.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Storage bounds: a group may hold up to 100 tables (one seat each for a
--    party of 100). The old bounds (5 joined / 6 session ids) only fit pairs.
-- ---------------------------------------------------------------------------
DO $bounds$
DECLARE
  v_name text;
BEGIN
  FOR v_name IN
    SELECT c.conname FROM pg_constraint c
    WHERE c.conrelid = 'public.reservations'::regclass AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ~ 'cardinality\(joined_table_ids\) <= 5'
  LOOP
    EXECUTE format('ALTER TABLE public.reservations DROP CONSTRAINT %I', v_name);
  END LOOP;
  FOR v_name IN
    SELECT c.conname FROM pg_constraint c
    WHERE c.conrelid = 'public.reservation_checkout_sessions'::regclass AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ~ 'cardinality\(table_ids\) <= 6'
  LOOP
    EXECUTE format('ALTER TABLE public.reservation_checkout_sessions DROP CONSTRAINT %I', v_name);
  END LOOP;
END
$bounds$;

ALTER TABLE public.reservations
  ADD CONSTRAINT reservations_joined_table_ids_max CHECK (cardinality(joined_table_ids) <= 99);
ALTER TABLE public.reservation_checkout_sessions
  ADD CONSTRAINT reservation_checkout_sessions_table_ids_max CHECK (cardinality(table_ids) <= 100);

-- ---------------------------------------------------------------------------
-- 2. Every table's state at one moment (one pass), for groups. The overlap
--    rule mirrors issue_4490_table_slot_occupancy (same statuses, same turn
--    time + buffer window); the SQL test asserts the two agree.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.issue_3729_slot_seat_state(
  p_venue_id uuid,
  p_slot timestamptz,
  p_party integer,
  p_exclude_reservation uuid DEFAULT NULL
)
RETURNS TABLE (
  table_id uuid,
  table_name text,
  seats integer,
  space_id uuid,
  sort_order integer,
  guest_pickable boolean,
  reservable boolean,
  blocked boolean,
  taken boolean,
  deposit_mode text,
  deposit_minor_per_guest bigint,
  min_spend_minor bigint,
  n_unassigned integer,
  n_overlaps integer,
  n_all_free integer,
  max_per_slot integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_cfg public.venue_availability_config%ROWTYPE;
  v_tz text;
  v_date date;
  v_turn integer;
  v_buffer integer;
  v_end timestamptz;
BEGIN
  IF p_venue_id IS NULL OR p_slot IS NULL OR p_party IS NULL OR p_party < 1 THEN
    RETURN;
  END IF;
  SELECT * INTO v_cfg FROM public.venue_availability_config WHERE venue_id = p_venue_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_tz := COALESCE(NULLIF(btrim(COALESCE(v_cfg.iana_timezone, '')), ''), 'UTC');
  v_date := (p_slot AT TIME ZONE v_tz)::date;
  IF EXISTS (
    SELECT 1 FROM public.venue_blackouts b
    WHERE b.venue_id = p_venue_id AND b.applies_to = 'all'
      AND v_date BETWEEN b.date_start AND b.date_end
  ) THEN
    RETURN;
  END IF;
  v_buffer := COALESCE(v_cfg.buffer_minutes, 0);
  v_turn := public.pg_venue_turn_minutes_for_party(v_cfg.turn_times, p_party);
  v_end := p_slot + make_interval(mins => v_turn + v_buffer);

  RETURN QUERY
  WITH tbl AS (
    SELECT t.id, t.name, LEAST(COALESCE(t.max_party, t.capacity), t.capacity)::integer AS t_seats,
           t.space_id AS t_space, t.sort_order AS t_sort, t.guest_pickable AS t_pickable,
           (t.reservation_policy = 'reservable') AS t_reservable,
           EXISTS (
             SELECT 1 FROM public.venue_blackouts b
             WHERE b.venue_id = p_venue_id AND v_date BETWEEN b.date_start AND b.date_end
               AND ((b.applies_to = 'table' AND b.table_id = t.id)
                    OR (b.applies_to = 'zone' AND b.zone IS NOT DISTINCT FROM t.zone))
           ) AS t_blocked,
           t.deposit_mode AS t_mode,
           CASE WHEN t.deposit_mode = 'per_guest' THEN t.deposit_minor_per_guest END AS t_rate,
           t.min_spend_minor AS t_min_spend
    FROM public.venue_tables t
    WHERE t.venue_id = p_venue_id AND t.is_active AND t.deleted_at IS NULL
  ),
  res AS (
    SELECT r.id, r.table_id AS r_table,
           array_remove(ARRAY[r.table_id] || r.joined_table_ids, NULL) AS seats_on
    FROM public.reservations r
    WHERE r.venue_id = p_venue_id
      AND r.status IN ('requested', 'confirmed', 'seated')
      AND r.id IS DISTINCT FROM p_exclude_reservation
      AND r.reserved_for < v_end
      AND r.reserved_for + make_interval(mins =>
            public.pg_venue_turn_minutes_for_party(v_cfg.turn_times, r.party_size) + v_buffer) > p_slot
  ),
  taken_ids AS (
    SELECT DISTINCT x AS id FROM res, unnest(res.seats_on) AS x
  ),
  pool AS (
    SELECT
      (SELECT count(*) FROM res WHERE res.r_table IS NULL)::integer AS n_unassigned,
      (SELECT count(*) FROM res)::integer AS n_overlaps,
      (SELECT count(*) FROM tbl t WHERE t.t_reservable AND NOT t.t_blocked
         AND t.id NOT IN (SELECT ti.id FROM taken_ids ti))::integer AS n_all_free
  )
  SELECT t.id, t.name, t.t_seats, t.t_space, t.t_sort, t.t_pickable, t.t_reservable, t.t_blocked,
         (t.id IN (SELECT ti.id FROM taken_ids ti)), t.t_mode, t.t_rate, t.t_min_spend,
         p.n_unassigned, p.n_overlaps, p.n_all_free, v_cfg.max_reservations_per_slot
  FROM tbl t CROSS JOIN pool p;
END;
$function$;

COMMENT ON FUNCTION public.issue_3729_slot_seat_state(uuid, timestamptz, integer, uuid) IS
  '#3729: every active table''s state at a slot (taken, blocked, pickable, seats) plus the slot pool, for table groups.';

-- Whether some group of free, guest-pickable tables could seat the party at
-- this slot (fewest tables first), with room in the slot pool. Every table in
-- a group of two or more is smaller than the party (rule 1: sum - min < party
-- fails as soon as one table seats the party alone).
CREATE FUNCTION public.issue_3729_group_could_open(
  p_venue_id uuid,
  p_slot timestamptz,
  p_party integer,
  p_space_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_k integer;
  v_pool record;
BEGIN
  IF NOT public.issue_4490_venue_feature_on(p_venue_id, 'pick_a_table') THEN
    RETURN false;
  END IF;
  WITH st AS (
    SELECT * FROM public.issue_3729_slot_seat_state(p_venue_id, p_slot, p_party)
  ),
  free AS (
    SELECT s.seats,
           sum(s.seats) OVER (ORDER BY s.seats DESC, s.table_id ROWS UNBOUNDED PRECEDING) AS running,
           row_number() OVER (ORDER BY s.seats DESC, s.table_id) AS k
    FROM st s
    WHERE s.reservable AND NOT s.blocked AND NOT s.taken AND s.guest_pickable
      -- A table that seats the party alone can't be in a group (rule 1).
      AND s.seats < p_party
      AND (p_space_id IS NULL OR s.space_id = p_space_id)
  )
  SELECT min(f.k)::integer INTO v_k FROM free f WHERE f.running >= p_party;
  IF v_k IS NULL THEN
    RETURN false;
  END IF;
  SELECT s.n_all_free, s.n_unassigned, s.n_overlaps, s.max_per_slot INTO v_pool
  FROM public.issue_3729_slot_seat_state(p_venue_id, p_slot, p_party) s LIMIT 1;
  RETURN v_pool.n_all_free - v_pool.n_unassigned >= v_k
     AND COALESCE(v_pool.max_per_slot, 2147483647) - v_pool.n_overlaps >= 1;
END;
$function$;

-- Ignoring bookings: could a group of guest-pickable tables ever seat the party?
CREATE FUNCTION public.issue_3729_group_could_seat(
  p_venue_id uuid,
  p_party integer,
  p_space_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT public.issue_4490_venue_feature_on(p_venue_id, 'pick_a_table')
     AND COALESCE((
       SELECT sum(LEAST(COALESCE(t.max_party, t.capacity), t.capacity))
       FROM public.venue_tables t
       WHERE t.venue_id = p_venue_id AND t.is_active AND t.deleted_at IS NULL
         AND t.reservation_policy = 'reservable' AND t.guest_pickable
         AND LEAST(COALESCE(t.max_party, t.capacity), t.capacity) < p_party
         AND (p_space_id IS NULL OR t.space_id = p_space_id)
     ), 0) >= p_party;
$function$;

-- A booking without a table pick (Anywhere, or an area) needs a single table
-- or a preset pair free at the slot: the slot pool before groups.
CREATE FUNCTION public.issue_3729_seat_without_pick(
  p_venue_id uuid,
  p_slot timestamptz,
  p_party integer,
  p_space_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE((
    SELECT max(o.slot_remaining)
    FROM public.issue_4490_table_slot_occupancy(p_venue_id, p_slot, p_party, p_space_id) o
  ), 0) > 0;
$function$;

-- The biggest party a guest can book online by picking tables (null when
-- picking is off): every guest-pickable table's seats, at most 100.
CREATE FUNCTION public.issue_3729_group_party_max(p_venue_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE WHEN public.issue_4490_venue_feature_on(p_venue_id, 'pick_a_table') THEN
    LEAST(100, COALESCE((
      SELECT sum(LEAST(COALESCE(t.max_party, t.capacity), t.capacity))
      FROM public.venue_tables t
      WHERE t.venue_id = p_venue_id AND t.is_active AND t.deleted_at IS NULL
        AND t.reservation_policy = 'reservable' AND t.guest_pickable
    ), 0))::integer
  END;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Money (rule 4): holds add up, except per-guest holds, where the highest
--    rate x party counts once. Applies to preset pairs and groups alike.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4490_table_hold_minor_for(
  p_table_ids uuid[],
  p_party_size integer
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE WHEN count(h.hold) = 0 THEN NULL ELSE
    LEAST(
      COALESCE(max(h.hold) FILTER (WHERE h.mode = 'per_guest'), 0)::numeric
        + COALESCE(sum(h.hold) FILTER (WHERE h.mode <> 'per_guest'), 0)::numeric,
      9223372036854775807
    )::bigint END
  FROM (
    SELECT t.deposit_mode AS mode, public.issue_4490_table_hold_minor(t.id, p_party_size) AS hold
    FROM public.venue_tables t
    WHERE t.id IN (SELECT DISTINCT x FROM unnest(COALESCE(p_table_ids, '{}'::uuid[])) x)
  ) h
  WHERE h.hold IS NOT NULL;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_table_pick_terms(
  p_venue_id uuid,
  p_table_ids uuid[],
  p_party_size integer
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_hold bigint;
  v_hold_per_guest bigint;
  v_hold_basis text;
  v_min_spend bigint;
  v_names text;
  v_count integer;
  v_every_hold_per_guest boolean;
  v_modes integer;
BEGIN
  IF p_table_ids IS NULL OR cardinality(p_table_ids) = 0 THEN
    RETURN jsonb_build_object(
      'holdMinor', NULL, 'holdPerGuestMinor', NULL, 'holdBasis', NULL,
      'minSpendMinor', 0, 'tableNames', ''
    );
  END IF;
  SELECT count(*),
         public.issue_4490_table_hold_minor_for(p_table_ids, p_party_size),
         bool_and(t.deposit_mode = 'per_guest')
           FILTER (WHERE public.issue_4490_table_hold_minor(t.id, p_party_size) IS NOT NULL),
         count(DISTINCT t.deposit_mode)
           FILTER (WHERE public.issue_4490_table_hold_minor(t.id, p_party_size) IS NOT NULL),
         max(CASE WHEN t.deposit_mode = 'per_guest' THEN t.deposit_minor_per_guest END),
         LEAST(sum(t.min_spend_minor), 9223372036854775807)::bigint,
         string_agg(t.name, ' + ' ORDER BY t.sort_order, t.name)
  INTO v_count, v_hold, v_every_hold_per_guest, v_modes, v_hold_per_guest, v_min_spend, v_names
  FROM public.venue_tables t
  WHERE t.id = ANY(p_table_ids) AND t.venue_id = p_venue_id AND t.deleted_at IS NULL;
  IF v_count <> cardinality(p_table_ids) THEN
    RAISE EXCEPTION 'table_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_hold IS NOT NULL THEN
    IF COALESCE(v_every_hold_per_guest, false) THEN
      v_hold_basis := 'per_guest';
    ELSIF v_modes = 1 THEN
      SELECT t.deposit_mode INTO v_hold_basis
      FROM public.venue_tables t
      WHERE t.id = ANY(p_table_ids)
        AND public.issue_4490_table_hold_minor(t.id, p_party_size) IS NOT NULL
      LIMIT 1;
    ELSE
      v_hold_basis := 'mixed';
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'holdMinor', v_hold,
    'holdPerGuestMinor', CASE WHEN COALESCE(v_every_hold_per_guest, false) THEN v_hold_per_guest END,
    'holdBasis', v_hold_basis,
    'minSpendMinor', CASE WHEN public.issue_4490_venue_feature_on(p_venue_id, 'min_spend_tables')
                          THEN COALESCE(v_min_spend, 0) ELSE 0 END,
    'tableNames', v_names
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Occupancy (from 20281203304490): a preset pair's minimum spend is the
--    sum of both tables (rule 4). Otherwise unchanged.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4490_table_slot_occupancy(
  p_venue_id uuid,
  p_slot timestamptz,
  p_party integer,
  p_space_id uuid DEFAULT NULL,
  p_exclude_reservation uuid DEFAULT NULL
)
RETURNS TABLE (
  option_kind text,
  table_ids uuid[],
  table_names text[],
  capacity integer,
  space_id uuid,
  taken boolean,
  pickable boolean,
  min_spend_minor bigint,
  deposit_minor_per_guest bigint,
  hold_minor bigint,
  slot_remaining integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_cfg public.venue_availability_config%ROWTYPE;
  v_tz text;
  v_date date;
  v_turn integer;
  v_buffer integer;
  v_end timestamptz;
BEGIN
  IF p_venue_id IS NULL OR p_slot IS NULL OR p_party IS NULL OR p_party < 1 THEN
    RETURN;
  END IF;
  SELECT * INTO v_cfg FROM public.venue_availability_config WHERE venue_id = p_venue_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_tz := COALESCE(NULLIF(btrim(COALESCE(v_cfg.iana_timezone, '')), ''), 'UTC');
  v_date := (p_slot AT TIME ZONE v_tz)::date;
  IF EXISTS (
    SELECT 1 FROM public.venue_blackouts b
    WHERE b.venue_id = p_venue_id AND b.applies_to = 'all'
      AND v_date BETWEEN b.date_start AND b.date_end
  ) THEN
    RETURN;
  END IF;
  v_buffer := COALESCE(v_cfg.buffer_minutes, 0);
  v_turn := public.pg_venue_turn_minutes_for_party(v_cfg.turn_times, p_party);
  v_end := p_slot + make_interval(mins => v_turn + v_buffer);

  RETURN QUERY
  WITH tbl AS (
    SELECT t.id, t.name, t.capacity, t.min_party, t.max_party, t.space_id AS t_space, t.combinable,
           t.guest_pickable, t.min_spend_minor AS t_min_spend,
           CASE WHEN t.deposit_mode = 'per_guest' THEN t.deposit_minor_per_guest END AS t_hold_per_guest,
           t.deposit_mode, t.sort_order,
           (NOT t.is_active OR t.deleted_at IS NOT NULL OR t.reservation_policy <> 'reservable'
            OR EXISTS (
              SELECT 1 FROM public.venue_blackouts b
              WHERE b.venue_id = p_venue_id AND v_date BETWEEN b.date_start AND b.date_end
                AND ((b.applies_to = 'table' AND b.table_id = t.id)
                     OR (b.applies_to = 'zone' AND b.zone IS NOT DISTINCT FROM t.zone)))) AS unusable
    FROM public.venue_tables t
    WHERE t.venue_id = p_venue_id
  ),
  res AS (
    SELECT r.id, r.table_id, r.joined_table_ids,
           array_remove(ARRAY[r.table_id] || r.joined_table_ids, NULL) AS seats_on
    FROM public.reservations r
    WHERE r.venue_id = p_venue_id
      AND r.status IN ('requested', 'confirmed', 'seated')
      AND r.id IS DISTINCT FROM p_exclude_reservation
      AND r.reserved_for < v_end
      AND r.reserved_for + make_interval(mins =>
            public.pg_venue_turn_minutes_for_party(v_cfg.turn_times, r.party_size) + v_buffer) > p_slot
  ),
  taken_ids AS (
    SELECT DISTINCT x AS id FROM res, unnest(res.seats_on) AS x
  ),
  elig AS (
    SELECT t.* FROM tbl t
    WHERE NOT t.unusable
      AND p_party BETWEEN COALESCE(t.min_party, 1) AND LEAST(COALESCE(t.max_party, t.capacity), t.capacity)
      AND (p_space_id IS NULL OR t.t_space = p_space_id)
  ),
  counts AS (
    SELECT
      (SELECT count(*) FROM elig)::integer AS n_elig,
      (SELECT count(*) FROM res WHERE res.table_id IS NULL)::integer AS n_unassigned,
      (SELECT count(*) FROM res)::integer AS n_overlaps,
      (SELECT COALESCE(sum((SELECT count(*) FROM unnest(res.seats_on) x WHERE x IN (SELECT e.id FROM elig e))), 0)
       FROM res WHERE res.table_id IS NOT NULL)::integer AS n_assigned_weight,
      (SELECT count(*) FROM elig e WHERE e.id NOT IN (SELECT ti.id FROM taken_ids ti))::integer AS n_elig_free,
      (SELECT count(*) FROM tbl t WHERE NOT t.unusable AND (p_space_id IS NULL OR t.t_space = p_space_id)
         AND t.id NOT IN (SELECT ti.id FROM taken_ids ti))::integer AS n_all_free
  ),
  single_rem AS (
    SELECT CASE WHEN c.n_elig = 0 THEN 0 ELSE LEAST(
             LEAST(COALESCE(v_cfg.max_reservations_per_slot, c.n_elig), c.n_elig) - (c.n_unassigned + c.n_assigned_weight),
             c.n_elig_free - c.n_unassigned) END AS rem,
           c.*
    FROM counts c
  ),
  pairs AS (
    SELECT a.id AS a_id, b.id AS b_id, a.name AS a_name, b.name AS b_name,
           (a.capacity + b.capacity)::integer AS cap, a.t_space,
           (a.guest_pickable AND b.guest_pickable) AS both_pickable,
           -- #3729 rule 4: minimum spends add up.
           (COALESCE(a.t_min_spend, 0) + COALESCE(b.t_min_spend, 0))::bigint AS ms,
           CASE
             WHEN a.deposit_mode IN ('venue_rule', 'per_guest')
              AND b.deposit_mode IN ('venue_rule', 'per_guest')
              AND (a.deposit_mode = 'per_guest' OR b.deposit_mode = 'per_guest')
             THEN GREATEST(COALESCE(a.t_hold_per_guest, 0), COALESCE(b.t_hold_per_guest, 0))
             ELSE NULL
           END AS hold_per_guest,
           LEAST(a.sort_order, b.sort_order) AS so
    FROM public.venue_table_joins j
    JOIN tbl a ON a.id = j.table_a
    JOIN tbl b ON b.id = j.table_b
    WHERE NOT a.unusable AND NOT b.unusable AND a.combinable AND b.combinable
      AND (p_space_id IS NULL OR a.t_space = p_space_id)
      AND a.capacity + b.capacity >= p_party
      AND p_party > LEAST(COALESCE(a.max_party, a.capacity), a.capacity)
      AND p_party > LEAST(COALESCE(b.max_party, b.capacity), b.capacity)
  ),
  pair_rows AS (
    SELECT p.*,
      (p.a_id IN (SELECT ti.id FROM taken_ids ti) OR p.b_id IN (SELECT ti.id FROM taken_ids ti)
       OR s.n_all_free - s.n_unassigned < 2
       OR COALESCE(v_cfg.max_reservations_per_slot, 2147483647) - s.n_overlaps < 1) AS is_taken
    FROM pairs p CROSS JOIN single_rem s
  ),
  total AS (
    SELECT GREATEST(s.rem, 0) + (SELECT count(*) FROM pair_rows pr WHERE NOT pr.is_taken)::integer AS remaining,
           s.rem
    FROM single_rem s
  )
  SELECT 'table'::text, ARRAY[e.id], ARRAY[e.name], e.capacity, e.t_space,
         (e.id IN (SELECT ti.id FROM taken_ids ti) OR tt.rem <= 0),
         (e.id NOT IN (SELECT ti.id FROM taken_ids ti) AND tt.rem > 0 AND e.guest_pickable),
         e.t_min_spend, e.t_hold_per_guest,
         public.issue_4490_table_hold_minor(e.id, p_party), tt.remaining
  FROM elig e CROSS JOIN total tt
  UNION ALL
  SELECT 'join'::text, ARRAY[pr.a_id, pr.b_id], ARRAY[pr.a_name, pr.b_name], pr.cap, pr.t_space,
         pr.is_taken, (NOT pr.is_taken AND pr.both_pickable), pr.ms, pr.hold_per_guest,
         public.issue_4490_table_hold_minor_for(ARRAY[pr.a_id, pr.b_id], p_party), tt.remaining
  FROM pair_rows pr CROSS JOIN total tt;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 5. The guest map: a free, guest-pickable table too small for the party on
--    its own is 'combine' ("Add to group"). Old clients map an unknown status
--    to taken, so they degrade safely. Column list unchanged.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pg_venue_available_tables(
  p_venue_id uuid,
  p_date date,
  p_party_size integer,
  p_slot_start timestamptz,
  p_space_id uuid DEFAULT NULL
)
RETURNS TABLE (
  option_kind text,
  table_ids uuid[],
  names text[],
  space_id uuid,
  space_name text,
  capacity integer,
  shape text,
  plan_x numeric,
  plan_y numeric,
  plan_w numeric,
  plan_h numeric,
  plan_rotation integer,
  status text,
  min_spend_minor bigint,
  hold_minor_per_guest bigint,
  hold_minor bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_venue public.venue_listings%ROWTYPE;
  v_min_spend_on boolean;
  v_slot_ok boolean;
BEGIN
  IF p_venue_id IS NULL OR p_date IS NULL OR p_slot_start IS NULL
     OR p_party_size IS NULL OR p_party_size NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'tables_request_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_venue FROM public.venue_listings WHERE id = p_venue_id AND claim_status = 'verified';
  IF NOT FOUND OR NOT public.issue_4490_venue_feature_on(p_venue_id, 'pick_a_table') THEN
    RETURN;
  END IF;
  v_min_spend_on := public.issue_4490_venue_feature_on(p_venue_id, 'min_spend_tables');
  SELECT EXISTS (
    SELECT 1 FROM public.pg_venue_available_slots(p_date, p_party_size, p_venue_id, NULL, p_space_id) s
    WHERE s.slot_start_utc = p_slot_start AND NOT s.is_full
  ) INTO v_slot_ok;
  RETURN QUERY
  WITH occ AS (
    SELECT o.* FROM public.issue_4490_table_slot_occupancy(
      p_venue_id, p_slot_start, p_party_size, p_space_id
    ) o
  ),
  st AS (
    SELECT s.* FROM public.issue_3729_slot_seat_state(p_venue_id, p_slot_start, p_party_size) s
  )
  SELECT 'table'::text, ARRAY[t.id], ARRAY[t.name], t.space_id, sp.name, t.capacity, t.shape,
         t.plan_x, t.plan_y, t.plan_w, t.plan_h, t.plan_rotation::integer,
         CASE WHEN o.table_ids IS NOT NULL THEN
                CASE WHEN NOT v_slot_ok OR o.taken THEN 'taken'
                     WHEN NOT o.pickable THEN 'not_pickable'
                     ELSE 'free' END
              -- #3729: too small alone, so it can join a group.
              WHEN LEAST(COALESCE(t.max_party, t.capacity), t.capacity) < p_party_size THEN
                CASE WHEN NOT v_slot_ok OR s.table_id IS NULL OR s.taken OR s.blocked THEN 'taken'
                     WHEN NOT t.guest_pickable THEN 'not_pickable'
                     ELSE 'combine' END
              ELSE 'not_fit' END,
         CASE WHEN v_min_spend_on THEN t.min_spend_minor ELSE 0 END,
         CASE WHEN t.deposit_mode = 'per_guest' THEN t.deposit_minor_per_guest END,
         public.issue_4490_table_hold_minor(t.id, p_party_size)
  FROM public.venue_tables t
  LEFT JOIN public.venue_spaces sp ON sp.id = t.space_id
  LEFT JOIN occ o ON o.option_kind = 'table' AND o.table_ids = ARRAY[t.id]
  LEFT JOIN st s ON s.table_id = t.id
  WHERE t.venue_id = p_venue_id AND t.is_active AND t.deleted_at IS NULL
    AND t.reservation_policy = 'reservable'
    AND (p_space_id IS NULL OR t.space_id = p_space_id)
  UNION ALL
  SELECT 'join'::text, o.table_ids, o.table_names, o.space_id, sp.name, o.capacity, NULL::text,
         NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::integer,
         CASE WHEN NOT v_slot_ok OR o.taken THEN 'taken'
              WHEN NOT o.pickable THEN 'not_pickable' ELSE 'free' END,
         CASE WHEN v_min_spend_on THEN o.min_spend_minor ELSE 0 END,
         o.deposit_minor_per_guest,
         o.hold_minor
  FROM occ o
  LEFT JOIN public.venue_spaces sp ON sp.id = o.space_id
  WHERE o.option_kind = 'join';
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. The resolver: a set that is not a single table or a preset pair is a
--    group, checked under the caller's table lock (same error codes).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4490_resolve_table_pick(
  p_venue_id uuid,
  p_reserved_for timestamptz,
  p_party_size integer,
  p_table_ids uuid[],
  p_space_id uuid DEFAULT NULL,
  p_exclude_reservation uuid DEFAULT NULL,
  p_staff boolean DEFAULT false
)
RETURNS TABLE (
  table_id uuid,
  joined_table_ids uuid[],
  min_spend_minor bigint,
  hold_minor_per_guest bigint,
  hold_minor bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ids uuid[];
  v_sorted uuid[];
  v_row record;
  v_g record;
  v_pool record;
BEGIN
  IF p_table_ids IS NULL OR cardinality(p_table_ids) = 0 THEN
    IF p_space_id IS NULL THEN
      RETURN;
    END IF;
    SELECT o.* INTO v_row
    FROM public.issue_4490_table_slot_occupancy(
      p_venue_id, p_reserved_for, p_party_size, p_space_id, p_exclude_reservation
    ) o
    WHERE NOT o.taken
    ORDER BY (o.option_kind = 'join'), o.capacity, o.table_names[1]
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'table_taken' USING ERRCODE = 'PT409';
    END IF;
    table_id := v_row.table_ids[1];
    joined_table_ids := v_row.table_ids[2:];
    min_spend_minor := CASE WHEN public.issue_4490_venue_feature_on(p_venue_id, 'min_spend_tables')
                            THEN v_row.min_spend_minor ELSE 0 END;
    hold_minor_per_guest := v_row.deposit_minor_per_guest;
    hold_minor := v_row.hold_minor;
    RETURN NEXT;
    RETURN;
  END IF;
  IF NOT p_staff AND NOT public.issue_4490_venue_feature_on(p_venue_id, 'pick_a_table') THEN
    RAISE EXCEPTION 'table_pick_unavailable' USING ERRCODE = 'P0001';
  END IF;
  -- Distinct, in the order given: the first table is the booking's table.
  SELECT array_agg(d.x ORDER BY d.ord) INTO v_ids
  FROM (
    SELECT DISTINCT ON (u.x) u.x, u.ord
    FROM unnest(p_table_ids) WITH ORDINALITY AS u(x, ord)
    ORDER BY u.x, u.ord
  ) d;
  IF cardinality(v_ids) > 100 THEN
    RAISE EXCEPTION 'table_not_fit' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(v_ids) x WHERE NOT EXISTS (
      SELECT 1 FROM public.venue_tables t WHERE t.id = x AND t.venue_id = p_venue_id
        AND t.is_active AND t.deleted_at IS NULL
    )
  ) THEN
    RAISE EXCEPTION 'table_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT array_agg(x ORDER BY x) INTO v_sorted FROM unnest(v_ids) x;
  SELECT o.* INTO v_row
  FROM public.issue_4490_table_slot_occupancy(
    p_venue_id, p_reserved_for, p_party_size, NULL, p_exclude_reservation
  ) o
  WHERE (SELECT array_agg(x ORDER BY x) FROM unnest(o.table_ids) x) = v_sorted;
  IF FOUND THEN
    IF v_row.taken OR (NOT p_staff AND NOT v_row.pickable) THEN
      RAISE EXCEPTION '%', CASE WHEN v_row.taken THEN 'table_taken' ELSE 'table_not_pickable' END
        USING ERRCODE = 'PT409';
    END IF;
    table_id := v_row.table_ids[1];
    joined_table_ids := v_row.table_ids[2:];
    min_spend_minor := CASE WHEN public.issue_4490_venue_feature_on(p_venue_id, 'min_spend_tables')
                            THEN v_row.min_spend_minor ELSE 0 END;
    hold_minor_per_guest := v_row.deposit_minor_per_guest;
    hold_minor := v_row.hold_minor;
    RETURN NEXT;
    RETURN;
  END IF;
  -- One table that is not a fitting single: it doesn't seat the party alone.
  IF cardinality(v_ids) = 1 THEN
    RAISE EXCEPTION 'table_not_fit' USING ERRCODE = '22023';
  END IF;

  -- #3729 group: every table needed, seats cover the party, all free.
  SELECT count(*)::integer AS n,
         bool_and(s.reservable) AS all_reservable,
         bool_and(s.guest_pickable) AS all_pickable,
         bool_or(s.taken OR s.blocked) AS any_taken,
         COALESCE(sum(s.seats), 0)::integer AS seat_sum,
         COALESCE(min(s.seats), 0)::integer AS seat_min,
         LEAST(COALESCE(sum(s.min_spend_minor), 0), 9223372036854775807)::bigint AS ms,
         bool_and(s.deposit_mode = 'per_guest')
           FILTER (WHERE public.issue_4490_table_hold_minor(s.table_id, p_party_size) IS NOT NULL) AS all_per_guest,
         max(s.deposit_minor_per_guest) AS rate
  INTO v_g
  FROM public.issue_3729_slot_seat_state(p_venue_id, p_reserved_for, p_party_size, p_exclude_reservation) s
  WHERE s.table_id = ANY(v_ids);
  IF v_g.n IS NULL OR v_g.n <> cardinality(v_ids) OR NOT v_g.all_reservable THEN
    RAISE EXCEPTION 'table_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT p_staff AND NOT v_g.all_pickable THEN
    RAISE EXCEPTION 'table_not_pickable' USING ERRCODE = 'PT409';
  END IF;
  IF v_g.any_taken THEN
    RAISE EXCEPTION 'table_taken' USING ERRCODE = 'PT409';
  END IF;
  IF v_g.seat_sum < p_party_size OR v_g.seat_sum - v_g.seat_min >= p_party_size THEN
    RAISE EXCEPTION 'table_not_fit' USING ERRCODE = '22023';
  END IF;
  SELECT s.n_all_free, s.n_unassigned, s.n_overlaps, s.max_per_slot INTO v_pool
  FROM public.issue_3729_slot_seat_state(p_venue_id, p_reserved_for, p_party_size, p_exclude_reservation) s
  LIMIT 1;
  IF v_pool.n_all_free - v_pool.n_unassigned < cardinality(v_ids)
     OR COALESCE(v_pool.max_per_slot, 2147483647) - v_pool.n_overlaps < 1 THEN
    RAISE EXCEPTION 'table_taken' USING ERRCODE = 'PT409';
  END IF;
  table_id := v_ids[1];
  joined_table_ids := v_ids[2:];
  min_spend_minor := CASE WHEN public.issue_4490_venue_feature_on(p_venue_id, 'min_spend_tables')
                          THEN v_g.ms ELSE 0 END;
  hold_minor_per_guest := CASE WHEN COALESCE(v_g.all_per_guest, false) THEN v_g.rate END;
  hold_minor := public.issue_4490_table_hold_minor_for(v_ids, p_party_size);
  RETURN NEXT;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 7. Times (from 20281203214490): when no single table or preset pair is
--    free, a slot still opens if a group of guest-pickable tables could seat
--    the party (pick-a-table venues only). Otherwise unchanged.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pg_venue_available_slots(
  p_date       date,
  p_party_size int,
  p_venue_id   uuid DEFAULT NULL,
  p_brand_id   uuid DEFAULT NULL,
  p_space_id   uuid DEFAULT NULL
)
RETURNS TABLE (
  slot_start_utc   timestamptz,
  slot_local_label text,
  remaining        int,
  is_full          boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_venue_id      uuid := p_venue_id;
  v_legacy_ids    uuid[];
  v_enabled       boolean;
  v_cfg           public.venue_availability_config%ROWTYPE;
  v_tz            text;
  v_dow           int;
  v_turn_min      int;
  v_buffer_min    int;
  v_gran_min      int;
  v_now           timestamptz := now();
  v_special       public.venue_special_hours%ROWTYPE;
  v_periods       jsonb;
  v_group_ok      boolean;
BEGIN
  IF p_date IS NULL OR p_party_size IS NULL OR p_party_size < 1 THEN
    RETURN;
  END IF;

  -- [TRANSITIONAL-1] legacy consumer-binary shim (brand with exactly one venue).
  IF v_venue_id IS NULL THEN
    IF p_brand_id IS NULL THEN
      RETURN;
    END IF;
    SELECT array_agg(v.id) INTO v_legacy_ids
    FROM public.venue_listings v
    WHERE v.brand_id = p_brand_id;
    IF v_legacy_ids IS NULL OR array_length(v_legacy_ids, 1) <> 1 THEN
      RETURN;
    END IF;
    v_venue_id := v_legacy_ids[1];
  END IF;

  SELECT reservations_enabled INTO v_enabled
  FROM public.venue_reservation_settings
  WHERE venue_id = v_venue_id;
  IF v_enabled IS NOT TRUE THEN
    RETURN;
  END IF;

  SELECT * INTO v_cfg
  FROM public.venue_availability_config
  WHERE venue_id = v_venue_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT * INTO v_special
  FROM public.venue_special_hours
  WHERE venue_id = v_venue_id AND local_date = p_date;
  IF FOUND AND v_special.is_closed THEN
    RETURN;
  END IF;

  v_buffer_min := COALESCE(v_cfg.buffer_minutes, 0);
  v_gran_min   := COALESCE(v_cfg.slot_granularity_minutes, 15);
  IF v_gran_min < 1 THEN
    v_gran_min := 15;
  END IF;

  v_tz := NULLIF(btrim(COALESCE(v_cfg.iana_timezone, '')), '');
  IF v_tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
    v_tz := 'UTC';
  END IF;

  v_turn_min := public.pg_venue_turn_minutes_for_party(v_cfg.turn_times, p_party_size);

  IF EXISTS (
    SELECT 1 FROM public.venue_blackouts b
    WHERE b.venue_id = v_venue_id
      AND b.applies_to = 'all'
      AND p_date BETWEEN b.date_start AND b.date_end
  ) THEN
    RETURN;
  END IF;

  -- #3729: a group of guest-pickable tables may seat the party (D-8).
  v_group_ok := public.issue_3729_group_could_seat(v_venue_id, p_party_size, p_space_id);

  -- No table, joined pair or table group can ever seat this party here: no slots.
  IF NOT public.issue_4490_tables_could_seat(v_venue_id, p_party_size, p_space_id) AND NOT v_group_ok THEN
    RETURN;
  END IF;

  v_dow := EXTRACT(dow FROM p_date)::int;

  IF v_special.id IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'start', w->>'open', 'end', w->>'close', 'days', jsonb_build_array(v_dow))), '[]'::jsonb)
    INTO v_periods
    FROM jsonb_array_elements(v_special.windows) AS w;
  ELSE
    v_periods := COALESCE(v_cfg.service_periods, '[]'::jsonb);
  END IF;

  RETURN QUERY
  WITH periods AS (
    SELECT
      pr.value->>'start' AS p_start,
      pr.value->>'end'   AS p_end
    FROM jsonb_array_elements(v_periods) AS pr(value)
    WHERE EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(COALESCE(pr.value->'days', '[]'::jsonb)) AS d(dow)
      WHERE d.dow::int = v_dow
    )
      AND (pr.value->>'start') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      AND (pr.value->>'end')   ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'
  ),
  bounds AS (
    SELECT
      ((p_date::timestamp) AT TIME ZONE v_tz) AS local_midnight_utc,
      -- #4490 fix round 1 (N52): a period that closes at or before it opens
      -- (17:00-00:00, 22:00-05:00) runs past midnight; its slots belong to
      -- the day it starts (last seating = close - turn - buffer).
      (public.issue_4490_window_bounds(p.p_start::time, p.p_end::time))[1] AS start_min,
      (public.issue_4490_window_bounds(p.p_start::time, p.p_end::time))[2] AS end_min
    FROM periods p
  ),
  candidates AS (
    SELECT
      (b.local_midnight_utc + make_interval(mins => g.minute_of_day)) AS slot_utc,
      g.minute_of_day
    FROM bounds b
    CROSS JOIN LATERAL generate_series(
      b.start_min,
      b.end_min - (v_turn_min + v_buffer_min),
      v_gran_min
    ) AS g(minute_of_day)
    WHERE b.end_min - (v_turn_min + v_buffer_min) >= b.start_min
  ),
  windowed AS (
    SELECT DISTINCT c.slot_utc, c.minute_of_day
    FROM candidates c
    WHERE c.slot_utc >= v_now + make_interval(mins => COALESCE(v_cfg.min_notice_minutes, 0))
      AND p_date <= ((v_now AT TIME ZONE v_tz)::date + COALESCE(v_cfg.advance_window_days, 30))
  ),
  scored AS (
    SELECT
      w.slot_utc,
      w.minute_of_day,
      COALESCE((SELECT max(o.slot_remaining)
                FROM public.issue_4490_table_slot_occupancy(v_venue_id, w.slot_utc, p_party_size, p_space_id) o), 0)
        AS remaining_seat
    FROM windowed w
  ),
  grouped AS (
    SELECT s.slot_utc, s.minute_of_day,
           CASE WHEN s.remaining_seat > 0 THEN s.remaining_seat
                WHEN v_group_ok AND public.issue_3729_group_could_open(v_venue_id, s.slot_utc, p_party_size, p_space_id)
                THEN 1 ELSE s.remaining_seat END AS remaining_calc
    FROM scored s
  )
  SELECT
    s.slot_utc AS slot_start_utc,
    to_char(s.slot_utc AT TIME ZONE v_tz, 'HH24:MI') AS slot_local_label,
    GREATEST(s.remaining_calc, 0) AS remaining,
    (s.remaining_calc <= 0) AS is_full
  FROM grouped s
  ORDER BY s.slot_utc;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 8. The public tables block gains groupPartyMax (partyMax keeps its meaning:
--    the biggest party a single table or preset pair seats).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4490_public_tables(p_venue_id uuid, p_features text[])
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE WHEN NOT ('table_reservations' = ANY(p_features)) THEN NULL ELSE jsonb_build_object(
    'partyMax', public.issue_4490_table_party_max(p_venue_id),
    'groupPartyMax', CASE WHEN 'pick_a_table' = ANY(p_features)
                          THEN public.issue_3729_group_party_max(p_venue_id) END,
    'pickATable', 'pick_a_table' = ANY(p_features),
    'holdFromMinor', (
      SELECT min(public.issue_4490_table_hold_minor(t.id, 1))
      FROM public.venue_tables t
      WHERE t.venue_id = p_venue_id AND t.is_active AND t.deleted_at IS NULL
        AND t.reservation_policy = 'reservable'
    ),
    'minSpendFromMinor', CASE WHEN 'min_spend_tables' = ANY(p_features) THEN
      (SELECT min(t.min_spend_minor) FROM public.venue_tables t
       WHERE t.venue_id = p_venue_id AND t.is_active AND t.deleted_at IS NULL
         AND t.reservation_policy = 'reservable' AND t.min_spend_minor > 0) END,
    'largePartyRequest', public.issue_4490_feature_setting_on(
      p_venue_id, 'table_reservations', 'largePartyRequest'
    ),
    'guestWaitlist', 'waitlist' = ANY(p_features)
      AND public.issue_4490_feature_setting_on(p_venue_id, 'waitlist', 'guestJoin'),
    'notifyMe', 'waitlist' = ANY(p_features)
      AND public.issue_4490_feature_setting_on(p_venue_id, 'waitlist', 'guestJoin'),
    'seatingAreas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('spaceId', s.id, 'name', s.name) ORDER BY s.sort_order, s.name)
      FROM public.venue_spaces s
      WHERE s.venue_id = p_venue_id AND s.is_active AND s.archived_at IS NULL
        AND EXISTS (
          SELECT 1 FROM public.venue_tables t
          WHERE t.space_id = s.id AND t.is_active AND t.deleted_at IS NULL
            AND t.reservation_policy = 'reservable'
        )
    ), '[]'::jsonb)
  ) END;
$function$;

-- ---------------------------------------------------------------------------
-- 9. The guest writer (checked patch, as 20281203304490 did): a booking that
--    only fits as a table group must name its tables.
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.issue_3729_patch(
  p_sig regprocedure,
  p_old text,
  p_new text
)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_old_count integer;
  v_new_count integer;
BEGIN
  v_old_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  v_new_count := (length(v_def) - length(replace(v_def, p_new, ''))) / length(p_new);
  IF v_new_count = 1 AND v_old_count = 1 AND position(p_old IN p_new) > 0 THEN
    -- Already applied (the new text contains the old one).
    RETURN;
  END IF;
  IF v_old_count <> 1 OR v_new_count <> 0 THEN
    RAISE EXCEPTION 'issue_3729 writer patch precondition failed for %: old %, new %',
      p_sig, v_old_count, v_new_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

SELECT pg_temp.issue_3729_patch(
  'public.pg_create_guest_reservation(uuid,timestamptz,integer,text,text,uuid,text,text,text,integer,character,text,text,text,text,text,text,text,uuid[],uuid)'::regprocedure,
  $old$    IF NOT v_slot_ok THEN
      RAISE EXCEPTION 'slot_unavailable' USING ERRCODE = 'P0001';
    END IF;$old$,
  $new$    IF NOT v_slot_ok THEN
      RAISE EXCEPTION 'slot_unavailable' USING ERRCODE = 'P0001';
    END IF;
    -- #3729: the time is open only for a table group, so the guest picks it.
    IF COALESCE(cardinality(p_table_ids), 0) = 0
       AND NOT public.issue_3729_seat_without_pick(p_venue_id, p_reserved_for, p_party_size, p_space_id) THEN
      RAISE EXCEPTION 'table_pick_required' USING ERRCODE = 'P0001';
    END IF;$new$
);

DROP FUNCTION pg_temp.issue_3729_patch(regprocedure, text, text);

-- ---------------------------------------------------------------------------
-- 10. Grants: the new helpers are internal (service role and the SECURITY
--     DEFINER readers that call them). Existing grants are unchanged by
--     CREATE OR REPLACE.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION
  public.issue_3729_slot_seat_state(uuid, timestamptz, integer, uuid),
  public.issue_3729_group_could_open(uuid, timestamptz, integer, uuid),
  public.issue_3729_group_could_seat(uuid, integer, uuid),
  public.issue_3729_seat_without_pick(uuid, timestamptz, integer, uuid),
  public.issue_3729_group_party_max(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.issue_3729_slot_seat_state(uuid, timestamptz, integer, uuid),
  public.issue_3729_group_could_open(uuid, timestamptz, integer, uuid),
  public.issue_3729_group_could_seat(uuid, integer, uuid),
  public.issue_3729_seat_without_pick(uuid, timestamptz, integer, uuid),
  public.issue_3729_group_party_max(uuid)
TO service_role;

COMMIT;
