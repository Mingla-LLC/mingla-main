-- MINGLA-INVARIANT: I-4912-EXPLORER-REPORT-SNAPSHOT | issue #4912 | admin_explorer_report is staff only (is_admin_user) and returns only the latest stored explorer_report_snapshot row, never reading an activity table, so it stays inside the 3 s Admin request limit (#4423). explorer_report_refresh (service_role only) computes the numbers daily for real people only, by live city under check-launch-city's rule and by event. The table holds aggregates only; no browser role can read it.
-- issue #4912 bundle B — Explorer numbers by city and by event
-- (20290310004912_issue_4912_city_event_report.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin.
-- Everything is rolled back. The database is shared with other suites, so the
-- fixture's own city and event rows are asserted exactly, and the shared
-- "elsewhere" / "unknown" buckets as a change from a reading taken before the
-- fixture is made.
--
--   G-1  objects: the read is SECURITY DEFINER with a pinned search_path,
--        executable by authenticated and not anon or PUBLIC; compute, refresh
--        and the city helper by neither; no browser role can read or write
--        the table; the read's source names no activity table; three
--        daily jobs run the writer, one period each, from 12:35 UTC
--   G-2  staff only: a non-staff person, a revoked staff member and anon get
--        42501; active staff are answered
--   G-3  p_days other than 7, 30, 90 (and NULL) is 22023; no stored row is
--        P0002; the read returns exactly the latest stored row (a sentinel
--        payload comes back untouched, with its own date and time), and
--        marks a row older than 36 hours as stale
--   G-4  refresh writes one row per period, replaces today's row and its
--        time on a second run, and drops rows older than 35 days (35 kept,
--        36 gone); one period failing leaves the other two written and its
--        last row in place, whatever the error; every period failing is an
--        error; one period can be written on its own (what each job runs)
--   P-1  the city rule's shared vectors: explorer_live_city_for_point gives
--        the answer check-launch-city's resolveLaunchCity gives (the Deno
--        suite issue_4912_launch_city_parity runs the same vectors)
--   C-1  the person's city: chosen point with GPS off (even when an
--        approximate location in another city exists); approximate location
--        with GPS on (even when a chosen point exists); a chosen point when
--        there is no approximate one; overlapping bounds pick the nearest
--        centre, by latitude and by longitude; a point on a bound is inside;
--        a point outside the longitudes, or in a city that is not live, is
--        "elsewhere"; no point is "unknown"
--   C-2  sign-ups, onboarded and activated count accounts made in the
--        period: the start is in, the end is out, older accounts are out;
--        unknown onboarding is not onboarded; a journey row with no
--        activation is not activated
--   C-3  card views: seen_deck and saved, one per card (a curated swipe's
--        stop rows are left out), expands and rows with no person left out;
--        the start is in, the end is out
--   C-4  saves and savers from saved_card; RSVPs: going and not denied only,
--        the start edge in; tickets: paid or partly refunded orders, valid /
--        used / transferred only, for the holder (their account, else the
--        account with the holder's or attendee's email), the buyer only when
--        the ticket names nobody
--   C-5  staff, test, seed and flagged-internal accounts count nowhere, in
--        neither table
--   C-6  a live city with nothing is listed with zeros; cities come most
--        sign-ups first; totals equal the cities plus elsewhere plus
--        unknown, for every number
--   C-7  the answer is the same under session time zones east and west of
--        UTC, and a period is whole UTC days across a daylight-saving change
--   E-1  event views sum every source and day in the period (first and last
--        day in, the days either side out), impressions apart; a venue row
--        with the same id is ignored; trips and experiences count; the answer
--        says since when views are counted and whether that covers the period
--   E-2  event saves (the end edge out), RSVPs and tickets (guests with no
--        account included; staff and test accounts, and guests whose email
--        is theirs or matches the test email rule, not); an event with only
--        impressions, only a save or only a ticket is listed; a deleted
--        event and an event with nothing are absent; the city is the live
--        city holding the event's city point, else the one live city of
--        that name, else the event's own text with no cityId
--   E-3  exactly 500 events with numbers: all listed, not truncated; one
--        more: 500 rows, eventsTruncated; most views first, ties by tickets
--
-- Fails on revert: without the migration every block fails (the functions and
-- the table do not exist). With the staff check removed G-2 fails; with the
-- read computing (by any means) G-3 fails; with `stop_index IS NULL` removed
-- C-3 fails; with `status IN (...)` loosened to `<> 'void'` C-4 fails; with the
-- nearest centre order removed C-1 and P-1 fail; with the entity_type filter
-- removed E-1 fails; with the per-period exception block removed G-4 fails.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.eq(p_got anyelement, p_want anyelement, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'FAIL: % (got %, want %)', p_msg, p_got, p_want; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('r4912:' || p_tag)::uuid $$;

-- The end of the period (today, 00:00 UTC) less p_ago.
CREATE FUNCTION pg_temp.t(p_ago interval) RETURNS timestamptz LANGUAGE sql STABLE AS
$$ SELECT (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - p_ago $$;

-- Runs p_sql as p_user under p_role; answers its text result or ERR:<sqlstate>:<message>.
CREATE FUNCTION pg_temp.call(p_user uuid, p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
  BEGIN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  EXCEPTION WHEN others THEN
    RESET ROLE;
    RETURN 'ERR:' || SQLSTATE || ':' || SQLERRM;
  END;
END $$;

-- One city's row from a computed report, by name.
CREATE FUNCTION pg_temp.city(p jsonb, p_name text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT c FROM jsonb_array_elements(p -> 'cities') c WHERE c ->> 'city' = p_name
$$;

-- One event's row from a computed report, by fixture tag.
CREATE FUNCTION pg_temp.ev(p jsonb, p_tag text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT e FROM jsonb_array_elements(p -> 'events') e WHERE e ->> 'eventId' = pg_temp.u(p_tag)::text
$$;

CREATE FUNCTION pg_temp.n(p jsonb, p_key text) RETURNS bigint LANGUAGE sql AS
$$ SELECT (p ->> p_key)::bigint $$;

BEGIN;

-- Hold off the live daily jobs for this transaction (the replay stack runs
-- production's pg_cron), as the Data room suite does for its table. The
-- writer's own advisory lock is taken first, in the writer's order, so a job
-- that fires now waits for this transaction instead of deadlocking with it.
SELECT pg_advisory_xact_lock(hashtext('issue_4912_explorer_report_snapshot'));
LOCK TABLE public.explorer_report_snapshot IN SHARE ROW EXCLUSIVE MODE;

-- The shared buckets before the fixture exists.
CREATE TEMP TABLE r4912_base ON COMMIT DROP AS SELECT public.explorer_report_compute(7) AS doc;

CREATE FUNCTION pg_temp.person(p_tag text, p_email text, p_created timestamptz,
  p_onboarded boolean DEFAULT true, p_seed boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO auth.users(id, email) VALUES (pg_temp.u(p_tag), p_email);
  INSERT INTO public.profiles(id, email, created_at, has_completed_onboarding, is_seed)
  VALUES (pg_temp.u(p_tag), p_email, p_created, p_onboarded, p_seed)
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, created_at = EXCLUDED.created_at,
    has_completed_onboarding = EXCLUDED.has_completed_onboarding, is_seed = EXCLUDED.is_seed;
  RETURN pg_temp.u(p_tag);
END $$;

CREATE FUNCTION pg_temp.swipe(p_tag text, p_kind text, p_at timestamptz, p_stop integer DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.engagement_metrics(user_id, event_kind, container_key, stop_index, created_at)
  VALUES (CASE WHEN p_tag IS NULL THEN NULL ELSE pg_temp.u(p_tag) END, p_kind, 'r4912-card', p_stop, p_at)
$$;

CREATE FUNCTION pg_temp.save(p_tag text, p_experience text, p_at timestamptz) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.saved_card(profile_id, experience_id, card_data, created_at)
  VALUES (pg_temp.u(p_tag), p_experience, '{}'::jsonb, p_at)
$$;

CREATE FUNCTION pg_temp.rsvp(p_tag text, p_event text, p_status text, p_approval text, p_at timestamptz)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.event_rsvps(event_id, user_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, created_at)
  VALUES (pg_temp.u(p_event), CASE WHEN p_tag IS NULL THEN NULL ELSE pg_temp.u(p_tag) END, 'Guest',
          COALESCE(p_tag, 'guest') || '-' || p_event || '@r4912-guest.com', '+447700900123', p_status, p_approval, p_at)
$$;

CREATE FUNCTION pg_temp.ticket(p_tag text, p_order text, p_event text, p_status text, p_at timestamptz,
  p_holder text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, created_at,
    holder_user_id, transfer_state)
  VALUES (pg_temp.u(p_tag), pg_temp.u(p_order), pg_temp.u('tt'), pg_temp.u(p_event), 'r4912-' || p_tag, p_status, p_at,
    CASE WHEN p_holder IS NULL THEN NULL ELSE pg_temp.u(p_holder) END,
    CASE WHEN p_holder IS NULL THEN 'none' ELSE 'claimed' END)
$$;

DO $fixture$
DECLARE i integer;
BEGIN
  -- Triggers and foreign keys off: the fixture names only the columns the report reads.
  PERFORM set_config('session_replication_role', 'replica', true);

  -- Cities. A and B overlap between latitudes -59.6 and -59.0; N is not live;
  -- two live cities share the name Dupe4912.
  INSERT INTO public.seeding_cities(id, google_place_id, name, country, center_lat, center_lng,
    bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, is_live_for_consumers)
  VALUES (pg_temp.u('ca'), 'r4912-ca', 'Zedville4912', 'Testland', -59.5, 10.5, -60.0, 10.0, -59.0, 11.0, true),
         (pg_temp.u('cb'), 'r4912-cb', 'Yorktown4912', 'Testland', -59.1, 10.5, -59.6, 10.0, -58.6, 11.0, true),
         (pg_temp.u('cn'), 'r4912-cn', 'Xcity4912', 'Testland', -56.5, 10.5, -57.0, 10.0, -56.0, 11.0, false),
         (pg_temp.u('cq'), 'r4912-cq', 'Quietham4912', 'Testland', -54.5, 10.5, -55.0, 10.0, -54.0, 11.0, true),
         (pg_temp.u('d1'), 'r4912-d1', 'Dupe4912', 'Aland', -52.5, 10.5, -53.0, 10.0, -52.0, 11.0, true),
         (pg_temp.u('d2'), 'r4912-d2', 'Dupe4912', 'Bland', -50.5, 10.5, -51.0, 10.0, -50.0, 11.0, true),
         -- Two cities with the same bounds whose centres differ only in longitude.
         (pg_temp.u('l1'), 'r4912-l1', 'Lngwest4912', 'Testland', -47.5, 20.2, -48.0, 20.0, -47.0, 21.0, true),
         (pg_temp.u('l2'), 'r4912-l2', 'Lngeast4912', 'Testland', -47.5, 20.8, -48.0, 20.0, -47.0, 21.0, true);

  -- Staff for the gate (staff accounts are 'internal': they count nowhere).
  PERFORM pg_temp.person('staff', 'staff@r4912-staff.com', pg_temp.t('40 days'));
  PERFORM pg_temp.person('gone', 'gone@r4912-staff.com', pg_temp.t('40 days'));
  PERFORM pg_temp.person('plain', 'plain@r4912-people.com', pg_temp.t('40 days'));
  INSERT INTO public.admin_users(email, role, status, accepted_at) VALUES
    ('staff@r4912-staff.com', 'admin', 'active', now()),
    ('gone@r4912-staff.com', 'admin', 'revoked', now());

  -- People.
  PERFORM pg_temp.person('a1', 'a1@r4912-people.com', pg_temp.t('1 day'), true);
  PERFORM pg_temp.person('a2', 'a2@r4912-people.com', pg_temp.t('3 days'), false);
  PERFORM pg_temp.person('o1', 'o1@r4912-people.com', pg_temp.t('2 days'), true);
  PERFORM pg_temp.person('c3', 'c3@r4912-people.com', pg_temp.t('2 days'), true);
  PERFORM pg_temp.person('e1', 'e1@r4912-people.com', pg_temp.t('2 days'), true);
  PERFORM pg_temp.person('b3', 'b3@r4912-people.com', pg_temp.t('2 days'), false);
  PERFORM pg_temp.person('lngout', 'lngout@r4912-people.com', pg_temp.t('2 days'), false);
  PERFORM pg_temp.person('l2', 'l2@r4912-people.com', pg_temp.t('2 days'), false);
  PERFORM pg_temp.person('edgea', 'edgea@r4912-people.com', pg_temp.t('2 days'), false);
  PERFORM pg_temp.person('edgeb', 'edgeb@r4912-people.com', pg_temp.t('2 days'), false);
  PERFORM pg_temp.person('nullonb', 'nullonb@r4912-people.com', pg_temp.t('2 days'), NULL);
  PERFORM pg_temp.person('u1', 'u1@r4912-people.com', pg_temp.t('7 days'), true);   -- exactly the start: in
  PERFORM pg_temp.person('u2', 'u2@r4912-people.com', pg_temp.t('0 days'), true);   -- exactly the end: out
  PERFORM pg_temp.person('old', 'old@r4912-people.com', pg_temp.t('8 days'), true); -- before the period
  PERFORM pg_temp.person('test', 'tester@example.com', pg_temp.t('1 day'), true);   -- the test email rule
  PERFORM pg_temp.person('seed', 'seed@r4912-people.com', pg_temp.t('1 day'), true, true);
  PERFORM pg_temp.person('flag', 'flag@r4912-people.com', pg_temp.t('1 day'), true);
  INSERT INTO public.admin_internal_accounts(user_id, is_internal, reason, marked_by)
  VALUES (pg_temp.u('flag'), true, 'r4912 fixture', 'test');
  -- A real person an admin kept despite a test-like email (an old account, so not a sign-up here).
  PERFORM pg_temp.person('kept', 'test.kept@r4912-people.com', pg_temp.t('40 days'));
  INSERT INTO public.admin_internal_accounts(user_id, is_internal, reason, marked_by)
  VALUES (pg_temp.u('kept'), false, 'r4912 fixture: a real person', 'test');
  -- o1 signs in with a different email from the one on their profile.
  UPDATE auth.users SET email = 'o1.signin@r4912-people.com' WHERE id = pg_temp.u('o1');

  -- Where they are.
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng) VALUES
    (pg_temp.u('a1'), false, -59.9, 10.5),    -- chose a point in A, GPS off
    (pg_temp.u('a2'), true,  -58.7, 10.5),    -- a chosen point in B, but GPS on ...
    (pg_temp.u('o1'), false, -59.2, 10.5),    -- in both A and B; B's centre is nearer
    (pg_temp.u('c3'), true,  -58.7, 10.5),    -- GPS on, no approximate location: the chosen point, B
    (pg_temp.u('e1'), false, -56.5, 10.5),    -- in N, which is not live
    (pg_temp.u('b3'), false, -58.7, 10.5),    -- GPS off, chose B; an approximate location in A must not win
    (pg_temp.u('lngout'), false, -59.9, 12.0),-- A's latitudes, outside its longitudes
    (pg_temp.u('l2'), false, -47.5, 20.7),    -- in both longitude twins; the east centre is nearer
    (pg_temp.u('edgea'), false, -60.0, 10.5), -- exactly on A's south bound
    (pg_temp.u('edgeb'), false, -58.6, 10.5), -- exactly on B's north bound
    (pg_temp.u('nullonb'), false, -59.9, 10.5),
    (pg_temp.u('kept'), false, -59.9, 10.5),
    (pg_temp.u('old'), false, -59.9, 10.5),
    (pg_temp.u('test'), false, -59.9, 10.5),
    (pg_temp.u('seed'), false, -59.9, 10.5),
    (pg_temp.u('flag'), false, -59.9, 10.5);
  INSERT INTO public.user_map_settings(user_id, approximate_lat, approximate_lng)
  VALUES (pg_temp.u('a2'), -59.9, 10.2),      -- ... so the approximate location wins: A
         (pg_temp.u('b3'), -59.9, 12.0);       -- b3's approximate location: A's latitudes, outside every city's longitudes
  INSERT INTO public.person_journey(user_id, activated_at, activation_kind, updated_at)
  VALUES (pg_temp.u('a2'), NULL, NULL, now()),                       -- a journey row, not activated
         (pg_temp.u('a1'), pg_temp.t('12 hours'), 'save', now()),
         (pg_temp.u('old'), pg_temp.t('12 hours'), 'save', now());   -- activated, but not a sign-up of the period

  -- Card views.
  PERFORM pg_temp.swipe('a1', 'seen_deck', pg_temp.t('7 days'));     -- exactly the start: in
  PERFORM pg_temp.swipe('a1', 'saved', pg_temp.t('1 day'));
  PERFORM pg_temp.swipe('a1', 'seen_expand', pg_temp.t('1 day'));    -- an expand is not a view
  PERFORM pg_temp.swipe('a1', 'saved', pg_temp.t('2 days'));         -- a curated swipe: the card ...
  PERFORM pg_temp.swipe('a1', 'saved', pg_temp.t('2 days'), 0);      -- ... and its two stops
  PERFORM pg_temp.swipe('a1', 'saved', pg_temp.t('2 days'), 1);
  PERFORM pg_temp.swipe('a1', 'seen_deck', pg_temp.t('0 days'));     -- exactly the end: out
  PERFORM pg_temp.swipe('a1', 'seen_deck', pg_temp.t('7 days 1 second'));
  PERFORM pg_temp.swipe('old', 'seen_deck', pg_temp.t('1 day'));
  PERFORM pg_temp.swipe(NULL, 'seen_deck', pg_temp.t('1 day'));      -- nobody
  FOR i IN 1..5 LOOP
    PERFORM pg_temp.swipe('test', 'seen_deck', pg_temp.t('1 day'));
    PERFORM pg_temp.swipe('seed', 'seen_deck', pg_temp.t('1 day'));
    PERFORM pg_temp.swipe('flag', 'seen_deck', pg_temp.t('1 day'));
  END LOOP;

  -- Events.
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_country)
  VALUES (pg_temp.u('brand'), pg_temp.u('plain'), 'Report Club 4912', 'r4912-brand', 'NGN', 'NG');
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, city, deleted_at)
  VALUES (pg_temp.u('ev1'), pg_temp.u('brand'), 'Rooftop 4912', 'r4912-ev1', 'event', 'scheduled', 'public', 'UTC', 'NGN', ' zedville4912 ', NULL),
         (pg_temp.u('ev2'), pg_temp.u('brand'), 'Garden 4912', 'r4912-ev2', 'rsvp', 'scheduled', 'public', 'UTC', 'NGN', 'Somewhere Else', NULL),
         (pg_temp.u('ev3'), pg_temp.u('brand'), 'Nothing 4912', 'r4912-ev3', 'event', 'scheduled', 'public', 'UTC', 'NGN', 'Zedville4912', NULL),
         (pg_temp.u('ev4'), pg_temp.u('brand'), 'Deleted 4912', 'r4912-ev4', 'event', 'scheduled', 'public', 'UTC', 'NGN', 'Zedville4912', now()),
         (pg_temp.u('ev5'), pg_temp.u('brand'), 'Trip 4912', 'r4912-ev5', 'trip', 'scheduled', 'public', 'UTC', 'NGN', 'dupe4912', NULL),
         (pg_temp.u('ev6'), pg_temp.u('brand'), 'Suburb 4912', 'r4912-ev6', 'experience', 'scheduled', 'public', 'UTC', 'NGN', 'Suburbia', NULL),
         (pg_temp.u('ev7'), pg_temp.u('brand'), 'Namesake 4912', 'r4912-ev7', 'event', 'scheduled', 'public', 'UTC', 'NGN', 'Zedville4912', NULL),
         (pg_temp.u('ev8'), pg_temp.u('brand'), 'Saved only 4912', 'r4912-ev8', 'event', 'scheduled', 'public', 'UTC', 'NGN', ' xCITY4912 ', NULL),
         (pg_temp.u('ev9'), pg_temp.u('brand'), 'Ticket only 4912', 'r4912-ev9', 'event', 'scheduled', 'public', 'UTC', 'NGN', NULL, NULL);
  -- ev6's city point is inside A though its locality has another name; ev7 is a
  -- namesake of A somewhere else entirely.
  UPDATE public.events SET city_geo = public.ST_SetSRID(public.ST_MakePoint(10.5, -59.8), 4326) WHERE id = pg_temp.u('ev6');
  UPDATE public.events SET city_geo = public.ST_SetSRID(public.ST_MakePoint(100.0, 5.0), 4326) WHERE id = pg_temp.u('ev7');

  -- Saves.
  PERFORM pg_temp.save('a1', pg_temp.u('ev1')::text, pg_temp.t('1 day'));
  PERFORM pg_temp.save('a1', 'r4912-place-x', pg_temp.t('2 days'));
  PERFORM pg_temp.save('a1', 'r4912-place-late', pg_temp.t('0 days'));          -- exactly the end: out
  PERFORM pg_temp.save('a2', pg_temp.u('ev1')::text, pg_temp.t('7 days'));      -- exactly the start: in
  PERFORM pg_temp.save('test', pg_temp.u('ev1')::text, pg_temp.t('1 day'));
  PERFORM pg_temp.save('seed', pg_temp.u('ev1')::text, pg_temp.t('1 day'));
  PERFORM pg_temp.save('o1', pg_temp.u('ev1')::text, pg_temp.t('0 days'));      -- exactly the end: out
  PERFORM pg_temp.save('o1', pg_temp.u('ev8')::text, pg_temp.t('1 day'));       -- ev8's only number

  -- RSVPs.
  PERFORM pg_temp.rsvp('a1', 'ev2', 'going', 'approved', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('a2', 'ev2', 'going', 'pending', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('old', 'ev2', 'going', 'denied', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp(NULL, 'ev2', 'going', 'approved', pg_temp.t('1 day'));   -- a guest with no account
  PERFORM pg_temp.rsvp('a2', 'ev3', 'not_going', 'approved', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('old', 'ev3', 'waitlisted', 'approved', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('o1', 'ev3', 'maybe', 'approved', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('c3', 'ev3', 'going', 'approved', pg_temp.t('0 days'));  -- exactly the end: out
  PERFORM pg_temp.rsvp('c3', 'ev2', 'going', 'approved', pg_temp.t('7 days'));  -- exactly the start: in
  PERFORM pg_temp.rsvp('test', 'ev2', 'going', 'approved', pg_temp.t('1 day')); -- a test account
  PERFORM pg_temp.rsvp('seed', 'ev2', 'going', 'approved', pg_temp.t('1 day')); -- a seed account
  -- Not signed in, but staff or test all the same: a test-rule email, and a flagged account's email.
  INSERT INTO public.event_rsvps(event_id, user_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, created_at)
  VALUES (pg_temp.u('ev2'), NULL, 'Tester', 'QA.Test2@r4912-guest.com', '+447700900124', 'going', 'approved', pg_temp.t('1 day')),
         (pg_temp.u('ev2'), NULL, 'Flag', ' FLAG@r4912-people.com ', '+447700900125', 'going', 'approved', pg_temp.t('1 day'));

  -- Tickets.
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone_e164, payment_status, total_cents, currency) VALUES
    (pg_temp.u('o_paid'), pg_temp.u('ev1'), pg_temp.u('a1'), 'a1@r4912-people.com', 'A One', '+447700900601', 'paid', 1000, 'NGN'),
    (pg_temp.u('o_pending'), pg_temp.u('ev1'), pg_temp.u('a1'), 'a1@r4912-people.com', 'A One', '+447700900601', 'pending', 1000, 'NGN'),
    (pg_temp.u('o_guest'), pg_temp.u('ev1'), NULL, 'guest@r4912-guest.com', 'Guest', '+447700900602', 'paid', 1000, 'NGN'),
    (pg_temp.u('o_part'), pg_temp.u('ev1'), pg_temp.u('a2'), 'a2@r4912-people.com', 'A Two', '+447700900603', 'partial_refund', 1000, 'NGN'),
    (pg_temp.u('o_test'), pg_temp.u('ev1'), pg_temp.u('test'), 'tester@example.com', 'Tester', '+447700900604', 'paid', 1000, 'NGN'),
    (pg_temp.u('o_only'), pg_temp.u('ev9'), NULL, 'only@r4912-guest.com', 'Only', '+447700900605', 'paid', 1000, 'NGN'),
    (pg_temp.u('o_qa'), pg_temp.u('ev1'), NULL, 'qa.test1@r4912-guest.com', 'QA', '+447700900607', 'paid', 1000, 'NGN'),
    (pg_temp.u('o_flag'), pg_temp.u('ev1'), NULL, 'flag@r4912-people.com', 'Flag', '+447700900608', 'paid', 1000, 'NGN'),
    (pg_temp.u('o_c3mail'), pg_temp.u('ev1'), NULL, ' C3@r4912-people.com ', 'C Three', '+447700900609', 'paid', 1000, 'NGN'),
    (pg_temp.u('o_keptmail'), pg_temp.u('ev1'), NULL, 'test.kept@r4912-people.com', 'Kept', '+447700900610', 'paid', 1000, 'NGN');
  PERFORM pg_temp.ticket('t_valid', 'o_paid', 'ev1', 'valid', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_used', 'o_paid', 'ev1', 'used', pg_temp.t('7 days'));          -- exactly the start: in
  PERFORM pg_temp.ticket('t_moved', 'o_paid', 'ev1', 'transferred', pg_temp.t('1 day'), 'o1'); -- o1 holds it
  PERFORM pg_temp.ticket('t_void', 'o_paid', 'ev1', 'void', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_refunded', 'o_paid', 'ev1', 'refunded', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_refunding', 'o_paid', 'ev1', 'refund_pending', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_late', 'o_paid', 'ev1', 'valid', pg_temp.t('0 days'));         -- exactly the end: out
  PERFORM pg_temp.ticket('t_unpaid', 'o_pending', 'ev1', 'valid', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_guest', 'o_guest', 'ev1', 'valid', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_part_kept', 'o_part', 'ev1', 'valid', pg_temp.t('1 day'));     -- the order was partly refunded ...
  PERFORM pg_temp.ticket('t_part_back', 'o_part', 'ev1', 'refunded', pg_temp.t('1 day'));  -- ... this ticket, not that one
  PERFORM pg_temp.ticket('t_test', 'o_test', 'ev1', 'valid', pg_temp.t('1 day'));          -- a test account's ticket
  PERFORM pg_temp.ticket('t_test_held', 'o_guest', 'ev1', 'transferred', pg_temp.t('1 day'), 'test'); -- held by a test account
  PERFORM pg_temp.ticket('t_only', 'o_only', 'ev9', 'valid', pg_temp.t('1 day'));          -- ev9's only number
  PERFORM pg_temp.ticket('t_qa', 'o_qa', 'ev1', 'valid', pg_temp.t('1 day'));              -- a guest checkout with a test-rule email
  PERFORM pg_temp.ticket('t_flag', 'o_flag', 'ev1', 'valid', pg_temp.t('1 day'));          -- a guest checkout with a flagged account's email
  -- Sent on: the holder decides, not the buyer.
  INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, created_at, holder_email, attendee_email) VALUES
    (pg_temp.u('t_to_test'), pg_temp.u('o_paid'), pg_temp.u('tt'), pg_temp.u('ev1'), 'r4912-t_to_test', 'valid', pg_temp.t('1 day'), 'qa.test3@r4912-guest.com', NULL),  -- a1 bought it for a test address
    (pg_temp.u('t_to_test2'), pg_temp.u('o_paid'), pg_temp.u('tt'), pg_temp.u('ev1'), 'r4912-t_to_test2', 'valid', pg_temp.t('1 day'), NULL, 'qa.test4@r4912-guest.com'), -- and another, named as the attendee
    (pg_temp.u('t_to_real'), pg_temp.u('o_test'), pg_temp.u('tt'), pg_temp.u('ev1'), 'r4912-t_to_real', 'valid', pg_temp.t('1 day'), 'friend@r4912-guest.com', NULL),   -- a test account bought it for a real guest
    (pg_temp.u('t_to_acct'), pg_temp.u('o_guest'), pg_temp.u('tt'), pg_temp.u('ev1'), 'r4912-t_to_acct', 'valid', pg_temp.t('1 day'), NULL, ' A2@r4912-people.com ');     -- a guest checkout naming a2's email
  PERFORM pg_temp.ticket('t_c3mail', 'o_c3mail', 'ev1', 'valid', pg_temp.t('1 day'));       -- not signed in, names nobody: c3 by the buyer's email
  PERFORM pg_temp.ticket('t_keptmail', 'o_keptmail', 'ev1', 'valid', pg_temp.t('1 day'));   -- the same, for the kept account: judged as that account, not by its test-like email
  INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, created_at, holder_email, attendee_email) VALUES
    (pg_temp.u('t_alias'), pg_temp.u('o_guest'), pg_temp.u('tt'), pg_temp.u('ev1'), 'r4912-t_alias', 'valid', pg_temp.t('1 day'), 'o1.signin@r4912-people.com', NULL), -- o1 by their sign-in email
    (pg_temp.u('t_kept'), pg_temp.u('o_guest'), pg_temp.u('tt'), pg_temp.u('ev1'), 'r4912-t_kept', 'valid', pg_temp.t('1 day'), 'test.kept@r4912-people.com', NULL);    -- a kept account with a test-like email
  PERFORM pg_temp.ticket('t_gift', 'o_test', 'ev1', 'transferred', pg_temp.t('1 day'), 'a1'); -- bought by a test account, held by a1

  -- Event views (anonymous daily counts).
  INSERT INTO public.offering_engagement_daily(brand_id, entity_type, entity_id, day, source, page_views, app_opens, app_impressions)
  VALUES (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('7 days') AT TIME ZONE 'UTC')::date, 'mingla_app', 3, 2, 10),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('7 days') AT TIME ZONE 'UTC')::date, 'social', 4, 0, 0),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 1, 0, 0),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('0 days') AT TIME ZONE 'UTC')::date, 'social', 100, 100, 100),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('8 days') AT TIME ZONE 'UTC')::date, 'social', 100, 100, 100),
         (pg_temp.u('brand'), 'venue', pg_temp.u('ev2'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 50, 50, 50),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev4'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 9, 0, 0),
         (pg_temp.u('brand'), 'trip', pg_temp.u('ev5'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'search', 7, 0, 0),
         (pg_temp.u('brand'), 'experience', pg_temp.u('ev6'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'search', 5, 0, 0),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev7'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'mingla_app', 0, 0, 6);

  PERFORM set_config('session_replication_role', 'origin', true);
END
$fixture$;

-------------------------------------------------------------------------------
-- P-1: the city rule's shared vectors. The JSON inside the dollar-quoted
-- block below is also read by issue_4912_launch_city_parity.structural.test.ts,
-- which runs the same points through check-launch-city's resolveLaunchCity.
-- Keep it plain JSON. The cities sit far from every other fixture.
CREATE TEMP TABLE r4912_vectors ON COMMIT DROP AS SELECT $vectors$
{
  "cities": [
    {"id": "00000000-0000-4000-8000-0000000000a1", "name": "P North 4912", "live": true,
     "center_lat": 70.5, "center_lng": 30.5, "bbox_sw_lat": 70.0, "bbox_sw_lng": 30.0, "bbox_ne_lat": 71.0, "bbox_ne_lng": 31.0},
    {"id": "00000000-0000-4000-8000-0000000000a2", "name": "P Overlap 4912", "live": true,
     "center_lat": 71.0, "center_lng": 30.5, "bbox_sw_lat": 70.5, "bbox_sw_lng": 30.0, "bbox_ne_lat": 71.5, "bbox_ne_lng": 31.0},
    {"id": "00000000-0000-4000-8000-0000000000b2", "name": "P Twin B 4912", "live": true,
     "center_lat": 73.5, "center_lng": 30.5, "bbox_sw_lat": 73.0, "bbox_sw_lng": 30.0, "bbox_ne_lat": 74.0, "bbox_ne_lng": 31.0},
    {"id": "00000000-0000-4000-8000-0000000000b1", "name": "P Twin A 4912", "live": true,
     "center_lat": 73.5, "center_lng": 30.5, "bbox_sw_lat": 73.0, "bbox_sw_lng": 30.0, "bbox_ne_lat": 74.0, "bbox_ne_lng": 31.0},
    {"id": "00000000-0000-4000-8000-0000000000c1", "name": "P East 4912", "live": true,
     "center_lat": 78.5, "center_lng": 30.2, "bbox_sw_lat": 78.0, "bbox_sw_lng": 30.0, "bbox_ne_lat": 79.0, "bbox_ne_lng": 31.0},
    {"id": "00000000-0000-4000-8000-0000000000c2", "name": "P West 4912", "live": true,
     "center_lat": 78.5, "center_lng": 30.8, "bbox_sw_lat": 78.0, "bbox_sw_lng": 30.0, "bbox_ne_lat": 79.0, "bbox_ne_lng": 31.0},
    {"id": "00000000-0000-4000-8000-0000000000d1", "name": "P Not Live 4912", "live": false,
     "center_lat": 76.5, "center_lng": 30.5, "bbox_sw_lat": 76.0, "bbox_sw_lng": 30.0, "bbox_ne_lat": 77.0, "bbox_ne_lng": 31.0}
  ],
  "points": [
    {"why": "inside one city", "lat": 70.2, "lng": 30.5, "want": "00000000-0000-4000-8000-0000000000a1"},
    {"why": "inside the other", "lat": 71.4, "lng": 30.5, "want": "00000000-0000-4000-8000-0000000000a2"},
    {"why": "in both, nearer the first centre", "lat": 70.6, "lng": 30.5, "want": "00000000-0000-4000-8000-0000000000a1"},
    {"why": "in both, nearer the second centre", "lat": 70.9, "lng": 30.5, "want": "00000000-0000-4000-8000-0000000000a2"},
    {"why": "in both, the same distance: the lower id", "lat": 70.75, "lng": 30.5, "want": "00000000-0000-4000-8000-0000000000a1"},
    {"why": "on the south-west corner", "lat": 70.0, "lng": 30.0, "want": "00000000-0000-4000-8000-0000000000a1"},
    {"why": "on the north-east corner", "lat": 71.5, "lng": 31.0, "want": "00000000-0000-4000-8000-0000000000a2"},
    {"why": "just east of the bounds", "lat": 70.2, "lng": 31.25, "want": null},
    {"why": "just west of the bounds", "lat": 70.2, "lng": 29.75, "want": null},
    {"why": "just north of the bounds", "lat": 71.75, "lng": 30.5, "want": null},
    {"why": "identical twins: the lower id", "lat": 73.5, "lng": 30.5, "want": "00000000-0000-4000-8000-0000000000b1"},
    {"why": "same bounds, nearer the east centre by longitude", "lat": 78.5, "lng": 30.25, "want": "00000000-0000-4000-8000-0000000000c1"},
    {"why": "same bounds, nearer the west centre by longitude", "lat": 78.5, "lng": 30.75, "want": "00000000-0000-4000-8000-0000000000c2"},
    {"why": "inside a city that is not live", "lat": 76.5, "lng": 30.5, "want": null},
    {"why": "nowhere", "lat": 0, "lng": 0, "want": null}
  ]
}
$vectors$::jsonb AS doc;

DO $p1$
DECLARE c jsonb; pt jsonb; v_got uuid; v_n integer := 0;
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  FOR c IN SELECT jsonb_array_elements(x.doc -> 'cities') FROM r4912_vectors x LOOP
    INSERT INTO public.seeding_cities(id, google_place_id, name, country, center_lat, center_lng,
      bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, is_live_for_consumers)
    VALUES ((c ->> 'id')::uuid, 'r4912-vec-' || (c ->> 'id'), c ->> 'name', 'Vectorland',
      (c ->> 'center_lat')::float8, (c ->> 'center_lng')::float8, (c ->> 'bbox_sw_lat')::float8, (c ->> 'bbox_sw_lng')::float8,
      (c ->> 'bbox_ne_lat')::float8, (c ->> 'bbox_ne_lng')::float8, (c ->> 'live')::boolean);
  END LOOP;
  PERFORM set_config('session_replication_role', 'origin', true);
  FOR pt IN SELECT jsonb_array_elements(x.doc -> 'points') FROM r4912_vectors x LOOP
    v_got := public.explorer_live_city_for_point((pt ->> 'lat')::float8, (pt ->> 'lng')::float8);
    IF v_got IS DISTINCT FROM (pt ->> 'want')::uuid THEN
      RAISE EXCEPTION 'FAIL: P-1 % (%, %): got %, want %', pt ->> 'why', pt ->> 'lat', pt ->> 'lng', v_got, pt ->> 'want';
    END IF;
    v_n := v_n + 1;
  END LOOP;
  PERFORM pg_temp.eq(v_n, 15, 'P-1 every shared vector gives the live city check-launch-city gives');
  PERFORM pg_temp.ok(public.explorer_live_city_for_point(NULL, 30.5) IS NULL AND public.explorer_live_city_for_point(70.2, NULL) IS NULL,
    'P-1 half a point is no city');
END $p1$;

CREATE TEMP TABLE r4912_now ON COMMIT DROP AS SELECT public.explorer_report_compute(7) AS doc;


-------------------------------------------------------------------------------
DO $g1$
DECLARE f record;
BEGIN
  SELECT p.prosecdef, p.proconfig, p.prosrc INTO f FROM pg_proc p
   WHERE p.oid = 'public.admin_explorer_report(integer)'::regprocedure;
  PERFORM pg_temp.ok(f.prosecdef AND f.proconfig @> ARRAY['search_path=public, pg_temp'],
    'G-1 the read is SECURITY DEFINER with a pinned search_path');
  PERFORM pg_temp.ok(
    has_function_privilege('authenticated', 'public.admin_explorer_report(integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.admin_explorer_report(integer)', 'EXECUTE')
    AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
                     WHERE p.oid = 'public.admin_explorer_report(integer)'::regprocedure AND a.grantee = 0),
    'G-1 authenticated may call the read; anon and PUBLIC may not');
  PERFORM pg_temp.ok(
    NOT has_function_privilege('authenticated', 'public.explorer_report_compute(integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.explorer_report_compute(integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.explorer_report_refresh(integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.explorer_report_refresh(integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.explorer_live_city_for_point(double precision, double precision)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.explorer_live_city_for_point(double precision, double precision)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.explorer_report_refresh(integer)', 'EXECUTE'),
    'G-1 compute, refresh and the city helper are closed to the browser; service_role may refresh');
  PERFORM pg_temp.ok((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.explorer_report_refresh(integer)'::regprocedure),
    'G-1 the writer is SECURITY DEFINER (the cron role need not own the tables)');
  PERFORM pg_temp.ok(
    NOT has_table_privilege('authenticated', 'public.explorer_report_snapshot', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
    AND NOT has_table_privilege('anon', 'public.explorer_report_snapshot', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
    AND (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.explorer_report_snapshot'::regclass),
    'G-1 no browser role reads or writes the snapshot table, and row security is on');
  PERFORM pg_temp.ok(f.prosrc !~* 'explorer_report_compute|engagement_metrics|saved_card|event_rsvps|tickets|profiles|offering_engagement',
    'G-1 the read computes nothing: it names no activity table and not the computation');
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM pg_temp.eq(
      (SELECT array_agg(j.jobname || ' @ ' || j.schedule || ' : ' || j.command ORDER BY j.jobname)
         FROM cron.job j WHERE j.jobname LIKE 'issue\_4912\_explorer\_report\_snapshot%'),
      ARRAY['issue_4912_explorer_report_snapshot_30 @ 40 12 * * * : SELECT public.explorer_report_refresh(30);',
            'issue_4912_explorer_report_snapshot_7 @ 35 12 * * * : SELECT public.explorer_report_refresh(7);',
            'issue_4912_explorer_report_snapshot_90 @ 45 12 * * * : SELECT public.explorer_report_refresh(90);'],
      'G-1 three daily jobs, one period each, from 12:35 UTC (after the last day has ended in every time zone)');
    IF to_regclass('public.ops_cron_registry') IS NOT NULL THEN
      PERFORM pg_temp.eq(
        (SELECT array_agg(r.jobname || ' @ ' || r.schedule || ' ' || r.class || ' ' || r.status || ' ' || r.owner_migration ORDER BY r.jobname)
           FROM public.ops_cron_registry r WHERE r.jobname LIKE 'issue\_4912\_explorer\_report\_snapshot%'),
        ARRAY['issue_4912_explorer_report_snapshot_30 @ 40 12 * * * A live 20290310004912_issue_4912_city_event_report.sql',
              'issue_4912_explorer_report_snapshot_7 @ 35 12 * * * A live 20290310004912_issue_4912_city_event_report.sql',
              'issue_4912_explorer_report_snapshot_90 @ 45 12 * * * A live 20290310004912_issue_4912_city_event_report.sql'],
        'G-1 each job is in the scheduled-job registry with the schedule it runs on');
    END IF;
  ELSE
    RAISE NOTICE 'SKIP: G-1 pg_cron is not installed here; the migration schedules nothing without it';
  END IF;
END $g1$;

-------------------------------------------------------------------------------
DO $c$
DECLARE
  j jsonb := (SELECT x.doc FROM r4912_now x);
  b jsonb := (SELECT x.doc FROM r4912_base x);
  a jsonb := pg_temp.city((SELECT x.doc FROM r4912_now x), 'Zedville4912');
  bb jsonb := pg_temp.city((SELECT x.doc FROM r4912_now x), 'Yorktown4912');
  q jsonb := pg_temp.city((SELECT x.doc FROM r4912_now x), 'Quietham4912');
  k text;
  v_sum bigint;
BEGIN
  PERFORM pg_temp.eq((j ->> 'to')::timestamptz, pg_temp.t('0 days'), 'C-2 the period ends at today 00:00 UTC');
  PERFORM pg_temp.eq((j ->> 'from')::timestamptz, pg_temp.t('7 days'), 'C-2 the period starts 7 days before');

  -- C-1 / C-2: who is where, and who signed up.
  PERFORM pg_temp.eq(pg_temp.n(a, 'signups'), 4::bigint,
    'C-1 A: the GPS-off chosen point (a1, nullonb), the approximate location with GPS on (a2) and a point on its south bound (edgea); b3, old, test, seed and flagged people out');
  PERFORM pg_temp.eq(pg_temp.n(bb, 'signups'), 4::bigint,
    'C-1 B: the overlap goes to the nearest centre (o1); a chosen point stands in when there is no approximate one (c3); GPS off keeps the chosen city over an approximate location in A (b3); a point on its north bound (edgeb)');
  PERFORM pg_temp.eq(pg_temp.n(j -> 'elsewhere', 'signups') - pg_temp.n(b -> 'elsewhere', 'signups'), 2::bigint,
    'C-1 a point in a city that is not live (e1) or outside a city''s longitudes (lngout) is elsewhere');
  PERFORM pg_temp.eq(pg_temp.n(pg_temp.city(j, 'Lngeast4912'), 'signups'), 1::bigint, 'C-1 the nearest centre is judged by longitude too (l2 is in the east twin)');
  PERFORM pg_temp.eq(pg_temp.n(pg_temp.city(j, 'Lngwest4912'), 'signups'), 0::bigint, 'C-1 ... and not in the west twin');
  PERFORM pg_temp.eq(pg_temp.n(j -> 'unknown', 'signups') - pg_temp.n(b -> 'unknown', 'signups'), 1::bigint,
    'C-2 no point is unknown; the account made exactly at the start is in (u1), the one at the end is out (u2)');
  PERFORM pg_temp.ok(pg_temp.city(j, 'Xcity4912') IS NULL, 'C-1 a city that is not live has no row');
  PERFORM pg_temp.eq(pg_temp.n(a, 'onboarded'), 1::bigint, 'C-2 A onboarded: a1 only; unknown onboarding (nullonb) is not onboarded');
  PERFORM pg_temp.eq(pg_temp.n(a, 'activated'), 1::bigint, 'C-2 A activated: a1; a journey row with no activation (a2) is not; old is activated but is not a sign-up of the period');
  PERFORM pg_temp.eq(pg_temp.n(bb, 'activated'), 0::bigint, 'C-2 B activated: nobody');

  -- C-3: card views.
  PERFORM pg_temp.eq(pg_temp.n(a, 'cardViews'), 4::bigint,
    'C-3 A card views: a1 start-edge swipe, one save, one curated card (not its 2 stops), and old''s swipe; the expand, the end-edge and earlier swipes, nobody''s row and internal people out');
  PERFORM pg_temp.eq(pg_temp.n(a, 'viewers'), 2::bigint, 'C-3 A viewers: a1 and old');
  PERFORM pg_temp.eq(pg_temp.n(bb, 'cardViews'), 0::bigint, 'C-3 B card views: none');

  -- C-4: saves, RSVPs, tickets.
  PERFORM pg_temp.eq(pg_temp.n(a, 'saves'), 3::bigint, 'C-4 A saves: a1 twice, a2 at the start edge; the end-edge save and internal people out');
  PERFORM pg_temp.eq(pg_temp.n(a, 'savers'), 2::bigint, 'C-4 A savers: a1 and a2');
  PERFORM pg_temp.eq(pg_temp.n(a, 'rsvps'), 2::bigint, 'C-4 A RSVPs: going approved and going pending; denied, not going and waitlisted out');
  PERFORM pg_temp.eq(pg_temp.n(bb, 'rsvps'), 1::bigint, 'C-4 B RSVPs: a going made exactly at the start counts; a maybe and an end-edge going do not');
  PERFORM pg_temp.eq(pg_temp.n(bb, 'saves'), 1::bigint, 'C-4 B saves: o1''s save in the period; the end-edge save is out');
  PERFORM pg_temp.eq(pg_temp.n(a, 'tickets'), 7::bigint,
    'C-4 A tickets: valid and used for the buyer, the kept ticket of a partly refunded order, a ticket a1 holds that a test account bought, a ticket naming a2''s email, and two for a kept account with a test-like email (one naming it, one bought as a guest with it); a ticket a1 bought for someone else is not a1''s; void, refunded, refund pending, unpaid and the end edge out');
  PERFORM pg_temp.eq(pg_temp.n(bb, 'tickets'), 3::bigint,
    'C-4 B tickets: the transferred ticket, once, for its holder (o1); a ticket naming o1''s sign-in email; and c3''s, bought without signing in and found by the buyer''s email');

  -- C-6: zeros and totals.
  PERFORM pg_temp.ok(q IS NOT NULL AND pg_temp.n(q, 'signups') = 0 AND pg_temp.n(q, 'cardViews') = 0
    AND pg_temp.n(q, 'saves') = 0 AND pg_temp.n(q, 'rsvps') = 0 AND pg_temp.n(q, 'tickets') = 0,
    'C-6 a live city with nothing is listed with zeros');
  PERFORM pg_temp.eq((SELECT count(*) FROM jsonb_array_elements(j -> 'cities') c WHERE c ->> 'city' = 'Dupe4912'), 2::bigint,
    'C-6 two live cities with one name each have their own row');
  PERFORM pg_temp.ok(
    (SELECT max(o) FILTER (WHERE c ->> 'city' IN ('Zedville4912', 'Yorktown4912'))
          < min(o) FILTER (WHERE c ->> 'city' = 'Lngeast4912')
        AND min(o) FILTER (WHERE c ->> 'city' = 'Lngeast4912') < min(o) FILTER (WHERE c ->> 'city' = 'Quietham4912')
       FROM jsonb_array_elements(j -> 'cities') WITH ORDINALITY x(c, o)),
    'C-6 cities come most sign-ups first (4 and 4, then 1, then 0)');
  FOREACH k IN ARRAY ARRAY['signups','onboarded','activated','cardViews','viewers','saves','savers','rsvps','tickets'] LOOP
    SELECT COALESCE(sum(pg_temp.n(c, k)), 0) INTO v_sum FROM jsonb_array_elements(j -> 'cities') c;
    PERFORM pg_temp.eq(pg_temp.n(j -> 'totals', k), v_sum + pg_temp.n(j -> 'elsewhere', k) + pg_temp.n(j -> 'unknown', k),
      'C-6 totals.' || k || ' = cities + elsewhere + unknown');
  END LOOP;
  PERFORM pg_temp.ok(NOT ((j -> 'elsewhere') ? 'cityId') AND NOT ((j -> 'unknown') ? 'city'),
    'C-6 the elsewhere and unknown rows carry no city');
END $c$;

-- C-5 is proven above: test, seed and flagged people sit in A with 5 swipes and
-- saves each, and A's numbers do not include them.

-------------------------------------------------------------------------------
DO $c7$
DECLARE v_utc jsonb := (SELECT x.doc FROM r4912_now x); v_other jsonb; v_zone text; v_days integer;
BEGIN
  -- East and west of UTC: the local date is ahead of, then behind, the UTC date.
  FOREACH v_zone IN ARRAY ARRAY['Pacific/Auckland', 'America/Los_Angeles', 'Pacific/Honolulu'] LOOP
    PERFORM set_config('TimeZone', v_zone, true);
    v_other := public.explorer_report_compute(7);
    PERFORM set_config('TimeZone', 'UTC', true);
    PERFORM pg_temp.ok(v_other = v_utc AND v_utc ->> 'to' ~ 'T00:00:00Z$' AND v_utc ->> 'from' ~ 'T00:00:00Z$',
      'C-7 the whole answer, its times included, is the same under session time zone ' || v_zone);
    -- 90 days back crosses a daylight-saving change in Auckland and Los Angeles.
    FOREACH v_days IN ARRAY ARRAY[30, 90] LOOP
      PERFORM set_config('TimeZone', v_zone, true);
      v_other := public.explorer_report_compute(v_days);
      PERFORM set_config('TimeZone', 'UTC', true);
      PERFORM pg_temp.ok((v_other ->> 'from')::timestamptz = pg_temp.t(make_interval(hours => 24 * v_days))
        AND (v_other ->> 'to')::timestamptz = pg_temp.t('0 days'),
        'C-7 the ' || v_days || ' day period is whole UTC days under ' || v_zone || ', daylight saving or not');
    END LOOP;
  END LOOP;
END $c7$;

-------------------------------------------------------------------------------
DO $e$
DECLARE
  j jsonb := (SELECT x.doc FROM r4912_now x);
  e1 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev1');
  e2 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev2');
  e5 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev5');
  e6 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev6');
  e7 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev7');
  e8 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev8');
  e9 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev9');
BEGIN
  PERFORM pg_temp.eq(pg_temp.n(e6, 'views'), 5::bigint, 'E-1 an experience''s views count');
  PERFORM pg_temp.ok(e7 IS NOT NULL AND pg_temp.n(e7, 'views') = 0 AND pg_temp.n(e7, 'appImpressions') = 6,
    'E-2 an event with only impressions is listed');
  PERFORM pg_temp.ok(e8 IS NOT NULL AND pg_temp.n(e8, 'saves') = 1 AND pg_temp.n(e8, 'views') = 0, 'E-2 an event with only a save is listed');
  PERFORM pg_temp.ok(e9 IS NOT NULL AND pg_temp.n(e9, 'tickets') = 1 AND pg_temp.n(e9, 'views') = 0, 'E-2 an event with only a ticket is listed');
  PERFORM pg_temp.ok(e6 ->> 'cityId' = pg_temp.u('ca')::text AND e6 ->> 'city' = 'Zedville4912',
    'E-2 an event whose city point is inside a live city is that city''s, whatever its locality is called');
  PERFORM pg_temp.ok(e7 -> 'cityId' = 'null'::jsonb AND e7 ->> 'city' = 'Zedville4912',
    'E-2 a namesake whose city point is outside the bounds is not that live city''s (no cityId, its own text)');
  PERFORM pg_temp.ok(e8 -> 'cityId' = 'null'::jsonb AND e8 ->> 'city' = 'xCITY4912',
    'E-2 a city that is not live keeps the event''s own text, trimmed, with no cityId');
  PERFORM pg_temp.ok(e9 -> 'cityId' = 'null'::jsonb AND e9 -> 'city' = 'null'::jsonb, 'E-2 an event with no city has none');
  PERFORM pg_temp.eq(pg_temp.n(e1, 'views'), 10::bigint,
    'E-1 views: two sources on the first day (3+2 and 4) and the last day (1); the day before and the day after out');
  PERFORM pg_temp.eq(pg_temp.n(e1, 'appImpressions'), 10::bigint, 'E-1 impressions are apart from views');
  PERFORM pg_temp.eq(pg_temp.n(e2, 'views'), 0::bigint, 'E-1 a venue row with the same id is not this event''s views');
  PERFORM pg_temp.eq(pg_temp.n(e5, 'views'), 7::bigint, 'E-1 a trip''s views count');
  PERFORM pg_temp.eq(pg_temp.n(e1, 'saves'), 2::bigint, 'E-2 event saves: a1 and a2; internal people and the end-edge save out');
  PERFORM pg_temp.eq(pg_temp.n(e2, 'rsvps'), 4::bigint, 'E-2 event RSVPs: three people (one at the start edge) and one guest with no account; denied, test and seed accounts, and guests with a staff or test email, out');
  PERFORM pg_temp.eq(pg_temp.n(e1, 'tickets'), 12::bigint, 'E-2 event tickets: valid, used, transferred, the guest''s, the kept ticket of a partly refunded order, one a real person holds though a test account bought it, one a test account bought for a real guest, one naming a real account''s email, one naming a sign-in email, one bought as a guest with an account''s email, and two for a kept account whose email looks like a test; a ticket a real buyer sent to a test address, a test account''s own and held tickets, and guest checkouts with a staff or test email, out');
  PERFORM pg_temp.ok(e1 ->> 'city' = 'Zedville4912' AND e1 ->> 'cityId' = pg_temp.u('ca')::text,
    'E-2 with no city point, the event''s city text maps to the one live city of that name, whatever its case and spaces');
  PERFORM pg_temp.eq(e2 ->> 'city', 'Somewhere Else', 'E-2 a city that is not live keeps the event''s own text');
  PERFORM pg_temp.ok(e5 ->> 'city' = 'dupe4912' AND e5 -> 'cityId' = 'null'::jsonb,
    'E-2 a name two live cities share is not guessed: the event''s own text, no cityId');
  PERFORM pg_temp.eq(e1 ->> 'brandName', 'Report Club 4912', 'E-2 the row names the host');
  PERFORM pg_temp.eq(e2 ->> 'eventType', 'rsvp', 'E-2 the row names the kind');
  PERFORM pg_temp.ok(pg_temp.ev(j, 'ev3') IS NULL, 'E-2 an event with nothing in the period is absent');
  PERFORM pg_temp.ok(j ? 'viewsSince' AND j ? 'viewsComplete', 'E-1 the answer says since when views are counted');
  PERFORM pg_temp.ok(pg_temp.ev(j, 'ev4') IS NULL, 'E-2 a deleted event is absent');
END $e$;

-------------------------------------------------------------------------------
-- E-1: when the period starts before views began to be counted, the answer says so.
DO $cov$
DECLARE j jsonb;
BEGIN
  DELETE FROM public.offering_engagement_capture_config;
  j := public.explorer_report_compute(7);
  PERFORM pg_temp.ok(j -> 'viewsSince' = 'null'::jsonb AND (j ->> 'viewsComplete')::boolean IS FALSE,
    'E-1 with no record of when counting began, views are not called complete');
  INSERT INTO public.offering_engagement_capture_config(capture_started_at) VALUES (pg_temp.t('3 days'));
  j := public.explorer_report_compute(7);
  PERFORM pg_temp.ok((j ->> 'viewsSince')::timestamptz = pg_temp.t('3 days') AND (j ->> 'viewsComplete')::boolean IS FALSE,
    'E-1 counting began inside the period: views are marked incomplete, with the start');
  UPDATE public.offering_engagement_capture_config SET capture_started_at = pg_temp.t('7 days');
  j := public.explorer_report_compute(7);
  PERFORM pg_temp.ok((j ->> 'viewsComplete')::boolean, 'E-1 counting began exactly at the period''s start: complete');
  UPDATE public.offering_engagement_capture_config SET capture_started_at = pg_temp.t('7 days') + interval '1 second';
  j := public.explorer_report_compute(7);
  PERFORM pg_temp.ok(NOT (j ->> 'viewsComplete')::boolean, 'E-1 one second later: incomplete');
END $cov$;

-------------------------------------------------------------------------------
DO $e3$
DECLARE j jsonb; v_bad integer; v_have integer; v_first text; v_second text; v_pos_first integer; v_pos_second integer;
BEGIN
  v_have := ((SELECT x.doc FROM r4912_now x) ->> 'eventCount')::integer;
  IF v_have > 498 THEN
    RAISE NOTICE 'SKIP: E-3 the shared database already holds % events with numbers', v_have;
    RETURN;
  END IF;
  PERFORM set_config('session_replication_role', 'replica', true);
  -- Two events tied on views at the top; the one with the HIGHER id has the
  -- ticket, so only the tickets tie-break (not the id) can put it first.
  IF pg_temp.u('tie1') > pg_temp.u('tie2') THEN v_first := 'tie1'; v_second := 'tie2';
  ELSE v_first := 'tie2'; v_second := 'tie1'; END IF;
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('tie1'), pg_temp.u('brand'), 'Tie 1', 'r4912-tie1', 'event', 'scheduled', 'public', 'UTC', 'NGN'),
         (pg_temp.u('tie2'), pg_temp.u('brand'), 'Tie 2', 'r4912-tie2', 'event', 'scheduled', 'public', 'UTC', 'NGN');
  INSERT INTO public.offering_engagement_daily(brand_id, entity_type, entity_id, day, source, page_views)
  VALUES (pg_temp.u('brand'), 'event', pg_temp.u('tie1'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 1000000),
         (pg_temp.u('brand'), 'event', pg_temp.u('tie2'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 1000000);
  INSERT INTO public.orders(id, event_id, buyer_email, buyer_name, buyer_phone_e164, payment_status, total_cents, currency)
  VALUES (pg_temp.u('o_tie'), pg_temp.u(v_first), 'tie@r4912-guest.com', 'Tie', '+447700900606', 'paid', 1000, 'NGN');
  PERFORM pg_temp.ticket('t_tie', 'o_tie', v_first, 'valid', pg_temp.t('1 day'));

  -- Bring the count of events with numbers to exactly 500.
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  SELECT pg_temp.u('bulk' || g), pg_temp.u('brand'), 'Bulk ' || g, 'r4912-bulk-' || g, 'event', 'scheduled', 'public', 'UTC', 'NGN'
    FROM generate_series(1, 500 - v_have - 2) g;
  INSERT INTO public.offering_engagement_daily(brand_id, entity_type, entity_id, day, source, page_views)
  SELECT pg_temp.u('brand'), 'event', pg_temp.u('bulk' || g), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 1000 + g
    FROM generate_series(1, 500 - v_have - 2) g;
  j := public.explorer_report_compute(7);
  PERFORM pg_temp.ok((j ->> 'eventCount')::integer = 500 AND jsonb_array_length(j -> 'events') = 500
    AND NOT (j ->> 'eventsTruncated')::boolean, 'E-3 exactly 500 events with numbers: all listed, not truncated');

  -- One more, with the fewest views of all.
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('extra'), pg_temp.u('brand'), 'Extra', 'r4912-extra', 'event', 'scheduled', 'public', 'UTC', 'NGN');
  INSERT INTO public.offering_engagement_daily(brand_id, entity_type, entity_id, day, source, page_views, app_impressions)
  VALUES (pg_temp.u('brand'), 'event', pg_temp.u('extra'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 0, 1);
  PERFORM set_config('session_replication_role', 'origin', true);
  j := public.explorer_report_compute(7);
  PERFORM pg_temp.ok((j ->> 'eventCount')::integer = 501 AND jsonb_array_length(j -> 'events') = 500
    AND (j ->> 'eventsTruncated')::boolean, 'E-3 501 events with numbers: 500 listed, and the answer says more had numbers');
  SELECT count(*) INTO v_bad
    FROM (SELECT (e ->> 'views')::bigint AS v, lag((e ->> 'views')::bigint) OVER (ORDER BY o) AS prev
            FROM jsonb_array_elements(j -> 'events') WITH ORDINALITY x(e, o)) q
   WHERE q.prev IS NOT NULL AND q.v > q.prev;
  PERFORM pg_temp.eq(v_bad, 0, 'E-3 events are listed most views first');
  SELECT o INTO v_pos_first FROM jsonb_array_elements(j -> 'events') WITH ORDINALITY x(e, o) WHERE e ->> 'eventId' = pg_temp.u(v_first)::text;
  SELECT o INTO v_pos_second FROM jsonb_array_elements(j -> 'events') WITH ORDINALITY x(e, o) WHERE e ->> 'eventId' = pg_temp.u(v_second)::text;
  PERFORM pg_temp.ok(v_pos_first = 1 AND v_pos_second = 2, 'E-3 equal views are ordered by tickets, then the rest: the tie with a ticket is first');
  PERFORM pg_temp.ok(pg_temp.ev(j, 'extra') IS NULL AND pg_temp.ev(j, 'ev2') IS NOT NULL AND pg_temp.ev(j, 'ev7') IS NOT NULL
    AND pg_temp.ev(j, 'ev8') IS NOT NULL AND pg_temp.ev(j, 'ev9') IS NOT NULL,
    'E-3 the one cut is the event with least to show (one impression); events with no views but RSVPs, a save, a ticket or more impressions stay');
END $e3$;

-------------------------------------------------------------------------------
DO $g$
DECLARE v text; r jsonb; v_today date := (now() AT TIME ZONE 'UTC')::date; v_at timestamptz;
BEGIN
  DELETE FROM public.explorer_report_snapshot;

  -- G-3: nothing stored yet.
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_explorer_report(7)::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:P0002:%no_snapshot%', 'G-3 no stored row is P0002 no_snapshot, never zeros (' || v || ')');

  -- G-3: the read returns exactly what is stored, and computes nothing.
  INSERT INTO public.explorer_report_snapshot(snapshot_date, period_days, payload, computed_at)
  VALUES (v_today - 1, 7, '{"sentinel":"yesterday"}', now() - interval '35 hours'),
         (v_today - 2, 7, '{"sentinel":"older"}', now() - interval '60 hours'),
         (v_today - 1, 30, '{"sentinel":"thirty"}', now() - interval '37 hours');
  r := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_explorer_report(7)::text')::jsonb;
  PERFORM pg_temp.ok(r -> 'data' = '{"sentinel":"yesterday"}'::jsonb, 'G-3 the read returns the stored row untouched (it computes nothing)');
  PERFORM pg_temp.ok((r ->> 'snapshotDate')::date = v_today - 1 AND (r ->> 'asOf')::timestamptz = now() - interval '35 hours'
    AND (r ->> 'periodDays')::integer = 7, 'G-3 ... with that row''s own date, time and period (the latest of two)');
  PERFORM pg_temp.eq((r ->> 'stale')::boolean, false, 'G-3 a row 35 hours old is not stale');
  r := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_explorer_report(30)::text')::jsonb;
  PERFORM pg_temp.ok(r -> 'data' = '{"sentinel":"thirty"}'::jsonb AND (r ->> 'stale')::boolean,
    'G-3 a row 37 hours old is returned and marked stale');
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_explorer_report(90)::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:P0002:%', 'G-3 a period with no row is no_snapshot even when other periods have rows (' || v || ')');

  -- G-4: the writer.
  DELETE FROM public.explorer_report_snapshot;
  v_at := now() - interval '1 day';
  INSERT INTO public.explorer_report_snapshot(snapshot_date, period_days, payload, computed_at)
  VALUES (v_today - 36, 7, '{"marker":"gone"}', v_at), (v_today - 35, 7, '{"marker":"kept"}', v_at),
         (v_today, 7, '{"marker":"stale"}', v_at);
  PERFORM pg_temp.eq(public.explorer_report_refresh(), 3, 'G-4 refresh writes three periods');
  PERFORM pg_temp.ok((SELECT NOT (s.payload ? 'marker') AND s.payload ? 'cities' AND s.computed_at > v_at + interval '23 hours'
                        FROM public.explorer_report_snapshot s WHERE s.snapshot_date = v_today AND s.period_days = 7),
    'G-4 a run replaces today''s row: its numbers and its time');
  PERFORM pg_temp.eq(public.explorer_report_refresh(), 3, 'G-4 a second run the same day is fine');
  PERFORM pg_temp.eq((SELECT array_agg(s.period_days::integer ORDER BY s.period_days) FROM public.explorer_report_snapshot s
                       WHERE s.snapshot_date = v_today), ARRAY[7, 30, 90], 'G-4 one row per period for today, not two');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.explorer_report_snapshot WHERE snapshot_date = v_today - 36)
    AND EXISTS (SELECT 1 FROM public.explorer_report_snapshot WHERE snapshot_date = v_today - 35),
    'G-4 rows older than 35 days are dropped; day 35 is kept');
  PERFORM pg_temp.eq((SELECT (s.payload ->> 'periodDays')::integer FROM public.explorer_report_snapshot s
                       WHERE s.snapshot_date = v_today AND s.period_days = 30), 30, 'G-4 each row holds its own period');
  PERFORM pg_temp.ok((SELECT ((s.payload ->> 'to')::timestamptz - (s.payload ->> 'from')::timestamptz) = interval '90 days'
                        FROM public.explorer_report_snapshot s WHERE s.snapshot_date = v_today AND s.period_days = 90),
    'G-4 the 90 day row spans 90 days');

  -- G-2: who may read.
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_explorer_report(7)::text');
  PERFORM pg_temp.ok(v NOT LIKE 'ERR:%', 'G-2 active staff are answered (' || left(v, 80) || ')');
  r := v::jsonb;
  PERFORM pg_temp.ok((r ->> 'periodDays')::integer = 7 AND (r ->> 'snapshotDate')::date = v_today AND NOT (r ->> 'stale')::boolean,
    'G-3 after a run the read returns today''s row, not stale');
  PERFORM pg_temp.eq(pg_temp.n(pg_temp.city(r -> 'data', 'Zedville4912'), 'signups'), 4::bigint,
    'G-2 staff see the stored numbers');
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_explorer_report()::text');
  PERFORM pg_temp.eq((v::jsonb ->> 'periodDays')::integer, 7, 'G-3 the default period is 7 days');
  v := pg_temp.call(pg_temp.u('plain'), 'authenticated', 'SELECT public.admin_explorer_report(7)::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:42501:%', 'G-2 a person who is not staff is refused (' || v || ')');
  v := pg_temp.call(pg_temp.u('gone'), 'authenticated', 'SELECT public.admin_explorer_report(7)::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:42501:%', 'G-2 a revoked staff member is refused (' || v || ')');
  v := pg_temp.call(NULL, 'anon', 'SELECT public.admin_explorer_report(7)::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:42501:%', 'G-2 anon is refused (' || v || ')');
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.explorer_report_refresh()::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:42501:%', 'G-2 staff cannot run the writer from the browser (' || v || ')');
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT count(*)::text FROM public.explorer_report_snapshot');
  PERFORM pg_temp.ok(v LIKE 'ERR:42501:%', 'G-2 staff cannot read the table directly (' || v || ')');

  -- G-3: the period.
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_explorer_report(8)::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:22023:%', 'G-3 8 days is refused (' || v || ')');
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_explorer_report(NULL)::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:22023:%', 'G-3 NULL days is refused (' || v || ')');
  v := pg_temp.call(pg_temp.u('plain'), 'authenticated', 'SELECT public.admin_explorer_report(8)::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:42501:%', 'G-3 the staff check comes before the period check (' || v || ')');
  BEGIN
    PERFORM public.explorer_report_compute(14);
    RAISE EXCEPTION 'FAIL: G-3 the computation accepted 14 days';
  EXCEPTION WHEN invalid_parameter_value THEN
    RAISE NOTICE 'PASS: G-3 the computation refuses a period it does not store';
  END;
END $g$;

-------------------------------------------------------------------------------
-- G-4: one period failing. The computation is swapped, inside this
-- transaction only, for one that fails for the periods named in a setting.
ALTER FUNCTION public.explorer_report_compute(integer) RENAME TO explorer_report_compute_real;
CREATE FUNCTION public.explorer_report_compute(p_days integer) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $swap$
BEGIN
  IF p_days::text = ANY (string_to_array(current_setting('r4912.fail', true), ',')) THEN
    -- A real runtime error (22012), not a RAISE: the writer must hold any error to its period.
    RETURN jsonb_build_object('n', 1 / (p_days - p_days));
  END IF;
  RETURN public.explorer_report_compute_real(p_days);
END $swap$;

DO $iso$
DECLARE v_today date := (now() AT TIME ZONE 'UTC')::date; v_before timestamptz;
BEGIN
  UPDATE public.explorer_report_snapshot SET payload = '{"marker":"last good"}', computed_at = now() - interval '2 hours'
   WHERE snapshot_date = v_today;
  v_before := clock_timestamp();
  PERFORM set_config('r4912.fail', '30', true);
  SET LOCAL client_min_messages = error;
  PERFORM pg_temp.eq(public.explorer_report_refresh(), 2, 'G-4 one period failing: the other two are written');
  PERFORM pg_temp.ok(
    (SELECT s.payload = '{"marker":"last good"}'::jsonb AND s.computed_at < v_before FROM public.explorer_report_snapshot s
      WHERE s.snapshot_date = v_today AND s.period_days = 30)
    AND (SELECT bool_and(s.payload ? 'cities' AND s.computed_at >= v_before) FROM public.explorer_report_snapshot s
          WHERE s.snapshot_date = v_today AND s.period_days IN (7, 90)),
    'G-4 ... the failed period keeps its last row and time; the others are fresh');
  PERFORM set_config('r4912.fail', '7,30,90', true);
  BEGIN
    PERFORM public.explorer_report_refresh();
    RAISE EXCEPTION 'FAIL: G-4 a run that wrote nothing reported success';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
    PERFORM pg_temp.ok(SQLERRM = 'explorer_report_refresh_failed', 'G-4 every period failing is an error, so the job shows as failed (' || SQLERRM || ')');
  END;
  RESET client_min_messages;

  -- One period at a time (what each daily job runs).
  PERFORM set_config('r4912.fail', '', true);
  UPDATE public.explorer_report_snapshot SET payload = '{"marker":"untouched"}' WHERE snapshot_date = v_today;
  PERFORM pg_temp.eq(public.explorer_report_refresh(30), 1, 'G-4 a single period can be written on its own');
  PERFORM pg_temp.eq((SELECT array_agg(s.period_days::integer ORDER BY s.period_days) FROM public.explorer_report_snapshot s
                       WHERE s.snapshot_date = v_today AND s.payload = '{"marker":"untouched"}'::jsonb), ARRAY[7, 90],
    'G-4 ... and only that period''s row changes');
  BEGIN
    PERFORM public.explorer_report_refresh(8);
    RAISE EXCEPTION 'FAIL: G-4 the writer accepted 8 days';
  EXCEPTION WHEN invalid_parameter_value THEN
    RAISE NOTICE 'PASS: G-4 the writer refuses a period it does not store';
  END;
END $iso$;

ROLLBACK;
