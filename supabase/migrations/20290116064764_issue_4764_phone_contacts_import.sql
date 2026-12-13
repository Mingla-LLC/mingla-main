-- #4764 contacts track, server S5 + C1/C6: phone contacts come into Your Book
-- through the SAME #1775 import rail (inspect, preview, execute, outcome grid),
-- marked as source 'phone_contacts' with the v2 consent statement, and are for
-- invites only.
--
--   S5  brand_contact_import_batches.source  'file' (default, every existing
--       row) or 'phone_contacts'. A phone-contacts batch may carry only the v2
--       attestation; a file batch never does.
--   S5  issue_4764_mark_import_source        service_role: the contact-import
--       edge marks a just-inspected batch as phone contacts (owner, brand and
--       state checked; only while 'inspected', before consent is recorded).
--   C1  issue_4764_is_invite_only_person      a Book person whose every live
--       source is a phone-contacts import. Such a person is refused by the
--       Blast authority (biz_brand_person_authorized_contact_v2, category
--       'marketing_blast') with reason 'invite_only_contact'. Invites
--       ('offering_invitation') are unchanged. The restriction lifts by itself
--       the moment the person gains any other source (RSVP, order, ticket,
--       booking, manual add, file import): C1 "unless they later RSVP".
--   C6  An event Blast reaches that event's invitees once they RSVP (the
--       event audience source is buyers + going RSVP guests, #4596), and an
--       RSVP lifts the restriction. A Blast to invitees who have NOT replied is
--       not built here; see the open item on #4764.
--
-- Invariant I-4764-PHONE-CONTACTS-INVITE-ONLY (declared in
-- __tests__/issue_4764_phone_contacts_import.pg17.test.sql).

ALTER TABLE public.brand_contact_import_batches
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'file';
ALTER TABLE public.brand_contact_import_batches
  DROP CONSTRAINT IF EXISTS issue_4764_import_source_shape;
ALTER TABLE public.brand_contact_import_batches
  ADD CONSTRAINT issue_4764_import_source_shape CHECK (
    source IN ('file', 'phone_contacts')
    AND (attestation_version IS NULL
      OR (source = 'phone_contacts' AND attestation_version = 'contact-import-attestation-v2')
      OR (source = 'file' AND attestation_version <> 'contact-import-attestation-v2'))
  );

CREATE OR REPLACE FUNCTION public.issue_4764_mark_import_source(
  p_batch uuid,
  p_brand uuid,
  p_actor uuid,
  p_source text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE v_source text;
BEGIN
  IF p_source NOT IN ('file', 'phone_contacts') THEN
    RAISE EXCEPTION 'import_source_invalid' USING ERRCODE = '22023';
  END IF;
  UPDATE public.brand_contact_import_batches
     SET source = p_source, updated_at = now()
   WHERE id = p_batch AND brand_id = p_brand AND actor_user_id = p_actor
     AND state = 'inspected' AND attestation_version IS NULL
  RETURNING source INTO v_source;
  IF v_source IS NULL THEN
    RAISE EXCEPTION 'import_source_not_markable' USING ERRCODE = '55000';
  END IF;
  RETURN v_source;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4764_mark_import_source(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4764_mark_import_source(uuid, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_4764_is_invite_only_person(p_brand_person_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
           SELECT 1
             FROM public.brand_person_source_links s
             JOIN public.brand_contact_import_rows r ON r.id = s.source_id
             JOIN public.brand_contact_import_batches b ON b.id = r.batch_id
            WHERE s.brand_person_id = p_brand_person_id
              AND s.detached_at IS NULL
              AND s.source_kind = 'import'
              AND b.source = 'phone_contacts')
     AND NOT EXISTS (
           SELECT 1
             FROM public.brand_person_source_links s
             LEFT JOIN public.brand_contact_import_rows r
               ON s.source_kind = 'import' AND r.id = s.source_id
             LEFT JOIN public.brand_contact_import_batches b ON b.id = r.batch_id
            WHERE s.brand_person_id = p_brand_person_id
              AND s.detached_at IS NULL
              AND (s.source_kind <> 'import' OR COALESCE(b.source, 'file') <> 'phone_contacts'));
$function$;
REVOKE ALL ON FUNCTION public.issue_4764_is_invite_only_person(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4764_is_invite_only_person(uuid) TO service_role;

-- C1: patch the one Blast authority in place (the #4508 pg_get_functiondef
-- idiom): right after the person is found in the brand, a phone-contacts-only
-- person is refused for 'marketing_blast'. Fails loudly if the anchor moved.
-- A session-local pg_temp patcher (the #4764 / #4820 shape), not a DO block:
-- the patch rewrites a function body only and creates no table, so the #1860
-- RLS gate has no DDL to read here.
CREATE OR REPLACE FUNCTION pg_temp.issue_4764_patch_c1_authority()
RETURNS void
LANGUAGE plpgsql
AS $c1$
DECLARE
  v_def text;
  v_marker text := '-- #4764 C1 invite-only';
  v_anchor text := 'RETURN QUERY SELECT NULL::uuid,NULL::uuid,NULL::text,false,''person_not_in_brand''::text; RETURN;
 END IF;';
  v_count integer;
BEGIN
  SELECT pg_get_functiondef('public.biz_brand_person_authorized_contact_v2(uuid,uuid,text,text)'::regprocedure)
    INTO v_def;
  IF position(v_marker in v_def) > 0 THEN
    RAISE NOTICE '#4764: authority already carries C1; unchanged.';
    RETURN;
  END IF;
  v_count := (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'issue_4764_c1_anchor_count:%', v_count;
  END IF;
  v_def := replace(v_def, v_anchor, v_anchor || '
 ' || v_marker || '
 IF p_category_key=''marketing_blast'' AND public.issue_4764_is_invite_only_person(v_person) THEN
   RETURN QUERY SELECT NULL::uuid,v_linked_user,NULL::text,false,''invite_only_contact''::text; RETURN;
 END IF;');
  EXECUTE v_def;
END
$c1$;
SELECT pg_temp.issue_4764_patch_c1_authority();

-- ── Switch: the phone-contacts entry ships dark ─────────────────────────────
-- I-4764-PHONE-CONTACTS-SWITCH: the Host app shows "Add from my contacts" only
-- when this flag is on (and the binary carries expo-contacts). Seeded OFF; Seth
-- switches it on after the store build ships:
--   UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'phone_contacts_invites_v1';
-- The Guest list only RSVP rule, invite links and guest-list Resend/Remove are
-- not behind it. Re-running never flips an existing value.
INSERT INTO public.feature_flags(flag_key, is_enabled, description)
VALUES ('phone_contacts_invites_v1', false, '#4764 dark launch: Host "Add from my contacts" (phone contacts to guest list)')
ON CONFLICT (flag_key) DO NOTHING;
