-- MINGLA-INVARIANT: I-4931-PAYSTACK-REAL-DEADLINE | issue #4931 | The deadline Paystack gives for a dispute replaces our 16 hour guess and any earlier one. A message without a deadline, a repeat, an older message or a settled dispute never changes it, and nothing else about the payment depends on it.
-- issue #4931: Paystack's own deadline for a dispute (20290325184931).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '110s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.eq(got text, want text, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAILED: % (got [%], want [%])', m, got, want; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.i(l text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT md5('4931-pd-' || l)::uuid $f$;

-- One payment of each type, with the payout it belongs to: 'pending' and 'plan' go through the function
-- itself (its two parts), the others through the one it falls back to.
CREATE TEMP TABLE pays (ref text PRIMARY KEY, source text, payout text);
INSERT INTO pays VALUES ('order', 'order', 'pending'), ('order_paid', 'order', 'released'), ('order_alone', 'order', NULL),
  ('rsvp', 'rsvp_contribution', 'pending'), ('rsvp_alone', 'rsvp_contribution', NULL),
  ('table', 'venue_reservation', 'pending'), ('table_alone', 'venue_reservation', NULL),
  ('menu', 'venue_menu_order', 'pending'), ('menu_alone', 'venue_menu_order', NULL),
  ('plan', 'order_installment', 'pending'), ('plan_paid', 'order_installment', 'released'), ('plan_alone', 'order_installment', NULL),
  ('unknown', NULL, NULL);
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES (pg_temp.i('owner'), 'pd-owner@example.test');
INSERT INTO public.creator_accounts (id, email) VALUES (pg_temp.i('owner'), 'pd-owner@example.test') ON CONFLICT DO NOTHING;
INSERT INTO public.brands (id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency, default_timezone)
  VALUES (pg_temp.i('brand'), pg_temp.i('owner'), 'Lagos Nights', 'pd-lagos-nights', 'paystack', 'NG', 'NGN', 'NGN', 'Africa/Lagos');
INSERT INTO public.events (id, brand_id, title, slug, status, currency) VALUES (pg_temp.i('event'), pg_temp.i('brand'), 'Night', 'pd-night', 'live', 'NGN');
INSERT INTO public.orders (id, event_id, total_cents, currency, payment_status, stripe_payment_intent_id, source)
  SELECT pg_temp.i(ref), pg_temp.i('event'), 10000, 'NGN', 'paid', ref, 'legacy' FROM pays WHERE source = 'order'
  UNION ALL SELECT pg_temp.i('trip'), pg_temp.i('event'), 30000, 'NGN', 'paid', 'trip-deposit', 'legacy';
INSERT INTO public.event_rsvp_contributions (id, event_id, brand_id, provider, currency, amount_cents, buyer_total_cents, pricing_breakdown, stripe_payment_intent_id)
  SELECT pg_temp.i(ref), pg_temp.i('event'), pg_temp.i('brand'), 'paystack', 'ngn', 10000, 10000, '{}', ref FROM pays WHERE source = 'rsvp_contribution';
INSERT INTO public.reservations (id, brand_id, venue_id, reserved_for, party_size) SELECT pg_temp.i('r' || ref), pg_temp.i('brand'), pg_temp.i('venue'), '2031-06-10', 2 FROM pays WHERE source = 'venue_reservation';
INSERT INTO public.reservation_checkout_sessions (id, brand_id, reservation_id, reserved_for, party_size, buyer_name, buyer_email, buyer_phone_e164, amount_cents, currency, created_via, status, paystack_reference)
  SELECT pg_temp.i(ref), pg_temp.i('brand'), pg_temp.i('r' || ref), '2031-06-10', 2, 'Test Guest', 'pd-guest@example.test', '+2348000000000', 10000, 'NGN', 'web', 'completed', ref FROM pays WHERE source = 'venue_reservation';
