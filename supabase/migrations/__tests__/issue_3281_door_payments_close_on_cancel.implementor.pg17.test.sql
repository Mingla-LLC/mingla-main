-- Issue #3281 bundle 7f: a cancel stops door payments that were already
-- started. Migration 20290323003281_issue_3281_door_payments_close_on_cancel.sql.
-- Run after the full chain on PostgreSQL 17 as supabase_admin (it writes Vault
-- secrets); everything rolls back.
--   S1-S8 issue_3281_door_sale_closed: open, ended, no date rows, one of two
--     cancelled (named, other, none), all cancelled, draft, deleted, unknown.
--   C1 one of two nights cancelled: its open and opened codes are due now;
--      the other night's code and the code with no date keep their time.
--   C2 the last night cancelled: the code with no date is due now too.
--   C3 paid, cancelled and already past codes keep their expires_at.
--   C4 a preview and an unrelated edit change nothing.
--   C5 the whole event cancelled, unpublished and deleted: codes are due now.
--   C6 a due code refuses a guest who retries, and the sweep lists it.
--   C7 the other night's code still takes a new session after the cancel.
--   C8 a new code is refused on a cancelled night and on a closed event, with
--      the reason, and allowed on the open night.
--   P1 a revoked session whose page nobody confirmed closed is still a page to
--      ask Stripe about (neutralization_pending, provider_unknown), and close
--      answers 'retry' until it is named; neutralized is not listed, nor is a
--      session that became an order.
--   P2 a late payment held for review (built by the refund rail itself) lets
--      the code close, so the guest can read about the refund.
--   P3 a checkout linking after the cancel is refused without closing a code
--      that still has an unconfirmed page.
--   W1 a live event: open, a code saves, a cancel makes it due.
--   W2 only cancelled_at, or only the status, set by hand is a cancel too.
--   W3 two nights cancelled in one transaction: both due, one wake.
--   W4 every night cancelled in one statement: a code with no night is due.
--   W5 the Host cancelling the whole event wakes the sweep and lists the tap.
--   T1 taps_to_stop: created with a PaymentIntent, under 24 hours, seen or not,
--      on the closed night only; not recorded, cancelled, uncharged or older.
--   T2 the limit holds, none or zero is safe, and no tap hides
--     another for good. T3 a tap that went through still records after.
--   K1 a cancel with an unfinished tap queues one wake with the sweep's body.
--   K2 no tap, K3 a tap on an open night: no wake.
--   K4 no Vault secrets: the cancel stands, codes are due, nothing raises.
--   G1 grants. G2 the wake row equals the schedule's own command.
-- MINGLA-INVARIANT: I-3281-DOOR-CLOSE-ON-CANCEL | issue #3281 | When a date or event is cancelled, unpublished or deleted, every open pay code of a closed sale becomes due in the same transaction (closed later, Stripe first) and its unfinished taps are listed for the sweep, which is woken at once; open nights, ended nights and events with no date rows are untouched, and a wake failure never fails the cancel.
-- FAILS-ON-REVERT: the date trigger dropped -> C1, C2, K1; the event trigger
-- dropped -> C5; the closed check removed from the UPDATE -> C1 (other night);
-- 'no date rows' half removed -> S3; live_pages without the revoked branch ->
-- P1; that branch without reversal_state -> P2; the exception block around the wake removed -> K4.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
END $$;

CREATE FUNCTION pg_temp.err(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

-- Fixed ids: 3281f7a0-0000-4000-8<kind>00-00000000<nnnn>.
CREATE FUNCTION pg_temp.fid(p_kind integer, p_n integer) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT ('3281f7a0-0000-4000-8' || p_kind || '00-' || lpad(p_n::text, 12, '0'))::uuid
$$;

-- Event p_n with p_dates future nights: night k is fid(2, p_n * 10 + k).
CREATE FUNCTION pg_temp.mk_event(p_n integer, p_dates integer) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE e uuid := pg_temp.fid(1, p_n);
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);  -- fixtures are not the host's own edits
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency,is_multi_date)
  VALUES (e, pg_temp.fid(0,2), pg_temp.fid(0,1), 'Night '||p_n, 'issue-3281-f7-'||p_n, 'event','scheduled','public','UTC','GBP', p_dates > 1);
  DELETE FROM public.event_dates WHERE event_id = e;
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master,occurrence_key)
  SELECT pg_temp.fid(2, p_n * 10 + k), e, now() + k * interval '1 day', now() + k * interval '1 day' + interval '3 hours',
         'UTC', k = 1, 'k' || k
    FROM generate_series(1, p_dates) k;
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES (pg_temp.fid(3, p_n), e, 'Door', 1500, 'GBP', false, 100, false, 1, 10, true, true);
  RETURN e;
