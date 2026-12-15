-- #4569 — per-country default channel for sign-in codes.
--
-- WHAT. One column on public.sms_country_switches (#4273):
--   otp_default_channel text NOT NULL DEFAULT 'sms', 'sms' or 'whatsapp'.
-- send-otp reads it when a new app asks for channel 'default' and sends the
-- code on that channel (Twilio Verify). An explicit 'sms', 'whatsapp' or
-- 'call' request (every installed app today) never reads it.
--
-- WHY. Nigerian SMS codes are unreliable and costly (Termii declined N-Alert;
-- our own DND sender needs a registration we do not hold). Seth chose
-- WhatsApp codes for Nigeria (14 Dec 2026). The switch lives in the database
-- so ops can flip it, and roll it back, without a deploy.
--
-- NOTHING CHANGES ON APPLY. Every row stays 'sms'. NG is NOT set to
-- 'whatsapp' here: ops flips it only after a WhatsApp sender is attached to
-- the Verify service and a test code arrives.
--
-- Static SQL only; additive; safe to apply before the code merges (nothing
-- reads the column until send-otp ships).

BEGIN;

ALTER TABLE public.sms_country_switches
  ADD COLUMN IF NOT EXISTS otp_default_channel text NOT NULL DEFAULT 'sms';

ALTER TABLE public.sms_country_switches
  DROP CONSTRAINT IF EXISTS sms_country_switches_otp_default_channel_check;
ALTER TABLE public.sms_country_switches
  ADD CONSTRAINT sms_country_switches_otp_default_channel_check
  CHECK (otp_default_channel IN ('sms', 'whatsapp'));

COMMENT ON COLUMN public.sms_country_switches.otp_default_channel IS
  '#4569: channel send-otp uses for a sign-in code when the app asks for ''default'' (sms or whatsapp). Default sms. Set NG to whatsapp only after a WhatsApp sender is attached to the Twilio Verify service. Service role reads it.';

COMMIT;

-- Footer.
-- Rollout: apply any time; every row stays 'sms'. Go-live for Nigeria (ops):
--   UPDATE public.sms_country_switches SET otp_default_channel = 'whatsapp',
--     updated_at = now() WHERE country = 'NG';
-- Rollback: the same statement with 'sms'.
-- Down path (documented only, never executed here):
--   ALTER TABLE public.sms_country_switches DROP COLUMN otp_default_channel;
