-- Issue #4820 tester (adversarial) suite for 20290108024820 (and 014820) on
-- the fully replayed PG17 schema, on angles the implementor suites do not
-- take. Everything is rolled back.
--
--   LOWER    calls at the same time lowered below the calls already booked at
--            a time: the save is allowed and audited, the full time stays
--            refused (it never re-opens), a free time still books, and the
--            per-scheduler lock counts a different scheduler's calls on the
--            same calendar.
--   INFLIGHT a teammate removed while a booking is in flight: the booking row
--            still lands with that teammate (calls already assigned stay
--            theirs), its hold goes, demo.assign is audited once; the next
--            reservation never returns the removed teammate. Removing the last
--            teammate while a hold is live resets the setting to 1 and the
--            live hold keeps the time full.
--   ROLES    a Founding partner (and any signed-in user) reaching the service
--            functions and tables directly is refused 42501 and changes
--            nothing; an owner whose email is unconfirmed or whose admin row
--            is not active cannot edit; the probe guard
--            (scheduler_settings_can_edit_uid) agrees.
--   GUESTS   the guest CHECK refuses whitespace and case variants that the
--            server would have normalised (a writer that skipped the
--            normalising is caught by the database).
--
-- FAILS-ON-REVERT: without 20290108024820 the RPCs and tables do not exist
-- (every block fails); without the advisory lock / overlap count in
-- booking_reserve_slot LOWER fails; without the readable/teammate filters
-- INFLIGHT fails; without the REVOKEs ROLES fails.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('owner',    '48200000-0000-4000-f000-000000000001', 'owner.t4820@test.local'),
  ('partner',  '48200000-0000-4000-f000-000000000002', 'partner.t4820@test.local'),
  ('unconf',   '48200000-0000-4000-f000-000000000003', 'unconf.t4820@test.local'),
  ('invited',  '48200000-0000-4000-f000-000000000004', 'invited.t4820@test.local'),
  ('stranger', '48200000-0000-4000-f000-000000000005', 'stranger.t4820@test.local');
insert into auth.users (id, email, email_confirmed_at)
select id, email, case when who = 'unconf' then null else now() end from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values
  ('owner.t4820@test.local', 'owner', 'active', now()),
  ('partner.t4820@test.local', 'partner', 'active', now()),
  ('unconf.t4820@test.local', 'owner', 'active', now()),
  ('invited.t4820@test.local', 'admin', 'invited', null);
insert into public.admin_team_members (email, role, status, accepted_at)
select format('rr%s.t4820@test.local', n), 'growth', 'active', now() from generate_series(1, 3) n;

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
create function pg_temp.book(p_key text, p_bk text, p_at text, p_to text, p_hold uuid) returns uuid
language sql as $fn$
  insert into public.book_call_leads (booking_key, audience, name, email, call_at, social_platform, social_url, social_handle,
                                      scheduler_key, status, city, creator_makes, assigned_to, assigned_at, assigned_by, slot_hold_id)
  select p_bk, s.audience, 'Ada Harmattan', 'ada.t4820@harmattan.test', p_at::timestamptz, 'instagram',
         'https://instagram.com/harmattanclub', 'harmattanclub', p_key, 'booked', 'Lagos',
         case when s.audience = 'creator' then 'video' end,
         p_to, case when p_to is null then null else now() end, case when p_to is null then null else 'round-robin' end, p_hold
    from public.booking_scheduler_profiles s where s.key = p_key
  returning id
$fn$;

-- Start every scheduler from a known state: no teammates, setting 1.
delete from public.booking_scheduler_teammates;
update public.booking_scheduler_profiles set max_concurrent_calls = 1;

