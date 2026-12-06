-- #4720 Host demo polish, items 8 and 9: executable PostgreSQL 17 proof.
--
-- MINGLA-INVARIANT: I-4720-LIVE-ROOM-KEEPS-A-COVER | issue #4720 | removing a live room's cover photo promotes the next ready photo (lowest sort order) to cover; only the last ready photo of a live room is refused with stay_live_cover_required; rooms that are not live remove freely.
-- MINGLA-INVARIANT: I-4720-NULL-POOL-GOOGLE-ID-CLAIMS | issue #4720 | biz_create_venue_listing accepts a place_pool row whose google_place_id is NULL when the client sends no Google id; a pool row with a Google id still refuses a blank or different id.
--
--   C-1 claim a pool row with a NULL google_place_id and no client id: passes.
--   C-2 claim a pool row with a Google id and a blank client id: still
--       place_pool_google_place_id_mismatch.
--   C-3 claim a pool row with a Google id and a different client id: still
--       place_pool_google_place_id_mismatch; the matching id passes.
--   S-1 removing the cover of a live room with three ready photos promotes the
--       remaining photo with the lowest sort order (exactly one cover left).
--   S-2 removing the only photo of a live room still raises
--       stay_live_cover_required (P0001) and deletes nothing.
--   S-3 removing the only (cover) photo of a draft room succeeds.
--
-- FAILS-ON-REVERT: run against the pre-#4720 definitions
-- (20281203004490 biz_create_venue_listing, #4134 + #4490-gaps
-- biz_manage_stay_inventory) and C-1 fails with
-- place_pool_google_place_id_mismatch and S-1 fails with
-- stay_live_cover_required.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4720_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4720 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at) VALUES
  ('47200000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'demo-polish-4720@example.test', now(), now());
INSERT INTO public.creator_accounts (id, email)
VALUES ('47200000-0000-4000-8000-000000000001', 'demo-polish-4720@example.test');
INSERT INTO public.brands (
  id, account_id, name, slug, default_currency, payment_provider,
  payment_country, pricing_region, pricing_currency
) VALUES (
  '47200000-0000-4000-9000-000000000010', '47200000-0000-4000-8000-000000000001',
  'Lantern Room 4720', 'lantern-room-4720', 'NGN', 'paystack', 'NG', 'NG', 'NGN'
);

INSERT INTO public.place_pool (id, google_place_id, name, lat, lng, is_active) VALUES
  ('47200000-0000-4000-a000-000000000001', NULL, 'Feeder place 4720', 6.43, 3.42, true),
  ('47200000-0000-4000-a000-000000000002', 'ChIJissue4720GooglePlaceA', 'Google place 4720', 6.44, 3.43, true);

-- Item 9: claim with a NULL pool google_place_id.
DO $claim$
DECLARE
  v_hours jsonb := '[
    {"weekday":0,"open_time":"09:00","close_time":"17:00","is_closed":false},
    {"weekday":1,"open_time":"09:00","close_time":"17:00","is_closed":false},
    {"weekday":2,"open_time":"09:00","close_time":"17:00","is_closed":false},
    {"weekday":3,"open_time":"09:00","close_time":"17:00","is_closed":false},
    {"weekday":4,"open_time":"09:00","close_time":"17:00","is_closed":false},
    {"weekday":5,"open_time":"10:00","close_time":"16:00","is_closed":false},
    {"weekday":6,"open_time":null,"close_time":null,"is_closed":true}]'::jsonb;
  v_venue uuid;
  v_blank text;
  v_err text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '47200000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claims', json_build_object(
    'sub', '47200000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

  FOREACH v_blank IN ARRAY ARRAY['', '   '] LOOP
    v_venue := NULL;
    BEGIN
      v_venue := public.biz_create_venue_listing(
        '47200000-0000-4000-9000-000000000010', 'Feeder claim 4720',
        CASE WHEN v_blank = '' THEN 'feeder4720a' ELSE 'feeder4720b' END,
        'A claimed feeder place.', v_blank, 6.43, 3.42, 'Lagos', 'NG',
        '1 Feeder Street', 'restaurant', 'demo-polish-4720@example.test', '+2348031234567',
        '', '', v_hours, '47200000-0000-4000-a000-000000000001');
      -- Roll the row back so the next spelling claims the same pool row.
      RAISE EXCEPTION 't4720_rollback:%', v_venue;
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
    END;
    PERFORM public.t4720_ok(v_err LIKE 't4720_rollback:%' AND v_err <> 't4720_rollback:',
      format('C-1 a NULL-google-id pool row is claimed with client id %L (got %s)', v_blank, v_err));
  END LOOP;

  v_err := NULL;
  BEGIN
    PERFORM public.biz_create_venue_listing(
      '47200000-0000-4000-9000-000000000010', 'Google claim 4720', 'google4720a',
      'A claimed Google place.', '', 6.44, 3.43, 'Lagos', 'NG',
      '2 Google Street', 'restaurant', 'demo-polish-4720@example.test', '+2348031234567',
      '', '', v_hours, '47200000-0000-4000-a000-000000000002');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM public.t4720_ok(v_err = 'place_pool_google_place_id_mismatch',
    'C-2 a pool row with a Google id still refuses a blank client id');

  v_err := NULL;
  BEGIN
    PERFORM public.biz_create_venue_listing(
      '47200000-0000-4000-9000-000000000010', 'Google claim 4720', 'google4720b',
      'A claimed Google place.', 'ChIJissue4720SomethingElse', 6.44, 3.43, 'Lagos', 'NG',
      '2 Google Street', 'restaurant', 'demo-polish-4720@example.test', '+2348031234567',
      '', '', v_hours, '47200000-0000-4000-a000-000000000002');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM public.t4720_ok(v_err = 'place_pool_google_place_id_mismatch',
    'C-3a a pool row with a Google id still refuses a different client id');

  v_venue := public.biz_create_venue_listing(
    '47200000-0000-4000-9000-000000000010', 'Google claim 4720', 'google4720c',
    'A claimed Google place.', ' ChIJissue4720GooglePlaceA ', 6.44, 3.43, 'Lagos', 'NG',
    '2 Google Street', 'restaurant', 'demo-polish-4720@example.test', '+2348031234567',
    '', '', v_hours, '47200000-0000-4000-a000-000000000002');
  PERFORM public.t4720_ok(v_venue IS NOT NULL,
    'C-3b a pool row with a Google id is claimed with the matching id');

  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$claim$;

-- Item 8: live room cover removal.
INSERT INTO public.venue_listings (
  id, brand_id, slug, name, lat, lng, venue_category, claim_status, country_code
) VALUES (
  '47200000-0000-4000-9000-0000000000a1', '47200000-0000-4000-9000-000000000010',
  'stay4720', 'Lantern Room Stay 4720', 6.45, 3.41, 'stay', 'verified', 'NG'
);
INSERT INTO public.stay_offerings (
  id, venue_id, brand_id, kind, name, status, confirmation_mode, inventory_basis,
  quantity, max_adults, max_children
) VALUES
  ('47200000-0000-4000-b000-000000000001', '47200000-0000-4000-9000-0000000000a1',
   '47200000-0000-4000-9000-000000000010', 'room', 'Live room, three photos', 'draft',
   'instant', 'pooled_units', 1, 2, 0),
  ('47200000-0000-4000-b000-000000000002', '47200000-0000-4000-9000-0000000000a1',
   '47200000-0000-4000-9000-000000000010', 'room', 'Live room, one photo', 'draft',
   'instant', 'pooled_units', 1, 2, 0),
  ('47200000-0000-4000-b000-000000000003', '47200000-0000-4000-9000-0000000000a1',
   '47200000-0000-4000-9000-000000000010', 'room', 'Draft room, one photo', 'draft',
   'instant', 'pooled_units', 1, 2, 0);

-- Media: (offering suffix, media suffix, sort order, is_cover).
--   room 1: m1 sort 0 cover, m2 sort 2, m3 sort 1 -> m3 is promoted.
--   room 2: m4 sort 0 cover (only photo).
--   room 3: m5 sort 0 cover (only photo).
INSERT INTO storage.objects (id, bucket_id, name, metadata)
SELECT ('47200000-0000-4000-e000-00000000000' || m.n)::uuid, 'brand_covers',
       '47200000-0000-4000-9000-000000000010/stay/room-4720-' || m.n || '.jpg',
       '{"mimetype":"image/jpeg","size":1024}'::jsonb
FROM generate_series(1, 5) AS m(n);
INSERT INTO public.stay_offering_media (
  id, offering_id, brand_id, venue_id, storage_object_id, storage_bucket_id,
  storage_object_name, mime_type, byte_size, sort_order, is_cover
)
SELECT ('47200000-0000-4000-d000-00000000000' || v.n)::uuid,
       ('47200000-0000-4000-b000-00000000000' || v.room)::uuid,
       '47200000-0000-4000-9000-000000000010', '47200000-0000-4000-9000-0000000000a1',
       ('47200000-0000-4000-e000-00000000000' || v.n)::uuid, 'brand_covers',
       '47200000-0000-4000-9000-000000000010/stay/room-4720-' || v.n || '.jpg',
       'image/jpeg', 1024, v.sort_order, v.is_cover
FROM (VALUES (1, 1, 0, true), (2, 1, 2, false), (3, 1, 1, false),
             (4, 2, 0, true), (5, 3, 0, true)) AS v(n, room, sort_order, is_cover);
UPDATE public.stay_offerings SET status = 'live'
WHERE id IN ('47200000-0000-4000-b000-000000000001', '47200000-0000-4000-b000-000000000002');

DO $cover$
DECLARE
  v_state text;
  v_err text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '47200000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claims', json_build_object(
    'sub', '47200000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

  PERFORM public.biz_manage_stay_inventory('remove_media',
    '47200000-0000-4000-9000-0000000000a1',
    '{"mediaId":"47200000-0000-4000-d000-000000000001"}'::jsonb,
    (SELECT version FROM public.stay_offerings WHERE id = '47200000-0000-4000-b000-000000000001'),
    NULL);
  PERFORM public.t4720_ok(
    NOT EXISTS (SELECT 1 FROM public.stay_offering_media WHERE id = '47200000-0000-4000-d000-000000000001')
    AND (SELECT is_cover FROM public.stay_offering_media WHERE id = '47200000-0000-4000-d000-000000000003')
    AND NOT (SELECT is_cover FROM public.stay_offering_media WHERE id = '47200000-0000-4000-d000-000000000002')
    AND (SELECT count(*) FROM public.stay_offering_media
         WHERE offering_id = '47200000-0000-4000-b000-000000000001' AND is_cover AND status = 'ready') = 1
    AND (SELECT status FROM public.stay_offerings WHERE id = '47200000-0000-4000-b000-000000000001') = 'live',
    'S-1 removing a live room''s cover promotes the remaining photo with the lowest sort order');

  v_state := NULL;
  BEGIN
    PERFORM public.biz_manage_stay_inventory('remove_media',
      '47200000-0000-4000-9000-0000000000a1',
      '{"mediaId":"47200000-0000-4000-d000-000000000004"}'::jsonb,
      (SELECT version FROM public.stay_offerings WHERE id = '47200000-0000-4000-b000-000000000002'),
      NULL);
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLSTATE;
    v_err := SQLERRM;
  END;
  PERFORM public.t4720_ok(
    v_state = 'P0001' AND v_err = 'stay_live_cover_required'
    AND EXISTS (SELECT 1 FROM public.stay_offering_media
                WHERE id = '47200000-0000-4000-d000-000000000004' AND is_cover),
    'S-2 removing the last photo of a live room is still refused with stay_live_cover_required');

  PERFORM public.biz_manage_stay_inventory('remove_media',
    '47200000-0000-4000-9000-0000000000a1',
    '{"mediaId":"47200000-0000-4000-d000-000000000005"}'::jsonb,
    (SELECT version FROM public.stay_offerings WHERE id = '47200000-0000-4000-b000-000000000003'),
    NULL);
  PERFORM public.t4720_ok(
    NOT EXISTS (SELECT 1 FROM public.stay_offering_media
                WHERE offering_id = '47200000-0000-4000-b000-000000000003'),
    'S-3 removing the only photo of a draft room succeeds');

  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$cover$;

ROLLBACK;
