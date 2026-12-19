-- #4962 tester (adversarial) — followers who never finished Explorer sign-up,
-- and every way one of them must still be kept out of a Blast; the follower
-- count against the send; who may read the two new answers.
-- Runs on the fully applied migration chain. Everything is rolled back.
--
-- MINGLA-INVARIANT: I-4962-NOT-ONBOARDED-FOLLOWER-STILL-GATED | issue #4962 | Dropping the finished-sign-up rule never lets a follower past the other gates: private profiles and visibility exits stay out of the follower set; a global unsubscribe, a muted email follow channel, a delivery exit or a block between the sender and the follower keep them out of the sealed email send; and a follower with no device is never on the push worklist (no_device).
\set ON_ERROR_STOP on
BEGIN;

UPDATE public.feature_flags SET is_enabled = true
WHERE flag_key IN ('contact_import_v1', 'brand_book_blast_v1', 'manual_contact_groups_v1',
  'brand_circle_followers_v1', 'brand_circle_followers_email_v1', 'brand_circle_followers_sms_v1');

CREATE TABLE IF NOT EXISTS auth.identities(
  user_id uuid NOT NULL, provider text NOT NULL, identity_data jsonb NOT NULL,
  provider_id text NOT NULL);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone text;

-- 01 owner · 02 Ada (signed up, email) · 03 Nox (never finished sign-up,
-- email + verified phone) · 04 Una (never finished, globally unsubscribed)
-- · 05 Bea (never finished, blocked by the owner) · 06 Xia (never finished,
-- left the circle) · 07 Pip (never finished, private) · 08 Mut (never
-- finished, switched email off for this brand) · 09 Dex (never finished,
-- stopped deliveries only) · 10 Sam (scanner on the team) · 11 Ned (a
-- signed-in stranger).
INSERT INTO auth.users(id)
SELECT ('49629100-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid FROM generate_series(1, 11) n;
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id)
SELECT ('49629100-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'email',
  jsonb_build_object('email', 'a4962-' || n || '@example.test'),
  ('49629100-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))
FROM generate_series(2, 9) n;
INSERT INTO public.verified_phone_identities(user_id, phone_e164)
VALUES ('49629100-0000-4000-8000-000000000003', '+12025550303');
INSERT INTO public.creator_accounts(id, email) VALUES
  ('49629100-0000-4000-8000-000000000001', 'owner-4962a@example.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at) VALUES
  ('49629100-0000-4000-8000-000000000020', '49629100-0000-4000-8000-000000000001',
   'Lantern Room 4962a', 'issue-4962a-lantern', 'USD', now(), now());
INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at) VALUES
  ('49629100-0000-4000-8000-000000000020', '49629100-0000-4000-8000-000000000010', 'scanner', now());
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode)
SELECT ('49629100-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid, nm, nm, 'a4962-' || lower(nm), true, n = 2,
  CASE WHEN n = 7 THEN 'private' ELSE 'friends' END
FROM (VALUES (2, 'Ada'), (3, 'Nox'), (4, 'Una'), (5, 'Bea'), (6, 'Xia'), (7, 'Pip'), (8, 'Mut'), (9, 'Dex')) v(n, nm);
INSERT INTO public.brand_follows(user_id, brand_id)
SELECT ('49629100-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid, '49629100-0000-4000-8000-000000000020'
FROM generate_series(2, 9) n;
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope)
VALUES ('a4962-4@example.test', 'email', 'global');
INSERT INTO public.blocked_users(blocker_id, blocked_id)
VALUES ('49629100-0000-4000-8000-000000000001', '49629100-0000-4000-8000-000000000005');
INSERT INTO public.brand_circle_exits(brand_id, user_id, visibility_exited_at, delivery_exited_at) VALUES
  ('49629100-0000-4000-8000-000000000020', '49629100-0000-4000-8000-000000000006', now(), now()),
  ('49629100-0000-4000-8000-000000000020', '49629100-0000-4000-8000-000000000009', NULL, now());
INSERT INTO public.brand_follow_channel_prefs(user_id, brand_id, channel, enabled)
VALUES ('49629100-0000-4000-8000-000000000008', '49629100-0000-4000-8000-000000000020', 'email', false);

SELECT public.issue_1777_refresh_brand_reach('49629100-0000-4000-8000-000000000020', 'follower');
SELECT set_config('request.jwt.claim.sub', '49629100-0000-4000-8000-000000000001', true);

DO $cases$
DECLARE
  v_owner uuid := '49629100-0000-4000-8000-000000000001';
  v_brand uuid := '49629100-0000-4000-8000-000000000020';
  v_nox uuid := '49629100-0000-4000-8000-000000000003';
  v_set uuid[]; v_reach jsonb; v_summary jsonb; v_email_ok uuid[]; v_reasons jsonb;
BEGIN
  -- A-01 The follower set: Ada and the never-finished Nox, Una, Bea, Mut and
  -- Dex. Private Pip and Xia (left the circle) stay out.
  SELECT array_agg(DISTINCT i.user_id ORDER BY i.user_id) INTO v_set
    FROM public.issue_4273_combined_identities(v_brand, '["followers"]'::jsonb) i;
  IF v_set IS DISTINCT FROM ARRAY[
       '49629100-0000-4000-8000-000000000002', '49629100-0000-4000-8000-000000000003',
       '49629100-0000-4000-8000-000000000004', '49629100-0000-4000-8000-000000000005',
       '49629100-0000-4000-8000-000000000008', '49629100-0000-4000-8000-000000000009']::uuid[] THEN
    RAISE EXCEPTION 'A-01 FAIL: follower set %', v_set;
  END IF;

  -- A-02 The count, on both surfaces, is the followers the send can reach on
  -- some method (Seth, 19 Dec 2026): Ada and Nox. Una (unsubscribed), Bea
  -- (blocked), Mut (email off, no phone) and Dex (stopped deliveries) are
  -- refused on every method and none has a device.
  v_reach := public.biz_brand_followers_reach_v1(v_brand);
  v_summary := public.biz_marketing_combined_audience_summary_v1(v_owner, v_brand, '[]'::jsonb);
  IF (v_reach ->> 'reachable')::int <> 2 OR (v_reach ->> 'in_book')::int <> 0
     OR (v_summary ->> 'followersTotal')::int <> 2 THEN
    RAISE EXCEPTION 'A-02 FAIL: % / %', v_reach, v_summary;
  END IF;

  -- A-03 Email: only Ada and Nox get it. Una (unsubscribed), Mut (email off for
  -- this brand), Dex (stopped deliveries) are refused; Bea (blocked) is not a
  -- recipient at all.
  SELECT array_agg(d.user_id ORDER BY d.user_id) FILTER (WHERE d.allowed),
         jsonb_object_agg(d.user_id::text, d.consent_reason)
    INTO v_email_ok, v_reasons
    FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'email') d;
  IF v_email_ok IS DISTINCT FROM ARRAY['49629100-0000-4000-8000-000000000002', v_nox]::uuid[]
     OR v_reasons ? '49629100-0000-4000-8000-000000000005'
     OR v_reasons ->> '49629100-0000-4000-8000-000000000004' <> 'unsubscribed'
     OR v_reasons ->> '49629100-0000-4000-8000-000000000008' <> 'unsubscribed'
     OR v_reasons ->> '49629100-0000-4000-8000-000000000009' <> 'unsubscribed' THEN
    RAISE EXCEPTION 'A-03 FAIL: allowed % reasons %', v_email_ok, v_reasons;
  END IF;

  -- A-04 SMS: Nox's verified phone resolves; Ada has no phone (no_contact).
  IF NOT EXISTS (SELECT 1 FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'sms') d
                  WHERE d.user_id = v_nox AND d.allowed AND d.normalized_contact = '+12025550303' AND d.consent_reason = 'ok')
     OR NOT EXISTS (SELECT 1 FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'sms') d
                     WHERE d.user_id = '49629100-0000-4000-8000-000000000002' AND NOT d.allowed AND d.consent_reason = 'no_contact') THEN
    RAISE EXCEPTION 'A-04 FAIL: %', (SELECT jsonb_agg(d) FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'sms') d);
  END IF;

  -- A-05 No gap left: "get your Blasts" (2) is the followers email (2) or SMS
  -- (1, Nox, also on email) reaches.
  IF (v_reach ->> 'reachable')::int <> 2 OR cardinality(v_email_ok) <> 2
     OR (SELECT count(*) FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'sms') d WHERE d.allowed) <> 1 THEN
    RAISE EXCEPTION 'A-05 FAIL: reachable % email % ', v_reach, v_email_ok;
  END IF;

  -- A-06 A scanner on the team cannot read the follower reach (marketing
  -- manager and up); the brand roster is a brand-member read, like orders.
  PERFORM set_config('request.jwt.claim.sub', '49629100-0000-4000-8000-000000000010', true);
  BEGIN
    PERFORM public.biz_brand_followers_reach_v1(v_brand);
    RAISE EXCEPTION 'A-06 FAIL: scanner read the follower reach';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM public.biz_marketing_brand_roster_v1(v_brand);
  -- A stranger and a NULL brand are refused.
  PERFORM set_config('request.jwt.claim.sub', '49629100-0000-4000-8000-000000000011', true);
  BEGIN
    PERFORM public.biz_marketing_brand_roster_v1(v_brand);
    RAISE EXCEPTION 'A-06 FAIL: stranger read the roster';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  BEGIN
    PERFORM public.biz_brand_followers_reach_v1(NULL);
    RAISE EXCEPTION 'A-06 FAIL: NULL brand answered';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- A-07 A snapshot that is not ready gives no number, never a stale one.
  PERFORM public.issue_1777_mark_brand_reach_dirty(ARRAY[v_brand], 'follower');
  v_reach := public.biz_brand_followers_reach_v1(v_brand);
  IF v_reach -> 'reachable' <> 'null'::jsonb OR v_reach -> 'in_book' <> 'null'::jsonb
     OR (v_reach ->> 'followers')::int <> 8 THEN
    RAISE EXCEPTION 'A-07 FAIL: %', v_reach;
  END IF;
