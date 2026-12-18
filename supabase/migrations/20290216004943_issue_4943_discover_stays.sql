-- Issue #4943 step 1: Discover Stays served from the per-city snapshot.
--
-- Not every guests x check-in answer is precomputed. The snapshot holds the
-- per-room-offering INPUTS the legacy Stays rule reads, over a bounded forward
-- window, and the edge function computes the answer for the asked guests and
-- check-in exactly as discover_v2_items('stays') / discover_v2_stay_room_available
-- do:
--   * one row per legacy eligible_rooms row (venue, property kind, time zone,
--     check-in time, booking horizon, offering guests, quantity, advance and
--     notice limits, night price, cover), with the same joins, so duplicates
--     behave the same;
--   * per offering, every room night from the venue's local today for 12 days:
--     sellable quantity, stop-sell, minimum and maximum nights, active
--     commitments, reconciliation holds, and each active hold with its expiry
--     (a hold that expires frees its rooms at that instant, at request time);
--   * whether a sellable night exists after the window.
-- A check-in or stay that needs a night past the window is not guessed: the
-- request falls back to the legacy RPC. Built only while STAY_PUBLIC_PAGES is
-- on, as the legacy kind. Each stay venue's local midnight bounds the snapshot.

BEGIN;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload_stays(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $function$
  WITH rooms AS (
    SELECT venue.id AS venue_id, venue.brand_id, venue.brand_slug, venue.brand_name, venue.slug AS venue_slug,
      venue.name AS venue_name, venue.city, venue.cover_media_url, venue.cover_media_type, venue.default_currency,
      venue.created_at, settings.property_kind, settings.timezone, settings.check_in_time, settings.booking_horizon_days,
      offering.id AS offering_id, offering.min_guests, offering.max_guests, offering.quantity,
      offering.max_advance_days, offering.min_notice_minutes, price.amount_minor,
      media.storage_object_name AS cover_path
    FROM public.venue_public_view venue
    JOIN public.stay_settings settings ON settings.venue_id = venue.id AND settings.brand_id = venue.brand_id
      AND settings.booking_state = 'active'
    JOIN public.stay_offerings offering ON offering.venue_id = venue.id AND offering.brand_id = venue.brand_id
      AND offering.kind = 'room' AND offering.status = 'live'
    JOIN public.stay_price_versions price ON price.offering_id = offering.id AND price.brand_id = venue.brand_id
      AND price.venue_id = venue.id AND price.effective_to IS NULL AND price.pricing_unit = 'room_night'
      AND price.currency_code::text = venue.default_currency
    JOIN public.stay_policy_versions policy ON policy.offering_id = offering.id AND policy.brand_id = venue.brand_id
      AND policy.venue_id = venue.id AND policy.effective_to IS NULL
    JOIN public.stay_offering_media media ON media.offering_id = offering.id AND media.brand_id = venue.brand_id
      AND media.venue_id = venue.id AND media.is_cover AND media.status = 'ready'
    WHERE public.issue_4174_explorer_brand_visible(venue.brand_id)
      AND venue.venue_category = 'stay' AND settings.property_kind IS NOT NULL
      AND COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'STAY_PUBLIC_PAGES'), false)
      AND (venue.city = p_name OR (venue.lat IS NOT NULL AND venue.lng IS NOT NULL AND
        6371.0*2.0*asin(sqrt(power(sin(radians(venue.lat-p_lat)/2.0),2)+cos(radians(p_lat))*cos(radians(venue.lat))*power(sin(radians(venue.lng-p_lng)/2.0),2)))
          <= public.discover_v2_radius_km('stays')))
  ), offerings AS (
    SELECT DISTINCT r.offering_id, r.timezone FROM rooms r
  ), nights AS (
    SELECT o.offering_id, pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'date', n.local_date, 'sellable', n.sellable_quantity, 'stopSell', n.stop_sell,
        'minNights', n.minimum_nights, 'maxNights', n.maximum_nights,
        'committed', COALESCE((SELECT sum(c.quantity) FROM public.stay_inventory_commitments c
          WHERE c.offering_id = o.offering_id AND c.resource_type = 'room_night' AND c.room_date = n.local_date
            AND c.state = 'active'), 0),
        'reconciling', COALESCE((SELECT sum(sl.quantity) FROM public.stay_inventory_hold_slices sl
          JOIN public.stay_inventory_holds h ON h.id = sl.hold_id
          WHERE sl.offering_id = o.offering_id AND sl.resource_type = 'room_night' AND sl.room_date = n.local_date
            AND h.state = 'reconciliation_required'), 0),
        'holds', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(sl.quantity, to_jsonb(h.expires_at)) ORDER BY h.expires_at)
          FROM public.stay_inventory_hold_slices sl JOIN public.stay_inventory_holds h ON h.id = sl.hold_id
          WHERE sl.offering_id = o.offering_id AND sl.resource_type = 'room_night' AND sl.room_date = n.local_date
            AND h.state = 'active' AND h.expires_at > pg_catalog.now()), '[]'::jsonb)
      ) ORDER BY n.local_date) AS nights
    FROM offerings o
    JOIN public.stay_room_nights n ON n.offering_id = o.offering_id
      AND n.local_date >= (pg_catalog.now() AT TIME ZONE o.timezone)::date
      AND n.local_date < (pg_catalog.now() AT TIME ZONE o.timezone)::date + 12
    GROUP BY o.offering_id
  )
  SELECT CASE WHEN NOT COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'STAY_PUBLIC_PAGES'), false)
    THEN jsonb_build_object('stays', NULL)
    ELSE jsonb_build_object('stays', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'venueId', r.venue_id,
      'brand', jsonb_build_object('id', r.brand_id, 'slug', r.brand_slug, 'name', r.brand_name, 'photoUrl', NULL),
      'venueSlug', r.venue_slug, 'venueName', r.venue_name, 'city', r.city,
      'coverMediaUrl', r.cover_media_url, 'coverMediaType', r.cover_media_type, 'currency', r.default_currency,
      'createdAt', to_jsonb(r.created_at), 'propertyKind', r.property_kind, 'timezone', r.timezone,
      'checkInTime', r.check_in_time::text, 'horizonDays', r.booking_horizon_days,
      'offeringId', r.offering_id, 'minGuests', r.min_guests, 'maxGuests', r.max_guests, 'quantity', r.quantity,
      'maxAdvanceDays', r.max_advance_days, 'minNoticeMinutes', r.min_notice_minutes,
      'amountMinor', r.amount_minor, 'coverPath', r.cover_path,
      'windowStart', (pg_catalog.now() AT TIME ZONE r.timezone)::date,
      'windowDays', 12,
      'nights', COALESCE(n.nights, '[]'::jsonb),
      'sellableAfter', EXISTS (SELECT 1 FROM public.stay_room_nights fn WHERE fn.offering_id = r.offering_id
        AND fn.local_date >= (pg_catalog.now() AT TIME ZONE r.timezone)::date + 12
        AND NOT fn.stop_sell AND fn.sellable_quantity > 0)
    ) ORDER BY r.venue_id, r.offering_id) FROM rooms r LEFT JOIN nights n ON n.offering_id = r.offering_id), '[]'::jsonb))
  END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $function$
  SELECT public.issue_4943_discover_payload_events(p_name, p_country, p_lat, p_lng)
      || public.issue_4943_discover_payload_kinds(p_name, p_country, p_lat, p_lng)
      || public.issue_4943_discover_payload_stays(p_name, p_country, p_lat, p_lng);
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_next_boundary(p_payload jsonb, p_country text)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH items AS (
    SELECT (e->>'id')::uuid AS id, (e #>> '{brand,id}')::uuid AS brand_id, e
    FROM jsonb_array_elements(COALESCE(p_payload->'events', '[]'::jsonb)
      || COALESCE(p_payload->'experiences', '[]'::jsonb) || COALESCE(p_payload->'trips', '[]'::jsonb)) e
  ), tz AS (
    SELECT COALESCE(p_payload #>> '{context,supplyTz}', 'UTC') AS name
  ), moments AS (
    SELECT t.sale_start_at AS m FROM public.ticket_types t JOIN items ON items.id = t.event_id
    UNION ALL SELECT t.sale_end_at FROM public.ticket_types t JOIN items ON items.id = t.event_id
    UNION ALL SELECT d.starts_at FROM public.brand_discounts d WHERE d.brand_id IN (SELECT brand_id FROM items)
    UNION ALL SELECT d.ends_at FROM public.brand_discounts d WHERE d.brand_id IN (SELECT brand_id FROM items)
    UNION ALL SELECT s.expires_at FROM public.ticket_checkout_sessions s
      WHERE s.event_id IN (SELECT id FROM items) AND s.order_id IS NULL AND s.revoked_at IS NULL
    UNION ALL SELECT (x->>6)::timestamptz FROM jsonb_array_elements(COALESCE(p_payload->'events', '[]'::jsonb)) e,
      jsonb_array_elements(e->'dates') x WHERE x->>6 IS NOT NULL
    UNION ALL SELECT (x->>5)::timestamptz FROM jsonb_array_elements(COALESCE(p_payload->'experiences', '[]'::jsonb)) e,
      jsonb_array_elements(e->'dates') x WHERE x->>5 IS NOT NULL
    UNION ALL SELECT (e->>'saleEndsAt')::timestamptz FROM jsonb_array_elements(COALESCE(p_payload->'trips', '[]'::jsonb)) e
      WHERE e->>'saleEndsAt' IS NOT NULL
    UNION ALL SELECT e.booking_deadline FROM public.events e
      WHERE e.event_type = 'trip' AND e.deleted_at IS NULL AND e.booking_deadline IS NOT NULL
    UNION ALL SELECT h.expires_at FROM public.stay_inventory_holds h
    -- Venue card facts: an event at the venue starting or ending, the venue's
    -- next 05:00 (on today / on tonight), a pending membership aging out.
    UNION ALL SELECT d.start_at FROM public.events e JOIN public.event_dates d ON d.event_id = e.id
      WHERE e.venue_id IN (SELECT (v->>'venueId')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->'venues') = 'array' THEN p_payload->'venues' ELSE '[]'::jsonb END) v)
    UNION ALL SELECT d.end_at FROM public.events e JOIN public.event_dates d ON d.event_id = e.id
      WHERE e.venue_id IN (SELECT (v->>'venueId')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->'venues') = 'array' THEN p_payload->'venues' ELSE '[]'::jsonb END) v)
    UNION ALL SELECT ((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE (v #>> '{facts,timezone}')) + interval '5 hours'
        + CASE WHEN (pg_catalog.now() AT TIME ZONE (v #>> '{facts,timezone}'))::time >= time '05:00' THEN interval '1 day' ELSE interval '0' END)
        AT TIME ZONE (v #>> '{facts,timezone}'))
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->'venues') = 'array' THEN p_payload->'venues' ELSE '[]'::jsonb END) v WHERE v #>> '{facts,timezone}' IS NOT NULL
    -- Stays: each stay venue's next local midnight (today's date moves on).
    UNION ALL SELECT ((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE (x->>'timezone')) + interval '1 day') AT TIME ZONE (x->>'timezone'))
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->'stays') = 'array' THEN p_payload->'stays' ELSE '[]'::jsonb END) x
      WHERE x->>'timezone' IS NOT NULL
    UNION ALL SELECT s.created_at + interval '2 days' FROM public.venue_membership_subscriptions s
      JOIN public.venue_membership_plans p ON p.id = s.plan_id JOIN public.stay_offerings o ON o.id = p.offering_id
      WHERE s.status = 'pending'
        AND o.venue_id IN (SELECT (v->>'venueId')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->'venues') = 'array' THEN p_payload->'venues' ELSE '[]'::jsonb END) v)
    UNION ALL SELECT ((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE tz.name) + interval '1 day') AT TIME ZONE tz.name) FROM tz
  )
  SELECT pg_catalog.min(m) FROM moments WHERE m > pg_catalog.now();
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_discover_payload_stays(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_payload(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_next_boundary(jsonb, text) FROM PUBLIC, anon, authenticated;

COMMIT;
