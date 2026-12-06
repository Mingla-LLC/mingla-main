-- issue #3281 3d (20290102003281): tester adversarial cases for each stop's address
-- choice. Runs on the fully replayed PG17 schema; reads run as the real anon or
-- authenticated role; everything rolls back.
--
-- Cases (each fails when the named line of the migration is reverted):
--   D-1  anon direct table read: only a public stop of a published, public experience,
--        even when the theme still says "show the address"; nothing from a private or
--        unpublished experience (revert: experience_stops_select_public to the theme rule)
--   D-2  signed-in callers: a buyer of another experience of the same brand, a refunded
--        buyer and a void-ticket holder read only the public row; a paying buyer reads
--        public and after_booking but never host_sends; a scanner reads all
--        (revert: the booked policy's host_sends exclusion, or the team policy)
--   D-3  a live edit from an older client that changes a public first stop's street
--        withholds it, and neither the stored venue line (anon-readable theme), the
--        page nor the brand card carries the new street
--        (revert: the street-change trigger)
--   D-4  the writers refuse 'PUBLIC', a JSON true and an unknown word; they take the
--        camelCase key; an empty string keeps the stored value
--   D-5  single location mode through a live edit: a later stop's own setting never
--        survives (revert: the single location block in the r3 helper)
--   D-6  restating "public" with a new street keeps it public and stores that street
--   D-7  an admin reorder that moves a withheld stop to the front re-stores the venue
--        line as the area line (revert: stop_order in the venue-line trigger)
--   D-8  host_sends stop on the public readers: no street, pin or map place id; the
--        place sheet and deck return the stop's own id; a 100 m deck probe around its
--        exact pin finds nothing
--   R-*  retest (rework): settings follow the stop's identity; see the R-* block
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 3d tester FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

CREATE FUNCTION pg_temp.raised(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;

CREATE FUNCTION pg_temp.act(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_uid IS NULL THEN '' ELSE
      json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
END $$;

-- The place names of event p_event's stops that p_uid (NULL: anon) reads directly.
CREATE FUNCTION pg_temp.rows_as(p_uid uuid, p_event uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.act(p_uid);
  IF p_uid IS NULL THEN SET LOCAL ROLE anon; ELSE SET LOCAL ROLE authenticated; END IF;
  SELECT COALESCE(string_agg(place_name, ',' ORDER BY stop_order), '') INTO v
    FROM public.experience_stops WHERE event_id = p_event;
  RESET ROLE;
  RETURN v;
END $$;

-- ---------------------------------------------------------------------------
-- Fixtures. Users: owner a1, scanner a2, buyer a3 (V), refunded buyer a4 (V),
-- buyer of W a5, void-ticket holder a6.
--   V: published, public; theme SHOWS the address (old rule would expose every
--      stop); stops v0 public, v1 after_booking, v2 host_sends
--   W: another published experience of the brand (a5's order)
--   P: private experience with a public stop; U: unpublished with a public stop
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_brand uuid := '32813d0f-0000-4000-8000-0000000000b1';
  u uuid;
  r record;
BEGIN
  FOREACH u IN ARRAY ARRAY[
    '32813d0f-0000-4000-8000-0000000000a1', '32813d0f-0000-4000-8000-0000000000a2',
    '32813d0f-0000-4000-8000-0000000000a3', '32813d0f-0000-4000-8000-0000000000a4',
    '32813d0f-0000-4000-8000-0000000000a5', '32813d0f-0000-4000-8000-0000000000a6']::uuid[] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, 'i3281dt-' || u || '@example.test');
    INSERT INTO public.profiles(id, email) VALUES (u, 'i3281dt-' || u || '@example.test') ON CONFLICT (id) DO NOTHING;
  END LOOP;
  INSERT INTO public.creator_accounts(id) VALUES ('32813d0f-0000-4000-8000-0000000000a1') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, country_code)
    VALUES (v_brand, '32813d0f-0000-4000-8000-0000000000a1', 'Tester stops', 'i3281dt-brand', 'USD', 'NZ');
  INSERT INTO public.admin_internal_brands(brand_id, is_internal, reason, marked_by)
    VALUES (v_brand, false, 'i3281dt fixture', '32813d0f-0000-4000-8000-0000000000a1');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
    VALUES (v_brand, '32813d0f-0000-4000-8000-0000000000a2', 'scanner', now());
  INSERT INTO public.place_pool(id, name, lat, lng) VALUES ('32813d0f-0000-4000-8000-0000000000c1', 'i3281dt place', -43.53, 172.63);
  INSERT INTO public.venue_listings(id, brand_id, slug, name, lat, lng, venue_category, claim_status, place_pool_id)
    VALUES ('32813d0f-0000-4000-8000-0000000000d1', v_brand, 'i3281dtvenue', 'i3281dt venue', -43.53, 172.63,
            'restaurant', 'verified', '32813d0f-0000-4000-8000-0000000000c1');

  FOR r IN SELECT * FROM (VALUES
      ('v', '32813d0f-0000-4000-8000-000000000e01'::uuid, 'public', true),
      ('w', '32813d0f-0000-4000-8000-000000000e02'::uuid, 'public', true),
      ('p', '32813d0f-0000-4000-8000-000000000e03'::uuid, 'private', true),
      ('u', '32813d0f-0000-4000-8000-000000000e04'::uuid, 'public', false)) AS t(k, id, vis, published) LOOP
    INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone,
        currency, published_at, experience_intents, theme)
      VALUES (r.id, v_brand, '32813d0f-0000-4000-8000-0000000000a1', 'Tester stops ' || r.k, 'i3281dt-' || r.k,
        'experience', CASE WHEN r.published THEN 'scheduled' ELSE 'draft' END, r.vis, 'UTC', 'USD',
        CASE WHEN r.published THEN now() END, ARRAY['group-fun'],
        jsonb_build_object('business_event', jsonb_build_object('hideAddressUntilTicket', false),
                           'experience_meta', jsonb_build_object('venue_text', 'Christchurch, NZ')));
    INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
      VALUES (r.id, now() + interval '2 days', now() + interval '2 days 3 hours', 'UTC', true);
    INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, is_unlimited, available_online, display_order)
      VALUES (r.id, 'Free', 0, 'USD', true, true, true, 0);
  END LOOP;

  INSERT INTO public.experience_stops(event_id, stop_order, place_id, place_name, address, city, country_code,
      lat, lng, image_urls, ai_description, address_visibility)
    VALUES
      ('32813d0f-0000-4000-8000-000000000e01', 0, 'gp-dt-v0', 'Square', '1 Cathedral Sq', 'Christchurch', 'NZ', -43.531, 172.637, ARRAY[]::text[], 'a', 'public'),
      ('32813d0f-0000-4000-8000-000000000e01', 1, 'gp-dt-v1', 'Cellar', '2 After Ave', 'Christchurch', 'NZ', -43.5412345, 172.6412345, ARRAY[]::text[], 'b', 'after_booking'),
      ('32813d0f-0000-4000-8000-000000000e01', 2, 'gp-dt-v2', 'Garden', '3 Secret Walk', 'Christchurch', 'NZ', -43.5523456, 172.6523456, ARRAY[]::text[], 'c', 'host_sends'),
      ('32813d0f-0000-4000-8000-000000000e02', 0, 'gp-dt-w0', 'Other', '4 Other Rd', 'Christchurch', 'NZ', -43.56, 172.66, ARRAY[]::text[], 'd', 'after_booking'),
      ('32813d0f-0000-4000-8000-000000000e03', 0, 'gp-dt-p0', 'Private', '5 Private Rd', 'Christchurch', 'NZ', -43.57, 172.67, ARRAY[]::text[], 'e', 'public'),
      ('32813d0f-0000-4000-8000-000000000e04', 0, 'gp-dt-u0', 'Draft', '6 Draft Rd', 'Christchurch', 'NZ', -43.58, 172.68, ARRAY[]::text[], 'f', 'public');

  FOR r IN SELECT * FROM (VALUES
      ('f01', 'e01', 'a3', 'paid', NULL::text, 'valid'),
      ('f02', 'e01', 'a4', 'refunded', NULL, 'refunded'),
      ('f03', 'e02', 'a5', 'paid', NULL, 'valid'),
      ('f04', 'e01', 'a3', 'paid', 'a6', 'void')) AS t(k, ev, buyer, status, holder, tstatus) LOOP
    INSERT INTO public.orders(id, event_id, buyer_user_id, payment_status, source)
      VALUES (('32813d0f-0000-4000-8000-000000000' || r.k)::uuid, ('32813d0f-0000-4000-8000-000000000' || r.ev)::uuid,
              ('32813d0f-0000-4000-8000-0000000000' || r.buyer)::uuid, r.status, 'manual_import');
    INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code, holder_user_id)
      SELECT ('32813d0f-0000-4000-8000-000000000' || r.k)::uuid, tt.event_id, tt.id, r.tstatus, 'i3281dt-qr-' || r.k,
             CASE WHEN r.holder IS NULL THEN NULL ELSE ('32813d0f-0000-4000-8000-0000000000' || r.holder)::uuid END
        FROM public.ticket_types tt WHERE tt.event_id = ('32813d0f-0000-4000-8000-000000000' || r.ev)::uuid;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- D-1 / D-2 direct table reads.
