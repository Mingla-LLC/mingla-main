-- Issue #4962 — host campaign email deliverability: the functions.
--
--   Settings readers      issue_4962_setting / issue_4962_mode / mkt_deliverability_config_v1
--   Suppression           private.issue_4962_email_suppressed (THE one helper every send path and,
--                         after the reach-fix rebase, every audience owner calls; section 13),
--                         mkt_email_deliverable_v1 (the send-time guard), issue_4962_apply_deliverability_signal
--   Engagement order      mkt_email_engagement_v1 (never reads opens: I-EMAIL-NO-OPEN-SIGNAL)
--   Pacing                mkt_pacing_grant_v1 (queue, never refuse), mkt_pacing_record_v1 (record-only)
--   Sending identity      mkt_brand_sending_identity_v1 (D12 two-tier addresses)
--   Evaluator             mkt_reputation_evaluate_v1 (reputation, tiers, back-off, housekeeping, alerts)
--   Re-emits              mkt_claim_campaigns (+ hold), mkt_reconcile_email_event (+ suppressed,
--                         consent table only while suppression is off/shadow),
--                         mkt_ingest_email_event (+ updates./news. regex, suppression signal)
--   Alerts outbox         mkt_deliverability_alerts_claim_v1 / mkt_deliverability_alert_done_v1 /
--                         mkt_deliverability_alert_enqueue_v1
--   Host RPCs             biz_brand_email_health_v1, biz_campaign_send_progress_v1, biz_brand_email_list_health_v1
--   Admin RPCs            admin_* (is_admin_user; reasons enforced; every change audited)
--
-- With every mode 'off' (the seeds) each re-emitted function behaves exactly as main:
-- I-DELIVERABILITY-OFF-IS-TODAY.

