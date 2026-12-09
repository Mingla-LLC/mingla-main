-- Issue #4820 (addendum 2, spec updates 3 and 4): implementor suite for
-- 20290108024820_issue_4820_scheduler_settings.sql on the fully replayed PG17
-- schema. Everything is rolled back. The same-moment races (real sessions)
-- are in issue_4820_reserve_race.implementor.pg17.test.sql.
--
-- INVARIANT scheduler-settings-owner-admin-only: gate scheduler_settings_can_edit + admin_scheduler_* RPCs; test this file (GUARD)
-- INVARIANT reserve-slot-cap-and-unique-teammate: gate booking_reserve_slot advisory lock per calendar + overlap count + teammate overlap; tests T-R7, T-R11, T-R12 here and in issue_4820_reserve_race.implementor.pg17.test.sql
-- INVARIANT disabled-scheduler-never-legacy: gate loadSchedulerProfile status; test supabase/functions/growth-tools-book/issue_4820_round_robin.implementor.test.ts (T-R5)
--
--   GUARD   owners and admins get, save, add and remove; a Founding partner,
--           an area-only teammate (growth) and anon are refused 42501.
--   GET     three cards (host-demo, creator-call, local-call) with today's
--           values; eligible teammates are only people who can take calls.
--   SAVE    a valid save changes only the keys sent and writes one audit row
--           with each field's from and to; a stale save is PT409 (#4134, 20290108034820); every
--           invalid value (SC-26/SC-32, T-R9, T-R14) is 22023 with the field
--           in DETAIL and changes nothing and audits nothing.
--   TEAM    add (audited), refusals (cannot take calls, duplicate, primary,
--           the 11th), remove (audited); removing the last teammate resets
--           calls at the same time to 1 with an audit row (SC-39).
--   MARK    booking_scheduler_calendar_mark records a can't-read calendar.
--   RESERVE T-R7 (setting 1, with and without teammates), T-R8 (fairness),
--           T-R11 (setting 2: the 3rd overlap is refused), T-R12 (never the
--           same teammate twice; an unreadable teammate is never picked).
--   ROW     a booking row with slot_hold_id deletes its hold; a round-robin
--           assignment is audited as demo.assign, how = round-robin.
--   HANDOFF booking_handoff_claim carries the teammates, notify_extra and
--           max_concurrent_calls (SC-34).
--   PRIVATE the tables are not readable by signed-in users; the service
--           functions are not executable by signed-in users or anon.
--
-- FAILS-ON-REVERT: without the migration none of the RPCs, tables or
-- columns exist, so every block fails.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('owner',   '48200000-0000-4000-d000-000000000001', 'owner.s4820@test.local'),
  ('admin',   '48200000-0000-4000-d000-000000000002', 'admin.s4820@test.local'),
  ('partner', '48200000-0000-4000-d000-000000000003', 'partner.s4820@test.local'),
  ('growth',  '48200000-0000-4000-d000-000000000004', 'growth.s4820@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values
  ('owner.s4820@test.local', 'owner', 'active', now()),
  ('admin.s4820@test.local', 'admin', 'active', now()),
  ('partner.s4820@test.local', 'partner', 'active', now());
-- Teammates who can take calls (growth = the beta_leads area) and one who cannot (website).
insert into public.admin_team_members (email, role, status, accepted_at)
select format('tm%s.s4820@test.local', n), 'growth', 'active', now() from generate_series(1, 11) n;
insert into public.admin_team_members (email, role, status, accepted_at) values
  ('growth.s4820@test.local', 'growth', 'active', now()),
  ('web.s4820@test.local', 'website', 'active', now());

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text; v_detail text;
begin
  if p_who = 'anon' then
    begin
      set local role anon;
      execute p_sql into v_out;
      reset role;
      return v_out;
    exception when others then
      reset role;
      return 'ERR:' || sqlstate || ':' || sqlerrm;
    end;
  end if;
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  begin
    set local role authenticated;
    perform set_config('request.jwt.claim.sub', v_id::text, true);
    perform set_config('request.jwt.claim.email', v_email, true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    get stacked diagnostics v_detail = pg_exception_detail;
    reset role;
    return 'ERR:' || sqlstate || ':' || coalesce(v_detail, '') || ':' || sqlerrm;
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
create function pg_temp.audits(p_key text) returns integer
language sql as $fn$
  select count(*)::integer from public.admin_audit_log where target_type = 'booking_scheduler_profile' and target_id = p_key;
$fn$;
create function pg_temp.save(p_who text, p_key text, p_settings jsonb) returns text
language plpgsql as $fn$
begin
  return pg_temp.as_(p_who, format('select public.admin_scheduler_settings_save(%L, %L::jsonb, %L)::text', p_key, p_settings,
    (select updated_at from public.booking_scheduler_profiles where key = p_key)));
end;
$fn$;
create function pg_temp.reserve(p_key text, p_start text, p_end text, p_cands text[], p_hold uuid) returns jsonb
language sql as $fn$
  select public.booking_reserve_slot(p_key, p_start::timestamptz, p_end::timestamptz, p_cands, p_hold)
$fn$;

-- ─────────────────────────── GUARD + GET ───────────────────────────
do $t$
declare v text; j jsonb;
begin
  v := pg_temp.as_('owner', 'select public.admin_scheduler_settings_get()::text');
  perform pg_temp.lk('GUARD', 'the owner reads the booking settings', v, '{"schedulers": [%');
  j := v::jsonb;
  perform pg_temp.lk('GUARD', 'an admin reads the booking settings', pg_temp.as_('admin', 'select public.admin_scheduler_settings_get()::text'), '{"schedulers": [%');
  perform pg_temp.lk('GUARD', 'a Founding partner is refused 42501', pg_temp.as_('partner', 'select public.admin_scheduler_settings_get()::text'), 'ERR:42501:%');
  perform pg_temp.lk('GUARD', 'an area-only teammate is refused 42501', pg_temp.as_('growth', 'select public.admin_scheduler_settings_get()::text'), 'ERR:42501:%');
  perform pg_temp.lk('GUARD', 'anon cannot call it', pg_temp.as_('anon', 'select public.admin_scheduler_settings_get()::text'), 'ERR:42501:%');
  perform pg_temp.chk('GUARD', 'scheduler_settings_can_edit: owner yes, partner no',
    pg_temp.as_('owner', 'select public.scheduler_settings_can_edit()::text') || '/' || pg_temp.as_('partner', 'select public.scheduler_settings_can_edit()::text'),
    'true/false');

  perform pg_temp.chk('GET', 'three cards in order',
    (select string_agg(c->>'key', ',' order by n) from jsonb_array_elements(j->'schedulers') with ordinality a(c, n)),
    'host-demo,creator-call,local-call');
  perform pg_temp.chk('GET', 'host-demo reads today''s values',
    (select concat_ws('|', c->>'enabled', c->>'duration_minutes', c->>'time_zone', c->'weekdays', c->>'start_minute', c->>'end_minute',
                      c->'booker_window', c->>'min_notice_minutes', c->>'lookahead_days', c->>'max_open_days', c->>'daily_cap_minutes',
                      c->>'max_concurrent_calls', c->'notify_extra', jsonb_array_length(c->'teammates'))
       from jsonb_array_elements(j->'schedulers') c where c->>'key' = 'host-demo'),
    'true|20|America/New_York|[1, 2, 3, 4, 5]|300|1200|{"end_minute": 1200, "start_minute": 660}|720|180|120|240|1|[]|0');
  perform pg_temp.chk('GET', 'eligible teammates include people who can take calls, not the website role',
    (select (bool_or(e->>'email' = 'tm1.s4820@test.local') and not bool_or(e->>'email' = 'web.s4820@test.local'))::text
       from jsonb_array_elements(j->'eligible_teammates') e), 'true');
end;
$t$;

-- ─────────────────────────── SAVE ───────────────────────────
do $t$
declare v text; v_before jsonb; v_audits integer; v_upd timestamptz;
begin
  -- Refusals first: each changes nothing and audits nothing.
  select availability into v_before from public.booking_scheduler_profiles where key = 'host-demo';
  v_audits := pg_temp.audits('host-demo');
  perform pg_temp.lk('SAVE', 'start at or after end: end_minute', pg_temp.save('owner', 'host-demo', '{"start_minute":600,"end_minute":600}'), 'ERR:22023:end_minute:%');
  perform pg_temp.lk('SAVE', 'a window shorter than one call: end_minute', pg_temp.save('owner', 'host-demo', '{"start_minute":600,"end_minute":610}'), 'ERR:22023:end_minute:%room for one 20-minute call%');
  perform pg_temp.lk('SAVE', 'an unknown time zone: time_zone', pg_temp.save('owner', 'host-demo', '{"time_zone":"Mars/Olympus"}'), 'ERR:22023:time_zone:%');
  perform pg_temp.lk('SAVE', 'horizon 181: lookahead_days', pg_temp.save('owner', 'host-demo', '{"lookahead_days":181}'), 'ERR:22023:lookahead_days:%');
  perform pg_temp.lk('SAVE', 'horizon 0: lookahead_days', pg_temp.save('owner', 'host-demo', '{"lookahead_days":0}'), 'ERR:22023:lookahead_days:%');
  perform pg_temp.lk('SAVE', 'a cap of 5: daily_cap_minutes', pg_temp.save('owner', 'host-demo', '{"daily_cap_minutes":5}'), 'ERR:22023:daily_cap_minutes:%');
  perform pg_temp.lk('SAVE', 'a cap below the length: daily_cap_minutes', pg_temp.save('owner', 'host-demo', '{"daily_cap_minutes":15}'), 'ERR:22023:daily_cap_minutes:%');
  perform pg_temp.lk('SAVE', 'a valid save: the length becomes 30 (hours re-sent unchanged)', pg_temp.save('owner', 'host-demo', '{"duration_minutes":30,"start_minute":300,"end_minute":1200}'), '{%');
  perform pg_temp.lk('SAVE', 'an unknown key is refused with its name', pg_temp.save('owner', 'host-demo', '{"calendar_id":"x@y.com"}'), 'ERR:22023:calendar_id:%');
  perform pg_temp.lk('SAVE', 'notify_to is not an unknown key but key spelled wrong is', pg_temp.save('owner', 'host-demo', '{"notify":"a@usemingla.com"}'), 'ERR:22023:notify:%');
  perform pg_temp.lk('SAVE', 'length 7 is refused', pg_temp.save('owner', 'host-demo', '{"duration_minutes":7}'), 'ERR:22023:duration_minutes:%');
  perform pg_temp.lk('SAVE', 'length 33 (not a step of 5) is refused', pg_temp.save('owner', 'host-demo', '{"duration_minutes":33}'), 'ERR:22023:duration_minutes:%');
  perform pg_temp.lk('SAVE', 'a non-team extra recipient is refused', pg_temp.save('owner', 'host-demo', '{"notify_extra":["ada@harmattan.test"]}'), 'ERR:22023:notify_extra:%usemingla.com%');
  perform pg_temp.lk('SAVE', 'a sixth extra recipient is refused', pg_temp.save('owner', 'host-demo',
    '{"notify_extra":["a@usemingla.com","b@usemingla.com","c@usemingla.com","d@usemingla.com","e@usemingla.com","f@usemingla.com"]}'), 'ERR:22023:notify_extra:%');
  perform pg_temp.lk('SAVE', 'a duplicate extra recipient is refused', pg_temp.save('owner', 'host-demo', '{"notify_extra":["a@usemingla.com","A@usemingla.com"]}'), 'ERR:22023:notify_extra:%Already added%');
  perform pg_temp.lk('SAVE', 'open days 0 is refused', pg_temp.save('owner', 'host-demo', '{"max_open_days":0}'), 'ERR:22023:max_open_days:%');
  perform pg_temp.lk('SAVE', 'open days 121 is refused', pg_temp.save('owner', 'host-demo', '{"max_open_days":121}'), 'ERR:22023:max_open_days:%');
  perform pg_temp.lk('SAVE', 'no weekdays is refused', pg_temp.save('owner', 'host-demo', '{"weekdays":[]}'), 'ERR:22023:weekdays:%');
  perform pg_temp.lk('SAVE', 'weekday 7 is refused', pg_temp.save('owner', 'host-demo', '{"weekdays":[1,7]}'), 'ERR:22023:weekdays:%');
  perform pg_temp.lk('SAVE', 'a booker window that ends before it starts is refused', pg_temp.save('owner', 'host-demo', '{"booker_window":{"start_minute":900,"end_minute":600}}'), 'ERR:22023:booker_window:%');
  perform pg_temp.lk('SAVE', 'notice over 168 hours is refused', pg_temp.save('owner', 'host-demo', '{"min_notice_minutes":10081}'), 'ERR:22023:min_notice_minutes:%');
  perform pg_temp.lk('T-R14', 'calls at the same time 2 with no teammates is refused', pg_temp.save('owner', 'host-demo', '{"max_concurrent_calls":2}'), 'ERR:22023:max_concurrent_calls:%Add teammates%');
  perform pg_temp.lk('T-R14', 'calls at the same time 0 is refused', pg_temp.save('owner', 'host-demo', '{"max_concurrent_calls":0}'), 'ERR:22023:max_concurrent_calls:%');
  perform pg_temp.lk('T-R14', 'calls at the same time 6 is refused', pg_temp.save('owner', 'host-demo', '{"max_concurrent_calls":6}'), 'ERR:22023:max_concurrent_calls:%');
  perform pg_temp.lk('GUARD', 'a partner cannot save', pg_temp.save('partner', 'host-demo', '{"lookahead_days":30}'), 'ERR:42501:%');
  perform pg_temp.lk('GUARD', 'an area-only teammate cannot save', pg_temp.save('growth', 'host-demo', '{"lookahead_days":30}'), 'ERR:42501:%');
  perform pg_temp.lk('SAVE', 'a stale save is PT409 (never 40001, #4134)', pg_temp.as_('owner',
    $q$select public.admin_scheduler_settings_save('host-demo', '{"lookahead_days":30}', '2020-01-01T00:00:00Z')::text$q$), 'ERR:PT409:%Someone else changed this%');
  -- The 30-minute row above was the one accepted save in this block; undo it to compare.
  perform pg_temp.chk('SAVE', 'the one valid save (length 30) changed only the length',
    (select duration_minutes::text || '|' || (availability - 'booker_window' = v_before - 'booker_window')::text from public.booking_scheduler_profiles where key = 'host-demo'),
    '30|true');
  perform pg_temp.chk('SAVE', 'only that save was audited', (pg_temp.audits('host-demo') - v_audits)::text, '1');
  perform pg_temp.chk('SAVE', 'its audit row names the actor and the change',
    (select admin_email || '|' || action || '|' || (metadata->'changed'->'duration_minutes')::text
       from public.admin_audit_log where target_type = 'booking_scheduler_profile' and target_id = 'host-demo' order by created_at desc limit 1),
    'owner.s4820@test.local|scheduler_settings_update|{"to": 30, "from": 20}');
  perform pg_temp.lk('SAVE', 'the cap is set to 30 minutes', pg_temp.save('owner', 'host-demo', '{"daily_cap_minutes":30}'), '{%');
  perform pg_temp.lk('SAVE', 'then 40 minutes is refused: the cap (30) is below it', pg_temp.save('owner', 'host-demo', '{"duration_minutes":40}'), 'ERR:22023:duration_minutes:%doesn''t fit the daily cap%');

  -- SC-24: team hours 09:00-17:00 Europe/London, Mon-Thu; cap off; booker window off; two extra recipients; off.
  v := pg_temp.save('admin', 'host-demo', '{"weekdays":[1,2,3,4],"start_minute":540,"end_minute":1020,"time_zone":"Europe/London",
     "daily_cap_minutes":null,"booker_window":null,"duration_minutes":20,"notify_extra":[" Kunle@usemingla.com","tolu@usemingla.com"],
     "max_open_days":10,"enabled":false}');
  perform pg_temp.lk('SAVE', 'an admin saves several fields at once', v, '{%');
  perform pg_temp.chk('SAVE', 'the saved row reads the new values',
    (select concat_ws('|', availability->'weekdays', availability->>'start_minute', availability->>'end_minute', time_zone,
                      availability ? 'daily_cap_minutes', availability ? 'booker_window', notify_extra::text, availability->>'max_open_days', enabled, duration_minutes)
       from public.booking_scheduler_profiles where key = 'host-demo'),
    '[1, 2, 3, 4]|540|1020|Europe/London|f|f|{kunle@usemingla.com,tolu@usemingla.com}|10|f|20');
  perform pg_temp.chk('SAVE', 'the card says who changed it last',
    case when (v::jsonb->'last_change'->>'name') is not null and (v::jsonb->>'enabled') = 'false' then 'yes' else 'no' end, 'yes');
  perform pg_temp.chk('SAVE', 'notice, horizon and other keys are kept',
    (select (availability->>'min_notice_minutes') || '|' || (availability->>'lookahead_days') from public.booking_scheduler_profiles where key = 'host-demo'),
    '720|180');
  perform pg_temp.chk('SAVE', 'the handoff claim refuses a switched-off scheduler''s row (enabled filter kept)',
    (position('x.enabled' in pg_get_functiondef('public.booking_handoff_claim(text,text)'::regprocedure)) > 0)::text, 'true');
end;
$t$;

-- ─────────────────────────── TEAM + MARK ───────────────────────────
do $t$
declare v text; i integer;
begin
  perform pg_temp.lk('TEAM', 'the owner adds a teammate (calendar address lower-cased)',
    pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('creator-call', 'TM1.s4820@test.local', 'TM1.s4820@test.local')::text$q$),
    '{%"teammate_email": "tm1.s4820@test.local"%');
  perform pg_temp.chk('TEAM', 'the row is saved with readable null (not checked)',
    (select calendar_id || '|' || coalesce(readable::text, 'null') from public.booking_scheduler_teammates where scheduler_key = 'creator-call' and teammate_email = 'tm1.s4820@test.local'),
    'tm1.s4820@test.local|null');
  perform pg_temp.chk('TEAM', 'the add is audited', (select count(*)::text from public.admin_audit_log where target_id = 'creator-call' and action = 'scheduler_teammate_add'), '1');
  perform pg_temp.lk('TEAM', 'someone who cannot take calls is refused',
    pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('creator-call', 'web.s4820@test.local', 'web.s4820@test.local')::text$q$), 'ERR:22023:teammate_email:%');
  perform pg_temp.lk('TEAM', 'the same teammate twice is refused',
    pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('creator-call', 'tm1.s4820@test.local', 'other@test.local')::text$q$), 'ERR:22023:teammate_email:%Already taking%');
  perform pg_temp.lk('TEAM', 'the same calendar twice is refused',
    pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('creator-call', 'tm2.s4820@test.local', 'tm1.s4820@test.local')::text$q$), 'ERR:22023:calendar_id:%');
  perform pg_temp.lk('TEAM', 'primary is refused',
    pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('creator-call', 'tm2.s4820@test.local', 'primary')::text$q$), 'ERR:22023:calendar_id:%');
  perform pg_temp.lk('TEAM', 'a partner cannot add',
    pg_temp.as_('partner', $q$select public.admin_scheduler_teammate_add('creator-call', 'tm2.s4820@test.local', 'tm2.s4820@test.local')::text$q$), 'ERR:42501:%');
  for i in 2..10 loop
    perform pg_temp.as_('owner', format('select public.admin_scheduler_teammate_add(%L, %L, %L)::text', 'creator-call',
      format('tm%s.s4820@test.local', i), format('tm%s.s4820@test.local', i)));
  end loop;
  perform pg_temp.chk('TEAM', 'ten teammates on the card', (select count(*)::text from public.booking_scheduler_teammates where scheduler_key = 'creator-call'), '10');
  perform pg_temp.lk('TEAM', 'the 11th is refused',
    pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('creator-call', 'tm11.s4820@test.local', 'tm11.s4820@test.local')::text$q$), 'ERR:22023:teammate_email:%Up to 10%');

  -- Calls at the same time can now go above 1.
  perform pg_temp.lk('T-R14', 'with teammates, calls at the same time 3 is saved', pg_temp.save('owner', 'creator-call', '{"max_concurrent_calls":3}'), '{%"max_concurrent_calls": 3%');

  perform pg_temp.chk('MARK', 'the service role marks a calendar it cannot read',
    public.booking_scheduler_calendar_mark('creator-call', 'tm2.s4820@test.local', false, 'not_found')::text, 'true');
  perform pg_temp.chk('MARK', 'the card shows it red with the reason and a time',
    (select coalesce(readable::text, 'null') || '|' || last_error || '|' || (last_checked_at is not null)::text
       from public.booking_scheduler_teammates where scheduler_key = 'creator-call' and calendar_id = 'tm2.s4820@test.local'), 'false|not_found|true');
  perform public.booking_scheduler_calendar_mark('creator-call', 'tm3.s4820@test.local', false, 'weird');
  perform pg_temp.chk('MARK', 'an unknown reason is stored as error',
    (select last_error from public.booking_scheduler_teammates where calendar_id = 'tm3.s4820@test.local'), 'error');

  for i in 1..9 loop
    perform pg_temp.as_('owner', format('select public.admin_scheduler_teammate_remove(%L, %L)::text', 'creator-call', format('tm%s.s4820@test.local', i)));
  end loop;
  perform pg_temp.chk('TEAM', 'removals are audited', (select count(*)::text from public.admin_audit_log where target_id = 'creator-call' and action = 'scheduler_teammate_remove'), '9');
  perform pg_temp.chk('SC-39', 'with one teammate left the setting stays 3',
    (select max_concurrent_calls::text from public.booking_scheduler_profiles where key = 'creator-call'), '3');
  v := pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_remove('creator-call', 'tm10.s4820@test.local')::text$q$);
  perform pg_temp.chk('SC-39', 'removing the last teammate resets it to 1',
    (select max_concurrent_calls::text from public.booking_scheduler_profiles where key = 'creator-call') || '|' || (v::jsonb->>'max_concurrent_calls'), '1|1');
  perform pg_temp.chk('SC-39', 'with an audit row naming the reason',
    (select metadata->>'reason' from public.admin_audit_log where target_id = 'creator-call' and action = 'scheduler_settings_update' order by created_at desc limit 1),
    'last_teammate_removed');
  perform pg_temp.lk('TEAM', 'removing someone who is not there is refused',
    pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_remove('creator-call', 'tm10.s4820@test.local')::text$q$), 'ERR:P0002:%');
