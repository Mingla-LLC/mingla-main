-- #4995 — guests waiting for RSVP approval, and owners opening their own pass link.
--
-- 1. fetch_user_going_rsvps: pending guests don't get approved-only details.
--    A row whose RSVP is not approved returns no QR code, and, when the host
--    keeps the address back (issue_2489_address_withheld), no location_text
--    and no online_url. Approved rows are unchanged. Same signature and
--    return shape as 20281119014508 (verbatim otherwise), so CREATE OR REPLACE.
-- 2. issue_4995_rsvp_approval_audit: every change of event_rsvps.approval_status
--    (admin_set_rsvp_approval, biz_guest_roster_set_rsvp_approval,
--    host_bulk_approve_rsvps, host_set_rsvp_status,
--    business_set_rsvp_guest_status and any later writer) writes one
--    audit_log row: actor, RSVP id, from -> to. Best effort: a failed audit
--    insert is logged as a warning and never blocks the decision.
-- 3. issue_4995_claim_link_owner_view: for a signed-in caller, says whether the
--    purchase behind a claim link is already theirs (holder, or a contact this
--    account has proved) and which purchase to open. Service role only; the
--    claim-link function calls it after resolve_claim_link, which is unchanged,
--    so signed-out answers are unchanged.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. fetch_user_going_rsvps
-- ---------------------------------------------------------------------------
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
    CASE WHEN r.approval_status = 'approved' THEN r.qr_code ELSE NULL::text END AS qr_code,
    r.rsvp_status,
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
    CASE WHEN r.approval_status = 'approved' THEN g.qr_code ELSE NULL::text END AS qr_code,
    r.rsvp_status,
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

-- ---------------------------------------------------------------------------
-- 2. RSVP approval audit
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4995_rsvp_approval_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_brand uuid;
BEGIN
  BEGIN
    SELECT e.brand_id INTO v_brand FROM public.events e WHERE e.id = NEW.event_id;
    INSERT INTO public.audit_log (user_id, brand_id, event_id, action, target_type, target_id, before, after)
    VALUES (
      auth.uid(), v_brand, NEW.event_id, 'rsvp_approval_changed', 'event_rsvp', NEW.id,
      jsonb_build_object('approval_status', OLD.approval_status),
      jsonb_build_object('approval_status', NEW.approval_status)
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '#4995 rsvp approval audit not written for %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4995_rsvp_approval_audit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_issue_4995_rsvp_approval_audit ON public.event_rsvps;
CREATE TRIGGER trg_issue_4995_rsvp_approval_audit
  AFTER UPDATE OF approval_status ON public.event_rsvps
  FOR EACH ROW
  WHEN (OLD.approval_status IS DISTINCT FROM NEW.approval_status)
  EXECUTE FUNCTION public.issue_4995_rsvp_approval_audit();

-- ---------------------------------------------------------------------------
-- 3. Claim link: is the purchase behind it already the caller's?
-- ---------------------------------------------------------------------------
-- p_code is the claim code resolve_claim_link answered with (for a handoff
-- link that is the parent claim code). Answers {} for an unknown code or no
-- caller, else {ownedByCaller, ownedKind, ownedId}: ownedKind/ownedId name the
-- Purchases route (rsvp: the guest id for a plus-one, else the RSVP id;
-- order: the order id, or the ticket id for a sent ticket).
CREATE OR REPLACE FUNCTION public.issue_4995_claim_link_owner_view(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_link public.claim_links%ROWTYPE;
  v_subject jsonb;
  v_holder uuid;
  v_kind text;
  v_id uuid;
  v_owned boolean;
BEGIN
  IF p_user_id IS NULL THEN RETURN '{}'::jsonb; END IF;
  SELECT * INTO v_link FROM public.claim_links
   WHERE code = upper(btrim(coalesce(p_code, ''))) AND purpose = 'claim'
     AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;

  CASE v_link.subject_kind
    WHEN 'order' THEN
      SELECT o.buyer_user_id INTO v_holder FROM public.orders o WHERE o.id = v_link.subject_id;
      v_kind := 'order'; v_id := v_link.subject_id;
    WHEN 'ticket' THEN
      SELECT CASE WHEN t.transfer_state = 'claimed' THEN t.holder_user_id END
        INTO v_holder FROM public.tickets t WHERE t.id = v_link.subject_id;
      v_kind := 'order'; v_id := v_link.subject_id;
    WHEN 'rsvp' THEN
      SELECT r.user_id INTO v_holder FROM public.event_rsvps r WHERE r.id = v_link.subject_id;
      v_kind := 'rsvp'; v_id := v_link.subject_id;
    WHEN 'rsvp_guest' THEN
      SELECT CASE WHEN g.claimed_at IS NOT NULL THEN g.matched_user_id END
        INTO v_holder FROM public.event_rsvp_guests g WHERE g.id = v_link.subject_id;
      v_kind := 'rsvp'; v_id := v_link.subject_id;
    ELSE
      v_kind := NULL; v_id := NULL;
  END CASE;

  v_owned := v_holder IS NOT DISTINCT FROM p_user_id AND v_holder IS NOT NULL;
  IF NOT v_owned THEN
    v_subject := CASE WHEN v_link.subject_kind = 'ticket'
      THEN public.issue_4063_ticket_claim_subject(v_link.subject_id)
      ELSE public.issue_4063_claim_subject(v_link.subject_kind, v_link.subject_id)
      END;
    v_owned := v_subject IS NOT NULL AND public.account_owns_contact(
      p_user_id, nullif(v_subject->>'email', ''), nullif(v_subject->>'phone', ''));
  END IF;

  RETURN jsonb_build_object(
    'ownedByCaller', coalesce(v_owned, false),
    'ownedKind', CASE WHEN coalesce(v_owned, false) THEN v_kind END,
    'ownedId', CASE WHEN coalesce(v_owned, false) THEN v_id END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4995_claim_link_owner_view(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4995_claim_link_owner_view(text, uuid) TO service_role;

COMMIT;
