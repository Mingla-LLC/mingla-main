-- Issue #4912, bundle C: nudge new explorers who haven't saved anything
-- (Work card 63329).
--
-- What it does: an explorer who finished onboarding and has saved nothing gets
-- one message about 24 hours after sign-up and one at about 72 hours. Push
-- first; email when push is switched off or the phone has no push
-- subscription. It stops on the first save. The edge function
-- `explorer-save-nudge` sends; this migration decides who is due and keeps the
-- once-only record.
--
-- It ships switched off and with no copy. feature_flags.explorer_save_nudge is
-- the switch (Admin > Feature flags). The words come from
-- explorer_save_nudge_copy, typed in Admin: one set per live city and step,
-- plus one for everyone else. No copy for a person's city (and no "everyone
-- else" copy) means that person gets nothing. While the switch is off, only
-- the test accounts listed in explorer_save_nudge_test_accounts are nudged, so
-- the messages can be checked on real phones before launch.
--
-- Who is due (explorer_save_nudge_claim_due):
--   * an Explorer account: finished onboarding, Explorer side not deleted, not
--     a seed account, and not a staff or test account (the People rule,
--     admin_account_is_internal) unless it is a listed test account;
--   * signed up (profiles.created_at) 24 to 48 hours ago for the first
--     message, 72 to 96 hours ago for the second. Outside those windows nobody
--     is ever picked, which bounds the first switch-on and a missed run;
--   * the last onboarding step was at least 6 hours ago, so nobody is told
--     "you haven't saved" minutes after reaching the deck;
--   * it is 09:00 to 19:00 where they are. Explorer never writes
--     profiles.timezone, so the hour comes from that zone when it is set and
--     valid, else from the longitude of the person's point (15 degrees an
--     hour), else from America/New_York (the push sender's own default).
--     Longitude gives sun time, which can run two hours behind the clock, so
--     the window ends at 19:00 to stay clear of 22:00 everywhere. With
--     neither a zone nor a point the hour is a guess, so that person is never
--     pushed: they get the email, which does not ring a phone at night;
--   * nothing saved and nothing committed to: no saved_card row, no board
--     save they completed, no "I'm going", ticket, paid order or booking of
--     their own (read from those tables: person_journey.activated_at is also
--     read, but the app only sets it for people who share usage data), and no
--     earlier save that was later removed (user_activity 'saved_card', which
--     the app writes only after a save succeeded; the swipe record in
--     engagement_metrics is written before the save is tried, so it is not
--     proof of one and is not read);
--   * copy exists for their city and step, or for everyone else;
--   * no earlier record for that person and step, or one still to retry.
--
-- The record (explorer_save_nudge_sends, one row per person and step):
--   claimed -> sent | skipped | failed | retry. A retry, or a claim abandoned,
--   is picked up again 30 minutes later while the window is open. When the
--   window closes it becomes failed (window_passed); when the person saves it
--   becomes skipped (saved). A finished row (sent, skipped, failed) never
--   changes again. One step never produces two messages: after a push whose
--   outcome is unknown, or a run that was cut short before it recorded what
--   it did, the row is barred from email (no_email); and once an email is
--   about to be tried the row is barred from push (no_push).
--   The people closest to the end of their window are claimed first.
--
-- Apply this after the pull request is merged, so the sender is deployed
-- before the job first calls it.
--
-- Rollback (in this order): cron.unschedule('issue_4912_explorer_save_nudge');
-- DELETE FROM public.ops_cron_registry WHERE jobname = 'issue_4912_explorer_save_nudge';
-- drop the functions below, then the three tables; DELETE the feature_flags
-- row. Turning the flag off (and removing test accounts) stops every send
-- without a rollback.

BEGIN;
SET LOCAL lock_timeout = '10s';

--------------------------------------------------------------------------------
-- 1. The switch. Off at apply.
--------------------------------------------------------------------------------
INSERT INTO public.feature_flags (flag_key, is_enabled, description)
VALUES ('explorer_save_nudge', false,
        '#4912: message new explorers who have saved nothing, 24 and 72 hours after sign-up. Off = only the listed test accounts.')
ON CONFLICT (flag_key) DO NOTHING;

--------------------------------------------------------------------------------
-- 2. Tables. Server only: RLS on, no policies, no browser grants.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.explorer_save_nudge_copy (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id       uuid REFERENCES public.seeding_cities(id) ON DELETE CASCADE,
  step          smallint NOT NULL CHECK (step IN (24, 72)),
  push_title    text NOT NULL CHECK (btrim(push_title) <> '' AND char_length(push_title) <= 65),
  push_body     text NOT NULL CHECK (btrim(push_body) <> '' AND char_length(push_body) <= 180),
  email_subject text NOT NULL CHECK (btrim(email_subject) <> '' AND char_length(email_subject) <= 120),
  email_body    text NOT NULL CHECK (btrim(email_body) <> '' AND char_length(email_body) <= 2000),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS explorer_save_nudge_copy_city_step_key
  ON public.explorer_save_nudge_copy (city_id, step) WHERE city_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS explorer_save_nudge_copy_default_step_key
  ON public.explorer_save_nudge_copy (step) WHERE city_id IS NULL;
COMMENT ON TABLE public.explorer_save_nudge_copy IS
  'Issue #4912: the words of the new-explorer nudge, per live city and step (24 or 72 hours). city_id NULL is the copy for everyone whose city has none. Written only through admin_explorer_save_nudge_set_copy.';
ALTER TABLE public.explorer_save_nudge_copy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.explorer_save_nudge_copy FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.explorer_save_nudge_sends (
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  step        smallint NOT NULL CHECK (step IN (24, 72)),
  state       text NOT NULL CHECK (state IN ('claimed', 'retry', 'sent', 'skipped', 'failed')),
  channel     text CHECK (channel IN ('push', 'email')),
  reason      text,
  city_id     uuid REFERENCES public.seeding_cities(id) ON DELETE SET NULL,
  attempts    integer NOT NULL DEFAULT 0,
  no_email    boolean NOT NULL DEFAULT false,
  no_push     boolean NOT NULL DEFAULT false,
  claimed_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (user_id, step),
  CONSTRAINT explorer_save_nudge_sends_sent_has_channel CHECK (state <> 'sent' OR channel IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS explorer_save_nudge_sends_open_idx
  ON public.explorer_save_nudge_sends (claimed_at) WHERE state IN ('claimed', 'retry');
CREATE INDEX IF NOT EXISTS explorer_save_nudge_sends_claimed_at_idx
  ON public.explorer_save_nudge_sends (claimed_at);
COMMENT ON TABLE public.explorer_save_nudge_sends IS
  'Issue #4912: one row per person and nudge step, the once-only record. Deleted with the account. Written only by explorer_save_nudge_claim_due and explorer_save_nudge_mark.';
ALTER TABLE public.explorer_save_nudge_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.explorer_save_nudge_sends FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.explorer_save_nudge_test_accounts (
  user_id  uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT now(),
  added_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
COMMENT ON TABLE public.explorer_save_nudge_test_accounts IS
  'Issue #4912: accounts that get the new-explorer nudge while the switch is off, and even when they are staff or test accounts. For checking the messages before launch.';
ALTER TABLE public.explorer_save_nudge_test_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.explorer_save_nudge_test_accounts FROM PUBLIC, anon, authenticated;

-- The claim reads sign-ups of the last four days on every run.
CREATE INDEX IF NOT EXISTS profiles_created_at_issue_4912_idx ON public.profiles (created_at);
-- "Has this person said I'm going?" is asked per person; RSVPs had no index by person.
DO $idx$
BEGIN
  IF to_regclass('public.event_rsvps') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS event_rsvps_user_id_issue_4912_idx
      ON public.event_rsvps (user_id) WHERE user_id IS NOT NULL;
  END IF;
END
$idx$;

--------------------------------------------------------------------------------
-- 3. Has this person ever saved? The one rule for "stop the messages".
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.explorer_save_nudge_has_saved(p_user uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.saved_card s WHERE s.profile_id = p_user)
      OR EXISTS (SELECT 1 FROM public.board_saved_cards b WHERE b.saved_by = p_user)
      OR EXISTS (SELECT 1 FROM public.person_journey j WHERE j.user_id = p_user AND j.activated_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM public.user_activity a WHERE a.user_id = p_user AND a.activity_type = 'saved_card')
      -- A commitment, from the records themselves.
      OR EXISTS (SELECT 1 FROM public.event_rsvps r WHERE r.user_id = p_user AND r.rsvp_status = 'going')
      OR EXISTS (SELECT 1 FROM public.tickets t WHERE t.holder_user_id = p_user)
      OR EXISTS (SELECT 1 FROM public.orders o WHERE o.buyer_user_id = p_user
                    AND o.payment_status IN ('paid', 'partial_refund'))
      OR EXISTS (SELECT 1 FROM public.reservations v WHERE v.consumer_user_id = p_user);
END;
$fn$;
COMMENT ON FUNCTION public.explorer_save_nudge_has_saved(uuid) IS
  'Issue #4912: true once a person has saved a card (their own list or a board save they completed), said "I''m going", holds a ticket, paid for an order or made a booking, or saved and later removed a card.';
REVOKE ALL ON FUNCTION public.explorer_save_nudge_has_saved(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_save_nudge_has_saved(uuid) TO service_role;

--------------------------------------------------------------------------------
-- 4. The hour where the person is. Explorer does not record a time zone, so:
--    the profile's zone when set and valid, else the longitude of their point
--    (four minutes a degree), else America/New_York.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.explorer_save_nudge_local_hour(
  p_at timestamptz, p_timezone text, p_lng double precision)
RETURNS integer
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $fn$
BEGIN
  -- The conversion itself says whether the zone is real. (Looking the name up
  -- in pg_timezone_names costs tens of milliseconds a person.)
  IF p_timezone IS NOT NULL AND p_timezone ~ '^[A-Za-z]+(/[A-Za-z0-9_+-]+)+$' THEN
    BEGIN
      RETURN extract(hour FROM p_at AT TIME ZONE p_timezone)::integer;
    EXCEPTION WHEN invalid_parameter_value THEN
      NULL;  -- not a zone: fall through
    END;
  END IF;
  IF p_lng IS NOT NULL AND p_lng BETWEEN -180 AND 180 THEN
    RETURN extract(hour FROM (p_at AT TIME ZONE 'UTC') + make_interval(mins => round(p_lng * 4)::integer))::integer;
  END IF;
  RETURN extract(hour FROM p_at AT TIME ZONE 'America/New_York')::integer;
END;
$fn$;
COMMENT ON FUNCTION public.explorer_save_nudge_local_hour(timestamptz, text, double precision) IS
  'Issue #4912: the hour (0-23) where a person is at p_at: their profile time zone when it is a real Area/City zone, else sun time from their longitude, else America/New_York.';
REVOKE ALL ON FUNCTION public.explorer_save_nudge_local_hour(timestamptz, text, double precision) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_save_nudge_local_hour(timestamptz, text, double precision) TO service_role;

-- Is that hour more than a guess? True with a real zone or a usable longitude.
CREATE OR REPLACE FUNCTION public.explorer_save_nudge_hour_known(p_timezone text, p_lng double precision)
RETURNS boolean
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF p_lng IS NOT NULL AND p_lng BETWEEN -180 AND 180 THEN
    RETURN true;
  END IF;
  -- The same test explorer_save_nudge_local_hour makes: the name must convert.
  IF p_timezone IS NOT NULL AND p_timezone ~ '^[A-Za-z]+(/[A-Za-z0-9_+-]+)+$' THEN
    BEGIN
      PERFORM now() AT TIME ZONE p_timezone;
      RETURN true;
    EXCEPTION WHEN invalid_parameter_value THEN
      RETURN false;
    END;
  END IF;
  RETURN false;
END;
$fn$;
COMMENT ON FUNCTION public.explorer_save_nudge_hour_known(text, double precision) IS
  'Issue #4912: false when a person has neither a time zone nor a point, so explorer_save_nudge_local_hour could only assume New York. Such a person is emailed, never pushed.';
REVOKE ALL ON FUNCTION public.explorer_save_nudge_hour_known(text, double precision) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_save_nudge_hour_known(text, double precision) TO service_role;

--------------------------------------------------------------------------------
-- 4b. May this person be emailed the nudge at this address, right now? Read
--     at the claim and again just before the email is sent.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.explorer_save_nudge_email_allowed(p_user uuid, p_email text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN p_email IS NOT NULL
     AND p_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
     AND NOT EXISTS (SELECT 1 FROM public.notification_preferences np
                      WHERE np.user_id = p_user AND np.email_enabled IS FALSE)
     AND public.can_send(p_user, 'marketing', 'email', p_email)
     -- can_send compares a suppressed address as it was stored; one stored
     -- with capitals or spaces must stop the email too (as forms_send_gate does).
     AND NOT EXISTS (SELECT 1 FROM public.channel_suppressions cs
                      WHERE cs.channel = 'email' AND cs.scope IN ('marketing', 'all')
                        AND lower(btrim(cs.contact)) = p_email)
     AND NOT EXISTS (SELECT 1 FROM public.marketing_unsubscribes mu
                      WHERE lower(btrim(mu.contact_email)) = p_email
                        AND mu.channel IN ('email', 'all'));
END;
$fn$;
COMMENT ON FUNCTION public.explorer_save_nudge_email_allowed(uuid, text) IS
  'Issue #4912: true when the (lower-case) address is well formed, the person has not switched email off, no suppression applies and no marketing unsubscribe exists for the address.';
REVOKE ALL ON FUNCTION public.explorer_save_nudge_email_allowed(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_save_nudge_email_allowed(uuid, text) TO service_role;

-- May this person be pushed the nudge, right now? Read at the claim and
-- again just before the push is sent.
CREATE OR REPLACE FUNCTION public.explorer_save_nudge_push_allowed(p_user uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN NOT EXISTS (SELECT 1 FROM public.notification_preferences np
                      WHERE np.user_id = p_user AND np.push_enabled IS FALSE)
     AND public.can_send(p_user, 'marketing', 'push', NULL);
END;
$fn$;
COMMENT ON FUNCTION public.explorer_save_nudge_push_allowed(uuid) IS
  'Issue #4912: true unless the person switched push off in the app or turned off the Marketing push chip.';
REVOKE ALL ON FUNCTION public.explorer_save_nudge_push_allowed(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_save_nudge_push_allowed(uuid) TO service_role;

--------------------------------------------------------------------------------
-- 5. Claim who is due now. The sender calls this once per run.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.explorer_save_nudge_claim_due(p_limit integer DEFAULT 25)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_now   timestamptz := now();
  v_on    boolean;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
  v_out   jsonb;
BEGIN
  -- One claimer at a time; the primary key on (user_id, step) is the backstop.
  PERFORM pg_advisory_xact_lock(hashtext('issue_4912_explorer_save_nudge'));

  -- Close records that can no longer be sent: the person saved, or the
  -- step's window is over.
  UPDATE public.explorer_save_nudge_sends s
     SET state = 'skipped', reason = 'saved', finished_at = v_now
   WHERE s.state IN ('claimed', 'retry')
     AND public.explorer_save_nudge_has_saved(s.user_id);
  UPDATE public.explorer_save_nudge_sends s
     SET state = 'failed', reason = 'window_passed', finished_at = v_now
   WHERE s.state IN ('claimed', 'retry')
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = s.user_id
          AND p.created_at > v_now - make_interval(hours => s.step + 24));

  SELECT COALESCE((SELECT f.is_enabled FROM public.feature_flags f
                    WHERE f.flag_key = 'explorer_save_nudge'), false) INTO v_on;

  WITH base AS (
    SELECT p.id AS user_id, p.created_at, p.timezone,
           CASE WHEN p.created_at <= v_now - interval '72 hours' THEN 72 ELSE 24 END::smallint AS step,
           lower(btrim(COALESCE(NULLIF(btrim(p.email), ''), au.email))) AS email,
           CASE
             WHEN pr.use_gps_location IS FALSE AND pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL THEN pr.custom_lat
             WHEN ms.approximate_lat IS NOT NULL AND ms.approximate_lng IS NOT NULL THEN ms.approximate_lat
             WHEN pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL THEN pr.custom_lat
           END AS lat,
           CASE
             WHEN pr.use_gps_location IS FALSE AND pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL THEN pr.custom_lng
             WHEN ms.approximate_lat IS NOT NULL AND ms.approximate_lng IS NOT NULL THEN ms.approximate_lng
             WHEN pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL THEN pr.custom_lng
           END AS lng
      FROM public.profiles p
      LEFT JOIN auth.users au ON au.id = p.id
      LEFT JOIN public.preferences pr ON pr.profile_id = p.id
      LEFT JOIN public.user_map_settings ms ON ms.user_id = p.id
      LEFT JOIN public.person_journey j ON j.user_id = p.id
     WHERE p.created_at <= v_now - interval '24 hours'
       AND p.created_at >  v_now - interval '96 hours'
       AND NOT (p.created_at <= v_now - interval '48 hours' AND p.created_at > v_now - interval '72 hours')
       AND COALESCE(p.has_completed_onboarding, false)
       AND p.explorer_deleted_at IS NULL
       AND NOT COALESCE(p.is_seed, false)
       AND (j.onboarding_furthest_step_at IS NULL OR j.onboarding_furthest_step_at <= v_now - interval '6 hours')
       AND (EXISTS (SELECT 1 FROM public.explorer_save_nudge_test_accounts t WHERE t.user_id = p.id)
            OR (v_on AND NOT public.admin_account_is_internal(p.id)))
  ), due AS (
    SELECT b.*, public.explorer_live_city_for_point(b.lat, b.lng) AS city_id
      FROM base b
     WHERE public.explorer_save_nudge_local_hour(v_now, b.timezone, b.lng) BETWEEN 9 AND 18
       AND NOT public.explorer_save_nudge_has_saved(b.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.explorer_save_nudge_sends s
          WHERE s.user_id = b.user_id AND s.step = b.step
            AND NOT (s.state IN ('claimed', 'retry') AND s.claimed_at < v_now - interval '30 minutes'))
  ), worded AS (
    SELECT d.*, c.push_title, c.push_body, c.email_subject, c.email_body
      FROM due d
      CROSS JOIN LATERAL (
        SELECT k.push_title, k.push_body, k.email_subject, k.email_body
          FROM public.explorer_save_nudge_copy k
         WHERE k.step = d.step AND (k.city_id = d.city_id OR k.city_id IS NULL)
         ORDER BY (k.city_id IS NULL)
         LIMIT 1
      ) c
     -- Whoever's window closes first goes first, so a backlog at one step
     -- cannot starve the other.
     ORDER BY d.created_at + make_interval(hours => d.step + 24), d.user_id
     LIMIT v_limit
  ), claimed AS (
    INSERT INTO public.explorer_save_nudge_sends AS s (user_id, step, state, city_id, attempts, claimed_at)
    SELECT w.user_id, w.step, 'claimed', w.city_id, 1, v_now FROM worded w
    ON CONFLICT (user_id, step) DO UPDATE
      SET state = 'claimed', attempts = s.attempts + 1, claimed_at = v_now,
          city_id = EXCLUDED.city_id, reason = NULL, channel = NULL, finished_at = NULL,
          -- A row still "claimed" was cut short: the run may have pushed and
          -- not lived to record it. Unless it was already email only, it may
          -- not email now.
          no_email = s.no_email OR (s.state = 'claimed' AND NOT s.no_push)
      WHERE s.state IN ('claimed', 'retry') AND s.claimed_at < v_now - interval '30 minutes'
    RETURNING s.user_id, s.step, s.attempts, s.no_email, s.no_push
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'userId', w.user_id, 'step', w.step, 'cityId', w.city_id,
           'signedUpAt', to_char(w.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'attempts', c.attempts,
           'pushTitle', w.push_title, 'pushBody', w.push_body,
           'emailSubject', w.email_subject, 'emailBody', w.email_body,
           'email', w.email,
           'pushAllowed',
             NOT c.no_push
             AND public.explorer_save_nudge_hour_known(w.timezone, w.lng)
             AND public.explorer_save_nudge_push_allowed(w.user_id),
           'emailAllowed',
             NOT c.no_email
             AND public.explorer_save_nudge_email_allowed(w.user_id, w.email)
         ) ORDER BY w.created_at + make_interval(hours => w.step + 24), w.user_id), '[]'::jsonb)
    INTO v_out
    FROM worded w
    JOIN claimed c ON c.user_id = w.user_id AND c.step = w.step;
  RETURN v_out;
END;
$fn$;
COMMENT ON FUNCTION public.explorer_save_nudge_claim_due(integer) IS
  'Issue #4912: claims the explorers due a nudge now (the window closing soonest first, at most p_limit, 1 to 100) and returns what the sender needs for each. Nothing unless feature_flags.explorer_save_nudge is on, except listed test accounts. Sender only (service_role).';
REVOKE ALL ON FUNCTION public.explorer_save_nudge_claim_due(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_save_nudge_claim_due(integer) TO service_role;

--------------------------------------------------------------------------------
-- 6. Is a claimed nudge still right to send? Read just before each send.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.explorer_save_nudge_still_due(p_user uuid, p_step integer)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN EXISTS (
           SELECT 1 FROM public.explorer_save_nudge_sends s
            WHERE s.user_id = p_user AND s.step = p_step AND s.state = 'claimed')
     AND EXISTS (
           SELECT 1 FROM public.profiles p
            WHERE p.id = p_user
              AND COALESCE(p.has_completed_onboarding, false)
              AND p.explorer_deleted_at IS NULL)
     AND (EXISTS (SELECT 1 FROM public.explorer_save_nudge_test_accounts t WHERE t.user_id = p_user)
          OR COALESCE((SELECT f.is_enabled FROM public.feature_flags f
                        WHERE f.flag_key = 'explorer_save_nudge'), false))
     AND NOT public.explorer_save_nudge_has_saved(p_user);
END;
$fn$;
COMMENT ON FUNCTION public.explorer_save_nudge_still_due(uuid, integer) IS
  'Issue #4912: true while a claimed nudge may still be sent: the switch is on (or the account is a test account), the account is still an Explorer account and it has saved nothing.';
REVOKE ALL ON FUNCTION public.explorer_save_nudge_still_due(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_save_nudge_still_due(uuid, integer) TO service_role;

--------------------------------------------------------------------------------
-- 7. Record what happened to a claimed nudge. Only a claimed row changes.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.explorer_save_nudge_mark(
  p_user uuid, p_step integer, p_state text, p_channel text DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_n integer;
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('sent', 'skipped', 'failed', 'retry')
     OR (p_channel IS NOT NULL AND p_channel NOT IN ('push', 'email'))
     OR (p_state = 'sent' AND p_channel IS NULL) THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  UPDATE public.explorer_save_nudge_sends s
     SET state = p_state,
         channel = CASE WHEN p_state = 'sent' THEN p_channel END,
         reason = left(p_reason, 80),
         no_email = s.no_email OR (p_state = 'retry' AND p_reason = 'push_outcome_unknown'),
         finished_at = CASE WHEN p_state = 'retry' THEN NULL ELSE now() END,
         -- A row the run had no time for was never tried: it does not wait
         -- the 30 minutes and does not count as an attempt.
         claimed_at = CASE WHEN p_state = 'retry' AND p_reason = 'run_budget'
                           THEN now() - interval '31 minutes' ELSE s.claimed_at END,
         attempts = CASE WHEN p_state = 'retry' AND p_reason = 'run_budget'
                         THEN GREATEST(s.attempts - 1, 0) ELSE s.attempts END
   WHERE s.user_id = p_user AND s.step = p_step AND s.state = 'claimed';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n = 1;
END;
$fn$;
COMMENT ON FUNCTION public.explorer_save_nudge_mark(uuid, integer, text, text, text) IS
  'Issue #4912: closes a claimed nudge as sent (with its channel), skipped or failed, or hands it back as retry (tried again 30 minutes later; at once when the run only ran out of time). A retry after a push whose outcome is unknown bars the row from email. Returns false when the row was not claimed. Sender only (service_role).';
REVOKE ALL ON FUNCTION public.explorer_save_nudge_mark(uuid, integer, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_save_nudge_mark(uuid, integer, text, text, text) TO service_role;

--------------------------------------------------------------------------------
-- 7b. From here on this step is email only. Called just before an email is
--     tried, so a later run can never add a push to an email that may have
--     arrived.
--------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.explorer_save_nudge_email_only(uuid, integer);
CREATE OR REPLACE FUNCTION public.explorer_save_nudge_email_only(p_user uuid, p_step integer, p_email text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_n     integer;
  v_email text;
BEGIN
  UPDATE public.explorer_save_nudge_sends s
     SET no_push = true
   WHERE s.user_id = p_user AND s.step = p_step AND s.state = 'claimed' AND NOT s.no_email;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN
    RETURN false;
  END IF;
  -- The claim's answer may be minutes old. The email goes to p_email, the
  -- address the claim gave the sender: it must still be the person's address,
  -- and no unsubscribe or switch since then may apply to it.
  SELECT lower(btrim(COALESCE(NULLIF(btrim(p.email), ''), au.email))) INTO v_email
    FROM public.profiles p LEFT JOIN auth.users au ON au.id = p.id
   WHERE p.id = p_user;
  RETURN p_email IS NOT NULL
     AND v_email IS NOT DISTINCT FROM p_email
     AND public.explorer_save_nudge_email_allowed(p_user, p_email);
END;
$fn$;
COMMENT ON FUNCTION public.explorer_save_nudge_email_only(uuid, integer, text) IS
  'Issue #4912: bars a claimed nudge from push for good, before its email is tried, and answers whether the email may go to p_email: false when the row is not claimed or is barred from email, when p_email is no longer the person''s address, or when they have since unsubscribed or switched email off. Sender only (service_role).';
REVOKE ALL ON FUNCTION public.explorer_save_nudge_email_only(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_save_nudge_email_only(uuid, integer, text) TO service_role;

--------------------------------------------------------------------------------
-- 8. Admin: read the page, write copy, list test accounts. Staff only.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_explorer_save_nudge()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'on', COALESCE((SELECT f.is_enabled FROM public.feature_flags f
                     WHERE f.flag_key = 'explorer_save_nudge'), false),
    'cities', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'country', c.country)
                       ORDER BY c.name, c.country, c.id)
        FROM public.seeding_cities c WHERE c.is_live_for_consumers), '[]'::jsonb),
    'copy', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'cityId', k.city_id, 'step', k.step,
               'pushTitle', k.push_title, 'pushBody', k.push_body,
               'emailSubject', k.email_subject, 'emailBody', k.email_body,
               'updatedAt', k.updated_at) ORDER BY k.city_id NULLS FIRST, k.step)
        FROM public.explorer_save_nudge_copy k), '[]'::jsonb),
    'counts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('step', x.step, 'state', x.state, 'channel', x.channel, 'n', x.n)
                       ORDER BY x.step, x.state, x.channel)
        FROM (SELECT s.step, s.state, s.channel, count(*) AS n
                FROM public.explorer_save_nudge_sends s
               WHERE s.claimed_at >= now() - interval '30 days'
               GROUP BY s.step, s.state, s.channel) x), '[]'::jsonb),
    'testAccounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'userId', t.user_id,
               'email', COALESCE(NULLIF(btrim(p.email), ''), au.email),
               'addedAt', t.added_at) ORDER BY t.added_at, t.user_id)
        FROM public.explorer_save_nudge_test_accounts t
        LEFT JOIN public.profiles p ON p.id = t.user_id
        LEFT JOIN auth.users au ON au.id = t.user_id), '[]'::jsonb));
