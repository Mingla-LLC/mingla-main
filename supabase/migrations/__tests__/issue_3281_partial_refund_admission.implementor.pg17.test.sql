-- Issue #3281 bundle 7a: a guest who kept a ticket after a partial refund
-- still gets in, and refunding only an add-on never takes the tickets away.
-- Migration 20290319003281_issue_3281_partial_refund_admission.sql adds
-- issue_3281_order_admits and patches biz_ticket_scan,
-- issue_4931_roster_check_in and issue_2097_record_buyer_refund in place.
-- Run after the full chain on PostgreSQL 17; everything rolls back.
--   A1  a paid order: both tickets scan in, a second scan is a duplicate.
--   A2  one of two tickets refunded by the host (biz_refund_order then
--       biz_refund_order_commit): the kept ticket scans in, the refunded one
--       is void.
--   A3  the same through the Stripe path (prepare, record, finalize) with
--       day passes.
--   A4  an order that is refunded, pending, failed or cancelled admits
--       nobody, by scan or by name.
--   A5  on a partly refunded order a ticket that is itself refunded, pending
--       refund, void or transferred is still void; a used one is a duplicate.
--   A6  a cancelled booking that kept a deposit (partial_refund with
--       cancelled_at set) admits nobody.
--   A7  a cancelled booking that is still paid (nothing refunded yet) admits
--       nobody. New: it scanned in before this change.
--   A8  name check-in on a partly refunded order, by order and by person.
--   A9  name check-in when the kept ticket is already used, or is a day pass.
--   A10 a refund of only the add-on, Stripe path: no ticket is set aside.
--   A11 a refund of one ticket and the add-on: exactly one ticket set aside.
--   A12 a whole order refunded by its ticket lines.
--   A13 a refund with no lines at all (the old whole-order shape) still sets
--       every ticket aside.
--   A14 every free ticket handed back with its paid add-ons.
--   A15 one of two free tickets handed back: the known gap, pinned.
--   A16 a refund made from the provider dashboard (webhook commit).
--   A17 the helper: its truth table, attributes and grants.
--   A18 the three patched functions keep their attributes and grants, and
--       their live text carries the change.
--   A19 the refusals for a scanner or host with no authority are unchanged.
-- MINGLA-INVARIANT: I-3281-PARTIAL-REFUND-ADMITS | issue #3281 | biz_ticket_scan and issue_4931_roster_check_in admit a ticket only when issue_3281_order_admits(orders.payment_status, orders.cancelled_at) is true (paid or partial_refund, on an order that is not cancelled) and the ticket itself is valid; issue_2097_record_buyer_refund sets aside every valid ticket of an order only for a refund that has no ticket line and either no add-on line or refund_request_manifest.is_full_refund = true.
-- FAILS-ON-REVERT: each line was run on a fresh database (first failure shown).
--   the scan gate back on payment_status <> 'paid'
--     -> A2 kept ticket scans in
--   the helper without the cancelled test
--     -> A6 a valid ticket on a cancelled partial_refund order scans void
--   the helper's cancelled test only for partial_refund
--     -> A7 a valid ticket on a cancelled paid order scans void
--   the helper true for 'refunded'
--     -> A4 a valid ticket on a refunded order scans void
--   the name check-in's "used" test back on payment_status = 'paid'
--     -> A8 a second name check-in is a duplicate and admits 0
--   the name check-in's skip test back on payment_status <> 'paid'
--     -> A8 name check-in on a partial_refund order succeeds and admits 1
--   the refund fallback back on plain IF NOT FOUND
--     -> A10 an add-on-only refund sets no ticket aside
--   the refund fallback without its is_full_refund half
--     -> A14 both free tickets and the order are refunded
--   the name check-in's "used" test ignoring the cancelled mark
--     -> X1
--   a refund with no manifest treated as a full refund
--     -> X2
--   the refund fallback removed
--     -> A13 a refund with no lines sets both tickets aside
--   the helper granted to anon
--     -> A17 grants: anon and authenticated cannot execute the helper
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.a_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
END $$;

-- ---------------------------------------------------------------- fixtures
-- One brand on Stripe, one event running now, a paid tier (GA 1500), a free
-- tier, and a paid add-on (Parking 500).
INSERT INTO auth.users(id, email) VALUES
  ('32817a00-0000-4000-8000-000000000001', 'i3281pra-owner@mingla.test'),
  ('32817a00-0000-4000-8000-000000000002', 'i3281pra-stranger@mingla.test');
INSERT INTO public.creator_accounts(id, email) VALUES
  ('32817a00-0000-4000-8000-000000000001', 'i3281pra-owner@mingla.test'),
  ('32817a00-0000-4000-8000-000000000002', 'i3281pra-stranger@mingla.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider, payment_country)
VALUES ('32817a00-0000-4000-8100-000000000001', '32817a00-0000-4000-8000-000000000001',
        'PRA brand', 'i3281-pra-brand', 'GBP', 'stripe', 'GB');
INSERT INTO public.stripe_connect_accounts(brand_id, stripe_account_id, charges_enabled, payouts_enabled, country, default_currency)
VALUES ('32817a00-0000-4000-8100-000000000001', 'acct_i3281pra', true, true, 'GB', 'gbp');
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, currency)
VALUES ('32817a00-0000-4000-8200-000000000001', '32817a00-0000-4000-8100-000000000001',
        '32817a00-0000-4000-8000-000000000001', 'PRA event', 'i3281-pra-event', 'event',
        'scheduled', 'public', 'UTC', 'GBP');
INSERT INTO public.event_dates(id, event_id, start_at, end_at, timezone, is_master, occurrence_key)
VALUES ('32817a00-0000-4000-8250-000000000001', '32817a00-0000-4000-8200-000000000001',
        now() - interval '30 minutes', now() + interval '3 hours', 'UTC', true, 'd1');
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, quantity_total, is_unlimited,
                                min_purchase_qty, max_purchase_qty, available_online, available_in_person)
VALUES ('32817a00-0000-4000-8300-000000000001', '32817a00-0000-4000-8200-000000000001',
        'GA', 1500, 'GBP', false, 100, false, 1, 10, true, false),
       ('32817a00-0000-4000-8300-000000000009', '32817a00-0000-4000-8200-000000000001',
        'Free', 0, NULL, true, 100, false, 1, 10, true, false);
