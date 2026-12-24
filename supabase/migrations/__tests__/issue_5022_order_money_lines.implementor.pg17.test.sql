-- #5022 D5: one money shape for every order kind, and who may read it.
-- MINGLA-INVARIANT: I-5022-ORDER-MONEY-ADDS-UP | issue #5022 | For every order kind list - reductions = items and items + service + fees and tax + tip = total, and only the host team, the buyer or the order link can read it.
-- Real PostgreSQL 17, real functions, one transaction, rolled back. The six
-- payloads below are the examples in
-- packages/offering-rendering/orderMoneyLines.examples.json (a Deno test keeps
-- the two the same).
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
SET LOCAL TIME ZONE 'UTC';
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'menu', true, NULL, NULL, NULL, 't5022-menu-on', true);
SELECT public.issue_4490_set_venue_feature(public.t50_id('venue'), 'till', true, NULL, NULL, NULL, 't5022-till-on', true);
SELECT public.t50_service();
CREATE FUNCTION public.t50_money(p_kind text, p_id uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.order_money_lines(p_kind, ARRAY[p_id]) -> p_id::text $f$;
-- The sums every payload keeps.
CREATE FUNCTION public.t50_adds_up(p jsonb) RETURNS boolean LANGUAGE sql AS $f$
  SELECT (p->>'listMinor')::bigint - (p->>'reductionMinor')::bigint = (p->>'itemsMinor')::bigint
    AND (p->>'itemsMinor')::bigint + (p->>'serviceMinor')::bigint + (p->>'feesAndTaxMinor')::bigint + (p->>'tipMinor')::bigint = (p->>'totalMinor')::bigint
    AND COALESCE((SELECT sum((r->>'amountMinor')::bigint) FROM jsonb_array_elements(p->'reductions') r), 0) = (p->>'reductionMinor')::bigint
    AND COALESCE((SELECT sum((i->>'amountMinor')::bigint) FROM jsonb_array_elements(p->'items') i), 0) + (p->>'takenOffMinor')::bigint = (p->>'itemsMinor')::bigint
    AND (p->>'refundedMinor')::bigint <= (p->>'paidMinor')::bigint
    AND (p->>'paidMinor')::bigint + (p->>'dueMinor')::bigint <= (p->>'totalMinor')::bigint
    AND (p->>'feesAndTaxMinor')::bigint >= 0 AND (p->>'takenOffMinor')::bigint >= 0 $f$;
CREATE FUNCTION public.t50_same(p_name text, p_got jsonb, p_want jsonb) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_ok(public.t50_adds_up(p_got), p_name || ' adds up');
  PERFORM public.t50_eq(p_got, p_want, p_name || ' payload');
END $f$;

-- ── Seeds the builder only reads: rows as checkout, the door and stays leave
--    them, without running those flows. ──
SET LOCAL session_replication_role = replica;
INSERT INTO t50_ids VALUES
  ('event', '50220000-0000-4000-d000-000000000001'), ('ga', '50220000-0000-4000-d000-000000000011'),
  ('door', '50220000-0000-4000-d000-000000000012'), ('trip', '50220000-0000-4000-d000-000000000013'),
  ('t1', '50220000-0000-4000-e000-000000000001'), ('t2', '50220000-0000-4000-e000-000000000002'),
  ('t3', '50220000-0000-4000-e000-000000000003'), ('t4', '50220000-0000-4000-e000-000000000004'),
  ('t5', '50220000-0000-4000-e000-000000000005'), ('t6', '50220000-0000-4000-e000-000000000006'),
  ('stay', '50220000-0000-4000-e000-000000000011'), ('hire', '50220000-0000-4000-e000-000000000012'),
  ('dep', '50220000-0000-4000-e000-000000000021'), ('d_third', '50220000-0000-4000-c000-000000000009');
INSERT INTO public.brand_discounts (id, brand_id, kind, name, value_type, value_minor, currency, scope_kind, combines_with, status, created_by)
VALUES (public.t50_id('d_third'), public.t50_id('brand'), 'automatic', 'Early friends', 'amount', 250, 'USD', 'brand', 'any', 'active', public.t50_id('owner'));
INSERT INTO public.events (id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, currency) VALUES
  (public.t50_id('event'), public.t50_id('brand'), public.t50_id('owner'), 'Dust season', 't5022-event', 'event', 'scheduled', 'public', 'America/New_York', 'USD');
INSERT INTO public.ticket_types (id, event_id, name, price_cents, currency, is_free, quantity_total) VALUES
  (public.t50_id('ga'), public.t50_id('event'), 'General', 5000, 'USD', false, 100),
  (public.t50_id('door'), public.t50_id('event'), 'Door', 2000, 'USD', false, 100),
  (public.t50_id('trip'), public.t50_id('event'), 'Shared room', 120000, 'USD', false, 100);
INSERT INTO public.orders (id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone_e164, total_cents, currency, payment_method,
  payment_status, source, is_door_sale, door_payment_method, installment_plan_root, list_subtotal_cents, discount_cents, net_subtotal_cents,
  buyer_fees_cents, tax_cents, buyer_total_cents, pricing_source, refunded_amount_cents) VALUES
  -- Two tickets, three reductions, an extra, fees and tax, part refunded.
  (public.t50_id('t1'), public.t50_id('event'), public.t50_id('buyer'), 'ada@example.com', 'Ada', '+15550001111', 8200, 'USD', 'online_card',
   'partial_refund', 'online_checkout', false, NULL, false, 11200, 3000, 8200, 369, 700, 9269, 'computed_at_checkout', 2000),
  (public.t50_id('t2'), public.t50_id('event'), NULL, NULL, 'Walk in', NULL, 6000, 'USD', 'cash',
   'paid', 'door_sale', true, 'cash', false, 6000, 0, 6000, 0, 0, 6000, 'computed_at_checkout', 0),
  -- A plan: the order row holds the first payment only.
  (public.t50_id('t3'), public.t50_id('event'), public.t50_id('buyer'), 'ada@example.com', 'Ada', '+15550001111', 27000, 'USD', 'online_card',
   'paid', 'online_checkout', false, NULL, true, 30000, 3000, 27000, 0, 0, 27000, 'computed_at_checkout', 0),
  -- From before the totals were stored.
  (public.t50_id('t4'), public.t50_id('event'), NULL, 'old@example.com', 'Old', '+15550001112', 10450, 'USD', 'online_card',
   'paid', 'online_checkout', false, NULL, false, NULL, 0, NULL, NULL, NULL, NULL, NULL, 0),
  -- Refunded in full; and a reduction whose named lines no longer match.
  (public.t50_id('t5'), public.t50_id('event'), NULL, 'ref@example.com', 'Ref', '+15550001113', 4500, 'USD', 'online_card',
   'refunded', 'online_checkout', false, NULL, false, 5000, 500, 4500, 0, 0, 4500, 'computed_at_checkout', 4500);
-- A guest-list ticket.
INSERT INTO public.orders (id, event_id, buyer_email, buyer_name, total_cents, currency, payment_method, payment_status, source, comp_request_key)
VALUES (public.t50_id('t6'), public.t50_id('event'), 'guest@example.com', 'Guest', 0, 'USD', 'free', 'paid', 'comp', 't5022-comp');
INSERT INTO public.order_line_items (id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents, list_unit_price_cents, discount_cents) VALUES
  ('50220000-0000-4000-e100-000000000001', public.t50_id('t1'), public.t50_id('ga'), 2, 3500, 7000, 5000, 3000),
  ('50220000-0000-4000-e100-000000000002', public.t50_id('t2'), public.t50_id('door'), 3, 2000, 6000, 2000, 0),
  ('50220000-0000-4000-e100-000000000003', public.t50_id('t3'), public.t50_id('trip'), 1, 108000, 108000, 120000, 12000),
  ('50220000-0000-4000-e100-000000000004', public.t50_id('t4'), public.t50_id('ga'), 2, 5000, 10000, NULL, 0),
  ('50220000-0000-4000-e100-000000000005', public.t50_id('t5'), public.t50_id('ga'), 1, 4500, 4500, 5000, 500),
  ('50220000-0000-4000-e100-000000000006', public.t50_id('t6'), public.t50_id('ga'), 1, 0, 0, 0, 0);
-- Buy X, get Y: one free ticket with the paid ones.
INSERT INTO public.order_line_items (id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents, list_unit_price_cents,
  discount_cents, free_with_line_item_id, offer_discount_id) VALUES
  ('50220000-0000-4000-e100-000000000007', public.t50_id('t2'), public.t50_id('door'), 1, 0, 0, 0, 0,
   '50220000-0000-4000-e100-000000000002', public.t50_id('d_auto'));
INSERT INTO public.order_add_on_line_items (id, order_id, ticket_add_on_id, ticket_type_id, add_on_name_at_order, ticket_type_name_at_order,
  quantity, unit_price_cents, total_cents) VALUES
  ('50220000-0000-4000-e200-000000000001', public.t50_id('t1'), gen_random_uuid(), public.t50_id('ga'), 'Parking', 'General', 1, 1200, 1200);
INSERT INTO public.order_discount_lines (order_kind, order_id, line_ref, discount_id, brand_id, kind, code_snapshot, name_snapshot, value_type,
  value_bps, units, amount_minor, applied_seq, currency) VALUES
  ('ticket', public.t50_id('t1'), 'a', public.t50_id('d_code'), public.t50_id('brand'), 'code', 'HARMA10', 'Harmattan ten', 'percent', 1000, 2, 1000, 1, 'USD'),
  ('ticket', public.t50_id('t1'), 'a', public.t50_id('d_auto'), public.t50_id('brand'), 'automatic', NULL, 'Happy hour', 'percent', 2000, 2, 1500, 2, 'USD'),
  ('ticket', public.t50_id('t1'), 'a', public.t50_id('d_third'), public.t50_id('brand'), 'automatic', NULL, 'Early friends', 'amount', NULL, 2, 500, 3, 'USD'),
  ('ticket', public.t50_id('t3'), 'a', public.t50_id('d_code'), public.t50_id('brand'), 'code', 'HARMA10', 'Harmattan ten', 'percent', 1000, 1, 12000, 1, 'USD'),
  ('ticket', public.t50_id('t5'), 'a', public.t50_id('d_code'), public.t50_id('brand'), 'code', 'HARMA10', 'Harmattan ten', 'percent', 1000, 1, 499, 1, 'USD');
-- Four payments of 27,000; the later ones carry 800 of fees each. One is
-- collected, and one row was replaced by another (it was never owed).
INSERT INTO public.order_installments (order_id, ordinal, amount_cents, buyer_total_cents, currency, due_at, status, collected_at, superseded_at,
  stripe_payment_intent_id) VALUES
  (public.t50_id('t3'), 1, 27000, 27800, 'USD', '2029-05-01T09:00Z', 'collected', now(), NULL, 'pi_t5022_plan1'),
  (public.t50_id('t3'), 2, 27000, 27800, 'USD', '2029-06-01T09:00Z', 'scheduled', NULL, NULL, NULL),
  (public.t50_id('t3'), 3, 27000, 27800, 'USD', '2029-07-01T09:00Z', 'scheduled', NULL, NULL, NULL),
  (public.t50_id('t3'), 4, 54000, 55600, 'USD', '2029-06-01T09:00Z', 'superseded', NULL, now(), NULL);
INSERT INTO public.ticket_checkout_sessions (id, event_id, brand_id, order_id, buyer_name, buyer_email, buyer_phone_e164, status, total_cents,
  currency, idempotency_key, buyer_status_token_hash, expires_at)
SELECT gen_random_uuid(), public.t50_id('event'), public.t50_id('brand'), public.t50_id('t1'), 'Ada', 'ada@example.com', '+15550001111', 'paid_completed',
  8200, 'USD', 't5022-s1', encode(extensions.digest('ada-link', 'sha256'), 'hex'), now();
-- A stay with a deposit paid, and a table booked by the hour.
INSERT INTO public.stay_quotes (id, user_id, actor_key_hash, venue_id, brand_id, currency_code, mode, status, source_subtotal_minor, fee_total_minor,
  tax_total_minor, total_minor, request_hash, price_revision_set_hash, inventory_revision_set_hash, policy_snapshot_hash, idempotency_key,
  expires_at, created_at, consumed_at)
SELECT public.t50_id(k), public.t50_id('buyer'), repeat('a', 64), public.t50_id('venue'), public.t50_id('brand'), 'USD', 'instant', 'consumed',
  s, f, x, s + f + x, repeat('b', 64), repeat('b', 64), repeat('b', 64), repeat('b', 64), 't5022-quote-' || k, now() + interval '1 hour', now(), now()
FROM (VALUES ('stay', 40000, 2500, 3400), ('hire', 6000, 0, 0)) v(k, s, f, x);
INSERT INTO public.stay_quote_lines (quote_id, offering_id, kind, confirmation_mode, room_check_in, room_check_out, room_quantity, adults, base_minor,
  fee_minor, tax_minor, total_minor, price_version_id, policy_version_id, offering_version, inventory_snapshot, offering_snapshot, price_snapshot, policy_snapshot)
VALUES (public.t50_id('stay'), gen_random_uuid(), 'room', 'instant', '2029-06-10', '2029-06-12', 1, 2, 40000, 2500, 3400, 45900, gen_random_uuid(),
  gen_random_uuid(), 1, '{}', '{"name":"Courtyard room"}', '{}', '{}');
INSERT INTO public.stay_reservation_groups (id, public_reference, quote_id, user_id, actor_key_hash, venue_id, brand_id, currency_code, mode, state,
  guest_snapshot, source_subtotal_minor, fee_total_minor, tax_total_minor, total_minor, idempotency_key, request_hash, deposit_minor, balance_due_at,
  buyer_token_hash, payment_collection)
SELECT public.t50_id(k), 'ST-' || r, public.t50_id(k), public.t50_id('buyer'), repeat('a', 64), public.t50_id('venue'), public.t50_id('brand'), 'USD',
  'instant', 'confirmed', '{}', s, f, x, s + f + x, 't5022-group-' || k, repeat('c', 64), d, due, extensions.digest(k || '-link', 'sha256'), c
FROM (VALUES ('stay', repeat('A', 20), 40000, 2500, 3400, 10000, '2029-06-01T09:00Z'::timestamptz, 'mingla'),
             ('hire', repeat('B', 20), 6000, 0, 0, NULL, NULL, 'till')) v(k, r, s, f, x, d, due, c);
INSERT INTO public.stay_payment_attempts (group_id, provider, attempt_ordinal, amount_minor, currency_code, state, idempotency_key, request_hash,
  succeeded_at, stage) VALUES
  (public.t50_id('stay'), 'stripe', 1, 10000, 'USD', 'failed', 't5022-pay-0', repeat('d', 64), NULL, 'deposit'),
  (public.t50_id('stay'), 'stripe', 2, 10000, 'USD', 'succeeded', 't5022-pay-1', repeat('d', 64), now(), 'deposit');
INSERT INTO public.reservation_checkout_sessions (id, brand_id, venue_id, reserved_for, party_size, buyer_name, buyer_email, buyer_phone_e164,
  amount_cents, currency, created_via, consumer_user_id, buyer_status_token_hash, status, deposit_list_cents, discount_cents) VALUES
  (public.t50_id('dep'), public.t50_id('brand'), public.t50_id('venue'), now(), 4, 'Ada', 'ada@example.com', '+15550001111', 1881, 'USD', 'web',
   public.t50_id('buyer'), encode(extensions.digest('dep-link', 'sha256'), 'hex'), 'completed', 2000, 200);
INSERT INTO t50_ids VALUES ('table', '50220000-0000-4000-e000-000000000022');
INSERT INTO public.reservations (id, brand_id, venue_id, reserved_for, party_size, consumer_user_id)
VALUES (public.t50_id('table'), public.t50_id('brand'), public.t50_id('venue'), now(), 4, public.t50_id('buyer'));
UPDATE public.reservation_checkout_sessions SET reservation_id = public.t50_id('table') WHERE id = public.t50_id('dep');
INSERT INTO public.order_discount_lines (order_kind, order_id, discount_id, brand_id, kind, code_snapshot, name_snapshot, value_type, value_bps,
  units, amount_minor, applied_seq, currency) VALUES
  ('reservation_deposit', public.t50_id('dep'), public.t50_id('d_code'), public.t50_id('brand'), 'code', 'HARMA10', 'Harmattan ten', 'percent', 1000, 1, 200, 1, 'USD');
SET LOCAL session_replication_role = origin;

-- ── The six examples ──
SELECT public.t50_same('ticket', public.t50_money('ticket', public.t50_id('t1')),
$example${
  "version": 1,
  "kind": "ticket",
  "id": "50220000-0000-4000-e000-000000000001",
  "currency": "USD",
  "status": "partial_refund",
  "items": [
    {"name": "General", "quantity": 2, "listMinor": 10000, "reductionMinor": 3000, "amountMinor": 7000, "addOn": false, "free": false},
    {"name": "Parking", "quantity": 1, "listMinor": 1200, "reductionMinor": 0, "amountMinor": 1200, "addOn": true, "free": false}
  ],
  "listMinor": 11200,
  "reductions": [
    {"name": "Harmattan ten", "code": "HARMA10", "amountMinor": 1000},
    {"name": "Happy hour", "code": null, "amountMinor": 1500},
    {"name": "Early friends", "code": null, "amountMinor": 500}
  ],
  "reductionMinor": 3000,
  "itemsMinor": 8200,
  "takenOffMinor": 0,
  "serviceMinor": 0,
  "feesAndTaxMinor": 1069,
  "tipMinor": 0,
  "totalMinor": 9269,
  "paidMinor": 9269,
  "dueMinor": 0,
  "refundedMinor": 2000,
  "nextPayment": null
}$example$);
SELECT public.t50_same('doorSale', public.t50_money('ticket', public.t50_id('t2')),
$example${
  "version": 1,
  "kind": "ticket",
  "id": "50220000-0000-4000-e000-000000000002",
  "currency": "USD",
  "status": "paid",
  "items": [
    {"name": "Door", "quantity": 3, "listMinor": 6000, "reductionMinor": 0, "amountMinor": 6000, "addOn": false, "free": false},
    {"name": "Door", "quantity": 1, "listMinor": 0, "reductionMinor": 0, "amountMinor": 0, "addOn": false, "free": true}
  ],
  "listMinor": 6000,
  "reductions": [],
  "reductionMinor": 0,
  "itemsMinor": 6000,
  "takenOffMinor": 0,
  "serviceMinor": 0,
  "feesAndTaxMinor": 0,
  "tipMinor": 0,
  "totalMinor": 6000,
  "paidMinor": 6000,
  "dueMinor": 0,
  "refundedMinor": 0,
  "nextPayment": null
}$example$);
SELECT public.t50_same('paymentPlan', public.t50_money('ticket', public.t50_id('t3')),
$example${
  "version": 1,
  "kind": "ticket",
  "id": "50220000-0000-4000-e000-000000000003",
  "currency": "USD",
  "status": "paid",
  "items": [
    {"name": "Shared room", "quantity": 1, "listMinor": 120000, "reductionMinor": 12000, "amountMinor": 108000, "addOn": false, "free": false}
  ],
  "listMinor": 120000,
  "reductions": [
    {"name": "Harmattan ten", "code": "HARMA10", "amountMinor": 12000}
  ],
  "reductionMinor": 12000,
  "itemsMinor": 108000,
  "takenOffMinor": 0,
  "serviceMinor": 0,
  "feesAndTaxMinor": 2400,
  "tipMinor": 0,
  "totalMinor": 110400,
  "paidMinor": 54800,
  "dueMinor": 55600,
  "refundedMinor": 0,
  "nextPayment": {"dueAt": "2029-06-01T09:00:00+00:00", "amountMinor": 27800}
}$example$);

-- A table order: a free cocktail, a meal at 10% off, bread sold out after
-- payment (refunded: 900 and its 10% service), 10% service and a tip.
SELECT public.t50_order('v', '[{"item":"cocktail","qty":1,"save":1400,"discount":"d_free"},{"item":"meal","qty":1,"save":260,"discount":"d_code"},{"item":"bread","qty":1}]',
  '{"sc_bps":1000,"tip":500,"user":"50220000-0000-4000-8000-000000000004"}');
SELECT public.t50_pay(public.t50_id('v'));
SELECT public.t50_out(public.t50_id('v'), 3);
SELECT public.t50_settle((public.t50_resolve(public.t50_id('v'), 3, NULL, 'v-bread')->>'refundId')::uuid);
SELECT public.t50_same('tableOrder', public.t50_money('venue_order', public.t50_id('v')) || '{"id":"50220000-0000-4000-e000-000000000031"}',
$example${
  "version": 1,
  "kind": "venue_order",
  "id": "50220000-0000-4000-e000-000000000031",
  "currency": "USD",
  "status": "partial_refund",
  "items": [
    {"name": "Cocktail", "quantity": 1, "listMinor": 1400, "reductionMinor": 1400, "amountMinor": 0, "addOn": false, "free": false},
    {"name": "Meal", "quantity": 1, "listMinor": 2600, "reductionMinor": 260, "amountMinor": 2340, "addOn": false, "free": false}
  ],
  "listMinor": 4900,
  "reductions": [
    {"name": "Free drink", "code": null, "amountMinor": 1400},
    {"name": "Harmattan ten", "code": "HARMA10", "amountMinor": 260}
  ],
  "reductionMinor": 1660,
  "itemsMinor": 3240,
  "takenOffMinor": 900,
  "serviceMinor": 324,
  "feesAndTaxMinor": 0,
  "tipMinor": 500,
  "totalMinor": 4064,
  "paidMinor": 4064,
  "dueMinor": 0,
  "refundedMinor": 990,
  "nextPayment": null
}$example$);

-- A till check: a discounted round, a table by the hour, a deposit already
-- paid, and 2,000 in cash with a tip.
SELECT public.t50_order('r', '[{"item":"cocktail","qty":2,"save":560,"discount":"d_auto"},{"item":"meal","qty":1}]',
  '{"path":"venue_collected","source":"staff","use_channel":"staff","sc_bps":1000}');
INSERT INTO t50_ids SELECT 'sale', sale_id FROM public.venue_till_lines WHERE venue_order_id = public.t50_id('r');
SET LOCAL session_replication_role = replica;
INSERT INTO public.venue_till_lines (sale_id, kind, stay_group_id, reservation_id, amount_minor, label_snapshot, state, created_at) VALUES
  (public.t50_id('sale'), 'by_the_hour', public.t50_id('hire'), NULL, 6000, 'Table 4, 2 hours', 'held', now() + interval '1 second'),
  (public.t50_id('sale'), 'deposit_credit', NULL, gen_random_uuid(), 1800, 'Table deposit', 'held', now() + interval '2 seconds');
SET LOCAL session_replication_role = origin;
SELECT public.issue_4490_till_reprice(public.t50_id('sale'));
SELECT public.issue_4490_till_take_payment(public.t50_id('sale'), 'cash', 2000, 300, 5000, public.t50_id('owner'), public.t50_id('owner'),
  gen_random_uuid(), (SELECT version FROM public.venue_till_sales WHERE id = public.t50_id('sale')));
SELECT public.t50_same('tillCheck', public.t50_money('till', public.t50_id('sale')) || '{"id":"50220000-0000-4000-e000-000000000041"}',
$example${
  "version": 1,
  "kind": "till",
  "id": "50220000-0000-4000-e000-000000000041",
  "currency": "USD",
  "status": "open",
  "items": [
    {"name": "Cocktail", "quantity": 2, "listMinor": 2800, "reductionMinor": 560, "amountMinor": 2240, "addOn": false, "free": false},
    {"name": "Meal", "quantity": 1, "listMinor": 2600, "reductionMinor": 0, "amountMinor": 2600, "addOn": false, "free": false},
    {"name": "Table 4, 2 hours", "quantity": 1, "listMinor": 6000, "reductionMinor": 0, "amountMinor": 6000, "addOn": false, "free": false}
  ],
  "listMinor": 11400,
  "reductions": [
    {"name": "Happy hour", "code": null, "amountMinor": 560}
  ],
  "reductionMinor": 560,
  "itemsMinor": 10840,
  "takenOffMinor": 0,
  "serviceMinor": 484,
  "feesAndTaxMinor": 0,
  "tipMinor": 300,
  "totalMinor": 11624,
  "paidMinor": 4100,
  "dueMinor": 7524,
  "refundedMinor": 0,
  "nextPayment": null
}$example$);
SELECT public.t50_same('stay', public.t50_money('stay', public.t50_id('stay')),
$example${
  "version": 1,
  "kind": "stay",
  "id": "50220000-0000-4000-e000-000000000011",
  "currency": "USD",
  "status": "confirmed",
  "items": [
    {"name": "Courtyard room", "quantity": 1, "listMinor": 40000, "reductionMinor": 0, "amountMinor": 40000, "addOn": false, "free": false}
  ],
  "listMinor": 40000,
  "reductions": [],
  "reductionMinor": 0,
  "itemsMinor": 40000,
  "takenOffMinor": 0,
  "serviceMinor": 0,
  "feesAndTaxMinor": 5900,
  "tipMinor": 0,
  "totalMinor": 45900,
  "paidMinor": 10000,
  "dueMinor": 35900,
  "refundedMinor": 0,
  "nextPayment": {"dueAt": "2029-06-01T09:00:00+00:00", "amountMinor": 35900}
}$example$);

-- ── Other shapes ──
SELECT public.t50_ok(public.t50_adds_up(m) AND m @> '{"listMinor":2000,"reductionMinor":200,"itemsMinor":1800,"feesAndTaxMinor":81,"totalMinor":1881,"paidMinor":1881,"dueMinor":0}',
  'B1 a table deposit with a code and fees') FROM public.t50_money('reservation_deposit', public.t50_id('dep')) m;
SELECT public.t50_ok(public.t50_adds_up(m) AND m @> '{"itemsMinor":10000,"feesAndTaxMinor":450,"totalMinor":10450,"paidMinor":10450,"takenOffMinor":0}',
  'B2 an order from before the totals were stored') FROM public.t50_money('ticket', public.t50_id('t4')) m;
SELECT public.t50_ok(public.t50_adds_up(m) AND m @> '{"reductions":[{"name":"Discount","amountMinor":500}],"paidMinor":4500,"refundedMinor":4500,"dueMinor":0}',
  'B3 names that do not add up become one plain reduction; refunded in full owes nothing') FROM public.t50_money('ticket', public.t50_id('t5')) m;
SELECT public.t50_ok(public.t50_adds_up(m) AND m @> '{"totalMinor":0,"paidMinor":0,"dueMinor":0,"reductions":[]}', 'B4 a guest-list ticket')
FROM public.t50_money('ticket', public.t50_id('t6')) m;
SELECT public.t50_ok(public.t50_adds_up(m) AND (m->>'paidMinor')::bigint + (m->>'dueMinor')::bigint = 6000, 'B5 a table paid at the till: paid and still due make its price')
FROM public.t50_money('stay', public.t50_id('hire')) m;
UPDATE public.orders SET payment_status = 'cancelled', cancelled_at = now() WHERE id = public.t50_id('t3');
SELECT public.t50_ok(m @> '{"dueMinor":0,"totalMinor":110400,"nextPayment":null}', 'B6 a cancelled booking owes nothing more')
FROM public.t50_money('ticket', public.t50_id('t3')) m;
-- An unpaid round, then one of its items taken off before payment: gone from the order.
SELECT public.t50_order('w', '[{"item":"meal","qty":1},{"item":"soda","qty":1}]', '{"path":"venue_collected","source":"staff"}');
SELECT public.t50_ok(m @> '{"totalMinor":2900,"paidMinor":0,"dueMinor":2900}', 'B7 an unpaid order is all still due') FROM public.t50_money('venue_order', public.t50_id('w')) m;
SELECT public.t50_eq((public.order_money_lines('ticket', ARRAY[public.t50_id('t1')], false) -> public.t50_id('t1')::text) ? 'items', false, 'B8 a list can leave the items out');
SELECT public.t50_raises($q$SELECT public.order_money_lines('nope', '{}')$q$, 'order_money_kind_unknown', 'B9 an unknown kind is refused');
SELECT public.t50_raises($q$SELECT public.order_money_lines('ticket', (SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 201)))$q$, 'order_money_too_many', 'B10 so is a list over 200');

