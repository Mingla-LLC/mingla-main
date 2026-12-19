-- Issue #4962 — deliverability backfill (idempotent; changes no send while every mode is off).
--
-- 1. Historic suppressions from marketing_email_events, for mail From a Mingla promotional
--    domain, all written mode_at_write='shadow' (counted, never enforced). They are enforced only
--    when staff turn suppression_mode on and run admin_promote_shadow_suppressions_v1(reason).
--      hard bounce (Permanent)        → global 'hard_bounce', no expiry
--      complaint                      → global 'complaint', no expiry
--      repeat soft bounce             → global 'soft_bounce_repeat' when, in the 14 days up to the
--                                       address's last counted transient bounce, it had ≥3 such bounces
--                                       on ≥2 distinct days; expires 30 days after that last bounce
--                                       (already expired → not written).
-- 2. One sending-tier row per brand that has ever sent a host campaign email:
--    campaigns. / 'grandfathered' (shadow the same). No existing host's From changes, ever, from this.

BEGIN;
-- Fail fast rather than queue behind a long reader (as the foundation file).
SET LOCAL lock_timeout = '5s';

DO $backfill$
DECLARE
  v_rule jsonb := COALESCE((SELECT value FROM public.email_deliverability_settings WHERE key = 'soft_bounce_rule'),
    '{"count":3,"window_days":14,"min_distinct_days":2,"pause_days":30,"subtypes":["MailboxFull","General","Undetermined",null]}');
  v_hard integer;
  v_complaint integer;
  v_soft integer;
  v_tiers integer;
BEGIN
  WITH ev AS (
    SELECT e.svix_id, e.event_type, e.payload,
           COALESCE(lower(btrim(m.recipient_email)), public.issue_4962_event_recipient(e.payload)) AS email,
           c.brand_id,
           COALESCE(NULLIF(e.payload->>'created_at', '')::timestamptz, e.received_at) AS at
      FROM public.marketing_email_events e
      LEFT JOIN public.marketing_messages m ON m.id = e.message_id
      LEFT JOIN public.marketing_campaigns c ON c.id = m.campaign_id
     WHERE e.event_type IN ('email.bounced', 'email.complained')
       AND lower(COALESCE(e.payload->'data'->>'from', ''))
           ~ '(^|<)[^<>@[:space:]]+@(campaigns|updates|news)[.]usemingla[.]com>?[[:space:]]*$'
  ), firsts AS (
    SELECT DISTINCT ON (ev.email, kind) ev.email, ev.svix_id, ev.brand_id, kind
      FROM (SELECT ev.*, CASE WHEN ev.event_type = 'email.complained' THEN 'complaint' ELSE 'hard_bounce' END AS kind
              FROM ev
             WHERE ev.event_type = 'email.complained' OR ev.payload->'data'->'bounce'->>'type' = 'Permanent') ev
     WHERE ev.email IS NOT NULL AND position('@' IN ev.email) > 1
     ORDER BY ev.email, kind, ev.at
  ), ins AS (
    INSERT INTO public.email_deliverability_suppressions
      (email_normalized, scope, reason, source_svix_id, source_brand_id, mode_at_write)
    SELECT f.email, 'global', f.kind, f.svix_id, f.brand_id, 'shadow' FROM firsts f
    ON CONFLICT (email_normalized, scope, (COALESCE(brand_id, '00000000-0000-0000-0000-000000000000'::uuid)), reason)
      WHERE lifted_at IS NULL DO NOTHING
    RETURNING reason
  )
  SELECT count(*) FILTER (WHERE reason = 'hard_bounce'), count(*) FILTER (WHERE reason = 'complaint')
    INTO v_hard, v_complaint FROM ins;

  WITH soft AS (
    SELECT public.issue_4962_event_recipient(e.payload) AS email, e.svix_id,
           COALESCE(NULLIF(e.payload->>'created_at', '')::timestamptz, e.received_at) AS at
      FROM public.marketing_email_events e
     WHERE e.event_type = 'email.bounced'
       AND COALESCE(e.payload->'data'->'bounce'->>'type', '') <> 'Permanent'
       AND lower(COALESCE(e.payload->'data'->>'from', ''))
           ~ '(^|<)[^<>@[:space:]]+@(campaigns|updates|news)[.]usemingla[.]com>?[[:space:]]*$'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_rule->'subtypes') st
                    WHERE (jsonb_typeof(st) = 'null' AND e.payload->'data'->'bounce'->>'subType' IS NULL)
                       OR (jsonb_typeof(st) = 'string' AND st #>> '{}' = e.payload->'data'->'bounce'->>'subType'))
  ), last AS (
    SELECT DISTINCT ON (s.email) s.email, s.svix_id, s.at FROM soft s
     WHERE s.email IS NOT NULL ORDER BY s.email, s.at DESC
  ), qualified AS (
    SELECT l.email, l.svix_id, l.at
      FROM last l JOIN soft s ON s.email = l.email
       AND s.at BETWEEN l.at - make_interval(days => (v_rule->>'window_days')::int) AND l.at
     GROUP BY l.email, l.svix_id, l.at
    HAVING count(*) >= (v_rule->>'count')::int
       AND count(DISTINCT (s.at AT TIME ZONE 'UTC')::date) >= (v_rule->>'min_distinct_days')::int
  ), ins AS (
    INSERT INTO public.email_deliverability_suppressions
      (email_normalized, scope, reason, source_svix_id, expires_at, mode_at_write)
    SELECT q.email, 'global', 'soft_bounce_repeat', q.svix_id,
           q.at + make_interval(days => (v_rule->>'pause_days')::int), 'shadow'
      FROM qualified q
     WHERE q.at + make_interval(days => (v_rule->>'pause_days')::int) > now()
    ON CONFLICT (email_normalized, scope, (COALESCE(brand_id, '00000000-0000-0000-0000-000000000000'::uuid)), reason)
      WHERE lifted_at IS NULL DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_soft FROM ins;

  WITH brands_sent AS (
    SELECT DISTINCT c.brand_id FROM public.marketing_campaigns c
     WHERE c.channel = 'email' AND c.brand_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.marketing_messages m
                    WHERE m.campaign_id = c.id AND m.channel = 'email' AND m.sent_at IS NOT NULL)
  ), ins AS (
    INSERT INTO public.brand_email_sending_tier(brand_id, tier, reason, shadow_tier, shadow_reason)
    SELECT b.brand_id, 'campaigns', 'grandfathered', 'campaigns', 'grandfathered' FROM brands_sent b
    ON CONFLICT (brand_id) DO NOTHING
    RETURNING brand_id
  ), ev AS (
    INSERT INTO public.brand_email_sending_tier_events(brand_id, from_tier, to_tier, from_reason, to_reason, mode, actor)
    SELECT i.brand_id, NULL, 'campaigns', NULL, 'grandfathered', 'backfill', 'migration' FROM ins i
    RETURNING 1
  )
  SELECT count(*) INTO v_tiers FROM ev;

  RAISE NOTICE '#4962 backfill: shadow suppressions hard_bounce=% complaint=% soft_bounce_repeat=%; grandfathered tier rows=%',
    v_hard, v_complaint, v_soft, v_tiers;
END
$backfill$;

COMMIT;
