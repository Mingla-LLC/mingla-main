-- Issue #4794 Phase 2 -- implementor, on the fully replayed PG17 schema.
-- 20290105004794 drops team drafts: the table and every function that only
-- served it.
--
--   D-1  public.team_drafts and the ten dropped functions are gone
--        (team_draft_save, _update, _list, _discard, _restore, _mark_sent,
--        _unsend, _counts, ops_send_draft_waiting, ops_recent_touch_assert),
--        and no function body still names any of them
--   D-2  crm_record_log still logs: a person's touch, and an agent's cold
--        first touch through log_activity
--   D-3  C-2 still holds: an agent's follow-up without confirmed_sent and
--        confirmed_how is needs_a_person and writes nothing; with them it is
--        logged once
--   D-4  ops_my_counts, team_agent_call (get_started, my_day) and
--        team_agent_guide_def still answer, with no draft key or tool
--   G-1..G-3  the migration's guard: run again over a stand-in table and
--        stand-in functions, a waiting draft (G-1) or a draft written after
--        the export (G-2) aborts it and nothing is dropped; a draft written at
--        the export instant and no longer waiting (G-3) lets it drop all
--        eleven objects. G-1 and G-2 print the guard's ERROR on purpose.
--
-- MINGLA-INVARIANT: I-4794-NO-DRAFT-TABLE | issue #4794 | public.team_drafts and the team_draft_* functions are gone; the drop migration aborts and drops nothing while any team_drafts row is waiting or newer than the private export.
--
-- FAILS-ON-REVERT: delete 20290105004794 (D-1 finds the table and functions);
-- delete its guard DO block (G-1 and G-2 find the stand-ins dropped); move the
-- cutoff earlier (G-3 is refused).
--
-- Run from the repository root as supabase_admin. D-1..D-4 roll back; the
-- G checks commit only stand-ins and remove them before the verdict.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists phone text;
alter table auth.users add column if not exists banned_until timestamptz;
alter table auth.users add column if not exists deleted_at timestamptz;
create table if not exists auth.identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  provider text not null,
  identity_data jsonb
);

create temp table t4794d_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into t4794d_people (who, id, email) values
  ('owner',  '47940000-0000-4000-a0d0-000000000001', 'oona.t4794d@test.local'),
  ('growth', '47940000-0000-4000-a0d0-000000000002', 'gia.t4794d@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from t4794d_people;
insert into public.admin_users (email, role, status, accepted_at) values ('oona.t4794d@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('gia.t4794d@test.local', 'growth', 'active', now());

create temp table t4794d_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table t4794d_ids (k text primary key, v text) on commit drop;

create function pg_temp.t_as(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text;
begin
  if p_who <> 'service' then
    select id, email into strict v_id, v_email from t4794d_people where who = p_who;
  end if;
  begin
    if p_who = 'service' then
      set local role service_role;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claim.email', '', true);
      perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
    else
      set local role authenticated;
      perform set_config('request.jwt.claim.sub', v_id::text, true);
      perform set_config('request.jwt.claim.email', v_email, true);
      perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
    end if;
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

create function pg_temp.t_check(p_test text, p_label text, p_got text, p_want text) returns void
language sql as $fn$
  insert into t4794d_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 400), '<null>'), coalesce(p_want, '<null>')))
$fn$;

create function pg_temp.t_like(p_test text, p_label text, p_got text, p_pattern text) returns void
language sql as $fn$
  insert into t4794d_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false),
          format('got %s, want like %s', coalesce(left(p_got, 400), '<null>'), p_pattern))
$fn$;

create function pg_temp.t_get(p text, variadic p_path text[]) returns text
language plpgsql as $fn$
begin
  return p::jsonb #>> p_path;
exception when others then
  return p;
end;
$fn$;

