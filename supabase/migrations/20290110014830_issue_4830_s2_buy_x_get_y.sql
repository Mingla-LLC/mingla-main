-- issue #4830 slice 2 (backend part 1): "Buy X, get Y free" on a ticket.
--
-- A new discount kind `buy_x_get_y` on the #3872 engine, targeted at one paid
-- ticket type. SQL is the only owner of how many tickets are free
-- (issue_4830_free_units). Everything is dark behind the feature_flags row
-- `buy_x_get_y_enabled` (false) and issue_3872_discounts_on(brand).
--
-- This file:
--   1. brand_discounts: kind 'buy_x_get_y', value_type 'free_units', the offer
--      columns, bd_bxgy_shape; bd_value_shape and bd_code_shape widened.
--      The offer settings carry no column default: they are NULL on every
--      other kind (bd_bxgy_shape) and the writer fills the spec defaults
--      (sale price on, codes off, automatics off, free counts toward
--      capacity, near full = allow_paid) for this kind.
--   2. order_line_items / ticket_checkout_session_items: the free line link
--      (free_with_line_item_id / free_with_item_id + offer_discount_id),
--      ol_free_shape / tcsi_free_shape, issue_4830_free_line_guard;
--      order_line_items.free_shortfall; session items outside_capacity.
--   3. tickets.order_line_item_id (tickets had no line link, and an order can
--      now hold a paid and a free line of one ticket type) and
--      tickets.outside_capacity with issue_4830_outside_capacity_guard.
--   4. feature_flags row buy_x_get_y_enabled = false.
--   5. issue_4830_free_units (the only place free tickets are computed) and
--      issue_4830_free_digest (the quote digest covers the free counts).
--   6. The writer (issue_3872_upsert_discount) and its target guard accept
--      the new kind: offer_needs_paid_ticket, offer_overlap.
--   7. Counters ignore outside-capacity tickets and holds:
--      issue_2491_derived_sold/held, issue_3313_ticket_type_occurrence_sold/
--      taken, pg_public_ticket_types_remaining.
--   8. issue_3872_ticket_quote returns a per-line `free` object.
--   9. issue_4830_event_ticket_split (Host "N paid, M free").
--
-- Re-emitted from their current bodies behind md5 drift guards. Signatures,
-- grants and comments are unchanged (CREATE OR REPLACE keeps both).
-- With the flag off every quote, session and count is what it was before.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_3872_upsert_discount(uuid,text,jsonb)','e9644609e1c693353bbe6b308fa24117'),
    ('public.issue_3872_target_guard()','15361b69ff912c30ec5b345c94764a03'),
    ('public.issue_2491_derived_sold(uuid)','582e5485223c63f76fe01de1cdf21c5d'),
    ('public.issue_2491_derived_held(uuid)','2283f7183cd82428cc9b5a0f4b14b318'),
    ('public.issue_3313_ticket_type_occurrence_sold(uuid,uuid)','afc143b1bcb7a4c49c7be70c5b39e91d'),
    ('public.issue_3313_ticket_type_occurrence_taken(uuid,uuid,uuid)','3ac7e4b735a31ee9532ceb28fe96b170'),
    ('public.pg_public_ticket_types_remaining(uuid)','aeaaf3aeff54e87b241609869b5163c7'),
    ('public.issue_3872_ticket_quote(uuid,jsonb,uuid[],timestamp with time zone,timestamp with time zone,integer,text,text,text,text,uuid,text,boolean)','f1d7a97ef41cc359db6a42c8bf9c20d9')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #4830 S2 drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- ---------------------------------------------------------------------------
-- 1. brand_discounts: the buy_x_get_y kind and its settings.
-- ---------------------------------------------------------------------------
ALTER TABLE public.brand_discounts
  ADD COLUMN buy_qty integer CHECK (buy_qty BETWEEN 1 AND 50),
  ADD COLUMN get_qty integer CHECK (get_qty BETWEEN 1 AND 50),
  ADD COLUMN max_free_per_buyer integer CHECK (max_free_per_buyer > 0),
  ADD COLUMN combine_with_sale_price boolean,
  ADD COLUMN combine_with_codes boolean,
  ADD COLUMN combine_with_automatic boolean,
  ADD COLUMN free_counts_toward_capacity boolean,
  ADD COLUMN free_total_cap integer CHECK (free_total_cap > 0),
  ADD COLUMN near_full_behaviour text CHECK (near_full_behaviour IN ('allow_paid','block'));

ALTER TABLE public.brand_discounts DROP CONSTRAINT brand_discounts_kind_check;
ALTER TABLE public.brand_discounts ADD CONSTRAINT brand_discounts_kind_check
  CHECK (kind = ANY (ARRAY['code','automatic','sale_price','voucher','buy_x_get_y']));
ALTER TABLE public.brand_discounts DROP CONSTRAINT brand_discounts_value_type_check;
ALTER TABLE public.brand_discounts ADD CONSTRAINT brand_discounts_value_type_check
  CHECK (value_type = ANY (ARRAY['percent','amount','set_price','free_units']));
ALTER TABLE public.brand_discounts DROP CONSTRAINT bd_value_shape;
ALTER TABLE public.brand_discounts ADD CONSTRAINT bd_value_shape CHECK (
  (value_type = 'percent' AND value_bps IS NOT NULL AND value_minor IS NULL AND currency IS NULL)
  OR (value_type = ANY (ARRAY['amount','set_price']) AND value_minor IS NOT NULL AND value_bps IS NULL AND currency IS NOT NULL)
  OR (value_type = 'free_units' AND value_bps IS NULL AND value_minor IS NULL AND currency IS NULL));