-- ── Who may read it ──
SELECT set_config('t50.v', public.t50_id('v')::text, true), set_config('t50.sale', public.t50_id('sale')::text, true);
CREATE FUNCTION public.t50_seen(p_door text, p_kind text, VARIADIC p_ids uuid[]) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  IF p_door = 'biz' THEN v := public.biz_order_money_lines(p_kind, p_ids); ELSE v := public.my_order_money_lines(p_kind, p_ids); END IF;
  RETURN (SELECT count(*) FROM jsonb_object_keys(v));
END $f$;
GRANT EXECUTE ON FUNCTION public.t50_seen(text, text, uuid[]) TO PUBLIC;
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.t50_ok(public.t50_seen('biz', 'ticket', public.t50_id('t1'), public.t50_id('t2'), gen_random_uuid()) = 2
  AND public.t50_seen('biz', 'venue_order', public.t50_id('v')) = 1 AND public.t50_seen('biz', 'till', public.t50_id('sale')) = 1
  AND public.t50_seen('biz', 'stay', public.t50_id('stay')) = 1 AND public.t50_seen('biz', 'reservation_deposit', public.t50_id('dep')) = 1,
  'C1 the host sees every kind of their own order');
SELECT public.t50_eq(public.t50_seen('mine', 'ticket', public.t50_id('t1')), 0, 'C2 but not as the buyer');
SELECT public.t50_raises(format('SELECT public.order_money_lines(%L, ARRAY[%L]::uuid[])', 'ticket', public.t50_id('t1')), 'permission denied', 'C3 the builder itself is server only');
SELECT public.t50_raises(format('SELECT public.order_money_lines_by_token(%L, %L, %L)', 'ticket', public.t50_id('t1'), repeat('0', 64)), 'permission denied', 'C4 so is the order link door');
SELECT public.t50_as(public.t50_id('owner2'));
SELECT public.t50_ok(public.t50_seen('biz', 'ticket', public.t50_id('t1')) + public.t50_seen('biz', 'venue_order', public.t50_id('v'))
  + public.t50_seen('biz', 'till', public.t50_id('sale')) + public.t50_seen('biz', 'stay', public.t50_id('stay'))
  + public.t50_seen('biz', 'reservation_deposit', public.t50_id('dep')) = 0, 'C5 another brand''s host sees none of it');
