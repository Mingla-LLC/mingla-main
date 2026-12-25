-- #4995: an address the host withholds reaches only guests who are Going and
-- approved, in RSVP messages and on RSVPs shared with a second account too.
-- rsvp_prepare_notification: venueLine leaves the payload otherwise (pending,
-- Maybe, waitlisted, can't go, declined). A public address is unchanged.
-- pg_my_shared_purchases: same rule for RSVP rows, and no pass code before
-- approval. Same signatures, owners and grants.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.rsvp_prepare_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_guest public.event_rsvp_guests%ROWTYPE;
  v_primary public.event_rsvps%ROWTYPE;
  v_enrich jsonb := '{}'::jsonb;
  v_address_withheld boolean;
BEGIN
  SELECT * INTO v_primary
    FROM public.event_rsvps
   WHERE id = NEW.rsvp_id;
  -- #4995: an address the host withholds travels only with a Going RSVP the
  -- host has approved. Unknown event or state: withheld.
  SELECT public.issue_2489_address_withheld(event.theme)
         AND (v_primary.rsvp_status = 'going'
              AND v_primary.approval_status = 'approved') IS NOT TRUE
    INTO v_address_withheld
    FROM public.events AS event
   WHERE event.id = v_primary.event_id;
  v_address_withheld := coalesce(v_address_withheld, true);
  SELECT * INTO v_guest
    FROM public.event_rsvp_guests
   WHERE rsvp_id = NEW.rsvp_id
     AND (
       id::text = nullif(NEW.payload->>'guestId','')
       OR qr_code = nullif(NEW.payload->>'qrCode','')
       OR lower(email) = lower(coalesce(NEW.recipient, ''))
     )
   ORDER BY CASE
     WHEN id::text = nullif(NEW.payload->>'guestId','') THEN 0
     ELSE 1
   END
   LIMIT 1;

  IF (NEW.payload->>'role') = 'guest' THEN
    NEW.payload := NEW.payload || jsonb_strip_nulls(jsonb_build_object(
      'entityId', v_guest.id,
      'guestId', v_guest.id,
      'recipientName', v_guest.name,
      'recipientEmail', v_guest.email,
      'recipientPhone', v_guest.phone,
      'matchedUserId', v_guest.matched_user_id,
      'recoveryCreatedAt', v_guest.pass_recovery_token_created_at
    ));
  ELSE
    NEW.payload := NEW.payload || jsonb_strip_nulls(jsonb_build_object(
      'entityId', v_primary.id,
      'recipientName', v_primary.guest_name,
      'recipientEmail', v_primary.guest_email,
      'recipientPhone', v_primary.guest_phone,
      'primaryUserId', v_primary.user_id,
      'recoveryCreatedAt', v_primary.pass_recovery_token_created_at
    ));
  END IF;

  -- Keep the pre-#4063 payload byte-for-byte compatible until the reviewed
  -- message bundle is live and the release switch is deliberately enabled.
  -- #4422: the RSVP-only switch enriches RSVP rows without changing ticket,
  -- reservation or food-order messages (they stay on messages_v2).
  IF NOT (public.issue_4063_switch_on('messages_v2')
          OR public.issue_4063_switch_on('rsvp_messages_v2')) THEN
    IF v_address_withheld THEN
      NEW.payload := NEW.payload - 'venueLine';
    END IF;
    RETURN NEW;
  END IF;

  SELECT jsonb_strip_nulls(jsonb_build_object(
    'eventId', event.id,
    'eventName', event.title,
    'brandName', brand.name,
    'brandContactEmail', brand.contact_email,
    'eventStartAt', master_date.start_at,
    'eventEndAt', master_date.end_at,
    'eventTimezone', coalesce(master_date.timezone, event.timezone),
    'venueLine', event.location_text,
    'leadName', CASE
      WHEN (NEW.payload->>'role') = 'guest' THEN v_primary.guest_name
      ELSE NULL
    END,
    'claimed', CASE
      WHEN (NEW.payload->>'role') = 'guest'
        THEN v_guest.matched_user_id IS NOT NULL
      ELSE v_primary.user_id IS NOT NULL
    END,
    -- #4422: why this guest holds a pass, for the text that tells them.
    'passReason', CASE
      WHEN NEW.template_key = 'rsvp_waitlist_promoted' THEN 'spot_opened'
      WHEN NEW.template_key = 'rsvp_approved'
        OR (NEW.template_key = 'rsvp_pass' AND event.rsvp_approval_mode = 'manual')
        THEN 'approved'
      ELSE 'going'
    END,
    -- #4422: the live public page (host.usemingla.com), never usemingla.com/e/.
    'eventUrl', CASE
      WHEN brand.slug IS NOT NULL AND event.slug IS NOT NULL
        THEN 'https://host.usemingla.com/e/' || brand.slug || '/' || event.slug
      ELSE NULL
    END,
    'eventLastEndAt', last_date.last_end_at,
    'qrCode', CASE
      WHEN (NEW.payload->>'role') = 'guest' THEN v_guest.qr_code
      ELSE v_primary.qr_code
    END
  ))
    INTO v_enrich
    FROM public.events AS event
    JOIN public.brands AS brand ON brand.id = event.brand_id
    LEFT JOIN LATERAL (
      SELECT date.start_at, date.end_at, date.timezone
        FROM public.event_dates AS date
       WHERE date.event_id = event.id
         AND date.is_master
       ORDER BY date.start_at, date.id
       LIMIT 1
    ) AS master_date ON true
    LEFT JOIN LATERAL (
      SELECT max(coalesce(date.end_at, date.start_at)) AS last_end_at
        FROM public.event_dates AS date
       WHERE date.event_id = event.id
         AND date.cancelled_at IS NULL
    ) AS last_date ON true
   WHERE event.id = v_primary.event_id;

  -- Existing payload keys are caller-owned and win over canonical enrichment.
  NEW.payload := coalesce(v_enrich, '{}'::jsonb) || NEW.payload;
  -- #4995: last, so neither the enrichment nor a caller's key can add it back.
  IF v_address_withheld THEN
    NEW.payload := NEW.payload - 'venueLine';
  END IF;
  RETURN NEW;
END;
$function$;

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
        'rsvpStatus', r.rsvp_status, 'approvalStatus', r.approval_status,
        'quantity', 1 + coalesce(r.plus_count, 0),
        'qrCode', CASE WHEN r.approval_status = 'approved' THEN r.qr_code END, 'checkedIn', r.checked_in_at IS NOT NULL,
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
        'rsvpStatus', r.rsvp_status, 'approvalStatus', r.approval_status,
        'quantity', 1,
        'qrCode', CASE WHEN r.approval_status = 'approved' THEN g.qr_code END, 'checkedIn', g.checked_in_at IS NOT NULL,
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

-- Both now call the shared address-privacy gate, so both are declared carriers
-- (#2489 SC-25 / #3081). Lanes that skip #2489 have no table; no-op there.
DO $register$
BEGIN
  IF to_regclass('public.issue_2489_gate_carriers') IS NOT NULL THEN
    INSERT INTO public.issue_2489_gate_carriers (object_name, object_kind) VALUES
      ('rsvp_prepare_notification', 'function'),
      ('pg_my_shared_purchases', 'function')
    ON CONFLICT (object_name) DO NOTHING;
  END IF;
END
$register$;
COMMIT;
