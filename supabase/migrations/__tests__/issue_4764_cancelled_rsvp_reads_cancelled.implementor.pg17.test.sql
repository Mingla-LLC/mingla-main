-- #4764 — a guest of a cancelled RSVP event is told so, and holds no pass.
--
-- MINGLA-INVARIANT: I-4764-CANCELLED-RSVP-READS-CANCELLED | issue #4764 | for an RSVP whose event is cancelled, fetch_user_going_rsvps (own and claimed plus-one rows) and pg_my_shared_purchases (rsvp and rsvp_guest rows) answer rsvp status 'cancelled' and no pass code, and still list the row; an event that is on is unchanged, and the guest's stored answer is never rewritten.
--
-- FAILS-ON-REVERT: restore the 20290314000100 fetch_user_going_rsvps -> T2 red;
-- restore the 20290319104995 pg_my_shared_purchases -> T3 red.
\set ON_ERROR_STOP on
-- Earlier suites in the shared lane re-apply older bodies of both functions.
\ir ../20290406004764_issue_4764_cancelled_rsvp_reads_cancelled.sql

BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #4764 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$fn$;
CREATE OR REPLACE FUNCTION pg_temp.as_user(p_user uuid)
RETURNS void LANGUAGE sql AS $fn$
  SELECT set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SELECT set_config('request.jwt.claim.sub', p_user::text, true);
$fn$;

DO $test$
DECLARE
  v_owner uuid := '47640000-0000-4000-8000-000000000001';
  v_brand uuid := '47640000-0000-4000-8000-000000000002';
  v_event uuid := '47640000-0000-4000-8000-000000000003';
  v_other uuid := '47640000-0000-4000-8000-000000000004';
  v_guest uuid := '47640000-0000-4000-8000-000000000011';
  v_plus uuid := '47640000-0000-4000-8000-000000000012';
  v_holder uuid := '47640000-0000-4000-8000-000000000013';
  v_rsvp uuid := '47640000-0000-4000-8000-000000000021';
  v_rsvp_other uuid := '47640000-0000-4000-8000-000000000022';
  v_gid uuid := '47640000-0000-4000-8000-000000000031';
  v_row record; v_items jsonb; v_cancelled boolean; v_status text;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v_owner, 'i4764c-owner@example.test'),
    (v_guest, 'i4764c-guest@example.test'), (v_plus, 'i4764c-plus@example.test'),
    (v_holder, 'i4764c-holder@example.test');
  INSERT INTO public.creator_accounts(id, email) VALUES (v_owner, 'i4764c-owner@example.test');
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
    payment_country, pricing_region, pricing_currency)
  VALUES (v_brand, v_owner, 'Issue 4764c', 'issue-4764c', 'USD', 'stripe', 'US', 'US', 'USD');
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility,
    timezone, currency, published_at, location_text, theme)
  VALUES (v_event, v_brand, v_owner, 'Called off', 'i4764c-off', 'rsvp', 'scheduled', 'public',
      'UTC', 'USD', now(), '1 Public Road', '{}'),
    (v_other, v_brand, v_owner, 'Still on', 'i4764c-on', 'rsvp', 'scheduled', 'public',
      'UTC', 'USD', now(), '2 Public Road', '{}');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  VALUES (v_event, now() + interval '2 days', now() + interval '3 days', 'UTC', true),
         (v_other, now() + interval '2 days', now() + interval '3 days', 'UTC', true);
  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, guest_email, guest_phone,
    rsvp_status, approval_status, qr_code)
  VALUES (v_rsvp, v_event, v_guest, 'G', 'i4764c-proved@example.test', '+15555550141', 'going', 'approved', 'mingla-rsvp:4764c-1'),
    (v_rsvp_other, v_other, v_guest, 'G', 'i4764c-proved@example.test', '+15555550141', 'going', 'approved', 'mingla-rsvp:4764c-2');
  INSERT INTO public.event_rsvp_guests(id, rsvp_id, name, email, phone, matched_user_id, claimed_at, qr_code)
  VALUES (v_gid, v_rsvp, 'Plus One', 'i4764c-proved@example.test', '+15555550142', v_plus, now(), 'mingla-rsvp:4764c-plus');
  INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via)
  VALUES (v_holder, 'email', 'i4764c-proved@example.test', 'email_code');
  INSERT INTO public.purchase_shared_holders(kind, source_id, user_id)
  VALUES ('rsvp', v_rsvp, v_holder), ('rsvp_guest', v_gid, v_holder), ('rsvp', v_rsvp_other, v_holder);

  FOREACH v_cancelled IN ARRAY ARRAY[false, true] LOOP
    IF v_cancelled THEN UPDATE public.events SET status = 'cancelled' WHERE id = v_event; END IF;
    v_status := CASE WHEN v_cancelled THEN 'cancelled' ELSE 'going' END;

    -- T1/T2: the account's own row and a claimed plus-one's row.
    PERFORM pg_temp.as_user(v_guest);
    SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_guest) f WHERE f.rsvp_id = v_rsvp;
    PERFORM pg_temp.ok(v_row.event_title = 'Called off' AND v_row.rsvp_status = v_status
      AND (v_row.qr_code IS NULL) = v_cancelled, format('own RSVP, event cancelled=%s', v_cancelled));
    SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_guest) f WHERE f.rsvp_id = v_rsvp_other;
    PERFORM pg_temp.ok(v_row.rsvp_status = 'going' AND v_row.qr_code = 'mingla-rsvp:4764c-2',
      'an RSVP to an event that is on is unchanged');
    PERFORM pg_temp.as_user(v_plus);
    SELECT * INTO v_row FROM public.fetch_user_going_rsvps(v_plus) f WHERE f.guest_id = v_gid;
    PERFORM pg_temp.ok(v_row.role = 'guest' AND v_row.rsvp_status = v_status
      AND (v_row.qr_code IS NULL) = v_cancelled, format('plus-one, event cancelled=%s', v_cancelled));

    -- T3: the same RSVPs shared with another account.
    PERFORM pg_temp.as_user(v_holder);
    v_items := public.pg_my_shared_purchases();
    PERFORM pg_temp.ok((SELECT count(*) = 2 AND bool_and(i->>'rsvpStatus' = v_status
        AND (i->>'qrCode' IS NULL) = v_cancelled)
      FROM jsonb_array_elements(v_items) i WHERE i->>'eventId' = v_event::text),
      format('shared RSVP and plus-one, event cancelled=%s', v_cancelled));
    PERFORM pg_temp.ok((SELECT count(*) = 1 AND bool_and(i->>'rsvpStatus' = 'going'
        AND i->>'qrCode' = 'mingla-rsvp:4764c-2')
      FROM jsonb_array_elements(v_items) i WHERE i->>'eventId' = v_other::text),
      'a shared RSVP to an event that is on is unchanged');
  END LOOP;

  -- T4: the guest's own answer is not rewritten, and grants are unchanged.
  PERFORM pg_temp.ok((SELECT rsvp_status = 'going' FROM public.event_rsvps WHERE id = v_rsvp),
    'the stored answer stays going');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.fetch_user_going_rsvps(uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.fetch_user_going_rsvps(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.pg_my_shared_purchases()', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.pg_my_shared_purchases()', 'EXECUTE'), 'grants');
END;
$test$;
ROLLBACK;
