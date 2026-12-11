-- Issue #4743 (demo daily cap and pick-up) -- implementor suite for
-- 20290101134743_issue_4743_demo_cap_and_pickup.sql on the fully replayed PG17
-- schema. Everything is rolled back. The two-session race is in
-- issue_4743_demo_cap_race.tester.adversarial.pg17.test.sql.
--
-- INVARIANT demo-daily-cap-holds | gate booking_cap_hold | test this file
-- INVARIANT demo-assignee-cards-follow | gate issue_4743_booking_cards_follow | test this file
--
--   CAPCHECK  daily_cap_minutes: absent or an integer 10..1440 and never below
--             the call length; host-demo has 240, the other two have none.
--   HOLD      the cap counts active bookings (booked, moved) on the
--             scheduler's own day plus live holds, at each booking's own
--             length; a full day refuses; a repeated hold id is answered once;
--             old holds go; release drops one hold.
--   DAYMIN    {"YYYY-MM-DD": minutes} for whole scheduler days, ISO keys under
--             any DateStyle; live holds count, holds 10 minutes old do not.
--   ATOMIC    a booking row that carries its hold id (cap_hold_id) deletes
--             that hold in the same insert, also on an ignored duplicate, so
--             the day counts it once.
--   GRANTS    service-role only for the cap functions and the holds table;
--             pick-up and hand-to signed-in only; clients cannot write
--             assigned_to; every new definer function pins its search_path.
--   PICKUP    a teammate who can see calls takes a call no one has; again is
--             a no-op; someone else's is PT409 taken (a name, no email);
--             outsiders, website-only, agents and cancelled calls are refused.
--   HANDTO    to an active teammate who can see calls, or back to no one;
--             a stale assigned_at is PT409 changed_since; one audit row each.
--   CARDS     the demo cards' owner follows the assignee, hand-added people
--             stay, the owner is never a watcher, Done means names who takes
--             the call; the one-hour card made later follows too; a move keeps
--             it; a cancel closes the cards; a done card is left alone; Kunle
--             and Seth both owning a card still leaves a watcher.
--   CALENDAR  admin_calendar_calls rows carry assigned_name, assigned_to_me
--             and assigned_at, never an email.
--   CONNECTOR list_calendar's booked and moved Host demos carry assigned (a
--             name or Needs someone); Creator and Local calls and cancelled or
--             declined demos carry none.
--   AUDIENCE  Creator and Local calls cannot be picked up or handed on.
--   PEOPLE    the system watcher is always kept; more than 10 owners or
--             watchers is refused, never trimmed.
--   VOLATILE  the day read, day count and hold are VOLATILE.
--   ASSIGN    the previous taker comes from the locked row.
--   STAMP     Hand to with the assigned_at string Admin reads from
--             admin_calendar_calls; a display name resolves, an ambiguous one
--             is not a teammate.
--
-- FAILS-ON-REVERT: before the migration the functions and columns do not
-- exist; without the advisory lock or with a STABLE hold the race suite fails;
-- with the owner hard-coded to Kunle the CARDS checks fail.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

-- #4847 M6 (Q4): new bookings make no demo Work cards any more. The cards already
-- open in production still follow the assignee until #4847 P7 moves them onto the
-- host cards, so the CARDS block below rebuilds such legacy cards with the
-- pre-#4847 builder, restored inside this rolled-back transaction (copied from
-- 20290101134743_issue_4743_demo_cap_and_pickup.sql).
CREATE OR REPLACE FUNCTION public.issue_4640_create_work_card(p_action_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE a public.booking_work_actions; b public.book_call_leads; c public.ops_work_cards; v_title text; v_when text; v_label text; v_event uuid; v_team_zone text;
  v_people record;
BEGIN
  -- booking_id never changes, so it is read without a lock to find the booking.
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.id = p_action_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO b FROM public.book_call_leads x WHERE x.id = a.booking_id FOR SHARE;
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.id = p_action_id FOR UPDATE;
  IF NOT FOUND OR a.state = 'cancelled' THEN RETURN NULL; END IF;
  IF a.card_id IS NOT NULL THEN RETURN a.card_id; END IF;
  IF b.id IS NULL OR b.status IN ('cancelled','declined') THEN
    UPDATE public.booking_work_actions SET state='cancelled', updated_at=now() WHERE id=a.id; RETURN NULL;
  END IF;
  SELECT s.time_zone INTO v_team_zone FROM public.booking_scheduler_profiles s WHERE s.key=b.scheduler_key;
  v_when := to_char(b.call_at AT TIME ZONE COALESCE(NULLIF(b.booker_time_zone,''),'UTC'), 'FMDay, FMDD Mon at HH24:MI') || ' ' || COALESCE(NULLIF(b.booker_time_zone,''),'UTC');
  v_label := COALESCE(NULLIF(btrim(b.venue),''), b.name);
  v_title := left(CASE a.automation_kind WHEN 'booking_confirmation' THEN 'Confirm new demo — ' ELSE 'Reconfirm demo in 1 hour — ' END || v_label || ' · ' || v_when, 160);
  INSERT INTO public.ops_work_cards (title,instructions,done_means,status,due_on,due_source,sprint_id,plan,created_by,created_via,updated_by,updated_via,auto_key)
  VALUES (v_title,
    left(format('Call %s to confirm the %s Host demo. Phone: %s. Email: %s. What they run: %s. Social: %s. The video call starts %s.',
      b.name, CASE a.automation_kind WHEN 'booking_confirmation' THEN 'newly booked' ELSE 'one-hour' END,
      COALESCE(b.phone_e164,'missing'), b.email, COALESCE(b.icp,'unknown'), b.social_url, v_when), 4000),
    public.issue_4743_demo_done_means(a.automation_kind, b.assigned_to),
    'todo', (a.due_at AT TIME ZONE COALESCE(v_team_zone,'America/New_York'))::date, 'explicit', public.ops_sprint_ensure(public.ops_today(NULL)), '[]'::jsonb,
    'system@usemingla.com','system','system@usemingla.com','system', a.idempotency_key)
  RETURNING * INTO c;
  SELECT * INTO v_people FROM public.issue_4743_demo_people(
    ARRAY[]::text[], ARRAY['seth@usemingla.com'], NULL, COALESCE(b.assigned_to, 'kunle@usemingla.com'));
  PERFORM public.ops_people_set(c.id, v_people.owners, v_people.watchers, 'system@usemingla.com', NULL);
  INSERT INTO public.ops_work_links(card_id,kind,target_id,label,added_by,added_via)
  VALUES(c.id,'booking',b.id,public.ops_link_label('booking',b.id),'system@usemingla.com',NULL) ON CONFLICT DO NOTHING;
  v_event := public.ops_card_event(c.id,'system@usemingla.com','system','added',NULL,NULL,public.ops_card_snapshot(c.id),NULL,c.revision);
  PERFORM public.ops_log_write('system@usemingla.com','system','auto_added','info',c.id,'work_card',c.id,
    format('Mingla added Card %s: %s',c.number,c.title),jsonb_build_object('auto_key',a.idempotency_key,'booking_id',b.id,'call_at',b.call_at));
  UPDATE public.booking_work_actions SET state='created',card_id=c.id,updated_at=now() WHERE id=a.id;
  RETURN c.id;
END $$;
create function pg_temp.legacy_actions(p_booking_key text) returns void
language plpgsql as $fn$
declare b public.book_call_leads; a uuid;
begin
  select * into b from public.book_call_leads where booking_key = p_booking_key;
  insert into public.booking_work_actions (booking_id, automation_kind, due_at, call_at, idempotency_key) values
    (b.id, 'booking_confirmation', now(), b.call_at, 'demo_booked:' || b.id),
    (b.id, 'one_hour_confirmation', b.call_at - interval '1 hour', b.call_at, 'demo_hour:' || b.id)
  on conflict (booking_id, automation_kind) do nothing;
  select id into a from public.booking_work_actions where booking_id = b.id and automation_kind = 'booking_confirmation';
  perform public.issue_4640_create_work_card(a);
end;
$fn$;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '47430000-0000-4000-c000-000000000001', 'seth.d4743@test.local'),
  ('tao',  '47430000-0000-4000-c000-000000000002', 'tao.d4743@test.local'),
  ('kemi', '47430000-0000-4000-c000-000000000003', 'kemi.d4743@test.local'),
  ('web',  '47430000-0000-4000-c000-000000000004', 'web.d4743@test.local'),
  ('gone', '47430000-0000-4000-c000-000000000005', 'gone.d4743@test.local'),
  ('out',  '47430000-0000-4000-c000-000000000006', 'outsider.d4743@test.local'),
  -- The real default watcher, as a teammate, so the watcher fallback runs.
  ('sethd', '47430000-0000-4000-c000-000000000007', 'seth@usemingla.com');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.d4743@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who in ('tao', 'kemi', 'sethd')
  on conflict do nothing;
