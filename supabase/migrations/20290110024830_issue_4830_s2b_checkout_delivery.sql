-- issue #4830 slice 2 (backend part 2): Buy X, get Y free reaches checkout,
-- tickets, the door, refunds and the public page. Dark behind the
-- feature_flags row buy_x_get_y_enabled (false); with it off every quote,
-- session, order, door sale and refund is what it was before (SC-2.11).
--
--   1. Review fix 1: issue_4830_free_units takes the line's dates (p_ctx), so
--      counted mode on a dated ticket checks room on every date the line uses,
--      never the best date's remaining.
--   2. Stacking S-1..S-4: lines carry excludeKinds from the live offer's
--      combine_with_* switches; a code kept off every line by an offer is
--      rejected offer_exclusive; every engine line passes
--      issue_4830_assert_line (discount_line_negative).
--   3. Session create: offers locked after ticket_types (by id), free items
--      written beside their paid items (never priced, client counts ignored),
--      block raises offer_free_no_room, the digest covers the free counts.
--   4. Finalize: a free order line linked to its paid line; every minted
--      ticket gets order_line_item_id and outside_capacity; a lapsed hold
--      re-checks the free cap (gap = free_shortfall).
--   5. Door cash/card reader and Tap to Pay apply the same rules.
--   6. Refunds (D-2): free lines are refused in p_lines
--      (free_line_not_refundable); refund commits void only their own paid
--      tickets; a trigger cancels free tickets no longer earned, never a
--      scanned one.
--   7. Public payload: a display-only `offer` object per ticket.
--   8. Review fix 2: issue_4830_event_ticket_split.paid_net_cents is net of
--      refunds.
--
-- Re-emitted from their current bodies behind md5 drift guards; signatures,
-- grants and comments unchanged except issue_4830_free_units (gains p_ctx)
-- and issue_3872_refund_server_lines (plpgsql, same signature).

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_1930_ticket_checkout_create_session_base(uuid,uuid,text,text,text,boolean,jsonb,text,timestamp with time zone,integer,text,uuid[],timestamp with time zone,timestamp with time zone,integer,text,text)','10a9a53711ae25b8a2e5b0aaa3064b0e'),
    ('public.issue_1930_ticket_checkout_finalize_base(uuid,text,text,text,text,text,text,boolean)','59599298dc38351f2e41a35b4b3f7767'),
    ('public.issue_3872_discount_apply(jsonb)','130b38793af08d150b7c399bff6921f2'),
    ('public.issue_3872_ticket_quote(uuid,jsonb,uuid[],timestamp with time zone,timestamp with time zone,integer,text,text,text,text,uuid,text,boolean)','acbb9d5d1d841fca81f172354c872b51'),
    ('public.issue_4830_free_units(uuid,integer,jsonb,timestamp with time zone,boolean)','671e24d3e88f51dc5db82ac299ff2ed9'),
    ('public.issue_4830_event_ticket_split(uuid)','a3f34867be46e27468aed11cd29179a2'),
    ('public.issue_4624_one_item_per_ticket_type()','755c3dedfcec4ea32ed2bb04a622c2f8'),
    ('public.issue_3859_bind_checkout_contract(uuid,uuid,text,uuid,text,jsonb,integer,integer,jsonb)','3f56a57abf2707da2bbfcdb6c4dca325'),
    ('public.issue_4271_door_quote_lines(uuid,uuid,jsonb)','06ee2844e6ba39b250b7f15662fd7542'),
    ('public.biz_door_sale_record(uuid,uuid,jsonb,text,text,text,text,text,uuid)','3774eebcebc1a40c9b3bfc7defd71daf'),
    ('public.biz_door_tap_record(text,text,integer,text,text)','c43f68af3e0362afccc89615679dd7e1'),
    ('public.issue_3872_refund_server_lines(uuid,jsonb)','998130b5910f7edbc2efce88df79b490'),
    ('public.biz_refund_order_commit(uuid,text,integer,text,text)','8b3412f78c6cf78d249394dae5aa938b'),
    ('public.admin_refund_order_commit(uuid,text,integer,text,text)','9e1a49f3afc1b43b7842786df4c7406f'),
    ('public.biz_refund_order_commit_from_webhook(uuid,text,integer,character,integer,text)','4367d6c55b3beef70f7d17ef80871ecb'),
    ('public.issue_3872_enrich_public_ticket_payload(json,text,text,text)','adf7e95c95852e3425fe57d833bdd23d')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #4830 S2b drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- ---------------------------------------------------------------------------
-- Helpers (service_role only).
-- ---------------------------------------------------------------------------
-- The live offer on a ticket (flag and brand switch gated); a NULL row when none.
CREATE OR REPLACE FUNCTION public.issue_4830_live_offer(p_ticket_type_id uuid, p_at timestamptz)
RETURNS SETOF public.brand_discounts
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT d.*
    FROM public.ticket_types tt
    JOIN public.events e ON e.id = tt.event_id
    JOIN public.brand_discount_targets t
      ON t.target_kind = 'ticket_type' AND t.target_id = tt.id AND t.orphaned_at IS NULL
    JOIN public.brand_discounts d ON d.id = t.discount_id
   WHERE tt.id = p_ticket_type_id AND tt.deleted_at IS NULL
     AND COALESCE(tt.price_cents, 0) > 0 AND NOT COALESCE(tt.is_free, false)
     AND d.brand_id = e.brand_id AND d.kind = 'buy_x_get_y' AND d.status = 'active'
     AND d.deleted_at IS NULL AND d.starts_at <= p_at
     AND (d.ends_at IS NULL OR d.ends_at > p_at)
     AND COALESCE((SELECT f.is_enabled FROM public.feature_flags f
                    WHERE f.flag_key = 'buy_x_get_y_enabled'), false)
     AND public.issue_3872_discounts_on(e.brand_id)
   ORDER BY d.id
   LIMIT 1;
$function$;

-- Free units an offer has issued (valid, used, transferred) plus live holds.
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
             AND (p_exclude_session_id IS NULL OR s.id <> p_exclude_session_id)), 0);
$function$;

-- S-1: the discount kinds a live offer keeps off its ticket's paid units.
CREATE OR REPLACE FUNCTION public.issue_4830_line_exclusions(p_ticket_type_id uuid, p_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v public.brand_discounts%ROWTYPE;
  v_out jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v FROM public.issue_4830_live_offer(p_ticket_type_id, p_at);
  IF v.id IS NULL THEN RETURN '[]'::jsonb; END IF;
  IF NOT v.combine_with_sale_price THEN v_out := v_out || '["sale_price"]'::jsonb; END IF;
  IF NOT v.combine_with_automatic THEN v_out := v_out || '["automatic"]'::jsonb; END IF;
  IF NOT v.combine_with_codes THEN v_out := v_out || '["code","voucher"]'::jsonb; END IF;
  RETURN v_out;
END;
$function$;

-- S-4: a code that would fit a line only an offer keeps it off.
CREATE OR REPLACE FUNCTION public.issue_4830_code_offer_exclusive(p_state jsonb, p_code jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(p_state,'[]'::jsonb)) l
     WHERE COALESCE((l->>'allowed')::boolean,false) AND (l->>'listUnitMinor')::integer > 0
       AND COALESCE(l->'excludeKinds','[]'::jsonb) ? (p_code->>'kind')
       AND (p_code->>'scopeKind'='brand' OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(COALESCE(p_code->'targets','[]'::jsonb)) t
          WHERE (t->>'targetKind'='listing_kind' AND t->>'listingKind'=l->>'listingKind')
             OR (t->>'targetKind'='event' AND t->>'targetId'=l->>'listingId' AND l->>'listingKind' IN ('event','experience','trip'))
             OR (t->>'targetKind'='venue_menu' AND t->>'targetId'=l->>'listingId' AND l->>'itemKind'='menu_item')
             OR (t->>'targetKind'='venue_deposit' AND t->>'targetId'=l->>'listingId' AND l->>'itemKind'='venue_deposit')
             OR (t->>'targetKind' IN ('ticket_type','menu_item') AND t->>'targetId'=l->>'itemId'))));
$function$;

-- MINGLA-INVARIANT: I-PAID-LINE-NEVER-NEGATIVE | issue #4830 | Every engine line's net per unit and per line is >= 0 and its applied discounts add up exactly to list minus net; issue_4830_assert_line raises discount_line_negative otherwise (called on every line by issue_3872_discount_apply).
CREATE OR REPLACE FUNCTION public.issue_4830_assert_line(p_line jsonb)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'pg_temp'
AS $function$
DECLARE
  v_sum bigint;
  v_net bigint := (p_line->>'netUnitMinor')::bigint;
  v_list bigint := (p_line->>'listUnitMinor')::bigint;
BEGIN
  SELECT COALESCE(sum((a->>'perUnitMinor')::bigint), 0) INTO v_sum
    FROM jsonb_array_elements(COALESCE(p_line->'applied','[]'::jsonb)) a;
  IF v_net IS NULL OR v_net < 0 OR v_net * COALESCE((p_line->>'qty')::bigint, 1) < 0
     OR v_sum <> v_list - v_net
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_line->'applied','[]'::jsonb)) a
                 WHERE (a->>'perUnitMinor')::bigint < 0) THEN
    RAISE EXCEPTION 'discount_line_negative';
  END IF;
END;
$function$;

-- One cart line's free-ticket context: paid units, and its dates when the
-- ticket's capacity is per date (dayMode each = picked date by date).
CREATE OR REPLACE FUNCTION public.issue_4830_line_ctx(p_line jsonb, p_line_days jsonb, p_ctx jsonb, p_units integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_by jsonb := CASE WHEN jsonb_typeof(p_line->'byDate') = 'object' THEN p_line->'byDate' END;
  v_people integer;
  v_map jsonb;
BEGIN
  IF v_by IS NOT NULL THEN
    SELECT COALESCE(jsonb_object_agg(k, (v_by->>k)::integer) FILTER (WHERE (v_by->>k)::integer > 0), '{}'::jsonb),
           COALESCE(sum(GREATEST((v_by->>k)::integer, 0)), 0)::integer
      INTO v_map, v_people FROM jsonb_object_keys(v_by) k;
    RETURN jsonb_build_object('paidQty', v_people, 'dayQty', v_map, 'dayMode', 'each', 'unitMult', 1);
  END IF;
  v_people := GREATEST(COALESCE((p_line->>'quantity')::integer, 0), 0);
  IF COALESCE((p_ctx->>'dayCount')::integer, 0) > 0
     AND (COALESCE((p_ctx->>'perOccurrence')::boolean, false) OR jsonb_typeof(p_line_days) = 'array') THEN
    SELECT jsonb_object_agg(d, public.issue_3281_line_qty_for_date(p_line, d::uuid))
      INTO v_map
      FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_line_days) = 'array'
             THEN p_line_days ELSE p_ctx->'dayIds' END) d;
  END IF;
  RETURN jsonb_build_object('paidQty', v_people, 'dayQty', v_map, 'dayMode', 'all',
    'unitMult', CASE WHEN v_people > 0 THEN GREATEST(COALESCE(p_units, v_people) / v_people, 1) ELSE 1 END);
END;
$function$;

