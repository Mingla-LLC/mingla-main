-- Issue #4820 (guests addendum §6, SC-13 and SC-18): implementor suite for
-- 20290108014820_issue_4820_booking_guests.sql on the fully replayed PG17
-- schema. Everything is rolled back.
--
--   COLUMN   book_call_leads.guest_emails exists, NOT NULL, default '{}'; a
--            booking written without it reads '{}'.
--   CHECK    the CHECK refuses 6 entries, an upper-case entry, a padded
--            entry, a malformed entry and a duplicate; 5 lower-case distinct
--            addresses are accepted.
--   COUNT    admin_calendar_calls carries guest_count per call and no @
--            anywhere in its answer.
--   READ     admin_book_call_guests returns the addresses to a Leads viewer
--            (owner), raises 42501 for a signed-in outsider, and anon cannot
--            execute it.
--   GUESTS-NOT-LEADS  a guest address never becomes a lead (lead_ingest reads
--            the booker only).
--
-- FAILS-ON-REVERT: without the migration the column, guest_count and
-- admin_book_call_guests do not exist, so COLUMN, COUNT and READ fail.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48200000-0000-4000-c000-000000000001', 'seth.g4820@test.local'),
  ('out',  '48200000-0000-4000-c000-000000000002', 'outsider.g4820@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.g4820@test.local', 'owner', 'active', now());

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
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
    execute p_sql into v_out;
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
create function pg_temp.ins(p_key text, p_guests text) returns text
language plpgsql as $fn$
begin
  execute format($q$insert into public.book_call_leads (booking_key, audience, name, email, call_at, social_platform, social_url,
                       social_handle, scheduler_key, status, guest_emails, icp)
                    values (%L, 'host', 'Ada Harmattan', 'ada.g4820@harmattan.test', '2031-06-10T15:00:00Z', 'instagram',
                            'https://instagram.com/harmattanclub', 'harmattanclub', 'host-demo', 'booked', %L::text[], 'events')$q$, p_key, p_guests);
  return 'ok';
exception when others then
  return 'ERR:' || sqlstate;
end;
$fn$;

