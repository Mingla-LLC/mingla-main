-- Issue #4847 M40: a setup request keeps the words the person wrote for its email -- implementor suite.
-- Harness trimmed from issue_4847_email_html (same helpers). Everything rolls back. Fake people, example.test addresses.
--
-- MINGLA-INVARIANT: I-SETUP-EMAIL-WORDS-SERVICE-ONLY | issue #4847 | only the service role writes a setup request's
--   own email words (setup_request_words_set); a person cannot; the words are an object of the four known parts
--   only.
--
--   KEEP     the service keeps the words on a setup request; '{}' or null clears them (the pack's own words went).
--   REFUSE   a person (even the owner) and anon cannot call it; an unknown part, a non-object or a non-setup token is
--            refused; the column itself refuses anything but the four parts.
--
-- FAILS-ON-REVERT: without M40 the column and the function do not exist and every check fails.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48474000-0000-4000-c000-000000000001', 'm40-owner@usemingla.com');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('m40-owner@usemingla.com', 'owner', 'active', now());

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
create function pg_temp.anon(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    set local role anon;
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
create function pg_temp.try(p_sql text) returns text
language plpgsql as $fn$
begin
  begin
    execute p_sql;
    return 'OK';
  exception when others then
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

insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
values ('48474000-0000-4000-a000-0000000000a1', 'hosts', 'M40 Lantern Demo', 'contacted', 'm40-owner@usemingla.com', 'm40-owner@usemingla.com');
insert into public.crm_upload_tokens (id, token_sha256, record_id, expires_at, created_by, kind, pack_version, link_code)
values ('48474000-0000-4000-b000-0000000000b1', repeat('a', 64), '48474000-0000-4000-a000-0000000000a1', now() + interval '30 days',
        'm40-owner@usemingla.com', 'setup', 1, 'M40abcdefgh1'),
       ('48474000-0000-4000-b000-0000000000b2', repeat('b', 64), '48474000-0000-4000-a000-0000000000a1', now() + interval '30 days',
        'm40-owner@usemingla.com', 'what_we_need', null, null);

do $t$
declare v_words text := '{"subject":"A quick one for {business}","before":[{"type":"rich_text","html":"<p>Hello {first_name}</p>"}]}';
begin
  perform pg_temp.chk('KEEP', 'the service keeps the words on a setup request',
    pg_temp.svc(format('select public.setup_request_words_set(%L::uuid, %L::jsonb)::text', '48474000-0000-4000-b000-0000000000b1', v_words)), 'true');
  perform pg_temp.chk('KEEP', 'they are kept as sent',
    (select email_words->>'subject' || '|' || (email_words->'before'->0->>'html') from public.crm_upload_tokens where id = '48474000-0000-4000-b000-0000000000b1'),
    'A quick one for {business}|<p>Hello {first_name}</p>');
  perform pg_temp.chk('KEEP', 'an empty object clears them (the pack''s own words went)',
    pg_temp.svc(format('select public.setup_request_words_set(%L::uuid, %L::jsonb)::text', '48474000-0000-4000-b000-0000000000b1', '{}')), 'true');
  perform pg_temp.chk('KEEP', 'cleared to null',
    (select coalesce(email_words::text, '<null>') from public.crm_upload_tokens where id = '48474000-0000-4000-b000-0000000000b1'), '<null>');
  perform pg_temp.lk('REFUSE', 'the owner cannot call it',
    pg_temp.as_('seth', format('select public.setup_request_words_set(%L::uuid, %L::jsonb)::text', '48474000-0000-4000-b000-0000000000b1', v_words)), 'ERR:42501:%');
  perform pg_temp.lk('REFUSE', 'anon cannot call it',
    pg_temp.anon(format('select public.setup_request_words_set(%L::uuid, %L::jsonb)::text', '48474000-0000-4000-b000-0000000000b1', v_words)), 'ERR:42501:%');
  perform pg_temp.lk('REFUSE', 'an unknown part (the button) is refused',
    pg_temp.svc(format('select public.setup_request_words_set(%L::uuid, %L::jsonb)::text', '48474000-0000-4000-b000-0000000000b1', '{"button":"Click me"}')), 'ERR:22023:invalid_words:%');
  perform pg_temp.lk('REFUSE', 'a list is not words',
    pg_temp.svc(format('select public.setup_request_words_set(%L::uuid, %L::jsonb)::text', '48474000-0000-4000-b000-0000000000b1', '[1]')), 'ERR:22023:invalid_words:%');
  perform pg_temp.lk('REFUSE', 'a non-setup token is not found',
    pg_temp.svc(format('select public.setup_request_words_set(%L::uuid, %L::jsonb)::text', '48474000-0000-4000-b000-0000000000b2', v_words)), 'ERR:P0002:not_found:%');
  perform pg_temp.lk('REFUSE', 'the column refuses an unknown part',
    pg_temp.try($$update public.crm_upload_tokens set email_words = '{"button":"x"}' where id = '48474000-0000-4000-b000-0000000000b1'$$), 'ERR:23514:%');
  perform pg_temp.lk('REFUSE', 'the column refuses over 64 KB',
    pg_temp.try(format('update public.crm_upload_tokens set email_words = %L::jsonb where id = %L', jsonb_build_object('subject', repeat('x', 70000)), '48474000-0000-4000-b000-0000000000b1')), 'ERR:23514:%');
  perform pg_temp.lk('REFUSE', 'a person cannot read the table directly',
    pg_temp.as_('seth', 'select count(*)::text from public.crm_upload_tokens'), 'ERR:42501:%');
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
  if v_all < 12 then raise exception '#4847 setup email words implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 setup email words implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 setup email words implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
