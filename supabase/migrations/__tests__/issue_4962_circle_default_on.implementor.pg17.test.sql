-- #4962 — brand circle reach on by default, every attendee of a brand's own
-- events in its circle, and send checks that never rebuild the whole graph.
-- Runs on the fully applied migration chain.
--
-- MINGLA-INVARIANT: I-4962-FRIENDS-REACH-DEFAULT-ON | issue #4962 | With brand_circle_extended_default_on_v1 on, a person with no preference row counts in a brand's extended circle; an explicit off always wins (switch on or off); per-brand exits, blocks in either direction, private profiles, Book and follower precedence still exclude; turning off is always accepted. Supersedes I-3682-FRIENDS-REACH-OPT-IN.
-- MINGLA-INVARIANT: I-4962-CIRCLE-ATTENDEES | issue #4962 | Everyone who attended a brand's own events (ticket buyers and holders, going RSVPs and their guests, kept bookings, guest-list entries, comps) is in that brand's circle, including an account created later that proves the same email or phone; the brand is marked dirty when those rows or that proof change.
-- MINGLA-INVARIANT: I-4962-CIRCLE-SEND-ONE-RESOLVE | issue #4962 | A per-person or per-send circle check is driven by the candidates and never rebuilds the brand's whole friend graph; the push worklist and the combined Blast audience resolve the circle once per send.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

-- #4828 adds going RSVPs to the Book at once; this suite models attendees who
-- are NOT in the Book, so those triggers are off for this transaction only.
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

-- People: 01 owner, 02 root follower, 03 friend, 04 paired, 05 middle friend,
-- 06 friend of friend, 07 explicit off, 08 explicit on, 09 RSVP attendee,
-- 0a later sign-up by email, 0b later sign-up by phone, 0c blocked, 0d exited,
-- 0e private profile, 0f in the Book, 12 went to another brand's event with 02.
INSERT INTO auth.users(id, email) VALUES
  ('49620000-0000-4000-8000-000000000001', 'owner-4962@example.test'),
  ('49620000-0000-4000-8000-000000000002', NULL), ('49620000-0000-4000-8000-000000000003', NULL),
  ('49620000-0000-4000-8000-000000000004', NULL), ('49620000-0000-4000-8000-000000000005', NULL),
  ('49620000-0000-4000-8000-000000000006', NULL), ('49620000-0000-4000-8000-000000000007', NULL),
  ('49620000-0000-4000-8000-000000000008', NULL), ('49620000-0000-4000-8000-000000000009', NULL),
  ('49620000-0000-4000-8000-00000000000c', NULL), ('49620000-0000-4000-8000-00000000000d', NULL),
  ('49620000-0000-4000-8000-00000000000e', NULL), ('49620000-0000-4000-8000-00000000000f', NULL),
  ('49620000-0000-4000-8000-000000000012', NULL);
INSERT INTO public.creator_accounts(id, email)
VALUES ('49620000-0000-4000-8000-000000000001', 'owner-4962@example.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at) VALUES
  ('49620000-0000-4000-8000-000000000010', '49620000-0000-4000-8000-000000000001', 'Harmattan Club 4962', 'issue-4962-harmattan', 'USD', now(), now()),
  ('49620000-0000-4000-8000-000000000011', '49620000-0000-4000-8000-000000000001', 'Lantern Room 4962', 'issue-4962-lantern', 'USD', now(), now());
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode)
SELECT u.id, 'P' || right(u.id::text, 2), 'P' || right(u.id::text, 2), 'issue4962-' || right(u.id::text, 2), true, true,
  CASE WHEN u.id = '49620000-0000-4000-8000-00000000000e' THEN 'private' ELSE 'friends' END
FROM auth.users u WHERE u.id::text LIKE '49620000-0000-4000-8000-0000000000%'
  AND u.id <> '49620000-0000-4000-8000-000000000001';

