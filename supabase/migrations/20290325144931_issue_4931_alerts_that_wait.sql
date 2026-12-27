-- #4931: alerts that wait because their settings cannot be read.
--
--   Ends     A reminder or an offer says until when it is any use: `valid_until`, from what its sender already
--            knows. The queue drops one that is past it (_shared/push/momentEnds.ts, which lists every such kind).
--            News that something happened never ends, so its sender says no such thing.
--   Queue    What waits for settings, or for whether a person may get an email or text (can_send), comes after
--            everything else that is due.
--   RSVP     Its news may wait for settings longer than 36 hours. That limit is for the hold it was made for.
--   Admin    admin_push_home_v1 says in Needs attention how many alerts have waited since when, from 10 minutes. It
--            reads the queue only, never the settings that cannot be read.
--   Texts    One that may have gone is not sent again.
--   Stays    Stay operations in Admin gets the reason an alert was closed without being sent.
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

-- I-4931-NEWS-SAYS-NO-END (#4931): valid_until is written by the maker of one reminder or offer, for that kind only, and never by a function that many kinds go through. Such a function knows the time an alert is about, which is not when it stops being true: a cancellation is about a time and stays news after it. Suite: issue_4931_alerts_that_wait, AW-8.
-- Hosts (20290325024931): what is on today, and a dispute to answer.
SELECT pg_temp.issue_4931_swap('public.host_moment_run_event_day_v1(timestamptz)',
  $w$'eventKind', r.event_type);$w$, $w$'eventKind', r.event_type, 'valid_until', r.start_at);$w$);
SELECT pg_temp.issue_4931_swap('public.host_moment_run_disputes_v1(timestamptz)',
  $w$'orderId', r.order_id), r.due - r.lead$w$, $w$'orderId', r.order_id, 'valid_until', r.due), r.due - r.lead$w$);

-- Guests (20290325024931).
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

-- A gig offer lapses (20290325114931). The other steps are news. Several are told before their new deadline is saved.
SELECT pg_temp.issue_4931_swap('public.issue_3872_gig_event_notice()',
  $w$'creator.gig.offer','creator',v_marker,'all')$w$, $w$'creator.gig.offer','creator',v_marker,'all','{}',jsonb_build_object('deadline_at',v_deadline))$w$);

-- A meeting point is needed until the start (20290325114931), a table offered from the wait list until its time. Joining the list is news.
SELECT pg_temp.issue_4931_swap('public.issue_3281_enqueue_meeting_point_due(text,timestamptz,timestamptz)',
  $w$        'lead_bucket', r.bucket,$w$, $w$        'lead_bucket', r.bucket,
        'valid_until', r.start_at,$w$);
SELECT pg_temp.issue_4931_swap('public.issue_4490_enqueue_waitlist_message(uuid,text)',
  $w$      'position', public.issue_4490_waitlist_position(v_entry.id))),$w$,
  $w$      'valid_until', CASE p_category WHEN 'venue_table_opened' THEN v_entry.offered_slot_at END,
      'position', public.issue_4490_waitlist_position(v_entry.id))),$w$);

-- Stay operations: why an alert was closed without being sent (20270204001448).
SELECT pg_temp.issue_4931_swap('public.issue_1427_admin_stay_group_projection(uuid)',
  $w$        'attempts', outbox.attempts,$w$, $w$        'attempts', outbox.attempts,
        'reason', CASE outbox.status WHEN 'done' THEN outbox.last_error END,$w$);

-- The team's own alerts: nothing about an event after it begins, as the runner already has it (20290325124931).
SELECT pg_temp.issue_4931_swap('private.custom_alert_person_v1(bigint,timestamptz)',
  $w$'eventId', p.event_id, 'brandId', p.brand_id)),$w$,
  $w$'eventId', p.event_id, 'brandId', p.brand_id,
        'valid_until', CASE WHEN a.starts <> 'checked_in' THEN (SELECT b.begins FROM private.custom_begins_v1(ARRAY[v_asked]) b) END)),$w$);

-- Waiting -------------------------------------------------------------------------------------------

