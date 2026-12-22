\set ON_ERROR_STOP on

-- #4943 dead-feature removal, migration M1 (20290311014943), on the fully
-- replayed PG17 schema. Everything rolls back.
--
-- MINGLA-INVARIANT: I-4943-NO-SHELL-BOARDS | issue #4943 | creating a group chat or admitting a member writes no boards or board_collaborators row; create_group_chat still returns the boardId key, always NULL, until the PR-B drop.
-- MINGLA-INVARIANT: I-4943-BOARD-VOTES-SESSION-ONLY | issue #4943 | board_votes is readable and deletable only through the session branch (is_session_participant); no board_votes policy references boards.
-- MINGLA-INVARIANT: I-4943-DEAD-FEATURES-GONE | issue #4943 | the leaderboard, seed map, taste match, tag-along, board thread/typing/card and location history tables, the ten backup/archive tables, their two cron jobs, their realtime publication entries and their helper functions are absent; GPS collection (user_map_settings) is untouched.
--
--   M1-1  create_group_chat: no boards / board_collaborators rows, boardId NULL
--   M1-2  issue_4435_admit_member adds no board_collaborators row
--   M1-3  completing a session succeeds (trg_collab_session_end is gone)
--   M1-4  recalculate_user_level runs
--   M1-5  board_votes: a participant reads and deletes their vote via the
--         session; a stranger sees nothing; no policy names boards
--   M1-6  crons, publication, tables and functions are gone; user_map_settings stays
--   M1-7  get_paired_friend_last_location: preferences behind the pairing gate,
--         nothing for an unpaired viewer
--   M1-8  execute_undo_action has no Boards branches and still undoes a vote
--
-- FAILS-ON-REVERT: with the old create_group_chat M1-1 sees one new boards row and
-- a non-NULL boardId; with the old admit_member M1-2 sees a board seat; without
-- the drops M1-6 finds the tables, jobs and functions; with the old bv_select M1-5
-- finds a boards reference in pg_policies.

BEGIN;

DO $realtime_stub$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    ALTER TABLE public.collaboration_sessions
      DISABLE TRIGGER tr_collaboration_sessions_broadcast_session_updated;
  END IF;
END $realtime_stub$;

DELETE FROM public.app_config WHERE config_key = 'global_plus_access';
INSERT INTO public.app_config(config_key, config_value) VALUES ('global_plus_access', 'true');

CREATE TEMP TABLE k43(tag text PRIMARY KEY, id uuid NOT NULL);
-- The helpers below switch to authenticated/postgres; the suite's temp table must stay readable.
GRANT ALL ON k43 TO PUBLIC;
CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM k43 WHERE tag = p_tag $f$;
CREATE FUNCTION pg_temp.as_user(p_tag text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid := pg_temp.u(p_tag);
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);
END $f$;
CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_label; END IF;
  RAISE NOTICE 'PASS %', p_label;
