-- #4962 — one owner for "who a Blast to Followers reaches", the Blast list's
-- consent reason, and followers who never finished Explorer sign-up.
-- Runs on the fully applied migration chain. Everything is rolled back.
--
-- MINGLA-INVARIANT: I-4962-FOLLOWERS-REACH-ONE-OWNER | issue #4962 | The People page's "get your Blasts" count (biz_brand_followers_reach_v1.reachable) and the Blast picker's Followers count (biz_marketing_combined_audience_summary_v1.followersTotal) are both private.issue_4962_followers_reach: the distinct people issue_4273_combined_identities seals for a Blast to Followers, Book followers and followers who never finished Explorer sign-up included; in_book (followersAlsoInBook) is how many of them are in the Book, and the People list shows the rest.
-- MINGLA-INVARIANT: I-4962-BLAST-LIST-CONSENT-REASON | issue #4962 | issue_4273_decided_people says per method why a person can or cannot get it (ok, withheld, no_contact, unsubscribed) from the send's own verdict, and the event and brand Blast lists read it from the server, never from client-side order and unsubscribe math.
\set ON_ERROR_STOP on
BEGIN;

UPDATE public.feature_flags SET is_enabled = true
WHERE flag_key IN ('contact_import_v1', 'brand_book_blast_v1', 'manual_contact_groups_v1',
  'brand_circle_followers_v1', 'brand_circle_followers_email_v1', 'brand_circle_followers_sms_v1');

-- The CI image has no GoTrue identities table; verified_account_identifiers
-- reads it when present, so this transaction provides one.
CREATE TABLE IF NOT EXISTS auth.identities(
  user_id uuid NOT NULL, provider text NOT NULL, identity_data jsonb NOT NULL,
  provider_id text NOT NULL);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

-- 01 owner · 02 Ada (follower, signed up) · 03 Wes (web follower who never
-- finished Explorer sign-up: no Book row, no device, an email sign-in only)
-- · 04 Ivy (follower, in the Book) · 05 Pia (private) · 06 Eli (left the
-- circle) · 07 Nia (a signed-in stranger, not on the team).
INSERT INTO auth.users(id) VALUES
  ('49629000-0000-4000-8000-000000000001'), ('49629000-0000-4000-8000-000000000002'),
  ('49629000-0000-4000-8000-000000000003'), ('49629000-0000-4000-8000-000000000004'),
  ('49629000-0000-4000-8000-000000000005'), ('49629000-0000-4000-8000-000000000006'),
  ('49629000-0000-4000-8000-000000000007');
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id) VALUES
  ('49629000-0000-4000-8000-000000000002', 'email', '{"email":"ada-4962@example.test"}', '49629000-0000-4000-8000-000000000002'),
  ('49629000-0000-4000-8000-000000000003', 'email', '{"email":"Wes-4962@Example.test"}', '49629000-0000-4000-8000-000000000003'),
  ('49629000-0000-4000-8000-000000000004', 'email', '{"email":"ivy-4962@example.test"}', '49629000-0000-4000-8000-000000000004');
INSERT INTO public.creator_accounts(id, email) VALUES
  ('49629000-0000-4000-8000-000000000001', 'owner-4962r@example.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at) VALUES
  ('49629000-0000-4000-8000-000000000010', '49629000-0000-4000-8000-000000000001',
   'Harmattan Club 4962r', 'issue-4962r-harmattan', 'USD', now(), now());
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode) VALUES
  ('49629000-0000-4000-8000-000000000002', 'Ada', 'Ada', 'r4962-ada', true, true, 'friends'),
  ('49629000-0000-4000-8000-000000000003', 'Wes', 'Wes', 'r4962-wes', true, false, 'friends'),
  ('49629000-0000-4000-8000-000000000004', 'Ivy', 'Ivy', 'r4962-ivy', true, true, 'friends'),
  ('49629000-0000-4000-8000-000000000005', 'Pia', 'Pia', 'r4962-pia', true, true, 'private'),
  ('49629000-0000-4000-8000-000000000006', 'Eli', 'Eli', 'r4962-eli', true, true, 'friends');
INSERT INTO public.brand_follows(user_id, brand_id)
SELECT u::uuid, '49629000-0000-4000-8000-000000000010' FROM unnest(ARRAY[
  '49629000-0000-4000-8000-000000000002', '49629000-0000-4000-8000-000000000003',
  '49629000-0000-4000-8000-000000000004', '49629000-0000-4000-8000-000000000005',
  '49629000-0000-4000-8000-000000000006']) u;
INSERT INTO public.brand_circle_exits(brand_id, user_id, visibility_exited_at, delivery_exited_at)
VALUES ('49629000-0000-4000-8000-000000000010', '49629000-0000-4000-8000-000000000006', now(), now());

-- Book: Ivy (follower) · Oki (email, OK) · Wil (said no to marketing) · Nod
-- (no email or phone) · Uma (unsubscribed from this brand).
INSERT INTO public.brand_people(id, brand_id, linked_user_id, display_name, record_status) VALUES
  ('49629000-2000-4000-8000-000000000001', '49629000-0000-4000-8000-000000000010', '49629000-0000-4000-8000-000000000004', 'Ivy Book', 'active'),
  ('49629000-2000-4000-8000-000000000002', '49629000-0000-4000-8000-000000000010', NULL, 'Oki Book', 'active'),
  ('49629000-2000-4000-8000-000000000003', '49629000-0000-4000-8000-000000000010', NULL, 'Wil Book', 'active'),
  ('49629000-2000-4000-8000-000000000004', '49629000-0000-4000-8000-000000000010', NULL, 'Nod Book', 'active'),
  ('49629000-2000-4000-8000-000000000005', '49629000-0000-4000-8000-000000000010', NULL, 'Uma Book', 'active');
