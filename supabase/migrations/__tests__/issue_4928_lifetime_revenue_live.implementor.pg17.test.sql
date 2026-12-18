-- MINGLA-INVARIANT: I-4928-LIFETIME-REVENUE-LIVE | issue #4928 | Host Home's lifetime revenue (brand_get_payout_screen.lifetime_sales_cents) is public.brand_lifetime_sales: every paid sale the brand has made on Mingla (any payment method, door cash and Tap to Pay included, every lane), net of refunds, per upper-case currency, read straight from the sale sources with no 24-hour wait, fee-snapshot or payout-cutover filter, so the figure does not change when the payout sweep files a sale.
-- issue #4928 — Host lifetime revenue counts every sale as it happens
-- (20290218024928_issue_4928_lifetime_revenue_live.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
--
--   LR-0  objects: the helper is SECURITY DEFINER with a pinned search_path, executable by neither
--         anon nor authenticated; the payout screen calls it
--   LR-1  one NGN brand (payout cutover one day ago), USD on a second event:
--           card sale 1 hour old, buyer total 10,500          -> counts 10,500 at once
--           cash door sale 5,000                              -> counts
--           card sale 10 days old (before the cutover) 7,000  -> counts
--           card sale 8,000 with 3,000 refunded               -> counts 5,000
--           free, pending, failed and fully refunded orders   -> count nothing
--           USD card sale 2,500 and a USD RSVP chip-in 1,200  -> USD 3,700, kept apart
--           another brand's 99,999 sale                       -> not counted
--         lifetime = {NGN: 27,500, USD: 3,700}
--   LR-2  filing the card sale on the payout ledger leaves the figure unchanged
--   LR-3  the host's payout screen lifetime_sales_cents equals the helper
--   LR-4  a stranger and another brand's owner are refused the payout screen (42501), and
--         authenticated cannot call the helper directly
--
-- Fails on revert: without 20290218024928 the helper is missing (LR-0) and the payout screen's
-- lifetime is the ledger sum, which reads {} before the ledger row and {NGN: 10500} after it
-- (LR-3 fails both times).
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('lr4928:' || p_tag)::uuid $$;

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

-- An order on p_event; p_status / p_method / p_total / p_refunded, created p_age ago.
CREATE FUNCTION pg_temp.ord(p_tag text, p_event text, p_status text, p_method text, p_total int,
  p_refunded int, p_age interval, p_currency text DEFAULT 'NGN') RETURNS void
LANGUAGE sql AS $$
  INSERT INTO public.orders(id, event_id, buyer_email, buyer_name, buyer_phone_e164, total_cents, currency,
    payment_method, payment_status, source, is_door_sale, door_payment_method, refunded_amount_cents,
    created_at, updated_at)
  VALUES (pg_temp.u(p_tag), pg_temp.u(p_event), p_tag || '@lr4928-guest.com', initcap(p_tag), '+447700900601',
    p_total, p_currency, p_method, p_status,
    CASE WHEN p_method = 'cash' THEN 'door_sale' ELSE 'online_checkout' END,
    p_method = 'cash', CASE WHEN p_method = 'cash' THEN 'cash' END, p_refunded,
    now() - p_age, now() - p_age)
$$;

BEGIN;

DO $fixture$
DECLARE v_tag text;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['host','other','stranger'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 'lr4928-' || v_tag || '@lr4928-staff.com');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.u(v_tag), 'lr4928-' || v_tag || '@lr4928-staff.com', initcap(v_tag) || ' Person', initcap(v_tag), 'Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;

  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_country, payout_hold_cutover_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'Harmattan Club LR4928', 'lr4928-brand', 'NGN', 'NG', now() - interval '1 day'),
         (pg_temp.u('brand2'), pg_temp.u('other'), 'Lantern Room LR4928', 'lr4928-brand2', 'NGN', 'NG', now() - interval '1 day');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'brand_owner', now()),
         (pg_temp.u('brand2'), pg_temp.u('other'), 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e1'), pg_temp.u('brand'), pg_temp.u('host'), 'Rooftop Supper', 'lr4928-e1', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN'),
         (pg_temp.u('e2'), pg_temp.u('brand'), pg_temp.u('host'), 'London Supper', 'lr4928-e2', 'event', 'scheduled', 'public', 'Europe/London', 'USD'),
         (pg_temp.u('e3'), pg_temp.u('brand2'), pg_temp.u('other'), 'Other Supper', 'lr4928-e3', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN');

  -- Card sale an hour old: buyer total (10,500) is the gross the ledger uses (#3872 F10).
  INSERT INTO public.orders(id, event_id, buyer_email, buyer_name, buyer_phone_e164, total_cents, currency,
    payment_method, payment_status, source, list_subtotal_cents, discount_cents, net_subtotal_cents,
    buyer_fees_cents, tax_cents, buyer_total_cents, pricing_source, created_at, updated_at)
  VALUES (pg_temp.u('card'), pg_temp.u('e1'), 'card@lr4928-guest.com', 'Card', '+447700900601', 10000, 'NGN',
    'online_card', 'paid', 'online_checkout', 10000, 0, 10000, 500, 0, 10500, 'computed_at_checkout',
    now() - interval '1 hour', now() - interval '1 hour');
  PERFORM pg_temp.ord('cash', 'e1', 'paid', 'cash', 5000, 0, interval '2 hours');
  PERFORM pg_temp.ord('precut', 'e1', 'paid', 'online_card', 7000, 0, interval '10 days');
  PERFORM pg_temp.ord('partial', 'e1', 'partial_refund', 'online_card', 8000, 3000, interval '3 days');
  PERFORM pg_temp.ord('free', 'e1', 'paid', 'free', 0, 0, interval '1 hour');
  PERFORM pg_temp.ord('pending', 'e1', 'pending', 'online_card', 9000, 0, interval '1 hour');
  PERFORM pg_temp.ord('failed', 'e1', 'failed', 'online_card', 9000, 0, interval '1 hour');
  PERFORM pg_temp.ord('refunded', 'e1', 'refunded', 'online_card', 4000, 4000, interval '3 days');
  PERFORM pg_temp.ord('usd', 'e2', 'paid', 'online_card', 2500, 0, interval '1 hour', 'USD');
  PERFORM pg_temp.ord('elsewhere', 'e3', 'paid', 'online_card', 99999, 0, interval '1 hour');

  INSERT INTO public.event_rsvp_contributions(id, event_id, brand_id, provider, currency, amount_cents,
    buyer_total_cents, pricing_breakdown, status, paid_at)
  VALUES (pg_temp.u('chipin'), pg_temp.u('e2'), pg_temp.u('brand'), 'stripe', 'usd', 1000, 1200, '{}'::jsonb,
    'paid', now() - interval '30 minutes');
  PERFORM set_config('session_replication_role', 'origin', true);
END
$fixture$;

-- LR-0 objects -----------------------------------------------------------------------------------
DO $$
DECLARE p record;
BEGIN
  SELECT pr.prosecdef, pr.proconfig INTO p FROM pg_proc pr
   WHERE pr.oid = 'public.brand_lifetime_sales(uuid)'::regprocedure;
  PERFORM pg_temp.ok(p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp'],
    'LR-0 brand_lifetime_sales is SECURITY DEFINER with a pinned search_path');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.brand_lifetime_sales(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brand_lifetime_sales(uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.brand_lifetime_sales(uuid)', 'EXECUTE'),
    'LR-0 the helper is internal: service_role only');
  PERFORM pg_temp.ok(has_function_privilege('authenticated', 'public.brand_get_payout_screen(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brand_get_payout_screen(uuid)', 'EXECUTE'),
    'LR-0 the payout screen keeps its grants');
  PERFORM pg_temp.ok(pg_get_functiondef('public.brand_get_payout_screen(uuid)'::regprocedure)
      LIKE '%v_lifetime_sales:=public.brand_lifetime_sales(p_brand_id);%',
    'LR-0 the payout screen reads lifetime revenue from the helper');
END $$;

-- LR-1 every sale counts at once -----------------------------------------------------------------
DO $$
DECLARE v jsonb := public.brand_lifetime_sales(pg_temp.u('brand'));
BEGIN
  PERFORM pg_temp.ok(v = '{"NGN": 27500, "USD": 3700}'::jsonb,
    format('LR-1 lifetime is NGN 27,500 (card 10,500 + cash 5,000 + pre-cutover 7,000 + 5,000 after a partial refund) and USD 3,700, got %s', v));
  PERFORM pg_temp.ok(public.brand_lifetime_sales(pg_temp.u('brand2')) = '{"NGN": 99999}'::jsonb,
    'LR-1 the other brand only sees its own sale');
END $$;

-- LR-2 filing the sale on the payout ledger leaves the figure unchanged ---------------------------
DO $$
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brand_payout_releases(id, brand_id, occurrence_key, surface, provider, currency,
    anchor_end_at, releasable_at, gross_cents, net_release_cents)
  VALUES (pg_temp.u('release'), pg_temp.u('brand'), 'lr4928', 'order', 'paystack', 'ngn',
    now(), now() + interval '1 day', 10500, 10000);
  INSERT INTO public.payout_release_items(release_id, source_type, source_id, gross_cents, net_cents, source_finalized_at)
  VALUES (pg_temp.u('release'), 'order', pg_temp.u('card'), 10500, 10000, now() - interval '1 hour');
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.ok(public.brand_lifetime_sales(pg_temp.u('brand')) = '{"NGN": 27500, "USD": 3700}'::jsonb,
    'LR-2 the figure is the same after the sweep files the card sale');
END $$;

-- LR-3 / LR-4 the payout screen, as the host and as outsiders --------------------------------------
DO $$
DECLARE
  v_sql text := format('SELECT public.brand_get_payout_screen(%L::uuid)::text', pg_temp.u('brand'));
  v_host text := pg_temp.call(pg_temp.u('host'), v_sql);
  v_stranger text := pg_temp.call(pg_temp.u('stranger'), v_sql);
  v_other text := pg_temp.call(pg_temp.u('other'), v_sql);
  v_direct text := pg_temp.call(pg_temp.u('host'),
    format('SELECT public.brand_lifetime_sales(%L::uuid)::text', pg_temp.u('brand')));
BEGIN
  PERFORM pg_temp.ok(v_host NOT LIKE 'ERR:%', format('LR-3 the host reads the payout screen (%s)', left(v_host, 200)));
  PERFORM pg_temp.ok((v_host::jsonb)->'lifetime_sales_cents' = public.brand_lifetime_sales(pg_temp.u('brand')),
    format('LR-3 payout screen lifetime equals the helper, got %s', (v_host::jsonb)->'lifetime_sales_cents'));
  PERFORM pg_temp.ok(v_stranger LIKE 'ERR:42501:%', format('LR-4 a stranger is refused (%s)', v_stranger));
  PERFORM pg_temp.ok(v_other LIKE 'ERR:42501:%', format('LR-4 another brand''s owner is refused (%s)', v_other));
  PERFORM pg_temp.ok(v_direct LIKE 'ERR:42501:%', format('LR-4 authenticated cannot call the helper (%s)', v_direct));
END $$;

ROLLBACK;
