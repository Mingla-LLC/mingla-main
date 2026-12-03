-- MINGLA-INVARIANT: I-4691-ROOM-SERVICE-ON-AT-STAY-APPROVAL | issue #4691 | A Stay's first approval (pending_review -> verified) switches Room service on when Menu is on and no Room service row is stored; a stored row, a restore, a non-Stay and an already-verified venue are never changed.
\set ON_ERROR_STOP on
-- #4691 Room service on at a Stay's first approval, executable proof after the
-- full replay. Every approve goes through biz_review_venue_claim as an admin.
--   A-1 happy: a pending Stay with Menu on and three rooms. After approve the
--       room_service row is on, ordering is on, the hotel's own room spots
--       are active, and Table ordering reads what it read before.
--   A-2 adversarial: a stored room_service=false row survives approve with
--       the same version, and the room spots stay off.
--   A-3 Menu off: no row is written.
--   A-4 a non-Stay venue's approval writes no feature rows.
--   A-5 a suspended Stay restored by admin_restore_listing gets no row.
--   A-6 an already-verified Stay (approve is a noop) keeps its row version.
--   A-7 a duplicate-place refusal writes no row.
--   A-8 the trigger function is not executable by anon or authenticated.
--   R-1 revert proof: with the trigger dropped (savepoint, rolled back) the
--       A-1 shape gets no row, so A-1 is owned by the trigger.
BEGIN;

-- Lives in public (not pg_temp) because the checks run as `authenticated`;
-- the whole suite rolls back.
CREATE FUNCTION public.issue_4691_a_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4691 room service on approval FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

-- Room service's stored row as text ('none' when there is no row).
CREATE FUNCTION public.issue_4691_a_rs(p_venue uuid) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $r$
  SELECT COALESCE((
    SELECT f.enabled::text || '/v' || f.version::text
    FROM public.venue_features f
    WHERE f.venue_id = p_venue AND f.feature_key = 'room_service'), 'none');
$r$;

-- Active self-serving room spots of a venue.
CREATE FUNCTION public.issue_4691_a_active_spots(p_venue uuid) RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $s$
  SELECT count(*) FROM public.qr_spots s
  JOIN public.stay_units u ON u.id = s.stay_unit_id
  WHERE u.venue_id = p_venue AND s.kind = 'room_unit'
    AND s.serving_venue_id = p_venue AND s.is_active;
$s$;

-- Runs one approve as the current role; 'ok' or '<SQLSTATE> <message>'.
CREATE FUNCTION public.issue_4691_a_try_approve(p_venue uuid) RETURNS text
LANGUAGE plpgsql AS $t$
BEGIN
  PERFORM public.biz_review_venue_claim(p_venue, 'approve');
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $t$;

INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at) VALUES
  ('00000000-4691-4300-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'owner-4691-approval@example.test', now(), now()),
  ('00000000-4691-4300-8000-000000000003', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'admin-4691-approval@example.test', now(), now());
INSERT INTO public.admin_users (email, role, status)
VALUES ('admin-4691-approval@example.test', 'admin', 'active')
ON CONFLICT (email) DO UPDATE SET role = excluded.role, status = excluded.status;
INSERT INTO public.creator_accounts (id, created_at)
VALUES ('00000000-4691-4300-8000-000000000001', now());
INSERT INTO public.brands (
  id, account_id, name, slug, default_currency,
  paystack_subaccount_code, created_at, updated_at
) VALUES (
  '00000000-4691-4300-8000-000000000002',
  '00000000-4691-4300-8000-000000000001',
  'Issue 4691 Approval Brand', 'issue-4691-approval-brand', 'NGN',
  'ACCT_issue4691a', now(), now()
);
INSERT INTO public.place_pool (id, name, lat, lng)
VALUES ('00000000-4691-4300-8000-000000000050', 'Issue 4691 Suspended Inn', 6.55, 3.55);

-- 11, 12 and 19 start verified so their rooms can be authored, then move to
-- pending_review below (verified -> pending_review does not fire the trigger).
INSERT INTO public.venue_listings (
  id, brand_id, slug, name, lat, lng, venue_category, claim_status, google_place_id, place_pool_id
) VALUES
  ('00000000-4691-4300-8000-000000000011', '00000000-4691-4300-8000-000000000002',
   'issue4691a1', 'Issue 4691 A-1 Resort', 6.45, 3.47, 'stay', 'verified', NULL, NULL),
  ('00000000-4691-4300-8000-000000000012', '00000000-4691-4300-8000-000000000002',
   'issue4691a2', 'Issue 4691 A-2 Resort', 6.46, 3.47, 'stay', 'verified', NULL, NULL),
  ('00000000-4691-4300-8000-000000000013', '00000000-4691-4300-8000-000000000002',
   'issue4691a3', 'Issue 4691 A-3 Lodge', 6.47, 3.47, 'stay', 'pending_review', NULL, NULL),
  ('00000000-4691-4300-8000-000000000014', '00000000-4691-4300-8000-000000000002',
   'issue4691a4', 'Issue 4691 A-4 Kitchen', 6.48, 3.47, 'restaurant', 'pending_review', NULL, NULL),
  ('00000000-4691-4300-8000-000000000015', '00000000-4691-4300-8000-000000000002',
   'issue4691a5', 'Issue 4691 A-5 Inn', 6.55, 3.55, 'stay', 'suspended', NULL,
   '00000000-4691-4300-8000-000000000050'),
  ('00000000-4691-4300-8000-000000000016', '00000000-4691-4300-8000-000000000002',
   'issue4691a6', 'Issue 4691 A-6 Hotel', 6.49, 3.47, 'stay', 'verified', NULL, NULL),
  ('00000000-4691-4300-8000-000000000017', '00000000-4691-4300-8000-000000000002',
   'issue4691a7v', 'Issue 4691 A-7 Verified', 6.50, 3.47, 'stay', 'verified', 'issue4691-dup', NULL),
  ('00000000-4691-4300-8000-000000000018', '00000000-4691-4300-8000-000000000002',
   'issue4691a7p', 'Issue 4691 A-7 Pending', 6.51, 3.47, 'stay', 'pending_review', 'issue4691-dup', NULL),
  ('00000000-4691-4300-8000-000000000019', '00000000-4691-4300-8000-000000000002',
   'issue4691r1', 'Issue 4691 R-1 Resort', 6.52, 3.47, 'stay', 'verified', NULL, NULL);

-- The owner authors three named rooms on 11, 12 and 19.
SELECT set_config('request.jwt.claim.sub', '00000000-4691-4300-8000-000000000001', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-4691-4300-8000-000000000001', 'role', 'authenticated')::text,
  true
);
SELECT set_config('role', 'authenticated', true);
DO $authoring$
DECLARE
  v_venue uuid;
BEGIN
  FOREACH v_venue IN ARRAY ARRAY[
    '00000000-4691-4300-8000-000000000011'::uuid,
    '00000000-4691-4300-8000-000000000012'::uuid,
    '00000000-4691-4300-8000-000000000019'::uuid]
  LOOP
    PERFORM public.biz_manage_stay_inventory(
      'save_settings', v_venue,
      '{"propertyKind":"resort","timezone":"Africa/Lagos","defaultBookingMode":"request","bookingState":"active"}'::jsonb,
      NULL, gen_random_uuid()
    );
    PERFORM public.biz_manage_stay_inventory(
      'create_offering', v_venue,
      '{"kind":"room","name":"Deluxe Room","description":"Garden view","confirmationMode":"request","inventoryBasis":"exclusive_units","unitNamingMode":"named","quantity":3,"maxGuests":2,"maxAdults":2,"maxChildren":0,"units":[{"name":"Room 101"},{"name":"Room 102"},{"name":"Room 103"}]}'::jsonb,
      NULL, gen_random_uuid()
    );
  END LOOP;
END;
$authoring$;

RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claims', '', true);

UPDATE public.venue_listings SET claim_status = 'pending_review'
 WHERE id IN ('00000000-4691-4300-8000-000000000011',
              '00000000-4691-4300-8000-000000000012',
              '00000000-4691-4300-8000-000000000019');

-- Menu on (a stored row, like a host's wizard choice) for every venue but 13.
SELECT public.issue_4490_write_feature_row(v, 'menu', true, NULL, NULL, true)
FROM unnest(ARRAY[
  '00000000-4691-4300-8000-000000000011'::uuid,
  '00000000-4691-4300-8000-000000000012'::uuid,
  '00000000-4691-4300-8000-000000000014'::uuid,
  '00000000-4691-4300-8000-000000000015'::uuid,
  '00000000-4691-4300-8000-000000000016'::uuid,
  '00000000-4691-4300-8000-000000000018'::uuid,
  '00000000-4691-4300-8000-000000000019'::uuid]) AS v;

-- A-2: a stored Room service off, written on the service path before approval.
SELECT public.issue_4490_write_feature_row(
  '00000000-4691-4300-8000-000000000012', 'room_service', false, NULL, NULL, true);
-- A-6: an already-verified hotel with Room service on.
SELECT public.issue_4490_write_feature_row(
  '00000000-4691-4300-8000-000000000016', 'room_service', true, NULL, NULL, true);

CREATE TEMP TABLE a_before ON COMMIT DROP AS
SELECT
  public.issue_4691_a_rs('00000000-4691-4300-8000-000000000012') AS rs12,
  public.issue_4691_a_rs('00000000-4691-4300-8000-000000000016') AS rs16,
  public.issue_4490_venue_feature_on('00000000-4691-4300-8000-000000000011', 'table_ordering') AS table11,
  (SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY f.feature_key), '[]'::jsonb)
     FROM public.venue_features f
    WHERE f.venue_id = '00000000-4691-4300-8000-000000000014') AS rows14;

