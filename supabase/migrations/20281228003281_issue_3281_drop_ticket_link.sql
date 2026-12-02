-- issue #3281 S8 — add-ons on every offering: drop the old single-ticket link.
--
-- ticket_add_ons.ticket_type_id was the pre-links model's one ticket per
-- add-on, kept in step with ticket_add_on_links by the [TRANSITIONAL] bridge
-- tg_3281_add_on_legacy_ticket_bridge (20281202033281). Every reader already
-- reads the links. This migration makes the last three writers link
-- explicitly, then drops the bridge, its triggers, the FK, the index and the
-- column. Production holds no add-ons when it is written, so no data is lost;
-- a lossless guard refuses to run otherwise.
--
-- It also fixes four host traps the old per-ticket checks would hit once the
-- add_on_rollout switches go on (applied BEFORE the switch-on migration
-- 20281228013281, whose drift guard pins this file's new
-- issue_3281_assert_kept_extras_fit_tier body):
--   B-1  a live edit of a free ticket that carries a paid add-on is refused
--        only while free_parent_enabled is off;
--   B-2  an add-on linked to several tickets is judged against the union of
--        the dates of every ticket (and the RSVP) it comes with;
--   B-3  a paid add-on on an RSVP is refused whatever the switches say (paid
--        RSVP add-ons are not built);
--   B-3a an older Host still sending a tier's extras removes a shared add-on
--        from that ticket only, and is judged on paid-on-free like the new
--        editor.
--
-- Re-emitted from their terminal bodies (only the marked hunks change):
--   issue_3281_publish_tier_extras          from 20281202123281_issue_3281_add_on_plan_choice.sql
--   issue_3281_sync_live_tier_extras        from 20281202033281_issue_3281_add_on_links.sql
--   biz_offering_add_ons_save               from 20281202133281_issue_3281_add_on_authoring.sql
--   issue_3281_assert_kept_extras_fit_tier  from 20281202033281_issue_3281_add_on_links.sql
-- Not touched (already link-based since S5 20281202123281):
--   issue_3281_strip_removed_days, business_update_live_event_atomic,
--   issue_1930_ticket_session_authorized.
--
-- Applied by Seth with the guarded exact-file helper, BEFORE 20281228013281.
-- Static SQL only. Raises no 40001; no conflict is possible here, so no PT409.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── Guards (fail closed) ────────────────────────────────────────────────────
DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.biz_offering_add_ons_save(uuid,jsonb,bigint)','dc11df772e4d163cbff26b9c1127b497'),
    ('public.issue_3281_publish_tier_extras(uuid,jsonb,text,jsonb,text[])','53eea4776a10913adbb8d7ed0fc777d8'),
    ('public.issue_3281_sync_live_tier_extras(uuid,uuid,jsonb,boolean,text[])','780bb58ef6dca65bc79186a50fa02547'),
    ('public.issue_3281_assert_kept_extras_fit_tier(uuid,boolean,text[])','6682cfeccb215ba0bef570bf4f107808'),
    ('public.tg_3281_add_on_legacy_ticket_bridge()','ef5ff743c393036bf4d1b8713521a0e9')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 S8 drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'public.ticket_add_ons'::regclass AND attname = 'ticket_type_id'
       AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'issue #3281 S8: ticket_add_ons.ticket_type_id is already gone';
  END IF;
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgrelid = 'public.ticket_add_ons'::regclass AND NOT tgisinternal
         AND tgname IN ('tg_3281_add_on_legacy_ticket_bridge_before',
                        'tg_3281_add_on_legacy_ticket_bridge_after')) <> 2
     OR EXISTS (SELECT 1 FROM pg_trigger
                 WHERE tgrelid = 'public.ticket_add_ons'::regclass AND NOT tgisinternal
                   AND tgname LIKE 'tg_3281_add_on_legacy%'
                   AND tgname NOT IN ('tg_3281_add_on_legacy_ticket_bridge_before',
                                      'tg_3281_add_on_legacy_ticket_bridge_after')) THEN
    RAISE EXCEPTION 'issue #3281 S8: expected exactly the two legacy bridge triggers';
  END IF;
  -- Lossless: every add-on that still names a ticket has that ticket's link.
  IF EXISTS (
    SELECT 1 FROM public.ticket_add_ons a
     WHERE a.ticket_type_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.ticket_add_on_links l
          WHERE l.add_on_id = a.id AND l.target_kind = 'ticket_type'
            AND l.ticket_type_id = a.ticket_type_id)
  ) THEN
    RAISE EXCEPTION 'add_on_link_backfill_lossy';
  END IF;
  -- S8 runs before the switch-on, never mid-rollout against unseen
  -- multi-link or free-parent data.
  IF EXISTS (
    SELECT 1 FROM public.add_on_rollout r
     WHERE r.multi_link_enabled OR r.free_parent_enabled OR r.plan_enabled OR r.rsvp_enabled
  ) THEN
    RAISE EXCEPTION 'issue #3281 S8: every add_on_rollout switch must still be off';
  END IF;
