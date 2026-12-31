-- #4764: people a host adds from their phone contacts get Blasts, exactly like
-- people the host imports from a file.
--
-- Product decision (2026-12-31, on #4764): the host adds people from their phone
-- in order to reach them, and confirms, once per import, that these people are
-- OK with being contacted (consent v2, recorded on the batch with the actor, the
-- time and the exact words). This retires rule C1 of 20290116064764, which
-- refused such a person for 'marketing_blast' with reason 'invite_only_contact',
-- and the exception in 20290116074764 that let only that event's invitees Blast
-- reach them.
--
-- What does not change: opt-outs. Suppressions, can_send, withheld consent and
-- the send verdict are judged after the removed check, for every person alike.
--
-- No person had been added from phone contacts under the old rule when this was
-- written (the entry was switched off), so nobody was told anything different.
-- The entry switch phone_contacts_invites_v1 is not touched here.
--
-- Invariant I-4764-PHONE-CONTACTS-BLAST-LIKE-FILES (declared in
-- __tests__/issue_4764_phone_contacts_import.pg17.test.sql).

-- Edits a live function body in place (the #4764 / #4820 pg_temp patcher shape).
-- Safe to re-run: text that is already gone is left alone, and the check at the
-- end stops the migration unless every body reached the intended state.
CREATE OR REPLACE FUNCTION pg_temp.issue_4764_replace_once(p_fn regprocedure, p_old text, p_new text)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_fn);
  v_count integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
BEGIN
  IF v_count > 1 THEN
    RAISE EXCEPTION 'issue_4764_anchor_count:%:%', p_fn, v_count;
  END IF;
  IF v_count = 0 THEN
    RETURN;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$patch$;

-- 1. The one Blast authority stops refusing phone contacts.
SELECT pg_temp.issue_4764_replace_once(
  'public.biz_brand_person_authorized_contact_v2(uuid,uuid,text,text)'::regprocedure,
  $old$
 -- #4764 C1 invite-only
 IF p_category_key='marketing_blast' AND public.issue_4764_is_invite_only_person(v_person) THEN
   RETURN QUERY SELECT NULL::uuid,v_linked_user,NULL::text,false,'invite_only_contact'::text; RETURN;
 END IF;$old$,
  '');

-- 2. Every Book person in a Blast is judged as a Blast, invitees included.
SELECT pg_temp.issue_4764_replace_once(
  'public.issue_4273_decided_people(uuid,uuid,jsonb,text)'::regprocedure,
  $old$          CASE WHEN public.issue_4764_invitee_blast_allows(p_brand_id, i.brand_person_id, i.source_key)
               THEN 'offering_invitation' ELSE 'marketing_blast' END) a$old$,
  $new$          'marketing_blast') a$new$);
SELECT pg_temp.issue_4764_replace_once(
  'public.issue_4273_decided_people(uuid,uuid,jsonb,text)'::regprocedure,
  $old$-- #4764 C6 invitee consent

$old$,
  '');

-- 3. Nothing calls these any more.
DROP FUNCTION IF EXISTS public.issue_4764_invitee_blast_allows(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.issue_4764_is_invite_only_person(uuid);

-- 4. The end state, or nothing: no function refuses phone contacts or still calls
--    a dropped helper, and Book people in a Blast are judged as a Blast.
CREATE OR REPLACE FUNCTION pg_temp.issue_4764_verify()
RETURNS void
LANGUAGE plpgsql
AS $verify$
DECLARE v_left text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_left
    FROM pg_proc p
   WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
     AND p.prosrc ~ 'invite_only_contact|issue_4764_is_invite_only_person|issue_4764_invitee_blast_allows';
  IF v_left IS NOT NULL THEN
    RAISE EXCEPTION 'issue_4764_invite_only_rule_left_in:%', v_left;
  END IF;
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.issue_4273_decided_people(uuid,uuid,jsonb,text)'::regprocedure)
     !~ 'biz_brand_person_authorized_contact_v2\(p_brand_id, i\.brand_person_id, p_channel,\s+''marketing_blast''\) a' THEN
    RAISE EXCEPTION 'issue_4764_book_people_not_judged_as_blast';
  END IF;
END
$verify$;
SELECT pg_temp.issue_4764_verify();
