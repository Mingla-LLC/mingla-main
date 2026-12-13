-- MINGLA-INVARIANT: I-4764-PHONE-CONTACTS-INVITE-ONLY | issue #4764 | A Book person whose every live source is a phone-contacts import is refused by the Blast authority with reason invite_only_contact and still allowed for offering_invitation; any other live source lifts it.
-- #4764 contacts track S5 + C1: phone contacts come in through the #1775 import
-- rail as source 'phone_contacts' (v2 consent only) and are for invites only.
--
-- Invariant declared here:
--   I-4764-PHONE-CONTACTS-INVITE-ONLY | issue #4764 | a Book person whose every
--   live source is a phone-contacts import is refused by the Blast authority
--   (biz_brand_person_authorized_contact_v2, 'marketing_blast') with reason
--   'invite_only_contact', and is still allowed for 'offering_invitation'. Any
--   other live source (RSVP, order, ticket, booking, manual, file import) lifts it.
--
--   P-01 existing batches default to source 'file'; a file batch can never
--        carry the v2 consent, a phone batch only the v2 consent
--   P-02 issue_4764_mark_import_source marks only an inspected batch of the
--        same brand and actor; service_role only
--   P-03 a phone-contacts-only person: Blast refused (invite_only_contact),
--        invite allowed
--   P-04 the same person after an RSVP link: Blast allowed again
--   P-05 a file-imported person is unaffected
--   P-06 the phone-contacts entry switch (phone_contacts_invites_v1) is seeded OFF
--
-- FAILS-ON-REVERT: drop the authority patch -> P-03a fails.
\set ON_ERROR_STOP on
BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION '#4764 phone contacts FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

CREATE TEMP TABLE fx (k text PRIMARY KEY, v uuid) ON COMMIT DROP;

DO $fx$
DECLARE
  v_owner uuid := gen_random_uuid(); v_brand uuid := gen_random_uuid(); v_event uuid := gen_random_uuid();
  v_phone_batch uuid := gen_random_uuid(); v_file_batch uuid := gen_random_uuid();
  v_p1 uuid := gen_random_uuid(); v_p2 uuid := gen_random_uuid();
  v_r1 uuid := gen_random_uuid(); v_r2 uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v_owner, 'pc-owner-4764@example.test');
  INSERT INTO public.creator_accounts(id) VALUES (v_owner);
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency)
    VALUES (v_brand, v_owner, 'Harmattan Club', 'harmattan-pc-' || v_brand, 'stripe', 'US', 'USD', 'USD');
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, published_at, rsvp_capacity)
    VALUES (v_event, v_brand, 'Phone night', 'pc-' || v_event, 'rsvp', 'scheduled', 'private', 'UTC', 'USD', now(), 50);
  INSERT INTO public.brand_contact_import_batches(id, brand_id, actor_user_id, state, file_sha256, file_name,
      file_size_bytes, row_count, original_headers, detected_provider, dialect, inspection_token_hash, inspection_expires_at)
    VALUES (v_phone_batch, v_brand, v_owner, 'inspected', repeat('e', 64), 'phone-contacts.csv', 10, 1, '["name","phone"]'::jsonb,
            'generic', 'comma', repeat('f', 64), now() + interval '1 hour'),
           (v_file_batch, v_brand, v_owner, 'inspected', repeat('d', 64), 'guests.csv', 10, 1, '["name","phone"]'::jsonb,
            'generic', 'comma', repeat('c', 64), now() + interval '1 hour');
  INSERT INTO public.brand_contact_import_rows(id, batch_id, row_number, row_fingerprint, outcome) VALUES
    (v_r1, v_phone_batch, 2, repeat('1', 64), 'added'), (v_r2, v_file_batch, 2, repeat('2', 64), 'added');
  INSERT INTO public.brand_people(id, brand_id, display_name) VALUES (v_p1, v_brand, 'Phone Friend'), (v_p2, v_brand, 'File Friend');
  INSERT INTO public.brand_person_source_links(brand_id, brand_person_id, source_kind, source_id, link_method, source_occurred_at)
    VALUES (v_brand, v_p1, 'import', v_r1, 'normalized_address', now()),
           (v_brand, v_p2, 'import', v_r2, 'normalized_address', now());
  INSERT INTO public.brand_person_contact_methods(brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary)
    VALUES (v_brand, v_p1, 'phone', '+14155550201', 'brand_owned', true, true),
           (v_brand, v_p2, 'phone', '+14155550202', 'brand_owned', true, true);
  INSERT INTO fx VALUES ('owner', v_owner), ('brand', v_brand), ('event', v_event), ('phone_batch', v_phone_batch),
    ('file_batch', v_file_batch), ('p1', v_p1), ('p2', v_p2);
