-- Issue #4943 step B, slice B14: who may join and send on the private topics that replaced the
-- public channels. Runs on the fully replayed PG17 schema, from the repository root.
--
-- MINGLA-INVARIANT: I-4943-ROOM-MEMBERS-ONLY | issue #4943 | chat:<id> admits only that chat's participants, brand-group-live:<id> only those who can open the group, support-room:<id> only support staff; anon joins nothing, and nobody can send on feed:.
--
-- FAILS-ON-REVERT: without 20290318104943 the \ir fails; drop any one policy and its ROOM, FEED or
-- TYPING rows fail.
\set ON_ERROR_STOP on

create temp table b14_stub (stubbed boolean not null);
do $s$
begin
  -- Bare CI Postgres has no realtime.messages (the Realtime server creates it). Removed at the end.
  if to_regclass('realtime.messages') is null then
    create schema if not exists realtime;
    create table realtime.messages (
      id uuid not null default gen_random_uuid(), topic text not null, extension text not null,
      payload jsonb, event text, private boolean default false,
      updated_at timestamp not null default now(), inserted_at timestamp not null default now());
    grant usage on schema realtime to anon, authenticated;
    grant select, insert on realtime.messages to anon, authenticated;
    alter table realtime.messages enable row level security;
    insert into b14_stub values (true);
  end if;
end
$s$;

\ir ../20290315154943_issue_4943_b13_chat_broadcast.sql
\ir ../20290318104943_issue_4943_b14_private_topics.sql

begin;
select set_config('mingla.chat_broadcast', 'off', true);
delete from realtime.messages;

create temp table ids (who text primary key, id uuid not null) on commit drop;
insert into ids values
  ('guest', '49430000-0000-4000-b014-000000000001'), ('other', '49430000-0000-4000-b014-000000000002'),
  ('team', '49430000-0000-4000-b014-000000000003'), ('staff', '49430000-0000-4000-b014-000000000004'),
  ('left', '49430000-0000-4000-b014-000000000005'), ('stranger', '49430000-0000-4000-b014-000000000006'),
  ('brand', '49430000-0000-4000-b014-0000000000b1'), ('event', '49430000-0000-4000-b014-0000000000e1'),
  ('chat', '49430000-0000-4000-b014-0000000000c1'), ('group', '49430000-0000-4000-b014-0000000000c2'),
  ('support', '49430000-0000-4000-b014-0000000000c3');
create function pg_temp.i(p text) returns uuid language sql as $f$ select id from ids where who = p $f$;

insert into auth.users (id, email)
  select id, who || '.b14p4943@test.local' from ids where who in ('guest','other','team','staff','left','stranger');
insert into public.admin_users (email, status) values ('staff.b14p4943@test.local', 'active');

-- Only the rows the policies read matter here: skip the product triggers and foreign keys.
set local session_replication_role = replica;
insert into public.brands (id, account_id, name, slug) values (pg_temp.i('brand'), pg_temp.i('team'), 'B14 brand', 'b14p-4943');
insert into public.events (id, brand_id, created_by, title, slug) values (pg_temp.i('event'), pg_temp.i('brand'), pg_temp.i('team'), 'B14 event', 'b14p-4943');
insert into public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at, removed_at) values
  (pg_temp.i('brand'), pg_temp.i('team'), 'event_manager', now(), now(), null),
  (pg_temp.i('brand'), pg_temp.i('left'), 'event_manager', now(), now(), now());
insert into public.conversations (id, type, name, created_by, linked_entity_type, event_id, brand_id, is_enabled) values
  (pg_temp.i('chat'), 'group', 'B14 room', pg_temp.i('team'), 'event', pg_temp.i('event'), null, true),
  (pg_temp.i('group'), 'group', 'B14 room', pg_temp.i('team'), 'brand', null, pg_temp.i('brand'), true),
  (pg_temp.i('support'), 'group', 'B14 room', pg_temp.i('guest'), 'support', null, null, true);
insert into public.conversation_participants (conversation_id, user_id) values
  (pg_temp.i('chat'), pg_temp.i('guest')), (pg_temp.i('chat'), pg_temp.i('other')), (pg_temp.i('support'), pg_temp.i('guest'));
set local session_replication_role = origin;

