-- MINGLA-INVARIANT: I-4844-GIG-TODAY-IN-LISTING-ZONE | issue #4844 | gig_save checks a shoot window against today in the listing's zone (issue_4844_listing_zone), never the server's UTC day
-- issue #4844 follow-up — a gig's shoot window is checked against the
-- listing's today (20290114014844_issue_4844_gig_today_in_listing_zone.sql).
-- Run after the full migration chain on PostgreSQL 17.
--
-- Two venue brands sit on either side of the date line: UTC-12 and UTC+14.
-- At any UTC hour at least one of them is on a different day from UTC, so
-- every run proves the check is not current_date.
--
--   T-00  gig_save keeps its grants, definer and pinned search_path
--   T-01  for each zone: a window starting on the listing's today saves; a
--         window starting the listing's yesterday is shoot_window_in_past; a
--         window ending the listing's yesterday is shoot_window_in_past
\set ON_ERROR_STOP on

-- The CI migrations lane runs every suite in one database, and an earlier
-- suite may have re-applied an older gig_save. Apply this migration's body
-- first (CREATE OR REPLACE, so a second apply changes nothing).
\ir ../20290114014844_issue_4844_gig_today_in_listing_zone.sql

BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id,email) VALUES
  ('48441000-0000-4000-8000-0000000000a1','i4844t-host@mingla.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,default_timezone) VALUES
  ('48441000-0000-4000-8000-0000000000b1','48441000-0000-4000-8000-0000000000a1','Issue 4844 West Host','i4844t-west','NGN','Etc/GMT+12'),
  ('48441000-0000-4000-8000-0000000000b2','48441000-0000-4000-8000-0000000000a1','Issue 4844 East Host','i4844t-east','NGN','Pacific/Kiritimati');
INSERT INTO public.seeding_cities(id,google_place_id,name,country,country_code,center_lat,center_lng,bbox_sw_lat,bbox_sw_lng,bbox_ne_lat,bbox_ne_lng,is_live_for_consumers) VALUES
  ('48441000-0000-4000-8000-0000000000c1','i4844t-city','Today City','Nigeria','NG',6.5,3.4,6.4,3.3,6.6,3.5,true);
INSERT INTO public.venue_listings(id,brand_id,slug,name,lat,lng,venue_category,claim_status) VALUES
  ('48441000-0000-4000-8000-0000000000d1','48441000-0000-4000-8000-0000000000b1','i4844twest','Issue 4844 West Venue',6.45,3.47,'restaurant','verified'),
  ('48441000-0000-4000-8000-0000000000d2','48441000-0000-4000-8000-0000000000b2','i4844teast','Issue 4844 East Venue',6.45,3.47,'restaurant','verified');
SET LOCAL session_replication_role = origin;
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'creator_gigs_enabled';
COMMIT;

DO $t00$
DECLARE r record;
BEGIN
  SELECT p.prosecdef, p.proconfig INTO r FROM pg_proc p WHERE p.oid='public.gig_save(jsonb)'::regprocedure;
  IF NOT r.prosecdef OR NOT ('search_path=public, pg_temp' = ANY(r.proconfig)) THEN
    RAISE EXCEPTION 'T-00 FAIL: gig_save is not a definer with a pinned search_path: % %', r.prosecdef, r.proconfig;
  END IF;
  IF has_function_privilege('anon','public.gig_save(jsonb)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.gig_save(jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'T-00 FAIL: gig_save grants changed';
  END IF;
  IF (now() AT TIME ZONE 'Etc/GMT+12')::date = current_date AND (now() AT TIME ZONE 'Pacific/Kiritimati')::date = current_date THEN
    RAISE EXCEPTION 'T-00 FAIL: neither fixture zone is on a different day from UTC; the test proves nothing';
  END IF;
  RAISE NOTICE 'T-00 PASS';
END;
$t00$;

BEGIN;
CREATE FUNCTION pg_temp.act(p_user uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
         set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
$$;

DO $t01$
DECLARE
  v_host constant uuid := '48441000-0000-4000-8000-0000000000a1';
  z record; v_today date; v_base jsonb; v_r jsonb;
BEGIN
  PERFORM pg_temp.act(v_host);
  FOR z IN SELECT * FROM (VALUES
      ('48441000-0000-4000-8000-0000000000b1'::uuid,'48441000-0000-4000-8000-0000000000d1'::uuid,'Etc/GMT+12'),
      ('48441000-0000-4000-8000-0000000000b2'::uuid,'48441000-0000-4000-8000-0000000000d2'::uuid,'Pacific/Kiritimati')) AS t(brand,listing,tz)
  LOOP
    v_today := (now() AT TIME ZONE z.tz)::date;
    v_base := jsonb_build_object('brand_id',z.brand,'listing_kind','venue','listing_id',z.listing,
      'title_public','An evening rooftop reel','brief_public','Show a relaxed evening on a rooftop with music, drinks and the view across the city.',
      'format_key','date_idea','deliverables','[{"platform":"instagram","kind":"reel","count":1}]'::jsonb,'city_id','48441000-0000-4000-8000-0000000000c1',
      'category','experience','shoot_window_start',v_today,'shoot_window_end',v_today+3,
      'video_due_at',to_char(v_today+3,'YYYY-MM-DD')||'T18:00',
      'pay_up_to_minor',20000,'currency','NGN','slots',1,'status','open');

    -- The shoot left blank: the window runs from the listing's today.
    v_r := public.gig_save(v_base);
    IF (v_r->>'ok')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'T-01 FAIL (%): a window starting the listing''s today (%) was refused: %', z.tz, v_today, v_r;
    END IF;

    v_r := public.gig_save(v_base || jsonb_build_object('shoot_window_start',v_today-1));
    IF v_r->>'error' IS DISTINCT FROM 'shoot_window_in_past' THEN
      RAISE EXCEPTION 'T-01 FAIL (%): a window starting the listing''s yesterday (%) was not refused: %', z.tz, v_today-1, v_r;
    END IF;

    v_r := public.gig_save(v_base || jsonb_build_object('shoot_window_start',v_today-2,'shoot_window_end',v_today-1));
    IF v_r->>'error' IS DISTINCT FROM 'shoot_window_in_past' OR v_r->>'field' IS DISTINCT FROM 'shoot_window_end' THEN
      RAISE EXCEPTION 'T-01 FAIL (%): a window ending the listing''s yesterday was not refused: %', z.tz, v_r;
    END IF;
  END LOOP;
  PERFORM pg_temp.act(NULL);
  RAISE NOTICE 'T-01 PASS: gig_save checks the shoot window against the listing''s today';
END;
$t01$;
ROLLBACK;
