-- #4995: the raw events table follows the event's address rule for signed-in readers.
--
-- #2489 stopped signed-out readers from selecting events.location_text and
-- events.location_geo. The same rule now holds for signed-in readers. Columns cannot
-- be withheld per person, and guests read these two columns for their own bookings, so
-- the ROW is withheld: a ticketed or RSVP event that hides its address and stores one
-- is readable from the table only by people who may have that address. Everyone else
-- keeps the public view and page functions, which already apply the rule.
--
-- Keeps the row: the host's team and admins (their own policies), buyers and ticket
-- holders, shared holders, guests who are Going and approved, and assigned door staff.
-- Trips and experiences do not store an address in these columns and are unchanged.
-- Signed-out reads are unchanged. No new row becomes readable to anyone.
--
-- event_dates and ticket_types look the event up with the reader's own access, so a
-- signed-in reader gets an extra rule that keeps dates and prices of a listed event
-- readable without reading the event row.
--
-- MINGLA-INVARIANT: I-4995-RAW-EVENT-ADDRESS-RULE | issue #4995 | a signed-in reader gets a raw events row that stores a withheld address only when they may have that address; every listed event keeps its dates and ticket types readable.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Pure: does this row hold an address its own event withholds?
CREATE OR REPLACE FUNCTION public.issue_4995_row_withholds_address(
  p_event_type text, p_theme jsonb, p_location_text text, p_location_geo point)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT (p_location_text IS NOT NULL OR p_location_geo IS NOT NULL)
     AND COALESCE(p_event_type, 'event') NOT IN ('trip', 'experience')
     AND public.issue_2489_address_withheld(p_theme)
$function$;
REVOKE ALL ON FUNCTION public.issue_4995_row_withholds_address(text, jsonb, text, point) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_4995_row_withholds_address(text, jsonb, text, point)
  TO anon, authenticated, service_role;

-- A listed event: the same test as the public events policy, without the address rule.
CREATE OR REPLACE FUNCTION public.issue_4995_event_is_listed(p_event_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.events e
     WHERE e.id = p_event_id
       AND e.deleted_at IS NULL
       AND e.visibility = 'public'
       AND e.status IN ('scheduled', 'live', 'ended', 'cancelled')
       AND NOT public.issue_1931_event_ordinary_read_blocked(e.id))
$function$;
REVOKE ALL ON FUNCTION public.issue_4995_event_is_listed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4995_event_is_listed(uuid) TO authenticated, service_role;

-- May the caller have this event's withheld address?
CREATE OR REPLACE FUNCTION public.issue_4995_caller_may_have_address(p_event_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    -- Any order state keeps a buyer's own purchase history readable (#4203, #4063).
    EXISTS (
      SELECT 1 FROM public.orders o
       WHERE o.event_id = p_event_id AND o.buyer_user_id = auth.uid()
         AND o.payment_status IN ('paid', 'pending', 'partial_refund', 'refunded', 'cancelled'))
    OR EXISTS (
      SELECT 1 FROM public.tickets t
       WHERE t.event_id = p_event_id AND to_jsonb(t) ->> 'holder_user_id' = auth.uid()::text)
    OR EXISTS (
      SELECT 1 FROM public.purchase_shared_holders s
        JOIN public.orders o ON o.id = s.source_id
       WHERE s.user_id = auth.uid() AND s.kind = 'order' AND s.revoked_at IS NULL
         AND o.event_id = p_event_id
         AND public.issue_4473_holder_proves('order', o.id, auth.uid()))
    -- An RSVP opens the address only while it is Going and approved.
    OR EXISTS (
      SELECT 1 FROM public.event_rsvps r
       WHERE r.event_id = p_event_id
         AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
         AND (r.user_id = auth.uid()
              OR EXISTS (
                SELECT 1 FROM public.event_rsvp_guests g
                 WHERE g.rsvp_id = r.id AND g.claimed_at IS NOT NULL
                   AND g.matched_user_id = auth.uid())
              OR EXISTS (
                SELECT 1 FROM public.purchase_shared_holders s
                 WHERE s.user_id = auth.uid() AND s.kind = 'rsvp' AND s.source_id = r.id
                   AND s.revoked_at IS NULL
                   AND public.issue_4473_holder_proves('rsvp', r.id, auth.uid()))
              OR EXISTS (
                SELECT 1 FROM public.purchase_shared_holders s
                  JOIN public.event_rsvp_guests g ON g.id = s.source_id AND g.rsvp_id = r.id
                 WHERE s.user_id = auth.uid() AND s.kind = 'rsvp_guest'
                   AND s.revoked_at IS NULL
                   AND public.issue_4473_holder_proves('rsvp_guest', g.id, auth.uid()))))
    OR EXISTS (
      SELECT 1 FROM public.event_scanners d
       WHERE d.event_id = p_event_id AND d.user_id = auth.uid() AND d.removed_at IS NULL))
