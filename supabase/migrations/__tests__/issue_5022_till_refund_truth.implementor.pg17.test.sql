-- #5022: what is true about a Till card refund, however the news comes and
-- whatever staff do about it.
-- MINGLA-INVARIANT: I-5022-REFUND-NEWS-IN-ANY-ORDER | issue #5022 | News about a venue order refund changes the money once, a late failure never undoes a later success, and a contradiction is checked with the provider before it counts
-- MINGLA-INVARIANT: I-5022-TILL-REFUND-SETTLED-FOR-GOOD | issue #5022 | Once a failed Till refund was given back another way, no retry, sweep or provider event can send or revive the card refund
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
CREATE FUNCTION public.t50_st(p_k text) RETURNS text LANGUAGE sql AS $f$ SELECT public.issue_5022_till_refund_status(public.t50_id(p_k || '_ref')) $f$;
CREATE FUNCTION public.t50_moves(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg(m.kind || CASE WHEN m.kind = 'given_back' THEN ':' || m.method ELSE '' END || ':' || (m.amount_minor + m.tip_minor) || ':' || m.fee_minor, ' ' ORDER BY m.seq), '')
  FROM public.venue_till_refund_moves m JOIN public.venue_till_refunds r ON r.id = m.refund_id WHERE r.source_refund_id = public.t50_id(p_k || '_ref') $f$;
