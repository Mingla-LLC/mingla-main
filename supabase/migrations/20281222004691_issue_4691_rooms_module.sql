-- #4691 — the Rooms module, database wave.
--
-- A hotel is an ordinary venue in the venue-features system (#4490) whose
-- category is `stay`. `stays` stays managed by the category. This migration:
--
-- 1. Adds the feature `room_service` ("Guests order to their room by QR"),
--    parents `stays` and `menu`, to every list of feature keys, and gives the
--    `stay` preset its starting features: stays, menu, room_service,
--    kitchen_screens, till. Menu's backfill default stays OFF for a Stay with
--    no menu (the preset now lists Menu, the default must not follow it).
-- 2. Guest ordering opens for rooms: the legacy switch
--    `venue_ordering_settings.ordering_enabled` becomes
--    `table_ordering OR room_service`. The first time Room service is written,
--    Table ordering's derived value is frozen as a stored row, so the legacy
--    column stops being Table ordering's source. The reverse mirror (a direct
--    write of the column, e.g. the Orders switch) moves both features. The
--    spot kind decides which feature serves a guest order: a hotel's own room
--    spot needs Room service, anything else Table ordering
--    (issue_4691_guest_ordering_serves; pg_public_venue_ordering_state and
--    venue-order-create).
-- 3. Room QR spots serve their own hotel: an auto-provisioned room spot is
--    created ACTIVE when its venue has Room service on, and switching Room
--    service on / off activates / deactivates the venue's self-serving room
--    spots (a trigger on venue_features, so every writer of the stored row is
--    covered). Spots re-pointed at another venue's kitchen are left alone.
--    A room back in service gets its own spot back while Room service is on.
-- 4. Front desk: `stay_room_occupancies` (one row per room of a room line,
--    created lazily) and two signed-in RPCs, `issue_4691_front_desk_day` and
--    `issue_4691_front_desk_action` (assign a room, check in, undo check-in,
--    check out, no-show). An early check-out or a no-show releases the
--    room's nights from today; free rooms carry the night they are next taken.
--
-- Static SQL. Conflicts raise PT409. Seth applies before merge.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. The `room_service` feature key, in every list.
-- ---------------------------------------------------------------------------
ALTER TABLE public.venue_features DROP CONSTRAINT venue_features_feature_key_check;
ALTER TABLE public.venue_features ADD CONSTRAINT venue_features_feature_key_check CHECK (feature_key IN (
  'entry', 'group_packages', 'private_hire', 'by_the_hour',
  'table_reservations', 'floor_plan', 'pick_a_table', 'menu',
  'table_ordering', 'min_spend_tables', 'guest_list', 'memberships',
  'stays', 'events_here', 'waitlist', 'till', 'kitchen_screens',
  'room_service'
));