end;
$t$;

-- ─────────────────────────── RESERVE ───────────────────────────
do $t$
declare j jsonb; j2 jsonb; j3 jsonb; v_id uuid;
begin
  -- T-R7 at setting 1, no teammates: one call at a time on the booking calendar.
  j := pg_temp.reserve('host-demo', '2031-07-01T15:00:00Z', '2031-07-01T15:20:00Z', '{}', '48200000-0000-4000-e000-000000000001');
  j2 := pg_temp.reserve('host-demo', '2031-07-01T15:10:00Z', '2031-07-01T15:30:00Z', '{}', '48200000-0000-4000-e000-000000000002');
  perform pg_temp.chk('T-R7', 'no teammates: the first reservation holds, with no teammate', (j->>'ok') || '|' || coalesce(j->>'teammate', 'null'), 'true|null');
  perform pg_temp.chk('T-R7', 'no teammates: an overlapping second is refused', j2->>'ok', 'false');
  perform pg_temp.chk('T-R7', 'another scheduler on the same calendar is refused too',
    pg_temp.reserve('local-call', '2031-07-01T15:00:00Z', '2031-07-01T15:20:00Z', '{}', '48200000-0000-4000-e000-000000000003')->>'ok', 'false');
  perform pg_temp.chk('T-R7', 'a back-to-back time is fine',
    pg_temp.reserve('host-demo', '2031-07-01T15:20:00Z', '2031-07-01T15:40:00Z', '{}', '48200000-0000-4000-e000-000000000004')->>'ok', 'true');
  perform pg_temp.chk('T-R7', 'a repeated hold id answers ok once',
    (pg_temp.reserve('host-demo', '2031-07-01T15:00:00Z', '2031-07-01T15:20:00Z', '{}', '48200000-0000-4000-e000-000000000001')->>'repeat')
      || '|' || (select count(*)::text from public.booking_slot_holds where id = '48200000-0000-4000-e000-000000000001'), 'true|1');
  perform pg_temp.chk('RELEASE', 'booking_slot_release drops a hold',
    public.booking_slot_release('48200000-0000-4000-e000-000000000001')::text || '|' ||
    (pg_temp.reserve('host-demo', '2031-07-01T15:10:00Z', '2031-07-01T15:30:00Z', '{}', '48200000-0000-4000-e000-000000000005')->>'ok'), 'true|false');

  -- Teammates A and B on host-demo (a booked row elsewhere counts too).
  insert into public.booking_scheduler_teammates (scheduler_key, teammate_email, calendar_id) values
    ('host-demo', 'tm1.s4820@test.local', 'tm1.s4820@test.local'),
    ('host-demo', 'tm2.s4820@test.local', 'tm2.s4820@test.local'),
    ('host-demo', 'tm3.s4820@test.local', 'tm3.s4820@test.local');
  update public.booking_scheduler_profiles set max_concurrent_calls = 2 where key = 'host-demo';

  -- T-R8 fairness: tm1 has 2 calls in 14 days, tm2 has 1, tm3 has 1 assigned earlier than tm2's.
  insert into public.book_call_leads (booking_key, audience, name, email, call_at, social_platform, social_url, social_handle, scheduler_key, status, icp, assigned_to, assigned_at, assigned_by)
  values ('slot:s4820-f1', 'host', 'Ada Harmattan', 'ada.s4820@harmattan.test', '2031-08-01T15:00:00Z', 'instagram', 'https://instagram.com/harmattanclub', 'harmattanclub', 'host-demo', 'booked', 'events', 'tm1.s4820@test.local', now() - interval '1 day', 'pick_up'),
         ('slot:s4820-f2', 'host', 'Ada Harmattan', 'ada.s4820@harmattan.test', '2031-08-02T15:00:00Z', 'instagram', 'https://instagram.com/harmattanclub', 'harmattanclub', 'host-demo', 'booked', 'events', 'tm1.s4820@test.local', now() - interval '2 day', 'pick_up'),
         ('slot:s4820-f3', 'host', 'Tolu Lantern', 'tolu.s4820@lanternroom.test', '2031-08-03T15:00:00Z', 'instagram', 'https://instagram.com/lanternroom', 'lanternroom', 'host-demo', 'booked', 'events', 'tm2.s4820@test.local', now() - interval '1 day', 'pick_up'),
         ('slot:s4820-f4', 'host', 'Tolu Lantern', 'tolu.s4820@lanternroom.test', '2031-08-04T15:00:00Z', 'instagram', 'https://instagram.com/lanternroom', 'lanternroom', 'host-demo', 'cancelled', 'events', 'tm3.s4820@test.local', now() - interval '3 day', 'pick_up'),
         ('slot:s4820-f5', 'host', 'Tolu Lantern', 'tolu.s4820@lanternroom.test', '2031-08-05T15:00:00Z', 'instagram', 'https://instagram.com/lanternroom', 'lanternroom', 'host-demo', 'booked', 'events', 'tm3.s4820@test.local', now() - interval '5 day', 'pick_up');
  j := pg_temp.reserve('host-demo', '2031-07-02T15:00:00Z', '2031-07-02T15:20:00Z', '{tm1.s4820@test.local,tm2.s4820@test.local,tm3.s4820@test.local}', '48200000-0000-4000-e000-000000000011');
  perform pg_temp.chk('T-R8', 'fewest calls in 14 days, then the oldest last assignment (cancelled calls do not count)', j->>'teammate', 'tm3.s4820@test.local');
  perform pg_temp.chk('T-R8', 'the answer carries a name, never needed as an email', (j ? 'teammate_name')::text, 'true');
  perform public.booking_slot_release('48200000-0000-4000-e000-000000000011');
  j := pg_temp.reserve('host-demo', '2031-07-02T15:00:00Z', '2031-07-02T15:20:00Z', '{tm1.s4820@test.local,tm2.s4820@test.local}', '48200000-0000-4000-e000-000000000012');
  perform pg_temp.chk('T-R8', 'between tm1 (2 calls) and tm2 (1 call), tm2', j->>'teammate', 'tm2.s4820@test.local');
  perform public.booking_slot_release('48200000-0000-4000-e000-000000000012');
  perform pg_temp.chk('T-R8', 'a candidate not on this scheduler is never picked',
    pg_temp.reserve('host-demo', '2031-07-02T15:00:00Z', '2031-07-02T15:20:00Z', '{tm9.s4820@test.local}', '48200000-0000-4000-e000-000000000013')->>'ok', 'false');
  delete from public.admin_team_members where email = 'tm2.s4820@test.local';
  perform pg_temp.chk('T-R8', 'a candidate who can no longer take calls is never picked',
    pg_temp.reserve('host-demo', '2031-07-02T15:00:00Z', '2031-07-02T15:20:00Z', '{tm2.s4820@test.local}', '48200000-0000-4000-e000-000000000014')->>'ok', 'false');
  insert into public.admin_team_members (email, role, status, accepted_at) values ('tm2.s4820@test.local', 'growth', 'active', now());
  perform pg_temp.chk('T-R8', 'a teammate with an overlapping assigned call is never picked',
    pg_temp.reserve('host-demo', '2031-08-01T15:10:00Z', '2031-08-01T15:30:00Z', '{tm1.s4820@test.local}', '48200000-0000-4000-e000-000000000015')->>'ok', 'false');

  -- T-R11 at setting 2: two overlapping reservations hold, the 3rd is refused.
  j := pg_temp.reserve('host-demo', '2031-07-03T15:00:00Z', '2031-07-03T15:20:00Z', '{tm1.s4820@test.local,tm2.s4820@test.local,tm3.s4820@test.local}', '48200000-0000-4000-e000-000000000021');
  j2 := pg_temp.reserve('host-demo', '2031-07-03T15:00:00Z', '2031-07-03T15:20:00Z', '{tm1.s4820@test.local,tm2.s4820@test.local,tm3.s4820@test.local}', '48200000-0000-4000-e000-000000000022');
  j3 := pg_temp.reserve('host-demo', '2031-07-03T15:10:00Z', '2031-07-03T15:30:00Z', '{tm1.s4820@test.local,tm2.s4820@test.local,tm3.s4820@test.local}', '48200000-0000-4000-e000-000000000023');
  perform pg_temp.chk('T-R11', 'setting 2: two overlapping reservations hold', (j->>'ok') || '|' || (j2->>'ok'), 'true|true');
  perform pg_temp.chk('T-R12', 'and never on the same teammate', ((j->>'teammate') <> (j2->>'teammate'))::text, 'true');
  perform pg_temp.chk('T-R11', 'setting 2: the 3rd overlapping reservation is refused', (j3->>'ok') || '|' || (j3->>'reason'), 'false|full');

  -- T-R12: one candidate only: the second overlapping reservation is refused.
  j := pg_temp.reserve('host-demo', '2031-07-04T15:00:00Z', '2031-07-04T15:20:00Z', '{tm1.s4820@test.local}', '48200000-0000-4000-e000-000000000031');
  j2 := pg_temp.reserve('host-demo', '2031-07-04T15:00:00Z', '2031-07-04T15:20:00Z', '{tm1.s4820@test.local}', '48200000-0000-4000-e000-000000000032');
  perform pg_temp.chk('T-R12', 'candidates {A}: the second overlap is refused', (j->>'ok') || '|' || (j2->>'ok') || '|' || (j2->>'reason'), 'true|false|no_teammate');
  update public.booking_scheduler_teammates set readable = false where scheduler_key = 'host-demo' and teammate_email = 'tm3.s4820@test.local';
  perform pg_temp.chk('T-R12', 'an unreadable teammate passed by a buggy caller is never picked',
    pg_temp.reserve('host-demo', '2031-07-05T15:00:00Z', '2031-07-05T15:20:00Z', '{tm3.s4820@test.local}', '48200000-0000-4000-e000-000000000041')->>'ok', 'false');

  -- T-R7 with teammates at setting 1.
  update public.booking_scheduler_profiles set max_concurrent_calls = 1 where key = 'host-demo';
  j := pg_temp.reserve('host-demo', '2031-07-06T15:00:00Z', '2031-07-06T15:20:00Z', '{tm1.s4820@test.local,tm2.s4820@test.local}', '48200000-0000-4000-e000-000000000051');
  j2 := pg_temp.reserve('host-demo', '2031-07-06T15:00:00Z', '2031-07-06T15:20:00Z', '{tm1.s4820@test.local,tm2.s4820@test.local}', '48200000-0000-4000-e000-000000000052');
  perform pg_temp.chk('T-R7', 'with teammates at setting 1, the second overlap is refused although a teammate is free', (j->>'ok') || '|' || (j2->>'ok'), 'true|false');

  -- ROW: the booking replaces its hold and its round-robin assignment is audited.
  insert into public.book_call_leads (booking_key, audience, name, email, call_at, social_platform, social_url, social_handle, scheduler_key, status, icp,
                                      assigned_to, assigned_at, assigned_by, slot_hold_id)
  values ('slot:s4820-row', 'host', 'Ada Harmattan', 'ada.s4820@harmattan.test', '2031-07-06T15:00:00Z', 'instagram', 'https://instagram.com/harmattanclub', 'harmattanclub',
          'host-demo', 'booked', 'events', j->>'teammate', now(), 'round-robin', '48200000-0000-4000-e000-000000000051')
  returning id into v_id;
  perform pg_temp.chk('ROW', 'the insert deleted its slot hold', (select count(*)::text from public.booking_slot_holds where id = '48200000-0000-4000-e000-000000000051'), '0');
  perform pg_temp.chk('ROW', 'the round-robin assignment is audited once as demo.assign',
    (select count(*)::text || '|' || max(metadata->>'how') || '|' || max(metadata->>'to') from public.admin_audit_log where action = 'demo.assign' and target_id = v_id::text),
    '1|round-robin|' || (j->>'teammate'));
  perform pg_temp.chk('ROW', 'the booked row still blocks the time (setting 1)',
    pg_temp.reserve('host-demo', '2031-07-06T15:05:00Z', '2031-07-06T15:25:00Z', '{tm1.s4820@test.local,tm2.s4820@test.local}', '48200000-0000-4000-e000-000000000053')->>'ok', 'false');
  perform pg_temp.chk('ROW', 'booking_overlap_counts lists it with its teammate',
    (select count(*)::text from jsonb_array_elements(public.booking_overlap_counts('environment-default', '2031-07-06T00:00:00Z', '2031-07-07T00:00:00Z')) e
      where (e->>'teammate_email') = (j->>'teammate') and (e->>'same_calendar')::boolean and not (e->>'hold')::boolean), '1');