insert into public.admin_team_members (email, role, status, accepted_at) values ('web.d4743@test.local', 'website', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('gone.d4743@test.local', 'growth', 'revoked', now());

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_ids (k text primary key, id uuid not null) on commit drop;
create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text;
begin
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  begin
    set local role authenticated;
    perform set_config('request.jwt.claim.sub', v_id::text, true);
    perform set_config('request.jwt.claim.email', v_email, true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.role', '', true);
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.next_request() returns void
language sql as $fn$
  update public.team_agent_calls set xact_id = '3'::xid8, started_at = started_at - interval '5 minutes' where xact_id <> '3'::xid8
$fn$;
create function pg_temp.person(p_who text, p_sql text) returns text
language plpgsql as $fn$
begin
  perform pg_temp.next_request();
  return pg_temp.as_(p_who, p_sql);
end;
$fn$;
create function pg_temp.agent(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text;
begin
  perform pg_temp.next_request();
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  insert into public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at)
  values (gen_random_uuid(), v_email, v_id, 'claude', 'list_calendar', pg_current_xact_id(), clock_timestamp());
  return pg_temp.as_(p_who, p_sql);
end;
$fn$;
create function pg_temp.anon(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    set local role anon;
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.svc(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    set local role service_role;
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.gw(p_key text, p_tool text, p_args jsonb) returns text
language plpgsql as $fn$
declare v_out text;
begin
  perform pg_temp.next_request();
  begin
    set local role service_role;
    execute format('select public.ops_agent_call(%L, %L, %L::jsonb, %L)::text',
      encode(sha256(convert_to(p_key, 'UTF8')), 'hex'), p_tool, p_args, 'd4743-test/1.0') into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 600), '<null>'), coalesce(p_want, '<null>')));
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_pattern text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false),
          format('got %s, want like %s', coalesce(left(p_got, 600), '<null>'), p_pattern));
$fn$;
create function pg_temp.keep(p_k text, p_id uuid) returns uuid
language sql as $fn$ insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id $fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
-- A Host demo booking at a New York wall-clock time.
create function pg_temp.booking(p_k text, p_local timestamp, p_status text default 'booked', p_key text default 'host-demo',
                                p_name text default null) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.book_call_leads (id, booking_key, audience, name, email, venue, icp, call_at, created_at,
                                      social_platform, social_url, booker_time_zone, scheduler_key, status)
  -- Audience stays host (its field rules); only the scheduler key varies.
  values (v_id, 'slot:d4743-' || p_k, 'host',
          coalesce(p_name, 'Guest ' || p_k), p_k || '@private-mail.ng', 'Venue ' || p_k, 'restaurants',
          p_local at time zone 'America/New_York', now(), 'instagram', 'https://instagram.com/' || p_k, 'Africa/Lagos', p_key, p_status);
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.hold(p_at timestamptz, p_id uuid, p_key text default 'host-demo') returns jsonb
language plpgsql as $fn$
begin
  return pg_temp.svc(format('select public.booking_cap_hold(%L, %L::timestamptz, %L::uuid)::text', p_key, p_at, p_id))::jsonb;
end;
$fn$;
create function pg_temp.owners(p_card uuid) returns text
language sql as $fn$ select coalesce(string_agg(email, ',' order by email), '') from public.ops_work_people where card_id = p_card and role = 'owner' $fn$;
create function pg_temp.watchers(p_card uuid) returns text
language sql as $fn$ select coalesce(string_agg(email, ',' order by email), '') from public.ops_work_people where card_id = p_card and role = 'watcher' $fn$;
create function pg_temp.stamp(p_booking uuid) returns timestamptz
language sql as $fn$ select assigned_at from public.book_call_leads where id = p_booking $fn$;
create function pg_temp.card_of(p_booking uuid, p_kind text) returns uuid
language sql as $fn$ select card_id from public.booking_work_actions where booking_id = p_booking and automation_kind = p_kind $fn$;

-- No other bookings or holds on the test days.
delete from public.booking_day_holds;

-- ───────────────────────────── CAPCHECK ─────────────────────────────
do $t$
declare v_ok text; v_cap jsonb; v_try record;
begin
  perform pg_temp.chk('CAPCHECK', 'host-demo carries a 240-minute daily cap',
    (select availability->>'daily_cap_minutes' from public.booking_scheduler_profiles where key = 'host-demo'), '240');
  perform pg_temp.chk('CAPCHECK', 'creator-call and local-call carry no cap',
    (select string_agg((availability ? 'daily_cap_minutes')::text, ',' order by key) from public.booking_scheduler_profiles
      where key in ('creator-call', 'local-call')), 'false,false');
  for v_try in select * from (values
      ('240', 'ok'), ('1440', 'ok'), ('20', 'ok'), ('10', '23514'),
      ('9', '23514'), ('0', '23514'), ('-10', '23514'), ('1441', '23514'), ('240.5', '23514'),
      ('"240"', '23514'), ('null', '23514'), ('{}', '23514'), ('19', '23514')) t(val, want) loop
    begin
      update public.booking_scheduler_profiles
         set availability = availability || jsonb_build_object('daily_cap_minutes', v_try.val::jsonb)
       where key = 'creator-call';
      v_ok := 'ok';
    exception when others then v_ok := sqlstate;
    end;
    perform pg_temp.chk('CAPCHECK', 'daily_cap_minutes ' || v_try.val || ' on a 20-minute call (10 and 19 are below one call)', v_ok, v_try.want);
    update public.booking_scheduler_profiles set availability = availability - 'daily_cap_minutes' where key = 'creator-call';
  end loop;
end;
$t$;

-- ───────────────────────────── HOLD ─────────────────────────────
do $t$
declare j jsonb; v_h1 uuid := gen_random_uuid(); v_h2 uuid := gen_random_uuid(); v_n integer; i integer;
        v_day timestamp := '2031-03-04 09:00';   -- a Tuesday, New York time
