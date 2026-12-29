-- #4508 web plus-ones and Open in Maps (20290410004508).
--
-- These supersede I-4508-SIGNED-OUT-SUBMIT-NO-ORACLE and
-- I-4508-SIGNED-OUT-TEXT-CEILING in issue_4508_bring_a_friend.implementor.pg17.test.sql,
-- which re-applies and proves the migration as it first shipped.
--
-- MINGLA-INVARIANT: I-4508-WEB-GUEST-ONE-ANSWER | issue #4508 | a signed-out submit_event_rsvp with guests gives one answer for every valid number (new, listed as a guest, listed as a primary, an account on the list, released, over its text limit): the same JSON apart from the digits typed, one place each in plus_count, no guest id, name, account or reason.
-- MINGLA-INVARIANT: I-4508-HELD-PLACE-HAS-NO-PERSON | issue #4508 | a web plus-one who already has a place is stored as sms_hold already_listed with no phone, email, name or account (table check), so no text, match, claim, audience or brand People path can reach them; only the host sees the last four digits and "already listed".
-- MINGLA-INVARIANT: I-4508-WEB-GUEST-LIMITS | issue #4508 | per rolling 24 hours a signed-out inviter's numbers stop at 100 per connection, 500 per event and 20 per person (same email or same phone, stored hashed); signed-in inviters keep 20; a number keeps 3 invites and a held place uses none of them.
-- MINGLA-INVARIANT: I-4508-WEB-TEXT-WAITS | issue #4508 | texts to web plus-ones stop at 1,000 per rolling 24 hours: the next one is told when to retry and is never dropped while the event is still to come; the same guest's retry spends no second slot; the 300th records one early ops alert for the day; guests of signed-in inviters are not counted.
-- MINGLA-INVARIANT: I-4508-HOST-REMOVES-HELD-ONLY | issue #4508 | host_remove_held_rsvp_guest removes only a held place, only for an event manager of that brand, and frees the spot.
-- MINGLA-INVARIANT: I-4508-TICKET-WHERE-SAME-LOCK | issue #4508 | fetch_my_rsvp_places returns the pin, place name and street address only for the caller's own approved going RSVPs (and claimed plus-one places), never while approval is pending, never for someone else and never for an online event.
\set ON_ERROR_STOP on
\ir ../20290410004508_issue_4508_web_plus_ones.sql

BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_message text) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION '#4508 web FAIL: %', p_message; END IF;
END
$fn$;
CREATE FUNCTION pg_temp.err(p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE p_sql;
  RETURN '';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END
$fn$;
CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE sql AS $fn$
  SELECT set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE
    jsonb_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
  SELECT set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
$fn$;
CREATE FUNCTION pg_temp.from_ip(p_n integer) RETURNS void LANGUAGE sql AS $fn$
  SELECT set_config('request.headers', jsonb_build_object('x-mingla-rsvp-client',
    encode(sha256(convert_to('t4508w-' || p_n, 'UTF8')), 'hex'))::text, true);
$fn$;
-- A signed-out submit with these guest numbers.
CREATE FUNCTION pg_temp.web(p_event uuid, p_email text, p_phone text, VARIADIC p_guests text[])
RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT public.submit_event_rsvp(p_event, NULL, 'Webb Guest', p_email, p_phone, 'going',
    cardinality(p_guests), (SELECT jsonb_agg(jsonb_build_object('phone', g, 'phoneCountryIso', 'US')) FROM unnest(p_guests) g),
    NULL, 'US');
$fn$;

DO $test$
DECLARE
  v_owner uuid := '45082000-0000-4000-8000-000000000001';
  v_brand uuid := '45082000-0000-4000-8000-000000000002';
  v_event uuid := '45082000-0000-4000-8000-000000000003';
  v_other uuid := '45082000-0000-4000-8000-000000000004';
  v_past  uuid := '45082000-0000-4000-8000-000000000005';
  v_ada   uuid := '45082000-0000-4000-8000-000000000011';
  v_gus   uuid := '45082000-0000-4000-8000-000000000012';
  v_eve   uuid := '45082000-0000-4000-8000-000000000013';
  v_kind text; v_phone text; v_i integer := 0;
  v_res jsonb; v_first jsonb; v_answer jsonb; v_err text; v_guest uuid; v_rsvp uuid; v_count integer;
  v_held uuid; v_real uuid; v_slot jsonb; v_row record; v_going_before integer;
BEGIN
  INSERT INTO auth.users(id, email) VALUES
    (v_owner, 't4508w-owner@example.test'), (v_ada, 't4508w-ada@example.test'),
    (v_gus, 't4508w-gus@example.test'), (v_eve, 't4508w-eve@example.test');
  INSERT INTO public.profiles(id, email, display_name, first_name, last_name, phone) VALUES
    (v_ada, 't4508w-ada@example.test', 'Ada Obi', 'Ada', 'Obi', '+15550206001'),
    (v_gus, 't4508w-gus@example.test', 'Gus Grant', 'Gus', 'Grant', NULL)
  ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name,
    first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name, phone = EXCLUDED.phone;
  -- Gus proved two numbers' worth of identity: one on the list as an account,
  -- typed later by another number he also proved.
  INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (v_gus, '+15550206004');
  INSERT INTO public.creator_accounts(id, email) VALUES (v_owner, 't4508w-owner@example.test');
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, pricing_region,
    pricing_currency, default_currency, contact_email)
  VALUES (v_brand, v_owner, 'Issue 4508 Web', 'issue-4508-web', 'stripe', 'US', 'USD', 'USD', 'host-4508w@example.test');
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility,
    timezone, currency, rsvp_capacity, rsvp_waitlist_enabled, rsvp_approval_mode,
    rsvp_allow_plus_ones, rsvp_plus_ones_max, published_at, location_text, location_geo, theme)
  VALUES
    (v_event, v_brand, v_owner, 'Web Night', 'web-4508', 'rsvp', 'scheduled', 'public', 'America/New_York',
     'USD', NULL, false, 'manual', true, 5, now(), 'Secret spot · 123 Example Ave, Raleigh', point(-78.74, 35.79),
     '{"business_event":{"hideAddressUntilTicket":true,"location":{"venueName":"Secret spot"}}}'),
    (v_other, v_brand, v_owner, 'Other Night', 'other-4508w', 'rsvp', 'scheduled', 'public', 'America/New_York',
     'USD', NULL, false, 'auto', true, 5, now(), 'Online', NULL, '{}'),
    (v_past, v_brand, v_owner, 'Past Night', 'past-4508w', 'rsvp', 'scheduled', 'public', 'America/New_York',
     'USD', NULL, false, 'auto', true, 5, now(), NULL, NULL, '{}');
  UPDATE public.events SET is_online = true, online_url = 'https://example.test/x' WHERE id = v_other;
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master) VALUES
    (v_event, now() + interval '10 days', now() + interval '10 days 4 hours', 'America/New_York', true),
    (v_other, now() + interval '9 days', now() + interval '9 days 4 hours', 'America/New_York', true),
    (v_past, now() + interval '1 hour', now() + interval '2 hours', 'America/New_York', true);

  -- The list: Ada (signed in) with a guest by number, and Gus on his own.
  PERFORM public.submit_event_rsvp(v_event, v_ada, 'Ada Obi', 't4508w-ada@example.test', '+15550206001',
    'going', 1, '[{"phone":"+15550206002","phoneCountryIso":"US"}]', NULL, 'US');
  PERFORM public.submit_event_rsvp(v_event, v_gus, 'Gus Grant', 't4508w-gus@example.test', '+15550206099',
    'going', 0, '[]', NULL, 'US');
  -- A released number, and one past its 3 invites.
  INSERT INTO public.rsvp_guest_releases(event_id, phone_digits, release_count) VALUES (v_event, '15550206003', 5);
  INSERT INTO public.rsvp_guest_invite_log(inviter_key, event_id, phone_digits)
  SELECT 'user:' || v_eve, v_other, '15550206005' FROM generate_series(1, 3);
  PERFORM pg_temp.ok(public.rsvp_guest_number_barred(v_event, '15550206003', NULL), 'seed: the released number is barred');

  -- ---- One answer for every kind of number ---------------------------------
  FOR v_kind, v_phone IN VALUES ('new', '+15550206010'), ('guest', '+15550206002'), ('primary', '+15550206001'),
      ('account', '+15550206004'), ('released', '+15550206003'), ('over_limit', '+15550206005') LOOP
    v_i := v_i + 1;
    PERFORM pg_temp.from_ip(v_i);
    v_res := pg_temp.web(v_event, 't4508w-s' || v_i || '@example.test', '+1555020610' || v_i, v_phone);
    v_rsvp := (v_res->>'rsvpId')::uuid;
    PERFORM pg_temp.ok(v_res->'guests'->0->>'phoneLast4' = right(v_phone, 4), v_kind || ': the digits typed come back');
    v_answer := jsonb_set(v_res - 'rsvpId', '{guests,0,phoneLast4}', '"0000"');
    v_first := coalesce(v_first, v_answer);
    PERFORM pg_temp.ok(v_answer = v_first, v_kind || ' answers like a new number: ' || v_answer::text);
    PERFORM pg_temp.ok((SELECT plus_count FROM public.event_rsvps WHERE id = v_rsvp) = 1, v_kind || ': one place');
    SELECT * INTO v_row FROM public.event_rsvp_guests WHERE rsvp_id = v_rsvp;
    PERFORM pg_temp.ok(v_row.added_signed_out AND v_row.invited_by_user_id IS NULL, v_kind || ': marked web');
    IF v_kind IN ('new', 'over_limit') THEN
      PERFORM pg_temp.ok(v_row.phone = v_phone AND v_row.sms_hold IS NOT DISTINCT FROM
        CASE v_kind WHEN 'over_limit' THEN 'number_limit' END, v_kind || ': a real guest');
      IF v_kind = 'new' THEN v_real := v_row.id; END IF;
    ELSE
      PERFORM pg_temp.ok(v_row.sms_hold = 'already_listed' AND v_row.phone IS NULL AND v_row.matched_user_id IS NULL
        AND v_row.held_phone_last4 = right(v_phone, 4), v_kind || ': a held place with no person');
      v_held := v_row.id;
    END IF;
  END LOOP;
  PERFORM pg_temp.ok(v_first->'guests'->0->'guestId' = 'null'::jsonb
    AND (v_first->'guests'->0->>'willText')::boolean AND NOT (v_first->'guests'->0->>'onMingla')::boolean,
    'no id, no account: ' || v_first::text);
  v_err := pg_temp.err(format('UPDATE public.event_rsvp_guests SET phone = ''+15550206002'' WHERE id = %L', v_held));
  PERFORM pg_temp.ok(v_err LIKE '%held_place_check%', 'a held place can never be given a number: ' || v_err);

  -- Two numbers of one account in one party: the second is held, not refused.
  INSERT INTO auth.users(id, email) VALUES ('45082000-0000-4000-8000-000000000014', 't4508w-two@example.test');
  INSERT INTO public.profiles(id, email, display_name) VALUES ('45082000-0000-4000-8000-000000000014', 't4508w-two@example.test', 'Two Numbers')
  ON CONFLICT (id) DO NOTHING;
  -- What the submitter typed about their own party is still said plainly.
  PERFORM pg_temp.from_ip(20);
  v_err := pg_temp.err(format($s$SELECT pg_temp.web(%L, 't4508w-own@example.test', '+15550206200', '+15550206200')$s$, v_event));
  PERFORM pg_temp.ok(v_err = 'rsvp_guest_own_number', 'own number: ' || v_err);
  v_err := pg_temp.err(format($s$SELECT pg_temp.web(%L, 't4508w-own@example.test', '+15550206200', '+15550206201', '+15550206201')$s$, v_event));
  PERFORM pg_temp.ok(v_err = 'rsvp_guest_duplicate', 'twice in one party: ' || v_err);
  v_err := pg_temp.err(format($s$SELECT pg_temp.web(%L, 't4508w-own@example.test', '+15550206200', '+15550206201', '+15550206202', '+15550206203', '+15550206204', '+15550206205', '+15550206206')$s$, v_event));
  PERFORM pg_temp.ok(v_err = 'rsvp_plus_ones_exceeded', 'the host limit: ' || v_err);
  -- A typed name or email from the web is dropped; a friend pick is refused.
  v_res := public.submit_event_rsvp(v_event, NULL, 'Webb', 't4508w-named@example.test', '+15550206210', 'going', 1,
    '[{"name":"Rude Words","email":"stranger-4508w@example.test","phone":"+15550206211"}]', NULL, 'US');
  PERFORM pg_temp.ok((SELECT name IS NULL AND email IS NULL FROM public.event_rsvp_guests
    WHERE rsvp_id = (v_res->>'rsvpId')::uuid), 'a web guest carries a number only');
  v_err := pg_temp.err(format($s$SELECT public.submit_event_rsvp(%L, NULL, 'Webb', 't4508w-pick@example.test',
    '+15550206212', 'going', 1, '[{"userId":"%s"}]', NULL, 'US')$s$, v_event, v_gus));
  PERFORM pg_temp.ok(v_err = 'rsvp_guest_keys_invalid', 'no friend pick signed out: ' || v_err);
  -- A signed-in inviter is still told.
  v_err := pg_temp.err(format($s$SELECT public.submit_event_rsvp(%L, %L, 'Eve', 't4508w-eve@example.test',
    '+15550206013', 'going', 1, '[{"phone":"+15550206002"}]', NULL, 'US')$s$, v_event, v_eve));
  PERFORM pg_temp.ok(v_err = 'rsvp_guest_already_listed', 'signed in keeps the named refusal: ' || v_err);

  -- ---- Approval: the held place is never messaged --------------------------
  UPDATE public.event_rsvps SET approval_status = 'approved'
   WHERE id IN (SELECT rsvp_id FROM public.event_rsvp_guests WHERE id IN (v_held, v_real));
  UPDATE public.event_rsvps SET qr_code = 'mingla-rsvp:' || id WHERE id IN (SELECT rsvp_id FROM public.event_rsvp_guests WHERE id IN (v_held, v_real));
  UPDATE public.event_rsvp_guests SET qr_code = 'mingla-rsvp:' || id WHERE id IN (v_held, v_real);
  PERFORM public.enqueue_rsvp_pass((SELECT rsvp_id FROM public.event_rsvp_guests WHERE id = v_held), NULL);
  PERFORM public.enqueue_rsvp_pass((SELECT rsvp_id FROM public.event_rsvp_guests WHERE id = v_real), NULL);
  PERFORM pg_temp.ok((SELECT count(*) = 1 AND bool_and(n.status = 'skipped') FROM public.rsvp_notifications n
      WHERE n.payload->>'guestId' = v_held::text)
    AND NOT EXISTS (SELECT 1 FROM public.rsvp_notification_deliveries d JOIN public.rsvp_notifications n ON n.id = d.notification_id
      WHERE n.payload->>'guestId' = v_held::text), 'a held place queues no message on any channel');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.rsvp_notification_deliveries d JOIN public.rsvp_notifications n ON n.id = d.notification_id
      WHERE n.payload->>'guestId' = v_real::text AND d.channel = 'sms') = 1, 'a new number gets its one text once approved');
  PERFORM pg_temp.ok(public.rsvp_guest_message_context(v_held)->>'smsHold' IS NOT NULL, 'the sender would refuse it too');

  -- ---- The daily text limit ------------------------------------------------
  PERFORM pg_temp.ok((public.rsvp_guest_web_text_slot(v_real, 'invite')->>'allowed')::boolean, 'under the limit it goes');
  INSERT INTO public.rsvp_guest_web_texts(guest_id, kind, created_at)
  SELECT gen_random_uuid(), 'invite', now() - interval '23 hours' FROM generate_series(1, 298);
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.rsvp_guest_signed_out_ceiling_hits
    WHERE hit_day = (now() AT TIME ZONE 'UTC')::date), 'no alert under 300');
  SELECT g.id INTO v_guest FROM public.event_rsvp_guests g WHERE g.phone = '+15550206211';
  PERFORM public.rsvp_guest_web_text_slot(v_guest, 'invite');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.rsvp_guest_signed_out_ceiling_hits
    WHERE hit_day = (now() AT TIME ZONE 'UTC')::date), 'the 300th records the alert day');
  INSERT INTO public.rsvp_guest_web_texts(guest_id, kind, created_at)
  SELECT gen_random_uuid(), 'invite', now() - interval '2 hours' FROM generate_series(1, 700);
  SELECT g.id INTO v_guest FROM public.event_rsvp_guests g WHERE g.phone = '+15550206005';
  v_slot := public.rsvp_guest_web_text_slot(v_guest, 'invite');
  PERFORM pg_temp.ok(NOT (v_slot->>'allowed')::boolean
    AND (v_slot->>'retryAt')::timestamptz BETWEEN now() + interval '55 minutes' AND now() + interval '65 minutes',
    'past 1,000 the text waits for the oldest to age out: ' || v_slot::text);
  PERFORM pg_temp.ok(public.rsvp_guest_web_text_slot(v_guest, 'reminder') = '{"allowed": false, "retryAt": null}',
    'a reminder does not wait');
  PERFORM pg_temp.ok((public.rsvp_guest_web_text_slot(v_real, 'invite')->>'allowed')::boolean
    AND (SELECT count(*) FROM public.rsvp_guest_web_texts WHERE guest_id = v_real) = 1, 'a retry keeps its slot');
  PERFORM pg_temp.ok((public.rsvp_guest_web_text_slot((SELECT g.id FROM public.event_rsvp_guests g
    WHERE g.phone = '+15550206002'), 'invite')->>'allowed')::boolean, 'a signed-in inviter''s guest is not counted');
  PERFORM pg_temp.from_ip(21);
  v_res := pg_temp.web(v_past, 't4508w-past@example.test', '+15550206220', '+15550206221');
  UPDATE public.event_dates SET start_at = now() - interval '3 hours', end_at = now() - interval '1 hour' WHERE event_id = v_past;
  PERFORM pg_temp.ok(public.rsvp_guest_web_text_slot((SELECT g.id FROM public.event_rsvp_guests g
    WHERE g.phone = '+15550206221'), 'invite') = '{"allowed": false, "retryAt": null}', 'no text once the event is over');

  -- ---- Limits --------------------------------------------------------------
  PERFORM pg_temp.from_ip(30);
  PERFORM pg_temp.ok((public.rsvp_guest_signed_out_attempt(v_event, 100)->>'allowed')::boolean
    AND NOT (public.rsvp_guest_signed_out_attempt(v_event, 1)->>'allowed')::boolean, '100 a day per connection');
  INSERT INTO public.rsvp_guest_invite_log(inviter_key, event_id, phone_digits)
  SELECT public.rsvp_guest_inviter_key(NULL), v_other, '1555098' || lpad(i::text, 4, '0') FROM generate_series(1, 100) i;
  v_err := pg_temp.err(format($s$SELECT pg_temp.web(%L, 't4508w-l1@example.test', '+15550206301', '+15550206302')$s$, v_event));
  PERFORM pg_temp.ok(v_err = 'rsvp_guest_daily_cap', 'the 101st from one connection: ' || v_err);
  -- One person, four connections, two events: the same email, then the same phone.
  FOR v_i IN 1..4 LOOP
    PERFORM pg_temp.from_ip(40 + v_i);
    INSERT INTO public.rsvp_guest_invite_log(inviter_key, event_id, phone_digits, person_keys)
    SELECT public.rsvp_guest_inviter_key(NULL), v_other, '155509' || v_i || lpad(i::text, 4, '0'),
           public.rsvp_guest_person_keys(' T4508W-Person@example.test ', '+1 (555) 020-6400') FROM generate_series(1, 5) i;
  END LOOP;
  PERFORM pg_temp.from_ip(50);
  v_err := pg_temp.err(format($s$SELECT pg_temp.web(%L, 't4508w-person@example.test', '+15550206401', '+15550206402')$s$, v_event));
  PERFORM pg_temp.ok(v_err = 'rsvp_guest_daily_cap', 'the 21st for one email: ' || v_err);
  v_err := pg_temp.err(format($s$SELECT pg_temp.web(%L, 't4508w-fresh@example.test', '+15550206400', '+15550206402')$s$, v_event));
  PERFORM pg_temp.ok(v_err = 'rsvp_guest_daily_cap', 'the 21st for one phone: ' || v_err);
  PERFORM pg_temp.ok(pg_temp.err(format($s$SELECT pg_temp.web(%L, 't4508w-someone@example.test', '+15550206403', '+15550206402')$s$, v_event)) = '',
    'someone else is unaffected');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.rsvp_guest_invite_log WHERE person_keys::text ILIKE '%4508w%'),
    'the person is stored as a hash only');
  INSERT INTO public.rsvp_guest_invite_log(inviter_key, event_id, phone_digits)
  SELECT 'ip:' || encode(sha256(convert_to('e' || i, 'UTF8')), 'hex'), v_event, '1555097' || lpad(i::text, 4, '0') FROM generate_series(1, 500) i;
  PERFORM pg_temp.from_ip(51);
  v_err := pg_temp.err(format($s$SELECT pg_temp.web(%L, 't4508w-l5@example.test', '+15550206501', '+15550206502')$s$, v_event));
  PERFORM pg_temp.ok(v_err = 'rsvp_guest_daily_cap', 'past 500 a day on one event: ' || v_err);
  -- A held place spends none of the number's own three invites.
  PERFORM pg_temp.ok((SELECT count(*) FROM public.rsvp_guest_invite_log WHERE phone_digits = '15550206002' AND counts_text) = 1
    AND (SELECT count(*) FROM public.rsvp_guest_invite_log WHERE phone_digits = '15550206002') = 2,
    'a held number is logged but not as a text');

  -- ---- The host ------------------------------------------------------------
  PERFORM pg_temp.as_user(v_owner);
  PERFORM pg_temp.ok((SELECT count(*) FROM public.host_list_rsvp_guests(v_event) l, jsonb_array_elements(l.plus_checkins) g
      WHERE (g->>'alreadyListed')::boolean AND g->>'phoneLast4' ~ '^[0-9]{4}$' AND g->>'name' = 'Webb''s guest') = 4,
    'the host sees the four held places with their last four digits');
  PERFORM pg_temp.ok((SELECT NOT (g->>'alreadyListed')::boolean FROM public.host_list_rsvp_guests(v_event) l,
      jsonb_array_elements(l.plus_checkins) g WHERE g->>'id' = v_real::text), 'a real guest is not marked');
  PERFORM pg_temp.ok(pg_temp.err(format('SELECT public.host_remove_held_rsvp_guest(%L)', v_real)) = 'rsvp_guest_not_held',
    'a real guest cannot be removed here');
  PERFORM pg_temp.as_user(v_eve);
  PERFORM pg_temp.ok(pg_temp.err(format('SELECT public.host_remove_held_rsvp_guest(%L)', v_held)) = 'rsvp_not_found_or_forbidden',
    'a stranger cannot remove it');
  PERFORM pg_temp.as_user(NULL);
  PERFORM pg_temp.ok(pg_temp.err(format('SELECT public.host_remove_held_rsvp_guest(%L)', v_held)) = 'rsvp_not_found_or_forbidden',
    'nor can a signed-out caller');
  PERFORM pg_temp.as_user(v_owner);
  v_res := public.host_remove_held_rsvp_guest(v_held);
  PERFORM pg_temp.ok((v_res->>'removed')::boolean AND (v_res->>'plusCount')::integer = 0
    AND NOT EXISTS (SELECT 1 FROM public.event_rsvp_guests WHERE id = v_held), 'the host frees the spot: ' || v_res::text);

  -- ---- The ticket's Where --------------------------------------------------
  PERFORM pg_temp.as_user(v_ada);
  PERFORM pg_temp.ok((SELECT r.approval_status = 'pending' FROM public.event_rsvps r WHERE r.event_id = v_event AND r.user_id = v_ada)
    AND NOT EXISTS (SELECT 1 FROM public.fetch_my_rsvp_places()), 'nothing about the place before approval');
  UPDATE public.event_rsvps SET approval_status = 'approved' WHERE event_id = v_event AND user_id = v_ada
    RETURNING id INTO v_rsvp;
  SELECT * INTO STRICT v_row FROM public.fetch_my_rsvp_places();
  PERFORM pg_temp.ok(v_row.rsvp_id = v_rsvp AND v_row.guest_id IS NULL AND v_row.lat = 35.79 AND v_row.lng = -78.74
    AND v_row.place_name = 'Secret spot' AND v_row.street_address = '123 Example Ave, Raleigh',
    'the pin, the name and the street once approved: ' || to_jsonb(v_row)::text);
  -- Someone else's ticket is never returned; a plus-one's only once claimed.
  PERFORM pg_temp.as_user(v_eve);
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.fetch_my_rsvp_places()), 'not for a stranger');
  INSERT INTO public.event_rsvp_guests(rsvp_id, name, matched_user_id) VALUES (v_rsvp, 'Eve', v_eve) RETURNING id INTO v_guest;
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.fetch_my_rsvp_places()), 'not before the plus-one claims');
  UPDATE public.event_rsvp_guests SET claimed_at = now() WHERE id = v_guest;
  PERFORM pg_temp.ok((SELECT f.guest_id = v_guest AND f.street_address = '123 Example Ave, Raleigh'
    FROM public.fetch_my_rsvp_places() f), 'a claimed plus-one gets it');
  PERFORM pg_temp.as_user(NULL);
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.fetch_my_rsvp_places()), 'nobody signed in, nothing');
  UPDATE public.event_rsvps SET approval_status = 'denied' WHERE event_id = v_event AND user_id = v_ada;
  PERFORM public.submit_event_rsvp(v_other, v_ada, 'Ada Obi', 't4508w-ada@example.test', '+15550206001', 'going', 0, '[]', NULL, 'US');
  PERFORM pg_temp.as_user(v_ada);
  PERFORM pg_temp.ok((SELECT r.approval_status = 'approved' FROM public.event_rsvps r WHERE r.event_id = v_other AND r.user_id = v_ada)
    AND NOT EXISTS (SELECT 1 FROM public.fetch_my_rsvp_places()), 'nothing once denied, nor for an online event');
