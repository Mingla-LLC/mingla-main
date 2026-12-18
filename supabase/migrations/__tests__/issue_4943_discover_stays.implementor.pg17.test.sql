-- #4943 step 1 Discover Stays inputs (20290216004943): executable PostgreSQL 17 proof. BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-DISCOVER-STAYS | issue #4943 | with STAY_PUBLIC_PAGES on, the snapshot's stays are the legacy eligible_rooms rows for the city with answers only: for 1-8 guests and each check-in (none, tonight, tomorrow, weekend), the discover_v2_stay_room_available answer under the legacy guest rule, plus price and cover; no inventory, commitments or holds are published; hold expiry, each venue's local midnight and each check-in notice cut-off bound the snapshot; with STAY_PUBLIC_PAGES off there are no stays.
--
-- FAILS-ON-REVERT: without 20290216004943 the snapshot has no stays section and every block fails;
-- on 6f55ae4278 S-1b fails (no place facts on stay rows, no context candidates).
-- The setup is the W6a venue fixture (issue_4490_explorer_w6a_discover_venues.implementor.pg17.test.sql)
-- plus the stay additions of the parity capture.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943s_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943S FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- (price, policy, cover, nights, STAY_PUBLIC_PAGES on); stayhidden (a live room the Stays kind
-- does not list) is new and listed under Venues, so K-1, K-2 and F-3 count it.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4490w6a_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4490W6A FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;
CREATE FUNCTION public.t4490w6a_expect(p_sql text, p_state text, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> p_state THEN
      RAISE EXCEPTION 'T4490W6A FAIL: % (expected %, got % %)', p_label, p_state, SQLSTATE, SQLERRM;
    END IF;
    RAISE NOTICE 'PASS  %', p_label;
    RETURN;
  END;
  RAISE EXCEPTION 'T4490W6A FAIL: % (expected %, no error)', p_label, p_state;
END
$f$;
CREATE FUNCTION public.t4490w6a_as(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END
$f$;
CREATE FUNCTION public.t4490w6a_reset()
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$f$;
GRANT EXECUTE ON FUNCTION public.t4490w6a_ok(boolean, text), public.t4490w6a_expect(text, text, text),
  public.t4490w6a_as(uuid), public.t4490w6a_reset() TO PUBLIC;

INSERT INTO public.feature_flags (flag_key, is_enabled)
SELECT k, true FROM unnest(ARRAY['VENUE_OFFERS_READS', 'VENUE_OFFERS_WRITES']) k
ON CONFLICT (flag_key) DO UPDATE SET is_enabled = true;

-- ---------------------------------------------------------------------------
-- Fixture around (6.45, 3.40), city 'W6 City'. Bookable by reservable tables
-- unless said otherwise.
--   rest     restaurant, in the city (oldest)
--   club40   club, 40 km away, another city name (inside the 50 km radius)
--   clubnow  club, in the city, an event starting soon (on today)
--   far      restaurant, 120 km away, another city (absent)
--   pending  restaurant, unverified (absent)
--   internal restaurant of an internal brand (absent)
--   paused   play, only a paused entry offer (absent)
--   rooms    stay, a live room only (absent everywhere: not bookable)
--   stayboth stay, a live day pass AND a live room the Stays kind lists (Stays only)
--   staypass stay, a live day pass, no rooms (Venues, unfiltered only)
--   stayhidden stay, a live day pass AND active settings with a live room that the
--            Stays kind does NOT list (no price, cover or nights): Venues (fix 1, W6-N3)
-- ---------------------------------------------------------------------------
INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at) VALUES
  ('44947000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated',
   'authenticated', 'w6aowner-4490@example.test', now(), now());
INSERT INTO public.creator_accounts (id, created_at) VALUES ('44947000-0000-4000-8000-000000000001', now());
INSERT INTO public.brands (id, account_id, name, slug, default_currency, payment_provider, payout_hold_cutover_at, created_at, updated_at) VALUES
  ('44947000-0000-4000-9000-000000000010', '44947000-0000-4000-8000-000000000001', 'Discover W6 4490', 'discover-w6-4490', 'NGN', 'paystack', now() - interval '1 day', now(), now()),
  ('44947000-0000-4000-9000-000000000020', '44947000-0000-4000-8000-000000000001', 'Internal W6 4490', 'internal-w6-4490', 'NGN', 'paystack', now() - interval '1 day', now(), now());
INSERT INTO public.admin_internal_brands (brand_id, is_internal, reason, marked_by) VALUES
  ('44947000-0000-4000-9000-000000000010', false, 'W6a suite: a real venue brand', 'w6a-suite'),
  ('44947000-0000-4000-9000-000000000020', true, 'W6a suite: an internal test brand', 'w6a-suite');

CREATE TEMP TABLE t4490w6a_fx (k text PRIMARY KEY, venue uuid, place uuid, brand uuid, category text, status text,
  city text, lat float8, created timestamptz) ON COMMIT DROP;
INSERT INTO t4490w6a_fx VALUES
  ('rest', '44947000-0000-4000-b000-000000000001', '44947000-0000-4000-a000-000000000001', '44947000-0000-4000-9000-000000000010', 'restaurant', 'verified', 'W6 City', 6.45, now() - interval '30 days'),
  ('club40', '44947000-0000-4000-b000-000000000002', '44947000-0000-4000-a000-000000000002', '44947000-0000-4000-9000-000000000010', 'club', 'verified', 'W6 Elsewhere', 6.81, now() - interval '20 days'),
  ('clubnow', '44947000-0000-4000-b000-000000000003', '44947000-0000-4000-a000-000000000003', '44947000-0000-4000-9000-000000000010', 'club', 'verified', 'W6 City', 6.45, now() - interval '40 days'),
  ('far', '44947000-0000-4000-b000-000000000004', '44947000-0000-4000-a000-000000000004', '44947000-0000-4000-9000-000000000010', 'restaurant', 'verified', 'W6 Far', 7.53, now() - interval '10 days'),
  ('pending', '44947000-0000-4000-b000-000000000005', '44947000-0000-4000-a000-000000000005', '44947000-0000-4000-9000-000000000010', 'restaurant', 'pending_review', 'W6 City', 6.45, now() - interval '10 days'),
  ('internal', '44947000-0000-4000-b000-000000000006', '44947000-0000-4000-a000-000000000006', '44947000-0000-4000-9000-000000000020', 'restaurant', 'verified', 'W6 City', 6.45, now() - interval '10 days'),
  ('paused', '44947000-0000-4000-b000-000000000007', '44947000-0000-4000-a000-000000000007', '44947000-0000-4000-9000-000000000010', 'play', 'verified', 'W6 City', 6.45, now() - interval '10 days'),
  ('rooms', '44947000-0000-4000-b000-000000000008', '44947000-0000-4000-a000-000000000008', '44947000-0000-4000-9000-000000000010', 'stay', 'verified', 'W6 City', 6.45, now() - interval '10 days'),
  ('stayboth', '44947000-0000-4000-b000-000000000009', '44947000-0000-4000-a000-000000000009', '44947000-0000-4000-9000-000000000010', 'stay', 'verified', 'W6 City', 6.45, now() - interval '10 days'),
  ('staypass', '44947000-0000-4000-b000-00000000000a', '44947000-0000-4000-a000-00000000000a', '44947000-0000-4000-9000-000000000010', 'stay', 'verified', 'W6 City', 6.45, now() - interval '5 days'),
  ('stayhidden', '44947000-0000-4000-b000-00000000000b', '44947000-0000-4000-a000-00000000000b', '44947000-0000-4000-9000-000000000010', 'stay', 'verified', 'W6 City', 6.45, now() - interval '3 days');
GRANT SELECT ON t4490w6a_fx TO PUBLIC;

INSERT INTO public.place_pool (id, name, lat, lng, is_active, is_servable)
SELECT place, 'W6a ' || k, lat, 3.40, true, true FROM t4490w6a_fx;
INSERT INTO public.venue_listings (id, brand_id, slug, name, lat, lng, city, venue_category, claim_status, country_code, place_pool_id, created_at)
SELECT venue, brand, 'w6a' || k, 'W6a ' || k, lat, 3.40, city, category, status, 'NG', place, created FROM t4490w6a_fx;

CREATE FUNCTION pg_temp.t4490w6a_entry(p_venue uuid, p_key text, p_pause boolean)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE
  v jsonb;
  v_pool uuid;
  v_offer uuid;
BEGIN
  v := public.issue_4490_manage_capacity_pool('create', p_venue,
    jsonb_build_object('name', 'Pool ' || p_key, 'dailyLimit', 50, 'keptForWalkIns', 0), NULL, 'w6a-pool-' || p_key);
  v_pool := (v->>'id')::uuid;
  v := public.issue_4490_manage_offer('create_draft', p_venue,
    jsonb_build_object('kind', 'entry', 'name', 'Entry ' || p_key, 'entryStyle', 'walk_in'), NULL, 'w6a-o1-' || p_key);
  v_offer := (v->>'id')::uuid;
  v := public.issue_4490_manage_offer('set_pool', p_venue, jsonb_build_object('offerId', v_offer, 'poolId', v_pool),
    (v->>'version')::bigint, 'w6a-o2-' || p_key);
  v := public.issue_4490_manage_offer('upsert_price_option', p_venue, jsonb_build_object('offerId', v_offer, 'name', 'Walk-in',
    'unit', 'guest', 'guestMin', 1, 'guestMax', 20, 'priceMinor', 400000), (v->>'version')::bigint, 'w6a-o3-' || p_key);
  v := public.issue_4490_manage_offer('set_policy', p_venue, jsonb_build_object('offerId', v_offer),
    (v->>'version')::bigint, 'w6a-o4-' || p_key);
  v := public.issue_4490_manage_offer('set_schedule', p_venue, jsonb_build_object('offerId', v_offer,
    'weekdays', jsonb_build_array(0,1,2,3,4,5,6), 'startTime', '09:00', 'endTime', '21:00'),
    (v->>'version')::bigint, 'w6a-o5-' || p_key);
  v := public.issue_4490_manage_offer('publish', p_venue, jsonb_build_object('offerId', v_offer),
    (v->>'version')::bigint, 'w6a-o6-' || p_key);
  IF p_pause THEN
    v := public.issue_4490_manage_offer('pause', p_venue, jsonb_build_object('offerId', v_offer),
      (SELECT version FROM public.stay_offerings WHERE id = v_offer), 'w6a-o7-' || p_key);
  END IF;
  RETURN v_offer;
END
$f$;

SELECT public.t4490w6a_as('44947000-0000-4000-8000-000000000001');
DO $fx$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM t4490w6a_fx WHERE k IN ('rest', 'club40', 'clubnow', 'far', 'pending', 'internal') LOOP
    PERFORM public.issue_4490_set_venue_feature(r.venue, 'table_reservations', true, NULL, NULL, NULL, 'w6a-tables-' || r.k);
  END LOOP;
  PERFORM public.issue_4490_set_venue_feature('44947000-0000-4000-b000-000000000003', 'events_here', true, NULL, NULL, NULL, 'w6a-clubnow-events');
  PERFORM public.issue_4490_set_venue_feature('44947000-0000-4000-b000-000000000007', 'entry', true, NULL, NULL, NULL, 'w6a-paused-entry');
  PERFORM pg_temp.t4490w6a_entry('44947000-0000-4000-b000-000000000007', 'paused', true);
  PERFORM public.issue_4490_set_venue_feature('44947000-0000-4000-b000-000000000009', 'entry', true, NULL, NULL, NULL, 'w6a-stayboth-entry');
  PERFORM pg_temp.t4490w6a_entry('44947000-0000-4000-b000-000000000009', 'stayboth', false);
  PERFORM public.issue_4490_set_venue_feature('44947000-0000-4000-b000-00000000000a', 'entry', true, NULL, NULL, NULL, 'w6a-staypass-entry');
  PERFORM pg_temp.t4490w6a_entry('44947000-0000-4000-b000-00000000000a', 'staypass', false);
  PERFORM public.issue_4490_set_venue_feature('44947000-0000-4000-b000-00000000000b', 'entry', true, NULL, NULL, NULL, 'w6a-stayhidden-entry');
  PERFORM pg_temp.t4490w6a_entry('44947000-0000-4000-b000-00000000000b', 'stayhidden', false);
END
$fx$;
SELECT public.t4490w6a_reset();

INSERT INTO public.venue_reservation_settings (brand_id, venue_id, reservations_enabled)
SELECT brand, venue, true FROM t4490w6a_fx WHERE k IN ('rest', 'club40', 'clubnow', 'far', 'pending', 'internal')
ON CONFLICT (venue_id) DO UPDATE SET reservations_enabled = true;
-- rooms: a live room, settings still a draft. stayboth: active settings and a live room.
INSERT INTO public.stay_settings (venue_id, brand_id, booking_state) VALUES
  ('44947000-0000-4000-b000-000000000008', '44947000-0000-4000-9000-000000000010', 'draft');
INSERT INTO public.stay_offerings (id, venue_id, brand_id, kind, name, status, confirmation_mode, inventory_basis, quantity, min_guests, max_guests, max_adults, max_children) VALUES
  ('44947000-0000-4000-d000-000000000008', '44947000-0000-4000-b000-000000000008', '44947000-0000-4000-9000-000000000010', 'room', 'Garden room', 'live', 'instant', 'pooled_units', 3, 1, 2, 2, 0),
  ('44947000-0000-4000-d000-000000000009', '44947000-0000-4000-b000-000000000009', '44947000-0000-4000-9000-000000000010', 'room', 'Sea room', 'live', 'instant', 'pooled_units', 3, 1, 2, 2, 0),
  ('44947000-0000-4000-d000-00000000000b', '44947000-0000-4000-b000-00000000000b', '44947000-0000-4000-9000-000000000010', 'room', 'Hidden room', 'live', 'instant', 'pooled_units', 3, 1, 2, 2, 0);
-- stay_settings for stayboth and stayhidden are written straight to 'active' (activation
-- checks are not under test here).
ALTER TABLE public.stay_settings DISABLE TRIGGER USER;
INSERT INTO public.stay_settings (venue_id, brand_id, booking_state, property_kind, timezone) VALUES
  ('44947000-0000-4000-b000-000000000009', '44947000-0000-4000-9000-000000000010', 'active', 'resort', 'Africa/Lagos'),
  ('44947000-0000-4000-b000-00000000000b', '44947000-0000-4000-9000-000000000010', 'active', 'resort', 'Africa/Lagos');
ALTER TABLE public.stay_settings ENABLE TRIGGER USER;
-- stayboth's room is complete (price, policy, ready cover, open nights), so the Stays kind
-- lists it; stayhidden's room has none of these, so the Stays kind does not.
INSERT INTO storage.objects (id, bucket_id, name, owner, metadata) VALUES
  ('44947000-0000-4000-f000-000000000009', 'brand_covers', '44947000-0000-4000-9000-000000000010/stay/sea.jpg',
   '44947000-0000-4000-8000-000000000001', '{"mimetype":"image/jpeg","size":1024,"width":1600,"height":900}'::jsonb);
INSERT INTO public.stay_offering_media (offering_id, brand_id, venue_id, storage_object_id, storage_bucket_id, storage_object_name,
  mime_type, byte_size, width, height, alt_text, sort_order, is_cover, status) VALUES
  ('44947000-0000-4000-d000-000000000009', '44947000-0000-4000-9000-000000000010', '44947000-0000-4000-b000-000000000009',
   '44947000-0000-4000-f000-000000000009', 'brand_covers', '44947000-0000-4000-9000-000000000010/stay/sea.jpg',
   'image/jpeg', 1024, 1600, 900, 'Sea room', 0, true, 'ready');
INSERT INTO public.stay_price_versions (offering_id, brand_id, venue_id, version_number, amount_minor, currency_code, pricing_unit) VALUES
  ('44947000-0000-4000-d000-000000000009', '44947000-0000-4000-9000-000000000010', '44947000-0000-4000-b000-000000000009', 1, 5000000, 'NGN', 'room_night');
INSERT INTO public.stay_policy_versions (offering_id, brand_id, venue_id, version_number, cancellation_policy) VALUES
  ('44947000-0000-4000-d000-000000000009', '44947000-0000-4000-9000-000000000010', '44947000-0000-4000-b000-000000000009', 1, 'Flexible policy');
INSERT INTO public.stay_room_nights (offering_id, local_date, brand_id, venue_id, sellable_quantity)
SELECT '44947000-0000-4000-d000-000000000009', (now() AT TIME ZONE 'Africa/Lagos')::date + d, '44947000-0000-4000-9000-000000000010',
  '44947000-0000-4000-b000-000000000009', 3
FROM generate_series(1, 5) d;
-- Stays stays off until the Venues switch is on (X-1 reads the city context with no supply).
INSERT INTO public.feature_flags (flag_key, is_enabled) VALUES ('STAY_PUBLIC_PAGES', false)
ON CONFLICT (flag_key) DO UPDATE SET is_enabled = false;
-- clubnow: a public event starting soon and always inside "on today".
-- "On today" reaches only the next 05:00 in the venue's zone, so a fixed
-- "in an hour" fell outside it between 04:00 and 05:00 Lagos and K-1 failed
-- nightly (main, 3 Dec 2026, 04:19 Lagos). It starts in an hour, or halfway to
-- that 05:00 when it is nearer (now() is fixed for this one transaction), and
-- stays upcoming so K-5 still reads its on-today start.
INSERT INTO public.events (id, brand_id, title, slug, event_type, visibility, status, timezone, currency, venue_id)
VALUES ('44947000-0000-4000-e000-000000000001', '44947000-0000-4000-9000-000000000010', 'Club night W6a', 'w6a-club-night',
        'event', 'public', 'scheduled', 'Africa/Lagos', 'NGN', '44947000-0000-4000-b000-000000000003');
INSERT INTO public.event_dates (event_id, start_at, end_at, timezone, is_master)
SELECT '44947000-0000-4000-e000-000000000001', s.start_at, s.start_at + interval '4 hours', 'Africa/Lagos', true
FROM (
  SELECT now() + least(interval '1 hour', (w.until - now()) / 2) AS start_at
  FROM (
    SELECT (date_trunc('day', now() AT TIME ZONE 'Africa/Lagos') + interval '5 hours'
            + CASE WHEN (now() AT TIME ZONE 'Africa/Lagos')::time >= time '05:00'
                   THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE 'Africa/Lagos' AS until
  ) w
) s;

SELECT public.t4490w6a_reset();
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'STAY_PUBLIC_PAGES';
-- #4943 stays additions: tonight's night, a stop-sell night, a two-night minimum,
-- a hold that expires in 3 minutes (all 3 rooms tomorrow), a committed room.
SET LOCAL session_replication_role = replica;
INSERT INTO public.stay_room_nights (offering_id, local_date, brand_id, venue_id, sellable_quantity)
VALUES ('44947000-0000-4000-d000-000000000009', (now() AT TIME ZONE 'Africa/Lagos')::date, '44947000-0000-4000-9000-000000000010',
  '44947000-0000-4000-b000-000000000009', 2);
UPDATE public.stay_room_nights SET stop_sell = true WHERE offering_id = '44947000-0000-4000-d000-000000000009'
  AND local_date = (now() AT TIME ZONE 'Africa/Lagos')::date + 3;
UPDATE public.stay_room_nights SET minimum_nights = 2 WHERE offering_id = '44947000-0000-4000-d000-000000000009'
  AND local_date = (now() AT TIME ZONE 'Africa/Lagos')::date + 4;
SET LOCAL session_replication_role = replica;
INSERT INTO public.stay_inventory_holds (id, group_id, state, expires_at) VALUES
  ('49430000-0000-4000-c100-000000000001', gen_random_uuid(), 'active', now() + interval '3 minutes');
INSERT INTO public.stay_inventory_hold_slices (hold_id, reservation_line_id, resource_type, offering_id, quantity, room_date) VALUES
  ('49430000-0000-4000-c100-000000000001', gen_random_uuid(), 'room_night', '44947000-0000-4000-d000-000000000009', 3,
   (now() AT TIME ZONE 'Africa/Lagos')::date + 1);
INSERT INTO public.stay_inventory_commitments (group_id, reservation_line_id, resource_type, offering_id, quantity, room_date) VALUES
  (gen_random_uuid(), gen_random_uuid(), 'room_night', '44947000-0000-4000-d000-000000000009', 1, (now() AT TIME ZONE 'Africa/Lagos')::date + 2);
-- A second stay in another time zone (Pacific/Auckland: a different local date).
UPDATE public.stay_settings SET timezone = 'Pacific/Auckland', check_in_time = '23:30'
  WHERE venue_id = '44947000-0000-4000-b000-00000000000b';
INSERT INTO storage.objects (id, bucket_id, name, owner, metadata) VALUES
  ('44947000-0000-4000-f000-00000000000b', 'brand_covers', '44947000-0000-4000-9000-000000000010/stay/hidden.jpg',
   '44947000-0000-4000-8000-000000000001', '{"mimetype":"image/jpeg","size":1024,"width":1600,"height":900}'::jsonb);
INSERT INTO public.stay_offering_media (offering_id, brand_id, venue_id, storage_object_id, storage_bucket_id, storage_object_name,
  mime_type, byte_size, width, height, alt_text, sort_order, is_cover, status) VALUES
  ('44947000-0000-4000-d000-00000000000b', '44947000-0000-4000-9000-000000000010', '44947000-0000-4000-b000-00000000000b',
   '44947000-0000-4000-f000-00000000000b', 'brand_covers', '44947000-0000-4000-9000-000000000010/stay/hidden.jpg',
   'image/jpeg', 1024, 1600, 900, 'Hidden room', 0, true, 'ready');
INSERT INTO public.stay_price_versions (offering_id, brand_id, venue_id, version_number, amount_minor, currency_code, pricing_unit) VALUES
  ('44947000-0000-4000-d000-00000000000b', '44947000-0000-4000-9000-000000000010', '44947000-0000-4000-b000-00000000000b', 1, 3000000, 'NGN', 'room_night');
INSERT INTO public.stay_policy_versions (offering_id, brand_id, venue_id, version_number, cancellation_policy) VALUES
  ('44947000-0000-4000-d000-00000000000b', '44947000-0000-4000-9000-000000000010', '44947000-0000-4000-b000-00000000000b', 1, 'Flexible policy');
INSERT INTO public.stay_room_nights (offering_id, local_date, brand_id, venue_id, sellable_quantity)
SELECT '44947000-0000-4000-d000-00000000000b', (now() AT TIME ZONE 'Pacific/Auckland')::date + d, '44947000-0000-4000-9000-000000000010',
  '44947000-0000-4000-b000-00000000000b', 2 FROM generate_series(0, 8) d;
SET LOCAL session_replication_role = origin;


CREATE TEMP TABLE t4943s ON COMMIT DROP AS SELECT public.issue_4943_discover_payload('W6 City', 'NG', 6.45, 3.40) AS p;

SELECT public.t4943s_ok(
  (SELECT array_agg(DISTINCT x->>'venueId' ORDER BY x->>'venueId') FROM t4943s, jsonb_array_elements(p->'stays') x)
  = (SELECT array_agg(i->>'id' ORDER BY i->>'id') FROM jsonb_array_elements(public.discover_v2_items('stays', ARRAY['W6 City'], 6.45, 3.40, 100,
      'Africa/Lagos', '{"guests":1}'::jsonb, 0, 50) -> 'items') i),
  'S-1 the stay rows cover exactly the stays the legacy list shows when they are available');
SELECT public.t4943s_ok(NOT EXISTS (SELECT 1 FROM t4943s, jsonb_array_elements(p->'stays') x
    WHERE x #>> '{geo,r}' IS DISTINCT FROM '100' OR x #> '{geo,n}' IS NULL)
  AND (SELECT count(*) FROM t4943s, jsonb_array_elements(p->'ctx') c WHERE c->>'k' = 'stay') >= 1,
  'S-1b each stay row and stay context candidate carries its place facts (city, point, the 100 km radius)');
SELECT public.t4943s_ok(NOT EXISTS (
  SELECT 1 FROM t4943s, jsonb_array_elements(p->'stays') x
  CROSS JOIN unnest(ARRAY['none', 'tonight', 'tomorrow', 'weekend']) k
  CROSS JOIN generate_series(1, 8) g
  WHERE substr(x #>> ARRAY['available', k], g, 1) <> CASE WHEN
      (SELECT o.min_guests * greatest(1, ceil(g::numeric / greatest(o.max_guests, 1)))::int <= g
          AND o.max_guests * greatest(1, ceil(g::numeric / greatest(o.max_guests, 1)))::int >= g
       FROM public.stay_offerings o WHERE o.id = (x->>'offeringId')::uuid)
      AND public.discover_v2_stay_room_available((x->>'offeringId')::uuid,
        CASE WHEN k = 'none' THEN NULL ELSE (lower(public.discover_v2_window('checkin_' || k, x->>'timezone', now())) AT TIME ZONE (x->>'timezone'))::date END,
        CASE WHEN k = 'none' THEN NULL ELSE (upper(public.discover_v2_window('checkin_' || k, x->>'timezone', now())) AT TIME ZONE (x->>'timezone'))::date END,
        (SELECT greatest(1, ceil(g::numeric / greatest(o.max_guests, 1)))::int FROM public.stay_offerings o WHERE o.id = (x->>'offeringId')::uuid))
    THEN '1' ELSE '0' END),
  'S-2 every published answer is the legacy availability for that guests count and check-in');
SELECT public.t4943s_ok(EXISTS (SELECT 1 FROM t4943s, jsonb_array_elements(p->'stays') x WHERE x #>> '{available,tomorrow}' LIKE '%0%')
  AND EXISTS (SELECT 1 FROM t4943s, jsonb_array_elements(p->'stays') x WHERE x #>> '{available,none}' LIKE '%1%'),
  'S-3 the answers are not vacuous (the hold blocks tomorrow somewhere, rooms exist)');
SELECT public.t4943s_ok(NOT EXISTS (
  SELECT 1 FROM t4943s, jsonb_array_elements(p->'stays') x
  WHERE (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(x) k) <> ARRAY['amountMinor','available','brand','city',
    'coverMediaType','coverMediaUrl','coverPath','createdAt','currency','geo','offeringId','propertyKind','timezone','venueId','venueName','venueSlug'])
  AND position('holds' IN (SELECT p::text FROM t4943s)) = 0 AND position('sellable' IN (SELECT p::text FROM t4943s)) = 0
  AND position('committed' IN (SELECT p::text FROM t4943s)) = 0,
  'S-4 the public stays carry answers only: no nights, inventory, commitments or holds');
SELECT public.t4943s_ok(
  public.issue_4943_discover_next_boundary((SELECT p FROM t4943s), 'NG')
  <= ((date_trunc('day', now() AT TIME ZONE 'Pacific/Auckland') + interval '1 day') AT TIME ZONE 'Pacific/Auckland')
  AND public.issue_4943_discover_next_boundary((SELECT p FROM t4943s), 'NG') <= now() + interval '3 minutes'
  AND public.issue_4943_discover_stay_notice_boundaries((SELECT p FROM t4943s)) IS NOT NULL,
  'S-5 each stay venue''s next local midnight, the live hold and the check-in notice cut-offs bound the snapshot');
UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'STAY_PUBLIC_PAGES';
SELECT public.t4943s_ok(public.issue_4943_discover_payload('W6 City', 'NG', 6.45, 3.40) -> 'stays' = 'null'::jsonb,
  'S-6 STAY_PUBLIC_PAGES off: no stays in the snapshot');

ROLLBACK;
