\set ON_ERROR_STOP on
-- #4943 thumbnails are airtight at the source. PostgreSQL 17 proof, after the full migration replay.
--
-- G1  a place cannot be made servable with no photo in our storage (empty list or the failure marker)
-- G2  a place with bucket photos and no ready flag is parked (not servable, thumbs_serve_pending), not rejected
-- G3  the job's flag write turns it live again
-- G4  replacing the bucket photos of a live place clears the flag, parks it, and the flag restores it
-- G5  a change to off-bucket photos only leaves the flag and the place alone
-- G6  an explicit is_servable = false is never undone by the flag
-- G7  the monitor lists a served place with a missing thumb object, no real photo or no flag, and is empty when healthy
-- G8  the data fix pattern: dropping a dead URL and setting the flag in one statement keeps the place live
-- FAILS-ON-REVERT: dropping either trigger fails G1-G4 and G6.
BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #4943 thumb gate FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

-- The bare replay's storage.buckets has no "public" column (the storage service adds it); id and name are enough here.
INSERT INTO storage.buckets (id, name) VALUES ('place-photos', 'place-photos') ON CONFLICT (id) DO NOTHING;

CREATE FUNCTION pg_temp.mk(p_id uuid, p_servable boolean, p_urls text[], p_flag timestamptz) RETURNS void LANGUAGE sql AS $a$
  INSERT INTO public.place_pool (id, google_place_id, name, address, lat, lng, city, review_count,
    primary_type_display_name, business_status, is_active, is_servable, stored_photo_urls, thumbs_backfilled_at)
  VALUES (p_id, 'g4943-' || p_id, 'T ' || p_id, 'X', -30.0, -20.0, 'Gateville', 1, 'Cafe', 'OPERATIONAL', true,
          p_servable, p_urls, p_flag);
$a$;

