-- #4764 — a guest whose RSVP event was cancelled still read "Going" with a
-- "Valid" pass in Explorer. The door already refuses that pass (biz_rsvp_scan
-- answers 'revoked'); the guest's own lists never said so.
--
-- Both reads behind Explorer's Purchases and Calendar now answer
-- rsvp_status = 'cancelled' and no pass code for an RSVP to a cancelled event:
--   fetch_user_going_rsvps   the account's own RSVPs and claimed plus-ones
--   pg_my_shared_purchases   RSVPs shared with the account
-- The row stays listed. Installed apps already print an RSVP's status and draw
-- a pass only from its code, so they are corrected without an app update.
-- The guest's stored answer (event_rsvps.rsvp_status) is not touched.
--
-- Same signatures and return shapes, otherwise verbatim from 20290314000100
-- and 20290319104995, so CREATE OR REPLACE keeps every grant. No data changes.

BEGIN;

CREATE OR REPLACE FUNCTION public.fetch_user_going_rsvps(p_user_id uuid)
RETURNS TABLE(rsvp_id uuid, guest_id uuid, role text, qr_code text, rsvp_status text, approval_status text, plus_count integer, display_name text, invited_by text, event_id uuid, event_title text, event_slug text, cover_media_url text, timezone text, location_text text, is_online boolean, online_url text, brand_id uuid, brand_slug text, brand_name text, master_start_at timestamp with time zone, master_end_at timestamp with time zone, created_at timestamp with time zone, cover_media_type text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- ORCH-1392: self-scope gate. anon is revoked at the grant layer; an
  -- authenticated caller may only read their OWN rows. service_role
  -- (auth.uid() IS NULL) is the trusted edge-function path and bypasses.
  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    r.id          AS rsvp_id,
    NULL::uuid    AS guest_id,
    'primary'     AS role,
    -- #4995: the pass code exists only once the host approves.
    CASE WHEN r.approval_status = 'approved' AND NOT v.cancelled THEN r.qr_code ELSE NULL::text END AS qr_code,
    -- #4764: the event's cancellation, in the status every installed app shows.
    CASE WHEN v.cancelled THEN 'cancelled' ELSE r.rsvp_status END AS rsvp_status,
    r.approval_status,
    r.plus_count,
    COALESCE(NULLIF(btrim(pr.display_name), ''), NULLIF(r.guest_name, 'Guest'), r.guest_name) AS display_name,
    NULL::text    AS invited_by,
    e.id          AS event_id,
    e.title       AS event_title,
    e.slug        AS event_slug,
    e.cover_media_url,
    e.timezone,
    -- #4995: a withheld address stays withheld until the host approves.
    CASE
      WHEN r.approval_status <> 'approved' AND public.issue_2489_address_withheld(e.theme)
        THEN NULL::text
      ELSE e.location_text
    END           AS location_text,
    e.is_online,
    CASE
      WHEN r.approval_status <> 'approved' AND public.issue_2489_address_withheld(e.theme)
        THEN NULL::text
      ELSE e.online_url
    END           AS online_url,
    b.id          AS brand_id,
    b.slug        AS brand_slug,
    b.name        AS brand_name,
    ed.start_at   AS master_start_at,
    ed.end_at     AS master_end_at,
    r.created_at,
    e.cover_media_type
  FROM public.event_rsvps r
  JOIN public.events e ON e.id = r.event_id
  JOIN public.brands b ON b.id = e.brand_id
  CROSS JOIN LATERAL (SELECT e.status IS NOT DISTINCT FROM 'cancelled' AS cancelled) v
  LEFT JOIN public.event_dates ed ON ed.event_id = e.id AND ed.is_master = true
  LEFT JOIN public.profiles pr ON pr.id = r.user_id
  WHERE r.user_id = p_user_id
    AND r.rsvp_status = 'going'
    AND r.approval_status IN ('approved', 'pending')
    AND e.deleted_at IS NULL

  UNION ALL

  SELECT
    r.id          AS rsvp_id,
    g.id          AS guest_id,
    'guest'       AS role,
    -- #4995: the plus-one's pass follows the party's approval.
    CASE WHEN r.approval_status = 'approved' AND NOT v.cancelled THEN g.qr_code ELSE NULL::text END AS qr_code,
    -- #4764: the event's cancellation, in the status every installed app shows.
    CASE WHEN v.cancelled THEN 'cancelled' ELSE r.rsvp_status END AS rsvp_status,
    r.approval_status,
    r.plus_count,
    -- #4508 P3-7: the 1.11 display name (a number-only guest has no name).
    public.rsvp_guest_display_name(g.id) AS display_name,
    COALESCE((SELECT n.label FROM public.rsvp_guest_inviter_names(g.id) n), r.guest_name) AS invited_by,
    e.id          AS event_id,
    e.title       AS event_title,
    e.slug        AS event_slug,
    e.cover_media_url,
    e.timezone,
    CASE
      WHEN r.approval_status <> 'approved' AND public.issue_2489_address_withheld(e.theme)
        THEN NULL::text
      ELSE e.location_text
    END           AS location_text,
    e.is_online,
    CASE
      WHEN r.approval_status <> 'approved' AND public.issue_2489_address_withheld(e.theme)
        THEN NULL::text
      ELSE e.online_url
    END           AS online_url,
    b.id          AS brand_id,
    b.slug        AS brand_slug,
    b.name        AS brand_name,
    ed.start_at   AS master_start_at,
    ed.end_at     AS master_end_at,
    g.created_at,
    e.cover_media_type
  FROM public.event_rsvp_guests g
  JOIN public.event_rsvps r ON r.id = g.rsvp_id
  JOIN public.events e ON e.id = r.event_id
  JOIN public.brands b ON b.id = e.brand_id
  CROSS JOIN LATERAL (SELECT e.status IS NOT DISTINCT FROM 'cancelled' AS cancelled) v
  LEFT JOIN public.event_dates ed ON ed.event_id = e.id AND ed.is_master = true
  LEFT JOIN public.profiles pg ON pg.id = g.matched_user_id
  WHERE g.matched_user_id = p_user_id
    -- K: a plus-one's pass is theirs only once claimed.
    AND g.claimed_at IS NOT NULL
    AND r.rsvp_status = 'going'
    AND r.approval_status IN ('approved', 'pending')
    AND e.deleted_at IS NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.fetch_user_going_rsvps(p_user_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fetch_user_going_rsvps(p_user_id uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pg_my_shared_purchases()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_items jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  -- Orders: event facts, unsent tickets with their QR, and state. Never the
  -- buyer's name, email, phone, card, amounts or intake answers.
  SELECT v_items || coalesce(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT o.created_at, jsonb_build_object(
        'kind', 'order', 'sourceId', o.id, 'orderId', o.id,
        'role', 'shared', 'sharedWithAnotherAccount', true,
        'sharedAt', coalesce(s.reshared_at, s.created_at),
        'eventId', e.id, 'eventSlug', e.slug, 'title', e.title,
        'offeringType', e.event_type,
        'coverMediaUrl', e.cover_media_url, 'coverMediaType', e.cover_media_type,
        'timezone', e.timezone, 'locationText', e.location_text,
        'city', e.city, 'isOnline', e.is_online, 'onlineUrl', e.online_url,
        'brand', jsonb_build_object('id', b.id, 'slug', b.slug, 'name', b.name),
        'eventDateId', o.event_date_id, 'bookedStartAt', o.booked_start_at,
        'eventDates', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'id', d.id, 'startAt', d.start_at, 'endAt', d.end_at,
            'isMaster', d.is_master) ORDER BY d.start_at, d.id)
            FROM public.event_dates d WHERE d.event_id = e.id), '[]'::jsonb),
        'paymentStatus', o.payment_status, 'cancelledAt', o.cancelled_at,
        'source', CASE
          WHEN o.source = 'comp'
            OR public.issue_4271_is_door_order(o.source, o.door_payment_method)
            THEN 'door'
          ELSE 'purchase' END,
        'createdAt', o.created_at,
        'tickets', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'id', t.id, 'ticketIndex', t.ticket_index,
            'ticketTypeId', t.ticket_type_id, 'ticketTypeName', tt.name,
            'status', t.status, 'approvalStatus', t.approval_status,
            'transferState', t.transfer_state,
            'qrCode', CASE WHEN t.holder_user_id IS NULL THEN t.qr_code END,
            'eventDateIds', coalesce((
              SELECT jsonb_agg(ted.event_date_id ORDER BY ted.event_date_id)
                FROM public.ticket_event_dates ted WHERE ted.ticket_id = t.id),
              '[]'::jsonb)
          ) ORDER BY t.ticket_index)
            FROM (
              SELECT x.*, row_number() OVER (ORDER BY x.created_at, x.id)::integer
                       AS ticket_index
                FROM public.tickets x WHERE x.order_id = o.id
            ) t
            LEFT JOIN public.ticket_types tt ON tt.id = t.ticket_type_id),
          '[]'::jsonb)
      ) AS item
        FROM public.purchase_shared_holders s
        JOIN public.orders o ON s.kind = 'order' AND o.id = s.source_id
        JOIN public.events e ON e.id = o.event_id AND e.deleted_at IS NULL
        JOIN public.brands b ON b.id = e.brand_id
       WHERE s.user_id = v_uid AND s.revoked_at IS NULL
         AND public.issue_4473_holder_proves('order', o.id, v_uid)
    ) orders_x;

  -- RSVP primaries: the pass QR and state. Never the guest's name or contact.
  SELECT v_items || coalesce(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT r.created_at, jsonb_build_object(
        'kind', 'rsvp', 'sourceId', r.id, 'rsvpId', r.id,
        'role', 'shared', 'sharedWithAnotherAccount', true,
        'sharedAt', coalesce(s.reshared_at, s.created_at),
        'eventId', e.id, 'eventSlug', e.slug, 'title', e.title,
        'offeringType', 'rsvp',
        'coverMediaUrl', e.cover_media_url, 'coverMediaType', e.cover_media_type,
        'timezone', coalesce(master.timezone, e.timezone),
        'locationText', CASE
          WHEN public.issue_2489_address_withheld(e.theme)
               AND (r.rsvp_status = 'going' AND r.approval_status = 'approved') IS NOT TRUE
            THEN NULL ELSE e.location_text END, 'city', e.city,
        'brand', jsonb_build_object('id', b.id, 'slug', b.slug, 'name', b.name),
        'startsAt', master.start_at, 'endsAt', master.end_at,
        'rsvpStatus', CASE WHEN e.status = 'cancelled' THEN 'cancelled' ELSE r.rsvp_status END, 'approvalStatus', r.approval_status,
        'quantity', 1 + coalesce(r.plus_count, 0),
        'qrCode', CASE WHEN r.approval_status = 'approved' AND e.status IS DISTINCT FROM 'cancelled' THEN r.qr_code END, 'checkedIn', r.checked_in_at IS NOT NULL,
        'createdAt', r.created_at
      ) AS item
        FROM public.purchase_shared_holders s
        JOIN public.event_rsvps r ON s.kind = 'rsvp' AND r.id = s.source_id
        JOIN public.events e ON e.id = r.event_id AND e.deleted_at IS NULL
        JOIN public.brands b ON b.id = e.brand_id
        LEFT JOIN LATERAL (
          SELECT d.start_at, d.end_at, d.timezone FROM public.event_dates d
           WHERE d.event_id = e.id AND d.is_master IS TRUE
           ORDER BY d.start_at, d.id LIMIT 1
        ) master ON true
       WHERE s.user_id = v_uid AND s.revoked_at IS NULL
         AND public.issue_4473_holder_proves('rsvp', r.id, v_uid)
    ) rsvps_x;

  -- RSVP plus-ones.
  SELECT v_items || coalesce(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT g.created_at, jsonb_build_object(
        'kind', 'rsvp_guest', 'sourceId', g.id, 'rsvpId', r.id,
        'role', 'shared', 'sharedWithAnotherAccount', true,
        'sharedAt', coalesce(s.reshared_at, s.created_at),
        'eventId', e.id, 'eventSlug', e.slug, 'title', e.title,
        'offeringType', 'rsvp',
        'coverMediaUrl', e.cover_media_url, 'coverMediaType', e.cover_media_type,
        'timezone', coalesce(master.timezone, e.timezone),
        'locationText', CASE
          WHEN public.issue_2489_address_withheld(e.theme)
               AND (r.rsvp_status = 'going' AND r.approval_status = 'approved') IS NOT TRUE
            THEN NULL ELSE e.location_text END, 'city', e.city,
        'brand', jsonb_build_object('id', b.id, 'slug', b.slug, 'name', b.name),
        'startsAt', master.start_at, 'endsAt', master.end_at,
        'rsvpStatus', CASE WHEN e.status = 'cancelled' THEN 'cancelled' ELSE r.rsvp_status END, 'approvalStatus', r.approval_status,
        'quantity', 1,
        'qrCode', CASE WHEN r.approval_status = 'approved' AND e.status IS DISTINCT FROM 'cancelled' THEN g.qr_code END, 'checkedIn', g.checked_in_at IS NOT NULL,
        'createdAt', g.created_at
      ) AS item
        FROM public.purchase_shared_holders s
        JOIN public.event_rsvp_guests g ON s.kind = 'rsvp_guest' AND g.id = s.source_id
        JOIN public.event_rsvps r ON r.id = g.rsvp_id
        JOIN public.events e ON e.id = r.event_id AND e.deleted_at IS NULL
        JOIN public.brands b ON b.id = e.brand_id
        LEFT JOIN LATERAL (
          SELECT d.start_at, d.end_at, d.timezone FROM public.event_dates d
           WHERE d.event_id = e.id AND d.is_master IS TRUE
           ORDER BY d.start_at, d.id LIMIT 1
        ) master ON true
       WHERE s.user_id = v_uid AND s.revoked_at IS NULL
         AND public.issue_4473_holder_proves('rsvp_guest', g.id, v_uid)
    ) guests_x;

  -- Reservations: venue, time, party size, state. Never notes or fees.
  SELECT v_items || coalesce(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT r.created_at, jsonb_build_object(
        'kind', 'reservation', 'sourceId', r.id, 'reservationId', r.id,
        'role', 'shared', 'sharedWithAnotherAccount', true,
        'sharedAt', coalesce(s.reshared_at, s.created_at),
        'venueId', r.venue_id, 'venueName', vl.name, 'title', vl.name,
        'offeringType', 'venue',
        'startsAt', r.reserved_for, 'partySize', r.party_size,
        'status', r.status,
        'timezone', CASE WHEN vac.iana_timezone_source = 'default' THEN NULL
          ELSE vac.iana_timezone END,
        'createdAt', r.created_at
      ) AS item
        FROM public.purchase_shared_holders s
        JOIN public.reservations r ON s.kind = 'reservation' AND r.id = s.source_id
        LEFT JOIN public.venue_listings vl ON vl.id = r.venue_id
        LEFT JOIN public.venue_availability_config vac ON vac.venue_id = r.venue_id
       WHERE s.user_id = v_uid AND s.revoked_at IS NULL
         AND public.issue_4473_holder_proves('reservation', r.id, v_uid)
    ) reservations_x;

  -- Stay groups: venue, reference and state. Never the guest snapshot or totals.
  SELECT v_items || coalesce(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT g.created_at, jsonb_build_object(
        'kind', 'stay_group', 'sourceId', g.id, 'stayGroupId', g.id,
        'role', 'shared', 'sharedWithAnotherAccount', true,
        'sharedAt', coalesce(s.reshared_at, s.created_at),
        'venueId', g.venue_id, 'venueName', vl.name, 'title', vl.name,
        'offeringType', 'stay',
        'publicReference', g.public_reference, 'state', g.state, 'mode', g.mode,
        'createdAt', g.created_at
      ) AS item
        FROM public.purchase_shared_holders s
        JOIN public.stay_reservation_groups g ON s.kind = 'stay_group' AND g.id = s.source_id
        LEFT JOIN public.venue_listings vl ON vl.id = g.venue_id
       WHERE s.user_id = v_uid AND s.revoked_at IS NULL
         AND public.issue_4473_holder_proves('stay_group', g.id, v_uid)
    ) stays_x;

  -- Food and drink orders: venue, pickup code, item count and state. Never amounts.
  SELECT v_items || coalesce(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT vo.created_at, jsonb_build_object(
        'kind', 'venue_order', 'sourceId', vo.id, 'venueOrderId', vo.id,
        'role', 'shared', 'sharedWithAnotherAccount', true,
        'sharedAt', coalesce(s.reshared_at, s.created_at),
        'venueId', vo.venue_id, 'venueName', vl.name, 'title', vl.name,
        'offeringType', 'food',
        'pickupCode', vo.pickup_code,
        'orderLabel', CASE WHEN btrim(coalesce(vo.pickup_code, '')) <> ''
          THEN 'Order #' || vo.pickup_code
          ELSE 'Order ' || upper(substr(replace(vo.id::text, '-', ''), 1, 8)) END,
        'paymentStatus', vo.payment_status,
        'fulfillmentStatus', vo.fulfillment_status,
        'quantity', coalesce((SELECT sum(i.quantity)::integer
          FROM public.venue_order_items i WHERE i.venue_order_id = vo.id), 0),
        'createdAt', vo.created_at
      ) AS item
        FROM public.purchase_shared_holders s
        JOIN public.venue_orders vo ON s.kind = 'venue_order' AND vo.id = s.source_id
        LEFT JOIN public.venue_listings vl ON vl.id = vo.venue_id
       WHERE s.user_id = v_uid AND s.revoked_at IS NULL
         AND public.issue_4473_holder_proves('venue_order', vo.id, v_uid)
    ) venue_orders_x;

  RETURN v_items;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.pg_my_shared_purchases() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pg_my_shared_purchases() TO authenticated, service_role;

COMMIT;
