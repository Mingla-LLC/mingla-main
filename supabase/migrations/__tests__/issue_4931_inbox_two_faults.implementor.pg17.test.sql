-- MINGLA-INVARIANT: I-4931-SUPPORT-ENDS-WITH-TEAM | issue #4931 | Support access ends with a place on the team (admin_team_set_member). Coming back does not bring it back; a change of role keeps it.
-- MINGLA-INVARIANT: I-4931-ANSWERED-ASK-SETTLES | issue #4931 | When nobody an RSVP alert asked about waits any more, the alert is settled for the whole team by an update of its row, which reaches open lists live. When one waits again it is put back.
-- issue #4931: two faults in the inbox (20290403004931_issue_4931_inbox_two_faults.sql).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- FAILS-ON-REVERT: T-2 with the older admin_team_set_member; A-1 to A-7 without the two triggers.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$f$ SELECT ('49312000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.be(n int) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', pg_temp.id(n), 'role', 'authenticated')::text END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(pg_temp.id(n)::text, ''), true);
END $f$;

-- The plain image has the older auth.users.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz, ADD COLUMN IF NOT EXISTS deleted_at timestamptz, ADD COLUMN IF NOT EXISTS banned_until timestamptz;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) SELECT pg_temp.id(n), 'Two' || n || '@Example.test', now() FROM generate_series(1, 9) n;

-- ── The team ────────────────────────────────────────────────────────────────
-- 1 is an admin. 2, 3 and 4 are on the team with support access; 5 is on support and not on the team.
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('Two1@Example.test', 'admin', 'active', now()), ('two4@example.test', 'partner', 'active', now());
INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES ('two2@example.test', 'growth', 'active', now()), ('two3@example.test', 'growth', 'active', now());
INSERT INTO public.support_staff (user_id, enabled, available, role) VALUES
  (pg_temp.id(2), true, true, 'lead'), (pg_temp.id(3), true, true, 'staff'), (pg_temp.id(4), true, false, 'staff'), (pg_temp.id(5), true, true, 'staff');
SET LOCAL session_replication_role = origin;

-- enabled, available, the server's support check, the team check the app uses
CREATE FUNCTION pg_temp.staff(n int) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.be(n);
  SELECT concat_ws(' ', s.enabled, s.available, public.is_support_staff(s.user_id), public.team_badge()->>'staff') INTO v
    FROM public.support_staff s WHERE s.user_id = pg_temp.id(n);
  PERFORM pg_temp.be(1);
  RETURN v;
END $f$;
SELECT pg_temp.be(1);

SELECT pg_temp.ok(pg_temp.staff(2) = 't t t true' AND pg_temp.staff(4) = 't f t true', 'T-1 support staff on the team pass the one team check');
SELECT public.admin_team_set_member('two2@example.test', 'growth', 'revoked');
SELECT pg_temp.ok(pg_temp.staff(2) = 'f f f false', 'T-2 removing someone ends their support access');
SELECT pg_temp.ok((SELECT count(*) FROM public.support_audit_log WHERE action = 'staff_revoked' AND actor_user_id = pg_temp.id(1) AND metadata->>'user_id' = pg_temp.id(2)::text) = 1,
  'T-3 and it is on record, once');
SELECT pg_temp.ok(pg_temp.staff(3) = 't t t true' AND pg_temp.staff(5) = 't t f false', 'T-4 nobody else is touched');
SELECT public.admin_team_set_member('two2@example.test', 'growth', 'active');
SELECT pg_temp.ok(pg_temp.staff(2) = 'f f f true', 'T-5 coming back does not bring it back');
SELECT public.issue_3988_set_permissions(pg_temp.id(2), 'teammate');
SELECT pg_temp.ok(pg_temp.staff(2) = 't f t true', 'T-6 it is given again in Admin');
SELECT public.admin_team_set_member('two3@example.test', 'partner', 'active');
SELECT public.admin_team_set_member('two4@example.test', 'growth', 'active');
SELECT pg_temp.ok(pg_temp.staff(3) = 't t t true' AND pg_temp.staff(4) = 't f t true', 'T-7 a change of role, either way, keeps it');