INSERT INTO public.ticket_add_ons(id, event_id, name, price_cents, quantity_total, is_unlimited, max_per_ticket)
VALUES ('32817a00-0000-4000-8350-000000000001', '32817a00-0000-4000-8200-000000000001',
        'Parking', 500, NULL, true, 2);
INSERT INTO public.ticket_add_on_links(add_on_id, event_id, target_kind, ticket_type_id)
VALUES ('32817a00-0000-4000-8350-000000000001', '32817a00-0000-4000-8200-000000000001',
        'ticket_type', '32817a00-0000-4000-8300-000000000001');

-- Ids are built from the order's number n: order ...8400-n, its ticket line
-- ...8410-n, its add-on line ...8420-n, its tickets ...8500-(10n+1) and
-- ...8500-(10n+2). The first ticket is the older one.
CREATE FUNCTION pg_temp.a_id(p_block text, p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('32817a00-0000-4000-' || p_block || '-' || lpad(p_n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.a_ticket(p_n integer, p_which integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT pg_temp.a_id('8500', p_n * 10 + p_which) $$;

-- A paid order (3500): two GA tickets and one Parking. p_days: the tickets
-- are day passes (they carry ticket_event_dates rows). p_free: two free
-- tickets and two Parking instead (1000).
CREATE FUNCTION pg_temp.a_order(p_n integer, p_days boolean DEFAULT false, p_free boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  o uuid := pg_temp.a_id('8400', p_n);
  l uuid := pg_temp.a_id('8410', p_n);
  v_tier uuid := CASE WHEN p_free THEN '32817a00-0000-4000-8300-000000000009'::uuid
                      ELSE '32817a00-0000-4000-8300-000000000001'::uuid END;
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_email, buyer_name, total_cents, currency, payment_method,
    payment_status, source, stripe_payment_intent_id, stripe_charge_id, stripe_application_fee_amount_cents,
    event_date_id, confirmed_at, buyer_phone_e164)
  VALUES (o, '32817a00-0000-4000-8200-000000000001', 'g' || p_n || '@mingla.test', 'Guest ' || p_n,
    CASE WHEN p_free THEN 1000 ELSE 3500 END, 'GBP', 'online_card', 'paid', 'online_checkout',
    'pi_pra_' || p_n, 'ch_pra_' || p_n, 350, '32817a00-0000-4000-8250-000000000001', now(),
    '+44770090' || lpad(p_n::text, 4, '0'));
  INSERT INTO public.order_line_items(id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents)
  VALUES (l, o, v_tier, 2, CASE WHEN p_free THEN 0 ELSE 1500 END, CASE WHEN p_free THEN 0 ELSE 3000 END);
  INSERT INTO public.tickets(id, order_id, event_id, ticket_type_id, status, qr_code, qr_token_hash, order_line_item_id, created_at)
  VALUES (pg_temp.a_ticket(p_n, 1), o, '32817a00-0000-4000-8200-000000000001', v_tier, 'valid',
          'pra-' || p_n || '-1', 'h' || p_n || '1', l, now() - interval '2 seconds'),
         (pg_temp.a_ticket(p_n, 2), o, '32817a00-0000-4000-8200-000000000001', v_tier, 'valid',
          'pra-' || p_n || '-2', 'h' || p_n || '2', l, now() - interval '1 second');
  IF p_days THEN
    INSERT INTO public.ticket_event_dates(ticket_id, event_date_id)
    SELECT id, '32817a00-0000-4000-8250-000000000001' FROM public.tickets WHERE order_id = o;
  END IF;
  INSERT INTO public.order_add_on_line_items(id, order_id, ticket_add_on_id, ticket_type_id, add_on_name_at_order,
    ticket_type_name_at_order, quantity, unit_price_cents, total_cents)
  VALUES (pg_temp.a_id('8420', p_n), o, '32817a00-0000-4000-8350-000000000001', v_tier, 'Parking',
    CASE WHEN p_free THEN 'Free' ELSE 'GA' END, CASE WHEN p_free THEN 2 ELSE 1 END, 500,
    CASE WHEN p_free THEN 1000 ELSE 500 END);
  RETURN o;
END $$;

-- What the door scanner answers for a ticket (the owner scans).
CREATE FUNCTION pg_temp.a_scan(p_ticket uuid, p_scanner uuid DEFAULT '32817a00-0000-4000-8000-000000000001')
RETURNS text LANGUAGE sql AS $$
  SELECT public.biz_ticket_scan('32817a00-0000-4000-8200-000000000001',
           public.biz_ticket_checkout_qr_payload(t.id, t.qr_token_hash, 'pepper-pra-0123456789abcdef0123456789abcdef'),
           p_scanner, 'pepper-pra-0123456789abcdef0123456789abcdef') ->> 'result'
    FROM public.tickets t WHERE t.id = p_ticket $$;
-- The name check-in for an order's row, as "result/admitted".
CREATE FUNCTION pg_temp.a_roster(p_key text) RETURNS text LANGUAGE sql AS $$
  SELECT (r ->> 'result') || '/' || (r ->> 'admitted')
    FROM public.issue_4931_roster_check_in('32817a00-0000-4000-8200-000000000001', p_key) r $$;
-- "order status/refunded amount tickets=first,second".
CREATE FUNCTION pg_temp.a_state(p_n integer) RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT payment_status || '/' || COALESCE(refunded_amount_cents, 0)
            FROM public.orders WHERE id = pg_temp.a_id('8400', p_n))
      || ' tickets=' || (SELECT string_agg(status, ',' ORDER BY qr_code)
                           FROM public.tickets WHERE order_id = pg_temp.a_id('8400', p_n)) $$;
CREATE FUNCTION pg_temp.a_set_aside(p_n integer) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.ticket_refund_quarantine q
    JOIN public.ticket_refund_attempts a ON a.id = q.attempt_id
   WHERE a.order_id = pg_temp.a_id('8400', p_n) $$;
-- The host asks for a refund of these lines; returns the refunds row id.
CREATE FUNCTION pg_temp.a_request(p_n integer, p_ticket_qty integer, p_add_on_qty integer) RETURNS uuid
LANGUAGE sql AS $$
  SELECT (public.biz_refund_order(pg_temp.a_id('8400', p_n),
    (SELECT jsonb_agg(x) FROM (
       SELECT jsonb_build_object('order_line_item_id', pg_temp.a_id('8410', p_n), 'quantity', p_ticket_qty) AS x
        WHERE p_ticket_qty > 0
       UNION ALL
       SELECT jsonb_build_object('order_add_on_line_item_id', pg_temp.a_id('8420', p_n), 'quantity', p_add_on_qty)
        WHERE p_add_on_qty > 0) s),
    'Requested by the guest at the door', 'pra-key-' || p_n) ->> 'refund_id')::uuid $$;

-- The Stripe path in its three steps, as the refund edge function runs them.
-- Step 1 answers the lease the next two steps need.
CREATE FUNCTION pg_temp.a_prepare(p_refund uuid, p_tag text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r public.refunds%ROWTYPE; s jsonb; v_owner uuid := md5('pra-lease-' || p_tag)::uuid; v_total integer;
BEGIN
  SELECT * INTO r FROM public.refunds WHERE id = p_refund;
  SELECT total_cents INTO v_total FROM public.orders WHERE id = r.order_id;
  s := public.issue_2097_prepare_refund_attempt(p_refund, 'fp-' || p_tag, 'test', 'acct_i3281pra', 'gbp',
         r.stripe_charge_id, r.stripe_payment_intent_id, 'fee_' || p_tag, '350', v_total::text,
         r.amount_cents::text, '[]'::jsonb, '0', true, 1, v_owner);
  IF (s ->> 'provider_call_permitted')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'fixture: refund attempt not permitted: %', s;
  END IF;
  RETURN s || jsonb_build_object('lease_owner', v_owner, 'tag', p_tag, 'amount', r.amount_cents,
    'fee', GREATEST(1, (350::numeric * r.amount_cents / v_total)::integer));
END $$;
CREATE FUNCTION pg_temp.a_record(p_lease jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.issue_2097_record_buyer_refund((p_lease ->> 'attempt_id')::uuid, (p_lease ->> 'lease_owner')::uuid,
    (p_lease ->> 'lease_epoch')::bigint, 're_' || (p_lease ->> 'tag'), p_lease ->> 'amount') $$;
CREATE FUNCTION pg_temp.a_finalize(p_lease jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT public.issue_2097_finalize_refund_attempt((p_lease ->> 'attempt_id')::uuid, (p_lease ->> 'lease_owner')::uuid,
    (p_lease ->> 'lease_epoch')::bigint, 'succeeded_positive', 'fr_' || (p_lease ->> 'tag'),
    p_lease ->> 'fee', p_lease ->> 'fee', NULL) ->> 'new_payment_status' $$;
-- All three steps; answers the order's new payment status.
CREATE FUNCTION pg_temp.a_settle(p_refund uuid, p_tag text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE s jsonb := pg_temp.a_prepare(p_refund, p_tag);
BEGIN
  PERFORM pg_temp.a_record(s);
  RETURN pg_temp.a_finalize(s);
END $$;

-- The host is signed in for everything below.
SELECT set_config('request.jwt.claim.sub', '32817a00-0000-4000-8000-000000000001', true);
SELECT set_config('request.jwt.claims',
  json_build_object('sub', '32817a00-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

SELECT pg_temp.a_assert(public.issue_3281_add_on_switch('free_parent_enabled'),
  'fixture: free tickets may carry paid add-ons (free_parent_enabled is on)');

-- ------------------------------------------------ A1: a paid order
SELECT pg_temp.a_order(1);
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(1, 1)) = 'success', 'A1 first ticket of a paid order scans in');
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(1, 2)) = 'success', 'A1 second ticket of a paid order scans in');
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(1, 1)) = 'duplicate', 'A1 a second scan is a duplicate');

-- ---------------- A2: one of two tickets refunded by the host (commit path)
SELECT pg_temp.a_order(2);
SELECT pg_temp.a_assert(
  public.biz_refund_order_commit(pg_temp.a_request(2, 1, 0), 're_pra_2', 0, 'succeeded', NULL) ->> 'new_payment_status'
    = 'partial_refund', 'A2 the order is partial_refund after one ticket is refunded');
SELECT pg_temp.a_assert(pg_temp.a_state(2) = 'partial_refund/1500 tickets=refunded,valid',
  format('A2 the older ticket is refunded, the other kept, got %s', pg_temp.a_state(2)));
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(2, 1)) = 'void', 'A2 refunded ticket scans void');
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(2, 2)) = 'success', 'A2 kept ticket scans in');
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(2, 2)) = 'duplicate', 'A2 kept ticket scanned again is a duplicate');
SELECT pg_temp.a_assert((SELECT status FROM public.tickets WHERE id = pg_temp.a_ticket(2, 2)) = 'used',
  'A2 kept ticket is used after its scan');