SELECT public.issue_4691_a_assert(
  public.issue_4691_a_rs('00000000-4691-4300-8000-000000000011') = 'none'
  AND public.issue_4490_venue_feature_on('00000000-4691-4300-8000-000000000011', 'stays')
  AND public.issue_4490_venue_feature_on('00000000-4691-4300-8000-000000000011', 'menu')
  AND public.issue_4691_a_active_spots('00000000-4691-4300-8000-000000000011') = 0
  AND (SELECT count(*) FROM public.qr_spots s JOIN public.stay_units u ON u.id = s.stay_unit_id
        WHERE u.venue_id = '00000000-4691-4300-8000-000000000011' AND s.kind = 'room_unit'
          AND s.serving_venue_id = '00000000-4691-4300-8000-000000000011') = 3
  AND (SELECT claim_status FROM public.venue_listings WHERE id = '00000000-4691-4300-8000-000000000011') = 'pending_review',
  'A-0 the A-1 hotel is pending, has Stays and Menu on, no Room service row and three inactive room spots');

-- R-1 revert proof first, inside a savepoint: no trigger, no row.
SAVEPOINT a_revert;
DROP TRIGGER issue_4691_room_service_on_approval ON public.venue_listings;
SELECT set_config('request.jwt.claim.sub', '00000000-4691-4300-8000-000000000003', true);
SELECT set_config('role', 'authenticated', true);
SELECT public.issue_4691_a_assert(
  public.issue_4691_a_try_approve('00000000-4691-4300-8000-000000000019') = 'ok',
  'R-1 (setup) with the trigger dropped the approve still succeeds');
RESET ROLE;
SELECT public.issue_4691_a_assert(
  public.issue_4691_a_rs('00000000-4691-4300-8000-000000000019') = 'none'
  AND public.issue_4691_a_active_spots('00000000-4691-4300-8000-000000000019') = 0,
  'R-1 revert proof: without the trigger the approved hotel gets no Room service and no live spots');
ROLLBACK TO SAVEPOINT a_revert;
SELECT public.issue_4691_a_assert(
  EXISTS (SELECT 1 FROM pg_trigger t
           WHERE t.tgrelid = 'public.venue_listings'::regclass
             AND t.tgname = 'issue_4691_room_service_on_approval' AND NOT t.tgisinternal),
  'R-1 the trigger is back after the savepoint');

-- Every approve below runs as the admin.
SELECT set_config('request.jwt.claim.sub', '00000000-4691-4300-8000-000000000003', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-4691-4300-8000-000000000003', 'role', 'authenticated')::text,
  true
);
SELECT set_config('role', 'authenticated', true);
CREATE TEMP TABLE a_results (venue uuid PRIMARY KEY, outcome text NOT NULL) ON COMMIT DROP;
GRANT ALL ON a_results TO authenticated;
INSERT INTO a_results
SELECT v, public.issue_4691_a_try_approve(v)
FROM unnest(ARRAY[
  '00000000-4691-4300-8000-000000000011'::uuid,
  '00000000-4691-4300-8000-000000000012'::uuid,
  '00000000-4691-4300-8000-000000000013'::uuid,
  '00000000-4691-4300-8000-000000000014'::uuid,
  '00000000-4691-4300-8000-000000000016'::uuid,
  '00000000-4691-4300-8000-000000000018'::uuid]) AS v;
SELECT public.admin_restore_listing('00000000-4691-4300-8000-000000000050');
RESET ROLE;

