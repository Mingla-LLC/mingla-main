-- Issue #4962 — host campaign email deliverability: the foundation (tables, columns, settings,
-- provider classifier, views, RLS). Additive only. Every rule is a row in
-- public.email_deliverability_settings with a mode that is seeded 'off', so applying this file
-- changes no send: the functions that read these tables arrive in 20290308014962 and keep
-- today's behaviour while every mode is off (I-DELIVERABILITY-OFF-IS-TODAY).
--
-- One owner per truth:
--   email_deliverability_settings      every threshold, floor and mode (no new Supabase secret)
--   email_deliverability_suppressions  deliverability suppression (hard bounce, complaint, repeat soft
--                                      bounce, provider suppressed). Consent stays in marketing_unsubscribes.
--   email_pacing_grants                the pacing ledger (what each pass was allowed to send)
--   brand_email_reputation             each brand's current health state (+ append-only events)
--   brand_email_sending_tier           which Mingla address a brand's promos go from (+ events)
--   email_deliverability_alerts        the outbox marketing-send drains (ops + host emails)
--
-- RLS is enabled on every new table with no client policy; anon and authenticated hold no grant.
-- Hosts and Admin read only through the SECURITY DEFINER RPCs in 20290308014962.

BEGIN;
-- Fail fast (55P03) rather than queue behind a long send or webhook transaction (and queue the
-- app's readers behind this file's locks); the file is idempotent, so re-run it a minute later.
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Settings (one row per key) + append-only audit
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_deliverability_settings (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,63}$'),
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NULL,
  change_reason text NULL CHECK (change_reason IS NULL OR char_length(btrim(change_reason)) >= 10)
);

