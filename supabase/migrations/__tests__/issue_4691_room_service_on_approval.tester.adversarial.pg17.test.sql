\set ON_ERROR_STOP on
-- #4691 tester adversarial: Room service on at a Stay's first approval,
-- attacked from angles the implementor suite does not cover.
--   T-1 Table ordering was ON (legacy switch, no stored row) before approval:
--       after approval its value is frozen as a stored true row, ordering
--       stays open, and Room service is on.
--   T-2 only the hotel's own active rooms light up: a room spot re-pointed
--       at another kitchen, and the spot of a room out of service, stay off
--       and keep their serving venue (SC-4 wording).
--   T-3 the trigger fires again in the same transaction (raw UPDATE writer,
--       not biz_review_venue_claim): verified -> pending_review -> verified
--       keeps the stored row's version.
--   T-4 the host switches Room service off, then a second pending ->
--       verified cycle in the same transaction keeps the stored off (no
--       re-enable, spots stay off, Table ordering row untouched).
--   T-5 a pending Stay whose category moves to restaurant in the SAME
--       UPDATE as approval gets no Room service row.
--   T-6 a pending restaurant with a stored stays=false row that becomes a
--       Stay in the SAME UPDATE as approval gets Room service: the stays
--       sync trigger (issue_4490_sync_stays_feature) has already flipped
--       stays on when this trigger reads it (AFTER-trigger name order).
--   T-7 a pending Stay with Menu on but a stored stays=false row gets no
--       Room service row (both parents are required).
BEGIN;

CREATE FUNCTION public.issue_4691_t_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4691 tester adversarial FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

