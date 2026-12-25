-- #4995: the plus-one invite link follows the same rule as RSVP messages and
-- shared RSVPs. rsvp_guest_resolve returns a withheld address only while the
-- RSVP is Going and approved. A public address is unchanged. Same signature,
-- owner and grants.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.rsvp_guest_resolve(p_code text, p_viewer uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_guest public.event_rsvp_guests%ROWTYPE;
  v_rsvp public.event_rsvps%ROWTYPE;
  v_event record;
  v_inviter record;
  v_status text;
  v_public boolean;
BEGIN
  IF upper(btrim(coalesce(p_code, ''))) !~ '^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  SELECT * INTO v_guest FROM public.event_rsvp_guests
   WHERE id = public.rsvp_guest_for_code(p_code);
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.rsvp_guest_released_codes rc
                WHERE rc.claim_code = upper(btrim(p_code)))
    THEN RETURN jsonb_build_object('status', 'released'); END IF;
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  SELECT * INTO v_rsvp FROM public.event_rsvps WHERE id = v_guest.rsvp_id;
  SELECT e.id, e.title, e.slug, e.status, e.deleted_at, e.location_text, e.visibility,
         e.timezone, e.cover_media_url, e.cover_media_type, e.theme,
         b.name AS brand_name, b.slug AS brand_slug,
         md.start_at, md.end_at, md.timezone AS date_timezone
    INTO v_event
    FROM public.events e
    JOIN public.brands b ON b.id = e.brand_id
    LEFT JOIN LATERAL (
      SELECT d.start_at, d.end_at, d.timezone FROM public.event_dates d
       WHERE d.event_id = e.id AND d.is_master IS TRUE
       ORDER BY d.start_at, d.id LIMIT 1
    ) md ON true
   WHERE e.id = v_rsvp.event_id;
  SELECT * INTO v_inviter FROM public.rsvp_guest_inviter_names(v_guest.id);
  -- C5: the cover only for an event whose page the public can open (the same
  -- gate the public event page uses), and only an image.
  v_public := public.pg_offering_passes_visibility_gate(v_event.id, 'direct');

  v_status := CASE
    WHEN v_event.deleted_at IS NOT NULL OR v_event.status NOT IN ('scheduled', 'live')
      OR coalesce(v_event.end_at, v_event.start_at) < now() THEN 'ended'
    WHEN v_rsvp.rsvp_status <> 'going' OR v_rsvp.approval_status <> 'approved' THEN 'not_eligible'
    WHEN v_guest.claimed_at IS NOT NULL THEN 'claimed'
    ELSE 'open'
  END;

  RETURN jsonb_build_object(
    'status', v_status,
    'guestId', v_guest.id,
    'rsvpId', v_rsvp.id,
    'inviterName', coalesce(v_inviter.label, 'A friend'),
    'inviterFirstName', v_inviter.first_name,
    'inviterHasAccount', v_inviter.inviter_user_id IS NOT NULL,
    'phoneLast4', CASE WHEN v_guest.added_from_friend OR v_guest.phone IS NULL THEN NULL
      ELSE right(regexp_replace(v_guest.phone, '\D', '', 'g'), 4) END,
    'claimedByViewer', p_viewer IS NOT NULL AND v_guest.claimed_at IS NOT NULL
      AND v_guest.matched_user_id = p_viewer,
    'viewerCanClaim', p_viewer IS NOT NULL AND v_status = 'open'
      AND p_viewer IS DISTINCT FROM v_rsvp.user_id
      AND p_viewer IS DISTINCT FROM v_inviter.inviter_user_id
      AND CASE WHEN v_guest.added_from_friend THEN v_guest.matched_user_id = p_viewer
        ELSE public.account_owns_contact(p_viewer, NULL, v_guest.phone) END,
    'viewerIsInviter', p_viewer IS NOT NULL
      AND (p_viewer = v_rsvp.user_id OR p_viewer = v_inviter.inviter_user_id),
    'event', jsonb_build_object(
      'id', v_event.id,
      'title', v_event.title,
      'startsAt', v_event.start_at,
      'endsAt', v_event.end_at,
      'timezone', coalesce(v_event.date_timezone, v_event.timezone),
      -- #4995: a withheld address stays out until the party is Going and approved.
      'venueLine', CASE
        WHEN public.issue_2489_address_withheld(v_event.theme)
             AND (v_rsvp.rsvp_status = 'going' AND v_rsvp.approval_status = 'approved') IS NOT TRUE
          THEN NULL ELSE v_event.location_text END,
      'brandName', v_event.brand_name,
      'eventUrl', CASE WHEN v_event.brand_slug IS NOT NULL AND v_event.slug IS NOT NULL
        THEN 'https://host.usemingla.com/e/' || v_event.brand_slug || '/' || v_event.slug END,
      'coverImageUrl', CASE WHEN v_public
          AND NULLIF(btrim(coalesce(v_event.cover_media_url, '')), '') IS NOT NULL
          AND coalesce(v_event.cover_media_type, 'image') = 'image'
        THEN v_event.cover_media_url END
    )
  );
END;
$function$;
-- The #4508 grants, restated: a lane that skips #4508 creates the function here,
-- with Postgres's default PUBLIC execute.
REVOKE ALL ON FUNCTION public.rsvp_guest_resolve(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_guest_resolve(text, uuid) TO service_role;

-- It now calls the shared address-privacy gate, so it is a declared carrier
-- (#2489 SC-25 / #3081). Lanes that skip #2489 have no table; no-op there.
DO $register$
BEGIN
  IF to_regclass('public.issue_2489_gate_carriers') IS NOT NULL THEN
    INSERT INTO public.issue_2489_gate_carriers (object_name, object_kind) VALUES
      ('rsvp_guest_resolve', 'function')
    ON CONFLICT (object_name) DO NOTHING;
  END IF;
END
$register$;
COMMIT;
