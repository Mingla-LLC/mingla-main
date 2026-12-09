-- issue #4830 slice 2, pass 1c: the four review gaps. Dark behind the
-- feature_flags row buy_x_get_y_enabled (false); with it off every door
-- quote, door sale and Tap to Pay record prices exactly as the online engine
-- does with no offer (sale price and automatic discounts still apply, as they
-- do online).
--   1. The door prices through the online engine: issue_4830_door_price runs
--      issue_3872_discount_candidates + issue_3872_discount_apply with the
--      offer's combine switches (excludeKinds), the same as the quote. Used by
--      issue_4271_door_quote_lines (pay code, Tap to Pay; fees on the net),
--      biz_door_sale_record (cash, card reader, manual) and the new read
--      biz_door_sale_quote (the Host's cash total, server-owned). Tap to Pay
--      records what its intent priced. Applied discounts land in
--      order_discount_lines like online. A discount with a use limit is not
--      applied at the door: the door holds no reservation to keep a limit true.
--   2. Tap to Pay checks the offer when the intent is made, before any charge:
--      issue_4830_door_tap_hold locks ticket types then offers (by id),
--      recomputes the free tickets, refuses offer_free_no_room under block, and
--      holds them (door_tap_intents.free_held_at, 15 minutes). The offer cap
--      counts held intents. biz_door_tap_record releases its own hold and
--      re-checks; a shortfall then only comes from a true intent->capture race.
--   3. pg_public_event_tier_pricing carries the display-only `offer` (the one
--      read for event tiers on Explorer, buyer web and Host previews).
-- Re-emitted from their s2b bodies behind md5 drift guards; signatures and
-- grants unchanged except pg_public_event_tier_pricing (gains `offer jsonb`).

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_4271_door_quote_lines(uuid,uuid,jsonb)','d6d77b68cfb8cf6c08dcb4a37ed92c3b'),
    ('public.biz_door_sale_record(uuid,uuid,jsonb,text,text,text,text,text,uuid)','f15ca046d2a8258757a17cf260590ed2'),
    ('public.biz_door_tap_record(text,text,integer,text,text)','d20ceafa2f421b288237c599dbaef6b4'),
    ('public.issue_4830_free_units(uuid,integer,jsonb,timestamp with time zone,boolean,jsonb)','c8e4972daf09d2a3a91c98a1cfff652b'),
    ('public.issue_4830_offer_free_used(uuid,uuid)','c88b29dab8e92683d36837d7d654b669'),
    ('public.pg_public_event_tier_pricing(uuid)','193d50b3e30cf13285f9941a224605b1')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #4830 pass 1c drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- A Tap to Pay intent's free tickets are held from intent to capture.
ALTER TABLE public.door_tap_intents ADD COLUMN IF NOT EXISTS free_held_at timestamptz;
COMMENT ON COLUMN public.door_tap_intents.free_held_at IS
  'Issue #4830: when issue_4830_door_tap_hold last held this intent''s free tickets (lines[].freeQuantity) against the offer cap. Counted for 15 minutes while the intent is created and unrecorded; biz_door_tap_record releases it.';

-- Free tickets held by Tap to Pay intents (made, not yet recorded or cancelled).
CREATE OR REPLACE FUNCTION public.issue_4830_door_tap_held(p_discount_id uuid)
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(sum(COALESCE((l->>'freeQuantity')::integer, 0)), 0)::integer
    FROM public.door_tap_intents i
    CROSS JOIN LATERAL jsonb_array_elements(i.lines) l
   WHERE i.status = 'created' AND i.order_id IS NULL
     AND i.free_held_at IS NOT NULL AND i.free_held_at > now() - interval '15 minutes'
     AND l->>'offerDiscountId' = p_discount_id::text;
$function$;

-- Free units an offer has issued (valid, used, transferred) plus live holds
-- (checkout sessions and, pass 1c, Tap to Pay intents).
CREATE OR REPLACE FUNCTION public.issue_4830_offer_free_used(p_discount_id uuid, p_exclude_session_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT (SELECT count(*)::integer
            FROM public.tickets tk
            JOIN public.order_line_items l ON l.id = tk.order_line_item_id
           WHERE l.offer_discount_id = p_discount_id
             AND tk.status IN ('valid','used','transferred'))
       + COALESCE((SELECT SUM(i.quantity)::integer
            FROM public.ticket_checkout_session_items i
            JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
           WHERE i.offer_discount_id = p_discount_id
             AND s.expires_at > now() AND s.order_id IS NULL AND s.revoked_at IS NULL
             AND s.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect')
             AND (p_exclude_session_id IS NULL OR s.id <> p_exclude_session_id)), 0)
       + public.issue_4830_door_tap_held(p_discount_id);
$function$;

-- MINGLA-INVARIANT: I-DOOR-PRICES-LIKE-ONLINE | issue #4830 | A door quote, door sale and Tap to Pay intent price each ticket through issue_3872_discount_candidates + issue_3872_discount_apply with the offer's combine switches, exactly as issue_3872_ticket_quote does; gate: issue_4830_door_pricing_tap.implementor.pg17.test.sql P1-P4.
-- p_lines: [{ticketTypeId, quantity, ...}] already validated by the caller
-- (tier on the event, sellable at the door). Extra keys on a line are kept.
CREATE OR REPLACE FUNCTION public.issue_4830_door_price(p_event_id uuid, p_lines jsonb, p_buyer jsonb, p_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event record;
  v_engine jsonb;
  v_cand jsonb;
  v_quote jsonb;
  v_currency text;
  v_lines jsonb;
BEGIN
  SELECT e.id, e.brand_id, e.event_type, e.timezone, e.discounts_allowed INTO v_event
    FROM public.events e WHERE e.id = p_event_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'lineRef', tt.id::text, 'itemKind', 'ticket_type', 'itemId', tt.id,
      'listingId', p_event_id, 'listingKind', v_event.event_type,
      'listUnitMinor', GREATEST(COALESCE(tt.price_cents, 0), 0),
      'qty', (l->>'quantity')::integer, 'valueScale', 1, 'countScale', 1,
      'allowed', COALESCE(v_event.discounts_allowed, true) AND COALESCE(tt.discounts_allowed, true)
                 AND COALESCE(tt.price_cents, 0) > 0 AND NOT COALESCE(tt.is_free, false),
      'tz', COALESCE(v_event.timezone, 'UTC'),
      'excludeKinds', public.issue_4830_line_exclusions(tt.id, p_at)) ORDER BY ord), '[]'::jsonb),
         min(upper(btrim(tt.currency::text)))
    INTO v_engine, v_currency
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY a(l, ord)
    JOIN public.ticket_types tt ON tt.id = (l->>'ticketTypeId')::uuid AND tt.event_id = p_event_id;
  IF jsonb_array_length(v_engine) <> jsonb_array_length(p_lines) THEN
    RAISE EXCEPTION 'invalid_lines' USING ERRCODE = '22023';
  END IF;
  v_cand := public.issue_3872_discount_candidates(v_event.brand_id, v_engine, NULL,
    COALESCE(p_buyer, '{}'::jsonb), p_at);
  v_quote := public.issue_3872_discount_apply(jsonb_build_object(
    'currency', v_currency, 'at', p_at, 'queued', false, 'lines', v_engine,
    'automatics', (SELECT COALESCE(jsonb_agg(x), '[]'::jsonb)
                     FROM jsonb_array_elements(COALESCE(v_cand->'automatics', '[]'::jsonb)) x
                    WHERE NOT COALESCE((x->>'limited')::boolean, false)),
    'code', NULL, 'codeLookup', 'none'));
  SELECT COALESCE(jsonb_agg(l || jsonb_build_object(
      'unitCents', (q->>'netUnitMinor')::integer,
      'listUnitCents', (q->>'listUnitMinor')::integer,
      'lineNetCents', (q->>'lineNetMinor')::integer,
      'discountCents', (q->>'lineDiscountMinor')::integer,
      'discounts', COALESCE(q->'applied', '[]'::jsonb)) ORDER BY ord), '[]'::jsonb)
    INTO v_lines
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY a(l, ord)
    JOIN jsonb_array_elements(v_quote->'lines') q ON q->>'lineRef' = l->>'ticketTypeId';
  RETURN jsonb_build_object(
    'currency', v_currency, 'lines', v_lines,
    'listSubtotalCents', (v_quote->>'listSubtotalMinor')::bigint,
    'discountCents', (v_quote->>'discountMinor')::bigint,
    'subtotalCents', (v_quote->>'netSubtotalMinor')::bigint,
    'discounts', COALESCE(v_quote->'applied', '[]'::jsonb));
