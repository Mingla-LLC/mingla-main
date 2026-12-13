-- MINGLA-INVARIANT: I-4764-PRIVATE-RSVP-INVITE-ONLY | issue #4764 | A new event_rsvps row on a private RSVP exists only for the brand's owner/staff, an invitee whose account is linked to an active invite, or a signed-in account that proved the contact an active, unexpired, unrevoked invite link was sent to.
-- #4764 contacts track S1 + S2: invite links are checked, and a Guest list only
-- (private) RSVP opens and accepts RSVPs only for the people it invited.
--
-- Invariant declared here:
--   I-4764-PRIVATE-RSVP-INVITE-ONLY | issue #4764 | a new event_rsvps row on a
--   private RSVP exists only for the brand's owner/staff, an invitee whose
--   account is linked to an active invite, or a signed-in account that proved
--   the contact an active, unexpired, unrevoked invite link was sent to.
--   Enforced by issue_4764_rsvp_invite_gate (BEFORE INSERT on event_rsvps).
--
-- Cases (each executes the real functions against the full migration chain):
--   G-01 pg_public_rsvp_by_slug still returns NULL for a private RSVP (U-04 kept)
--   G-02 a valid link opens the private RSVP page (same payload shape as the
--        public reader), proof = phone; expired, revoked, removed-invite and
--        garbage links open nothing; a link to a public RSVP says 'ordinary'
--   G-03 signed out, no link -> rsvp_invite_required
--   G-04 signed out, valid link -> rsvp_invite_sign_in_required
--   G-05 signed in, account has NOT proved the invited number -> rsvp_invite_not_yours
--   G-06 signed in, account proved the number, valid link -> RSVP saved and joined
--        to the invitee's Book person with link_method='invite_token' (no new person)
--   G-07 owner RSVPs without a link; an invitee whose account is linked RSVPs
--        without a link
--   G-08 public RSVP and ticketed private events are untouched by the gate
--   G-09 grants: admission/open RPCs are service_role only
--
-- FAILS-ON-REVERT: drop the gate trigger -> G-03/G-04/G-05 fail; drop the link
-- trigger -> G-06b fails; widen pg_public_rsvp_by_slug -> G-01 fails.
\set ON_ERROR_STOP on
BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION '#4764 invite links FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

CREATE OR REPLACE FUNCTION pg_temp.submit(p_event uuid, p_user uuid, p_hash text)
RETURNS text LANGUAGE plpgsql AS $s$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.headers',
    CASE WHEN p_hash IS NULL THEN '{}' ELSE json_build_object('x-mingla-invite-token-hash', p_hash)::text END, true);
  v := public.submit_event_rsvp_with_delivery(
    p_event, p_user, 'Ada Guest', 'g' || floor(random() * 1e9)::bigint || '@example.test',
    '+1415' || (2000000 + floor(random() * 7999999))::bigint, 'going', 0, '[]'::jsonb, NULL, 'US');
  PERFORM set_config('request.headers', '{}', true);
  RETURN 'ok:' || (v ->> 'rsvpId');
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('request.headers', '{}', true);
  RETURN 'err:' || SQLERRM;
END $s$;

CREATE TEMP TABLE fx (k text PRIMARY KEY, v text) ON COMMIT DROP;

DO $fx$
DECLARE
  v_owner uuid := gen_random_uuid(); v_brand uuid := gen_random_uuid();
  v_guest uuid := gen_random_uuid(); v_stranger uuid := gen_random_uuid(); v_linked uuid := gen_random_uuid();
  v_priv uuid := gen_random_uuid(); v_pub uuid := gen_random_uuid(); v_tix uuid := gen_random_uuid();
  v_person uuid := gen_random_uuid(); v_person2 uuid := gen_random_uuid(); v_person3 uuid := gen_random_uuid();
  v_contact uuid := gen_random_uuid(); v_contact3 uuid := gen_random_uuid();
  v_invite uuid := gen_random_uuid(); v_invite2 uuid := gen_random_uuid(); v_invite3 uuid := gen_random_uuid();
  v_invite_pub uuid := gen_random_uuid();
  e uuid; t text;
