-- #4972 combined-audience speed: timing. One brand with about 3,000 identities (1,000 Book
-- people, 1,000 followers, 1,000 buyers, overlapping) among 20,000 other accounts and orders.
-- Quote, confirm, the send audience (service role) and the reach count (signed-in host) each run
-- as their own statement under the production statement_timeout of 8 s, for email and sms: a
-- timeout fails the suite. Before #4972 these took 17-35 s each here. Everything is rolled back.
-- Seeding turns row triggers off (they rebuild derived reach per row) and refreshes the follower
-- snapshot once; the functions under test run with triggers on.
\set ON_ERROR_STOP on
BEGIN;
-- perf seed: brand 4972f… with 1000 identities per source (book, followers, buyers) + noise.
-- The CI image has no GoTrue identities table; production's has an index on user_id.
CREATE TABLE IF NOT EXISTS auth.identities(
  user_id uuid NOT NULL, provider text NOT NULL, identity_data jsonb NOT NULL, provider_id text NOT NULL);
CREATE INDEX IF NOT EXISTS identities_user_id_idx ON auth.identities(user_id);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
UPDATE public.feature_flags SET is_enabled = true
WHERE flag_key IN ('contact_import_v1', 'brand_book_blast_v1', 'manual_contact_groups_v1',
  'brand_circle_followers_v1', 'brand_circle_followers_email_v1', 'brand_circle_followers_sms_v1');
-- Seeding only: row triggers off (they refresh derived reach per row; refreshed once below).
SET LOCAL session_replication_role = replica;
-- noise: other accounts, identities, orders, unsubscribes, suppressions
INSERT INTO auth.users(id, email) SELECT ('497f0000-0000-4000-9000-'||lpad(g::text,12,'0'))::uuid, 'noise'||g||'@gmail.com' FROM generate_series(1,20000) g;
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id)
SELECT ('497f0000-0000-4000-9000-'||lpad(g::text,12,'0'))::uuid, 'email', jsonb_build_object('email','noise'||g||'@gmail.com'), g::text FROM generate_series(1,20000) g;
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope) SELECT 'unsub'||g||'@gmail.com', 'email', 'global' FROM generate_series(1,5000) g;
INSERT INTO public.channel_suppressions(contact, channel, scope, reason) SELECT 'supp'||g||'@gmail.com', 'email', 'marketing', 'manual' FROM generate_series(1,5000) g;
-- owner + brand + event
INSERT INTO auth.users(id, email) VALUES ('4972f000-0000-4000-8000-000000000001', 'owner-4972f@gmail.com');
INSERT INTO public.creator_accounts(id, email) VALUES ('4972f000-0000-4000-8000-000000000001', 'owner-4972f@gmail.com');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at) VALUES
  ('4972f000-0000-4000-8000-000000000010', '4972f000-0000-4000-8000-000000000001', 'Perf 4972', 'perf-4972', 'USD', now(), now()),
  ('4972f000-0000-4000-8000-000000000011', '4972f000-0000-4000-8000-000000000001', 'Noise 4972', 'noise-4972', 'USD', now(), now());
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme) VALUES
  ('4972f000-0000-4000-8000-0000000000e1', '4972f000-0000-4000-8000-000000000010', '4972f000-0000-4000-8000-000000000001', 'Perf night', 'perf-4972-night', 'event', 'scheduled', 'public', 'UTC', '{}'),
  ('4972f000-0000-4000-8000-0000000000e2', '4972f000-0000-4000-8000-000000000011', '4972f000-0000-4000-8000-000000000001', 'Noise night', 'noise-4972-night', 'event', 'scheduled', 'public', 'UTC', '{}');
