-- #5022: a venue order refund gives back this refund's share of Mingla's whole
-- fee (issue_5022_order_refund_fee), whichever of the three makers wrote it.
-- MINGLA-INVARIANT: I-5022-REFUND-WHOLE-FEE | issue #5022 | A venue order refund records the whole fee on the charge and gives back its share; part refunds that empty the charge give back exactly the whole fee, never more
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
SELECT public.issue_5022_till_refund_retry(public.t50_id('tb_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', 300, 5000);
SELECT public.t50_eq(public.t50_back(public.t50_id('tb_car')), '8 0(+8) = 8', 'F17 the Till''s rest');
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
SELECT public.t50_eq(public.t50_due('under1'), 'now queued none', 'F23 paid, and it came back: the sweep looks at once');
SELECT public.t50_eq(public.t50_look('under1', '0', true), 'in 10 queued none', 'F23 nothing at Stripe yet: it looks again once no request can be under way');
SELECT public.t50_eq(public.t50_look('under1', '9 minutes', true), 'in 1 queued none', 'F23 a look that began before then does not end it, and hearing again that it failed does not put it off');
SELECT public.t50_eq(public.t50_look('under1', '9 minutes', false), 'false in 30 queued none', 'F23 no answer: again in half an hour');
SELECT public.t50_eq(public.t50_look('under1', '11 minutes', true), 'no queued none', 'F23 nothing there after that: it is certain, and the looking ends');
-- Its answer is found by a later look.
SELECT public.t50_paid_order('under2');
SELECT public.t50_some('under2', 'under3', 300); SELECT public.t50_said('under3', 'processed'); SELECT public.t50_comes_back('under3');
SELECT public.t50_eq(public.t50_look('under3', '1 minute', true), 'in 9 queued none', 'F23 the request may even start after that');
SELECT public.ensure_source_refund_attempt(public.t50_id('under3_ref'), 'application_fee_reversal'); SELECT public.t50_said('under3', 'processed', 'application_fee_reversal');
SELECT public.t50_eq(public.t50_look('under3', '2 minutes', true), 'no processed none', 'F23 written down: nothing more to look for');
-- A day without an answer: a person looks, and the order being sorted does not take it off the list.
SELECT public.t50_paid_order('mute'); SELECT public.t50_some('mute', 'mute1', 300); SELECT public.t50_said('mute1', 'processed');
SELECT public.ensure_source_refund_attempt(public.t50_id('mute1_ref'), 'application_fee_reversal'); SELECT public.t50_comes_back('mute1');
SELECT public.t50_eq(public.t50_look('mute1', '23 hours', false), 'false in 30 queued none', 'F24 not yet');
SELECT public.t50_all('mute', 'mute2'); SELECT public.t50_arrives('mute2');
SELECT public.t50_eq(public.t50_due('mute1'), 'in 30 queued none', 'F24 the guest has all of it: only the fee is open');
SELECT public.t50_eq(public.t50_look('mute1', '25 hours', false), 'true no queued needs_review', 'F24 a day without an answer: a person looks, and the sweep stops');
SELECT public.issue_5022_order_refund_store(public.t50_id('mute'));
SELECT public.t50_eq(public.t50_due('mute1'), 'no queued needs_review', 'F24 and it stays on the list');
SELECT public.t50_said('mute1', 'processed', 'application_fee_reversal'); SELECT public.issue_5022_order_refund_store(public.t50_id('mute'));
SELECT public.t50_eq(public.t50_due('mute1'), 'no processed resolved', 'F24 until the share is written down');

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
SELECT public.t50_ok((SELECT provider_check_due_at IS NULL FROM public.source_refunds WHERE id = public.t50_id('nil31_ref')), 'F21 an ordinary refund is not looked at');

SELECT public.t50_eq((SELECT array[has_function_privilege('anon', f, 'EXECUTE'), has_function_privilege('authenticated', f, 'EXECUTE'), has_function_privilege('service_role', f, 'EXECUTE')]
  FROM (SELECT 'public.issue_5022_order_fee_returned(uuid)'::text f) x), array[false, false, true], 'F22 only the server asks');
ROLLBACK;