SELECT public.t50_as(public.t50_id('seller'));
SELECT public.t50_ok(public.t50_seen('biz', 'venue_order', public.t50_id('v')) = 1 AND public.t50_seen('biz', 'till', public.t50_id('sale')) = 1
  AND public.t50_seen('biz', 'ticket', public.t50_id('t1')) = 0 AND public.t50_seen('biz', 'stay', public.t50_id('stay')) = 0,
  'C6 till staff see their venue''s orders and checks, not the brand''s tickets');
SELECT public.t50_as(public.t50_id('buyer'));
SELECT public.t50_ok(public.t50_seen('mine', 'ticket', public.t50_id('t1'), public.t50_id('t2'), public.t50_id('t4')) = 1
  AND public.t50_seen('mine', 'venue_order', public.t50_id('v')) = 1 AND public.t50_seen('mine', 'stay', public.t50_id('stay')) = 1
  AND public.t50_seen('mine', 'reservation_deposit', public.t50_id('dep')) = 1, 'C7 the buyer sees their own orders only');
SELECT public.t50_eq(public.t50_seen('biz', 'ticket', public.t50_id('t1')), 0, 'C8 and not through the host''s door');
SELECT public.t50_as(public.t50_id('stranger'));
SELECT public.t50_ok(public.t50_seen('mine', 'ticket', public.t50_id('t1'), public.t50_id('t2')) + public.t50_seen('mine', 'venue_order', public.t50_id('v'))
  + public.t50_seen('mine', 'stay', public.t50_id('stay')) + public.t50_seen('biz', 'till', public.t50_id('sale')) = 0, 'C9 a stranger sees nothing');
