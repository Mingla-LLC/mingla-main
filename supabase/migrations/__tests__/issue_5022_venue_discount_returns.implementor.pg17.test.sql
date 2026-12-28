-- #5022 D2: a table order gives its discount uses back, exactly once.
-- MINGLA-INVARIANT: I-5022-VENUE-USE-RETURNS | issue #5022 | A refunded or cancelled table order gives its discount use back once.
-- Real PostgreSQL 17, real functions, one transaction, rolled back.
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
SELECT public.t50_service();
-- "status returned/units" of an order's use of a discount.
CREATE FUNCTION public.t50_use(p_order text, p_discount text) RETURNS text LANGUAGE sql AS $f$
  SELECT u.status || ' ' || u.returned_units || '/' || u.units || CASE WHEN u.returned_at IS NOT NULL THEN ' back' ELSE '' END
  FROM public.discount_uses u WHERE u.checkout_ref_id = public.t50_id(p_order) AND u.discount_id = public.t50_id(p_discount) $f$;
CREATE FUNCTION public.t50_refund_all(p_order text) RETURNS void LANGUAGE sql AS $f$
  SELECT public.t50_settle((public.pg_venue_order_mint_refund(public.t50_id(p_order), 'venue_order_venue_approved', 'brand_staff',
    public.t50_id('owner'), 'all of it')->>'refundId')::uuid) $f$;
-- Asks for the code the way checkout does; true when it is still accepted.
CREATE FUNCTION public.t50_code_works(p_ref uuid) RETURNS boolean LANGUAGE sql AS $f$
  SELECT (public.issue_3872_reserve_discount_uses('venue_order', p_ref, public.t50_id('brand'), 'USD',
    jsonb_build_array(jsonb_build_object('lineRef', '001', 'itemKind', 'menu_item', 'itemId', public.t50_id('meal'),
      'listingKind', 'venue_order', 'listingId', public.t50_id('venue'), 'listUnitMinor', 2600, 'qty', 1, 'valueScale', 1,
      'countScale', 1, 'allowed', true, 'tz', 'UTC')),
    'HARMA10', '{"email":"ada@example.com"}', NULL, now() + interval '10 minutes', false)->'quote'->'applied') @>
    jsonb_build_array(jsonb_build_object('discountId', public.t50_id('d_code'))) $f$;
UPDATE public.brand_discounts SET status = 'paused' WHERE id IN (public.t50_id('d_free'), public.t50_id('d_auto'));

-- A. Pay, refund, use the code again.
UPDATE public.brand_discounts SET max_total_uses = 1 WHERE id = public.t50_id('d_code');
SELECT public.t50_order('a', '[{"item":"meal","qty":1,"save":260,"discount":"d_code"}]');
SELECT public.t50_eq(public.t50_use('a', 'd_code'), 'reserved 0/1', 'A1 held while the guest pays');
SELECT public.t50_pay(public.t50_id('a'));
SELECT public.t50_eq(public.t50_use('a', 'd_code'), 'consumed 0/1', 'A2 used once paid');
SELECT public.t50_ok(NOT public.t50_code_works(gen_random_uuid()), 'A3 a one-use code is refused to the next order');
SELECT public.t50_refund_all('a');
SELECT public.t50_eq(public.t50_use('a', 'd_code'), 'consumed 1/1 back', 'A4 the full refund gives it back');
SELECT public.t50_ok(public.t50_code_works('50220000-0000-4000-d000-000000000001'), 'A5 and the code is accepted again');
SELECT public.t50_ok(NOT public.t50_code_works(gen_random_uuid()), 'A6 once: the next order after that is refused');
SELECT public.issue_3872_release_discount_uses('venue_order', '50220000-0000-4000-d000-000000000001');
UPDATE public.brand_discounts SET max_total_uses = NULL WHERE id = public.t50_id('d_code');

