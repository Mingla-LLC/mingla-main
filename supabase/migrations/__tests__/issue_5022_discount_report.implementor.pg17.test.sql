-- #5022 D8: the discount report counts what the host kept, one currency at a time.
-- MINGLA-INVARIANT: I-5022-DISCOUNT-REPORT-AFTER-REFUNDS | issue #5022 | The discount report counts money after refunds, one currency at a time.
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
SELECT public.t50_service();
SET LOCAL session_replication_role = replica;
INSERT INTO t50_ids VALUES ('eu', '50220000-0000-4000-d100-000000000001'), ('en', '50220000-0000-4000-d100-000000000002');
INSERT INTO public.events (id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, currency) VALUES
  (public.t50_id('eu'), public.t50_id('brand'), public.t50_id('owner'), 'Dust season', 't5022r-1', 'event', 'scheduled', 'public', 'America/New_York', 'USD'),
  (public.t50_id('en'), public.t50_id('brand'), public.t50_id('owner'), 'Lagos night', 't5022r-2', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN');
-- One discounted ticket order: paid, taken off, given back.
CREATE FUNCTION public.t50_sale(p_name text, p_event text, p_cur text, p_paid bigint, p_off bigint, p_back bigint, p_status text,
  p_email text, p_phone text, p_user uuid, p_at timestamptz) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO t50_ids VALUES (p_name, v);
  INSERT INTO public.orders (id, event_id, buyer_user_id, buyer_email, buyer_phone_e164, total_cents, currency, payment_method, payment_status,
    source, list_subtotal_cents, discount_cents, net_subtotal_cents, buyer_fees_cents, tax_cents, buyer_total_cents, pricing_source,
    refunded_amount_cents, created_at)
  VALUES (v, public.t50_id(p_event), p_user, p_email, p_phone, p_paid, p_cur, CASE WHEN p_email IS NULL THEN 'cash' ELSE 'online_card' END, p_status,
    CASE WHEN p_email IS NULL THEN 'door_sale' ELSE 'online_checkout' END,
    p_paid + p_off, p_off, p_paid, 0, 0, p_paid, 'computed_at_checkout', p_back, p_at);
  IF p_off > 0 THEN
    INSERT INTO public.order_discount_lines (order_kind, order_id, line_ref, discount_id, brand_id, kind, code_snapshot, name_snapshot, value_type,
      value_bps, units, amount_minor, applied_seq, currency)
    VALUES ('ticket', v, 'a', public.t50_id('d_code'), public.t50_id('brand'), 'code', 'HARMA10', 'Harmattan ten', 'percent', 1000, 1, p_off, 1, p_cur);
  END IF;
END $f$;
CREATE FUNCTION public.t50_report() RETURNS jsonb LANGUAGE sql AS
$f$ SELECT public.brand_discount_report(public.t50_id('brand'), now() - interval '10 days', now() + interval '1 minute') $f$;

SELECT public.t50_eq(public.t50_report() - 'currency', '{"orders":0,"revenueCents":0,"amountGivenAwayCents":0,"firstTimeBuyerPercent":0,"discounts":[],"byCurrency":[]}'::jsonb,
  'A1 no orders: every old field is still there');

SELECT public.t50_sale('s1', 'eu', 'USD', 9000, 1000, 0, 'paid', 'one@example.com', '+15550002001', NULL, now() - interval '5 days');
SELECT public.t50_sale('s2', 'eu', 'USD', 9000, 1000, 9000, 'refunded', 'two@example.com', '+15550002002', NULL, now() - interval '5 days');
SELECT public.t50_eq(public.t50_report() - 'byCurrency' - 'discounts' - 'currency',
  '{"orders":1,"revenueCents":9000,"amountGivenAwayCents":1000,"firstTimeBuyerPercent":100.0}'::jsonb, 'A2 an order refunded in full adds nothing');
-- A third refunded: 6,000 kept, two thirds of the 1,000 given away.
SELECT public.t50_sale('s3', 'eu', 'USD', 9000, 1000, 3000, 'partial_refund', 'three@example.com', '+15550002003', NULL, now() - interval '5 days');
SELECT public.t50_ok(r @> '{"orders":2,"revenueCents":15000,"amountGivenAwayCents":1667}', 'A3 a part refund leaves its share')
FROM public.t50_report() r;
-- Everything given back while the row still says part refunded.
SELECT public.t50_sale('s4', 'eu', 'USD', 9000, 1000, 9000, 'partial_refund', 'four@example.com', '+15550002004', NULL, now() - interval '5 days');
SELECT public.t50_ok(r @> '{"orders":2,"revenueCents":15000}', 'A4 whatever its state says, all given back is nothing kept') FROM public.t50_report() r;
-- Free after its discount.
SELECT public.t50_sale('s5', 'eu', 'USD', 0, 2000, 0, 'paid', 'five@example.com', '+15550002005', NULL, now() - interval '5 days');
SELECT public.t50_ok(r @> '{"orders":3,"revenueCents":15000,"amountGivenAwayCents":3667}', 'A5 a free order still counts what was given away') FROM public.t50_report() r;

-- Naira beside dollars.
SELECT public.t50_sale('n1', 'en', 'NGN', 4500000, 500000, 0, 'paid', 'ngn1@example.com', '+2348000000001', NULL, now() - interval '4 days');
SELECT public.t50_sale('n2', 'en', 'NGN', 4500000, 500000, 0, 'paid', 'ngn1@example.com', '+2348000000001', NULL, now() - interval '3 days');
SELECT public.t50_ok(r @> '{"orders":5,"revenueCents":15000,"amountGivenAwayCents":3667,"currency":"USD"}'
  AND r->'discounts'->0 @> '{"orders":5,"amountGivenAwayCents":3667}', 'B1 the old totals stay in the brand''s own currency') FROM public.t50_report() r;
SELECT public.t50_eq((SELECT jsonb_agg(c - 'discounts') FROM jsonb_array_elements(public.t50_report()->'byCurrency') c),
  '[{"currency":"USD","orders":3,"revenueCents":15000,"amountGivenAwayCents":3667,"firstTimeBuyerPercent":100.0},
    {"currency":"NGN","orders":2,"revenueCents":9000000,"amountGivenAwayCents":1000000,"firstTimeBuyerPercent":50.0}]'::jsonb,
  'B2 each currency has its own totals, and a second order is not a new buyer');
