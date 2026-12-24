-- issue #4931 — guests are told when a host or Mingla cancels an event or one
-- of its dates (20290317004931_issue_4931_cancelled_event_guest_notices.sql).
-- Run after the full migration chain on PostgreSQL 17.
-- MINGLA-INVARIANT: I-4931-CANCELLATION-TELLS-EVERY-GUEST-ONCE | issue #4931 | A cancelled event or date records exactly one notice for the people it affects, in the same transaction, never fails the cancellation, and never sends for a brand that was switched off when it was cancelled.
--
--   K-01 whole event (business_cancel_event): every kind of guest once, the
--        right money line each, nothing for denied / can't go / voided
--   K-02 one date (business_cancel_event_date): only the people it covers
--   K-03 one message per person: same email, same phone, same account
--   K-04 people are fixed at the cancel: a refund, an RSVP change and a voided
--        ticket before the fan-out drop nobody
--   K-05 exactly once: two fan-outs, a repeat cancel, a plain UPDATE
--   K-06 switched off: held, and never sent after it is switched on
--   K-07 demo-brand mode: only the listed brands; the all-brands switch
--   K-08 a cancelled event replaces unsent edit and date notices
--   K-09 the cancel goes through when recording fails; the failure is kept,
--        listed for ops and marked once
--   K-10 a date cancel leaves no edit notice, and edits still work beside it
--   K-11 over: an ended event and an ended date send nothing
--   K-12 admin_cancel_offering is covered and its reason is not kept
--   K-13 trips and experiences; Paystack; chip-ins; cash; installments
--   K-14 the switch turned off after the fan-out holds every copy
--   K-15 the host status: cancelLive per brand; the last EDIT is untouched
--   K-16 grants, RLS and coherent rows
--   K-17 cancellations leave room for other messages in the worker's minute
--
-- FAILS-ON-REVERT (chain without 20290317004931): the first statement of K-01
-- fails, because the switches, the pilot table and the triggers do not exist.
-- Nothing here sends anything: it stops at the delivery ledger. Every case
-- rolls back.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.k_ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION '#4931 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

-- A brand with one owner, live for cancellations unless told otherwise.
CREATE FUNCTION pg_temp.k_brand(p_live boolean DEFAULT true, p_provider text DEFAULT 'stripe')
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_user uuid := gen_random_uuid(); v_brand uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v_user, 'owner-' || v_user || '@example.test');
  INSERT INTO public.creator_accounts(id, email) VALUES (v_user, 'owner-' || v_user || '@example.test');
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, pricing_region,
                            pricing_currency, default_currency)
  VALUES (v_brand, v_user, 'K4931 Brand', 'k4931-' || v_brand, p_provider,
          CASE WHEN p_provider = 'paystack' THEN 'NG' ELSE 'US' END,
          CASE WHEN p_provider = 'paystack' THEN 'NGN' ELSE 'USD' END,
          CASE WHEN p_provider = 'paystack' THEN 'NGN' ELSE 'USD' END);
  IF p_live THEN
    INSERT INTO public.event_cancel_notice_pilot_brands(brand_id) VALUES (v_brand);
    UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'event_cancel_guest_notice';
  END IF;
  RETURN v_brand;
END $$;

-- A scheduled event with p_dates dates: the first starts in p_first days.
CREATE FUNCTION pg_temp.k_event(p_brand uuid, p_type text DEFAULT 'event', p_dates integer DEFAULT 1,
                                p_first integer DEFAULT 10)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_event uuid := gen_random_uuid(); v_user uuid; v_cur text;
BEGIN
  SELECT account_id, default_currency INTO v_user, v_cur FROM public.brands WHERE id = p_brand;
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility,
                            timezone, currency, published_at)
  VALUES (v_event, p_brand, v_user, 'K4931 night', 'k4931-' || v_event, p_type, 'scheduled',
          'public', 'America/New_York', v_cur, now());
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT v_event, now() + make_interval(days => p_first + i), now() + make_interval(days => p_first + i, hours => 3),
         'America/New_York', i = 0
    FROM generate_series(0, p_dates - 1) AS i;
  INSERT INTO public.ticket_types(event_id, name, price_cents, is_free, quantity_total)
  VALUES (v_event, 'Entry', 0, true, 500);
  RETURN v_event;
END $$;

