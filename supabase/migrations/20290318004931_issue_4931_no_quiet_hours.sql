-- #4931: nothing waits because it is night.
--
-- Seth, 24 Dec 2026: Mingla never holds, drops or mutes a push, an email or a text because of the
-- hour. A person's own switches, mutes, unsubscribes and STOP still win, and scheduled messages keep
-- their times. That includes Nigerian numbers, whose networks may drop a text between 8 PM and 8 AM.
--
--   1. Host moments and Community replies were written to the queue for 8 AM. They now leave at once.
--   2. Form request texts waited for 9 AM where the event is. They now leave at once.
--
-- Functions are edited in place: each edit names the exact words it replaces and stops the migration
-- if they are not there exactly once, so a newer version is never overwritten.
--
-- The rules are declared in issue_4931_no_quiet_hours.implementor (pg17 and Deno).
-- Down path: restore the functions named below from 20290317134931, 20290317154931, 20281122014541,
-- 20281127004573, and brand_form_text_window from 20281120034514.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION pg_temp.issue_4931_edit() RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE
  e record;
  v_def text;
BEGIN
  FOR e IN SELECT v.*, lead(v.sig) OVER (ORDER BY v.step) AS next_sig FROM (VALUES
    -- 1. Host moments and Community replies.
    (1, 'public.host_moment_tell_v1(text,uuid,uuid,text,text,text,text,jsonb,timestamptz,text,timestamptz,timestamptz)', $was$
DECLARE
  v_zone text;
  v_local timestamp;
  v_hold timestamptz;
BEGIN$was$, $new$
BEGIN$new$),
    (2, 'public.host_moment_tell_v1(text,uuid,uuid,text,text,text,text,jsonb,timestamptz,text,timestamptz,timestamptz)', $was$
  v_zone := public.host_moment_zone_v1(
    (SELECT p.timezone FROM public.profiles p WHERE p.id = p_user_id), p_zone,
    (SELECT b.default_timezone FROM public.brands b WHERE b.id = p_brand_id));
  v_local := p_now AT TIME ZONE v_zone;
  IF (v_local::time >= '22:00' OR v_local::time < '08:00')
     AND NOT COALESCE(p_soon BETWEEN p_now - interval '1 hour' AND p_now + interval '12 hours', false) THEN
    v_hold := (date_trunc('day', v_local) + CASE WHEN v_local::time >= '22:00' THEN interval '32 hours' ELSE interval '8 hours' END)
              AT TIME ZONE v_zone;
  END IF;$was$, ''),
    (3, 'public.host_moment_tell_v1(text,uuid,uuid,text,text,text,text,jsonb,timestamptz,text,timestamptz,timestamptz)',
      $was$CASE WHEN v_hold IS NULL THEN 'pending' ELSE 'retry_wait' END, COALESCE(v_hold, p_now))$was$, $new$'pending', p_now)$new$),
    (4, 'public.chat_moment_host_row_v1()', $was$
  v_zone text;
  v_local timestamp;$was$, ''),
    (5, 'public.chat_moment_host_row_v1()', $was$
  v_zone := public.host_moment_zone_v1((SELECT p.timezone FROM public.profiles p WHERE p.id = NEW.user_id));
  v_local := now() AT TIME ZONE v_zone;$was$, ''),
    (6, 'public.chat_moment_host_row_v1()', $was$
  IF NEW.status = 'pending' AND (v_local::time >= '22:00' OR v_local::time < '08:00') THEN
    NEW.status := 'retry_wait';
    NEW.next_attempt_at := (date_trunc('day', v_local) + CASE WHEN v_local::time >= '22:00'
      THEN interval '32 hours' ELSE interval '8 hours' END) AT TIME ZONE v_zone;
  END IF;$was$, ''),
    -- 2. Form requests.
    (7, 'public.brand_form_request_audience(uuid,uuid,uuid,text,jsonb,text[])',
      'v_window := public.brand_form_text_window(v_e.timezone, now());',
      '-- #4931: no text waits. textsWaitUntil stays null for installed apps that still read it.'),
    (8, 'public.brand_form_request_enqueue(uuid,uuid,uuid,text,text,jsonb,text[])',
      $was$CASE WHEN x.route[1] = 'sms' THEN public.brand_form_text_window(v_tz, now()) ELSE now() END$was$, 'now()'),
    (9, 'public.brand_form_request_enqueue(uuid,uuid,uuid,text,text,jsonb,text[])',
      $was$count(*) FILTER (WHERE route[1] = 'sms' AND public.brand_form_text_window(v_tz, now()) > now())$was$,
      '0'),
    (10, 'public.brand_form_request_enqueue(uuid,uuid,uuid,text,text,jsonb,text[])', 'v_brand uuid; v_tz text;', 'v_brand uuid;'),
    (11, 'public.brand_form_request_enqueue(uuid,uuid,uuid,text,text,jsonb,text[])', $was$
  SELECT e.timezone INTO v_tz FROM public.events e WHERE e.id = p_event_id;$was$, ''),
    (12, 'public.brand_form_request_claim_batch(integer,uuid,uuid)', $was$
    IF v_row.route[1] = 'sms' THEN
      v_window := public.brand_form_text_window(v_row.tz, now());
      IF v_window > now() THEN
        UPDATE public.brand_form_request_sends SET not_before = v_window WHERE id = v_row.id;
        CONTINUE;
      END IF;
    END IF;$was$, ''),
    (13, 'public.brand_form_request_claim_batch(integer,uuid,uuid)', ' v_window timestamptz;', ''),
    (14, 'public.brand_form_auto_reminders_due()',
      $was$CASE WHEN y.sent_route[1] = 'sms' THEN public.brand_form_text_window(v_a.tz, now()) ELSE now() END$was$, 'now()')
  ) AS v(step, sig, was, new) ORDER BY v.step LOOP
    v_def := COALESCE(v_def, pg_get_functiondef(e.sig::regprocedure));
    IF length(v_def) - length(replace(v_def, e.was, '')) <> length(e.was) THEN
      RAISE EXCEPTION '#4931: % changed since this was written (step %)', e.sig, e.step;
    END IF;
    -- A function is replaced once, with all its edits in.
    IF e.next_sig IS DISTINCT FROM e.sig THEN
      EXECUTE replace(v_def, e.was, e.new);
      v_def := NULL;
    ELSE
      v_def := replace(v_def, e.was, e.new);
    END IF;
  END LOOP;
