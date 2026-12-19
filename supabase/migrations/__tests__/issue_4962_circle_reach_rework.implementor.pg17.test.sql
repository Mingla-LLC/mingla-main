-- #4962 rework: later sign-ups join a brand's circle only through a contact
-- the account owns by public.account_owns_contact (#4063), and with
-- brand_circle_extended_default_on_v1 off the circle is exactly #1777's.
--
-- MINGLA-INVARIANT: I-4962-CIRCLE-CONTACT-OWNERSHIP | issue #4962 | An attendance row with no account joins an account to a brand's circle only when public.account_owns_contact(account, email, phone) is true; the circle code gathers candidates but never re-expresses that rule.
-- MINGLA-INVARIANT: I-4962-SWITCH-OFF-EQUALS-1777 | issue #4962 | With brand_circle_extended_default_on_v1 off, issue_1777_resolve_brand_circle_members returns exactly the rows the #1777 resolver returned (every ring, full and candidate builds); attendance alone adds no one.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
-- Model a project with GoTrue identities (the CI image has none).
CREATE TABLE IF NOT EXISTS auth.identities(
  id uuid DEFAULT gen_random_uuid(), user_id uuid, provider text, identity_data jsonb,
  updated_at timestamptz DEFAULT now());

DO $issue_4828_off$
DECLARE v_trigger text;
BEGIN
  FOREACH v_trigger IN ARRAY ARRAY['issue_4828_event_rsvp_book_now_ins','issue_4828_event_rsvp_book_now_upd'] LOOP
    IF EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.event_rsvps'::regclass AND tgname=v_trigger) THEN
      EXECUTE format('ALTER TABLE public.event_rsvps DISABLE TRIGGER %I',v_trigger);
    END IF;
  END LOOP;
END;
$issue_4828_off$;

-- The #1777 resolver as origin/main shipped it (20270626001777), kept here as
-- the reference for the switch-off equivalence check.
CREATE FUNCTION pg_temp.issue_1777_main_resolver(
  p_brand_id uuid,
  p_ring text,
  p_candidate_user_ids uuid[] DEFAULT NULL
)
RETURNS TABLE(user_id uuid,ring text,display_name text,avatar_url text,reason_code text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=public,extensions,pg_temp
AS $function$
WITH eligible AS MATERIALIZED (
  SELECT p.id AS user_id,
    left(regexp_replace(btrim(CASE
      WHEN nullif(btrim(p.first_name),'') IS NOT NULL AND nullif(btrim(p.last_name),'') IS NOT NULL THEN btrim(p.first_name)||' '||btrim(p.last_name)
      WHEN nullif(btrim(p.first_name),'') IS NOT NULL THEN btrim(p.first_name)
      WHEN nullif(btrim(p.display_name),'') IS NOT NULL THEN btrim(p.display_name)
      WHEN nullif(btrim(p.username),'') IS NOT NULL THEN btrim(p.username)
      ELSE '' END),'[[:space:]]+',' ','g'),120) AS display_name,
    p.avatar_url
  FROM public.profiles p
  JOIN auth.users au ON au.id=p.id
  CROSS JOIN LATERAL (SELECT to_jsonb(au) AS j) auth_identity
  WHERE p.active IS TRUE
    AND (auth_identity.j->>'deleted_at') IS NULL
    AND (
      (auth_identity.j->>'banned_until') IS NULL
      OR (auth_identity.j->>'banned_until')::timestamptz<=statement_timestamp()
    )
    AND p.explorer_deleted_at IS NULL
    AND p.has_completed_onboarding IS TRUE
    AND p.visibility_mode IS NOT NULL AND p.visibility_mode<>'private'
    AND length(regexp_replace(btrim(CASE
      WHEN nullif(btrim(p.first_name),'') IS NOT NULL AND nullif(btrim(p.last_name),'') IS NOT NULL THEN btrim(p.first_name)||' '||btrim(p.last_name)
      WHEN nullif(btrim(p.first_name),'') IS NOT NULL THEN btrim(p.first_name)
      WHEN nullif(btrim(p.display_name),'') IS NOT NULL THEN btrim(p.display_name)
      WHEN nullif(btrim(p.username),'') IS NOT NULL THEN btrim(p.username)
      ELSE '' END),'[[:space:]]+',' ','g')) BETWEEN 1 AND 120
    AND regexp_replace(btrim(CASE
      WHEN nullif(btrim(p.first_name),'') IS NOT NULL AND nullif(btrim(p.last_name),'') IS NOT NULL THEN btrim(p.first_name)||' '||btrim(p.last_name)
      WHEN nullif(btrim(p.first_name),'') IS NOT NULL THEN btrim(p.first_name)
      WHEN nullif(btrim(p.display_name),'') IS NOT NULL THEN btrim(p.display_name)
      WHEN nullif(btrim(p.username),'') IS NOT NULL THEN btrim(p.username)
      ELSE '' END),'[[:space:]]+',' ','g') !~ '[[:cntrl:]]'
),
active_book AS MATERIALIZED (
  SELECT DISTINCT bp.linked_user_id AS user_id FROM public.brand_people bp
  WHERE bp.brand_id=p_brand_id AND bp.record_status='active' AND bp.deleted_at IS NULL AND bp.linked_user_id IS NOT NULL
),
roots AS MATERIALIZED (
  SELECT DISTINCT x.user_id
  FROM (
    SELECT bf.user_id FROM public.brand_follows bf WHERE bf.brand_id=p_brand_id
    UNION
    SELECT ab.user_id FROM active_book ab
  ) x JOIN eligible e ON e.user_id=x.user_id
  WHERE NOT EXISTS(SELECT 1 FROM public.brand_circle_exits bx WHERE bx.brand_id=p_brand_id AND bx.user_id=x.user_id AND bx.visibility_exited_at IS NOT NULL)
),
accepted_edges AS MATERIALIZED (
  SELECT f.user_id AS a,f.friend_user_id AS b,f.updated_at AS recency
  FROM public.friends f WHERE f.status='accepted' AND f.deleted_at IS NULL
  UNION ALL
  SELECT f.friend_user_id,f.user_id,f.updated_at FROM public.friends f WHERE f.status='accepted' AND f.deleted_at IS NULL
),
close_edges AS MATERIALIZED (
  SELECT p.user_a_id AS a,p.user_b_id AS b,p.created_at AS recency FROM public.pairings p
  UNION ALL
  SELECT p.user_b_id,p.user_a_id,p.created_at FROM public.pairings p
),
paid_attendance AS MATERIALIZED (
  SELECT DISTINCT o.buyer_user_id AS user_id,o.event_id,
    COALESCE(max(ed.end_at),max(o.created_at)) AS recency
  FROM public.orders o
  JOIN public.events ev ON ev.id=o.event_id
  LEFT JOIN public.event_dates ed ON ed.event_id=ev.id
  WHERE o.buyer_user_id IS NOT NULL
    AND o.payment_status IN ('paid','partial_refund')
    AND ev.event_type IN ('event','trip') AND ev.deleted_at IS NULL
    AND ev.status IN ('scheduled','live','ended')
    AND EXISTS(SELECT 1 FROM public.tickets t WHERE t.order_id=o.id AND t.event_id=o.event_id AND t.approval_status IN ('auto','approved') AND t.status IN ('valid','used'))
  GROUP BY o.buyer_user_id,o.event_id
),
extended_paths AS MATERIALIZED (
  SELECT r.user_id AS root_id,ce.b AS target_id,1 AS tier,ce.recency FROM roots r JOIN close_edges ce ON ce.a=r.user_id
  UNION ALL
  SELECT r.user_id,ae.b,2,ae.recency FROM roots r JOIN accepted_edges ae ON ae.a=r.user_id
  UNION ALL
  SELECT r.user_id,second.b,3,GREATEST(first.recency,second.recency)
  FROM roots r JOIN accepted_edges first ON first.a=r.user_id JOIN accepted_edges second ON second.a=first.b AND second.b<>r.user_id
  WHERE NOT EXISTS(SELECT 1 FROM public.blocked_users bu WHERE (bu.blocker_id=r.user_id AND bu.blocked_id=first.b) OR (bu.blocker_id=first.b AND bu.blocked_id=r.user_id))
    AND NOT EXISTS(SELECT 1 FROM public.blocked_users bu WHERE (bu.blocker_id=first.b AND bu.blocked_id=second.b) OR (bu.blocker_id=second.b AND bu.blocked_id=first.b))
  UNION ALL
  SELECT r.user_id,other.user_id,4,GREATEST(mine.recency,other.recency)
  FROM roots r JOIN paid_attendance mine ON mine.user_id=r.user_id JOIN paid_attendance other ON other.event_id=mine.event_id AND other.user_id<>r.user_id
),
extended AS MATERIALIZED (
  SELECT DISTINCT ON (ep.target_id) ep.target_id AS user_id
  FROM extended_paths ep
  JOIN eligible target ON target.user_id=ep.target_id
  JOIN public.brand_circle_preferences pref ON pref.user_id=ep.target_id
    AND pref.extended_brand_reach_enabled IS TRUE AND pref.extended_brand_reach_decided_at IS NOT NULL
  WHERE ep.target_id<>ep.root_id
    AND NOT EXISTS(SELECT 1 FROM public.blocked_users bu WHERE (bu.blocker_id=ep.root_id AND bu.blocked_id=ep.target_id) OR (bu.blocker_id=ep.target_id AND bu.blocked_id=ep.root_id))
    AND NOT EXISTS(SELECT 1 FROM active_book ab WHERE ab.user_id=ep.target_id)
    AND NOT EXISTS(SELECT 1 FROM public.brand_follows bf WHERE bf.brand_id=p_brand_id AND bf.user_id=ep.target_id)
    AND NOT EXISTS(SELECT 1 FROM public.brand_circle_exits bx WHERE bx.brand_id=p_brand_id AND bx.user_id=ep.target_id AND bx.visibility_exited_at IS NOT NULL)
  ORDER BY ep.target_id,ep.tier,ep.recency DESC,ep.root_id
)
SELECT e.user_id,'follower'::text,e.display_name,e.avatar_url,'follows_brand'::text
FROM public.brand_follows bf JOIN eligible e ON e.user_id=bf.user_id
WHERE bf.brand_id=p_brand_id AND p_ring IN ('all','follower')
  AND (p_candidate_user_ids IS NULL OR e.user_id=ANY(p_candidate_user_ids))
  AND NOT EXISTS(SELECT 1 FROM active_book ab WHERE ab.user_id=e.user_id)
  AND NOT EXISTS(SELECT 1 FROM public.brand_circle_exits bx WHERE bx.brand_id=p_brand_id AND bx.user_id=e.user_id AND bx.visibility_exited_at IS NOT NULL)
UNION ALL
SELECT e.user_id,'extended'::text,e.display_name,e.avatar_url,'extended_circle'::text
FROM extended x JOIN eligible e ON e.user_id=x.user_id
WHERE p_ring IN ('all','extended') AND (p_candidate_user_ids IS NULL OR e.user_id=ANY(p_candidate_user_ids));
$function$;

-- People: 01 owner, 02 follower, 03 friend (no choice), 04 friend (on),
-- 05 friend (off), 06 RSVP attendee with an explicit on and no follower link,
-- 07 paid attendee (no choice, no link), 08 friend of friend (on), 09 paired (on),
-- 0a went to another brand's paid event with 02 (on), 0b in the Book,
-- 0c account whose sign-up address matches a guest's but was never proved,
-- 0d account that proved its address through its sign-in provider.
INSERT INTO auth.users(id, email, email_confirmed_at) VALUES
  ('4962eeee-0000-4000-8000-000000000001', 'owner-4962e@example.test', now()),
  ('4962eeee-0000-4000-8000-000000000002', NULL, NULL), ('4962eeee-0000-4000-8000-000000000003', NULL, NULL),
  ('4962eeee-0000-4000-8000-000000000004', NULL, NULL), ('4962eeee-0000-4000-8000-000000000005', NULL, NULL),
  ('4962eeee-0000-4000-8000-000000000006', NULL, NULL), ('4962eeee-0000-4000-8000-000000000007', NULL, NULL),
  ('4962eeee-0000-4000-8000-000000000008', NULL, NULL), ('4962eeee-0000-4000-8000-000000000009', NULL, NULL),
  ('4962eeee-0000-4000-8000-00000000000a', NULL, NULL), ('4962eeee-0000-4000-8000-00000000000b', NULL, NULL),
  ('4962eeee-0000-4000-8000-00000000000c', 'guest-a-4962e@example.test', now()),
  ('4962eeee-0000-4000-8000-00000000000d', 'guest-b-4962e@example.test', now());
-- 0c: the address is on the account and auto-confirmed, but no provider vouched for it and no code was read.
INSERT INTO auth.identities(user_id, provider, identity_data) VALUES
  ('4962eeee-0000-4000-8000-00000000000c', 'email', '{"email":"guest-a-4962e@example.test","email_verified":false}'),
  ('4962eeee-0000-4000-8000-00000000000d', 'google', '{"email":"guest-b-4962e@example.test","email_verified":true}');
INSERT INTO public.creator_accounts(id, email) VALUES ('4962eeee-0000-4000-8000-000000000001', 'owner-4962e@example.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at) VALUES
  ('4962eeee-0000-4000-8000-0000000000b1', '4962eeee-0000-4000-8000-000000000001', 'Lantern Room 4962e', 'lr-4962e', 'USD', now(), now()),
  ('4962eeee-0000-4000-8000-0000000000b2', '4962eeee-0000-4000-8000-000000000001', 'Harmattan Club 4962e', 'hc-4962e', 'USD', now(), now());
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode)
SELECT u.id, 'P' || right(u.id::text, 2), 'P' || right(u.id::text, 2), 'u4962e' || right(u.id::text, 2), true, true, 'friends'
  FROM auth.users u WHERE u.id::text LIKE '4962eeee-%' AND right(u.id::text, 2) <> '01';
INSERT INTO public.brand_follows(user_id, brand_id) VALUES ('4962eeee-0000-4000-8000-000000000002', '4962eeee-0000-4000-8000-0000000000b1');
INSERT INTO public.brand_people(brand_id, linked_user_id, display_name)
VALUES ('4962eeee-0000-4000-8000-0000000000b1', '4962eeee-0000-4000-8000-00000000000b', 'Book person');
INSERT INTO public.friends(user_id, friend_user_id, status) VALUES
  ('4962eeee-0000-4000-8000-000000000002', '4962eeee-0000-4000-8000-000000000003', 'accepted'),
  ('4962eeee-0000-4000-8000-000000000002', '4962eeee-0000-4000-8000-000000000004', 'accepted'),
  ('4962eeee-0000-4000-8000-000000000002', '4962eeee-0000-4000-8000-000000000005', 'accepted'),
  ('4962eeee-0000-4000-8000-000000000004', '4962eeee-0000-4000-8000-000000000008', 'accepted');
INSERT INTO public.pair_requests(id, sender_id, receiver_id, status)
VALUES ('4962eeee-3000-4000-8000-000000000001', '4962eeee-0000-4000-8000-000000000002', '4962eeee-0000-4000-8000-000000000009', 'accepted');
INSERT INTO public.pairings(user_a_id, user_b_id, pair_request_id)
VALUES ('4962eeee-0000-4000-8000-000000000002', '4962eeee-0000-4000-8000-000000000009', '4962eeee-3000-4000-8000-000000000001');
INSERT INTO public.brand_circle_preferences(user_id, extended_brand_reach_enabled, extended_brand_reach_decided_at)
SELECT ('4962eeee-0000-4000-8000-0000000000' || x)::uuid, x <> '05', now()
  FROM unnest(ARRAY['04', '05', '06', '08', '09', '0a', '0c', '0d']) x;
INSERT INTO public.events(id, brand_id, title, slug, status, event_type) VALUES
  ('4962eeee-1000-4000-8000-000000000001', '4962eeee-0000-4000-8000-0000000000b1', 'Supper Club', 'sc-4962e', 'ended', 'event'),
  ('4962eeee-1000-4000-8000-000000000002', '4962eeee-0000-4000-8000-0000000000b2', 'Other Night', 'on-4962e', 'ended', 'event');
INSERT INTO public.ticket_types(id, event_id, name) VALUES
  ('4962eeee-1200-4000-8000-000000000001', '4962eeee-1000-4000-8000-000000000001', 'GA'),
  ('4962eeee-1200-4000-8000-000000000002', '4962eeee-1000-4000-8000-000000000002', 'GA');
INSERT INTO public.event_rsvps(event_id, user_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status) VALUES
  ('4962eeee-1000-4000-8000-000000000001', '4962eeee-0000-4000-8000-000000000006', 'Attendee', NULL, NULL, 'going', 'approved'),
  ('4962eeee-1000-4000-8000-000000000001', NULL, 'Guest A', 'guest-a-4962e@example.test', '+15555550171', 'going', 'approved'),
  ('4962eeee-1000-4000-8000-000000000001', NULL, 'Guest B', 'Guest-B-4962e@example.test', '+15555550172', 'going', 'approved');
INSERT INTO public.orders(id, event_id, buyer_user_id, payment_status, source) VALUES
  ('4962eeee-2000-4000-8000-000000000007', '4962eeee-1000-4000-8000-000000000001', '4962eeee-0000-4000-8000-000000000007', 'paid', 'manual_import'),
  ('4962eeee-2000-4000-8000-000000000002', '4962eeee-1000-4000-8000-000000000002', '4962eeee-0000-4000-8000-000000000002', 'paid', 'manual_import'),
  ('4962eeee-2000-4000-8000-00000000000a', '4962eeee-1000-4000-8000-000000000002', '4962eeee-0000-4000-8000-00000000000a', 'paid', 'manual_import');
INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, approval_status) VALUES
  ('4962eeee-2100-4000-8000-000000000007', '4962eeee-2000-4000-8000-000000000007', '4962eeee-1200-4000-8000-000000000001', '4962eeee-1000-4000-8000-000000000001', '4962e-q7', 'valid', 'auto'),
  ('4962eeee-2100-4000-8000-000000000002', '4962eeee-2000-4000-8000-000000000002', '4962eeee-1200-4000-8000-000000000002', '4962eeee-1000-4000-8000-000000000002', '4962e-q2', 'valid', 'auto'),
  ('4962eeee-2100-4000-8000-00000000000a', '4962eeee-2000-4000-8000-00000000000a', '4962eeee-1200-4000-8000-000000000002', '4962eeee-1000-4000-8000-000000000002', '4962e-qa', 'valid', 'auto');
UPDATE public.feature_flags SET is_enabled = true
 WHERE flag_key IN ('brand_circle_followers_v1', 'brand_circle_extended_v1',
   'brand_circle_extended_controls_ios_v1', 'brand_circle_extended_controls_android_v1');

CREATE OR REPLACE FUNCTION pg_temp.ext(p_candidates uuid[] DEFAULT NULL) RETURNS uuid[] LANGUAGE sql AS $$
  SELECT COALESCE(array_agg(r.user_id ORDER BY r.user_id), '{}')
    FROM public.issue_1777_resolve_brand_circle_members('4962eeee-0000-4000-8000-0000000000b1', 'extended', p_candidates) r
$$;

-- W-01 Switch off: the circle equals the #1777 resolver's, row for row, for
-- every ring, the full build and every candidate build. The attendee with an
-- explicit on and no follower link (06) is not added.
UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'brand_circle_extended_default_on_v1';
DO $w1$
DECLARE v_ring text; v_cands uuid[]; v_diff bigint; v_all uuid[] := ARRAY(SELECT id FROM auth.users WHERE id::text LIKE '4962eeee-%' ORDER BY id);
BEGIN
  FOREACH v_ring IN ARRAY ARRAY['all', 'follower', 'extended'] LOOP
    FOR i IN 0..cardinality(v_all) + 1 LOOP
      v_cands := CASE WHEN i = 0 THEN NULL WHEN i > cardinality(v_all) THEN v_all ELSE ARRAY[v_all[i]] END;
      SELECT count(*) INTO v_diff FROM (
        (SELECT * FROM public.issue_1777_resolve_brand_circle_members('4962eeee-0000-4000-8000-0000000000b1', v_ring, v_cands)
         EXCEPT ALL
         SELECT * FROM pg_temp.issue_1777_main_resolver('4962eeee-0000-4000-8000-0000000000b1', v_ring, v_cands))
        UNION ALL
        (SELECT * FROM pg_temp.issue_1777_main_resolver('4962eeee-0000-4000-8000-0000000000b1', v_ring, v_cands)
         EXCEPT ALL
         SELECT * FROM public.issue_1777_resolve_brand_circle_members('4962eeee-0000-4000-8000-0000000000b1', v_ring, v_cands))
      ) d;
      IF v_diff <> 0 THEN
        RAISE EXCEPTION 'W-01 FAIL: switch off differs from #1777 (ring %, candidates %)', v_ring, v_cands;
      END IF;
    END LOOP;
  END LOOP;
  IF pg_temp.ext() <> ARRAY['4962eeee-0000-4000-8000-000000000004', '4962eeee-0000-4000-8000-000000000008',
       '4962eeee-0000-4000-8000-000000000009', '4962eeee-0000-4000-8000-00000000000a']::uuid[] THEN
    RAISE EXCEPTION 'W-01 FAIL: switch off circle = %', pg_temp.ext();
  END IF;
  IF EXISTS (SELECT 1 FROM public.issue_4962_circle_reasons('4962eeee-0000-4000-8000-0000000000b1',
       ARRAY['4962eeee-0000-4000-8000-000000000006'::uuid])) THEN
    RAISE EXCEPTION 'W-01 FAIL: switch off gives an attendee-only person a circle reason';
  END IF;
END;
$w1$;

-- W-02 Ownership: the circle admits a guest's contact only for an account the
-- canonical rule says owns it, switch on or off.
DO $w2$
BEGIN
  IF public.account_owns_contact('4962eeee-0000-4000-8000-00000000000c', 'guest-a-4962e@example.test', NULL) THEN
    RAISE EXCEPTION 'W-02 FAIL: fixture 0c already owns the address';
  END IF;
  IF NOT public.account_owns_contact('4962eeee-0000-4000-8000-00000000000d', 'guest-b-4962e@example.test', NULL) THEN
    RAISE EXCEPTION 'W-02 FAIL: fixture 0d does not own its address';
  END IF;
  IF '4962eeee-0000-4000-8000-00000000000c' = ANY(pg_temp.ext()) THEN
    RAISE EXCEPTION 'W-02 FAIL: switch off, an unproved contact joined';
  END IF;
END;
$w2$;
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'brand_circle_extended_default_on_v1';
DO $w3$
DECLARE v uuid[] := pg_temp.ext();
BEGIN
  IF '4962eeee-0000-4000-8000-00000000000c' = ANY(v)
     OR '4962eeee-0000-4000-8000-00000000000c' = ANY(pg_temp.ext(ARRAY['4962eeee-0000-4000-8000-00000000000c'::uuid])) THEN
    RAISE EXCEPTION 'W-03 FAIL: switch on, an unproved contact joined';
  END IF;
  IF EXISTS (SELECT 1 FROM public.issue_4962_circle_reasons('4962eeee-0000-4000-8000-0000000000b1',
       ARRAY['4962eeee-0000-4000-8000-00000000000c'::uuid])) THEN
    RAISE EXCEPTION 'W-03 FAIL: an unproved contact has a circle reason';
  END IF;
  IF '4962eeee-0000-4000-8000-0000000000b1' = ANY(private.issue_4962_attendee_brands(ARRAY['4962eeee-0000-4000-8000-00000000000c'::uuid])) THEN
    RAISE EXCEPTION 'W-03 FAIL: an unproved contact counts as attending the brand';
  END IF;
  -- Positive controls: a proved contact, an attendee with an account, a no-choice buyer.
  IF NOT (ARRAY['4962eeee-0000-4000-8000-00000000000d', '4962eeee-0000-4000-8000-000000000006',
                '4962eeee-0000-4000-8000-000000000007', '4962eeee-0000-4000-8000-000000000003']::uuid[] <@ v) THEN
    RAISE EXCEPTION 'W-03 FAIL: switch on circle = %', v;
  END IF;
  IF NOT ('4962eeee-0000-4000-8000-00000000000d' = ANY(pg_temp.ext(ARRAY['4962eeee-0000-4000-8000-00000000000d'::uuid]))) THEN
    RAISE EXCEPTION 'W-03 FAIL: candidate build misses a proved contact';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.issue_4962_circle_reasons('4962eeee-0000-4000-8000-0000000000b1',
       ARRAY['4962eeee-0000-4000-8000-00000000000d'::uuid]) r WHERE r.reason = 'attended_brand_event') THEN
    RAISE EXCEPTION 'W-03 FAIL: a proved contact has no attendance reason';
  END IF;
