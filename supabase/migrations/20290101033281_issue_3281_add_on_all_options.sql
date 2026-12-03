-- issue #3281 — add-ons on every offering: "All tickets / options / packages".
--
-- A host can put an add-on on every ticket, option or package of an offering
-- at once, and on every one added later, with one switch in the Add-ons
-- editor. ticket_add_ons.applies_to_all records that choice:
--   * biz_offering_add_ons_save takes `appliesToAll` per add-on; on, the add-on
--     is linked to every current ticket of the offering (whatever the list
--     says) and may be saved before any ticket exists;
--   * a ticket added to the offering later (live edit, a trip package, an
--     experience option, publishing a saved draft) joins every active
--     all-tickets add-on of that offering, through tg_3281_add_on_all_join;
--   * removing one ticket from such an add-on, by any writer, turns the
--     choice off and keeps its other links (tg_3281_add_on_all_left);
--   * biz_offering_add_ons / the save return `appliesToAll` per add-on.
-- The existing guards hold for every link it makes: the link guard trigger,
-- the revision bump (PT409 add_ons_changed_elsewhere for a stale editor),
-- one stock number per add-on, at most 20 add-ons per ticket, and a paid
-- add-on joins a free ticket only while free_parent_enabled is on. An RSVP has
-- no tickets: the choice is refused there.
--
-- Re-emitted from their terminal bodies (only the hunks marked
-- "issue #3281 all-options" change):
--   issue_3281_offering_add_ons_json  from 20281202133281_issue_3281_add_on_authoring.sql
--   biz_offering_add_ons_save         from 20281228003281_issue_3281_drop_ticket_link.sql
--
-- Static SQL only. Conflicts raise PT409 (never 40001).

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── Guards (fail closed) ────────────────────────────────────────────────────
DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.biz_offering_add_ons_save(uuid,jsonb,bigint)','16305391f6668ce9a9c0ddf911948779'),
    ('public.issue_3281_offering_add_ons_json(uuid)','d4dbe76cd3a79ca4124ca12d468c43af')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 all-options drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'public.ticket_add_ons'::regclass AND attname = 'applies_to_all'
       AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'issue #3281 all-options: ticket_add_ons.applies_to_all already exists';
  END IF;
END;
$drift$;

-- ── The choice ──────────────────────────────────────────────────────────────
ALTER TABLE public.ticket_add_ons
  ADD COLUMN applies_to_all boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.ticket_add_ons.applies_to_all IS
  'issue #3281: the add-on comes with every ticket, option or package of its offering, including ones added later (tg_3281_add_on_all_join). Removing one of its ticket links turns it off (tg_3281_add_on_all_left).';

-- ── A ticket added later joins every all-tickets add-on ─────────────────────
-- Fires when a ticket row appears on an offering, or a removed one comes back.
-- The link guard and the revision bump run on each link as for any writer.
CREATE FUNCTION public.tg_3281_add_on_all_join()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NULL AND OLD.event_id IS NOT DISTINCT FROM NEW.event_id THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.ticket_add_on_links (add_on_id, event_id, target_kind, ticket_type_id)
  SELECT a.id, NEW.event_id, 'ticket_type', NEW.id
    FROM public.ticket_add_ons a
    JOIN public.events e ON e.id = a.event_id
   WHERE a.event_id = NEW.event_id
     AND a.applies_to_all
     AND a.is_active
     AND e.event_type IS DISTINCT FROM 'rsvp'
     -- Free tickets carry paid add-ons only once free parents are switched on.
     AND (a.price_cents = 0 OR NOT (NEW.is_free OR NEW.price_cents = 0)
          OR public.issue_3281_add_on_switch('free_parent_enabled'))
     -- With multi-link off an add-on keeps one link.
     AND (public.issue_3281_add_on_switch('multi_link_enabled')
          OR NOT EXISTS (SELECT 1 FROM public.ticket_add_on_links l WHERE l.add_on_id = a.id))
   ORDER BY a.id
  ON CONFLICT (add_on_id, ticket_type_id) DO NOTHING;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.tg_3281_add_on_all_join() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER tg_3281_add_on_all_join
  AFTER INSERT OR UPDATE OF deleted_at, event_id ON public.ticket_types
  FOR EACH ROW EXECUTE FUNCTION public.tg_3281_add_on_all_join();

