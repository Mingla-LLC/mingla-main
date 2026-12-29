-- issue #4931: old RSVP alerts without a brand (20290407024931_issue_4931_old_rsvp_alerts.sql).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- It runs the migration file itself over rows of the old shape: O-0 is before, the rest after.
-- FAILS-ON-REVERT: O-1 to O-3, O-9 and O-10 without the file; it stops on a bad id without the check on
-- it; O-7 for every kind of alert; O-9a when the "could not finish" answer is dropped.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$f$ SELECT ('49313000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.be(n int) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', pg_temp.id(n), 'role', 'authenticated')::text END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(pg_temp.id(n)::text, ''), true);
END $f$;

-- The plain image has the older auth.users.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz, ADD COLUMN IF NOT EXISTS deleted_at timestamptz, ADD COLUMN IF NOT EXISTS banned_until timestamptz;

-- 6 owns brand 80, 7 is its event manager, 9 has left its team. 8 owns brand 81.
-- Events: 200 answered, 201 waits, 202 one of two answered, 203 answered and then deleted in the app,
-- 204 answered on the other brand, 205 answered while something else holds it, 299 does not exist.
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) SELECT pg_temp.id(n), 'old' || n || '@example.test', now() FROM generate_series(6, 9) n;
INSERT INTO public.brands (id, account_id, name, slug) VALUES (pg_temp.id(80), pg_temp.id(6), 'B80', 'old-4931-80'), (pg_temp.id(81), pg_temp.id(8), 'B81', 'old-4931-81');
INSERT INTO public.brand_team_members (brand_id, user_id, role, accepted_at, removed_at) VALUES
  (pg_temp.id(80), pg_temp.id(6), 'brand_owner', now(), NULL), (pg_temp.id(80), pg_temp.id(7), 'event_manager', now(), NULL),
  (pg_temp.id(80), pg_temp.id(9), 'event_manager', now(), now()), (pg_temp.id(81), pg_temp.id(8), 'brand_owner', now(), NULL);
INSERT INTO public.events (id, brand_id, created_by, title, slug, event_type, status, deleted_at)
SELECT pg_temp.id(n), pg_temp.id(b), pg_temp.id(6), 'Supper', 'old-4931-' || n, 'rsvp', 'scheduled', CASE WHEN n = 203 THEN now() END
  FROM (VALUES (200, 80), (201, 80), (202, 80), (203, 80), (204, 81), (205, 80)) v(n, b);
INSERT INTO public.event_rsvps (id, event_id, guest_name, guest_email, guest_phone, approval_status, rsvp_status, created_at)
SELECT pg_temp.id(n), pg_temp.id(e), 'Ada', 'old' || n || '@example.test', '+1555020' || lpad(n::text, 4, '0'), s, 'going', now() - interval '2 hours'
  FROM (VALUES (210, 200, 'approved'), (211, 201, 'pending'), (212, 202, 'approved'), (213, 202, 'pending'),
               (214, 203, 'denied'), (215, 204, 'approved'), (216, 205, 'approved')) v(n, e, s);

-- The old shape: no brand, no line, the event under event_id. Row id: event, then person.
INSERT INTO public.notifications (id, user_id, type, title, body, data, created_at, read_at, is_read)
SELECT pg_temp.id(e * 10 + p), pg_temp.id(p), 'business.rsvp_approval_requested', 'RSVP to approve', 'Ada asked to join Supper',
       jsonb_build_object('event_id', pg_temp.id(e), 'count', 1), now() - interval '1 hour', r, r IS NOT NULL
  FROM (VALUES (200, 6, NULL::timestamptz), (200, 7, '2026-12-01 10:00+00'), (200, 9, NULL), (201, 6, NULL), (201, 7, '2026-12-01 10:00+00'), (201, 9, NULL),
               (202, 6, NULL), (203, 6, NULL), (204, 8, NULL), (205, 6, NULL), (299, 6, NULL)) v(e, p, r);