END;
$function$;

-- The audit rows the online finalize writes, for a door line.
CREATE OR REPLACE FUNCTION public.issue_4830_door_discount_lines(p_order_id uuid, p_line_id uuid, p_brand_id uuid, p_currency text, p_applied jsonb)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  INSERT INTO public.order_discount_lines(
    order_kind, order_id, line_ref, discount_id, brand_id, kind, code_snapshot,
    name_snapshot, value_type, value_bps, value_minor, units, amount_minor,
    applied_seq, currency)
  SELECT 'ticket', p_order_id, p_line_id::text, (a->>'discountId')::uuid, p_brand_id,
    a->>'kind', NULLIF(a->>'code', ''), a->>'name', a->>'valueType',
    NULLIF(a->>'valueBps', '')::integer, NULLIF(a->>'valueMinor', '')::integer,
    (a->>'units')::integer, (a->>'lineMinor')::integer, (a->>'seq')::smallint, btrim(p_currency)
    FROM jsonb_array_elements(COALESCE(p_applied, '[]'::jsonb)) a
   WHERE (a->>'lineMinor')::integer > 0 AND (a->>'units')::integer > 0
  ON CONFLICT DO NOTHING;
$function$;

-- MINGLA-INVARIANT: I-TAP-FREE-CHECKED-BEFORE-CHARGE | issue #4830 | A Tap to Pay intent's free tickets are computed under the offer lock and held before the PaymentIntent exists; block refuses offer_free_no_room with nothing charged; biz_door_tap_record records free_shortfall only for capacity or cap taken between intent and capture; gate: issue_4830_door_pricing_tap.implementor.pg17.test.sql P5-P8.
-- Called by door-tap-intent after the intent row is written and before the
-- PaymentIntent is created. Returns the intent's lines with the held counts.
CREATE OR REPLACE FUNCTION public.issue_4830_door_tap_hold(p_intent_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_intent public.door_tap_intents%ROWTYPE;
  v_tier public.ticket_types%ROWTYPE;
  v_line jsonb;
  v_fu jsonb;
  v_out jsonb := '[]'::jsonb;
  v_now timestamptz := now();
  v_any boolean := false;
BEGIN
  SELECT * INTO v_intent FROM public.door_tap_intents WHERE id = p_intent_id FOR UPDATE;
  IF NOT FOUND OR v_intent.event_id IS NULL THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;
  -- After the charge starts the hold is never changed here.
  IF v_intent.stripe_payment_intent_id IS NOT NULL THEN
    RETURN jsonb_build_object('lines', v_intent.lines, 'held', v_intent.free_held_at IS NOT NULL);
  END IF;
  IF v_intent.status <> 'created' OR v_intent.order_id IS NOT NULL THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;
  -- C-4 lock order: ticket types first, then offers, each by id.
  PERFORM 1 FROM public.ticket_types tt
   WHERE tt.id IN (SELECT (l->>'ticketTypeId')::uuid FROM jsonb_array_elements(v_intent.lines) l)
   ORDER BY tt.id FOR UPDATE;
  PERFORM 1 FROM public.brand_discounts d
    JOIN public.brand_discount_targets t ON t.discount_id = d.id
   WHERE d.kind = 'buy_x_get_y' AND t.target_kind = 'ticket_type' AND t.orphaned_at IS NULL
     AND t.target_id IN (SELECT (l->>'ticketTypeId')::uuid FROM jsonb_array_elements(v_intent.lines) l)
   ORDER BY d.id FOR UPDATE OF d;
  -- Recount without this intent's own earlier hold.
  UPDATE public.door_tap_intents SET free_held_at = NULL WHERE id = v_intent.id;
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_intent.lines) LOOP
    SELECT * INTO v_tier FROM public.ticket_types WHERE id = (v_line->>'ticketTypeId')::uuid;
    v_fu := public.issue_4830_free_units(v_tier.id, (v_line->>'quantity')::integer,
      jsonb_build_object('phone', v_intent.buyer_phone_e164), v_now, true,
      public.issue_4830_door_ctx(v_tier, v_intent.event_date_id, (v_line->>'quantity')::integer));
    IF COALESCE((v_fu->>'blocked')::boolean, false) THEN
      RAISE EXCEPTION 'offer_free_no_room' USING ERRCODE = 'P0001';
    END IF;
    v_line := v_line - 'freeQuantity' - 'offerDiscountId' - 'free';
    IF v_fu->>'discountId' IS NOT NULL THEN
      v_line := v_line || jsonb_build_object(
        'freeQuantity', (v_fu->>'freeQty')::integer,
        'offerDiscountId', v_fu->'discountId',
        'free', public.issue_4830_quote_free(v_fu));
      v_any := v_any OR (v_fu->>'freeQty')::integer > 0;
    END IF;
    v_out := v_out || jsonb_build_array(v_line);
  END LOOP;
  UPDATE public.door_tap_intents
     SET lines = v_out, free_held_at = CASE WHEN v_any THEN v_now END, updated_at = v_now
   WHERE id = v_intent.id;
  RETURN jsonb_build_object('lines', v_out, 'held', v_any);
END;
$function$;

-- The Host's cash / card reader / manual total, from the server (the same
-- engine biz_door_sale_record charges with). Nothing is written or locked.
CREATE OR REPLACE FUNCTION public.biz_door_sale_quote(p_event_id uuid, p_event_date_id uuid, p_lines jsonb, p_buyer_email text DEFAULT NULL, p_buyer_phone_e164 text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := now();
  v_line jsonb;
  v_tier public.ticket_types%ROWTYPE;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_id uuid;
  v_qty integer;
  v_norm jsonb := '[]'::jsonb;
  v_price jsonb;
  v_fu jsonb;
  v_out jsonb := '[]'::jsonb;
  v_email text := NULLIF(lower(btrim(COALESCE(p_buyer_email, ''))), '');
  v_phone text := NULLIF(btrim(COALESCE(p_buyer_phone_e164, '')), '');
BEGIN
  IF NOT public.issue_4271_can_take_door_payment(p_event_id, auth.uid()) THEN
    RAISE EXCEPTION 'door_access_denied' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event_id AND e.deleted_at IS NULL
                   AND e.status IN ('scheduled','live')) THEN
    RAISE EXCEPTION 'door_event_unavailable' USING ERRCODE = '22023';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
     OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'door_lines_invalid' USING ERRCODE = '22023';
  END IF;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    BEGIN
      v_id := COALESCE(v_line->>'ticketTypeId', v_line->>'ticket_type_id')::uuid;
      v_qty := (v_line->>'quantity')::integer;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'door_lines_invalid' USING ERRCODE = '22023';
    END;
    IF v_id IS NULL OR v_id = ANY(v_seen) OR v_qty IS NULL OR v_qty NOT BETWEEN 1 AND 99 THEN
      RAISE EXCEPTION 'door_lines_invalid' USING ERRCODE = '22023';
    END IF;
    v_seen := array_append(v_seen, v_id);
    SELECT * INTO v_tier FROM public.ticket_types tt
     WHERE tt.id = v_id AND tt.event_id = p_event_id AND tt.deleted_at IS NULL
       AND tt.is_disabled = false AND tt.is_hidden = false AND tt.available_in_person = true;
    IF NOT FOUND
       OR (v_tier.sale_start_at IS NOT NULL AND v_tier.sale_start_at > v_now)
       OR (v_tier.sale_end_at IS NOT NULL AND v_tier.sale_end_at <= v_now) THEN
      RAISE EXCEPTION 'door_ticket_type_unavailable' USING ERRCODE = '22023';
    END IF;
    v_norm := v_norm || jsonb_build_array(jsonb_build_object(
      'ticketTypeId', v_id, 'name', v_tier.name, 'quantity', v_qty));
  END LOOP;
  v_price := public.issue_4830_door_price(p_event_id, v_norm,
    jsonb_build_object('email', v_email, 'phone', v_phone), v_now);
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_price->'lines') LOOP
    SELECT * INTO v_tier FROM public.ticket_types WHERE id = (v_line->>'ticketTypeId')::uuid;
    v_fu := public.issue_4830_free_units(v_tier.id, (v_line->>'quantity')::integer,
      jsonb_build_object('email', v_email, 'phone', v_phone), v_now, false,
      public.issue_4830_door_ctx(v_tier, p_event_date_id, (v_line->>'quantity')::integer));
    v_out := v_out || jsonb_build_array(v_line || CASE WHEN v_fu->>'discountId' IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('freeQuantity', (v_fu->>'freeQty')::integer,
                              'free', public.issue_4830_quote_free(v_fu)) END);
  END LOOP;
  RETURN jsonb_build_object(
    'currency', v_price->>'currency', 'lines', v_out,
    'listSubtotalCents', (v_price->>'listSubtotalCents')::bigint,
    'discountCents', (v_price->>'discountCents')::bigint,
    'subtotalCents', (v_price->>'subtotalCents')::bigint,
    'totalCents', (v_price->>'subtotalCents')::bigint);
