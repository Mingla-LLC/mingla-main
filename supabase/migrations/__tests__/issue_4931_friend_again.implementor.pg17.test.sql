-- MINGLA-INVARIANT: I-4931-EACH-ANSWER-TELLS-ONCE | issue #4931 | Every answer to a friend, pair or plan request alerts the asker once: asked again and answered again is a new alert, a retry of the same answer is not.
-- issue #4931 with #5040: remove a friend and add them back, and block, with the real functions and triggers.
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- FAILS-ON-REVERT: drop the v_told update in delete_notifications_on_entity_resolved() and FA-3 and FA-8 fail;
-- drop the v_settled update and FA-2 fails.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';
SELECT set_config('mingla.notifications_broadcast', 'off', true);
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$f$ SELECT ('49315040-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.be(n int) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(n), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
END $f$;
-- What the senders save, under the keys they use. False = this alert is there already: no row, no push.
CREATE FUNCTION pg_temp.tell(p_to int, p_type text, p_by int, p_request uuid) RETURNS boolean LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO public.notifications (user_id, type, title, body, actor_id, related_id, idempotency_key)
  VALUES (pg_temp.id(p_to), p_type, 't', 'b', pg_temp.id(p_by), p_request::text, p_type || ':' || pg_temp.id(p_by) || ':' || p_request);
  RETURN true;
EXCEPTION WHEN unique_violation THEN RETURN false; END $f$;
CREATE FUNCTION pg_temp.bell(p int) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg(type || COALESCE(':' || (data->>'outcome'), ''), ',' ORDER BY type, data->>'outcome'), '')
  FROM public.notifications WHERE user_id = pg_temp.id(p) AND deleted_at IS NULL $f$;
CREATE FUNCTION pg_temp.all_rows() RETURNS text LANGUAGE sql AS
$f$ SELECT md5(string_agg(n::text, '|' ORDER BY id)) FROM public.notifications n WHERE user_id IN (SELECT pg_temp.id(g) FROM generate_series(1, 9) g) $f$;

INSERT INTO auth.users (id, email) SELECT pg_temp.id(n), 'again' || n || '@example.test' FROM generate_series(1, 9) n;
INSERT INTO public.profiles (id, email, display_name) SELECT pg_temp.id(n), 'again' || n || '@example.test', 'P' || n FROM generate_series(1, 9) n
ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name;
UPDATE public.subscriptions SET referral_bonus_months = 6, referral_bonus_started_at = now() WHERE user_id IN (SELECT pg_temp.id(n) FROM generate_series(1, 9) n);
DELETE FROM public.notifications WHERE user_id IN (SELECT pg_temp.id(n) FROM generate_series(1, 9) n);

