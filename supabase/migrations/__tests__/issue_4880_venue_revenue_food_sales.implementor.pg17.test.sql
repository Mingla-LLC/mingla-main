-- #4880 — a venue's Revenue card (venue_intelligence_overview) counts the
-- venue's paid food and drink orders, by the same rules as the Venue orders
-- card (venue_order_metrics_rollup), and never counts a carrier twice.
--
-- MINGLA-INVARIANT: I-4880-VENUE-REVENUE-COUNTS-FOOD-SALES | issue #4880 | When a venue resolves, venue_intelligence_overview revenue, order count, busy hours/days and the 30-day trend include that venue's paid or partially refunded venue_orders at fee_basis_cents (before tips) less refunds; Till payment carriers, tab-settlement carriers and orders on fully refunded tabs are never counted; another venue's orders and brand-level calls without a venue are unchanged.
--
-- FAILS-ON-REVERT: restore the ticket-only source set (orders JOIN events) and
-- A-1 fails: lifetime revenue reads 0 instead of the food sales.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO auth.users (id) VALUES ('48800000-0000-4000-8000-000000000001');
INSERT INTO public.creator_accounts (id, email)
VALUES ('48800000-0000-4000-8000-000000000001', '4880-owner@example.test');

INSERT INTO public.brands (id, account_id, name, slug, default_currency)
VALUES ('48800000-0000-4000-9000-000000000001', '48800000-0000-4000-8000-000000000001', 'Issue 4880', 'issue-4880', 'USD');

INSERT INTO public.venue_listings
  (id, brand_id, slug, name, lat, lng, venue_category, claim_status, country_code)
VALUES
  ('48800000-0000-4000-a000-000000000001', '48800000-0000-4000-9000-000000000001', 'issue4880a', 'Issue 4880 Venue A', 40.72, -73.99, 'restaurant', 'verified', 'US'),
  ('48800000-0000-4000-a000-000000000002', '48800000-0000-4000-9000-000000000001', 'issue4880b', 'Issue 4880 Venue B', 40.73, -73.98, 'restaurant', 'verified', 'US');

-- One session per scenario.
INSERT INTO public.venue_order_sessions (id, brand_id, venue_id, currency)
SELECT ('48800000-0000-4000-b000-00000000000' || n)::uuid,
       '48800000-0000-4000-9000-000000000001',
       CASE WHEN n = 9 THEN '48800000-0000-4000-a000-000000000002'::uuid
            ELSE '48800000-0000-4000-a000-000000000001'::uuid END,
       'USD'
  FROM generate_series(1, 9) AS n;

-- Helper: a venue order row. Venue-collected rows carry no fees; Mingla rows
-- (needed for refunds) carry a provider and buyer contact.
CREATE TEMP TABLE t4880 (
  sid int, path text, status text, sub int, tip int, refunded int,
  carrier text, age_days int
) ON COMMIT DROP;
INSERT INTO t4880 VALUES
  -- s1: plain paid QR/page order, $50 food + $10 tip -> counts $50
  (1, 'venue_collected', 'paid',           5000, 1000,    0, NULL,     0),
  -- s2: still pending -> not counted
  (2, 'venue_collected', 'pending',        7000,    0,    0, NULL,     0),
  -- s3: Till carrier (payment instrument) -> never counted
  (3, 'mingla',          'paid',           9000,    0,    0, 'till',   0),
  -- s4: tab: child $30 paid + its settlement carrier $30 -> counted once ($30)
  (4, 'venue_collected', 'paid',           3000,    0,    0, NULL,     0),
  (4, 'venue_collected', 'paid',           3000,    0,    0, 'tab',    0),
  -- s5: tab fully refunded -> child not counted
  (5, 'venue_collected', 'paid',           2500,    0,    0, NULL,     0),
  (5, 'mingla',          'refunded',       2500,    0, 2500, 'tab',    0),
  -- s6: partial refund on the order itself: $40 less $10 -> counts $30
  (6, 'mingla',          'partial_refund', 4000,    0, 1000, NULL,     0),
  -- s7: paid 10 days ago, $20 -> lifetime yes, last 7 days no
  (7, 'venue_collected', 'paid',           2000,    0,    0, NULL,    10),
  -- s8: tab with a partial refund on the settlement: child $60, $15 back -> $45
  (8, 'venue_collected', 'paid',           6000,    0,    0, NULL,     0),
  (8, 'mingla',          'partial_refund', 6000,    0, 1500, 'tab',    0),
  -- s9: another venue of the same brand, $99 -> not counted for venue A
  (9, 'venue_collected', 'paid',           9900,    0,    0, NULL,     0);

INSERT INTO public.venue_orders (
  session_id, brand_id, venue_id, source, pickup_code, buyer_name, buyer_email, buyer_phone_e164,
  money_path, provider, currency, subtotal_cents, tip_cents,
  effective_take_rate_bps, service_fee_bps, mingla_fee_cents, platform_service_fee_cents,
  pass_mingla_fee, pass_service_fee, pass_tax, buyer_subtotal_cents, tax_amount_cents, total_cents,
  refunded_amount_cents, payment_status, fulfillment_status, acknowledged_at, acknowledged_by_user_id, till_payment_id,
  idempotency_key, metadata, confirmed_at, created_at)