INSERT INTO public.venue_orders (id, session_id, brand_id, venue_id, source, money_path, currency, subtotal_cents, effective_take_rate_bps, service_fee_bps, pass_mingla_fee, pass_service_fee, pass_tax, buyer_subtotal_cents, total_cents, idempotency_key, paystack_reference, mingla_fee_cents, pickup_code, buyer_name, provider)
  SELECT pg_temp.i(ref), pg_temp.i('session'), pg_temp.i('brand'), pg_temp.i('venue'), 'guest_page', 'mingla', 'NGN', 10000, 450, 0, false, false, false, 10000, 10000, ref, ref, 450, (20 + row_number() OVER ())::text, 'Test Guest', 'paystack' FROM pays WHERE source = 'venue_menu_order';
INSERT INTO public.order_installments (id, order_id, ordinal, amount_cents, currency, due_at, status, stripe_payment_intent_id, provider, collected_at)
  SELECT pg_temp.i(ref), pg_temp.i('trip'), row_number() OVER (ORDER BY ref), 10000, 'NGN', '2031-06-01', 'collected', ref, 'paystack', '2031-06-01' FROM pays WHERE source = 'order_installment';
INSERT INTO public.brand_payout_releases (id, brand_id, event_id, occurrence_key, surface, provider, currency, anchor_end_at, releasable_at, gross_cents, mingla_fee_cents, partner_share_cents, provider_fee_cents, net_release_cents, status, released_at, organiser_cash_delivered_cents)
  SELECT pg_temp.i('p' || ref), pg_temp.i('brand'), pg_temp.i('event'), ref, 'order', 'paystack', 'ngn', '2031-06-01', '2031-06-02', 10000, 450, 0, 300, 9550, payout, CASE payout WHEN 'released' THEN '2031-06-02'::timestamptz END, CASE payout WHEN 'released' THEN 9550 ELSE 0 END FROM pays WHERE payout IS NOT NULL;
INSERT INTO public.payout_release_items (release_id, source_type, source_id, gross_cents, mingla_fee_cents, partner_share_cents, provider_fee_cents, net_cents, source_finalized_at)
  SELECT pg_temp.i('p' || ref), source, pg_temp.i(ref), 10000, 450, 0, 300, 9550, '2031-06-01' FROM pays WHERE payout IS NOT NULL;
SET LOCAL session_replication_role = origin;

-- What Paystack sends. p_said: its deadline. p_written: its own time on the message.
CREATE FUNCTION pg_temp.hear(p_ref text, p_event text, p_said text, p_written text, p_at timestamptz, p_status text DEFAULT 'pending', p_resolution text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.record_paystack_dispute_outcome('d-' || p_ref, p_ref, 'charge.dispute.' || p_event, p_status, p_resolution, 2000, 'ngn', 'chargeback', p_said::timestamptz,
    jsonb_strip_nulls(jsonb_build_object('id', 'd-' || p_ref, 'domain', 'live', 'dueAt', p_said, 'updated_at', p_written)), p_at) $f$;
CREATE FUNCTION pg_temp.due(p_ref text) RETURNS text LANGUAGE sql AS
$f$ SELECT to_char(response_due_by AT TIME ZONE 'UTC', 'DD HH24:MI') FROM public.paystack_disputes WHERE paystack_dispute_id = 'd-' || p_ref $f$;
-- Everything about money but the deadline.
CREATE FUNCTION pg_temp.money() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'disputes', (SELECT jsonb_agg(to_jsonb(d) - '{id,response_due_by}'::text[] ORDER BY d.paystack_dispute_id) FROM public.paystack_disputes d WHERE d.paystack_dispute_id LIKE 'd-%'),
    'payouts', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.brand_payout_releases r WHERE r.brand_id = pg_temp.i('brand')),
    'items', (SELECT jsonb_agg(to_jsonb(x) - 'id' ORDER BY x.release_id) FROM public.payout_release_items x JOIN public.brand_payout_releases r ON r.id = x.release_id WHERE r.brand_id = pg_temp.i('brand')),
    'ledger', (SELECT jsonb_agg(to_jsonb(a) - 'id' ORDER BY a.release_id, a.kind) FROM public.payout_ledger_adjustments a WHERE a.brand_id = pg_temp.i('brand')),
    'debts', (SELECT jsonb_agg(to_jsonb(o) - 'id' ORDER BY o.origin_release_id, o.kind) FROM public.organiser_payout_debts o WHERE o.brand_id = pg_temp.i('brand'))) $f$;

