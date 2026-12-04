-- #3729 (several tables in one booking; 20290101093729): PostgreSQL 17 proof.
-- BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-3729-GROUP-EVERY-TABLE-NEEDED | issue #3729 | a guest table group is accepted only when its seats cover the party and every table is needed (sum - min < party), every table is free, guest-pickable and reservable; area, "combinable" and table count never limit it (the party size does).
-- MINGLA-INVARIANT: I-3729-GROUP-MONEY | issue #3729 | across a table group, minimum spends and flat / share holds add up, and a per-guest hold is the highest per-guest rate x party, counted once.
-- MINGLA-INVARIANT: I-3729-PARTLY-TAKEN-WRITES-NOTHING | issue #3729 | a group with any table taken at the slot is refused (table_taken) under the venue table lock and writes no reservation.
--
-- T-1 storage bounds. T-2 the guest map (combine / not_pickable / free).
-- T-3 the resolver's group rule (R1, any area, no count limit, staff-choose).
-- T-4 money (rule 4). T-5 writer: one reservation, first table + joined.
-- T-6 race: a partly taken group writes nothing; the guest's swap books.
-- T-7 D-8: a party above every single table; Anywhere needs a pick.
-- T-8 seat state agrees with the occupancy helper. T-9 60 tables, a 10-table
-- group under 2 s. T-10 grants.
--
-- FAILS-ON-REVERT (seen): restoring the resolver's "more than 2 ids ->
-- table_not_found" makes T-3c / T-5a fail; dropping the any_taken check makes
-- T-6a book a partly taken group ("no error").
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t3729_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T3729 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