-- ── 1 asks 2, 2 accepts both, 1 removes 2 and asks again ─────────────────────────────────────
DO $t$
DECLARE v_fr uuid; v_pr uuid; v_pr2 uuid; v_was text;
BEGIN
  INSERT INTO public.friend_requests (sender_id, receiver_id, status) VALUES (pg_temp.id(1), pg_temp.id(2), 'pending') RETURNING id INTO v_fr;
  INSERT INTO public.pair_requests (sender_id, receiver_id, status, visibility, gated_by_friend_request_id)
    VALUES (pg_temp.id(1), pg_temp.id(2), 'pending', 'hidden_until_friend', v_fr) RETURNING id INTO v_pr;
  PERFORM pg_temp.ok(pg_temp.tell(2, 'friend_request_received', 1, v_fr), 'FA-1 the first ask alerts');
  PERFORM pg_temp.be(2);
  PERFORM pg_temp.ok((public.accept_friend_request_atomic(v_fr)->>'success')::boolean, 'FA-1 accepted');
  PERFORM pg_temp.ok(pg_temp.tell(1, 'friend_request_accepted', 2, v_fr) AND NOT pg_temp.tell(1, 'friend_request_accepted', 2, v_fr),
    'FA-1 the asker is told once, a retry adds nothing');
  PERFORM pg_temp.ok(pg_temp.tell(2, 'pair_request_received', 1, v_pr), 'FA-1 the pair request alerts');
  PERFORM public.accept_pair_request_atomic(v_pr);
  PERFORM pg_temp.ok(pg_temp.tell(1, 'pair_request_accepted', 2, v_pr), 'FA-1 the asker is told of the pair');

  v_was := pg_temp.all_rows();
  PERFORM pg_temp.be(1);
  PERFORM public.remove_friend_atomic(pg_temp.id(2));
  PERFORM pg_temp.ok((SELECT status FROM public.friend_requests WHERE id = v_fr) = 'declined'
    AND (SELECT status FROM public.pair_requests WHERE id = v_pr) = 'unpaired', 'FA-4 removing ends both requests');
  PERFORM pg_temp.ok(v_was = pg_temp.all_rows(), 'FA-4 accepted to declined or unpaired leaves both bells alone');
  PERFORM pg_temp.ok(NOT pg_temp.tell(1, 'friend_request_accepted', 2, v_fr), 'FA-4 a late retry after the removal adds nothing');

  UPDATE public.friend_requests SET status = 'pending', updated_at = now() WHERE id = v_fr;
  PERFORM pg_temp.ok(pg_temp.tell(2, 'friend_request_received', 1, v_fr) AND NOT pg_temp.tell(2, 'friend_request_received', 1, v_fr),
    'FA-2 asked again: a new request alert, once');
  INSERT INTO public.pair_requests (sender_id, receiver_id, status, visibility, gated_by_friend_request_id)
    VALUES (pg_temp.id(1), pg_temp.id(2), 'pending', 'hidden_until_friend', v_fr) RETURNING id INTO v_pr2;
  PERFORM pg_temp.be(2);
  PERFORM pg_temp.ok((public.accept_friend_request_atomic(v_fr)->>'success')::boolean, 'FA-3 accepted again');
  PERFORM pg_temp.ok(pg_temp.tell(1, 'friend_request_accepted', 2, v_fr) AND NOT pg_temp.tell(1, 'friend_request_accepted', 2, v_fr),
    'FA-3 accepted again: the asker gets a new alert, once');
  PERFORM pg_temp.ok(v_pr2 <> v_pr AND pg_temp.tell(2, 'pair_request_received', 1, v_pr2), 'FA-3 a pair asked again is a new request with a new alert');
  PERFORM public.accept_pair_request_atomic(v_pr2);
  PERFORM pg_temp.ok(pg_temp.tell(1, 'pair_request_accepted', 2, v_pr2) AND NOT pg_temp.tell(1, 'pair_request_accepted', 2, v_pr2),
    'FA-3 paired again: the asker gets a new alert, once');
  PERFORM pg_temp.ok(pg_temp.bell(1) = 'friend_request_accepted,friend_request_accepted,pair_request_accepted,pair_request_accepted'
    AND pg_temp.bell(2) = 'friend_request_settled:accepted,friend_request_settled:accepted,pair_request_settled:accepted,pair_request_settled:accepted',
    'FA-3 both bells hold both rounds and nothing still asks');
END $t$;