CREATE FUNCTION pg_temp.k_date(p_event uuid, p_n integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM public.event_dates WHERE event_id = p_event ORDER BY start_at OFFSET p_n - 1 LIMIT 1
$$;

-- One order: p_cents paid, with a payment behind it unless p_method is cash.
CREATE FUNCTION pg_temp.k_order(p_event uuid, p_email text, p_phone text, p_cents integer DEFAULT 0,
                                p_user uuid DEFAULT NULL, p_cash boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid := gen_random_uuid(); v_cur text;
BEGIN
  SELECT currency INTO v_cur FROM public.events WHERE id = p_event;
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone_e164,
    total_cents, currency, payment_method, payment_status, source, is_door_sale, door_payment_method,
    stripe_payment_intent_id, notification_status, confirmed_at)
  VALUES (v_id, p_event, p_user, p_email, 'Buyer ' || COALESCE(p_email, p_phone), p_phone, p_cents, v_cur,
    CASE WHEN p_cash THEN 'cash' WHEN p_cents = 0 THEN 'free' ELSE 'online_card' END, 'paid',
    CASE WHEN p_cash THEN 'door_sale' ELSE 'legacy' END, p_cash, CASE WHEN p_cash THEN 'cash' END,
    CASE WHEN p_cents > 0 AND NOT p_cash THEN 'pi_' || v_id END, 'sent', now());
  RETURN v_id;
END $$;

CREATE FUNCTION pg_temp.k_ticket(p_event uuid, p_order uuid, p_email text DEFAULT NULL, p_date integer DEFAULT NULL,
                                 p_status text DEFAULT 'valid')
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, attendee_email, qr_code, qr_token_hash, status)
  SELECT v_id, p_order, tt.id, p_event, p_email, 'mingla:v1:ticket:' || v_id, md5(v_id::text), p_status
    FROM public.ticket_types AS tt WHERE tt.event_id = p_event LIMIT 1;
  IF p_date IS NOT NULL THEN
    INSERT INTO public.ticket_event_dates(ticket_id, event_date_id) VALUES (v_id, pg_temp.k_date(p_event, p_date));
  END IF;
  RETURN v_id;
END $$;

CREATE FUNCTION pg_temp.k_rsvp(p_event uuid, p_email text, p_phone text, p_status text DEFAULT 'going',
                               p_approval text DEFAULT 'approved', p_user uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.event_rsvps(id, event_id, guest_name, guest_email, guest_phone, rsvp_status,
                                 approval_status, user_id, qr_code)
  VALUES (v_id, p_event, 'Guest ' || p_email, p_email, p_phone, p_status, p_approval, p_user, 'k4931-' || v_id);
  RETURN v_id;
END $$;

CREATE FUNCTION pg_temp.k_user(p_email text, p_id uuid DEFAULT gen_random_uuid()) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid := p_id;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v, p_email);
  -- An account holds an order only through a contact it has proved (#4063).
  INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via)
  VALUES (v, 'email', p_email, 'email_code');
  RETURN v;
END $$;

CREATE FUNCTION pg_temp.k_notice(p_event uuid, p_kind text DEFAULT 'event_cancelled')
RETURNS public.event_edit_notices LANGUAGE sql AS $$
  SELECT n FROM public.event_edit_notices AS n WHERE n.event_id = p_event AND n.kind = p_kind
$$;
-- "address or phone=money" for everyone the ledger holds for an event.
CREATE FUNCTION pg_temp.k_told(p_event uuid) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(string_agg(COALESCE(n.payload ->> 'recipientEmail', n.payload ->> 'recipientPhone',
                                      n.payload ->> 'primaryUserId') || '=' || (n.payload ->> 'money'), ' '
                    ORDER BY COALESCE(n.payload ->> 'recipientEmail', n.payload ->> 'recipientPhone',
                                      n.payload ->> 'primaryUserId') COLLATE "C"), '')
    FROM public.rsvp_notifications AS n
   WHERE n.event_id = p_event AND n.template_key = 'buyer_event_cancelled'