-- ---------------------------------------------------------------------------
SELECT pg_temp.ok(pg_temp.rows_as(NULL, '32813d0f-0000-4000-8000-000000000e01') = 'Square',
  'D-1 anon reads only the public stop, though the theme still says show the address, got '
  || pg_temp.rows_as(NULL, '32813d0f-0000-4000-8000-000000000e01'));
SELECT pg_temp.ok(pg_temp.rows_as(NULL, '32813d0f-0000-4000-8000-000000000e03') = ''
  AND pg_temp.rows_as(NULL, '32813d0f-0000-4000-8000-000000000e04') = '',
  'D-1 anon reads nothing of a private or unpublished experience, even a public stop');
SELECT pg_temp.ok(pg_temp.rows_as(w.uid, '32813d0f-0000-4000-8000-000000000e01') = w.expect,
  'D-2 ' || w.label || ' reads ' || w.expect || ', got ' || pg_temp.rows_as(w.uid, '32813d0f-0000-4000-8000-000000000e01'))
FROM (VALUES
  ('a buyer of another experience of the brand', '32813d0f-0000-4000-8000-0000000000a5'::uuid, 'Square'),
  ('a refunded buyer', '32813d0f-0000-4000-8000-0000000000a4', 'Square'),
  ('a void-ticket holder', '32813d0f-0000-4000-8000-0000000000a6', 'Square'),
  ('the paying buyer', '32813d0f-0000-4000-8000-0000000000a3', 'Square,Cellar'),
  ('a scanner on the team', '32813d0f-0000-4000-8000-0000000000a2', 'Square,Cellar,Garden')
) AS w(label, uid, expect);

