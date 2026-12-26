-- #5040 — ending a friendship ends all of it, so the person can be added back.
--
-- MINGLA-INVARIANT: I-5040-FRIENDSHIP-ENDS-WHOLE | issue #5040 | removing or blocking a friend ends the friendship, the pairing, its pair requests and the accepted friend request in one step.
--
-- FAILS-ON-REVERT: restore the baseline remove_friend_atomic -> T2 red; restore
-- the old handle_user_blocked -> T5 red (the block itself fails); drop the
-- backfill -> T1 red.
\set ON_ERROR_STOP on

CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #5040 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.uid(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE
AS $fn$ SELECT ('50400000-0000-4000-8000-00000000000' || n)::uuid $fn$;

-- auth.uid() reads either setting, depending on the image.
CREATE OR REPLACE FUNCTION pg_temp.sign_in(p uuid) RETURNS void LANGUAGE sql AS $fn$
  SELECT set_config('request.jwt.claim.sub', COALESCE(p::text, ''), true),
    set_config('request.jwt.claims', CASE WHEN p IS NULL THEN '' ELSE json_build_object('sub', p, 'role', 'authenticated')::text END, true);
$fn$;

-- Two friends who are paired, the way the app makes them.
CREATE OR REPLACE FUNCTION pg_temp.befriend(a uuid, b uuid) RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE v_fr uuid; v_pr uuid; v_pairing uuid;
BEGIN
  INSERT INTO public.friend_requests(sender_id, receiver_id, status) VALUES (a, b, 'pending')
    ON CONFLICT (sender_id, receiver_id) DO UPDATE SET status = 'pending' RETURNING id INTO v_fr;
  INSERT INTO public.pair_requests(sender_id, receiver_id, status, visibility, gated_by_friend_request_id)
    VALUES (a, b, 'pending', 'hidden_until_friend', v_fr) RETURNING id INTO v_pr;
  PERFORM pg_temp.sign_in(b);
  PERFORM pg_temp.ok((public.accept_friend_request_atomic(v_fr)->>'success')::boolean, 'setup: friend request accepted');
  v_pairing := (public.accept_pair_request_atomic(v_pr)->>'pairing_id')::uuid;
  INSERT INTO public.custom_holidays(user_id, pairing_id, paired_user_id, name, month, day)
    VALUES (a, v_pairing, b, 'Our day', 5, 4);
  RETURN v_pairing;
END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.nothing_left(a uuid, b uuid) RETURNS boolean LANGUAGE sql AS $fn$
  SELECT NOT EXISTS (SELECT 1 FROM public.friends WHERE (user_id, friend_user_id) IN ((a, b), (b, a)))
     AND NOT EXISTS (SELECT 1 FROM public.pairings WHERE user_a_id = LEAST(a, b) AND user_b_id = GREATEST(a, b))
     AND NOT EXISTS (SELECT 1 FROM public.pair_requests WHERE status IN ('pending', 'accepted')
                       AND (sender_id, receiver_id) IN ((a, b), (b, a)))
     AND NOT EXISTS (SELECT 1 FROM public.friend_requests WHERE status = 'accepted'
                       AND (sender_id, receiver_id) IN ((a, b), (b, a)));
$fn$;

DELETE FROM auth.users WHERE id IN (SELECT pg_temp.uid(n) FROM generate_series(1, 9) n);
INSERT INTO auth.users(id, email) SELECT pg_temp.uid(n), 'i5040-' || n || '@example.test' FROM generate_series(1, 9) n;
INSERT INTO public.profiles(id, email, first_name, display_name)
  SELECT pg_temp.uid(n), 'i5040-' || n || '@example.test', 'P' || n, 'P' || n FROM generate_series(1, 9) n
  ON CONFLICT (id) DO NOTHING;
-- Pairing limits are not what this suite is about.
UPDATE public.subscriptions SET referral_bonus_months = 6, referral_bonus_started_at = now()
  WHERE user_id IN (SELECT pg_temp.uid(n) FROM generate_series(1, 9) n);

-- T1: people stuck before this change are freed by it; real friends are not touched.
BEGIN;
SELECT pg_temp.befriend(pg_temp.uid(1), pg_temp.uid(2));
SELECT pg_temp.befriend(pg_temp.uid(3), pg_temp.uid(4));
DELETE FROM public.friends WHERE pg_temp.uid(1) IN (user_id, friend_user_id);
COMMIT;
SELECT pg_temp.ok(NOT pg_temp.nothing_left(pg_temp.uid(1), pg_temp.uid(2)), 'T1 setup: 1 and 2 are stuck');
\ir ../20290323005040_issue_5040_end_friendship.sql
SELECT pg_temp.ok(pg_temp.nothing_left(pg_temp.uid(1), pg_temp.uid(2)), 'T1 the stuck pair is freed');
SELECT pg_temp.ok((SELECT count(*) = 2 FROM public.friends WHERE pg_temp.uid(3) IN (user_id, friend_user_id))
  AND EXISTS (SELECT 1 FROM public.pairings WHERE pg_temp.uid(3) IN (user_a_id, user_b_id))
  AND EXISTS (SELECT 1 FROM public.friend_requests WHERE sender_id = pg_temp.uid(3) AND status = 'accepted'),
  'T1 people who are still friends keep everything');