END $$;

CREATE FUNCTION pg_temp.mk_code(p_id integer, p_event integer, p_night integer, p_status text DEFAULT 'open',
  p_expires interval DEFAULT interval '10 minutes') RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE c uuid := pg_temp.fid(4, p_id);
BEGIN
  INSERT INTO public.door_pay_codes(id,brand_id,event_id,event_date_id,code,lines,currency,subtotal_cents,fee_cents,
    total_cents,provider,status,expires_at,created_by)
  VALUES (c, pg_temp.fid(0,2), pg_temp.fid(1,p_event),
    CASE WHEN p_night IS NULL THEN NULL ELSE pg_temp.fid(2, p_event * 10 + p_night) END,
    'FFFF' || translate(lpad(p_id::text, 4, '0'), '01', 'AB'),
    jsonb_build_array(jsonb_build_object('ticketTypeId', pg_temp.fid(3,p_event), 'quantity', 1)),
    'GBP', 1500, 60, 1560, 'stripe', p_status, now() + p_expires, pg_temp.fid(0,1));
  RETURN c;
END $$;

CREATE FUNCTION pg_temp.mk_tap(p_id integer, p_event integer, p_night integer, p_status text DEFAULT 'created',
  p_age interval DEFAULT interval '1 minute', p_pi boolean DEFAULT true, p_seen boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE i uuid := pg_temp.fid(5, p_id);
BEGIN
  INSERT INTO public.door_tap_intents(id,brand_id,event_id,event_date_id,client_request_id,lines,currency,
    subtotal_cents,fee_cents,total_cents,application_fee_cents,stripe_account_id,created_by,stripe_payment_intent_id,
    status,created_at,outcome_seen_at)
  VALUES (i, pg_temp.fid(0,2), pg_temp.fid(1,p_event),
    CASE WHEN p_night IS NULL THEN NULL ELSE pg_temp.fid(2, p_event * 10 + p_night) END,
    gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('ticketTypeId', pg_temp.fid(3,p_event), 'name','Door','quantity',1,'unitCents',1500)),
    'GBP', 1500, 60, 1560, 60, 'acct_issue3281f7', pg_temp.fid(0,1),
    CASE WHEN p_pi THEN 'pi_issue3281f7' || p_id END, p_status, now() - p_age,
    CASE WHEN p_seen THEN now() END);
  RETURN i;
END $$;

CREATE FUNCTION pg_temp.due(p_id integer) RETURNS boolean
LANGUAGE sql AS $$ SELECT expires_at <= now() FROM public.door_pay_codes WHERE id = pg_temp.fid(4, p_id) $$;

