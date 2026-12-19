-- Issue #4943 (chat list): public.my_unread_counts() -- implementor suite. Everything rolls back.
--
-- MINGLA-INVARIANT: I-4943-MY-UNREAD-COUNTS | issue #4943 | my_unread_counts() returns, for auth.uid() only, the same per-conversation unread counts the old row-security read of messages (sender not me or NULL, not deleted, no message_reads row of mine) produced; nobody else's conversations; zero rows without a user; anon cannot execute it.
--
--   PARITY     for four users (a participant, a brand team member who is not a participant of the
--              brand group chat, a signed-in stranger who is in one other chat, and the other side of
--              the direct chat), the RPC equals the old messages read run under row security as that
--              user, conversation by conversation.
--   RULES      explicit counts for the participant: a read message, my own message, a deleted
--              message, a message hidden for me, one at/before my cleared_at, one before my
--              history_visible_from and an internal support note never count; a system message
--              (sender NULL) does.
--   ISOLATION  the participant gets no row for a chat they are not in, nor for a brand chat of a
--              brand they are not on; the brand member sees the brand chat; no user id = zero rows.
--   ANON/SHAPE anon and PUBLIC hold no EXECUTE; SECURITY DEFINER, STABLE, search_path pinned.
--
-- FAILS-ON-REVERT: drop any restrictive rule and RULES fails; drop the brand-group path and the
-- brand member PARITY fails; drop the caller scoping and ISOLATION fails.

\set ON_ERROR_STOP on
begin;

set local session_replication_role = replica;
insert into auth.users (id, email) values
  ('49431000-0000-4000-8000-000000000001', 'issue4943-me@mingla.test'),
  ('49431000-0000-4000-8000-000000000002', 'issue4943-friend@mingla.test'),
  ('49431000-0000-4000-8000-000000000003', 'issue4943-team@mingla.test'),
  ('49431000-0000-4000-8000-000000000004', 'issue4943-stranger@mingla.test'),
  ('49431000-0000-4000-8000-000000000005', 'issue4943-brandowner@mingla.test');
insert into public.creator_accounts (id) values ('49431000-0000-4000-8000-000000000005');
insert into public.brands (id, account_id, name, slug, default_currency, pricing_currency, payment_provider, payment_country) values
  ('49431000-0000-4000-8100-000000000001', '49431000-0000-4000-8000-000000000005', 'Harmattan Club chat test', 'issue-4943-chat-harmattan', 'GBP', 'GBP', 'stripe', 'GB');
insert into public.brand_team_members (brand_id, user_id, role, accepted_at) values
  ('49431000-0000-4000-8100-000000000001', '49431000-0000-4000-8000-000000000003', 'event_manager', now());

insert into public.conversations (id, type, name, linked_entity_type, brand_id, is_enabled, created_by) values
  ('49431000-0000-4000-8200-000000000001', 'direct', null,            'direct', null, true, '49431000-0000-4000-8000-000000000001'),
  ('49431000-0000-4000-8200-000000000002', 'group',  'Weekend plans', 'direct', null, true, '49431000-0000-4000-8000-000000000002'),
  ('49431000-0000-4000-8200-000000000003', 'direct', null,            'direct', null, true, '49431000-0000-4000-8000-000000000002'),
  ('49431000-0000-4000-8200-000000000004', 'group',  'Harmattan team','brand',  '49431000-0000-4000-8100-000000000001', true, '49431000-0000-4000-8000-000000000005');
insert into public.conversation_participants (conversation_id, user_id, history_visible_from) values
  ('49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000001', null),
  ('49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000002', null),
  ('49431000-0000-4000-8200-000000000002', '49431000-0000-4000-8000-000000000001', '2026-12-10 00:00:00+00'),
  ('49431000-0000-4000-8200-000000000002', '49431000-0000-4000-8000-000000000002', null),
  ('49431000-0000-4000-8200-000000000003', '49431000-0000-4000-8000-000000000002', null),
  ('49431000-0000-4000-8200-000000000003', '49431000-0000-4000-8000-000000000004', null);