$function$;
REVOKE ALL ON FUNCTION public.issue_4995_caller_may_have_address(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4995_caller_may_have_address(uuid) TO authenticated, service_role;

ALTER POLICY "Public can read published events (anon or authenticated)" ON public.events
  USING (
    deleted_at IS NULL
    AND visibility = 'public'
    AND status = ANY (ARRAY['scheduled'::text, 'live'::text, 'ended'::text, 'cancelled'::text])
    AND NOT public.issue_1931_event_ordinary_read_blocked(id)
    -- anon holds no SELECT privilege on the two address columns (#2489).
    AND (current_user = 'anon'
         OR NOT public.issue_4995_row_withholds_address(event_type, theme, location_text, location_geo))
  );

ALTER POLICY "Buyer or ticket holder can select purchased events" ON public.events
  USING (
    deleted_at IS NULL
    AND public.consumer_can_read_event_for_caller(id)
    AND (NOT public.issue_4995_row_withholds_address(event_type, theme, location_text, location_geo)
         OR public.issue_4995_caller_may_have_address(id))
  );

-- The listed rows the first policy withholds, for the people who may have the address.
DROP POLICY IF EXISTS "Entitled guest or door staff can read a listed event" ON public.events;
CREATE POLICY "Entitled guest or door staff can read a listed event" ON public.events
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND visibility = 'public'
    AND status = ANY (ARRAY['scheduled'::text, 'live'::text, 'ended'::text, 'cancelled'::text])
    AND public.issue_4995_row_withholds_address(event_type, theme, location_text, location_geo)
    AND NOT public.issue_1931_event_ordinary_read_blocked(id)
    AND public.issue_4995_caller_may_have_address(id)
  );

DROP POLICY IF EXISTS "Signed-in can read dates of a listed event" ON public.event_dates;
CREATE POLICY "Signed-in can read dates of a listed event" ON public.event_dates
  FOR SELECT TO authenticated
  USING (public.issue_4995_event_is_listed(event_id));

DROP POLICY IF EXISTS "Signed-in can read ticket types of a listed event" ON public.ticket_types;
CREATE POLICY "Signed-in can read ticket types of a listed event" ON public.ticket_types
  FOR SELECT TO authenticated
  USING (deleted_at IS NULL AND is_hidden IS NOT TRUE
         AND public.issue_4995_event_is_listed(event_id));

-- The #2489 register lists every object that applies the address rule. Lanes
-- that skip #2489 have no register, so this only runs where it exists.
DO $register$
BEGIN
  IF to_regclass('public.issue_2489_gate_carriers') IS NOT NULL THEN
    INSERT INTO public.issue_2489_gate_carriers (object_name, object_kind)
      VALUES ('issue_4995_row_withholds_address', 'function')
      ON CONFLICT (object_name) DO NOTHING;
  END IF;
END;
$register$;
COMMIT;
