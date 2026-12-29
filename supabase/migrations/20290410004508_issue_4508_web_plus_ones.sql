-- #4508: a guest on the public web RSVP page adds plus-ones by phone number
-- without a Mingla account, and an approved guest's ticket carries the pin and
-- street address for Open in Maps.
--
-- Invariants live beside their test:
-- supabase/migrations/__tests__/issue_4508_web_plus_ones.implementor.pg17.test.sql
--
-- Ships with public-submit-rsvp and rsvp-notify from the same change. Older
-- edge code keeps working on this schema (it refuses signed-out guests before
-- the database is reached).
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Columns and the text ledger.
-- ---------------------------------------------------------------------------
ALTER TABLE public.event_rsvp_guests
  ADD COLUMN IF NOT EXISTS added_signed_out boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS held_phone_last4 text NULL;
ALTER TABLE public.event_rsvp_guests DROP CONSTRAINT IF EXISTS event_rsvp_guests_sms_hold_check;
ALTER TABLE public.event_rsvp_guests ADD CONSTRAINT event_rsvp_guests_sms_hold_check
  CHECK (sms_hold IS NULL OR sms_hold IN ('no_phone', 'number_limit', 'already_listed'));
-- A held place never carries a way to reach or recognise a person.
ALTER TABLE public.event_rsvp_guests DROP CONSTRAINT IF EXISTS event_rsvp_guests_held_place_check;
ALTER TABLE public.event_rsvp_guests ADD CONSTRAINT event_rsvp_guests_held_place_check CHECK (
  CASE WHEN sms_hold IS NOT DISTINCT FROM 'already_listed'
    THEN phone IS NULL AND email IS NULL AND name IS NULL AND matched_user_id IS NULL
      AND claimed_at IS NULL AND held_phone_last4 IS NOT NULL
      AND held_phone_last4 ~ '^[0-9]{4}$'
    ELSE held_phone_last4 IS NULL END);
-- The host reads the digits through host_list_rsvp_guests, never the table.
REVOKE SELECT (held_phone_last4) ON public.event_rsvp_guests FROM anon, authenticated;
COMMENT ON COLUMN public.event_rsvp_guests.added_signed_out IS
  '#4508: added on the public web page by someone without an account; their invite texts share one daily limit.';
COMMENT ON COLUMN public.event_rsvp_guests.held_phone_last4 IS
  '#4508: last four digits, for the host only, of a web plus-one who already had a place (sms_hold already_listed).';

ALTER TABLE public.rsvp_guest_invite_log
  ADD COLUMN IF NOT EXISTS counts_text boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS person_keys text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS rsvp_guest_invite_log_person_idx
  ON public.rsvp_guest_invite_log USING gin (person_keys) WHERE person_keys <> '{}';

