-- Issue #4943 step 1: Discover Venues served from the per-city snapshot.
--
-- The snapshot gains 'venues': the candidates issue_4490_discover_venues_filtered
-- lists with no filter (only while VENUE_DISCOVER is on, exactly as the legacy
-- kind), each with its issue_4490_venue_card_facts rendered at build time, and
-- 'venueChipKeys' (the chip order). The venue-type filter, the facet counts and
-- the order (live now, on-today start, newest) are applied in the edge function.
--
-- The facts change with the clock only through the on-today block (an event at
-- the venue starting or ending, the venue's next 05:00) and a pending
-- membership aging out of the two-day window; each of those moments now bounds
-- the snapshot's validity. An event at a venue also queues every city whose
-- snapshot lists that venue, wherever the event itself is.

BEGIN;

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
  v_venues jsonb := NULL;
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

  -- Venues: the candidates issue_4490_discover_venues_filtered lists with no
  -- filter, each with its card facts rendered now (the facts' clock-dependent
  -- parts bound the snapshot's validity, see issue_4943_discover_next_boundary).
  IF public.issue_4490_flag_on('VENUE_DISCOVER') THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'venueId', c.venue_id,
        'brand', jsonb_build_object('id', c.brand_id, 'slug', c.brand_slug, 'name', c.brand_name, 'photoUrl', NULL),
        'venueSlug', c.venue_slug, 'venueName', c.venue_name, 'venueType', c.venue_type, 'city', c.city,
        'createdAt', to_jsonb(c.created_at), 'timezone', c.timezone, 'coverUrl', c.cover_url, 'coverType', c.cover_type,
        'coverHue', c.cover_hue, 'facts', public.issue_4490_venue_card_facts(c.venue_id)
      ) ORDER BY c.venue_id), '[]'::jsonb)
    INTO v_venues
    FROM public.issue_4490_discover_venues_filtered(v_names, p_lat, p_lng, '{}'::jsonb) c;
  END IF;

  RETURN jsonb_build_object('trips', v_trips, 'tripMeta', v_meta, 'experiences', v_experiences,
    'venues', v_venues, 'venueChipKeys', to_jsonb(public.issue_4490_venue_type_chip_keys()));
END;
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
    UNION ALL SELECT s.created_at + interval '2 days' FROM public.venue_membership_subscriptions s
      JOIN public.venue_membership_plans p ON p.id = s.plan_id JOIN public.stay_offerings o ON o.id = p.offering_id
      WHERE s.status = 'pending'
        AND o.venue_id IN (SELECT (v->>'venueId')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->'venues') = 'array' THEN p_payload->'venues' ELSE '[]'::jsonb END) v)
    UNION ALL SELECT ((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE tz.name) + interval '1 day') AT TIME ZONE tz.name) FROM tz
  )
  SELECT pg_catalog.min(m) FROM moments WHERE m > pg_catalog.now();
$function$;

CREATE OR REPLACE FUNCTION public.issue_4943_discover_enqueue_events(p_event_ids uuid[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  INSERT INTO public.serving_discover_queue (anchor_key)
  SELECT DISTINCT a.anchor_key
  FROM public.serving_discover_anchors a
  JOIN public.events e ON e.id = ANY(p_event_ids)
  WHERE a.last_requested_at > pg_catalog.now() - interval '1 day'
    AND (
      e.event_type NOT IN ('event', 'rsvp')
      OR e.is_online IS TRUE
      OR e.city = a.city_name
      OR (e.location_geo IS NOT NULL AND 6371.0 * 2.0 * pg_catalog.asin(pg_catalog.sqrt(
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[1] - a.lat) / 2.0), 2) +
           pg_catalog.cos(pg_catalog.radians(a.lat)) * pg_catalog.cos(pg_catalog.radians((e.location_geo)[1])) *
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians((e.location_geo)[0] - a.lng) / 2.0), 2))) <= 60)
      OR (e.venue_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.serving_discover_snapshots s
           WHERE s.anchor_key = a.anchor_key
             AND s.payload -> 'venues' @> jsonb_build_array(jsonb_build_object('venueId', e.venue_id))))
    )
    AND NOT EXISTS (SELECT 1 FROM public.serving_discover_queue q WHERE q.anchor_key = a.anchor_key);
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_discover_payload_kinds(text, text, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_next_boundary(jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4943_discover_enqueue_events(uuid[]) FROM PUBLIC, anon, authenticated;

COMMIT;