$$;
CREATE FUNCTION pg_temp.k_is(p_got text, p_want text, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION '#4931 FAIL: % — got [%], want [%]', p_label, p_got, p_want;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;
CREATE FUNCTION pg_temp.k_cancel_date(p_event uuid, p_n integer, p_reason text DEFAULT 'Host cancelled this date for guests and buyers.')
RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM public.business_cancel_event_date(p_event, pg_temp.k_date(p_event, p_n), p_reason, false); END $$;

-------------------------------------------------------------------------------
BEGIN;
DO $k01$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b); o uuid; t uuid; u uuid; n public.event_edit_notices;
BEGIN
  u := pg_temp.k_user('paid@x.test');
  o := pg_temp.k_order(e, 'Paid@X.test', '+14155550101', 5000, u);
  PERFORM pg_temp.k_ticket(e, o);
  PERFORM pg_temp.k_ticket(e, o, 'named@x.test');
  t := pg_temp.k_ticket(e, o);
  UPDATE public.tickets SET transfer_state = 'offered', holder_email = 'friend@x.test',
         holder_phone_e164 = '+14155550102', holder_name = 'Friend' WHERE id = t;
  o := pg_temp.k_order(e, 'free@x.test', '+14155550103'); PERFORM pg_temp.k_ticket(e, o);
  -- A cancelled order and a voided ticket are nobody's any more.
  o := pg_temp.k_order(e, 'gone@x.test', '+14155550104');
  PERFORM pg_temp.k_ticket(e, o, 'void@x.test', NULL, 'void');
  UPDATE public.orders SET payment_status = 'cancelled', cancelled_at = now() WHERE id = o;
  PERFORM pg_temp.k_rsvp(e, 'going@x.test', '+14155550105');
  PERFORM pg_temp.k_rsvp(e, 'pending@x.test', '+14155550106', 'going', 'pending');
  PERFORM pg_temp.k_rsvp(e, 'wait@x.test', '+14155550107', 'waitlisted');
  PERFORM pg_temp.k_rsvp(e, 'maybe@x.test', '+14155550108', 'maybe');
  PERFORM pg_temp.k_rsvp(e, 'denied@x.test', '+14155550109', 'going', 'denied');
  PERFORM pg_temp.k_rsvp(e, 'cant@x.test', '+14155550110', 'not_going');
  PERFORM public.business_cancel_event(e);
  n := pg_temp.k_notice(e);
  PERFORM pg_temp.k_ok(n.state = 'scheduled' AND n.send_after <= now() AND n.event_date_id IS NULL
    AND n.audience_count = 8 AND n.reason IS NULL, 'K-01 one notice, due at once');
  PERFORM pg_temp.k_ok((n.after_snapshot ->> 'dates_n')::int = 1 AND n.after_snapshot #>> '{dates,0,s}' IS NOT NULL
    AND n.after_snapshot::text NOT ILIKE '%address%', 'K-01 the notice names the date and no address');
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_is(pg_temp.k_told(e),
    'free@x.test=none friend@x.test=none going@x.test=none maybe@x.test=none named@x.test=none paid@x.test=review_email pending@x.test=none wait@x.test=none',
    'K-01 every guest once, denied and can''t go left out');
  PERFORM pg_temp.k_is((SELECT string_agg(d.channel, ',' ORDER BY d.channel) FROM public.rsvp_notification_deliveries d
    JOIN public.rsvp_notifications r ON r.id = d.notification_id WHERE r.event_id = e
     AND r.payload ->> 'recipientEmail' = 'paid@x.test' AND r.template_key = 'buyer_event_cancelled'), 'email,in_app,push,sms',
    'K-01 a buyer with the app gets all four channels');
  PERFORM pg_temp.k_ok((SELECT r.rsvp_id IS NULL AND r.payload ->> 'primaryUserId' = u::text
     AND r.payload ->> 'linkKind' = 'order' FROM public.rsvp_notifications r
     WHERE r.event_id = e AND r.payload ->> 'recipientEmail' = 'paid@x.test' AND r.template_key = 'buyer_event_cancelled'),
    'K-01 the row carries the account and the order');
  PERFORM pg_temp.k_ok(NOT EXISTS (SELECT 1 FROM public.event_cancel_notice_recipients WHERE notice_id = n.id)
    AND (pg_temp.k_notice(e)).state = 'fanned_out', 'K-01 the contact list is emptied after the fan-out');
END $k01$;
ROLLBACK;

BEGIN;
DO $k02$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b, 'event', 3); o uuid; n public.event_edit_notices; t uuid;
BEGIN
  o := pg_temp.k_order(e, 'day1@x.test', '+14155550101', 5000); PERFORM pg_temp.k_ticket(e, o, NULL, 1);
  o := pg_temp.k_order(e, 'day2@x.test', '+14155550102', 5000); PERFORM pg_temp.k_ticket(e, o, NULL, 2);
  o := pg_temp.k_order(e, 'pass@x.test', '+14155550103', 0); PERFORM pg_temp.k_ticket(e, o);
  o := pg_temp.k_order(e, 'both@x.test', '+14155550104', 0);
  PERFORM pg_temp.k_ticket(e, o, 'daytwo-friend@x.test', 2); PERFORM pg_temp.k_ticket(e, o, 'dayone-friend@x.test', 1);
  t := pg_temp.k_ticket(e, o, NULL, 2);
  UPDATE public.tickets SET transfer_state = 'offered', holder_email = 'sent2@x.test', holder_phone_e164 = '+14155550199' WHERE id = t;
  PERFORM pg_temp.k_rsvp(e, 'rsvp@x.test', '+14155550105', 'maybe');
  PERFORM public.business_cancel_event_date(e, pg_temp.k_date(e, 2), 'The venue flooded on Tuesday', true);
  PERFORM pg_temp.k_ok((pg_temp.k_notice(e, 'date_cancelled')).id IS NULL, 'K-02 a preview records nothing');
  PERFORM pg_temp.k_cancel_date(e, 2, 'The venue flooded on Tuesday');
  n := pg_temp.k_notice(e, 'date_cancelled');
  PERFORM pg_temp.k_ok(n.event_date_id = pg_temp.k_date(e, 2) AND n.reason = 'The venue flooded on Tuesday'
    AND (n.after_snapshot ->> 'other_dates_n')::int = 2, 'K-02 the notice names the date, the reason and the dates still on');
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_is(pg_temp.k_told(e),
    'both@x.test=none day2@x.test=host daytwo-friend@x.test=none pass@x.test=none rsvp@x.test=none sent2@x.test=none',
    'K-02 only the people that date covers; a payer asks the host');
  PERFORM pg_temp.k_ok((SELECT status FROM public.events WHERE id = e) = 'scheduled', 'K-02 the event stays on');
  -- The sentence the Host app always sends is not a reason.
  PERFORM pg_temp.k_cancel_date(e, 3);
  PERFORM pg_temp.k_ok((SELECT reason IS NULL FROM public.event_edit_notices
     WHERE event_date_id = pg_temp.k_date(e, 3)), 'K-02 the app''s fixed sentence is not quoted');