INSERT INTO public.brand_person_contact_methods(brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state, marketing_consent_state) VALUES
  ('49629000-0000-4000-8000-000000000010', '49629000-2000-4000-8000-000000000002', 'email', 'oki-4962@example.test', 'brand_owned', true, true, 'active', 'unknown'),
  ('49629000-0000-4000-8000-000000000010', '49629000-2000-4000-8000-000000000003', 'email', 'wil-4962@example.test', 'brand_owned', true, true, 'active', 'withheld'),
  ('49629000-0000-4000-8000-000000000010', '49629000-2000-4000-8000-000000000005', 'email', 'uma-4962@example.test', 'brand_owned', true, true, 'active', 'unknown');
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, brand_id)
VALUES ('uma-4962@example.test', 'email', 'brand', '49629000-0000-4000-8000-000000000010');

-- Buyers: Oki (OK), Wil (said no in the Book), Uma (unsubscribed), Bo (two
-- orders, a phone, OK).
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme) VALUES
  ('49629000-1000-4000-8000-000000000001', '49629000-0000-4000-8000-000000000010', '49629000-0000-4000-8000-000000000001',
   'Harmattan Night', 'r4962-night', 'event', 'scheduled', 'public', 'UTC', '{}'::jsonb);
INSERT INTO public.orders(id, event_id, buyer_email, buyer_phone_e164, buyer_name, total_cents, currency, payment_status, source, created_at) VALUES
  ('49629000-1100-4000-8000-000000000001', '49629000-1000-4000-8000-000000000001', 'oki-4962@example.test', NULL, 'Oki Buyer', 1000, 'USD', 'paid', 'legacy', now() - interval '3 days'),
  ('49629000-1100-4000-8000-000000000002', '49629000-1000-4000-8000-000000000001', 'wil-4962@example.test', NULL, 'Wil Buyer', 1000, 'USD', 'paid', 'legacy', now() - interval '3 days'),
  ('49629000-1100-4000-8000-000000000003', '49629000-1000-4000-8000-000000000001', 'uma-4962@example.test', NULL, 'Uma Buyer', 1000, 'USD', 'paid', 'legacy', now() - interval '3 days'),
  ('49629000-1100-4000-8000-000000000004', '49629000-1000-4000-8000-000000000001', 'bo-4962@example.test', '+12025550444', 'Bo Buyer', 1500, 'USD', 'paid', 'legacy', now() - interval '2 days'),
  ('49629000-1100-4000-8000-000000000005', '49629000-1000-4000-8000-000000000001', 'BO-4962@example.test', '+12025550444', 'Bo Buyer', 2500, 'USD', 'paid', 'legacy', now() - interval '1 day');

-- ── Rework (tester FAIL): Book followers who are banned or deleted, and the
-- buyer cases the set-based brand roster must decide exactly as
-- issue_4273_decided_people does.
-- 20 Ban (banned, in the Book) · 21 Gon (auth-deleted, in the Book) · 22 Tim
-- (event manager on the team, blocks Hal) · 23 Hal (buyer account, muted
-- follow) · 24 Ike (buyer account the owner blocked) · 25 Kas (another account
-- holding Kai's email, marketing email off) · 26 Max (buyer account, marketing
-- email off).
INSERT INTO auth.users(id, banned_until, deleted_at) VALUES
  ('49629000-0000-4000-8000-000000000020', now() + interval '30 days', NULL),
  ('49629000-0000-4000-8000-000000000021', NULL, now() - interval '1 day'),
  ('49629000-0000-4000-8000-000000000022', NULL, NULL),
  ('49629000-0000-4000-8000-000000000023', NULL, NULL),
  ('49629000-0000-4000-8000-000000000024', NULL, NULL),
  ('49629000-0000-4000-8000-000000000025', NULL, NULL),
  ('49629000-0000-4000-8000-000000000026', NULL, NULL);
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id) VALUES
  ('49629000-0000-4000-8000-000000000020', 'email', '{"email":"ban-4962@example.test"}', '49629000-0000-4000-8000-000000000020'),
  ('49629000-0000-4000-8000-000000000021', 'email', '{"email":"gon-4962@example.test"}', '49629000-0000-4000-8000-000000000021'),
  ('49629000-0000-4000-8000-000000000025', 'email', '{"email":"kai-4962@example.test"}', '49629000-0000-4000-8000-000000000025'),
  ('49629000-0000-4000-8000-000000000023', 'email', '{"email":"hal-4962@example.test"}', '49629000-0000-4000-8000-000000000023'),
  ('49629000-0000-4000-8000-000000000024', 'email', '{"email":"ike-4962@example.test"}', '49629000-0000-4000-8000-000000000024'),
  ('49629000-0000-4000-8000-000000000026', 'email', '{"email":"max-4962@example.test"}', '49629000-0000-4000-8000-000000000026');
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode) VALUES
  ('49629000-0000-4000-8000-000000000020', 'Ban', 'Ban', 'r4962-ban', true, true, 'friends'),
  ('49629000-0000-4000-8000-000000000021', 'Gon', 'Gon', 'r4962-gon', true, true, 'friends'),
  ('49629000-0000-4000-8000-000000000023', 'Hal', 'Hal', 'r4962-hal', true, true, 'private'),
  ('49629000-0000-4000-8000-000000000024', 'Ike', 'Ike', 'r4962-ike', true, true, 'friends'),
  ('49629000-0000-4000-8000-000000000025', 'Kas', 'Kas', 'r4962-kas', true, true, 'friends'),
  ('49629000-0000-4000-8000-000000000026', 'Max', 'Max', 'r4962-max', true, true, 'friends');
