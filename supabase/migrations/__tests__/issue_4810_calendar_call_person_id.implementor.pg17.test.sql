-- Issue #4810 (the call panel shows everything needed to reach the lead) --
-- implementor suite for 20290106004810_issue_4810_calendar_call_person_id.sql
-- on the fully replayed PG17 schema. Everything is rolled back.
--
-- INVARIANT calendar-calls-carry-person-not-contact | gate admin_calendar_calls | test this file
--
--   PERSON   each call carries person_id: the leads.id whose lead_events row
--            has source_table 'book_call_leads' and source_id = the booking.
--   NONE     a booking with no lead_events row carries person_id null.
--   NOCONTACT no row carries an email address or a phone (no @, no phone
--            digits, no email or phone key).
--   KEPT     #4571 W4 and #4743 fields are still there (record,
--            needs_linking, assigned_name, assigned_at); the same gate refuses
--            an outsider; anon cannot call it; signed-in can; PUBLIC cannot;
--            the comment names #4810.
--
-- FAILS-ON-REVERT: without the migration no row has a person_id key, so the
-- PERSON checks fail.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48100000-0000-4000-c000-000000000001', 'seth.d4810@test.local'),
  ('out',  '48100000-0000-4000-c000-000000000002', 'outsider.d4810@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.d4810@test.local', 'owner', 'active', now());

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

do $t$
declare
  v_a uuid; v_b uuid; v_c uuid; v_lead_a uuid; v_lead_c uuid; v text; j jsonb;
  v_from timestamptz := '2031-05-01T00:00:00Z'; v_to timestamptz := '2031-05-31T00:00:00Z';
begin
  -- Two Host bookings by one person (same email) and one by someone else.
  insert into public.book_call_leads (booking_key, audience, name, email, phone_e164, venue, icp, call_at, social_platform, social_url,
                                      booker_time_zone, scheduler_key, status)
  values ('slot:d4810-a', 'host', 'Jide Taiwo', 'jide.d4810@private-mail.ng', '+2347042950813', 'Harmattan Club', 'events',
          '2031-05-10T10:40:00Z', 'instagram', 'https://instagram.com/jt_d4810', 'Africa/Lagos', 'host-demo', 'booked')
  returning id into v_a;
  insert into public.book_call_leads (booking_key, audience, name, email, phone_e164, venue, icp, call_at, social_platform, social_url,
                                      booker_time_zone, scheduler_key, status)
  values ('slot:d4810-b', 'host', 'Ada Lantern', 'ada.d4810@private-mail.ng', '+2348031234567', 'Lantern Room', 'restaurants',
          '2031-05-11T10:00:00Z', 'instagram', 'https://instagram.com/ada_d4810', 'Africa/Lagos', 'host-demo', 'booked')
  returning id into v_b;
  insert into public.book_call_leads (booking_key, audience, name, email, phone_e164, venue, icp, call_at, social_platform, social_url,
                                      booker_time_zone, scheduler_key, status)
  values ('slot:d4810-c', 'host', 'Jide Taiwo', 'jide.d4810@private-mail.ng', '+2347042950813', 'Harmattan Club', 'events',
          '2031-05-12T10:00:00Z', 'instagram', 'https://instagram.com/jt_d4810', 'Africa/Lagos', 'host-demo', 'cancelled')
  returning id into v_c;

  select e.lead_id into v_lead_a from public.lead_events e where e.source_table = 'book_call_leads' and e.source_id = v_a;
  select e.lead_id into v_lead_c from public.lead_events e where e.source_table = 'book_call_leads' and e.source_id = v_c;
  perform pg_temp.chk('PERSON', 'precondition: the ingest trigger made a lead event for each booking',
    ((v_lead_a is not null) and (v_lead_c is not null))::text, 'true');
  perform pg_temp.chk('PERSON', 'precondition: one person behind both of Jide''s bookings', (v_lead_a = v_lead_c)::text, 'true');
  perform pg_temp.chk('PERSON', 'precondition: the lead is the booker''s email',
    (select l.email_key from public.leads l where l.id = v_lead_a), 'jide.d4810@private-mail.ng');

  -- Ada's booking loses its lead event: person_id is null, never guessed.
  delete from public.lead_events e where e.source_table = 'book_call_leads' and e.source_id = v_b;

  v := pg_temp.as_('seth', format('select public.admin_calendar_calls(%L, %L, true)::text', v_from, v_to));
  perform pg_temp.lk('PERSON', 'the owner reads the calls', v, '{"rows": [%');
  j := v::jsonb -> 'rows';

  perform pg_temp.chk('PERSON', 'booking A carries its person''s lead id',
    (select d->>'person_id' from jsonb_array_elements(j) d where d->>'id' = v_a::text), v_lead_a::text);
  perform pg_temp.chk('PERSON', 'a cancelled booking by the same person carries the same lead id',
    (select d->>'person_id' from jsonb_array_elements(j) d where d->>'id' = v_c::text), v_lead_a::text);
  perform pg_temp.chk('NONE', 'a booking with no lead event carries person_id null (the key is present)',
    (select (d ? 'person_id')::text || '/' || jsonb_typeof(d->'person_id') from jsonb_array_elements(j) d where d->>'id' = v_b::text), 'true/null');
  perform pg_temp.chk('PERSON', 'every #4810 test row carries the person_id key',
    (select count(*)::text from jsonb_array_elements(j) d where d->>'id' in (v_a::text, v_b::text, v_c::text) and d ? 'person_id'), '3');

  perform pg_temp.chk('NOCONTACT', 'no @ anywhere in the answer', (position('@' in v) > 0)::text, 'false');
  perform pg_temp.chk('NOCONTACT', 'no phone number anywhere in the answer',
    (position('7042950813' in v) > 0 or position('8031234567' in v) > 0)::text, 'false');
  perform pg_temp.chk('NOCONTACT', 'no row has an email or phone key',
    (select count(*)::text from jsonb_array_elements(j) d, jsonb_object_keys(d) k
      where k in ('email', 'email_key', 'phone', 'phone_e164')), '0');

  perform pg_temp.chk('KEPT', '#4571 W4 and #4743 fields are still there',
    (select (d ? 'record')::text || '/' || (d ? 'needs_linking')::text || '/' || (d ? 'assigned_name')::text || '/' || (d ? 'assigned_at')::text
       from jsonb_array_elements(j) d where d->>'id' = v_a::text), 'true/true/true/true');
  perform pg_temp.chk('KEPT', 'the original fields are still there',
    (select (d->>'name') || '/' || (d->>'status') || '/' || ((d->>'lead_id') = v_a::text)::text from jsonb_array_elements(j) d where d->>'id' = v_a::text),
    'Jide Taiwo/booked/true');
  perform pg_temp.lk('KEPT', 'the same gate refuses an outsider',
    pg_temp.as_('out', format('select public.admin_calendar_calls(%L, %L, true)::text', v_from, v_to)), 'ERR:%not_authorized%');
  perform pg_temp.lk('KEPT', 'the range rule still holds',
    pg_temp.as_('seth', format('select public.admin_calendar_calls(%L, %L, true)::text', v_from, v_from + interval '94 days')), 'ERR:%invalid_range%');
