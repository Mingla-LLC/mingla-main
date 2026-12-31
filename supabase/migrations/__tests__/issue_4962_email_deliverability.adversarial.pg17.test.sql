-- MINGLA-INVARIANT: I-STOPPED-CAMPAIGN-STAYS-STOPPED | issue #4962 | after biz_campaign_stop_sending_v1 no write puts the campaign back to scheduled/sending/sent and no recipient of it is queued again; waiting recipients read failed/stopped_by_host (ST).
-- MINGLA-INVARIANT: I-HOST-NEVER-SEES-COMPLAINER | issue #4962 | no host-callable (biz_*) deliverability RPC returns a complaint reason or a per-address flag; hosts read counts and states for their own brand only (H-*).
-- MINGLA-INVARIANT: I-HOLD-NEVER-TRANSACTIONAL | issue #4962 | hold state (brand_email_reputation) is read only by mkt_claim_campaigns, mkt_pacing_grant_v1, the evaluator and the host/admin read RPCs; no other database function references it (X-HOLD).
\set ON_ERROR_STOP on

-- Issue #4962 — deliverability, adversarial: RLS and grants on every new table and function, staff-only
-- writes with reasons, settings validation, host RPCs scoped to their own brand and never naming a
-- complainer, the lift / place / exempt / tier RPCs, the alert outbox, and the hold's blast radius;
-- stopping a send (ST), Message all rows in brand reputation (MA), the next From address (AD), and
-- the Admin 7-day trend (TR).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- Demo brands: Harmattan Club, Lantern Room.