CREATE FUNCTION public.t3729_expect(p_sql text, p_state text, p_message text, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> p_state OR (p_message IS NOT NULL AND SQLERRM <> p_message) THEN
      RAISE EXCEPTION 'T3729 FAIL: % (expected % %, got % %)', p_label, p_state, p_message, SQLSTATE, SQLERRM;
    END IF;
    RAISE NOTICE 'PASS  %', p_label;
    RETURN;
  END;
  RAISE EXCEPTION 'T3729 FAIL: % (expected % %, no error)', p_label, p_state, p_message;
END
$f$;

CREATE FUNCTION public.t3729_as(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN '{"role":"anon"}'
         ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
  PERFORM set_config('role', CASE WHEN p_user IS NULL THEN 'anon' ELSE 'authenticated' END, true);
END
$f$;

CREATE FUNCTION public.t3729_reset()
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$f$;

GRANT EXECUTE ON FUNCTION public.t3729_ok(boolean, text), public.t3729_expect(text, text, text, text),
  public.t3729_as(uuid), public.t3729_reset() TO PUBLIC;

INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
VALUES ('37290000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'multi-table-3729@example.test', now(), now());
INSERT INTO public.creator_accounts (id, created_at) VALUES ('37290000-0000-4000-8000-000000000001', now());
INSERT INTO public.brands (id, account_id, name, slug, default_currency, payment_provider,
  payout_hold_cutover_at, created_at, updated_at)
VALUES ('37290000-0000-4000-9000-000000000010', '37290000-0000-4000-8000-000000000001',
        'Lantern Room 3729', 'lantern-room-3729', 'NGN', 'paystack', now() - interval '1 day', now(), now());
INSERT INTO public.venue_listings (id, brand_id, slug, name, lat, lng, venue_category, claim_status, country_code)
VALUES
  ('37290000-0000-4000-9000-0000000000a1', '37290000-0000-4000-9000-000000000010', 'lanternroom3729', 'Lantern Room',
   6.45, 3.40, 'restaurant', 'verified', 'NG'),
  ('37290000-0000-4000-9000-0000000000a2', '37290000-0000-4000-9000-000000000010', 'lanternbig3729', 'Lantern Big',
   6.45, 3.41, 'restaurant', 'verified', 'NG');
INSERT INTO public.venue_availability_config (brand_id, venue_id, iana_timezone, service_periods, turn_times,
  slot_granularity_minutes, advance_window_days)
SELECT '37290000-0000-4000-9000-000000000010', v, 'Africa/Lagos',
       '[{"start":"12:00","end":"23:00","days":[0,1,2,3,4,5,6]}]'::jsonb, '{"p1":90}'::jsonb, 30, 30
FROM unnest(ARRAY['37290000-0000-4000-9000-0000000000a1', '37290000-0000-4000-9000-0000000000a2']::uuid[]) v;
INSERT INTO public.venue_reservation_settings (brand_id, venue_id, reservations_enabled)
SELECT '37290000-0000-4000-9000-000000000010', v, true
FROM unnest(ARRAY['37290000-0000-4000-9000-0000000000a1', '37290000-0000-4000-9000-0000000000a2']::uuid[]) v;

CREATE TEMP TABLE t3729_ids (k text PRIMARY KEY, v uuid) ON COMMIT DROP;
GRANT ALL ON t3729_ids TO PUBLIC;
CREATE FUNCTION public.t3729_id(p_k text) RETURNS uuid LANGUAGE sql AS $f$ SELECT v FROM t3729_ids WHERE k = p_k $f$;
CREATE FUNCTION public.t3729_day() RETURNS date LANGUAGE sql AS $f$ SELECT (now() AT TIME ZONE 'Africa/Lagos')::date + 3 $f$;
CREATE FUNCTION public.t3729_at(p_hhmm text) RETURNS timestamptz LANGUAGE sql AS $f$
  SELECT (public.t3729_day() + p_hhmm::time) AT TIME ZONE 'Africa/Lagos' $f$;
CREATE FUNCTION public.t3729_ids(VARIADIC p_keys text[]) RETURNS uuid[] LANGUAGE sql AS $f$
  SELECT array_agg(public.t3729_id(k) ORDER BY o) FROM unnest(p_keys) WITH ORDINALITY u(k, o) $f$;
CREATE FUNCTION public.t3729_book(p_venue uuid, p_at timestamptz, p_party integer, p_tables uuid[], p_fee integer, p_tag text)
RETURNS public.reservations LANGUAGE sql AS $f$
  SELECT public.pg_create_guest_reservation(
    p_venue, p_at, p_party, 'mingla', 'consumer', NULL, 'Guest ' || p_tag, NULL,
    p_tag || '@example.test', NULLIF(p_fee, 0), 'NGN', CASE WHEN p_fee > 0 THEN 'pi_' || p_tag END,
    CASE WHEN p_fee > 0 THEN 'paid' ELSE 'none' END, NULL, NULL, NULL, 'confirmed', NULL, p_tables, NULL);
$f$;
CREATE FUNCTION public.t3729_status(p_venue uuid, p_party integer, p_at timestamptz, p_key text) RETURNS text
LANGUAGE sql AS $f$
  SELECT t.status FROM public.pg_venue_available_tables(p_venue, public.t3729_day(), p_party, p_at) t
  WHERE t.option_kind = 'table' AND t.table_ids = ARRAY[public.t3729_id(p_key)]
$f$;
GRANT EXECUTE ON FUNCTION public.t3729_id(text), public.t3729_day(), public.t3729_at(text), public.t3729_ids(text[]),
  public.t3729_book(uuid, timestamptz, integer, uuid[], integer, text),
  public.t3729_status(uuid, integer, timestamptz, text) TO PUBLIC;

-- Lantern Room: Main room (T1-T4 two-tops, M1 four-top with ₦50,000 minimum
-- spend, M2 four-top with ₦50,000 minimum spend, S1 staff-choose two-top) and
-- Terrace (P1-P2 two-tops with ₦10,000 flat holds, G1-G2 per-guest two-tops).
SELECT public.t3729_as('37290000-0000-4000-8000-000000000001');
DO $setup$
DECLARE
  v_venue constant uuid := '37290000-0000-4000-9000-0000000000a1';
  v jsonb;
  r record;
BEGIN
  v := public.issue_4490_manage_space('create', v_venue,
    '{"name":"Main room","setting":"indoor","capacity_seated":60}'::jsonb, NULL);
  INSERT INTO t3729_ids VALUES ('main', (v->>'id')::uuid);
  v := public.issue_4490_manage_space('create', v_venue,
    '{"name":"Terrace","setting":"outdoor","capacity_seated":30}'::jsonb, NULL);
  INSERT INTO t3729_ids VALUES ('terrace', (v->>'id')::uuid);
  PERFORM public.issue_4490_set_venue_feature(v_venue, 'pick_a_table', true, NULL, NULL, NULL, 'issue3729-pick-table', true);
  PERFORM public.issue_4490_set_venue_feature(v_venue, 'min_spend_tables', true, NULL, NULL, NULL, 'issue3729-min-spend');
  FOR r IN SELECT * FROM (VALUES
    ('T1', 'main', 2, '{}'::jsonb),
    ('T2', 'main', 2, '{}'::jsonb),
    ('T3', 'main', 2, '{}'::jsonb),
    ('T4', 'main', 2, '{"combinable":false}'::jsonb),
    ('M1', 'main', 4, '{"minSpendMinor":5000000}'::jsonb),
    ('M2', 'main', 4, '{"minSpendMinor":5000000}'::jsonb),
    ('S1', 'main', 2, '{"guestPickable":false}'::jsonb),
    ('P1', 'terrace', 2, '{"depositMode":"per_table","depositFlatMinor":1000000}'::jsonb),
    ('P2', 'terrace', 2, '{"depositMode":"per_table","depositFlatMinor":1000000}'::jsonb),
    ('G1', 'terrace', 2, '{"depositMode":"per_guest","depositPerGuestMinor":500000}'::jsonb),
    ('G2', 'terrace', 2, '{"depositMode":"per_guest","depositPerGuestMinor":300000}'::jsonb)
  ) AS x(name, space, cap, extra) LOOP
    v := public.issue_4490_manage_table('create', v_venue,
      jsonb_build_object('name', r.name, 'capacity', r.cap, 'spaceId', public.t3729_id(r.space)) || r.extra,
      'issue3729-table-' || r.name);
    INSERT INTO t3729_ids VALUES (r.name, (v->>'id')::uuid);
  END LOOP;
END
$setup$;
SELECT public.t3729_reset();

-- ===========================================================================
-- T-1 storage bounds
-- ===========================================================================
DO $t1$
BEGIN
  PERFORM public.t3729_ok(
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservations_joined_table_ids_max'
              AND pg_get_constraintdef(oid) LIKE '%<= 99%')
    AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservation_checkout_sessions_table_ids_max'
              AND pg_get_constraintdef(oid) LIKE '%<= 100%')
    AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.reservations'::regclass
              AND pg_get_constraintdef(c.oid) LIKE '%cardinality(joined_table_ids) <= 5%')
    AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.reservation_checkout_sessions'::regclass
              AND pg_get_constraintdef(c.oid) LIKE '%cardinality(table_ids) <= 6%'),
    'T-1 a booking holds up to 100 tables (99 joined), a checkout session up to 100 ids; the old 5/6 bounds are gone');