-- Feature order puts every parent (stays, menu) before room_service.
CREATE OR REPLACE FUNCTION public.issue_4490_feature_keys()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT ARRAY[
    'entry', 'group_packages', 'private_hire', 'by_the_hour',
    'table_reservations', 'floor_plan', 'pick_a_table', 'menu',
    'table_ordering', 'min_spend_tables', 'guest_list', 'memberships',
    'stays', 'events_here', 'waitlist', 'till', 'kitchen_screens',
    'room_service'
  ]::text[];
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_feature_parents(p_key text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE p_key
    WHEN 'table_ordering' THEN ARRAY['menu']::text[]
    WHEN 'pick_a_table' THEN ARRAY['floor_plan']::text[]
    WHEN 'floor_plan' THEN ARRAY['table_reservations']::text[]
    WHEN 'min_spend_tables' THEN ARRAY['table_reservations']::text[]
    WHEN 'kitchen_screens' THEN ARRAY['menu']::text[]
    WHEN 'room_service' THEN ARRAY['stays', 'menu']::text[]
    ELSE '{}'::text[]
  END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4490_built_features()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT ARRAY['table_reservations', 'waitlist', 'menu', 'table_ordering', 'events_here', 'stays', 'entry',
               'group_packages', 'private_hire', 'floor_plan', 'pick_a_table', 'min_spend_tables',
               'by_the_hour', 'memberships', 'guest_list', 'till', 'kitchen_screens', 'room_service']::text[];
$function$;

-- Starting presets only (applied when a host picks a type). A hotel starts
-- with its rooms, a menu, room service by QR, kitchen screens and the Till.
CREATE OR REPLACE FUNCTION public.issue_4490_feature_preset(p_category text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE p_category
    WHEN 'restaurant' THEN ARRAY['table_reservations', 'waitlist', 'menu', 'table_ordering', 'till', 'kitchen_screens']
    WHEN 'play' THEN ARRAY['entry', 'group_packages', 'private_hire', 'menu', 'table_ordering', 'events_here']
    WHEN 'creative_and_arts' THEN ARRAY['entry', 'by_the_hour', 'private_hire', 'memberships', 'events_here']
    WHEN 'stay' THEN ARRAY['stays', 'menu', 'room_service', 'kitchen_screens', 'till']
    WHEN 'bar_lounge' THEN ARRAY['table_reservations', 'min_spend_tables', 'private_hire', 'menu', 'table_ordering', 'events_here', 'till']
    WHEN 'club' THEN ARRAY['entry', 'table_reservations', 'min_spend_tables', 'menu', 'table_ordering', 'events_here', 'till']
    WHEN 'cafe' THEN ARRAY['entry', 'by_the_hour', 'menu', 'table_ordering', 'events_here', 'till', 'kitchen_screens']
    WHEN 'event_space' THEN ARRAY['private_hire', 'events_here']
    WHEN 'coworking' THEN ARRAY['entry', 'by_the_hour', 'private_hire', 'memberships']
    ELSE NULL
  END::text[];
$function$;

-- Feature rows. Unchanged except Menu's backfill default: a Stay with no menu
-- and no stored Menu row reads Menu off even though the stay preset now lists
-- Menu (existing hotels do not silently gain Menu). room_service has no
-- backfill: it is on only when a stored row says so.
CREATE OR REPLACE FUNCTION public.issue_4490_venue_feature_rows(p_venue_id uuid)
RETURNS TABLE(feature_key text, enabled boolean, space_ids uuid[], settings jsonb, version bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT
    key,
    COALESCE(feature.enabled, CASE key
      WHEN 'table_reservations' THEN COALESCE(reservation.reservations_enabled, false)
      WHEN 'waitlist' THEN COALESCE(reservation.reservations_enabled, false)
      -- #4490 fix round 1: Menu reads as on (no row yet) only for a type that
      -- starts with Menu, or a venue that already has a menu. #4691: the stay
      -- preset's Menu is a starting switch only, never a backfill default.
      WHEN 'menu' THEN
        (venue.venue_category <> 'stay'
         AND 'menu' = ANY(COALESCE(public.issue_4490_feature_preset(venue.venue_category), '{}'::text[])))
        OR EXISTS (SELECT 1 FROM public.menus m WHERE m.venue_id = venue.id)
      WHEN 'table_ordering' THEN COALESCE(ordering.ordering_enabled, false)
      WHEN 'stays' THEN venue.venue_category = 'stay'
      ELSE false
    END),
    feature.space_ids,
    COALESCE(feature.settings, '{}'::jsonb),
    COALESCE(feature.version, 0)
  FROM public.venue_listings venue
  CROSS JOIN LATERAL unnest(public.issue_4490_feature_keys()) WITH ORDINALITY AS keys(key, ord)
  LEFT JOIN public.venue_features feature
    ON feature.venue_id = venue.id AND feature.feature_key = keys.key
  LEFT JOIN public.venue_reservation_settings reservation ON reservation.venue_id = venue.id
  LEFT JOIN public.venue_ordering_settings ordering ON ordering.venue_id = venue.id
  WHERE venue.id = p_venue_id
  ORDER BY keys.ord;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The legacy ordering switch is Table ordering OR Room service.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4490_write_legacy_switch(
  p_venue_id uuid,
  p_key text,
  p_enabled boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_venue public.venue_listings%ROWTYPE;
  v_table_on boolean;
  v_room_on boolean;
  v_ordering boolean;
BEGIN
  IF p_key NOT IN ('table_reservations', 'table_ordering', 'room_service') THEN
    RETURN;
  END IF;
  SELECT * INTO v_venue FROM public.venue_listings WHERE id = p_venue_id;

  -- #4691: before Room service moves the ordering switch, Table ordering's
  -- value (derived from that same switch while it has no stored row) is
  -- frozen as a stored row, so Room service never reads as Table ordering.
  IF p_key = 'room_service' AND NOT EXISTS (
    SELECT 1 FROM public.venue_features
    WHERE venue_id = p_venue_id AND feature_key = 'table_ordering'
  ) THEN
    PERFORM public.issue_4490_write_feature_row(
      p_venue_id, 'table_ordering',
      COALESCE((SELECT s.ordering_enabled FROM public.venue_ordering_settings s
                WHERE s.venue_id = p_venue_id), false),
      NULL, NULL, true
    );
  END IF;

  PERFORM pg_catalog.set_config('mingla.issue_4490_mirror', 'on', true);
  IF p_key = 'table_reservations' THEN
    UPDATE public.venue_reservation_settings
       SET reservations_enabled = p_enabled
     WHERE venue_id = p_venue_id AND reservations_enabled IS DISTINCT FROM p_enabled;
    IF NOT FOUND AND NOT EXISTS (
      SELECT 1 FROM public.venue_reservation_settings WHERE venue_id = p_venue_id
    ) THEN
      INSERT INTO public.venue_reservation_settings (venue_id, brand_id, place_pool_id, reservations_enabled)
      VALUES (p_venue_id, v_venue.brand_id, v_venue.place_pool_id, p_enabled);
    END IF;
  ELSE
    v_table_on := CASE WHEN p_key = 'table_ordering' THEN p_enabled ELSE COALESCE((
      SELECT f.enabled FROM public.venue_features f
      WHERE f.venue_id = p_venue_id AND f.feature_key = 'table_ordering'), false) END;
    v_room_on := CASE WHEN p_key = 'room_service' THEN p_enabled ELSE COALESCE((
      SELECT f.enabled FROM public.venue_features f
      WHERE f.venue_id = p_venue_id AND f.feature_key = 'room_service'), false) END;
    v_ordering := v_table_on OR v_room_on;
    UPDATE public.venue_ordering_settings
       SET ordering_enabled = v_ordering
     WHERE venue_id = p_venue_id AND ordering_enabled IS DISTINCT FROM v_ordering;
    IF NOT FOUND AND NOT EXISTS (
      SELECT 1 FROM public.venue_ordering_settings WHERE venue_id = p_venue_id
    ) THEN
      INSERT INTO public.venue_ordering_settings (venue_id, brand_id, ordering_enabled)
      VALUES (p_venue_id, v_venue.brand_id, v_ordering);
    END IF;
  END IF;
  PERFORM pg_catalog.set_config('mingla.issue_4490_mirror', '', true);
END;
$function$;

-- Reverse mirror, kept consistent with the combined rule above
-- (ordering_enabled = table_ordering OR room_service). A writer that moves
-- the legacy switch directly (the Orders switch in venue-order-staff, an old
-- Host build) moves the features too:
--   off: Table ordering and Room service both go off, with their dependents.
--   on:  restores whichever of the two went off most recently (the stored
--        rows written off together by the last "off" share one updated_at),
--        so a hotel with only Room service gets Room service back, not Table
--        ordering. With no stored row of either, Table ordering reads the
--        legacy column itself (issue_4490_venue_feature_rows), as before.
-- Restored features turn on their missing parents. Reservations are
-- unchanged from 20281203004490.
CREATE OR REPLACE FUNCTION public.issue_4490_mirror_legacy_switch()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_keys text[];
  v_key text;
  v_enabled boolean;
  v_old boolean;
  v_other text;
  v_last timestamptz;
BEGIN
  IF COALESCE(pg_catalog.current_setting('mingla.issue_4490_mirror', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'venue_reservation_settings' THEN
    v_enabled := NEW.reservations_enabled;
    v_old := CASE WHEN TG_OP = 'UPDATE' THEN OLD.reservations_enabled END;
  ELSE
    v_enabled := NEW.ordering_enabled;
    v_old := CASE WHEN TG_OP = 'UPDATE' THEN OLD.ordering_enabled END;
  END IF;
  IF TG_OP = 'UPDATE' AND v_old IS NOT DISTINCT FROM v_enabled THEN
    RETURN NULL;
  END IF;

  IF TG_TABLE_NAME = 'venue_reservation_settings' THEN
    v_keys := ARRAY['table_reservations'];
  ELSIF NOT v_enabled THEN
    v_keys := ARRAY['table_ordering', 'room_service'];
  ELSIF EXISTS (
    SELECT 1 FROM public.venue_features f
    WHERE f.venue_id = NEW.venue_id
      AND f.feature_key IN ('table_ordering', 'room_service')
      AND f.enabled
  ) THEN
    -- Already open through a feature: nothing to restore.
    v_keys := '{}'::text[];
  ELSE
    SELECT max(f.updated_at) INTO v_last
    FROM public.venue_features f
    WHERE f.venue_id = NEW.venue_id
      AND f.feature_key IN ('table_ordering', 'room_service');
    IF v_last IS NULL THEN
      v_keys := ARRAY['table_ordering'];
    ELSE
      SELECT COALESCE(array_agg(f.feature_key ORDER BY f.feature_key DESC), '{}'::text[])
        INTO v_keys
      FROM public.venue_features f
      WHERE f.venue_id = NEW.venue_id
        AND f.feature_key IN ('table_ordering', 'room_service')
        AND f.updated_at = v_last;
    END IF;
  END IF;

  FOREACH v_key IN ARRAY v_keys LOOP
    -- A venue with no stored row reads the legacy column itself
    -- (issue_4490_venue_feature_rows), so only a stored row needs moving.
    IF EXISTS (
      SELECT 1 FROM public.venue_features
      WHERE venue_id = NEW.venue_id AND feature_key = v_key AND enabled IS DISTINCT FROM v_enabled
    ) THEN
      PERFORM public.issue_4490_write_feature_row(NEW.venue_id, v_key, v_enabled, NULL, NULL, true);
    END IF;
    IF v_enabled THEN
      FOREACH v_other IN ARRAY public.issue_4490_feature_ancestors(v_key) LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.issue_4490_venue_feature_rows(NEW.venue_id) r
          WHERE r.feature_key = v_other AND r.enabled
        ) THEN
          PERFORM public.issue_4490_write_feature_row(NEW.venue_id, v_other, true, NULL, NULL, true);
        END IF;
      END LOOP;
    ELSE
      FOREACH v_other IN ARRAY public.issue_4490_feature_dependents(v_key) LOOP
        IF EXISTS (
          SELECT 1 FROM public.venue_features
          WHERE venue_id = NEW.venue_id AND feature_key = v_other AND enabled
        ) THEN
          PERFORM public.issue_4490_write_feature_row(NEW.venue_id, v_other, false, NULL, NULL, true);
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 1b. Switching: Room service needs a Stay (never cascaded on) and a verified
--     venue (same #1791 gate as Table ordering). Otherwise the cumulative
--     body of 20281203224490 + the two 20281203304490 patches.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4490_set_venue_feature(p_venue_id uuid, p_key text, p_enabled boolean, p_space_ids uuid[], p_settings jsonb, p_expected_version bigint, p_idempotency_key text, p_cascade boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_venue public.venue_listings%ROWTYPE;
  v_hash text;
  v_replay jsonb;
  v_current record;
  v_missing text[];
  v_dependents text[];
  v_changed text[] := '{}'::text[];
  v_other text;
  v_result jsonb;
  v_share_tables integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_key IS NULL OR NOT (p_key = ANY(public.issue_4490_feature_keys())) THEN
    RAISE EXCEPTION 'invalid_feature_key' USING ERRCODE = '22023';
  END IF;
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'enabled_required' USING ERRCODE = '22023';
  END IF;
  IF p_settings IS NOT NULL AND jsonb_typeof(p_settings) <> 'object' THEN
    RAISE EXCEPTION 'feature_settings_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_venue FROM public.venue_listings WHERE id = p_venue_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'venue_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF public.biz_brand_effective_rank_for_caller(v_venue.brand_id) < public.biz_role_rank('brand_admin') THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  v_hash := encode(pg_catalog.sha256(convert_to(jsonb_build_object(
    'venue', p_venue_id, 'key', p_key, 'enabled', p_enabled, 'space_ids', to_jsonb(p_space_ids),
    'settings', p_settings, 'expected_version', p_expected_version, 'cascade', COALESCE(p_cascade, false)
  )::text, 'UTF8')), 'hex');
  v_replay := public.issue_4490_receipt_lookup('set_venue_feature:' || p_venue_id::text, p_idempotency_key, v_hash);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  IF p_key = 'stays' THEN
    RAISE EXCEPTION 'feature_managed:stays' USING ERRCODE = 'P0001';
  END IF;
  IF p_enabled AND NOT (p_key = ANY(public.issue_4490_built_features())) THEN
    RAISE EXCEPTION 'feature_not_available:%', p_key USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('issue_4490_features:' || p_venue_id::text, 4490));
  PERFORM 1 FROM public.venue_features WHERE venue_id = p_venue_id FOR UPDATE;

  SELECT * INTO v_current FROM public.issue_4490_venue_feature_rows(p_venue_id) r WHERE r.feature_key = p_key;
  IF p_expected_version IS NOT NULL AND p_expected_version <> v_current.version THEN
    RAISE EXCEPTION 'stale_write' USING ERRCODE = 'PT409';
  END IF;

  IF p_key = 'min_spend_tables' AND NOT p_enabled THEN
    SELECT count(*)::integer INTO v_share_tables
    FROM public.venue_tables t
    WHERE t.venue_id = p_venue_id AND t.deleted_at IS NULL
      AND t.deposit_mode = 'min_spend_share';
    IF v_share_tables > 0 THEN
      RAISE EXCEPTION 'table_deposit_uses_min_spend:%', v_share_tables USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_enabled THEN
    SELECT COALESCE(array_agg(parent ORDER BY ord), '{}'::text[]) INTO v_missing
    FROM unnest(public.issue_4490_feature_ancestors(p_key)) WITH ORDINALITY AS a(parent, ord)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.issue_4490_venue_feature_rows(p_venue_id) r
      WHERE r.feature_key = a.parent AND r.enabled
    );
    -- #4691: Stays follows the venue category; a cascade never switches it on.
    IF cardinality(v_missing) > 0
       AND (NOT COALESCE(p_cascade, false) OR 'stays' = ANY(v_missing)) THEN
      RAISE EXCEPTION 'feature_requires:%', array_to_string(v_missing, ',') USING ERRCODE = 'P0001';
    END IF;
    FOREACH v_other IN ARRAY v_missing || ARRAY[p_key] LOOP
      IF NOT (v_other = ANY(public.issue_4490_built_features())) THEN
        RAISE EXCEPTION 'feature_not_available:%', v_other USING ERRCODE = 'P0001';
      END IF;
      -- (#4490 fix round 1: no space yet is not a refusal; see `needs`.)
      IF v_other IN ('table_ordering', 'room_service') AND COALESCE(v_venue.claim_status, '') <> 'verified' THEN
        RAISE EXCEPTION 'venue_not_orderable' USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
    FOREACH v_other IN ARRAY v_missing LOOP
      PERFORM public.issue_4490_write_feature_row(p_venue_id, v_other, true, NULL, NULL, true);
      PERFORM public.issue_4490_write_legacy_switch(p_venue_id, v_other, true);
      v_changed := v_changed || v_other;
    END LOOP;
  ELSE
    SELECT COALESCE(array_agg(child ORDER BY ord), '{}'::text[]) INTO v_dependents
    FROM unnest(public.issue_4490_feature_dependents(p_key)) WITH ORDINALITY AS d(child, ord)
    WHERE EXISTS (
      SELECT 1 FROM public.issue_4490_venue_feature_rows(p_venue_id) r
      WHERE r.feature_key = d.child AND r.enabled
    );
    IF cardinality(v_dependents) > 0 AND NOT COALESCE(p_cascade, false) THEN
      RAISE EXCEPTION 'feature_has_dependents:%', array_to_string(v_dependents, ',') USING ERRCODE = 'P0001';
    END IF;
    FOREACH v_other IN ARRAY v_dependents LOOP
      PERFORM public.issue_4490_write_feature_row(p_venue_id, v_other, false, NULL, NULL, true);
      PERFORM public.issue_4490_write_legacy_switch(p_venue_id, v_other, false);
      v_changed := v_changed || v_other;
    END LOOP;
  END IF;

  PERFORM public.issue_4490_write_feature_row(p_venue_id, p_key, p_enabled, p_space_ids, p_settings, false);
  PERFORM public.issue_4490_write_legacy_switch(p_venue_id, p_key, p_enabled);
  IF v_current.enabled IS DISTINCT FROM p_enabled THEN
    v_changed := v_changed || p_key;
  END IF;

  v_result := jsonb_build_object(
    'changed_keys', to_jsonb(v_changed),
    'needs', CASE WHEN p_enabled THEN to_jsonb(public.issue_4490_feature_needs(p_venue_id, p_key)) ELSE '[]'::jsonb END,
    'features', public.issue_4490_get_venue_features(p_venue_id)
  );
  PERFORM public.issue_4490_receipt_store('set_venue_feature:' || p_venue_id::text, p_idempotency_key, v_hash, v_result);
  RETURN v_result || jsonb_build_object('replayed', false);
END;
$function$;

-- Presets: Room service is held back on an unverified venue like Table
-- ordering. Otherwise as 20281203224490.
CREATE OR REPLACE FUNCTION public.issue_4490_apply_feature_preset(p_venue_id uuid, p_category text, p_idempotency_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_venue public.venue_listings%ROWTYPE;
  v_category text;
  v_preset text[];
  v_hash text;
  v_replay jsonb;
  v_key text;
  v_parent text;
  v_reason text;
  v_applied text[] := '{}'::text[];
  v_skipped jsonb := '[]'::jsonb;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_venue FROM public.venue_listings WHERE id = p_venue_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'venue_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF public.biz_brand_effective_rank_for_caller(v_venue.brand_id) < public.biz_role_rank('brand_admin') THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  v_category := COALESCE(NULLIF(btrim(p_category), ''), v_venue.venue_category);
  v_preset := public.issue_4490_feature_preset(v_category);
  IF v_preset IS NULL THEN
    RAISE EXCEPTION 'invalid_venue_category' USING ERRCODE = '22023';
  END IF;

  v_hash := encode(pg_catalog.sha256(convert_to(jsonb_build_object(
    'venue', p_venue_id, 'category', v_category)::text, 'UTF8')), 'hex');
  v_replay := public.issue_4490_receipt_lookup('apply_feature_preset:' || p_venue_id::text, p_idempotency_key, v_hash);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('issue_4490_features:' || p_venue_id::text, 4490));
  PERFORM 1 FROM public.venue_features WHERE venue_id = p_venue_id FOR UPDATE;

  FOREACH v_key IN ARRAY v_preset LOOP
    v_reason := NULL;
    IF EXISTS (
      SELECT 1 FROM public.issue_4490_venue_feature_rows(p_venue_id) r
      WHERE r.feature_key = v_key AND r.enabled
    ) THEN
      v_reason := 'already_on';
    ELSIF v_key = 'stays' THEN
      v_reason := 'managed_by_category';
    ELSIF NOT (v_key = ANY(public.issue_4490_built_features())) THEN
      v_reason := 'not_available_yet';
    ELSIF v_key IN ('table_ordering', 'room_service') AND COALESCE(v_venue.claim_status, '') <> 'verified' THEN
      v_reason := 'venue_not_orderable';
    ELSE
      FOREACH v_parent IN ARRAY public.issue_4490_feature_parents(v_key) LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.issue_4490_venue_feature_rows(p_venue_id) r
          WHERE r.feature_key = v_parent AND r.enabled
        ) THEN
          v_reason := 'requires:' || v_parent;
          EXIT;
        END IF;
      END LOOP;
    END IF;

    IF v_reason IS NULL THEN
      PERFORM public.issue_4490_write_feature_row(p_venue_id, v_key, true, NULL, NULL, true);
      PERFORM public.issue_4490_write_legacy_switch(p_venue_id, v_key, true);
      v_applied := v_applied || v_key;
    ELSE
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('key', v_key, 'reason', v_reason));
    END IF;
  END LOOP;

  v_result := jsonb_build_object(
    'category', v_category,
    'applied', to_jsonb(v_applied),
    'skipped', v_skipped,
    'needsSetup', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', k, 'needs', to_jsonb(public.issue_4490_feature_needs(p_venue_id, k))))
                            FROM unnest(v_applied) k WHERE cardinality(public.issue_4490_feature_needs(p_venue_id, k)) > 0), '[]'::jsonb),
    'features', public.issue_4490_get_venue_features(p_venue_id)
  );
  PERFORM public.issue_4490_receipt_store('apply_feature_preset:' || p_venue_id::text, p_idempotency_key, v_hash, v_result);
  RETURN v_result || jsonb_build_object('replayed', false);
END;
$function$;

-- Starting features: Room service is held back on an unverified venue, and a
-- Stay's own rooms and places do not count as "already selling" (they belong
-- to `stays`, which this call never switches off). Otherwise as 20281203224490.
CREATE OR REPLACE FUNCTION public.issue_4490_apply_starting_features(
  p_venue_id uuid,
  p_features text[],
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_venue public.venue_listings%ROWTYPE;
  v_chosen text[];
  v_hash text;
  v_replay jsonb;
  v_key text;
  v_parent text;
  v_reason text;
  v_on boolean;
  v_applied text[] := '{}'::text[];
  v_off text[] := '{}'::text[];
  v_skipped jsonb := '[]'::jsonb;
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_features IS NULL OR cardinality(p_features) > 30 THEN
    RAISE EXCEPTION 'starting_features_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_venue FROM public.venue_listings WHERE id = p_venue_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'venue_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF public.biz_brand_effective_rank_for_caller(v_venue.brand_id) < public.biz_role_rank('brand_admin') THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(array_agg(DISTINCT btrim(k)), '{}'::text[]) INTO v_chosen
  FROM unnest(p_features) k WHERE k IS NOT NULL AND btrim(k) <> '';

  v_hash := encode(pg_catalog.sha256(convert_to(jsonb_build_object(
    'venue', p_venue_id, 'features', to_jsonb(ARRAY(SELECT x FROM unnest(v_chosen) x ORDER BY x)))::text, 'UTF8')), 'hex');
  v_replay := public.issue_4490_receipt_lookup('apply_starting_features:' || p_venue_id::text, p_idempotency_key, v_hash);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('issue_4490_features:' || p_venue_id::text, 4490));
  PERFORM 1 FROM public.venue_features WHERE venue_id = p_venue_id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.stay_offerings o
    WHERE o.venue_id = p_venue_id AND o.status <> 'archived'
      AND o.kind NOT IN ('room', 'place')
  ) THEN
    RAISE EXCEPTION 'venue_already_selling' USING ERRCODE = 'PT409';
  END IF;

  -- Unknown keys are reported, never silently dropped.
  FOREACH v_key IN ARRAY v_chosen LOOP
    IF NOT (v_key = ANY(public.issue_4490_feature_keys())) THEN
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('key', v_key, 'reason', 'unknown_feature'));
    END IF;
  END LOOP;

  -- Feature order puts every parent before its children.
  FOREACH v_key IN ARRAY public.issue_4490_feature_keys() LOOP
    SELECT r.enabled INTO v_on FROM public.issue_4490_venue_feature_rows(p_venue_id) r WHERE r.feature_key = v_key;
    IF v_key = ANY(v_chosen) THEN
      v_reason := NULL;
      IF v_key = 'stays' THEN
        v_reason := CASE WHEN v_on THEN NULL ELSE 'managed_by_category' END;
      ELSIF NOT (v_key = ANY(public.issue_4490_built_features())) THEN
        v_reason := 'not_available_yet';
      ELSIF v_key IN ('table_ordering', 'room_service') AND COALESCE(v_venue.claim_status, '') <> 'verified' THEN
        v_reason := 'venue_not_orderable';
      ELSE
        FOREACH v_parent IN ARRAY public.issue_4490_feature_parents(v_key) LOOP
          IF NOT EXISTS (SELECT 1 FROM public.issue_4490_venue_feature_rows(p_venue_id) r
                         WHERE r.feature_key = v_parent AND r.enabled) THEN
            v_reason := 'requires:' || v_parent;
            EXIT;
          END IF;
        END LOOP;
      END IF;
      IF v_reason IS NOT NULL THEN
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('key', v_key, 'reason', v_reason));
      ELSIF v_key <> 'stays' THEN
        PERFORM public.issue_4490_write_feature_row(p_venue_id, v_key, true, NULL, NULL, true);
        PERFORM public.issue_4490_write_legacy_switch(p_venue_id, v_key, true);
        v_applied := v_applied || v_key;
      ELSE
        v_applied := v_applied || v_key;
      END IF;
    ELSIF v_on AND v_key <> 'stays' THEN
      -- On only by the backfill default (or a legacy switch): not chosen, so off.
      PERFORM public.issue_4490_write_feature_row(p_venue_id, v_key, false, NULL, NULL, true);
      PERFORM public.issue_4490_write_legacy_switch(p_venue_id, v_key, false);
      v_off := v_off || v_key;
    END IF;
  END LOOP;

  v_result := jsonb_build_object(
    'applied', to_jsonb(v_applied),
    'turnedOff', to_jsonb(v_off),
    'skipped', v_skipped,
    'needsSetup', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', k, 'needs', to_jsonb(public.issue_4490_feature_needs(p_venue_id, k)))
                                   ORDER BY array_position(public.issue_4490_feature_keys(), k))
                            FROM unnest(v_applied) k WHERE cardinality(public.issue_4490_feature_needs(p_venue_id, k)) > 0), '[]'::jsonb),
    'features', public.issue_4490_get_venue_features(p_venue_id)
  );
  PERFORM public.issue_4490_receipt_store('apply_starting_features:' || p_venue_id::text, p_idempotency_key, v_hash, v_result);
  RETURN v_result || jsonb_build_object('replayed', false);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Room QR spots serve their own hotel.