-- A stored feature row as 'enabled/vN' ('none' when absent).
CREATE FUNCTION public.issue_4691_t_row(p_venue uuid, p_key text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $r$
  SELECT COALESCE((
    SELECT f.enabled::text || '/v' || f.version::text
    FROM public.venue_features f
    WHERE f.venue_id = p_venue AND f.feature_key = p_key), 'none');
$r$;

-- One room's QR spot as 'is_active@self|other'.
CREATE FUNCTION public.issue_4691_t_spot(p_venue uuid, p_room text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $s$
  SELECT s.is_active::text || '@' ||
         CASE WHEN s.serving_venue_id = p_venue THEN 'self' ELSE 'other' END
  FROM public.qr_spots s
  JOIN public.stay_units u ON u.id = s.stay_unit_id
  WHERE u.venue_id = p_venue AND u.name = p_room AND s.kind = 'room_unit';
$s$;

INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at) VALUES
  ('00000000-4691-4400-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'owner-4691-tester@example.test', now(), now()),
  ('00000000-4691-4400-8000-000000000003', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'admin-4691-tester@example.test', now(), now());
INSERT INTO public.admin_users (email, role, status)
VALUES ('admin-4691-tester@example.test', 'admin', 'active')
ON CONFLICT (email) DO UPDATE SET role = excluded.role, status = excluded.status;
INSERT INTO public.creator_accounts (id, created_at)
VALUES ('00000000-4691-4400-8000-000000000001', now());
INSERT INTO public.brands (
  id, account_id, name, slug, default_currency,
  paystack_subaccount_code, created_at, updated_at
) VALUES (
  '00000000-4691-4400-8000-000000000002',
  '00000000-4691-4400-8000-000000000001',
  'Issue 4691 Tester Brand', 'issue-4691-tester-brand', 'NGN',
  'ACCT_issue4691t', now(), now()
);

-- H (21) starts verified so its rooms can be authored, then moves to
-- pending_review. K (22) is the brand's own kitchen a room spot is
-- re-pointed at.
INSERT INTO public.venue_listings (
  id, brand_id, slug, name, lat, lng, venue_category, claim_status, google_place_id, place_pool_id
) VALUES
  ('00000000-4691-4400-8000-000000000021', '00000000-4691-4400-8000-000000000002',
   'issue4691t1', 'Issue 4691 T Hotel', 6.45, 3.48, 'stay', 'verified', NULL, NULL),
  ('00000000-4691-4400-8000-000000000022', '00000000-4691-4400-8000-000000000002',
   'issue4691t2', 'Issue 4691 T Kitchen', 6.46, 3.48, 'restaurant', 'verified', NULL, NULL),
  ('00000000-4691-4400-8000-000000000023', '00000000-4691-4400-8000-000000000002',
   'issue4691t3', 'Issue 4691 T Lodge', 6.47, 3.48, 'stay', 'pending_review', NULL, NULL),
  ('00000000-4691-4400-8000-000000000024', '00000000-4691-4400-8000-000000000002',
   'issue4691t4', 'Issue 4691 T Bistro', 6.48, 3.48, 'restaurant', 'pending_review', NULL, NULL),
  ('00000000-4691-4400-8000-000000000025', '00000000-4691-4400-8000-000000000002',
   'issue4691t5', 'Issue 4691 T Inn', 6.49, 3.48, 'stay', 'pending_review', NULL, NULL);

SELECT set_config('request.jwt.claim.sub', '00000000-4691-4400-8000-000000000001', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-4691-4400-8000-000000000001', 'role', 'authenticated')::text,
  true
);
SELECT set_config('role', 'authenticated', true);
DO $authoring$
BEGIN
  PERFORM public.biz_manage_stay_inventory(
    'save_settings', '00000000-4691-4400-8000-000000000021'::uuid,
    '{"propertyKind":"hotel","timezone":"Africa/Lagos","defaultBookingMode":"request","bookingState":"active"}'::jsonb,
    NULL, gen_random_uuid()
  );
  PERFORM public.biz_manage_stay_inventory(
    'create_offering', '00000000-4691-4400-8000-000000000021'::uuid,
    '{"kind":"room","name":"Garden Room","description":"Garden view","confirmationMode":"request","inventoryBasis":"exclusive_units","unitNamingMode":"named","quantity":3,"maxGuests":2,"maxAdults":2,"maxChildren":0,"units":[{"name":"Room 101"},{"name":"Room 102"},{"name":"Room 103"}]}'::jsonb,
    NULL, gen_random_uuid()
  );
END;
$authoring$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claims', '', true);

-- Table ordering ON through the legacy switch only (no stored row), written
-- with the mirror flag so no feature row is echoed.
SELECT set_config('mingla.issue_4490_mirror', 'on', true);
INSERT INTO public.venue_ordering_settings (venue_id, brand_id, ordering_enabled)
VALUES ('00000000-4691-4400-8000-000000000021', '00000000-4691-4400-8000-000000000002', true)
ON CONFLICT (venue_id) DO UPDATE SET ordering_enabled = true;
SELECT set_config('mingla.issue_4490_mirror', '', true);

-- Room 102's spot is re-pointed at the kitchen; Room 103 leaves service.
UPDATE public.qr_spots s
   SET serving_venue_id = '00000000-4691-4400-8000-000000000022'
  FROM public.stay_units u
 WHERE u.id = s.stay_unit_id AND s.kind = 'room_unit'
   AND u.venue_id = '00000000-4691-4400-8000-000000000021' AND u.name = 'Room 102';
UPDATE public.stay_units SET status = 'out_of_service'
 WHERE venue_id = '00000000-4691-4400-8000-000000000021' AND name = 'Room 103';

UPDATE public.venue_listings SET claim_status = 'pending_review'
 WHERE id = '00000000-4691-4400-8000-000000000021';

-- Menu on for H, 23, 24, 25. stays=false stored on 24 (a restaurant) and 25.
SELECT public.issue_4490_write_feature_row(v, 'menu', true, NULL, NULL, true)
FROM unnest(ARRAY[
  '00000000-4691-4400-8000-000000000021'::uuid,
  '00000000-4691-4400-8000-000000000023'::uuid,
  '00000000-4691-4400-8000-000000000024'::uuid,
  '00000000-4691-4400-8000-000000000025'::uuid]) AS v;
SELECT public.issue_4490_write_feature_row(v, 'stays', false, NULL, NULL, true)
FROM unnest(ARRAY[
  '00000000-4691-4400-8000-000000000024'::uuid,
  '00000000-4691-4400-8000-000000000025'::uuid]) AS v;

SELECT public.issue_4691_t_assert(
  public.issue_4691_t_row('00000000-4691-4400-8000-000000000021', 'room_service') = 'none'
  AND public.issue_4691_t_row('00000000-4691-4400-8000-000000000021', 'table_ordering') = 'none'
  AND public.issue_4490_venue_feature_on('00000000-4691-4400-8000-000000000021', 'table_ordering')
  AND public.issue_4691_t_spot('00000000-4691-4400-8000-000000000021', 'Room 101') = 'false@self'
  AND public.issue_4691_t_spot('00000000-4691-4400-8000-000000000021', 'Room 102') = 'false@other'
  AND public.issue_4691_t_spot('00000000-4691-4400-8000-000000000021', 'Room 103') = 'false@self',
  'T-0 H is pending with Table ordering on (derived), no Room service row, and three inactive spots (102 re-pointed, 103 out of service)');

-- Approve H as the admin through the real RPC.
SELECT set_config('request.jwt.claim.sub', '00000000-4691-4400-8000-000000000003', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-4691-4400-8000-000000000003', 'role', 'authenticated')::text,
  true
);
SELECT set_config('role', 'authenticated', true);
SELECT public.biz_review_venue_claim('00000000-4691-4400-8000-000000000021'::uuid, 'approve');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claims', '', true);

-- T-1
SELECT public.issue_4691_t_assert(
  public.issue_4691_t_row('00000000-4691-4400-8000-000000000021', 'room_service') = 'true/v1'
  AND public.issue_4691_t_row('00000000-4691-4400-8000-000000000021', 'table_ordering') = 'true/v1'
  AND (SELECT o.ordering_enabled FROM public.venue_ordering_settings o
        WHERE o.venue_id = '00000000-4691-4400-8000-000000000021'),
  'T-1 Table ordering that was on is frozen as a stored true row; ordering stays open; Room service on');

-- T-2
SELECT public.issue_4691_t_assert(
  public.issue_4691_t_spot('00000000-4691-4400-8000-000000000021', 'Room 101') = 'true@self'
  AND public.issue_4691_t_spot('00000000-4691-4400-8000-000000000021', 'Room 102') = 'false@other'
  AND public.issue_4691_t_spot('00000000-4691-4400-8000-000000000021', 'Room 103') = 'false@self',
  'T-2 only the active self-serving room spot lights up; the re-pointed and out-of-service spots stay off');

-- T-3: a second pending -> verified in the same transaction, raw writer.
UPDATE public.venue_listings SET claim_status = 'pending_review'
 WHERE id = '00000000-4691-4400-8000-000000000021';
UPDATE public.venue_listings SET claim_status = 'verified'
 WHERE id = '00000000-4691-4400-8000-000000000021';
SELECT public.issue_4691_t_assert(
  public.issue_4691_t_row('00000000-4691-4400-8000-000000000021', 'room_service') = 'true/v1'
  AND public.issue_4691_t_row('00000000-4691-4400-8000-000000000021', 'table_ordering') = 'true/v1',
  'T-3 the trigger firing again in the same transaction keeps both stored rows at v1');

-- T-4: the host switches Room service off, then another approval cycle.
SELECT public.issue_4490_write_feature_row(
  '00000000-4691-4400-8000-000000000021', 'room_service', false, NULL, NULL, true);
SELECT public.issue_4490_write_legacy_switch(
  '00000000-4691-4400-8000-000000000021', 'room_service', false);
UPDATE public.venue_listings SET claim_status = 'pending_review'
 WHERE id = '00000000-4691-4400-8000-000000000021';
UPDATE public.venue_listings SET claim_status = 'verified'
 WHERE id = '00000000-4691-4400-8000-000000000021';
SELECT public.issue_4691_t_assert(
  public.issue_4691_t_row('00000000-4691-4400-8000-000000000021', 'room_service') = 'false/v2'
  AND public.issue_4691_t_row('00000000-4691-4400-8000-000000000021', 'table_ordering') = 'true/v1'
  AND public.issue_4691_t_spot('00000000-4691-4400-8000-000000000021', 'Room 101') = 'false@self'
  AND (SELECT o.ordering_enabled FROM public.venue_ordering_settings o
        WHERE o.venue_id = '00000000-4691-4400-8000-000000000021'),
  'T-4 a host''s off survives a later approval in the same transaction; spots stay off; Table ordering keeps ordering open');

-- T-5, T-6, T-7: category and parent edges, raw writers.
UPDATE public.venue_listings SET claim_status = 'verified', venue_category = 'restaurant'
 WHERE id = '00000000-4691-4400-8000-000000000023';
UPDATE public.venue_listings SET claim_status = 'verified', venue_category = 'stay'
 WHERE id = '00000000-4691-4400-8000-000000000024';
UPDATE public.venue_listings SET claim_status = 'verified'
 WHERE id = '00000000-4691-4400-8000-000000000025';
SELECT public.issue_4691_t_assert(
  public.issue_4691_t_row('00000000-4691-4400-8000-000000000023', 'room_service') = 'none',
  'T-5 a Stay that becomes a restaurant in the approving UPDATE gets no Room service row');
SELECT public.issue_4691_t_assert(
  public.issue_4691_t_row('00000000-4691-4400-8000-000000000024', 'stays') LIKE 'true/%'
  AND public.issue_4691_t_row('00000000-4691-4400-8000-000000000024', 'room_service') = 'true/v1',
  'T-6 a restaurant that becomes a Stay in the approving UPDATE gets Room service (stays synced first)');
SELECT public.issue_4691_t_assert(
  public.issue_4691_t_row('00000000-4691-4400-8000-000000000025', 'room_service') = 'none',
  'T-7 a Stay with Menu on but Stays stored off gets no Room service row');

ROLLBACK;