-- One dispute per payment, won and lost, with every answer and every row about money after each message.
CREATE FUNCTION pg_temp.story() RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb := '[]'; r record; s record;
BEGIN
  FOR r IN SELECT ref, lost FROM pays, unnest(ARRAY[false, true]) lost ORDER BY lost, ref LOOP
    FOR s IN SELECT * FROM (VALUES (1, 'create', NULL, 'pending', NULL), (2, 'remind', '2031-06-08T12:00:00.000Z', 'awaiting-merchant-feedback', NULL), (3, 'remind', '2031-06-07T12:00:00.000Z', 'pending', NULL),
        (4, 'resolve', '2031-06-07T12:00:00.000Z', 'resolved', CASE WHEN r.lost THEN 'merchant-accepted' ELSE 'declined' END), (5, 'resolve', NULL, 'resolved', CASE WHEN r.lost THEN 'merchant-accepted' ELSE 'declined' END)) x(n, event, said, status, resolution) ORDER BY n LOOP
      v := v || jsonb_build_array(public.record_paystack_dispute_outcome('d-' || r.ref || r.lost, r.ref, 'charge.dispute.' || s.event, s.status, s.resolution, 2000 + s.n, 'ngn', 'chargeback', s.said::timestamptz,
        jsonb_build_object('n', s.n), '2031-06-07 08:00+00'::timestamptz + make_interval(hours => s.n)) - '{dispute_id,debt_id,response_due_by}'::text[], pg_temp.money());
    END LOOP;
  END LOOP;
  RETURN v;
END $f$;