END
$t1$;

-- ===========================================================================
-- T-2 the guest map (anon)
-- ===========================================================================
SELECT public.t3729_as(NULL);
DO $t2$
DECLARE
  a1 constant uuid := '37290000-0000-4000-9000-0000000000a1';
  v_at timestamptz := public.t3729_at('19:00');
BEGIN
  PERFORM public.t3729_ok(public.t3729_status(a1, 4, v_at, 'T1') = 'combine'
      AND public.t3729_status(a1, 4, v_at, 'T4') = 'combine',
    'T-2a party 4: a free two-top (combinable or not) shows "combine" (Add to group)');
  PERFORM public.t3729_ok(public.t3729_status(a1, 4, v_at, 'M1') = 'free',
    'T-2b party 4: a four-top that seats the party alone stays "free"');
  PERFORM public.t3729_ok(public.t3729_status(a1, 4, v_at, 'S1') = 'not_pickable',
    'T-2c a staff-choose two-top stays "not_pickable" (never Add to group)');
  PERFORM public.t3729_ok(public.t3729_status(a1, 2, v_at, 'M1') = 'not_fit'
      OR public.t3729_status(a1, 2, v_at, 'M1') = 'free',
    'T-2d party 2: a four-top is never "combine"');
END
$t2$;
SELECT public.t3729_reset();

-- ===========================================================================
-- T-3 the resolver's group rule
-- ===========================================================================
DO $t3$
DECLARE
  a1 constant uuid := '37290000-0000-4000-9000-0000000000a1';
  v_at timestamptz := public.t3729_at('19:00');
  v record;
