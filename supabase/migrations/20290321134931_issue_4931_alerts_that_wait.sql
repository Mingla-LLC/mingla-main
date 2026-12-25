-- #4931: alerts that wait because their settings cannot be read.
--
--   Ends     An alert that is only true for a while says until when: `valid_until`, from what its sender already
--            knows. The queue drops one that is past it (_shared/push/momentEnds.ts, which lists every such kind).
--   Queue    What waits for settings comes after everything else that is due.
--   RSVP     Its news may wait for settings longer than 36 hours. That limit is for the hold it was made for.
--   Admin    admin_push_home_v1 says in Needs attention how many alerts have waited since when, from 10 minutes. It
--            reads the queue only, never the settings that cannot be read.
--   Matches  A match alert that waits is counted as waiting, not as failed.
--
-- Down path: run the function statements of the migrations named beside each edit again, drop
-- the three *_unread_4931_idx indexes and private.alerts_waiting_v1(), and add the check without the new word.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- (what it says now, what it says after), each once per function. It stops when a function is not as written here.
CREATE FUNCTION pg_temp.issue_4931_swap(p_function regprocedure, VARIADIC p_words text[]) RETURNS void LANGUAGE plpgsql AS $swap$
DECLARE v_def text := pg_get_functiondef(p_function); i integer;
BEGIN
  FOR i IN 1 .. cardinality(p_words) / 2 LOOP
    IF length(v_def) - length(replace(v_def, p_words[2 * i - 1], '')) IS DISTINCT FROM length(p_words[2 * i - 1]) THEN
      RAISE EXCEPTION '#4931: % changed since this was written, near: %', p_function, left(p_words[2 * i - 1], 80);
    END IF;
    v_def := replace(v_def, p_words[2 * i - 1], p_words[2 * i]);
  END LOOP;
  EXECUTE v_def;
END $swap$;

-- Ends ----------------------------------------------------------------------------------------------

-- Hosts: p_soon is the time the alert is about (20290321014931).
SELECT pg_temp.issue_4931_swap('public.host_moment_say_v1(text,uuid,uuid,text,text,jsonb,text,jsonb,timestamptz,text,timestamptz,timestamptz)',
  $w$COALESCE(p_data, '{}'::jsonb) || $w$, $w$COALESCE(p_data, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('valid_until', p_soon)) || $w$);

-- Guests (20290321014931).
SELECT pg_temp.issue_4931_swap('public.guest_moment_enqueue_v1(text,uuid,timestamptz,text,text,text,text,jsonb,text,uuid,jsonb)',
  $w$'words', p_opts->'words',$w$, $w$'words', p_opts->'words', 'valid_until', p_opts->>'valid_until',$w$);
SELECT pg_temp.issue_4931_swap('public.guest_moment_plan_reminders(timestamptz)',
  $w$              ELSE 'mingla://calendar/' || v.id END) THEN$w$,
  $w$              ELSE 'mingla://calendar/' || v.id END,
         NULL, jsonb_build_object('valid_until', CASE v_step
           WHEN 'tomorrow' THEN v.scheduled_at - (v.local_at - v.local_at::date) WHEN 'today' THEN v.scheduled_at END)) THEN$w$);
SELECT pg_temp.issue_4931_swap('public.guest_moment_stay_check_in(timestamptz)',
  $w$'mingla://likes?tab=calendar', v.brand_id) THEN$w$,
  $w$'mingla://likes?tab=calendar', v.brand_id,
         jsonb_build_object('valid_until', p_now + (v.check_in - v.local_now))) THEN$w$);

-- Gigs with a deadline (20290321104931). script_locked is about the upload date, the others about the step they are in.
SELECT pg_temp.issue_4931_swap('public.issue_3872_gig_event_notice()',
  $w$'creator.gig.offer','creator',v_marker,'all')$w$, $w$'creator.gig.offer','creator',v_marker,'all','{}',jsonb_build_object('deadline_at',v_deadline))$w$,
  $w$'business.gig.counter','host',v_marker,'all')$w$, $w$'business.gig.counter','host',v_marker,'all','{}',jsonb_build_object('deadline_at',v_deadline))$w$,
  $w$'business.gig.script_ready','host',v_marker,'all')$w$, $w$'business.gig.script_ready','host',v_marker,'all','{}',jsonb_build_object('deadline_at',v_deadline))$w$,
  $w$'business.gig.video_ready','host',v_marker,'all')$w$, $w$'business.gig.video_ready','host',v_marker,'all','{}',jsonb_build_object('deadline_at',v_deadline))$w$,
  $w$jsonb_strip_nulls(jsonb_build_object('by when',public.issue_4402_gig_when(v_due,v_tz))))$w$,
  $w$jsonb_strip_nulls(jsonb_build_object('by when',public.issue_4402_gig_when(v_due,v_tz))),jsonb_build_object('deadline_at',v_due))$w$);

-- A meeting point is needed until the start (20290321104931), a table offered from the wait list until its time.
SELECT pg_temp.issue_4931_swap('public.issue_3281_enqueue_meeting_point_due(text,timestamptz,timestamptz)',
  $w$        'lead_bucket', r.bucket,$w$, $w$        'lead_bucket', r.bucket,
        'valid_until', r.start_at,$w$);