begin
  -- Eleven 20-minute calls (220 minutes) on the day, plus calls that must not count.
  for i in 1..11 loop
    perform pg_temp.booking('cap' || i, v_day + make_interval(mins => 20 * i));
  end loop;
  perform pg_temp.booking('cap_cancel', v_day + interval '6 hours', 'cancelled');
  perform pg_temp.booking('cap_declined', v_day + interval '7 hours', 'declined');
  perform pg_temp.booking('cap_creator', v_day + interval '8 hours', 'booked', 'creator-call');
  -- 23:50 New York on the day before is that day, not the next (04:50Z on 4 March).
  perform pg_temp.booking('cap_eve', '2031-03-03 23:50');

  perform pg_temp.chk('HOLD', 'each booking is stamped with its profile''s call length',
    (select string_agg(distinct duration_minutes::text, ',') from public.book_call_leads where booking_key like 'slot:d4743-cap%'), '20');

  j := pg_temp.hold('2031-03-04 15:00'::timestamp at time zone 'America/New_York', v_h1);
  perform pg_temp.chk('HOLD', 'at 220 of 240 minutes the hold is granted',
    (j->>'ok') || '/' || (j->>'booked_minutes') || '/' || (j->>'day'), 'true/240/2031-03-04');
  perform pg_temp.chk('HOLD', 'the hold is written', (select count(*)::text from public.booking_day_holds where id = v_h1), '1');
  j := pg_temp.hold('2031-03-04 16:00'::timestamp at time zone 'America/New_York', v_h2);
  perform pg_temp.chk('HOLD', 'at 240 of 240 minutes the next call is refused, nothing held',
    (j->>'ok') || '/' || (j->>'reason') || '/' || (j->>'booked_minutes') || '/' || (j->>'cap_minutes')
      || '/' || (select count(*)::text from public.booking_day_holds where id = v_h2),
    'false/daily_cap_reached/240/240/0');
  j := pg_temp.hold('2031-03-04 15:00'::timestamp at time zone 'America/New_York', v_h1);
  perform pg_temp.chk('HOLD', 'the same hold id again is answered ok and not counted twice',
    (j->>'ok') || '/' || (j->>'repeat') || '/' || (select count(*)::text from public.booking_day_holds where id = v_h1), 'true/true/1');

  -- 23:50 the evening before counts on 3 March (one call): 4 March 00:00 is still full.
  j := pg_temp.hold('2031-03-04 00:10'::timestamp at time zone 'America/New_York', gen_random_uuid());
  perform pg_temp.chk('HOLD', '00:10 New York is the same full day', j->>'ok', 'false');
  j := pg_temp.hold('2031-03-03 23:30'::timestamp at time zone 'America/New_York', gen_random_uuid());
  perform pg_temp.chk('HOLD', '23:30 New York the day before counts only that day''s 20 minutes (04:30Z is 3 March there)',
    (j->>'ok') || '/' || (j->>'booked_minutes') || '/' || (j->>'day'), 'true/40/2031-03-03');

  -- Releasing frees the day.
  perform pg_temp.chk('HOLD', 'release drops its own hold', pg_temp.svc(format('select public.booking_cap_release(%L::uuid)::text', v_h1)), 'true');
  perform pg_temp.chk('HOLD', 'release of an unknown hold is false', pg_temp.svc(format('select public.booking_cap_release(%L::uuid)::text', gen_random_uuid())), 'false');
  j := pg_temp.hold('2031-03-04 16:00'::timestamp at time zone 'America/New_York', v_h2);
  perform pg_temp.chk('HOLD', 'after the release the 240th minute is free again', j->>'ok', 'true');

  -- A cancelled call frees its minutes; a moved one keeps counting on its new day.
  update public.book_call_leads set status = 'cancelled' where id = pg_temp.id('cap1');
  j := pg_temp.hold('2031-03-04 17:00'::timestamp at time zone 'America/New_York', gen_random_uuid());
  perform pg_temp.chk('HOLD', 'a cancelled call frees its 20 minutes', j->>'ok', 'true');
  update public.book_call_leads set status = 'moved', call_at = '2031-03-05 10:00'::timestamp at time zone 'America/New_York' where id = pg_temp.id('cap2');
  j := pg_temp.hold('2031-03-05 11:00'::timestamp at time zone 'America/New_York', gen_random_uuid());
  perform pg_temp.chk('HOLD', 'a moved call counts on its new day', j->>'booked_minutes', '40');

  -- Each booking counts at its own length, even after the profile's length changes.
  update public.booking_scheduler_profiles set duration_minutes = 30 where key = 'host-demo';
  j := pg_temp.hold('2031-03-05 12:00'::timestamp at time zone 'America/New_York', gen_random_uuid());
  -- The day holds cap2 (20, booked at 20) and the 11:00 hold (20); the new
  -- call adds 30. Recounting cap2 at 30 would give 80.
  perform pg_temp.chk('HOLD', 'old bookings keep their 20 minutes when the call length becomes 30',
    j->>'booked_minutes', '70');
  update public.booking_scheduler_profiles set duration_minutes = 20 where key = 'host-demo';

  -- Hold lifetime: 10 minutes; anything over an hour is purged by the next hold.
  delete from public.booking_day_holds;
  insert into public.booking_day_holds (id, scheduler_key, day, minutes, created_at) values
    (gen_random_uuid(), 'host-demo', '2031-03-10', 20, now() - interval '9 minutes 50 seconds'),
    (gen_random_uuid(), 'host-demo', '2031-03-10', 20, now() - interval '10 minutes'),
    (gen_random_uuid(), 'host-demo', '2031-03-11', 20, now() - interval '30 minutes'),
    (gen_random_uuid(), 'host-demo', '2031-03-11', 20, now() - interval '61 minutes');
  j := pg_temp.hold('2031-03-10 12:00'::timestamp at time zone 'America/New_York', gen_random_uuid());
  perform pg_temp.chk('HOLD', 'a hold under 10 minutes old counts, one 10 minutes old does not', j->>'booked_minutes', '40');
  perform pg_temp.chk('HOLD', 'a hold over an hour old is purged, a 30-minute one stays',
    (select count(*)::text from public.booking_day_holds where day = '2031-03-11'), '1');

  -- DST: 9 March 2031 23:50 EDT is 03:50Z on 10 March, and counts on 9 March.
  perform pg_temp.booking('cap_dst', '2031-03-09 23:50');
  j := pg_temp.hold('2031-03-09 10:00'::timestamp at time zone 'America/New_York', gen_random_uuid());
  perform pg_temp.chk('HOLD', 'after the DST change the late call counts on its New York day', j->>'booked_minutes', '40');

  -- No cap: nothing held.
  j := pg_temp.hold(now(), gen_random_uuid(), 'creator-call');
  perform pg_temp.chk('HOLD', 'a profile without a cap answers ok, not capped, nothing held',
    (j->>'ok') || '/' || (j->>'capped'), 'true/false');
  perform pg_temp.lk('HOLD', 'an unknown scheduler is refused', pg_temp.svc($q$select public.booking_cap_hold('nope', now(), gen_random_uuid())::text$q$), 'ERR:22023:unknown_scheduler%');
  -- The lock: one per scheduler day, taken inside the hold.
  perform public.booking_cap_hold('host-demo', '2031-03-12 12:00'::timestamp at time zone 'America/New_York', gen_random_uuid());
  perform pg_temp.chk('HOLD', 'the hold takes a transaction advisory lock',
    (select (count(*) > 0)::text from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()), 'true');
end;
$t$;