BEGIN
  SELECT * INTO v FROM public.issue_4490_resolve_table_pick(a1, v_at, 4, public.t3729_ids('T1', 'T2'));
  PERFORM public.t3729_ok(v.table_id = public.t3729_id('T1') AND v.joined_table_ids = ARRAY[public.t3729_id('T2')],
    'T-3a two two-tops for 4: accepted, the first chosen table is the booking''s table');
  SELECT * INTO v FROM public.issue_4490_resolve_table_pick(a1, v_at, 4, public.t3729_ids('T2', 'T4'));
  PERFORM public.t3729_ok(v.table_id = public.t3729_id('T2'),
    'T-3b a table the host did not mark combinable can join a group (no combinable rule)');
  SELECT * INTO v FROM public.issue_4490_resolve_table_pick(a1, v_at, 6, public.t3729_ids('T1', 'P1', 'G1'));
  PERFORM public.t3729_ok(cardinality(v.joined_table_ids) = 2,
    'T-3c three two-tops from two areas for 6: accepted (no area rule, no 2-table cap)');
END
$t3$;
SELECT public.t3729_expect(format($q$SELECT * FROM public.issue_4490_resolve_table_pick(%L, %L, 2, %L)$q$,
  '37290000-0000-4000-9000-0000000000a1', public.t3729_at('19:00'), public.t3729_ids('T1', 'T2')),
  '22023', 'table_not_fit', 'T-3d two two-tops for 2: refused (one table is not needed)');
SELECT public.t3729_expect(format($q$SELECT * FROM public.issue_4490_resolve_table_pick(%L, %L, 4, %L)$q$,
  '37290000-0000-4000-9000-0000000000a1', public.t3729_at('19:00'), public.t3729_ids('M1', 'T1')),
  '22023', 'table_not_fit', 'T-3e a four-top + a two-top for 4: refused (the two-top is not needed)');
SELECT public.t3729_expect(format($q$SELECT * FROM public.issue_4490_resolve_table_pick(%L, %L, 4, %L)$q$,
  '37290000-0000-4000-9000-0000000000a1', public.t3729_at('19:00'), public.t3729_ids('T1', 'T2', 'T3')),
  '22023', 'table_not_fit', 'T-3f three two-tops for 4: refused ("You have enough seats")');
SELECT public.t3729_expect(format($q$SELECT * FROM public.issue_4490_resolve_table_pick(%L, %L, 3, %L)$q$,
  '37290000-0000-4000-9000-0000000000a1', public.t3729_at('19:00'), public.t3729_ids('T1')),
  '22023', 'table_not_fit', 'T-3g one two-top for 3: refused (doesn''t cover the party)');
SELECT public.t3729_expect(format($q$SELECT * FROM public.issue_4490_resolve_table_pick(%L, %L, 4, %L)$q$,
  '37290000-0000-4000-9000-0000000000a1', public.t3729_at('19:00'), public.t3729_ids('T1', 'S1')),
  'PT409', 'table_not_pickable', 'T-3h a staff-choose table can''t join a group');
SELECT public.t3729_expect(format($q$SELECT * FROM public.issue_4490_resolve_table_pick(%L, %L, 4, %L)$q$,
  '37290000-0000-4000-9000-0000000000a1', public.t3729_at('19:00'),
  (SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 101))),
  '22023', 'table_not_fit', 'T-3i more than 100 table ids: refused');
DO $t3j$
DECLARE
  v record;
BEGIN
  -- Staff (the Host app) may seat at a staff-choose table in a group.
  SELECT * INTO v FROM public.issue_4490_resolve_table_pick('37290000-0000-4000-9000-0000000000a1',
    public.t3729_at('19:00'), 4, public.t3729_ids('T1', 'S1'), NULL, NULL, true);
  PERFORM public.t3729_ok(v.table_id = public.t3729_id('T1'), 'T-3j staff may group a staff-choose table');
END
$t3j$;

-- ===========================================================================
-- T-4 money (rule 4)
-- ===========================================================================
DO $t4$
DECLARE
  a1 constant uuid := '37290000-0000-4000-9000-0000000000a1';
  v_terms jsonb;
  v record;