-- B. Refund twice, one return.
SELECT public.t50_order('b', '[{"item":"meal","qty":2,"save":520,"discount":"d_code"}]');
SELECT public.t50_pay(public.t50_id('b'));
SELECT public.t50_out(public.t50_id('b'), 1);
SELECT public.t50_settle((public.t50_resolve(public.t50_id('b'), 1, NULL, 'b-1-refund')->>'refundId')::uuid);
SELECT public.t50_eq(public.t50_use('b', 'd_code'), 'consumed 2/2 back', 'B1 refunding the item gives its 2 units back');
CREATE TEMP TABLE t50_back ON COMMIT DROP AS SELECT returned_at FROM public.discount_uses WHERE checkout_ref_id = public.t50_id('b');
UPDATE public.discount_uses SET returned_at = returned_at - interval '1 minute' WHERE checkout_ref_id = public.t50_id('b');
UPDATE public.venue_orders SET payment_status = 'refunded', refunded_amount_cents = total_cents WHERE id = public.t50_id('b');
SELECT public.discount_sync_venue_returns(public.t50_id('b')), public.discount_sync_venue_returns(public.t50_id('b'));
SELECT public.t50_ok(public.t50_use('b', 'd_code') = 'consumed 2/2 back'
  AND (SELECT u.returned_at = b.returned_at - interval '1 minute' FROM public.discount_uses u, t50_back b WHERE u.checkout_ref_id = public.t50_id('b')),
  'B2 refunding the order too, and running the sync twice more, changes nothing: one return, first time kept');

-- C. An item refund gives back that item's units only.
SELECT public.t50_order('c', '[{"item":"meal","qty":2,"save":520,"discount":"d_code"},{"item":"soda","qty":3,"save":90,"discount":"d_code"},{"item":"bread","qty":1}]');
SELECT public.t50_pay(public.t50_id('c'));
SELECT public.t50_out(public.t50_id('c'), 3), public.t50_out(public.t50_id('c'), 2);
SELECT public.t50_resolve(public.t50_id('c'), 3, NULL, 'c-3-refund');
SELECT public.t50_eq(public.t50_use('c', 'd_code'), 'consumed 0/5', 'C1 an item with no discount gives nothing back');
SELECT public.t50_resolve(public.t50_id('c'), 2, NULL, 'c-2-refund');
SELECT public.t50_eq(public.t50_use('c', 'd_code'), 'consumed 3/5', 'C2 the 3 sodas give 3 of 5 back; the use still counts');

-- D. A refund by amount gives nothing back until everything is refunded.
SELECT public.t50_order('d', '[{"item":"meal","qty":1,"save":260,"discount":"d_code"}]');
SELECT public.t50_pay(public.t50_id('d'));
UPDATE public.venue_orders SET payment_status = 'partial_refund', refunded_amount_cents = 2000 WHERE id = public.t50_id('d');
SELECT public.t50_eq(public.t50_use('d', 'd_code'), 'consumed 0/1', 'D1 20.00 of 23.40 back: still used');
UPDATE public.venue_orders SET payment_status = 'refunded', refunded_amount_cents = total_cents WHERE id = public.t50_id('d');
SELECT public.t50_eq(public.t50_use('d', 'd_code'), 'consumed 1/1 back', 'D2 all of it back: returned');

-- E. A swap keeps the use; refunding what it was swapped for gives it back.
SELECT public.t50_order('e', '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"},{"item":"meal","qty":1}]');
SELECT public.t50_pay(public.t50_id('e'));
SELECT public.t50_out(public.t50_id('e'), 1);
SELECT public.t50_resolve(public.t50_id('e'), 1, 'soda', 'e-1-swap');
SELECT public.t50_eq(public.t50_use('e', 'd_free'), 'consumed 0/1', 'E1 swapped, still free, still used');
SELECT public.t50_out(public.t50_id('e'), 3);
SELECT public.t50_resolve(public.t50_id('e'), 3, NULL, 'e-3-refund');
SELECT public.t50_eq(public.t50_use('e', 'd_free'), 'consumed 1/1 back', 'E2 the replacement refunded: returned');

-- F. Cancelled after payment; a free order cancelled.
SELECT public.t50_order('f', '[{"item":"meal","qty":1,"save":260,"discount":"d_code"}]');
SELECT public.t50_pay(public.t50_id('f'));
UPDATE public.venue_orders SET fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('f');
SELECT public.t50_eq(public.t50_use('f', 'd_code'), 'consumed 1/1 back', 'F1 cancelled after payment: returned');
SELECT public.t50_order('g', '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"}]', '{"status":"paid"}');
SELECT public.t50_eq(public.t50_use('g', 'd_free'), 'consumed 0/1', 'F2 a free order uses its discount');
UPDATE public.venue_orders SET fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('g');
SELECT public.t50_eq(public.t50_use('g', 'd_free'), 'consumed 1/1 back', 'F3 and gives it back when cancelled');

