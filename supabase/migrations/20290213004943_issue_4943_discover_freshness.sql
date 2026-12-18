-- Issue #4943 step 1: Discover snapshots stay within the approved 1-2 minutes
-- for EVERY input the answer reads, not only events, dates and tickets.
--
-- The Discover answer (discover_v2_event_base, the date listing rule, the card
-- price, the city context, the other kinds' totals and the nearest city) reads
-- 57 tables through its helper functions: brands and their payment and
-- internal-account state, discounts and sale prices, orders, tickets and
-- checkout holds (sell-outs), private-media takedowns, stays and venues, and a
-- few global settings. Every one of them now carries an enqueue-only trigger
-- that queues the cities a write can change (deduplicated per city: a city is
-- queued at most once until the builder takes it). Rows map to cities through
-- their event (same city, within 60 km, online, or any non-event kind: every
-- active city), their brand (all of its events and venues), their owner
-- account, ticket type, checkout session, event date, discount, stay offering
-- or hold, venue place; global settings queue every active city.
--
-- Time also changes the answer: a ticket sale opening or closing, a discount
-- starting or ending, a checkout hold expiring, a card sale price ending, a
-- trip booking deadline, a stay hold expiring, local midnight. A snapshot is
-- valid only until the first such moment (and never more than 10 minutes);
-- after it, the read says 'expired', the request is answered by the legacy RPC,
-- and the builder rebuilds the city within a tick.
--
-- pg17 test issue_4943_discover_freshness.implementor.pg17.test.sql derives the
-- live dependency closure of the Discover functions and fails if any table in
-- it has no such trigger, and proves each source end to end.

BEGIN;

-- ── Resolvers: changed keys → cities ─────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_all()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  INSERT INTO public.serving_discover_queue (anchor_key)
  SELECT a.anchor_key FROM public.serving_discover_anchors a
  WHERE a.last_requested_at > pg_catalog.now() - interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue q WHERE q.anchor_key = a.anchor_key);
$function$;

-- A brand's events (wherever they are) and its venues and stays (by city or
-- within 110 km: the stays radius plus a margin).
CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_brands(p_brand_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_brand_ids IS NULL OR pg_catalog.cardinality(p_brand_ids) = 0 THEN RETURN; END IF;
  PERFORM public.issue_4943_discover_enqueue_events(
    ARRAY(SELECT e.id FROM public.events e WHERE e.brand_id = ANY(p_brand_ids)));
  INSERT INTO public.serving_discover_queue (anchor_key)
  SELECT DISTINCT a.anchor_key
  FROM public.serving_discover_anchors a
  JOIN public.venue_public_view v ON v.brand_id = ANY(p_brand_ids)
  WHERE a.last_requested_at > pg_catalog.now() - interval '1 day'
    AND (v.city = a.city_name OR (v.lat IS NOT NULL AND v.lng IS NOT NULL AND
      6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lat - a.lat) / 2.0), 2) +
        pg_catalog.cos(pg_catalog.radians(a.lat)) * pg_catalog.cos(pg_catalog.radians(v.lat)) *
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(v.lng - a.lng) / 2.0), 2))) <= 110))
    AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue q WHERE q.anchor_key = a.anchor_key);
END;
$function$;

