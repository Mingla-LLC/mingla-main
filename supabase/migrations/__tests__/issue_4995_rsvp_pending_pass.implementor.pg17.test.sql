-- #4995 — pending RSVP guests and own claim links.
--
-- MINGLA-INVARIANT: I-4995-PENDING-NO-APPROVED-DETAILS | issue #4995 | fetch_user_going_rsvps returns no qr_code for a row whose RSVP is not approved (primary and plus-one), and no location_text or online_url while the host withholds the address (issue_2489_address_withheld); once approved both return unchanged.
-- MINGLA-INVARIANT: I-4995-RSVP-APPROVAL-AUDITED | issue #4995 | every change of event_rsvps.approval_status writes one audit_log row (action rsvp_approval_changed, target the RSVP, actor auth.uid(), before/after approval_status); an update that leaves it unchanged writes none.
-- MINGLA-INVARIANT: I-4995-CLAIM-LINK-OWNER-VIEW | issue #4995 | issue_4995_claim_link_owner_view answers ownedByCaller true (with the Purchases kind and id) for the holder of the purchase behind a claim link or an account that proved its contact, false for anyone else, {} with no caller; it is service-role only.
--
-- FAILS-ON-REVERT: restore the 20281119014508 fetch_user_going_rsvps (pending
-- rows carry qr_code and the address) -> T1/T2 red; drop the trigger -> T4 red.
\set ON_ERROR_STOP on
-- Re-apply this suite's own migration first: in the shared baseline lane an
-- earlier suite (#4508) re-runs 20281119014508 outside its rollback, which
-- puts the pre-#4995 fetch_user_going_rsvps back. The migration is idempotent.
\ir ../20290314000100_issue_4995_rsvp_pending_pass.sql

CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4995 FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.as_user(p_user uuid)
RETURNS void LANGUAGE sql AS $fn$
  SELECT set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SELECT set_config('request.jwt.claim.sub', p_user::text, true);
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.as_service()
RETURNS void LANGUAGE sql AS $fn$
  SELECT set_config('request.jwt.claims', '', true);
  SELECT set_config('request.jwt.claim.sub', '', true);
$fn$;

BEGIN;

DO $test$
DECLARE
  v_owner uuid := '49950000-0000-4000-8000-000000000001';
  v_brand uuid := '49950000-0000-4000-8000-000000000002';
  v_hidden uuid := '49950000-0000-4000-8000-000000000003'; -- manual, address withheld
  v_open uuid := '49950000-0000-4000-8000-000000000004';   -- manual, address public
  v_guest uuid := '49950000-0000-4000-8000-000000000011';  -- pending guest
  v_plus uuid := '49950000-0000-4000-8000-000000000012';   -- their claimed plus-one
  v_stranger uuid := '49950000-0000-4000-8000-000000000013';
  v_prover uuid := '49950000-0000-4000-8000-000000000014'; -- proved the RSVP email
  v_rsvp uuid := '49950000-0000-4000-8000-000000000021';
  v_rsvp_open uuid := '49950000-0000-4000-8000-000000000022';
  v_rsvp_anon uuid := '49950000-0000-4000-8000-000000000023';
  v_gid uuid := '49950000-0000-4000-8000-000000000031';
  v_row record;
  v_view jsonb;
  v_count integer;
BEGIN
  INSERT INTO auth.users(id, email) VALUES
    (v_owner, 'i4995-owner@example.test'), (v_guest, 'i4995-guest@example.test'),
    (v_plus, 'i4995-plus@example.test'), (v_stranger, 'i4995-stranger@example.test'),
    (v_prover, 'i4995-prover@example.test');
  INSERT INTO public.creator_accounts(id, email) VALUES (v_owner, 'i4995-owner@example.test');
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
    payment_country, pricing_region, pricing_currency)
  VALUES (v_brand, v_owner, 'Issue 4995 brand', 'issue-4995-brand', 'USD', 'stripe', 'US', 'US', 'USD');
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility,
    timezone, currency, published_at, rsvp_approval_mode, location_text, online_url, theme)
  VALUES
    (v_hidden, v_brand, v_owner, 'Hidden address night', 'i4995-hidden', 'rsvp', 'scheduled',
     'public', 'UTC', 'USD', now(), 'manual', '12 Secret Street, Lagos', 'https://meet.example.test/secret',
     '{"business_event":{"hideAddressUntilTicket":true}}'::jsonb),
    (v_open, v_brand, v_owner, 'Open address night', 'i4995-open', 'rsvp', 'scheduled',
     'public', 'UTC', 'USD', now(), 'manual', '1 Public Road, Lagos', NULL,
     '{"business_event":{"hideAddressUntilTicket":false}}'::jsonb);

  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, qr_code)
  VALUES
    (v_rsvp, v_hidden, v_guest, 'Pending Guest', 'i4995-guest@example.test', '+15555550123', 'going', 'pending', 'mingla-rsvp:4995-primary'),
    (v_rsvp_open, v_open, v_guest, 'Pending Guest', 'i4995-guest@example.test', '+15555550123', 'going', 'pending', 'mingla-rsvp:4995-open'),
    (v_rsvp_anon, v_open, NULL, 'Link Guest', 'i4995-proved@example.test', '+15555550124', 'going', 'approved', 'mingla-rsvp:4995-anon');
  INSERT INTO public.event_rsvp_guests(id, rsvp_id, name, email, phone, matched_user_id, claimed_at, qr_code)
  VALUES (v_gid, v_rsvp, 'Plus One', NULL, '+15550499501', v_plus, now(), 'mingla-rsvp:4995-plus');

  -- T1: pending primary on a withheld-address event: no QR, no address, no link.
  PERFORM pg_temp.as_user(v_guest);
  SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_guest) f WHERE f.rsvp_id = v_rsvp;
  PERFORM pg_temp.ok(v_row.approval_status = 'pending', 'T1 the pending row is listed');
  PERFORM pg_temp.ok(v_row.qr_code IS NULL, 'T1 pending primary has no qr_code');
  PERFORM pg_temp.ok(v_row.location_text IS NULL, 'T1 pending primary has no withheld address');
  PERFORM pg_temp.ok(v_row.online_url IS NULL, 'T1 pending primary has no withheld online link');
  PERFORM pg_temp.ok(v_row.event_title = 'Hidden address night', 'T1 the public title still shows');

  -- T1b: pending on an event that shows its address publicly: address stays, QR does not.
  SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_guest) f WHERE f.rsvp_id = v_rsvp_open;
  PERFORM pg_temp.ok(v_row.qr_code IS NULL, 'T1b pending primary (public address) has no qr_code');
  PERFORM pg_temp.ok(v_row.location_text = '1 Public Road, Lagos', 'T1b a public address still shows');

  -- T2: the claimed plus-one of a pending party: same rule.
  PERFORM pg_temp.as_user(v_plus);
  SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_plus) f WHERE f.guest_id = v_gid;
  PERFORM pg_temp.ok(v_row.role = 'guest', 'T2 the plus-one row is listed');
  PERFORM pg_temp.ok(v_row.qr_code IS NULL, 'T2 pending plus-one has no qr_code');
  PERFORM pg_temp.ok(v_row.location_text IS NULL AND v_row.online_url IS NULL,
    'T2 pending plus-one has no withheld address or link');

  -- T3: the host approves; both rows carry the pass and the address.
  PERFORM pg_temp.as_user(v_owner);
  SELECT count(*) INTO v_count FROM public.audit_log
   WHERE target_type = 'event_rsvp' AND target_id = v_rsvp::text;
  PERFORM pg_temp.ok(v_count = 0, 'T4 no audit row before a decision');
  UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = v_rsvp;

  PERFORM pg_temp.as_user(v_guest);
  SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_guest) f WHERE f.rsvp_id = v_rsvp;
  PERFORM pg_temp.ok(v_row.qr_code = 'mingla-rsvp:4995-primary', 'T3 approved primary has its qr_code');
  PERFORM pg_temp.ok(v_row.location_text = '12 Secret Street, Lagos', 'T3 approved primary has the address');
  PERFORM pg_temp.ok(v_row.online_url = 'https://meet.example.test/secret', 'T3 approved primary has the link');
  PERFORM pg_temp.as_user(v_plus);
  SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_plus) f WHERE f.guest_id = v_gid;
  PERFORM pg_temp.ok(v_row.qr_code = 'mingla-rsvp:4995-plus', 'T3 approved plus-one has its qr_code');
  PERFORM pg_temp.ok(v_row.location_text = '12 Secret Street, Lagos', 'T3 approved plus-one has the address');

  -- T4: the approval wrote one audit row: actor, RSVP, from -> to.
  PERFORM pg_temp.as_service();
  SELECT count(*) INTO v_count FROM public.audit_log
   WHERE target_type = 'event_rsvp' AND target_id = v_rsvp::text AND action = 'rsvp_approval_changed'
     AND user_id = v_owner AND event_id = v_hidden AND brand_id = v_brand
     AND before->>'approval_status' = 'pending' AND after->>'approval_status' = 'approved';
  PERFORM pg_temp.ok(v_count = 1, 'T4 approval writes one audit_log row (actor, rsvp, pending -> approved)');
  PERFORM pg_temp.as_user(v_owner);
  UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = v_rsvp;
  UPDATE public.event_rsvps SET approval_status = 'denied' WHERE id = v_rsvp;
  PERFORM pg_temp.as_service();
  SELECT count(*) INTO v_count FROM public.audit_log
   WHERE target_type = 'event_rsvp' AND target_id = v_rsvp::text;
  PERFORM pg_temp.ok(v_count = 2, 'T4 a no-op update writes nothing; a decline writes one more');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.audit_log WHERE target_id = v_rsvp::text
    AND before->>'approval_status' = 'approved' AND after->>'approval_status' = 'denied'),
    'T4 the decline is recorded approved -> denied');

  -- T5: claim link owner view.
  INSERT INTO public.claim_links(code, purpose, subject_kind, subject_id, expires_at) VALUES
    ('4995AAAAAA', 'claim', 'rsvp', v_rsvp_open, now() + interval '20 days'),
    ('4995BBBBBB', 'claim', 'rsvp_guest', v_gid, now() + interval '20 days'),
    ('4995CCCCCC', 'claim', 'rsvp', v_rsvp_anon, now() + interval '20 days');
  INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via)
  VALUES (v_prover, 'email', 'i4995-proved@example.test', 'email_code');

  v_view := public.issue_4995_claim_link_owner_view('4995AAAAAA', v_guest);
  PERFORM pg_temp.ok(v_view->>'ownedByCaller' = 'true' AND v_view->>'ownedKind' = 'rsvp'
    AND v_view->>'ownedId' = v_rsvp_open::text, 'T5 the RSVP holder owns their link');
  v_view := public.issue_4995_claim_link_owner_view('4995BBBBBB', v_plus);
  PERFORM pg_temp.ok(v_view->>'ownedByCaller' = 'true' AND v_view->>'ownedId' = v_gid::text,
    'T5 the claimed plus-one owns their guest link (opens the guest pass)');
  v_view := public.issue_4995_claim_link_owner_view('4995AAAAAA', v_stranger);
  PERFORM pg_temp.ok(v_view->>'ownedByCaller' = 'false' AND v_view->'ownedId' = 'null'::jsonb,
    'T5 a stranger does not own it and learns no id');
  v_view := public.issue_4995_claim_link_owner_view('4995CCCCCC', v_prover);
  PERFORM pg_temp.ok(v_view->>'ownedByCaller' = 'true', 'T5 an account that proved the contact owns it');
  v_view := public.issue_4995_claim_link_owner_view('4995CCCCCC', v_stranger);
  PERFORM pg_temp.ok(v_view->>'ownedByCaller' = 'false', 'T5 an unproved account does not');
  v_view := public.issue_4995_claim_link_owner_view('4995AAAAAA', NULL);
  PERFORM pg_temp.ok(v_view = '{}'::jsonb, 'T5 no caller: no ownership field');
  v_view := public.issue_4995_claim_link_owner_view('4995ZZZZZZ', v_guest);
  PERFORM pg_temp.ok(v_view = '{}'::jsonb, 'T5 unknown code: nothing');

  -- T6: grants.
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.issue_4995_claim_link_owner_view(text, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_4995_claim_link_owner_view(text, uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.issue_4995_claim_link_owner_view(text, uuid)', 'EXECUTE'),
    'T6 owner view is service-role only');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.fetch_user_going_rsvps(uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.fetch_user_going_rsvps(uuid)', 'EXECUTE'),
    'T6 fetch_user_going_rsvps grants unchanged');
END;
$test$;

ROLLBACK;