INSERT INTO public.brand_follows(user_id, brand_id, muted_until) VALUES
  ('49629000-0000-4000-8000-000000000020', '49629000-0000-4000-8000-000000000010', NULL),
  ('49629000-0000-4000-8000-000000000021', '49629000-0000-4000-8000-000000000010', NULL),
  ('49629000-0000-4000-8000-000000000023', '49629000-0000-4000-8000-000000000010', 'infinity');
INSERT INTO public.brand_people(id, brand_id, linked_user_id, display_name, record_status) VALUES
  ('49629000-2000-4000-8000-000000000020', '49629000-0000-4000-8000-000000000010', '49629000-0000-4000-8000-000000000020', 'Ban Book', 'active'),
  ('49629000-2000-4000-8000-000000000021', '49629000-0000-4000-8000-000000000010', '49629000-0000-4000-8000-000000000021', 'Gon Book', 'active');
INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at) VALUES
  ('49629000-0000-4000-8000-000000000010', '49629000-0000-4000-8000-000000000022', 'event_manager', now());
INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES
  ('49629000-0000-4000-8000-000000000022', '49629000-0000-4000-8000-000000000023'),
  ('49629000-0000-4000-8000-000000000001', '49629000-0000-4000-8000-000000000024');
INSERT INTO public.notification_channel_prefs(user_id, category_key, channel, enabled) VALUES
  ('49629000-0000-4000-8000-000000000025', 'marketing_blast', 'email', false),
  ('49629000-0000-4000-8000-000000000026', 'marketing_blast', 'email', false);
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme, deleted_at) VALUES
  ('49629000-1000-4000-8000-000000000002', '49629000-0000-4000-8000-000000000010', '49629000-0000-4000-8000-000000000001',
   'Deleted Night', 'r4962-deleted', 'event', 'scheduled', 'public', 'UTC', '{}'::jsonb, now());
-- Gus (phone said STOP) · Hal (muted follow) · Ike (blocked by the owner) · Jo
-- (unsubscribed everywhere) · Kai (another account holding the email said no)
-- · Lu (an older phone said STOP) · Max (marketing email off) · Ned and Nia
-- (one phone, two emails) · Pat (unsubscribed from the owner's account) · Old
-- (only bought for a deleted event).
-- The account-ownership proof (#4063) is not under test: the buyer accounts
-- here stand in for accounts that proved these emails.
ALTER TABLE public.orders DISABLE TRIGGER trg_orders_a4063_owner_and_arm;
INSERT INTO public.orders(id, event_id, buyer_email, buyer_phone_e164, buyer_name, buyer_user_id, total_cents, currency, payment_status, source, created_at) VALUES
  ('49629000-1100-4000-8000-000000000011', '49629000-1000-4000-8000-000000000001', 'gus-4962@example.test', '+12025550501', 'Gus Buyer', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-000000000012', '49629000-1000-4000-8000-000000000001', 'hal-4962@example.test', NULL, 'Hal Buyer', '49629000-0000-4000-8000-000000000023', 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-000000000013', '49629000-1000-4000-8000-000000000001', 'ike-4962@example.test', NULL, 'Ike Buyer', '49629000-0000-4000-8000-000000000024', 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-000000000014', '49629000-1000-4000-8000-000000000001', 'jo-4962@example.test', '+12025550502', 'Jo Buyer', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-000000000015', '49629000-1000-4000-8000-000000000001', 'kai-4962@example.test', NULL, 'Kai Buyer', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-000000000016', '49629000-1000-4000-8000-000000000001', 'lu-4962@example.test', '+12025550601', 'Lu Buyer', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '6 days'),
  ('49629000-1100-4000-8000-000000000017', '49629000-1000-4000-8000-000000000001', 'lu-4962@example.test', '+12025550602', 'Lu Buyer', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-000000000018', '49629000-1000-4000-8000-000000000001', 'max-4962@example.test', NULL, 'Max Buyer', '49629000-0000-4000-8000-000000000026', 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-000000000019', '49629000-1000-4000-8000-000000000001', 'ned-4962@example.test', '+12025550701', 'Ned Buyer', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-00000000001a', '49629000-1000-4000-8000-000000000001', 'nia-4962@example.test', '+12025550701', 'Nia Buyer', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-00000000001b', '49629000-1000-4000-8000-000000000001', 'pat-4962@example.test', NULL, 'Pat Buyer', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '5 days'),
  ('49629000-1100-4000-8000-00000000001c', '49629000-1000-4000-8000-000000000002', 'old-4962@example.test', NULL, 'Old Buyer', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '5 days');
ALTER TABLE public.orders ENABLE TRIGGER trg_orders_a4063_owner_and_arm;
INSERT INTO public.channel_suppressions(user_id, contact, channel, scope, reason) VALUES
  (NULL, '+12025550501', 'sms', 'marketing', 'stop_keyword'),
  (NULL, '+12025550601', 'sms', 'marketing', 'stop_keyword');
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, brand_id, account_id) VALUES
  ('jo-4962@example.test', 'all', 'global', NULL, NULL),
  ('pat-4962@example.test', 'email', 'account', NULL, '49629000-0000-4000-8000-000000000001');

-- ── P2 (Seth, 19 Dec 2026): a second brand whose followers test "refused on
-- every method". 30 Bok (blocked the owner) · 31 Glo (unsubscribed from
-- everything) · 32 Non (no email, no phone, no device) · 33 Smo (SMS said
-- STOP, email fine) · 34 Pus (no email or phone, an app that reported a device).
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at) VALUES
  ('49629000-0000-4000-8000-000000000011', '49629000-0000-4000-8000-000000000001',
   'Lantern Room 4962r', 'issue-4962r-lantern', 'USD', now(), now());