END $k02$;
ROLLBACK;

BEGIN;
DO $k03$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b, 'rsvp'); o uuid; u uuid; r uuid;
BEGIN
  u := pg_temp.k_user('acct@x.test', '00004931-0000-4000-8000-000000000001');
  -- One address in three places, in three spellings; the money of the order wins.
  o := pg_temp.k_order(e, ' Ada@X.test ', '+14155550101', 5000); PERFORM pg_temp.k_ticket(e, o, 'ada@x.test');
  PERFORM pg_temp.k_rsvp(e, 'ADA@x.test', '+14155550101');
  -- One phone, two addresses: both are told, one text.
  o := pg_temp.k_order(e, 'bo@x.test', '+14155550101');
  -- No email: joined to the address that shares the phone.
  o := pg_temp.k_order(e, NULL, '+14155550101');
  -- No email at all: one person per phone.
  o := pg_temp.k_order(e, NULL, '+14155550102'); o := pg_temp.k_order(e, NULL, '+14155550102');
  -- An account with no contact of its own.
  r := gen_random_uuid();
  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, rsvp_status, approval_status, qr_code)
  VALUES (r, e, u, 'App Only', 'going', 'approved', 'k4931-' || r);
  -- A phone that cannot be texted leaves the email standing.
  PERFORM pg_temp.k_rsvp(e, 'local@x.test', '0803 111 2222');
  PERFORM public.business_cancel_event(e);
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_is(pg_temp.k_told(e),
    '+14155550102=none ' || u || '=none ada@x.test=review_email bo@x.test=none local@x.test=none',
    'K-03 one message per person');
  PERFORM pg_temp.k_ok((SELECT count(*) = 2 AND count(DISTINCT payload ->> 'recipientPhone') = 2
     FROM public.rsvp_notifications WHERE event_id = e AND payload ? 'recipientPhone' AND template_key = 'buyer_event_cancelled'),
    'K-03 a phone gets one text');
END $k03$;
ROLLBACK;

BEGIN;
DO $k04$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b); o uuid; r uuid;
BEGIN
  o := pg_temp.k_order(e, 'paid@x.test', '+14155550101', 5000); PERFORM pg_temp.k_ticket(e, o);
  r := pg_temp.k_rsvp(e, 'going@x.test', '+14155550102');
  PERFORM public.business_cancel_event(e);
  UPDATE public.orders SET payment_status = 'refunded', refunded_amount_cents = 5000 WHERE id = o;
  UPDATE public.tickets SET status = 'refunded' WHERE order_id = o;
  UPDATE public.event_rsvps SET rsvp_status = 'not_going' WHERE id = r;
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_is(pg_temp.k_told(e), 'going@x.test=none paid@x.test=review_email',
    'K-04 a refund or an RSVP change after the cancel drops nobody');
END $k04$;
ROLLBACK;

BEGIN;
DO $k05$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b, 'event', 2); o uuid; v_err text;
BEGIN
  o := pg_temp.k_order(e, 'one@x.test', '+14155550101'); PERFORM pg_temp.k_ticket(e, o);
  PERFORM pg_temp.k_cancel_date(e, 1);
  PERFORM public.event_cancel_notice_fanout(20); PERFORM public.event_cancel_notice_fanout(20);
  BEGIN PERFORM pg_temp.k_cancel_date(e, 1); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  PERFORM pg_temp.k_is(v_err, 'occurrence_already_cancelled', 'K-05 a second date cancel is refused as before');
  UPDATE public.event_dates SET status = 'active' WHERE id = pg_temp.k_date(e, 1);
  UPDATE public.event_dates SET status = 'cancelled' WHERE id = pg_temp.k_date(e, 1);
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_ok((SELECT count(*) = 1 FROM public.event_edit_notices WHERE event_id = e AND kind = 'date_cancelled')
    AND pg_temp.k_told(e) = 'one@x.test=none', 'K-05 one notice and one message per cancelled date');
  UPDATE public.events SET status = 'cancelled' WHERE id = e;
  UPDATE public.events SET status = 'scheduled' WHERE id = e;
  UPDATE public.events SET status = 'cancelled' WHERE id = e;
  PERFORM public.event_cancel_notice_fanout(20); PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_ok((SELECT count(*) = 1 FROM public.event_edit_notices WHERE event_id = e AND kind = 'event_cancelled')
    AND pg_temp.k_told(e) = 'one@x.test=none one@x.test=none', 'K-05 a plain UPDATE is covered, once per event');
END $k05$;
ROLLBACK;