end;
$t$;

do $t$
declare v_fn text := 'public.admin_calendar_calls(timestamptz,timestamptz,boolean)';
begin
  perform pg_temp.chk('KEPT', 'grants: anon no, signed in yes, PUBLIC no',
    has_function_privilege('anon', v_fn, 'EXECUTE')::text || '/' || has_function_privilege('authenticated', v_fn, 'EXECUTE')::text
      || '/' || (select coalesce(bool_or(a.grantee = 0), false)::text from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = v_fn::regprocedure),
    'false/true/false');
  perform pg_temp.chk('KEPT', 'still SECURITY DEFINER with a pinned search_path',
    (select p.prosecdef::text || '/' || coalesce(array_to_string(p.proconfig, ',') like '%search_path%', false)::text from pg_proc p where p.oid = v_fn::regprocedure),
    'true/true');
  perform pg_temp.lk('KEPT', 'the comment names #4810 and keeps "never an email address"',
    obj_description(v_fn::regprocedure, 'pg_proc'), '%#4810: person_id%never an email address or phone.');
  perform pg_temp.chk('KEPT', 'the body still adds crm_demo_calendar_bits once and person_id once',
    ((length(pg_get_functiondef(v_fn::regprocedure)) - length(replace(pg_get_functiondef(v_fn::regprocedure), 'crm_demo_calendar_bits(c.id)', ''))) / length('crm_demo_calendar_bits(c.id)'))::text
      || '/' || ((length(pg_get_functiondef(v_fn::regprocedure)) - length(replace(pg_get_functiondef(v_fn::regprocedure), '''person_id''', ''))) / length('''person_id'''))::text,
    '1/1');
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
  if v_all < 18 then raise exception '#4810 implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4810 implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4810 implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