END $f$;
CREATE FUNCTION pg_temp.call_as(p_tag text, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.as_user(p_tag);
  PERFORM set_config('role', 'authenticated', true);
  EXECUTE p_sql INTO r;
  PERFORM set_config('role', 'postgres', true);
  RETURN r;
END $f$;
CREATE FUNCTION pg_temp.count_as(p_tag text, p_sql text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE r bigint;
BEGIN
  PERFORM pg_temp.as_user(p_tag);
  PERFORM set_config('role', 'authenticated', true);
  EXECUTE p_sql INTO r;
  PERFORM set_config('role', 'postgres', true);
  RETURN r;
END $f$;

DO $fixture$
DECLARE v_tag text; v_id uuid;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['a', 'b', 'c', 'p', 'q'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users(id, email) VALUES (v_id, 'm1-' || v_tag || '-' || v_id || '@example.test');
    INSERT INTO public.profiles(id, email, first_name, display_name)
      VALUES (v_id, 'm1-' || v_tag || '-' || v_id || '@example.test', initcap(v_tag), initcap(v_tag))
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO k43 VALUES (v_tag, v_id);
  END LOOP;
  INSERT INTO public.friends(user_id, friend_user_id, status) VALUES
    (pg_temp.u('a'), pg_temp.u('b'), 'accepted'), (pg_temp.u('b'), pg_temp.u('a'), 'accepted');
END $fixture$;

-- ── M1-1, M1-2, M1-3 ───────────────────────────────────────────────────────
DO $groups$
DECLARE
  v_boards bigint := (SELECT count(*) FROM public.boards);
  v_seats bigint := (SELECT count(*) FROM public.board_collaborators);
  r jsonb; v_s uuid;
BEGIN
  r := pg_temp.call_as('a', format($$SELECT public.create_group_chat('M1 crew', ARRAY[%L]::uuid[])$$, pg_temp.u('b')));
  v_s := (r ->> 'sessionId')::uuid;
  PERFORM pg_temp.ok('M1-1 create_group_chat makes the live group (creator and friend accepted)',
    v_s IS NOT NULL
    AND (SELECT count(*) FROM public.session_participants WHERE session_id = v_s AND has_accepted) = 2);
  PERFORM pg_temp.ok('M1-1 no boards or board_collaborators rows, no board_id, and boardId is present and NULL',
    (SELECT count(*) FROM public.boards) = v_boards
    AND (SELECT count(*) FROM public.board_collaborators) = v_seats
    AND (SELECT board_id IS NULL FROM public.collaboration_sessions WHERE id = v_s)
    AND r ? 'boardId' AND jsonb_typeof(r -> 'boardId') = 'null');
  INSERT INTO k43 VALUES ('s', v_s);

  PERFORM public.issue_4435_admit_member(v_s, pg_temp.u('c'), pg_temp.u('a'), 'friends_list');
  PERFORM pg_temp.ok('M1-2 issue_4435_admit_member admits without a board seat',
    EXISTS (SELECT 1 FROM public.session_participants WHERE session_id = v_s AND user_id = pg_temp.u('c') AND has_accepted)
    AND (SELECT count(*) FROM public.board_collaborators) = v_seats);

  -- A session with a board_id from before M1 (installed apps) still admits without a seat.
  UPDATE public.collaboration_sessions SET board_id = (SELECT id FROM public.boards LIMIT 1) WHERE id = v_s
    AND EXISTS (SELECT 1 FROM public.boards);
  PERFORM public.issue_4435_admit_member(v_s, pg_temp.u('q'), pg_temp.u('a'), 'friends_list');
  PERFORM pg_temp.ok('M1-2 an old session that still has a board_id gets no board seat either',
    (SELECT count(*) FROM public.board_collaborators) = v_seats);

  UPDATE public.collaboration_sessions SET status = 'completed' WHERE id = v_s;
  PERFORM pg_temp.ok('M1-3 completing a session succeeds and nothing listens for leaderboard presence',
    (SELECT status FROM public.collaboration_sessions WHERE id = v_s) = 'completed'
    AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_collab_session_end'));
  UPDATE public.collaboration_sessions SET status = 'active' WHERE id = v_s;
END $groups$;

-- ── M1-4 ───────────────────────────────────────────────────────────────────
-- Two statements: a row written by a function is not visible to the same statement's snapshot.
SELECT pg_temp.ok('M1-4 recalculate_user_level runs (it no longer touches leaderboard_presence)',
  public.recalculate_user_level(pg_temp.u('a')) >= 1);
SELECT pg_temp.ok('M1-4 and stores the level', EXISTS (SELECT 1 FROM public.user_levels WHERE user_id = pg_temp.u('a')));

-- ── M1-5 ───────────────────────────────────────────────────────────────────
DO $votes$
DECLARE v_s uuid := pg_temp.u('s'); v_card uuid; v_vote uuid;
BEGIN
  INSERT INTO public.board_saved_cards(session_id, experience_id, card_data, saved_by)
    VALUES (v_s, 'm1-card', '{"title":"M1"}'::jsonb, pg_temp.u('a')) RETURNING id INTO v_card;
  INSERT INTO public.board_votes(session_id, saved_card_id, user_id, vote_type)
    VALUES (v_s, v_card, pg_temp.u('a'), 'up') RETURNING id INTO v_vote;
  INSERT INTO k43 VALUES ('vote', v_vote);
  PERFORM pg_temp.ok('M1-5 a member reads the session vote; a stranger reads nothing',
    pg_temp.count_as('b', format('SELECT count(*) FROM public.board_votes WHERE id = %L', v_vote)) = 1
    AND pg_temp.count_as('p', format('SELECT count(*) FROM public.board_votes WHERE id = %L', v_vote)) = 0);
  PERFORM pg_temp.count_as('p', format('WITH d AS (DELETE FROM public.board_votes WHERE id = %L RETURNING 1) SELECT count(*) FROM d', v_vote));
  PERFORM pg_temp.ok('M1-5 a stranger cannot delete the vote', EXISTS (SELECT 1 FROM public.board_votes WHERE id = v_vote));
  PERFORM pg_temp.ok('M1-5 the voter deletes their own vote through the session',
    pg_temp.count_as('a', format('WITH d AS (DELETE FROM public.board_votes WHERE id = %L RETURNING 1) SELECT count(*) FROM d', v_vote)) = 1);
  PERFORM pg_temp.ok('M1-5 no board_votes policy references boards; the two board-only policies are gone',
    NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'board_votes'
                AND (coalesce(qual, '') ~ '\mboards\M' OR coalesce(with_check, '') ~ '\mboards\M'))
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'board_votes'
                    AND policyname IN ('Users can view votes in boards they have access to', 'Users can vote on cards in boards they have access to'))
    AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'board_votes' AND policyname = 'bv_select')
    AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'board_votes' AND policyname = 'bv_delete'));
