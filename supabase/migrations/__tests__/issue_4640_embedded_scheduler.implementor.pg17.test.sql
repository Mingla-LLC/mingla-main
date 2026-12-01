-- #4640 executable contract for the embedded form-to-scheduler handoff.
-- MINGLA-INVARIANT: I-4640-PUBLIC-FORM-COMPLETE-PRIVATE-DEFAULTS | issue #4640 | site_public_form exposes every definition key the public renderer consumes, including the allowlisted after-submit route, but never private booking defaults.
-- MINGLA-INVARIANT: I-4640-ONE-ACTIVE-FORM-BOOKING | issue #4640 | one form submission can own at most one non-cancelled demo booking, and one unexpired handoff can be held by only one booking attempt at a time.
-- MINGLA-INVARIANT: I-4640-HOST-WEBSITE-BOOKS | issue #4640 | a Host who supplies a valid Website as their main online page can complete the canonical booking journey without inventing a social identity.
BEGIN;

CREATE FUNCTION pg_temp.issue_4640e_assert(p_ok boolean, p_words text) RETURNS void
LANGUAGE plpgsql AS $$ BEGIN IF NOT COALESCE(p_ok,false) THEN RAISE EXCEPTION 'issue_4640 embedded: %',p_words; END IF; END $$;

DO $test$
DECLARE
  v_actor uuid := '46400100-0000-4000-8000-000000000001';
  v_form uuid := '46400100-0000-4000-8000-000000000002';
  v_version uuid := '46400100-0000-4000-8000-000000000003';
  v_submission uuid := '46400100-0000-4000-8000-000000000004';
  v_expired_submission uuid := '46400100-0000-4000-8000-000000000005';
  v_def jsonb;
  v_public jsonb;
  v_claim jsonb;
  v_claim_again jsonb;
  v_booked jsonb;
  v_hash text := repeat('c',64);
  v_expired_hash text := repeat('d',64);
  v_duplicate_refused boolean := false;
