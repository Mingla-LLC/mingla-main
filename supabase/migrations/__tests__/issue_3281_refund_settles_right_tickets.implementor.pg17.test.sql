\set ON_ERROR_STOP on

-- Issue #3281 bundle 7c-2: a settled refund takes back the right tickets and
-- leaves the order in its true state.
-- Migration 20290321003281_issue_3281_refund_settles_right_tickets.sql.
-- Run after the full migration chain on PostgreSQL 17. Everything rolls back.
--
-- MINGLA-INVARIANT: I-3281-REFUND-TAKES-ITS-OWN-TICKETS | issue #3281 | every refund path takes exactly the refunded quantity from the refunded line's own tickets (or old tickets that carry no line), once per refund however many charges it is sent back over, and never a free-with pass.
-- MINGLA-INVARIANT: I-3281-FREE-LINE-RETURNED-BY-ITS-TICKETS | issue #3281 | issue_3281_settled_payment_status counts a free line as returned only when none of its tickets is live, and every refund path reads it after the tickets have moved.
--
-- Every scenario runs through each way a refund settles: Host and Admin
-- (Paystack), Stripe's fee-truth path, and a refund made in a provider's own
-- dashboard. Two sessions are needed to see a race and this suite is one, so
-- the last block pins the order of the locks that were raced by hand.

BEGIN;

CREATE FUNCTION pg_temp.rt_is(p_got text, p_want text, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'issue #3281 7c-2 FAIL: %: got [%], want [%]', p_label, p_got, p_want;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

CREATE FUNCTION pg_temp.rt_as(p_uid uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true),
         set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN '' ELSE
           jsonb_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
$$;

CREATE TEMP TABLE rt_world(provider text PRIMARY KEY, owner uuid, brand uuid, event uuid, tier uuid, zero uuid, addon uuid);

DO $world$
DECLARE p text; o uuid; b uuid; e uuid; t uuid; z uuid; a uuid;
BEGIN
  FOREACH p IN ARRAY ARRAY['stripe', 'paystack'] LOOP
    o := gen_random_uuid(); b := gen_random_uuid(); e := gen_random_uuid();
    INSERT INTO auth.users(id, email) VALUES (o, 'rt-' || o || '@example.test');
    INSERT INTO public.creator_accounts(id) VALUES (o);
    INSERT INTO public.brands(id, account_id, name, slug, payment_provider, default_currency)
      VALUES (b, o, 'RT ' || p, 'rt-' || b, p, CASE p WHEN 'paystack' THEN 'NGN' ELSE 'GBP' END);
    IF p = 'stripe' THEN
      INSERT INTO public.stripe_connect_accounts(brand_id, stripe_account_id, charges_enabled, payouts_enabled, country, default_currency)
        VALUES (b, 'acct_rt', true, true, 'GB', 'gbp');
    END IF;
    INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
      VALUES (e, b, 'RT ' || p, 'rt-' || e, 'event', 'draft', 'draft', 'UTC', CASE p WHEN 'paystack' THEN 'NGN' ELSE 'GBP' END);
    INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master, occurrence_key)
      VALUES (e, now() + interval '10 days', now() + interval '10 days 3 hours', 'UTC', true, 'k1');
    INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, quantity_total, is_unlimited,
        min_purchase_qty, max_purchase_qty, available_online, available_in_person)
      SELECT e, 'General', 100000, currency, false, 1000, false, 1, 10, true, true FROM public.events WHERE id = e
      RETURNING id INTO t;
    INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, quantity_total, is_unlimited,
        min_purchase_qty, max_purchase_qty, available_online, available_in_person)
      VALUES (e, 'Free', 0, NULL, true, 1000, false, 1, 10, true, true) RETURNING id INTO z;
    INSERT INTO public.ticket_add_ons(event_id, name, price_cents, quantity_total, is_unlimited, max_per_ticket)
      VALUES (e, 'Dinner', 50000, NULL, true, 1) RETURNING id INTO a;
    INSERT INTO public.ticket_add_on_links(add_on_id, event_id, target_kind, ticket_type_id) VALUES (a, e, 'ticket_type', t);
    UPDATE public.events SET status = 'scheduled', visibility = 'public', published_at = now() WHERE id = e;
    INSERT INTO rt_world VALUES (p, o, b, e, t, z, a);
  END LOOP;
