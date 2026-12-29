-- #5022: where a Till refund stands on the check, in the lists and in the
-- day's figures, whatever day each thing happened.
-- MINGLA-INVARIANT: I-5022-REFUND-ON-ITS-OWN-DAY | issue #5022 | A card refund that failed comes back on the day it was learned, money given back again counts on its own day by its method, card money to the bank adds up over any order of days, and a closed day is never rewritten
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
CREATE FUNCTION public.t50_today() RETURNS date LANGUAGE sql AS $f$ SELECT public.issue_4490_venue_service_date(public.t50_id('venue'), now()) $f$;
CREATE FUNCTION public.t50_day(p_ago integer DEFAULT 0) RETURNS jsonb LANGUAGE sql AS $f$ SELECT public.issue_4490_day_totals(public.t50_id('venue'), public.t50_today() - p_ago) $f$;
-- A day's money in one line: takings | refunds by how | came back | card money to the bank | cash expected.
CREATE FUNCTION public.t50_line(p_ago integer DEFAULT 0) RETURNS text LANGUAGE sql AS $f$
  SELECT (d->'takings'->>'amountMinor') || '|' || COALESCE((SELECT string_agg((m->>'method') || ' ' || ((m->>'amountMinor')::int + (m->>'tipMinor')::int), ',' ORDER BY m->>'method') FROM jsonb_array_elements(d->'refunds'->'byMethod') m), 'none')
    || '|' || (d->'refundsReturned'->>'count') || ' ' || (d->'refundsReturned'->>'amountMinor') || '|' || (d->'card'->>'toBankMinor') || '|' || (d->'cash'->>'expectedMinor')
  FROM (SELECT public.t50_day(p_ago) AS d) x $f$;
-- A night passes: everything so far happened a day earlier.
CREATE FUNCTION public.t50_night() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.venue_till_payments SET business_date = business_date - 1, paid_at = paid_at - interval '1 day' WHERE paid_at IS NOT NULL;
  UPDATE public.venue_till_sales SET business_date = business_date - 1, paid_at = paid_at - interval '1 day', opened_business_date = opened_business_date - 1;
  UPDATE public.venue_till_refunds SET business_date = business_date - 1, created_at = created_at - interval '1 day';
  UPDATE public.venue_till_refund_moves SET business_date = business_date - 1, created_at = created_at - interval '1 day';
  UPDATE public.venue_till_fee_returns SET business_date = business_date - 1, created_at = created_at - interval '1 day';
  UPDATE public.venue_day_closes SET business_date = business_date - 1;
  PERFORM set_config('session_replication_role', 'origin', true);
END $f$;
-- Mingla's fee on a refund comes back to the venue.
CREATE FUNCTION public.t50_fee(p_k text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT public.t50_said(p_k, 'processed', 'application_fee_reversal') $f$;
CREATE FUNCTION public.t50_back(p_ago integer DEFAULT 0) RETURNS text LANGUAGE sql AS $f$ SELECT public.t50_day(p_ago)->'card'->>'minglaFeesReturnedMinor' $f$;
-- The headline, and what every line adds up to (card, came back, cash, machine).
CREATE FUNCTION public.t50_given(p_ago integer DEFAULT 0) RETURNS text LANGUAGE sql AS $f$
  SELECT (d->'refunds'->>'count') || ' ' || (d->'refunds'->>'amountMinor') || ' ' || (d->'refunds'->>'tipMinor') || '|' ||
    (SELECT COALESCE(sum((m->>'amountMinor')::int + (m->>'tipMinor')::int), 0) - (d->'refundsReturned'->>'amountMinor')::int FROM jsonb_array_elements(d->'refunds'->'byMethod') m)
  FROM (SELECT public.t50_day(p_ago) AS d) x $f$;
-- The export's movements of a day.
CREATE FUNCTION public.t50_rows(p_ago integer DEFAULT 0) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg((r->>'kind') || ' ' || (r->>'method') || ' ' || (r->>'amountMinor') || ' ' || (r->>'tipMinor') || ' ' || (r->>'late'), ',' ORDER BY r->>'kind' COLLATE "C"), 'none')
  FROM jsonb_array_elements(public.issue_4490_day_export(public.t50_id('venue'), public.t50_today() - p_ago, public.t50_id('owner'), NULL)->'refundRows') r $f$;