BEGIN;
DO $k06$
DECLARE b uuid := pg_temp.k_brand(false); e uuid := pg_temp.k_event(b, 'event', 2); o uuid;
BEGIN
  PERFORM pg_temp.k_ok((SELECT count(*) = 2 AND bool_and(NOT is_enabled) FROM public.feature_flags
    WHERE flag_key IN ('event_cancel_guest_notice', 'event_cancel_guest_notice_all_brands')), 'K-06 ships switched off');
  o := pg_temp.k_order(e, 'one@x.test', '+14155550101', 5000); PERFORM pg_temp.k_ticket(e, o);
  PERFORM pg_temp.k_cancel_date(e, 1);
  PERFORM public.business_cancel_event(e);
  PERFORM pg_temp.k_ok((SELECT count(*) = 2 AND bool_and(state = 'held' AND hold_code = 'feature_off' AND send_after IS NULL)
     FROM public.event_edit_notices WHERE event_id = e AND kind <> 'edit')
    AND NOT EXISTS (SELECT 1 FROM public.event_cancel_notice_recipients), 'K-06 off: recorded as held, no contact kept');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key LIKE 'event\_cancel\_guest\_notice%';
  PERFORM public.event_cancel_notice_fanout(100);
  PERFORM pg_temp.k_is(pg_temp.k_told(e), '', 'K-06 switched on later: never sent');
END $k06$;
ROLLBACK;

BEGIN;
DO $k07$
DECLARE demo uuid := pg_temp.k_brand(); other uuid := pg_temp.k_brand(false); e1 uuid; e2 uuid; e3 uuid;
BEGIN
  e1 := pg_temp.k_event(demo); PERFORM pg_temp.k_rsvp(e1, 'demo@x.test', '+14155550101');
  PERFORM public.business_cancel_event(e1);
  e2 := pg_temp.k_event(other); PERFORM pg_temp.k_rsvp(e2, 'other@x.test', '+14155550102');
  PERFORM public.business_cancel_event(e2);
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_is(pg_temp.k_told(e1) || '/' || pg_temp.k_told(e2), 'demo@x.test=none/', 'K-07 only the listed brands send');
  INSERT INTO public.event_update_email_pilot_brands VALUES (other);
  PERFORM pg_temp.k_ok(NOT public.event_cancel_notice_brand_live(other), 'K-07 the edit-email pilot list does not count');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'event_cancel_guest_notice_all_brands';
  e3 := pg_temp.k_event(other); PERFORM pg_temp.k_rsvp(e3, 'all@x.test', '+14155550103');
  PERFORM public.business_cancel_event(e3); PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_is(pg_temp.k_told(e3), 'all@x.test=none', 'K-07 the all-brands switch opens every brand');
END $k07$;
ROLLBACK;

BEGIN;
DO $k08$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b, 'event', 2); o uuid; v_edit uuid; n public.event_edit_notices;
BEGIN
  o := pg_temp.k_order(e, 'one@x.test', '+14155550101'); PERFORM pg_temp.k_ticket(e, o, NULL, 1);
  INSERT INTO public.event_edit_notices(event_id, brand_id, source, state, send_after, changes, notice_changes,
    base_snapshot, after_snapshot)
  VALUES (e, b, 'event', 'scheduled', now(), '[{"field":"venue"}]', '[{"field":"venue"}]', '{}', '{}') RETURNING id INTO v_edit;
  PERFORM pg_temp.k_cancel_date(e, 1);
  PERFORM pg_temp.k_ok((SELECT state = 'scheduled' FROM public.event_edit_notices WHERE id = v_edit),
    'K-08 a cancelled date leaves the waiting edit alone');
  PERFORM public.business_cancel_event(e);
  n := pg_temp.k_notice(e);
  PERFORM pg_temp.k_ok((SELECT count(*) = 2 AND bool_and(state = 'superseded' AND superseded_by = n.id AND send_after IS NULL)
     FROM public.event_edit_notices WHERE event_id = e AND kind <> 'event_cancelled'), 'K-08 the event replaces the unsent edit and date');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key IN ('event_update_buyer_email', 'event_update_buyer_email_all_brands');
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'event_update_buyer_email_allowlist_only';
  PERFORM public.event_edit_notice_fanout(20); PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_ok(pg_temp.k_told(e) = 'one@x.test=none' AND NOT EXISTS (SELECT 1 FROM public.rsvp_notifications
     WHERE event_id = e AND template_key <> 'buyer_event_cancelled'), 'K-08 one message, about the event');
END $k08$;
ROLLBACK;

BEGIN;
-- Recording breaks: the list of people cannot be read.
CREATE OR REPLACE FUNCTION public.event_cancel_notice_people(p_event_id uuid, p_event_date_id uuid)
RETURNS TABLE (person_key text, email text, phone text, user_id uuid, name text, money text, link_kind text, link_id uuid)
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'broken' USING ERRCODE = 'P4931'; END $$;
DO $k09$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b, 'event', 2); n public.event_edit_notices; v_n integer;
BEGIN
  PERFORM pg_temp.k_rsvp(e, 'one@x.test', '+14155550101');
  PERFORM pg_temp.k_cancel_date(e, 1);
  PERFORM public.business_cancel_event(e);
  PERFORM pg_temp.k_ok((SELECT status = 'cancelled' FROM public.events WHERE id = e)
    AND (SELECT status = 'cancelled' FROM public.event_dates WHERE id = pg_temp.k_date(e, 1)), 'K-09 both cancels went through');
  PERFORM pg_temp.k_ok((SELECT count(*) = 2 AND bool_and(state = 'held' AND hold_code = 'recorder_error'
      AND after_snapshot ->> 'sqlstate' = 'P4931') FROM public.event_edit_notices WHERE event_id = e AND kind <> 'edit'),
    'K-09 both failures are kept with their SQL state');
  PERFORM pg_temp.k_ok((SELECT count(*) = 2 FROM public.event_cancel_notice_list_failures(50) f WHERE f.event_id = e),
    'K-09 ops can list them');
  SELECT public.event_cancel_notice_mark_failures_reported(array_agg(f.notice_id)) INTO v_n
    FROM public.event_cancel_notice_list_failures(50) f WHERE f.event_id = e;
  PERFORM pg_temp.k_ok(v_n = 2 AND NOT EXISTS (SELECT 1 FROM public.event_cancel_notice_list_failures(50) f WHERE f.event_id = e),
    'K-09 a reported failure is not listed again');
