-- #4995 — a withheld address in RSVP messages and shared RSVPs.
--
-- MINGLA-INVARIANT: I-4995-MESSAGE-ADDRESS-APPROVED-ONLY | issue #4995 | an rsvp_notifications payload carries venueLine for an event that withholds its address (issue_2489_address_withheld) only while the RSVP is going and approved, whoever wrote the key; a public address is unchanged.
-- MINGLA-INVARIANT: I-4995-SHARED-RSVP-APPROVED-ONLY | issue #4995 | pg_my_shared_purchases gives an RSVP row no withheld address unless it is going and approved, and no pass code before approval.
--
-- FAILS-ON-REVERT: restore the 20280705104422 rsvp_prepare_notification -> T1 red.
\set ON_ERROR_STOP on
\ir ../20290319104995_issue_4995_approved_details_everywhere.sql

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
  v_owner uuid := '49951000-0000-4000-8000-000000000001';
  v_brand uuid := '49951000-0000-4000-8000-000000000002';
  v_hidden uuid := '49951000-0000-4000-8000-000000000003';
  v_open uuid := '49951000-0000-4000-8000-000000000004';
  v_guest uuid := '49951000-0000-4000-8000-000000000011';
  v_holder uuid := '49951000-0000-4000-8000-000000000012';
  v_rsvp uuid := '49951000-0000-4000-8000-000000000021';
  v_rsvp_open uuid := '49951000-0000-4000-8000-000000000022';
  v_secret text := '12 Secret Street, Lagos';
  v_payload jsonb; v_item jsonb; v_case record; v_v2 boolean; v_n integer := 0;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v_owner, 'i4995b-owner@example.test'),
    (v_guest, 'i4995b-guest@example.test'), (v_holder, 'i4995b-holder@example.test');
  INSERT INTO public.creator_accounts(id, email) VALUES (v_owner, 'i4995b-owner@example.test');
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
    payment_country, pricing_region, pricing_currency)
  VALUES (v_brand, v_owner, 'Issue 4995b', 'issue-4995b', 'USD', 'stripe', 'US', 'US', 'USD');
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility,
    timezone, currency, published_at, rsvp_approval_mode, location_text, theme)
  VALUES (v_hidden, v_brand, v_owner, 'Hidden', 'i4995b-hidden', 'rsvp', 'scheduled', 'public', 'UTC',
      'USD', now(), 'manual', v_secret, '{"business_event":{"hideAddressUntilTicket":true}}'),
    (v_open, v_brand, v_owner, 'Open', 'i4995b-open', 'rsvp', 'scheduled', 'public', 'UTC',
      'USD', now(), 'manual', '1 Public Road', '{"business_event":{"hideAddressUntilTicket":false}}');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  VALUES (v_hidden, now() + interval '2 days', now() + interval '3 days', 'UTC', true),
         (v_open, now() + interval '2 days', now() + interval '3 days', 'UTC', true);
  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, guest_email, guest_phone,
    rsvp_status, approval_status, qr_code)
  VALUES (v_rsvp, v_hidden, v_guest, 'G', 'i4995b-proved@example.test', '+15555550131', 'going', 'pending', 'mingla-rsvp:4995b-1'),
    (v_rsvp_open, v_open, v_guest, 'G', 'i4995b-proved@example.test', '+15555550131', 'going', 'pending', 'mingla-rsvp:4995b-2');

  -- T1: every state, with the message enrichment off and on.
  FOREACH v_v2 IN ARRAY ARRAY[false, true] LOOP
    UPDATE public.issue_4063_switches SET enabled = v_v2 WHERE name IN ('messages_v2', 'rsvp_messages_v2');
    PERFORM pg_temp.ok(public.issue_4063_switch_on('rsvp_messages_v2') = v_v2, 'T1 switch is ' || v_v2);
    FOR v_case IN SELECT * FROM (VALUES
      ('going', 'pending', false), ('maybe', 'approved', false), ('waitlisted', 'approved', false),
      ('not_going', 'approved', false), ('going', 'denied', false), ('going', 'approved', true)
    ) c(attendance, approval, allowed) LOOP
      v_n := v_n + 1;
      UPDATE public.event_rsvps SET rsvp_status = v_case.attendance, approval_status = v_case.approval
       WHERE id IN (v_rsvp, v_rsvp_open);
      INSERT INTO public.rsvp_notifications(event_id, rsvp_id, status, template_key, payload, idempotency_key, attempt_count)
      VALUES (v_hidden, v_rsvp, 'pending', 'rsvp_acknowledgement',
        jsonb_build_object('role', 'primary', 'venueLine', v_secret), 'i4995b:own:' || v_n, 0)
      RETURNING payload INTO v_payload;
      PERFORM pg_temp.ok((v_payload ? 'venueLine') = v_case.allowed
        AND (v_payload::text LIKE '%Secret Street%') = v_case.allowed,
        format('T1 v2=%s %s/%s address present=%s (caller key)', v_v2, v_case.attendance, v_case.approval, v_case.allowed));
      INSERT INTO public.rsvp_notifications(event_id, rsvp_id, status, template_key, payload, idempotency_key, attempt_count)
      VALUES (v_hidden, v_rsvp, 'pending', 'rsvp_acknowledgement', '{"role":"primary"}', 'i4995b:enr:' || v_n, 0)
      RETURNING payload INTO v_payload;
      PERFORM pg_temp.ok((v_payload::text LIKE '%Secret Street%') = (v_case.allowed AND v_v2),
        format('T1 v2=%s %s/%s enrichment', v_v2, v_case.attendance, v_case.approval));
      -- An update of the payload cannot put it back.
      UPDATE public.rsvp_notifications SET payload = payload || jsonb_build_object('venueLine', v_secret)
       WHERE idempotency_key = 'i4995b:enr:' || v_n RETURNING payload INTO v_payload;
      PERFORM pg_temp.ok((v_payload ? 'venueLine') = v_case.allowed, 'T1 payload update obeys the rule');
      -- A public address always travels.
      INSERT INTO public.rsvp_notifications(event_id, rsvp_id, status, template_key, payload, idempotency_key, attempt_count)
      VALUES (v_open, v_rsvp_open, 'pending', 'rsvp_acknowledgement',
        '{"role":"primary","venueLine":"1 Public Road"}', 'i4995b:open:' || v_n, 0)
      RETURNING payload INTO v_payload;
      PERFORM pg_temp.ok(v_payload->>'venueLine' = '1 Public Road', 'T1 a public address is unchanged');
    END LOOP;
  END LOOP;

  -- T2: the real functions: acknowledgement while pending, pass on approval.
  -- Leaving the list in T1 cleared the pass code; put it back.
  UPDATE public.event_rsvps SET rsvp_status = 'going', approval_status = 'pending' WHERE id = v_rsvp;
  UPDATE public.event_rsvps SET qr_code = 'mingla-rsvp:4995b-1' WHERE id = v_rsvp;
  PERFORM public.enqueue_rsvp_acknowledgement(v_rsvp);
  PERFORM pg_temp.ok((SELECT count(*) = 1 AND bool_and(payload::text NOT LIKE '%Secret Street%'
      AND payload->>'eventName' = 'Hidden' AND payload ? 'eventUrl' AND payload ? 'eventStartAt')
    FROM public.rsvp_notifications WHERE rsvp_id = v_rsvp AND idempotency_key LIKE 'rsvp_ack:%'),
    'T2 the Request sent message has the event but not the address');
  UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = v_rsvp;
  PERFORM public.enqueue_rsvp_pass(v_rsvp, NULL);
  PERFORM pg_temp.ok((SELECT count(*) = 1 AND bool_and(payload->>'venueLine' = v_secret)
    FROM public.rsvp_notifications WHERE rsvp_id = v_rsvp AND idempotency_key LIKE 'rsvp_pass:%'),
    'T2 the approved pass message carries the address');

  -- T3: an RSVP shared with a second account.
  INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via)
  VALUES (v_holder, 'email', 'i4995b-proved@example.test', 'email_code');
  INSERT INTO public.purchase_shared_holders(kind, source_id, user_id) VALUES ('rsvp', v_rsvp, v_holder);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_holder, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_holder::text, true);
  v_item := public.pg_my_shared_purchases() -> 0;
  PERFORM pg_temp.ok(v_item->>'locationText' = v_secret AND v_item->>'qrCode' = 'mingla-rsvp:4995b-1',
    'T3 approved shared RSVP has the address and pass');
  UPDATE public.event_rsvps SET approval_status = 'pending' WHERE id = v_rsvp;
  v_item := public.pg_my_shared_purchases() -> 0;
  PERFORM pg_temp.ok(v_item->>'rsvpId' = v_rsvp::text AND v_item->>'locationText' IS NULL
    AND v_item->>'qrCode' IS NULL, 'T3 pending shared RSVP has neither');

  -- T4: grants unchanged, both declared gate carriers.
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.pg_my_shared_purchases()', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.pg_my_shared_purchases()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.rsvp_prepare_notification()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.rsvp_prepare_notification()', 'EXECUTE'), 'T4 grants');
  PERFORM pg_temp.ok((SELECT count(*) = 2 FROM public.issue_2489_gate_carriers
    WHERE object_name IN ('rsvp_prepare_notification', 'pg_my_shared_purchases')), 'T4 gate carriers');
END;
$test$;
ROLLBACK;