do $t$
declare v_a uuid; v_b uuid; v text; j jsonb;
begin
  perform pg_temp.chk('COLUMN', 'guest_emails is text[] NOT NULL with default {}',
    (select data_type || '/' || is_nullable || '/' || column_default from information_schema.columns
      where table_schema = 'public' and table_name = 'book_call_leads' and column_name = 'guest_emails'),
    'ARRAY/NO/''{}''::text[]');

  insert into public.book_call_leads (booking_key, audience, name, email, call_at, social_platform, social_url, social_handle, scheduler_key, status, icp)
  values ('slot:g4820-none', 'host', 'Tolu Lantern', 'tolu.g4820@lanternroom.test', '2031-06-11T15:00:00Z', 'instagram',
          'https://instagram.com/lanternroom', 'lanternroom', 'host-demo', 'booked', 'restaurants')
  returning id into v_b;
  perform pg_temp.chk('COLUMN', 'a booking written without guests reads {}',
    (select guest_emails::text from public.book_call_leads where id = v_b), '{}');

  perform pg_temp.chk('CHECK', '5 lower-case distinct guests are accepted',
    pg_temp.ins('slot:g4820-five', '{a@lanternroom.test,b@lanternroom.test,c@lanternroom.test,d@lanternroom.test,e@lanternroom.test}'), 'ok');
  perform pg_temp.chk('CHECK', 'a 6th guest is refused',
    pg_temp.ins('slot:g4820-six', '{a@lanternroom.test,b@lanternroom.test,c@lanternroom.test,d@lanternroom.test,e@lanternroom.test,f@lanternroom.test}'), 'ERR:23514');
  perform pg_temp.chk('CHECK', 'an upper-case guest is refused', pg_temp.ins('slot:g4820-upper', '{Tolu@lanternroom.test}'), 'ERR:23514');
  perform pg_temp.chk('CHECK', 'a padded guest is refused', pg_temp.ins('slot:g4820-pad', '{" tolu@lanternroom.test"}'), 'ERR:23514');
  perform pg_temp.chk('CHECK', 'a malformed guest is refused', pg_temp.ins('slot:g4820-bad', '{not-an-email}'), 'ERR:23514');
  perform pg_temp.chk('CHECK', 'a duplicate guest is refused', pg_temp.ins('slot:g4820-dup', '{a@lanternroom.test,a@lanternroom.test}'), 'ERR:23514');
  perform pg_temp.chk('CHECK', 'a null element is refused', pg_temp.ins('slot:g4820-null', '{NULL}'), 'ERR:23514');

  insert into public.book_call_leads (booking_key, audience, name, email, call_at, social_platform, social_url, social_handle, scheduler_key, status, guest_emails, icp)
  values ('slot:g4820-two', 'host', 'Ada Harmattan', 'ada.g4820@harmattan.test', '2031-06-12T15:00:00Z', 'instagram',
          'https://instagram.com/harmattanclub', 'harmattanclub', 'host-demo', 'booked', '{femi.g4820@lanternroom.test,zainab.g4820@harmattan.test}', 'events')
  returning id into v_a;

  v := pg_temp.as_('seth', $q$select public.admin_calendar_calls('2031-06-01T00:00:00Z', '2031-06-30T00:00:00Z', true)::text$q$);
  perform pg_temp.lk('COUNT', 'the owner reads the calls', v, '{"rows": [%');
  j := v::jsonb -> 'rows';
  perform pg_temp.chk('COUNT', 'a call with two guests carries guest_count 2',
    (select d->>'guest_count' from jsonb_array_elements(j) d where d->>'id' = v_a::text), '2');
  perform pg_temp.chk('COUNT', 'a call without guests carries guest_count 0',
    (select d->>'guest_count' from jsonb_array_elements(j) d where d->>'id' = v_b::text), '0');
  perform pg_temp.chk('COUNT', 'no @ anywhere in the calendar answer', (position('@' in v) > 0)::text, 'false');
  perform pg_temp.chk('COUNT', 'person_id (#4810) and assigned_name (#4743) are still there',
    (select (d ? 'person_id')::text || '/' || (d ? 'assigned_name')::text from jsonb_array_elements(j) d where d->>'id' = v_a::text), 'true/true');

  perform pg_temp.chk('READ', 'a Leads viewer reads the guest addresses in order',
    pg_temp.as_('seth', format('select public.admin_book_call_guests(%L)::text', v_a)),
    '{femi.g4820@lanternroom.test,zainab.g4820@harmattan.test}');
  perform pg_temp.chk('READ', 'no guests reads {}', pg_temp.as_('seth', format('select public.admin_book_call_guests(%L)::text', v_b)), '{}');
  perform pg_temp.lk('READ', 'a signed-in outsider is refused 42501',
    pg_temp.as_('out', format('select public.admin_book_call_guests(%L)::text', v_a)), 'ERR:42501:%not_authorized%');

  perform pg_temp.chk('GUESTS-NOT-LEADS', 'no lead exists for a guest address',
    (select count(*)::text from public.leads l where l.email_key in ('femi.g4820@lanternroom.test', 'zainab.g4820@harmattan.test')), '0');
end;
$t$;

do $t$
declare v_fn text := 'public.admin_book_call_guests(uuid)';
begin
  perform pg_temp.chk('READ', 'grants: anon no, signed in yes, PUBLIC no',
    has_function_privilege('anon', v_fn, 'EXECUTE')::text || '/' || has_function_privilege('authenticated', v_fn, 'EXECUTE')::text
      || '/' || (select coalesce(bool_or(a.grantee = 0), false)::text from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = v_fn::regprocedure),
    'false/true/false');
  perform pg_temp.chk('READ', 'SECURITY DEFINER with a pinned search_path',
    (select p.prosecdef::text || '/' || coalesce(array_to_string(p.proconfig, ',') like '%search_path%', false)::text from pg_proc p where p.oid = v_fn::regprocedure),
    'true/true');
  perform pg_temp.chk('COUNT', 'admin_calendar_calls is still not executable by anon',
    has_function_privilege('anon', 'public.admin_calendar_calls(timestamptz,timestamptz,boolean)', 'EXECUTE')::text, 'false');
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
  if v_all < 21 then raise exception '#4820 guests recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4820 guests: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4820 guests: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