END $world$;

CREATE FUNCTION pg_temp.rt_order(p_provider text, p_total integer) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_status,
      stripe_payment_intent_id, stripe_charge_id, stripe_application_fee_amount_cents, source, confirmed_at)
    SELECT v, e.id, 'Buyer', 'rt-' || v || '@example.test', '+15555550100', p_total, e.currency, 'paid',
      'pi_rt_' || v, 'ch_rt_' || v, 500, 'online_checkout', now()
      FROM rt_world w JOIN public.events e ON e.id = w.event WHERE w.provider = p_provider;
  RETURN v;
END $$;

-- A line and its tickets. p_tag names it in the results, whatever line its
-- tickets carry. Lines sort by tag, so a dashboard refund reaches A before B.
-- p_labelled: how many of its tickets carry the line (all by default).
CREATE FUNCTION pg_temp.rt_line(p_order uuid, p_tag text, p_qty integer, p_unit integer DEFAULT 100000,
  p_free_with uuid DEFAULT NULL, p_age interval DEFAULT '0', p_labelled integer DEFAULT 99, p_status text DEFAULT 'valid',
  p_tier uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE w record; v_line uuid; v_offer uuid; i integer;
BEGIN
  SELECT x.* INTO w FROM rt_world x JOIN public.orders o ON o.event_id = x.event WHERE o.id = p_order;
  v_line := (lpad(to_hex(ascii(p_tag)), 8, '0') || substr(gen_random_uuid()::text, 9))::uuid;
  IF p_free_with IS NOT NULL THEN
    INSERT INTO public.brand_discounts(brand_id, kind, name, value_type, scope_kind, created_by, buy_qty, get_qty,
        combines_with, combine_with_sale_price, combine_with_codes, combine_with_automatic,
        free_counts_toward_capacity, near_full_behaviour)
      VALUES (w.brand, 'buy_x_get_y', 'Buy two get one', 'free_units', 'items', w.owner, 2, 1,
        'any', true, true, true, false, 'allow_paid') RETURNING id INTO v_offer;
  END IF;
  INSERT INTO public.order_line_items(id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents,
      free_with_line_item_id, offer_discount_id)
    VALUES (v_line, p_order, COALESCE(p_tier, w.tier), p_qty, p_unit, p_qty * p_unit, p_free_with, v_offer);
  FOR i IN 1 .. p_qty LOOP
    EXIT WHEN p_status = 'none';
    INSERT INTO public.tickets(order_id, ticket_type_id, event_id, qr_code, status, order_line_item_id, created_at)
      VALUES (p_order, COALESCE(p_tier, w.tier), w.event, 'rt-' || p_tag || '-' || gen_random_uuid(), p_status,
              CASE WHEN i <= p_labelled THEN v_line END, now() - p_age + i * interval '1 second');
  END LOOP;
  RETURN v_line;
END $$;

-- "refunded A:refunded,refunded F:void"
CREATE FUNCTION pg_temp.rt_state(p_order uuid) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', o.payment_status, (SELECT string_agg(g.tag || ':' || g.s, ' ' ORDER BY g.tag) FROM (
      SELECT split_part(t.qr_code, '-', 2) AS tag, string_agg(t.status, ',' ORDER BY t.status) AS s
        FROM public.tickets t WHERE t.order_id = o.id GROUP BY 1) g))
    FROM public.orders o WHERE o.id = p_order;
$$;