-- ---------------------------------------------------------------------------
-- D-8 host_sends on the public readers.
-- ---------------------------------------------------------------------------
DO $readers$
DECLARE
  v_slug jsonb;
  v_place text;
  v_deck text;
  v_tight integer;
BEGIN
  PERFORM pg_temp.act(NULL);
  SET LOCAL ROLE anon;
  v_slug := public.pg_public_experience_by_slug('i3281dt-brand', 'i3281dt-v')::jsonb;
  SELECT string_agg(row_to_json(p)::text, ' ') INTO v_place
    FROM public.pg_brand_experiences_for_place('32813d0f-0000-4000-8000-0000000000c1') p
   WHERE p.experience_slug = 'i3281dt-v';
  RESET ROLE;
  PERFORM pg_temp.ok(v_slug#>>'{stops,2,address}' IS NULL AND v_slug#>>'{stops,2,lat}' IS NULL
    AND v_slug#>>'{stops,2,areaLine}' = 'Christchurch, NZ' AND v_slug#>>'{stops,2,addressVisibility}' = 'host_sends'
    AND v_slug#>>'{stops,0,address}' = '1 Cathedral Sq',
    'D-8 the page: host_sends has no street or pin but its area; the public stop keeps its street');
  PERFORM pg_temp.ok(v_place IS NOT NULL AND v_place NOT LIKE '%3 Secret Walk%' AND v_place NOT LIKE '%gp-dt-v2%'
    AND v_place NOT LIKE '%43.5523%' AND v_place NOT LIKE '%2 After Ave%' AND v_place LIKE '%1 Cathedral Sq%',
    'D-8 the place sheet: no withheld street, pin or map place id; the public street stays, got ' || COALESCE(v_place, 'NULL'));

  SET LOCAL ROLE service_role;
  SELECT string_agg(row_to_json(d)::text, ' ') INTO v_deck
    FROM public.pg_eligible_experiences_for_deck(-43.53, 172.63, 2000000, ARRAY['group-fun'], now(), ARRAY[]::uuid[], 50) d
   WHERE d.event_slug = 'i3281dt-v';
  SELECT count(*) INTO v_tight
    FROM public.pg_eligible_experiences_for_deck(-43.5523456, 172.6523456, 100, ARRAY['group-fun'], now(), ARRAY[]::uuid[], 50) d
   WHERE d.event_slug = 'i3281dt-v';
  RESET ROLE;
  PERFORM pg_temp.ok(v_deck IS NOT NULL AND v_deck NOT LIKE '%3 Secret Walk%' AND v_deck NOT LIKE '%gp-dt-v2%'
    AND v_deck NOT LIKE '%43.5523%' AND v_deck NOT LIKE '%172.6523%',
    'D-8 the deck: no host_sends street, pin or map place id');
  PERFORM pg_temp.ok(v_tight = 0, 'D-8 a 100 m deck probe around the host_sends pin finds nothing');
