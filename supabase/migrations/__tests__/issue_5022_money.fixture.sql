-- #5022 shared fixture (included by the issue_5022 money suites, inside their
-- transaction): two demo brands, one venue each, menus, a discount of every
-- kind the suites need, and builders that write orders the way the edge
-- functions do (order row first, then its lines), so every trigger runs.
CREATE TEMP TABLE t50_ids (k text PRIMARY KEY, v uuid) ON COMMIT DROP;
GRANT ALL ON t50_ids TO PUBLIC;
CREATE FUNCTION public.t50_ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T5022 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $f$;
CREATE FUNCTION public.t50_eq(p_got anyelement, p_want anyelement, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'T5022 FAIL: % (got %, want %)', p_label, p_got, p_want;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $f$;
-- Runs p_sql and wants this error message.
CREATE FUNCTION public.t50_raises(p_sql text, p_message text, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%' || p_message || '%' THEN
      RAISE EXCEPTION 'T5022 FAIL: % (wanted %, got % %)', p_label, p_message, SQLSTATE, SQLERRM;
    END IF;
    RAISE NOTICE 'PASS  % [%]', p_label, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'T5022 FAIL: % (wanted %, no error)', p_label, p_message;
END $f$;
CREATE FUNCTION public.t50_id(p_k text) RETURNS uuid LANGUAGE sql AS $f$ SELECT v FROM t50_ids WHERE k = p_k $f$;
CREATE FUNCTION public.t50_as(p_user uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claim.role', CASE WHEN p_user IS NULL THEN 'anon' ELSE 'authenticated' END, true);
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"anon"}'
    ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
  PERFORM set_config('role', CASE WHEN p_user IS NULL THEN 'anon' ELSE 'authenticated' END, true);
END $f$;
-- As a caller that has just asked the provider, which holds nothing we do not know.
CREATE FUNCTION public.t50_requeue(p_ref uuid, p_note text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.issue_5022_order_provider_said((SELECT source_id FROM public.source_refunds WHERE id = p_ref), '[]');
  PERFORM public.issue_5022_refund_requeue(p_ref, p_note);
END $f$;
CREATE FUNCTION public.t50_service() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $f$;
GRANT EXECUTE ON FUNCTION public.t50_ok(boolean, text), public.t50_eq(anyelement, anyelement, text),
  public.t50_raises(text, text, text), public.t50_id(text), public.t50_as(uuid), public.t50_service() TO PUBLIC;

INSERT INTO t50_ids VALUES
  ('owner', '50220000-0000-4000-8000-000000000001'), ('stranger', '50220000-0000-4000-8000-000000000002'),
  ('seller', '50220000-0000-4000-8000-000000000003'), ('buyer', '50220000-0000-4000-8000-000000000004'),
  ('owner2', '50220000-0000-4000-8000-000000000005'),
  ('brand', '50220000-0000-4000-9000-000000000010'), ('brand2', '50220000-0000-4000-9000-000000000020'),
  ('venue', '50220000-0000-4000-9000-0000000000a1'), ('venue2', '50220000-0000-4000-9000-0000000000b1'),
  ('cocktail', '50220000-0000-4000-b000-000000000011'), ('meal', '50220000-0000-4000-b000-000000000012'),
  ('soda', '50220000-0000-4000-b000-000000000013'), ('bread', '50220000-0000-4000-b000-000000000014'),
  ('fish', '50220000-0000-4000-b000-000000000015'), ('wine', '50220000-0000-4000-b000-000000000016'),
  ('water', '50220000-0000-4000-b000-000000000017'), ('jollof', '50220000-0000-4000-b000-000000000021'),
  ('d_free', '50220000-0000-4000-c000-000000000001'), ('d_code', '50220000-0000-4000-c000-000000000002'),
  ('d_auto', '50220000-0000-4000-c000-000000000003');

INSERT INTO public.feature_flags (flag_key, is_enabled)
SELECT k, true FROM unnest(ARRAY['VENUE_OFFERS_READS','VENUE_OFFERS_WRITES','STAY_RESERVE_READS','STAY_RESERVE_WRITES','VENUE_TILL','discounts_enabled']) k
ON CONFLICT (flag_key) DO UPDATE SET is_enabled = true;
INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
SELECT v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't5022-' || k || '@example.test', now(), now()
FROM t50_ids WHERE k IN ('owner', 'owner2', 'stranger', 'seller', 'buyer');
INSERT INTO public.creator_accounts (id, created_at) VALUES (public.t50_id('owner'), now()), (public.t50_id('owner2'), now());
INSERT INTO public.brands (id, account_id, name, slug, default_currency, payment_provider, payment_country,
  pricing_region, pricing_currency, payout_hold_cutover_at, created_at, updated_at) VALUES
  (public.t50_id('brand'), public.t50_id('owner'), 'Harmattan Club', 't5022-harmattan', 'USD', 'stripe', 'US', 'US', 'USD',
   now() - interval '1 day', now(), now()),
  (public.t50_id('brand2'), public.t50_id('owner2'), 'Lantern Room', 't5022-lantern', 'NGN', 'paystack', 'NG', 'NG', 'NGN',
   now() - interval '1 day', now(), now());
INSERT INTO public.brand_team_members (brand_id, user_id, role, accepted_at)
SELECT b, u, 'brand_owner', now() FROM (VALUES
  (public.t50_id('brand'), public.t50_id('owner')), (public.t50_id('brand2'), public.t50_id('owner2'))) x(b, u)
WHERE NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = x.b AND m.user_id = x.u AND m.removed_at IS NULL);
INSERT INTO public.program_brand_rollouts (brand_id, program, phase)
SELECT b, 'discounts', 'pilot' FROM unnest(ARRAY[public.t50_id('brand'), public.t50_id('brand2')]) b;
INSERT INTO public.venue_listings (id, brand_id, slug, name, lat, lng, venue_category, claim_status, country_code) VALUES
  (public.t50_id('venue'), public.t50_id('brand'), 't5022a', 'Harmattan Kitchen', 40.7, -74.0, 'restaurant', 'verified', 'US'),
  (public.t50_id('venue2'), public.t50_id('brand2'), 't5022b', 'Lantern Bar', 6.45, 3.40, 'restaurant', 'verified', 'NG');
INSERT INTO public.brand_team_members (id, brand_id, user_id, role, accepted_at) VALUES
  ('50220000-0000-4000-a000-000000000003', public.t50_id('brand'), public.t50_id('seller'), 'venue_staff', now());
INSERT INTO public.brand_team_member_venue_grants (member_id, venue_id, access_profile, capabilities) VALUES
  ('50220000-0000-4000-a000-000000000003', public.t50_id('venue'), 'custom', ARRAY['venue.sell']);
INSERT INTO public.menus (id, brand_id, venue_id, name, is_active) VALUES
  ('50220000-0000-4000-b000-000000000001', public.t50_id('brand'), public.t50_id('venue'), 'Dinner', true),
  ('50220000-0000-4000-b000-000000000002', public.t50_id('brand2'), public.t50_id('venue2'), 'Grill', true);
-- Every item is at one station, so any cheaper item may stand in for another.
INSERT INTO public.menu_items (id, menu_id, brand_id, name, price_cents, currency, is_available, prep_station, sort_order)
SELECT public.t50_id(k), '50220000-0000-4000-b000-000000000001', public.t50_id('brand'), initcap(k), p, 'USD', true, 'kitchen', n
FROM (VALUES ('cocktail', 1400, 1), ('meal', 2600, 2), ('soda', 300, 3), ('bread', 900, 4), ('fish', 1997, 5),
             ('wine', 3333, 6), ('water', 101, 7)) x(k, p, n);
INSERT INTO public.menu_items (id, menu_id, brand_id, name, price_cents, currency, is_available, prep_station, sort_order) VALUES
  (public.t50_id('jollof'), '50220000-0000-4000-b000-000000000002', public.t50_id('brand2'), 'Jollof', 500000, 'NGN', true, 'kitchen', 1);
INSERT INTO public.brand_discounts (id, brand_id, kind, code, name, value_type, value_bps, scope_kind, combines_with,
  status, created_by) VALUES
  (public.t50_id('d_free'), public.t50_id('brand'), 'automatic', NULL, 'Free drink', 'percent', 10000, 'brand', 'any', 'active', public.t50_id('owner')),
  (public.t50_id('d_code'), public.t50_id('brand'), 'code', 'HARMA10', 'Harmattan ten', 'percent', 1000, 'brand', 'any', 'active', public.t50_id('owner')),
  (public.t50_id('d_auto'), public.t50_id('brand'), 'automatic', NULL, 'Happy hour', 'percent', 2000, 'brand', 'any', 'active', public.t50_id('owner'));

CREATE SEQUENCE public.t50_code;
GRANT USAGE ON SEQUENCE public.t50_code TO PUBLIC;
-- One table order. p_lines: [{"item": key, "qty": n, "save": minor, "discount": key, "units": n}].
-- p_opts: sc_bps, tip, path (mingla | venue_collected), status, source, fulfilment,
-- save_on_order_only (the lines carry no saving), use_channel (online | staff), key, user, table.
CREATE FUNCTION public.t50_order(p_key text, p_lines jsonb, p_opts jsonb DEFAULT '{}'::jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE
  v_order uuid := gen_random_uuid();
  v_session uuid := gen_random_uuid();
  v_brand uuid;
  v_venue uuid;
  v_cur text;
  v_prov text;
  v_path text := COALESCE(p_opts->>'path', 'mingla');
  v_status text := COALESCE(p_opts->>'status', 'pending');
  v_source text := COALESCE(p_opts->>'source', 'guest_page');
  v_channel text := COALESCE(p_opts->>'use_channel', 'online');
  v_bps integer := COALESCE((p_opts->>'sc_bps')::integer, 0);
  v_tip integer := COALESCE((p_opts->>'tip')::integer, 0);
  v_take integer;
  v_list bigint := 0;
  v_disc bigint := 0;
  v_sc integer;
  v_fee integer;
  v_snap jsonb := '[]'::jsonb;
  v_price integer;
  v_name text;
  v_code text := lpad((100 + nextval('public.t50_code') % 900)::text, 3, '0');
  n integer := 0;
  r jsonb;
  u record;
BEGIN
  SELECT m.brand_id, m.venue_id INTO v_brand, v_venue
  FROM public.menu_items i JOIN public.menus m ON m.id = i.menu_id WHERE i.id = public.t50_id(p_lines->0->>'item');
  SELECT b.default_currency, b.payment_provider INTO v_cur, v_prov FROM public.brands b WHERE b.id = v_brand;
  FOR r IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    n := n + 1;
    SELECT price_cents INTO v_price FROM public.menu_items WHERE id = public.t50_id(r->>'item');
    v_list := v_list + v_price::bigint * (r->>'qty')::integer;
    v_disc := v_disc + COALESCE((r->>'save')::integer, 0);
    IF r ? 'discount' THEN
      v_snap := v_snap || jsonb_build_array(jsonb_build_object('lineRef', lpad(n::text, 3, '0'), 'applied',
        jsonb_build_array(jsonb_build_object('discountId', public.t50_id(r->>'discount'),
          'kind', (SELECT d.kind FROM public.brand_discounts d WHERE d.id = public.t50_id(r->>'discount')),
          'code', (SELECT d.code FROM public.brand_discounts d WHERE d.id = public.t50_id(r->>'discount')),
          'name', (SELECT d.name FROM public.brand_discounts d WHERE d.id = public.t50_id(r->>'discount')),
          'valueType', 'percent', 'valueBps', 1000, 'valueMinor', NULL,
          'units', COALESCE((r->>'units')::integer, (r->>'qty')::integer),
          'lineMinor', (r->>'save')::integer, 'seq', 1))));
    END IF;
  END LOOP;
  v_sc := round((v_list - v_disc)::numeric * v_bps / 10000);
  v_take := CASE WHEN v_path = 'mingla' THEN 150 ELSE 0 END;
  v_fee := round((v_list - v_disc + v_sc)::numeric * v_take / 10000);
  -- The uses the edge function writes before the order.
  FOR u IN SELECT public.t50_id(x->>'discount') d, sum(COALESCE((x->>'units')::integer, (x->>'qty')::integer)) units,
             sum((x->>'save')::integer) save
           FROM jsonb_array_elements(p_lines) x WHERE x ? 'discount' GROUP BY 1 LOOP
    INSERT INTO public.discount_uses (discount_id, brand_id, checkout_kind, checkout_ref_id, buyer_email_norm,
      status, consumed_at, units, amount_minor, expires_at, channel)
    VALUES (u.d, v_brand, 'venue_order', v_order, CASE WHEN v_channel = 'online' THEN 'ada@example.com' END,
      CASE WHEN v_channel = 'staff' THEN 'consumed' ELSE 'reserved' END,
      CASE WHEN v_channel = 'staff' THEN now() END, u.units, u.save, now() + interval '1 hour', v_channel);
  END LOOP;
  INSERT INTO public.venue_order_sessions (id, brand_id, venue_id, currency) VALUES (v_session, v_brand, v_venue, v_cur);
  INSERT INTO public.venue_orders (id, session_id, brand_id, venue_id, source, taken_by_user_id, buyer_name, buyer_email,
    buyer_phone_e164, buyer_user_id, money_path, currency, subtotal_cents, list_subtotal_cents, discount_cents,
    service_charge_bps, service_charge_cents, tip_cents, effective_take_rate_bps, service_fee_bps, mingla_fee_cents,
    platform_service_fee_cents, pass_mingla_fee, pass_service_fee, pass_tax, buyer_subtotal_cents, tax_amount_cents,
    total_cents, provider, payment_status, fulfillment_status, confirmed_at, paystack_reference, pickup_code,
    idempotency_key, metadata, discount_snapshot)
  VALUES (v_order, v_session, v_brand, v_venue, v_source,
    CASE WHEN v_source = 'staff' THEN public.t50_id('owner') END, 'Ada',
    COALESCE(p_opts->>'email', 'ada@example.com'), '+15550001111',
    (p_opts->>'user')::uuid, v_path, v_cur, v_list - v_disc, v_list, v_disc, v_bps, v_sc, v_tip, v_take, 0, v_fee, 0,
    false, false, false, v_list - v_disc + v_sc, 0, v_list - v_disc + v_sc + v_tip,
    CASE WHEN v_path = 'mingla' THEN v_prov END, v_status, COALESCE(p_opts->>'fulfilment', 'placed'),
    CASE WHEN v_status = 'paid' THEN now() END,
    CASE WHEN v_path = 'mingla' AND v_prov = 'paystack' THEN 't5022-ref-' || v_order END, v_code,
    't5022:' || p_key, '{}'::jsonb,
    CASE WHEN jsonb_array_length(v_snap) > 0 THEN jsonb_build_object('currency', v_cur, 'lines', v_snap) END);
  n := 0;
  FOR r IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    n := n + 1;
    SELECT price_cents, name INTO v_price, v_name FROM public.menu_items WHERE id = public.t50_id(r->>'item');
    INSERT INTO public.venue_order_items (venue_order_id, menu_item_id, line_no, item_name_at_order, unit_price_cents,
      currency, quantity, modifiers_total_cents, line_total_cents, discount_cents)
    VALUES (v_order, public.t50_id(r->>'item'), n, v_name, v_price, v_cur, (r->>'qty')::integer, 0,
      v_price * (r->>'qty')::integer,
      CASE WHEN COALESCE((p_opts->>'save_on_order_only')::boolean, false) THEN 0 ELSE COALESCE((r->>'save')::integer, 0) END);
  END LOOP;
  INSERT INTO t50_ids VALUES (p_key, v_order) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
  RETURN v_order;
END $f$;
CREATE FUNCTION public.t50_pay(p_order uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $f$
  SELECT public.pg_venue_order_finalize_payment(o.id, o.provider, o.total_cents, o.currency,
    CASE WHEN o.provider = 'paystack' THEN o.paystack_reference ELSE 'pi_t5022_' || o.id END, NULL, NULL, NULL)
  FROM public.venue_orders o WHERE o.id = p_order $f$;
CREATE FUNCTION public.t50_line(p_order uuid, p_no integer) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM public.venue_order_items WHERE venue_order_id = p_order AND line_no = p_no $f$;
-- The kitchen finds a paid line cannot be made.
CREATE FUNCTION public.t50_out(p_order uuid, p_no integer) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.venue_order_items SET sold_out_at = now() WHERE venue_order_id = p_order AND line_no = p_no $f$;
CREATE FUNCTION public.t50_resolve(p_order uuid, p_no integer, p_swap text, p_key text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_4490_order_sold_out_resolve(p_order, ARRAY[public.t50_line(p_order, p_no)],
    CASE WHEN p_swap IS NULL THEN 'refund' ELSE 'swap' END, public.t50_id(p_swap), public.t50_id('owner'), NULL,
    't5022-' || p_key) $f$;
-- The provider settles a refund (the subject write of
-- issue_1930_record_source_refund_provider_event_base).
CREATE FUNCTION public.t50_settle(p_refund uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v public.source_refunds%ROWTYPE;
BEGIN
  UPDATE public.source_refunds SET buyer_state = 'processed', buyer_refund_processed_cents = buyer_refund_requested_cents,
    fee_state = CASE WHEN fee_state = 'not_required' THEN fee_state ELSE 'processed' END,
    fee_reversal_processed_cents = fee_reversal_required_cents, processed_at = now()
  WHERE id = p_refund RETURNING * INTO v;
  UPDATE public.venue_orders
  SET refunded_amount_cents = LEAST(total_cents, refunded_amount_cents + v.buyer_refund_requested_cents),
      payment_status = CASE WHEN refunded_amount_cents + v.buyer_refund_requested_cents >= total_cents
                            THEN 'refunded' ELSE 'partial_refund' END
  WHERE id = v.subject_id;
END $f$;
INSERT INTO public.menu_modifier_groups (menu_item_id, brand_id, name, selection_mode)
SELECT id, brand_id, 'Size', 'single' FROM public.menu_items WHERE brand_id IN (public.t50_id('brand'), public.t50_id('brand2'));
INSERT INTO public.menu_modifiers (group_id, brand_id, name, currency)
SELECT g.id, g.brand_id, 'Large', i.currency FROM public.menu_modifier_groups g JOIN public.menu_items i ON i.id = g.menu_item_id
WHERE g.brand_id IN (public.t50_id('brand'), public.t50_id('brand2'));
-- One round as the edge functions send it (issue_5022_add_round): p_qty of one
-- item with one choice, on the sitting p_session. p_more overrides columns.
-- plpgsql, so it is looked up when a suite calls it: the suites for the first
-- migrations load this file before the one that creates it.
CREATE FUNCTION public.t50_add(p_id uuid, p_session uuid, p_item uuid, p_qty integer, p_more jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
BEGIN
  RETURN (SELECT public.issue_5022_add_round(jsonb_build_object('id', p_id, 'session_id', p_session, 'brand_id', m.brand_id, 'venue_id', m.venue_id,
      'source', 'staff', 'taken_by_user_id', b.account_id, 'buyer_name', 'Ada', 'pickup_code', lpad((100 + nextval('public.t50_code') % 900)::text, 3, '0'),
      'money_path', 'venue_collected', 'currency', i.currency, 'subtotal_cents', i.price_cents * p_qty, 'list_subtotal_cents', i.price_cents * p_qty,
      'discount_cents', 0, 'service_charge_bps', 0, 'service_charge_cents', 0, 'tip_cents', 0, 'effective_take_rate_bps', 0, 'service_fee_bps', 0,
      'mingla_fee_cents', 0, 'platform_service_fee_cents', 0, 'pass_mingla_fee', false, 'pass_service_fee', false, 'pass_tax', false,
      'buyer_subtotal_cents', i.price_cents * p_qty, 'tax_amount_cents', 0, 'total_cents', i.price_cents * p_qty, 'payment_status', 'pending',
      'idempotency_key', 't5022-add:' || p_id, 'metadata', '{"unsettled_staff_order":true}'::jsonb) || p_more,
    jsonb_build_array(jsonb_build_object('menu_item_id', i.id, 'line_no', 1, 'item_name_at_order', i.name, 'unit_price_cents', i.price_cents,
      'currency', i.currency, 'quantity', p_qty, 'modifiers_total_cents', 0, 'line_total_cents', i.price_cents * p_qty, 'discount_cents', 0,
      'notes', 'no ice', 'modifiers', jsonb_build_array(jsonb_build_object('menu_modifier_id',
        (SELECT x.id FROM public.menu_modifiers x JOIN public.menu_modifier_groups g ON g.id = x.group_id WHERE g.menu_item_id = i.id), 'group_name_at_order', 'Size',
        'modifier_name_at_order', 'Large', 'price_delta_cents', 0, 'currency', i.currency)))))
  FROM public.menu_items i JOIN public.menus m ON m.id = i.menu_id JOIN public.brands b ON b.id = m.brand_id
  WHERE i.id = p_item);
END $f$;