SELECT public.t50_ok(r->'discounts'->0 @> '{"name":"Harmattan ten","orders":2,"amountGivenAwayCents":1000000}', 'B3 and its own discounts')
FROM jsonb_array_elements(public.t50_report()->'byCurrency') r WHERE r->>'currency' = 'NGN';

-- Who is new: the same person at a table, by phone or by account.
CREATE FUNCTION public.t50_new(p_name text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT (public.brand_discount_report(public.t50_id('brand'), o.created_at, o.created_at + interval '1 second')->>'firstTimeBuyerPercent')::numeric = 100
  FROM public.orders o WHERE o.id = public.t50_id(p_name) $f$;
INSERT INTO public.reservation_checkout_sessions (id, brand_id, venue_id, reserved_for, party_size, buyer_name, buyer_email, buyer_phone_e164,
  amount_cents, currency, created_via, status, deposit_list_cents, discount_cents, created_at)
SELECT gen_random_uuid(), public.t50_id('brand'), public.t50_id('venue'), now(), 2, 'G', e, p, 2000, 'USD', 'web', st, 2000, 0, now() - interval '9 days'
FROM (VALUES ('dep@example.com', '+15550003001', 'completed'), ('gone@example.com', '+15550003002', 'expired')) v(e, p, st);
SELECT public.t50_sale('w1', 'eu', 'USD', 900, 100, 0, 'paid', 'DEP@example.com ', '+15550004001', NULL, now() - interval '50 hours');
SELECT public.t50_ok(NOT public.t50_new('w1'), 'C1 a table deposit before it: not new');
SELECT public.t50_sale('w2', 'eu', 'USD', 900, 100, 0, 'paid', 'other@example.com', '+15550003001', NULL, now() - interval '49 hours');
SELECT public.t50_ok(NOT public.t50_new('w2'), 'C2 the same phone with another email: not new');
SELECT public.t50_sale('w3', 'eu', 'USD', 900, 100, 0, 'paid', 'gone@example.com', '+15550004003', NULL, now() - interval '48 hours');
SELECT public.t50_ok(public.t50_new('w3'), 'C3 a deposit that was never paid does not count: new');
SELECT public.t50_sale('w4', 'eu', 'USD', 900, 100, 0, 'paid', 'two@example.com', '+15550004004', NULL, now() - interval '47 hours');
SELECT public.t50_ok(public.t50_new('w4'), 'C4 nor does an order refunded in full: new');
SELECT public.t50_sale('w5', 'eu', 'USD', 900, 100, 0, 'paid', 'three@example.com', '+15550004005', NULL, now() - interval '46 hours');
SELECT public.t50_ok(NOT public.t50_new('w5'), 'C5 a part-refunded order does: not new');
SELECT public.t50_sale('w6', 'eu', 'USD', 900, 100, 0, 'paid', NULL, NULL, NULL, now() - interval '45 hours');
SELECT public.t50_ok(NOT public.t50_new('w6'), 'C6 a sale with no name on it is never called new');
SET LOCAL session_replication_role = origin;

-- A real table order, before and after one of its items is given back.
SELECT public.t50_order('v', '[{"item":"meal","qty":1,"save":260,"discount":"d_code"},{"item":"bread","qty":1}]',
  '{"user":"50220000-0000-4000-8000-000000000004","email":"table@example.com"}');
UPDATE public.venue_orders SET created_at = now() - interval '9 days 12 hours' WHERE id = public.t50_id('v');
CREATE FUNCTION public.t50_table() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.brand_discount_report(public.t50_id('brand'), now() - interval '9 days 13 hours', now() - interval '9 days 11 hours') $f$;
SELECT public.t50_eq((public.t50_table()->>'orders')::int, 0, 'D1 a table order not yet paid is not in the report');
SELECT public.t50_pay(public.t50_id('v'));
SELECT public.t50_ok(r @> '{"orders":1,"revenueCents":3240,"amountGivenAwayCents":260,"firstTimeBuyerPercent":100}', 'D2 paid') FROM public.t50_table() r;
SELECT public.t50_out(public.t50_id('v'), 2);
SELECT public.t50_settle((public.t50_resolve(public.t50_id('v'), 2, NULL, 'r-bread')->>'refundId')::uuid);
SELECT public.t50_ok(r @> '{"orders":1,"revenueCents":2340}', 'D3 a part-refunded table order stays, with what is left') FROM public.t50_table() r;
SET LOCAL session_replication_role = replica;
SELECT public.t50_sale('w7', 'eu', 'USD', 900, 100, 0, 'paid', 'new@example.com', '+15550004007', public.t50_id('buyer'), now() - interval '44 hours');
SET LOCAL session_replication_role = origin;
SELECT public.t50_ok(NOT public.t50_new('w7'), 'D4 the same account bought at a table before: not new');

-- Only currencies other than the brand's own.
SELECT public.t50_ok(r @> '{"currency":"NGN","orders":1,"revenueCents":4500000}', 'E1 with nothing in its own currency the old totals say the one they hold')
FROM public.brand_discount_report(public.t50_id('brand'), now() - interval '73 hours', now() - interval '71 hours') r;

-- A tab closed in cash with one of its rounds cancelled before that.
SELECT public.t50_order(k, '[{"item":"meal","qty":1,"save":520,"discount":"d_auto"}]', '{"path":"venue_collected","source":"staff","use_channel":"staff"}') FROM unnest(ARRAY['kept', 'dropped', 'late']) k;
UPDATE public.venue_orders SET session_id = (SELECT session_id FROM public.venue_orders WHERE id = public.t50_id('kept')) WHERE id IN (public.t50_id('dropped'), public.t50_id('late'));
UPDATE public.venue_orders SET created_at = now() - interval '8 days 12 hours' WHERE id IN (public.t50_id('kept'), public.t50_id('dropped'), public.t50_id('late'));
UPDATE public.venue_order_sessions SET tab_state = 'open', opened_by_user_id = public.t50_id('owner') WHERE id = (SELECT session_id FROM public.venue_orders WHERE id = public.t50_id('kept'));
CREATE FUNCTION public.t50_tab() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.brand_discount_report(public.t50_id('brand'), now() - interval '8 days 13 hours', now() - interval '8 days 11 hours') $f$;
CREATE FUNCTION public.t50_brief(p_key text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', m->>'status', m->>'paidMinor', m->>'dueMinor', m->>'refundedMinor', m->>'totalMinor')
  FROM (SELECT public.order_money_lines('venue_order', ARRAY[public.t50_id(p_key)]) -> public.t50_id(p_key)::text) x(m) $f$;
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.biz_venue_order_transition(public.t50_id('dropped'), 'cancelled', NULL);
SELECT public.t50_service();
SELECT public.t50_eq(public.t50_brief('dropped'), 'cancelled 0 0 0 2080', 'G1 a cancelled round owes nothing');
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.biz_venue_tab_close((SELECT session_id FROM public.venue_orders WHERE id = public.t50_id('kept')), 'venue_collected');
SELECT public.t50_service();
SELECT public.t50_eq((SELECT payment_status || ' ' || fulfillment_status FROM public.venue_orders WHERE id = public.t50_id('dropped')), 'cancelled cancelled', 'G2 closing the tab in cash never marks it paid');
SELECT public.t50_eq(public.t50_brief('dropped'), 'cancelled 0 0 0 2080', 'G3 but nobody paid for it');
SELECT public.t50_eq(public.t50_brief('kept'), 'paid 2080 0 0 2080', 'G4 the round that was served is paid');
SELECT public.t50_ok(r @> '{"orders":2,"revenueCents":4160,"amountGivenAwayCents":1040}', 'G5 the report leaves the cancelled round out') FROM public.t50_tab() r;
-- Cancelled after it was paid: the money was taken, and the order has no refund.
UPDATE public.venue_orders SET fulfillment_status = 'cancelled', cancelled_at = confirmed_at + interval '1 minute' WHERE id = public.t50_id('late');
SELECT public.t50_ok(public.t50_brief('late') = 'paid 2080 0 0 2080' AND (public.t50_tab()->>'orders')::int = 2, 'G6 a round cancelled after it was paid still counts as paid');
-- A free guest order, served and cancelled.
SELECT public.t50_order(k, '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"}]', '{"status":"paid"}') FROM unnest(ARRAY['free1', 'free2']) k;
UPDATE public.venue_orders SET created_at = now() - interval '7 days 12 hours' WHERE id IN (public.t50_id('free1'), public.t50_id('free2'));
UPDATE public.venue_orders SET fulfillment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('free2');
SELECT public.t50_ok(r @> '{"orders":1,"revenueCents":0,"amountGivenAwayCents":1400}', 'G7 a cancelled free order gave nothing away')
FROM public.brand_discount_report(public.t50_id('brand'), now() - interval '7 days 13 hours', now() - interval '7 days 11 hours') r;

-- Who may read it: as before.
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.t50_ok((public.t50_report()->>'orders')::int > 0, 'F1 the owner reads it');
SELECT public.t50_as(public.t50_id('stranger'));
SELECT public.t50_raises('SELECT public.t50_report()', 'insufficient_permission', 'F2 a stranger does not');
SELECT public.t50_as(public.t50_id('owner2'));
SELECT public.t50_raises('SELECT public.t50_report()', 'insufficient_permission', 'F3 nor another brand''s owner');
SELECT public.t50_as(NULL);
SELECT public.t50_raises('SELECT public.brand_discount_report(NULL, now(), now())', 'permission denied', 'F4 nor a signed-out caller');
ROLLBACK;
