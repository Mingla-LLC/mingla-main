-- Issue #4912: an Explorer is "activated" by their first save or commitment
-- (an RSVP of going, a ticket, a reservation) within 7 days of install.
--
-- The claim lives on the server so it happens once per person, whatever the
-- device: a reinstall, a second phone, or a sign-out and sign-in never claim it
-- again, and a person who joined before this shipped and is past their window
-- never claims it at all. The app captures PostHog's `activated` event only
-- when this function says the claim is new.
--
-- The window starts at the earlier of the account's creation and the person's
-- first recorded Explorer install (appsflyer_devices.install_time, #4226).
--
-- Adds two columns to person_journey (#4226's private per-person row) and one
-- function. Re-runnable: ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE, and a
-- named CHECK added only when missing.

ALTER TABLE public.person_journey
  ADD COLUMN IF NOT EXISTS activated_at timestamptz,
  ADD COLUMN IF NOT EXISTS activation_kind text;

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.person_journey'::regclass
       AND conname = 'person_journey_activation_kind_check'
  ) THEN
    ALTER TABLE public.person_journey
      ADD CONSTRAINT person_journey_activation_kind_check
      CHECK (activation_kind IS NULL OR activation_kind IN ('save', 'rsvp', 'ticket', 'reservation'));
  END IF;
END
$check$;

COMMENT ON COLUMN public.person_journey.activated_at IS
  'Issue #4912: when the person first saved or committed (RSVP going, ticket, reservation) within 7 days of install. Set once by claim_explorer_activation; NULL = not activated (yet, or never: the window passed).';
COMMENT ON COLUMN public.person_journey.activation_kind IS
  'Issue #4912: what activated the person: save, rsvp, ticket or reservation.';

CREATE OR REPLACE FUNCTION public.claim_explorer_activation(p_kind text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_created timestamptz;
  v_install timestamptz;
  v_start   timestamptz;
  v_n       integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('save', 'rsvp', 'ticket', 'reservation') THEN
    RAISE EXCEPTION 'invalid_kind';
  END IF;

  SELECT p.created_at INTO v_created FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_profile');
  END IF;

  SELECT min(d.install_time) INTO v_install
    FROM public.appsflyer_devices d
   WHERE d.user_id = v_uid AND d.app = 'consumer' AND d.install_time IS NOT NULL;

  -- LEAST ignores NULLs; both NULL leaves no window to claim in.
  v_start := LEAST(v_created, v_install);
  IF v_start IS NULL OR now() - v_start > interval '7 days' THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'outside_window');
  END IF;

  -- Once only: a concurrent second claim waits on the row and then finds
  -- activated_at set, so it updates nothing.
  INSERT INTO public.person_journey AS j (user_id, activated_at, activation_kind, updated_at)
  VALUES (v_uid, now(), p_kind, now())
  ON CONFLICT (user_id) DO UPDATE
     SET activated_at = EXCLUDED.activated_at,
         activation_kind = EXCLUDED.activation_kind,
         updated_at = EXCLUDED.updated_at
   WHERE j.activated_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  IF v_n = 0 THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'already_activated');
  END IF;
  RETURN jsonb_build_object(
    'claimed', true,
    'days_since_install', floor(extract(epoch FROM (now() - v_start)) / 86400)::integer
  );
END;
$$;

COMMENT ON FUNCTION public.claim_explorer_activation(text) IS
  'Issue #4912: claim the signed-in person''s activation (save, rsvp, ticket, reservation) if they have none and are within 7 days of the earlier of account creation and first Explorer install. Returns {claimed: true, days_since_install} once per person; otherwise {claimed: false, reason: no_profile | outside_window | already_activated}.';

REVOKE ALL ON FUNCTION public.claim_explorer_activation(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_explorer_activation(text) TO authenticated;