-- One charge of a Stripe refund, up to the buyer's money going back.
CREATE FUNCTION pg_temp.rt_record(p_refund uuid, p_n integer, p_of integer, p_cents integer) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_att uuid; r public.refunds%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.refunds WHERE id = p_refund;
  INSERT INTO public.ticket_refund_attempts(refund_id, order_id, request_fingerprint, provider, provider_mode,
      connected_account_id, currency, charge_id, payment_intent_id, application_fee_id, application_fee_amount_text,
      captured_charge_amount_text, requested_refund_amount_text, baseline_amount_refunded_text, status,
      lease_owner, lease_epoch, lease_expires_at, provider_call_permitted_at, expected_attempt_count)
    VALUES (p_refund, r.order_id, 'rt' || p_n, 'stripe', 'live', 'acct_rt', r.currency, 'ch_' || p_n || p_refund,
      'pi_' || p_n || p_refund, 'fee_' || p_n || p_refund, '500', p_cents::text, p_cents::text, '0',
      'awaiting_application_fee', p_refund, 3, now() + interval '5 minutes', now(), p_of)
    RETURNING id INTO v_att;
  PERFORM public.issue_2097_record_buyer_refund(v_att, p_refund, 3, 're_' || p_n || p_refund, p_cents::text);
  RETURN v_att;
END $$;

CREATE FUNCTION pg_temp.rt_finalize(p_attempt uuid) RETURNS void LANGUAGE sql AS $$
  SELECT public.issue_2097_finalize_refund_attempt(p_attempt, a.refund_id, 3, 'succeeded_positive', 'fr_' || a.id, '500', '500')
    FROM public.ticket_refund_attempts a WHERE a.id = p_attempt;
$$;

