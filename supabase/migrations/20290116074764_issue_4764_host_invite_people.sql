-- #4764 contacts track, APP PHASE server: a host invites SPECIFIC Your Book
-- people to an already-published offering, removes one invite, and Blasts an
-- event's invitees. No new invite table, no new outbox, no new secret.
--
--   S3  biz_guest_roster_resolve_invite_people  service_role: the guest-roster-
--       actions edge resolves "invite these Book people to this event" into
--       the SAME internal selection the roster actions already use
--       ({kind:'resolved_brand_people_v1', source:'guest_roster_actions'}),
--       purpose 'invitation'. event_manager+ (issue_1770_offering_actor_brand),
--       roster rollout gate (single/bulk), 1..500 unique active Book people of
--       the event's brand, event published and not over, canonical channels.
--       The preview is stored by biz_guest_roster_store_preview and executed by
--       biz_execute_guest_roster_invitation_group -> biz_execute_offering_send_group,
--       which creates or reactivates brand_offering_invites (origin
--       'attached_blast') and the delivery attempts, so the guest appears on the
--       roster as Not sent -> Sending -> Not responded. The send group's
--       client_request_id is the app's clientRequestId (progress RPC).
--       The #4764 invite-text cap trigger raises inside that one transaction:
--       over the cap the whole send rolls back (no group, no invite, no
--       attempt) and the edge answers invite_text_monthly_limit_exceeded.
--   S3  biz_guest_roster_invite_remove           service_role: revoke one invite
--       by rosterKey (status 'removed', reason 'host_removed', its link tokens
--       revoked), idempotent per client request id
--       (guest_roster_invite_removals ledger, service role only). Refused when
--       the guest is already going / awaiting approval / ticketed, or has no
--       active invite (status_changed). The person is not notified.
--   C6  Blast source 'invitees:<eventId>': the event's people with an active
--       invite (Book nodes). A phone-contacts-only person (C1
--       invite_only_contact) IS reached through this source, because the Blast
--       is about the event they were invited to: their contact is judged under
--       the 'offering_invitation' category (the consent their v2 import
--       recorded). Every other person keeps the 'marketing_blast' judgement,
--       and a general Blast still refuses phone-contacts-only people.
--
-- Invariant I-4764-HOST-INVITE-VIA-RAIL (declared in
-- __tests__/issue_4764_host_invite_people.pg17.test.sql).
--
-- Functions defined in earlier migrations are patched from their live body
-- (pg_get_functiondef + exact anchor) and stop loudly if an anchor moved.

-- ── Shared: is this event open for invitations ─────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4764_invite_event_open(p_event_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.events e
     WHERE e.id = p_event_id AND e.deleted_at IS NULL
       AND e.published_at IS NOT NULL
       AND e.status IN ('scheduled', 'live'));
