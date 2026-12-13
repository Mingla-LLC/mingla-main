-- MINGLA-INVARIANT: I-4764-HOST-INVITE-VIA-RAIL | issue #4764 | A host's invite-these-people-to-this-event writes only through brand_offering_invites and the existing offering send group and delivery attempts, is idempotent per client_request_id, and is refused whole when the invite-text cap would be exceeded.
-- #4764 contacts track, APP PHASE: a host invites specific Your Book people to
-- a published offering, removes one invite, and Blasts an event's invitees.
--
-- Invariant declared here:
--   I-4764-HOST-INVITE-VIA-RAIL | issue #4764 | a host's "invite these people
--   to this event" writes ONLY through brand_offering_invites plus the existing
--   offering send group / delivery attempts (biz_guest_roster_resolve_invite_people
--   -> biz_guest_roster_store_preview -> biz_execute_guest_roster_invitation_group
--   -> biz_execute_offering_send_group), is idempotent per client_request_id, and is
--   refused whole (no group, no invite, no attempt) when the invite-text cap
--   would be exceeded. A removed invite's link is inactive. Phone-contacts-only
--   people reach a Blast only through that event's 'invitees:<eventId>' source.
--
--   H-01 resolver returns the internal selection shape for the owner
--   H-02 a person from another brand's Book is refused (invite_people_invalid)
--   H-03 a stranger (not event_manager+) is refused (forbidden)
--   H-04 the preview store accepts 'invitation'; get_preview hands it back
--   H-05 execute creates invites (attached_blast) + a group keyed by the
--        client request id, and the progress RPC finds it
--   H-05e the roster reminder execute (biz_execute_guest_roster_send_group,
--        generated and md5-checked by #4134) is untouched and still refuses
--        an invitation
--   H-06 over the invite-text cap the whole send rolls back with cap/used
--   H-07 remove: invite removed, tokens revoked, link inactive, idempotent
--   H-07f remove cancels that person's still-queued texts (suppressed,
--        'invite_removed'); another guest's queued texts are untouched
--   H-08 remove is refused when the guest is going
--   H-09 C6: 'invitees:<event>' reaches a phone-contacts-only invitee; a general
--        Book Blast still refuses them (invite_only_contact)
--   H-10 C6 picker: biz_marketing_event_invitee_audiences_v1 lists the event as
--        "Invited to {event}" with its invitee count; a stranger is refused
--
-- The execution snapshot is normally built and hashed by the edge (TypeScript);
-- inside this rolled-back transaction biz_seal_offering_execution_snapshot is
-- stubbed to echo the hash so the REAL execute bodies run.
--
-- FAILS-ON-REVERT: drop biz_execute_guest_roster_invitation_group -> H-05 fails; drop
-- the decided_people patch -> H-09a fails.
\set ON_ERROR_STOP on
BEGIN;
-- The hosted auth.users has banned_until (the roster resolver reads it); the bare
-- pg17 image does not. This suite runs as the image's supabase_admin and the
-- ROLLBACK leaves auth.users unchanged for later suites.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;

CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION '#4764 host invite FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

CREATE TEMP TABLE fx (k text PRIMARY KEY, v uuid) ON COMMIT DROP;

UPDATE public.feature_flags SET is_enabled = true
 WHERE flag_key IN ('guest_roster_read_enabled', 'guest_roster_single_actions_enabled', 'guest_roster_bulk_actions_enabled');