END
$readers$;

-- ---------------------------------------------------------------------------
-- D-3 .. D-7 writers, on a writer brand as in the #3281 1e suite.
-- ---------------------------------------------------------------------------
INSERT INTO auth.users(id) VALUES ('32813d0f-0000-4000-8000-0000000000a7');
INSERT INTO public.creator_accounts(id) VALUES ('32813d0f-0000-4000-8000-0000000000a7');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
  payment_country, paystack_subaccount_code)
VALUES ('32813d0f-0000-4000-8000-0000000000b2', '32813d0f-0000-4000-8000-0000000000a7',
  'Tester writer', 'i3281dt-writer', 'NGN', 'paystack', 'NG', 'ACCT_i3281dt');
UPDATE public.brand_team_members
   SET mingla_tos_version_accepted = '1.0', mingla_tos_accepted_at = now()
 WHERE brand_id = '32813d0f-0000-4000-8000-0000000000b2'
   AND user_id = '32813d0f-0000-4000-8000-0000000000a7';

-- Two stops; p_vis[i] is a jsonb value for the stop's key (NULL: no key); p_key picks
-- snake or camel case.
CREATE FUNCTION pg_temp.payload(p_title text, p_vis jsonb[], p_mode text DEFAULT 'per_stop',
                                p_street0 text DEFAULT '1 First Street, Ikeja', p_key text DEFAULT 'address_visibility')
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'title', p_title, 'description', 'Two good places.',
    'currency', 'NGN', 'is_free', true, 'pricing_mode', 'whole', 'whole_price_cents', 0,
    'location_mode', p_mode,
    'experience_intents', jsonb_build_array('group-fun'),
    'timezone', 'UTC', 'whenMode', 'single',
    'when', jsonb_build_object('date', to_char(now() + interval '10 days', 'YYYY-MM-DD'),
      'doorsOpen', '18:00', 'endsAt', '20:00'),
    'stops', jsonb_build_array(
      jsonb_build_object(
        'place_name', 'First', 'ai_description', 'The first stop',
        'address', p_street0, 'city', 'Lagos', 'country_code', 'ng',
        'place_id', 'i3281dt-w-1', 'lat', 6.5, 'lng', 3.4, 'stop_order', 0)
        || CASE WHEN p_vis[1] IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(p_key, p_vis[1]) END,
      jsonb_build_object(
        'place_name', 'Second', 'ai_description', 'The second stop',
        'address', '2 Second Road, Yaba', 'city', 'Lagos', 'country_code', 'ng',
        'place_id', 'i3281dt-w-2', 'lat', 6.51, 'lng', 3.41, 'stop_order', 1)
        || CASE WHEN p_vis[2] IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(p_key, p_vis[2]) END))
$$;

