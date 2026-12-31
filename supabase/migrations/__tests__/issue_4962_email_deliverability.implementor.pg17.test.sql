-- MINGLA-INVARIANT: I-PACING-QUEUES-NEVER-REFUSES | issue #4962 | mkt_pacing_grant_v1 only answers how many may go now and when the rest has room (or past_event at the event deadline); it never refuses a send and never grants past the provider, brand or domain allowance (P-*).
-- MINGLA-INVARIANT: I-DELIVERABILITY-OFF-IS-TODAY | issue #4962 | with every mode off: no suppression row is written, complaints and hard bounces still write the brand consent row, the grant writes no ledger row, the claim takes held brands' campaigns, the identity is campaigns. (S-OFF, P-OFF, C-OFF, T-OFF).
-- MINGLA-INVARIANT: I-EMAIL-HOLD-ENFORCED-IS-SHOWN | issue #4962 | a brand's email hold is enforced (claim, grant) exactly when the host is told it is paused: a staff (manual) hold in every mode, an automatic hold only while reputation_mode is 'on' (pg17 suite blocks HM).
-- MINGLA-INVARIANT: I-MESSAGE-ALL-WAIT-RESUMES | issue #4962 | a Message all email recipient held back by pacing or a hold is sent by a later server pass (mkt_unfinished_resume_claim_v1 from the marketing-send cron), never dropped and never left to the host's client (pg17 suite block MR, Deno suite R-*).
\set ON_ERROR_STOP on

-- Issue #4962 — host campaign email deliverability (20290315114962 … 20290315144962).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- Demo brands: Harmattan Club (the December-shaped fixture) and Lantern Room.
--
--   V  provider classifier
--   S  reconcile / ingest: suppression by mode, soft-bounce rule, provider suppressed, delay, domains
--   G  send-time guard and engagement tiers (opens never count)
--   P  pacing grant: off / shadow / on, floors, ramp, cold share, hold, exemption, event deadline, probation
--   E  evaluator: December fixture warns after promo 1 and holds after promo 2; sticky; warn_only;
--      shadow; small-list floor; bounce warning; warning clears after 24 h; lift resets the window
--   C  claim: a held brand's email campaign waits (held_at); its SMS goes; an exemption goes
--   T  sending tiers: identity by mode, new brand, graduation bar, probation exit, staff override
--   BK #4972 Book quote skips what the send skips; a held send-now waits, then sends its sealed audience
--   OV #4972 Overview counts a campaign that sent at least one message
--   RD #4972 the Book quote skips reserved domains, as the send does
--
-- FAILS-ON-REVERT: without 20290315124962 every block fails (functions missing); restoring main's
-- reconcile fails S-ON (no global suppression); restoring main's claim fails C-HELD.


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
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION '#4962 deliverability FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.mode(p_key text, p_value text) RETURNS void LANGUAGE sql AS $$
  UPDATE public.email_deliverability_settings SET value = to_jsonb(p_value) WHERE key = p_key;
$$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
INSERT INTO auth.users (id, email, created_at) VALUES
  ('49620000-0000-4000-9000-0000000000a1', 't4962-owner-h@mingla-fixture.org', now()),
  ('49620000-0000-4000-9000-0000000000a2', 't4962-owner-l@mingla-fixture.org', now());
INSERT INTO public.creator_accounts (id, email, created_at) VALUES
  ('49620000-0000-4000-9000-0000000000a1', 't4962-owner-h@mingla-fixture.org', now()),
  ('49620000-0000-4000-9000-0000000000a2', 't4962-owner-l@mingla-fixture.org', now());
INSERT INTO public.brands (id, account_id, name, slug, default_currency, payout_country, city, created_at) VALUES
  ('49620000-0000-4000-9000-0000000000b1', '49620000-0000-4000-9000-0000000000a1', 'Harmattan Club', 't4962-harmattan', 'NGN', 'NG', 'Lagos', now() - interval '90 days'),
  ('49620000-0000-4000-9000-0000000000b2', '49620000-0000-4000-9000-0000000000a2', 'Lantern Room', 't4962-lantern', 'GBP', 'GB', 'London', now() - interval '90 days');
INSERT INTO public.marketing_audiences (id, account_id, brand_id, name, query_definition) VALUES
  ('49620000-0000-4000-9000-0000000000d1', '49620000-0000-4000-9000-0000000000a1', '49620000-0000-4000-9000-0000000000b1', 'T4962 H', '{"kind":"brand_buyers","brand_id":"49620000-0000-4000-9000-0000000000b1"}'),
  ('49620000-0000-4000-9000-0000000000d2', '49620000-0000-4000-9000-0000000000a2', '49620000-0000-4000-9000-0000000000b2', 'T4962 L', '{"kind":"brand_buyers","brand_id":"49620000-0000-4000-9000-0000000000b2"}');

-- A campaign + n messages sent at p_at to t4962-<tag>-<i>@<domain>, the first p_unsub of them unsubscribed.
CREATE FUNCTION pg_temp.campaign(p_id uuid, p_brand uuid, p_at timestamptz, p_n integer, p_unsub integer,
  p_tag text, p_domain text DEFAULT 'gmail.com', p_status text DEFAULT 'sent') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, created_at)
  SELECT p_id, b.account_id, p_brand,
         CASE WHEN p_brand = '49620000-0000-4000-9000-0000000000b1' THEN '49620000-0000-4000-9000-0000000000d1'::uuid
              ELSE '49620000-0000-4000-9000-0000000000d2'::uuid END,
         'T4962 ' || p_tag, 'email', '{"kind":"email","subject":"S","body_html":"B"}', p_status, p_at - interval '1 hour'
    FROM public.brands b WHERE b.id = p_brand;
  INSERT INTO public.marketing_messages (campaign_id, recipient_email, channel, status, sent_at, delivered_at,
    provider_message_id, delivery_tracking_eligible_at, tracking_sender_domain)
  SELECT p_id, 't4962-' || p_tag || '-' || g || '@' || p_domain, 'email',
         CASE WHEN g <= p_unsub THEN 'unsubscribed' ELSE 'delivered' END, p_at, p_at,
         't4962-' || p_tag || '-' || g, p_at, 'campaigns.usemingla.com'
    FROM generate_series(1, p_n) g;
END $$;

-- ── V: provider classifier ──────────────────────────────────────────────────
DO $v$
BEGIN
  PERFORM pg_temp.ok(public.mkt_email_provider('A@ICLOUD.COM') = 'apple', 'V icloud upper case is apple');
  PERFORM pg_temp.ok(public.mkt_email_provider('x@me.com') = 'apple' AND public.mkt_email_provider('x@mac.com') = 'apple', 'V me/mac are apple');
  PERFORM pg_temp.ok(public.mkt_email_provider('x@googlemail.com') = 'gmail', 'V googlemail is gmail');
  PERFORM pg_temp.ok(public.mkt_email_provider('x@yahoo.co.uk') = 'yahoo', 'V yahoo.co.uk is yahoo');
  PERFORM pg_temp.ok(public.mkt_email_provider('x@mail.yahoo.co.uk') = 'yahoo', 'V a yahoo subdomain is yahoo');
  PERFORM pg_temp.ok(public.mkt_email_provider('x@aol.de') = 'yahoo' AND public.mkt_email_provider('x@verizon.net') = 'yahoo', 'V aol.* and verizon are yahoo');
  PERFORM pg_temp.ok(public.mkt_email_provider('x@hotmail.co.uk') = 'microsoft' AND public.mkt_email_provider('x@msn.com') = 'microsoft', 'V hotmail/msn are microsoft');
  PERFORM pg_temp.ok(public.mkt_email_provider('x@outlook.com') = 'microsoft' AND public.mkt_email_provider('x@live.fr') = 'microsoft', 'V outlook/live are microsoft');
  PERFORM pg_temp.ok(public.mkt_email_provider('x@notyahoo.com') = 'other', 'V notyahoo.com is other');
  PERFORM pg_temp.ok(public.mkt_email_provider('garbage') = 'other' AND public.mkt_email_provider(NULL) = 'other', 'V garbage and null are other');
END $v$;

-- ── S: reconcile / ingest by suppression mode ───────────────────────────────
SELECT pg_temp.campaign('49620000-0000-4000-9000-0000000000c9', '49620000-0000-4000-9000-0000000000b2', now() - interval '1 hour', 6, 0, 'sup');

CREATE FUNCTION pg_temp.event(p_svix text, p_type text, p_provider_id text, p_to text, p_bounce jsonb DEFAULT NULL,
  p_from text DEFAULT 'Lantern Room <lanternroom@campaigns.usemingla.com>', p_at timestamptz DEFAULT now()) RETURNS text
LANGUAGE sql AS $$
  SELECT public.mkt_ingest_email_event(p_svix, p_type, p_provider_id,
    jsonb_build_object('type', p_type, 'created_at', p_at,
      'data', jsonb_build_object('email_id', p_provider_id, 'from', p_from, 'to', jsonb_build_array(p_to))
              || CASE WHEN p_bounce IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('bounce', p_bounce) END));
$$;