DO $fx$
DECLARE
  v_owner uuid := gen_random_uuid(); v_stranger uuid := gen_random_uuid(); v_brand uuid := gen_random_uuid();
  v_other_owner uuid := gen_random_uuid(); v_other_brand uuid := gen_random_uuid(); v_other_person uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid(); v_batch uuid := gen_random_uuid(); v_row uuid := gen_random_uuid();
  v_person uuid; v_contact uuid; i integer;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v_owner, 'hi-owner-4764@example.test'),
    (v_stranger, 'hi-stranger-4764@example.test'), (v_other_owner, 'hi-other-4764@example.test');
  INSERT INTO public.creator_accounts(id) VALUES (v_owner), (v_other_owner);
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency)
    VALUES (v_brand, v_owner, 'Lantern Room', 'lantern-hi-' || v_brand, 'stripe', 'US', 'USD', 'USD'),
           (v_other_brand, v_other_owner, 'Harmattan Club', 'harmattan-hi-' || v_other_brand, 'stripe', 'US', 'USD', 'USD');
  INSERT INTO public.guest_roster_brand_rollouts(brand_id, phase) VALUES (v_brand, 'ga');
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, published_at, rsvp_capacity)
    VALUES (v_event, v_brand, 'Invite night', 'hi-' || v_event, 'rsvp', 'scheduled', 'private', 'UTC', 'USD', now(), 100);
  FOR i IN 1..4 LOOP
    v_person := gen_random_uuid(); v_contact := gen_random_uuid();
    INSERT INTO public.brand_people(id, brand_id, display_name) VALUES (v_person, v_brand, 'Guest ' || i);
    INSERT INTO public.brand_person_contact_methods(id, brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary)
      VALUES (v_contact, v_brand, v_person, 'phone', '+1415555030' || i, 'brand_owned', true, true);
    INSERT INTO fx VALUES ('p' || i, v_person), ('c' || i, v_contact);
  END LOOP;
  INSERT INTO public.brand_people(id, brand_id, display_name) VALUES (v_other_person, v_other_brand, 'Not yours');
  -- p4 is phone-contacts only (C1).
  INSERT INTO public.brand_contact_import_batches(id, brand_id, actor_user_id, state, file_sha256, file_name,
      file_size_bytes, row_count, original_headers, detected_provider, dialect, inspection_token_hash, inspection_expires_at)
    VALUES (v_batch, v_brand, v_owner, 'inspected', repeat('e', 64), 'phone-contacts.csv', 10, 1, '["name","phone"]'::jsonb,
            'generic', 'comma', repeat('f', 64), now() + interval '1 hour');
  UPDATE public.brand_contact_import_batches SET source = 'phone_contacts'
   WHERE id = v_batch;
  INSERT INTO public.brand_contact_import_rows(id, batch_id, row_number, row_fingerprint, outcome)
    VALUES (v_row, v_batch, 2, repeat('1', 64), 'added');
  INSERT INTO public.brand_person_source_links(brand_id, brand_person_id, source_kind, source_id, link_method, source_occurred_at)
    VALUES (v_brand, (SELECT v FROM fx WHERE k = 'p4'), 'import', v_row, 'normalized_address', now());
  INSERT INTO fx VALUES ('owner', v_owner), ('stranger', v_stranger), ('brand', v_brand), ('event', v_event),
    ('other_person', v_other_person), ('req1', gen_random_uuid()), ('req2', gen_random_uuid()),
    ('rm1', gen_random_uuid()), ('rm2', gen_random_uuid());
END $fx$;

CREATE OR REPLACE FUNCTION public.biz_seal_offering_execution_snapshot(p_actor_id uuid, p_selection jsonb, p_execution_snapshot jsonb)
RETURNS jsonb LANGUAGE sql AS $s$ SELECT jsonb_build_object('executionSnapshotHash', p_execution_snapshot->>'executionSnapshotHash') $s$;

CREATE OR REPLACE FUNCTION pg_temp.snapshot(p_people text[], p_selection jsonb)
RETURNS jsonb LANGUAGE sql AS $s$
  SELECT jsonb_build_object(
    'eventId', (SELECT v FROM fx WHERE k = 'event'), 'purpose', 'invitation', 'channels', jsonb_build_array('sms'),
    'quotedAt', now(), 'selectionHash', p_selection->>'selectionHash', 'eligibilityHash', repeat('a', 64),
    'executionSnapshotHash', encode(sha256(convert_to(p_selection::text, 'UTF8')), 'hex'),
    'quote', jsonb_build_object('estimatedCostMinor', 0, 'currency', 'USD', 'quoteHash', repeat('c', 64)),
    'campaigns', jsonb_build_object('sms', jsonb_build_object('body', 'Mingla: you are invited {link}',
      'embeddedEventIds', jsonb_build_array((SELECT v FROM fx WHERE k = 'event')), 'volatileLinkMarker', '{link}',
      'payloadHash', repeat('d', 64))),
    'candidates', (SELECT jsonb_agg(jsonb_build_object('brandPersonId', (SELECT v FROM fx WHERE k = p),
        'channel', 'sms', 'contactMethodId', (SELECT v FROM fx WHERE k = 'c' || substr(p, 2)),
        'outcome', 'queued', 'attemptKind', 'initial')) FROM unnest(p_people) p))
$s$;