END $k09$;
ROLLBACK;

BEGIN;
DO $k10$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b, 'event', 2); o uuid; v jsonb;
BEGIN
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key IN ('event_update_buyer_email', 'event_update_buyer_email_all_brands');
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'event_update_buyer_email_allowlist_only';
  o := pg_temp.k_order(e, 'one@x.test', '+14155550101'); PERFORM pg_temp.k_ticket(e, o);
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  DELETE FROM public.event_edit_notices WHERE event_id = e;
  PERFORM pg_temp.k_cancel_date(e, 1);
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  PERFORM pg_temp.k_ok(NOT EXISTS (SELECT 1 FROM public.event_edit_notices WHERE event_id = e AND kind = 'edit'),
    'K-10 cancelling a date records no edit notice');
  -- An edit saved while the date notice waits is its own notice.
  v := public.business_event_record_edit_notice(e, NULL, 'New time zone for the night', '{"kind":"event","timezone":"UTC"}',
    '{"kind":"event","timezone":"America/New_York"}', 'event');
  PERFORM pg_temp.k_ok(v ->> 'state' = 'scheduled' AND (pg_temp.k_notice(e, 'date_cancelled')).state = 'scheduled',
    'K-10 the edit and the cancelled date wait side by side');
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_ok((v ->> 'send_after')::timestamptz = now() + interval '5 minutes', 'K-10 the edit keeps its own timing');
  UPDATE public.event_edit_notices SET send_after = now() WHERE id = (v ->> 'notice_id')::uuid;
  PERFORM public.event_edit_notice_fanout(20);
  PERFORM pg_temp.k_ok((SELECT count(*) FILTER (WHERE template_key = 'buyer_event_cancelled') = 1
     AND count(*) FILTER (WHERE template_key = 'buyer_event_updated') = 1 FROM public.rsvp_notifications WHERE event_id = e),
    'K-10 one message each');
  -- A second edit straight after the date message is spaced from edits only.
  UPDATE public.event_edit_notices SET fanned_out_at = now() - interval '1 hour' WHERE id = (v ->> 'notice_id')::uuid;
  v := public.business_event_record_edit_notice(e, NULL, 'Back again to the first', '{"kind":"event","timezone":"America/New_York"}',
    '{"kind":"event","timezone":"UTC"}', 'event');
  PERFORM pg_temp.k_ok((v ->> 'send_after')::timestamptz = now() + interval '5 minutes', 'K-10 a cancelled date does not delay the next edit');
END $k10$;
ROLLBACK;

BEGIN;
DO $k11$
DECLARE b uuid := pg_temp.k_brand(); past uuid := pg_temp.k_event(b, 'event', 2, -5); mixed uuid := pg_temp.k_event(b, 'event', 2, 0);
  offs uuid := pg_temp.k_event(b, 'event', 2);
BEGIN
  PERFORM pg_temp.k_rsvp(past, 'past@x.test', '+14155550101');
  PERFORM public.business_cancel_event(past);
  PERFORM pg_temp.k_ok((pg_temp.k_notice(past)).hold_code = 'event_over', 'K-11 an event that is over is held');
  UPDATE public.event_dates SET start_at = now() - interval '2 days', end_at = now() - interval '1 day' WHERE id = pg_temp.k_date(mixed, 1);
  PERFORM pg_temp.k_rsvp(mixed, 'mixed@x.test', '+14155550102');
  PERFORM pg_temp.k_cancel_date(mixed, 1);
  PERFORM pg_temp.k_ok((pg_temp.k_notice(mixed, 'date_cancelled')).hold_code = 'event_over', 'K-11 a date that is over is held');
  PERFORM public.business_cancel_event(mixed);
  PERFORM pg_temp.k_ok(((pg_temp.k_notice(mixed)).after_snapshot ->> 'dates_n')::int = 1, 'K-11 only the dates still to come are named');
  -- Every date called off one by one, then the event: still told.
  PERFORM pg_temp.k_rsvp(offs, 'offs@x.test', '+14155550103');
  PERFORM pg_temp.k_cancel_date(offs, 1); PERFORM pg_temp.k_cancel_date(offs, 2);
  PERFORM pg_temp.k_ok((SELECT (after_snapshot ->> 'other_dates_n')::int = 0 FROM public.event_edit_notices
    WHERE event_date_id = pg_temp.k_date(offs, 2)), 'K-11 the last date does not claim others are still on');
  PERFORM public.business_cancel_event(offs);
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_is(pg_temp.k_told(past) || '/' || pg_temp.k_told(mixed) || '/' || pg_temp.k_told(offs),
    '/mixed@x.test=none/offs@x.test=none', 'K-11 nothing for what is over');