-- ---------------------------------------------------------------------------
-- A named room's spot is created serving its own venue (as before). It lands
-- ACTIVE when that venue has Room service on (its own kitchen takes the
-- order); otherwise INACTIVE, waiting for the operator to choose a kitchen.
CREATE OR REPLACE FUNCTION public.tg_issue_1789_provision_spot_for_unit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO public.qr_spots (
    brand_id, venue_id, kind, stay_unit_id, label,
    serving_venue_id, serving_menu_id, code, is_active, auto_provisioned, sort_order
  )
  VALUES (
    NEW.brand_id, NEW.venue_id, 'room_unit', NEW.id,
    left(btrim(NEW.name), 60),
    -- A Stay with Room service on serves its rooms from its own menu. Without
    -- it the spot is PROVISIONAL (D-3b): the operator re-points it at the
    -- kitchen that serves the room, and until then it stays INACTIVE with the
    -- "Choose which kitchen serves this room" to-do. It never prints a dead QR.
    NEW.venue_id, NULL,
    'pending0aa',
    public.issue_4490_venue_feature_on(NEW.venue_id, 'room_service'),
    true,
    0
  )
  ON CONFLICT (stay_unit_id) WHERE stay_unit_id IS NOT NULL DO NOTHING;
  RETURN NEW;