-- Suites that run earlier in the migrations lane (#4422) re-apply their own older migration, which
-- re-creates mkt_ingest_email_event and mkt_reconcile_email_event without the deliverability
-- steps. Re-apply this issue's functions (idempotent) so the suite tests the shipped bodies.
-- That file's issue_4273_decided_people calls a helper 20290414004764 dropped (#4764), so its body
-- is not checked on the way in, and 20290414004764 then puts the current body back.
SET check_function_bodies = off;
\ir ../20290315124962_issue_4962_email_deliverability_functions.sql
RESET check_function_bodies;
\ir ../20290414004764_issue_4764_phone_contacts_get_blasts.sql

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
         'biz_brand_people_email_status_v1', 'biz_email_send_pacing_estimate_v1',
         'biz_campaign_stop_sending_v1', 'biz_brand_sending_address_v1', 'mkt_unfinished_message_unsubscribed_v1')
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
  -- PF: a paced campaign's finish date respects the daily allowance, the same date the composer
  -- estimate gives for the same count (228 waiting on 100 a day: two more days, never "today").
  UPDATE public.email_deliverability_settings SET value = '100' WHERE key = 'pacing_brand_daily_floor';
  INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, paced_at) VALUES
    ('49620000-0000-4000-9100-0000000000c7', '49620000-0000-4000-9100-000000000002', '49620000-0000-4000-9100-0000000000b1',
     '49620000-0000-4000-9100-0000000000d1', 'T4962adv paced', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'sending', now());
  INSERT INTO public.marketing_messages (campaign_id, recipient_email, channel, status, failure_reason, next_attempt_at)
  SELECT '49620000-0000-4000-9100-0000000000c7', 'pf' || g || '@t4962adv.test', 'email', 'deferred', 'paced', now() + interval '10 minutes'
    FROM generate_series(1, 228) g;
  v := pg_temp.as_('hostH', $q$SELECT public.biz_campaign_send_progress_v1('49620000-0000-4000-9100-0000000000c7')::text$q$);
  PERFORM pg_temp.ok((v::jsonb)->>'waiting_paced' = '228'
      AND ((v::jsonb)->>'eta')::timestamptz = public.issue_4962_next_day(now()) + interval '1 day 8 hours',
    'PF 228 paced on 100 a day finish the day after tomorrow (UTC), not in minutes: ' || v);
  PERFORM pg_temp.ok(((v::jsonb)->>'eta')::timestamptz = (pg_temp.as_('hostH',
      $q$SELECT public.biz_email_send_pacing_estimate_v1('49620000-0000-4000-9100-0000000000b1', 228)->>'eta'$q$))::timestamptz,
    'PF progress and the composer estimate give the same finish for the same count');
  DELETE FROM public.marketing_messages WHERE campaign_id = '49620000-0000-4000-9100-0000000000c7';
  DELETE FROM public.marketing_campaigns WHERE id = '49620000-0000-4000-9100-0000000000c7';
  UPDATE public.email_deliverability_settings SET value = '500' WHERE key = 'pacing_brand_daily_floor';
  UPDATE public.email_deliverability_settings SET value = '"off"' WHERE key = 'pacing_mode';
  -- No biz_* function in the set returns a complaint reason value or a complaint-named key (the banner's
  -- metric kind is the hold's own trigger, never a person or a suppression reason).
  PERFORM pg_temp.ok(NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname IN ('biz_brand_email_health_v1', 'biz_campaign_send_progress_v1', 'biz_brand_email_list_health_v1',
                                            'biz_brand_people_email_status_v1', 'biz_email_send_pacing_estimate_v1',
         'biz_campaign_stop_sending_v1', 'biz_brand_sending_address_v1', 'mkt_unfinished_message_unsubscribed_v1')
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
  -- #4972 (K): the audit row names the campaign that was let go.
  PERFORM pg_temp.ok((SELECT e.metrics->>'exempt_campaign_name' = 'T4962adv' FROM public.brand_email_reputation_events e
                       WHERE e.brand_id = '49620000-0000-4000-9100-0000000000b1'
                         AND e.metrics->>'exempt_campaign_id' = '49620000-0000-4000-9100-0000000000c1'),
    'L the let-go audit row carries the campaign''s name');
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
  -- #4972 (J): Waiting counts a held Blast parked 'scheduled' and a Message all still 'sending' that
  -- waits on its resume time (paced or held); a Message all that is not waiting is not counted.
  INSERT INTO public.marketing_audiences (id, account_id, brand_id, name, query_definition) VALUES
    ('49620000-0000-4000-9100-0000000000d2', '49620000-0000-4000-9100-000000000003', '49620000-0000-4000-9100-0000000000b2', 'T4962adv L', '{"kind":"brand_buyers","brand_id":"49620000-0000-4000-9100-0000000000b2"}');
  INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, scheduled_for, held_at, paced_at, email_resume_at) VALUES
    ('49620000-0000-4000-9100-0000000000c7', '49620000-0000-4000-9100-000000000003', '49620000-0000-4000-9100-0000000000b2', '49620000-0000-4000-9100-0000000000d2', 'T4962adv held blast', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'scheduled', now() - interval '1 minute', now(), NULL, NULL),
    ('49620000-0000-4000-9100-0000000000c8', '49620000-0000-4000-9100-000000000003', '49620000-0000-4000-9100-0000000000b2', '49620000-0000-4000-9100-0000000000d2', 'T4962adv paced message all', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'sending', NULL, NULL, now(), now() + interval '1 hour'),
    ('49620000-0000-4000-9100-0000000000c9', '49620000-0000-4000-9100-000000000003', '49620000-0000-4000-9100-0000000000b2', '49620000-0000-4000-9100-0000000000d2', 'T4962adv running', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'sending', NULL, NULL, NULL, NULL);
  v := pg_temp.as_('staff', $q$SELECT public.admin_email_health_overview_v1()::text$q$);
  PERFORM pg_temp.ok((v::jsonb) ?& ARRAY['providers', 'brands', 'sending_addresses', 'suppressions', 'alerts_unsent', 'heartbeat'], 'L the overview has every panel');
  PERFORM pg_temp.ok((SELECT (b->>'campaigns_waiting')::int = 2 FROM jsonb_array_elements((v::jsonb)->'brands') b
                       WHERE b->>'brand_id' = '49620000-0000-4000-9100-0000000000b2'),
    'L Waiting counts the held Blast and the waiting Message all, not the one sending now');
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

-- ── ST: stop sending (biz_campaign_stop_sending_v1, I-STOPPED-CAMPAIGN-STAYS-STOPPED) ──────────
DO $st$
DECLARE
  v text;
  j jsonb;
  c1 constant uuid := '49620000-0000-4000-9100-0000000005c1';
  c2 constant uuid := '49620000-0000-4000-9100-0000000005c2';
  c3 constant uuid := '49620000-0000-4000-9100-0000000005c3';
BEGIN
  -- c1: a paced send mid-pass (live worker): 2 sent, 2 paced, 1 held, 1 queued with the provider right now.
  INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, paced_at, updated_at) VALUES
    (c1, '49620000-0000-4000-9100-000000000002', '49620000-0000-4000-9100-0000000000b1', '49620000-0000-4000-9100-0000000000d1', 'T4962 stop live', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'sending', now() - interval '1 hour', now()),
    (c2, '49620000-0000-4000-9100-000000000002', '49620000-0000-4000-9100-0000000000b1', '49620000-0000-4000-9100-0000000000d1', 'T4962 stop parked', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'scheduled', now() - interval '1 hour', now()),
    (c3, '49620000-0000-4000-9100-000000000002', '49620000-0000-4000-9100-0000000000b1', '49620000-0000-4000-9100-0000000000d1', 'T4962 stop sms', 'sms', '{"kind":"sms","body":"B"}', 'sending', NULL, now());
  INSERT INTO public.marketing_messages (campaign_id, recipient_email, channel, status, sent_at, failure_reason, next_attempt_at, provider_message_id) VALUES
    (c1, 's1@t4962stop.test', 'email', 'delivered', now(), NULL, NULL, 're-stop-1'),
    (c1, 's2@t4962stop.test', 'email', 'sent', now(), NULL, NULL, 're-stop-2'),
    (c1, 's3@t4962stop.test', 'email', 'deferred', NULL, 'paced', now() + interval '1 hour', NULL),
    (c1, 's4@t4962stop.test', 'email', 'deferred', NULL, 'paced', now() + interval '1 hour', NULL),
    (c1, 's5@t4962stop.test', 'email', 'deferred', NULL, 'held', now() + interval '1 hour', NULL),
    (c1, 's6@t4962stop.test', 'email', 'queued', NULL, NULL, NULL, NULL),
    (c2, 'p1@t4962stop.test', 'email', 'sent', now() - interval '1 hour', NULL, NULL, 're-stop-p1'),
    (c2, 'p2@t4962stop.test', 'email', 'deferred', NULL, 'paced', now() + interval '1 hour', NULL),
    (c2, 'p3@t4962stop.test', 'email', 'queued', NULL, NULL, NULL, NULL);

  PERFORM pg_temp.ok(pg_temp.as_('hostL', format('SELECT public.biz_campaign_stop_sending_v1(%L)::text', c1)) LIKE 'ERR:42501%',
    'ST another brand''s host cannot stop it');
  PERFORM pg_temp.ok(pg_temp.as_('anon', format('SELECT public.biz_campaign_stop_sending_v1(%L)::text', c1)) LIKE 'ERR:42501%',
    'ST anon cannot stop it');
  PERFORM pg_temp.ok(pg_temp.as_('hostH', format('SELECT public.biz_campaign_stop_sending_v1(%L)::text', c3)) LIKE 'ERR:22023%stop_not_supported%',
    'ST only email campaigns are stopped this way');
  PERFORM pg_temp.ok(pg_temp.as_('hostH', $q$SELECT public.biz_campaign_stop_sending_v1('49620000-0000-4000-9100-0000000000c1')::text$q$) NOT LIKE 'ERR:%',
    'ST a parked (scheduled, partly sent) campaign can be stopped by the owner');

  v := pg_temp.as_('admin2', format('SELECT public.biz_campaign_stop_sending_v1(%L)::text', c1));
  j := v::jsonb;
  PERFORM pg_temp.ok(j->>'stopped' = 'true' AND j->>'already' = 'false' AND j->>'sent' = '2' AND j->>'not_sent' = '3',
    'ST a brand admin stops a live paced send: 2 sent, 3 waiting stopped: ' || v);
  PERFORM pg_temp.ok((SELECT status = 'cancelled' AND failure_reason = 'stopped_by_host' AND stopped_at IS NOT NULL
                         AND stopped_by = '49620000-0000-4000-9100-000000000004' AND recipient_count = 2
                        FROM public.marketing_campaigns WHERE id = c1),
    'ST the campaign is cancelled / stopped_by_host with who and when');
  PERFORM pg_temp.ok((SELECT status FROM public.marketing_messages WHERE campaign_id = c1 AND recipient_email = 's6@t4962stop.test') = 'queued',
    'ST a row with the provider right now (live pass) is left for the worker to record');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.marketing_messages WHERE campaign_id = c1 AND status IN ('sent', 'delivered')) = 2,
    'ST nobody already sent is touched');

  v := pg_temp.as_('admin2', format('SELECT public.biz_campaign_stop_sending_v1(%L)::text', c1));
  PERFORM pg_temp.ok((v::jsonb)->>'already' = 'true' AND (v::jsonb)->>'not_sent' = '3', 'ST a second stop is a no-op: ' || v);

  -- The running worker cannot undo it.
  UPDATE public.marketing_campaigns SET status = 'scheduled', scheduled_for = now(), failure_reason = NULL WHERE id = c1;
  PERFORM pg_temp.ok((SELECT status = 'cancelled' AND failure_reason = 'stopped_by_host' FROM public.marketing_campaigns WHERE id = c1),
    'ST the budget re-park write cannot put it back to scheduled');
  UPDATE public.marketing_messages SET status = 'sent', sent_at = now(), provider_message_id = 're-stop-6'
   WHERE campaign_id = c1 AND recipient_email = 's6@t4962stop.test';
  PERFORM pg_temp.ok(public.mkt_finalize_campaign(c1) IS NOT NULL, 'ST the worker finalizes');
  PERFORM pg_temp.ok((SELECT status = 'cancelled' AND recipient_count = 3 FROM public.marketing_campaigns WHERE id = c1),
    'ST finalize keeps it stopped but the count stays true (3 reached)');
  BEGIN
    INSERT INTO public.marketing_messages (campaign_id, recipient_email, channel, status) VALUES (c1, 's7@t4962stop.test', 'email', 'queued');
    PERFORM pg_temp.ok(false, 'ST queueing a new recipient must be refused');
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    PERFORM pg_temp.ok(SQLERRM = 'campaign_stopped', 'ST queueing a new recipient is refused (campaign_stopped)');
  END;
  BEGIN
    UPDATE public.marketing_messages SET status = 'queued' WHERE campaign_id = c1 AND recipient_email = 's3@t4962stop.test';
    PERFORM pg_temp.ok(false, 'ST re-queueing a stopped recipient must be refused');
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    PERFORM pg_temp.ok(true, 'ST re-queueing a stopped recipient is refused');
  END;
  INSERT INTO public.marketing_messages (campaign_id, recipient_email, channel, status, failure_reason, next_attempt_at)
  VALUES (c1, 's8@t4962stop.test', 'email', 'deferred', 'paced', now() + interval '1 hour');
  PERFORM pg_temp.ok((SELECT status = 'failed' AND failure_reason = 'stopped_by_host' AND next_attempt_at IS NULL
                        FROM public.marketing_messages WHERE campaign_id = c1 AND recipient_email = 's8@t4962stop.test'),
    'ST a late pacing park becomes failed / stopped_by_host, never waiting');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.mkt_claim_campaigns(10, c1)), 'ST the claim never takes a stopped campaign again');

  v := pg_temp.as_('hostH', format('SELECT public.biz_campaign_send_progress_v1(%L)::text', c1));
  PERFORM pg_temp.ok((v::jsonb)->>'sent' = '3' AND (v::jsonb)->>'not_sent_stopped' = '4' AND (v::jsonb)->>'total' = '7'
      AND (v::jsonb)->>'waiting_paced' = '0' AND (v::jsonb)->>'stopped_at' IS NOT NULL,
    'ST progress: 3 of 7 sent, 4 not sent because it was stopped: ' || v);
  -- #4972: the Overview's message rows keep the stopped reason (never masked to not_delivered),
  -- so a stopped send is left out of Failed.
  v := pg_temp.as_('hostH', format($q$SELECT count(*)::text FROM public.biz_marketing_campaign_messages_v1(ARRAY[%L]::uuid[]) r
                                       WHERE r.status = 'failed' AND r.failure_reason = 'stopped_by_host'$q$, c1));
  PERFORM pg_temp.ok(v = '4', 'ST the Overview rows say stopped_by_host for the 4 stopped: ' || v);
  PERFORM pg_temp.ok((SELECT prosrc LIKE '%failure_reason IN (''stopped_by_host'', ''paced_past_event'') THEN m.failure_reason%'
                        FROM pg_proc WHERE proname = 'biz_marketing_campaign_messages_v1'),
    'ST the stopped and event cut-off reasons pass the contact mask (a circle row keeps them too)');

  -- Not running (scheduled): its queued row has no send in flight, so it is stopped too.
  v := pg_temp.as_('hostH', format('SELECT public.biz_campaign_stop_sending_v1(%L)::text', c2));
  PERFORM pg_temp.ok((v::jsonb)->>'sent' = '1' AND (v::jsonb)->>'not_sent' = '2', 'ST a parked campaign stops its queued row too: ' || v);
  PERFORM pg_temp.ok(pg_temp.as_('hostH', format('SELECT public.biz_campaign_stop_sending_v1(%L)::text',
      '49620000-0000-4000-9100-0000000005c9')) LIKE 'ERR:42501%', 'ST an unknown campaign reads like a forbidden one');
  UPDATE public.marketing_campaigns SET status = 'sent' WHERE id = c3;
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.biz_campaign_stop_sending_v1(uuid)', 'EXECUTE'), 'ST no anon grant');
END $st$;

