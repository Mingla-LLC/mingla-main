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
  IF jsonb_array_length(v_roster -> 'rows') <> 4 THEN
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

-- R-10 Grants: the new reads are for signed-in hosts only; the helpers stay private.
DO $grants$
BEGIN
  IF has_function_privilege('anon', 'public.biz_brand_followers_reach_v1(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.biz_marketing_brand_roster_v1(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.biz_brand_followers_reach_v1(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.biz_marketing_brand_roster_v1(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.issue_4962_followers_reach(uuid)', 'EXECUTE')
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