-- ───────────────────────────── DAYMIN ─────────────────────────────
do $t$
declare j jsonb;
begin
  set local datestyle = 'SQL, DMY';
  j := pg_temp.svc($q$select public.booking_day_minutes('host-demo', '2031-03-04 14:00Z', '2031-03-06 05:00Z')::text$q$)::jsonb;
  perform pg_temp.chk('DAYMIN', 'whole scheduler days with ISO keys, even from mid-day and under DateStyle SQL',
    (select string_agg(key || '=' || value, ',' order by key) from jsonb_each_text(j) where key between '2031-03-03' and '2031-03-06'),
    -- 4 March: eleven calls less cap1 (cancelled) and cap2 (moved to 5 March); holds were cleared above.
    '2031-03-03=20,2031-03-04=180,2031-03-05=20');
  perform pg_temp.lk('DAYMIN', 'a range over 93 days is refused',
    pg_temp.svc($q$select public.booking_day_minutes('host-demo', '2031-01-01Z', '2031-06-01Z')::text$q$), 'ERR:22023:invalid_range%');
  j := pg_temp.svc($q$select public.booking_day_minutes('host-demo', '2032-01-01Z', '2032-01-03Z')::text$q$)::jsonb;
  perform pg_temp.chk('DAYMIN', 'empty days are absent', j::text, '{}');
  set local datestyle = 'ISO, MDY';
  -- The slot list counts live holds, at their own minutes, and not old ones.
  insert into public.booking_day_holds (id, scheduler_key, day, minutes, created_at) values
    (gen_random_uuid(), 'host-demo', '2032-02-03', 20, now()),
    (gen_random_uuid(), 'host-demo', '2032-02-03', 30, now() - interval '11 minutes'),
    (gen_random_uuid(), 'host-demo', '2032-02-04', 20, now() - interval '10 minutes 1 second');
  j := pg_temp.svc($q$select public.booking_day_minutes('host-demo', '2032-02-03 12:00Z', '2032-02-04 12:00Z')::text$q$)::jsonb;
  perform pg_temp.chk('DAYMIN', 'a live hold counts on its day; holds over 10 minutes old do not', j::text, '{"2032-02-03": 20}');
  delete from public.booking_day_holds where day in ('2032-02-03', '2032-02-04');
end;
$t$;

-- ───────────────────────────── ATOMIC ─────────────────────────────
create function pg_temp.held_booking(p_k text, p_local timestamp, p_hold uuid) returns void
language sql as $fn$
  insert into public.book_call_leads (booking_key, audience, name, email, venue, icp, call_at, social_platform, social_url,
                                      booker_time_zone, scheduler_key, status, cap_hold_id)
  values ('slot:d4743-' || p_k, 'host', 'Guest ' || p_k, p_k || '@private-mail.ng', 'Venue ' || p_k, 'restaurants',
          p_local at time zone 'America/New_York', 'instagram', 'https://instagram.com/' || p_k, 'Africa/Lagos', 'host-demo', 'booked', p_hold)
  on conflict (booking_key) do nothing
$fn$;
do $t$
declare j jsonb; v_h uuid := gen_random_uuid(); v_h2 uuid := gen_random_uuid(); v_h3 uuid := gen_random_uuid();
        v_day timestamp := '2031-04-08 10:00';
begin
  delete from public.booking_day_holds;
  j := pg_temp.hold(v_day at time zone 'America/New_York', v_h);
  perform pg_temp.chk('ATOMIC', 'in flight: the hold counts the call', j->>'booked_minutes', '20');
  perform pg_temp.held_booking('atom1', v_day, v_h);
  perform pg_temp.chk('ATOMIC', 'the booking row that carries the hold id deletes that hold in the same insert',
    (select count(*)::text from public.booking_day_holds where id = v_h), '0');
  j := pg_temp.svc($q$select public.booking_day_minutes('host-demo', '2031-04-08 12:00Z', '2031-04-08 20:00Z')::text$q$)::jsonb;
  perform pg_temp.chk('ATOMIC', 'the day counts the booking once (20, not 40)', j->>'2031-04-08', '20');
  -- The website repeats a booking: the upsert is an ignored duplicate, and its hold still goes.
  j := pg_temp.hold((v_day + interval '1 hour') at time zone 'America/New_York', v_h2);
  perform pg_temp.held_booking('atom1', v_day, v_h2);
  perform pg_temp.chk('ATOMIC', 'an ignored duplicate insert drops its hold; the first row still counts once',
    (select count(*)::text from public.booking_day_holds where id = v_h2) || '/'
      || (pg_temp.svc($q$select public.booking_day_minutes('host-demo', '2031-04-08 12:00Z', '2031-04-08 20:00Z')::text$q$)::jsonb->>'2031-04-08'),
    '0/20');
  -- Another booking's hold is not touched; a row with no hold id touches none.
  j := pg_temp.hold((v_day + interval '2 hours') at time zone 'America/New_York', v_h3);
  perform pg_temp.booking('atom2', v_day + interval '3 hours');
  perform pg_temp.chk('ATOMIC', 'a booking without a hold id leaves other holds alone',
    (select count(*)::text from public.booking_day_holds where id = v_h3), '1');
  perform pg_temp.chk('ATOMIC', 'cap_hold_id is stored on the booking',
    (select cap_hold_id::text from public.book_call_leads where booking_key = 'slot:d4743-atom1'), v_h::text);
  delete from public.booking_day_holds;
