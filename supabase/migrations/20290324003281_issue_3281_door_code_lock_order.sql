-- issue #3281 bundle 7f-2: a door pay code saved while its trip is edited or
-- its host's account is deleted never deadlocks, and a date marked cancelled by
-- one column is cancelled by both.
--
-- Found while testing bundle 7f (20290323003281). Saving a door pay code takes
-- its event first, then the event's dates, then (through its foreign keys) the
-- brand. Two older paths took those rows the other way round:
--
-- 1. biz_update_live_trip read the event without a lock, moved the master
--    date, and only then wrote the event. A code saved for the trip in between
--    held the event and waited for the date; the edit held the date and waited
--    for the event. PostgreSQL ended one of them with 40P01.
--    The edit now takes the event row when it first reads it (FOR NO KEY
--    UPDATE: it waits for a code being saved and for a cancel, and does not
--    hold up a checkout's foreign key).
-- 2. biz_delete_host_account locked the user's brands, then their live or
--    upcoming events. A code saved for one of those events in between held the
--    event and waited for the brand; the deletion held the brand and waited for
--    the event. The same went for every other writer that takes an event
--    before its brand (closing a code, finalising a checkout).
--    The deletion now takes those events first, in id order, then the brands,
--    then reads the events again as before. An event published in the instant
--    between the two is still taken after its brand, as it was.
-- 3. A date could carry cancelled_at while its status still said 'active', or
--    the reverse. No function writes that, but a brand's event manager may
--    update event_dates through the API. The door (issue_3281_door_sale_closed)
--    reads either column as cancelled; checkout reads status only, so the two
--    disagreed. A write that newly sets one now sets the other, so every reader
--    sees a cancelled date. A row that already disagrees is left as it is, and
--    so is a date set back to 'active' by hand.
--
-- Technique: md5 drift guards, then one fragment found exactly once is replaced
-- in each live definition (as in 20290321003281). Signatures, SECURITY DEFINER,
-- search_path and grants do not move. Safe before or after the merge: no app or
-- function calls anything new.
-- Undo: restore the two definitions named below by their md5, then
--   DROP TRIGGER issue_3281_event_date_cancel_in_step ON public.event_dates;
--   DROP FUNCTION public.issue_3281_event_date_cancel_in_step();
-- Gate: __tests__/issue_3281_door_code_lock_order.implementor.pg17.test.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.biz_update_live_trip(uuid,jsonb,text)', 'dff0b62c552ced4c23d6f4005be95f6a'),
    ('public.biz_delete_host_account(uuid)', '2e7be8abbd6187fdc6a248128b0aa22e')
  ) v(sig, expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 door code lock order drift: % expected %, got %', r.sig, r.expected_md5, v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- Replace one fragment of a function's live definition. The fragment must be
-- there exactly once.
CREATE FUNCTION pg_temp.issue_3281_lock_order_patch(p_signature text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text;
  v_found integer;
BEGIN
  v_def := pg_get_functiondef(p_signature::regprocedure);
  v_found := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_found <> 1 THEN
    RAISE EXCEPTION 'issue #3281 door code lock order shape mismatch: % expected 1 match, found % for [%]', p_signature, v_found, left(p_old, 60);
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

-- 1. The trip edit takes its event first.
SELECT pg_temp.issue_3281_lock_order_patch(
  'public.biz_update_live_trip(uuid,jsonb,text)',
  $old$  FROM public.events
  WHERE id = p_event_id
    AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'trip_not_found');$old$,
  $new$  FROM public.events
  WHERE id = p_event_id
    AND deleted_at IS NULL
  -- issue #3281: the event before its dates, as a door pay code and a cancel
  -- take them. Without this the edit held a date and waited for the event.
  FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'trip_not_found');$new$);

-- 2. The account deletion takes its events before its brands.
SELECT pg_temp.issue_3281_lock_order_patch(
  'public.biz_delete_host_account(uuid)',
  $old$  -- 3. Live brands this user owns.
$old$,
  $new$  -- issue #3281: the events before their brands, as a door pay code, a code
  -- being closed and a checkout being finalised take them. The same rows as
  -- step 4, which reads them again once the brands are held.
  PERFORM 1
     FROM public.events e
    WHERE e.brand_id IN (SELECT b.id FROM public.brands b
                          WHERE b.account_id = p_user_id AND b.deleted_at IS NULL)
      AND e.deleted_at IS NULL
      AND e.status IN ('scheduled', 'live')
      AND EXISTS (SELECT 1 FROM public.event_dates d
                   WHERE d.event_id = e.id AND d.end_at > statement_timestamp())
    ORDER BY e.id
      FOR UPDATE OF e;

  -- 3. Live brands this user owns.
$new$);

-- 3. A date marked cancelled by one column is cancelled by both.
CREATE OR REPLACE FUNCTION public.issue_3281_event_date_cancel_in_step()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF NEW.cancelled_at IS NOT NULL AND NEW.status = 'active'
     AND (TG_OP = 'INSERT' OR OLD.cancelled_at IS NULL) THEN
    NEW.status := 'cancelled';
  ELSIF NEW.status = 'cancelled' AND NEW.cancelled_at IS NULL
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'cancelled') THEN
    NEW.cancelled_at := pg_catalog.now();
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.issue_3281_event_date_cancel_in_step() IS
  'issue #3281: a write that newly sets cancelled_at or status = cancelled on an event date sets the other too. Rows that already disagree, and a date set back to active, are left alone.';

REVOKE ALL ON FUNCTION public.issue_3281_event_date_cancel_in_step() FROM PUBLIC, anon, authenticated, service_role;

-- Named to run before issue_3827_capture_edit_notice_dates, so every later
-- trigger reads the finished row.
DROP TRIGGER IF EXISTS issue_3281_event_date_cancel_in_step ON public.event_dates;
CREATE TRIGGER issue_3281_event_date_cancel_in_step
  BEFORE INSERT OR UPDATE OF status, cancelled_at ON public.event_dates
  FOR EACH ROW
  EXECUTE FUNCTION public.issue_3281_event_date_cancel_in_step();

COMMIT;
