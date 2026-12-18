-- #4569 — Nigerian sign-in texts as Mingla's own code on Termii's DND route.
--
-- WHAT. Twilio Verify charges $0.3868 for every Nigerian sign-in text. For a
-- +234 number asking for a text, send-otp now makes the code itself, records
-- it here, and sends it through Termii's `dnd` channel from the approved
-- sender "OE-Alert". Twilio Verify stays the automatic backup: no settings
-- row, a disabled row, or any Termii failure sends through Verify as before.
-- verify-otp checks a code here first, then asks Verify.
--
--   public.otp_termii_sms_settings  one row: the Termii DND sender. No row or
--                                   enabled = false means every Nigerian text
--                                   stays on Twilio Verify (behaviour before).
--   public.otp_own_codes            one row per code Mingla sent itself, on any
--                                   channel ('sms' now; 'whatsapp' can reuse
--                                   it): a SHA-256 hash of user:number:code,
--                                   never the code; 10 minutes to live; 5 wrong
--                                   tries lock it.
--   issue_own_otp(...)              records a new code (at most 5 per number per
--                                   hour, across channels; failed sends
--                                   do not count) and retires the
--                                   person's older live codes for that number.
--   void_own_otp(id)                retires a code whose send failed (it no
--                                   longer counts toward the hourly limit).
--   check_own_otp(...)              'approved' (and spends it), 'wrong',
--                                   'locked' or 'none'.
--
-- Service role only: nobody signed in can read a hash or call a function.
-- Static SQL; additive; inert until ops inserts the settings row.

BEGIN;

CREATE TABLE IF NOT EXISTS public.otp_termii_sms_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  sender_id text NOT NULL CHECK (char_length(btrim(sender_id)) BETWEEN 3 AND 11),
  channel text NOT NULL DEFAULT 'dnd' CHECK (channel IN ('dnd')),
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.otp_termii_sms_settings IS
  '#4569: the Termii DND sender send-otp uses for Nigerian (+234) sign-in texts. One row; no row or enabled = false keeps those texts on Twilio Verify. Service role only.';

CREATE TABLE IF NOT EXISTS public.otp_own_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{1,14}$'),
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  -- Set when the provider refused or never answered: such a code never
  -- reached the person, so it does not count toward the hourly limit (an
  -- empty Termii wallet must never lock anyone out of the Twilio backup).
  send_failed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS otp_own_codes_user_phone_idx
  ON public.otp_own_codes (user_id, phone, created_at DESC);
CREATE INDEX IF NOT EXISTS otp_own_codes_phone_idx
  ON public.otp_own_codes (phone, created_at DESC);

COMMENT ON TABLE public.otp_own_codes IS
  '#4569: sign-in codes Mingla sent itself (not through Twilio Verify). Holds a SHA-256 hash of user:number:code, never the code. 10 minutes to live, 5 wrong tries, 5 codes per number per hour. Service role only.';

ALTER TABLE public.otp_termii_sms_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_own_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.otp_termii_sms_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.otp_own_codes FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.otp_termii_sms_settings TO service_role;
GRANT ALL ON public.otp_own_codes TO service_role;

CREATE OR REPLACE FUNCTION public.issue_own_otp(
  p_user_id uuid,
  p_phone text,
  p_channel text,
  p_code_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_recent integer;
  v_id uuid;
BEGIN
  -- One number at a time: two sends for the same number cannot both slip
  -- under the hourly limit.
  PERFORM pg_advisory_xact_lock(hashtextextended('otp_own:' || p_phone, 0));

  SELECT count(*) INTO v_recent
    FROM public.otp_own_codes
   WHERE phone = p_phone AND send_failed_at IS NULL
     AND created_at > now() - interval '1 hour';
  IF v_recent >= 5 THEN
    RETURN jsonb_build_object('result', 'rate_limited');
  END IF;

  UPDATE public.otp_own_codes
     SET consumed_at = now()
   WHERE user_id = p_user_id AND phone = p_phone AND consumed_at IS NULL;

  INSERT INTO public.otp_own_codes (user_id, phone, channel, code_hash, expires_at)
  VALUES (p_user_id, p_phone, p_channel, p_code_hash, now() + interval '10 minutes')
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('result', 'issued', 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.void_own_otp(p_id uuid) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE public.otp_own_codes
     SET consumed_at = coalesce(consumed_at, now()), send_failed_at = now()
   WHERE id = p_id AND send_failed_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION public.check_own_otp(
  p_user_id uuid,
  p_phone text,
  p_code_hash text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.otp_own_codes%ROWTYPE;
BEGIN
  SELECT * INTO v_row
    FROM public.otp_own_codes
   WHERE user_id = p_user_id AND phone = p_phone
     AND consumed_at IS NULL AND expires_at > now()
   ORDER BY created_at DESC
   LIMIT 1
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'none';
  END IF;
  IF v_row.attempts >= 5 THEN
    RETURN 'locked';
  END IF;
  IF v_row.code_hash = p_code_hash THEN
    UPDATE public.otp_own_codes SET consumed_at = now() WHERE id = v_row.id;
    RETURN 'approved';
  END IF;
  UPDATE public.otp_own_codes SET attempts = attempts + 1 WHERE id = v_row.id;
  RETURN 'wrong';
END;
$$;

REVOKE ALL ON FUNCTION public.issue_own_otp(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.void_own_otp(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_own_otp(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_own_otp(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.void_own_otp(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_own_otp(uuid, text, text) TO service_role;

COMMIT;

-- Footer.
-- Rollout: apply any time. The settings table starts empty, so every Nigerian
-- text stays on Twilio Verify until ops switches it on. Go-live (ops):
--   INSERT INTO public.otp_termii_sms_settings (sender_id, channel, enabled)
--   VALUES ('OE-Alert', 'dnd', true)
--   ON CONFLICT (id) DO UPDATE SET sender_id = EXCLUDED.sender_id,
--     channel = EXCLUDED.channel, enabled = EXCLUDED.enabled, updated_at = now();
-- Rollback (texts go back to Twilio Verify on the next request):
--   UPDATE public.otp_termii_sms_settings SET enabled = false, updated_at = now();
--   (or DELETE FROM public.otp_termii_sms_settings;)
-- Down path (documented only, never executed here; disable first):
--   DROP FUNCTION public.check_own_otp(uuid, text, text);
--   DROP FUNCTION public.void_own_otp(uuid);
--   DROP FUNCTION public.issue_own_otp(uuid, text, text, text);
--   DROP TABLE public.otp_own_codes;
--   DROP TABLE public.otp_termii_sms_settings;