SELECT public.t50_as(NULL);
SELECT public.t50_raises(format('SELECT public.biz_order_money_lines(%L, ARRAY[%L]::uuid[])', 'ticket', public.t50_id('t1')), 'permission denied', 'C10 a signed-out caller cannot use the host door');
SELECT public.t50_raises(format('SELECT public.my_order_money_lines(%L, ARRAY[%L]::uuid[])', 'ticket', public.t50_id('t1')), 'permission denied', 'C11 nor the buyer door');
SELECT public.t50_service();
UPDATE public.venue_orders SET buyer_status_token_hash = encode(extensions.digest('v-link', 'sha256'), 'hex') WHERE id = public.t50_id('v');
SELECT public.t50_ok(bool_and((public.order_money_lines_by_token(k, public.t50_id(o), encode(extensions.digest(t, 'sha256'), 'hex'))->>'id')::uuid = public.t50_id(o)),
  'D1 an order link opens its own order')
FROM (VALUES ('ticket', 't1', 'ada-link'), ('venue_order', 'v', 'v-link'), ('stay', 'stay', 'stay-link'), ('reservation_deposit', 'dep', 'dep-link')) x(k, o, t);
SELECT public.t50_ok(bool_and(public.order_money_lines_by_token(k, public.t50_id(o), h) IS NULL), 'D2 and no other: a wrong, empty or missing token, another order, a check')
FROM (VALUES ('ticket', 't2', encode(extensions.digest('ada-link', 'sha256'), 'hex')), ('ticket', 't1', repeat('0', 64)), ('ticket', 't2', NULL),
             ('ticket', 't1', ''), ('venue_order', 'r', encode(extensions.digest('v-link', 'sha256'), 'hex')),
             ('stay', 'stay', encode(extensions.digest('hire-link', 'sha256'), 'hex')), ('till', 'sale', repeat('0', 64))) x(k, o, h);

