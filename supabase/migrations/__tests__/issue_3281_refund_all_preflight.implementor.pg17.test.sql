\set ON_ERROR_STOP on

-- Issue #3281 bundle 7c — "Refund all & change" asks whether the change can be
-- saved before any buyer is refunded.
-- Migration 20290320003281_issue_3281_refund_all_preflight.sql.
-- Run after the full migration chain on PostgreSQL 17. Everything rolls back.
--
-- MINGLA-INVARIANT: I-3281-REFUND-ALL-PREFLIGHT-MATCHES-SAVE | issue #3281 | business_preflight_refund_all_save answers what refunding every given order through its provider's own settlement and then saving would do; it never says ok for a save the database refuses.
-- MINGLA-INVARIANT: I-3281-REFUND-ALL-PREFLIGHT-KEEPS-NOTHING | issue #3281 | whatever it answers, business_preflight_refund_all_save leaves no refund, attempt, ticket, order, date, event, notice or queued message behind.
-- MINGLA-INVARIANT: I-3281-REFUND-ALL-PREFLIGHT-WHO | issue #3281 | only a signed-in member who may both refund and edit gets an answer; another brand's member, a missing event and an order of another event get none.
--
-- Every scenario runs both ways: the preflight, and pg_temp.pf_real, which
-- refunds and saves for real (with a Stripe fee, unlike the preflight) inside
-- a block that is undone. The two answers must agree with each other and with
-- the answer written in the scenario.

BEGIN;

CREATE FUNCTION pg_temp.pf_assert(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 7c FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

CREATE FUNCTION pg_temp.pf_as(p_uid uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true),
         set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN '' ELSE
           jsonb_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
$$;

-- Three nights k1..k3 sold per day, a paid tier and a second paid tier.
CREATE FUNCTION pg_temp.pf_event(
  p_tag text, p_provider text,
  OUT o_event uuid, OUT o_brand uuid, OUT o_owner uuid, OUT o_tier uuid, OUT o_vip uuid,
  OUT o_d1 uuid, OUT o_d2 uuid, OUT o_d3 uuid
) LANGUAGE plpgsql AS $$
DECLARE v_day date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  o_owner := gen_random_uuid(); o_brand := gen_random_uuid(); o_event := gen_random_uuid();
  INSERT INTO auth.users(id, email) VALUES (o_owner, 'pf-' || o_owner || '@example.test');
  INSERT INTO public.creator_accounts(id) VALUES (o_owner);
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, default_currency)
    VALUES (o_brand, o_owner, 'PF ' || p_tag, 'pf-' || o_brand, p_provider,
            CASE p_provider WHEN 'paystack' THEN 'NGN' ELSE 'GBP' END);
  IF p_provider = 'stripe' THEN
    INSERT INTO public.stripe_connect_accounts(
      brand_id, stripe_account_id, charges_enabled, payouts_enabled, country, default_currency
    ) VALUES (o_brand, 'acct_pf_' || replace(o_brand::text, '-', ''), true, true, 'GB', 'gbp');
  END IF;
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency,
      is_multi_date, multi_date_pricing_mode)
    VALUES (o_event, o_brand, 'PF ' || p_tag, 'pf-' || o_event, 'event', 'draft', 'draft', 'UTC',
            CASE p_provider WHEN 'paystack' THEN 'NGN' ELSE 'GBP' END, true, 'per_day');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master, occurrence_key)
    SELECT o_event, (v_day + 10 * i + time '20:00') AT TIME ZONE 'UTC',
           (v_day + 10 * i + time '23:30') AT TIME ZONE 'UTC', 'UTC', i = 1, 'k' || i
      FROM generate_series(1, 3) i;
  SELECT id INTO o_d1 FROM public.event_dates WHERE event_id = o_event AND occurrence_key = 'k1';
  SELECT id INTO o_d2 FROM public.event_dates WHERE event_id = o_event AND occurrence_key = 'k2';
  SELECT id INTO o_d3 FROM public.event_dates WHERE event_id = o_event AND occurrence_key = 'k3';
  INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, quantity_total, is_unlimited,
      min_purchase_qty, max_purchase_qty, available_online, available_in_person, display_order)
    SELECT o_event, 'General', 100000, e.currency, false, 100, false, 1, 10, true, true, 0
      FROM public.events e WHERE e.id = o_event
    RETURNING id INTO o_tier;
  INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, quantity_total, is_unlimited,
      min_purchase_qty, max_purchase_qty, available_online, available_in_person, display_order)
    SELECT o_event, 'VIP', 250000, e.currency, false, 100, false, 1, 10, true, true, 1
      FROM public.events e WHERE e.id = o_event
    RETURNING id INTO o_vip;
  UPDATE public.events SET status = 'scheduled', visibility = 'public', published_at = now() WHERE id = o_event;
END $$;