-- -------------------- A3: the same through the Stripe path, with day passes
SELECT pg_temp.a_order(3, true);
SELECT pg_temp.a_assert(pg_temp.a_settle(pg_temp.a_request(3, 1, 0), 'a3') = 'partial_refund',
  'A3 the order is partial_refund after one day pass is refunded');
SELECT pg_temp.a_assert(pg_temp.a_state(3) = 'partial_refund/1500 tickets=refunded,valid',
  format('A3 the older pass is refunded, the other kept, got %s', pg_temp.a_state(3)));
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(3, 1)) = 'void', 'A3 refunded day pass scans void');
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(3, 2)) = 'success', 'A3 kept day pass scans in');

-- -------------- A4: other order states admit nobody, by scan or by name
DO $a4$
DECLARE v_status text; v_n integer := 40;
BEGIN
  FOREACH v_status IN ARRAY ARRAY['refunded', 'pending', 'failed', 'cancelled'] LOOP
    v_n := v_n + 1;
    PERFORM pg_temp.a_order(v_n);
    UPDATE public.orders SET payment_status = v_status WHERE id = pg_temp.a_id('8400', v_n);
    PERFORM pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(v_n, 1)) = 'void',
      format('A4 a valid ticket on a %s order scans void', v_status));
    PERFORM pg_temp.a_assert(pg_temp.a_roster('order:' || pg_temp.a_id('8400', v_n)) = 'not_eligible/0',
      format('A4 name check-in on a %s order is not_eligible and admits 0', v_status));
    PERFORM pg_temp.a_assert(
      (SELECT count(*) FROM public.tickets WHERE order_id = pg_temp.a_id('8400', v_n) AND status = 'valid') = 2,
      format('A4 the tickets of a %s order stay valid', v_status));
  END LOOP;
