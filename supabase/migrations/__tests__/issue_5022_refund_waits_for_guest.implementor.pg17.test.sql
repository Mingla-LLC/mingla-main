-- #5022: a card refund that waits for the guest's bank details: sent while the
-- link can be used, not gone through once it is over, and never both.
-- MINGLA-INVARIANT: I-5022-REFUND-WAIT-ENDS | issue #5022 | A venue order's refund that waits for the guest ends when their link does, in the one step that closes the link, and never while details are being sent in
-- MINGLA-INVARIANT: I-5022-SORTED-REFUND-LEAVES-REVIEW | issue #5022 | A venue order's refund that is sorted leaves the review list, unless the guest may have been paid twice, Mingla's fee is stuck, or a payout has to be put right
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
UPDATE public.push_moments SET enabled = true, enabled_at = now() - interval '1 day' WHERE moment = 'refund_stuck';
CREATE FUNCTION public.t50_hash(p_n text) RETURNS text LANGUAGE sql AS $f$ SELECT 'v1:k1:' || encode(sha256(convert_to(p_n, 'UTF8')), 'hex') $f$;
CREATE FUNCTION public.t50_fresh(p_k text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT public.t50_said(p_k, 'needs_attention', 'buyer_refund', NULL, NULL, NULL, 'pr_' || p_k) $f$;
-- A naira check whose refund waits for bank details; with a link unless told otherwise.
CREATE FUNCTION public.t50_waits(p_k text, p_link boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_card(p_k, NULL, 50, 0, true);
  UPDATE public.venue_orders SET buyer_email = 'ada@t5022.test' WHERE id = public.t50_id(p_k || '_car');
  PERFORM public.t50_refund(p_k);
  PERFORM public.t50_fresh(p_k);
  IF p_link THEN PERFORM public.t50_link(p_k); END IF;
END $f$;
-- What the refund worker does to send the link.
CREATE FUNCTION public.t50_link(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r public.source_refunds%ROWTYPE; v_event bigint; v_box uuid;
BEGIN
  r := public.t50_ref(p_k);
  IF NOT (public.prepare_source_refund_attention_delivery(r.id, r.attention_generation, public.t50_hash(p_k || r.attention_generation), now())->>'deliverable')::boolean THEN
    RAISE EXCEPTION 'link not prepared';
  END IF;
  SELECT max(id) INTO v_event FROM public.source_refund_events WHERE refund_id = r.id AND to_state = 'needs_attention';
  INSERT INTO public.notification_outbox (category_key, brand_id, payload, idempotency_key, channel, notification_group_key, contract_version, attention_generation, source_refund_event_id, status, brand_name_snapshot)
  VALUES ('source_refund_buyer_state', r.brand_id, '{"state":"needs_attention"}', 't5022-link:' || r.id || ':' || r.attention_generation, 'email', 'g', 9, r.attention_generation, v_event, 'pending', 'Lantern Room') RETURNING id INTO v_box;
  INSERT INTO public.source_refund_notification_deliveries (refund_id, source_refund_event_id, outbox_id, attention_generation, audience, channel, recipient_revision, recipient_key_id, recipient_fingerprint, payload_fingerprint, idempotency_key, status)
  VALUES (r.id, v_event, v_box, r.attention_generation, 'buyer', 'email', 0, 'k1', 'v1:k1:x', repeat('a', 64), 't5022-link:' || r.id || ':' || r.attention_generation, 'queued');
END $f$;
CREATE FUNCTION public.t50_end(p_k text, p_now timestamptz DEFAULT now()) RETURNS boolean LANGUAGE sql AS $f$
  SELECT public.issue_5022_refund_attention_end(r.id, r.attention_generation, p_now) FROM public.t50_ref(p_k) r $f$;
CREATE FUNCTION public.t50_open(p_k text, p_gen integer, p_now timestamptz DEFAULT now()) RETURNS boolean LANGUAGE sql AS $f$
  SELECT public.authorize_source_refund_attention(public.t50_id(p_k || '_ref'), NULL, public.t50_hash(p_k || p_gen), p_now) IS NOT NULL $f$;
CREATE FUNCTION public.t50_give(p_k text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_give_back(public.t50_id(p_k || '_pay'), 'cash', public.t50_id('owner2'), NULL, gen_random_uuid(), NULL, public.t50_seen(public.t50_id(p_k || '_pay'))) $f$;
CREATE FUNCTION public.t50_is(p_k text) RETURNS text LANGUAGE sql AS $f$ SELECT public.issue_5022_till_refund_status(public.t50_id(p_k || '_ref')) $f$;
CREATE FUNCTION public.t50_alerts(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT count(*) FILTER (WHERE category_key = 'business.refund_stuck' AND payload->>'saleId' = public.t50_id(p_k)::text) || '/' ||
    count(*) FILTER (WHERE category_key = 'buyer_till_refund_failed' AND payload->>'till_payment_id' = public.t50_id(p_k || '_pay')::text) FROM public.notification_outbox $f$;

-- 1. While the link is good.
SELECT public.t50_waits('w1');
SELECT public.t50_eq(public.t50_is('w1') || public.t50_open('w1', 1), 'senttrue', 'W1 sent, and the link opens');
SELECT public.t50_eq(public.t50_end('w1', now() + interval '71 hours'), false, 'W1 it does not end before its link');
SELECT public.t50_raises('SELECT public.t50_give(''w1'')', 'till_refund_not_failed', 'W1 it cannot be given back another way yet');
SELECT public.t50_eq(public.t50_fresh('w1') - 'source_refund_event_id' @> '{"ignored":true,"link_due":false,"attention_generation":1}', true, 'W2 the same news again');
SELECT public.t50_eq(public.t50_open('w1', 1), true, 'W2 leaves the link as it was');

-- 2. The link is over: failed, told, and closed for good.
SELECT public.t50_eq(public.t50_end('w1', now() + interval '73 hours'), true, 'W3 it ends once the link is over');
SELECT public.t50_eq(public.t50_is('w1') || ' ' || public.t50_alerts('w1') || ' ' || (SELECT ops_status || ' ' || last_error_code FROM public.t50_ref('w1')), 'failed 1/1 needs_review attention_expired', 'W3 failed, told once, and in Admin');
SELECT public.t50_eq(public.t50_open('w1', 1), false, 'W3 the old link is closed');
SELECT public.t50_eq(public.claim_source_refund_attention_submission(public.t50_id('w1_ref'), 1, 'attention_token_guest', now())->>'claimed', 'false', 'W3 and nothing can be sent in with it');
SELECT public.t50_eq(public.t50_end('w1', now() + interval '80 hours'), false, 'W3 it ends once');
SELECT public.t50_eq(public.t50_fresh('w1')->>'ignored', 'true', 'W3 the provider still waiting does not open it again');

-- 3. Trying the card again: the same provider refund, a new link.
SELECT public.issue_5022_till_refund_retry(public.t50_id('w1_pay'), public.t50_id('owner2'), NULL, gen_random_uuid(), '[]', public.t50_seen(public.t50_id('w1_pay')), 5000);
SELECT public.t50_eq((SELECT buyer_state || active_buyer_attempt_no || provider_refund_id FROM public.t50_ref('w1')), 'queued1pr_w1', 'W4 no second refund is asked for');
SELECT public.t50_fresh('w1');
SELECT public.t50_link('w1');
SELECT public.t50_eq(public.t50_is('w1') || (SELECT attention_generation FROM public.t50_ref('w1')) || public.t50_open('w1', 2) || public.t50_open('w1', 1), 'sent2truefalse', 'W4 only the new link opens');
SELECT public.t50_eq(public.t50_end('w1', now() + interval '73 hours'), true, 'W5 nor is the new one used');
SELECT public.t50_eq(public.t50_alerts('w1'), '2/2', 'W5 told again, as the guest had been sent a new link');
SELECT public.t50_give('w1');
SELECT public.t50_eq(public.t50_is('w1') || ' ' || (SELECT ops_status FROM public.t50_ref('w1')), 'returned resolved', 'W6 given back, and off Admin''s list by itself');
SELECT public.t50_eq(public.t50_open('w1', 2), false, 'W6 the link stays closed');
SELECT public.t50_eq((SELECT ops_status FROM public.t50_ref('w1')), 'resolved', 'W6 and opening it does not bring the refund back to Admin');
SELECT public.t50_said('w1', 'processed', 'buyer_refund', NULL, 'provider_status_confirmed', 1, 'pr_w1');
SELECT public.t50_eq((SELECT ops_status FROM public.t50_ref('w1')), 'needs_review', 'W6 paid by the provider as well: a person looks');

-- 4. Details against the end of the link.
SELECT public.t50_waits('w2');
SELECT public.t50_eq(public.claim_source_refund_attention_submission(public.t50_id('w2_ref'), 1, 'attention_token_guest', now() + interval '71 hours 59 minutes 50 seconds')->>'claimed', 'true', 'W7 details sent in ten seconds before the end');
SELECT public.t50_eq(public.t50_end('w2', now() + interval '72 hours 5 seconds'), false, 'W7 it does not end under them');
SELECT public.cleanup_expired_source_refund_attention(now() + interval '72 hours 5 seconds', 500);
SELECT public.t50_eq((SELECT attention_submission_claim_id IS NOT NULL AND ops_status = 'none' FROM public.t50_ref('w2')), true, 'W7 nor does the clean-up forget them');
SELECT public.t50_open('w2', 1, now() + interval '72 hours 5 seconds');
SELECT public.t50_eq((SELECT attention_submission_claim_id IS NOT NULL FROM public.t50_ref('w2')), true, 'W7 nor the link opened once more');
SELECT public.t50_raises('SELECT public.t50_give(''w2'')', 'till_refund_not_failed', 'W7 and it cannot be given back');
SELECT public.t50_eq(public.t50_end('w2', now() + interval '72 hours 6 minutes'), false, 'W7 nor just after, when the answer was lost');
SELECT public.t50_said('w2', 'provider_pending', 'buyer_refund', NULL, NULL, NULL, 'pr_w2');
SELECT public.t50_eq(public.t50_end('w2', now() + interval '90 hours'), false, 'W8 the details were accepted: it is on its way');
SELECT public.t50_eq(public.t50_is('w2'), 'sent', 'W8 and stays sent');
SELECT public.t50_waits('w3');
SELECT public.claim_source_refund_attention_submission(public.t50_id('w3_ref'), 1, 'attention_token_guest', now() + interval '71 hours 59 minutes');
SELECT public.t50_eq(public.t50_end('w3', now() + interval '72 hours 7 minutes'), true, 'W9 an unanswered hand-in that led nowhere ends as well');
SELECT public.t50_eq(public.issue_5022_refund_attention_end(public.t50_id('w3_ref'), 0, now() + interval '99 hours'), false, 'W9 only the link the provider was asked about');

-- 5. No link could be sent.
SELECT public.t50_waits('w4', false);
SELECT public.t50_eq((public.t50_fresh('w4')->>'link_due')::boolean, true, 'W10 the worker is told that a link is due');
SELECT public.t50_eq(public.t50_end('w4', now() + interval '10 minutes'), false, 'W10 it has a few minutes to send it');
SELECT public.t50_eq(public.t50_end('w4', now() + interval '16 minutes'), true, 'W10 then there is nobody to wait for');
SELECT public.t50_eq((SELECT last_error_code FROM public.t50_ref('w4')), 'attention_unreachable', 'W10 and it says why');
SELECT public.t50_waits('w5');
UPDATE public.source_refund_notification_deliveries SET status = 'failed_terminal' WHERE refund_id = public.t50_id('w5_ref');
SELECT public.t50_eq(public.t50_end('w5', now() + interval '16 minutes'), true, 'W11 a link that never arrived');

-- 6. The details were wrong, and the provider asks again: a new link.
SELECT public.t50_waits('w6');
SELECT public.record_source_refund_provider_event(public.t50_id('w6_ref'), 'buyer_refund', 1, 't5022:w6-in', 'paystack_customer_details_submitted', 'w6-in', 'needs_attention', 500000, 'pr_w6', 'paystack_customer_details_accepted');
SELECT public.t50_eq((SELECT attention_generation || ' ' || (attention_token_hash IS NULL) FROM public.t50_ref('w6')), '2 true', 'W12 asked again: a new link is due');

-- 7. What still needs a person stays on Admin's list.
SELECT public.t50_card('r1');
SELECT public.t50_refund('r1');
SELECT public.issue_3645_flag_source_refund_stopped(public.t50_id('r1_ref'), 'stripe_refund_refused');
SELECT public.t50_said('r1', 'failed_terminal');
SELECT public.t50_eq((SELECT ops_status FROM public.t50_ref('r1')), 'needs_review', 'W13 failed: on the list');
SELECT public.issue_5022_till_refund_retry(public.t50_id('r1_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', public.t50_seen(public.t50_id('r1_pay')), 5000);
SELECT public.t50_said('r1', 'processed');
SELECT public.t50_eq((SELECT ops_status FROM public.t50_ref('r1')), 'resolved', 'W13 paid by the next try: off it');
SELECT public.t50_card('r2');
SELECT public.t50_refund('r2');
SELECT public.t50_said('r2', 'processed');
SELECT public.issue_3645_flag_source_refund_stopped(public.t50_id('r2_ref'), 'application_fee_refund_refused');
SELECT public.t50_said('r2', 'failed_terminal', 'application_fee_reversal');
SELECT public.t50_eq((SELECT ops_status FROM public.t50_ref('r2')), 'needs_review', 'W14 Mingla''s fee is stuck: it stays');
SELECT public.t50_requeue(public.t50_id('r2_ref'), 'Admin tried it again');
SELECT public.t50_said('r2', 'processed', 'application_fee_reversal');
SELECT public.t50_eq((SELECT ops_status FROM public.t50_ref('r2')), 'resolved', 'W14 until it is given back');
SELECT public.t50_card('r3');
SELECT public.t50_refund('r3');
SELECT public.t50_said('r3', 'failed_terminal');
UPDATE public.source_refunds SET ops_status = 'needs_review', ops_note = 'Refund failed after 900 was already taken from the venue''s payouts.' WHERE id = public.t50_id('r3_ref');
SELECT public.issue_5022_till_refund_retry(public.t50_id('r3_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', public.t50_seen(public.t50_id('r3_pay')), 5000);
SELECT public.t50_said('r3', 'processed');
SELECT public.t50_eq((SELECT ops_status || (ops_note LIKE 'Refund failed after 900%') FROM public.t50_ref('r3')), 'needs_reviewtrue', 'W15 money already taken from a payout still needs a person');
SELECT public.t50_eq((SELECT string_agg(DISTINCT p.proname || ':' || r.rolname, ' ') FROM pg_proc p CROSS JOIN pg_roles r
  WHERE p.proname IN ('issue_5022_refund_attention_end', 'issue_5022_refund_review_done', 'issue_5022_refund_requeue')
    AND r.rolname IN ('anon', 'authenticated', 'service_role') AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')), 'issue_5022_refund_attention_end:service_role', 'W16 only the server may ask');
ROLLBACK;