DO $s$
BEGIN
  -- S-OFF: hard bounce → brand consent row only (today).
  PERFORM pg_temp.event('t4962-s1', 'email.bounced', 't4962-sup-1', 't4962-sup-1@gmail.com', '{"type":"Permanent","subType":"General"}');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.email_deliverability_suppressions WHERE email_normalized = 't4962-sup-1@gmail.com'),
    'S-OFF a hard bounce writes no deliverability suppression while off');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.marketing_unsubscribes WHERE lower(contact_email) = 't4962-sup-1@gmail.com' AND reason = 'hard_bounce' AND scope = 'brand'),
    'S-OFF the brand consent row is still written (today)');

  -- S-SHADOW: global suppression written shadow, consent row still written.
  PERFORM pg_temp.mode('suppression_mode', 'shadow');
  PERFORM pg_temp.event('t4962-s2', 'email.complained', 't4962-sup-2', 't4962-sup-2@gmail.com');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.email_deliverability_suppressions WHERE email_normalized = 't4962-sup-2@gmail.com'
      AND reason = 'complaint' AND scope = 'global' AND mode_at_write = 'shadow' AND source_brand_id = '49620000-0000-4000-9000-0000000000b2'),
    'S-SHADOW a complaint writes a global shadow suppression with its source brand');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.marketing_unsubscribes WHERE lower(contact_email) = 't4962-sup-2@gmail.com' AND reason = 'spam_complaint'),
    'S-SHADOW the consent row is still written in shadow');

  -- S-ON: global 'on' suppression, no new consent row.
  PERFORM pg_temp.mode('suppression_mode', 'on');
  PERFORM pg_temp.event('t4962-s3', 'email.bounced', 't4962-sup-3', 't4962-sup-3@gmail.com', '{"type":"Permanent","subType":"Suppressed"}');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.email_deliverability_suppressions WHERE email_normalized = 't4962-sup-3@gmail.com'
      AND reason = 'hard_bounce' AND mode_at_write = 'on' AND expires_at IS NULL),
    'S-ON a hard bounce is suppressed Mingla-wide, enforced, no expiry');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.marketing_unsubscribes WHERE lower(contact_email) = 't4962-sup-3@gmail.com'),
    'S-ON the consent table stops carrying deliverability truth');
  -- Idempotent on svix id.
  PERFORM pg_temp.event('t4962-s3', 'email.bounced', 't4962-sup-3', 't4962-sup-3@gmail.com', '{"type":"Permanent","subType":"Suppressed"}');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.email_deliverability_suppressions WHERE email_normalized = 't4962-sup-3@gmail.com') = 1,
    'S-ON a repeated svix id writes one row');

  -- Timed from the start of today in UTC: "an hour ago" is yesterday when this runs just after midnight.
  -- Soft bounces: 3 on one day → not paused; MessageTooLarge never counts; 3 on two days → 30-day pause.
  PERFORM pg_temp.event('t4962-s4a', 'email.bounced', 't4962-x', 't4962-soft@icloud.com', '{"type":"Transient","subType":"MailboxFull"}', p_at => date_trunc('day', now(), 'UTC') + interval '1 microseconds');
  PERFORM pg_temp.event('t4962-s4b', 'email.bounced', 't4962-x', 't4962-soft@icloud.com', '{"type":"Transient","subType":"MailboxFull"}', p_at => date_trunc('day', now(), 'UTC') + interval '2 microseconds');
  PERFORM pg_temp.event('t4962-s4c', 'email.bounced', 't4962-x', 't4962-soft@icloud.com', '{"type":"Transient","subType":"MessageTooLarge"}', p_at => date_trunc('day', now(), 'UTC') + interval '3 microseconds');
  PERFORM pg_temp.event('t4962-s4d', 'email.bounced', 't4962-x', 't4962-soft@icloud.com', '{"type":"Transient","subType":"General"}', p_at => date_trunc('day', now(), 'UTC') + interval '4 microseconds');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.email_deliverability_suppressions WHERE email_normalized = 't4962-soft@icloud.com'),
    'S-SOFT three counted soft bounces on ONE day do not pause the address (MessageTooLarge never counts)');
  -- Move two of them to two days ago (the stored created_at is what counts), then one more today.
  UPDATE public.marketing_email_events SET payload = jsonb_set(payload, '{created_at}', to_jsonb(now() - interval '2 days'))
   WHERE svix_id IN ('t4962-s4a', 't4962-s4b');
  PERFORM pg_temp.event('t4962-s4e', 'email.bounced', 't4962-x', 't4962-soft@icloud.com', '{"type":"Transient","subType":"Undetermined"}');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.email_deliverability_suppressions WHERE email_normalized = 't4962-soft@icloud.com'
      AND reason = 'soft_bounce_repeat' AND expires_at BETWEEN now() + interval '29 days' AND now() + interval '31 days'),
    'S-SOFT 3+ counted soft bounces in 14 days on 2+ days pause the address for 30 days');

  -- email.suppressed: the message fails as provider_suppressed and the address is suppressed.
  UPDATE public.marketing_messages SET status = 'sent', delivered_at = NULL WHERE provider_message_id = 't4962-sup-4';
  PERFORM pg_temp.event('t4962-s5', 'email.suppressed', 't4962-sup-4', 't4962-sup-4@gmail.com');
  PERFORM pg_temp.ok((SELECT status = 'failed' AND failure_reason = 'provider_suppressed' FROM public.marketing_messages WHERE provider_message_id = 't4962-sup-4'),
    'S-SUPPRESSED the message is failed provider_suppressed');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.email_deliverability_suppressions WHERE email_normalized = 't4962-sup-4@gmail.com' AND reason = 'provider_suppressed'),
    'S-SUPPRESSED the address is suppressed (provider_suppressed)');

  -- delivery_delayed: stored and linked, status unchanged.
  PERFORM pg_temp.event('t4962-s6', 'email.delivery_delayed', 't4962-sup-5', 't4962-sup-5@gmail.com');
  PERFORM pg_temp.ok((SELECT status FROM public.marketing_messages WHERE provider_message_id = 't4962-sup-5') = 'delivered',
    'S-DELAY delivery_delayed never changes the message status');
  PERFORM pg_temp.ok((SELECT message_id IS NOT NULL FROM public.marketing_email_events WHERE svix_id = 't4962-s6'),
    'S-DELAY the event is stored and linked');

  -- suppression.added: stored only.
  PERFORM pg_temp.ok(public.mkt_ingest_email_event('t4962-s7', 'suppression.added', NULL, '{"type":"suppression.added","data":{"email":"x@y.z"}}') = 'stored',
    'S-LIST suppression.added is stored only');

  -- Domains: updates. and news. are campaign mail; the apex is not.
  PERFORM pg_temp.event('t4962-s8', 'email.sent', 't4962-none-1', 'a@b.c', p_from => 'Lantern Room <lanternroom@updates.usemingla.com>');
  PERFORM pg_temp.event('t4962-s9', 'email.sent', 't4962-none-2', 'a@b.c', p_from => 'Mingla <hello@news.usemingla.com>');
  PERFORM pg_temp.event('t4962-s10', 'email.sent', 't4962-none-3', 'a@b.c', p_from => 'Mingla <tickets@usemingla.com>');
  PERFORM pg_temp.ok((SELECT bool_and(is_campaign_event) FROM public.marketing_email_events WHERE svix_id IN ('t4962-s8', 't4962-s9')),
    'S-DOMAIN mail From updates. and news. is campaign mail');
  PERFORM pg_temp.ok((SELECT NOT is_campaign_event FROM public.marketing_email_events WHERE svix_id = 't4962-s10'),
    'S-DOMAIN mail From the apex is not campaign mail');
END $s$;

-- ── G: guard and engagement ─────────────────────────────────────────────────
DO $g$
DECLARE
  v_hot text;
BEGIN
  -- Guard: on → only 'on' rows enforced (shadow rows wait for the promotion); never 'complaint'.
  PERFORM pg_temp.ok(
    (SELECT count(*) FROM public.mkt_email_deliverable_v1('49620000-0000-4000-9000-0000000000b1',
       ARRAY['t4962-sup-3@gmail.com', 'T4962-SUP-2@gmail.com ', 't4962-clean@gmail.com'])) = 1,
    'G-ON only the enforced hard bounce is blocked; the shadow complaint is not (yet)');
  PERFORM pg_temp.mode('suppression_mode', 'shadow');
  PERFORM pg_temp.ok(
    (SELECT array_agg(blocked_reason ORDER BY email) FROM public.mkt_email_deliverable_v1('49620000-0000-4000-9000-0000000000b1',
       ARRAY['t4962-sup-3@gmail.com', 't4962-sup-2@gmail.com'])) = ARRAY['undeliverable', 'undeliverable'],
    'G-SHADOW would-be counting sees shadow and on rows, as undeliverable (never complaint)');
  PERFORM pg_temp.mode('suppression_mode', 'off');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.mkt_email_deliverable_v1('49620000-0000-4000-9000-0000000000b1', ARRAY['t4962-sup-3@gmail.com'])),
    'G-OFF the guard returns nothing while off');
  PERFORM pg_temp.ok(private.issue_4962_email_suppressed('t4962-sup-3@gmail.com') = false,
    'G-OFF the one helper is a no-op while off');
  PERFORM pg_temp.mode('suppression_mode', 'on');
  PERFORM pg_temp.ok(private.issue_4962_email_suppressed(' T4962-SUP-3@GMAIL.COM') = true, 'G-ON the one helper normalises and enforces');
  INSERT INTO public.marketing_unsubscribes (contact_email, channel, scope, brand_id, reason)
  VALUES ('t4962-optout@gmail.com', 'email', 'brand', '49620000-0000-4000-9000-0000000000b1', 'user');
  PERFORM pg_temp.ok(
    (SELECT blocked_reason FROM public.mkt_email_deliverable_v1('49620000-0000-4000-9000-0000000000b1', ARRAY['t4962-optout@gmail.com'])) = 'opted_out',
    'G-CONSENT a brand opt-out reads opted_out for that brand');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.mkt_email_deliverable_v1('49620000-0000-4000-9000-0000000000b2', ARRAY['t4962-optout@gmail.com'])),
    'G-CONSENT another brand is not blocked by it');

  -- Engagement: opens never count; click 89 d hot, 91 d warm; another brand's click warm; soft-bounced cold.
  PERFORM pg_temp.campaign('49620000-0000-4000-9000-0000000000ca', '49620000-0000-4000-9000-0000000000b1', now() - interval '100 days', 3, 0, 'eng');
  UPDATE public.marketing_messages SET opened_at = now() - interval '1 day', open_count = 100
   WHERE recipient_email = 't4962-eng-1@gmail.com';
  UPDATE public.marketing_messages SET last_clicked_at = now() - interval '89 days' WHERE recipient_email = 't4962-eng-2@gmail.com';
  UPDATE public.marketing_messages SET last_clicked_at = now() - interval '91 days' WHERE recipient_email = 't4962-eng-3@gmail.com';
  PERFORM pg_temp.campaign('49620000-0000-4000-9000-0000000000cb', '49620000-0000-4000-9000-0000000000b2', now() - interval '20 days', 1, 0, 'other');
  UPDATE public.marketing_messages SET last_clicked_at = now() - interval '10 days' WHERE recipient_email = 't4962-other-1@gmail.com';
  PERFORM pg_temp.ok((SELECT tier FROM public.mkt_email_engagement_v1('49620000-0000-4000-9000-0000000000b1', ARRAY['t4962-eng-1@gmail.com'])) = 'cold',
    'G-ENG 100 opens and no click is cold (opens never count)');
  PERFORM pg_temp.ok((SELECT tier FROM public.mkt_email_engagement_v1('49620000-0000-4000-9000-0000000000b1', ARRAY['T4962-ENG-2@gmail.com'])) = 'hot',
    'G-ENG a click 89 days ago is hot');
  PERFORM pg_temp.ok((SELECT tier FROM public.mkt_email_engagement_v1('49620000-0000-4000-9000-0000000000b1', ARRAY['t4962-eng-3@gmail.com'])) = 'warm',
    'G-ENG a click 91 days ago is warm (this brand within 730 days)');
  PERFORM pg_temp.ok((SELECT tier FROM public.mkt_email_engagement_v1('49620000-0000-4000-9000-0000000000b1', ARRAY['t4962-other-1@gmail.com'])) = 'warm',
    'G-ENG another brand''s recent click is warm');
  PERFORM pg_temp.ok((SELECT tier = 'cold' AND soft_bounced FROM public.mkt_email_engagement_v1('49620000-0000-4000-9000-0000000000b1', ARRAY['t4962-soft@icloud.com'])),
    'G-ENG a soft-bounced address goes to the end of cold');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.mkt_email_engagement_v1('49620000-0000-4000-9000-0000000000b1',
      ARRAY['t4962-eng-2@gmail.com', 'nobody@nowhere.test', NULL, 'not-an-email'])) = 2,
    'G-ENG answers only for the valid input addresses (no other contact leaks)');
  SELECT provider INTO v_hot FROM public.mkt_email_engagement_v1('49620000-0000-4000-9000-0000000000b1', ARRAY['t4962-soft@icloud.com']);
  PERFORM pg_temp.ok(v_hot = 'apple', 'G-ENG carries the SQL provider');
END $g$;

-- ── P: pacing grant ─────────────────────────────────────────────────────────
DO $p$
DECLARE
  r jsonb;
  v_rows integer;