CREATE FUNCTION public.t50_give(p_k text, p_method text DEFAULT 'cash') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_give_back(public.t50_id(p_k || '_pay'), p_method, public.t50_id('owner'), NULL, gen_random_uuid(), NULL, public.t50_seen(public.t50_id(p_k || '_pay'))) $f$;
CREATE FUNCTION public.t50_retry(p_k text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_retry(public.t50_id(p_k || '_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', public.t50_seen(public.t50_id(p_k || '_pay')), 5000) $f$;
CREATE FUNCTION public.t50_shown(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(p->>'refundStatus', 'none') || ' ' || COALESCE(p->>'refundStatusMinor', '-') || ' ' || (p->>'refundCanSort') || ' ' || (p->>'refundedMinor')
  FROM jsonb_array_elements(public.issue_4490_till_sale_projection(public.t50_id(p_k))->'payments') p WHERE p->>'id' = public.t50_id(p_k || '_pay')::text $f$;
CREATE FUNCTION public.t50_listed(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(c->>'refundStatus', 'none') FROM jsonb_array_elements(public.issue_4490_till_checks(public.t50_id('venue'), public.t50_id('owner'))->'paid') c WHERE c->>'id' = public.t50_id(p_k)::text $f$;

-- 1. The page's day: three checks of 9.00, one refund that fails, and cash.
SELECT public.t50_card('a', 'Table 3'), public.t50_card('b'), public.t50_card('c');
SELECT public.t50_eq(public.t50_line(), '2700|none|0 0|2643|0', 'D1 before any refund');
SELECT public.t50_eq(public.t50_shown('a') || '|' || public.t50_listed('a'), 'none - false 0|none', 'D1 no refund, no status');
SELECT public.t50_refund('a');
SELECT public.t50_eq(public.t50_line(), '2700|scan_card 900|0 0|1743|0', 'D1 refunded: its money; Mingla''s fee has not come back yet');
SELECT public.t50_eq(public.t50_shown('a') || '|' || public.t50_listed('a'), 'sent 900 false 900|sent', 'D1 shown as sent');
SELECT public.t50_said('a', 'failed_terminal');
SELECT public.t50_eq(public.t50_line(), '2700|scan_card 900|1 900|2643|0', 'D1 it fails: the money is back, and no fee came back');
SELECT public.t50_eq(public.t50_shown('a') || '|' || public.t50_listed('a'), 'failed 900 true 900|failed', 'D1 shown as failed, to be sorted');
SELECT public.t50_eq(public.t50_given(), '0 0 0|0', 'D1 failed the same day: nothing was given back');
SELECT public.t50_eq((d->'net'->>'takingsMinor') || ' ' || (d->>'refundsToSort'), '2700 1', 'D1 the day still has it, with one to sort') FROM (SELECT public.t50_day() d) x;
SELECT public.t50_give('a');
SELECT public.t50_eq(public.t50_line(), '2700|cash 900,scan_card 900|1 900|2643|-900', 'D1 given back in cash: out of the drawer');
SELECT public.t50_fee('a');
SELECT public.t50_eq(public.t50_line() || ' ' || public.t50_back(), '2700|cash 900,scan_card 900|1 900|2662|-900 19', 'D1 and Mingla''s fee counts when it comes back');
SELECT public.t50_eq((d->'net'->>'takingsMinor') || ' ' || (d->>'refundsToSort') || ' ' || (d->'cash'->>'cashRefundsMinor'), '1800 0 900', 'D1 the guest''s 9.00 left once') FROM (SELECT public.t50_day() d) x;
SELECT public.t50_eq(public.t50_given(), '1 900 0|900', 'D1 refunds given: 9.00, not 18.00, and the lines add up to it');
SELECT public.t50_eq(public.t50_rows(), 'failed scan_card 900 0 false,given_back cash -900 0 false,refund scan_card -900 0 false', 'D1 the export has each movement, signed');
SELECT public.t50_eq((SELECT array_agg(DISTINCT (r->>'reference') = upper(right(replace(public.t50_id('a_pay')::text, '-', ''), 8)) AND r->>'check' = 'Table 3' AND r->>'paymentId' = public.t50_id('a_pay')::text AND left(r->>'atLocal', 10) = to_char(now() AT TIME ZONE public.issue_4490_venue_timezone(public.t50_id('venue')), 'YYYY-MM-DD'))
  FROM jsonb_array_elements(public.issue_4490_day_export(public.t50_id('venue'), public.t50_today(), public.t50_id('owner'), NULL)->'refundRows') r), array[true], 'D1 each names its payment, check and time');
SELECT public.t50_eq(public.t50_shown('a') || '|' || public.t50_listed('a'), 'returned 900 false 900|returned', 'D1 shown as refunded another way');
SELECT public.t50_ok((d->'reconcile'->>'byPersonMatches')::boolean AND (d->'reconcile'->>'onlineMatches')::boolean AND (d->'reconcile'->>'tipsMatch')::boolean, 'D1 the day still adds up') FROM (SELECT public.t50_day() d) x;
SELECT public.t50_eq((SELECT (p->>'refundCount') || ' ' || (p->>'refundMinor') FROM jsonb_array_elements(public.t50_day()->'people') p WHERE p->>'userId' = public.t50_id('owner')::text), '1 900', 'D1 by who made each: the one the guest has');

-- 2. Over three days, with a day closed in between.
SELECT public.t50_night(), public.t50_night(), public.t50_night(), public.t50_night();
SELECT public.t50_card('d', NULL, 50, 100);
SELECT public.t50_refund('d');
SELECT public.t50_eq(public.t50_line(), '900|scan_card 1000|0 0|-19|0', 'D2 day one: paid and refunded, tip too');
SELECT public.issue_4490_day_close(public.t50_id('venue'), public.t50_today(), 0, public.t50_id('owner'), NULL, gen_random_uuid());
SELECT public.t50_night();
CREATE TEMP TABLE t50_snap AS SELECT totals FROM public.venue_day_closes WHERE venue_id = public.t50_id('venue');
SELECT public.t50_said('d', 'failed_terminal');
SELECT public.t50_eq(public.t50_line(), '0|none|1 1000|1000|0', 'D2 day two: it comes back, and nothing else');
SELECT public.t50_eq(public.t50_given() || ',' || public.t50_given(1), '0 0 0|-1000,1 900 100|1000', 'D2 failed on a later day: it stays on the day it was sent, and is never below zero here');
SELECT public.t50_eq(public.t50_rows() || ';' || public.t50_rows(1), 'failed scan_card 900 100 false;refund scan_card -900 -100 false', 'D2 the export puts each on its own day');
SELECT public.t50_eq((d->'refundsReturned'->>'tipMinor') || ' ' || (d->'net'->>'takingsMinor') || ' ' || (d->'net'->>'tipMinor'), '100 900 100', 'D2 the tip apart') FROM (SELECT public.t50_day() d) x;
SELECT public.t50_eq((s->>'refundsToSort') || ' ' || (s->>'canClose') || ' ' || (s->'totals'->>'refundsToSort'), '1 true 1', 'D2 one to sort out, and the day can be closed') FROM (SELECT public.issue_4490_day_summary(public.t50_id('venue'), NULL, public.t50_id('owner'), NULL) s) x;
SELECT public.t50_eq((SELECT totals FROM public.venue_day_closes WHERE venue_id = public.t50_id('venue')), (SELECT totals FROM t50_snap), 'D2 the closed day is not rewritten');
SELECT public.t50_eq(public.t50_line(1), '900|scan_card 1000|0 0|-19|0', 'D2 and its money is the same');
SELECT public.t50_eq((s->>'state') || ' ' || (s->>'refundsToSort') || ' ' || (s->'late'->'refundsReturned'->>'count') || ' ' || (s->'late'->>'refundCount'), 'closed 1 0 0', 'D2 opened again: closed as it was, with one still to sort')
FROM (SELECT public.issue_4490_day_summary(public.t50_id('venue'), public.t50_today() - 1, public.t50_id('owner'), NULL) s) x;
SELECT public.t50_night();
SELECT public.t50_give('d', 'own_machine');
SELECT public.t50_fee('d');
SELECT public.t50_eq(public.t50_line(), '0|own_machine 1000|0 0|19|0', 'D2 day three: given back on their own machine, not from the drawer');
SELECT public.t50_eq((SELECT sum((public.t50_day(n)->'card'->>'toBankMinor')::int)::int FROM generate_series(0, 2) n), 1000, 'D2 three days of card money: the 10.00 the bank keeps');

-- 3. Sent to the card again, and paid; and one that was paid after all.
SELECT public.t50_card('e'), public.t50_card('f');
SELECT public.t50_refund('e'), public.t50_refund('f');
SELECT public.t50_night();
SELECT public.t50_said('e', 'failed_terminal'), public.t50_said('f', 'failed_terminal');
SELECT public.t50_night();
SELECT public.t50_retry('e');
SELECT public.t50_eq(public.t50_line(), '0|scan_card 900|0 0|-900|0', 'D3 tried again: it counts again that day');
SELECT public.t50_eq(public.t50_given(), '1 900 0|900', 'D3 and is given that day');
SELECT public.t50_said('e', 'processed');
SELECT public.t50_eq(public.t50_line(), '0|scan_card 900|0 0|-900|0', 'D3 paid: nothing more');
SELECT public.t50_fee('e');
SELECT public.t50_eq(public.t50_line(), '0|scan_card 900|0 0|-881|0', 'D3 and then Mingla''s fee');
SELECT public.t50_said('f', 'processed', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_fee('f');
SELECT public.t50_eq(public.t50_line(), '0|scan_card 1800|0 0|-1762|0', 'D3 the other was paid after all');
SELECT public.t50_eq((SELECT sum((public.t50_day(n)->'card'->>'toBankMinor')::int)::int FROM generate_series(0, 2) n), 19, 'D3 three days of card money: both went back, beside the 0.19 of the check before');

-- 4. What happens on a day after it was closed is listed as late.
SELECT public.t50_card('g'), public.t50_card('h');
SELECT public.t50_refund('g');
SELECT public.issue_4490_day_close(public.t50_id('venue'), public.t50_today(), 0, public.t50_id('owner'), NULL, gen_random_uuid());
SELECT public.t50_said('g', 'failed_terminal');
SELECT public.t50_give('g');
SELECT public.t50_eq((s->'late'->'refundsReturned'->>'count') || ' ' || (s->'late'->'refundsReturned'->>'amountMinor') || ' ' || (s->'late'->>'refundCount') || ' ' || (s->'late'->>'refundMinor') || ' ' || (s->'late'->'refunds'->0->>'method')
  || ' ' || (s->'totals'->'refundsReturned'->>'count') || ' ' || (s->'close'->>'cashExpectedMinor') || ' ' || (s->'totals' ? 'refundIds')::text, '1 900 1 900 cash 0 0 false', 'D4 late, and never put into the closed day')
FROM (SELECT public.issue_4490_day_summary(public.t50_id('venue'), NULL, public.t50_id('owner'), NULL) s) x;

SELECT public.t50_eq(public.t50_rows(), 'failed scan_card 900 0 true,given_back cash -900 0 true,paid_late scan_card -900 0 false,refund scan_card -900 0 false,retried scan_card -900 0 false', 'D4 the export marks what came after the close');
CREATE TEMP TABLE t50_snap2 AS SELECT totals FROM public.venue_day_closes WHERE venue_id = public.t50_id('venue') AND business_date = public.t50_today();
CREATE FUNCTION public.t50_late_fee() RETURNS text LANGUAGE sql AS $f$
  SELECT (s->'late'->>'minglaFeesReturnedMinor') || ' ' || (s->'totals'->'card'->>'minglaFeesReturnedMinor') || ' ' || (s->'totals' ? 'feeReturnIds')
  FROM (SELECT public.issue_4490_day_summary(public.t50_id('venue'), public.t50_today(), public.t50_id('owner'), NULL) s) x $f$;
SELECT public.t50_eq(public.t50_late_fee(), '0 38 false', 'D4 the fees of the closed day, none of them late');
SELECT public.t50_fee('g');
SELECT public.t50_eq(public.t50_late_fee(), '19 38 false', 'D4 a fee that comes back after the close is late');
SELECT public.t50_eq((SELECT totals FROM public.venue_day_closes WHERE venue_id = public.t50_id('venue') AND business_date = public.t50_today()), (SELECT totals FROM t50_snap2), 'D4 and the closed day is not rewritten');
-- Sent and failed after the close, then cash: one refund given, nothing returned to the closed day.
SELECT public.t50_refund('h');
SELECT public.t50_said('h', 'failed_terminal');
SELECT public.t50_give('h');
SELECT public.t50_eq((s->'late'->'refundsReturned'->>'count') || ' ' || (s->'late'->'refundsReturned'->>'amountMinor') || ' ' || (s->'late'->>'refundCount') || ' ' || (s->'late'->>'refundMinor') || ' ' || jsonb_array_length(s->'late'->'refunds'), '1 900 2 1800 2', 'D4 both of the cash refunds, and only the one the closed day had counted comes back')
FROM (SELECT public.issue_4490_day_summary(public.t50_id('venue'), NULL, public.t50_id('owner'), NULL) s) x;

-- 5. To sort out, from any day, newest first; and only at its own venue.
SELECT public.t50_card('i', 'Table 7'), public.t50_card('j');
SELECT public.t50_refund('i'), public.t50_refund('j', 300);
SELECT public.t50_said('i', 'failed_terminal');
SELECT public.t50_night(), public.t50_night();
SELECT public.t50_said('j', 'failed_terminal');
CREATE TEMP TABLE t50_sort AS SELECT public.issue_4490_till_checks(public.t50_id('venue'), public.t50_id('owner')) AS c;
SELECT public.t50_eq((SELECT jsonb_agg(jsonb_build_array(r->>'saleId', r->>'paymentId', r->>'amountMinor', r->>'currency', r->>'checkLabel', r->>'spotLabel')) FROM jsonb_array_elements((SELECT c->'refundsToSort' FROM t50_sort)) r),
  jsonb_build_array(jsonb_build_array(public.t50_id('j'), public.t50_id('j_pay'), '300', 'USD', 'j', NULL), jsonb_build_array(public.t50_id('i'), public.t50_id('i_pay'), '900', 'USD', NULL, 'Table 7')), 'D5 both, the newest first');
SELECT public.t50_ok((SELECT bool_and(r->>'failedAt' IS NOT NULL) FROM jsonb_array_elements((SELECT c->'refundsToSort' FROM t50_sort)) r), 'D5 with when');
SELECT public.t50_eq(public.t50_shown('j'), 'failed 300 true 300', 'D5 a part refund: only that part');
SELECT public.t50_eq(public.issue_4490_till_checks(public.t50_id('venue2'), public.t50_id('owner2'))->'refundsToSort', '[]'::jsonb, 'D5 nothing at another venue');
SELECT public.t50_give('i');
SELECT public.t50_eq(jsonb_array_length(public.issue_4490_till_checks(public.t50_id('venue'), public.t50_id('owner'))->'refundsToSort'), 1, 'D5 sorted: off the list');

-- One that failed again after another try, on a later day than it was made.
SELECT public.t50_eq(public.t50_given(), '1 900 0|600', 'D5 the 9.00 in cash; the 3.00 that came back is from an earlier day');
SELECT public.t50_retry('j');
SELECT public.t50_said('j', 'failed_terminal');
SELECT public.t50_eq(public.t50_given() || '|' || (public.t50_day()->'refundsReturned'->>'amountMinor'), '1 900 0|600|600', 'D5 tried and failed again: still only the cash was given');

-- 6. The export.
SELECT public.t50_eq((x->>'refundsToSort') || ' ' || (x->'refundsReturned'->>'count') || ' ' || (x->'refundsReturned'->>'amountMinor'), '1 2 600', 'D6 the day''s two numbers')
FROM (SELECT public.issue_4490_day_export(public.t50_id('venue'), public.t50_today(), public.t50_id('owner'), NULL) x) y;
SELECT public.t50_eq((SELECT string_agg((r->>'refundStatus') || ' ' || (r->>'refundedMinor'), ',' ORDER BY r->>'refundStatus') FROM jsonb_array_elements(x->'rows') r WHERE r->>'paymentId' IN (public.t50_id('i_pay')::text, public.t50_id('j_pay')::text)),
  'failed 0,returned 900', 'D6 and each payment: what the guest really has')
FROM (SELECT public.issue_4490_day_export(public.t50_id('venue'), public.t50_today() - 2, public.t50_id('owner'), NULL) x) y;

-- 7. A booking paid on the check: its part follows the refund (Paid in today).
SELECT set_config('session_replication_role', 'replica', true);
INSERT INTO public.venue_offline_payments (group_id, method, amount_minor, currency_code, paid_on, request_hash, idempotency_key, till_payment_id)
SELECT '50220000-0000-4000-e000-000000000001', 'till', 400, 'USD', public.t50_today(), repeat('a', 64), 't5022-offer-part', public.t50_id('j_pay');
SELECT set_config('session_replication_role', 'origin', true);
SELECT public.t50_eq((SELECT string_agg(amount_minor::text, ',' ORDER BY refunded_at, amount_minor DESC) FROM public.issue_4490_till_refund_offer_parts(public.t50_id('venue')) WHERE group_id = '50220000-0000-4000-e000-000000000001'),
  '133,133,-133,-133', 'D7 off with each try, and back each time it failed');
SELECT public.t50_give('j');
SELECT public.t50_eq((SELECT sum(amount_minor)::int FROM public.issue_4490_till_refund_offer_parts(public.t50_id('venue')) WHERE group_id = '50220000-0000-4000-e000-000000000001'), 133, 'D7 and off again once given back');
-- A tip on a refund that failed the same day is not given back either.
SELECT public.t50_night();
SELECT public.t50_card('k', NULL, 50, 100), public.t50_refund('k'), public.t50_said('k', 'failed_terminal');
SELECT public.t50_eq(public.t50_given(), '0 0 0|0', 'D8 the tip came back with it');
SELECT public.t50_give('k');
SELECT public.t50_eq(public.t50_given(), '1 900 100|1000', 'D8 and is given once');
-- A refund that was paid, its fee returned, and then came back: the venue keeps the fee.
SELECT public.t50_night();
SELECT public.t50_card('l'), public.t50_refund('l'), public.t50_said('l', 'processed');
SELECT public.t50_fee('l');
SELECT public.t50_said('l', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_line() || ' ' || public.t50_back(), '900|scan_card 900|1 900|900|0 19', 'D9 the fee that came back stays back');
SELECT public.t50_give('l');
SELECT public.t50_eq(public.t50_back() || ' ' || (SELECT count(*) FROM public.venue_till_fee_returns f JOIN public.venue_till_refunds r ON r.id = f.refund_id WHERE r.source_refund_id = public.t50_id('l_ref')), '19 1', 'D9 once, whatever happens next');
SELECT public.t50_eq((SELECT array_agg(has_function_privilege(r, f, 'EXECUTE')) FROM unnest(array['anon', 'authenticated', 'service_role']) r,
  unnest(array['public.issue_5022_till_payment_refund(uuid,uuid)', 'public.issue_5022_refunds_to_sort(uuid)', 'public.issue_5022_day_refund_rows(uuid,date)', 'public.issue_5022_day_fee_returns(uuid,date)']) f), array_fill(false, array[12]), 'D8 nobody calls the parts on their own');
ROLLBACK;
