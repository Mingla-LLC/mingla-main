-- #4943 step B: dead-feature removal, migration M1 (PR-A). Safe while older
-- Explorer builds are still installed: it edits live functions so they stop
-- writing dead tables, and drops only objects no shipped client and no curated
-- OTA branch touches (checked on origin/main fd23e81e05, origin/4962-ota-
-- explorer131 and origin/4943-ota-host131, 2026-12-21). Boards, board messages,
-- board collaborators and collaboration_sessions.board_id stay until M2
-- (PR-B, after the Explorer OTA floor). GPS collection (update-map-location,
-- user_map_settings) and the "Where you'll be" static maps are kept.
--
-- 1. Live functions stop touching dead tables (bodies = production
--    pg_get_functiondef 2026-12-21, minus the named statements):
--    create_group_chat       no shell boards row, no board_id link, no owner
--                            board_collaborators row; still returns boardId (NULL)
--                            because installed apps read the key.
--    issue_4435_admit_member no board_collaborators row.
--    recalculate_user_level  no UPDATE of leaderboard_presence.
--    execute_undo_action     'finalize_undo' (board_cards) and 'board_archive'
--                            (boards) branches removed; those types now take the
--                            existing ELSE (returns false). undo_actions held 0 rows.
--    get_paired_friend_last_location  step 1 (user_location_history GPS) removed;
--                            the pairing consent gate and the preferences fallback
--                            are unchanged. 2 paired users move from April-2026 GPS
--                            to their saved preference location (Seth, 21 Dec).
--    audit_overbroad_table_grants is NOT edited: its baseline is a VALUES list
--    of names and tolerates absent relations.
-- 2. Dead triggers/functions: trg_collab_session_end + handle_collab_session_end()
--    (wrote leaderboard_presence on every session completion), compute_taste_match,
--    truncate_seed_map_presence, get_seed_stats_per_city (only caller
--    admin-seed-map-strangers, deleted in the same PR), get_user_frequent_locations,
--    add_board_card_trigger + add_board_card().
-- 3. board_votes is LIVE (group voting). Its two board-only policies go and
--    bv_select / bv_delete keep only the session branch. Production had 0
--    board_votes rows with session_id NULL (2026-12-21), so no row becomes invisible.
-- 4. FKs into board_cards cut (columns kept for installed apps until M2):
--    board_votes_card_id_fkey, activity_history_card_id_fkey.
-- 5. Crons unscheduled by name: cleanup-stale-leaderboard-presence,
--    expire-tag-along-requests (and their ops_cron_registry rows).
-- 6. leaderboard_presence and tag_along_requests leave supabase_realtime.
-- 7. Tables dropped (no CASCADE: anything unexpected that depends on them makes
--    this migration fail instead of taking it along):
--    leaderboard_presence 0 rows, seed_map_presence 0, user_taste_matches 2,
--    tag_along_requests 6, board_threads 0, board_typing_indicators 0,
--    board_cards 0, user_location_history 200 (its two app callers are orphaned
--    on main and on the curated OTA branch), and the 10 backup/archive tables
--    (Seth, 21 Dec): _backup_user_sessions 0, _backup_profiles 0,
--    _backup_messages 0, _backup_friends 2, _orch_0588_dead_cards_backup 2,
--    _orch_0588_dead_stops_backup 6, _archive_orch_0734_signal_anchors 32,
--    admin_backfill_log_archive_orch_0671 4, _archive_card_pool_stops 1,944,
--    _archive_card_pool 8,861.
--    _archive_card_pool(_stops) follow the #1647 export-then-drop rule: when the
--    table holds rows, a public.issue_1647_archive_export_manifest row with the
--    same row count must exist (written by the private export script before this
--    is applied), or this migration RAISEs. The two tables hold foreign keys to
--    place_pool, so their DROP needs ACCESS EXCLUSIVE on place_pool: the drop runs
--    with lock_timeout 5 s and fails loudly instead of queueing behind live reads.
--    _archive_orch_0700_doomed_columns is #1647-managed and NOT touched.
--
-- ROLLBACK: functions - re-apply the production bodies by restoring the removed
-- statements named above (create_group_chat: the boards INSERT, the board_id
-- UPDATE and the owner board_collaborators INSERT, returning v_board; admit_member:
-- the cs.board_id read and the IF v_board ... board_collaborators INSERT;
-- recalculate_user_level: UPDATE leaderboard_presence SET user_level = v_level
-- WHERE user_id = target_user_id; execute_undo_action: the two WHEN branches;
-- get_paired_friend_last_location: the user_location_history step 1). Their
-- previous sources are 20280708054435_issue_4435_group_lifecycle.sql,
-- 20270104000000/baseline (recalculate_user_level), 20280707414423 search_path on
-- the baseline execute_undo_action, and 20260730000004 (paired location).
-- Policies: recreate the two board policies and the boards branch of bv_select /
-- bv_delete from 20260505000000_baseline_squash_orch_0729.sql. Tables: recreate
-- from the baseline DDL and restore rows from the private dump taken before apply
-- (~/.mingla-private/4943/dead-features-export/). Crons: 20290309214943 recreates both.