INSERT INTO auth.users(id) VALUES
  ('49629000-0000-4000-8000-000000000030'), ('49629000-0000-4000-8000-000000000031'),
  ('49629000-0000-4000-8000-000000000032'), ('49629000-0000-4000-8000-000000000033'),
  ('49629000-0000-4000-8000-000000000034');
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id) VALUES
  ('49629000-0000-4000-8000-000000000030', 'email', '{"email":"bok-4962@example.test"}', '49629000-0000-4000-8000-000000000030'),
  ('49629000-0000-4000-8000-000000000031', 'email', '{"email":"glo-4962@example.test"}', '49629000-0000-4000-8000-000000000031'),
  ('49629000-0000-4000-8000-000000000033', 'email', '{"email":"smo-4962@example.test"}', '49629000-0000-4000-8000-000000000033');
INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES
  ('49629000-0000-4000-8000-000000000033', '+12025550801');
INSERT INTO public.channel_suppressions(user_id, contact, channel, scope, reason) VALUES
  (NULL, '+12025550801', 'sms', 'marketing', 'stop_keyword');
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope) VALUES
  ('glo-4962@example.test', 'all', 'global');
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode)
SELECT u.id::uuid, n, n, 'r4962-' || lower(n), true, true, 'friends'
  FROM (VALUES ('49629000-0000-4000-8000-000000000030', 'Bok'), ('49629000-0000-4000-8000-000000000031', 'Glo'),
               ('49629000-0000-4000-8000-000000000032', 'Non'), ('49629000-0000-4000-8000-000000000033', 'Smo'),
               ('49629000-0000-4000-8000-000000000034', 'Pus')) u(id, n);
INSERT INTO public.brand_follows(user_id, brand_id)
SELECT u::uuid, '49629000-0000-4000-8000-000000000011' FROM unnest(ARRAY[
  '49629000-0000-4000-8000-000000000030', '49629000-0000-4000-8000-000000000031',
  '49629000-0000-4000-8000-000000000032', '49629000-0000-4000-8000-000000000033',
  '49629000-0000-4000-8000-000000000034']) u;
INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES
  ('49629000-0000-4000-8000-000000000030', '49629000-0000-4000-8000-000000000001');
INSERT INTO public.brand_form_push_capable(user_id, platform, app_version, screen_version, last_seen_at) VALUES
  ('49629000-0000-4000-8000-000000000034', 'ios', '1.3.1', 1, now());
SELECT public.issue_1777_refresh_brand_reach('49629000-0000-4000-8000-000000000011', 'follower');

SELECT public.issue_1777_refresh_brand_reach('49629000-0000-4000-8000-000000000010', 'follower');
SELECT set_config('request.jwt.claim.sub', '49629000-0000-4000-8000-000000000001', true);

CREATE FUNCTION pg_temp.r4962_snapshot(p_envelope jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'quoteVersion', 1, 'quoteHash', repeat('a', 64), 'contentHash', repeat('b', 64),
    'quotedAt', now(), 'brandId', p_envelope -> 'brandId', 'content', p_envelope -> 'content',
    'audienceId', p_envelope -> 'audienceId', 'audienceKind', p_envelope -> 'audienceKind',
    'audienceVersion', p_envelope -> 'audienceVersion', 'selectedCount', p_envelope -> 'selectedCount',
    'reachableCount', (SELECT count(*) FROM jsonb_array_elements(p_envelope -> 'candidates') x
                        WHERE (x ->> 'allowed')::boolean AND x ->> 'normalizedContact' IS NOT NULL),
    'suppressedCount', (SELECT count(*) FROM jsonb_array_elements(p_envelope -> 'candidates') x
                         WHERE NOT (x ->> 'allowed')::boolean AND x ->> 'normalizedContact' IS NOT NULL),
    'unavailableCount', (SELECT count(*) FROM jsonb_array_elements(p_envelope -> 'candidates') x
                          WHERE x ->> 'normalizedContact' IS NULL),
    'smsSegments', 0, 'costKind', 'not_metered', 'estimatedCostMinor', NULL, 'currency', NULL,
    'candidates', p_envelope -> 'candidates')
$f$;

DO $cases$
DECLARE
  v_owner uuid := '49629000-0000-4000-8000-000000000001';
  v_brand uuid := '49629000-0000-4000-8000-000000000010';
  v_wes uuid := '49629000-0000-4000-8000-000000000003';
  v_reach jsonb; v_summary jsonb; v_circle jsonb; v_sealed integer; v_book_set integer;
  v_audience jsonb; v_env jsonb; v_confirm jsonb; v_send jsonb; v_roster jsonb; v_row jsonb;
  v_campaign uuid := '49629000-3000-4000-8000-000000000001';
