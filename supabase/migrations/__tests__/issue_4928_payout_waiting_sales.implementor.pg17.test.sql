-- MINGLA-INVARIANT: I-4928-MONEY-MAP-RECONCILES | issue #4928 | brand_get_payout_screen.money_map accounts for every sale in the screen currency: paid_to_bank + on_its_way + waiting + kept_by_you + paid_directly + refunded + mingla_fee + bank_costs - refunded = brand_lifetime_sales[CURRENCY] (what Home shows), with other_cents = 0 for ordinary sales (only disputes, partner shares and refund debts land in other_cents); and coming_to_you_cents = filed-unpaid net + waiting net.
-- issue #4928 — Host Payments shows money from the moment it is sold
-- (20290227034928_issue_4928_payout_waiting_sales.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
--
--   WS-0  objects: the helper is SECURITY DEFINER with a pinned search_path, service_role only; the
--         payout screen keeps its grants and calls the helper
--   WS-1  Harmattan Club (NGN, Paystack, payout cutover 10 days ago), Rooftop Sessions:
--           a sale 9 days old (60,000, fee 2,700) filed and paid out: 57,200 to the bank, 50 + 50 costs
--           a card sale 30 hours old (110,000, fee 4,950) filed by the sweep, not paid yet
--           card sales 20 h and 2 h old (110,000 and 60,000) and a 3 h old 80,000 sale with 20,000
--             refunded, all not filed yet                       -> one waiting group, 3 sales, 218,750
--           door cash 5,000, a pre-cutover card sale 7,000       -> never waiting
--   WS-2  exclusions: cash, pre-cutover, venue_collected, cancelled-event sales never wait
--   WS-3  the money map reconciles to brand_lifetime_sales (I-4928-MONEY-MAP-RECONCILES)
--   WS-4  coming_to_you_cents = filed-unpaid net + waiting net, as the host sees it
--   WS-5  parity with the sweep: run_payout_release_dark_sweep(now()+2 days) files every sale the
--         helper listed, the helper ends empty, and the map still reconciles
--   WS-6  late and fee-unknown: an unfiled sale 50 h old reads late; a chip-in with no fee recorded
--         reads fee_known false
--   WS-7  a stranger and another brand's owner are refused the payout screen (42501), and
--         authenticated cannot call the helper
--   WS-8  plan: the orders read starts from the brand's events (no sequential scan on orders)
--
-- Fails on revert: without 20290227034928 the helper is missing (WS-0) and the payout screen has no
-- waiting_sales / money_map and coming_to_you_cents reads 105,050 instead of 323,800 (WS-4).
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('ws4928:' || p_tag)::uuid $$;

-- Runs p_sql as p_user (authenticated); answers its text result or ERR:<sqlstate>:<message>.
CREATE FUNCTION pg_temp.call(p_user uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  EXCEPTION WHEN others THEN
    RESET ROLE;
    RETURN 'ERR:' || SQLSTATE || ':' || SQLERRM;
  END;
END $$;

-- An order on p_event: p_total paid (p_refunded back), created p_age ago, with Mingla's fee
-- p_fee and, when p_snapshot, the provider fee snapshot the sweep waits for.
CREATE FUNCTION pg_temp.ord(p_tag text, p_event text, p_method text, p_total int, p_refunded int,
  p_age interval, p_fee int, p_snapshot boolean) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO public.orders(id, event_id, event_date_id, buyer_email, buyer_name, buyer_phone_e164, total_cents,
    currency, payment_method, payment_status, source, is_door_sale, door_payment_method, refunded_amount_cents,
    stripe_application_fee_amount_cents, created_at, updated_at)
  VALUES (pg_temp.u(p_tag), pg_temp.u(p_event), pg_temp.u(p_event || ':date'), p_tag || '@ws4928-guest.com',
    initcap(p_tag), '+447700900601', p_total, 'NGN', p_method,
    CASE WHEN p_refunded > 0 THEN 'partial_refund' ELSE 'paid' END,
    CASE WHEN p_method = 'cash' THEN 'door_sale' ELSE 'online_checkout' END,
    p_method = 'cash', CASE WHEN p_method = 'cash' THEN 'cash' END, p_refunded,
    p_fee, now() - p_age, now() - p_age);
  INSERT INTO public.payout_source_fee_snapshots(source_type, source_id, provider_fee_cents)
  SELECT 'order', pg_temp.u(p_tag), 0 WHERE p_snapshot;
$$;

CREATE FUNCTION pg_temp.screen(p_brand text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v text := pg_temp.call(pg_temp.u('host'),
  format('SELECT public.brand_get_payout_screen(%L::uuid)::text', pg_temp.u(p_brand)));
BEGIN
  IF v LIKE 'ERR:%' THEN RAISE EXCEPTION 'FAIL: payout screen refused: %', v; END IF;
  RETURN v::jsonb;
END $$;

-- sum of buckets - refunded - lifetime (0 when the map reconciles).
CREATE FUNCTION pg_temp.gap(m jsonb) RETURNS bigint LANGUAGE sql AS $$
  SELECT (m->>'paid_to_bank_cents')::bigint + (m->>'on_its_way_cents')::bigint
    + (m->>'waiting_cents')::bigint + (m->>'kept_by_you_cents')::bigint
    + (m->>'paid_directly_cents')::bigint + (m->>'refunded_cents')::bigint
    + (m->>'mingla_fee_cents')::bigint + (m->>'bank_costs_cents')::bigint
    - (m->>'refunded_cents')::bigint - (m->>'lifetime_cents')::bigint
$$;

BEGIN;

DO $fixture$
DECLARE v_tag text; v_release uuid;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['host','other','stranger'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 'ws4928-' || v_tag || '@ws4928-staff.com');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.u(v_tag), 'ws4928-' || v_tag || '@ws4928-staff.com', initcap(v_tag) || ' Person', initcap(v_tag), 'Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;

  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, default_currency, payment_country, payout_hold_cutover_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'Harmattan Club WS4928', 'ws4928-brand', 'paystack', 'NGN', 'NG', now() - interval '10 days'),
         (pg_temp.u('brand2'), pg_temp.u('other'), 'Lantern Room WS4928', 'ws4928-brand2', 'paystack', 'NGN', 'NG', now() - interval '10 days');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'brand_owner', now()),
         (pg_temp.u('brand2'), pg_temp.u('other'), 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e0'), pg_temp.u('brand'), pg_temp.u('host'), 'Harmattan Night', 'ws4928-e0', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN'),
         (pg_temp.u('e1'), pg_temp.u('brand'), pg_temp.u('host'), 'Rooftop Sessions', 'ws4928-e1', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN'),
         (pg_temp.u('ex'), pg_temp.u('brand'), pg_temp.u('host'), 'Called Off', 'ws4928-ex', 'event', 'cancelled', 'public', 'Africa/Lagos', 'NGN'),
         (pg_temp.u('e2'), pg_temp.u('brand2'), pg_temp.u('other'), 'Lantern Supper', 'ws4928-e2', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN');
  INSERT INTO public.event_dates(id, event_id, start_at, end_at, timezone, is_master)
  SELECT pg_temp.u(t || ':date'), pg_temp.u(t), now() + interval '20 days', now() + interval '21 days', 'Africa/Lagos', true
  FROM unnest(ARRAY['e0','e1','ex','e2']) t;
  PERFORM set_config('session_replication_role', 'origin', true);

  PERFORM pg_temp.ord('old', 'e0', 'online_card', 60000, 0, interval '9 days', 2700, true);
  PERFORM pg_temp.ord('card1', 'e1', 'online_card', 110000, 0, interval '30 hours', 4950, true);
  PERFORM pg_temp.ord('card2', 'e1', 'online_card', 110000, 0, interval '20 hours', 4950, true);
  PERFORM pg_temp.ord('card3', 'e1', 'online_card', 60000, 0, interval '2 hours', 2700, true);
  PERFORM pg_temp.ord('partial', 'e1', 'online_card', 80000, 20000, interval '3 hours', 3600, true);
  PERFORM pg_temp.ord('cash', 'e1', 'cash', 5000, 0, interval '4 hours', 0, false);
  PERFORM pg_temp.ord('precut', 'e1', 'online_card', 7000, 0, interval '12 days', 315, true);
  PERFORM pg_temp.ord('late', 'e2', 'online_card', 40000, 0, interval '50 hours', 1800, false);
  -- A chip-in with no Mingla fee recorded yet (fee unknown).
  INSERT INTO public.event_rsvp_contributions(id, event_id, brand_id, provider, currency, amount_cents,
    buyer_total_cents, pricing_breakdown, status, paid_at)
  VALUES (pg_temp.u('chipin'), pg_temp.u('e2'), pg_temp.u('brand2'), 'paystack', 'ngn', 5000, 5000, '{}'::jsonb,
    'paid', now() - interval '1 hour');

  -- The sweep files the two sales over a day old (old, card1); "old" is then paid out.
  PERFORM public.run_payout_release_dark_sweep(now());
  SELECT i.release_id INTO v_release FROM public.payout_release_items i
   WHERE i.source_type = 'order' AND i.source_id = pg_temp.u('old');
  PERFORM pg_temp.ok(v_release IS NOT NULL, 'fixture: the sweep filed the 9-day-old sale');
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.brand_payout_releases SET status = 'released', released_at = now() - interval '8 days',
    organiser_cash_delivered_cents = 57200 WHERE id = v_release;
  INSERT INTO public.payout_transfer_legs(release_id, kind, chunk_index, principal_cents, estimated_fee_cents,
    stamp_duty_cents, fee_schedule_version, status)
  VALUES (v_release, 'organiser', 0, 57300, 50, 50, 'ws4928', 'succeeded');
  PERFORM set_config('session_replication_role', 'origin', true);
END
$fixture$;

-- WS-0 objects -----------------------------------------------------------------------------------
DO $$
DECLARE p record;
BEGIN
  SELECT pr.prosecdef, pr.proconfig INTO p FROM pg_proc pr
   WHERE pr.oid = 'public.brand_unfiled_payout_sales(uuid)'::regprocedure;
  PERFORM pg_temp.ok(p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp'],
    'WS-0 brand_unfiled_payout_sales is SECURITY DEFINER with a pinned search_path');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.brand_unfiled_payout_sales(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brand_unfiled_payout_sales(uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.brand_unfiled_payout_sales(uuid)', 'EXECUTE'),
    'WS-0 the helper is internal: service_role only');
  PERFORM pg_temp.ok(has_function_privilege('authenticated', 'public.brand_get_payout_screen(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brand_get_payout_screen(uuid)', 'EXECUTE'),
    'WS-0 the payout screen keeps its grants');
  PERFORM pg_temp.ok(pg_get_functiondef('public.brand_get_payout_screen(uuid)'::regprocedure)
      LIKE '%public.brand_unfiled_payout_sales(p_brand_id)%',
    'WS-0 the payout screen reads waiting sales from the helper');
END $$;

-- WS-1 / WS-2 waiting sales and exclusions -------------------------------------------------------
DO $$
DECLARE v jsonb := public.brand_unfiled_payout_sales(pg_temp.u('brand')); g jsonb := v->0;
BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(v) = 1, format('WS-1 one waiting group, got %s', v));
  PERFORM pg_temp.ok(g->>'event_id' = pg_temp.u('e1')::text AND g->>'offering_name' = 'Rooftop Sessions'
    AND g->>'surface' = 'order' AND g->>'currency' = 'ngn', 'WS-1 the group is Rooftop Sessions ticket orders in NGN');
  PERFORM pg_temp.ok((g->>'sales_count')::int = 3 AND (g->>'gross_cents')::bigint = 250000
    AND (g->>'refunded_cents')::bigint = 20000 AND (g->>'mingla_fee_cents')::bigint = 11250
    AND (g->>'net_cents')::bigint = 218750,
    format('WS-1 3 sales, gross 250,000, refunded 20,000, fee 11,250, net 218,750; got %s', g));
  PERFORM pg_temp.ok((g->>'fee_known')::boolean AND NOT (g->>'late')::boolean,
    'WS-1 the fee is known and nothing is late');
  PERFORM pg_temp.ok((g->>'expected_at')::timestamptz = (g->>'last_sold_at')::timestamptz + interval '1 day',
    'WS-1 expected = last sale + 1 day');
  PERFORM pg_temp.ok(v::text NOT LIKE '%' || pg_temp.u('card1') || '%', 'WS-1 the filed sale is not waiting');
END $$;

DO $$
BEGIN
  -- A venue-collected till order and a sale on a cancelled event.
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.venue_orders(id, session_id, brand_id, venue_id, source, money_path, currency, subtotal_cents,
    effective_take_rate_bps, service_fee_bps, pass_mingla_fee, pass_service_fee, pass_tax, buyer_subtotal_cents,
    total_cents, idempotency_key, payment_status, confirmed_at, created_at, pickup_code, buyer_name)
  VALUES (pg_temp.u('vo'), pg_temp.u('vo:session'), pg_temp.u('brand'), pg_temp.u('vo:venue'), 'guest_page', 'venue_collected',
    'NGN', 12000, 0, 0, false, false, false, 12000, 12000, 'ws4928-vo', 'paid', now() - interval '5 hours', now() - interval '5 hours', '41', 'Guest');
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.ord('called_off', 'ex', 'online_card', 9000, 0, interval '5 hours', 405, true);
  PERFORM pg_temp.ok((public.brand_unfiled_payout_sales(pg_temp.u('brand'))->0->>'sales_count')::int = 3
    AND jsonb_array_length(public.brand_unfiled_payout_sales(pg_temp.u('brand'))) = 1,
    'WS-2 cash, pre-cutover, venue_collected and cancelled-event sales never wait');
  PERFORM pg_temp.ok((pg_temp.screen('brand')->'money_map'->>'kept_by_you_cents')::bigint = 17000,
    'WS-2 the venue-collected order is kept by the host (cash 5,000 + venue 12,000)');
  -- The cancelled event's buyer is refunded in full, as cancellation does.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.orders SET payment_status = 'refunded', refunded_amount_cents = 9000 WHERE id = pg_temp.u('called_off');
  PERFORM set_config('session_replication_role', 'origin', true);
END $$;

-- WS-3 / WS-4 the money map and Coming to you ------------------------------------------------------
DO $$
DECLARE s jsonb := pg_temp.screen('brand'); m jsonb := s->'money_map';
BEGIN
  PERFORM pg_temp.ok((m->>'paid_to_bank_cents')::bigint = 57200 AND (m->>'bank_costs_cents')::bigint = 100
    AND (m->>'on_its_way_cents')::bigint = 105050 AND (m->>'waiting_cents')::bigint = 218750
    AND (m->>'kept_by_you_cents')::bigint = 17000 AND (m->>'paid_directly_cents')::bigint = 7000
    AND (m->>'refunded_cents')::bigint = 20000 AND (m->>'mingla_fee_cents')::bigint = 18900,
    format('WS-3 buckets: bank 57,200, costs 100, on its way 105,050, waiting 218,750, kept 17,000, direct 7,000, refunded 20,000, fee 18,900; got %s', m));
  PERFORM pg_temp.ok((m->>'lifetime_cents')::bigint = (public.brand_lifetime_sales(pg_temp.u('brand'))->>'NGN')::bigint
    AND (m->>'lifetime_cents')::bigint = 424000, format('WS-3 lifetime is brand_lifetime_sales NGN 424,000, got %s', m->>'lifetime_cents'));
  PERFORM pg_temp.ok(pg_temp.gap(m) = 0 AND (m->>'other_cents')::bigint = 0,
    format('WS-3 I-4928-MONEY-MAP-RECONCILES: buckets - refunded = lifetime (gap %s, other %s)', pg_temp.gap(m), m->>'other_cents'));
  PERFORM pg_temp.ok((s->>'waiting_cents')::bigint = 218750 AND jsonb_array_length(s->'waiting_sales') = 1,
    'WS-4 the screen carries waiting_sales and waiting_cents');
  PERFORM pg_temp.ok((s->>'coming_to_you_cents')::bigint = 105050 + 218750,
    format('WS-4 coming_to_you = filed-unpaid 105,050 + waiting 218,750, got %s', s->>'coming_to_you_cents'));
  PERFORM pg_temp.ok(s->'lifetime_sales_cents' = public.brand_lifetime_sales(pg_temp.u('brand')),
    'WS-4 lifetime_sales_cents is unchanged (the helper)');
END $$;

-- WS-5 parity with the sweep -----------------------------------------------------------------------
DO $$
DECLARE
  v_listed int := (SELECT sum((g->>'sales_count')::int)
    FROM jsonb_array_elements(public.brand_unfiled_payout_sales(pg_temp.u('brand'))) g);
  v_before int := (SELECT count(*) FROM public.payout_release_items i
    JOIN public.brand_payout_releases r ON r.id = i.release_id WHERE r.brand_id = pg_temp.u('brand'));
  v_after int; m jsonb;
BEGIN
  PERFORM public.run_payout_release_dark_sweep(now() + interval '2 days');
  v_after := (SELECT count(*) FROM public.payout_release_items i
    JOIN public.brand_payout_releases r ON r.id = i.release_id WHERE r.brand_id = pg_temp.u('brand'));
  PERFORM pg_temp.ok(v_after - v_before = v_listed AND v_listed = 3,
    format('WS-5 the sweep filed exactly the %s sales the helper listed (filed %s)', v_listed, v_after - v_before));
  PERFORM pg_temp.ok(public.brand_unfiled_payout_sales(pg_temp.u('brand')) = '[]'::jsonb,
    'WS-5 after the sweep nothing is waiting');
  m := pg_temp.screen('brand')->'money_map';
  PERFORM pg_temp.ok((m->>'waiting_cents')::bigint = 0 AND (m->>'on_its_way_cents')::bigint = 105050 + 218750
    AND pg_temp.gap(m) = 0, format('WS-5 the map still reconciles with the sales on their way, got %s', m));
END $$;

-- WS-6 late and fee unknown ----------------------------------------------------------------------
DO $$
DECLARE v jsonb := public.brand_unfiled_payout_sales(pg_temp.u('brand2'));
  g jsonb := (SELECT x FROM jsonb_array_elements(v) x WHERE x->>'surface' = 'order');
  c jsonb := (SELECT x FROM jsonb_array_elements(v) x WHERE x->>'surface' = 'rsvp_contribution');
BEGIN
  PERFORM pg_temp.ok((g->>'late')::boolean AND (g->>'fee_known')::boolean
    AND (g->>'net_cents')::bigint = 38200,
    format('WS-6 a 50 h old unfiled sale reads late (net 38,200), got %s', g));
  PERFORM pg_temp.ok(NOT (c->>'late')::boolean AND NOT (c->>'fee_known')::boolean
    AND c->>'offering_name' = 'Lantern Supper',
    format('WS-6 a chip-in with no fee recorded is fee-unknown, got %s', c));
END $$;

-- WS-7 permissions ---------------------------------------------------------------------------------
DO $$
DECLARE
  v_sql text := format('SELECT public.brand_get_payout_screen(%L::uuid)::text', pg_temp.u('brand'));
  v_stranger text := pg_temp.call(pg_temp.u('stranger'), v_sql);
  v_other text := pg_temp.call(pg_temp.u('other'), v_sql);
  v_direct text := pg_temp.call(pg_temp.u('host'),
    format('SELECT public.brand_unfiled_payout_sales(%L::uuid)::text', pg_temp.u('brand')));
BEGIN
  PERFORM pg_temp.ok(v_stranger LIKE 'ERR:42501:%', format('WS-7 a stranger is refused (%s)', v_stranger));
  PERFORM pg_temp.ok(v_other LIKE 'ERR:42501:%', format('WS-7 another brand''s owner is refused (%s)', v_other));
  PERFORM pg_temp.ok(v_direct LIKE 'ERR:42501:%', format('WS-7 authenticated cannot call the helper (%s)', v_direct));
END $$;

-- WS-8 plan: one brand's orders are reached through its events, never by scanning orders --------
DO $$
DECLARE v_plan text := ''; v_line text;
BEGIN
  SET LOCAL enable_seqscan = off;
  FOR v_line IN EXECUTE format($q$EXPLAIN (FORMAT TEXT)
    SELECT o.id FROM public.brands b JOIN public.events e ON e.brand_id = b.id
    JOIN public.orders o ON o.event_id = e.id
    WHERE b.id = %L AND o.payment_status IN ('paid','partial_refund')
      AND NOT EXISTS (SELECT 1 FROM public.payout_release_items i
        WHERE i.source_type = 'order' AND i.source_id = o.id)$q$, pg_temp.u('brand')) LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  RAISE NOTICE 'WS-8 plan: %', v_plan;
  PERFORM pg_temp.ok(v_plan NOT LIKE '%Seq Scan on orders%',
    format('WS-8 no sequential scan on orders for one brand (%s)', left(v_plan, 160)));
  RESET enable_seqscan;
END $$;

ROLLBACK;