-- One mapping per kind of key. Unknown modes fail closed: every active city.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_keys(p_mode text, p_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_mode = 'global' THEN PERFORM public.issue_4943_discover_enqueue_all(); RETURN; END IF;
  IF p_ids IS NULL OR pg_catalog.cardinality(p_ids) = 0 THEN RETURN; END IF;
  CASE p_mode
    WHEN 'event' THEN PERFORM public.issue_4943_discover_enqueue_events(p_ids);
    WHEN 'brand' THEN PERFORM public.issue_4943_discover_enqueue_brands(p_ids);
    WHEN 'account' THEN PERFORM public.issue_4943_discover_enqueue_brands(
      ARRAY(SELECT b.id FROM public.brands b WHERE b.account_id = ANY(p_ids)));
    WHEN 'ticket_type' THEN PERFORM public.issue_4943_discover_enqueue_events(
      ARRAY(SELECT DISTINCT t.event_id FROM public.ticket_types t WHERE t.id = ANY(p_ids)));
    WHEN 'session' THEN PERFORM public.issue_4943_discover_enqueue_events(
      ARRAY(SELECT DISTINCT s.event_id FROM public.ticket_checkout_sessions s WHERE s.id = ANY(p_ids)));
    WHEN 'event_date' THEN PERFORM public.issue_4943_discover_enqueue_events(
      ARRAY(SELECT DISTINCT d.event_id FROM public.event_dates d WHERE d.id = ANY(p_ids)));
    WHEN 'discount' THEN PERFORM public.issue_4943_discover_enqueue_brands(
      ARRAY(SELECT DISTINCT d.brand_id FROM public.brand_discounts d WHERE d.id = ANY(p_ids)));
    WHEN 'offering' THEN PERFORM public.issue_4943_discover_enqueue_brands(
      ARRAY(SELECT DISTINCT o.brand_id FROM public.stay_offerings o WHERE o.id = ANY(p_ids)));
    WHEN 'hold' THEN PERFORM public.issue_4943_discover_enqueue_brands(
      ARRAY(SELECT DISTINCT o.brand_id FROM public.stay_inventory_hold_slices s
            JOIN public.stay_offerings o ON o.id = s.offering_id WHERE s.hold_id = ANY(p_ids)));
    WHEN 'place' THEN PERFORM public.issue_4943_discover_enqueue_brands(
      ARRAY(SELECT DISTINCT v.brand_id FROM public.venue_listings v WHERE v.place_pool_id = ANY(p_ids)
            UNION SELECT b.id FROM public.brands b WHERE b.place_pool_id = ANY(p_ids)));
    ELSE PERFORM public.issue_4943_discover_enqueue_all();
  END CASE;
END;
$function$;

-- Statement-level dispatcher: TG_ARGV[0] = mode, TG_ARGV[1] = key column.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_source_dirty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_mode text := TG_ARGV[0];
  v_col text := TG_ARGV[1];
  v_ids uuid[];
BEGIN
  IF v_mode = 'global' THEN
    PERFORM public.issue_4943_discover_enqueue_keys('global', NULL);
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    EXECUTE format('SELECT array_agg(DISTINCT n.%I) FROM issue_4943_new n WHERE n.%I IS NOT NULL', v_col, v_col) INTO v_ids;
  ELSIF TG_OP = 'DELETE' THEN
    EXECUTE format('SELECT array_agg(DISTINCT o.%I) FROM issue_4943_old o WHERE o.%I IS NOT NULL', v_col, v_col) INTO v_ids;
  ELSE
    EXECUTE format('SELECT array_agg(DISTINCT k) FROM (SELECT n.%I AS k FROM issue_4943_new n UNION SELECT o.%I FROM issue_4943_old o) x WHERE k IS NOT NULL',
      v_col, v_col) INTO v_ids;
  END IF;
  PERFORM public.issue_4943_discover_enqueue_keys(v_mode, v_ids);
  RETURN NULL;
END;
$function$;

-- place_pool is large and written in bulk by the place pipeline: a row-level
-- trigger that only looks at places that are a brand's venue or home place.
CREATE OR REPLACE FUNCTION public.issue_4943_discover_place_dirty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
BEGIN
  IF EXISTS (SELECT 1 FROM public.venue_listings v WHERE v.place_pool_id = v_id)
     OR EXISTS (SELECT 1 FROM public.brands b WHERE b.place_pool_id = v_id) THEN
    PERFORM public.issue_4943_discover_enqueue_keys('place', ARRAY[v_id]);
  END IF;
  RETURN NULL;
END;
$function$;

-- ── Attach ───────────────────────────────────────────────────────────────────

DO $attach$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('admin_internal_accounts', 'account', 'user_id'),
    ('admin_internal_brands', 'brand', 'brand_id'),
    ('brand_currency_reconciliations', 'brand', 'brand_id'),
    ('brand_discount_targets', 'discount', 'discount_id'),
    ('brand_discounts', 'brand', 'brand_id'),
    ('brand_hours', 'brand', 'brand_id'),
    ('brands', 'brand', 'id'),
    ('country_vat_config', 'global', 'id'),
    ('creator_accounts', 'account', 'id'),
    ('discount_uses', 'brand', 'brand_id'),
    ('event_private_media_transition_jobs', 'event', 'event_id'),
    ('experience_stops', 'event', 'event_id'),
    ('feature_flags', 'global', 'id'),
    ('menus', 'brand', 'brand_id'),
    ('order_line_items', 'ticket_type', 'ticket_type_id'),
    ('orders', 'event', 'event_id'),
    ('platform_pricing_config', 'global', 'id'),
    ('profiles', 'account', 'id'),
    ('program_brand_rollouts', 'brand', 'brand_id'),
    ('stay_fee_versions', 'brand', 'brand_id'),
    ('stay_inventory_commitments', 'offering', 'offering_id'),
    ('stay_inventory_hold_slices', 'offering', 'offering_id'),
    ('stay_inventory_holds', 'hold', 'id'),
    ('stay_offering_media', 'brand', 'brand_id'),
    ('stay_offerings', 'brand', 'brand_id'),
    ('stay_place_schedule_rules', 'brand', 'brand_id'),
    ('stay_place_windows', 'brand', 'brand_id'),
    ('stay_policy_versions', 'brand', 'brand_id'),
    ('stay_price_versions', 'brand', 'brand_id'),
    ('stay_room_nights', 'brand', 'brand_id'),
    ('stay_settings', 'brand', 'brand_id'),
    ('stripe_connect_accounts', 'brand', 'brand_id'),
    ('supported_brand_currencies', 'global', 'code'),
    ('ticket_checkout_session_event_dates', 'session', 'checkout_session_id'),
    ('ticket_checkout_session_items', 'session', 'checkout_session_id'),
    ('ticket_checkout_sessions', 'event', 'event_id'),
    ('ticket_event_dates', 'event_date', 'event_date_id'),
    ('tickets', 'event', 'event_id'),
    ('trip_pricing_tiers', 'event', 'event_id'),
    ('venue_availability_config', 'brand', 'brand_id'),
    ('venue_booking_settings', 'brand', 'brand_id'),
    ('venue_capacity_overrides', 'brand', 'brand_id'),
    ('venue_features', 'brand', 'brand_id'),
    ('venue_listings', 'brand', 'brand_id'),
    ('venue_membership_plans', 'brand', 'brand_id'),
    ('venue_membership_subscriptions', 'brand', 'brand_id'),
    ('venue_offer_price_options', 'brand', 'brand_id'),
    ('venue_offer_spaces', 'brand', 'brand_id'),
    ('venue_ordering_settings', 'brand', 'brand_id'),
    ('venue_reservation_settings', 'brand', 'brand_id'),
    ('venue_spaces', 'brand', 'brand_id'),
    ('venue_special_hours', 'brand', 'brand_id')
  ) AS t(tbl, mode, col)
  LOOP
    IF to_regclass('public.' || r.tbl) IS NULL THEN
      RAISE NOTICE '#4943: % does not exist here; no Discover trigger', r.tbl;
      CONTINUE;
    END IF;
    EXECUTE format('CREATE TRIGGER issue_4943_discover_src_ins AFTER INSERT ON public.%I
      REFERENCING NEW TABLE AS issue_4943_new FOR EACH STATEMENT
      EXECUTE FUNCTION public.issue_4943_discover_source_dirty(%L, %L)', r.tbl, r.mode, r.col);
    EXECUTE format('CREATE TRIGGER issue_4943_discover_src_upd AFTER UPDATE ON public.%I
      REFERENCING OLD TABLE AS issue_4943_old NEW TABLE AS issue_4943_new FOR EACH STATEMENT
      EXECUTE FUNCTION public.issue_4943_discover_source_dirty(%L, %L)', r.tbl, r.mode, r.col);
    EXECUTE format('CREATE TRIGGER issue_4943_discover_src_del AFTER DELETE ON public.%I
      REFERENCING OLD TABLE AS issue_4943_old FOR EACH STATEMENT
      EXECUTE FUNCTION public.issue_4943_discover_source_dirty(%L, %L)', r.tbl, r.mode, r.col);
  END LOOP;
END
$attach$;

CREATE TRIGGER issue_4943_discover_place_dirty
AFTER INSERT OR UPDATE OR DELETE ON public.place_pool
FOR EACH ROW EXECUTE FUNCTION public.issue_4943_discover_place_dirty();

-- ── Time boundaries ──────────────────────────────────────────────────────────

-- The first moment after now() at which the snapshot built for this city now
-- could change without any write: a ticket sale window, a discount window, a
-- checkout hold or stay hold expiring, a card sale price ending, a trip booking
-- deadline, or local midnight (in the supply time zone, else UTC).
CREATE OR REPLACE FUNCTION public.issue_4943_discover_next_boundary(p_payload jsonb, p_country text)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH ev AS (
    SELECT (e->>'id')::uuid AS id, (e #>> '{brand,id}')::uuid AS brand_id
    FROM jsonb_array_elements(COALESCE(p_payload->'events', '[]'::jsonb)) e
  ), tz AS (
    SELECT COALESCE(p_payload #>> '{context,supplyTz}', 'UTC') AS name
  ), moments AS (
    SELECT t.sale_start_at AS m FROM public.ticket_types t JOIN ev ON ev.id = t.event_id
    UNION ALL SELECT t.sale_end_at FROM public.ticket_types t JOIN ev ON ev.id = t.event_id
    UNION ALL SELECT d.starts_at FROM public.brand_discounts d WHERE d.brand_id IN (SELECT brand_id FROM ev)
    UNION ALL SELECT d.ends_at FROM public.brand_discounts d WHERE d.brand_id IN (SELECT brand_id FROM ev)
    UNION ALL SELECT s.expires_at FROM public.ticket_checkout_sessions s
      WHERE s.event_id IN (SELECT id FROM ev) AND s.order_id IS NULL AND s.revoked_at IS NULL
    UNION ALL SELECT (x->>6)::timestamptz FROM jsonb_array_elements(COALESCE(p_payload->'events', '[]'::jsonb)) e,
      jsonb_array_elements(e->'dates') x WHERE x->>6 IS NOT NULL
    UNION ALL SELECT e.booking_deadline FROM public.events e
      WHERE e.event_type = 'trip' AND e.deleted_at IS NULL AND e.booking_deadline IS NOT NULL
    UNION ALL SELECT h.expires_at FROM public.stay_inventory_holds h
    UNION ALL SELECT ((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE tz.name) + interval '1 day') AT TIME ZONE tz.name) FROM tz
  )
  SELECT pg_catalog.min(m) FROM moments WHERE m > pg_catalog.now();
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_build_discover_anchor(p_anchor_key text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_anchor public.serving_discover_anchors%ROWTYPE;
  v_payload jsonb;
  v_valid timestamptz;
BEGIN
  SELECT * INTO v_anchor FROM public.serving_discover_anchors WHERE anchor_key = p_anchor_key;
  IF NOT FOUND THEN RETURN false; END IF;
  v_payload := public.issue_4943_discover_payload(v_anchor.city_name, v_anchor.country_code, v_anchor.lat, v_anchor.lng);
  v_valid := LEAST(pg_catalog.now() + interval '10 minutes',
    COALESCE(public.issue_4943_discover_next_boundary(v_payload, v_anchor.country_code), 'infinity'::timestamptz));
  INSERT INTO public.serving_discover_snapshots AS s (anchor_key, version, payload, built_at, valid_until)
  VALUES (p_anchor_key, pg_catalog.nextval('public.serving_version_seq'), v_payload, pg_catalog.now(), v_valid)
  ON CONFLICT (anchor_key) DO UPDATE SET
    version = CASE WHEN s.payload IS DISTINCT FROM EXCLUDED.payload THEN EXCLUDED.version ELSE s.version END,
    payload = EXCLUDED.payload,
    built_at = EXCLUDED.built_at,
    valid_until = EXCLUDED.valid_until;
  INSERT INTO public.serving_changes (tag) VALUES ('discover:' || p_anchor_key);
  RETURN true;
END;
$function$;

-- Refresh rule: an expired snapshot (a time boundary passed) or one older than
-- 9 minutes (the 10-minute safety net). Rebuilding before a time boundary would
-- only repeat the same boundary, so that is never done.
CREATE OR REPLACE FUNCTION public.issue_4943_build_discover(p_budget interval DEFAULT interval '20 seconds')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_started timestamptz := pg_catalog.clock_timestamp();
  v_key text;
  v_max_id bigint;
  v_built integer := 0;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(4943002) THEN
    RETURN jsonb_build_object('skipped', 'locked');
  END IF;
  DELETE FROM public.serving_discover_anchors a
  WHERE a.last_requested_at < pg_catalog.now() - interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM public.serving_discover_snapshots s
                    WHERE s.anchor_key = a.anchor_key AND s.valid_until > pg_catalog.now());
  INSERT INTO public.serving_discover_queue (anchor_key)
  SELECT s.anchor_key FROM public.serving_discover_snapshots s
  JOIN public.serving_discover_anchors a ON a.anchor_key = s.anchor_key
  WHERE (s.valid_until <= pg_catalog.now() OR s.built_at < pg_catalog.now() - interval '9 minutes')
    AND a.last_requested_at > pg_catalog.now() - interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue q WHERE q.anchor_key = s.anchor_key);
  SELECT pg_catalog.max(id) INTO v_max_id FROM public.serving_discover_queue;
  FOR v_key IN
    SELECT q.anchor_key FROM public.serving_discover_queue q
    WHERE q.id <= v_max_id
    GROUP BY q.anchor_key ORDER BY pg_catalog.min(q.id)
  LOOP
    EXIT WHEN v_built > 0 AND pg_catalog.clock_timestamp() - v_started > COALESCE(p_budget, interval '20 seconds');
    PERFORM public.issue_4943_build_discover_anchor(v_key);
    DELETE FROM public.serving_discover_queue q WHERE q.anchor_key = v_key AND q.id <= v_max_id;
    v_built := v_built + 1;
  END LOOP;
  RETURN jsonb_build_object('built', v_built,
    'queued_after', (SELECT pg_catalog.count(*) FROM public.serving_discover_queue));
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_discover_enqueue_all() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_enqueue_brands(uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_enqueue_keys(text, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_source_dirty() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_place_dirty() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_next_boundary(jsonb, text) FROM PUBLIC, anon, authenticated;

COMMIT;
