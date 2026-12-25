-- #4995 — a withheld address on the plus-one invite link.
--
-- MINGLA-INVARIANT: I-4995-PLUS-ONE-LINK-ADDRESS-APPROVED-ONLY | issue #4995 | rsvp_guest_resolve returns venueLine for an event that withholds its address (issue_2489_address_withheld) only while the RSVP is going and approved, whoever opens the link; a public address is unchanged.
--
-- FAILS-ON-REVERT: restore the 20281119014508 rsvp_guest_resolve -> T1 red.
\set ON_ERROR_STOP on
\ir ../20290320104995_issue_4995_plus_one_link_address.sql

BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #4995 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$fn$;

DO $test$
DECLARE
  v_owner uuid := '49952000-0000-4000-8000-000000000001';
  v_brand uuid := '49952000-0000-4000-8000-000000000002';
  v_hidden uuid := '49952000-0000-4000-8000-000000000003';
  v_open uuid := '49952000-0000-4000-8000-000000000004';
  v_unset uuid := '49952000-0000-4000-8000-000000000005';
  v_ada uuid := '49952000-0000-4000-8000-000000000011';
  v_gus uuid := '49952000-0000-4000-8000-000000000012';
  v_secret text := '12 Secret Street, Lagos';
  v_event record; v_case record; v_viewer uuid;
  v_rsvp uuid; v_guest uuid; v_code text; v_res jsonb; v_n integer := 0;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v_owner, 'i4995c-owner@example.test'),
    (v_ada, 'i4995c-ada@example.test'), (v_gus, 'i4995c-gus@example.test');
  INSERT INTO public.profiles(id, email, display_name, first_name, last_name, phone) VALUES
    (v_ada, 'i4995c-ada@example.test', 'Ada Obi', 'Ada', 'Obi', '+15550204951'),
    (v_gus, 'i4995c-gus@example.test', 'Gus Grant', 'Gus', 'Grant', NULL)
  ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name,
    first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name, phone = EXCLUDED.phone;
  INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (v_gus, '+15550204952');
  INSERT INTO public.creator_accounts(id, email) VALUES (v_owner, 'i4995c-owner@example.test');
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
    payment_country, pricing_region, pricing_currency)
  VALUES (v_brand, v_owner, 'Issue 4995c', 'issue-4995c', 'USD', 'stripe', 'US', 'US', 'USD');
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility,
    timezone, currency, published_at, rsvp_approval_mode, rsvp_allow_plus_ones, rsvp_plus_ones_max,
    location_text, theme)
  VALUES (v_hidden, v_brand, v_owner, 'Hidden', 'i4995c-hidden', 'rsvp', 'scheduled', 'public', 'UTC',
      'USD', now(), 'manual', true, 2, v_secret, '{"business_event":{"hideAddressUntilTicket":true}}'),
    (v_open, v_brand, v_owner, 'Open', 'i4995c-open', 'rsvp', 'scheduled', 'public', 'UTC',
      'USD', now(), 'manual', true, 2, '1 Public Road', '{"business_event":{"hideAddressUntilTicket":false}}'),
    (v_unset, v_brand, v_owner, 'Unset', 'i4995c-unset', 'rsvp', 'scheduled', 'public', 'UTC',
      'USD', now(), 'manual', true, 2, v_secret, '{}');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT e, now() + interval '2 days', now() + interval '3 days', 'UTC', true
    FROM unnest(ARRAY[v_hidden, v_open, v_unset]) e;

  -- T1: every state on each kind of event, opened signed out, by the invited
  -- friend and by the inviter. An unset privacy choice counts as hidden.
  FOR v_event IN SELECT * FROM (VALUES
    (v_hidden, 'hidden', true, v_secret), (v_unset, 'unset', true, v_secret), (v_open, 'public', false, '1 Public Road')
  ) e(id, kind, withheld, address) LOOP
    FOR v_case IN SELECT * FROM (VALUES
      ('going', 'pending', false), ('maybe', 'approved', false), ('waitlisted', 'approved', false),
      ('not_going', 'approved', false), ('going', 'denied', false), ('going', 'approved', true)
    ) c(attendance, approval, allowed) LOOP
      v_n := v_n + 1;
      v_rsvp := gen_random_uuid(); v_guest := gen_random_uuid();
      INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, guest_email, guest_phone,
        rsvp_status, approval_status, plus_count, qr_code)
      VALUES (v_rsvp, v_event.id, NULL, 'Ada', 'i4995c-' || v_n || '@example.test', '+15550204951',
        v_case.attendance, v_case.approval, 1, 'mingla-rsvp:4995c-' || v_n);
      INSERT INTO public.event_rsvp_guests(id, rsvp_id, phone, qr_code)
      VALUES (v_guest, v_rsvp, '+1555021' || lpad(v_n::text, 4, '0'), 'mingla-rsvp:4995c-g' || v_n);
      v_code := public.mint_claim_link('rsvp_guest', v_guest)->>'code';
      FOREACH v_viewer IN ARRAY ARRAY[NULL, v_gus, v_ada]::uuid[] LOOP
        v_res := public.rsvp_guest_resolve(v_code, v_viewer);
        PERFORM pg_temp.ok(v_res->>'guestId' = v_guest::text AND v_res->'event'->>'title' IS NOT NULL
          AND v_res->'event' ? 'venueLine'
          AND v_res->'event'->>'venueLine' IS NOT DISTINCT FROM
            CASE WHEN v_case.allowed OR NOT v_event.withheld THEN v_event.address END
          AND (v_res::text LIKE '%Secret Street%') = (v_case.allowed AND v_event.withheld),
          format('T1 %s event, %s/%s, viewer %s', v_event.kind, v_case.attendance, v_case.approval,
            CASE v_viewer WHEN v_gus THEN 'friend' WHEN v_ada THEN 'inviter' ELSE 'signed out' END));
      END LOOP;
    END LOOP;
  END LOOP;

  -- T2: the real path: RSVP with a plus-one, waiting for the host, approved,
  -- claimed, then put back to waiting.
  v_res := public.submit_event_rsvp(v_hidden, v_ada, 'Ada Obi', 'i4995c-ada@example.test',
    '+15550204951', 'going', 1,
    jsonb_build_array(jsonb_build_object('phone', '+15550204952', 'phoneCountryIso', 'US')), NULL, 'US');
  v_rsvp := (v_res->>'rsvpId')::uuid;
  SELECT id INTO v_guest FROM public.event_rsvp_guests WHERE rsvp_id = v_rsvp;
  PERFORM pg_temp.ok((SELECT approval_status = 'pending' FROM public.event_rsvps WHERE id = v_rsvp)
    AND v_guest IS NOT NULL, 'T2 the RSVP and its plus-one wait for the host');
  v_code := public.mint_claim_link('rsvp_guest', v_guest)->>'code';
  v_res := public.rsvp_guest_resolve(v_code, NULL);
  PERFORM pg_temp.ok(v_res->>'status' = 'not_eligible' AND v_res::text NOT LIKE '%Secret Street%'
    AND v_res->'event'->>'title' = 'Hidden' AND v_res->'event'->>'startsAt' IS NOT NULL
    AND v_res->'event'->>'eventUrl' IS NOT NULL,
    'T2 waiting: the link names the event but not the address');
  UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = v_rsvp;
  v_res := public.rsvp_guest_resolve(v_code, NULL);
  PERFORM pg_temp.ok(v_res->>'status' = 'open' AND v_res->'event'->>'venueLine' = v_secret,
    'T2 approved: the link carries the address');
  v_res := public.rsvp_guest_claim(v_gus, v_code, NULL);
  PERFORM pg_temp.ok(v_res->>'outcome' = 'claimed', 'T2 the friend can still claim: ' || v_res::text);
  v_res := public.rsvp_guest_resolve(v_code, v_gus);
  PERFORM pg_temp.ok(v_res->>'status' = 'claimed' AND (v_res->>'claimedByViewer')::boolean
    AND v_res->'event'->>'venueLine' = v_secret, 'T2 claimed: the friend sees the address');
  UPDATE public.event_rsvps SET approval_status = 'pending' WHERE id = v_rsvp;
  PERFORM pg_temp.ok(public.rsvp_guest_resolve(v_code, v_gus)::text NOT LIKE '%Secret Street%',
    'T2 approval taken back: the address goes too');

  -- T3: grants unchanged, declared gate carrier.
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.rsvp_guest_resolve(text,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.rsvp_guest_resolve(text,uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.rsvp_guest_resolve(text,uuid)', 'EXECUTE'), 'T3 grants');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.issue_2489_gate_carriers
    WHERE object_name = 'rsvp_guest_resolve'), 'T3 gate carrier');
END;
$test$;
ROLLBACK;
