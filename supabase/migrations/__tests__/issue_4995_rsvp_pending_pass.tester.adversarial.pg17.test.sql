-- #4995 tester adversarial suite (independent of the implementor's suite).
-- Angles: cross-user read, declined RSVPs, public-address pending rows never get
-- the QR, the approval audit fires once per real change and never on unrelated
-- updates (single and multi-row), and the claim-link owner view refuses a
-- revoked link and an account holding the same email without proving it.
\set ON_ERROR_STOP on
-- Re-apply this suite's own migration first: in the shared baseline lane an
-- earlier suite (#4508) re-runs 20281119014508 outside its rollback, which
-- puts the pre-#4995 fetch_user_going_rsvps back. The migration is idempotent.
\ir ../20290314000100_issue_4995_rsvp_pending_pass.sql

CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4995 ADVERSARIAL FAIL: %', p_label;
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
  v_owner uuid := '49951111-0000-4000-8000-000000000001';
  v_brand uuid := '49951111-0000-4000-8000-000000000002';
  v_hidden uuid := '49951111-0000-4000-8000-000000000003';
  v_open uuid := '49951111-0000-4000-8000-000000000004';
  v_guest uuid := '49951111-0000-4000-8000-000000000011';
  v_other uuid := '49951111-0000-4000-8000-000000000012';
  v_lookalike uuid := '49951111-0000-4000-8000-000000000013';
  v_rsvp_pending uuid := '49951111-0000-4000-8000-000000000021';
  v_rsvp_denied uuid := '49951111-0000-4000-8000-000000000022';
  v_rsvp_open uuid := '49951111-0000-4000-8000-000000000023';
  v_rsvp_other uuid := '49951111-0000-4000-8000-000000000024';
  v_rsvp_mail uuid := '49951111-0000-4000-8000-000000000025';
  v_gid_denied uuid := '49951111-0000-4000-8000-000000000031';
  v_row record;
  v_view jsonb;
  v_count integer;
  v_raised boolean;
BEGIN
  INSERT INTO auth.users(id, email) VALUES
    (v_owner, 'adv4995-owner@example.test'), (v_guest, 'adv4995-guest@example.test'),
    (v_other, 'adv4995-other@example.test'), (v_lookalike, 'adv4995-mailbox@example.test');
  -- The look-alike holds the subject email as an UNVERIFIED email identity.
  -- (Only where GoTrue's auth.identities exists; the plain pg17 lane has none,
  -- and there the predicate's email arms already answer false.)
  IF to_regclass('auth.identities') IS NOT NULL THEN
    EXECUTE $q$INSERT INTO auth.identities(provider_id, user_id, identity_data, provider, created_at, updated_at)
      VALUES ($1::text, $1, jsonb_build_object('sub', $1, 'email', 'adv4995-mailbox@example.test', 'email_verified', false),
      'email', now(), now())$q$ USING v_lookalike;
  END IF;
  INSERT INTO public.creator_accounts(id, email) VALUES (v_owner, 'adv4995-owner@example.test');
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
    payment_country, pricing_region, pricing_currency)
  VALUES (v_brand, v_owner, 'Adv 4995 brand', 'adv-4995-brand', 'USD', 'stripe', 'US', 'US', 'USD');
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility,
    timezone, currency, published_at, rsvp_approval_mode, location_text, online_url, theme)
  VALUES
    (v_hidden, v_brand, v_owner, 'Adv hidden', 'adv4995-hidden', 'rsvp', 'scheduled', 'public',
     'UTC', 'USD', now(), 'manual', '9 Hidden Lane', 'https://meet.example.test/adv-hidden',
     '{"business_event":{"hideAddressUntilTicket":true}}'::jsonb),
    (v_open, v_brand, v_owner, 'Adv open', 'adv4995-open', 'rsvp', 'scheduled', 'public',
     'UTC', 'USD', now(), 'manual', '3 Open Square', 'https://meet.example.test/adv-open',
     '{"business_event":{"hideAddressUntilTicket":false}}'::jsonb);
  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, guest_email, rsvp_status, approval_status, qr_code)
  VALUES
    (v_rsvp_pending, v_hidden, v_guest, 'Adv Guest', 'adv4995-guest@example.test', 'going', 'pending', 'mingla-rsvp:adv-pending'),
    (v_rsvp_denied, v_open, v_guest, 'Adv Guest', 'adv4995-guest@example.test', 'going', 'denied', 'mingla-rsvp:adv-denied'),
    (v_rsvp_other, v_hidden, v_other, 'Other Guest', 'adv4995-other@example.test', 'going', 'pending', 'mingla-rsvp:adv-other');
  -- A link guest (no account) needs both contacts (event_rsvps_link_guest_contact_required).
  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, qr_code)
  VALUES (v_rsvp_mail, v_hidden, NULL, 'Mail Guest', 'adv4995-mailbox@example.test', '+15550499588', 'going', 'approved', 'mingla-rsvp:adv-mail');
  -- A second RSVP for the guest on the public-address event (separate insert: one RSVP per user/event).
  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, guest_email, rsvp_status, approval_status, qr_code)
  VALUES (v_rsvp_open, v_open, v_other, 'Other Guest', 'adv4995-other@example.test', 'going', 'pending', 'mingla-rsvp:adv-open');
  INSERT INTO public.event_rsvp_guests(id, rsvp_id, name, phone, matched_user_id, claimed_at, qr_code)
  VALUES (v_gid_denied, v_rsvp_denied, 'Denied Plus', '+15550499577', v_other, now(), 'mingla-rsvp:adv-denied-plus');

  -- A1: a signed-in guest cannot read another account's passes.
  PERFORM pg_temp.as_user(v_guest);
  v_raised := false;
  BEGIN
    PERFORM * FROM public.fetch_user_going_rsvps(v_other);
  EXCEPTION WHEN insufficient_privilege THEN
    v_raised := SQLERRM = 'not_authorized';
  END;
  PERFORM pg_temp.ok(v_raised, 'A1 reading another user''s RSVPs raises not_authorized (42501)');

  -- A2: a declined RSVP (and a plus-one of a declined party) is not returned at all.
  SELECT count(*) INTO v_count FROM public.fetch_user_going_rsvps(v_guest) f WHERE f.rsvp_id = v_rsvp_denied;
  PERFORM pg_temp.ok(v_count = 0, 'A2 declined primary RSVP is not listed (no address, no QR)');
  PERFORM pg_temp.as_user(v_other);
  SELECT count(*) INTO v_count FROM public.fetch_user_going_rsvps(v_other) f WHERE f.guest_id = v_gid_denied;
  PERFORM pg_temp.ok(v_count = 0, 'A2 plus-one of a declined party is not listed');

  -- A3: pending on a public-address event: address and link stay (intended), QR never.
  SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_other) f WHERE f.rsvp_id = v_rsvp_open;
  PERFORM pg_temp.ok(v_row.location_text = '3 Open Square' AND v_row.online_url = 'https://meet.example.test/adv-open',
    'A3 public address still shown to a pending guest');
  PERFORM pg_temp.ok(v_row.qr_code IS NULL, 'A3 pending guest on public-address event gets no QR');
  -- A3b: no row in the guest's whole list that is not approved carries a QR.
  SELECT count(*) INTO v_count FROM public.fetch_user_going_rsvps(v_other) f
   WHERE f.approval_status <> 'approved' AND f.qr_code IS NOT NULL;
  PERFORM pg_temp.ok(v_count = 0, 'A3b no non-approved row carries a qr_code');

  -- A4: audit trigger fires once per real change, never on unrelated updates.
  PERFORM pg_temp.as_user(v_owner);
  UPDATE public.event_rsvps SET guest_name = 'Renamed', plus_count = plus_count WHERE id = v_rsvp_pending;
  UPDATE public.event_rsvps SET approval_status = approval_status WHERE id = v_rsvp_pending;
  SELECT count(*) INTO v_count FROM public.audit_log WHERE target_id = v_rsvp_pending::text;
  PERFORM pg_temp.ok(v_count = 0, 'A4 unrelated / same-value updates write no audit row');
  UPDATE public.event_rsvps SET approval_status = 'approved'
   WHERE id IN (v_rsvp_pending, v_rsvp_other, v_rsvp_mail);  -- v_rsvp_mail already approved
  SELECT count(*) INTO v_count FROM public.audit_log
   WHERE target_id IN (v_rsvp_pending::text, v_rsvp_other::text, v_rsvp_mail::text) AND action = 'rsvp_approval_changed';
  PERFORM pg_temp.ok(v_count = 2, 'A4 multi-row approve writes exactly one row per changed RSVP');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.audit_log WHERE target_id = v_rsvp_mail::text),
    'A4 an already-approved row in the same statement writes none');
  -- After approval the pending guest's pass now appears (sanity).
  PERFORM pg_temp.as_user(v_guest);
  SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_guest) f WHERE f.rsvp_id = v_rsvp_pending;
  PERFORM pg_temp.ok(v_row.qr_code = 'mingla-rsvp:adv-pending' AND v_row.location_text = '9 Hidden Lane',
    'A4 approved row now carries QR and address');
  -- A4b: an anonymous guest cannot use the audit function directly.
  PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', 'public.issue_4995_rsvp_approval_audit()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_4995_rsvp_approval_audit()', 'EXECUTE'),
    'A4b audit trigger function not executable by anon/authenticated');

  -- A5: owner view refuses a revoked link and an unproved look-alike email account.
  PERFORM pg_temp.as_service();
  INSERT INTO public.claim_links(code, purpose, subject_kind, subject_id, expires_at, revoked_at) VALUES
    ('ADV4995REV', 'claim', 'rsvp', v_rsvp_pending, now() + interval '20 days', now());
  INSERT INTO public.claim_links(code, purpose, subject_kind, subject_id, expires_at) VALUES
    ('ADV4995MAK', 'claim', 'rsvp', v_rsvp_mail, now() + interval '20 days');
  v_view := public.issue_4995_claim_link_owner_view('ADV4995REV', v_guest);
  PERFORM pg_temp.ok(coalesce(v_view->>'ownedByCaller', 'false') = 'false'
    AND (v_view->'ownedId' IS NULL OR v_view->'ownedId' = 'null'::jsonb),
    'A5 revoked link: holder is not told they own it and learns no id');
  v_view := public.issue_4995_claim_link_owner_view('ADV4995MAK', v_lookalike);
  PERFORM pg_temp.ok(v_view->>'ownedByCaller' = 'false' AND v_view->'ownedId' = 'null'::jsonb,
    'A5 account with same email but unverified identity does not own it');
  v_view := public.issue_4995_claim_link_owner_view('adv4995mak ', v_other);
  PERFORM pg_temp.ok(v_view->>'ownedByCaller' = 'false', 'A5 code normalisation: stranger still false');
END;
$test$;

ROLLBACK;