-- What the migration runs once.
SELECT private.team_support_off_v1(s.user_id, NULL) FROM public.support_staff s WHERE s.enabled OR s.available;
SELECT pg_temp.ok(pg_temp.staff(5) = 'f f f false' AND pg_temp.staff(3) = 't t t true' AND pg_temp.staff(4) = 't f t true' AND pg_temp.staff(2) = 't f t true',
  'T-8 the one-time run changes only people who are not on the team');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
  WHERE has_function_privilege(r, 'private.team_support_off_v1(uuid, uuid)', 'EXECUTE') OR has_function_privilege(r, 'public.rsvp_asks_follow_v1()', 'EXECUTE')),
  'T-9 nobody can call either new function');
SELECT pg_temp.ok(has_function_privilege('authenticated', 'public.admin_team_set_member(text, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.admin_team_set_member(text, text, text)', 'EXECUTE'), 'T-10 admin_team_set_member keeps its callers');

-- ── Requests to join an RSVP ────────────────────────────────────────────────
-- 6 owns brand 80 and 7 is its event manager. 8 owns brand 81.
SET LOCAL session_replication_role = replica;
INSERT INTO public.brands (id, account_id, name, slug) VALUES (pg_temp.id(80), pg_temp.id(6), 'B80', 'two-4931-80'), (pg_temp.id(81), pg_temp.id(8), 'B81', 'two-4931-81');
INSERT INTO public.brand_team_members (brand_id, user_id, role, accepted_at) VALUES
  (pg_temp.id(80), pg_temp.id(6), 'brand_owner', now()), (pg_temp.id(80), pg_temp.id(7), 'event_manager', now()), (pg_temp.id(81), pg_temp.id(8), 'brand_owner', now());
INSERT INTO public.events (id, brand_id, created_by, title, slug, event_type, status)
SELECT pg_temp.id(n), pg_temp.id(b), pg_temp.id(6), 'Supper', 'two-4931-' || n, 'rsvp', 'live'
  FROM (VALUES (200, 80), (201, 80), (202, 81), (203, 80), (204, 80), (205, 80)) v(n, b);
INSERT INTO public.event_rsvps (id, event_id, guest_name, guest_email, guest_phone, approval_status, rsvp_status, created_at)
SELECT pg_temp.id(n), pg_temp.id(e), 'Ada', 'ada' || n || '@example.test', '+1555010' || lpad(n::text, 4, '0'), 'pending', 'going', now() - interval '2 hours'
  FROM (VALUES (210, 200), (211, 200), (212, 201), (213, 202), (214, 203), (215, 204), (216, 205)) v(n, e);
-- For each event: a row for each person on its brand. 200 names its event the older way, 205's has no line.
INSERT INTO public.notifications (id, user_id, brand_id, type, title, body, short_line, data, created_at)
SELECT pg_temp.id(e * 10 + p), pg_temp.id(p), pg_temp.id(b), 'business.rsvp_approval_requested', 'RSVP to approve', 'Ada asked to join Supper',
       CASE WHEN e <> 205 THEN 'Waiting for your approval' END, jsonb_build_object(CASE WHEN e = 200 THEN 'event_id' ELSE 'eventId' END, pg_temp.id(e)), now() - interval '1 hour'
  FROM (VALUES (200, 80, 6), (200, 80, 7), (201, 80, 6), (202, 81, 8), (203, 80, 6), (204, 80, 6), (205, 80, 6)) v(e, b, p);
SET LOCAL session_replication_role = origin;