-- One row per text allowed to a web plus-one; counted over a rolling 24 hours.
-- No foreign key: a guest removed later still used a text.
CREATE TABLE IF NOT EXISTS public.rsvp_guest_web_texts (
  guest_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('invite', 'reminder')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guest_id, kind)
);
CREATE INDEX IF NOT EXISTS rsvp_guest_web_texts_created_idx ON public.rsvp_guest_web_texts (created_at);
ALTER TABLE public.rsvp_guest_web_texts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rsvp_guest_web_texts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.rsvp_guest_web_texts TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Limits, each per rolling 24 hours.
-- ---------------------------------------------------------------------------
--   20 numbers per signed-in inviter (unchanged);
--  100 numbers per internet connection for signed-out inviters;
--  500 numbers per event from signed-out inviters altogether;
--   20 numbers per signed-out person (rsvp_guest_assert_person_cap);
--    3 invite texts per number (unchanged);
-- 1,000 texts to web plus-ones across Mingla, then the text waits.
CREATE OR REPLACE FUNCTION public.rsvp_guest_assert_caps(p_inviter_key text, p_event_id uuid)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF (SELECT count(*) FROM public.rsvp_guest_invite_log l
       WHERE l.inviter_key = p_inviter_key
         AND l.created_at > now() - interval '24 hours')
     > (CASE WHEN p_inviter_key LIKE 'ip:%' THEN 100 ELSE 20 END) THEN
    RAISE EXCEPTION USING ERRCODE = 'P4508', MESSAGE = 'rsvp_guest_daily_cap';
  END IF;
  IF p_inviter_key LIKE 'ip:%' THEN
    -- Concurrent submits see each other: the submit holds the event row lock.
    IF (SELECT count(*) FROM public.rsvp_guest_invite_log l
         WHERE l.event_id = p_event_id AND l.inviter_key LIKE 'ip:%'
           AND l.created_at > now() - interval '24 hours') > 500 THEN
      RAISE EXCEPTION USING ERRCODE = 'P4508', MESSAGE = 'rsvp_guest_daily_cap';
    END IF;
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.rsvp_guest_assert_caps(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_guest_assert_caps(text, uuid) TO service_role;

-- A signed-out person is the email or the phone they RSVP with, kept as a
-- hash. Either one matching counts, so changing only one does not reset it.
CREATE OR REPLACE FUNCTION public.rsvp_guest_person_keys(p_email text, p_phone text)
RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT COALESCE(array_agg(encode(sha256(convert_to(k, 'UTF8')), 'hex') ORDER BY k), '{}')
    FROM (VALUES
      ('email:' || NULLIF(lower(btrim(p_email)), '')),
      ('phone:' || NULLIF(regexp_replace(p_phone, '\D', '', 'g'), ''))) v(k)
   WHERE k IS NOT NULL;
$function$;
REVOKE ALL ON FUNCTION public.rsvp_guest_person_keys(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_guest_person_keys(text, text) TO service_role;

-- Held to commit and always taken in one order, after the number and inviter
-- locks, so one person's concurrent submits count each other (no deadlock).
CREATE OR REPLACE FUNCTION public.rsvp_guest_lock_person(p_keys text[])
RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_key integer;
BEGIN
  FOR v_key IN SELECT DISTINCT hashtext(k) FROM unnest(p_keys) k ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(45085, v_key);
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public.rsvp_guest_lock_person(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_guest_lock_person(text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.rsvp_guest_assert_person_cap(p_keys text[])
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF cardinality(p_keys) > 0 AND (SELECT count(*) FROM public.rsvp_guest_invite_log l
       WHERE l.person_keys && p_keys AND l.person_keys <> '{}'
         AND l.created_at > now() - interval '24 hours') > 20 THEN
    RAISE EXCEPTION USING ERRCODE = 'P4508', MESSAGE = 'rsvp_guest_daily_cap';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.rsvp_guest_assert_person_cap(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_guest_assert_person_cap(text[]) TO service_role;

-- A number that was only held (already listed) was never texted.
CREATE OR REPLACE FUNCTION public.rsvp_guest_number_over_limit(p_digits text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT (SELECT count(*) FROM public.rsvp_guest_invite_log l
           WHERE l.phone_digits = p_digits AND l.counts_text
             AND l.created_at > now() - interval '24 hours') >= 3;
$function$;
REVOKE ALL ON FUNCTION public.rsvp_guest_number_over_limit(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_guest_number_over_limit(text) TO service_role;

-- Counts a signed-out caller's numbers before the submit, in its own
-- transaction, so a refused submit still counts against that connection.
CREATE OR REPLACE FUNCTION public.rsvp_guest_signed_out_attempt(
  p_event_id uuid, p_guest_count integer
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_key text := public.rsvp_guest_inviter_key(NULL);
  v_count integer := GREATEST(coalesce(p_guest_count, 0), 0);
BEGIN
  IF v_count = 0 OR p_event_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event_id) THEN
    -- Nothing to count; the submit refuses an unknown event by itself.
    RETURN jsonb_build_object('allowed', true, 'counted', false);
  END IF;
  PERFORM pg_advisory_xact_lock(45081, hashtext(v_key));
  IF (SELECT coalesce(sum(a.guest_count), 0) FROM public.rsvp_guest_signed_out_attempts a
       WHERE a.inviter_key = v_key
         AND a.created_at > now() - interval '24 hours') + v_count > 100 THEN
    RETURN jsonb_build_object('allowed', false, 'counted', false);
  END IF;
  INSERT INTO public.rsvp_guest_signed_out_attempts(inviter_key, event_id, guest_count)
  VALUES (v_key, p_event_id, v_count);
  RETURN jsonb_build_object('allowed', true, 'counted', true);
END;
$function$;
COMMENT ON FUNCTION public.rsvp_guest_signed_out_attempt(uuid, integer) IS
  '#4508: counts a signed-out caller''s guest numbers before the submit (its own transaction), so refused submits count against that connection''s 100 a day.';
REVOKE ALL ON FUNCTION public.rsvp_guest_signed_out_attempt(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_guest_signed_out_attempt(uuid, integer) TO service_role;

-- The daily text limit is spent when a text is about to go (after the host
-- approves, often days after the RSVP), not when a number is typed.
CREATE OR REPLACE FUNCTION public.rsvp_guest_signed_out_text_ceiling_reached()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT (SELECT count(*) FROM public.rsvp_guest_web_texts t
           WHERE t.created_at > now() - interval '24 hours') >= 1000;
$function$;
COMMENT ON FUNCTION public.rsvp_guest_signed_out_text_ceiling_reached() IS
  '#4508: true once 1,000 texts went to web plus-ones in the last 24 hours, across all events.';
REVOKE ALL ON FUNCTION public.rsvp_guest_signed_out_text_ceiling_reached() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_guest_signed_out_text_ceiling_reached() TO service_role;
-- rsvp_guest_signed_out_ceiling_holds() stays for the edge code deployed before
-- this change; nothing new calls it.

-- May this guest's text go now? {allowed} or {allowed:false, retryAt}; retryAt
-- null means never (the event is over, or a reminder that cannot wait). One
-- slot per guest and kind, so a retry of the same text spends nothing more.
-- The 300th text of a day records that day for one early ops alert.
CREATE OR REPLACE FUNCTION public.rsvp_guest_web_text_slot(p_guest_id uuid, p_kind text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_signed_out boolean;
  v_event_id uuid;
  v_over boolean;
  v_used integer;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('invite', 'reminder') THEN
    RAISE EXCEPTION 'rsvp_guest_text_kind_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT g.added_signed_out, r.event_id INTO v_signed_out, v_event_id
    FROM public.event_rsvp_guests g JOIN public.event_rsvps r ON r.id = g.rsvp_id
   WHERE g.id = p_guest_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('allowed', false, 'retryAt', NULL); END IF;
  IF NOT v_signed_out THEN RETURN jsonb_build_object('allowed', true); END IF;
  SELECT COALESCE(max(d.end_at) <= now(), false) INTO v_over
    FROM public.event_dates d WHERE d.event_id = v_event_id;
  IF v_over THEN RETURN jsonb_build_object('allowed', false, 'retryAt', NULL); END IF;
  PERFORM public.rsvp_guest_lock_signed_out_ceiling();
  IF EXISTS (SELECT 1 FROM public.rsvp_guest_web_texts t
              WHERE t.guest_id = p_guest_id AND t.kind = p_kind) THEN
    RETURN jsonb_build_object('allowed', true);
  END IF;
  IF public.rsvp_guest_signed_out_text_ceiling_reached() THEN
    RETURN jsonb_build_object('allowed', false, 'retryAt', CASE WHEN p_kind = 'invite' THEN (
      SELECT min(t.created_at) + interval '24 hours' FROM public.rsvp_guest_web_texts t
       WHERE t.created_at > now() - interval '24 hours') END);
  END IF;
  INSERT INTO public.rsvp_guest_web_texts(guest_id, kind) VALUES (p_guest_id, p_kind);
  SELECT count(*) INTO v_used FROM public.rsvp_guest_web_texts t
   WHERE t.created_at > now() - interval '24 hours';
  IF v_used >= 300 THEN
    INSERT INTO public.rsvp_guest_signed_out_ceiling_hits(hit_day)
    VALUES ((now() AT TIME ZONE 'UTC')::date) ON CONFLICT (hit_day) DO NOTHING;
  END IF;
  RETURN jsonb_build_object('allowed', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.rsvp_guest_web_text_slot(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_guest_web_text_slot(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.defer_rsvp_notification_delivery(p_delivery_id uuid, p_lease_id uuid, p_safe_error_code text, p_next_attempt_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_notification_id uuid;
  v_created_at timestamptz;
  v_expired boolean;
  v_code text;
BEGIN
  SELECT d.notification_id, d.created_at
    INTO v_notification_id, v_created_at
    FROM public.rsvp_notification_deliveries d
   WHERE d.id = p_delivery_id AND d.lease_id = p_lease_id AND d.status = 'processing'
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  v_expired := now() - v_created_at > interval '36 hours' AND p_safe_error_code IS DISTINCT FROM 'alert_settings_unavailable'
    -- A web plus-one's text past the daily limit waits for a free slot; the
    -- slot check itself ends the wait once the event is over.
    AND p_safe_error_code IS DISTINCT FROM 'web_guest_text_limit';
  v_code := CASE WHEN v_expired THEN 'ng_embargo_hold_expired'
    ELSE LEFT(COALESCE(NULLIF(btrim(p_safe_error_code), ''), 'ng_operator_embargo'), 80) END;

  UPDATE public.rsvp_notification_deliveries
     SET status = CASE WHEN v_expired THEN 'failed_terminal' ELSE 'deferred' END,
         attempt_count = GREATEST(attempt_count - 1, 0),
         safe_error_code = v_code,
         next_attempt_at = CASE WHEN v_expired THEN next_attempt_at
           ELSE LEAST(
             GREATEST(COALESCE(p_next_attempt_at, now() + interval '15 minutes'),
                      now() + interval '30 seconds'),
             now() + interval '13 hours'
           ) + make_interval(secs => floor(random() * 121)::integer)
         END,
         processing_started_at = NULL,
         lease_id = NULL,
         provider_io_started_at = NULL,
         updated_at = now()
   WHERE id = p_delivery_id;

  PERFORM public.issue_4422_rollup_rsvp_notification(v_notification_id, true, v_code, NULL);
  RETURN true;
END;
$function$
;


-- ---------------------------------------------------------------------------
-- 3. submit_event_rsvp: signed-out inviters may bring guests. The body is
--    20281119014508's, changed only where a comment says "signed-out".
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_event_rsvp(
  p_event_id   uuid,
  p_user_id    uuid,
  p_guest_name text,
  p_guest_email text,
  p_guest_phone text,
  p_rsvp_status text,
  p_plus_count  integer DEFAULT 0,
  p_guests      jsonb   DEFAULT '[]'::jsonb,
  p_qr_token_pepper text DEFAULT NULL,
  p_guest_phone_country_iso text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_event       public.events%ROWTYPE;
  v_master_count integer;
  v_master_end_at timestamptz;
  v_plus        integer;
  v_confirmed   integer;
  v_status      text;
  v_approval    text;
  v_name        text;
  v_existing_id uuid;
  v_guest       jsonb;
  v_guest_id    uuid;
  v_gname       text;
  v_gemail      text;
  v_gphone      text;
  v_gphone_country_iso text;
  v_token_hash  text;
  v_qr          text;
  v_primary_qr  text;
  -- #4508
  v_max_guests  integer;
  v_digits      text;
  v_seen        text[] := '{}';
  v_own         text[] := '{}';
  v_brought     integer := 0;
  v_match       uuid;
  v_kept        public.event_rsvp_guests%ROWTYPE;
  v_new_count   integer := 0;
  v_recent      integer;
  v_inviter_key text;
  v_guests_out  jsonb;
  v_seen_users  uuid[] := '{}';
  v_norm        jsonb := '[]'::jsonb;
  v_friend      uuid;
  v_prior_id    uuid;
  v_release_key text;
  v_hold        text;
  -- T3 / P3-T11: who must be told about a guest row this submit removed
  -- (public-submit-rsvp sends the notices and strips them from its answer).
  v_notices     jsonb := '[]'::jsonb;
  v_doomed uuid[] := '{}';
  -- A signed-out inviter's numbers that must not be told apart from new ones.
  v_held        text[] := '{}';
  v_listed      boolean;
  v_person_keys text[] := '{}';
BEGIN
  -- 1. Load + gate the event (FOR UPDATE serializes concurrent submits).
  SELECT * INTO v_event FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND
     OR v_event.event_type <> 'rsvp'
     OR v_event.status NOT IN ('scheduled', 'live')
     OR v_event.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'rsvp_not_open';
  END IF;

  -- #1902: preserve the deployed authoritative acquisition boundary. This
  -- precedes every validation, capacity, identity, guest, pass, and delivery write.
  SELECT count(*)::integer, max(ed.end_at)
    INTO v_master_count, v_master_end_at
    FROM public.event_dates ed
   WHERE ed.event_id = p_event_id
     AND ed.is_master IS TRUE;

  IF v_master_count <> 1 OR v_master_end_at IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P1902',
      MESSAGE = 'rsvp_date_unavailable';
  END IF;

  IF v_master_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P1901',
      MESSAGE = 'rsvp_event_ended';
  END IF;

  IF p_rsvp_status NOT IN ('going', 'not_going', 'maybe') THEN
    RAISE EXCEPTION 'rsvp_status_invalid';
  END IF;

  -- 2. Contact gate for link guests (anon — no user_id).
  v_name := NULLIF(btrim(COALESCE(p_guest_name, '')), '');
  IF p_user_id IS NULL THEN
    IF v_name IS NULL
       OR NULLIF(btrim(COALESCE(p_guest_email, '')), '') IS NULL
       OR NULLIF(btrim(COALESCE(p_guest_phone, '')), '') IS NULL THEN
      RAISE EXCEPTION 'rsvp_contact_required';
    END IF;
  END IF;
  IF v_name IS NULL THEN
    v_name := COALESCE(NULLIF(btrim(p_guest_email), ''), 'Guest');
  END IF;

  -- #1857: changed writers accept only strict E.164 and explicit ISO provenance.
  IF NULLIF(btrim(COALESCE(p_guest_phone, '')), '') IS NOT NULL
     AND btrim(p_guest_phone) !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'rsvp_phone_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_guest_phone_country_iso IS NOT NULL
     AND p_guest_phone_country_iso !~ '^[A-Z]{2}$' THEN
    RAISE EXCEPTION 'rsvp_phone_country_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_guest_phone_country_iso IS NOT NULL
     AND NULLIF(btrim(COALESCE(p_guest_phone, '')), '') IS NULL THEN
    RAISE EXCEPTION 'rsvp_phone_country_without_phone' USING ERRCODE = '22023';
  END IF;

  -- #4063 W0: an anonymous submission never changes an RSVP that already exists for that email.
  IF p_user_id IS NULL AND EXISTS (
    SELECT 1
      FROM public.event_rsvps r
     WHERE r.event_id = p_event_id
       AND lower(btrim(r.guest_email)) = lower(btrim(p_guest_email))
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P4063',
      MESSAGE = 'rsvp_already_exists';
  END IF;

  -- 3. Clamp plus_count.
  v_plus := GREATEST(COALESCE(p_plus_count, 0), 0);
  IF v_event.rsvp_allow_plus_ones THEN
    v_plus := LEAST(v_plus, v_event.rsvp_plus_ones_max);
  ELSE
    v_plus := 0;
  END IF;


  -- #4508: the caller's existing party (if any), for the rules below that
  -- treat guests already on it differently from guests being added.
  IF p_user_id IS NOT NULL THEN
    SELECT id INTO v_prior_id FROM public.event_rsvps
     WHERE event_id = p_event_id AND user_id = p_user_id;
  END IF;
  v_release_key := public.rsvp_guest_release_key(p_user_id, v_prior_id);

  -- 3b. Per-guest validation. #4508 1.9: a guest needs only a phone number;
  --     name and email are optional (older apps still send them). C1: a
  --     signed-in inviter may instead send {userId} for a friend picked from
  --     their friends list; the server checks the friendship and resolves
  --     that account's proven number itself. The host's plus-one limit is an
  --     error, not a silent clamp. The inviter's own number (P3-6: for guests
  --     being added, not one already on the party), duplicates anywhere in
  --     the party (P3-4: including guests a claimed guest brought) and
  --     barred numbers are refused.
  IF p_rsvp_status = 'not_going' THEN
    p_guests := '[]'::jsonb;
    v_plus := 0;
  ELSE
    IF jsonb_typeof(COALESCE(p_guests, '[]'::jsonb)) <> 'array' THEN
      p_guests := '[]'::jsonb;
    END IF;
    p_guests := COALESCE(p_guests, '[]'::jsonb);
    v_max_guests := CASE WHEN v_event.rsvp_allow_plus_ones
      THEN COALESCE(v_event.rsvp_plus_ones_max, 0) ELSE 0 END;
    IF jsonb_array_length(p_guests) > v_max_guests THEN
      RAISE EXCEPTION 'rsvp_plus_ones_exceeded' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_guests) <> v_plus THEN
      RAISE EXCEPTION 'rsvp_guest_count_mismatch';
    END IF;
    v_own := public.rsvp_account_phone_digits(p_user_id);
    IF NULLIF(btrim(COALESCE(p_guest_phone, '')), '') IS NOT NULL THEN
      v_own := v_own || regexp_replace(p_guest_phone, '\D', '', 'g');
    END IF;
    FOR v_guest IN SELECT * FROM jsonb_array_elements(p_guests) LOOP
      IF jsonb_typeof(v_guest) <> 'object'
         OR v_guest - ARRAY['name','email','phone','phoneCountryIso','userId'] <> '{}'::jsonb THEN
        RAISE EXCEPTION 'rsvp_guest_keys_invalid' USING ERRCODE = '22023';
      END IF;
      v_friend := NULL;
      v_gphone := NULL;
      IF v_guest ? 'userId' THEN
        -- C1: {userId} alone, from a signed-in inviter, for a friend.
        IF p_user_id IS NULL
           OR v_guest - ARRAY['userId'] <> '{}'::jsonb
           OR jsonb_typeof(v_guest->'userId') <> 'string'
           OR (v_guest->>'userId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          RAISE EXCEPTION 'rsvp_guest_keys_invalid' USING ERRCODE = '22023';
        END IF;
        v_friend := (v_guest->>'userId')::uuid;
        IF NOT public.rsvp_guest_friend_pickable(p_user_id, v_friend) THEN
          RAISE EXCEPTION 'rsvp_guest_not_friend' USING ERRCODE = '22023';
        END IF;
        IF v_friend = ANY (v_seen_users) OR EXISTS (
          SELECT 1 FROM public.event_rsvp_guests g
           WHERE g.rsvp_id = v_prior_id AND g.brought_by_guest_id IS NOT NULL
             AND g.matched_user_id = v_friend) THEN
          RAISE EXCEPTION 'rsvp_guest_duplicate' USING ERRCODE = '22023';
        END IF;
        v_seen_users := v_seen_users || v_friend;
        v_gphone := public.rsvp_account_proven_phone(v_friend);
      ELSE
        IF NULLIF(btrim(COALESCE(v_guest->>'phone', '')), '') IS NULL THEN
          RAISE EXCEPTION 'rsvp_guest_contact_required';
        END IF;
        IF btrim(v_guest->>'phone') !~ '^\+[1-9][0-9]{7,14}$' THEN
          RAISE EXCEPTION 'rsvp_guest_phone_invalid' USING ERRCODE = '22023';
        END IF;
        IF (v_guest ? 'name' AND jsonb_typeof(v_guest->'name') NOT IN ('string', 'null'))
           OR length(btrim(COALESCE(v_guest->>'name', ''))) > 120 THEN
          RAISE EXCEPTION 'rsvp_guest_keys_invalid' USING ERRCODE = '22023';
        END IF;
        IF NULLIF(btrim(COALESCE(v_guest->>'email', '')), '') IS NOT NULL
           AND (btrim(v_guest->>'email') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
             OR length(btrim(v_guest->>'email')) > 254) THEN
          RAISE EXCEPTION 'rsvp_guest_email_invalid' USING ERRCODE = '22023';
        END IF;
        IF v_guest ? 'phoneCountryIso'
           AND jsonb_typeof(v_guest->'phoneCountryIso') <> 'null'
           AND (jsonb_typeof(v_guest->'phoneCountryIso') <> 'string'
             OR (v_guest->>'phoneCountryIso') !~ '^[A-Z]{2}$') THEN
          RAISE EXCEPTION 'rsvp_guest_phone_country_invalid' USING ERRCODE = '22023';
        END IF;
        v_gphone := btrim(v_guest->>'phone');
      END IF;

      v_digits := CASE WHEN v_gphone IS NULL THEN NULL
        ELSE regexp_replace(v_gphone, '\D', '', 'g') END;
      IF v_digits IS NOT NULL THEN
        -- P3-6: an unchanged guest already on this party passes (older apps
        -- re-send the whole party); only a guest being added is refused.
        IF v_digits = ANY (v_own) AND NOT EXISTS (
          SELECT 1 FROM public.event_rsvp_guests g
           WHERE g.rsvp_id = v_prior_id AND g.brought_by_guest_id IS NULL
             AND regexp_replace(coalesce(g.phone, ''), '\D', '', 'g') = v_digits) THEN
          RAISE EXCEPTION 'rsvp_guest_own_number' USING ERRCODE = '22023';
        END IF;
        IF v_digits = ANY (v_seen) OR EXISTS (
          SELECT 1 FROM public.event_rsvp_guests g
           WHERE g.rsvp_id = v_prior_id AND g.brought_by_guest_id IS NOT NULL
             AND regexp_replace(coalesce(g.phone, ''), '\D', '', 'g') = v_digits) THEN
          RAISE EXCEPTION 'rsvp_guest_duplicate' USING ERRCODE = '22023';
        END IF;
        IF public.rsvp_guest_number_barred(p_event_id, v_digits, v_release_key) THEN
          IF p_user_id IS NOT NULL THEN
            RAISE EXCEPTION 'rsvp_guest_released' USING ERRCODE = '22023';
          END IF;
          v_held := v_held || v_digits;
        END IF;
        v_seen := v_seen || v_digits;
      END IF;
      v_norm := v_norm || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'userId', v_friend,
        'phone', v_gphone,
        'phoneCountryIso', CASE WHEN v_friend IS NULL
          THEN NULLIF(v_guest->>'phoneCountryIso', '') END,
        -- A signed-out inviter gives a number only: a typed name or email is
        -- dropped (it would reach the host, or a stranger's inbox, unproven).
        'name', CASE WHEN v_friend IS NULL AND p_user_id IS NOT NULL
          THEN NULLIF(btrim(COALESCE(v_guest->>'name', '')), '') END,
        'email', CASE WHEN v_friend IS NULL AND p_user_id IS NOT NULL
          THEN NULLIF(btrim(COALESCE(v_guest->>'email', '')), '') END)));
    END LOOP;
  END IF;

  -- #4508 2.5: guests a claimed guest brought ride on this party's count.
  IF p_user_id IS NOT NULL AND p_rsvp_status <> 'not_going' THEN
    SELECT count(*)::integer INTO v_brought
      FROM public.event_rsvp_guests g
      JOIN public.event_rsvps r ON r.id = g.rsvp_id
     WHERE r.event_id = p_event_id AND r.user_id = p_user_id
       AND g.brought_by_guest_id IS NOT NULL;
  END IF;

  -- T3: one person, one place. An account that RSVPs on its own (going or
  -- maybe) while a plus-one row in another party on this event is matched to
  -- it and still UNCLAIMED: their own RSVP wins. That guest row is dropped
  -- (spot freed, texts stopped, link dead) before capacity is counted, and
  -- the inviter is told (v_notices). A CLAIMED guest pass already is their
  -- place, so a first own RSVP is refused; an own RSVP that already exists
  -- may still be changed. rsvp_guest_claim takes the same event lock, so a
  -- claim and an own RSVP for one account can never both land.
  IF p_user_id IS NOT NULL AND p_rsvp_status <> 'not_going' THEN
    IF v_prior_id IS NULL AND EXISTS (
      SELECT 1 FROM public.event_rsvp_guests g
        JOIN public.event_rsvps r ON r.id = g.rsvp_id
       WHERE r.event_id = p_event_id AND g.matched_user_id = p_user_id
         AND g.claimed_at IS NOT NULL AND r.rsvp_status <> 'not_going') THEN
      RAISE EXCEPTION 'rsvp_guest_has_pass' USING ERRCODE = '22023';
    END IF;
    FOR v_guest_id IN
      SELECT g.id FROM public.event_rsvp_guests g
        JOIN public.event_rsvps r ON r.id = g.rsvp_id
       WHERE r.event_id = p_event_id AND g.matched_user_id = p_user_id
         AND g.claimed_at IS NULL AND r.id IS DISTINCT FROM v_prior_id
       ORDER BY g.id
    LOOP
      v_notices := v_notices || COALESCE((
        SELECT jsonb_build_array(jsonb_build_object(
                 'kind', 'guest_has_own_rsvp',
                 'userId', n.inviter_user_id,
                 'guestId', g.id,
                 'eventId', p_event_id,
                 'eventTitle', v_event.title,
                 'phoneLast4', CASE WHEN g.added_from_friend OR g.phone IS NULL THEN NULL
                   ELSE right(regexp_replace(g.phone, '\D', '', 'g'), 4) END))
          FROM public.event_rsvp_guests g
         CROSS JOIN LATERAL public.rsvp_guest_inviter_names(g.id) n
         WHERE g.id = v_guest_id AND n.inviter_user_id IS NOT NULL), '[]'::jsonb);
      PERFORM public.rsvp_guest_drop(v_guest_id, 'rsvp_guest_has_own_rsvp');
    END LOOP;
  END IF;

  -- 4. Resolve approval + attendance (UNCHANGED from ORCH-1150 maybe version).
  v_approval := CASE WHEN v_event.rsvp_approval_mode = 'manual' THEN 'pending' ELSE 'approved' END;

  IF p_rsvp_status = 'not_going' THEN
    v_status := 'not_going';
  ELSIF p_rsvp_status = 'maybe' THEN
    v_status := 'maybe';
    v_approval := 'approved';
  ELSIF v_event.rsvp_capacity IS NULL THEN
    v_status := 'going';
  ELSE
    SELECT COALESCE(SUM(1 + r.plus_count), 0) INTO v_confirmed
      FROM public.event_rsvps r
     WHERE r.event_id = p_event_id
       AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
       AND (p_user_id IS NULL OR r.user_id IS DISTINCT FROM p_user_id);
    IF (v_confirmed + 1 + v_plus + v_brought) > v_event.rsvp_capacity THEN
      IF v_event.rsvp_approval_mode = 'manual' THEN
        v_status := 'going';
      ELSIF v_event.rsvp_waitlist_enabled THEN
        v_status := 'waitlisted';
        v_approval := 'approved';
      ELSE
        RAISE EXCEPTION 'rsvp_full';
      END IF;
    ELSE
      v_status := 'going';
    END IF;
  END IF;

  -- 5. UPSERT the parent row.
  IF p_user_id IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.event_rsvps
     WHERE event_id = p_event_id AND user_id = p_user_id;
  ELSIF NULLIF(btrim(COALESCE(p_guest_email, '')), '') IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.event_rsvps
     WHERE event_id = p_event_id AND lower(guest_email) = lower(btrim(p_guest_email));
  END IF;

  IF v_existing_id IS NOT NULL THEN
    UPDATE public.event_rsvps
       SET rsvp_status = v_status,
           approval_status = v_approval,
           plus_count = v_plus,
           guest_name = v_name,
           guest_email = COALESCE(NULLIF(btrim(p_guest_email), ''), guest_email),
           guest_phone = COALESCE(NULLIF(btrim(p_guest_phone), ''), guest_phone),
           guest_phone_country_iso = CASE WHEN NULLIF(btrim(COALESCE(p_guest_phone, '')), '') IS NULL THEN guest_phone_country_iso ELSE p_guest_phone_country_iso END,
           waitlisted_at = CASE WHEN v_status = 'waitlisted' THEN COALESCE(waitlisted_at, now()) ELSE NULL END
     WHERE id = v_existing_id;
  ELSE
    INSERT INTO public.event_rsvps
      (event_id, user_id, guest_name, guest_email, guest_phone, guest_phone_country_iso,
       rsvp_status, approval_status, plus_count, waitlisted_at)
    VALUES
      (p_event_id, p_user_id, v_name,
       NULLIF(btrim(p_guest_email), ''), NULLIF(btrim(p_guest_phone), ''), p_guest_phone_country_iso,
       v_status, v_approval, v_plus,
       CASE WHEN v_status = 'waitlisted' THEN now() ELSE NULL END)
    RETURNING id INTO v_existing_id;
  END IF;

  -- 6. #4508: the guest child set. A guest still listed (by number, or by
  --    account for a friend picked from the list) keeps its row (claim, pass
  --    and texts survive a re-submit); a guest no longer listed is removed; a
  --    new guest is added. Guests a claimed guest brought stay unless the
  --    party is no longer going or maybe.
  --    P3-T11: a removed guest who has CLAIMED their pass (and anyone such a
  --    guest brought, removed with them) is told, as "Can't go" already
  --    removes claimed guests: the inviter may remove, the guest hears of it.
  SELECT COALESCE(array_agg(g.id), '{}') INTO v_doomed
    FROM public.event_rsvp_guests g
   WHERE g.rsvp_id = v_existing_id
     AND (v_status = 'not_going'
       OR (g.brought_by_guest_id IS NULL
         AND NOT (regexp_replace(coalesce(g.phone, ''), '\D', '', 'g') = ANY (v_seen))
         AND NOT coalesce(g.added_from_friend AND g.matched_user_id = ANY (v_seen_users), false)));
  IF cardinality(v_doomed) > 0 THEN
    v_notices := v_notices || COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'kind', 'guest_pass_removed',
               'userId', g.matched_user_id,
               'guestId', g.id,
               'eventId', p_event_id,
               'eventTitle', v_event.title,
               'inviterName', n.label) ORDER BY g.id)
        FROM public.event_rsvp_guests g
       CROSS JOIN LATERAL public.rsvp_guest_inviter_names(g.id) n
       WHERE g.claimed_at IS NOT NULL AND g.matched_user_id IS NOT NULL
         AND (g.id = ANY (v_doomed)
           OR g.brought_by_guest_id = ANY (v_doomed))), '[]'::jsonb);
    DELETE FROM public.event_rsvp_guests g WHERE g.id = ANY (v_doomed);
  END IF;

  v_inviter_key := public.rsvp_guest_inviter_key(p_user_id);
  -- R-14: hold every listed number's lock until commit before any invite is
  -- counted, so concurrent submits on other events see each other's adds.
  PERFORM public.rsvp_guest_lock_numbers(v_seen);
  -- P3-T6: then the inviter's own lock, held to commit, so two submits by one
  -- inviter on events of different brands count each other's numbers against
  -- the 20-a-day cap. Always taken after the number locks (no deadlock).
  IF jsonb_array_length(v_norm) > 0 THEN
    PERFORM pg_advisory_xact_lock(45082, hashtext(v_inviter_key));
    IF p_user_id IS NULL THEN
      v_person_keys := public.rsvp_guest_person_keys(p_guest_email, p_guest_phone);
      PERFORM public.rsvp_guest_lock_person(v_person_keys);
    END IF;
  END IF;

  FOR v_guest IN SELECT * FROM jsonb_array_elements(v_norm) LOOP
    v_friend := NULLIF(v_guest->>'userId', '')::uuid;
    v_gname  := v_guest->>'name';
    v_gemail := v_guest->>'email';
    v_gphone := v_guest->>'phone';
    v_digits := CASE WHEN v_gphone IS NULL THEN NULL
      ELSE regexp_replace(v_gphone, '\D', '', 'g') END;
    v_gphone_country_iso := v_guest->>'phoneCountryIso';

    SELECT * INTO v_kept FROM public.event_rsvp_guests g
     WHERE g.rsvp_id = v_existing_id AND g.brought_by_guest_id IS NULL
       AND ((v_digits IS NOT NULL
             AND regexp_replace(coalesce(g.phone, ''), '\D', '', 'g') = v_digits)
         OR (v_friend IS NOT NULL AND g.added_from_friend AND g.matched_user_id = v_friend))
     ORDER BY g.created_at
     LIMIT 1;
    IF FOUND THEN
      UPDATE public.event_rsvp_guests
         SET name = COALESCE(v_gname, name),
             email = COALESCE(v_gemail, email),
             phone_country_iso = COALESCE(v_gphone_country_iso, phone_country_iso)
       WHERE id = v_kept.id;
      v_guest_id := v_kept.id;
      v_qr := v_kept.qr_code;
    ELSE
      -- A number or account already on the list (or a second number of an
      -- account already in this party) is refused by name for a signed-in
      -- inviter. A signed-out inviter is never told: the same answer, one
      -- place held, and a row with no number and no account, so nothing can
      -- text it, match it, claim it or show it to anyone but the host.
      v_match := NULL;
      v_listed := v_digits = ANY (v_held)
        OR (v_digits IS NOT NULL
            AND public.rsvp_number_on_event_list(p_event_id, v_digits, v_existing_id));
      IF v_listed AND p_user_id IS NOT NULL THEN
        RAISE EXCEPTION 'rsvp_guest_already_listed' USING ERRCODE = '22023';
      END IF;
      IF v_friend IS NOT NULL THEN
        v_match := v_friend;
      ELSE
        -- #4508 0.2: never the primary's own account. R6: the match is never
        -- a claim, whatever the payload shape (old apps' name and email
        -- included): every matched plus-one claims through their link.
        v_match := NULLIF(public.biz_resolve_verified_user(v_gemail, v_gphone), p_user_id);
      END IF;
      IF v_match IS NOT NULL
         AND public.rsvp_user_on_event_list(p_event_id, v_match, v_existing_id) THEN
        IF p_user_id IS NOT NULL THEN
          RAISE EXCEPTION 'rsvp_guest_already_listed' USING ERRCODE = '22023';
        END IF;
        v_listed := true;
      ELSIF v_match IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.event_rsvp_guests g
         WHERE g.rsvp_id = v_existing_id AND g.matched_user_id = v_match) THEN
        IF p_user_id IS NOT NULL THEN
          RAISE EXCEPTION 'rsvp_guest_duplicate' USING ERRCODE = '22023';
        END IF;
        v_listed := true;
      END IF;
      v_listed := COALESCE(v_listed, false);
      -- Past the per-number limit the guest is held, not texted.
      v_hold := CASE
        WHEN v_listed THEN 'already_listed'
        WHEN v_digits IS NULL THEN 'no_phone'
        WHEN public.rsvp_guest_number_over_limit(v_digits) THEN 'number_limit'
      END;
      IF v_digits IS NOT NULL THEN
        -- Every number uses the caller's allowance; only one that can be
        -- texted uses the number's own.
        INSERT INTO public.rsvp_guest_invite_log(inviter_key, event_id, phone_digits,
          counts_text, person_keys)
        VALUES (v_inviter_key, p_event_id, v_digits, NOT v_listed, v_person_keys);
      END IF;
      v_new_count := v_new_count + 1;
      INSERT INTO public.event_rsvp_guests (rsvp_id, name, email, phone, phone_country_iso,
        matched_user_id, invited_by_user_id, added_from_friend, sms_hold,
        added_signed_out, held_phone_last4)
      VALUES (v_existing_id, v_gname, v_gemail,
        CASE WHEN NOT v_listed THEN v_gphone END,
        CASE WHEN NOT v_listed THEN v_gphone_country_iso END,
        CASE WHEN NOT v_listed THEN v_match END,
        p_user_id, v_friend IS NOT NULL, v_hold,
        p_user_id IS NULL, CASE WHEN v_listed THEN right(v_digits, 4) END)
      RETURNING id INTO v_guest_id;
      v_qr := NULL;
    END IF;

    -- Mint the per-guest signed pass ONLY on a going resolution.
    IF v_status = 'going' AND p_qr_token_pepper IS NOT NULL AND v_qr IS NULL THEN
      SELECT m.token_hash, m.qr_code INTO v_token_hash, v_qr
        FROM public.biz_rsvp_mint_qr(v_guest_id, p_qr_token_pepper) m;
      UPDATE public.event_rsvp_guests
         SET qr_token_hash = v_token_hash, qr_code = v_qr
       WHERE id = v_guest_id;
    END IF;
  END LOOP;

  -- #4508 1.9 / P1-2: the guest-number caps (rsvp_guest_assert_caps), and for
  -- a signed-out inviter the same 20 a day a signed-in person has.
  IF v_new_count > 0 THEN
    PERFORM public.rsvp_guest_assert_caps(v_inviter_key, p_event_id);
    PERFORM public.rsvp_guest_assert_person_cap(v_person_keys);
  END IF;

  -- #4508: plus_count is the party's guest rows (the primary's and any a
  -- claimed guest brought).
  UPDATE public.event_rsvps
     SET plus_count = (SELECT count(*)::integer FROM public.event_rsvp_guests g
                        WHERE g.rsvp_id = v_existing_id)
   WHERE id = v_existing_id;

  -- 7. Mint the PRIMARY's signed pass ONLY for going, idempotent on qr_token_hash.
  v_primary_qr := NULL;
  IF v_status = 'going' AND p_qr_token_pepper IS NOT NULL THEN
    SELECT qr_code INTO v_primary_qr FROM public.event_rsvps
     WHERE id = v_existing_id AND qr_token_hash IS NOT NULL;
    IF v_primary_qr IS NULL THEN
      SELECT m.token_hash, m.qr_code INTO v_token_hash, v_primary_qr
        FROM public.biz_rsvp_mint_qr(v_existing_id, p_qr_token_pepper) m;
      UPDATE public.event_rsvps
         SET qr_token_hash = v_token_hash, qr_code = v_primary_qr
       WHERE id = v_existing_id;
    END IF;
  END IF;

  -- C3: sending is asynchronous, so no send status is claimed here. A guest
  -- who will never be texted says so now (willText false, with the reason);
  -- every other guest's text is on its way. A friend picked from the list
  -- never has their number, or its last four, returned. R-2: a signed-out
  -- caller is never told whether a number has an account (onMingla false, no
  -- name) nor why a guest will not be texted (willText only).
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'guestId', g.id,
           'phoneLast4', CASE WHEN g.added_from_friend OR g.phone IS NULL THEN NULL
             ELSE right(regexp_replace(g.phone, '\D', '', 'g'), 4) END,
           'onMingla', p_user_id IS NOT NULL AND g.matched_user_id IS NOT NULL,
           -- Round 8: only a real name (the matched account's or the one
           -- typed). Never the host-facing "<Inviter>'s guest" fallback, so
           -- the inviter's apps label a number guest by its last four.
           'displayName', CASE WHEN p_user_id IS NOT NULL
               AND (g.matched_user_id IS NOT NULL OR NULLIF(btrim(g.name), '') IS NOT NULL)
             THEN public.rsvp_guest_display_name(g.id) END,
           'claimed', g.claimed_at IS NOT NULL,
           'broughtByGuest', g.brought_by_guest_id IS NOT NULL,
           'addedFromFriend', g.added_from_friend,
           'willText', w.reason IS NULL,
           'notTextedReason', CASE WHEN p_user_id IS NOT NULL THEN w.reason END
         ) ORDER BY g.created_at, g.id), '[]'::jsonb)
    INTO v_guests_out
    FROM public.event_rsvp_guests g
    CROSS JOIN LATERAL (SELECT CASE
      WHEN g.phone IS NULL THEN 'no_phone'
      WHEN g.sms_hold IS NOT NULL THEN g.sms_hold
      WHEN public.rsvp_guest_number_suppressed(g.phone) THEN 'suppressed'
    END AS reason) w
   WHERE g.rsvp_id = v_existing_id;

  -- A signed-out caller's answer is built from what they typed and never read
  -- back from the rows, so it cannot differ between a new, listed, released,
  -- opted-out or over-limit number.
  IF p_user_id IS NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'guestId', NULL,
             'phoneLast4', right(regexp_replace(n.v->>'phone', '\D', '', 'g'), 4),
             'onMingla', false, 'displayName', NULL, 'claimed', false,
             'broughtByGuest', false, 'addedFromFriend', false,
             'willText', true, 'notTextedReason', NULL) ORDER BY n.ord), '[]'::jsonb)
      INTO v_guests_out
      FROM jsonb_array_elements(v_norm) WITH ORDINALITY AS n(v, ord);
  END IF;

  RETURN jsonb_build_object(
    'rsvpId', v_existing_id,
    'status', v_status,
    'approvalStatus', v_approval,
    'capacityFull', (v_status = 'waitlisted'),
    'confirmationToken', v_primary_qr,
    'guests', v_guests_out,
    -- T3 / P3-T11: in-app notices for public-submit-rsvp to send (it strips
    -- this key from its answer).
    'guestNotices', v_notices
  );
