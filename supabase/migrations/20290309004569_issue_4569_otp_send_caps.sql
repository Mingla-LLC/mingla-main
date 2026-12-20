-- #4569 — caps on sign-in code sends (SMS-pumping protection).
--
-- WHY. send-otp checked only that the caller was signed in, then sent a code
-- to any number, unlimited. On 19 Dec ~640 requests in 15 minutes from about
-- one account sent ~$84 of codes to Senegal and Togo; none converted. Twilio
-- Verify sends left no record on Mingla's side. Real use: at most 5 codes a
-- day per account, always to one number.
--
-- WHAT.
--   public.otp_send_settings   one row: every number below, editable without a
--                              deploy (6 codes and 3 numbers per account per
--                              24 hours; more than 40 codes to one country in
--                              15 minutes pauses that country for 1 hour).
--   public.otp_send_countries  the countries a sign-in code may go to (42
--                              enabled), plus each country's spike pause.
--                              Kept apart from public.sms_country_switches:
--                              that table switches MARKETING texts (34 rows)
--                              and is edited for marketing reasons; turning a
--                              marketing switch must never open or close
--                              sign-in, and the pause is runtime state that
--                              does not belong in a marketing table.
--   public.otp_send_ledger     one row per code request that goes out, on any
--                              channel and provider: pending, then sent or
--                              failed. A failed send never counts.
--   reserve_otp_send(...)      ONE atomic decision before any provider call:
--                              'allowed' (and the ledger row), or
--                              'country_blocked', 'country_paused',
--                              'rate_limited_account'. Advisory locks per
--                              account, then per country, so parallel requests
--                              cannot slip past a limit.
--   settle_otp_send(...)       marks a pending row sent or failed, with the
--                              provider that answered.
--
-- Service role only: RLS on, nothing granted to anon or authenticated.
-- Static SQL; additive; idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS public.otp_send_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  max_codes_per_account integer NOT NULL DEFAULT 6 CHECK (max_codes_per_account > 0),
  max_numbers_per_account integer NOT NULL DEFAULT 3 CHECK (max_numbers_per_account > 0),
  account_window interval NOT NULL DEFAULT interval '24 hours'
    CHECK (account_window > interval '0'),
  country_spike_threshold integer NOT NULL DEFAULT 40 CHECK (country_spike_threshold > 0),
  country_spike_window interval NOT NULL DEFAULT interval '15 minutes'
    CHECK (country_spike_window > interval '0'),
  country_pause_duration interval NOT NULL DEFAULT interval '1 hour'
    CHECK (country_pause_duration > interval '0'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.otp_send_settings IS
  '#4569: limits on sign-in code sends. One row. Per account per account_window: max_codes_per_account codes and max_numbers_per_account distinct numbers. More than country_spike_threshold codes to one country within country_spike_window pauses it for country_pause_duration. Failed sends never count. Service role only.';

INSERT INTO public.otp_send_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.otp_send_countries (
  country text PRIMARY KEY CHECK (country ~ '^[A-Z]{2}$'),
  enabled boolean NOT NULL DEFAULT false,
  -- Spike brake state, written only by reserve_otp_send.
  paused_until timestamptz,
  paused_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.otp_send_countries IS
  '#4569: countries (ISO-2 of the destination number) a sign-in code may be sent to. No row or enabled = false refuses the send before any provider call. paused_until is the spike brake. Separate from sms_country_switches (marketing). Service role only.';

INSERT INTO public.otp_send_countries (country, enabled)
SELECT c, true
  FROM unnest(ARRAY[
    'CA','US','CY','AX','AT','BE','HR','CZ','DK','EE','FO','FI','FR','DE',
    'GI','GR','GG','VA','HU','IS','IE','IM','IT','JE','LV','LI','LT','LU',
    'MT','NL','NO','PL','PT','RO','SM','SK','ES','SJ','SE','CH','GB','NG'
  ]) AS t(c)
ON CONFLICT (country) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.otp_send_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SET NULL, not CASCADE: deleting an account must not erase its sends, or
  -- create-send-delete would dodge the country spike count. The row then
  -- holds only the number, its country, channel, provider and times.
  user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{1,14}$'),
  country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'call')),
  -- The provider that answered; set when the row is settled.
  provider text CHECK (provider IN ('twilio_verify', 'termii_own')),
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'sent', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  CHECK ((outcome = 'pending') = (settled_at IS NULL)),
  CHECK (outcome = 'pending' OR provider IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS otp_send_ledger_user_idx
  ON public.otp_send_ledger (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS otp_send_ledger_country_idx
  ON public.otp_send_ledger (country, created_at DESC);

COMMENT ON TABLE public.otp_send_ledger IS
  '#4569: one row per sign-in code request that went to a provider (Twilio Verify or Mingla''s own code on Termii), any channel. pending counts toward the limits (fail closed); failed never does. user_id is set NULL when the account is deleted; the row stays for the country spike count. Personal data: the phone number only. Service role only.';

ALTER TABLE public.otp_send_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_send_countries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_send_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.otp_send_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.otp_send_countries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.otp_send_ledger FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.otp_send_settings TO service_role;
GRANT ALL ON public.otp_send_countries TO service_role;
GRANT ALL ON public.otp_send_ledger TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_otp_send(
  p_user_id uuid,
  p_phone text,
  p_country text,
  p_channel text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_settings public.otp_send_settings%ROWTYPE;
  v_country public.otp_send_countries%ROWTYPE;
  v_codes integer;
  v_numbers integer;
  v_known boolean;
  v_spike integer;
  v_id uuid;
BEGIN
  IF p_user_id IS NULL
     OR p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{1,14}$'
     OR p_channel IS NULL OR p_channel NOT IN ('sms', 'whatsapp', 'call') THEN
    RAISE EXCEPTION 'reserve_otp_send: invalid arguments' USING ERRCODE = '22023';
  END IF;

  -- Lock order is fixed (account, then country) so two requests never
  -- deadlock. The account lock serialises one person's requests; the country
  -- lock serialises the spike count.
  PERFORM pg_advisory_xact_lock(hashtextextended('otp_send_user:' || p_user_id::text, 0));

  SELECT * INTO v_settings FROM public.otp_send_settings WHERE id;
  IF NOT FOUND THEN
    -- No limits row: refuse to decide (the caller sends nothing).
    RAISE EXCEPTION 'reserve_otp_send: otp_send_settings row missing' USING ERRCODE = 'P0002';
  END IF;

  IF p_country IS NULL OR p_country !~ '^[A-Z]{2}$' THEN
    RETURN jsonb_build_object('result', 'country_blocked');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('otp_send_country:' || p_country, 0));

  SELECT * INTO v_country FROM public.otp_send_countries WHERE country = p_country;
  IF NOT FOUND OR NOT v_country.enabled THEN
    RETURN jsonb_build_object('result', 'country_blocked');
  END IF;

  IF v_country.paused_until IS NOT NULL AND v_country.paused_until > now() THEN
    RETURN jsonb_build_object('result', 'country_paused', 'newly_paused', false);
  END IF;

  SELECT count(*), count(DISTINCT phone), coalesce(bool_or(phone = p_phone), false)
    INTO v_codes, v_numbers, v_known
    FROM public.otp_send_ledger
   WHERE user_id = p_user_id
     AND outcome <> 'failed'
     AND created_at > now() - v_settings.account_window;
  IF v_codes >= v_settings.max_codes_per_account
     OR (NOT v_known AND v_numbers >= v_settings.max_numbers_per_account) THEN
    RETURN jsonb_build_object('result', 'rate_limited_account');
  END IF;

  SELECT count(*) INTO v_spike
    FROM public.otp_send_ledger
   WHERE country = p_country
     AND outcome <> 'failed'
     AND created_at > now() - v_settings.country_spike_window;
  IF v_spike >= v_settings.country_spike_threshold THEN
    -- This request would take the country past the threshold: pause it. Only
    -- this call reports newly_paused, so the alert fires once per pause.
    UPDATE public.otp_send_countries
       SET paused_until = now() + v_settings.country_pause_duration,
           paused_at = now(),
           updated_at = now()
     WHERE country = p_country;
    RETURN jsonb_build_object('result', 'country_paused', 'newly_paused', true);
  END IF;

  INSERT INTO public.otp_send_ledger (user_id, phone, country, channel)
  VALUES (p_user_id, p_phone, p_country, p_channel)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('result', 'allowed', 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_otp_send(
  p_id uuid,
  p_outcome text,
  p_provider text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_id IS NULL
     OR p_outcome IS NULL OR p_outcome NOT IN ('sent', 'failed')
     OR p_provider IS NULL OR p_provider NOT IN ('twilio_verify', 'termii_own') THEN
    RAISE EXCEPTION 'settle_otp_send: invalid arguments' USING ERRCODE = '22023';
  END IF;
  UPDATE public.otp_send_ledger
     SET outcome = p_outcome, provider = p_provider, settled_at = now()
   WHERE id = p_id AND outcome = 'pending';
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_otp_send(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_otp_send(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_otp_send(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_otp_send(uuid, text, text) TO service_role;

COMMIT;

-- Footer.
-- Rollout: apply BEFORE the send-otp deploy that calls reserve_otp_send; a
-- send-otp that cannot reserve sends nothing (fail closed).
-- Tuning (no deploy):
--   UPDATE public.otp_send_settings SET max_codes_per_account = 8, updated_at = now();
--   UPDATE public.otp_send_countries SET enabled = true, updated_at = now() WHERE country = 'XX';
--   (a new country also needs its calling code in supabase/functions/_shared/otpCountry.ts)
-- Retention (note only, nothing scheduled): the limits read at most the last
-- 24 hours, so rows older than that are history. A purge, if ever wanted, is
--   DELETE FROM public.otp_send_ledger WHERE created_at < now() - interval '30 days';
-- Lift a spike pause early:
--   UPDATE public.otp_send_countries SET paused_until = NULL, updated_at = now() WHERE country = 'XX';
-- Down path (documented only, never executed here; revert send-otp first):
--   DROP FUNCTION public.settle_otp_send(uuid, text, text);
--   DROP FUNCTION public.reserve_otp_send(uuid, text, text, text);
--   DROP TABLE public.otp_send_ledger;
--   DROP TABLE public.otp_send_countries;
--   DROP TABLE public.otp_send_settings;
