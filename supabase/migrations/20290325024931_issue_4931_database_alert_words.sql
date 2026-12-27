-- #4931: the alerts the database starts itself take their words from push_alerts too.
--
-- Each of these functions put its own finished sentence together. It now names the outcome and hands
-- over the details, the way every edge function does, so the team's own wording can use them.
-- Who gets an alert, when, and where it opens do not change. The payload still carries the finished
-- title and body, so the servers that run today keep working until the new ones are out.
--
-- Not moved, because their words are kept elsewhere: listing_removed and guest_moment_inbox_row (they
-- pass on a saved notification), chat messages, Community replies and mentions (a person wrote them).
--
-- issue_4931_alert_words.implementor.pg17.test.sql holds what each one said before, word for word.
-- Functions are edited in place: each edit names the exact words it replaces and stops the migration
-- if they are not there exactly once, so a newer version is never overwritten.
-- Down path: restore the functions named below from 20290317124931, 20290317134931 and 20290317154931.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.host_moment_say_v1(
  p_moment text, p_brand_id uuid, p_user_id uuid, p_key text, p_outcome text, p_details jsonb,
  p_link text, p_data jsonb, p_happened_at timestamptz,
  p_zone text DEFAULT NULL, p_soon timestamptz DEFAULT NULL, p_now timestamptz DEFAULT now())
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  IF p_user_id IS NULL OR p_brand_id IS NULL OR NOT public.push_moment_on_v1(p_moment, p_user_id, p_happened_at) THEN
    RETURN false;
  END IF;
  v := public.push_say_v1('business.' || p_moment, p_outcome, p_details);
  RETURN public.host_moment_tell_v1(p_moment, p_brand_id, p_user_id, p_key, v->>'title', v->>'body', p_link,
    COALESCE(p_data, '{}'::jsonb) || jsonb_build_object('words', jsonb_build_object('outcome', p_outcome, 'details', p_details)),
    p_happened_at, p_zone, p_soon, p_now);
END $$;