CREATE FUNCTION pg_temp.vis(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(address_visibility, ',' ORDER BY stop_order) FROM public.experience_stops WHERE event_id = p_event
$$;
CREATE FUNCTION pg_temp.venue(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT theme #>> '{experience_meta,venue_text}' FROM public.events WHERE id = p_event
$$;
-- The stored venue line as anon reads it through the table (PostgREST shape).
CREATE FUNCTION pg_temp.anon_venue(p_event uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.act(NULL);
  SET LOCAL ROLE anon;
  SELECT theme #>> '{experience_meta,venue_text}' INTO v FROM public.events WHERE id = p_event;
  RESET ROLE;
  RETURN v;
END $$;

DO $writers$
DECLARE
  v_owner uuid := '32813d0f-0000-4000-8000-0000000000a7';
  v_brand uuid := '32813d0f-0000-4000-8000-0000000000b2';
  v_a uuid;
  v_c uuid;
  v_res text;
  v_page text;
  v_card text;
  v_slug text;
BEGIN
  PERFORM pg_temp.act(v_owner);
  v_a := (public.biz_create_experience(v_brand,
           pg_temp.payload('Tester A', ARRAY['"public"', '"host_sends"']::jsonb[]), false)->'event'->>'id')::uuid;
  PERFORM public.biz_publish_experience(v_a, pg_temp.payload('Tester A', ARRAY['"public"', '"host_sends"']::jsonb[]), true);
  PERFORM pg_temp.ok(pg_temp.vis(v_a) = 'public,host_sends' AND pg_temp.anon_venue(v_a) = '1 First Street, Ikeja',
    'D-3 setup: a published experience with a public first stop shows its street, got '
    || COALESCE(pg_temp.vis(v_a), 'NULL') || ' / ' || COALESCE(pg_temp.anon_venue(v_a), 'NULL'));
  SELECT slug INTO v_slug FROM public.events WHERE id = v_a;

  -- D-3 an older client (no key) moves the first stop to a new street.
  PERFORM pg_temp.act(v_owner);
  PERFORM public.biz_update_live_experience(v_a,
    pg_temp.payload('Tester A', ARRAY[NULL, NULL]::jsonb[], 'per_stop', '77 New Street, Ikeja'), 'We moved the start');
  PERFORM pg_temp.act(NULL);
  SET LOCAL ROLE anon;
  v_page := public.pg_public_experience_by_slug('i3281dt-writer', v_slug)::text;
  SELECT string_agg(row_to_json(b)::text, ' ') INTO v_card FROM public.pg_public_experiences_by_brand('i3281dt-writer') b;
  RESET ROLE;
  PERFORM pg_temp.ok(pg_temp.vis(v_a) = 'after_booking,host_sends'
    AND pg_temp.anon_venue(v_a) = 'Lagos, NG'
    AND v_page NOT LIKE '%77 New Street%' AND v_card NOT LIKE '%77 New Street%',
    'D-3 a key-less street change withholds the first stop everywhere, got ' || COALESCE(pg_temp.vis(v_a), 'NULL')
    || ' / ' || COALESCE(pg_temp.anon_venue(v_a), 'NULL'));

  -- D-6 restating public with the new street makes it public again.
  PERFORM pg_temp.act(v_owner);
  PERFORM public.biz_update_live_experience(v_a,
    pg_temp.payload('Tester A', ARRAY['"public"', NULL]::jsonb[], 'per_stop', '77 New Street, Ikeja'), 'Show the new start');
  PERFORM pg_temp.ok(pg_temp.vis(v_a) = 'public,host_sends' AND pg_temp.anon_venue(v_a) = '77 New Street, Ikeja',
    'D-6 restating public shows the new street, got ' || COALESCE(pg_temp.vis(v_a), 'NULL'));

  -- D-4 refusals change nothing; camelCase is honoured; '' keeps the stored value.
  FOREACH v_res IN ARRAY ARRAY['"PUBLIC"', 'true', '"hidden"', '"public "'] LOOP
    PERFORM pg_temp.act(v_owner);
    PERFORM pg_temp.ok(
      pg_temp.raised(format('SELECT public.biz_update_live_experience(%L, pg_temp.payload(%L, ARRAY[%L, NULL]::jsonb[], %L, %L), %L)',
        v_a, 'Tester A', v_res, 'per_stop', '77 New Street, Ikeja', 'Trying a bad value')) LIKE '%stop_address_visibility_invalid%'
      AND pg_temp.vis(v_a) = 'public,host_sends',
      'D-4 the writer refuses ' || v_res || ' and keeps the stored settings');
  END LOOP;
  PERFORM pg_temp.act(v_owner);
  PERFORM public.biz_update_live_experience(v_a,
    pg_temp.payload('Tester A', ARRAY['""', '"after_booking"']::jsonb[], 'per_stop', '77 New Street, Ikeja', 'addressVisibility'),
    'Share the second after booking');
  PERFORM pg_temp.ok(pg_temp.vis(v_a) = 'public,after_booking',
    'D-4 the camelCase key is honoured and an empty value keeps the stored one, got ' || COALESCE(pg_temp.vis(v_a), 'NULL'));

  -- D-7 an admin-style reorder that puts the withheld stop first re-stores the line.
  UPDATE public.experience_stops SET stop_order = 9 WHERE event_id = v_a AND stop_order = 0;
  UPDATE public.experience_stops SET stop_order = 0 WHERE event_id = v_a AND stop_order = 1;
  UPDATE public.experience_stops SET stop_order = 1 WHERE event_id = v_a AND stop_order = 9;
  PERFORM pg_temp.ok(pg_temp.anon_venue(v_a) = 'Lagos, NG',
    'D-7 moving a withheld stop to the front re-stores the area line, got ' || COALESCE(pg_temp.anon_venue(v_a), 'NULL'));

  -- D-5 single location through a live edit: stop 2's own word never survives.
  PERFORM pg_temp.act(v_owner);
  v_c := (public.biz_create_experience(v_brand,
           pg_temp.payload('Tester C', ARRAY['"host_sends"', NULL]::jsonb[], 'single'), false)->'event'->>'id')::uuid;
  PERFORM public.biz_publish_experience(v_c, pg_temp.payload('Tester C', ARRAY['"host_sends"', NULL]::jsonb[], 'single'), true);
  PERFORM public.biz_update_live_experience(v_c,
    pg_temp.payload('Tester C', ARRAY[NULL, '"public"']::jsonb[], 'single'), 'One place for everything');
  PERFORM pg_temp.ok(pg_temp.vis(v_c) = 'host_sends,host_sends',
    'D-5 single location: a later stop cannot be public on its own, got ' || COALESCE(pg_temp.vis(v_c), 'NULL'));
END
$writers$;

-- ---------------------------------------------------------------------------
-- R-*: retest of the rework (stop settings follow the stop's identity).
--   R-1  a key-less swap that sends another experience's stop ids keeps each setting
--        with its own stop (revert: the snapshot trigger)
--   R-2  a remembered memory from an EARLIER statement of the same transaction is
--        never used: neither by the r3 helper (no stop changed) nor by the snapshot
--        trigger (stops swapped) (revert: either stamp check)
--   R-3  key-less inserts: a new street at a public stop's place is never public; a
--        new place at an "I'll send it" stop's street stays "I'll send it"
--        (revert: the unchanged-street rule for carrying "public")
--   R-4  the snapshot trigger is gated: an update that restates the same place and
--        street takes no snapshot (revert: its early return)
-- ---------------------------------------------------------------------------
INSERT INTO auth.users(id, email) VALUES
  ('32813d1f-0000-4000-8000-0000000000a1', 'i3281dr-owner@example.test'),
  ('32813d1f-0000-4000-8000-0000000000a2', 'i3281dr-guest@example.test');
INSERT INTO public.creator_accounts(id) VALUES ('32813d1f-0000-4000-8000-0000000000a1');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
  payment_country, paystack_subaccount_code)
VALUES ('32813d1f-0000-4000-8000-0000000000b1', '32813d1f-0000-4000-8000-0000000000a1',
  'Retest writer brand', 'i3281dr-writer', 'NGN', 'paystack', 'NG', 'ACCT_i3281dr');
UPDATE public.brand_team_members
   SET mingla_tos_version_accepted = '1.0', mingla_tos_accepted_at = now()
 WHERE brand_id = '32813d1f-0000-4000-8000-0000000000b1'
   AND user_id = '32813d1f-0000-4000-8000-0000000000a1';

-- One stop object: F (First), S (Second), N (new place at S's street), P (F's place,
-- new street). p_vis NULL: no key; p_id NULL: no id.
CREATE FUNCTION pg_temp.rst(p_code text, p_order integer, p_vis text DEFAULT NULL, p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_strip_nulls(
    CASE p_code
      WHEN 'F' THEN jsonb_build_object('place_name', 'First', 'address', '1 First Street, Ikeja',
                                       'place_id', 'i3281dr-1', 'lat', 6.5, 'lng', 3.4)
      WHEN 'S' THEN jsonb_build_object('place_name', 'Second', 'address', '2 Second Road, Yaba',
                                       'place_id', 'i3281dr-2', 'lat', 6.51, 'lng', 3.41)
      WHEN 'N' THEN jsonb_build_object('place_name', 'Next door', 'address', '2 Second Road, Yaba',
                                       'place_id', 'i3281dr-3', 'lat', 6.511, 'lng', 3.411)
      ELSE jsonb_build_object('place_name', 'First annex', 'address', '9 Annex Lane, Ikeja',
                              'place_id', 'i3281dr-1', 'lat', 6.501, 'lng', 3.401)
    END
    || jsonb_build_object('ai_description', 'A stop', 'city', 'Lagos', 'country_code', 'ng',
                          'stop_order', p_order, 'address_visibility', p_vis, 'id', p_id))
$$;

CREATE FUNCTION pg_temp.rpay(p_title text, p_stops jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'title', p_title, 'description', 'Two good places.',
    'currency', 'NGN', 'is_free', true, 'pricing_mode', 'whole', 'whole_price_cents', 0,
    'location_mode', 'per_stop', 'experience_intents', jsonb_build_array('group-fun'),
    'timezone', 'UTC', 'whenMode', 'single',
    'when', jsonb_build_object('date', to_char(now() + interval '10 days', 'YYYY-MM-DD'),
      'doorsOpen', '18:00', 'endsAt', '20:00'),
    'stops', p_stops)
$$;

CREATE FUNCTION pg_temp.rstreets(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(address || '=' || address_visibility, ',' ORDER BY stop_order)
    FROM public.experience_stops WHERE event_id = p_event
$$;

-- A published, booked experience: F after_booking, S host_sends.
CREATE FUNCTION pg_temp.rbooked(p_title text, p_order uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.act('32813d1f-0000-4000-8000-0000000000a1');
  v := (public.biz_create_experience('32813d1f-0000-4000-8000-0000000000b1',
          pg_temp.rpay(p_title, jsonb_build_array(pg_temp.rst('F', 0, 'after_booking'),
                                                  pg_temp.rst('S', 1, 'host_sends'))), false)->'event'->>'id')::uuid;
  PERFORM public.biz_publish_experience(v,
    pg_temp.rpay(p_title, jsonb_build_array(pg_temp.rst('F', 0, 'after_booking'),
                                            pg_temp.rst('S', 1, 'host_sends'))), true);
  INSERT INTO public.orders(id, event_id, buyer_user_id, payment_status, source)
    VALUES (p_order, v, '32813d1f-0000-4000-8000-0000000000a2', 'paid', 'manual_import');
  INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code)
    SELECT p_order, v, tt.id, 'valid', 'i3281dr-qr-' || p_order FROM public.ticket_types tt
     WHERE tt.event_id = v LIMIT 1;
  RETURN v;
END $$;

CREATE FUNCTION pg_temp.rguest_reads(p_event uuid, p_order uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.act('32813d1f-0000-4000-8000-0000000000a2');
  SET LOCAL ROLE authenticated;
  SELECT COALESCE(string_agg(address, '|' ORDER BY stop_order), '') INTO v
    FROM public.experience_stops WHERE event_id = p_event;
  RESET ROLE;
  RETURN v || ' / ' || public.issue_3281_booked_experience_stops(p_order)::text;
END $$;

CREATE TEMP TABLE r_ev(k text PRIMARY KEY, id uuid);
INSERT INTO r_ev VALUES
  ('r3', pg_temp.rbooked('Retest R3', '32813d1f-0000-4000-8000-000000000f03')),
  ('r4', pg_temp.rbooked('Retest R4', '32813d1f-0000-4000-8000-000000000f04')),
  ('r4b', pg_temp.rbooked('Retest R4b', '32813d1f-0000-4000-8000-000000000f05')),
  ('r5', pg_temp.rbooked('Retest R5', '32813d1f-0000-4000-8000-000000000f06'));

-- R-1 ids from another experience (R4's rows) are ignored.
SELECT pg_temp.act('32813d1f-0000-4000-8000-0000000000a1');
SELECT pg_temp.ok((public.biz_update_live_experience(e.id,
  pg_temp.rpay('Retest R3', jsonb_build_array(
    pg_temp.rst('S', 0, NULL, (SELECT s.id FROM public.experience_stops s, r_ev o
                                WHERE o.k = 'r4' AND s.event_id = o.id AND s.stop_order = 0)),
    pg_temp.rst('F', 1, NULL, (SELECT s.id FROM public.experience_stops s, r_ev o
                                WHERE o.k = 'r4' AND s.event_id = o.id AND s.stop_order = 1)))),
  'We swapped the two stops'))->>'ok' = 'true', 'R setup: the live edit is accepted')
FROM r_ev e WHERE e.k = 'r3';
SELECT pg_temp.ok(pg_temp.rstreets(id) = '2 Second Road, Yaba=host_sends,1 First Street, Ikeja=after_booking',
  'R-1 another experience''s stop ids are ignored, got ' || pg_temp.rstreets(id))
FROM r_ev WHERE k = 'r3';

-- R-2 a memory left by an earlier statement (here written by hand, stamped with that
-- statement) that says the "I'll send it" street is after_booking.
SELECT set_config('mingla.issue_3281_prev_stop_visibility', jsonb_build_object(
    'event_id', e.id, 'stamp', statement_timestamp(),
    'stops', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'p', s.place_id, 'a', s.address,
                                                  'v', 'after_booking') ORDER BY s.stop_order)
                FROM public.experience_stops s WHERE s.event_id = e.id))::text, true) IS NOT NULL
FROM r_ev e WHERE e.k = 'r4';
-- (a) nothing about the stops changes: the trigger is silent, the r3 helper reads it
SELECT pg_temp.act('32813d1f-0000-4000-8000-0000000000a1');
SELECT pg_temp.ok((public.biz_update_live_experience(e.id,
  pg_temp.rpay('Retest R4', jsonb_build_array(pg_temp.rst('F', 0), pg_temp.rst('S', 1))), 'Nothing about the stops changed'))->>'ok' = 'true', 'R setup: the live edit is accepted')
FROM r_ev e WHERE e.k = 'r4';
SELECT pg_temp.ok(pg_temp.rstreets(id) = '1 First Street, Ikeja=after_booking,2 Second Road, Yaba=host_sends',
  'R-2 the r3 helper never uses a memory from an earlier statement, got ' || pg_temp.rstreets(id))
FROM r_ev WHERE k = 'r4';
-- (b) the stops swap: the snapshot trigger must take a fresh memory
SELECT set_config('mingla.issue_3281_prev_stop_visibility', jsonb_build_object(
    'event_id', e.id, 'stamp', statement_timestamp(),
    'stops', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'p', s.place_id, 'a', s.address,
                                                  'v', 'after_booking') ORDER BY s.stop_order)
                FROM public.experience_stops s WHERE s.event_id = e.id))::text, true) IS NOT NULL
FROM r_ev e WHERE e.k = 'r4b';
SELECT pg_temp.act('32813d1f-0000-4000-8000-0000000000a1');
SELECT pg_temp.ok((public.biz_update_live_experience(e.id,
  pg_temp.rpay('Retest R4b', jsonb_build_array(pg_temp.rst('S', 0), pg_temp.rst('F', 1))), 'We swapped the two stops'))->>'ok' = 'true', 'R setup: the live edit is accepted')
FROM r_ev e WHERE e.k = 'r4b';
SELECT pg_temp.ok(pg_temp.rstreets(id) = '2 Second Road, Yaba=host_sends,1 First Street, Ikeja=after_booking',
  'R-2 the snapshot trigger never keeps a memory from an earlier statement, got ' || pg_temp.rstreets(id))
FROM r_ev WHERE k = 'r4b';

-- R-3 key-less inserts on a draft whose first stop is public.
SELECT pg_temp.act('32813d1f-0000-4000-8000-0000000000a1');
CREATE TEMP TABLE r_d AS
SELECT (public.biz_create_experience('32813d1f-0000-4000-8000-0000000000b1',
          pg_temp.rpay('Retest R5 draft', jsonb_build_array(pg_temp.rst('F', 0, 'public'),
                                                           pg_temp.rst('S', 1, 'host_sends'))), false)->'event'->>'id')::uuid AS id;
SELECT public.biz_publish_experience(id,
  pg_temp.rpay('Retest R5 draft', jsonb_build_array(pg_temp.rst('F', 0), pg_temp.rst('S', 1),
                                                   pg_temp.rst('P', 2), pg_temp.rst('N', 3))), false) IS NOT NULL
FROM r_d;
SELECT pg_temp.ok(pg_temp.rstreets(id) = '1 First Street, Ikeja=public,2 Second Road, Yaba=host_sends,'
    || '9 Annex Lane, Ikeja=after_booking,2 Second Road, Yaba=host_sends',
  'R-3 a new street at a public place is never public; a new place at an "I''ll send it" street keeps it, got '
  || pg_temp.rstreets(id))
FROM r_d;

-- R-4 a rewrite that restates the same place and street (and changes prices or names)
-- takes no snapshot.
SELECT set_config('mingla.issue_3281_prev_stop_visibility', '', true) IS NOT NULL;
UPDATE public.experience_stops
   SET address = address, place_id = place_id, price_cents = price_cents, place_name = place_name || ''
 WHERE event_id = (SELECT id FROM r_ev WHERE k = 'r5');
SELECT pg_temp.ok(current_setting('mingla.issue_3281_prev_stop_visibility', true) = '',
  'R-4 an update that changes neither place nor street takes no snapshot');

ROLLBACK;