-- ── the deadline, for each type of payment ──────────────────────────────────
SAVEPOINT clean;
SELECT pg_temp.ok((SELECT count(*) = 13 FROM pays, LATERAL pg_temp.hear(ref, 'create', NULL, '2031-06-07T08:00:00.000Z', '2031-06-07 08:00+00') h WHERE (h->>'matched')::boolean = (source IS NOT NULL)), 'PD-1 every type of payment is found');
SELECT pg_temp.eq(pg_temp.due(ref), '08 00:00', 'PD-1 without a deadline the first message still gets 16 hours: ' || ref) FROM pays;
SELECT pg_temp.hear(ref, 'remind', NULL, '2031-06-07T09:00:00.000Z', '2031-06-07 12:00+00') FROM pays \g /dev/null
SELECT pg_temp.eq(string_agg(DISTINCT pg_temp.due(ref), ','), '08 00:00', 'PD-2 a later message without one makes no new guess') FROM pays;
SELECT pg_temp.hear(ref, 'remind', '2031-06-08T12:00:00.000Z', '2031-06-07T10:00:00.000Z', '2031-06-07 13:00+00') FROM pays \g /dev/null
SELECT pg_temp.eq(pg_temp.due(ref), '08 12:00', 'PD-3 a real deadline replaces the guess, later: ' || ref) FROM pays;
SELECT pg_temp.hear(ref, 'remind', '2031-06-07T20:00:00.000Z', '2031-06-07T11:00:00.000Z', '2031-06-07 14:00+00') FROM pays \g /dev/null
SELECT pg_temp.eq(pg_temp.due(ref), '07 20:00', 'PD-3 and a real one that moves earlier counts too: ' || ref) FROM pays;
SELECT pg_temp.hear(ref, 'remind', NULL, '2031-06-07T12:00:00.000Z', '2031-06-07 15:00+00') FROM pays \g /dev/null
SELECT pg_temp.eq(string_agg(DISTINCT pg_temp.due(ref), ','), '07 20:00', 'PD-4 a message without one leaves the real one') FROM pays;
SELECT pg_temp.hear(ref, 'remind', '2031-06-08T12:00:00.000Z', '2031-06-07T10:00:00.000Z', '2031-06-07 16:00+00') FROM pays, generate_series(1, 2) \g /dev/null
SELECT pg_temp.eq(pg_temp.due(ref), '07 20:00', 'PD-5 an older message does not bring its deadline back, however often it comes: ' || ref) FROM pays;
SELECT pg_temp.hear(ref, 'resolve', '2031-06-09T12:00:00.000Z', '2031-06-07T13:00:00.000Z', '2031-06-07 17:00+00', 'resolved', 'declined') FROM pays \g /dev/null
SELECT pg_temp.eq(pg_temp.due(ref), '07 20:00', 'PD-6 the message that settles it leaves the deadline: ' || ref) FROM pays;
SELECT pg_temp.hear(ref, 'remind', '2031-06-09T12:00:00.000Z', '2031-06-07T14:00:00.000Z', '2031-06-07 18:00+00') FROM pays \g /dev/null
SELECT pg_temp.eq(string_agg(DISTINCT pg_temp.due(ref), ','), '07 20:00', 'PD-6 and so does any after it') FROM pays;
ROLLBACK TO clean;
-- Straight from the guess to an earlier one, and messages that do not say when they were written.
SELECT pg_temp.hear(ref, 'create', NULL, NULL, '2031-06-07 08:00+00'), pg_temp.hear(ref, 'remind', '2031-06-07T18:00:00.000Z', NULL, '2031-06-07 09:00+00') FROM pays \g /dev/null
SELECT pg_temp.eq(pg_temp.due(ref), '07 18:00', 'PD-7 the guess gives way to an earlier real one: ' || ref) FROM pays;
SELECT pg_temp.hear(ref, 'remind', '2031-06-07T19:00:00.000Z', t, '2031-06-07 10:00+00') FROM pays, unnest(ARRAY['yesterday']) t \g /dev/null
SELECT pg_temp.eq(string_agg(DISTINCT pg_temp.due(ref), ','), '07 19:00', 'PD-7 without a time to compare, the last message counts, and nothing breaks') FROM pays;
SELECT pg_temp.hear('order', 'create', '2031-06-07T15:00:00.000Z', NULL, '2031-06-07 08:00+00')->>'response_due_by' AS said \gset
SELECT pg_temp.ok(:'said'::timestamptz = '2031-06-07 15:00+00', 'PD-7 the answer to the webhook carries the kept deadline');
ROLLBACK TO clean;

SELECT pg_temp.hear(ref, 'create', NULL, NULL, '2031-06-07 08:00+00') FROM pays \g /dev/null
UPDATE public.paystack_disputes SET response_due_by = NULL WHERE paystack_dispute_id LIKE 'd-%';
SELECT pg_temp.hear(ref, 'remind', NULL, NULL, '2031-06-07 10:00+00') FROM pays \g /dev/null
SELECT pg_temp.eq(string_agg(DISTINCT pg_temp.due(ref), ','), '08 02:00', 'PD-7 a dispute kept without any deadline still gets one, as before') FROM pays;
ROLLBACK TO clean;

