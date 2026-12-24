-- #5022 D7: disputed money for each order, by the rule payouts use.
-- MINGLA-INVARIANT: I-5022-ORDER-DISPUTES-MATCH-PAYOUTS | issue #5022 | Disputed money for an order follows the rule payouts use, for finance managers and above.
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
SELECT public.t50_service();
SELECT public.t50_order('v', '[{"item":"meal","qty":1}]', '{}');
SET LOCAL session_replication_role = replica;
INSERT INTO t50_ids SELECT 'o' || n, ('50220000-0000-4000-e500-00000000000' || n)::uuid FROM generate_series(1, 5) n;
INSERT INTO t50_ids VALUES ('ev', '50220000-0000-4000-d500-000000000001'), ('i1', '50220000-0000-4000-e600-000000000001'), ('i2', '50220000-0000-4000-e600-000000000002');
INSERT INTO public.events (id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, currency) VALUES
  (public.t50_id('ev'), public.t50_id('brand'), public.t50_id('owner'), 'Dust season', 't5022d-1', 'event', 'scheduled', 'public', 'America/New_York', 'USD');
INSERT INTO public.orders (id, event_id, buyer_email, buyer_phone_e164, total_cents, currency, payment_method, payment_status, source)
SELECT public.t50_id('o' || n), public.t50_id('ev'), 'a@example.com', '+15550009001', 8000, 'USD', 'online_card', 'paid', 'online_checkout' FROM generate_series(1, 5) n;
INSERT INTO public.order_installments (id, order_id, ordinal, amount_cents, currency, due_at, status, collected_at, stripe_payment_intent_id, stripe_charge_id) VALUES
  (public.t50_id('i1'), public.t50_id('o3'), 1, 5000, 'USD', now(), 'collected', now(), 'pi_t5022d', 'ch_t5022_plan'),
  (public.t50_id('i2'), public.t50_id('o3'), 2, 5000, 'USD', now(), 'scheduled', NULL, NULL, NULL);
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, order_id, venue_order_id, amount, currency, status, reason, raw_event)
SELECT 'dp_t5022_' || k, COALESCE(ch, 'ch_t5022_' || k), 'acct_t5022', public.t50_id('brand'), public.t50_id(o), public.t50_id(v), a, 'usd', s, 'general', '{}'
FROM (VALUES (1, NULL, 'o1', NULL, 3000, 'needs_response'), (2, NULL, 'o1', NULL, 2000, 'lost'), (3, NULL, 'o1', NULL, 1000, 'won'),
             (4, NULL, 'o2', NULL, 8000, 'warning_closed'), (5, 'ch_t5022_plan', NULL, NULL, 700, 'lost'), (6, NULL, NULL, 'v', 2600, 'under_review')) x(k, ch, o, v, a, s);
INSERT INTO public.paystack_disputes (paystack_dispute_id, transaction_reference, brand_id, order_id, order_installment_id, amount_cents, currency, status, resolution, is_resolved)
SELECT 't5022_' || k, 'ref_' || k, public.t50_id('brand'), public.t50_id(o), public.t50_id(i), a, 'ngn', 'x', r, d
FROM (VALUES (1, 'o4', NULL, 400, NULL, false), (2, 'o4', NULL, 300, 'merchant-accepted', true), (3, 'o4', NULL, 200, 'declined', true),
             (4, NULL, 'i2', 50, NULL, false)) x(k, o, i, a, r, d);
SET LOCAL session_replication_role = origin;
CREATE FUNCTION public.t50_disputed(p_kind text, VARIADIC p text[]) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_object_agg(n, r -> public.t50_id(n)::text) FILTER (WHERE r ? public.t50_id(n)::text), '{}')
  FROM unnest(p) n, (SELECT public.biz_order_disputes(p_kind, ARRAY(SELECT public.t50_id(x) FROM unnest(p) x)) AS r OFFSET 0) q $f$;
GRANT EXECUTE ON FUNCTION public.t50_disputed(text, text[]) TO PUBLIC;

SELECT public.t50_as(public.t50_id('owner'));
SELECT public.t50_eq(public.t50_disputed('ticket', 'o1', 'o2', 'o3', 'o4', 'o5'),
  '{"o1":{"openMinor":3000,"lostMinor":2000,"disputedMinor":5000},
    "o2":{"openMinor":0,"lostMinor":0,"disputedMinor":0},
    "o3":{"openMinor":50,"lostMinor":700,"disputedMinor":750},
    "o4":{"openMinor":400,"lostMinor":300,"disputedMinor":700},
    "o5":{"openMinor":0,"lostMinor":0,"disputedMinor":0}}'::jsonb,
  'A1 open and lost count, won and closed do not, a plan''s payment belongs to its order, both providers');
SELECT public.t50_eq(public.t50_disputed('venue_order', 'v'), '{"v":{"openMinor":2600,"lostMinor":0,"disputedMinor":2600}}'::jsonb, 'A2 a table order');
SELECT public.t50_eq(public.t50_disputed('ticket', 'v'), '{}'::jsonb, 'A3 an id of the wrong kind is not found');
SELECT public.t50_raises($q$SELECT public.biz_order_disputes('stay', '{}')$q$, 'order_money_kind_unknown', 'A4 an unknown kind is refused');
SELECT public.t50_raises($q$SELECT public.biz_order_disputes('ticket', (SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 201)))$q$, 'order_money_too_many', 'A5 so is a list over 200');
SELECT public.t50_as(public.t50_id('owner2'));
SELECT public.t50_eq(public.t50_disputed('ticket', 'o1'), '{}'::jsonb, 'B1 another brand''s owner sees nothing');
SELECT public.t50_as(public.t50_id('seller'));
SELECT public.t50_eq(public.t50_disputed('venue_order', 'v'), '{}'::jsonb, 'B2 nor does till staff');
SELECT public.t50_as(public.t50_id('stranger'));
SELECT public.t50_eq(public.t50_disputed('ticket', 'o1'), '{}'::jsonb, 'B3 nor a stranger');
SELECT public.t50_as(NULL);
SELECT public.t50_raises($q$SELECT public.biz_order_disputes('ticket', '{}')$q$, 'permission denied', 'B4 nor a signed-out caller');
ROLLBACK;