insert into public.messages (id, conversation_id, sender_id, content, message_type, created_at, deleted_at, is_internal) values
  -- C1 (me + friend)
  ('49431000-0000-4000-8300-000000000001', '49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000002', 'unread', 'text', '2026-12-12 10:00:00+00', null, false),
  ('49431000-0000-4000-8300-000000000002', '49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000002', 'read', 'text', '2026-12-12 10:01:00+00', null, false),
  ('49431000-0000-4000-8300-000000000003', '49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000001', 'mine', 'text', '2026-12-12 10:02:00+00', null, false),
  ('49431000-0000-4000-8300-000000000004', '49431000-0000-4000-8200-000000000001', null, 'system line', 'system', '2026-12-12 10:03:00+00', null, false),
  ('49431000-0000-4000-8300-000000000005', '49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000002', 'deleted', 'text', '2026-12-12 10:04:00+00', '2026-12-12 10:05:00+00', false),
  ('49431000-0000-4000-8300-000000000006', '49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000002', 'hidden for me', 'text', '2026-12-12 10:06:00+00', null, false),
  ('49431000-0000-4000-8300-000000000007', '49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000002', 'before clear', 'text', '2026-12-11 09:00:00+00', null, false),
  ('49431000-0000-4000-8300-000000000008', '49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000002', 'internal note', 'text', '2026-12-12 10:07:00+00', null, true),
  -- C2 (group, my history starts 10 Dec)
  ('49431000-0000-4000-8300-000000000009', '49431000-0000-4000-8200-000000000002', '49431000-0000-4000-8000-000000000002', 'before I joined', 'text', '2026-12-09 10:00:00+00', null, false),
  ('49431000-0000-4000-8300-000000000010', '49431000-0000-4000-8200-000000000002', '49431000-0000-4000-8000-000000000002', 'after I joined', 'text', '2026-12-11 10:00:00+00', null, false),
  -- C3 (friend + stranger; not mine)
  ('49431000-0000-4000-8300-000000000011', '49431000-0000-4000-8200-000000000003', '49431000-0000-4000-8000-000000000002', 'not for me', 'text', '2026-12-12 10:00:00+00', null, false),
  -- C4 (brand team chat; the team member is not a participant row)
  ('49431000-0000-4000-8300-000000000012', '49431000-0000-4000-8200-000000000004', '49431000-0000-4000-8000-000000000005', 'team update', 'text', '2026-12-12 10:00:00+00', null, false),
  ('49431000-0000-4000-8300-000000000013', '49431000-0000-4000-8200-000000000004', '49431000-0000-4000-8000-000000000005', 'team update 2', 'text', '2026-12-12 11:00:00+00', null, false);
insert into public.message_reads (message_id, user_id) values
  ('49431000-0000-4000-8300-000000000002', '49431000-0000-4000-8000-000000000001'),
  ('49431000-0000-4000-8300-000000000012', '49431000-0000-4000-8000-000000000003'),
  -- someone else's read of my unread message must not hide it from me
  ('49431000-0000-4000-8300-000000000001', '49431000-0000-4000-8000-000000000004');
insert into public.message_hidden_for (user_id, message_id) values
  ('49431000-0000-4000-8000-000000000001', '49431000-0000-4000-8300-000000000006');
insert into public.conversation_participant_lifecycle (conversation_id, user_id, cleared_at) values
  ('49431000-0000-4000-8200-000000000001', '49431000-0000-4000-8000-000000000001', '2026-12-11 12:00:00+00');
set local session_replication_role = origin;

create temp table t4943_unread (who text, kind text, conversation_id uuid, n bigint) on commit drop;
grant all on t4943_unread to authenticated;

create function pg_temp.unread_as(p_who text, p_user uuid) returns void
language plpgsql as $fn$
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims',
    case when p_user is null then '{"role":"authenticated"}'
         else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
  -- The OLD read: messages under row security, the anti-join against MY reads only.
  insert into t4943_unread
    select p_who, 'legacy', m.conversation_id, count(*)
    from public.messages m
    where (m.sender_id <> auth.uid() or m.sender_id is null)
      and m.deleted_at is null
      and not exists (select 1 from public.message_reads r where r.message_id = m.id and r.user_id = auth.uid())
    group by m.conversation_id;
  insert into t4943_unread
    select p_who, 'rpc', u.conversation_id, u.unread_count from public.my_unread_counts() u;
  reset role;
end;
$fn$;