-- ── the card ────────────────────────────────────────────────────────────────
INSERT INTO auth.users (id, email, aud, role) SELECT pg_temp.i(l), 'pd-' || l || '@example.test', 'authenticated', 'authenticated' FROM unnest(ARRAY['boss', 'agent']) l;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('pd-boss@example.test', 'admin', 'active', now());
INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES ('pd-agent@example.test', 'growth', 'active', now());
UPDATE public.ops_request_settings SET owner_emails = ARRAY['pd-boss@example.test', 'pd-agent@example.test'] WHERE id;
SELECT pg_temp.hear('order', 'create', NULL, NULL, '2031-06-07 08:00+00'), public.dispute_ticket_sweep_v1(now(), true) \g /dev/null
CREATE FUNCTION pg_temp.card() RETURNS text LANGUAGE sql AS $f$ SELECT due_on || ' ' || substring(instructions FROM 'Answer before: [^\n]*') FROM public.ops_work_cards WHERE id = (SELECT card_id FROM private.dispute_tickets WHERE dispute_id = 'd-order') $f$;
SELECT pg_temp.eq(pg_temp.card(), '2031-06-08 Answer before: Sun 8 Jun 2031, 00:00 UTC', 'PD-8 the card starts with the guess');
SELECT pg_temp.hear('order', 'remind', '2031-06-09T18:00:00.000Z', NULL, '2031-06-07 12:00+00') \g /dev/null
SELECT public.dispute_ticket_sweep_v1() \g /dev/null
SELECT pg_temp.eq(pg_temp.card(), '2031-06-09 Answer before: Mon 9 Jun 2031, 18:00 UTC', 'PD-8 and follows Paystack''s on the next sweep');
ROLLBACK TO clean;

-- ── nothing else changed ────────────────────────────────────────────────────
-- The same messages through the functions as they were (only the three deadline lines put back).
SELECT pg_temp.story() AS new_story \gset
SELECT pg_temp.ok((SELECT count(*) FROM public.organiser_payout_debts WHERE brand_id = pg_temp.i('brand')) > 0 AND (SELECT count(DISTINCT disputed_cents) FROM public.brand_payout_releases WHERE brand_id = pg_temp.i('brand')) > 1, 'PD-9 the story holds money back and opens debts');
ROLLBACK TO clean;
DO $was$
DECLARE f text; v text; n integer := 0; k integer;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.record_paystack_dispute_outcome', 'public.record_paystack_dispute_outcome_pre_3645_append_only_fix'] LOOP
    v := pg_get_functiondef((f || '(text,text,text,text,text,integer,text,text,timestamptz,jsonb,timestamptz)')::regprocedure);
    SELECT count(*) INTO k FROM regexp_matches(v, 'response_due_by = private\.paystack_dispute_deadline_v1\([^)]*\)', 'g'); n := n + k;
    EXECUTE regexp_replace(v, 'response_due_by = private\.paystack_dispute_deadline_v1\([^)]*\)', 'response_due_by = coalesce(public.paystack_disputes.response_due_by, excluded.response_due_by)', 'g');
  END LOOP;
  IF n <> 3 THEN RAISE EXCEPTION 'FAILED: PD-9 % places keep the deadline, not 3', n; END IF;
END $was$;
SELECT pg_temp.ok(pg_temp.story() = :'new_story'::jsonb, 'PD-9 money, holds, debts, statuses, payouts and answers are the same as before, message by message');
ROLLBACK TO clean;
SELECT pg_temp.eq((SELECT string_agg(p.proname || ' ' || p.prosecdef || ' ' || p.proowner::regrole || ' ' || p.proconfig::text || ' ' || p.proacl::text, ' | ' ORDER BY p.proname) FROM pg_proc p WHERE p.proname LIKE 'record_paystack_dispute_outcome%'),
  'record_paystack_dispute_outcome true postgres {"search_path=public, pg_temp"} {postgres=X/postgres,service_role=X/postgres} | record_paystack_dispute_outcome_pre_3645_append_only_fix true postgres {"search_path=public, pg_temp"} {postgres=X/postgres}', 'PD-10 who may run them is as it was');
SELECT pg_temp.ok(NOT has_function_privilege(r, 'private.paystack_dispute_deadline_v1(timestamptz,timestamptz,boolean,jsonb,timestamptz,jsonb,timestamptz)', 'EXECUTE'), 'PD-10 no app runs the rule: ' || r) FROM unnest(ARRAY['anon', 'authenticated']) r;
ROLLBACK;