BEGIN
  -- P-OFF: grants everything, writes nothing.
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b2', 'host_blast', '[{"provider":"gmail","tier":null,"n":5000}]');
  PERFORM pg_temp.ok(r->>'mode' = 'off' AND (r->'granted'->0->>'n')::int = 5000, 'P-OFF everything is granted');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.email_pacing_grants), 'P-OFF no ledger row');

  -- P-SHADOW: answers everything, records what it would grant.
  PERFORM pg_temp.mode('pacing_mode', 'shadow');
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b2', 'host_blast', '[{"provider":"gmail","tier":"hot","n":700}]');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 700 AND (r->'granted'->0->>'would_grant')::int = 500,
    'P-SHADOW grants all, would grant the brand floor (500)');
  PERFORM pg_temp.ok((SELECT granted = 500 AND wanted = 700 AND mode = 'shadow' FROM public.email_pacing_grants), 'P-SHADOW ledger row mode shadow');

  -- P-ON brand floor: 600 wanted, 500 granted, the rest next UTC day.
  PERFORM pg_temp.mode('pacing_mode', 'on');
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b2', 'host_blast', '[{"provider":"gmail","tier":"hot","n":600}]');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 500, 'P-BRAND a cold-start brand gets the 500/day floor');
  PERFORM pg_temp.ok((r->'granted'->0->>'next_at')::timestamptz = public.issue_4962_next_day(now()), 'P-BRAND the rest waits for the next UTC day');
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b2', 'host_blast', '[{"provider":"gmail","tier":"hot","n":10}]');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 0, 'P-BRAND the floor is spent for today: 0 now (queued, never refused)');
  PERFORM pg_temp.ok(r->>'held' = 'false' AND r->>'past_event' = 'false', 'P-BRAND not held, not refused');

  -- P-COLD: Apple hourly floor 120; cold at most floor(0.34 × 120) = 40 and only after hot/warm are served.
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b1', 'host_blast',
    '[{"provider":"apple","tier":"hot","n":50},{"provider":"apple","tier":"cold","n":100}]');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 50 AND (r->'granted'->1->>'n')::int = 40,
    'P-COLD hot served fully; cold capped at a third of the Apple hour (40)');
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b1', 'host_blast',
    '[{"provider":"apple","tier":"warm","n":200},{"provider":"apple","tier":"cold","n":5}]');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 30 AND (r->'granted'->1->>'n')::int = 0,
    'P-COLD the hour has 30 Apple left for warm; cold gets nothing while warm is short');
  PERFORM pg_temp.ok((r->'granted'->0->>'next_at')::timestamptz = public.issue_4962_next_hour(now()), 'P-COLD warm waits for the next hour');

  -- P-BACKOFF: a halved Gmail factor halves the hour (600 → 300).
  DELETE FROM public.email_pacing_grants;
  UPDATE public.email_provider_backoff SET factor = 0.5 WHERE provider = 'gmail';
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b1', 'host_blast', '[{"provider":"gmail","tier":"hot","n":400}]');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 300, 'P-BACKOFF Gmail hour at factor 0.5 is 300');
  UPDATE public.email_provider_backoff SET factor = 1 WHERE provider = 'gmail';

  -- P-RAMP: a brand that sent 1,000 three days ago may send 1.5 × 1,000 = 1,500 today.
  DELETE FROM public.email_pacing_grants;
  PERFORM pg_temp.campaign('49620000-0000-4000-9000-0000000000cc', '49620000-0000-4000-9000-0000000000b2', now() - interval '3 days', 1000, 0, 'ramp', 'ramp.test');
  PERFORM pg_temp.ok(public.issue_4962_baseline('brand', '49620000-0000-4000-9000-0000000000b2', (now() AT TIME ZONE 'UTC')::date) = 1000,
    'P-RAMP the baseline is the busiest day 7..2 days ago (1,000)');
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b2', 'host_blast', '[{"provider":"other","tier":"hot","n":3000}]');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 400, 'P-RAMP other-provider hour floor (400) binds first');
  PERFORM pg_temp.ok(public.issue_4962_ramp_allowance(500, 1000, 1.5) = 1500 AND public.issue_4962_ramp_allowance(500, 100, 1.5) = 500,
    'P-RAMP allowance = max(floor, ceil(1.5 × baseline))');

  -- P-DOMAIN: updates. starts cold at 500/day.
  DELETE FROM public.email_pacing_grants;
  r := public.mkt_pacing_grant_v1(NULL, NULL, 'host_blast', '[{"provider":"gmail","tier":null,"n":550}]', 'updates.usemingla.com');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 500, 'P-DOMAIN updates. ramps from its own 500/day floor');

  -- P-RECORD: record-only rows count against the provider hour, never enforced.
  DELETE FROM public.email_pacing_grants;
  PERFORM public.mkt_pacing_record_v1('admin_campaign', NULL, ARRAY(SELECT 'r' || g || '@icloud.com' FROM generate_series(1, 100) g), 'news.usemingla.com');
  SELECT count(*) INTO v_rows FROM public.email_pacing_grants WHERE NOT enforced AND source = 'admin_campaign' AND granted = 100;
  PERFORM pg_temp.ok(v_rows = 1, 'P-RECORD one record-only row per provider');
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b1', 'host_blast', '[{"provider":"apple","tier":null,"n":100}]');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 20, 'P-RECORD Admin sends use the shared Apple hour (120 - 100 = 20)');
END $p$;

-- ── P (hold, exemption, event deadline, probation) and C (claim) ───────────
DO $h$
DECLARE
  r jsonb;
  v_claimed uuid[];
BEGIN
  DELETE FROM public.email_pacing_grants;
  INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, scheduled_for)
  VALUES
    ('49620000-0000-4000-9000-0000000000e1', '49620000-0000-4000-9000-0000000000a1', '49620000-0000-4000-9000-0000000000b1', '49620000-0000-4000-9000-0000000000d1', 'T4962 held email', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'scheduled', now() - interval '1 minute'),
    ('49620000-0000-4000-9000-0000000000e2', '49620000-0000-4000-9000-0000000000a1', '49620000-0000-4000-9000-0000000000b1', '49620000-0000-4000-9000-0000000000d1', 'T4962 held sms', 'sms', '{"kind":"sms","body":"B"}', 'scheduled', now() - interval '1 minute'),
    ('49620000-0000-4000-9000-0000000000e3', '49620000-0000-4000-9000-0000000000a1', '49620000-0000-4000-9000-0000000000b1', '49620000-0000-4000-9000-0000000000d1', 'T4962 exempt email', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'scheduled', now() - interval '1 minute');
  INSERT INTO public.brand_email_reputation (brand_id, state, shadow_state, trigger_metric, window_start, evaluated_at, held_at)
  VALUES ('49620000-0000-4000-9000-0000000000b1', 'held', 'held', 'unsubscribe', now(), now(), now());
  INSERT INTO public.campaign_hold_exemptions (campaign_id, granted_by, reason)
  VALUES ('49620000-0000-4000-9000-0000000000e3', '49620000-0000-4000-9000-0000000000a2', 'Venue change notice to ticket holders');

  -- C-OFF: reputation off → the held brand's campaigns are claimed as today.
  SELECT array_agg(c.id ORDER BY c.id) INTO v_claimed FROM public.mkt_claim_campaigns(10, '49620000-0000-4000-9000-0000000000e1') c;
  PERFORM pg_temp.ok(v_claimed = ARRAY['49620000-0000-4000-9000-0000000000e1'::uuid], 'C-OFF reputation off claims as today');
  UPDATE public.marketing_campaigns SET status = 'scheduled' WHERE id = '49620000-0000-4000-9000-0000000000e1';

  -- C-HELD: reputation on → the email waits (held_at), the SMS goes, the exempt email goes.
  PERFORM pg_temp.mode('reputation_mode', 'on');
  SELECT array_agg(c.id ORDER BY c.id) INTO v_claimed FROM public.mkt_claim_campaigns(10, NULL) c
   WHERE c.id IN ('49620000-0000-4000-9000-0000000000e1', '49620000-0000-4000-9000-0000000000e2', '49620000-0000-4000-9000-0000000000e3');
  PERFORM pg_temp.ok(v_claimed = ARRAY['49620000-0000-4000-9000-0000000000e2'::uuid, '49620000-0000-4000-9000-0000000000e3'::uuid],
    'C-HELD the held brand''s SMS and its exempted email are claimed; its email is not');
  PERFORM pg_temp.ok((SELECT status = 'scheduled' AND held_at IS NOT NULL FROM public.marketing_campaigns WHERE id = '49620000-0000-4000-9000-0000000000e1'),
    'C-HELD the waiting email campaign carries held_at');

  -- P-HELD: the grant answers held (0) for the held brand; the exempt campaign is granted.
  r := public.mkt_pacing_grant_v1('49620000-0000-4000-9000-0000000000e1', '49620000-0000-4000-9000-0000000000b1', 'host_blast', '[{"provider":"gmail","tier":null,"n":5}]');
  PERFORM pg_temp.ok((r->>'held')::boolean AND (r->'granted'->0->>'n')::int = 0, 'P-HELD a held brand is granted 0, held=true');
  r := public.mkt_pacing_grant_v1('49620000-0000-4000-9000-0000000000e3', '49620000-0000-4000-9000-0000000000b1', 'host_blast', '[{"provider":"gmail","tier":null,"n":5}]');
  PERFORM pg_temp.ok(NOT (r->>'held')::boolean AND (r->'granted'->0->>'n')::int = 5, 'P-EXEMPT the exempted campaign goes');

  -- Lift (as staff, through the table here; the admin RPC is covered by the adversarial suite).
  UPDATE public.brand_email_reputation SET state = 'ok', last_lifted_at = now(), probation_until = now() + interval '7 days'
   WHERE brand_id = '49620000-0000-4000-9000-0000000000b1';
  SELECT array_agg(c.id) INTO v_claimed FROM public.mkt_claim_campaigns(10, '49620000-0000-4000-9000-0000000000e1') c;
  PERFORM pg_temp.ok(v_claimed = ARRAY['49620000-0000-4000-9000-0000000000e1'::uuid], 'C-LIFT once lifted the next claim takes it');
  PERFORM pg_temp.ok((SELECT held_at IS NULL FROM public.marketing_campaigns WHERE id = '49620000-0000-4000-9000-0000000000e1'),
    'C-LIFT the claim clears held_at');

  -- P-PROBATION: brand at the floor, cold excluded until probation ends.
  r := public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9000-0000000000b1', 'host_blast',
    '[{"provider":"gmail","tier":"hot","n":10},{"provider":"gmail","tier":"cold","n":10}]');
  PERFORM pg_temp.ok((r->'granted'->0->>'n')::int = 10 AND (r->'granted'->1->>'n')::int = 0 AND (r->>'probation')::boolean,
    'P-PROBATION cold is excluded on probation');
  PERFORM pg_temp.ok((r->'granted'->1->>'next_at')::timestamptz > now() + interval '6 days', 'P-PROBATION cold waits for probation to end');

  -- P-EVENT: an embedded event starting in 1 h → past the 2 h deadline: nothing more goes.
  INSERT INTO public.events (id, brand_id, title, slug, status, currency, created_by, city, event_type, published_at, created_at)
  VALUES ('49620000-0000-4000-9000-0000000000f1', '49620000-0000-4000-9000-0000000000b2', 'Lantern Late', 't4962-late', 'scheduled', 'GBP',
          '49620000-0000-4000-9000-0000000000a2', 'London', 'event', now(), now() - interval '2 days');
  INSERT INTO public.event_dates (event_id, start_at, end_at) VALUES ('49620000-0000-4000-9000-0000000000f1', now() + interval '1 hour', now() + interval '4 hours');
  INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, created_at)
  VALUES ('49620000-0000-4000-9000-0000000000e4', '49620000-0000-4000-9000-0000000000a2', '49620000-0000-4000-9000-0000000000b2', '49620000-0000-4000-9000-0000000000d2',
          'T4962 event promo', 'email', '{"kind":"email","subject":"S","body_html":"B","embedded_events":["49620000-0000-4000-9000-0000000000f1"]}', 'sending', now() - interval '1 day');
  -- D4 applies only to a PACED send: a campaign that was never paced (it fits the room) goes in full.
  r := public.mkt_pacing_grant_v1('49620000-0000-4000-9000-0000000000e4', '49620000-0000-4000-9000-0000000000b2', 'host_blast', '[{"provider":"gmail","tier":null,"n":5}]');
  PERFORM pg_temp.ok(NOT (r->>'past_event')::boolean AND (r->'granted'->0->>'n')::int = 5,
    'P-EVENT-UNPACED a send that was never paced is not cut by the event deadline (doors-open email 90 min before)');
  UPDATE public.marketing_campaigns SET paced_at = now() - interval '3 hours' WHERE id = '49620000-0000-4000-9000-0000000000e4';
  r := public.mkt_pacing_grant_v1('49620000-0000-4000-9000-0000000000e4', '49620000-0000-4000-9000-0000000000b2', 'host_blast', '[{"provider":"gmail","tier":null,"n":5}]');
  PERFORM pg_temp.ok((r->>'past_event')::boolean AND (r->'granted'->0->>'n')::int = 0, 'P-EVENT within 2 h of the event a paced send grants nothing more');
  UPDATE public.event_dates SET start_at = now() + interval '10 hours', end_at = now() + interval '12 hours'
   WHERE event_id = '49620000-0000-4000-9000-0000000000f1';
  r := public.mkt_pacing_grant_v1('49620000-0000-4000-9000-0000000000e4', '49620000-0000-4000-9000-0000000000b2', 'host_blast', '[{"provider":"gmail","tier":null,"n":550}]');
  PERFORM pg_temp.ok((r->>'brand_lifted')::boolean AND (r->'granted'->0->>'n')::int = 550,
    'P-EVENT within 12 h of the deadline the brand daily limit is lifted (provider hour still applies)');