END;
$a4$;

-- ------ A5: on a partly refunded order the ticket's own state still decides
SELECT pg_temp.a_order(5);
UPDATE public.orders SET payment_status = 'partial_refund', refunded_amount_cents = 500
 WHERE id = pg_temp.a_id('8400', 5);
DO $a5$
DECLARE v_status text; v_got text; v_want text;
BEGIN
  FOREACH v_status IN ARRAY ARRAY['refunded', 'refund_pending', 'void', 'transferred', 'used'] LOOP
    v_got := NULL;
    -- Each state starts from a valid ticket: the change is undone after its scan.
    BEGIN
      UPDATE public.tickets SET status = v_status WHERE id = pg_temp.a_ticket(5, 1);
      v_got := pg_temp.a_scan(pg_temp.a_ticket(5, 1));
      RAISE EXCEPTION 'a5 undo';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM <> 'a5 undo' THEN RAISE; END IF;
    END;
    v_want := CASE v_status WHEN 'used' THEN 'duplicate' ELSE 'void' END;
    PERFORM pg_temp.a_assert(v_got = v_want,
      format('A5 a %s ticket on a partial_refund order scans %s, got %s', v_status, v_want, v_got));
  END LOOP;
END;
$a5$;

-- ---------- A6: a cancelled booking that kept a deposit admits nobody
SELECT pg_temp.a_order(6);
UPDATE public.orders
   SET cancelled_at = now(), cancellation_reason = 'traveller cancelled',
       payment_status = 'partial_refund', refunded_amount_cents = 2000
 WHERE id = pg_temp.a_id('8400', 6);
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(6, 1)) = 'void',
  'A6 a valid ticket on a cancelled partial_refund order scans void');
SELECT pg_temp.a_assert(pg_temp.a_roster('order:' || pg_temp.a_id('8400', 6)) = 'not_eligible/0',
  'A6 name check-in on a cancelled partial_refund order is not_eligible');
SELECT pg_temp.a_assert(pg_temp.a_state(6) = 'partial_refund/2000 tickets=valid,valid',
  'A6 the cancelled booking and its tickets are untouched');

-- ------ A7: a cancelled booking that is still paid admits nobody
-- Cancelling a trip booking with nothing refunded (or with the refund still
-- on its way) leaves the order paid, cancelled_at set and its tickets valid.
-- Before this change the scan and the name check-in read payment_status
-- only, so it admitted its tickets.
SELECT pg_temp.a_order(7);
SELECT pg_temp.a_order(8);
UPDATE public.orders SET cancelled_at = now(), cancellation_reason = 'marked cancelled'
 WHERE id IN (pg_temp.a_id('8400', 7), pg_temp.a_id('8400', 8));
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(7, 1)) = 'void',
  'A7 a valid ticket on a cancelled paid order scans void');
SELECT pg_temp.a_assert(pg_temp.a_roster('order:' || pg_temp.a_id('8400', 8)) = 'not_eligible/0',
  format('A7 a cancelled paid order is not eligible for name check-in, got %s',
         pg_temp.a_roster('order:' || pg_temp.a_id('8400', 8))));
SELECT pg_temp.a_assert(pg_temp.a_state(7) = 'paid/0 tickets=valid,valid' AND pg_temp.a_state(8) = 'paid/0 tickets=valid,valid',
  'A7 the cancelled paid orders and their tickets are untouched');

-- --------------- A8: name check-in on a partly refunded order
SELECT pg_temp.a_order(9);
SELECT public.biz_refund_order_commit(pg_temp.a_request(9, 1, 0), 're_pra_9', 0, 'succeeded', NULL);
SELECT pg_temp.a_assert(pg_temp.a_roster('order:' || pg_temp.a_id('8400', 9)) = 'success/1',
  'A8 name check-in on a partial_refund order succeeds and admits 1');
SELECT pg_temp.a_assert(pg_temp.a_state(9) = 'partial_refund/1500 tickets=refunded,used',
  format('A8 only the kept ticket becomes used, got %s', pg_temp.a_state(9)));
SELECT pg_temp.a_assert(pg_temp.a_roster('order:' || pg_temp.a_id('8400', 9)) = 'duplicate/0',
  'A8 a second name check-in is a duplicate and admits 0');
-- By person: the buyer's guest record is linked to the order.
SELECT pg_temp.a_order(10);
SELECT public.biz_refund_order_commit(pg_temp.a_request(10, 1, 0), 're_pra_10', 0, 'succeeded', NULL);
INSERT INTO public.brand_people(id, brand_id, display_name)
VALUES ('32817a00-0000-4000-8700-000000000010', '32817a00-0000-4000-8100-000000000001', 'Guest 10');
UPDATE public.brand_person_source_links SET detached_at = now()
 WHERE source_kind = 'order' AND source_id = pg_temp.a_id('8400', 10) AND detached_at IS NULL;
INSERT INTO public.brand_person_source_links(brand_id, brand_person_id, source_kind, source_id, link_method, source_occurred_at)
VALUES ('32817a00-0000-4000-8100-000000000001', '32817a00-0000-4000-8700-000000000010', 'order',
        pg_temp.a_id('8400', 10), 'manual_resolution', now());
SELECT pg_temp.a_assert(pg_temp.a_roster('person:32817a00-0000-4000-8700-000000000010') = 'success/1',
  'A8 name check-in by person on a partial_refund order succeeds and admits 1');
SELECT pg_temp.a_assert(pg_temp.a_state(10) = 'partial_refund/1500 tickets=refunded,used',
  format('A8 by person only the kept ticket becomes used, got %s', pg_temp.a_state(10)));
SELECT pg_temp.a_assert(pg_temp.a_roster('person:32817a00-0000-4000-8700-000000000010') = 'duplicate/0',
  'A8 a second name check-in by person is a duplicate');

-- ---- A9: name check-in when the kept ticket is used, or is a day pass
SELECT pg_temp.a_order(11);
SELECT public.biz_refund_order_commit(pg_temp.a_request(11, 1, 0), 're_pra_11', 0, 'succeeded', NULL);
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(11, 2)) = 'success', 'A9 fixture: the kept ticket scans in');
SELECT pg_temp.a_assert(pg_temp.a_roster('order:' || pg_temp.a_id('8400', 11)) = 'duplicate/0',
  'A9 name check-in after the kept ticket was scanned is a duplicate');