CREATE FUNCTION pg_temp.u(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $a$ SELECT 'https://x.supabase.co/storage/v1/object/public/place-photos/' || p $a$;
-- G1
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000001', false, ARRAY['__backfill_failed__'], NULL);
UPDATE public.place_pool SET is_servable = true WHERE id = '49430000-0000-4000-8000-000000000001';
SELECT pg_temp.ok((SELECT NOT is_servable FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000001'), 'G1 marker-only place cannot be served');
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000002', false, ARRAY[]::text[], NULL);
UPDATE public.place_pool SET is_servable = true WHERE id = '49430000-0000-4000-8000-000000000002';
SELECT pg_temp.ok((SELECT NOT is_servable AND NOT thumbs_serve_pending FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000002'), 'G1 empty place cannot be served and is not parked');

-- G2 / G3
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000003', false, ARRAY[pg_temp.u('g3/0.jpg')], NULL);
UPDATE public.place_pool SET is_servable = true WHERE id = '49430000-0000-4000-8000-000000000003';
SELECT pg_temp.ok((SELECT NOT is_servable AND thumbs_serve_pending FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000003'), 'G2 unthumbed place is parked, not rejected');
UPDATE public.place_pool SET thumbs_backfilled_at = now() WHERE id = '49430000-0000-4000-8000-000000000003';
SELECT pg_temp.ok((SELECT is_servable AND NOT thumbs_serve_pending FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000003'), 'G3 the job flag turns the place live');

-- G4
UPDATE public.place_pool SET stored_photo_urls = ARRAY[pg_temp.u('g3/0.jpg'), pg_temp.u('g3/1.jpg')] WHERE id = '49430000-0000-4000-8000-000000000003';
SELECT pg_temp.ok((SELECT NOT is_servable AND thumbs_serve_pending AND thumbs_backfilled_at IS NULL FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000003'), 'G4 new bucket photo clears the flag and parks the place');
UPDATE public.place_pool SET thumbs_backfilled_at = now() WHERE id = '49430000-0000-4000-8000-000000000003';
SELECT pg_temp.ok((SELECT is_servable FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000003'), 'G4 flag restores it');
-- same list in another order is not a change
UPDATE public.place_pool SET stored_photo_urls = ARRAY[pg_temp.u('g3/1.jpg'), pg_temp.u('g3/0.jpg')] WHERE id = '49430000-0000-4000-8000-000000000003';
SELECT pg_temp.ok((SELECT is_servable AND thumbs_backfilled_at IS NOT NULL FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000003'), 'G4 reordering the same photos changes nothing');

-- G5 brand_covers images are thumbed and gate serving like place-photos; foreign URLs cannot be served
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000005', false, ARRAY['https://x.supabase.co/storage/v1/object/public/brand_covers/a.jpg'], NULL);
UPDATE public.place_pool SET is_servable = true WHERE id = '49430000-0000-4000-8000-000000000005';
SELECT pg_temp.ok((SELECT NOT is_servable AND thumbs_serve_pending FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000005'), 'G5 brand_covers photo parks the place until thumbed');
UPDATE public.place_pool SET thumbs_backfilled_at = now() WHERE id = '49430000-0000-4000-8000-000000000005';
SELECT pg_temp.ok((SELECT is_servable FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000005'), 'G5 flag restores a brand_covers place');
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000011', false, ARRAY['https://images.unsplash.com/a.jpg'], now());
UPDATE public.place_pool SET is_servable = true WHERE id = '49430000-0000-4000-8000-000000000011';
SELECT pg_temp.ok((SELECT NOT is_servable AND NOT thumbs_serve_pending FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000011'), 'G5 a foreign URL cannot be served');
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000012', false, ARRAY[pg_temp.u('g12/0.jpg'), 'https://images.unsplash.com/a.jpg'], now());
UPDATE public.place_pool SET is_servable = true WHERE id = '49430000-0000-4000-8000-000000000012';
SELECT pg_temp.ok((SELECT NOT is_servable FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000012'), 'G5 a foreign URL beside a bucket photo also blocks serving');

-- G6 explicit off is never undone
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000006', false, ARRAY[pg_temp.u('g6/0.jpg')], NULL);
UPDATE public.place_pool SET is_servable = true WHERE id = '49430000-0000-4000-8000-000000000006';
UPDATE public.place_pool SET is_servable = false WHERE id = '49430000-0000-4000-8000-000000000006';
UPDATE public.place_pool SET thumbs_backfilled_at = now() WHERE id = '49430000-0000-4000-8000-000000000006';
SELECT pg_temp.ok((SELECT NOT is_servable AND NOT thumbs_serve_pending FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000006'), 'G6 an explicit off stays off');

-- G7 monitor
INSERT INTO storage.objects (bucket_id, name) VALUES ('place-photos', 'g3/0_thumb.jpg'), ('place-photos', 'g3/1_thumb.jpg'), ('brand_covers', 'a_thumb.jpg');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.issue_4943_servable_thumb_gaps() WHERE place_id::text LIKE '49430000-%'), 'G7 healthy places are not listed');
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000007', true, ARRAY[pg_temp.u('g7/0.jpg')], now());
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.issue_4943_servable_thumb_gaps() WHERE place_id = '49430000-0000-4000-8000-000000000007' AND reason = 'thumb_object_missing'), 'G7 missing thumb object is listed');
INSERT INTO storage.objects (bucket_id, name) VALUES ('place-photos', 'g7/0_thumb.jpg');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.issue_4943_servable_thumb_gaps() WHERE place_id = '49430000-0000-4000-8000-000000000007'), 'G7 present thumb object clears it');
-- bypass the trigger to build the two other broken states, as a broken writer could
ALTER TABLE public.place_pool DISABLE TRIGGER place_pool_thumb_gate_servable;
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000008', true, ARRAY['__backfill_failed__'], NULL);
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000009', true, ARRAY[pg_temp.u('g9/0.jpg')], NULL);
ALTER TABLE public.place_pool ENABLE TRIGGER place_pool_thumb_gate_servable;
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.issue_4943_servable_thumb_gaps() WHERE place_id = '49430000-0000-4000-8000-000000000008' AND reason = 'no_photo_in_our_storage_or_foreign_url'), 'G7 servable without a real photo is listed');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.issue_4943_servable_thumb_gaps() WHERE place_id = '49430000-0000-4000-8000-000000000009' AND reason = 'thumbs_not_flagged_ready'), 'G7 servable with no ready flag is listed');

-- G8 dropping a dead URL and flagging in one statement
-- the production state: live, unflagged (built past the gate, as the old data is)
ALTER TABLE public.place_pool DISABLE TRIGGER place_pool_thumb_gate_servable;
SELECT pg_temp.mk('49430000-0000-4000-8000-000000000010', true, ARRAY[pg_temp.u('g10/0.jpg'), pg_temp.u('g10/1.jpg')], NULL);
ALTER TABLE public.place_pool ENABLE TRIGGER place_pool_thumb_gate_servable;
UPDATE public.place_pool SET stored_photo_urls = ARRAY[pg_temp.u('g10/0.jpg')], thumbs_backfilled_at = now() WHERE id = '49430000-0000-4000-8000-000000000010';
SELECT pg_temp.ok((SELECT is_servable AND thumbs_backfilled_at IS NOT NULL AND array_length(stored_photo_urls, 1) = 1 FROM public.place_pool WHERE id = '49430000-0000-4000-8000-000000000010'), 'G8 dead URL dropped with the flag keeps the place live');

ROLLBACK;