END $h$;

-- ── HM: a staff hold is enforced in every mode; an automatic hold only while 'on' ───────────
--     (I-EMAIL-HOLD-ENFORCED-IS-SHOWN: the host's state equals what claim and grant enforce)
DO $hm$
DECLARE
  r jsonb;
  v_claimed uuid[];
  v_lantern constant uuid := '49620000-0000-4000-9000-0000000000b2';
BEGIN
  DELETE FROM public.brand_email_reputation WHERE brand_id = v_lantern;
  INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, scheduled_for)
  VALUES ('49620000-0000-4000-9000-0000000000e7', '49620000-0000-4000-9000-0000000000a2', v_lantern, '49620000-0000-4000-9000-0000000000d2',
          'T4962 manual hold email', 'email', '{"kind":"email","subject":"S","body_html":"B"}', 'scheduled', now() - interval '1 minute');
  FOREACH r IN ARRAY ARRAY['"off"'::jsonb, '"shadow"'::jsonb, '"warn_only"'::jsonb] LOOP
    PERFORM pg_temp.mode('reputation_mode', r #>> '{}');
    PERFORM pg_temp.mode('pacing_mode', 'off');
    -- Automatic hold left over: not enforced, not shown.
    DELETE FROM public.brand_email_reputation WHERE brand_id = v_lantern;
    INSERT INTO public.brand_email_reputation (brand_id, state, shadow_state, trigger_metric, window_start, evaluated_at, held_at)
    VALUES (v_lantern, 'held', 'held', 'unsubscribe', now(), now(), now());
    PERFORM pg_temp.ok(NOT public.issue_4962_hold_enforced(v_lantern), 'HM-AUTO ' || (r #>> '{}') || ': an automatic hold is not enforced');
    PERFORM pg_temp.ok(NOT (public.mkt_pacing_grant_v1(NULL, v_lantern, 'host_blast', '[{"provider":"gmail","tier":null,"n":3}]')->>'held')::boolean,
      'HM-AUTO ' || (r #>> '{}') || ': the grant does not hold it');
    PERFORM set_config('request.jwt.claim.sub', '49620000-0000-4000-9000-0000000000a2', true);
    PERFORM set_config('request.jwt.claims', '{"sub":"49620000-0000-4000-9000-0000000000a2","role":"authenticated"}', true);
    PERFORM pg_temp.ok(public.biz_brand_email_health_v1(v_lantern)->>'state' <> 'held',
      'HM-AUTO ' || (r #>> '{}') || ': the host is not told "paused" for a hold that is not enforced');
    -- Staff hold: enforced and shown in every mode.
    UPDATE public.brand_email_reputation SET trigger_metric = 'manual' WHERE brand_id = v_lantern;
    PERFORM pg_temp.ok(public.issue_4962_hold_enforced(v_lantern), 'HM-MANUAL ' || (r #>> '{}') || ': a staff hold is enforced');
    PERFORM pg_temp.ok((public.mkt_pacing_grant_v1(NULL, v_lantern, 'host_blast', '[{"provider":"gmail","tier":null,"n":3}]')->>'held')::boolean,
      'HM-MANUAL ' || (r #>> '{}') || ': the grant holds it (pacing off too)');
    PERFORM pg_temp.ok((public.mkt_deliverability_config_v1()->>'manual_hold_active')::boolean,
      'HM-MANUAL ' || (r #>> '{}') || ': the config tells the send path to ask the grant');
    PERFORM pg_temp.ok(public.mkt_deliverability_config_v1()->'manual_hold_brand_ids' = jsonb_build_array(v_lantern),
      'HM-MANUAL ' || (r #>> '{}') || ': the config names only the held brand (no other brand is enforced)');
    SELECT array_agg(c.id) INTO v_claimed FROM public.mkt_claim_campaigns(10, '49620000-0000-4000-9000-0000000000e7') c;
    PERFORM pg_temp.ok(v_claimed IS NULL AND (SELECT held_at IS NOT NULL FROM public.marketing_campaigns WHERE id = '49620000-0000-4000-9000-0000000000e7'),
      'HM-MANUAL ' || (r #>> '{}') || ': the claim does not take it and stamps held_at');
    PERFORM pg_temp.ok(public.biz_brand_email_health_v1(v_lantern)->>'state' = 'held'
      AND (public.biz_brand_email_health_v1(v_lantern)->>'waiting_campaigns')::int >= 1,
      'HM-MANUAL ' || (r #>> '{}') || ': the host is told "paused" with the waiting campaign');
    UPDATE public.marketing_campaigns SET held_at = NULL WHERE id = '49620000-0000-4000-9000-0000000000e7';
  END LOOP;
  -- No staff hold anywhere: the config says so (the send path then asks nothing new).
  DELETE FROM public.brand_email_reputation WHERE trigger_metric = 'manual';
  PERFORM pg_temp.ok(NOT (public.mkt_deliverability_config_v1()->>'manual_hold_active')::boolean, 'HM-NONE no staff hold, no extra ask');
  PERFORM pg_temp.ok(public.mkt_deliverability_config_v1()->'manual_hold_brand_ids' = '[]'::jsonb, 'HM-NONE no held brand named');
  DELETE FROM public.brand_email_reputation WHERE brand_id = v_lantern;
  DELETE FROM public.marketing_campaigns WHERE id = '49620000-0000-4000-9000-0000000000e7';
  PERFORM pg_temp.mode('reputation_mode', 'off');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END $hm$;

-- ── MR: a waiting Message all is resumed by the server, never closed while it waits ──────────
--     (I-MESSAGE-ALL-WAIT-RESUMES)
DO $mr$
DECLARE
  v_row record;
  v_n integer;
  v_aud uuid := '49620000-0000-4000-9000-0000000000d9';
  v_msg uuid := '49620000-0000-4000-9000-0000000000e8';
  v_blast uuid := '49620000-0000-4000-9000-0000000000e9';
BEGIN
  INSERT INTO public.marketing_audiences (id, account_id, brand_id, name, query_definition, is_system_generated)
  VALUES (v_aud, '49620000-0000-4000-9000-0000000000a2', '49620000-0000-4000-9000-0000000000b2', 'Unfinished checkouts · T4962',
          '{"kind":"unfinished_checkouts","brand_id":"49620000-0000-4000-9000-0000000000b2","event_id":"49620000-0000-4000-9000-0000000000f1","unfinished_ids":null}', true);
  INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, campaign_group_id, updated_at)
  VALUES (v_msg, '49620000-0000-4000-9000-0000000000a2', '49620000-0000-4000-9000-0000000000b2', v_aud, 'Unfinished checkouts · T4962', 'email',
          '{"kind":"email","subject":"Your seats","body_html":"Hi","body_text":"Hi"}', 'sending', v_msg, now() - interval '1 hour'),
         (v_blast, '49620000-0000-4000-9000-0000000000a2', '49620000-0000-4000-9000-0000000000b2', '49620000-0000-4000-9000-0000000000d2', 'T4962 blast', 'email',
          '{"kind":"email","subject":"S","body_html":"B"}', 'sending', NULL, now());
  PERFORM pg_temp.ok(public.mkt_unfinished_email_wait_v1(v_msg, 'paced', now() + interval '1 hour', 0), 'MR-WAIT a waiting Message is recorded');
  PERFORM pg_temp.ok(NOT public.mkt_unfinished_email_wait_v1(v_blast, 'paced', now() + interval '1 hour', 0), 'MR-WAIT never on a Blast');
  PERFORM pg_temp.ok((SELECT paced_at IS NOT NULL AND email_resume_at > now() FROM public.marketing_campaigns WHERE id = v_msg), 'MR-WAIT paced_at and the resume time are set');
  -- The "left part way" finalize (prepare's sweep) never closes a waiting Message.
  PERFORM pg_temp.ok(public.unfinished_checkout_message_finalize(v_msg) = 'sending', 'MR-KEEP finalize answers sending for a waiting Message');
  PERFORM pg_temp.ok((SELECT status FROM public.marketing_campaigns WHERE id = v_msg) = 'sending', 'MR-KEEP a waiting Message is not finalized');
  SELECT count(*) INTO v_n FROM public.mkt_unfinished_resume_claim_v1(5);
  PERFORM pg_temp.ok(v_n = 0, 'MR-CLAIM not before its time');
  UPDATE public.marketing_campaigns SET email_resume_at = now() - interval '1 second' WHERE id = v_msg;
  SELECT * INTO v_row FROM public.mkt_unfinished_resume_claim_v1(5);
  PERFORM pg_temp.ok(v_row.campaign_id = v_msg AND v_row.group_id = v_msg AND v_row.account_id = '49620000-0000-4000-9000-0000000000a2'
    AND v_row.event_id = '49620000-0000-4000-9000-0000000000f1' AND v_row.subject = 'Your seats' AND v_row.body = 'Hi',
    'MR-CLAIM a due Message is claimed with its host, request id, event and words');
  PERFORM pg_temp.ok((SELECT email_resume_at IS NULL FROM public.marketing_campaigns WHERE id = v_msg), 'MR-CLAIM the claim clears the wait (claimed once)');
  SELECT count(*) INTO v_n FROM public.mkt_unfinished_resume_claim_v1(5);
  PERFORM pg_temp.ok(v_n = 0, 'MR-CLAIM a claimed Message is not claimed twice');
  -- D4 cut on the resumed pass: counted on the campaign, shown by the report.
  PERFORM public.mkt_unfinished_email_wait_v1(v_msg, 'done', NULL, 4);
  PERFORM set_config('request.jwt.claim.sub', '49620000-0000-4000-9000-0000000000a2', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"49620000-0000-4000-9000-0000000000a2","role":"authenticated"}', true);
  PERFORM pg_temp.ok((public.biz_campaign_send_progress_v1(v_msg)->>'not_sent_event_started')::int = 4,
    'MR-D4 the host sees how many the event deadline cut');
  PERFORM pg_temp.ok(public.unfinished_checkout_message_finalize(v_msg) IN ('sent', 'failed', 'cancelled'), 'MR-CLOSE once nothing waits it closes as before');
  PERFORM pg_temp.ok((SELECT status FROM public.marketing_campaigns WHERE id = v_msg) <> 'sending', 'MR-CLOSE the campaign is no longer sending');
  BEGIN
    PERFORM public.mkt_unfinished_email_wait_v1(v_msg, 'soon', now(), 0);
    PERFORM pg_temp.ok(false, 'MR-REASON an unknown reason must be refused');
  EXCEPTION WHEN invalid_parameter_value THEN
    PERFORM pg_temp.ok(true, 'MR-REASON an unknown reason is refused');
  END;
  DELETE FROM public.marketing_campaigns WHERE id IN (v_msg, v_blast);
  DELETE FROM public.marketing_audiences WHERE id = v_aud;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END $mr$;

-- ── E: evaluator (the December pattern) ─────────────────────────────────────
DO $e$
DECLARE
  v_brand constant uuid := '49620000-0000-4000-9000-0000000000b1';
  v_small constant uuid := '49620000-0000-4000-9000-0000000000b2';
  v_state text;
BEGIN
  DELETE FROM public.brand_email_reputation;
  DELETE FROM public.campaign_hold_exemptions;
  DELETE FROM public.marketing_messages WHERE campaign_id IN (SELECT id FROM public.marketing_campaigns WHERE brand_id IN (v_brand, v_small));
  PERFORM pg_temp.mode('reputation_mode', 'on');

  -- Promo 1: 390 sent, 9 unsubscribed (2.31%) → warning (≥0.5%, ≥3, ≥200 sent), not hold (<500 sent).
  PERFORM pg_temp.campaign('49620000-0000-4000-9000-0000000000a5', v_brand, now() - interval '3 hours', 390, 9, 'dec1');
  PERFORM public.mkt_reputation_evaluate_v1();
  SELECT state INTO v_state FROM public.brand_email_reputation WHERE brand_id = v_brand;
  PERFORM pg_temp.ok(v_state = 'warning', 'E-DEC after promo 1 the brand is warned');
  PERFORM pg_temp.ok((SELECT trigger_metric FROM public.brand_email_reputation WHERE brand_id = v_brand) = 'unsubscribe', 'E-DEC the warning names unsubscribes');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.email_deliverability_alerts WHERE kind = 'brand_warning' AND brand_id = v_brand),
    'E-DEC a warning alerts ops (in-app only for the host)');

  -- Promo 2 to the same people: 773 sent, 12 unsubscribed (1.55%) → hold (≥1%, ≥8, ≥500).
  PERFORM pg_temp.campaign('49620000-0000-4000-9000-0000000000a6', v_brand, now() - interval '1 hour', 383, 3, 'dec2');
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT state FROM public.brand_email_reputation WHERE brand_id = v_brand) = 'held', 'E-DEC after promo 2 the brand is held');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.email_deliverability_alerts WHERE kind = 'brand_held' AND brand_id = v_brand),
    'E-DEC a hold queues the ops + host emails');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.brand_email_reputation_events WHERE brand_id = v_brand AND mode = 'on') = 2,
    'E-DEC two real transitions recorded (ok→warning→held)');

  -- Sticky: a later evaluation well past the window never lifts it.
  PERFORM public.mkt_reputation_evaluate_v1(now() + interval '30 days');
  PERFORM pg_temp.ok((SELECT state FROM public.brand_email_reputation WHERE brand_id = v_brand) = 'held', 'E-STICKY only staff lift a hold');

  -- warn_only: would-hold shows warning to the host, held in shadow.
  DELETE FROM public.brand_email_reputation;
  DELETE FROM public.brand_email_reputation_events;
  PERFORM pg_temp.mode('reputation_mode', 'warn_only');
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT state = 'warning' AND shadow_state = 'held' FROM public.brand_email_reputation WHERE brand_id = v_brand),
    'E-WARNONLY a would-hold is a warning for real, held in shadow');

  -- shadow: real state stays ok.
  DELETE FROM public.brand_email_reputation;
  PERFORM pg_temp.mode('reputation_mode', 'shadow');
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT state = 'ok' AND shadow_state = 'held' FROM public.brand_email_reputation WHERE brand_id = v_brand),
    'E-SHADOW shadow shows held, nothing changes for the host');

  -- off: no-op.
  DELETE FROM public.brand_email_reputation;
  PERFORM pg_temp.mode('reputation_mode', 'off');
  PERFORM pg_temp.mode('pacing_mode', 'off');
  PERFORM pg_temp.mode('sending_tiers_mode', 'off');
  PERFORM pg_temp.ok(public.mkt_reputation_evaluate_v1()->>'skipped' = 'all_modes_off', 'E-OFF returns at once');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.brand_email_reputation), 'E-OFF writes no reputation');

  -- Small list floor: 123 sent, 2 unsubscribes (1.63%) → ok (below the evidence floors).
  PERFORM pg_temp.mode('reputation_mode', 'on');
  PERFORM pg_temp.campaign('49620000-0000-4000-9000-0000000000a7', v_small, now() - interval '2 hours', 123, 2, 'ctrl');
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT state FROM public.brand_email_reputation WHERE brand_id = v_small) = 'ok', 'E-FLOOR a tiny list is not warned');

  -- Bounce warning: 159 sent with 7 Permanent bounces (4.4%) → warning (the small-list sends are cleared first).
  DELETE FROM public.marketing_messages WHERE campaign_id = '49620000-0000-4000-9000-0000000000a7';
  PERFORM pg_temp.campaign('49620000-0000-4000-9000-0000000000a8', v_small, now() - interval '1 hour', 159, 0, 'rov', 'roving.test');
  INSERT INTO public.marketing_email_events (svix_id, event_type, provider_message_id, message_id, payload, is_campaign_event)
  SELECT 't4962-bnc-' || g, 'email.bounced', m.provider_message_id, m.id,
         jsonb_build_object('type', 'email.bounced', 'data', jsonb_build_object('bounce', jsonb_build_object('type', 'Permanent'))), true
    FROM public.marketing_messages m, generate_series(1, 7) g
   WHERE m.recipient_email = 't4962-rov-' || g || '@roving.test';
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT state = 'warning' AND trigger_metric = 'bounce' FROM public.brand_email_reputation WHERE brand_id = v_small),
    'E-BOUNCE 4.4% bounces on 159 sent is a bounce warning');

  -- Warning clears only after 24 h below the line.
  PERFORM public.mkt_reputation_evaluate_v1(now() + interval '8 days');
  PERFORM pg_temp.ok((SELECT state = 'warning' AND below_warning_since IS NOT NULL FROM public.brand_email_reputation WHERE brand_id = v_small),
    'E-CLEAR below the line the warning holds for 24 h');
  PERFORM public.mkt_reputation_evaluate_v1(now() + interval '9 days 1 hour');
  PERFORM pg_temp.ok((SELECT state FROM public.brand_email_reputation WHERE brand_id = v_small) = 'ok', 'E-CLEAR after 24 h below the line it clears');

  -- last_lifted_at resets the window: old sends stop counting.
  INSERT INTO public.brand_email_reputation (brand_id, state, shadow_state, window_start, evaluated_at, last_lifted_at)
  VALUES (v_brand, 'ok', 'ok', now(), now(), now() - interval '30 minutes')
  ON CONFLICT (brand_id) DO UPDATE SET state = 'ok', last_lifted_at = now() - interval '30 minutes';
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT state = 'ok' AND sent = 0 FROM public.brand_email_reputation WHERE brand_id = v_brand),
    'E-LIFT sends before the lift no longer count');