CREATE TABLE IF NOT EXISTS public.email_deliverability_settings_audit (
  id bigserial PRIMARY KEY,
  key text NOT NULL,
  old_value jsonb NULL,
  new_value jsonb NOT NULL,
  changed_by uuid NULL,
  reason text NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.issue_4962_settings_audit_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.value IS NOT DISTINCT FROM NEW.value THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.email_deliverability_settings_audit(key, old_value, new_value, changed_by, reason)
  VALUES (NEW.key, CASE WHEN TG_OP = 'UPDATE' THEN OLD.value END, NEW.value, NEW.updated_by, NEW.change_reason);
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.issue_4962_settings_audit_trigger() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_4962_settings_audit ON public.email_deliverability_settings;
CREATE TRIGGER issue_4962_settings_audit
AFTER INSERT OR UPDATE ON public.email_deliverability_settings
FOR EACH ROW EXECUTE FUNCTION public.issue_4962_settings_audit_trigger();

-- Seeds. Every mode starts 'off' (I-DELIVERABILITY-OFF-IS-TODAY). ON CONFLICT DO NOTHING so a
-- re-run never overwrites a value staff changed.
INSERT INTO public.email_deliverability_settings(key, value) VALUES
  ('pacing_mode', '"off"'),
  ('engagement_order_mode', '"off"'),
  ('reputation_mode', '"off"'),
  ('suppression_mode', '"off"'),
  ('sending_tiers_mode', '"off"'),
  ('news_domain_mode', '"off"'),
  ('feedback_id_header', 'false'),
  ('sending_tiers_on_at', 'null'),
  ('link_host', '"https://usemingla.com/m"'),
  ('pacing_brand_daily_floor', '500'),
  ('pacing_ramp_factor', '1.5'),
  ('pacing_baseline_days', '{"from": 7, "to": 2}'),
  ('pacing_provider_hourly_floor', '{"apple":120,"gmail":600,"yahoo":300,"microsoft":300,"other":400}'),
  ('pacing_provider_daily_floor', '{"apple":800,"gmail":4000,"yahoo":2000,"microsoft":2000,"other":2500}'),
  ('pacing_domain_daily_floor', '{"campaigns.usemingla.com":2500,"updates.usemingla.com":500,"news.usemingla.com":800}'),
  ('pacing_cold_share', '0.34'),
  ('pacing_backoff', '{"delayed_events_per_hour":5,"factor":0.5,"min_factor":0.25,"recover_after_hours":6,"general_bounce_share":0.02,"general_bounce_min_sends":50}'),
  ('pacing_event_deadline_hours', '2'),
  ('engagement_windows_days', '{"hot_click":90,"hot_order":365,"hot_rsvp":365,"hot_checkin":365,"hot_follow":90,"warm_any_brand":180,"warm_this_brand":730,"warm_new_contact":30}'),
  ('reputation_window_days', '7'),
  ('reputation_thresholds', '{
     "bounce":      {"warn":0.03,  "hold":0.07,  "warn_min_sent":100, "warn_min_events":3, "hold_min_sent":200, "hold_min_events":8},
     "complaint":   {"warn":0.0008,"hold":0.0015,"warn_min_sent":0,   "warn_min_events":1, "hold_min_sent":0,   "hold_min_events":2},
     "unsubscribe": {"warn":0.005, "hold":0.01,  "warn_min_sent":200, "warn_min_events":3, "hold_min_sent":500, "hold_min_events":8},
     "fatigue":     {"warn":0.03,  "hold":0.06,  "warn_min_sent":0,   "warn_min_events":5, "hold_min_sent":0,   "hold_min_events":10},
     "warning_clear_hours": 24}'),
  ('soft_bounce_rule', '{"count":3,"window_days":14,"min_distinct_days":2,"pause_days":30,"subtypes":["MailboxFull","General","Undetermined",null]}'),
  ('sending_tier_rule', '{"min_campaigns":3,"min_days_since_first":21,"min_delivered":300,"lookback_days":30,"max_bounce_rate":0.02,"max_unsub_rate":0.005,"max_complaints":0,"no_warning_days":14,"probation_exit_max_unsub_rate":0.005,"probation_exit_max_bounce_rate":0.02}'),
  ('probation_days', '7'),
  ('evaluator_stale_minutes', '60'),
  ('stuck_paced_hours', '72'),
  ('updates_pool_alert', '{"max_bounce_rate":0.03,"max_unsub_rate":0.005,"min_sent":100}')
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Provider classifier (the single owner; the edge never re-implements it)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mkt_email_provider(p_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $fn$
  WITH d AS (
    SELECT lower(btrim(split_part(COALESCE(p_email, ''), '@', 2))) AS domain
     WHERE position('@' IN COALESCE(p_email, '')) > 0
  )
  SELECT COALESCE((
    SELECT CASE
      WHEN d.domain IN ('icloud.com', 'me.com', 'mac.com') THEN 'apple'
      WHEN d.domain IN ('gmail.com', 'googlemail.com') THEN 'gmail'
      WHEN d.domain IN ('ymail.com', 'rocketmail.com', 'aol.com', 'verizon.net')
        OR d.domain ~ '^(yahoo|aol)(\.[a-z]{2,3})+$'
        OR d.domain ~ '^[a-z0-9-]+\.yahoo(\.[a-z]{2,3})+$'
        THEN 'yahoo'
      WHEN d.domain IN ('msn.com', 'windowslive.com')
        OR d.domain ~ '^(hotmail|outlook|live)(\.[a-z]{2,3})+$'
        THEN 'microsoft'
      ELSE 'other'
    END FROM d), 'other');
$fn$;
REVOKE ALL ON FUNCTION public.mkt_email_provider(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mkt_email_provider(text) TO service_role;

-- The recipient of a provider event (Resend sends `to` as an array; a string is tolerated).
CREATE OR REPLACE FUNCTION public.issue_4962_event_recipient(p_payload jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $fn$
  SELECT NULLIF(lower(btrim(COALESCE(
    CASE WHEN jsonb_typeof(p_payload->'data'->'to') = 'array' THEN p_payload->'data'->'to'->>0 END,
    CASE WHEN jsonb_typeof(p_payload->'data'->'to') = 'string' THEN p_payload->'data'->>'to' END,
    ''))), '');
$fn$;
REVOKE ALL ON FUNCTION public.issue_4962_event_recipient(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4962_event_recipient(jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Deliverability suppressions (bounce / complaint / repeat soft bounce / provider)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_deliverability_suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_normalized text NOT NULL CHECK (email_normalized = lower(btrim(email_normalized)) AND position('@' IN email_normalized) > 1),
  scope text NOT NULL CHECK (scope IN ('global', 'brand')),
  brand_id uuid NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('hard_bounce', 'complaint', 'soft_bounce_repeat', 'provider_suppressed')),
  source_svix_id text NULL REFERENCES public.marketing_email_events(svix_id) ON DELETE SET NULL,
  source_brand_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NULL,
  mode_at_write text NOT NULL CHECK (mode_at_write IN ('shadow', 'on')),
  lifted_at timestamptz NULL,
  lifted_by uuid NULL,
  lift_reason text NULL CHECK (lift_reason IS NULL OR char_length(btrim(lift_reason)) >= 10),
  CONSTRAINT email_deliverability_suppressions_scope_shape CHECK (
    (scope = 'global' AND brand_id IS NULL) OR (scope = 'brand' AND brand_id IS NOT NULL)),
  CONSTRAINT email_deliverability_suppressions_expiry_shape CHECK (
    (reason = 'soft_bounce_repeat') = (expires_at IS NOT NULL)),
  CONSTRAINT email_deliverability_suppressions_lift_shape CHECK (
    (lifted_at IS NULL) = (lift_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS issue_4962_suppressions_one_active
  ON public.email_deliverability_suppressions
     (email_normalized, scope, COALESCE(brand_id, '00000000-0000-0000-0000-000000000000'::uuid), reason)
  WHERE lifted_at IS NULL;
CREATE INDEX IF NOT EXISTS issue_4962_suppressions_by_email
  ON public.email_deliverability_suppressions (email_normalized) WHERE lifted_at IS NULL;

-- ---------------------------------------------------------------------------
-- 4. Pacing ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_pacing_grants (
  id bigserial PRIMARY KEY,
  granted_at timestamptz NOT NULL DEFAULT now(),
  hour_bucket timestamptz NOT NULL,
  day_bucket date NOT NULL,
  campaign_id uuid NULL,
  brand_id uuid NULL,
  source text NOT NULL CHECK (source IN ('host_blast', 'host_unfinished_message', 'checkout_reminder', 'admin_campaign')),
  provider text NOT NULL CHECK (provider IN ('apple', 'gmail', 'yahoo', 'microsoft', 'other')),
  tier text NULL CHECK (tier IN ('hot', 'warm', 'cold')),
  granted integer NOT NULL CHECK (granted >= 0),
  wanted integer NOT NULL CHECK (wanted >= granted),
  mode text NOT NULL CHECK (mode IN ('shadow', 'on')),
  enforced boolean NOT NULL,
  sending_domain text NOT NULL DEFAULT 'campaigns.usemingla.com'
    CHECK (sending_domain IN ('campaigns.usemingla.com', 'updates.usemingla.com', 'news.usemingla.com')),
  shadow_domain text NULL
    CHECK (shadow_domain IS NULL OR shadow_domain IN ('campaigns.usemingla.com', 'updates.usemingla.com', 'news.usemingla.com')),
  CONSTRAINT email_pacing_grants_buckets CHECK (
    hour_bucket = date_trunc('hour', hour_bucket) AND day_bucket = (hour_bucket AT TIME ZONE 'UTC')::date)
);
CREATE INDEX IF NOT EXISTS issue_4962_grants_hour_provider ON public.email_pacing_grants (hour_bucket, provider);
CREATE INDEX IF NOT EXISTS issue_4962_grants_day_provider ON public.email_pacing_grants (day_bucket, provider);
CREATE INDEX IF NOT EXISTS issue_4962_grants_day_brand ON public.email_pacing_grants (day_bucket, brand_id);
CREATE INDEX IF NOT EXISTS issue_4962_grants_day_domain ON public.email_pacing_grants (day_bucket, sending_domain);
CREATE INDEX IF NOT EXISTS issue_4962_grants_campaign ON public.email_pacing_grants (campaign_id) WHERE campaign_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. Provider back-off (written only by the evaluator) + append-only history
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_provider_backoff (
  provider text PRIMARY KEY CHECK (provider IN ('apple', 'gmail', 'yahoo', 'microsoft', 'other')),
  factor numeric NOT NULL DEFAULT 1 CHECK (factor > 0 AND factor <= 1),
  reason text NULL,
  set_at timestamptz NULL,
  recover_at timestamptz NULL
);
INSERT INTO public.email_provider_backoff(provider) VALUES ('apple'), ('gmail'), ('yahoo'), ('microsoft'), ('other')
ON CONFLICT (provider) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.email_provider_backoff_events (
  id bigserial PRIMARY KEY,
  provider text NOT NULL,
  from_factor numeric NOT NULL,
  to_factor numeric NOT NULL,
  reason text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 6. Per-brand reputation (current state) + history + one-campaign exemptions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brand_email_reputation (
  brand_id uuid PRIMARY KEY REFERENCES public.brands(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'warning', 'held')),
  shadow_state text NOT NULL DEFAULT 'ok' CHECK (shadow_state IN ('ok', 'warning', 'held')),
  trigger_metric text NULL CHECK (trigger_metric IN ('bounce', 'complaint', 'unsubscribe', 'fatigue', 'manual')),
  shadow_trigger_metric text NULL CHECK (shadow_trigger_metric IN ('bounce', 'complaint', 'unsubscribe', 'fatigue', 'manual')),
  window_start timestamptz NOT NULL,
  evaluated_at timestamptz NOT NULL,
  sent integer NOT NULL DEFAULT 0,
  sent_fbl integer NOT NULL DEFAULT 0,
  bounced integer NOT NULL DEFAULT 0,
  complained integer NOT NULL DEFAULT 0,
  unsubscribed integer NOT NULL DEFAULT 0,
  recipients integer NOT NULL DEFAULT 0,
  unsubscribers integer NOT NULL DEFAULT 0,
  bounce_rate numeric NOT NULL DEFAULT 0,
  complaint_rate numeric NOT NULL DEFAULT 0,
  unsubscribe_rate numeric NOT NULL DEFAULT 0,
  fatigue_rate numeric NOT NULL DEFAULT 0,
  held_at timestamptz NULL,
  warned_at timestamptz NULL,
  below_warning_since timestamptz NULL,
  last_lifted_at timestamptz NULL,
  host_notified_at timestamptz NULL,
  probation_until timestamptz NULL
);

CREATE TABLE IF NOT EXISTS public.brand_email_reputation_events (
  id bigserial PRIMARY KEY,
  brand_id uuid NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  from_state text NULL,
  to_state text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('shadow', 'warn_only', 'on', 'staff')),
  metric text NULL,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor text NOT NULL,
  reason text NULL,
  CONSTRAINT brand_email_reputation_events_staff_reason CHECK (
    actor = 'evaluator' OR (reason IS NOT NULL AND char_length(btrim(reason)) >= 20))
);
CREATE INDEX IF NOT EXISTS issue_4962_rep_events_brand ON public.brand_email_reputation_events (brand_id, at DESC);

CREATE TABLE IF NOT EXISTS public.campaign_hold_exemptions (
  campaign_id uuid PRIMARY KEY REFERENCES public.marketing_campaigns(id) ON DELETE CASCADE,
  granted_by uuid NOT NULL,
  reason text NOT NULL CHECK (char_length(btrim(reason)) >= 20),
  granted_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 7. Sending tiers (D12): campaigns. (established) / updates. (new, probation)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brand_email_sending_tier (
  brand_id uuid PRIMARY KEY REFERENCES public.brands(id) ON DELETE CASCADE,
  tier text NOT NULL CHECK (tier IN ('campaigns', 'updates')),
  reason text NOT NULL CHECK (reason IN ('grandfathered', 'established', 'new_brand', 'probation', 'probation_extended', 'staff')),
  shadow_tier text NOT NULL CHECK (shadow_tier IN ('campaigns', 'updates')),
  shadow_reason text NOT NULL CHECK (shadow_reason IN ('grandfathered', 'established', 'new_brand', 'probation', 'probation_extended', 'staff')),
  pre_probation_reason text NULL CHECK (pre_probation_reason IS NULL OR pre_probation_reason IN ('grandfathered', 'established', 'new_brand', 'probation_extended', 'staff')),
  since timestamptz NOT NULL DEFAULT now(),
  graduated_at timestamptz NULL,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  staff_set_by uuid NULL,
  staff_reason text NULL CHECK (staff_reason IS NULL OR char_length(btrim(staff_reason)) >= 20),
  CONSTRAINT brand_email_sending_tier_staff_shape CHECK ((reason = 'staff') = (staff_set_by IS NOT NULL AND staff_reason IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.brand_email_sending_tier_events (
  id bigserial PRIMARY KEY,
  brand_id uuid NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  from_tier text NULL,
  to_tier text NOT NULL,
  from_reason text NULL,
  to_reason text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('shadow', 'on', 'staff', 'backfill')),
  actor text NOT NULL,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text NULL
);
CREATE INDEX IF NOT EXISTS issue_4962_tier_events_brand ON public.brand_email_sending_tier_events (brand_id, at DESC);

-- ---------------------------------------------------------------------------
-- 8. Alerts outbox (drained by the marketing-send cron call) + evaluator heartbeat
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_deliverability_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN (
    'brand_warning', 'brand_held', 'brand_lifted', 'evaluator_stale', 'campaign_stuck_paced',
    'pacing_grant_failed', 'identity_read_failed', 'updates_pool_bad', 'tracking_readback_failed',
    'suppression_check_failed')),
  dedupe_key text NOT NULL UNIQUE,
  brand_id uuid NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  campaign_id uuid NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz NULL,
  sent_at timestamptz NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text NULL
);
CREATE INDEX IF NOT EXISTS issue_4962_alerts_unsent ON public.email_deliverability_alerts (created_at) WHERE sent_at IS NULL;

CREATE TABLE IF NOT EXISTS public.email_deliverability_heartbeat (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  evaluated_at timestamptz NOT NULL,
  result jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- ---------------------------------------------------------------------------
-- 9. Columns on existing tables (nullable / defaulted; ignored while modes are off)
-- ---------------------------------------------------------------------------
ALTER TABLE public.marketing_campaigns
  ADD COLUMN IF NOT EXISTS paced_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS held_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS deliverability_skipped integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sending_domain text NULL,
  -- A host stopped a paced or partly sent campaign (biz_campaign_stop_sending_v1): the campaign is
  -- 'cancelled' with failure_reason 'stopped_by_host', and stays so (trigger in 20290308014962).
  ADD COLUMN IF NOT EXISTS stopped_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS stopped_by uuid NULL,
  -- Host "Message all" (#4928) email that waits for pacing or a hold: when the minute cron picks
  -- it up again (mkt_unfinished_resume_claim_v1). NULL = not waiting. Blasts never use it.
  ADD COLUMN IF NOT EXISTS email_resume_at timestamptz NULL,
  -- Message all recipients not sent because the event was about to start (D4). Blasts count
  -- their marketing_messages rows ('failed' / 'paced_past_event') instead.
  ADD COLUMN IF NOT EXISTS event_started_skipped integer NOT NULL DEFAULT 0;
-- marketing_campaigns holds HOST campaigns only (Blasts, Message all). Mingla's own Admin campaigns
-- live in admin_email_campaigns and never write this column, so news.usemingla.com (Admin only, Q3)
-- is deliberately NOT allowed here; the webhook's campaign-mail match (campaigns|updates|news) and
-- the pacing ledger / tracking CHECKs include news. because they also see Admin mail.
ALTER TABLE public.marketing_campaigns DROP CONSTRAINT IF EXISTS marketing_campaigns_sending_domain_allowlist;
ALTER TABLE public.marketing_campaigns ADD CONSTRAINT marketing_campaigns_sending_domain_allowlist
  CHECK (sending_domain IS NULL OR sending_domain IN ('campaigns.usemingla.com', 'updates.usemingla.com'));
ALTER TABLE public.marketing_campaigns DROP CONSTRAINT IF EXISTS marketing_campaigns_deliverability_skipped_nonneg;
ALTER TABLE public.marketing_campaigns ADD CONSTRAINT marketing_campaigns_deliverability_skipped_nonneg
  CHECK (deliverability_skipped >= 0);
ALTER TABLE public.marketing_campaigns DROP CONSTRAINT IF EXISTS marketing_campaigns_event_started_skipped_nonneg;
ALTER TABLE public.marketing_campaigns ADD CONSTRAINT marketing_campaigns_event_started_skipped_nonneg
  CHECK (event_started_skipped >= 0);

-- I-SENDER-DOMAIN-ALLOWLIST (SQL half): only the three Mingla promotional domains, each with a
-- `links.` tracking record, can carry tracking eligibility. An explicit list, never a pattern.
-- Same shape as #2714 otherwise (open eligibility stays optional, as it was).
ALTER TABLE public.marketing_messages DROP CONSTRAINT IF EXISTS marketing_messages_tracking_eligibility_truth;
ALTER TABLE public.marketing_messages ADD CONSTRAINT marketing_messages_tracking_eligibility_truth CHECK (
  (delivery_tracking_eligible_at IS NULL
    AND open_tracking_eligible_at IS NULL
    AND tracking_sender_domain IS NULL)
  OR
  (delivery_tracking_eligible_at IS NOT NULL
    AND tracking_sender_domain IN ('campaigns.usemingla.com', 'updates.usemingla.com', 'news.usemingla.com'))
) NOT VALID;
-- Validated in this transaction (the ADD's lock is held until COMMIT, so the campaign worker and
-- the webhook wait for the scan of marketing_messages; no checkout table is touched).
ALTER TABLE public.marketing_messages VALIDATE CONSTRAINT marketing_messages_tracking_eligibility_truth;

-- ---------------------------------------------------------------------------
-- 10. Indexes the engagement order and the evaluator read (expression indexes on lower(email))
--
-- NOTHING here is built on a checkout table (orders, tickets, event_rsvps). A plain CREATE INDEX
-- holds a SHARE lock that blocks every INSERT/UPDATE on its table for the whole build, and this
-- file runs in one transaction, so CONCURRENTLY is not available (it refuses a transaction block,
-- and the production apply path, a Management API / SQL editor query, sends a file as one
-- multi-statement query, which is itself an implicit transaction). The only reader that would use
-- a lower(email) index on those tables is mkt_email_engagement_v1, called once per paced email
-- pass with the pass's whole candidate list. Measured on a local pg17 replay with 250k orders,
-- 400k tickets and 80k RSVPs (well above production): 2.41 s for 3,800 addresses and 2.26 s for 25
-- without these indexes, 2.33 s and 2.22 s with them, so they buy nothing. The evaluator (every
-- 5 minutes) reads only marketing_messages / marketing_email_events, which keep theirs.
-- The two marketing_messages indexes and the two marketing_email_events ones block only the
-- campaign worker and the webhook (Resend retries on a 5xx) for the build, never a checkout.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS issue_4962_mm_email_lower
  ON public.marketing_messages (lower(btrim(recipient_email))) WHERE channel = 'email' AND recipient_email IS NOT NULL;
CREATE INDEX IF NOT EXISTS issue_4962_mm_email_sent_at
  ON public.marketing_messages (sent_at) WHERE channel = 'email' AND sent_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS issue_4962_events_bounce_recipient
  ON public.marketing_email_events (public.issue_4962_event_recipient(payload), received_at)
  WHERE event_type = 'email.bounced';
CREATE INDEX IF NOT EXISTS issue_4962_events_type_received
  ON public.marketing_email_events (event_type, received_at)
  WHERE event_type IN ('email.delivery_delayed', 'email.bounced', 'email.suppressed', 'suppression.added');

-- ---------------------------------------------------------------------------
-- 11. Views: the one owner of "how much did we send" (per provider / brand / day) and of
--     per-domain daily numbers. Host promos are counted from marketing_messages (what was
--     actually sent); record-only sources (Admin campaigns, checkout reminders) from the ledger.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.email_daily_sent_v1
WITH (security_invoker = true) AS
  SELECT (m.sent_at AT TIME ZONE 'UTC')::date AS day,
         public.mkt_email_provider(m.recipient_email) AS provider,
         c.brand_id,
         COALESCE(m.tracking_sender_domain, 'campaigns.usemingla.com') AS sending_domain,
         count(*)::integer AS n
    FROM public.marketing_messages m
    JOIN public.marketing_campaigns c ON c.id = m.campaign_id
   WHERE m.channel = 'email' AND m.sent_at IS NOT NULL
   GROUP BY 1, 2, 3, 4
  UNION ALL
  SELECT g.day_bucket, g.provider, g.brand_id, g.sending_domain, sum(g.granted)::integer
    FROM public.email_pacing_grants g
   WHERE g.mode = 'on' AND NOT g.enforced
   GROUP BY 1, 2, 3, 4;

CREATE OR REPLACE VIEW public.email_sending_domain_daily_v1
WITH (security_invoker = true) AS
  SELECT (m.sent_at AT TIME ZONE 'UTC')::date AS day,
         m.tracking_sender_domain AS sending_domain,
         count(*)::integer AS sent,
         count(*) FILTER (WHERE m.delivered_at IS NOT NULL)::integer AS delivered,
         count(*) FILTER (WHERE m.status = 'bounced' OR m.bounce_kind IS NOT NULL)::integer AS bounced,
         count(*) FILTER (WHERE m.status = 'complained' OR m.complained_at IS NOT NULL)::integer AS complained,
         count(*) FILTER (WHERE m.status = 'unsubscribed')::integer AS unsubscribed
    FROM public.marketing_messages m
   WHERE m.channel = 'email' AND m.sent_at IS NOT NULL AND m.tracking_sender_domain IS NOT NULL
   GROUP BY 1, 2;

-- ---------------------------------------------------------------------------
-- 12. RLS + grants: no client access to any new table or view.
-- ---------------------------------------------------------------------------
DO $rls$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'email_deliverability_settings', 'email_deliverability_settings_audit',
    'email_deliverability_suppressions', 'email_pacing_grants',
    'email_provider_backoff', 'email_provider_backoff_events',
    'brand_email_reputation', 'brand_email_reputation_events', 'campaign_hold_exemptions',
    'brand_email_sending_tier', 'brand_email_sending_tier_events',
    'email_deliverability_alerts', 'email_deliverability_heartbeat'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END
$rls$;
REVOKE ALL ON SEQUENCE public.email_deliverability_settings_audit_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.email_pacing_grants_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.email_provider_backoff_events_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.brand_email_reputation_events_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.brand_email_sending_tier_events_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.email_daily_sent_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.email_sending_domain_daily_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.email_daily_sent_v1 TO service_role;
GRANT SELECT ON public.email_sending_domain_daily_v1 TO service_role;

COMMIT;