INSERT INTO public.brand_follows(user_id, brand_id)
VALUES ('49620000-0000-4000-8000-000000000002', '49620000-0000-4000-8000-000000000010');
INSERT INTO public.friends(user_id, friend_user_id, status)
SELECT '49620000-0000-4000-8000-000000000002', x::uuid, 'accepted' FROM unnest(ARRAY[
  '49620000-0000-4000-8000-000000000003', '49620000-0000-4000-8000-000000000005',
  '49620000-0000-4000-8000-000000000007', '49620000-0000-4000-8000-000000000008',
  '49620000-0000-4000-8000-00000000000c', '49620000-0000-4000-8000-00000000000d',
  '49620000-0000-4000-8000-00000000000e', '49620000-0000-4000-8000-00000000000f']) x;
INSERT INTO public.friends(user_id, friend_user_id, status)
VALUES ('49620000-0000-4000-8000-000000000005', '49620000-0000-4000-8000-000000000006', 'accepted');
INSERT INTO public.pair_requests(id, sender_id, receiver_id, status)
VALUES ('49620000-3000-4000-8000-000000000001', '49620000-0000-4000-8000-000000000002', '49620000-0000-4000-8000-000000000004', 'accepted');
INSERT INTO public.pairings(user_a_id, user_b_id, pair_request_id)
VALUES ('49620000-0000-4000-8000-000000000002', '49620000-0000-4000-8000-000000000004', '49620000-3000-4000-8000-000000000001');
INSERT INTO public.brand_circle_preferences(user_id, extended_brand_reach_enabled, extended_brand_reach_decided_at) VALUES
  ('49620000-0000-4000-8000-000000000007', false, now()),
  ('49620000-0000-4000-8000-000000000008', true, now());
INSERT INTO public.blocked_users(blocker_id, blocked_id)
VALUES ('49620000-0000-4000-8000-00000000000c', '49620000-0000-4000-8000-000000000002');
INSERT INTO public.brand_circle_exits(brand_id, user_id, visibility_exited_at, delivery_exited_at)
VALUES ('49620000-0000-4000-8000-000000000010', '49620000-0000-4000-8000-00000000000d', now(), now());
INSERT INTO public.brand_people(brand_id, linked_user_id, display_name)
VALUES ('49620000-0000-4000-8000-000000000010', '49620000-0000-4000-8000-00000000000f', 'Book person');

INSERT INTO public.events(id, brand_id, title, slug, status, event_type) VALUES
  ('49620000-1000-4000-8000-000000000001', '49620000-0000-4000-8000-000000000010', 'Harmattan Night', 'issue-4962-night', 'scheduled', 'event'),
  ('49620000-1000-4000-8000-000000000002', '49620000-0000-4000-8000-000000000011', 'Lantern Supper', 'issue-4962-supper', 'scheduled', 'event');
INSERT INTO public.ticket_types(id, event_id, name) VALUES
  ('49620000-1200-4000-8000-000000000001', '49620000-1000-4000-8000-000000000001', 'GA'),
  ('49620000-1200-4000-8000-000000000002', '49620000-1000-4000-8000-000000000002', 'GA');
-- 09 RSVPs to the brand's own event (with an account).
INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, rsvp_status, approval_status)
VALUES ('49620000-2200-4000-8000-000000000001', '49620000-1000-4000-8000-000000000001',
  '49620000-0000-4000-8000-000000000009', 'RSVP attendee', 'going', 'approved');
-- 0a bought without an account (email); 0b RSVP'd without an account (phone).
INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, payment_status, source)
VALUES ('49620000-2000-4000-8000-000000000001', '49620000-1000-4000-8000-000000000001', NULL,
  'Later-4962@Example.test ', 'paid', 'manual_import');
INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, approval_status)
VALUES ('49620000-2100-4000-8000-000000000001', '49620000-2000-4000-8000-000000000001',
  '49620000-1200-4000-8000-000000000001', '49620000-1000-4000-8000-000000000001', '4962-q1', 'valid', 'auto');
INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status)
VALUES ('49620000-2200-4000-8000-000000000002', '49620000-1000-4000-8000-000000000001', NULL,
  'Phone attendee', 'nobody-proved-4962@example.test', '+1 (555) 555-0962', 'going', 'approved');
-- 02 and 12 both went to the other brand's paid event.
INSERT INTO public.orders(id, event_id, buyer_user_id, payment_status, source) VALUES
  ('49620000-2000-4000-8000-000000000002', '49620000-1000-4000-8000-000000000002', '49620000-0000-4000-8000-000000000002', 'paid', 'manual_import'),
  ('49620000-2000-4000-8000-000000000003', '49620000-1000-4000-8000-000000000002', '49620000-0000-4000-8000-000000000012', 'paid', 'manual_import');
INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, approval_status) VALUES
  ('49620000-2100-4000-8000-000000000002', '49620000-2000-4000-8000-000000000002', '49620000-1200-4000-8000-000000000002', '49620000-1000-4000-8000-000000000002', '4962-q2', 'valid', 'auto'),
  ('49620000-2100-4000-8000-000000000003', '49620000-2000-4000-8000-000000000003', '49620000-1200-4000-8000-000000000002', '49620000-1000-4000-8000-000000000002', '4962-q3', 'valid', 'auto');

UPDATE public.feature_flags SET is_enabled = true
 WHERE flag_key IN ('brand_circle_followers_v1', 'brand_circle_extended_v1',
   'brand_circle_extended_controls_ios_v1', 'brand_circle_extended_controls_android_v1');
UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'brand_circle_extended_default_on_v1';

CREATE TEMP TABLE issue_4962_ext AS SELECT NULL::uuid AS user_id WHERE false;
CREATE OR REPLACE FUNCTION pg_temp.ext_ids() RETURNS uuid[] LANGUAGE sql AS $$
  SELECT COALESCE(array_agg(r.user_id ORDER BY r.user_id), '{}')
    FROM public.issue_1777_resolve_brand_circle_members('49620000-0000-4000-8000-000000000010', 'extended', NULL) r
$$;

-- D-01 Switch off: only an explicit "on" counts (the old opt-in rule).
DO $d1$
BEGIN
  IF pg_temp.ext_ids() <> ARRAY['49620000-0000-4000-8000-000000000008'::uuid] THEN
    RAISE EXCEPTION 'D-01 FAIL: switch off, extended = %', pg_temp.ext_ids();
  END IF;
END;
$d1$;

-- D-02 Switch on: no row counts; explicit off, block, exit, private, Book and
-- the follower themself stay out. Wider links and attendees are in.
DELETE FROM public.brand_reach_dirty_queue;
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'brand_circle_extended_default_on_v1';
DO $d2$
DECLARE v uuid[] := pg_temp.ext_ids(); v_reason record;
BEGIN
  IF v <> ARRAY[
      '49620000-0000-4000-8000-000000000003', '49620000-0000-4000-8000-000000000004',
      '49620000-0000-4000-8000-000000000005', '49620000-0000-4000-8000-000000000006',
      '49620000-0000-4000-8000-000000000008', '49620000-0000-4000-8000-000000000009',
      '49620000-0000-4000-8000-000000000012']::uuid[] THEN
    RAISE EXCEPTION 'D-02 FAIL: switch on, extended = %', v;
  END IF;
  -- The flip marked the brand for refresh (its own trigger, not #4943's).
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_dirty_queue
                  WHERE brand_id = '49620000-0000-4000-8000-000000000010' AND scope IN ('extended', 'both')) THEN
    RAISE EXCEPTION 'D-02 FAIL: switching the default on did not mark the brand dirty';
  END IF;
  FOR v_reason IN SELECT * FROM public.issue_4962_circle_reasons('49620000-0000-4000-8000-000000000010', v) LOOP
    IF (v_reason.user_id = '49620000-0000-4000-8000-000000000003' AND v_reason.reason <> 'friend_follows')
       OR (v_reason.user_id = '49620000-0000-4000-8000-000000000004' AND v_reason.reason <> 'friend_follows')
       OR (v_reason.user_id = '49620000-0000-4000-8000-000000000006' AND v_reason.reason <> 'friend_of_friend_follows')
       OR (v_reason.user_id = '49620000-0000-4000-8000-000000000009'
           AND (v_reason.reason <> 'attended_brand_event' OR v_reason.event_title <> 'Harmattan Night'))
       OR (v_reason.user_id = '49620000-0000-4000-8000-000000000012'
           AND (v_reason.reason <> 'went_with_follower' OR v_reason.event_title IS NOT NULL)) THEN
      RAISE EXCEPTION 'D-02 FAIL: reason %', row_to_json(v_reason);
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.issue_4962_circle_reasons('49620000-0000-4000-8000-000000000010', v)) <> cardinality(v) THEN
    RAISE EXCEPTION 'D-02 FAIL: a member has no reason';
  END IF;