END $e$;

-- ── T: sending tiers ────────────────────────────────────────────────────────
DO $t$
DECLARE
  v_new constant uuid := '49620000-0000-4000-9000-0000000000b3';
  v_old constant uuid := '49620000-0000-4000-9000-0000000000b1';
  r jsonb;
  i integer;
BEGIN
  INSERT INTO public.brands (id, account_id, name, slug, default_currency, payout_country, city, created_at)
  VALUES (v_new, '49620000-0000-4000-9000-0000000000a2', 'Lantern Room Pop-up', 't4962-lantern-popup', 'GBP', 'GB', 'London', now());

  -- T-OFF: campaigns. for everyone.
  r := public.mkt_brand_sending_identity_v1(v_new);
  PERFORM pg_temp.ok(r->>'domain' = 'campaigns.usemingla.com' AND r->>'mode' = 'off', 'T-OFF identity is campaigns. while off');
  -- T-SHADOW: campaigns. + the would-be domain.
  PERFORM pg_temp.mode('sending_tiers_mode', 'shadow');
  r := public.mkt_brand_sending_identity_v1(v_new);
  PERFORM pg_temp.ok(r->>'domain' = 'campaigns.usemingla.com' AND r->>'shadow_domain' = 'updates.usemingla.com' AND r->>'shadow_reason' = 'new_brand',
    'T-SHADOW a brand that never sent would go from updates.');
  r := public.mkt_brand_sending_identity_v1(v_old);
  PERFORM pg_temp.ok(r->>'shadow_domain' = 'campaigns.usemingla.com' AND r->>'reason' = 'grandfathered', 'T-SHADOW a brand that already sent is grandfathered');
  -- T-ON: the tier's domain.
  PERFORM pg_temp.mode('sending_tiers_mode', 'on');
  r := public.mkt_brand_sending_identity_v1(v_new);
  PERFORM pg_temp.ok(r->>'domain' = 'updates.usemingla.com' AND r->>'reason' = 'new_brand', 'T-ON a new brand sends from updates.');

  -- Graduation bar: 3 campaigns, 21 days, 300 delivered, rates under the lines, 14 days without a warning.
  INSERT INTO public.brand_email_sending_tier (brand_id, tier, reason, shadow_tier, shadow_reason)
  VALUES (v_new, 'updates', 'new_brand', 'updates', 'new_brand');
  FOR i IN 1..2 LOOP
    PERFORM pg_temp.campaign(('49620000-0000-4000-9000-0000000001' || lpad(i::text, 2, '0'))::uuid, v_new,
      now() - make_interval(days => 27 - i * 5), 110, 0, 'grad' || i, 'grad.test');
  END LOOP;
  r := public.issue_4962_tier_progress(v_new, NULL, now());
  PERFORM pg_temp.ok(NOT (r->>'met')::boolean AND (r->>'campaigns')::int = 2, 'T-BAR 2 campaigns is one short');
  PERFORM pg_temp.campaign('49620000-0000-4000-9000-000000000103', v_new, now() - interval '2 days', 79, 0, 'grad3', 'grad.test');
  r := public.issue_4962_tier_progress(v_new, NULL, now());
  PERFORM pg_temp.ok(NOT (r->>'met')::boolean AND (r->>'delivered')::int = 299, 'T-BAR 299 delivered is one short');
  INSERT INTO public.marketing_messages (campaign_id, recipient_email, channel, status, sent_at, delivered_at, provider_message_id)
  VALUES ('49620000-0000-4000-9000-000000000103', 't4962-grad-extra@grad.test', 'email', 'delivered', now() - interval '2 days', now() - interval '2 days', 't4962-grad-extra');
  r := public.issue_4962_tier_progress(v_new, NULL, now());
  PERFORM pg_temp.ok((r->>'met')::boolean, 'T-BAR exactly at the bar graduates');
  r := public.issue_4962_tier_progress(v_new, NULL, now() - interval '5 days');
  PERFORM pg_temp.ok(NOT (r->>'met')::boolean, 'T-BAR fewer than 21 days since the first send is short');
  INSERT INTO public.brand_email_reputation_events (brand_id, at, from_state, to_state, mode, actor)
  VALUES (v_new, now() - interval '13 days', 'ok', 'warning', 'on', 'evaluator');
  r := public.issue_4962_tier_progress(v_new, NULL, now());
  PERFORM pg_temp.ok(NOT (r->>'met')::boolean AND NOT (r->>'warning_free')::boolean, 'T-BAR a warning 13 days ago blocks graduation');
  DELETE FROM public.brand_email_reputation_events WHERE brand_id = v_new;

  PERFORM pg_temp.mode('reputation_mode', 'off');
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT tier = 'campaigns' AND reason = 'established' AND graduated_at IS NOT NULL
                        FROM public.brand_email_sending_tier WHERE brand_id = v_new),
    'T-GRAD the evaluator graduates the brand to campaigns.');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.brand_email_sending_tier_events WHERE brand_id = v_new AND to_reason = 'established'),
    'T-GRAD the move is recorded');

  -- Probation exit: clean since the lift → campaigns.; a brand that was new before → back to new_brand.
  UPDATE public.brand_email_sending_tier SET tier = 'updates', reason = 'probation', shadow_tier = 'updates', shadow_reason = 'probation',
         pre_probation_reason = 'established' WHERE brand_id = v_new;
  INSERT INTO public.brand_email_reputation (brand_id, state, shadow_state, window_start, evaluated_at, last_lifted_at, probation_until)
  VALUES (v_new, 'ok', 'ok', now(), now(), now() - interval '8 days', now() - interval '1 day')
  ON CONFLICT (brand_id) DO UPDATE SET last_lifted_at = EXCLUDED.last_lifted_at, probation_until = EXCLUDED.probation_until;
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT tier = 'campaigns' AND reason = 'established' FROM public.brand_email_sending_tier WHERE brand_id = v_new),
    'T-PROBATION a clean probation returns the brand to campaigns.');
  UPDATE public.brand_email_sending_tier SET tier = 'updates', reason = 'probation', shadow_tier = 'updates', shadow_reason = 'probation',
         pre_probation_reason = 'new_brand' WHERE brand_id = v_new;
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT tier = 'updates' AND reason = 'new_brand' FROM public.brand_email_sending_tier WHERE brand_id = v_new),
    'T-PROBATION a brand that was new before the hold goes back to new_brand');
  -- Unclean probation (unsubscribes since the lift) → probation_extended.
  UPDATE public.brand_email_sending_tier SET reason = 'probation', shadow_reason = 'probation', pre_probation_reason = 'established' WHERE brand_id = v_new;
  PERFORM pg_temp.campaign('49620000-0000-4000-9000-000000000104', v_new, now() - interval '3 days', 100, 5, 'unclean', 'unclean.test');
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT tier = 'updates' AND reason = 'probation_extended' FROM public.brand_email_sending_tier WHERE brand_id = v_new),
    'T-PROBATION unclean since the lift stays on updates. (probation_extended)');

  -- A staff tier is never moved by the evaluator.
  UPDATE public.brand_email_sending_tier SET tier = 'updates', reason = 'staff', shadow_tier = 'updates', shadow_reason = 'staff',
         staff_set_by = '49620000-0000-4000-9000-0000000000a1', staff_reason = 'Grandfathered brand behaving badly without a hold'
   WHERE brand_id = v_new;
  PERFORM public.mkt_reputation_evaluate_v1();
  PERFORM pg_temp.ok((SELECT reason FROM public.brand_email_sending_tier WHERE brand_id = v_new) = 'staff', 'T-STAFF a staff tier sticks');

  -- CHECKs: tracking domain allowlist and the campaign's pinned domain.
  PERFORM pg_temp.ok(
    (SELECT count(*) FROM public.marketing_messages WHERE tracking_sender_domain = 'campaigns.usemingla.com') > 0, 'T-CHECK campaigns. rows exist');
  UPDATE public.marketing_messages SET tracking_sender_domain = 'updates.usemingla.com', delivery_tracking_eligible_at = now()
   WHERE provider_message_id = 't4962-grad-extra';
  UPDATE public.marketing_messages SET tracking_sender_domain = 'news.usemingla.com' WHERE provider_message_id = 't4962-grad-extra';
  PERFORM pg_temp.ok(true, 'T-CHECK updates. and news. are accepted tracking domains');
  BEGIN
    UPDATE public.marketing_messages SET tracking_sender_domain = 'usemingla.com', delivery_tracking_eligible_at = now() WHERE provider_message_id = 't4962-grad-extra';
    PERFORM pg_temp.ok(false, 'T-CHECK the apex must be refused');
  EXCEPTION WHEN check_violation THEN
    PERFORM pg_temp.ok(true, 'T-CHECK the apex is refused as a tracking domain');
  END;
  BEGIN
    UPDATE public.marketing_messages SET tracking_sender_domain = 'evil.example.com', delivery_tracking_eligible_at = now() WHERE provider_message_id = 't4962-grad-extra';
    PERFORM pg_temp.ok(false, 'T-CHECK evil must be refused');
  EXCEPTION WHEN check_violation THEN
    PERFORM pg_temp.ok(true, 'T-CHECK any other domain is refused');
  END;
  BEGIN
    UPDATE public.marketing_campaigns SET sending_domain = 'news.usemingla.com' WHERE id = '49620000-0000-4000-9000-000000000104';
    PERFORM pg_temp.ok(false, 'T-CHECK news. must be refused for a host campaign');
  EXCEPTION WHEN check_violation THEN
    PERFORM pg_temp.ok(true, 'T-CHECK a host campaign never pins news.');
  END;
  PERFORM pg_temp.ok(public.mkt_campaign_deliverability_note_v1('49620000-0000-4000-9000-000000000104', 3, true, 'updates.usemingla.com') = 'updates.usemingla.com',
    'T-PIN the first pass pins the domain');
  PERFORM pg_temp.ok(public.mkt_campaign_deliverability_note_v1('49620000-0000-4000-9000-000000000104', 1, false, 'campaigns.usemingla.com') = 'updates.usemingla.com',
    'T-PIN later passes keep the pinned domain');
  PERFORM pg_temp.ok((SELECT deliverability_skipped = 3 AND paced_at IS NOT NULL FROM public.marketing_campaigns WHERE id = '49620000-0000-4000-9000-000000000104'),
    'T-PIN skipped keeps the largest count across passes; paced_at set once');