-- 'asks', or 'settled' with whether it is read; then what the server says of it.
CREATE FUNCTION pg_temp.row(e int, p int) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text; a jsonb;
BEGIN
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  PERFORM pg_temp.be(p);
  a := public.inbox_open_v1('host');
  SELECT CASE WHEN n.data ? 'settled' THEN 'settled' || CASE WHEN n.read_at IS NOT NULL AND n.is_read AND n.short_line IS NULL THEN ' read' ELSE ' ?' END
              ELSE 'asks' || CASE WHEN n.short_line IS NOT DISTINCT FROM 'Waiting for your approval' THEN '' ELSE ' no line' END END
         || CASE WHEN a->'open' ? n.id::text THEN ', open' ELSE '' END INTO v
    FROM public.notifications n WHERE n.id = pg_temp.id(e * 10 + p);
  PERFORM pg_temp.be(6);
  RETURN v;
END $f$;
SELECT pg_temp.be(7);

SELECT pg_temp.ok(pg_temp.row(200, 6) = 'asks, open' AND pg_temp.row(200, 7) = 'asks, open', 'A-0 both people are asked');
SELECT pg_temp.be(7);
UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = pg_temp.id(210);
SELECT pg_temp.ok(pg_temp.row(200, 6) = 'asks, open', 'A-1a one of two guests approved: the alert still asks');
SELECT pg_temp.be(7);
SELECT public.business_set_rsvp_guest_status(pg_temp.id(200), 'approve', 'all_pending');
SELECT pg_temp.ok(pg_temp.row(200, 6) = 'settled read' AND pg_temp.row(200, 7) = 'settled read', 'A-1 the last one approved by a teammate: settled for the whole team');
UPDATE public.event_rsvps SET approval_status = 'denied' WHERE id = pg_temp.id(212);
SELECT pg_temp.ok(pg_temp.row(201, 6) = 'settled read', 'A-2 declined: settled');
UPDATE public.event_rsvps SET rsvp_status = 'not_going' WHERE id = pg_temp.id(214);
SELECT pg_temp.ok(pg_temp.row(203, 6) = 'settled read', 'A-3 the guest cancelled: settled');
DELETE FROM public.event_rsvps WHERE id = pg_temp.id(215);
SELECT pg_temp.ok(pg_temp.row(204, 6) = 'settled read', 'A-4 the request was removed: settled');
UPDATE public.event_rsvps SET rsvp_status = 'going' WHERE id = pg_temp.id(214);
SELECT pg_temp.ok(pg_temp.row(203, 6) = 'asks, open', 'A-5 the guest asks again: the alert is back, with its line');
UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = pg_temp.id(216);
SELECT pg_temp.ok(pg_temp.row(205, 6) = 'settled read', 'A-6a a row with no line settles too');
UPDATE public.event_rsvps SET approval_status = 'pending' WHERE id = pg_temp.id(216);
SELECT pg_temp.ok(pg_temp.row(205, 6) = 'asks no line, open', 'A-6 and comes back with none');
SELECT pg_temp.ok(pg_temp.row(202, 8) = 'asks, open', 'A-7 another brand''s request is not touched');
SELECT pg_temp.ok((SELECT count(*) FROM public.notifications WHERE id = pg_temp.id(2006) AND title = 'RSVP to approve' AND body = 'Ada asked to join Supper'
  AND data->>'event_id' = pg_temp.id(200)::text) = 1, 'A-8 the rest of the alert is as it was');

-- The live message: the row's own update, once per answer.
SELECT pg_temp.ok((SELECT count(*) FROM pg_trigger WHERE tgname = 'notifications_user_broadcast_upd' AND tgenabled <> 'D'
  AND pg_get_triggerdef(oid) LIKE '%old.data IS DISTINCT FROM new.data%') = 1, 'A-9 a change to what a row says is sent live');
CREATE TEMP TABLE seen ON COMMIT DROP AS SELECT ctid AS at, id FROM public.notifications WHERE brand_id = pg_temp.id(80);
UPDATE public.event_rsvps SET guest_name = 'Ada B' WHERE id = pg_temp.id(210);
UPDATE public.event_rsvps SET rsvp_status = 'not_going' WHERE id = pg_temp.id(210);
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM seen s JOIN public.notifications n USING (id) WHERE n.ctid <> s.at AND n.type = 'business.rsvp_approval_requested'),
  'A-10 a change that answers nothing writes nothing');
ROLLBACK;