-- The payment link staff send for a stay: this stay only, while that link shows it.
SET LOCAL session_replication_role = replica;
INSERT INTO public.stay_staff_payment_links (group_id, token_hash, expires_at, created_by_user_id)
VALUES (public.t50_id('stay'), extensions.digest('staff-link', 'sha256'), now() + interval '1 day', public.t50_id('owner'));
SET LOCAL session_replication_role = origin;
CREATE FUNCTION public.t50_link(p_key text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_page jsonb; v_money jsonb;
BEGIN
  v_money := public.order_money_lines_by_token('stay', public.t50_id(p_key), encode(extensions.digest('staff-link', 'sha256'), 'hex'));
  BEGIN
    v_page := public.issue_4188_staff_payment_link_details(extensions.digest('staff-link', 'sha256'));
  EXCEPTION WHEN OTHERS THEN v_page := NULL;
  END;
  RETURN COALESCE(v_page->>'totalMinor', 'no page') || ' ' || COALESCE(v_money->>'totalMinor', 'no lines');
END $f$;
SELECT public.t50_eq(public.t50_link('stay'), '45900 45900', 'D3 a stay''s payment link gives the total its page shows');
SELECT public.t50_eq(public.t50_link('hire'), '45900 no lines', 'D4 and no other booking''s');
UPDATE public.stay_staff_payment_links SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day';
SELECT public.t50_eq(public.t50_link('stay'), 'no page no lines', 'D5 nothing once the link has expired');
UPDATE public.stay_staff_payment_links SET expires_at = now() + interval '1 day', revoked_at = now();
SELECT public.t50_eq(public.t50_link('stay'), 'no page no lines', 'D6 nor once it is replaced');
UPDATE public.stay_staff_payment_links SET revoked_at = NULL;
SET LOCAL session_replication_role = replica;
UPDATE public.stay_reservation_groups SET state = 'cancelled' WHERE id = public.t50_id('stay');
SELECT public.t50_eq(public.t50_link('stay'), 'no page no lines', 'D7 nor once the stay is cancelled');
UPDATE public.stay_reservation_groups SET state = 'confirmed' WHERE id = public.t50_id('stay');
SET LOCAL session_replication_role = origin;

-- ── Every role and every kind: today's own door against this one ──
SET LOCAL session_replication_role = replica;
UPDATE public.venue_listings SET venue_category = 'stay' WHERE id = public.t50_id('venue');
UPDATE public.stay_reservation_groups SET offer_kind = 'private_hire', public_reference = 'VB-' || repeat('B', 20),
  payment_plan_snapshot = '{"kind":"full"}', booked_by_user_id = public.t50_id('stranger') WHERE id = public.t50_id('hire');
UPDATE public.stay_reservation_groups SET booked_by_user_id = public.t50_id('stranger') WHERE id = public.t50_id('stay');
INSERT INTO public.order_discount_lines (order_kind, order_id, discount_id, brand_id, kind, code_snapshot, name_snapshot, value_type, value_bps,
  units, amount_minor, applied_seq, currency)
SELECT 'ticket', public.t50_id('t1'), public.t50_id('d_code'), public.t50_id('brand'), 'code', 'HARMA10', 'Harmattan ten', 'percent', 1000, 1, 1000, 1, 'USD'
WHERE NOT EXISTS (SELECT 1 FROM public.order_discount_lines WHERE order_id = public.t50_id('t1'));
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, raw_event, brand_id, order_id, amount, currency, reason, status)
VALUES ('dp_t5022_door', 'ch_t5022_door', 'acct_t5022', '{}', public.t50_id('brand'), public.t50_id('t1'), 500, 'USD', 'general', 'needs_response');
CREATE TEMP TABLE t50_who (n serial, who text PRIMARY KEY, id uuid, role text, stay_view boolean, caps text[]) ON COMMIT DROP;
GRANT ALL ON t50_who TO PUBLIC;
INSERT INTO t50_who (who, role, stay_view, caps) VALUES
  ('brand_admin', 'brand_admin', NULL, NULL), ('event_manager', 'event_manager', NULL, NULL),
  ('event_manager, stays off', 'event_manager', false, NULL), ('finance_manager', 'finance_manager', NULL, NULL),
  ('finance_manager, stays off', 'finance_manager', false, NULL), ('marketing_manager', 'marketing_manager', NULL, NULL),
  ('scanner', 'scanner', NULL, NULL), ('staff: sell', 'venue_staff', NULL, '{venue.sell}'),
  ('staff: orders', 'venue_staff', NULL, '{restaurant.view_orders}'), ('staff: stays', 'venue_staff', NULL, '{stay.view_reservations}'),
  ('staff: tables', 'venue_staff', NULL, '{restaurant.manage_reservations}'), ('staff: check-in', 'venue_staff', NULL, '{venue.check_in}'),
  ('Mingla admin', NULL, NULL, NULL);
