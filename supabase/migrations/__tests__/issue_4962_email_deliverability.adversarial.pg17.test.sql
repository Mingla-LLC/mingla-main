-- MINGLA-INVARIANT: I-HOST-NEVER-SEES-COMPLAINER | issue #4962 | no host-callable (biz_*) deliverability RPC returns a complaint reason or a per-address flag; hosts read counts and states for their own brand only (H-*).
-- MINGLA-INVARIANT: I-HOLD-NEVER-TRANSACTIONAL | issue #4962 | hold state (brand_email_reputation) is read only by mkt_claim_campaigns, mkt_pacing_grant_v1, the evaluator and the host/admin read RPCs; no other database function references it (X-HOLD).
\set ON_ERROR_STOP on

-- Issue #4962 — deliverability, adversarial: RLS and grants on every new table and function, staff-only
-- writes with reasons, settings validation, host RPCs scoped to their own brand and never naming a
-- complainer, the lift / place / exempt / tier RPCs, the alert outbox, and the hold's blast radius.
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- Demo brands: Harmattan Club, Lantern Room.

BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION '#4962 deliverability adversarial FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE TEMP TABLE tx_people (who text PRIMARY KEY, id uuid NOT NULL, email text NOT NULL) ON COMMIT DROP;
INSERT INTO tx_people VALUES
  ('staff', '49620000-0000-4000-9100-000000000001', 't4962adv-staff@mingla-fixture.org'),
  ('hostH', '49620000-0000-4000-9100-000000000002', 't4962adv-hosth@mingla-fixture.org'),
  ('hostL', '49620000-0000-4000-9100-000000000003', 't4962adv-hostl@mingla-fixture.org'),
  ('admin2', '49620000-0000-4000-9100-000000000004', 't4962adv-admin2@mingla-fixture.org');
INSERT INTO auth.users (id, email, created_at) SELECT id, email, now() FROM tx_people;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('t4962adv-staff@mingla-fixture.org', 'admin', 'active', now());
INSERT INTO public.creator_accounts (id, email, created_at) SELECT id, email, now() FROM tx_people WHERE who IN ('hostH', 'hostL');
INSERT INTO public.brands (id, account_id, name, slug, default_currency, payout_country, city, created_at) VALUES
  ('49620000-0000-4000-9100-0000000000b1', '49620000-0000-4000-9100-000000000002', 'Harmattan Club', 't4962adv-harmattan', 'NGN', 'NG', 'Lagos', now()),
  ('49620000-0000-4000-9100-0000000000b2', '49620000-0000-4000-9100-000000000003', 'Lantern Room', 't4962adv-lantern', 'GBP', 'GB', 'London', now());
INSERT INTO public.brand_team_members (brand_id, user_id, role, accepted_at)
VALUES ('49620000-0000-4000-9100-0000000000b1', '49620000-0000-4000-9100-000000000004', 'brand_admin', now());
INSERT INTO public.marketing_audiences (id, account_id, brand_id, name, query_definition) VALUES
  ('49620000-0000-4000-9100-0000000000d1', '49620000-0000-4000-9100-000000000002', '49620000-0000-4000-9100-0000000000b1', 'T4962adv', '{"kind":"brand_buyers","brand_id":"49620000-0000-4000-9100-0000000000b1"}');
INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status) VALUES
  ('49620000-0000-4000-9100-0000000000c1', '49620000-0000-4000-9100-000000000002', '49620000-0000-4000-9100-0000000000b1', '49620000-0000-4000-9100-0000000000d1', 'T4962adv', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'scheduled');
INSERT INTO public.marketing_messages (campaign_id, recipient_email, channel, status, sent_at, failure_reason, next_attempt_at) VALUES
  ('49620000-0000-4000-9100-0000000000c1', 'a@t4962adv.test', 'email', 'delivered', now(), NULL, NULL),
  ('49620000-0000-4000-9100-0000000000c1', 'b@t4962adv.test', 'email', 'deferred', NULL, 'paced', now() + interval '1 hour'),
  ('49620000-0000-4000-9100-0000000000c1', 'c@t4962adv.test', 'email', 'deferred', NULL, 'held', now() + interval '1 hour'),
  ('49620000-0000-4000-9100-0000000000c1', 'd@t4962adv.test', 'email', 'failed', NULL, 'paced_past_event', NULL),
  ('49620000-0000-4000-9100-0000000000c1', 'e@t4962adv.test', 'email', 'complained', now(), NULL, NULL);