BEGIN;
-- Fail fast instead of queueing every campaign read behind a long reader (as the foundation file).
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Settings readers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4962_setting(p_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT s.value FROM public.email_deliverability_settings s WHERE s.key = p_key;
$fn$;

-- A mode setting as text. A missing or non-string value reads 'off' (fail toward today).
CREATE OR REPLACE FUNCTION public.issue_4962_mode(p_key text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT COALESCE((
    SELECT s.value #>> '{}' FROM public.email_deliverability_settings s
     WHERE s.key = p_key AND jsonb_typeof(s.value) = 'string'), 'off');
$fn$;

CREATE OR REPLACE FUNCTION public.mkt_deliverability_config_v1()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT jsonb_build_object(
    'pacing_mode', public.issue_4962_mode('pacing_mode'),
    'engagement_order_mode', public.issue_4962_mode('engagement_order_mode'),
    'reputation_mode', public.issue_4962_mode('reputation_mode'),
    'suppression_mode', public.issue_4962_mode('suppression_mode'),
    'sending_tiers_mode', public.issue_4962_mode('sending_tiers_mode'),
    'news_domain_mode', public.issue_4962_mode('news_domain_mode'),
    'feedback_id_header', COALESCE(public.issue_4962_setting('feedback_id_header') = 'true'::jsonb, false),
    'link_host', COALESCE(public.issue_4962_setting('link_host') #>> '{}', 'https://usemingla.com/m'),
    -- A staff hold is enforced in every mode (an explicit human action); the send path asks the
    -- grant only while one exists, so with no manual hold all-off stays exactly today.
    'manual_hold_active', EXISTS (SELECT 1 FROM public.brand_email_reputation r
                                   WHERE r.state = 'held' AND r.trigger_metric = 'manual'),
    -- Which brands carry that staff hold: the send path enforces it for those brands only, so a
    -- hold on one brand never changes another brand's off/shadow send.
    'manual_hold_brand_ids', COALESCE((SELECT jsonb_agg(r.brand_id ORDER BY r.brand_id)
                                         FROM public.brand_email_reputation r
                                        WHERE r.state = 'held' AND r.trigger_metric = 'manual'), '[]'::jsonb));
$fn$;

-- MINGLA-INVARIANT: I-EMAIL-HOLD-ENFORCED-IS-SHOWN | issue #4962 | a brand's email hold is enforced
-- (claim, grant) exactly when the host is told it is paused: a staff (manual) hold in every mode, an
-- automatic hold only while reputation_mode is 'on' (pg17 suite blocks HM).
CREATE OR REPLACE FUNCTION public.issue_4962_hold_enforced(p_brand_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.brand_email_reputation r
                  WHERE r.brand_id = p_brand_id AND r.state = 'held'
                    AND (r.trigger_metric = 'manual' OR public.issue_4962_mode('reputation_mode') = 'on'));
$fn$;

-- Validates one setting value by key. Unknown keys are refused by the caller.
CREATE OR REPLACE FUNCTION public.issue_4962_setting_valid(p_key text, p_value jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $fn$
DECLARE
  k text;
BEGIN
  IF p_value IS NULL THEN RETURN false; END IF;
  CASE p_key
    WHEN 'pacing_mode', 'engagement_order_mode', 'suppression_mode', 'sending_tiers_mode' THEN
      RETURN jsonb_typeof(p_value) = 'string' AND p_value #>> '{}' IN ('off', 'shadow', 'on');
    WHEN 'reputation_mode' THEN
      RETURN jsonb_typeof(p_value) = 'string' AND p_value #>> '{}' IN ('off', 'shadow', 'warn_only', 'on');
    WHEN 'news_domain_mode' THEN
      RETURN jsonb_typeof(p_value) = 'string' AND p_value #>> '{}' IN ('off', 'on');
    WHEN 'feedback_id_header' THEN
      RETURN jsonb_typeof(p_value) = 'boolean';
    WHEN 'link_host' THEN
      RETURN jsonb_typeof(p_value) = 'string'
         AND p_value #>> '{}' IN ('https://usemingla.com/m', 'https://r.campaigns.usemingla.com/m');
    WHEN 'pacing_brand_daily_floor', 'pacing_event_deadline_hours', 'reputation_window_days',
         'probation_days', 'evaluator_stale_minutes', 'stuck_paced_hours' THEN
      RETURN jsonb_typeof(p_value) = 'number' AND (p_value::text)::numeric >= 1
         AND (p_value::text)::numeric = trunc((p_value::text)::numeric);
    WHEN 'pacing_ramp_factor' THEN
      RETURN jsonb_typeof(p_value) = 'number' AND (p_value::text)::numeric BETWEEN 1 AND 10;
    WHEN 'pacing_cold_share' THEN
      RETURN jsonb_typeof(p_value) = 'number' AND (p_value::text)::numeric > 0 AND (p_value::text)::numeric <= 1;
    WHEN 'pacing_baseline_days' THEN
      RETURN jsonb_typeof(p_value) = 'object'
         AND jsonb_typeof(p_value->'from') = 'number' AND jsonb_typeof(p_value->'to') = 'number'
         AND (p_value->>'from')::int >= (p_value->>'to')::int AND (p_value->>'to')::int >= 0
         AND (p_value->>'from')::int <= 60;
    WHEN 'pacing_provider_hourly_floor', 'pacing_provider_daily_floor' THEN
      IF jsonb_typeof(p_value) <> 'object' THEN RETURN false; END IF;
      FOREACH k IN ARRAY ARRAY['apple', 'gmail', 'yahoo', 'microsoft', 'other'] LOOP
        IF jsonb_typeof(p_value->k) <> 'number' OR (p_value->>k)::numeric < 1 THEN RETURN false; END IF;
      END LOOP;
      RETURN (SELECT count(*) FROM jsonb_object_keys(p_value)) = 5;
    WHEN 'pacing_domain_daily_floor' THEN
      IF jsonb_typeof(p_value) <> 'object' THEN RETURN false; END IF;
      FOREACH k IN ARRAY ARRAY['campaigns.usemingla.com', 'updates.usemingla.com', 'news.usemingla.com'] LOOP
        IF jsonb_typeof(p_value->k) <> 'number' OR (p_value->>k)::numeric < 1 THEN RETURN false; END IF;
      END LOOP;
      RETURN (SELECT count(*) FROM jsonb_object_keys(p_value)) = 3;
    WHEN 'pacing_backoff' THEN
      RETURN jsonb_typeof(p_value) = 'object'
         AND (p_value->>'delayed_events_per_hour')::numeric >= 1
         AND (p_value->>'factor')::numeric > 0 AND (p_value->>'factor')::numeric < 1
         AND (p_value->>'min_factor')::numeric > 0 AND (p_value->>'min_factor')::numeric <= 1
         AND (p_value->>'recover_after_hours')::numeric >= 1
         AND (p_value->>'general_bounce_share')::numeric > 0
         AND (p_value->>'general_bounce_min_sends')::numeric >= 1;
    WHEN 'engagement_windows_days' THEN
      IF jsonb_typeof(p_value) <> 'object' THEN RETURN false; END IF;
      FOREACH k IN ARRAY ARRAY['hot_click', 'hot_order', 'hot_rsvp', 'hot_checkin', 'hot_follow',
                               'warm_any_brand', 'warm_this_brand', 'warm_new_contact'] LOOP
        IF jsonb_typeof(p_value->k) <> 'number' OR (p_value->>k)::numeric < 1 THEN RETURN false; END IF;
      END LOOP;
      RETURN true;
    WHEN 'reputation_thresholds' THEN
      IF jsonb_typeof(p_value) <> 'object' OR jsonb_typeof(p_value->'warning_clear_hours') <> 'number' THEN
        RETURN false;
      END IF;
      FOREACH k IN ARRAY ARRAY['bounce', 'complaint', 'unsubscribe', 'fatigue'] LOOP
        IF jsonb_typeof(p_value->k) <> 'object'
           OR (p_value->k->>'warn')::numeric <= 0
           OR (p_value->k->>'hold')::numeric < (p_value->k->>'warn')::numeric
           OR (p_value->k->>'warn_min_sent')::numeric < 0 OR (p_value->k->>'hold_min_sent')::numeric < 0
           OR (p_value->k->>'warn_min_events')::numeric < 1 OR (p_value->k->>'hold_min_events')::numeric < 1
        THEN RETURN false; END IF;
      END LOOP;
      RETURN true;
    WHEN 'soft_bounce_rule' THEN
      RETURN jsonb_typeof(p_value) = 'object'
         AND (p_value->>'count')::int >= 2 AND (p_value->>'window_days')::int >= 1
         AND (p_value->>'min_distinct_days')::int >= 1 AND (p_value->>'pause_days')::int >= 1
         AND jsonb_typeof(p_value->'subtypes') = 'array';
    WHEN 'sending_tier_rule' THEN
      RETURN jsonb_typeof(p_value) = 'object'
         AND (p_value->>'min_campaigns')::int >= 1 AND (p_value->>'min_days_since_first')::int >= 0
         AND (p_value->>'min_delivered')::int >= 0 AND (p_value->>'lookback_days')::int >= 1
         AND (p_value->>'max_bounce_rate')::numeric > 0 AND (p_value->>'max_unsub_rate')::numeric > 0
         AND (p_value->>'max_complaints')::int >= 0 AND (p_value->>'no_warning_days')::int >= 0
         AND (p_value->>'probation_exit_max_unsub_rate')::numeric > 0
         AND (p_value->>'probation_exit_max_bounce_rate')::numeric > 0;
    WHEN 'updates_pool_alert' THEN
      RETURN jsonb_typeof(p_value) = 'object'
         AND (p_value->>'max_bounce_rate')::numeric > 0 AND (p_value->>'max_unsub_rate')::numeric > 0
         AND (p_value->>'min_sent')::int >= 1;
    ELSE
      RETURN false;
  END CASE;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN
  RETURN false;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 1. Suppression: ONE helper. Enforced (p_would_be = false): true only when suppression_mode is
--    'on' and an active row written or promoted 'on' exists. Would-be (shadow counting): true when
--    the mode is shadow or on and any active row exists. Mode 'off' → always false (today).
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.issue_4962_email_suppressed(
  p_email text, p_brand_id uuid DEFAULT NULL, p_would_be boolean DEFAULT false)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE
    WHEN p_email IS NULL OR btrim(p_email) = '' THEN false
    WHEN public.issue_4962_mode('suppression_mode') = 'on'
      OR (p_would_be AND public.issue_4962_mode('suppression_mode') = 'shadow') THEN EXISTS (
        SELECT 1 FROM public.email_deliverability_suppressions s
         WHERE s.email_normalized = lower(btrim(p_email))
           AND s.lifted_at IS NULL
           AND (s.expires_at IS NULL OR s.expires_at > now())
           AND (s.scope = 'global' OR s.brand_id = p_brand_id)
           AND (s.mode_at_write = 'on' OR p_would_be))
    ELSE false
  END;
$fn$;
REVOKE ALL ON FUNCTION private.issue_4962_email_suppressed(text, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.issue_4962_email_suppressed(text, uuid, boolean) TO service_role;

-- The most serious active deliverability reason for an address (same mode rules as the helper
-- above): hard_bounce, provider_suppressed, soft_bounce_repeat, complaint, or null. Internal only:
-- host-facing readers map 'complaint' to opted out (I-HOST-NEVER-SEES-COMPLAINER).
CREATE OR REPLACE FUNCTION private.issue_4962_email_suppression_reason(
  p_email text, p_brand_id uuid DEFAULT NULL, p_would_be boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_mode text := public.issue_4962_mode('suppression_mode');
BEGIN
  IF p_email IS NULL OR btrim(p_email) = '' OR NOT (v_mode = 'on' OR (p_would_be AND v_mode = 'shadow')) THEN
    RETURN NULL;
  END IF;
  RETURN (
    SELECT s.reason FROM public.email_deliverability_suppressions s
     WHERE s.email_normalized = lower(btrim(p_email))
       AND s.lifted_at IS NULL
       AND (s.expires_at IS NULL OR s.expires_at > now())
       AND (s.scope = 'global' OR s.brand_id = p_brand_id)
       AND (s.mode_at_write = 'on' OR p_would_be)
     ORDER BY array_position(ARRAY['hard_bounce', 'provider_suppressed', 'soft_bounce_repeat', 'complaint'], s.reason)
     LIMIT 1);
END;
$fn$;
REVOKE ALL ON FUNCTION private.issue_4962_email_suppression_reason(text, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.issue_4962_email_suppression_reason(text, uuid, boolean) TO service_role;

-- The send-time guard (one check before every send from a campaign domain). Returns only the
-- blocked addresses (lower-cased): 'undeliverable' (deliverability suppression) or 'opted_out'
-- (consent: marketing_unsubscribes global / brand / the brand's account, channel_suppressions
-- marketing|all). Never says 'complaint'. Mode off → no rows (the edge does not call it then).
CREATE OR REPLACE FUNCTION public.mkt_email_deliverable_v1(p_brand_id uuid, p_emails text[])
RETURNS TABLE(email text, blocked_reason text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_mode text := public.issue_4962_mode('suppression_mode');
  v_account uuid;
BEGIN
  IF v_mode = 'off' OR p_emails IS NULL THEN
    RETURN;
  END IF;
  SELECT b.account_id INTO v_account FROM public.brands b WHERE b.id = p_brand_id;
  RETURN QUERY
  WITH input AS (
    SELECT DISTINCT lower(btrim(x)) AS e FROM unnest(p_emails) AS x
     WHERE x IS NOT NULL AND position('@' IN x) > 1
  )
  SELECT i.e,
         CASE WHEN private.issue_4962_email_suppressed(i.e, p_brand_id, v_mode = 'shadow') THEN 'undeliverable'
              ELSE 'opted_out' END
    FROM input i
   WHERE private.issue_4962_email_suppressed(i.e, p_brand_id, v_mode = 'shadow')
      OR EXISTS (
        SELECT 1 FROM public.marketing_unsubscribes u
         WHERE lower(btrim(u.contact_email)) = i.e
           AND u.channel IN ('email', 'all')
           AND (u.scope = 'global'
             OR (u.scope = 'brand' AND u.brand_id = p_brand_id)
             OR (u.scope = 'account' AND v_account IS NOT NULL AND u.account_id = v_account)))
      OR EXISTS (
        SELECT 1 FROM public.channel_suppressions cs
         WHERE cs.channel = 'email' AND lower(btrim(cs.contact)) = i.e
           AND cs.scope IN ('marketing', 'all')
           AND (cs.brand_id IS NULL OR cs.brand_id = p_brand_id));
END;
$fn$;

-- Writes the deliverability suppression an event calls for (hard bounce, complaint, provider
-- suppressed, repeat soft bounce). For mail From any Mingla promotional domain, matched to a host
-- message or not. Mode off → nothing (today). Idempotent on the active partial unique index.
CREATE OR REPLACE FUNCTION public.issue_4962_apply_deliverability_signal(p_svix_id text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_mode text := public.issue_4962_mode('suppression_mode');
  v_event public.marketing_email_events%ROWTYPE;
  v_email text;
  v_brand uuid;
  v_reason text;
  v_type text;
  v_subtype text;
  v_rule jsonb := COALESCE(public.issue_4962_setting('soft_bounce_rule'),
    '{"count":3,"window_days":14,"min_distinct_days":2,"pause_days":30,"subtypes":["MailboxFull","General","Undetermined",null]}');
  v_counted boolean;
  v_n integer;
  v_days integer;
  v_at timestamptz;
BEGIN
  IF v_mode = 'off' THEN RETURN 'off'; END IF;
  SELECT * INTO v_event FROM public.marketing_email_events WHERE svix_id = p_svix_id;
  IF NOT FOUND OR v_event.event_type NOT IN ('email.bounced', 'email.complained', 'email.suppressed') THEN
    RETURN 'none';
  END IF;
  IF lower(COALESCE(v_event.payload->'data'->>'from', ''))
       !~ '(^|<)[^<>@[:space:]]+@(campaigns|updates|news)[.]usemingla[.]com>?[[:space:]]*$' THEN
    RETURN 'not_campaign_domain';
  END IF;

  SELECT lower(btrim(m.recipient_email)), c.brand_id INTO v_email, v_brand
    FROM public.marketing_messages m JOIN public.marketing_campaigns c ON c.id = m.campaign_id
   WHERE m.id = v_event.message_id;
  v_email := COALESCE(v_email, public.issue_4962_event_recipient(v_event.payload));
  IF v_email IS NULL OR position('@' IN v_email) < 2 THEN RETURN 'no_recipient'; END IF;
  v_at := COALESCE(NULLIF(v_event.payload->>'created_at', '')::timestamptz, v_event.received_at);

  v_type := v_event.payload->'data'->'bounce'->>'type';
  v_subtype := v_event.payload->'data'->'bounce'->>'subType';
  IF v_event.event_type = 'email.complained' THEN
    v_reason := 'complaint';
  ELSIF v_event.event_type = 'email.suppressed' THEN
    v_reason := 'provider_suppressed';
  ELSIF v_type = 'Permanent' THEN
    v_reason := 'hard_bounce';
  ELSE
    -- Transient: only address-level subtypes count (never content problems).
    v_counted := EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_rule->'subtypes') st
       WHERE (jsonb_typeof(st) = 'null' AND v_subtype IS NULL)
          OR (jsonb_typeof(st) = 'string' AND st #>> '{}' = v_subtype));
    IF NOT v_counted THEN RETURN 'soft_not_counted'; END IF;
    SELECT count(*), count(DISTINCT (COALESCE(NULLIF(e.payload->>'created_at', '')::timestamptz, e.received_at) AT TIME ZONE 'UTC')::date)
      INTO v_n, v_days
      FROM public.marketing_email_events e
     WHERE e.event_type = 'email.bounced'
       AND public.issue_4962_event_recipient(e.payload) = v_email
       AND e.received_at >= v_at - make_interval(days => (v_rule->>'window_days')::int) - interval '1 day'
       AND COALESCE(NULLIF(e.payload->>'created_at', '')::timestamptz, e.received_at)
           BETWEEN v_at - make_interval(days => (v_rule->>'window_days')::int) AND v_at
       AND COALESCE(e.payload->'data'->'bounce'->>'type', '') <> 'Permanent'
       AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(v_rule->'subtypes') st
          WHERE (jsonb_typeof(st) = 'null' AND e.payload->'data'->'bounce'->>'subType' IS NULL)
             OR (jsonb_typeof(st) = 'string' AND st #>> '{}' = e.payload->'data'->'bounce'->>'subType'));
    IF v_n < (v_rule->>'count')::int OR v_days < (v_rule->>'min_distinct_days')::int THEN
      RETURN 'soft_counted';
    END IF;
    v_reason := 'soft_bounce_repeat';
  END IF;

  INSERT INTO public.email_deliverability_suppressions AS s
    (email_normalized, scope, brand_id, reason, source_svix_id, source_brand_id, expires_at, mode_at_write)
  VALUES (v_email, 'global', NULL, v_reason, p_svix_id, v_brand,
          CASE WHEN v_reason = 'soft_bounce_repeat'
               THEN now() + make_interval(days => (v_rule->>'pause_days')::int) END,
          CASE WHEN v_mode = 'on' THEN 'on' ELSE 'shadow' END)
  ON CONFLICT (email_normalized, scope, (COALESCE(brand_id, '00000000-0000-0000-0000-000000000000'::uuid)), reason)
    WHERE lifted_at IS NULL
  DO UPDATE SET
    expires_at = CASE WHEN s.reason = 'soft_bounce_repeat'
                      THEN GREATEST(s.expires_at, EXCLUDED.expires_at) ELSE s.expires_at END,
    mode_at_write = CASE WHEN EXCLUDED.mode_at_write = 'on' THEN 'on' ELSE s.mode_at_write END;
  RETURN v_reason;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 2. Engaged-first tiers. I-EMAIL-NO-OPEN-SIGNAL: this function never reads opened_at, open_count
--    or open_tracking_eligible_at (Deno suite marketing-send/issue_4962_deliverability_paths.implementor.test.ts O-1).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mkt_email_engagement_v1(p_brand_id uuid, p_emails text[])
RETURNS TABLE(email text, provider text, tier text, last_signal_at timestamptz, soft_bounced boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  w jsonb := COALESCE(public.issue_4962_setting('engagement_windows_days'), '{}'::jsonb);
  v_click interval := make_interval(days => COALESCE((w->>'hot_click')::int, 90));
  v_order interval := make_interval(days => COALESCE((w->>'hot_order')::int, 365));
  v_rsvp interval := make_interval(days => COALESCE((w->>'hot_rsvp')::int, 365));
  v_checkin interval := make_interval(days => COALESCE((w->>'hot_checkin')::int, 365));
  v_follow interval := make_interval(days => COALESCE((w->>'hot_follow')::int, 90));
  v_any interval := make_interval(days => COALESCE((w->>'warm_any_brand')::int, 180));
  v_this interval := make_interval(days => COALESCE((w->>'warm_this_brand')::int, 730));
  v_new interval := make_interval(days => COALESCE((w->>'warm_new_contact')::int, 30));
  v_soft interval := make_interval(days => COALESCE((public.issue_4962_setting('soft_bounce_rule')->>'window_days')::int, 14));
BEGIN
  IF p_emails IS NULL THEN RETURN; END IF;
  RETURN QUERY
  WITH input AS (
    SELECT DISTINCT lower(btrim(x)) AS e FROM unnest(p_emails) AS x
     WHERE x IS NOT NULL AND position('@' IN x) > 1
  ),
  users AS (
    SELECT u.id, lower(btrim(u.email)) AS e FROM auth.users u
     WHERE lower(btrim(u.email)) IN (SELECT i.e FROM input i)
  ),
  sig AS (
    SELECT lower(btrim(m.recipient_email)) AS e, c.brand_id AS b, 'click'::text AS k, m.last_clicked_at AS at
      FROM public.marketing_messages m JOIN public.marketing_campaigns c ON c.id = m.campaign_id
     WHERE m.channel = 'email' AND m.recipient_email IS NOT NULL AND m.last_clicked_at IS NOT NULL
       AND lower(btrim(m.recipient_email)) IN (SELECT i.e FROM input i)
    UNION ALL
    SELECT lower(btrim(o.buyer_email)), ev.brand_id, 'order', o.created_at
      FROM public.orders o JOIN public.events ev ON ev.id = o.event_id
     WHERE o.buyer_email IS NOT NULL AND o.payment_status = 'paid'
       AND lower(btrim(o.buyer_email)) IN (SELECT i.e FROM input i)
    UNION ALL
    SELECT lower(btrim(t.attendee_email)), ev.brand_id, 'order', t.created_at
      FROM public.tickets t JOIN public.events ev ON ev.id = t.event_id
     WHERE t.attendee_email IS NOT NULL AND t.status IN ('valid', 'used')
       AND lower(btrim(t.attendee_email)) IN (SELECT i.e FROM input i)
    UNION ALL
    SELECT lower(btrim(t.attendee_email)), ev.brand_id, 'checkin', t.used_at
      FROM public.tickets t JOIN public.events ev ON ev.id = t.event_id
     WHERE t.attendee_email IS NOT NULL AND t.used_at IS NOT NULL
       AND lower(btrim(t.attendee_email)) IN (SELECT i.e FROM input i)
    UNION ALL
    SELECT lower(btrim(r.guest_email)), ev.brand_id, 'rsvp', r.created_at
      FROM public.event_rsvps r JOIN public.events ev ON ev.id = r.event_id
     WHERE r.guest_email IS NOT NULL AND r.rsvp_status = 'going'
       AND lower(btrim(r.guest_email)) IN (SELECT i.e FROM input i)
    UNION ALL
    SELECT us.e, ev.brand_id, 'rsvp', r.created_at
      FROM public.event_rsvps r JOIN public.events ev ON ev.id = r.event_id JOIN users us ON us.id = r.user_id
     WHERE r.rsvp_status = 'going'
    UNION ALL
    SELECT lower(btrim(r.guest_email)), ev.brand_id, 'checkin', r.checked_in_at
      FROM public.event_rsvps r JOIN public.events ev ON ev.id = r.event_id
     WHERE r.checked_in_at IS NOT NULL AND r.guest_email IS NOT NULL
       AND lower(btrim(r.guest_email)) IN (SELECT i.e FROM input i)
    UNION ALL
    SELECT us.e, ev.brand_id, 'checkin', r.checked_in_at
      FROM public.event_rsvps r JOIN public.events ev ON ev.id = r.event_id JOIN users us ON us.id = r.user_id
     WHERE r.checked_in_at IS NOT NULL
    UNION ALL
    SELECT us.e, f.brand_id, 'follow', f.created_at
      FROM public.brand_follows f JOIN users us ON us.id = f.user_id
  ),
  per AS (
    SELECT i.e,
      bool_or(s.b = p_brand_id AND (
           (s.k = 'click' AND s.at >= now() - v_click)
        OR (s.k = 'order' AND s.at >= now() - v_order)
        OR (s.k = 'rsvp' AND s.at >= now() - v_rsvp)
        OR (s.k = 'checkin' AND s.at >= now() - v_checkin)
        OR (s.k = 'follow' AND s.at >= now() - v_follow))) AS hot,
      bool_or((s.at >= now() - v_any) OR (s.b = p_brand_id AND s.at >= now() - v_this)) AS warm_signal,
      max(s.at) FILTER (WHERE s.b = p_brand_id) AS last_this,
      max(s.at) AS last_any
      FROM input i LEFT JOIN sig s ON s.e = i.e
     GROUP BY i.e
  ),
  fresh AS (
    SELECT DISTINCT lower(btrim(cm.normalized_value)) AS e
      FROM public.brand_person_contact_methods cm
     WHERE cm.brand_id = p_brand_id AND cm.channel = 'email' AND cm.record_state = 'active'
       AND cm.created_at >= now() - v_new
       AND lower(btrim(cm.normalized_value)) IN (SELECT i.e FROM input i)
  ),
  soft AS (
    SELECT DISTINCT public.issue_4962_event_recipient(ev.payload) AS e
      FROM public.marketing_email_events ev
     WHERE ev.event_type = 'email.bounced'
       AND COALESCE(ev.payload->'data'->'bounce'->>'type', '') <> 'Permanent'
       AND ev.received_at >= now() - v_soft
       AND public.issue_4962_event_recipient(ev.payload) IN (SELECT i.e FROM input i)
  )
  SELECT p.e,
         public.mkt_email_provider(p.e),
         CASE
           WHEN so.e IS NOT NULL THEN 'cold'
           WHEN COALESCE(p.hot, false) THEN 'hot'
           WHEN COALESCE(p.warm_signal, false) OR fr.e IS NOT NULL THEN 'warm'
           ELSE 'cold'
         END,
         COALESCE(p.last_this, p.last_any),
         so.e IS NOT NULL
    FROM per p
    LEFT JOIN fresh fr ON fr.e = p.e
    LEFT JOIN soft so ON so.e = p.e;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Sending identity (D12). off → campaigns. (today); shadow → campaigns. + shadow_domain;
--    on → the tier's domain. A brand with no tier row: campaigns. if it sent a host campaign
--    email before sending_tiers_on_at (or ever, while the mode was never on), else updates.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4962_tier_domain(p_tier text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE p_tier WHEN 'updates' THEN 'updates.usemingla.com' ELSE 'campaigns.usemingla.com' END;
$fn$;

CREATE OR REPLACE FUNCTION public.issue_4962_derived_tier(p_brand_id uuid)
RETURNS TABLE(tier text, reason text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE WHEN sent THEN 'campaigns' ELSE 'updates' END,
         CASE WHEN sent THEN 'grandfathered' ELSE 'new_brand' END
    FROM (
      SELECT EXISTS (
        SELECT 1 FROM public.marketing_messages m JOIN public.marketing_campaigns c ON c.id = m.campaign_id
         WHERE c.brand_id = p_brand_id AND m.channel = 'email' AND m.sent_at IS NOT NULL
           AND m.sent_at < COALESCE(NULLIF(public.issue_4962_setting('sending_tiers_on_at') #>> '{}', '')::timestamptz,
                                    'infinity'::timestamptz)) AS sent
    ) x;
$fn$;

CREATE OR REPLACE FUNCTION public.mkt_brand_sending_identity_v1(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_mode text := public.issue_4962_mode('sending_tiers_mode');
  v_row public.brand_email_sending_tier%ROWTYPE;
  v_tier text;
  v_reason text;
  v_shadow_tier text;
  v_shadow_reason text;
BEGIN
  IF p_brand_id IS NULL THEN
    RAISE EXCEPTION 'brand_required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row FROM public.brand_email_sending_tier WHERE brand_id = p_brand_id;
  IF FOUND THEN
    v_tier := v_row.tier; v_reason := v_row.reason;
    v_shadow_tier := v_row.shadow_tier; v_shadow_reason := v_row.shadow_reason;
  ELSE
    SELECT d.tier, d.reason INTO v_tier, v_reason FROM public.issue_4962_derived_tier(p_brand_id) d;
    v_shadow_tier := v_tier; v_shadow_reason := v_reason;
  END IF;
  IF v_mode = 'on' THEN
    RETURN jsonb_build_object('domain', public.issue_4962_tier_domain(v_tier), 'tier', v_tier,
      'reason', v_reason, 'mode', 'on');
  ELSIF v_mode = 'shadow' THEN
    RETURN jsonb_build_object('domain', 'campaigns.usemingla.com', 'tier', 'campaigns',
      'reason', v_reason, 'mode', 'shadow',
      'shadow_domain', public.issue_4962_tier_domain(v_shadow_tier), 'shadow_tier', v_shadow_tier,
      'shadow_reason', v_shadow_reason);
  END IF;
  RETURN jsonb_build_object('domain', 'campaigns.usemingla.com', 'tier', 'campaigns', 'reason', v_reason, 'mode', 'off');
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 4. Pacing. Allowance = max(floor, ceil(ramp × busiest day between `from` and `to` days ago)).
--    Hourly per provider = max(hourly floor, ceil(daily / 8)) × back-off factor. Brand: daily only
--    (floor 500; probation → floor, cold excluded). Sending domain: daily ramp (updates./news.
--    start cold). Cold may use at most pacing_cold_share of a provider-hour, and only after every
--    hot and warm want in the same call was served. I-PACING-QUEUES-NEVER-REFUSES: nothing here
--    refuses a send; it answers how many may go now and when the rest has room.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4962_ramp_allowance(
  p_floor numeric, p_baseline numeric, p_ramp numeric)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT GREATEST(ceil(COALESCE(p_floor, 0)), ceil(COALESCE(p_ramp, 1.5) * COALESCE(p_baseline, 0)))::integer;
$fn$;

-- Busiest single UTC day of the baseline window for a scope (provider, brand or domain).
CREATE OR REPLACE FUNCTION public.issue_4962_baseline(
  p_scope text, p_value text, p_day date)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_days jsonb := COALESCE(public.issue_4962_setting('pacing_baseline_days'), '{"from":7,"to":2}'::jsonb);
  v_from date := p_day - COALESCE((v_days->>'from')::int, 7);
  v_to date := p_day - COALESCE((v_days->>'to')::int, 2);
  v_max integer;
BEGIN
  SELECT COALESCE(max(n), 0) INTO v_max FROM (
    SELECT d.day, sum(d.n) AS n FROM public.email_daily_sent_v1 d
     WHERE d.day BETWEEN v_from AND v_to
       AND CASE p_scope
             WHEN 'provider' THEN d.provider = p_value
             WHEN 'brand' THEN d.brand_id::text = p_value
             WHEN 'domain' THEN d.sending_domain = p_value
             ELSE false END
     GROUP BY d.day) x;
  RETURN v_max;
END;
$fn$;

-- The first instant of the next UTC hour / day.
CREATE OR REPLACE FUNCTION public.issue_4962_next_hour(p_at timestamptz)
RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $fn$
  SELECT (date_trunc('hour', p_at AT TIME ZONE 'UTC') + interval '1 hour') AT TIME ZONE 'UTC';
$fn$;
CREATE OR REPLACE FUNCTION public.issue_4962_next_day(p_at timestamptz)
RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $fn$
  SELECT (date_trunc('day', p_at AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC';
$fn$;

-- Earliest start of the campaign's embedded events (after the campaign was created), or null.
CREATE OR REPLACE FUNCTION public.issue_4962_campaign_event_start(p_campaign_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT min(d.start_at)
    FROM public.marketing_campaigns c
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(c.channel_payload->'embedded_events') = 'array'
           THEN c.channel_payload->'embedded_events' ELSE '[]'::jsonb END) AS ee(event_id)
    JOIN public.event_dates d ON d.event_id::text = ee.event_id
   WHERE c.id = p_campaign_id AND d.start_at > c.created_at;
$fn$;

CREATE OR REPLACE FUNCTION public.mkt_pacing_grant_v1(
  p_campaign_id uuid,
  p_brand_id uuid,
  p_source text,
  p_wants jsonb,
  p_sending_domain text DEFAULT 'campaigns.usemingla.com',
  p_shadow_domain text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_mode text := public.issue_4962_mode('pacing_mode');
  v_rep_mode text := public.issue_4962_mode('reputation_mode');
  v_now timestamptz := clock_timestamp();
  v_hour timestamptz := date_trunc('hour', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_day date := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  v_held boolean := false;
  v_event_start timestamptz;
  v_deadline timestamptz;
  v_lift_brand boolean := false;
  v_probation_until timestamptz;
  v_ramp numeric := COALESCE((public.issue_4962_setting('pacing_ramp_factor')::text)::numeric, 1.5);
  v_hfloor jsonb := public.issue_4962_setting('pacing_provider_hourly_floor');
  v_dfloor jsonb := public.issue_4962_setting('pacing_provider_daily_floor');
  v_domfloor jsonb := public.issue_4962_setting('pacing_domain_daily_floor');
  v_cold_share numeric := COALESCE((public.issue_4962_setting('pacing_cold_share')::text)::numeric, 0.34);
  v_brand_floor numeric := COALESCE((public.issue_4962_setting('pacing_brand_daily_floor')::text)::numeric, 500);
  v_deadline_hours numeric := COALESCE((public.issue_4962_setting('pacing_event_deadline_hours')::text)::numeric, 2);
  v_row_mode text;
  v_providers text[] := ARRAY['apple', 'gmail', 'yahoo', 'microsoft', 'other'];
  v_p text;
  v_hour_room jsonb := '{}'::jsonb;
  v_day_room jsonb := '{}'::jsonb;
  v_cold_room jsonb := '{}'::jsonb;
  v_hourly integer;
  v_daily integer;
  v_factor numeric;
  v_brand_room integer;
  v_dom_room integer;
  v_want jsonb;
  v_n integer;
  v_g integer;
  v_tier text;
  v_out jsonb := '[]'::jsonb;
  v_short boolean := false;
  v_next timestamptz;
  v_i integer;
  v_wants jsonb := COALESCE(p_wants, '[]'::jsonb);
BEGIN
  IF p_source NOT IN ('host_blast', 'host_unfinished_message') THEN
    RAISE EXCEPTION 'pacing_source_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_sending_domain NOT IN ('campaigns.usemingla.com', 'updates.usemingla.com') THEN
    RAISE EXCEPTION 'pacing_domain_invalid' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_wants) <> 'array' THEN
    RAISE EXCEPTION 'pacing_wants_invalid' USING ERRCODE = '22023';
  END IF;
  FOR v_want IN SELECT x FROM jsonb_array_elements(v_wants) x LOOP
    IF jsonb_typeof(v_want) <> 'object'
       OR NOT (v_want->>'provider' = ANY (v_providers))
       OR (v_want ? 'tier' AND jsonb_typeof(v_want->'tier') <> 'null' AND v_want->>'tier' NOT IN ('hot', 'warm', 'cold'))
       OR jsonb_typeof(v_want->'n') <> 'number' OR (v_want->>'n')::numeric < 0
       OR (v_want->>'n')::numeric <> trunc((v_want->>'n')::numeric) THEN
      RAISE EXCEPTION 'pacing_wants_invalid' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- Hold (D3/D5/D8): host promos only, not for an exempted campaign; an automatic hold only while
  -- reputation is 'on', a staff (manual) hold in every mode (issue_4962_hold_enforced).
  IF p_brand_id IS NOT NULL
     AND public.issue_4962_hold_enforced(p_brand_id)
     AND NOT EXISTS (SELECT 1 FROM public.campaign_hold_exemptions x WHERE x.campaign_id = p_campaign_id) THEN
    v_held := true;
  END IF;
  IF v_held THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('provider', x->>'provider', 'tier', x->'tier', 'n', 0,
             'wanted', (x->>'n')::int, 'next_at', v_now + interval '1 hour')), '[]'::jsonb)
      INTO v_out FROM jsonb_array_elements(v_wants) x;
    RETURN jsonb_build_object('mode', v_mode, 'held', true, 'past_event', false, 'granted', v_out,
      'next_slot_at', v_now + interval '1 hour');
  END IF;

  IF v_mode = 'off' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('provider', x->>'provider', 'tier', x->'tier',
             'n', (x->>'n')::int, 'wanted', (x->>'n')::int)), '[]'::jsonb)
      INTO v_out FROM jsonb_array_elements(v_wants) x;
    RETURN jsonb_build_object('mode', 'off', 'held', false, 'past_event', false, 'granted', v_out);
  END IF;

  -- D4 event deadline: a PACED send stops 2 h before the earliest embedded event; the brand daily
  -- allowance is lifted from 12 h before that deadline (provider hourly allowances still apply).
  IF p_campaign_id IS NOT NULL THEN
    v_event_start := public.issue_4962_campaign_event_start(p_campaign_id);
    IF v_event_start IS NOT NULL THEN
      v_deadline := v_event_start - make_interval(secs => (v_deadline_hours * 3600)::double precision);
      v_lift_brand := v_now >= v_deadline - interval '12 hours';
      -- Only recipients a paced send has not yet reached are cut: a campaign that was never paced
      -- (it fit the room) is sent in full however close the event is.
      IF v_mode = 'on' AND v_now >= v_deadline
         AND EXISTS (SELECT 1 FROM public.marketing_campaigns pc
                      WHERE pc.id = p_campaign_id AND pc.paced_at IS NOT NULL) THEN
        SELECT COALESCE(jsonb_agg(jsonb_build_object('provider', x->>'provider', 'tier', x->'tier', 'n', 0,
                 'wanted', (x->>'n')::int)), '[]'::jsonb)
          INTO v_out FROM jsonb_array_elements(v_wants) x;
        RETURN jsonb_build_object('mode', v_mode, 'held', false, 'past_event', true, 'granted', v_out,
          'deadline_at', v_deadline);
      END IF;
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('email_pacing_v1'));
  v_row_mode := v_mode; -- usage is read from rows of the same mode (shadow simulates on its own)

  SELECT r.probation_until INTO v_probation_until FROM public.brand_email_reputation r
   WHERE r.brand_id = p_brand_id AND r.probation_until > v_now;

  -- Provider rooms.
  FOREACH v_p IN ARRAY v_providers LOOP
    SELECT COALESCE(b.factor, 1) INTO v_factor FROM public.email_provider_backoff b WHERE b.provider = v_p;
    v_factor := COALESCE(v_factor, 1);
    v_daily := public.issue_4962_ramp_allowance((v_dfloor->>v_p)::numeric,
      public.issue_4962_baseline('provider', v_p, v_day), v_ramp);
    v_hourly := GREATEST(1, ceil(GREATEST((v_hfloor->>v_p)::numeric, ceil(v_daily / 8.0)) * v_factor))::integer;
    v_hour_room := v_hour_room || jsonb_build_object(v_p, GREATEST(0, v_hourly - COALESCE((
      SELECT sum(g.granted) FROM public.email_pacing_grants g
       WHERE g.hour_bucket = v_hour AND g.provider = v_p AND g.mode = v_row_mode), 0)));
    v_day_room := v_day_room || jsonb_build_object(v_p, GREATEST(0, v_daily - COALESCE((
      SELECT sum(g.granted) FROM public.email_pacing_grants g
       WHERE g.day_bucket = v_day AND g.provider = v_p AND g.mode = v_row_mode), 0)));
    v_cold_room := v_cold_room || jsonb_build_object(v_p, GREATEST(0, floor(v_cold_share * v_hourly)::integer - COALESCE((
      SELECT sum(g.granted) FROM public.email_pacing_grants g
       WHERE g.hour_bucket = v_hour AND g.provider = v_p AND g.mode = v_row_mode AND g.tier = 'cold'), 0)));
  END LOOP;

  -- Brand room (enforced host sources only; lifted near the event deadline).
  IF v_lift_brand OR p_brand_id IS NULL THEN
    v_brand_room := 2147483647;
  ELSE
    v_brand_room := GREATEST(0,
      CASE WHEN v_probation_until IS NOT NULL THEN ceil(v_brand_floor)::integer
           ELSE public.issue_4962_ramp_allowance(v_brand_floor,
                  public.issue_4962_baseline('brand', p_brand_id::text, v_day), v_ramp) END
      - COALESCE((SELECT sum(g.granted) FROM public.email_pacing_grants g
                   WHERE g.day_bucket = v_day AND g.brand_id = p_brand_id AND g.mode = v_row_mode AND g.enforced), 0));
  END IF;

  -- Sending-domain room (updates. and news. start cold).
  v_dom_room := GREATEST(0, public.issue_4962_ramp_allowance((v_domfloor->>p_sending_domain)::numeric,
      public.issue_4962_baseline('domain', p_sending_domain, v_day), v_ramp)
    - COALESCE((SELECT sum(g.granted) FROM public.email_pacing_grants g
                 WHERE g.day_bucket = v_day AND g.sending_domain = p_sending_domain AND g.mode = v_row_mode), 0));

  -- Serve hot/warm/untiered wants in order, then cold.
  FOR v_i IN 0 .. jsonb_array_length(v_wants) - 1 LOOP
    v_want := v_wants->v_i;
    v_tier := NULLIF(v_want->>'tier', '');
    CONTINUE WHEN v_tier = 'cold';
    v_p := v_want->>'provider';
    v_n := (v_want->>'n')::int;
    v_g := LEAST(v_n, (v_hour_room->>v_p)::int, (v_day_room->>v_p)::int, v_brand_room, v_dom_room);
    v_hour_room := jsonb_set(v_hour_room, ARRAY[v_p], to_jsonb((v_hour_room->>v_p)::int - v_g));
    v_day_room := jsonb_set(v_day_room, ARRAY[v_p], to_jsonb((v_day_room->>v_p)::int - v_g));
    v_brand_room := v_brand_room - v_g;
    v_dom_room := v_dom_room - v_g;
    IF v_g < v_n THEN v_short := true; END IF;
    v_wants := jsonb_set(v_wants, ARRAY[v_i::text], v_want || jsonb_build_object('g', v_g));
  END LOOP;
  FOR v_i IN 0 .. jsonb_array_length(v_wants) - 1 LOOP
    v_want := v_wants->v_i;
    CONTINUE WHEN COALESCE(v_want->>'tier', '') <> 'cold';
    v_p := v_want->>'provider';
    v_n := (v_want->>'n')::int;
    IF v_short OR v_probation_until IS NOT NULL THEN
      v_g := 0;
    ELSE
      v_g := LEAST(v_n, (v_hour_room->>v_p)::int, (v_day_room->>v_p)::int, (v_cold_room->>v_p)::int,
                   v_brand_room, v_dom_room);
    END IF;
    v_hour_room := jsonb_set(v_hour_room, ARRAY[v_p], to_jsonb((v_hour_room->>v_p)::int - v_g));
    v_day_room := jsonb_set(v_day_room, ARRAY[v_p], to_jsonb((v_day_room->>v_p)::int - v_g));
    v_cold_room := jsonb_set(v_cold_room, ARRAY[v_p], to_jsonb((v_cold_room->>v_p)::int - v_g));
    v_brand_room := v_brand_room - v_g;
    v_dom_room := v_dom_room - v_g;
    v_wants := jsonb_set(v_wants, ARRAY[v_i::text], v_want || jsonb_build_object('g', v_g));
  END LOOP;

  -- Ledger + answer.
  FOR v_want IN SELECT x FROM jsonb_array_elements(v_wants) x LOOP
    v_p := v_want->>'provider';
    v_n := (v_want->>'n')::int;
    v_g := (v_want->>'g')::int;
    v_tier := NULLIF(v_want->>'tier', '');
    IF v_n > 0 THEN
      INSERT INTO public.email_pacing_grants(granted_at, hour_bucket, day_bucket, campaign_id, brand_id, source,
        provider, tier, granted, wanted, mode, enforced, sending_domain, shadow_domain)
      VALUES (v_now, v_hour, v_day, p_campaign_id, p_brand_id, p_source, v_p, v_tier, v_g, v_n, v_row_mode, true,
        p_sending_domain, p_shadow_domain);
    END IF;
    v_next := CASE
      WHEN v_g >= v_n THEN NULL
      WHEN v_tier = 'cold' AND v_probation_until IS NOT NULL THEN v_probation_until
      WHEN v_brand_room <= 0 OR v_dom_room <= 0 OR (v_day_room->>v_p)::int <= 0
        THEN public.issue_4962_next_day(v_now)
      ELSE public.issue_4962_next_hour(v_now)
    END;
    v_out := v_out || jsonb_build_object('provider', v_p, 'tier', to_jsonb(v_tier),
      'n', CASE WHEN v_mode = 'on' THEN v_g ELSE v_n END,
      'would_grant', v_g, 'wanted', v_n,
      'next_at', CASE WHEN v_mode = 'on' THEN to_jsonb(v_next) ELSE 'null'::jsonb END);
  END LOOP;
  RETURN jsonb_build_object('mode', v_mode, 'held', false, 'past_event', false, 'granted', v_out,
    'deadline_at', v_deadline, 'brand_lifted', v_lift_brand,
    'probation', v_probation_until IS NOT NULL);
END;
$fn$;

-- The grant for a list of addresses (host "Message all", which has no tiers): groups them by
-- provider (the SQL classifier stays the one owner), asks mkt_pacing_grant_v1, and answers which
-- addresses (lower-cased, in the given order) may go now.
CREATE OR REPLACE FUNCTION public.mkt_pacing_grant_for_emails_v1(
  p_campaign_id uuid, p_brand_id uuid, p_source text, p_emails text[],
  p_sending_domain text DEFAULT 'campaigns.usemingla.com')
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_wants jsonb;
  v_answer jsonb;
  v_left jsonb := '{}'::jsonb;
  v_allowed jsonb := '[]'::jsonb;
  v_e text;
  v_p text;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('provider', x.p, 'tier', NULL, 'n', x.n) ORDER BY x.first_pos), '[]'::jsonb)
    INTO v_wants
    FROM (SELECT public.mkt_email_provider(u.e) AS p, count(*)::int AS n, min(u.ord) AS first_pos
            FROM unnest(COALESCE(p_emails, ARRAY[]::text[])) WITH ORDINALITY AS u(e, ord)
           WHERE u.e IS NOT NULL GROUP BY 1) x;
  v_answer := public.mkt_pacing_grant_v1(p_campaign_id, p_brand_id, p_source, v_wants, p_sending_domain, NULL);
  SELECT COALESCE(jsonb_object_agg(g->>'provider', (g->>'n')::int), '{}'::jsonb) INTO v_left
    FROM jsonb_array_elements(v_answer->'granted') g;
  FOREACH v_e IN ARRAY COALESCE(p_emails, ARRAY[]::text[]) LOOP
    CONTINUE WHEN v_e IS NULL;
    v_p := public.mkt_email_provider(v_e);
    IF COALESCE((v_left->>v_p)::int, 0) > 0 THEN
      v_allowed := v_allowed || to_jsonb(lower(btrim(v_e)));
      v_left := jsonb_set(v_left, ARRAY[v_p], to_jsonb((v_left->>v_p)::int - 1));
    END IF;
  END LOOP;
  RETURN jsonb_build_object('mode', v_answer->'mode', 'held', COALESCE((v_answer->>'held')::boolean, false),
    'past_event', COALESCE((v_answer->>'past_event')::boolean, false), 'allowed', v_allowed,
    -- When the ones not allowed now may try again (the earliest slot the grant named).
    'next_at', COALESCE(v_answer->'next_slot_at',
      (SELECT to_jsonb(min((g->>'next_at')::timestamptz)) FROM jsonb_array_elements(v_answer->'granted') g
        WHERE jsonb_typeof(g->'next_at') = 'string')));
END;
$fn$;

-- Record-only (D3): Admin campaigns and automatic checkout reminders are counted, never paced.
CREATE OR REPLACE FUNCTION public.mkt_pacing_record_v1(
  p_source text, p_brand_id uuid, p_emails text[],
  p_sending_domain text DEFAULT 'campaigns.usemingla.com')
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_mode text := public.issue_4962_mode('pacing_mode');
  v_now timestamptz := clock_timestamp();
  v_rows integer;
BEGIN
  IF p_source NOT IN ('checkout_reminder', 'admin_campaign') THEN
    RAISE EXCEPTION 'pacing_record_source_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_sending_domain NOT IN ('campaigns.usemingla.com', 'updates.usemingla.com', 'news.usemingla.com') THEN
    RAISE EXCEPTION 'pacing_domain_invalid' USING ERRCODE = '22023';
  END IF;
  IF v_mode = 'off' OR p_emails IS NULL OR cardinality(p_emails) = 0 THEN
    RETURN 0;
  END IF;
  INSERT INTO public.email_pacing_grants(granted_at, hour_bucket, day_bucket, brand_id, source, provider,
    granted, wanted, mode, enforced, sending_domain)
  SELECT v_now, date_trunc('hour', v_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', (v_now AT TIME ZONE 'UTC')::date,
         p_brand_id, p_source, public.mkt_email_provider(e), count(*)::int, count(*)::int, v_mode, false,
         p_sending_domain
    FROM unnest(p_emails) e
   WHERE e IS NOT NULL
   GROUP BY public.mkt_email_provider(e);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$fn$;

-- The send path's notes on its campaign: how many recipients the send-time guard skipped
-- (the largest count seen across passes: each pass re-examines the same remaining audience),
-- when pacing first held a recipient back (paced_at, set once), and the sending domain pinned on
-- the first pass (kept for the whole campaign). Returns the pinned domain.
CREATE OR REPLACE FUNCTION public.mkt_campaign_deliverability_note_v1(
  p_campaign_id uuid, p_skipped integer DEFAULT NULL, p_paced boolean DEFAULT false,
  p_sending_domain text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_domain text;
BEGIN
  IF p_sending_domain IS NOT NULL AND p_sending_domain NOT IN ('campaigns.usemingla.com', 'updates.usemingla.com') THEN
    RAISE EXCEPTION 'campaign_sender_domain_not_allowed' USING ERRCODE = '22023';
  END IF;
  UPDATE public.marketing_campaigns
     SET deliverability_skipped = GREATEST(deliverability_skipped, COALESCE(p_skipped, 0)),
         paced_at = CASE WHEN COALESCE(p_paced, false) THEN COALESCE(paced_at, now()) ELSE paced_at END,
         sending_domain = COALESCE(sending_domain, p_sending_domain)
   WHERE id = p_campaign_id
  RETURNING sending_domain INTO v_domain;
  RETURN v_domain;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 5. Claim re-emit (body as 20290201004928). New: a scheduled EMAIL campaign of a brand whose hold
--    is enforced (a staff hold in every mode; an automatic hold while reputation_mode='on') and
--    without an exemption is not claimed; it gets held_at instead (SMS and push are never held:
--    D8). A claimed campaign clears held_at. All off and no staff hold → main.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mkt_claim_campaigns(p_limit integer DEFAULT 10,p_campaign_id uuid DEFAULT NULL)
RETURNS TABLE(id uuid,account_id uuid,brand_id uuid,audience_id uuid,channel text,channel_payload jsonb,name text,scheduled_for timestamptz)
LANGUAGE plpgsql SET search_path=public,pg_temp AS $function$
DECLARE
  -- 10 minutes: ~3x the observed ~196s death point (#2509).
  v_stale interval := interval '10 minutes';
  v_hold_on boolean := public.issue_4962_mode('reputation_mode') = 'on';
  -- A staff (manual) hold is enforced in every mode; automatic holds only while 'on'.
  v_any_hold boolean := v_hold_on OR EXISTS (SELECT 1 FROM public.brand_email_reputation r
                                              WHERE r.state = 'held' AND r.trigger_metric = 'manual');
BEGIN
  IF v_any_hold THEN
    UPDATE public.marketing_campaigns c SET held_at = COALESCE(c.held_at, now())
     WHERE c.status = 'scheduled' AND c.scheduled_for <= now() AND c.channel = 'email'
       AND (p_campaign_id IS NULL OR c.id = p_campaign_id)
       AND public.issue_4962_hold_enforced(c.brand_id)
       AND NOT EXISTS (SELECT 1 FROM public.campaign_hold_exemptions x WHERE x.campaign_id = c.id)
       AND c.held_at IS NULL;
  END IF;
  -- A reclaimed run's in-flight row may already be with the provider, and only some
  -- edge versions know to leave it. Fencing it here makes a repeat impossible from
  -- any edge: at most once per recipient, in the same statement as the claim.
  RETURN QUERY WITH picked AS MATERIALIZED (
    SELECT c.id, c.status AS was FROM public.marketing_campaigns c
    WHERE ((c.status='scheduled' AND c.scheduled_for<=now())
           OR (c.status='sending' AND c.updated_at<now()-v_stale))
      AND (p_campaign_id IS NULL OR c.id=p_campaign_id)
      AND EXISTS(SELECT 1 FROM public.marketing_audiences a WHERE a.id=c.audience_id AND (
        a.query_definition->>'kind' NOT IN('all_brand_people','manual_group','brand_followers','brand_circle_extended','combined_sources','unfinished_checkouts')
        OR EXISTS(SELECT 1 FROM public.marketing_book_send_executions e WHERE e.campaign_id=c.id)))
      AND NOT (v_any_hold AND c.status = 'scheduled' AND c.channel = 'email'
        AND public.issue_4962_hold_enforced(c.brand_id)
        AND NOT EXISTS (SELECT 1 FROM public.campaign_hold_exemptions x WHERE x.campaign_id = c.id))
    ORDER BY c.scheduled_for ASC NULLS LAST LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), fenced AS (
    UPDATE public.marketing_messages m SET status='failed',failure_reason='interrupted_send_unconfirmed'
     WHERE m.campaign_id IN (SELECT p.id FROM picked p WHERE p.was='sending')
       AND m.status='queued' AND m.provider_message_id IS NULL AND m.channel IN('email','sms')
    RETURNING 1
  )
  UPDATE public.marketing_campaigns mc SET status='sending',updated_at=now(),held_at=NULL
    FROM picked p WHERE mc.id=p.id
  RETURNING mc.id,mc.account_id,mc.brand_id,mc.audience_id,mc.channel,mc.channel_payload,mc.name,mc.scheduled_for;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. Reconcile re-emit (body as 20270606002714). New: email.suppressed → message failed
--    ('provider_suppressed'); the consent-table write for complaints / hard bounces happens only
--    while suppression_mode is off or shadow (when 'on', email_deliverability_suppressions owns
--    deliverability truth; historic consent rows stay honoured). delivery_delayed and every other
--    type keep the message status (rank unchanged).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mkt_reconcile_email_event(p_svix_id text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_event public.marketing_email_events%ROWTYPE;
  v_msg public.marketing_messages%ROWTYPE;
  v_rank_current integer;
  v_rank_new integer;
  v_new_status text;
  v_occurred timestamptz;
BEGIN
  SELECT * INTO v_event
    FROM public.marketing_email_events
   WHERE svix_id = p_svix_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF v_event.message_id IS NOT NULL THEN
    RETURN 'duplicate';
  END IF;

  UPDATE public.marketing_email_events
     SET reconcile_attempt_count = reconcile_attempt_count + 1,
         last_reconcile_attempt_at = now()
   WHERE svix_id = p_svix_id;

  SELECT * INTO v_msg
    FROM public.marketing_messages
   WHERE provider_message_id = v_event.provider_message_id
   ORDER BY id
   LIMIT 1
   FOR UPDATE;
  IF NOT FOUND THEN
    IF NOT v_event.is_campaign_event THEN
      RETURN 'unmatched';
    END IF;
    IF v_event.received_at <= now() - interval '5 minutes' THEN
      RETURN 'campaign_unmatched_stale';
    END IF;
    RETURN 'campaign_unmatched';
  END IF;

  v_occurred := COALESCE(
    NULLIF(v_event.payload->>'created_at','')::timestamptz,
    v_event.received_at
  );
  v_rank_current := public.mkt_email_status_rank(v_msg.status);
  v_new_status := CASE v_event.event_type
    WHEN 'email.delivered' THEN 'delivered'
    WHEN 'email.opened' THEN 'opened'
    WHEN 'email.clicked' THEN 'clicked'
    WHEN 'email.bounced' THEN 'bounced'
    WHEN 'email.complained' THEN 'complained'
    WHEN 'email.suppressed' THEN 'failed'
    ELSE v_msg.status
  END;
  v_rank_new := public.mkt_email_status_rank(v_new_status);
  IF v_event.event_type NOT IN ('email.bounced','email.complained','email.suppressed')
     AND v_rank_new <= v_rank_current THEN
    v_new_status := v_msg.status;
  END IF;
  -- A suppressed email was never delivered; it never overwrites a later engagement truth.
  IF v_event.event_type = 'email.suppressed'
     AND v_msg.status IN ('delivered','opened','clicked','unsubscribed','bounced','complained') THEN
    v_new_status := v_msg.status;
  END IF;

  UPDATE public.marketing_messages
     SET status = v_new_status,
         delivered_at = CASE
           WHEN v_event.event_type = 'email.delivered'
             THEN COALESCE(delivered_at, v_occurred) ELSE delivered_at END,
         opened_at = CASE
           WHEN v_event.event_type = 'email.opened'
             THEN COALESCE(opened_at, v_occurred) ELSE opened_at END,
         open_count = CASE
           WHEN v_event.event_type = 'email.opened'
             THEN open_count + 1 ELSE open_count END,
         complained_at = CASE
           WHEN v_event.event_type = 'email.complained'
             THEN COALESCE(complained_at, v_occurred) ELSE complained_at END,
         bounce_kind = CASE
           WHEN v_event.event_type = 'email.bounced'
             THEN COALESCE(bounce_kind, v_event.payload->'data'->'bounce'->>'type')
           ELSE bounce_kind END,
         failure_reason = CASE
           WHEN v_event.event_type = 'email.bounced'
             THEN COALESCE(failure_reason, 'resend_bounce:' ||
               COALESCE(v_event.payload->'data'->'bounce'->>'subType','unknown'))
           WHEN v_event.event_type = 'email.suppressed' AND v_new_status = 'failed'
             THEN 'provider_suppressed'
           ELSE failure_reason END
   WHERE id = v_msg.id;

  IF (v_event.event_type = 'email.complained'
      OR (v_event.event_type = 'email.bounced'
          AND COALESCE(v_event.payload->'data'->'bounce'->>'type','') = 'Permanent'))
     AND public.issue_4962_mode('suppression_mode') IN ('off', 'shadow')
  THEN
    INSERT INTO public.marketing_unsubscribes
      (contact_email, channel, scope, brand_id, reason, unsubscribed_at)
    SELECT v_msg.recipient_email, 'email', 'brand', c.brand_id,
           CASE WHEN v_event.event_type = 'email.complained'
                THEN 'spam_complaint' ELSE 'hard_bounce' END,
           v_occurred
      FROM public.marketing_campaigns c
     WHERE c.id = v_msg.campaign_id
       AND v_msg.recipient_email IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.marketing_unsubscribes u
          WHERE lower(u.contact_email) = lower(v_msg.recipient_email)
            AND u.channel = 'email'
            AND (u.scope = 'global'
              OR (u.scope = 'brand' AND u.brand_id = c.brand_id))
       );
  END IF;

  UPDATE public.marketing_email_events
     SET message_id = v_msg.id,
         reconciled_at = now()
   WHERE svix_id = p_svix_id;
  RETURN v_new_status;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 7. Ingest re-emit (body as 20280705004422). New: mail From updates. and news. is campaign
--    mail too; suppression.* notices are stored only (Admin counts); after reconcile, the
--    deliverability signal (no-op while suppression_mode is off). A failed signal write fails the
--    ingest so Resend retries (ingest is idempotent on svix_id): never a silent drop.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mkt_ingest_email_event(
  p_svix_id text,
  p_event_type text,
  p_provider_message_id text,
  p_payload jsonb
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_from text := lower(COALESCE(p_payload->'data'->>'from',''));
  v_result text;
BEGIN
  INSERT INTO public.marketing_email_events
    (svix_id, event_type, provider_message_id, payload, is_campaign_event)
  VALUES (
    p_svix_id,
    p_event_type,
    p_provider_message_id,
    p_payload,
    p_event_type NOT LIKE 'suppression.%'
      AND v_from ~ '(^|<)[^<>@[:space:]]+@(campaigns|updates|news)[.]usemingla[.]com>?[[:space:]]*$'
  )
  ON CONFLICT (svix_id) DO NOTHING;

  IF p_event_type LIKE 'suppression.%' THEN
    RETURN 'stored';
  END IF;

  v_result := public.mkt_reconcile_email_event(p_svix_id);

  IF v_result IN ('unmatched', 'campaign_unmatched', 'campaign_unmatched_stale') THEN
    BEGIN
      IF public.issue_4419_apply_admin_email_event(p_svix_id) THEN
        v_result := 'admin_delivery';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4419_admin_email_event_link_failed: % (%)', SQLERRM, SQLSTATE;
    END;
    IF v_result <> 'admin_delivery' THEN
      BEGIN
        IF public.issue_4422_apply_transactional_email_event(p_svix_id) <> 'none' THEN
          v_result := 'transactional_delivery';
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'issue_4422_transactional_email_event_failed: % (%)', SQLERRM, SQLSTATE;
      END;
    END IF;
  END IF;

  IF p_event_type IN ('email.bounced', 'email.complained', 'email.suppressed') THEN
    PERFORM public.issue_4962_apply_deliverability_signal(p_svix_id);
  END IF;

  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 8. Reputation metrics, rule state and tier progress (one owner each; Admin reads the same).
-- ---------------------------------------------------------------------------
-- Host promo email only (Blasts + Message all: every marketing_campaigns email row), sent in
-- [p_from, p_to]. Bounce = messages with at least one Permanent or counted Transient bounce event.
-- plpgsql (not sql) so its body is checked when it runs, not when the migration replays.
CREATE OR REPLACE FUNCTION public.issue_4962_brand_metrics(p_brand_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN (
  WITH rule AS (
    SELECT COALESCE(public.issue_4962_setting('soft_bounce_rule')->'subtypes',
                    '["MailboxFull","General","Undetermined",null]'::jsonb) AS subtypes
  ),
  m AS (
    SELECT msg.id, msg.status, msg.complained_at,
           COALESCE(lower(btrim(msg.recipient_email)), 'ref:' || msg.recipient_ref::text, 'id:' || msg.id::text) AS who,
           public.mkt_email_provider(msg.recipient_email) AS provider,
           EXISTS (
             SELECT 1 FROM public.marketing_email_events e, rule
              WHERE e.message_id = msg.id AND e.event_type = 'email.bounced'
                AND (e.payload->'data'->'bounce'->>'type' = 'Permanent'
                  OR EXISTS (SELECT 1 FROM jsonb_array_elements(rule.subtypes) st
                              WHERE (jsonb_typeof(st) = 'null' AND e.payload->'data'->'bounce'->>'subType' IS NULL)
                                 OR (jsonb_typeof(st) = 'string' AND st #>> '{}' = e.payload->'data'->'bounce'->>'subType')))
           ) AS bounced,
           EXISTS (SELECT 1 FROM public.marketing_email_events e
                    WHERE e.message_id = msg.id AND e.event_type = 'email.complained') AS complained_event
      FROM public.marketing_messages msg
      JOIN public.marketing_campaigns c ON c.id = msg.campaign_id
     WHERE c.brand_id = p_brand_id AND msg.channel = 'email'
       AND msg.sent_at IS NOT NULL AND msg.sent_at >= p_from AND msg.sent_at <= p_to
  ),
  agg AS (
    SELECT count(*)::int AS sent,
           count(*) FILTER (WHERE provider IN ('yahoo', 'microsoft'))::int AS sent_fbl,
           count(*) FILTER (WHERE bounced)::int AS bounced,
           count(*) FILTER (WHERE complained_event OR complained_at IS NOT NULL OR status = 'complained')::int AS complained,
           count(*) FILTER (WHERE status = 'unsubscribed')::int AS unsubscribed,
           count(DISTINCT who)::int AS recipients,
           count(DISTINCT who) FILTER (WHERE status = 'unsubscribed')::int AS unsubscribers
      FROM m
  )
  SELECT jsonb_build_object(
    'sent', sent, 'sent_fbl', sent_fbl, 'bounced', bounced, 'complained', complained,
    'unsubscribed', unsubscribed, 'recipients', recipients, 'unsubscribers', unsubscribers,
    'bounce_rate', CASE WHEN sent > 0 THEN round(bounced::numeric / sent, 6) ELSE 0 END,
    'complaint_rate', CASE WHEN complained = 0 THEN 0 ELSE round(complained::numeric / GREATEST(sent_fbl, 1), 6) END,
    'unsubscribe_rate', CASE WHEN sent > 0 THEN round(unsubscribed::numeric / sent, 6) ELSE 0 END,
    'fatigue_rate', CASE WHEN recipients > 0 THEN round(unsubscribers::numeric / recipients, 6) ELSE 0 END)
  FROM agg);
END;
$fn$;

-- The rule's verdict for a metrics object: {state: ok|warning|held, metric}. Worst wins; the
-- evidence floors stop a tiny list from tripping anything.
CREATE OR REPLACE FUNCTION public.issue_4962_rule_state(p_metrics jsonb, p_thresholds jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_metric text;
  v_rate numeric;
  v_events numeric;
  v_base numeric;
  t jsonb;
  v_warn text;
BEGIN
  FOREACH v_metric IN ARRAY ARRAY['bounce', 'complaint', 'unsubscribe', 'fatigue'] LOOP
    t := p_thresholds->v_metric;
    CONTINUE WHEN t IS NULL;
    CASE v_metric
      WHEN 'bounce' THEN
        v_rate := (p_metrics->>'bounce_rate')::numeric; v_events := (p_metrics->>'bounced')::numeric;
        v_base := (p_metrics->>'sent')::numeric;
      WHEN 'complaint' THEN
        v_rate := (p_metrics->>'complaint_rate')::numeric; v_events := (p_metrics->>'complained')::numeric;
        v_base := (p_metrics->>'sent_fbl')::numeric;
      WHEN 'unsubscribe' THEN
        v_rate := (p_metrics->>'unsubscribe_rate')::numeric; v_events := (p_metrics->>'unsubscribed')::numeric;
        v_base := (p_metrics->>'sent')::numeric;
      ELSE
        v_rate := (p_metrics->>'fatigue_rate')::numeric; v_events := (p_metrics->>'unsubscribers')::numeric;
        v_base := (p_metrics->>'recipients')::numeric;
    END CASE;
    IF v_rate >= (t->>'hold')::numeric AND v_events >= (t->>'hold_min_events')::numeric
       AND v_base >= COALESCE((t->>'hold_min_sent')::numeric, 0) THEN
      RETURN jsonb_build_object('state', 'held', 'metric', v_metric);
    END IF;
    IF v_warn IS NULL AND v_rate >= (t->>'warn')::numeric AND v_events >= (t->>'warn_min_events')::numeric
       AND v_base >= COALESCE((t->>'warn_min_sent')::numeric, 0) THEN
      v_warn := v_metric;
    END IF;
  END LOOP;
  IF v_warn IS NOT NULL THEN
    RETURN jsonb_build_object('state', 'warning', 'metric', v_warn);
  END IF;
  RETURN jsonb_build_object('state', 'ok', 'metric', NULL);
END;
$fn$;

-- Graduation progress against the sending_tier_rule bar (§17.2), counting host promo email sent
-- since p_since (all history for a new brand; since the lift for probation_extended).
CREATE OR REPLACE FUNCTION public.issue_4962_tier_progress(
  p_brand_id uuid, p_since timestamptz, p_now timestamptz, p_shadow boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  r jsonb := COALESCE(public.issue_4962_setting('sending_tier_rule'), '{}'::jsonb);
  v_campaigns integer;
  v_first timestamptz;
  v_delivered integer;
  v_recent jsonb;
  v_days numeric;
  v_warning_free boolean;
  v_state text;
BEGIN
  SELECT count(DISTINCT m.campaign_id) FILTER (WHERE m.delivered_at IS NOT NULL),
         min(m.sent_at),
         count(*) FILTER (WHERE m.delivered_at IS NOT NULL)
    INTO v_campaigns, v_first, v_delivered
    FROM public.marketing_messages m JOIN public.marketing_campaigns c ON c.id = m.campaign_id
   WHERE c.brand_id = p_brand_id AND m.channel = 'email' AND m.sent_at IS NOT NULL
     AND m.sent_at >= COALESCE(p_since, '-infinity'::timestamptz) AND m.sent_at <= p_now;
  v_recent := public.issue_4962_brand_metrics(p_brand_id,
    GREATEST(COALESCE(p_since, '-infinity'::timestamptz), p_now - make_interval(days => COALESCE((r->>'lookback_days')::int, 30))),
    p_now);
  v_days := CASE WHEN v_first IS NULL THEN 0 ELSE extract(epoch FROM p_now - v_first) / 86400 END;
  SELECT CASE WHEN p_shadow THEN rep.shadow_state ELSE rep.state END INTO v_state
    FROM public.brand_email_reputation rep WHERE rep.brand_id = p_brand_id;
  v_warning_free := COALESCE(v_state, 'ok') = 'ok' AND NOT EXISTS (
    SELECT 1 FROM public.brand_email_reputation_events ev
     WHERE ev.brand_id = p_brand_id AND ev.to_state IN ('warning', 'held')
       AND ev.at >= p_now - make_interval(days => COALESCE((r->>'no_warning_days')::int, 14))
       AND ((p_shadow AND ev.mode = 'shadow') OR (NOT p_shadow AND ev.mode <> 'shadow')));
  RETURN jsonb_build_object(
    'campaigns', v_campaigns, 'min_campaigns', (r->>'min_campaigns')::int,
    'days_since_first', floor(v_days)::int, 'min_days_since_first', (r->>'min_days_since_first')::int,
    'delivered', v_delivered, 'min_delivered', (r->>'min_delivered')::int,
    'bounce_rate', v_recent->'bounce_rate', 'max_bounce_rate', r->'max_bounce_rate',
    'unsubscribe_rate', v_recent->'unsubscribe_rate', 'max_unsub_rate', r->'max_unsub_rate',
    'complaints', v_recent->'complained', 'max_complaints', (r->>'max_complaints')::int,
    'warning_free', v_warning_free,
    'met', v_campaigns >= (r->>'min_campaigns')::int
       AND v_days >= (r->>'min_days_since_first')::numeric
       AND v_delivered >= (r->>'min_delivered')::int
       AND (v_recent->>'bounce_rate')::numeric < (r->>'max_bounce_rate')::numeric
       AND (v_recent->>'unsubscribe_rate')::numeric < (r->>'max_unsub_rate')::numeric
       AND (v_recent->>'complained')::int <= (r->>'max_complaints')::int
       AND v_warning_free);
END;
$fn$;

-- Alert outbox writer (one row per dedupe key). Used by the evaluator, the admin RPCs and the edge.
CREATE OR REPLACE FUNCTION public.mkt_deliverability_alert_enqueue_v1(
  p_kind text, p_dedupe_key text, p_brand_id uuid DEFAULT NULL, p_campaign_id uuid DEFAULT NULL,
  p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_rows integer;
BEGIN
  INSERT INTO public.email_deliverability_alerts(kind, dedupe_key, brand_id, campaign_id, payload)
  VALUES (p_kind, p_dedupe_key, p_brand_id, p_campaign_id, COALESCE(p_payload, '{}'::jsonb))
  ON CONFLICT (dedupe_key) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 9. The evaluator (pg_cron every 5 minutes, migration 20290308034962). Pure SQL, no edge call.
--    p_now exists for tests and the read-only backtest (BEGIN … ROLLBACK); cron passes nothing.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mkt_reputation_evaluate_v1(p_now timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_now timestamptz := COALESCE(p_now, now());
  v_rep_mode text := public.issue_4962_mode('reputation_mode');
  v_tier_mode text := public.issue_4962_mode('sending_tiers_mode');
  v_pacing_mode text := public.issue_4962_mode('pacing_mode');
  v_window interval := make_interval(days => COALESCE((public.issue_4962_setting('reputation_window_days')::text)::int, 7));
  v_thresholds jsonb := public.issue_4962_setting('reputation_thresholds');
  v_clear interval := make_interval(hours => COALESCE((public.issue_4962_setting('reputation_thresholds')->>'warning_clear_hours')::int, 24));
  v_rule jsonb := COALESCE(public.issue_4962_setting('sending_tier_rule'), '{}'::jsonb);
  v_backoff jsonb := COALESCE(public.issue_4962_setting('pacing_backoff'), '{}'::jsonb);
  v_brand uuid;
  v_rec public.brand_email_reputation%ROWTYPE;
  v_found boolean;
  v_start timestamptz;
  v_metrics jsonb;
  v_verdict jsonb;
  v_target text;
  v_new_state text;
  v_new_shadow text;
  v_below timestamptz;
  v_brands integer := 0;
  v_transitions integer := 0;
  v_tier public.brand_email_sending_tier%ROWTYPE;
  v_cur_tier text;
  v_cur_reason text;
  v_next_tier text;
  v_next_reason text;
  v_prog jsonb;
  v_since_lift jsonb;
  v_shadow boolean;
  v_tier_moves integer := 0;
  v_p text;
  v_delayed integer;
  v_general integer;
  v_sends integer;
  v_factor numeric;
  v_new_factor numeric;
  v_recover timestamptz;
  v_trigger text;
  v_pool jsonb;
  v_pool_rule jsonb := COALESCE(public.issue_4962_setting('updates_pool_alert'), '{}'::jsonb);
  v_camp record;
BEGIN
  -- Off everywhere: return at once (the heartbeat still says the job is alive).
  IF v_rep_mode = 'off' AND v_tier_mode = 'off' AND v_pacing_mode = 'off' THEN
    INSERT INTO public.email_deliverability_heartbeat(id, evaluated_at, result)
    VALUES (1, v_now, jsonb_build_object('skipped', 'all_modes_off'))
    ON CONFLICT (id) DO UPDATE SET evaluated_at = EXCLUDED.evaluated_at, result = EXCLUDED.result;
    RETURN jsonb_build_object('skipped', 'all_modes_off');
  END IF;

  -- (a) Reputation.
  IF v_rep_mode <> 'off' THEN
    FOR v_brand IN
      SELECT DISTINCT c.brand_id FROM public.marketing_messages m
        JOIN public.marketing_campaigns c ON c.id = m.campaign_id
       WHERE m.channel = 'email' AND m.sent_at >= v_now - v_window AND m.sent_at <= v_now AND c.brand_id IS NOT NULL
      UNION
      SELECT r.brand_id FROM public.brand_email_reputation r
       WHERE r.state <> 'ok' OR r.shadow_state <> 'ok'
    LOOP
      v_brands := v_brands + 1;
      SELECT * INTO v_rec FROM public.brand_email_reputation WHERE brand_id = v_brand FOR UPDATE;
      v_found := FOUND;
      v_start := GREATEST(v_now - v_window, COALESCE(CASE WHEN v_found THEN v_rec.last_lifted_at END, '-infinity'::timestamptz));
      v_metrics := public.issue_4962_brand_metrics(v_brand, v_start, v_now);
      v_verdict := public.issue_4962_rule_state(v_metrics, v_thresholds);
      v_new_shadow := v_verdict->>'state';
      v_new_state := CASE WHEN v_found THEN v_rec.state ELSE 'ok' END;
      v_below := CASE WHEN v_found THEN v_rec.below_warning_since END;
      IF v_rep_mode IN ('warn_only', 'on') THEN
        v_target := v_verdict->>'state';
        IF v_rep_mode = 'warn_only' AND v_target = 'held' THEN v_target := 'warning'; END IF;
        IF v_new_state = 'held' THEN
          NULL; -- sticky: only staff lift a hold
        ELSIF v_target = 'held' THEN
          v_new_state := 'held'; v_below := NULL;
        ELSIF v_target = 'warning' THEN
          v_new_state := 'warning'; v_below := NULL;
        ELSIF v_new_state = 'warning' THEN
          IF v_below IS NULL THEN
            v_below := v_now;
          ELSIF v_now - v_below >= v_clear THEN
            v_new_state := 'ok'; v_below := NULL;
          END IF;
        END IF;
      END IF;

      INSERT INTO public.brand_email_reputation AS r (brand_id, state, shadow_state, trigger_metric, shadow_trigger_metric,
        window_start, evaluated_at, sent, sent_fbl, bounced, complained, unsubscribed, recipients, unsubscribers,
        bounce_rate, complaint_rate, unsubscribe_rate, fatigue_rate, held_at, warned_at, below_warning_since)
      VALUES (v_brand, v_new_state, v_new_shadow,
        CASE WHEN v_new_state = 'ok' THEN NULL ELSE v_verdict->>'metric' END,
        v_verdict->>'metric', v_start, v_now,
        (v_metrics->>'sent')::int, (v_metrics->>'sent_fbl')::int, (v_metrics->>'bounced')::int,
        (v_metrics->>'complained')::int, (v_metrics->>'unsubscribed')::int, (v_metrics->>'recipients')::int,
        (v_metrics->>'unsubscribers')::int, (v_metrics->>'bounce_rate')::numeric,
        (v_metrics->>'complaint_rate')::numeric, (v_metrics->>'unsubscribe_rate')::numeric,
        (v_metrics->>'fatigue_rate')::numeric,
        CASE WHEN v_new_state = 'held' THEN v_now END,
        CASE WHEN v_new_state = 'warning' THEN v_now END, v_below)
      ON CONFLICT (brand_id) DO UPDATE SET
        state = EXCLUDED.state,
        shadow_state = EXCLUDED.shadow_state,
        trigger_metric = CASE
          WHEN EXCLUDED.state = 'ok' THEN NULL
          WHEN EXCLUDED.state = r.state THEN COALESCE(r.trigger_metric, EXCLUDED.trigger_metric)
          ELSE COALESCE(EXCLUDED.trigger_metric, r.trigger_metric) END,
        shadow_trigger_metric = EXCLUDED.shadow_trigger_metric,
        window_start = EXCLUDED.window_start, evaluated_at = EXCLUDED.evaluated_at,
        sent = EXCLUDED.sent, sent_fbl = EXCLUDED.sent_fbl, bounced = EXCLUDED.bounced,
        complained = EXCLUDED.complained, unsubscribed = EXCLUDED.unsubscribed,
        recipients = EXCLUDED.recipients, unsubscribers = EXCLUDED.unsubscribers,
        bounce_rate = EXCLUDED.bounce_rate, complaint_rate = EXCLUDED.complaint_rate,
        unsubscribe_rate = EXCLUDED.unsubscribe_rate, fatigue_rate = EXCLUDED.fatigue_rate,
        held_at = CASE WHEN EXCLUDED.state = 'held' THEN COALESCE(r.held_at, EXCLUDED.held_at) ELSE NULL END,
        warned_at = CASE WHEN EXCLUDED.state = 'warning' THEN COALESCE(r.warned_at, EXCLUDED.warned_at)
                         WHEN EXCLUDED.state = 'held' THEN r.warned_at ELSE NULL END,
        below_warning_since = EXCLUDED.below_warning_since;

      IF v_new_shadow IS DISTINCT FROM (CASE WHEN v_found THEN v_rec.shadow_state ELSE 'ok' END) THEN
        INSERT INTO public.brand_email_reputation_events(brand_id, at, from_state, to_state, mode, metric, metrics, actor)
        VALUES (v_brand, v_now, CASE WHEN v_found THEN v_rec.shadow_state ELSE 'ok' END, v_new_shadow, 'shadow',
                v_verdict->>'metric', v_metrics, 'evaluator');
      END IF;
      IF v_new_state IS DISTINCT FROM (CASE WHEN v_found THEN v_rec.state ELSE 'ok' END) THEN
        v_transitions := v_transitions + 1;
        INSERT INTO public.brand_email_reputation_events(brand_id, at, from_state, to_state, mode, metric, metrics, actor)
        VALUES (v_brand, v_now, CASE WHEN v_found THEN v_rec.state ELSE 'ok' END, v_new_state, v_rep_mode,
                v_verdict->>'metric', v_metrics, 'evaluator');
        IF v_new_state = 'held' THEN
          PERFORM public.mkt_deliverability_alert_enqueue_v1('brand_held',
            'brand_held:' || v_brand || ':' || extract(epoch FROM v_now)::bigint, v_brand, NULL,
            jsonb_build_object('metric', v_verdict->>'metric', 'metrics', v_metrics));
        ELSIF v_new_state = 'warning' AND COALESCE((CASE WHEN v_found THEN v_rec.state END), 'ok') = 'ok' THEN
          PERFORM public.mkt_deliverability_alert_enqueue_v1('brand_warning',
            'brand_warning:' || v_brand || ':' || extract(epoch FROM v_now)::bigint, v_brand, NULL,
            jsonb_build_object('metric', v_verdict->>'metric', 'metrics', v_metrics));
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- (b) Sending tiers (D12). Held brands keep their tier while held.
  IF v_tier_mode <> 'off' THEN
    v_shadow := v_tier_mode = 'shadow';
    -- Every brand that has sent host promo email gets a row (grandfathered or new_brand).
    INSERT INTO public.brand_email_sending_tier(brand_id, tier, reason, shadow_tier, shadow_reason, since, evaluated_at)
    SELECT b.brand_id, d.tier, d.reason, d.tier, d.reason, v_now, v_now
      FROM (SELECT DISTINCT c.brand_id FROM public.marketing_campaigns c
             WHERE c.channel = 'email' AND c.brand_id IS NOT NULL
               AND EXISTS (SELECT 1 FROM public.marketing_messages m WHERE m.campaign_id = c.id AND m.sent_at IS NOT NULL)) b
      CROSS JOIN LATERAL public.issue_4962_derived_tier(b.brand_id) d
    ON CONFLICT (brand_id) DO NOTHING;

    FOR v_tier IN SELECT * FROM public.brand_email_sending_tier t
      WHERE (CASE WHEN v_shadow THEN t.shadow_tier ELSE t.tier END) = 'updates'
        AND (CASE WHEN v_shadow THEN t.shadow_reason ELSE t.reason END) <> 'staff'
      FOR UPDATE
    LOOP
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.brand_email_reputation r
                             WHERE r.brand_id = v_tier.brand_id
                               AND (CASE WHEN v_shadow THEN r.shadow_state ELSE r.state END) = 'held');
      v_cur_tier := CASE WHEN v_shadow THEN v_tier.shadow_tier ELSE v_tier.tier END;
      v_cur_reason := CASE WHEN v_shadow THEN v_tier.shadow_reason ELSE v_tier.reason END;
      v_next_tier := v_cur_tier; v_next_reason := v_cur_reason;
      SELECT * INTO v_rec FROM public.brand_email_reputation WHERE brand_id = v_tier.brand_id;
      v_found := FOUND;
      IF v_cur_reason = 'new_brand' THEN
        v_prog := public.issue_4962_tier_progress(v_tier.brand_id, NULL, v_now, v_shadow);
        IF (v_prog->>'met')::boolean THEN v_next_tier := 'campaigns'; v_next_reason := 'established'; END IF;
      ELSIF v_cur_reason = 'probation' THEN
        IF v_found AND v_rec.probation_until IS NOT NULL AND v_now >= v_rec.probation_until THEN
          v_since_lift := public.issue_4962_brand_metrics(v_tier.brand_id,
            COALESCE(v_rec.last_lifted_at, '-infinity'::timestamptz), v_now);
          IF (v_since_lift->>'unsubscribe_rate')::numeric < COALESCE((v_rule->>'probation_exit_max_unsub_rate')::numeric, 0.005)
             AND (v_since_lift->>'bounce_rate')::numeric < COALESCE((v_rule->>'probation_exit_max_bounce_rate')::numeric, 0.02)
             AND (v_since_lift->>'complained')::int = 0
             AND NOT EXISTS (SELECT 1 FROM public.brand_email_reputation_events ev
                              WHERE ev.brand_id = v_tier.brand_id AND ev.to_state IN ('warning', 'held')
                                AND ev.at > COALESCE(v_rec.last_lifted_at, '-infinity'::timestamptz)
                                AND ((v_shadow AND ev.mode = 'shadow') OR (NOT v_shadow AND ev.mode <> 'shadow'))) THEN
            IF v_tier.pre_probation_reason = 'new_brand' THEN
              v_next_tier := 'updates'; v_next_reason := 'new_brand';
            ELSE
              v_next_tier := 'campaigns'; v_next_reason := 'established';
            END IF;
          ELSE
            v_next_tier := 'updates'; v_next_reason := 'probation_extended';
          END IF;
        END IF;
      ELSIF v_cur_reason = 'probation_extended' THEN
        v_prog := public.issue_4962_tier_progress(v_tier.brand_id,
          CASE WHEN v_found THEN v_rec.last_lifted_at END, v_now, v_shadow);
        IF (v_prog->>'met')::boolean THEN v_next_tier := 'campaigns'; v_next_reason := 'established'; END IF;
      END IF;

      IF v_next_tier IS DISTINCT FROM v_cur_tier OR v_next_reason IS DISTINCT FROM v_cur_reason THEN
        v_tier_moves := v_tier_moves + 1;
        IF v_shadow THEN
          UPDATE public.brand_email_sending_tier SET shadow_tier = v_next_tier, shadow_reason = v_next_reason,
                 evaluated_at = v_now WHERE brand_id = v_tier.brand_id;
        ELSE
          UPDATE public.brand_email_sending_tier SET tier = v_next_tier, reason = v_next_reason,
                 shadow_tier = v_next_tier, shadow_reason = v_next_reason, since = v_now,
                 graduated_at = CASE WHEN v_next_tier = 'campaigns' THEN v_now ELSE graduated_at END,
                 pre_probation_reason = CASE WHEN v_next_reason IN ('probation', 'probation_extended')
                                             THEN pre_probation_reason ELSE NULL END,
                 evaluated_at = v_now
           WHERE brand_id = v_tier.brand_id;
        END IF;
        INSERT INTO public.brand_email_sending_tier_events(brand_id, at, from_tier, to_tier, from_reason, to_reason,
          mode, actor, metrics)
        VALUES (v_tier.brand_id, v_now, v_cur_tier, v_next_tier, v_cur_reason, v_next_reason,
                CASE WHEN v_shadow THEN 'shadow' ELSE 'on' END, 'evaluator',
                COALESCE(v_prog, v_since_lift, '{}'::jsonb));
      ELSE
        UPDATE public.brand_email_sending_tier SET evaluated_at = v_now WHERE brand_id = v_tier.brand_id;
      END IF;
      v_prog := NULL; v_since_lift := NULL;
    END LOOP;

    -- The new-brand pool going bad (7-day rates across every brand on updates.).
    SELECT jsonb_build_object('sent', count(*),
             'bounce_rate', CASE WHEN count(*) > 0 THEN round(count(*) FILTER (WHERE m.bounce_kind IS NOT NULL)::numeric / count(*), 6) ELSE 0 END,
             'unsub_rate', CASE WHEN count(*) > 0 THEN round(count(*) FILTER (WHERE m.status = 'unsubscribed')::numeric / count(*), 6) ELSE 0 END)
      INTO v_pool
      FROM public.marketing_messages m
     WHERE m.channel = 'email' AND m.tracking_sender_domain = 'updates.usemingla.com'
       AND m.sent_at >= v_now - interval '7 days' AND m.sent_at <= v_now;
    IF (v_pool->>'sent')::int >= COALESCE((v_pool_rule->>'min_sent')::int, 100)
       AND ((v_pool->>'bounce_rate')::numeric > COALESCE((v_pool_rule->>'max_bounce_rate')::numeric, 0.03)
         OR (v_pool->>'unsub_rate')::numeric > COALESCE((v_pool_rule->>'max_unsub_rate')::numeric, 0.005)) THEN
      PERFORM public.mkt_deliverability_alert_enqueue_v1('updates_pool_bad',
        'updates_pool_bad:' || (v_now AT TIME ZONE 'UTC')::date, NULL, NULL, v_pool);
    END IF;
  END IF;

  -- (c) Provider back-off (§4.5), only when pacing is shadow or on.
  IF v_pacing_mode <> 'off' THEN
    FOREACH v_p IN ARRAY ARRAY['apple', 'gmail', 'yahoo', 'microsoft', 'other'] LOOP
      SELECT count(*) INTO v_delayed FROM public.marketing_email_events e
       WHERE e.event_type = 'email.delivery_delayed' AND e.received_at >= v_now - interval '1 hour'
         AND e.received_at <= v_now
         AND lower(COALESCE(e.payload->'data'->>'from', '')) ~ '@(campaigns|updates)[.]usemingla[.]com>?[[:space:]]*$'
         AND public.mkt_email_provider(public.issue_4962_event_recipient(e.payload)) = v_p;
      SELECT count(*) INTO v_general FROM public.marketing_email_events e
       WHERE e.event_type = 'email.bounced' AND e.received_at >= v_now - interval '1 hour' AND e.received_at <= v_now
         AND e.payload->'data'->'bounce'->>'type' = 'Transient'
         AND e.payload->'data'->'bounce'->>'subType' = 'General'
         AND lower(COALESCE(e.payload->'data'->>'from', '')) ~ '@(campaigns|updates)[.]usemingla[.]com>?[[:space:]]*$'
         AND public.mkt_email_provider(public.issue_4962_event_recipient(e.payload)) = v_p;
      SELECT count(*) INTO v_sends FROM public.marketing_messages m
       WHERE m.channel = 'email' AND m.sent_at >= v_now - interval '1 hour' AND m.sent_at <= v_now
         AND public.mkt_email_provider(m.recipient_email) = v_p;
      SELECT b.factor, b.recover_at INTO v_factor, v_recover FROM public.email_provider_backoff b WHERE b.provider = v_p;
      v_trigger := NULL;
      IF v_delayed >= COALESCE((v_backoff->>'delayed_events_per_hour')::int, 5) THEN
        v_trigger := format('delivery_delayed:%s/h', v_delayed);
      ELSIF v_sends >= COALESCE((v_backoff->>'general_bounce_min_sends')::int, 50)
            AND v_general::numeric / v_sends > COALESCE((v_backoff->>'general_bounce_share')::numeric, 0.02) THEN
        v_trigger := format('transient_general:%s/%s', v_general, v_sends);
      END IF;
      IF v_trigger IS NOT NULL THEN
        v_new_factor := GREATEST(COALESCE((v_backoff->>'min_factor')::numeric, 0.25),
                                 v_factor * COALESCE((v_backoff->>'factor')::numeric, 0.5));
        UPDATE public.email_provider_backoff SET factor = v_new_factor, reason = v_trigger, set_at = v_now,
               recover_at = v_now + make_interval(hours => COALESCE((v_backoff->>'recover_after_hours')::int, 6))
         WHERE provider = v_p;
        IF v_new_factor <> v_factor THEN
          INSERT INTO public.email_provider_backoff_events(provider, from_factor, to_factor, reason, at)
          VALUES (v_p, v_factor, v_new_factor, v_trigger, v_now);
        END IF;
      ELSIF v_factor < 1 AND v_recover IS NOT NULL AND v_now >= v_recover THEN
        v_new_factor := LEAST(1, v_factor * 2);
        UPDATE public.email_provider_backoff SET factor = v_new_factor,
               reason = CASE WHEN v_new_factor < 1 THEN 'recovering' END, set_at = v_now,
               recover_at = CASE WHEN v_new_factor < 1
                 THEN v_now + make_interval(hours => COALESCE((v_backoff->>'recover_after_hours')::int, 6)) END
         WHERE provider = v_p;
        INSERT INTO public.email_provider_backoff_events(provider, from_factor, to_factor, reason, at)
        VALUES (v_p, v_factor, v_new_factor, 'recovered', v_now);
      END IF;
    END LOOP;

    -- Stuck paced campaigns (> stuck_paced_hours with waiting rows) → ops alert, once a day each.
    FOR v_camp IN
      SELECT c.id, c.brand_id FROM public.marketing_campaigns c
       WHERE c.paced_at IS NOT NULL
         AND c.paced_at < v_now - make_interval(hours => COALESCE((public.issue_4962_setting('stuck_paced_hours')::text)::int, 72))
         AND c.status IN ('scheduled', 'sending')
         AND EXISTS (SELECT 1 FROM public.marketing_messages m WHERE m.campaign_id = c.id AND m.status = 'deferred')
    LOOP
      PERFORM public.mkt_deliverability_alert_enqueue_v1('campaign_stuck_paced',
        'campaign_stuck_paced:' || v_camp.id || ':' || (v_now AT TIME ZONE 'UTC')::date, v_camp.brand_id, v_camp.id, '{}'::jsonb);
    END LOOP;
  END IF;

  -- (d) Housekeeping: the ledger keeps 120 days. Soft-bounce pauses expire by expires_at.
  DELETE FROM public.email_pacing_grants WHERE granted_at < v_now - interval '120 days';

  INSERT INTO public.email_deliverability_heartbeat(id, evaluated_at, result)
  VALUES (1, v_now, jsonb_build_object('brands', v_brands, 'transitions', v_transitions, 'tier_moves', v_tier_moves))
  ON CONFLICT (id) DO UPDATE SET evaluated_at = EXCLUDED.evaluated_at, result = EXCLUDED.result;
  RETURN jsonb_build_object('brands', v_brands, 'transitions', v_transitions, 'tier_moves', v_tier_moves);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 10. Alerts outbox drain (marketing-send, service role, on each cron call).
--     Claims up to p_limit unsent alerts (FOR UPDATE SKIP LOCKED, re-claimable after 10 min) and
--     first enqueues an 'evaluator_stale' alert when the heartbeat is stale while any mode is on.
--     Host recipients (brand owner + brand admins) only for hold / lift emails (D9).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mkt_deliverability_alerts_claim_v1(p_limit integer DEFAULT 5)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_hb timestamptz;
  v_out jsonb;
BEGIN
  IF public.issue_4962_mode('reputation_mode') <> 'off'
     OR public.issue_4962_mode('sending_tiers_mode') <> 'off'
     OR public.issue_4962_mode('pacing_mode') <> 'off' THEN
    SELECT h.evaluated_at INTO v_hb FROM public.email_deliverability_heartbeat h WHERE h.id = 1;
    IF v_hb IS NULL OR v_hb < now() - make_interval(mins => COALESCE((public.issue_4962_setting('evaluator_stale_minutes')::text)::int, 60)) THEN
      PERFORM public.mkt_deliverability_alert_enqueue_v1('evaluator_stale',
        'evaluator_stale:' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24'), NULL, NULL,
        jsonb_build_object('last_run', v_hb));
    END IF;
  END IF;

  WITH picked AS (
    SELECT a.id FROM public.email_deliverability_alerts a
     WHERE a.sent_at IS NULL AND a.attempts < 20
       AND (a.claimed_at IS NULL OR a.claimed_at < now() - interval '10 minutes')
     ORDER BY a.created_at
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 5), 20))
     FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.email_deliverability_alerts a SET claimed_at = now()
      FROM picked p WHERE a.id = p.id
    RETURNING a.*
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', u.id, 'kind', u.kind, 'brand_id', u.brand_id, 'campaign_id', u.campaign_id, 'payload', u.payload,
    'created_at', u.created_at, 'brand_name', b.name,
    'host_recipients', CASE WHEN u.kind IN ('brand_held', 'brand_lifted') THEN COALESCE((
      SELECT jsonb_agg(DISTINCT lower(btrim(au.email)))
        FROM auth.users au
       WHERE au.email IS NOT NULL AND (
             au.id = b.account_id
          OR au.id IN (SELECT tm.user_id FROM public.brand_team_members tm
                        WHERE tm.brand_id = u.brand_id AND tm.removed_at IS NULL AND tm.accepted_at IS NOT NULL
                          AND public.biz_role_rank(tm.role) >= public.biz_role_rank('brand_admin')))),
      '[]'::jsonb) ELSE '[]'::jsonb END) ORDER BY u.created_at), '[]'::jsonb)
    INTO v_out
    FROM upd u LEFT JOIN public.brands b ON b.id = u.brand_id;
  RETURN v_out;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.mkt_deliverability_alert_done_v1(p_id uuid, p_ok boolean, p_error text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  UPDATE public.email_deliverability_alerts
     SET sent_at = CASE WHEN p_ok THEN now() ELSE sent_at END,
         attempts = attempts + 1,
         claimed_at = CASE WHEN p_ok THEN claimed_at ELSE NULL END,
         last_error = CASE WHEN p_ok THEN NULL ELSE left(COALESCE(p_error, 'send_failed'), 200) END,
         payload = CASE WHEN p_ok AND kind IN ('brand_held', 'brand_lifted')
                        THEN payload || jsonb_build_object('host_notified', true) ELSE payload END
   WHERE id = p_id;
  IF p_ok THEN
    UPDATE public.brand_email_reputation r SET host_notified_at = now()
      FROM public.email_deliverability_alerts a
     WHERE a.id = p_id AND a.kind IN ('brand_held', 'brand_lifted') AND r.brand_id = a.brand_id;
  END IF;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 11. Host RPCs (authenticated). Counts and states only: never a person, never a complaint flag
--     (I-HOST-NEVER-SEES-COMPLAINER), never a tier, never another brand's numbers.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.biz_brand_email_health_v1(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_rec public.brand_email_reputation%ROWTYPE;
  v_mode text := public.issue_4962_mode('reputation_mode');
  v_state text := 'ok';
  v_metric text;
BEGIN
  IF v_uid IS NULL OR p_brand_id IS NULL OR NOT COALESCE(public.biz_is_brand_member_for_read(p_brand_id, v_uid), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_rec FROM public.brand_email_reputation WHERE brand_id = p_brand_id;
  -- The host is told exactly what is enforced (I-EMAIL-HOLD-ENFORCED-IS-SHOWN): a staff hold in
  -- every mode; an automatic hold or warning only while reputation is 'warn_only' / 'on'. An
  -- automatic hold left over after the mode went back to shadow/off is not enforced, so not shown.
  IF FOUND AND public.issue_4962_hold_enforced(p_brand_id) THEN
    v_state := 'held';
    v_metric := v_rec.trigger_metric;
  ELSIF FOUND AND v_mode IN ('warn_only', 'on') AND v_rec.state <> 'held' THEN
    v_state := v_rec.state;
    v_metric := v_rec.trigger_metric;
  END IF;
  RETURN jsonb_build_object(
    'state', v_state,
    -- The banner variant (bounce | complaint | unsubscribe | fatigue | manual); a kind, never a person.
    'metric', CASE WHEN v_state = 'ok' THEN NULL ELSE v_metric END,
    'held_since', CASE WHEN v_state = 'held' THEN v_rec.held_at END,
    'waiting_campaigns', CASE WHEN v_state = 'held' THEN (
      SELECT count(*) FROM public.marketing_campaigns c
       WHERE c.brand_id = p_brand_id AND c.channel = 'email' AND c.status = 'scheduled'
         AND (c.held_at IS NOT NULL OR c.scheduled_for <= now())) ELSE 0 END);
END;
$fn$;

-- One owner of "when do N more of this brand's emails finish under its daily allowance": the
-- room left today, then whole days at the allowance (probation: the floor; otherwise the ramp over
-- the brand's baseline), each day's share leaving within about 8 hours of the UTC day starting.
-- eta is null when N fits in today's room. The composer estimate and the campaign progress both
-- read it, so the two finish dates always agree. Service role only (callers check membership).
CREATE OR REPLACE FUNCTION public.issue_4962_brand_pacing_finish(p_brand_id uuid, p_count integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_daily integer;
  v_used integer;
  v_room integer;
  v_days integer;
  v_probation boolean;
BEGIN
  v_probation := EXISTS (SELECT 1 FROM public.brand_email_reputation r WHERE r.brand_id = p_brand_id AND r.probation_until > now());
  v_daily := CASE WHEN v_probation
    THEN ceil(COALESCE((public.issue_4962_setting('pacing_brand_daily_floor')::text)::numeric, 500))::integer
    ELSE public.issue_4962_ramp_allowance(COALESCE((public.issue_4962_setting('pacing_brand_daily_floor')::text)::numeric, 500),
           public.issue_4962_baseline('brand', p_brand_id::text, v_day),
           COALESCE((public.issue_4962_setting('pacing_ramp_factor')::text)::numeric, 1.5)) END;
  SELECT COALESCE(sum(g.granted), 0) INTO v_used FROM public.email_pacing_grants g
   WHERE g.day_bucket = v_day AND g.brand_id = p_brand_id AND g.mode = 'on' AND g.enforced;
  v_room := GREATEST(0, v_daily - v_used);
  IF COALESCE(p_count, 0) <= v_room THEN
    RETURN jsonb_build_object('daily', v_daily, 'room', v_room, 'eta', NULL);
  END IF;
  v_days := ceil((p_count - v_room)::numeric / GREATEST(v_daily, 1))::integer;
  RETURN jsonb_build_object('daily', v_daily, 'room', v_room,
    'eta', public.issue_4962_next_day(now()) + make_interval(days => v_days - 1, hours => 8));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.biz_campaign_send_progress_v1(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_c public.marketing_campaigns%ROWTYPE;
  v_sent integer;
  v_paced integer;
  v_held integer;
  v_past integer;
  v_stopped integer;
  v_other_waiting integer;
  v_total integer;
  v_eta timestamptz;
  v_allowance_eta timestamptz;
  v_rate numeric;
BEGIN
  SELECT * INTO v_c FROM public.marketing_campaigns WHERE id = p_campaign_id;
  IF v_uid IS NULL OR NOT FOUND OR NOT COALESCE(public.biz_is_brand_member_for_read(v_c.brand_id, v_uid), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) FILTER (WHERE m.status IN ('sent', 'delivered', 'opened', 'clicked', 'unsubscribed', 'bounced', 'complained')),
         count(*) FILTER (WHERE m.status = 'deferred' AND m.failure_reason = 'paced'),
         count(*) FILTER (WHERE m.status = 'deferred' AND m.failure_reason = 'held'),
         count(*) FILTER (WHERE m.status = 'failed' AND m.failure_reason = 'paced_past_event'),
         count(*) FILTER (WHERE m.status = 'failed' AND m.failure_reason = 'stopped_by_host'),
         count(*) FILTER (WHERE m.status IN ('deferred', 'queued') AND COALESCE(m.failure_reason, '') NOT IN ('paced', 'held'))
    INTO v_sent, v_paced, v_held, v_past, v_stopped, v_other_waiting
    FROM public.marketing_messages m
   WHERE m.campaign_id = p_campaign_id AND m.channel = 'email';
  v_total := v_sent + v_paced + v_held + v_past + COALESCE(v_c.event_started_skipped, 0) + v_stopped + v_other_waiting;
  -- ETA (approximate, labelled "about"): the remaining paced rows at this campaign's observed
  -- send rate since it was first paced, never earlier than the next paced slot, and never earlier
  -- than the brand's daily allowance lets them go (issue_4962_brand_pacing_finish, the same owner
  -- as the composer's estimate: 228 waiting on an allowance of 100 a day finish in days, not hours).
  IF v_paced > 0 THEN
    SELECT min(m.next_attempt_at) INTO v_eta FROM public.marketing_messages m
     WHERE m.campaign_id = p_campaign_id AND m.status = 'deferred' AND m.failure_reason = 'paced';
    IF v_c.paced_at IS NOT NULL AND now() > v_c.paced_at THEN
      SELECT count(*)::numeric / GREATEST(extract(epoch FROM now() - v_c.paced_at) / 3600, 1) INTO v_rate
        FROM public.marketing_messages m
       WHERE m.campaign_id = p_campaign_id AND m.channel = 'email' AND m.sent_at >= v_c.paced_at;
    END IF;
    IF COALESCE(v_rate, 0) > 0 THEN
      v_eta := GREATEST(COALESCE(v_eta, now()), now() + make_interval(secs => (v_paced / v_rate * 3600)::double precision));
    END IF;
    v_allowance_eta := (public.issue_4962_brand_pacing_finish(v_c.brand_id, v_paced)->>'eta')::timestamptz;
    IF v_allowance_eta IS NOT NULL THEN
      v_eta := GREATEST(COALESCE(v_eta, v_allowance_eta), v_allowance_eta);
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'sent', v_sent, 'total', v_total,
    'waiting_paced', v_paced, 'waiting_held', v_held,
    'skipped_undeliverable', v_c.deliverability_skipped,
    'not_sent_event_started', v_past + COALESCE(v_c.event_started_skipped, 0),
    'not_sent_stopped', v_stopped, 'stopped_at', v_c.stopped_at,
    'paced_at', v_c.paced_at, 'held_at', v_c.held_at,
    'eta', v_eta);
END;
$fn$;

-- One owner of a brand's people's email status (counts and per-person labels read it):
-- 'bounced' (hard bounce, provider suppressed, paused for repeat soft bounces) or 'opted_out'
-- (consent rows, or a spam complaint: a complainer reads exactly like an unsubscriber). Only the
-- brand's own people; service role only (the host RPCs below check membership first).
CREATE OR REPLACE FUNCTION public.issue_4962_people_email_status(p_brand_id uuid, p_person_ids uuid[] DEFAULT NULL)
RETURNS TABLE(brand_person_id uuid, status text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_account uuid;
BEGIN
  SELECT b.account_id INTO v_account FROM public.brands b WHERE b.id = p_brand_id;
  RETURN QUERY
  WITH mine AS (
    SELECT DISTINCT cm.brand_person_id AS pid, lower(btrim(cm.normalized_value)) AS e
      FROM public.brand_person_contact_methods cm
      JOIN public.brand_people bp ON bp.id = cm.brand_person_id
     WHERE cm.brand_id = p_brand_id AND cm.channel = 'email' AND cm.record_state = 'active'
       AND bp.deleted_at IS NULL
       AND (p_person_ids IS NULL OR cm.brand_person_id = ANY (p_person_ids))
  ), flags AS (
    SELECT mine.pid, private.issue_4962_email_suppression_reason(mine.e, p_brand_id, false) AS reason,
           EXISTS (SELECT 1 FROM public.marketing_unsubscribes u
                    WHERE lower(btrim(u.contact_email)) = mine.e AND u.channel IN ('email', 'all')
                      AND (u.scope = 'global' OR (u.scope = 'brand' AND u.brand_id = p_brand_id)
                        OR (u.scope = 'account' AND u.account_id = v_account)))
           OR EXISTS (SELECT 1 FROM public.channel_suppressions cs
                       WHERE cs.channel = 'email' AND lower(btrim(cs.contact)) = mine.e
                         AND cs.scope IN ('marketing', 'all') AND (cs.brand_id IS NULL OR cs.brand_id = p_brand_id))
             AS consent_off
      FROM mine
  )
  SELECT f.pid,
         CASE WHEN bool_or(f.reason IN ('hard_bounce', 'provider_suppressed', 'soft_bounce_repeat')) THEN 'bounced'
              ELSE 'opted_out' END
    FROM flags f
   GROUP BY f.pid
  HAVING bool_or(f.reason IS NOT NULL OR f.consent_off);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.biz_brand_email_list_health_v1(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_brand_id IS NULL OR NOT COALESCE(public.biz_is_brand_member_for_read(p_brand_id, v_uid), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  -- "Can't receive email: {n}" and "Opted out of email: {m}" (people, this brand's own only).
  RETURN (SELECT jsonb_build_object(
      'undeliverable', count(*) FILTER (WHERE s.status = 'bounced'),
      'opted_out', count(*) FILTER (WHERE s.status = 'opted_out'))
    FROM public.issue_4962_people_email_status(p_brand_id, NULL) s);
END;
$fn$;

-- Per-person labels for the People list: 'bounced' ("Email bounced", so the host can fix a typo) or
-- 'opted_out' (the existing label; complainers included). At most 1,000 people per call.
CREATE OR REPLACE FUNCTION public.biz_brand_people_email_status_v1(p_brand_id uuid, p_brand_person_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_brand_id IS NULL OR NOT COALESCE(public.biz_is_brand_member_for_read(p_brand_id, v_uid), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_brand_person_ids IS NULL OR cardinality(p_brand_person_ids) > 1000 THEN
    RAISE EXCEPTION 'people_list_invalid' USING ERRCODE = '22023';
  END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('brand_person_id', s.brand_person_id, 'status', s.status)), '[]'::jsonb)
            FROM public.issue_4962_people_email_status(p_brand_id, p_brand_person_ids) s);
END;
$fn$;

-- The composer's note (spec §4.7): will a send of p_recipients to this brand's people go out
-- gradually today, and about when would it finish. Brand allowance only (the provider split is
-- not known before the send); labelled "about". Pacing not 'on' → never paced.
CREATE OR REPLACE FUNCTION public.biz_email_send_pacing_estimate_v1(p_brand_id uuid, p_recipients integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_finish jsonb;
BEGIN
  IF v_uid IS NULL OR p_brand_id IS NULL OR NOT COALESCE(public.biz_is_brand_member_for_read(p_brand_id, v_uid), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_recipients IS NULL OR p_recipients < 0 THEN
    RAISE EXCEPTION 'recipients_invalid' USING ERRCODE = '22023';
  END IF;
  IF public.issue_4962_mode('pacing_mode') <> 'on' THEN
    RETURN jsonb_build_object('will_pace', false, 'sendable_now', p_recipients, 'eta', NULL);
  END IF;
  v_finish := public.issue_4962_brand_pacing_finish(p_brand_id, p_recipients);
  IF v_finish->>'eta' IS NULL THEN
    RETURN jsonb_build_object('will_pace', false, 'sendable_now', p_recipients, 'eta', NULL);
  END IF;
  RETURN jsonb_build_object('will_pace', true, 'sendable_now', (v_finish->>'room')::integer,
    'eta', (v_finish->>'eta')::timestamptz);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 12. Admin RPCs (is_admin_user; every write needs a reason; audited).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4962_require_admin()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.is_admin_user(), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  RETURN auth.uid();
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_set_email_deliverability_setting_v1(p_key text, p_value jsonb, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_admin uuid := public.issue_4962_require_admin();
  v_old jsonb;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 10 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
  END IF;
  SELECT value INTO v_old FROM public.email_deliverability_settings WHERE key = p_key FOR UPDATE;
  IF NOT FOUND OR p_key = 'sending_tiers_on_at' THEN
    RAISE EXCEPTION 'setting_unknown' USING ERRCODE = '22023';
  END IF;
  IF NOT public.issue_4962_setting_valid(p_key, p_value) THEN
    RAISE EXCEPTION 'setting_invalid' USING ERRCODE = '22023';
  END IF;
  UPDATE public.email_deliverability_settings
     SET value = p_value, updated_at = now(), updated_by = v_admin, change_reason = btrim(p_reason)
   WHERE key = p_key;
  -- The grandfather cut-off: written once, the first time sending tiers go on.
  IF p_key = 'sending_tiers_mode' AND p_value #>> '{}' = 'on'
     AND (SELECT value FROM public.email_deliverability_settings WHERE key = 'sending_tiers_on_at') = 'null'::jsonb THEN
    UPDATE public.email_deliverability_settings
       SET value = to_jsonb(now()), updated_at = now(), updated_by = v_admin, change_reason = btrim(p_reason)
     WHERE key = 'sending_tiers_on_at';
  END IF;
  RETURN jsonb_build_object('key', p_key, 'old', v_old, 'new', p_value);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_list_email_deliverability_settings_v1()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  PERFORM public.issue_4962_require_admin();
  RETURN jsonb_build_object(
    'settings', (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', s.key, 'value', s.value,
                   'updated_at', s.updated_at, 'updated_by', s.updated_by, 'reason', s.change_reason) ORDER BY s.key), '[]'::jsonb)
                   FROM public.email_deliverability_settings s),
    'audit', (SELECT COALESCE(jsonb_agg(x ORDER BY x.changed_at DESC), '[]'::jsonb) FROM (
                SELECT a.key, a.old_value, a.new_value, a.changed_by, a.reason, a.changed_at
                  FROM public.email_deliverability_settings_audit a ORDER BY a.changed_at DESC LIMIT 200) x));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_promote_shadow_suppressions_v1(p_reason text)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_admin uuid := public.issue_4962_require_admin();
  v_n integer;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 10 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
  END IF;
  IF public.issue_4962_mode('suppression_mode') <> 'on' THEN
    RAISE EXCEPTION 'suppression_mode_not_on' USING ERRCODE = '55000';
  END IF;
  UPDATE public.email_deliverability_suppressions SET mode_at_write = 'on'
   WHERE mode_at_write = 'shadow' AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at > now());
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.email_deliverability_settings_audit(key, old_value, new_value, changed_by, reason)
  VALUES ('suppressions_promoted', NULL, jsonb_build_object('promoted', v_n), v_admin, btrim(p_reason));
  RETURN v_n;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_lift_brand_email_hold_v1(p_brand_id uuid, p_reason text, p_probation boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_admin uuid := public.issue_4962_require_admin();
  v_rec public.brand_email_reputation%ROWTYPE;
  v_until timestamptz;
  v_tier public.brand_email_sending_tier%ROWTYPE;
  v_tier_mode text := public.issue_4962_mode('sending_tiers_mode');
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 20 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_rec FROM public.brand_email_reputation WHERE brand_id = p_brand_id FOR UPDATE;
  IF NOT FOUND OR v_rec.state <> 'held' THEN
    RAISE EXCEPTION 'brand_not_held' USING ERRCODE = '55000';
  END IF;
  v_until := CASE WHEN COALESCE(p_probation, true)
                  THEN now() + make_interval(days => COALESCE((public.issue_4962_setting('probation_days')::text)::int, 7)) END;
  UPDATE public.brand_email_reputation
     SET state = 'ok', trigger_metric = NULL, held_at = NULL, warned_at = NULL, below_warning_since = NULL,
         last_lifted_at = now(), window_start = now(), probation_until = v_until
   WHERE brand_id = p_brand_id;
  INSERT INTO public.brand_email_reputation_events(brand_id, from_state, to_state, mode, metric, metrics, actor, reason)
  VALUES (p_brand_id, 'held', 'ok', 'staff', v_rec.trigger_metric,
          jsonb_build_object('probation', COALESCE(p_probation, true), 'probation_until', v_until),
          v_admin::text, btrim(p_reason));
  -- Probation moves the brand to updates. (D10 / §17.3), whatever tier it had. A staff tier is staff's.
  IF v_until IS NOT NULL THEN
    SELECT * INTO v_tier FROM public.brand_email_sending_tier WHERE brand_id = p_brand_id FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.brand_email_sending_tier(brand_id, tier, reason, shadow_tier, shadow_reason, since, evaluated_at)
      SELECT p_brand_id, d.tier, d.reason, d.tier, d.reason, now(), now() FROM public.issue_4962_derived_tier(p_brand_id) d
      RETURNING * INTO v_tier;
    END IF;
    IF v_tier.reason <> 'staff' THEN
      UPDATE public.brand_email_sending_tier
         SET shadow_tier = 'updates', shadow_reason = 'probation',
             tier = CASE WHEN v_tier_mode = 'on' THEN 'updates' ELSE tier END,
             reason = CASE WHEN v_tier_mode = 'on' THEN 'probation' ELSE reason END,
             since = CASE WHEN v_tier_mode = 'on' THEN now() ELSE since END,
             pre_probation_reason = CASE
               WHEN v_tier.reason IN ('probation', 'probation_extended') THEN COALESCE(v_tier.pre_probation_reason, 'established')
               ELSE v_tier.reason END,
             evaluated_at = now()
       WHERE brand_id = p_brand_id;
      INSERT INTO public.brand_email_sending_tier_events(brand_id, from_tier, to_tier, from_reason, to_reason, mode, actor, reason)
      VALUES (p_brand_id, v_tier.tier, 'updates', v_tier.reason, 'probation',
              CASE WHEN v_tier_mode = 'on' THEN 'on' ELSE 'shadow' END, v_admin::text, btrim(p_reason));
    END IF;
  END IF;
  PERFORM public.mkt_deliverability_alert_enqueue_v1('brand_lifted',
    'brand_lifted:' || p_brand_id || ':' || extract(epoch FROM clock_timestamp())::bigint, p_brand_id, NULL,
    jsonb_build_object('probation_until', v_until));
  RETURN jsonb_build_object('brand_id', p_brand_id, 'state', 'ok', 'probation_until', v_until);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_place_brand_email_hold_v1(p_brand_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_admin uuid := public.issue_4962_require_admin();
  v_from text;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 20 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p_brand_id) THEN
    RAISE EXCEPTION 'brand_missing' USING ERRCODE = 'P0002';
  END IF;
  SELECT state INTO v_from FROM public.brand_email_reputation WHERE brand_id = p_brand_id FOR UPDATE;
  IF v_from = 'held' THEN
    RAISE EXCEPTION 'brand_already_held' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.brand_email_reputation AS r(brand_id, state, shadow_state, trigger_metric, window_start, evaluated_at, held_at)
  VALUES (p_brand_id, 'held', 'ok', 'manual', now(), now(), now())
  ON CONFLICT (brand_id) DO UPDATE SET state = 'held', trigger_metric = 'manual', held_at = now(), below_warning_since = NULL;
  INSERT INTO public.brand_email_reputation_events(brand_id, from_state, to_state, mode, metric, actor, reason)
  VALUES (p_brand_id, COALESCE(v_from, 'ok'), 'held', 'staff', 'manual', v_admin::text, btrim(p_reason));
  PERFORM public.mkt_deliverability_alert_enqueue_v1('brand_held',
    'brand_held:' || p_brand_id || ':' || extract(epoch FROM clock_timestamp())::bigint, p_brand_id, NULL,
    jsonb_build_object('metric', 'manual'));
  RETURN jsonb_build_object('brand_id', p_brand_id, 'state', 'held');
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_exempt_campaign_from_hold_v1(p_campaign_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_admin uuid := public.issue_4962_require_admin();
  v_brand uuid;
  v_name text;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 20 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
  END IF;
  SELECT brand_id, name INTO v_brand, v_name FROM public.marketing_campaigns WHERE id = p_campaign_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'campaign_missing' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.campaign_hold_exemptions(campaign_id, granted_by, reason)
  VALUES (p_campaign_id, v_admin, btrim(p_reason))
  ON CONFLICT (campaign_id) DO NOTHING;
  INSERT INTO public.brand_email_reputation_events(brand_id, from_state, to_state, mode, metric, metrics, actor, reason)
  -- #4972: the audit row names the campaign that was let go (Admin reads it as "let <name> go").
  SELECT v_brand, r.state, r.state, 'staff', 'manual',
         jsonb_build_object('exempt_campaign_id', p_campaign_id, 'exempt_campaign_name', v_name),
         v_admin::text, btrim(p_reason)
    FROM public.brand_email_reputation r WHERE r.brand_id = v_brand;
  RETURN jsonb_build_object('campaign_id', p_campaign_id, 'exempt', true);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_set_brand_sending_tier_v1(p_brand_id uuid, p_tier text, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_admin uuid := public.issue_4962_require_admin();
  v_row public.brand_email_sending_tier%ROWTYPE;
  v_found boolean;
  v_derived record;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 20 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
  END IF;
  IF p_tier IS NOT NULL AND p_tier NOT IN ('campaigns', 'updates') THEN
    RAISE EXCEPTION 'tier_invalid' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p_brand_id) THEN
    RAISE EXCEPTION 'brand_missing' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_row FROM public.brand_email_sending_tier WHERE brand_id = p_brand_id FOR UPDATE;
  v_found := FOUND;
  IF p_tier IS NOT NULL THEN
    INSERT INTO public.brand_email_sending_tier AS t(brand_id, tier, reason, shadow_tier, shadow_reason, since,
      evaluated_at, staff_set_by, staff_reason)
    VALUES (p_brand_id, p_tier, 'staff', p_tier, 'staff', now(), now(), v_admin, btrim(p_reason))
    ON CONFLICT (brand_id) DO UPDATE SET tier = EXCLUDED.tier, reason = 'staff', shadow_tier = EXCLUDED.tier,
      shadow_reason = 'staff', since = now(), evaluated_at = now(), staff_set_by = v_admin,
      staff_reason = btrim(p_reason), pre_probation_reason = NULL;
  ELSE
    -- null returns the brand to the rules: back to what the rules derive for it.
    IF NOT v_found OR v_row.reason <> 'staff' THEN
      RAISE EXCEPTION 'tier_not_staff' USING ERRCODE = '55000';
    END IF;
    SELECT * INTO v_derived FROM public.issue_4962_derived_tier(p_brand_id);
    UPDATE public.brand_email_sending_tier
       SET tier = v_derived.tier,
           reason = CASE WHEN v_derived.tier = 'campaigns' THEN 'established' ELSE 'new_brand' END,
           shadow_tier = v_derived.tier,
           shadow_reason = CASE WHEN v_derived.tier = 'campaigns' THEN 'established' ELSE 'new_brand' END,
           since = now(), evaluated_at = now(), staff_set_by = NULL, staff_reason = NULL
     WHERE brand_id = p_brand_id;
  END IF;
  INSERT INTO public.brand_email_sending_tier_events(brand_id, from_tier, to_tier, from_reason, to_reason, mode, actor, reason)
  SELECT p_brand_id, CASE WHEN v_found THEN v_row.tier END, t.tier, CASE WHEN v_found THEN v_row.reason END, t.reason,
         'staff', v_admin::text, btrim(p_reason)
    FROM public.brand_email_sending_tier t WHERE t.brand_id = p_brand_id;
  RETURN (SELECT jsonb_build_object('brand_id', t.brand_id, 'tier', t.tier, 'reason', t.reason)
            FROM public.brand_email_sending_tier t WHERE t.brand_id = p_brand_id);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_list_brand_sending_tiers_v1()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  PERFORM public.issue_4962_require_admin();
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'brand_id', t.brand_id, 'brand_name', b.name, 'tier', t.tier, 'reason', t.reason,
      'shadow_tier', t.shadow_tier, 'shadow_reason', t.shadow_reason, 'since', t.since,
      'graduated_at', t.graduated_at, 'evaluated_at', t.evaluated_at, 'staff_reason', t.staff_reason)
      ORDER BY b.name), '[]'::jsonb)
    FROM public.brand_email_sending_tier t JOIN public.brands b ON b.id = t.brand_id);
END;
$fn$;

-- The Email health page in one read: domain panel, brands table, sending addresses, suppression
-- counts, alerts, heartbeat. Staff only.
CREATE OR REPLACE FUNCTION public.admin_email_health_overview_v1()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_hour timestamptz := date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_ramp numeric := COALESCE((public.issue_4962_setting('pacing_ramp_factor')::text)::numeric, 1.5);
  v_mode text := public.issue_4962_mode('pacing_mode');
  v_row_mode text;
BEGIN
  PERFORM public.issue_4962_require_admin();
  v_row_mode := CASE WHEN v_mode = 'off' THEN 'on' ELSE v_mode END;
  RETURN jsonb_build_object(
    'config', public.mkt_deliverability_config_v1(),
    'heartbeat', (SELECT jsonb_build_object('evaluated_at', h.evaluated_at, 'result', h.result,
                    'stale', h.evaluated_at < now() - make_interval(mins => COALESCE((public.issue_4962_setting('evaluator_stale_minutes')::text)::int, 60)))
                    FROM public.email_deliverability_heartbeat h WHERE h.id = 1),
    'providers', (SELECT jsonb_agg(jsonb_build_object(
        'provider', p.provider,
        'daily_allowance', public.issue_4962_ramp_allowance((public.issue_4962_setting('pacing_provider_daily_floor')->>p.provider)::numeric,
                             public.issue_4962_baseline('provider', p.provider, v_day), v_ramp),
        'used_today', COALESCE((SELECT sum(g.granted) FROM public.email_pacing_grants g
                                 WHERE g.day_bucket = v_day AND g.provider = p.provider AND g.mode = v_row_mode), 0),
        'used_this_hour', COALESCE((SELECT sum(g.granted) FROM public.email_pacing_grants g
                                     WHERE g.hour_bucket = v_hour AND g.provider = p.provider AND g.mode = v_row_mode), 0),
        'waiting', (SELECT count(*) FROM public.marketing_messages m
                     WHERE m.status = 'deferred' AND m.failure_reason = 'paced' AND m.channel = 'email'
                       AND public.mkt_email_provider(m.recipient_email) = p.provider),
        'backoff_factor', p.factor, 'backoff_reason', p.reason, 'recover_at', p.recover_at) ORDER BY p.provider)
      FROM public.email_provider_backoff p),
    'backoff_events', (SELECT COALESCE(jsonb_agg(x ORDER BY x.at DESC), '[]'::jsonb) FROM (
        SELECT e.provider, e.from_factor, e.to_factor, e.reason, e.at FROM public.email_provider_backoff_events e
         ORDER BY e.at DESC LIMIT 50) x),
    'daily_sends_14d', (SELECT COALESCE(jsonb_agg(x ORDER BY x.day), '[]'::jsonb) FROM (
        SELECT d.day, d.provider, sum(d.n)::int AS n FROM public.email_daily_sent_v1 d
         WHERE d.day >= v_day - 13 GROUP BY d.day, d.provider) x),
    'sending_addresses', (SELECT jsonb_agg(jsonb_build_object(
        'domain', dom.d,
        'sent_today', COALESCE((SELECT sum(s.sent) FROM public.email_sending_domain_daily_v1 s
                                 WHERE s.day = v_day AND s.sending_domain = dom.d), 0)
                      + COALESCE((SELECT sum(g.granted) FROM public.email_pacing_grants g
                                   WHERE g.day_bucket = v_day AND g.sending_domain = dom.d AND g.mode = 'on' AND NOT g.enforced), 0),
        'daily_allowance', public.issue_4962_ramp_allowance((public.issue_4962_setting('pacing_domain_daily_floor')->>dom.d)::numeric,
                             public.issue_4962_baseline('domain', dom.d, v_day), v_ramp),
        'sent_7d', COALESCE((SELECT sum(s.sent) FROM public.email_sending_domain_daily_v1 s
                              WHERE s.day > v_day - 7 AND s.sending_domain = dom.d), 0),
        'bounced_7d', COALESCE((SELECT sum(s.bounced) FROM public.email_sending_domain_daily_v1 s
                                 WHERE s.day > v_day - 7 AND s.sending_domain = dom.d), 0),
        'complained_7d', COALESCE((SELECT sum(s.complained) FROM public.email_sending_domain_daily_v1 s
                                    WHERE s.day > v_day - 7 AND s.sending_domain = dom.d), 0),
        'unsubscribed_7d', COALESCE((SELECT sum(s.unsubscribed) FROM public.email_sending_domain_daily_v1 s
                                      WHERE s.day > v_day - 7 AND s.sending_domain = dom.d), 0),
        'brands_on_tier', CASE dom.d
          WHEN 'campaigns.usemingla.com' THEN (SELECT count(*) FROM public.brand_email_sending_tier t WHERE t.tier = 'campaigns')
          WHEN 'updates.usemingla.com' THEN (SELECT count(*) FROM public.brand_email_sending_tier t WHERE t.tier = 'updates')
          ELSE NULL END))
      FROM (VALUES ('campaigns.usemingla.com'), ('updates.usemingla.com'), ('news.usemingla.com')) dom(d)),
    'link_host', public.issue_4962_setting('link_host'),
    'brands', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'brand_id', r.brand_id, 'brand_name', b.name, 'state', r.state, 'shadow_state', r.shadow_state,
        'trigger_metric', r.trigger_metric, 'shadow_trigger_metric', r.shadow_trigger_metric,
        'sent', r.sent, 'bounce_rate', r.bounce_rate, 'complaint_rate', r.complaint_rate,
        'unsubscribe_rate', r.unsubscribe_rate, 'fatigue_rate', r.fatigue_rate,
        'held_at', r.held_at, 'probation_until', r.probation_until, 'evaluated_at', r.evaluated_at,
        'tier', t.tier, 'tier_reason', t.reason, 'shadow_tier', t.shadow_tier,
        -- #4972: a waiting Blast is parked 'scheduled'; a waiting Message all stays 'sending' with
        -- email_resume_at set (paced or held). Both are waiting.
        'campaigns_waiting', (SELECT count(*) FROM public.marketing_campaigns c
                               WHERE c.brand_id = r.brand_id AND c.channel = 'email'
                                 AND ((c.status = 'scheduled' AND (c.held_at IS NOT NULL OR c.paced_at IS NOT NULL))
                                      OR (c.status = 'sending' AND c.email_resume_at IS NOT NULL))))
        ORDER BY CASE r.state WHEN 'held' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
                 CASE r.shadow_state WHEN 'held' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
                 GREATEST(r.unsubscribe_rate, r.bounce_rate, r.fatigue_rate) DESC), '[]'::jsonb)
      FROM public.brand_email_reputation r JOIN public.brands b ON b.id = r.brand_id
      LEFT JOIN public.brand_email_sending_tier t ON t.brand_id = r.brand_id),
    'suppressions', (SELECT jsonb_build_object(
        'by_reason', COALESCE(jsonb_object_agg(x.reason || ':' || x.mode_at_write, x.n), '{}'::jsonb))
      FROM (SELECT s.reason, s.mode_at_write, count(*) AS n FROM public.email_deliverability_suppressions s
             WHERE s.lifted_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())
             GROUP BY 1, 2) x),
    'provider_suppression_notices_7d', (SELECT count(*) FROM public.marketing_email_events e
      WHERE e.event_type = 'suppression.added' AND e.received_at > now() - interval '7 days'),
    'alerts_unsent', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'brand_id', a.brand_id,
        'campaign_id', a.campaign_id, 'created_at', a.created_at, 'attempts', a.attempts, 'last_error', a.last_error,
        'overdue', a.created_at < now() - interval '15 minutes') ORDER BY a.created_at), '[]'::jsonb)
      FROM public.email_deliverability_alerts a WHERE a.sent_at IS NULL),
    'stuck_paced', (SELECT COALESCE(jsonb_agg(jsonb_build_object('campaign_id', c.id, 'brand_id', c.brand_id,
        'paced_at', c.paced_at)), '[]'::jsonb)
      FROM public.marketing_campaigns c
     WHERE c.paced_at < now() - make_interval(hours => COALESCE((public.issue_4962_setting('stuck_paced_hours')::text)::int, 72))
       AND c.status IN ('scheduled', 'sending')),
    'ledger_rows', (SELECT count(*) FROM public.email_pacing_grants));
END;
$fn$;

-- The brand drawer: state, events, campaigns in the window, tier + graduation progress, history.
CREATE OR REPLACE FUNCTION public.admin_brand_email_health_v1(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_rec public.brand_email_reputation%ROWTYPE;
  v_tier public.brand_email_sending_tier%ROWTYPE;
  v_since timestamptz;
BEGIN
  PERFORM public.issue_4962_require_admin();
  SELECT * INTO v_rec FROM public.brand_email_reputation WHERE brand_id = p_brand_id;
  SELECT * INTO v_tier FROM public.brand_email_sending_tier WHERE brand_id = p_brand_id;
  v_since := CASE WHEN v_tier.reason = 'probation_extended' THEN v_rec.last_lifted_at END;
  RETURN jsonb_build_object(
    'brand_id', p_brand_id,
    'brand_name', (SELECT b.name FROM public.brands b WHERE b.id = p_brand_id),
    'reputation', to_jsonb(v_rec),
    'metrics_now', public.issue_4962_brand_metrics(p_brand_id,
      GREATEST(now() - make_interval(days => COALESCE((public.issue_4962_setting('reputation_window_days')::text)::int, 7)),
               COALESCE(v_rec.last_lifted_at, '-infinity'::timestamptz)), now()),
    'events', (SELECT COALESCE(jsonb_agg(x ORDER BY x.at DESC), '[]'::jsonb) FROM (
        SELECT e.at, e.from_state, e.to_state, e.mode, e.metric, e.metrics, e.actor, e.reason
          FROM public.brand_email_reputation_events e WHERE e.brand_id = p_brand_id ORDER BY e.at DESC LIMIT 100) x),
    'campaigns', (SELECT COALESCE(jsonb_agg(x ORDER BY x.first_sent DESC), '[]'::jsonb) FROM (
        SELECT c.id AS campaign_id, c.name, c.status, c.held_at, c.paced_at, c.sending_domain,
               min(m.sent_at) AS first_sent, count(*) FILTER (WHERE m.sent_at IS NOT NULL) AS sent,
               count(*) FILTER (WHERE m.status = 'unsubscribed') AS unsubscribed,
               count(*) FILTER (WHERE m.bounce_kind IS NOT NULL) AS bounced,
               count(*) FILTER (WHERE m.complained_at IS NOT NULL OR m.status = 'complained') AS complained,
               EXISTS (SELECT 1 FROM public.campaign_hold_exemptions x WHERE x.campaign_id = c.id) AS exempt
          FROM public.marketing_campaigns c LEFT JOIN public.marketing_messages m ON m.campaign_id = c.id AND m.channel = 'email'
         WHERE c.brand_id = p_brand_id AND c.channel = 'email'
           AND (c.created_at >= now() - interval '30 days' OR c.status IN ('scheduled', 'sending'))
         GROUP BY c.id) x),
    -- The 7-day trend (Admin brand detail): one metrics object per UTC day, oldest first, today
    -- last (so far). Same owner as the evaluator's numbers (issue_4962_brand_metrics).
    'trend', (SELECT COALESCE(jsonb_agg(jsonb_build_object('day', g.d::date)
                 || public.issue_4962_brand_metrics(p_brand_id, g.d AT TIME ZONE 'UTC',
                      (g.d + interval '1 day') AT TIME ZONE 'UTC' - interval '1 microsecond')
                 ORDER BY g.d), '[]'::jsonb)
        FROM generate_series(date_trunc('day', now() AT TIME ZONE 'UTC') - interval '6 days',
                             date_trunc('day', now() AT TIME ZONE 'UTC'), interval '1 day') AS g(d)),
    'thresholds', public.issue_4962_setting('reputation_thresholds'),
    'tier', to_jsonb(v_tier),
    'graduation', public.issue_4962_tier_progress(p_brand_id, v_since, now(), public.issue_4962_mode('sending_tiers_mode') = 'shadow'),
    'tier_events', (SELECT COALESCE(jsonb_agg(x ORDER BY x.at DESC), '[]'::jsonb) FROM (
        SELECT e.at, e.from_tier, e.to_tier, e.from_reason, e.to_reason, e.mode, e.actor, e.reason, e.metrics
          FROM public.brand_email_sending_tier_events e WHERE e.brand_id = p_brand_id ORDER BY e.at DESC LIMIT 100) x));
END;
$fn$;

-- Staff only: an address's suppressions (reason, source brand), active and lifted.
CREATE OR REPLACE FUNCTION public.admin_email_suppression_lookup_v1(p_email text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  PERFORM public.issue_4962_require_admin();
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', s.id, 'email', s.email_normalized, 'scope', s.scope, 'brand_id', s.brand_id, 'reason', s.reason,
      'source_brand_id', s.source_brand_id, 'source_brand_name', b.name, 'created_at', s.created_at,
      'expires_at', s.expires_at, 'mode_at_write', s.mode_at_write, 'lifted_at', s.lifted_at,
      'lift_reason', s.lift_reason,
      'active', s.lifted_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now()))
      ORDER BY s.created_at DESC), '[]'::jsonb)
    FROM public.email_deliverability_suppressions s LEFT JOIN public.brands b ON b.id = s.source_brand_id
   WHERE s.email_normalized = lower(btrim(p_email)));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_lift_email_suppression_v1(p_suppression_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_admin uuid := public.issue_4962_require_admin();
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 10 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
  END IF;
  UPDATE public.email_deliverability_suppressions
     SET lifted_at = now(), lifted_by = v_admin, lift_reason = btrim(p_reason)
   WHERE id = p_suppression_id AND lifted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'suppression_not_active' USING ERRCODE = '55000';
  END IF;
  RETURN jsonb_build_object('id', p_suppression_id, 'lifted', true);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 12a. Stop sending (host). A host stops a paced or partly sent email campaign: the campaign
--      becomes 'cancelled' (failure_reason 'stopped_by_host', stopped_at / stopped_by set) and every
--      recipient still waiting is 'failed' / 'stopped_by_host'. Nobody already sent is touched.
--      Safe against a worker mid-pass, by two triggers (one owner each):
--        - a stopped campaign stays stopped: every later write keeps its status, reason, stop
--          stamps and schedule (the worker's finalize, budget re-park and failure writes included;
--          recipient_count and updated_at still move, so the count stays true);
--        - no recipient of a stopped campaign is queued again: a 'queued' write raises
--          campaign_stopped (the worker ends its loop on it), and a 'deferred' write is turned into
--          'failed' / 'stopped_by_host'.
--      A row already 'queued' with no provider id may be with the provider at this moment, so a
--      live pass keeps it (the worker records what the provider says); a campaign that is not
--      running (scheduled, or a 'sending' row quiet past the 10-minute reclaim) has no such row in
--      flight, so its queued rows are stopped too. Idempotent: a second stop answers already=true.
-- MINGLA-INVARIANT: I-STOPPED-CAMPAIGN-STAYS-STOPPED | issue #4962 | after biz_campaign_stop_sending_v1 no write puts the campaign back to scheduled/sending/sent and no recipient of it is queued again (pg17 suite block X).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4962_stopped_campaign_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
BEGIN
  NEW.status := OLD.status;
  NEW.failure_reason := OLD.failure_reason;
  NEW.stopped_at := OLD.stopped_at;
  NEW.stopped_by := OLD.stopped_by;
  NEW.scheduled_for := OLD.scheduled_for;
  NEW.held_at := OLD.held_at;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.issue_4962_stopped_campaign_guard() FROM PUBLIC, anon, authenticated;

-- Both triggers are (re)created under ONE lock statement taken in a fixed order (campaigns, then
-- messages) and in SHARE ROW EXCLUSIVE mode, which CREATE OR REPLACE TRIGGER needs: readers are
-- never blocked (no ACCESS EXCLUSIVE, so no DROP TRIGGER), and the apply never holds one table
-- while it waits for the other. With lock_timeout 5s a busy writer makes the apply fail and retry.
LOCK TABLE public.marketing_campaigns, public.marketing_messages IN SHARE ROW EXCLUSIVE MODE;
CREATE OR REPLACE TRIGGER issue_4962_stopped_campaign_stays_stopped
  BEFORE UPDATE ON public.marketing_campaigns
  FOR EACH ROW WHEN (OLD.stopped_at IS NOT NULL)
  EXECUTE FUNCTION public.issue_4962_stopped_campaign_guard();

CREATE OR REPLACE FUNCTION public.issue_4962_stopped_message_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.marketing_campaigns c
                  WHERE c.id = NEW.campaign_id AND c.stopped_at IS NOT NULL) THEN
    RETURN NEW;
  END IF;
  IF NEW.status = 'queued' THEN
    RAISE EXCEPTION 'campaign_stopped' USING ERRCODE = '55000';
  END IF;
  NEW.status := 'failed';
  NEW.failure_reason := 'stopped_by_host';
  NEW.next_attempt_at := NULL;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.issue_4962_stopped_message_guard() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER issue_4962_stopped_campaign_no_requeue
  BEFORE INSERT OR UPDATE OF status ON public.marketing_messages
  FOR EACH ROW WHEN (NEW.status IN ('queued', 'deferred'))
  EXECUTE FUNCTION public.issue_4962_stopped_message_guard();

CREATE OR REPLACE FUNCTION public.biz_campaign_stop_sending_v1(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_c public.marketing_campaigns%ROWTYPE;
  v_live boolean;
  v_stopped integer := 0;
  v_sent integer;
BEGIN
  IF v_uid IS NULL OR p_campaign_id IS NULL THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  -- The campaign row lock serialises this with the claim (FOR UPDATE SKIP LOCKED) and a second stop.
  SELECT * INTO v_c FROM public.marketing_campaigns WHERE id = p_campaign_id FOR UPDATE;
  -- The same people who may cancel a scheduled send (marketing_campaigns_update): its author or
  -- an event manager and up. Anyone else (or a missing campaign) gets the same answer.
  IF NOT FOUND OR NOT (v_c.account_id = v_uid
      OR COALESCE(public.biz_brand_effective_rank(v_c.brand_id, v_uid), 0) >= public.biz_role_rank('event_manager')) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_c.stopped_at IS NULL THEN
    -- Email only (SMS and push are never paced or held). A host "Message all" stops the same way:
    -- its next claim is refused by the no-requeue trigger, so nobody else is sent.
    IF v_c.channel <> 'email' THEN
      RAISE EXCEPTION 'stop_not_supported' USING ERRCODE = '22023';
    END IF;
    IF v_c.status NOT IN ('scheduled', 'sending') THEN
      RAISE EXCEPTION 'campaign_not_sending' USING ERRCODE = '55000';
    END IF;
    v_live := v_c.status = 'sending' AND v_c.updated_at >= now() - interval '10 minutes';
    UPDATE public.marketing_campaigns
       SET status = 'cancelled', failure_reason = 'stopped_by_host',
           stopped_at = now(), stopped_by = v_uid, updated_at = now()
     WHERE id = p_campaign_id;
    UPDATE public.marketing_messages
       SET status = 'failed', failure_reason = 'stopped_by_host', next_attempt_at = NULL
     WHERE campaign_id = p_campaign_id AND channel = 'email'
       AND (status = 'deferred' OR (NOT v_live AND status = 'queued' AND provider_message_id IS NULL));
    GET DIAGNOSTICS v_stopped = ROW_COUNT;
  END IF;
  SELECT count(*) FILTER (WHERE m.status IN ('sent', 'delivered', 'opened', 'clicked', 'unsubscribed', 'bounced', 'complained'))
    INTO v_sent FROM public.marketing_messages m
   WHERE m.campaign_id = p_campaign_id AND m.channel = 'email';
  UPDATE public.marketing_campaigns SET recipient_count = v_sent WHERE id = p_campaign_id;
  RETURN jsonb_build_object(
    'stopped', true, 'already', v_c.stopped_at IS NOT NULL, 'sent', v_sent,
    'not_sent', (SELECT count(*) FROM public.marketing_messages m
                  WHERE m.campaign_id = p_campaign_id AND m.channel = 'email'
                    AND m.status = 'failed' AND m.failure_reason = 'stopped_by_host'),
    'stopped_now', v_stopped);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 12b. Host "Message all" (#4928) and brand reputation. Its marketing_messages rows carry no
--      contact on purpose (D6-B: the host never sees one), so they now carry Resend's email id
--      instead: finish stores it, the webhook's reconcile links bounces and complaints to the row
--      by it (mkt_reconcile_email_event), and issue_4962_brand_metrics counts them. An unsubscribe
--      from such an email reaches its row through the signed ledger id (marketing-unsubscribe).
--      Body otherwise as 20290201004928; the old 3-argument form is replaced (a named-argument
--      call without the id still resolves to this one).
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.unfinished_checkout_message_finish(uuid, boolean, text);
CREATE OR REPLACE FUNCTION public.unfinished_checkout_message_finish(
  p_ledger_id uuid, p_ok boolean, p_reason text DEFAULT NULL, p_provider_message_id text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  m public.unfinished_checkout_messages%ROWTYPE;
BEGIN
  SELECT * INTO m FROM public.unfinished_checkout_messages
   WHERE id = p_ledger_id AND kind = 'host_message' AND state = 'sent' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_ok THEN
    UPDATE public.marketing_messages
       SET status = 'sent', sent_at = now(),
           provider_message_id = COALESCE(provider_message_id, NULLIF(btrim(p_provider_message_id), ''))
     WHERE campaign_id = m.campaign_id AND recipient_ref = m.unfinished_id AND status = 'queued';
    RETURN true;
  END IF;
  UPDATE public.unfinished_checkout_messages
     SET state = 'failed', sent_at = NULL, resume_token_hash = NULL,
         skip_reason = left(COALESCE(p_reason, 'provider_failed'), 60)
   WHERE id = m.id;
  UPDATE public.marketing_messages
     SET status = 'failed', failure_reason = left(COALESCE(p_reason, 'provider_failed'), 60)
   WHERE campaign_id = m.campaign_id AND recipient_ref = m.unfinished_id;
  -- The skipped reminder comes back only while the person is still waiting and unpaid: a record
  -- that paid or closed meanwhile keeps it skipped (S4 test P3-3).
  UPDATE public.unfinished_checkout_messages x
     SET state = 'scheduled', skip_reason = NULL
    FROM public.unfinished_checkouts u
   WHERE x.unfinished_id = m.unfinished_id AND x.state = 'skipped_host_message'
     AND x.skip_reason = 'host_message:' || m.id::text
     AND u.id = x.unfinished_id AND u.status = 'unfinished'
     AND public.unfinished_checkout_paid_order_for(u.id) IS NULL;
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.unfinished_checkout_message_finish(uuid, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_message_finish(uuid, boolean, text, text) TO service_role;

-- An unsubscribe from a "Message all" email (token campaign 'unfinished-message:<ledger id>',
-- signed): its own message row reads 'unsubscribed', exactly like a Blast row. Service role only.
CREATE OR REPLACE FUNCTION public.mkt_unfinished_message_unsubscribed_v1(p_ledger_id uuid)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.marketing_messages mm
     SET status = 'unsubscribed'
    FROM public.unfinished_checkout_messages x
   WHERE x.id = p_ledger_id AND x.kind = 'host_message'
     AND mm.campaign_id = x.campaign_id AND mm.recipient_ref = x.unfinished_id AND mm.channel = 'email'
     AND mm.sent_at IS NOT NULL AND mm.status <> 'unsubscribed';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 12c. The From address a brand's NEXT email campaign uses (the composer's preview). Brand
--      members only; the address and the display name, never the tier, its reason or the mode.
--      Same local part as brandCampaignSender's campaignSenderLocalPart (slug, else name:
--      lower-cased, a-z0-9 only, at most 32 characters); the domain is the identity's.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.biz_brand_sending_address_v1(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_local text;
  v_domain text;
BEGIN
  IF v_uid IS NULL OR p_brand_id IS NULL OR NOT COALESCE(public.biz_is_brand_member_for_read(p_brand_id, v_uid), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(b.name, 'Mingla brand'),
         left(regexp_replace(lower(btrim(COALESCE(NULLIF(b.slug, ''), b.name, ''))), '[^a-z0-9]+', '', 'g'), 32)
    INTO v_name, v_local
    FROM public.brands b WHERE b.id = p_brand_id;
  v_domain := public.mkt_brand_sending_identity_v1(p_brand_id)->>'domain';
  IF v_domain IS NULL OR v_domain NOT IN ('campaigns.usemingla.com', 'updates.usemingla.com') THEN
    v_domain := 'campaigns.usemingla.com';
  END IF;
  RETURN jsonb_build_object(
    'from_display', v_name,
    'from_address', CASE WHEN COALESCE(v_local, '') = '' THEN NULL ELSE v_local || '@' || v_domain END);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 12d. Host "Message all" email that waits (D3: paced and holdable) is resumed by the server.
--      The send path records the wait on the campaign (email_resume_at = when to try again;
--      paced_at / held_at stamped), and the marketing-send minute cron claims due ones and runs the
--      same Message again (the original host, the same request id: nobody gets it twice). A
--      waiting Message is never closed by the "left part way" finalize. D4 cuts are counted on
--      the campaign (event_started_skipped) so the campaign report shows them.
-- MINGLA-INVARIANT: I-MESSAGE-ALL-WAIT-RESUMES | issue #4962 | a Message all email recipient held back by pacing or a hold is sent by a later server pass (mkt_unfinished_resume_claim_v1 from the marketing-send cron), never dropped and never left to the host's client (pg17 suite block MR, Deno suite R-*).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mkt_unfinished_email_wait_v1(
  p_campaign_id uuid, p_reason text, p_next_at timestamptz, p_event_started integer DEFAULT 0)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_rows integer;
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('paced', 'held', 'retry', 'done') THEN
    RAISE EXCEPTION 'unfinished_wait_reason_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_reason <> 'done' AND p_next_at IS NULL THEN
    RAISE EXCEPTION 'unfinished_wait_next_required' USING ERRCODE = '22023';
  END IF;
  UPDATE public.marketing_campaigns c
     SET email_resume_at = CASE WHEN p_reason = 'done' THEN NULL ELSE p_next_at END,
         paced_at = CASE WHEN p_reason = 'paced' THEN COALESCE(c.paced_at, now()) ELSE c.paced_at END,
         held_at = CASE WHEN p_reason = 'held' THEN COALESCE(c.held_at, now())
                        WHEN p_reason = 'paced' THEN NULL ELSE c.held_at END,
         event_started_skipped = GREATEST(c.event_started_skipped, COALESCE(p_event_started, 0)),
         updated_at = now()
    FROM public.marketing_audiences a
   WHERE c.id = p_campaign_id AND c.channel = 'email' AND c.status = 'sending'
     AND a.id = c.audience_id AND a.query_definition->>'kind' = 'unfinished_checkouts';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$fn$;

-- The due ones, oldest first, claimed (SKIP LOCKED) so two cron calls never run the same Message.
-- The claim clears email_resume_at: the run that follows either finishes the Message (finalize),
-- waits again (mkt_unfinished_email_wait_v1) or, out of time, asks for the next minute ('retry').
CREATE OR REPLACE FUNCTION public.mkt_unfinished_resume_claim_v1(p_limit integer DEFAULT 2)
RETURNS TABLE(campaign_id uuid, group_id uuid, account_id uuid, event_id uuid, unfinished_ids uuid[],
              subject text, body text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN QUERY WITH due AS MATERIALIZED (
    SELECT c.id FROM public.marketing_campaigns c
      JOIN public.marketing_audiences a ON a.id = c.audience_id
     WHERE c.channel = 'email' AND c.status = 'sending' AND c.email_resume_at IS NOT NULL
       AND c.email_resume_at <= now() AND a.query_definition->>'kind' = 'unfinished_checkouts'
     ORDER BY c.email_resume_at
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 2), 10))
     FOR UPDATE OF c SKIP LOCKED
  )
  UPDATE public.marketing_campaigns mc SET email_resume_at = NULL, updated_at = now()
    FROM due d, public.marketing_audiences a
   WHERE mc.id = d.id AND a.id = mc.audience_id
  RETURNING mc.id, COALESCE(mc.campaign_group_id, mc.id), mc.account_id,
            NULLIF(a.query_definition->>'event_id', '')::uuid,
            CASE WHEN jsonb_typeof(a.query_definition->'unfinished_ids') = 'array'
                      AND jsonb_array_length(a.query_definition->'unfinished_ids') > 0
                 THEN ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(a.query_definition->'unfinished_ids') x)
                 ELSE NULL END,
            mc.channel_payload->>'subject', mc.channel_payload->>'body_text';
END;
$fn$;

-- Finalize re-emit (body as 20290201004928). New: a Message waiting for pacing or a hold
-- (email_resume_at set) is not closed (the "left part way" sweep in prepare calls this); the
-- server resume clears email_resume_at before its run, so its own finalize closes it as before.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_message_finalize(p_campaign_id uuid)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_sent integer;
  v_tried integer;
  v_status text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.marketing_campaigns c
              WHERE c.id = p_campaign_id AND c.status = 'sending' AND c.email_resume_at IS NOT NULL) THEN
    RETURN 'sending';
  END IF;
  SELECT count(*) FILTER (WHERE state = 'sent'), count(*)
    INTO v_sent, v_tried
    FROM public.unfinished_checkout_messages
   WHERE campaign_id = p_campaign_id AND kind = 'host_message';
  v_status := CASE WHEN v_sent > 0 THEN 'sent' WHEN v_tried > 0 THEN 'failed' ELSE 'cancelled' END;
  UPDATE public.marketing_campaigns
     SET status = v_status, recipient_count = v_sent,
         sent_at = CASE WHEN v_sent > 0 THEN now() ELSE sent_at END,
         failure_reason = CASE v_status WHEN 'sent' THEN NULL WHEN 'failed' THEN 'all_sends_failed'
                                        ELSE 'no_one_to_message' END,
         updated_at = now()
   WHERE id = p_campaign_id AND status = 'sending';
  RETURN v_status;
END;
$fn$;
REVOKE ALL ON FUNCTION public.unfinished_checkout_message_finalize(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_message_finalize(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 13. Grants. Service role: send path + evaluator. Authenticated: host + admin RPCs (each checks
--     the caller itself). anon: nothing.
-- ---------------------------------------------------------------------------
DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.issue_4962_setting(text)', 'public.issue_4962_mode(text)', 'public.mkt_deliverability_config_v1()',
    'public.issue_4962_setting_valid(text, jsonb)',
    'public.mkt_email_deliverable_v1(uuid, text[])', 'public.issue_4962_apply_deliverability_signal(text)',
    'public.mkt_email_engagement_v1(uuid, text[])', 'public.issue_4962_tier_domain(text)',
    'public.issue_4962_derived_tier(uuid)', 'public.mkt_brand_sending_identity_v1(uuid)',
    'public.issue_4962_ramp_allowance(numeric, numeric, numeric)', 'public.issue_4962_baseline(text, text, date)',
    'public.issue_4962_next_hour(timestamptz)', 'public.issue_4962_next_day(timestamptz)',
    'public.issue_4962_campaign_event_start(uuid)',
    'public.issue_4962_brand_pacing_finish(uuid, integer)',
    'public.mkt_pacing_grant_v1(uuid, uuid, text, jsonb, text, text)',
    'public.mkt_pacing_record_v1(text, uuid, text[], text)',
    'public.mkt_pacing_grant_for_emails_v1(uuid, uuid, text, text[], text)',
    'public.issue_4962_people_email_status(uuid, uuid[])',
    'public.mkt_campaign_deliverability_note_v1(uuid, integer, boolean, text)',
    'public.issue_4962_brand_metrics(uuid, timestamptz, timestamptz)', 'public.issue_4962_rule_state(jsonb, jsonb)',
    'public.issue_4962_tier_progress(uuid, timestamptz, timestamptz, boolean)',
    'public.mkt_deliverability_alert_enqueue_v1(text, text, uuid, uuid, jsonb)',
    'public.mkt_reputation_evaluate_v1(timestamptz)',
    'public.mkt_deliverability_alerts_claim_v1(integer)', 'public.mkt_deliverability_alert_done_v1(uuid, boolean, text)',
    'public.mkt_unfinished_message_unsubscribed_v1(uuid)',
    'public.issue_4962_hold_enforced(uuid)',
    'public.mkt_unfinished_email_wait_v1(uuid, text, timestamptz, integer)',
    'public.mkt_unfinished_resume_claim_v1(integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.biz_brand_email_health_v1(uuid)', 'public.biz_campaign_send_progress_v1(uuid)',
    'public.biz_brand_email_list_health_v1(uuid)',
    'public.biz_brand_people_email_status_v1(uuid, uuid[])',
    'public.biz_email_send_pacing_estimate_v1(uuid, integer)',
    'public.biz_campaign_stop_sending_v1(uuid)', 'public.biz_brand_sending_address_v1(uuid)',
    'public.issue_4962_require_admin()',
    'public.admin_set_email_deliverability_setting_v1(text, jsonb, text)',
    'public.admin_list_email_deliverability_settings_v1()',
    'public.admin_promote_shadow_suppressions_v1(text)',
    'public.admin_lift_brand_email_hold_v1(uuid, text, boolean)',
    'public.admin_place_brand_email_hold_v1(uuid, text)',
    'public.admin_exempt_campaign_from_hold_v1(uuid, text)',
    'public.admin_set_brand_sending_tier_v1(uuid, text, text)',
    'public.admin_list_brand_sending_tiers_v1()',
    'public.admin_email_health_overview_v1()',
    'public.admin_brand_email_health_v1(uuid)',
    'public.admin_email_suppression_lookup_v1(text)',
    'public.admin_lift_email_suppression_v1(uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$grants$;
-- Re-emitted functions keep their existing grants (CREATE OR REPLACE); restated for safety.
REVOKE ALL ON FUNCTION public.mkt_reconcile_email_event(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mkt_reconcile_email_event(text) TO service_role;
REVOKE ALL ON FUNCTION public.mkt_ingest_email_event(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mkt_ingest_email_event(text, text, text, jsonb) TO service_role;


-- ---------------------------------------------------------------------------
-- 12b. #4972 combined-audience speed. issue_4273_send_verdict ran once per recipient (with
--      accounts_holding and verified_account_identifiers scanning GoTrue's identities table for
--      every contact), so a 3,000-person combined audience ran far past the 8 s statement limit.
--      issue_4972_send_verdicts gives the same verdict for a whole set in one pass; the single-
--      person function stays for one-row callers. Rules, refusals and reason codes are unchanged
--      (pg17 suite issue_4972_combined_audience_speed proves it row for row against the old body).
--      Plus indexes for the exact expressions the per-row helpers still read.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS marketing_unsubscribes_4972_lower_email_idx
  ON public.marketing_unsubscribes (lower(contact_email));
CREATE INDEX IF NOT EXISTS channel_suppressions_4972_lower_contact_idx
  ON public.channel_suppressions (lower(contact));
CREATE INDEX IF NOT EXISTS channel_suppressions_4972_contact_idx
  ON public.channel_suppressions (contact);
CREATE INDEX IF NOT EXISTS channel_suppressions_4972_user_idx
  ON public.channel_suppressions (user_id) WHERE user_id IS NOT NULL;

-- issue_4273_send_verdict for a whole recipient set in one pass.
-- Input p_rows: [{k, address, brand_person_id, user_id, buyer_email}] (the per-row arguments).
-- Output: one row per input k, verdict 'identity_blocked' | 'contact_match_blocked' | 'send',
-- exactly what issue_4273_send_verdict(p_actor_id, p_brand_id, p_channel, address,
-- brand_person_id, user_id, buyer_email) returns for that row.
CREATE OR REPLACE FUNCTION public.issue_4972_send_verdicts(
  p_actor_id uuid, p_brand_id uuid, p_channel text, p_rows jsonb)
RETURNS TABLE(k text, verdict text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_idents text;
  v_id_holders text;
BEGIN
  -- verified_account_identifiers, for every account at once (same arms, same filters).
  v_idents := $i$
    SELECT v.user_id, 'phone'::text AS kind, v.phone_e164 AS value
      FROM public.verified_phone_identities v
     WHERE v.phone_e164 ~ '^\+[1-9][0-9]{1,14}$'
  $i$;
  -- issue_4273_accounts_holding's GoTrue arm (verified email identities, blank included).
  v_id_holders := $h$ SELECT NULL::uuid AS user_id, NULL::text AS v WHERE false $h$;
  IF to_regclass('auth.identities') IS NOT NULL THEN
    v_idents := v_idents || $i$
    UNION
    SELECT i.user_id, 'email'::text, lower(btrim(i.identity_data->>'email'))
      FROM auth.identities i
     WHERE btrim(coalesce(i.identity_data->>'email', '')) <> ''
       AND (i.provider = 'email' OR lower(coalesce(i.identity_data->>'email_verified', '')) IN ('true', 't'))
    UNION
    SELECT i.user_id, 'phone'::text,
           '+' || regexp_replace(coalesce(i.identity_data->>'phone', u.phone), '[^0-9]', '', 'g')
      FROM auth.identities i JOIN auth.users u ON u.id = i.user_id
     WHERE i.provider = 'phone'
       AND coalesce(i.identity_data->>'phone', u.phone) ~ '^[+]?[1-9][0-9]{1,14}$'
    $i$;
    v_id_holders := $h$
      SELECT i.user_id, lower(btrim(i.identity_data->>'email')) AS v
        FROM auth.identities i
       WHERE i.provider = 'email' OR lower(coalesce(i.identity_data->>'email_verified', '')) IN ('true', 't')
    $h$;
  END IF;

  RETURN QUERY EXECUTE format($q$
  WITH inp AS MATERIALIZED (
    SELECT x->>'k' AS k, x->>'address' AS address,
           NULLIF(x->>'brand_person_id', '')::uuid AS bpid, NULLIF(x->>'user_id', '')::uuid AS uid,
           x->>'buyer_email' AS buyer_email
      FROM jsonb_array_elements(COALESCE($4, '[]'::jsonb)) x
  ), meth AS MATERIALIZED (
    SELECT CASE $3 WHEN 'sms' THEN 'phone' ELSE 'email' END AS m
  ), brand AS MATERIALIZED (
    SELECT b.account_id FROM public.brands b WHERE b.id = $2
  ), cat AS MATERIALIZED (
    -- can_send('marketing_blast'): the category gate and the suppression scope it reads.
    SELECT (n.key IS NOT NULL AND n.active IS TRUE AND ($3 = ANY(n.default_channels)) IS NOT FALSE) AS ok,
           CASE WHEN n.is_transactional THEN 'transactional' ELSE 'marketing' END AS scope
      FROM (SELECT 1) one LEFT JOIN public.notification_categories n ON n.key = 'marketing_blast'
  ), bo AS MATERIALIZED (
    SELECT lower(btrim(o.buyer_email)) AS e, o.buyer_user_id, o.buyer_phone_e164 AS ph
      FROM public.orders o JOIN public.events e ON e.id = o.event_id
     WHERE e.brand_id = $2 AND o.buyer_email IS NOT NULL
       AND lower(btrim(o.buyer_email)) IN (SELECT i.buyer_email FROM inp i WHERE i.buyer_email IS NOT NULL)
  ), known AS MATERIALIZED (
    SELECT DISTINCT z.k, z.uid FROM (
      SELECT i.k, i.uid FROM inp i WHERE i.uid IS NOT NULL
      UNION ALL
      SELECT i.k, bp.linked_user_id FROM inp i JOIN public.brand_people bp ON bp.id = i.bpid
       WHERE bp.linked_user_id IS NOT NULL
      UNION ALL
      SELECT i.k, o.buyer_user_id FROM inp i JOIN bo o ON o.e = i.buyer_email
       WHERE o.buyer_user_id IS NOT NULL
    ) z
  ), idents AS MATERIALIZED (%1$s
  ), kidents AS MATERIALIZED (
    SELECT DISTINCT d.user_id, d.kind, d.value FROM idents d WHERE d.user_id IN (SELECT kn.uid FROM known kn)
  ), contacts AS MATERIALIZED (
    -- issue_4273_send_verdict's contact list ("c|v", read back with split_part).
    SELECT DISTINCT z.k, z.c, split_part(z.v, '|', 1) AS v FROM (
      SELECT i.k, $3 AS c, i.address AS v FROM inp i
      UNION ALL
      SELECT i.k, CASE m.channel WHEN 'phone' THEN 'sms' ELSE 'email' END, m.normalized_value
        FROM inp i JOIN public.brand_person_contact_methods m
          ON m.brand_person_id = i.bpid AND m.brand_id = $2
       WHERE m.record_state = 'active' AND m.channel IN ('phone', 'email')
      UNION ALL
      SELECT i.k, 'email', i.buyer_email FROM inp i WHERE i.buyer_email IS NOT NULL
      UNION ALL
      SELECT i.k, 'sms', btrim(o.ph) FROM inp i JOIN bo o ON o.e = i.buyer_email
       WHERE btrim(COALESCE(o.ph, '')) <> ''
      UNION ALL
      SELECT kn.k, CASE d.kind WHEN 'phone' THEN 'sms' ELSE 'email' END, d.value
        FROM known kn JOIN kidents d ON d.user_id = kn.uid WHERE d.kind IN ('phone', 'email')
    ) z WHERE z.v IS NOT NULL
  ), email_contacts AS MATERIALIZED (
    SELECT DISTINCT c.k, lower(btrim(c.v)) AS e FROM contacts c WHERE c.c <> 'sms'
  ), email_users AS MATERIALIZED (
    -- issue_4273_accounts_holding's auth.users arm: the account's email is a verified identity.
    SELECT u.id, u.email::text AS e FROM auth.users u
     WHERE u.email IN (SELECT ec.e FROM email_contacts ec)
  ), verified_email_users AS MATERIALIZED (
    SELECT eu.id, eu.e FROM email_users eu
     WHERE (eu.id, eu.e) IN (SELECT d.user_id, d.value FROM idents d WHERE d.kind = 'email')
  ), id_holders AS MATERIALIZED (%2$s
  ), holders AS MATERIALIZED (
    -- issue_4273_accounts_holding, plus Book people with the contact.
    SELECT DISTINCT z.k, z.uid FROM (
      SELECT c.k, v.user_id AS uid FROM contacts c JOIN public.verified_phone_identities v ON v.phone_e164 = c.v
       WHERE c.c = 'sms'
      UNION ALL
      SELECT ec.k, vu.id FROM email_contacts ec JOIN verified_email_users vu ON vu.e = ec.e
      UNION ALL
      SELECT ec.k, h.user_id FROM email_contacts ec JOIN id_holders h ON h.v = ec.e
      UNION ALL
      SELECT c.k, bp.linked_user_id FROM contacts c
        JOIN public.brand_person_contact_methods m ON m.brand_id = $2 AND m.record_state = 'active'
         AND m.channel = CASE c.c WHEN 'sms' THEN 'phone' ELSE 'email' END AND m.normalized_value = c.v
        JOIN public.brand_people bp ON bp.id = m.brand_person_id
    ) z WHERE z.uid IS NOT NULL
  ), matched AS MATERIALIZED (
    SELECT h.k, h.uid FROM holders h
     WHERE NOT EXISTS (SELECT 1 FROM known kn WHERE kn.k = h.k AND kn.uid = h.uid)
  ), users AS MATERIALIZED (
    SELECT kn.uid FROM known kn UNION SELECT mt.uid FROM matched mt
  ), uidents AS MATERIALIZED (
    SELECT DISTINCT d.user_id, d.kind, d.value FROM idents d WHERE d.user_id IN (SELECT u.uid FROM users u)
  ), addrs AS MATERIALIZED (
    SELECT c.v FROM contacts c WHERE c.c = $3
    UNION
    SELECT d.value FROM uidents d, meth WHERE d.kind = meth.m AND d.user_id IN (SELECT mt.uid FROM matched mt)
  ), addr_bad AS MATERIALIZED (
    -- issue_4273_address_denied, the parts that read the address (and can_send's category gate).
    SELECT a.v FROM addrs a, cat
     WHERE NOT cat.ok
        OR EXISTS (SELECT 1 FROM public.marketing_unsubscribes u
                    WHERE u.channel IN ($3, 'all')
                      AND (($3 = 'email' AND lower(u.contact_email) = lower(a.v))
                           OR ($3 = 'sms' AND u.contact_phone = a.v))
                      AND (u.scope = 'global' OR (u.scope = 'brand' AND u.brand_id = $2)
                           OR (u.scope = 'account' AND u.account_id = (SELECT b.account_id FROM brand b))))
        OR EXISTS (SELECT 1 FROM public.channel_suppressions s
                    WHERE s.channel = $3 AND s.scope IN ('marketing', 'all') AND lower(s.contact) = lower(a.v))
        OR ($3 IN ('email', 'sms') AND EXISTS (
              SELECT 1 FROM public.channel_suppressions s
               WHERE s.channel = $3 AND s.scope IN (cat.scope, 'all')
                 AND (s.contact = lower(a.v) OR s.contact = a.v)))
  ), user_bad AS MATERIALIZED (
    -- issue_4273_address_denied, the parts that read the account (suppression, can_send).
    SELECT u.uid FROM users u, cat
     WHERE EXISTS (SELECT 1 FROM public.channel_suppressions s
                    WHERE s.channel = $3 AND s.scope IN ('marketing', 'all') AND s.user_id = u.uid)
        OR EXISTS (SELECT 1 FROM public.notification_channel_prefs p
                    WHERE p.user_id = u.uid AND p.category_key = 'marketing_blast' AND p.channel = $3
                      AND p.enabled = false)
        OR ($3 IN ('email', 'sms') AND EXISTS (
              SELECT 1 FROM public.channel_suppressions s
               WHERE s.channel = $3 AND s.scope IN (cat.scope, 'all') AND s.user_id = u.uid))
  ), first_ident AS MATERIALIZED (
    SELECT d.user_id, min(d.value) AS v FROM uidents d, meth WHERE d.kind = meth.m GROUP BY d.user_id
  ), fg_bad AS MATERIALIZED (
    -- issue_4273_follow_gate_ok is false: follows this brand and biz_brand_follow_channel_ok is false.
    SELECT bf.user_id AS uid FROM public.brand_follows bf
     WHERE bf.brand_id = $2 AND bf.user_id IN (SELECT u.uid FROM users u)
       AND ($3 IS NULL OR $3 NOT IN ('push', 'email', 'sms')
         OR (bf.muted_until IS NOT NULL AND bf.muted_until > now())
         OR EXISTS (SELECT 1 FROM public.brand_follow_channel_prefs p
                     WHERE p.user_id = bf.user_id AND p.brand_id = $2 AND p.channel = $3
                       AND p.enabled IS NOT TRUE)
         OR ($3 IN ('email', 'sms') AND EXISTS (
               SELECT 1 FROM first_ident fi JOIN public.marketing_unsubscribes u
                 ON u.channel IN ($3, 'all')
                AND (($3 = 'email' AND lower(u.contact_email) = lower(fi.v))
                     OR ($3 = 'sms' AND u.contact_phone = fi.v))
                AND (u.scope = 'global' OR (u.scope = 'brand' AND u.brand_id = $2)
                     OR (u.scope = 'account' AND u.account_id = (SELECT b.account_id FROM brand b)))
               WHERE fi.user_id = bf.user_id)))
  ), blocked AS MATERIALIZED (
    SELECT DISTINCT CASE WHEN b.blocker_id = $1 THEN b.blocked_id ELSE b.blocker_id END AS uid
      FROM public.blocked_users b WHERE b.blocker_id = $1 OR b.blocked_id = $1
  ), refused_user AS MATERIALIZED (
    SELECT b.uid FROM blocked b UNION SELECT f.uid FROM fg_bad f
  ), method_contact AS MATERIALIZED (
    SELECT DISTINCT c.k FROM contacts c WHERE c.c = $3
  ), identity_blocked AS MATERIALIZED (
    -- Known identities refused (blocked, follow gate, account), the Book row withheld or
    -- suppressed, or one of the contacts on this method denied.
    SELECT kn.k FROM known kn JOIN refused_user r ON r.uid = kn.uid
    UNION
    SELECT i.k FROM inp i JOIN public.brand_person_contact_methods m
        ON m.brand_person_id = i.bpid AND m.brand_id = $2 AND m.record_state = 'active'
       AND m.marketing_consent_state = 'withheld'
      JOIN meth ON m.channel = meth.m
    UNION
    SELECT i.k FROM inp i JOIN public.brand_person_channel_suppressions s
        ON s.brand_person_id = i.bpid AND s.channel = $3 AND s.lifted_at IS NULL AND s.scope IN ('marketing', 'all')
    UNION
    SELECT c.k FROM contacts c JOIN addr_bad a ON a.v = c.v WHERE c.c = $3
    UNION
    SELECT kn.k FROM known kn JOIN user_bad ub ON ub.uid = kn.uid JOIN method_contact mc ON mc.k = kn.k
  ), method_holders AS MATERIALIZED (
    SELECT DISTINCT d.user_id FROM uidents d, meth WHERE d.kind = meth.m
  ), bad_book AS MATERIALIZED (
    SELECT DISTINCT m.normalized_value AS v FROM public.brand_person_contact_methods m, meth
     WHERE m.brand_id = $2 AND m.channel = meth.m AND m.record_state = 'active'
       AND m.normalized_value IN (SELECT i.address FROM inp i)
       AND (m.marketing_consent_state = 'withheld' OR EXISTS (
         SELECT 1 FROM public.brand_person_channel_suppressions s
          WHERE s.brand_person_id = m.brand_person_id AND s.channel = $3
            AND s.lifted_at IS NULL AND s.scope IN ('marketing', 'all')))
  ), match_blocked AS MATERIALIZED (
    -- Another account holding one of the contacts is refused, or the address is withheld or
    -- suppressed on any Book row of this brand.
    SELECT mt.k FROM matched mt JOIN refused_user r ON r.uid = mt.uid
    UNION
    SELECT mt.k FROM matched mt JOIN uidents d ON d.user_id = mt.uid JOIN meth ON d.kind = meth.m
      JOIN addr_bad a ON a.v = d.value
    UNION
    SELECT mt.k FROM matched mt JOIN user_bad ub ON ub.uid = mt.uid JOIN method_holders mh ON mh.user_id = mt.uid
    UNION
    SELECT i.k FROM inp i JOIN bad_book b ON b.v = i.address
  )
  SELECT i.k,
    CASE WHEN i.k IN (SELECT ib.k FROM identity_blocked ib) THEN 'identity_blocked'
         WHEN i.k IN (SELECT mb.k FROM match_blocked mb) THEN 'contact_match_blocked'
         ELSE 'send' END
    FROM inp i
  $q$, v_idents, v_id_holders) USING p_actor_id, p_brand_id, p_channel, p_rows;
END;
$fn$;
REVOKE ALL ON FUNCTION public.issue_4972_send_verdicts(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4972_send_verdicts(uuid, uuid, text, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 13. #4972 reach parity with the send's deliverability guard. Bodies are 20290304004962's
--     (applied; never edited) plus one suppression term each: while suppression_mode is 'on',
--     an email address the send skips (private.issue_4962_email_suppression_reason, enforced
--     rows only) is not reachable and its reason reads 'undeliverable' ("can't receive email";
--     a complaint reads 'unsubscribed'). Off or shadow: output identical to 20290304004962.
--     Signatures and return shapes unchanged (CREATE OR REPLACE).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4273_decided_people(p_actor_id uuid, p_brand_id uuid, p_sources jsonb, p_channel text)
 RETURNS TABLE(person_key text, subject text, brand_person_id uuid, user_id uuid, ring text, buyer_key text, contact_method_id uuid, normalized_contact text, allowed boolean, reason text, consent_reason text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- #4764 C6 invitee consent

  WITH identities AS MATERIALIZED (
    SELECT DISTINCT ON (i.node) i.* FROM public.issue_4273_combined_identities(p_brand_id, p_sources) i
     ORDER BY i.node, i.source_key
  ), decided AS MATERIALIZED (
    SELECT i.person_key, i.node, i.subject, i.brand_person_id, i.user_id, i.ring, i.buyer_key, i.buyer_email,
      d.contact_method_id, d.normalized_contact, d.reason AS raw_reason,
      public.issue_4273_follow_gate_ok(i.user_id, p_brand_id, p_channel) AS follow_ok,
      COALESCE(d.allowed, false) AS contact_ok,
      CASE WHEN i.subject = 'book' THEN 0 WHEN i.subject = 'circle' THEN 1 ELSE 2 END AS subject_rank,
      i.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.blocked_users bu WHERE
        (bu.blocker_id = p_actor_id AND bu.blocked_id = i.user_id) OR
        (bu.blocker_id = i.user_id AND bu.blocked_id = p_actor_id)) AS blocked
    FROM identities i
    LEFT JOIN LATERAL (
      SELECT a.contact_method_id, a.normalized_contact, a.allowed, a.reason
        FROM public.biz_brand_person_authorized_contact_v2(p_brand_id, i.brand_person_id, p_channel,
          CASE WHEN public.issue_4764_invitee_blast_allows(p_brand_id, i.brand_person_id, i.source_key)
               THEN 'offering_invitation' ELSE 'marketing_blast' END) a
       WHERE i.subject = 'book'
      UNION ALL
      SELECT NULL::uuid, c.normalized_contact, c.allowed, c.reason
        FROM public.issue_1778_circle_authorized_contact(p_brand_id, i.user_id, p_channel) c
       WHERE i.subject = 'circle'
      UNION ALL
      SELECT NULL::uuid, b.normalized_contact, b.allowed, b.reason
        FROM public.issue_4273_buyer_contact_decision(p_brand_id, i.buyer_email, i.buyer_phone, p_channel) b
       WHERE i.subject = 'buyer'
    ) d ON true
  ), marked AS MATERIALIZED (
    SELECT d.*,
      (d.normalized_contact IS NOT NULL AND NOT d.contact_ok)
        OR d.raw_reason = 'consent_missing' OR NOT d.follow_ok AS denied,
      bool_or((d.normalized_contact IS NOT NULL AND NOT d.contact_ok)
        OR d.raw_reason = 'consent_missing' OR NOT d.follow_ok) OVER w AS person_denied,
      bool_or(d.blocked) OVER w AS person_blocked,
      count(*) FILTER (WHERE d.subject = 'book' AND d.normalized_contact IS NOT NULL) OVER w AS book_contacts,
      row_number() OVER (PARTITION BY d.person_key ORDER BY
        (d.normalized_contact IS NOT NULL AND ((NOT d.contact_ok) OR NOT d.follow_ok)) DESC,
        (d.normalized_contact IS NOT NULL) DESC, d.subject_rank, d.node) AS rn
    FROM decided d
    WINDOW w AS (PARTITION BY d.person_key)
  ), recipients AS MATERIALIZED (
    SELECT m.*, NOT m.person_denied AND m.contact_ok AND m.normalized_contact IS NOT NULL AS pre_allowed
      FROM marked m
     WHERE NOT m.person_blocked
       AND (CASE WHEN m.person_denied OR m.book_contacts = 0 THEN m.rn = 1
                 ELSE m.subject = 'book' AND m.normalized_contact IS NOT NULL END)
  ), undeliverable AS MATERIALIZED (
    -- #4972: the send's deliverability guard (mkt_email_deliverable_v1, enforced only while
    -- suppression_mode is 'on'): an email address with an active suppression is skipped.
    -- 'complaint' reads as unsubscribed (I-HOST-NEVER-SEES-COMPLAINER); every other reason
    -- reads 'undeliverable' ("can't receive email"). Off or shadow: no rows, so every
    -- output below is exactly 20290304004962's.
    SELECT r.normalized_contact,
      CASE WHEN x.reason = 'complaint' THEN 'unsubscribed' ELSE 'undeliverable' END AS reason
      FROM (SELECT DISTINCT r0.normalized_contact FROM recipients r0
             WHERE p_channel = 'email' AND r0.normalized_contact IS NOT NULL
               AND public.issue_4962_mode('suppression_mode') = 'on') r
      CROSS JOIN LATERAL (SELECT private.issue_4962_email_suppression_reason(r.normalized_contact, p_brand_id, false) AS reason) x
     WHERE x.reason IS NOT NULL
  ), verdict_set AS MATERIALIZED (
    -- #4972: the send's own verdict for every recipient the quote would price, in one pass
    -- (issue_4972_send_verdicts = issue_4273_send_verdict row for row, same arguments).
    SELECT v.k, v.verdict FROM public.issue_4972_send_verdicts(p_actor_id, p_brand_id, p_channel,
      (SELECT jsonb_agg(jsonb_build_object('k', r.node, 'address', r.normalized_contact,
                 'brand_person_id', CASE WHEN r.subject = 'book' THEN r.brand_person_id END,
                 'user_id', r.user_id,
                 'buyer_email', CASE WHEN r.subject = 'buyer' THEN r.buyer_email END))
         FROM recipients r WHERE r.pre_allowed)) v
  ), verdicts AS MATERIALIZED (
    -- #4273 (Seth, 2026-11-06: honest counts over hiding contact-match
    -- refusals): the send's own verdict, with the send's own arguments, for
    -- every recipient the quote would price. Refused reads as an ordinary
    -- suppression; no reason says a contact matched.
    SELECT r.*,
      r.pre_allowed AND vs.verdict IS NOT DISTINCT FROM 'send'
        AND NOT EXISTS (SELECT 1 FROM undeliverable u WHERE u.normalized_contact = r.normalized_contact)
        AS final_allowed,
      (SELECT u.reason FROM undeliverable u WHERE u.normalized_contact = r.normalized_contact) AS undeliverable_reason
      FROM recipients r LEFT JOIN verdict_set vs ON vs.k = r.node
  )
  SELECT DISTINCT ON (
    CASE WHEN r.normalized_contact IS NOT NULL
         THEN 'a:' || lower(r.normalized_contact) ELSE 'n:' || r.node END)
    r.person_key, r.subject, r.brand_person_id, r.user_id, r.ring, r.buyer_key,
    CASE WHEN r.normalized_contact IS NULL THEN NULL ELSE r.contact_method_id END,
    r.normalized_contact, r.final_allowed,
    CASE
      WHEN r.normalized_contact IS NULL THEN 'channel_unavailable'
      WHEN r.final_allowed THEN 'allowed'
      WHEN r.raw_reason IN ('suppressed', 'can_send_denied', 'delivery_denied') THEN r.raw_reason
      ELSE 'suppressed'
    END,
    -- #4962: why this person can or cannot get this method, for the Blast list.
    CASE
      WHEN r.final_allowed THEN 'ok'
      WHEN r.undeliverable_reason IS NOT NULL THEN r.undeliverable_reason
      WHEN r.normalized_contact IS NULL AND r.raw_reason = 'consent_missing' THEN 'withheld'
      WHEN r.normalized_contact IS NULL THEN 'no_contact'
      WHEN EXISTS (SELECT 1 FROM public.brand_person_contact_methods m
                    WHERE m.brand_id = p_brand_id AND m.record_state = 'active'
                      AND m.channel = CASE p_channel WHEN 'sms' THEN 'phone' ELSE 'email' END
                      AND m.marketing_consent_state = 'withheld'
                      AND (m.brand_person_id = r.brand_person_id
                           OR m.normalized_value = r.normalized_contact)) THEN 'withheld'
      ELSE 'unsubscribed'
    END
  FROM verdicts r
  ORDER BY
    CASE WHEN r.normalized_contact IS NOT NULL
         THEN 'a:' || lower(r.normalized_contact) ELSE 'n:' || r.node END,
    r.final_allowed, r.subject_rank, r.node
$function$;
ALTER FUNCTION public.issue_4273_decided_people(uuid, uuid, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_4273_decided_people(uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4273_decided_people(uuid, uuid, jsonb, text) TO service_role;
COMMENT ON FUNCTION public.issue_4273_decided_people(uuid, uuid, jsonb, text) IS
  '#4273: one row per recipient for one email or SMS method. Every recipient the quote would price is judged by issue_4273_send_verdict''s rules with the send''s own arguments (#4972: in one pass, issue_4972_send_verdicts), so the quote never prices a text the send will refuse; a refusal reads as suppressed with no reason (Seth, 2026-11-06: honest counts over hiding contact-match refusals). #4962: consent_reason says ok, withheld (said no to marketing), no_contact or unsubscribed, for the Blast list. #4972: with suppression_mode on, an email address the send''s deliverability guard skips is not allowed and reads undeliverable (a complaint reads unsubscribed).';


CREATE OR REPLACE FUNCTION private.issue_4962_send_reasons(p_brand_id uuid, p_actor_id uuid, p_source text)
RETURNS TABLE(person_key text, user_id uuid, channel text, normalized_contact text, allowed boolean,
  consent_reason text, kept boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE v_idents text;
  -- #4972: the send's deliverability guard is enforced only while suppression_mode is 'on'.
  v_supp_on boolean := public.issue_4962_mode('suppression_mode') = 'on';
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('brand_buyers', 'followers') THEN
    RAISE EXCEPTION 'issue_4962_send_reasons_source' USING ERRCODE = '22023';
  END IF;
  -- verified_account_identifiers, for every account at once. GoTrue's
  -- identities table is read only where it exists (it does not in the CI image),
  -- exactly as verified_account_identifiers and issue_4273_accounts_holding do.
  v_idents := $i$
    SELECT v.user_id, 'phone'::text AS kind, v.phone_e164 AS value
      FROM public.verified_phone_identities v
     WHERE v.phone_e164 ~ '^\+[1-9][0-9]{1,14}$'
  $i$;
  IF to_regclass('auth.identities') IS NOT NULL THEN
    v_idents := v_idents || $i$
    UNION
    SELECT i.user_id, 'email', lower(btrim(i.identity_data->>'email'))
      FROM auth.identities i
     WHERE btrim(coalesce(i.identity_data->>'email', '')) <> ''
       AND (i.provider = 'email' OR lower(coalesce(i.identity_data->>'email_verified', '')) IN ('true', 't'))
    UNION
    SELECT i.user_id, 'phone', '+' || regexp_replace(coalesce(i.identity_data->>'phone', u.phone), '[^0-9]', '', 'g')
      FROM auth.identities i JOIN auth.users u ON u.id = i.user_id
     WHERE i.provider = 'phone'
       AND coalesce(i.identity_data->>'phone', u.phone) ~ '^[+]?[1-9][0-9]{1,14}$'
    $i$;
  END IF;

  RETURN QUERY EXECUTE format($q$
  WITH chans AS (
    SELECT c.ch, c.ch_method,
      EXISTS (SELECT 1 FROM public.notification_categories n WHERE n.key = 'marketing_blast'
               AND n.active IS TRUE AND c.ch = ANY(n.default_channels)) AS cat_ok
      FROM (VALUES ('email', 'email'), ('sms', 'phone')) c(ch, ch_method)
  ), brand AS MATERIALIZED (
    SELECT b.account_id FROM public.brands b WHERE b.id = $1
  ), ids AS MATERIALIZED (
    SELECT DISTINCT ON (i.node) i.person_key, i.node, i.subject, i.user_id, i.buyer_email, i.buyer_phone
      FROM public.issue_4273_combined_identities($1, jsonb_build_array($3)) i
     WHERE i.subject IN ('buyer', 'circle')
     ORDER BY i.node, i.source_key
  ), brand_orders AS MATERIALIZED (
    SELECT lower(btrim(o.buyer_email)) AS email, o.buyer_user_id,
      btrim(COALESCE(o.buyer_phone_e164, '')) AS phone,
      o.payment_status IN ('paid', 'partial_refund') AS paid
      FROM public.orders o JOIN public.events e ON e.id = o.event_id
     WHERE e.brand_id = $1 AND btrim(COALESCE(o.buyer_email, '')) <> ''
  ), idents AS NOT MATERIALIZED (%s
  ), unsub AS MATERIALIZED (
    -- issue_4273_address_denied / follow_channel_ok: an unsubscribe on the address.
    SELECT DISTINCT c.ch, CASE c.ch WHEN 'email' THEN lower(u.contact_email) ELSE u.contact_phone END AS v
      FROM public.marketing_unsubscribes u CROSS JOIN chans c
     WHERE u.channel IN (c.ch, 'all')
       AND CASE c.ch WHEN 'email' THEN u.contact_email ELSE u.contact_phone END IS NOT NULL
       AND (u.scope = 'global' OR (u.scope = 'brand' AND u.brand_id = $1)
            OR (u.scope = 'account' AND u.account_id = (SELECT b.account_id FROM brand b)))
  ), email_unsub AS MATERIALIZED (
    -- issue_4273_buyer_contact_decision: the buyer's email unsubscribed from this method.
    SELECT DISTINCT c.ch, lower(u.contact_email) AS e
      FROM public.marketing_unsubscribes u CROSS JOIN chans c
     WHERE u.channel IN (c.ch, 'all') AND u.contact_email IS NOT NULL
       AND (u.scope = 'global' OR (u.scope = 'brand' AND u.brand_id = $1))
  ), supp AS MATERIALIZED (
    SELECT DISTINCT s.channel AS ch, lower(s.contact) AS v
      FROM public.channel_suppressions s
     WHERE s.scope IN ('marketing', 'all') AND s.contact IS NOT NULL
  ), user_bad AS MATERIALIZED (
    -- can_send for an account: switched marketing off, or suppressed by account.
    SELECT s.channel AS ch, s.user_id AS uid FROM public.channel_suppressions s
     WHERE s.scope IN ('marketing', 'all') AND s.user_id IS NOT NULL
    UNION
    SELECT p.channel, p.user_id FROM public.notification_channel_prefs p
     WHERE p.category_key = 'marketing_blast' AND p.enabled = false
  ), addr_bad AS MATERIALIZED (
    SELECT u.ch, u.v FROM unsub u UNION SELECT s.ch, s.v FROM supp s
  ), known AS MATERIALIZED (
    SELECT i.node, i.user_id AS uid FROM ids i WHERE i.user_id IS NOT NULL
    UNION
    SELECT i.node, o.buyer_user_id FROM ids i JOIN brand_orders o ON o.email = i.buyer_email
     WHERE o.buyer_user_id IS NOT NULL
  ), known_idents AS MATERIALIZED (
    SELECT DISTINCT d.user_id, d.kind, d.value FROM idents d WHERE d.user_id IN (SELECT k.uid FROM known k)
  ), circle_contact AS MATERIALIZED (
    -- issue_1778_circle_authorized_contact: an account's first verified address per method.
    SELECT d.user_id, d.kind, min(d.value) AS v FROM known_idents d GROUP BY d.user_id, d.kind
  ), exits AS MATERIALIZED (
    SELECT DISTINCT x.user_id FROM public.brand_circle_exits x
     WHERE x.brand_id = $1 AND (x.visibility_exited_at IS NOT NULL OR x.delivery_exited_at IS NOT NULL)
  ), rows0 AS MATERIALIZED (
    SELECT i.person_key, i.node, i.subject, i.user_id AS uid, i.buyer_email AS email, c.ch, c.ch_method, c.cat_ok,
      CASE WHEN i.subject = 'circle' THEN cc.v
        WHEN c.ch = 'email' THEN NULLIF(lower(btrim(i.buyer_email)), '')
        ELSE CASE WHEN btrim(COALESCE(i.buyer_phone, '')) ~ '^\+[1-9][0-9]{6,14}$' THEN btrim(i.buyer_phone) END
      END AS contact
      FROM ids i CROSS JOIN chans c
      LEFT JOIN circle_contact cc ON i.subject = 'circle' AND cc.user_id = i.user_id AND cc.kind = c.ch_method
  ), node_contacts AS MATERIALIZED (
    -- issue_4273_send_verdict's contact list for a buyer.
    SELECT DISTINCT x.node, x.cc, x.cv, lower(btrim(x.cv)) AS cv_folded, lower(x.cv) AS cv_lower FROM (
      SELECT i.node, 'email'::text AS cc, i.buyer_email AS cv FROM ids i WHERE i.buyer_email IS NOT NULL
      UNION ALL
      SELECT i.node, 'sms', o.phone FROM ids i JOIN brand_orders o ON o.email = i.buyer_email WHERE o.phone <> ''
      UNION ALL
      SELECT k.node, CASE d.kind WHEN 'phone' THEN 'sms' ELSE 'email' END, d.value
        FROM known k JOIN known_idents d ON d.user_id = k.uid WHERE d.kind IN ('phone', 'email')
    ) x WHERE x.cv IS NOT NULL
  ), holders AS MATERIALIZED (
    -- Who holds each contact: issue_4273_accounts_holding (verified email
    -- identities, verified phones) and Book people with that contact.
    SELECT 'email'::text AS cc, d.value AS v, d.user_id AS uid, true AS folded FROM idents d
     WHERE d.kind = 'email' AND d.value IN (SELECT nc.cv_folded FROM node_contacts nc WHERE nc.cc = 'email')
    UNION
    SELECT 'sms', v.phone_e164, v.user_id, false FROM public.verified_phone_identities v
     WHERE v.phone_e164 IN (SELECT nc.cv FROM node_contacts nc WHERE nc.cc = 'sms')
    UNION
    SELECT CASE m.channel WHEN 'phone' THEN 'sms' ELSE 'email' END, m.normalized_value, bp.linked_user_id, false
      FROM public.brand_person_contact_methods m
      JOIN public.brand_people bp ON bp.id = m.brand_person_id
     WHERE m.brand_id = $1 AND m.record_state = 'active' AND m.channel IN ('email', 'phone')
       AND bp.linked_user_id IS NOT NULL
       AND m.normalized_value IN (SELECT nc.cv FROM node_contacts nc)
  ), users AS MATERIALIZED (
    SELECT k.uid FROM known k UNION SELECT h.uid FROM holders h
  ), user_idents AS MATERIALIZED (
    SELECT DISTINCT d.user_id, d.kind, d.value FROM idents d WHERE d.user_id IN (SELECT u.uid FROM users u)
  ), first_ident AS MATERIALIZED (
    -- biz_brand_follow_channel_ok reads an account's first verified address per method.
    SELECT d.user_id, c.ch, CASE c.ch WHEN 'email' THEN lower(min(d.value)) ELSE min(d.value) END AS v
      FROM user_idents d JOIN chans c ON c.ch_method = d.kind
     GROUP BY d.user_id, c.ch
  ), fg_bad AS MATERIALIZED (
    -- issue_4273_follow_gate_ok is false: follows this brand, and muted, the
    -- method switched off, or its first verified address unsubscribed.
    SELECT bf.user_id AS uid, c.ch
      FROM public.brand_follows bf CROSS JOIN chans c
     WHERE bf.brand_id = $1 AND bf.user_id IN (SELECT u.uid FROM users u)
       AND ((bf.muted_until IS NOT NULL AND bf.muted_until > now())
         OR EXISTS (SELECT 1 FROM public.brand_follow_channel_prefs p
                     WHERE p.user_id = bf.user_id AND p.brand_id = $1 AND p.channel = c.ch
                       AND p.enabled IS NOT TRUE)
         OR EXISTS (SELECT 1 FROM first_ident fi JOIN unsub u ON u.ch = fi.ch AND u.v = fi.v
                     WHERE fi.user_id = bf.user_id AND fi.ch = c.ch))
  ), blocked AS MATERIALIZED (
    SELECT DISTINCT CASE WHEN b.blocker_id = $2 THEN b.blocked_id ELSE b.blocker_id END AS uid
      FROM public.blocked_users b WHERE b.blocker_id = $2 OR b.blocked_id = $2
  ), bad_order_phones AS MATERIALIZED (
    SELECT DISTINCT o.email, o.phone FROM brand_orders o
     WHERE o.paid AND o.phone <> ''
       AND EXISTS (SELECT 1 FROM addr_bad a WHERE a.ch = 'sms' AND a.v = lower(o.phone))
  ), decided AS MATERIALIZED (
    SELECT r.*,
      r.contact IS NOT NULL AND r.cat_ok
        AND NOT EXISTS (SELECT 1 FROM addr_bad a WHERE a.ch = r.ch AND a.v = lower(r.contact))
        AND CASE WHEN r.subject = 'circle' THEN
          -- issue_1778_circle_authorized_contact: left the circle, or can_send for the account.
          NOT EXISTS (SELECT 1 FROM exits x WHERE x.user_id = r.uid)
          AND NOT EXISTS (SELECT 1 FROM user_bad ub WHERE ub.uid = r.uid AND ub.ch = r.ch)
        ELSE
          -- issue_4273_buyer_contact_decision.
          NOT EXISTS (SELECT 1 FROM email_unsub eu WHERE eu.ch = r.ch AND eu.e = r.email)
          AND NOT (r.ch = 'sms' AND EXISTS (
            SELECT 1 FROM bad_order_phones bo WHERE bo.email = r.email AND bo.phone <> r.contact))
        END
        AS contact_ok,
      NOT EXISTS (SELECT 1 FROM fg_bad f WHERE f.uid = r.uid AND f.ch = r.ch) AS follow_ok,
      r.uid IS NOT NULL AND EXISTS (SELECT 1 FROM blocked b WHERE b.uid = r.uid) AS is_blocked
      FROM rows0 r
  ), marked AS MATERIALIZED (
    SELECT d.*,
      bool_or((d.contact IS NOT NULL AND NOT d.contact_ok) OR NOT d.follow_ok)
        OVER (PARTITION BY d.person_key, d.ch) AS person_denied,
      bool_or(d.is_blocked) OVER (PARTITION BY d.person_key, d.ch) AS person_blocked,
      row_number() OVER (PARTITION BY d.person_key, d.ch ORDER BY
        (d.contact IS NOT NULL AND ((NOT d.contact_ok) OR NOT d.follow_ok)) DESC,
        (d.contact IS NOT NULL) DESC, d.node) AS rn
      FROM decided d
  ), recipients AS MATERIALIZED (
    SELECT m.*, NOT m.person_denied AND m.contact_ok AND m.contact IS NOT NULL AS pre_allowed
      FROM marked m WHERE NOT m.person_blocked AND m.rn = 1
  ), matched AS MATERIALIZED (
    -- Accounts other than the buyer's own holding one of the buyer's contacts.
    SELECT x.node, x.ch, x.uid FROM (
      SELECT r.node, r.ch, h.uid
        FROM recipients r
        JOIN node_contacts nc ON nc.node = r.node
        JOIN holders h ON h.folded AND h.cc = nc.cc AND h.v = nc.cv_folded
       WHERE r.pre_allowed
      UNION
      SELECT r.node, r.ch, h.uid
        FROM recipients r
        JOIN node_contacts nc ON nc.node = r.node
        JOIN holders h ON NOT h.folded AND h.cc = nc.cc AND h.v = nc.cv
       WHERE r.pre_allowed
    ) x
     WHERE NOT EXISTS (SELECT 1 FROM known k WHERE k.node = x.node AND k.uid = x.uid)
  ), user_denied AS MATERIALIZED (
    -- A known account the send refuses on this method: blocked with the sender,
    -- its follow gate, or can_send (marketing off, suppressed).
    SELECT b.uid, c.ch FROM blocked b CROSS JOIN chans c
    UNION SELECT f.uid, f.ch FROM fg_bad f
    UNION SELECT ub.uid, ub.ch FROM user_bad ub
  ), ident_denied AS MATERIALIZED (
    -- Another holder of the address is refused: blocked, its follow gate, or
    -- one of its own verified addresses for this method is denied.
    SELECT b.uid, c.ch FROM blocked b CROSS JOIN chans c
    UNION SELECT f.uid, f.ch FROM fg_bad f
    UNION
    SELECT d.user_id, c.ch FROM user_idents d JOIN chans c ON c.ch_method = d.kind
     WHERE NOT c.cat_ok
        OR EXISTS (SELECT 1 FROM addr_bad a WHERE a.ch = c.ch AND a.v = lower(d.value))
        OR EXISTS (SELECT 1 FROM user_bad ub WHERE ub.uid = d.user_id AND ub.ch = c.ch)
  ), bad_known AS MATERIALIZED (
    SELECT DISTINCT k.node, ud.ch FROM known k JOIN user_denied ud ON ud.uid = k.uid
  ), bad_contact AS MATERIALIZED (
    SELECT DISTINCT nc.node, c.ch FROM node_contacts nc JOIN chans c ON c.ch = nc.cc
     WHERE NOT c.cat_ok OR EXISTS (SELECT 1 FROM addr_bad a WHERE a.ch = c.ch AND a.v = nc.cv_lower)
  ), bad_matched AS MATERIALIZED (
    SELECT DISTINCT mu.node, mu.ch FROM matched mu JOIN ident_denied idn ON idn.uid = mu.uid AND idn.ch = mu.ch
  ), bad_book AS MATERIALIZED (
    SELECT DISTINCT c.ch, m.normalized_value AS v
      FROM public.brand_person_contact_methods m JOIN chans c ON c.ch_method = m.channel
     WHERE m.brand_id = $1 AND m.record_state = 'active'
       AND (m.marketing_consent_state = 'withheld' OR EXISTS (
         SELECT 1 FROM public.brand_person_channel_suppressions s
          WHERE s.brand_person_id = m.brand_person_id AND s.channel = c.ch
            AND s.lifted_at IS NULL AND s.scope IN ('marketing', 'all')))
  ), withheld_book AS MATERIALIZED (
    SELECT DISTINCT c.ch, m.normalized_value AS v
      FROM public.brand_person_contact_methods m JOIN chans c ON c.ch_method = m.channel
     WHERE m.brand_id = $1 AND m.record_state = 'active' AND m.marketing_consent_state = 'withheld'
  ), undeliverable AS MATERIALIZED (
    -- #4972: as issue_4273_decided_people: an email address with an active deliverability
    -- suppression is skipped by the send; 'complaint' reads unsubscribed, the rest
    -- 'undeliverable'. Off or shadow ($4 false): no rows, output exactly 20290304004962's.
    SELECT r.contact,
      CASE WHEN x.reason = 'complaint' THEN 'unsubscribed' ELSE 'undeliverable' END AS reason
      FROM (SELECT DISTINCT r0.contact FROM recipients r0
             WHERE $4 AND r0.ch = 'email' AND r0.contact IS NOT NULL) r
      CROSS JOIN LATERAL (SELECT private.issue_4962_email_suppression_reason(r.contact, $1, false) AS reason) x
     WHERE x.reason IS NOT NULL
  ), verdicts AS MATERIALIZED (
    SELECT r.*, r.pre_allowed
      -- issue_4273_send_verdict: identity_blocked
      AND NOT EXISTS (SELECT 1 FROM bad_known x WHERE x.node = r.node AND x.ch = r.ch)
      AND NOT EXISTS (SELECT 1 FROM bad_contact x WHERE x.node = r.node AND x.ch = r.ch)
      -- issue_4273_send_verdict: contact_match_blocked
      AND NOT EXISTS (SELECT 1 FROM bad_matched x WHERE x.node = r.node AND x.ch = r.ch)
      AND NOT EXISTS (SELECT 1 FROM bad_book x WHERE x.ch = r.ch AND x.v = r.contact)
      AND NOT EXISTS (SELECT 1 FROM undeliverable u WHERE r.ch = 'email' AND u.contact = r.contact)
      AS final_allowed,
      (SELECT u.reason FROM undeliverable u WHERE r.ch = 'email' AND u.contact = r.contact) AS undeliverable_reason
      FROM recipients r
  )
  SELECT v.person_key, v.uid, v.ch, v.contact, v.final_allowed,
    CASE
      WHEN v.final_allowed THEN 'ok'
      WHEN v.undeliverable_reason IS NOT NULL THEN v.undeliverable_reason
      WHEN v.contact IS NULL THEN 'no_contact'
      WHEN EXISTS (SELECT 1 FROM withheld_book w WHERE w.ch = v.ch AND w.v = v.contact) THEN 'withheld'
      ELSE 'unsubscribed'
    END,
    -- decided_people keeps one row per address (the refused one first); the
    -- others are the same address reached through another person.
    row_number() OVER (PARTITION BY v.ch, CASE WHEN v.contact IS NOT NULL THEN 'a:' || lower(v.contact) ELSE 'n:' || v.node END
                       ORDER BY v.final_allowed, v.node) = 1
    FROM verdicts v
  $q$, v_idents) USING p_brand_id, p_actor_id, p_source, v_supp_on;
END;
$fn$;
ALTER FUNCTION private.issue_4962_send_reasons(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.issue_4962_send_reasons(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- #4972: the event roster (Blast to an event's buyers and guests) reads the same email reasons
-- as the brand list. Body is 20290304004962's (applied; never edited) plus one branch in each
-- reason CASE: an address the send's deliverability guard skips reads 'undeliverable' ("Can't
-- receive email") instead of falling through to 'no_contact' ("no email or phone"). Signature,
-- grants and return shape unchanged.
CREATE OR REPLACE FUNCTION public.biz_marketing_event_roster_v1(p_actor_id uuid, p_brand_id uuid, p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_sources jsonb; v_title text; v_rows jsonb; v_owner uuid;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_actor_id
     OR COALESCE(public.biz_brand_effective_rank(p_brand_id, p_actor_id), -1) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT e.title INTO v_title FROM public.events e
   WHERE e.id = p_event_id AND e.brand_id = p_brand_id AND e.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_sources := jsonb_build_array('event:' || p_event_id::text);
  -- #4962: every team member sees the same lines, judged from the brand owner's
  -- side (as the brand roster is), never the viewer's own blocks.
  SELECT b.account_id INTO v_owner FROM public.brands b WHERE b.id = p_brand_id;

  WITH ids AS MATERIALIZED (
    SELECT i.* FROM public.issue_4273_combined_identities(p_brand_id, v_sources) i
  ), email AS MATERIALIZED (
    SELECT d.person_key, bool_or(d.allowed AND d.normalized_contact IS NOT NULL) AS ok,
      bool_or(NOT d.allowed AND d.normalized_contact IS NOT NULL) AS refused,
      CASE WHEN bool_or(d.consent_reason = 'ok') THEN 'ok'
        WHEN bool_or(d.consent_reason = 'withheld') THEN 'withheld'
        WHEN bool_or(d.consent_reason = 'unsubscribed') THEN 'unsubscribed'
        WHEN bool_or(d.consent_reason = 'undeliverable') THEN 'undeliverable'
        ELSE 'no_contact' END AS reason
      FROM public.issue_4273_decided_people(v_owner, p_brand_id, v_sources, 'email') d
     GROUP BY d.person_key
  ), sms AS MATERIALIZED (
    SELECT d.person_key, bool_or(d.allowed AND d.normalized_contact IS NOT NULL) AS ok,
      CASE WHEN bool_or(d.consent_reason = 'ok') THEN 'ok'
        WHEN bool_or(d.consent_reason = 'withheld') THEN 'withheld'
        WHEN bool_or(d.consent_reason = 'unsubscribed') THEN 'unsubscribed'
        WHEN bool_or(d.consent_reason = 'undeliverable') THEN 'undeliverable'
        ELSE 'no_contact' END AS reason
      FROM public.issue_4273_decided_people(v_owner, p_brand_id, v_sources, 'sms') d
     GROUP BY d.person_key
  ), people AS MATERIALIZED (
    SELECT i.person_key,
      bool_or(i.subject = 'buyer') AS is_buyer,
      bool_or(i.subject = 'book') AS is_guest,
      (array_agg(i.display_name ORDER BY (i.subject = 'book') DESC, i.node)
        FILTER (WHERE NULLIF(btrim(i.display_name), '') IS NOT NULL))[1] AS name,
      (array_agg(i.buyer_email ORDER BY i.node) FILTER (WHERE i.buyer_email IS NOT NULL))[1] AS buyer_email,
      (array_agg(i.brand_person_id ORDER BY i.node) FILTER (WHERE i.brand_person_id IS NOT NULL))[1] AS person_id
      FROM ids i GROUP BY i.person_key
  ), shaped AS (
    SELECT p.person_key AS key, COALESCE(p.name, 'Guest') AS name,
      CASE WHEN p.is_buyer AND p.is_guest THEN 'both' WHEN p.is_buyer THEN 'buyer' ELSE 'guest' END AS role,
      COALESCE(p.buyer_email,
        (SELECT m.normalized_value FROM public.brand_person_contact_methods m
          WHERE m.brand_person_id = p.person_id AND m.brand_id = p_brand_id
            AND m.record_state = 'active' AND m.channel = 'email'
          ORDER BY m.is_primary DESC, m.created_at LIMIT 1)) AS email,
      (SELECT m.normalized_value FROM public.brand_person_contact_methods m
        WHERE m.brand_person_id = p.person_id AND m.brand_id = p_brand_id
          AND m.record_state = 'active' AND m.channel = 'phone'
        ORDER BY m.is_primary DESC, m.created_at LIMIT 1) AS phone,
      o.order_count, o.total_spend_minor, o.currency, o.last_purchase_at,
      (SELECT max(r.created_at) FROM public.event_rsvps r
         JOIN public.brand_person_source_links l ON l.source_kind = 'event_rsvp' AND l.source_id = r.id
          AND l.brand_id = p_brand_id AND l.detached_at IS NULL
        WHERE r.event_id = p_event_id AND l.brand_person_id = p.person_id) AS rsvp_at,
      COALESCE(e.ok, false) AS email_ok, COALESCE(e.refused, false) AS email_refused,
      COALESCE(s.ok, false) AS sms_ok, e.reason AS email_reason, s.reason AS sms_reason
      FROM people p
      LEFT JOIN email e ON e.person_key = p.person_key
      LEFT JOIN sms s ON s.person_key = p.person_key
      LEFT JOIN LATERAL (
        SELECT count(*)::integer AS order_count, COALESCE(sum(x.total_cents), 0)::bigint AS total_spend_minor,
          (array_agg(x.currency ORDER BY x.created_at DESC))[1] AS currency,
          max(COALESCE(x.confirmed_at, x.created_at)) AS last_purchase_at
          FROM public.orders x
         WHERE p.is_buyer AND x.event_id = p_event_id AND x.payment_status IN ('paid', 'partial_refund')
           AND lower(btrim(x.buyer_email)) = p.buyer_email
      ) o ON true
    UNION ALL
    -- Going guests the Book cannot message yet (no live link to an active
    -- person). #4828: pending only when a real duplicate review is open, adding
    -- while the Book job still has work queued, otherwise outside the Book.
    SELECT 'rsvp:' || r.id::text, COALESCE(NULLIF(btrim(r.guest_name), ''), 'Guest'),
      CASE public.issue_4828_rsvp_book_state(p_brand_id, r.id)
        WHEN 'review' THEN 'pending' WHEN 'adding' THEN 'adding' ELSE 'outside' END,
      lower(btrim(r.guest_email)), NULL, NULL, NULL, NULL, NULL, r.created_at, false, false, false, NULL::text, NULL::text
      FROM public.event_rsvps r
     WHERE r.event_id = p_event_id AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
       AND NOT EXISTS (
         SELECT 1 FROM public.brand_person_source_links l
           JOIN public.brand_people bp ON bp.id = l.brand_person_id
          WHERE l.source_kind = 'event_rsvp' AND l.source_id = r.id AND l.brand_id = p_brand_id
            AND l.detached_at IS NULL AND bp.brand_id = p_brand_id
            AND bp.record_status = 'active' AND bp.deleted_at IS NULL)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'key', x.key, 'name', x.name, 'role', x.role, 'email', x.email, 'phone', x.phone,
    'orderCount', CASE WHEN x.role IN ('buyer', 'both') THEN x.order_count END,
    'totalSpendMinor', CASE WHEN x.role IN ('buyer', 'both') THEN x.total_spend_minor END,
    'currency', CASE WHEN x.role IN ('buyer', 'both') THEN x.currency END,
    'lastAt', CASE WHEN x.role IN ('buyer', 'both') THEN x.last_purchase_at ELSE x.rsvp_at END,
    'emailOk', x.email_ok, 'emailRefused', x.email_refused, 'smsOk', x.sms_ok,
    'emailReason', x.email_reason, 'smsReason', x.sms_reason
  ) ORDER BY CASE WHEN x.role IN ('adding', 'pending', 'outside') THEN 1 ELSE 0 END, x.name, x.key), '[]'::jsonb)
    INTO v_rows
  FROM shaped x;
  RETURN jsonb_build_object('eventTitle', v_title, 'rows', v_rows);
END;
$function$;
REVOKE ALL ON FUNCTION public.biz_marketing_event_roster_v1(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_marketing_event_roster_v1(uuid, uuid, uuid) TO authenticated;

-- #4972: the campaign message rows the Host Overview and report count. Body is 20280405004273's
-- (applied; never edited) plus one pass-through: 'stopped_by_host' (the host stopped the send) is
-- a campaign-level fact that says nothing about the contact, so it is never masked to
-- 'not_delivered', and neither is 'paced_past_event' (the event-start cut-off). The Overview and
-- report leave stopped rows out of Failed; the report counts cut-off rows only in "Not sent, event
-- started", never also in "Failed to send". Signature, grants and return shape unchanged (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION public.biz_marketing_campaign_messages_v1(
  p_campaign_ids uuid[], p_since timestamptz DEFAULT NULL, p_from integer DEFAULT 0,
  p_limit integer DEFAULT 500, p_newest_first boolean DEFAULT false
) RETURNS TABLE(
  id uuid, recipient_email text, status text, sent_at timestamptz, click_count integer,
  failure_reason text, delivered_at timestamptz, opened_at timestamptz,
  delivery_tracking_eligible_at timestamptz, open_tracking_eligible_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
  SELECT m.id,
    CASE WHEN v.ok THEN m.recipient_email END,
    m.status::text, m.sent_at, m.click_count,
    CASE WHEN v.ok OR m.failure_reason IS NULL OR m.failure_reason IN ('stopped_by_host', 'paced_past_event') THEN m.failure_reason
         ELSE 'not_delivered' END,
    m.delivered_at, m.opened_at, m.delivery_tracking_eligible_at, m.open_tracking_eligible_at
  FROM public.marketing_messages m
  JOIN public.marketing_campaigns c ON c.id = m.campaign_id
  CROSS JOIN LATERAL (SELECT public.issue_4273_host_may_read_message_contact(
    m.campaign_id, m.recipient_phone, m.recipient_email) AS ok) v
  WHERE m.campaign_id = ANY(p_campaign_ids)
    AND (c.account_id = auth.uid() OR public.mkt_brand_min_rank(c.brand_id, 'brand_member'))
    AND (p_since IS NULL OR m.created_at >= p_since)
  ORDER BY
    CASE WHEN p_newest_first THEN m.sent_at END DESC NULLS LAST,
    m.id
  OFFSET GREATEST(COALESCE(p_from, 0), 0)
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 500), 1), 500)
$fn$;

-- #4972 (P4): the send never emails a reserved or obviously undeliverable domain
-- (supabase/functions/_shared/undeliverableEmail.ts isUndeliverableEmailDomain, RFC 2606 /
-- special-use names) and writes no row for it. This is the same rule in SQL so the Book quote
-- skips what the send skips. The two lists are pinned equal by
-- supabase/functions/marketing-send/issue_4972_held_confirm.implementor.test.ts (drift check).
CREATE OR REPLACE FUNCTION public.issue_4972_undeliverable_email_domain(p_email text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $fn$
  WITH d AS (
    SELECT CASE WHEN position('@' IN t.e) > 1 AND right(t.e, 1) <> '@'
                THEN substr(t.e, length(t.e) - position('@' IN reverse(t.e)) + 2) END AS domain
      FROM (SELECT lower(btrim(COALESCE(p_email, ''))) AS e) t
  )
  SELECT d.domain IS NULL
      OR d.domain = ANY (ARRAY['example.com', 'example.org', 'example.net', 'example.edu', 'invalid', 'localhost', 'test', 'local'])
      OR EXISTS (SELECT 1 FROM unnest(ARRAY['.example.com', '.example.org', '.example.net', '.example.edu', '.invalid', '.localhost', '.test', '.local']) x
                  WHERE right(d.domain, length(x)) = x)
      OR position('.' IN d.domain) = 0
    FROM d
$fn$;
REVOKE ALL ON FUNCTION public.issue_4972_undeliverable_email_domain(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4972_undeliverable_email_domain(text) TO service_role;

-- #4972 (I): the Book / Manual group quote counts the send's deliverability guard. Body is
-- 20270507002395's (applied; never edited) plus one suppression term: while suppression_mode is
-- 'on', an email address the send skips (private.issue_4962_email_suppression_reason, the guard's
-- owner) is not allowed and reads 'suppressed', so the review sheet's Skipped count, the sealed
-- targets and the send agree. P4: an address on a reserved domain (issue_4972_undeliverable_email_domain,
-- the send's isUndeliverableEmailDomain) is skipped the same way in every mode. Otherwise (and for
-- every SMS quote) output identical to 2395.
-- The confirm rebuilds this same list, so a quote and its seal can never disagree.
CREATE OR REPLACE FUNCTION public.biz_marketing_book_quote_candidates(p_actor_id uuid,p_campaign_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $f$
DECLARE v_campaign public.marketing_campaigns%ROWTYPE; v_audience public.marketing_audiences%ROWTYPE; v_rows jsonb; v_selected integer; v_manual boolean;
BEGIN
 SELECT * INTO v_campaign FROM public.marketing_campaigns WHERE id=p_campaign_id; IF NOT FOUND THEN RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_audience FROM public.marketing_audiences WHERE id=v_campaign.audience_id AND brand_id=v_campaign.brand_id; IF NOT FOUND THEN RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE='P0002'; END IF;
 v_manual:=v_audience.query_definition='{"kind":"manual_group"}'::jsonb;
 IF NOT public.issue_1995_flags_enabled() OR (v_manual AND NOT public.issue_2395_feature_enabled()) THEN RAISE EXCEPTION 'book_blast_flag_disabled' USING ERRCODE='55000'; END IF;
 IF v_campaign.status<>'draft' OR v_campaign.channel NOT IN('email','sms')
  OR (v_manual AND public.biz_brand_effective_rank(v_campaign.brand_id,p_actor_id)<public.biz_role_rank('marketing_manager'))
  OR (NOT v_manual AND public.biz_brand_effective_rank(v_campaign.brand_id,p_actor_id)<public.biz_role_rank('event_manager')) THEN RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE='42501'; END IF;
 IF v_manual AND v_audience.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE='P0002'; END IF;
 IF NOT v_manual AND NOT(v_audience.is_system_generated AND v_audience.query_definition=jsonb_build_object('kind','all_brand_people','brand_id',v_campaign.brand_id::text)) THEN RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE='P0002'; END IF;
 SELECT count(*) INTO v_selected FROM public.brand_people p WHERE p.brand_id=v_campaign.brand_id AND p.record_status='active' AND (NOT v_manual OR EXISTS(SELECT 1 FROM public.marketing_manual_group_memberships m WHERE m.audience_id=v_audience.id AND m.brand_person_id=p.id AND m.state='active'));
 SELECT COALESCE(jsonb_agg(jsonb_build_object('brandPersonId',p.id,'contactMethodId',a.contact_method_id,'normalizedContact',a.normalized_contact,
   'allowed',COALESCE(a.allowed,false) AND g.reason IS NULL,
   'safeReasonCode',CASE WHEN a.contact_method_id IS NULL THEN 'channel_unavailable' WHEN COALESCE(a.allowed,false) AND g.reason IS NOT NULL THEN 'suppressed' ELSE a.reason END,
   'audienceVersion',v_audience.membership_version) ORDER BY p.id),'[]') INTO v_rows
 FROM public.brand_people p
 LEFT JOIN LATERAL public.biz_brand_person_authorized_contact_v2(v_campaign.brand_id,p.id,v_campaign.channel,'marketing_blast') a ON true
 -- #4972: what the send skips, for email only: a reserved / undeliverable domain (always; the send
 -- never emails one) and the deliverability guard (NULL unless suppression_mode is 'on').
 LEFT JOIN LATERAL (SELECT CASE WHEN v_campaign.channel='email' AND a.normalized_contact IS NOT NULL THEN
   CASE WHEN public.issue_4972_undeliverable_email_domain(a.normalized_contact) THEN 'undeliverable_domain'
        ELSE private.issue_4962_email_suppression_reason(a.normalized_contact, v_campaign.brand_id, false) END
   END AS reason) g ON true
 WHERE p.brand_id=v_campaign.brand_id AND p.record_status='active' AND (NOT v_manual OR EXISTS(SELECT 1 FROM public.marketing_manual_group_memberships m WHERE m.audience_id=v_audience.id AND m.brand_person_id=p.id AND m.state='active'));
 RETURN jsonb_build_object('brandId',v_campaign.brand_id,'channel',v_campaign.channel,'selectedCount',v_selected,'content',v_campaign.channel_payload,'candidates',v_rows,'audienceId',v_audience.id,'audienceKind',v_audience.query_definition->>'kind','audienceVersion',v_audience.membership_version,'audienceName',v_audience.name);
END $f$;
REVOKE ALL ON FUNCTION public.biz_marketing_book_quote_candidates(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.biz_marketing_book_quote_candidates(uuid,uuid) TO service_role;

-- #4972 (C): the campaigns of a brand that sent at least one message since p_since, whatever their
-- status now, with when they last sent. Blast Overview's "Campaigns sent" headline and its Recent
-- campaigns read it (a paced send parked 'scheduled' between slots has no campaign sent_at yet).
CREATE OR REPLACE FUNCTION public.biz_marketing_campaign_send_activity_v1(p_brand_id uuid, p_since timestamptz)
RETURNS TABLE(campaign_id uuid, last_sent_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_brand_id IS NULL OR NOT COALESCE(public.biz_is_brand_member_for_read(p_brand_id, v_uid), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.id, a.last_sent_at
      FROM public.marketing_campaigns c
      CROSS JOIN LATERAL (SELECT max(m.sent_at) AS last_sent_at FROM public.marketing_messages m
                           WHERE m.campaign_id = c.id AND m.sent_at IS NOT NULL) a
     WHERE c.brand_id = p_brand_id AND c.created_at >= COALESCE(p_since, '-infinity'::timestamptz)
       AND a.last_sent_at IS NOT NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.biz_marketing_campaign_send_activity_v1(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_marketing_campaign_send_activity_v1(uuid, timestamptz) TO authenticated, service_role;

-- #4972 (C): Blast › Overview's "Campaigns" row counts a campaign that sent at least one email
-- (a paced send still going, or one the host stopped after 100 went), not only status 'sent', so
-- it never reads "None sent yet" beside "Sent 100". Body is 20280102003872's (applied; never
-- edited) with that one count changed. Signature and grants unchanged (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION public.brand_promotion_overview(p_brand_id uuid,p_listing_kind text DEFAULT NULL,p_listing_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
DECLARE
  v_actor uuid:=auth.uid(); v_kind text; v_id uuid; v_slug text; v_listing jsonb; v_listings jsonb; v_currency text; v_authority jsonb;
  v_sold bigint; v_tickets bigint; v_clicks bigint; v_spent bigint; v_campaigns jsonb; v_ads jsonb; v_creators jsonb; v_referrals jsonb;
  v_hired_out constant text[]:=ARRAY['offered','declined','expired','cancelled','resolved_refund'];
  v_ad_live constant text[]:=ARRAY['live','partially_live'];
  v_ad_draft constant text[]:=ARRAY['draft','validating','ready_for_funding','funding_pending','funded_held','staff_review_required','staff_approved',
    'changes_requested','creating_paused_objects','platform_review','scheduled','partially_ready','creation_failed_retryable'];
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='28000'; END IF;
  IF p_brand_id IS NULL OR NOT public.biz_is_brand_member_for_read(p_brand_id,v_actor) THEN
    RAISE EXCEPTION 'permission_denied' USING ERRCODE='42501';
  END IF;

  IF p_listing_kind IS NOT NULL OR p_listing_id IS NOT NULL THEN
    v_kind:=lower(btrim(coalesce(p_listing_kind,''))); v_id:=p_listing_id;
    IF v_kind NOT IN ('event','venue') THEN RETURN jsonb_build_object('ok',false,'error','listing_required','field','listing_kind'); END IF;
    IF v_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','listing_required','field','listing_id'); END IF;
    IF v_kind='event' THEN
      SELECT jsonb_build_object('kind','event','id',e.id,'title',e.title,
               'starts_at',(SELECT min(d.start_at) FROM public.event_dates d WHERE d.event_id=e.id)),e.slug
        INTO v_listing,v_slug
        FROM public.events e WHERE e.id=v_id AND e.brand_id=p_brand_id AND e.deleted_at IS NULL;
    ELSE
      SELECT jsonb_build_object('kind','venue','id',vl.id,'title',vl.name,'starts_at',NULL),vl.slug
        INTO v_listing,v_slug
        FROM public.venue_listings vl WHERE vl.id=v_id AND vl.brand_id=p_brand_id;
    END IF;
    IF v_listing IS NULL THEN RETURN jsonb_build_object('ok',false,'error','listing_not_found','field','listing_id'); END IF;
  END IF;

  -- Published listings the host can promote, newest first.
  SELECT coalesce(jsonb_agg(l.j ORDER BY l.sort_at DESC,l.id),'[]'::jsonb) INTO v_listings FROM (
    SELECT e.id,coalesce(e.published_at,e.created_at) AS sort_at,
      jsonb_build_object('kind','event','id',e.id,'title',e.title,'starts_at',(SELECT min(d.start_at) FROM public.event_dates d WHERE d.event_id=e.id)) AS j
    FROM public.events e
    WHERE e.brand_id=p_brand_id AND e.deleted_at IS NULL AND e.published_at IS NOT NULL AND e.status IN ('scheduled','live')
    UNION ALL
    SELECT vl.id,vl.created_at,jsonb_build_object('kind','venue','id',vl.id,'title',vl.name,'starts_at',NULL)
    FROM public.venue_listings vl WHERE vl.brand_id=p_brand_id AND vl.claim_status='verified'
  ) l;

  v_authority:=public.ad_brand_currency_authority(p_brand_id);
  v_currency:=CASE WHEN (v_authority->>'resolved')::boolean AND coalesce(v_authority->>'currency','') ~ '^[A-Z]{3}$' THEN v_authority->>'currency' END;
  IF v_currency IS NULL THEN
    SELECT CASE WHEN upper(btrim(coalesce(b.default_currency::text,''))) ~ '^[A-Z]{3}$' THEN upper(btrim(b.default_currency::text)) END
      INTO v_currency FROM public.brands b WHERE b.id=p_brand_id;
  END IF;
  v_currency:=coalesce(v_currency,'USD');

  -- Attributed sales.
  WITH att AS (
    SELECT a.order_kind,a.order_id,a.eligible_minor,
      CASE WHEN a.order_kind='ticket' THEN o.event_id END AS event_id,
      CASE WHEN a.order_kind='venue_order' THEN vo.venue_id END AS venue_id,
      upper(btrim(coalesce(o.currency::text,vo.currency,''))) AS currency,
      coalesce(o.payment_status,vo.payment_status) AS payment_status
    FROM public.order_attributions a
    LEFT JOIN public.orders o ON a.order_kind='ticket' AND o.id=a.order_id
    LEFT JOIN public.venue_orders vo ON a.order_kind='venue_order' AND vo.id=a.order_id
    WHERE a.brand_id=p_brand_id AND a.rejected_reason IS NULL AND a.source<>'none'
  ), scoped AS (
    SELECT * FROM att
    WHERE coalesce(payment_status,'paid') NOT IN ('refunded','cancelled','failed')
      AND (v_kind IS NULL OR (v_kind='event' AND event_id=v_id) OR (v_kind='venue' AND venue_id=v_id))
  )
  SELECT coalesce(sum(eligible_minor) FILTER (WHERE currency=v_currency),0),
    coalesce((SELECT count(*) FROM public.tickets t WHERE t.order_id IN (SELECT s.order_id FROM scoped s WHERE s.order_kind='ticket')
      AND t.status IN ('valid','used','transferred')),0)
  INTO v_sold,v_tickets FROM scoped;

  SELECT count(*) INTO v_clicks FROM public.attribution_touches t
   WHERE t.brand_id=p_brand_id AND (v_kind IS NULL OR (t.listing_kind=v_kind AND t.listing_id=v_id));

  -- Spend: creator fees (captured charges and top-ups, net of refunds).
  SELECT coalesce(sum(m.amount),0) INTO v_spent FROM (
    SELECT h.amount_minor-h.refunded_minor AS amount
    FROM public.gig_contracts c JOIN public.gigs g ON g.id=c.gig_id
    JOIN public.gig_holds h ON h.contract_id=c.id AND h.status IN ('captured','released','partially_refunded')
    WHERE c.brand_id=p_brand_id AND upper(h.currency)=v_currency
      AND (v_kind IS NULL OR (g.listing_kind=v_kind AND g.listing_id=v_id))
    UNION ALL
    SELECT a.amount_minor-a.refunded_minor
    FROM public.gig_contracts c JOIN public.gigs g ON g.id=c.gig_id
    JOIN public.gig_hold_adjustments a ON a.contract_id=c.id AND a.kind='topup' AND a.status IN ('captured','released','partially_refunded')
    WHERE c.brand_id=p_brand_id AND upper(a.currency)=v_currency
      AND (v_kind IS NULL OR (g.listing_kind=v_kind AND g.listing_id=v_id))
    UNION ALL
    -- Referral rewards owed or paid on this brand's orders.
    SELECT greatest(s.gross_minor-s.reversed_minor,0)
    FROM public.payee_shares s
    LEFT JOIN public.orders o ON s.order_kind='ticket' AND o.id=s.order_id
    LEFT JOIN public.venue_orders vo ON s.order_kind='venue_order' AND vo.id=s.order_id
    WHERE s.brand_id=p_brand_id AND s.payee_kind='referral' AND s.status NOT IN ('reversed','unclaimed_expired') AND upper(s.currency)=v_currency
      AND (v_kind IS NULL OR (v_kind='event' AND o.event_id=v_id) OR (v_kind='venue' AND vo.venue_id=v_id))
    UNION ALL
    -- Ad spend synced from the ad platforms.
    SELECT sd.spend_cents
    FROM public.ad_campaigns ac JOIN public.ad_spend_daily sd ON sd.campaign_id=ac.id
    WHERE ac.brand_id=p_brand_id AND upper(coalesce(sd.currency,''))=v_currency
      AND (v_kind IS NULL OR (v_kind='event' AND ac.dest_event_id=v_id) OR (v_kind='venue' AND ac.dest_venue_id=v_id))
  ) m;

  -- Campaigns: a listing is in a campaign when the message embeds it
  -- (the {{event:<id>}} card carries the listing id).
  -- #4972: a campaign that sent at least one message counts as sent, whatever its status now (a
  -- paced send parked 'scheduled' between slots, one still sending, one the host stopped part-way).
  -- Same rule as the Overview headline (biz_marketing_campaign_send_activity_v1).
  SELECT jsonb_build_object(
      'sent',count(*) FILTER (WHERE mc.status='sent' OR a.last_sent_at IS NOT NULL),
      'last_sent_at',max(COALESCE(a.last_sent_at,mc.sent_at)) FILTER (WHERE mc.status='sent' OR a.last_sent_at IS NOT NULL))
    INTO v_campaigns
    FROM public.marketing_campaigns mc
    LEFT JOIN LATERAL (SELECT max(m.sent_at) AS last_sent_at FROM public.marketing_messages m
                        WHERE m.campaign_id=mc.id AND m.sent_at IS NOT NULL) a ON true
   WHERE mc.brand_id=p_brand_id AND (v_kind IS NULL OR position(v_id::text IN mc.channel_payload::text)>0);

  -- Ads: the host's ad plans; a listing plan's destination ends in its slug.
  SELECT jsonb_build_object(
      'live',count(*) FILTER (WHERE ap.state=ANY(v_ad_live)),
      'draft',count(*) FILTER (WHERE ap.state=ANY(v_ad_draft)),
      'needs_setup',NOT coalesce((v_authority->>'resolved')::boolean,false)
        OR EXISTS(SELECT 1 FROM public.ad_credit_wallets w WHERE w.brand_id=p_brand_id
                  AND (w.currency_status<>'aligned' OR w.currency IS DISTINCT FROM v_authority->>'currency')))
    INTO v_ads
    FROM public.ad_plans ap
   WHERE ap.owner_kind='host' AND ap.brand_id=p_brand_id
     AND (v_kind IS NULL OR (v_slug IS NOT NULL AND split_part(ap.destination_key,':',3)=v_slug
          AND split_part(ap.destination_key,':',1)=ANY(CASE WHEN v_kind='event' THEN ARRAY['event','rsvp','trip','experience'] ELSE ARRAY['venue','reservation'] END)));

  SELECT jsonb_build_object(
      'gigs_live',(SELECT count(*) FROM public.gigs g WHERE g.brand_id=p_brand_id AND g.status='open'
         AND (v_kind IS NULL OR (g.listing_kind=v_kind AND g.listing_id=v_id))),
      'interested',(SELECT count(*) FROM public.gig_interest i JOIN public.gigs g ON g.id=i.gig_id
         WHERE g.brand_id=p_brand_id AND i.status IN ('sent','shortlisted') AND g.status='open'
           AND NOT public.issue_3872_creator_hired_on_gig(g.id,i.creator_account_id)
           AND (v_kind IS NULL OR (g.listing_kind=v_kind AND g.listing_id=v_id))),
      'hired',(SELECT count(*) FROM public.gig_contracts c JOIN public.gigs g ON g.id=c.gig_id
         WHERE c.brand_id=p_brand_id AND NOT (c.state=ANY(v_hired_out))
           AND (v_kind IS NULL OR (g.listing_kind=v_kind AND g.listing_id=v_id))),
      'paid',(SELECT count(*) FROM public.gig_contracts c JOIN public.gigs g ON g.id=c.gig_id
         WHERE c.brand_id=p_brand_id AND public.issue_3872_contract_money_state(c.id)='paid'
           AND (v_kind IS NULL OR (g.listing_kind=v_kind AND g.listing_id=v_id)))
    ) INTO v_creators;

  WITH live_offers AS (
    SELECT ro.id FROM public.referral_offers ro
     WHERE ro.brand_id=p_brand_id AND ro.status='active' AND ro.deleted_at IS NULL
       AND ro.starts_at<=now() AND (ro.ends_at IS NULL OR ro.ends_at>now())
       AND (v_kind IS NULL OR ro.scope_kind='brand'
            OR EXISTS(SELECT 1 FROM public.referral_offer_listings rl WHERE rl.offer_id=ro.id AND rl.listing_kind=v_kind AND rl.listing_id=v_id))
  )
  SELECT jsonb_build_object(
      'offers_live',(SELECT count(*) FROM live_offers),
      'promoters',(SELECT count(DISTINCT coalesce(m.user_id::text,m.email_norm,m.id::text)) FROM public.referral_members m
         WHERE m.offer_id IN (SELECT id FROM live_offers) AND m.role='promoter' AND m.status='active'))
    INTO v_referrals;

  RETURN jsonb_build_object(
    'ok',true,'listings',v_listings,'listing',v_listing,'currency',v_currency,
    'sold_minor',v_sold,'tickets',v_tickets,'clicks',v_clicks,'spent_minor',v_spent,
    'campaigns',v_campaigns,'ads',v_ads,'creators',v_creators,'referrals',v_referrals);
END;
$fn$;
REVOKE ALL ON FUNCTION public.brand_promotion_overview(uuid,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.brand_promotion_overview(uuid,text,uuid) TO authenticated,service_role;

-- #4972 combined-audience speed: the two send-time resolvers judge their people in one pass
-- (issue_4972_send_verdicts) instead of one issue_4273_send_verdict call each. Bodies are
-- 20290301004962's (biz_marketing_combined_send_audience_v1) and 20281205004596's
-- (biz_marketing_event_send_audience_v1), applied and never edited, with only the verdict step
-- changed. Signatures, grants and output unchanged (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION public.biz_marketing_combined_send_audience_v1(p_campaign_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_campaign public.marketing_campaigns%ROWTYPE; v_actor uuid; v_execution uuid; v_rows jsonb;
BEGIN
  SELECT * INTO v_campaign FROM public.marketing_campaigns WHERE id = p_campaign_id;
  SELECT e.id, e.actor_id INTO v_execution, v_actor FROM public.marketing_book_send_executions e WHERE e.campaign_id = p_campaign_id;
  IF v_campaign.id IS NULL OR v_actor IS NULL THEN
    RAISE EXCEPTION 'book_blast_unconfirmed' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.marketing_combined_send_skips s WHERE s.execution_id = v_execution;

  WITH sealed AS MATERIALIZED (
    SELECT t.* FROM public.marketing_book_send_targets t
     WHERE t.execution_id = v_execution AND t.outcome = 'queued'
  ), circle_live AS MATERIALIZED (
    -- #4962: one resolve for every sealed friend of a follower in this send.
    SELECT r.user_id FROM public.issue_1777_resolve_brand_circle_members(
      v_campaign.brand_id, 'extended',
      ARRAY(SELECT DISTINCT s.recipient_user_id FROM sealed s
             WHERE s.ring = 'extended' AND s.recipient_user_id IS NOT NULL)) r
  ), buyers AS MATERIALIZED (
    SELECT DISTINCT ON (lower(btrim(o.buyer_email)))
      encode(extensions.digest(convert_to(lower(btrim(o.buyer_email)), 'UTF8'), 'sha256'), 'hex') AS buyer_key,
      lower(btrim(o.buyer_email)) AS email, o.buyer_name, o.buyer_user_id,
      o.event_id, e.title AS event_title
      FROM public.orders o JOIN public.events e ON e.id = o.event_id
     WHERE e.brand_id = v_campaign.brand_id AND o.payment_status IN ('paid', 'partial_refund')
       AND btrim(COALESCE(o.buyer_email, '')) <> ''
       AND EXISTS (SELECT 1 FROM sealed s WHERE s.buyer_contact_key IS NOT NULL)
     ORDER BY lower(btrim(o.buyer_email)), o.created_at DESC, o.id
  ), resolved AS MATERIALIZED (
    SELECT t.id AS target_id, 0 AS subject_rank, t.brand_person_id::text AS contact_key, p.display_name AS name,
      a.normalized_contact, NULL::uuid AS event_id, NULL::text AS event_title, 'added'::text AS receive_reason,
      t.brand_person_id, p.linked_user_id AS user_id, NULL::text AS buyer_email
      FROM sealed t
      JOIN public.brand_people p ON p.id = t.brand_person_id
      LEFT JOIN LATERAL (
        SELECT c.normalized_contact FROM public.biz_brand_person_authorized_contact_v2(
          v_campaign.brand_id, t.brand_person_id, t.channel, 'marketing_blast') c
         WHERE c.contact_method_id = t.contact_method_id AND c.allowed
           AND t.contact_value_digest = encode(extensions.digest(convert_to(c.normalized_contact, 'UTF8'), 'sha256'), 'hex')
      ) a ON true
     WHERE t.brand_person_id IS NOT NULL
    UNION ALL
    SELECT t.id, 1, t.recipient_user_id::text, COALESCE(NULLIF(btrim(pr.display_name), ''), NULLIF(btrim(pr.first_name), ''), 'Mingla member'),
      a.normalized_contact, NULL, NULL,
      CASE t.ring WHEN 'follower' THEN 'follows' ELSE 'friend_of_follower' END,
      NULL, t.recipient_user_id, NULL
      FROM sealed t
      LEFT JOIN public.profiles pr ON pr.id = t.recipient_user_id AND pr.active IS TRUE AND pr.explorer_deleted_at IS NULL
      LEFT JOIN LATERAL (
        SELECT c.normalized_contact FROM public.issue_1778_circle_authorized_contact(
          v_campaign.brand_id, t.recipient_user_id, t.channel) c
         WHERE c.allowed AND pr.id IS NOT NULL
           AND t.contact_value_digest = encode(extensions.digest(convert_to(c.normalized_contact, 'UTF8'), 'sha256'), 'hex')
           AND public.issue_1995_flags_enabled()
           AND public.issue_1778_ring_channel_enabled(
             CASE t.ring WHEN 'follower' THEN 'brand_followers' ELSE 'brand_circle_extended' END, t.channel)
           AND (
             (t.ring = 'follower' AND EXISTS (SELECT 1 FROM public.brand_follows bf
                WHERE bf.brand_id = v_campaign.brand_id AND bf.user_id = t.recipient_user_id))
             OR (t.ring = 'extended' AND private.issue_3682_extended_reach_live() AND EXISTS (
               SELECT 1 FROM circle_live cl WHERE cl.user_id = t.recipient_user_id))
           )
      ) a ON true
     WHERE t.recipient_user_id IS NOT NULL
    UNION ALL
    -- The sealed phone is the one on the orders whose digest matches, so seal and
    -- send cannot disagree. If that order is gone, this is a recorded skip.
    SELECT t.id, 2, t.buyer_contact_key, b.buyer_name, d.normalized_contact, b.event_id, b.event_title, 'bought',
      NULL, b.buyer_user_id, b.email
      FROM sealed t
      LEFT JOIN buyers b ON b.buyer_key = t.buyer_contact_key
      LEFT JOIN LATERAL (
        SELECT c.normalized_contact FROM public.issue_4273_buyer_contact_decision(
          v_campaign.brand_id, b.email,
          (SELECT btrim(o.buyer_phone_e164) FROM public.orders o JOIN public.events e ON e.id = o.event_id
            WHERE t.channel = 'sms' AND e.brand_id = v_campaign.brand_id
              AND o.payment_status IN ('paid', 'partial_refund')
              AND lower(btrim(o.buyer_email)) = b.email
              AND btrim(COALESCE(o.buyer_phone_e164, '')) <> ''
              AND t.contact_value_digest = encode(extensions.digest(convert_to(btrim(o.buyer_phone_e164), 'UTF8'), 'sha256'), 'hex')
            LIMIT 1),
          t.channel) c
         WHERE c.allowed
           AND t.contact_value_digest = encode(extensions.digest(convert_to(c.normalized_contact, 'UTF8'), 'sha256'), 'hex')
      ) d ON b.buyer_key IS NOT NULL
     WHERE t.buyer_contact_key IS NOT NULL
  ), verdict_set AS MATERIALIZED (
    -- #4972: issue_4273_send_verdict for every resolved target in one pass (same arguments).
    SELECT v.k, v.verdict FROM public.issue_4972_send_verdicts(v_actor, v_campaign.brand_id, v_campaign.channel,
      (SELECT jsonb_agg(jsonb_build_object('k', r.target_id, 'address', r.normalized_contact,
                 'brand_person_id', r.brand_person_id, 'user_id', r.user_id, 'buyer_email', r.buyer_email))
         FROM resolved r WHERE r.normalized_contact IS NOT NULL)) v
  ), judged AS MATERIALIZED (
    SELECT r.*,
      CASE WHEN r.normalized_contact IS NULL THEN 'no_longer_eligible'
        ELSE vs.verdict END AS verdict
    FROM resolved r LEFT JOIN verdict_set vs ON vs.k = r.target_id::text
  ), ranked AS MATERIALIZED (
    SELECT j.*, CASE WHEN j.verdict = 'send' THEN
        row_number() OVER (PARTITION BY j.verdict, lower(j.normalized_contact) ORDER BY j.subject_rank, j.target_id)
      END AS address_rank
    FROM judged j
  ), recorded AS (
    INSERT INTO public.marketing_combined_send_skips(execution_id, target_id, reason, host_visible)
    SELECT v_execution, x.target_id,
      CASE WHEN x.verdict = 'send' THEN 'address_duplicate' ELSE x.verdict END,
      x.verdict IN ('no_longer_eligible', 'identity_blocked')
    FROM ranked x WHERE x.verdict <> 'send' OR x.address_rank > 1
    RETURNING 1
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'contact_key', x.contact_key,
    'display_name', COALESCE(NULLIF(btrim(x.name), ''), 'there'),
    'first_name', COALESCE(NULLIF(split_part(btrim(COALESCE(x.name, '')), ' ', 1), ''), 'there'),
    'raw_email', CASE WHEN v_campaign.channel = 'email' THEN x.normalized_contact END,
    'raw_phone', CASE WHEN v_campaign.channel = 'sms' THEN x.normalized_contact END,
    'order_count', 0, 'total_spend_minor', 0, 'total_spend_currency', 'USD',
    'last_event_id', x.event_id, 'last_event_name', x.event_title, 'last_purchase_at', NULL,
    'email_marketing_ok', v_campaign.channel = 'email',
    'sms_marketing_ok', v_campaign.channel = 'sms',
    'receive_reason', x.receive_reason
  ) ORDER BY x.contact_key), '[]'::jsonb) INTO v_rows
  FROM ranked x WHERE x.verdict = 'send' AND x.address_rank = 1;

  RETURN jsonb_build_object('rows', v_rows, 'brand_id', v_campaign.brand_id, 'reach', jsonb_build_object(
    'total', jsonb_array_length(v_rows),
    'reachable_email', CASE WHEN v_campaign.channel = 'email' THEN jsonb_array_length(v_rows) ELSE 0 END,
    'reachable_sms', CASE WHEN v_campaign.channel = 'sms' THEN jsonb_array_length(v_rows) ELSE 0 END));
END;
$function$;

CREATE OR REPLACE FUNCTION public.biz_marketing_event_send_audience_v1(p_campaign_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_campaign public.marketing_campaigns%ROWTYPE; v_definition jsonb; v_event_id uuid;
  v_event_brand uuid; v_event_title text; v_sources jsonb; v_rows jsonb;
BEGIN
  SELECT * INTO v_campaign FROM public.marketing_campaigns WHERE id = p_campaign_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT a.query_definition INTO v_definition FROM public.marketing_audiences a
   WHERE a.id = v_campaign.audience_id AND a.deleted_at IS NULL;
  IF v_definition IS NULL OR v_definition ->> 'kind' IS DISTINCT FROM 'event_buyers'
     OR COALESCE(v_definition ->> 'event_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_event_id := (v_definition ->> 'event_id')::uuid;
  SELECT e.brand_id, e.title INTO v_event_brand, v_event_title FROM public.events e WHERE e.id = v_event_id;
  IF v_event_brand IS NULL OR v_event_brand IS DISTINCT FROM v_campaign.brand_id THEN
    RAISE EXCEPTION 'audience_brand_mismatch' USING ERRCODE = '42501';
  END IF;
  IF v_campaign.channel NOT IN ('email', 'sms') THEN
    RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_sources := jsonb_build_array('event:' || v_event_id::text);

  WITH ids AS MATERIALIZED (
    SELECT i.* FROM public.issue_4273_combined_identities(v_event_brand, v_sources) i
  ), decided AS MATERIALIZED (
    SELECT d.* FROM public.issue_4273_decided_people(v_campaign.account_id, v_event_brand, v_sources, v_campaign.channel) d
     WHERE d.allowed AND d.normalized_contact IS NOT NULL
  ), named AS MATERIALIZED (
    SELECT d.*,
      (SELECT i.display_name FROM ids i
        WHERE i.person_key = d.person_key AND i.subject = d.subject
          AND (i.brand_person_id = d.brand_person_id OR i.buyer_key = d.buyer_key)
        ORDER BY i.node LIMIT 1) AS name,
      (SELECT i.buyer_email FROM ids i
        WHERE d.subject = 'buyer' AND i.buyer_key = d.buyer_key LIMIT 1) AS buyer_email
    FROM decided d
  ), numbered AS MATERIALIZED (
    SELECT n.*, row_number() OVER ()::text AS verdict_key FROM named n
  ), verdict_set AS MATERIALIZED (
    -- #4972: issue_4273_send_verdict for every decided person in one pass (same arguments).
    SELECT v.k, v.verdict FROM public.issue_4972_send_verdicts(v_campaign.account_id, v_event_brand, v_campaign.channel,
      (SELECT jsonb_agg(jsonb_build_object('k', n.verdict_key, 'address', n.normalized_contact,
                 'brand_person_id', n.brand_person_id, 'user_id', n.user_id, 'buyer_email', n.buyer_email))
         FROM numbered n)) v
  ), judged AS MATERIALIZED (
    SELECT n.*, vs.verdict FROM numbered n LEFT JOIN verdict_set vs ON vs.k = n.verdict_key
  ), sendable AS MATERIALIZED (
    SELECT DISTINCT ON (lower(j.normalized_contact)) j.*
      FROM judged j WHERE j.verdict = 'send'
     ORDER BY lower(j.normalized_contact), CASE j.subject WHEN 'book' THEN 0 ELSE 1 END, j.person_key
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'contact_key', COALESCE(s.brand_person_id::text, s.buyer_key, s.person_key),
    'display_name', COALESCE(NULLIF(btrim(s.name), ''), 'there'),
    'first_name', COALESCE(NULLIF(split_part(btrim(COALESCE(s.name, '')), ' ', 1), ''), 'there'),
    'raw_email', CASE WHEN v_campaign.channel = 'email' THEN s.normalized_contact END,
    'raw_phone', CASE WHEN v_campaign.channel = 'sms' THEN s.normalized_contact END,
    'order_count', 0, 'total_spend_minor', 0, 'total_spend_currency', 'USD',
    'last_event_id', v_event_id, 'last_event_name', v_event_title, 'last_purchase_at', NULL,
    'email_marketing_ok', v_campaign.channel = 'email',
    'sms_marketing_ok', v_campaign.channel = 'sms',
    'receive_reason', CASE s.subject WHEN 'book' THEN 'rsvp' ELSE 'bought' END
  ) ORDER BY COALESCE(s.brand_person_id::text, s.buyer_key, s.person_key)), '[]'::jsonb) INTO v_rows
  FROM sendable s;

  RETURN jsonb_build_object('rows', v_rows, 'brand_id', v_event_brand, 'reach', jsonb_build_object(
    'total', jsonb_array_length(v_rows),
    'reachable_email', CASE WHEN v_campaign.channel = 'email' THEN jsonb_array_length(v_rows) ELSE 0 END,
    'reachable_sms', CASE WHEN v_campaign.channel = 'sms' THEN jsonb_array_length(v_rows) ELSE 0 END));
END;
$function$;

COMMIT;