-- ─────────────────────────── LOWER ───────────────────────────
do $t$
declare v text; n_audit integer;
begin
  -- Three teammates on creator-call at setting 3.
  perform pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('creator-call', 'rr1.t4820@test.local', 'rr1.t4820@test.local')::text$q$);
  perform pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('creator-call', 'rr2.t4820@test.local', 'rr2.t4820@test.local')::text$q$);
  perform pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('creator-call', 'rr3.t4820@test.local', 'rr3.t4820@test.local')::text$q$);
  perform pg_temp.lk('LOWER', 'setting 3 saves with three teammates', pg_temp.save('owner', 'creator-call', '{"max_concurrent_calls":3}'), '{%"max_concurrent_calls": 3%');
  -- Three calls booked at 2031-09-01 15:00 (one per teammate).
  perform pg_temp.book('creator-call', 'slot:t4820-l1', '2031-09-01T15:00:00Z', 'rr1.t4820@test.local', null);
  perform pg_temp.book('creator-call', 'slot:t4820-l2', '2031-09-01T15:00:00Z', 'rr2.t4820@test.local', null);
  perform pg_temp.book('creator-call', 'slot:t4820-l3', '2031-09-01T15:00:00Z', 'rr3.t4820@test.local', null);
  -- Lower it to 2, below the 3 already booked then.
  n_audit := (select count(*) from public.admin_audit_log where target_id = 'creator-call' and action = 'scheduler_settings_update');
  v := pg_temp.save('owner', 'creator-call', '{"max_concurrent_calls":2}');
  perform pg_temp.lk('LOWER', 'lowering below the calls already booked is allowed', v, '{%"max_concurrent_calls": 2%');
  perform pg_temp.chk('LOWER', 'and audited once with from 3 to 2',
    (select count(*)::text from public.admin_audit_log
      where target_id = 'creator-call' and action = 'scheduler_settings_update'
        and metadata->'changed'->'max_concurrent_calls' = '{"from": 3, "to": 2}'::jsonb), '1');
  perform pg_temp.chk('LOWER', 'one new settings audit row in all',
    (select count(*) from public.admin_audit_log where target_id = 'creator-call' and action = 'scheduler_settings_update')::text, (n_audit + 1)::text);
  perform pg_temp.chk('LOWER', 'the full time is refused (3 booked >= 2), never re-opened',
    pg_temp.reserve('creator-call', '2031-09-01T15:00:00Z', '2031-09-01T15:20:00Z', '{rr1.t4820@test.local,rr2.t4820@test.local,rr3.t4820@test.local}',
                    '48200000-0000-4000-f100-000000000001')::text, '{"ok": false, "reason": "full"}');
  perform pg_temp.chk('LOWER', 'a partly overlapping time is refused too',
    pg_temp.reserve('creator-call', '2031-09-01T15:10:00Z', '2031-09-01T15:30:00Z', '{rr1.t4820@test.local}',
                    '48200000-0000-4000-f100-000000000002')->>'ok', 'false');
  perform pg_temp.chk('LOWER', 'another scheduler on the same calendar is counted against its own limit (1): refused',
    pg_temp.reserve('local-call', '2031-09-01T15:00:00Z', '2031-09-01T15:20:00Z', '{}', '48200000-0000-4000-f100-000000000003')->>'ok', 'false');
  perform pg_temp.chk('LOWER', 'a free time still books, to a teammate',
    (select (j->>'ok') || '|' || (j->>'teammate' like 'rr_.t4820@test.local')::text
       from pg_temp.reserve('creator-call', '2031-09-01T16:00:00Z', '2031-09-01T16:20:00Z', '{rr1.t4820@test.local}', '48200000-0000-4000-f100-000000000004') j),
    'true|true');
  perform pg_temp.chk('LOWER', 'no hold was written for any refusal',
    (select count(*)::text from public.booking_slot_holds where id in ('48200000-0000-4000-f100-000000000001', '48200000-0000-4000-f100-000000000002',
                                                                       '48200000-0000-4000-f100-000000000003')), '0');
end;
$t$;