create function pg_temp.t_keep(p_k text, p_v text) returns void
language sql as $fn$ insert into t4794d_ids (k, v) values (p_k, p_v) on conflict (k) do update set v = excluded.v $fn$;
create function pg_temp.t_id(p_k text) returns text
language sql as $fn$ select v from t4794d_ids where k = p_k $fn$;

-- Request rows written so far belong to an earlier, finished request.
create function pg_temp.t_next() returns void
language sql as $fn$
  update public.team_agent_calls set xact_id = '3'::xid8, started_at = started_at - interval '5 minutes' where xact_id <> '3'::xid8
$fn$;

create function pg_temp.t_person(p_who text, p_sql text) returns text
language plpgsql as $fn$ begin perform pg_temp.t_next(); return pg_temp.t_as(p_who, p_sql); end; $fn$;

-- One agent request, the way the edge function makes it.
create function pg_temp.t_gw(p_tool text, p_args text default '{}') returns text
language plpgsql as $fn$
begin
  perform pg_temp.t_next();
  return pg_temp.t_as('service', format('select public.team_agent_call(%L, %L, %L::jsonb, %L)::text',
    encode(sha256(convert_to(pg_temp.t_id('key'), 'UTF8')), 'hex'), p_tool, p_args, 'issue4794d-client/1.0'));
end;
$fn$;

create function pg_temp.t_rec(p_name text, p_rule text default null) returns uuid
language plpgsql as $fn$
declare v_id uuid;
begin
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by,
                                  contact_rule, contact_rule_reason, contact_rule_by, contact_rule_at)
  values ('hosts', p_name, 'contacted', 't4794d-fixture', 't4794d-fixture',
          p_rule, case when p_rule is not null then 'Fixture reason' end,
          case when p_rule is not null then 't4794d-fixture' end, case when p_rule is not null then now() end)
  returning id into v_id;
  -- Already contacted once: a further outbound touch is a follow-up.
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body, occurred_at)
  values (v_id, 'touch', 't4794d-fixture', 'email', 'outbound', 'The first hello', now() - interval '10 days');
  return v_id;
end;
$fn$;

-- One log_activity entry through the gateway: its status, or token/message.
create function pg_temp.t_log(p_entry text, p_key text) returns text
language plpgsql as $fn$
declare v text;
begin
  v := pg_temp.t_gw('log_activity', format('{"entries": [%s], "request_key": "%s"}', p_entry, p_key));
  return coalesce(pg_temp.t_get(v, 'result', 'results', '0', 'error', 'token') || '/' || pg_temp.t_get(v, 'result', 'results', '0', 'error', 'message'),
                  pg_temp.t_get(v, 'result', 'results', '0', 'status'),
                  pg_temp.t_get(v, 'error', 'token'), v);
end;
$fn$;

create function pg_temp.t_rows(p_id uuid) returns text
language sql as $fn$ select count(*)::text from public.crm_activity where record_id = p_id and actor_email <> 't4794d-fixture' $fn$;

do $setup$
declare v text;
begin
  v := pg_temp.t_person('growth', $q$select public.team_agent_key_create('claude')::text$q$);
  perform pg_temp.t_keep('key', v::jsonb ->> 'key');
end;
$setup$;