-- ── Taking one ticket off turns "all" off, keeping the other links ──────────
-- Only for a ticket that is still on sale on a live offering: a removed ticket
-- (soft-deleted, or gone in a cascade) and a deleted offering change nothing.
CREATE FUNCTION public.tg_3281_add_on_all_left()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
BEGIN
  IF OLD.target_kind = 'ticket_type'
     AND EXISTS (SELECT 1 FROM public.events e WHERE e.id = OLD.event_id)
     AND EXISTS (SELECT 1 FROM public.ticket_types tt
                  WHERE tt.id = OLD.ticket_type_id AND tt.deleted_at IS NULL) THEN
    UPDATE public.ticket_add_ons a SET applies_to_all = false, updated_at = now()
     WHERE a.id = OLD.add_on_id AND a.applies_to_all;
  END IF;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.tg_3281_add_on_all_left() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER tg_3281_add_on_all_left
  AFTER DELETE ON public.ticket_add_on_links
  FOR EACH ROW EXECUTE FUNCTION public.tg_3281_add_on_all_left();

-- ── 1. The editor's payload carries the choice ──────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_3281_offering_add_ons_json(p_event_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
  SELECT jsonb_build_object(
    'eventId', e.id::text,
    'eventType', e.event_type,
    'revision', COALESCE((SELECT s.revision FROM public.offering_add_on_state s WHERE s.event_id = e.id), 0),
    'multiLinkEnabled', public.issue_3281_add_on_switch('multi_link_enabled'),
    'freeParentEnabled', public.issue_3281_add_on_switch('free_parent_enabled'),
    'currency', (SELECT min(tt.currency)::text FROM public.ticket_types tt
                  WHERE tt.event_id = e.id AND tt.deleted_at IS NULL),
    'dates', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('key', d.occurrence_key, 'startsAt', d.start_at,
                                          'timezone', d.timezone)
                       ORDER BY d.start_at, d.occurrence_key)
        FROM public.event_dates d
       WHERE d.event_id = e.id AND d.occurrence_key IS NOT NULL), '[]'::jsonb),
    'targets', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'kind', 'ticket_type', 'ticketTypeId', tt.id::text, 'name', tt.name,
               'isFree', (tt.is_free OR tt.price_cents = 0), 'priceCents', tt.price_cents,
               'validOccurrenceKeys', to_jsonb(tt.valid_occurrence_keys))
             ORDER BY tt.display_order, tt.created_at, tt.id)
        FROM public.ticket_types tt
       WHERE tt.event_id = e.id AND tt.deleted_at IS NULL), '[]'::jsonb)
      || CASE WHEN e.event_type = 'rsvp'
           THEN jsonb_build_array(jsonb_build_object('kind', 'rsvp'))
           ELSE '[]'::jsonb END,
    'addOns', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', a.id::text, 'name', a.name, 'description', a.description,
               'priceCents', a.price_cents, 'isUnlimited', a.is_unlimited,
               'quantityTotal', a.quantity_total, 'maxPerTicket', a.max_per_ticket,
               'validOccurrenceKeys', to_jsonb(a.valid_occurrence_keys),
               'photoPath', a.photo_path, 'photoThumbPath', a.photo_thumb_path,
               'showOnPublicPage', a.show_on_public_page, 'sortOrder', a.sort_order,
               -- issue #3281 all-options: comes with every ticket, now and later.
               'appliesToAll', a.applies_to_all,
               'soldCount', public.issue_3281_add_on_sold(a.id, NULL),
               'soldOccurrenceKeys', to_jsonb(ARRAY(
                 SELECT DISTINCT k
                   FROM public.order_add_on_line_items li
                   JOIN public.orders o ON o.id = li.order_id,
                        unnest(li.day_scope_at_order) k
                  WHERE li.ticket_add_on_id = a.id
                    AND o.payment_status IN ('pending', 'paid', 'partial_refund')
                  ORDER BY k)),
               'targets', COALESCE((
                 SELECT jsonb_agg(CASE WHEN l.target_kind = 'rsvp'
                          THEN jsonb_build_object('kind', 'rsvp')
                          ELSE jsonb_build_object('kind', 'ticket_type', 'ticketTypeId', l.ticket_type_id::text) END
                        ORDER BY l.created_at, l.id)
                   FROM public.ticket_add_on_links l
                   LEFT JOIN public.ticket_types tt ON tt.id = l.ticket_type_id
                  WHERE l.add_on_id = a.id
                    AND (l.target_kind = 'rsvp' OR tt.deleted_at IS NULL)), '[]'::jsonb))
             ORDER BY a.sort_order, a.created_at, a.id)
        FROM public.ticket_add_ons a
       WHERE a.event_id = e.id AND a.is_active), '[]'::jsonb))
    FROM public.events e
   WHERE e.id = p_event_id;