SELECT pg_temp.a_order(12, true);
SELECT public.biz_refund_order_commit(pg_temp.a_request(12, 1, 0), 're_pra_12', 0, 'succeeded', NULL);
SELECT pg_temp.a_assert(pg_temp.a_roster('order:' || pg_temp.a_id('8400', 12)) = 'scan_needed/0',
  'A9 name check-in when the kept ticket is a day pass answers scan_needed');
SELECT pg_temp.a_assert(pg_temp.a_state(12) = 'partial_refund/1500 tickets=refunded,valid',
  'A9 the kept day pass stays valid');

-- ------------- A10: a refund of only the add-on, Stripe path
SELECT pg_temp.a_order(13);
SELECT pg_temp.a_order(14);
SELECT sold_count AS ga_sold FROM public.ticket_types WHERE id = '32817a00-0000-4000-8300-000000000001' \gset
SELECT pg_temp.a_prepare(pg_temp.a_request(13, 0, 1), 'a10') AS lease \gset
SELECT pg_temp.a_assert((pg_temp.a_record(:'lease') ->> 'status') = 'pending_visibility',
  'A10 the add-on refund is recorded');
SELECT pg_temp.a_assert(pg_temp.a_set_aside(13) = 0, 'A10 an add-on-only refund sets no ticket aside');
SELECT pg_temp.a_assert(pg_temp.a_state(13) = 'paid/0 tickets=valid,valid',
  format('A10 both tickets are valid between record and finalize, got %s', pg_temp.a_state(13)));
SELECT pg_temp.a_assert(pg_temp.a_finalize(:'lease') = 'partial_refund', 'A10 the order settles as partial_refund');
SELECT pg_temp.a_assert(pg_temp.a_set_aside(13) = 0, 'A10 still no ticket set aside after finalize');
SELECT pg_temp.a_assert(pg_temp.a_state(13) = 'partial_refund/500 tickets=valid,valid',
  format('A10 the order is partial_refund with 500 refunded and both tickets valid, got %s', pg_temp.a_state(13)));
SELECT pg_temp.a_assert(
  (SELECT sold_count FROM public.ticket_types WHERE id = '32817a00-0000-4000-8300-000000000001') = :ga_sold,
  'A10 the tier sold count is unchanged by an add-on refund');
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(13, 1)) = 'success'
                    AND pg_temp.a_scan(pg_temp.a_ticket(13, 2)) = 'success',
  'A10 both tickets scan in after the add-on refund');
SELECT pg_temp.a_assert(pg_temp.a_settle(pg_temp.a_request(14, 0, 1), 'a10b') = 'partial_refund',
  'A10 the twin order settles as partial_refund');
SELECT pg_temp.a_assert(pg_temp.a_roster('order:' || pg_temp.a_id('8400', 14)) = 'success/2',
  'A10 name check-in admits both guests after the add-on refund');

-- ------------- A11: one ticket and the add-on, Stripe path
SELECT pg_temp.a_order(15);
SELECT pg_temp.a_prepare(pg_temp.a_request(15, 1, 1), 'a11') AS lease \gset
SELECT pg_temp.a_assert((pg_temp.a_record(:'lease') ->> 'idempotent_replay') = 'false', 'A11 the mixed refund is recorded');
SELECT pg_temp.a_assert(
  (SELECT array_agg(q.ticket_id) FROM public.ticket_refund_quarantine q
     JOIN public.ticket_refund_attempts a ON a.id = q.attempt_id
    WHERE a.order_id = pg_temp.a_id('8400', 15)) = ARRAY[pg_temp.a_ticket(15, 1)],
  'A11 exactly one ticket, the oldest valid one, is set aside');
SELECT pg_temp.a_assert(pg_temp.a_state(15) = 'paid/0 tickets=refund_pending,valid',
  format('A11 between record and finalize the set-aside ticket is refund_pending, got %s', pg_temp.a_state(15)));
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(15, 1)) = 'void', 'A11 the set-aside ticket scans void');
SELECT pg_temp.a_assert((pg_temp.a_record(:'lease') ->> 'idempotent_replay') = 'true',
  'A11 recording the same refund id again is an idempotent replay');
SELECT pg_temp.a_assert(pg_temp.a_set_aside(15) = 1, 'A11 the replay sets no further ticket aside');
SELECT pg_temp.a_assert(pg_temp.a_finalize(:'lease') = 'partial_refund', 'A11 the order settles as partial_refund');
SELECT pg_temp.a_assert(pg_temp.a_state(15) = 'partial_refund/2000 tickets=refunded,valid',
  format('A11 one ticket refunded, one kept, got %s', pg_temp.a_state(15)));
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(15, 2)) = 'success', 'A11 the kept ticket scans in');

-- ------------- A12: the whole order by its ticket lines, Stripe path
SELECT pg_temp.a_order(16);
SELECT pg_temp.a_settle(pg_temp.a_request(16, 2, 0), 'a12') AS a12_status \gset
SELECT pg_temp.a_assert(pg_temp.a_state(16) = 'refunded/3500 tickets=refunded,refunded',
  format('A12 both tickets and the order are refunded, got %s', pg_temp.a_state(16)));
SELECT pg_temp.a_assert(:'a12_status' = 'refunded', 'A12 finalize answers refunded');
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(16, 1)) = 'void'
                    AND pg_temp.a_scan(pg_temp.a_ticket(16, 2)) = 'void',
  'A12 both tickets of a refunded order scan void');

-- ---- A13: a refund with no lines at all (the old whole-order shape)
SELECT pg_temp.a_order(17);
INSERT INTO public.refunds(id, order_id, amount_cents, currency, reason, status, stripe_payment_intent_id, stripe_charge_id, metadata)
VALUES ('32817a00-0000-4000-8600-000000000017', pg_temp.a_id('8400', 17), 3500, 'GBP',
        'legacy whole order', 'pending', 'pi_pra_17', 'ch_pra_17', '{}');