END;
$w3$;

-- W-04 Proof added later through a claim contact joins the person and marks
-- the brand dirty; revoking it takes them out and marks it again.
DELETE FROM public.brand_reach_dirty_queue;
INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via)
VALUES ('4962eeee-0000-4000-8000-00000000000c', 'email', 'guest-a-4962e@example.test', 'email_code');
DO $w4$
BEGIN
  IF NOT ('4962eeee-0000-4000-8000-00000000000c' = ANY(pg_temp.ext())) THEN
    RAISE EXCEPTION 'W-04 FAIL: a proved claim contact did not join';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_dirty_queue
                  WHERE brand_id = '4962eeee-0000-4000-8000-0000000000b1' AND scope IN ('extended', 'both')) THEN
    RAISE EXCEPTION 'W-04 FAIL: proving a contact did not mark the brand dirty';
  END IF;
END;
$w4$;
DELETE FROM public.brand_reach_dirty_queue;
UPDATE public.account_claim_contacts SET revoked_at = now() WHERE user_id = '4962eeee-0000-4000-8000-00000000000c';
DO $w4b$
BEGIN
  IF '4962eeee-0000-4000-8000-00000000000c' = ANY(pg_temp.ext()) THEN
    RAISE EXCEPTION 'W-04 FAIL: a revoked claim contact still counts';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_dirty_queue
                  WHERE brand_id = '4962eeee-0000-4000-8000-0000000000b1' AND scope IN ('extended', 'both')) THEN
    RAISE EXCEPTION 'W-04 FAIL: revoking a contact did not mark the brand dirty';
  END IF;