-- The newer spelling of the key; ids that are none; other kinds without a brand, one of them asking too.
INSERT INTO public.notifications (id, user_id, type, title, body, data, created_at) VALUES
  (pg_temp.id(2000), pg_temp.id(6), 'business.rsvp_approval_requested', 'T', 'B', jsonb_build_object('eventId', pg_temp.id(200)), now() - interval '1 hour'),
  (pg_temp.id(2990), pg_temp.id(6), 'business.rsvp_approval_requested', 'T', 'B', '{"event_id": "not an id"}', now()),
  (pg_temp.id(2991), pg_temp.id(6), 'business.rsvp_approval_requested', 'T', 'B', '{}', now()),
  (pg_temp.id(2992), pg_temp.id(6), 'business.rsvp_approval_requested', 'T', 'B', '{"event_id": null}', now()),
  (pg_temp.id(2993), pg_temp.id(6), 'business.rsvp_approval_requested', 'T', 'B', '{"event_id": {"a": 1}}', now()),
  (pg_temp.id(2980), pg_temp.id(6), 'business.rsvp_new', 'T', 'B', jsonb_build_object('event_id', pg_temp.id(200)), now()),
  (pg_temp.id(2981), pg_temp.id(6), 'business.stay_request_received', 'T', 'B', jsonb_build_object('event_id', pg_temp.id(200)), now());
SET LOCAL session_replication_role = origin;

-- The brand, whether it is settled, whether it is read; then what the person's list is told.
CREATE FUNCTION pg_temp.row(n int) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text; a jsonb; r public.notifications;
BEGIN
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  SELECT * INTO STRICT r FROM public.notifications x WHERE x.id = pg_temp.id(n);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', r.user_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', r.user_id::text, true);
  a := public.inbox_open_v1('host');
  v := concat_ws(', ', COALESCE(right(r.brand_id::text, 2), 'no brand'), CASE WHEN r.data ? 'settled' THEN 'settled' END,
    CASE WHEN r.read_at IS NULL AND NOT r.is_read THEN 'unread' WHEN r.read_at IS NOT NULL AND r.is_read THEN 'read' ELSE '?' END,
    CASE WHEN a->'open' ? r.id::text THEN 'open' WHEN a->'done' ? r.id::text THEN 'done' END);
  PERFORM pg_temp.be(NULL);
  RETURN v;
END $f$;

SELECT pg_temp.ok(pg_temp.row(2006) = 'no brand, unread' AND pg_temp.row(2016) = 'no brand, unread',
  'O-0 before: the server has no answer for either, answered or not');

CREATE TEMP TABLE was ON COMMIT DROP AS SELECT n.* FROM public.notifications n;
CREATE TEMP TABLE sent ON COMMIT DROP AS SELECT (SELECT count(*) FROM public.push_messages) AS pushes, (SELECT count(*) FROM public.push_jobs) AS jobs,
  (SELECT count(*) FROM public.notification_outbox) AS queued, (SELECT count(*) FROM public.notification_deliveries) AS deliveries, (SELECT count(*) FROM public.notifications) AS alerts;

-- Another session holds event 205 while the migration runs.
CREATE EXTENSION IF NOT EXISTS dblink SCHEMA extensions;
SELECT set_config('search_path', current_setting('search_path') || ', ' || quote_ident(n.nspname), true)
  FROM pg_extension x JOIN pg_namespace n ON n.oid = x.extnamespace WHERE x.extname = 'dblink';
SELECT dblink_connect('held', 'host=127.0.0.1 dbname=' || current_database() || ' user=' || current_user);
SELECT dblink_exec('held', 'BEGIN');
SELECT * FROM dblink('held', format('SELECT count(pg_advisory_xact_lock(hashtextextended(%L, 0)))', 'rsvp_asks:' || pg_temp.id(205))) AS t(n bigint);

\ir ../20290407024931_issue_4931_old_rsvp_alerts.sql

SELECT pg_temp.ok(pg_temp.row(2006) = '80, settled, read' AND pg_temp.row(2000) = '80, settled, read', 'O-1 answered: settled, under either spelling of the event');
SELECT pg_temp.ok(pg_temp.row(2007) = '80, settled, read' AND (SELECT read_at = '2026-12-01 10:00+00' AND NOT data ? 'settledUnread' FROM public.notifications WHERE id = pg_temp.id(2007)),
  'O-2 already read: settled, and when it was read stays');
