-- MINGLA-INVARIANT: I-4931-APPS-KEEP-TO-THEIR-ROWS | issue #4931 | No app, not even an old one, can delete or mark read the other app's notifications.
-- MINGLA-INVARIANT: I-4931-ANSWERED-REQUEST-SETTLES | issue #4931 | An answered friend, pair or plan request becomes one settled, read row in the same transaction; only a withdrawn one goes.
-- MINGLA-INVARIANT: I-4931-READ-MEANS-ONE-THING | issue #4931 | A row with read_at always has is_read.
-- MINGLA-INVARIANT: I-4931-INBOX-OWN-ROWS-ONLY | issue #4931 | The inbox functions work only for the signed-in person, on their own rows of the app they name.
-- issue #4931: the bell keeps what it was sent (20290320204931_issue_4931_notification_inbox.sql).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- FAILS-ON-REVERT: without the migration I-1 to I-4 fail on rows that were changed or deleted.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';
SELECT set_config('mingla.notifications_broadcast', 'off', true);
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$f$ SELECT ('49310000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid $f$;
-- Act as one signed-in person, as the apps do.
CREATE FUNCTION pg_temp.be(n int) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(n), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
END $f$;
CREATE FUNCTION pg_temp.refused(sql text, state text) RETURNS boolean LANGUAGE plpgsql AS $f$
BEGIN EXECUTE sql; RETURN false; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE = state; END $f$;
CREATE FUNCTION pg_temp.row_of(n int) RETURNS public.notifications LANGUAGE sql AS
$f$ SELECT x FROM public.notifications x WHERE x.id = pg_temp.id(n) $f$;

-- 1 = Anna, 2 = Ben, 3 = a stranger.
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) SELECT pg_temp.id(n), 'inbox' || n || '@example.test' FROM generate_series(1, 3) n;
INSERT INTO public.profiles (id, display_name, first_name, last_name) VALUES
  (pg_temp.id(1), 'Anna', NULL, NULL), (pg_temp.id(2), NULL, 'Ada', NULL), (pg_temp.id(3), NULL, NULL, NULL)
ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name;
INSERT INTO public.brands (id, account_id, name, slug)
SELECT pg_temp.id(n), pg_temp.id(1), 'B' || n, 'inbox-4931-' || n FROM generate_series(80, 81) n;
SET LOCAL session_replication_role = origin;

INSERT INTO public.notifications (id, user_id, type, title, body, brand_id)
SELECT pg_temp.id(n), pg_temp.id(1), t, 't', 'b', b FROM (VALUES
  (101, 'rsvp_pass', NULL::uuid), (102, 'business.order_paid', pg_temp.id(80)), (103, 'stripe.payout_failed', pg_temp.id(81)),
  (104, 'admin.support_assigned', NULL), (105, 'business.community_announcement', NULL)) v(n, t, b);

-- ── I-1 / I-2: today's Explorer app, exactly as it calls the table ─────────────────────────
SELECT pg_temp.be(1);
SAVEPOINT old_app;
SET LOCAL ROLE authenticated;
UPDATE public.notifications SET is_read = true, read_at = now() WHERE user_id = pg_temp.id(1) AND is_read = false;
RESET ROLE;
SELECT pg_temp.ok((SELECT array_agg(type) FROM public.notifications WHERE user_id = pg_temp.id(1) AND (is_read OR read_at IS NOT NULL)) = ARRAY['rsvp_pass'],
  'I-1 mark all read in an old Explorer app reads only its own rows');
SET LOCAL ROLE authenticated;
DELETE FROM public.notifications WHERE user_id = pg_temp.id(1);
RESET ROLE;
SELECT pg_temp.ok((SELECT count(*) FROM public.notifications WHERE user_id = pg_temp.id(1)) = 4,
  'I-2 Clear all in an old Explorer app leaves every Host and Admin row');
ROLLBACK TO old_app;

-- ── I-3: read means one thing; the Host app and Admin mark read as they do today ─────────────
SAVEPOINT host_app;
SET LOCAL ROLE authenticated;
UPDATE public.notifications SET read_at = now() WHERE id IN (pg_temp.id(102), pg_temp.id(104));
RESET ROLE;
SELECT pg_temp.ok((pg_temp.row_of(102)).is_read AND (pg_temp.row_of(104)).is_read, 'I-3 read_at brings is_read with it, for Host and for Admin');
UPDATE public.notifications SET is_read = false, read_at = NULL WHERE id = pg_temp.id(102);
SELECT pg_temp.ok(NOT (pg_temp.row_of(102)).is_read, 'I-3 the server can turn a row unread again');
ROLLBACK TO host_app;