END;
$d2$;

-- D-03 A later account joins only through a contact it owns by
-- public.account_owns_contact (#4063); a confirmed sign-up address alone is not
-- that proof. The brand is marked dirty when the account proves the email or
-- the phone.
DELETE FROM public.brand_reach_dirty_queue;
INSERT INTO auth.users(id, email, email_confirmed_at)
VALUES ('49620000-0000-4000-8000-00000000000a', 'later-4962@example.test', now()),
       ('49620000-0000-4000-8000-00000000000b', NULL, NULL),
       ('49620000-0000-4000-8000-000000000013', 'unproved-4962@example.test', NULL);
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode) VALUES
  ('49620000-0000-4000-8000-00000000000a', 'Later', 'Later', 'issue4962-0a', true, true, 'friends'),
  ('49620000-0000-4000-8000-00000000000b', 'Phone', 'Phone', 'issue4962-0b', true, true, 'friends'),
  ('49620000-0000-4000-8000-000000000013', 'Unproved', 'Unproved', 'issue4962-13', true, true, 'friends');
INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, payment_status, source)
VALUES ('49620000-2000-4000-8000-000000000004', '49620000-1000-4000-8000-000000000001', NULL,
  'unproved-4962@example.test', 'paid', 'manual_import');
DO $d3_before$
BEGIN
  IF '49620000-0000-4000-8000-00000000000a' = ANY(pg_temp.ext_ids()) THEN
    RAISE EXCEPTION 'D-03 FAIL: a sign-up address the account never proved joined a brand circle';
  END IF;
END;
$d3_before$;
DELETE FROM public.brand_reach_dirty_queue;
INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via)
VALUES ('49620000-0000-4000-8000-00000000000a', 'email', 'later-4962@example.test', 'email_code');
DO $d3$
BEGIN
  IF NOT public.account_owns_contact('49620000-0000-4000-8000-00000000000a', 'later-4962@example.test', NULL) THEN
    RAISE EXCEPTION 'D-03 FAIL: fixture does not satisfy the canonical ownership rule';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_dirty_queue
                  WHERE brand_id = '49620000-0000-4000-8000-000000000010' AND scope IN ('extended', 'both')) THEN
    RAISE EXCEPTION 'D-03 FAIL: proving an attendee email did not mark the brand dirty';
  END IF;
  IF NOT ('49620000-0000-4000-8000-00000000000a' = ANY(pg_temp.ext_ids())) THEN
    RAISE EXCEPTION 'D-03 FAIL: verified email attendee missing: %', pg_temp.ext_ids();
  END IF;
  IF '49620000-0000-4000-8000-000000000013' = ANY(pg_temp.ext_ids()) THEN
    RAISE EXCEPTION 'D-03 FAIL: an unconfirmed email joined a brand circle';
  END IF;
  IF '49620000-0000-4000-8000-00000000000b' = ANY(pg_temp.ext_ids()) THEN
    RAISE EXCEPTION 'D-03 FAIL: phone attendee joined before proving the phone';
  END IF;
END;
$d3$;
DELETE FROM public.brand_reach_dirty_queue;
-- 0b is already materialized in the other brand's circle: proving a phone only
-- adds, so that row stays.
INSERT INTO public.brand_reach_members(brand_id, generation_id, user_id, ring, ring_order, display_name, reason_code)
VALUES ('49620000-0000-4000-8000-000000000011', gen_random_uuid(), '49620000-0000-4000-8000-00000000000b', 'extended', 3, 'P0b', 'extended_circle');
INSERT INTO public.verified_phone_identities(user_id, phone_e164)
VALUES ('49620000-0000-4000-8000-00000000000b', '+15555550962');
DO $d3b$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_members
                  WHERE brand_id = '49620000-0000-4000-8000-000000000011'
                    AND user_id = '49620000-0000-4000-8000-00000000000b') THEN
    RAISE EXCEPTION 'D-03 FAIL: proving a phone dropped the person from another brand''s circle';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_dirty_queue
                  WHERE brand_id = '49620000-0000-4000-8000-000000000010' AND scope IN ('extended', 'both')) THEN
    RAISE EXCEPTION 'D-03 FAIL: proving an attendee phone did not mark the brand dirty';
  END IF;
  IF NOT ('49620000-0000-4000-8000-00000000000b' = ANY(pg_temp.ext_ids())) THEN
    RAISE EXCEPTION 'D-03 FAIL: verified phone attendee missing';
  END IF;
