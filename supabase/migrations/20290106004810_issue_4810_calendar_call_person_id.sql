-- Issue #4810: the Calendar's call panel shows everything needed to reach the
-- lead (Spec v1 D1, kept by Spec v2; Seth approved 7 Dec 2026).
--
-- admin_calendar_calls(timestamptz, timestamptz, boolean) gains one field per
-- call: person_id, the leads.id whose lead_events row has
-- source_table = 'book_call_leads' and source_id = the booking id (null when
-- there is none). It is an id, never an email address or a phone: the panel
-- loads the person's contact details through admin_lead_get, behind the Leads
-- permission (leads_can_view), so a calendar viewer without Leads access sees
-- none of them.
--
-- The change is a checked in-place patch on the INSTALLED definition (the
-- pg_temp.issue_4743_patch pattern from 20290101134743): #4571 W4 rewrote the
-- body and #4743 changed what it calls, so the body is never copied from an
-- older file. If the installed body has drifted so the anchor line is not
-- there exactly once, this migration fails and changes nothing. The gate
-- (is_admin_user or the beta_leads area, guard first), the 93-day range rule,
-- SECURITY DEFINER, search_path and grants are untouched (CREATE OR REPLACE
-- keeps the ACL); the grants are restated below anyway.
--
-- lead_events_source_row UNIQUE (source_table, source_id) makes the lookup an
-- index probe with at most one row.
--
-- Rollback: rerun the patch the other way (replace the new text with the old
-- anchor), or re-apply 20290101134743's COMMENT and the #4571 W4 body; Admin
-- reads person_id as optional and shows "No lead record for this booking yet."
-- without it.
--
-- Test: supabase/migrations/__tests__/issue_4810_calendar_call_person_id.implementor.pg17.test.sql

CREATE FUNCTION pg_temp.issue_4810_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_old_count integer;
BEGIN
  v_old_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_old_count <> 1 THEN
    RAISE EXCEPTION 'issue_4810 patch precondition failed for %: old %', p_sig, v_old_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

SELECT pg_temp.issue_4810_patch(
  'public.admin_calendar_calls(timestamptz, timestamptz, boolean)'::regprocedure,
  $old$|| public.crm_demo_calendar_bits(c.id)  -- #4571 W4: record and needs_linking$old$,
  $new$|| public.crm_demo_calendar_bits(c.id)  -- #4571 W4: record and needs_linking
        -- #4810: the person's lead id (never an email or phone); null when none.
        || jsonb_build_object('person_id', (SELECT le.lead_id FROM public.lead_events le
                                              WHERE le.source_table = 'book_call_leads' AND le.source_id = c.id))$new$
);

DO $check$
BEGIN
  IF position('''person_id''' IN pg_get_functiondef('public.admin_calendar_calls(timestamptz, timestamptz, boolean)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'issue_4810: admin_calendar_calls does not carry person_id after the patch';
  END IF;
END;
$check$;

COMMENT ON FUNCTION public.admin_calendar_calls(timestamptz, timestamptz, boolean) IS
  'Issue #4339: the admin Calendar''s calls layer. Every booked Book a call (Host, Creator, Local) in [p_from, p_to), at most 93 days: audience, name, call_at, city, ICP or what they make, social, Meet and calendar links, lead id, status (booked, moved, cancelled or declined), when it changed and the original time of a moved call. #4571 W4: record (the linked host card, {id, name}, or null) and needs_linking (crm_demo_needs_linking). #4743: assigned_name (who takes the call, a name, or null), assigned_to_me and assigned_at. #4810: person_id (the leads.id behind the booking via lead_events, or null); contact details come only from admin_lead_get behind leads_can_view. Owner/admin or the beta_leads area, guard first; never anon; never an email address or phone.';
REVOKE ALL ON FUNCTION public.admin_calendar_calls(timestamptz, timestamptz, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_calendar_calls(timestamptz, timestamptz, boolean) TO authenticated, service_role;
