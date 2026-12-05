-- issue #3281 3d (20290102003281): each experience stop's address follows that stop's
-- own setting (address_visibility) on every read path. Runs on the fully replayed
-- PG17 schema; every read runs as the real caller role; everything rolls back.
--
-- MINGLA-INVARIANT: I-3281-STOP-ADDRESS-PER-STOP | issue #3281 | every experience-stop reader (public page, brand cards, place sheet, deck, links page, Discover, search facts, the stored venue line and the experience_stops table) follows each stop's own address_visibility: only a 'public' stop shows its street, exact pin and map place id to the public; booked guests read 'after_booking' rows too but never a 'host_sends' row; the brand team reads every row; the theme flag no longer decides (M-*, W-*, N-*, L-*, G-*)
--
-- Cases (each fails when its fix lines are reverted):
--   M-1  anon / signed-in stranger: no path carries a withheld stop's street, exact pin
--        or map place id; the public stop's street and pin are there (both directions)
--   M-2  booked buyer and ticket holder read the public and after-booking rows, never
--        the host_sends row (policy split)
--   M-3  the brand team reads every row
--   M-4  deck radius: 100 m around a withheld stop's pin finds nothing; around the
--        public stop's pin it finds the experience
--   M-5  links page: public first stop exact, withheld first stop coarse
--   M-6  Discover items: measured at the coarse point for a withheld stop
--   M-7  venue lines (page, brand card, stored theme) follow the first stop
--   M-8  search facts venue follows the first stop
--   W-*  writers: create / publish with and without the key, single location mode,
--        invalid value refused, live edit keeps / sets, street change and first-stop
--        flip keep the stored line in step
--   N-1  guest change notices: into / out of host_sends is material; public <->
--        after_booking is not
--   L-1  legacy mapping: after it, the per-stop rule equals the old theme rule
--   G-1  helpers are not callable by app clients
--   I-*  a writer that gets stops without the key keeps each setting with its stop's
--        identity (the stop id it sends, else its map place id, else its street),
--        never its position: an older client that swaps an after-booking and an "I'll
--        send it" stop on a booked live experience, a draft publish that swaps them, a
--        stop id match, and a key-less stop with no identity taking the most
--        restrictive setting in use, never "public" (revert: the identity block in the
--        r3 helper, or the snapshot trigger)
--   I-5  a direct street change on a public first stop re-stores the stored venue
--        line (revert: address in the venue-line trigger)
--   I-6  a key-less live edit that lists the same stop order twice (the writer rewrites
--        a row twice in one statement) never moves an "I'll send it" street to after
--        booking (revert: the snapshot trigger replacing a remembered stop)
--   I-7  stop ids that contradict the stops' places and streets never make a stop less
--        private than any stop it could be; an id that agrees is still honoured
--        (revert: the id-first match in the r3 helper)
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 3d FAIL: %', p_label; END IF;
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

-- ---------------------------------------------------------------------------
-- Fixtures (open ocean, far from any other supply):
--   X  theme hides the address; stops: x0 public, x1 after_booking, x2 host_sends
--   Y  theme SHOWS the address; its one stop is after_booking (per-stop wins)
--   Z  theme hides; its one stop is host_sends
-- Users: owner a1, team a2 (scanner), guest a3 (paid order on X), holder a4 (a
-- valid ticket on the guest's order), stranger a5 (a cancelled order on X).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_owner uuid := '32813d00-0000-4000-8000-0000000000a1';
  v_team uuid := '32813d00-0000-4000-8000-0000000000a2';
  v_guest uuid := '32813d00-0000-4000-8000-0000000000a3';
  v_holder uuid := '32813d00-0000-4000-8000-0000000000a4';
  v_stranger uuid := '32813d00-0000-4000-8000-0000000000a5';
  v_brand uuid := '32813d00-0000-4000-8000-0000000000b1';
  v_place uuid := '32813d00-0000-4000-8000-0000000000c1';
  v_order uuid := '32813d00-0000-4000-8000-0000000000f1';
  u uuid;
  r record;
BEGIN
  FOREACH u IN ARRAY ARRAY[v_owner, v_team, v_guest, v_holder, v_stranger] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, 'i3281d-' || u || '@example.test');
    INSERT INTO public.profiles(id, email) VALUES (u, 'i3281d-' || u || '@example.test') ON CONFLICT (id) DO NOTHING;
  END LOOP;
  INSERT INTO public.creator_accounts(id, created_at, updated_at) VALUES (v_owner, now(), now()) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, country_code, created_at, updated_at)
    VALUES (v_brand, v_owner, 'Stop choice brand', 'i3281d-brand', 'USD', 'NZ', now(), now());
  INSERT INTO public.admin_internal_brands(brand_id, is_internal, reason, marked_by)
    VALUES (v_brand, false, 'i3281d fixture', v_owner);
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
    VALUES (v_brand, v_team, 'scanner', now());
  INSERT INTO public.place_pool(id, name, lat, lng) VALUES (v_place, 'i3281d place', -40.749, 175.649);
  INSERT INTO public.venue_listings(id, brand_id, slug, name, lat, lng, venue_category, claim_status, place_pool_id)
    VALUES ('32813d00-0000-4000-8000-0000000000d1', v_brand, 'i3281dvenue', 'i3281d venue', -40.749, 175.649,
            'restaurant', 'verified', v_place);

  FOR r IN SELECT * FROM (VALUES
      ('x', '32813d00-0000-4000-8000-000000000e01'::uuid, true, 'Wellington'),
      ('y', '32813d00-0000-4000-8000-000000000e02'::uuid, false, 'Dunedin'),
      ('z', '32813d00-0000-4000-8000-000000000e03'::uuid, true, 'Auckland')
    ) AS t(k, id, hide, city)
  LOOP
    INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone,
        currency, published_at, experience_intents, theme, created_at, updated_at)
      VALUES (r.id, v_brand, v_owner, 'Stop choice ' || r.k, 'i3281d-' || r.k, 'experience', 'scheduled',
        'public', 'UTC', 'USD', now(), ARRAY['group-fun'],
        jsonb_build_object('business_event', jsonb_build_object('hideAddressUntilTicket', r.hide),
                           'experience_meta', jsonb_build_object('venue_text', 'stored before ' || r.k)),
        now(), now());
    INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
      VALUES (r.id, now() + interval '2 days', now() + interval '2 days 3 hours', 'UTC', true);
    INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, is_unlimited,
        available_online, display_order)
      VALUES (r.id, 'Free', 0, 'USD', true, true, true, 0);
  END LOOP;

  INSERT INTO public.experience_stops(event_id, stop_order, place_id, place_name, address, city, region,
      country_code, lat, lng, image_urls, ai_description)
    VALUES
      ('32813d00-0000-4000-8000-000000000e01', 0, 'gp-x0', 'Harbour steps', '1 Public Road', 'Wellington', NULL, 'nz',
       -40.749, 175.649, ARRAY[]::text[], 'Start'),
      ('32813d00-0000-4000-8000-000000000e01', 1, 'gp-x1', 'Back bar', '2 After Lane', 'Wellington', NULL, 'nz',
       -40.7612345, 175.6612345, ARRAY[]::text[], 'Then'),
      ('32813d00-0000-4000-8000-000000000e01', 2, 'gp-x2', 'Secret garden', '3 Secret Close', 'Wellington', NULL, 'nz',
       -40.7723456, 175.6723456, ARRAY[]::text[], 'End'),
      ('32813d00-0000-4000-8000-000000000e02', 0, 'gp-y0', 'Dunedin cellar', '4 Booked Way', 'Dunedin', NULL, 'NZ',
       -45.749, 170.649, ARRAY[]::text[], 'Only'),
      ('32813d00-0000-4000-8000-000000000e03', 0, 'gp-z0', 'Auckland quay', '5 Sent Street', 'Auckland', NULL, 'NZ',
       -35.749, 165.649, ARRAY[]::text[], 'Only');

  INSERT INTO public.orders(id, event_id, buyer_user_id, payment_status, source)
    VALUES (v_order, '32813d00-0000-4000-8000-000000000e01', v_guest, 'paid', 'manual_import');
  INSERT INTO public.orders(event_id, buyer_user_id, payment_status, source)
    VALUES ('32813d00-0000-4000-8000-000000000e01', v_stranger, 'cancelled', 'manual_import');
  INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code, holder_user_id)
    SELECT v_order, tt.event_id, tt.id, 'valid', 'i3281d-qr-holder', v_holder
      FROM public.ticket_types tt WHERE tt.event_id = '32813d00-0000-4000-8000-000000000e01';