CREATE FUNCTION public.t50_order_money(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT refunded_amount_cents || ' ' || payment_status FROM public.venue_orders WHERE id = public.t50_id(p_k || '_car') $f$;
CREATE FUNCTION public.t50_books(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(a.allocation_type || ':' || a.state, ' ' ORDER BY a.allocation_type) FROM public.source_refund_ledger_allocations a WHERE a.refund_id = public.t50_id(p_k || '_ref') $f$;
CREATE FUNCTION public.t50_retry(p_k text, p_req uuid DEFAULT gen_random_uuid(), p_by text DEFAULT 'owner') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_retry(public.t50_id(p_k || '_pay'), public.t50_id(p_by), NULL, p_req, '[]') $f$;
CREATE FUNCTION public.t50_give(p_k text, p_method text DEFAULT 'cash', p_req uuid DEFAULT gen_random_uuid(), p_by text DEFAULT 'owner') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_give_back(public.t50_id(p_k || '_pay'), p_method, public.t50_id(p_by), NULL, p_req) $f$;
CREATE FUNCTION public.t50_no(p_sql text, p_code text, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text := 'nothing refused';
BEGIN
  BEGIN EXECUTE p_sql; EXCEPTION WHEN OTHERS THEN v := SQLERRM; END;
  PERFORM public.t50_eq(v, p_code, p_label);
END $f$;
-- A failed card refund of a 9.00 check.
CREATE FUNCTION public.t50_failed(p_k text, p_table text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_card(p_k, p_table); PERFORM public.t50_refund(p_k); PERFORM public.t50_said(p_k, 'failed_terminal');
END $f$;

-- 1. The plain way: sent, then refunded. No move is written.
SELECT public.t50_card('good');
SELECT public.t50_refund('good');
SELECT public.t50_eq(public.t50_st('good'), 'sent', 'T1 asked for: sent');
SELECT public.t50_no($$SELECT public.t50_give('good')$$, 'till_refund_not_failed', 'T1 no other way while the card refund can still go through');
SELECT public.t50_no($$SELECT public.t50_retry('good')$$, 'till_refund_not_failed', 'T1 nor again');
SELECT public.t50_said('good', 'provider_pending');
SELECT public.t50_eq(public.t50_st('good'), 'sent', 'T1 taken by the provider: still sent');
SELECT public.t50_no($$SELECT public.t50_give('good')$$, 'till_refund_not_failed', 'T1 and still no other way');
SELECT public.t50_said('good', 'processed', 'buyer_refund', 'good-paid');
SELECT public.t50_eq(public.t50_st('good'), 'refunded', 'T1 paid: refunded');
SELECT public.t50_no($$SELECT public.t50_give('good')$$, 'till_refund_not_failed', 'T1 nothing to give back once paid');
SELECT public.t50_said('good', 'processed', 'buyer_refund', 'good-paid');
SELECT public.t50_said('good', 'processed', 'buyer_refund', 'good-paid-2');
SELECT public.t50_said('good', 'provider_pending', 'buyer_refund', 'good-late-pending');
SELECT public.t50_eq(public.t50_st('good') || '|' || public.t50_moves('good') || '|' || public.t50_order_money('good'), 'refunded||900 refunded', 'T1 told twice and out of order: the money moved once');

-- 2. Refused at once. The check stays as it was.
SELECT public.t50_card('bad', 'Table 3');
SELECT public.t50_refund('bad');
CREATE TEMP TABLE t50_before AS SELECT s.state, s.version, s.total_due_minor, s.qr_spot_id FROM public.venue_till_sales s WHERE s.id = public.t50_id('bad');
SELECT public.t50_said('bad', 'failed_terminal', 'buyer_refund', 'bad-1');
SELECT public.t50_eq(public.t50_st('bad') || '|' || public.t50_moves('bad') || '|' || public.t50_order_money('bad'), 'failed|failed:900:19|0 paid', 'T2 refused: failed, and the fee is with Mingla again');
SELECT public.t50_said('bad', 'failed_terminal', 'buyer_refund', 'bad-1');
SELECT public.t50_said('bad', 'failed_terminal', 'buyer_refund', 'bad-2');
SELECT public.t50_said('bad', 'provider_pending', 'buyer_refund', 'bad-3');
SELECT public.t50_eq(public.t50_st('bad') || '|' || public.t50_moves('bad'), 'failed|failed:900:19', 'T2 told again, and late news of it on its way: once');
SELECT public.t50_eq((SELECT array[s.state, s.total_due_minor::text, s.qr_spot_id::text] FROM public.venue_till_sales s WHERE s.id = public.t50_id('bad')),
  (SELECT array[state, total_due_minor::text, qr_spot_id::text] FROM t50_before), 'T2 the check does not reopen, and its total stays');
SELECT public.t50_ok((SELECT s.state NOT IN ('open', 'paying') AND s.updated_at = now() FROM public.venue_till_sales s WHERE s.id = public.t50_id('bad')), 'T2 it is closed, holds no table, and an open Till hears about it');

-- 3. First reported as paid, failed days later.
SELECT public.t50_card('back');
SELECT public.t50_refund('back');
SELECT public.t50_said('back', 'processed');
SELECT public.t50_eq(public.t50_order_money('back') || '|' || public.t50_books('back'), '900 refunded|buyer_refund:posted organizer_refund_liability:posted platform_application_fee_reversal:prepared', 'T3 paid');
SELECT public.t50_eq((public.t50_said('back', 'failed_terminal', 'buyer_refund', 'back-1')->>'confirm_needed')::boolean, true, 'T3 a failure after that is checked with the provider first');
SELECT public.t50_eq(public.t50_st('back'), 'refunded', 'T3 and changes nothing by itself');
SELECT public.t50_said('back', 'failed_terminal', 'buyer_refund', 'back-1', 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_st('back') || '|' || public.t50_moves('back') || '|' || public.t50_order_money('back') || '|' || public.t50_books('back'),
  'failed|failed:900:19|0 paid|buyer_refund:prepared organizer_refund_liability:prepared platform_application_fee_reversal:prepared', 'T3 confirmed: it came back, everywhere');
SELECT public.t50_eq(array[(r).buyer_refund_processed_cents::text, (r).processed_at::text, (r).financial_state], array['0', NULL, 'failed_terminal'], 'T3 nothing counts as paid') FROM (SELECT public.t50_ref('back') r) x;
SELECT public.t50_said('back', 'failed_terminal', 'buyer_refund', 'back-1', 'provider_status_confirmed');
SELECT public.t50_said('back', 'failed_terminal', 'buyer_refund', 'back-2', 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_moves('back') || '|' || public.t50_order_money('back'), 'failed:900:19|0 paid', 'T3 told again: once');
-- 3b. The same after Mingla's fee went back: the venue has it already.
SELECT public.t50_card('feeback');
SELECT public.t50_refund('feeback');
SELECT public.t50_said('feeback', 'processed');
SELECT public.t50_said('feeback', 'processed', 'application_fee_reversal');
SELECT public.t50_eq((public.t50_ref('feeback')).financial_state, 'reconciled', 'T3b finished');
SELECT public.t50_said('feeback', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_moves('feeback') || '|' || (public.t50_ref('feeback')).financial_state, 'failed:900:0|failed_terminal', 'T3b failed after it was finished');
SELECT public.t50_give('feeback');
SELECT public.t50_eq(public.t50_st('feeback') || '|' || (public.t50_ref('feeback')).financial_state || '|' || public.t50_moves('feeback'), 'returned|reconciled|failed:900:0 given_back:cash:900:0', 'T3b given back: nothing is left to do');

-- 4. After the card payment was paid out to the venue, a refund is money the
-- venue owes. When the refund comes back, it owes it no more; when it goes
-- through again, it does.
CREATE FUNCTION public.t50_released(p_k text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  INSERT INTO public.brand_payout_releases (brand_id, occurrence_key, surface, provider, currency, anchor_end_at, releasable_at, gross_cents,
    mingla_fee_cents, net_release_cents, organiser_cash_delivered_cents, status, released_at)
  SELECT brand_id, 't5022-' || p_k, 'venue_menu_order', 'stripe', 'usd', now() - interval '2 days', now() - interval '1 day', 900, 19, 881, 881, 'released', now()
  FROM public.venue_orders WHERE id = public.t50_id(p_k || '_car') RETURNING id INTO v;
  INSERT INTO public.payout_release_items (release_id, source_type, source_id, gross_cents, mingla_fee_cents, net_cents, source_finalized_at)
  VALUES (v, 'venue_menu_order', public.t50_id(p_k || '_car'), 900, 19, 881, now() - interval '3 days');
  INSERT INTO t50_ids VALUES (p_k || '_rel', v);
  RETURN v;
END $f$;
CREATE FUNCTION public.t50_owes(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT principal_cents || ' ' || recovered_cents || ' ' || status FROM public.organiser_payout_debts WHERE origin_release_id = public.t50_id(p_k || '_rel') $f$;
SELECT public.t50_card('owed');
SELECT public.t50_released('owed');
SELECT public.t50_refund('owed');
SELECT public.t50_said('owed', 'processed');
SELECT public.t50_eq(public.t50_owes('owed'), '881 0 open', 'T4 refunded after the payout: the venue owes its part');
SELECT public.t50_said('owed', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_owes('owed'), '0 0 closed', 'T4 it came back: nothing is owed');
SELECT public.t50_retry('owed');
SELECT public.t50_said('owed', 'processed');
SELECT public.t50_eq(public.t50_owes('owed') || '|' || public.t50_order_money('owed') || '|' || public.t50_books('owed'),
  '881 0 open|900 refunded|buyer_refund:posted organizer_refund_liability:posted platform_application_fee_reversal:prepared', 'T4 sent again and paid: owed again, once');
SELECT public.t50_card('taken');
SELECT public.t50_released('taken');
SELECT public.t50_refund('taken');
SELECT public.t50_said('taken', 'processed');
UPDATE public.organiser_payout_debts SET recovered_cents = 500 WHERE origin_release_id = public.t50_id('taken_rel');
SELECT public.t50_said('taken', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_owes('taken') || '|' || (public.t50_ref('taken')).ops_status, '500 500 closed|needs_review', 'T4 some was already taken from a payout: a person puts it right');

-- 5. Tried again, and paid.
SELECT public.t50_retry('bad', '00000000-0000-4000-8000-000000000001');
SELECT public.t50_eq(public.t50_st('bad') || '|' || public.t50_moves('bad') || '|' || (public.t50_ref('bad')).active_buyer_attempt_no, 'sent|failed:900:19 retried:900:19|2', 'T5 tried again: sent, on a new try');
SELECT public.t50_eq((SELECT (m.by_user_id = public.t50_id('owner'))::text || (m.client_request_id IS NOT NULL)::text FROM public.venue_till_refund_moves m JOIN public.venue_till_refunds r ON r.id = m.refund_id WHERE r.source_refund_id = public.t50_id('bad_ref') AND m.kind = 'retried'), 'truetrue', 'T5 by whom');
SELECT public.t50_eq((public.t50_retry('bad', '00000000-0000-4000-8000-000000000001')->>'replayed')::boolean, true, 'T5 the same tap again: one try');
SELECT public.t50_no($$SELECT public.t50_retry('bad')$$, 'till_refund_already_sorted', 'T5 a second person: already sorted');
SELECT public.t50_no($$SELECT public.t50_give('bad')$$, 'till_refund_already_sorted', 'T5 and no cash while the card refund is on its way');
SELECT public.t50_no($$SELECT public.t50_give('bad', 'cash', '00000000-0000-4000-8000-000000000001')$$, 'till_request_reused', 'T5 one request, one act');
SELECT public.t50_said('bad', 'provider_pending');
SELECT public.t50_eq((public.t50_said('bad', 'failed_terminal', 'buyer_refund', 'bad-old', NULL, 1, 're_t5022_' || left(public.t50_id('bad_ref')::text, 8) || '_1')->>'ignored')::boolean, true, 'T5 late news of the first failure: not about this try');
SELECT public.t50_said('bad', 'processed');
SELECT public.t50_said('bad', 'failed_terminal', 'buyer_refund', 'bad-old-2', 'provider_status_confirmed', 1, 're_t5022_' || left(public.t50_id('bad_ref')::text, 8) || '_1');
SELECT public.t50_eq(public.t50_st('bad') || '|' || public.t50_moves('bad') || '|' || public.t50_order_money('bad'), 'refunded|failed:900:19 retried:900:19|900 refunded', 'T5 paid, and the first failure never undoes it');

-- 6. The first try paid the guest after all: no second one is sent.
SELECT public.t50_failed('after');
SELECT public.t50_eq((public.t50_said('after', 'processed', 'buyer_refund', 'after-1')->>'confirm_needed')::boolean, true, 'T6 paid after it failed: checked first');
SELECT public.t50_said('after', 'processed', 'buyer_refund', 'after-1', 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_st('after') || '|' || public.t50_moves('after') || '|' || public.t50_order_money('after'), 'refunded|failed:900:19 paid_late:900:19|900 refunded', 'T6 then it counts');
SELECT public.t50_no($$SELECT public.t50_give('after')$$, 'till_refund_not_failed', 'T6 and no cash on top');
SELECT public.t50_failed('first');
SELECT public.t50_retry('first');
SELECT public.t50_said('first', 'processed', 'buyer_refund', NULL, 'provider_status_confirmed', 1, 're_t5022_' || left(public.t50_id('first_ref')::text, 8) || '_1');
SELECT public.t50_eq(public.t50_st('first') || '|' || (public.t50_ref('first')).active_buyer_attempt_no || '|' || public.t50_moves('first'), 'refunded|1|failed:900:19 retried:900:19', 'T6 it is the first try that counts');
SELECT public.t50_no($$SELECT public.ensure_source_refund_attempt(public.t50_id('first_ref'), 'buyer_refund')$$, 'attempt_not_allowed', 'T6 and the second is never sent');
-- Both paid: the money book has one, and a person looks at it.
SELECT public.t50_failed('two');
SELECT public.t50_retry('two');
SELECT public.t50_said('two', 'processed');
SELECT public.t50_eq((public.t50_said('two', 'processed', 'buyer_refund', NULL, 'provider_status_confirmed', 1, 're_t5022_' || left(public.t50_id('two_ref')::text, 8) || '_1')->>'review')::boolean, true, 'T6 two paid tries: for a person');
SELECT public.t50_eq((public.t50_ref('two')).ops_status || '|' || public.t50_order_money('two'), 'needs_review|900 refunded', 'T6 in Admin, and counted once');

-- 7. Given back another way.
SELECT public.t50_failed('cash');
SELECT public.t50_no($$SELECT public.t50_give('cash', 'card')$$, 'till_invalid_payload', 'T7 cash or the venue''s own machine');
SELECT public.t50_no($$SELECT public.t50_give('cash', 'cash', gen_random_uuid(), 'stranger')$$, 'not_authorized', 'T7 only who may refund');
SELECT public.t50_no($$SELECT public.t50_retry('cash', gen_random_uuid(), 'stranger')$$, 'not_authorized', 'T7 nor may a stranger try again');
SELECT public.t50_give('cash', 'cash', '00000000-0000-4000-8000-000000000002');
SELECT public.t50_eq(public.t50_st('cash') || '|' || public.t50_moves('cash') || '|' || (public.t50_ref('cash')).financial_state, 'returned|failed:900:19 given_back:cash:900:19|pending', 'T7 given back; Mingla''s fee is still to go back');
SELECT public.t50_eq((public.t50_give('cash', 'cash', '00000000-0000-4000-8000-000000000002')->>'replayed')::boolean, true, 'T7 the same tap again');
SELECT public.t50_no($$SELECT public.t50_give('cash', 'own_machine', '00000000-0000-4000-8000-000000000002')$$, 'till_request_reused', 'T7 not another way with it');
SELECT public.t50_no($$SELECT public.t50_give('cash')$$, 'till_refund_already_sorted', 'T7 a second person');
SELECT public.t50_no($$SELECT public.t50_retry('cash')$$, 'till_refund_already_sorted', 'T7 no card after it in the Till');
SELECT public.t50_no($$SELECT public.issue_5022_refund_requeue(public.t50_id('cash_ref'), 'again')$$, 'till_refund_already_sorted', 'T7 nor in Admin');
SELECT public.t50_no($$SELECT public.ensure_source_refund_attempt(public.t50_id('cash_ref'), 'buyer_refund')$$, 'attempt_not_allowed', 'T7 nor by the sweep');
SELECT public.t50_no($$UPDATE public.source_refunds SET buyer_state = 'queued', settled_elsewhere_at = NULL WHERE id = public.t50_id('cash_ref')$$, 'till_refund_already_sorted', 'T7 nor by any other hand');
SELECT public.t50_said('cash', 'processed', 'application_fee_reversal');
SELECT public.t50_eq((public.t50_ref('cash')).financial_state || '|' || public.t50_order_money('cash'), 'reconciled|0 paid', 'T7 the fee went back; the card payment itself stays with the venue');
SELECT public.t50_eq((public.t50_said('cash', 'failed_terminal', 'buyer_refund', NULL, NULL, 1)->>'ignored')::boolean, true, 'T7 the old failure told again: nothing');
SELECT public.t50_eq((public.t50_said('cash', 'processed', 'buyer_refund', 'cash-p', NULL, 1)->>'confirm_needed')::boolean, true, 'T7 the card refund reported as paid after that: checked');
SELECT public.t50_eq((public.t50_said('cash', 'processed', 'buyer_refund', 'cash-p', 'provider_status_confirmed', 1)->>'review')::boolean, true, 'T7 and when it is so, a person looks');
SELECT public.t50_said('cash', 'processed', 'buyer_refund', 'cash-p2', 'provider_status_confirmed', 1);
SELECT public.t50_eq(public.t50_st('cash') || '|' || (public.t50_ref('cash')).ops_status || '|' || public.t50_moves('cash'), 'returned|needs_review|failed:900:19 given_back:cash:900:19 paid_after:900:0', 'T7 written once');

-- 8. The list only grows, nobody reads or writes it directly, and a refund that is stuck for a day is looked at.
SELECT public.t50_no($$DELETE FROM public.venue_till_refund_moves$$, 'append_only', 'T8 nothing is taken out');
SELECT public.t50_no($$UPDATE public.venue_till_refund_moves SET amount_minor = 1$$, 'append_only', 'T8 or changed');
SELECT public.t50_eq((SELECT array_agg(has_table_privilege(r, 'public.venue_till_refund_moves', p)) FROM unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p), array_fill(false, array[12]), 'T8 no role reaches it');
SELECT public.t50_eq((SELECT array_agg(has_function_privilege(r, f, 'EXECUTE') ORDER BY f, r) FROM unnest(array['anon', 'authenticated', 'service_role']) r,
  unnest(array['public.issue_5022_till_refund_give_back(uuid,text,uuid,uuid,uuid,jsonb)', 'public.issue_5022_till_refund_retry(uuid,uuid,uuid,uuid,jsonb)', 'public.issue_5022_till_refund_sort(text,uuid,text,uuid,uuid,uuid,jsonb)', 'public.issue_5022_refund_requeue(uuid,text)']) f),
  array[false,false,false, false,false,true, false,false,true, false,false,false], 'T8 and only the server sorts one');
SELECT public.t50_card('stuck');
SELECT public.t50_refund('stuck');
SELECT public.schedule_source_refund_retry(public.t50_id('stuck_ref'), 'provider_unavailable');
SELECT public.t50_eq((public.t50_ref('stuck')).ops_status, 'none', 'T8 a first hiccup is not news');
SELECT public.schedule_source_refund_retry(public.t50_id('stuck_ref'), 'provider_unavailable', now() + interval '25 hours');
SELECT public.t50_eq((public.t50_ref('stuck')).ops_status, 'needs_review', 'T8 a day of them is');
-- A stopped refund the provider still holds: once the provider itself says so, the guest can be paid by it, so nobody may give the money back.
SELECT public.t50_card('held');
SELECT public.t50_refund('held');
SELECT public.t50_said('held', 'failed_terminal');
SELECT public.t50_eq((public.t50_said('held', 'provider_pending')->>'ignored')::boolean, true, 'T9 old news of it waiting changes nothing');
SELECT public.t50_said('held', 'provider_pending', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.issue_5022_till_refund_status(public.t50_id('held_ref')), 'sent', 'T9 the provider says it still holds it: sent');
SELECT public.t50_no($$SELECT public.issue_5022_till_refund_give_back(public.t50_id('held_pay'), 'cash', public.t50_id('owner'), NULL, gen_random_uuid())$$, 'till_refund_already_sorted', 'T9 nobody can give it back now');
SELECT public.t50_said('held', 'failed_terminal', 'buyer_refund', 'held-again');
SELECT public.t50_eq(public.issue_5022_till_refund_status(public.t50_id('held_ref')), 'failed', 'T9 it stops after all: shown again');
-- The same, held by the first try while the second has stopped too.
SELECT public.issue_5022_till_refund_retry(public.t50_id('held_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]');
SELECT public.t50_said('held', 'failed_terminal');
SELECT public.t50_said('held', 'needs_attention', 'buyer_refund', NULL, 'provider_status_confirmed', 1, 're_t5022_' || left(public.t50_id('held_ref')::text, 8) || '_1');
SELECT public.t50_eq((public.t50_ref('held')).active_buyer_attempt_no || ' ' || public.issue_5022_till_refund_status(public.t50_id('held_ref')), '1 sent', 'T9 the first try is the refund again');

-- 10. Every change of how a refund stands touches its check: that is what an
-- open Till listens to.
CREATE FUNCTION public.t50_touched(p_what text) RETURNS boolean LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.venue_till_sales SET updated_at = now() - interval '1 hour' WHERE id = public.t50_id('live');
  PERFORM set_config('session_replication_role', 'origin', true);
  EXECUTE p_what;
  RETURN (SELECT updated_at = now() FROM public.venue_till_sales WHERE id = public.t50_id('live'));
END $f$;
SELECT public.t50_card('live');
SELECT public.t50_refund('live');
SELECT public.t50_ok(public.t50_touched($$SELECT public.t50_said('live', 'failed_terminal')$$), 'T10 it fails: the open Till hears');
SELECT public.t50_ok(public.t50_touched($$SELECT public.issue_5022_till_refund_retry(public.t50_id('live_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]')$$), 'T10 tried again: heard');
SELECT public.t50_ok(public.t50_touched($$SELECT public.t50_said('live', 'processed')$$), 'T10 it goes through: heard');
SELECT public.t50_ok(public.t50_touched($$SELECT public.t50_said('live', 'failed_terminal', 'buyer_refund', 'live-late', 'provider_status_confirmed')$$), 'T10 it fails after it was paid: heard');
SELECT public.t50_ok(public.t50_touched($$SELECT public.t50_give('live')$$), 'T10 given back another way: heard');

-- 11. Money the provider sent back on the same payment since counts: what is
-- shown, and what may be given back, is only what is left of it.
CREATE FUNCTION public.t50_dash(p_k text, p_minor bigint) RETURNS boolean LANGUAGE sql AS $f$
  SELECT public.issue_5022_order_outside_refund(COALESCE(o.provider, 'stripe'), o.stripe_payment_intent_id, o.stripe_account_id, 'dash_' || p_k || p_minor, p_minor, NULL, false, clock_timestamp())
  FROM public.venue_till_payments p JOIN public.venue_orders o ON o.id = p.carrier_order_id WHERE p.id = public.t50_id(p_k || '_pay') $f$;
CREATE FUNCTION public.t50_shows(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', x->>'refundStatus', x->>'refundStatusMinor', x->>'refundCanSort')
  FROM jsonb_array_elements(public.issue_4490_till_sale_projection(public.t50_id(p_k))->'payments') x WHERE x->>'id' = public.t50_id(p_k || '_pay')::text $f$;
SELECT public.t50_card('partly');
SELECT public.t50_refund('partly', 900);
SELECT public.t50_said('partly', 'failed_terminal');
SELECT public.t50_eq(public.t50_shows('partly'), 'failed 900 true', 'T11 all of it is owed');
SELECT public.t50_ok(public.t50_dash('partly', 300), 'T11 300 went back from the dashboard');
SELECT public.t50_eq(public.t50_shows('partly'), 'failed 600 true', 'T11 600 is left');
SELECT public.t50_give('partly');
SELECT public.t50_eq((SELECT amount_minor + tip_minor FROM public.venue_till_refund_moves WHERE refund_id = (SELECT id FROM public.venue_till_refunds WHERE source_refund_id = public.t50_id('partly_ref')) AND kind = 'given_back'), 600::bigint, 'T11 and only that is given back');
SELECT public.t50_card('wholly');
SELECT public.t50_refund('wholly', 900);
SELECT public.t50_said('wholly', 'failed_terminal');
SELECT public.t50_dash('wholly', 900);
SELECT public.t50_ok(public.t50_shows('wholly') NOT LIKE 'failed%' AND public.t50_shows('wholly') NOT LIKE '%true', 'T11 all of it went back: nothing to sort');
SELECT public.t50_no($$SELECT public.t50_give('wholly')$$, 'till_refund_already_sorted', 'T11 and nobody can give it again');
SELECT public.t50_no($$SELECT public.t50_retry('wholly')$$, 'till_refund_already_sorted', 'T11 nor send it again');
SELECT public.t50_card('asked');
SELECT public.t50_refund('asked', 900);
SELECT public.t50_said('asked', 'failed_terminal');
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_payment_intent_id, stripe_account_id, amount, currency, status, reason, raw_event)
SELECT 'dp_asked', 'ch_none_asked', o.stripe_payment_intent_id, o.stripe_account_id, o.total_cents, 'usd', 'needs_response', 'fraudulent', '{}'
FROM public.venue_till_payments p JOIN public.venue_orders o ON o.id = p.carrier_order_id WHERE p.id = public.t50_id('asked_pay');
SELECT public.t50_eq(public.t50_shows('asked'), 'failed 900 false', 'T11 while the bank decides it is shown, with nothing to press');
SELECT public.t50_no($$SELECT public.t50_give('asked')$$, 'till_refund_over_paid', 'T11 and a press is refused');
UPDATE public.stripe_disputes SET status = 'won' WHERE stripe_dispute_id = 'dp_asked';
SELECT public.t50_eq(public.t50_shows('asked'), 'failed 900 true', 'T11 the venue won: it can be sorted again');
ROLLBACK;
