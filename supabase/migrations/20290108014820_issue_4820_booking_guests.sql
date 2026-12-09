-- Issue #4820 (guests addendum, Seth approved 8 Dec 2026): the person booking
-- a call may invite up to 5 other people. Each one is a guest on the Google
-- Calendar event (Google sends them the invite with the Meet link).
--
-- 1. book_call_leads.guest_emails text[] NOT NULL DEFAULT '{}': the guests
--    invited at booking, lower-case, at most 5, no duplicates
--    (book_call_guest_emails_ok, the same address pattern the leads.email_key
--    CHECK uses). Written only by growth-tools-book with the service role.
--    lead_ingest reads the booker's email only, so a guest never becomes a
--    lead.
-- 2. admin_calendar_calls gains guest_count (a number, never an address), by
--    a checked in-place patch on the installed body (the pg_temp patch
--    pattern from 20290106004810): a drifted body fails this migration.
-- 3. admin_book_call_guests(booking id) returns the addresses, behind
--    leads_can_view, the same permission that guards the booker's email in
--    admin_lead_get. Never anon.
--
-- RLS on book_call_leads is unchanged (on, no policies, service role only).
--
-- ROLLBACK (no down file): DROP FUNCTION public.admin_book_call_guests(uuid);
-- rerun the admin_calendar_calls patch the other way (new text back to the
-- anchor); ALTER TABLE public.book_call_leads DROP CONSTRAINT
-- book_call_leads_guest_emails_check, DROP COLUMN guest_emails; DROP FUNCTION
-- public.book_call_guest_emails_ok(text[]).
--
-- Test: supabase/migrations/__tests__/issue_4820_booking_guests.implementor.pg17.test.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.book_call_guest_emails_ok(p_emails text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_emails IS NOT NULL
     AND pg_catalog.cardinality(p_emails) <= 5
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_emails) AS e(v)
        WHERE e.v IS NULL
           OR e.v <> pg_catalog.lower(pg_catalog.btrim(e.v))
           OR pg_catalog.char_length(e.v) > 254
           OR e.v !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
     AND (SELECT pg_catalog.count(DISTINCT e.v) FROM pg_catalog.unnest(p_emails) AS e(v))
         = pg_catalog.cardinality(p_emails)
$$;
REVOKE ALL ON FUNCTION public.book_call_guest_emails_ok(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.book_call_guest_emails_ok(text[]) TO authenticated, service_role;
COMMENT ON FUNCTION public.book_call_guest_emails_ok(text[]) IS
  'Issue #4820. True when a guest list is at most 5 lower-case, trimmed, distinct addresses of at most 254 characters, each matching the leads.email_key pattern.';

ALTER TABLE public.book_call_leads
  ADD COLUMN IF NOT EXISTS guest_emails text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.book_call_leads
  ADD CONSTRAINT book_call_leads_guest_emails_check CHECK (public.book_call_guest_emails_ok(guest_emails));
COMMENT ON COLUMN public.book_call_leads.guest_emails IS
  'Issue #4820. Personal data: the people the booker invited at booking (at most 5, lower-case). Written only by growth-tools-book; read only through admin_book_call_guests. Never sent to lead_events.summary, analytics or logs. Changes made later in Google Calendar are not reflected.';

-- admin_calendar_calls: a guest count per call, never an address.
CREATE FUNCTION pg_temp.issue_4820_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_old_count integer;
BEGIN
  v_old_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_old_count <> 1 THEN
    RAISE EXCEPTION 'issue_4820 patch precondition failed for %: old %', p_sig, v_old_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

SELECT pg_temp.issue_4820_patch(
  'public.admin_calendar_calls(timestamptz, timestamptz, boolean)'::regprocedure,
  $old$|| public.crm_demo_calendar_bits(c.id)  -- #4571 W4: record and needs_linking$old$,
  $new$|| public.crm_demo_calendar_bits(c.id)  -- #4571 W4: record and needs_linking
        -- #4820: how many guests were invited at booking (a number, never an address).
        || jsonb_build_object('guest_count', cardinality(c.guest_emails))$new$
);

DO $check$
BEGIN
  IF position('''guest_count''' IN pg_get_functiondef('public.admin_calendar_calls(timestamptz, timestamptz, boolean)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'issue_4820: admin_calendar_calls does not carry guest_count after the patch';
  END IF;
END;
$check$;

COMMENT ON FUNCTION public.admin_calendar_calls(timestamptz, timestamptz, boolean) IS
  'Issue #4339: the admin Calendar''s calls layer. Every booked Book a call (Host, Creator, Local) in [p_from, p_to), at most 93 days: audience, name, call_at, city, ICP or what they make, social, Meet and calendar links, lead id, status (booked, moved, cancelled or declined), when it changed and the original time of a moved call. #4571 W4: record (the linked host card, {id, name}, or null) and needs_linking (crm_demo_needs_linking). #4743: assigned_name (who takes the call, a name, or null), assigned_to_me and assigned_at. #4810: person_id (the leads.id behind the booking via lead_events, or null); contact details come only from admin_lead_get behind leads_can_view. #4820: guest_count (how many guests were invited at booking); the addresses come only from admin_book_call_guests behind leads_can_view. Owner/admin or the beta_leads area, guard first; never anon; never an email address or phone.';
REVOKE ALL ON FUNCTION public.admin_calendar_calls(timestamptz, timestamptz, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_calendar_calls(timestamptz, timestamptz, boolean) TO authenticated, service_role;

-- The guest addresses of one booking, for a teammate who can see Leads.
CREATE FUNCTION public.admin_book_call_guests(p_booking_id uuid) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_out text[];
BEGIN
  IF NOT public.leads_can_view() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT k.guest_emails INTO v_out FROM public.book_call_leads k WHERE k.id = p_booking_id;
  RETURN COALESCE(v_out, '{}'::text[]);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_book_call_guests(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_book_call_guests(uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public.admin_book_call_guests(uuid) IS
  'Issue #4820. The guest addresses invited at booking for one book_call_leads row, in the order the booker gave them. leads_can_view first (the admin_lead_get guard), else 42501. Empty when there are none or the row is gone. Never anon.';

COMMIT;
