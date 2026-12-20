-- MINGLA-INVARIANT: I-4912-EXPLORER-REPORT-SNAPSHOT | issue #4912 | admin_explorer_report is staff only (is_admin_user) and returns only the latest stored explorer_report_snapshot row: it never reads an activity table, so it stays inside the 3 s Admin request limit (#4423). The numbers are computed nightly by explorer_report_refresh (service_role only) for real people (no staff, test or seed accounts), by the person's live city under check-launch-city's rule (point in bounds, nearest centre), and by event from first-party tables. The table holds aggregates only and no browser role can read it.
-- issue #4912 bundle B — Explorer numbers by city and by event
-- (20290309004912_issue_4912_city_event_report.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin.
-- Everything is rolled back. The database is shared with other suites, so the
-- fixture's own city and event rows are asserted exactly, and the shared
-- "elsewhere" / "unknown" buckets as a change from a reading taken before the
-- fixture is made.
--
--   G-1  objects: the read is SECURITY DEFINER with a pinned search_path,
--        executable by authenticated and not anon or PUBLIC; compute and
--        refresh by neither; no browser role can read the table; the read's
--        source names no activity table; the nightly job is scheduled
--   G-2  staff only: a non-staff person, a revoked staff member and anon get
--        42501; active staff are answered
--   G-3  p_days other than 7, 30, 90 (and NULL) is 22023; no stored row is
--        P0002; the read returns the latest day's row, not an older one
--   G-4  refresh writes one row per period, replaces them on a second run,
--        and drops rows older than 35 days (35 kept, 36 gone)
--   C-1  the person's city: chosen point with GPS off; approximate location
--        with GPS on (even when a chosen point exists); a chosen point when
--        there is no approximate one; overlapping bounds pick the nearest
--        centre; a point in a city that is not live is "elsewhere"; no
--        point is "unknown"
--   C-2  sign-ups, onboarded and activated count accounts made in the
--        period: the start is in, the end is out, older accounts are out
--   C-3  card views: seen_deck and saved, one per card (a curated swipe's
--        stop rows are left out), expands and rows with no person left out;
--        the start is in, the end is out
--   C-4  saves and savers from saved_card; RSVPs: going and not denied only;
--        tickets: paid orders, valid / used / transferred only, for the
--        holder, else the buyer
--   C-5  staff, test, seed and flagged-internal accounts count nowhere
--   C-6  a live city with nothing is listed with zeros; totals equal the
--        cities plus elsewhere plus unknown, for every number
--   C-7  the answer is the same under a non-UTC session time zone
--   E-1  event views sum every source and day in the period (first and last
--        day in, the days either side out), impressions apart; a venue row
--        with the same id is ignored; trips count
--   E-2  event saves, RSVPs (guests with no account included) and tickets;
--        a deleted event and an event with nothing are absent; the city is
--        the live city's name when one live city has it, else the event's
--        own text (two live cities with one name: the text)
--   E-3  501 events with numbers: 500 rows, eventsTruncated, most views first
--
-- Fails on revert: without the migration every block fails (the functions and
-- the table do not exist). With the staff check removed G-2 fails; with the
-- read computing live G-1 fails; with `stop_index IS NULL` removed C-3 fails;
-- with `status IN (...)` loosened to `<> 'void'` C-4 fails; with the nearest
-- centre order removed C-1 fails; with the entity_type filter removed E-1 fails.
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
         (pg_temp.u('d2'), 'r4912-d2', 'Dupe4912', 'Bland', -50.5, 10.5, -51.0, 10.0, -50.0, 11.0, true);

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
  PERFORM pg_temp.person('u1', 'u1@r4912-people.com', pg_temp.t('7 days'), true);   -- exactly the start: in
  PERFORM pg_temp.person('u2', 'u2@r4912-people.com', pg_temp.t('0 days'), true);   -- exactly the end: out
  PERFORM pg_temp.person('old', 'old@r4912-people.com', pg_temp.t('8 days'), true); -- before the period
  PERFORM pg_temp.person('test', 'tester@example.com', pg_temp.t('1 day'), true);   -- the test email rule
  PERFORM pg_temp.person('seed', 'seed@r4912-people.com', pg_temp.t('1 day'), true, true);
  PERFORM pg_temp.person('flag', 'flag@r4912-people.com', pg_temp.t('1 day'), true);
  INSERT INTO public.admin_internal_accounts(user_id, is_internal, reason, marked_by)
  VALUES (pg_temp.u('flag'), true, 'r4912 fixture', 'test');

  -- Where they are.
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng) VALUES
    (pg_temp.u('a1'), false, -59.9, 10.5),    -- chose a point in A, GPS off
    (pg_temp.u('a2'), true,  -58.7, 10.5),    -- a chosen point in B, but GPS on ...
    (pg_temp.u('o1'), false, -59.2, 10.5),    -- in both A and B; B's centre is nearer
    (pg_temp.u('c3'), true,  -58.7, 10.5),    -- GPS on, no approximate location: the chosen point, B
    (pg_temp.u('e1'), false, -56.5, 10.5),    -- in N, which is not live
    (pg_temp.u('old'), false, -59.9, 10.5),
    (pg_temp.u('test'), false, -59.9, 10.5),
    (pg_temp.u('seed'), false, -59.9, 10.5),
    (pg_temp.u('flag'), false, -59.9, 10.5);
  INSERT INTO public.user_map_settings(user_id, approximate_lat, approximate_lng)
  VALUES (pg_temp.u('a2'), -59.9, 10.2);      -- ... so the approximate location wins: A
  INSERT INTO public.person_journey(user_id, activated_at, activation_kind, updated_at)
  VALUES (pg_temp.u('a1'), pg_temp.t('12 hours'), 'save', now()),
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
         (pg_temp.u('ev5'), pg_temp.u('brand'), 'Trip 4912', 'r4912-ev5', 'trip', 'scheduled', 'public', 'UTC', 'NGN', 'dupe4912', NULL);

  -- Saves.
  PERFORM pg_temp.save('a1', pg_temp.u('ev1')::text, pg_temp.t('1 day'));
  PERFORM pg_temp.save('a1', 'r4912-place-x', pg_temp.t('2 days'));
  PERFORM pg_temp.save('a1', 'r4912-place-late', pg_temp.t('0 days'));          -- exactly the end: out
  PERFORM pg_temp.save('a2', pg_temp.u('ev1')::text, pg_temp.t('7 days'));      -- exactly the start: in
  PERFORM pg_temp.save('test', pg_temp.u('ev1')::text, pg_temp.t('1 day'));
  PERFORM pg_temp.save('seed', pg_temp.u('ev1')::text, pg_temp.t('1 day'));

  -- RSVPs.
  PERFORM pg_temp.rsvp('a1', 'ev2', 'going', 'approved', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('a2', 'ev2', 'going', 'pending', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('old', 'ev2', 'going', 'denied', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp(NULL, 'ev2', 'going', 'approved', pg_temp.t('1 day'));   -- a guest with no account
  PERFORM pg_temp.rsvp('a2', 'ev3', 'not_going', 'approved', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('old', 'ev3', 'waitlisted', 'approved', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('o1', 'ev3', 'maybe', 'approved', pg_temp.t('1 day'));
  PERFORM pg_temp.rsvp('c3', 'ev3', 'going', 'approved', pg_temp.t('0 days'));  -- exactly the end: out

  -- Tickets.
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone_e164, payment_status, total_cents, currency) VALUES
    (pg_temp.u('o_paid'), pg_temp.u('ev1'), pg_temp.u('a1'), 'a1@r4912-people.com', 'A One', '+447700900601', 'paid', 1000, 'NGN'),
    (pg_temp.u('o_pending'), pg_temp.u('ev1'), pg_temp.u('a1'), 'a1@r4912-people.com', 'A One', '+447700900601', 'pending', 1000, 'NGN'),
    (pg_temp.u('o_guest'), pg_temp.u('ev1'), NULL, 'guest@r4912-guest.com', 'Guest', '+447700900602', 'paid', 1000, 'NGN');
  PERFORM pg_temp.ticket('t_valid', 'o_paid', 'ev1', 'valid', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_used', 'o_paid', 'ev1', 'used', pg_temp.t('7 days'));          -- exactly the start: in
  PERFORM pg_temp.ticket('t_moved', 'o_paid', 'ev1', 'transferred', pg_temp.t('1 day'), 'o1'); -- o1 holds it
  PERFORM pg_temp.ticket('t_void', 'o_paid', 'ev1', 'void', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_refunded', 'o_paid', 'ev1', 'refunded', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_refunding', 'o_paid', 'ev1', 'refund_pending', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_late', 'o_paid', 'ev1', 'valid', pg_temp.t('0 days'));         -- exactly the end: out
  PERFORM pg_temp.ticket('t_unpaid', 'o_pending', 'ev1', 'valid', pg_temp.t('1 day'));
  PERFORM pg_temp.ticket('t_guest', 'o_guest', 'ev1', 'valid', pg_temp.t('1 day'));

  -- Event views (anonymous daily counts).
  INSERT INTO public.offering_engagement_daily(brand_id, entity_type, entity_id, day, source, page_views, app_opens, app_impressions)
  VALUES (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('7 days') AT TIME ZONE 'UTC')::date, 'mingla_app', 3, 2, 10),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('7 days') AT TIME ZONE 'UTC')::date, 'social', 4, 0, 0),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 1, 0, 0),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('0 days') AT TIME ZONE 'UTC')::date, 'social', 100, 100, 100),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev1'), (pg_temp.t('8 days') AT TIME ZONE 'UTC')::date, 'social', 100, 100, 100),
         (pg_temp.u('brand'), 'venue', pg_temp.u('ev2'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 50, 50, 50),
         (pg_temp.u('brand'), 'event', pg_temp.u('ev4'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', 9, 0, 0),
         (pg_temp.u('brand'), 'trip', pg_temp.u('ev5'), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'search', 7, 0, 0);

  PERFORM set_config('session_replication_role', 'origin', true);
END
$fixture$;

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
    AND NOT has_function_privilege('authenticated', 'public.explorer_report_refresh()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.explorer_report_refresh()', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.explorer_report_refresh()', 'EXECUTE'),
    'G-1 compute and refresh are closed to the browser; service_role may refresh');
  PERFORM pg_temp.ok(
    NOT has_table_privilege('authenticated', 'public.explorer_report_snapshot', 'SELECT')
    AND NOT has_table_privilege('anon', 'public.explorer_report_snapshot', 'SELECT')
    AND (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.explorer_report_snapshot'::regclass),
    'G-1 no browser role reads the snapshot table, and row security is on');
  PERFORM pg_temp.ok(f.prosrc !~* 'explorer_report_compute|engagement_metrics|saved_card|event_rsvps|tickets|profiles|offering_engagement',
    'G-1 the read computes nothing: it names no activity table and not the computation');
  PERFORM pg_temp.eq((SELECT j.schedule FROM cron.job j WHERE j.jobname = 'issue_4912_explorer_report_snapshot'),
    '35 0 * * *'::text, 'G-1 the nightly job is scheduled');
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
  PERFORM pg_temp.eq(pg_temp.n(a, 'signups'), 2::bigint, 'C-1 A: the GPS-off chosen point and the approximate location (a1, a2); old, test, seed and flagged people out');
  PERFORM pg_temp.eq(pg_temp.n(bb, 'signups'), 2::bigint, 'C-1 B: the overlap goes to the nearest centre (o1) and a chosen point stands in when there is no approximate one (c3)');
  PERFORM pg_temp.eq(pg_temp.n(j -> 'elsewhere', 'signups') - pg_temp.n(b -> 'elsewhere', 'signups'), 1::bigint,
    'C-1 a point in a city that is not live is elsewhere (e1)');
  PERFORM pg_temp.eq(pg_temp.n(j -> 'unknown', 'signups') - pg_temp.n(b -> 'unknown', 'signups'), 1::bigint,
    'C-2 no point is unknown; the account made exactly at the start is in (u1), the one at the end is out (u2)');
  PERFORM pg_temp.ok(pg_temp.city(j, 'Xcity4912') IS NULL, 'C-1 a city that is not live has no row');
  PERFORM pg_temp.eq(pg_temp.n(a, 'onboarded'), 1::bigint, 'C-2 A onboarded: a1 only');
  PERFORM pg_temp.eq(pg_temp.n(a, 'activated'), 1::bigint, 'C-2 A activated: a1; old is activated but is not a sign-up of the period');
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
  PERFORM pg_temp.eq(pg_temp.n(bb, 'rsvps'), 0::bigint, 'C-4 B RSVPs: a maybe and an end-edge going do not count');
  PERFORM pg_temp.eq(pg_temp.n(a, 'tickets'), 2::bigint,
    'C-4 A tickets: valid and used for the buyer; void, refunded, refund pending, unpaid and the end edge out');
  PERFORM pg_temp.eq(pg_temp.n(bb, 'tickets'), 1::bigint, 'C-4 B tickets: the transferred ticket counts once, for its holder');

  -- C-6: zeros and totals.
  PERFORM pg_temp.ok(q IS NOT NULL AND pg_temp.n(q, 'signups') = 0 AND pg_temp.n(q, 'cardViews') = 0
    AND pg_temp.n(q, 'saves') = 0 AND pg_temp.n(q, 'rsvps') = 0 AND pg_temp.n(q, 'tickets') = 0,
    'C-6 a live city with nothing is listed with zeros');
  PERFORM pg_temp.eq((SELECT count(*) FROM jsonb_array_elements(j -> 'cities') c WHERE c ->> 'city' = 'Dupe4912'), 2::bigint,
    'C-6 two live cities with one name each have their own row');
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
DECLARE v_utc jsonb := (SELECT x.doc FROM r4912_now x); v_akl jsonb;
BEGIN
  SET LOCAL TIME ZONE 'Pacific/Auckland';
  v_akl := public.explorer_report_compute(7);
  SET LOCAL TIME ZONE 'UTC';
  PERFORM pg_temp.ok((v_akl - 'from' - 'to') = (v_utc - 'from' - 'to')
    AND (v_akl ->> 'to')::timestamptz = (v_utc ->> 'to')::timestamptz,
    'C-7 the answer is the same under a non-UTC session time zone');
END $c7$;

-------------------------------------------------------------------------------
DO $e$
DECLARE
  j jsonb := (SELECT x.doc FROM r4912_now x);
  e1 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev1');
  e2 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev2');
  e5 jsonb := pg_temp.ev((SELECT x.doc FROM r4912_now x), 'ev5');
BEGIN
  PERFORM pg_temp.eq(pg_temp.n(e1, 'views'), 10::bigint,
    'E-1 views: two sources on the first day (3+2 and 4) and the last day (1); the day before and the day after out');
  PERFORM pg_temp.eq(pg_temp.n(e1, 'appImpressions'), 10::bigint, 'E-1 impressions are apart from views');
  PERFORM pg_temp.eq(pg_temp.n(e2, 'views'), 0::bigint, 'E-1 a venue row with the same id is not this event''s views');
  PERFORM pg_temp.eq(pg_temp.n(e5, 'views'), 7::bigint, 'E-1 a trip''s views count');
  PERFORM pg_temp.eq(pg_temp.n(e1, 'saves'), 2::bigint, 'E-2 event saves: a1 and a2; internal people out');
  PERFORM pg_temp.eq(pg_temp.n(e2, 'rsvps'), 3::bigint, 'E-2 event RSVPs: two people and one guest with no account; denied out');
  PERFORM pg_temp.eq(pg_temp.n(e1, 'tickets'), 4::bigint, 'E-2 event tickets: valid, used, transferred and the guest''s');
  PERFORM pg_temp.eq(e1 ->> 'city', 'Zedville4912', 'E-2 the event''s city text maps to the one live city of that name, whatever its case and spaces');
  PERFORM pg_temp.eq(e2 ->> 'city', 'Somewhere Else', 'E-2 a city that is not live keeps the event''s own text');
  PERFORM pg_temp.eq(e5 ->> 'city', 'dupe4912', 'E-2 a name two live cities share is not guessed: the event''s own text');
  PERFORM pg_temp.eq(e1 ->> 'brandName', 'Report Club 4912', 'E-2 the row names the host');
  PERFORM pg_temp.eq(e2 ->> 'eventType', 'rsvp', 'E-2 the row names the kind');
  PERFORM pg_temp.ok(pg_temp.ev(j, 'ev3') IS NULL, 'E-2 an event with nothing in the period is absent');
  PERFORM pg_temp.ok(pg_temp.ev(j, 'ev4') IS NULL, 'E-2 a deleted event is absent');
END $e$;

-------------------------------------------------------------------------------
DO $e3$
DECLARE j jsonb; v_bad integer;
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  SELECT pg_temp.u('bulk' || g), pg_temp.u('brand'), 'Bulk ' || g, 'r4912-bulk-' || g, 'event', 'scheduled', 'public', 'UTC', 'NGN'
    FROM generate_series(1, 501) g;
  INSERT INTO public.offering_engagement_daily(brand_id, entity_type, entity_id, day, source, page_views)
  SELECT pg_temp.u('brand'), 'event', pg_temp.u('bulk' || g), (pg_temp.t('1 day') AT TIME ZONE 'UTC')::date, 'social', g
    FROM generate_series(1, 501) g;
  PERFORM set_config('session_replication_role', 'origin', true);
  j := public.explorer_report_compute(7);
  PERFORM pg_temp.eq(jsonb_array_length(j -> 'events'), 500, 'E-3 at most 500 events are listed');
  PERFORM pg_temp.ok((j ->> 'eventsTruncated')::boolean AND (j ->> 'eventCount')::integer >= 504,
    'E-3 the answer says more events had numbers than it lists');
  SELECT count(*) INTO v_bad
    FROM (SELECT (e ->> 'views')::bigint AS v, lag((e ->> 'views')::bigint) OVER (ORDER BY o) AS prev
            FROM jsonb_array_elements(j -> 'events') WITH ORDINALITY x(e, o)) s
   WHERE s.prev IS NOT NULL AND s.v > s.prev;
  PERFORM pg_temp.eq(v_bad, 0, 'E-3 events are listed most views first');
  PERFORM pg_temp.ok(pg_temp.ev(j, 'bulk501') IS NOT NULL, 'E-3 the most viewed event is listed');
END $e3$;

-------------------------------------------------------------------------------
DO $g$
DECLARE v text; r jsonb; v_today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  DELETE FROM public.explorer_report_snapshot;

  -- G-3: nothing stored yet.
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_explorer_report(7)::text');
  PERFORM pg_temp.ok(v LIKE 'ERR:P0002:%no_snapshot%', 'G-3 no stored row is P0002 no_snapshot, never zeros (' || v || ')');

  -- G-4: the writer.
  INSERT INTO public.explorer_report_snapshot(snapshot_date, period_days, payload)
  VALUES (v_today - 36, 7, '{"marker":"gone"}'), (v_today - 35, 7, '{"marker":"kept"}'), (v_today - 1, 7, '{"marker":"yesterday"}');
  PERFORM pg_temp.eq(public.explorer_report_refresh(), 3, 'G-4 refresh writes three periods');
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
  PERFORM pg_temp.ok((r ->> 'periodDays')::integer = 7 AND (r ->> 'snapshotDate')::date = v_today
    AND r ? 'asOf' AND NOT ((r -> 'data') ? 'marker'),
    'G-3 the read returns the latest day''s row, not yesterday''s');
  PERFORM pg_temp.eq(pg_temp.n(pg_temp.city(r -> 'data', 'Zedville4912'), 'signups'), 2::bigint,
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

ROLLBACK;
