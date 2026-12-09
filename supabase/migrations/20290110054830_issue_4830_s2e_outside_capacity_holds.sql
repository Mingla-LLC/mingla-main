-- issue #4830 — Buy X, get Y free: TEST rework 1 (F1, F3, F4 server side).
--
-- F1 (C-3). In "free tickets don't use capacity" mode a held free ticket is an
--    outside-capacity session item. Every counter that compares held or sold
--    places with a ticket's capacity now skips outside-capacity rows, so a free
--    ticket never uses up, frees or blocks a paid place:
--      * issue_1930_ticket_checkout_create_session_base   (the shared check's v_reserved)
--      * issue_1930_ticket_session_authorized             (finalize re-check: sold, others' holds,
--                                                           and this session's own free item)
--      * issue_2947_release_newest_holds / _note_expired_session / _expire_no_ref_holds
--                                                         (queue: places freed by a hold)
--      * issue_3281_ticket_type_slot_taken, issue_3281_experience_date_bookable_ticket_types,
--        pg_experience_slot_availability                  (slot holds and slot sold)
--      * biz_comp_issue, issue_3827_issue_link_signup(_days), pg_ticket_link_resolve,
--        pg_direct_event_checkout_bundle                  (other remaining-place readers)
--    Each body is re-emitted verbatim from the database the migration chain
--    builds, behind an md5 drift guard, with only the filter added (marked
--    "#4830 C-3" / "#4830 F1").
-- F3. issue_3872_upsert_discount refuses a buy_x_get_y offer that does not end
--    with exactly one target (offer_needs_paid_ticket), so a create without
--    targets, or an update that cleared them, can no longer save an offer that
--    silently never applies.
-- F4. Two new reads: issue_4830_event_guest_capacity (Guests footer) and
--    issue_4830_roster_export_free (server roster CSV Free / Outside capacity).
--
-- New migration rather than an edit: 20290110014830..044830 are pushed on the
-- branch (never applied anywhere); this keeps the reviewed files unchanged.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_3872_upsert_discount(uuid,text,jsonb)','4cc784f9864edb1bd3d7c0303ea2eb9e'),
    ('public.issue_1930_ticket_checkout_create_session_base(uuid,uuid,text,text,text,boolean,jsonb,text,timestamp with time zone,integer,text,uuid[],timestamp with time zone,timestamp with time zone,integer,text,text)','19efb1e05d95f5dcbb039a733862a5c5'),
    ('public.issue_1930_ticket_session_authorized(uuid,uuid)','dc531494fbb92476d292cdbb5481ae42'),
    ('public.issue_2947_release_newest_holds(uuid)','45d68e893f656ed093b964e024325237'),
    ('public.issue_2947_note_expired_session(uuid,timestamp with time zone)','dee24eade8ac2fe3007c97d2e5e36c9e'),
    ('public.issue_2947_expire_no_ref_holds(timestamp with time zone,integer)','0bf2f925984fbacb7f2cfa3c78a889bc'),
    ('public.issue_3281_ticket_type_slot_taken(uuid,uuid,timestamp with time zone,timestamp with time zone,uuid)','23a55cf877e2b978268f1f3e687f8636'),
    ('public.issue_3281_experience_date_bookable_ticket_types(uuid,uuid)','4dec7027dffdb1466bafc7324cb52650'),
    ('public.pg_experience_slot_availability(uuid,uuid,uuid)','cba5092de27802d10c9d0a7e043d97c1'),
    ('public.biz_comp_issue(uuid,uuid,uuid,uuid,jsonb,text,uuid,text)','9ec0115fdb320825d598129f8e6c045a'),
    ('public.issue_3827_issue_link_signup(uuid,uuid,text)','a9f941aa6684de370b97f5b936a24eb8'),
    ('public.issue_3827_issue_link_signup_days(uuid,uuid,text)','05e25b2e1da43c98729d218b22d81835'),
    ('public.pg_ticket_link_resolve(text)','50f910ba8d485416c5155c7ad4257128'),
    ('public.pg_direct_event_checkout_bundle(uuid,text,text)','efeb1bf38a171223a277929cea9d656c')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #4830 S2e drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- ---------------------------------------------------------------------------
-- 1-2. Re-emitted bodies (F3 writer, then the F1 / C-3 counters).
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
    -- #4830 F3: an offer always has exactly one paid ticket. Zero targets
    -- (a create without targets, or an update that cleared them) would save an
    -- offer that silently never applies; refuse it with the named reason.
    IF v_row.kind='buy_x_get_y' AND v_target_count<>1 THEN
      RAISE EXCEPTION 'offer_needs_paid_ticket';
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
         AND NOT i.outside_capacity  -- #4830 F1 (C-3): outside-capacity holds never use a paid place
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

CREATE OR REPLACE FUNCTION public.issue_1930_ticket_session_authorized(p_session_id uuid, p_event_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_event public.events%ROWTYPE; v_bad boolean;
  v_session public.ticket_checkout_sessions%ROWTYPE; v_decision text;
  v_per_occurrence boolean; -- issue #3313
BEGIN
  SELECT * INTO v_event FROM public.events WHERE id=p_event_id;
  IF public.issue_1930_event_sale_reason(v_event) <> 'sellable' THEN RETURN false; END IF;
  -- #2101 — the sole decision owner, consuming this session's snapshots. It
  -- takes event -> brand in the canonical order before any lower-order row.
  SELECT * INTO v_session FROM public.ticket_checkout_sessions
    WHERE id=p_session_id AND event_id=p_event_id;
  IF NOT FOUND THEN RETURN false; END IF;
  v_decision := public.issue_2101_ticket_checkout_access_decision(
    p_event_id, v_session.buyer_user_id,
    v_session.checkout_access_mode_snapshot,
    v_session.checkout_access_restrictive_epoch_snapshot,
    v_session.checkout_access_membership_id_snapshot,
    v_session.checkout_access_membership_epoch_snapshot);
  IF v_decision NOT IN ('allowed_unrestricted','allowed_named') THEN RETURN false; END IF;
  v_per_occurrence := COALESCE(
    (public.issue_3313_event_day_choice(p_event_id) ->> 'perOccurrenceCapacity')::boolean, false);
  IF NOT EXISTS(SELECT 1 FROM public.ticket_checkout_sessions s
    WHERE s.id=p_session_id AND s.event_id=p_event_id AND s.revoked_at IS NULL
      AND s.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect'))
  THEN RETURN false; END IF;
  -- issue #4271 — a pay code's checkout is payable only while its code is.
  IF v_session.door_pay_code_id IS NOT NULL
     AND NOT public.issue_4271_door_session_payable(p_session_id) THEN
    RETURN false;
  END IF;
  SELECT EXISTS(
    SELECT 1 FROM public.ticket_checkout_session_items i
    LEFT JOIN public.ticket_types tt ON tt.id=i.ticket_type_id AND tt.event_id=p_event_id
    WHERE i.checkout_session_id=p_session_id AND (
      tt.id IS NULL OR tt.deleted_at IS NOT NULL OR tt.is_hidden OR tt.is_disabled
      -- issue #4271 — a door-only tier passes only inside its own code's session.
      OR (NOT tt.available_online
        AND NOT public.issue_4271_door_code_allows_tier(v_session.door_pay_code_id, tt.id))
      OR (tt.sale_start_at IS NOT NULL AND tt.sale_start_at > now())
      OR (tt.sale_end_at IS NOT NULL AND tt.sale_end_at <= now())
      -- issue #3313 — a recurring event's capacity is PER NIGHT, so the
      -- finalize-time re-check measures each of this session's nights (every
      -- upcoming night when it has none): everyone else's sold + held places
      -- that night, plus this session's own places that night. The shared
      -- whole-run check below stays for every other event. DELETE THIS and a
      -- second night's buyer is authorised at reserve and refused at finalize.
      -- issue #3281 — a day-limited ticket is measured per date, on its dates.
      OR ((v_per_occurrence OR tt.valid_occurrence_keys IS NOT NULL)
        AND NOT i.outside_capacity  -- #4830 C-3
        AND NOT tt.is_unlimited AND tt.quantity_total IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM public.event_dates night
           WHERE night.event_id = p_event_id
             AND (tt.valid_occurrence_keys IS NULL
               OR night.occurrence_key = ANY (tt.valid_occurrence_keys))
             AND (
               EXISTS (SELECT 1 FROM public.ticket_checkout_session_event_dates sd
                        WHERE sd.checkout_session_id = p_session_id AND sd.event_date_id = night.id)
               OR (NOT EXISTS (SELECT 1 FROM public.ticket_checkout_session_event_dates sd
                                WHERE sd.checkout_session_id = p_session_id)
                   AND night.end_at > now())
             )
             AND public.issue_3313_ticket_type_occurrence_taken(tt.id, night.id, p_session_id)
                 + CASE
                     WHEN jsonb_typeof(i.by_date) = 'object'
                       THEN COALESCE((i.by_date ->> night.id::text)::integer, 0)
                     WHEN COALESCE(v_session.multi_date_pricing_mode_snapshot, 'per_day') = 'per_day'
                          AND (SELECT count(*) FROM public.ticket_checkout_session_event_dates sd
                                WHERE sd.checkout_session_id = p_session_id) > 0
                       THEN i.quantity / (SELECT count(*) FROM public.ticket_checkout_session_event_dates sd
                                           WHERE sd.checkout_session_id = p_session_id)
                     ELSE i.quantity
                   END
                 > tt.quantity_total
        ))
      OR (NOT v_per_occurrence AND tt.valid_occurrence_keys IS NULL
        AND NOT i.outside_capacity  -- #4830 C-3
        AND NOT tt.is_unlimited AND tt.quantity_total IS NOT NULL AND
        (SELECT count(*) FROM public.tickets sold
          WHERE sold.ticket_type_id=tt.id AND NOT sold.outside_capacity  -- #4830 C-3
            AND sold.status IN ('valid','used','transferred'))
        + (SELECT COALESCE(sum(reserved.quantity),0) FROM public.ticket_checkout_session_items reserved
            JOIN public.ticket_checkout_sessions active
              ON active.id=reserved.checkout_session_id
          WHERE reserved.ticket_type_id=tt.id AND NOT reserved.outside_capacity  -- #4830 C-3
            AND active.id<>p_session_id
            AND active.expires_at>now()
            AND active.order_id IS NULL
            AND active.revoked_at IS NULL
            AND active.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect'))
        + i.quantity > tt.quantity_total)
    )
  ) INTO v_bad;
  IF v_bad THEN RETURN false; END IF;
  -- issue #3281 — every extra this session holds is still on sale and still
  -- fits, measured per date for a date-limited extra.
  -- issue #3281 S5 (S1 deferral) — one add-on held with two tickets is one
  -- stock count: the session's holds are summed per add-on (and per date).
  IF EXISTS (
    SELECT 1
      FROM (SELECT x.ticket_add_on_id, sum(x.quantity) AS quantity
              FROM public.ticket_checkout_session_add_on_items x
             WHERE x.checkout_session_id = p_session_id
             GROUP BY x.ticket_add_on_id) held
      LEFT JOIN public.ticket_add_ons a ON a.id = held.ticket_add_on_id
     WHERE (a.id IS NULL OR NOT a.is_active
         OR (NOT a.is_unlimited AND (
           (a.valid_occurrence_keys IS NULL
             AND public.issue_3281_add_on_taken(a.id, NULL, p_session_id) + held.quantity > a.quantity_total)
           OR (a.valid_occurrence_keys IS NOT NULL AND EXISTS (
             SELECT 1
               FROM (SELECT k, sum(x2.quantity) AS quantity
                       FROM public.ticket_checkout_session_add_on_items x2
                       CROSS JOIN LATERAL unnest(x2.day_scope) AS k
                      WHERE x2.checkout_session_id = p_session_id
                        AND x2.ticket_add_on_id = a.id
                      GROUP BY k) per_day
              WHERE public.issue_3281_add_on_taken(a.id, per_day.k, p_session_id) + per_day.quantity > a.quantity_total))
         )))
  ) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM public.ticket_checkout_sessions s
    WHERE s.id=p_session_id AND (s.metadata->>'event_date_id') IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM public.event_dates d
        WHERE d.id=(s.metadata->>'event_date_id')::uuid AND d.event_id=p_event_id
          AND d.end_at > now() AND d.status = 'active')) THEN RETURN false; END IF;  -- issue #3281
  -- ══ issue #2160 — RE-VALIDATE **EVERY** CHOSEN DAY, NOT JUST THE ANCHOR ══
  -- The clause above re-checks only `metadata->>'event_date_id'`, which under
  -- #2160 is the ANCHOR (the latest-ENDING day). Without the clause below a
  -- stale NON-anchor day could still mint an entitlement at finalize for an
  -- occurrence that has already ended — the guest gets a pass for a day that
  -- is over, and the scanner correctly refuses them at a door they paid for.
  --
  -- DELETE THIS BLOCK and a session that sat in the cart across the end of
  -- day 1 finalizes into a day-1 pass.
  IF EXISTS(SELECT 1 FROM public.ticket_checkout_session_event_dates i
             WHERE i.checkout_session_id=p_session_id
               AND NOT EXISTS(SELECT 1 FROM public.event_dates d
                 WHERE d.id=i.event_date_id AND d.event_id=p_event_id
                   AND d.end_at > now() AND d.status = 'active')) THEN RETURN false; END IF;  -- issue #3281
  -- issue #3281: a checkout with no date of its own (a single-date event,
  -- or one opened before a cancel) cannot complete once the event has no
  -- active upcoming date and a date was cancelled. The cancelled date is
  -- matched whenever it was, so the refusal does not lapse when its
  -- original end time passes.
  IF NOT EXISTS(SELECT 1 FROM public.ticket_checkout_session_event_dates i
                 WHERE i.checkout_session_id=p_session_id)
     AND (v_session.metadata->>'event_date_id') IS NULL
     AND NOT EXISTS(SELECT 1 FROM public.event_dates d
                     WHERE d.event_id=p_event_id AND d.end_at > now() AND d.status = 'active')
     AND EXISTS(SELECT 1 FROM public.event_dates d
                 WHERE d.event_id=p_event_id AND d.status <> 'active')
  THEN RETURN false; END IF;
  RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.issue_2947_release_newest_holds(p_ticket_type_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_total integer;
  v_unlimited boolean;
  v_sold integer;
  v_held integer;
  v_excess integer;
  v_freed integer := 0;
  v_released integer := 0;
  v_now timestamptz := clock_timestamp();
  r record;
BEGIN
  SELECT tt.quantity_total, tt.is_unlimited, tt.sold_count
    INTO v_total, v_unlimited, v_sold
    FROM public.ticket_types tt
   WHERE tt.id = p_ticket_type_id
   FOR UPDATE;
  IF NOT FOUND OR v_total IS NULL OR COALESCE(v_unlimited, false) THEN
    RETURN 0;
  END IF;

  v_held := public.issue_2491_derived_held(p_ticket_type_id);
  v_excess := COALESCE(v_sold, 0) + v_held - v_total;
  IF v_excess <= 0 THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT s.id AS session_id,
           (SELECT SUM(i.quantity)::integer
              FROM public.ticket_checkout_session_items i
             WHERE i.checkout_session_id = s.id
               AND i.ticket_type_id = p_ticket_type_id
               AND NOT i.outside_capacity) AS qty  -- #4830 C-3
      FROM public.ticket_checkout_sessions s
     WHERE EXISTS (SELECT 1 FROM public.ticket_checkout_session_items i
                    WHERE i.checkout_session_id = s.id
                      AND i.ticket_type_id = p_ticket_type_id AND NOT i.outside_capacity)
       AND s.expires_at > v_now
       AND s.status IN ('pending_free', 'requires_payment')
       AND s.stripe_payment_intent_id IS NULL
       AND s.order_id IS NULL
     ORDER BY s.created_at DESC, s.id DESC
     FOR UPDATE OF s
  LOOP
    EXIT WHEN v_freed >= v_excess;

    UPDATE public.ticket_checkout_sessions s
       SET status = 'expired',
           expires_at = v_now,
           failed_at = v_now,
           failure_reason = 'capacity_reduced_by_organiser',
           updated_at = v_now
     WHERE s.id = r.session_id;

    UPDATE public.ticket_queue_entries q
       SET released_at = v_now,
           release_reason = 'capacity_reduced_by_organiser'
     WHERE q.checkout_session_id = r.session_id
       AND q.released_at IS NULL;

    v_freed := v_freed + r.qty;
    v_released := v_released + 1;
  END LOOP;

  RETURN v_released;
END
$function$;

CREATE OR REPLACE FUNCTION public.issue_2947_note_expired_session(p_session_id uuid, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS TABLE(ticket_type_id uuid, freed_qty integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_session_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.ticket_queue_entries q
     SET released_at = p_now,
         release_reason = 'abandoned_past_expiry'
   WHERE q.checkout_session_id = p_session_id
     AND q.released_at IS NULL;

  RETURN QUERY
  SELECT i.ticket_type_id, SUM(i.quantity)::integer
    FROM public.ticket_checkout_session_items i
   WHERE i.checkout_session_id = p_session_id
     AND NOT i.outside_capacity  -- #4830 C-3
   GROUP BY i.ticket_type_id
   HAVING SUM(i.quantity) > 0;
END
$function$;

CREATE OR REPLACE FUNCTION public.issue_2947_expire_no_ref_holds(p_now timestamp with time zone DEFAULT clock_timestamp(), p_limit integer DEFAULT 5000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit integer := GREATEST(COALESCE(p_limit, 5000), 0);
  v_ids uuid[];
  v_expired integer := 0;
  v_freed jsonb := '[]'::jsonb;
BEGIN
  IF v_limit < 1 THEN
    RETURN jsonb_build_object('expired_count', 0, 'freed', '[]'::jsonb);
  END IF;

  WITH picked AS (
    SELECT s.id
      FROM public.ticket_checkout_sessions s
     WHERE s.status IN (
             'processing_payment',
             'awaiting_web_redirect',
             'requires_payment',
             'pending_free'
           )
       AND s.stripe_payment_intent_id IS NULL
       AND s.stripe_checkout_session_id IS NULL
       AND s.order_id IS NULL
       AND s.expires_at < p_now
     ORDER BY s.created_at ASC, s.id ASC
     LIMIT v_limit
     FOR UPDATE OF s SKIP LOCKED
  )
  SELECT COALESCE(array_agg(picked.id), ARRAY[]::uuid[])
    INTO v_ids
    FROM picked;

  IF v_ids IS NULL OR cardinality(v_ids) = 0 THEN
    RETURN jsonb_build_object('expired_count', 0, 'freed', '[]'::jsonb);
  END IF;

  UPDATE public.ticket_checkout_sessions s
     SET status = 'expired',
         failed_at = p_now,
         failure_reason = 'abandoned_past_expiry',
         updated_at = p_now
   WHERE s.id = ANY (v_ids)
     AND s.status IN (
           'processing_payment',
           'awaiting_web_redirect',
           'requires_payment',
           'pending_free'
         )
     AND s.stripe_payment_intent_id IS NULL
     AND s.stripe_checkout_session_id IS NULL
     AND s.order_id IS NULL
     AND s.expires_at < p_now;

  GET DIAGNOSTICS v_expired = ROW_COUNT;

  UPDATE public.ticket_queue_entries q
     SET released_at = p_now,
         release_reason = 'abandoned_past_expiry'
   WHERE q.checkout_session_id = ANY (v_ids)
     AND q.released_at IS NULL;

  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'ticket_type_id', x.ticket_type_id,
               'freed_qty', x.freed_qty
             )
             ORDER BY x.ticket_type_id
           ),
           '[]'::jsonb
         )
    INTO v_freed
    FROM (
      SELECT i.ticket_type_id, SUM(i.quantity)::integer AS freed_qty
        FROM public.ticket_checkout_session_items i
       WHERE i.checkout_session_id = ANY (v_ids)
         AND NOT i.outside_capacity  -- #4830 C-3
       GROUP BY i.ticket_type_id
      HAVING SUM(i.quantity) > 0
    ) x;

  RETURN jsonb_build_object('expired_count', v_expired, 'freed', v_freed);
END
$function$;

CREATE OR REPLACE FUNCTION public.issue_3281_ticket_type_slot_taken(p_ticket_type_id uuid, p_event_date_id uuid, p_start_at timestamp with time zone, p_end_at timestamp with time zone, p_exclude_session_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- #4490: which price options share the spots, and over what range.
  --   spots_shared: every ticket type of the event counts (no double booking
  --     across options); otherwise this option alone (unchanged).
  --   capacity_scope = per_day: the whole local day of p_start_at counts;
  --     otherwise the [p_start_at, p_end_at) window (unchanged).
  WITH target AS (
    SELECT tt.event_id,
           COALESCE(e.spots_shared, false) AS shared,
           COALESCE(e.capacity_scope, 'total') = 'per_day' AS per_day,
           COALESCE(NULLIF(btrim(e.timezone), ''), 'UTC') AS tz
      FROM public.ticket_types tt
      LEFT JOIN public.events e ON e.id = tt.event_id
     WHERE tt.id = p_ticket_type_id
  ),
  types AS (
    SELECT x.id
      FROM target t
      JOIN public.ticket_types x ON x.event_id = t.event_id
     WHERE t.shared
    UNION
    SELECT p_ticket_type_id
  ),
  range AS (
    SELECT
      CASE WHEN t.per_day
        THEN (date_trunc('day', p_start_at AT TIME ZONE t.tz)) AT TIME ZONE t.tz
        ELSE p_start_at END AS r_start,
      CASE WHEN t.per_day
        THEN (date_trunc('day', p_start_at AT TIME ZONE t.tz) + interval '1 day') AT TIME ZONE t.tz
        ELSE p_end_at END AS r_end
      FROM target t
    UNION ALL
    SELECT p_start_at, p_end_at WHERE NOT EXISTS (SELECT 1 FROM target)
  )
  SELECT COALESCE((
    SELECT COALESCE(SUM(oli.quantity), 0)::integer
      FROM public.orders o
      JOIN public.order_line_items oli ON oli.order_id = o.id
      CROSS JOIN range r
     WHERE oli.ticket_type_id IN (SELECT id FROM types)
       AND NOT EXISTS (SELECT 1 FROM public.tickets ot WHERE ot.order_line_item_id = oli.id AND ot.outside_capacity)  -- #4830 C-3
       AND o.payment_status IN ('paid', 'partially_paid', 'partial_refund')
       AND o.booked_start_at IS NOT NULL
       AND (p_event_date_id IS NULL OR o.event_date_id IS NULL OR o.event_date_id = p_event_date_id)
       AND o.booked_start_at < r.r_end
       AND COALESCE(o.booked_end_at, o.booked_start_at + interval '30 minutes') > r.r_start
  ), 0)
  + COALESCE((
    SELECT COALESCE(SUM(i.quantity), 0)::integer
      FROM public.ticket_checkout_sessions s
      JOIN public.ticket_checkout_session_items i ON i.checkout_session_id = s.id
      CROSS JOIN range r
     WHERE i.ticket_type_id IN (SELECT id FROM types)
       AND NOT i.outside_capacity  -- #4830 C-3
       AND s.expires_at > now()
       AND s.status IN (
         'pending_free',
         'requires_payment',
         'processing_payment',
         'awaiting_web_redirect'
       )
       AND s.order_id IS NULL
       AND s.revoked_at IS NULL
       AND (p_exclude_session_id IS NULL OR s.id <> p_exclude_session_id)
       AND s.booked_start_at IS NOT NULL
       AND s.booked_start_at < r.r_end
       AND COALESCE(s.booked_end_at, s.booked_start_at + interval '30 minutes') > r.r_start
  ), 0);
$function$;

CREATE OR REPLACE FUNCTION public.issue_3281_experience_date_bookable_ticket_types(p_event_id uuid, p_event_date_id uuid)
 RETURNS TABLE(ticket_type_id uuid)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT tt.id
    FROM public.event_dates d
    JOIN public.events e ON e.id = d.event_id
    -- The guest's start grid: d.start_at + k * spacing, before d.end_at, no
    -- earlier than now + the booking notice (pg_experience_slot_availability).
    CROSS JOIN LATERAL (
      SELECT g.spacing,
             GREATEST(0, ceil(extract(epoch FROM
               now() + make_interval(mins => COALESCE(e.min_notice_minutes, 120)) - d.start_at)
               / (60 * g.spacing)))::integer AS first_k,
             ceil(extract(epoch FROM d.end_at - d.start_at) / (60 * g.spacing))::integer AS slot_count
        FROM (SELECT GREATEST(1, COALESCE(e.booking_spacing_minutes, 30))::integer AS spacing) g
    ) grid
    JOIN public.ticket_types tt ON tt.event_id = d.event_id
   WHERE d.id = p_event_date_id
     AND d.event_id = p_event_id
     AND d.cancelled_at IS NULL
     AND d.end_at > now()
     AND grid.first_k < grid.slot_count
     AND tt.deleted_at IS NULL
     AND tt.is_hidden IS NOT TRUE
     AND tt.is_disabled IS NOT TRUE
     AND tt.available_online IS TRUE
     AND (tt.sale_end_at IS NULL OR tt.sale_end_at > now())
     AND (tt.valid_occurrence_keys IS NULL OR d.occurrence_key = ANY (tt.valid_occurrence_keys))
     AND (
       tt.is_unlimited IS TRUE
       OR tt.quantity_total IS NULL
       OR CASE
         WHEN COALESCE(e.capacity_scope, 'total') = 'per_start' THEN
           tt.quantity_total > 0
           AND (tt.valid_occurrence_keys IS NULL
             OR public.issue_3313_ticket_type_occurrence_taken(tt.id, d.id) < tt.quantity_total)
           -- Some start time left has a place: fewer full start times than
           -- start times left. A start time is full when the paid orders and
           -- live holds whose booked time overlaps it reach the tier's places,
           -- exactly as issue_3281_ticket_type_slot_taken counts them; the
           -- tier's bookings are read once for the date, not once per start.
           AND (
             SELECT count(*)
               FROM (
                 SELECT slot.k
                   FROM generate_series(grid.first_k, grid.slot_count - 1) AS slot(k)
                   JOIN (
                     SELECT o.booked_start_at AS held_from,
                            COALESCE(o.booked_end_at, o.booked_start_at + interval '30 minutes') AS held_to,
                            oli.quantity AS held
                       FROM public.order_line_items oli
                       JOIN public.orders o ON o.id = oli.order_id
                      WHERE oli.ticket_type_id = tt.id
                        AND NOT EXISTS (SELECT 1 FROM public.tickets ot WHERE ot.order_line_item_id = oli.id AND ot.outside_capacity)  -- #4830 C-3
                        AND o.payment_status IN ('paid', 'partially_paid', 'partial_refund')
                        AND o.booked_start_at IS NOT NULL
                        AND (o.event_date_id IS NULL OR o.event_date_id = d.id)
                        AND o.booked_start_at < d.start_at + make_interval(mins => grid.spacing * grid.slot_count)
                        AND COALESCE(o.booked_end_at, o.booked_start_at + interval '30 minutes')
                            > d.start_at + make_interval(mins => grid.spacing * grid.first_k)
                     UNION ALL
                     SELECT s.booked_start_at,
                            COALESCE(s.booked_end_at, s.booked_start_at + interval '30 minutes'),
                            i.quantity
                       FROM public.ticket_checkout_session_items i
                       JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
                      WHERE i.ticket_type_id = tt.id
                        AND NOT i.outside_capacity  -- #4830 C-3
                        AND s.expires_at > now()
                        AND s.status IN ('pending_free', 'requires_payment', 'processing_payment', 'awaiting_web_redirect')
                        AND s.order_id IS NULL
                        AND s.revoked_at IS NULL
                        AND s.booked_start_at IS NOT NULL
                        AND s.booked_start_at < d.start_at + make_interval(mins => grid.spacing * grid.slot_count)
                        AND COALESCE(s.booked_end_at, s.booked_start_at + interval '30 minutes')
                            > d.start_at + make_interval(mins => grid.spacing * grid.first_k)
                   ) booking
                     ON booking.held_from < d.start_at + make_interval(mins => grid.spacing * (slot.k + 1))
                    AND booking.held_to > d.start_at + make_interval(mins => grid.spacing * slot.k)
                  GROUP BY slot.k
                 HAVING sum(booking.held) >= tt.quantity_total
               ) full_start
           ) < grid.slot_count - grid.first_k
         WHEN COALESCE(e.capacity_scope, 'total') = 'per_day' OR tt.valid_occurrence_keys IS NOT NULL
         THEN public.issue_3313_ticket_type_occurrence_taken(tt.id, d.id) < tt.quantity_total
         ELSE COALESCE(tt.sold_count, 0) < tt.quantity_total
       END
     )
$function$;

CREATE OR REPLACE FUNCTION public.pg_experience_slot_availability(p_event_id uuid, p_event_date_id uuid, p_ticket_type_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event public.events%ROWTYPE;
  v_date public.event_dates%ROWTYPE;
  v_tt public.ticket_types%ROWTYPE;
  v_scope text;
  v_spacing integer;
  v_notice integer;
  v_cap integer;
  v_slots jsonb := '[]'::jsonb;
  v_cursor timestamptz;
  v_end timestamptz;
  v_taken integer;
  v_remaining integer;
BEGIN
  SELECT e.* INTO v_event
    FROM public.events e
    JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL
   WHERE e.id = p_event_id
     AND e.deleted_at IS NULL
     AND e.event_type = 'experience'
     AND e.visibility = 'public'
     AND e.status IN ('live', 'scheduled');
  IF NOT FOUND THEN
    -- Same closed answer for missing / private / draft (no inventory leak).
    RETURN jsonb_build_object('slots', '[]'::jsonb, 'capacityScope', 'total');
  END IF;
  SELECT * INTO v_date FROM public.event_dates
   WHERE id = p_event_date_id AND event_id = p_event_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('slots', '[]'::jsonb, 'capacityScope', COALESCE(v_event.capacity_scope, 'total'));
  END IF;
  v_scope := COALESCE(v_event.capacity_scope, 'total');
  v_spacing := COALESCE(v_event.booking_spacing_minutes, 30);
  v_notice := COALESCE(v_event.min_notice_minutes, 120);

  IF p_ticket_type_id IS NOT NULL THEN
    SELECT * INTO v_tt FROM public.ticket_types
     WHERE id = p_ticket_type_id AND event_id = p_event_id AND deleted_at IS NULL;
  ELSE
    SELECT * INTO v_tt FROM public.ticket_types
     WHERE event_id = p_event_id AND deleted_at IS NULL
     ORDER BY display_order, created_at LIMIT 1;
  END IF;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('slots', '[]'::jsonb, 'capacityScope', v_scope);
  END IF;
  v_cap := v_tt.quantity_total;

  v_cursor := v_date.start_at;
  v_end := v_date.end_at;
  WHILE v_cursor < v_end LOOP
    IF v_cursor >= now() + make_interval(mins => v_notice) THEN
      IF v_scope = 'per_start' AND v_cap IS NOT NULL THEN
        v_taken := public.issue_3281_ticket_type_slot_taken(
          v_tt.id, p_event_date_id, v_cursor,
          v_cursor + make_interval(mins => v_spacing), NULL);
        v_remaining := GREATEST(0, v_cap - v_taken);
      ELSIF v_scope = 'per_day' AND v_cap IS NOT NULL THEN
        v_taken := public.issue_3313_ticket_type_occurrence_taken(v_tt.id, p_event_date_id);
        v_remaining := GREATEST(0, v_cap - v_taken);
      ELSE
        -- total scope: sold_count + unexpired checkout holds (same family as create-session).
        v_remaining := CASE
          WHEN v_cap IS NULL OR COALESCE(v_tt.is_unlimited, false) THEN NULL
          ELSE GREATEST(
            0,
            v_cap
              - COALESCE(v_tt.sold_count, 0)
              - COALESCE((
                  SELECT SUM(i.quantity)::integer
                    FROM public.ticket_checkout_session_items i
                    JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
                   WHERE i.ticket_type_id = v_tt.id
                     AND NOT i.outside_capacity  -- #4830 C-3
                     AND s.status = 'pending'
                     AND s.expires_at > now()
                ), 0)
          )
        END;
      END IF;
      v_slots := v_slots || jsonb_build_array(jsonb_build_object(
        'startAt', v_cursor,
        'remaining', v_remaining,
        'full', CASE WHEN v_remaining IS NULL THEN false ELSE v_remaining <= 0 END
      ));
    END IF;
    v_cursor := v_cursor + make_interval(mins => v_spacing);
  END LOOP;

  RETURN jsonb_build_object(
    'capacityScope', v_scope,
    'spacingMinutes', v_spacing,
    'minNoticeMinutes', v_notice,
    'slots', v_slots
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.biz_comp_issue(p_actor_id uuid, p_event_id uuid, p_ticket_type_id uuid, p_event_date_id uuid, p_guests jsonb, p_note text, p_client_request_id uuid, p_qr_token_pepper text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_actor_hourly_cap constant integer := 300;
  c_brand_daily_cap constant integer := 1000;
  v_pepper text;
  v_event record;
  v_tt record;
  v_choice jsonb;
  v_date_id uuid;
  v_per_occurrence boolean := false;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_guest jsonb;
  v_po jsonb;
  v_gi integer;
  v_pi integer;
  v_index integer;
  v_name text;
  v_email text;
  v_phone text;
  v_name_only boolean;
  v_emails text[] := ARRAY[]::text[];
  v_indexes integer[] := ARRAY[]::integer[];
  v_unnamed integer;
  -- one row per person, in submission order
  v_people jsonb := '[]'::jsonb;
  v_person jsonb;
  v_key text;
  v_existing_id uuid;
  v_dup_id uuid;
  v_dup_lead uuid;
  v_requested integer := 0;
  v_new_orders integer := 0;
  v_sold integer;
  v_held integer;
  v_remaining integer;
  v_recent integer;
  v_results jsonb := '[]'::jsonb;
  v_one jsonb;
  v_lead_id uuid;
  v_lead_name text;
  v_added integer := 0;
  v_failed integer := 0;
  v_k integer;
BEGIN
  v_pepper := public.biz_ticket_checkout_assert_qr_pepper(p_qr_token_pepper);

  IF p_actor_id IS NULL OR p_event_id IS NULL OR p_ticket_type_id IS NULL OR p_client_request_id IS NULL THEN
    RAISE EXCEPTION 'invalid_request';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 200 THEN
    RAISE EXCEPTION 'invalid_guests' USING HINT = 'note';
  END IF;

  -- ---- 1. Validate and normalise every person (nothing is written yet) ----
  IF p_guests IS NULL OR jsonb_typeof(p_guests) <> 'array'
     OR jsonb_array_length(p_guests) < 1 OR jsonb_array_length(p_guests) > 50 THEN
    RAISE EXCEPTION 'invalid_guests' USING HINT = 'count';
  END IF;

  FOR v_gi IN 0 .. jsonb_array_length(p_guests) - 1 LOOP
    v_guest := p_guests -> v_gi;
    IF jsonb_typeof(v_guest) <> 'object'
       OR jsonb_typeof(v_guest -> 'index') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_guest -> 'name') IS DISTINCT FROM 'string'
       OR COALESCE(jsonb_typeof(v_guest -> 'email'), 'null') NOT IN ('string', 'null')
       OR COALESCE(jsonb_typeof(v_guest -> 'phoneE164'), 'null') NOT IN ('string', 'null')
       OR COALESCE(jsonb_typeof(v_guest -> 'nameOnly'), 'boolean') <> 'boolean'
       OR COALESCE(jsonb_typeof(v_guest -> 'plusOnes'), 'array') <> 'array' THEN
      RAISE EXCEPTION 'invalid_guests' USING HINT = 'shape';
    END IF;
    IF (v_guest ->> 'index') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'invalid_guests' USING HINT = 'index';
    END IF;
    v_index := (v_guest ->> 'index')::integer;
    IF v_index < 0 OR v_index > 49 OR v_index = ANY (v_indexes) THEN
      RAISE EXCEPTION 'invalid_guests' USING HINT = 'index';
    END IF;
    v_indexes := v_indexes || v_index;

    v_name := btrim(v_guest ->> 'name');
    v_email := NULLIF(lower(btrim(COALESCE(v_guest ->> 'email', ''))), '');
    v_phone := NULLIF(btrim(COALESCE(v_guest ->> 'phoneE164', '')), '');
    IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN
      RAISE EXCEPTION 'invalid_guests' USING HINT = 'name';
    END IF;
    IF v_email IS NOT NULL AND (char_length(v_email) > 200 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') THEN
      RAISE EXCEPTION 'invalid_guests' USING HINT = 'email';
    END IF;
    IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{1,14}$' THEN
      RAISE EXCEPTION 'invalid_guests' USING HINT = 'phone';
    END IF;
    -- #4063 nameOnly compatibility: an old client that omits the field and
    -- sends no contact keeps today's name-only behaviour. New clients are
    -- explicit, so false without contact and true with contact are refused.
    v_name_only := COALESCE(
      (v_guest ->> 'nameOnly')::boolean,
      v_email IS NULL AND v_phone IS NULL
    );
    IF v_name_only AND (v_email IS NOT NULL OR v_phone IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_guests' USING HINT = 'name_only_with_contact';
    ELSIF NOT v_name_only AND v_email IS NULL AND v_phone IS NULL THEN
      RAISE EXCEPTION 'invalid_guests' USING HINT = 'contact_required';
    END IF;
    IF v_email IS NOT NULL THEN
      IF v_email = ANY (v_emails) THEN
        RAISE EXCEPTION 'invalid_guests' USING HINT = 'listed_twice';
      END IF;
      v_emails := v_emails || v_email;
    END IF;

    v_unnamed := 0;
    IF jsonb_array_length(COALESCE(v_guest -> 'plusOnes', '[]'::jsonb)) > 9 THEN
      RAISE EXCEPTION 'invalid_guests' USING HINT = 'plus_ones';
    END IF;
    -- The guest goes first; their named plus-ones follow, pointing back.
    v_people := v_people || jsonb_build_array(jsonb_build_object(
      'index', v_index, 'plusOneIndex', NULL, 'name', v_name,
      'email', v_email, 'phone', v_phone, 'partySize', 1,
      'nameOnly', v_name_only));

    FOR v_pi IN 0 .. jsonb_array_length(COALESCE(v_guest -> 'plusOnes', '[]'::jsonb)) - 1 LOOP
      v_po := v_guest -> 'plusOnes' -> v_pi;
      IF jsonb_typeof(v_po) <> 'object'
         OR COALESCE(jsonb_typeof(v_po -> 'name'), 'null') NOT IN ('string', 'null')
         OR COALESCE(jsonb_typeof(v_po -> 'email'), 'null') NOT IN ('string', 'null')
         OR COALESCE(jsonb_typeof(v_po -> 'phoneE164'), 'null') NOT IN ('string', 'null')
         OR COALESCE(jsonb_typeof(v_po -> 'nameOnly'), 'boolean') <> 'boolean' THEN
        RAISE EXCEPTION 'invalid_guests' USING HINT = 'shape';
      END IF;
      v_name := NULLIF(btrim(COALESCE(v_po ->> 'name', '')), '');
      v_email := NULLIF(lower(btrim(COALESCE(v_po ->> 'email', ''))), '');
      v_phone := NULLIF(btrim(COALESCE(v_po ->> 'phoneE164', '')), '');
      IF v_name IS NULL THEN
        IF v_email IS NOT NULL OR v_phone IS NOT NULL THEN
          -- "Add their name, or leave all three empty."
          RAISE EXCEPTION 'invalid_guests' USING HINT = 'plus_one_needs_name';
        END IF;
        v_unnamed := v_unnamed + 1;
        CONTINUE;
      END IF;
      IF char_length(v_name) > 120 THEN
        RAISE EXCEPTION 'invalid_guests' USING HINT = 'name';
      END IF;
      IF v_email IS NOT NULL AND (char_length(v_email) > 200 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') THEN
        RAISE EXCEPTION 'invalid_guests' USING HINT = 'email';
      END IF;
      IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{1,14}$' THEN
        RAISE EXCEPTION 'invalid_guests' USING HINT = 'phone';
      END IF;
      v_name_only := COALESCE(
        (v_po ->> 'nameOnly')::boolean,
        v_email IS NULL AND v_phone IS NULL
      );
      IF v_name_only AND (v_email IS NOT NULL OR v_phone IS NOT NULL) THEN
        RAISE EXCEPTION 'invalid_guests' USING HINT = 'name_only_with_contact';
      ELSIF NOT v_name_only AND v_email IS NULL AND v_phone IS NULL THEN
        RAISE EXCEPTION 'invalid_guests' USING HINT = 'contact_required';
      END IF;
      IF v_email IS NOT NULL THEN
        IF v_email = ANY (v_emails) THEN
          RAISE EXCEPTION 'invalid_guests' USING HINT = 'listed_twice';
        END IF;
        v_emails := v_emails || v_email;
      END IF;
      v_people := v_people || jsonb_build_array(jsonb_build_object(
        'index', v_index, 'plusOneIndex', v_pi, 'name', v_name,
        'email', v_email, 'phone', v_phone, 'partySize', 1,
        'nameOnly', v_name_only));
    END LOOP;

    -- Blank plus-ones ride on the guest's own order.
    IF v_unnamed > 0 THEN
      FOR v_k IN 0 .. jsonb_array_length(v_people) - 1 LOOP
        IF (v_people -> v_k ->> 'index')::integer = v_index
           AND (v_people -> v_k -> 'plusOneIndex') = 'null'::jsonb THEN
          v_people := jsonb_set(v_people, ARRAY[v_k::text, 'partySize'], to_jsonb(1 + v_unnamed));
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- ---- 2. Locks, in create-session order: event, brand, ticket type ----
  SELECT e.id, e.brand_id, e.status, e.deleted_at, e.event_type
    INTO v_event
    FROM public.events e
   WHERE e.id = p_event_id
   FOR UPDATE OF e;
  IF NOT FOUND OR v_event.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'event_not_open';
  END IF;
  PERFORM 1 FROM public.brands b WHERE b.id = v_event.brand_id FOR UPDATE;

  IF public.biz_brand_effective_rank(v_event.brand_id, p_actor_id) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  -- Visibility is NOT checked: public, hidden, unlisted and private events
  -- all take guest-list tickets.
  IF v_event.status NOT IN ('scheduled', 'live') THEN
    RAISE EXCEPTION 'event_not_open';
  END IF;
  IF v_event.event_type IN ('trip', 'experience', 'rsvp') THEN
    RAISE EXCEPTION 'event_type_unsupported';
  END IF;
  IF EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id)
     AND NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id AND d.end_at > now()) THEN
    RAISE EXCEPTION 'event_already_ended';
  END IF;
  -- issue #3281: every upcoming date was cancelled. Nothing can be issued,
  -- and the event has not ended, so the answer is the one checkout gives.
  IF NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id
                  AND d.end_at > now() AND d.status = 'active')
     AND EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id
                  AND d.end_at > now() AND d.status <> 'active') THEN
    RAISE EXCEPTION 'occurrence_not_available';
  END IF;

  -- The day: the same predicate checkout uses (issue_3313_event_day_choice).
  v_choice := public.issue_3313_event_day_choice(p_event_id);
  v_per_occurrence := COALESCE((v_choice ->> 'perOccurrenceCapacity')::boolean, false);
  IF p_event_date_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.event_dates d
                    WHERE d.id = p_event_date_id AND d.event_id = p_event_id AND d.end_at > now()
                      AND d.status = 'active') THEN  -- issue #3281
      RAISE EXCEPTION 'occurrence_not_available';
    END IF;
    v_date_id := p_event_date_id;
  ELSIF (v_choice ->> 'soleOccurrenceId') IS NOT NULL THEN
    v_date_id := (v_choice ->> 'soleOccurrenceId')::uuid;
  ELSIF COALESCE((v_choice ->> 'requiresChoice')::boolean, false) THEN
    RAISE EXCEPTION 'event_date_choice_required';
  END IF;

  -- Hidden, disabled, offline and out-of-window tiers ARE allowed: a comp is a
  -- host grant, not a sale.
  SELECT tt.id, tt.name, tt.quantity_total, COALESCE(tt.is_unlimited, false) AS is_unlimited, tt.sold_count
    INTO v_tt
    FROM public.ticket_types tt
   WHERE tt.id = p_ticket_type_id
     AND tt.event_id = p_event_id
     AND tt.deleted_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ticket_type_not_found';
  END IF;

  -- ---- 3. Replays and duplicates do not count against capacity ----
  FOR v_k IN 0 .. jsonb_array_length(v_people) - 1 LOOP
    v_person := v_people -> v_k;
    v_key := 'comp:' || p_event_id::text || ':' || p_client_request_id::text || ':' || (v_person ->> 'index')
      || CASE WHEN (v_person -> 'plusOneIndex') = 'null'::jsonb THEN '' ELSE ':p' || (v_person ->> 'plusOneIndex') END;
    v_person := v_person || jsonb_build_object('key', v_key);

    SELECT o.id INTO v_existing_id FROM public.orders o WHERE o.comp_request_key = v_key;
    IF FOUND THEN
      v_person := v_person || jsonb_build_object('plan', 'replay', 'orderId', v_existing_id);
    ELSE
      v_dup_id := NULL;
      IF (v_person ->> 'email') IS NOT NULL THEN
        SELECT o.id, o.comp_party_lead_order_id INTO v_dup_id, v_dup_lead
          FROM public.orders o
         WHERE o.event_id = p_event_id AND o.source = 'comp' AND o.payment_status = 'paid'
           AND lower(o.buyer_email) = (v_person ->> 'email');
      END IF;
      IF v_dup_id IS NOT NULL THEN
        v_person := v_person || jsonb_build_object('plan', 'duplicate', 'orderId', v_dup_id,
          'dupIsLead', v_dup_lead IS NULL);
      ELSE
        v_person := v_person || jsonb_build_object('plan', 'new');
        v_requested := v_requested + (v_person ->> 'partySize')::integer;
        v_new_orders := v_new_orders + 1;
      END IF;
    END IF;
    v_people := jsonb_set(v_people, ARRAY[v_k::text], v_person);
  END LOOP;

  -- ---- 4. Capacity: the whole batch or nothing (I-3827-COMP-COUNTS-CAPACITY) ----
  -- The counter rule of the checkout create-session base (20271121003281).
  -- DELETE THIS BLOCK and a guest list can push a tier past its capacity.
  IF NOT v_tt.is_unlimited AND v_tt.quantity_total IS NOT NULL THEN
    IF v_per_occurrence AND v_date_id IS NOT NULL THEN
      v_remaining := v_tt.quantity_total
        - public.issue_3313_ticket_type_occurrence_taken(v_tt.id, v_date_id);
    ELSE
      SELECT COALESCE(SUM(i.quantity), 0)::integer
        INTO v_held
        FROM public.ticket_checkout_session_items i
        JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
       WHERE i.ticket_type_id = v_tt.id
         AND NOT i.outside_capacity  -- #4830 C-3
         AND s.expires_at > now()
         AND s.status IN ('pending_free', 'requires_payment', 'processing_payment', 'awaiting_web_redirect');
      v_remaining := v_tt.quantity_total - COALESCE(v_tt.sold_count, 0) - v_held;
    END IF;
    IF v_requested > v_remaining THEN
      RAISE EXCEPTION 'ticket_capacity_exceeded'
        USING HINT = jsonb_build_object('remaining', GREATEST(v_remaining, 0), 'ticketName', v_tt.name)::text;
    END IF;
  END IF;

  -- ---- 5. Rate limits (fail CLOSED: issuing sends email) ----
  IF v_new_orders > 0 THEN
    SELECT count(*)::integer INTO v_recent
      FROM public.orders o
     WHERE o.source = 'comp' AND o.comp_issued_by = p_actor_id
       AND o.created_at > now() - interval '1 hour';
    IF v_recent + v_new_orders > c_actor_hourly_cap THEN
      RAISE EXCEPTION 'rate_limited';
    END IF;
    SELECT count(*)::integer INTO v_recent
      FROM public.orders o
      JOIN public.events e ON e.id = o.event_id
     WHERE e.brand_id = v_event.brand_id AND o.source = 'comp'
       AND o.created_at > now() - interval '1 day';
    IF v_recent + v_new_orders > c_brand_daily_cap THEN
      RAISE EXCEPTION 'rate_limited';
    END IF;
  END IF;

  -- ---- 6. Issue, one person per sub-block ----
  FOR v_k IN 0 .. jsonb_array_length(v_people) - 1 LOOP
    v_person := v_people -> v_k;

    IF (v_person -> 'plusOneIndex') = 'null'::jsonb THEN
      -- A guest. Their named plus-ones (next rows) attach to this order.
      v_lead_id := NULL;
      v_lead_name := v_person ->> 'name';
    END IF;

    IF (v_person -> 'plusOneIndex') <> 'null'::jsonb AND v_lead_id IS NULL
       AND (v_person ->> 'plan') = 'new' THEN
      v_one := jsonb_build_object('status', 'failed', 'code', 'lead_not_added');
    ELSIF (v_person ->> 'plan') = 'duplicate' THEN
      v_one := jsonb_build_object('status', 'failed', 'code', 'already_on_guest_list');
      -- A guest already on the list: their new plus-ones join that order.
      IF (v_person -> 'plusOneIndex') = 'null'::jsonb AND (v_person ->> 'dupIsLead')::boolean THEN
        v_lead_id := (v_person ->> 'orderId')::uuid;
      END IF;
    ELSE
      BEGIN
        v_one := public.issue_3827_comp_issue_one(
          p_event_id => p_event_id,
          p_brand_id => v_event.brand_id,
          p_ticket_type_id => p_ticket_type_id,
          p_event_date_id => v_date_id,
          p_name => v_person ->> 'name',
          p_email => v_person ->> 'email',
          p_phone_e164 => v_person ->> 'phone',
          p_party_size => (v_person ->> 'partySize')::integer,
          p_request_key => v_person ->> 'key',
          p_qr_token_pepper => v_pepper,
          p_issued_by => p_actor_id,
          p_note => v_note,
          p_metadata => CASE
            WHEN COALESCE((v_person ->> 'nameOnly')::boolean, false)
              THEN jsonb_build_object('name_only', true)
            ELSE NULL
          END,
          p_party_lead_order_id => CASE WHEN (v_person -> 'plusOneIndex') = 'null'::jsonb THEN NULL ELSE v_lead_id END,
          p_party_lead_name => CASE WHEN (v_person -> 'plusOneIndex') = 'null'::jsonb THEN NULL ELSE v_lead_name END,
          p_party_origin => CASE WHEN (v_person -> 'plusOneIndex') = 'null'::jsonb THEN NULL ELSE 'host' END
        );
        IF (v_person -> 'plusOneIndex') = 'null'::jsonb THEN
          v_lead_id := (v_one ->> 'orderId')::uuid;
        END IF;
      EXCEPTION
        WHEN unique_violation THEN
          v_one := jsonb_build_object('status', 'failed', 'code', 'already_on_guest_list');
        WHEN OTHERS THEN
          -- No PII in the log line.
          RAISE WARNING 'biz_comp_issue: person % of event % failed: %', v_k, p_event_id, SQLSTATE;
          v_one := jsonb_build_object('status', 'failed', 'code', 'internal');
      END;
    END IF;

    IF (v_one ->> 'status') = 'failed' THEN
      v_failed := v_failed + 1;
    ELSE
      v_added := v_added + 1;
    END IF;

    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'index', (v_person ->> 'index')::integer,
      'plusOneIndex', v_person -> 'plusOneIndex',
      'status', v_one ->> 'status',
      'orderId', v_one ->> 'orderId',
      'ticketCount', (v_one ->> 'ticketCount')::integer,
      'emailQueued', COALESCE((v_one ->> 'emailQueued')::boolean, false),
      'smsQueued', COALESCE((v_one ->> 'smsQueued')::boolean, false),
      'code', v_one ->> 'code'
    ));
  END LOOP;

  -- Places left after this call, for the host's sheet.
  v_remaining := NULL;
  IF NOT v_tt.is_unlimited AND v_tt.quantity_total IS NOT NULL THEN
    IF v_per_occurrence AND v_date_id IS NOT NULL THEN
      v_remaining := v_tt.quantity_total
        - public.issue_3313_ticket_type_occurrence_taken(v_tt.id, v_date_id);
    ELSE
      SELECT tt.sold_count INTO v_sold FROM public.ticket_types tt WHERE tt.id = v_tt.id;
      v_remaining := v_tt.quantity_total - COALESCE(v_sold, 0) - COALESCE(v_held, 0);
    END IF;
    v_remaining := GREATEST(v_remaining, 0);
  END IF;

  RETURN jsonb_build_object(
    'eventId', p_event_id,
    'eventDateId', v_date_id,
    'results', v_results,
    'addedCount', v_added,
    'failedCount', v_failed,
    'remaining', v_remaining
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3827_issue_link_signup(p_signup_id uuid, p_issued_by uuid, p_qr_token_pepper text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_signup public.ticket_link_signups;
  v_link public.ticket_type_links;
  v_event record;
  v_tier record;
  v_choice jsonb;
  v_member record;
  v_existing uuid;
  v_new integer := 0;
  v_used integer;
  v_held integer := 0;
  v_remaining integer;
  v_lead_order uuid;
  v_one jsonb;
  v_orders jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_state text;
BEGIN
  SELECT s.* INTO v_signup FROM public.ticket_link_signups s WHERE s.id = p_signup_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'signup_not_found'; END IF;
  -- issue #3827: several dates per sign-up.
  IF v_signup.per_date THEN
    RETURN public.issue_3827_issue_link_signup_days(p_signup_id, p_issued_by, p_qr_token_pepper);
  END IF;
  IF v_signup.status NOT IN ('pending', 'issued', 'duplicate') THEN
    RETURN jsonb_build_object('status', v_signup.status, 'idempotentReplay', true,
      'leadOrderId', v_signup.lead_order_id, 'emailQueuedOrderIds', '[]'::jsonb,
      'issuedCount', 0, 'skippedNames', '[]'::jsonb);
  END IF;
  IF v_signup.status IN ('issued', 'duplicate') THEN
    RETURN jsonb_build_object('status', v_signup.status, 'idempotentReplay', true,
      'leadOrderId', v_signup.lead_order_id, 'emailQueuedOrderIds', '[]'::jsonb,
      'issuedCount', 0, 'skippedNames', '[]'::jsonb);
  END IF;

  SELECT l.* INTO v_link FROM public.ticket_type_links l WHERE l.id = v_signup.link_id FOR UPDATE;
  SELECT e.id, e.brand_id, e.status, e.visibility, e.deleted_at, e.event_type
    INTO v_event FROM public.events e WHERE e.id = v_signup.event_id FOR UPDATE;
  PERFORM 1 FROM public.brands b WHERE b.id = v_event.brand_id FOR UPDATE;
  SELECT tt.id, tt.name, tt.quantity_total, COALESCE(tt.is_unlimited, false) AS is_unlimited,
         tt.sold_count
    INTO v_tier FROM public.ticket_types tt WHERE tt.id = v_link.ticket_type_id FOR UPDATE;

  v_state := public.issue_3827_link_state(v_link, now());
  IF v_state NOT IN ('active', 'full') THEN
    RAISE EXCEPTION '%', CASE v_state
      WHEN 'revoked' THEN 'link_revoked' WHEN 'expired' THEN 'link_expired'
      ELSE v_state END;
  END IF;

  -- issue #3281: the request's date was cancelled, or ended, while it
  -- waited (or, with no date of its own, every upcoming date was
  -- cancelled). Nothing is issued and the request stays pending.
  IF v_signup.event_date_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.event_dates d
     WHERE d.id = v_signup.event_date_id AND d.status = 'active' AND d.end_at > now()
  ) THEN
    RAISE EXCEPTION 'occurrence_not_available';
  END IF;
  IF v_signup.event_date_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = v_signup.event_id
                      AND d.end_at > now() AND d.status = 'active')
     AND EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = v_signup.event_id
                  AND d.end_at > now() AND d.status <> 'active') THEN
    RAISE EXCEPTION 'occurrence_not_available';
  END IF;

  -- Re-classify under the event lock. A host may have added somebody while the
  -- request waited; that person is skipped without blocking the group.
  FOR v_member IN
    SELECT m.* FROM public.ticket_link_signup_members m
     WHERE m.signup_id = v_signup.id ORDER BY m.position FOR UPDATE
  LOOP
    SELECT o.id INTO v_existing FROM public.orders o
     WHERE o.event_id = v_signup.event_id AND o.source = 'comp'
       AND o.payment_status IN ('paid', 'partial_refund')
       AND lower(o.buyer_email) = lower(v_member.email)
     ORDER BY o.created_at, o.id LIMIT 1;
    IF v_existing IS NOT NULL THEN
      UPDATE public.ticket_link_signup_members
         SET status = 'duplicate', order_id = v_existing WHERE id = v_member.id;
      v_skipped := v_skipped || jsonb_build_array(v_member.name);
      IF v_member.position = 0 THEN v_lead_order := v_existing; END IF;
      INSERT INTO public.ticket_order_notifications(
        order_id, event_id, channel, recipient, idempotency_key, payload
      ) VALUES (
        v_existing, v_signup.event_id, 'email', v_member.email,
        'ticket_link_resend:' || v_existing::text || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
        jsonb_build_object('source', 'comp', 'resend', true)
      ) ON CONFLICT (idempotency_key) DO NOTHING;
    ELSE
      UPDATE public.ticket_link_signup_members
         SET status = 'pending', order_id = NULL WHERE id = v_member.id;
      v_new := v_new + 1;
    END IF;
  END LOOP;

  v_used := public.issue_3827_link_uses_taken(v_link.id);
  IF v_link.max_uses IS NOT NULL AND v_used + v_new > v_link.max_uses THEN
    RAISE EXCEPTION 'link_full' USING HINT = jsonb_build_object(
      'remaining', GREATEST(v_link.max_uses - v_used, 0), 'needed', v_new
    )::text;
  END IF;

  v_choice := public.issue_3313_event_day_choice(v_signup.event_id);
  IF NOT v_tier.is_unlimited AND v_tier.quantity_total IS NOT NULL THEN
    IF COALESCE((v_choice ->> 'perOccurrenceCapacity')::boolean, false)
       AND v_signup.event_date_id IS NOT NULL THEN
      v_remaining := v_tier.quantity_total
        - public.issue_3313_ticket_type_occurrence_taken(v_tier.id, v_signup.event_date_id);
    ELSE
      SELECT COALESCE(sum(i.quantity), 0)::integer INTO v_held
        FROM public.ticket_checkout_session_items i
        JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
       WHERE i.ticket_type_id = v_tier.id AND NOT i.outside_capacity  -- #4830 C-3 AND s.expires_at > now()
         AND s.status IN ('pending_free', 'requires_payment', 'processing_payment', 'awaiting_web_redirect');
      v_remaining := v_tier.quantity_total - COALESCE(v_tier.sold_count, 0) - v_held;
    END IF;
    IF v_new > v_remaining THEN
      RAISE EXCEPTION 'ticket_capacity_exceeded' USING HINT = jsonb_build_object(
        'remaining', GREATEST(v_remaining, 0), 'needed', v_new,
        'ticketName', v_tier.name
      )::text;
    END IF;
  END IF;

  -- Lead first, then guests. Exceptions are deliberately not caught:
  -- I-3827-LINK-GROUP-ATOMIC rolls the entire group back.
  FOR v_member IN
    SELECT m.* FROM public.ticket_link_signup_members m
     WHERE m.signup_id = v_signup.id ORDER BY m.position
  LOOP
    IF v_member.status = 'duplicate' THEN CONTINUE; END IF;
    v_one := public.issue_3827_comp_issue_one(
      v_signup.event_id, v_event.brand_id, v_link.ticket_type_id,
      v_signup.event_date_id, v_member.name, v_member.email, v_member.phone_e164,
      1, 'link:' || v_signup.id::text || ':' || v_member.position::text,
      p_qr_token_pepper, p_issued_by, v_link.id, NULL,
      CASE WHEN v_member.position = 0 THEN NULL ELSE v_lead_order END,
      CASE WHEN v_member.position = 0 THEN NULL ELSE (
        SELECT m0.name FROM public.ticket_link_signup_members m0
         WHERE m0.signup_id = v_signup.id AND m0.position = 0
      ) END,
      CASE WHEN v_member.position = 0 THEN NULL ELSE 'link' END,
      jsonb_build_object(
        'marketing_opt_in', true, 'via_link', true,
        'ticket_link_signup_id', v_signup.id
      )
    );
    v_existing := (v_one ->> 'orderId')::uuid;
    UPDATE public.orders SET ticket_link_signup_id = v_signup.id WHERE id = v_existing;
    UPDATE public.ticket_link_signup_members
       SET status = 'issued', order_id = v_existing WHERE id = v_member.id;
    IF v_member.position = 0 THEN v_lead_order := v_existing; END IF;
    IF COALESCE((v_one ->> 'emailQueued')::boolean, false) THEN
      v_orders := v_orders || jsonb_build_array(v_existing);
    END IF;
  END LOOP;

  UPDATE public.ticket_link_signups
     SET status = CASE WHEN v_new = 0 THEN 'duplicate' ELSE 'issued' END,
         lead_order_id = v_lead_order,
         decided_by = p_issued_by,
         decided_at = CASE WHEN p_issued_by IS NULL THEN decided_at ELSE now() END
   WHERE id = v_signup.id;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_new = 0 THEN 'duplicate' ELSE 'issued' END,
    'leadOrderId', v_lead_order, 'emailQueuedOrderIds', v_orders,
    'issuedCount', v_new, 'skippedNames', v_skipped
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3827_issue_link_signup_days(p_signup_id uuid, p_issued_by uuid, p_qr_token_pepper text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_signup public.ticket_link_signups;
  v_link public.ticket_type_links;
  v_event record;
  v_tier record;
  v_choice jsonb;
  v_member record;
  v_pass record;
  v_existing uuid;
  v_first uuid;
  v_member_new boolean;
  v_new_passes integer := 0;
  v_new_people integer := 0;
  v_new_members integer := 0;
  v_units integer;
  v_used integer;
  v_held integer := 0;
  v_remaining integer;
  v_all_days boolean;
  v_lead_name text;
  v_lead_order uuid;
  v_lead_orders jsonb := '{}'::jsonb;
  v_party_lead uuid;
  v_dates uuid[];
  v_anchor uuid;
  v_order uuid;
  v_one jsonb;
  v_resent uuid[] := ARRAY[]::uuid[];
  v_orders jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_state text;
BEGIN
  SELECT s.* INTO v_signup FROM public.ticket_link_signups s WHERE s.id = p_signup_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'signup_not_found'; END IF;
  IF NOT v_signup.per_date THEN RAISE EXCEPTION 'invalid_request'; END IF;
  IF v_signup.status <> 'pending' THEN
    RETURN jsonb_build_object('status', v_signup.status, 'idempotentReplay', true,
      'leadOrderId', v_signup.lead_order_id, 'emailQueuedOrderIds', '[]'::jsonb,
      'issuedCount', 0, 'skippedNames', '[]'::jsonb);
  END IF;

  SELECT l.* INTO v_link FROM public.ticket_type_links l WHERE l.id = v_signup.link_id FOR UPDATE;
  SELECT e.id, e.brand_id, e.status, e.visibility, e.deleted_at, e.event_type,
         COALESCE(e.is_multi_date, false) AS is_multi_date,
         COALESCE(e.is_recurring, false) AS is_recurring,
         COALESCE(e.multi_date_pricing_mode, 'per_day') AS pricing_mode
    INTO v_event FROM public.events e WHERE e.id = v_signup.event_id FOR UPDATE;
  PERFORM 1 FROM public.brands b WHERE b.id = v_event.brand_id FOR UPDATE;
  SELECT tt.id, tt.name, tt.quantity_total, COALESCE(tt.is_unlimited, false) AS is_unlimited,
         tt.sold_count
    INTO v_tier FROM public.ticket_types tt WHERE tt.id = v_link.ticket_type_id FOR UPDATE;

  v_state := public.issue_3827_link_state(v_link, now());
  IF v_state NOT IN ('active', 'full') THEN
    RAISE EXCEPTION '%', CASE v_state
      WHEN 'revoked' THEN 'link_revoked' WHEN 'expired' THEN 'link_expired'
      ELSE v_state END;
  END IF;

  -- The same rule the public event payload and normal checkout use.
  v_all_days := v_event.is_multi_date AND NOT v_event.is_recurring
    AND v_event.pricing_mode = 'all_days';

  -- Re-classify every chosen date under the event lock (decision b).
  FOR v_member IN
    SELECT m.* FROM public.ticket_link_signup_members m
     WHERE m.signup_id = v_signup.id ORDER BY m.position FOR UPDATE
  LOOP
    v_member_new := false;
    v_first := NULL;
    FOR v_pass IN
      SELECT p.id, p.event_date_id FROM public.ticket_link_member_passes p
        JOIN public.event_dates d ON d.id = p.event_date_id
       WHERE p.member_id = v_member.id
       ORDER BY d.start_at, d.id
    LOOP
      -- issue #3281: a date cancelled, or ended, while the request waited
      -- is dropped from it before anything is counted. An all-days pass is
      -- then issued on the dates still pending.
      IF NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.id = v_pass.event_date_id
                      AND d.status = 'active' AND d.end_at > now()) THEN
        UPDATE public.ticket_link_member_passes
           SET status = 'declined', order_id = NULL WHERE id = v_pass.id;
        CONTINUE;
      END IF;
      v_existing := public.issue_3827_comp_order_on_date(
        v_signup.event_id, v_member.email, v_pass.event_date_id);
      IF v_existing IS NOT NULL THEN
        UPDATE public.ticket_link_member_passes
           SET status = 'duplicate', order_id = v_existing WHERE id = v_pass.id;
        v_first := COALESCE(v_first, v_existing);
        IF NOT (v_existing = ANY(v_resent)) THEN
          v_resent := v_resent || v_existing;
          INSERT INTO public.ticket_order_notifications(
            order_id, event_id, channel, recipient, idempotency_key, payload
          ) VALUES (
            v_existing, v_signup.event_id, 'email', v_member.email,
            'ticket_link_resend:' || v_existing::text || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
            jsonb_build_object('source', 'comp', 'resend', true)
          ) ON CONFLICT (idempotency_key) DO NOTHING;
        END IF;
      ELSIF public.issue_3827_link_pending_on_date(
        v_signup.event_id, v_member.email, v_pass.event_date_id, v_signup.id
      ) THEN
        UPDATE public.ticket_link_member_passes
           SET status = 'duplicate', order_id = NULL WHERE id = v_pass.id;
      ELSE
        UPDATE public.ticket_link_member_passes
           SET status = 'pending', order_id = NULL WHERE id = v_pass.id;
        v_member_new := true;
        v_new_passes := v_new_passes + 1;
      END IF;
    END LOOP;

    IF v_member_new THEN
      UPDATE public.ticket_link_signup_members
         SET status = 'pending', order_id = NULL WHERE id = v_member.id;
      v_new_members := v_new_members + 1;
      -- Decision (a): a person this link already counts is not counted again.
      IF NOT EXISTS (
        SELECT 1 FROM public.orders o
          JOIN public.tickets t ON t.order_id = o.id
         WHERE o.ticket_link_id = v_link.id AND o.source = 'comp'
           AND o.payment_status IN ('paid', 'partial_refund')
           AND t.status IN ('valid', 'used')
           AND lower(o.buyer_email) = lower(v_member.email)
      ) THEN
        v_new_people := v_new_people + 1;
      END IF;
    ELSE
      UPDATE public.ticket_link_signup_members
         SET status = 'duplicate', order_id = v_first WHERE id = v_member.id;
      v_skipped := v_skipped || jsonb_build_array(v_member.name);
    END IF;
  END LOOP;

  -- issue #3281: every date the request named is cancelled or over.
  -- Raising rolls the drops back, so the request stays pending.
  IF NOT EXISTS (SELECT 1 FROM public.ticket_link_member_passes p
                  WHERE p.signup_id = v_signup.id AND p.status <> 'declined') THEN
    RAISE EXCEPTION 'occurrence_not_available';
  END IF;

  v_used := public.issue_3827_link_uses_taken(v_link.id);
  IF v_link.max_uses IS NOT NULL AND v_used + v_new_people > v_link.max_uses THEN
    RAISE EXCEPTION 'link_full' USING HINT = jsonb_build_object(
      'remaining', GREATEST(v_link.max_uses - v_used, 0), 'needed', v_new_people
    )::text;
  END IF;

  -- Capacity counts passes, the way normal checkout does: per night on a
  -- recurring event; one shared pool otherwise, where a per-day pass uses one
  -- place per date and an all-days pass uses one place.
  v_choice := public.issue_3313_event_day_choice(v_signup.event_id);
  IF NOT v_tier.is_unlimited AND v_tier.quantity_total IS NOT NULL THEN
    IF COALESCE((v_choice ->> 'perOccurrenceCapacity')::boolean, false) THEN
      FOR v_pass IN
        SELECT p.event_date_id, count(*)::integer AS needed
          FROM public.ticket_link_member_passes p
         WHERE p.signup_id = v_signup.id AND p.status = 'pending'
         GROUP BY p.event_date_id
      LOOP
        v_remaining := v_tier.quantity_total
          - public.issue_3313_ticket_type_occurrence_taken(v_tier.id, v_pass.event_date_id);
        IF v_pass.needed > v_remaining THEN
          RAISE EXCEPTION 'ticket_capacity_exceeded' USING HINT = jsonb_build_object(
            'remaining', GREATEST(v_remaining, 0), 'needed', v_pass.needed,
            'ticketName', v_tier.name, 'eventDateId', v_pass.event_date_id
          )::text;
        END IF;
      END LOOP;
    ELSE
      v_units := CASE WHEN v_all_days THEN v_new_members ELSE v_new_passes END;
      SELECT COALESCE(sum(i.quantity), 0)::integer INTO v_held
        FROM public.ticket_checkout_session_items i
        JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
       WHERE i.ticket_type_id = v_tier.id AND NOT i.outside_capacity  -- #4830 C-3 AND s.expires_at > now()
         AND s.status IN ('pending_free', 'requires_payment', 'processing_payment', 'awaiting_web_redirect');
      v_remaining := v_tier.quantity_total - COALESCE(v_tier.sold_count, 0) - v_held;
      IF v_units > v_remaining THEN
        RAISE EXCEPTION 'ticket_capacity_exceeded' USING HINT = jsonb_build_object(
          'remaining', GREATEST(v_remaining, 0), 'needed', v_units,
          'ticketName', v_tier.name
        )::text;
      END IF;
    END IF;
  END IF;

  -- The lead's existing passes anchor a guest's party line on each date.
  SELECT m0.name INTO v_lead_name FROM public.ticket_link_signup_members m0
   WHERE m0.signup_id = v_signup.id AND m0.position = 0;
  SELECT COALESCE(jsonb_object_agg(p.event_date_id::text, p.order_id), '{}'::jsonb)
    INTO v_lead_orders
    FROM public.ticket_link_member_passes p
    JOIN public.ticket_link_signup_members m ON m.id = p.member_id
   WHERE m.signup_id = v_signup.id AND m.position = 0
     AND p.status = 'duplicate' AND p.order_id IS NOT NULL;
  SELECT m.order_id INTO v_lead_order FROM public.ticket_link_signup_members m
   WHERE m.signup_id = v_signup.id AND m.position = 0 AND m.status = 'duplicate';

  -- Lead first, then guests.
  FOR v_member IN
    SELECT m.* FROM public.ticket_link_signup_members m
     WHERE m.signup_id = v_signup.id ORDER BY m.position
  LOOP
    IF v_member.status = 'duplicate' THEN CONTINUE; END IF;
    IF v_all_days THEN
      v_dates := ARRAY(
        SELECT p.event_date_id FROM public.ticket_link_member_passes p
          JOIN public.event_dates d ON d.id = p.event_date_id
         WHERE p.member_id = v_member.id AND p.status = 'pending'
         ORDER BY d.start_at, d.id
      );
      v_party_lead := NULL;
      IF v_member.position <> 0 THEN
        SELECT o.id INTO v_party_lead FROM public.orders o
         WHERE o.id IN (
           SELECT value::uuid FROM jsonb_each_text(v_lead_orders)
         ) AND o.comp_party_lead_order_id IS NULL
         ORDER BY o.created_at, o.id LIMIT 1;
      END IF;
      -- One pass valid on every new date: no day on the order while the pass
      -- rows are written, then the latest-ending date anchors the order (the
      -- payout and refund anchor normal checkout uses).
      v_one := public.issue_3827_comp_issue_one(
        v_signup.event_id, v_event.brand_id, v_link.ticket_type_id,
        CASE WHEN cardinality(v_dates) = 1 THEN v_dates[1] ELSE NULL END,
        v_member.name, v_member.email, v_member.phone_e164,
        1, 'link:' || v_signup.id::text || ':' || v_member.position::text,
        p_qr_token_pepper, p_issued_by, v_link.id, NULL,
        v_party_lead,
        CASE WHEN v_member.position = 0 THEN NULL ELSE v_lead_name END,
        CASE WHEN v_member.position = 0 THEN NULL ELSE 'link' END,
        jsonb_build_object(
          'marketing_opt_in', true, 'via_link', true,
          'ticket_link_signup_id', v_signup.id
        )
      );
      v_order := (v_one ->> 'orderId')::uuid;
      IF cardinality(v_dates) > 1 THEN
        INSERT INTO public.ticket_event_dates(ticket_id, event_date_id)
        SELECT t.id, x.id FROM public.tickets t CROSS JOIN unnest(v_dates) AS x(id)
         WHERE t.order_id = v_order
        ON CONFLICT DO NOTHING;
        SELECT d.id INTO v_anchor FROM public.event_dates d
         WHERE d.id = ANY(v_dates) ORDER BY d.end_at DESC, d.id DESC LIMIT 1;
        UPDATE public.orders SET event_date_id = v_anchor WHERE id = v_order;
      END IF;
      UPDATE public.orders SET ticket_link_signup_id = v_signup.id WHERE id = v_order;
      UPDATE public.ticket_link_member_passes
         SET status = 'issued', order_id = v_order
       WHERE member_id = v_member.id AND status = 'pending';
      UPDATE public.ticket_link_signup_members
         SET status = 'issued', order_id = v_order WHERE id = v_member.id;
      IF v_member.position = 0 THEN
        v_lead_order := COALESCE(v_lead_order, v_order);
        SELECT v_lead_orders || COALESCE(jsonb_object_agg(x.id::text, v_order), '{}'::jsonb)
          INTO v_lead_orders FROM unnest(v_dates) AS x(id);
      END IF;
      IF COALESCE((v_one ->> 'emailQueued')::boolean, false) THEN
        v_orders := v_orders || jsonb_build_array(v_order);
      END IF;
    ELSE
      v_first := NULL;
      FOR v_pass IN
        SELECT p.id, p.event_date_id FROM public.ticket_link_member_passes p
          JOIN public.event_dates d ON d.id = p.event_date_id
         WHERE p.member_id = v_member.id AND p.status = 'pending'
         ORDER BY d.start_at, d.id
      LOOP
        v_party_lead := NULL;
        IF v_member.position <> 0 THEN
          SELECT o.id INTO v_party_lead FROM public.orders o
           WHERE o.id = (v_lead_orders ->> v_pass.event_date_id::text)::uuid
             AND o.comp_party_lead_order_id IS NULL;
        END IF;
        v_one := public.issue_3827_comp_issue_one(
          v_signup.event_id, v_event.brand_id, v_link.ticket_type_id,
          v_pass.event_date_id, v_member.name, v_member.email, v_member.phone_e164,
          1, 'link:' || v_signup.id::text || ':' || v_member.position::text
            || ':' || v_pass.event_date_id::text,
          p_qr_token_pepper, p_issued_by, v_link.id, NULL,
          v_party_lead,
          CASE WHEN v_member.position = 0 THEN NULL ELSE v_lead_name END,
          CASE WHEN v_member.position = 0 THEN NULL ELSE 'link' END,
          jsonb_build_object(
            'marketing_opt_in', true, 'via_link', true,
            'ticket_link_signup_id', v_signup.id
          )
        );
        v_order := (v_one ->> 'orderId')::uuid;
        v_first := COALESCE(v_first, v_order);
        UPDATE public.orders SET ticket_link_signup_id = v_signup.id WHERE id = v_order;
        UPDATE public.ticket_link_member_passes
           SET status = 'issued', order_id = v_order WHERE id = v_pass.id;
        IF v_member.position = 0 THEN
          v_lead_orders := v_lead_orders || jsonb_build_object(v_pass.event_date_id::text, v_order);
        END IF;
        IF COALESCE((v_one ->> 'emailQueued')::boolean, false) THEN
          v_orders := v_orders || jsonb_build_array(v_order);
        END IF;
      END LOOP;
      UPDATE public.ticket_link_signup_members
         SET status = 'issued', order_id = v_first WHERE id = v_member.id;
      IF v_member.position = 0 THEN v_lead_order := COALESCE(v_first, v_lead_order); END IF;
    END IF;
  END LOOP;

  UPDATE public.ticket_link_signups
     SET status = CASE WHEN v_new_passes = 0 THEN 'duplicate' ELSE 'issued' END,
         lead_order_id = v_lead_order,
         decided_by = p_issued_by,
         decided_at = CASE WHEN p_issued_by IS NULL THEN decided_at ELSE now() END
   WHERE id = v_signup.id;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_new_passes = 0 THEN 'duplicate' ELSE 'issued' END,
    'leadOrderId', v_lead_order, 'emailQueuedOrderIds', v_orders,
    'issuedCount', v_new_members, 'issuedPasses', v_new_passes,
    'skippedNames', v_skipped
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.pg_ticket_link_resolve(p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_link public.ticket_type_links;
  v_state text;
  v_result jsonb;
  v_remaining integer;
  v_active boolean;
BEGIN
  IF p_token_hash !~ '^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  SELECT l.* INTO v_link FROM public.ticket_type_links l WHERE l.token_hash = p_token_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  v_state := public.issue_3827_link_state(v_link, now());

  SELECT CASE
    WHEN COALESCE(tt.is_unlimited, false) OR tt.quantity_total IS NULL THEN NULL
    ELSE GREATEST(tt.quantity_total - COALESCE(tt.sold_count, 0) - COALESCE((
      SELECT sum(i.quantity)::integer FROM public.ticket_checkout_session_items i
      JOIN public.ticket_checkout_sessions s ON s.id = i.checkout_session_id
      WHERE i.ticket_type_id = tt.id AND NOT i.outside_capacity  -- #4830 C-3 AND s.expires_at > now()
        AND s.status IN ('pending_free', 'requires_payment', 'processing_payment', 'awaiting_web_redirect')
    ), 0), 0) END INTO v_remaining
  FROM public.ticket_types tt WHERE tt.id = v_link.ticket_type_id;

  -- The state the page shows. Only an active link learns the cover media
  -- and the date-choice settings.
  v_active := v_state = 'active' AND v_remaining IS DISTINCT FROM 0;

  SELECT jsonb_build_object(
    'state', CASE WHEN v_state = 'active' AND v_remaining = 0 THEN 'sold_out' ELSE v_state END,
    'kind', v_link.kind,
    'linkId', v_link.id,
    'eventId', e.id,
    'guestsMax', GREATEST(v_link.party_max - 1, 0),
    'approvalRequired', v_link.approval_mode = 'host',
    'eventDateId', v_link.event_date_id,
    'hideRemaining', COALESCE((e.theme #>> '{business_event,settings,hideRemainingCount}')::boolean, false),
    'event', jsonb_build_object(
      'title', e.title, 'brandName', b.name, 'brandSlug', b.slug,
      'eventSlug', e.slug, 'visibility', e.visibility,
      'coverUrl', e.cover_media_url, 'startAt', ed.start_at,
      'endAt', ed.end_at, 'timezone', COALESCE(ed.timezone, e.timezone),
      'venueLine', CASE WHEN public.issue_2489_address_withheld(e.theme)
        THEN NULLIF(e.theme #>> '{business_event,location,venueName}', '')
        ELSE COALESCE(NULLIF(e.theme #>> '{business_event,location,venueName}', ''), e.location_text) END,
      'currency', COALESCE(b.pricing_currency, tt.currency, e.currency, 'GBP'),
      'themeColor', COALESCE(e.theme_color_override, b.theme_color),
      -- issue #1023: the gradient follows the colour's level as one unit.
      'themeGradient', CASE WHEN e.theme_color_override IS NOT NULL
        THEN e.theme_gradient_override ELSE b.theme_gradient END,
      'themeFont', COALESCE(e.theme_font_override, b.theme_font)
    ) || CASE WHEN v_active THEN jsonb_build_object(
      'coverMediaType', e.cover_media_type,
      'coverPosterUrl', e.cover_media_poster_url
    ) ELSE '{}'::jsonb END,
    'tier', CASE WHEN v_link.kind = 'guest_list'
      THEN jsonb_build_object('id', tt.id, 'name', tt.name)
      ELSE jsonb_build_object(
        'id', tt.id, 'name', tt.name, 'description', tt.description,
        'priceCents', tt.price_cents,
        'allInCents', CASE WHEN COALESCE(tt.is_free, false) OR COALESCE(tt.price_cents, 0) = 0 THEN 0
          ELSE public.compute_all_in_cents(
            tt.price_cents, COALESCE(e.pass_mingla_fee, b.default_pass_mingla_fee),
            COALESCE(e.pass_service_fee, b.default_pass_service_fee),
            (SELECT r.effective_take_rate_bps FROM public.resolve_effective_take_rate_bps(b.id) r)
          ) END,
        'currency', COALESCE(b.pricing_currency, tt.currency, e.currency, 'GBP'),
        'minPurchaseQty', COALESCE(tt.min_purchase_qty, 1),
        'maxPurchaseQty', tt.max_purchase_qty,
        'isUnlimited', COALESCE(tt.is_unlimited, false),
        'waitlistEnabled', COALESCE(tt.waitlist_enabled, false),
        'remaining', CASE WHEN COALESCE((e.theme #>> '{business_event,settings,hideRemainingCount}')::boolean, false)
          THEN NULL ELSE v_remaining END,
        'saleStartAt', tt.sale_start_at, 'saleEndAt', tt.sale_end_at
      ) || COALESCE(public.issue_3872_ticket_sale_json(tt.id),'{}'::jsonb)
        || COALESCE(public.issue_3281_ticket_dates_json(tt.id),'{}'::jsonb) END,
    'dates', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', d.id, 'startAt', d.start_at, 'endAt', d.end_at, 'timezone', d.timezone
      ) ORDER BY d.start_at)
      FROM public.event_dates d
      WHERE d.event_id = e.id AND d.end_at > now()
        AND d.status = 'active'  -- issue #3281
        AND v_link.event_date_id IS NULL
        AND COALESCE((public.issue_3313_event_day_choice(e.id) ->> 'requiresChoice')::boolean, false)
    ), '[]'::jsonb)
  ) || CASE WHEN v_active THEN jsonb_build_object(
    'multiDatePricingMode', COALESCE(e.multi_date_pricing_mode, 'per_day'),
    'allDaysPass', COALESCE(e.is_multi_date, false) AND NOT COALESCE(e.is_recurring, false)
      AND COALESCE(e.multi_date_pricing_mode, 'per_day') = 'all_days'
  ) ELSE '{}'::jsonb END INTO v_result
  FROM public.events e
  JOIN public.brands b ON b.id = e.brand_id
  JOIN public.ticket_types tt ON tt.id = v_link.ticket_type_id
  LEFT JOIN public.event_dates ed ON ed.event_id = e.id AND ed.is_master = true
  WHERE e.id = v_link.event_id;
  RETURN COALESCE(v_result, jsonb_build_object('state', 'not_found'));
END;
$function$;

CREATE OR REPLACE FUNCTION public.pg_direct_event_checkout_bundle(p_event_id uuid DEFAULT NULL::uuid, p_brand_slug text DEFAULT NULL::text, p_event_slug text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$WITH issue_3281_original(payload) AS MATERIALIZED (
WITH issue_3872_original(payload) AS MATERIALIZED (

  WITH ev AS (
    SELECT
      e.id,
      e.brand_id,
      e.title,
      e.description,
      e.slug              AS event_slug,
      e.event_type,
      e.location_text,
      e.online_url,
      e.is_online,
      e.status,
      e.published_at,
      e.timezone,
      e.currency,
      -- issue #2160 DELTA 1 of 3. See the note above the appended keys.
      e.is_multi_date,
      e.is_recurring,
      e.multi_date_pricing_mode,
      e.refund_policy,
      -- issue #3313 — the stored rule, and the one day-choice predicate.
      e.recurrence_rules,
      public.issue_3313_event_day_choice(e.id) AS day_choice,
      e.cover_media_url,
      e.cover_media_type,
      e.cover_media_provider,
      e.cover_media_source_url,
      e.cover_media_credit,
      e.cover_media_credit_url,
      e.cover_media_alt,
      e.cover_media_gallery,
      e.party_types,
      e.vibe_tags,
      e.music_genres,
      e.city,
      e.location_geo,
      e.location_provider_place_id,
      e.city_geo,
      e.theme_color_override,
      e.theme_font_override,
      e.theme_animation_override,
      public.issue_2489_public_theme(e.theme) AS public_theme,
      ed.start_at AS master_start_at,
      ed.end_at   AS master_end_at,
      ed.timezone AS master_timezone,
      -- hide_address_until_ticket lives in theme.business_event (jsonb), not a
      -- real column. Default TRUE when absent — mirrors the service mapper
      -- (publicEventViewRowToEvent: asBoolean(..., true)) so a legacy row never
      -- leaks the street.
      public.issue_2489_address_withheld(e.theme) AS hide_address_until_ticket,
      -- issue #3314 — the organiser's "Hide remaining count", read from the raw
      -- row (theme.business_event.settings), never from the public_theme above:
      -- a later tightening of that sanitiser must not quietly turn this into
      -- "show". Resolved to a boolean on the output key below.
      e.theme #>> '{business_event,settings,hideRemainingCount}' AS hide_remaining_count_setting,
      b.id            AS brand_id_b,
      b.slug          AS brand_slug,
      b.name          AS brand_name,
      b.address       AS brand_address,
      b.cover_media_url AS brand_cover_media_url,
      b.profile_photo_url AS brand_profile_photo_url,
      b.theme_color   AS brand_theme_color,
      b.theme_font    AS brand_theme_font,
      b.theme_animation AS brand_theme_animation,
      COALESCE(e.pass_mingla_fee,  b.default_pass_mingla_fee)  AS pass_mingla_fee,
      COALESCE(e.pass_service_fee, b.default_pass_service_fee) AS pass_service_fee,
      b.pricing_currency AS pricing_currency
    FROM public.events e
    JOIN public.brands b ON b.id = e.brand_id
    LEFT JOIN public.event_dates ed
           ON ed.event_id = e.id AND ed.is_master = true
    WHERE (
      (p_event_id IS NOT NULL AND p_brand_slug IS NULL AND p_event_slug IS NULL AND e.id = p_event_id)
      OR
      (p_event_id IS NULL
       AND NULLIF(pg_catalog.btrim(p_brand_slug), '') IS NOT NULL
       AND NULLIF(pg_catalog.btrim(p_event_slug), '') IS NOT NULL
       AND b.slug = p_brand_slug
       AND e.slug = p_event_slug)
    )
      AND e.event_type = 'event'
      -- issue #2160 DELTA 2 of 3 — WITHDRAWN. The literal predicate STAYS.
      --
      -- This clause was briefly `pg_offering_visibility_gate(e.visibility,
      -- e.deleted_at, 'direct')`, to make the SPEC's demanded end state
      -- (T-14 / I-PROPOSED-2117-ONE-OFFERING-VISIBILITY-GATE) true — the SPEC
      -- asserted the gate was ALREADY here and it was not. The substitution was
      -- behaviour-identical and proved so. It is withdrawn anyway, because it
      -- is STRUCTURALLY UNAVAILABLE to any migration that lands after #2117:
      --
      --   The #2117 offering-visibility-gate workflow under `.github/workflows/`
      --   (filename ends `issue-2117-offering-visibility-gate-tests`; the
      --   extension is omitted ON PURPOSE — `validate-manifest-v2.mjs:796`
      --   discovers CI dependencies by scanning EVERY non-workflow file for
      --   `/[A-Za-z0-9_.-]+\.ya?ml/`, comments included, so spelling it in full
      --   here registers this migration as a consumer of that workflow and
      --   drifts the reference inventory. It failed exactly that way in CI.
      --   This file is not a consumer of it; it only explains a decision.)
      --   applies THE WHOLE CHAIN EXCEPT #2117, captures the A-SC-9 baseline,
      --   then applies #2117. Calling the gate makes this file fail phase 1
      --   with "function public.pg_offering_visibility_gate(...) does not
      --   exist" — a `LANGUAGE sql` body is validated at CREATE time. Moving
      --   this file to phase 2 fixes that and then fails A-SC-9(a), because
      --   §H's `authenticated` grant is no longer in the BEFORE snapshot and
      --   is reported as having "arrived" with #2117.
      --
      -- Both constraints cannot hold at once, so the gate is not reusable by
      -- anything downstream of it until that lane's baseline capture is
      -- restructured. That is #2117's own decision to make, not this issue's,
      -- and it is recorded in the implementation report rather than worked
      -- around here: a payment-adjacent public reader is the wrong place to
      -- carry a CI-shaped compromise.
      --
      -- The literal below is what #1929/#1931 shipped and is byte-identical to
      -- what the gate would have returned for audience 'direct'.
      AND e.visibility IN ('public'::text, 'hidden'::text)
      AND e.deleted_at IS NULL
      AND b.deleted_at IS NULL
      AND e.status = ANY (ARRAY['scheduled'::text, 'live'::text, 'ended'::text, 'cancelled'::text])
      AND NOT public.issue_1931_event_ordinary_read_blocked(e.id)
    LIMIT 1
  ),
  tix AS (
    SELECT
      tt.id,
      tt.name,
      tt.description,
      tt.price_cents,
      tt.currency,
      tt.quantity_total,
      tt.is_unlimited,
      tt.is_free,
      tt.sale_start_at,
      tt.sale_end_at,
      tt.is_hidden,
      tt.is_disabled,
      tt.requires_approval,
      tt.password_protected,
      tt.available_online,
      tt.available_in_person,
      tt.waitlist_enabled,
      tt.display_order,
      -- issue #2462 — THE ORGANISER'S PURCHASE RULES. Absent from this reader
      -- since #1929, which is why `directBundleTicketToStub` fabricated
      -- `minPurchaseQty: 1, maxPurchaseQty: null, allowTransfers: true`: it had
      -- nothing to map. The server has always enforced them, so the cart let a
      -- guest pick a quantity the RPC then refused with
      -- `ticket_quantity_above_max` -> "Nothing was reserved - please try again",
      -- a permanent dead end. DELETE THESE THREE LINES and that returns.
      tt.min_purchase_qty,
      tt.max_purchase_qty,
      tt.allow_transfers,
      -- server all-in (WYSIWYP) — SAME compute_all_in_cents single owner as
      -- pg_public_event_tier_allin. Free / zero-price tier → 0.
      CASE
        WHEN COALESCE(tt.is_free, false) OR COALESCE(tt.price_cents, 0) = 0 THEN 0
        ELSE public.compute_all_in_cents(
               tt.price_cents,
               ev.pass_mingla_fee,
               ev.pass_service_fee,
               (SELECT r.effective_take_rate_bps
                  FROM public.resolve_effective_take_rate_bps(ev.brand_id) AS r)
             )
      END AS all_in_cents,
      -- remaining capacity (GREATEST(total - sold, 0)); NULL for unlimited.
      -- Sold formula matches pg_public_ticket_types_remaining (ORCH-0946) EXACTLY:
      -- COUNT of tickets rows with status IN ('valid','used','transferred').
      CASE
        WHEN COALESCE(tt.is_unlimited, false) THEN NULL
        WHEN tt.quantity_total IS NULL THEN NULL
        -- issue #3313 — per-night capacity: the most places any UPCOMING night
        -- still has, from the same per-night counter the checkout guard reads
        -- (ONE OWNER FOR CAPACITY). "Sold out" only when every night is full.
        WHEN COALESCE((ev.day_choice ->> 'perOccurrenceCapacity')::boolean, false)
             AND EXISTS (
               SELECT 1 FROM public.event_dates d
                WHERE d.event_id = ev.id AND d.end_at > now()
             )
          THEN (
            SELECT GREATEST(0, MAX(
                     tt.quantity_total
                     - public.issue_3313_ticket_type_occurrence_taken(tt.id, d.id)
                   ))
              FROM public.event_dates d
             WHERE d.event_id = ev.id AND d.end_at > now()
               AND d.status = 'active'  -- issue #3281
          )
        ELSE GREATEST(
          0,
          tt.quantity_total
            -- issue #2491 C2 step 4 — the same switch as the guard, on the READ
            -- path. This subquery ran once per ticket type PER PAGE VIEW, and at
            -- 100k sold that is ~18.7 ms of database time for every person merely
            -- LOOKING at the event. Page views arrive before reservations and
            -- outnumber them, so this is the larger volume problem of the two.
            -- Switched to the same column the guard now reads, so the advertised
            -- number and the enforced number remain ONE OWNER FOR CAPACITY (#2462).
            - COALESCE(tt.sold_count, 0)
            -- issue #2462 — IN-FLIGHT HOLDS COUNT. This subtrahend is byte-for-byte
            -- the `v_reserved` the capacity guard in
            -- issue_1930_ticket_checkout_create_session_base already applies. Without
            -- it the page advertises stock the server has committed: measured on
            -- production, 5 concurrent holds moved the guard by 5 and moved this
            -- number by 0 (229 -> 229). At low traffic v_reserved is ~0 so the two
            -- agree and the divergence is invisible; under load the guest reads
            -- "N available" and is refused as sold out. ONE OWNER FOR CAPACITY.
            - COALESCE((
                SELECT SUM(i.quantity)::integer
                FROM public.ticket_checkout_session_items i
                JOIN public.ticket_checkout_sessions s
                  ON s.id = i.checkout_session_id
                WHERE i.ticket_type_id = tt.id
                  AND NOT i.outside_capacity  -- #4830 C-3
                  AND s.expires_at > now()
                  AND s.status IN ('pending_free', 'requires_payment', 'processing_payment', 'awaiting_web_redirect')
              ), 0)
        )
      END AS remaining
    FROM public.ticket_types tt
    JOIN ev ON ev.id = tt.event_id
    WHERE tt.deleted_at IS NULL
      AND tt.available_online = true
      AND COALESCE(tt.is_hidden, false) = false
  )
  SELECT
    CASE WHEN ev.id IS NULL THEN NULL ELSE pg_catalog.json_build_object(
      'id', ev.id,
      'brandId', ev.brand_id,
      'brandSlug', ev.brand_slug,
      'eventSlug', ev.event_slug,
      'name', ev.title,
      'description', COALESCE(ev.description, ''),
      'masterStartAt', ev.master_start_at,
      'masterEndAt', ev.master_end_at,
      'timezone', COALESCE(ev.master_timezone, ev.timezone),
      'status', ev.status,
      'isOnline', ev.is_online,
      'onlineUrl', ev.online_url,
      'venueName', CASE
        WHEN ev.hide_address_until_ticket
          THEN NULLIF((ev.public_theme #>> '{business_event,location,venueName}'), '')
        ELSE COALESCE(NULLIF((ev.public_theme #>> '{business_event,location,venueName}'), ''), ev.location_text)
      END,
      -- PRIVACY: address + exact pin omitted (NULL) when the street is hidden.
      'address', CASE
        WHEN ev.hide_address_until_ticket THEN NULL
        ELSE COALESCE(NULLIF((ev.public_theme #>> '{business_event,location,address}'), ''), ev.location_text)
      END,
      'hideAddressUntilTicket', ev.hide_address_until_ticket,
      'format', (ev.public_theme #>> '{business_event,format}'),
      'city', ev.city,
      -- exact pin: NULL when hidden; else {lat,lng} from the point.
      'locationGeo', CASE
        WHEN ev.hide_address_until_ticket OR ev.location_geo IS NULL THEN NULL
        ELSE pg_catalog.json_build_object(
          'lat', public.ST_Y(ev.location_geo::public.geometry),
          'lng', public.ST_X(ev.location_geo::public.geometry)
        )
      END,
      -- #4334 N-1: the picked Google place id, withheld with the street.
      'googlePlaceId', CASE
        WHEN ev.hide_address_until_ticket THEN NULL
        ELSE ev.location_provider_place_id
      END,
      -- city-level centroid: always returned when present (privacy-safe).
      'cityGeo', CASE
        WHEN ev.city_geo IS NULL THEN NULL
        ELSE pg_catalog.json_build_object(
          'lat', public.ST_Y(ev.city_geo),
          'lng', public.ST_X(ev.city_geo)
        )
      END,
      'coverMediaUrl', ev.cover_media_url,
      'coverMediaType', ev.cover_media_type,
      'coverGallery', COALESCE(ev.cover_media_gallery, '[]'::jsonb),
      'coverMediaProvider', ev.cover_media_provider,
      'coverMediaCredit', ev.cover_media_credit,
      'currency', COALESCE(ev.pricing_currency, ev.currency, 'usd'),
      'partyTypes', COALESCE(ev.party_types, ARRAY[]::text[]),
      'vibeTags', COALESCE(ev.vibe_tags, ARRAY[]::text[]),
      'musicGenres', COALESCE(ev.music_genres, ARRAY[]::text[]),
      'themeColorOverride', ev.theme_color_override,
      'themeFontOverride', ev.theme_font_override,
      'themeAnimationOverride', ev.theme_animation_override,
      'brand', pg_catalog.json_build_object(
        'id', ev.brand_id_b,
        'slug', ev.brand_slug,
        'name', ev.brand_name,
        'address', ev.brand_address,
        'coverMediaUrl', ev.brand_cover_media_url,
        'profilePhotoUrl', ev.brand_profile_photo_url,
        'themeColor', ev.brand_theme_color,
        'themeFont', ev.brand_theme_font,
        'themeAnimation', ev.brand_theme_animation
      ),
      'tickets', COALESCE((
        SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
          'id', tix.id,
          'name', tix.name,
          'description', tix.description,
          'priceCents', tix.price_cents,
          'allInCents', tix.all_in_cents,
          'currency', tix.currency,
          'capacity', tix.quantity_total,
          'remaining', tix.remaining,
          'isUnlimited', tix.is_unlimited,
          'isFree', tix.is_free,
          'saleStartAt', tix.sale_start_at,
          'saleEndAt', tix.sale_end_at,
          'isHidden', tix.is_hidden,
          'isDisabled', tix.is_disabled,
          'requiresApproval', tix.requires_approval,
          'passwordProtected', tix.password_protected,
          'availableOnline', tix.available_online,
          'availableInPerson', tix.available_in_person,
          'waitlistEnabled', tix.waitlist_enabled,
          'displayOrder', tix.display_order,
          -- issue #2462 — APPENDED LAST so CREATE OR REPLACE preserves every
          -- pre-existing key name and order (house rule, …1931…:735-740).
          'minPurchaseQty', tix.min_purchase_qty,
          'maxPurchaseQty', tix.max_purchase_qty,
          'allowTransfers', tix.allow_transfers
        ) ORDER BY tix.display_order ASC)
        FROM tix
      ), '[]'::json),
      -- ══ issue #2160 DELTA 3 of 3 — APPENDED LAST ═══════════════════════
      -- Appended after every pre-existing key so CREATE OR REPLACE preserves
      -- each existing key's name AND order (the house rule at …1931…:735-740).
      --
      -- `occurrences` (SPEC §F / D-4, closes #2161). The occurrence list now
      -- travels on the SAME SECURITY DEFINER reader that served the event, so
      -- ONE authority decides who may see this event and its schedule. The
      -- direct `.from("event_dates")` read in publicEventOccurrencesService is
      -- deleted in the same change: a guest surface must never read that table
      -- again (I-PROPOSED-2160-D). Costs zero extra round trips.
      --
      -- NO `ticketsRemaining` KEY, DELIBERATELY. `event_dates` has no capacity
      -- column and capacity is authored event-level on ticket_types.quantity_
      -- total, so there is no honest per-day remaining. Stamping the
      -- event-level number onto each day would claim per-day availability that
      -- does not exist (Constitution #9).
      'occurrences', (
        SELECT COALESCE(pg_catalog.json_agg(pg_catalog.json_build_object(
                 'id',        d.id,
                 'startAt',   d.start_at,
                 'endAt',     d.end_at,
                 'timezone',  d.timezone,
                 'isMaster',  d.is_master,
                 -- issue #3281 many-dates — APPENDED LAST on each occurrence
                 'soldOut', CASE
                   -- issue #3281: forced for builds that predate `cancelled`.
                   WHEN d.status <> 'active' THEN true
                   WHEN NOT COALESCE(ev.is_recurring, false) THEN NULL
                   WHEN EXISTS (
                     SELECT 1 FROM public.ticket_types tt
                      WHERE tt.event_id = ev.id AND tt.deleted_at IS NULL
                       AND COALESCE(tt.available_online, false)
                       AND NOT COALESCE(tt.is_disabled, false)
                       AND NOT COALESCE(tt.is_hidden, false)
                        AND COALESCE(tt.is_unlimited, false)
                   ) THEN NULL
                   ELSE COALESCE((
                     SELECT bool_and(
                       tt.quantity_total IS NOT NULL
                       AND public.issue_3313_ticket_type_occurrence_taken(tt.id, d.id)
                             >= tt.quantity_total
                     )
                     FROM public.ticket_types tt
                     WHERE tt.event_id = ev.id AND tt.deleted_at IS NULL
                       AND COALESCE(tt.available_online, false)
                       AND NOT COALESCE(tt.is_disabled, false)
                       AND NOT COALESCE(tt.is_hidden, false)
                       AND NOT COALESCE(tt.is_unlimited, false)
                   ), false)
                 END,
                 'placesLeft', CASE
                   WHEN (CASE
                   WHEN ev.hide_remaining_count_setting IS NULL THEN false
                   WHEN pg_catalog.pg_input_is_valid(ev.hide_remaining_count_setting, 'boolean')
                     THEN ev.hide_remaining_count_setting::boolean
                   ELSE true
                 END) THEN NULL
                   WHEN d.status <> 'active' THEN 0  -- issue #3281
                   WHEN NOT COALESCE(ev.is_recurring, false) THEN NULL
                   WHEN EXISTS (
                     SELECT 1 FROM public.ticket_types tt
                      WHERE tt.event_id = ev.id AND tt.deleted_at IS NULL
                       AND COALESCE(tt.available_online, false)
                       AND NOT COALESCE(tt.is_disabled, false)
                       AND NOT COALESCE(tt.is_hidden, false)
                        AND COALESCE(tt.is_unlimited, false)
                   ) THEN NULL
                   ELSE (
                     SELECT GREATEST(0, SUM(
                       GREATEST(0,
                         tt.quantity_total
                         - public.issue_3313_ticket_type_occurrence_taken(tt.id, d.id)
                       )
                     ))
                     FROM public.ticket_types tt
                     WHERE tt.event_id = ev.id AND tt.deleted_at IS NULL
                       AND COALESCE(tt.available_online, false)
                       AND NOT COALESCE(tt.is_disabled, false)
                       AND NOT COALESCE(tt.is_hidden, false)
                       AND NOT COALESCE(tt.is_unlimited, false)
                       AND tt.quantity_total IS NOT NULL
                   )
                 END,
                 'placesLeftByTicket', CASE
                   WHEN (CASE
                   WHEN ev.hide_remaining_count_setting IS NULL THEN false
                   WHEN pg_catalog.pg_input_is_valid(ev.hide_remaining_count_setting, 'boolean')
                     THEN ev.hide_remaining_count_setting::boolean
                   ELSE true
                 END) THEN NULL
                   -- issue #3281: every ticket on sale reads 0 on a cancelled date.
                   WHEN d.status <> 'active' THEN (
                     SELECT COALESCE(pg_catalog.json_object_agg(tt.id::text, 0), '{}'::json)
                     FROM public.ticket_types tt
                     WHERE tt.event_id = ev.id AND tt.deleted_at IS NULL
                       AND COALESCE(tt.available_online, false)
                       AND NOT COALESCE(tt.is_disabled, false)
                       AND NOT COALESCE(tt.is_hidden, false)
                   )
                   WHEN NOT COALESCE(ev.is_recurring, false) THEN NULL
                   WHEN EXISTS (
                     SELECT 1 FROM public.ticket_types tt
                      WHERE tt.event_id = ev.id AND tt.deleted_at IS NULL
                       AND COALESCE(tt.available_online, false)
                       AND NOT COALESCE(tt.is_disabled, false)
                       AND NOT COALESCE(tt.is_hidden, false)
                        AND COALESCE(tt.is_unlimited, false)
                   ) THEN NULL
                   ELSE (
                     SELECT COALESCE(pg_catalog.json_object_agg(
                       tt.id::text,
                       GREATEST(0,
                         tt.quantity_total
                         - public.issue_3313_ticket_type_occurrence_taken(tt.id, d.id)
                       )
                     ), '{}'::json)
                     FROM public.ticket_types tt
                     WHERE tt.event_id = ev.id AND tt.deleted_at IS NULL
                       AND COALESCE(tt.available_online, false)
                       AND NOT COALESCE(tt.is_disabled, false)
                       AND NOT COALESCE(tt.is_hidden, false)
                       AND NOT COALESCE(tt.is_unlimited, false)
                       AND tt.quantity_total IS NOT NULL
                   )
                 END,
                 'overrideTitle', d.override_title,
                 'overrideLocation', d.override_location,
                 -- issue #3281 — APPENDED LAST. A cancelled date stays listed so a
                 -- buyer who saw it reads "Cancelled" instead of it vanishing.
                 'cancelled', d.status <> 'active'
               ) ORDER BY d.start_at, d.id), '[]'::json)
          FROM public.event_dates d
         WHERE d.event_id = ev.id
           -- issue #3313 — a recurring event offers only nights still ahead,
           -- which keeps `isMultiDate === (occurrences.length > 1)` true (the
           -- shipped native shape check). Multi-date events are unchanged
           -- (do NOT filter ended multi-date rows — F5 / many-dates picker).
           AND (NOT (COALESCE(ev.is_recurring, false) AND NOT COALESCE(ev.is_multi_date, false))
                OR d.end_at > now())
      ),
      -- THE MULTI-DATE SIGNAL. Without these two keys the day chooser is
      -- UNREACHABLE, and it was: `detailFromDirectBundle` hard-codes
      -- `is_multi_date: false`, this bundle is the FIRST reader consulted by
      -- both getPublicEventBySlug and getPublicEventById, and the bundle
      -- carried no multi-date key — so `asWhenMode` resolved every
      -- bundle-served ticketed event to 'single' and #2135's chooser never
      -- mounted, on PUBLIC events as well as unlisted ones. #2161 diagnosed
      -- this as "works for public, silently empty for unlisted"; measured on
      -- the full migration chain, it worked for neither. See the
      -- implementation report.
      --
      -- `isRecurring` rides along because the gate is `multi_date` ONLY —
      -- deriving multi-date from `occurrences.length > 1` would sweep in
      -- recurring events, which #2145 keeps out of scope.
      -- issue #3313 — `isMultiDate` now means "the guest must pick a day":
      -- unchanged for multi-date events, and true for a recurring event while
      -- more than one night is ahead. Every shipped client already mounts the
      -- day chooser from this key, so recurring events get it with no release.
      'isMultiDate', COALESCE((ev.day_choice ->> 'requiresChoice')::boolean, false),
      'isRecurring', COALESCE(ev.is_recurring, false),
      -- The organiser's pricing choice, so the page can say "per day" or
      -- "for all days" BEFORE the guest sees a total (amendment §7).
      'multiDatePricingMode', COALESCE(ev.multi_date_pricing_mode, 'per_day'),
      -- issue #3314 — the organiser's "Hide remaining count", so a guest page can
      -- decide from the SAME reader that served the event, public or unlisted.
      -- The social-proof read that carried it before answers for public events
      -- only, so an unlisted page could never learn the count was allowed.
      -- Same value as pg_public_social_proof: absent or JSON null is false (the
      -- organiser never turned it on). A value that is not a boolean, which
      -- makes that read raise, is true here: fail closed without breaking the page.
      -- Placed BEFORE recurrenceRule, not last: #3284's contract keeps
      -- recurrenceRule then refundPolicy as the final two keys.
      'hideRemainingCount', CASE
        WHEN ev.hide_remaining_count_setting IS NULL THEN false
        WHEN pg_catalog.pg_input_is_valid(ev.hide_remaining_count_setting, 'boolean')
          THEN ev.hide_remaining_count_setting::boolean
        ELSE true
      END,
      -- issue #3281 many-dates — before #3313 recurrenceRule / #3284 refundPolicy
      -- so R-16e still sees recurrenceRule immediately before refundPolicy.
      'allDaysPass', (
        COALESCE(ev.is_multi_date, false)
        AND NOT COALESCE(ev.is_recurring, false)
        AND COALESCE(ev.multi_date_pricing_mode, 'per_day') = 'all_days'
      ),
      'nextStartAt', (sched.schedule ->> 'nextStartAt')::timestamptz,
      'nextEndAt', (sched.schedule ->> 'nextEndAt')::timestamptz,
      'upcomingCount', COALESCE((sched.schedule ->> 'upcomingCount')::integer, 0),
      -- issue #3313 — APPENDED LAST. The stored repeat rule, so the public page
      -- can say "Every Tuesday" over the real dates instead of "Recurring
      -- (incomplete)".
      'recurrenceRule', CASE
        WHEN COALESCE(ev.is_recurring, false) AND jsonb_typeof(ev.recurrence_rules) = 'object'
          THEN ev.recurrence_rules
        ELSE NULL
      END,
      'refundPolicy', ev.refund_policy
    ) END
  FROM ev
  LEFT JOIN LATERAL (
    SELECT public.issue_3281_event_schedule(ev.id) AS schedule
  ) sched ON true
)
SELECT public.issue_3872_enrich_public_ticket_payload(payload,'tickets','id',NULL) FROM issue_3872_original
)
SELECT public.issue_3281_attach_public_extras(payload) FROM issue_3281_original;$function$;

-- ---------------------------------------------------------------------------
-- 3. F4 — Guests footer: guests, places used and free guests outside capacity
--    (order managers). The Host shows these numbers and never derives them.
--    places_total is NULL when any ticket is unlimited or the event's capacity
--    is per night / per date (one total would be wrong there).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4830_event_guest_capacity(p_event_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_per_occurrence boolean;
  v_out jsonb;
BEGIN
  IF NOT public.biz_can_manage_orders_for_event(p_event_id, auth.uid()) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
  END IF;
  v_per_occurrence := COALESCE(
    (public.issue_3313_event_day_choice(p_event_id) ->> 'perOccurrenceCapacity')::boolean, false);
  SELECT jsonb_build_object(
    'guests', COALESCE(count(tk.id), 0),
    'places_used', COALESCE(count(tk.id) FILTER (WHERE NOT tk.outside_capacity), 0),
    'free_outside_capacity', COALESCE(count(tk.id) FILTER (WHERE tk.outside_capacity), 0),
    'free_total', COALESCE(count(tk.id) FILTER (WHERE fl.id IS NOT NULL), 0))
    INTO v_out
    FROM public.ticket_types tt
    JOIN public.tickets tk
      ON tk.ticket_type_id = tt.id AND tk.status IN ('valid','used','transferred')
    LEFT JOIN public.order_line_items fl
      ON fl.id = tk.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL
   WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL;
  RETURN v_out || jsonb_build_object('places_total', (
    SELECT CASE
      WHEN v_per_occurrence OR count(*) = 0
        OR bool_or(COALESCE(tt.is_unlimited, false) OR tt.quantity_total IS NULL
                   OR tt.valid_occurrence_keys IS NOT NULL)
      THEN NULL ELSE sum(tt.quantity_total)::integer END
      FROM public.ticket_types tt
     WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL));
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4830_event_guest_capacity(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4830_event_guest_capacity(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. F4 — the server roster CSV (brand-people-export-worker) gains Free and
--    Outside capacity per person, read from the job's event (service_role).
--    Rule as issue_4830_event_free_tickets: valid, used and transferred
--    tickets on the offer's free lines of the person's linked orders.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4830_roster_export_free(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event uuid;
  v_brand uuid;
  v_rows jsonb;
BEGIN
  SELECT j.scope_id, j.brand_id INTO v_event, v_brand
    FROM public.brand_people_export_jobs j
   WHERE j.id = p_job_id AND j.export_kind = 'offering_guest_roster';
  IF v_event IS NULL THEN RETURN '{}'::jsonb; END IF;
  SELECT COALESCE(jsonb_object_agg(x.person_id, jsonb_build_object(
           'free', x.free_qty, 'outside_capacity', x.outside_qty)), '{}'::jsonb)
    INTO v_rows
    FROM (
      SELECT l.brand_person_id AS person_id,
             count(tk.id)::integer AS free_qty,
             count(tk.id) FILTER (WHERE tk.outside_capacity)::integer AS outside_qty
        FROM public.brand_person_source_links l
        JOIN public.orders o ON o.id = l.source_id AND o.event_id = v_event
        JOIN public.order_line_items f
          ON f.order_id = o.id AND f.free_with_line_item_id IS NOT NULL
        JOIN public.tickets tk
          ON tk.order_line_item_id = f.id AND tk.status IN ('valid','used','transferred')
       WHERE l.brand_id = v_brand AND l.source_kind = 'order' AND l.detached_at IS NULL
       GROUP BY l.brand_person_id
    ) x;
  RETURN v_rows;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4830_roster_export_free(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4830_roster_export_free(uuid) TO service_role;

COMMIT;