END;
$d3b$;

-- D-04 Attendance sources: RSVP changes mark the brand dirty; a declined
-- RSVP, an explicit off and a brand exit all take an attendee out.
DELETE FROM public.brand_reach_dirty_queue;
UPDATE public.event_rsvps SET rsvp_status = 'not_going' WHERE id = '49620000-2200-4000-8000-000000000001';
DO $d4$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_dirty_queue
                  WHERE brand_id = '49620000-0000-4000-8000-000000000010' AND scope IN ('extended', 'both')) THEN
    RAISE EXCEPTION 'D-04 FAIL: an RSVP change did not mark the brand dirty';
  END IF;
  IF '49620000-0000-4000-8000-000000000009' = ANY(pg_temp.ext_ids()) THEN
    RAISE EXCEPTION 'D-04 FAIL: a not-going RSVP still counts';
  END IF;
END;
$d4$;
UPDATE public.event_rsvps SET rsvp_status = 'going' WHERE id = '49620000-2200-4000-8000-000000000001';
INSERT INTO public.brand_circle_preferences(user_id, extended_brand_reach_enabled, extended_brand_reach_decided_at)
VALUES ('49620000-0000-4000-8000-00000000000a', false, now());
INSERT INTO public.brand_circle_exits(brand_id, user_id, visibility_exited_at, delivery_exited_at)
VALUES ('49620000-0000-4000-8000-000000000010', '49620000-0000-4000-8000-00000000000b', now(), now());
DO $d4b$
BEGIN
  IF '49620000-0000-4000-8000-00000000000a' = ANY(pg_temp.ext_ids()) THEN
    RAISE EXCEPTION 'D-04 FAIL: explicit off did not beat attendance';
  END IF;
  IF '49620000-0000-4000-8000-00000000000b' = ANY(pg_temp.ext_ids()) THEN
    RAISE EXCEPTION 'D-04 FAIL: a brand exit did not beat attendance';
  END IF;
  IF NOT ('49620000-0000-4000-8000-000000000009' = ANY(pg_temp.ext_ids())) THEN
    RAISE EXCEPTION 'D-04 FAIL: going RSVP missing';
  END IF;
  -- A block between the attendee and the brand's follower does not matter
  -- (no follower links them); the host's own block is applied at read time.
END;
$d4b$;