-- ── I-4: requests ─────────────────────────────────────────────────────────────────────────
INSERT INTO public.collaboration_sessions (id, name, created_by) VALUES (pg_temp.id(60), 'Friday dinner', pg_temp.id(2));
SET LOCAL session_replication_role = replica;
INSERT INTO public.friend_requests (id, sender_id, receiver_id, status) VALUES (pg_temp.id(61), pg_temp.id(2), pg_temp.id(1), 'pending');
INSERT INTO public.pair_requests (id, sender_id, receiver_id, status) VALUES (pg_temp.id(62), pg_temp.id(2), pg_temp.id(1), 'pending');
INSERT INTO public.collaboration_invites (id, session_id, inviter_id, invited_user_id, status)
  VALUES (pg_temp.id(63), pg_temp.id(60), pg_temp.id(2), pg_temp.id(1), 'pending');
SET LOCAL session_replication_role = origin;
INSERT INTO public.notifications (id, user_id, type, title, body, short_line, related_id, idempotency_key, deep_link, data)
SELECT pg_temp.id(n), pg_temp.id(1), t, 'Ada wants…', 'Tap to accept or pass.', 'Wants to be friends', pg_temp.id(r)::text, 'k' || n, 'mingla://x', '{"requestId":"r","deepLink":"mingla://x"}'
FROM (VALUES (111, 'friend_request_received', 61), (112, 'pair_request_received', 62), (113, 'collaboration_invite_received', 63)) v(n, t, r);

SAVEPOINT waiting;
UPDATE public.friend_requests SET status = 'accepted' WHERE id = pg_temp.id(61);
UPDATE public.pair_requests SET status = 'accepted' WHERE id = pg_temp.id(62);
UPDATE public.collaboration_invites SET status = 'accepted' WHERE id = pg_temp.id(63);
SELECT pg_temp.ok((SELECT array_agg(type || '|' || title || '|' || (data->>'outcome') || '|' || (data->>'deepLink') || '|' || is_read || '|' || (read_at IS NOT NULL) || '|' || (data->>'type') ORDER BY id)
    FROM public.notifications WHERE id IN (pg_temp.id(111), pg_temp.id(112), pg_temp.id(113)))
  = ARRAY['friend_request_settled|You and Ada are connected|accepted|mingla://profile/' || pg_temp.id(2) || '|true|true|friend_request_settled',
          'pair_request_settled|You and Ada are paired|accepted|mingla://profile/' || pg_temp.id(2) || '|true|true|pair_request_settled',
          'plan_invite_settled|You joined Friday dinner|accepted|mingla://session/' || pg_temp.id(60) || '|true|true|plan_invite_settled'],
  'I-4 an accepted request settles, read, with its result and where it goes now');
SELECT pg_temp.ok((pg_temp.row_of(111)).deep_link = (pg_temp.row_of(111)).data->>'deepLink' AND (pg_temp.row_of(111)).body = ''
  AND (pg_temp.row_of(111)).short_line IS NULL AND (pg_temp.row_of(111)).data->>'requestId' = 'r', 'I-4 nothing on it still asks for an answer');
SELECT pg_temp.ok(pg_temp.refused($$INSERT INTO public.notifications (user_id, type, title, body, idempotency_key)
  VALUES (pg_temp.id(1), 'friend_request_received', 't', 'b', 'k111')$$, '23505'), 'I-4 the same alert again is still a repeat');
ROLLBACK TO waiting;

SELECT pg_temp.be(1);
UPDATE public.friend_requests SET status = 'declined' WHERE id = pg_temp.id(61);
SELECT pg_temp.ok((pg_temp.row_of(111)).type = 'friend_request_settled' AND (pg_temp.row_of(111)).title = 'Request declined'
  AND (pg_temp.row_of(111)).data->>'outcome' = 'declined' AND (pg_temp.row_of(111)).deep_link IS NULL
  AND NOT (pg_temp.row_of(111)).data ? 'deepLink', 'I-4 a declined request settles and leads nowhere');
UPDATE public.friend_requests SET status = 'pending' WHERE id = pg_temp.id(61);
SELECT pg_temp.ok((pg_temp.row_of(111)).type = 'friend_request_settled' AND (pg_temp.row_of(111)).idempotency_key IS NULL,
  'I-4 asked again: the old answer stays and the new ask is not a repeat');
ROLLBACK TO waiting;