INSERT INTO public.orders(event_id, buyer_email, buyer_phone_e164, buyer_name, total_cents, currency, payment_status, source, created_at)
SELECT '4972f000-0000-4000-8000-0000000000e2', 'noisebuyer'||g||'@gmail.com', '+1555'||lpad(g::text,7,'0'), 'N', 100, 'USD', 'paid', 'legacy', now() FROM generate_series(1,20000) g;
-- followers: 1000 accounts
INSERT INTO auth.users(id, email) SELECT ('4972f100-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, 'fol'||g||'@gmail.com' FROM generate_series(1,1000) g;
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id)
SELECT ('4972f100-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, 'email', jsonb_build_object('email','fol'||g||'@gmail.com'), 'f'||g FROM generate_series(1,1000) g;
INSERT INTO public.verified_phone_identities(user_id, phone_e164) SELECT ('4972f100-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '+1444'||lpad(g::text,7,'0') FROM generate_series(1,1000) g WHERE g % 2 = 0;
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode)
SELECT ('4972f100-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, 'F'||g, 'Fol '||g, 'perf4972f'||g, true, true, 'friends' FROM generate_series(1,1000) g;
INSERT INTO public.brand_follows(user_id, brand_id) SELECT ('4972f100-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '4972f000-0000-4000-8000-000000000010' FROM generate_series(1,1000) g;
-- book: 1000 people, email + phone; every 5th linked to a follower; some withheld / suppressed
INSERT INTO public.brand_people(id, brand_id, linked_user_id, display_name, record_status)
SELECT ('4972f200-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '4972f000-0000-4000-8000-000000000010',
  CASE WHEN g % 5 = 0 THEN ('4972f100-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid END, 'Book '||g, 'active' FROM generate_series(1,1000) g;
INSERT INTO public.brand_person_contact_methods(brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state, marketing_consent_state)
SELECT '4972f000-0000-4000-8000-000000000010', ('4972f200-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, 'email',
  CASE WHEN g % 5 = 0 THEN 'fol'||g||'@gmail.com' ELSE 'book'||g||'@gmail.com' END, 'brand_owned', true, true, 'active',
  CASE WHEN g % 17 = 0 THEN 'withheld' ELSE 'unknown' END FROM generate_series(1,1000) g;
INSERT INTO public.brand_person_contact_methods(brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state, marketing_consent_state)
SELECT '4972f000-0000-4000-8000-000000000010', ('4972f200-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, 'phone', '+1333'||lpad(g::text,7,'0'), 'brand_owned', true, true, 'active', 'unknown'
  FROM generate_series(1,1000) g WHERE g % 3 = 0;
-- buyers: 1000 orders; every 4th uses a book email (overlap), every 7th has an account
INSERT INTO public.orders(event_id, buyer_email, buyer_phone_e164, buyer_name, buyer_user_id, total_cents, currency, payment_status, source, created_at)
SELECT '4972f000-0000-4000-8000-0000000000e1', CASE WHEN g % 4 = 0 THEN 'book'||g||'@gmail.com' ELSE 'buyer'||g||'@gmail.com' END,
  '+1222'||lpad(g::text,7,'0'), 'Buyer '||g, CASE WHEN g % 7 = 0 THEN ('4972f100-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid END,
  100, 'USD', 'paid', 'legacy', now() - (g||' minutes')::interval FROM generate_series(1,1000) g;
-- some refusals inside the audience
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, brand_id) SELECT 'buyer'||g||'@gmail.com', 'email', 'brand', '4972f000-0000-4000-8000-000000000010' FROM generate_series(1,1000) g WHERE g % 11 = 1;
INSERT INTO public.channel_suppressions(contact, channel, scope, reason) SELECT 'book'||g||'@gmail.com', 'email', 'marketing', 'manual' FROM generate_series(1,1000) g WHERE g % 13 = 1;
INSERT INTO public.blocked_users(blocker_id, blocked_id) SELECT '4972f000-0000-4000-8000-000000000001', ('4972f100-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid FROM generate_series(1,1000) g WHERE g % 19 = 0;
SET LOCAL session_replication_role = origin;
ANALYZE public.orders; ANALYZE public.brand_people; ANALYZE public.brand_person_contact_methods; ANALYZE public.brand_follows;
ANALYZE public.marketing_unsubscribes; ANALYZE public.channel_suppressions; ANALYZE public.verified_phone_identities; ANALYZE auth.users; ANALYZE auth.identities;
SELECT public.issue_1777_refresh_brand_reach('4972f000-0000-4000-8000-000000000010', 'follower');

SELECT set_config('request.jwt.claim.sub', '4972f000-0000-4000-8000-000000000001', true) IS NOT NULL AS sub,
       set_config('request.jwt.claims', '{"sub":"4972f000-0000-4000-8000-000000000001","role":"authenticated"}', true) IS NOT NULL AS claims;
INSERT INTO public.brand_messaging_limits(brand_id, email_monthly, sms_monthly, push_monthly, week_warning_at)
VALUES ('4972f000-0000-4000-8000-000000000010', 1000000, 1000000, NULL, 1000);
CREATE TEMP TABLE v4972_tv(ch text, env jsonb, snap jsonb, confirmed jsonb, sent jsonb, reach integer);
CREATE TEMP TABLE v4972_ms(step text, ch text, ms numeric);
GRANT ALL ON v4972_tv, v4972_ms TO PUBLIC;
INSERT INTO public.marketing_campaigns(id, account_id, brand_id, audience_id, name, channel, channel_payload, status)
SELECT c.id, '4972f000-0000-4000-8000-000000000001', '4972f000-0000-4000-8000-000000000010',
  (public.biz_get_or_create_marketing_combined_audience_v1('4972f000-0000-4000-8000-000000000001', '4972f000-0000-4000-8000-000000000010', '["book","followers","brand_buyers"]'::jsonb) ->> 'audienceId')::uuid,
  'Timing ' || c.ch, c.ch, c.payload, 'draft'
FROM (VALUES ('4972f300-0000-4000-8000-000000000001'::uuid, 'email', '{"kind":"email","subject":"Hi","body_html":"Hi","body_text":"Hi"}'::jsonb),
             ('4972f300-0000-4000-8000-000000000002'::uuid, 'sms', '{"kind":"sms","body":"Hi"}'::jsonb)) c(id, ch, payload);

-- ── email ──
SELECT set_config('v4972.t0', clock_timestamp()::text, true) IS NOT NULL AS t0;
SET LOCAL statement_timeout = '8s'; SET LOCAL ROLE service_role;
INSERT INTO v4972_tv(ch, env) SELECT 'email', public.biz_marketing_combined_quote_candidates_v1('4972f000-0000-4000-8000-000000000001', '4972f300-0000-4000-8000-000000000001');
RESET ROLE; SET LOCAL statement_timeout = 0;
INSERT INTO v4972_ms VALUES ('quote', 'email', round(extract(epoch FROM clock_timestamp() - current_setting('v4972.t0')::timestamptz) * 1000));
UPDATE v4972_tv SET snap = jsonb_build_object(
      'quoteVersion', 1, 'quoteHash', repeat('a', 64), 'contentHash', repeat('b', 64),
      'quotedAt', now(), 'brandId', env -> 'brandId', 'content', env -> 'content',
      'audienceId', env -> 'audienceId', 'audienceKind', env -> 'audienceKind',
      'audienceVersion', env -> 'audienceVersion', 'selectedCount', env -> 'selectedCount',
      'reachableCount', (SELECT count(*) FROM jsonb_array_elements(env -> 'candidates') x WHERE (x ->> 'allowed')::boolean AND x ->> 'normalizedContact' IS NOT NULL),
      'suppressedCount', (SELECT count(*) FROM jsonb_array_elements(env -> 'candidates') x WHERE NOT (x ->> 'allowed')::boolean AND x ->> 'normalizedContact' IS NOT NULL),
      'unavailableCount', (SELECT count(*) FROM jsonb_array_elements(env -> 'candidates') x WHERE x ->> 'normalizedContact' IS NULL),
      'smsSegments', CASE ch WHEN 'sms' THEN (SELECT count(*) FROM jsonb_array_elements(env -> 'candidates') x WHERE (x ->> 'allowed')::boolean AND x ->> 'normalizedContact' IS NOT NULL) ELSE 0 END,
      'costKind', 'not_metered', 'estimatedCostMinor', NULL, 'currency', NULL,
      'candidates', (SELECT jsonb_agg(x || jsonb_build_object('segments', CASE WHEN ch = 'sms' AND (x ->> 'allowed')::boolean THEN 1 ELSE 0 END,
                        'allocatedCostMinor', NULL, 'rateId', NULL, 'sourceReference', NULL)) FROM jsonb_array_elements(env -> 'candidates') x))
 WHERE ch = 'email';
SELECT set_config('v4972.t0', clock_timestamp()::text, true) IS NOT NULL AS t0;
SET LOCAL statement_timeout = '8s'; SET LOCAL ROLE service_role;
UPDATE v4972_tv SET confirmed = public.biz_confirm_marketing_combined_send_v1('4972f000-0000-4000-8000-000000000001', '4972f300-0000-4000-8000-000000000001', gen_random_uuid(), snap, now() + interval '1 hour') WHERE ch = 'email';
RESET ROLE; SET LOCAL statement_timeout = 0;
INSERT INTO v4972_ms VALUES ('confirm', 'email', round(extract(epoch FROM clock_timestamp() - current_setting('v4972.t0')::timestamptz) * 1000));
SELECT set_config('v4972.t0', clock_timestamp()::text, true) IS NOT NULL AS t0;
SET LOCAL statement_timeout = '8s'; SET LOCAL ROLE service_role;
UPDATE v4972_tv SET sent = public.biz_marketing_combined_send_audience_v1('4972f300-0000-4000-8000-000000000001') WHERE ch = 'email';
RESET ROLE; SET LOCAL statement_timeout = 0;
INSERT INTO v4972_ms VALUES ('send_audience', 'email', round(extract(epoch FROM clock_timestamp() - current_setting('v4972.t0')::timestamptz) * 1000));
SELECT set_config('v4972.t0', clock_timestamp()::text, true) IS NOT NULL AS t0;
SET LOCAL statement_timeout = '8s'; SET LOCAL ROLE authenticated;
UPDATE v4972_tv SET reach = public.biz_marketing_combined_audience_reach_v1('4972f000-0000-4000-8000-000000000001', '4972f000-0000-4000-8000-000000000010', '["book","followers","brand_buyers"]'::jsonb, 'email') WHERE ch = 'email';
RESET ROLE; SET LOCAL statement_timeout = 0;
INSERT INTO v4972_ms VALUES ('reach', 'email', round(extract(epoch FROM clock_timestamp() - current_setting('v4972.t0')::timestamptz) * 1000));

-- ── sms ──
SELECT set_config('v4972.t0', clock_timestamp()::text, true) IS NOT NULL AS t0;
SET LOCAL statement_timeout = '8s'; SET LOCAL ROLE service_role;
INSERT INTO v4972_tv(ch, env) SELECT 'sms', public.biz_marketing_combined_quote_candidates_v1('4972f000-0000-4000-8000-000000000001', '4972f300-0000-4000-8000-000000000002');
RESET ROLE; SET LOCAL statement_timeout = 0;
INSERT INTO v4972_ms VALUES ('quote', 'sms', round(extract(epoch FROM clock_timestamp() - current_setting('v4972.t0')::timestamptz) * 1000));
UPDATE v4972_tv SET snap = jsonb_build_object(
      'quoteVersion', 1, 'quoteHash', repeat('a', 64), 'contentHash', repeat('b', 64),
      'quotedAt', now(), 'brandId', env -> 'brandId', 'content', env -> 'content',
      'audienceId', env -> 'audienceId', 'audienceKind', env -> 'audienceKind',
      'audienceVersion', env -> 'audienceVersion', 'selectedCount', env -> 'selectedCount',
      'reachableCount', (SELECT count(*) FROM jsonb_array_elements(env -> 'candidates') x WHERE (x ->> 'allowed')::boolean AND x ->> 'normalizedContact' IS NOT NULL),
      'suppressedCount', (SELECT count(*) FROM jsonb_array_elements(env -> 'candidates') x WHERE NOT (x ->> 'allowed')::boolean AND x ->> 'normalizedContact' IS NOT NULL),
      'unavailableCount', (SELECT count(*) FROM jsonb_array_elements(env -> 'candidates') x WHERE x ->> 'normalizedContact' IS NULL),
      'smsSegments', CASE ch WHEN 'sms' THEN (SELECT count(*) FROM jsonb_array_elements(env -> 'candidates') x WHERE (x ->> 'allowed')::boolean AND x ->> 'normalizedContact' IS NOT NULL) ELSE 0 END,
      'costKind', 'not_metered', 'estimatedCostMinor', NULL, 'currency', NULL,
      'candidates', (SELECT jsonb_agg(x || jsonb_build_object('segments', CASE WHEN ch = 'sms' AND (x ->> 'allowed')::boolean THEN 1 ELSE 0 END,
                        'allocatedCostMinor', NULL, 'rateId', NULL, 'sourceReference', NULL)) FROM jsonb_array_elements(env -> 'candidates') x))
 WHERE ch = 'sms';
SELECT set_config('v4972.t0', clock_timestamp()::text, true) IS NOT NULL AS t0;
SET LOCAL statement_timeout = '8s'; SET LOCAL ROLE service_role;
UPDATE v4972_tv SET confirmed = public.biz_confirm_marketing_combined_send_v1('4972f000-0000-4000-8000-000000000001', '4972f300-0000-4000-8000-000000000002', gen_random_uuid(), snap, now() + interval '1 hour') WHERE ch = 'sms';
RESET ROLE; SET LOCAL statement_timeout = 0;
INSERT INTO v4972_ms VALUES ('confirm', 'sms', round(extract(epoch FROM clock_timestamp() - current_setting('v4972.t0')::timestamptz) * 1000));
SELECT set_config('v4972.t0', clock_timestamp()::text, true) IS NOT NULL AS t0;
SET LOCAL statement_timeout = '8s'; SET LOCAL ROLE service_role;
UPDATE v4972_tv SET sent = public.biz_marketing_combined_send_audience_v1('4972f300-0000-4000-8000-000000000002') WHERE ch = 'sms';
RESET ROLE; SET LOCAL statement_timeout = 0;
INSERT INTO v4972_ms VALUES ('send_audience', 'sms', round(extract(epoch FROM clock_timestamp() - current_setting('v4972.t0')::timestamptz) * 1000));
SELECT set_config('v4972.t0', clock_timestamp()::text, true) IS NOT NULL AS t0;
SET LOCAL statement_timeout = '8s'; SET LOCAL ROLE authenticated;
UPDATE v4972_tv SET reach = public.biz_marketing_combined_audience_reach_v1('4972f000-0000-4000-8000-000000000001', '4972f000-0000-4000-8000-000000000010', '["book","followers","brand_buyers"]'::jsonb, 'sms') WHERE ch = 'sms';
RESET ROLE; SET LOCAL statement_timeout = 0;
INSERT INTO v4972_ms VALUES ('reach', 'sms', round(extract(epoch FROM clock_timestamp() - current_setting('v4972.t0')::timestamptz) * 1000));

DO $a$
DECLARE r record; v_ids integer;
BEGIN
  SELECT count(*) INTO v_ids FROM public.issue_4273_combined_identities('4972f000-0000-4000-8000-000000000010', '["book","followers","brand_buyers"]'::jsonb);
  IF v_ids < 2900 THEN RAISE EXCEPTION '#4972 timing FAIL: only % identities seeded', v_ids; END IF;
  FOR r IN SELECT * FROM v4972_ms ORDER BY ch, step LOOP
    RAISE NOTICE 'TIME: % % % ms', r.ch, r.step, r.ms;
  END LOOP;
  FOR r IN SELECT * FROM v4972_tv LOOP
    IF r.confirmed ->> 'executionId' IS NULL
       OR jsonb_array_length(r.sent -> 'rows') <> r.reach
       OR r.reach <> (SELECT count(*) FROM jsonb_array_elements(r.env -> 'candidates') x
                       WHERE (x ->> 'allowed')::boolean AND x ->> 'normalizedContact' IS NOT NULL)
       OR r.reach < 1000 THEN
      RAISE EXCEPTION '#4972 timing FAIL: % quote / seal / send / reach disagree (% reachable)', r.ch, r.reach;
    END IF;
    RAISE NOTICE 'PASS: % % identities: quote, confirm, send audience and reach each under 8 s; % reachable everywhere', r.ch, v_ids, r.reach;
  END LOOP;
  IF (SELECT count(*) FROM v4972_ms) <> 8 THEN RAISE EXCEPTION '#4972 timing FAIL: a step did not run'; END IF;
END $a$;

ROLLBACK;
