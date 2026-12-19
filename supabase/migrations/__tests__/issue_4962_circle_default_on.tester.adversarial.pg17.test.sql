-- #4962 tester adversarial: explicit off always wins over every attendance
-- source and every send check; attendance that did not happen never counts.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
DO $off$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['issue_4828_event_rsvp_book_now_ins','issue_4828_event_rsvp_book_now_upd'] LOOP
    IF EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.event_rsvps'::regclass AND tgname=t) THEN
      EXECUTE format('ALTER TABLE public.event_rsvps DISABLE TRIGGER %I',t); END IF; END LOOP; END $off$;
-- 01 owner, 02 follower, 1x people. Brand b1 (Harmattan) owns events e1 (scheduled), e2 (deleted), e3 (draft), e4 (cancelled).
INSERT INTO auth.users(id) SELECT ('4962dddd-0000-4000-8000-0000000000'||x)::uuid FROM unnest(ARRAY['01','02','10','11','12','13','14','15','16','17','18','19','20','21','22']) x;
INSERT INTO public.creator_accounts(id,email) VALUES ('4962dddd-0000-4000-8000-000000000001','o-4962d@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at)
 VALUES ('4962dddd-0000-4000-8000-0000000000b1','4962dddd-0000-4000-8000-000000000001','Harmattan Club 4962d','hc-4962d','USD',now(),now());
INSERT INTO public.profiles(id,first_name,display_name,username,active,has_completed_onboarding,visibility_mode)
 SELECT u.id,'P'||right(u.id::text,2),'P','u4962d'||right(u.id::text,2),true,true,'friends' FROM auth.users u
  WHERE u.id::text LIKE '4962dddd-%' AND right(u.id::text,2)<>'01';
INSERT INTO public.brand_follows(user_id,brand_id) VALUES ('4962dddd-0000-4000-8000-000000000002','4962dddd-0000-4000-8000-0000000000b1');
INSERT INTO public.events(id,brand_id,title,slug,status,event_type,deleted_at) VALUES
 ('4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-0000000000b1','E1','e1-4962d','scheduled','event',NULL),
 ('4962dddd-1000-4000-8000-000000000002','4962dddd-0000-4000-8000-0000000000b1','E2','e2-4962d','scheduled','event',now()),
 ('4962dddd-1000-4000-8000-000000000003','4962dddd-0000-4000-8000-0000000000b1','E3','e3-4962d','draft','event',NULL),
 ('4962dddd-1000-4000-8000-000000000004','4962dddd-0000-4000-8000-0000000000b1','E4','e4-4962d','cancelled','event',NULL);
INSERT INTO public.ticket_types(id,event_id,name) VALUES ('4962dddd-1200-4000-8000-000000000001','4962dddd-1000-4000-8000-000000000001','GA');
-- 10 going RSVP, explicit off (written from web)   -> out
-- 11 RSVP pending approval -> out; 12 RSVP waitlisted -> out; 13 RSVP denied -> out
-- 14 RSVP going to deleted event -> out; 15 to draft -> out; 16 to cancelled -> out
-- 17 fully refunded order -> out; 18 paid order whose only ticket is refunded -> out
-- 19 going RSVP, delivery-only exit -> visible, but push delivery denied
-- 20 going RSVP, no choice -> in (control); 21 friend of follower, explicit off -> out
-- 22 paid order with a valid ticket, explicit off -> out
INSERT INTO public.event_rsvps(event_id,user_id,guest_name,rsvp_status,approval_status) VALUES
 ('4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-000000000010','g','going','approved'),
 ('4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-000000000011','g','going','pending'),
 ('4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-000000000012','g','waitlisted','approved'),
 ('4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-000000000013','g','going','denied'),
 ('4962dddd-1000-4000-8000-000000000002','4962dddd-0000-4000-8000-000000000014','g','going','approved'),
 ('4962dddd-1000-4000-8000-000000000003','4962dddd-0000-4000-8000-000000000015','g','going','approved'),
 ('4962dddd-1000-4000-8000-000000000004','4962dddd-0000-4000-8000-000000000016','g','going','approved'),
 ('4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-000000000019','g','going','approved'),
 ('4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-000000000020','g','going','approved');
INSERT INTO public.orders(id,event_id,buyer_user_id,payment_status,source) VALUES
 ('4962dddd-2000-4000-8000-000000000017','4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-000000000017','refunded','manual_import'),
 ('4962dddd-2000-4000-8000-000000000018','4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-000000000018','paid','manual_import'),
 ('4962dddd-2000-4000-8000-000000000022','4962dddd-1000-4000-8000-000000000001','4962dddd-0000-4000-8000-000000000022','paid','manual_import');
INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,qr_code,status,approval_status) VALUES
 ('4962dddd-2100-4000-8000-000000000017','4962dddd-2000-4000-8000-000000000017','4962dddd-1200-4000-8000-000000000001','4962dddd-1000-4000-8000-000000000001','4962d-q17','refunded','auto'),
 ('4962dddd-2100-4000-8000-000000000018','4962dddd-2000-4000-8000-000000000018','4962dddd-1200-4000-8000-000000000001','4962dddd-1000-4000-8000-000000000001','4962d-q18','refunded','auto'),
 ('4962dddd-2100-4000-8000-000000000022','4962dddd-2000-4000-8000-000000000022','4962dddd-1200-4000-8000-000000000001','4962dddd-1000-4000-8000-000000000001','4962d-q22','valid','auto');