DELETE FROM public.collaboration_invites WHERE id = pg_temp.id(63);
UPDATE public.pair_requests SET status = 'cancelled' WHERE id = pg_temp.id(62);
SELECT pg_temp.be(2);
UPDATE public.friend_requests SET status = 'declined' WHERE id = pg_temp.id(61);
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notifications WHERE id IN (pg_temp.id(111), pg_temp.id(112), pg_temp.id(113))),
  'I-4 cancelled, taken back by the asker, or deleted: the row goes');
ROLLBACK TO waiting;
SELECT pg_temp.be(1);

-- ── I-5: what the apps call ─────────────────────────────────────────────────────────────────
SELECT pg_temp.ok((SELECT bool_and(has_function_privilege('authenticated', f, 'EXECUTE') AND NOT has_function_privilege('anon', f, 'EXECUTE')
      AND NOT has_function_privilege('service_role', f, 'EXECUTE'))
    FROM unnest(ARRAY['public.inbox_read_v1(text,uuid[],uuid)', 'public.inbox_remove_v1(text,uuid[],uuid)', 'public.inbox_restore_v1(text,uuid[])']) f),
  'I-5 only signed-in people can run them');
SELECT pg_temp.ok((SELECT bool_and(prosecdef AND 'search_path=""' = ANY (proconfig)) FROM pg_proc
  WHERE pronamespace = 'public'::regnamespace AND proname IN ('inbox_read_v1', 'inbox_remove_v1', 'inbox_restore_v1')), 'I-5 fixed search path');
SET LOCAL ROLE authenticated;
SELECT pg_temp.ok(pg_temp.refused($$SELECT public.inbox_read_v1('admin')$$, '22023') AND pg_temp.refused($$SELECT public.inbox_remove_v1(NULL)$$, '22023')
  AND pg_temp.refused($$SELECT public.inbox_restore_v1('Host', '{}')$$, '22023'), 'I-5 an unknown app is refused');

SELECT pg_temp.ok(public.inbox_read_v1('explorer', ARRAY[pg_temp.id(102), pg_temp.id(103), pg_temp.id(104)]) = '{}'
  AND public.inbox_remove_v1('explorer', ARRAY[pg_temp.id(102), pg_temp.id(104)]) = '{}'
  AND public.inbox_read_v1('host', ARRAY[pg_temp.id(101)]) = '{}'
  AND public.inbox_remove_v1('host', ARRAY[pg_temp.id(101), pg_temp.id(104)]) = '{}', 'I-5 the other app''s rows are out of reach, even by id');
SELECT pg_temp.ok(public.inbox_read_v1('host', '{}') = '{}', 'I-5 an empty list is no rows, not every row');
SELECT pg_temp.ok((SELECT array_agg(x ORDER BY x) FROM unnest(public.inbox_read_v1('host', NULL, pg_temp.id(80))) x) = ARRAY[pg_temp.id(102), pg_temp.id(105)],
  'I-5 Host mark all read: this brand''s rows and the rows about no brand');
SELECT pg_temp.ok(public.inbox_read_v1('host', NULL, pg_temp.id(80)) = '{}', 'I-5 only the rows it changed come back');
-- An old Explorer "mark all read" could leave is_read without read_at. Either one missing means not read yet.
SAVEPOINT half_read;
RESET ROLE;
SET LOCAL session_replication_role = replica;
UPDATE public.notifications SET is_read = true, read_at = NULL WHERE id = pg_temp.id(102);
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT pg_temp.ok(public.inbox_read_v1('host', ARRAY[pg_temp.id(102)]) = ARRAY[pg_temp.id(102)]
  AND (pg_temp.row_of(102)).read_at IS NOT NULL AND (pg_temp.row_of(102)).is_read, 'I-5 a half-read row is read in full');
ROLLBACK TO half_read;
SELECT pg_temp.ok((SELECT array_agg(x ORDER BY x) FROM unnest(public.inbox_remove_v1('host', NULL, pg_temp.id(80))) x) = ARRAY[pg_temp.id(102), pg_temp.id(105)],
  'I-5 Host clear read leaves unread rows and the other brand''s');

SELECT pg_temp.ok(cardinality(public.inbox_read_v1('explorer')) = 4, 'I-5 Explorer mark all read');
SELECT pg_temp.ok(public.inbox_remove_v1('explorer') = ARRAY[pg_temp.id(101)], 'I-5 clear read keeps requests still waiting for an answer');
SELECT pg_temp.ok(public.inbox_remove_v1('explorer', ARRAY[pg_temp.id(111)]) = ARRAY[pg_temp.id(111)], 'I-5 one row can be removed by id');