END $fx$;

-- P-01
DO $p1$
DECLARE refused boolean := false;
BEGIN
  PERFORM pg_temp.ok((SELECT source FROM public.brand_contact_import_batches WHERE id = (SELECT v FROM fx WHERE k = 'file_batch')) = 'file',
    'P-01a a batch defaults to source file');
  BEGIN
    UPDATE public.brand_contact_import_batches SET attestation_version = 'contact-import-attestation-v2'
     WHERE id = (SELECT v FROM fx WHERE k = 'file_batch');
  EXCEPTION WHEN check_violation THEN refused := true;
  END;
  PERFORM pg_temp.ok(refused, 'P-01b a file batch cannot carry the phone-contacts consent');
END $p1$;

-- P-02
DO $p2$
DECLARE refused boolean := false;
BEGIN
  PERFORM pg_temp.ok(public.issue_4764_mark_import_source((SELECT v FROM fx WHERE k = 'phone_batch'), (SELECT v FROM fx WHERE k = 'brand'),
    (SELECT v FROM fx WHERE k = 'owner'), 'phone_contacts') = 'phone_contacts', 'P-02a an inspected batch is marked phone_contacts');
  BEGIN
    PERFORM public.issue_4764_mark_import_source((SELECT v FROM fx WHERE k = 'phone_batch'), (SELECT v FROM fx WHERE k = 'brand'),
      gen_random_uuid(), 'phone_contacts');
  EXCEPTION WHEN object_not_in_prerequisite_state THEN refused := true;
  END;
  PERFORM pg_temp.ok(refused, 'P-02b another actor cannot mark the batch');
  PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', 'public.issue_4764_mark_import_source(uuid,uuid,uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_4764_mark_import_source(uuid,uuid,uuid,text)', 'EXECUTE'),
    'P-02c marking is service_role only');
  refused := false;
  BEGIN
    UPDATE public.brand_contact_import_batches SET attestation_version = 'contact-import-attestation-v1'
     WHERE id = (SELECT v FROM fx WHERE k = 'phone_batch');
  EXCEPTION WHEN check_violation THEN refused := true;
  END;
  PERFORM pg_temp.ok(refused, 'P-02d a phone-contacts batch cannot carry the file consent');
END $p2$;

-- P-03
DO $p3$
DECLARE b record; i record;
BEGIN
  SELECT * INTO b FROM public.biz_brand_person_authorized_contact_v2((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'p1'), 'sms', 'marketing_blast');
  PERFORM pg_temp.ok(NOT b.allowed AND b.reason = 'invite_only_contact', 'P-03a a phone-contacts-only person is not in Blasts');
  SELECT * INTO i FROM public.biz_brand_person_authorized_contact_v2((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'p1'), 'sms', 'offering_invitation');
  PERFORM pg_temp.ok(i.reason IS DISTINCT FROM 'invite_only_contact', 'P-03b the same person can still be invited (' || i.reason || ')');
END $p3$;

-- P-04: the person RSVPs (any non-import live source lifts the restriction).
DO $p4$
DECLARE b record;
BEGIN
  INSERT INTO public.brand_person_source_links(brand_id, brand_person_id, source_kind, source_id, link_method, source_occurred_at)
    VALUES ((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'p1'), 'manual', gen_random_uuid(), 'manual_resolution', now());
  SELECT * INTO b FROM public.biz_brand_person_authorized_contact_v2((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'p1'), 'sms', 'marketing_blast');
  PERFORM pg_temp.ok(b.reason IS DISTINCT FROM 'invite_only_contact', 'P-04 another source lifts the invite-only rule (' || b.reason || ')');
END $p4$;

-- P-05
DO $p5$
DECLARE b record;
BEGIN
  SELECT * INTO b FROM public.biz_brand_person_authorized_contact_v2((SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'p2'), 'sms', 'marketing_blast');
  PERFORM pg_temp.ok(b.reason IS DISTINCT FROM 'invite_only_contact', 'P-05 a file-imported person is unaffected (' || b.reason || ')');
END $p5$;

-- P-06 the contacts entry ships dark: the switch row exists and is OFF.
DO $p6$
BEGIN
  PERFORM pg_temp.ok((SELECT NOT is_enabled FROM public.feature_flags WHERE flag_key = 'phone_contacts_invites_v1') IS TRUE,
    'P-06 phone_contacts_invites_v1 is seeded and OFF');
END $p6$;

ROLLBACK;
