-- #5022: once a refund that Stripe made of a payment came back, Stripe takes no
-- other of that payment. Nothing offers, accepts or sends one from then on;
-- what is owed stays owed until it was given back another way, and Mingla's fee
-- still goes back once.
-- MINGLA-INVARIANT: I-5022-CARD-CLOSED-IS-FINAL | issue #5022 | Once a refund that Stripe had made of a payment fails, Stripe refuses every later one of that payment, for any amount. From then on nothing offers, accepts or sends another card refund of it; what is owed stays owed until it was given back another way
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
UPDATE public.push_moments SET enabled = true, enabled_at = now() - interval '1 day' WHERE moment = 'refund_stuck';
-- Is the card closed for the payment behind this Till check, or phone order?
CREATE FUNCTION public.t50_order_of(p_k text) RETURNS uuid LANGUAGE sql AS $f$ SELECT COALESCE(public.t50_id(p_k || '_car'), public.t50_id(p_k)) $f$;
CREATE FUNCTION public.t50_closed(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT public.issue_5022_card_refunds_closed(o.id) || ' ' || o.refund_card_closed FROM public.venue_orders o WHERE o.id = public.t50_order_of(p_k) $f$;
-- Paid, then it came back. Its share of the fee went back in between, unless told otherwise.
CREATE FUNCTION public.t50_bounce(p_k text, p_fee boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_said(p_k, 'processed');
  IF p_fee THEN PERFORM public.t50_said(p_k, 'processed', 'application_fee_reversal'); END IF;
  PERFORM public.t50_said(p_k, 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
END $f$;
-- Stripe refuses it, and the worker stops it (stopVenueOrderRefund).
CREATE FUNCTION public.t50_refused(p_k text, p_code text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.issue_3645_flag_source_refund_stopped(public.t50_id(p_k || '_ref'), p_code);
  PERFORM public.t50_said(p_k, 'failed_terminal', 'buyer_refund', NULL, p_code);
END $f$;
CREATE FUNCTION public.t50_outside(p_k text, p_re text, p_minor bigint, p_failed boolean DEFAULT false) RETURNS text LANGUAGE sql AS $f$
  SELECT public.issue_5022_order_outside_refund(o.provider, COALESCE(o.stripe_payment_intent_id, o.paystack_reference), o.stripe_account_id, p_re, p_minor, NULL, p_failed, NULL, true)
  FROM public.venue_orders o WHERE o.id = public.t50_order_of(p_k) $f$;
CREATE FUNCTION public.t50_give(p_k text, p_minor bigint) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_give_back(public.t50_id(p_k || '_pay'), 'cash', public.t50_id('owner'), NULL, gen_random_uuid(), '[]', p_minor) $f$;
CREATE FUNCTION public.t50_retry(p_k text, p_minor bigint) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_retry(public.t50_id(p_k || '_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', p_minor, 5000) $f$;
CREATE FUNCTION public.t50_phone(p_k text, p_lines jsonb DEFAULT '[{"item":"bread","qty":1},{"item":"soda","qty":1},{"item":"cocktail","qty":1}]') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN PERFORM public.t50_order(p_k, p_lines, '{}'); PERFORM public.t50_pay(public.t50_id(p_k)); END $f$;
CREATE FUNCTION public.t50_cancel(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.pg_venue_order_mint_refund(public.t50_id(p_k), 'venue_order_venue_approved', 'brand_staff', public.t50_id('owner'), 'Closed early');
  INSERT INTO t50_ids SELECT p_k || '_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(p_k) AND refund_kind = 'venue_order_venue_approved';
  UPDATE public.source_refunds SET requested_at = clock_timestamp() WHERE id = public.t50_id(p_k || '_ref'); -- one transaction has one now()
END $f$;
CREATE FUNCTION public.t50_sold_out(p_k text, p_no integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_out(public.t50_id(p_k), p_no); PERFORM public.t50_resolve(public.t50_id(p_k), p_no, NULL, p_k || p_no);
  INSERT INTO t50_ids SELECT p_k || p_no || '_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(p_k) AND id NOT IN (SELECT v FROM t50_ids);
END $f$;
CREATE FUNCTION public.t50_owed(p_k text) RETURNS bigint LANGUAGE sql AS $f$ SELECT refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id(p_k) $f$;
CREATE FUNCTION public.t50_admin(p_ref text, p_action text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  IF p_action = 'retry_terminal' THEN PERFORM public.issue_5022_admin_refund_retry(public.t50_id(p_ref || '_ref'), 'Again', public.t50_id('owner'), 'owner@t5022.test', '[]', 5000);
  ELSE PERFORM public.admin_request_source_refund_action(public.t50_id(p_ref || '_ref'), p_action, 'Paid by hand', public.t50_id('owner'), 'owner@t5022.test'); END IF;
  RETURN 'done';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END $f$;
-- Everything a refused press must leave as it was: refunds, their events and tries, the day's moves, messages, and what is owed.
CREATE FUNCTION public.t50_all_of_it(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws('|', (SELECT md5(string_agg(r::text, '' ORDER BY r.id)) FROM public.source_refunds r WHERE r.source_id = public.t50_order_of(p_k)),
    (SELECT count(*) FROM public.source_refund_events), (SELECT count(*) FROM public.source_refund_attempts), (SELECT count(*) FROM public.venue_till_refund_moves),
    (SELECT count(*) FROM public.notification_outbox), (SELECT refund_failed_minor FROM public.venue_orders WHERE id = public.t50_order_of(p_k))) $f$;
CREATE FUNCTION public.t50_told(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT (SELECT count(DISTINCT n.idempotency_key) FROM public.notification_outbox n WHERE n.category_key = 'business.refund_stuck' AND n.user_id = public.t50_id('owner') AND n.payload->>'orderId' = public.t50_id(p_k)::text)
    || ' ' || COALESCE((SELECT string_agg(n.payload->>'amount', ',' ORDER BY (n.payload->>'refund_event_id')::bigint) FROM public.notification_outbox n
      WHERE n.category_key = 'buyer_till_refund_failed' AND n.payload->>'channel_hint' = 'email' AND n.payload->>'venue_order_id' = public.t50_id(p_k)::text), '-') $f$;
CREATE FUNCTION public.t50_claims(p_order uuid) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM public.claim_source_refund_operations('t5022-closed', 25, now() + interval '3 days') c WHERE c.source_id = p_order $f$;

-- 1. When it is closed, and when it is not.
SELECT public.t50_card(k) FROM unnest(array['own', 'dash', 'said', 'never', 'lost', 'off', 'offdash', 'other']) k;
SELECT public.t50_eq(public.t50_closed('own'), 'false false', 'C1 a payment with no refund');
SELECT public.t50_refund(k) FROM unnest(array['own', 'said', 'never', 'lost', 'off', 'other']) k;
SELECT public.t50_said('own', 'processed');
SELECT public.t50_eq(public.t50_closed('own'), 'false false', 'C1 nor one that was refunded');
SELECT public.t50_said('own', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_closed('own'), 'true true', 'C1 Stripe made it and it came back: closed');
SELECT public.t50_outside('dash', 're_c1', 300);
SELECT public.t50_eq(public.t50_closed('dash'), 'false false', 'C1 a dashboard refund that went through');
SELECT public.t50_outside('dash', 're_c1', 300, true);
SELECT public.t50_eq(public.t50_closed('dash'), 'true true', 'C1 one from the dashboard that came back');
SELECT public.t50_refused('said', 'card_refunds_closed');
SELECT public.t50_eq(public.t50_closed('said'), 'true true', 'C1 Stripe said so, though we know of none');
SELECT public.t50_refused('never', 'stripe_refund_refused');
SELECT public.t50_eq(public.t50_closed('never'), 'false false', 'C1 one that Stripe never made is no such refund');
SELECT public.schedule_source_refund_retry(public.t50_id('lost_ref'), 'provider_unavailable');
SELECT public.t50_eq(public.t50_closed('lost'), 'false false', 'C1 nor one without an answer');
SELECT public.t50_said('off', 'needs_attention');
SELECT public.record_source_refund_provider_event(r.id, 'buyer_refund', 1, 't5022:off', 'refund.canceled', 'evt_off', 'failed_terminal', 0, r.provider_refund_id, 'stripe_verified_refund_lifecycle') FROM public.t50_ref('off') r;
SELECT public.t50_eq((public.t50_ref('off')).buyer_state || ' ' || public.t50_closed('off'), 'failed_terminal false false', 'C1 nor one that was called off while it waited for the guest');
SELECT public.t50_eq(public.t50_closed('other'), 'false false', 'C1 every other payment is as it was');
SELECT public.t50_card('naira', NULL, 50, 0, true); SELECT public.t50_refund('naira'); SELECT public.t50_said('naira', 'processed'); SELECT public.t50_said('naira', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_closed('naira'), 'false false', 'C1 never for Paystack');
SELECT public.issue_5022_till_refund_retry(public.t50_id('naira_pay'), public.t50_id('owner2'), NULL, gen_random_uuid(), '[]', 500000, 5000);
SELECT public.t50_eq((public.t50_ref('naira')).buyer_state, 'queued', 'C1 which is sent again as before');
SELECT public.t50_retry('never', 900);
SELECT public.t50_eq((public.t50_ref('never')).buyer_state, 'queued', 'C1 as is the one Stripe never made');

-- 2. At the Till: not offered, refused with its reason, and given back another way.
CREATE FUNCTION public.t50_pays(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', x->>'refundStatus', x->>'refundStatusMinor', x->>'refundCanSort', COALESCE(x->'refundCard'->>'minor', 'no card'))
  FROM jsonb_array_elements(public.issue_4490_till_sale_projection(public.t50_id(p_k))->'payments') x WHERE x->>'id' = public.t50_id(p_k || '_pay')::text $f$;
SELECT public.t50_card('till'); SELECT public.t50_refund('till'); SELECT public.t50_bounce('till');
SELECT public.t50_eq(public.t50_pays('till'), 'failed 900 true no card', 'C2 the check offers the other way, and not the card');
CREATE TEMP TABLE t50_was ON COMMIT DROP AS SELECT public.t50_all_of_it('till') AS v;
SELECT public.t50_eq(public.t50_retry('till', 900) - 'sale', '{"cardClosed": true}', 'C2 an older app that still offers the card is told why not');
SELECT public.t50_eq(public.t50_all_of_it('till'), (SELECT v FROM t50_was), 'C2 no refund, no message, nothing owed more or less');
SELECT public.t50_eq(public.t50_admin('till', 'retry_terminal') || ' ' || (public.admin_get_source_refund_operation(public.t50_id('till_ref'))->'summary'->>'card_closed') || ' ' || (public.admin_get_source_refund_operation(public.t50_id('till_ref'))->'summary'->>'retryable'),
  'card_refunds_closed true false', 'C2 nor from Admin');
SELECT public.t50_eq(public.t50_claims(public.t50_id('till_car')), 0::bigint, 'C2 and the sweep has nothing to send');
SELECT public.t50_give('till', 900);
SELECT public.t50_eq((public.t50_ref('till')).financial_state || ' ' || public.t50_pays('till') || ' ' || public.t50_claims(public.t50_id('till_car')), 'reconciled returned 900 false no card 0', 'C2 given back another way: the fee went back with the refund, and no second time');
SELECT public.t50_card('till2'); SELECT public.t50_refund('till2'); SELECT public.t50_bounce('till2', false); SELECT public.t50_give('till2', 900);
SELECT public.t50_eq((public.t50_ref('till2')).financial_state || ' ' || public.t50_claims(public.t50_id('till2_car')), 'pending 1', 'C2 when it had not, the worker sends it now');
-- A refund asked for after the card closed goes as far as Stripe's answer, and stops.
SELECT public.t50_eq((public.ensure_source_refund_attempt(public.t50_id('lost_ref'), 'buyer_refund')->>'card_closed') || ' ' || (public.t50_card('late') IS NULL)::text, 'false false', 'C2 the worker is not told so about any other');
SELECT public.t50_outside('late', 're_late', 300, true); SELECT public.t50_refund('late');
SELECT public.t50_eq(public.ensure_source_refund_attempt(public.t50_id('late_ref'), 'buyer_refund')->>'card_closed', 'true', 'C2 the worker is told before it asks');
SELECT public.t50_eq((public.ensure_source_refund_attempt(public.t50_id('late_ref'), 'application_fee_reversal')->>'card_closed'), 'false', 'C2 and never about the fee');

-- 3. A phone order: an item's refund came back, and then the order is cancelled.
-- 9.00 + 3.00 + 14.00, with a fee of 39 cents in all.
SELECT public.t50_phone('ph'); SELECT public.t50_sold_out('ph', 2);
SELECT public.t50_bounce('ph2');
SELECT public.t50_eq(public.t50_owed('ph') || ' ' || public.t50_closed('ph') || ' ' || (public.t50_ref('ph2')).ops_status || ' ' || public.t50_told('ph'), '300 true true needs_review 1 $3.00', 'C3 owed, closed, on Admin''s list, and everybody told once');
UPDATE t50_was SET v = public.t50_all_of_it('ph');
SELECT public.t50_eq(public.issue_5022_order_refund_retry(public.t50_id('ph'), public.t50_id('owner'), gen_random_uuid(), '[]', 300, 5000), jsonb_build_object('orderId', public.t50_id('ph'), 'refundFailedMinor', 300, 'cardClosed', true), 'C3 the card is refused');
SELECT public.t50_eq(public.t50_all_of_it('ph'), (SELECT v FROM t50_was), 'C3 and leaves everything as it was');
SELECT public.t50_eq(public.issue_5022_order_refund_retry(public.t50_id('ph'), public.t50_id('owner'), gen_random_uuid(), '[]', 200, 5000)->>'changed', 'true', 'C3 what staff saw is still checked first');
SELECT public.t50_cancel('ph');
SELECT public.t50_eq((public.t50_ref('ph')).buyer_state, 'queued', 'C3 the order can still be cancelled');
SELECT public.t50_refused('ph', 'card_refunds_closed');
SELECT public.t50_eq(public.t50_owed('ph') || ' ' || (public.t50_ref('ph')).buyer_state || ' ' || (public.t50_ref('ph')).ops_status || ' ' || public.t50_told('ph'), '2600 failed_terminal needs_review 2 $3.00,$26.00',
  'C3 refused: all of it is owed, a person looks, and the guest hears of the larger amount once');
SELECT public.t50_eq(public.t50_claims(public.t50_id('ph')), 0::bigint, 'C3 and Stripe is not asked again');
SELECT public.t50_eq(public.t50_admin('ph', 'retry_terminal') || ' ' || public.t50_admin('ph2', 'retry_terminal'), 'card_refunds_closed card_refunds_closed', 'C3 Admin cannot send either');
-- Closed by Admin. The item's refund is part of the cancelled order's: closing that one settles nothing by itself.
SELECT public.t50_eq(public.t50_admin('ph2', 'resolve_ops') || ' ' || public.t50_owed('ph') || ' ' || (public.t50_ref('ph2')).buyer_state, 'done 2600 failed_terminal', 'C3 the item alone: all of it is still owed');
SELECT public.t50_eq(public.t50_admin('ph', 'resolve_ops') || ' ' || public.t50_owed('ph') || ' ' || (public.t50_ref('ph')).buyer_state || ' ' || (public.t50_ref('ph')).ops_status, 'done 0 cancelled_no_refund_due resolved', 'C3 the whole order: nothing is owed');
SELECT public.t50_eq(public.t50_claims(public.t50_id('ph')), 1::bigint, 'C3 and the rest of Mingla''s fee is sent');
SELECT public.t50_said('ph', 'processed', 'application_fee_reversal');
SELECT public.t50_eq((SELECT sum(r.fee_reversal_processed_cents) || ' of ' || max(o.mingla_fee_cents + o.platform_service_fee_cents) || ' ' || string_agg(r.financial_state, ' ' ORDER BY r.requested_at, r.refund_kind DESC) FROM public.source_refunds r JOIN public.venue_orders o ON o.id = r.source_id WHERE o.id = public.t50_id('ph')),
  '39 of 39 failed_terminal reconciled', 'C3 the whole fee went back, once');
SELECT public.t50_eq(public.t50_admin('ph', 'resolve_ops') || ' ' || public.t50_admin('ph', 'retry_terminal') || ' ' || public.t50_admin('ph', 'escalate') || ' ' || public.t50_owed('ph') || ' ' || public.t50_claims(public.t50_id('ph')), 'done till_refund_already_sorted done 0 0', 'C3 pressed again, or opened again: it stays closed');
SELECT public.t50_eq((public.t50_said('ph', 'processed', 'buyer_refund', 'ph-paid', 'provider_status_confirmed', 1)->>'review')::boolean, true, 'C3 should Stripe pay it after all, a person looks');

-- Several items, one after another, with no cancelled order over them: each is closed for itself.
SELECT public.t50_phone('sev'); SELECT public.t50_sold_out('sev', 1); SELECT public.t50_bounce('sev1');
SELECT public.t50_sold_out('sev', 2); SELECT public.t50_refused('sev2', 'card_refunds_closed');
SELECT public.t50_sold_out('sev', 3); SELECT public.t50_refused('sev3', 'card_refunds_closed');
SELECT public.t50_eq(public.t50_owed('sev') || ' ' || public.t50_told('sev'), '2600 3 $9.00,$3.00,$14.00', 'C4 an item can still be sold out, and each is told once, with its own amount');
SELECT public.t50_eq(public.t50_admin('sev2', 'resolve_ops') || ' ' || public.t50_owed('sev') || ' ' || public.t50_admin('sev1', 'resolve_ops') || ' ' || public.t50_owed('sev') || ' ' || public.t50_admin('sev3', 'resolve_ops') || ' ' || public.t50_owed('sev'),
  'done 2300 done 1400 done 0', 'C4 each lowers what is owed by its own amount');
SELECT public.t50_said('sev2', 'processed', 'application_fee_reversal'); SELECT public.t50_said('sev3', 'processed', 'application_fee_reversal');
SELECT public.t50_eq((SELECT sum(r.fee_reversal_processed_cents) || ' ' || string_agg(DISTINCT r.financial_state, ' ') FROM public.source_refunds r WHERE r.source_id = public.t50_id('sev')), '39 reconciled', 'C4 and the whole fee went back, once');

-- The whole order refused, 3.00 given back in the dashboard, the rest sent and come back. Two failed refunds stand for the same 23.00.
SELECT public.t50_phone('two'); SELECT public.t50_cancel('two'); SELECT public.t50_refused('two', 'stripe_refund_refused'); SELECT public.t50_outside('two', 're_two', 300);
SELECT public.issue_5022_order_refund_retry(public.t50_id('two'), public.t50_id('owner'), gen_random_uuid(), '[]', 2300, 5000);
INSERT INTO t50_ids SELECT 'rest_ref', id FROM public.source_refunds WHERE source_id = public.t50_id('two') AND id <> public.t50_id('two_ref');
SELECT public.t50_said('rest', 'processed'); SELECT public.t50_said('rest', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_admin('two', 'resolve_ops') || ' ' || public.t50_owed('two') || ' ' || (public.t50_ref('two')).buyer_state || ' ' || public.t50_claims(public.t50_id('two')), 'done 2300 failed_terminal 0', 'C4 closing the one it replaced settles no money, and no fee');
SELECT public.t50_eq(public.t50_admin('rest', 'resolve_ops') || ' ' || public.t50_owed('two') || ' ' || (public.t50_ref('rest')).fee_reversal_required_cents || ' ' || public.t50_claims(public.t50_id('two')), 'done 0 35 1', 'C4 the rest: the fee on 23.00 of 26.00, once');
-- A part of it is owed no more, because the bank gave money back since: the fee on what was still owed.
SELECT public.t50_phone('part'); SELECT public.t50_cancel('part'); SELECT public.t50_refused('part', 'card_refunds_closed'); SELECT public.t50_outside('part', 're_part', 600);
SELECT public.t50_eq(public.t50_owed('part') || ' ' || public.t50_admin('part', 'resolve_ops') || ' ' || public.t50_owed('part') || ' ' || (public.t50_ref('part')).fee_reversal_required_cents, '2000 done 0 30', 'C4 the fee on 20.00 of 26.00');

-- An order's failed refund that the card can still get is closed as before: it can be opened again.
SELECT public.t50_phone('open'); SELECT public.t50_cancel('open'); SELECT public.t50_refused('open', 'stripe_refund_refused');
SELECT public.t50_eq(public.t50_admin('open', 'resolve_ops') || ' ' || (public.t50_ref('open')).buyer_state || ' ' || public.t50_admin('open', 'escalate') || ' ' || public.t50_owed('open'), 'done failed_terminal done 2600', 'C5 an open card: as before');

-- 4. A paid refund is looked at again, an hour and a day later, and then no more.
CREATE FUNCTION public.t50_next(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(round(extract(epoch FROM r.provider_check_due_at - r.provider_state_at) / 3600)::text, 'none') FROM public.source_refunds r WHERE r.id = public.t50_id(p_k || '_ref') $f$;
CREATE FUNCTION public.t50_looked(p_k text, p_ago interval, p_answered boolean DEFAULT true) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE d timestamptz; v uuid := public.t50_id(p_k || '_ref');
BEGIN
  UPDATE public.source_refunds SET provider_state_at = clock_timestamp() - p_ago, provider_check_due_at = now() WHERE id = v AND provider_check_due_at IS NOT NULL;
  SELECT c.provider_check_due_at INTO d FROM public.issue_5022_refund_checks_claim(100) c WHERE c.id = v;
  IF d IS NULL THEN RETURN 'not looked at'; END IF;
  IF p_answered THEN PERFORM public.issue_5022_refund_checked(v, d); ELSE PERFORM public.issue_5022_refund_fee_unanswered(v, d); END IF;
  RETURN public.t50_next(p_k);
END $f$;
SELECT public.t50_card('paid'); SELECT public.t50_refund('paid'); SELECT public.t50_said('paid', 'processed');
SELECT public.t50_eq(public.t50_next('paid') || ' ' || public.t50_looked('paid', '61 minutes') || ' ' || public.t50_looked('paid', '1441 minutes') || ' ' || public.t50_looked('paid', '30 hours'), '1 24 none not looked at', 'C6 after an hour, after a day, and no more');
SELECT public.t50_card('mute'); SELECT public.t50_refund('mute'); SELECT public.t50_said('mute', 'processed');
SELECT public.t50_eq(public.t50_looked('mute', '61 minutes', false) || ' ' || (public.t50_ref('mute')).ops_status, '2 none', 'C6 no answer: again half an hour later, and nobody is alarmed');
SELECT public.t50_said('naira', 'processed');
SELECT public.t50_eq((SELECT provider_check_due_at FROM public.source_refunds WHERE id = public.t50_id('naira_ref')), NULL::timestamptz, 'C6 not at Paystack');
-- Stripe refuses the next one before we know why: the paid ones are looked at now.
SELECT public.t50_phone('find'); SELECT public.t50_sold_out('find', 1); SELECT public.t50_said('find1', 'processed'); SELECT public.t50_sold_out('find', 2);
SELECT public.t50_refused('find2', 'card_refunds_closed');
SELECT public.t50_ok((public.t50_ref('find1')).provider_check_due_at <= clock_timestamp(), 'C7 Stripe says an earlier one came back: the sweep asks which, at once');
SELECT public.t50_eq(public.t50_owed('find'), 300::bigint, 'C7 only the refused one is owed until then');
SELECT public.t50_said('find1', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_owed('find'), 1200::bigint, 'C7 and then both');

SELECT public.t50_eq((SELECT array[has_function_privilege('anon', f, 'EXECUTE'), has_function_privilege('authenticated', f, 'EXECUTE'), has_function_privilege('service_role', f, 'EXECUTE')]
  FROM (SELECT 'public.issue_5022_card_refunds_closed(uuid)'::text f) x), array[false, false, false], 'C8 nobody calls it on its own');
ROLLBACK;