UPDATE t50_who SET id = ('50220000-0000-4000-8100-' || lpad(n::text, 12, '0'))::uuid;
INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't5022-who-' || n || '@example.test', now(), now() FROM t50_who;
INSERT INTO public.brand_team_members (id, brand_id, user_id, role, accepted_at, permissions_override)
SELECT id, public.t50_id('brand'), id, role, now(), CASE WHEN stay_view IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('stay.view', stay_view) END
FROM t50_who WHERE role IS NOT NULL;
INSERT INTO public.brand_team_member_venue_grants (member_id, venue_id, access_profile, capabilities)
SELECT id, public.t50_id('venue'), 'custom', caps FROM t50_who WHERE caps IS NOT NULL;
INSERT INTO public.admin_users (email, role, status) SELECT 't5022-who-' || n || '@example.test', 'admin', 'active' FROM t50_who WHERE who = 'Mingla admin';
INSERT INTO t50_who (who, id) SELECT k, public.t50_id(k) FROM unnest(ARRAY['owner', 'owner2', 'buyer', 'stranger']) k;
SET LOCAL session_replication_role = origin;

-- Runs one yes-or-no question as the signed-in caller; refused is no.
CREATE FUNCTION public.t50_asks(p_sql text) RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE v boolean;
BEGIN
  EXECUTE p_sql INTO v;
  RETURN COALESCE(v, false);