SELECT pg_temp.issue_4931_swap('public.issue_4490_enqueue_waitlist_message(uuid,text)',
  $w$      'position', public.issue_4490_waitlist_position(v_entry.id))),$w$,
  $w$      'valid_until', v_entry.offered_slot_at,
      'position', public.issue_4490_waitlist_position(v_entry.id))),$w$);

-- The team's own alerts: nothing about an event after it begins, as the runner already has it (20290321114931).
SELECT pg_temp.issue_4931_swap('private.custom_alert_person_v1(bigint,timestamptz)',
  $w$'eventId', p.event_id, 'brandId', p.brand_id)),$w$,
  $w$'eventId', p.event_id, 'brandId', p.brand_id,
        'valid_until', CASE WHEN a.starts <> 'checked_in' THEN (SELECT b.begins FROM private.custom_begins_v1(ARRAY[v_asked]) b) END)),$w$);

-- Waiting -------------------------------------------------------------------------------------------

SELECT pg_temp.issue_4931_swap('public.claim_notification_outbox(integer)',
  $w$      ORDER BY COALESCE(c.next_attempt_at, c.created_at), c.created_at, c.id$w$,
  $w$      ORDER BY (c.last_error LIKE '%: alert_settings_unavailable') IS TRUE, COALESCE(c.next_attempt_at, c.created_at), c.created_at, c.id$w$);

SELECT pg_temp.issue_4931_swap('public.defer_rsvp_notification_delivery(uuid,uuid,text,timestamptz)',
  $w$  v_expired := now() - v_created_at > interval '36 hours';$w$,
  $w$  v_expired := now() - v_created_at > interval '36 hours' AND p_safe_error_code IS DISTINCT FROM 'alert_settings_unavailable';$w$);

ALTER TABLE public.match_telemetry_events DROP CONSTRAINT match_telemetry_events_event_type_check;
ALTER TABLE public.match_telemetry_events ADD CONSTRAINT match_telemetry_events_event_type_check CHECK (event_type = ANY (ARRAY[
  'collab_match_attempt', 'collab_match_promotion_success', 'collab_match_promotion_skipped',
  'collab_match_notification_delivered', 'collab_match_notification_waiting', 'collab_match_notification_failed']));

-- Needs attention -----------------------------------------------------------------------------------

CREATE INDEX notification_outbox_unread_4931_idx ON public.notification_outbox (parked_at)
  WHERE last_error LIKE '%: alert_settings_unavailable';
CREATE INDEX rsvp_notification_deliveries_unread_4931_idx ON public.rsvp_notification_deliveries (created_at)
  WHERE safe_error_code = 'alert_settings_unavailable';
CREATE INDEX marketing_push_messages_unread_4931_idx ON public.marketing_push_messages (updated_at)
  WHERE failure_reason = 'alert_settings_unavailable';

-- MINGLA-INVARIANT: I-4931-WAITING-IS-SEEN | issue #4931 | Every place an alert waits in for unreadable settings is counted here: the queue, RSVP deliveries and a Blast's people. Nothing here asks for the settings.
CREATE FUNCTION private.alerts_waiting_v1(OUT waiting bigint, OUT since timestamptz)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT count(*), min(w.since) FROM (
    SELECT o.parked_at AS since FROM public.notification_outbox o
     WHERE o.last_error LIKE '%: alert_settings_unavailable' AND o.status IN ('pending', 'processing', 'retry_wait')
    UNION ALL SELECT d.created_at FROM public.rsvp_notification_deliveries d
     WHERE d.status IN ('deferred', 'processing') AND d.safe_error_code = 'alert_settings_unavailable'
    UNION ALL SELECT m.updated_at FROM public.marketing_push_messages m
     WHERE m.status = 'queued' AND m.failure_reason = 'alert_settings_unavailable') w
$$;
REVOKE ALL ON FUNCTION private.alerts_waiting_v1() FROM PUBLIC, anon, authenticated;

SELECT pg_temp.issue_4931_swap('public.admin_push_home_v1()',
  $w$COALESCE(jsonb_agg(x.f ORDER BY (x.f->>'at')::timestamptz DESC), '[]')$w$,
  $w$COALESCE(jsonb_agg(x.f ORDER BY x.f->>'kind' = 'waiting' DESC, (x.f->>'at')::timestamptz DESC), '[]')$w$,
  $w$        FROM public.custom_alerts c WHERE c.state = 'needs_fixing' AND c.deleted_at IS NULL) x));$w$,
  $w$        FROM public.custom_alerts c WHERE c.state = 'needs_fixing' AND c.deleted_at IS NULL
      UNION ALL SELECT jsonb_build_object('kind', 'waiting', 'id', 'alert_settings', 'problem', 'settings_unread', 'count', w.waiting,
          'title', CASE w.waiting WHEN 1 THEN '1 alert is' ELSE w.waiting || ' alerts are' END || ' waiting because alert settings cannot be read',
          'detail', NULL, 'at', w.since, 'campaign_id', NULL)
        FROM private.alerts_waiting_v1() w WHERE w.since < now() - interval '10 minutes') x));$w$);

COMMIT;