END
$test$;

-- The split: name and street apart only when the text starts with the name.
SELECT pg_temp.ok((SELECT (place_name, street_address) IS NOT DISTINCT FROM ('Hall'::text, '1 High St'::text)
  FROM public.rsvp_ticket_where(point(3.4, 6.5), 'Hall · 1 High St', '{"business_event":{"location":{"venueName":"Hall"}}}', false)), 'split');
SELECT pg_temp.ok((SELECT place_name IS NULL AND street_address = '1 High St' AND lat IS NULL
  FROM public.rsvp_ticket_where(NULL, '1 High St', '{"business_event":{"location":{"venueName":"Hall"}}}', false)), 'no split, no pin');
SELECT pg_temp.ok((SELECT place_name IS NULL AND street_address = 'Hall' AND lat IS NULL
  FROM public.rsvp_ticket_where(point(0, 0), 'Hall', '{"business_event":{"location":{"venueName":"Hall"}}}', false)), 'a name alone; 0,0 is no pin');

-- Privileges.
SELECT pg_temp.ok(NOT has_function_privilege('anon', 'public.host_remove_held_rsvp_guest(uuid)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.host_remove_held_rsvp_guest(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fetch_my_rsvp_places()', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.fetch_my_rsvp_places()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.rsvp_guest_web_text_slot(uuid,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.rsvp_ticket_where(point,text,jsonb,boolean)', 'EXECUTE')
  AND NOT has_table_privilege('authenticated', 'public.rsvp_guest_web_texts', 'SELECT')
  AND NOT has_column_privilege('authenticated', 'public.event_rsvp_guests', 'held_phone_last4', 'SELECT'), 'privileges');

ROLLBACK;
\echo '#4508 web plus-ones: ALL PASS'