-- ── MA: host "Message all" rows reach brand reputation (provider id + signed ledger unsubscribe) ──
DO $ma$
DECLARE
  v_event uuid := '49620000-0000-4000-9100-0000000006e1';
  v_aud uuid := '49620000-0000-4000-9100-0000000006d1';
  v_camp uuid := '49620000-0000-4000-9100-0000000006c1';
  v_u1 uuid;
  v_u2 uuid;
  v_l1 uuid;
  v_l2 uuid;
  v_before jsonb;
  v_after jsonb;
BEGIN
  INSERT INTO public.events (id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (v_event, '49620000-0000-4000-9100-0000000000b1', 'T4962 MA', 't4962adv-ma', 'event', 'scheduled', 'public', 'UTC', 'USD');
  INSERT INTO public.marketing_audiences (id, account_id, brand_id, name, query_definition, is_system_generated)
  VALUES (v_aud, '49620000-0000-4000-9100-000000000002', '49620000-0000-4000-9100-0000000000b1', 'T4962 MA',
          jsonb_build_object('kind', 'unfinished_checkouts', 'brand_id', '49620000-0000-4000-9100-0000000000b1', 'event_id', v_event,
                             'unfinished_ids', NULL), true);
  INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status)
  VALUES (v_camp, '49620000-0000-4000-9100-000000000002', '49620000-0000-4000-9100-0000000000b1', v_aud, 'T4962 MA', 'email',
          '{"kind":"email","subject":"S","body_html":"B","body_text":"B"}', 'sending');
  INSERT INTO public.unfinished_checkouts (unfinished_key, event_id, brand_id, name, email, cart, cart_total_minor, currency, surface, status, unfinished_at, client_tz)
  VALUES (gen_random_uuid(), v_event, '49620000-0000-4000-9100-0000000000b1', 'Ada', 'ma1@t4962adv-guest.test', '{"lines":[]}', 2500, 'USD', 'web', 'unfinished', now() - interval '2 hours', 'UTC')
  RETURNING id INTO v_u1;
  INSERT INTO public.unfinished_checkouts (unfinished_key, event_id, brand_id, name, email, cart, cart_total_minor, currency, surface, status, unfinished_at, client_tz)
  VALUES (gen_random_uuid(), v_event, '49620000-0000-4000-9100-0000000000b1', 'Bo', 'ma2@t4962adv-guest.test', '{"lines":[]}', 2500, 'USD', 'web', 'unfinished', now() - interval '2 hours', 'UTC')
  RETURNING id INTO v_u2;
  INSERT INTO public.unfinished_checkout_messages (unfinished_id, kind, channel, state, sent_at, campaign_id, campaign_group_id)
  VALUES (v_u1, 'host_message', 'email', 'sent', now(), v_camp, v_camp) RETURNING id INTO v_l1;
  INSERT INTO public.unfinished_checkout_messages (unfinished_id, kind, channel, state, sent_at, campaign_id, campaign_group_id)
  VALUES (v_u2, 'host_message', 'email', 'sent', now(), v_camp, v_camp) RETURNING id INTO v_l2;
  INSERT INTO public.marketing_messages (campaign_id, recipient_ref, channel, status)
  VALUES (v_camp, v_u1, 'email', 'queued'), (v_camp, v_u2, 'email', 'queued');

  v_before := public.issue_4962_brand_metrics('49620000-0000-4000-9100-0000000000b1', now() - interval '1 day', now() + interval '1 day');
  PERFORM pg_temp.ok(public.unfinished_checkout_message_finish(v_l1, true, NULL, 're-ma-1'), 'MA finish records the send');
  PERFORM pg_temp.ok(public.unfinished_checkout_message_finish(p_ledger_id => v_l2, p_ok => true, p_reason => NULL), 'MA a named call without the id still resolves');
  PERFORM pg_temp.ok((SELECT provider_message_id = 're-ma-1' AND status = 'sent' AND recipient_email IS NULL
                        FROM public.marketing_messages WHERE campaign_id = v_camp AND recipient_ref = v_u1),
    'MA the row keeps Resend''s id and still no contact');
  PERFORM public.mkt_ingest_email_event('t4962adv-ma-bounce', 'email.bounced', 're-ma-1', jsonb_build_object(
    'type', 'email.bounced', 'created_at', now(),
    'data', jsonb_build_object('email_id', 're-ma-1', 'from', 'Harmattan Club <t4962advharmattan@campaigns.usemingla.com>',
      'to', jsonb_build_array('ma1@t4962adv-guest.test'), 'bounce', jsonb_build_object('type', 'Permanent', 'subType', 'General'))));
  PERFORM pg_temp.ok((SELECT status = 'bounced' FROM public.marketing_messages WHERE campaign_id = v_camp AND recipient_ref = v_u1),
    'MA the bounce reaches the Message all row');
  PERFORM pg_temp.ok(public.mkt_unfinished_message_unsubscribed_v1(v_l2) = 1, 'MA the signed ledger unsubscribe marks its row');
  PERFORM pg_temp.ok(public.mkt_unfinished_message_unsubscribed_v1(v_l2) = 0, 'MA the unsubscribe is idempotent');
  v_after := public.issue_4962_brand_metrics('49620000-0000-4000-9100-0000000000b1', now() - interval '1 day', now() + interval '1 day');
  PERFORM pg_temp.ok((v_after->>'sent')::int = (v_before->>'sent')::int + 2
      AND (v_after->>'bounced')::int = (v_before->>'bounced')::int + 1
      AND (v_after->>'unsubscribed')::int = (v_before->>'unsubscribed')::int + 1,
    'MA brand reputation counts the Message all send, bounce and unsubscribe: ' || v_before::text || ' -> ' || v_after::text);
  -- A host can stop a Message all too: nobody else is claimed (the claim's queued row is refused).
  PERFORM pg_temp.ok((pg_temp.as_('hostH', format('SELECT public.biz_campaign_stop_sending_v1(%L)::text', v_camp))::jsonb)->>'sent' = '2',
    'MA a Message all can be stopped; the two sent stay sent');
  BEGIN
    INSERT INTO public.marketing_messages (campaign_id, recipient_ref, channel, status) VALUES (v_camp, gen_random_uuid(), 'email', 'queued');
    PERFORM pg_temp.ok(false, 'MA a claim after the stop must be refused');
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    PERFORM pg_temp.ok(true, 'MA a claim after the stop is refused (campaign_stopped)');
  END;
  PERFORM pg_temp.ok(public.unfinished_checkout_message_finalize(v_camp) IS NOT NULL
      AND (SELECT status = 'cancelled' FROM public.marketing_campaigns WHERE id = v_camp),
    'MA its finalize keeps it stopped');
  PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', 'public.mkt_unfinished_message_unsubscribed_v1(uuid)', 'EXECUTE')
      AND NOT has_function_privilege('authenticated', 'public.unfinished_checkout_message_finish(uuid,boolean,text,text)', 'EXECUTE')
      AND to_regprocedure('public.unfinished_checkout_message_finish(uuid,boolean,text)') IS NULL,
    'MA both are service-role only; the old 3-argument form is gone');