SELECT pg_temp.a_prepare('32817a00-0000-4000-8600-000000000017', 'a13') AS lease \gset
SELECT pg_temp.a_record(:'lease');
SELECT pg_temp.a_assert(pg_temp.a_set_aside(17) = 2 AND pg_temp.a_state(17) = 'paid/0 tickets=refund_pending,refund_pending',
  format('A13 a refund with no lines sets both tickets aside, got %s', pg_temp.a_state(17)));
SELECT pg_temp.a_finalize(:'lease');
SELECT pg_temp.a_assert((SELECT string_agg(status, ',') FROM public.tickets WHERE order_id = pg_temp.a_id('8400', 17))
  = 'refunded,refunded', 'A13 both tickets are refunded after finalize');

-- ---- A14: every free ticket handed back with its paid add-ons
SELECT pg_temp.a_order(18, false, true);
SELECT pg_temp.a_assert((SELECT sold_count FROM public.ticket_types WHERE id = '32817a00-0000-4000-8300-000000000009') = 2,
  'A14 fixture: the free tier has sold 2');
SELECT pg_temp.a_settle(pg_temp.a_request(18, 2, 0), 'a14') AS a14_status \gset
SELECT pg_temp.a_assert(pg_temp.a_state(18) = 'refunded/1000 tickets=refunded,refunded',
  format('A14 both free tickets and the order are refunded, got %s', pg_temp.a_state(18)));
SELECT pg_temp.a_assert((SELECT sold_count FROM public.ticket_types WHERE id = '32817a00-0000-4000-8300-000000000009') = 0,
  'A14 the free tier sold count is back to 0');

-- ---- A15: one of two free tickets handed back: the known gap, pinned
-- One free ticket is handed back with its Parking (a free ticket alone has
-- nothing to refund). A free ticket writes no line that names it, so the
-- Stripe path sets neither ticket aside. This is the documented gap the
-- migration leaves alone (the Paystack path behaves the same way); it is
-- pinned here so a later fix has to change this assertion on purpose.
SELECT pg_temp.a_order(19, false, true);
SELECT pg_temp.a_settle(pg_temp.a_request(19, 1, 1), 'a15') AS a15_status \gset
SELECT pg_temp.a_assert(pg_temp.a_set_aside(19) = 0,
  'A15 known gap: one free ticket handed back sets neither ticket aside');
SELECT pg_temp.a_assert(pg_temp.a_state(19) = 'partial_refund/500 tickets=valid,valid',
  format('A15 known gap: the order is partial_refund and both free tickets stay valid, got %s', pg_temp.a_state(19)));
-- So the handed-back free ticket still scans in along with the kept one
-- (before this change both were refused). Pinned so the follow-up that gives
-- the return its own record has to change this on purpose.
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(19, 1)) = 'success'
    AND pg_temp.a_scan(pg_temp.a_ticket(19, 2)) = 'success',
  'A15 known gap: both free tickets, the handed-back one included, still scan in');

-- ---- A16: a refund made from the provider dashboard (webhook commit)
SELECT pg_temp.a_order(20);
SELECT pg_temp.a_assert(
  public.biz_refund_order_commit_from_webhook(pg_temp.a_id('8400', 20), 're_pra_dash_1', 500, 'GBP', NULL, NULL)
    ->> 'new_payment_status' = 'partial_refund', 'A16 a dashboard refund of 500 makes the order partial_refund');
SELECT pg_temp.a_assert(pg_temp.a_state(20) = 'partial_refund/500 tickets=valid,valid',
  format('A16 a dashboard refund of 500 keeps both tickets, got %s', pg_temp.a_state(20)));
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(20, 1)) = 'success'
                    AND pg_temp.a_scan(pg_temp.a_ticket(20, 2)) = 'success',
  'A16 both tickets scan in after a dashboard refund of 500');
SELECT pg_temp.a_order(21);
SELECT public.biz_refund_order_commit_from_webhook(pg_temp.a_id('8400', 21), 're_pra_dash_2', 2000, 'GBP', NULL, NULL);
SELECT pg_temp.a_assert(pg_temp.a_state(21) = 'partial_refund/2000 tickets=refunded,valid',
  format('A16 a dashboard refund of 2000 refunds one ticket and keeps one, got %s', pg_temp.a_state(21)));
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(21, 1)) = 'void'
                    AND pg_temp.a_scan(pg_temp.a_ticket(21, 2)) = 'success',
  'A16 after a dashboard refund of 2000 the kept ticket scans in and the refunded one is void');

-- ------------------------------------------------ A17: the helper
SELECT pg_temp.a_assert(
  (SELECT bool_and(public.issue_3281_order_admits(c.status, c.cancelled) IS NOT DISTINCT FROM c.want) AND count(*) = 9
     FROM (VALUES
       ('paid', NULL::timestamptz, true), ('paid', now(), false),
       ('partial_refund', NULL, true), ('partial_refund', now(), false),
       ('refunded', NULL, false), ('pending', NULL, false), ('failed', NULL, false),
       ('cancelled', NULL, false), (NULL, NULL, false)) c(status, cancelled, want)),
  'A17 truth table: paid always; partial_refund unless cancelled; nothing else, and never NULL');
SELECT pg_temp.a_assert(
  (SELECT NOT p.prosecdef AND p.provolatile = 'i' AND p.prorettype = 'boolean'::regtype
          AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=""']
          AND pg_get_userbyid(p.proowner) = 'postgres'
     FROM pg_proc p WHERE p.oid = 'public.issue_3281_order_admits(text,timestamptz)'::regprocedure),
  'A17 the helper is not SECURITY DEFINER, is IMMUTABLE, has an empty search_path and returns boolean');
SELECT pg_temp.a_assert(
  NOT has_function_privilege('anon', 'public.issue_3281_order_admits(text,timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_3281_order_admits(text,timestamptz)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.issue_3281_order_admits(text,timestamptz)', 'EXECUTE')
  AND (SELECT p.proacl::text FROM pg_proc p WHERE p.oid = 'public.issue_3281_order_admits(text,timestamptz)'::regprocedure)
      = '{postgres=X/postgres,service_role=X/postgres}',
  'A17 grants: anon and authenticated cannot execute the helper, service_role can');