-- Cancels a night the way the Host does, and lets the next cancel wake again.
CREATE FUNCTION pg_temp.cancel_night(p_event integer, p_night integer, p_preview boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('issue_4943.wake_issue_4271_door_tap_unfinished_sweep', '', true);
  UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'issue_4271_door_tap_unfinished_sweep';
  PERFORM set_config('request.jwt.claim.sub', pg_temp.fid(0,1)::text, true);
  PERFORM public.business_cancel_event_date(pg_temp.fid(1,p_event), pg_temp.fid(2, p_event * 10 + p_night),
    'The venue closed for the season', p_preview);
  PERFORM set_config('request.jwt.claim.sub', '', true);
END $$;

CREATE FUNCTION pg_temp.wakes() RETURNS bigint
LANGUAGE sql AS $$
  SELECT count(*) FROM public.ops_wake_log WHERE job_key = 'issue_4271_door_tap_unfinished_sweep' AND kicked
$$;

INSERT INTO auth.users(id,email) VALUES (pg_temp.fid(0,1),'issue3281-f7@mingla.test');
INSERT INTO public.creator_accounts(id,email) VALUES (pg_temp.fid(0,1),'issue3281-f7@mingla.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
  pricing_region,pricing_currency,payout_hold_cutover_at)
VALUES (pg_temp.fid(0,2),pg_temp.fid(0,1),'Door close test','issue-3281-f7','GBP','stripe','GB','GB','GBP',now()-interval '1 day');
INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
VALUES (pg_temp.fid(0,2),'acct_issue3281f7',true,true,'GB','gbp');
DELETE FROM vault.secrets WHERE name IN ('supabase_url', 'service_role_key');
SELECT vault.create_secret('http://wake.invalid', 'supabase_url');
SELECT vault.create_secret('local-key', 'service_role_key');

-- ---------- S: is the sale closed? ----------
DO $s$
DECLARE e uuid; d1 uuid; d2 uuid;
BEGIN
  e := pg_temp.mk_event(1, 2); d1 := pg_temp.fid(2,11); d2 := pg_temp.fid(2,12);
  PERFORM pg_temp.ok(public.issue_3281_door_sale_closed(e, NULL) IS NULL
    AND public.issue_3281_door_sale_closed(e, d1) IS NULL, 'S1 two open nights are open');
  UPDATE public.event_dates SET start_at = now() - interval '5 hours', end_at = now() - interval '2 hours' WHERE id = d1;
  PERFORM pg_temp.ok(public.issue_3281_door_sale_closed(e, d1) IS NULL, 'S2 a night that has ended is not closed');
  PERFORM pg_temp.mk_event(2, 0);
  PERFORM pg_temp.ok(public.issue_3281_door_sale_closed(pg_temp.fid(1,2), NULL) IS NULL, 'S3 an event with no date rows is open');
  PERFORM pg_temp.cancel_night(1, 1);
  PERFORM pg_temp.ok(public.issue_3281_door_sale_closed(e, d1) = 'date', 'S4 the cancelled night is closed');
  PERFORM pg_temp.ok(public.issue_3281_door_sale_closed(e, d2) IS NULL
    AND public.issue_3281_door_sale_closed(e, NULL) IS NULL, 'S5 the other night, and no night named, stay open');
  PERFORM pg_temp.cancel_night(1, 2);
  PERFORM pg_temp.ok(public.issue_3281_door_sale_closed(e, d1) = 'event'
    AND public.issue_3281_door_sale_closed(e, NULL) = 'event', 'S6 every night cancelled closes the event');
  PERFORM pg_temp.mk_event(3, 1);
  UPDATE public.events SET status = 'draft' WHERE id = pg_temp.fid(1,3);
  PERFORM pg_temp.ok(public.issue_3281_door_sale_closed(pg_temp.fid(1,3), NULL) = 'event', 'S7 unpublished is closed');
  PERFORM pg_temp.ok(public.issue_3281_door_sale_closed(gen_random_uuid(), NULL) = 'event', 'S8 an unknown event is closed');
END $s$;

-- ---------- C: pay codes ----------
DO $c$
DECLARE v_due uuid[]; s uuid := pg_temp.fid(6,1); s2 uuid := pg_temp.fid(6,2);
BEGIN
  PERFORM pg_temp.mk_event(10, 2);
  PERFORM pg_temp.mk_code(1, 10, 1); PERFORM pg_temp.mk_code(2, 10, 1, 'opened');
  PERFORM pg_temp.mk_code(3, 10, 2); PERFORM pg_temp.mk_code(4, 10, NULL);
  PERFORM pg_temp.mk_code(5, 10, 1, 'cancelled'); PERFORM pg_temp.mk_code(6, 10, 1, 'open', interval '-5 minutes');
  -- C4 first: nothing cancelled yet.
  PERFORM pg_temp.cancel_night(10, 1, true);
  UPDATE public.events SET title = 'Night ten' WHERE id = pg_temp.fid(1,10);
  UPDATE public.event_dates SET end_at = end_at + interval '1 minute' WHERE id = pg_temp.fid(2,102);
  PERFORM pg_temp.ok(NOT (pg_temp.due(1) OR pg_temp.due(2) OR pg_temp.due(3) OR pg_temp.due(4)),
    'C4 a preview, a new title and a new end time leave every code alone');

  PERFORM pg_temp.cancel_night(10, 1);
  PERFORM pg_temp.ok(pg_temp.due(1) AND pg_temp.due(2), 'C1 the cancelled night''s open and opened codes are due');
  PERFORM pg_temp.ok((SELECT array_agg(status ORDER BY id) FROM public.door_pay_codes WHERE id IN (pg_temp.fid(4,1),pg_temp.fid(4,2)))
    = ARRAY['open','opened'], 'C1 due, not closed: only Stripe can say nobody paid');
  PERFORM pg_temp.ok(NOT pg_temp.due(3), 'C1 the other night''s code keeps its time');
  PERFORM pg_temp.ok(NOT pg_temp.due(4), 'C1 a code with no night keeps its time while a night is open');
  PERFORM pg_temp.ok((SELECT expires_at = now() + interval '10 minutes' FROM public.door_pay_codes WHERE id = pg_temp.fid(4,5)),
    'C3 a cancelled code is not touched');
  PERFORM pg_temp.ok((SELECT expires_at = now() - interval '5 minutes' FROM public.door_pay_codes WHERE id = pg_temp.fid(4,6)),
    'C3 a code already past its time is not touched');

  v_due := public.issue_4271_door_pay_codes_due(200);
  PERFORM pg_temp.ok(pg_temp.fid(4,1) = ANY(v_due) AND pg_temp.fid(4,2) = ANY(v_due) AND NOT pg_temp.fid(4,3) = ANY(v_due),
    'C6 the every-minute sweep lists the due codes and not the open night''s');
  INSERT INTO public.ticket_checkout_sessions(id,event_id,brand_id,buyer_name,buyer_email,buyer_phone_e164,total_cents,
    currency,status,idempotency_key,expires_at)
  VALUES (s, pg_temp.fid(1,10), pg_temp.fid(0,2), 'Guest', 'guest.f7@example.test', '+447700900123', 1560, 'GBP',
          'awaiting_web_redirect', 'f7-1', now() + interval '15 minutes'),
         (s2, pg_temp.fid(1,10), pg_temp.fid(0,2), 'Guest', 'guest.f7@example.test', '+447700900123', 1560, 'GBP',
          'awaiting_web_redirect', 'f7-2', now() + interval '15 minutes');
  PERFORM pg_temp.ok(public.issue_4271_door_pay_code_link_session(pg_temp.fid(4,1), s) = 'expired',
    'C6 a guest who retries the cancelled night''s code is refused');
  PERFORM pg_temp.ok(public.issue_4271_door_pay_code_link_session(pg_temp.fid(4,3), s2) = 'linked',
    'C7 the other night''s code still takes a payment');

  PERFORM pg_temp.ok(pg_temp.err('SELECT pg_temp.mk_code(50, 10, 1)') = '22023 ticket_not_valid_on_chosen_days',
    'C8 no new code for the cancelled night');
  PERFORM pg_temp.ok(pg_temp.err('SELECT pg_temp.mk_code(51, 10, 2)') IS NULL, 'C8 a new code for the open night');

  PERFORM pg_temp.cancel_night(10, 2);
  PERFORM pg_temp.ok(pg_temp.err('SELECT pg_temp.mk_code(52, 10, NULL)') = '22023 door_event_unavailable',
    'C8 no new code once every night is cancelled');
  PERFORM pg_temp.ok(pg_temp.due(3) AND pg_temp.due(4), 'C2 the last night cancelled: the other codes are due too');

  -- C3 paid: the row shape needs an order.
  PERFORM pg_temp.mk_event(11, 1);
  INSERT INTO public.orders(id,event_id,buyer_name,buyer_email,total_cents,currency,payment_method,payment_status,source)
  VALUES (pg_temp.fid(7,1), pg_temp.fid(1,11), 'Guest', 'guest.f7@example.test', 1560, 'GBP', 'online_card', 'paid', 'legacy');
  PERFORM pg_temp.mk_code(7, 11, 1);
  UPDATE public.door_pay_codes SET status='paid', order_id=pg_temp.fid(7,1), paid_at=now() WHERE id = pg_temp.fid(4,7);
  PERFORM pg_temp.cancel_night(11, 1);
  PERFORM pg_temp.ok((SELECT status = 'paid' AND expires_at = now() + interval '10 minutes'
    FROM public.door_pay_codes WHERE id = pg_temp.fid(4,7)), 'C3 a paid code is not touched');

  PERFORM pg_temp.mk_event(12, 1); PERFORM pg_temp.mk_code(8, 12, 1); PERFORM pg_temp.mk_code(9, 12, NULL);
  UPDATE public.events SET status = 'cancelled' WHERE id = pg_temp.fid(1,12);
  PERFORM pg_temp.ok(pg_temp.due(8) AND pg_temp.due(9), 'C5 the whole event cancelled');
  PERFORM pg_temp.mk_event(13, 0); PERFORM pg_temp.mk_code(10, 13, NULL);
  UPDATE public.events SET status = 'draft' WHERE id = pg_temp.fid(1,13);
  PERFORM pg_temp.ok(pg_temp.due(10), 'C5 an event taken off sale');
  PERFORM pg_temp.mk_event(14, 1); PERFORM pg_temp.mk_code(11, 14, 1);
  UPDATE public.events SET deleted_at = now() WHERE id = pg_temp.fid(1,14);
  PERFORM pg_temp.ok(pg_temp.due(11), 'C5 an event deleted');
  PERFORM pg_temp.mk_event(15, 1); PERFORM pg_temp.mk_code(12, 15, 1);
  UPDATE public.events SET status = 'live' WHERE id = pg_temp.fid(1,15);
  PERFORM pg_temp.ok(NOT pg_temp.due(12), 'C5 going live closes nothing');
END $c$;

-- ---------- P: the pages Stripe is asked about ----------
DO $p$
DECLARE c uuid; s uuid := pg_temp.fid(6,10); a uuid := pg_temp.fid(8,10); v jsonb; v_state text;
BEGIN
  PERFORM pg_temp.mk_event(20, 1);
  c := pg_temp.mk_code(20, 20, 1);
  INSERT INTO public.ticket_checkout_sessions(id,event_id,brand_id,buyer_name,buyer_email,buyer_phone_e164,total_cents,
    currency,status,idempotency_key,expires_at,stripe_account_id,stripe_checkout_session_id)
  VALUES (s, pg_temp.fid(1,20), pg_temp.fid(0,2), 'Guest', 'guest.f7@example.test', '+447700900123', 1560, 'GBP',
          'awaiting_web_redirect', 'f7-10', now() + interval '15 minutes', 'acct_issue3281f7', 'cs_issue3281f7');
  INSERT INTO public.ticket_checkout_provider_attempts(id,checkout_session_id,event_id,brand_id,provider,flow,claimed_epoch,
    state,provider_idempotency_key,provider_checkout_id,request_fingerprint)
  VALUES (a, s, pg_temp.fid(1,20), pg_temp.fid(0,2), 'stripe', 'stripe_checkout', 1, 'ready', 'f7key', 'cs_issue3281f7', 'f7-fingerprint-0001');
  UPDATE public.ticket_checkout_sessions SET provider_attempt_id = a WHERE id = s;
  PERFORM pg_temp.ok(public.issue_4271_door_pay_code_link_session(c, s) = 'linked', 'P1 setup links');
  PERFORM pg_temp.cancel_night(20, 1);
  PERFORM pg_temp.ok((SELECT revoked_at IS NOT NULL FROM public.ticket_checkout_sessions WHERE id = s)
    AND (SELECT state = 'neutralization_pending' FROM public.ticket_checkout_provider_attempts WHERE id = a),
    'P1 premise: the cancel revokes the guest''s session before anyone asks Stripe');
  FOREACH v_state IN ARRAY ARRAY['neutralization_pending','provider_unknown'] LOOP
    UPDATE public.ticket_checkout_provider_attempts SET state = v_state WHERE id = a;
    v := public.issue_4271_door_pay_code_live_pages(c);
    PERFORM pg_temp.ok(v->'pages' = jsonb_build_array(jsonb_build_object('checkoutSessionId','cs_issue3281f7',
      'stripeAccountId','acct_issue3281f7','idempotencyKey','f7key:expire')), 'P1 '||v_state||' page is listed: '||v::text);
    PERFORM pg_temp.ok(public.issue_4271_door_pay_code_close(c,'expired',ARRAY[]::text[])->>'status' = 'retry', 'P1 '||v_state||' close asks Stripe first');
    PERFORM pg_temp.ok((SELECT status = 'opened' FROM public.door_pay_codes WHERE id = c), 'P1 '||v_state||' close waits for Stripe');
  END LOOP;
  INSERT INTO public.ticket_checkout_sessions(id,event_id,brand_id,buyer_name,buyer_email,buyer_phone_e164,total_cents,
    currency,status,idempotency_key,expires_at)
  VALUES (pg_temp.fid(6,12), pg_temp.fid(1,20), pg_temp.fid(0,2), 'Guest', 'guest.f7@example.test', '+447700900123', 1560, 'GBP',
          'awaiting_web_redirect', 'f7-12', now() + interval '15 minutes');
  PERFORM pg_temp.ok(public.issue_4271_door_pay_code_link_session(c, pg_temp.fid(6,12)) = 'expired',
    'P3 a checkout that links after the cancel is refused');
  -- Its own statement: one that also makes the call would read the row as it was before.
  PERFORM pg_temp.ok((SELECT status = 'opened' AND expires_at <= now() FROM public.door_pay_codes WHERE id = c)
    AND c = ANY(public.issue_4271_door_pay_codes_due(200)),
    'P3 the code still waits for Stripe');
  FOREACH v_state IN ARRAY ARRAY['neutralized','paid_reversal_pending','paid_reversed'] LOOP
    UPDATE public.ticket_checkout_provider_attempts SET state = v_state WHERE id = a;
    PERFORM pg_temp.ok(public.issue_4271_door_pay_code_live_pages(c)->'pages' = '[]'::jsonb, 'P1 '||v_state||' page is settled');
  END LOOP;
  UPDATE public.ticket_checkout_provider_attempts SET state = 'neutralization_pending' WHERE id = a;
  PERFORM pg_temp.ok(public.issue_4271_door_pay_code_close(c,'expired',ARRAY['cs_issue3281f7'])->>'status' = 'expired',
    'P1 the code closes once Stripe has confirmed the page');
  INSERT INTO public.orders(id,event_id,buyer_name,buyer_email,total_cents,currency,payment_method,payment_status,source)
  VALUES (pg_temp.fid(7,2), pg_temp.fid(1,20), 'Guest', 'guest.f7@example.test', 1560, 'GBP', 'online_card', 'paid', 'legacy');
  PERFORM pg_temp.ok((SELECT revoked_at IS NOT NULL AND reversal_state = 'neutralization_pending'
    FROM public.ticket_checkout_sessions WHERE id = s), 'P1 premise: still revoked and unsettled');
  PERFORM pg_temp.ok(jsonb_array_length(public.issue_4271_door_pay_code_live_pages(c)->'pages') = 1, 'P1 listed before the order');
  UPDATE public.ticket_checkout_sessions SET order_id = pg_temp.fid(7,2) WHERE id = s;
  PERFORM pg_temp.ok(public.issue_4271_door_pay_code_live_pages(c)->'pages' = '[]'::jsonb, 'P1 a session that became an order is not a page');
END $p$;

DO $p2$
DECLARE c uuid; s uuid := pg_temp.fid(6,11); a uuid := pg_temp.fid(8,11); v jsonb;
BEGIN
  PERFORM pg_temp.mk_event(21, 1);
  c := pg_temp.mk_code(21, 21, 1);
  INSERT INTO public.ticket_checkout_sessions(id,event_id,brand_id,buyer_name,buyer_email,buyer_phone_e164,total_cents,
    currency,status,idempotency_key,expires_at,stripe_account_id,stripe_checkout_session_id,stripe_payment_intent_id)
  VALUES (s, pg_temp.fid(1,21), pg_temp.fid(0,2), 'Guest', 'guest.f7@example.test', '+447700900123', 1560, 'GBP',
          'awaiting_web_redirect', 'f7-11', now() + interval '15 minutes', 'acct_issue3281f7', 'cs_issue3281f7b', 'pi_issue3281f7late');
  INSERT INTO public.ticket_checkout_provider_attempts(id,checkout_session_id,event_id,brand_id,provider,flow,claimed_epoch,
    state,provider_idempotency_key,provider_checkout_id,request_fingerprint)
  VALUES (a, s, pg_temp.fid(1,21), pg_temp.fid(0,2), 'stripe', 'stripe_checkout', 1, 'ready', 'f7keyb', 'cs_issue3281f7b', 'f7-fingerprint-0002');
  UPDATE public.ticket_checkout_sessions SET provider_attempt_id = a WHERE id = s;
  PERFORM pg_temp.ok(public.issue_4271_door_pay_code_link_session(c, s) = 'linked', 'P2 setup links');
  PERFORM pg_temp.cancel_night(21, 1);
  -- Stripe says it was paid, but not which charge: the refund waits for a person.
  v := public.issue_1930_mint_ticket_late_reversal(s, 'stripe', 'pi_issue3281f7late', NULL, NULL);
  PERFORM pg_temp.ok((SELECT reversal_state = 'paid_reversal_pending' AND revoked_at IS NOT NULL FROM public.ticket_checkout_sessions WHERE id = s)
    AND (SELECT state = 'provider_unknown' FROM public.ticket_checkout_provider_attempts WHERE id = a),
    'P2 premise: held for review: '||v::text);
  PERFORM pg_temp.ok(public.issue_4271_door_pay_code_close(c,'expired',ARRAY[]::text[])->>'status' = 'expired',
    'P2 a payment already owed back does not keep the code open');
END $p2$;

-- ---------- T: taps ----------
DO $t$
DECLARE v_ids uuid[]; v_r jsonb; r record;
BEGIN
  PERFORM pg_temp.mk_event(30, 2);
  PERFORM pg_temp.mk_tap(1, 30, 1);
  PERFORM pg_temp.mk_tap(2, 30, 1, 'created', interval '20 minutes', true, true);   -- seen
  PERFORM pg_temp.mk_tap(3, 30, 2);                                                  -- open night
  PERFORM pg_temp.mk_tap(4, 30, NULL);                                               -- no night named
  PERFORM pg_temp.mk_tap(5, 30, 1, 'cancelled');
  PERFORM pg_temp.mk_tap(6, 30, 1, 'created', interval '25 hours');
  PERFORM pg_temp.mk_tap(7, 30, 1, 'created', interval '1 minute', false);           -- never reached Stripe
  PERFORM pg_temp.mk_tap(8, 30, 1, 'created', interval '2 minutes');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.issue_3281_door_taps_to_stop(200) t WHERE t.event_id = pg_temp.fid(1,30)),
    'T1 nothing to stop before the cancel');
  PERFORM pg_temp.cancel_night(30, 1);
  SELECT array_agg(t.id ORDER BY t.id) INTO v_ids FROM public.issue_3281_door_taps_to_stop(200) t WHERE t.event_id = pg_temp.fid(1,30);
  PERFORM pg_temp.ok(v_ids = ARRAY[pg_temp.fid(5,1), pg_temp.fid(5,2), pg_temp.fid(5,8)], 'T1 the closed night''s unfinished taps: '||v_ids::text);
  SELECT * INTO r FROM public.issue_3281_door_taps_to_stop(200) t WHERE t.id = pg_temp.fid(5,1);
  PERFORM pg_temp.ok(r.stripe_payment_intent_id = 'pi_issue3281f71' AND r.stripe_account_id = 'acct_issue3281f7'
    AND r.created_by = pg_temp.fid(0,1) AND r.brand_id = pg_temp.fid(0,2) AND r.event_title = 'Night 30', 'T1 the row carries what the sweep needs');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.issue_3281_door_taps_to_stop(1)) = 1
    AND (SELECT count(*) FROM public.issue_3281_door_taps_to_stop(0)) = 1
    AND (SELECT count(*) FROM public.issue_3281_door_taps_to_stop(NULL)) >= 3, 'T2 the limit holds');
  -- A tap Stripe won't stop stays listed; it must not hide the others for good.
  SELECT array_agg(DISTINCT x.id ORDER BY x.id) INTO v_ids
    FROM generate_series(1, 300) g CROSS JOIN LATERAL (SELECT t.id FROM public.issue_3281_door_taps_to_stop(1 + 0 * g) t) x
   WHERE x.id IN (pg_temp.fid(5,1), pg_temp.fid(5,2), pg_temp.fid(5,8));
  PERFORM pg_temp.ok(cardinality(v_ids) = 3, 'T2 every tap gets its turn when the list is longer than a run: '||v_ids::text);

  v_r := public.biz_door_tap_record('pi_issue3281f71', 'ch_issue3281f71', 1560, 'visa', '4242');
  PERFORM pg_temp.ok((SELECT status = 'recorded' AND order_id IS NOT NULL FROM public.door_tap_intents WHERE id = pg_temp.fid(5,1)),
    'T3 money already taken is recorded after the cancel: '||v_r::text);
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.issue_3281_door_taps_to_stop(200) t WHERE t.id = pg_temp.fid(5,1)),
    'T3 a recorded tap is never listed');
  PERFORM pg_temp.cancel_night(30, 2);
  PERFORM pg_temp.ok((SELECT count(*) FROM public.issue_3281_door_taps_to_stop(200) t WHERE t.id IN (pg_temp.fid(5,3), pg_temp.fid(5,4))) = 2,
    'T1 the last night cancelled: the tap with no night is listed too');