SELECT pg_temp.ok(pg_temp.row(2036) = '80, settled, read' AND pg_temp.row(2048) = '81, settled, read', 'O-3 a deleted event and another brand: settled, each under its own brand');
SELECT pg_temp.ok(pg_temp.row(2016) = '80, unread, open' AND pg_temp.row(2017) = '80, read, open', 'O-4 a guest still waits: it still asks, read or unread as it was');
SELECT pg_temp.ok(pg_temp.row(2026) = '80, unread, open', 'O-5 one of two guests answered: it still asks');
SELECT pg_temp.ok((SELECT count(*) FROM public.notifications n JOIN was w USING (id) WHERE n.id IN (pg_temp.id(2996), pg_temp.id(2990), pg_temp.id(2991), pg_temp.id(2992), pg_temp.id(2993))
  AND to_jsonb(n) = to_jsonb(w)) = 5, 'O-6 no event, an id that is none, or an event that is gone: left as it was');
SELECT pg_temp.ok((SELECT count(*) FROM public.notifications n JOIN was w USING (id) WHERE n.id IN (pg_temp.id(2980), pg_temp.id(2981)) AND to_jsonb(n) = to_jsonb(w)) = 2,
  'O-7 other kinds without a brand: left as they were');
SELECT pg_temp.ok(pg_temp.row(2009) = '80, settled, read' AND pg_temp.row(2019) = '80, unread, done', 'O-8 someone who left the team is asked for nothing');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notifications n JOIN was w USING (id)
  WHERE to_jsonb(n) - ARRAY['brand_id', 'data', 'read_at', 'is_read', 'short_line'] <> to_jsonb(w) - ARRAY['brand_id', 'data', 'read_at', 'is_read', 'short_line']
     OR n.data - 'settled' - 'settledUnread' <> w.data OR (w.read_at IS NOT NULL AND n.read_at IS DISTINCT FROM w.read_at)), 'O-8b nothing else in any row changed, and none came back unread');

SELECT pg_temp.ok(pg_temp.row(2056) LIKE '80, unread%' AND (SELECT array_agg(event_id) FROM private.rsvp_asks_late) = ARRAY[pg_temp.id(205)], 'O-9a held elsewhere: left for the sweep');
SELECT dblink_exec('held', 'ROLLBACK');
SELECT dblink_disconnect('held');
SELECT public.push_sweep_v1();
SELECT pg_temp.ok(pg_temp.row(2056) = '80, settled, read' AND NOT EXISTS (SELECT 1 FROM private.rsvp_asks_late), 'O-9 and the sweep that is already there settles it');

SELECT pg_temp.ok((SELECT (s.pushes, s.jobs, s.queued, s.deliveries, s.alerts) = ((SELECT count(*) FROM public.push_messages), (SELECT count(*) FROM public.push_jobs),
  (SELECT count(*) FROM public.notification_outbox), (SELECT count(*) FROM public.notification_deliveries), (SELECT count(*) FROM public.notifications)) FROM sent s),
  'O-11 no push, email or text queued, and no new alert');

CREATE TEMP TABLE once ON COMMIT DROP AS SELECT n.ctid AS at, n.id FROM public.notifications n;
\ir ../20290407024931_issue_4931_old_rsvp_alerts.sql
SELECT pg_temp.ok((SELECT count(*) FROM once o JOIN public.notifications n ON n.id = o.id AND n.ctid = o.at) = (SELECT count(*) FROM public.notifications)
  AND NOT EXISTS (SELECT 1 FROM private.rsvp_asks_late), 'O-12 run again: it writes nothing');

-- The guests who still waited are answered now.
UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = pg_temp.id(211);
UPDATE public.event_rsvps SET approval_status = 'denied' WHERE id = pg_temp.id(213);
SELECT pg_temp.ok(pg_temp.row(2016) = '80, settled, read' AND pg_temp.row(2017) = '80, settled, read' AND pg_temp.row(2026) = '80, settled, read',
  'O-10 a later answer settles the alerts that were left');
ROLLBACK;
