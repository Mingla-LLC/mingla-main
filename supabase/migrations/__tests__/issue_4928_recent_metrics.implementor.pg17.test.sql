-- MINGLA-INVARIANT: I-4928-RECENT-METRICS-MATCH-HUB | issue #4928 | biz_hydrate_recent_entities.metrics carries the same figures the Hub card shows for each item: events use buildEventSalesSummary's rules (paid and partly refunded orders; sold = line quantity less succeeded refunded quantity, guest-list comps excluded; guest list = live comp tickets by admits; finite capacity, null for day-limited tickets; revenue = total less refunded in the event currency), RSVPs approved going plus plus-ones, experiences and trips aggregatePaidOrdersByEvent (paid orders, line quantity, total); venues and drafts null.
-- issue #4928 — Home Recent tiles show sales like the Hub cards
-- (20290218044928_issue_4928_recent_metrics.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
--
--   RM-0  objects: same signature, SECURITY DEFINER, grants (authenticated, service_role; not anon)
--   RM-1  event (NGN, tickets 100 + 50 + one unlimited):
--           paid order 3 GA + 2 VIP, 1 GA refunded (succeeded), 6,000 back   -> 4 sold, 24,000
--           paid order 1 GA with a FAILED refund line                        -> 1 sold, 10,000
--           guest-list comp: tickets admit 1 (valid) + 2 (used) + 1 (void)   -> 3 guest list
--           pending order                                                    -> nothing
--           USD order on the NGN event, 1 ticket                             -> 1 sold, no revenue
--         metrics {soldCount 6, guestListCount 3, capacity 150, revenueCents 34,000, currency NGN}
--         (the Hub label "6 sold · 3 guest list / 150")
--   RM-2  an event whose only ticket is limited to certain days -> capacity null, 0 sold
--   RM-3  RSVP (capacity 40): going+approved with 1 plus-one, going+approved, going+pending -> 3 going
--   RM-4  experience: paid order 2 spots 15,000; a partly refunded order is not counted (Hub reads
--         paid only) -> {spotsSold 2, revenueCents 15,000}; trip: paid 3 travelers 45,000
--   RM-5  draft event and venue -> metrics null; every existing field is still returned
--   RM-6  a stranger is still refused (recent_brand_forbidden)
--
-- Fails on revert: without 20290218044928 the items carry no `metrics` key (RM-1..RM-5 fail).
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
-- A v4-shaped id: the hydrate RPC only accepts RFC 4122 ids.
$$ SELECT overlay(overlay(md5('rm4928:' || p_tag) placing '4' from 13) placing '8' from 17)::uuid $$;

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

CREATE FUNCTION pg_temp.ord(p_tag text, p_event text, p_status text, p_source text, p_total int,
  p_refunded int, p_currency text DEFAULT 'NGN') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.orders(id, event_id, buyer_email, buyer_name, buyer_phone_e164, total_cents, currency,
    payment_method, payment_status, source, refunded_amount_cents, comp_request_key, created_at, updated_at)
  VALUES (pg_temp.u(p_tag), pg_temp.u(p_event), p_tag || '@rm4928-guest.com', initcap(p_tag), '+447700900601',
    p_total, p_currency, CASE WHEN p_total = 0 THEN 'free' ELSE 'online_card' END, p_status, p_source,
    p_refunded, CASE WHEN p_source = 'comp' THEN 'rm4928-' || p_tag END, now() - interval '1 day', now() - interval '1 day')
$$;

CREATE FUNCTION pg_temp.line(p_tag text, p_order text, p_ticket text, p_qty int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.order_line_items(id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents)
  VALUES (pg_temp.u(p_tag), pg_temp.u(p_order), pg_temp.u(p_ticket), p_qty, 0, 0)
$$;

CREATE FUNCTION pg_temp.items() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v text := pg_temp.call(pg_temp.u('host'), format(
  'SELECT public.biz_hydrate_recent_entities(%L::uuid, %L::jsonb)::text', pg_temp.u('brand'),
  (SELECT jsonb_agg(jsonb_build_object('entityType', r.entity_type, 'entityId', r.entity_id) ORDER BY r.last_opened_at DESC)
     FROM public.business_recent_entity_opens r WHERE r.brand_id = pg_temp.u('brand'))));
BEGIN
  IF v LIKE 'ERR:%' THEN RAISE EXCEPTION 'FAIL: hydrate refused: %', v; END IF;
  RETURN v::jsonb->'items';
END $$;

CREATE FUNCTION pg_temp.metrics(p_items jsonb, p_tag text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT i->'metrics' FROM jsonb_array_elements(p_items) i WHERE i->>'entityId' = pg_temp.u(p_tag)::text
$$;

BEGIN;

DO $fixture$
DECLARE v_tag text; v_kind text; n int := 0;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['host','stranger'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 'rm4928-' || v_tag || '@rm4928-staff.com');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.u(v_tag), 'rm4928-' || v_tag || '@rm4928-staff.com', initcap(v_tag) || ' Person', initcap(v_tag), 'Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;

  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_country)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'Harmattan Club RM4928', 'rm4928-brand', 'NGN', 'NG');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, currency, rsvp_capacity)
  VALUES (pg_temp.u('ev'), pg_temp.u('brand'), pg_temp.u('host'), 'Rooftop Sessions', 'rm4928-ev', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN', NULL),
         (pg_temp.u('evday'), pg_temp.u('brand'), pg_temp.u('host'), 'Two Nights', 'rm4928-evday', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN', NULL),
         (pg_temp.u('rsvp'), pg_temp.u('brand'), pg_temp.u('host'), 'Members'' Table', 'rm4928-rsvp', 'rsvp', 'scheduled', 'public', 'Africa/Lagos', 'NGN', 40),
         (pg_temp.u('exp'), pg_temp.u('brand'), pg_temp.u('host'), 'Sunset Kayak', 'rm4928-exp', 'experience', 'scheduled', 'public', 'Africa/Lagos', 'NGN', NULL),
         (pg_temp.u('trip'), pg_temp.u('brand'), pg_temp.u('host'), 'Lagos to Accra', 'rm4928-trip', 'trip', 'scheduled', 'public', 'Africa/Lagos', 'NGN', NULL),
         (pg_temp.u('draft'), pg_temp.u('brand'), pg_temp.u('host'), 'Detty December', 'rm4928-draft', 'event', 'draft', 'public', 'Africa/Lagos', 'NGN', NULL);
  INSERT INTO public.venue_listings(id, brand_id, slug, name, lat, lng, venue_category, claim_status)
  VALUES (pg_temp.u('venue'), pg_temp.u('brand'), 'rm4928venue', 'Lantern Room', 6.45, 3.4, 'bar_lounge', 'verified');

  INSERT INTO public.ticket_types(id, event_id, name, quantity_total, is_unlimited, valid_occurrence_keys)
  VALUES (pg_temp.u('ga'), pg_temp.u('ev'), 'GA', 100, false, NULL),
         (pg_temp.u('vip'), pg_temp.u('ev'), 'VIP', 50, false, NULL),
         (pg_temp.u('free'), pg_temp.u('ev'), 'Free', NULL, true, NULL),
         (pg_temp.u('night1'), pg_temp.u('evday'), 'Night one', 20, false, ARRAY['night-1']),
         (pg_temp.u('xt'), pg_temp.u('exp'), 'Spot', 10, false, NULL),
         (pg_temp.u('tt'), pg_temp.u('trip'), 'Traveler', 10, false, NULL);

  -- RM-1 event orders.
  PERFORM pg_temp.ord('o1', 'ev', 'partial_refund', 'online_checkout', 30000, 6000);
  PERFORM pg_temp.line('o1ga', 'o1', 'ga', 3);
  PERFORM pg_temp.line('o1vip', 'o1', 'vip', 2);
  INSERT INTO public.refunds(id, order_id, amount_cents, currency, status) VALUES (pg_temp.u('r1'), pg_temp.u('o1'), 6000, 'NGN', 'succeeded');
  INSERT INTO public.refund_line_items(refund_id, order_line_item_id, ticket_type_id, quantity, amount_cents)
  VALUES (pg_temp.u('r1'), pg_temp.u('o1ga'), pg_temp.u('ga'), 1, 6000);
  PERFORM pg_temp.ord('o2', 'ev', 'paid', 'online_checkout', 10000, 0);
  PERFORM pg_temp.line('o2ga', 'o2', 'ga', 1);
  INSERT INTO public.refunds(id, order_id, amount_cents, currency, status) VALUES (pg_temp.u('r2'), pg_temp.u('o2'), 10000, 'NGN', 'failed');
  INSERT INTO public.refund_line_items(refund_id, order_line_item_id, ticket_type_id, quantity, amount_cents)
  VALUES (pg_temp.u('r2'), pg_temp.u('o2ga'), pg_temp.u('ga'), 1, 10000);
  PERFORM pg_temp.ord('o3', 'ev', 'paid', 'comp', 0, 0);
  PERFORM pg_temp.line('o3ga', 'o3', 'ga', 3);
  INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, admits_count)
  VALUES (pg_temp.u('t1'), pg_temp.u('o3'), pg_temp.u('ga'), pg_temp.u('ev'), 'rm4928-t1', 'valid', 1),
         (pg_temp.u('t2'), pg_temp.u('o3'), pg_temp.u('ga'), pg_temp.u('ev'), 'rm4928-t2', 'used', 2),
         (pg_temp.u('t3'), pg_temp.u('o3'), pg_temp.u('ga'), pg_temp.u('ev'), 'rm4928-t3', 'void', 1);
  PERFORM pg_temp.ord('o4', 'ev', 'pending', 'online_checkout', 9000, 0);
  PERFORM pg_temp.line('o4ga', 'o4', 'ga', 2);
  PERFORM pg_temp.ord('o5', 'ev', 'paid', 'online_checkout', 5000, 0, 'USD');
  PERFORM pg_temp.line('o5ga', 'o5', 'ga', 1);

  -- RM-3 RSVPs.
  INSERT INTO public.event_rsvps(event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, plus_count)
  VALUES (pg_temp.u('rsvp'), 'Ada', 'ada@rm4928-guest.com', '+447700900601', 'going', 'approved', 1),
         (pg_temp.u('rsvp'), 'Bola', 'bola@rm4928-guest.com', '+447700900602', 'going', 'approved', 0),
         (pg_temp.u('rsvp'), 'Chi', 'chi@rm4928-guest.com', '+447700900603', 'going', 'pending', 0);

  -- RM-4 experience and trip.
  PERFORM pg_temp.ord('x1', 'exp', 'paid', 'online_checkout', 15000, 0);
  PERFORM pg_temp.line('x1l', 'x1', 'xt', 2);
  PERFORM pg_temp.ord('x2', 'exp', 'partial_refund', 'online_checkout', 7500, 2500);
  PERFORM pg_temp.line('x2l', 'x2', 'xt', 1);
  PERFORM pg_temp.ord('tr1', 'trip', 'paid', 'online_checkout', 45000, 0);
  PERFORM pg_temp.line('tr1l', 'tr1', 'tt', 3);

  FOR v_tag, v_kind IN VALUES ('ev','event'),('evday','event'),('rsvp','rsvp'),('exp','experience'),
      ('trip','trip'),('draft','event'),('venue','venue') LOOP
    n := n + 1;
    INSERT INTO public.business_recent_entity_opens(user_id, brand_id, entity_type, entity_id, last_opened_at, idempotency_operation_id)
    VALUES (pg_temp.u('host'), pg_temp.u('brand'), v_kind, pg_temp.u(v_tag), now() - n * interval '1 minute', pg_temp.u('op:' || v_tag));
  END LOOP;
  PERFORM set_config('session_replication_role', 'origin', true);
END
$fixture$;

-- RM-0 objects -----------------------------------------------------------------------------------
DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT prosecdef FROM pg_proc WHERE oid = 'public.biz_hydrate_recent_entities(uuid,jsonb)'::regprocedure),
    'RM-0 the hydrate RPC is still SECURITY DEFINER');
  PERFORM pg_temp.ok(has_function_privilege('authenticated', 'public.biz_hydrate_recent_entities(uuid,jsonb)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.biz_hydrate_recent_entities(uuid,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.biz_hydrate_recent_entities(uuid,jsonb)', 'EXECUTE'),
    'RM-0 grants unchanged: authenticated and service_role, not anon');