BEGIN
  -- R-01 The send set: Ada, Wes (never finished sign-up) and Ivy (in the Book).
  -- Pia is private and Eli left the circle.
  SELECT count(DISTINCT i.user_id),
         count(DISTINCT i.user_id) FILTER (WHERE i.user_id = '49629000-0000-4000-8000-000000000004')
    INTO v_sealed, v_book_set
    FROM public.issue_4273_combined_identities(v_brand, '["followers"]'::jsonb) i;
  IF v_sealed <> 3 OR v_book_set <> 1
     OR NOT EXISTS (SELECT 1 FROM public.issue_4273_combined_identities(v_brand, '["followers"]'::jsonb) i WHERE i.user_id = v_wes) THEN
    RAISE EXCEPTION 'R-01 FAIL: send set % (book %)', v_sealed, v_book_set;
  END IF;

  -- R-02 The People page reads the same set: followers (every countable follow),
  -- reachable (the send set) and in_book.
  v_reach := public.biz_brand_followers_reach_v1(v_brand);
  IF (v_reach ->> 'reachable')::int IS DISTINCT FROM v_sealed
     OR (v_reach ->> 'in_book')::int IS DISTINCT FROM 1
     OR (v_reach ->> 'followers')::int IS DISTINCT FROM (public.biz_brand_follower_summary_v1(v_brand) ->> 'total')::int
     OR (v_reach ->> 'followers')::int < (v_reach ->> 'reachable')::int THEN
    RAISE EXCEPTION 'R-02 FAIL: %', v_reach;
  END IF;

  -- R-03 The picker's Followers count is the same number (one owner).
  v_summary := public.biz_marketing_combined_audience_summary_v1(v_owner, v_brand, '[]'::jsonb);
  IF (v_summary ->> 'followersTotal')::int IS DISTINCT FROM (v_reach ->> 'reachable')::int
     OR (v_summary ->> 'followersAlsoInBook')::int IS DISTINCT FROM (v_reach ->> 'in_book')::int THEN
    RAISE EXCEPTION 'R-03 FAIL: % vs %', v_summary, v_reach;
  END IF;

  -- R-04 The People list shows the followers outside the Book: reachable - in_book.
  v_circle := public.get_brand_circle_reach(v_brand, 'follower', NULL, 50);
  IF (v_circle -> 'counts' ->> 'followers')::int IS DISTINCT FROM
       (v_reach ->> 'reachable')::int - (v_reach ->> 'in_book')::int THEN
    RAISE EXCEPTION 'R-04 FAIL: % vs %', v_circle -> 'counts', v_reach;
  END IF;

  -- R-05 (C.2 proof) Wes's account email resolves through the send's own
  -- path: decided, quoted, sealed, and handed to the sender as raw_email.
  IF NOT EXISTS (SELECT 1 FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'email') d
                  WHERE d.user_id = v_wes AND d.allowed AND d.normalized_contact = 'wes-4962@example.test'
                    AND d.consent_reason = 'ok') THEN
    RAISE EXCEPTION 'R-05 FAIL: Wes not decided reachable by email';
  END IF;
  v_audience := public.biz_get_or_create_marketing_combined_audience_v1(v_owner, v_brand, '["followers"]'::jsonb);
  INSERT INTO public.marketing_campaigns(id, account_id, brand_id, audience_id, name, channel, channel_payload, status)
  VALUES (v_campaign, v_owner, v_brand, (v_audience ->> 'audienceId')::uuid, 'Followers email', 'email',
    '{"kind":"email","subject":"Hi","body_html":"Hi","body_text":"Hi"}', 'draft');
  v_env := public.biz_marketing_combined_quote_candidates_v1(v_owner, v_campaign);
  v_confirm := public.biz_confirm_marketing_combined_send_v1(v_owner, v_campaign,
    '49629000-4000-4000-8000-000000000001', pg_temp.r4962_snapshot(v_env), now() + interval '1 hour');
  v_send := public.biz_marketing_combined_send_audience_v1(v_campaign);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_send -> 'rows') x
                  WHERE x ->> 'raw_email' = 'wes-4962@example.test')
     OR jsonb_array_length(v_send -> 'rows') <> (v_reach ->> 'reachable')::int THEN
    RAISE EXCEPTION 'R-05 FAIL: send audience %', v_send;
  END IF;

  -- R-06 Each method says why: Oki ok, Wil withheld, Nod no contact, Uma unsubscribed.
  IF (SELECT jsonb_object_agg(bp.display_name, d.consent_reason)
        FROM public.issue_4273_decided_people(v_owner, v_brand, '["book"]'::jsonb, 'email') d
        JOIN public.brand_people bp ON bp.id = d.brand_person_id
       WHERE bp.display_name IN ('Oki Book', 'Wil Book', 'Nod Book', 'Uma Book'))
     IS DISTINCT FROM '{"Oki Book":"ok","Wil Book":"withheld","Nod Book":"no_contact","Uma Book":"unsubscribed"}'::jsonb THEN
    RAISE EXCEPTION 'R-06 FAIL: %', (SELECT jsonb_agg(d) FROM public.issue_4273_decided_people(v_owner, v_brand, '["book"]'::jsonb, 'email') d);
  END IF;

  -- R-07 The brand Blast list reads the send verdict: Bo once (two orders),
  -- Wil said no in the Book, Uma unsubscribed; nobody here has a usable phone but Bo.
  v_roster := public.biz_marketing_brand_roster_v1(v_brand);
  IF jsonb_array_length(v_roster -> 'rows') < 4 THEN
    RAISE EXCEPTION 'R-07 FAIL: rows %', v_roster;
  END IF;
  SELECT x INTO v_row FROM jsonb_array_elements(v_roster -> 'rows') x WHERE x ->> 'key' = 'bo-4962@example.test';
  IF (v_row ->> 'orderCount')::int <> 2 OR (v_row ->> 'totalSpendMinor')::int <> 4000
     OR v_row ->> 'emailReason' <> 'ok' OR v_row ->> 'smsReason' <> 'ok' OR (v_row ->> 'emailOk')::boolean IS NOT TRUE
     OR v_roster -> 'rows' -> 0 ->> 'key' <> 'bo-4962@example.test' THEN
    RAISE EXCEPTION 'R-07 FAIL: Bo %', v_roster;
  END IF;
  IF NOT (v_roster -> 'rows' @> '[{"key":"wil-4962@example.test","emailReason":"withheld","emailOk":false,"smsReason":"no_contact"},
          {"key":"uma-4962@example.test","emailReason":"unsubscribed","emailOk":false},
          {"key":"oki-4962@example.test","emailReason":"ok","emailOk":true}]'::jsonb) THEN
    RAISE EXCEPTION 'R-07 FAIL: reasons %', v_roster;
  END IF;

  -- R-08 The event roster carries the same reasons.
  v_roster := public.biz_marketing_event_roster_v1(v_owner, v_brand, '49629000-1000-4000-8000-000000000001');
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_roster -> 'rows') x
                  WHERE x ->> 'email' = 'wil-4962@example.test' AND x ->> 'emailReason' = 'withheld')
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_roster -> 'rows') x
                     WHERE x ->> 'email' = 'oki-4962@example.test' AND x ->> 'emailReason' = 'ok') THEN
    RAISE EXCEPTION 'R-08 FAIL: %', v_roster;
  END IF;

  -- R-09 A signed-in stranger cannot read either new answer.
  PERFORM set_config('request.jwt.claim.sub', '49629000-0000-4000-8000-000000000007', true);
  BEGIN
    PERFORM public.biz_brand_followers_reach_v1(v_brand);
    RAISE EXCEPTION 'R-09 FAIL: stranger read the follower reach';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.biz_marketing_brand_roster_v1(v_brand);
    RAISE EXCEPTION 'R-09 FAIL: stranger read the brand roster';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