BEGIN
  v_terms := public.issue_4490_table_pick_terms(a1, public.t3729_ids('M1', 'M2'), 8);
  PERFORM public.t3729_ok((v_terms->>'minSpendMinor')::bigint = 10000000,
    'T-4a two ₦50,000 minimum spends add up to ₦100,000');
  v_terms := public.issue_4490_table_pick_terms(a1, public.t3729_ids('P1', 'P2'), 4);
  PERFORM public.t3729_ok((v_terms->>'holdMinor')::bigint = 2000000 AND v_terms->'holdPerGuestMinor' = 'null'::jsonb,
    'T-4b two ₦10,000 flat holds add up to ₦20,000');
  v_terms := public.issue_4490_table_pick_terms(a1, public.t3729_ids('G1', 'G2'), 4);
  PERFORM public.t3729_ok((v_terms->>'holdMinor')::bigint = 2000000
      AND (v_terms->>'holdPerGuestMinor')::bigint = 500000 AND v_terms->>'holdBasis' = 'per_guest',
    'T-4c per-guest holds: the highest rate (₦5,000) x party 4, once: ₦20,000');
  v_terms := public.issue_4490_table_pick_terms(a1, public.t3729_ids('G1', 'P1'), 4);
  PERFORM public.t3729_ok((v_terms->>'holdMinor')::bigint = 3000000 AND v_terms->>'holdBasis' = 'mixed',
    'T-4d a per-guest hold (₦20,000) and a flat hold (₦10,000) add up: ₦30,000');
  SELECT * INTO v FROM public.issue_4490_resolve_table_pick(a1, public.t3729_at('19:00'), 4, public.t3729_ids('P1', 'P2'));
  PERFORM public.t3729_ok(v.hold_minor = 2000000 AND v.hold_minor_per_guest IS NULL,
    'T-4e the resolver charges the same group hold as the terms');
END
$t4$;

-- ===========================================================================
-- T-5 the writer: one reservation, first table + joined
-- ===========================================================================
SELECT public.t3729_expect(format($q$SELECT public.t3729_book(%L, %L, 4, %L, 0, 'g-unpaid')$q$,
  '37290000-0000-4000-9000-0000000000a1', public.t3729_at('13:00'), public.t3729_ids('P1', 'P2')),
  'P0001', 'deposit_required', 'T-5a a group with a positive hold can''t be booked unpaid');
DO $t5$
DECLARE
  a1 constant uuid := '37290000-0000-4000-9000-0000000000a1';
  v_r public.reservations;
BEGIN
  v_r := public.t3729_book(a1, public.t3729_at('13:00'), 4, public.t3729_ids('T2', 'T1'), 0, 'g-free');
  PERFORM public.t3729_ok(v_r.table_id = public.t3729_id('T2') AND v_r.joined_table_ids = ARRAY[public.t3729_id('T1')],
    'T-5b a free group booking: one reservation on T2 with T1 joined');
  PERFORM public.t3729_ok(public.t3729_status(a1, 4, public.t3729_at('13:00'), 'T1') = 'taken',
    'T-5c every table in the group shows taken');
  v_r := public.t3729_book(a1, public.t3729_at('13:00'), 4, public.t3729_ids('P1', 'P2'), 2000000, 'g-paid');
  PERFORM public.t3729_ok(v_r.fee_cents = 2000000 AND cardinality(v_r.joined_table_ids) = 1,
    'T-5d a paid group books with the summed hold');
  UPDATE public.reservations SET status = 'cancelled_by_venue'
  WHERE venue_id = a1 AND guest_name IN ('Guest g-free', 'Guest g-paid');
  PERFORM public.t3729_ok(public.t3729_status(a1, 4, public.t3729_at('13:00'), 'T1') = 'combine',
    'T-5e cancelling the booking frees every table in it');
END
$t5$;

-- ===========================================================================
-- T-6 race (adversarial): a partly taken group writes nothing
-- ===========================================================================
DO $t6setup$
BEGIN
  -- Another booking takes T2 between the guest choosing T1 + T2 and confirming.
  PERFORM public.t3729_book('37290000-0000-4000-9000-0000000000a1', public.t3729_at('20:00'), 2,
    public.t3729_ids('T2'), 0, 'race-other');
END
$t6setup$;
SELECT public.t3729_expect(format($q$SELECT public.t3729_book(%L, %L, 4, %L, 0, 'race-guest')$q$,
  '37290000-0000-4000-9000-0000000000a1', public.t3729_at('20:00'), public.t3729_ids('T1', 'T2')),
  'PT409', 'table_taken', 'T-6a T1 + T2 with T2 just booked: refused as table_taken');