END;
$function$;


-- free_units: the offer cap also counts free tickets held by Tap to Pay intents.
CREATE OR REPLACE FUNCTION public.issue_4830_free_units(p_ticket_type_id uuid, p_paid_qty integer, p_buyer jsonb, p_at timestamp with time zone, p_lock boolean, p_ctx jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tt public.ticket_types%ROWTYPE;
  v_brand uuid;
  v_d public.brand_discounts%ROWTYPE;
  v_email text := NULLIF(lower(btrim(COALESCE(p_buyer->>'email',''))),'');
  v_phone text := NULLIF(btrim(COALESCE(p_buyer->>'phone','')),'');
  v_user uuid := NULLIF(p_buyer->>'userId','')::uuid;
  v_paid integer := GREATEST(COALESCE(p_paid_qty,0),0);
  v_earned integer;
  v_free integer;
  v_reason text := 'none';
  v_cut_hard boolean := false;
  v_buyer_used integer := 0;
  v_buyer_left integer;
  v_offer_used integer := 0;
  v_offer_left integer;
  v_room integer;
  v_blocked boolean := false;
  v_add integer;
  v_next_earned integer;
  v_next_free integer;
  -- #4830 review fix 1: the line's dates (dayQty) and per-ticket units.
  v_day jsonb := CASE WHEN jsonb_typeof(p_ctx->'dayQty')='object' AND p_ctx->'dayQty'<>'{}'::jsonb
    THEN p_ctx->'dayQty' END;
  v_day_each boolean := COALESCE(p_ctx->>'dayMode','all')='each';
  v_mult integer := GREATEST(COALESCE(NULLIF(p_ctx->>'unitMult','')::integer,1),1);
  v_none jsonb := jsonb_build_object('freeQty',0,'earnedQty',0,'discountId',NULL,
    'reason','none','blocked',false,'addForNext',0,'nextFreeQty',0);
BEGIN
  SELECT * INTO v_tt FROM public.ticket_types WHERE id = p_ticket_type_id AND deleted_at IS NULL;
  IF v_tt.id IS NULL OR COALESCE(v_tt.price_cents,0) <= 0 OR COALESCE(v_tt.is_free,false) THEN
    RETURN v_none;
  END IF;
  SELECT e.brand_id INTO v_brand FROM public.events e WHERE e.id = v_tt.event_id;
  IF NOT COALESCE((SELECT f.is_enabled FROM public.feature_flags f
                    WHERE f.flag_key = 'buy_x_get_y_enabled'), false)
     OR NOT public.issue_3872_discounts_on(v_brand) THEN
    RETURN v_none;
  END IF;

  IF p_lock THEN
    SELECT d.* INTO v_d
      FROM public.brand_discounts d
      JOIN public.brand_discount_targets t ON t.discount_id = d.id
     WHERE d.brand_id = v_brand AND d.kind = 'buy_x_get_y' AND d.status = 'active'
       AND d.deleted_at IS NULL AND d.starts_at <= p_at
       AND (d.ends_at IS NULL OR d.ends_at > p_at)
       AND t.target_kind = 'ticket_type' AND t.target_id = p_ticket_type_id
       AND t.orphaned_at IS NULL
     ORDER BY d.id
     LIMIT 1
     FOR UPDATE OF d;
  ELSE
    SELECT d.* INTO v_d
      FROM public.brand_discounts d
      JOIN public.brand_discount_targets t ON t.discount_id = d.id
     WHERE d.brand_id = v_brand AND d.kind = 'buy_x_get_y' AND d.status = 'active'
       AND d.deleted_at IS NULL AND d.starts_at <= p_at
       AND (d.ends_at IS NULL OR d.ends_at > p_at)
       AND t.target_kind = 'ticket_type' AND t.target_id = p_ticket_type_id
       AND t.orphaned_at IS NULL
     ORDER BY d.id
     LIMIT 1;
  END IF;
  IF v_d.id IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.brand_discounts d
      JOIN public.brand_discount_targets t ON t.discount_id = d.id
       WHERE d.brand_id = v_brand AND d.kind = 'buy_x_get_y' AND d.deleted_at IS NULL
         AND t.target_kind = 'ticket_type' AND t.target_id = p_ticket_type_id
         AND (d.status = 'ended' OR (d.ends_at IS NOT NULL AND d.ends_at <= p_at))
    ) THEN
      RETURN v_none || jsonb_build_object('reason','ended');
    END IF;
    RETURN v_none;
  END IF;

  v_earned := (v_paid / v_d.buy_qty) * v_d.get_qty;
  v_free := v_earned;
  IF v_earned = 0 THEN v_reason := 'not_enough_paid'; END IF;

  -- Per-buyer cap (never blocks).
  IF v_d.max_free_per_buyer IS NOT NULL THEN
    SELECT count(*)::integer INTO v_buyer_used
      FROM public.tickets tk
      JOIN public.order_line_items l ON l.id = tk.order_line_item_id
      JOIN public.orders o ON o.id = l.order_id
     WHERE l.offer_discount_id = v_d.id
       AND tk.status IN ('valid','used','transferred')
       AND ((v_user IS NOT NULL AND o.buyer_user_id = v_user)
         OR (v_email IS NOT NULL AND lower(o.buyer_email) = v_email)
         OR (v_phone IS NOT NULL AND o.buyer_phone_e164 = v_phone));
    v_buyer_used := v_buyer_used + COALESCE((
      SELECT SUM(i.quantity)::integer
        FROM public.ticket_checkout_session_items i
        JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
       WHERE i.offer_discount_id = v_d.id
         AND s.expires_at > now() AND s.order_id IS NULL AND s.revoked_at IS NULL
         AND s.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect')
         AND ((v_user IS NOT NULL AND s.buyer_user_id = v_user)
           OR (v_email IS NOT NULL AND lower(s.buyer_email) = v_email)
           OR (v_phone IS NOT NULL AND s.buyer_phone_e164 = v_phone))),0);
    v_buyer_left := GREATEST(v_d.max_free_per_buyer - v_buyer_used, 0);
    IF v_free > v_buyer_left THEN v_free := v_buyer_left; v_reason := 'buyer_cap'; END IF;
  END IF;

  -- Offer total cap (issued + held), both modes.
  IF v_d.free_total_cap IS NOT NULL THEN
    SELECT count(*)::integer INTO v_offer_used
      FROM public.tickets tk
      JOIN public.order_line_items l ON l.id = tk.order_line_item_id
     WHERE l.offer_discount_id = v_d.id AND tk.status IN ('valid','used','transferred');
    v_offer_used := v_offer_used + COALESCE((
      SELECT SUM(i.quantity)::integer
        FROM public.ticket_checkout_session_items i
        JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
       WHERE i.offer_discount_id = v_d.id
         AND s.expires_at > now() AND s.order_id IS NULL AND s.revoked_at IS NULL
         AND s.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect')),0)
      -- #4830 pass 1c gap 2: free tickets held by a Tap to Pay intent before its charge.
      + public.issue_4830_door_tap_held(v_d.id);
    v_offer_left := GREATEST(v_d.free_total_cap - v_offer_used, 0);
    IF v_free > v_offer_left THEN v_free := v_offer_left; v_reason := 'offer_cap'; v_cut_hard := true; END IF;
  END IF;

  -- Mode C: free tickets need room after the paid ones.
  IF v_d.free_counts_toward_capacity AND NOT COALESCE(v_tt.is_unlimited,false)
     AND v_tt.quantity_total IS NOT NULL THEN
    IF v_day IS NOT NULL THEN
      -- #4830 review fix 1: counted mode on a dated ticket checks every date
      -- the line touches, never the best date's remaining. A line that picks
      -- dates one by one (dayMode each) can place each free ticket on any of
      -- its dates; a line whose tickets admit all its dates needs room on each.
      IF v_day_each THEN
        SELECT COALESCE(sum(GREATEST(v_tt.quantity_total
                 - public.issue_3313_ticket_type_occurrence_taken(v_tt.id, k::uuid)
                 - COALESCE((v_day->>k)::integer,0), 0)),0)::integer
          INTO v_room FROM jsonb_object_keys(v_day) k WHERE COALESCE((v_day->>k)::integer,0) > 0;
      ELSE
        SELECT min(v_tt.quantity_total
                 - public.issue_3313_ticket_type_occurrence_taken(v_tt.id, k::uuid)
                 - COALESCE((v_day->>k)::integer,0))::integer
          INTO v_room FROM jsonb_object_keys(v_day) k;
      END IF;
    ELSIF v_tt.valid_occurrence_keys IS NOT NULL THEN
      v_room := COALESCE(public.issue_3281_listed_remaining(v_tt.id), 0) - v_paid * v_mult;
    ELSE
      v_room := (v_tt.quantity_total - public.issue_2491_derived_sold(v_tt.id)
                - public.issue_2491_derived_held(v_tt.id) - v_paid * v_mult) / v_mult;
    END IF;
    v_room := GREATEST(COALESCE(v_room, 0), 0);
    IF v_free > v_room THEN v_free := v_room; v_reason := 'capacity'; v_cut_hard := true; END IF;
  END IF;

  IF v_cut_hard AND v_free < v_earned AND v_d.near_full_behaviour = 'block' THEN
    v_blocked := true;
    v_free := 0;
  END IF;

  -- The add-more hint: how many more paid tickets earn the next free ones.
  v_add := v_d.buy_qty - (v_paid % v_d.buy_qty);
  v_next_earned := ((v_paid + v_add) / v_d.buy_qty) * v_d.get_qty;
  v_next_free := v_next_earned;
  IF v_buyer_left IS NOT NULL THEN v_next_free := LEAST(v_next_free, v_buyer_left); END IF;
  IF v_offer_left IS NOT NULL THEN v_next_free := LEAST(v_next_free, v_offer_left); END IF;
  IF v_room IS NOT NULL THEN v_next_free := LEAST(v_next_free, GREATEST(v_room - v_add, 0)); END IF;
  v_next_free := GREATEST(v_next_free - v_free, 0);
  IF v_blocked THEN v_next_free := 0; END IF;

  RETURN jsonb_build_object(
    'freeQty', v_free, 'earnedQty', v_earned, 'discountId', v_d.id, 'name', v_d.name,
    'buy', v_d.buy_qty, 'get', v_d.get_qty,
    'addForNext', CASE WHEN v_next_free > 0 THEN v_add ELSE 0 END,
    'nextFreeQty', v_next_free,
    'freeLeftForBuyer', v_buyer_left, 'freeLeftOnOffer', v_offer_left,
    'outsideCapacity', NOT v_d.free_counts_toward_capacity,
    'blocked', v_blocked, 'reason', v_reason,
    'maxFreePerBuyer', v_d.max_free_per_buyer, 'endsAt', v_d.ends_at);
END;
$function$;

-- Door quote (pay code, Tap to Pay): net of the engine's discounts.
CREATE OR REPLACE FUNCTION public.issue_4271_door_quote_lines(p_event_id uuid, p_event_date_id uuid, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event record;
  v_line jsonb;
  v_tier public.ticket_types%ROWTYPE;
  v_ticket_type_id uuid;
  v_quantity integer;
  v_sold integer;
  v_subtotal bigint := 0;
  v_currency text;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_out jsonb := '[]'::jsonb;
  v_now timestamptz := now();
  v_fu jsonb;  -- #4830
  v_price jsonb;  -- #4830 pass 1c
BEGIN
  SELECT e.id, e.brand_id, e.status INTO v_event
    FROM public.events e
   WHERE e.id = p_event_id AND e.deleted_at IS NULL;
  IF NOT FOUND OR v_event.status NOT IN ('scheduled', 'live') THEN
    RAISE EXCEPTION 'door_event_unavailable' USING ERRCODE = '22023';
  END IF;
  IF p_event_date_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.event_dates d
     WHERE d.id = p_event_date_id AND d.event_id = p_event_id
       AND d.cancelled_at IS NULL AND d.end_at > v_now
  ) THEN
    RAISE EXCEPTION 'door_event_date_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
     OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid_lines' USING ERRCODE = '22023';
  END IF;

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    BEGIN
      v_ticket_type_id := coalesce(v_line ->> 'ticketTypeId', v_line ->> 'ticket_type_id')::uuid;
      v_quantity := (v_line ->> 'quantity')::integer;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'invalid_lines' USING ERRCODE = '22023';
    END;
    IF v_ticket_type_id IS NULL OR v_ticket_type_id = ANY(v_seen)
       OR v_quantity IS NULL OR v_quantity NOT BETWEEN 1 AND 99 THEN
      RAISE EXCEPTION 'invalid_lines' USING ERRCODE = '22023';
    END IF;
    v_seen := array_append(v_seen, v_ticket_type_id);

    SELECT * INTO v_tier
      FROM public.ticket_types tt
     WHERE tt.id = v_ticket_type_id
       AND tt.event_id = p_event_id
       AND tt.deleted_at IS NULL
       AND tt.is_disabled = false
       AND tt.is_hidden = false
       AND tt.available_in_person = true;
    IF NOT FOUND
       OR (v_tier.sale_start_at IS NOT NULL AND v_tier.sale_start_at > v_now)
       OR (v_tier.sale_end_at IS NOT NULL AND v_tier.sale_end_at <= v_now) THEN
      RAISE EXCEPTION 'invalid_lines' USING ERRCODE = '22023';
    END IF;
    IF v_tier.price_cents <= 0 THEN
      -- A free ticket has nothing to pay by card; the host uses Manual.
      RAISE EXCEPTION 'invalid_lines' USING ERRCODE = '22023';
    END IF;
    IF p_event_date_id IS NOT NULL THEN
      PERFORM public.issue_3281_assert_line_days(
        v_ticket_type_id, NULL, ARRAY[p_event_date_id], 'per_day');
    END IF;

    SELECT count(*)::integer INTO v_sold
      FROM public.tickets t
     WHERE t.ticket_type_id = v_ticket_type_id
       AND t.status IN ('valid','used','transferred')
       AND NOT t.outside_capacity;  -- #4830 C-1
    IF NOT v_tier.is_unlimited
       AND v_tier.quantity_total IS NOT NULL
       AND v_sold + v_quantity > v_tier.quantity_total THEN
      RAISE EXCEPTION 'door_ticket_capacity_exceeded' USING ERRCODE = 'P0001';
    END IF;

    IF v_currency IS NULL THEN
      v_currency := upper(btrim(v_tier.currency::text));
    ELSIF v_currency IS DISTINCT FROM upper(btrim(v_tier.currency::text)) THEN
      RAISE EXCEPTION 'invalid_lines' USING ERRCODE = '22023';
    END IF;
    v_subtotal := v_subtotal + v_tier.price_cents::bigint * v_quantity;
    IF v_subtotal > 2147483647 THEN
      RAISE EXCEPTION 'invalid_lines' USING ERRCODE = '22003';
    END IF;
    -- #4830 C-6: the server's free tickets; block refuses before any charge.
    v_fu := public.issue_4830_free_units(v_ticket_type_id, v_quantity, '{}'::jsonb, v_now, false,
      public.issue_4830_door_ctx(v_tier, p_event_date_id, v_quantity));
    IF COALESCE((v_fu->>'blocked')::boolean, false) THEN
      RAISE EXCEPTION 'offer_free_no_room' USING ERRCODE = 'P0001';
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'ticketTypeId', v_ticket_type_id,
      'name', v_tier.name,
      'quantity', v_quantity,
      'unitCents', v_tier.price_cents
    ) || CASE WHEN v_fu->>'discountId' IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'freeQuantity', (v_fu->>'freeQty')::integer,
      'offerDiscountId', v_fu->'discountId',
      'free', public.issue_4830_quote_free(v_fu)) END);
  END LOOP;

  -- #4830 pass 1c gap 1: the door prices through the online engine (sale
  -- price, automatic discounts, the offer's combine switches); fees are
  -- computed on this net subtotal by the caller.
  v_price := public.issue_4830_door_price(p_event_id, v_out, '{}'::jsonb, v_now);
  RETURN jsonb_build_object(
    'brandId', v_event.brand_id,
    'currency', v_currency,
    'listSubtotalCents', (v_price->>'listSubtotalCents')::integer,
    'discountCents', (v_price->>'discountCents')::integer,
    'subtotalCents', (v_price->>'subtotalCents')::integer,
    'lines', v_price->'lines'
  );