END;
$cases$;

-- A-08 The authenticated role cannot reach the private count (the schema
-- itself is closed). decided_people's grant is asserted by catalog in R-10:
-- calling an ungranted public function as authenticated kills the backend on
-- the local supabase/postgres image, so this suite does not do it.
DO $acl$
BEGIN
  IF has_function_privilege('authenticated', 'public.issue_4273_decided_people(uuid,uuid,jsonb,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.issue_4273_decided_people(uuid,uuid,jsonb,text)', 'EXECUTE')
     OR has_schema_privilege('authenticated', 'private', 'USAGE') THEN
    RAISE EXCEPTION 'A-08 FAIL: helper grants';
  END IF;
END;
$acl$;
SET LOCAL ROLE authenticated;
DO $direct$
BEGIN
  BEGIN
    PERFORM * FROM private.issue_4962_followers_reach('49629100-0000-4000-8000-000000000020');
    RAISE EXCEPTION 'A-08 FAIL: authenticated called the private count';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$direct$;
RESET ROLE;

-- A-09 (retest) The brand Blast list's set-based reasons equal the send's own
-- decision, row for row, on buyer cases the implementor suite does not hold:
-- a Book person linked to the buyer account with a withheld email; an order
-- email in another case with spaces; unsubscribes stored in upper case; a Book
-- SMS suppression and a withheld Book phone on the buyer's number; a brand SMS
-- STOP; a phone on an unpaid order that said STOP; another account holding the
-- buyer's phone that the sender blocked; a follower whose first verified email
-- unsubscribed; an SMS switch-off for the brand; another account's
-- account-scope unsubscribe (must not count); a malformed phone; an "all"
-- unsubscribe on the email. Run as the owner and as a team member with a block.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text;
INSERT INTO auth.users(id)
SELECT ('49629100-0000-4000-8000-0000000000' || n)::uuid FROM generate_series(12, 16) n;
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id) VALUES
  ('49629100-0000-4000-8000-000000000012', 'email', '{"email":"zed-a@example.test"}', 'a4962-12'),
  ('49629100-0000-4000-8000-000000000015', 'email', '{"email":"aaa-fid@example.test"}', 'a4962-15a'),
  ('49629100-0000-4000-8000-000000000015', 'email', '{"email":"firstid-a@example.test"}', 'a4962-15b');
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode)
SELECT ('49629100-0000-4000-8000-0000000000' || n)::uuid, 'R' || n, 'R' || n, 'a4962-r' || n, true, true, 'friends'
FROM generate_series(12, 15) n;
INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES
  ('49629100-0000-4000-8000-000000000013', '+12025559002'),
  ('49629100-0000-4000-8000-000000000014', '+12025559007');