-- G. An unpaid staff order.
SELECT public.t50_order('h', '[{"item":"meal","qty":1,"save":520,"discount":"d_auto"}]', '{"path":"venue_collected","source":"staff","use_channel":"staff"}');
SELECT public.t50_eq(public.t50_use('h', 'd_auto'), 'consumed 0/1', 'G1 a staff order records its use before payment');
UPDATE public.venue_orders SET payment_status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('h');
SELECT public.t50_eq(public.t50_use('h', 'd_auto'), 'released 0/1', 'G2 cancelled unpaid: the use never happened');
SELECT public.t50_order('i', '[{"item":"meal","qty":1,"save":520,"discount":"d_auto"}]', '{"path":"venue_collected","source":"staff","use_channel":"staff"}');
UPDATE public.venue_orders SET fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('i');
SELECT public.t50_eq(public.t50_use('i', 'd_auto'), 'released 0/1', 'G3 cancelled from the order list, payment never touched: the same');
SELECT public.t50_order('j', '[{"item":"meal","qty":1,"save":520,"discount":"d_auto"}]', '{"path":"venue_collected","source":"staff","use_channel":"staff"}');
UPDATE public.venue_orders SET payment_status = 'paid', confirmed_at = now() WHERE id = public.t50_id('j');
SELECT public.t50_eq(public.t50_use('j', 'd_auto'), 'consumed 0/1', 'G4 paid at the venue: used');
UPDATE public.venue_orders SET fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('j');
SELECT public.t50_eq(public.t50_use('j', 'd_auto'), 'consumed 1/1 back', 'G5 cancelled after it was paid: returned');

-- H. The Till: void an item, void the round, pay and refund the check.
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'menu', true, NULL, NULL, NULL, 't5022-menu-on', true);
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'till', true, NULL, NULL, NULL, 't5022-till-on', true);
SELECT public.t50_service();
CREATE FUNCTION public.t50_check(p_key text, p_lines jsonb) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_id uuid; v_order uuid;
BEGIN
  v_id := (public.issue_4490_till_open(public.t50_id('venue'), public.t50_id('owner'), NULL, initcap(p_key), NULL, 't5022-open:' || p_key)->>'id')::uuid;
  v_order := public.t50_order(p_key, p_lines, '{"path":"venue_collected","source":"staff","fulfilment":"held","use_channel":"staff"}');
  UPDATE public.venue_orders SET session_id = (SELECT session_id FROM public.venue_till_sales WHERE id = v_id) WHERE id = v_order;
  PERFORM public.issue_4490_till_attach_round(v_id, v_order, public.t50_id('owner'), NULL);
  INSERT INTO t50_ids VALUES (p_key || '_sale', v_id);
END $f$;
CREATE FUNCTION public.t50_ver(p_key text) RETURNS integer LANGUAGE sql AS $f$
  SELECT version FROM public.venue_till_sales WHERE id = public.t50_id(p_key || '_sale') $f$;
SELECT public.t50_check('k', '[{"item":"meal","qty":2,"save":1040,"discount":"d_auto"},{"item":"bread","qty":1,"save":180,"discount":"d_auto"}]');
SELECT public.issue_4490_till_void(public.t50_id('k_sale'), NULL, public.t50_line(public.t50_id('k'), 1), public.t50_id('owner'), 'Changed mind', false, public.t50_ver('k'));
SELECT public.t50_eq(public.t50_use('k', 'd_auto'), 'consumed 2/3', 'H1 a voided item gives its 2 units back');
SELECT public.issue_4490_till_void(public.t50_id('k_sale'), (SELECT id FROM public.venue_till_lines WHERE venue_order_id = public.t50_id('k')), NULL,
  public.t50_id('owner'), 'Changed mind', false, public.t50_ver('k'));
