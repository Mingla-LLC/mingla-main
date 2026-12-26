-- #5040: a removed friend can be added back.
--
-- Ending a friendship left three things behind, and each one blocked or
-- silently swallowed the next "Add":
--   1. the pairing ("Already paired with this user", with Unpair hidden),
--   2. the accepted friend request (one row per sender and receiver, so the
--      next Add reused it and nobody was asked again),
--   3. pair requests still marked pending or accepted.
-- Blocking also failed outright while a friend request was pending, because it
-- wrote 'cancelled', a status friend_requests does not allow.
--
-- INVARIANT I-5040-FRIENDSHIP-ENDS-WHOLE: whoever ends a friendship goes
-- through private.issue_5040_end_friendship, which ends all of it at once.
-- Enforced by issue_5040_end_friendship.implementor.pg17.test.sql.

BEGIN;

-- Replace only the two bodies this change was written against.
DO $guard$
DECLARE
  v_remove text := (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc
                     WHERE oid = 'public.remove_friend_atomic(uuid)'::regprocedure);
  v_block text := (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc
                    WHERE oid = 'public.handle_user_blocked()'::regprocedure);
BEGIN
  -- The live body, or this file's own (a second run changes nothing).
  IF v_remove NOT IN ('eeafd682db557cddbfd7848e18fdb12e', '59b582e9e93a3b9675c871c1f9f5c86e')
     OR v_block NOT IN ('2325e9cd0b8ae797b6cfa61221442f06', 'cb542766c79d8f552ac7b34de42635d3') THEN
    RAISE EXCEPTION 'issue_5040: remove_friend_atomic (%) or handle_user_blocked (%) changed; re-review before replacing', v_remove, v_block;
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION private.issue_5040_end_friendship(p_user uuid, p_other uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Same lock order as unpair_atomic: the pairing, then its pair request.
  PERFORM 1 FROM public.pairings
    WHERE user_a_id = LEAST(p_user, p_other) AND user_b_id = GREATEST(p_user, p_other)
    FOR UPDATE;

  -- The statuses unpair_atomic and a cancelled pair request already use.
  UPDATE public.pair_requests
    SET status = CASE status WHEN 'accepted' THEN 'unpaired' ELSE 'cancelled' END,
        updated_at = now()
    WHERE status IN ('pending', 'accepted')
      AND ((sender_id = p_user AND receiver_id = p_other)
        OR (sender_id = p_other AND receiver_id = p_user));

  -- Saved and archived dates follow by ON DELETE CASCADE, as when unpairing.
  DELETE FROM public.pairings
    WHERE user_a_id = LEAST(p_user, p_other) AND user_b_id = GREATEST(p_user, p_other);

  -- Closed, not deleted: every Add path already reopens a declined request,
  -- and a referral credit keeps its link to the request that earned it.
  UPDATE public.friend_requests
    SET status = 'declined', updated_at = now()
    WHERE status = 'accepted'
      AND ((sender_id = p_user AND receiver_id = p_other)
        OR (sender_id = p_other AND receiver_id = p_user));

  DELETE FROM public.friends
    WHERE (user_id = p_user AND friend_user_id = p_other)
       OR (user_id = p_other AND friend_user_id = p_user);
END;
$function$;

REVOKE ALL ON FUNCTION private.issue_5040_end_friendship(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.remove_friend_atomic(p_friend_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;

  IF v_user_id = p_friend_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot unfriend yourself');
  END IF;

  PERFORM private.issue_5040_end_friendship(v_user_id, p_friend_user_id);

  RETURN jsonb_build_object('success', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.handle_user_blocked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
BEGIN
  PERFORM private.issue_5040_end_friendship(NEW.blocker_id, NEW.blocked_id);

  -- 'cancelled' is not a friend_requests status; writing it made the block fail.
  UPDATE public.friend_requests
  SET status = 'declined', updated_at = now()
  WHERE status = 'pending'
    AND ((sender_id = NEW.blocker_id AND receiver_id = NEW.blocked_id)
      OR (sender_id = NEW.blocked_id AND receiver_id = NEW.blocker_id));

  RETURN NEW;
END;
$function$;

-- Free the people already stuck: a pairing, or an accepted request, between two
-- people who are no longer friends.
DO $backfill$
DECLARE
  v_pair record;
  v_count integer := 0;
BEGIN
  FOR v_pair IN
    SELECT DISTINCT LEAST(x.a, x.b) AS a, GREATEST(x.a, x.b) AS b
    FROM (
      SELECT user_a_id AS a, user_b_id AS b FROM public.pairings
      UNION ALL
      SELECT sender_id, receiver_id FROM public.friend_requests WHERE status = 'accepted'
    ) x
    WHERE NOT EXISTS (
      SELECT 1 FROM public.friends f
      WHERE (f.user_id = x.a AND f.friend_user_id = x.b)
         OR (f.user_id = x.b AND f.friend_user_id = x.a)
    )
  LOOP
    PERFORM private.issue_5040_end_friendship(v_pair.a, v_pair.b);
    v_count := v_count + 1;
  END LOOP;
  RAISE NOTICE 'issue_5040: % stuck pair(s) of people freed', v_count;
END
$backfill$;

COMMIT;