END;
$function$;

-- Every write of the stored room_service row (set, preset, starting
-- features, cascades, direct writers) moves the venue's own room spots: on
-- activates the auto-provisioned room spots that serve this venue and whose
-- room is active; off deactivates those same self-serving spots. A spot the
-- operator re-pointed at another venue's kitchen is never touched.
CREATE OR REPLACE FUNCTION public.issue_4691_room_service_spots()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.feature_key <> 'room_service' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.enabled IS NOT DISTINCT FROM NEW.enabled THEN
    RETURN NULL;
  END IF;
  IF NEW.enabled THEN
    UPDATE public.qr_spots spot
       SET is_active = true
      FROM public.stay_units unit_row
     WHERE unit_row.id = spot.stay_unit_id
       AND unit_row.status = 'active'
       AND spot.kind = 'room_unit'
       AND spot.auto_provisioned
       AND spot.venue_id = NEW.venue_id
       AND spot.serving_venue_id = NEW.venue_id
       AND NOT spot.is_active;
  ELSE
    UPDATE public.qr_spots spot
       SET is_active = false
     WHERE spot.kind = 'room_unit'
       AND spot.auto_provisioned
       AND spot.venue_id = NEW.venue_id
       AND spot.serving_venue_id = NEW.venue_id
       AND spot.is_active;
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS issue_4691_room_service_spots ON public.venue_features;
CREATE TRIGGER issue_4691_room_service_spots
  AFTER INSERT OR UPDATE OF enabled ON public.venue_features
  FOR EACH ROW
  WHEN (NEW.feature_key = 'room_service')
  EXECUTE FUNCTION public.issue_4691_room_service_spots();

-- A room back in service (status returns to 'active') gets its own QR spot
-- back when its hotel has Room service on: the auto-provisioned spot that
-- serves its own venue is reactivated (tg_issue_1789_sync_spot_from_unit
-- deactivated it when the room left service). A spot re-pointed at another
-- venue's kitchen is left for the operator, as when Room service switches.
CREATE OR REPLACE FUNCTION public.issue_4691_room_back_in_service()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.status = 'active'
     AND OLD.status IS DISTINCT FROM 'active'
     AND public.issue_4490_venue_feature_on(NEW.venue_id, 'room_service') THEN
    UPDATE public.qr_spots spot
       SET is_active = true
     WHERE spot.stay_unit_id = NEW.id
       AND spot.kind = 'room_unit'
       AND spot.auto_provisioned
       AND spot.venue_id = NEW.venue_id
       AND spot.serving_venue_id = NEW.venue_id
       AND NOT spot.is_active;
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS issue_4691_room_back_in_service ON public.stay_units;
CREATE TRIGGER issue_4691_room_back_in_service
  AFTER UPDATE OF status ON public.stay_units
  FOR EACH ROW
  WHEN (NEW.status = 'active' AND OLD.status IS DISTINCT FROM 'active')
  EXECUTE FUNCTION public.issue_4691_room_back_in_service();