SELECT public.t50_eq(public.t50_use('k', 'd_auto'), 'released 0/3', 'H2 the whole unpaid round voided: the use is back');
SELECT public.t50_check('l', '[{"item":"meal","qty":1,"save":520,"discount":"d_auto"},{"item":"bread","qty":1}]');
SELECT public.issue_4490_till_take_payment(public.t50_id('l_sale'), 'cash', 2980, 0, 2980, public.t50_id('owner'), public.t50_id('owner'), gen_random_uuid(), public.t50_ver('l'));
SELECT public.t50_eq((SELECT state FROM public.venue_till_sales WHERE id = public.t50_id('l_sale')), 'paid', 'H3 a check paid in cash');
SELECT public.t50_eq(public.t50_use('l', 'd_auto'), 'consumed 0/1', 'H4 its use counts');
CREATE FUNCTION public.t50_till_refund(p_key text, p_amount bigint) RETURNS void LANGUAGE sql AS $f$
  SELECT public.issue_4490_till_refund((SELECT id FROM public.venue_till_payments WHERE sale_id = public.t50_id(p_key || '_sale')),
    p_amount, 0, 'Cold food', false, public.t50_id('owner'), public.t50_id('owner'), gen_random_uuid()) $f$;
SELECT public.t50_till_refund('l', 2000);
SELECT public.t50_eq(public.t50_use('l', 'd_auto'), 'consumed 0/1', 'H5 a part refund at the Till gives nothing back');
SELECT public.t50_till_refund('l', 980);
SELECT public.t50_eq(public.t50_use('l', 'd_auto'), 'consumed 1/1 back', 'H6 the rest refunded: returned');

-- I. A tab's rounds follow the bill that paid them.
SELECT public.t50_order('m', '[{"item":"meal","qty":1,"save":520,"discount":"d_auto"}]', '{"path":"venue_collected","source":"staff","use_channel":"staff","status":"paid"}');
SELECT public.t50_order('mbill', '[{"item":"meal","qty":1}]');
UPDATE public.venue_orders SET metadata = '{"tab_settlement":"true"}', session_id = (SELECT session_id FROM public.venue_orders WHERE id = public.t50_id('m')),
  fulfillment_status = 'payment_only' WHERE id = public.t50_id('mbill');
UPDATE public.venue_orders SET metadata = jsonb_build_object('settled_by_venue_order_id', public.t50_id('mbill')) WHERE id = public.t50_id('m');
UPDATE public.venue_orders SET payment_status = 'paid', confirmed_at = now() WHERE id = public.t50_id('mbill');
UPDATE public.venue_orders SET payment_status = 'partial_refund', refunded_amount_cents = 100 WHERE id = public.t50_id('mbill');
SELECT public.t50_eq(public.t50_use('m', 'd_auto'), 'consumed 0/1', 'I1 part of the tab bill refunded: nothing back');
UPDATE public.venue_orders SET payment_status = 'refunded', refunded_amount_cents = total_cents WHERE id = public.t50_id('mbill');
SELECT public.t50_eq(public.t50_use('m', 'd_auto'), 'consumed 1/1 back', 'I2 the tab bill refunded in full: its rounds give theirs back');

-- J. A bank reversal gives nothing back.
SELECT public.t50_order('n', '[{"item":"meal","qty":1,"save":260,"discount":"d_code"}]');
SELECT public.t50_pay(public.t50_id('n'));
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, raw_event, brand_id, venue_order_id, amount, currency, reason, status)
VALUES ('dp_t5022', 'ch_t5022', 'acct_t5022', '{}', public.t50_id('brand'), public.t50_id('n'), 2340, 'USD', 'fraudulent', 'needs_response');
UPDATE public.stripe_disputes SET status = 'lost' WHERE stripe_dispute_id = 'dp_t5022';
SELECT public.discount_sync_venue_returns(public.t50_id('n'));
SELECT public.t50_eq(public.t50_use('n', 'd_code'), 'consumed 0/1', 'J1 the bank took the money back: the use stays used');