INSERT INTO public.brand_follows(user_id, brand_id) VALUES
  ('49629100-0000-4000-8000-000000000013', '49629100-0000-4000-8000-000000000020'),
  ('49629100-0000-4000-8000-000000000015', '49629100-0000-4000-8000-000000000020');
INSERT INTO public.brand_follow_channel_prefs(user_id, brand_id, channel, enabled)
VALUES ('49629100-0000-4000-8000-000000000013', '49629100-0000-4000-8000-000000000020', 'sms', false);
INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES
  ('49629100-0000-4000-8000-000000000001', '49629100-0000-4000-8000-000000000014'),
  ('49629100-0000-4000-8000-000000000010', '49629100-0000-4000-8000-000000000013');
INSERT INTO public.brand_people(id, brand_id, linked_user_id, display_name, record_status) VALUES
  ('49629100-2000-4000-8000-000000000001', '49629100-0000-4000-8000-000000000020', '49629100-0000-4000-8000-000000000012', 'Zed Book', 'active'),
  ('49629100-2000-4000-8000-000000000002', '49629100-0000-4000-8000-000000000020', NULL, 'Sup Book', 'active'),
  ('49629100-2000-4000-8000-000000000003', '49629100-0000-4000-8000-000000000020', NULL, 'Wph Book', 'active');