END;
$$;

COMMENT ON FUNCTION public.submit_event_rsvp(
  uuid, uuid, text, text, text, text, integer, jsonb, text, text
) IS '#4063: an anonymous submission never changes an RSVP that already exists for that email. I-4063-RSVP-SUBMIT-GUARD. #4508: number-only guests, server plus-one limit, own and duplicate numbers refused; a listed or released number is refused for a signed-in inviter and, for a signed-out one, answered like any other and held as one place with no number; daily limits; guest rows kept across re-submits; an own RSVP replaces an unclaimed guest row of the same account; no guest is claimed at submit.';
REVOKE ALL ON FUNCTION public.submit_event_rsvp(
  uuid, uuid, text, text, text, text, integer, jsonb, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_event_rsvp(
  uuid, uuid, text, text, text, text, integer, jsonb, text, text
) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. The host: "Already on your list", and removing that held place.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.host_list_rsvp_guests(p_event_id uuid)
 RETURNS TABLE(id uuid, event_id uuid, user_id uuid, guest_name text, guest_email text, guest_phone text, rsvp_status text, approval_status text, plus_count integer, waitlisted_at timestamp with time zone, promoted_at timestamp with time zone, created_at timestamp with time zone, display_name text, username text, avatar_url text, email text, phone text, source text, checked_in_at timestamp with time zone, checked_in_by uuid, plus_checked_in_count integer, plus_checkins jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id=p_event_id AND
    public.biz_brand_effective_rank(e.brand_id,auth.uid())>=public.biz_role_rank('event_manager'))
  THEN RAISE EXCEPTION 'insufficient_event_permission'; END IF;
  RETURN QUERY SELECT r.id,r.event_id,r.user_id,r.guest_name,r.guest_email,r.guest_phone,
    r.rsvp_status,r.approval_status,r.plus_count,r.waitlisted_at,r.promoted_at,r.created_at,
    COALESCE(NULLIF(btrim(p.display_name),''),NULLIF(r.guest_name,'Guest'),r.guest_name),
    p.username,p.avatar_url,COALESCE(NULLIF(btrim(p.email),''),NULLIF(btrim(r.guest_email),'')),
    COALESCE(NULLIF(btrim(p.phone),''),NULLIF(btrim(r.guest_phone),'')),
    CASE WHEN r.user_id IS NOT NULL THEN 'app' ELSE 'web' END,r.checked_in_at,r.checked_in_by,
    (SELECT count(*)::integer FROM public.event_rsvp_guests g WHERE g.rsvp_id=r.id AND g.checked_in_at IS NOT NULL),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',g.id,'name',public.rsvp_guest_host_label(g.id),
      'checkedInAt',g.checked_in_at,'checkedInBy',g.checked_in_by,
      -- R6 P3: a hand check-in ("Check in with {inviter}") reads "by hand".
      'checkedInByHand',g.checked_in_at IS NOT NULL AND EXISTS (SELECT 1 FROM public.rsvp_scan_events s
        WHERE s.guest_id=g.id AND s.outcome='success' AND s.metadata->>'source'='host-manual'),
      'invitedByName',(SELECT n.label FROM public.rsvp_guest_inviter_names(g.id) n),
      'claimed',g.claimed_at IS NOT NULL,
      'onMingla',g.claimed_at IS NOT NULL AND g.matched_user_id IS NOT NULL,
      'broughtByGuestId',g.brought_by_guest_id,
      -- C8: the last four digits only, never the number.
      'phoneLast4',CASE WHEN g.phone IS NOT NULL
        THEN right(regexp_replace(g.phone,'\D','','g'),4) ELSE g.held_phone_last4 END,
      -- A web plus-one who already has a place on this event.
      'alreadyListed',g.sms_hold IS NOT DISTINCT FROM 'already_listed') ORDER BY g.created_at)
      FROM public.event_rsvp_guests g WHERE g.rsvp_id=r.id),'[]'::jsonb)
  FROM public.event_rsvps r LEFT JOIN public.profiles p ON p.id=r.user_id
  WHERE r.event_id=p_event_id ORDER BY
    CASE WHEN r.approval_status='pending' THEN 0 WHEN r.rsvp_status='going' AND r.approval_status='approved' THEN 1
      WHEN r.rsvp_status='waitlisted' THEN 2 WHEN r.rsvp_status='maybe' THEN 3 ELSE 4 END,r.created_at;