END;
$guard$;

-- ── 1. Publish: the offering owns the add-on; this writer inserts its one link
CREATE OR REPLACE FUNCTION public.issue_3281_publish_tier_extras(p_ticket_type_id uuid, p_tier jsonb, p_when_mode text, p_multi_dates jsonb, p_tier_keys text[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_extra jsonb;
  v_order bigint;
  v_keys text[];
  v_add_on_id uuid;
BEGIN
  IF NOT (p_tier ? 'extras') OR jsonb_typeof(p_tier->'extras') = 'null' THEN RETURN; END IF;
  FOR v_extra, v_order IN
    SELECT value, ordinality FROM jsonb_array_elements(public.issue_3281_normalize_tier_extras(
      p_tier->'extras', COALESCE((p_tier->>'isFree')::boolean, false))) WITH ORDINALITY
  LOOP
    -- A draft date deleted after the extra was set up leaves its list here; an
    -- extra that loses every date is refused rather than widened.
    IF jsonb_typeof(v_extra->'validDayIds') = 'array' AND p_when_mode = 'multi_date' THEN
      v_extra := jsonb_set(v_extra, '{validDayIds}', COALESCE((
        SELECT jsonb_agg(k.value) FROM jsonb_array_elements(v_extra->'validDayIds') k
         WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(p_multi_dates) e WHERE e->'id' = k.value)
      ), '[]'::jsonb));
      IF jsonb_array_length(v_extra->'validDayIds') = 0 THEN
        RAISE EXCEPTION 'extra_day_scope_empty';
      END IF;
    END IF;
    v_keys := public.issue_3281_draft_ticket_scope(v_extra, p_when_mode, p_multi_dates);
    PERFORM public.issue_3281_assert_extra_days_in_tier(v_keys, p_tier_keys);
    -- issue #3281 S8 — the offering owns the add-on; this writer inserts its one link.
    INSERT INTO public.ticket_add_ons (
      event_id, name, description, price_cents, quantity_total, is_unlimited,
      max_per_ticket, sort_order, valid_occurrence_keys
    ) VALUES (
      (SELECT tt.event_id FROM public.ticket_types tt WHERE tt.id = p_ticket_type_id),
      v_extra->>'name', v_extra->>'description',
      round((v_extra->>'priceGbp')::numeric * 100)::integer,
      NULLIF(v_extra->>'capacity', '')::integer, (v_extra->>'isUnlimited')::boolean,
      (v_extra->>'maxPerTicket')::integer, v_order::integer - 1, v_keys)
    RETURNING id INTO v_add_on_id;
    INSERT INTO public.ticket_add_on_links (add_on_id, event_id, target_kind, ticket_type_id)
    SELECT v_add_on_id, tt.event_id, 'ticket_type', tt.id
      FROM public.ticket_types tt WHERE tt.id = p_ticket_type_id
    ON CONFLICT (add_on_id, ticket_type_id) DO NOTHING;
  END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_publish_tier_extras(uuid, jsonb, text, jsonb, text[]) FROM PUBLIC, anon, authenticated;

-- ── 2. Live edit with a tier's extras (older Host clients) ──────────────────
-- The listed extras are the tier's extras. New ones are added and linked,
-- listed ones are updated under the sold locks, and unlisted ones leave this
-- ticket: a shared add-on loses only this ticket's link, an add-on that came
-- with this ticket alone stops selling.
CREATE OR REPLACE FUNCTION public.issue_3281_sync_live_tier_extras(
  p_ticket_type_id uuid, p_event_id uuid, p_extras jsonb, p_tier_free boolean, p_tier_keys text[]
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_extra jsonb;
  v_order bigint;
  v_existing public.ticket_add_ons%ROWTYPE;
  v_keys text[];
  v_price integer;
  v_capacity integer;
  v_sold integer;
  v_listed uuid[] := '{}'::uuid[];
  v_new_id uuid;
  v_uuid text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
  -- issue #3281 S8 (B-3a): a paid add-on on a free ticket is judged as the
  -- Add-ons editor judges it, by the free_parent_enabled switch.
  p_extras := public.issue_3281_normalize_tier_extras(
    p_extras, p_tier_free AND NOT public.issue_3281_add_on_switch('free_parent_enabled'));
  -- One lock order with checkout: the tier's extras, by id.
  -- issue #3281 S1: the tier's extras are the ones linked to it.
  PERFORM 1 FROM public.ticket_add_ons a
   WHERE EXISTS (SELECT 1 FROM public.ticket_add_on_links l
                  WHERE l.add_on_id = a.id AND l.ticket_type_id = p_ticket_type_id)
   ORDER BY a.id FOR UPDATE;
  FOR v_extra, v_order IN SELECT value, ordinality FROM jsonb_array_elements(p_extras) WITH ORDINALITY LOOP
    v_existing := NULL::public.ticket_add_ons;
    IF v_extra->>'id' ~ v_uuid THEN
      SELECT * INTO v_existing FROM public.ticket_add_ons a WHERE a.id = (v_extra->>'id')::uuid;
      IF NOT FOUND OR NOT EXISTS (
        SELECT 1 FROM public.ticket_add_on_links l
         WHERE l.add_on_id = v_existing.id AND l.ticket_type_id = p_ticket_type_id
      ) THEN
        RAISE EXCEPTION 'ticket_extra_mismatch';
      END IF;
    END IF;
    v_keys := public.issue_3281_resolve_tier_scope(p_event_id, v_extra, v_existing.valid_occurrence_keys);
    IF v_existing.id IS NULL THEN
      PERFORM public.issue_3281_assert_extra_days_in_tier(v_keys, p_tier_keys);
    -- issue #3281 S8 (B-2): an add-on this ticket shares fits the union of the
    -- dates of every ticket (and the RSVP) it comes with, this tier's dates
    -- standing for this ticket. With one link this is the tier check above.
    ELSIF v_keys IS NOT NULL AND p_tier_keys IS NOT NULL AND NOT (v_keys <@ (p_tier_keys || ARRAY(
      SELECT k.occ_key
        FROM public.ticket_add_on_links o
        JOIN public.ticket_types tt ON tt.id = o.ticket_type_id AND tt.deleted_at IS NULL
        CROSS JOIN LATERAL unnest(public.issue_3281_ticket_occurrence_keys(o.ticket_type_id)) k(occ_key)
       WHERE o.add_on_id = v_existing.id AND o.target_kind = 'ticket_type'
         AND o.ticket_type_id <> p_ticket_type_id
      UNION ALL
      SELECT d.occurrence_key
        FROM public.ticket_add_on_links o
        JOIN public.event_dates d ON d.event_id = o.event_id
       WHERE o.add_on_id = v_existing.id AND o.target_kind = 'rsvp'
         AND d.occurrence_key IS NOT NULL))) THEN
      RAISE EXCEPTION 'extra_day_scope_outside_ticket';
    END IF;
    v_price := round((v_extra->>'priceGbp')::numeric * 100)::integer;
    v_capacity := NULLIF(v_extra->>'capacity', '')::integer;
    IF v_existing.id IS NOT NULL THEN
      v_sold := public.issue_3281_add_on_sold(v_existing.id, NULL);
      IF v_sold > 0 THEN
        -- The floor follows the capacity mode the extra will have: one shared
        -- count with no list, the busiest listed date with one.
        IF v_keys IS NOT NULL THEN
          SELECT COALESCE(MAX(public.issue_3281_add_on_sold(v_existing.id, k)), 0) INTO v_sold
            FROM unnest(v_keys) k;
        END IF;
        IF v_price <> v_existing.price_cents OR COALESCE(v_capacity, 2147483647) < v_sold THEN
          RAISE EXCEPTION 'sold_extra_mutation_blocked';
        END IF;
        -- A date anyone bought it for stays, whatever the old list said.
        IF v_keys IS NOT NULL AND EXISTS (
          SELECT 1
            FROM public.order_add_on_line_items li
            JOIN public.orders o ON o.id = li.order_id
           WHERE li.ticket_add_on_id = v_existing.id
             AND o.payment_status IN ('pending', 'paid', 'partial_refund')
             AND EXISTS (SELECT 1 FROM unnest(li.day_scope_at_order) k WHERE NOT (k = ANY (v_keys)))
        ) THEN
          RAISE EXCEPTION 'extra_day_scope_drops_sold_day';
        END IF;
      END IF;
      UPDATE public.ticket_add_ons SET
        name = v_extra->>'name', description = v_extra->>'description', price_cents = v_price,
        quantity_total = v_capacity, is_unlimited = (v_extra->>'isUnlimited')::boolean,
        max_per_ticket = (v_extra->>'maxPerTicket')::integer, sort_order = v_order::integer - 1,
        valid_occurrence_keys = v_keys, is_active = true, updated_at = now()
      WHERE id = v_existing.id;
      v_listed := v_listed || v_existing.id;
    ELSE
      -- issue #3281 S8 — the offering owns it, and this writer links it to
      -- this ticket itself.
      INSERT INTO public.ticket_add_ons (
        event_id, name, description, price_cents, quantity_total, is_unlimited,
        max_per_ticket, sort_order, valid_occurrence_keys
      ) VALUES (
        p_event_id, v_extra->>'name', v_extra->>'description', v_price, v_capacity,
        (v_extra->>'isUnlimited')::boolean, (v_extra->>'maxPerTicket')::integer,
        v_order::integer - 1, v_keys)
      RETURNING id INTO v_new_id;
      INSERT INTO public.ticket_add_on_links (add_on_id, event_id, target_kind, ticket_type_id)
      VALUES (v_new_id, p_event_id, 'ticket_type', p_ticket_type_id);
      v_listed := v_listed || v_new_id;
    END IF;
  END LOOP;
  -- issue #3281 S8 (B-3a): an unlisted add-on that also comes with another
  -- ticket (or the RSVP) only leaves this ticket.
  DELETE FROM public.ticket_add_on_links l
   WHERE l.ticket_type_id = p_ticket_type_id AND l.target_kind = 'ticket_type'
     AND NOT (l.add_on_id = ANY (v_listed))
     AND EXISTS (SELECT 1 FROM public.ticket_add_on_links o
                  WHERE o.add_on_id = l.add_on_id AND o.id <> l.id);
  -- Unlisted extras that came with this ticket alone stop selling. Rows and
  -- links stay, so orders and holds keep them.
  UPDATE public.ticket_add_ons a SET is_active = false, updated_at = now()
   WHERE a.is_active AND NOT (a.id = ANY (v_listed))
     AND EXISTS (SELECT 1 FROM public.ticket_add_on_links l
                  WHERE l.add_on_id = a.id AND l.ticket_type_id = p_ticket_type_id);
END;
$fn$;

REVOKE ALL ON FUNCTION public.issue_3281_sync_live_tier_extras(uuid, uuid, jsonb, boolean, text[]) FROM PUBLIC, anon, authenticated;

-- ── 3. Live edit without a tier's extras: the kept extras must still fit ────
-- No paid extra on a free tier while free parents are off, and no extra dated
-- outside the dates of the tickets (and RSVP) it comes with, this tier's
-- dates standing for this ticket.
CREATE OR REPLACE FUNCTION public.issue_3281_assert_kept_extras_fit_tier(
  p_ticket_type_id uuid, p_tier_free boolean, p_tier_keys text[]
) RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
BEGIN
  -- issue #3281 S8 (B-1): free parents carry paid add-ons once switched on.
  IF p_tier_free AND NOT public.issue_3281_add_on_switch('free_parent_enabled') AND EXISTS (
    SELECT 1 FROM public.ticket_add_on_links l  -- issue #3281 S1
      JOIN public.ticket_add_ons a ON a.id = l.add_on_id
     WHERE l.ticket_type_id = p_ticket_type_id AND a.is_active AND a.price_cents > 0
  ) THEN
    RAISE EXCEPTION 'paid_extra_on_free_ticket';
  END IF;
  -- issue #3281 S8 (B-2): judged against the union of every link's dates.
  IF p_tier_keys IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.ticket_add_on_links l  -- issue #3281 S1
      JOIN public.ticket_add_ons a ON a.id = l.add_on_id
     WHERE l.ticket_type_id = p_ticket_type_id AND a.is_active
       AND a.valid_occurrence_keys IS NOT NULL
       AND NOT (a.valid_occurrence_keys <@ (p_tier_keys || ARRAY(
         SELECT k.occ_key
           FROM public.ticket_add_on_links o
           JOIN public.ticket_types tt ON tt.id = o.ticket_type_id AND tt.deleted_at IS NULL
           CROSS JOIN LATERAL unnest(public.issue_3281_ticket_occurrence_keys(o.ticket_type_id)) k(occ_key)
          WHERE o.add_on_id = a.id AND o.target_kind = 'ticket_type'
            AND o.ticket_type_id <> p_ticket_type_id
         UNION ALL
         SELECT d.occurrence_key
           FROM public.ticket_add_on_links o
           JOIN public.event_dates d ON d.event_id = o.event_id
          WHERE o.add_on_id = a.id AND o.target_kind = 'rsvp'
            AND d.occurrence_key IS NOT NULL)))
  ) THEN
    RAISE EXCEPTION 'extra_day_scope_outside_ticket';
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION public.issue_3281_assert_kept_extras_fit_tier(uuid, boolean, text[]) FROM PUBLIC, anon, authenticated;

-- ── 4. The Add-ons editor's save ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.biz_offering_add_ons_save(
  p_event_id uuid, p_add_ons jsonb, p_expected_revision bigint
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_event public.events%ROWTYPE;
  v_revision bigint;
  v_multi boolean := public.issue_3281_add_on_switch('multi_link_enabled');
  v_free_parent boolean := public.issue_3281_add_on_switch('free_parent_enabled');
  v_item jsonb;
  v_target jsonb;
  v_order bigint;
  v_id uuid;
  v_existing public.ticket_add_ons%ROWTYPE;
  v_name text;
  v_description text;
  v_price integer;
  v_unlimited boolean;
  v_capacity integer;
  v_max integer;
  v_sort integer;
  v_public boolean;
  v_photo text;
  v_thumb text;
  v_keys text[];
  v_allowed text[];
  v_tickets uuid[];
  v_rsvp boolean;
  v_sold integer;
  v_listed uuid[] := '{}'::uuid[];
  v_uuid text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
  v_event := public.issue_3281_assert_add_on_author(p_event_id);

  IF jsonb_typeof(p_add_ons) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'add_ons_invalid' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_add_ons) > 40 THEN
    RAISE EXCEPTION 'add_ons_too_many' USING ERRCODE = '22023';
  END IF;

  -- One lock order with checkout and the tier-JSON path: the offering's
  -- add-ons by id, then this offering's revision row.
  PERFORM 1 FROM public.ticket_add_ons a WHERE a.event_id = p_event_id ORDER BY a.id FOR UPDATE;
  INSERT INTO public.offering_add_on_state (event_id) VALUES (p_event_id)
  ON CONFLICT (event_id) DO NOTHING;
  SELECT s.revision INTO v_revision FROM public.offering_add_on_state s
   WHERE s.event_id = p_event_id FOR UPDATE;
  IF p_expected_revision IS NULL OR v_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'add_ons_changed_elsewhere' USING ERRCODE = 'PT409';
  END IF;

  FOR v_item, v_order IN SELECT value, ordinality FROM jsonb_array_elements(p_add_ons) WITH ORDINALITY LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'add_ons_invalid' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_name := btrim(COALESCE(v_item->>'name', ''));
      v_description := NULLIF(btrim(v_item->>'description'), '');
      v_price := (v_item->>'priceCents')::integer;
      v_unlimited := COALESCE((v_item->>'isUnlimited')::boolean, false);
      v_capacity := NULLIF(v_item->>'quantityTotal', '')::integer;
      v_max := COALESCE(NULLIF(v_item->>'maxPerTicket', '')::integer, 1);
      v_sort := COALESCE(NULLIF(v_item->>'sortOrder', '')::integer, v_order::integer - 1);
      v_public := COALESCE((v_item->>'showOnPublicPage')::boolean, true);
      v_photo := NULLIF(v_item->>'photoPath', '');
      v_thumb := NULLIF(v_item->>'photoThumbPath', '');
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'add_ons_invalid' USING ERRCODE = '22023';
    END;
    -- Money is integer minor units: a fractional or missing price is refused.
    IF v_price IS NULL OR v_price < 0 OR jsonb_typeof(v_item->'priceCents') <> 'number'
       OR (v_item->>'priceCents') ~ '[.eE]' THEN
      RAISE EXCEPTION 'add_ons_invalid' USING ERRCODE = '22023';
    END IF;
    IF length(v_name) NOT BETWEEN 1 AND 120 THEN
      RAISE EXCEPTION 'ticket_extra_name_invalid' USING ERRCODE = '22023';
    END IF;
    IF length(COALESCE(v_description, '')) > 280 THEN
      RAISE EXCEPTION 'ticket_extra_description_too_long' USING ERRCODE = '22023';
    END IF;
    IF v_unlimited AND v_capacity IS NOT NULL THEN
      RAISE EXCEPTION 'ticket_extra_capacity_invalid' USING ERRCODE = '22023';
    END IF;
    IF NOT v_unlimited AND COALESCE(v_capacity, 0) < 1 THEN
      RAISE EXCEPTION 'ticket_extra_capacity_required' USING ERRCODE = '22023';
    END IF;
    IF v_max NOT BETWEEN 1 AND 20 THEN
      RAISE EXCEPTION 'ticket_extra_max_invalid' USING ERRCODE = '22023';
    END IF;
    IF (v_photo IS NULL) <> (v_thumb IS NULL)
       OR (v_photo IS NOT NULL AND (
            v_photo !~ '^add-ons/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
         OR v_thumb <> regexp_replace(v_photo, '\.jpg$', '_thumb.jpg')
         OR split_part(v_photo, '/', 2) <> p_event_id::text)) THEN
      RAISE EXCEPTION 'add_on_photo_invalid' USING ERRCODE = '22023';
    END IF;

    -- What it comes with.
    IF jsonb_typeof(v_item->'targets') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_item->'targets') = 0 THEN
      RAISE EXCEPTION 'add_on_target_required' USING ERRCODE = '22023';
    END IF;
    v_tickets := '{}'::uuid[];
    v_rsvp := false;
    FOR v_target IN SELECT value FROM jsonb_array_elements(v_item->'targets') LOOP
      IF v_target->>'kind' = 'rsvp' THEN
        IF v_event.event_type IS DISTINCT FROM 'rsvp' OR v_rsvp THEN
          RAISE EXCEPTION 'add_on_link_wrong_offering' USING ERRCODE = 'P0001';
        END IF;
        v_rsvp := true;
      ELSIF v_target->>'kind' = 'ticket_type' AND v_target->>'ticketTypeId' ~ v_uuid THEN
        IF NOT EXISTS (SELECT 1 FROM public.ticket_types tt
                        WHERE tt.id = (v_target->>'ticketTypeId')::uuid
                          AND tt.event_id = p_event_id AND tt.deleted_at IS NULL)
           OR (v_target->>'ticketTypeId')::uuid = ANY (v_tickets) THEN
          RAISE EXCEPTION 'add_on_link_wrong_offering' USING ERRCODE = 'P0001';
        END IF;
        v_tickets := v_tickets || (v_target->>'ticketTypeId')::uuid;
      ELSE
        RAISE EXCEPTION 'add_ons_invalid' USING ERRCODE = '22023';
      END IF;
    END LOOP;
    IF NOT v_multi AND cardinality(v_tickets) + (CASE WHEN v_rsvp THEN 1 ELSE 0 END) > 1 THEN
      RAISE EXCEPTION 'add_on_multi_link_off' USING ERRCODE = 'P0001';
    END IF;
    -- issue #3281 S8 (B-3): paid RSVP add-ons are not built; an RSVP carries
    -- free add-ons only, whatever the switches say.
    IF v_price > 0 AND v_rsvp THEN
      RAISE EXCEPTION 'paid_extra_on_free_ticket' USING ERRCODE = 'P0001';
    END IF;
    -- Free tickets carry paid add-ons only once free parents are switched on.
    IF v_price > 0 AND NOT v_free_parent AND (v_rsvp OR EXISTS (
         SELECT 1 FROM public.ticket_types tt
          WHERE tt.id = ANY (v_tickets) AND (tt.is_free OR tt.price_cents = 0))) THEN
      RAISE EXCEPTION 'paid_extra_on_free_ticket' USING ERRCODE = 'P0001';
    END IF;

    -- Dates: a non-empty list inside the dates its tickets admit.
    IF COALESCE(jsonb_typeof(v_item->'validOccurrenceKeys'), 'null') = 'null' THEN
      v_keys := NULL;
    ELSIF jsonb_typeof(v_item->'validOccurrenceKeys') <> 'array'
       OR jsonb_array_length(v_item->'validOccurrenceKeys') = 0
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_item->'validOccurrenceKeys') k
                   WHERE jsonb_typeof(k) <> 'string') THEN
      RAISE EXCEPTION 'ticket_extra_day_scope_empty' USING ERRCODE = '22023';
    ELSE
      SELECT array_agg(DISTINCT k ORDER BY k) INTO v_keys
        FROM jsonb_array_elements_text(v_item->'validOccurrenceKeys') k;
      SELECT array_agg(DISTINCT k) INTO v_allowed
        FROM (SELECT unnest(public.issue_3281_ticket_occurrence_keys(t)) k
                FROM unnest(v_tickets) t
              UNION ALL
              SELECT d.occurrence_key FROM public.event_dates d
               WHERE v_rsvp AND d.event_id = p_event_id AND d.occurrence_key IS NOT NULL) u;
      IF v_allowed IS NULL OR NOT (v_keys <@ v_allowed) THEN
        RAISE EXCEPTION 'add_on_dates_outside_tickets' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_existing := NULL::public.ticket_add_ons;
    IF NULLIF(v_item->>'id', '') IS NOT NULL THEN
      IF NOT (v_item->>'id' ~ v_uuid) THEN
        RAISE EXCEPTION 'add_ons_invalid' USING ERRCODE = '22023';
      END IF;
      SELECT * INTO v_existing FROM public.ticket_add_ons a
       WHERE a.id = (v_item->>'id')::uuid AND a.event_id = p_event_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'add_on_link_wrong_offering' USING ERRCODE = 'P0001';
      END IF;
      IF v_existing.id = ANY (v_listed) THEN
        RAISE EXCEPTION 'add_ons_invalid' USING ERRCODE = '22023';
      END IF;
    END IF;

    -- A sold add-on keeps its price, room for what was sold and every date
    -- someone bought it for (today's rules). Unlinking a ticket is allowed:
    -- sold lines keep their own snapshot.
    IF v_existing.id IS NOT NULL THEN
      v_sold := public.issue_3281_add_on_sold(v_existing.id, NULL);
      IF v_sold > 0 THEN
        IF v_keys IS NOT NULL THEN
          SELECT COALESCE(MAX(public.issue_3281_add_on_sold(v_existing.id, k)), 0) INTO v_sold
            FROM unnest(v_keys) k;
        END IF;
        IF v_price <> v_existing.price_cents OR COALESCE(v_capacity, 2147483647) < v_sold THEN
          RAISE EXCEPTION 'sold_extra_mutation_blocked' USING ERRCODE = 'P0001';
        END IF;
        IF v_keys IS NOT NULL AND EXISTS (
          SELECT 1
            FROM public.order_add_on_line_items li
            JOIN public.orders o ON o.id = li.order_id
           WHERE li.ticket_add_on_id = v_existing.id
             AND o.payment_status IN ('pending', 'paid', 'partial_refund')
             AND EXISTS (SELECT 1 FROM unnest(li.day_scope_at_order) k WHERE NOT (k = ANY (v_keys)))
        ) THEN
          RAISE EXCEPTION 'extra_day_scope_drops_sold_day' USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;

    -- issue #3281 S8 — the links below are the only record of what it comes with.
    IF v_existing.id IS NOT NULL THEN
      UPDATE public.ticket_add_ons SET
        name = v_name, description = v_description,
        price_cents = v_price, quantity_total = v_capacity, is_unlimited = v_unlimited,
        max_per_ticket = v_max, sort_order = v_sort, valid_occurrence_keys = v_keys,
        photo_path = v_photo, photo_thumb_path = v_thumb, show_on_public_page = v_public,
        is_active = true, updated_at = now()
      WHERE id = v_existing.id;
      v_id := v_existing.id;
    ELSE
      INSERT INTO public.ticket_add_ons (
        event_id, name, description, price_cents, quantity_total,
        is_unlimited, max_per_ticket, sort_order, valid_occurrence_keys,
        photo_path, photo_thumb_path, show_on_public_page
      ) VALUES (
        p_event_id, v_name, v_description, v_price, v_capacity,
        v_unlimited, v_max, v_sort, v_keys, v_photo, v_thumb, v_public)
      RETURNING id INTO v_id;
    END IF;
    v_listed := v_listed || v_id;

    DELETE FROM public.ticket_add_on_links l
     WHERE l.add_on_id = v_id
       AND ((l.target_kind = 'ticket_type' AND NOT (l.ticket_type_id = ANY (v_tickets)))
         OR (l.target_kind = 'rsvp' AND NOT v_rsvp));
    INSERT INTO public.ticket_add_on_links (add_on_id, event_id, target_kind, ticket_type_id)
    SELECT v_id, p_event_id, 'ticket_type', t FROM unnest(v_tickets) t
    ON CONFLICT (add_on_id, ticket_type_id) DO NOTHING;
    IF v_rsvp AND NOT EXISTS (SELECT 1 FROM public.ticket_add_on_links l
                               WHERE l.add_on_id = v_id AND l.target_kind = 'rsvp') THEN
      INSERT INTO public.ticket_add_on_links (add_on_id, event_id, target_kind, ticket_type_id)
      VALUES (v_id, p_event_id, 'rsvp', NULL);
    END IF;
  END LOOP;

  -- A ticket comes with up to 20 add-ons (MAX_EXTRAS_PER_TIER).
  IF EXISTS (
    SELECT 1 FROM public.ticket_add_on_links l
      JOIN public.ticket_add_ons a ON a.id = l.add_on_id
     WHERE a.id = ANY (v_listed) AND l.target_kind = 'ticket_type'
     GROUP BY l.ticket_type_id HAVING count(*) > 20
  ) THEN
    RAISE EXCEPTION 'add_ons_too_many_for_ticket' USING ERRCODE = '22023';
  END IF;

  -- Unlisted add-ons stop selling. Rows and links stay, so orders, holds and
  -- the door keep them.
  UPDATE public.ticket_add_ons a SET is_active = false, updated_at = now()
   WHERE a.event_id = p_event_id AND a.is_active AND NOT (a.id = ANY (v_listed));

  RETURN public.issue_3281_offering_add_ons_json(p_event_id);
END;
$fn$;
REVOKE ALL ON FUNCTION public.biz_offering_add_ons_save(uuid, jsonb, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_offering_add_ons_save(uuid, jsonb, bigint) TO authenticated;

COMMENT ON FUNCTION public.biz_offering_add_ons_save(uuid, jsonb, bigint) IS
  'issue #3281 S3: saves an offering''s whole add-on list (event, trip, experience or RSVP) for an event_manager or above; unlisted add-ons stop selling; a stale revision raises PT409 add_ons_changed_elsewhere.';

-- ── Drops: the bridge first (it depends on the column), then the column ─────
DROP TRIGGER tg_3281_add_on_legacy_ticket_bridge_after ON public.ticket_add_ons;
DROP TRIGGER tg_3281_add_on_legacy_ticket_bridge_before ON public.ticket_add_ons;
DROP FUNCTION public.tg_3281_add_on_legacy_ticket_bridge();
ALTER TABLE public.ticket_add_ons DROP CONSTRAINT ticket_add_ons_ticket_type_id_fkey;
DROP INDEX public.idx_ticket_add_ons_ticket_type;
-- No CASCADE: anything still depending on the column must fail this migration.
ALTER TABLE public.ticket_add_ons DROP COLUMN ticket_type_id;

-- ── Post-asserts ────────────────────────────────────────────────────────────
DO $post$
DECLARE v_hits text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'public.ticket_add_ons'::regclass AND attname = 'ticket_type_id'
       AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'issue #3281 S8: ticket_add_ons.ticket_type_id still present';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname LIKE 'tg\_3281\_add\_on\_legacy%')
     OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND p.proname LIKE 'tg\_3281\_add\_on\_legacy%') THEN
    RAISE EXCEPTION 'issue #3281 S8: a legacy bridge trigger or function remains';
  END IF;
  -- No public function still names an add-on's ticket (comments stripped):
  -- an INSERT column list or UPDATE SET on ticket_add_ons naming it, a
  -- qualified ticket_add_ons.ticket_type_id, an add-on row variable's
  -- ticket_type_id, or alias a of ticket_add_ons with a.ticket_type_id.
  -- Link reads (l., o., NEW. on ticket_add_on_links) are not matched.
  SELECT string_agg(f.proname, ', ' ORDER BY f.proname) INTO v_hits
    FROM (SELECT p.proname, regexp_replace(p.prosrc, '--[^\n]*', '', 'g') AS s
            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')) f
   WHERE f.s ~ '\mticket_add_ons\s*\([^)]*\mticket_type_id'
      OR f.s ~ '\mticket_add_ons(\s+a)?\s+SET\s[^;]*[\s,]ticket_type_id\s*='
      OR f.s ~ '\mticket_add_ons\.ticket_type_id'
      OR f.s ~ '\m(v_existing|v_add_on)\.ticket_type_id'
      OR (f.s ~ '\mticket_add_ons\s+a\M' AND f.s ~ '\ma\.ticket_type_id');
  IF v_hits IS NOT NULL THEN
    RAISE EXCEPTION 'issue #3281 S8: functions still name ticket_add_ons.ticket_type_id: %', v_hits;
  END IF;
END;
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