-- Run p_sql as a person (authenticated), anon or the service role; errors come back as text.
CREATE FUNCTION pg_temp.as_(p_who text, p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE v_id uuid; v_email text; v_out text;
BEGIN
  IF p_who IN ('anon', 'service_role') THEN
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', p_who);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      PERFORM set_config('request.jwt.claims', json_build_object('role', p_who)::text, true);
      EXECUTE p_sql INTO v_out;
      RESET ROLE;
      RETURN v_out;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RETURN 'ERR:' || SQLSTATE || ':' || SQLERRM;
    END;
  END IF;
  SELECT id, email INTO STRICT v_id, v_email FROM tx_people WHERE who = p_who;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_id::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
    EXECUTE p_sql INTO v_out;
    RESET ROLE;
    RETURN v_out;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN 'ERR:' || SQLSTATE || ':' || SQLERRM;
  END;
END $fn$;

-- ── R: RLS and grants ───────────────────────────────────────────────────────
DO $r$
DECLARE
  t text;
  f regprocedure;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'email_deliverability_settings', 'email_deliverability_settings_audit', 'email_deliverability_suppressions',
    'email_pacing_grants', 'email_provider_backoff', 'email_provider_backoff_events', 'brand_email_reputation',
    'brand_email_reputation_events', 'campaign_hold_exemptions', 'brand_email_sending_tier',
    'brand_email_sending_tier_events', 'email_deliverability_alerts', 'email_deliverability_heartbeat'] LOOP
    PERFORM pg_temp.ok((SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass), 'R RLS on ' || t);
    PERFORM pg_temp.ok(NOT has_table_privilege('anon', 'public.' || t, 'SELECT') AND NOT has_table_privilege('authenticated', 'public.' || t, 'SELECT')
      AND NOT has_table_privilege('authenticated', 'public.' || t, 'INSERT'), 'R no client grant on ' || t);
    PERFORM pg_temp.ok(pg_temp.as_('hostH', format('SELECT count(*)::text FROM public.%I', t)) LIKE 'ERR:42501%', 'R a host cannot read ' || t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['email_daily_sent_v1', 'email_sending_domain_daily_v1'] LOOP
    PERFORM pg_temp.ok(NOT has_table_privilege('anon', 'public.' || t, 'SELECT') AND NOT has_table_privilege('authenticated', 'public.' || t, 'SELECT'),
      'R no client grant on view ' || t);
  END LOOP;
  -- Every new SECURITY DEFINER function pins its search_path and none is callable by anon.
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p
     WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
       AND (p.proname LIKE 'issue_4962_%' OR p.proname IN (
         'mkt_email_provider', 'mkt_deliverability_config_v1', 'mkt_email_deliverable_v1', 'mkt_email_engagement_v1',
         'mkt_brand_sending_identity_v1', 'mkt_pacing_grant_v1', 'mkt_pacing_grant_for_emails_v1', 'mkt_pacing_record_v1',
         'mkt_campaign_deliverability_note_v1', 'mkt_reputation_evaluate_v1', 'mkt_deliverability_alerts_claim_v1',
         'mkt_deliverability_alert_done_v1', 'mkt_deliverability_alert_enqueue_v1',
         'biz_brand_email_health_v1', 'biz_campaign_send_progress_v1', 'biz_brand_email_list_health_v1',
         'biz_brand_people_email_status_v1', 'biz_email_send_pacing_estimate_v1')
         OR p.proname LIKE 'admin\_%email\_%' AND p.proname LIKE '%\_v1' AND p.proname NOT LIKE 'admin\_email\_audience%')
  LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('anon', f, 'EXECUTE'), 'R anon cannot execute ' || f::text);
    PERFORM pg_temp.ok((SELECT NOT prosecdef OR EXISTS (SELECT 1 FROM unnest(proconfig) c WHERE c LIKE 'search_path=%') FROM pg_proc WHERE oid = f),
      'R fixed search_path on ' || f::text);
  END LOOP;
  -- Send-path functions are service-role only.
  FOREACH t IN ARRAY ARRAY['public.mkt_pacing_grant_v1(uuid,uuid,text,jsonb,text,text)', 'public.mkt_email_deliverable_v1(uuid,text[])',
                           'public.mkt_email_engagement_v1(uuid,text[])', 'public.mkt_reputation_evaluate_v1(timestamptz)',
                           'public.mkt_deliverability_alerts_claim_v1(integer)', 'private.issue_4962_email_suppressed(text,uuid,boolean)'] LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', t, 'EXECUTE') AND has_function_privilege('service_role', t, 'EXECUTE'),
      'R service role only: ' || t);
  END LOOP;
  PERFORM pg_temp.ok(pg_temp.as_('hostH', $q$SELECT public.mkt_pacing_grant_v1(NULL, NULL, 'host_blast', '[]')::text$q$) LIKE 'ERR:42501%',
    'R a host cannot ask for a grant');
