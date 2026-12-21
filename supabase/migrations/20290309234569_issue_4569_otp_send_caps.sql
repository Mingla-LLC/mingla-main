-- #4569 — caps on sign-in code sends (SMS-pumping protection).
--
-- WHY. send-otp checked only that the caller was signed in, then sent a code
-- to any number, unlimited. On 19 Dec ~640 requests in 15 minutes from about
-- one account sent ~$84 of codes to Senegal and Togo; none converted. Twilio
-- Verify sends left no record on Mingla's side. Real use: at most 5 codes a
-- day per account, always to one number.
--
-- RULE (Seth, 20 Dec): never lock out a real person, even at a busy event.
-- Only the person's OWN account volume, or a country switched off by hand,
-- can refuse a code. Volume across accounts raises an alert and blocks nothing.
--
-- WHAT.
--   public.otp_send_settings   one row, every number editable without a
--                              deploy: 10 codes and 3 numbers per account per
--                              24 hours; alert when more than 40 codes go to
--                              one country in 15 minutes, or more than 150 in
--                              total in an hour (each at most once an hour);
--                              ledger rows kept 30 days.
--   public.otp_send_countries  the countries a sign-in code may go to (42
--                              enabled). `enabled` is the manual kill switch.
--                              Kept apart from public.sms_country_switches:
--                              that table switches MARKETING texts and is
--                              edited for marketing reasons; a marketing
--                              switch must never open or close sign-in.
--   public.otp_send_alerts     when each spike alert last fired ('global' or
--                              'country:XX'), so it fires once an hour.
--   public.otp_send_ledger     one row per code request that goes out, on any
--                              channel and provider: pending, then sent or
--                              failed. A failed send never counts. Kept when
--                              the account is deleted (user_id set NULL).
--   reserve_otp_send(...)      ONE atomic decision before any provider call:
--                              'allowed' (with the ledger row and any alerts
--                              to raise), 'country_blocked' or
--                              'rate_limited_account'. An advisory lock per
--                              account stops parallel requests slipping past
--                              the account caps. The alert bookkeeping runs in
--                              its own subtransaction: if it fails, the code
--                              is still allowed.
--   settle_otp_send(...)       marks a pending row sent or failed, with the
--                              provider that answered.
--   purge_otp_send_ledger()    deletes ledger rows older than the retention
--                              (30 days); pg_cron runs it hourly.
--
-- Service role only: RLS on, nothing granted to anon or authenticated.
-- Static SQL; additive; idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS public.otp_send_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  max_codes_per_account integer NOT NULL DEFAULT 10 CHECK (max_codes_per_account > 0),
  max_numbers_per_account integer NOT NULL DEFAULT 3 CHECK (max_numbers_per_account > 0),
  account_window interval NOT NULL DEFAULT interval '24 hours'
    CHECK (account_window > interval '0'),
  country_alert_threshold integer NOT NULL DEFAULT 40 CHECK (country_alert_threshold > 0),
  country_alert_window interval NOT NULL DEFAULT interval '15 minutes'
    CHECK (country_alert_window > interval '0'),
  global_alert_threshold integer NOT NULL DEFAULT 150 CHECK (global_alert_threshold > 0),
  global_alert_window interval NOT NULL DEFAULT interval '1 hour'
    CHECK (global_alert_window > interval '0'),
  alert_cooldown interval NOT NULL DEFAULT interval '1 hour'
    CHECK (alert_cooldown > interval '0'),
  ledger_retention interval NOT NULL DEFAULT interval '30 days'
    CHECK (ledger_retention >= interval '1 day'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.otp_send_settings IS
  '#4569: sign-in code send limits. One row. Refusals: per account per account_window, max_codes_per_account codes and max_numbers_per_account distinct numbers. Alerts only (never refuse): more than country_alert_threshold codes to one country within country_alert_window, or more than global_alert_threshold in total within global_alert_window, each at most once per alert_cooldown. Ledger rows older than ledger_retention are purged hourly. Failed sends never count. Service role only.';

INSERT INTO public.otp_send_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.otp_send_countries (
  country text PRIMARY KEY CHECK (country ~ '^[A-Z]{2}$'),
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.otp_send_countries IS
  '#4569: countries (ISO-2 of the destination number) a sign-in code may be sent to. No row or enabled = false refuses the send before any provider call: the manual kill switch. Separate from sms_country_switches (marketing). Service role only.';

INSERT INTO public.otp_send_countries (country, enabled)
SELECT c, true
  FROM unnest(ARRAY[
    'CA','US','CY','AX','AT','BE','HR','CZ','DK','EE','FO','FI','FR','DE',
    'GI','GR','GG','VA','HU','IS','IE','IM','IT','JE','LV','LI','LT','LU',
    'MT','NL','NO','PL','PT','RO','SM','SK','ES','SJ','SE','CH','GB','NG'
  ]) AS t(c)
ON CONFLICT (country) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.otp_send_alerts (
  scope text PRIMARY KEY CHECK (scope = 'global' OR scope ~ '^country:[A-Z]{2}$'),
  last_alert_at timestamptz NOT NULL
);

COMMENT ON TABLE public.otp_send_alerts IS
  '#4569: when each sign-in code spike alert last fired, so each fires at most once per otp_send_settings.alert_cooldown. Written only by reserve_otp_send. Service role only.';

CREATE TABLE IF NOT EXISTS public.otp_send_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SET NULL, not CASCADE: deleting an account must not erase its sends, or
  -- create-send-delete would hide volume from the spike alerts. The row then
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
CREATE INDEX IF NOT EXISTS otp_send_ledger_created_idx
  ON public.otp_send_ledger (created_at);

COMMENT ON TABLE public.otp_send_ledger IS
  '#4569: one row per sign-in code request that went to a provider (Twilio Verify or Mingla''s own code on Termii), any channel. pending counts toward the limits (fail closed); failed never does. user_id is set NULL when the account is deleted; the row stays for the spike alerts. Personal data: the phone number only. Kept 30 days. Service role only.';

ALTER TABLE public.otp_send_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_send_countries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_send_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_send_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.otp_send_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.otp_send_countries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.otp_send_alerts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.otp_send_ledger FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.otp_send_settings TO service_role;
GRANT ALL ON public.otp_send_countries TO service_role;
GRANT ALL ON public.otp_send_alerts TO service_role;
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
  v_enabled boolean;
  v_codes integer;
  v_numbers integer;
  v_known boolean;
  v_id uuid;
  v_count integer;
  v_alerts text[] := ARRAY[]::text[];
  v_lock_timeout text;
BEGIN
  IF p_user_id IS NULL
     OR p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{1,14}$'
     OR p_channel IS NULL OR p_channel NOT IN ('sms', 'whatsapp', 'call') THEN
    RAISE EXCEPTION 'reserve_otp_send: invalid arguments' USING ERRCODE = '22023';
  END IF;

  -- One person's requests run one at a time, so two cannot both take the
  -- last slot. Nothing here waits on other people's requests.
  PERFORM pg_advisory_xact_lock(hashtextextended('otp_send_user:' || p_user_id::text, 0));

  SELECT * INTO v_settings FROM public.otp_send_settings WHERE id;
  IF NOT FOUND THEN
    -- No limits row: refuse to decide (the caller sends nothing).
    RAISE EXCEPTION 'reserve_otp_send: otp_send_settings row missing' USING ERRCODE = 'P0002';
  END IF;

  IF p_country IS NULL OR p_country !~ '^[A-Z]{2}$' THEN
    RETURN jsonb_build_object('result', 'country_blocked');
  END IF;
  SELECT enabled INTO v_enabled FROM public.otp_send_countries WHERE country = p_country;
  IF v_enabled IS NOT TRUE THEN
    RETURN jsonb_build_object('result', 'country_blocked');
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

  INSERT INTO public.otp_send_ledger (user_id, phone, country, channel)
  VALUES (p_user_id, p_phone, p_country, p_channel)
  RETURNING id INTO v_id;

  -- Spike alerts: ALERT ONLY, never a refusal. Counted codes include this one.
  -- The upsert's WHERE makes the once-per-cooldown decision atomic (a racing
  -- request waits on the row and then sees the new time). Nothing in this
  -- block can fail the send: a lock wait is bounded to 2 seconds, and every
  -- error, including a cancel or statement timeout (query_canceled, which
  -- OTHERS does not cover), rolls back only the alert bookkeeping; the ledger
  -- row and the 'allowed' answer stand.
  v_lock_timeout := current_setting('lock_timeout');
  BEGIN
    PERFORM set_config('lock_timeout', '2s', true);
    SELECT count(*) INTO v_count
      FROM public.otp_send_ledger
     WHERE country = p_country AND outcome <> 'failed'
       AND created_at > now() - v_settings.country_alert_window;
    IF v_count > v_settings.country_alert_threshold THEN
      INSERT INTO public.otp_send_alerts AS a (scope, last_alert_at)
      VALUES ('country:' || p_country, now())
      ON CONFLICT (scope) DO UPDATE SET last_alert_at = EXCLUDED.last_alert_at
        WHERE a.last_alert_at <= now() - v_settings.alert_cooldown;
      IF FOUND THEN v_alerts := v_alerts || 'country'::text; END IF;
    END IF;

    SELECT count(*) INTO v_count
      FROM public.otp_send_ledger
     WHERE outcome <> 'failed'
       AND created_at > now() - v_settings.global_alert_window;
    IF v_count > v_settings.global_alert_threshold THEN
      INSERT INTO public.otp_send_alerts AS a (scope, last_alert_at)
      VALUES ('global', now())
      ON CONFLICT (scope) DO UPDATE SET last_alert_at = EXCLUDED.last_alert_at
        WHERE a.last_alert_at <= now() - v_settings.alert_cooldown;
      IF FOUND THEN v_alerts := v_alerts || 'global'::text; END IF;
    END IF;
  EXCEPTION WHEN OTHERS OR query_canceled THEN
    RAISE WARNING 'reserve_otp_send: spike alert bookkeeping failed (%): send continues', SQLSTATE;
    v_alerts := ARRAY['bookkeeping_failed']::text[];
  END;
  PERFORM set_config('lock_timeout', v_lock_timeout, true);

  RETURN jsonb_build_object('result', 'allowed', 'id', v_id, 'alerts', to_jsonb(v_alerts));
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

CREATE OR REPLACE FUNCTION public.purge_otp_send_ledger() RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_retention interval;
  v_deleted integer;
BEGIN
  SELECT ledger_retention INTO v_retention FROM public.otp_send_settings WHERE id;
  IF v_retention IS NULL THEN RETURN 0; END IF;
  DELETE FROM public.otp_send_ledger WHERE created_at < now() - v_retention;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_otp_send(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_otp_send(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purge_otp_send_ledger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_otp_send(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_otp_send(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.purge_otp_send_ledger() TO service_role;

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN RETURN; END IF;
  -- Jobs are scheduled only from the database pg_cron reads (a copied test database skips them).
  IF current_database() <> COALESCE(current_setting('cron.database_name', true), 'postgres') THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4569_otp_send_ledger_purge') THEN
    PERFORM cron.unschedule('issue_4569_otp_send_ledger_purge');
  END IF;
  PERFORM cron.schedule('issue_4569_otp_send_ledger_purge', '41 * * * *', 'SELECT public.purge_otp_send_ledger()');
END;
$cron$;

-- Register the purge job in the #4943 cron registry (20290309204943), so the
-- registry drift check never reports it as unregistered.
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status)
VALUES ('issue_4569_otp_send_ledger_purge', '41 * * * *', true, 'A', false, '20290309234569_issue_4569_otp_send_caps.sql', 'live')
ON CONFLICT (jobname) DO UPDATE
  SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
      money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;

COMMIT;

-- Footer.
-- Rollout: apply BEFORE the send-otp deploy that calls reserve_otp_send; a
-- send-otp that cannot reserve sends nothing (fail closed).
-- Tuning (no deploy):
--   UPDATE public.otp_send_settings SET max_codes_per_account = 12, updated_at = now();
-- Kill switch for one country (refuses its codes as invalid_number):
--   UPDATE public.otp_send_countries SET enabled = false, updated_at = now() WHERE country = 'XX';
--   (enabling a new country may also need its calling code in supabase/functions/_shared/otpCountry.ts)
-- Down path (documented only, never executed here; revert send-otp first):
--   SELECT cron.unschedule('issue_4569_otp_send_ledger_purge');
--   DELETE FROM public.ops_cron_registry WHERE jobname = 'issue_4569_otp_send_ledger_purge';
--   DROP FUNCTION public.purge_otp_send_ledger();
--   DROP FUNCTION public.settle_otp_send(uuid, text, text);
--   DROP FUNCTION public.reserve_otp_send(uuid, text, text, text);
--   DROP TABLE public.otp_send_ledger;
--   DROP TABLE public.otp_send_alerts;
--   DROP TABLE public.otp_send_countries;
--   DROP TABLE public.otp_send_settings;