INSERT INTO public.brand_person_contact_methods(brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state, marketing_consent_state) VALUES
  ('49629100-0000-4000-8000-000000000020', '49629100-2000-4000-8000-000000000001', 'email', 'zed-a@example.test', 'brand_owned', true, true, 'active', 'withheld'),
  ('49629100-0000-4000-8000-000000000020', '49629100-2000-4000-8000-000000000002', 'phone', '+12025559001', 'brand_owned', true, true, 'active', 'unknown'),
  ('49629100-0000-4000-8000-000000000020', '49629100-2000-4000-8000-000000000003', 'phone', '+12025559003', 'brand_owned', true, true, 'active', 'withheld');
INSERT INTO public.brand_person_channel_suppressions(brand_id, brand_person_id, channel, scope, reason, origin_table)
VALUES ('49629100-0000-4000-8000-000000000020', '49629100-2000-4000-8000-000000000002', 'sms', 'marketing', 'stop_keyword', 'a4962');
INSERT INTO public.creator_accounts(id, email) VALUES ('49629100-0000-4000-8000-000000000016', 'other-4962a@example.test');
INSERT INTO public.marketing_unsubscribes(contact_email, contact_phone, channel, scope, brand_id, account_id) VALUES
  ('mixed-a@example.test', NULL, 'email', 'brand', '49629100-0000-4000-8000-000000000020', NULL),
  ('UPPER-A@EXAMPLE.TEST', NULL, 'email', 'global', NULL, NULL),
  (NULL, '+12025559004', 'sms', 'brand', '49629100-0000-4000-8000-000000000020', NULL),
  ('aaa-fid@example.test', NULL, 'email', 'brand', '49629100-0000-4000-8000-000000000020', NULL),
  ('acct-a@example.test', NULL, 'email', 'account', NULL, '49629100-0000-4000-8000-000000000016'),
  ('allch-a@example.test', NULL, 'all', 'global', NULL, NULL);
INSERT INTO public.channel_suppressions(user_id, contact, channel, scope, reason)
VALUES (NULL, '+12025559006', 'sms', 'marketing', 'stop_keyword');
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme) VALUES
  ('49629100-1000-4000-8000-000000000001', '49629100-0000-4000-8000-000000000020', '49629100-0000-4000-8000-000000000001',
   'Lantern Night', 'a4962-night', 'event', 'scheduled', 'public', 'UTC', '{}'::jsonb);
ALTER TABLE public.orders DISABLE TRIGGER trg_orders_a4063_owner_and_arm;
INSERT INTO public.orders(event_id, buyer_email, buyer_phone_e164, buyer_name, buyer_user_id, total_cents, currency, payment_status, source, created_at)
SELECT '49629100-1000-4000-8000-000000000001', e, ph, 'Buyer ' || n, u, 1000, 'USD', st, 'legacy', now() - (n || ' hours')::interval
FROM (VALUES
  (1, 'zed-a@example.test', '+12025559010', '49629100-0000-4000-8000-000000000012'::uuid, 'paid'),
  (2, '  MiXed-A@Example.TEST ', NULL, NULL, 'paid'),
  (3, 'upper-a@example.test', NULL, NULL, 'paid'),
  (4, 'bookph-a@example.test', '+12025559001', NULL, 'paid'),
  (5, 'follow-a@example.test', '+12025559002', '49629100-0000-4000-8000-000000000013'::uuid, 'paid'),
  (6, 'withph-a@example.test', '+12025559003', NULL, 'paid'),
  (7, 'stop-a@example.test', '+12025559004', NULL, 'paid'),
  (8, 'unpaid-a@example.test', '+12025559005', NULL, 'paid'),
  (9, 'unpaid-a@example.test', '+12025559006', NULL, 'refunded'),
  (10, 'holder-a@example.test', '+12025559007', NULL, 'paid'),
  (11, 'firstid-a@example.test', NULL, '49629100-0000-4000-8000-000000000015'::uuid, 'paid'),
  (12, 'acct-a@example.test', '+12025559011', NULL, 'paid'),
  (13, 'badph-a@example.test', '+1 202 555 9008', NULL, 'paid'),
  (14, 'allch-a@example.test', '+12025559012', NULL, 'paid')
) v(n, e, ph, u, st);
ALTER TABLE public.orders ENABLE TRIGGER trg_orders_a4063_owner_and_arm;