END $$;

DO $$
DECLARE v jsonb := pg_temp.items(); m jsonb;
BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(v) = 7, format('RM-5 all 7 items return, got %s', jsonb_array_length(v)));
  m := pg_temp.metrics(v, 'ev');
  PERFORM pg_temp.ok(m = '{"soldCount": 6, "guestListCount": 3, "capacity": 150, "revenueCents": 34000, "currency": "NGN"}'::jsonb,
    format('RM-1 event metrics match the Hub summary (6 sold · 3 guest list / 150, NGN 34,000), got %s', m));
  m := pg_temp.metrics(v, 'evday');
  PERFORM pg_temp.ok(m->'capacity' = 'null'::jsonb AND (m->>'soldCount')::int = 0,
    format('RM-2 day-limited tickets give no capacity, got %s', m));
  m := pg_temp.metrics(v, 'rsvp');
  PERFORM pg_temp.ok(m = '{"goingCount": 3, "rsvpCapacity": 40}'::jsonb, format('RM-3 RSVP 3 / 40 going, got %s', m));
  m := pg_temp.metrics(v, 'exp');
  PERFORM pg_temp.ok(m = '{"spotsSold": 2, "revenueCents": 15000, "currency": "NGN"}'::jsonb,
    format('RM-4 experience 2 spots sold, NGN 15,000, got %s', m));
  m := pg_temp.metrics(v, 'trip');
  PERFORM pg_temp.ok(m = '{"ticketsSoldCount": 3, "revenueCents": 45000, "currency": "NGN"}'::jsonb,
    format('RM-4 trip 3 travelers, NGN 45,000, got %s', m));
  PERFORM pg_temp.ok(pg_temp.metrics(v, 'draft') = 'null'::jsonb AND pg_temp.metrics(v, 'venue') = 'null'::jsonb,
    'RM-5 draft and venue carry no metrics');
  PERFORM pg_temp.ok((SELECT bool_and(i ?& ARRAY['entityType','entityId','lastOpenedAt','title','coverUrl','status','startsAt','endsAt','metrics'])
      FROM jsonb_array_elements(v) i), 'RM-5 every existing field is still returned');
END $$;

DO $$
DECLARE v text := pg_temp.call(pg_temp.u('stranger'), format(
  'SELECT public.biz_hydrate_recent_entities(%L::uuid, %L::jsonb)::text', pg_temp.u('brand'), '[]'));
BEGIN
  PERFORM pg_temp.ok(v LIKE 'ERR:%recent_brand_forbidden%', format('RM-6 a stranger is refused (%s)', v));
END $$;

ROLLBACK;