ALTER TABLE public.brand_discounts DROP CONSTRAINT bd_code_shape;
ALTER TABLE public.brand_discounts ADD CONSTRAINT bd_code_shape CHECK (
  (kind = ANY (ARRAY['code','voucher']) AND code IS NOT NULL AND code ~ '^[A-Z0-9]{4,16}$')
  OR (kind = ANY (ARRAY['automatic','sale_price','buy_x_get_y']) AND code IS NULL));
-- MINGLA-INVARIANT: I-4830-BXGY-SHAPE | issue #4830 | A buy_x_get_y discount is free_units on one item scope with buy/get and every offer setting set, and no value, currency, code, schedule or ticket count; every other kind has every offer column NULL.
ALTER TABLE public.brand_discounts ADD CONSTRAINT bd_bxgy_shape CHECK (
  (kind = 'buy_x_get_y' AND value_type = 'free_units' AND scope_kind = 'items'
    AND buy_qty IS NOT NULL AND get_qty IS NOT NULL
    AND value_bps IS NULL AND value_minor IS NULL AND currency IS NULL AND code IS NULL
    AND schedule IS NULL AND ends_after_count IS NULL AND combines_with = 'any'
    AND combine_with_sale_price IS NOT NULL AND combine_with_codes IS NOT NULL
    AND combine_with_automatic IS NOT NULL AND free_counts_toward_capacity IS NOT NULL
    AND near_full_behaviour IS NOT NULL)
  OR (kind <> 'buy_x_get_y' AND value_type <> 'free_units'
    AND buy_qty IS NULL AND get_qty IS NULL AND max_free_per_buyer IS NULL
    AND combine_with_sale_price IS NULL AND combine_with_codes IS NULL
    AND combine_with_automatic IS NULL AND free_counts_toward_capacity IS NULL
    AND free_total_cap IS NULL AND near_full_behaviour IS NULL));

CREATE INDEX IF NOT EXISTS brand_discounts_bxgy_live_idx
  ON public.brand_discounts (brand_id)
  WHERE kind = 'buy_x_get_y' AND deleted_at IS NULL AND status IN ('active','paused');

-- ---------------------------------------------------------------------------
-- 2. Free lines on orders and held sessions.
-- ---------------------------------------------------------------------------
ALTER TABLE public.order_line_items
  ADD COLUMN free_with_line_item_id uuid REFERENCES public.order_line_items(id),
  ADD COLUMN offer_discount_id uuid REFERENCES public.brand_discounts(id),
  ADD COLUMN free_shortfall integer NOT NULL DEFAULT 0 CHECK (free_shortfall >= 0);
-- MINGLA-INVARIANT: I-FREE-LINE-ZERO-LINKED | issue #4830 | A free order line costs 0 (unit, total, discount and list prices) and is linked to a paid line of the same ticket type on the same order (ol_free_shape + issue_4830_free_line_guard).
ALTER TABLE public.order_line_items ADD CONSTRAINT ol_free_shape CHECK (
  (free_with_line_item_id IS NULL) = (offer_discount_id IS NULL)
  AND (free_with_line_item_id IS NULL OR (
    unit_price_cents = 0 AND total_cents = 0 AND discount_cents = 0
    AND COALESCE(list_unit_price_cents, 0) = 0)));
CREATE INDEX IF NOT EXISTS order_line_items_offer_discount_idx
  ON public.order_line_items (offer_discount_id) WHERE offer_discount_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_line_items_free_with_idx
  ON public.order_line_items (free_with_line_item_id) WHERE free_with_line_item_id IS NOT NULL;

ALTER TABLE public.ticket_checkout_session_items
  ADD COLUMN free_with_item_id uuid REFERENCES public.ticket_checkout_session_items(id),
  ADD COLUMN offer_discount_id uuid REFERENCES public.brand_discounts(id),
  ADD COLUMN outside_capacity boolean NOT NULL DEFAULT false;
ALTER TABLE public.ticket_checkout_session_items ADD CONSTRAINT tcsi_free_shape CHECK (
  (free_with_item_id IS NULL) = (offer_discount_id IS NULL)
  AND (free_with_item_id IS NOT NULL OR NOT outside_capacity)
  AND (free_with_item_id IS NULL OR (
    unit_price_cents = 0 AND total_cents = 0 AND COALESCE(discount_cents, 0) = 0
    AND COALESCE(list_unit_price_cents, 0) = 0)));
CREATE INDEX IF NOT EXISTS tcsi_offer_discount_idx
  ON public.ticket_checkout_session_items (offer_discount_id) WHERE offer_discount_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.issue_4830_free_line_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_parent record;