END $t$;


-- ── R  #4972 reach parity: the Blast reasons and the reach count skip what the send skips ──
-- Lantern-Room-shaped fixture brand with three buyers: ann (hard bounce, Mingla-wide), cam
-- (complaint, Mingla-wide), dee (clean). suppression_mode on: ann and cam are not allowed;
-- ann reads 'undeliverable', cam reads 'unsubscribed' (I-HOST-NEVER-SEES-COMPLAINER).
-- shadow and off: every row is exactly what it is with no suppression rows at all.
-- FAILS-ON-REVERT: restoring 20290304004962's bodies fails R-ON (ann and cam allowed).
INSERT INTO auth.users (id, email, created_at) VALUES ('49620000-0000-4000-9000-0000000009a1', 't4962-owner-r@mingla-fixture.org', now());
INSERT INTO public.creator_accounts (id, email, created_at) VALUES ('49620000-0000-4000-9000-0000000009a1', 't4962-owner-r@mingla-fixture.org', now());
INSERT INTO public.brands (id, account_id, name, slug, default_currency, payout_country, city, created_at) VALUES
  ('49620000-0000-4000-9000-0000000009b1', '49620000-0000-4000-9000-0000000009a1', 'Lantern Room', 't4962-lantern-reach', 'GBP', 'GB', 'London', now() - interval '90 days');
INSERT INTO public.events (id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme) VALUES
  ('49620000-0000-4000-9000-0000000009f1', '49620000-0000-4000-9000-0000000009b1', '49620000-0000-4000-9000-0000000009a1',
   'Lantern Night', 't4962-lantern-night', 'event', 'scheduled', 'public', 'UTC', '{}'::jsonb);
INSERT INTO public.orders (id, event_id, buyer_email, buyer_phone_e164, buyer_name, total_cents, currency, payment_status, source, created_at) VALUES
  ('49620000-0000-4000-9000-0000000009c1', '49620000-0000-4000-9000-0000000009f1', 't4962-r-ann@gmail.com', NULL, 'Ann', 1000, 'GBP', 'paid', 'legacy', now() - interval '3 days'),
  ('49620000-0000-4000-9000-0000000009c2', '49620000-0000-4000-9000-0000000009f1', 't4962-r-cam@gmail.com', NULL, 'Cam', 1000, 'GBP', 'paid', 'legacy', now() - interval '3 days'),
  ('49620000-0000-4000-9000-0000000009c3', '49620000-0000-4000-9000-0000000009f1', 't4962-r-dee@gmail.com', NULL, 'Dee', 1000, 'GBP', 'paid', 'legacy', now() - interval '3 days');

DO $r$
DECLARE
  v_brand uuid := '49620000-0000-4000-9000-0000000009b1';
  v_owner uuid := '49620000-0000-4000-9000-0000000009a1';
  v_base_dp jsonb; v_base_sr jsonb; v_dp jsonb; v_sr jsonb; v_mode text;