EXCEPTION WHEN insufficient_privilege OR raise_exception THEN RETURN false;
END $f$;
GRANT EXECUTE ON FUNCTION public.t50_asks(text) TO PUBLIC;
CREATE TEMP TABLE t50_doors (thing text PRIMARY KEY, n serial, today text, here text) ON COMMIT DROP;
GRANT ALL ON t50_doors TO PUBLIC;
INSERT INTO t50_doors (thing, today, here) VALUES
  ('ticket', $q$SELECT EXISTS (SELECT 1 FROM public.orders WHERE id = public.t50_id('t1'))
      OR public.t50_asks('SELECT public.admin_get_order(public.t50_id(''t1'')) IS NOT NULL')$q$,
    $q$SELECT public.biz_order_money_lines('ticket', ARRAY[public.t50_id('t1')]) <> '{}'$q$),
  ('ticket names', $q$SELECT public.t50_asks('SELECT EXISTS (SELECT 1 FROM public.order_discount_lines_for_order(''ticket'', public.t50_id(''t1'')))')
      OR public.t50_asks('SELECT public.admin_get_order(public.t50_id(''t1'')) IS NOT NULL')$q$,
    $q$SELECT public.biz_order_money_lines('ticket', ARRAY[public.t50_id('t1')])::text LIKE '%Harmattan ten%'$q$),
  ('venue order', $q$SELECT EXISTS (SELECT 1 FROM public.venue_orders WHERE id = public.t50_id('r'))$q$,
    $q$SELECT public.biz_order_money_lines('venue_order', ARRAY[public.t50_id('r')]) <> '{}'$q$),
  ('till', $q$SELECT EXISTS (SELECT 1 FROM public.venue_till_sales s JOIN public.venue_till_lines l ON l.sale_id = s.id
      JOIN public.venue_orders o ON o.id = l.venue_order_id JOIN public.venue_order_items i ON i.venue_order_id = o.id
      WHERE s.id = public.t50_id('sale'))$q$,
    $q$SELECT public.biz_order_money_lines('till', ARRAY[public.t50_id('sale')]) <> '{}'$q$),
  ('stay', $q$SELECT public.t50_asks('SELECT public.issue_1426_staff_group_projection(public.t50_id(''stay'')) IS NOT NULL')
      OR public.t50_asks('SELECT public.issue_1426_list_staff_stay_reservations(public.t50_id(''venue''))::text LIKE ''%'' || public.t50_id(''stay'') || ''%''')$q$,
    $q$SELECT public.biz_order_money_lines('stay', ARRAY[public.t50_id('stay')]) <> '{}'$q$),
  ('booking', $q$SELECT public.issue_4490_get_booking(public.t50_id('hire')) IS NOT NULL$q$,
    $q$SELECT public.biz_order_money_lines('stay', ARRAY[public.t50_id('hire')]) <> '{}'$q$),
  ('deposit', $q$SELECT EXISTS (SELECT 1 FROM public.reservations WHERE id = public.t50_id('table'))$q$,
    $q$SELECT public.biz_order_money_lines('reservation_deposit', ARRAY[public.t50_id('dep')]) <> '{}'$q$),
  ('deposit names', $q$SELECT EXISTS (SELECT 1 FROM public.order_discount_lines_for_order('reservation_deposit', public.t50_id('dep')))$q$,
    $q$SELECT public.biz_order_money_lines('reservation_deposit', ARRAY[public.t50_id('dep')])::text LIKE '%Harmattan ten%'$q$),
  ('deposit by reservation', $q$SELECT EXISTS (SELECT 1 FROM public.reservations WHERE id = public.t50_id('table'))$q$,
    $q$SELECT public.biz_order_money_lines('reservation_deposit', ARRAY[public.t50_id('table')]) <> '{}'$q$),
  ('deposit names by reservation', $q$SELECT EXISTS (SELECT 1 FROM public.order_discount_lines_for_order('reservation_deposit', public.t50_id('dep')))$q$,
    $q$SELECT public.biz_order_money_lines('reservation_deposit', ARRAY[public.t50_id('table')])::text LIKE '%Harmattan ten%'$q$),
  ('disputes', $q$SELECT EXISTS (SELECT 1 FROM public.stripe_disputes WHERE order_id = public.t50_id('t1'))$q$,
    $q$SELECT public.biz_order_disputes('ticket', ARRAY[public.t50_id('t1')]) <> '{}'$q$),
  ('buyer ticket', $q$SELECT EXISTS (SELECT 1 FROM public.orders WHERE id = public.t50_id('t1') AND buyer_user_id = auth.uid())$q$,
    $q$SELECT public.my_order_money_lines('ticket', ARRAY[public.t50_id('t1')]) <> '{}'$q$),
  ('buyer stay', $q$SELECT public.pg_my_stay_reservation_groups()::text LIKE '%' || public.t50_id('stay') || '%'$q$,
    $q$SELECT public.my_order_money_lines('stay', ARRAY[public.t50_id('stay')]) <> '{}'$q$),
  ('buyer booking', $q$SELECT public.issue_4490_my_offer_bookings()::text LIKE '%' || public.t50_id('hire') || '%'$q$,
    $q$SELECT public.my_order_money_lines('stay', ARRAY[public.t50_id('hire')]) <> '{}'$q$);
