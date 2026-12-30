-- #5022: a venue order refund gives back this refund's share of Mingla's whole
-- fee (issue_5022_order_refund_fee), whichever of the three makers wrote it.
-- MINGLA-INVARIANT: I-5022-REFUND-WHOLE-FEE | issue #5022 | A venue order refund records the whole fee on the charge and gives back its share; part refunds that empty the charge give back exactly the whole fee, never more
-- MINGLA-INVARIANT: I-5022-FEE-GOES-BACK-ONCE | issue #5022 | Mingla's fee goes back once for each part of a venue order that Mingla refunds, and never more than was charged. A refund that arrived and came back leaves its share with the venue: a refund that takes its place asks only for the rest, and only once Stripe says the same amount went back (issue_5022_order_fee_returned)
-- MINGLA-INVARIANT: I-5022-FEE-ANSWER-IS-FOUND | issue #5022 | A share of Mingla's fee that Stripe returned is written down even when its refund came back first and the answer was lost: the sweep looks again until a look began when no request could still be under way, and after a day without an answer a person looks
-- MINGLA-INVARIANT: I-5022-FEE-REVIEW-IS-NOT-THE-GUESTS | issue #5022 | Settling a question about Mingla's fee never changes what the guest is owed, never closes the guest's refund and never takes away a way to pay it. "Given back another way" is an act of its own, refused while the fee question is open
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
CREATE FUNCTION public.t50_fee(p_refund uuid, p_amount integer, p_fee integer, p_reference text, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r public.source_refunds%ROWTYPE;
BEGIN
  SELECT * INTO STRICT r FROM public.source_refunds WHERE id = p_refund;
  PERFORM public.t50_eq(r.original_application_fee_cents, 19, p_label || ': the whole fee on the charge, as the provider has it');
  PERFORM public.t50_eq(array[r.buyer_refund_requested_cents, r.fee_reversal_required_cents, r.platform_fee_absorption_cents, r.organizer_refund_liability_cents],
    array[p_amount, p_fee, p_fee, p_amount - p_fee], p_label || ': the guest''s money, and who gives what back');
  PERFORM public.t50_eq((SELECT jsonb_object_agg(a.allocation_type, a.amount_cents) FROM public.source_refund_ledger_allocations a WHERE a.refund_id = r.id),
    jsonb_strip_nulls(jsonb_build_object('buyer_refund', p_amount, 'organizer_refund_liability', nullif(p_amount - p_fee, 0), 'platform_application_fee_reversal', nullif(p_fee, 0))),
    p_label || ': the money book says the same');
  PERFORM public.t50_eq(r.provider_payment_reference, p_reference, p_label || ': the payment as the provider reports it');
END $f$;

-- 1. The Till's card refund.
SELECT public.t50_card('whole');
SELECT public.t50_refund('whole');
SELECT public.t50_fee(public.t50_id('whole_ref'), 900, 19, 'pi_t5022_' || public.t50_id('whole_car'), 'F1 the whole payment');
SELECT public.t50_card('part');
SELECT public.t50_refund('part', 300);
SELECT public.t50_fee(public.t50_id('part_ref'), 300, 6, 'pi_t5022_' || public.t50_id('part_car'), 'F2 a third of it');
SELECT public.t50_card('naira', NULL, 50, 0, true);
SELECT public.t50_refund('naira');
SELECT public.t50_eq(array[(r).original_application_fee_cents, (r).fee_reversal_required_cents], array[10000, 10000], 'F3 the same on Paystack'),
  public.t50_eq((r).provider_payment_reference, (SELECT paystack_reference FROM public.venue_orders WHERE id = public.t50_id('naira_car')), 'F3 by its Paystack reference')
FROM (SELECT public.t50_ref('naira') r) x;

-- 2. Line refunds of a paid order, and then the rest of it. 19 does not divide
-- by three: 6, 7, and the 6 that are left.
CREATE FUNCTION public.t50_paid_order(p_k text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := public.t50_order(p_k, '[{"item":"bread","qty":1}]');
BEGIN
  UPDATE public.venue_orders SET service_fee_bps = 50, platform_service_fee_cents = 5 WHERE id = v;
  PERFORM public.t50_pay(v);
  RETURN v;
END $f$;
SELECT public.t50_paid_order('lines');
CREATE FUNCTION public.t50_part(p_k text, p_amount integer) RETURNS uuid LANGUAGE sql AS $f$
  SELECT (public.issue_4490_venue_order_mint_partial_refund(public.t50_id(p_k), p_amount, public.t50_id('owner'), 'Sold out', gen_random_uuid()::text)->>'refundId')::uuid $f$;
SELECT public.t50_fee(public.t50_part('lines', 300), 300, 6, 'pi_t5022_' || public.t50_id('lines'), 'F4 the first line');
SELECT public.t50_fee(public.t50_part('lines', 300), 300, 7, 'pi_t5022_' || public.t50_id('lines'), 'F5 the second');
SELECT public.t50_settle(id) FROM public.source_refunds WHERE source_id = public.t50_id('lines');
SELECT public.t50_fee((public.pg_venue_order_mint_refund(public.t50_id('lines'), 'venue_order_venue_approved', 'brand_staff', public.t50_id('owner'), 'Closed early')->>'refundId')::uuid,
  300, 6, 'pi_t5022_' || public.t50_id('lines'), 'F6 the rest of the order');
SELECT public.t50_eq((SELECT sum(fee_reversal_required_cents)::int FROM public.source_refunds WHERE source_id = public.t50_id('lines')), 19, 'F7 together: the whole fee, not a cent more');

-- 3. A stopped refund gave nothing back, so the next one still can; and tried
-- again beside it, both together stay inside the fee.
SELECT public.t50_paid_order('stopped');
SELECT public.t50_fee(public.t50_part('stopped', 450), 450, 10, 'pi_t5022_' || public.t50_id('stopped'), 'F8 half');
UPDATE public.source_refunds SET buyer_state = 'failed_terminal', financial_state = 'failed_terminal' WHERE source_id = public.t50_id('stopped');
SELECT public.t50_fee(public.t50_part('stopped', 450), 450, 9, 'pi_t5022_' || public.t50_id('stopped'), 'F9 the other half');
UPDATE public.source_refunds SET buyer_state = 'failed_terminal', financial_state = 'failed_terminal' WHERE source_id = public.t50_id('stopped');
SELECT public.t50_fee((public.pg_venue_order_mint_refund(public.t50_id('stopped'), 'venue_order_venue_approved', 'brand_staff', public.t50_id('owner'), 'Closed early')->>'refundId')::uuid,
  900, 19, 'pi_t5022_' || public.t50_id('stopped'), 'F10 all of it, when neither half went');

-- 4. A payment that came too late, as before: all of it.
SELECT public.t50_paid_order('late');
SELECT public.t50_fee((public.pg_venue_order_mint_refund(public.t50_id('late'), 'late_payment_no_value', 'system', NULL, NULL)->>'refundId')::uuid,
  900, 19, 'pi_t5022_' || public.t50_id('late'), 'F11 a late payment');
SELECT public.t50_eq(array[has_function_privilege('anon', f, 'EXECUTE'), has_function_privilege('authenticated', f, 'EXECUTE'), has_function_privilege('service_role', f, 'EXECUTE')],
  array[false, false, false], 'F12 nobody calls the share on its own') FROM (SELECT 'public.issue_5022_order_refund_fee(uuid, bigint, bigint)'::text f) x;

-- 5. A refund arrives, Mingla's share goes back, and then the bank sends the
-- guest's money back. The venue still has that share: the refund that takes its
-- place asks only for the rest (I-5022-FEE-GOES-BACK-ONCE).
-- Every share that the provider was asked for, and the fee on the charge.
CREATE FUNCTION public.t50_back(p_order uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(fee_reversal_required_cents || CASE WHEN application_fee_already_reversed_cents > 0 THEN '(+' || application_fee_already_reversed_cents || ')' ELSE '' END, ' ' ORDER BY requested_at, refund_kind) || ' = '
    || sum(fee_reversal_required_cents) FILTER (WHERE buyer_state <> 'failed_terminal' OR fee_state = 'processed') FROM public.source_refunds WHERE source_id = p_order $f$;
CREATE FUNCTION public.t50_arrives(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_said(p_k, 'processed');
  IF (public.t50_ref(p_k)).fee_state = 'queued' THEN PERFORM public.t50_said(p_k, 'processed', 'application_fee_reversal'); END IF;
END $f$;
CREATE FUNCTION public.t50_comes_back(p_k text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.t50_said(p_k, 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed') $f$;
CREATE FUNCTION public.t50_some(p_k text, p_as text, p_amount integer) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO t50_ids SELECT p_as || '_ref', public.t50_part(p_k, p_amount) $f$;
CREATE FUNCTION public.t50_all(p_k text, p_as text, p_kind text DEFAULT 'venue_order_venue_approved') RETURNS void LANGUAGE sql AS $f$
  INSERT INTO t50_ids SELECT p_as || '_ref', (public.pg_venue_order_mint_refund(public.t50_id(p_k), p_kind, 'brand_staff', public.t50_id('owner'), 'Closed early')->>'refundId')::uuid;
  UPDATE public.source_refunds SET requested_at = clock_timestamp() WHERE id = public.t50_id(p_as || '_ref') $f$;
CREATE FUNCTION public.t50_check(p_k text) RETURNS text LANGUAGE sql AS $f$ SELECT CASE WHEN r->>'late' = 'true' THEN 'late' ELSE (SELECT COALESCE(sum((x.value->>'minor')::int), 0)::text FROM jsonb_each(r->'shares') x WHERE x.value->>'done' = 'true') END
  FROM public.issue_5022_order_fee_returned(public.t50_id(p_k || '_ref')) r WHERE r IS NOT NULL $f$;

SELECT public.t50_paid_order('bounce');
SELECT public.t50_some('bounce', 'bounce1', 300); SELECT public.t50_arrives('bounce1'); SELECT public.t50_comes_back('bounce1');
SELECT public.t50_all('bounce', 'bounce2');
SELECT public.t50_eq(public.t50_back(public.t50_id('bounce')), '6 13(+6) = 19', 'F13 an item came back, then the whole order: 6 is there, 13 is asked, 19 in all');
SELECT public.t50_eq(public.t50_check('bounce2'), '6', 'F13 and only if Stripe says that 6 went back');
SELECT public.t50_eq((SELECT array[organizer_refund_liability_cents, platform_fee_absorption_cents] FROM public.source_refunds WHERE id = public.t50_id('bounce2_ref')), array[887, 13], 'F13 the money book says the same');
SELECT public.t50_arrives('bounce2'); SELECT public.t50_comes_back('bounce2');
SELECT public.t50_all('bounce', 'bounce3', 'venue_order_guest_cancel');
SELECT public.t50_eq(public.t50_back(public.t50_id('bounce')), '6 13(+6) 0(+19) = 19', 'F13 that came back too: the whole fee is there, nothing is asked');
SELECT public.t50_eq((SELECT fee_state FROM public.source_refunds WHERE id = public.t50_id('bounce3_ref')) || public.t50_check('bounce3'), 'not_required19', 'F13 and Stripe has to say so');

SELECT public.t50_paid_order('plain');
SELECT public.t50_some('plain', 'plain1', 300); SELECT public.t50_said('plain1', 'failed_terminal');
SELECT public.t50_all('plain', 'plain2');
SELECT public.t50_eq(public.t50_back(public.t50_id('plain')) || COALESCE(public.t50_check('plain2'), ' nothing to ask'), '6 19 = 19 nothing to ask', 'F14 a refund that never arrived gave no fee back: the whole fee');

-- Only what cannot be sent again is counted: another item's refund leaves the
-- one that came back as it was, and that one asks for no fee when it goes again.
SELECT public.t50_paid_order('beside');
SELECT public.t50_some('beside', 'beside1', 300); SELECT public.t50_arrives('beside1'); SELECT public.t50_comes_back('beside1');
SELECT public.t50_some('beside', 'beside2', 450); SELECT public.t50_arrives('beside2');
SELECT public.t50_eq(public.t50_back(public.t50_id('beside')), '6 10 = 16', 'F15 another item: its own share');
SELECT public.issue_5022_order_refund_retry(public.t50_id('beside'), public.t50_id('owner'), gen_random_uuid(), '[]', 300, 5000);
SELECT public.t50_said('beside1', 'processed');
SELECT public.t50_eq(public.t50_back(public.t50_id('beside')) || (public.t50_ref('beside1')).fee_state, '6 10 = 16processed', 'F15 the first is sent again, and asks for nothing');

-- Part of it went back from the dashboard: the rest is a refund of its own.
SELECT public.t50_paid_order('rest');
SELECT public.t50_some('rest', 'rest1', 600); SELECT public.t50_arrives('rest1'); SELECT public.t50_comes_back('rest1');
SELECT public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, o.stripe_account_id, 're_rest', 200, 'USD', false, clock_timestamp(), true) FROM public.venue_orders o WHERE o.id = public.t50_id('rest');
SELECT public.issue_5022_order_refund_retry(public.t50_id('rest'), public.t50_id('owner'), gen_random_uuid(), '[]', 400, 5000);
SELECT public.t50_eq((SELECT sum(fee_reversal_required_cents)::int FROM public.source_refunds WHERE source_id = public.t50_id('rest')), 13, 'F16 $4 of $6 is sent again: no second fee');

-- At the Till too, and what the venue has is used once.
SELECT public.t50_card('tb'); SELECT public.t50_refund('tb', 400); SELECT public.t50_arrives('tb'); SELECT public.t50_comes_back('tb');
SELECT public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, o.stripe_account_id, 're_tb', 100, 'USD', false, clock_timestamp(), true) FROM public.venue_orders o WHERE o.id = public.t50_id('tb_car');
SELECT public.issue_5022_till_refund_give_back(public.t50_id('tb_pay'), 'cash', public.t50_id('owner'), NULL, gen_random_uuid(), '[]', 300);
SELECT public.t50_eq(public.t50_back(public.t50_id('tb_car')) || ' ' || (public.t50_ref('tb')).financial_state, '8 0(+8) = 8 failed_terminal', 'F17 the Till''s rest, given back another way: no second fee');
SELECT public.t50_eq(public.issue_5022_order_fee_spare(public.t50_id('tb_car'), 0), 0::bigint, 'F17 used once');

-- A share that was asked for, and whose answer never came: nobody knows, so a person looks.
SELECT public.t50_paid_order('lost');
SELECT public.t50_some('lost', 'lost1', 300); SELECT public.t50_said('lost1', 'processed');
SELECT public.ensure_source_refund_attempt(public.t50_id('lost1_ref'), 'application_fee_reversal');
SELECT public.t50_comes_back('lost1');
SELECT public.t50_ok((SELECT provider_check_due_at BETWEEN clock_timestamp() + interval '1 minute' AND clock_timestamp() + interval '2 minutes' FROM public.source_refunds WHERE id = public.t50_id('lost1_ref')), 'F18 the sweep asks Stripe what became of it, once no request can be under way');
UPDATE public.source_refunds SET requested_at = clock_timestamp() WHERE id = public.t50_id('lost1_ref');
SELECT public.t50_all('lost', 'lost2');
SELECT public.t50_eq(public.t50_check('lost2'), '0', 'F18 Mingla has nothing written down, and Stripe is asked whether that is so');
SELECT public.set_source_refund_stripe_fee_identity(r.id, 'fee_lost', r.provider_account_reference, r.original_application_fee_cents) FROM public.source_refunds r WHERE r.id = public.t50_id('lost1_ref');
SELECT public.t50_said('lost1', 'processed', 'application_fee_reversal', NULL, NULL, 1);
UPDATE public.source_refund_attempts SET terminal_observed_at = clock_timestamp() WHERE refund_id = public.t50_id('lost1_ref') AND leg_type = 'application_fee_reversal';
SELECT public.t50_eq(public.t50_check('lost2'), 'late', 'F18 it came after the next one was made: nobody guesses');

-- It was paid, and came back while the request for its share may still be under
-- way (I-5022-FEE-ANSWER-IS-FOUND). The sweep looks at once, and again when no
-- request can be: hearing again that it failed does not put that off.
CREATE FUNCTION public.t50_due(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN r.provider_check_due_at IS NULL THEN 'no' WHEN r.provider_check_due_at <= clock_timestamp() THEN 'now'
    ELSE 'in ' || round(extract(epoch FROM r.provider_check_due_at - clock_timestamp()) / 60) END || ' ' || r.fee_state || ' ' || r.ops_status
  FROM public.source_refunds r WHERE r.id = public.t50_id(p_k || '_ref') $f$;
-- The refund came back that long ago, and the sweep looks now. True: Stripe answered, false: it did not.
CREATE FUNCTION public.t50_look(p_k text, p_ago interval, p_answer boolean) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE d timestamptz; v uuid := public.t50_id(p_k || '_ref'); s text := '';
BEGIN
  ALTER TABLE public.source_refund_events DISABLE TRIGGER USER; -- this test moves the clock
  UPDATE public.source_refund_events SET created_at = clock_timestamp() - p_ago WHERE refund_id = v AND leg_type = 'buyer_refund' AND to_state = 'failed_terminal' AND from_state <> 'failed_terminal';
  ALTER TABLE public.source_refund_events ENABLE TRIGGER USER;
  UPDATE public.source_refunds SET provider_check_due_at = now() WHERE id = v;
  SELECT c.provider_check_due_at INTO STRICT d FROM public.issue_5022_refund_checks_claim(100) c WHERE c.id = v;
  IF p_answer THEN
    PERFORM public.record_source_refund_provider_event(v, 'buyer_refund', 1, 'check:' || v || ':' || d, 'sweep_reconciliation', 're_look', 'failed_terminal', 0, NULL, 'provider_status_confirmed');
    PERFORM public.issue_5022_refund_checked(v, d);
  ELSE
    s := public.issue_5022_refund_fee_unanswered(v, d) || ' ';
  END IF;
  RETURN s || public.t50_due(p_k);
END $f$;
SELECT public.t50_paid_order('under');
SELECT public.t50_some('under', 'under1', 300); SELECT public.t50_said('under1', 'processed');
SELECT public.ensure_source_refund_attempt(public.t50_id('under1_ref'), 'application_fee_reversal');
-- As a webhook does it: the news asks to be confirmed, and then it is.
SELECT public.t50_said('under1', 'failed_terminal'); SELECT public.t50_comes_back('under1');
SELECT public.t50_eq(public.t50_due('under1'), 'now queued needs_review', 'F23 paid, and it came back: the sweep looks at once');
SELECT public.t50_eq(public.t50_look('under1', '0', true), 'in 10 queued needs_review', 'F23 nothing at Stripe yet: it looks again once no request can be under way');
SELECT public.t50_eq(public.t50_look('under1', '9 minutes', true), 'in 1 queued needs_review', 'F23 a look that began before then does not end it, and hearing again that it failed does not put it off');
SELECT public.t50_eq(public.t50_look('under1', '9 minutes', false), 'false in 30 queued needs_review', 'F23 no answer: again in half an hour');
SELECT public.t50_eq(public.t50_look('under1', '11 minutes', true), 'no queued needs_review', 'F23 nothing there after that: it is certain, and the looking ends');
-- Its answer is found by a later look.
SELECT public.t50_paid_order('under2');
SELECT public.t50_some('under2', 'under3', 300); SELECT public.t50_said('under3', 'processed'); SELECT public.t50_comes_back('under3');
SELECT public.t50_eq(public.t50_look('under3', '1 minute', true), 'in 9 queued needs_review', 'F23 the request may even start after that');
SELECT public.ensure_source_refund_attempt(public.t50_id('under3_ref'), 'application_fee_reversal'); SELECT public.t50_said('under3', 'processed', 'application_fee_reversal');
SELECT public.t50_eq(public.t50_look('under3', '2 minutes', true), 'no processed needs_review', 'F23 written down: nothing more to look for');
-- A day without an answer: a person looks, and the order being sorted does not take it off the list.
SELECT public.t50_paid_order('mute'); SELECT public.t50_some('mute', 'mute1', 300); SELECT public.t50_said('mute1', 'processed');
SELECT public.ensure_source_refund_attempt(public.t50_id('mute1_ref'), 'application_fee_reversal'); SELECT public.t50_comes_back('mute1');
SELECT public.t50_eq(public.t50_look('mute1', '23 hours', false), 'false in 30 queued needs_review', 'F24 not yet');
-- Its own share is still to be asked for: Stripe never returns more than the fee, so not both go back whole.
SELECT public.t50_all('mute', 'mute2'); SELECT public.t50_said('mute2', 'processed'); SELECT public.ensure_source_refund_attempt(public.t50_id('mute2_ref'), 'application_fee_reversal');
SELECT public.t50_eq(public.t50_due('mute1'), 'in 30 queued resolved', 'F24 the guest has all of it: only the fee is open');
SELECT public.t50_eq(public.t50_look('mute1', '25 hours', false), 'true no queued needs_review', 'F24 a day without an answer: a person looks, and the sweep stops');
SELECT public.issue_5022_order_refund_store(public.t50_id('mute'));
SELECT public.t50_eq(public.t50_due('mute1'), 'no queued needs_review', 'F24 and it stays on the list');
SELECT public.t50_said('mute1', 'processed', 'application_fee_reversal'); SELECT public.issue_5022_order_refund_store(public.t50_id('mute'));
SELECT public.t50_eq(public.t50_due('mute1'), 'no processed resolved', 'F24 until the share is written down');
DO $$ BEGIN
  PERFORM public.t50_said('mute2', 'processed', 'application_fee_reversal');
  RAISE EXCEPTION 'T5022 FAIL: F24 more than the fee was written down as returned';
EXCEPTION WHEN check_violation THEN PERFORM public.t50_eq(SQLERRM, 'application_fee_over_returned', 'F24 and with it the other share cannot be written down whole'); END $$;

-- Every way a question about Mingla's fee opens, for a phone order and a Till
-- check, with the guest paid, owed all of it and owed a part: whatever Admin does
-- about the fee, the guest is owed the same and can still be paid
-- (I-5022-FEE-REVIEW-IS-NOT-THE-GUESTS).
CREATE FUNCTION public.t50_admin(p_ref uuid, p_action text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  IF p_action = 'retry_terminal' THEN PERFORM public.issue_5022_admin_refund_retry(p_ref, 'Looked at it', public.t50_id('owner'), 'helper@t5022.test', '[]', 5000);
  ELSE PERFORM public.admin_request_source_refund_action(p_ref, p_action, 'Looked at it', public.t50_id('owner'), 'helper@t5022.test'); END IF;
  RETURN 'done';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END $f$;
-- The question opens: k is the refund. A day without an answer, a share that differs, one that is refused, and a refund that asks for none.
CREATE FUNCTION public.t50_fee_opens(p_ref text, p_how text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid := public.t50_id(p_ref || '_ref');
BEGIN
  IF p_how = 'day' THEN PERFORM public.t50_look(p_ref, '25 hours', false);
  ELSIF p_how = 'none asked' THEN PERFORM public.t50_ok(public.issue_5022_refund_fee_compared(v, false), 'F25 a person looks');
  ELSE
    PERFORM public.issue_3645_flag_source_refund_stopped(v, 'application_fee_refund_refused');
    PERFORM public.t50_said(p_ref, 'failed_terminal', 'application_fee_reversal', NULL, CASE p_how WHEN 'differs' THEN 'application_fee_returned_differs' ELSE 'application_fee_refund_refused' END);
  END IF;
END $f$;
-- Returns the refund's id.
CREATE FUNCTION public.t50_fee_case(p_k text, p_till boolean, p_how text, p_guest text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_ref text := CASE WHEN p_till THEN p_k ELSE p_k || 'x' END; v_order uuid;
BEGIN
  IF p_till THEN
    PERFORM public.t50_card(p_k); PERFORM public.t50_refund(p_k, 600); v_order := public.t50_id(p_k || '_car');
    IF p_how = 'none asked' THEN -- the rest of one that came back
      PERFORM public.t50_arrives(p_k); PERFORM public.t50_comes_back(p_k);
      PERFORM public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, o.stripe_account_id, 're_n' || p_k, 100, 'USD', false, clock_timestamp(), true) FROM public.venue_orders o WHERE o.id = v_order;
      PERFORM public.issue_5022_till_refund_retry(public.t50_id(p_k || '_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', 500, 5000);
      UPDATE t50_ids SET v = (SELECT r.source_refund_id FROM public.venue_till_refunds r WHERE r.payment_id = public.t50_id(p_k || '_pay')) WHERE k = p_k || '_ref';
    END IF;
  ELSE
    v_order := public.t50_paid_order(p_k);
    IF p_how = 'none asked' THEN PERFORM public.t50_all(p_k, p_k || 'w'); PERFORM public.t50_arrives(p_k || 'w'); PERFORM public.t50_comes_back(p_k || 'w'); END IF;
    PERFORM public.t50_some(p_k, v_ref, 600);
    UPDATE public.source_refunds SET requested_at = clock_timestamp() WHERE id = public.t50_id(v_ref || '_ref');
  END IF;
  PERFORM public.t50_said(v_ref, 'processed');
  IF p_how <> 'none asked' THEN PERFORM public.ensure_source_refund_attempt(public.t50_id(v_ref || '_ref'), 'application_fee_reversal'); END IF;
  IF p_how <> 'day' THEN PERFORM public.t50_fee_opens(v_ref, p_how); END IF;
  IF p_guest <> 'paid' OR p_how = 'day' THEN PERFORM public.t50_comes_back(v_ref); END IF;
  IF p_guest = 'part' THEN
    PERFORM public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, o.stripe_account_id, 're_p' || p_k, 100, 'USD', false, clock_timestamp(), true) FROM public.venue_orders o WHERE o.id = v_order;
  END IF;
  IF p_how = 'day' AND p_guest = 'paid' THEN -- another refund took its place
    PERFORM public.t50_all(p_k, p_k || 'y'); PERFORM public.t50_said(p_k || 'y', 'processed');
  END IF;
  IF p_how = 'day' THEN PERFORM public.t50_fee_opens(v_ref, p_how); END IF;
  RETURN public.t50_id(v_ref || '_ref');
END $f$;
CREATE FUNCTION public.t50_guest_is_owed(p_ref uuid) RETURNS bigint LANGUAGE sql AS $f$
  SELECT CASE WHEN public.issue_5022_is_till_refund_kind(r.refund_kind) THEN COALESCE((public.issue_5022_till_refund_still(r.id)).p_minor, 0) ELSE o.refund_failed_minor END
  FROM public.source_refunds r JOIN public.venue_orders o ON o.id = r.source_id WHERE r.id = p_ref $f$;
CREATE FUNCTION public.t50_fee_says(p_ref uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN public.issue_5022_refund_fee_question(r) THEN 'fee open ' ELSE 'fee closed ' END || r.ops_status FROM public.source_refunds r WHERE r.id = p_ref $f$;
CREATE FUNCTION public.t50_fee_matrix() RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE till boolean; how text; guest text; act text; k text; v uuid; v_owed bigint; r public.source_refunds%ROWTYPE; v_open boolean; v_can boolean; l text; n integer := 0;
BEGIN
  FOREACH till IN ARRAY array[false, true] LOOP FOREACH how IN ARRAY array['day', 'differs', 'refused', 'none asked'] LOOP
  FOREACH guest IN ARRAY array['paid', 'owed', 'part'] LOOP FOREACH act IN ARRAY array['settle_fee', 'resolve_ops', 'escalate', 'reconcile_provider', 'retry_terminal'] LOOP
    CONTINUE WHEN till AND (how = 'day' AND guest = 'paid' OR how = 'none asked'); -- given back at the Till, its fee is asked for again; and no card refund follows one that came back
    n := n + 1; k := 'mx' || n; l := format('F25 %s, %s, guest %s, %s: ', CASE WHEN till THEN 'Till' ELSE 'order' END, how, guest, act);
    v := public.t50_fee_case(k, till, how, guest); v_owed := public.t50_guest_is_owed(v);
    SELECT * INTO r FROM public.source_refunds WHERE id = v;
    v_open := r.buyer_state = 'failed_terminal' AND v_owed > 0; v_can := public.issue_5022_refund_retryable(r);
    IF how <> 'none asked' THEN PERFORM public.t50_eq(v_owed, CASE guest WHEN 'paid' THEN 0 WHEN 'owed' THEN 600 ELSE 500 END::bigint, l || 'owed before'); END IF;
    PERFORM public.t50_eq(public.t50_fee_says(v), 'fee open needs_review', l || 'the question is open');
    IF act = 'retry_terminal' THEN
      -- What there was to send goes on its way; the question goes with it when its share is asked for again.
      PERFORM public.t50_admin(v, act); SELECT * INTO r FROM public.source_refunds WHERE id = v;
      PERFORM public.t50_ok(public.t50_guest_is_owed(v) = CASE WHEN r.buyer_state = 'queued' THEN v_owed - 600 + CASE WHEN how = 'none asked' AND till THEN 100 ELSE 0 END ELSE v_owed END, l || 'owed less what was sent');
      CONTINUE;
    END IF;
    PERFORM public.t50_eq(public.t50_admin(v, act), CASE WHEN act = 'resolve_ops' AND r.buyer_state = 'failed_terminal' AND guest <> 'paid' THEN 'fee_question_open' ELSE 'done' END, l || 'answer');
    PERFORM public.t50_eq(public.t50_guest_is_owed(v), v_owed, l || 'the guest is owed the same');
    IF act <> 'settle_fee' AND r.buyer_state = 'failed_terminal' AND guest <> 'paid' OR act IN ('escalate', 'reconcile_provider') THEN
      PERFORM public.t50_eq(public.t50_fee_says(v), CASE act WHEN 'escalate' THEN 'fee open escalated' ELSE 'fee open needs_review' END, l || 'still to settle');
      PERFORM public.t50_eq(public.t50_admin(v, 'settle_fee'), 'done', l || 'then settled');
    END IF;
    PERFORM public.t50_eq(public.t50_fee_says(v), CASE WHEN v_open THEN 'fee closed needs_review' ELSE 'fee closed resolved' END, l || 'only the fee is settled');
    PERFORM public.t50_eq(public.t50_admin(v, 'settle_fee') || public.t50_guest_is_owed(v), 'done' || v_owed, l || 'pressed again, nothing more');
    SELECT * INTO r FROM public.source_refunds WHERE id = v;
    PERFORM public.t50_eq(public.issue_5022_refund_retryable(r), v_can, l || 'Admin can send it as before');
    CONTINUE WHEN NOT v_open;
    IF act = 'reconcile_provider' AND NOT till THEN -- given back another way is still there, on its own
      PERFORM public.t50_admin(v, 'resolve_ops'); SELECT * INTO r FROM public.source_refunds WHERE id = v;
      PERFORM public.t50_eq(public.t50_guest_is_owed(v) || r.ops_status, CASE WHEN how = 'none asked' THEN 300 - CASE guest WHEN 'part' THEN 100 ELSE 0 END ELSE 0 END || 'resolved', l || 'and the guest''s refund, by itself');
    ELSIF till THEN
      PERFORM public.t50_ok((public.issue_5022_till_refund_retry(public.t50_id(k || '_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', v_owed, 5000)->>'cardClosed')::boolean, l || 'the card is closed');
      PERFORM public.issue_5022_till_refund_give_back(public.t50_id(k || '_pay'), 'cash', public.t50_id('owner'), NULL, gen_random_uuid(), '[]', v_owed);
      PERFORM public.t50_eq(public.t50_guest_is_owed(v), 0::bigint, l || 'the Till gives it back another way');
    ELSE
      PERFORM public.t50_ok((public.issue_5022_order_refund_retry(public.t50_id(k), public.t50_id('owner'), gen_random_uuid(), '[]', v_owed, 5000)->>'cardClosed')::boolean, l || 'the card is closed');
      PERFORM public.t50_admin(s.id, 'resolve_ops') FROM public.source_refunds s WHERE s.source_id = public.t50_id(k) AND s.buyer_state = 'failed_terminal';
      PERFORM public.t50_eq(public.t50_guest_is_owed(v), 0::bigint, l || 'Admin closes it, given back another way');
    END IF;
  END LOOP; END LOOP; END LOOP; END LOOP;
  RETURN n;
END $f$;
SELECT public.t50_eq(public.t50_fee_matrix(), 100, 'F25 all of them');

-- Admin closes it as given back another way while Stripe's answer about its share
-- is missing: that is for good, and the share is asked for by the refund worker, as at the Till.
SELECT public.t50_paid_order('before'); SELECT public.t50_some('before', 'before1', 300); SELECT public.t50_said('before1', 'processed');
SELECT public.ensure_source_refund_attempt(public.t50_id('before1_ref'), 'application_fee_reversal'); SELECT public.t50_comes_back('before1');
SELECT public.t50_eq(public.t50_admin(public.t50_id('before1_ref'), 'resolve_ops') || public.t50_guest_is_owed(public.t50_id('before1_ref')), 'done0', 'F26 given back another way');
SELECT public.t50_eq((SELECT array[r.buyer_state, r.fee_state, r.financial_state, r.ops_status, (r.settled_elsewhere_at IS NOT NULL)::text, (r.next_retry_at <= now())::text] FROM public.source_refunds r WHERE r.id = public.t50_id('before1_ref')),
  array['cancelled_no_refund_due', 'queued', 'pending', 'resolved', 'true', 'true'], 'F26 for good, with only its share of the fee left to send');
SELECT public.t50_eq((public.ensure_source_refund_attempt(public.t50_id('before1_ref'), 'application_fee_reversal')->>'attempt_no')::integer, 1, 'F26 the same request as before, so Stripe cannot return it twice');
SELECT public.t50_said('before1', 'processed', 'application_fee_reversal');
SELECT public.t50_eq((public.t50_ref('before1')).financial_state || ' ' || (public.t50_ref('before1')).ops_status || public.t50_guest_is_owed(public.t50_id('before1_ref')), 'reconciled resolved0', 'F26 it went back: over, and nothing is owed');
SELECT public.t50_admin(public.t50_id('before1_ref'), 'escalate');
SELECT public.t50_eq(public.t50_guest_is_owed(public.t50_id('before1_ref')), 0::bigint, 'F26 escalating it does not open the guest''s refund again');

-- Item 1's share is not known, so item 2's stopped. Once item 1's is known or
-- settled, item 2's is asked for again without a person; Stripe is compared first, as always.
SELECT public.t50_paid_order('sib'); SELECT public.t50_some('sib', 'sib1', 300); SELECT public.t50_said('sib1', 'processed');
SELECT public.ensure_source_refund_attempt(public.t50_id('sib1_ref'), 'application_fee_reversal'); SELECT public.t50_comes_back('sib1');
SELECT public.t50_some('sib', 'sib2', 200); SELECT public.t50_said('sib2', 'processed');
SELECT public.t50_some('sib', 'sib3', 100); SELECT public.t50_said('sib3', 'processed');
SELECT public.t50_fee_opens('sib2', 'differs'); SELECT public.t50_fee_opens('sib3', 'refused'); SELECT public.t50_look('sib1', '25 hours', false);
SAVEPOINT sib;
SELECT public.t50_eq(public.t50_admin(public.t50_id('sib1_ref'), 'settle_fee') || ' ' || public.t50_due('sib1') || ', ' || public.t50_due('sib2') || ', ' || public.t50_due('sib3'),
  'done now queued needs_review, in 60 queued resolved, in 60 failed_terminal needs_review', 'F27 settled: the sweep looks at the first again and asks for the second; a refused one waits for a person');
SELECT public.t50_eq((public.ensure_source_refund_attempt(public.t50_id('sib2_ref'), 'application_fee_reversal')->>'attempt_no')::integer, 2, 'F27 as a try of its own');
SELECT public.t50_said('sib2', 'processed', 'application_fee_reversal');
SELECT public.t50_eq(public.t50_due('sib2') || public.t50_guest_is_owed(public.t50_id('sib1_ref')), 'in 60 processed resolved300', 'F27 it went back: nothing is left to do, and the first guest refund is still owed');
ROLLBACK TO sib;
SELECT public.t50_said('sib1', 'processed', 'application_fee_reversal');
SELECT public.t50_eq(public.t50_due('sib1') || ', ' || public.t50_due('sib2'), 'no processed needs_review, in 60 queued resolved', 'F27 the same when the first one''s answer comes');
ROLLBACK TO sib;
SELECT public.t50_admin(public.t50_id('sib2_ref'), 'escalate'); SELECT public.t50_admin(public.t50_id('sib1_ref'), 'settle_fee');
SELECT public.t50_eq(public.t50_due('sib2'), 'in 60 failed_terminal escalated', 'F27 one that somebody took on is left to them');
-- One that asks for none: once it matches, its review is over.
SELECT public.t50_fee_case('zero', false, 'none asked', 'paid');
SELECT public.t50_eq(public.issue_5022_refund_fee_compared(public.t50_id('zerox_ref'), false)::text || public.issue_5022_refund_fee_compared(public.t50_id('zerox_ref'), true) || public.t50_fee_says(public.t50_id('zerox_ref')),
  'falsefalsefee closed resolved', 'F27 no second message about the same, and over when it matches');

-- A payout that had left: the venue owes the money less the whole fee, no more.
SELECT public.t50_paid_order('gone');
WITH rel AS (
  INSERT INTO public.brand_payout_releases (brand_id, occurrence_key, surface, provider, currency, anchor_end_at, releasable_at, gross_cents,
    mingla_fee_cents, net_release_cents, organiser_cash_delivered_cents, status, released_at)
  SELECT brand_id, 't5022-gone', 'venue_menu_order', 'stripe', 'usd', now() - interval '2 days', now() - interval '1 day', 900, 19, 881, 881, 'released', now()
  FROM public.venue_orders WHERE id = public.t50_id('gone') RETURNING id)
INSERT INTO public.payout_release_items (release_id, source_type, source_id, gross_cents, mingla_fee_cents, net_cents, source_finalized_at)
  SELECT id, 'venue_menu_order', public.t50_id('gone'), 900, 19, 881, now() - interval '3 days' FROM rel;
SELECT public.t50_some('gone', 'gone1', 300); SELECT public.t50_arrives('gone1'); SELECT public.t50_comes_back('gone1');
SELECT public.t50_all('gone', 'gone2'); SELECT public.t50_arrives('gone2');
SELECT public.t50_eq((SELECT sum(d.principal_cents)::int FROM public.organiser_payout_debts d JOIN public.brand_payout_releases b ON b.id = d.origin_release_id WHERE b.occurrence_key = 't5022-gone'), 881, 'F19 what a venue that was paid out owes');

-- Shares that were asked for and not answered: none waits for another
-- (I-5022-FEE-SHARES-NEVER-WAIT). Each hears which others may be there.
SELECT public.t50_paid_order('two');
SELECT public.t50_some('two', 'two1', 300); SELECT public.t50_arrives('two1'); SELECT public.t50_comes_back('two1');
SELECT public.t50_some('two', 'two2', 200); SELECT public.t50_said('two2', 'processed'); SELECT public.ensure_source_refund_attempt(public.t50_id('two2_ref'), 'application_fee_reversal');
SELECT public.t50_some('two', 'two3', 100); SELECT public.t50_said('two3', 'processed'); SELECT public.ensure_source_refund_attempt(public.t50_id('two3_ref'), 'application_fee_reversal');
SELECT public.t50_eq(public.t50_check('two2') || ' ' || public.t50_check('two3'), '6 6', 'F20 two unanswered shares of one order: both may go on');
SELECT public.t50_eq(public.issue_5022_order_fee_returned(public.t50_id('two2_ref'))->'shares'->(public.t50_id('two3_ref')::text),
  jsonb_build_object('minor', (public.t50_ref('two3')).fee_reversal_required_cents, 'done', false), 'F20 and what the other one asked for is known');
SELECT public.t50_said('two3', 'processed', 'application_fee_reversal');
SELECT public.t50_ok((public.issue_5022_order_fee_returned(public.t50_id('two2_ref'))->'shares'->(public.t50_id('two3_ref')::text)->>'done')::boolean, 'F20 once it is written down, it is done');

-- A refund that needs no fee, because the whole of it went back with one that
-- came back: once the guest is paid, and not before, it is compared with Stripe.
SELECT public.t50_paid_order('nil');
SELECT public.t50_all('nil', 'nil1'); SELECT public.t50_arrives('nil1'); SELECT public.t50_comes_back('nil1');
SELECT public.t50_some('nil', 'nil2', 300);
SELECT public.t50_eq((SELECT fee_reversal_required_cents || ' ' || application_fee_already_reversed_cents || ' ' || (provider_check_due_at IS NULL)::text FROM public.source_refunds WHERE id = public.t50_id('nil2_ref')), '0 0 true', 'F21 one item later: no fee, and nothing to look at yet');
SELECT public.t50_said('nil2', 'processed');
SELECT public.t50_ok((SELECT provider_check_due_at <= clock_timestamp() FROM public.source_refunds WHERE id = public.t50_id('nil2_ref')), 'F21 paid: the sweep looks');
SELECT public.t50_eq(public.t50_check('nil2'), '19', 'F21 for the whole fee');
-- Written down before the next refund is made, it counts, and nobody has to look.
SELECT public.t50_paid_order('found'); SELECT public.t50_some('found', 'found1', 300); SELECT public.t50_said('found1', 'processed');
SELECT public.ensure_source_refund_attempt(public.t50_id('found1_ref'), 'application_fee_reversal'); SELECT public.t50_comes_back('found1');
SELECT public.t50_said('found1', 'processed', 'application_fee_reversal'); SELECT public.t50_all('found', 'found2');
SELECT public.t50_eq(public.t50_back(public.t50_id('found')) || ' ' || public.t50_check('found2'), '6 13(+6) = 19 6', 'F21 a share found after the refund came back is used by the next one');

SELECT public.t50_paid_order('nil3'); SELECT public.t50_some('nil3', 'nil31', 300); SELECT public.t50_arrives('nil31');
SELECT public.t50_eq(public.t50_due('nil31'), 'in 60 processed none', 'F21 an ordinary refund is not looked at now, only later, in case it comes back');

SELECT public.t50_eq((SELECT array[has_function_privilege('anon', f, 'EXECUTE'), has_function_privilege('authenticated', f, 'EXECUTE'), has_function_privilege('service_role', f, 'EXECUTE')]
  FROM (SELECT 'public.issue_5022_order_fee_returned(uuid)'::text f) x), array[false, false, true], 'F22 only the server asks');
ROLLBACK;
