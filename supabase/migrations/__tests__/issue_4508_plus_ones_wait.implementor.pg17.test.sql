-- #4508 plus-ones wait until they are in (20290410014508).
--
-- MINGLA-INVARIANT: I-4508-PLUS-ONE-HEARS-ONCE-IN | issue #4508 | while an RSVP is pending, waitlisted, maybe or denied its plus-ones have no message row of any kind; the person who answered has exactly one answer message; a plus-one's first message is the pass, once the RSVP is going and approved.
\set ON_ERROR_STOP on
-- Earlier #4508 suites re-apply the first migration; load the current rules.
\ir ../20290410004508_issue_4508_web_plus_ones.sql
\ir ../20290410014508_issue_4508_plus_ones_wait_until_in.sql
BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_message text) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION '#4508 wait FAIL: %', p_message; END IF;
END
$fn$;
-- Messages for this RSVP by template and role.
CREATE FUNCTION pg_temp.sent(p_rsvp uuid, p_template text, p_role text) RETURNS integer LANGUAGE sql AS $fn$
  SELECT count(*)::integer FROM public.rsvp_notifications
   WHERE rsvp_id = p_rsvp AND template_key = p_template AND payload->>'role' = p_role;
$fn$;

DO $test$
DECLARE
  v_owner uuid := '45083000-0000-4000-8000-000000000001';
  v_brand uuid := '45083000-0000-4000-8000-000000000002';
  v_manual uuid := '45083000-0000-4000-8000-000000000003';
  v_auto uuid := '45083000-0000-4000-8000-000000000004';
  v_full uuid := '45083000-0000-4000-8000-000000000005';
  v_friend uuid := '45083000-0000-4000-8000-000000000011';
  v_pepper text := repeat('p', 64);
  v_res jsonb; v_rsvp uuid;
