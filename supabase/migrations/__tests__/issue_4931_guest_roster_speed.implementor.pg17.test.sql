-- MINGLA-INVARIANT: I-4931-GUEST-ROSTER-ONCE-PER-QUERY | issue #4931 | The restrictive policy conversation_participants_brand_guests_roster returns exactly the rows the #4459/#4894 roster rule returns for every caller, works out the caller's facts once per query (a guest's read of a big Guest chat calls no per-row function), and no client-callable issue_4931_ roster helper returns a hidden staff member.
--
-- #4931 (20290131004931_issue_4931_guest_roster_speed.sql): PostgreSQL 17 proof after the full
-- replay, run as supabase_admin. Everything rolls back.
--
-- Fixture: brand Rosa with its owner, 2 automatic Mingla admins (s1, s2), 1 real invited team
-- member (tm), 3 guests who bought (g1..g3), 300 extra roster rows (x1..x300) and an outsider.
--
-- T-1 same rows: for every fixture person, the rows the policy returns in the Guest chat equal
--     the rows the old rule (NOT issue_4459_rls_my_guest_chat OR issue_4459_rls_roster_row)
--     allows, evaluated as that person.
-- T-2 once per query: with track_functions on, a guest's read of the 307-row roster calls
--     issue_4931_team_sees_guest_row 0 times and issue_4459_rls_roster_row 0 times; the host's
--     read calls no issue_4459_rls_ function.
-- T-3 no leak: issue_4931_guest_chat_visible_team_keys never holds a staff key (guest or host);
--     issue_4931_team_sees_guest_row answers false to a guest for any row (no oracle) and false to
--     the host for a staff row.
-- T-4 catalog: the policy calls no issue_4459_rls_ function; anon cannot run the helpers.
--
-- FAILS-ON-REVERT: restoring #4459's USING expression fails T-2 (roster_row runs per row) and
-- T-4; dropping the staff filter from the team keys fails T-3 and T-1.

-- A newer suite re-applies its own migration first (the lane shares one database).
\ir ../20290131004931_issue_4931_guest_roster_speed.sql

BEGIN;

DO $realtime_stub$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    ALTER TABLE public.collaboration_sessions
      DISABLE TRIGGER tr_collaboration_sessions_broadcast_session_updated;
  END IF;
END $realtime_stub$;

CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4931 FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.u(p_tag text)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $fn$ SELECT md5('i4931r:' || p_tag)::uuid $fn$;

CREATE OR REPLACE FUNCTION pg_temp.json_as(p_user uuid, p_sql text)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql INTO v;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.chat()
RETURNS uuid LANGUAGE sql AS $fn$
  SELECT c.id FROM public.conversations c
   WHERE c.brand_id = pg_temp.u('brand') AND c.linked_entity_type = 'brand_guests'
$fn$;

-- ═══ Fixture ═══════════════════════════════════════════════════════════════════
DO $fx$
DECLARE t text; v_event uuid := pg_temp.u('event'); v_i integer := 0;
BEGIN
  FOREACH t IN ARRAY ARRAY['owner','s1','s2','tm','g1','g2','g3','out'] LOOP
    v_i := v_i + 1;
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(t), 'i4931r-' || t || '@example.test');
    INSERT INTO public.creator_accounts(id, email) VALUES (pg_temp.u(t), 'i4931r-' || t || '@example.test');
    INSERT INTO public.profiles(id, email, username, display_name)
      VALUES (pg_temp.u(t), 'i4931r-' || t || '@example.test', 'i4931r_' || t, 'Person ' || t);
    INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (pg_temp.u(t), '+1555493100' || v_i);
  END LOOP;

  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.admin_users(id, email, role, status) VALUES
    (pg_temp.u('au1'), 'i4931r-s1@example.test', 'admin', 'active'),
    (pg_temp.u('au2'), 'i4931r-s2@example.test', 'admin', 'active');
  PERFORM set_config('session_replication_role', 'origin', true);

  INSERT INTO public.brands(id, account_id, name, slug, payment_provider)
    VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'Rosa', 'i4931r-rosa', 'stripe');
  PERFORM public.issue_4579_grant_admin(pg_temp.u('au1'));
  PERFORM public.issue_4579_grant_admin(pg_temp.u('au2'));
  INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at)
    VALUES (pg_temp.u('brand'), pg_temp.u('tm'), 'event_manager', now(), now());

  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, is_multi_date, is_recurring)
    VALUES (v_event, pg_temp.u('brand'), 'Rosa night', 'i4931r-night', 'event', 'draft', 'draft', 'UTC', false, false);
  FOREACH t IN ARRAY ARRAY['g1','g2','g3'] LOOP
    INSERT INTO public.orders(event_id, buyer_user_id, buyer_email, buyer_phone_e164, payment_status, payment_method,
                              total_cents, source, show_me_as_going)
      VALUES (v_event, pg_temp.u(t), NULL,
              (SELECT phone_e164 FROM public.verified_phone_identities WHERE user_id = pg_temp.u(t)),
              'paid', 'free', 0, 'online_checkout', true);
    PERFORM public.issue_4459_sync_brand_guest(pg_temp.u('brand'), pg_temp.u(t));
  END LOOP;

  -- 300 more roster rows, the size of a selling event (constraint triggers off).
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.conversation_participants(conversation_id, user_id)
    SELECT pg_temp.chat(), pg_temp.u('x' || n) FROM generate_series(1, 300) n;
  PERFORM set_config('session_replication_role', 'origin', true);

  PERFORM pg_temp.ok(
    (SELECT count(*) FROM public.conversation_participants WHERE conversation_id = pg_temp.chat()) = 307,
    'F the Guest chat holds 307 rows: owner, 2 staff, 1 teammate, 3 guests, 300 more');