END $r$;

-- ── A: staff-only writes, reasons, settings validation ─────────────────────
DO $a$
DECLARE
  v text;
BEGIN
  PERFORM pg_temp.ok(pg_temp.as_('hostH', $q$SELECT public.admin_set_email_deliverability_setting_v1('pacing_mode', '"on"', 'turning it on for my brand')::text$q$) LIKE 'ERR:42501%',
    'A a host cannot change a setting');
  PERFORM pg_temp.ok(pg_temp.as_('anon', $q$SELECT public.admin_email_health_overview_v1()::text$q$) LIKE 'ERR:42501%', 'A anon cannot read the Email health page');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_set_email_deliverability_setting_v1('nope_key', '"on"', 'a reason long enough')::text$q$) LIKE 'ERR:22023%setting_unknown%',
    'A an unknown key is refused');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_set_email_deliverability_setting_v1('pacing_mode', '"maybe"', 'a reason long enough')::text$q$) LIKE 'ERR:22023%setting_invalid%',
    'A a bad mode is refused');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_set_email_deliverability_setting_v1('pacing_provider_hourly_floor', '{"apple":120}', 'a reason long enough')::text$q$) LIKE 'ERR:22023%setting_invalid%',
    'A a malformed floor object is refused');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_set_email_deliverability_setting_v1('link_host', '"https://evil.test/m"', 'a reason long enough')::text$q$) LIKE 'ERR:22023%setting_invalid%',
    'A a foreign link host is refused');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_set_email_deliverability_setting_v1('pacing_mode', '"shadow"', 'short')::text$q$) LIKE 'ERR:22023%reason_required%',
    'A a short reason is refused');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_set_email_deliverability_setting_v1('sending_tiers_on_at', '"2026-01-01T00:00:00Z"', 'a reason long enough')::text$q$) LIKE 'ERR:22023%setting_unknown%',
    'A the grandfather cut-off is never set by hand');
  v := pg_temp.as_('staff', $q$SELECT public.admin_set_email_deliverability_setting_v1('sending_tiers_mode', '"on"', 'Seth go for the tier switch-on')::text$q$);
  PERFORM pg_temp.ok(v NOT LIKE 'ERR:%', 'A staff turns sending tiers on: ' || v);
  PERFORM pg_temp.ok((SELECT jsonb_typeof(value) = 'string' FROM public.email_deliverability_settings WHERE key = 'sending_tiers_on_at'),
    'A the first switch-on writes the grandfather cut-off');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.email_deliverability_settings_audit WHERE key = 'sending_tiers_mode'
      AND new_value = '"on"' AND changed_by = '49620000-0000-4000-9100-000000000001' AND reason = 'Seth go for the tier switch-on'),
    'A the change is audited with who and why');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_promote_shadow_suppressions_v1('promote the shadow rows')::text$q$) LIKE 'ERR:55000%',
    'A shadow rows are promoted only once suppression is on');
END $a$;

-- ── H: host RPCs ────────────────────────────────────────────────────────────
DO $h$
DECLARE
  v text;