-- H-01 .. H-03
DO $h1$
DECLARE r jsonb; refused text;
BEGIN
  r := public.biz_guest_roster_resolve_invite_people((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
    ARRAY[(SELECT v FROM fx WHERE k = 'p1'), (SELECT v FROM fx WHERE k = 'p2')], ARRAY['sms']);
  PERFORM pg_temp.ok(r #>> '{selection,kind}' = 'resolved_brand_people_v1' AND r #>> '{selection,source}' = 'guest_roster_actions'
    AND jsonb_array_length(r #> '{selection,brandPersonIds}') = 2 AND (r #>> '{selection,selectionHash}') ~ '^[0-9a-f]{64}$'
    AND (r ->> 'selectedCount')::int = 2, 'H-01 owner resolves two Book people into the roster selection');
  BEGIN
    PERFORM public.biz_guest_roster_resolve_invite_people((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
      ARRAY[(SELECT v FROM fx WHERE k = 'other_person')], ARRAY['sms']);
    refused := 'no';
  EXCEPTION WHEN OTHERS THEN refused := SQLERRM;
  END;
  PERFORM pg_temp.ok(refused = 'guest_roster_invite_people_invalid', 'H-02 another brand''s person is refused (' || refused || ')');
  BEGIN
    PERFORM public.biz_guest_roster_resolve_invite_people((SELECT v FROM fx WHERE k = 'stranger'), (SELECT v FROM fx WHERE k = 'event'),
      ARRAY[(SELECT v FROM fx WHERE k = 'p1')], ARRAY['sms']);
    refused := 'no';
  EXCEPTION WHEN OTHERS THEN refused := SQLERRM;
  END;
  PERFORM pg_temp.ok(refused LIKE '%forbidden%', 'H-03 a stranger is refused (' || refused || ')');
END $h1$;

-- H-04 / H-05
DO $h4$
DECLARE r jsonb; v_preview uuid; g jsonb; p jsonb; v_snap jsonb;
BEGIN
  r := public.biz_guest_roster_resolve_invite_people((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
    ARRAY[(SELECT v FROM fx WHERE k = 'p1'), (SELECT v FROM fx WHERE k = 'p2')], ARRAY['sms']);
  v_preview := public.biz_guest_roster_store_preview((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
    'invitation', r -> 'selection', ARRAY['sms'], 2, repeat('c', 64), 0, 'USD');
  g := public.biz_guest_roster_get_preview((SELECT v FROM fx WHERE k = 'owner'), v_preview, (SELECT v FROM fx WHERE k = 'req1'));
  PERFORM pg_temp.ok(g ->> 'action' = 'invitation', 'H-04 an invitation preview is stored and claimed');
  v_snap := pg_temp.snapshot(ARRAY['p1', 'p2'], r -> 'selection');
  g := public.biz_execute_guest_roster_invitation_group((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
    'invitation', r -> 'selection', ARRAY['sms'], (SELECT v FROM fx WHERE k = 'req1'), v_snap);
  PERFORM pg_temp.ok((SELECT count(*) FROM public.brand_offering_invites i WHERE i.event_id = (SELECT v FROM fx WHERE k = 'event')
      AND i.status = 'active' AND i.origin = 'attached_blast') = 2
    AND EXISTS (SELECT 1 FROM public.marketing_send_groups s WHERE s.client_request_id = (SELECT v FROM fx WHERE k = 'req1')
      AND s.purpose = 'invitation'),
    'H-05a execute creates two invites and a group keyed by the client request id');
  g := public.biz_execute_guest_roster_invitation_group((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
    'invitation', r -> 'selection', ARRAY['sms'], (SELECT v FROM fx WHERE k = 'req1'), v_snap);
  PERFORM pg_temp.ok((g ->> 'replayed')::boolean AND (SELECT count(*) FROM public.brand_offering_invite_delivery_attempts a
      JOIN public.brand_offering_invites i ON i.id = a.invite_id WHERE i.event_id = (SELECT v FROM fx WHERE k = 'event')) = 2,
    'H-05b the same client request id replays, nothing sent twice');
  PERFORM set_config('request.jwt.claim.sub', (SELECT v FROM fx WHERE k = 'owner')::text, true);  -- signed-in user for auth.uid() on the pg17 image
  PERFORM set_config('request.jwt.claims', json_build_object('sub', (SELECT v FROM fx WHERE k = 'owner'), 'role', 'authenticated')::text, true);
  p := public.biz_offering_invite_send_progress_v1((SELECT v FROM fx WHERE k = 'event'), (SELECT v FROM fx WHERE k = 'req1'));
  PERFORM pg_temp.ok(p ->> 'state' = 'sending' AND (p #>> '{channels,sms,total}')::int = 2, 'H-05c progress finds the send (' || p::text || ')');
  -- The roster shows them as invited (not sent / sending), never as a parallel list.
  PERFORM pg_temp.ok((SELECT count(*) FROM public.biz_guest_roster_project((SELECT v FROM fx WHERE k = 'event')) x
      WHERE x.row_data ->> 'primaryStatus' IN ('sending', 'not_sent')) = 2, 'H-05d both appear on the roster as Sending');
  BEGIN
    PERFORM public.biz_execute_guest_roster_send_group((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
      'invitation', r -> 'selection', ARRAY['sms'], (SELECT v FROM fx WHERE k = 'req1'), v_snap);
    g := jsonb_build_object('refused', false);
  EXCEPTION WHEN OTHERS THEN
    g := jsonb_build_object('refused', SQLERRM = 'guest_roster_action_invalid');
  END;
  PERFORM pg_temp.ok((g ->> 'refused')::boolean
    AND position('#4764' in pg_get_functiondef('public.biz_execute_guest_roster_send_group(uuid,uuid,text,jsonb,text[],uuid,jsonb)'::regprocedure)) = 0,
    'H-05e the roster reminder execute is untouched and still refuses an invitation');
END $h4$;

-- H-06 over the cap: one text left, two asked.
DO $h6$
DECLARE r jsonb; v_err text; v_detail text;
BEGIN
  INSERT INTO public.brand_invite_text_limits(brand_id, invite_sms_monthly, reason) VALUES ((SELECT v FROM fx WHERE k = 'brand'), 3, 'test cap');
  r := public.biz_guest_roster_resolve_invite_people((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
    ARRAY[(SELECT v FROM fx WHERE k = 'p3'), (SELECT v FROM fx WHERE k = 'p4')], ARRAY['sms']);
  BEGIN
    PERFORM public.biz_execute_guest_roster_invitation_group((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
      'invitation', r -> 'selection', ARRAY['sms'], (SELECT v FROM fx WHERE k = 'req2'), pg_temp.snapshot(ARRAY['p3', 'p4'], r -> 'selection'));
    v_err := 'no';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL; v_err := SQLERRM;
  END;
  PERFORM pg_temp.ok(v_err = 'invite_text_monthly_limit_exceeded' AND v_detail LIKE '%"cap": 3%' AND v_detail LIKE '%"used": 3%',  -- p3 fit, p4 did not; then all rolled back
    'H-06a over the cap is refused with cap and used (' || v_err || ' ' || COALESCE(v_detail, '') || ')');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.marketing_send_groups s WHERE s.client_request_id = (SELECT v FROM fx WHERE k = 'req2'))
    AND NOT EXISTS (SELECT 1 FROM public.brand_offering_invites i WHERE i.event_id = (SELECT v FROM fx WHERE k = 'event')
      AND i.brand_person_id IN ((SELECT v FROM fx WHERE k = 'p3'), (SELECT v FROM fx WHERE k = 'p4'))),
    'H-06b nothing half-created: no group, no invite');
END $h6$;

-- H-07 remove one invite.
DO $h7$
DECLARE r jsonb; v_invite uuid; v_attempt uuid; o jsonb; refused text; v_queued integer; v_other integer;
BEGIN
  SELECT i.id, a.id INTO v_invite, v_attempt FROM public.brand_offering_invites i
    JOIN public.brand_offering_invite_delivery_attempts a ON a.invite_id = i.id
   WHERE i.brand_person_id = (SELECT v FROM fx WHERE k = 'p1') AND i.event_id = (SELECT v FROM fx WHERE k = 'event');
  INSERT INTO public.brand_offering_invite_tokens(invite_id, delivery_attempt_id, token_hash, contact_method_id, expires_at)
    VALUES (v_invite, v_attempt, repeat('7', 64), (SELECT v FROM fx WHERE k = 'c1'), now() + interval '30 days');
  PERFORM pg_temp.ok(public.biz_offering_invite_open_v1(repeat('7', 64)) ->> 'state' = 'ok', 'H-07a the link opens before removal');
  SELECT count(*) INTO v_queued FROM public.brand_offering_invite_delivery_attempts WHERE invite_id = v_invite AND status = 'queued';
  SELECT count(*) INTO v_other FROM public.brand_offering_invite_delivery_attempts a
    JOIN public.brand_offering_invites i ON i.id = a.invite_id
   WHERE i.brand_person_id = (SELECT v FROM fx WHERE k = 'p2') AND a.status = 'queued';
  r := public.biz_guest_roster_invite_remove((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
    'person:' || (SELECT v FROM fx WHERE k = 'p1'), (SELECT v FROM fx WHERE k = 'rm1'));
  PERFORM pg_temp.ok((r ->> 'ok')::boolean AND (SELECT status = 'removed' AND removal_reason = 'host_removed'
      FROM public.brand_offering_invites WHERE id = v_invite)
    AND (SELECT revoked_at IS NOT NULL FROM public.brand_offering_invite_tokens WHERE token_hash = repeat('7', 64))
    AND public.biz_offering_invite_open_v1(repeat('7', 64)) ->> 'state' = 'invalid',
    'H-07b removed: invite inactive, token revoked, link reads invalid');
  PERFORM pg_temp.ok(v_queued > 0 AND (r ->> 'cancelledQueued')::int = v_queued
    AND NOT EXISTS (SELECT 1 FROM public.brand_offering_invite_delivery_attempts WHERE invite_id = v_invite AND status = 'queued')
    AND (SELECT count(*) FROM public.brand_offering_invite_delivery_attempts
          WHERE invite_id = v_invite AND status = 'suppressed' AND safe_reason_code = 'invite_removed' AND NOT is_retryable) = v_queued
    AND v_other > 0 AND (SELECT count(*) FROM public.brand_offering_invite_delivery_attempts a
          JOIN public.brand_offering_invites i ON i.id = a.invite_id
         WHERE i.brand_person_id = (SELECT v FROM fx WHERE k = 'p2') AND a.status = 'queued') = v_other,
    'H-07f removal cancels that person''s queued texts only (' || v_queued || ' cancelled, ' || v_other || ' other untouched)');
  r := public.biz_guest_roster_invite_remove((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
    'person:' || (SELECT v FROM fx WHERE k = 'p1'), (SELECT v FROM fx WHERE k = 'rm1'));
  PERFORM pg_temp.ok((r ->> 'replayed')::boolean, 'H-07c the same request replays');
  BEGIN
    PERFORM public.biz_guest_roster_invite_remove((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
      'person:' || (SELECT v FROM fx WHERE k = 'p1'), gen_random_uuid());
    refused := 'no';
  EXCEPTION WHEN OTHERS THEN refused := SQLERRM;
  END;
  PERFORM pg_temp.ok(refused = 'guest_roster_status_changed', 'H-07d a new request on a removed invite is status_changed');
  BEGIN
    PERFORM public.biz_guest_roster_invite_remove((SELECT v FROM fx WHERE k = 'stranger'), (SELECT v FROM fx WHERE k = 'event'),
      'person:' || (SELECT v FROM fx WHERE k = 'p2'), gen_random_uuid());
    refused := 'no';
  EXCEPTION WHEN OTHERS THEN refused := SQLERRM;
  END;
  PERFORM pg_temp.ok(refused LIKE '%forbidden%', 'H-07e a stranger cannot remove an invite');
END $h7$;

-- H-08 going guests cannot be removed.
DO $h8$
DECLARE v_rsvp uuid := gen_random_uuid(); refused text;
BEGIN
  SET LOCAL session_replication_role = replica;  -- skip the RSVP admission triggers for the fixture only
  INSERT INTO public.event_rsvps(id, event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status)
    VALUES (v_rsvp, (SELECT v FROM fx WHERE k = 'event'), 'Guest 2', 'g2-4764@example.test', '+14155550302', 'going', 'approved');
  INSERT INTO public.brand_person_source_links(brand_id, brand_person_id, source_kind, source_id, link_method, source_occurred_at)
    VALUES ((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'p2'), 'event_rsvp', v_rsvp, 'normalized_address', now());
  SET LOCAL session_replication_role = origin;
  BEGIN
    PERFORM public.biz_guest_roster_invite_remove((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'event'),
      'person:' || (SELECT v FROM fx WHERE k = 'p2'), gen_random_uuid());
    refused := 'no';
  EXCEPTION WHEN OTHERS THEN refused := SQLERRM;
  END;
  PERFORM pg_temp.ok(refused = 'guest_roster_status_changed', 'H-08 a going guest''s invite cannot be removed (' || refused || ')');
END $h8$;

-- H-09 C6 invitees source.
DO $h9$
DECLARE n integer; v_reason text;
BEGIN
  INSERT INTO public.brand_offering_invites(brand_id, event_id, brand_person_id, origin)
    VALUES ((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'event'), (SELECT v FROM fx WHERE k = 'p4'), 'attached_blast');
  PERFORM pg_temp.ok(public.issue_4273_normalize_sources((SELECT v FROM fx WHERE k = 'brand'),
      jsonb_build_array('invitees:' || (SELECT v FROM fx WHERE k = 'event'))) = jsonb_build_array('invitees:' || (SELECT v FROM fx WHERE k = 'event'))
    AND public.issue_4273_source_name((SELECT v FROM fx WHERE k = 'brand'), 'invitees:' || (SELECT v FROM fx WHERE k = 'event')) = 'Invited to Invite night',
    'H-09a invitees:<event> is a valid, named Blast source');
  SELECT count(*) INTO n FROM public.issue_4273_combined_identities((SELECT v FROM fx WHERE k = 'brand'),
    jsonb_build_array('invitees:' || (SELECT v FROM fx WHERE k = 'event'))) i
   WHERE i.brand_person_id = (SELECT v FROM fx WHERE k = 'p4');
  PERFORM pg_temp.ok(n = 1, 'H-09b the phone-contacts invitee is in the invitees source');
  SELECT a.reason INTO v_reason FROM public.biz_brand_person_authorized_contact_v2((SELECT v FROM fx WHERE k = 'brand'),
    (SELECT v FROM fx WHERE k = 'p4'), 'sms', 'marketing_blast') a;
  PERFORM pg_temp.ok(v_reason = 'invite_only_contact', 'H-09c a general Blast still refuses them (invite_only_contact)');
  PERFORM pg_temp.ok(public.issue_4764_invitee_blast_allows((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'p4'),
      'invitees:' || (SELECT v FROM fx WHERE k = 'event'))
    AND NOT public.issue_4764_invitee_blast_allows((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'p4'), 'book')
    AND NOT public.issue_4764_invitee_blast_allows((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'p4'),
      'invitees:' || gen_random_uuid()),
    'H-09d the exception holds only for that event''s invitees source');
  SELECT count(*) INTO n FROM public.issue_4273_decided_people((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'brand'),
    jsonb_build_array('invitees:' || (SELECT v FROM fx WHERE k = 'event')), 'sms') d
   WHERE d.brand_person_id = (SELECT v FROM fx WHERE k = 'p4') AND d.normalized_contact IS NOT NULL;
  PERFORM pg_temp.ok(n = 1, 'H-09e the invitees Blast judges their number (not refused as invite-only)');
  SELECT count(*) INTO n FROM public.issue_4273_decided_people((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'brand'),
    jsonb_build_array('book'), 'sms') d
   WHERE d.brand_person_id = (SELECT v FROM fx WHERE k = 'p4') AND d.allowed;
  PERFORM pg_temp.ok(n = 0, 'H-09f a Your Book Blast does not reach them');
END $h9$;

-- H-10 C6 picker row.
DO $h10$
DECLARE r jsonb; row jsonb; refused text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', (SELECT v FROM fx WHERE k = 'owner')::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', (SELECT v FROM fx WHERE k = 'owner'))::text, true);
  r := public.biz_marketing_event_invitee_audiences_v1((SELECT v FROM fx WHERE k = 'owner'), (SELECT v FROM fx WHERE k = 'brand'));
  SELECT x INTO row FROM jsonb_array_elements(r) x WHERE x ->> 'eventId' = (SELECT v FROM fx WHERE k = 'event')::text;
  PERFORM pg_temp.ok(row IS NOT NULL AND row ->> 'name' = 'Invited to Invite night'
      AND (row ->> 'inviteeCount')::int = (SELECT count(DISTINCT i.brand_person_id) FROM public.brand_offering_invites i
        WHERE i.event_id = (SELECT v FROM fx WHERE k = 'event') AND i.status = 'active' AND i.superseded_by_invite_id IS NULL),
    'H-10a the picker lists Invited to Invite night with its active invitee count (' || COALESCE(row::text, 'none') || ')');
  PERFORM set_config('request.jwt.claim.sub', (SELECT v FROM fx WHERE k = 'stranger')::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', (SELECT v FROM fx WHERE k = 'stranger'))::text, true);
  BEGIN
    PERFORM public.biz_marketing_event_invitee_audiences_v1((SELECT v FROM fx WHERE k = 'stranger'), (SELECT v FROM fx WHERE k = 'brand'));
    refused := 'no';
  EXCEPTION WHEN OTHERS THEN refused := SQLERRM;
  END;
  PERFORM pg_temp.ok(refused = 'book_blast_forbidden', 'H-10b a stranger cannot list invitee audiences (' || refused || ')');
END $h10$;

ROLLBACK;