-- A paid online order anchored to one night, with no lines yet.
CREATE FUNCTION pg_temp.pf_order(p_event uuid, p_date uuid, p_total integer, p_status text DEFAULT 'paid')
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency,
      payment_status, stripe_payment_intent_id, stripe_charge_id, stripe_application_fee_amount_cents,
      source, event_date_id, confirmed_at)
    SELECT v_id, p_event, 'Buyer', 'pf-' || v_id || '@example.test', '+15555550100', p_total, e.currency,
      p_status, 'pi_pf_' || replace(v_id::text, '-', ''), 'ch_pf_' || replace(v_id::text, '-', ''), 500,
      'online_checkout', p_date, now()
      FROM public.events e WHERE e.id = p_event;
  RETURN v_id;
END $$;

-- A line and its passes (one per ticket), each admitting that night.
CREATE FUNCTION pg_temp.pf_line(
  p_order uuid, p_tier uuid, p_qty integer, p_unit integer, p_free_with uuid DEFAULT NULL,
  p_age interval DEFAULT '0', p_pass text DEFAULT 'valid'
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_line uuid := gen_random_uuid(); v_event uuid; v_date uuid; v_ticket uuid; v_offer uuid; i integer;
BEGIN
  SELECT event_id, event_date_id INTO v_event, v_date FROM public.orders WHERE id = p_order;
  IF p_free_with IS NOT NULL THEN
    INSERT INTO public.brand_discounts(brand_id, kind, name, value_type, scope_kind, created_by, buy_qty, get_qty,
        combines_with, combine_with_sale_price, combine_with_codes, combine_with_automatic,
        free_counts_toward_capacity, near_full_behaviour)
      SELECT b.id, 'buy_x_get_y', 'Buy two get one', 'free_units', 'items', b.account_id, 2, 1,
        'any', true, true, true, false, 'allow_paid'
        FROM public.events e JOIN public.brands b ON b.id = e.brand_id WHERE e.id = v_event
      RETURNING id INTO v_offer;
  END IF;
  INSERT INTO public.order_line_items(id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents,
      free_with_line_item_id, offer_discount_id)
    VALUES (v_line, p_order, p_tier, p_qty, p_unit, p_qty * p_unit, p_free_with, v_offer);
  FOR i IN 1 .. p_qty LOOP
    v_ticket := gen_random_uuid();
    INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, order_line_item_id, created_at)
      VALUES (v_ticket, p_order, p_tier, v_event, 'pf-' || v_ticket, p_pass, v_line, now() - p_age);
    INSERT INTO public.ticket_event_dates(ticket_id, event_date_id) VALUES (v_ticket, v_date);
  END LOOP;
  RETURN v_line;
END $$;

-- One plain buyer: one line at the tier's price.
CREATE FUNCTION pg_temp.pf_buyer(p_event uuid, p_date uuid, p_tier uuid, p_qty integer DEFAULT 1)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_order uuid; v_unit integer;
BEGIN
  SELECT price_cents INTO v_unit FROM public.ticket_types WHERE id = p_tier;
  v_order := pg_temp.pf_order(p_event, p_date, v_unit * p_qty);
  PERFORM pg_temp.pf_line(v_order, p_tier, p_qty, v_unit);
  RETURN v_order;
END $$;

-- What Host sends for an order: every paid line not free-with-another, at what
-- is left of it.
CREATE FUNCTION pg_temp.pf_orders(p_event uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('order_id', o.id, 'lines', l.lines) ORDER BY o.created_at, o.id), '[]')
    FROM public.orders o
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('order_line_item_id', li.id, 'quantity', li.left_qty,
               'amount_cents', li.left_qty * li.unit_price_cents) ORDER BY li.id) AS lines
        FROM (SELECT oli.*, oli.quantity - COALESCE((SELECT sum(r.quantity) FROM public.refund_line_items r
                JOIN public.refunds f ON f.id = r.refund_id
               WHERE r.order_line_item_id = oli.id AND f.status = 'succeeded'), 0)::integer AS left_qty
                FROM public.order_line_items oli WHERE oli.order_id = o.id) li
       WHERE li.free_with_line_item_id IS NULL AND li.unit_price_cents > 0 AND li.left_qty > 0
    ) l
   WHERE o.event_id = p_event AND o.payment_status IN ('paid', 'partial_refund') AND l.lines IS NOT NULL;
$$;