-- ---------------------------------------------------------------------------
-- 3b. The spot kind decides which feature serves a guest order.
-- ---------------------------------------------------------------------------
-- The legacy switch is open when either feature is on, so it alone would let
-- Room service open table, zone and counter ordering for the whole hotel. A
-- room spot served by its own hotel needs Room service; every other request
-- (a table, zone or custom spot, counter pickup, no spot) needs Table
-- ordering. A room spot re-pointed at another venue's kitchen (D-3b) is that
-- kitchen's own ordering switch's call (checked by the caller, unchanged).
-- One home for the rule: pg_public_venue_ordering_state and the guest order
-- write path (venue-order-create, via the service role) both call it.
CREATE OR REPLACE FUNCTION public.issue_4691_guest_ordering_serves(
  p_serving_venue_id uuid,
  p_spot_kind text,
  p_spot_venue_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN p_spot_kind = 'room_unit' AND p_spot_venue_id IS DISTINCT FROM p_serving_venue_id THEN true
    WHEN p_spot_kind = 'room_unit' THEN public.issue_4490_venue_feature_on(p_serving_venue_id, 'room_service')
    ELSE public.issue_4490_venue_feature_on(p_serving_venue_id, 'table_ordering')
  END;
$function$;

-- The guest ordering page state. As 20281203264490 except: the spot arm also
-- reads the spot's kind and venue, and an open (or paused) venue reads `off`
-- for a request it does not serve (issue_4691_guest_ordering_serves). An
-- unknown code is judged as a request with no spot. Response shape unchanged.
CREATE OR REPLACE FUNCTION public.pg_public_venue_ordering_state(
  p_brand_slug text,
  p_venue_slug text,
  p_spot_code  text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_venue_id   uuid;
  v_brand_id   uuid;
  v_venue_name text;
  v_settings   public.venue_ordering_settings%ROWTYPE;
  v_state      text;
  v_spot_state text := 'none';
  v_spot       jsonb := NULL;
  v_label      text;
  v_kind       text;
  v_menu       uuid;
  v_spot_venue uuid;
BEGIN
  IF p_brand_slug IS NULL OR p_venue_slug IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('state', 'unavailable', 'spot_state', 'none');
  END IF;

  -- The SAME public gate `venue_public_view` and `public_menus_view` apply:
  -- verified claim, live brand. A venue that is not public here is not
  -- orderable anywhere, and says so in the same words.
  SELECT v.id, v.brand_id, v.name
    INTO v_venue_id, v_brand_id, v_venue_name
    FROM public.venue_listings v
    JOIN public.brands b
      ON b.id = v.brand_id
     AND b.deleted_at IS NULL
   WHERE b.slug = p_brand_slug
     AND v.slug = p_venue_slug
     AND v.claim_status = 'verified'
   LIMIT 1;

  IF v_venue_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('state', 'unavailable', 'spot_state', 'none');
  END IF;

  SELECT * INTO v_settings
    FROM public.venue_ordering_settings
   WHERE venue_id = v_venue_id;

  IF NOT FOUND OR v_settings.ordering_enabled IS NOT TRUE THEN
    v_state := 'off';
  ELSIF v_settings.paused_at IS NOT NULL THEN
    v_state := 'paused';
  ELSE
    v_state := 'on';
  END IF;

  -- The spot arm. Resolved even when the venue is paused or off, because
  -- "Table 12 — ordering is paused right now" is the honest state and
  -- "this code isn't active" would be a lie about a code that is.
  IF p_spot_code IS NOT NULL AND pg_catalog.btrim(p_spot_code) <> '' THEN
    SELECT s.label, s.kind, s.serving_menu_id, s.venue_id
      INTO v_label, v_kind, v_menu, v_spot_venue
      FROM public.qr_spots s
     WHERE s.code = pg_catalog.btrim(p_spot_code)
       AND s.is_active
       AND s.brand_id = v_brand_id
       -- D-3b: a room spot orders from its SERVING venue's kitchen, and the
       -- printed URL points at that venue's page. A code whose serving venue is
       -- not the page being read is not this page's code.
       AND s.serving_venue_id = v_venue_id
     LIMIT 1;
    -- FOUND, never `v_label IS NULL`: `qr_spots.label` is NULLABLE, so a real
    -- unlabelled spot would otherwise be reported to its own guest as a code
    -- that does not exist.
    IF NOT FOUND THEN
      v_spot_state := 'unknown';
      v_kind := NULL;
      v_spot_venue := NULL;
    ELSE
      v_spot_state := 'ok';
      v_spot := pg_catalog.jsonb_build_object(
        'label',           v_label,
        'kind',            v_kind,
        'serving_menu_id', v_menu
      );
    END IF;
  END IF;

  -- #4691: the spot kind decides which feature serves this request.
  IF v_state IN ('on', 'paused')
     AND NOT public.issue_4691_guest_ordering_serves(v_venue_id, v_kind, v_spot_venue) THEN
    v_state := 'off';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state',                  v_state,
    'venue_id',               v_venue_id,
    'venue_name',             v_venue_name,
    'spot_state',             v_spot_state,
    'spot',                   v_spot,
    -- D-9 / P-19 — the venue's own service charge. Returned so the guest can be
    -- TOLD about it before they commit to a cart; the MONEY still comes from
    -- venue-order-create, which is the only thing that may compute it (P-20).
    'service_charge_bps',     COALESCE(v_settings.service_charge_bps, 0),
    'service_charge_label',   COALESCE(v_settings.service_charge_label, 'Service charge'),
    -- D-2 / P-18 — tips. Where a service charge is set, the guest surface
    -- defaults the tip to NONE rather than stacking; the flag and the presets
    -- are what let it render that without guessing.
    'tips_enabled',           COALESCE(v_settings.tips_enabled, false),
    'tip_presets_bps',        v_settings.tip_presets_bps,
    -- D-3a — counter pickup: may a guest with no scanned spot order at all?
    'counter_pickup_enabled', COALESCE(v_settings.counter_pickup_enabled, false),
    -- #4490 07-D — may a scanned spot order to the table? Mode is derived from
    -- the two switches, never stored twice: table | counter | both.
    'table_service_enabled',  COALESCE(v_settings.table_service_enabled, true),
    'order_mode',             CASE
                                WHEN COALESCE(v_settings.table_service_enabled, true)
                                     AND COALESCE(v_settings.counter_pickup_enabled, false) THEN 'both'
                                WHEN COALESCE(v_settings.table_service_enabled, true) THEN 'table'
                                ELSE 'counter'
                              END,
    'prep_time_minutes',      v_settings.prep_time_minutes
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Front desk: who is arriving, in house and leaving, room by room.
-- ---------------------------------------------------------------------------
CREATE TABLE public.stay_room_occupancies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL
    REFERENCES public.stay_reservation_groups(id) ON DELETE RESTRICT,
  line_id uuid NOT NULL
    REFERENCES public.stay_reservation_lines(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 100),
  -- No venue_id column and no foreign key to venue_listings: #2099 seals the
  -- schema of every table that has one, and the venue is reachable through
  -- offering_id (stay_offerings.venue_id).
  brand_id uuid NOT NULL REFERENCES public.brands(id) ON DELETE RESTRICT,
  offering_id uuid NOT NULL
    REFERENCES public.stay_offerings(id) ON DELETE RESTRICT,
  unit_id uuid REFERENCES public.stay_units(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'expected'
    CHECK (status IN ('expected', 'in_house', 'checked_out', 'no_show')),
  checked_in_at timestamptz,
  checked_in_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  checked_out_at timestamptz,
  checked_out_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (line_id, ordinal),
  CONSTRAINT stay_room_occupancy_status_shape CHECK (
    (status IN ('expected', 'no_show') AND checked_in_at IS NULL AND checked_out_at IS NULL)
    OR (status = 'in_house' AND checked_in_at IS NOT NULL AND checked_out_at IS NULL)
    OR (status = 'checked_out' AND checked_in_at IS NOT NULL AND checked_out_at IS NOT NULL)
  )
);
CREATE INDEX stay_room_occupancies_unit_idx
  ON public.stay_room_occupancies (unit_id)
  WHERE unit_id IS NOT NULL;
CREATE INDEX stay_room_occupancies_offering_status_idx
  ON public.stay_room_occupancies (offering_id, status);
COMMENT ON TABLE public.stay_room_occupancies IS
  '#4691: front-desk state of one room of a confirmed Stay room line (line_id + ordinal 1..room_quantity): its room (unit) and expected / in_house / checked_out / no_show. Rows are created lazily by issue_4691_front_desk_action; RPC-only.';

ALTER TABLE public.stay_room_occupancies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stay_room_occupancies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.stay_room_occupancies FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.stay_room_occupancies TO service_role;

-- Who may run the front desk: check-in staff (venue.check_in or brand rank
-- scanner and up) or the Stay reservation managers.
CREATE OR REPLACE FUNCTION public.issue_4691_front_desk_allowed(p_venue_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.venue_listings venue
    WHERE venue.id = p_venue_id
      AND (
        public.issue_4490_can_check_in(venue.id, p_user_id)
        OR public.issue_4188_has_stay_permission(venue.id, venue.brand_id, p_user_id, 'respond')
      )
  );
$function$;

-- The room of each ordinal (1..room_quantity) of a room line. A stored
-- occupancy row decides. Otherwise, for a named room type, the line's
-- active commitments name the rooms: the guest's preferred room for that
-- allocation first, then the remaining rooms by first night, name and id.
-- An interchangeable room type has no room until the front desk gives one.
CREATE OR REPLACE FUNCTION public.issue_4691_line_units(p_line_id uuid)
RETURNS TABLE(line_ordinal integer, line_unit_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_line public.stay_reservation_lines%ROWTYPE;
  v_named boolean;
  v_pool uuid[] := '{}'::uuid[];
  v_units uuid[];
  v_stored boolean[];
  v_pref uuid;
  v_k integer;
  v_row record;
BEGIN
  SELECT * INTO v_line FROM public.stay_reservation_lines l WHERE l.id = p_line_id;
  IF NOT FOUND OR v_line.kind <> 'room' OR COALESCE(v_line.room_quantity, 0) < 1 THEN
    RETURN;
  END IF;
  SELECT o.unit_naming_mode = 'named' INTO v_named
  FROM public.stay_offerings o WHERE o.id = v_line.offering_id;

  v_units := array_fill(NULL::uuid, ARRAY[v_line.room_quantity]);
  v_stored := array_fill(false, ARRAY[v_line.room_quantity]);
  FOR v_row IN
    SELECT occ.ordinal, occ.unit_id
    FROM public.stay_room_occupancies occ
    WHERE occ.line_id = p_line_id AND occ.ordinal BETWEEN 1 AND v_line.room_quantity
  LOOP
    v_units[v_row.ordinal] := v_row.unit_id;
    v_stored[v_row.ordinal] := true;
  END LOOP;

  IF COALESCE(v_named, false) THEN
    SELECT COALESCE(array_agg(c.unit_id ORDER BY c.first_night, c.unit_name, c.unit_id), '{}'::uuid[])
      INTO v_pool
    FROM (
      SELECT commitment.exclusive_unit_id AS unit_id,
             min(commitment.room_date) AS first_night,
             min(unit_row.name) AS unit_name
      FROM public.stay_inventory_commitments commitment
      JOIN public.stay_units unit_row ON unit_row.id = commitment.exclusive_unit_id
      WHERE commitment.reservation_line_id = p_line_id
        AND commitment.resource_type = 'room_night'
        AND commitment.state = 'active'
        AND commitment.exclusive_unit_id IS NOT NULL
      GROUP BY commitment.exclusive_unit_id
    ) c
    WHERE NOT EXISTS (
      SELECT 1 FROM public.stay_room_occupancies occ
      WHERE occ.line_id = p_line_id AND occ.unit_id = c.unit_id
    );

    -- Preferred rooms first.
    FOR v_k IN 1..v_line.room_quantity LOOP
      IF NOT v_stored[v_k] THEN
        SELECT allocation.named_unit_preference INTO v_pref
        FROM public.stay_quote_allocations allocation
        WHERE allocation.quote_line_id = v_line.quote_line_id
          AND allocation.allocation_ordinal = v_k - 1;
        IF v_pref IS NOT NULL AND v_pref = ANY(v_pool) THEN
          v_units[v_k] := v_pref;
          v_pool := array_remove(v_pool, v_pref);
        END IF;
        v_pref := NULL;
      END IF;
    END LOOP;
    -- Then the rest, in order.
    FOR v_k IN 1..v_line.room_quantity LOOP
      IF NOT v_stored[v_k] AND v_units[v_k] IS NULL AND cardinality(v_pool) > 0 THEN
        v_units[v_k] := v_pool[1];
        v_pool := v_pool[2:];
      END IF;
    END LOOP;
  END IF;

  FOR v_k IN 1..v_line.room_quantity LOOP
    line_ordinal := v_k;
    line_unit_id := v_units[v_k];
    RETURN NEXT;
  END LOOP;
END;
$function$;

-- The day at the front desk. Guest rows are one per room (ordinal) of a
-- confirmed room line of a Stays reservation (not a venue offer):
--   arriving: still expected and the stay covers the night of p_local_date
--             (late arrivals stay listed until marked no-show);
--   inHouse:  checked in and the stay covers that night;
--   leaving:  checked in and the stay ends on or before p_local_date.
CREATE OR REPLACE FUNCTION public.issue_4691_front_desk_day(
  p_venue_id uuid,
  p_local_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_settings public.stay_settings%ROWTYPE;
  v_tz text;
  v_date date;
  v_arriving jsonb;
  v_in_house jsonb;
  v_leaving jsonb;
  v_occupied integer;
  v_taken uuid[];
  v_rooms integer;
  v_free_units jsonb;
  v_free_named integer;
  v_free integer;
BEGIN
  IF v_uid IS NULL
     OR p_venue_id IS NULL
     OR NOT public.issue_4691_front_desk_allowed(p_venue_id, v_uid) THEN
    RAISE EXCEPTION 'front_desk_forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_settings FROM public.stay_settings s WHERE s.venue_id = p_venue_id;
  v_tz := COALESCE(
    NULLIF(pg_catalog.btrim(v_settings.timezone), ''),
    public.issue_4490_venue_timezone(p_venue_id),
    'UTC'
  );
  v_date := COALESCE(p_local_date, (now() AT TIME ZONE v_tz)::date);

  WITH line_rows AS (
    SELECT
      line.id AS line_id,
      line.group_id,
      line.quote_line_id,
      line.offering_id,
      line.room_check_in,
      line.room_check_out,
      line.adults,
      line.children,
      grp.public_reference,
      grp.guest_snapshot,
      offering.name AS offering_name
    FROM public.stay_reservation_lines line
    JOIN public.stay_reservation_groups grp ON grp.id = line.group_id
    JOIN public.stay_offerings offering ON offering.id = line.offering_id
    WHERE grp.venue_id = p_venue_id
      AND grp.offer_kind IS NULL
      AND grp.state IN ('confirmed', 'partially_cancelled')
      AND line.kind = 'room'
      AND line.state = 'confirmed'
      AND (
        (line.room_check_in <= v_date AND line.room_check_out >= v_date)
        OR EXISTS (
          SELECT 1 FROM public.stay_room_occupancies occ
          WHERE occ.line_id = line.id AND occ.status = 'in_house'
        )
      )
  ), entries AS (
    SELECT
      lr.*,
      lu.line_ordinal AS ordinal,
      lu.line_unit_id AS unit_id,
      unit_row.name AS unit_name,
      COALESCE(occ.status, 'expected') AS status,
      COALESCE(occ.version, 1) AS version,
      COALESCE(allocation.adults + allocation.children, lr.adults + lr.children) AS guests
    FROM line_rows lr
    CROSS JOIN LATERAL public.issue_4691_line_units(lr.line_id) lu
    LEFT JOIN public.stay_room_occupancies occ
      ON occ.line_id = lr.line_id AND occ.ordinal = lu.line_ordinal
    LEFT JOIN public.stay_units unit_row ON unit_row.id = lu.line_unit_id
    LEFT JOIN public.stay_quote_allocations allocation
      ON allocation.quote_line_id = lr.quote_line_id
     AND allocation.allocation_ordinal = lu.line_ordinal - 1
  ), shaped AS (
    SELECT
      e.*,
      jsonb_build_object(
        'groupId', e.group_id,
        'lineId', e.line_id,
        'ordinal', e.ordinal,
        'reference', e.public_reference,
        'guestName', NULLIF(pg_catalog.btrim(COALESCE(e.guest_snapshot->>'name', '')), ''),
        'offeringId', e.offering_id,
        'offeringName', e.offering_name,
        'checkIn', e.room_check_in,
        'checkOut', e.room_check_out,
        'nights', e.room_check_out - e.room_check_in,
        'guests', e.guests,
        'unitId', e.unit_id,
        'unitName', e.unit_name,
        'status', e.status,
        'version', e.version
      ) AS entry,
      (e.status = 'expected' AND e.room_check_in <= v_date AND e.room_check_out > v_date) AS is_arriving,
      (e.status = 'in_house' AND e.room_check_in <= v_date AND e.room_check_out > v_date) AS is_in_house,
      (e.status = 'in_house' AND e.room_check_out <= v_date) AS is_leaving,
      (e.status IN ('expected', 'in_house') AND e.room_check_in <= v_date AND e.room_check_out > v_date) AS is_tonight
    FROM entries e
  )
  SELECT
    COALESCE(jsonb_agg(s.entry ORDER BY s.room_check_in, s.public_reference, s.ordinal)
      FILTER (WHERE s.is_arriving), '[]'::jsonb),
    COALESCE(jsonb_agg(s.entry ORDER BY s.unit_name NULLS LAST, s.public_reference, s.ordinal)
      FILTER (WHERE s.is_in_house), '[]'::jsonb),
    COALESCE(jsonb_agg(s.entry ORDER BY s.room_check_out, s.unit_name NULLS LAST, s.public_reference, s.ordinal)
      FILTER (WHERE s.is_leaving), '[]'::jsonb),
    count(*) FILTER (WHERE s.is_tonight)::integer,
    COALESCE(array_agg(s.unit_id) FILTER (
      WHERE s.unit_id IS NOT NULL
        AND (s.is_tonight OR (s.status = 'in_house' AND s.room_check_out < v_date))
    ), '{}'::uuid[])
  INTO v_arriving, v_in_house, v_leaving, v_occupied, v_taken
  FROM shaped s;

  SELECT COALESCE(sum(
    CASE WHEN offering.unit_naming_mode = 'named' THEN (
      SELECT count(*) FROM public.stay_units unit_row
      WHERE unit_row.offering_id = offering.id AND unit_row.status = 'active'
    ) ELSE COALESCE(offering.quantity, 0) END
  ), 0)::integer
  INTO v_rooms
  FROM public.stay_offerings offering
  WHERE offering.venue_id = p_venue_id
    AND offering.kind = 'room'
    AND offering.status <> 'archived';

  -- Free rooms tonight, each with `freeThrough`: the first later night it is
  -- taken (an active commitment, a live hold, or a front-desk occupancy of a
  -- confirmed line), NULL when nothing ahead takes it. The front desk offers
  -- a room to a guest only when it is free through that guest's check-out,
  -- the same nights `assign` checks.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'unitId', f.unit_id,
      'name', f.unit_name,
      'offeringId', f.offering_id,
      'offeringName', f.offering_name,
      'freeThrough', f.free_through
    ) ORDER BY f.offering_name, f.unit_name, f.unit_id), '[]'::jsonb),
    count(*) FILTER (WHERE f.named)::integer
  INTO v_free_units, v_free_named
  FROM (
    SELECT
      unit_row.id AS unit_id,
      unit_row.name AS unit_name,
      offering.id AS offering_id,
      offering.name AS offering_name,
      offering.unit_naming_mode = 'named' AS named,
      LEAST(
        (SELECT min(commitment.room_date)
           FROM public.stay_inventory_commitments commitment
          WHERE commitment.exclusive_unit_id = unit_row.id
            AND commitment.resource_type = 'room_night'
            AND commitment.state = 'active'
            AND commitment.room_date > v_date),
        (SELECT min(slice_row.room_date)
           FROM public.stay_inventory_hold_slices slice_row
           JOIN public.stay_inventory_holds hold_row ON hold_row.id = slice_row.hold_id
          WHERE slice_row.exclusive_unit_id = unit_row.id
            AND slice_row.resource_type = 'room_night'
            AND slice_row.room_date > v_date
            AND (
              (hold_row.state = 'active' AND hold_row.expires_at > now())
              OR hold_row.state = 'reconciliation_required'
            )),
        (SELECT min(GREATEST(other_line.room_check_in, v_date + 1))
           FROM public.stay_room_occupancies other
           JOIN public.stay_reservation_lines other_line ON other_line.id = other.line_id
          WHERE other.unit_id = unit_row.id
            AND other.status IN ('expected', 'in_house')
            AND other_line.state = 'confirmed'
            AND other_line.room_check_out > v_date + 1)
      ) AS free_through
    FROM public.stay_units unit_row
    JOIN public.stay_offerings offering ON offering.id = unit_row.offering_id
    WHERE unit_row.venue_id = p_venue_id
      AND unit_row.status = 'active'
      AND offering.kind = 'room'
      AND offering.status <> 'archived'
      AND NOT (unit_row.id = ANY(v_taken))
      AND NOT EXISTS (
        SELECT 1 FROM public.stay_inventory_commitments commitment
        WHERE commitment.exclusive_unit_id = unit_row.id
          AND commitment.resource_type = 'room_night'
          AND commitment.room_date = v_date
          AND commitment.state = 'active'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.stay_inventory_hold_slices slice_row
        JOIN public.stay_inventory_holds hold_row ON hold_row.id = slice_row.hold_id
        WHERE slice_row.exclusive_unit_id = unit_row.id
          AND slice_row.resource_type = 'room_night'
          AND slice_row.room_date = v_date
          AND (
            (hold_row.state = 'active' AND hold_row.expires_at > now())
            OR hold_row.state = 'reconciliation_required'
          )
      )
  ) f;

  -- freeTonight comes from the same availability as freeUnits: a named room
  -- type counts its free rooms above; an interchangeable one its quantity
  -- less tonight's active commitments and live holds.
  SELECT v_free_named + COALESCE(sum(GREATEST(
      COALESCE(offering.quantity, 0)
      - COALESCE((
          SELECT sum(commitment.quantity)
          FROM public.stay_inventory_commitments commitment
          WHERE commitment.offering_id = offering.id
            AND commitment.resource_type = 'room_night'
            AND commitment.state = 'active'
            AND commitment.room_date = v_date
        ), 0)
      - COALESCE((
          SELECT sum(slice_row.quantity)
          FROM public.stay_inventory_hold_slices slice_row
          JOIN public.stay_inventory_holds hold_row ON hold_row.id = slice_row.hold_id
          WHERE slice_row.offering_id = offering.id
            AND slice_row.resource_type = 'room_night'
            AND slice_row.room_date = v_date
            AND (
              (hold_row.state = 'active' AND hold_row.expires_at > now())
              OR hold_row.state = 'reconciliation_required'
            )
        ), 0),
      0)), 0)::integer
  INTO v_free
  FROM public.stay_offerings offering
  WHERE offering.venue_id = p_venue_id
    AND offering.kind = 'room'
    AND offering.status <> 'archived'
    AND offering.unit_naming_mode IS DISTINCT FROM 'named';
  v_free := LEAST(v_free, v_rooms);

  RETURN jsonb_build_object(
    'venueId', p_venue_id,
    'localDate', v_date,
    'timezone', v_tz,
    'checkInTime', left(COALESCE(v_settings.check_in_time, '15:00'::time)::text, 5),
    'checkOutTime', left(COALESCE(v_settings.check_out_time, '11:00'::time)::text, 5),
    'totals', jsonb_build_object(
      'rooms', v_rooms,
      'occupiedTonight', GREATEST(v_rooms - v_free, 0),
      'freeTonight', v_free,
      'arriving', jsonb_array_length(v_arriving),
      'inHouse', jsonb_array_length(v_in_house),
      'leaving', jsonb_array_length(v_leaving)
    ),
    'arriving', v_arriving,
    'inHouse', v_in_house,
    'leaving', v_leaving,
    'freeUnits', v_free_units
  );
END;
$function$;

-- One front-desk action on one room of a room line:
--   assign        give or change the room (named: the remaining nights'
--                 commitments move to the new room; interchangeable: the
--                 occupancy names the room, p_unit_id NULL clears it);
--   check_in      expected -> in_house (named rooms need a room; a p_unit_id
--                 assigns it first);
--   undo_check_in in_house -> expected;
--   check_out     in_house -> checked_out;
--   no_show       expected -> no_show (from the arrival day).
-- p_expected_version is the row's `version` from the day read. A retry of a
-- call that already landed answers with the day instead of an error.
-- Returns the refreshed day (today) for the line's venue.
CREATE OR REPLACE FUNCTION public.issue_4691_front_desk_action(
  p_action text,
  p_line_id uuid,
  p_ordinal integer,
  p_unit_id uuid DEFAULT NULL,
  p_expected_version bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_action text := lower(pg_catalog.btrim(COALESCE(p_action, '')));
  v_line public.stay_reservation_lines%ROWTYPE;
  v_group public.stay_reservation_groups%ROWTYPE;
  v_offering public.stay_offerings%ROWTYPE;
  v_occ public.stay_room_occupancies%ROWTYPE;
  v_unit public.stay_units%ROWTYPE;
  v_tz text;
  v_today date;
  v_from date;
  v_named boolean;
  v_target text;
  v_old_unit uuid;
  v_new_unit uuid;
  v_unit_changed boolean := false;
  v_version bigint;
BEGIN
  IF v_action NOT IN ('assign', 'check_in', 'undo_check_in', 'check_out', 'no_show') THEN
    RAISE EXCEPTION 'front_desk_invalid_action' USING ERRCODE = '22023';
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'front_desk_forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_line FROM public.stay_reservation_lines WHERE id = p_line_id;
  IF NOT FOUND OR v_line.kind <> 'room' THEN
    RAISE EXCEPTION 'front_desk_line_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_group FROM public.stay_reservation_groups WHERE id = v_line.group_id;
  IF NOT FOUND OR NOT public.issue_4691_front_desk_allowed(v_group.venue_id, v_uid) THEN
    RAISE EXCEPTION 'front_desk_forbidden' USING ERRCODE = '42501';
  END IF;
  IF v_group.offer_kind IS NOT NULL
     OR v_group.state NOT IN ('confirmed', 'partially_cancelled')
     OR v_line.state <> 'confirmed' THEN
    RAISE EXCEPTION 'front_desk_invalid_state' USING ERRCODE = 'P0001';
  END IF;
  IF p_ordinal IS NULL OR p_ordinal < 1 OR p_ordinal > v_line.room_quantity THEN
    RAISE EXCEPTION 'front_desk_line_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Lock order (as issue_1388_create_stay_group): the room type, then a room.
  SELECT * INTO v_offering FROM public.stay_offerings WHERE id = v_line.offering_id FOR UPDATE;
  v_named := v_offering.unit_naming_mode = 'named';
  SELECT COALESCE(NULLIF(pg_catalog.btrim(s.timezone), ''), public.issue_4490_venue_timezone(v_group.venue_id), 'UTC')
    INTO v_tz
  FROM public.venue_listings venue
  LEFT JOIN public.stay_settings s ON s.venue_id = venue.id
  WHERE venue.id = v_group.venue_id;
  v_tz := COALESCE(v_tz, 'UTC');
  v_today := (now() AT TIME ZONE v_tz)::date;

  -- Freeze every room of the line before changing one, so a change to one
  -- ordinal can never move another ordinal's room.
  INSERT INTO public.stay_room_occupancies (
    group_id, line_id, ordinal, brand_id, offering_id, unit_id
  )
  SELECT v_line.group_id, v_line.id, lu.line_ordinal,
         v_group.brand_id, v_line.offering_id, lu.line_unit_id
  FROM public.issue_4691_line_units(v_line.id) lu
  ON CONFLICT (line_id, ordinal) DO NOTHING;

  SELECT * INTO v_occ
  FROM public.stay_room_occupancies
  WHERE line_id = v_line.id AND ordinal = p_ordinal
  FOR UPDATE;

  v_target := CASE v_action
    WHEN 'check_in' THEN 'in_house'
    WHEN 'undo_check_in' THEN 'expected'
    WHEN 'check_out' THEN 'checked_out'
    WHEN 'no_show' THEN 'no_show'
    ELSE v_occ.status
  END;

  -- Already done (a retry): answer with the day.
  IF v_action = 'assign' THEN
    IF v_occ.unit_id IS NOT DISTINCT FROM p_unit_id THEN
      RETURN public.issue_4691_front_desk_day(v_group.venue_id, NULL);
    END IF;
  ELSIF v_occ.status = v_target
        AND (p_unit_id IS NULL OR p_unit_id IS NOT DISTINCT FROM v_occ.unit_id) THEN
    RETURN public.issue_4691_front_desk_day(v_group.venue_id, NULL);
  END IF;

  IF p_expected_version IS NOT NULL AND p_expected_version <> v_occ.version THEN
    RAISE EXCEPTION 'stale_write' USING ERRCODE = 'PT409';
  END IF;

  IF (v_action = 'assign' AND v_occ.status NOT IN ('expected', 'in_house'))
     OR (v_action = 'check_in' AND (
          v_occ.status <> 'expected'
          OR v_today < v_line.room_check_in
          OR v_today >= v_line.room_check_out))
     OR (v_action = 'undo_check_in' AND v_occ.status <> 'in_house')
     OR (v_action = 'check_out' AND v_occ.status <> 'in_house')
     OR (v_action = 'no_show' AND (v_occ.status <> 'expected' OR v_today < v_line.room_check_in)) THEN
    RAISE EXCEPTION 'front_desk_invalid_state' USING ERRCODE = 'P0001';
  END IF;

  v_old_unit := v_occ.unit_id;
  v_new_unit := v_occ.unit_id;

  IF v_action = 'assign'
     OR (v_action = 'check_in' AND p_unit_id IS NOT NULL AND p_unit_id IS DISTINCT FROM v_occ.unit_id) THEN
    IF p_unit_id IS NULL THEN
      IF v_named THEN
        RAISE EXCEPTION 'front_desk_unit_required' USING ERRCODE = 'P0001';
      END IF;
      v_new_unit := NULL;
    ELSE
      SELECT * INTO v_unit FROM public.stay_units WHERE id = p_unit_id FOR UPDATE;
      IF NOT FOUND
         OR v_unit.offering_id <> v_line.offering_id
         OR v_unit.status <> 'active' THEN
        RAISE EXCEPTION 'front_desk_unit_invalid' USING ERRCODE = '22023';
      END IF;
      v_new_unit := p_unit_id;
    END IF;

    v_from := GREATEST(v_line.room_check_in, v_today);
    IF v_from >= v_line.room_check_out THEN
      RAISE EXCEPTION 'front_desk_invalid_state' USING ERRCODE = 'P0001';
    END IF;

    IF v_new_unit IS NOT NULL AND EXISTS (
      SELECT 1
      FROM public.stay_room_occupancies other
      JOIN public.stay_reservation_lines other_line ON other_line.id = other.line_id
      WHERE other.unit_id = v_new_unit
        AND NOT (other.line_id = v_line.id AND other.ordinal = p_ordinal)
        AND other.status IN ('expected', 'in_house')
        AND other_line.state = 'confirmed'
        AND other_line.room_check_in < v_line.room_check_out
        AND other_line.room_check_out > v_from
    ) THEN
      RAISE EXCEPTION 'front_desk_unit_taken' USING ERRCODE = 'PT409';
    END IF;

    IF v_named THEN
      IF EXISTS (
        SELECT 1 FROM public.stay_inventory_commitments commitment
        WHERE commitment.exclusive_unit_id = v_new_unit
          AND commitment.resource_type = 'room_night'
          AND commitment.state = 'active'
          AND commitment.room_date >= v_from
          AND commitment.room_date < v_line.room_check_out
      ) OR EXISTS (
        SELECT 1
        FROM public.stay_inventory_hold_slices slice_row
        JOIN public.stay_inventory_holds hold_row ON hold_row.id = slice_row.hold_id
        WHERE slice_row.exclusive_unit_id = v_new_unit
          AND slice_row.resource_type = 'room_night'
          AND slice_row.room_date >= v_from
          AND slice_row.room_date < v_line.room_check_out
          AND (
            (hold_row.state = 'active' AND hold_row.expires_at > now())
            OR hold_row.state = 'reconciliation_required'
          )
      ) THEN
        RAISE EXCEPTION 'front_desk_unit_taken' USING ERRCODE = 'PT409';
      END IF;
      -- Commitments are immutable except active -> released, and one row per
      -- line, night and room: a room this line already gave up on one of
      -- these nights cannot be given back to it.
      IF EXISTS (
        SELECT 1 FROM public.stay_inventory_commitments commitment
        WHERE commitment.group_id = v_line.group_id
          AND commitment.reservation_line_id = v_line.id
          AND commitment.resource_type = 'room_night'
          AND commitment.exclusive_unit_id = v_new_unit
          AND commitment.room_date >= v_from
          AND commitment.room_date < v_line.room_check_out
      ) THEN
        RAISE EXCEPTION 'front_desk_unit_previously_released' USING ERRCODE = 'PT409';
      END IF;

      UPDATE public.stay_inventory_commitments commitment
         SET state = 'released',
             released_at = now(),
             release_reason = 'unit_reassigned'
       WHERE commitment.reservation_line_id = v_line.id
         AND commitment.resource_type = 'room_night'
         AND commitment.state = 'active'
         AND v_old_unit IS NOT NULL
         AND commitment.exclusive_unit_id = v_old_unit
         AND commitment.room_date >= v_from
         AND commitment.room_date < v_line.room_check_out;

      INSERT INTO public.stay_inventory_commitments (
        group_id, reservation_line_id, resource_type, offering_id,
        room_date, quantity, exclusive_unit_id, state
      )
      SELECT v_line.group_id, v_line.id, 'room_night', v_line.offering_id,
             night::date, 1, v_new_unit, 'active'
      FROM generate_series(
        v_from::timestamp,
        (v_line.room_check_out - 1)::timestamp,
        interval '1 day'
      ) AS night;
    END IF;
    v_unit_changed := true;
  END IF;

  IF v_action = 'check_in' AND v_named AND v_new_unit IS NULL THEN
    RAISE EXCEPTION 'front_desk_unit_required' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.stay_room_occupancies occ
     SET unit_id = v_new_unit,
         status = v_target,
         checked_in_at = CASE v_action
           WHEN 'check_in' THEN now()
           WHEN 'undo_check_in' THEN NULL
           ELSE occ.checked_in_at END,
         checked_in_by = CASE v_action
           WHEN 'check_in' THEN v_uid
           WHEN 'undo_check_in' THEN NULL
           ELSE occ.checked_in_by END,
         checked_out_at = CASE WHEN v_action = 'check_out' THEN now() ELSE occ.checked_out_at END,
         checked_out_by = CASE WHEN v_action = 'check_out' THEN v_uid ELSE occ.checked_out_by END,
         version = occ.version + 1,
         updated_at = now()
   WHERE occ.id = v_occ.id
  RETURNING occ.version INTO v_version;

  -- An early check-out or a no-show frees the room for the rest of the stay:
  -- this room's active room-nights from the hotel's today onward are
  -- released (commitments allow only active -> released). A named room's
  -- nights carry its unit. An interchangeable line's nights are shared by its
  -- rooms (one row per night for room_quantity), so they are released only
  -- once no room of the line is still expected or in house.
  IF v_action IN ('check_out', 'no_show') THEN
    UPDATE public.stay_inventory_commitments commitment
       SET state = 'released',
           released_at = now(),
           release_reason = CASE v_action
             WHEN 'check_out' THEN 'checked_out_early'
             ELSE 'no_show' END
     WHERE commitment.reservation_line_id = v_line.id
       AND commitment.resource_type = 'room_night'
       AND commitment.state = 'active'
       AND commitment.room_date >= v_today
       AND (
         (v_named AND v_new_unit IS NOT NULL AND commitment.exclusive_unit_id = v_new_unit)
         OR (
           NOT v_named
           AND commitment.exclusive_unit_id IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM public.stay_room_occupancies other
             WHERE other.line_id = v_line.id
               AND other.ordinal <> p_ordinal
               AND other.status IN ('expected', 'in_house')
           )
         )
       );
  END IF;

  IF v_unit_changed THEN
    INSERT INTO public.stay_reservation_events (
      group_id, line_id, event_type, actor_type, actor_user_id,
      idempotency_key, safe_metadata
    ) VALUES (
      v_line.group_id, v_line.id, 'stay_room_unit_assigned', 'staff', v_uid,
      'front-desk:assign:' || v_line.id::text || ':' || p_ordinal::text || ':' || v_version::text,
      jsonb_build_object(
        'ordinal', p_ordinal,
        'unitId', v_new_unit,
        'previousUnitId', v_old_unit,
        'fromDate', v_from
      )
    ) ON CONFLICT (group_id, idempotency_key) DO NOTHING;
  END IF;
  IF v_action <> 'assign' THEN
    INSERT INTO public.stay_reservation_events (
      group_id, line_id, event_type, actor_type, actor_user_id,
      idempotency_key, safe_metadata
    ) VALUES (
      v_line.group_id, v_line.id,
      CASE v_action
        WHEN 'check_in' THEN 'stay_room_checked_in'
        WHEN 'undo_check_in' THEN 'stay_room_check_in_undone'
        WHEN 'check_out' THEN 'stay_room_checked_out'
        ELSE 'stay_room_no_show'
      END,
      'staff', v_uid,
      'front-desk:' || v_action || ':' || v_line.id::text || ':' || p_ordinal::text || ':' || v_version::text,
      jsonb_build_object('ordinal', p_ordinal, 'unitId', v_new_unit, 'localDate', v_today)
    ) ON CONFLICT (group_id, idempotency_key) DO NOTHING;
  END IF;

  RETURN public.issue_4691_front_desk_day(v_group.venue_id, NULL);
END;
$function$;

-- Grants: the two front-desk RPCs are signed-in only; the helpers and the
-- trigger function are internal.
REVOKE ALL ON FUNCTION public.issue_4691_room_service_spots() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4691_room_back_in_service() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4691_guest_ordering_serves(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4691_guest_ordering_serves(uuid, text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4691_front_desk_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4691_line_units(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4691_front_desk_allowed(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_4691_line_units(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4691_front_desk_day(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4691_front_desk_day(uuid, date) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.issue_4691_front_desk_action(text, uuid, integer, uuid, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4691_front_desk_action(text, uuid, integer, uuid, bigint) TO authenticated, service_role;

COMMIT;