END
$edit$;
SELECT pg_temp.issue_4931_edit();

DROP FUNCTION public.brand_form_text_window(text, timestamptz);

-- The Feature Guide says the same (words only: no claim, status or review date changes).
UPDATE public.product_capabilities p
   SET how_to = g.how_to, limitations = g.limitations, outcome_summary = g.outcome_summary
  FROM jsonb_to_recordset($guide$
[
  {
    "capability_key": "account-settings",
    "outcome_summary": "Explorers manage language, country and currency units, birthday, privacy, activity sharing, analytics and notifications. On iPhone and Android, the bottom of Profile also shows the installed Mingla version and build.",
    "how_to": "Open Mingla Explorer, tap Profile, then Account Settings to change language, country, birthday, profile visibility, activity sharing, analytics and notifications. Return to Profile and scroll to the bottom to read Mingla · v{version} ({build}) on a native install.",
    "limitations": "Explorer settings only; Host settings are separate. Currency and distance units follow the selected country. Mingla has no quiet hours: notifications arrive at any hour, so use Do Not Disturb on the phone, or switch off the kinds you don't want. An app that has not been updated can still show a Quiet Hours section; it no longer does anything. The installed version footer is native-only and is hidden when native version metadata is unavailable."
  }
]
$guide$::jsonb) AS g(capability_key text, outcome_summary text, how_to text, limitations text)
 WHERE p.capability_key = g.capability_key;

UPDATE public.product_capabilities
   SET limitations = replace(replace(limitations,
         ' and are held until the recipient''s local daytime window (8am to 9pm US, 8am to 8pm Nigeria), then fail if they cannot be sent within 24 hours.',
         ', at any hour. Nigerian networks may not deliver a text sent between 8pm and 8am there.'),
         ' and are held until the recipient''s local daytime window (8am to 9pm US, 8am to 8pm Nigeria).',
         ', at any hour. Nigerian networks may not deliver a text sent between 8pm and 8am there.')
 WHERE capability_key IN ('marketing-campaigns', 'marketing-buyer-blasts');

COMMIT;