-- The live save's patch: keep these nights (their own times), change the name.
CREATE FUNCTION pg_temp.pf_patch(p_event uuid, p_keep text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'core', jsonb_build_object('name', 'New name'),
    'when', jsonb_build_object('whenMode', 'multi_date', 'timezone', 'UTC',
      'when', jsonb_build_object('date', NULL, 'doorsOpen', NULL, 'endsAt', NULL),
      'multiDates', jsonb_agg(jsonb_build_object('id', d.occurrence_key,
        'date', to_char(d.start_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
        'startTime', to_char(d.start_at AT TIME ZONE 'UTC', 'HH24:MI'),
        'endTime', to_char(d.end_at AT TIME ZONE 'UTC', 'HH24:MI')) ORDER BY d.start_at)))
    FROM public.event_dates d WHERE d.event_id = p_event AND d.occurrence_key = ANY (p_keep);
$$;

CREATE FUNCTION pg_temp.pf_ask(p_event uuid, p_patch jsonb, p_orders jsonb, p_revision integer DEFAULT 1)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.business_preflight_refund_all_save(p_event, p_patch, 'Moving the run to new nights', p_revision, p_orders);
$$;

-- The same refunds and save, for real, then undone. 'ok', or the code of what
-- refused and, for a held night, what holds it.
CREATE FUNCTION pg_temp.pf_real(p_event uuid, p_patch jsonb, p_orders jsonb, p_revision integer DEFAULT 1)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE e jsonb; r jsonb; v_refund uuid; v_att uuid; v_own uuid := gen_random_uuid(); v_provider text; v_out text; v_detail text;
BEGIN
  SELECT b.payment_provider INTO v_provider FROM public.events ev JOIN public.brands b ON b.id = ev.brand_id
   WHERE ev.id = p_event;
  BEGIN
    FOR e IN SELECT value FROM jsonb_array_elements(p_orders) LOOP
      r := public.biz_refund_order((e ->> 'order_id')::uuid, e -> 'lines', 'Moving the run to new nights', gen_random_uuid()::text);
      v_refund := (r ->> 'refund_id')::uuid;
      IF v_provider = 'paystack' THEN
        PERFORM public.biz_refund_order_commit(v_refund, 'ps_' || v_refund, 0, 'succeeded');
        PERFORM public.issue_2097_finalize_not_applicable(v_refund, 'paystack', 'ps_' || v_refund);
      ELSE
        -- A Stripe charge with a fee: the attempt the fee-truth path runs.
        INSERT INTO public.ticket_refund_attempts(refund_id, order_id, request_fingerprint, provider, provider_mode,
            connected_account_id, currency, charge_id, payment_intent_id, application_fee_id,
            application_fee_amount_text, captured_charge_amount_text, requested_refund_amount_text,
            baseline_amount_refunded_text, status, lease_owner, lease_epoch, lease_expires_at, provider_call_permitted_at)
          VALUES (v_refund, (e ->> 'order_id')::uuid, 'real', 'stripe', 'live', 'acct_pf', r ->> 'currency',
            r ->> 'stripe_charge_id', r ->> 'stripe_payment_intent_id', 'fee_' || v_refund, '500',
            r ->> 'amount_cents', r ->> 'amount_cents', '0', 'awaiting_application_fee', v_own, 3,
            now() + interval '5 minutes', now())
          RETURNING id INTO v_att;
        PERFORM public.issue_2097_record_buyer_refund(v_att, v_own, 3, 're_' || v_refund, r ->> 'amount_cents');
        PERFORM public.issue_2097_finalize_refund_attempt(v_att, v_own, 3, 'succeeded_positive', 'fr_' || v_refund, '500', '500');
      END IF;
    END LOOP;
    PERFORM public.business_update_live_event_atomic(p_event,
      jsonb_set(p_patch, '{when,acknowledgeSoldImpact}', 'true'), 'Moving the run to new nights', p_revision);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'ok';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    v_out := split_part(SQLERRM, ':', 1) || COALESCE(' ' || substring(v_detail FROM 'is held \(([a-z_]+)\)'), '');
  END;
  RETURN v_out;
END $$;

-- Everything the rehearsal writes or queues.
CREATE FUNCTION pg_temp.pf_snapshot() RETURNS text LANGUAGE plpgsql AS $$
DECLARE t text; v text; v_all text := '';
BEGIN
  FOREACH t IN ARRAY ARRAY['public.orders','public.order_line_items','public.tickets','public.ticket_event_dates',
    'public.refunds','public.refund_line_items','public.ticket_refund_attempts','public.ticket_refund_quarantine',
    'public.ticket_refund_fee_evidence','public.events','public.event_dates','public.ticket_types',
    'public.event_edit_notice_pending','public.notifications','net.http_request_queue'] LOOP
    EXECUTE format('SELECT md5(COALESCE(string_agg(x::text, ''|'' ORDER BY x::text), '''')) FROM %s x', t) INTO v;
    v_all := v_all || t || '=' || v || E'\n';
  END LOOP;
  RETURN v_all || COALESCE(current_setting('mingla.issue_3281_defer_day_strip', true), '');
END $$;

-- Both ways, and nothing kept. p_expect: 'ok' or a code.
CREATE FUNCTION pg_temp.pf_both(p_label text, p_event uuid, p_keep text[], p_expect text, p_when jsonb DEFAULT '{}')
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE v_patch jsonb := pg_temp.pf_patch(p_event, p_keep); v_orders jsonb := pg_temp.pf_orders(p_event);
  v_before text := pg_temp.pf_snapshot(); v_ans jsonb; v_got text; v_real text;
BEGIN
  v_patch := jsonb_set(v_patch, '{when}', (v_patch -> 'when') || p_when);
  v_ans := pg_temp.pf_ask(p_event, v_patch, v_orders);
  PERFORM pg_temp.pf_assert(pg_temp.pf_snapshot() = v_before, p_label || ': nothing kept');
  v_got := CASE WHEN v_ans = '{"ok": true}'::jsonb THEN 'ok' ELSE concat_ws(' ', v_ans ->> 'code', v_ans ->> 'hold') END;
  v_real := pg_temp.pf_real(p_event, v_patch, v_orders);
  PERFORM pg_temp.pf_assert(v_got = v_real AND split_part(v_got, ' ', 1) = p_expect,
    format('%s: preflight %s, real %s, expected %s', p_label, v_got, v_real, p_expect));
  RETURN v_ans;
END $$;

-- ═══ Both providers: each way a removed night is, or is not, freed ═════════
DO $parity$
DECLARE f record; p text; v_o uuid; v_l uuid; v_o2 uuid; a jsonb; v_t uuid; v_r jsonb;
BEGIN
  FOREACH p IN ARRAY ARRAY['stripe', 'paystack'] LOOP
    SELECT * INTO f FROM pg_temp.pf_event('plain', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    PERFORM pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier, 2);
    PERFORM pg_temp.pf_buyer(f.o_event, f.o_d1, f.o_vip);
    PERFORM pg_temp.pf_both(p || ' plain orders', f.o_event, ARRAY['k1', 'k2'], 'ok');

    -- Two types on one order.
    v_o := pg_temp.pf_order(f.o_event, f.o_d3, 350000);
    PERFORM pg_temp.pf_line(v_o, f.o_tier, 1, 100000);
    PERFORM pg_temp.pf_line(v_o, f.o_vip, 1, 250000);
    PERFORM pg_temp.pf_both(p || ' two ticket types on one order', f.o_event, ARRAY['k1', 'k2'], 'ok');

    -- A paid extra goes back with its ticket.
    INSERT INTO public.ticket_add_ons(event_id, name, price_cents, quantity_total, is_unlimited, max_per_ticket)
      VALUES (f.o_event, 'Dinner', 50000, NULL, true, 1) RETURNING id INTO v_t;
    INSERT INTO public.ticket_add_on_links(add_on_id, event_id, target_kind, ticket_type_id)
      VALUES (v_t, f.o_event, 'ticket_type', f.o_tier);
    v_o := pg_temp.pf_order(f.o_event, f.o_d3, 150000);
    PERFORM pg_temp.pf_line(v_o, f.o_tier, 1, 100000);
    INSERT INTO public.order_add_on_line_items(order_id, ticket_add_on_id, ticket_type_id, add_on_name_at_order,
        ticket_type_name_at_order, quantity, unit_price_cents, total_cents)
      VALUES (v_o, v_t, f.o_tier, 'Dinner', 'General', 1, 50000, 50000);
    PERFORM pg_temp.pf_both(p || ' a paid extra', f.o_event, ARRAY['k1', 'k2'], 'ok');

    -- One of two already refunded.
    v_o := pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier, 2);
    SELECT id INTO v_l FROM public.order_line_items WHERE order_id = v_o;
    v_r := public.biz_refund_order(v_o, jsonb_build_array(jsonb_build_object('order_line_item_id', v_l, 'quantity', 1)),
      'One friend dropped out', 'pf-part-' || v_o);
    PERFORM public.biz_refund_order_commit((v_r ->> 'refund_id')::uuid, 're_part_' || v_o, 0, 'succeeded');
    PERFORM pg_temp.pf_both(p || ' a partly refunded order', f.o_event, ARRAY['k1', 'k2'], 'ok');

    -- A scanned pass outlives its refund.
    v_o := pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier);
    UPDATE public.tickets SET status = 'used', used_at = now() WHERE order_id = v_o;
    a := pg_temp.pf_both(p || ' a used pass', f.o_event, ARRAY['k1', 'k2'], 'multi_date_remove_with_sales');
    PERFORM pg_temp.pf_assert(a = jsonb_build_object('ok', false, 'stage', 'save',
        'code', 'multi_date_remove_with_sales', 'hold', 'live_pass',
        'held_start_at', (SELECT start_at FROM public.event_dates WHERE id = f.o_d3), 'held_timezone', 'UTC'),
      p || ' a used pass names the night and what holds it');
    -- The night that stays is not in the way.
    PERFORM pg_temp.pf_both(p || ' a used pass on a night that stays', f.o_event, ARRAY['k1', 'k3'], 'ok');
    -- Nor is a new time on the same night; moving it to another day is.
    PERFORM pg_temp.pf_both(p || ' a used pass, its night retimed', f.o_event, ARRAY['k3'], 'ok',
      jsonb_build_object('multiDates', (SELECT jsonb_agg(jsonb_build_object('id', occurrence_key,
        'date', to_char(start_at, 'YYYY-MM-DD'), 'startTime', '19:00', 'endTime', '22:00')) FROM public.event_dates
        WHERE event_id = f.o_event)));
    PERFORM pg_temp.pf_both(p || ' a used pass, its night moved a day', f.o_event, ARRAY['k3'], 'multi_date_remove_with_sales',
      jsonb_build_object('multiDates', (SELECT jsonb_agg(jsonb_build_object('id', occurrence_key,
        'date', to_char(start_at + interval '1 day', 'YYYY-MM-DD'), 'startTime', '20:00', 'endTime', '23:30'))
        FROM public.event_dates WHERE event_id = f.o_event AND occurrence_key = 'k3')));
    -- The whole run becomes one new date.
    PERFORM pg_temp.pf_both(p || ' a used pass, one date instead', f.o_event, ARRAY['k1'], 'multi_date_remove_with_sales',
      jsonb_build_object('whenMode', 'single', 'when', jsonb_build_object('date', (SELECT to_char(start_at, 'YYYY-MM-DD')
        FROM public.event_dates WHERE id = f.o_d1), 'doorsOpen', '20:00', 'endsAt', '23:30')));

    -- One pass for two nights, one of them removed.
    SELECT * INTO f FROM pg_temp.pf_event('two-nights', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    v_o := pg_temp.pf_buyer(f.o_event, f.o_d1, f.o_tier);
    INSERT INTO public.ticket_event_dates(ticket_id, event_date_id) SELECT id, f.o_d3 FROM public.tickets WHERE order_id = v_o;
    PERFORM pg_temp.pf_both(p || ' a two-night pass', f.o_event, ARRAY['k1', 'k2'], 'ok');
    PERFORM pg_temp.pf_both(p || ' every buyer refunded, one date instead', f.o_event, ARRAY['k1'], 'ok',
      jsonb_build_object('whenMode', 'single', 'when', jsonb_build_object('date', (SELECT to_char(start_at, 'YYYY-MM-DD')
        FROM public.event_dates WHERE id = f.o_d1), 'doorsOpen', '20:00', 'endsAt', '23:30')));

    -- A pass handed to a friend.
    SELECT * INTO f FROM pg_temp.pf_event('sent', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    v_o := pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier);
    UPDATE public.tickets SET status = 'transferred', transferred_at = now() WHERE order_id = v_o;
    a := pg_temp.pf_both(p || ' a transferred pass', f.o_event, ARRAY['k1', 'k2'], 'multi_date_remove_with_sales');
    PERFORM pg_temp.pf_assert(a ->> 'hold' = 'live_pass', p || ' a transferred pass holds as a pass');

    -- Buy two, get one: the free line is never sent; its pass goes with the
    -- paid ones, so the order settles as refunded and lets its night go.
    SELECT * INTO f FROM pg_temp.pf_event('bogo', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    v_o := pg_temp.pf_order(f.o_event, f.o_d3, 200000);
    v_l := pg_temp.pf_line(v_o, f.o_tier, 2, 100000, NULL, '1 hour');
    PERFORM pg_temp.pf_line(v_o, f.o_tier, 1, 0, v_l);
    PERFORM pg_temp.pf_both(p || ' buy two get one', f.o_event, ARRAY['k1', 'k2'], 'ok');
    PERFORM pg_temp.pf_both(p || ' buy two get one on a night that stays', f.o_event, ARRAY['k1', 'k3'], 'ok');

    -- The free pass was issued first.
    SELECT * INTO f FROM pg_temp.pf_event('bogo-old', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    v_o := pg_temp.pf_order(f.o_event, f.o_d3, 200000);
    v_l := pg_temp.pf_line(v_o, f.o_tier, 2, 100000);
    PERFORM pg_temp.pf_line(v_o, f.o_tier, 1, 0, v_l, '1 hour');
    PERFORM pg_temp.pf_both(p || ' an older free pass', f.o_event, ARRAY['k1', 'k2'], 'ok');

    -- The free pass was scanned: it outlives the refund of the paid ones.
    SELECT * INTO f FROM pg_temp.pf_event('bogo-used', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    v_o := pg_temp.pf_order(f.o_event, f.o_d3, 200000);
    v_l := pg_temp.pf_line(v_o, f.o_tier, 2, 100000);
    v_l := pg_temp.pf_line(v_o, f.o_tier, 1, 0, v_l);
    UPDATE public.tickets SET status = 'used', used_at = now() WHERE order_line_item_id = v_l;
    a := pg_temp.pf_both(p || ' a scanned free pass', f.o_event, ARRAY['k1', 'k2'], 'multi_date_remove_with_sales');
    PERFORM pg_temp.pf_assert(a ->> 'hold' = 'live_pass', p || ' a scanned free pass holds as a pass');

    -- A £0 line whose pass is already void.
    SELECT * INTO f FROM pg_temp.pf_event('zero', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    v_o := pg_temp.pf_order(f.o_event, f.o_d3, 100000);
    PERFORM pg_temp.pf_line(v_o, f.o_tier, 1, 100000);
    PERFORM pg_temp.pf_line(v_o, f.o_vip, 1, 0, NULL, '0', 'void');
    PERFORM pg_temp.pf_both(p || ' a free line with a void pass', f.o_event, ARRAY['k1', 'k2'], 'ok');

    -- A door scan, someone at the checkout, money already paid out.
    SELECT * INTO f FROM pg_temp.pf_event('scan', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    v_o := pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier);
    SELECT id INTO v_t FROM public.tickets WHERE order_id = v_o;
    INSERT INTO public.scan_events(ticket_id, event_id, scanner_user_id, scan_result, event_date_id)
      VALUES (v_t, f.o_event, f.o_owner, 'duplicate', f.o_d3);
    a := pg_temp.pf_both(p || ' a scan on the night', f.o_event, ARRAY['k1', 'k2'], 'multi_date_remove_with_sales');
    PERFORM pg_temp.pf_assert(a ->> 'hold' = 'scan_recorded', p || ' the scan is named');

    SELECT * INTO f FROM pg_temp.pf_event('paying', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    PERFORM pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier);
    PERFORM pg_temp.pf_order(f.o_event, f.o_d3, 100000, 'pending');
    a := pg_temp.pf_both(p || ' someone is paying', f.o_event, ARRAY['k1', 'k2'], 'multi_date_remove_with_sales');
    PERFORM pg_temp.pf_assert(a ->> 'hold' = 'live_order', p || ' the open checkout holds as an order');

    SELECT * INTO f FROM pg_temp.pf_event('payout', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    PERFORM pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier);
    INSERT INTO public.brand_payout_releases(brand_id, event_id, event_date_id, occurrence_key, surface, provider,
        currency, anchor_end_at, releasable_at, gross_cents, net_release_cents)
      VALUES (f.o_brand, f.o_event, f.o_d3, 'k3', 'order', p, 'gbp', now(), now() + interval '1 day', 100, 100);
    a := pg_temp.pf_both(p || ' money paid out', f.o_event, ARRAY['k1', 'k2'], 'multi_date_remove_with_sales');
    PERFORM pg_temp.pf_assert(a ->> 'hold' = 'payout_release', p || ' the payout is named');

    -- A refund already in flight on the order.
    SELECT * INTO f FROM pg_temp.pf_event('inflight', p);
    PERFORM pg_temp.pf_as(f.o_owner);
    PERFORM pg_temp.pf_buyer(f.o_event, f.o_d1, f.o_tier);
    v_o := pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier);
    SELECT id INTO v_l FROM public.order_line_items WHERE order_id = v_o;
    PERFORM public.biz_refund_order(v_o, jsonb_build_array(jsonb_build_object('order_line_item_id', v_l, 'quantity', 1)),
      'Asked for it in Orders', 'pf-open-' || v_o);
    a := pg_temp.pf_ask(f.o_event, pg_temp.pf_patch(f.o_event, ARRAY['k1', 'k2']), pg_temp.pf_orders(f.o_event));
    PERFORM pg_temp.pf_assert(a ->> 'stage' = 'refund' AND a ->> 'order_id' = v_o::text AND a ->> 'ok' = 'false'
        AND pg_temp.pf_real(f.o_event, pg_temp.pf_patch(f.o_event, ARRAY['k1', 'k2']), pg_temp.pf_orders(f.o_event)) = a ->> 'code',
      format('%s a refund in flight names its order (%s)', p, a));
  END LOOP;
END $parity$;

-- ═══ The save's other rules, and what only commit would find ═══════════════
DO $rules$
DECLARE f record; a jsonb; v_patch jsonb; v_orders jsonb; v_before text; v_err text; v_state text; v_o uuid;
BEGIN
  SELECT * INTO f FROM pg_temp.pf_event('rules', 'stripe');
  PERFORM pg_temp.pf_as(f.o_owner);
  v_o := pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier);
  v_patch := pg_temp.pf_patch(f.o_event, ARRAY['k1', 'k2']);
  v_orders := pg_temp.pf_orders(f.o_event);
  v_before := pg_temp.pf_snapshot();

  a := pg_temp.pf_ask(f.o_event, v_patch, v_orders, 9);
  PERFORM pg_temp.pf_assert(a = '{"ok": false, "stage": "save", "code": "stale_client_revision"}'::jsonb
    AND pg_temp.pf_real(f.o_event, v_patch, v_orders, 9) = 'stale_client_revision', 'someone else edited it first');

  a := pg_temp.pf_ask(f.o_event, jsonb_set(v_patch, '{when,multiDates}',
    '[{"id":"old","date":"2020-01-01","startTime":"20:00","endTime":"23:00"}]'), v_orders);
  PERFORM pg_temp.pf_assert(a ->> 'code' = 'offering_date_past' AND a ->> 'stage' = 'save', 'every new date in the past');

  a := pg_temp.pf_ask(f.o_event, jsonb_set(v_patch, '{when,acknowledgeSoldImpact}', 'false'), v_orders);
  PERFORM pg_temp.pf_assert(a = '{"ok": true}'::jsonb, 'it always asks as the acknowledged save');

  -- An order refund-order would turn away before Stripe.
  UPDATE public.orders SET stripe_payment_intent_id = NULL WHERE id = v_o;
  a := pg_temp.pf_ask(f.o_event, v_patch, v_orders);
  PERFORM pg_temp.pf_assert(a = jsonb_build_object('ok', false, 'stage', 'refund', 'code', 'missing_payment_intent', 'order_id', v_o),
    'an order with no payment to refund');
  UPDATE public.orders SET stripe_payment_intent_id = 'pi_pf_' || replace(v_o::text, '-', '') WHERE id = v_o;

  UPDATE public.brands SET stripe_connect_id = NULL WHERE id = f.o_brand;
  a := pg_temp.pf_ask(f.o_event, v_patch, v_orders);
  PERFORM pg_temp.pf_assert(a = jsonb_build_object('ok', false, 'stage', 'refund', 'code', 'missing_connected_account', 'order_id', v_o),
    'a brand with nowhere to refund from');
  UPDATE public.brands SET stripe_connect_id = 'acct_pf_' || replace(f.o_brand::text, '-', '') WHERE id = f.o_brand;

  -- A line the order does not have (SQLSTATE P0004).
  a := pg_temp.pf_ask(f.o_event, v_patch, jsonb_set(v_orders, '{0,lines,0,order_line_item_id}', to_jsonb(gen_random_uuid())));
  PERFORM pg_temp.pf_assert(a ->> 'code' = 'line_item_not_found' AND a ->> 'stage' = 'refund', 'a line of no such order');

  -- A rule checked only at commit.
  CREATE FUNCTION pg_temp.pf_at_commit() RETURNS trigger LANGUAGE plpgsql AS $t$
  BEGIN RAISE EXCEPTION 'pf_only_at_commit'; END $t$;
  CREATE CONSTRAINT TRIGGER pf_at_commit AFTER UPDATE ON public.events DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (NEW.title = 'New name') EXECUTE FUNCTION pg_temp.pf_at_commit();
  a := pg_temp.pf_ask(f.o_event, v_patch, v_orders);
  PERFORM pg_temp.pf_assert(a ->> 'code' = 'pf_only_at_commit', 'a rule checked at commit still refuses');
  DROP TRIGGER pf_at_commit ON public.events;

  -- An error that is no rule of ours is never an answer.
  CREATE FUNCTION pg_temp.pf_broken() RETURNS trigger LANGUAGE plpgsql AS $t$
  BEGIN PERFORM 1 / 0; RETURN NEW; END $t$;
  CREATE TRIGGER pf_broken BEFORE UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION pg_temp.pf_broken();
  BEGIN
    a := pg_temp.pf_ask(f.o_event, v_patch, v_orders);
    v_state := 'answered';
  EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE; END;
  PERFORM pg_temp.pf_assert(v_state = '22012', 'an unexpected error is raised, not answered (' || v_state || ')');
  DROP TRIGGER pf_broken ON public.events;
  PERFORM pg_temp.pf_assert(pg_temp.pf_snapshot() = v_before, 'refusals and errors keep nothing');

  -- Bad requests.
  FOR v_err, a, v_patch IN VALUES
    ('schedule_change_required', v_orders, '{"core": {"name": "x"}}'::jsonb),
    ('refund_orders_required', '[]'::jsonb, v_patch),
    ('refund_orders_required', NULL::jsonb, v_patch),
    ('refund_orders_invalid', v_orders || v_orders, v_patch),
    ('refund_orders_invalid', jsonb_build_array(jsonb_build_object('order_id', gen_random_uuid(), 'lines', '[]'::jsonb)), v_patch)
  LOOP
    BEGIN PERFORM pg_temp.pf_ask(f.o_event, v_patch, a); v_state := 'answered';
    EXCEPTION WHEN OTHERS THEN v_state := SQLERRM; END;
    PERFORM pg_temp.pf_assert(v_state = v_err, 'refused request: ' || v_err || ' (' || v_state || ')');
  END LOOP;
END $rules$;

-- ═══ Who may ask ════════════════════════════════════════════════════════════
-- The order of its locks. Two sessions are needed to see a deadlock, and this
-- suite is one, so it pins the order that was raced by hand: referral shares,
-- orders, passes, the whole event, and only then a refund (which takes a ticket type's counter).
DO $locks$
DECLARE v text := pg_get_functiondef('public.business_preflight_refund_all_save(uuid,jsonb,text,integer,jsonb)'::regprocedure);
  s integer := position('FROM public.payee_shares' IN v);
  o integer := position('FROM public.orders WHERE id = ANY (v_order_ids) ORDER BY id FOR UPDATE;' IN v);
  t integer := position('FROM public.tickets WHERE order_id = ANY (v_order_ids) ORDER BY id FOR UPDATE;' IN v);
  e integer := position('FROM public.events WHERE id = p_event_id FOR UPDATE;' IN v);
  r integer := position('public.biz_refund_order(' IN v);
BEGIN
  PERFORM pg_temp.pf_assert(s > 0 AND s < o AND o < t AND t < e AND e < r, 'locks: referral shares, orders, passes, the event, then refunds');
END $locks$;

DO $who$
DECLARE f record; g record; v_patch jsonb; v_orders jsonb; v_foreign uuid; v_uid uuid; v_role text; v_got text; v_want text;
BEGIN
  SELECT * INTO f FROM pg_temp.pf_event('who', 'stripe');
  SELECT * INTO g FROM pg_temp.pf_event('other', 'stripe');
  PERFORM pg_temp.pf_buyer(f.o_event, f.o_d3, f.o_tier);
  v_foreign := pg_temp.pf_buyer(g.o_event, g.o_d3, g.o_tier);
  v_patch := pg_temp.pf_patch(f.o_event, ARRAY['k1', 'k2']);
  v_orders := pg_temp.pf_orders(f.o_event);

  FOR v_role, v_want IN VALUES
    ('signed out', 'permission_denied'), ('another brand', 'permission_denied'), ('scanner', 'permission_denied'),
    ('marketing_manager', 'permission_denied'), ('event_manager', 'permission_denied'),
    ('finance_manager', NULL), ('brand_admin', 'ok'), ('owner', 'ok')
  LOOP
    IF v_role = 'signed out' THEN v_uid := NULL;
    ELSIF v_role = 'another brand' THEN v_uid := g.o_owner;
    ELSIF v_role = 'owner' THEN v_uid := f.o_owner;
    ELSE
      v_uid := gen_random_uuid();
      INSERT INTO auth.users(id, email) VALUES (v_uid, 'pf-' || v_uid || '@example.test');
      INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at)
        VALUES (f.o_brand, v_uid, v_role, now(), now());
    END IF;
    -- Finance managers may refund; whether they may edit is their rank's call.
    IF v_want IS NULL THEN
      v_want := CASE WHEN public.biz_role_rank('finance_manager') >= public.biz_role_rank('event_manager')
        THEN 'ok' ELSE 'permission_denied' END;
    END IF;
    PERFORM pg_temp.pf_as(v_uid);
    BEGIN
      v_got := CASE WHEN pg_temp.pf_ask(f.o_event, v_patch, v_orders) = '{"ok": true}'::jsonb THEN 'ok' ELSE 'refused' END;
    EXCEPTION WHEN OTHERS THEN v_got := SQLERRM; END;
    PERFORM pg_temp.pf_assert(v_got = v_want, format('%s: %s', v_role, v_got));
  END LOOP;

  PERFORM pg_temp.pf_as(f.o_owner);
  BEGIN PERFORM pg_temp.pf_ask(gen_random_uuid(), v_patch, v_orders); v_got := 'answered';
  EXCEPTION WHEN OTHERS THEN v_got := SQLERRM; END;
  PERFORM pg_temp.pf_assert(v_got = 'permission_denied', 'a missing event reads like someone else''s');
  BEGIN
    PERFORM pg_temp.pf_ask(f.o_event, v_patch, v_orders || pg_temp.pf_orders(g.o_event));
    v_got := 'answered';
  EXCEPTION WHEN OTHERS THEN v_got := SQLERRM; END;
  PERFORM pg_temp.pf_assert(v_got = 'refund_orders_invalid', 'another event''s order');

  PERFORM pg_temp.pf_assert(
    has_function_privilege('authenticated', 'public.business_preflight_refund_all_save(uuid,jsonb,text,integer,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.business_preflight_refund_all_save(uuid,jsonb,text,integer,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public.business_preflight_refund_all_save(uuid,jsonb,text,integer,jsonb)', 'EXECUTE'),
    'only signed-in callers can run it');

  -- As the API calls it.
  SET LOCAL ROLE authenticated;
  v_got := public.business_preflight_refund_all_save(f.o_event, v_patch, 'Moving the run to new nights', 1, v_orders)::text;
  RESET ROLE;
  PERFORM pg_temp.pf_assert(v_got = '{"ok": true}', 'as authenticated');
END $who$;

ROLLBACK;

SELECT 'issue #3281 bundle 7c refund-all preflight suite passed' AS result;