END;
$cases$;

-- R-12 Banned and auth-deleted Book followers are neither counted nor sent to
-- (one eligibility rule for the snapshot and the in-Book branch).
DO $banned$
DECLARE
  v_brand uuid := '49629000-0000-4000-8000-000000000010';
  v_owner uuid := '49629000-0000-4000-8000-000000000001';
BEGIN
  IF EXISTS (SELECT 1 FROM public.issue_4273_combined_identities(v_brand, '["followers"]'::jsonb) i
              WHERE i.user_id IN ('49629000-0000-4000-8000-000000000020', '49629000-0000-4000-8000-000000000021')) THEN
    RAISE EXCEPTION 'R-12 FAIL: banned or deleted Book follower in the follower set';
  END IF;
  IF (public.biz_brand_followers_reach_v1(v_brand) ->> 'reachable')::int <> 3
     OR (public.biz_brand_followers_reach_v1(v_brand) ->> 'in_book')::int <> 1 THEN
    RAISE EXCEPTION 'R-12 FAIL: count %', public.biz_brand_followers_reach_v1(v_brand);
  END IF;
  IF EXISTS (SELECT 1 FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'email') d
              WHERE d.normalized_contact IN ('ban-4962@example.test', 'gon-4962@example.test')) THEN
    RAISE EXCEPTION 'R-12 FAIL: banned or deleted Book follower decided for email';
  END IF;
END;
$banned$;

-- R-13 The set-based roster rule equals decided_people, row for row, on every
-- buyer case, for both methods; and the fixture covers every reason.
DO $same_rule$
DECLARE
  v_brand uuid := '49629000-0000-4000-8000-000000000010';
  v_owner uuid := '49629000-0000-4000-8000-000000000001';
  v_ch text; v_diff jsonb; v_rows integer; v_actor uuid;
BEGIN
  -- Both sides: the owner, and a team member who blocks one buyer (Tim blocks Hal).
  FOREACH v_actor IN ARRAY ARRAY[v_owner, '49629000-0000-4000-8000-000000000022'::uuid] LOOP
  FOREACH v_ch IN ARRAY ARRAY['email', 'sms'] LOOP
    WITH owner_rule AS (
      SELECT d.person_key, d.normalized_contact, d.allowed, d.consent_reason
        FROM public.issue_4273_decided_people(v_actor, v_brand, '["brand_buyers"]'::jsonb, v_ch) d
    ), fast AS (
      SELECT r.person_key, r.normalized_contact, r.allowed, r.consent_reason
        FROM private.issue_4962_buyer_reasons(v_brand, v_actor) r WHERE r.channel = v_ch
    )
    SELECT jsonb_build_object(
      'onlyDecided', (SELECT jsonb_agg(x) FROM (SELECT * FROM owner_rule EXCEPT SELECT * FROM fast) x),
      'onlyFast', (SELECT jsonb_agg(x) FROM (SELECT * FROM fast EXCEPT SELECT * FROM owner_rule) x)),
      (SELECT count(*) FROM owner_rule)
      INTO v_diff, v_rows;
    IF v_diff ->> 'onlyDecided' IS NOT NULL OR v_diff ->> 'onlyFast' IS NOT NULL OR v_rows < 10 THEN
      RAISE EXCEPTION 'R-13 FAIL (%, %): % rows, diff %', v_actor, v_ch, v_rows, v_diff;
    END IF;
  END LOOP;
  END LOOP;
  IF (SELECT count(DISTINCT r.consent_reason) FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r) <> 4
     OR EXISTS (SELECT 1 FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r
                 WHERE r.normalized_contact IN ('ike-4962@example.test')) THEN
    RAISE EXCEPTION 'R-13 FAIL: coverage %', (SELECT jsonb_agg(r) FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r);
  END IF;
  -- The cases decided the way the send does.
  IF NOT EXISTS (SELECT 1 FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r WHERE r.channel = 'sms' AND r.normalized_contact = '+12025550501' AND r.consent_reason = 'unsubscribed')
     OR NOT EXISTS (SELECT 1 FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r WHERE r.channel = 'sms' AND r.normalized_contact = '+12025550602' AND NOT r.allowed)
     OR NOT EXISTS (SELECT 1 FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r WHERE r.channel = 'email' AND r.normalized_contact = 'kai-4962@example.test' AND NOT r.allowed)
     OR NOT EXISTS (SELECT 1 FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r WHERE r.channel = 'email' AND r.normalized_contact = 'max-4962@example.test' AND NOT r.allowed)
     OR NOT EXISTS (SELECT 1 FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r WHERE r.channel = 'email' AND r.normalized_contact = 'pat-4962@example.test' AND NOT r.allowed)
     OR NOT EXISTS (SELECT 1 FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r WHERE r.channel = 'email' AND r.normalized_contact = 'hal-4962@example.test' AND NOT r.allowed)
     OR NOT EXISTS (SELECT 1 FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r WHERE r.channel = 'email' AND r.normalized_contact = 'gus-4962@example.test' AND r.allowed) THEN
    RAISE EXCEPTION 'R-13 FAIL: cases %', (SELECT jsonb_agg(r) FROM private.issue_4962_buyer_reasons(v_brand, v_owner) r);
  END IF;