-- ── 1. Live functions ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.create_group_chat(p_name text, p_friend_ids uuid[] DEFAULT ARRAY[]::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid(); v_name text := btrim(COALESCE(p_name, ''));
  v_ids uuid[]; v_id uuid; v_session uuid; v_conv uuid;
  v_added uuid[] := ARRAY[]::uuid[]; v_skipped uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000'; END IF;
  IF char_length(v_name) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023', DETAIL = 'p_name';
  END IF;
  SELECT COALESCE(array_agg(DISTINCT x), ARRAY[]::uuid[]) INTO v_ids
    FROM unnest(COALESCE(p_friend_ids, ARRAY[]::uuid[])) AS x WHERE x IS NOT NULL AND x <> v_uid;
  IF cardinality(v_ids) > 14 THEN
    RAISE EXCEPTION 'conflict_group_full' USING ERRCODE = 'PT409';
  END IF;
  INSERT INTO public.collaboration_sessions (name, created_by, status)
  VALUES (v_name, v_uid, 'active') RETURNING id INTO v_session;      -- R29 tier trigger fires here
  -- #4943: no shell boards / board_collaborators rows any more (Boards removed).
  INSERT INTO public.session_participants (session_id, user_id, has_accepted, joined_at)
  VALUES (v_session, v_uid, true, now());
  PERFORM public.issue_4436_write_participant_prefs(v_session, v_uid, public.issue_4435_member_prefs(v_uid));
  FOREACH v_id IN ARRAY v_ids LOOP
    IF NOT EXISTS (SELECT 1 FROM public.friends f
                    WHERE f.user_id = v_uid AND f.friend_user_id = v_id
                      AND f.status = 'accepted' AND f.deleted_at IS NULL)
       OR public.has_block_between(v_uid, v_id) THEN
      v_skipped := v_skipped || v_id;
    ELSE
      PERFORM public.issue_4435_admit_member(v_session, v_id, v_uid, 'friends_list');
      v_added := v_added || v_id;
    END IF;
  END LOOP;
  SELECT c.id INTO v_conv FROM public.conversations c
   WHERE c.session_id = v_session AND c.type = 'group' ORDER BY c.created_at LIMIT 1;
  IF cardinality(v_added) > 0 THEN
    PERFORM public.chat_group_post_event(v_conv, 'members_added',
      jsonb_build_object('actorId', v_uid, 'userIds', to_jsonb(v_added)),
      public.issue_4114_first_name(v_uid) || ' added ' || cardinality(v_added)
        || CASE WHEN cardinality(v_added) = 1 THEN ' person' ELSE ' people' END);
  END IF;
  -- boardId stays in the result (always NULL) until PR-B: installed apps read the key.
  RETURN jsonb_build_object('sessionId', v_session, 'conversationId', v_conv, 'boardId', NULL,
                            'added', to_jsonb(v_added), 'skipped', to_jsonb(v_skipped));
END $function$;

CREATE OR REPLACE FUNCTION public.issue_4435_admit_member(p_session_id uuid, p_user uuid, p_inviter uuid, p_method text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cap integer; v_frontier integer; v_accepted integer;
BEGIN
  SELECT COALESCE(cs.max_participants, 15) INTO v_cap
    FROM public.collaboration_sessions cs WHERE cs.id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF EXISTS (SELECT 1 FROM public.session_participants
              WHERE session_id = p_session_id AND user_id = p_user AND has_accepted IS TRUE) THEN
    RETURN false;
  END IF;
  SELECT count(*), COALESCE(max(current_position), 0) INTO v_accepted, v_frontier
    FROM public.session_participants WHERE session_id = p_session_id AND has_accepted IS TRUE;
  IF v_accepted >= v_cap THEN
    RAISE EXCEPTION 'conflict_group_full' USING ERRCODE = 'PT409';
  END IF;
  INSERT INTO public.collaboration_invites (session_id, inviter_id, invited_user_id, status, invite_method)
  VALUES (p_session_id, p_inviter, p_user, 'accepted', p_method)
  ON CONFLICT (session_id, invited_user_id) DO UPDATE
    SET status = 'accepted', inviter_id = EXCLUDED.inviter_id,
        invite_method = EXCLUDED.invite_method, updated_at = now();
  INSERT INTO public.session_participants (session_id, user_id, has_accepted, joined_at, current_position)
  VALUES (p_session_id, p_user, true, now(), v_frontier)
  ON CONFLICT (session_id, user_id) DO UPDATE
    SET has_accepted = true,
        joined_at = COALESCE(public.session_participants.joined_at, now()),
        current_position = GREATEST(public.session_participants.current_position, v_frontier);
  -- #4943: no board_collaborators row any more (Boards removed).
  PERFORM public.issue_4436_write_participant_prefs(p_session_id, p_user, public.issue_4435_member_prefs(p_user));
  RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.recalculate_user_level(target_user_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_reviews    INTEGER;
  v_saves      INTEGER;
  v_scheduled  INTEGER;
  v_friends    INTEGER;
  v_collabs    INTEGER;
  v_age_days   INTEGER;
  v_xp         NUMERIC(10,2);
  v_level      INTEGER;
BEGIN
  -- Count inputs from authoritative tables
  SELECT count(*) INTO v_reviews FROM place_reviews WHERE user_id = target_user_id;
  SELECT count(*) INTO v_saves FROM saved_card WHERE profile_id = target_user_id;
  SELECT count(*) INTO v_scheduled FROM calendar_entries WHERE user_id = target_user_id;
  SELECT count(*) INTO v_friends FROM friends
    WHERE status = 'accepted' AND deleted_at IS NULL
      AND (user_id = target_user_id OR friend_user_id = target_user_id);
  SELECT count(DISTINCT session_id) INTO v_collabs FROM session_participants
    WHERE user_id = target_user_id AND has_accepted = true;
  SELECT COALESCE(EXTRACT(DAY FROM now() - created_at)::INTEGER, 0) INTO v_age_days
    FROM auth.users WHERE id = target_user_id;

  -- XP formula
  v_xp := (v_reviews * 5.0)
         + (v_saves * 2.0)
         + (v_scheduled * 3.0)
         + (v_friends * 3.0)
         + (v_collabs * 4.0)
         + (LEAST(COALESCE(v_age_days, 0), 365) * 0.1);

  -- Logarithmic level curve
  v_level := GREATEST(1, LEAST(99, FLOOR(10.0 * LN(v_xp + 1)) + 1));

  -- Upsert into user_levels cache
  INSERT INTO user_levels (user_id, level, xp_score, reviews_count, saves_count,
    scheduled_count, friends_count, collabs_count, account_age_days, last_calculated_at)
  VALUES (target_user_id, v_level, v_xp, v_reviews, v_saves, v_scheduled,
    v_friends, v_collabs, COALESCE(v_age_days, 0), now())
  ON CONFLICT (user_id) DO UPDATE SET
    level = v_level,
    xp_score = v_xp,
    reviews_count = v_reviews,
    saves_count = v_saves,
    scheduled_count = v_scheduled,
    friends_count = v_friends,
    collabs_count = v_collabs,
    account_age_days = COALESCE(v_age_days, 0),
    last_calculated_at = now();

  -- #4943: the people-map presence table is gone; nothing else to update.
  RETURN v_level;
END;
$function$;

CREATE OR REPLACE FUNCTION public.execute_undo_action(p_undo_id text, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    undo_record RECORD;
    success BOOLEAN := FALSE;
BEGIN
    -- Get the undo action
    SELECT * INTO undo_record
    FROM public.undo_actions
    WHERE id = p_undo_id
    AND user_id = p_user_id
    AND expires_at > NOW();

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- Execute undo based on type. #4943: the two Boards undo types were removed
    -- with Boards; they now fall to ELSE.
    CASE undo_record.type
        WHEN 'friend_removal' THEN
            -- Restore friend relationship
            UPDATE public.friends
            SET deleted_at = NULL, updated_at = NOW()
            WHERE id = (undo_record.data->>'friendId')::UUID;
            success := TRUE;

        WHEN 'message_unsend' THEN
            -- Restore message
            UPDATE public.messages
            SET deleted_at = NULL, updated_at = NOW()
            WHERE id = (undo_record.data->>'messageId')::UUID;
            success := TRUE;

        WHEN 'vote_undo' THEN
            -- Remove vote
            DELETE FROM public.board_votes
            WHERE id = (undo_record.data->>'voteId')::UUID;
            success := TRUE;

        WHEN 'save_undo' THEN
            -- Remove save
            DELETE FROM public.saves
            WHERE id = (undo_record.data->>'saveId')::UUID;
            success := TRUE;

        WHEN 'schedule_undo' THEN
            -- Move back to saved state
            UPDATE public.scheduled_activities
            SET status = 'saved', scheduled_date = NULL, updated_at = NOW()
            WHERE id = (undo_record.data->>'scheduleId')::UUID;
            success := TRUE;

        WHEN 'preference_rollback' THEN
            -- Restore original preferences
            UPDATE public.preferences
            SET
                categories = (undo_record.data->'originalData'->>'categories')::TEXT[],
                budget = (undo_record.data->'originalData'->'budget')::JSONB,
                travel = (undo_record.data->'originalData'->>'travel')::TEXT,
                experience_types = (undo_record.data->'originalData'->>'experience_types')::TEXT[],
                updated_at = NOW()
            WHERE id = (undo_record.data->>'preferenceId')::UUID;
            success := TRUE;

        ELSE
            success := FALSE;
    END CASE;

    -- Remove the undo action if successful
    IF success THEN
        DELETE FROM public.undo_actions WHERE id = p_undo_id;
    END IF;

    RETURN success;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_paired_friend_last_location(p_viewer_id uuid, p_friend_id uuid)
 RETURNS TABLE(latitude double precision, longitude double precision, captured_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_lat double precision;
  v_lng double precision;
begin
  if p_viewer_id is null or p_friend_id is null then
    return;
  end if;

  -- consent gate: an active pairing must exist in either direction
  if not exists (
    select 1
    from public.pairings p
    where (p.user_a_id = p_viewer_id and p.user_b_id = p_friend_id)
       or (p.user_a_id = p_friend_id and p.user_b_id = p_viewer_id)
  ) then
    return;
  end if;

  -- #4943: the GPS history step is gone with its table (people map removed).
  -- preferences: explicit custom location, then discover-city (cast numeric → double)
  select
    coalesce(pf.custom_lat, pf.discover_city_lat::double precision),
    coalesce(pf.custom_lng, pf.discover_city_lng::double precision)
    into v_lat, v_lng
  from public.preferences pf
  where pf.profile_id = p_friend_id;

  if v_lat is not null and v_lng is not null then
    latitude := v_lat; longitude := v_lng; captured_at := null;
    return next;
    return;
  end if;

  return; -- no usable location → honest empty state
end;
$function$;

-- ── 2. Dead triggers and functions ──────────────────────────────────────────
DROP TRIGGER IF EXISTS trg_collab_session_end ON public.collaboration_sessions;
DROP FUNCTION IF EXISTS public.handle_collab_session_end();
DROP FUNCTION IF EXISTS public.compute_taste_match(uuid, uuid);
DROP FUNCTION IF EXISTS public.truncate_seed_map_presence();
DROP FUNCTION IF EXISTS public.get_seed_stats_per_city();
DROP FUNCTION IF EXISTS public.get_user_frequent_locations(uuid, integer);
DO $drop_board_card_trigger$
BEGIN
  IF to_regclass('public.board_cards') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS add_board_card_trigger ON public.board_cards;
  END IF;
END
$drop_board_card_trigger$;
DROP FUNCTION IF EXISTS public.add_board_card();

-- ── 3. board_votes (live) policies: session branch only ─────────────────────
DROP POLICY IF EXISTS "Users can view votes in boards they have access to" ON public.board_votes;
DROP POLICY IF EXISTS "Users can vote on cards in boards they have access to" ON public.board_votes;
DROP POLICY IF EXISTS bv_select ON public.board_votes;
CREATE POLICY bv_select ON public.board_votes FOR SELECT
  USING ((session_id IS NOT NULL) AND public.is_session_participant(session_id, (SELECT auth.uid() AS uid)));
DROP POLICY IF EXISTS bv_delete ON public.board_votes;
CREATE POLICY bv_delete ON public.board_votes FOR DELETE
  USING (((SELECT auth.uid() AS uid) = user_id)
         AND (session_id IS NOT NULL) AND public.is_session_participant(session_id, (SELECT auth.uid() AS uid)));

-- ── 4. FKs into board_cards (columns stay for installed apps until M2) ──────
ALTER TABLE public.board_votes DROP CONSTRAINT IF EXISTS board_votes_card_id_fkey;
DO $drop_activity_fk$
BEGIN
  IF to_regclass('public.activity_history') IS NOT NULL THEN
    ALTER TABLE public.activity_history DROP CONSTRAINT IF EXISTS activity_history_card_id_fkey;
  END IF;
END
$drop_activity_fk$;

-- ── 5. Crons for dead tables, by name ───────────────────────────────────────
DO $unschedule$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-stale-leaderboard-presence') THEN
    PERFORM cron.unschedule('cleanup-stale-leaderboard-presence');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'expire-tag-along-requests') THEN
    PERFORM cron.unschedule('expire-tag-along-requests');
  END IF;
END
$unschedule$;
DELETE FROM public.ops_cron_registry WHERE jobname = 'cleanup-stale-leaderboard-presence';
DELETE FROM public.ops_cron_registry WHERE jobname = 'expire-tag-along-requests';

-- ── 6. Realtime publication ─────────────────────────────────────────────────
DO $publication$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'leaderboard_presence') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.leaderboard_presence;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'tag_along_requests') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.tag_along_requests;
  END IF;
END
$publication$;

-- ── 7. Tables ───────────────────────────────────────────────────────────────
DROP TABLE IF EXISTS public.leaderboard_presence, public.seed_map_presence,
  public.user_taste_matches, public.tag_along_requests,
  public.board_threads, public.board_typing_indicators, public.board_cards;
DROP TABLE IF EXISTS public.user_location_history;
DROP TABLE IF EXISTS public._backup_user_sessions, public._backup_profiles,
  public._backup_messages, public._backup_friends,
  public._orch_0588_dead_cards_backup, public._orch_0588_dead_stops_backup,
  public._archive_orch_0734_signal_anchors, public.admin_backfill_log_archive_orch_0671;

-- #1647 export-then-drop for the two card pool archives, child first.
DO $archive$
DECLARE
  v_t text;
  v_live bigint;
  v_exported bigint;
BEGIN
  SET LOCAL lock_timeout = '5s';
  FOREACH v_t IN ARRAY ARRAY['_archive_card_pool_stops', '_archive_card_pool'] LOOP
    IF to_regclass('public.' || quote_ident(v_t)) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('SELECT count(*) FROM public.%I', v_t) INTO v_live;
    IF v_live > 0 THEN
      SELECT m.row_count INTO v_exported
        FROM public.issue_1647_archive_export_manifest m WHERE m.table_name = v_t;
      IF v_exported IS DISTINCT FROM v_live THEN
        RAISE EXCEPTION 'issue #4943 / #1647: % holds % rows but the export manifest records % - run the private export first; export-then-drop is not optional',
          v_t, v_live, COALESCE(v_exported::text, 'no export');
      END IF;
    END IF;
    EXECUTE format('DROP TABLE public.%I', v_t);
  END LOOP;
EXCEPTION
  WHEN lock_not_available THEN
    RAISE EXCEPTION 'issue #4943: could not lock the card pool archives (and place_pool, which their foreign keys reference) within 5 s; nothing was dropped - re-run when place_pool writes are quiet';
END
$archive$;