BEGIN;
DO $test$
DECLARE
  a uuid := pg_temp.uid(3); b uuid := pg_temp.uid(4);
  c uuid := pg_temp.uid(5); d uuid := pg_temp.uid(6);
  e uuid := pg_temp.uid(7); f uuid := pg_temp.uid(8); g uuid := pg_temp.uid(9);
  v_res jsonb; v_months integer; v_id uuid;
BEGIN
  -- A second friend of a's, so the test sees whether anyone else is affected.
  PERFORM pg_temp.befriend(a, g);
  INSERT INTO public.referral_credits(referrer_id, referred_id, status) VALUES (a, b, 'credited');
  SELECT referral_bonus_months INTO v_months FROM public.subscriptions WHERE user_id = a;

  -- T2: remove, from the side that received the request.
  PERFORM pg_temp.sign_in(b);
  v_res := public.remove_friend_atomic(a);
  PERFORM pg_temp.ok(v_res = '{"success": true}'::jsonb, 'T2 remove succeeds');
  PERFORM pg_temp.ok(pg_temp.nothing_left(a, b), 'T2 the friendship, pairing and requests all end');
  PERFORM pg_temp.ok((SELECT status = 'unpaired' FROM public.pair_requests WHERE sender_id = a AND receiver_id = b),
    'T2 the pair request reads unpaired, as Unpair leaves it');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.custom_holidays WHERE user_id = a AND paired_user_id = b),
    'T2 their saved dates go with the pairing');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.pairings WHERE g IN (user_a_id, user_b_id) AND a IN (user_a_id, user_b_id))
    AND (SELECT count(*) = 2 FROM public.friends WHERE g IN (user_id, friend_user_id)), 'T2 another friend is untouched');

  -- T3: the same person adds again, is asked again, and both are back.
  PERFORM pg_temp.befriend(a, b);
  PERFORM pg_temp.ok((SELECT count(*) = 2 FROM public.friends WHERE a IN (user_id, friend_user_id) AND b IN (user_id, friend_user_id))
    AND EXISTS (SELECT 1 FROM public.pairings WHERE user_a_id = LEAST(a, b) AND user_b_id = GREATEST(a, b)),
    'T3 friends and paired again');
  PERFORM pg_temp.ok((SELECT referral_bonus_months = v_months FROM public.subscriptions WHERE user_id = a),
    'T3 re-adding earns no second referral month');

  -- T4: removal with a pair request still waiting; removing twice is harmless.
  INSERT INTO public.friends(user_id, friend_user_id, status) VALUES (c, d, 'accepted'), (d, c, 'accepted');
  INSERT INTO public.pair_requests(sender_id, receiver_id, status, visibility) VALUES (c, d, 'pending', 'visible') RETURNING id INTO v_id;
  PERFORM pg_temp.sign_in(c);
  PERFORM public.remove_friend_atomic(d);
  PERFORM pg_temp.ok((SELECT status = 'cancelled' FROM public.pair_requests WHERE id = v_id) AND pg_temp.nothing_left(c, d),
    'T4 a waiting pair request is cancelled');
  PERFORM pg_temp.ok((public.remove_friend_atomic(d)->>'success')::boolean, 'T4 removing twice is harmless');
  PERFORM pg_temp.ok(public.remove_friend_atomic(c)->>'error' = 'Cannot unfriend yourself', 'T4 not yourself');

  -- A request from someone who is not a friend yet survives a stray remove.
  INSERT INTO public.friend_requests(sender_id, receiver_id, status) VALUES (e, c, 'pending') RETURNING id INTO v_id;
  PERFORM public.remove_friend_atomic(e);
  PERFORM pg_temp.ok((SELECT status = 'pending' FROM public.friend_requests WHERE id = v_id), 'T4 a new request is left alone');

  -- T5: blocking works while a request is waiting, and ends it.
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (c, e);
  PERFORM pg_temp.ok((SELECT status = 'declined' FROM public.friend_requests WHERE id = v_id), 'T5 block with a waiting request');

  -- T6: blocking a paired friend ends everything too.
  PERFORM pg_temp.befriend(f, g);
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (g, f);
  PERFORM pg_temp.ok(pg_temp.nothing_left(f, g), 'T6 blocking ends the friendship, pairing and requests');

  -- T7: signed out, and who may call what.
  PERFORM pg_temp.sign_in(NULL);
  PERFORM pg_temp.ok(public.remove_friend_atomic(b)->>'error' = 'Not authenticated', 'T7 signed out is refused');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'private.issue_5040_end_friendship(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'private.issue_5040_end_friendship(uuid,uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.remove_friend_atomic(uuid)', 'EXECUTE'),
    'T7 nobody can end someone else''s friendship directly');
END
$test$;
ROLLBACK;

DELETE FROM auth.users WHERE id IN (SELECT pg_temp.uid(n) FROM generate_series(1, 9) n);
\echo 'issue #5040: all checks passed'