END;
$same_rule$;

-- R-14 The brand roster: buyers of deleted events are left out (orders RLS
-- hides them), and every team member sees the same lines (the brand owner's
-- side, never the viewer's blocks).
DO $roster$
DECLARE
  v_brand uuid := '49629000-0000-4000-8000-000000000010';
  v_owner_view jsonb; v_tim_view jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '49629000-0000-4000-8000-000000000001', true);
  v_owner_view := public.biz_marketing_brand_roster_v1(v_brand);
  PERFORM set_config('request.jwt.claim.sub', '49629000-0000-4000-8000-000000000022', true);
  v_tim_view := public.biz_marketing_brand_roster_v1(v_brand);
  PERFORM set_config('request.jwt.claim.sub', '49629000-0000-4000-8000-000000000001', true);
  IF v_owner_view IS DISTINCT FROM v_tim_view THEN
    RAISE EXCEPTION 'R-14 FAIL: lines depend on the viewer % vs %', v_owner_view, v_tim_view;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_owner_view -> 'rows') x WHERE x ->> 'email' = 'old-4962@example.test') THEN
    RAISE EXCEPTION 'R-14 FAIL: buyer of a deleted event listed';
  END IF;
  IF NOT (v_owner_view -> 'rows' @> '[{"email":"hal-4962@example.test","emailOk":false}]'::jsonb) THEN
    RAISE EXCEPTION 'R-14 FAIL: Hal %', v_owner_view;
  END IF;
END;
$roster$;

-- R-15 The brand roster's order totals are each person's paid and
-- part-refunded orders on live events, by any of their emails: the count, the
-- spend, and the newest order's currency, time and event.
DO $totals$
DECLARE
  v_brand uuid := '49629000-0000-4000-8000-000000000010';
  v_got jsonb; v_want jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '49629000-0000-4000-8000-000000000001', true);
  SELECT jsonb_object_agg(x ->> 'key', jsonb_build_array(x -> 'orderCount', x -> 'totalSpendMinor', x -> 'currency', x -> 'lastAt', x -> 'lastEventId'))
    INTO v_got FROM jsonb_array_elements(public.biz_marketing_brand_roster_v1(v_brand) -> 'rows') x;
  WITH people AS (
    SELECT i.person_key, array_agg(DISTINCT i.buyer_email) FILTER (WHERE i.buyer_email IS NOT NULL) AS emails
      FROM public.issue_4273_combined_identities(v_brand, '["brand_buyers"]'::jsonb) i
     WHERE i.subject = 'buyer' GROUP BY i.person_key
  ), t AS (
    SELECT p.emails[1] AS key, count(*) AS n, sum(o.total_cents) AS spend,
      (array_agg(o.currency ORDER BY o.created_at DESC, o.id))[1] AS cur,
      (array_agg(COALESCE(o.confirmed_at, o.created_at) ORDER BY o.created_at DESC, o.id))[1] AS at,
      (array_agg(o.event_id ORDER BY o.created_at DESC, o.id))[1] AS ev
      FROM people p
      JOIN public.orders o ON lower(btrim(o.buyer_email)) = ANY(p.emails)
      JOIN public.events e ON e.id = o.event_id AND e.brand_id = v_brand AND e.deleted_at IS NULL
     WHERE o.payment_status IN ('paid', 'partial_refund')
     GROUP BY p.person_key, p.emails[1]
  )
  SELECT jsonb_object_agg(t.key, jsonb_build_array(t.n, t.spend, t.cur, to_jsonb(t.at), t.ev)) INTO v_want FROM t;
  IF v_got IS DISTINCT FROM v_want OR (v_got -> 'bo-4962@example.test' ->> 0)::int <> 2
     OR (v_got -> 'bo-4962@example.test' ->> 1)::int <> 4000 THEN
    RAISE EXCEPTION 'R-15 FAIL: got % want %', v_got, v_want;
  END IF;
END;
$totals$;

-- R-16 The event roster reads the same for every team member: judged from the
-- brand owner's side, never the viewer's blocks (Tim blocks Hal).
DO $event_roster$
DECLARE
  v_brand uuid := '49629000-0000-4000-8000-000000000010';
  v_event uuid := '49629000-1000-4000-8000-000000000001';
  v_owner_view jsonb; v_tim_view jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '49629000-0000-4000-8000-000000000001', true);
  v_owner_view := public.biz_marketing_event_roster_v1('49629000-0000-4000-8000-000000000001', v_brand, v_event);
  PERFORM set_config('request.jwt.claim.sub', '49629000-0000-4000-8000-000000000022', true);
  v_tim_view := public.biz_marketing_event_roster_v1('49629000-0000-4000-8000-000000000022', v_brand, v_event);
  PERFORM set_config('request.jwt.claim.sub', '49629000-0000-4000-8000-000000000001', true);
  IF v_owner_view IS DISTINCT FROM v_tim_view
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_owner_view -> 'rows') x WHERE x ->> 'email' = 'hal-4962@example.test') THEN
    RAISE EXCEPTION 'R-16 FAIL: % vs %', v_owner_view, v_tim_view;
  END IF;