END $k11$;
ROLLBACK;

BEGIN;
DO $k12$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b); a uuid := pg_temp.k_user('admin-k4931@x.test');
BEGIN
  PERFORM pg_temp.k_rsvp(e, 'one@x.test', '+14155550101');
  INSERT INTO public.admin_users(email, role, status) VALUES ('admin-k4931@x.test', 'owner', 'active');
  PERFORM set_config('request.jwt.claim.sub', a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', a, 'role', 'authenticated', 'email', 'admin-k4931@x.test')::text, true);
  PERFORM public.admin_cancel_offering(e, 'Internal note about a fraud report');
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_ok(pg_temp.k_told(e) = 'one@x.test=none' AND (pg_temp.k_notice(e)).reason IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.event_edit_notices WHERE event_id = e AND to_jsonb(event_edit_notices)::text ILIKE '%fraud%'),
    'K-12 an admin cancel tells guests and never the internal note');
END $k12$;
ROLLBACK;

BEGIN;
DO $k13$
DECLARE b uuid := pg_temp.k_brand(); ng uuid := pg_temp.k_brand(true, 'paystack');
  lagos uuid := pg_temp.k_event(ng); -- before the others: the last event's owner is signed in
  trip uuid := pg_temp.k_event(b, 'trip'); xp uuid := pg_temp.k_event(b, 'experience');
  party uuid := pg_temp.k_event(b, 'rsvp'); o uuid; r uuid;
BEGIN
  o := pg_temp.k_order(trip, 'trip@x.test', '+14155550101', 90000); PERFORM pg_temp.k_ticket(trip, o);
  o := pg_temp.k_order(xp, 'xp@x.test', '+14155550102', 4000); PERFORM pg_temp.k_ticket(xp, o);
  o := pg_temp.k_order(xp, 'cash@x.test', '+14155550103', 4000, NULL, true); PERFORM pg_temp.k_ticket(xp, o);
  o := pg_temp.k_order(xp, NULL, '+14155550104', 4000); PERFORM pg_temp.k_ticket(xp, o);
  o := pg_temp.k_order(xp, 'back@x.test', '+14155550105', 4000); PERFORM pg_temp.k_ticket(xp, o);
  UPDATE public.orders SET refunded_amount_cents = 4000 WHERE id = o;
  r := pg_temp.k_rsvp(party, 'chip@x.test', '+14155550106');
  INSERT INTO public.event_rsvp_contributions(event_id, rsvp_id, brand_id, provider, currency, amount_cents,
    buyer_total_cents, pricing_breakdown, status) VALUES (party, r, b, 'stripe', 'USD', 1000, 1000, '{}', 'paid');
  PERFORM pg_temp.k_rsvp(party, 'nochip@x.test', '+14155550107');
  o := pg_temp.k_order(lagos, 'naira@x.test', '+2348031112222', 500000); PERFORM pg_temp.k_ticket(lagos, o);
  PERFORM public.business_cancel_event(xp);
  PERFORM public.business_cancel_event(party);
  UPDATE public.events SET status = 'cancelled' WHERE id IN (trip, lagos);
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_is(pg_temp.k_told(trip), 'trip@x.test=review_email', 'K-13 a trip');
  PERFORM pg_temp.k_ok((pg_temp.k_notice(trip)).source = 'trip', 'K-13 a trip notice says so');
  PERFORM pg_temp.k_is(pg_temp.k_told(xp),
    '+14155550104=review back@x.test=none cash@x.test=host xp@x.test=review_email',
    'K-13 card, cash, refunded already, and a payer with no email');
  PERFORM pg_temp.k_is(pg_temp.k_told(party), 'chip@x.test=review nochip@x.test=none', 'K-13 a chip-in is money paid');
  PERFORM pg_temp.k_is(pg_temp.k_told(lagos), 'naira@x.test=review', 'K-13 Paystack promises no refund email');
END $k13$;
ROLLBACK;

BEGIN;
DO $k14$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b); n uuid; v_edit uuid; e2 uuid := pg_temp.k_event(b);
BEGIN
  PERFORM pg_temp.k_rsvp(e, 'one@x.test', '+14155550101');
  PERFORM public.business_cancel_event(e);
  n := (pg_temp.k_notice(e)).id;
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_is(public.event_cancel_notice_send_check(n), 'ok', 'K-14 live: the copy may go');
  PERFORM pg_temp.k_is(public.event_cancel_notice_send_check(gen_random_uuid()), 'notice_missing', 'K-14 an unknown notice');
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'event_cancel_guest_notice';
  PERFORM pg_temp.k_is(public.event_cancel_notice_send_check(n), 'held_feature_off', 'K-14 off: the copy is held');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'event_cancel_guest_notice';
  PERFORM pg_temp.k_rsvp(e2, 'two@x.test', '+14155550102');
  PERFORM public.business_cancel_event(e2);
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'event_cancel_guest_notice';
  PERFORM public.event_cancel_notice_fanout(20);
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'event_cancel_guest_notice';
  PERFORM public.event_cancel_notice_fanout(20);
  PERFORM pg_temp.k_ok(pg_temp.k_told(e2) = '' AND (pg_temp.k_notice(e2)).hold_code = 'feature_off'
    AND NOT EXISTS (SELECT 1 FROM public.event_cancel_notice_recipients), 'K-14 off before the fan-out: held for good');
