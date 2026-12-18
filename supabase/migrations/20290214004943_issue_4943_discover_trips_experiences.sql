-- Issue #4943 step 1: Discover Trips and Experiences served from the per-city
-- snapshot too (Events came in 20290212004943).
--
-- The snapshot gains three sections, built with the legacy rules:
--   * trips: every trip discover_v2_items('trips') lists for the anchor's
--     country with no filters, with what the filters and the card need
--     (destination and departure keys, master start and end, booking deadline,
--     from price and sale). Trips are not located by city in SQL, only by
--     country, so this matches discover_v2_items exactly.
--   * tripMeta: the destination / leaving-from option lists exactly as
--     discover_v2_items computes facetOptions for trips.
--   * experiences: every experience the pool lists for the anchor (published,
--     intents, stops within 50 km or first stop in the city), with its intents,
--     whether the brand can collect, first stop, stop count, and its bookable
--     dates in the next 9 days (or the first one after) with the card price on
--     each (issue_3281_discover_card_prices(..., true, true)); coveredUntil as
--     for events.
-- The edge function applies time (dates that started or ended, booking
-- deadlines, the windows) and filters at request time, as for Events.
-- Time boundaries now also cover these kinds' ticket sale windows, discounts
-- and card sale ends.

BEGIN;

ALTER FUNCTION public.issue_4943_discover_payload(text, text, double precision, double precision)
  RENAME TO issue_4943_discover_payload_events;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_payload_kinds(
  p_name text, p_country text, p_lat double precision, p_lng double precision
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $function$
DECLARE
  v_names text[] := ARRAY[p_name];
  v_now timestamptz := pg_catalog.now();
  v_trips jsonb;
  v_meta jsonb;
  v_experiences jsonb;
BEGIN
  -- discover_v2_items('trips') with only _countryCode, no window, no paging.
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', e.id, 'slug', e.slug,
      'brand', jsonb_build_object('id', e.brand_id, 'slug', b.slug, 'name', b.name, 'photoUrl', b.profile_photo_url),
      'title', e.title, 'coverUrl', e.cover_media_url, 'coverType', e.cover_media_type,
      'timezone', e.timezone, 'currency', e.currency,
      'destination', e.destination_place_key, 'leavingFrom', e.departure_place_key,
      'destinationText', e.destination_text,
      'startsAtUtc', to_jsonb(ed.start_at), 'endsAtUtc', to_jsonb(ed.end_at),
      'bookingDeadline', to_jsonb(e.booking_deadline),
      'listMinor', public.discover_v2_from_price_minor(e.id),
      'saleMinor', display.display_sale_price_cents, 'saleEndsAt', to_jsonb(display.display_sale_ends_at)
    ) ORDER BY ed.start_at, e.id), '[]'::jsonb)
  INTO v_trips
  FROM public.events e JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL
  JOIN public.event_dates ed ON ed.event_id = e.id AND ed.is_master IS TRUE AND ed.end_at >= v_now
  CROSS JOIN LATERAL public.issue_3872_event_display_prices(e.id) display
  WHERE public.issue_4174_explorer_brand_visible(e.brand_id)
    AND e.event_type = 'trip' AND e.visibility = 'public' AND e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL
    AND COALESCE(e.bookings_closed, false) = false AND (e.booking_deadline IS NULL OR e.booking_deadline >= v_now)
    AND EXISTS (SELECT 1 FROM public.trip_pricing_tiers tpt JOIN public.ticket_types tt ON tt.id = tpt.ticket_type_id
      WHERE tpt.event_id = e.id AND tt.deleted_at IS NULL AND COALESCE(tt.is_hidden, false) = false)
    AND (NULLIF(p_country, '') IS NULL
      OR upper(COALESCE(e.departure_country_code::text, b.country_code)) = upper(p_country));

  v_meta := COALESCE(public.discover_v2_items('trips', v_names, p_lat, p_lng, public.discover_v2_radius_km('trips'),
    'UTC', jsonb_build_object('_countryCode', to_jsonb(p_country)), 0, 1) -> 'facetOptions', '{}'::jsonb);

  -- The experiences pool (discover_v2_items 'experiences' pool, no goodFor).
  WITH pool AS MATERIALIZED (
    SELECT e.id, e.slug, e.brand_id, e.title, e.cover_media_url, e.cover_media_type, e.timezone, e.currency,
      e.experience_intents, b.slug AS brand_slug, b.name AS brand_name, b.profile_photo_url
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL
    WHERE public.issue_4174_explorer_brand_visible(e.brand_id)
      AND e.event_type = 'experience' AND e.visibility = 'public' AND e.status = 'scheduled'
      AND e.published_at IS NOT NULL AND e.deleted_at IS NULL
      AND pg_catalog.cardinality(e.experience_intents) > 0
      AND NOT public.issue_1931_event_ordinary_read_blocked(e.id)
      AND (
        EXISTS (SELECT 1 FROM public.experience_stops s WHERE s.event_id = e.id AND s.lat IS NOT NULL AND s.lng IS NOT NULL
          AND 6371.0*2.0*asin(sqrt(power(sin(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lat)-p_lat)/2.0),2)+
            cos(radians(p_lat))*cos(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lat)))*power(sin(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lng)-p_lng)/2.0),2)))
            <= public.discover_v2_radius_km('experiences'))
        OR (SELECT s.city FROM public.experience_stops s WHERE s.event_id = e.id ORDER BY s.stop_order, s.id LIMIT 1) = ANY(v_names)
      )
  ), bookable AS MATERIALIZED (
    SELECT x.id AS event_id, ed.id AS date_id, ed.start_at, ed.end_at, ed.timezone,
      pg_catalog.row_number() OVER (PARTITION BY x.id ORDER BY ed.start_at, ed.id) AS n
    FROM pool x JOIN public.event_dates ed ON ed.event_id = x.id
    WHERE ed.end_at > v_now AND ed.cancelled_at IS NULL AND ed.start_at >= v_now
      AND ed.start_at < v_now + interval '121 days'
      AND EXISTS (SELECT 1 FROM public.issue_3281_experience_date_bookable_ticket_types(x.id, ed.id))
  ), kept AS (
    SELECT k.* FROM bookable k WHERE (k.start_at < v_now + interval '9 days' AND k.n <= 60) OR k.n = 1
  ), priced AS (
    SELECT k.event_id,
      pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
        to_jsonb(k.start_at), to_jsonb(k.end_at), k.timezone,
        p.display_price_cents, p.display_sale_price_cents, to_jsonb(p.display_sale_ends_at), p.has_free
      ) ORDER BY k.start_at, k.date_id) AS dates,
      pg_catalog.max(k.n) AS kept_n, pg_catalog.max(k.start_at) AS last_start
    FROM kept k
    CROSS JOIN LATERAL public.issue_3281_discover_card_prices(k.event_id, k.date_id, true, true) p
    GROUP BY k.event_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', x.id, 'slug', x.slug,
      'brand', jsonb_build_object('id', x.brand_id, 'slug', x.brand_slug, 'name', x.brand_name, 'photoUrl', x.profile_photo_url),
      'title', x.title, 'coverUrl', x.cover_media_url, 'coverType', x.cover_media_type,
      'timezone', x.timezone, 'currency', x.currency,
      'intents', to_jsonb(x.experience_intents),
      'canCollect', public.pg_brand_can_collect(x.brand_id),
      'firstPlace', (SELECT cs.place_name FROM public.experience_stops cs WHERE cs.event_id = x.id ORDER BY cs.stop_order LIMIT 1),
      'stops', (SELECT pg_catalog.count(*) FROM public.experience_stops cs WHERE cs.event_id = x.id),
      'dates', COALESCE(p.dates, '[]'::jsonb),
      'more', EXISTS (SELECT 1 FROM bookable l WHERE l.event_id = x.id AND l.n > COALESCE(p.kept_n, 0)),
      'coveredUntil', CASE WHEN EXISTS (SELECT 1 FROM bookable l WHERE l.event_id = x.id AND l.n > COALESCE(p.kept_n, 0))
        THEN to_jsonb(CASE WHEN p.kept_n >= 60 OR p.last_start >= v_now + interval '9 days' THEN p.last_start
                           ELSE v_now + interval '9 days' END) END
    ) ORDER BY x.id), '[]'::jsonb)
  INTO v_experiences
  FROM pool x LEFT JOIN priced p ON p.event_id = x.id;

  RETURN jsonb_build_object('trips', v_trips, 'tripMeta', v_meta, 'experiences', v_experiences);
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
      || public.issue_4943_discover_payload_kinds(p_name, p_country, p_lat, p_lng);
$function$;

-- Time boundaries for every kind in the snapshot.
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
    UNION ALL SELECT ((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE tz.name) + interval '1 day') AT TIME ZONE tz.name) FROM tz
  )
  SELECT pg_catalog.min(m) FROM moments WHERE m > pg_catalog.now();
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_discover_payload_events(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_payload_kinds(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_payload(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_next_boundary(jsonb, text) FROM PUBLIC, anon, authenticated;

COMMIT;