BEGIN
  PERFORM pg_temp.issue_4640e_assert(NOT EXISTS (
    SELECT 1 FROM public.book_call_leads
     WHERE form_submission_id IS NOT NULL AND status <> 'cancelled'
     GROUP BY form_submission_id HAVING count(*) > 1
  ),'the pre-index data check finds no duplicate active form bookings');

  v_def := public.forms_default_definition('host',NULL)
    || jsonb_build_object(
      'design',jsonb_build_object('layout','split'),
      'own_page',jsonb_build_object('on',true,'slug','issue-4640-embedded'),
      'prefill',jsonb_build_array(jsonb_build_object('field_key','venue','match','lagos','value','Lagos Hall')),
      'after_submit',jsonb_build_object(
        'action','book_call','scheduler_key','host-demo',
        'booking_defaults',jsonb_build_object('icp','events')));
  v_public := public.site_public_form(v_def);
  PERFORM pg_temp.issue_4640e_assert(
    v_public ?& ARRAY['v','audience','fields','design','own_page','prefill','ads','after_submit'],
    'the public projection contains every definition key read by PublicForm and RendererForm');
  PERFORM pg_temp.issue_4640e_assert(
    -- [TEST-MOD #4238] the projection also carries the booking default's ICP (an allowed value only), never booking_defaults.
    v_public->'after_submit'=jsonb_build_object('action','book_call','scheduler_key','host-demo','icp','events'),
    'the public projection exposes only the scheduler route and the business ICP');
  PERFORM pg_temp.issue_4640e_assert(
    NOT (v_public::text LIKE '%booking_defaults%'),
    'private booking defaults never enter public form JSON');

  PERFORM pg_temp.issue_4640e_assert(
    (public.forms_validate_definition(v_def)->>'ok')::boolean,
    'one approved ICP booking default is accepted');
  PERFORM pg_temp.issue_4640e_assert(
    (public.forms_validate_definition(jsonb_set(v_def,'{after_submit,booking_defaults}',
      '{"icp":"events","extra":true}'::jsonb))->'errors') @>
      '[{"path":"after_submit.booking_defaults.icp","code":"bad_after_submit"}]',
    'extra booking-default keys are refused');
  PERFORM pg_temp.issue_4640e_assert(
    (public.forms_validate_definition(jsonb_set(v_def,'{after_submit,booking_defaults,icp}',
      '"venue_guess"'::jsonb))->'errors') @>
      '[{"path":"after_submit.booking_defaults.icp","code":"bad_after_submit"}]',
    'unknown ICP values are refused');

  INSERT INTO public.forms(id,key,name,audience,status,draft,created_by,updated_by)
  VALUES(v_form,'issue-4640-embedded','Issue 4640 Embedded','host','draft',v_def,v_actor,v_actor);
  INSERT INTO public.form_versions(id,form_id,version,definition,definition_sha256,published_by)
  VALUES(v_version,v_form,1,v_def,repeat('e',64),v_actor);
  INSERT INTO public.form_submissions(id,form_id,form_version_id,lead_label,idempotency_key,email,name,phone_e164,answers,page_path,placement,ads_allowed,created_at)
  VALUES
    (v_submission,v_form,v_version,'host','46400100-0000-4000-8000-000000000006','ada@example.com','Ada Host','+2348012345678','{}','/apply/large-events','form_page',true,now()),
    (v_expired_submission,v_form,v_version,'host','46400100-0000-4000-8000-000000000007','expired@example.com','Expired Host','+2348012345678','{}','/apply/large-events','form_page',true,now());
  INSERT INTO public.booking_form_handoffs(token_sha256,form_submission_id,scheduler_key,payload,expires_at)
  VALUES
    (v_hash,v_submission,'host-demo','{"name":"Ada Host","email":"ada@example.com","phone":"+2348012345678","icp":"events"}',now()+interval '90 minutes'),
    (v_expired_hash,v_expired_submission,'host-demo','{"name":"Expired Host"}',now()-interval '1 minute');

  v_claim := public.booking_handoff_claim(v_hash,'host-demo');
  PERFORM pg_temp.issue_4640e_assert(
    v_claim->>'submission_id'=v_submission::text AND v_claim->>'claim_id' IS NOT NULL,
    'the first attempt atomically claims the handoff');
  PERFORM pg_temp.issue_4640e_assert(
    public.booking_handoff_claim(v_hash,'host-demo') IS NULL,
    'a concurrent attempt cannot claim the same handoff');
  PERFORM pg_temp.issue_4640e_assert(
    public.booking_handoff_resolve(v_hash,'host-demo') IS NOT NULL,
    'the unused row remains distinguishable from an expired bearer while claimed');
  PERFORM pg_temp.issue_4640e_assert(
    NOT public.booking_handoff_release(v_hash,'46400100-0000-4000-8000-000000000099'),
    'a different claim id cannot release the holder');
  PERFORM pg_temp.issue_4640e_assert(
    public.booking_handoff_release(v_hash,(v_claim->>'claim_id')::uuid),
    'the holder can release after a pre-calendar failure');
  v_claim_again := public.booking_handoff_claim(v_hash,'host-demo');
  PERFORM pg_temp.issue_4640e_assert(v_claim_again IS NOT NULL,'the released token can be claimed for a retry');
  PERFORM pg_temp.issue_4640e_assert(
    public.booking_handoff_claim(v_expired_hash,'host-demo') IS NULL,
    'an expired handoff cannot be claimed');

  INSERT INTO public.book_call_leads(
    booking_key,audience,name,email,venue,icp,social_platform,social_handle,social_url,
    website,call_at,booker_time_zone,meet_url,phone_e164,scheduler_key,form_submission_id)
  VALUES(
    'gcal:issue-4640-embedded','host','Ada Host','ada@example.com','Ada Hall','events',
    'website','https://adahall.example','https://adahall.example','https://adahall.example',now()+interval '30 hours',
    'Africa/Lagos','https://meet.google.com/abc-defg-hij','+2348012345678','host-demo',v_submission);
  PERFORM pg_temp.issue_4640e_assert(public.booking_handoff_mark_used(v_hash),'success consumes the claimed bearer');
  v_booked := public.booking_handoff_booked(v_hash);
  PERFORM pg_temp.issue_4640e_assert(
    v_booked->>'meet_url'='https://meet.google.com/abc-defg-hij' AND v_booked->>'start' IS NOT NULL
      AND NOT (v_booked ? 'payload'),
    'a used-token replay returns only the existing booking summary');

  BEGIN
    INSERT INTO public.book_call_leads(
      booking_key,audience,name,email,venue,icp,social_platform,social_handle,social_url,
      call_at,booker_time_zone,meet_url,phone_e164,scheduler_key,form_submission_id)
    VALUES(
      'gcal:issue-4640-embedded-duplicate','host','Ada Host','ada@example.com','Ada Hall','events',
      'instagram','@adahall','https://instagram.com/adahall',now()+interval '31 hours',
      'Africa/Lagos','https://meet.google.com/def-ghij-klm','+2348012345678','host-demo',v_submission);
  EXCEPTION WHEN unique_violation THEN
    v_duplicate_refused := true;
  END;
  PERFORM pg_temp.issue_4640e_assert(v_duplicate_refused,'the partial unique index refuses a second active form booking');
  PERFORM pg_temp.issue_4640e_assert(
    NOT has_function_privilege('anon','public.booking_handoff_claim(text,text)','EXECUTE')
      AND NOT has_function_privilege('authenticated','public.booking_handoff_booked(text)','EXECUTE'),
    'claim and replay RPCs remain service-role only');
END
$test$;

ROLLBACK;