END;
$event_roster$;

-- R-17 "get your Blasts" leaves out followers the send refuses on every
-- method: Bok (blocked the sender), Glo (unsubscribed from everything) and Non
-- (no contact, no device) are out; Smo (SMS refused, email fine) and Pus (push
-- with a device) stay. Both surfaces agree.
DO $refused$
DECLARE
  v_brand uuid := '49629000-0000-4000-8000-000000000011';
  v_owner uuid := '49629000-0000-4000-8000-000000000001';
  v_reach jsonb; v_summary jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  IF (SELECT count(DISTINCT i.user_id) FROM public.issue_4273_combined_identities(v_brand, '["followers"]'::jsonb) i) <> 5 THEN
    RAISE EXCEPTION 'R-17 FAIL: follower set';
  END IF;
  v_reach := public.biz_brand_followers_reach_v1(v_brand);
  v_summary := public.biz_marketing_combined_audience_summary_v1(v_owner, v_brand, '[]'::jsonb);
  IF (v_reach ->> 'reachable')::int <> 2 OR (v_reach ->> 'in_book')::int <> 0
     OR (v_summary ->> 'followersTotal')::int <> 2 OR (v_summary ->> 'followersAlsoInBook')::int <> 0
     OR (v_reach ->> 'followers')::int <> 5 THEN
    RAISE EXCEPTION 'R-17 FAIL: % / %', v_reach, v_summary;
  END IF;
  -- Smo: refused on SMS, allowed on email.
  IF NOT EXISTS (SELECT 1 FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'sms') d
                  WHERE d.user_id = '49629000-0000-4000-8000-000000000033' AND NOT d.allowed)
     OR NOT EXISTS (SELECT 1 FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'email') d
                     WHERE d.user_id = '49629000-0000-4000-8000-000000000033' AND d.allowed) THEN
    RAISE EXCEPTION 'R-17 FAIL: Smo';
  END IF;
END;
$refused$;

-- R-18 One rule: for followers, the set-based reasons equal decided_people
-- (email and SMS), and the set-based push rule equals
-- issue_3682_campaign_push_reason for every follower the sender has not
-- blocked, on both brands.
DO $same_follower_rule$
DECLARE
  v_owner uuid := '49629000-0000-4000-8000-000000000001';
  v_brand uuid; v_ch text; v_diff jsonb;
BEGIN
  FOREACH v_brand IN ARRAY ARRAY['49629000-0000-4000-8000-000000000010'::uuid, '49629000-0000-4000-8000-000000000011'::uuid] LOOP
    FOREACH v_ch IN ARRAY ARRAY['email', 'sms'] LOOP
      WITH a AS (
        SELECT d.person_key, d.user_id, d.normalized_contact, d.allowed, d.consent_reason
          FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, v_ch) d
      ), b AS (
        SELECT r.person_key, r.user_id, r.normalized_contact, r.allowed, r.consent_reason
          FROM private.issue_4962_send_reasons(v_brand, v_owner, 'followers') r WHERE r.channel = v_ch AND r.kept
      )
      SELECT jsonb_build_object('onlyDecided', (SELECT jsonb_agg(x) FROM (SELECT * FROM a EXCEPT SELECT * FROM b) x),
                                'onlyFast', (SELECT jsonb_agg(x) FROM (SELECT * FROM b EXCEPT SELECT * FROM a) x))
        INTO v_diff;
      IF v_diff ->> 'onlyDecided' IS NOT NULL OR v_diff ->> 'onlyFast' IS NOT NULL THEN
        RAISE EXCEPTION 'R-18 FAIL (%, %): %', v_brand, v_ch, v_diff;
      END IF;
    END LOOP;
    WITH followers AS (
      SELECT DISTINCT i.user_id FROM public.issue_4273_combined_identities(v_brand, '["followers"]'::jsonb) i
       WHERE NOT EXISTS (SELECT 1 FROM public.blocked_users bu WHERE
         (bu.blocker_id = v_owner AND bu.blocked_id = i.user_id) OR (bu.blocker_id = i.user_id AND bu.blocked_id = v_owner))
    )
    SELECT jsonb_agg(f.user_id) INTO v_diff FROM followers f
     WHERE (public.issue_3682_campaign_push_reason(v_brand, f.user_id, 'follower') = 'allowed')
        IS DISTINCT FROM EXISTS (SELECT 1 FROM private.issue_4962_follower_pushable(v_brand, v_owner) p WHERE p.user_id = f.user_id);
    IF v_diff IS NOT NULL THEN
      RAISE EXCEPTION 'R-18 FAIL push (%): %', v_brand, v_diff;
    END IF;
  END LOOP;
END;
$same_follower_rule$;

-- R-10 Grants: the new reads are for signed-in hosts only; the helpers stay private.
DO $grants$
BEGIN
  IF has_function_privilege('anon', 'public.biz_brand_followers_reach_v1(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.biz_marketing_brand_roster_v1(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.biz_brand_followers_reach_v1(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.biz_marketing_brand_roster_v1(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.issue_4962_followers_reach(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.issue_4962_buyer_reasons(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.issue_4273_decided_people(uuid,uuid,jsonb,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.issue_4273_decided_people(uuid,uuid,jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'R-10 FAIL: grants';
  END IF;
END;
$grants$;

-- R-11 anon really is refused at call time.
SET LOCAL ROLE anon;
DO $anon$
BEGIN
  PERFORM public.biz_brand_followers_reach_v1('49629000-0000-4000-8000-000000000010');
  RAISE EXCEPTION 'R-11 FAIL: anon executed biz_brand_followers_reach_v1';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$anon$;
RESET ROLE;

ROLLBACK;