end;
$t$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
declare v_fn text;
begin
  foreach v_fn in array array['public.booking_cap_hold(text,timestamptz,uuid)', 'public.booking_cap_release(uuid)',
      'public.booking_day_minutes(text,timestamptz,timestamptz)', 'public.issue_4743_booking_cards_follow(uuid,text,text)',
      'public.issue_4743_day_minutes(text,text,smallint,date)', 'public.issue_4743_actor()', 'public.issue_4743_can_take_calls(text)',
      'public.issue_4743_assign(public.book_call_leads,text,text,text)', 'public.issue_4743_demo_done_means(text,text)'] loop
    perform pg_temp.chk('GRANTS', v_fn || ': service role only',
      has_function_privilege('anon', v_fn, 'EXECUTE')::text || '/' || has_function_privilege('authenticated', v_fn, 'EXECUTE')::text
        || '/' || has_function_privilege('service_role', v_fn, 'EXECUTE')::text, 'false/false/true');
  end loop;
  foreach v_fn in array array['public.admin_demo_pick_up(uuid)', 'public.admin_demo_hand_to(uuid,text,timestamptz)',
      'public.admin_calendar_calls(timestamptz,timestamptz,boolean)'] loop
    perform pg_temp.chk('GRANTS', v_fn || ': signed in only, never anon or PUBLIC',
      has_function_privilege('anon', v_fn, 'EXECUTE')::text || '/' || has_function_privilege('authenticated', v_fn, 'EXECUTE')::text
        || '/' || (select coalesce(bool_or(a.grantee = 0), false)::text from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = v_fn::regprocedure),
      'false/true/false');
  end loop;
  perform pg_temp.chk('GRANTS', 'every new security definer function pins its search_path',
    (select coalesce(string_agg(p.proname, ','), 'none') from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef
        and (p.proname like 'issue_4743%' or p.proname in ('booking_cap_hold', 'booking_cap_release', 'booking_day_minutes', 'admin_demo_pick_up', 'admin_demo_hand_to'))
        and not coalesce(array_to_string(p.proconfig, ',') like '%search_path%', false)), 'none');
  perform pg_temp.chk('GRANTS', 'booking_day_holds: RLS on, no anon or signed-in access',
    (select relrowsecurity::text from pg_class where oid = 'public.booking_day_holds'::regclass) || '/'
      || has_table_privilege('anon', 'public.booking_day_holds', 'SELECT')::text || '/'
      || has_table_privilege('authenticated', 'public.booking_day_holds', 'INSERT')::text, 'true/false/false');
  perform pg_temp.lk('GRANTS', 'a signed-in person cannot write assigned_to directly',
    pg_temp.as_('tao', format($q$update public.book_call_leads set assigned_to = 'tao.d4743@test.local' where id = %L returning 'x'$q$, pg_temp.id('cap3'))),
    'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── PICKUP and CARDS ─────────────────────────────
do $t$
declare v text; j jsonb; v_b uuid; v_c uuid; v_h uuid; v_audit integer; v_rev integer; v_tao text := 'tao.d4743@test.local';
        v_kemi text := 'kemi.d4743@test.local'; v_seth text := 'seth.d4743@test.local';
begin
  v_b := pg_temp.booking('pick', now()::timestamp + interval '3 days', 'booked', 'host-demo', 'Ada Pick');
  perform public.booking_lifecycle_start('slot:d4743-pick');
  perform pg_temp.legacy_actions('slot:d4743-pick');   -- #4847: a card made before the change
  v_c := pg_temp.card_of(v_b, 'booking_confirmation');
  perform pg_temp.chk('CARDS', 'unassigned: Kunle owns and Seth watches the new card',
    pg_temp.owners(v_c) || '|' || pg_temp.watchers(v_c), 'kunle@usemingla.com|seth@usemingla.com');
  perform pg_temp.chk('CARDS', 'unassigned: Done means says it needs someone',
    (select done_means from public.ops_work_cards where id = v_c),
    'Needs someone to take the call (Pick up in Admin, Calendar). Kunle has confirmed the booking and availability with the Host.');
  -- Someone adds a watcher by hand; it must survive the pick-up.
  perform public.ops_people_set(v_c, array['kunle@usemingla.com'], array['seth@usemingla.com', v_kemi], 'system@usemingla.com', null);

  -- Who may not pick up.
  perform pg_temp.lk('PICKUP', 'an outsider is refused', pg_temp.person('out', format('select public.admin_demo_pick_up(%L)::text', v_b)), 'ERR:42501:not_authorized%');
  perform pg_temp.lk('PICKUP', 'a website-only teammate is refused', pg_temp.person('web', format('select public.admin_demo_pick_up(%L)::text', v_b)), 'ERR:42501:not_authorized%');
  perform pg_temp.lk('PICKUP', 'a revoked teammate is refused', pg_temp.person('gone', format('select public.admin_demo_pick_up(%L)::text', v_b)), 'ERR:42501:%');
  perform pg_temp.lk('PICKUP', 'an agent request is refused: a person picks up', pg_temp.agent('tao', format('select public.admin_demo_pick_up(%L)::text', v_b)), 'ERR:42501:needs_a_person%');
  perform pg_temp.lk('PICKUP', 'anon cannot call it', pg_temp.anon(format('select public.admin_demo_pick_up(%L)::text', v_b)), 'ERR:42501:%');
  perform pg_temp.lk('PICKUP', 'an unknown call is not found', pg_temp.person('tao', format('select public.admin_demo_pick_up(%L)::text', gen_random_uuid())), 'ERR:P0002:not_found%');
  perform pg_temp.chk('PICKUP', 'nothing changed yet', (select coalesce(assigned_to, 'none') from public.book_call_leads where id = v_b), 'none');

  -- Tao picks it up.
  select count(*) into v_audit from public.admin_audit_log where action = 'demo.assign';
  v := pg_temp.person('tao', format('select public.admin_demo_pick_up(%L)::text', v_b));
  if v like 'ERR:%' then raise exception 'pick-up failed: %', v; end if;
  j := v::jsonb;
  perform pg_temp.chk('PICKUP', 'Tao picks up a call no one has',
    (j->>'ok') || '/' || (j->>'assigned_name') || '/' || (j->>'assigned_to_me') || '/' || (j->>'cards'),
    'true/' || public.ops_name(v_tao) || '/true/1');
  perform pg_temp.chk('PICKUP', 'the booking names Tao, when and by whom',
    (select assigned_to || '|' || assigned_by || '|' || (assigned_at is not null)::text from public.book_call_leads where id = v_b),
    v_tao || '|' || v_tao || '|true');
  perform pg_temp.chk('PICKUP', 'the answer never carries an email', (position('@' in v) > 0)::text, 'false');
  perform pg_temp.chk('PICKUP', 'one audit row, demo.assign on the booking',
    (select count(*)::text || '/' || max(target_type) || '/' || max(target_id) || '/' || max(metadata->>'how') || '/' || coalesce(max(metadata->>'from'), 'null') || '/' || max(metadata->>'to')
       from public.admin_audit_log where action = 'demo.assign' and target_id = v_b::text),
    '1/book_call_lead/' || v_b || '/pick_up/null/' || v_tao);
  perform pg_temp.chk('CARDS', 'the card follows: Tao owns, Kunle is off, Seth and the hand-added Kemi still watch',
    pg_temp.owners(v_c) || '|' || pg_temp.watchers(v_c), v_tao || '|' || v_kemi || ',seth@usemingla.com');
  perform pg_temp.chk('CARDS', 'Done means names who takes the call',
    (select done_means from public.ops_work_cards where id = v_c),
    public.ops_name(v_tao) || ' takes this call and has confirmed the booking and availability with the Host.');
  perform pg_temp.chk('CARDS', 'the change is one people event on the card',
    (select count(*)::text from public.ops_work_events where card_id = v_c and action = 'people'), '1');
  perform pg_temp.chk('CARDS', 'the pick-up does not touch the reminders',
    (select count(*)::text from public.booking_reminder_jobs where booking_id = v_b and updated_at > created_at), '0');

  -- Again: a no-op.
  select revision into v_rev from public.ops_work_cards where id = v_c;
  j := pg_temp.person('tao', format('select public.admin_demo_pick_up(%L)::text', v_b))::jsonb;
  perform pg_temp.chk('PICKUP', 'picking up your own call again changes nothing',
    (j->>'already_yours') || '/' || (select count(*)::text from public.admin_audit_log where action = 'demo.assign' and target_id = v_b::text)
      || '/' || ((select revision from public.ops_work_cards where id = v_c) = v_rev)::text, 'true/1/true');
  -- Someone else's call.
  v := pg_temp.person('kemi', format('select public.admin_demo_pick_up(%L)::text', v_b));
  perform pg_temp.chk('PICKUP', 'Kemi cannot take Tao''s call: PT409 taken, with his name and no email',
    v, 'ERR:PT409:taken: ' || public.ops_name(v_tao) || ' is taking this call.');
  perform pg_temp.chk('PICKUP', 'the taken message carries no email', (position('@' in v) > 0)::text, 'false');

  -- The one-hour card made later follows the assignee.
  select id into v_h from public.booking_work_actions where booking_id = v_b and automation_kind = 'one_hour_confirmation';
  update public.booking_work_actions set due_at = now() - interval '1 minute' where id = v_h;
  perform public.booking_work_claim(30);
  perform public.booking_work_finish(v_h);
  perform pg_temp.chk('CARDS', 'the one-hour card made after the pick-up is Tao''s, Seth watching',
    pg_temp.owners(pg_temp.card_of(v_b, 'one_hour_confirmation')) || '|' || pg_temp.watchers(pg_temp.card_of(v_b, 'one_hour_confirmation')),
    v_tao || '|seth@usemingla.com');
  perform pg_temp.chk('CARDS', 'its Done means names Tao',
    (select done_means from public.ops_work_cards where id = pg_temp.card_of(v_b, 'one_hour_confirmation')),
    public.ops_name(v_tao) || ' takes this call and has reconfirmed the Host is available for it.');

  -- A move keeps the assignee and the owner.
  update public.book_call_leads set status = 'moved', call_at = call_at + interval '1 day' where id = v_b;
  perform pg_temp.chk('CARDS', 'a move keeps the assignee and the card owner',
    (select assigned_to from public.book_call_leads where id = v_b) || '|' || pg_temp.owners(v_c), v_tao || '|' || v_tao);

  -- ───── HANDTO ─────
  perform pg_temp.lk('HANDTO', 'a stale assigned_at is PT409 changed_since',
    pg_temp.person('seth', format('select public.admin_demo_hand_to(%L, %L, %L::timestamptz)::text', v_b, v_kemi, now() - interval '1 day')),
    'ERR:PT409:changed_since:%');
  perform pg_temp.lk('HANDTO', 'an unknown person is not a teammate',
    pg_temp.person('seth', format('select public.admin_demo_hand_to(%L, %L, %L::timestamptz)::text', v_b, 'nobody@test.local', pg_temp.stamp(v_b))),
    'ERR:22023:not_a_teammate%');
  perform pg_temp.lk('HANDTO', 'a revoked teammate is not a teammate',
    pg_temp.person('seth', format('select public.admin_demo_hand_to(%L, %L, %L::timestamptz)::text', v_b, 'gone.d4743@test.local', pg_temp.stamp(v_b))),
    'ERR:22023:not_a_teammate%');
  perform pg_temp.lk('HANDTO', 'a website-only teammate cannot be handed calls they cannot see',
    pg_temp.person('seth', format('select public.admin_demo_hand_to(%L, %L, %L::timestamptz)::text', v_b, 'web.d4743@test.local', pg_temp.stamp(v_b))),
    'ERR:22023:cannot_see_calls%');
  perform pg_temp.lk('HANDTO', 'an agent request is refused',
    pg_temp.agent('seth', format('select public.admin_demo_hand_to(%L, %L, %L::timestamptz)::text', v_b, v_kemi, pg_temp.stamp(v_b))),
    'ERR:42501:needs_a_person%');
  v := pg_temp.person('seth', format('select public.admin_demo_hand_to(%L, %L, %L::timestamptz)::text', v_b, ' KEMI.d4743@TEST.local ', pg_temp.stamp(v_b)));
  perform pg_temp.chk('HANDTO', 'Seth hands it to Kemi (email tidied): Kemi takes it',
    (v::jsonb->>'assigned_name') || '/' || (select assigned_to || '/' || assigned_by from public.book_call_leads where id = v_b),
    public.ops_name(v_kemi) || '/' || v_kemi || '/' || v_seth);
  perform pg_temp.chk('CARDS', 'both open cards follow: Kemi owns, Tao is off, Kemi no longer watches',
    pg_temp.owners(v_c) || '|' || pg_temp.watchers(v_c) || '|' || pg_temp.owners(pg_temp.card_of(v_b, 'one_hour_confirmation')),
    v_kemi || '|seth@usemingla.com|' || v_kemi);
  perform pg_temp.chk('HANDTO', 'one more audit row, hand_to from Tao to Kemi',
    (select metadata->>'how' || '/' || (metadata->>'from') || '/' || (metadata->>'to') from public.admin_audit_log
      where action = 'demo.assign' and target_id = v_b::text order by created_at desc limit 1), 'hand_to/' || v_tao || '/' || v_kemi);
  -- Back to no one.
  v := pg_temp.person('kemi', format('select public.admin_demo_hand_to(%L, null, %L::timestamptz)::text', v_b, pg_temp.stamp(v_b)));
  perform pg_temp.chk('HANDTO', 'Kemi lets it go: no one has it',
    ((v::jsonb->>'assigned_name') is null and (select assigned_to is null from public.book_call_leads where id = v_b))::text, 'true');
  perform pg_temp.chk('CARDS', 'let go: Kunle owns again, Seth watches, Done means needs someone',
    pg_temp.owners(v_c) || '|' || pg_temp.watchers(v_c) || '|' || (select (done_means like 'Needs someone%')::text from public.ops_work_cards where id = v_c),
    'kunle@usemingla.com|seth@usemingla.com|true');
  -- The default watcher (seth@usemingla.com) takes it: the watcher falls back to Kunle.
  v := pg_temp.person('sethd', format('select public.admin_demo_pick_up(%L)::text', v_b));
  perform pg_temp.chk('CARDS', 'when the default watcher takes the call, Kunle watches instead',
    pg_temp.owners(v_c) || '|' || pg_temp.watchers(v_c), 'seth@usemingla.com|kunle@usemingla.com');
  -- A null stamp on an assigned call is stale, not a match.
  perform pg_temp.lk('HANDTO', 'a null expected stamp on an assigned call is PT409 changed_since',
    pg_temp.person('kemi', format('select public.admin_demo_hand_to(%L, %L, null)::text', v_b, v_kemi)), 'ERR:PT409:changed_since:%');
  -- Every card still keeps the card-people rule (1-10 owners, 1-10 watchers, nobody both).
  begin
    set constraints all immediate;
    perform pg_temp.chk('CARDS', 'the card-people rule holds after every change', 'ok', 'ok');
  exception when others then
    perform pg_temp.chk('CARDS', 'the card-people rule holds after every change', sqlerrm, 'ok');
  end;
  set constraints all deferred;
  -- A cancel closes the cards and keeps the assignee.
  update public.book_call_leads set status = 'cancelled' where id = v_b;
  perform pg_temp.chk('CARDS', 'a cancel closes both cards and keeps the assignee',
    (select string_agg(status, ',' order by id) from public.ops_work_cards where id in (v_c, pg_temp.card_of(v_b, 'one_hour_confirmation')))
      || '|' || (select assigned_to from public.book_call_leads where id = v_b), 'done,done|seth@usemingla.com');
  perform pg_temp.lk('PICKUP', 'a cancelled call cannot be picked up', pg_temp.person('tao', format('select public.admin_demo_pick_up(%L)::text', v_b)), 'ERR:22023:not_active%');
  perform pg_temp.lk('HANDTO', 'a cancelled call cannot be handed on',
    pg_temp.person('seth', format('select public.admin_demo_hand_to(%L, %L, %L::timestamptz)::text', v_b, v_tao, pg_temp.stamp(v_b))),
    'ERR:22023:not_active%');

  -- A booking with no cards yet can still be picked up; from never-assigned, a null expected works.
  v_b := pg_temp.booking('nocard', now()::timestamp + interval '4 days', 'booked', 'host-demo', 'No Card');
  v := pg_temp.person('seth', format('select public.admin_demo_hand_to(%L, %L, null)::text', v_b, v_tao));
  perform pg_temp.chk('HANDTO', 'a never-assigned call is handed on with a null expected stamp, no cards to follow',
    (v::jsonb->>'cards') || '/' || (select assigned_to from public.book_call_leads where id = v_b), '0/' || v_tao);
end;
$t$;

-- ───────────────────────────── DONE CARDS, BOTH OWNERS, STAMP ─────────────────────────────
do $t$
declare v text; j jsonb; v_b uuid; v_c uuid; v_h uuid; v_hc uuid; v_before text; v_stamp text;
        v_tao text := 'tao.d4743@test.local'; v_kemi text := 'kemi.d4743@test.local';
begin
  v_b := pg_temp.booking('done1', now()::timestamp + interval '5 days', 'booked', 'host-demo', 'Done Card');
  perform public.booking_lifecycle_start('slot:d4743-done1');
  perform pg_temp.legacy_actions('slot:d4743-done1');   -- #4847: a card made before the change
  v_c := pg_temp.card_of(v_b, 'booking_confirmation');
  select id into v_h from public.booking_work_actions where booking_id = v_b and automation_kind = 'one_hour_confirmation';
  update public.booking_work_actions set due_at = now() - interval '1 minute' where id = v_h;
  perform public.booking_work_claim(30);
  perform public.booking_work_finish(v_h);
  v_hc := pg_temp.card_of(v_b, 'one_hour_confirmation');
  -- Kunle confirmed the booking: the confirmation card is done.
  update public.ops_work_cards w set status = 'done',
         status_id = coalesce((select s.id from public.ops_work_statuses s where s.grp = 'done' and s.archived_at is null order by s.position limit 1), w.status_id),
         close_kind = 'system', close_reason = 'test', result = 'test', closed_at = now(), closed_by = 'system@usemingla.com', closed_via = 'system'
   where w.id = v_c;
  select pg_temp.owners(v_c) || '|' || pg_temp.watchers(v_c) || '|' || done_means || '|' || revision into v_before from public.ops_work_cards where id = v_c;
  j := pg_temp.person('tao', format('select public.admin_demo_pick_up(%L)::text', v_b))::jsonb;
  perform pg_temp.chk('CARDS', 'a done card is left alone: only the open card follows',
    (j->>'cards') || '/' || (select pg_temp.owners(v_c) || '|' || pg_temp.watchers(v_c) || '|' || done_means || '|' || revision from public.ops_work_cards where id = v_c),
    '1/' || v_before);
  perform pg_temp.chk('CARDS', 'the open one-hour card follows', pg_temp.owners(v_hc), v_tao);

  -- Kunle and Seth both added as owners by hand, Kemi watching.
  perform public.ops_people_set(v_hc, array['kunle@usemingla.com', 'seth@usemingla.com'], array[v_kemi], 'system@usemingla.com', null);

  -- STAMP: the assigned_at string as Admin reads it from admin_calendar_calls.
  v := pg_temp.person('seth', format('select public.admin_calendar_calls(%L::timestamptz, %L::timestamptz, true)::text', now(), now() + interval '7 days'));
  select r->>'assigned_at' into v_stamp from jsonb_array_elements((v::jsonb)->'rows') r where r->>'id' = v_b::text;
  perform pg_temp.chk('STAMP', 'the calendar row carries the stamp to the microsecond',
    (v_stamp::timestamptz = pg_temp.stamp(v_b))::text, 'true');
  perform pg_temp.lk('STAMP', 'an ambiguous name (two Seths) is not a teammate',
    pg_temp.person('seth', format('select public.admin_demo_hand_to(%L, %L, %L)::text', v_b, 'seth', v_stamp)), 'ERR:22023:not_a_teammate%');
  v := pg_temp.person('seth', format('select public.admin_demo_hand_to(%L, %L, %L)::text', v_b, 'Kemi', v_stamp));
  perform pg_temp.chk('STAMP', 'Hand to with that string and a display name: Kemi takes it',
    coalesce((select assigned_to from public.book_call_leads where id = v_b), v), v_kemi);
  perform pg_temp.chk('CARDS', 'Kunle and Seth both owned the card: Kemi owns with Seth, Kunle watches',
    pg_temp.owners(v_hc) || '|' || pg_temp.watchers(v_hc), v_kemi || ',seth@usemingla.com|kunle@usemingla.com');
  begin
    set constraints all immediate;
    perform pg_temp.chk('CARDS', 'the card-people rule holds with Kunle and Seth both owning', 'ok', 'ok');
  exception when others then
    perform pg_temp.chk('CARDS', 'the card-people rule holds with Kunle and Seth both owning', sqlerrm, 'ok');
  end;
  set constraints all deferred;
end;
$t$;

-- ───────────────────────────── REVIEW (PR #4771) ─────────────────────────────
-- Host demos only; people never trimmed; the system watcher kept; the day
-- read is VOLATILE; the assign step trusts the locked row, not its caller.
do $t$
declare v text; v_cr uuid; v_lo uuid; v_b uuid; r record; v_err text; v_row public.book_call_leads;
  v_tao text := 'tao.d4743@test.local'; v_kemi text := 'kemi.d4743@test.local';
  v_seth text := 'seth@usemingla.com'; v_kunle text := 'kunle@usemingla.com';
  v_ten text[] := array(select format('hand%s.d4743@test.local', g) from generate_series(1, 10) g);
begin
  insert into public.book_call_leads (booking_key, audience, name, email, city, creator_makes, call_at, social_platform, social_url,
                                      booker_time_zone, scheduler_key, status)
  values ('slot:d4743-rv_cr', 'creator', 'Creator Review', 'rv_cr@private-mail.ng', 'Lagos', 'video',
          now() + interval '3 days', 'instagram', 'https://instagram.com/rv_cr', 'Africa/Lagos', 'creator-call', 'booked')
  returning id into v_cr;
  insert into public.book_call_leads (booking_key, audience, name, email, city, first_place, call_at, social_platform, social_url,
                                      booker_time_zone, scheduler_key, status)
  values ('slot:d4743-rv_lo', 'local', 'Local Review', 'rv_lo@private-mail.ng', 'Lagos', 'Terra Kulture',
          now() + interval '3 days 1 hour', 'instagram', 'https://instagram.com/rv_lo', 'Africa/Lagos', 'local-call', 'booked')
  returning id into v_lo;
  perform pg_temp.lk('AUDIENCE', 'a Creator call cannot be picked up',
    pg_temp.person('tao', format('select public.admin_demo_pick_up(%L)::text', v_cr)), 'ERR:22023:not_a_demo%');
  perform pg_temp.lk('AUDIENCE', 'a Local call cannot be picked up',
    pg_temp.person('tao', format('select public.admin_demo_pick_up(%L)::text', v_lo)), 'ERR:22023:not_a_demo%');
  perform pg_temp.lk('AUDIENCE', 'a Creator call cannot be handed on',
    pg_temp.person('tao', format('select public.admin_demo_hand_to(%L, %L, null)::text', v_cr, v_kemi)), 'ERR:22023:not_a_demo%');
  perform pg_temp.lk('AUDIENCE', 'a Local call cannot be handed on',
    pg_temp.person('tao', format('select public.admin_demo_hand_to(%L, %L, null)::text', v_lo, v_kemi)), 'ERR:22023:not_a_demo%');
  perform pg_temp.chk('AUDIENCE', 'neither call has anyone taking it',
    (select count(*)::text from public.book_call_leads where id in (v_cr, v_lo) and assigned_to is not null), '0');

  -- Seth picks up a call Kunle held by default, with Kemi added by hand.
  select * into r from public.issue_4743_demo_people(array[v_kunle], array[v_seth, v_kemi], v_kunle, v_seth);
  perform pg_temp.chk('PEOPLE', 'Seth picks up: Seth owns, Kemi keeps watching, Kunle watches for Seth',
    array_to_string(r.owners, ',') || ' / ' || array_to_string(r.watchers, ','), v_seth || ' / ' || v_kemi || ',' || v_kunle);
  select * into r from public.issue_4743_demo_people(array[v_seth], array[v_kemi, v_kunle], v_seth, v_tao);
  perform pg_temp.chk('PEOPLE', 'Seth hands on to Tao: Seth watches again, the others are kept',
    array_to_string(r.owners, ',') || ' / ' || array_to_string(r.watchers, ','), v_tao || ' / ' || v_kemi || ',' || v_kunle || ',' || v_seth);
  select * into r from public.issue_4743_demo_people(array[v_tao], array[]::text[], v_tao, v_kemi);
  perform pg_temp.chk('PEOPLE', 'no one watching: Seth is added',
    array_to_string(r.owners, ',') || ' / ' || array_to_string(r.watchers, ','), v_kemi || ' / ' || v_seth);
  begin
    select * into r from public.issue_4743_demo_people(v_ten, array[v_seth], 'gone@x', v_tao);
    v_err := 'no error: ' || cardinality(r.owners);
  exception when others then v_err := sqlstate || ':' || sqlerrm;
  end;
  perform pg_temp.lk('PEOPLE', 'ten owners added by hand plus the new taker is refused, never trimmed', v_err, '22023:too_many_people:%');
  begin
    select * into r from public.issue_4743_demo_people(array[v_tao], v_ten, v_tao, v_kemi);
    v_err := 'no error: ' || cardinality(r.watchers);
  exception when others then v_err := sqlstate || ':' || sqlerrm;
  end;
  perform pg_temp.lk('PEOPLE', 'ten watchers added by hand plus Seth is refused, never trimmed', v_err, '22023:too_many_people:%');

  perform pg_temp.chk('VOLATILE', 'the day read and the day count are VOLATILE (they read clock_timestamp)',
    (select string_agg(p.proname || '=' || p.provolatile::text, ',' order by p.proname) from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname in ('booking_day_minutes', 'issue_4743_day_minutes', 'booking_cap_hold')),
    'booking_cap_hold=v,booking_day_minutes=v,issue_4743_day_minutes=v');

  -- The assign step reads the previous taker from the locked row: a stale
  -- copy that says Kemi still audits and hands over from Tao.
  v_b := pg_temp.booking('rv_stale', now()::timestamp + interval '3 days 2 hours', 'booked', 'host-demo', 'Stale Copy');
  v := pg_temp.person('tao', format('select public.admin_demo_pick_up(%L)::text', v_b));
  if v like 'ERR:%' then raise exception 'pick-up failed: %', v; end if;
  select * into v_row from public.book_call_leads k where k.id = v_b;
  v_row.assigned_to := v_kemi;
  perform public.issue_4743_assign(v_row, v_kemi, v_tao, 'hand_to');
  perform pg_temp.chk('ASSIGN', 'a stale caller copy does not change who it was taken from',
    (select metadata->>'from' from public.admin_audit_log where action = 'demo.assign' and target_id = v_b::text
       and metadata->>'how' = 'hand_to'), v_tao);
end;
$t$;

-- ───────────────────────────── CALENDAR and CONNECTOR ─────────────────────────────
do $t$
declare v text; j jsonb; v_key text; v_b uuid; v_mv uuid; v_tao text := 'tao.d4743@test.local';
begin
  v_b := pg_temp.booking('cal', now()::timestamp + interval '2 days', 'booked', 'host-demo', 'Cal Booker');
  perform pg_temp.person('tao', format('select public.admin_demo_pick_up(%L)::text', v_b));
  perform pg_temp.booking('cal_un', now()::timestamp + interval '2 days 1 hour', 'booked', 'host-demo', 'Unassigned Booker');
  perform pg_temp.booking('cal_off', now()::timestamp + interval '2 days 2 hours', 'cancelled', 'host-demo', 'Cancelled Booker');
  -- A demo moved in Google Calendar is still live: it names who takes it.
  v_mv := pg_temp.booking('cal_mv', now()::timestamp + interval '2 days 4 hours', 'moved', 'host-demo', 'Moved Booker');
  perform pg_temp.person('kemi', format('select public.admin_demo_pick_up(%L)::text', v_mv));
  perform pg_temp.booking('cal_mv_un', now()::timestamp + interval '2 days 5 hours', 'moved', 'host-demo', 'Moved Unassigned');
  perform pg_temp.booking('cal_dec', now()::timestamp + interval '2 days 6 hours', 'declined', 'host-demo', 'Declined Booker');
  insert into public.book_call_leads (booking_key, audience, name, email, city, creator_makes, call_at, social_platform, social_url,
                                      booker_time_zone, scheduler_key, status)
  values ('slot:d4743-cal_cr', 'creator', 'Creator Booker', 'cal_cr@private-mail.ng', 'Lagos', 'video',
          now() + interval '2 days 3 hours', 'instagram', 'https://instagram.com/cal_cr', 'Africa/Lagos', 'creator-call', 'booked');

  v := pg_temp.person('tao', format('select public.admin_calendar_calls(%L::timestamptz, %L::timestamptz, true)::text', now(), now() + interval '5 days'));
  j := v::jsonb;
  perform pg_temp.chk('CALENDAR', 'Tao sees his call as his, by name',
    (select (r->>'assigned_name') || '/' || (r->>'assigned_to_me') || '/' || ((r->>'assigned_at') is not null)::text
       from jsonb_array_elements(j->'rows') r where r->>'id' = v_b::text), public.ops_name(v_tao) || '/true/true');
  perform pg_temp.chk('CALENDAR', 'an unassigned call has no name and is not his',
    (select coalesce(r->>'assigned_name', 'null') || '/' || (r->>'assigned_to_me') from jsonb_array_elements(j->'rows') r where r->>'id' = pg_temp.id('cal_un')::text),
    'null/false');
  v := pg_temp.person('kemi', format('select public.admin_calendar_calls(%L::timestamptz, %L::timestamptz, true)::text', now(), now() + interval '5 days'));
  perform pg_temp.chk('CALENDAR', 'Kemi sees it is not hers',
    (select r->>'assigned_to_me' from jsonb_array_elements((v::jsonb)->'rows') r where r->>'id' = v_b::text), 'false');
  perform pg_temp.chk('CALENDAR', 'no teammate email in the calls', (position('d4743@test.local' in v) > 0)::text, 'false');

  v := pg_temp.person('tao', $q$select public.team_agent_key_create('claude')::text$q$);
  if v like 'ERR:%' then raise exception 'key not made: %', v; end if;
  v_key := (v::jsonb)->>'key';
  v := pg_temp.gw(v_key, 'list_calendar', jsonb_build_object('from', current_date::text, 'to', (current_date + 5)::text, 'layers', jsonb_build_array('calls')));
  if (v::jsonb)->>'ok' is distinct from 'true' then raise exception 'list_calendar: %', left(v, 400); end if;
  j := (v::jsonb)->'result'->'calls'->'demos';
  perform pg_temp.chk('CONNECTOR', 'a picked-up demo names who takes it',
    (select d->>'assigned' from jsonb_array_elements(j) d where d->>'id' = v_b::text), public.ops_name(v_tao));
  perform pg_temp.chk('CONNECTOR', 'an unassigned demo says Needs someone',
    (select d->>'assigned' from jsonb_array_elements(j) d where d->>'id' = pg_temp.id('cal_un')::text), 'Needs someone');
  perform pg_temp.chk('CONNECTOR', 'a cancelled demo carries no assigned (no one can pick it up)',
    (select coalesce(d->>'assigned', 'null') from jsonb_array_elements(j) d where d->>'id' = pg_temp.id('cal_off')::text), 'null');
  perform pg_temp.chk('CONNECTOR', 'a moved demo picked up by Kemi names her',
    (select d->>'assigned' from jsonb_array_elements(j) d where d->>'id' = v_mv::text), public.ops_name('kemi.d4743@test.local'));
  perform pg_temp.chk('CONNECTOR', 'a moved demo no one has says Needs someone',
    (select d->>'assigned' from jsonb_array_elements(j) d where d->>'id' = pg_temp.id('cal_mv_un')::text), 'Needs someone');
  perform pg_temp.chk('CONNECTOR', 'a declined demo carries no assigned',
    (select coalesce(d->>'assigned', 'null') from jsonb_array_elements(j) d where d->>'id' = pg_temp.id('cal_dec')::text), 'null');
  perform pg_temp.chk('CONNECTOR', 'a Creator call carries no assigned',
    (select coalesce(d->>'assigned', 'null') from jsonb_array_elements(j) d
      where d->>'id' = (select id::text from public.book_call_leads where booking_key = 'slot:d4743-cal_cr')), 'null');
  perform pg_temp.chk('CONNECTOR', 'the Creator call is in the answer at all',
    (select count(*)::text from jsonb_array_elements(j) d
      where d->>'id' = (select id::text from public.book_call_leads where booking_key = 'slot:d4743-cal_cr')), '1');
  perform pg_temp.chk('CONNECTOR', 'no @ and no assigned_to anywhere in the answer',
    (position('@' in v) > 0)::text || '/' || (position('assigned_to' in v) > 0)::text, 'false/false');
end;
$t$;

-- ───────────────────────────── report ─────────────────────────────
do $r$
declare r record; v_fail integer := 0; v_all integer := 0;
begin
  for r in select * from tx_results order by seq loop
    v_all := v_all + 1;
    if r.ok then raise notice 'PASS % %', r.test, r.label;
    else v_fail := v_fail + 1; raise notice 'FAIL % % (%)', r.test, r.label, coalesce(r.detail, ''); end if;
  end loop;
  if v_all < 80 then raise exception '#4743 implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4743 implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4743 implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