-- Undo, and someone else.
SELECT pg_temp.be(3);
SELECT pg_temp.ok(public.inbox_restore_v1('explorer', ARRAY[pg_temp.id(101)]) = '{}' AND public.inbox_read_v1('host', ARRAY[pg_temp.id(103)]) = '{}'
  AND public.inbox_remove_v1('host', ARRAY[pg_temp.id(103)]) = '{}', 'I-5 a stranger with the right ids changes nothing');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notifications WHERE user_id = pg_temp.id(1)), 'I-5 and reads nothing');
SELECT pg_temp.be(1);
SELECT pg_temp.ok(public.inbox_restore_v1('host', ARRAY[pg_temp.id(101)]) = '{}', 'I-5 undo stays in its own app');
SELECT pg_temp.ok(public.inbox_restore_v1('explorer', ARRAY[pg_temp.id(101)]) = ARRAY[pg_temp.id(101)], 'I-5 undo brings it back');
RESET ROLE;
UPDATE public.notifications SET deleted_at = now() - interval '11 minutes' WHERE id = pg_temp.id(101);
SET LOCAL ROLE authenticated;
SELECT pg_temp.ok(public.inbox_restore_v1('explorer', ARRAY[pg_temp.id(101)]) = '{}', 'I-5 not after ten minutes');
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true), set_config('request.jwt.claim.sub', '', true);
SELECT pg_temp.ok(pg_temp.refused($$SELECT public.inbox_read_v1('explorer')$$, '42501'), 'I-5 nobody signed in, nothing done');

-- ── I-7: a tapped push (20290321124931) ───────────────────────────────────────────────────────
SELECT pg_temp.ok(pg_temp.refused($$SELECT public.inbox_push_tapped_v1(pg_temp.id(103))$$, '42501'), 'I-7 nobody signed in, no tap recorded');
SELECT pg_temp.be(3);
SELECT pg_temp.ok(NOT public.inbox_push_tapped_v1(pg_temp.id(103)), 'I-7 a stranger cannot record a tap');
SELECT pg_temp.be(1);
SELECT pg_temp.ok(NOT (pg_temp.row_of(103)).push_clicked, 'I-7 and the row is as it was');
CREATE TEMP TABLE before_tap ON COMMIT DROP AS SELECT to_jsonb(n) - 'push_clicked' - 'push_clicked_at' AS j FROM public.notifications n WHERE n.id = pg_temp.id(103);
SELECT pg_temp.ok(public.inbox_push_tapped_v1(pg_temp.id(103)) AND (pg_temp.row_of(103)).push_clicked AND (pg_temp.row_of(103)).push_clicked_at IS NOT NULL
  AND (SELECT j FROM before_tap) = to_jsonb(pg_temp.row_of(103)) - 'push_clicked' - 'push_clicked_at', 'I-7 a tap is recorded and nothing else changes');
SELECT pg_temp.ok(NOT public.inbox_push_tapped_v1(pg_temp.id(103)), 'I-7 the first tap counts');
RESET ROLE;
SELECT pg_temp.ok(NOT has_function_privilege('anon', 'public.inbox_push_tapped_v1(uuid)', 'EXECUTE'), 'I-7 signed-in people only');

-- ── I-6: columns, stacks and live updates ─────────────────────────────────────────────────────
SELECT pg_temp.ok(pg_temp.refused($$UPDATE public.notifications SET short_line = repeat('x', 61) WHERE id = pg_temp.id(101)$$, '23514')
  AND pg_temp.refused($$UPDATE public.notifications SET stack = 'other' WHERE id = pg_temp.id(101)$$, '23514'), 'I-6 a long line and an unknown stack are refused');
INSERT INTO public.notifications (id, user_id, type, title, body, stack) VALUES (pg_temp.id(120), pg_temp.id(1), 'admin.report', 't', 'b', 'mingla_team');
SELECT pg_temp.be(1);
SET LOCAL ROLE authenticated;
SELECT pg_temp.ok(public.inbox_read_v1('host', ARRAY[pg_temp.id(120)]) = ARRAY[pg_temp.id(120)], 'I-6 the Host app owns the Mingla team stack');
RESET ROLE;
SELECT pg_temp.ok((SELECT pg_get_triggerdef(oid) ~ 'short_line' AND pg_get_triggerdef(oid) ~ 'picture_url' AND pg_get_triggerdef(oid) ~ 'old.stack'
  FROM pg_trigger WHERE tgname = 'notifications_user_broadcast_upd'), 'I-6 a change to the new columns reaches an open list');
SELECT pg_temp.ok(has_function_privilege('service_role', 'public.push_picture_v1(jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.push_picture_v1(jsonb)', 'EXECUTE'), 'I-6 the server can look up the picture; people cannot');
ROLLBACK;