BEGIN
  -- Baseline: no suppression rows for these addresses (any mode reads the same).
  PERFORM pg_temp.mode('suppression_mode', 'on');
  SELECT jsonb_agg(to_jsonb(d) ORDER BY d.normalized_contact) INTO v_base_dp
    FROM public.issue_4273_decided_people(v_owner, v_brand, '["brand_buyers"]'::jsonb, 'email') d;
  SELECT jsonb_agg(to_jsonb(r) ORDER BY r.channel, r.normalized_contact) INTO v_base_sr
    FROM private.issue_4962_send_reasons(v_brand, v_owner, 'brand_buyers') r;
  PERFORM pg_temp.ok(jsonb_array_length(v_base_dp) = 3
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_base_dp) e WHERE NOT (e->>'allowed')::boolean OR e->>'consent_reason' <> 'ok'),
    'R-BASE three clean buyers are allowed and ok before any suppression');

  INSERT INTO public.email_deliverability_suppressions (email_normalized, scope, reason, mode_at_write, source_brand_id) VALUES
    ('t4962-r-ann@gmail.com', 'global', 'hard_bounce', 'on', '49620000-0000-4000-9000-0000000000b1'),
    ('t4962-r-cam@gmail.com', 'global', 'complaint', 'on', '49620000-0000-4000-9000-0000000000b1');

  -- on: what the send skips is not reachable, and says why.
  PERFORM pg_temp.mode('suppression_mode', 'on');
  PERFORM pg_temp.ok((SELECT NOT d.allowed AND d.consent_reason = 'undeliverable' AND d.reason = 'suppressed'
                        FROM public.issue_4273_decided_people(v_owner, v_brand, '["brand_buyers"]'::jsonb, 'email') d
                       WHERE d.normalized_contact = 't4962-r-ann@gmail.com'),
    'R-ON decided_people: a hard-bounced address is not allowed and reads undeliverable');
  PERFORM pg_temp.ok((SELECT NOT d.allowed AND d.consent_reason = 'unsubscribed'
                        FROM public.issue_4273_decided_people(v_owner, v_brand, '["brand_buyers"]'::jsonb, 'email') d
                       WHERE d.normalized_contact = 't4962-r-cam@gmail.com'),
    'R-ON decided_people: a complainer is not allowed and reads unsubscribed (never complaint)');
  PERFORM pg_temp.ok((SELECT d.allowed AND d.consent_reason = 'ok'
                        FROM public.issue_4273_decided_people(v_owner, v_brand, '["brand_buyers"]'::jsonb, 'email') d
                       WHERE d.normalized_contact = 't4962-r-dee@gmail.com'),
    'R-ON decided_people: a clean address is untouched');
  PERFORM pg_temp.ok((SELECT count(*) FILTER (WHERE r.allowed) = 1
                         AND bool_and(r.consent_reason = CASE r.normalized_contact
                               WHEN 't4962-r-ann@gmail.com' THEN 'undeliverable'
                               WHEN 't4962-r-cam@gmail.com' THEN 'unsubscribed' ELSE 'ok' END)
                        FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r WHERE r.channel = 'email'),
    'R-ON buyer_reasons (the Blast list) counts one reachable email and gives each skip its reason');
  -- The event roster (Blast to an event's buyers) reads the same reasons: the bounced buyer is
  -- "Can't receive email" ('undeliverable'), never "no email or phone" ('no_contact').
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  PERFORM pg_temp.ok((SELECT count(*) = 3 AND bool_and(e->>'emailReason' = CASE e->>'email'
                               WHEN 't4962-r-ann@gmail.com' THEN 'undeliverable'
                               WHEN 't4962-r-cam@gmail.com' THEN 'unsubscribed' ELSE 'ok' END)
                        FROM jsonb_array_elements(public.biz_marketing_event_roster_v1(v_owner, v_brand,
                               '49620000-0000-4000-9000-0000000009f1')->'rows') e),
    'R-ON event roster: the bounced buyer reads undeliverable, the complainer unsubscribed, the clean one ok');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  SELECT jsonb_agg(jsonb_build_array(d.person_key, d.normalized_contact, d.allowed, d.consent_reason) ORDER BY d.normalized_contact) INTO v_dp
    FROM public.issue_4273_decided_people(v_owner, v_brand, '["brand_buyers"]'::jsonb, 'email') d;
  SELECT jsonb_agg(jsonb_build_array(r.person_key, r.normalized_contact, r.allowed, r.consent_reason) ORDER BY r.normalized_contact) INTO v_sr
    FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r WHERE r.channel = 'email';
  PERFORM pg_temp.ok(v_dp = v_sr, 'R-ON the set-based reader still equals decided_people row for row');
  PERFORM pg_temp.ok((SELECT count(*) FROM private.issue_4962_send_reasons(v_brand, v_owner, 'brand_buyers') r
                       WHERE r.channel = 'sms' AND r.consent_reason = 'undeliverable') = 0,
    'R-ON an email suppression never touches the SMS method');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.mkt_email_deliverable_v1(v_brand,
                        ARRAY['t4962-r-ann@gmail.com', 't4962-r-cam@gmail.com', 't4962-r-dee@gmail.com'])) = 2,
    'R-ON the send guard skips exactly the two addresses the reach count excludes');

  -- shadow and off: byte-for-byte the baseline.
  FOREACH v_mode IN ARRAY ARRAY['shadow', 'off'] LOOP
    PERFORM pg_temp.mode('suppression_mode', v_mode);
    SELECT jsonb_agg(to_jsonb(d) ORDER BY d.normalized_contact) INTO v_dp
      FROM public.issue_4273_decided_people(v_owner, v_brand, '["brand_buyers"]'::jsonb, 'email') d;
    SELECT jsonb_agg(to_jsonb(r) ORDER BY r.channel, r.normalized_contact) INTO v_sr
      FROM private.issue_4962_send_reasons(v_brand, v_owner, 'brand_buyers') r;
    PERFORM pg_temp.ok(v_dp = v_base_dp, format('R-%s decided_people is unchanged by suppression rows', upper(v_mode)));
    PERFORM pg_temp.ok(v_sr = v_base_sr, format('R-%s send_reasons is unchanged by suppression rows', upper(v_mode)));
  END LOOP;

  -- A lifted suppression is reachable again in 'on'.
  UPDATE public.email_deliverability_suppressions SET lifted_at = now(), lift_reason = 'mailbox fixed by the guest'
   WHERE email_normalized = 't4962-r-ann@gmail.com';
  PERFORM pg_temp.mode('suppression_mode', 'on');
  PERFORM pg_temp.ok((SELECT d.allowed AND d.consent_reason = 'ok'
                        FROM public.issue_4273_decided_people(v_owner, v_brand, '["brand_buyers"]'::jsonb, 'email') d
                       WHERE d.normalized_contact = 't4962-r-ann@gmail.com'),
    'R-LIFT a lifted suppression is reachable again');
  PERFORM pg_temp.mode('suppression_mode', 'off');
END $r$;

-- ── BK  #4972 a Book Blast: the quote skips what the send skips; a held send-now waits and,
--     once released (staff let it go, or the hold is lifted), sends to its sealed audience minus
--     anyone suppressed since. It never comes back empty just because time passed.
-- Fixture brand with three Book people: bo (hard bounce before the quote), cy and di (clean).
-- FAILS-ON-REVERT: restoring 20270507002395's biz_marketing_book_quote_candidates fails BK-QUOTE
-- (bo allowed while the send would skip him).
INSERT INTO auth.users (id, email, created_at) VALUES ('49720000-0000-4000-9000-0000000001a1', 't4972-owner-bk@mingla-fixture.org', now());
INSERT INTO public.creator_accounts (id, email, created_at) VALUES ('49720000-0000-4000-9000-0000000001a1', 't4972-owner-bk@mingla-fixture.org', now());
INSERT INTO public.brands (id, account_id, name, slug, default_currency, payout_country, city, created_at) VALUES
  ('49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001a1', 'Harmattan Club', 't4972-harmattan-book', 'NGN', 'NG', 'Lagos', now() - interval '90 days');
INSERT INTO public.brand_people (id, brand_id, display_name) VALUES
  ('49720000-0000-4000-9000-0000000001c1', '49720000-0000-4000-9000-0000000001b1', 'Bo'),
  ('49720000-0000-4000-9000-0000000001c2', '49720000-0000-4000-9000-0000000001b1', 'Cy'),
  ('49720000-0000-4000-9000-0000000001c3', '49720000-0000-4000-9000-0000000001b1', 'Di');
INSERT INTO public.brand_person_contact_methods (brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state) VALUES
  ('49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001c1', 'email', 't4972-bk-bo@gmail.com', 'brand_owned', true, true, 'active'),
  ('49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001c2', 'email', 't4972-bk-cy@gmail.com', 'brand_owned', true, true, 'active'),
  ('49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001c3', 'email', 't4972-bk-di@gmail.com', 'brand_owned', true, true, 'active');
INSERT INTO public.marketing_audiences (id, account_id, brand_id, name, query_definition, is_system_generated) VALUES
  ('49720000-0000-4000-9000-0000000001d1', '49720000-0000-4000-9000-0000000001a1', '49720000-0000-4000-9000-0000000001b1', 'Your Book',
   '{"kind":"all_brand_people","brand_id":"49720000-0000-4000-9000-0000000001b1"}', true);
INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status) VALUES
  ('49720000-0000-4000-9000-0000000001e1', '49720000-0000-4000-9000-0000000001a1', '49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001d1',
   'T4972 held Book (let go)', 'email', '{"kind":"email","subject":"Hello","body_html":"Hi","body_text":"Hi"}', 'draft'),
  ('49720000-0000-4000-9000-0000000001e2', '49720000-0000-4000-9000-0000000001a1', '49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001d1',
   'T4972 held Book (lifted)', 'email', '{"kind":"email","subject":"Hello","body_html":"Hi","body_text":"Hi"}', 'draft');
INSERT INTO public.email_deliverability_suppressions (email_normalized, scope, reason, mode_at_write, source_brand_id) VALUES
  ('t4972-bk-bo@gmail.com', 'global', 'hard_bounce', 'on', '49620000-0000-4000-9000-0000000000b1');
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key IN ('contact_import_v1', 'brand_book_blast_v1');

DO $bk$
DECLARE
  v_owner uuid := '49720000-0000-4000-9000-0000000001a1';
  v_brand uuid := '49720000-0000-4000-9000-0000000001b1';
  v_campaigns uuid[] := ARRAY['49720000-0000-4000-9000-0000000001e1', '49720000-0000-4000-9000-0000000001e2']::uuid[];
  v_campaign uuid;
  v_candidates jsonb; v_snapshot jsonb; v_confirmed jsonb; v_audience jsonb;
  v_claimed uuid[];
  i integer;