end;
$t$;

do $t$
begin
  begin
    perform public.booking_overlap_counts('environment-default', '2031-01-01T00:00:00Z', '2031-12-31T00:00:00Z');
    perform pg_temp.chk('ROW', 'a 364-day overlap read is refused', 'ok', 'ERR');
  exception when others then
    perform pg_temp.chk('ROW', 'a 364-day overlap read is refused', 'ERR:' || sqlstate, 'ERR:22023');
  end;
end;
$t$;

-- ─────────────────────────── HANDOFF ───────────────────────────
do $t$
declare j jsonb; v_sub uuid := '48200000-0000-4000-f000-000000000001';
begin
  update public.booking_scheduler_profiles set enabled = true where key = 'host-demo';
  set local session_replication_role = replica;  -- the form_submissions FK is not what is tested here
  insert into public.booking_form_handoffs (token_sha256, form_submission_id, scheduler_key, payload, expires_at)
  values (repeat('a', 64), v_sub, 'host-demo', '{"name":"Ada Harmattan"}', now() + interval '1 hour');
  j := public.booking_handoff_claim(repeat('a', 64), 'host-demo');
  set local session_replication_role = origin;
  perform pg_temp.chk('HANDOFF', 'the claim carries the teammates with their calendars and read status',
    (select string_agg((t->>'teammate_email') || ':' || (t->>'calendar_id') || ':' || coalesce(t->>'readable', 'null'), ',' order by t->>'teammate_email')
       from jsonb_array_elements(j->'scheduler'->'teammates') t),
    'tm1.s4820@test.local:tm1.s4820@test.local:null,tm2.s4820@test.local:tm2.s4820@test.local:null,tm3.s4820@test.local:tm3.s4820@test.local:false');
  perform pg_temp.chk('HANDOFF', 'and notify_extra and max_concurrent_calls',
    (j->'scheduler'->'notify_extra')::text || '|' || (j->'scheduler'->>'max_concurrent_calls'), '["kunle@usemingla.com", "tolu@usemingla.com"]|1');
  perform pg_temp.chk('HANDOFF', 'the claim id and payload are unchanged', ((j ? 'claim_id') and (j->'payload'->>'name') = 'Ada Harmattan')::text, 'true');