DO $t6$
DECLARE
  a1 constant uuid := '37290000-0000-4000-9000-0000000000a1';
  v_r public.reservations;
BEGIN
  PERFORM public.t3729_ok(NOT EXISTS (SELECT 1 FROM public.reservations WHERE guest_name = 'Guest race-guest'),
    'T-6b the refused group wrote no reservation');
  PERFORM public.t3729_ok(public.t3729_status(a1, 4, public.t3729_at('20:00'), 'T1') = 'combine'
      AND public.t3729_status(a1, 4, public.t3729_at('20:00'), 'T2') = 'taken',
    'T-6c the refreshed map: T1 still free to group, T2 taken');
  v_r := public.t3729_book(a1, public.t3729_at('20:00'), 4, public.t3729_ids('T1', 'T3'), 0, 'race-guest');
  PERFORM public.t3729_ok(v_r.table_id = public.t3729_id('T1') AND v_r.joined_table_ids = ARRAY[public.t3729_id('T3')]
      AND (SELECT count(*) FROM public.reservations WHERE guest_name = 'Guest race-guest') = 1,
    'T-6d the guest swaps T2 for T3: exactly one reservation, on T1 + T3');
END
$t6$;

-- ===========================================================================
-- T-7 D-8: a party bigger than every single table books a group directly
-- ===========================================================================
DO $t7$
DECLARE
  a1 constant uuid := '37290000-0000-4000-9000-0000000000a1';
  v_page jsonb;
BEGIN
  PERFORM public.t3729_ok(
    EXISTS (SELECT 1 FROM public.pg_venue_available_slots(public.t3729_day(), 10, a1) s
            WHERE s.slot_start_utc = public.t3729_at('15:00') AND NOT s.is_full),
    'T-7a party 10 (largest table seats 4): a time opens for a table group');
  PERFORM public.t3729_ok(NOT public.issue_3729_seat_without_pick(a1, public.t3729_at('15:00'), 10),
    'T-7b no single table or pair seats 10 without a pick');
  v_page := public.issue_4490_public_tables(a1, ARRAY['table_reservations', 'pick_a_table']);
  PERFORM public.t3729_ok((v_page->>'groupPartyMax')::integer = 24 AND (v_page->>'partyMax')::integer = 4,
    'T-7c the public block keeps partyMax (4) and adds groupPartyMax (every pickable seat, 24)');
  PERFORM public.t3729_ok(public.issue_4490_public_tables(a1, ARRAY['table_reservations'])->'groupPartyMax' = 'null'::jsonb,
    'T-7d with picking off there is no group cap');
END
$t7$;
SELECT public.t3729_expect(format($q$SELECT public.t3729_book(%L, %L, 10, NULL, 0, 'big-anywhere')$q$,
  '37290000-0000-4000-9000-0000000000a1', public.t3729_at('15:00')),
  'P0001', 'table_pick_required', 'T-7e party 10 with no pick: refused (table_pick_required), nothing written');
DO $t7f$
DECLARE
  v_r public.reservations;
BEGIN
  v_r := public.t3729_book('37290000-0000-4000-9000-0000000000a1', public.t3729_at('15:00'), 10,
    public.t3729_ids('M1', 'M2', 'T1'), 0, 'big-group');
  PERFORM public.t3729_ok(cardinality(v_r.joined_table_ids) = 2 AND v_r.min_spend_minor = 10000000,
    'T-7f party 10 books M1 + M2 + T1 directly, minimum spends summed');
END
$t7f$;

-- ===========================================================================
-- T-8 the seat state agrees with the occupancy helper (taken, for fitting tables)
-- ===========================================================================
DO $t8$
DECLARE
  a1 constant uuid := '37290000-0000-4000-9000-0000000000a1';
  v_slot timestamptz;
  v_mism integer := 0;