BEGIN
  -- BK-QUOTE: with suppression on, the Book quote counts the send's guard (one owner).
  PERFORM pg_temp.mode('suppression_mode', 'off');
  v_candidates := public.biz_marketing_book_quote_candidates(v_owner, v_campaigns[1]);
  PERFORM pg_temp.ok((SELECT bool_and((x->>'allowed')::boolean) FROM jsonb_array_elements(v_candidates->'candidates') x),
    'BK-OFF suppression off: every Book contact is allowed, exactly as before');
  PERFORM pg_temp.mode('suppression_mode', 'on');
  v_candidates := public.biz_marketing_book_quote_candidates(v_owner, v_campaigns[1]);
  PERFORM pg_temp.ok((SELECT count(*) FILTER (WHERE (x->>'allowed')::boolean) = 2
                         AND bool_and(CASE WHEN x->>'normalizedContact' = 't4972-bk-bo@gmail.com'
                                           THEN NOT (x->>'allowed')::boolean AND x->>'safeReasonCode' = 'suppressed'
                                           ELSE (x->>'allowed')::boolean AND x->>'safeReasonCode' = 'allowed' END)
                        FROM jsonb_array_elements(v_candidates->'candidates') x),
    'BK-QUOTE suppression on: the hard-bounced contact is skipped (suppressed), the other two are reachable');

  PERFORM pg_temp.mode('reputation_mode', 'on');
  INSERT INTO public.brand_email_reputation (brand_id, state, shadow_state, trigger_metric, window_start, evaluated_at, held_at)
  VALUES (v_brand, 'held', 'held', 'complaint', now(), now(), now());

  FOR i IN 1..2 LOOP
    v_campaign := v_campaigns[i];
    -- Confirm Send now (p_scheduled_for NULL) while the brand is held: the seal matches the quote.
    v_candidates := public.biz_marketing_book_quote_candidates(v_owner, v_campaign);
    v_snapshot := v_candidates || jsonb_build_object(
      'quoteVersion', 1, 'quoteHash', repeat(i::text, 64),
      'contentHash', 'cdbb30f189c5bb93e074ebbbd4f851f1a66f350d006c1e2fdfa6acc2d6376536',
      'quotedAt', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'reachableCount', 2, 'suppressedCount', 1, 'unavailableCount', 0, 'smsSegments', 0,
      'estimatedCostMinor', NULL, 'currency', NULL, 'costKind', 'not_metered', 'rateIds', '[]'::jsonb, 'sourceReferences', '[]'::jsonb,
      'candidates', (SELECT jsonb_agg(x || jsonb_build_object('segments', 0, 'allocatedCostMinor', NULL, 'rateId', NULL, 'sourceReference', NULL))
                       FROM jsonb_array_elements(v_candidates->'candidates') x));
    v_confirmed := public.biz_confirm_marketing_book_send_v1(v_owner, v_campaign, gen_random_uuid(), v_snapshot, NULL);
    PERFORM pg_temp.ok(v_confirmed->>'executionId' IS NOT NULL, format('BK-CONFIRM %s the held send-now is sealed', i));
    PERFORM pg_temp.ok((SELECT count(*) FILTER (WHERE t.outcome = 'queued') = 2 AND count(*) FILTER (WHERE t.outcome = 'suppressed') = 1
                          FROM public.marketing_book_send_targets t JOIN public.marketing_book_send_executions e ON e.id = t.execution_id
                         WHERE e.campaign_id = v_campaign),
      format('BK-CONFIRM %s the seal is two queued and the bounced one suppressed', i));

    -- The direct claim (send now) leaves it scheduled with held_at: this is what the edge reads as "held".
    SELECT array_agg(c.id) INTO v_claimed FROM public.mkt_claim_campaigns(10, v_campaign) c;
    PERFORM pg_temp.ok(v_claimed IS NULL AND (SELECT status = 'scheduled' AND held_at IS NOT NULL FROM public.marketing_campaigns WHERE id = v_campaign),
      format('BK-HELD %s the held send-now is not claimed and carries held_at', i));
  END LOOP;

  -- Time passes (two days: far past the 5-minute quote window) and Di bounces in the meantime.
  ALTER TABLE public.marketing_book_send_executions DISABLE TRIGGER USER;
  UPDATE public.marketing_book_send_executions SET quoted_at = quoted_at - interval '2 days', scheduled_for = scheduled_for - interval '2 days'
   WHERE campaign_id = ANY(v_campaigns);
  ALTER TABLE public.marketing_book_send_executions ENABLE TRIGGER USER;
  UPDATE public.marketing_campaigns SET scheduled_for = scheduled_for - interval '2 days', held_at = held_at - interval '2 days'
   WHERE id = ANY(v_campaigns);
  INSERT INTO public.email_deliverability_suppressions (email_normalized, scope, reason, mode_at_write, source_brand_id, expires_at) VALUES
    ('t4972-bk-di@gmail.com', 'global', 'soft_bounce_repeat', 'on', '49620000-0000-4000-9000-0000000000b1', now() + interval '30 days');

  -- Released by staff ("Let this one go"): the next claim takes it.
  INSERT INTO public.campaign_hold_exemptions (campaign_id, granted_by, reason)
  VALUES (v_campaigns[1], '49620000-0000-4000-9000-0000000000a2', 'A venue change notice to every Book contact');
  SELECT array_agg(c.id) INTO v_claimed FROM public.mkt_claim_campaigns(10, NULL) c WHERE c.id = ANY(v_campaigns);
  PERFORM pg_temp.ok(v_claimed = ARRAY[v_campaigns[1]], 'BK-LETGO the let-go campaign is claimed; the other one still waits');
  -- Released by lifting the hold: the next claim takes the other one.
  UPDATE public.brand_email_reputation SET state = 'ok', last_lifted_at = now() WHERE brand_id = v_brand;
  SELECT array_agg(c.id) INTO v_claimed FROM public.mkt_claim_campaigns(10, NULL) c WHERE c.id = ANY(v_campaigns);
  PERFORM pg_temp.ok(v_claimed = ARRAY[v_campaigns[2]], 'BK-LIFT once lifted the waiting campaign is claimed');

  FOREACH v_campaign IN ARRAY v_campaigns LOOP
    -- The sealed audience the send resolves (the same owner the cron and the direct send call).
    v_audience := public.biz_marketing_book_send_audience(v_campaign);
    PERFORM pg_temp.ok((SELECT array_agg(r->>'raw_email' ORDER BY r->>'raw_email') FROM jsonb_array_elements(v_audience->'rows') r)
                         = ARRAY['t4972-bk-cy@gmail.com', 't4972-bk-di@gmail.com']
                       AND (SELECT bool_and((r->>'email_marketing_ok')::boolean) FROM jsonb_array_elements(v_audience->'rows') r),
      'BK-SEALED two days later the released campaign still resolves its two sealed recipients (never empty)');
    -- The send's guard then skips only the one suppressed since: one person still gets it.
    PERFORM pg_temp.ok((SELECT array_agg(g.email) FROM public.mkt_email_deliverable_v1(v_brand,
                          ARRAY['t4972-bk-cy@gmail.com', 't4972-bk-di@gmail.com']) g) = ARRAY['t4972-bk-di@gmail.com'],
      'BK-SINCE the guard skips only the contact suppressed since the seal; Cy is sent');
  END LOOP;

  PERFORM pg_temp.mode('suppression_mode', 'off');
  PERFORM pg_temp.mode('reputation_mode', 'off');
END $bk$;

-- ── OV  #4972 Blast › Overview counts a campaign that sent at least one message ──────────────
-- Whatever its status now: a paced send parked 'scheduled' between slots after 100 went, and one
-- the host stopped part-way, count; one cancelled before it went does not.
-- FAILS-ON-REVERT: restoring 20280102003872's count (status 'sent' only) reads 0 here.
INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, recipient_count, stopped_at, paced_at, scheduled_for) VALUES
  ('49720000-0000-4000-9000-0000000001e3', '49720000-0000-4000-9000-0000000001a1', '49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001d1',
   'T4972 stopped part-way', 'email', '{"kind":"email","subject":"Hello","body_html":"Hi","body_text":"Hi"}', 'cancelled', 1, now(), now(), NULL),
  ('49720000-0000-4000-9000-0000000001e4', '49720000-0000-4000-9000-0000000001a1', '49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001d1',
   'T4972 cancelled before it went', 'email', '{"kind":"email","subject":"Hello","body_html":"Hi","body_text":"Hi"}', 'cancelled', 0, NULL, NULL, NULL),
  ('49720000-0000-4000-9000-0000000001e5', '49720000-0000-4000-9000-0000000001a1', '49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001d1',
   'T4972 paced, between slots', 'email', '{"kind":"email","subject":"Hello","body_html":"Hi","body_text":"Hi"}', 'scheduled', NULL, NULL, now(), now() + interval '1 hour');
INSERT INTO public.marketing_messages (campaign_id, recipient_email, channel, status, sent_at) VALUES
  ('49720000-0000-4000-9000-0000000001e3', 't4972-ov-1@gmail.com', 'email', 'delivered', now()),
  ('49720000-0000-4000-9000-0000000001e5', 't4972-ov-2@gmail.com', 'email', 'delivered', now()),
  ('49720000-0000-4000-9000-0000000001e5', 't4972-ov-3@gmail.com', 'email', 'deferred', NULL);
DO $ov$
DECLARE v jsonb; v_ids uuid[];
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '49720000-0000-4000-9000-0000000001a1', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"49720000-0000-4000-9000-0000000001a1","role":"authenticated"}', true);
  v := public.brand_promotion_overview('49720000-0000-4000-9000-0000000001b1');
  SELECT array_agg(a.campaign_id ORDER BY a.campaign_id) INTO v_ids
    FROM public.biz_marketing_campaign_send_activity_v1('49720000-0000-4000-9000-0000000001b1', now() - interval '30 days') a;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.ok((v->'campaigns'->>'sent')::int = 2 AND v->'campaigns'->>'last_sent_at' IS NOT NULL,
    'OV the paced-between-slots and stopped campaigns count as sent; the one cancelled before it went does not: ' || (v->'campaigns')::text);
  PERFORM pg_temp.ok(v_ids = ARRAY['49720000-0000-4000-9000-0000000001e3', '49720000-0000-4000-9000-0000000001e5']::uuid[],
    'OV send activity names exactly the campaigns that sent a message');
END $ov$;

-- ── RD  #4972 (P4) the Book quote skips the reserved domains the send skips, in every mode ─────
-- FAILS-ON-REVERT: without issue_4972_undeliverable_email_domain in the Book quote, the .test
-- contact is "by email" while the send skips it with no row (a release then fails no_recipients).
INSERT INTO public.brand_people (id, brand_id, display_name) VALUES
  ('49720000-0000-4000-9000-0000000001c4', '49720000-0000-4000-9000-0000000001b1', 'Ed');
INSERT INTO public.brand_person_contact_methods (brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state) VALUES
  ('49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001c4', 'email', 'ed@book4972.test', 'brand_owned', true, true, 'active');
INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status) VALUES
  ('49720000-0000-4000-9000-0000000001e6', '49720000-0000-4000-9000-0000000001a1', '49720000-0000-4000-9000-0000000001b1', '49720000-0000-4000-9000-0000000001d1',
   'T4972 reserved domain', 'email', '{"kind":"email","subject":"Hello","body_html":"Hi","body_text":"Hi"}', 'draft');
DO $rd$
DECLARE v jsonb; v_mode text;
BEGIN
  PERFORM pg_temp.ok(public.issue_4972_undeliverable_email_domain('a@b.example.com') AND public.issue_4972_undeliverable_email_domain('a@x.test')
      AND public.issue_4972_undeliverable_email_domain('a@com') AND public.issue_4972_undeliverable_email_domain('nope')
      AND NOT public.issue_4972_undeliverable_email_domain('a@gmail.com') AND NOT public.issue_4972_undeliverable_email_domain('a@testing.com'),
    'RD the SQL rule matches the send''s (reserved, suffix, bare TLD, no @; real domains pass)');
  FOREACH v_mode IN ARRAY ARRAY['off', 'on'] LOOP
    PERFORM pg_temp.mode('suppression_mode', v_mode);
    v := public.biz_marketing_book_quote_candidates('49720000-0000-4000-9000-0000000001a1', '49720000-0000-4000-9000-0000000001e6');
    PERFORM pg_temp.ok((SELECT NOT (x->>'allowed')::boolean AND x->>'safeReasonCode' = 'suppressed'
                          FROM jsonb_array_elements(v->'candidates') x WHERE x->>'normalizedContact' = 'ed@book4972.test'),
      format('RD suppression %s: the .test contact is skipped by the Book quote', v_mode));
  END LOOP;
  PERFORM pg_temp.mode('suppression_mode', 'off');
END $rd$;

ROLLBACK;