-- The two lines are what notify-outbox-drain writes: SETTINGS_UNREAD and ADDRESS_UNTRIED.
SELECT pg_temp.issue_4931_swap('public.claim_notification_outbox(integer)',
  $w$      ORDER BY COALESCE(c.next_attempt_at, c.created_at), c.created_at, c.id$w$,
  $w$      ORDER BY (c.last_error LIKE '%: alert_settings_unavailable' OR c.last_error LIKE '%: email or text not tried: %') IS TRUE, COALESCE(c.next_attempt_at, c.created_at), c.created_at, c.id$w$);

-- A text that was handed over without an answer is not taken up again (OUTCOME_UNKNOWN in notifyV2.ts, 20271020003720).
SELECT pg_temp.issue_4931_swap('public.issue_3720_claim_notification_channel(uuid,text)',
  $w$v_existing.status IN ('sent', 'delivered', 'suppressed', 'skipped') THEN$w$,
  $w$(v_existing.status IN ('sent', 'delivered', 'suppressed', 'skipped') OR v_existing.failed_reason = 'delivery_ambiguous') THEN$w$);

SELECT pg_temp.issue_4931_swap('public.defer_rsvp_notification_delivery(uuid,uuid,text,timestamptz)',
  $w$  v_expired := now() - v_created_at > interval '36 hours';$w$,
  $w$  v_expired := now() - v_created_at > interval '36 hours' AND p_safe_error_code IS DISTINCT FROM 'alert_settings_unavailable';$w$);

ALTER TABLE public.match_telemetry_events DROP CONSTRAINT match_telemetry_events_event_type_check;
ALTER TABLE public.match_telemetry_events ADD CONSTRAINT match_telemetry_events_event_type_check CHECK (event_type = ANY (ARRAY[
  'collab_match_attempt', 'collab_match_promotion_success', 'collab_match_promotion_skipped',
  'collab_match_notification_delivered', 'collab_match_notification_waiting', 'collab_match_notification_failed']));

-- Needs attention -----------------------------------------------------------------------------------

CREATE INDEX notification_outbox_unread_4931_idx ON public.notification_outbox (parked_at)
  WHERE last_error LIKE '%: alert_settings_unavailable' OR last_error LIKE '%: email or text not tried: %';
CREATE INDEX rsvp_notification_deliveries_unread_4931_idx ON public.rsvp_notification_deliveries (created_at)
  WHERE safe_error_code = 'alert_settings_unavailable';
CREATE INDEX marketing_push_messages_unread_4931_idx ON public.marketing_push_messages (updated_at)
  WHERE failure_reason = 'alert_settings_unavailable';

-- I-4931-WAITING-IS-SEEN (#4931): Every place an alert waits in for unreadable settings is counted here: the queue, RSVP deliveries and a Blast's people. One in the queue that waits for can_send counts the same. Nothing here asks for either. emails_held: some of them are emails or texts.
CREATE FUNCTION private.alerts_waiting_v1(OUT waiting bigint, OUT since timestamptz, OUT emails_held boolean)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT count(*), min(w.since), COALESCE(bool_or(w.held), false) FROM (
    SELECT o.parked_at AS since, o.last_error LIKE '%: email or text not tried: %' AS held FROM public.notification_outbox o
     WHERE (o.last_error LIKE '%: alert_settings_unavailable' OR o.last_error LIKE '%: email or text not tried: %') AND o.status IN ('pending', 'processing', 'retry_wait')
    UNION ALL SELECT d.created_at, false FROM public.rsvp_notification_deliveries d
     WHERE d.status IN ('deferred', 'processing') AND d.safe_error_code = 'alert_settings_unavailable'
    UNION ALL SELECT m.updated_at, false FROM public.marketing_push_messages m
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
          'detail', NULL, 'at', w.since, 'campaign_id', NULL, 'emails_held', w.emails_held)
        FROM private.alerts_waiting_v1() w WHERE w.since < now() - interval '10 minutes') x));$w$);
DROP FUNCTION pg_temp.issue_4931_swap(regprocedure, text[]);

COMMIT;
