-- #4943 B12 (pg17, run as supabase_admin after the full replay): the exact
-- supabase_realtime table list.
-- MINGLA-INVARIANT: I-4943-B12-PUBLICATION-PINNED | issue #4943 | after every migration, supabase_realtime publishes exactly the public tables pinned below, and nothing outside public; adding or removing a publication table needs a migration, this pin and PUBLICATION_TABLES in .github/scripts/strict-grep/orch-0854-tickets-realtime-publication-paired.mjs, in the same PR
-- MINGLA-INVARIANT: I-4943-B12-DEAD-TABLES-UNPUBLISHED | issue #4943 | the ten tables no client listens to (team_mentions, pending_pair_invites, support_product_signals, venue_order_sessions, brand_guest_brand_reactions, board_message_reactions, community_posts, community_post_comments, leaderboard_presence, tag_along_requests) stay out of supabase_realtime
-- FAILS on revert of 20290313124943_issue_4943_b12_publication_trim.sql: PIN-2 and PIN-4 (the ten are published again on main's replay).
-- FAILS when a migration adds or drops a publication table without updating the pin: PIN-2 / PIN-3.
--
-- The supabase/postgres:17.4.1.075 image creates supabase_realtime (empty, not
-- FOR ALL TABLES) during its own init, as the hosted platform does, and every
-- migration's ADD TABLE runs against it; PIN-0 proves that precondition rather
-- than creating a stand-in, which would hide a replay that lost it.
-- The pin block below is read by the strict-grep gate: keep one quoted name
-- per table between the markers.
\set ON_ERROR_STOP 1
BEGIN;

CREATE TEMP TABLE b12_pin(tablename text PRIMARY KEY);
INSERT INTO b12_pin(tablename) VALUES
-- publication-pin:begin
  ('agent_activity_events'),
  ('board_card_messages'),
  ('board_card_rsvps'),
  ('board_messages'),
  ('board_participant_presence'),
  ('board_saved_cards'),
  ('board_votes'),
  ('brand_enquiries'),
  ('brand_group_reads'),
  ('calendar_entries'),
  ('chat_plans'),
  ('collaboration_invites'),
  ('collaboration_sessions'),
  ('conversation_participant_lifecycle'),
  ('conversation_participants'),
  ('conversation_presence'),
  ('conversations'),
  ('direct_message_reactions'),
  ('door_pay_codes'),
  ('event_rsvps'),
  ('friends'),
  ('group_join_requests'),
  ('guest_roster_change_events'),
  ('message_media_views'),
  ('messages'),
  ('notifications'),
  ('ops_app_error_signals'),
  ('orders'),
  ('pair_requests'),
  ('pairings'),
  ('reservations'),
  ('session_participants'),
  ('support_attachments'),
  ('support_tickets'),
  ('team_message_reactions'),
  ('team_messages'),
  ('team_thread_members'),
  ('team_threads'),
  ('ticket_checkout_sessions'),
  ('tickets'),
  ('venue_orders'),
  ('venue_till_sales'),
  ('venue_waitlist')
-- publication-pin:end
;

DO $pin$
DECLARE
  v_extra text;
  v_missing text;
  v_other text;
  v_count int;
BEGIN
  -- PIN-0: the platform publication exists and publishes named tables only.
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'T4943B12 FAIL: PIN-0 supabase_realtime does not exist after the replay';
  END IF;
  IF (SELECT puballtables FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'T4943B12 FAIL: PIN-0 supabase_realtime is FOR ALL TABLES';
  END IF;
  RAISE NOTICE 'PASS  PIN-0 supabase_realtime exists and lists its tables';

  -- PIN-1: the pin itself is the 43 tables (guards an edit that empties it).
  SELECT count(*) INTO v_count FROM b12_pin;
  IF v_count <> 43 THEN
    RAISE EXCEPTION 'T4943B12 FAIL: PIN-1 the pin lists % tables, expected 43', v_count;
  END IF;
  RAISE NOTICE 'PASS  PIN-1 the pin lists 43 tables';

  -- PIN-2: nothing published beyond the pin.
  SELECT string_agg(p.tablename, ', ' ORDER BY p.tablename) INTO v_extra
    FROM pg_publication_tables p
   WHERE p.pubname = 'supabase_realtime' AND p.schemaname = 'public'
     AND NOT EXISTS (SELECT 1 FROM b12_pin b WHERE b.tablename = p.tablename);
  IF v_extra IS NOT NULL THEN
    RAISE EXCEPTION 'T4943B12 FAIL: PIN-2 published but not pinned: %', v_extra;
  END IF;
  RAISE NOTICE 'PASS  PIN-2 no public table is published beyond the pin';

  -- PIN-3: every pinned table is published.
  SELECT string_agg(b.tablename, ', ' ORDER BY b.tablename) INTO v_missing
    FROM b12_pin b
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_publication_tables p
      WHERE p.pubname = 'supabase_realtime' AND p.schemaname = 'public' AND p.tablename = b.tablename);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'T4943B12 FAIL: PIN-3 pinned but not published: %', v_missing;
  END IF;
  RAISE NOTICE 'PASS  PIN-3 every pinned table is published';

  -- PIN-4: the ten dead tables are out (names the revert directly).
  SELECT string_agg(p.tablename, ', ' ORDER BY p.tablename) INTO v_extra
    FROM pg_publication_tables p
   WHERE p.pubname = 'supabase_realtime' AND p.schemaname = 'public'
     AND p.tablename IN ('team_mentions', 'pending_pair_invites', 'support_product_signals',
                         'venue_order_sessions', 'brand_guest_brand_reactions',
                         'board_message_reactions', 'community_posts', 'community_post_comments',
                         'leaderboard_presence', 'tag_along_requests');
  IF v_extra IS NOT NULL THEN
    RAISE EXCEPTION 'T4943B12 FAIL: PIN-4 tables nobody listens to are published again: %', v_extra;
  END IF;
  RAISE NOTICE 'PASS  PIN-4 the ten tables nobody listens to stay unpublished';

  -- PIN-5: nothing outside public is published.
  SELECT string_agg(p.schemaname || '.' || p.tablename, ', ' ORDER BY 1) INTO v_other
    FROM pg_publication_tables p
   WHERE p.pubname = 'supabase_realtime' AND p.schemaname <> 'public';
  IF v_other IS NOT NULL THEN
    RAISE EXCEPTION 'T4943B12 FAIL: PIN-5 non-public tables are published: %', v_other;
  END IF;
  RAISE NOTICE 'PASS  PIN-5 only public tables are published';
END
$pin$;
ROLLBACK;

-- PIN-6: the migration is idempotent; a second run (its own transaction)
-- changes nothing and raises nothing.
\ir ../20290313124943_issue_4943_b12_publication_trim.sql
BEGIN;
DO $again$
BEGIN
  IF (SELECT count(*) FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public') <> 43 THEN
    RAISE EXCEPTION 'T4943B12 FAIL: PIN-6 a second run of the trim changed the publication';
  END IF;
  RAISE NOTICE 'PASS  PIN-6 a second run of the trim is a no-op';
END
$again$;

ROLLBACK;