CREATE FUNCTION pg_temp.rt_ask(p_path text, p_order uuid, p_lines jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.rt_as(CASE WHEN p_path <> 'admin' THEN (SELECT w.owner FROM rt_world w
    JOIN public.orders o ON o.event_id = w.event WHERE o.id = p_order) END);
  IF p_path = 'admin' THEN
    RETURN public.admin_refund_order(p_order, p_lines, 'Right tickets suite', gen_random_uuid()::text);
  END IF;
  RETURN public.biz_refund_order(p_order, p_lines, 'Right tickets suite', gen_random_uuid()::text);
END $$;

-- Refund these quantities ({line: quantity}) and settle, the way p_path does.
CREATE FUNCTION pg_temp.rt_refund(p_path text, p_order uuid, p_want jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r jsonb; v_refund uuid; v_cents integer; v_ref text := 're_dash_' || gen_random_uuid(); i integer; v_first text;
BEGIN
  IF p_path IN ('dashboard', 'dashboard-ps') THEN
    SELECT sum(l.unit_price_cents * w.value::integer) INTO v_cents
      FROM jsonb_each_text(p_want) w JOIN public.order_line_items l ON l.id = w.key::uuid;
    PERFORM pg_temp.rt_as(NULL); -- the webhook has no signed-in user
    -- Delivered twice: the second changes nothing.
    FOR i IN 1 .. 2 LOOP
      PERFORM public.biz_refund_order_commit_from_webhook(p_order, v_ref, v_cents,
        (SELECT currency FROM public.orders WHERE id = p_order)::character(3), NULL, NULL);
      v_first := COALESCE(v_first, pg_temp.rt_state(p_order));
    END LOOP;
    PERFORM pg_temp.rt_is(pg_temp.rt_state(p_order), v_first, p_path || ' a second delivery changes nothing');
    RETURN;
  END IF;
  r := pg_temp.rt_ask(p_path, p_order, (SELECT jsonb_agg(jsonb_build_object('order_line_item_id', key, 'quantity', value::integer))
    FROM jsonb_each_text(p_want)));
  v_refund := (r ->> 'refund_id')::uuid;
  IF p_path = 'host' THEN PERFORM public.biz_refund_order_commit(v_refund, 'ps_' || v_refund, 0, 'succeeded');
  ELSIF p_path = 'admin' THEN PERFORM public.admin_refund_order_commit(v_refund, 'ps_' || v_refund, 0, 'succeeded');
  ELSE PERFORM pg_temp.rt_finalize(pg_temp.rt_record(v_refund, 1, 1, (r ->> 'amount_cents')::integer)); END IF;
END $$;

-- A refund of one line, recorded once for each of two instalments.
CREATE FUNCTION pg_temp.rt_parts(p_order uuid, p_refund uuid, p_line uuid, p_qty integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE i integer; v_part uuid; v_tier uuid; v_half integer;
BEGIN
  SELECT ticket_type_id, p_qty * unit_price_cents / 2 INTO v_tier, v_half FROM public.order_line_items WHERE id = p_line;
  FOR i IN 1 .. 2 LOOP
    INSERT INTO public.order_installments(order_id, ordinal, amount_cents, currency, due_at, status, collected_at,
        ticket_type_id, provider, stripe_payment_intent_id)
      SELECT p_order, i, v_half, currency, now(), 'collected', now(), v_tier, 'stripe', 'pi_part' || i || p_order
        FROM public.orders WHERE id = p_order RETURNING id INTO v_part;
    INSERT INTO public.refund_line_items(refund_id, order_line_item_id, ticket_type_id, quantity, amount_cents, installment_id)
      VALUES (p_refund, p_line, v_tier, p_qty, v_half, v_part);
  END LOOP;
END $$;

-- ═══ Every way a refund settles ════════════════════════════════════════════
DO $paths$
DECLARE p text; v text; s text; o uuid; a uuid; b uuid; f uuid; w record;
BEGIN
  FOREACH p IN ARRAY ARRAY['host', 'admin', 'stripe', 'dashboard', 'dashboard-ps'] LOOP
    v := CASE WHEN p IN ('stripe', 'dashboard') THEN 'stripe' ELSE 'paystack' END;
    SELECT * INTO w FROM rt_world WHERE provider = v;

    -- Buy two, get one.
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 2);
    PERFORM pg_temp.rt_line(o, 'F', 1, 0, a);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 2));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded,refunded F:void', p || ' buy two get one, both refunded');

    -- The free pass is the oldest, and only one is refunded, then the other.
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 2);
    PERFORM pg_temp.rt_line(o, 'F', 1, 0, a, '1 hour');
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded,valid F:void', p || ' an older free pass, one of two refunded');
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded,refunded F:void', p || ' an older free pass, then the other');

    -- The free pass was scanned: it stays, and so does the order.
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 2);
    f := pg_temp.rt_line(o, 'F', 1, 0, a);
    UPDATE public.tickets SET status = 'used', used_at = now() WHERE order_line_item_id = f;
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 2));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded,refunded F:used', p || ' a scanned free pass');

    -- The paid ones were scanned: their free pass is still earned.
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 2);
    PERFORM pg_temp.rt_line(o, 'F', 1, 0, a);
    UPDATE public.tickets SET status = 'used', used_at = now() WHERE order_line_item_id = a;
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 2));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:used,used F:valid', p || ' both paid passes scanned');

    -- A free pass sent to a friend is taken back like any other (#4830).
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 2);
    f := pg_temp.rt_line(o, 'F', 1, 0, a);
    UPDATE public.tickets SET transfer_state = 'claimed', holder_user_id = w.owner WHERE order_line_item_id = f;
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 2));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded,refunded F:void', p || ' a free pass claimed by a friend');

    -- A free ticket type beside a paid one: void, kept, and with no ticket.
    o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1);
    PERFORM pg_temp.rt_line(o, 'Z', 2, 0, p_status => 'void', p_tier => w.zero);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded Z:void,void', p || ' a void free ticket');
    o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1);
    f := pg_temp.rt_line(o, 'Z', 2, 0, p_tier => w.zero);
    UPDATE public.tickets SET status = 'void' WHERE id = (SELECT id FROM public.tickets WHERE order_line_item_id = f LIMIT 1);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded Z:valid,void', p || ' one free ticket kept');
    o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1);
    PERFORM pg_temp.rt_line(o, 'Z', 1, 0, p_status => 'none', p_tier => w.zero);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded', p || ' a free line with no ticket says nothing');
    -- Old tickets that carry no line: the free ones are found by their type.
    o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1, p_labelled => 0);
    PERFORM pg_temp.rt_line(o, 'Z', 1, 0, p_age => '1 hour', p_labelled => 0, p_tier => w.zero);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded Z:valid', p || ' an old free ticket kept');
    o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1, p_labelled => 0);
    PERFORM pg_temp.rt_line(o, 'Z', 1, 0, p_labelled => 0, p_status => 'void', p_tier => w.zero);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded Z:void', p || ' an old free ticket, void');

    -- Two lines of one type: both, with and without the line on the tickets.
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 1); b := pg_temp.rt_line(o, 'B', 1);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1, b, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded B:refunded', p || ' two lines of one type');
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 1, p_labelled => 0); b := pg_temp.rt_line(o, 'B', 1, p_labelled => 0);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1, b, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded B:refunded', p || ' two lines of one type, old tickets');
    -- A's ticket carries its line; B's is older and carries none. A must not
    -- take B's.
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 1); b := pg_temp.rt_line(o, 'B', 1, p_age => '1 hour', p_labelled => 0);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1, b, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded B:refunded', p || ' two lines of one type, one old ticket');

    -- A paid ticket voided with no refund is not a returned one.
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 1); PERFORM pg_temp.rt_line(o, 'B', 1, p_status => 'void');
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded B:void', p || ' a paid ticket voided with no refund');

    -- What speaks for a free line: a free-with line needs no pass; a plain one
    -- is not answered for by another type's old ticket or another line's.
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 2); PERFORM pg_temp.rt_line(o, 'F', 1, 0, a, p_status => 'none');
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 2));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded,refunded', p || ' a free-with line with no pass');
    o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1, p_labelled => 0);
    PERFORM pg_temp.rt_line(o, 'Z', 1, 0, p_status => 'none', p_tier => w.zero);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded', p || ' another type''s old ticket is no answer');
    o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1); PERFORM pg_temp.rt_line(o, 'Z', 1, 0, p_status => 'none');
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded', p || ' another line''s ticket is no answer');
    -- Nor does another's scanned ticket keep a void free one alive.
    PERFORM pg_temp.rt_as(NULL);
    o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1, p_labelled => 0, p_status => 'used');
    PERFORM pg_temp.rt_line(o, 'Z', 1, 0, p_status => 'void', p_tier => w.zero);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:used Z:void', p || ' another type''s old scanned ticket');
    PERFORM pg_temp.rt_as(NULL);
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 2, p_status => 'used'); PERFORM pg_temp.rt_line(o, 'F', 1, 0, a, p_status => 'void');
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 2));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:used,used F:void', p || ' scanned paid tickets, their free pass void');

    -- Which states of a free ticket still hold the order.
    FOREACH s IN ARRAY ARRAY['transferred', 'refund_pending', 'refunded'] LOOP
      PERFORM pg_temp.rt_as(NULL);
      o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1); PERFORM pg_temp.rt_line(o, 'Z', 1, 0, p_status => s, p_tier => w.zero);
      PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
      PERFORM pg_temp.rt_is(pg_temp.rt_state(o), CASE s WHEN 'refunded' THEN 'refunded' ELSE 'partial_refund' END || ' A:refunded Z:' || s,
        p || ' a free ticket that is ' || s);
    END LOOP;

    -- The oldest ticket not yet scanned goes, and never a neighbour's.
    PERFORM pg_temp.rt_as(NULL);
    o := pg_temp.rt_order(v, 300000); a := pg_temp.rt_line(o, 'A', 3);
    UPDATE public.tickets SET status = 'used', used_at = now()
     WHERE id = (SELECT id FROM public.tickets WHERE order_id = o ORDER BY created_at LIMIT 1);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is((SELECT string_agg(status, ',' ORDER BY created_at) FROM public.tickets WHERE order_id = o),
      'used,refunded,valid', p || ' the oldest unscanned ticket goes');
    PERFORM pg_temp.rt_as(NULL);
    o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 1, p_status => 'used'); PERFORM pg_temp.rt_line(o, 'B', 1);
    PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:used B:valid', p || ' a scanned line does not take its neighbour');

    -- A cancelled booking stays cancelled when the dashboard refund settles.
    IF p LIKE 'dashboard%' THEN
      PERFORM pg_temp.rt_as(NULL);
      o := pg_temp.rt_order(v, 100000); a := pg_temp.rt_line(o, 'A', 1);
      UPDATE public.orders SET cancelled_at = now() WHERE id = o;
      PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(a, 1));
      PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'cancelled A:refunded', p || ' a cancelled booking');
    END IF;

    -- Only the newer line. A dashboard refund names no line, so it has no say.
    IF p NOT LIKE 'dashboard%' THEN
      o := pg_temp.rt_order(v, 200000); a := pg_temp.rt_line(o, 'A', 1, p_age => '1 hour'); b := pg_temp.rt_line(o, 'B', 1);
      PERFORM pg_temp.rt_refund(p, o, jsonb_build_object(b, 1));
      PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:valid B:refunded', p || ' only the newer line');
    END IF;
  END LOOP;