END;
$fn$;
COMMENT ON FUNCTION public.admin_explorer_save_nudge() IS
  'Issue #4912: Admin''s new-explorer nudge page: whether it is on, the live cities, the copy, 30 days of send counts and the test accounts. Staff only (is_admin_user).';
REVOKE ALL ON FUNCTION public.admin_explorer_save_nudge() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_explorer_save_nudge() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_explorer_save_nudge_set_copy(
  p_city_id uuid, p_step integer,
  p_push_title text, p_push_body text, p_email_subject text, p_email_body text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_title text := btrim(COALESCE(p_push_title, ''));
  v_body  text := btrim(COALESCE(p_push_body, ''));
  v_subj  text := btrim(COALESCE(p_email_subject, ''));
  v_mail  text := btrim(COALESCE(p_email_body, ''));
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_step IS NULL OR p_step NOT IN (24, 72) THEN
    RAISE EXCEPTION 'invalid_step' USING ERRCODE = '22023';
  END IF;
  IF p_city_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.seeding_cities c WHERE c.id = p_city_id AND c.is_live_for_consumers) THEN
    RAISE EXCEPTION 'city_not_live' USING ERRCODE = '22023';
  END IF;
  -- All four empty clears the copy: that city and step then send nothing
  -- (or fall back to the copy for everyone else).
  IF v_title = '' AND v_body = '' AND v_subj = '' AND v_mail = '' THEN
    DELETE FROM public.explorer_save_nudge_copy k
     WHERE k.step = p_step AND k.city_id IS NOT DISTINCT FROM p_city_id;
    RETURN jsonb_build_object('saved', false, 'cleared', true);
  END IF;
  IF v_title = '' OR v_body = '' OR v_subj = '' OR v_mail = '' THEN
    RAISE EXCEPTION 'copy_incomplete' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_title) > 65 OR char_length(v_body) > 180
     OR char_length(v_subj) > 120 OR char_length(v_mail) > 2000 THEN
    RAISE EXCEPTION 'copy_too_long' USING ERRCODE = '22023';
  END IF;
  UPDATE public.explorer_save_nudge_copy k
     SET push_title = v_title, push_body = v_body, email_subject = v_subj, email_body = v_mail,
         updated_at = now(), updated_by = auth.uid()
   WHERE k.step = p_step AND k.city_id IS NOT DISTINCT FROM p_city_id;
  IF NOT FOUND THEN
    INSERT INTO public.explorer_save_nudge_copy
      (city_id, step, push_title, push_body, email_subject, email_body, updated_by)
    VALUES (p_city_id, p_step, v_title, v_body, v_subj, v_mail, auth.uid());
  END IF;
  RETURN jsonb_build_object('saved', true, 'cleared', false);