END;
$function$;

-- Cash, card reader and manual door sales: the same engine.
CREATE OR REPLACE FUNCTION public.biz_door_sale_record(p_event_id uuid, p_event_date_id uuid, p_lines jsonb, p_payment_method text, p_buyer_name text, p_buyer_phone_e164 text, p_buyer_email text, p_notes text, p_client_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_event record;
  v_existing public.orders%ROWTYPE;
  v_order_id uuid := gen_random_uuid();
  v_now timestamptz := now();
  v_line jsonb;
  v_tier public.ticket_types%ROWTYPE;
  v_ticket_id uuid;
  v_ticket_ids uuid[] := ARRAY[]::uuid[];
  v_ticket_type_id uuid;
  v_quantity integer;
  v_sold integer;
  v_list_subtotal bigint := 0;
  v_currency text;
  v_name text := NULLIF(btrim(coalesce(p_buyer_name, '')), '');
  v_phone text := NULLIF(btrim(coalesce(p_buyer_phone_e164, '')), '');
  v_email text := NULLIF(lower(btrim(coalesce(p_buyer_email, ''))), '');
  v_notes text := NULLIF(btrim(coalesce(p_notes, '')), '');
  v_seen uuid[] := ARRAY[]::uuid[];
  v_receipt_queued boolean := false;
  i integer;
  -- #4830
  v_fu jsonb;
  v_free_map jsonb := '{}'::jsonb;
  v_free_qty integer;
  v_line_id uuid;
  v_free_line_id uuid;
  v_price jsonb;  -- #4830 pass 1c
  v_pl jsonb;
BEGIN
  -- issue #4271 (F6): taking door money needs the payment permission, not
  -- only door-scan access.
  IF NOT public.issue_4271_can_take_door_payment(p_event_id, v_actor) THEN
    RAISE EXCEPTION 'door_access_denied' USING ERRCODE = '42501';
  END IF;
  IF p_client_request_id IS NULL THEN
    RAISE EXCEPTION 'door_client_request_id_required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
    FROM public.orders
   WHERE event_id = p_event_id
     AND door_client_request_id = p_client_request_id
     AND source = 'door_sale';
  IF FOUND THEN
    SELECT COALESCE(array_agg(t.id ORDER BY t.created_at, t.id), ARRAY[]::uuid[])
      INTO v_ticket_ids
      FROM public.tickets t
     WHERE t.order_id = v_existing.id;
    RETURN jsonb_build_object(
      'orderId', v_existing.id,
      'ticketIds', to_jsonb(v_ticket_ids),
      'receiptQueued', EXISTS (
        SELECT 1 FROM public.notification_outbox n
         WHERE n.idempotency_key = 'buyer_door_receipt:' || v_existing.id::text || ':sms'
      ),
      'replayed', true
    );
  END IF;

  SELECT e.id, e.brand_id, e.title, e.status
    INTO v_event
    FROM public.events e
   WHERE e.id = p_event_id
     AND e.deleted_at IS NULL
   FOR UPDATE;
  IF NOT FOUND OR v_event.status NOT IN ('scheduled', 'live') THEN
    RAISE EXCEPTION 'door_event_unavailable' USING ERRCODE = '22023';
  END IF;
  IF p_event_date_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.event_dates d
     WHERE d.id = p_event_date_id AND d.event_id = p_event_id
       AND d.cancelled_at IS NULL AND d.end_at > now()
  ) THEN
    RAISE EXCEPTION 'door_event_date_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_payment_method NOT IN ('cash','card_reader','manual') THEN
    RAISE EXCEPTION 'door_payment_method_invalid' USING ERRCODE = '22023';
  END IF;
  IF v_name IS NOT NULL AND char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'door_buyer_name_invalid' USING ERRCODE = '22023';
  END IF;
  IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{1,14}$' THEN
    RAISE EXCEPTION 'door_buyer_phone_invalid' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NOT NULL AND (
    char_length(v_email) > 200 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  ) THEN
    RAISE EXCEPTION 'door_buyer_email_invalid' USING ERRCODE = '22023';
  END IF;
  IF v_notes IS NOT NULL AND char_length(v_notes) > 500 THEN
    RAISE EXCEPTION 'door_notes_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
     OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'door_lines_invalid' USING ERRCODE = '22023';
  END IF;

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    BEGIN
      v_ticket_type_id := (v_line ->> 'ticket_type_id')::uuid;
      v_quantity := (v_line ->> 'quantity')::integer;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'door_lines_invalid' USING ERRCODE = '22023';
    END;
    IF v_ticket_type_id = ANY(v_seen) OR v_quantity NOT BETWEEN 1 AND 99 THEN
      RAISE EXCEPTION 'door_lines_invalid' USING ERRCODE = '22023';
    END IF;
    v_seen := array_append(v_seen, v_ticket_type_id);

    SELECT * INTO v_tier
      FROM public.ticket_types tt
     WHERE tt.id = v_ticket_type_id
       AND tt.event_id = p_event_id
       AND tt.deleted_at IS NULL
       AND tt.is_disabled = false
       AND tt.is_hidden = false
       AND tt.available_in_person = true
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'door_ticket_type_unavailable' USING ERRCODE = '22023';
    END IF;
    IF (v_tier.sale_start_at IS NOT NULL AND v_tier.sale_start_at > v_now)
       OR (v_tier.sale_end_at IS NOT NULL AND v_tier.sale_end_at <= v_now) THEN
      RAISE EXCEPTION 'door_ticket_type_unavailable' USING ERRCODE = '22023';
    END IF;

    SELECT count(*)::integer INTO v_sold
      FROM public.tickets t
     WHERE t.ticket_type_id = v_ticket_type_id
       AND t.status IN ('valid','used','transferred')
       AND NOT t.outside_capacity;  -- #4830 C-1
    IF NOT v_tier.is_unlimited
       AND v_tier.quantity_total IS NOT NULL
       AND v_sold + v_quantity > v_tier.quantity_total THEN
      RAISE EXCEPTION 'door_ticket_capacity_exceeded' USING ERRCODE = 'P0001';
    END IF;
    -- #4830 C-6: free tickets under the offer lock; block refuses the sale.
    v_fu := public.issue_4830_free_units(v_ticket_type_id, v_quantity,
      jsonb_build_object('email', v_email, 'phone', v_phone), v_now, true,
      public.issue_4830_door_ctx(v_tier, p_event_date_id, v_quantity));
    IF COALESCE((v_fu->>'blocked')::boolean, false) THEN
      RAISE EXCEPTION 'offer_free_no_room' USING ERRCODE = 'P0001';
    END IF;
    IF COALESCE((v_fu->>'freeQty')::integer, 0) > 0 THEN
      v_free_map := v_free_map || jsonb_build_object(v_ticket_type_id::text, v_fu);
    END IF;

    IF v_currency IS NULL THEN
      v_currency := btrim(v_tier.currency::text);
    ELSIF v_currency IS DISTINCT FROM btrim(v_tier.currency::text) THEN
      RAISE EXCEPTION 'door_currency_mismatch' USING ERRCODE = '22023';
    END IF;
    v_list_subtotal := v_list_subtotal + v_tier.price_cents::bigint * v_quantity;
    IF v_list_subtotal > 2147483647 THEN
      RAISE EXCEPTION 'door_total_too_large' USING ERRCODE = '22003';
    END IF;
  END LOOP;

  -- #4830 pass 1c gap 1: the same engine as online (and the door quote).
  v_price := public.issue_4830_door_price(p_event_id,
    (SELECT jsonb_agg(jsonb_build_object('ticketTypeId', x->>'ticket_type_id', 'quantity', (x->>'quantity')::integer))
       FROM jsonb_array_elements(p_lines) x),
    jsonb_build_object('email', v_email, 'phone', v_phone), v_now);

  INSERT INTO public.orders (
    id, event_id, event_date_id, buyer_user_id, buyer_name, buyer_email,
    buyer_phone, buyer_phone_e164, total_cents, currency, payment_method,
    payment_status, is_door_sale, created_by_scanner_id, metadata, source,
    confirmed_at, notification_status, stripe_application_fee_amount_cents,
    list_subtotal_cents, discount_cents, net_subtotal_cents, buyer_fees_cents,
    tax_cents, buyer_total_cents, pricing_source, door_payment_method,
    door_client_request_id, created_at, updated_at
  ) VALUES (
    v_order_id, p_event_id, p_event_date_id, NULL, v_name, v_email,
    v_phone, v_phone, (v_price->>'subtotalCents')::integer, v_currency, p_payment_method,
    'paid', true, v_actor,
    jsonb_strip_nulls(jsonb_build_object('door_notes', v_notes)), 'door_sale',
    v_now, CASE WHEN v_phone IS NULL THEN 'not_required' ELSE 'pending' END,
    0, (v_price->>'listSubtotalCents')::bigint, (v_price->>'discountCents')::bigint,
    (v_price->>'subtotalCents')::bigint, 0,
    0, (v_price->>'subtotalCents')::bigint, 'computed_at_checkout', p_payment_method,
    p_client_request_id, v_now, v_now
  );

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_ticket_type_id := (v_line ->> 'ticket_type_id')::uuid;
    v_quantity := (v_line ->> 'quantity')::integer;
    SELECT * INTO v_tier FROM public.ticket_types WHERE id = v_ticket_type_id;
    SELECT x INTO v_pl FROM jsonb_array_elements(v_price->'lines') x
     WHERE x->>'ticketTypeId' = v_ticket_type_id::text;

    INSERT INTO public.order_line_items (
      order_id, ticket_type_id, quantity, unit_price_cents, total_cents,
      list_unit_price_cents, discount_cents
    ) VALUES (
      v_order_id, v_ticket_type_id, v_quantity, (v_pl->>'unitCents')::integer,
      (v_pl->>'lineNetCents')::integer, (v_pl->>'listUnitCents')::integer,
      (v_pl->>'discountCents')::integer
    ) RETURNING id INTO v_line_id;
    PERFORM public.issue_4830_door_discount_lines(v_order_id, v_line_id, v_event.brand_id,
      v_currency, v_pl->'discounts');

    FOR i IN 1..v_quantity LOOP
      v_ticket_id := gen_random_uuid();
      INSERT INTO public.tickets (
        id, order_id, ticket_type_id, event_id, attendee_name, attendee_email,
        attendee_phone, qr_code, status, approval_status, created_at, issued_at,
        used_at, used_by_scanner_id, admits_count, order_line_item_id  -- #4830
      ) VALUES (
        v_ticket_id, v_order_id, v_ticket_type_id, p_event_id, v_name, v_email,
        v_phone, 'door:' || v_ticket_id::text, 'used', 'auto', v_now, v_now,
        v_now, v_actor,
        CASE WHEN coalesce(v_tier.price_basis, 'person') = 'group'
          THEN greatest(1, coalesce(v_tier.group_max, 1)) ELSE 1 END,
        v_line_id
      );
      IF p_event_date_id IS NOT NULL THEN
        INSERT INTO public.ticket_event_dates(ticket_id, event_date_id)
        VALUES (v_ticket_id, p_event_date_id);
      END IF;
      v_ticket_ids := array_append(v_ticket_ids, v_ticket_id);
    END LOOP;
    -- #4830: the free line (£0) and its tickets, admitted like the paid ones.
    v_fu := v_free_map -> v_ticket_type_id::text;
    IF COALESCE((v_fu->>'shortfall')::integer, 0) > 0 THEN
      UPDATE public.order_line_items SET free_shortfall = (v_fu->>'shortfall')::integer WHERE id = v_line_id;
    END IF;
    v_free_qty := COALESCE((v_fu->>'freeQty')::integer, 0);
    IF v_free_qty > 0 THEN
      INSERT INTO public.order_line_items (
        order_id, ticket_type_id, quantity, unit_price_cents, total_cents,
        list_unit_price_cents, discount_cents, free_with_line_item_id, offer_discount_id
      ) VALUES (
        v_order_id, v_ticket_type_id, v_free_qty, 0, 0, 0, 0, v_line_id, (v_fu->>'discountId')::uuid
      ) RETURNING id INTO v_free_line_id;
      FOR i IN 1..v_free_qty LOOP
        v_ticket_id := gen_random_uuid();
        INSERT INTO public.tickets (
          id, order_id, ticket_type_id, event_id, attendee_name, attendee_email,
          attendee_phone, qr_code, status, approval_status, created_at, issued_at,
          used_at, used_by_scanner_id, admits_count, order_line_item_id, outside_capacity
        ) VALUES (
          v_ticket_id, v_order_id, v_ticket_type_id, p_event_id, v_name, v_email,
          v_phone, 'door:' || v_ticket_id::text, 'used', 'auto', v_now, v_now,
          v_now, v_actor,
          CASE WHEN coalesce(v_tier.price_basis, 'person') = 'group'
            THEN greatest(1, coalesce(v_tier.group_max, 1)) ELSE 1 END,
          v_free_line_id, COALESCE((v_fu->>'outsideCapacity')::boolean, false)
        );
        IF p_event_date_id IS NOT NULL THEN
          INSERT INTO public.ticket_event_dates(ticket_id, event_date_id)
          VALUES (v_ticket_id, p_event_date_id);
        END IF;
        v_ticket_ids := array_append(v_ticket_ids, v_ticket_id);
      END LOOP;
    END IF;
  END LOOP;

  INSERT INTO public.door_sales_ledger (
    event_id, order_id, scanner_user_id, payment_method, amount_cents,
    currency, notes, created_at
  ) VALUES (
    p_event_id, v_order_id, v_actor, p_payment_method, (v_price->>'subtotalCents')::integer,
    v_currency, v_notes, v_now
  );

  IF v_phone IS NOT NULL THEN
    BEGIN
      INSERT INTO public.notification_outbox (
        category_key, user_id, contact, brand_id, payload, idempotency_key,
        country_code, status
      ) VALUES (
        'buyer_door_receipt', NULL, v_phone, v_event.brand_id,
        jsonb_build_object(
          'order_id', v_order_id,
          'event_id', p_event_id,
          'event_title', coalesce(nullif(btrim(v_event.title), ''), 'your event'),
          'claimed', false,
          'channel_hint', 'sms'
        ),
        'buyer_door_receipt:' || v_order_id::text || ':sms',
        public.mingla_e164_country(v_phone), 'pending'
      ) ON CONFLICT (idempotency_key) DO NOTHING;
      v_receipt_queued := true;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4063_receipt_enqueue_failed %', SQLSTATE;
      v_receipt_queued := false;
    END;
  END IF;

  RETURN jsonb_build_object(
    'orderId', v_order_id,
    'ticketIds', to_jsonb(v_ticket_ids),
    'receiptQueued', v_receipt_queued,
    'replayed', false
  );