END $paths$;

-- ═══ One Stripe refund sent back over several charges ══════════════════════
DO $charges$
DECLARE o uuid; a uuid; b uuid; r jsonb; v_refund uuid; v_one uuid; v_two uuid; v_labelled integer; w record;
BEGIN
  SELECT * INTO w FROM rt_world WHERE provider = 'stripe';
  FOREACH v_labelled IN ARRAY ARRAY[99, 0, 1] LOOP
    o := pg_temp.rt_order('stripe', 400000); a := pg_temp.rt_line(o, 'A', 4, p_labelled => v_labelled);
    r := pg_temp.rt_ask('stripe', o, jsonb_build_array(jsonb_build_object('order_line_item_id', a, 'quantity', 2)));
    v_refund := (r ->> 'refund_id')::uuid;
    v_one := pg_temp.rt_record(v_refund, 1, 2, 120000);
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'paid A:refund_pending,refund_pending,valid,valid', v_labelled || ' first charge sets two aside');
    v_two := pg_temp.rt_record(v_refund, 2, 2, 80000);
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'paid A:refund_pending,refund_pending,valid,valid', v_labelled || ' second charge sets none aside');
    PERFORM pg_temp.rt_finalize(v_one); PERFORM pg_temp.rt_finalize(v_two);
    PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded,refunded,valid,valid', v_labelled || ' two of four over two charges');
  END LOOP;

  -- No line at all (a trip cancel writes its lines after the money has gone):
  -- the first charge takes every ticket, the second finds none.
  o := pg_temp.rt_order('stripe', 200000); a := pg_temp.rt_line(o, 'A', 2);
  r := pg_temp.rt_ask('stripe', o, jsonb_build_array(jsonb_build_object('order_line_item_id', a, 'quantity', 2)));
  v_refund := (r ->> 'refund_id')::uuid;
  DELETE FROM public.refund_line_items WHERE refund_id = v_refund;
  PERFORM pg_temp.rt_record(v_refund, 1, 2, 120000);
  PERFORM pg_temp.rt_record(v_refund, 2, 2, 80000);
  PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'paid A:refund_pending,refund_pending', 'a refund with no line sets every ticket aside');

  -- A line with one row per instalment is one line: only its own quantity goes,
  -- its neighbour's old ticket stays, and the order counts it once.
  PERFORM pg_temp.rt_as(NULL);
  o := pg_temp.rt_order('stripe', 500000); a := pg_temp.rt_line(o, 'A', 4); PERFORM pg_temp.rt_line(o, 'F', 1, 0, a, p_status => 'void');
  INSERT INTO public.refunds(order_id, amount_cents, currency, reason, status, metadata)
    SELECT id, 200000, currency, 'Paid in two parts', 'pending', '{}' FROM public.orders WHERE id = o RETURNING id INTO v_refund;
  PERFORM pg_temp.rt_parts(o, v_refund, a, 2);
  v_one := pg_temp.rt_record(v_refund, 1, 2, 100000);
  v_two := pg_temp.rt_record(v_refund, 2, 2, 100000);
  PERFORM pg_temp.rt_finalize(v_one); PERFORM pg_temp.rt_finalize(v_two);
  PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:refunded,refunded,valid,valid F:void', 'two of four over two instalments');
  o := pg_temp.rt_order('stripe', 200000); a := pg_temp.rt_line(o, 'A', 1); PERFORM pg_temp.rt_line(o, 'B', 1, p_labelled => 0);
  INSERT INTO public.refunds(order_id, amount_cents, currency, reason, status, metadata)
    SELECT id, 100000, currency, 'Paid in two parts', 'pending', '{}' FROM public.orders WHERE id = o RETURNING id INTO v_refund;
  PERFORM pg_temp.rt_parts(o, v_refund, a, 1);
  PERFORM pg_temp.rt_record(v_refund, 1, 2, 50000);
  PERFORM pg_temp.rt_record(v_refund, 2, 2, 50000);
  PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'paid A:refund_pending B:valid', 'two instalment rows are one ticket');

  -- Two refunds of one ticket each, both recorded before either settles.
  o := pg_temp.rt_order('stripe', 200000); a := pg_temp.rt_line(o, 'A', 2);
  r := pg_temp.rt_ask('stripe', o, jsonb_build_array(jsonb_build_object('order_line_item_id', a, 'quantity', 1)));
  v_one := pg_temp.rt_record((r ->> 'refund_id')::uuid, 1, 1, 100000);
  INSERT INTO public.refunds(order_id, amount_cents, currency, reason, status, metadata)
    SELECT id, 100000, currency, 'Second friend', 'pending', '{}' FROM public.orders WHERE id = o RETURNING id INTO v_refund;
  INSERT INTO public.refund_line_items(refund_id, order_line_item_id, ticket_type_id, quantity, amount_cents)
    VALUES (v_refund, a, w.tier, 1, 100000);
  v_two := pg_temp.rt_record(v_refund, 2, 1, 100000);
  PERFORM pg_temp.rt_finalize(v_one); PERFORM pg_temp.rt_finalize(v_two);
  PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'refunded A:refunded,refunded', 'two open refunds take two tickets');

  -- Only an extra goes back: every ticket stays (#5024).
  o := pg_temp.rt_order('stripe', 150000); a := pg_temp.rt_line(o, 'A', 1);
  INSERT INTO public.order_add_on_line_items(order_id, ticket_add_on_id, ticket_type_id, add_on_name_at_order,
      ticket_type_name_at_order, quantity, unit_price_cents, total_cents)
    VALUES (o, w.addon, w.tier, 'Dinner', 'General', 1, 50000, 50000) RETURNING id INTO b;
  INSERT INTO public.refunds(order_id, amount_cents, currency, reason, status, metadata)
    SELECT id, 50000, currency, 'Dinner is cancelled', 'pending', '{}' FROM public.orders WHERE id = o RETURNING id INTO v_refund;
  INSERT INTO public.refund_add_on_line_items(refund_id, order_add_on_line_item_id, quantity, amount_cents) VALUES (v_refund, b, 1, 50000);
  PERFORM pg_temp.rt_finalize(pg_temp.rt_record(v_refund, 1, 1, 50000));
  PERFORM pg_temp.rt_is(pg_temp.rt_state(o), 'partial_refund A:valid', 'an extra alone takes no ticket');
END $charges$;

-- ═══ Locks and grants ══════════════════════════════════════════════════════
-- Raced by hand with two sessions: a trip refund against a trip checkout, and
-- two one-ticket Stripe refunds of one order, and a Stripe refund against the
-- charge of an instalment and against a Host or dashboard refund. The settling functions' order: the order row, the
-- trip's lock, the tickets, then the order's status.
DO $locks$
DECLARE s text; v text; o integer; l integer; t integer; u integer;
BEGIN
  FOREACH s IN ARRAY ARRAY[
    'public.biz_refund_order_commit(uuid,text,integer,text,text)',
    'public.admin_refund_order_commit(uuid,text,integer,text,text)',
    'public.biz_refund_order_commit_from_webhook(uuid,text,integer,character,integer,text)',
    'public.issue_2097_finalize_refund_attempt(uuid,uuid,bigint,text,text,text,text,text)'
  ] LOOP
    v := pg_get_functiondef(s::regprocedure);
    l := position('PERFORM public.issue_3281_lock_trip_order(' IN v);
    o := position('FOR NO KEY UPDATE;' IN v);
    t := position('UPDATE public.tickets t' IN v);
    u := position('UPDATE public.orders' IN v);
    PERFORM pg_temp.rt_is((o > 0 AND o < l AND l < t AND t < u)::text, 'true', s || ' locks in order');
    IF s NOT LIKE '%finalize%' THEN
      PERFORM pg_temp.rt_is((v LIKE '%FOR UPDATE OF t2%')::text, 'true', s || ' locks the tickets it chooses');
    END IF;
  END LOOP;
  v := pg_get_functiondef('public.issue_2097_record_buyer_refund(uuid,uuid,bigint,text,text)'::regprocedure);
  PERFORM pg_temp.rt_is((v LIKE '%LIMIT q.quantity%FOR UPDATE OF t ON CONFLICT DO NOTHING;%END LOOP;%'
    AND position('FROM public.orders' IN v) = 0)::text, 'true',
    'the Stripe path locks the tickets it chooses, and never the order');
  PERFORM pg_temp.rt_is((has_function_privilege('service_role', 'public.issue_3281_lock_trip_order(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_3281_lock_trip_order(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_3281_lock_trip_order(uuid)', 'EXECUTE'))::text, 'true',
    'no client can take the trip lock');
END $locks$;

-- The trip lock is taken for a trip and for nothing else.
DO $trip$
DECLARE w record; o uuid; v_n integer;
BEGIN
  SELECT * INTO w FROM rt_world WHERE provider = 'stripe';
  o := pg_temp.rt_order('stripe', 100000);
  PERFORM public.issue_3281_lock_trip_order(o);
  SELECT count(*) INTO v_n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
    AND ((classid::bigint << 32) | objid::bigint) = hashtextextended(w.event::text, 1971);
  PERFORM pg_temp.rt_is(v_n::text, '0', 'an event takes no trip lock');
  SET LOCAL session_replication_role = replica;
  UPDATE public.events SET event_type = 'trip' WHERE id = w.event;
  SET LOCAL session_replication_role = origin;
  PERFORM public.issue_3281_lock_trip_order(o);
  SELECT count(*) INTO v_n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
    AND ((classid::bigint << 32) | objid::bigint) = hashtextextended(w.event::text, 1971);
  PERFORM pg_temp.rt_is(v_n::text, '1', 'a trip takes its lock');
END $trip$;

ROLLBACK;

SELECT 'issue #3281 bundle 7c-2 right tickets suite passed' AS result;