-- M. An item refund that fails for good did not give the money back.
CREATE FUNCTION public.t50_refund_state(p_refund uuid, p_state text) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.source_refunds SET buyer_state = p_state WHERE id = p_refund $f$;
SELECT public.t50_order('p', '[{"item":"meal","qty":2,"save":520,"discount":"d_code"},{"item":"soda","qty":1,"save":30,"discount":"d_code"}]');
SELECT public.t50_pay(public.t50_id('p'));
SELECT public.t50_out(public.t50_id('p'), 1), public.t50_out(public.t50_id('p'), 2);
INSERT INTO t50_ids SELECT 'p_refund', (public.t50_resolve(public.t50_id('p'), 1, NULL, 'p-1-refund')->>'refundId')::uuid;
INSERT INTO t50_ids SELECT 'p_refund2', (public.t50_resolve(public.t50_id('p'), 2, NULL, 'p-2-refund')->>'refundId')::uuid;
SELECT public.t50_eq(public.t50_use('p', 'd_code'), 'consumed 3/3 back', 'M1 both items refunded: 3 of 3 back');
SELECT public.t50_refund_state(public.t50_id('p_refund'), 'failed_retryable');
SELECT public.t50_eq(public.t50_use('p', 'd_code'), 'consumed 3/3 back', 'M2 a refund that will be tried again changes nothing');
SELECT public.t50_refund_state(public.t50_id('p_refund'), 'failed_terminal');
SELECT public.t50_eq(public.t50_use('p', 'd_code'), 'consumed 1/3', 'M3 failed for good: its 2 units count as used again, the other item''s 1 stays back');
SELECT public.t50_refund_state(public.t50_id('p_refund'), 'queued');
SELECT public.t50_eq(public.t50_use('p', 'd_code'), 'consumed 3/3 back', 'M4 tried again after all: back');
SELECT public.t50_refund_state(public.t50_id('p_refund'), 'failed_terminal');
UPDATE public.venue_orders SET payment_status = 'refunded', refunded_amount_cents = total_cents WHERE id = public.t50_id('p');
SELECT public.t50_eq(public.t50_use('p', 'd_code'), 'consumed 3/3 back', 'M5 the whole order refunded instead: back');
-- A swapped item whose replacement's refund fails.
SELECT public.t50_order('q', '[{"item":"cocktail","qty":1,"save":700,"discount":"d_code"},{"item":"meal","qty":1}]');
SELECT public.t50_pay(public.t50_id('q'));
SELECT public.t50_out(public.t50_id('q'), 1);
SELECT public.t50_resolve(public.t50_id('q'), 1, 'bread', 'q-1-swap');
SELECT public.t50_out(public.t50_id('q'), 3);
INSERT INTO t50_ids SELECT 'q_refund', (public.t50_resolve(public.t50_id('q'), 3, NULL, 'q-3-refund')->>'refundId')::uuid;
SELECT public.t50_eq(public.t50_use('q', 'd_code'), 'consumed 1/1 back', 'M6 the replacement refunded: back');
SELECT public.t50_refund_state(public.t50_id('q_refund'), 'failed_terminal');
SELECT public.t50_eq(public.t50_use('q', 'd_code'), 'consumed 0/1', 'M7 that refund failed for good: used');

-- N. A full refund that is taken back.
SELECT public.t50_order('s', '[{"item":"meal","qty":1,"save":260,"discount":"d_code"}]');
SELECT public.t50_pay(public.t50_id('s'));
UPDATE public.venue_orders SET payment_status = 'refunded', refunded_amount_cents = total_cents WHERE id = public.t50_id('s');
SELECT public.t50_eq(public.t50_use('s', 'd_code'), 'consumed 1/1 back', 'N1 refunded: back');
UPDATE public.venue_orders SET payment_status = 'paid', refunded_amount_cents = 0 WHERE id = public.t50_id('s');
SELECT public.t50_eq(public.t50_use('s', 'd_code'), 'consumed 0/1', 'N2 paid again: used again');

-- K. Units limits: 5 left counts the returned ones only.
UPDATE public.brand_discounts SET ends_after_count = (SELECT sum(units - returned_units) FROM public.discount_uses
  WHERE discount_id = public.t50_id('d_code') AND status = 'consumed') WHERE id = public.t50_id('d_code');
SELECT public.t50_ok(NOT public.t50_code_works(gen_random_uuid()), 'K1 no units left: refused');
SELECT public.t50_out(public.t50_id('n'), 1);
SELECT public.t50_resolve(public.t50_id('n'), 1, NULL, 'n-1-refund');
SELECT public.t50_ok(public.t50_code_works(gen_random_uuid()), 'K2 one unit returned: one more accepted');

SELECT public.t50_ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) r, pg_proc p
  WHERE p.proname LIKE 'discount_sync_venue_returns%' AND has_function_privilege(r, p.oid, 'EXECUTE')), 'L1 server only');
ROLLBACK;