DO $same_rule$
DECLARE
  v_brand uuid := '49629100-0000-4000-8000-000000000020';
  v_actor uuid; v_ch text; v_diff jsonb; v_rows integer; v_fast jsonb;
BEGIN
  FOREACH v_actor IN ARRAY ARRAY['49629100-0000-4000-8000-000000000001', '49629100-0000-4000-8000-000000000010']::uuid[] LOOP
  FOREACH v_ch IN ARRAY ARRAY['email', 'sms'] LOOP
    WITH slow AS (
      SELECT d.person_key, d.normalized_contact, d.allowed, d.consent_reason
        FROM public.issue_4273_decided_people(v_actor, v_brand, '["brand_buyers"]'::jsonb, v_ch) d
    ), fast AS (
      SELECT r.person_key, r.normalized_contact, r.allowed, r.consent_reason
        FROM private.issue_4962_buyer_reasons(v_brand, v_actor) r WHERE r.channel = v_ch
    )
    SELECT jsonb_build_object(
      'onlyDecided', (SELECT jsonb_agg(x) FROM (SELECT * FROM slow EXCEPT SELECT * FROM fast) x),
      'onlyFast', (SELECT jsonb_agg(x) FROM (SELECT * FROM fast EXCEPT SELECT * FROM slow) x)),
      (SELECT count(*) FROM slow)
      INTO v_diff, v_rows;
    IF v_diff ->> 'onlyDecided' IS NOT NULL OR v_diff ->> 'onlyFast' IS NOT NULL OR v_rows < 12 THEN
      RAISE EXCEPTION 'A-09 FAIL (%, %): % rows, diff %', v_actor, v_ch, v_rows, v_diff;
    END IF;
  END LOOP;
  END LOOP;
  -- And the cases came out the way the send decides them.
  SELECT jsonb_object_agg(r.channel || ':' || COALESCE(r.normalized_contact, r.person_key), r.consent_reason)
    INTO v_fast FROM private.issue_4962_buyer_reasons(v_brand, '49629100-0000-4000-8000-000000000001') r;
  IF NOT (v_fast @> '{"email:zed-a@example.test":"withheld","email:mixed-a@example.test":"unsubscribed",
            "email:upper-a@example.test":"unsubscribed","sms:+12025559001":"unsubscribed",
            "sms:+12025559002":"unsubscribed","email:follow-a@example.test":"ok",
            "sms:+12025559003":"withheld","sms:+12025559004":"unsubscribed","sms:+12025559005":"unsubscribed",
            "sms:+12025559007":"unsubscribed","email:holder-a@example.test":"unsubscribed",
            "email:firstid-a@example.test":"unsubscribed","email:acct-a@example.test":"ok",
            "sms:+12025559011":"ok","email:allch-a@example.test":"unsubscribed","sms:+12025559012":"unsubscribed"}'::jsonb) THEN
    RAISE EXCEPTION 'A-09 FAIL: cases %', v_fast;
  END IF;
END;
$same_rule$;