$fn$;
REVOKE ALL ON FUNCTION public.issue_3281_offering_add_ons_json(uuid) FROM PUBLIC, anon, authenticated;

-- ── 2. The editor's save takes the choice ───────────────────────────────────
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
  v_all boolean;  -- issue #3281 all-options
  v_all_count integer := 0;  -- issue #3281 all-options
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
      -- issue #3281 all-options: a JSON boolean, absent or null meaning off.
      IF COALESCE(jsonb_typeof(v_item->'appliesToAll'), 'null') NOT IN ('boolean', 'null') THEN
        RAISE EXCEPTION 'add_ons_invalid' USING ERRCODE = '22023';
      END IF;
      v_all := COALESCE((v_item->>'appliesToAll')::boolean, false);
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
    -- issue #3281 all-options: an add-on on every ticket may list none yet
    -- (it joins each ticket as it is added); an RSVP has no tickets to join.
    IF v_all AND v_event.event_type IS NOT DISTINCT FROM 'rsvp' THEN
      RAISE EXCEPTION 'add_on_link_wrong_offering' USING ERRCODE = 'P0001';
    END IF;
    IF jsonb_typeof(v_item->'targets') IS DISTINCT FROM 'array'
       OR (jsonb_array_length(v_item->'targets') = 0 AND NOT v_all) THEN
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
    -- issue #3281 all-options: every current ticket of the offering, whatever
    -- was listed (each listed one was checked above).
    IF v_all THEN
      v_tickets := ARRAY(SELECT tt.id FROM public.ticket_types tt
                          WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL
                          ORDER BY tt.display_order, tt.created_at, tt.id);
      v_all_count := v_all_count + 1;
    END IF;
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
        applies_to_all = v_all,  -- issue #3281 all-options
        is_active = true, updated_at = now()
      WHERE id = v_existing.id;
      v_id := v_existing.id;
    ELSE
      INSERT INTO public.ticket_add_ons (
        event_id, name, description, price_cents, quantity_total,
        is_unlimited, max_per_ticket, sort_order, valid_occurrence_keys,
        photo_path, photo_thumb_path, show_on_public_page, applies_to_all
      ) VALUES (
        p_event_id, v_name, v_description, v_price, v_capacity,
        v_unlimited, v_max, v_sort, v_keys, v_photo, v_thumb, v_public, v_all)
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
  -- issue #3281 all-options: a ticket added later gets every all-tickets
  -- add-on, so there are never more than 20 of those.
  IF v_all_count > 20 OR EXISTS (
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

NOTIFY pgrst, 'reload schema';

COMMIT;
