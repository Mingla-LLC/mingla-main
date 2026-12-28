\set ON_ERROR_STOP on

-- #4931 (20290404004931): "All n" counts the guests the Host list shows.
-- Two open invites and one removed one: the list still returns three rows (the
-- app hides the removed one, #4764) and All says 2. Everything rolls back.
--
-- FAILS-ON-REVERT: without the migration summary.all is 3 and A-1 fails.

-- The lane shares one database, and an older roster suite re-applies its own
-- migration: put this one back first (running it twice is safe).
\ir ../20290404004931_issue_4931_roster_all_count.sql

BEGIN;

INSERT INTO auth.users(id) VALUES ('49310404-0000-4000-8000-000000000001');
INSERT INTO public.creator_accounts(id) VALUES ('49310404-0000-4000-8000-000000000001');
INSERT INTO public.brands(id,account_id,name,slug,default_currency)
VALUES ('49310404-0000-4000-8000-000000000010','49310404-0000-4000-8000-000000000001','Issue 4931 count','issue-4931-count','USD');
UPDATE public.brand_team_members SET mingla_tos_version_accepted='1.0',mingla_tos_accepted_at=now()
WHERE brand_id='49310404-0000-4000-8000-000000000010';
INSERT INTO public.events(id,brand_id,created_by,event_type,title,slug,status,visibility,currency,
  timezone,party_types,rsvp_approval_mode,rsvp_discoverable,theme)
VALUES ('49310404-0000-4000-8000-000000000020','49310404-0000-4000-8000-000000000010',
  '49310404-0000-4000-8000-000000000001','rsvp','Issue 4931 count','issue-4931-count','scheduled','public','USD','UTC','{}','auto',false,'{}');
INSERT INTO public.brand_people(id,brand_id,display_name)
SELECT ('49310404-0000-4000-8000-00000000003'||n)::uuid,'49310404-0000-4000-8000-000000000010',name
FROM (VALUES (1,'Ada Open'),(2,'Ben Open'),(3,'Cat Removed')) v(n,name);
INSERT INTO public.brand_offering_invites(id,brand_id,event_id,brand_person_id,origin)
SELECT ('49310404-0000-4000-8000-00000000004'||n)::uuid,'49310404-0000-4000-8000-000000000010',
  '49310404-0000-4000-8000-000000000020',('49310404-0000-4000-8000-00000000003'||n)::uuid,'wizard'
FROM generate_series(1,3) n;
UPDATE public.brand_offering_invites SET status='removed',removed_at=now(),removal_reason='host_removed'
WHERE id='49310404-0000-4000-8000-000000000043';
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='guest_roster_read_enabled';
SELECT set_config('request.jwt.claim.sub','49310404-0000-4000-8000-000000000001',true);
SELECT set_config('request.jwt.claims','{"sub":"49310404-0000-4000-8000-000000000001","role":"authenticated"}',true);

DO $count$
DECLARE v jsonb; one jsonb; again jsonb;
BEGIN
  v:=public.biz_guest_roster_list('49310404-0000-4000-8000-000000000020','all',NULL,'name_asc',NULL,50);
  IF jsonb_array_length(v->'rows')<>3
     OR (SELECT count(*) FROM jsonb_array_elements(v->'rows') x WHERE x->>'primaryStatus'='removed')<>1 THEN
    RAISE EXCEPTION 'A-0 FAIL: the fixture is not two open invites and one removed: %',v->'rows';
  END IF;
  IF (v->'summary'->>'all')::integer IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'A-1 FAIL: All counts guests the list hides: %',v->'summary';
  END IF;
  -- The count is the whole event's, not the page's, and paging is untouched.
  one:=public.biz_guest_roster_list('49310404-0000-4000-8000-000000000020','all',NULL,'name_asc',NULL,1);
  again:=public.biz_guest_roster_list('49310404-0000-4000-8000-000000000020','all',NULL,'name_asc',one->'nextCursor',50);
  IF (one->'summary'->>'all')::integer<>2 OR jsonb_array_length(one->'rows')<>1 OR jsonb_array_length(again->'rows')<>2 THEN
    RAISE EXCEPTION 'A-2 FAIL: paging: % / %',one,again;
  END IF;
  IF NOT v->'summary' ?& ARRAY['checkedIn','confirmed','notResponded','needsAttention','guests','days','watermark'] THEN
    RAISE EXCEPTION 'A-3 FAIL: a summary key went missing: %',v->'summary';
  END IF;
  IF has_function_privilege('anon','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'A-4 FAIL: who may call the list changed';
  END IF;
  RAISE NOTICE 'PASS #4931: All counts the guests the list shows';
END
$count$;

ROLLBACK;