END $t$;

-- ---------- K: the wake ----------
DO $k$
DECLARE n bigint; q record;
BEGIN
  PERFORM pg_temp.mk_event(40, 2);
  PERFORM pg_temp.mk_tap(20, 40, 1);
  n := pg_temp.wakes();
  PERFORM pg_temp.cancel_night(40, 1);
  PERFORM pg_temp.ok(pg_temp.wakes() = n + 1, 'K1 one wake for the cancel');
  SELECT h.url, convert_from(h.body, 'UTF8')::jsonb AS body, h.timeout_milliseconds AS ms INTO q
    FROM public.ops_wake w JOIN net.http_request_queue h ON h.id = w.kick_request_id
   WHERE w.job_key = 'issue_4271_door_tap_unfinished_sweep';
  PERFORM pg_temp.ok(q.url = 'http://wake.invalid/functions/v1/door-tap-intent'
    AND q.body = '{"action":"sweep_unfinished"}'::jsonb AND q.ms = 55000, 'K1 it asks the tap sweep: '||q::text);

  PERFORM pg_temp.mk_event(41, 1); n := pg_temp.wakes();
  PERFORM pg_temp.cancel_night(41, 1);
  PERFORM pg_temp.ok(pg_temp.wakes() = n, 'K2 no unfinished tap, no wake');
  PERFORM pg_temp.mk_event(42, 2); PERFORM pg_temp.mk_tap(21, 42, 2);
  PERFORM pg_temp.cancel_night(42, 1);
  PERFORM pg_temp.ok(pg_temp.wakes() = n, 'K3 a tap on a night still open, no wake');

  PERFORM pg_temp.mk_event(43, 1); PERFORM pg_temp.mk_tap(22, 43, 1); PERFORM pg_temp.mk_code(40, 43, 1);
  DELETE FROM vault.secrets WHERE name IN ('supabase_url', 'service_role_key');
  PERFORM pg_temp.cancel_night(43, 1);
  PERFORM pg_temp.ok((SELECT status = 'cancelled' FROM public.event_dates WHERE id = pg_temp.fid(2,431)) AND pg_temp.due(40)
    AND pg_temp.wakes() = n, 'K4 the cancel stands when the wake cannot be sent');