INSERT INTO public.friends(user_id,friend_user_id,status) VALUES ('4962dddd-0000-4000-8000-000000000002','4962dddd-0000-4000-8000-000000000021','accepted');
INSERT INTO public.brand_circle_exits(brand_id,user_id,visibility_exited_at,delivery_exited_at)
 VALUES ('4962dddd-0000-4000-8000-0000000000b1','4962dddd-0000-4000-8000-000000000019',NULL,now());
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('brand_circle_followers_v1','brand_circle_extended_v1',
  'brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1','brand_circle_extended_default_on_v1');
-- Explicit off written through the real setter, from platforms whose controls are not live.
UPDATE public.feature_flags SET is_enabled=false WHERE flag_key IN ('brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
DO $w$ DECLARE u text; p text; BEGIN
  FOREACH u IN ARRAY ARRAY['10','21','22'] LOOP
    p := CASE u WHEN '10' THEN 'web' WHEN '21' THEN NULL ELSE 'something-new' END;
    PERFORM set_config('request.jwt.claims', json_build_object('sub','4962dddd-0000-4000-8000-0000000000'||u,'role','authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', '4962dddd-0000-4000-8000-0000000000'||u, true);
    PERFORM public.issue_3682_set_friends_reach_v1(p, false);
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true); PERFORM set_config('request.jwt.claim.sub', '', true);
END $w$;
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');

DO $a$ DECLARE v uuid[]; r record; v_inv int;
BEGIN
  v := ARRAY(SELECT user_id FROM public.issue_1777_resolve_brand_circle_members('4962dddd-0000-4000-8000-0000000000b1','extended',NULL) ORDER BY 1);
  IF v <> ARRAY['4962dddd-0000-4000-8000-000000000019','4962dddd-0000-4000-8000-000000000020']::uuid[] THEN
    RAISE EXCEPTION 'A-01 FAIL: full build = %', v; END IF;
  -- The candidate-driven path must agree with the full build for every person.
  v := ARRAY(SELECT user_id FROM public.issue_1777_resolve_brand_circle_members('4962dddd-0000-4000-8000-0000000000b1','extended',
        ARRAY(SELECT id FROM auth.users WHERE id::text LIKE '4962dddd-%')) ORDER BY 1);
  IF v <> ARRAY['4962dddd-0000-4000-8000-000000000019','4962dddd-0000-4000-8000-000000000020']::uuid[] THEN
    RAISE EXCEPTION 'A-02 FAIL: candidate build = %', v; END IF;
  FOR r IN SELECT x FROM unnest(ARRAY['10','21','22']) x LOOP
    IF public.issue_3682_campaign_push_reason('4962dddd-0000-4000-8000-0000000000b1',('4962dddd-0000-4000-8000-0000000000'||r.x)::uuid,'extended') <> 'left_circle' THEN
      RAISE EXCEPTION 'A-03 FAIL: explicit off % reachable by push', r.x; END IF;
    IF EXISTS (SELECT 1 FROM public.issue_4962_circle_reasons('4962dddd-0000-4000-8000-0000000000b1',ARRAY[('4962dddd-0000-4000-8000-0000000000'||r.x)::uuid])) THEN
      RAISE EXCEPTION 'A-04 FAIL: explicit off % has a circle reason', r.x; END IF;
  END LOOP;
  IF public.issue_3682_campaign_push_reason('4962dddd-0000-4000-8000-0000000000b1','4962dddd-0000-4000-8000-000000000019','extended') <> 'delivery_denied' THEN
    RAISE EXCEPTION 'A-05 FAIL: delivery-only exit still deliverable'; END IF;
  -- Flipping the default off leaves only explicit "on" people: none here.
  UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='brand_circle_extended_default_on_v1';
  IF EXISTS (SELECT 1 FROM public.issue_1777_resolve_brand_circle_members('4962dddd-0000-4000-8000-0000000000b1','extended',NULL)) THEN
    RAISE EXCEPTION 'A-06 FAIL: default off still reaches no-choice attendees'; END IF;
END $a$;
SELECT 'issue_4962_circle_default_on_tester_adversarial: PASS' AS result;
ROLLBACK;