-- D-05 Bookings, guest-list entries and comps count too (fixtures written
-- with replica role: those tables need venue rows this suite does not model).
DO $d5$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users(id, email, email_confirmed_at) VALUES
    ('49620000-0000-4000-8000-000000000014', NULL, NULL),
    ('49620000-0000-4000-8000-000000000015', NULL, NULL),
    ('49620000-0000-4000-8000-000000000016', 'comp-4962@example.test', now()),
    ('49620000-0000-4000-8000-000000000017', NULL, NULL);
  INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode) VALUES
    ('49620000-0000-4000-8000-000000000014', 'Booker', 'Booker', 'issue4962-14', true, true, 'friends'),
    ('49620000-0000-4000-8000-000000000015', 'Lister', 'Lister', 'issue4962-15', true, true, 'friends'),
    ('49620000-0000-4000-8000-000000000016', 'Comp', 'Comp', 'issue4962-16', true, true, 'friends'),
    ('49620000-0000-4000-8000-000000000017', 'Cancelled', 'Cancelled', 'issue4962-17', true, true, 'friends');
  INSERT INTO public.verified_phone_identities(user_id, phone_e164)
  VALUES ('49620000-0000-4000-8000-000000000015', '+15555550963');
  INSERT INTO public.account_claim_contacts(user_id, channel, value, verified_via)
  VALUES ('49620000-0000-4000-8000-000000000016', 'email', 'comp-4962@example.test', 'email_code');
  INSERT INTO public.reservations(id, brand_id, venue_id, reserved_for, party_size, status, consumer_user_id)
  VALUES ('49620000-4000-4000-8000-000000000001', '49620000-0000-4000-8000-000000000010',
    '49620000-4100-4000-8000-000000000001', now(), 2, 'completed', '49620000-0000-4000-8000-000000000014'),
    ('49620000-4000-4000-8000-000000000002', '49620000-0000-4000-8000-000000000010',
    '49620000-4100-4000-8000-000000000001', now(), 2, 'cancelled_by_guest', '49620000-0000-4000-8000-000000000017');
  INSERT INTO public.venue_guest_list_entries(id, venue_id, brand_id, local_date, guest_name, phone_e164, added_by_kind, added_by_user, status)
  VALUES ('49620000-4200-4000-8000-000000000001', '49620000-4100-4000-8000-000000000001',
    '49620000-0000-4000-8000-000000000010', current_date, 'Lister', '+15555550963', 'staff',
    '49620000-0000-4000-8000-000000000001', 'on_list');
  INSERT INTO public.guest_comp_entries(id, brand_id, event_id, occurrence_at, guest_name, guest_email_norm, source, source_ref, issued_by, status)
  VALUES ('49620000-4300-4000-8000-000000000001', '49620000-0000-4000-8000-000000000010',
    '49620000-1000-4000-8000-000000000001', now(), 'Comp', 'comp-4962@example.test', 'host',
    '49620000-4300-4000-8000-000000000002', '49620000-0000-4000-8000-000000000001', 'active');
  SET LOCAL session_replication_role = origin;
  IF NOT (ARRAY['49620000-0000-4000-8000-000000000014', '49620000-0000-4000-8000-000000000015',
                '49620000-0000-4000-8000-000000000016']::uuid[] <@ pg_temp.ext_ids()) THEN
    RAISE EXCEPTION 'D-05 FAIL: booking / guest list / comp attendee missing: %', pg_temp.ext_ids();
  END IF;
  IF '49620000-0000-4000-8000-000000000017' = ANY(pg_temp.ext_ids()) THEN
    RAISE EXCEPTION 'D-05 FAIL: a cancelled booking still counts';
  END IF;
END;
$d5$;

-- D-06 Explorer: on by default reads as on; turning off always works, even
-- from a build or platform whose controls are not live; turning on does not.
UPDATE public.feature_flags SET is_enabled = false
 WHERE flag_key IN ('brand_circle_extended_controls_ios_v1', 'brand_circle_extended_controls_android_v1');
SELECT set_config('request.jwt.claim.sub', '49620000-0000-4000-8000-000000000003', true);
SELECT set_config('request.jwt.claims', '{"sub":"49620000-0000-4000-8000-000000000003","role":"authenticated"}', true);
DO $d6$
DECLARE v jsonb;
BEGIN
  v := public.issue_3682_explorer_friends_reach_v1('ios');
  IF NOT (v ->> 'extendedEnabled')::boolean OR NOT (v ->> 'isDefault')::boolean OR NOT (v ->> 'defaultOn')::boolean THEN
    RAISE EXCEPTION 'D-06 FAIL: default read %', v;
  END IF;
  BEGIN
    PERFORM public.issue_3682_set_friends_reach_v1('web', true);
    RAISE EXCEPTION 'D-06 FAIL: turning on accepted while controls are off';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  v := public.issue_3682_set_friends_reach_v1(NULL, false);
  IF (v ->> 'extendedEnabled')::boolean OR (v ->> 'isDefault')::boolean OR v ->> 'decidedAt' IS NULL THEN
    RAISE EXCEPTION 'D-06 FAIL: off write %', v;
  END IF;
  v := public.issue_3682_set_friends_reach_v1('web', false);
  IF (v ->> 'extendedEnabled')::boolean THEN
    RAISE EXCEPTION 'D-06 FAIL: second off write %', v;
  END IF;
END;
$d6$;
RESET ROLE;
DO $d6b$
BEGIN
  IF '49620000-0000-4000-8000-000000000003' = ANY(pg_temp.ext_ids()) THEN
    RAISE EXCEPTION 'D-06 FAIL: switched off but still in the circle';
  END IF;
END;
$d6b$;
UPDATE public.feature_flags SET is_enabled = true
 WHERE flag_key IN ('brand_circle_extended_controls_ios_v1', 'brand_circle_extended_controls_android_v1');