END $votes$;

-- ── M1-6 ───────────────────────────────────────────────────────────────────
SELECT pg_temp.ok('M1-6 the two dead crons are gone from cron.job and the registry',
  NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('cleanup-stale-leaderboard-presence', 'expire-tag-along-requests'))
  AND NOT EXISTS (SELECT 1 FROM public.ops_cron_registry WHERE jobname IN ('cleanup-stale-leaderboard-presence', 'expire-tag-along-requests')));
SELECT pg_temp.ok('M1-6 supabase_realtime no longer publishes leaderboard_presence or tag_along_requests',
  NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime'
              AND tablename IN ('leaderboard_presence', 'tag_along_requests')));
SELECT pg_temp.ok('M1-6 every dropped table is gone: ' || coalesce((
    SELECT string_agg(t, ', ') FROM unnest(ARRAY[
      'leaderboard_presence', 'seed_map_presence', 'user_taste_matches', 'tag_along_requests',
      'board_threads', 'board_typing_indicators', 'board_cards', 'user_location_history',
      '_backup_user_sessions', '_backup_profiles', '_backup_messages', '_backup_friends',
      '_orch_0588_dead_cards_backup', '_orch_0588_dead_stops_backup', '_archive_orch_0734_signal_anchors',
      'admin_backfill_log_archive_orch_0671', '_archive_card_pool_stops', '_archive_card_pool']) t
    WHERE to_regclass('public.' || quote_ident(t)) IS NOT NULL), 'none'),
  NOT EXISTS (SELECT 1 FROM unnest(ARRAY[
      'leaderboard_presence', 'seed_map_presence', 'user_taste_matches', 'tag_along_requests',
      'board_threads', 'board_typing_indicators', 'board_cards', 'user_location_history',
      '_backup_user_sessions', '_backup_profiles', '_backup_messages', '_backup_friends',
      '_orch_0588_dead_cards_backup', '_orch_0588_dead_stops_backup', '_archive_orch_0734_signal_anchors',
      'admin_backfill_log_archive_orch_0671', '_archive_card_pool_stops', '_archive_card_pool']) t
    WHERE to_regclass('public.' || quote_ident(t)) IS NOT NULL));
SELECT pg_temp.ok('M1-6 the dead helper functions are gone',
  to_regprocedure('public.handle_collab_session_end()') IS NULL
  AND to_regprocedure('public.compute_taste_match(uuid,uuid)') IS NULL
  AND to_regprocedure('public.truncate_seed_map_presence()') IS NULL
  AND to_regprocedure('public.get_seed_stats_per_city()') IS NULL
  AND to_regprocedure('public.get_user_frequent_locations(uuid,integer)') IS NULL
  AND to_regprocedure('public.add_board_card()') IS NULL);
SELECT pg_temp.ok('M1-6 kept: boards, board messages, collaboration_sessions.board_id (PR-B), user_map_settings (GPS), board_votes and the group tables',
  to_regclass('public.boards') IS NOT NULL
  AND to_regclass('public.board_messages') IS NOT NULL
  AND to_regclass('public.board_collaborators') IS NOT NULL
  AND to_regclass('public.user_map_settings') IS NOT NULL
  AND to_regclass('public.board_votes') IS NOT NULL
  AND to_regclass('public.board_saved_cards') IS NOT NULL
  AND EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'collaboration_sessions' AND column_name = 'board_id')
  AND to_regclass('public._archive_orch_0700_doomed_columns') IS NOT NULL);