-- What one person gets on one topic: r = may receive, s = may send (as Realtime checks a join).
create function pg_temp.access(p_who text, p_topic text, p_ext text default 'broadcast') returns text
language plpgsql as $f$
declare v_out text := ''; v_role text := case when p_who is null then 'anon' else 'authenticated' end;
begin
  delete from realtime.messages;
  insert into realtime.messages (topic, extension, payload, event, private) values (p_topic, p_ext, '{}', 'x', true);
  perform set_config('request.jwt.claims', case when p_who is null then '{"role":"anon"}'
    else jsonb_build_object('sub', pg_temp.i(p_who), 'role', 'authenticated')::text end, true);
  execute 'set local role ' || v_role;
  begin
    if exists (select 1 from realtime.messages m where m.topic = p_topic) then v_out := 'r'; end if;
  exception when insufficient_privilege then null; end;
  begin
    insert into realtime.messages (topic, extension, private) values (p_topic, p_ext, true);
    v_out := v_out || 's';
  exception when insufficient_privilege then null; end;
  reset role;
  return coalesce(nullif(v_out, ''), '-');
end;
$f$;

do $t$
declare
  r record; v_got text; v_bad int := 0;
  chat text := 'chat:' || pg_temp.i('chat'); grp text := 'brand-group-live:' || pg_temp.i('group');
  sup text := 'support-room:' || pg_temp.i('support'); typ text := 'typing:' || pg_temp.i('chat');
begin
  for r in select * from (values
    ('ROOM', 'guest', chat, 'broadcast', 'rs'), ('ROOM', 'other', chat, 'broadcast', 'rs'),
    ('ROOM', 'team', chat, 'broadcast', '-'), ('ROOM', 'stranger', chat, 'broadcast', '-'), ('ROOM', null, chat, 'broadcast', '-'),
    ('ROOM', 'team', grp, 'broadcast', 'rs'), ('ROOM', 'staff', grp, 'broadcast', 'rs'),
    ('ROOM', 'left', grp, 'broadcast', '-'), ('ROOM', 'guest', grp, 'broadcast', '-'), ('ROOM', null, grp, 'broadcast', '-'),
    ('ROOM', 'staff', sup, 'presence', 'rs'), ('ROOM', 'staff', sup, 'broadcast', 'rs'),
    ('ROOM', 'guest', sup, 'presence', '-'), ('ROOM', 'team', sup, 'presence', '-'), ('ROOM', null, sup, 'presence', '-'),
    ('ROOM', 'staff', 'support-room:' || pg_temp.i('chat'), 'presence', '-'),
    ('ROOM', 'guest', chat || 'x', 'broadcast', '-'), ('ROOM', 'guest', upper(chat), 'broadcast', '-'), ('ROOM', 'guest', 'chat:', 'broadcast', '-'),
    ('ROOM', 'guest', 'presence:' || pg_temp.i('chat'), 'broadcast', '-'),
    ('FEED', 'stranger', 'feed:venue-orders:1', 'broadcast', 'r'), ('FEED', null, 'feed:venue-orders:1', 'broadcast', '-'),
    ('FEED', 'stranger', 'feed:venue-orders:1', 'presence', '-'), ('FEED', 'stranger', 'xfeed:1', 'broadcast', '-'),
    ('TYPING', 'guest', typ, 'broadcast', 'rs'), ('TYPING', 'team', typ, 'broadcast', 'r'),
    ('TYPING', 'left', typ, 'broadcast', '-'), ('TYPING', 'stranger', typ, 'broadcast', '-'), ('TYPING', null, typ, 'broadcast', '-'),
    ('TYPING', 'team', 'typing:' || pg_temp.i('support'), 'broadcast', '-'),
    ('SERVER', 'team', 'conv:' || pg_temp.i('chat'), 'broadcast', '-'), ('SERVER', 'guest', 'conv:' || pg_temp.i('chat'), 'broadcast', 'r'),
    ('SERVER', 'stranger', 'user:' || pg_temp.i('guest'), 'broadcast', '-')
  ) t(test, who, topic, ext, want) loop
    v_got := pg_temp.access(r.who, r.topic, r.ext);
    if v_got is distinct from r.want then v_bad := v_bad + 1; end if;
    raise notice '% % % on % (%): got %, want %', case when v_got = r.want then 'PASS' else 'FAIL' end,
      r.test, coalesce(r.who, 'anon'), r.topic, r.ext, v_got, r.want;
  end loop;
  if has_function_privilege('anon', 'public.realtime_live_room_can_join(text)', 'execute')
     or has_function_privilege('anon', 'public.realtime_typing_topic_team_can_receive(text)', 'execute') then
    v_bad := v_bad + 1; raise notice 'FAIL CONF anon may call a policy helper';
  end if;
  if v_bad > 0 then raise exception 'b14 private topics: % check(s) failed', v_bad; end if;
  raise notice 'b14 private topics: all checks passed';
end;
$t$;
rollback;

do $s$
begin
  if exists (select 1 from pg_temp.b14_stub) then
    drop table realtime.messages;
  end if;
end
$s$;