DO $a17$
DECLARE v_role text; v_state text; v_got boolean;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    v_state := NULL;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.issue_3281_order_admits('paid', NULL);
    EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
    END;
    RESET ROLE;
    PERFORM pg_temp.a_assert(v_state = '42501',
      format('A17 %s calling the helper is refused with 42501, got %s', v_role, v_state));
  END LOOP;
  SET LOCAL ROLE service_role;
  v_got := public.issue_3281_order_admits('partial_refund', NULL);
  RESET ROLE;
  PERFORM pg_temp.a_assert(v_got, 'A17 service_role calls the helper');
END;
$a17$;

-- ------------------------------ A18: the three patched functions
CREATE FUNCTION pg_temp.a_count(p_text text, p_part text) RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT (length(p_text) - length(replace(p_text, p_part, ''))) / length(p_part) $$;
SELECT pg_temp.a_assert(
  (SELECT bool_and(p.prosecdef AND p.provolatile = 'v' AND pg_get_userbyid(p.proowner) = 'postgres') AND count(*) = 3
     FROM pg_proc p
    WHERE p.oid IN ('public.biz_ticket_scan(uuid,text,uuid,text)'::regprocedure,
                    'public.issue_4931_roster_check_in(uuid,text)'::regprocedure,
                    'public.issue_2097_record_buyer_refund(uuid,uuid,bigint,text,text)'::regprocedure)),
  'A18 the three patched functions are still SECURITY DEFINER and owned by postgres');
SELECT pg_temp.a_assert(
  (SELECT p.proconfig FROM pg_proc p WHERE p.oid = 'public.biz_ticket_scan(uuid,text,uuid,text)'::regprocedure)
    IS NOT DISTINCT FROM ARRAY['search_path=public, auth']
  AND (SELECT p.proconfig FROM pg_proc p WHERE p.oid = 'public.issue_4931_roster_check_in(uuid,text)'::regprocedure)
    IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']
  AND (SELECT p.proconfig FROM pg_proc p WHERE p.oid = 'public.issue_2097_record_buyer_refund(uuid,uuid,bigint,text,text)'::regprocedure)
    IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp'],
  'A18 the three patched functions keep their search_path');
SELECT pg_temp.a_assert(
  (SELECT p.proacl::text FROM pg_proc p WHERE p.oid = 'public.biz_ticket_scan(uuid,text,uuid,text)'::regprocedure)
    = '{postgres=X/postgres,service_role=X/postgres}'
  AND (SELECT p.proacl::text FROM pg_proc p WHERE p.oid = 'public.issue_2097_record_buyer_refund(uuid,uuid,bigint,text,text)'::regprocedure)
    = '{postgres=X/postgres,service_role=X/postgres}'
  AND (SELECT p.proacl::text FROM pg_proc p WHERE p.oid = 'public.issue_4931_roster_check_in(uuid,text)'::regprocedure)
    = '{postgres=X/postgres,authenticated=X/postgres}',
  'A18 the three patched functions keep their exact grants');
SELECT pg_temp.a_assert(
  (SELECT pg_temp.a_count(d, 'public.issue_3281_order_admits(') = 1
          AND d NOT LIKE '%payment_status <> ''paid''%'
          AND d LIKE '%FROM public.ticket_event_dates ted%'
          AND d LIKE '%IF v_day_count = 0 THEN%'
          AND d LIKE '%IF v_ticket.status = ''used'' THEN%'
          AND d LIKE '%v_scan_result := ''duplicate'';%'
          AND d LIKE '%status = CASE WHEN v_all_days_consumed THEN ''used'' ELSE status END%'
     FROM (SELECT pg_get_functiondef('public.biz_ticket_scan(uuid,text,uuid,text)'::regprocedure) AS d) x),
  'A18 the scan asks the helper exactly once, no longer tests for paid itself and keeps its day ladder');
SELECT pg_temp.a_assert(
  (SELECT pg_temp.a_count(d, 'public.issue_3281_order_admits(') = 2
          AND d NOT LIKE '%payment_status = ''paid''%' AND d NOT LIKE '%payment_status <> ''paid''%'
     FROM (SELECT pg_get_functiondef('public.issue_4931_roster_check_in(uuid,text)'::regprocedure) AS d) x),
  'A18 the name check-in asks the helper exactly twice and no longer tests for paid itself');
SELECT pg_temp.a_assert(
  (SELECT d LIKE '%refund_request_manifest,is_full_refund%' AND d LIKE '%public.refund_add_on_line_items ra%'
          AND pg_temp.a_count(d, 'IF NOT FOUND') = 2
     FROM (SELECT pg_get_functiondef('public.issue_2097_record_buyer_refund(uuid,uuid,bigint,text,text)'::regprocedure) AS d) x),
  'A18 the refund record reads the add-on lines and the request''s is_full_refund mark');

-- ------------------- A19: the refusals with no authority are unchanged
SELECT pg_temp.a_order(22);
DO $a19$
DECLARE v_msg text; v_state text;
BEGIN
  BEGIN
    PERFORM pg_temp.a_scan(pg_temp.a_ticket(22, 1), '32817a00-0000-4000-8000-000000000002');
  EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM;
  END;
  PERFORM pg_temp.a_assert(v_msg = 'scanner_not_authorized',
    format('A19 a scanner with no authority is refused with scanner_not_authorized, got %s', v_msg));
  PERFORM pg_temp.a_assert((SELECT status FROM public.tickets WHERE id = pg_temp.a_ticket(22, 1)) = 'valid',
    'A19 a refused scan leaves the ticket valid');

  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  v_msg := NULL;
  BEGIN
    PERFORM public.issue_4931_roster_check_in('32817a00-0000-4000-8200-000000000001',
      'order:' || pg_temp.a_id('8400', 22));
  EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; v_state := SQLSTATE;
  END;
  PERFORM pg_temp.a_assert(v_state = '42501' AND v_msg = 'scanner_not_authorized',
    format('A19 name check-in with nobody signed in is refused with 42501, got %s %s', v_state, v_msg));
END;
$a19$;