BEGIN
  IF TG_TABLE_NAME = 'order_line_items' THEN
    IF NEW.free_with_line_item_id IS NULL THEN RETURN NEW; END IF;
    SELECT order_id, ticket_type_id, unit_price_cents, free_with_line_item_id AS parent_free
      INTO v_parent FROM public.order_line_items WHERE id = NEW.free_with_line_item_id;
    IF v_parent.order_id IS DISTINCT FROM NEW.order_id THEN
      RAISE EXCEPTION 'free_line_parent_invalid' USING DETAIL = 'order';
    END IF;
  ELSE
    IF NEW.free_with_item_id IS NULL THEN RETURN NEW; END IF;
    SELECT checkout_session_id AS order_id, ticket_type_id, unit_price_cents,
           free_with_item_id AS parent_free
      INTO v_parent FROM public.ticket_checkout_session_items WHERE id = NEW.free_with_item_id;
    IF v_parent.order_id IS DISTINCT FROM NEW.checkout_session_id THEN
      RAISE EXCEPTION 'free_line_parent_invalid' USING DETAIL = 'session';
    END IF;
  END IF;
  IF v_parent.ticket_type_id IS DISTINCT FROM NEW.ticket_type_id THEN
    RAISE EXCEPTION 'free_line_parent_invalid' USING DETAIL = 'ticket_type';
  END IF;
  IF COALESCE(v_parent.unit_price_cents, 0) <= 0 OR v_parent.parent_free IS NOT NULL THEN
    RAISE EXCEPTION 'free_line_parent_invalid' USING DETAIL = 'paid';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4830_free_line_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER issue_4830_free_line_guard
  BEFORE INSERT OR UPDATE OF free_with_line_item_id, ticket_type_id, order_id
  ON public.order_line_items
  FOR EACH ROW EXECUTE FUNCTION public.issue_4830_free_line_guard();
CREATE TRIGGER issue_4830_free_item_guard
  BEFORE INSERT OR UPDATE OF free_with_item_id, ticket_type_id, checkout_session_id
  ON public.ticket_checkout_session_items
  FOR EACH ROW EXECUTE FUNCTION public.issue_4830_free_line_guard();

-- ---------------------------------------------------------------------------
-- 3. Tickets: their line, and whether they sit outside capacity.
-- ---------------------------------------------------------------------------
ALTER TABLE public.tickets
  ADD COLUMN order_line_item_id uuid REFERENCES public.order_line_items(id),
  ADD COLUMN outside_capacity boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS tickets_order_line_item_idx
  ON public.tickets (order_line_item_id) WHERE order_line_item_id IS NOT NULL;

-- MINGLA-INVARIANT: I-OUTSIDE-CAPACITY-ONLY-FREE | issue #4830 | tickets.outside_capacity is true only on a ticket of a free line (free_with_line_item_id set); issue_4830_outside_capacity_guard refuses anything else.
CREATE OR REPLACE FUNCTION public.issue_4830_outside_capacity_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.outside_capacity AND NOT EXISTS (
    SELECT 1 FROM public.order_line_items l
     WHERE l.id = NEW.order_line_item_id
       AND l.free_with_line_item_id IS NOT NULL
       AND l.order_id = NEW.order_id
  ) THEN
    RAISE EXCEPTION 'outside_capacity_needs_free_line';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4830_outside_capacity_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4830_outside_capacity_guard
  BEFORE INSERT OR UPDATE OF outside_capacity, order_line_item_id ON public.tickets
  FOR EACH ROW EXECUTE FUNCTION public.issue_4830_outside_capacity_guard();

-- The sold/held counters recompute on (status, ticket_type_id); a flip of
-- outside_capacity must recompute too.
DO $trg$
DECLARE v_def text;
BEGIN
  SELECT pg_get_triggerdef(oid) INTO v_def FROM pg_trigger
   WHERE tgrelid = 'public.tickets'::regclass AND tgname = 'issue_2491_tickets_counters';
  IF v_def IS NULL THEN RAISE EXCEPTION 'issue #4830: issue_2491_tickets_counters missing'; END IF;
  IF v_def LIKE '%UPDATE OF%' AND v_def NOT LIKE '%outside_capacity%' THEN
    EXECUTE 'DROP TRIGGER issue_2491_tickets_counters ON public.tickets';
    EXECUTE replace(v_def, 'UPDATE OF ', 'UPDATE OF outside_capacity, ');
  END IF;
END;
$trg$;

-- ---------------------------------------------------------------------------
-- 4. The dark switch (a table flag, not a secret).
-- ---------------------------------------------------------------------------
INSERT INTO public.feature_flags (flag_key, is_enabled, description)
VALUES ('buy_x_get_y_enabled', false,
  'Issue #4830: Buy X, get Y free ticket offers. Off until every surface is live.')