EXCEPTION WHEN unique_violation THEN
  SELECT * INTO v_existing
    FROM public.orders
   WHERE event_id = p_event_id
     AND door_client_request_id = p_client_request_id
     AND source = 'door_sale';
  IF FOUND THEN
    SELECT COALESCE(array_agg(t.id ORDER BY t.created_at, t.id), ARRAY[]::uuid[])
      INTO v_ticket_ids FROM public.tickets t WHERE t.order_id = v_existing.id;
    RETURN jsonb_build_object(
      'orderId', v_existing.id,
      'ticketIds', to_jsonb(v_ticket_ids),
      'receiptQueued', EXISTS (
        SELECT 1 FROM public.notification_outbox n
         WHERE n.idempotency_key = 'buyer_door_receipt:' || v_existing.id::text || ':sms'
      ),
      'replayed', true
    );
  END IF;
  RAISE;
END;
$function$;

-- Tap to Pay record: priced from the intent; the intent-time hold is released.
CREATE OR REPLACE FUNCTION public.biz_door_tap_record(p_payment_intent_id text, p_charge_id text, p_amount_received_cents integer, p_card_brand text, p_card_last4 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_intent public.door_tap_intents%ROWTYPE;
  v_event record;
  v_existing public.orders%ROWTYPE;
  v_order_id uuid := gen_random_uuid();
  v_now timestamptz := now();
  v_line jsonb;
  v_tier public.ticket_types%ROWTYPE;
  v_ticket_id uuid;
  v_ticket_ids uuid[] := ARRAY[]::uuid[];
  v_ticket_type_id uuid;
  v_quantity integer;
  v_receipt_queued boolean := false;
  v_brand text := lower(nullif(btrim(coalesce(p_card_brand, '')), ''));
  v_last4 text := nullif(btrim(coalesce(p_card_last4, '')), '');
  v_name text;
  i integer;
  -- #4830
  v_fu jsonb;
  v_free_map jsonb := '{}'::jsonb;
  v_free_qty integer;
  v_snap integer;
  v_line_id uuid;
  v_free_line_id uuid;
  v_list bigint;  -- #4830 pass 1c
BEGIN
  IF p_payment_intent_id IS NULL OR p_payment_intent_id !~ '^pi_[A-Za-z0-9]+$' THEN
    RAISE EXCEPTION 'payment_not_succeeded' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_intent
    FROM public.door_tap_intents
   WHERE stripe_payment_intent_id = p_payment_intent_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'door_tap_intent_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_intent.order_id IS NOT NULL THEN
    SELECT COALESCE(array_agg(t.id ORDER BY t.created_at, t.id), ARRAY[]::uuid[])
      INTO v_ticket_ids FROM public.tickets t WHERE t.order_id = v_intent.order_id;
    RETURN jsonb_build_object(
      'orderId', v_intent.order_id,
      'ticketIds', to_jsonb(v_ticket_ids),
      'receiptQueued', EXISTS (
        SELECT 1 FROM public.notification_outbox n
         WHERE n.idempotency_key = 'buyer_door_receipt:' || v_intent.order_id::text || ':sms'
      ),
      'replayed', true
    );
  END IF;
  IF p_amount_received_cents IS DISTINCT FROM v_intent.total_cents THEN
    RAISE EXCEPTION 'payment_not_succeeded' USING ERRCODE = '22023';
  END IF;
  -- The host-typed name, by the cash door sale's rule (trimmed, empty is NULL).
  v_name := NULLIF(btrim(coalesce(v_intent.buyer_name, '')), '');

  SELECT e.id, e.brand_id, e.title INTO v_event
    FROM public.events e WHERE e.id = v_intent.event_id;

  IF v_brand IS NOT NULL AND v_brand NOT IN (
    'visa','mastercard','amex','discover','diners','jcb','unionpay','verve','eftpos'
  ) THEN
    v_brand := 'other';
  END IF;
  IF v_last4 IS NOT NULL AND v_last4 !~ '^[0-9]{4}$' THEN
    v_last4 := NULL;
  END IF;

  -- #4830 pass 1c gap 2: the free tickets were checked and held when the
  -- intent was made (issue_4830_door_tap_hold), before any charge. Release
  -- this intent's own hold so the re-check below counts everyone else; a
  -- shortfall now can only come from a true race between intent and capture.
  UPDATE public.door_tap_intents SET free_held_at = NULL WHERE id = v_intent.id;
  SELECT COALESCE(sum(COALESCE((x->>'listUnitCents')::bigint, (x->>'unitCents')::bigint)
                      * (x->>'quantity')::bigint), 0)
    INTO v_list FROM jsonb_array_elements(v_intent.lines) x;
  v_list := GREATEST(v_list, v_intent.subtotal_cents);

  -- Payment is taken: the sale stands even if the tier sold out meanwhile.
  -- #4830 C-6: free tickets under the offer lock before anything is written.
  -- The card is already charged, so the intent's held snapshot
  -- (freeQuantity) is the most that is minted; a cap or capacity taken
  -- between intent and capture mints fewer and records free_shortfall.
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_intent.lines) LOOP
    v_snap := COALESCE((v_line->>'freeQuantity')::integer, 0);
    CONTINUE WHEN v_snap <= 0;
    SELECT * INTO v_tier FROM public.ticket_types WHERE id = (v_line->>'ticketTypeId')::uuid;
    v_fu := public.issue_4830_free_units(v_tier.id, (v_line->>'quantity')::integer,
      jsonb_build_object('phone', v_intent.buyer_phone_e164), v_now, true,
      public.issue_4830_door_ctx(v_tier, v_intent.event_date_id, (v_line->>'quantity')::integer));
    v_free_qty := CASE WHEN v_fu->>'discountId' IS NULL OR COALESCE((v_fu->>'blocked')::boolean, false)
      THEN 0 ELSE LEAST(v_snap, COALESCE((v_fu->>'freeQty')::integer, 0)) END;
    v_free_map := v_free_map || jsonb_build_object(v_tier.id::text,
      COALESCE(v_fu, '{}'::jsonb) || jsonb_build_object('freeQty', v_free_qty,
        'shortfall', v_snap - v_free_qty));
  END LOOP;

  INSERT INTO public.orders (
    id, event_id, event_date_id, buyer_user_id, buyer_name, buyer_email,
    buyer_phone, buyer_phone_e164, total_cents, currency, payment_method,
    payment_status, is_door_sale, created_by_scanner_id, metadata, source,
    confirmed_at, notification_status, stripe_payment_intent_id,
    stripe_charge_id, stripe_payment_intent_status, stripe_payment_method_type,
    stripe_application_fee_amount_cents, stripe_transfer_destination,
    list_subtotal_cents, discount_cents, net_subtotal_cents, buyer_fees_cents,
    tax_cents, buyer_total_cents, pricing_source, door_payment_method,
    door_client_request_id, payment_card_brand, payment_card_last4,
    created_at, updated_at
  ) VALUES (
    v_order_id, v_intent.event_id, v_intent.event_date_id, NULL, v_name, NULL,
    v_intent.buyer_phone_e164, v_intent.buyer_phone_e164, v_intent.total_cents,
    v_intent.currency, 'online_card', 'paid', true, v_intent.created_by,
    jsonb_build_object('door_tap_intent_id', v_intent.id), 'online_checkout',
    v_now,
    CASE WHEN v_intent.buyer_phone_e164 IS NULL THEN 'not_required' ELSE 'pending' END,
    p_payment_intent_id, nullif(btrim(coalesce(p_charge_id, '')), ''),
    'succeeded', 'card_present', v_intent.application_fee_cents,
    v_intent.stripe_account_id,
    v_list, v_list - v_intent.subtotal_cents, v_intent.subtotal_cents, v_intent.fee_cents,
    v_intent.total_cents - v_intent.subtotal_cents - v_intent.fee_cents,
    v_intent.total_cents, 'computed_at_checkout', 'tap_to_pay',
    v_intent.client_request_id, v_brand, v_last4, v_now, v_now
  );

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_intent.lines) LOOP
    v_ticket_type_id := (v_line ->> 'ticketTypeId')::uuid;
    v_quantity := (v_line ->> 'quantity')::integer;
    SELECT * INTO v_tier FROM public.ticket_types WHERE id = v_ticket_type_id;

    INSERT INTO public.order_line_items (
      order_id, ticket_type_id, quantity, unit_price_cents, total_cents,
      list_unit_price_cents, discount_cents
    ) VALUES (
      v_order_id, v_ticket_type_id, v_quantity, (v_line ->> 'unitCents')::integer,
      COALESCE((v_line ->> 'lineNetCents')::integer, (v_line ->> 'unitCents')::integer * v_quantity),
      COALESCE((v_line ->> 'listUnitCents')::integer, (v_line ->> 'unitCents')::integer),
      COALESCE((v_line ->> 'discountCents')::integer, 0)
    ) RETURNING id INTO v_line_id;
    PERFORM public.issue_4830_door_discount_lines(v_order_id, v_line_id, v_event.brand_id,
      v_intent.currency, v_line->'discounts');

    FOR i IN 1..v_quantity LOOP
      v_ticket_id := gen_random_uuid();
      INSERT INTO public.tickets (
        id, order_id, ticket_type_id, event_id, attendee_name, attendee_email,
        attendee_phone, qr_code, status, approval_status, created_at, issued_at,
        used_at, used_by_scanner_id, admits_count, order_line_item_id  -- #4830
      ) VALUES (
        v_ticket_id, v_order_id, v_ticket_type_id, v_intent.event_id, v_name, NULL,
        v_intent.buyer_phone_e164, 'door:' || v_ticket_id::text, 'used', 'auto',
        v_now, v_now, v_now, v_intent.created_by,
        CASE WHEN coalesce(v_tier.price_basis, 'person') = 'group'
          THEN greatest(1, coalesce(v_tier.group_max, 1)) ELSE 1 END,
        v_line_id
      );
      IF v_intent.event_date_id IS NOT NULL THEN
        INSERT INTO public.ticket_event_dates(ticket_id, event_date_id)
        VALUES (v_ticket_id, v_intent.event_date_id);
      END IF;
      INSERT INTO public.scan_events (
        ticket_id, event_id, scanner_user_id, scan_result, client_offline,
        synced_at, metadata, event_date_id
      ) VALUES (
        v_ticket_id, v_intent.event_id, v_intent.created_by, 'success', false,
        v_now, jsonb_build_object('source', 'door_tap'), v_intent.event_date_id
      );
      v_ticket_ids := array_append(v_ticket_ids, v_ticket_id);
    END LOOP;
    -- #4830: the free line (£0) and its tickets, admitted like the paid ones.
    v_fu := v_free_map -> v_ticket_type_id::text;
    IF COALESCE((v_fu->>'shortfall')::integer, 0) > 0 THEN
      UPDATE public.order_line_items SET free_shortfall = (v_fu->>'shortfall')::integer WHERE id = v_line_id;
    END IF;
    v_free_qty := COALESCE((v_fu->>'freeQty')::integer, 0);
    IF v_free_qty > 0 THEN
      INSERT INTO public.order_line_items (
        order_id, ticket_type_id, quantity, unit_price_cents, total_cents,
        list_unit_price_cents, discount_cents, free_with_line_item_id, offer_discount_id
      ) VALUES (
        v_order_id, v_ticket_type_id, v_free_qty, 0, 0, 0, 0, v_line_id, (v_fu->>'discountId')::uuid
      ) RETURNING id INTO v_free_line_id;
      FOR i IN 1..v_free_qty LOOP
        v_ticket_id := gen_random_uuid();
        INSERT INTO public.tickets (
          id, order_id, ticket_type_id, event_id, attendee_name, attendee_email,
          attendee_phone, qr_code, status, approval_status, created_at, issued_at,
          used_at, used_by_scanner_id, admits_count, order_line_item_id, outside_capacity
        ) VALUES (
          v_ticket_id, v_order_id, v_ticket_type_id, v_intent.event_id, v_name, NULL,
          v_intent.buyer_phone_e164, 'door:' || v_ticket_id::text, 'used', 'auto', v_now, v_now,
          v_now, v_intent.created_by,
          CASE WHEN coalesce(v_tier.price_basis, 'person') = 'group'
            THEN greatest(1, coalesce(v_tier.group_max, 1)) ELSE 1 END,
          v_free_line_id, COALESCE((v_fu->>'outsideCapacity')::boolean, false)
        );
        IF v_intent.event_date_id IS NOT NULL THEN
          INSERT INTO public.ticket_event_dates(ticket_id, event_date_id)
          VALUES (v_ticket_id, v_intent.event_date_id);
        END IF;
        INSERT INTO public.scan_events (
          ticket_id, event_id, scanner_user_id, scan_result, client_offline,
          synced_at, metadata, event_date_id
        ) VALUES (
          v_ticket_id, v_intent.event_id, v_intent.created_by, 'success', false,
          v_now, jsonb_build_object('source', 'door_tap'), v_intent.event_date_id
        );
        v_ticket_ids := array_append(v_ticket_ids, v_ticket_id);
      END LOOP;
    END IF;
  END LOOP;

  INSERT INTO public.door_sales_ledger (
    event_id, order_id, scanner_user_id, payment_method, amount_cents,
    currency, notes, created_at
  ) VALUES (
    v_intent.event_id, v_order_id, v_intent.created_by, 'tap_to_pay',
    v_intent.total_cents, v_intent.currency, NULL, v_now
  );

  UPDATE public.door_tap_intents
     SET status = 'recorded', order_id = v_order_id, updated_at = v_now
   WHERE id = v_intent.id;

  IF v_intent.buyer_phone_e164 IS NOT NULL THEN
    BEGIN
      INSERT INTO public.notification_outbox (
        category_key, user_id, contact, brand_id, payload, idempotency_key,
        country_code, status
      ) VALUES (
        'buyer_door_receipt', NULL, v_intent.buyer_phone_e164, v_event.brand_id,
        jsonb_build_object(
          'order_id', v_order_id,
          'event_id', v_intent.event_id,
          'event_title', coalesce(nullif(btrim(v_event.title), ''), 'your event'),
          'claimed', false,
          'channel_hint', 'sms'
        ),
        'buyer_door_receipt:' || v_order_id::text || ':sms',
        public.mingla_e164_country(v_intent.buyer_phone_e164), 'pending'
      ) ON CONFLICT (idempotency_key) DO NOTHING;
      v_receipt_queued := true;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4271_tap_receipt_enqueue_failed %', SQLSTATE;
      v_receipt_queued := false;
    END;
  END IF;

  RETURN jsonb_build_object(
    'orderId', v_order_id,
    'ticketIds', to_jsonb(v_ticket_ids),
    'receiptQueued', v_receipt_queued,
    'replayed', false
  );