END;
$function$
;


CREATE OR REPLACE FUNCTION public.host_remove_held_rsvp_guest(p_guest_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_event_id uuid;
  v_rsvp_id uuid;
  v_plus integer;
BEGIN
  SELECT r.event_id, r.id INTO v_event_id, v_rsvp_id
    FROM public.event_rsvp_guests g JOIN public.event_rsvps r ON r.id = g.rsvp_id
    JOIN public.events e ON e.id = r.event_id
   WHERE g.id = p_guest_id AND auth.uid() IS NOT NULL
     AND public.biz_brand_effective_rank(e.brand_id, auth.uid()) >= public.biz_role_rank('event_manager');
  -- One answer for a guest that is gone and one the caller may not touch.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'rsvp_not_found_or_forbidden' USING ERRCODE = '42501';
  END IF;
  -- The submit, the claim and this take the same event lock first.
  PERFORM 1 FROM public.events e WHERE e.id = v_event_id FOR UPDATE;
  DELETE FROM public.event_rsvp_guests g
   WHERE g.id = p_guest_id AND g.sms_hold = 'already_listed' AND g.checked_in_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'rsvp_guest_not_held' USING ERRCODE = '22023';
  END IF;
  UPDATE public.event_rsvps r
     SET plus_count = (SELECT count(*)::integer FROM public.event_rsvp_guests g WHERE g.rsvp_id = r.id)
   WHERE r.id = v_rsvp_id
  RETURNING r.plus_count INTO v_plus;
  RETURN jsonb_build_object('removed', true, 'rsvpId', v_rsvp_id, 'plusCount', v_plus);
END;
$function$;
COMMENT ON FUNCTION public.host_remove_held_rsvp_guest(uuid) IS
  '#4508: an event manager removes a web plus-one who already had a place on the event (sms_hold already_listed). No other guest can be removed here.';
REVOKE ALL ON FUNCTION public.host_remove_held_rsvp_guest(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.host_remove_held_rsvp_guest(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. The ticket's Where: the pin, the place name and the street address.
--    location_text is "<place name> · <address>" when the host named the place.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rsvp_ticket_where(
  p_geo point, p_location_text text, p_theme jsonb, p_is_online boolean
) RETURNS TABLE(lat double precision, lng double precision, place_name text, street_address text)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT CASE WHEN ok.pin THEN p_geo[1] END, CASE WHEN ok.pin THEN p_geo[0] END,
         CASE WHEN s.split THEN s.place END,
         CASE WHEN s.split THEN btrim(substr(s.txt, length(s.place) + 4)) ELSE s.txt END
    FROM (SELECT COALESCE(p_geo[1] BETWEEN -90 AND 90 AND p_geo[0] BETWEEN -180 AND 180
                   AND NOT (p_geo[0] = 0 AND p_geo[1] = 0), false) AS pin) ok
   CROSS JOIN (SELECT x.txt, x.place,
                 x.place IS NOT NULL AND starts_with(x.txt, x.place || ' · ')
                   AND btrim(substr(x.txt, length(x.place) + 4)) <> '' AS split
            FROM (SELECT NULLIF(btrim(p_location_text), '') AS txt,
                         NULLIF(btrim(p_theme #>> '{business_event,location,venueName}'), '') AS place) x) s
   WHERE p_is_online IS NOT TRUE;
$function$;
REVOKE ALL ON FUNCTION public.rsvp_ticket_where(point, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rsvp_ticket_where(point, text, jsonb, boolean) TO service_role;

-- The signed-in guest's own places, one row per approved ticket of theirs. A
-- function of its own: fetch_user_going_rsvps (read by every installed app)
-- keeps its columns. Nothing is returned before the host approves, so a
-- withheld address stays withheld.
CREATE OR REPLACE FUNCTION public.fetch_my_rsvp_places()
RETURNS TABLE(rsvp_id uuid, guest_id uuid, lat double precision, lng double precision, place_name text, street_address text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT m.rsvp_id, m.guest_id, w.lat, w.lng, w.place_name, w.street_address
    FROM (SELECT r.id AS rsvp_id, NULL::uuid AS guest_id
            FROM public.event_rsvps r
           WHERE r.user_id = auth.uid()
          UNION ALL
          -- A plus-one's ticket is theirs only once claimed.
          SELECT g.rsvp_id, g.id
            FROM public.event_rsvp_guests g
           WHERE g.matched_user_id = auth.uid() AND g.claimed_at IS NOT NULL) m
    JOIN public.event_rsvps r ON r.id = m.rsvp_id
     AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
    JOIN public.events e ON e.id = r.event_id AND e.deleted_at IS NULL
   CROSS JOIN LATERAL public.rsvp_ticket_where(e.location_geo, e.location_text, e.theme, e.is_online) w
   WHERE w.street_address IS NOT NULL;
$function$;
COMMENT ON FUNCTION public.fetch_my_rsvp_places() IS
  '#4508: the signed-in guest''s approved RSVPs with the event''s exact pin, place name and street address, for Open in Maps on the ticket.';
REVOKE ALL ON FUNCTION public.fetch_my_rsvp_places() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fetch_my_rsvp_places() TO authenticated, service_role;

COMMIT;