-- ---------------------------------------------------------------------------
-- D-1: gone
-- ---------------------------------------------------------------------------
do $gone$
declare s text;
begin
  perform pg_temp.t_check('D-1', 'public.team_drafts is gone', coalesce(to_regclass('public.team_drafts')::text, 'gone'), 'gone');
  perform pg_temp.t_check('D-1', 'and so is its row type', coalesce(to_regtype('public.team_drafts')::text, 'gone'), 'gone');
  foreach s in array array['public.team_draft_save(jsonb,text)', 'public.team_draft_update(uuid,jsonb)',
    'public.team_draft_list(jsonb)', 'public.team_draft_discard(uuid[])', 'public.team_draft_restore(uuid)',
    'public.team_draft_mark_sent(uuid,text)', 'public.team_draft_unsend(uuid)', 'public.team_draft_counts()',
    'public.ops_send_draft_waiting(uuid,jsonb)', 'public.ops_recent_touch_assert(uuid,text,text)'] loop
    perform pg_temp.t_check('D-1', s || ' is gone', coalesce(to_regprocedure(s)::text, 'gone'), 'gone');
  end loop;
  perform pg_temp.t_check('D-1', 'no team_draft_* function of any signature is left',
    (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like 'team\_draft\_%'), '0');
  perform pg_temp.t_check('D-1', 'no function body names the table or a dropped function',
    (select coalesce(string_agg(n.nspname || '.' || p.proname, ',' order by 1), 'none') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname not in ('pg_catalog', 'information_schema')
        and p.prosrc ~ '(team_drafts|team_draft_(save|update|list|discard|restore|mark_sent|unsend|counts)|ops_send_draft_waiting|ops_recent_touch_assert)'),
    'none');
end;
$gone$;

