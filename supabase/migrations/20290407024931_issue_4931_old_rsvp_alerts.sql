-- issue #4931: old "RSVP to approve" alerts leave Host's "Needs you" once they are answered.
--
-- Alerts written before the server saved the brand on them have none. inbox_still_open_v1 has no
-- answer for an alert without a brand, and rsvp_asks_settle_v1 looks alerts up by brand, so these
-- stay in "Needs you" whatever happened to the request.
--
-- Runs once, over rows only. Each of these alerts gets the brand of the event it names, then
-- rsvp_asks_settle_v1 (20290407014931) looks at each of those events: alerts nobody waits behind are
-- settled, the rest stay as they are and settle with a later answer. An event it could not finish
-- goes to private.rsvp_asks_late, which push_sweep_v1 empties every minute.
-- An alert whose event id is missing, is not an id, or names an event that is gone is left alone.
--
-- Nothing is sent: pushes, emails and texts start from new rows, and this only updates. Open lists
-- get the changed rows live. Run again, it finds nothing to do.
-- One statement, so it is all or nothing.
-- Undo: none needed. The brand is the one the alert would have been written with, and a settled row
-- keeps its line and whether it was unread in `data`.
DO $old$
DECLARE
  v_events uuid[];
  v_event uuid;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  WITH asks AS (
    SELECT n.id, COALESCE(n.data->>'eventId', n.data->>'event_id') AS event
      FROM public.notifications n
     WHERE n.type = 'business.rsvp_approval_requested' AND n.brand_id IS NULL
  ), filled AS (
    UPDATE public.notifications n SET brand_id = e.brand_id
      FROM asks a
      JOIN public.events e ON e.id = CASE WHEN pg_input_is_valid(a.event, 'uuid') THEN a.event::uuid END
     WHERE n.id = a.id AND n.brand_id IS NULL AND e.brand_id IS NOT NULL
    RETURNING e.id AS event_id
  )
  SELECT array_agg(DISTINCT f.event_id) INTO v_events FROM filled f;

  FOREACH v_event IN ARRAY COALESCE(v_events, '{}') LOOP
    IF private.rsvp_asks_settle_v1(v_event, 2000) IS NULL THEN
      INSERT INTO private.rsvp_asks_late (event_id) VALUES (v_event);
    END IF;
  END LOOP;
END $old$;