-- ---- A20: further cases from the independent review (labels X1 to X8)
-- A19 cleared the host's sign-in; set it again first.
SELECT set_config('request.jwt.claim.sub', '32817a00-0000-4000-8000-000000000001', true);
SELECT set_config('request.jwt.claims', json_build_object('sub', '32817a00-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
-- X1 cancelled deposit booking with an already-used ticket
SELECT pg_temp.a_order(60);
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(60, 1)) = 'success', 'X1 fixture');
UPDATE public.orders SET cancelled_at = now(), cancellation_reason = 'traveller cancelled', payment_status = 'partial_refund', refunded_amount_cents = 2000 WHERE id = pg_temp.a_id('8400', 60);
SELECT pg_temp.a_assert(pg_temp.a_roster('order:' || pg_temp.a_id('8400', 60)) = 'not_eligible/0', 'X1 name check-in on a cancelled partial_refund order with a used ticket is not_eligible, not duplicate');
-- X2 add-on-only refund without a manifest
SELECT pg_temp.a_order(61);
SELECT pg_temp.a_request(61, 0, 1) AS r61 \gset
UPDATE public.refunds SET metadata = metadata - 'refund_request_manifest' WHERE id = :'r61';
SELECT pg_temp.a_assert(pg_temp.a_settle(:'r61', 'x2') = 'partial_refund' AND pg_temp.a_set_aside(61) = 0 AND pg_temp.a_state(61) = 'partial_refund/500 tickets=valid,valid', 'X2 an add-on-only refund whose request carries no manifest sets no ticket aside');
-- X3 payload + ledger
SELECT pg_temp.a_order(62);
SELECT public.biz_refund_order_commit(pg_temp.a_request(62, 1, 0), 're_pra_62', 0, 'succeeded', NULL);
SELECT public.biz_ticket_scan('32817a00-0000-4000-8200-000000000001', public.biz_ticket_checkout_qr_payload(t.id, t.qr_token_hash, 'pepper-pra-0123456789abcdef0123456789abcdef'), '32817a00-0000-4000-8000-000000000001', 'pepper-pra-0123456789abcdef0123456789abcdef') AS x3 FROM public.tickets t WHERE t.id = pg_temp.a_ticket(62, 2) \gset
SELECT pg_temp.a_assert((:'x3'::jsonb - 'scanId') = jsonb_build_object('result','success','ticketId',pg_temp.a_ticket(62,2),'orderId',pg_temp.a_id('8400',62),'buyerName','Guest 62','ticketName','GA','nextStartAt',NULL,'lastEndAt',NULL,'eventDateId','32817a00-0000-4000-8250-000000000001'), 'X3 the scan answer for a kept ticket carries order, buyer, ticket name and day');
SELECT pg_temp.a_assert((SELECT count(*) = 1 FROM public.scan_events se WHERE se.id = (:'x3'::jsonb->>'scanId')::uuid AND se.ticket_id = pg_temp.a_ticket(62,2) AND se.scan_result='success' AND se.event_date_id='32817a00-0000-4000-8250-000000000001' AND se.scanner_user_id='32817a00-0000-4000-8000-000000000001'), 'X3 one success scan_events row is written for the kept ticket');
-- X4 free tickets kept, every Parking refunded
SELECT pg_temp.a_order(63, false, true);
SELECT pg_temp.a_assert(pg_temp.a_settle(pg_temp.a_request(63, 0, 2), 'x4') = 'partial_refund' AND pg_temp.a_set_aside(63) = 0 AND pg_temp.a_state(63) = 'partial_refund/1000 tickets=valid,valid', 'X4 refunding every add-on of an order of free tickets keeps the tickets');
SELECT pg_temp.a_assert(pg_temp.a_scan(pg_temp.a_ticket(63, 1)) = 'success', 'X4 kept free ticket scans in');
-- X5 ticket first, then add-on only
SELECT pg_temp.a_order(64);
SELECT pg_temp.a_assert(pg_temp.a_settle(pg_temp.a_request(64, 1, 0), 'x5a') = 'partial_refund', 'X5 fixture');
SELECT pg_temp.a_assert(pg_temp.a_settle((public.biz_refund_order(pg_temp.a_id('8400', 64), jsonb_build_array(jsonb_build_object('order_add_on_line_item_id', pg_temp.a_id('8420', 64), 'quantity', 1)), 'Requested by the guest at the door', 'x5-second') ->> 'refund_id')::uuid, 'x5b') = 'partial_refund' AND pg_temp.a_set_aside(64) = 1 AND pg_temp.a_state(64) = 'partial_refund/2000 tickets=refunded,valid', 'X5 a second, add-on-only refund on a partial_refund order keeps the remaining ticket');
-- X6 day passes
SELECT pg_temp.a_order(65, true);
SELECT pg_temp.a_assert(pg_temp.a_settle(pg_temp.a_request(65, 0, 1), 'x6') = 'partial_refund' AND pg_temp.a_set_aside(65) = 0 AND pg_temp.a_scan(pg_temp.a_ticket(65, 1)) = 'success' AND pg_temp.a_scan(pg_temp.a_ticket(65, 1)) = 'duplicate', 'X6 add-on-only refund on day passes: pass scans in once');
-- X8 roster counts
SELECT pg_temp.a_order(66);
INSERT INTO public.ticket_event_dates(ticket_id, event_date_id) VALUES (pg_temp.a_ticket(66,1), '32817a00-0000-4000-8250-000000000001');
SELECT pg_temp.a_settle(pg_temp.a_request(66, 0, 1), 'x8');
SELECT pg_temp.a_assert((public.issue_4931_roster_check_in('32817a00-0000-4000-8200-000000000001','order:' || pg_temp.a_id('8400', 66)) - 'checkInId') = '{"result":"success","admitted":1,"scanNeeded":1}'::jsonb, 'X8 name check-in counts on a partial_refund order: 1 admitted, 1 scan needed');

-- X9 a ticket line whose tickets are all used already, plus the add-on: nothing is set aside
SELECT pg_temp.a_order(69);
UPDATE public.tickets SET status = 'used', used_at = now() WHERE order_id = pg_temp.a_id('8400', 69);
SELECT pg_temp.a_request(69, 1, 1) AS r69 \gset
SELECT pg_temp.a_record(pg_temp.a_prepare(:'r69', 'x9')) AS x9_record \gset
SELECT pg_temp.a_assert(pg_temp.a_set_aside(69) = 0
    AND (SELECT string_agg(status, ',') FROM public.tickets WHERE order_id = pg_temp.a_id('8400', 69)) = 'used,used',
  'X9 a refund naming a ticket line with no valid ticket left, plus an add-on, sets nothing aside and leaves used tickets used');

ROLLBACK;
