-- MINGLA-INVARIANT: I-4844-GIG-ZONE-ONE-OWNER | issue #4844 | every gig time writer reads typed times in issue_4844_listing_zone (event zone, then the brand's default_timezone, then UTC), and issue_3872_gig_timezone returns the same zone
-- issue #4844 — a creator gig's typed due time is read in the listing's zone
-- (20290112014844_issue_4844_gig_due_time_zone.sql).
-- Run after the full migration chain on PostgreSQL 17.
--
--   Z-00  issue_4844_listing_zone: owner-only grants, definer, pinned search_path
--   Z-01  5' correction: the 3 production gigs stored with UTC clock times move
--         to Lagos time, post_by is the local day, a gig not on the list and a
--         listed gig edited since are left alone
--   Z-02  a second run changes nothing
--   Z-03  gig_save: a venue gig on a Lagos brand stores 18:00 as 17:00Z, shoot
--         19:00 as 18:00Z; an event gig uses the event's zone; a brand with no
--         zone reads as UTC; issue_3872_gig_timezone agrees each time
\set ON_ERROR_STOP on

-------------------------------------------------------------------------------
-- Fixtures, committed: the migration file has its own BEGIN/COMMIT.
-------------------------------------------------------------------------------
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id,email) VALUES
  ('48440000-0000-4000-8000-0000000000a1','i4844-host@mingla.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,default_timezone) VALUES
  ('48440000-0000-4000-8000-0000000000b1','48440000-0000-4000-8000-0000000000a1','Issue 4844 Lagos Host','i4844-lagos','NGN','Africa/Lagos'),
  ('48440000-0000-4000-8000-0000000000b2','48440000-0000-4000-8000-0000000000a1','Issue 4844 No Zone Host','i4844-nozone','NGN',NULL);
INSERT INTO public.seeding_cities(id,google_place_id,name,country,country_code,center_lat,center_lng,bbox_sw_lat,bbox_sw_lng,bbox_ne_lat,bbox_ne_lng,is_live_for_consumers) VALUES
  ('48440000-0000-4000-8000-0000000000c1','i4844-city','Zone City','Nigeria','NG',6.5,3.4,6.4,3.3,6.6,3.5,true);
INSERT INTO public.venue_listings(id,brand_id,slug,name,lat,lng,venue_category,claim_status) VALUES
  ('48440000-0000-4000-8000-0000000000d1','48440000-0000-4000-8000-0000000000b1','i4844venue','Issue 4844 Venue',6.45,3.47,'restaurant','verified'),
  ('48440000-0000-4000-8000-0000000000d2','48440000-0000-4000-8000-0000000000b2','i4844venuenozone','Issue 4844 Venue Two',6.45,3.47,'restaurant','verified');
INSERT INTO public.events(id,brand_id,title,slug,status,published_at,timezone) VALUES
  ('48440000-0000-4000-8000-0000000000e1','48440000-0000-4000-8000-0000000000b1','Issue 4844 Night','i4844-night','scheduled',now(),'America/New_York');
-- The 3 production gigs as read on 10 Dec 2026, plus a control gig with the
-- same stored due time that is not on the list.
INSERT INTO public.gigs(id,brand_id,listing_kind,listing_id,title_public,brief_public,format_key,deliverables,city_id,category,
  shoot_window_start,shoot_window_end,post_by,video_due_at,shoot_at,pay_up_to_minor,currency,slots,status,created_by) VALUES
  ('87d3f82a-7801-46fa-a981-a8c141be4d52','48440000-0000-4000-8000-0000000000b1','venue','48440000-0000-4000-8000-0000000000d1',
   'A night out video','Show a relaxed evening out with music, drinks and the view across the city.','date_idea','["1 reel"]'::jsonb,
   '48440000-0000-4000-8000-0000000000c1','nightlife','2026-11-18','2026-11-18','2026-11-26','2026-11-26 18:00+00','2026-11-18 19:00+00',20000,'NGN',1,'open','48440000-0000-4000-8000-0000000000a1'),
  ('c81c4762-62fd-49d5-9aed-47a6621b2cda','48440000-0000-4000-8000-0000000000b1','venue','48440000-0000-4000-8000-0000000000d1',
   'A night out video two','Show a relaxed evening out with music, drinks and the view across the city.','date_idea','["1 reel"]'::jsonb,
   '48440000-0000-4000-8000-0000000000c1','nightlife','2026-11-18','2026-11-18','2026-11-19','2026-11-19 19:39+00','2026-11-18 18:39+00',20000,'NGN',1,'open','48440000-0000-4000-8000-0000000000a1'),
  ('1e90416d-aa7d-4006-a293-fddd70b9234d','48440000-0000-4000-8000-0000000000b1','venue','48440000-0000-4000-8000-0000000000d1',
   'A test gig for due times','Show a relaxed evening out with music, drinks and the view across the city.','date_idea','["1 reel"]'::jsonb,
   '48440000-0000-4000-8000-0000000000c1','nightlife','2026-12-20','2026-12-30','2026-12-30','2026-12-30 18:00+00',NULL,20000,'NGN',1,'open','48440000-0000-4000-8000-0000000000a1'),
  ('48440000-0000-4000-8000-0000000000f9','48440000-0000-4000-8000-0000000000b1','venue','48440000-0000-4000-8000-0000000000d1',
   'A control gig not listed','Show a relaxed evening out with music, drinks and the view across the city.','date_idea','["1 reel"]'::jsonb,
   '48440000-0000-4000-8000-0000000000c1','nightlife','2026-11-18','2026-11-18','2026-11-26','2026-11-26 18:00+00','2026-11-18 19:00+00',20000,'NGN',1,'open','48440000-0000-4000-8000-0000000000a1');
SET LOCAL session_replication_role = origin;
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'creator_gigs_enabled';
COMMIT;

-------------------------------------------------------------------------------
-- Z-00 the zone owner's grants and shape.
-------------------------------------------------------------------------------
DO $z00$
DECLARE r record;
BEGIN
  SELECT p.prosecdef, p.proconfig INTO r FROM pg_proc p WHERE p.oid='public.issue_4844_listing_zone(text,uuid,uuid)'::regprocedure;
  IF NOT r.prosecdef OR NOT ('search_path=public, pg_temp' = ANY(r.proconfig)) THEN
    RAISE EXCEPTION 'Z-00 FAIL: issue_4844_listing_zone is not a definer with a pinned search_path: % %', r.prosecdef, r.proconfig;
  END IF;
  IF has_function_privilege('anon','public.issue_4844_listing_zone(text,uuid,uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.issue_4844_listing_zone(text,uuid,uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.issue_4844_listing_zone(text,uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Z-00 FAIL: issue_4844_listing_zone grants';
  END IF;
  IF has_function_privilege('authenticated','public.issue_3872_gig_timezone(uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.gig_save(jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'Z-00 FAIL: issue_3872_gig_timezone or gig_save grants changed';
  END IF;
  IF public.issue_4844_listing_zone('venue','48440000-0000-4000-8000-0000000000d1','48440000-0000-4000-8000-0000000000b1') <> 'Africa/Lagos'
     OR public.issue_4844_listing_zone('event','48440000-0000-4000-8000-0000000000e1','48440000-0000-4000-8000-0000000000b1') <> 'America/New_York'
     OR public.issue_4844_listing_zone('venue','48440000-0000-4000-8000-0000000000d2','48440000-0000-4000-8000-0000000000b2') <> 'UTC'
     OR public.issue_4844_listing_zone('event',gen_random_uuid(),'48440000-0000-4000-8000-0000000000b1') <> 'Africa/Lagos' THEN
    RAISE EXCEPTION 'Z-00 FAIL: zone order is not event, brand, UTC';
  END IF;
  RAISE NOTICE 'Z-00 PASS';
END;
$z00$;

-------------------------------------------------------------------------------
-- Z-01 the correction moves the 3 listed gigs only.
-------------------------------------------------------------------------------
\ir ../20290112014844_issue_4844_gig_due_time_zone.sql

CREATE TEMP TABLE t4844_after AS SELECT id, video_due_at, shoot_at, post_by, updated_at FROM public.gigs
 WHERE id IN ('87d3f82a-7801-46fa-a981-a8c141be4d52','c81c4762-62fd-49d5-9aed-47a6621b2cda','1e90416d-aa7d-4006-a293-fddd70b9234d','48440000-0000-4000-8000-0000000000f9');

DO $z01$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('87d3f82a-7801-46fa-a981-a8c141be4d52'::uuid, '2026-11-26 17:00+00'::timestamptz, '2026-11-18 18:00+00'::timestamptz, DATE '2026-11-26'),
      ('c81c4762-62fd-49d5-9aed-47a6621b2cda'::uuid, '2026-11-19 18:39+00'::timestamptz, '2026-11-18 17:39+00'::timestamptz, DATE '2026-11-19'),
      ('1e90416d-aa7d-4006-a293-fddd70b9234d'::uuid, '2026-12-30 17:00+00'::timestamptz, NULL::timestamptz, DATE '2026-12-30'),
      ('48440000-0000-4000-8000-0000000000f9'::uuid, '2026-11-26 18:00+00'::timestamptz, '2026-11-18 19:00+00'::timestamptz, DATE '2026-11-26')) w(id, due, shoot, post_by)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM t4844_after a WHERE a.id=r.id AND a.video_due_at=r.due
                     AND a.shoot_at IS NOT DISTINCT FROM r.shoot AND a.post_by=r.post_by) THEN
      RAISE EXCEPTION 'Z-01 FAIL: gig % is %, want due % shoot % post_by %', r.id,
        (SELECT row_to_json(a) FROM t4844_after a WHERE a.id=r.id), r.due, r.shoot, r.post_by;
    END IF;
  END LOOP;
  RAISE NOTICE 'Z-01 PASS: the 3 listed gigs read 6 PM Lagos; the control gig is unchanged';
END;
$z01$;

-------------------------------------------------------------------------------
-- Z-02 a second run changes nothing.
-------------------------------------------------------------------------------
\ir ../20290112014844_issue_4844_gig_due_time_zone.sql

DO $z02$
BEGIN
  IF EXISTS (SELECT 1 FROM t4844_after a JOIN public.gigs g ON g.id=a.id
              WHERE (g.video_due_at, g.shoot_at, g.post_by, g.updated_at) IS DISTINCT FROM (a.video_due_at, a.shoot_at, a.post_by, a.updated_at)) THEN
    RAISE EXCEPTION 'Z-02 FAIL: a second run changed a gig';
  END IF;
  RAISE NOTICE 'Z-02 PASS: a second run changes nothing';
END;
$z02$;
DROP TABLE t4844_after;
-- The CI migrations lane runs every suite in one database. Re-applying
-- 20290112014844 above put its older gig_save back; restore the latest body
-- (20290114014844) so Z-03 and every later suite see the chain's gig_save.
\ir ../20290114014844_issue_4844_gig_today_in_listing_zone.sql

-------------------------------------------------------------------------------
-- Z-03 gig_save reads typed times in the listing's zone. Rolls back.
-------------------------------------------------------------------------------
BEGIN;
CREATE FUNCTION pg_temp.act(p_user uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
         set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
$$;

DO $z03$
DECLARE
  v_host constant uuid := '48440000-0000-4000-8000-0000000000a1';
  v_day date := current_date + 10;
  v_base jsonb; v_r jsonb; v_g public.gigs;
BEGIN
  PERFORM pg_temp.act(v_host);
  v_base := jsonb_build_object('brand_id','48440000-0000-4000-8000-0000000000b1','listing_kind','venue','listing_id','48440000-0000-4000-8000-0000000000d1',
    'title_public','An evening rooftop reel','brief_public','Show a relaxed evening on a rooftop with music, drinks and the view across the city.',
    'format_key','date_idea','deliverables','[{"platform":"instagram","kind":"reel","count":1}]'::jsonb,'city_id','48440000-0000-4000-8000-0000000000c1',
    'category','experience','shoot_window_start',v_day,'shoot_window_end',v_day,
    'shoot_at',to_char(v_day,'YYYY-MM-DD')||'T19:00','video_due_at',to_char(v_day+2,'YYYY-MM-DD')||'T18:00',
    'pay_up_to_minor',20000,'currency','NGN','slots',1,'status','open');

  -- A venue gig on a Lagos brand: 6 PM Lagos is 17:00Z.
  v_r := public.gig_save(v_base);
  IF (v_r->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'Z-03 FAIL: venue save %', v_r; END IF;
  SELECT * INTO v_g FROM public.gigs WHERE id=(v_r->>'id')::uuid;
  IF v_g.video_due_at <> ((v_day+2)+time '17:00') AT TIME ZONE 'UTC'
     OR v_g.shoot_at <> (v_day+time '18:00') AT TIME ZONE 'UTC'
     OR v_g.post_by <> v_day+2 THEN
    RAISE EXCEPTION 'Z-03 FAIL: venue gig stored due % shoot % post_by %', v_g.video_due_at, v_g.shoot_at, v_g.post_by;
  END IF;
  IF public.issue_3872_gig_timezone(v_g.id) <> 'Africa/Lagos' THEN RAISE EXCEPTION 'Z-03 FAIL: gig timezone for the venue gig'; END IF;

  -- An event gig: the event's own zone wins over the brand's.
  v_r := public.gig_save(v_base || jsonb_build_object('listing_kind','event','listing_id','48440000-0000-4000-8000-0000000000e1'));
  IF (v_r->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'Z-03 FAIL: event save %', v_r; END IF;
  SELECT * INTO v_g FROM public.gigs WHERE id=(v_r->>'id')::uuid;
  IF v_g.video_due_at <> ((v_day+2)+time '18:00') AT TIME ZONE 'America/New_York'
     OR v_g.shoot_at <> (v_day+time '19:00') AT TIME ZONE 'America/New_York' THEN
    RAISE EXCEPTION 'Z-03 FAIL: event gig stored due % shoot %', v_g.video_due_at, v_g.shoot_at;
  END IF;
  IF public.issue_3872_gig_timezone(v_g.id) <> 'America/New_York' THEN RAISE EXCEPTION 'Z-03 FAIL: gig timezone for the event gig'; END IF;

  -- A brand with no zone: typed times read as UTC.
  v_r := public.gig_save(v_base || jsonb_build_object('brand_id','48440000-0000-4000-8000-0000000000b2','listing_id','48440000-0000-4000-8000-0000000000d2'));
  IF (v_r->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'Z-03 FAIL: no-zone save %', v_r; END IF;
  SELECT * INTO v_g FROM public.gigs WHERE id=(v_r->>'id')::uuid;
  IF v_g.video_due_at <> ((v_day+2)+time '18:00') AT TIME ZONE 'UTC' THEN
    RAISE EXCEPTION 'Z-03 FAIL: no-zone gig stored due %', v_g.video_due_at;
  END IF;
  IF public.issue_3872_gig_timezone(v_g.id) <> 'UTC' THEN RAISE EXCEPTION 'Z-03 FAIL: gig timezone for the no-zone gig'; END IF;

  -- An explicit offset is kept as sent.
  v_r := public.gig_save(v_base || jsonb_build_object('video_due_at',to_char(v_day+2,'YYYY-MM-DD')||'T18:00Z'));
  IF (v_r->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'Z-03 FAIL: offset save %', v_r; END IF;
  SELECT * INTO v_g FROM public.gigs WHERE id=(v_r->>'id')::uuid;
  IF v_g.video_due_at <> ((v_day+2)+time '18:00') AT TIME ZONE 'UTC' THEN
    RAISE EXCEPTION 'Z-03 FAIL: an explicit offset was re-read: %', v_g.video_due_at;
  END IF;
  PERFORM pg_temp.act(NULL);
  RAISE NOTICE 'Z-03 PASS: gig_save reads typed times in the listing zone';
END;
$z03$;
ROLLBACK;