END;
$function$;

-- #4830 pass 1c gap 3: the event tier read carries the display-only offer.
-- One owner: issue_4830_offer_json computes it; this RPC is the client read
-- for event tiers (Explorer publicEventTicketsService, Host/buyer
-- publicEventsService.fetchTierAllInCents and its callers). Never a price.
DROP FUNCTION public.pg_public_event_tier_pricing(uuid);
CREATE FUNCTION public.pg_public_event_tier_pricing(p_event_id uuid)
RETURNS TABLE(
  ticket_type_id uuid,
  base_cents integer,
  all_in_cents integer,
  currency text,
  sale_base_cents integer,
  sale_all_in_cents integer,
  sale_ends_at timestamptz,
  sale_name text,
  sale_remaining integer,
  offer jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT
    tt.id,
    GREATEST(0,COALESCE(tt.price_cents,0)),
    CASE WHEN COALESCE(tt.is_free,false) OR COALESCE(tt.price_cents,0)=0 THEN 0
      ELSE public.compute_all_in_cents(
        tt.price_cents,
        COALESCE(e.pass_mingla_fee,b.default_pass_mingla_fee),
        COALESCE(e.pass_service_fee,b.default_pass_service_fee),
        (SELECT r.effective_take_rate_bps FROM public.resolve_effective_take_rate_bps(b.id) r)
      ) END,
    COALESCE(b.pricing_currency,tt.currency,'usd'),
    sale.sale_base_cents,
    CASE WHEN sale.sale_base_cents IS NULL THEN NULL ELSE public.compute_all_in_cents(
      sale.sale_base_cents,
      COALESCE(e.pass_mingla_fee,b.default_pass_mingla_fee),
      COALESCE(e.pass_service_fee,b.default_pass_service_fee),
      (SELECT r.effective_take_rate_bps FROM public.resolve_effective_take_rate_bps(b.id) r)
    ) END,
    sale.sale_ends_at,
    sale.sale_name,
    sale.sale_remaining,
    public.issue_4830_offer_json(tt.id)->'offer'
  FROM public.ticket_types tt
  JOIN public.events e ON e.id=tt.event_id
  JOIN public.brands b ON b.id=e.brand_id
  LEFT JOIN LATERAL public.issue_3872_display_sale_unit(tt.id,now()) sale ON true
  WHERE tt.event_id=p_event_id
    AND tt.deleted_at IS NULL
    AND COALESCE(tt.is_hidden,false)=false
    AND e.deleted_at IS NULL
    AND b.deleted_at IS NULL
    AND public.pg_offering_visibility_gate(e.visibility,e.deleted_at,'direct')
  ORDER BY GREATEST(0,COALESCE(tt.price_cents,0)),tt.id;
$fn$;
REVOKE ALL ON FUNCTION public.pg_public_event_tier_pricing(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pg_public_event_tier_pricing(uuid) TO anon,authenticated,service_role;
COMMENT ON FUNCTION public.pg_public_event_tier_pricing(uuid) IS
  'Public event tier prices (list and sale, all-in) plus issue #4830''s display-only Buy X, get Y offer per tier ({name,buy,get,maxFreePerBuyer,endsAt,freeLeft?}; NULL when none). The client read for event tiers; the offer is computed only by issue_4830_offer_json.';

DO $grants$
DECLARE v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.issue_4830_door_tap_held(uuid)',
    'public.issue_4830_offer_free_used(uuid,uuid)',
    'public.issue_4830_door_price(uuid,jsonb,jsonb,timestamptz)',
    'public.issue_4830_door_discount_lines(uuid,uuid,uuid,text,jsonb)',
    'public.issue_4830_door_tap_hold(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
  END LOOP;
  REVOKE ALL ON FUNCTION public.biz_door_sale_quote(uuid,uuid,jsonb,text,text) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.biz_door_sale_quote(uuid,uuid,jsonb,text,text) TO authenticated, service_role;
END;
$grants$;
COMMENT ON FUNCTION public.biz_door_sale_quote(uuid,uuid,jsonb,text,text) IS
  'Issue #4830: the Host''s door cash / card reader / manual total from the server, priced by issue_4830_door_price (the online engine) with the server''s free tickets. Needs the door payment permission; writes nothing.';
COMMENT ON FUNCTION public.issue_4830_door_tap_hold(uuid) IS
  'Issue #4830: checks and holds a Tap to Pay intent''s free tickets before its PaymentIntent exists (ticket types then offers locked by id); raises offer_free_no_room under block.';

COMMIT;