-- ---------------------------------------------------------------------------
-- D-2, D-3: crm_record_log
-- ---------------------------------------------------------------------------
do $log$
declare v text; v_id uuid; e text;
begin
  -- D-2: a person logs a touch directly.
  v_id := pg_temp.t_rec('T4794D Person Host');
  v := pg_temp.t_person('growth', format($q$select public.crm_record_log(%L, '{"kind": "touch", "channel": "email", "direction": "outbound", "body": "Sent by me"}', 't4794d-0001')::text$q$, v_id));
  perform pg_temp.t_check('D-2', 'a person''s touch is logged', (v::jsonb #>> '{activity,body}') || '/' || coalesce(v::jsonb #>> '{activity,via}', 'none'), 'Sent by me/none');

  -- D-2: an agent's cold first touch on a record never contacted.
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by)
  values ('hosts', 'T4794D Cold Host', 'prospect', 't4794d-fixture', 't4794d-fixture') returning id into v_id;
  perform pg_temp.t_check('D-2', 'an agent''s cold first touch is logged',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hello for the first time"}', v_id), 't4794d-0002'), 'logged');
  perform pg_temp.t_check('D-2', 'as the key''s person, via the agent',
    (select string_agg(via || '/' || actor_email, ',') from public.crm_activity where record_id = v_id), 'claude/gia.t4794d@test.local');

  -- D-3: C-2 on an already-contacted record.
  v_id := pg_temp.t_rec('T4794D Follow Up Host');
  e := format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Checking in"}', v_id);
  perform pg_temp.t_like('D-3', 'a follow-up without the confirmation is needs_a_person', pg_temp.t_log(e, 't4794d-0003'), 'needs_a_person/%');
  perform pg_temp.t_like('D-3', 'confirmed_sent without confirmed_how is refused',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Checking in", "confirmed_sent": true}', v_id), 't4794d-0004'),
    'invalid_confirmation/%');
  perform pg_temp.t_check('D-3', 'and neither wrote a row', pg_temp.t_rows(v_id), '0');
  perform pg_temp.t_check('D-3', 'with confirmed_sent and confirmed_how it is logged',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Checking in", "confirmed_sent": true, "confirmed_how": "person_told_me"}', v_id), 't4794d-0005'),
    'logged');
  perform pg_temp.t_check('D-3', 'once', pg_temp.t_rows(v_id), '1');
end;
$log$;

-- ---------------------------------------------------------------------------
-- D-4: the shared readers still answer
-- ---------------------------------------------------------------------------
do $read$
declare v text;
begin
  v := pg_temp.t_person('owner', 'select public.ops_my_counts(null)::text');
  perform pg_temp.t_check('D-4', 'ops_my_counts answers, with no draft key',
    (v not like 'ERR:%')::text || '/' || (v::jsonb ? 'needs_person_mine')::text || '/' || (v ~ 'draft')::text, 'true/true/false');
  v := pg_temp.t_gw('get_started');
  perform pg_temp.t_check('D-4', 'team_agent_call get_started answers', pg_temp.t_get(v, 'ok'), 'true');
  perform pg_temp.t_check('D-4', 'and names no draft tool', ((v::jsonb -> 'result')::text ~ '(save_drafts|update_draft|list_drafts|withdraw_drafts)')::text, 'false');
  v := pg_temp.t_gw('my_day');
  perform pg_temp.t_check('D-4', 'team_agent_call my_day answers with no drafts_waiting',
    pg_temp.t_get(v, 'ok') || '/' || ((v::jsonb -> 'result') ? 'drafts_waiting')::text, 'true/false');
  v := pg_temp.t_gw('save_drafts', '{"drafts": [], "request_key": "t4794d-0006"}');
  perform pg_temp.t_check('D-4', 'save_drafts is still unknown_tool', pg_temp.t_get(v, 'error', 'token'), 'unknown_tool');
  perform pg_temp.t_check('D-4', 'team_agent_guide_def answers and names no draft tool',
    (public.team_agent_guide_def() is not null)::text || '/' || (public.team_agent_guide_def()::text ~ '(save_drafts|update_draft|list_drafts|withdraw_drafts)')::text,
    'true/false');
end;
$read$;

select count(*) as t_total, count(*) filter (where not ok) as t_failed,
       coalesce(string_agg(test || ' ' || label || ' [' || detail || ']', E'\n' order by seq) filter (where not ok), 'none') as t_failures
  from t4794d_results \gset
rollback;

-- ---------------------------------------------------------------------------
-- G-1..G-3: the guard. The migration is run again over committed stand-ins of
-- the table and the ten functions. Everything below is removed before the
-- verdict, whatever happens.
-- ---------------------------------------------------------------------------
create temp table t4794d_guard (seq serial primary key, test text, label text, ok boolean, detail text);

create function pg_temp.g_check(p_test text, p_label text, p_got text, p_want text) returns void
language sql as $fn$
  insert into t4794d_guard (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want, format('got %s, want %s', coalesce(p_got, '<null>'), coalesce(p_want, '<null>')))
$fn$;

-- How many of the eleven stand-ins exist.
create function pg_temp.g_left() returns text
language sql as $fn$
  select ((to_regclass('public.team_drafts') is not null)::int
    + (select count(*) from unnest(array['public.team_draft_save(jsonb,text)', 'public.team_draft_update(uuid,jsonb)',
        'public.team_draft_list(jsonb)', 'public.team_draft_discard(uuid[])', 'public.team_draft_restore(uuid)',
        'public.team_draft_mark_sent(uuid,text)', 'public.team_draft_unsend(uuid)', 'public.team_draft_counts()',
        'public.ops_send_draft_waiting(uuid,jsonb)', 'public.ops_recent_touch_assert(uuid,text,text)']) s
       where to_regprocedure(s) is not null))::text
$fn$;

-- The stand-in table's row count, or 'gone' when the table was dropped.
create function pg_temp.g_rows() returns text
language plpgsql as $fn$
declare v bigint;
begin
  if to_regclass('public.team_drafts') is null then return 'gone'; end if;
  execute 'select count(*) from public.team_drafts' into v;
  return v::text;
end;
$fn$;

create function pg_temp.g_standins(p_state text, p_created timestamptz) returns void
language plpgsql as $fn$
begin
  create table public.team_drafts (id uuid primary key default gen_random_uuid(), state text not null, created_at timestamptz not null);
  insert into public.team_drafts (state, created_at) values ('sent', timestamptz '2026-11-20 10:00+00'), (p_state, p_created);
  create function public.team_draft_save(jsonb, text) returns void language sql as '';
  create function public.team_draft_update(uuid, jsonb) returns void language sql as '';
  create function public.team_draft_list(jsonb) returns void language sql as '';
  create function public.team_draft_discard(uuid[]) returns void language sql as '';
  create function public.team_draft_restore(uuid) returns void language sql as '';
  create function public.team_draft_mark_sent(uuid, text) returns void language sql as '';
  create function public.team_draft_unsend(uuid) returns void language sql as '';
  create function public.team_draft_counts() returns void language sql as '';
  create function public.ops_send_draft_waiting(uuid, jsonb) returns void language sql as '';
  create function public.ops_recent_touch_assert(uuid, text, text) returns void language sql as '';
end;
$fn$;

create function pg_temp.g_cleanup() returns void
language plpgsql as $fn$
begin
  drop function if exists public.team_draft_save(jsonb, text);
  drop function if exists public.team_draft_update(uuid, jsonb);
  drop function if exists public.team_draft_list(jsonb);
  drop function if exists public.team_draft_discard(uuid[]);
  drop function if exists public.team_draft_restore(uuid);
  drop function if exists public.team_draft_mark_sent(uuid, text);
  drop function if exists public.team_draft_unsend(uuid);
  drop function if exists public.team_draft_counts();
  drop function if exists public.ops_send_draft_waiting(uuid, jsonb);
  drop function if exists public.ops_recent_touch_assert(uuid, text, text);
  drop table if exists public.team_drafts;
end;
$fn$;

\echo 'ISSUE-4794 DROP TEAM DRAFTS: G-1 and G-2 expect the guard to abort the migration; the ERROR lines below are part of the test.'

-- G-1: a waiting draft written before the export.
select pg_temp.g_standins('waiting', timestamptz '2026-12-01 09:00+00');
\set ON_ERROR_STOP off
\ir ../20290105004794_issue_4794_drop_team_drafts.sql
\set ON_ERROR_STOP on
select pg_temp.g_check('G-1', 'a waiting draft aborts the migration: all eleven objects are still there', pg_temp.g_left(), '11');
select pg_temp.g_check('G-1', 'and both rows are kept', pg_temp.g_rows(), '2');
select pg_temp.g_cleanup();

-- G-2: a sent draft written one second after the export.
select pg_temp.g_standins('sent', timestamptz '2026-12-06 18:45:36+00');
\set ON_ERROR_STOP off
\ir ../20290105004794_issue_4794_drop_team_drafts.sql
\set ON_ERROR_STOP on
select pg_temp.g_check('G-2', 'a draft newer than the export aborts the migration too', pg_temp.g_left(), '11');
select pg_temp.g_cleanup();

-- G-3: a discarded draft written at the export instant: the drop goes ahead.
select pg_temp.g_standins('discarded', timestamptz '2026-12-06 18:45:35+00');
\ir ../20290105004794_issue_4794_drop_team_drafts.sql
select pg_temp.g_check('G-3', 'with nothing waiting and nothing newer, all eleven objects are dropped', pg_temp.g_left(), '0');
select pg_temp.g_cleanup();

select count(*) as g_total, count(*) filter (where not ok) as g_failed,
       coalesce(string_agg(test || ' ' || label || ' [' || detail || ']', E'\n' order by seq) filter (where not ok), 'none') as g_failures
  from t4794d_guard \gset
drop table t4794d_guard;

select (:t_total < 26 or :t_failed > 0 or :g_total <> 4 or :g_failed > 0) as t_bad \gset
\if :t_bad
  \echo 'ISSUE-4794 DROP TEAM DRAFTS FAILED:' :t_failed 'of' :t_total ', guard' :g_failed 'of' :g_total
  \echo :t_failures
  \echo :g_failures
  do $$ begin raise exception 'ISSUE-4794 DROP TEAM DRAFTS FAIL'; end $$;
\endif
\echo 'ISSUE-4794 DROP TEAM DRAFTS PASS:' :t_total 'checks and' :g_total 'guard checks, 0 failed'