-- D-07 Push send check: the circle answer passed in is used as is, and the
-- 3-arg form still re-resolves the one person.
DO $d7$
BEGIN
  IF public.issue_4962_campaign_push_reason('49620000-0000-4000-8000-000000000010',
       '49620000-0000-4000-8000-000000000004', 'extended', false) <> 'left_circle' THEN
    RAISE EXCEPTION 'D-07 FAIL: precomputed not-in-circle ignored';
  END IF;
  IF public.issue_3682_campaign_push_reason('49620000-0000-4000-8000-000000000010',
       '49620000-0000-4000-8000-000000000007', 'extended') <> 'left_circle' THEN
    RAISE EXCEPTION 'D-07 FAIL: explicit off reached by push';
  END IF;
END;
$d7$;

-- D-08 Switch the default off again: everyone without an explicit "on" is
-- dropped from the materialized circle at once.
INSERT INTO public.brand_reach_members(brand_id, generation_id, user_id, ring, ring_order, display_name, reason_code)
VALUES ('49620000-0000-4000-8000-000000000010', gen_random_uuid(), '49620000-0000-4000-8000-000000000004', 'extended', 3, 'P04', 'extended_circle'),
       ('49620000-0000-4000-8000-000000000010', gen_random_uuid(), '49620000-0000-4000-8000-000000000008', 'extended', 3, 'P08', 'extended_circle');
UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'brand_circle_extended_default_on_v1';
DO $d8$
BEGIN
  IF EXISTS (SELECT 1 FROM public.brand_reach_members WHERE user_id = '49620000-0000-4000-8000-000000000004') THEN
    RAISE EXCEPTION 'D-08 FAIL: default off left a no-choice member materialized';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_members WHERE user_id = '49620000-0000-4000-8000-000000000008') THEN
    RAISE EXCEPTION 'D-08 FAIL: default off dropped an explicit on';
  END IF;
END;
$d8$;
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'brand_circle_extended_default_on_v1';

-- D-10 Losing a proved phone takes the person out at once, and every brand
-- whose row went is marked dirty so the refresh restores the circles they
-- still belong to (the #4943 queue, never a direct refresh).
DELETE FROM public.brand_reach_dirty_queue;
DELETE FROM public.brand_reach_members WHERE user_id = '49620000-0000-4000-8000-00000000000b';
INSERT INTO public.brand_reach_members(brand_id, generation_id, user_id, ring, ring_order, display_name, reason_code)
VALUES ('49620000-0000-4000-8000-000000000011', gen_random_uuid(), '49620000-0000-4000-8000-00000000000b', 'extended', 3, 'P0b', 'extended_circle');
DELETE FROM public.verified_phone_identities WHERE user_id = '49620000-0000-4000-8000-00000000000b';
DO $d10$
BEGIN
  IF EXISTS (SELECT 1 FROM public.brand_reach_members WHERE user_id = '49620000-0000-4000-8000-00000000000b') THEN
    RAISE EXCEPTION 'D-10 FAIL: a lost phone left materialized rows';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_dirty_queue
                  WHERE brand_id = '49620000-0000-4000-8000-000000000011' AND scope IN ('extended', 'both')) THEN
    RAISE EXCEPTION 'D-10 FAIL: a brand that lost a row was not marked dirty';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brand_reach_dirty_queue
                  WHERE brand_id = '49620000-0000-4000-8000-000000000010' AND scope IN ('extended', 'both')) THEN
    RAISE EXCEPTION 'D-10 FAIL: the attendee brand of the lost phone was not marked dirty';
  END IF;
END;
$d10$;

