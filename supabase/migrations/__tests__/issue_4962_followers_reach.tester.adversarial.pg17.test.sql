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

  -- A-02 The count is that set, on both surfaces.
  v_reach := public.biz_brand_followers_reach_v1(v_brand);
  v_summary := public.biz_marketing_combined_audience_summary_v1(v_owner, v_brand, '[]'::jsonb);
  IF (v_reach ->> 'reachable')::int <> 6 OR (v_reach ->> 'in_book')::int <> 0
     OR (v_summary ->> 'followersTotal')::int <> 6 THEN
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

  -- A-05 The gap the People header does not show: "get your Blasts" counts the
  -- follower set (6), email reaches 2 of them. Recorded so a change is seen.
  RAISE NOTICE 'A-05 reachable=% email_sendable=% sms_sendable=%',
    v_reach ->> 'reachable', cardinality(v_email_ok),
    (SELECT count(*) FROM public.issue_4273_decided_people(v_owner, v_brand, '["followers"]'::jsonb, 'sms') d WHERE d.allowed);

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

ROLLBACK;