BEGIN
  FOR v_slot IN SELECT public.t3729_at(h) FROM unnest(ARRAY['12:30', '13:00', '15:00', '19:30', '20:00', '21:00']) h LOOP
    SELECT v_mism + count(*) INTO v_mism
    FROM public.issue_4490_table_slot_occupancy(a1, v_slot, 2) o
    JOIN public.issue_3729_slot_seat_state(a1, v_slot, 2) s ON s.table_id = o.table_ids[1]
    WHERE o.option_kind = 'table' AND (o.table_ids[1] IN (
      SELECT x FROM public.reservations r, unnest(array_remove(ARRAY[r.table_id] || r.joined_table_ids, NULL)) x
      WHERE r.venue_id = a1 AND r.status IN ('requested', 'confirmed', 'seated')
        AND r.reserved_for < v_slot + interval '90 minutes' AND r.reserved_for + interval '90 minutes' > v_slot
    )) IS DISTINCT FROM s.taken;
  END LOOP;
  PERFORM public.t3729_ok(v_mism = 0, 'T-8 the group seat state marks the same tables taken as the bookings');
END
$t8$;

-- ===========================================================================
-- T-9 SC-25: 60 tables, a 10-table group confirms in under 2 s
-- ===========================================================================
SELECT public.t3729_as('37290000-0000-4000-8000-000000000001');
DO $t9setup$
DECLARE
  v_venue constant uuid := '37290000-0000-4000-9000-0000000000a2';
  v_space uuid;
  v jsonb;
  i integer;
BEGIN
  v := public.issue_4490_manage_space('create', v_venue,
    '{"name":"Hall","setting":"indoor","capacity_seated":200}'::jsonb, NULL);
  v_space := (v->>'id')::uuid;
  PERFORM public.issue_4490_set_venue_feature(v_venue, 'pick_a_table', true, NULL, NULL, NULL, 'issue3729-big-pick-table', true);
  FOR i IN 1..60 LOOP
    v := public.issue_4490_manage_table('create', v_venue,
      jsonb_build_object('name', 'H' || i, 'capacity', 2, 'spaceId', v_space), 'issue3729-hall-' || i);
    INSERT INTO t3729_ids VALUES ('H' || i, (v->>'id')::uuid);
  END LOOP;
END
$t9setup$;
SELECT public.t3729_reset();
DO $t9$
DECLARE
  v_t0 timestamptz;
  v_ms numeric;
  v_r public.reservations;
BEGIN
  v_t0 := clock_timestamp();
  v_r := public.t3729_book('37290000-0000-4000-9000-0000000000a2', public.t3729_at('19:00'), 20,
    (SELECT array_agg(public.t3729_id('H' || i) ORDER BY i) FROM generate_series(1, 10) i), 0, 'hall-10');
  v_ms := extract(epoch FROM clock_timestamp() - v_t0) * 1000;
  RAISE NOTICE 'T-9 10-table group confirmed in % ms', round(v_ms);
  PERFORM public.t3729_ok(cardinality(v_r.joined_table_ids) = 9 AND v_ms < 2000,
    format('T-9 a 10-table group for 20 at a 60-table venue confirms in under 2 s (%s ms)', round(v_ms)));
  v_r := public.t3729_book('37290000-0000-4000-9000-0000000000a2', public.t3729_at('19:00'), 14,
    (SELECT array_agg(public.t3729_id('H' || i) ORDER BY i) FROM generate_series(11, 17) i), 0, 'hall-7');
  PERFORM public.t3729_ok(cardinality(v_r.joined_table_ids) = 6,
    'T-9b a 7-table group for 14 (above the old 6-table limit) is accepted');
END
$t9$;

-- ===========================================================================
-- T-10 grants: the group helpers are internal
-- ===========================================================================
DO $t10$
BEGIN
  PERFORM public.t3729_ok(
    NOT has_function_privilege('anon', 'public.issue_3729_slot_seat_state(uuid,timestamptz,integer,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_3729_slot_seat_state(uuid,timestamptz,integer,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_3729_group_could_open(uuid,timestamptz,integer,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_3729_group_could_seat(uuid,integer,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_3729_seat_without_pick(uuid,timestamptz,integer,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_3729_group_party_max(uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.issue_3729_seat_without_pick(uuid,timestamptz,integer,uuid)', 'EXECUTE')
    AND has_function_privilege('anon', 'public.pg_venue_available_tables(uuid,date,integer,timestamptz,uuid)', 'EXECUTE'),
    'T-10 the new helpers are service-only; the guest map stays public');
END
$t10$;

ROLLBACK;