END $k$;

-- ---------- W: every way a sale ends ----------
CREATE FUNCTION pg_temp.arm() RETURNS bigint
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('issue_4943.wake_issue_4271_door_tap_unfinished_sweep', '', true);
  UPDATE public.ops_wake SET kicked_at = NULL WHERE job_key = 'issue_4271_door_tap_unfinished_sweep';
  RETURN pg_temp.wakes();
END $$;
SELECT vault.create_secret('http://wake.invalid', 'supabase_url');
SELECT vault.create_secret('local-key', 'service_role_key');
DO $w$
DECLARE n bigint;
BEGIN
  PERFORM pg_temp.mk_event(60, 2);
  UPDATE public.events SET status = 'live' WHERE id = pg_temp.fid(1,60);
  PERFORM pg_temp.mk_code(60, 60, 1); PERFORM pg_temp.mk_code(61, 60, 2);
  PERFORM pg_temp.ok(NOT pg_temp.due(60), 'W1 a live event sells');
  PERFORM pg_temp.cancel_night(60, 1);
  PERFORM pg_temp.ok(pg_temp.due(60) AND NOT pg_temp.due(61), 'W1 a live event''s cancelled night');

  PERFORM pg_temp.mk_event(61, 3);
  PERFORM pg_temp.mk_code(62, 61, 1); PERFORM pg_temp.mk_code(63, 61, 2);
  UPDATE public.event_dates SET cancelled_at = now() WHERE id = pg_temp.fid(2,611);
  PERFORM pg_temp.ok(pg_temp.due(62) AND public.issue_3281_door_sale_closed(pg_temp.fid(1,61), pg_temp.fid(2,611)) = 'date', 'W2 only cancelled_at');
  UPDATE public.event_dates SET status = 'cancelled' WHERE id = pg_temp.fid(2,612);
  PERFORM pg_temp.ok(pg_temp.due(63) AND public.issue_3281_door_sale_closed(pg_temp.fid(1,61), pg_temp.fid(2,612)) = 'date', 'W2 only the status');

  PERFORM pg_temp.mk_event(62, 3);
  PERFORM pg_temp.mk_tap(60, 62, 1); PERFORM pg_temp.mk_tap(61, 62, 2);
  PERFORM pg_temp.mk_code(64, 62, 1); PERFORM pg_temp.mk_code(65, 62, 2);
  n := pg_temp.arm();
  UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now() WHERE id = pg_temp.fid(2,621);
  UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now() WHERE id = pg_temp.fid(2,622);
  PERFORM pg_temp.ok(pg_temp.due(64) AND pg_temp.due(65) AND pg_temp.wakes() = n + 1, 'W3 both nights due, one wake');

  PERFORM pg_temp.mk_event(63, 3); PERFORM pg_temp.mk_code(66, 63, NULL);
  UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now() WHERE event_id = pg_temp.fid(1,63);
  PERFORM pg_temp.ok(pg_temp.due(66), 'W4 all nights at once');

  PERFORM pg_temp.mk_event(64, 1); PERFORM pg_temp.mk_tap(62, 64, 1);
  n := pg_temp.arm();
  PERFORM set_config('request.jwt.claim.sub', pg_temp.fid(0,1)::text, true);
  PERFORM public.business_cancel_event(pg_temp.fid(1,64));
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_temp.ok(pg_temp.wakes() = n + 1
    AND EXISTS (SELECT 1 FROM public.issue_3281_door_taps_to_stop(200) t WHERE t.id = pg_temp.fid(5,62)), 'W5 the whole event cancelled by the Host');