END;
$w4b$;

-- W-05 The circle code calls the canonical rule and does not restate it.
DO $w5$
DECLARE v_src text := pg_get_functiondef('private.issue_4962_owned_contacts(uuid[],text[],text[])'::regprocedure);
BEGIN
  IF position('public.account_owns_contact(' IN v_src) = 0 THEN
    RAISE EXCEPTION 'W-05 FAIL: owned contacts do not go through account_owns_contact';
  END IF;
  IF v_src ~* 'email_confirmed_at|email_verified|mfa_amr_claims' THEN
    RAISE EXCEPTION 'W-05 FAIL: owned contacts restate an ownership signal';
  END IF;
  IF pg_get_functiondef('private.issue_4962_brand_attendee_accounts(uuid,uuid[])'::regprocedure)
       ~* 'email_confirmed_at|email_verified|auth\.identities|verified_phone_identities' THEN
    RAISE EXCEPTION 'W-05 FAIL: attendee matching reads ownership signals directly';
  END IF;
  IF pg_get_functiondef('private.issue_4962_attendee_brands(uuid[])'::regprocedure)
       ~* 'email_confirmed_at|email_verified|auth\.identities|verified_phone_identities' THEN
    RAISE EXCEPTION 'W-05 FAIL: attendee brands read ownership signals directly';
  END IF;
END;
$w5$;

SELECT 'issue_4962_circle_reach_rework: PASS' AS result;
ROLLBACK;
