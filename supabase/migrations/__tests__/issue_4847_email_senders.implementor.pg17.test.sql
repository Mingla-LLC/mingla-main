-- Issue #4847 M26: the From addresses a card email may use, the send key, and Gmail's id on the log -- implementor suite.
-- Harness copied from issue_4847_card_email (same helpers). Everything rolls back.
--
-- MINGLA-INVARIANT: I-CARD-EMAIL-FROM-ALLOWED-ONLY | issue #4847 | a card email goes only from the sender's own
--   usemingla.com address or a shared address an admin switched on; never from another person's address.
--
--   LIST     a teammate sees their own address (allowed only on usemingla.com), the shared ones and whether they
--            may change the list; nobody reads or writes the table directly.
--   SET      owners and admins add, rename, switch off and remove shared addresses (usemingla.com only, plain
--            words); anyone else is refused; every change is in the audit log.
--   CLAIM    a send key is claimed once; a second claim is "sending", a sent one "sent"; a release frees an
--            unsent one; only the service role claims.
--   LOG      after Gmail accepts it the log row carries the From mailbox and Gmail's ids; gmail-sync's copy of
--            the same message is never logged a second time, whichever arrives first.
--
-- FAILS-ON-REVERT: without M26 the functions do not exist and every check fails.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48472600-0000-4000-c000-000000000001', 'm26-owner@usemingla.com'),
  ('bola', '48472600-0000-4000-c000-000000000002', 'm26-admin@usemingla.com'),
  ('kemi', '48472600-0000-4000-c000-000000000003', 'm26-growth@usemingla.com'),
  ('out',  '48472600-0000-4000-c000-000000000004', 'm26-outside@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values
  ('m26-owner@usemingla.com', 'owner', 'active', now()), ('m26-admin@usemingla.com', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who in ('kemi', 'out');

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
  values (gen_random_uuid(), v_email, v_id, 'claude', 'move_stage', pg_current_xact_id(), clock_timestamp());
  return pg_temp.as_(p_who, p_sql);
end;
$fn$;
create function pg_temp.svc(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    set local role service_role;
    -- Signed out: no person's claims carry over from an earlier call.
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
create function pg_temp.keep(p_k text, p_id uuid) returns uuid
language sql as $fn$ insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id $fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.host(p_k text, p_name text, p_email text) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, 'contacted', 'm26-owner@usemingla.com', 'm26-owner@usemingla.com');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'm26-growth@usemingla.com', 'm26-owner@usemingla.com');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (v_id, 'email', p_email, public.crm_ident_key('email', p_email), 'm26-owner@usemingla.com');
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.list(p_who text) returns jsonb language sql as $fn$
  select pg_temp.person(p_who, 'select public.outreach_email_senders()::text')::jsonb $fn$;
-- outreach_email_sender_set(address, label, enabled, remove) as a person.
create function pg_temp.set_(p_who text, p_address text, p_label text default null, p_enabled boolean default null,
                             p_remove boolean default false) returns text language sql as $fn$
  select pg_temp.person(p_who, format('select public.outreach_email_sender_set(%L, %L, %L::boolean, %L::boolean)::text',
    p_address, p_label, p_enabled, p_remove)) $fn$;
create function pg_temp.claim(p_key uuid, p_release boolean default false) returns text language sql as $fn$
  select pg_temp.svc(format('select public.outreach_email_claim(%L::uuid, %L::uuid, %L, %L::boolean)',
    p_key, pg_temp.id('h1'), 'm26-growth@usemingla.com', p_release)) $fn$;
create function pg_temp.log_(p_key uuid, p_from text, p_gmail text, p_thread text, p_subject text default 'Your page') returns text
language sql as $fn$
  select pg_temp.svc(format('select public.outreach_email_log_gmail(%L::uuid, %L::uuid, null, %L, %L, %L, %L, %L, %L, %L)::text',
    p_key, pg_temp.id('h1'), 'tunde@m26-lantern.example.test', 'm26-growth@usemingla.com', p_from, p_subject,
    E'Hi Tunde,\n\nYour page is ready.', p_gmail, p_thread)) $fn$;
create function pg_temp.ingest(p_box text, p_from text, p_gmail text) returns text language sql as $fn$
  select pg_temp.svc(format('select public.gmail_ingest_message(%L, %L::jsonb)::text', p_box,
    jsonb_build_object('gmail_id', p_gmail, 'thread_id', p_gmail, 'message_id', '<CA' || p_gmail || '@mail.gmail.com>',
      'from', p_from, 'to', jsonb_build_array('tunde@m26-lantern.example.test'), 'subject', 'Your page',
      'body', 'Hi Tunde', 'sent_at', now()))) $fn$;

-- ───────────────────────────── LIST ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.list('kemi');
  perform pg_temp.chk('LIST', 'a teammate on usemingla.com may send from their own address',
    (v->'own'->>'address') || '|' || (v->'own'->>'allowed'), 'm26-growth@usemingla.com|true');
  perform pg_temp.chk('LIST', 'nothing is shared until an admin adds it; a teammate may not change the list',
    (v->'shared')::text || '|' || (v->>'can_manage'), '[]|false');
  perform pg_temp.chk('LIST', 'an address outside usemingla.com is never a From', pg_temp.list('out')->'own'->>'allowed', 'false');
  perform pg_temp.chk('LIST', 'owners and admins may change the list',
    (pg_temp.list('seth')->>'can_manage') || '|' || (pg_temp.list('bola')->>'can_manage'), 'true|true');
  perform pg_temp.lk('LIST', 'nobody reads the table directly',
    pg_temp.person('kemi', 'select count(*)::text from public.outreach_email_senders'), 'ERR:42501:%');
  perform pg_temp.lk('LIST', 'nobody writes the table directly',
    pg_temp.person('bola', $q$insert into public.outreach_email_senders (address, created_by) values ('x@usemingla.com', 'x') returning address$q$), 'ERR:42501:%');
  perform pg_temp.lk('LIST', 'anon cannot list', pg_temp.try('set local role anon; select public.outreach_email_senders()'), 'ERR:42501:%');
  reset role;
end;
$t$;

-- ───────────────────────────── SET ─────────────────────────────
do $t$
declare v jsonb;
begin
  perform pg_temp.lk('SET', 'a teammate cannot add a shared address',
    pg_temp.set_('kemi', 'info@usemingla.com'), 'ERR:42501:forbidden: Only owners and admins%');
  perform pg_temp.lk('SET', 'only usemingla.com addresses',
    pg_temp.set_('bola', 'info@example.test'), 'ERR:22023:invalid_address: Use an address on usemingla.com%');
  perform pg_temp.lk('SET', 'a look-alike domain is refused',
    pg_temp.set_('bola', 'info@usemingla.com.example.test'), 'ERR:22023:invalid_address:%');
  v := pg_temp.set_('bola', ' Info@UseMingla.com ', 'Mingla')::jsonb;
  perform pg_temp.chk('SET', 'an admin adds info@ for everyone (lower case, on)',
    (v->'shared'->0->>'address') || '|' || (v->'shared'->0->>'label') || '|' || (v->'shared'->0->>'enabled'), 'info@usemingla.com|Mingla|true');
  perform pg_temp.chk('SET', 'a teammate now sees it', pg_temp.list('kemi')->'shared'->0->>'address', 'info@usemingla.com');
  v := pg_temp.set_('seth', 'info@usemingla.com', 'Mingla Team', false)::jsonb;
  perform pg_temp.chk('SET', 'the owner renames it and switches it off',
    (v->'shared'->0->>'label') || '|' || (v->'shared'->0->>'enabled') || '|' || (v->'shared'->0->>'updated_by'), 'Mingla Team|false|m26-owner@usemingla.com');
  perform pg_temp.chk('SET', 'every change is in the audit log',
    (select count(*)::text from public.admin_audit_log where target_type = 'email_sender' and target_id = 'info@usemingla.com'), '2');
  perform pg_temp.lk('SET', 'removing an address that is not there says so',
    pg_temp.set_('bola', 'hello@usemingla.com', null, null, true), 'ERR:P0002:not_found:%');
  perform pg_temp.lk('SET', 'a teammate cannot remove one either',
    pg_temp.set_('kemi', 'info@usemingla.com', null, null, true), 'ERR:42501:%');
  perform pg_temp.chk('SET', 'an admin removes it',
    (pg_temp.set_('bola', 'info@usemingla.com', null, null, true)::jsonb->'shared')::text, '[]');
end;
$t$;

-- ───────────────────────────── CLAIM ─────────────────────────────
do $t$
declare v_key uuid := pg_temp.keep('key1', gen_random_uuid());
begin
  perform pg_temp.host('h1', 'M26 Lantern Room', 'tunde@m26-lantern.example.test');
  perform pg_temp.lk('CLAIM', 'a person cannot claim a send key',
    pg_temp.person('kemi', format('select public.outreach_email_claim(%L::uuid, %L::uuid, %L)', v_key, pg_temp.id('h1'), 'x')), 'ERR:42501:%');
  perform pg_temp.chk('CLAIM', 'the first claim of a key', pg_temp.claim(v_key), 'claimed');
  perform pg_temp.chk('CLAIM', 'a second click with the same key is already sending', pg_temp.claim(v_key), 'sending');
  perform pg_temp.claim(v_key, true);
  perform pg_temp.chk('CLAIM', 'a refused send frees the key for a retry', pg_temp.claim(v_key), 'claimed');
end;
$t$;

-- ───────────────────────────── LOG ─────────────────────────────
do $t$
declare v_key uuid := pg_temp.id('key1'); v_key2 uuid := gen_random_uuid(); e public.crm_email_log; v text;
begin
  perform pg_temp.lk('LOG', 'a person cannot log a send',
    pg_temp.person('kemi', format('select public.outreach_email_log_gmail(%L::uuid, %L::uuid, null, %L, %L, %L, %L, %L, %L, %L)::text',
      v_key, pg_temp.id('h1'), 'tunde@m26-lantern.example.test', 'm26-growth@usemingla.com', 'info@usemingla.com', 'Hi', 'Body', '18c0ffee01', null)), 'ERR:42501:%');
  perform pg_temp.lk('LOG', 'a bad Gmail id is refused', pg_temp.log_(v_key, 'info@usemingla.com', 'bad id!', null), 'ERR:22023:%');
  perform pg_temp.log_(v_key, 'Info@usemingla.com', '18c0ffee01', '18c0ffee00');
  select * into e from public.crm_email_log where id = v_key;
  perform pg_temp.chk('LOG', 'the send is a mingla_send row in the From mailbox with Gmail''s ids and who sent it',
    e.source || '|' || e.mailbox || '|' || e.gmail_id || '|' || e.thread_id || '|' || e.from_address || '|' || e.sent_by_email,
    'mingla_send|info@usemingla.com|18c0ffee01|18c0ffee00|info@usemingla.com|m26-growth@usemingla.com');
  perform pg_temp.chk('LOG', 'with its body', (select body_text from public.crm_email_bodies where email_id = v_key), E'Hi Tunde,\n\nYour page is ready.');
  perform pg_temp.chk('LOG', 'its send key is now sent', pg_temp.claim(v_key), 'sent');
  perform pg_temp.chk('LOG', 'and a release no longer frees it', pg_temp.claim(v_key, true) || '|' || pg_temp.claim(v_key), 'released|sent');
  -- gmail-sync then reads the same message from info@'s Sent folder.
  v := pg_temp.ingest('info@usemingla.com', 'Mingla <info@usemingla.com>', '18c0ffee01');
  perform pg_temp.chk('LOG', 'gmail-sync does not log the same sent message again',
    (v::jsonb->>'logged') || '|' || (select count(*) from public.crm_email_log where record_id = pg_temp.id('h1')), '0|1');
  -- A fast push: gmail-sync logs the message first, then the send is logged.
  v := pg_temp.ingest('m26-growth@usemingla.com', 'M26 Growth <m26-growth@usemingla.com>', '18c0ffee02');
  perform pg_temp.chk('LOG', 'set-up: gmail-sync logged it first', v::jsonb->>'logged', '1');
  perform pg_temp.claim(v_key2);
  perform pg_temp.log_(v_key2, 'm26-growth@usemingla.com', '18c0ffee02', '18c0ffee02', 'Follow up');
  perform pg_temp.chk('LOG', 'one row for that message: the tracked send, not the synced copy',
    (select string_agg(x.source || ':' || (x.id = v_key2)::text, ',') from public.crm_email_log x where x.gmail_id = '18c0ffee02'), 'mingla_send:true');
  perform public.forms_record_engagement(v_key2, 'open');
  perform pg_temp.chk('LOG', 'an open on the send lands on its row',
    (select (opened_at is not null)::text from public.crm_email_log where id = v_key2), 'true');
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
  if v_all < 28 then raise exception '#4847 email senders implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 email senders implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 email senders implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