-- ─────────────────────────── INFLIGHT ───────────────────────────
do $t$
declare j jsonb; j2 jsonb; v_pick text; v_id uuid; v text;
begin
  -- Back to two teammates at setting 2 on local-call (its own teammates).
  perform pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('local-call', 'rr1.t4820@test.local', 'rr1.t4820@test.local')::text$q$);
  perform pg_temp.as_('owner', $q$select public.admin_scheduler_teammate_add('local-call', 'rr2.t4820@test.local', 'rr2.t4820@test.local')::text$q$);
  perform pg_temp.lk('INFLIGHT', 'local-call at setting 2', pg_temp.save('owner', 'local-call', '{"max_concurrent_calls":2}'), '{%"max_concurrent_calls": 2%');
  j := pg_temp.reserve('local-call', '2031-10-01T15:00:00Z', '2031-10-01T15:20:00Z', '{rr1.t4820@test.local,rr2.t4820@test.local}', '48200000-0000-4000-f200-000000000001');
  v_pick := j->>'teammate';
  perform pg_temp.chk('INFLIGHT', 'the reservation holds a teammate', (j->>'ok') || '|' || (v_pick is not null)::text, 'true|true');
  -- The owner removes that teammate while the Google event is being made.
  perform pg_temp.lk('INFLIGHT', 'the picked teammate is removed mid-booking',
    pg_temp.as_('owner', format('select public.admin_scheduler_teammate_remove(%L, %L)::text', 'local-call', v_pick)), '{%');
  -- The booking row lands as the edge function writes it.
  v_id := pg_temp.book('local-call', 'slot:t4820-in1', '2031-10-01T15:00:00Z', v_pick, '48200000-0000-4000-f200-000000000001');
  perform pg_temp.chk('INFLIGHT', 'the row keeps the removed teammate (calls already assigned stay theirs)',
    (select assigned_to || '|' || assigned_by from public.book_call_leads where id = v_id), v_pick || '|round-robin');
  perform pg_temp.chk('INFLIGHT', 'its hold is gone in the same insert',
    (select count(*)::text from public.booking_slot_holds where id = '48200000-0000-4000-f200-000000000001'), '0');
  perform pg_temp.chk('INFLIGHT', 'demo.assign is audited once for it',
    (select count(*)::text from public.admin_audit_log where action = 'demo.assign' and target_id = v_id::text and metadata->>'how' = 'round-robin'), '1');
  -- The next overlapping reservation (setting 2) offers the removed teammate as a candidate: never picked.
  j2 := pg_temp.reserve('local-call', '2031-10-01T15:00:00Z', '2031-10-01T15:20:00Z', array[v_pick, 'rr1.t4820@test.local', 'rr2.t4820@test.local'],
                        '48200000-0000-4000-f200-000000000002');
  perform pg_temp.chk('INFLIGHT', 'the removed teammate is never returned again',
    (j2->>'ok') || '|' || (j2->>'teammate' is distinct from v_pick)::text || '|' || coalesce((j2->>'teammate' in ('rr1.t4820@test.local','rr2.t4820@test.local'))::text, 'null'),
    'true|true|true');
  perform pg_temp.chk('INFLIGHT', 'a 3rd overlapping call is refused at setting 2',
    pg_temp.reserve('local-call', '2031-10-01T15:05:00Z', '2031-10-01T15:25:00Z', '{rr1.t4820@test.local,rr2.t4820@test.local}',
                    '48200000-0000-4000-f200-000000000003')->>'ok', 'false');

  -- The last teammate is removed while a hold is still live.
  j := pg_temp.reserve('local-call', '2031-10-02T15:00:00Z', '2031-10-02T15:20:00Z', '{rr1.t4820@test.local,rr2.t4820@test.local}', '48200000-0000-4000-f200-000000000004');
  perform pg_temp.chk('INFLIGHT', 'a second day is held', j->>'ok', 'true');
  for v in select teammate_email from public.booking_scheduler_teammates where scheduler_key = 'local-call' loop
    perform pg_temp.as_('owner', format('select public.admin_scheduler_teammate_remove(%L, %L)::text', 'local-call', v));
  end loop;
  perform pg_temp.chk('INFLIGHT', 'removing the last teammate resets calls at the same time to 1',
    (select max_concurrent_calls::text from public.booking_scheduler_profiles where key = 'local-call'), '1');
  perform pg_temp.chk('INFLIGHT', 'the live hold still fills the time: an overlapping booking is refused',
    pg_temp.reserve('local-call', '2031-10-02T15:00:00Z', '2031-10-02T15:20:00Z', '{}', '48200000-0000-4000-f200-000000000005')->>'ok', 'false');
end;
$t$;