end;
$t$;

-- ─────────────────────────── PRIVATE ───────────────────────────
do $t$
declare f text;
begin
  perform pg_temp.chk('PRIVATE', 'signed-in users cannot read the teammates or the holds',
    has_table_privilege('authenticated', 'public.booking_scheduler_teammates', 'SELECT')::text || '/' ||
    has_table_privilege('authenticated', 'public.booking_slot_holds', 'SELECT')::text || '/' ||
    has_table_privilege('anon', 'public.booking_scheduler_teammates', 'SELECT')::text, 'false/false/false');
  perform pg_temp.chk('PRIVATE', 'RLS is on for both tables',
    (select string_agg(relrowsecurity::text, '/' order by relname) from pg_class where oid in ('public.booking_scheduler_teammates'::regclass, 'public.booking_slot_holds'::regclass)),
    'true/true');
  foreach f in array array['public.booking_reserve_slot(text,timestamptz,timestamptz,text[],uuid)', 'public.booking_slot_release(uuid)',
                           'public.booking_overlap_counts(text,timestamptz,timestamptz)', 'public.booking_scheduler_calendar_mark(text,text,boolean,text)',
                           'public.scheduler_settings_can_edit_uid(uuid)'] loop
    perform pg_temp.chk('PRIVATE', f || ': service role only',
      has_function_privilege('authenticated', f, 'EXECUTE')::text || '/' || has_function_privilege('anon', f, 'EXECUTE')::text || '/' ||
      has_function_privilege('service_role', f, 'EXECUTE')::text, 'false/false/true');
  end loop;
  foreach f in array array['public.admin_scheduler_settings_get()', 'public.admin_scheduler_settings_save(text,jsonb,timestamptz)',
                           'public.admin_scheduler_teammate_add(text,text,text)', 'public.admin_scheduler_teammate_remove(text,text)'] loop
    perform pg_temp.chk('PRIVATE', f || ': signed in yes, anon no, SECURITY DEFINER',
      has_function_privilege('authenticated', f, 'EXECUTE')::text || '/' || has_function_privilege('anon', f, 'EXECUTE')::text || '/' ||
      (select prosecdef::text from pg_proc where oid = f::regprocedure), 'true/false/true');
  end loop;
end;
$t$;

do $r$
declare r record; v_fail integer := 0; v_all integer := 0;
begin
  for r in select * from tx_results order by seq loop
    v_all := v_all + 1;
    if r.ok then raise notice 'PASS % %', r.test, r.label;
    else v_fail := v_fail + 1; raise notice 'FAIL % % (%)', r.test, r.label, coalesce(r.detail, ''); end if;
  end loop;
  if v_all < 90 then raise exception '#4820 scheduler settings recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4820 scheduler settings: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4820 scheduler settings: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