END $w$;

-- ---------- G: grants and the schedule ----------
SELECT pg_temp.ok(bool_and(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
    AND has_function_privilege('service_role', f, 'EXECUTE')), 'G1 only the service role may call the readers')
  FROM unnest(ARRAY['public.issue_3281_door_sale_closed(uuid,uuid)','public.issue_3281_door_taps_to_stop(integer)',
                    'public.issue_4271_door_pay_code_live_pages(uuid)']) f;
SELECT pg_temp.ok(NOT has_function_privilege('service_role', 'public.issue_3281_door_close_on_cancel()', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public.issue_3281_door_code_needs_open_sale()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_3281_door_close_on_cancel()', 'EXECUTE'), 'G1 the trigger functions are nobody''s to call');
SELECT pg_temp.ok(
  NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4271_door_tap_unfinished_sweep')
  OR (SELECT position(w.target IN j.command) > 0 AND position('{"action":"sweep_unfinished"}' IN j.command) > 0
             AND position('timeout_milliseconds := ' || w.timeout_ms IN j.command) > 0 AND w.mode = 'kick'
        FROM cron.job j JOIN public.ops_wake w ON w.job_key = j.jobname
       WHERE j.jobname = 'issue_4271_door_tap_unfinished_sweep'), 'G2 the wake sends what the schedule sends');

SELECT 'issue #3281 7f door payments close on cancel: PASS' AS verdict;
ROLLBACK;