CREATE FUNCTION public.guest_moment_say_v1(
  p_moment text, p_user_id uuid, p_happened_at timestamptz, p_key text, p_type text, p_outcome text, p_details jsonb,
  p_data jsonb, p_link text, p_brand_id uuid DEFAULT NULL, p_opts jsonb DEFAULT '{}'::jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  IF p_user_id IS NULL OR p_key IS NULL OR NOT public.push_moment_on_v1(p_moment, p_user_id, p_happened_at) THEN
    RETURN false;
  END IF;
  v := public.push_say_v1(p_type, p_outcome, p_details);
  RETURN public.guest_moment_enqueue_v1(p_moment, p_user_id, p_happened_at, p_key, p_type, v->>'title', v->>'body', p_data, p_link,
    p_brand_id, COALESCE(p_opts, '{}'::jsonb) || jsonb_build_object('words', jsonb_build_object('outcome', p_outcome, 'details', p_details)));
END $$;

REVOKE ALL ON FUNCTION public.host_moment_say_v1(text, uuid, uuid, text, text, jsonb, text, jsonb, timestamptz, text, timestamptz, timestamptz),
  public.guest_moment_say_v1(text, uuid, timestamptz, text, text, text, jsonb, jsonb, text, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- 20290318004931 leaves its helper of this name behind when one session runs every file.
DROP FUNCTION IF EXISTS pg_temp.issue_4931_edit();
CREATE FUNCTION pg_temp.issue_4931_edit() RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE
  e record;
  v_def text;
BEGIN
  FOR e IN SELECT v.*, lead(v.sig) OVER (ORDER BY v.step) AS next_sig FROM (VALUES
    (1, 'public.guest_moment_enqueue_v1(text,uuid,timestamptz,text,text,text,text,jsonb,text,uuid,jsonb)',
$was$'brandId', p_brand_id, 'idempotencyKey', p_key,$was$,
$new$'brandId', p_brand_id, 'idempotencyKey', p_key, 'words', p_opts->'words',$new$),
    (2, 'public.guest_moment_event_changed()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (3, 'public.guest_moment_event_changed()',
$was$        v_event.title || ' has changed',
        'The host updated the details. Check the date, time and place before you go.',
$was$,
$new$        'push', jsonb_build_object('event', v_event.title),
$new$),
    (4, 'public.guest_moment_event_reminders(timestamptz)',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (5, 'public.guest_moment_event_reminders(timestamptz)',
$was$CASE WHEN v.bucket = '2h' THEN v.title || ' starts soon' ELSE v.title || ' is coming up' END,
         'It starts ' || v_when || '. Your pass is in Mingla.',$was$,
$new$CASE WHEN v.bucket = '2h' THEN 'soon' ELSE 'tomorrow' END,
         jsonb_build_object('event', v.title, 'when', v_when),$new$),
    (6, 'public.guest_moment_followed_brands(timestamptz)',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (7, 'public.guest_moment_followed_brands(timestamptz)',
$was$'New from ' || v_event.brand_name, v_event.title,$was$,
$new$'all', jsonb_build_object('host', v_event.brand_name, 'event', v_event.title),$new$),
    (8, 'public.guest_moment_instalment_failed()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (9, 'public.guest_moment_instalment_failed()',
$was$'Your payment didn''t go through',
      'We couldn''t take your payment for ' || v.title || '. Open your booking to sort it out.',$was$,
$new$'all', jsonb_build_object('event', v.title),$new$),
    (10, 'public.guest_moment_payout_failed()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (11, 'public.guest_moment_payout_failed()',
$was$'Your payout didn''t arrive',
      public.host_moment_money_v1(NEW.amount_minor, NEW.currency) || ' couldn''t be sent. The money is still yours. Check your payout details.',$was$,
$new$'failed', jsonb_build_object('amount', public.host_moment_money_v1(NEW.amount_minor, NEW.currency)),$new$),
    (12, 'public.guest_moment_plan_reminders(timestamptz)',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (13, 'public.guest_moment_plan_reminders(timestamptz)',
$was$         CASE v_step WHEN 'tomorrow' THEN 'Tomorrow: ' || v.title WHEN 'today' THEN 'Today: ' || v.title
                     ELSE 'How was ' || v.title || '?' END,
         CASE v_step WHEN 'tomorrow' THEN v.title || ' is tomorrow' || v_time || '.'
                     WHEN 'today' THEN 'It''s on today' || v_time || '. Have a good one.'
                     ELSE 'Leave a quick review. It helps us find you better plans.' END,
$was$,
$new$         'friends', jsonb_build_object('plan', v.title, 'at time', btrim(v_time)),
$new$),
    (14, 'public.guest_moment_refund()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (15, 'public.guest_moment_refund()',
$was$'Your refund is on its way',
      public.issue_4430_money_words(NEW.amount_cents, NEW.currency::text) || ' for ' || v.title
        || ' is going back to the way you paid. Banks can take a few days.',$was$,
$new$'bank', jsonb_build_object('amount', public.issue_4430_money_words(NEW.amount_cents, NEW.currency::text), 'event', v.title),$new$),
    (16, 'public.guest_moment_stay_check_in(timestamptz)',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (17, 'public.guest_moment_stay_check_in(timestamptz)',
$was$'Check-in is tomorrow', 'Your stay at ' || v.name || ' starts ' || to_char(v.check_in, 'Dy FMDD Mon') || '.',$was$,
$new$'all', jsonb_build_object('venue', v.name, 'date', to_char(v.check_in, 'Dy FMDD Mon')),$new$),
    (18, 'public.guest_moment_stay_expired()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (19, 'public.guest_moment_stay_expired()',
$was$'Your stay request ran out',
      CASE WHEN v_unpaid THEN 'Your stay at ' || v.name || ' wasn''t paid for in time, so the hold ended. You can ask again.'
           ELSE v.name || ' didn''t reply in time. You can ask again or pick other dates.' END,$was$,
$new$CASE WHEN v_unpaid THEN 'unpaid' ELSE 'no_reply' END, jsonb_build_object('venue', v.name),$new$),
    (20, 'public.guest_moment_ticket_sent()',
$was$PERFORM public.guest_moment_enqueue_v1(
        'ticket_sent_friend', v_friend,$was$,
$new$PERFORM public.guest_moment_say_v1(
        'ticket_sent_friend', v_friend,$new$),
    (21, 'public.guest_moment_ticket_sent()',
$was$PERFORM public.guest_moment_enqueue_v1(
        'ticket_sent_friend', v.buyer_user_id,$was$,
$new$PERFORM public.guest_moment_say_v1(
        'ticket_sent_friend', v.buyer_user_id,$new$),
    (22, 'public.guest_moment_ticket_sent()',
$was$v_name || ' sent you a ticket', v.title || '. Open Mingla to add it to your tickets.',$was$,
$new$'all', jsonb_build_object('name', v_name, 'event', v.title),$new$),
    (23, 'public.guest_moment_ticket_sent()',
$was$v_name || ' has your ticket', 'The ticket you sent for ' || v.title || ' is in their Mingla account.',$was$,
$new$'all', jsonb_build_object('name', v_name, 'event', v.title),$new$),
    (24, 'public.guest_moment_trip_booking_cancelled()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (25, 'public.guest_moment_trip_booking_cancelled()',
$was$'Your trip booking was cancelled',
      'The host cancelled your booking for ' || v_event.title || '. Open it to see what happens next.',$was$,
$new$'trip', jsonb_build_object('event', v_event.title),$new$),
    (26, 'public.guest_moment_venue_order()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (27, 'public.guest_moment_venue_order()',
$was$CASE WHEN v_ready THEN 'Your order is ready' ELSE 'Your order was cancelled' END,
      CASE WHEN v_ready THEN v_venue || ' has your order ready' || COALESCE('. Pickup code ' || NULLIF(btrim(NEW.pickup_code), ''), '') || '.'
           ELSE v_venue || ' cancelled your order. Ask the team there if you need a hand.' END,$was$,
$new$CASE WHEN NOT v_ready THEN 'all' WHEN NULLIF(btrim(NEW.pickup_code), '') IS NULL THEN 'plain' ELSE 'code' END,
      jsonb_strip_nulls(jsonb_build_object('venue', v_venue, 'code', NULLIF(btrim(NEW.pickup_code), ''))),$new$),
    (28, 'public.guest_moment_waitlist()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (29, 'public.guest_moment_waitlist()',
$was$'A spot opened for ' || v_event.title,
      'We''re holding it for you for 24 hours. Get your ticket before it goes.',$was$,
$new$'all', jsonb_build_object('event', v_event.title),$new$),
    (30, 'public.guest_lifecycle_nudges_v1(integer)',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (31, 'public.guest_lifecycle_nudges_v1(integer)',
$was$         CASE WHEN v.unfinished THEN 'You''re almost there' ELSE 'See what''s on near you' END,
         CASE WHEN v.unfinished THEN 'Finish setting up and start finding things to do.'
              ELSE 'New places and events are waiting on Mingla.' END,
$was$,
$new$         'all', '{}'::jsonb,
$new$),
    (32, 'public.guest_lifecycle_nudges_v1(integer)',
$was$      AND public.push_moment_on_v1('finish_signup_come_back', p.id)
$was$,
$new$      AND public.push_moment_on_v1('finish_signup_come_back', p.id)
      -- Switched off: it does not use up one of the four either.
      AND public.push_alert_on_v1(CASE WHEN p.has_completed_onboarding IS NOT TRUE THEN 'onboarding_incomplete' ELSE 're_engagement' END)
$new$),
    (33, 'public.chat_moment_join_v1()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (34, 'public.chat_moment_join_v1()',
$was$public.issue_4114_first_name(NEW.user_id) || ' wants to join',
      'Open ' || v_chat.name || ' to answer.',$was$,
$new$'all', jsonb_build_object('name', public.issue_4114_first_name(NEW.user_id), 'group', v_chat.name),$new$),
    (35, 'public.chat_moment_plan_v1()',
$was$guest_moment_enqueue_v1($was$,
$new$guest_moment_say_v1($new$),
    (36, 'public.chat_moment_plan_v1()',
$was$      CASE WHEN v_off THEN v_plan || ' is off' ELSE 'New time for ' || v_plan END,
      CASE WHEN v_off THEN COALESCE(v_who || ' cancelled the plan.', 'The plan was cancelled.')
           ELSE COALESCE(v_who || ' moved it to ', 'It is now ')
             || to_char(public.guest_moment_local_v1(NEW.scheduled_at, v_zone), 'FMDy FMDD Mon, FMHH12:MI AM') || '.' END,
$was$,
$new$      CASE WHEN v_who IS NULL THEN 'plain' ELSE 'named' END,
      jsonb_strip_nulls(jsonb_build_object('plan', v_plan, 'name', v_who, 'time', CASE WHEN NOT v_off THEN
        to_char(public.guest_moment_local_v1(NEW.scheduled_at, v_zone), 'FMDy FMDD Mon, FMHH12:MI AM') END)),
$new$),
    (37, 'public.host_moment_table_v1()',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (38, 'public.host_moment_table_v1()',
$was$  v_title text := CASE NEW.status WHEN 'requested' THEN 'Table requested' WHEN 'confirmed' THEN 'Table booked' ELSE 'Table cancelled' END;
$was$,
$new$$new$),
    (39, 'public.host_moment_table_v1()',
$was$  v_body text;
$was$,
$new$  v_details jsonb;
$new$),
    (40, 'public.host_moment_table_v1()',
$was$  v_body := COALESCE(left(NULLIF(split_part(btrim(COALESCE(NEW.guest_name, '')), ' ', 1), ''), 40), 'A guest')
    || ', party of ' || NEW.party_size || '. '
    || to_char(NEW.reserved_for AT TIME ZONE v_zone, 'FMDy FMDD Mon, FMHH12:MI AM')
    || COALESCE(' at ' || NULLIF(btrim(v_venue.name), ''), '') || '.';$was$,
$new$  v_details := jsonb_build_object(
    'guest', COALESCE(left(NULLIF(split_part(btrim(COALESCE(NEW.guest_name, '')), ' ', 1), ''), 40), 'A guest'),
    'people', NEW.party_size::text, 'time', to_char(NEW.reserved_for AT TIME ZONE v_zone, 'FMDy FMDD Mon, FMHH12:MI AM'),
    'at venue', COALESCE('at ' || NULLIF(btrim(v_venue.name), ''), ''));$new$),
    (41, 'public.host_moment_table_v1()',
$was$v_title, v_body,$was$,
$new$'all', v_details,$new$),
    (42, 'public.host_moment_request_v1()',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (43, 'public.host_moment_request_v1()',
$was$v_kind := CASE v_group.offer_kind WHEN 'private_hire' THEN 'Private hire request' WHEN 'group_package' THEN 'Group booking request'
    ELSE 'Booking request' END;$was$,
$new$v_kind := CASE WHEN v_group.offer_kind IN ('private_hire', 'group_package') THEN v_group.offer_kind ELSE 'other' END;$new$),
    (44, 'public.host_moment_request_v1()',
$was$COALESCE(NULLIF(btrim(v_group.venue), '') || ': a', 'A') || ' guest is waiting for your answer'
         || CASE WHEN v_group.total_minor > 0 THEN ' on a ' || public.host_moment_money_v1(v_group.total_minor, v_group.currency_code) || ' booking.' ELSE '.' END,$was$,
$new$jsonb_build_object('venue intro', COALESCE(NULLIF(btrim(v_group.venue), '') || ': a', 'A'), 'on a booking',
         CASE WHEN v_group.total_minor > 0 THEN 'on a ' || public.host_moment_money_v1(v_group.total_minor, v_group.currency_code) || ' booking' ELSE '' END),$new$),
    (45, 'public.host_moment_refund_stuck_v1(uuid,uuid,text,integer)',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (46, 'public.host_moment_refund_stuck_v1(uuid,uuid,text,integer)',
$was$'A refund is stuck',
    COALESCE(v_r.place || ': a ', 'A ') || v_r.money || CASE p_state
      WHEN 'needs_attention' THEN ' refund can''t finish until someone acts on it.'
      ELSE ' refund didn''t go through. Mingla support needs to look at it.' END,$was$,
$new$CASE p_state WHEN 'needs_attention' THEN 'needs_attention' ELSE 'failed' END,
    jsonb_build_object('event intro', COALESCE(v_r.place || ': a', 'A'), 'amount', v_r.money),$new$),
    (47, 'public.host_moment_event_removed_v1()',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (48, 'public.host_moment_event_removed_v1()',
$was$CASE WHEN v_cancel THEN 'Mingla cancelled your event' ELSE 'Mingla removed your event' END,
      COALESCE(NULLIF(btrim(v_e.title), ''), 'Your event') || CASE WHEN v_reason = '' THEN '' ELSE '. Reason: ' || v_reason END,$was$,
$new$CASE WHEN v_cancel THEN 'cancelled' ELSE 'removed' END || CASE WHEN v_reason = '' THEN '' ELSE '_reason' END,
      jsonb_build_object('event', COALESCE(NULLIF(btrim(v_e.title), ''), 'Your event'), 'reason', v_reason),$new$),
    (49, 'public.host_moment_dispute_result_v1(boolean,uuid,text,uuid,bigint,text)',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (50, 'public.host_moment_dispute_result_v1(boolean,uuid,text,uuid,bigint,text)',
$was$CASE WHEN p_won THEN 'You won a dispute' ELSE 'You lost a dispute' END,
      CASE WHEN p_won THEN 'The ' || v_money || ' payment was decided in your favour.'
           ELSE 'The ' || v_money || ' payment goes back to the buyer.' END,$was$,
$new$'all', jsonb_build_object('amount', v_money),$new$),
    (51, 'public.host_moment_campaign_v1()',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (52, 'public.host_moment_campaign_v1()',
$was$  v_title text;
  v_body text;
$was$,
$new$  v_outcome text := 'all';
  v_details jsonb;
$new$),
    (53, 'public.host_moment_campaign_v1()',
$was$v_moment := 'campaign_paused'; v_title := 'Your campaign was stopped';
    v_body := v_name || ' was stopped before it finished sending.'; v_key$was$,
$new$v_moment := 'campaign_paused'; v_outcome := 'stopped'; v_key$new$),
    (54, 'public.host_moment_campaign_v1()',
$was$v_moment := 'campaign_failed'; v_title := 'Your campaign didn''t send';
    v_body := v_name || ' couldn''t be sent. Open it to see why.';$was$,
$new$v_moment := 'campaign_failed';$new$),
    (55, 'public.host_moment_campaign_v1()',
$was$v_moment := 'campaign_paused'; v_title := 'Your campaign is paused';
    v_body := v_name || ' is waiting while email from your brand is checked.';$was$,
$new$v_moment := 'campaign_paused'; v_outcome := 'paused';$new$),
    (56, 'public.host_moment_campaign_v1()',
$was$  IF NOT public.push_moment_live_v1(v_moment) THEN$was$,
$new$  v_details := jsonb_build_object('campaign', v_name);
  IF NOT public.push_moment_live_v1(v_moment) THEN$new$),
    (57, 'public.host_moment_campaign_v1()',
$was$v_title := 'Your campaign finished';
    v_body := v_name || CASE WHEN v_n > 0 THEN ' went out: ' || public.host_moment_count_v1(v_n, 'message', 'messages') || '.' ELSE ' has finished sending.' END;$was$,
$new$v_outcome := CASE WHEN v_n > 0 THEN 'count' ELSE 'plain' END;
    v_details := v_details || jsonb_build_object('messages', public.host_moment_count_v1(v_n, 'message', 'messages'));$new$),
    (58, 'public.host_moment_campaign_v1()',
$was$v_key, v_title, v_body,$was$,
$new$v_key, v_outcome, v_details,$new$),
    (59, 'public.host_moment_booking_cancelled_v1()',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (60, 'public.host_moment_booking_cancelled_v1()',
$was$CASE WHEN v_g.offer_kind IS NULL THEN 'Stay cancelled' ELSE 'Private hire cancelled' END,
      'The guest cancelled ' || CASE WHEN v_g.state = 'partially_cancelled' THEN 'part of ' ELSE '' END || 'booking ' || v_g.public_reference
        || COALESCE(' at ' || NULLIF(btrim(v_g.venue), ''), '') || '.',$was$,
$new$CASE WHEN v_g.offer_kind IS NULL THEN 'stay' ELSE 'private_hire' END,
      jsonb_build_object('part of', CASE WHEN v_g.state = 'partially_cancelled' THEN 'part of' ELSE '' END, 'reference', v_g.public_reference,
        'at venue', COALESCE('at ' || NULLIF(btrim(v_g.venue), ''), '')),$new$),
    (61, 'public.host_moment_role_v1()',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (62, 'public.host_moment_role_v1()',
$was$CASE WHEN v_removed THEN 'You''re no longer on the team' ELSE 'Your role changed' END,
    CASE WHEN v_removed THEN 'You were removed from ' || v_brand || '.'
      ELSE 'You''re now ' || public.host_moment_role_words_v1(NEW.role) || ' at ' || v_brand || '.' END,$was$,
$new$'all', jsonb_build_object('brand', v_brand, 'role', public.host_moment_role_words_v1(NEW.role)),$new$),
    (63, 'public.host_moment_invite_declined_v1()',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (64, 'public.host_moment_invite_declined_v1()',
$was$'Invite declined',
    COALESCE(left(NULLIF(btrim(NEW.invitee_name), ''), 60), 'Someone you invited') || ' declined your invite to join ' || v_brand || '.',$was$,
$new$'all',
    jsonb_build_object('name', COALESCE(left(NULLIF(btrim(NEW.invitee_name), ''), 60), 'Someone you invited'), 'brand', v_brand),$new$),
    (65, 'public.host_moment_run_disputes_v1(timestamptz)',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (66, 'public.host_moment_run_disputes_v1(timestamptz)',
$was$'Dispute reply due soon',
        'Reply about the ' || public.host_moment_money_v1(r.minor, r.currency) || ' payment by '
          || to_char(r.due AT TIME ZONE z.zone, 'FMDy FMDD Mon, FMHH12:MI AM') || ', or it may go back to the buyer.',$was$,
$new$'all', jsonb_build_object('amount', public.host_moment_money_v1(r.minor, r.currency),
          'time', to_char(r.due AT TIME ZONE z.zone, 'FMDy FMDD Mon, FMHH12:MI AM')),$new$),
    (67, 'public.host_moment_run_daily_count_v1(timestamptz)',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (68, 'public.host_moment_run_daily_count_v1(timestamptz)',
$was$ || v_parts[3] END || ' in the last day.';$was$,
$new$ || v_parts[3] END;$new$),
    (69, 'public.host_moment_run_daily_count_v1(timestamptz)',
$was$'New at ' || COALESCE(NULLIF(btrim(r.name), ''), 'your brand'), v_body,$was$,
$new$'all', jsonb_build_object('brand', COALESCE(NULLIF(btrim(r.name), ''), 'your brand'), 'counts', v_body),$new$),
    (70, 'public.host_moment_run_event_day_v1(timestamptz)',
$was$PERFORM public.host_moment_tell_v1('event_day', r.brand_id, v_user, v_key, left(r.title, 80) || ' is ' || v_day,
        'Doors at ' || v_doors || '. ' || CASE
          WHEN r.event_type = 'rsvp' THEN public.host_moment_count_v1(v_n.sold, 'person', 'people') || ' going.'
          WHEN v_n.sold = 0 THEN 'No tickets sold yet.'
          ELSE public.host_moment_count_v1(v_n.sold, 'ticket', 'tickets') || ' sold.' END,$was$,
$new$PERFORM public.host_moment_say_v1('event_day', r.brand_id, v_user, v_key,
        CASE WHEN r.event_type = 'rsvp' THEN 'rsvp' WHEN v_n.sold = 0 THEN 'none' ELSE 'tickets' END,
        jsonb_build_object('event', left(r.title, 80), 'today or tonight', v_day, 'doors', v_doors)
          || CASE WHEN r.event_type = 'rsvp' THEN jsonb_build_object('people', public.host_moment_count_v1(v_n.sold, 'person', 'people'))
                  ELSE jsonb_build_object('tickets', public.host_moment_count_v1(v_n.sold, 'ticket', 'tickets')) END,$new$),
    (71, 'public.host_moment_run_event_day_v1(timestamptz)',
$was$PERFORM public.host_moment_tell_v1('door_duty', r.brand_id, v_user, v_key, 'You''re on the door ' || v_day,
        left(r.title, 80) || '. Doors at ' || v_doors || '.',$was$,
$new$PERFORM public.host_moment_say_v1('door_duty', r.brand_id, v_user, v_key, 'all',
        jsonb_build_object('event', left(r.title, 80), 'today or tonight', v_day, 'doors', v_doors),$new$),
    (72, 'public.host_moment_run_morning_after_v1(timestamptz)',
$was$host_moment_tell_v1($was$,
$new$host_moment_say_v1($new$),
    (73, 'public.host_moment_run_morning_after_v1(timestamptz)',
$was$v_guests text; v_payout$was$,
$new$v_payout$new$),
    (74, 'public.host_moment_run_morning_after_v1(timestamptz)',
$was$        v_guests := CASE WHEN v_n.came > 0 THEN to_char(v_n.came, 'FM999,999,990') || ' of ' || public.host_moment_count_v1(v_n.sold, 'guest', 'guests') || ' checked in.'
          ELSE public.host_moment_count_v1(v_n.sold, 'guest', 'guests') || ' expected, no check-ins recorded.' END;
$was$,
$new$$new$),
    (75, 'public.host_moment_run_morning_after_v1(timestamptz)',
$was$'How ' || left(r.title, 80) || ' went',
        CASE WHEN v_money THEN v_n.sales || ' in sales. ' ELSE '' END || v_guests
          || CASE WHEN v_money AND v_payout IS NOT NULL THEN ' Payout due from ' || to_char(v_payout AT TIME ZONE v_zone, 'FMDy FMDD Mon') || '.' ELSE '' END,$was$,
$new$CASE WHEN v_money THEN 'sales_' ELSE '' END || CASE WHEN v_n.came > 0 THEN 'came' ELSE 'none' END,
        jsonb_strip_nulls(jsonb_build_object('event', left(r.title, 80), 'came', to_char(v_n.came, 'FM999,999,990'),
          'guests', public.host_moment_count_v1(v_n.sold, 'guest', 'guests'), 'sales', v_n.sales,
          'payout due', COALESCE('Payout due from ' || to_char(v_payout AT TIME ZONE v_zone, 'FMDy FMDD Mon') || '.', ''))),$new$)
  ) AS v(step, sig, was, new) ORDER BY v.step LOOP
    v_def := COALESCE(v_def, pg_get_functiondef(e.sig::regprocedure));
    IF length(v_def) - length(replace(v_def, e.was, '')) <> length(e.was) THEN
      RAISE EXCEPTION '#4931: % changed since this was written (step %)', e.sig, e.step;
    END IF;
    v_def := replace(v_def, e.was, e.new);
    -- A function is replaced once, with all its edits in.
    IF e.next_sig IS DISTINCT FROM e.sig THEN
      EXECUTE v_def;
      v_def := NULL;
    END IF;
  END LOOP;
END
$edit$;
SELECT pg_temp.issue_4931_edit();
DROP FUNCTION pg_temp.issue_4931_edit();

COMMIT;