END;
$fn$;
COMMENT ON FUNCTION public.admin_explorer_save_nudge_set_copy(uuid, integer, text, text, text, text) IS
  'Issue #4912: saves the nudge copy for a live city (or NULL for everyone else) and a step. All four fields empty clears it; some empty or too long is refused. Staff only (is_admin_user).';
REVOKE ALL ON FUNCTION public.admin_explorer_save_nudge_set_copy(uuid, integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_explorer_save_nudge_set_copy(uuid, integer, text, text, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_explorer_save_nudge_set_test_account(p_email text, p_on boolean)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_email text := lower(btrim(COALESCE(p_email, '')));
  v_user  uuid;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_email = '' OR p_on IS NULL THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  SELECT au.id INTO v_user
    FROM auth.users au
    LEFT JOIN public.profiles p ON p.id = au.id
   WHERE lower(btrim(au.email)) = v_email OR lower(btrim(p.email)) = v_email
   ORDER BY au.created_at
   LIMIT 1;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'no_account' USING ERRCODE = 'P0002';
  END IF;
  IF p_on THEN
    IF (SELECT count(*) FROM public.explorer_save_nudge_test_accounts) >= 20
       AND NOT EXISTS (SELECT 1 FROM public.explorer_save_nudge_test_accounts t WHERE t.user_id = v_user) THEN
      RAISE EXCEPTION 'too_many_test_accounts' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.explorer_save_nudge_test_accounts (user_id, added_by)
    VALUES (v_user, auth.uid())
    ON CONFLICT (user_id) DO NOTHING;
  ELSE
    DELETE FROM public.explorer_save_nudge_test_accounts t WHERE t.user_id = v_user;
  END IF;
  RETURN jsonb_build_object('userId', v_user, 'on', p_on);
END;
$fn$;
COMMENT ON FUNCTION public.admin_explorer_save_nudge_set_test_account(text, boolean) IS
  'Issue #4912: adds or removes a nudge test account by its email (at most 20). Test accounts are nudged while the switch is off. Staff only (is_admin_user).';
REVOKE ALL ON FUNCTION public.admin_explorer_save_nudge_set_test_account(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_explorer_save_nudge_set_test_account(text, boolean) TO authenticated, service_role;

--------------------------------------------------------------------------------
-- 9. The job, every 10 minutes. It calls the sender the way the
--    unfinished-checkout reminder is called (#4928): Vault supabase_url and
--    service_role_key, no new secret. The sender does nothing while the switch
--    is off and there are no test accounts. Listed in the scheduled-job
--    registry (#4943).
--------------------------------------------------------------------------------
DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'Issue #4912: pg_cron unavailable; the new-explorer nudge is not scheduled.';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4912_explorer_save_nudge') THEN
    PERFORM cron.unschedule('issue_4912_explorer_save_nudge');
  END IF;
  PERFORM cron.schedule('issue_4912_explorer_save_nudge', '*/10 * * * *', $job$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1)
             || '/functions/v1/explorer-save-nudge',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets
                                        WHERE name = 'service_role_key' LIMIT 1)),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000)
  $job$);
END
$cron$;

DO $registry$
BEGIN
  IF to_regclass('public.ops_cron_registry') IS NULL THEN
    RAISE NOTICE 'Issue #4912: no scheduled-job registry here; the nudge job is not registered.';
    RETURN;
  END IF;
  INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
    ('issue_4912_explorer_save_nudge', '*/10 * * * *', true, 'C', false, '20290311004912_issue_4912_explorer_save_nudge.sql', 'live')
  ON CONFLICT (jobname) DO UPDATE
    SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
        money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
END
$registry$;

COMMIT;