CREATE TEMP TABLE t50_seen (who text, thing text, today boolean, here boolean) ON COMMIT DROP;
GRANT ALL ON t50_seen TO PUBLIC;
DO $matrix$
DECLARE w record; d record; v_today boolean; v_here boolean;
BEGIN
  FOR w IN SELECT * FROM t50_who ORDER BY n LOOP
    FOR d IN SELECT * FROM t50_doors ORDER BY n LOOP
      PERFORM public.t50_as(w.id);
      v_today := public.t50_asks(d.today); v_here := public.t50_asks(d.here);
      PERFORM set_config('role', 'none', true);
      INSERT INTO t50_seen VALUES (w.who, d.thing, v_today, v_here);
    END LOOP;
  END LOOP;
END $matrix$;
SELECT public.t50_service();
SELECT who, string_agg(thing || CASE WHEN today THEN ' yes' ELSE ' no' END || CASE WHEN here THEN '/yes' ELSE '/no' END, ', ' ORDER BY thing) AS "today/here"
FROM t50_seen GROUP BY who ORDER BY who;
SELECT public.t50_eq((SELECT string_agg(who || ': ' || thing, '; ') FROM t50_seen WHERE here AND NOT today), NULL::text, 'E1 no role reads through this door what no other door shows it');
-- A buyer has the order's own page instead; a Mingla admin has the admin pages.
SELECT public.t50_eq((SELECT string_agg(who || ': ' || thing, '; ' ORDER BY who, thing) FROM t50_seen WHERE today AND NOT here
    AND who NOT IN ('buyer', 'stranger')), NULL::text, 'E2 and the team loses nothing it has');
SELECT public.t50_eq((SELECT string_agg(who, ', ' ORDER BY who COLLATE "C") FROM t50_seen WHERE here AND thing = x.thing), x.want, 'E3 ' || x.thing)
FROM (VALUES
  ('stay', 'Mingla admin, brand_admin, event_manager, finance_manager, owner, staff: stays'),
  ('ticket names', 'Mingla admin, brand_admin, event_manager, event_manager, stays off, finance_manager, finance_manager, stays off, owner'),
  ('deposit', 'brand_admin, event_manager, event_manager, stays off, finance_manager, finance_manager, stays off, marketing_manager, owner, scanner, staff: tables'),
  ('deposit by reservation', 'brand_admin, event_manager, event_manager, stays off, finance_manager, finance_manager, stays off, marketing_manager, owner, scanner, staff: tables'),
  ('till', 'brand_admin, event_manager, event_manager, stays off, finance_manager, finance_manager, stays off, marketing_manager, owner, scanner, staff: sell'),
  ('disputes', 'brand_admin, finance_manager, finance_manager, stays off, owner'),
  ('buyer stay', 'buyer')) x(thing, want);
-- A role that may not see names still gets sums that add up.
SELECT public.t50_as((SELECT id FROM t50_who WHERE who = 'scanner'));
SELECT public.t50_ok(public.t50_adds_up(m) AND m->'reductions' = '[{"name":"Discount","code":null,"amountMinor":3000}]',
  'E4 one plain reduction line for a role that may not see discount names')
FROM (SELECT public.biz_order_money_lines('ticket', ARRAY[public.t50_id('t1')]) -> public.t50_id('t1')::text) x(m);
-- A deposit asked for with its reservation.
SELECT public.t50_service();
SET LOCAL session_replication_role = replica;
INSERT INTO public.reservation_checkout_sessions (id, brand_id, venue_id, reserved_for, party_size, buyer_name, buyer_email, buyer_phone_e164,
  amount_cents, currency, created_via, status, reservation_id)
SELECT gen_random_uuid(), public.t50_id('brand'), public.t50_id('venue'), now(), 4, 'Ada', 'ada@example.com', '+15550001111', 999, 'USD', 'web', 'expired',
  public.t50_id('table');
INSERT INTO public.reservations (id, brand_id, venue_id, reserved_for, party_size)
VALUES ('50220000-0000-4000-e000-000000000023', public.t50_id('brand'), public.t50_id('venue'), now(), 2);
SET LOCAL session_replication_role = origin;
SELECT public.t50_as(public.t50_id('owner'));
SELECT public.t50_ok(m->public.t50_id('table')::text = (m->public.t50_id('dep')::text) || jsonb_build_object('id', public.t50_id('table'))
  AND m->public.t50_id('table')::text @> '{"totalMinor":1881,"paidMinor":1881,"reductions":[{"name":"Harmattan ten"}]}'
  AND (SELECT count(*) FROM jsonb_object_keys(m)) = 2, 'E5 the reservation''s id gives the paid deposit''s lines under that id; one with no deposit is left out')
FROM (SELECT public.biz_order_money_lines('reservation_deposit',
  ARRAY[public.t50_id('table'), public.t50_id('dep'), '50220000-0000-4000-e000-000000000023'])) x(m);
SELECT public.t50_as((SELECT id FROM t50_who WHERE who = 'staff: tables'));
SELECT public.t50_ok(m = (m || jsonb_build_object('reductions', '[{"name":"Discount","code":null,"amountMinor":200}]'::jsonb, 'id', public.t50_id('table'))),
  'E6 table staff get one plain reduction line')
FROM (SELECT public.biz_order_money_lines('reservation_deposit', ARRAY[public.t50_id('table')]) -> public.t50_id('table')::text) x(m);
ROLLBACK;