-- A-1 happy.
SELECT public.issue_4691_a_assert(
  (SELECT outcome FROM a_results WHERE venue = '00000000-4691-4300-8000-000000000011') = 'ok'
  AND (SELECT claim_status FROM public.venue_listings WHERE id = '00000000-4691-4300-8000-000000000011') = 'verified'
  AND public.issue_4691_a_rs('00000000-4691-4300-8000-000000000011') LIKE 'true/%',
  'A-1 approving a pending hotel with Menu on stores Room service on');
SELECT public.issue_4691_a_assert(
  (SELECT o.ordering_enabled FROM public.venue_ordering_settings o
    WHERE o.venue_id = '00000000-4691-4300-8000-000000000011'),
  'A-1 ordering is open');
SELECT public.issue_4691_a_assert(
  public.issue_4691_a_active_spots('00000000-4691-4300-8000-000000000011') = 3,
  'A-1 the three room QR spots are active');
SELECT public.issue_4691_a_assert(
  public.issue_4490_venue_feature_on('00000000-4691-4300-8000-000000000011', 'table_ordering')
    = (SELECT table11 FROM a_before),
  'A-1 Table ordering reads what it read before approval');

-- A-2 adversarial: a stored off is a choice and is kept.
SELECT public.issue_4691_a_assert(
  (SELECT outcome FROM a_results WHERE venue = '00000000-4691-4300-8000-000000000012') = 'ok'
  AND public.issue_4691_a_rs('00000000-4691-4300-8000-000000000012') = (SELECT rs12 FROM a_before)
  AND (SELECT rs12 FROM a_before) LIKE 'false/%'
  AND public.issue_4691_a_active_spots('00000000-4691-4300-8000-000000000012') = 0,
  'A-2 a stored Room service off survives approval with the same version; spots stay off');

-- A-3 Menu off.
SELECT public.issue_4691_a_assert(
  (SELECT outcome FROM a_results WHERE venue = '00000000-4691-4300-8000-000000000013') = 'ok'
  AND public.issue_4691_a_rs('00000000-4691-4300-8000-000000000013') = 'none',
  'A-3 a hotel with Menu off gets no Room service row');

-- A-4 a non-Stay.
SELECT public.issue_4691_a_assert(
  (SELECT outcome FROM a_results WHERE venue = '00000000-4691-4300-8000-000000000014') = 'ok'
  AND (SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY f.feature_key), '[]'::jsonb)
         FROM public.venue_features f
        WHERE f.venue_id = '00000000-4691-4300-8000-000000000014') = (SELECT rows14 FROM a_before),
  'A-4 a restaurant''s approval writes no feature rows');

-- A-5 restore.
SELECT public.issue_4691_a_assert(
  (SELECT claim_status FROM public.venue_listings WHERE id = '00000000-4691-4300-8000-000000000015') = 'verified'
  AND public.issue_4691_a_rs('00000000-4691-4300-8000-000000000015') = 'none',
  'A-5 a suspended hotel restored by admin_restore_listing gets no Room service row');

-- A-6 already verified.
SELECT public.issue_4691_a_assert(
  (SELECT outcome FROM a_results WHERE venue = '00000000-4691-4300-8000-000000000016') = 'ok'
  AND public.issue_4691_a_rs('00000000-4691-4300-8000-000000000016') = (SELECT rs16 FROM a_before)
  AND (SELECT rs16 FROM a_before) LIKE 'true/%',
  'A-6 an already-verified hotel keeps its Room service row version through a noop approve');

-- A-7 duplicate place refused.
SELECT public.issue_4691_a_assert(
  (SELECT outcome FROM a_results WHERE venue = '00000000-4691-4300-8000-000000000018') LIKE '%google_place_already_verified%'
  AND (SELECT claim_status FROM public.venue_listings WHERE id = '00000000-4691-4300-8000-000000000018') = 'pending_review'
  AND public.issue_4691_a_rs('00000000-4691-4300-8000-000000000018') = 'none',
  'A-7 a duplicate-place refusal writes no Room service row');

-- A-8 grants and shape.
SELECT public.issue_4691_a_assert(
  NOT has_function_privilege('anon', 'public.issue_4691_room_service_on_approval()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_4691_room_service_on_approval()', 'EXECUTE')
  AND (SELECT p.prosecdef AND p.proconfig = ARRAY['search_path=""']
         FROM pg_proc p WHERE p.oid = 'public.issue_4691_room_service_on_approval()'::regprocedure),
  'A-8 the trigger function is SECURITY DEFINER, search_path pinned, not executable by anon or authenticated');

ROLLBACK;