-- The door's line context: one date, when the ticket counts per date.
CREATE OR REPLACE FUNCTION public.issue_4830_door_ctx(p_tier public.ticket_types, p_event_date_id uuid, p_qty integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN p_event_date_id IS NOT NULL AND p_tier.valid_occurrence_keys IS NOT NULL
    THEN jsonb_build_object('paidQty', p_qty, 'dayQty', jsonb_build_object(p_event_date_id::text, p_qty),
                            'dayMode', 'all', 'unitMult', 1) END;
$function$;

-- Places a date-by-date line's free tickets on its dates, in date order,
-- within each date's room (counted mode) or beside its paid tickets.
CREATE OR REPLACE FUNCTION public.issue_4830_alloc_free_dates(p_ticket_type_id uuid, p_day_qty jsonb, p_free integer, p_outside boolean)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_out jsonb := '{}'::jsonb;
  v_left integer := GREATEST(COALESCE(p_free, 0), 0);
  v_total integer;
  v_first text;
  v_take integer;
  r record;
BEGIN
  SELECT CASE WHEN is_unlimited THEN NULL ELSE quantity_total END INTO v_total
    FROM public.ticket_types WHERE id = p_ticket_type_id;
  FOR r IN
    SELECT k, (p_day_qty->>k)::integer AS q
      FROM jsonb_object_keys(COALESCE(p_day_qty, '{}'::jsonb)) k
      JOIN public.event_dates ed ON ed.id = k::uuid
     WHERE (p_day_qty->>k)::integer > 0
     ORDER BY ed.start_at, ed.id
  LOOP
    v_first := COALESCE(v_first, r.k);
    EXIT WHEN v_left <= 0;
    v_take := CASE WHEN p_outside OR v_total IS NULL THEN LEAST(v_left, r.q)
      ELSE LEAST(v_left, GREATEST(v_total
             - public.issue_3313_ticket_type_occurrence_taken(p_ticket_type_id, r.k::uuid), 0)) END;
    IF v_take > 0 THEN
      v_out := v_out || jsonb_build_object(r.k, v_take);
      v_left := v_left - v_take;
    END IF;
  END LOOP;
  IF v_left > 0 AND v_first IS NOT NULL AND (p_outside OR v_total IS NULL) THEN
    v_out := v_out || jsonb_build_object(v_first, COALESCE((v_out->>v_first)::integer, 0) + v_left);
  END IF;
  RETURN v_out;
END;
$function$;

-- Finalize's order lines: the paid lines exactly as before, then each free
-- line linked to its paid line. A lapsed hold re-checks the offer's free cap
-- under the offer lock (C-4); free units over it are not minted and the gap
-- is recorded on the paid line (free_shortfall).
CREATE OR REPLACE FUNCTION public.issue_4830_finalize_order_lines(p_order_id uuid, p_session_id uuid, p_hold_expires_at timestamptz)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  v_parent uuid;
  v_qty integer;
  v_cap integer;
BEGIN
  INSERT INTO public.order_line_items (
    order_id, ticket_type_id, quantity, unit_price_cents, total_cents
  )
  SELECT p_order_id, ticket_type_id, quantity, unit_price_cents, total_cents
    FROM public.ticket_checkout_session_items
   WHERE checkout_session_id = p_session_id AND free_with_item_id IS NULL
   ORDER BY created_at, id;

  FOR r IN
    SELECT i.*, pi.ticket_type_id AS parent_tt
      FROM public.ticket_checkout_session_items i
      JOIN public.ticket_checkout_session_items pi ON pi.id = i.free_with_item_id
     WHERE i.checkout_session_id = p_session_id
     ORDER BY i.offer_discount_id, i.created_at, i.id
  LOOP
    SELECT li.id INTO v_parent FROM public.order_line_items li
     WHERE li.order_id = p_order_id AND li.ticket_type_id = r.parent_tt
       AND li.free_with_line_item_id IS NULL
     ORDER BY li.id LIMIT 1;
    v_qty := r.quantity;
    IF p_hold_expires_at IS NOT NULL AND p_hold_expires_at <= now() THEN
      SELECT free_total_cap INTO v_cap FROM public.brand_discounts
       WHERE id = r.offer_discount_id FOR UPDATE;
      IF v_cap IS NOT NULL THEN
        v_qty := LEAST(v_qty, GREATEST(v_cap - public.issue_4830_offer_free_used(r.offer_discount_id, p_session_id), 0));
      END IF;
    END IF;
    IF v_qty < r.quantity THEN
      UPDATE public.order_line_items SET free_shortfall = free_shortfall + (r.quantity - v_qty)
       WHERE id = v_parent;
    END IF;
    IF v_qty > 0 THEN
      INSERT INTO public.order_line_items (
        order_id, ticket_type_id, quantity, unit_price_cents, total_cents,
        list_unit_price_cents, discount_cents, free_with_line_item_id, offer_discount_id
      ) VALUES (
        p_order_id, r.ticket_type_id, v_qty, 0, 0, 0, 0, v_parent, r.offer_discount_id
      );
    END IF;
  END LOOP;
END;
$function$;

-- The public payload's display-only offer (rule 9: never a price).
CREATE OR REPLACE FUNCTION public.issue_4830_offer_json(p_ticket_type_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v public.brand_discounts%ROWTYPE;
  v_left integer;
BEGIN
  IF p_ticket_type_id IS NULL THEN RETURN '{}'::jsonb; END IF;
  SELECT * INTO v FROM public.issue_4830_live_offer(p_ticket_type_id, now());
  IF v.id IS NULL THEN RETURN '{}'::jsonb; END IF;
  IF v.free_total_cap IS NOT NULL THEN
    v_left := GREATEST(v.free_total_cap - public.issue_4830_offer_free_used(v.id), 0);
  END IF;
  RETURN jsonb_build_object('offer', jsonb_build_object(
    'name', v.name, 'buy', v.buy_qty, 'get', v.get_qty,
    'maxFreePerBuyer', v.max_free_per_buyer, 'endsAt', v.ends_at)
    || CASE WHEN v_left IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('freeLeft', v_left) END);
END;
$function$;

-- MINGLA-INVARIANT: I-FREE-NEVER-EXCEEDS-EARNED | issue #4830 | After any refund or cancellation the valid free tickets on a free line never exceed floor(kept paid / buy) x get; issue_4830_reconcile_free cancels the excess (never a scanned ticket) from the tickets status trigger.
CREATE OR REPLACE FUNCTION public.issue_4830_reconcile_free(p_order_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  fl record;
  v_kept integer;
  v_have integer;
  v_allowed integer;
  v_excess integer;
  v_void integer;
  v_total integer := 0;
  v_over jsonb := '{}'::jsonb;
BEGIN
  FOR fl IN
    SELECT f.id, f.free_with_line_item_id AS parent, d.buy_qty, d.get_qty
      FROM public.order_line_items f
      JOIN public.brand_discounts d ON d.id = f.offer_discount_id
     WHERE f.order_id = p_order_id AND f.free_with_line_item_id IS NOT NULL
     ORDER BY f.id
       FOR UPDATE OF f
  LOOP
    SELECT count(*)::integer INTO v_kept FROM public.tickets
     WHERE order_line_item_id = fl.parent AND status IN ('valid','used','transferred');
    v_allowed := (v_kept / fl.buy_qty) * fl.get_qty;
    SELECT count(*)::integer INTO v_have FROM public.tickets
     WHERE order_line_item_id = fl.id AND status IN ('valid','used','transferred');
    v_excess := v_have - v_allowed;
    CONTINUE WHEN v_excess <= 0;
    -- Unscanned, untransferred first; a scanned (used) ticket is never cancelled.
    UPDATE public.tickets t SET status = 'void'
     WHERE t.id IN (
       SELECT x.id FROM public.tickets x
        WHERE x.order_line_item_id = fl.id AND x.status = 'valid'
        ORDER BY (x.transfer_state <> 'none'), x.created_at DESC, x.id DESC
        LIMIT v_excess);
    GET DIAGNOSTICS v_void = ROW_COUNT;
    v_total := v_total + v_void;
    IF v_void < v_excess THEN
      v_over := v_over || jsonb_build_object(fl.id::text, v_excess - v_void);
    END IF;
  END LOOP;
  IF v_over <> '{}'::jsonb THEN
    UPDATE public.orders
       SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('free_over_earned',
             COALESCE(metadata->'free_over_earned', '{}'::jsonb) || v_over),
           updated_at = now()
     WHERE id = p_order_id;
  END IF;
  RETURN v_total;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4830_tickets_free_reconcile()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.order_line_item_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.order_line_items f WHERE f.free_with_line_item_id = NEW.order_line_item_id
  ) THEN
    PERFORM public.issue_4830_reconcile_free(NEW.order_id);
  END IF;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER issue_4830_tickets_free_reconcile
  AFTER UPDATE OF status ON public.tickets
  FOR EACH ROW
  WHEN (OLD.status IN ('valid','used','transferred') AND NEW.status NOT IN ('valid','used','transferred'))
  EXECUTE FUNCTION public.issue_4830_tickets_free_reconcile();

DO $grants$
DECLARE v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.issue_4830_live_offer(uuid,timestamptz)',
    'public.issue_4830_offer_free_used(uuid,uuid)',
    'public.issue_4830_line_exclusions(uuid,timestamptz)',
    'public.issue_4830_code_offer_exclusive(jsonb,jsonb)',
    'public.issue_4830_assert_line(jsonb)',
    'public.issue_4830_line_ctx(jsonb,jsonb,jsonb,integer)',
    'public.issue_4830_door_ctx(public.ticket_types,uuid,integer)',
    'public.issue_4830_alloc_free_dates(uuid,jsonb,integer,boolean)',
    'public.issue_4830_finalize_order_lines(uuid,uuid,timestamptz)',
    'public.issue_4830_offer_json(uuid)',
    'public.issue_4830_reconcile_free(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
  END LOOP;
  REVOKE ALL ON FUNCTION public.issue_4830_tickets_free_reconcile() FROM PUBLIC, anon, authenticated;
END;
$grants$;

-- free_units gains p_ctx (per-date room); the 5-argument form is replaced.
DROP FUNCTION public.issue_4830_free_units(uuid,integer,jsonb,timestamptz,boolean);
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
         AND s.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect')),0);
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
REVOKE ALL ON FUNCTION public.issue_4830_free_units(uuid,integer,jsonb,timestamptz,boolean,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4830_free_units(uuid,integer,jsonb,timestamptz,boolean,jsonb) TO service_role;
COMMENT ON FUNCTION public.issue_4830_free_units(uuid,integer,jsonb,timestamptz,boolean,jsonb) IS
  'Issue #4830: the only computation of Buy X, get Y free tickets for a paid quantity (earned, per-buyer cap, offer cap, capacity mode per date, near-full rule, add-more hint). p_lock takes the offer row FOR UPDATE; p_ctx carries the line''s dates (dayQty, dayMode) and unitMult.';

CREATE OR REPLACE FUNCTION public.issue_3872_discount_apply(p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_currency text := upper(COALESCE(p_input->>'currency',''));
  v_at timestamptz := COALESCE((p_input->>'at')::timestamptz,now());
  v_queued boolean := COALESCE((p_input->>'queued')::boolean,false);
  v_lines jsonb := '[]'::jsonb;
  v_ranked jsonb := '[]'::jsonb;
  v_chosen jsonb := '[]'::jsonb;
  v_state jsonb := '[]'::jsonb;
  v_notices jsonb := '[]'::jsonb;
  v_code jsonb := p_input->'code';
  v_lookup text := COALESCE(p_input->>'codeLookup','none');
  v_internal boolean := COALESCE((p_input->>'_skipConflict')::boolean,false);
  v_line jsonb; v_d jsonb; v_other jsonb; v_target jsonb; v_ap jsonb;
  v_eligible boolean; v_live boolean; v_compatible boolean;
  v_qty integer; v_value_scale integer; v_count_scale integer;
  v_list integer; v_old integer; v_new integer; v_line_minor integer;
  v_score bigint; v_eligible_list bigint; v_eligible_net bigint;
  v_remaining bigint; v_required bigint; v_units integer; v_seq integer;
  v_code_reason text; v_with text; v_candidate jsonb; v_filtered jsonb;
  v_a_net bigint; v_b_net bigint; v_replaced jsonb;
  v_code_outcome jsonb := jsonb_build_object('status','none','reason',NULL,'required',NULL,'with',NULL,'replaced','[]'::jsonb);
  v_applied jsonb; v_list_total bigint; v_net_total bigint; v_digest text; v_list_digest text;
  v_score_notices jsonb;
BEGIN
  IF jsonb_typeof(p_input->'lines') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'discount_lines_invalid';
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'lineRef',x->>'lineRef','itemKind',x->>'itemKind','itemId',x->'itemId',
      'listingId',x->'listingId','listingKind',x->>'listingKind',
      'listUnitMinor',GREATEST(0,COALESCE((x->>'listUnitMinor')::integer,0)),
      'qty',GREATEST(1,COALESCE((x->>'qty')::integer,1)),
      'valueScale',GREATEST(1,COALESCE((x->>'valueScale')::integer,1)),
      'countScale',GREATEST(1,COALESCE((x->>'countScale')::integer,1)),
      'allowed',COALESCE((x->>'allowed')::boolean,false),
      'tz',COALESCE(NULLIF(x->>'tz',''),'UTC'),
      -- #4830 S-1: kinds a live Buy X, get Y offer keeps off this line.
      'excludeKinds',CASE WHEN jsonb_typeof(x->'excludeKinds')='array' THEN x->'excludeKinds' ELSE '[]'::jsonb END
    ) ORDER BY x->>'lineRef'
  ),'[]'::jsonb) INTO v_lines
  FROM jsonb_array_elements(p_input->'lines') x;

  -- Score live automatic discounts independently, then sort deterministically.
  FOR v_d IN SELECT value FROM jsonb_array_elements(COALESCE(p_input->'automatics','[]'::jsonb))
  LOOP
    v_live := COALESCE(v_d->>'status','active')='active'
      AND (v_d->'deletedAt' IS NULL OR v_d->>'deletedAt' IS NULL)
      AND (v_d->'needsAttention' IS NULL OR v_d->>'needsAttention' IS NULL)
      AND COALESCE((v_d->>'startsAt')::timestamptz,'-infinity'::timestamptz) <= v_at
      AND COALESCE((v_d->>'endsAt')::timestamptz,'infinity'::timestamptz) > v_at
      AND (v_d->'currency' IS NULL OR v_d->>'currency' IS NULL OR upper(v_d->>'currency')=v_currency)
      AND (NOT v_queued OR NOT COALESCE((v_d->>'limited')::boolean,false));
    IF NOT v_live OR COALESCE(v_d->>'kind','') NOT IN ('automatic','sale_price') THEN CONTINUE; END IF;

    v_eligible_list := 0;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
      v_eligible := COALESCE((v_line->>'allowed')::boolean,false)
        AND NOT (COALESCE(v_line->'excludeKinds','[]'::jsonb) ? (v_d->>'kind'))
        AND (v_line->>'listUnitMinor')::integer > 0
        AND (
          v_d->>'scopeKind'='brand'
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(v_d->'targets','[]'::jsonb)) t
            WHERE (t->>'targetKind'='listing_kind' AND t->>'listingKind'=v_line->>'listingKind')
               OR (t->>'targetKind'='event' AND t->>'targetId'=v_line->>'listingId'
                   AND v_line->>'listingKind' IN ('event','experience','trip'))
               OR (t->>'targetKind'='venue_menu' AND t->>'targetId'=v_line->>'listingId'
                   AND v_line->>'itemKind'='menu_item')
               OR (t->>'targetKind'='venue_deposit' AND t->>'targetId'=v_line->>'listingId'
                   AND v_line->>'itemKind'='venue_deposit')
               OR (t->>'targetKind' IN ('ticket_type','menu_item') AND t->>'targetId'=v_line->>'itemId')
          )
        );
      IF v_eligible AND v_d->'schedule' IS NOT NULL AND v_d->'schedule' <> 'null'::jsonb THEN
        v_eligible := EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(v_d->'schedule'->'days') day
          WHERE day::integer=extract(isodow FROM (v_at AT TIME ZONE (v_line->>'tz')))::integer
        ) AND to_char(v_at AT TIME ZONE (v_line->>'tz'),'HH24:MI') >= v_d->'schedule'->>'from'
          AND to_char(v_at AT TIME ZONE (v_line->>'tz'),'HH24:MI') < v_d->'schedule'->>'to';
      END IF;
      IF v_eligible THEN
        v_eligible_list := v_eligible_list
          + (v_line->>'listUnitMinor')::bigint*(v_line->>'qty')::integer;
      END IF;
    END LOOP;
    IF v_eligible_list < COALESCE((v_d->>'minSubtotalMinor')::bigint,0) THEN CONTINUE; END IF;

    v_score := 0;
    v_score_notices := '[]'::jsonb;
    v_remaining := CASE WHEN v_d->'remainingUnits' IS NULL OR v_d->>'remainingUnits' IS NULL
      THEN NULL ELSE (v_d->>'remainingUnits')::bigint END;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
      v_eligible := COALESCE((v_line->>'allowed')::boolean,false)
        AND NOT (COALESCE(v_line->'excludeKinds','[]'::jsonb) ? (v_d->>'kind'))
        AND (v_line->>'listUnitMinor')::integer > 0
        AND (
          v_d->>'scopeKind'='brand'
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(v_d->'targets','[]'::jsonb)) t
            WHERE (t->>'targetKind'='listing_kind' AND t->>'listingKind'=v_line->>'listingKind')
               OR (t->>'targetKind'='event' AND t->>'targetId'=v_line->>'listingId'
                   AND v_line->>'listingKind' IN ('event','experience','trip'))
               OR (t->>'targetKind'='venue_menu' AND t->>'targetId'=v_line->>'listingId'
                   AND v_line->>'itemKind'='menu_item')
               OR (t->>'targetKind'='venue_deposit' AND t->>'targetId'=v_line->>'listingId'
                   AND v_line->>'itemKind'='venue_deposit')
               OR (t->>'targetKind' IN ('ticket_type','menu_item') AND t->>'targetId'=v_line->>'itemId')
          )
        );
      IF v_eligible AND v_d->'schedule' IS NOT NULL AND v_d->'schedule'<>'null'::jsonb THEN
        v_eligible := EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(v_d->'schedule'->'days') day
          WHERE day::integer=extract(isodow FROM (v_at AT TIME ZONE (v_line->>'tz')))::integer
        ) AND to_char(v_at AT TIME ZONE (v_line->>'tz'),'HH24:MI') >= v_d->'schedule'->>'from'
          AND to_char(v_at AT TIME ZONE (v_line->>'tz'),'HH24:MI') < v_d->'schedule'->>'to';
      END IF;
      IF NOT v_eligible THEN CONTINUE; END IF;
      v_qty := (v_line->>'qty')::integer;
      -- #4624 (D-3a/D-3b): one unit per ticket issued (the line qty).
      IF v_remaining IS NOT NULL AND v_remaining < v_qty THEN
        v_score_notices := v_score_notices || jsonb_build_array(jsonb_build_object(
          'type','sale_limited','discountId',v_d->>'id','lineRef',v_line->>'lineRef',
          'remaining',v_remaining::integer
        ));
        CONTINUE;
      END IF;
      IF v_remaining IS NOT NULL THEN v_remaining := v_remaining-v_qty; END IF;
      v_old := (v_line->>'listUnitMinor')::integer;
      v_value_scale := (v_line->>'valueScale')::integer;
      IF v_d->>'valueType'='set_price' THEN
        v_new := LEAST(v_old,COALESCE((v_d->>'valueMinor')::integer,0)*v_value_scale);
      ELSIF v_d->>'valueType'='percent' THEN
        v_new := v_old-round(v_old::numeric*COALESCE((v_d->>'valueBps')::integer,0)/10000)::integer;
      ELSE
        v_new := v_old-LEAST(v_old,COALESCE((v_d->>'valueMinor')::integer,0)*v_value_scale);
      END IF;
      v_score := v_score+GREATEST(0,v_old-v_new)*v_qty;
    END LOOP;
    IF v_score > 0 THEN
      v_ranked := v_ranked || jsonb_build_array(jsonb_build_object('d',v_d,'saving',v_score));
    ELSE
      v_notices := v_notices || v_score_notices;
    END IF;
  END LOOP;

  SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'saving')::bigint DESC,
    COALESCE((x->'d'->>'createdAt')::timestamptz,'infinity'::timestamptz),x->'d'->>'id'),'[]'::jsonb)
    INTO v_ranked FROM jsonb_array_elements(v_ranked) x;

  FOR v_d IN SELECT value->'d' FROM jsonb_array_elements(v_ranked) LOOP
    v_compatible := true;
    FOR v_other IN SELECT value FROM jsonb_array_elements(v_chosen) LOOP
      IF NOT (
        ((v_d->>'combinesWith'='any') OR (v_d->>'combinesWith'='automatic_only' AND v_other->>'kind' IN ('automatic','sale_price')))
        AND ((v_other->>'combinesWith'='any') OR (v_other->>'combinesWith'='automatic_only' AND v_d->>'kind' IN ('automatic','sale_price')))
      ) THEN v_compatible:=false; EXIT; END IF;
    END LOOP;
    IF v_compatible THEN v_chosen:=v_chosen||jsonb_build_array(v_d); END IF;
  END LOOP;

  -- State starts from the sorted list lines.
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
    v_state := v_state || jsonb_build_array(v_line || jsonb_build_object(
      'netUnitMinor',(v_line->>'listUnitMinor')::integer,'applied','[]'::jsonb
    ));
  END LOOP;

  -- Apply the chosen automatics in type order and chosen order.
  FOR v_d IN
    SELECT c.value FROM jsonb_array_elements(v_chosen) WITH ORDINALITY c(value,ord)
    ORDER BY CASE c.value->>'valueType' WHEN 'set_price' THEN 1 WHEN 'percent' THEN 2 ELSE 3 END,c.ord
  LOOP
    v_remaining := CASE WHEN v_d->'remainingUnits' IS NULL OR v_d->>'remainingUnits' IS NULL
      THEN NULL ELSE (v_d->>'remainingUnits')::bigint END;
    v_lines := '[]'::jsonb;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_state) ORDER BY value->>'lineRef' LOOP
      v_eligible := COALESCE((v_line->>'allowed')::boolean,false)
        AND NOT (COALESCE(v_line->'excludeKinds','[]'::jsonb) ? (v_d->>'kind'))
        AND (v_line->>'listUnitMinor')::integer > 0
        AND (
          v_d->>'scopeKind'='brand'
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(v_d->'targets','[]'::jsonb)) t
            WHERE (t->>'targetKind'='listing_kind' AND t->>'listingKind'=v_line->>'listingKind')
               OR (t->>'targetKind'='event' AND t->>'targetId'=v_line->>'listingId'
                   AND v_line->>'listingKind' IN ('event','experience','trip'))
               OR (t->>'targetKind'='venue_menu' AND t->>'targetId'=v_line->>'listingId'
                   AND v_line->>'itemKind'='menu_item')
               OR (t->>'targetKind'='venue_deposit' AND t->>'targetId'=v_line->>'listingId'
                   AND v_line->>'itemKind'='venue_deposit')
               OR (t->>'targetKind' IN ('ticket_type','menu_item') AND t->>'targetId'=v_line->>'itemId')
          )
        );
      IF v_eligible AND v_d->'schedule' IS NOT NULL AND v_d->'schedule'<>'null'::jsonb THEN
        v_eligible := EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(v_d->'schedule'->'days') day
          WHERE day::integer=extract(isodow FROM (v_at AT TIME ZONE (v_line->>'tz')))::integer
        ) AND to_char(v_at AT TIME ZONE (v_line->>'tz'),'HH24:MI') >= v_d->'schedule'->>'from'
          AND to_char(v_at AT TIME ZONE (v_line->>'tz'),'HH24:MI') < v_d->'schedule'->>'to';
      END IF;
      v_qty:=(v_line->>'qty')::integer;
      IF v_eligible THEN
        v_old:=(v_line->>'netUnitMinor')::integer; v_value_scale:=(v_line->>'valueScale')::integer;
        IF v_d->>'valueType'='set_price' THEN
          v_new:=LEAST(v_old,COALESCE((v_d->>'valueMinor')::integer,0)*v_value_scale);
        ELSIF v_d->>'valueType'='percent' THEN
          v_new:=v_old-round(v_old::numeric*COALESCE((v_d->>'valueBps')::integer,0)/10000)::integer;
        ELSE
          v_new:=v_old-LEAST(v_old,COALESCE((v_d->>'valueMinor')::integer,0)*v_value_scale);
        END IF;
        v_new:=GREATEST(0,v_new);
        -- #4624 (D-2): only a line this discount makes cheaper is a cap line; a
        -- line an earlier discount already made free spends no units.
        IF v_old-v_new<=0 THEN
          v_eligible:=false;
        ELSIF v_remaining IS NOT NULL AND v_remaining < v_qty THEN
          v_notices := v_notices || jsonb_build_array(jsonb_build_object(
            'type','sale_limited','discountId',v_d->>'id','lineRef',v_line->>'lineRef',
            'remaining',v_remaining::integer
          ));
          v_eligible:=false;
        END IF;
      END IF;
      IF v_eligible THEN
        IF v_remaining IS NOT NULL THEN v_remaining:=v_remaining-v_qty; END IF;
        v_line_minor:=(v_old-v_new)*v_qty;
        IF v_line_minor>0 THEN
          v_seq:=jsonb_array_length(v_line->'applied')+1; v_units:=v_qty;
          v_ap:=jsonb_build_object(
            'discountId',v_d->>'id','kind',v_d->>'kind','name',v_d->>'name','code',v_d->'code',
            'valueType',v_d->>'valueType','valueBps',v_d->'valueBps','valueMinor',v_d->'valueMinor',
            'perUnitMinor',v_old-v_new,'lineMinor',v_line_minor,'units',v_units,'seq',v_seq,
            'limited',COALESCE((v_d->>'limited')::boolean,false)
          );
          v_line:=jsonb_set(jsonb_set(v_line,'{netUnitMinor}',to_jsonb(v_new)),'{applied}',(v_line->'applied')||jsonb_build_array(v_ap));
        END IF;
      END IF;
      v_lines:=v_lines||jsonb_build_array(v_line);
    END LOOP;
    v_state:=v_lines;
  END LOOP;

  -- Validate the code in the fixed EN-9 order.
  IF v_lookup='none' THEN v_code_reason:=NULL;
  ELSIF v_lookup<>'found' OR v_code IS NULL OR v_code='null'::jsonb THEN v_code_reason:='not_found';
  ELSIF COALESCE(v_code->>'status','active')='paused' OR (v_code->'needsAttention' IS NOT NULL AND v_code->>'needsAttention' IS NOT NULL) THEN v_code_reason:='paused';
  ELSIF COALESCE((v_code->>'startsAt')::timestamptz,'-infinity')>v_at THEN v_code_reason:='not_started';
  ELSIF COALESCE(v_code->>'status','active')='ended' OR COALESCE((v_code->>'endsAt')::timestamptz,'infinity')<=v_at THEN v_code_reason:='ended';
  ELSIF v_code->'remainingTotalUses' IS NOT NULL AND (v_code->>'remainingTotalUses')::integer<=0 THEN v_code_reason:='used_up';
  -- #4624: a code capped by tickets (ends_after_count) with none left is used up.
  ELSIF (v_code->>'remainingUnits')::bigint<=0 THEN v_code_reason:='used_up';
  ELSIF v_code->'remainingBuyerUses' IS NOT NULL AND (v_code->>'remainingBuyerUses')::integer<=0 THEN v_code_reason:='buyer_limit';
  ELSIF v_queued THEN v_code_reason:='queue';
  ELSE
    v_eligible_net:=0; v_eligible_list:=0;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_state) LOOP
      v_eligible:=COALESCE((v_line->>'allowed')::boolean,false)
        AND NOT (COALESCE(v_line->'excludeKinds','[]'::jsonb) ? (v_code->>'kind')) AND (v_line->>'listUnitMinor')::integer>0
        AND (v_code->>'scopeKind'='brand' OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(COALESCE(v_code->'targets','[]'::jsonb)) t
          WHERE (t->>'targetKind'='listing_kind' AND t->>'listingKind'=v_line->>'listingKind')
             OR (t->>'targetKind'='event' AND t->>'targetId'=v_line->>'listingId' AND v_line->>'listingKind' IN ('event','experience','trip'))
             OR (t->>'targetKind'='venue_menu' AND t->>'targetId'=v_line->>'listingId' AND v_line->>'itemKind'='menu_item')
             OR (t->>'targetKind'='venue_deposit' AND t->>'targetId'=v_line->>'listingId' AND v_line->>'itemKind'='venue_deposit')
             OR (t->>'targetKind' IN ('ticket_type','menu_item') AND t->>'targetId'=v_line->>'itemId')
        ));
      IF v_eligible THEN
        v_eligible_list:=v_eligible_list+(v_line->>'listUnitMinor')::bigint*(v_line->>'qty')::integer;
        v_eligible_net:=v_eligible_net+(v_line->>'netUnitMinor')::bigint*(v_line->>'qty')::integer;
      END IF;
    END LOOP;
    IF v_eligible_list=0 THEN
      -- #4830 S-4: the code fits a line only a live offer keeps it off.
      v_code_reason:=CASE WHEN public.issue_4830_code_offer_exclusive(v_state,v_code)
        THEN 'offer_exclusive' ELSE 'not_applicable' END;
    ELSIF v_eligible_net<COALESCE((v_code->>'minSubtotalMinor')::bigint,0) THEN
      v_code_reason:='min_subtotal'; v_required:=COALESCE((v_code->>'minSubtotalMinor')::bigint,0)-v_eligible_net;
    END IF;
  END IF;

  IF v_code_reason IS NOT NULL THEN
    v_code_outcome:=jsonb_build_object('status','rejected','reason',v_code_reason,'required',v_required,'with',NULL,'replaced','[]'::jsonb);
  ELSIF v_lookup='found' THEN
    v_compatible:=true; v_with:=NULL;
    FOR v_other IN SELECT value FROM jsonb_array_elements(v_chosen) LOOP
      IF NOT (
        ((v_code->>'combinesWith'='any') OR (v_code->>'combinesWith'='automatic_only' AND v_other->>'kind' IN ('automatic','sale_price')))
        AND ((v_other->>'combinesWith'='any') OR (v_other->>'combinesWith'='automatic_only' AND v_code->>'kind' IN ('automatic','sale_price')))
      ) THEN v_compatible:=false; IF v_with IS NULL THEN v_with:=v_other->>'name'; END IF; END IF;
    END LOOP;

    IF NOT v_internal THEN
      IF v_compatible THEN v_filtered:=COALESCE(p_input->'automatics','[]'::jsonb);
      ELSE
        SELECT COALESCE(jsonb_agg(a),'[]'::jsonb) INTO v_filtered
        FROM jsonb_array_elements(COALESCE(p_input->'automatics','[]'::jsonb)) a
        WHERE ((v_code->>'combinesWith'='any') OR (v_code->>'combinesWith'='automatic_only' AND a->>'kind' IN ('automatic','sale_price')))
          AND ((a->>'combinesWith'='any') OR (a->>'combinesWith'='automatic_only' AND v_code->>'kind' IN ('automatic','sale_price')));
      END IF;
      v_candidate:=public.issue_3872_discount_apply(
        jsonb_set(jsonb_set(p_input,'{automatics}',v_filtered),'{_skipConflict}','true'::jsonb)
      );
      SELECT COALESCE(sum((x->>'netUnitMinor')::bigint*(x->>'qty')::integer),0) INTO v_a_net FROM jsonb_array_elements(v_state) x;
      v_b_net:=(v_candidate->>'netSubtotalMinor')::bigint;
      IF v_compatible OR v_b_net<v_a_net THEN
        IF NOT v_compatible THEN
          SELECT COALESCE(jsonb_agg(c->>'name'),'[]'::jsonb) INTO v_replaced
          FROM jsonb_array_elements(v_chosen) c
          WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_filtered) f WHERE f->>'id'=c->>'id');
          v_candidate:=jsonb_set(v_candidate,'{codeOutcome,replaced}',v_replaced,true);
        END IF;
        RETURN v_candidate;
      END IF;
      v_code_outcome:=jsonb_build_object('status','rejected','reason','incompatible_better_automatic','required',NULL,'with',v_with,'replaced','[]'::jsonb);
    ELSE
      -- Internal compatible candidate: apply the code last.
      -- #4624: the same per-line ticket check as the automatic pass (D1a): a line
      -- with more tickets than remain on the code gets no code discount and a
      -- notice says how many remain; discounted lines use up the remainder.
      -- Only lines the code makes cheaper count (D-2), one unit per ticket issued
      -- (D-3a), and the biggest per-ticket saving is visited first (P3-3). The
      -- final lines and the digest stay in lineRef order.
      v_remaining := CASE WHEN v_code->'remainingUnits' IS NULL OR v_code->>'remainingUnits' IS NULL
        THEN NULL ELSE (v_code->>'remainingUnits')::bigint END;
      v_lines:='[]'::jsonb;
      FOR v_line IN
        SELECT x.value FROM jsonb_array_elements(v_state) x(value)
        ORDER BY (CASE
          WHEN v_code->>'valueType'='set_price' THEN
            (x.value->>'netUnitMinor')::integer-LEAST((x.value->>'netUnitMinor')::integer,
              COALESCE((v_code->>'valueMinor')::integer,0)*(x.value->>'valueScale')::integer)
          WHEN v_code->>'valueType'='percent' THEN
            LEAST((x.value->>'netUnitMinor')::integer,
              round((x.value->>'netUnitMinor')::numeric*COALESCE((v_code->>'valueBps')::integer,0)/10000)::integer)
          ELSE LEAST((x.value->>'netUnitMinor')::integer,
              COALESCE((v_code->>'valueMinor')::integer,0)*(x.value->>'valueScale')::integer)
          END) DESC, x.value->>'lineRef'
      LOOP
        v_eligible:=COALESCE((v_line->>'allowed')::boolean,false)
        AND NOT (COALESCE(v_line->'excludeKinds','[]'::jsonb) ? (v_code->>'kind')) AND (v_line->>'listUnitMinor')::integer>0
          AND (v_code->>'scopeKind'='brand' OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(v_code->'targets','[]'::jsonb)) t
            WHERE (t->>'targetKind'='listing_kind' AND t->>'listingKind'=v_line->>'listingKind')
               OR (t->>'targetKind'='event' AND t->>'targetId'=v_line->>'listingId' AND v_line->>'listingKind' IN ('event','experience','trip'))
               OR (t->>'targetKind'='venue_menu' AND t->>'targetId'=v_line->>'listingId' AND v_line->>'itemKind'='menu_item')
               OR (t->>'targetKind'='venue_deposit' AND t->>'targetId'=v_line->>'listingId' AND v_line->>'itemKind'='venue_deposit')
               OR (t->>'targetKind' IN ('ticket_type','menu_item') AND t->>'targetId'=v_line->>'itemId')
          ));
        v_qty:=(v_line->>'qty')::integer;
        IF v_eligible THEN
          v_old:=(v_line->>'netUnitMinor')::integer;
          v_value_scale:=(v_line->>'valueScale')::integer;
          IF v_code->>'valueType'='set_price' THEN v_new:=LEAST(v_old,COALESCE((v_code->>'valueMinor')::integer,0)*v_value_scale);
          ELSIF v_code->>'valueType'='percent' THEN v_new:=v_old-round(v_old::numeric*COALESCE((v_code->>'valueBps')::integer,0)/10000)::integer;
          ELSE v_new:=v_old-LEAST(v_old,COALESCE((v_code->>'valueMinor')::integer,0)*v_value_scale); END IF;
          v_new:=GREATEST(0,v_new);
          IF v_old-v_new<=0 THEN
            v_eligible:=false;
          ELSIF v_remaining IS NOT NULL AND v_remaining < v_qty THEN
            v_notices := v_notices || jsonb_build_array(jsonb_build_object(
              'type','sale_limited','discountId',v_code->>'id','lineRef',v_line->>'lineRef',
              'remaining',v_remaining::integer,'discountKind','code'
            ));
            v_eligible:=false;
          END IF;
        END IF;
        IF v_eligible THEN
          IF v_remaining IS NOT NULL THEN v_remaining:=v_remaining-v_qty; END IF;
          v_line_minor:=(v_old-v_new)*v_qty;
          IF v_line_minor>0 THEN
            v_seq:=jsonb_array_length(v_line->'applied')+1; v_units:=v_qty;
            v_ap:=jsonb_build_object('discountId',v_code->>'id','kind',v_code->>'kind','name',v_code->>'name','code',v_code->'code',
              'valueType',v_code->>'valueType','valueBps',v_code->'valueBps','valueMinor',v_code->'valueMinor',
              'perUnitMinor',v_old-v_new,'lineMinor',v_line_minor,'units',v_units,'seq',v_seq,
              'limited',COALESCE((v_code->>'limited')::boolean,false));
            v_line:=jsonb_set(jsonb_set(v_line,'{netUnitMinor}',to_jsonb(v_new)),'{applied}',(v_line->'applied')||jsonb_build_array(v_ap));
          END IF;
        END IF;
        v_lines:=v_lines||jsonb_build_array(v_line);
      END LOOP;
      v_state:=v_lines;
      v_code_outcome:=jsonb_build_object('status','applied','reason',NULL,'required',NULL,'with',NULL,'replaced','[]'::jsonb);
    END IF;
  END IF;

  -- Finalise line totals, aggregate applied discounts, and calculate digests.
  v_lines:='[]'::jsonb;
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_state) ORDER BY value->>'lineRef' LOOP
    -- #4830 S-3 / I-PAID-LINE-NEVER-NEGATIVE.
    PERFORM public.issue_4830_assert_line(v_line);
    v_list:=(v_line->>'listUnitMinor')::integer; v_new:=(v_line->>'netUnitMinor')::integer; v_qty:=(v_line->>'qty')::integer;
    v_lines:=v_lines||jsonb_build_array(jsonb_build_object(
      'lineRef',v_line->>'lineRef','listUnitMinor',v_list,'netUnitMinor',v_new,'qty',v_qty,
      'unitsCounted',v_qty,
      'lineListMinor',v_list*v_qty,'lineNetMinor',v_new*v_qty,'lineDiscountMinor',(v_list-v_new)*v_qty,
      'applied',v_line->'applied'
    ));
  END LOOP;
  SELECT COALESCE(sum((x->>'lineListMinor')::bigint),0),COALESCE(sum((x->>'lineNetMinor')::bigint),0)
    INTO v_list_total,v_net_total FROM jsonb_array_elements(v_lines) x;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'discountId',discount_id,'kind',kind,'name',name,'code',code,
    'amountMinor',amount_minor,'units',units,'limited',limited
  ) ORDER BY first_seq,discount_id),'[]'::jsonb) INTO v_applied
  FROM (
    SELECT a->>'discountId' discount_id,min(a->>'kind') kind,min(a->>'name') name,min(a->>'code') code,
      sum((a->>'lineMinor')::bigint) amount_minor,sum((a->>'units')::integer) units,min((a->>'seq')::integer) first_seq,
      bool_or(COALESCE((a->>'limited')::boolean,false)) limited
    FROM jsonb_array_elements(v_lines) l CROSS JOIN LATERAL jsonb_array_elements(l->'applied') a
    GROUP BY a->>'discountId'
  ) q;
  SELECT md5(COALESCE(string_agg(
    (x->>'lineRef')||'|'||(x->>'qty')||'|'||(x->>'listUnitMinor')||'|'||(x->>'netUnitMinor')||'|'||
      COALESCE((SELECT string_agg(a->>'discountId',',' ORDER BY a->>'discountId') FROM jsonb_array_elements(x->'applied') a),''),
    ';' ORDER BY x->>'lineRef'), '')||'|code:'||(v_code_outcome->>'status')||':'||COALESCE(v_code_outcome->>'reason','-')),
    md5(COALESCE(string_agg((x->>'lineRef')||'|'||(x->>'qty')||'|'||(x->>'listUnitMinor'),';' ORDER BY x->>'lineRef'),''))
    INTO v_digest,v_list_digest FROM jsonb_array_elements(v_lines) x;
  RETURN jsonb_build_object('lines',v_lines,'listSubtotalMinor',v_list_total,'discountMinor',v_list_total-v_net_total,
    'netSubtotalMinor',v_net_total,'applied',v_applied,'codeOutcome',v_code_outcome,'notices',v_notices,
    'digest',v_digest,'listDigest',v_list_digest);
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3872_ticket_quote(p_event_id uuid, p_lines jsonb, p_event_date_ids uuid[], p_booked_start_at timestamp with time zone, p_booked_end_at timestamp with time zone, p_booked_party_size integer, p_payment_plan_choice text, p_discount_code text, p_buyer_email text, p_buyer_phone_e164 text, p_buyer_user_id uuid, p_link_token_hash text, p_queued boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_event record;
  v_link public.ticket_type_links;
  v_state text;
  v_ctx jsonb;
  v_price jsonb;
  v_line_ctx jsonb;
  v_line jsonb;
  v_items jsonb := '[]'::jsonb;
  v_engine_lines jsonb := '[]'::jsonb;
  v_candidates jsonb;
  v_quote jsonb;
  v_plan jsonb;
  v_buyer jsonb;
  v_code text;
  v_currency character(3);
  v_line_currency text;
  v_saw_null_currency boolean := false;
  v_units integer := 0;
  v_expires_at timestamptz;
  v_result jsonb;
  v_free jsonb;
  v_extras jsonb;
  v_preview jsonb;
  v_addon_mode text;
  v_line_days uuid[];
  v_lctx jsonb;
  v_fu jsonb;
BEGIN
  IF COALESCE(p_payment_plan_choice,'') NOT IN ('auto','full','installments') THEN
    RAISE EXCEPTION 'payment_plan_choice_invalid';
  END IF;
  -- issue #4522 — how add-ons on a v2 plan are paid (today | spread), carried
  -- on the cart lines so every caller and wrapper keeps its signature.
  v_addon_mode:=public.issue_4522_lines_addon_payment_mode(p_lines);
  IF p_lines IS NULL OR jsonb_typeof(p_lines)<>'array' OR jsonb_array_length(p_lines)=0 THEN
    RAISE EXCEPTION 'ticket_lines_required';
  END IF;

  SELECT e.id,e.brand_id,e.visibility,e.status,e.deleted_at,e.event_type,e.timezone
    INTO v_event FROM public.events e WHERE e.id=p_event_id;
  IF NOT FOUND OR v_event.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'event_not_found'; END IF;
  IF v_event.visibility NOT IN ('public','hidden')
     OR v_event.status NOT IN ('scheduled','live') THEN RAISE EXCEPTION 'event_not_selling'; END IF;
  -- issue #4522 G-6 — a trip stops taking bookings when its departure day
  -- begins in its zone; other events when their last occurrence has ended.
  IF (v_event.event_type='trip' AND public.issue_4522_trip_booking_closed(p_event_id))
     OR (v_event.event_type IS DISTINCT FROM 'trip'
     AND EXISTS(SELECT 1 FROM public.event_dates d WHERE d.event_id=p_event_id)
     AND NOT EXISTS(SELECT 1 FROM public.event_dates d WHERE d.event_id=p_event_id AND d.end_at>now())) THEN
    RAISE EXCEPTION 'event_already_ended';
  END IF;

  IF p_link_token_hash IS NOT NULL THEN
    SELECT l.* INTO v_link FROM public.ticket_type_links l WHERE l.token_hash=p_link_token_hash;
    IF NOT FOUND THEN RAISE EXCEPTION 'link_not_found'; END IF;
    IF v_link.event_id<>p_event_id OR v_link.kind<>'private_ticket' THEN
      RAISE EXCEPTION 'not_a_private_ticket_link';
    END IF;
    v_state:=public.issue_3827_link_state(v_link,now());
    IF v_state<>'active' THEN
      RAISE EXCEPTION '%',CASE v_state WHEN 'revoked' THEN 'link_revoked'
        WHEN 'expired' THEN 'link_expired' WHEN 'full' THEN 'link_full' ELSE v_state END;
    END IF;
    FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      IF (v_line->>'ticketTypeId')::uuid<>v_link.ticket_type_id THEN
        RAISE EXCEPTION 'link_tier_mismatch';
      END IF;
      v_units:=v_units+public.issue_3281_line_qty_sum(v_line);
    END LOOP;
    IF v_units<=0 THEN RAISE EXCEPTION 'invalid_request'; END IF;
    IF v_link.max_uses IS NOT NULL
       AND public.issue_3827_link_uses_taken(v_link.id)+v_units>v_link.max_uses THEN
      RAISE EXCEPTION 'link_full';
    END IF;
    PERFORM set_config('mingla.ticket_link_id',v_link.id::text,true);
  END IF;

  v_ctx:=public.issue_3872_checkout_day_context(
    p_event_id,p_event_date_ids,p_booked_start_at,p_booked_end_at);
  v_expires_at:=CASE WHEN COALESCE(p_queued,false) THEN 'infinity'::timestamptz
    ELSE now()+interval '30 minutes' END;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    -- issue #3281 — quote and create-session refuse the same lines.
    v_line_days:=public.issue_3281_assert_line_days(
      (v_line->>'ticketTypeId')::uuid,
      CASE WHEN jsonb_typeof(v_line->'byDate')='object' THEN v_line->'byDate' ELSE NULL END,
      ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(v_ctx->'dayIds')='array' THEN v_ctx->'dayIds' ELSE '[]'::jsonb END)),
      v_ctx->>'pricingMode');
    -- Same rules as create-session: byDate is already expanded per date.
    v_line_ctx:=v_ctx;
    IF jsonb_typeof(v_line->'byDate')='object' THEN
      IF v_ctx->>'pricingMode'='all_days' THEN
        RAISE EXCEPTION 'by_date_not_supported_for_all_days';
      END IF;
      IF COALESCE((v_ctx->>'dayCount')::integer,0)=0 OR EXISTS(
        SELECT 1 FROM jsonb_object_keys(v_line->'byDate') AS k
        WHERE NOT (k::uuid=ANY(ARRAY(
          SELECT jsonb_array_elements_text(v_ctx->'dayIds')::uuid)))
      ) THEN
        RAISE EXCEPTION 'ticket_quantity_invalid';
      END IF;
      v_line_ctx:=v_ctx||jsonb_build_object('dayMultiplier',1);
    END IF;
    v_price:=public.issue_3872_ticket_line_price(
      p_event_id,(v_line->>'ticketTypeId')::uuid,
      public.issue_3281_line_qty_sum(v_line),v_line_ctx,v_expires_at,p_booked_party_size);
    v_line_currency:=NULLIF(v_price->>'currency','');
    -- #4830: the server's free tickets for this line (dates included).
    v_lctx:=public.issue_4830_line_ctx(v_line,to_jsonb(v_line_days),v_ctx,(v_price->>'quantity')::integer);
    v_fu:=public.issue_4830_free_units((v_line->>'ticketTypeId')::uuid,(v_lctx->>'paidQty')::integer,
      jsonb_build_object('email',NULLIF(lower(btrim(p_buyer_email)),''),'phone',p_buyer_phone_e164,'userId',p_buyer_user_id),
      now(),false,v_lctx);
    IF v_fu->>'discountId' IS NOT NULL THEN
      v_free:=COALESCE(v_free,'{}'::jsonb)||jsonb_build_object(((v_line->>'ticketTypeId')::uuid)::text,v_fu);
    END IF;
    IF v_line_currency IS NULL THEN
      v_saw_null_currency:=true;
    ELSIF v_currency IS NULL THEN
      v_currency:=v_line_currency::character(3);
    ELSIF trim(v_currency)<>v_line_currency THEN
      RAISE EXCEPTION 'mixed_currency_cart';
    END IF;
    v_items:=v_items||jsonb_build_array(jsonb_build_object(
      'ticketTypeId',v_price->'ticketTypeId','ticketName',v_price->>'ticketName',
      'quantity',(v_price->>'quantity')::integer,
      'unitPriceCents',(v_price->>'unitPriceCents')::integer,
      'listUnitPriceCents',(v_price->>'unitPriceCents')::integer,
      'discountCents',0,'totalCents',(v_price->>'totalCents')::integer,
      'admitsCount',(v_price->>'admitsCount')::integer,
      'valueScale',(v_price->>'valueScale')::integer,
      'countScale',(v_price->>'countScale')::integer,
      'discountsAllowed',(v_price->>'discountsAllowed')::boolean,
      'priceBasis',v_price->>'priceBasis','isFree',(v_price->>'isFree')::boolean,
      'applied','[]'::jsonb));
  END LOOP;

  v_code:=NULLIF(upper(regexp_replace(btrim(COALESCE(p_discount_code,'')),'[\s-]','','g')),'');
  IF v_code IS NOT NULL AND (length(v_code)>32 OR v_code!~'^[A-Z0-9]+$') THEN
    RAISE EXCEPTION 'discount_code_invalid';
  END IF;
  v_buyer:=jsonb_build_object('email',NULLIF(lower(btrim(p_buyer_email)),''),
    'phone',p_buyer_phone_e164,'userId',p_buyer_user_id);
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'lineRef',i->>'ticketTypeId','itemKind','ticket_type','itemId',i->'ticketTypeId',
    'listingId',p_event_id,'listingKind',v_event.event_type,
    'listUnitMinor',(i->>'listUnitPriceCents')::integer,'qty',(i->>'quantity')::integer,
    'valueScale',(i->>'valueScale')::integer,'countScale',(i->>'countScale')::integer,
    'allowed',(i->>'discountsAllowed')::boolean AND NOT (i->>'isFree')::boolean,
    'tz',COALESCE(v_event.timezone,'UTC'),
    'excludeKinds',public.issue_4830_line_exclusions((i->>'ticketTypeId')::uuid,now())) ORDER BY ord),'[]'::jsonb)
    INTO v_engine_lines FROM jsonb_array_elements(v_items) WITH ORDINALITY a(i,ord);
  v_candidates:=public.issue_3872_discount_candidates(
    v_event.brand_id,v_engine_lines,v_code,v_buyer,now());
  v_quote:=public.issue_3872_discount_apply(jsonb_build_object(
    'currency',trim(v_currency),'at',now(),'queued',COALESCE(p_queued,false),
    'lines',v_engine_lines,'automatics',v_candidates->'automatics',
    'code',v_candidates->'code','codeLookup',v_candidates->>'codeLookup'));
  SELECT COALESCE(jsonb_agg(i||jsonb_build_object(
    'unitPriceCents',(q->>'netUnitMinor')::integer,
    'totalCents',(q->>'lineNetMinor')::integer,
    'discountCents',(q->>'lineDiscountMinor')::integer,
    'unitsCounted',(q->>'unitsCounted')::integer,
    'applied',q->'applied') ORDER BY ord),'[]'::jsonb)
    INTO v_items
    FROM jsonb_array_elements(v_items) WITH ORDINALITY a(i,ord)
    JOIN jsonb_array_elements(v_quote->'lines') q ON q->>'lineRef'=i->>'ticketTypeId';
  IF v_saw_null_currency AND v_currency IS NOT NULL
     AND (v_quote->>'netSubtotalMinor')::bigint>0 THEN RAISE EXCEPTION 'mixed_currency_cart'; END IF;
  IF (v_quote->>'netSubtotalMinor')::bigint>0 AND v_currency IS NULL THEN
    RAISE EXCEPTION 'event_currency_required';
  END IF;

  v_plan:=public.issue_3872_plan_due_today(p_event_id,v_items,p_payment_plan_choice);
  -- issue #3281 — extras, priced after discounts and never on a plan.
  v_extras:=public.issue_3281_price_extras(p_event_id,p_lines,
    ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(v_ctx->'dayIds')='array' THEN v_ctx->'dayIds' ELSE '[]'::jsonb END)),false);
  IF jsonb_array_length(v_extras->'items')>0 THEN
    IF (v_extras->>'totalCents')::integer>0 AND (v_quote->>'netSubtotalMinor')::bigint=0
       AND NOT public.issue_3281_add_on_switch('free_parent_enabled') THEN
      RAISE EXCEPTION 'extras_need_paid_ticket';
    END IF;
    -- issue #3281 S4 — free tickets carrying paid add-ons take the event's currency.
    IF (v_extras->>'totalCents')::bigint>0 AND v_currency IS NULL AND public.issue_3281_add_on_switch('free_parent_enabled') THEN
      SELECT e.currency INTO v_currency FROM public.events e WHERE e.id=p_event_id;
      IF v_currency IS NULL THEN RAISE EXCEPTION 'event_currency_required'; END IF;
    END IF;
    IF v_plan->'installmentSchedule' IS NOT NULL AND v_plan->'installmentSchedule'<>'null'::jsonb THEN
      -- issue #4522 — add-ons ride only a v2 plan, and only with #3281's plan switch on.
      IF COALESCE((v_plan->>'planVersion')::integer,1)<>2
         OR NOT public.issue_3281_add_on_switch('plan_enabled') THEN
        RAISE EXCEPTION 'extras_not_on_installments';
      END IF;
      v_plan:=public.issue_4522_plan_cart_v2(p_event_id,v_items,p_payment_plan_choice,now(),
        v_extras,COALESCE(v_addon_mode,'today'));
    END IF;
  END IF;
  -- issue #4522 — what a v2 plan would look like on this booking day, so a
  -- client asking for `full` still learns the plan's availability first.
  IF NOT (v_plan ? 'planVersion') AND public.issue_4522_cart_has_v2(p_event_id,v_items) THEN
    v_preview:=public.issue_4522_plan_cart_v2(p_event_id,v_items,'auto',now(),v_extras,
      COALESCE(v_addon_mode,'today'));
  ELSIF v_plan ? 'planVersion' THEN
    v_preview:=v_plan;
  END IF;
  -- #4830: the server's free tickets per line (display + digest only; the
  -- buyer picks paid tickets and nothing here changes a price).
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ticketTypeId',i->'ticketTypeId','ticketName',i->>'ticketName',
    'quantity',(i->>'quantity')::integer,
    'listUnitCents',(i->>'listUnitPriceCents')::integer,
    'netUnitCents',(i->>'unitPriceCents')::integer,
    'lineListCents',(i->>'listUnitPriceCents')::integer*(i->>'quantity')::integer,
    'lineNetCents',(i->>'totalCents')::integer,
    'discountCents',(i->>'discountCents')::integer,
    'discounts',COALESCE(i->'applied','[]'::jsonb))
    || CASE WHEN v_free ? (i->>'ticketTypeId')
         THEN jsonb_build_object('free',public.issue_4830_quote_free(v_free->(i->>'ticketTypeId')))
         ELSE '{}'::jsonb END ORDER BY ord),'[]'::jsonb)
    INTO v_result FROM jsonb_array_elements(v_items) WITH ORDINALITY a(i,ord);
  IF p_link_token_hash IS NOT NULL THEN PERFORM set_config('mingla.ticket_link_id','',true); END IF;
  RETURN jsonb_build_object(
    'currency',trim(v_currency),'lines',v_result,
    'listSubtotalCents',(v_quote->>'listSubtotalMinor')::bigint+(v_extras->>'totalCents')::bigint,
    'discountCents',(v_quote->>'discountMinor')::bigint,
    'netSubtotalCents',(v_quote->>'netSubtotalMinor')::bigint+(v_extras->>'totalCents')::bigint,
    'dueTodayNetCents',(v_plan->>'dueTodayNetCents')::bigint+(v_extras->>'totalCents')::bigint
      -COALESCE((v_plan->>'addonScheduledCents')::bigint,0),
    'dueTodayListCents',(v_plan->>'dueTodayListCents')::bigint+(v_extras->>'totalCents')::bigint
      -COALESCE((v_plan->>'addonScheduledCents')::bigint,0),
    'extras',v_extras->'items','extrasTotalCents',(v_extras->>'totalCents')::bigint,
    'installmentSchedule',v_plan->'installmentSchedule',
    'discounts',v_quote->'applied','codeOutcome',v_quote->'codeOutcome',
    'notices',v_quote->'notices','quoteDigest',public.issue_3281_quote_digest(public.issue_4830_free_digest(v_quote->>'digest',v_free),v_extras),
    'quoteListDigest',v_quote->>'listDigest')
    -- issue #4522 — present only when the cart has a v2 plan line.
    || CASE WHEN v_preview IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'paymentPlanV2',jsonb_build_object(
        'availability',v_preview->'availability','countOffered',v_preview->'countOffered',
        'countGiven',v_preview->'countGiven','finalDueAt',v_preview->'finalDueAt',
        'installmentSchedule',v_preview->'installmentSchedule'),
      'addonPaymentMode',v_plan->'addonPaymentMode') END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_1930_ticket_checkout_create_session_base(p_event_id uuid, p_buyer_user_id uuid, p_buyer_name text, p_buyer_email text, p_buyer_phone_e164 text, p_marketing_opt_in boolean, p_lines jsonb, p_idempotency_key text, p_expires_at timestamp with time zone, p_application_fee_amount_cents integer DEFAULT 0, p_payment_plan_choice text DEFAULT 'auto'::text, p_event_date_ids uuid[] DEFAULT NULL::uuid[], p_booked_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_booked_end_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_booked_party_size integer DEFAULT NULL::integer, p_discount_code text DEFAULT NULL::text, p_expected_quote_digest text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_existing record;
  v_event record;
  v_session_id uuid;
  v_status text;
  v_currency character(3);
  v_total integer := 0;
  v_line jsonb;
  v_ticket_type record;
  v_qty integer;
  v_sold integer;
  v_reserved integer;
  v_items jsonb := '[]'::jsonb;
  v_stripe_account_id text;
  v_is_trip boolean := false;
  v_line_count int := 0;
  -- META-ORCH-1174 B1: per-line installment locals. v_first_ticket_type_id is
  -- retained for compatibility but the schedule is now computed PER LINE in a
  -- second loop, not off the first tier only.
  v_first_ticket_type_id uuid := NULL;
  v_tier_metadata jsonb;
  v_installments_input jsonb;
  v_deposit_pct numeric;
  v_inst_array jsonb;
  v_inst_count int;
  v_inst_item jsonb;
  v_inst_ord int;
  v_inst_pct numeric;
  v_inst_days int;
  v_inst_fixed text;
  v_pct_sum numeric := 0;
  v_line_total bigint;          -- THIS line's total (price_cents × qty)
  v_line_deposit_cents bigint;  -- THIS line's deposit
  v_line_running bigint;        -- THIS line's running installment total
  v_inst_amount bigint;
  v_inst_due timestamptz;
  v_now timestamptz := now();
  v_i int;
  -- Aggregate accumulators across all lines:
  v_due_today_cents bigint := 0;          -- Σ deposits + Σ non-plan full
  v_any_installments boolean := false;    -- did ANY line produce a schedule?
  v_unioned jsonb := '[]'::jsonb;         -- all lines' raw installment entries
  v_full_price_cents bigint := 0;         -- Σ of all line totals (the trip total)
  v_unit_price bigint;
  v_admits integer;
  v_basis text;
  v_blocks integer;
  -- issue #1014: a NULL-currency (free-only) event's tickets carry NULL
  -- currency; track whether the cart saw one so mixing raises ONLY on money.
  v_saw_null_currency boolean := false;
  -- issue #2160 DELTA 2 of 6 — the day set, the mode, and the multiplier.
  v_day_ids uuid[];
  v_day_count integer := 0;
  v_pricing_mode text := 'per_day';
  v_day_multiplier integer := 1;
  v_qty_raw integer;
  v_cart_qty_for_type integer;
  v_day_id uuid;
  -- issue #3313: whether a day must be chosen, and capacity per night.
  v_day_choice jsonb;
  v_per_occurrence boolean := false;
  v_line_days uuid[]; -- issue #3281: this ticket's chosen dates, NULL for All dates
  v_night_taken integer;
  -- issue #3281 R3 — effective booked window (may bind fixed-slot opening).
  v_booked_start timestamptz := p_booked_start_at;
  v_booked_end timestamptz := p_booked_end_at;
  v_open_daily boolean := false;
  v_ctx jsonb;
  v_price jsonb;
  v_plan jsonb;
  v_code text;
  v_engine_lines jsonb := '[]'::jsonb;
  v_candidates jsonb;
  v_quote jsonb;
  v_extras jsonb;
  v_extras_total integer := 0;
  v_buyer jsonb;
  v_candidate_ids uuid[];
  v_queued boolean := false;
  v_list_total bigint := 0;
  v_list_due_today bigint := 0;
  v_ap jsonb;
  -- issue #3281 PR10 — optional per-date quantities on a line
  v_by_date jsonb;
  v_date_qty integer;
  v_ctx_price jsonb;
  v_sum integer;
  v_addon_mode text;
  -- #4830 Buy X, get Y free.
  v_line_days_map jsonb := '{}'::jsonb;
  v_lctx jsonb;
  v_fu jsonb;
  v_free jsonb;
  v_free_tt uuid;
  v_free_items jsonb := '[]'::jsonb;
  v_free_qty integer;
  v_paid_item_id uuid;
BEGIN
  IF COALESCE(p_payment_plan_choice, '') NOT IN ('auto', 'full', 'installments') THEN
    RAISE EXCEPTION 'payment_plan_choice_invalid';
  END IF;
  -- issue #4522 — how add-ons on a v2 plan are paid (today | spread), carried
  -- on the cart lines so every caller and wrapper keeps its signature.
  v_addon_mode := public.issue_4522_lines_addon_payment_mode(p_lines);

  IF p_buyer_phone_e164 IS NULL OR p_buyer_phone_e164 !~ '^\+[1-9][0-9]{1,14}$' THEN
    RAISE EXCEPTION 'buyer_phone_required';
  END IF;

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'ticket_lines_required';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.ticket_checkout_sessions
   WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.status IN ('paid_completed','free_completed','failed','expired')
       OR v_existing.expires_at < now() THEN
      UPDATE public.ticket_checkout_sessions
         SET idempotency_key = idempotency_key || ':tombstone:' || id::text,
             status = CASE
               WHEN status IN ('paid_completed','free_completed','failed','expired') THEN status
               ELSE 'expired'
             END,
             failed_at = CASE
               WHEN status IN ('paid_completed','free_completed','failed','expired') THEN failed_at
               WHEN status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect')
                 AND expires_at < now() THEN now()
               ELSE failed_at
             END,
             updated_at = now()
       WHERE id = v_existing.id;
    ELSE
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'ticketTypeId', i.ticket_type_id,
        'ticketName', i.ticket_name_at_purchase,
        'quantity', i.quantity,
        'unitPriceCents', i.unit_price_cents,
        'listUnitPriceCents', COALESCE(i.list_unit_price_cents,i.unit_price_cents),
        'discountCents', i.discount_cents,
        'totalCents', i.total_cents,
        'applied', i.applied_discounts
      ) ORDER BY i.created_at), '[]'::jsonb)
        INTO v_items
        FROM public.ticket_checkout_session_items i
       WHERE i.checkout_session_id = v_existing.id
         AND i.free_with_item_id IS NULL;  -- #4830: paid lines only

      RETURN jsonb_build_object(
        'checkoutSessionId', v_existing.id,
        'eventId', v_existing.event_id,
        'brandId', v_existing.brand_id,
        'status', v_existing.status,
        'totalCents', v_existing.total_cents,
        'subtotalCents', v_existing.total_cents,
        'listSubtotalCents', COALESCE(v_existing.list_subtotal_cents,v_existing.total_cents),
        'discountCents', v_existing.discount_cents,
        'currency', trim(v_existing.currency),
        'stripeAccountId', v_existing.stripe_account_id,
        'orderId', v_existing.order_id,
        'items', v_items,
        'lineItems', v_items,
        'installmentSchedule', v_existing.installment_schedule,
        'extras', public.issue_3281_session_extras(v_existing.id)->'items',
        'extrasTotalCents', (public.issue_3281_session_extras(v_existing.id)->>'totalCents')::integer
      );
    END IF;
  END IF;

  SELECT e.id, e.brand_id, e.visibility, e.status, e.deleted_at, e.event_type,
         e.capacity_scope, e.booking_spacing_minutes, e.is_recurring, e.recurrence_rules,
         s.stripe_account_id, s.charges_enabled,
         b.payment_provider
    INTO v_event
    FROM public.events e
    JOIN public.brands b ON b.id = e.brand_id
    LEFT JOIN public.stripe_connect_accounts s
      ON s.brand_id = e.brand_id
     AND s.detached_at IS NULL
   WHERE e.id = p_event_id
   FOR SHARE OF e;

  IF NOT FOUND OR v_event.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;
  IF v_event.visibility NOT IN ('public', 'hidden') OR NOT (v_event.status = ANY (ARRAY['scheduled'::text, 'live'::text])) THEN
    RAISE EXCEPTION 'event_not_selling';
  END IF;

  -- ══ issue #2562 — AN EVENT THAT HAS ALREADY HAPPENED CANNOT BE SOLD ═══
  --
  -- Before this, NOTHING on the reservation path asked whether the event was
  -- over. `event_not_selling` above checks `events.status`, and a finished
  -- event is still `scheduled` — status describes the LISTING, not the clock.
  -- The only thing standing between a guest and paying for a past event was an
  -- OPTIONAL per-tier `sale_end_at`, and six live tiers do not have one.
  --
  -- Proven against production before this guard existed: a checkout session for
  -- FIFA Grill Night — last occurrence ended 2026-07-26 — came back
  -- `status=requires_payment total=2000 currency=USD`, a month after the event.
  -- The buyer web blocked it; the Explorer app offered "Buy ticket"; the server
  -- accepted. A guarantee cannot rest on an optional field being filled in.
  --
  -- SCOPE, and both halves are deliberate:
  --   * Only fires when the event HAS occurrences. No rows means we do not know
  --     when it is, and refusing on unknown would be a different bug — one live
  --     event legitimately carries none.
  --   * `end_at > now()` allows an event that is CURRENTLY RUNNING, so walk-up
  --     sales during the event still work. It refuses only once every occurrence
  --     has finished.
  --
  -- This is the EVENT-level backstop. #2160's `occurrence_not_available` already
  -- refuses an individual chosen day that has passed; that guard only runs when
  -- the guest sent a day set, which is exactly why this one is needed too.
  --
  -- DELETE THIS BLOCK and a past event becomes payable again.
  -- issue #4522 G-6 — a trip stops taking bookings when its departure day
  -- begins in its zone (issue_4522_trip_booking_closed); the occurrence rule
  -- below stays for every other event.
  IF (v_event.event_type = 'trip' AND public.issue_4522_trip_booking_closed(p_event_id))
     OR (v_event.event_type IS DISTINCT FROM 'trip'
     AND EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.event_dates d
        WHERE d.event_id = p_event_id AND d.end_at > now()
     )) THEN
    RAISE EXCEPTION 'event_already_ended';
  END IF;

  v_is_trip := v_event.event_type = 'trip';
  v_session_id := gen_random_uuid();

  -- #3872 TC-7: the base and quote share the same day/window owner.
  v_ctx := public.issue_3872_checkout_day_context(
    p_event_id,p_event_date_ids,p_booked_start_at,p_booked_end_at);
  SELECT ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(v_ctx->'dayIds')='array' THEN v_ctx->'dayIds' ELSE '[]'::jsonb END
  )) INTO v_day_ids;
  v_day_count := COALESCE((v_ctx->>'dayCount')::integer,0);
  v_per_occurrence := COALESCE((v_ctx->>'perOccurrence')::boolean,false);
  v_pricing_mode := COALESCE(v_ctx->>'pricingMode','per_day');
  v_day_multiplier := COALESCE((v_ctx->>'dayMultiplier')::integer,1);
  v_booked_start := NULLIF(v_ctx->>'bookedStart','')::timestamptz;
  v_booked_end := NULLIF(v_ctx->>'bookedEnd','')::timestamptz;

  -- ══ issue #2462 — CANONICAL LOCK ORDER, TAKEN BEFORE PASS 1 ═══════════
  -- Pass 1 below takes `SELECT … FROM ticket_types … FOR UPDATE` once per
  -- line, in the order the CLIENT sent them, because
  -- `jsonb_array_elements(p_lines)` has no ORDER BY. The cart appends lines in
  -- the order the buyer TAPPED them (CartContext.tsx:290-292), so two guests
  -- who add the same two ticket types in opposite orders take the same two row
  -- locks in opposite orders and DEADLOCK. Postgres kills one; the RPC raises;
  -- the guest is told "Nothing was reserved — please try again". It can only
  -- happen under concurrency, on a multi-ticket-type cart, which is why it
  -- never reproduces in testing.
  --
  -- Proven on production: lines sent as [Day 2, Day 1] were processed
  -- [Day 2, Day 1] — lock order follows the client array verbatim.
  --
  -- Taking every lock ONCE here, ordered by primary key, makes the order
  -- total and identical for every caller. Pass 1's per-line FOR UPDATE then
  -- re-acquires a lock this transaction already holds, which is a no-op, so
  -- NOTHING below changes — including the order line items are inserted in,
  -- which the response's `items` array and its tests depend on.
  --
  -- DELETE THIS BLOCK and the deadlock returns under load.
  PERFORM 1
     FROM public.ticket_types tt
    WHERE tt.id IN (
            SELECT DISTINCT (l ->> 'ticketTypeId')::uuid
              FROM jsonb_array_elements(p_lines) AS l
             WHERE (l ->> 'ticketTypeId') IS NOT NULL
          )
      AND tt.event_id = p_event_id
      AND tt.deleted_at IS NULL
    ORDER BY tt.id
      FOR UPDATE;

  -- ---------------- Pass 1: validate lines + build line items (UNCHANGED). ----------------
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
  LOOP
    v_line_count := v_line_count + 1;
    v_by_date := CASE
      WHEN jsonb_typeof(v_line -> 'byDate') = 'object' THEN v_line -> 'byDate'
      ELSE NULL
    END;
    IF v_by_date IS NOT NULL THEN
      -- Optional byDate only applies under per_day minting. all_days mints one
      -- pass entitled to every chosen day — per-date counts would be ignored
      -- and silently wrong. Reject at create so finalize never sees this shape.
      IF v_pricing_mode = 'all_days' THEN
        RAISE EXCEPTION 'by_date_not_supported_for_all_days';
      END IF;
      -- Optional byDate: quantity is the sum over chosen days; pricing skips the
      -- day multiplier (already expanded). Zero on a date is allowed; any
      -- non-zero must sit in [min, max] once the tier is loaded below.
      v_sum := 0;
      IF v_day_count = 0 THEN
        RAISE EXCEPTION 'ticket_quantity_invalid';
      END IF;
      FOREACH v_day_id IN ARRAY v_day_ids LOOP
        IF NOT (v_by_date ? v_day_id::text) THEN
          CONTINUE;
        END IF;
        v_date_qty := COALESCE((v_by_date ->> v_day_id::text)::integer, 0);
        IF v_date_qty < 0 THEN
          RAISE EXCEPTION 'ticket_quantity_invalid';
        END IF;
        v_sum := v_sum + v_date_qty;
      END LOOP;
      -- Reject unknown byDate keys outside the chosen set.
      IF EXISTS (
        SELECT 1
          FROM jsonb_object_keys(v_by_date) AS key
         WHERE NOT (key::uuid = ANY (v_day_ids))
      ) THEN
        RAISE EXCEPTION 'ticket_quantity_invalid';
      END IF;
      v_qty_raw := v_sum;
      v_ctx_price := v_ctx || jsonb_build_object('dayMultiplier', 1);
    ELSE
      v_qty_raw := COALESCE((v_line ->> 'quantity')::integer, 0);
      v_ctx_price := v_ctx;
    END IF;
    v_qty := v_qty_raw;
    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'ticket_quantity_invalid';
    END IF;

    SELECT *
      INTO v_ticket_type
      FROM public.ticket_types
     WHERE id = (v_line ->> 'ticketTypeId')::uuid
       AND event_id = p_event_id
       AND deleted_at IS NULL
     FOR UPDATE;

    -- issue #3281 — a day-limited ticket only sells on its own dates.
    v_line_days := public.issue_3281_assert_line_days(
      v_ticket_type.id, v_by_date, v_day_ids, v_pricing_mode);
    v_line_days_map := v_line_days_map || jsonb_build_object(v_ticket_type.id::text, to_jsonb(v_line_days));

    -- Per-date min/max when byDate is present (decision 8).
    IF v_by_date IS NOT NULL THEN
      FOREACH v_day_id IN ARRAY v_day_ids LOOP
        v_date_qty := COALESCE((v_by_date ->> v_day_id::text)::integer, 0);
        IF v_date_qty = 0 THEN
          CONTINUE;
        END IF;
        IF v_date_qty < v_ticket_type.min_purchase_qty THEN
          RAISE EXCEPTION 'ticket_quantity_below_min';
        END IF;
        IF v_ticket_type.max_purchase_qty IS NOT NULL
           AND v_date_qty > v_ticket_type.max_purchase_qty THEN
          RAISE EXCEPTION 'ticket_quantity_above_max';
        END IF;
      END LOOP;
    END IF;

    v_price := public.issue_3872_ticket_line_price(
      p_event_id,v_ticket_type.id,v_qty_raw,v_ctx_price,p_expires_at,p_booked_party_size);
    v_qty := (v_price->>'quantity')::integer;
    -- #3872: quantity already includes the shared day multiplier.
    -- META-ORCH-1174 B1 — PER-PACKAGE capacity (DEC-1174-D): each ticket_type's
    -- own quantity_total is its own cap. This was already correct (per-line),
    -- and is the only capacity model multi-package needs.
    IF NOT v_ticket_type.is_unlimited THEN
      -- issue #2491 C2 step 3 — THE COUNTER, not the count.
      -- Was: COUNT(*) over public.tickets, measured at 18.71 ms per call once a
      -- ticket type holds 100k rows, executed INSIDE the serialized critical
      -- section so every other buyer waits behind it. Now a column read.
      -- sold_count is maintained by issue_2491_tickets_counters, which fires on
      -- INSERT, DELETE and UPDATE OF (status, ticket_type_id) — precisely the
      -- columns this formula reads — and RECOMPUTES from
      -- issue_2491_derived_sold rather than incrementing. Its only failure mode
      -- is structural (the trigger removed), never gradual, and 288 consecutive
      -- shadow observations over 77.7 h reported zero drift across 699 sales.
      -- ══ issue #3313 — CAPACITY PER NIGHT ON A RECURRING EVENT (Seth) ═══
      -- quantity_total is the capacity of EACH night, not of the whole run.
      -- For every chosen night: places already taken that night (sold + held,
      -- issue_3313_ticket_type_occurrence_taken — the ONE per-night counter,
      -- also used by the public reader's `remaining`) plus this cart's raw
      -- quantity of the type must fit. per_day stores quantity x D and mints q
      -- passes per night; all_days mints q passes valid on every chosen night;
      -- both consume q places per night. Every other event keeps the shared
      -- check below, verbatim.
      -- DELETE THIS BRANCH and a recurring event's 60 places are shared by
      -- every night of the run.
      -- issue #3281 — a day-limited ticket's capacity is per date, on its own
      -- dates only. All dates tickets keep the shared check below.
      IF (v_per_occurrence OR v_line_days IS NOT NULL) AND v_day_count > 0 THEN
        IF v_ticket_type.quantity_total IS NOT NULL THEN
          FOREACH v_day_id IN ARRAY COALESCE(v_line_days, v_day_ids) LOOP
            SELECT COALESCE(SUM(public.issue_3281_line_qty_for_date(l, v_day_id)), 0)::integer
              INTO v_cart_qty_for_type
              FROM jsonb_array_elements(p_lines) AS l
             WHERE (l ->> 'ticketTypeId')::uuid = v_ticket_type.id;
            v_night_taken := public.issue_3313_ticket_type_occurrence_taken(
              v_ticket_type.id, v_day_id
            );
            IF v_night_taken + v_cart_qty_for_type > v_ticket_type.quantity_total THEN
              RAISE EXCEPTION 'ticket_capacity_exceeded'
                USING DETAIL = v_day_id::text;
            END IF;
          END LOOP;
        END IF;
      ELSIF v_event.event_type = 'experience'
            AND COALESCE(v_event.capacity_scope, 'total') IN ('per_day', 'per_start') THEN
        -- Scoped counters are enforced in the R3 block below; skip lifetime.
        NULL;
      ELSE
      -- (the shared check, verbatim from 20270609002879)
      SELECT tt2.sold_count
        INTO v_sold
        FROM public.ticket_types tt2
       WHERE tt2.id = v_ticket_type.id;

      SELECT COALESCE(SUM(i.quantity), 0)::integer
        INTO v_reserved
        FROM public.ticket_checkout_session_items i
        JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
       WHERE i.ticket_type_id = v_ticket_type.id
         AND s.expires_at > now()
         AND s.status IN ('pending_free', 'requires_payment', 'processing_payment', 'awaiting_web_redirect');

      -- ══ issue #2160 DELTA 5 of 6 — CAPACITY AGGREGATES PER TICKET TYPE ═
      -- THIS ONE PROTECTS MONEY. The pre-#2160 check compared
      -- `v_sold + v_reserved + v_qty` where v_qty is THIS LINE alone, and
      -- the current session's own items are inserted AFTER this loop — so a
      -- second line of the SAME ticket_type in the same cart was invisible
      -- to the first line's check and both passed independently.
      --
      -- Honest scoping: under the amendment's session-level day set, lines
      -- are never expanded, so multi-day does NOT create this shape. The
      -- hole is real but LATENT, exactly as it is today — this is hardening,
      -- not the load-bearing fix the pre-amendment spec described. It is
      -- kept because it is two lines inside a function being re-emitted
      -- anyway and any future feature that sends two lines of one type
      -- (bundles, add-ons) walks straight into it.
      --
      -- DELETE THE AGGREGATION and a cart with two lines of a
      -- quantity_total=1 ticket type mints 2 tickets against a cap of 1.
      SELECT COALESCE(SUM(
          CASE
            WHEN jsonb_typeof(l -> 'byDate') = 'object' THEN
              public.issue_3281_line_qty_sum(l)
            ELSE
              COALESCE((l ->> 'quantity')::integer, 0) * v_day_multiplier
          END
        ), 0)::integer
        INTO v_cart_qty_for_type
        FROM jsonb_array_elements(p_lines) AS l
       WHERE (l ->> 'ticketTypeId')::uuid = v_ticket_type.id;

      IF v_ticket_type.quantity_total IS NOT NULL
         AND v_sold + v_reserved + v_cart_qty_for_type > v_ticket_type.quantity_total THEN
        RAISE EXCEPTION 'ticket_capacity_exceeded';
      END IF;
      END IF;
    END IF;

    -- issue #1014 delta (2): null-safe cart mixing. An all-NULL (all-free)
    -- cart never raises; two DIFFERENT non-null currencies always raise;
    -- null-vs-non-null mixing is checked AFTER the loop (raises only when
    -- the cart carries money — see the post-loop gate).
    IF v_ticket_type.currency IS NOT NULL THEN
      IF v_currency IS NULL THEN
        v_currency := v_ticket_type.currency;
      ELSIF v_currency IS DISTINCT FROM v_ticket_type.currency THEN
        RAISE EXCEPTION 'mixed_currency_cart';
      END IF;
    ELSE
      v_saw_null_currency := true;
    END IF;

    IF v_first_ticket_type_id IS NULL THEN
      v_first_ticket_type_id := v_ticket_type.id;
    END IF;

    -- #3872 TC-8: list unit and scaling come from the shared line owner.
    v_unit_price := (v_price->>'unitPriceCents')::bigint;
    v_admits := (v_price->>'admitsCount')::integer;
    v_basis := v_price->>'priceBasis';
    v_blocks := NULLIF(v_price->>'blocks','')::integer;

    -- issue #3281 R3 — capacity_scope counters (cart-aggregated like lifetime).
    -- Same byDate / day-multiplier expansion as the lifetime quantity_total
    -- gate above so experience scopes cannot under-count uneven carts.
    IF v_event.event_type = 'experience'
       AND v_ticket_type.quantity_total IS NOT NULL THEN
      SELECT COALESCE(SUM(
          CASE
            WHEN jsonb_typeof(l -> 'byDate') = 'object' THEN
              public.issue_3281_line_qty_sum(l)
            ELSE
              COALESCE((l ->> 'quantity')::integer, 0) * v_day_multiplier
          END
        ), 0)::integer
        INTO v_cart_qty_for_type
        FROM jsonb_array_elements(p_lines) AS l
       WHERE (l ->> 'ticketTypeId')::uuid = v_ticket_type.id;
      IF COALESCE(v_event.capacity_scope, 'total') = 'per_start'
         AND v_booked_start IS NOT NULL THEN
        IF public.issue_3281_ticket_type_slot_taken(
             v_ticket_type.id,
             CASE WHEN v_day_count = 1 THEN v_day_ids[1] ELSE NULL END,
             v_booked_start,
             COALESCE(
               v_booked_end,
               v_booked_start + make_interval(
                 mins => GREATEST(1, COALESCE(v_event.booking_spacing_minutes, 30))
               )
             ),
             NULL
           ) + v_cart_qty_for_type > v_ticket_type.quantity_total THEN
          RAISE EXCEPTION 'slot_full';
        END IF;
      ELSIF COALESCE(v_event.capacity_scope, 'total') = 'per_day'
         AND v_day_count = 1 THEN
        IF public.issue_3313_ticket_type_occurrence_taken(
             v_ticket_type.id, v_day_ids[1]
           ) + v_cart_qty_for_type > v_ticket_type.quantity_total THEN
          RAISE EXCEPTION 'ticket_capacity_exceeded';
        END IF;
      ELSIF v_booked_start IS NOT NULL THEN
        IF public.issue_3281_ticket_type_slot_taken(
             v_ticket_type.id,
             CASE WHEN v_day_count = 1 THEN v_day_ids[1] ELSE NULL END,
             v_booked_start,
             COALESCE(
               v_booked_end,
               v_booked_start + make_interval(
                 mins => GREATEST(1, COALESCE(v_event.booking_spacing_minutes, 30))
               )
             ),
             NULL
           ) + v_cart_qty_for_type > v_ticket_type.quantity_total THEN
          RAISE EXCEPTION 'slot_full';
        END IF;
      END IF;
    END IF;

    v_total := v_total + (v_unit_price * v_qty);
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'ticketTypeId', v_ticket_type.id,
      'ticketName', v_ticket_type.name,
      'quantity', v_qty,
      'unitPriceCents', v_unit_price,
      'listUnitPriceCents', v_unit_price,
      'discountCents', 0,
      'totalCents', v_unit_price * v_qty,
      'admitsCount', v_admits,
      'valueScale', (v_price->>'valueScale')::integer,
      'countScale', (v_price->>'countScale')::integer,
      'discountsAllowed', (v_price->>'discountsAllowed')::boolean,
      'priceBasis', v_price->>'priceBasis',
      'isFree', (v_price->>'isFree')::boolean,
      'applied', '[]'::jsonb
    ) || CASE
      WHEN v_by_date IS NOT NULL THEN jsonb_build_object('byDate', v_by_date)
      ELSE '{}'::jsonb
    END);
  END LOOP;

  -- The full trip total (Σ all line totals) — used for the persisted schedule's
  -- fullPriceCents (informational; the buyer-facing receipt shows the trip total).
  v_list_total := v_total;
  v_code := NULLIF(upper(regexp_replace(btrim(COALESCE(p_discount_code,'')),'[\s-]','','g')),'');
  IF v_code IS NOT NULL AND (length(v_code)>32 OR v_code!~'^[A-Z0-9]+$') THEN
    RAISE EXCEPTION 'discount_code_invalid';
  END IF;
  v_queued := p_expires_at='infinity'::timestamptz;
  v_buyer := jsonb_build_object('email',lower(btrim(p_buyer_email)),
    'phone',p_buyer_phone_e164,'userId',p_buyer_user_id);
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'lineRef',i->>'ticketTypeId','itemKind','ticket_type','itemId',i->'ticketTypeId',
    'listingId',p_event_id,'listingKind',v_event.event_type,
    'listUnitMinor',(i->>'listUnitPriceCents')::integer,'qty',(i->>'quantity')::integer,
    'valueScale',(i->>'valueScale')::integer,'countScale',(i->>'countScale')::integer,
    'allowed',(i->>'discountsAllowed')::boolean AND NOT (i->>'isFree')::boolean,
    'tz',COALESCE(v_ctx->>'eventTimezone','UTC'),
    'excludeKinds',public.issue_4830_line_exclusions((i->>'ticketTypeId')::uuid,now())) ORDER BY ord),'[]'::jsonb)
    INTO v_engine_lines FROM jsonb_array_elements(v_items) WITH ORDINALITY a(i,ord);
  v_candidates:=public.issue_3872_discount_candidates(
    v_event.brand_id,v_engine_lines,v_code,v_buyer,now());
  SELECT COALESCE(array_agg((x->>'id')::uuid),'{}'::uuid[]) INTO v_candidate_ids FROM (
    SELECT value x FROM jsonb_array_elements(v_candidates->'automatics')
    UNION ALL SELECT v_candidates->'code' WHERE v_candidates->'code' IS NOT NULL
  ) c;
  PERFORM public.issue_3872_lock_limited_discounts(v_candidate_ids);
  v_candidates:=public.issue_3872_discount_candidates(
    v_event.brand_id,v_engine_lines,v_code,v_buyer,now());
  v_quote:=public.issue_3872_discount_apply(jsonb_build_object(
    'currency',trim(v_currency),'at',now(),'queued',v_queued,'lines',v_engine_lines,
    'automatics',v_candidates->'automatics','code',v_candidates->'code',
    'codeLookup',v_candidates->>'codeLookup'));
  -- issue #3281 — extras: locked and priced after discounts, inside this hold.
  v_extras := public.issue_3281_price_extras(p_event_id, p_lines, v_day_ids, true);
  v_extras_total := (v_extras->>'totalCents')::integer;
  -- #4830 C-4: lock the cart's offers after the ticket_types rows, by id,
  -- then ask the server for each line's free tickets. Client counts are
  -- never read; block refuses the session (C-5).
  PERFORM 1 FROM public.brand_discounts d
    JOIN public.brand_discount_targets t ON t.discount_id = d.id
   WHERE d.kind = 'buy_x_get_y' AND d.deleted_at IS NULL
     AND t.target_kind = 'ticket_type'
     AND t.target_id IN (SELECT (x->>'ticketTypeId')::uuid FROM jsonb_array_elements(v_items) x)
   ORDER BY d.id
     FOR UPDATE OF d;
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    v_lctx := public.issue_4830_line_ctx(
      (SELECT l FROM jsonb_array_elements(p_lines) l
        WHERE (l->>'ticketTypeId')::uuid = (v_line->>'ticketTypeId')::uuid LIMIT 1),
      v_line_days_map -> ((v_line->>'ticketTypeId')::uuid)::text,
      v_ctx, (v_line->>'quantity')::integer);
    v_fu := public.issue_4830_free_units((v_line->>'ticketTypeId')::uuid,
      (v_lctx->>'paidQty')::integer, v_buyer, now(), true, v_lctx);
    CONTINUE WHEN v_fu->>'discountId' IS NULL;
    IF COALESCE((v_fu->>'blocked')::boolean, false) THEN
      RAISE EXCEPTION 'offer_free_no_room' USING DETAIL = v_line->>'ticketTypeId';
    END IF;
    v_free := COALESCE(v_free, '{}'::jsonb) || jsonb_build_object(
      ((v_line->>'ticketTypeId')::uuid)::text, v_fu || jsonb_build_object('ctx', v_lctx));
  END LOOP;
  IF p_expected_quote_digest IS NOT NULL
     AND p_expected_quote_digest IS DISTINCT FROM
       public.issue_3281_quote_digest(public.issue_4830_free_digest(v_quote->>'digest', v_free), v_extras) THEN
    RAISE EXCEPTION 'checkout_quote_changed';
  END IF;
  SELECT COALESCE(jsonb_agg(i || jsonb_build_object(
    'unitPriceCents',(q->>'netUnitMinor')::integer,
    'totalCents',(q->>'lineNetMinor')::integer,
    'discountCents',(q->>'lineDiscountMinor')::integer,
    'unitsCounted',(q->>'unitsCounted')::integer,
    'applied',q->'applied') ORDER BY ord),'[]'::jsonb)
    INTO v_items
    FROM jsonb_array_elements(v_items) WITH ORDINALITY a(i,ord)
    JOIN jsonb_array_elements(v_quote->'lines') q ON q->>'lineRef'=i->>'ticketTypeId';
  v_total := (v_quote->>'netSubtotalMinor')::integer;
  v_list_total := (v_quote->>'listSubtotalMinor')::bigint;
  v_full_price_cents := v_total;

  -- issue #1014 delta (2), post-loop leg: a cart mixing NULL-currency and
  -- currency-bearing tickets is legal ONLY when it carries no money (schema-
  -- impossible per-event today; defensive for cross-era rows).
  IF v_saw_null_currency AND v_currency IS NOT NULL AND v_total > 0 THEN
    RAISE EXCEPTION 'mixed_currency_cart';
  END IF;

  -- #3872 TC-12: net and list due-today totals share one plan owner.
  v_plan := public.issue_3872_plan_due_today(p_event_id,v_items,p_payment_plan_choice);
  v_total := (v_plan->>'dueTodayNetCents')::integer;
  v_list_due_today := (v_plan->>'dueTodayListCents')::bigint;
  v_any_installments := v_plan->'installmentSchedule' IS NOT NULL
    AND v_plan->'installmentSchedule'<>'null'::jsonb;
  v_unioned := v_plan->'installmentSchedule';
  IF jsonb_array_length(v_extras->'items') > 0 THEN
    IF v_extras_total > 0 AND v_full_price_cents = 0 AND NOT public.issue_3281_add_on_switch('free_parent_enabled') THEN
      RAISE EXCEPTION 'extras_need_paid_ticket';
    END IF;
    -- issue #3281 S4 — free tickets carrying paid add-ons take the event's currency
    -- (event_currency_required below still refuses when the event has none).
    IF v_extras_total > 0 AND v_currency IS NULL AND public.issue_3281_add_on_switch('free_parent_enabled') THEN
      SELECT e.currency INTO v_currency FROM public.events e WHERE e.id = p_event_id;
    END IF;
    IF v_any_installments THEN
      -- issue #4522 — add-ons ride only a v2 plan, and only with #3281's plan switch on.
      IF COALESCE((v_plan->>'planVersion')::integer, 1) <> 2
         OR NOT public.issue_3281_add_on_switch('plan_enabled') THEN
        RAISE EXCEPTION 'extras_not_on_installments';
      END IF;
      v_plan := public.issue_4522_plan_cart_v2(p_event_id, v_items, p_payment_plan_choice, now(),
        v_extras, COALESCE(v_addon_mode, 'today'));
      v_total := (v_plan->>'dueTodayNetCents')::integer;
      v_list_due_today := (v_plan->>'dueTodayListCents')::bigint;
      v_unioned := v_plan->'installmentSchedule';
    END IF;
    -- issue #4522 — spread add-ons already sit on the plan rows.
    v_total := v_total + v_extras_total - COALESCE((v_plan->>'addonScheduledCents')::integer, 0);
    v_list_due_today := v_list_due_today + v_extras_total
      - COALESCE((v_plan->>'addonScheduledCents')::bigint, 0);
    v_list_total := v_list_total + v_extras_total;
    v_full_price_cents := v_full_price_cents + v_extras_total;
  END IF;

  v_status := CASE WHEN v_total = 0 THEN 'pending_free' ELSE 'requires_payment' END;
  IF v_total > 0 AND v_event.payment_provider = 'stripe'
     AND (v_event.stripe_account_id IS NULL OR v_event.charges_enabled IS DISTINCT FROM true) THEN
    RAISE EXCEPTION 'stripe_account_not_ready';
  END IF;
  v_stripe_account_id := CASE
    WHEN v_total > 0 AND v_event.payment_provider = 'stripe' THEN v_event.stripe_account_id
    ELSE NULL
  END;

  -- issue #1014 delta (3): belt-and-braces — money never enters a session
  -- without a currency (unreachable given the (a) CHECKs: paid tickets always
  -- carry currency — but the RPC stays self-defending).
  IF v_total > 0 AND v_currency IS NULL THEN
    RAISE EXCEPTION 'event_currency_required';
  END IF;

  INSERT INTO public.ticket_checkout_sessions (
    id, event_id, brand_id, buyer_user_id, buyer_name, buyer_email, buyer_phone_e164,
    marketing_opt_in, list_subtotal_cents, discount_cents,
    subtotal_cents, application_fee_amount_cents, total_cents,
    currency, status, idempotency_key, cart_fingerprint, expires_at,
    stripe_account_id, stripe_application_fee_amount_cents,
    installment_schedule,
    -- issue #2160 — the mode this reservation was PRICED under. Finalize mints
    -- under this value, never a fresh read (§A.7).
    multi_date_pricing_mode_snapshot,
    -- issue #3281 — guest-chosen start (open-daily); NULL = legacy / slots / flag-off.
    booked_start_at,
    booked_end_at,
    booked_party_size,
    -- issue #4522 — v2 plan terms and the add-on choice, frozen with the session.
    payment_plan_terms,
    addon_payment_mode
  ) VALUES (
    v_session_id, p_event_id, v_event.brand_id, p_buyer_user_id, trim(p_buyer_name),
    lower(trim(p_buyer_email)), p_buyer_phone_e164, COALESCE(p_marketing_opt_in, false),
    v_list_due_today::integer, (v_list_due_today-v_total)::integer,
    v_total, COALESCE(p_application_fee_amount_cents, 0), v_total,
    v_currency, v_status, p_idempotency_key,
    md5(v_items::text), p_expires_at, v_stripe_account_id, COALESCE(p_application_fee_amount_cents, 0),
    CASE WHEN v_any_installments THEN v_unioned ELSE NULL END,
    v_pricing_mode,
    v_booked_start,
    v_booked_end,
    p_booked_party_size,
    CASE WHEN v_any_installments THEN v_plan->'paymentPlanTerms' END,
    CASE WHEN v_any_installments THEN v_plan->>'addonPaymentMode' END
  );

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_items)
  LOOP
    INSERT INTO public.ticket_checkout_session_items (
      checkout_session_id, ticket_type_id, ticket_name_at_purchase, quantity,
      unit_price_cents, total_cents, list_unit_price_cents, discount_cents,
      units_counted, applied_discounts, by_date
    ) VALUES (
      v_session_id,
      (v_line ->> 'ticketTypeId')::uuid,
      v_line ->> 'ticketName',
      (v_line ->> 'quantity')::integer,
      (v_line ->> 'unitPriceCents')::integer,
      (v_line ->> 'totalCents')::integer,
      (v_line ->> 'listUnitPriceCents')::integer,
      (v_line ->> 'discountCents')::integer,
      (v_line ->> 'unitsCounted')::integer,
      COALESCE(v_line->'applied','[]'::jsonb),
      CASE WHEN jsonb_typeof(v_line -> 'byDate') = 'object' THEN v_line -> 'byDate' ELSE NULL END
    );
  END LOOP;
  -- #4830: each free item beside its paid item (£0, never priced).
  FOR v_paid_item_id, v_free_tt IN
    SELECT i.id, i.ticket_type_id FROM public.ticket_checkout_session_items i
     WHERE i.checkout_session_id = v_session_id AND i.free_with_item_id IS NULL
       AND COALESCE(v_free, '{}'::jsonb) ? i.ticket_type_id::text
     ORDER BY i.created_at, i.id
  LOOP
    v_fu := v_free -> v_free_tt::text;
    v_free_qty := COALESCE((v_fu->>'freeQty')::integer, 0);
    CONTINUE WHEN v_free_qty <= 0;
    IF v_fu->'ctx'->>'dayMode' = 'each' THEN
      v_lctx := public.issue_4830_alloc_free_dates(v_free_tt, v_fu->'ctx'->'dayQty', v_free_qty,
        COALESCE((v_fu->>'outsideCapacity')::boolean, false));
      SELECT COALESCE(sum(value::text::integer), 0)::integer INTO v_free_qty FROM jsonb_each(v_lctx);
      CONTINUE WHEN v_free_qty <= 0;
    ELSE
      v_lctx := NULL;
      v_free_qty := v_free_qty * GREATEST(COALESCE((v_fu->'ctx'->>'unitMult')::integer, 1), 1);
    END IF;
    INSERT INTO public.ticket_checkout_session_items (
      checkout_session_id, ticket_type_id, ticket_name_at_purchase, quantity,
      unit_price_cents, total_cents, list_unit_price_cents, discount_cents,
      units_counted, applied_discounts, by_date,
      free_with_item_id, offer_discount_id, outside_capacity
    )
    SELECT v_session_id, i.ticket_type_id, i.ticket_name_at_purchase, v_free_qty,
           0, 0, 0, 0, v_free_qty, '[]'::jsonb, v_lctx,
           i.id, (v_fu->>'discountId')::uuid, COALESCE((v_fu->>'outsideCapacity')::boolean, false)
      FROM public.ticket_checkout_session_items i WHERE i.id = v_paid_item_id;
    v_free_items := v_free_items || jsonb_build_array(jsonb_build_object(
      'ticketTypeId', v_free_tt, 'quantity', v_free_qty,
      'offerName', v_fu->>'name', 'outsideCapacity', COALESCE((v_fu->>'outsideCapacity')::boolean, false),
      'free', public.issue_4830_quote_free(v_fu)));
  END LOOP;

  -- issue #3281 — the extras hold their places with the session.
  INSERT INTO public.ticket_checkout_session_add_on_items (
    checkout_session_id, ticket_add_on_id, ticket_type_id, add_on_name_at_purchase,
    ticket_type_name_at_purchase, day_scope, quantity, unit_price_cents, total_cents,
    plan_choice
  )
  SELECT v_session_id, (x->>'addOnId')::uuid, (x->>'ticketTypeId')::uuid, x->>'addOnName',
         x->>'ticketName',
         CASE WHEN jsonb_typeof(x->'dayScope') = 'array'
           THEN ARRAY(SELECT jsonb_array_elements_text(x->'dayScope')) END,
         (x->>'quantity')::integer, (x->>'unitPriceCents')::integer, (x->>'totalCents')::integer,
         -- issue #4522 / #3281 §9 — the add-on choice when it rides a v2 plan.
         CASE WHEN v_any_installments THEN v_plan->>'addonPaymentMode' END
    FROM jsonb_array_elements(v_extras->'items') AS x;

  -- Reserve every applied definition in the same transaction as inventory.
  FOR v_ap IN SELECT value FROM jsonb_array_elements(COALESCE(v_quote->'applied','[]'::jsonb)) LOOP
    INSERT INTO public.discount_uses(
      discount_id,brand_id,checkout_kind,checkout_ref_id,buyer_user_id,
      buyer_email_norm,buyer_phone_e164,status,units,amount_minor,expires_at,channel)
    VALUES((v_ap->>'discountId')::uuid,v_event.brand_id,'ticket',v_session_id,p_buyer_user_id,
      NULLIF(lower(btrim(p_buyer_email)),''),p_buyer_phone_e164,'reserved',
      (v_ap->>'units')::integer,(v_ap->>'amountMinor')::integer,p_expires_at,'online')
    ON CONFLICT(discount_id,checkout_kind,checkout_ref_id) DO NOTHING;
  END LOOP;

  -- ══ issue #2160 DELTA 6 of 6 — PERSIST THE CHOSEN DAY SET ═════════════
  -- The finalize base reads these rows to distribute ticket_event_dates
  -- entitlements. DELETE THIS LOOP and every pass mints with zero days, so
  -- a guest who chose Saturday is silently admitted on every day of the
  -- event — and a guest who paid for two days gets one pass, not two.
  IF v_day_count > 0 THEN
    FOREACH v_day_id IN ARRAY v_day_ids LOOP
      INSERT INTO public.ticket_checkout_session_event_dates (
        checkout_session_id, event_date_id
      ) VALUES (v_session_id, v_day_id)
      ON CONFLICT DO NOTHING;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'checkoutSessionId', v_session_id,
    'eventId', p_event_id,
    'brandId', v_event.brand_id,
    'status', v_status,
    'totalCents', v_total,
    'subtotalCents', v_total,
    'listSubtotalCents', v_list_due_today,
    'discountCents', v_list_due_today-v_total,
    'fullListCents', v_list_total,
    'fullNetCents', v_full_price_cents,
    'currency', trim(v_currency),
    'stripeAccountId', v_stripe_account_id,
    'orderId', NULL,
    'items', v_items,
    'lineItems', v_items,
    'installmentSchedule', v_plan->'installmentSchedule',
    'quoteDigest', public.issue_3281_quote_digest(public.issue_4830_free_digest(v_quote->>'digest', v_free), v_extras),
    'quoteListDigest', v_quote->>'listDigest',
    'discounts', v_quote->'applied',
    'codeOutcome', v_quote->'codeOutcome',
    'notices', v_quote->'notices',
    'extras', v_extras->'items',
    'extrasTotalCents', v_extras_total,
    'freeItems', v_free_items
  )
  -- issue #4522 — present only when the cart took the v2 planner.
  || CASE WHEN v_plan ? 'planVersion'
       THEN jsonb_build_object('addonPaymentMode', v_plan->'addonPaymentMode')
       ELSE '{}'::jsonb END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_1930_ticket_checkout_finalize_base(p_checkout_session_id uuid, p_stripe_payment_intent_id text, p_stripe_charge_id text, p_stripe_payment_method_type text, p_qr_token_pepper text, p_stripe_customer_id_on_connected_account text DEFAULT NULL::text, p_saved_payment_method_id text DEFAULT NULL::text, p_installment_plan_root boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_session record;
  v_item record;
  v_order_id uuid;
  v_ticket_id uuid;
  v_token text;
  v_token_hash text;
  v_qr text;
  v_tickets jsonb := '[]'::jsonb;
  v_now timestamptz := now();
  v_method text;
  v_qr_token_pepper text;
  i integer;
  v_schedule jsonb;
  v_inst_array jsonb;
  v_inst_item jsonb;
  v_inst_count int;
  v_idx int;
  v_inst_amount bigint;
  v_inst_currency char(3);
  v_inst_due timestamptz;
  -- issue #2160 DELTA 1 of 4 — the pricing mode and the chosen day set.
  v_pricing_mode text := 'per_day';
  v_days uuid[];
  v_line_days uuid[]; -- issue #3281: the dates this line's passes admit
  v_day_count integer;
  v_date_qty integer := 0;
  v_day_id uuid;
  -- issue #3827 — the mint helper's result.
  v_mint jsonb;
  v_item_minted integer;  -- #4830
BEGIN
  v_qr_token_pepper := public.biz_ticket_checkout_assert_qr_pepper(p_qr_token_pepper);

  SELECT *
    INTO v_session
    FROM public.ticket_checkout_sessions
   WHERE id = p_checkout_session_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout_session_not_found';
  END IF;

  IF v_session.order_id IS NOT NULL THEN
    -- ORCH-0921: replace the silent early-return with compare-and-correct.
    -- When the second caller passes p_installment_plan_root=true AND the
    -- existing order row has installment_plan_root=false AND the session
    -- carries an installment_schedule AND zero order_installments rows exist,
    -- backfill the missing installment-plan state. Idempotent: re-running
    -- after the backfill is a no-op (the EXISTS checks prevent duplicate
    -- INSERTs and redundant UPDATEs).
    IF p_installment_plan_root
       AND v_session.installment_schedule IS NOT NULL
       -- issue #3645: a Paystack plan has no Stripe customer/card pair.
       AND ((p_stripe_customer_id_on_connected_account IS NOT NULL
             AND p_saved_payment_method_id IS NOT NULL)
            OR public.issue_3645_finalize_is_paystack(p_stripe_payment_intent_id, p_stripe_charge_id))
       AND EXISTS (
         SELECT 1 FROM public.orders
         WHERE id = v_session.order_id
           AND installment_plan_root = false
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.order_installments
         WHERE order_id = v_session.order_id
       )
    THEN
      v_schedule := v_session.installment_schedule;
      v_inst_array := v_schedule -> 'installments';
      v_inst_currency := COALESCE((v_schedule ->> 'currency')::char(3), v_session.currency);
      v_inst_count := COALESCE(jsonb_array_length(v_inst_array), 0);

      FOR v_idx IN 0 .. v_inst_count - 1 LOOP
        v_inst_item := v_inst_array -> v_idx;
        v_inst_amount := COALESCE((v_inst_item ->> 'amountCents')::bigint, 0);
        v_inst_due := (v_inst_item ->> 'dueAt')::timestamptz;

        IF v_inst_amount <= 0 THEN
          RAISE EXCEPTION 'installment_amount_invalid';
        END IF;

        INSERT INTO public.order_installments (
          order_id, ordinal, amount_cents, currency, due_at, status,
          provider, collection_method, plan_bound_at,
          kind, schedule_version, addon_portion_minor, ticket_type_id
        ) VALUES (
          v_session.order_id,
          (v_inst_item ->> 'ordinal')::smallint,
          v_inst_amount,
          v_inst_currency,
          v_inst_due,
          'scheduled',
          CASE WHEN public.issue_3645_finalize_is_paystack(p_stripe_payment_intent_id, p_stripe_charge_id)
               THEN 'paystack' ELSE 'stripe' END,
          CASE WHEN public.issue_3645_finalize_is_paystack(p_stripe_payment_intent_id, p_stripe_charge_id)
               THEN 'pay_link' ELSE 'auto_card' END,
          CASE WHEN public.issue_3645_finalize_is_paystack(p_stripe_payment_intent_id, p_stripe_charge_id)
               THEN NULL ELSE now() END,
          -- issue #4522 — a planned row, version 0, with its spread add-on share.
          'scheduled', 0, COALESCE((v_inst_item ->> 'addonPortionCents')::bigint, 0),
          -- v2 rows name their package (rebalance and flex allocation); v1 stays NULL.
          NULLIF(v_inst_item ->> 'sourceTicketTypeId', '')::uuid
        );
      END LOOP;

      UPDATE public.orders
         SET installment_plan_root = true,
             -- issue #4522 — the v2 terms and add-on choice frozen at checkout.
             payment_plan_terms = v_session.payment_plan_terms,
             addon_payment_mode = v_session.addon_payment_mode,
             stripe_customer_id_on_connected_account = p_stripe_customer_id_on_connected_account,
             saved_payment_method_id = p_saved_payment_method_id,
             updated_at = now()
       WHERE id = v_session.order_id;
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'ticketId', t.id,
      'ticketTypeId', t.ticket_type_id,
      'ticketName', tt.name,
      'qrPayload', t.qr_code,
      'status', t.status,
      -- issue #2160 DELTA 2 of 4 — the days THIS pass admits, so the client
      -- can label it without a second read. `[]` for every pre-#2160 pass,
      -- which is what "not day-scoped" looks like on the wire.
      'eventDateIds', COALESCE((
        SELECT jsonb_agg(ted.event_date_id ORDER BY ed.start_at, ed.id)
          FROM public.ticket_event_dates ted
          JOIN public.event_dates ed ON ed.id = ted.event_date_id
         WHERE ted.ticket_id = t.id), '[]'::jsonb)
    ) ORDER BY t.created_at), '[]'::jsonb)
      INTO v_tickets
      FROM public.tickets t
      JOIN public.ticket_types tt ON tt.id = t.ticket_type_id
     WHERE t.order_id = v_session.order_id;

    RETURN jsonb_build_object(
      'orderId', v_session.order_id,
      'checkoutSessionId', v_session.id,
      'eventId', v_session.event_id,
      'paymentStatus', 'paid',
      'totalCents', v_session.total_cents,
      'currency', trim(v_session.currency),
      'tickets', v_tickets,
      'notificationStatus', 'queued',
      'installmentPlanRoot', (
        SELECT installment_plan_root FROM public.orders WHERE id = v_session.order_id
      )
    );
  END IF;

  IF v_session.total_cents > 0 AND COALESCE(p_stripe_payment_intent_id, v_session.stripe_payment_intent_id) IS NULL THEN
    RAISE EXCEPTION 'payment_intent_required';
  END IF;

  v_order_id := gen_random_uuid();
  v_method := CASE
    WHEN v_session.total_cents = 0 THEN 'free'
    WHEN p_stripe_payment_method_type = 'apple_pay' THEN 'apple_pay'
    WHEN p_stripe_payment_method_type = 'google_pay' THEN 'google_pay'
    ELSE 'online_card'
  END;

  v_schedule := v_session.installment_schedule;

  INSERT INTO public.orders (
    id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone,
    buyer_phone_e164, total_cents, currency, payment_method, payment_status,
    stripe_payment_intent_id, stripe_charge_id, is_door_sale, metadata,
    checkout_session_id, source, confirmed_at, notification_status,
    stripe_application_fee_amount_cents, stripe_transfer_destination,
    stripe_payment_method_type, stripe_payment_intent_status, created_at, updated_at,
    installment_plan_root,
    stripe_customer_id_on_connected_account,
    saved_payment_method_id,
    pricing_breakdown,
    -- ORCH-1188 FIX 3b: persist the buyer's selected occurrence (NULL-safe).
    event_date_id,
    -- issue #3281 — copy session booked start onto the paid order.
    booked_start_at,
    booked_end_at,
    booked_party_size,
    -- issue #4522 — the v2 terms and add-on choice frozen at checkout.
    payment_plan_terms,
    addon_payment_mode
  ) VALUES (
    v_order_id, v_session.event_id, v_session.buyer_user_id, v_session.buyer_email,
    v_session.buyer_name, v_session.buyer_phone_e164, v_session.buyer_phone_e164,
    v_session.total_cents, v_session.currency, v_method, 'paid',
    COALESCE(p_stripe_payment_intent_id, v_session.stripe_payment_intent_id),
    p_stripe_charge_id, false,
    jsonb_build_object(
      'checkout_session_id', v_session.id,
      'marketing_opt_in', v_session.marketing_opt_in
    ),
    v_session.id, 'online_checkout', v_now, 'pending',
    COALESCE(v_session.stripe_application_fee_amount_cents, 0), v_session.stripe_account_id,
    p_stripe_payment_method_type,
    CASE WHEN v_session.total_cents = 0 THEN NULL ELSE 'succeeded' END,
    v_now, v_now,
    COALESCE(p_installment_plan_root AND v_schedule IS NOT NULL, false),
    CASE WHEN p_installment_plan_root THEN p_stripe_customer_id_on_connected_account ELSE NULL END,
    CASE WHEN p_installment_plan_root THEN p_saved_payment_method_id ELSE NULL END,
    v_session.pricing_breakdown,
    -- ORCH-1188 FIX 3b: the occurrence the buyer booked, read from the session
    -- metadata jsonb (NULL for single-date events / no selection). NULLIF guards
    -- an empty string, ::uuid is NULL-safe on NULL input.
    NULLIF(v_session.metadata->>'event_date_id', '')::uuid,
    v_session.booked_start_at,
    v_session.booked_end_at,
    v_session.booked_party_size,
    CASE WHEN p_installment_plan_root AND v_schedule IS NOT NULL THEN v_session.payment_plan_terms END,
    CASE WHEN p_installment_plan_root AND v_schedule IS NOT NULL THEN v_session.addon_payment_mode END
  );

  IF p_installment_plan_root AND v_schedule IS NOT NULL THEN
    -- issue #3645: Stripe plans need the customer + saved card; a Paystack plan
    -- binds its price (and any reusable card) right after finalize.
    IF NOT public.issue_3645_finalize_is_paystack(p_stripe_payment_intent_id, p_stripe_charge_id)
       AND (p_stripe_customer_id_on_connected_account IS NULL OR p_saved_payment_method_id IS NULL) THEN
      RAISE EXCEPTION 'installment_plan_finalize_missing_customer_or_pm';
    END IF;

    v_inst_array := v_schedule -> 'installments';
    v_inst_currency := COALESCE((v_schedule ->> 'currency')::char(3), v_session.currency);
    v_inst_count := COALESCE(jsonb_array_length(v_inst_array), 0);

    FOR v_idx IN 0 .. v_inst_count - 1 LOOP
      v_inst_item := v_inst_array -> v_idx;
      v_inst_amount := COALESCE((v_inst_item ->> 'amountCents')::bigint, 0);
      v_inst_due := (v_inst_item ->> 'dueAt')::timestamptz;

      IF v_inst_amount <= 0 THEN
        RAISE EXCEPTION 'installment_amount_invalid';
      END IF;

      INSERT INTO public.order_installments (
        order_id, ordinal, amount_cents, currency, due_at, status,
        provider, collection_method, plan_bound_at,
        kind, schedule_version, addon_portion_minor, ticket_type_id
      ) VALUES (
        v_order_id,
        (v_inst_item ->> 'ordinal')::smallint,
        v_inst_amount,
        v_inst_currency,
        v_inst_due,
        'scheduled',
        CASE WHEN public.issue_3645_finalize_is_paystack(p_stripe_payment_intent_id, p_stripe_charge_id)
             THEN 'paystack' ELSE 'stripe' END,
        CASE WHEN public.issue_3645_finalize_is_paystack(p_stripe_payment_intent_id, p_stripe_charge_id)
             THEN 'pay_link' ELSE 'auto_card' END,
        CASE WHEN public.issue_3645_finalize_is_paystack(p_stripe_payment_intent_id, p_stripe_charge_id)
             THEN NULL ELSE v_now END,
        -- issue #4522 — a planned row, version 0, with its spread add-on share.
        'scheduled', 0, COALESCE((v_inst_item ->> 'addonPortionCents')::bigint, 0),
        -- v2 rows name their package (rebalance and flex allocation); v1 stays NULL.
        NULLIF(v_inst_item ->> 'sourceTicketTypeId', '')::uuid
      );
    END LOOP;
  END IF;

  -- #4830: paid lines, then each free line linked to its paid line (a
  -- lapsed hold re-checks the offer's free cap; the gap is free_shortfall).
  PERFORM public.issue_4830_finalize_order_lines(v_order_id, v_session.id, v_session.expires_at);

  -- issue #3281 — the order records the extras its session paid for.
  INSERT INTO public.order_add_on_line_items (
    order_id, ticket_add_on_id, ticket_type_id, add_on_name_at_order,
    ticket_type_name_at_order, day_scope_at_order, quantity, unit_price_cents, total_cents,
    plan_choice, parent_kind
  )
  SELECT v_order_id, ticket_add_on_id, ticket_type_id, add_on_name_at_purchase,
         ticket_type_name_at_purchase, day_scope, quantity, unit_price_cents, total_cents,
         -- issue #4522 / #3281 §9 — the add-on choice on a v2 plan.
         plan_choice,
         -- issue #3281 S5 (S1 deferral) — the parent the session held it with.
         parent_kind
    FROM public.ticket_checkout_session_add_on_items
   WHERE checkout_session_id = v_session.id;

  -- ══ issue #2160 DELTA 3 of 4 — MINT UNDER THE MODE THE GUEST WAS QUOTED ═
  --
  -- THE SNAPSHOT, NOT A FRESH READ OF `events`. The session was PRICED and
  -- SIZED under `multi_date_pricing_mode_snapshot` at create; minting under a
  -- different value issues a pass that does not match what the guest paid for,
  -- in both directions (§A.7 states the two reproductions). The lock cannot
  -- prevent the flip, because an in-flight session holds no ticket yet — which
  -- is precisely the window this line closes.
  --
  -- DELETE THE SNAPSHOT READ and an organiser flipping the mode mid-checkout
  -- either takes a two-day guest's money and admits them on one day, or sells
  -- two admissions and lets four people in.
  --
  -- COALESCE to the live event ONLY for a session created before the column
  -- existed, so anything already in flight at deploy still finalizes.
  SELECT COALESCE(
           v_session.multi_date_pricing_mode_snapshot,
           (SELECT e.multi_date_pricing_mode FROM public.events e
             WHERE e.id = v_session.event_id),
           'per_day')
    INTO v_pricing_mode;

  -- The day set, ordered by start_at so the per_day round-robin below is
  -- deterministic and testable, not incidental.

  SELECT ARRAY(
           SELECT d.event_date_id
             FROM public.ticket_checkout_session_event_dates d
             JOIN public.event_dates ed ON ed.id = d.event_date_id
            WHERE d.checkout_session_id = v_session.id
            ORDER BY ed.start_at, ed.id
         ) INTO v_days;
  v_day_count := COALESCE(array_length(v_days, 1), 0);

  FOR v_item IN
    SELECT i.*, li.id AS oli_id, li.quantity AS oli_qty
      FROM public.ticket_checkout_session_items i
      LEFT JOIN public.order_line_items li
        ON li.order_id = v_order_id AND li.ticket_type_id = i.ticket_type_id
       AND (li.free_with_line_item_id IS NULL) = (i.free_with_item_id IS NULL)
     WHERE i.checkout_session_id = v_session.id
     ORDER BY (i.free_with_item_id IS NOT NULL), i.created_at, i.id
  LOOP
    -- #4830: a free item whose units all fell to the cap has no line.
    IF v_item.oli_id IS NULL THEN CONTINUE; END IF;
    v_item_minted := 0;
    -- issue #3281 — an all_days pass admits only this ticket's own dates.
    v_line_days := COALESCE(public.issue_3281_days_in_scope(v_item.ticket_type_id, v_days), v_days);
    -- issue #3281 PR10 — when by_date is set, mint each date's own quantity
    -- instead of round-robin on the summed quantity. Create already rejects
    -- by_date under all_days; fail closed here if a legacy row still has it.
    IF v_item.by_date IS NOT NULL AND jsonb_typeof(v_item.by_date) = 'object'
       AND v_pricing_mode = 'all_days' THEN
      RAISE EXCEPTION 'by_date_not_supported_for_all_days';
    END IF;
    IF v_item.by_date IS NOT NULL AND jsonb_typeof(v_item.by_date) = 'object'
       AND v_day_count > 0 AND v_pricing_mode <> 'all_days' THEN
      FOREACH v_day_id IN ARRAY v_days LOOP
        v_date_qty := COALESCE((v_item.by_date ->> v_day_id::text)::integer, 0);
        FOR i IN 1..v_date_qty LOOP
          EXIT WHEN v_item_minted >= v_item.oli_qty;  -- #4830 free cap shortfall
          v_mint := public.issue_3827_mint_ticket(
            v_order_id, v_session.event_id, v_item.ticket_type_id,
            v_session.buyer_name, v_session.buyer_email, v_session.buyer_phone_e164,
            v_qr_token_pepper, v_now
          );
          v_ticket_id := (v_mint ->> 'ticketId')::uuid;
          v_item_minted := v_item_minted + 1;
          -- #4830: every ticket knows its line; free ones carry the offer's mode.
          UPDATE public.tickets
             SET order_line_item_id = v_item.oli_id, outside_capacity = v_item.outside_capacity
           WHERE id = v_ticket_id;
          v_qr := v_mint ->> 'qrPayload';
          INSERT INTO public.ticket_event_dates (ticket_id, event_date_id)
          VALUES (v_ticket_id, v_day_id) ON CONFLICT DO NOTHING;
          v_tickets := v_tickets || jsonb_build_array(jsonb_build_object(
            'ticketId', v_ticket_id,
            'ticketTypeId', v_item.ticket_type_id,
            'ticketName', v_item.ticket_name_at_purchase,
            'qrPayload', v_qr,
            'status', 'valid',
            'free', v_item.free_with_item_id IS NOT NULL,
            'eventDateIds', jsonb_build_array(v_day_id)
          ));
        END LOOP;
      END LOOP;
      CONTINUE;
    END IF;

    FOR i IN 1..v_item.quantity LOOP
      -- issue #3827 — THE ONE MINT. The token, its hash, the signed QR payload
      -- and the tickets row are now minted by issue_3827_mint_ticket, whose body
      -- is the block that stood here, verbatim. Host guest-list comps call the
      -- same helper, so a comp QR and a bought QR can never drift apart.
      EXIT WHEN v_item_minted >= v_item.oli_qty;  -- #4830 free cap shortfall
      v_mint := public.issue_3827_mint_ticket(
        v_order_id, v_session.event_id, v_item.ticket_type_id,
        v_session.buyer_name, v_session.buyer_email, v_session.buyer_phone_e164,
        v_qr_token_pepper, v_now
      );
      v_ticket_id := (v_mint ->> 'ticketId')::uuid;
      v_item_minted := v_item_minted + 1;
      -- #4830: every ticket knows its line; free ones carry the offer's mode.
      UPDATE public.tickets
         SET order_line_item_id = v_item.oli_id, outside_capacity = v_item.outside_capacity
       WHERE id = v_ticket_id;
      v_qr := v_mint ->> 'qrPayload';

      -- ══ issue #2160 DELTA 4 of 4 — MINT THE ADMISSION ENTITLEMENTS ═════
      -- A pass admits the days it has rows for. The mint loop itself is
      -- UNCHANGED — `v_item.quantity` already carries the per-day multiplier
      -- from the create-session base (amendment §1), so all that differs
      -- between the modes is how the days are DISTRIBUTED.
      --
      --   zero days   -> NO ROWS. Not day-scoped. Today's any-occurrence
      --                  admission window, byte-identical, which is what
      --                  every pass issued before #2160 has and must keep.
      --   all_days    -> one row per chosen day on the SINGLE pass.
      --   per_day     -> ONE row, dealt round-robin across the ordered day
      --                  set: with quantity = qty x D this yields exactly
      --                  `qty` passes per day, deterministically.
      --
      -- DELETE THIS BLOCK and every pass mints with zero days, so a guest is
      -- admitted on a day they did not pay for and the whole issue reverts.
      IF v_day_count > 0 THEN
        IF v_pricing_mode = 'all_days' THEN
          FOREACH v_day_id IN ARRAY v_line_days LOOP
            INSERT INTO public.ticket_event_dates (ticket_id, event_date_id)
            VALUES (v_ticket_id, v_day_id) ON CONFLICT DO NOTHING;
          END LOOP;
        ELSE
          INSERT INTO public.ticket_event_dates (ticket_id, event_date_id)
          VALUES (v_ticket_id, v_days[((i - 1) % v_day_count) + 1])
          ON CONFLICT DO NOTHING;
        END IF;
      END IF;

      v_tickets := v_tickets || jsonb_build_array(jsonb_build_object(
        'ticketId', v_ticket_id,
        'ticketTypeId', v_item.ticket_type_id,
        'ticketName', v_item.ticket_name_at_purchase,
        'qrPayload', v_qr,
        'status', 'valid',
        'free', v_item.free_with_item_id IS NOT NULL,
        'eventDateIds', CASE
          WHEN v_day_count = 0 THEN '[]'::jsonb
          WHEN v_pricing_mode = 'all_days' THEN to_jsonb(v_line_days)
          ELSE jsonb_build_array(v_days[((i - 1) % v_day_count) + 1])
        END
      ));
    END LOOP;
  END LOOP;

  PERFORM public.add_buyer_to_event_chat(
    v_session.event_id,
    v_session.buyer_user_id,
    v_order_id,
    v_session.buyer_email
  );

  INSERT INTO public.ticket_order_notifications (
    order_id, event_id, channel, recipient, idempotency_key, payload
  ) VALUES
    (
      v_order_id,
      v_session.event_id,
      'email',
      v_session.buyer_email,
      'ticket_confirmation:' || v_order_id::text || ':email',
      jsonb_build_object('checkoutSessionId', v_session.id)
    ),
    (
      v_order_id,
      v_session.event_id,
      'sms',
      v_session.buyer_phone_e164,
      'ticket_confirmation:' || v_order_id::text || ':sms',
      jsonb_build_object('checkoutSessionId', v_session.id)
    )
  ON CONFLICT (idempotency_key) DO NOTHING;

  UPDATE public.ticket_checkout_sessions
     SET order_id = v_order_id,
         status = CASE WHEN total_cents = 0 THEN 'free_completed' ELSE 'paid_completed' END,
         stripe_payment_intent_id = COALESCE(p_stripe_payment_intent_id, stripe_payment_intent_id),
         completed_at = v_now,
         updated_at = v_now
   WHERE id = v_session.id;

  RETURN jsonb_build_object(
    'orderId', v_order_id,
    'checkoutSessionId', v_session.id,
    'eventId', v_session.event_id,
    'paymentStatus', 'paid',
    'totalCents', v_session.total_cents,
    'currency', trim(v_session.currency),
    'tickets', v_tickets,
    'notificationStatus', 'queued',
    'installmentPlanRoot', COALESCE(p_installment_plan_root AND v_schedule IS NOT NULL, false)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4624_one_item_per_ticket_type()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- #4830: a free item rides beside its paid item.
  IF NEW.free_with_item_id IS NOT NULL THEN RETURN NEW; END IF;
  IF EXISTS (
    SELECT 1 FROM public.ticket_checkout_session_items i
     WHERE i.checkout_session_id=NEW.checkout_session_id
       AND i.ticket_type_id=NEW.ticket_type_id
       AND i.id IS DISTINCT FROM NEW.id
       AND i.free_with_item_id IS NULL
  ) THEN
    RAISE EXCEPTION 'checkout_lines_duplicate';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3859_bind_checkout_contract(p_checkout_session_id uuid, p_event_id uuid, p_idempotency_key text, p_checkout_attempt_id uuid, p_checkout_fingerprint text, p_lines jsonb, p_due_today_cents integer, p_full_price_cents integer, p_installment_schedule jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_session public.ticket_checkout_sessions%ROWTYPE;
  v_line jsonb;
  v_item public.ticket_checkout_session_items%ROWTYPE;
  v_choice text;
  v_ticket_type_id uuid;
  v_quantity integer;
  v_seen integer := 0;
  v_item_count integer;
  v_full_price bigint;
  v_scheduled_total bigint := 0;
  v_installment jsonb;
  v_expected_ordinal integer := 1;
  v_seen_ticket_ids uuid[] := ARRAY[]::uuid[];
  -- issue #3281 S5 — the database's own plan when add-ons ride it.
  v_addon_plan jsonb;
  -- issue #4522 X-2 — the database's own plan for a v2 schedule with no
  -- add-ons on it; its terms are frozen on the session like the add-on case.
  v_plan_v2 jsonb;
BEGIN
  IF p_checkout_attempt_id IS NULL
     OR p_checkout_fingerprint IS NULL
     OR p_due_today_cents IS NULL
     OR p_full_price_cents IS NULL
     OR p_checkout_fingerprint !~ '^[0-9a-f]{64}$'
     OR p_idempotency_key IS DISTINCT FROM
       ('ticket_checkout:v2:' || p_event_id::text || ':' || p_checkout_attempt_id::text) THEN
    RAISE EXCEPTION 'checkout_contract_invalid';
  END IF;

  SELECT * INTO v_session
    FROM public.ticket_checkout_sessions
   WHERE id = p_checkout_session_id
     AND event_id = p_event_id
     AND idempotency_key = p_idempotency_key
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout_session_not_found';
  END IF;

  -- Same attempt + same canonical fingerprint is reconciliation. Same attempt
  -- + changed cart/contact/consent/intake/quote is a review conflict.
  IF v_session.checkout_contract_version IS NOT NULL THEN
    IF v_session.checkout_contract_version = 2
       AND v_session.checkout_attempt_id = p_checkout_attempt_id
       AND v_session.checkout_fingerprint = p_checkout_fingerprint THEN
      RETURN jsonb_build_object(
        'outcome', 'reconciled',
        'totalCents', v_session.total_cents,
        'installmentSchedule', v_session.installment_schedule
      );
    END IF;
    RAISE EXCEPTION 'checkout_fingerprint_conflict';
  END IF;

  IF v_session.order_id IS NOT NULL
     OR v_session.stripe_payment_intent_id IS NOT NULL
     OR v_session.status NOT IN ('pending_free', 'requires_payment') THEN
    RAISE EXCEPTION 'checkout_contract_too_late';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
     OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'checkout_lines_conflict';
  END IF;

  SELECT count(*), COALESCE(sum(total_cents), 0)
    INTO v_item_count, v_full_price
    FROM public.ticket_checkout_session_items
   WHERE checkout_session_id = p_checkout_session_id
     AND free_with_item_id IS NULL;  -- #4830: paid items only
  -- issue #3281 — the extras this session reserved are part of its full price,
  -- never ride a plan, and a retry must name exactly those extras.
  v_full_price := v_full_price + COALESCE((
    SELECT sum(x.total_cents) FROM public.ticket_checkout_session_add_on_items x
     WHERE x.checkout_session_id = p_checkout_session_id), 0);
  IF EXISTS (SELECT 1 FROM public.ticket_checkout_session_add_on_items x
              WHERE x.checkout_session_id = p_checkout_session_id) THEN
    IF p_installment_schedule IS NOT NULL AND p_installment_schedule <> 'null'::jsonb THEN
      -- issue #3281 S5 — add-ons ride only a v2 plan, only with plan_enabled
      -- on, and only on the rows the database plans itself for this session.
      IF NOT public.issue_3281_add_on_switch('plan_enabled')
         OR COALESCE(p_installment_schedule->>'planVersion', '') <> '2' THEN
        RAISE EXCEPTION 'checkout_quote_invalid';
      END IF;
      v_addon_plan := public.issue_4522_checkout_v2_plan(p_checkout_session_id, p_lines);
      IF v_addon_plan IS NULL
         OR COALESCE((v_addon_plan->>'addOnsOnPlan')::boolean, false) IS NOT TRUE
         OR jsonb_typeof(v_addon_plan#>'{installmentSchedule,installments}') IS DISTINCT FROM 'array'
         OR jsonb_array_length(v_addon_plan#>'{installmentSchedule,installments}')
            <> jsonb_array_length(COALESCE(p_installment_schedule->'installments', '[]'::jsonb))
         OR EXISTS (
           SELECT 1
             FROM jsonb_array_elements(p_installment_schedule->'installments') WITH ORDINALITY a(e, n)
             JOIN jsonb_array_elements(v_addon_plan#>'{installmentSchedule,installments}') WITH ORDINALITY b(e, n)
               ON b.n = a.n
            WHERE (a.e->>'amountCents') IS DISTINCT FROM (b.e->>'amountCents')
               OR COALESCE(a.e->>'addonPortionCents', '0') IS DISTINCT FROM (b.e->>'addonPortionCents')
               OR (a.e->>'sourceTicketTypeId') IS DISTINCT FROM (b.e->>'sourceTicketTypeId')
               OR (a.e->>'dueAt')::timestamptz IS DISTINCT FROM (b.e->>'dueAt')::timestamptz) THEN
        RAISE EXCEPTION 'checkout_quote_invalid';
      END IF;
    END IF;
  END IF;
  IF (SELECT count(*) FROM public.ticket_checkout_session_add_on_items x
       WHERE x.checkout_session_id = p_checkout_session_id)
     <> (SELECT count(*) FROM jsonb_array_elements(p_lines) AS l,
           jsonb_array_elements(CASE WHEN jsonb_typeof(l.value->'addOns') = 'array'
             THEN l.value->'addOns' ELSE '[]'::jsonb END) AS a)
     OR EXISTS (
       SELECT 1 FROM public.ticket_checkout_session_add_on_items x
        WHERE x.checkout_session_id = p_checkout_session_id
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(p_lines) AS l,
                   jsonb_array_elements(CASE WHEN jsonb_typeof(l.value->'addOns') = 'array'
                     THEN l.value->'addOns' ELSE '[]'::jsonb END) AS a
             WHERE l.value->>'ticketTypeId' = x.ticket_type_id::text
               AND a.value->>'addOnId' = x.ticket_add_on_id::text
               AND a.value->>'quantity' = x.quantity::text)) THEN
    RAISE EXCEPTION 'checkout_lines_conflict';
  END IF;
  IF v_item_count <> jsonb_array_length(p_lines)
     OR v_full_price <> p_full_price_cents THEN
    RAISE EXCEPTION 'checkout_lines_conflict';
  END IF;

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines)
  LOOP
    IF jsonb_typeof(v_line) <> 'object'
       OR COALESCE(v_line->>'ticketTypeId', '') !~
         '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
       OR COALESCE(v_line->>'quantity', '') !~ '^[1-9][0-9]*$'
       OR COALESCE(v_line->>'paymentPlanChoice', '') NOT IN ('full', 'installments') THEN
      RAISE EXCEPTION 'checkout_lines_conflict';
    END IF;
    v_ticket_type_id := (v_line->>'ticketTypeId')::uuid;
    v_quantity := (v_line->>'quantity')::integer;
    v_choice := v_line->>'paymentPlanChoice';

    SELECT * INTO v_item
      FROM public.ticket_checkout_session_items
     WHERE checkout_session_id = p_checkout_session_id
       AND ticket_type_id = v_ticket_type_id
       AND free_with_item_id IS NULL;
    IF NOT FOUND OR v_item.quantity <> v_quantity THEN
      RAISE EXCEPTION 'checkout_lines_conflict';
    END IF;
    -- A same-total retry must not bind over the reserved per-date split.
    IF v_item.by_date IS DISTINCT FROM (v_line -> 'byDate') THEN
      RAISE EXCEPTION 'checkout_lines_conflict';
    END IF;

    IF v_ticket_type_id = ANY(v_seen_ticket_ids) THEN
      RAISE EXCEPTION 'checkout_lines_conflict';
    END IF;
    v_seen_ticket_ids := array_append(v_seen_ticket_ids, v_ticket_type_id);
    UPDATE public.ticket_checkout_session_items
       SET payment_plan_choice = v_choice
     WHERE id = v_item.id;
    v_seen := v_seen + 1;
  END LOOP;
  IF v_seen <> v_item_count THEN
    RAISE EXCEPTION 'checkout_lines_conflict';
  END IF;

  IF p_due_today_cents < 0 OR p_due_today_cents > p_full_price_cents THEN
    RAISE EXCEPTION 'checkout_quote_invalid';
  END IF;
  IF p_installment_schedule IS NULL THEN
    IF p_due_today_cents <> p_full_price_cents
       OR EXISTS (
         SELECT 1 FROM public.ticket_checkout_session_items
          WHERE checkout_session_id = p_checkout_session_id
            AND payment_plan_choice = 'installments'
       ) THEN
      RAISE EXCEPTION 'checkout_quote_invalid';
    END IF;
  ELSE
    IF jsonb_typeof(p_installment_schedule) <> 'object'
       OR COALESCE(p_installment_schedule->>'fullPriceCents', '') !~ '^[0-9]+$'
       OR COALESCE(p_installment_schedule->>'depositCents', '') !~ '^[0-9]+$'
       OR upper(COALESCE(p_installment_schedule->>'currency', '')) <>
         upper(trim(v_session.currency))
       OR jsonb_typeof(p_installment_schedule->'installments') <> 'array'
       OR p_due_today_cents <= 0 THEN
      RAISE EXCEPTION 'checkout_quote_invalid';
    END IF;
    IF jsonb_array_length(p_installment_schedule->'installments') = 0
       OR (p_installment_schedule->>'fullPriceCents')::bigint <> p_full_price_cents
       OR (p_installment_schedule->>'depositCents')::bigint <> p_due_today_cents THEN
      RAISE EXCEPTION 'checkout_quote_invalid';
    END IF;
    FOR v_installment IN
      SELECT value FROM jsonb_array_elements(p_installment_schedule->'installments')
    LOOP
      IF COALESCE(v_installment->>'ordinal', '') !~ '^[1-9][0-9]*$'
         OR (v_installment->>'ordinal')::integer <> v_expected_ordinal
         OR COALESCE(v_installment->>'amountCents', '') !~ '^[1-9][0-9]*$'
         OR COALESCE(v_installment->>'sourceTicketTypeId', '') !~
           '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
         OR NOT EXISTS (
           SELECT 1 FROM public.ticket_checkout_session_items
            WHERE checkout_session_id = p_checkout_session_id
              AND ticket_type_id = (v_installment->>'sourceTicketTypeId')::uuid
              AND payment_plan_choice = 'installments'
         ) THEN
        RAISE EXCEPTION 'checkout_quote_invalid';
      END IF;
      IF (v_installment->>'dueAt')::timestamptz <= v_session.created_at THEN
        RAISE EXCEPTION 'checkout_quote_invalid';
      END IF;
      v_scheduled_total := v_scheduled_total +
        (v_installment->>'amountCents')::bigint;
      v_expected_ordinal := v_expected_ordinal + 1;
    END LOOP;
    IF p_due_today_cents + v_scheduled_total <> p_full_price_cents
       OR EXISTS (
         SELECT 1 FROM public.ticket_checkout_session_items l
          WHERE l.checkout_session_id = p_checkout_session_id
            AND l.payment_plan_choice = 'installments'
            AND NOT EXISTS (
              SELECT 1
                FROM jsonb_array_elements(p_installment_schedule->'installments') i
               WHERE i->>'sourceTicketTypeId' = l.ticket_type_id::text
            )
       ) THEN
      RAISE EXCEPTION 'checkout_quote_invalid';
    END IF;
  END IF;

  -- issue #4522 X-2 — a v2 schedule the add-ons do not ride (no add-ons, the
  -- main buyer path) is a v2 plan too: the contract session was created at
  -- 'full', so its terms exist only here. Bind it only to the database's own
  -- plan for this session, row for row, and freeze that plan's terms.
  IF v_addon_plan IS NULL
     AND p_installment_schedule IS NOT NULL AND p_installment_schedule <> 'null'::jsonb
     AND COALESCE(p_installment_schedule->>'planVersion', '') = '2' THEN
    v_plan_v2 := public.issue_4522_checkout_v2_plan(p_checkout_session_id, p_lines);
    IF v_plan_v2 IS NULL
       OR COALESCE((v_plan_v2->>'addOnsOnPlan')::boolean, false)
       OR jsonb_typeof(v_plan_v2->'paymentPlanTerms') IS DISTINCT FROM 'object'
       OR (v_plan_v2->>'dueTodayNetCents')::bigint IS DISTINCT FROM p_due_today_cents::bigint
       OR jsonb_typeof(v_plan_v2#>'{installmentSchedule,installments}') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_plan_v2#>'{installmentSchedule,installments}')
          <> jsonb_array_length(p_installment_schedule->'installments')
       OR EXISTS (
         SELECT 1
           FROM jsonb_array_elements(p_installment_schedule->'installments') WITH ORDINALITY a(e, n)
           JOIN jsonb_array_elements(v_plan_v2#>'{installmentSchedule,installments}') WITH ORDINALITY b(e, n)
             ON b.n = a.n
          WHERE (a.e->>'amountCents') IS DISTINCT FROM (b.e->>'amountCents')
             OR COALESCE(a.e->>'addonPortionCents', '0') IS DISTINCT FROM (b.e->>'addonPortionCents')
             OR (a.e->>'sourceTicketTypeId') IS DISTINCT FROM (b.e->>'sourceTicketTypeId')
             OR (a.e->>'dueAt')::timestamptz IS DISTINCT FROM (b.e->>'dueAt')::timestamptz) THEN
      RAISE EXCEPTION 'checkout_quote_invalid';
    END IF;
  END IF;

  UPDATE public.ticket_checkout_sessions
     SET checkout_contract_version = 2,
         checkout_attempt_id = p_checkout_attempt_id,
         checkout_fingerprint = p_checkout_fingerprint,
         cart_fingerprint = p_checkout_fingerprint,
         subtotal_cents = p_due_today_cents,
         total_cents = p_due_today_cents,
         installment_schedule = p_installment_schedule,
         -- issue #3281 S5 / #4522 X-2 — the frozen v2 terms (finalize copies
         -- them to the order); the add-on choice only when add-ons ride it.
         payment_plan_terms = CASE
           WHEN v_addon_plan IS NOT NULL THEN v_addon_plan->'paymentPlanTerms'
           WHEN v_plan_v2 IS NOT NULL THEN v_plan_v2->'paymentPlanTerms'
           ELSE payment_plan_terms END,
         addon_payment_mode = CASE WHEN v_addon_plan IS NULL THEN addon_payment_mode
           ELSE v_addon_plan->>'addonPaymentMode' END,
         updated_at = now()
   WHERE id = p_checkout_session_id;

  IF v_addon_plan IS NOT NULL THEN
    UPDATE public.ticket_checkout_session_add_on_items
       SET plan_choice = v_addon_plan->>'addonPaymentMode'
     WHERE checkout_session_id = p_checkout_session_id;
  END IF;

  RETURN jsonb_build_object(
    'outcome', 'bound',
    'totalCents', p_due_today_cents,
    'installmentSchedule', p_installment_schedule
  );
END
$function$;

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

  RETURN jsonb_build_object(
    'brandId', v_event.brand_id,
    'currency', v_currency,
    'subtotalCents', v_subtotal::integer,
    'lines', v_out
  );
END;
$function$;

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
    v_phone, v_phone, v_list_subtotal::integer, v_currency, p_payment_method,
    'paid', true, v_actor,
    jsonb_strip_nulls(jsonb_build_object('door_notes', v_notes)), 'door_sale',
    v_now, CASE WHEN v_phone IS NULL THEN 'not_required' ELSE 'pending' END,
    0, v_list_subtotal, 0, v_list_subtotal, 0,
    0, v_list_subtotal, 'computed_at_checkout', p_payment_method,
    p_client_request_id, v_now, v_now
  );

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_ticket_type_id := (v_line ->> 'ticket_type_id')::uuid;
    v_quantity := (v_line ->> 'quantity')::integer;
    SELECT * INTO v_tier FROM public.ticket_types WHERE id = v_ticket_type_id;

    INSERT INTO public.order_line_items (
      order_id, ticket_type_id, quantity, unit_price_cents, total_cents,
      list_unit_price_cents, discount_cents
    ) VALUES (
      v_order_id, v_ticket_type_id, v_quantity, v_tier.price_cents,
      v_tier.price_cents * v_quantity, v_tier.price_cents, 0
    ) RETURNING id INTO v_line_id;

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
    p_event_id, v_order_id, v_actor, p_payment_method, v_list_subtotal::integer,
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

  -- Payment is taken: the sale stands even if the tier sold out meanwhile.
  -- #4830 C-6: free tickets under the offer lock before anything is written.
  -- The card is already charged, so the intent's snapshot (freeQuantity) is
  -- the most that is minted; a cap or block reached since then mints fewer
  -- and the gap is recorded as free_shortfall.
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
    v_intent.subtotal_cents, 0, v_intent.subtotal_cents, v_intent.fee_cents,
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
      (v_line ->> 'unitCents')::integer * v_quantity, (v_line ->> 'unitCents')::integer, 0
    ) RETURNING id INTO v_line_id;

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

CREATE OR REPLACE FUNCTION public.issue_3872_refund_server_lines(p_order_id uuid, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- #4830: a free line is never refunded on its own; it follows the paid line (D-2).
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::jsonb END) AS line
    JOIN public.order_line_items oli
      ON oli.id::text = line->>'order_line_item_id' AND oli.order_id = p_order_id
     WHERE oli.free_with_line_item_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'free_line_not_refundable' USING ERRCODE = 'P0001';
  END IF;
  RETURN (
WITH req AS (
    SELECT line->>'order_line_item_id' AS line_id,
           sum((line->>'quantity')::int)::int AS qty
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::jsonb END
    ) AS line
    GROUP BY line->>'order_line_item_id'
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'order_line_item_id', r.line_id,
      'quantity', r.qty,
      'amount_cents', (r.qty::bigint * oli.unit_price_cents)::int
    ) ORDER BY r.line_id), '[]'::jsonb)
  FROM req r
  LEFT JOIN public.order_line_items oli
    ON oli.id::text = r.line_id AND oli.order_id = p_order_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.biz_refund_order_commit(p_refund_id uuid, p_stripe_refund_id text, p_application_fee_refunded_cents integer, p_status text, p_stripe_tax_transaction_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_refund public.refunds%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_caller uuid := auth.uid();
  v_brand_id uuid;
  v_line_item record;
  v_new_payment_status text;
  v_total_refunded_cents int;
BEGIN
  SELECT * INTO v_refund FROM public.refunds WHERE id = p_refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'refund_not_found' USING ERRCODE = 'P0010';
  END IF;
  IF v_refund.status <> 'pending' THEN
    SELECT * INTO v_order FROM public.orders WHERE id = v_refund.order_id;
    RETURN jsonb_build_object(
      'refund_id', p_refund_id,
      'status', v_refund.status,
      'new_payment_status', v_order.payment_status,
      'total_refunded_cents', v_order.refunded_amount_cents,
      'idempotent_replay', true
    );
  END IF;
  IF p_status NOT IN ('succeeded', 'failed') THEN
    RAISE EXCEPTION 'invalid_commit_status' USING ERRCODE = 'P0012';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_refund.order_id;
  SELECT brand_id INTO v_brand_id FROM public.events WHERE id = v_order.event_id;
  IF NOT public.biz_can_manage_payments_for_brand(v_brand_id, v_caller) THEN
    RAISE EXCEPTION 'permission_denied' USING ERRCODE = '42501';
  END IF;

  IF p_status = 'failed' THEN
    UPDATE public.refunds
    SET status = 'failed',
        stripe_tax_transaction_id = COALESCE(p_stripe_tax_transaction_id, stripe_tax_transaction_id),
        processed_at = now()
    WHERE id = p_refund_id;
    RETURN jsonb_build_object('refund_id', p_refund_id, 'status', 'failed', 'idempotent_replay', false);
  END IF;

  UPDATE public.refunds
  SET status = 'succeeded',
      stripe_refund_id = p_stripe_refund_id,
      stripe_tax_transaction_id = p_stripe_tax_transaction_id,
      application_fee_refunded_cents = COALESCE(p_application_fee_refunded_cents, 0),
      -- issue #4522 seventh pass (H-7): a zero fee is recorded with its status.
      application_fee_refund_status = CASE WHEN COALESCE(p_application_fee_refunded_cents, 0) = 0
        THEN 'not_applicable' ELSE application_fee_refund_status END,
      processed_at = now()
  WHERE id = p_refund_id;

  -- issue #3281 — two refunds settling together must see each other's result.
  -- NO KEY UPDATE stays compatible with the key-share lock a new refund row holds.
  PERFORM 1 FROM public.orders WHERE id = v_order.id FOR NO KEY UPDATE;
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_total_refunded_cents
  FROM public.refunds
  WHERE order_id = v_order.id AND status = 'succeeded';
  -- issue #4522 pass 11 (P11-1): a refund Paystack made from its dashboard
  -- that staff recorded on a trip cancel stays counted.
  v_total_refunded_cents := v_total_refunded_cents + public.issue_4522_order_outside_refunded_cents(v_order.id);

  v_new_payment_status := public.issue_3281_settled_payment_status(v_order.id);

  UPDATE public.orders
  SET payment_status = v_new_payment_status,
      refunded_amount_cents = v_total_refunded_cents,
      updated_at = now()
  WHERE id = v_order.id;

  FOR v_line_item IN
    SELECT rli.ticket_type_id, rli.quantity, rli.order_line_item_id
    FROM public.refund_line_items rli
    WHERE rli.refund_id = p_refund_id
  LOOP
    UPDATE public.tickets t
    SET status = 'refunded'
    WHERE t.id IN (
      SELECT t2.id
      FROM public.tickets t2
      WHERE t2.order_id = v_order.id
        AND t2.ticket_type_id = v_line_item.ticket_type_id
        AND t2.status = 'valid'
        -- #4830: a refund line voids its own paid tickets, never a free one;
        -- free tickets follow through issue_4830_reconcile_free (D-2).
        AND (t2.order_line_item_id IS NULL OR v_line_item.order_line_item_id IS NULL
             OR t2.order_line_item_id = v_line_item.order_line_item_id)
        AND NOT EXISTS (SELECT 1 FROM public.order_line_items fl
                         WHERE fl.id = t2.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL)
      ORDER BY t2.created_at ASC
      LIMIT v_line_item.quantity
    );
  END LOOP;

  RETURN jsonb_build_object(
    'refund_id', p_refund_id,
    'status', 'succeeded',
    'new_payment_status', v_new_payment_status,
    'total_refunded_cents', v_total_refunded_cents,
    'stripe_tax_transaction_id', p_stripe_tax_transaction_id,
    'idempotent_replay', false
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_refund_order_commit(p_refund_id uuid, p_stripe_refund_id text, p_application_fee_refunded_cents integer, p_status text, p_stripe_tax_transaction_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_refund public.refunds%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_line_item record;
  v_new_payment_status text;
  v_total_refunded_cents int;
BEGIN
  -- TWIN GUARD (first executable statement) — see admin_refund_order.
  IF auth.uid() IS NOT NULL AND NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  SELECT * INTO v_refund FROM public.refunds WHERE id = p_refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'refund_not_found' USING ERRCODE = 'P0010';
  END IF;
  IF v_refund.status <> 'pending' THEN
    SELECT * INTO v_order FROM public.orders WHERE id = v_refund.order_id;
    RETURN jsonb_build_object(
      'refund_id', p_refund_id,
      'status', v_refund.status,
      'new_payment_status', v_order.payment_status,
      'total_refunded_cents', v_order.refunded_amount_cents,
      'idempotent_replay', true
    );
  END IF;
  IF p_status NOT IN ('succeeded', 'failed') THEN
    RAISE EXCEPTION 'invalid_commit_status' USING ERRCODE = 'P0012';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_refund.order_id;
  -- Brand permission gate REMOVED (admin twin; gate is the edge fn + service_role grant).

  IF p_status = 'failed' THEN
    UPDATE public.refunds
    SET status = 'failed',
        stripe_tax_transaction_id = COALESCE(p_stripe_tax_transaction_id, stripe_tax_transaction_id),
        processed_at = now()
    WHERE id = p_refund_id;
    RETURN jsonb_build_object('refund_id', p_refund_id, 'status', 'failed', 'idempotent_replay', false);
  END IF;

  UPDATE public.refunds
  SET status = 'succeeded',
      stripe_refund_id = p_stripe_refund_id,
      stripe_tax_transaction_id = p_stripe_tax_transaction_id,
      application_fee_refunded_cents = COALESCE(p_application_fee_refunded_cents, 0),
      -- issue #4522 seventh pass (H-7): a zero fee is recorded with its status.
      application_fee_refund_status = CASE WHEN COALESCE(p_application_fee_refunded_cents, 0) = 0
        THEN 'not_applicable' ELSE application_fee_refund_status END,
      processed_at = now()
  WHERE id = p_refund_id;

  -- issue #3281 — two refunds settling together must see each other's result.
  -- NO KEY UPDATE stays compatible with the key-share lock a new refund row holds.
  PERFORM 1 FROM public.orders WHERE id = v_order.id FOR NO KEY UPDATE;
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_total_refunded_cents
  FROM public.refunds
  WHERE order_id = v_order.id AND status = 'succeeded'
    AND order_installment_id IS NULL;  -- issue #3645: instalment refunds are not deposit refunds
  -- issue #4522 pass 11 (P11-1): a refund Paystack made from its dashboard
  -- that staff recorded on a trip cancel stays counted.
  v_total_refunded_cents := v_total_refunded_cents + public.issue_4522_order_outside_refunded_cents(v_order.id);

  v_new_payment_status := public.issue_3281_settled_payment_status(v_order.id);

  UPDATE public.orders
  SET payment_status = v_new_payment_status,
      refunded_amount_cents = v_total_refunded_cents,
      updated_at = now()
  WHERE id = v_order.id;

  FOR v_line_item IN
    SELECT rli.ticket_type_id, rli.quantity, rli.order_line_item_id
    FROM public.refund_line_items rli
    WHERE rli.refund_id = p_refund_id
  LOOP
    UPDATE public.tickets t
    SET status = 'refunded'
    WHERE t.id IN (
      SELECT t2.id
      FROM public.tickets t2
      WHERE t2.order_id = v_order.id
        AND t2.ticket_type_id = v_line_item.ticket_type_id
        AND t2.status = 'valid'
        -- #4830: a refund line voids its own paid tickets, never a free one;
        -- free tickets follow through issue_4830_reconcile_free (D-2).
        AND (t2.order_line_item_id IS NULL OR v_line_item.order_line_item_id IS NULL
             OR t2.order_line_item_id = v_line_item.order_line_item_id)
        AND NOT EXISTS (SELECT 1 FROM public.order_line_items fl
                         WHERE fl.id = t2.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL)
      ORDER BY t2.created_at ASC
      LIMIT v_line_item.quantity
    );
  END LOOP;

  RETURN jsonb_build_object(
    'refund_id', p_refund_id,
    'status', 'succeeded',
    'new_payment_status', v_new_payment_status,
    'total_refunded_cents', v_total_refunded_cents,
    'stripe_tax_transaction_id', p_stripe_tax_transaction_id,
    'idempotent_replay', false
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.biz_refund_order_commit_from_webhook(p_order_id uuid, p_stripe_refund_id text, p_amount_cents integer, p_currency character, p_application_fee_refunded_cents integer, p_idempotency_key_hint text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_existing_refund_id uuid;
  v_refund_id uuid;
  v_line record;
  v_remaining_to_allocate int;
  v_alloc_qty int;
  v_alloc_amount int;
  v_new_payment_status text;
  v_total_refunded_cents int;
  v_settled boolean := false;
  v_allocate boolean := false;
  v_open_lines int;
  v_idx int := 0;
  v_extras_due int := 0;
  v_extras_cap int := 0;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('order-refund:' || p_stripe_refund_id,0));
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- Match path 1: refunds.stripe_refund_id = p_stripe_refund_id (idempotent webhook replay).
  SELECT id INTO v_existing_refund_id
  FROM public.refunds
  WHERE stripe_refund_id = p_stripe_refund_id;

  -- Match path 2: in-app refund pre-recorded with idempotency_key hint, still pending.
  IF v_existing_refund_id IS NULL AND p_idempotency_key_hint IS NOT NULL THEN
    SELECT id INTO v_existing_refund_id
    FROM public.refunds
    WHERE order_id = p_order_id
      AND status = 'pending'
      AND metadata->>'idempotency_key' = p_idempotency_key_hint
    LIMIT 1;
  END IF;

  IF v_existing_refund_id IS NOT NULL THEN
    -- Advance the existing row to succeeded (if pending) — no-op if already terminal.
    UPDATE public.refunds
    SET status = 'succeeded',
        buyer_refund_status = 'succeeded', buyer_refunded_at = coalesce(buyer_refunded_at,now()),
        stripe_refund_id = COALESCE(stripe_refund_id, p_stripe_refund_id),
        -- issue #3281 — no fee amount keeps the fee fields as they are (#2097).
        application_fee_refunded_cents = COALESCE(p_application_fee_refunded_cents, application_fee_refunded_cents),
        processed_at = COALESCE(processed_at, now())
    WHERE id = v_existing_refund_id
      AND status = 'pending';
    -- issue #3281 — only the call that settles the refund voids its tickets.
    v_settled := FOUND;
    v_refund_id := v_existing_refund_id;
    SELECT v_settled AND metadata ? 'provider_pending_dashboard' INTO v_allocate
    FROM public.refunds WHERE id=v_refund_id;
    IF v_allocate THEN
      -- Keep the lock order used by new dashboard refunds and share reversals.
      PERFORM 1 FROM public.payee_shares
      WHERE order_kind = 'ticket' AND order_id = p_order_id AND payee_kind = 'referral'
      FOR UPDATE;
      PERFORM 1 FROM public.orders WHERE id = p_order_id FOR NO KEY UPDATE;
    END IF;
  ELSE
    -- issue #3281 — lock the order before allocating, so two dashboard refunds
    -- never take the same line, and a redelivery that waited here finds the row.
    -- The referral share goes first: a settling refund's share trigger
    -- (issue_3872_refund_share_trigger) takes it before the order everywhere else.
    PERFORM 1 FROM public.payee_shares
    WHERE order_kind = 'ticket' AND order_id = p_order_id AND payee_kind = 'referral'
    FOR UPDATE;
    PERFORM 1 FROM public.orders WHERE id = p_order_id FOR NO KEY UPDATE;
    SELECT id INTO v_refund_id
    FROM public.refunds
    WHERE stripe_refund_id = p_stripe_refund_id;
    v_existing_refund_id := v_refund_id;
    IF v_refund_id IS NULL THEN
      v_settled := true;
      -- Dashboard-initiated refund with no in-app pre-record.
      -- Create a new refund row + proportional refund_line_items (oldest-first allocation per Q-3).
      INSERT INTO public.refunds (
        order_id, amount_cents, currency, reason, initiated_by, status,
        stripe_payment_intent_id, stripe_charge_id, stripe_refund_id,
        application_fee_refunded_cents, processed_at, metadata
      ) VALUES (
        p_order_id,
        p_amount_cents,
        p_currency,
        'Dashboard-initiated refund (Stripe)',
        NULL,
        'succeeded',
        v_order.stripe_payment_intent_id,
        v_order.stripe_charge_id,
        p_stripe_refund_id,
        -- issue #3281 — unknown until fee evidence arrives (#2097 unknown_legacy).
        p_application_fee_refunded_cents,
        now(),
        jsonb_build_object('source', 'webhook_reconciliation')
      ) RETURNING id INTO v_refund_id;
      v_allocate := true;
    END IF;
  END IF;

  IF v_allocate THEN
      -- Proportional allocation: walk order_line_items oldest-first, take as much qty as needed
      -- to cover p_amount_cents at unit_price_cents per ticket.
      v_remaining_to_allocate := p_amount_cents;
      FOR v_line IN
        SELECT id, ticket_type_id, quantity, unit_price_cents, total_cents,
               (
                 SELECT COALESCE(SUM(rli.quantity), 0)
                 FROM public.refund_line_items rli
                 JOIN public.refunds r ON r.id = rli.refund_id
                 WHERE rli.order_line_item_id = order_line_items.id
                   -- issue #3281 — a pending in-app refund already holds its lines.
                   AND r.status IN ('pending', 'succeeded')
                   AND r.id <> v_refund_id
               ) AS already_refunded_qty
        FROM public.order_line_items
        WHERE order_id = p_order_id
        ORDER BY id ASC
      LOOP
        EXIT WHEN v_remaining_to_allocate <= 0;
        -- How many units can we refund from this line?
        v_alloc_qty := LEAST(
          v_line.quantity - v_line.already_refunded_qty,
          CASE WHEN v_line.unit_price_cents > 0
            THEN v_remaining_to_allocate / v_line.unit_price_cents
            ELSE 0
          END
        );
        IF v_alloc_qty <= 0 THEN
          CONTINUE;
        END IF;
        v_alloc_amount := v_alloc_qty * v_line.unit_price_cents;
        INSERT INTO public.refund_line_items (
          refund_id, order_line_item_id, ticket_type_id, quantity, amount_cents
        ) VALUES (
          v_refund_id, v_line.id, v_line.ticket_type_id, v_alloc_qty, v_alloc_amount
        );
        v_remaining_to_allocate := v_remaining_to_allocate - v_alloc_amount;
      END LOOP;
      -- If we couldn't fully allocate (e.g., partial-cent refund), the leftover stays at the
      -- order level only (orders.refunded_amount_cents reflects the Stripe truth via re-aggregation below).

      -- issue #3281 — once the order's refunds return the whole charge, this
      -- refund's unallocated cents take the paid tickets still held, so refunds
      -- smaller than a ticket never leave a fully refunded order with valid tickets.
      IF v_remaining_to_allocate > 0
         AND (SELECT COALESCE(SUM(amount_cents), 0) FROM public.refunds
              WHERE order_id = p_order_id AND status = 'succeeded') >= v_order.total_cents THEN
        SELECT count(*) INTO v_open_lines
        FROM public.order_line_items oli
        WHERE oli.order_id = p_order_id AND oli.unit_price_cents > 0
          AND oli.quantity > (
            SELECT COALESCE(SUM(rli.quantity), 0)
            FROM public.refund_line_items rli
            JOIN public.refunds r ON r.id = rli.refund_id
            WHERE rli.order_line_item_id = oli.id AND r.status IN ('pending', 'succeeded'));
        -- issue #3281 — keep the extras' share for the extras, leaving each
        -- ticket line still held at least a cent.
        SELECT COALESCE(SUM(item.total_cents), 0) INTO v_extras_due
          FROM public.order_add_on_line_items item
         WHERE item.order_id = p_order_id
           AND NOT EXISTS (
             SELECT 1 FROM public.refund_add_on_line_items ra
               JOIN public.refunds r ON r.id = ra.refund_id
              WHERE ra.order_add_on_line_item_id = item.id
                AND r.status IN ('pending', 'succeeded'));
        v_extras_cap := LEAST(v_extras_due, GREATEST(v_remaining_to_allocate - v_open_lines, 0));
        v_remaining_to_allocate := v_remaining_to_allocate - v_extras_cap;
        FOR v_line IN
          SELECT oli.id, oli.ticket_type_id,
                 oli.quantity - (
                   SELECT COALESCE(SUM(rli.quantity), 0)
                   FROM public.refund_line_items rli
                   JOIN public.refunds r ON r.id = rli.refund_id
                   WHERE rli.order_line_item_id = oli.id AND r.status IN ('pending', 'succeeded')
                 ) AS open_qty
          FROM public.order_line_items oli
          WHERE oli.order_id = p_order_id AND oli.unit_price_cents > 0
          ORDER BY oli.id ASC
        LOOP
          CONTINUE WHEN v_line.open_qty <= 0;
          EXIT WHEN v_remaining_to_allocate <= 0;
          v_idx := v_idx + 1;
          -- Split only this refund's own cents, so no line claims more than was returned.
          v_alloc_amount := CASE WHEN v_idx >= v_open_lines THEN v_remaining_to_allocate
            ELSE GREATEST(v_remaining_to_allocate / (v_open_lines - v_idx + 1), 1) END;
          -- The first pass may already hold part of this line for this refund.
          INSERT INTO public.refund_line_items (
            refund_id, order_line_item_id, ticket_type_id, quantity, amount_cents
          ) VALUES (
            v_refund_id, v_line.id, v_line.ticket_type_id, v_line.open_qty, v_alloc_amount
          )
          ON CONFLICT ON CONSTRAINT refund_line_items_refund_line_installment_unique DO UPDATE
          SET quantity = public.refund_line_items.quantity + EXCLUDED.quantity,
              amount_cents = public.refund_line_items.amount_cents + EXCLUDED.amount_cents;
          v_remaining_to_allocate := v_remaining_to_allocate - v_alloc_amount;
        END LOOP;
        -- The order is fully refunded, so its extras are too.
        INSERT INTO public.refund_add_on_line_items (
          refund_id, order_add_on_line_item_id, quantity, amount_cents
        )
        SELECT v_refund_id, due.id, due.quantity,
               LEAST(due.total_cents, GREATEST(v_extras_cap - due.before, 0))::integer
          FROM (
            SELECT item.id, item.quantity, item.total_cents,
                   COALESCE(SUM(item.total_cents) OVER (
                     ORDER BY item.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                   ), 0) AS before
              FROM public.order_add_on_line_items item
             WHERE item.order_id = p_order_id
               AND NOT EXISTS (
                 SELECT 1 FROM public.refund_add_on_line_items ra
                   JOIN public.refunds r ON r.id = ra.refund_id
                  WHERE ra.order_add_on_line_item_id = item.id
                    AND r.status IN ('pending', 'succeeded'))
          ) due;
      END IF;
  END IF;

  -- issue #3281 — two refunds settling together must see each other's result.
  -- NO KEY UPDATE stays compatible with the key-share lock a new refund row holds.
  PERFORM 1 FROM public.orders WHERE id = p_order_id FOR NO KEY UPDATE;
  -- Recompute cumulative refunded cents and new payment_status.
  v_total_refunded_cents := public.issue_4522_order_charge_refunded_cents(p_order_id);

  -- issue #3281 — a replay must not undo a settled full cancellation.
  v_new_payment_status := CASE
    WHEN v_order.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN v_total_refunded_cents = 0 THEN v_order.payment_status
    ELSE public.issue_3281_settled_payment_status(p_order_id) END;

  UPDATE public.orders
  SET payment_status = v_new_payment_status,
      refunded_amount_cents = v_total_refunded_cents,
      updated_at = now()
  WHERE id = p_order_id;

  -- Defense-in-depth ticket void (idempotent — only flips tickets still 'valid').
  -- issue #3281 — a replayed event must not void more tickets than the refund holds.
  IF v_settled THEN
    FOR v_line IN
      SELECT rli.ticket_type_id, rli.quantity, rli.order_line_item_id
      FROM public.refund_line_items rli
      WHERE rli.refund_id = v_refund_id
    LOOP
      UPDATE public.tickets t
      SET status = 'refunded'
      WHERE t.id IN (
        SELECT t2.id
        FROM public.tickets t2
        WHERE t2.order_id = p_order_id
          AND t2.ticket_type_id = v_line.ticket_type_id
          AND t2.status = 'valid'
          -- #4830: a refund line voids its own paid tickets, never a free one;
          -- free tickets follow through issue_4830_reconcile_free (D-2).
          AND (t2.order_line_item_id IS NULL OR v_line.order_line_item_id IS NULL
               OR t2.order_line_item_id = v_line.order_line_item_id)
          AND NOT EXISTS (SELECT 1 FROM public.order_line_items fl
                           WHERE fl.id = t2.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL)
        ORDER BY t2.created_at ASC
        LIMIT v_line.quantity
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'refund_id', v_refund_id,
    'status', 'succeeded',
    'new_payment_status', v_new_payment_status,
    'total_refunded_cents', v_total_refunded_cents,
    'source', CASE WHEN v_existing_refund_id IS NULL THEN 'webhook_new' ELSE 'webhook_match' END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3872_enrich_public_ticket_payload(p_payload json, p_array_key text, p_id_key text, p_object_key text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH body AS (
    SELECT json_object_agg(entry.key,
      CASE
        WHEN entry.key=p_array_key AND json_typeof(entry.value)='array' THEN COALESCE((
          SELECT jsonb_agg(
            item.value::jsonb || COALESCE(public.issue_3872_ticket_sale_json((item.value->>p_id_key)::uuid),'{}'::jsonb)
            || public.issue_4830_offer_json((item.value->>p_id_key)::uuid)
            ORDER BY item.ordinality
          )
          FROM json_array_elements(entry.value) WITH ORDINALITY item(value,ordinality)
        ),'[]'::jsonb)::json
        WHEN p_object_key IS NOT NULL AND entry.key=p_object_key
             AND json_typeof(entry.value)='object'
             AND NULLIF(entry.value->>p_id_key,'') IS NOT NULL THEN
          (entry.value::jsonb || COALESCE(
            public.issue_3872_ticket_sale_json((entry.value->>p_id_key)::uuid),'{}'::jsonb
          ) || public.issue_4830_offer_json((entry.value->>p_id_key)::uuid))::json
        ELSE entry.value
      END
      ORDER BY entry.ordinality) AS payload
    FROM json_each(p_payload) WITH ORDINALITY entry(key,value,ordinality)
    WHERE entry.key<>'refundPolicy'
  )
  SELECT CASE WHEN p_payload::jsonb ? 'refundPolicy' THEN
    (left(body.payload::text,length(body.payload::text)-1)
      || ', "refundPolicy" : '
      || COALESCE((p_payload->'refundPolicy')::text,'null') || '}')::json
  ELSE body.payload END
  FROM body;
$function$;

-- ---------------------------------------------------------------------------
-- Review fix 2: paid_net_cents is net of refunds (rule 9).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4830_event_ticket_split(p_event_id uuid)
RETURNS TABLE (ticket_type_id uuid, paid_qty integer, free_qty integer,
               free_outside_capacity_qty integer, paid_net_cents bigint)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.biz_can_manage_orders_for_event(p_event_id, auth.uid()) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT tt.id,
    count(tk.id) FILTER (WHERE fl.id IS NULL)::integer,
    count(tk.id) FILTER (WHERE fl.id IS NOT NULL)::integer,
    count(tk.id) FILTER (WHERE fl.id IS NOT NULL AND tk.outside_capacity)::integer,
    COALESCE((SELECT SUM(l2.total_cents)::bigint
                FROM public.order_line_items l2 JOIN public.orders o2 ON o2.id = l2.order_id
               WHERE l2.ticket_type_id = tt.id AND l2.free_with_line_item_id IS NULL
                 AND o2.payment_status IN ('paid','partial_refund','refunded')), 0)
    - COALESCE((SELECT SUM(rli.amount_cents)::bigint
                  FROM public.refund_line_items rli
                  JOIN public.refunds r ON r.id = rli.refund_id
                 WHERE rli.ticket_type_id = tt.id AND r.status = 'succeeded'), 0)
  FROM public.ticket_types tt
  LEFT JOIN public.tickets tk
    ON tk.ticket_type_id = tt.id AND tk.status IN ('valid','used','transferred')
  LEFT JOIN public.order_line_items fl
    ON fl.id = tk.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL
  WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL
  GROUP BY tt.id;
END;
$function$;

COMMIT;