-- A-10 (retest 2) "get your Blasts" is exactly the followers the send reaches
-- on some method. New followers: Two (first verified email unsubscribed, a
-- second verified email fine), Eon (email switched off for this brand, a
-- verified phone), Mof (marketing email off, a verified phone). The counted set
-- equals the union of decided_people's allowed email and SMS followers and the
-- push-able followers, and the follower reasons equal decided_people row for row.
INSERT INTO auth.users(id)
SELECT ('49629100-0000-4000-8000-0000000000' || n)::uuid FROM generate_series(30, 32) n;
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode)
SELECT ('49629100-0000-4000-8000-0000000000' || n)::uuid, 'F' || n, 'F' || n, 'a4962-f' || n, true, false, 'friends'
FROM generate_series(30, 32) n;
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id) VALUES
  ('49629100-0000-4000-8000-000000000030', 'email', '{"email":"a-two@example.test"}', 'a4962-30a'),
  ('49629100-0000-4000-8000-000000000030', 'email', '{"email":"b-two@example.test"}', 'a4962-30b'),
  ('49629100-0000-4000-8000-000000000031', 'email', '{"email":"eon@example.test"}', 'a4962-31'),
  ('49629100-0000-4000-8000-000000000032', 'email', '{"email":"mof@example.test"}', 'a4962-32');
INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES
  ('49629100-0000-4000-8000-000000000031', '+12025559031'),
  ('49629100-0000-4000-8000-000000000032', '+12025559032');
INSERT INTO public.brand_follows(user_id, brand_id)
SELECT ('49629100-0000-4000-8000-0000000000' || n)::uuid, '49629100-0000-4000-8000-000000000020' FROM generate_series(30, 32) n;
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, brand_id)
VALUES ('a-two@example.test', 'email', 'brand', '49629100-0000-4000-8000-000000000020');
INSERT INTO public.brand_follow_channel_prefs(user_id, brand_id, channel, enabled)
VALUES ('49629100-0000-4000-8000-000000000031', '49629100-0000-4000-8000-000000000020', 'email', false);
INSERT INTO public.notification_channel_prefs(user_id, category_key, channel, enabled)
VALUES ('49629100-0000-4000-8000-000000000032', 'marketing_blast', 'email', false);
SELECT public.issue_1777_refresh_brand_reach('49629100-0000-4000-8000-000000000020', 'follower');

DO $count_is_send$
DECLARE
  v_brand uuid := '49629100-0000-4000-8000-000000000020';
  v_owner uuid := '49629100-0000-4000-8000-000000000001';
  v_counted integer; v_send uuid[]; v_ch text; v_diff jsonb;
BEGIN
  SELECT array_agg(DISTINCT u ORDER BY u) INTO v_send FROM (
    SELECT d.user_id AS u FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'email') d WHERE d.allowed
    UNION SELECT d.user_id FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'sms') d WHERE d.allowed
    UNION SELECT p.user_id FROM private.issue_4962_follower_pushable(v_brand, v_owner) p WHERE p.has_device
      AND p.user_id IN (SELECT i.user_id FROM public.issue_4273_combined_identities(v_brand, '["followers"]'::jsonb) i)) x;
  SELECT f.reachable INTO v_counted FROM private.issue_4962_followers_reach(v_brand) f;
  IF v_counted IS DISTINCT FROM cardinality(v_send)
     OR NOT ('49629100-0000-4000-8000-000000000031' = ANY(v_send) AND '49629100-0000-4000-8000-000000000032' = ANY(v_send))
     OR '49629100-0000-4000-8000-000000000030' = ANY(v_send) THEN
    RAISE EXCEPTION 'A-10 FAIL: counted % vs send %', v_counted, v_send;
  END IF;
  FOREACH v_ch IN ARRAY ARRAY['email', 'sms'] LOOP
    WITH slow AS (
      SELECT d.user_id, d.normalized_contact, d.allowed, d.consent_reason
        FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, v_ch) d
    ), fast AS (
      SELECT r.user_id, r.normalized_contact, r.allowed, r.consent_reason
        FROM private.issue_4962_send_reasons(v_brand, v_owner, 'followers') r WHERE r.channel = v_ch AND r.kept
    )
    SELECT jsonb_build_object(
      'onlyDecided', (SELECT jsonb_agg(x) FROM (SELECT * FROM slow EXCEPT SELECT * FROM fast) x),
      'onlyFast', (SELECT jsonb_agg(x) FROM (SELECT * FROM fast EXCEPT SELECT * FROM slow) x)) INTO v_diff;
    IF v_diff ->> 'onlyDecided' IS NOT NULL OR v_diff ->> 'onlyFast' IS NOT NULL THEN
      RAISE EXCEPTION 'A-10 FAIL (%): %', v_ch, v_diff;
    END IF;
  END LOOP;
END;
$count_is_send$;

ROLLBACK;