BEGIN
  UPDATE public.email_deliverability_settings SET value = '"on"' WHERE key IN ('reputation_mode', 'suppression_mode');
  INSERT INTO public.brand_email_reputation (brand_id, state, shadow_state, trigger_metric, window_start, evaluated_at, held_at)
  VALUES ('49620000-0000-4000-9100-0000000000b1', 'held', 'held', 'complaint', now(), now(), now());
  v := pg_temp.as_('hostH', $q$SELECT public.biz_brand_email_health_v1('49620000-0000-4000-9100-0000000000b1')::text$q$);
  PERFORM pg_temp.ok((v::jsonb)->>'state' = 'held' AND (v::jsonb)->>'metric' = 'complaint', 'H the host sees their own hold and its kind');
  PERFORM pg_temp.ok(NOT (v::jsonb ? 'complained') AND NOT (v::jsonb ? 'complaint_rate') AND v NOT LIKE '%@%', 'H no counts of complainers, no address');
  PERFORM pg_temp.ok(pg_temp.as_('hostL', $q$SELECT public.biz_brand_email_health_v1('49620000-0000-4000-9100-0000000000b1')::text$q$) LIKE 'ERR:42501%',
    'H another brand''s host is refused');
  PERFORM pg_temp.ok(pg_temp.as_('anon', $q$SELECT public.biz_brand_email_health_v1('49620000-0000-4000-9100-0000000000b1')::text$q$) LIKE 'ERR:42501%',
    'H anon is refused');
  v := pg_temp.as_('hostH', $q$SELECT public.biz_campaign_send_progress_v1('49620000-0000-4000-9100-0000000000c1')::text$q$);
  PERFORM pg_temp.ok((v::jsonb)->>'sent' = '2' AND (v::jsonb)->>'waiting_paced' = '1' AND (v::jsonb)->>'waiting_held' = '1'
      AND (v::jsonb)->>'not_sent_event_started' = '1' AND (v::jsonb)->>'total' = '5',
    'H progress counts sent / paced / held / past the event: ' || v);
  PERFORM pg_temp.ok(v NOT LIKE '%complain%' AND v NOT LIKE '%@%', 'H progress never names a complainer or an address');
  PERFORM pg_temp.ok(pg_temp.as_('hostL', $q$SELECT public.biz_campaign_send_progress_v1('49620000-0000-4000-9100-0000000000c1')::text$q$) LIKE 'ERR:42501%',
    'H another brand cannot read the progress');
  v := pg_temp.as_('hostH', $q$SELECT public.biz_brand_email_list_health_v1('49620000-0000-4000-9100-0000000000b1')::text$q$);
  PERFORM pg_temp.ok((v::jsonb) ?& ARRAY['undeliverable', 'opted_out'] AND (SELECT count(*) FROM jsonb_object_keys(v::jsonb)) = 2,
    'H list health is two counts only');
  -- Per-person labels: a hard bounce reads 'bounced'; a spam complaint reads exactly like an opt-out.
  INSERT INTO public.brand_people (id, brand_id, display_name) VALUES
    ('49620000-0000-4000-9100-0000000000e1', '49620000-0000-4000-9100-0000000000b1', 'Bounced Guest'),
    ('49620000-0000-4000-9100-0000000000e2', '49620000-0000-4000-9100-0000000000b1', 'Complaining Guest'),
    ('49620000-0000-4000-9100-0000000000e3', '49620000-0000-4000-9100-0000000000b1', 'Happy Guest'),
    ('49620000-0000-4000-9100-0000000000e4', '49620000-0000-4000-9100-0000000000b2', 'Other Brand Guest');
  INSERT INTO public.brand_person_contact_methods (brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary) VALUES
    ('49620000-0000-4000-9100-0000000000b1', '49620000-0000-4000-9100-0000000000e1', 'email', 'gone@t4962adv.test', 'brand_owned', true, true),
    ('49620000-0000-4000-9100-0000000000b1', '49620000-0000-4000-9100-0000000000e2', 'email', 'angry@t4962adv.test', 'brand_owned', true, true),
    ('49620000-0000-4000-9100-0000000000b1', '49620000-0000-4000-9100-0000000000e3', 'email', 'happy@t4962adv.test', 'brand_owned', true, true),
    ('49620000-0000-4000-9100-0000000000b2', '49620000-0000-4000-9100-0000000000e4', 'email', 'gone2@t4962adv.test', 'brand_owned', true, true);
  INSERT INTO public.email_deliverability_suppressions (email_normalized, scope, reason, mode_at_write) VALUES
    ('gone@t4962adv.test', 'global', 'hard_bounce', 'on'), ('angry@t4962adv.test', 'global', 'complaint', 'on'),
    ('gone2@t4962adv.test', 'global', 'hard_bounce', 'on');
  v := pg_temp.as_('hostH', $q$SELECT public.biz_brand_email_list_health_v1('49620000-0000-4000-9100-0000000000b1')::text$q$);
  PERFORM pg_temp.ok(v::jsonb = '{"undeliverable": 1, "opted_out": 1}'::jsonb,
    'H list health: 1 can''t receive (bounce), 1 opted out (the complainer), never the other brand''s people: ' || v);
  v := pg_temp.as_('hostH', $q$SELECT public.biz_brand_people_email_status_v1('49620000-0000-4000-9100-0000000000b1',
        ARRAY['49620000-0000-4000-9100-0000000000e1','49620000-0000-4000-9100-0000000000e2','49620000-0000-4000-9100-0000000000e3','49620000-0000-4000-9100-0000000000e4']::uuid[])::text$q$);
  PERFORM pg_temp.ok(v::jsonb @> '[{"brand_person_id":"49620000-0000-4000-9100-0000000000e1","status":"bounced"},{"brand_person_id":"49620000-0000-4000-9100-0000000000e2","status":"opted_out"}]'::jsonb
      AND jsonb_array_length(v::jsonb) = 2,
    'H per person: bounced reads Email bounced, the complainer reads opted out, others nothing (even if asked): ' || v);
  PERFORM pg_temp.ok(v NOT LIKE '%complain%', 'H the per-person answer never says complaint');
  PERFORM pg_temp.ok(pg_temp.as_('hostL', $q$SELECT public.biz_brand_people_email_status_v1('49620000-0000-4000-9100-0000000000b1', ARRAY[]::uuid[])::text$q$) LIKE 'ERR:42501%',
    'H another brand cannot read the labels');
  -- The composer estimate: off → never paced; on → a 600-person send on a fresh brand paces (500 now).
  v := pg_temp.as_('hostH', $q$SELECT public.biz_email_send_pacing_estimate_v1('49620000-0000-4000-9100-0000000000b1', 600)::text$q$);
  PERFORM pg_temp.ok((v::jsonb)->>'will_pace' = 'false', 'H estimate: pacing not on, never paced');
  UPDATE public.email_deliverability_settings SET value = '"on"' WHERE key = 'pacing_mode';
  v := pg_temp.as_('hostH', $q$SELECT public.biz_email_send_pacing_estimate_v1('49620000-0000-4000-9100-0000000000b1', 600)::text$q$);
  PERFORM pg_temp.ok((v::jsonb)->>'will_pace' = 'true' AND (v::jsonb)->>'sendable_now' = '500' AND (v::jsonb)->>'eta' IS NOT NULL,
    'H estimate: 600 on a fresh brand goes 500 now, the rest by about tomorrow: ' || v);
  v := pg_temp.as_('hostH', $q$SELECT public.biz_email_send_pacing_estimate_v1('49620000-0000-4000-9100-0000000000b1', 390)::text$q$);
  PERFORM pg_temp.ok((v::jsonb)->>'will_pace' = 'false', 'H estimate: a normal 390-person send is not paced');
  UPDATE public.email_deliverability_settings SET value = '"off"' WHERE key = 'pacing_mode';
  -- No biz_* function in the set returns a complaint reason value or a complaint-named key (the banner's
  -- metric kind is the hold's own trigger, never a person or a suppression reason).
  PERFORM pg_temp.ok(NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname IN ('biz_brand_email_health_v1', 'biz_campaign_send_progress_v1', 'biz_brand_email_list_health_v1',
                                            'biz_brand_people_email_status_v1', 'biz_email_send_pacing_estimate_v1')
       AND (prosrc ~ '''complaint''' OR prosrc ~ '''complain[a-z_]*'',')),
    'H no host RPC can return a complaint reason or key');
END $h$;

-- ── L: lift / place / exempt / tier (staff) ─────────────────────────────────
DO $l$
DECLARE
  v text;
BEGIN
  PERFORM pg_temp.ok(pg_temp.as_('hostH', $q$SELECT public.admin_lift_brand_email_hold_v1('49620000-0000-4000-9100-0000000000b1', 'I promise to send fewer emails from now on')::text$q$) LIKE 'ERR:42501%',
    'L a host cannot lift their own hold');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_lift_brand_email_hold_v1('49620000-0000-4000-9100-0000000000b1', 'too short')::text$q$) LIKE 'ERR:22023%reason_required%',
    'L a lift needs a 20-character reason');
  INSERT INTO public.brand_email_sending_tier (brand_id, tier, reason, shadow_tier, shadow_reason)
  VALUES ('49620000-0000-4000-9100-0000000000b1', 'campaigns', 'grandfathered', 'campaigns', 'grandfathered');
  v := pg_temp.as_('staff', $q$SELECT public.admin_lift_brand_email_hold_v1('49620000-0000-4000-9100-0000000000b1', 'Spoke to the host, list cleaned, lifting')::text$q$);
  PERFORM pg_temp.ok(v NOT LIKE 'ERR:%' AND (v::jsonb)->>'probation_until' IS NOT NULL, 'L lift with probation (default): ' || v);
  PERFORM pg_temp.ok((SELECT state = 'ok' AND last_lifted_at IS NOT NULL AND probation_until > now() + interval '6 days'
                        FROM public.brand_email_reputation WHERE brand_id = '49620000-0000-4000-9100-0000000000b1'),
    'L state ok, window reset, 7-day probation');
  PERFORM pg_temp.ok((SELECT tier = 'updates' AND reason = 'probation' AND pre_probation_reason = 'grandfathered'
                        FROM public.brand_email_sending_tier WHERE brand_id = '49620000-0000-4000-9100-0000000000b1'),
    'L probation moves the brand to updates. (tiers on)');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.email_deliverability_alerts WHERE kind = 'brand_lifted' AND brand_id = '49620000-0000-4000-9100-0000000000b1'),
    'L the host is emailed that campaigns are back on');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.brand_email_reputation_events WHERE brand_id = '49620000-0000-4000-9100-0000000000b1'
      AND mode = 'staff' AND to_state = 'ok' AND actor = '49620000-0000-4000-9100-000000000001'),
    'L the lift is recorded with the staff member');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_lift_brand_email_hold_v1('49620000-0000-4000-9100-0000000000b1', 'Spoke to the host, list cleaned, lifting')::text$q$) LIKE 'ERR:55000%brand_not_held%',
    'L lifting a brand that is not held is refused');
  v := pg_temp.as_('staff', $q$SELECT public.admin_place_brand_email_hold_v1('49620000-0000-4000-9100-0000000000b2', 'Purchased list reported by a guest, pausing')::text$q$);
  PERFORM pg_temp.ok((SELECT state = 'held' AND trigger_metric = 'manual' FROM public.brand_email_reputation WHERE brand_id = '49620000-0000-4000-9100-0000000000b2'),
    'L a manual hold');
  v := pg_temp.as_('staff', $q$SELECT public.admin_exempt_campaign_from_hold_v1('49620000-0000-4000-9100-0000000000c1', 'Venue change notice to every ticket holder')::text$q$);
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.campaign_hold_exemptions WHERE campaign_id = '49620000-0000-4000-9100-0000000000c1'), 'L one campaign exempted');
  PERFORM pg_temp.ok(pg_temp.as_('staff', $q$SELECT public.admin_set_brand_sending_tier_v1('49620000-0000-4000-9100-0000000000b2', 'news', 'Moving this brand somewhere odd')::text$q$) LIKE 'ERR:22023%tier_invalid%',
    'L a tier other than campaigns / updates is refused');
  v := pg_temp.as_('staff', $q$SELECT public.admin_set_brand_sending_tier_v1('49620000-0000-4000-9100-0000000000b2', 'updates', 'Grandfathered brand behaving badly, moving')::text$q$);
  PERFORM pg_temp.ok((SELECT tier = 'updates' AND reason = 'staff' FROM public.brand_email_sending_tier WHERE brand_id = '49620000-0000-4000-9100-0000000000b2'),
    'L staff move to updates.');
  v := pg_temp.as_('staff', $q$SELECT public.admin_set_brand_sending_tier_v1('49620000-0000-4000-9100-0000000000b2', NULL, 'Returning this brand to the normal rules')::text$q$);
  PERFORM pg_temp.ok((SELECT reason <> 'staff' AND staff_set_by IS NULL FROM public.brand_email_sending_tier WHERE brand_id = '49620000-0000-4000-9100-0000000000b2'),
    'L null returns the brand to the rules');
  -- The drawer and lookup are staff-only and complete.
  v := pg_temp.as_('staff', $q$SELECT public.admin_brand_email_health_v1('49620000-0000-4000-9100-0000000000b1')::text$q$);
  PERFORM pg_temp.ok((v::jsonb) ?& ARRAY['reputation', 'events', 'campaigns', 'tier', 'graduation', 'tier_events'], 'L the drawer has every section');
  PERFORM pg_temp.ok(pg_temp.as_('hostH', $q$SELECT public.admin_email_suppression_lookup_v1('a@t4962adv.test')::text$q$) LIKE 'ERR:42501%',
    'L a host cannot look an address up');
  v := pg_temp.as_('staff', $q$SELECT public.admin_email_health_overview_v1()::text$q$);
  PERFORM pg_temp.ok((v::jsonb) ?& ARRAY['providers', 'brands', 'sending_addresses', 'suppressions', 'alerts_unsent', 'heartbeat'], 'L the overview has every panel');
END $l$;

-- ── O: alert outbox ─────────────────────────────────────────────────────────
DO $o$
DECLARE
  v jsonb;
BEGIN
  DELETE FROM public.email_deliverability_heartbeat;
  v := public.mkt_deliverability_alerts_claim_v1(20);
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM jsonb_array_elements(v) a WHERE a->>'kind' = 'evaluator_stale'),
    'O a missing heartbeat while a mode is on alerts ops (no silent failure)');
  PERFORM pg_temp.ok((SELECT a->'host_recipients' @> '["t4962adv-hosth@mingla-fixture.org", "t4962adv-admin2@mingla-fixture.org"]'::jsonb
                        FROM jsonb_array_elements(v) a WHERE a->>'kind' = 'brand_lifted'),
    'O a lift is emailed to the owner and brand admins');
  PERFORM pg_temp.ok((SELECT a->'host_recipients' = '[]'::jsonb FROM jsonb_array_elements(v) a WHERE a->>'kind' = 'evaluator_stale'),
    'O ops-only alerts carry no host recipients');
  PERFORM pg_temp.ok(jsonb_array_length(public.mkt_deliverability_alerts_claim_v1(20)) = 0, 'O a claimed alert is not claimed twice');
  PERFORM public.mkt_deliverability_alert_done_v1((SELECT (a->>'id')::uuid FROM jsonb_array_elements(v) a WHERE a->>'kind' = 'brand_lifted'), false, 'host_send_failed');
  PERFORM pg_temp.ok((SELECT sent_at IS NULL AND attempts = 1 AND claimed_at IS NULL AND last_error = 'host_send_failed'
                        FROM public.email_deliverability_alerts WHERE kind = 'brand_lifted'),
    'O a failed send stays unsent and claimable');
END $o$;

-- ── X: the hold's blast radius (I-HOLD-NEVER-TRANSACTIONAL) ─────────────────
DO $x$
BEGIN
  PERFORM pg_temp.ok(NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.prosrc LIKE '%brand_email_reputation%'
       AND p.proname NOT IN ('mkt_claim_campaigns', 'mkt_pacing_grant_v1', 'mkt_reputation_evaluate_v1',
         'issue_4962_tier_progress', 'mkt_deliverability_alert_done_v1', 'biz_brand_email_health_v1',
         'admin_lift_brand_email_hold_v1', 'admin_place_brand_email_hold_v1', 'admin_exempt_campaign_from_hold_v1',
         'admin_email_health_overview_v1', 'admin_brand_email_health_v1', 'biz_email_send_pacing_estimate_v1')),
    'X only the claim, the grant, the evaluator and the host/admin read and write RPCs read the hold');
END $x$;

ROLLBACK;