END;
$fx$;

-- ═══ T-1 same rows as the #4459/#4894 rule ════════════════════════════════════
DO $t1$
DECLARE t text; v_policy jsonb; v_rule jsonb;
BEGIN
  FOREACH t IN ARRAY ARRAY['owner','s1','s2','tm','g1','g2','g3','out','x7'] LOOP
    v_policy := pg_temp.json_as(pg_temp.u(t), format(
      'SELECT COALESCE(to_jsonb(array_agg(user_id ORDER BY user_id)), ''[]'') FROM public.conversation_participants WHERE conversation_id = %L',
      pg_temp.chat()));
    -- The old rule, evaluated as the same person over every roster row (read here as admin).
    v_rule := pg_temp.json_as(pg_temp.u(t), format(
      'SELECT COALESCE(to_jsonb(array_agg(x.uid ORDER BY x.uid)), ''[]'') FROM unnest(%L::uuid[]) x(uid)
        WHERE (NOT public.issue_4459_rls_my_guest_chat(%L) OR public.issue_4459_rls_roster_row(%L, x.uid))
          AND public.is_conversation_participant(%L, auth.uid())',
      (SELECT array_agg(user_id) FROM public.conversation_participants WHERE conversation_id = pg_temp.chat()),
      pg_temp.chat(), pg_temp.chat(), pg_temp.chat()));
    PERFORM pg_temp.ok(v_policy = v_rule,
      format('T-1 %s reads the same %s rows the #4459/#4894 rule allows (rule %s)',
             t, jsonb_array_length(v_policy), jsonb_array_length(v_rule)));
  END LOOP;
  PERFORM pg_temp.ok(jsonb_array_length(pg_temp.json_as(pg_temp.u('g1'), format(
      'SELECT to_jsonb(array_agg(user_id)) FROM public.conversation_participants WHERE conversation_id = %L', pg_temp.chat()))) = 3,
    'T-1 a guest reads 3 rows: its own and the 2 real team rows');
  PERFORM pg_temp.ok(jsonb_array_length(pg_temp.json_as(pg_temp.u('owner'), format(
      'SELECT to_jsonb(array_agg(user_id)) FROM public.conversation_participants WHERE conversation_id = %L', pg_temp.chat()))) = 305,
    'T-1 the host reads the 305 non-staff rows');
  PERFORM pg_temp.ok(jsonb_array_length(pg_temp.json_as(pg_temp.u('s1'), format(
      'SELECT to_jsonb(array_agg(user_id)) FROM public.conversation_participants WHERE conversation_id = %L', pg_temp.chat()))) = 307,
    'T-1 staff read all 307 rows');
END;
$t1$;