SELECT ('48800000-0000-4000-b000-00000000000' || t.sid)::uuid,
       '48800000-0000-4000-9000-000000000001',
       CASE WHEN t.sid = 9 THEN '48800000-0000-4000-a000-000000000002'::uuid
            ELSE '48800000-0000-4000-a000-000000000001'::uuid END,
       'guest_page', '12', 'Guest', 'guest@example.test', '+12125550100',
       t.path, CASE WHEN t.path = 'mingla' THEN 'stripe' END, 'USD', t.sub, t.tip,
       0, 0, 0, 0,
       false, false, false, t.sub, 0, t.sub + t.tip,
       t.refunded, t.status,
       CASE WHEN t.carrier = 'till' THEN 'payment_only' ELSE 'delivered' END,
       CASE WHEN t.carrier = 'till' THEN NULL ELSE now() END,
       CASE WHEN t.carrier = 'till' THEN NULL ELSE '48800000-0000-4000-8000-000000000001'::uuid END,
       -- Deferred FK: the test rolls back before it is checked.
       CASE WHEN t.carrier = 'till' THEN '48800000-0000-4000-c000-000000000001'::uuid END,
       '4880-' || t.sid || '-' || coalesce(t.carrier, 'sale'),
       CASE WHEN t.carrier = 'tab' THEN jsonb_build_object('tab_settlement', 'true') ELSE '{}'::jsonb END,
       now() - make_interval(days => t.age_days),
       now() - make_interval(days => t.age_days)
  FROM t4880 t;

DO $test$
DECLARE
  r jsonb;
  v_rev bigint;
  v_rev7 bigint;
  v_trend bigint;
  v_hours int;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '48800000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"48800000-0000-4000-8000-000000000001","role":"authenticated"}', true);

  r := public.venue_intelligence_overview(
    '48800000-0000-4000-9000-000000000001', '48800000-0000-4000-a000-000000000001');

  v_rev  := (r->'revenue_by_currency'->>'USD')::bigint;
  v_rev7 := (r->'rev7d_by_currency'->>'USD')::bigint;
  SELECT sum((d->>'net_cents')::bigint) INTO v_trend FROM jsonb_array_elements(r->'revenue_trend'->'days') d;
  SELECT sum((h->>'orders')::int) INTO v_hours FROM jsonb_array_elements(r->'hours') h;

  -- A-1: lifetime = s1 50 + s4 30 + s6 30 + s7 20 + s8 (60 - 15) = 175.00
  IF v_rev IS DISTINCT FROM 17500 THEN
    RAISE EXCEPTION 'A-1 FAIL: lifetime food revenue expected 17500, got % (%)', v_rev, r->'revenue_by_currency';
  END IF;
  RAISE NOTICE 'A-1 PASS lifetime revenue counts paid food orders before tips, less refunds';

  -- A-2: last 7 days drops the 10-day-old order: 175 - 20 = 155.00
  IF v_rev7 IS DISTINCT FROM 15500 THEN
    RAISE EXCEPTION 'A-2 FAIL: 7-day revenue expected 15500, got %', v_rev7;
  END IF;
  RAISE NOTICE 'A-2 PASS 7-day revenue window';

  -- A-3: the 30-day bars sum to lifetime here (all orders inside 30 days)
  IF v_trend IS DISTINCT FROM 17500 THEN
    RAISE EXCEPTION 'A-3 FAIL: 30-day trend expected 17500, got %', v_trend;
  END IF;
  RAISE NOTICE 'A-3 PASS 30-day trend carries food sales';

  -- A-4: order count = sales only (s1, s4 child, s6, s7, s8 child) = 5;
  --      no carrier, pending, refunded-tab, other-venue row or refund row
  IF (r->>'order_count')::int IS DISTINCT FROM 5 OR v_hours IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'A-4 FAIL: order_count/hours expected 5, got % / %', r->>'order_count', v_hours;
  END IF;
  RAISE NOTICE 'A-4 PASS carriers, pending, refunded tabs and other venues are not orders';

  -- A-5: the other venue sees only its own $99
  r := public.venue_intelligence_overview(
    '48800000-0000-4000-9000-000000000001', '48800000-0000-4000-a000-000000000002');
  IF (r->'revenue_by_currency'->>'USD')::bigint IS DISTINCT FROM 9900 OR (r->>'order_count')::int <> 1 THEN
    RAISE EXCEPTION 'A-5 FAIL: venue B expected 9900 / 1 order, got % / %', r->'revenue_by_currency', r->>'order_count';
  END IF;
  RAISE NOTICE 'A-5 PASS each venue counts only its own food sales';

  -- A-6: brand-level call (two venues, no venue resolved) is unchanged:
  --      no ticket orders here, so nothing
  r := public.venue_intelligence_overview('48800000-0000-4000-9000-000000000001', NULL);
  IF (r->>'order_count')::int <> 0 OR r->'revenue_by_currency' <> '{}'::jsonb THEN
    RAISE EXCEPTION 'A-6 FAIL: brand-level call must stay ticket-only, got % / %', r->>'order_count', r->'revenue_by_currency';
  END IF;
  RAISE NOTICE 'A-6 PASS brand-level call without a venue is unchanged';
END;
$test$;

-- A-7: clients cannot call the helper directly.
DO $test$
BEGIN
  IF has_function_privilege('authenticated', 'public.issue_4880_venue_intelligence_sales(uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.issue_4880_venue_intelligence_sales(uuid, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'A-7 FAIL: issue_4880_venue_intelligence_sales is callable by a client role';
  END IF;
  RAISE NOTICE 'A-7 PASS helper is not callable by anon or authenticated';
END;
$test$;

ROLLBACK;
