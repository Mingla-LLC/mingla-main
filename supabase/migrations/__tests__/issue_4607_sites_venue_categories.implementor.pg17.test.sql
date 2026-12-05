\set ON_ERROR_STOP on
-- #4607: executable PostgreSQL 17 proof of 20290101134607 (Sites serve every venue category).
-- BEGIN ... ROLLBACK: every fixture rolls back.
-- MINGLA-INVARIANT: I-SITES-VENUE-CATEGORIES-ONE-OWNER | issue #4607 | every Sites SQL read that filters venue categories calls public.brand_site_venue_format(); no brand_site_% function body carries a literal venue_category IN (...) list, and every value of the venue_listings category CHECK maps to a site format.
-- MINGLA-INVARIANT: I-SITES-LIBRARY-VENUE-PHOTOS-OWN-BRAND | issue #4607 | brand_site_venue_photos_for_brand returns only storage paths under brand_covers/<that brand>/ of that brand's verified venues (the edge re-checks the prefix: supabase/functions/brand-site-control/issue_4607_venue_sites.test.ts).
--
-- T-1  shape: the mapper and the two new reads are service-role only; SECURITY DEFINER reads keep their search_path; static SQL.
-- T-2  I-SITES-VENUE-CATEGORIES-ONE-OWNER: every CHECK value maps; club -> restaurants, event_space -> play (Seth 4 Dec 2026);
--      no brand_site_% body carries a literal venue_category IN list.
-- T-3  a verified bar_lounge venue with reservations on counts as the brand's ONE restaurants venue (count 1, venue_id,
--      reservations_on, categories, spaces); club and cafe likewise; an unverified one never counts.
-- T-4  table slots and the hero booking target resolve for the bar (non-null), and never for another brand's venue.
-- T-5  a bar AND a restaurant count 2 under restaurants (no venue_id: the one-venue rule holds).
-- T-6  venue photos: this brand's verified venues only, own brand_covers prefix only, owner order, at most 24.
-- T-7  spaces projection: active hireable spaces only, owner order, https picture only, slugs; NULL with two venues
--      or no space; never another brand's spaces.
-- T-8  design keys end with speakeasy and equal the generated fixture.
-- T-9  SITES_VENUE_PHOTOS: seeded off; on for an allowlisted brand only; the other flags keep their own answers.
--
-- FAILS-ON-REVERT: drop 20290101134607 -> T-1 (functions missing), T-3a (a bar counts 0), T-4a (no slots for a bar),
-- T-8 (no speakeasy); restore a literal IN list -> T-2c.

\ir issue_4453_design_keys.fixture.sql

BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.v_assert(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #4607 venue categories FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$a$;

-- T-1 shape
SELECT pg_temp.v_assert(bool_and(NOT has_function_privilege('authenticated', f, 'EXECUTE')
    AND NOT has_function_privilege('anon', f, 'EXECUTE') AND has_function_privilege('service_role', f, 'EXECUTE')),
  'T-1a mapper, venue photos and spaces projection are service-role only')
FROM unnest(ARRAY['public.brand_site_venue_format(text)', 'public.brand_site_venue_photos_for_brand(uuid)',
  'public.brand_site_venue_spaces_projection(uuid)', 'public.brand_site_compose_facts_for_brand(uuid)',
  'public.brand_site_venue_slots_for_brand(uuid,uuid,integer,integer)', 'public.brand_site_booking_target(uuid,text,uuid)']) AS f;
SELECT pg_temp.v_assert(count(*) = 5 AND bool_and(p.prosecdef)
    AND bool_and(EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'))
    AND bool_and(p.prosrc !~* '\mEXECUTE\M'),
  'T-1b the five reads are SECURITY DEFINER with an explicit search_path and static SQL')
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname IN ('brand_site_compose_facts_for_brand', 'brand_site_venue_slots_for_brand',
  'brand_site_booking_target', 'brand_site_venue_photos_for_brand', 'brand_site_venue_spaces_projection');

-- T-2 one owner
DO $t2$
DECLARE
  v_def text;
  v_values text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c
  WHERE c.conrelid = 'public.venue_listings'::regclass AND c.conname = 'venue_listings_venue_category_check';
  SELECT array_agg(m[1]) INTO v_values FROM regexp_matches(v_def, '''([a-z_]+)''', 'g') AS m;
  PERFORM pg_temp.v_assert(cardinality(v_values) >= 9
      AND (SELECT bool_and(public.brand_site_venue_format(x) IS NOT NULL) FROM unnest(v_values) AS x),
    'T-2a every venue_listings category CHECK value maps to a site format: ' || array_to_string(v_values, ','));
END
$t2$;
SELECT pg_temp.v_assert(
  public.brand_site_venue_format('restaurant') = 'restaurants' AND public.brand_site_venue_format('bar_lounge') = 'restaurants'
  AND public.brand_site_venue_format('club') = 'restaurants' AND public.brand_site_venue_format('cafe') = 'restaurants'
  AND public.brand_site_venue_format('play') = 'play' AND public.brand_site_venue_format('coworking') = 'play'
  AND public.brand_site_venue_format('event_space') = 'play' AND public.brand_site_venue_format('creative_and_arts') = 'art'
  AND public.brand_site_venue_format('stay') = 'hotels' AND public.brand_site_venue_format('nope') IS NULL
  AND public.brand_site_venue_format(NULL) IS NULL,
  'T-2b the mapping Seth approved (club -> restaurants, event_space -> play), unknown -> NULL');
SELECT pg_temp.v_assert(count(*) = 0,
  'T-2c no brand_site_% function body carries a literal venue_category IN list: ' || COALESCE(string_agg(p.proname, ','), ''))
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname LIKE 'brand\_site\_%' AND p.prosrc ~* 'venue_category\s+IN\s*\(';

-- Fixtures: brand A (a bar), brand B (a club), brand C (a cafe), brand D (a bar and a restaurant).
CREATE TEMP TABLE v_ids (k text PRIMARY KEY, v uuid) ON COMMIT DROP;
DO $fixture$
DECLARE
  v_owner uuid := gen_random_uuid();
BEGIN
  INSERT INTO v_ids VALUES ('owner', v_owner), ('brand_a', gen_random_uuid()), ('brand_b', gen_random_uuid()),
    ('brand_c', gen_random_uuid()), ('brand_d', gen_random_uuid()), ('site_a', gen_random_uuid()), ('site_b', gen_random_uuid()),
    ('site_d', gen_random_uuid()), ('bar', gen_random_uuid()), ('bar_pending', gen_random_uuid()), ('club', gen_random_uuid()),
    ('cafe', gen_random_uuid()), ('d_bar', gen_random_uuid()), ('d_kitchen', gen_random_uuid()),
    ('place_a', gen_random_uuid()), ('place_pending', gen_random_uuid()), ('place_b', gen_random_uuid()),
    ('space_1', gen_random_uuid()), ('space_2', gen_random_uuid()), ('space_off', gen_random_uuid()),
    ('space_archived', gen_random_uuid()), ('space_b', gen_random_uuid());
  INSERT INTO auth.users(id, email) VALUES (v_owner, 'owner@4607.invalid');
  INSERT INTO public.creator_accounts(id, created_at, updated_at) VALUES (v_owner, now(), now());
  INSERT INTO public.brands(id, account_id, name, slug, default_currency) VALUES
    ((SELECT v FROM v_ids WHERE k = 'brand_a'), v_owner, 'Lantern Room', 'lantern-room-4607', 'USD'),
    ((SELECT v FROM v_ids WHERE k = 'brand_b'), v_owner, 'Harmattan Club', 'harmattan-club-4607', 'NGN'),
    ((SELECT v FROM v_ids WHERE k = 'brand_c'), v_owner, 'Lantern Cafe', 'lantern-cafe-4607', 'USD'),
    ((SELECT v FROM v_ids WHERE k = 'brand_d'), v_owner, 'Lantern Two Rooms', 'lantern-two-4607', 'USD');
  INSERT INTO public.brand_sites(id, brand_id, status, created_by)
  SELECT (SELECT v FROM v_ids WHERE k = 'site_a'), (SELECT v FROM v_ids WHERE k = 'brand_a'), 'provisioning', v_owner
  UNION ALL SELECT (SELECT v FROM v_ids WHERE k = 'site_b'), (SELECT v FROM v_ids WHERE k = 'brand_b'), 'provisioning', v_owner
  UNION ALL SELECT (SELECT v FROM v_ids WHERE k = 'site_d'), (SELECT v FROM v_ids WHERE k = 'brand_d'), 'provisioning', v_owner;
  INSERT INTO public.place_pool(id, google_place_id, name, lat, lng, business_gallery_urls) VALUES
    ((SELECT v FROM v_ids WHERE k = 'place_a'), 'g-4607-a', 'Lantern Room', 40.71, -74.0, ARRAY[
      'https://proj.supabase.co/storage/v1/object/public/brand_covers/' || (SELECT v FROM v_ids WHERE k = 'brand_a') || '/gallery/one.jpg',
      'https://proj.supabase.co/storage/v1/object/public/brand_covers/' || (SELECT v FROM v_ids WHERE k = 'brand_b') || '/gallery/foreign.jpg',
      'https://elsewhere.example/brand_covers/' || (SELECT v FROM v_ids WHERE k = 'brand_a') || '/gallery/offsite.jpg',
      'https://proj.supabase.co/storage/v1/object/public/brand_covers/' || (SELECT v FROM v_ids WHERE k = 'brand_a') || '/gallery/../escape.jpg',
      'https://proj.supabase.co/storage/v1/object/public/brand_covers/' || (SELECT v FROM v_ids WHERE k = 'brand_a') || '/gallery/two.jpg']),
    ((SELECT v FROM v_ids WHERE k = 'place_pending'), 'g-4607-p', 'Lantern Pending', 40.72, -74.1, ARRAY[
      'https://proj.supabase.co/storage/v1/object/public/brand_covers/' || (SELECT v FROM v_ids WHERE k = 'brand_a') || '/gallery/pending.jpg']),
    ((SELECT v FROM v_ids WHERE k = 'place_b'), 'g-4607-b', 'Harmattan Club', 6.45, 3.39, ARRAY[
      'https://proj.supabase.co/storage/v1/object/public/brand_covers/' || (SELECT v FROM v_ids WHERE k = 'brand_b') || '/gallery/club.jpg']);
  INSERT INTO public.venue_listings(id, brand_id, place_pool_id, slug, name, lat, lng, venue_category, claim_status) VALUES
    ((SELECT v FROM v_ids WHERE k = 'bar'), (SELECT v FROM v_ids WHERE k = 'brand_a'), (SELECT v FROM v_ids WHERE k = 'place_a'), 'lanternroom', 'Lantern Room', 40.71, -74.0, 'bar_lounge', 'verified'),
    ((SELECT v FROM v_ids WHERE k = 'bar_pending'), (SELECT v FROM v_ids WHERE k = 'brand_a'), (SELECT v FROM v_ids WHERE k = 'place_pending'), 'lanternpending', 'Lantern Pending', 40.72, -74.1, 'bar_lounge', 'pending_review'),
    ((SELECT v FROM v_ids WHERE k = 'club'), (SELECT v FROM v_ids WHERE k = 'brand_b'), (SELECT v FROM v_ids WHERE k = 'place_b'), 'harmattanclub', 'Harmattan Club', 6.45, 3.39, 'club', 'verified'),
    ((SELECT v FROM v_ids WHERE k = 'cafe'), (SELECT v FROM v_ids WHERE k = 'brand_c'), NULL, 'lanterncafe', 'Lantern Cafe', 40.73, -74.2, 'cafe', 'verified'),
    ((SELECT v FROM v_ids WHERE k = 'd_bar'), (SELECT v FROM v_ids WHERE k = 'brand_d'), NULL, 'twobar', 'Two Bar', 40.74, -74.3, 'bar_lounge', 'verified'),
    ((SELECT v FROM v_ids WHERE k = 'd_kitchen'), (SELECT v FROM v_ids WHERE k = 'brand_d'), NULL, 'twokitchen', 'Two Kitchen', 40.75, -74.4, 'restaurant', 'verified');
  INSERT INTO public.venue_reservation_settings(brand_id, venue_id, reservations_enabled) VALUES
    ((SELECT v FROM v_ids WHERE k = 'brand_a'), (SELECT v FROM v_ids WHERE k = 'bar'), true),
    ((SELECT v FROM v_ids WHERE k = 'brand_b'), (SELECT v FROM v_ids WHERE k = 'club'), true),
    ((SELECT v FROM v_ids WHERE k = 'brand_c'), (SELECT v FROM v_ids WHERE k = 'cafe'), true);
  INSERT INTO public.venue_availability_config(brand_id, venue_id, iana_timezone)
  VALUES ((SELECT v FROM v_ids WHERE k = 'brand_a'), (SELECT v FROM v_ids WHERE k = 'bar'), 'America/New_York');
  INSERT INTO public.venue_spaces(id, venue_id, brand_id, name, capacity_standing, capacity_seated, photos, sort_order, is_active, archived_at, can_be_hired, amenities) VALUES
    ((SELECT v FROM v_ids WHERE k = 'space_2'), (SELECT v FROM v_ids WHERE k = 'bar'), (SELECT v FROM v_ids WHERE k = 'brand_a'), 'The Vault', 40, 20,
      '[{"url": "http://insecure.example/vault.jpg"}, {"url": "https://cdn.example/vault.jpg", "alt": "Brick vault with candles"}]'::jsonb, 2, true, NULL, true, ARRAY['Private bar', 'Sound system']),
    ((SELECT v FROM v_ids WHERE k = 'space_1'), (SELECT v FROM v_ids WHERE k = 'bar'), (SELECT v FROM v_ids WHERE k = 'brand_a'), 'Main Room', 120, NULL,
      '[]'::jsonb, 1, true, NULL, true, ARRAY[]::text[]),
    ((SELECT v FROM v_ids WHERE k = 'space_off'), (SELECT v FROM v_ids WHERE k = 'bar'), (SELECT v FROM v_ids WHERE k = 'brand_a'), 'Staff Only', 10, NULL,
      '[]'::jsonb, 3, true, NULL, false, ARRAY[]::text[]),
    ((SELECT v FROM v_ids WHERE k = 'space_archived'), (SELECT v FROM v_ids WHERE k = 'bar'), (SELECT v FROM v_ids WHERE k = 'brand_a'), 'Old Snug', 8, NULL,
      '[]'::jsonb, 4, false, now(), true, ARRAY[]::text[]),
    ((SELECT v FROM v_ids WHERE k = 'space_b'), (SELECT v FROM v_ids WHERE k = 'club'), (SELECT v FROM v_ids WHERE k = 'brand_b'), 'Club Floor', 300, NULL,
      '[]'::jsonb, 1, true, NULL, true, ARRAY[]::text[]);
END
$fixture$;

-- T-3 a bar, a club and a cafe each count as the brand's one venue
DO $t3$
DECLARE
  v_a jsonb := public.brand_site_compose_facts_for_brand((SELECT v FROM v_ids WHERE k = 'brand_a'));
  v_b jsonb := public.brand_site_compose_facts_for_brand((SELECT v FROM v_ids WHERE k = 'brand_b'));
  v_c jsonb := public.brand_site_compose_facts_for_brand((SELECT v FROM v_ids WHERE k = 'brand_c'));
BEGIN
  PERFORM pg_temp.v_assert((v_a->'venues'->'restaurants'->>'count')::int = 1
      AND v_a->'venues'->'restaurants'->>'venue_id' = (SELECT v FROM v_ids WHERE k = 'bar')::text
      AND (v_a->'venues'->'restaurants'->>'reservations_on')::boolean
      AND v_a->'venues'->'restaurants'->'categories' = '["bar_lounge"]'::jsonb
      AND (v_a->'venues'->'restaurants'->>'spaces')::int = 2,
    'T-3a a verified bar_lounge venue is the one restaurants venue (count 1, venue_id, reservations on, 2 hireable spaces): ' || v_a::text);
  PERFORM pg_temp.v_assert(NOT (v_a->'venues' ? 'restaurant') AND NOT (v_a->'venues' ? 'bar_lounge'),
    'T-3b facts are keyed by site format, never by raw category');
  PERFORM pg_temp.v_assert((v_b->'venues'->'restaurants'->>'count')::int = 1
      AND v_b->'venues'->'restaurants'->>'venue_id' = (SELECT v FROM v_ids WHERE k = 'club')::text
      AND v_b->'venues'->'restaurants'->'categories' = '["club"]'::jsonb,
    'T-3c a verified club counts as the restaurants venue');
  PERFORM pg_temp.v_assert((v_c->'venues'->'restaurants'->>'count')::int = 1
      AND v_c->'venues'->'restaurants'->>'venue_id' = (SELECT v FROM v_ids WHERE k = 'cafe')::text,
    'T-3d a verified cafe counts as the restaurants venue');
  PERFORM pg_temp.v_assert(public.brand_site_compose_facts((SELECT v FROM v_ids WHERE k = 'site_a')) = v_a,
    'T-3e by site equals by brand (one body)');
END
$t3$;

-- T-4 slots and the booking target for the bar; never across brands
DO $t4$
DECLARE
  v_slots jsonb := public.brand_site_venue_slots((SELECT v FROM v_ids WHERE k = 'site_a'), (SELECT v FROM v_ids WHERE k = 'bar'), 2, 7);
  v_target jsonb := public.brand_site_booking_target((SELECT v FROM v_ids WHERE k = 'site_a'), 'venue_table', (SELECT v FROM v_ids WHERE k = 'bar'));
BEGIN
  PERFORM pg_temp.v_assert(v_slots IS NOT NULL AND v_slots->>'source' = 'venue_slots' AND jsonb_array_length(v_slots->'days') = 7
      AND v_slots->>'timezone' = 'America/New_York',
    'T-4a table slots resolve for a verified bar with reservations on');
  PERFORM pg_temp.v_assert(v_target->>'kind' = 'venue_table'
      AND v_target->>'base_url' = 'https://host.usemingla.com/b/lantern-room-4607/v/lanternroom',
    'T-4b the hero booking target resolves for the bar');
  PERFORM pg_temp.v_assert(public.brand_site_booking_target((SELECT v FROM v_ids WHERE k = 'site_b'), 'venue_table', (SELECT v FROM v_ids WHERE k = 'club')) IS NOT NULL,
    'T-4c and for a club');
  PERFORM pg_temp.v_assert(public.brand_site_venue_slots((SELECT v FROM v_ids WHERE k = 'site_a'), (SELECT v FROM v_ids WHERE k = 'club'), 2, 7) IS NULL
      AND public.brand_site_booking_target((SELECT v FROM v_ids WHERE k = 'site_a'), 'venue_table', (SELECT v FROM v_ids WHERE k = 'club')) IS NULL,
    'T-4d another brand''s venue never resolves through this site');
  PERFORM pg_temp.v_assert(public.brand_site_venue_slots((SELECT v FROM v_ids WHERE k = 'site_a'), (SELECT v FROM v_ids WHERE k = 'bar_pending'), 2, 7) IS NULL,
    'T-4e an unverified bar never resolves');
END
$t4$;

-- T-5 two restaurants-format venues: count 2, no venue id
SELECT pg_temp.v_assert(
  (public.brand_site_compose_facts_for_brand((SELECT v FROM v_ids WHERE k = 'brand_d'))->'venues'->'restaurants'->>'count')::int = 2
  AND public.brand_site_compose_facts_for_brand((SELECT v FROM v_ids WHERE k = 'brand_d'))->'venues'->'restaurants'->'venue_id' = 'null'::jsonb
  AND public.brand_site_compose_facts_for_brand((SELECT v FROM v_ids WHERE k = 'brand_d'))->'venues'->'restaurants'->'categories' = '["bar_lounge", "restaurant"]'::jsonb,
  'T-5 a bar and a restaurant count 2 under restaurants, with no single venue id');

-- T-6 venue photos
DO $t6$
DECLARE
  v_a jsonb := public.brand_site_venue_photos_for_brand((SELECT v FROM v_ids WHERE k = 'brand_a'));
  v_brand_a text := (SELECT v FROM v_ids WHERE k = 'brand_a')::text;
BEGIN
  PERFORM pg_temp.v_assert(jsonb_array_length(v_a) = 2
      AND v_a->0->>'path' = 'brand_covers/' || v_brand_a || '/gallery/one.jpg'
      AND v_a->1->>'path' = 'brand_covers/' || v_brand_a || '/gallery/two.jpg'
      AND v_a->0->>'venue_name' = 'Lantern Room',
    'T-6a own verified venue, own brand prefix only, owner order (foreign, off-site, ../ and unverified skipped): ' || v_a::text);
  PERFORM pg_temp.v_assert(
    (SELECT bool_and(e->>'path' LIKE 'brand_covers/' || v_brand_a || '/%') FROM jsonb_array_elements(v_a) e),
    'T-6b I-SITES-LIBRARY-VENUE-PHOTOS-OWN-BRAND every path sits under brand_covers/<brand>/');
  PERFORM pg_temp.v_assert(public.brand_site_venue_photos_for_brand(NULL) = '[]'::jsonb
      AND public.brand_site_venue_photos_for_brand((SELECT v FROM v_ids WHERE k = 'brand_c')) = '[]'::jsonb,
    'T-6c no brand or no gallery: an empty list');
  UPDATE public.place_pool SET business_gallery_urls = (
    SELECT array_agg('https://proj.supabase.co/storage/v1/object/public/brand_covers/' || v_brand_a || '/gallery/p' || g || '.jpg' ORDER BY g)
    FROM generate_series(1, 30) g)
  WHERE id = (SELECT v FROM v_ids WHERE k = 'place_a');
  PERFORM pg_temp.v_assert(jsonb_array_length(public.brand_site_venue_photos_for_brand((SELECT v FROM v_ids WHERE k = 'brand_a'))) = 24,
    'T-6d at most 24 photos');
END
$t6$;

-- T-7 spaces projection
DO $t7$
DECLARE
  v_p jsonb := public.brand_site_venue_spaces_projection((SELECT v FROM v_ids WHERE k = 'site_a'));
BEGIN
  PERFORM pg_temp.v_assert(v_p->>'venue_slug' = 'lanternroom' AND v_p->>'brand_slug' = 'lantern-room-4607'
      AND v_p->>'venue_id' = (SELECT v FROM v_ids WHERE k = 'bar')::text AND (v_p->>'hire_on')::boolean IS FALSE
      AND jsonb_array_length(v_p->'spaces') = 2,
    'T-7a the one verified venue, its slugs, two active hireable spaces: ' || COALESCE(v_p::text, 'null'));
  PERFORM pg_temp.v_assert(v_p->'spaces'->0->>'name' = 'Main Room' AND (v_p->'spaces'->0->>'capacity_standing')::int = 120
      AND NOT (v_p->'spaces'->0 ? 'capacity_seated') AND NOT (v_p->'spaces'->0 ? 'photo_url') AND v_p->'spaces'->0->'features' = '[]'::jsonb,
    'T-7b owner order; absent values are absent (no invented capacity or picture)');
  PERFORM pg_temp.v_assert(v_p->'spaces'->1->>'name' = 'The Vault' AND v_p->'spaces'->1->>'photo_url' = 'https://cdn.example/vault.jpg'
      AND v_p->'spaces'->1->>'photo_alt' = 'Brick vault with candles' AND v_p->'spaces'->1->'features' = '["Private bar", "Sound system"]'::jsonb
      AND (v_p->'spaces'->1->>'capacity_seated')::int = 20,
    'T-7c the first https picture (http skipped), its description, the features');
  INSERT INTO public.venue_features(venue_id, brand_id, feature_key, enabled)
  VALUES ((SELECT v FROM v_ids WHERE k = 'bar'), (SELECT v FROM v_ids WHERE k = 'brand_a'), 'private_hire', true)
  ON CONFLICT (venue_id, feature_key) DO UPDATE SET enabled = true;
  PERFORM pg_temp.v_assert((public.brand_site_venue_spaces_projection((SELECT v FROM v_ids WHERE k = 'site_a'))->>'hire_on')::boolean,
    'T-7d hire_on follows the private-hire feature');
  PERFORM pg_temp.v_assert((v_p->>'venue_photos_on')::boolean IS FALSE,
    'T-7d2 venue_photos_on is off while SITES_VENUE_PHOTOS does not cover the brand');
  INSERT INTO public.brand_site_flag_brands (flag_key, brand_id) VALUES ('SITES_VENUE_PHOTOS', (SELECT v FROM v_ids WHERE k = 'brand_a'));
  PERFORM pg_temp.v_assert((public.brand_site_venue_spaces_projection((SELECT v FROM v_ids WHERE k = 'site_a'))->>'venue_photos_on')::boolean,
    'T-7d3 venue_photos_on follows SITES_VENUE_PHOTOS for this brand');
  DELETE FROM public.brand_site_flag_brands WHERE flag_key = 'SITES_VENUE_PHOTOS';
  PERFORM pg_temp.v_assert(public.brand_site_venue_spaces_projection((SELECT v FROM v_ids WHERE k = 'site_d')) IS NULL,
    'T-7e two verified venues: no projection (Mingla never guesses which venue)');
  PERFORM pg_temp.v_assert(NOT (public.brand_site_venue_spaces_projection((SELECT v FROM v_ids WHERE k = 'site_b'))::text
      LIKE '%' || (SELECT v FROM v_ids WHERE k = 'space_1')::text || '%')
      AND public.brand_site_venue_spaces_projection((SELECT v FROM v_ids WHERE k = 'site_b'))->'spaces'->0->>'name' = 'Club Floor',
    'T-7f each site sees only its own brand''s spaces');
  UPDATE public.venue_spaces SET can_be_hired = false WHERE venue_id = (SELECT v FROM v_ids WHERE k = 'club');
  PERFORM pg_temp.v_assert(public.brand_site_venue_spaces_projection((SELECT v FROM v_ids WHERE k = 'site_b')) IS NULL,
    'T-7g no hireable space: no projection (the Rooms block is dropped)');
END
$t7$;

-- T-8 design keys
SELECT pg_temp.v_assert((public.brand_site_design_keys())[12] = 'speakeasy'
    AND public.brand_site_design_keys() = :'contract_design_keys'::text[],
  'T-8 brand_site_design_keys() ends with speakeasy and equals generated DESIGN_KEYS ' || :'contract_design_keys');

-- T-9 the venue-photos flag
SELECT pg_temp.v_assert((SELECT count(*) = 1 AND bool_and(NOT is_enabled) FROM public.feature_flags WHERE flag_key = 'SITES_VENUE_PHOTOS'),
  'T-9a SITES_VENUE_PHOTOS seeded off');
SELECT pg_temp.v_assert(NOT public.brand_site_flag_on('SITES_VENUE_PHOTOS', (SELECT v FROM v_ids WHERE k = 'brand_a')),
  'T-9b off for an unlisted brand');
INSERT INTO public.brand_site_flag_brands (flag_key, brand_id) VALUES ('SITES_VENUE_PHOTOS', (SELECT v FROM v_ids WHERE k = 'brand_a'));
SELECT pg_temp.v_assert(public.brand_site_flag_on('SITES_VENUE_PHOTOS', (SELECT v FROM v_ids WHERE k = 'brand_a'))
    AND NOT public.brand_site_flag_on('SITES_VENUE_PHOTOS', (SELECT v FROM v_ids WHERE k = 'brand_b'))
    AND NOT public.brand_site_flag_on('SITES_ARI_DESIGN_PASS', (SELECT v FROM v_ids WHERE k = 'brand_a'))
    AND NOT public.brand_site_flag_on('NOT_A_FLAG', (SELECT v FROM v_ids WHERE k = 'brand_a')),
  'T-9c on for the listed brand only; no cross-talk with the other flags or unknown keys');

ROLLBACK;