$function$;
REVOKE ALL ON FUNCTION public.issue_4764_invite_event_open(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4764_invite_event_open(uuid) TO service_role;

-- ── S3 resolver ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.biz_guest_roster_resolve_invite_people(
  p_actor_id uuid, p_event_id uuid, p_brand_person_ids uuid[], p_channels text[]
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE v_brand uuid; v_rollout jsonb; v_people uuid[]; v_hash text;
BEGIN
  v_brand := public.issue_1770_offering_actor_brand(p_actor_id, p_event_id, false);
  v_rollout := public.biz_guest_roster_rollout(v_brand);
  IF p_brand_person_ids IS NULL OR cardinality(p_brand_person_ids) NOT BETWEEN 1 AND 500
     OR array_position(p_brand_person_ids, NULL) IS NOT NULL
     OR cardinality(p_brand_person_ids) <> cardinality(ARRAY(SELECT DISTINCT unnest(p_brand_person_ids)))
     OR p_channels IS NULL OR cardinality(p_channels) NOT BETWEEN 1 AND 3
     OR p_channels IS DISTINCT FROM ARRAY(SELECT DISTINCT x FROM unnest(p_channels) x ORDER BY x)
     OR NOT p_channels <@ ARRAY['email', 'push', 'sms']::text[]
     OR NOT COALESCE((v_rollout ->> CASE WHEN cardinality(p_brand_person_ids) > 1
          THEN 'bulkActionsEnabled' ELSE 'singleActionsEnabled' END)::boolean, false) THEN
    RAISE EXCEPTION 'guest_roster_action_invalid' USING ERRCODE = '22023';
  END IF;
  IF NOT public.issue_4764_invite_event_open(p_event_id) THEN
    RAISE EXCEPTION 'guest_roster_invite_people_invalid' USING ERRCODE = 'PT409', DETAIL = 'event_not_open';
  END IF;
  SELECT array_agg(p.id ORDER BY p.id) INTO v_people
    FROM public.brand_people p
   WHERE p.id = ANY(p_brand_person_ids) AND p.brand_id = v_brand
     AND p.record_status = 'active' AND p.deleted_at IS NULL;
  IF cardinality(COALESCE(v_people, '{}')) <> cardinality(p_brand_person_ids) THEN
    RAISE EXCEPTION 'guest_roster_invite_people_invalid' USING ERRCODE = 'PT409', DETAIL = 'person_not_in_book';
  END IF;
  v_hash := encode(extensions.digest(convert_to(
    p_event_id::text || ':invitation:' || array_to_string(v_people, ',') || ':' || array_to_string(p_channels, ','),
    'UTF8'), 'sha256'), 'hex');
  RETURN jsonb_build_object('selection', jsonb_build_object(
      'kind', 'resolved_brand_people_v1', 'brandPersonIds', to_jsonb(v_people),
      'selectionHash', v_hash, 'source', 'guest_roster_actions'),
    'selectedCount', cardinality(v_people));
END;
$function$;
REVOKE ALL ON FUNCTION public.biz_guest_roster_resolve_invite_people(uuid, uuid, uuid[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.biz_guest_roster_resolve_invite_people(uuid, uuid, uuid[], text[]) TO service_role;

-- ── S3: the preview store and the roster execute accept 'invitation' ────────
ALTER TABLE public.guest_roster_action_previews
  DROP CONSTRAINT IF EXISTS guest_roster_action_previews_action_check;
ALTER TABLE public.guest_roster_action_previews
  ADD CONSTRAINT guest_roster_action_previews_action_check
  CHECK (action IN ('reminder', 'retry_delivery', 'invitation'));

CREATE OR REPLACE FUNCTION pg_temp.issue_4764_patch(p_signature text, p_marker text, p_pairs text[])
RETURNS void LANGUAGE plpgsql AS $patch$
DECLARE v_def text; v_count integer; i integer;
BEGIN
  SELECT pg_get_functiondef(p_signature::regprocedure) INTO v_def;
  IF position(p_marker in v_def) > 0 THEN
    RAISE NOTICE '#4764: % already patched; unchanged.', p_signature;
    RETURN;
  END IF;
  FOR i IN 1 .. array_length(p_pairs, 1) / 2 LOOP
    v_count := (length(v_def) - length(replace(v_def, p_pairs[2 * i - 1], ''))) / length(p_pairs[2 * i - 1]);
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'issue_4764_host_invite_anchor_count:%:%:%', p_signature, i, v_count;
    END IF;
    v_def := replace(v_def, p_pairs[2 * i - 1], p_pairs[2 * i]);
  END LOOP;
  v_def := regexp_replace(v_def, '\$function\$', '$function$' || chr(10) || '-- ' || p_marker || chr(10));
  EXECUTE v_def;
END
$patch$;

SELECT pg_temp.issue_4764_patch(
  'public.biz_guest_roster_store_preview(uuid,uuid,text,jsonb,text[],integer,text,bigint,text)',
  '#4764 host invite: store_preview',
  ARRAY[
    'IF p_action NOT IN (''reminder'',''retry_delivery'') OR',
    'IF p_action NOT IN (''reminder'',''retry_delivery'',''invitation'') OR'
  ]);

-- The roster execute stays exactly as it is (#4134 generated it and checks it
-- by md5 on every re-run). An invitation has its own execute, with the same
-- gates in the same order, minus the reminder-only "can remind" check (an
-- invitation goes to people who are not on the roster yet) and plus the event
-- being open for invitations. offering-invite-dispatch routes a
-- guest_roster_actions selection with purpose 'invitation' here.
CREATE OR REPLACE FUNCTION public.biz_execute_guest_roster_invitation_group(
  p_actor_id uuid, p_event_id uuid, p_purpose text, p_selection jsonb, p_channels text[],
  p_client_request_id uuid, p_execution_snapshot jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE v_brand uuid; v_rollout jsonb; v_selected_count integer;
BEGIN
  IF p_purpose IS DISTINCT FROM 'invitation'
     OR p_selection->>'source' IS DISTINCT FROM 'guest_roster_actions'
     OR p_selection->>'kind' IS DISTINCT FROM 'resolved_brand_people_v1' THEN
    RAISE EXCEPTION 'guest_roster_action_invalid' USING ERRCODE = '22023';
  END IF;
  v_brand := public.issue_1770_offering_actor_brand(p_actor_id, p_event_id, false);
  v_selected_count := jsonb_array_length(p_selection->'brandPersonIds');
  v_rollout := public.biz_guest_roster_rollout(v_brand);
  IF NOT COALESCE((v_rollout->>CASE WHEN v_selected_count > 1
    THEN 'bulkActionsEnabled' ELSE 'singleActionsEnabled' END)::boolean, false) THEN
    RAISE EXCEPTION 'guest_roster_action_disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.issue_4764_invite_event_open(p_event_id) THEN
    RAISE EXCEPTION 'guest_roster_action_invalid' USING ERRCODE = '22023';
  END IF;
  RETURN public.biz_execute_offering_send_group(
    p_actor_id, p_event_id, p_purpose, p_selection, p_channels,
    p_client_request_id, p_execution_snapshot
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.biz_execute_guest_roster_invitation_group(uuid, uuid, text, jsonb, text[], uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.biz_execute_guest_roster_invitation_group(uuid, uuid, text, jsonb, text[], uuid, jsonb) TO service_role;

-- ── S3 remove one invite ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.guest_roster_invite_removals (
  client_request_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  roster_key text NOT NULL,
  invite_id uuid NOT NULL REFERENCES public.brand_offering_invites(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.guest_roster_invite_removals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guest_roster_invite_removals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_roster_invite_removals FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.guest_roster_invite_removals TO service_role;
COMMENT ON TABLE public.guest_roster_invite_removals IS
  '#4764: idempotency ledger for a host removing one invite (guest-roster-actions invite_remove). Service role only.';

CREATE OR REPLACE FUNCTION public.biz_guest_roster_invite_remove(
  p_actor_id uuid, p_event_id uuid, p_roster_key text, p_client_request_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_brand uuid; v_rollout jsonb; v_prior public.guest_roster_invite_removals%ROWTYPE;
  v_person uuid; v_invite public.brand_offering_invites%ROWTYPE; v_status text; v_cancelled integer := 0;
BEGIN
  v_brand := public.issue_1770_offering_actor_brand(p_actor_id, p_event_id, true);
  v_rollout := public.biz_guest_roster_rollout(v_brand);
  IF p_client_request_id IS NULL
     OR NOT COALESCE((v_rollout ->> 'singleActionsEnabled')::boolean, false) THEN
    RAISE EXCEPTION 'guest_roster_action_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_prior FROM public.guest_roster_invite_removals WHERE client_request_id = p_client_request_id;
  IF FOUND THEN
    IF v_prior.actor_id <> p_actor_id OR v_prior.event_id <> p_event_id OR v_prior.roster_key <> p_roster_key THEN
      RAISE EXCEPTION 'guest_roster_idempotency_mismatch' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('ok', true, 'inviteId', v_prior.invite_id, 'replayed', true);
  END IF;
  IF p_roster_key IS NULL
     OR p_roster_key !~ '^person:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'guest_roster_status_changed' USING ERRCODE = 'PT409';
  END IF;
  v_person := substr(p_roster_key, 8)::uuid;
  SELECT * INTO v_invite FROM public.brand_offering_invites i
   WHERE i.event_id = p_event_id AND i.brand_person_id = v_person AND i.brand_id = v_brand
     AND i.status = 'active' AND i.superseded_by_invite_id IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'guest_roster_status_changed' USING ERRCODE = 'PT409';
  END IF;
  SELECT r.row_data ->> 'primaryStatus' INTO v_status
    FROM public.biz_guest_roster_project(p_event_id) r
   WHERE r.row_data ->> 'rosterKey' = p_roster_key;
  IF v_status IN ('going', 'awaiting_approval', 'bought_ticket') THEN
    RAISE EXCEPTION 'guest_roster_status_changed' USING ERRCODE = 'PT409';
  END IF;
  UPDATE public.brand_offering_invites
     SET status = 'removed', removed_at = now(), removal_reason = 'host_removed',
         removed_by = p_actor_id, updated_at = now()
   WHERE id = v_invite.id;
  UPDATE public.brand_offering_invite_tokens
     SET revoked_at = now()
   WHERE invite_id = v_invite.id AND revoked_at IS NULL;
  -- Anything still waiting to go out to this person (a queued text, email or
  -- push) is cancelled, so a removed guest never receives a late invite. Rows
  -- already handed to a provider ('sending', 'sent', ...) are left as they are.
  WITH cancelled AS (
    UPDATE public.brand_offering_invite_delivery_attempts
       SET status = 'suppressed', is_retryable = false, safe_reason_code = 'invite_removed',
           next_attempt_at = NULL, updated_at = now()
     WHERE invite_id = v_invite.id AND status = 'queued'
    RETURNING 1)
  SELECT count(*) INTO v_cancelled FROM cancelled;
  INSERT INTO public.guest_roster_invite_removals(client_request_id, actor_id, event_id, roster_key, invite_id)
    VALUES (p_client_request_id, p_actor_id, p_event_id, p_roster_key, v_invite.id);
  RETURN jsonb_build_object('ok', true, 'inviteId', v_invite.id, 'replayed', false, 'cancelledQueued', v_cancelled);
END;
$function$;
REVOKE ALL ON FUNCTION public.biz_guest_roster_invite_remove(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.biz_guest_roster_invite_remove(uuid, uuid, text, uuid) TO service_role;

-- ── C6 Blast source 'invitees:<eventId>' ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4764_invitee_blast_allows(
  p_brand_id uuid, p_brand_person_id uuid, p_source_key text
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT p_source_key ~ '^invitees:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND EXISTS (
       SELECT 1 FROM public.brand_offering_invites i
        WHERE i.event_id = substr(p_source_key, 10)::uuid
          AND i.brand_id = p_brand_id AND i.brand_person_id = p_brand_person_id
          AND i.status = 'active' AND i.superseded_by_invite_id IS NULL)
     AND public.issue_4764_is_invite_only_person(p_brand_person_id);
$function$;
REVOKE ALL ON FUNCTION public.issue_4764_invitee_blast_allows(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4764_invitee_blast_allows(uuid, uuid, text) TO service_role;

SELECT pg_temp.issue_4764_patch(
  'public.issue_4273_normalize_sources(uuid,jsonb)',
  '#4764 C6 invitees source',
  ARRAY[
    '    ELSIF v_key ~ ''^event:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'' THEN',
    '    ELSIF v_key ~ ''^invitees:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'' THEN
      v_id := substr(v_key, 10)::uuid;
      IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = v_id AND e.brand_id = p_brand_id) THEN
        RAISE EXCEPTION ''book_blast_audience_not_found'' USING ERRCODE = ''P0002'';
      END IF;
      v_keys := v_keys || v_key;
    ELSIF v_key ~ ''^event:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'' THEN'
  ]);

SELECT pg_temp.issue_4764_patch(
  'public.issue_4273_combined_identities(uuid,jsonb)',
  '#4764 C6 invitees identities',
  ARRAY[
    '     AND r.rsvp_status = ''going'' AND r.approval_status = ''approved''
     AND bp.record_status = ''active'' AND bp.deleted_at IS NULL
), raw AS MATERIALIZED (',
    '     AND r.rsvp_status = ''going'' AND r.approval_status = ''approved''
     AND bp.record_status = ''active'' AND bp.deleted_at IS NULL
  UNION
  -- #4764 C6: an invitees:<event> source holds the event''s active invitees.
  SELECT ''invitees:'' || i.event_id::text, bp.id, bp.linked_user_id, bp.display_name
    FROM public.brand_offering_invites i
    JOIN public.events e ON e.id = i.event_id AND e.brand_id = p_brand_id
    JOIN public.brand_people bp ON bp.id = i.brand_person_id AND bp.brand_id = p_brand_id
   WHERE (''invitees:'' || i.event_id::text) IN (SELECT k FROM keys)
     AND i.brand_id = p_brand_id AND i.status = ''active'' AND i.superseded_by_invite_id IS NULL
     AND bp.record_status = ''active'' AND bp.deleted_at IS NULL
), raw AS MATERIALIZED ('
  ]);

SELECT pg_temp.issue_4764_patch(
  'public.issue_4273_decided_people(uuid,uuid,jsonb,text)',
  '#4764 C6 invitee consent',
  ARRAY[
    'public.biz_brand_person_authorized_contact_v2(p_brand_id, i.brand_person_id, p_channel, ''marketing_blast'') a',
    'public.biz_brand_person_authorized_contact_v2(p_brand_id, i.brand_person_id, p_channel,
          CASE WHEN public.issue_4764_invitee_blast_allows(p_brand_id, i.brand_person_id, i.source_key)
               THEN ''offering_invitation'' ELSE ''marketing_blast'' END) a'
  ]);

SELECT pg_temp.issue_4764_patch(
  'public.issue_4273_source_name(uuid,text)',
  '#4764 C6 invitees name',
  ARRAY[
    '    WHEN p_key LIKE ''group:%'' THEN',
    '    WHEN p_key LIKE ''invitees:%'' THEN
      ''Invited to '' || COALESCE((SELECT e.title FROM public.events e
                 WHERE e.id = substr(p_key, 10)::uuid AND e.brand_id = p_brand_id), ''Untitled event'')
    WHEN p_key LIKE ''group:%'' THEN'
  ]);

-- ── C6 picker row: "Invited to {event}" ─────────────────────────────────────
-- The Blast audience picker lists one "Invited to {event}" row per event that
-- has active invites, with how many people that source holds. Same gate as an
-- event: source (event_manager and up; issue_4273_assert_sources_allowed).
CREATE OR REPLACE FUNCTION public.biz_marketing_event_invitee_audiences_v1(p_actor_id uuid, p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_event record; v_out jsonb := '[]'::jsonb; v_count integer;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_actor_id
     OR COALESCE(public.biz_brand_effective_rank(p_brand_id, p_actor_id), -1) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;
  FOR v_event IN
    SELECT e.id, e.title, e.event_type,
      (SELECT min(d.start_at) FROM public.event_dates d WHERE d.event_id = e.id) AS starts_at
      FROM public.events e
     WHERE e.brand_id = p_brand_id AND e.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM public.brand_offering_invites i
                    WHERE i.event_id = e.id AND i.brand_id = p_brand_id
                      AND i.status = 'active' AND i.superseded_by_invite_id IS NULL)
     ORDER BY 4 DESC NULLS LAST, e.title, e.id
  LOOP
    SELECT count(DISTINCT i.brand_person_id)::integer INTO v_count
      FROM public.issue_4273_combined_identities(p_brand_id, jsonb_build_array('invitees:' || v_event.id::text)) i;
    IF v_count > 0 THEN
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'eventId', v_event.id, 'title', v_event.title, 'eventType', v_event.event_type,
        'name', public.issue_4273_source_name(p_brand_id, 'invitees:' || v_event.id::text),
        'startsAt', v_event.starts_at, 'inviteeCount', v_count));
    END IF;
  END LOOP;
  RETURN v_out;
END;
$function$;
REVOKE ALL ON FUNCTION public.biz_marketing_event_invitee_audiences_v1(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_marketing_event_invitee_audiences_v1(uuid, uuid) TO authenticated, service_role;