BEGIN
  INSERT INTO auth.users(id, email) VALUES
    (v_owner, 't4508p-owner@example.test'), (v_friend, 't4508p-friend@example.test');
  INSERT INTO public.profiles(id, email, display_name, phone)
  VALUES (v_friend, 't4508p-friend@example.test', 'Fola Friend', '+15550207002')
  ON CONFLICT (id) DO UPDATE SET phone = EXCLUDED.phone;
  INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (v_friend, '+15550207002');
  INSERT INTO public.creator_accounts(id, email) VALUES (v_owner, 't4508p-owner@example.test');
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, pricing_region,
    pricing_currency, default_currency, contact_email)
  VALUES (v_brand, v_owner, 'Issue 4508 Wait', 'issue-4508-wait', 'stripe', 'US', 'USD', 'USD', 'host-4508p@example.test');
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility,
    timezone, currency, rsvp_capacity, rsvp_waitlist_enabled, rsvp_approval_mode,
    rsvp_allow_plus_ones, rsvp_plus_ones_max, published_at, theme)
  VALUES
    (v_manual, v_brand, v_owner, 'Manual', 'manual-4508p', 'rsvp', 'scheduled', 'public', 'America/New_York', 'USD', NULL, false, 'manual', true, 5, now(), '{}'),
    (v_auto, v_brand, v_owner, 'Auto', 'auto-4508p', 'rsvp', 'scheduled', 'public', 'America/New_York', 'USD', NULL, false, 'auto', true, 5, now(), '{}'),
    (v_full, v_brand, v_owner, 'Full', 'full-4508p', 'rsvp', 'scheduled', 'public', 'America/New_York', 'USD', 1, true, 'auto', true, 5, now(), '{}');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT e, now() + interval '10 days', now() + interval '10 days 4 hours', 'America/New_York', true
    FROM unnest(ARRAY[v_manual, v_auto, v_full]) e;

  -- Pending, signed out, two plus-ones. Only Ada hears.
  v_res := public.submit_event_rsvp_with_delivery(v_manual, NULL, 'Ada Obi', 't4508p-ada@example.test', '+15550207001',
    'going', 2, '[{"phone":"+15550207003","phoneCountryIso":"US"},{"phone":"+15550207004","phoneCountryIso":"US"}]', v_pepper, 'US');
  v_rsvp := (v_res->>'rsvpId')::uuid;
  PERFORM pg_temp.ok(v_res->>'approvalStatus' = 'pending'
    AND (SELECT count(*) FROM public.event_rsvp_guests WHERE rsvp_id = v_rsvp) = 2, 'seed: pending with two plus-ones');
  PERFORM pg_temp.ok(pg_temp.sent(v_rsvp, 'rsvp_acknowledgement', 'primary') = 1, 'pending: Ada hears once');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.rsvp_notifications
    WHERE rsvp_id = v_rsvp AND payload->>'role' IS DISTINCT FROM 'primary'), 'pending: the plus-ones hear nothing');

  -- Denied: still nothing for them.
  UPDATE public.event_rsvps SET approval_status = 'denied' WHERE id = v_rsvp;
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.rsvp_notifications
    WHERE rsvp_id = v_rsvp AND payload ? 'guestId'), 'denied: the plus-ones hear nothing');

  -- Approved: each plus-one's first message is the pass.
  UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = v_rsvp;
  PERFORM public.enqueue_rsvp_pass(v_rsvp, v_pepper);
  PERFORM pg_temp.ok((SELECT count(DISTINCT payload->>'guestId') = 2 AND bool_and(template_key <> 'rsvp_acknowledgement')
    FROM public.rsvp_notifications WHERE rsvp_id = v_rsvp AND payload ? 'guestId'), 'approved: both plus-ones get their pass');

  -- Signed in, with a plus-one who has an account: the same.
  v_res := public.submit_event_rsvp_with_delivery(v_manual, v_owner, 'Olu Owner', 't4508p-owner@example.test', '+15550207009',
    'going', 1, '[{"phone":"+15550207002","phoneCountryIso":"US"}]', v_pepper, 'US');
  v_rsvp := (v_res->>'rsvpId')::uuid;
  PERFORM pg_temp.ok((SELECT matched_user_id FROM public.event_rsvp_guests WHERE rsvp_id = v_rsvp) = v_friend, 'seed: matched friend');
  PERFORM pg_temp.ok(pg_temp.sent(v_rsvp, 'rsvp_acknowledgement', 'primary') = 1
    AND (SELECT count(*) FROM public.rsvp_notifications WHERE rsvp_id = v_rsvp) = 1, 'pending: a friend with an account hears nothing');

  -- Maybe: only the person who answered.
  v_res := public.submit_event_rsvp_with_delivery(v_auto, NULL, 'May Be', 't4508p-may@example.test', '+15550207011',
    'maybe', 1, '[{"phone":"+15550207012","phoneCountryIso":"US"}]', v_pepper, 'US');
  v_rsvp := (v_res->>'rsvpId')::uuid;
  PERFORM pg_temp.ok(v_res->>'status' = 'maybe' AND (SELECT count(*) FROM public.event_rsvp_guests WHERE rsvp_id = v_rsvp) = 1
    AND (SELECT count(*) FROM public.rsvp_notifications WHERE rsvp_id = v_rsvp) = 1
    AND pg_temp.sent(v_rsvp, 'rsvp_acknowledgement', 'primary') = 1, 'maybe: only the person who answered hears');

  -- Waitlisted: only the person who answered.
  PERFORM public.submit_event_rsvp_with_delivery(v_full, NULL, 'First In', 't4508p-first@example.test', '+15550207021',
    'going', 0, '[]', v_pepper, 'US');
  v_res := public.submit_event_rsvp_with_delivery(v_full, NULL, 'Wai Ting', 't4508p-wait@example.test', '+15550207022',
    'going', 1, '[{"phone":"+15550207023","phoneCountryIso":"US"}]', v_pepper, 'US');
  v_rsvp := (v_res->>'rsvpId')::uuid;
  PERFORM pg_temp.ok(v_res->>'status' = 'waitlisted' AND (SELECT count(*) FROM public.event_rsvp_guests WHERE rsvp_id = v_rsvp) = 1
    AND (SELECT count(*) FROM public.rsvp_notifications WHERE rsvp_id = v_rsvp) = 1
    AND pg_temp.sent(v_rsvp, 'rsvp_acknowledgement', 'primary') = 1, 'waitlisted: only the person who answered hears');

  -- No approval needed: the plus-one's pass still goes out at once.
  v_res := public.submit_event_rsvp_with_delivery(v_auto, NULL, 'Goi Ng', 't4508p-going@example.test', '+15550207031',
    'going', 1, '[{"phone":"+15550207032","phoneCountryIso":"US"}]', v_pepper, 'US');
  v_rsvp := (v_res->>'rsvpId')::uuid;
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.rsvp_notifications WHERE rsvp_id = v_rsvp AND payload ? 'guestId')
    AND NOT EXISTS (SELECT 1 FROM public.rsvp_notifications WHERE rsvp_id = v_rsvp AND template_key = 'rsvp_acknowledgement'),
    'auto: passes only, at once');

  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.enqueue_rsvp_acknowledgement(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.enqueue_rsvp_acknowledgement(uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.enqueue_rsvp_acknowledgement(uuid)', 'EXECUTE'), 'grants unchanged');
END;
$test$;

ROLLBACK;