-- ─────────────────────────── ROLES ───────────────────────────
do $t$
declare f text; v_before text;
begin
  foreach f in array array[
    $q$select public.booking_reserve_slot('creator-call', '2031-11-03T15:00:00Z', '2031-11-03T15:20:00Z', '{}', '48200000-0000-4000-f300-000000000001')::text$q$,
    $q$select public.booking_overlap_counts('environment-default', '2031-11-01T00:00:00Z', '2031-11-30T00:00:00Z')::text$q$,
    $q$select public.booking_slot_release('48200000-0000-4000-f200-000000000004')::text$q$,
    $q$select public.booking_scheduler_calendar_mark('creator-call', 'rr1.t4820@test.local', false, 'not_found')::text$q$,
    $q$select public.scheduler_settings_can_edit_uid('48200000-0000-4000-f000-000000000001')::text$q$,
    $q$select count(*)::text from public.booking_slot_holds$q$,
    $q$select count(*)::text from public.booking_scheduler_teammates$q$,
    $q$select public.admin_scheduler_teammate_add('creator-call', 'rr1.t4820@test.local', 'evil@group.calendar.google.com')::text$q$,
    $q$select public.admin_scheduler_settings_save('creator-call', '{"enabled": false}'::jsonb, (select now()))::text$q$
  ] loop
    perform pg_temp.lk('ROLES', 'a Founding partner is refused: ' || left(f, 60), pg_temp.as_('partner', f), 'ERR:42501:%');
    perform pg_temp.lk('ROLES', 'any signed-in stranger is refused: ' || left(f, 60), pg_temp.as_('stranger', f), 'ERR:42501:%');
    perform pg_temp.lk('ROLES', 'anon is refused: ' || left(f, 60), pg_temp.as_('anon', f), 'ERR:42501:%');
  end loop;
  perform pg_temp.chk('ROLES', 'the live hold the partner tried to release is still there',
    (select count(*)::text from public.booking_slot_holds where id = '48200000-0000-4000-f200-000000000004'), '1');
  perform pg_temp.chk('ROLES', 'creator-call is still on and its teammates unchanged',
    (select enabled::text || '|' || (select count(*) from public.booking_scheduler_teammates t where t.scheduler_key = 'creator-call')::text
       from public.booking_scheduler_profiles where key = 'creator-call'), 'true|3');
  -- Owners in name only cannot edit either.
  perform pg_temp.lk('ROLES', 'an owner whose email is not confirmed is refused',
    pg_temp.as_('unconf', 'select public.admin_scheduler_settings_get()::text'), 'ERR:42501:%');
  perform pg_temp.lk('ROLES', 'an invited (not active) admin is refused',
    pg_temp.as_('invited', 'select public.admin_scheduler_settings_get()::text'), 'ERR:42501:%');
  perform pg_temp.chk('ROLES', 'the probe guard agrees: owner yes, partner, unconfirmed and invited no',
    concat_ws('/', public.scheduler_settings_can_edit_uid('48200000-0000-4000-f000-000000000001')::text,
                   public.scheduler_settings_can_edit_uid('48200000-0000-4000-f000-000000000002')::text,
                   public.scheduler_settings_can_edit_uid('48200000-0000-4000-f000-000000000003')::text,
                   public.scheduler_settings_can_edit_uid('48200000-0000-4000-f000-000000000004')::text,
                   coalesce(public.scheduler_settings_can_edit_uid(null)::text, 'null')),
    'true/false/false/false/false');
  perform pg_temp.lk('ROLES', 'the guest addresses are not readable by a signed-in stranger',
    pg_temp.as_('stranger', $q$select public.admin_book_call_guests(gen_random_uuid())::text$q$), 'ERR:42501:%');
  perform pg_temp.lk('ROLES', 'nor by anon',
    pg_temp.as_('anon', $q$select public.admin_book_call_guests(gen_random_uuid())::text$q$), 'ERR:42501:%');
end;
$t$;

-- ─────────────────────────── GUESTS ───────────────────────────
do $t$
declare g text[];
begin
  foreach g slice 1 in array array[
    array[' kofi@lantern.room', 'b@lantern.room'],
    array['kofi@lantern.room ', 'b@lantern.room'],
    array['Kofi@lantern.room', 'b@lantern.room'],
    array['kofi@lantern.room', 'KOFI@lantern.room'],
    array['kofi@lantern.room', 'kofi@lantern.room'],
    array[E'kofi@lantern.room\t', 'b@lantern.room']
  ] loop
    perform pg_temp.chk('GUESTS', 'a variant the server would have normalised is refused: ' || array_to_string(g, ','),
      public.book_call_guest_emails_ok(g)::text, 'false');
  end loop;
  perform pg_temp.chk('GUESTS', 'the normalised list is accepted',
    public.book_call_guest_emails_ok(array['kofi@lantern.room', 'b@lantern.room'])::text, 'true');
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
  if v_all < 40 then raise exception '#4820 tester suite recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4820 tester suite: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4820 tester suite: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