select pg_temp.unread_as('me',       '49431000-0000-4000-8000-000000000001');
select pg_temp.unread_as('friend',   '49431000-0000-4000-8000-000000000002');
select pg_temp.unread_as('team',     '49431000-0000-4000-8000-000000000003');
select pg_temp.unread_as('stranger', '49431000-0000-4000-8000-000000000004');
select pg_temp.unread_as('nouser',   null);

do $test$
declare
  v_who text;
  v_diff int;
  v_n bigint;
begin
  -- PARITY: same (conversation, count) set as the old read, per user.
  foreach v_who in array array['me', 'friend', 'team', 'stranger', 'nouser'] loop
    select count(*) into v_diff from (
      (select conversation_id, n from t4943_unread where who = v_who and kind = 'legacy'
       except all
       select conversation_id, n from t4943_unread where who = v_who and kind = 'rpc')
      union all
      (select conversation_id, n from t4943_unread where who = v_who and kind = 'rpc'
       except all
       select conversation_id, n from t4943_unread where who = v_who and kind = 'legacy')
    ) d;
    if v_diff <> 0 then
      raise exception 'PARITY %: RPC differs from the row-security read in % rows', v_who, v_diff;
    end if;
  end loop;

  -- RULES (me): C1 counts only m1 (unread) and m4 (system); C2 counts only m10.
  select n into v_n from t4943_unread where who = 'me' and kind = 'rpc'
    and conversation_id = '49431000-0000-4000-8200-000000000001';
  if v_n is distinct from 2 then raise exception 'RULES me: C1 should be 2, got %', v_n; end if;
  select n into v_n from t4943_unread where who = 'me' and kind = 'rpc'
    and conversation_id = '49431000-0000-4000-8200-000000000002';
  if v_n is distinct from 1 then raise exception 'RULES me: C2 should be 1, got %', v_n; end if;
  if (select count(*) from t4943_unread where who = 'me' and kind = 'rpc') <> 2 then
    raise exception 'RULES me: expected exactly 2 conversations';
  end if;

  -- ISOLATION
  if exists (select 1 from t4943_unread where who = 'me' and kind = 'rpc'
             and conversation_id in ('49431000-0000-4000-8200-000000000003', '49431000-0000-4000-8200-000000000004')) then
    raise exception 'ISOLATION me: a chat I am not in leaked';
  end if;
  select n into v_n from t4943_unread where who = 'team' and kind = 'rpc'
    and conversation_id = '49431000-0000-4000-8200-000000000004';
  if v_n is distinct from 1 then raise exception 'ISOLATION team: brand chat should count 1 (one read), got %', v_n; end if;
  if (select count(*) from t4943_unread where who = 'team' and kind = 'rpc') <> 1 then
    raise exception 'ISOLATION team: only the brand chat';
  end if;
  select n into v_n from t4943_unread where who = 'stranger' and kind = 'rpc'
    and conversation_id = '49431000-0000-4000-8200-000000000003';
  if v_n is distinct from 1 or (select count(*) from t4943_unread where who = 'stranger' and kind = 'rpc') <> 1 then
    raise exception 'ISOLATION stranger: only their own chat C3 (1)';
  end if;
  if exists (select 1 from t4943_unread where who = 'nouser') then
    raise exception 'ISOLATION nouser: rows without a user id';
  end if;

  -- ANON / SHAPE
  if has_function_privilege('anon', 'public.my_unread_counts()', 'execute') then
    raise exception 'ANON: anon holds EXECUTE on my_unread_counts';
  end if;
  if has_function_privilege('public', 'public.my_unread_counts()', 'execute') then
    raise exception 'ANON: PUBLIC holds EXECUTE on my_unread_counts';
  end if;
  if not has_function_privilege('authenticated', 'public.my_unread_counts()', 'execute') then
    raise exception 'SHAPE: authenticated lacks EXECUTE';
  end if;
  if not exists (
    select 1 from pg_proc p
    where p.oid = 'public.my_unread_counts()'::regprocedure
      and p.prosecdef and p.provolatile = 's'
      and p.proconfig @> array['search_path=public, pg_temp']
  ) then
    raise exception 'SHAPE: not SECURITY DEFINER / STABLE / pinned search_path';
  end if;
  raise notice '#4943 my_unread_counts: PARITY, RULES, ISOLATION, ANON, SHAPE all pass';
end;
$test$;

rollback;