SELECT pg_temp.ok('M1-6 nothing still depends on a dropped table (no function body names one)',
  NOT EXISTS (SELECT 1 FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace
                AND p.proname NOT IN ('audit_overbroad_table_grants', 'issue_1647_drop_expired_archives', 'issue_1647_record_archive_export')
                AND p.prosrc ~ '\m(leaderboard_presence|seed_map_presence|user_taste_matches|tag_along_requests|board_threads|board_typing_indicators|board_cards|user_location_history)\M'));

-- ── M1-7 ───────────────────────────────────────────────────────────────────
DO $paired$
DECLARE v_lo uuid; v_hi uuid; v_req uuid := gen_random_uuid(); v_lat double precision; v_lng double precision; v_n int;
BEGIN
  v_lo := LEAST(pg_temp.u('p'), pg_temp.u('q'));
  v_hi := GREATEST(pg_temp.u('p'), pg_temp.u('q'));
  INSERT INTO public.pair_requests(id, sender_id, receiver_id, status) VALUES (v_req, v_lo, v_hi, 'accepted');
  INSERT INTO public.pairings(user_a_id, user_b_id, pair_request_id) VALUES (v_lo, v_hi, v_req);
  INSERT INTO public.preferences(profile_id, custom_lat, custom_lng) VALUES (pg_temp.u('q'), 51.5, -0.12)
    ON CONFLICT (profile_id) DO UPDATE SET custom_lat = 51.5, custom_lng = -0.12;
  SELECT latitude, longitude INTO v_lat, v_lng FROM public.get_paired_friend_last_location(pg_temp.u('p'), pg_temp.u('q'));
  PERFORM pg_temp.ok('M1-7 a paired viewer gets the friend''s preference location', v_lat = 51.5 AND v_lng = -0.12);
  SELECT count(*) INTO v_n FROM public.get_paired_friend_last_location(pg_temp.u('a'), pg_temp.u('q'));
  PERFORM pg_temp.ok('M1-7 an unpaired viewer gets nothing', v_n = 0);
END $paired$;

-- ── M1-8 ───────────────────────────────────────────────────────────────────
DO $undo$
DECLARE v_s uuid := pg_temp.u('s'); v_card uuid; v_vote uuid; v_def text;
BEGIN
  v_def := pg_get_functiondef('public.execute_undo_action(text,uuid)'::regprocedure);
  PERFORM pg_temp.ok('M1-8 execute_undo_action no longer names boards or board_cards',
    v_def !~ '\m(boards|board_cards)\M' AND v_def !~ 'finalize_undo' AND v_def !~ 'board_archive');
  SELECT id INTO v_card FROM public.board_saved_cards WHERE session_id = v_s AND experience_id = 'm1-card';
  INSERT INTO public.board_votes(session_id, saved_card_id, user_id, vote_type)
    VALUES (v_s, v_card, pg_temp.u('a'), 'up') RETURNING id INTO v_vote;
  INSERT INTO public.undo_actions(id, user_id, type, description, data, expires_at)
    VALUES ('m1-undo', pg_temp.u('a'), 'vote_undo', 'm1', jsonb_build_object('voteId', v_vote), now() + interval '1 hour');
  PERFORM pg_temp.ok('M1-8 a vote undo still works', public.execute_undo_action('m1-undo', pg_temp.u('a')));
  PERFORM pg_temp.ok('M1-8 and the vote is gone', NOT EXISTS (SELECT 1 FROM public.board_votes WHERE id = v_vote));
  INSERT INTO public.undo_actions(id, user_id, type, description, data, expires_at)
    VALUES ('m1-undo-2', pg_temp.u('a'), 'board_archive', 'm1', '{}'::jsonb, now() + interval '1 hour');
  PERFORM pg_temp.ok('M1-8 a Boards undo type now falls to ELSE (false)', NOT public.execute_undo_action('m1-undo-2', pg_temp.u('a')));
  PERFORM pg_temp.ok('M1-8 and that undo row is kept', EXISTS (SELECT 1 FROM public.undo_actions WHERE id = 'm1-undo-2'));
END $undo$;

ROLLBACK;