-- ── Block while friend and pair requests wait, each way ─────────────────────────────────────
DO $t$
DECLARE v_fr uuid; v_back uuid; v_pr uuid; v_pr_back uuid;
BEGIN
  -- 3 asked 4, and 4 asked 3. 3 blocks 4.
  INSERT INTO public.friend_requests (sender_id, receiver_id, status) VALUES (pg_temp.id(3), pg_temp.id(4), 'pending') RETURNING id INTO v_fr;
  INSERT INTO public.friend_requests (sender_id, receiver_id, status) VALUES (pg_temp.id(4), pg_temp.id(3), 'pending') RETURNING id INTO v_back;
  INSERT INTO public.pair_requests (sender_id, receiver_id, status, visibility) VALUES (pg_temp.id(3), pg_temp.id(4), 'pending', 'visible') RETURNING id INTO v_pr;
  INSERT INTO public.pair_requests (sender_id, receiver_id, status, visibility) VALUES (pg_temp.id(4), pg_temp.id(3), 'pending', 'visible') RETURNING id INTO v_pr_back;
  PERFORM pg_temp.tell(4, 'friend_request_received', 3, v_fr), pg_temp.tell(3, 'friend_request_received', 4, v_back),
    pg_temp.tell(4, 'pair_request_received', 3, v_pr), pg_temp.tell(3, 'pair_request_received', 4, v_pr_back);
  PERFORM pg_temp.ok(pg_temp.bell(3) = 'friend_request_received,pair_request_received' AND pg_temp.bell(3) = pg_temp.bell(4), 'FA-5 setup: four alerts wait');
  PERFORM pg_temp.be(3);
  INSERT INTO public.blocked_users (blocker_id, blocked_id) VALUES (pg_temp.id(3), pg_temp.id(4));
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.friend_requests WHERE id IN (v_fr, v_back) AND status <> 'declined')
    AND NOT EXISTS (SELECT 1 FROM public.pair_requests WHERE id IN (v_pr, v_pr_back) AND status <> 'cancelled'), 'FA-5 the block ends all four');
  PERFORM pg_temp.ok(pg_temp.bell(4) = '', 'FA-5 what the blocker asked goes from the other bell, with no sign of a block');
  PERFORM pg_temp.ok(pg_temp.bell(3) = 'friend_request_settled:declined', 'FA-5 what they were asked settles as declined in the blocker''s own bell');

  -- A block between friends: nothing in either bell changes.
  INSERT INTO public.friend_requests (sender_id, receiver_id, status) VALUES (pg_temp.id(5), pg_temp.id(6), 'pending') RETURNING id INTO v_fr;
  PERFORM pg_temp.tell(6, 'friend_request_received', 5, v_fr);
  PERFORM pg_temp.be(6);
  PERFORM public.accept_friend_request_atomic(v_fr);
  PERFORM pg_temp.tell(5, 'friend_request_accepted', 6, v_fr);
  INSERT INTO public.blocked_users (blocker_id, blocked_id) VALUES (pg_temp.id(6), pg_temp.id(5));
  PERFORM pg_temp.ok(pg_temp.bell(5) = 'friend_request_accepted' AND pg_temp.bell(6) = 'friend_request_settled:accepted'
    AND NOT EXISTS (SELECT 1 FROM public.friends WHERE pg_temp.id(5) IN (user_id, friend_user_id)), 'FA-6 blocking a friend leaves both bells alone');
END $t$;

-- ── A plan invite asked again ───────────────────────────────────────────────────────────────
DO $t$
DECLARE v_session uuid := pg_temp.id(60); v_a uuid := pg_temp.id(61); v_b uuid := pg_temp.id(62);
BEGIN
  INSERT INTO public.collaboration_sessions (id, name, created_by) VALUES (v_session, 'Dinner', pg_temp.id(7));
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.collaboration_invites (id, session_id, inviter_id, invited_user_id, status)
    VALUES (v_a, v_session, pg_temp.id(7), pg_temp.id(8), 'accepted'), (v_b, v_session, pg_temp.id(7), pg_temp.id(9), 'accepted');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.tell(7, 'collaboration_invite_accepted', 8, v_a), pg_temp.tell(7, 'collaboration_invite_accepted', 9, v_b);
  UPDATE public.collaboration_invites SET status = 'pending' WHERE id = v_a;
  PERFORM pg_temp.ok(pg_temp.tell(7, 'collaboration_invite_accepted', 8, v_a) AND NOT pg_temp.tell(7, 'collaboration_invite_accepted', 8, v_a),
    'FA-8 joined again: the inviter gets a new alert, once');
  PERFORM pg_temp.ok(NOT pg_temp.tell(7, 'collaboration_invite_accepted', 9, v_b), 'FA-8 another guest of the same plan is not told twice');
END $t$;
ROLLBACK;