BEGIN
  INSERT INTO auth.users(id, email) VALUES
    (v_owner, 'owner-4764@example.test'), (v_guest, 'guest-4764@example.test'),
    (v_stranger, 'stranger-4764@example.test'), (v_linked, 'linked-4764@example.test');
  INSERT INTO public.creator_accounts(id) VALUES (v_owner);
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency)
    VALUES (v_brand, v_owner, 'Harmattan Club', 'harmattan-4764-' || v_brand, 'stripe', 'US', 'USD', 'USD');
  FOREACH e IN ARRAY ARRAY[v_priv, v_pub, v_tix] LOOP
    INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency,
                              published_at, location_text, rsvp_capacity, rsvp_approval_mode)
      VALUES (e, v_brand, 'Guest list ' || e, 'gl-' || e,
              CASE WHEN e = v_tix THEN 'event' ELSE 'rsvp' END, 'scheduled',
              CASE WHEN e = v_pub THEN 'public' ELSE 'private' END, 'UTC', 'USD', now(), 'The Back Room',
              CASE WHEN e = v_tix THEN NULL ELSE 40 END, CASE WHEN e = v_tix THEN 'auto' ELSE 'auto' END);
    INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
      VALUES (e, now() + interval '10 days', now() + interval '10 days 4 hours', 'UTC', true);
  END LOOP;
  INSERT INTO public.brand_people(id, brand_id, display_name) VALUES (v_person, v_brand, 'Ada Guest');
  INSERT INTO public.brand_people(id, brand_id, display_name, linked_user_id) VALUES (v_person2, v_brand, 'Linked Guest', v_linked);
  INSERT INTO public.brand_people(id, brand_id, display_name) VALUES (v_person3, v_brand, 'Bola Guest');
  INSERT INTO public.brand_person_contact_methods(id, brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary)
    VALUES (v_contact, v_brand, v_person, 'phone', '+14155550123', 'brand_owned', true, true),
           (v_contact3, v_brand, v_person3, 'phone', '+14155550999', 'brand_owned', true, true);
  INSERT INTO public.brand_offering_invites(id, brand_id, event_id, brand_person_id, origin) VALUES
    (v_invite, v_brand, v_priv, v_person, 'attached_blast'),
    (v_invite2, v_brand, v_priv, v_person2, 'attached_blast'),
    (v_invite3, v_brand, v_priv, v_person3, 'attached_blast'),
    (v_invite_pub, v_brand, v_pub, v_person3, 'attached_blast');
  INSERT INTO public.marketing_send_groups(id, event_id, brand_id, purpose, client_request_id, channels,
    selection_snapshot, selected_count, eligible_count, reachable_count, queued_count, eligibility_hash,
    quote_hash, quoted_at, execution_snapshot_hash, created_by) VALUES
    (v_priv, v_priv, v_brand, 'invitation', v_priv, ARRAY['sms'], '{}', 3, 3, 3, 3, repeat('1', 64), repeat('2', 64), now(), repeat('3', 64), v_owner),
    (v_pub, v_pub, v_brand, 'invitation', v_pub, ARRAY['sms'], '{}', 1, 1, 1, 1, repeat('1', 64), repeat('2', 64), now(), repeat('3', 64), v_owner);
  INSERT INTO public.brand_offering_invite_delivery_attempts(id, invite_id, send_group_id, contact_method_id, channel, attempt_kind, attempt_ordinal, status) VALUES
    (v_invite, v_invite, v_priv, v_contact, 'sms', 'initial', 1, 'sent'),
    (v_person3, v_invite3, v_priv, v_contact3, 'sms', 'initial', 1, 'sent'),
    (v_contact3, v_invite3, v_priv, v_contact3, 'sms', 'reminder', 2, 'sent'),
    (v_invite_pub, v_invite_pub, v_pub, v_contact3, 'sms', 'initial', 1, 'sent');
  INSERT INTO public.brand_offering_invite_tokens(invite_id, delivery_attempt_id, token_hash, contact_method_id, expires_at) VALUES
    (v_invite, v_invite, repeat('a', 64), v_contact, now() + interval '7 days'),
    (v_invite3, v_person3, repeat('b', 64), v_contact3, now() - interval '1 minute'),
    (v_invite3, v_contact3, repeat('c', 64), v_contact3, now() + interval '7 days'),
    (v_invite_pub, v_invite_pub, repeat('d', 64), v_contact3, now() + interval '7 days');
  UPDATE public.brand_offering_invite_tokens SET revoked_at = now() WHERE token_hash = repeat('c', 64);
  -- The guest proved the invited number (the #4508 proof); the stranger did not.
  INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (v_guest, '+14155550123');
  INSERT INTO fx VALUES ('owner', v_owner), ('guest', v_guest), ('stranger', v_stranger), ('linked', v_linked),
    ('priv', v_priv), ('pub', v_pub), ('tix', v_tix), ('person', v_person), ('invite', v_invite),
    ('brand_slug', 'harmattan-4764-' || v_brand), ('priv_slug', 'gl-' || v_priv);
END $fx$;

-- G-01
SELECT pg_temp.ok(public.pg_public_rsvp_by_slug((SELECT v FROM fx WHERE k='brand_slug'), (SELECT v FROM fx WHERE k='priv_slug')) IS NULL,
  'G-01 public reader stays closed for a private RSVP');

-- G-02
DO $g2$
DECLARE r jsonb; pub json;
BEGIN
  r := public.biz_offering_invite_open_v1(repeat('a', 64));
  PERFORM pg_temp.ok(r ->> 'state' = 'ok' AND r ->> 'proof' = 'phone'
    AND r #>> '{rsvp,id}' = (SELECT v FROM fx WHERE k='priv'), 'G-02a valid link opens the private RSVP');
  UPDATE public.events SET visibility = 'public' WHERE id = (SELECT v FROM fx WHERE k='priv')::uuid;
  pub := public.pg_public_rsvp_by_slug((SELECT v FROM fx WHERE k='brand_slug'), (SELECT v FROM fx WHERE k='priv_slug'));
  UPDATE public.events SET visibility = 'private' WHERE id = (SELECT v FROM fx WHERE k='priv')::uuid;
  PERFORM pg_temp.ok(
    (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(r -> 'rsvp') k)
      = (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(pub::jsonb) k),
    'G-02b private payload has exactly the public reader''s keys');
  PERFORM pg_temp.ok(public.biz_offering_invite_open_v1(repeat('b', 64)) ->> 'state' = 'invalid', 'G-02c expired link opens nothing');
  PERFORM pg_temp.ok(public.biz_offering_invite_open_v1(repeat('c', 64)) ->> 'state' = 'invalid', 'G-02d revoked link opens nothing');
  PERFORM pg_temp.ok(public.biz_offering_invite_open_v1('not-a-hash') ->> 'state' = 'invalid', 'G-02e garbage opens nothing');
  PERFORM pg_temp.ok(public.biz_offering_invite_open_v1(repeat('d', 64)) ->> 'state' = 'ordinary', 'G-02f public RSVP link is ordinary');
END $g2$;

-- G-03 .. G-05
SELECT pg_temp.ok(pg_temp.submit((SELECT v FROM fx WHERE k='priv')::uuid, NULL, NULL) LIKE 'err:rsvp_invite_required%',
  'G-03 signed out without a link is refused');
SELECT pg_temp.ok(pg_temp.submit((SELECT v FROM fx WHERE k='priv')::uuid, NULL, repeat('a', 64)) LIKE 'err:rsvp_invite_sign_in_required%',
  'G-04 signed out with a valid link must sign in');
SELECT pg_temp.ok(pg_temp.submit((SELECT v FROM fx WHERE k='priv')::uuid, (SELECT v FROM fx WHERE k='stranger')::uuid, repeat('a', 64)) LIKE 'err:rsvp_invite_not_yours%',
  'G-05 an account that did not prove the number is refused');
SELECT pg_temp.ok(pg_temp.submit((SELECT v FROM fx WHERE k='priv')::uuid, (SELECT v FROM fx WHERE k='guest')::uuid, repeat('c', 64)) LIKE 'err:rsvp_invite_required%',
  'G-05b a revoked link admits nobody');

-- G-06
DO $g6$
DECLARE r text; v_rsvp uuid; v_people_before integer; v_people_after integer; v_link record;
BEGIN
  SELECT count(*) INTO v_people_before FROM public.brand_people WHERE brand_id = (SELECT brand_id FROM public.events WHERE id = (SELECT v FROM fx WHERE k='priv')::uuid);
  r := pg_temp.submit((SELECT v FROM fx WHERE k='priv')::uuid, (SELECT v FROM fx WHERE k='guest')::uuid, repeat('a', 64));
  PERFORM pg_temp.ok(r LIKE 'ok:%', 'G-06a the invitee who proved the number RSVPs (' || r || ')');
  v_rsvp := substr(r, 4)::uuid;
  -- The active link may be re-stamped by the #4828 Book add that fires after
  -- ours; what must hold is that the RSVP's live person IS the invitee and the
  -- link-method record of the invite exists.
  SELECT * INTO v_link FROM public.brand_person_source_links
   WHERE source_kind = 'event_rsvp' AND source_id = v_rsvp AND detached_at IS NULL;
  PERFORM pg_temp.ok(v_link.brand_person_id = (SELECT v FROM fx WHERE k='person')::uuid
    AND EXISTS (SELECT 1 FROM public.brand_person_source_links s
                 WHERE s.source_kind = 'event_rsvp' AND s.source_id = v_rsvp
                   AND s.link_method = 'invite_token'
                   AND s.offering_invite_id = (SELECT v FROM fx WHERE k='invite')::uuid),
    'G-06b the RSVP joins the invitee''s Book person through the link');
  SELECT count(*) INTO v_people_after FROM public.brand_people WHERE brand_id = (SELECT brand_id FROM public.events WHERE id = (SELECT v FROM fx WHERE k='priv')::uuid);
  PERFORM pg_temp.ok(v_people_after = v_people_before, 'G-06c no duplicate Book person');
END $g6$;

-- G-07
SELECT pg_temp.ok(pg_temp.submit((SELECT v FROM fx WHERE k='priv')::uuid, (SELECT v FROM fx WHERE k='owner')::uuid, NULL) LIKE 'ok:%',
  'G-07a the owner RSVPs without a link');
SELECT pg_temp.ok(pg_temp.submit((SELECT v FROM fx WHERE k='priv')::uuid, (SELECT v FROM fx WHERE k='linked')::uuid, NULL) LIKE 'ok:%',
  'G-07b an invitee with a linked account RSVPs without a link');

-- G-08
SELECT pg_temp.ok(pg_temp.submit((SELECT v FROM fx WHERE k='pub')::uuid, NULL, NULL) LIKE 'ok:%',
  'G-08a a public RSVP is unchanged');
SELECT pg_temp.ok((public.biz_rsvp_invite_admission_v1((SELECT v FROM fx WHERE k='tix')::uuid, NULL, NULL) ->> 'reason') = 'not_guest_list_only',
  'G-08b ticketed private (#1931) is not gated here');

-- G-09
SELECT pg_temp.ok(NOT has_function_privilege('anon', 'public.biz_offering_invite_open_v1(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.biz_offering_invite_open_v1(text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.biz_rsvp_invite_admission_v1(uuid,uuid,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.biz_rsvp_invite_admission_v1(uuid,uuid,text)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.biz_offering_invite_open_v1(text)', 'EXECUTE'),
  'G-09 open and admission RPCs are service_role only');

ROLLBACK;