-- ═══ T-2 once per query ════════════════════════════════════════════════════════
SET LOCAL track_functions = 'all';
DO $t2$
DECLARE v_sees bigint; v_rule bigint; v_any4459 bigint; v jsonb;
BEGIN
  v := pg_temp.json_as(pg_temp.u('g2'), format(
    'SELECT to_jsonb(count(*)) FROM public.conversation_participants WHERE conversation_id = %L', pg_temp.chat()));
  SELECT COALESCE(sum(calls) FILTER (WHERE funcname = 'issue_4931_team_sees_guest_row'), 0),
         COALESCE(sum(calls) FILTER (WHERE funcname = 'issue_4459_rls_roster_row'), 0)
    INTO v_sees, v_rule FROM pg_stat_xact_user_functions;
  PERFORM pg_temp.ok((v)::text = '3', 'T-2 the guest still reads 3 rows');
  PERFORM pg_temp.ok(v_sees = 0 AND v_rule = 0,
    format('T-2 a guest''s read of 307 rows runs no per-row roster function (team_sees %s, roster_row %s)', v_sees, v_rule));

  v := pg_temp.json_as(pg_temp.u('owner'), format(
    'SELECT to_jsonb(count(*)) FROM public.conversation_participants WHERE conversation_id = %L', pg_temp.chat()));
  SELECT COALESCE(sum(calls), 0) INTO v_any4459
    FROM pg_stat_xact_user_functions WHERE funcname IN ('issue_4459_rls_roster_row', 'issue_4459_rls_my_guest_chat');
  PERFORM pg_temp.ok(v_any4459 = 0, format('T-2 no read calls the old per-row rule (%s calls)', v_any4459));
END;
$t2$;

-- ═══ T-3 no leak ═══════════════════════════════════════════════════════════════
DO $t3$
DECLARE t text; v jsonb;
BEGIN
  FOREACH t IN ARRAY ARRAY['g1','owner','tm'] LOOP
    v := pg_temp.json_as(pg_temp.u(t), 'SELECT to_jsonb(public.issue_4931_guest_chat_visible_team_keys())');
    PERFORM pg_temp.ok(
      NOT (v ? (pg_temp.chat()::text || pg_temp.u('s1')::text)) AND NOT (v ? (pg_temp.chat()::text || pg_temp.u('s2')::text))
      AND v ? (pg_temp.chat()::text || pg_temp.u('tm')::text) AND v ? (pg_temp.chat()::text || pg_temp.u('owner')::text),
      format('T-3 %s: the visible team keys hold the owner and teammate, never staff', t));
  END LOOP;
  PERFORM pg_temp.ok(NOT (pg_temp.json_as(pg_temp.u('g1'), format(
      'SELECT to_jsonb(public.issue_4931_team_sees_guest_row(%L, %L))', pg_temp.chat(), pg_temp.u('g2'))))::text::boolean
    AND NOT (pg_temp.json_as(pg_temp.u('g1'), format(
      'SELECT to_jsonb(public.issue_4931_team_sees_guest_row(%L, %L))', pg_temp.chat(), pg_temp.u('s1'))))::text::boolean,
    'T-3 the per-row helper answers false to a guest for any row (no staff oracle)');
  PERFORM pg_temp.ok(NOT (pg_temp.json_as(pg_temp.u('owner'), format(
      'SELECT to_jsonb(public.issue_4931_team_sees_guest_row(%L, %L))', pg_temp.chat(), pg_temp.u('s1'))))::text::boolean
    AND (pg_temp.json_as(pg_temp.u('owner'), format(
      'SELECT to_jsonb(public.issue_4931_team_sees_guest_row(%L, %L))', pg_temp.chat(), pg_temp.u('g1'))))::text::boolean,
    'T-3 the host sees a guest row, never a staff row');
END;
$t3$;

-- ═══ T-4 catalog ═══════════════════════════════════════════════════════════════
DO $t4$
DECLARE v_qual text; r record;
BEGIN
  SELECT pg_get_expr(p.polqual, p.polrelid) INTO v_qual FROM pg_policy p
   WHERE p.polrelid = 'public.conversation_participants'::regclass
     AND p.polname = 'conversation_participants_brand_guests_roster';
  PERFORM pg_temp.ok(position('issue_4459_rls_' IN v_qual) = 0, 'T-4 the policy calls no issue_4459_rls_ function');
  PERFORM pg_temp.ok(position('issue_4931_team_sees_guest_row' IN v_qual) > 0
    AND (SELECT polpermissive FROM pg_policy WHERE polname = 'conversation_participants_brand_guests_roster') IS FALSE,
    'T-4 the policy is still restrictive and checks rows only in the chats-I-run branch');
  FOR r IN SELECT unnest(ARRAY[
      'public.issue_4931_my_guest_chat_ids()', 'public.issue_4931_guest_chats_staff_read()',
      'public.issue_4931_guest_chats_i_run()', 'public.issue_4931_guest_chat_visible_team_keys()',
      'public.issue_4931_team_sees_guest_row(uuid,uuid)']) AS sig LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('anon', r.sig, 'EXECUTE'), 'T-4 anon cannot run ' || r.sig);
  END LOOP;
END;
$t4$;

ROLLBACK;