ON CONFLICT (flag_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. issue_4830_free_units: the only place free tickets are computed.
-- ---------------------------------------------------------------------------
-- MINGLA-INVARIANT: I-FREE-UNITS-SERVER-OWNED | issue #4830 | Only issue_4830_free_units computes free tickets, addForNext and nextFreeQty; quotes, sessions and the door read it and clients render its numbers (gates: the tampered-quote pg17 test and the client no-arithmetic test).
CREATE OR REPLACE FUNCTION public.issue_4830_free_units(
  p_ticket_type_id uuid,
  p_paid_qty integer,
  p_buyer jsonb,
  p_at timestamptz,
  p_lock boolean
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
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
    IF v_tt.valid_occurrence_keys IS NOT NULL THEN
      v_room := COALESCE(public.issue_3281_listed_remaining(v_tt.id), 0) - v_paid;
    ELSE
      v_room := v_tt.quantity_total - public.issue_2491_derived_sold(v_tt.id)
                - public.issue_2491_derived_held(v_tt.id) - v_paid;
    END IF;
    v_room := GREATEST(v_room, 0);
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
REVOKE ALL ON FUNCTION public.issue_4830_free_units(uuid,integer,jsonb,timestamptz,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4830_free_units(uuid,integer,jsonb,timestamptz,boolean) TO service_role;
COMMENT ON FUNCTION public.issue_4830_free_units(uuid,integer,jsonb,timestamptz,boolean) IS
  'Issue #4830: the only computation of Buy X, get Y free tickets for a paid quantity (earned, per-buyer cap, offer cap, capacity mode, near-full rule, add-more hint). p_lock takes the offer row FOR UPDATE.';

-- The quote line's `free` object (the client contract in discountQuote.ts).
CREATE OR REPLACE FUNCTION public.issue_4830_quote_free(p_free jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'quantity', (p_free->>'freeQty')::integer,
    'earnedQty', (p_free->>'earnedQty')::integer,
    'offerName', p_free->>'name',
    'buy', (p_free->>'buy')::integer,
    'get', (p_free->>'get')::integer,
    'addForNext', (p_free->>'addForNext')::integer,
    'nextFreeQty', (p_free->>'nextFreeQty')::integer,
    'blocked', (p_free->>'blocked')::boolean,
    'reason', p_free->>'reason',
    'outsideCapacity', (p_free->>'outsideCapacity')::boolean);
$function$;
REVOKE ALL ON FUNCTION public.issue_4830_quote_free(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4830_quote_free(jsonb) TO service_role;

-- The quote digest covers each line's free quantity and blocked flag. With
-- no offer in the cart the digest is byte-identical to before (SC-2.11).
CREATE OR REPLACE FUNCTION public.issue_4830_free_digest(p_digest text, p_free jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_temp'
AS $function$
  SELECT CASE WHEN p_free IS NULL OR p_free = '{}'::jsonb THEN p_digest
    ELSE md5(COALESCE(p_digest,'') || '|4830|' || (
      SELECT string_agg(k || ':' || COALESCE(p_free->k->>'discountId','') || ':' ||
                        COALESCE(p_free->k->>'freeQty','0') || ':' ||
                        COALESCE(p_free->k->>'blocked','false'), ',' ORDER BY k)
        FROM jsonb_object_keys(p_free) k)) END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4830_free_digest(text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4830_free_digest(text,jsonb) TO service_role;


-- ---------------------------------------------------------------------------
-- 6. The writer accepts buy_x_get_y (rank 30+, like sale_price).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_3872_upsert_discount(p_actor uuid, p_action text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_id uuid;
  v_brand uuid;
  v_kind text;
  v_rank integer;
  v_row public.brand_discounts%ROWTYPE;
  v_t jsonb;
  v_target_brand uuid;
  v_target_count integer;
  v_target_kind text;
  v_target_id uuid;
  v_list_minor integer;
  v_brand_currency text;
BEGIN
  v_id := NULLIF(p_payload->>'id','')::uuid;
  v_brand := NULLIF(p_payload->>'brandId','')::uuid;

  IF v_id IS NOT NULL THEN
    SELECT * INTO v_row FROM public.brand_discounts WHERE id=v_id FOR UPDATE;
    IF v_row.id IS NULL THEN RAISE EXCEPTION 'discount_not_found'; END IF;
    v_brand := v_row.brand_id;
  END IF;
  IF v_brand IS NULL THEN RAISE EXCEPTION 'brand_required'; END IF;

  v_kind := COALESCE(p_payload->>'kind',v_row.kind);
  v_rank := COALESCE(public.biz_brand_effective_rank(v_brand,p_actor),0);
  IF v_rank < (CASE WHEN v_kind='code' THEN 20 ELSE 30 END) THEN
    RAISE EXCEPTION 'insufficient_permission';
  END IF;
  IF v_kind='voucher' THEN RAISE EXCEPTION 'kind_not_available'; END IF;
  SELECT upper(COALESCE(pricing_currency,default_currency))
    INTO v_brand_currency FROM public.brands WHERE id=v_brand;

  IF p_action='create' THEN
    IF v_kind IN ('automatic','sale_price') AND (
      SELECT count(*) FROM public.brand_discounts
       WHERE brand_id=v_brand AND kind IN ('automatic','sale_price')
         AND status='active' AND deleted_at IS NULL
    ) >= 20 THEN RAISE EXCEPTION 'too_many_automatics'; END IF;

    INSERT INTO public.brand_discounts(
      brand_id,kind,code,name,value_type,value_bps,value_minor,currency,
      scope_kind,combines_with,starts_at,ends_at,schedule,ends_after_count,
      max_total_uses,max_uses_per_buyer,min_subtotal_minor,status,source,
      source_ref,created_by,
      buy_qty,get_qty,max_free_per_buyer,combine_with_sale_price,combine_with_codes,
      combine_with_automatic,free_counts_toward_capacity,free_total_cap,near_full_behaviour
    ) VALUES (
      v_brand,v_kind,
      NULLIF(upper(regexp_replace(btrim(COALESCE(p_payload->>'code','')),'[\s-]','','g')),''),
      p_payload->>'name',
      CASE WHEN v_kind='buy_x_get_y' THEN COALESCE(p_payload->>'valueType','free_units') ELSE p_payload->>'valueType' END,
      NULLIF(p_payload->>'valueBps','')::integer,
      NULLIF(p_payload->>'valueMinor','')::integer,
      CASE WHEN v_kind='buy_x_get_y' OR p_payload->>'valueType'='percent' THEN NULL ELSE v_brand_currency END,
      p_payload->>'scopeKind',
      CASE WHEN v_kind='buy_x_get_y' THEN 'any' ELSE COALESCE(p_payload->>'combinesWith',
        CASE WHEN v_kind IN ('automatic','sale_price') THEN 'any' ELSE 'automatic_only' END) END,
      COALESCE(NULLIF(p_payload->>'startsAt','')::timestamptz,now()),
      NULLIF(p_payload->>'endsAt','')::timestamptz,
      p_payload->'schedule',NULLIF(p_payload->>'endsAfterCount','')::integer,
      NULLIF(p_payload->>'maxTotalUses','')::integer,
      NULLIF(p_payload->>'maxUsesPerBuyer','')::integer,
      NULLIF(p_payload->>'minSubtotalMinor','')::integer,
      COALESCE(p_payload->>'status','active'),COALESCE(p_payload->>'source','host'),
      NULLIF(p_payload->>'sourceRef','')::uuid,p_actor,
      -- #4830: the offer settings exist only on a buy_x_get_y; defaults per spec.
      CASE WHEN v_kind='buy_x_get_y' THEN NULLIF(p_payload->>'buyQty','')::integer END,
      CASE WHEN v_kind='buy_x_get_y' THEN NULLIF(p_payload->>'getQty','')::integer END,
      CASE WHEN v_kind='buy_x_get_y' THEN NULLIF(p_payload->>'maxFreePerBuyer','')::integer END,
      CASE WHEN v_kind='buy_x_get_y' THEN COALESCE(NULLIF(p_payload->>'combineWithSalePrice','')::boolean,true) END,
      CASE WHEN v_kind='buy_x_get_y' THEN COALESCE(NULLIF(p_payload->>'combineWithCodes','')::boolean,false) END,
      CASE WHEN v_kind='buy_x_get_y' THEN COALESCE(NULLIF(p_payload->>'combineWithAutomatic','')::boolean,false) END,
      CASE WHEN v_kind='buy_x_get_y' THEN COALESCE(NULLIF(p_payload->>'freeCountsTowardCapacity','')::boolean,true) END,
      CASE WHEN v_kind='buy_x_get_y' THEN NULLIF(p_payload->>'freeTotalCap','')::integer END,
      CASE WHEN v_kind='buy_x_get_y' THEN COALESCE(NULLIF(p_payload->>'nearFullBehaviour',''),'allow_paid') END
    ) RETURNING * INTO v_row;
    v_id := v_row.id;
  ELSIF p_action='update' THEN
    IF v_row.version<>COALESCE(NULLIF(p_payload->>'version','')::integer,-1) THEN
      RAISE EXCEPTION 'version_conflict';
    END IF;
    -- #4830: an offer stays an offer (its settings columns are kind-bound).
    IF p_payload?'kind' AND (p_payload->>'kind'='buy_x_get_y') <> (v_row.kind='buy_x_get_y') THEN
      RAISE EXCEPTION 'kind_not_available';
    END IF;
    UPDATE public.brand_discounts SET
      kind = CASE WHEN p_payload?'kind' THEN p_payload->>'kind' ELSE kind END,
      code = CASE WHEN p_payload?'code' THEN NULLIF(upper(regexp_replace(btrim(COALESCE(p_payload->>'code','')),'[\s-]','','g')),'') ELSE code END,
      name = CASE WHEN p_payload?'name' THEN p_payload->>'name' ELSE name END,
      value_type = CASE WHEN p_payload?'valueType' THEN p_payload->>'valueType' ELSE value_type END,
      value_bps = CASE WHEN p_payload?'valueBps' THEN NULLIF(p_payload->>'valueBps','')::integer ELSE value_bps END,
      value_minor = CASE WHEN p_payload?'valueMinor' THEN NULLIF(p_payload->>'valueMinor','')::integer ELSE value_minor END,
      currency = CASE
        WHEN kind='buy_x_get_y' THEN NULL
        WHEN p_payload?'valueType' AND p_payload->>'valueType'='percent' THEN NULL
        WHEN p_payload?'valueType' OR p_payload?'valueMinor' THEN v_brand_currency
        ELSE currency END,
      scope_kind = CASE WHEN p_payload?'scopeKind' THEN p_payload->>'scopeKind' ELSE scope_kind END,
      combines_with = CASE WHEN p_payload?'combinesWith' THEN p_payload->>'combinesWith' ELSE combines_with END,
      starts_at = CASE WHEN p_payload?'startsAt' THEN (p_payload->>'startsAt')::timestamptz ELSE starts_at END,
      ends_at = CASE WHEN p_payload?'endsAt' THEN NULLIF(p_payload->>'endsAt','')::timestamptz ELSE ends_at END,
      schedule = CASE WHEN p_payload?'schedule' THEN p_payload->'schedule' ELSE schedule END,
      ends_after_count = CASE WHEN p_payload?'endsAfterCount' THEN NULLIF(p_payload->>'endsAfterCount','')::integer ELSE ends_after_count END,
      max_total_uses = CASE WHEN p_payload?'maxTotalUses' THEN NULLIF(p_payload->>'maxTotalUses','')::integer ELSE max_total_uses END,
      max_uses_per_buyer = CASE WHEN p_payload?'maxUsesPerBuyer' THEN NULLIF(p_payload->>'maxUsesPerBuyer','')::integer ELSE max_uses_per_buyer END,
      min_subtotal_minor = CASE WHEN p_payload?'minSubtotalMinor' THEN NULLIF(p_payload->>'minSubtotalMinor','')::integer ELSE min_subtotal_minor END,
      buy_qty = CASE WHEN kind<>'buy_x_get_y' THEN NULL WHEN p_payload?'buyQty' THEN NULLIF(p_payload->>'buyQty','')::integer ELSE buy_qty END,
      get_qty = CASE WHEN kind<>'buy_x_get_y' THEN NULL WHEN p_payload?'getQty' THEN NULLIF(p_payload->>'getQty','')::integer ELSE get_qty END,
      max_free_per_buyer = CASE WHEN kind<>'buy_x_get_y' THEN NULL WHEN p_payload?'maxFreePerBuyer' THEN NULLIF(p_payload->>'maxFreePerBuyer','')::integer ELSE max_free_per_buyer END,
      combine_with_sale_price = CASE WHEN kind<>'buy_x_get_y' THEN NULL WHEN p_payload?'combineWithSalePrice' THEN (p_payload->>'combineWithSalePrice')::boolean ELSE combine_with_sale_price END,
      combine_with_codes = CASE WHEN kind<>'buy_x_get_y' THEN NULL WHEN p_payload?'combineWithCodes' THEN (p_payload->>'combineWithCodes')::boolean ELSE combine_with_codes END,
      combine_with_automatic = CASE WHEN kind<>'buy_x_get_y' THEN NULL WHEN p_payload?'combineWithAutomatic' THEN (p_payload->>'combineWithAutomatic')::boolean ELSE combine_with_automatic END,
      free_counts_toward_capacity = CASE WHEN kind<>'buy_x_get_y' THEN NULL WHEN p_payload?'freeCountsTowardCapacity' THEN (p_payload->>'freeCountsTowardCapacity')::boolean ELSE free_counts_toward_capacity END,
      free_total_cap = CASE WHEN kind<>'buy_x_get_y' THEN NULL WHEN p_payload?'freeTotalCap' THEN NULLIF(p_payload->>'freeTotalCap','')::integer ELSE free_total_cap END,
      near_full_behaviour = CASE WHEN kind<>'buy_x_get_y' THEN NULL WHEN p_payload?'nearFullBehaviour' THEN p_payload->>'nearFullBehaviour' ELSE near_full_behaviour END,
      needs_attention = NULL
    WHERE id=v_id RETURNING * INTO v_row;
    DELETE FROM public.brand_discount_targets WHERE discount_id=v_id;
  ELSIF p_action IN ('pause','resume','end') THEN
    UPDATE public.brand_discounts
       SET status=CASE p_action WHEN 'pause' THEN 'paused' WHEN 'resume' THEN 'active' ELSE 'ended' END,
           ended_reason=CASE WHEN p_action='end' THEN 'host' ELSE NULL END
     WHERE id=v_id RETURNING * INTO v_row;
  ELSIF p_action='delete_draft' THEN
    IF v_row.status<>'draft' OR (v_row.created_by<>p_actor AND v_rank<50) THEN
      RAISE EXCEPTION 'delete_not_allowed';
    END IF;
    UPDATE public.brand_discounts SET deleted_at=now() WHERE id=v_id RETURNING * INTO v_row;
  ELSE
    RAISE EXCEPTION 'discount_action_invalid';
  END IF;

  IF p_action IN ('create','update') THEN
    FOR v_t IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'targets','[]'::jsonb)) LOOP
      v_target_brand := NULL;
      IF v_t->>'targetKind'='event' THEN
        SELECT brand_id INTO v_target_brand FROM public.events
         WHERE id=(v_t->>'targetId')::uuid AND event_type<>'rsvp' AND deleted_at IS NULL;
      ELSIF v_t->>'targetKind'='ticket_type' THEN
        SELECT e.brand_id INTO v_target_brand FROM public.ticket_types tt
        JOIN public.events e ON e.id=tt.event_id
         WHERE tt.id=(v_t->>'targetId')::uuid AND tt.deleted_at IS NULL AND e.deleted_at IS NULL;
      ELSIF v_t->>'targetKind'='menu_item' THEN
        SELECT brand_id INTO v_target_brand FROM public.menu_items WHERE id=(v_t->>'targetId')::uuid;
      ELSIF v_t->>'targetKind' IN ('venue_menu','venue_deposit') THEN
        SELECT brand_id INTO v_target_brand FROM public.venue_listings WHERE id=(v_t->>'targetId')::uuid;
      ELSIF v_t->>'targetKind'='listing_kind' THEN
        v_target_brand := v_brand;
      END IF;
      IF v_target_brand IS NULL THEN RAISE EXCEPTION 'target_not_discountable'; END IF;
      IF v_target_brand<>v_brand THEN RAISE EXCEPTION 'target_not_in_brand'; END IF;
      -- #4830 Bug A: listing_kind belongs only to a listing_kind target.
      -- Installed Host builds send listingKind on item targets too; the
      -- writer drops it there instead of tripping bdt_shape.
      INSERT INTO public.brand_discount_targets(discount_id,target_kind,listing_kind,target_id)
      VALUES(v_id,v_t->>'targetKind',
        CASE WHEN v_t->>'targetKind'='listing_kind' THEN NULLIF(v_t->>'listingKind','') END,
        NULLIF(v_t->>'targetId','')::uuid);
    END LOOP;

    SELECT count(*),min(target_kind),min(target_id::text)::uuid
      INTO v_target_count,v_target_kind,v_target_id
      FROM public.brand_discount_targets WHERE discount_id=v_id;
    IF (v_row.value_type='set_price' OR v_row.kind='sale_price') AND v_target_count<>1 THEN
      RAISE EXCEPTION 'set_price_needs_one_item';
    END IF;
    IF v_row.value_type='set_price' OR v_row.kind='sale_price' THEN
      IF v_target_kind='ticket_type' THEN
        SELECT price_cents INTO v_list_minor FROM public.ticket_types WHERE id=v_target_id;
      ELSIF v_target_kind='menu_item' THEN
        SELECT price_cents INTO v_list_minor FROM public.menu_items WHERE id=v_target_id;
      ELSIF v_target_kind='venue_deposit' THEN
        SELECT fee_amount_cents INTO v_list_minor FROM public.venue_reservation_settings WHERE venue_id=v_target_id;
      END IF;
      IF v_list_minor IS NULL THEN RAISE EXCEPTION 'target_not_discountable'; END IF;
      IF v_row.value_minor>=v_list_minor THEN RAISE EXCEPTION 'set_price_not_lower'; END IF;
    END IF;
  END IF;

  SELECT * INTO v_row FROM public.brand_discounts WHERE id=v_id;
  RETURN to_jsonb(v_row)||jsonb_build_object('targets',COALESCE((
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.created_at,t.id)
      FROM public.brand_discount_targets t WHERE t.discount_id=v_id
  ),'[]'::jsonb));
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'code_taken';
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3872_target_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_discount public.brand_discounts%ROWTYPE;
BEGIN
  SELECT * INTO v_discount FROM public.brand_discounts WHERE id = NEW.discount_id;
  -- #4624: an offering-scoped discount covers whole offerings only.
  IF v_discount.scope_kind = 'listings'
     AND NEW.target_kind NOT IN ('event','venue_menu','venue_deposit') THEN
    RAISE EXCEPTION 'listings_target_invalid';
  END IF;

  IF v_discount.value_type = 'set_price' OR v_discount.kind = 'sale_price' THEN
    IF NEW.target_kind NOT IN ('ticket_type','menu_item','venue_deposit') THEN
      RAISE EXCEPTION 'set_price_needs_one_item';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.brand_discount_targets
      WHERE discount_id = NEW.discount_id AND id <> NEW.id
    ) THEN
      RAISE EXCEPTION 'set_price_needs_one_item';
    END IF;
  END IF;

  -- #4830: an offer targets exactly one paid ticket type and never overlaps
  -- another active or paused offer on that ticket.
  IF v_discount.kind = 'buy_x_get_y' THEN
    IF NEW.target_kind <> 'ticket_type' OR EXISTS (
      SELECT 1 FROM public.brand_discount_targets
      WHERE discount_id = NEW.discount_id AND id <> NEW.id
    ) THEN
      RAISE EXCEPTION 'offer_needs_paid_ticket';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.ticket_types tt
      WHERE tt.id = NEW.target_id AND tt.deleted_at IS NULL
        AND COALESCE(tt.price_cents, 0) > 0 AND NOT COALESCE(tt.is_free, false)
    ) THEN
      RAISE EXCEPTION 'offer_needs_paid_ticket';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.brand_discount_targets t
      JOIN public.brand_discounts d ON d.id = t.discount_id
      WHERE t.discount_id <> NEW.discount_id
        AND t.target_kind = 'ticket_type'
        AND t.target_id = NEW.target_id
        AND t.orphaned_at IS NULL
        AND d.kind = 'buy_x_get_y'
        AND d.status IN ('active','paused')
        AND d.deleted_at IS NULL
        AND tstzrange(d.starts_at, d.ends_at, '[)') &&
            tstzrange(v_discount.starts_at, v_discount.ends_at, '[)')
    ) THEN
      RAISE EXCEPTION 'offer_overlap';
    END IF;
  END IF;

  IF v_discount.kind = 'sale_price' AND EXISTS (
    SELECT 1
    FROM public.brand_discount_targets t
    JOIN public.brand_discounts d ON d.id = t.discount_id
    WHERE t.discount_id <> NEW.discount_id
      AND t.target_kind = NEW.target_kind
      AND t.target_id = NEW.target_id
      AND t.orphaned_at IS NULL
      AND d.brand_id = v_discount.brand_id
      AND d.kind = 'sale_price'
      AND d.status IN ('active','paused')
      AND d.deleted_at IS NULL
      AND tstzrange(d.starts_at, d.ends_at, '[)') &&
          tstzrange(v_discount.starts_at, v_discount.ends_at, '[)')
  ) THEN
    RAISE EXCEPTION 'sale_price_overlap';
  END IF;
  RETURN NEW;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 7. Counters ignore outside-capacity tickets and holds (C-1).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.issue_2491_derived_sold(p_ticket_type_id uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(count(*), 0)::integer
    FROM public.tickets t
   WHERE t.ticket_type_id = p_ticket_type_id
     AND t.status IN ('valid', 'used', 'transferred')
     -- #4830 C-1: a free ticket minted outside capacity never takes a seat.
     AND NOT t.outside_capacity;
$function$;

CREATE OR REPLACE FUNCTION public.issue_2491_derived_held(p_ticket_type_id uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(SUM(i.quantity), 0)::integer
    FROM public.ticket_checkout_session_items i
    JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
   WHERE i.ticket_type_id = p_ticket_type_id
     AND s.expires_at > now()
     AND s.status IN ('pending_free', 'requires_payment', 'processing_payment', 'awaiting_web_redirect')
     -- #4830 C-1: a held free unit outside capacity never takes a seat.
     AND NOT i.outside_capacity;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3313_ticket_type_occurrence_sold(p_ticket_type_id uuid, p_event_date_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sold integer;
BEGIN
  SELECT count(*)::integer INTO v_sold
    FROM public.tickets t
   WHERE t.ticket_type_id = p_ticket_type_id
     AND t.status IN ('valid', 'used', 'transferred')
     AND NOT t.outside_capacity  -- #4830 C-1
     AND (
       EXISTS (SELECT 1 FROM public.ticket_event_dates ted
                WHERE ted.ticket_id = t.id AND ted.event_date_id = p_event_date_id)
       OR NOT EXISTS (SELECT 1 FROM public.ticket_event_dates ted
                       WHERE ted.ticket_id = t.id)
     );
  RETURN COALESCE(v_sold, 0);
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3313_ticket_type_occurrence_taken(p_ticket_type_id uuid, p_event_date_id uuid, p_exclude_session_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_held integer;
BEGIN
  SELECT COALESCE(SUM(
           CASE
             -- A by-date line holds that date's own count, zero when omitted.
             WHEN jsonb_typeof(i.by_date) = 'object'
               THEN COALESCE((i.by_date ->> p_event_date_id::text)::integer, 0)
             WHEN sd.day_count = 0 THEN i.quantity
             WHEN COALESCE(s.multi_date_pricing_mode_snapshot, 'per_day') = 'per_day'
               THEN i.quantity / sd.day_count
             ELSE i.quantity
           END
         ), 0)::integer
    INTO v_held
    FROM public.ticket_checkout_session_items i
    JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
    CROSS JOIN LATERAL (
      SELECT count(*)::integer AS day_count,
             COALESCE(bool_or(x.event_date_id = p_event_date_id), false) AS has_night
        FROM public.ticket_checkout_session_event_dates x
       WHERE x.checkout_session_id = s.id
    ) sd
   WHERE i.ticket_type_id = p_ticket_type_id
     AND NOT i.outside_capacity  -- #4830 C-1
     AND s.expires_at > now()
     AND s.status IN ('pending_free', 'requires_payment', 'processing_payment', 'awaiting_web_redirect')
     -- a finalized or revoked session holds nothing (its tickets, if any,
     -- are counted as sold); the caller's own session can be excluded.
     AND s.order_id IS NULL
     AND s.revoked_at IS NULL
     AND (p_exclude_session_id IS NULL OR s.id <> p_exclude_session_id)
     AND (sd.day_count = 0 OR sd.has_night);

  RETURN public.issue_3313_ticket_type_occurrence_sold(p_ticket_type_id, p_event_date_id)
         + COALESCE(v_held, 0);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pg_public_ticket_types_remaining(p_event_id uuid)
 RETURNS TABLE(ticket_type_id uuid, sold integer, remaining integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    tt.id AS ticket_type_id,
    COALESCE(s.sold, 0)::int AS sold,
    CASE
      WHEN tt.is_unlimited THEN NULL
      WHEN tt.quantity_total IS NULL THEN NULL
      -- issue #3281 — per date: the best upcoming date, so a ticket only reads
      -- sold out once every one of its dates is.
      WHEN tt.valid_occurrence_keys IS NOT NULL THEN public.issue_3281_listed_remaining(tt.id)
      ELSE GREATEST(tt.quantity_total - COALESCE(s.sold, 0), 0)::int
    END AS remaining
  FROM public.ticket_types tt
  LEFT JOIN (
    SELECT t.ticket_type_id, COUNT(*)::int AS sold
    FROM public.tickets t
    WHERE t.status IN ('valid', 'used', 'transferred')
      AND NOT t.outside_capacity  -- #4830 C-1
    GROUP BY t.ticket_type_id
  ) s ON s.ticket_type_id = tt.id
  WHERE tt.event_id = p_event_id
    AND tt.deleted_at IS NULL
    AND COALESCE(tt.is_hidden, false) = false
    -- issue #2117 -- Class B (§4.3): this reader is keyed on an offering but
    -- NEVER resolves it -- which is exactly why the naive "does the body
    -- reference the offering table" test misses it -- so it gains ONE conjunct
    -- calling the identifier form of the gate. Nothing else in the body
    -- changes. Audience 'direct' by the same AR-2 derivation recorded on the
    -- per-tier pricing reader. Documented empty value: ZERO ROWS. It does NOT
    -- raise -- a raise would be an observable behavioural change and is out of
    -- contract.
    AND public.pg_offering_passes_visibility_gate(p_event_id, 'direct');
$function$;

-- ---------------------------------------------------------------------------
-- 8. The quote returns each line's server-computed free tickets.
-- ---------------------------------------------------------------------------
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
    PERFORM public.issue_3281_assert_line_days(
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
    'tz',COALESCE(v_event.timezone,'UTC')) ORDER BY ord),'[]'::jsonb)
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
  SELECT jsonb_object_agg(i->>'ticketTypeId',f.free)
    INTO v_free
    FROM jsonb_array_elements(v_items) i
    CROSS JOIN LATERAL (SELECT public.issue_4830_free_units(
      (i->>'ticketTypeId')::uuid,(i->>'quantity')::integer,v_buyer,now(),false) AS free) f
   WHERE f.free->>'discountId' IS NOT NULL;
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

-- ---------------------------------------------------------------------------
-- 9. Host reads: paid and free per ticket type (rank-checked).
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
                 AND o2.payment_status IN ('paid','partial_refund')), 0)
  FROM public.ticket_types tt
  LEFT JOIN public.tickets tk
    ON tk.ticket_type_id = tt.id AND tk.status IN ('valid','used','transferred')
  LEFT JOIN public.order_line_items fl
    ON fl.id = tk.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL
  WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL
  GROUP BY tt.id;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4830_event_ticket_split(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4830_event_ticket_split(uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public.issue_4830_event_ticket_split(uuid) IS
  'Issue #4830: per ticket type, valid paid and free tickets (and free outside capacity) and paid net, for the Host "N paid, M free" reads. Order managers only.';

COMMIT;
