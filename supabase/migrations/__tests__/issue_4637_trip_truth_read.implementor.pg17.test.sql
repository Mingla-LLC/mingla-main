-- Issue #4637 / #4599: list_events must resolve an owned trip before
-- get_event_settings can read its payment-plan truth. The SECURITY DEFINER
-- resolver must still exclude listings outside the caller's brand scope.

\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_user constant uuid := '46370000-0000-4000-8000-000000000101';
  v_other_user constant uuid := '46370000-0000-4000-8000-000000000102';
  v_brand constant uuid := '46370000-0000-4000-8000-000000000201';
  v_other_brand constant uuid := '46370000-0000-4000-8000-000000000202';
  v_event constant uuid := '46370000-0000-4000-8000-000000000301';
  v_trip constant uuid := '46370000-0000-4000-8000-000000000302';
  v_other_trip constant uuid := '46370000-0000-4000-8000-000000000303';
  v_listed jsonb;
BEGIN
  INSERT INTO auth.users(id,aud,role,email) VALUES
    (v_user,'authenticated','authenticated','issue4637-truth@example.invalid'),
    (v_other_user,'authenticated','authenticated','issue4637-other@example.invalid');
  INSERT INTO public.creator_accounts(id,email,display_name) VALUES
    (v_user,'issue4637-truth@example.invalid','Issue 4637 Truth'),
    (v_other_user,'issue4637-other@example.invalid','Issue 4637 Other');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency) VALUES
    (v_brand,v_user,'Issue 4637 Truth','issue-4637-truth','NGN'),
    (v_other_brand,v_other_user,'Issue 4637 Other','issue-4637-other','NGN');
  INSERT INTO public.events(
    id,brand_id,created_by,title,slug,event_type,status,visibility,timezone
  ) VALUES
    (v_event,v_brand,v_user,'Owned Event','issue-4637-owned-event','event','draft','hidden','Africa/Lagos'),
    (v_trip,v_brand,v_user,'Owned Food Tour','issue-4637-owned-trip','trip','draft','hidden','Africa/Lagos'),
    (v_other_trip,v_other_brand,v_other_user,'Other Food Tour','issue-4637-other-trip','trip','draft','hidden','Africa/Lagos');

  PERFORM set_config('request.jwt.claim.sub',v_user::text,true);
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  v_listed := public.business_list_events_for_ari(
    ARRAY[v_brand,v_other_brand],
    50,
    false
  );

  IF jsonb_array_length(v_listed) <> 2 THEN
    RAISE EXCEPTION 'expected exactly the caller-owned event and trip, got %', v_listed;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_listed) row
    WHERE row->>'id'=v_event::text AND row->>'event_type'='event'
  ) THEN
    RAISE EXCEPTION 'owned event missing from list_events result: %', v_listed;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_listed) row
    WHERE row->>'id'=v_trip::text AND row->>'event_type'='trip'
  ) THEN
    RAISE EXCEPTION 'owned trip missing from list_events result: %', v_listed;
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_listed) row
    WHERE row->>'id'=v_other_trip::text
  ) THEN
    RAISE EXCEPTION 'cross-brand trip leaked through list_events: %', v_listed;
  END IF;
END
$test$;

ROLLBACK;