END $ma$;

-- ── AD: the From address the brand's next email uses (biz_brand_sending_address_v1) ──────────
DO $ad$
DECLARE
  v text;
BEGIN
  UPDATE public.email_deliverability_settings SET value = '"off"' WHERE key = 'sending_tiers_mode';
  v := pg_temp.as_('hostH', $q$SELECT public.biz_brand_sending_address_v1('49620000-0000-4000-9100-0000000000b1')::text$q$);
  PERFORM pg_temp.ok(v::jsonb = '{"from_display":"Harmattan Club","from_address":"t4962advharmattan@campaigns.usemingla.com"}'::jsonb,
    'AD tiers off: the slug at campaigns. (as brandCampaignSender): ' || v);
  UPDATE public.email_deliverability_settings SET value = '"on"' WHERE key = 'sending_tiers_mode';
  INSERT INTO public.brand_email_sending_tier (brand_id, tier, reason, shadow_tier, shadow_reason)
  VALUES ('49620000-0000-4000-9100-0000000000b1', 'updates', 'probation', 'updates', 'probation')
  ON CONFLICT (brand_id) DO UPDATE SET tier = 'updates', reason = 'probation', shadow_tier = 'updates', shadow_reason = 'probation',
    staff_set_by = NULL, staff_reason = NULL;
  v := pg_temp.as_('admin2', $q$SELECT public.biz_brand_sending_address_v1('49620000-0000-4000-9100-0000000000b1')::text$q$);
  PERFORM pg_temp.ok((v::jsonb)->>'from_address' = 't4962advharmattan@updates.usemingla.com', 'AD tiers on: the tier''s domain: ' || v);
  PERFORM pg_temp.ok(v NOT LIKE '%probation%' AND v NOT LIKE '%tier%' AND v NOT LIKE '%reason%' AND (SELECT count(*) FROM jsonb_object_keys(v::jsonb)) = 2,
    'AD never the tier, its reason or the mode');
  PERFORM pg_temp.ok(pg_temp.as_('hostL', $q$SELECT public.biz_brand_sending_address_v1('49620000-0000-4000-9100-0000000000b1')::text$q$) LIKE 'ERR:42501%',
    'AD another brand''s host is refused');
  PERFORM pg_temp.ok(pg_temp.as_('anon', $q$SELECT public.biz_brand_sending_address_v1('49620000-0000-4000-9100-0000000000b1')::text$q$) LIKE 'ERR:42501%',
    'AD anon is refused');