END $k14$;
ROLLBACK;

BEGIN;
DO $k15$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b, 'event', 2); v jsonb;
BEGIN
  v := public.business_event_buyer_notice_status(e);
  PERFORM pg_temp.k_ok(v ->> 'cancelLive' = 'true' AND v ->> 'live' = 'false' AND v -> 'last' = 'null'::jsonb,
    'K-15 the host is told guests hear about a cancel');
  PERFORM pg_temp.k_rsvp(e, 'one@x.test', '+14155550101');
  PERFORM pg_temp.k_cancel_date(e, 1);
  v := public.business_event_buyer_notice_status(e);
  PERFORM pg_temp.k_ok(v -> 'last' = 'null'::jsonb, 'K-15 a cancelled date is not the last edit email');
  DELETE FROM public.event_cancel_notice_pilot_brands WHERE brand_id = b;
  PERFORM pg_temp.k_ok(public.business_event_buyer_notice_status(e) ->> 'cancelLive' = 'false', 'K-15 false for any other brand');
END $k15$;
ROLLBACK;

BEGIN;
DO $k16$
DECLARE v_sig text; b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b); v_state text; v_sql text;
BEGIN
  FOR v_sig IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.proname LIKE 'event\_cancel\_notice\_%' LOOP
    PERFORM pg_temp.k_ok(NOT has_function_privilege('anon', v_sig, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', v_sig, 'EXECUTE')
      AND (SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp'] FROM pg_proc p WHERE p.oid = v_sig::regprocedure),
      'K-16 ' || v_sig || ' is internal');
  END LOOP;
  FOREACH v_sig IN ARRAY ARRAY['event_cancel_notice_recipients', 'event_cancel_notice_pilot_brands'] LOOP
    PERFORM pg_temp.k_ok(NOT has_table_privilege('anon', 'public.' || v_sig, 'SELECT, INSERT, UPDATE, DELETE')
      AND NOT has_table_privilege('authenticated', 'public.' || v_sig, 'SELECT, INSERT, UPDATE, DELETE')
      AND (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || v_sig)::regclass), 'K-16 ' || v_sig || ' is service only');
  END LOOP;
  PERFORM pg_temp.k_ok(has_function_privilege('authenticated', 'public.business_event_buyer_notice_status(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.business_event_buyer_notice_status(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.event_edit_notice_fanout(integer)', 'EXECUTE'), 'K-16 the re-emits keep their grants');
  FOREACH v_sql IN ARRAY ARRAY[
    'date_cancelled'', NULL, ''held'', ''feature_off'', ''event',
    'event_cancelled'', ''' || pg_temp.k_date(e, 1) || ''', ''held'', ''feature_off'', ''event',
    'edit'', ''' || pg_temp.k_date(e, 1) || ''', ''logged'', NULL, ''event',
    'edit'', NULL, ''held'', ''event_over'', ''event',
    'edit'', NULL, ''logged'', NULL, ''trip',
    'gone'', NULL, ''logged'', NULL, ''event'] LOOP
    v_state := NULL;
    BEGIN
      EXECUTE format('INSERT INTO public.event_edit_notices(event_id, brand_id, kind, event_date_id, state, hold_code, source) VALUES (%L, %L, ''%s'')', e, b, v_sql);
    EXCEPTION WHEN check_violation THEN v_state := 'refused';
    END;
    PERFORM pg_temp.k_is(v_state, 'refused', 'K-16 an incoherent row is refused: ' || left(v_sql, 30));
  END LOOP;
END $k16$;
ROLLBACK;

BEGIN;
DO $k17$
DECLARE b uuid := pg_temp.k_brand(); e uuid := pg_temp.k_event(b, 'rsvp'); e2 uuid := pg_temp.k_event(b, 'rsvp'); v_max integer;
BEGIN
  FOR i IN 1..60 LOOP
    PERFORM pg_temp.k_rsvp(e, 'g' || i || '@x.test', '+1415556' || (1000 + i));
    PERFORM pg_temp.k_rsvp(e2, 'h' || i || '@x.test', '+1415557' || (1000 + i));
  END LOOP;
  PERFORM public.business_cancel_event(e); PERFORM public.business_cancel_event(e2);
  PERFORM public.event_cancel_notice_fanout(20);
  SELECT max(c) INTO v_max FROM (SELECT count(*) c FROM public.rsvp_notification_deliveries d
    JOIN public.rsvp_notifications n ON n.id = d.notification_id AND n.template_key = 'buyer_event_cancelled'
   GROUP BY d.next_attempt_at) x;
  PERFORM pg_temp.k_ok(v_max <= 42, 'K-17 about forty copies a minute across cancellations, got ' || v_max);
END $k17$;
ROLLBACK;