END
$$;

-- Every new stop starts "Share after booking" (SC-1).
SELECT pg_temp.ok(
  (SELECT bool_and(address_visibility = 'after_booking') FROM public.experience_stops
    WHERE event_id::text LIKE '32813d00-%'),
  'SC-1 a new stop defaults to after_booking');
SELECT pg_temp.ok(
  pg_temp.raised($q$UPDATE public.experience_stops SET address_visibility = 'everyone'
                    WHERE place_id = 'gp-x0'$q$) LIKE '%experience_stops_address_visibility_check%',
  'SC-1 the CHECK refuses any other value');

-- The host's choices (a direct owner-level write; the trigger keeps venue_text in step).
UPDATE public.experience_stops SET address_visibility = 'public' WHERE place_id = 'gp-x0';
UPDATE public.experience_stops SET address_visibility = 'host_sends' WHERE place_id IN ('gp-x2', 'gp-z0');
SELECT public.issue_3281_backfill_experience_venue_text();

-- ---------------------------------------------------------------------------
-- Observe every path as each caller.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE obs(who text, path text, k text, payload text);
GRANT ALL ON obs TO anon, authenticated, service_role;

CREATE FUNCTION pg_temp.observe_deck(p_who text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO pg_temp.obs
    SELECT p_who, 'deck', replace(d.event_slug, 'i3281d-', ''), row_to_json(d)::text
      FROM public.pg_eligible_experiences_for_deck(-40.749, 175.649, 2000000, ARRAY['group-fun'],
             now(), ARRAY[]::uuid[], 50) d
     WHERE d.event_slug LIKE 'i3281d-%';
  -- 100 m around x1's exact pin (withheld) and around x0's exact pin (public).
  INSERT INTO pg_temp.obs
    SELECT p_who, 'deck_tight_x1', replace(d.event_slug, 'i3281d-', ''), d.event_id::text
      FROM public.pg_eligible_experiences_for_deck(-40.7612345, 175.6612345, 100, ARRAY['group-fun'],
             now(), ARRAY[]::uuid[], 50) d
     WHERE d.event_slug LIKE 'i3281d-%';
  INSERT INTO pg_temp.obs
    SELECT p_who, 'deck_tight_x0', replace(d.event_slug, 'i3281d-', ''), d.event_id::text
      FROM public.pg_eligible_experiences_for_deck(-40.749, 175.649, 100, ARRAY['group-fun'],
             now(), ARRAY[]::uuid[], 50) d
     WHERE d.event_slug LIKE 'i3281d-%';
END $$;

CREATE FUNCTION pg_temp.observe(p_who text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  k text;
BEGIN
  IF current_user <> 'anon' THEN
    PERFORM pg_temp.observe_deck(p_who);
  END IF;
  FOREACH k IN ARRAY ARRAY['x', 'y', 'z'] LOOP
    INSERT INTO pg_temp.obs
      SELECT p_who, 'table', k, COALESCE(json_agg(row_to_json(s) ORDER BY s.stop_order)::text, '[]')
        FROM public.experience_stops s
       WHERE s.event_id = (SELECT e.id FROM public.events e WHERE e.slug = 'i3281d-' || k);
    INSERT INTO pg_temp.obs
      SELECT p_who, 'theme', k, e.theme::text FROM public.events e WHERE e.slug = 'i3281d-' || k;
    INSERT INTO pg_temp.obs
      SELECT p_who, 'slug', k, public.pg_public_experience_by_slug('i3281d-brand', 'i3281d-' || k)::text;
  END LOOP;
  INSERT INTO pg_temp.obs
    SELECT p_who, 'brand', replace(b.experience_slug, 'i3281d-', ''), row_to_json(b)::text
      FROM public.pg_public_experiences_by_brand('i3281d-brand') b;
  INSERT INTO pg_temp.obs
    SELECT p_who, 'place', replace(p.experience_slug, 'i3281d-', ''), row_to_json(p)::text
      FROM public.pg_brand_experiences_for_place('32813d00-0000-4000-8000-0000000000c1') p;
  INSERT INTO pg_temp.obs
    SELECT p_who, 'links', replace(l.item_slug, 'i3281d-', ''), row_to_json(l)::text
      FROM public.links_page_week() l
     WHERE l.brand_slug = 'i3281d-brand';
END $$;

SELECT pg_temp.act(NULL);
SET LOCAL ROLE anon;
SELECT pg_temp.observe('anon');
RESET ROLE;

SET LOCAL ROLE service_role;
SELECT pg_temp.observe_deck('service');
-- Discover (the edge function calls these with the service role for anyone): 49.5 km
-- due south of a stop's exact pin is inside the 50 km radius of the pin and outside
-- it for the coarse point.
INSERT INTO obs
  SELECT 'service', 'items', w.k, public.discover_v2_items('experiences', ARRAY['i3281d-nowhere'],
           w.lat - 49.5 / 111.195, w.lng, 50, 'UTC', '{}'::jsonb, 0, 50)::text
    FROM (VALUES ('x', -40.749::float8, 175.649::float8),
                 ('y', -45.749::float8, 170.649::float8)) AS w(k, lat, lng);
INSERT INTO obs
  SELECT 'service', 'search', w.k,
         public.public_search_source_facts('/exp/i3281d-brand/i3281d-' || w.k, 'experience')::text
    FROM (VALUES ('x'), ('y'), ('z')) AS w(k);
RESET ROLE;

SELECT pg_temp.act('32813d00-0000-4000-8000-0000000000a5');
SET LOCAL ROLE authenticated;
SELECT pg_temp.observe('stranger');
RESET ROLE;
SELECT pg_temp.act('32813d00-0000-4000-8000-0000000000a3');
SET LOCAL ROLE authenticated;
SELECT pg_temp.observe('guest');
RESET ROLE;
SELECT pg_temp.act('32813d00-0000-4000-8000-0000000000a4');
SET LOCAL ROLE authenticated;
SELECT pg_temp.observe('holder');
RESET ROLE;
SELECT pg_temp.act('32813d00-0000-4000-8000-0000000000a2');
SET LOCAL ROLE authenticated;
SELECT pg_temp.observe('team');
RESET ROLE;
SELECT pg_temp.act(NULL);

-- A withheld stop leaks when a payload carries its street, any 3+ decimals of its
-- exact pin, or its map place id.
CREATE FUNCTION pg_temp.leaks(p text, p_except_after boolean DEFAULT false) RETURNS boolean
LANGUAGE sql AS $$
  SELECT (NOT p_except_after AND (p LIKE '%2 After Lane%' OR p LIKE '%40.7612%' OR p LIKE '%175.6612%'
                                  OR p LIKE '%gp-x1%'))
      OR p LIKE '%3 Secret Close%' OR p LIKE '%40.7723%' OR p LIKE '%175.6723%' OR p LIKE '%gp-x2%'
      OR p LIKE '%4 Booked Way%' OR p LIKE '%45.749%' OR p LIKE '%170.649%' OR p LIKE '%gp-y0%'
      OR p LIKE '%5 Sent Street%' OR p LIKE '%35.749%' OR p LIKE '%165.649%' OR p LIKE '%gp-z0%'
$$;

-- Non-vacuity: every public path returned the fixtures.
SELECT pg_temp.ok(
  (SELECT count(DISTINCT path) FROM obs WHERE who = 'anon' AND k = 'x'
     AND path IN ('table', 'theme', 'slug', 'brand', 'place', 'links')) = 6
  AND (SELECT count(DISTINCT k) FROM obs WHERE who = 'service' AND path = 'deck') = 3
  AND (SELECT count(DISTINCT k) FROM obs WHERE who = 'anon' AND path = 'slug' AND payload IS NOT NULL) = 3,
  'NON-VACUOUS anon reaches X through every public path; the deck returns all three');

-- M-1: anon and the stranger see no withheld stop detail anywhere.
SELECT pg_temp.ok(
  NOT EXISTS (SELECT 1 FROM obs WHERE who = w.who AND pg_temp.leaks(payload)
                AND path NOT IN ('deck_tight_x1', 'deck_tight_x0')),
  'M-1 ' || w.who || ': no path carries a withheld stop''s street, exact pin or place id; leaking: '
  || COALESCE((SELECT string_agg(path || '/' || k, ', ') FROM obs WHERE who = w.who
                 AND pg_temp.leaks(payload) AND path NOT IN ('deck_tight_x1', 'deck_tight_x0')), 'none'))
FROM (VALUES ('anon'), ('stranger'), ('service')) AS w(who);

SELECT pg_temp.ok(
  (SELECT payload LIKE '%1 Public Road%' AND payload LIKE '%-40.749%' AND payload LIKE '%175.649%'
     FROM obs WHERE who = 'anon' AND path = 'slug' AND k = 'x')
  AND (SELECT payload LIKE '%1 Public Road%' FROM obs WHERE who = 'anon' AND path = 'table' AND k = 'x')
  AND (SELECT payload LIKE '%1 Public Road%' AND payload LIKE '%gp-x0%'
         FROM obs WHERE who = 'anon' AND path = 'place' AND k = 'x')
  AND (SELECT payload LIKE '%1 Public Road%' AND payload LIKE '%gp-x0%' AND payload LIKE '%-40.749%'
         FROM obs WHERE who = 'service' AND path = 'deck' AND k = 'x'),
  'M-1 the public stop keeps its street, exact pin and place id (page, table, place sheet, deck)');

SELECT pg_temp.ok(
  (SELECT json_array_length((payload::json)->'stops') = 3
          AND ((payload::json)->'stops'->0->>'addressVisibility') = 'public'
          AND ((payload::json)->'stops'->1->>'addressVisibility') = 'after_booking'
          AND ((payload::json)->'stops'->2->>'addressVisibility') = 'host_sends'
          AND ((payload::json)->'stops'->1->>'areaLine') = 'Wellington, NZ'
          AND ((payload::json)->'stops'->1->>'address') IS NULL
          AND ((payload::json)->'stops'->2->>'lat') IS NULL
     FROM obs WHERE who = 'anon' AND path = 'slug' AND k = 'x'),
  'M-1 the page says each stop''s setting and area line; withheld stops have no street or pin');

SELECT pg_temp.ok(
  (SELECT (SELECT count(*) FROM json_array_elements(o.payload::json))
     FROM obs o WHERE o.who = w.who AND o.path = 'table' AND o.k = 'x') = 1,
  'M-1 ' || w.who || ' reads only the public stop row directly')
FROM (VALUES ('anon'), ('stranger')) AS w(who);

-- M-2: the booked buyer and the ticket holder.
SELECT pg_temp.ok(
  (SELECT payload LIKE '%2 After Lane%' AND payload NOT LIKE '%3 Secret Close%'
          AND (SELECT count(*) FROM json_array_elements(payload::json)) = 2
     FROM obs WHERE who = w.who AND path = 'table' AND k = 'x')
  AND NOT EXISTS (SELECT 1 FROM obs WHERE who = w.who AND pg_temp.leaks(payload, true)
                    AND path NOT IN ('deck_tight_x1', 'deck_tight_x0')),
  'M-2 ' || w.who || ' reads the after-booking row but never the host_sends row')
FROM (VALUES ('guest'), ('holder')) AS w(who);

-- M-3: the brand team reads every row.
SELECT pg_temp.ok(
  (SELECT payload LIKE '%3 Secret Close%' AND (SELECT count(*) FROM json_array_elements(payload::json)) = 3
     FROM obs WHERE who = 'team' AND path = 'table' AND k = 'x'),
  'M-3 the brand team reads every stop row');

-- M-4: radius probes.
SELECT pg_temp.ok(
  NOT EXISTS (SELECT 1 FROM obs WHERE path = 'deck_tight_x1' AND k = 'x')
  AND EXISTS (SELECT 1 FROM obs WHERE who = 'service' AND path = 'deck_tight_x0' AND k = 'x'),
  'M-4 a 100 m deck search finds X at its public stop, never at a withheld stop''s pin');

-- M-5: links page.
SELECT pg_temp.ok(
  (SELECT (payload::json->>'lat')::numeric = -40.749 FROM obs WHERE who = 'anon' AND path = 'links' AND k = 'x')
  AND (SELECT (payload::json->>'lat')::numeric = -45.7 FROM obs WHERE who = 'anon' AND path = 'links' AND k = 'y'),
  'M-5 links page: exact for a public first stop, coarse for a withheld one');

-- M-6: Discover items.
SELECT pg_temp.ok(
  (SELECT payload LIKE '%32813d00-0000-4000-8000-000000000e01%' FROM obs WHERE path = 'items' AND k = 'x')
  AND (SELECT payload NOT LIKE '%32813d00-0000-4000-8000-000000000e02%' FROM obs WHERE path = 'items' AND k = 'y'),
  'M-6 Discover finds X 49.5 km from its public pin, and not Y 49.5 km from its withheld pin');

-- M-7: venue lines.
SELECT pg_temp.ok(
  (SELECT payload::json->>'venueText' FROM obs WHERE who = 'anon' AND path = 'slug' AND k = 'x') = '1 Public Road'
  AND (SELECT payload::json->>'venueText' FROM obs WHERE who = 'anon' AND path = 'slug' AND k = 'y') = 'Dunedin, NZ'
  AND (SELECT payload::json->>'venue_text' FROM obs WHERE who = 'anon' AND path = 'brand' AND k = 'z') = 'Auckland, NZ'
  AND (SELECT (payload::jsonb)#>>'{experience_meta,venue_text}' FROM obs WHERE who = 'anon' AND path = 'theme' AND k = 'x') = '1 Public Road'
  AND (SELECT (payload::jsonb)#>>'{experience_meta,venue_text}' FROM obs WHERE who = 'anon' AND path = 'theme' AND k = 'y') = 'Dunedin, NZ',
  'M-7 the venue line follows the first stop (page, brand card, stored theme)');

-- M-8: search facts.
SELECT pg_temp.ok(
  (SELECT payload::jsonb#>>'{facts,venue}' FROM obs WHERE path = 'search' AND k = 'x') = '1 Public Road'
  AND (SELECT payload::jsonb#>>'{facts,venue}' FROM obs WHERE path = 'search' AND k = 'y') = 'Dunedin, NZ'
  AND (SELECT payload::jsonb#>>'{facts,venue}' FROM obs WHERE path = 'search' AND k = 'z') = 'Auckland, NZ',
  'M-8 the search venue follows the first stop');

-- ---------------------------------------------------------------------------
-- W-*: the writers. A host on its own brand, as in the #3281 1e suite.
-- ---------------------------------------------------------------------------
INSERT INTO auth.users(id) VALUES ('32813d00-0000-4000-8000-0000000000a6');
INSERT INTO public.creator_accounts(id) VALUES ('32813d00-0000-4000-8000-0000000000a6');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
  payment_country, paystack_subaccount_code)
VALUES ('32813d00-0000-4000-8000-0000000000b2', '32813d00-0000-4000-8000-0000000000a6',
  'Stop writer brand', 'i3281d-writer', 'NGN', 'paystack', 'NG', 'ACCT_i3281d');
UPDATE public.brand_team_members
   SET mingla_tos_version_accepted = '1.0', mingla_tos_accepted_at = now()
 WHERE brand_id = '32813d00-0000-4000-8000-0000000000b2'
   AND user_id = '32813d00-0000-4000-8000-0000000000a6';

-- A free two-stop experience; p_vis is a per-stop array of settings (NULL: no key).
CREATE FUNCTION pg_temp.payload(p_title text, p_vis text[], p_mode text DEFAULT 'per_stop',
                                p_street0 text DEFAULT '1 First Street, Ikeja')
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
      jsonb_strip_nulls(jsonb_build_object(
        'place_name', 'First', 'ai_description', 'The first stop',
        'address', p_street0, 'city', 'Lagos', 'country_code', 'ng',
        'place_id', 'i3281d-w-1', 'lat', 6.5, 'lng', 3.4, 'stop_order', 0,
        'address_visibility', p_vis[1])),
      jsonb_strip_nulls(jsonb_build_object(
        'place_name', 'Second', 'ai_description', 'The second stop',
        'address', '2 Second Road, Yaba', 'city', 'Lagos', 'country_code', 'ng',
        'place_id', 'i3281d-w-2', 'lat', 6.51, 'lng', 3.41, 'stop_order', 1,
        'address_visibility', p_vis[2]))))
$$;

CREATE FUNCTION pg_temp.create(p_title text, p_vis text[], p_mode text DEFAULT 'per_stop') RETURNS uuid
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.act('32813d00-0000-4000-8000-0000000000a6');
  RETURN (public.biz_create_experience('32813d00-0000-4000-8000-0000000000b2',
    pg_temp.payload(p_title, p_vis, p_mode), false)->'event'->>'id')::uuid;
END $$;

CREATE FUNCTION pg_temp.vis(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(address_visibility, ',' ORDER BY stop_order) FROM public.experience_stops WHERE event_id = p_event
$$;
CREATE FUNCTION pg_temp.venue(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT theme #>> '{experience_meta,venue_text}' FROM public.events WHERE id = p_event
$$;

DO $writers$
DECLARE
  v_a uuid;
  v_b uuid;
  v_c uuid;
  v_res text;
BEGIN
  -- W-1 create with the key.
  v_a := pg_temp.create('Writer A', ARRAY['public', 'host_sends']);
  PERFORM pg_temp.ok(pg_temp.vis(v_a) = 'public,host_sends',
    'W-1 create stores each stop''s setting, got ' || COALESCE(pg_temp.vis(v_a), 'NULL'));
  PERFORM pg_temp.ok(pg_temp.venue(v_a) = '1 First Street, Ikeja',
    'W-1 a public first stop stores its street as the venue line, got ' || COALESCE(pg_temp.venue(v_a), 'NULL'));

  -- W-2 an invalid value is refused.
  v_res := pg_temp.raised($q$SELECT pg_temp.create('Writer bad', ARRAY['everyone', NULL])$q$);
  PERFORM pg_temp.ok(v_res LIKE '%stop_address_visibility_invalid%',
    'W-2 an invalid setting is refused, got ' || COALESCE(v_res, 'accepted'));

  -- W-3 create without the key: Share after booking, area line stored.
  v_b := pg_temp.create('Writer B', ARRAY[NULL, NULL]::text[]);
  PERFORM pg_temp.ok(pg_temp.vis(v_b) = 'after_booking,after_booking' AND pg_temp.venue(v_b) = 'Lagos, NG',
    'W-3 a stop without the key is after_booking and stores the area line, got '
    || COALESCE(pg_temp.vis(v_b), 'NULL') || ' / ' || COALESCE(pg_temp.venue(v_b), 'NULL'));

  -- W-4 a draft publish from a payload without the key keeps the stored settings.
  PERFORM pg_temp.act('32813d00-0000-4000-8000-0000000000a6');
  PERFORM public.biz_publish_experience(v_a, pg_temp.payload('Writer A', ARRAY[NULL, NULL]::text[]), false);
  PERFORM pg_temp.ok(pg_temp.vis(v_a) = 'public,host_sends' AND pg_temp.venue(v_a) = '1 First Street, Ikeja',
    'W-4 a key-less draft save keeps each stop''s setting, got ' || COALESCE(pg_temp.vis(v_a), 'NULL'));

  -- W-5 ... but a key-less save that changes the public stop's street withholds it.
  PERFORM public.biz_publish_experience(v_a,
    pg_temp.payload('Writer A', ARRAY[NULL, NULL]::text[], 'per_stop', '9 New Street, Ikeja'), false);
  PERFORM pg_temp.ok(pg_temp.vis(v_a) = 'after_booking,host_sends' AND pg_temp.venue(v_a) = 'Lagos, NG',
    'W-5 a new street is never made public by a key-less save, got ' || COALESCE(pg_temp.vis(v_a), 'NULL')
    || ' / ' || COALESCE(pg_temp.venue(v_a), 'NULL'));

  -- W-5b the key sets it again, and publishing keeps it.
  PERFORM public.biz_publish_experience(v_a,
    pg_temp.payload('Writer A', ARRAY['public', 'host_sends'], 'per_stop', '9 New Street, Ikeja'), true);
  PERFORM pg_temp.ok(pg_temp.vis(v_a) = 'public,host_sends' AND pg_temp.venue(v_a) = '9 New Street, Ikeja',
    'W-5b the key sets the setting on publish, got ' || COALESCE(pg_temp.vis(v_a), 'NULL'));

  -- W-6 single location: every stop takes stop 1's setting.
  v_c := pg_temp.create('Writer C', ARRAY['host_sends', 'public'], 'single');
  PERFORM pg_temp.ok(pg_temp.vis(v_c) = 'host_sends,host_sends',
    'W-6 single location mode: every stop follows stop 1, got ' || COALESCE(pg_temp.vis(v_c), 'NULL'));

  -- W-7 a live edit without the key keeps the stored settings; with it, sets them.
  PERFORM pg_temp.act('32813d00-0000-4000-8000-0000000000a6');
  v_res := pg_temp.raised(format($q$SELECT public.biz_update_live_experience(%L,
    pg_temp.payload('Writer A', ARRAY[NULL, NULL]::text[], 'per_stop', '9 New Street, Ikeja'), 'A new description for guests')$q$, v_a));
  PERFORM pg_temp.ok(v_res IS NULL AND pg_temp.vis(v_a) = 'public,host_sends',
    'W-7 a key-less live edit keeps each stop''s setting, got ' || COALESCE(v_res, pg_temp.vis(v_a)));
  v_res := pg_temp.raised(format($q$SELECT public.biz_update_live_experience(%L,
    pg_temp.payload('Writer A', ARRAY['after_booking', 'public'], 'per_stop', '9 New Street, Ikeja'), 'Changing who sees addresses')$q$, v_a));
  PERFORM pg_temp.ok(v_res IS NULL AND pg_temp.vis(v_a) = 'after_booking,public' AND pg_temp.venue(v_a) = 'Lagos, NG',
    'W-7 a live edit with the key sets it and re-stores the venue line, got '
    || COALESCE(v_res, pg_temp.vis(v_a) || ' / ' || pg_temp.venue(v_a)));

  -- W-8 a direct write: changing a public stop's street withholds it; flipping the
  -- first stop re-stores the venue line.
  UPDATE public.experience_stops SET address = '10 Moved Street' WHERE event_id = v_a AND stop_order = 1;
  PERFORM pg_temp.ok(pg_temp.vis(v_a) = 'after_booking,after_booking',
    'W-8 a public stop whose street changes without its setting is withheld, got ' || pg_temp.vis(v_a));
  UPDATE public.experience_stops SET address_visibility = 'public' WHERE event_id = v_a AND stop_order = 0;
  PERFORM pg_temp.ok(pg_temp.venue(v_a) = '9 New Street, Ikeja',
    'W-8 flipping the first stop to public re-stores the street, got ' || COALESCE(pg_temp.venue(v_a), 'NULL'));
  UPDATE public.experience_stops SET address_visibility = 'after_booking' WHERE event_id = v_a AND stop_order = 0;
  PERFORM pg_temp.ok(pg_temp.venue(v_a) = 'Lagos, NG',
    'W-8 flipping it back re-stores the area line, got ' || COALESCE(pg_temp.venue(v_a), 'NULL'));
END
$writers$;

-- ---------------------------------------------------------------------------
-- A-1: Ari. The create payload carries each stop's choice through to the writer;
-- the read-back Ari edits from says it, so an unrelated edit keeps it (F-E).
-- ---------------------------------------------------------------------------
DO $ari$
DECLARE
  v jsonb;
  v_event uuid := (SELECT id FROM public.events WHERE title = 'Writer A' AND brand_id = '32813d00-0000-4000-8000-0000000000b2');
BEGIN
  v := public.issue_1973_agent_experience_payload(
    '{"title":"Ari","stops":[{"name":"A","address_visibility":"host_sends"},{"name":"B"}]}'::jsonb);
  PERFORM pg_temp.ok(v->'stops'->0->>'address_visibility' = 'host_sends'
    AND v->'stops'->1->'address_visibility' = 'null'::jsonb,
    'A-1 Ari''s create payload carries a stop''s choice, and none when not given');
  PERFORM pg_temp.act('32813d00-0000-4000-8000-0000000000a6');
  v := public.issue_1973_current_experience_payload(v_event);
  PERFORM pg_temp.ok(
    (SELECT string_agg(s->>'address_visibility', ',' ORDER BY (s->>'stop_order')::int)
       FROM jsonb_array_elements(v->'stops') s) = pg_temp.vis(v_event),
    'A-1 the read-back Ari edits from says each stop''s choice, got ' || COALESCE(v->>'stops', 'NULL'));
END
$ari$;

-- ---------------------------------------------------------------------------
-- N-1: the guest change notice fingerprint (#3827).
-- ---------------------------------------------------------------------------
DO $notice$
DECLARE
  v_x uuid := '32813d00-0000-4000-8000-000000000e01';
  v_before jsonb;
  v_after jsonb;
BEGIN
  v_before := public.business_event_notice_snapshot(v_x);
  UPDATE public.experience_stops SET address_visibility = 'after_booking' WHERE place_id = 'gp-x0';
  v_after := public.business_event_notice_snapshot(v_x);
  PERFORM pg_temp.ok(v_before->>'route_fp' = v_after->>'route_fp',
    'N-1 public <-> after_booking is not a material change');
  UPDATE public.experience_stops SET address_visibility = 'host_sends' WHERE place_id = 'gp-x1';
  PERFORM pg_temp.ok(public.business_event_notice_snapshot(v_x)->>'route_fp' <> v_after->>'route_fp',
    'N-1 moving a stop into I''ll send it changes the route fingerprint');
  UPDATE public.experience_stops SET address_visibility = 'after_booking' WHERE place_id = 'gp-x1';
  PERFORM pg_temp.ok(public.business_event_notice_snapshot(v_x)->>'route_fp' = v_after->>'route_fp',
    'N-1 moving it back restores the fingerprint');
END
$notice$;

-- ---------------------------------------------------------------------------
-- L-1: legacy mapping. Stops created before 20290102003281 ran its mapping; this
-- re-runs the same statement over legacy-shaped rows and proves the per-stop rule
-- then equals the old theme rule for each of them (hidden, legacy-absent, visible),
-- so every reader (proved per stop above) shows guests what it showed before.
-- ---------------------------------------------------------------------------
DO $legacy$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('l1', '32813d00-0000-4000-8000-000000000e11'::uuid,
        jsonb_build_object('business_event', jsonb_build_object('hideAddressUntilTicket', true))),
      ('l2', '32813d00-0000-4000-8000-000000000e12'::uuid, '{}'::jsonb),
      ('l3', '32813d00-0000-4000-8000-000000000e13'::uuid,
        jsonb_build_object('business_event', jsonb_build_object('hideAddressUntilTicket', false)))
    ) AS t(k, id, theme)
  LOOP
    INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone,
        currency, published_at, experience_intents, theme, created_at, updated_at)
      VALUES (r.id, '32813d00-0000-4000-8000-0000000000b1', '32813d00-0000-4000-8000-0000000000a1',
        'Legacy ' || r.k, 'i3281d-' || r.k, 'experience', 'scheduled', 'public', 'UTC', 'USD', now(),
        ARRAY['group-fun'], r.theme, now(), now());
    INSERT INTO public.experience_stops(event_id, stop_order, place_id, place_name, address, city, country_code,
        lat, lng, created_at)
      VALUES (r.id, 0, 'gp-' || r.k, 'Legacy stop', '7 Legacy Lane', 'Lagos', 'NG', 6.5, 3.4,
              now() - interval '1 day');
  END LOOP;

  -- The migration's statement (step 2), verbatim.
  UPDATE public.experience_stops s
     SET address_visibility = 'public'
    FROM public.events e
   WHERE e.id = s.event_id
     AND NOT public.issue_2489_address_withheld(e.theme)
     AND s.address_visibility = 'after_booking'
     AND s.created_at < pg_catalog.transaction_timestamp();

  PERFORM pg_temp.ok(NOT EXISTS (
      SELECT 1 FROM public.experience_stops s JOIN public.events e ON e.id = s.event_id
       WHERE e.slug IN ('i3281d-l1', 'i3281d-l2', 'i3281d-l3')
         AND public.issue_3281_stop_address_withheld(s.address_visibility)
             IS DISTINCT FROM public.issue_2489_address_withheld(e.theme)),
    'L-1 after the mapping the per-stop rule equals the theme rule for hidden, legacy and visible experiences');
  PERFORM pg_temp.ok(
    (SELECT string_agg(e.slug || '=' || s.address_visibility, ',' ORDER BY e.slug)
       FROM public.experience_stops s JOIN public.events e ON e.id = s.event_id
      WHERE e.slug IN ('i3281d-l1', 'i3281d-l2', 'i3281d-l3'))
    = 'i3281d-l1=after_booking,i3281d-l2=after_booking,i3281d-l3=public',
    'L-1 only a visible experience''s stops become public');
END
$legacy$;

-- ---------------------------------------------------------------------------
-- G-1: who may call the rule.
-- ---------------------------------------------------------------------------
SELECT pg_temp.ok(
  NOT has_function_privilege(r.role, f.sig, 'EXECUTE'),
  'G-1 ' || r.role || ' cannot call ' || f.sig)
FROM (VALUES ('anon'), ('authenticated')) AS r(role),
     (VALUES ('public.issue_3281_stop_address_withheld(text)'),
             ('public.issue_3281_stop_street(text,text)'),
             ('public.issue_3281_stop_coordinate(text,double precision)'),
             ('public.issue_3281_stop_place_id(text,text,uuid)'),
             ('public.issue_3281_stop_area_line(text,text,text)'),
             ('public.issue_3281_restore_experience_venue_text(uuid)'),
             ('public.issue_3281_backfill_experience_venue_text()'),
             ('public.issue_3281_remember_stop_visibility(uuid)'),
             ('public.issue_3281_apply_experience_r3_settings(uuid,jsonb)')) AS f(sig);
SELECT pg_temp.ok(
  has_function_privilege('anon', 'public.pg_public_experience_by_slug(text,text)', 'EXECUTE')
  AND has_function_privilege('anon', 'public.links_page_week()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.issue_3281_caller_is_stop_team(uuid)', 'EXECUTE'),
  'G-1 the public readers keep their grants; the team check is not callable by anon');

-- ---------------------------------------------------------------------------
-- I-*: settings follow the stop, not its position (tester P2-1, P3-3).
-- ---------------------------------------------------------------------------
-- p_stops: ordered list of 'F' (the First stop) / 'S' (Second) / 'M' (First, moved to a
-- new place) / 'N' (a new place),
-- each key-less unless p_vis gives it; p_ids optionally sends a stop id per entry.
CREATE FUNCTION pg_temp.ordered(p_title text, p_stops text[], p_vis text[] DEFAULT ARRAY[]::text[],
                                p_ids uuid[] DEFAULT ARRAY[]::uuid[])
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT pg_temp.payload(p_title, ARRAY[NULL, NULL]::text[])
    || jsonb_build_object('stops', (
      SELECT jsonb_agg(jsonb_strip_nulls(
               CASE k.code
                 WHEN 'F' THEN jsonb_build_object('place_name', 'First', 'ai_description', 'The first stop',
                   'address', '1 First Street, Ikeja', 'place_id', 'i3281d-w-1', 'lat', 6.5, 'lng', 3.4)
                 WHEN 'S' THEN jsonb_build_object('place_name', 'Second', 'ai_description', 'The second stop',
                   'address', '2 Second Road, Yaba', 'place_id', 'i3281d-w-2', 'lat', 6.51, 'lng', 3.41)
                 WHEN 'M' THEN jsonb_build_object('place_name', 'First', 'ai_description', 'The first stop, moved',
                   'address', '6 Moved Place, Ikeja', 'place_id', 'i3281d-w-m', 'lat', 6.52, 'lng', 3.39)
                 ELSE jsonb_build_object('place_name', 'New', 'ai_description', 'A new stop',
                   'address', '5 New Place, Surulere', 'place_id', 'i3281d-w-n', 'lat', 6.49, 'lng', 3.35)
               END
               || jsonb_build_object('city', 'Lagos', 'country_code', 'ng', 'stop_order', k.n - 1,
                    'address_visibility', p_vis[k.n], 'id', p_ids[k.n])) ORDER BY k.n)
        FROM unnest(p_stops) WITH ORDINALITY AS k(code, n)))
$$;

CREATE FUNCTION pg_temp.streets(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(address || '=' || address_visibility, ',' ORDER BY stop_order)
    FROM public.experience_stops WHERE event_id = p_event
$$;

DO $identity$
DECLARE
  v_owner uuid := '32813d00-0000-4000-8000-0000000000a6';
  v_buyer uuid := '32813d00-0000-4000-8000-0000000000a5';
  v_s uuid;
  v_d uuid;
  v_p uuid;
  v_first uuid;
  v_second uuid;
  v_read text;
BEGIN
  -- I-1 the tester's repro: published, booked, then an older client swaps the stops.
  PERFORM pg_temp.act(v_owner);
  v_s := (public.biz_create_experience('32813d00-0000-4000-8000-0000000000b2',
            pg_temp.ordered('Writer S', ARRAY['F', 'S'], ARRAY['after_booking', 'host_sends']), false)->'event'->>'id')::uuid;
  PERFORM public.biz_publish_experience(v_s, pg_temp.ordered('Writer S', ARRAY['F', 'S'], ARRAY['after_booking', 'host_sends']), true);
  INSERT INTO public.orders(id, event_id, buyer_user_id, payment_status, source)
    VALUES ('32813d00-0000-4000-8000-000000000f21', v_s, v_buyer, 'paid', 'manual_import');
  INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code)
    SELECT '32813d00-0000-4000-8000-000000000f21', v_s, tt.id, 'valid', 'i3281d-qr-f21'
      FROM public.ticket_types tt WHERE tt.event_id = v_s LIMIT 1;
  PERFORM pg_temp.act(v_owner);
  PERFORM public.biz_update_live_experience(v_s, pg_temp.ordered('Writer S', ARRAY['S', 'F']), 'We swapped the order');
  PERFORM pg_temp.ok(pg_temp.streets(v_s) = '2 Second Road, Yaba=host_sends,1 First Street, Ikeja=after_booking',
    'I-1 a key-less live swap keeps "I''ll send it" with its stop, got ' || COALESCE(pg_temp.streets(v_s), 'NULL'));
  PERFORM pg_temp.act(v_buyer);
  SET LOCAL ROLE authenticated;
  SELECT COALESCE(string_agg(address, '|' ORDER BY stop_order), '') INTO v_read
    FROM public.experience_stops WHERE event_id = v_s;
  RESET ROLE;
  PERFORM pg_temp.ok(v_read = '1 First Street, Ikeja',
    'I-1 the booked guest never reads the "I''ll send it" street after the swap, got ' || v_read);
  PERFORM pg_temp.ok(public.issue_3281_booked_experience_stops('32813d00-0000-4000-8000-000000000f21')::text
    NOT LIKE '%2 Second Road%',
    'I-1 nor through the booked view');

  -- I-2 a draft publish that swaps them (public carried with its unchanged street).
  PERFORM pg_temp.act(v_owner);
  v_d := (public.biz_create_experience('32813d00-0000-4000-8000-0000000000b2',
            pg_temp.ordered('Writer D', ARRAY['F', 'S'], ARRAY['public', 'host_sends']), false)->'event'->>'id')::uuid;
  PERFORM public.biz_publish_experience(v_d, pg_temp.ordered('Writer D', ARRAY['S', 'F']), false);
  PERFORM pg_temp.ok(pg_temp.streets(v_d) = '2 Second Road, Yaba=host_sends,1 First Street, Ikeja=public',
    'I-2 a key-less draft swap keeps each setting with its stop, got ' || COALESCE(pg_temp.streets(v_d), 'NULL'));

  -- I-3 a stop id the client sends wins over the place: the stop that was First is
  -- re-pointed at a new place and keeps its own (withheld) setting.
  SELECT id INTO v_first FROM public.experience_stops WHERE event_id = v_s AND place_id = 'i3281d-w-1';
  SELECT id INTO v_second FROM public.experience_stops WHERE event_id = v_s AND place_id = 'i3281d-w-2';
  PERFORM pg_temp.act(v_owner);
  PERFORM public.biz_update_live_experience(v_s,
    pg_temp.ordered('Writer S', ARRAY['M', 'S'], ARRAY[]::text[], ARRAY[v_first, v_second]), 'A new first place');
  PERFORM pg_temp.ok(pg_temp.streets(v_s) = '6 Moved Place, Ikeja=after_booking,2 Second Road, Yaba=host_sends',
    'I-3 a sent stop id carries that stop''s setting, got ' || COALESCE(pg_temp.streets(v_s), 'NULL'));

  -- I-4 no identity: a key-less new place takes the most restrictive setting in use.
  PERFORM pg_temp.act(v_owner);
  PERFORM public.biz_update_live_experience(v_s, pg_temp.ordered('Writer S', ARRAY['S', 'F', 'N']), 'Three places');
  PERFORM pg_temp.ok(pg_temp.streets(v_s)
      = '2 Second Road, Yaba=host_sends,1 First Street, Ikeja=host_sends,5 New Place, Surulere=host_sends',
    'I-4 key-less stops with no remembered identity take host_sends, got ' || COALESCE(pg_temp.streets(v_s), 'NULL'));
  -- ... and never "public", even when every stop in use is public.
  PERFORM pg_temp.act(v_owner);
  v_p := (public.biz_create_experience('32813d00-0000-4000-8000-0000000000b2',
            pg_temp.ordered('Writer P', ARRAY['F', 'S'], ARRAY['public', 'public']), false)->'event'->>'id')::uuid;
  PERFORM public.biz_publish_experience(v_p, pg_temp.ordered('Writer P', ARRAY['F', 'N']), false);
  PERFORM pg_temp.ok(pg_temp.streets(v_p) = '1 First Street, Ikeja=public,5 New Place, Surulere=after_booking',
    'I-4 a key-less new place is never made public, got ' || COALESCE(pg_temp.streets(v_p), 'NULL'));
  -- ... and a key-less stop in a create takes the most restrictive setting stated.
  PERFORM pg_temp.act(v_owner);
  v_p := (public.biz_create_experience('32813d00-0000-4000-8000-0000000000b2',
            pg_temp.ordered('Writer Q', ARRAY['F', 'S'], ARRAY['host_sends', NULL]), false)->'event'->>'id')::uuid;
  PERFORM pg_temp.ok(pg_temp.vis(v_p) = 'host_sends,host_sends',
    'I-4 create: a key-less stop next to "I''ll send it" takes it, got ' || COALESCE(pg_temp.vis(v_p), 'NULL'));

  -- I-5 a direct street change on a public first stop re-stores the stored line.
  UPDATE public.experience_stops SET address_visibility = 'public' WHERE event_id = v_d AND stop_order = 0;
  PERFORM pg_temp.ok(pg_temp.venue(v_d) = '2 Second Road, Yaba',
    'I-5 setup: a public first stop stores its street, got ' || COALESCE(pg_temp.venue(v_d), 'NULL'));
  UPDATE public.experience_stops SET address = '8 Moved Road, Yaba' WHERE event_id = v_d AND stop_order = 0;
  PERFORM pg_temp.ok(pg_temp.vis(v_d) = 'after_booking,public' AND pg_temp.venue(v_d) = 'Lagos, NG',
    'I-5 a direct street change withholds the first stop and drops its old street from the stored line, got '
    || COALESCE(pg_temp.vis(v_d), 'NULL') || ' / ' || COALESCE(pg_temp.venue(v_d), 'NULL'));
END
$identity$;

-- ---------------------------------------------------------------------------
-- I-6 / I-7: the memory never replaces a remembered stop, and an id that disagrees
-- with the stop's own place and street never wins on its own (tester retest N-1, N-2).
-- ---------------------------------------------------------------------------
-- p_payload's stops with their stop_order replaced by p_orders.
CREATE FUNCTION pg_temp.reordered(p_payload jsonb, p_orders integer[]) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_set(p_payload, '{stops}', (
    SELECT jsonb_agg(x.e || jsonb_build_object('stop_order', p_orders[x.n]) ORDER BY x.n)
      FROM jsonb_array_elements(p_payload->'stops') WITH ORDINALITY AS x(e, n)))
$$;

-- A published, booked experience: First after_booking, Second host_sends.
CREATE FUNCTION pg_temp.booked_fs(p_title text, p_order uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.act('32813d00-0000-4000-8000-0000000000a6');
  v := (public.biz_create_experience('32813d00-0000-4000-8000-0000000000b2',
          pg_temp.ordered(p_title, ARRAY['F', 'S'], ARRAY['after_booking', 'host_sends']), false)->'event'->>'id')::uuid;
  PERFORM public.biz_publish_experience(v, pg_temp.ordered(p_title, ARRAY['F', 'S'], ARRAY['after_booking', 'host_sends']), true);
  INSERT INTO public.orders(id, event_id, buyer_user_id, payment_status, source)
    VALUES (p_order, v, '32813d00-0000-4000-8000-0000000000a5', 'paid', 'manual_import');
  INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code)
    SELECT p_order, v, tt.id, 'valid', 'i3281d-qr-' || p_order FROM public.ticket_types tt
     WHERE tt.event_id = v LIMIT 1;
  RETURN v;
END $$;

-- What the booked guest reads: the table rows, then the booked view.
CREATE FUNCTION pg_temp.guest_reads(p_event uuid, p_order uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.act('32813d00-0000-4000-8000-0000000000a5');
  SET LOCAL ROLE authenticated;
  SELECT COALESCE(string_agg(address, '|' ORDER BY stop_order), '') INTO v
    FROM public.experience_stops WHERE event_id = p_event;
  RESET ROLE;
  RETURN v || ' / ' || public.issue_3281_booked_experience_stops(p_order)::text;
END $$;

DO $memory$
DECLARE
  v_e uuid;
  v_row0 uuid;
  v_row1 uuid;
  v_res jsonb;
BEGIN
  -- I-6 stop orders 1 F, 0 S, 0 F, 1 S: the rows end exactly as they began.
  v_e := pg_temp.booked_fs('Writer I6', '32813d00-0000-4000-8000-000000000f22');
  PERFORM pg_temp.act('32813d00-0000-4000-8000-0000000000a6');
  v_res := public.biz_update_live_experience(v_e,
    pg_temp.reordered(pg_temp.ordered('Writer I6', ARRAY['F', 'S', 'F', 'S']), ARRAY[1, 0, 0, 1]),
    'Tidying up the stops');
  PERFORM pg_temp.ok(v_res->>'ok' = 'true', 'I-6 setup: the live edit is accepted, got ' || COALESCE(v_res->>'error', v_res->>'ok', 'NULL'));
  PERFORM pg_temp.ok(pg_temp.streets(v_e) = '1 First Street, Ikeja=after_booking,2 Second Road, Yaba=host_sends',
    'I-6 a stop order listed twice keeps each setting with its stop, got ' || COALESCE(pg_temp.streets(v_e), 'NULL'));
  PERFORM pg_temp.ok(pg_temp.guest_reads(v_e, '32813d00-0000-4000-8000-000000000f22') NOT LIKE '%2 Second Road%',
    'I-6 the booked guest never reads the "I''ll send it" street, got '
    || pg_temp.guest_reads(v_e, '32813d00-0000-4000-8000-000000000f22'));

  -- I-7 a swap where each entry carries the id of the row at its position (ids that
  -- contradict the places and streets).
  v_e := pg_temp.booked_fs('Writer I7', '32813d00-0000-4000-8000-000000000f23');
  SELECT id INTO v_row0 FROM public.experience_stops WHERE event_id = v_e AND stop_order = 0;
  SELECT id INTO v_row1 FROM public.experience_stops WHERE event_id = v_e AND stop_order = 1;
  PERFORM pg_temp.act('32813d00-0000-4000-8000-0000000000a6');
  PERFORM public.biz_update_live_experience(v_e,
    pg_temp.ordered('Writer I7', ARRAY['S', 'F'], ARRAY[]::text[], ARRAY[v_row0, v_row1]), 'We swapped the two stops');
  PERFORM pg_temp.ok(pg_temp.streets(v_e) = '2 Second Road, Yaba=host_sends,1 First Street, Ikeja=host_sends',
    'I-7 mis-matched stop ids never make a stop less private than any stop it could be, got '
    || COALESCE(pg_temp.streets(v_e), 'NULL'));
  PERFORM pg_temp.ok(pg_temp.guest_reads(v_e, '32813d00-0000-4000-8000-000000000f23') NOT LIKE '%2 Second Road%',
    'I-7 the booked guest never reads the "I''ll send it" street, got '
    || pg_temp.guest_reads(v_e, '32813d00-0000-4000-8000-000000000f23'));

  -- I-7 an id that agrees with its stop's place is honoured after a swap.
  PERFORM pg_temp.act('32813d00-0000-4000-8000-0000000000a6');
  PERFORM public.biz_update_live_experience(v_e,
    pg_temp.ordered('Writer I7', ARRAY['F', 'S'], ARRAY['after_booking', 'host_sends']), 'Back as it was');
  SELECT id INTO v_row0 FROM public.experience_stops WHERE event_id = v_e AND stop_order = 0;
  SELECT id INTO v_row1 FROM public.experience_stops WHERE event_id = v_e AND stop_order = 1;
  PERFORM public.biz_update_live_experience(v_e,
    pg_temp.ordered('Writer I7', ARRAY['S', 'F'], ARRAY[]::text[], ARRAY[v_row1, v_row0]), 'We swapped the two stops');
  PERFORM pg_temp.ok(pg_temp.streets(v_e) = '2 Second Road, Yaba=host_sends,1 First Street, Ikeja=after_booking',
    'I-7 stop ids that agree with their places carry each setting, got ' || COALESCE(pg_temp.streets(v_e), 'NULL'));
END
$memory$;

ROLLBACK;