END $ad$;

-- ── TR: the Admin 7-day trend (admin_brand_email_health_v1.trend) ───────────────────────────
DO $tr$
DECLARE
  v text;
  t jsonb;
BEGIN
  v := pg_temp.as_('staff', $q$SELECT public.admin_brand_email_health_v1('49620000-0000-4000-9100-0000000000b1')::text$q$);
  t := (v::jsonb)->'trend';
  PERFORM pg_temp.ok(jsonb_array_length(t) = 7, 'TR seven days');
  PERFORM pg_temp.ok((t->6->>'day')::date = (now() AT TIME ZONE 'UTC')::date AND (t->0->>'day')::date = (now() AT TIME ZONE 'UTC')::date - 6,
    'TR oldest first, today last');
  PERFORM pg_temp.ok((SELECT bool_and(d ?& ARRAY['day', 'sent', 'bounce_rate', 'complaint_rate', 'unsubscribe_rate', 'fatigue_rate']) FROM jsonb_array_elements(t) d),
    'TR every day carries the four rates');
  PERFORM pg_temp.ok((t->6->>'sent')::int = (public.issue_4962_brand_metrics('49620000-0000-4000-9100-0000000000b1',
      date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', now() + interval '1 day')->>'sent')::int,
    'TR today matches the evaluator''s numbers');
  PERFORM pg_temp.ok((v::jsonb)->'thresholds' ? 'unsubscribe', 'TR the warn / hold lines come with it');
END $tr$;

-- ── X: the hold's blast radius (I-HOLD-NEVER-TRANSACTIONAL) ─────────────────
DO $x$
BEGIN
  PERFORM pg_temp.ok(NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.prosrc LIKE '%brand_email_reputation%'
       AND p.proname NOT IN ('mkt_claim_campaigns', 'mkt_pacing_grant_v1', 'mkt_reputation_evaluate_v1',
         'issue_4962_tier_progress', 'mkt_deliverability_alert_done_v1', 'biz_brand_email_health_v1',
         'admin_lift_brand_email_hold_v1', 'admin_place_brand_email_hold_v1', 'admin_exempt_campaign_from_hold_v1',
         'admin_email_health_overview_v1', 'admin_brand_email_health_v1',
         -- The brand's daily allowance (probation: the floor), read by the composer estimate and
         -- the campaign progress finish date.
         'issue_4962_brand_pacing_finish',
         -- The one enforcement predicate (claim, grant, host state) and the config's
         -- manual_hold_active flag, which only the host promo send path reads.
         'issue_4962_hold_enforced', 'mkt_deliverability_config_v1')),
    'X only the claim, the grant, the evaluator and the host/admin read and write RPCs read the hold');
END $x$;

ROLLBACK;