-- D-09 Scale: a brand with 200 followers who all went to one 1,500-buyer
-- event. The whole graph is 300,000 paths. A per-person check and a 300-person
-- send check are driven by the candidates and stay far below one full build.
DO $d9_fixture$
BEGIN
  -- Bulk fixture: source triggers are not under test here (D-02..D-04 cover them).
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at)
  VALUES ('49620000-0000-4000-8000-000000000020', '49620000-0000-4000-8000-000000000001', 'Scale Brand 4962', 'issue-4962-scale', 'USD', now(), now());
  INSERT INTO public.events(id, brand_id, title, slug, status, event_type)
  VALUES ('49620000-1000-4000-8000-000000000020', '49620000-0000-4000-8000-000000000011', 'Big Night', 'issue-4962-big', 'scheduled', 'event');
  INSERT INTO public.ticket_types(id, event_id, name)
  VALUES ('49620000-1200-4000-8000-000000000020', '49620000-1000-4000-8000-000000000020', 'GA');
  INSERT INTO auth.users(id) SELECT md5('issue-4962-scale-' || i)::uuid FROM generate_series(1, 1500) i;
  INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode)
  SELECT md5('issue-4962-scale-' || i)::uuid, 'Guest', 'Guest ' || i, 'issue4962-scale-' || i, true, true, 'friends'
    FROM generate_series(1, 1500) i;
  INSERT INTO public.orders(id, event_id, buyer_user_id, payment_status, source)
  SELECT md5('issue-4962-order-' || i)::uuid, '49620000-1000-4000-8000-000000000020',
    md5('issue-4962-scale-' || i)::uuid, 'paid', 'manual_import' FROM generate_series(1, 1500) i;
  INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, approval_status)
  SELECT md5('issue-4962-ticket-' || i)::uuid, md5('issue-4962-order-' || i)::uuid,
    '49620000-1200-4000-8000-000000000020', '49620000-1000-4000-8000-000000000020',
    'issue-4962-scale-q' || i, 'valid', 'auto' FROM generate_series(1, 1500) i;
  INSERT INTO public.brand_follows(user_id, brand_id)
  SELECT md5('issue-4962-scale-' || i)::uuid, '49620000-0000-4000-8000-000000000020' FROM generate_series(1, 200) i;
  SET LOCAL session_replication_role = origin;
END;
$d9_fixture$;
ANALYZE auth.users; ANALYZE public.orders; ANALYZE public.tickets; ANALYZE public.brand_follows; ANALYZE public.profiles;
DO $d9$
DECLARE
  v_t timestamptz; v_full interval; v_one interval; v_set interval; v_n bigint; v_ids uuid[];
  v_rounds integer := 300;
BEGIN
  v_t := clock_timestamp();
  SELECT count(*) INTO v_n FROM public.issue_1777_resolve_brand_circle_members('49620000-0000-4000-8000-000000000020', 'extended', NULL);
  v_full := clock_timestamp() - v_t;
  IF v_n <> 1300 THEN RAISE EXCEPTION 'D-09 FAIL: fixture circle size %', v_n; END IF;

  v_ids := ARRAY(SELECT md5('issue-4962-scale-' || i)::uuid FROM generate_series(201, 200 + v_rounds) i);
  v_t := clock_timestamp();
  FOR i IN 1..v_rounds LOOP
    PERFORM 1 FROM public.issue_1777_resolve_brand_circle_members('49620000-0000-4000-8000-000000000020', 'extended', ARRAY[v_ids[i]]);
  END LOOP;
  v_one := (clock_timestamp() - v_t) / v_rounds;

  v_t := clock_timestamp();
  SELECT count(*) INTO v_n FROM public.issue_1777_resolve_brand_circle_members('49620000-0000-4000-8000-000000000020', 'extended', v_ids);
  v_set := clock_timestamp() - v_t;
  IF v_n <> v_rounds THEN RAISE EXCEPTION 'D-09 FAIL: set check found % of %', v_n, v_rounds; END IF;

  RAISE NOTICE 'D-09 timing: full build %, one person %, % people at once %', v_full, v_one, v_rounds, v_set;
  -- Before #4962 each per-person check WAS a full build. Now one person must
  -- cost well under a tenth of it, and a whole 300-person send under half.
  IF v_one * 10 > v_full THEN
    RAISE EXCEPTION 'D-09 FAIL: a per-person check costs % against a full build of %', v_one, v_full;
  END IF;
  IF v_set * 2 > v_full OR v_set > interval '3 seconds' THEN
    RAISE EXCEPTION 'D-09 FAIL: a 300-person send check took % (full build %)', v_set, v_full;
  END IF;
END;
$d9$;

SELECT 'issue_4962_circle_default_on: PASS' AS result;
ROLLBACK;
