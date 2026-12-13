-- #4764 contacts track, server S1 + S2: the per-person invite link is checked,
-- and a Guest list only (private) RSVP opens only for the people it invited.
--
--   S1  private.issue_4764_invite_admission  one owner for "may this caller RSVP
--       to this private RSVP": owner/staff, an invitee whose account is linked to
--       an active invite, or an invite link whose bound contact the signed-in
--       account has proved (the #4508 Bring-a-friend proof, account_owns_contact).
--       The edge hashes the link with the existing offering-invite pepper; raw
--       links and the pepper never reach SQL.
--   S1  issue_4764_rsvp_invite_gate      BEFORE INSERT on event_rsvps: a new
--       RSVP on a private RSVP event is refused unless admitted. The edge passes
--       the link hash as the x-mingla-invite-token-hash request header on the
--       service-role submit call (submit RPCs are service_role only).
--   S1  issue_4764_rsvp_invite_link      AFTER INSERT: an RSVP admitted by a
--       link joins the invitee's Book person with link_method='invite_token', so
--       the #3281 roster moves that row Not responded -> Going (no new roster
--       state, no parallel roster).
--   S2  biz_offering_invite_open_v1           service_role: the RSVP page payload
--       for a private RSVP, opened by a valid link. Same shape as
--       pg_public_rsvp_by_slug, generated from its live body so the two never
--       drift; pg_public_rsvp_by_slug itself is unchanged (U-04 still empty).
--   S1  biz_rsvp_invite_admission_v1          service_role: the same verdict,
--       read before submit so the page can say why.
--
-- Ticketed Guest list only stays locked (C2, #1931): every gate here is
-- event_type='rsvp' only.
--
-- Invariant I-4764-PRIVATE-RSVP-INVITE-ONLY (declared in
-- __tests__/issue_4764_invite_links_and_guest_list_only.pg17.test.sql): a new
-- event_rsvps row on a private RSVP exists only for owner/staff or an admitted
-- invitee.

CREATE OR REPLACE FUNCTION private.issue_4764_invite_admission(
  p_event_id uuid,
  p_user_id uuid,
  p_token_hash text
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_event public.events%ROWTYPE;
  v_invite uuid;
  v_token_user uuid;
  v_contact uuid;
  v_channel text;
  v_value text;
BEGIN
  SELECT * INTO v_event FROM public.events WHERE id = p_event_id;
  IF NOT FOUND OR v_event.event_type <> 'rsvp' OR v_event.visibility <> 'private' THEN
    RETURN jsonb_build_object('admitted', true, 'reason', 'not_guest_list_only');
  END IF;

  IF p_user_id IS NOT NULL
     AND public.biz_brand_effective_rank(v_event.brand_id, p_user_id) > 0 THEN
    RETURN jsonb_build_object('admitted', true, 'reason', 'owner_or_staff');
  END IF;

  IF p_token_hash IS NOT NULL AND p_token_hash ~ '^[0-9a-f]{64}$' THEN
    SELECT t.invite_id, t.linked_user_id, t.contact_method_id
      INTO v_invite, v_token_user, v_contact
      FROM public.brand_offering_invite_tokens t
      JOIN public.brand_offering_invites i ON i.id = t.invite_id
     WHERE t.token_hash = p_token_hash
       AND t.revoked_at IS NULL
       AND t.expires_at > now()
       AND i.event_id = p_event_id
       AND i.status = 'active'
       AND i.superseded_by_invite_id IS NULL;
    IF v_invite IS NOT NULL THEN
      IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('admitted', false, 'reason', 'sign_in_required', 'inviteId', v_invite);
      END IF;
      IF v_token_user IS NOT NULL THEN
        IF v_token_user = p_user_id THEN
          RETURN jsonb_build_object('admitted', true, 'reason', 'invite_link', 'inviteId', v_invite);
        END IF;
        RETURN jsonb_build_object('admitted', false, 'reason', 'invite_not_yours');
      END IF;
      SELECT c.channel, c.normalized_value INTO v_channel, v_value
        FROM public.brand_person_contact_methods c
       WHERE c.id = v_contact AND c.record_state = 'active';
      IF v_channel = 'phone' AND public.account_owns_contact(p_user_id, NULL, v_value) THEN
        RETURN jsonb_build_object('admitted', true, 'reason', 'invite_link', 'inviteId', v_invite);
      END IF;
      IF v_channel = 'email' AND public.account_owns_contact(p_user_id, v_value, NULL) THEN
        RETURN jsonb_build_object('admitted', true, 'reason', 'invite_link', 'inviteId', v_invite);
      END IF;
      RETURN jsonb_build_object('admitted', false, 'reason', 'invite_not_yours');
    END IF;
  END IF;

  IF p_user_id IS NOT NULL THEN
    SELECT i.id INTO v_invite
      FROM public.brand_offering_invites i
      JOIN public.brand_people p ON p.id = i.brand_person_id
     WHERE i.event_id = p_event_id
       AND i.status = 'active'
       AND i.superseded_by_invite_id IS NULL
       AND p.record_status = 'active'
       AND p.linked_user_id = p_user_id
     ORDER BY i.invited_at, i.id
     LIMIT 1;
    IF v_invite IS NOT NULL THEN
      RETURN jsonb_build_object('admitted', true, 'reason', 'invited_account', 'inviteId', v_invite);
    END IF;
  END IF;

  RETURN jsonb_build_object('admitted', false, 'reason', 'invite_required');
END;
$function$;
REVOKE ALL ON FUNCTION private.issue_4764_invite_admission(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.issue_4764_invite_admission(uuid, uuid, text) TO service_role;

-- The submit call's request header (PostgREST exposes it as request.headers).
CREATE OR REPLACE FUNCTION private.issue_4764_request_invite_hash()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $function$
DECLARE v_raw text; v_hash text;
BEGIN
  v_raw := current_setting('request.headers', true);
  IF v_raw IS NULL OR v_raw = '' THEN RETURN NULL; END IF;
  v_hash := lower(v_raw::json ->> 'x-mingla-invite-token-hash');
  IF v_hash IS NULL OR v_hash !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
  RETURN v_hash;
EXCEPTION WHEN invalid_text_representation THEN
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION private.issue_4764_request_invite_hash() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.issue_4764_rsvp_invite_gate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE v_verdict jsonb;
BEGIN
  v_verdict := private.issue_4764_invite_admission(
    NEW.event_id, NEW.user_id, private.issue_4764_request_invite_hash());
  IF COALESCE((v_verdict ->> 'admitted')::boolean, false) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = '42501',
    MESSAGE = CASE v_verdict ->> 'reason'
      WHEN 'sign_in_required' THEN 'rsvp_invite_sign_in_required'
      WHEN 'invite_not_yours' THEN 'rsvp_invite_not_yours'
      ELSE 'rsvp_invite_required'
    END;
END;
$function$;

DROP TRIGGER IF EXISTS issue_4764_rsvp_invite_gate ON public.event_rsvps;
CREATE TRIGGER issue_4764_rsvp_invite_gate
  BEFORE INSERT ON public.event_rsvps
  FOR EACH ROW EXECUTE FUNCTION private.issue_4764_rsvp_invite_gate();

-- An RSVP admitted by a link joins the invite's person. The trigger name sorts
-- before issue_4828_event_rsvp_book_now_ins (same-timing triggers fire in name
-- order), so the link decides the person before the address-based Book add. The resolver is the
-- #1770 owner; a failure here must not lose the guest's RSVP, so it is logged
-- as a WARNING with its SQLSTATE and the ordinary ingest worker still links the
-- RSVP by its address afterwards.
CREATE OR REPLACE FUNCTION private.issue_4764_rsvp_invite_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE v_verdict jsonb; v_brand uuid;
BEGIN
  IF private.issue_4764_request_invite_hash() IS NULL THEN RETURN NULL; END IF;
  v_verdict := private.issue_4764_invite_admission(
    NEW.event_id, NEW.user_id, private.issue_4764_request_invite_hash());
  IF v_verdict ->> 'reason' <> 'invite_link' THEN RETURN NULL; END IF;
  SELECT brand_id INTO v_brand FROM public.events WHERE id = NEW.event_id;
  BEGIN
    PERFORM public.biz_resolve_brand_person_source(
      v_brand, NEW.event_id, 'event_rsvp', NEW.id, NEW.user_id,
      (v_verdict ->> 'inviteId')::uuid,
      public.issue_1770_normalize_email(NEW.guest_email),
      public.issue_1770_normalize_phone(NEW.guest_phone),
      NEW.created_at);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4764_invite_link_deferred rsvp=% sqlstate=%', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS issue_4764_rsvp_invite_link ON public.event_rsvps;
CREATE TRIGGER issue_4764_rsvp_invite_link
  AFTER INSERT ON public.event_rsvps
  FOR EACH ROW EXECUTE FUNCTION private.issue_4764_rsvp_invite_link();

CREATE OR REPLACE FUNCTION public.biz_rsvp_invite_admission_v1(
  p_event_id uuid,
  p_user_id uuid,
  p_token_hash text
) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT private.issue_4764_invite_admission(p_event_id, p_user_id, p_token_hash);
$function$;
REVOKE ALL ON FUNCTION public.biz_rsvp_invite_admission_v1(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.biz_rsvp_invite_admission_v1(uuid, uuid, text) TO service_role;

-- S2: the private RSVP payload, generated from the live pg_public_rsvp_by_slug
-- body with exactly one change (the visibility predicate), so the invited
-- guest sees the same page shape. The generator fails loudly if the anchor is
-- missing or not unique. A session-local pg_temp generator (the #4764 / #4820
-- shape), not a DO block: it writes one function and creates no table, so the
-- #1860 RLS gate has no DDL to read here.
CREATE OR REPLACE FUNCTION pg_temp.issue_4764_generate_private_rsvp_payload()
RETURNS void
LANGUAGE plpgsql
AS $s2$
DECLARE
  v_def text;
  v_header text := 'CREATE OR REPLACE FUNCTION public.pg_public_rsvp_by_slug(p_brand_slug text, p_event_slug text)';
  v_anchor text := 'AND e.visibility IN (''public''::text, ''hidden''::text)';
  v_count integer;
BEGIN
  SELECT pg_get_functiondef('public.pg_public_rsvp_by_slug(text,text)'::regprocedure) INTO v_def;
  IF position(v_header in v_def) <> 1 THEN
    RAISE EXCEPTION 'issue_4764_s2_header_missing';
  END IF;
  v_count := (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'issue_4764_s2_anchor_count:%', v_count;
  END IF;
  v_def := replace(v_def, v_anchor, 'AND e.visibility = ''private''::text');
  v_def := 'CREATE OR REPLACE FUNCTION private.issue_4764_private_rsvp_payload(p_brand_slug text, p_event_slug text)'
    || substr(v_def, length(v_header) + 1);
  EXECUTE v_def;
END
$s2$;
SELECT pg_temp.issue_4764_generate_private_rsvp_payload();
REVOKE ALL ON FUNCTION private.issue_4764_private_rsvp_payload(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.issue_4764_private_rsvp_payload(text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.biz_offering_invite_open_v1(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_invite uuid; v_event uuid; v_type text; v_visibility text;
  v_brand_slug text; v_event_slug text; v_channel text; v_token_user uuid;
  v_payload json;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;
  SELECT i.id, e.id, e.event_type, e.visibility, b.slug, e.slug, c.channel, t.linked_user_id
    INTO v_invite, v_event, v_type, v_visibility, v_brand_slug, v_event_slug, v_channel, v_token_user
    FROM public.brand_offering_invite_tokens t
    JOIN public.brand_offering_invites i ON i.id = t.invite_id
    JOIN public.events e ON e.id = i.event_id
    JOIN public.brands b ON b.id = e.brand_id
    LEFT JOIN public.brand_person_contact_methods c ON c.id = t.contact_method_id
   WHERE t.token_hash = p_token_hash
     AND t.revoked_at IS NULL
     AND t.expires_at > now()
     AND i.status = 'active'
     AND i.superseded_by_invite_id IS NULL
     AND e.deleted_at IS NULL;
  IF v_invite IS NULL THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;
  IF v_type <> 'rsvp' OR v_visibility <> 'private' THEN
    -- Not a Guest list only RSVP: the ordinary page serves it.
    RETURN jsonb_build_object('state', 'ordinary', 'eventId', v_event,
      'eventType', v_type, 'brandSlug', v_brand_slug, 'eventSlug', v_event_slug);
  END IF;
  v_payload := private.issue_4764_private_rsvp_payload(v_brand_slug, v_event_slug);
  IF v_payload IS NULL THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;
  RETURN jsonb_build_object(
    'state', 'ok',
    'inviteId', v_invite,
    'eventId', v_event,
    'proof', CASE WHEN v_token_user IS NOT NULL THEN 'account'
                  WHEN v_channel = 'phone' THEN 'phone' ELSE 'email' END,
    'rsvp', v_payload::jsonb);
END;
$function$;
REVOKE ALL ON FUNCTION public.biz_offering_invite_open_v1(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.biz_offering_invite_open_v1(text) TO service_role;
