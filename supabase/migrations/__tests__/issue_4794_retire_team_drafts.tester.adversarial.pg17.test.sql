-- Issue #4794 Phase 1 -- tester, adversarial, on the fully replayed PG17 schema.
-- A different angle from the implementor's happy suite: the confirmed-send
-- door (C-2) under type confusion, padding, batches, replays, audit leaks and
-- neighbouring tool paths; and (since Phase 2, 20290105004794) that the
-- team_draft_* functions are gone while every draft tool name stays refused.
--
--   A1  confirmed_sent that is not JSON true ("true", 1, [true], {}, "TRUE") is
--       refused invalid_confirmation and writes nothing
--   A2  confirmed_how that is not exactly person_told_me / seen_sent (case,
--       array, empty, missing confirmed_sent, confirmed_sent null) is refused
--   A3  seen_sent with an empty or blank message_ref is never logged (D-1)
--   A4  a malformed confirmation on a Do not contact record still writes
--       nothing; a confirmed seen_sent on a record sharing a phone with a
--       Warm intro only record is refused warm_intro_only
--   A5  in one log_activity batch, a confirmed follow-up does not lend its
--       confirmation to the unconfirmed one beside it
--   A6  a cold first touch is still the agent's without any flag; the next
--       one without the flag is needs_a_person
--   A7  no crm.log_add audit row ever carries the message text or message_ref
--   A8  the same request_key with a different confirmed_how is
--       request_key_reused and writes nothing more
--   A9  a person (no agent) is still not held to the agent gate
--   A10 upsert_record's touch on an already-contacted record without the flag
--       is still needs_a_person
--   A11 [TEST-MOD #4794] Phase 2 dropped them: team_draft_counts /
--       team_draft_list no longer exist for a signed-in teammate (42883);
--       every draft tool name, in any case, is unknown_tool at the gateway
--
-- FAILS-ON-REVERT: run without the #4794 migration (A1, A2, A3 get
-- unknown_field, not invalid_confirmation; A11 save_drafts is a real tool);
-- or loosen the JSON-true check in crm_record_log to a text compare
-- (p_entry->>'confirmed_sent' = 'true') and A1 logs the string "true".
--
-- Run from the repository root as supabase_admin. Everything is rolled back.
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

create temp table t4794_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into t4794_people (who, id, email) values
  ('owner',  '47940000-0000-4000-a000-000000000001', 'oona.t4794@test.local'),
  ('growth', '47940000-0000-4000-a000-000000000002', 'gia.t4794@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from t4794_people;
insert into public.admin_users (email, role, status, accepted_at) values ('oona.t4794@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('gia.t4794@test.local', 'growth', 'active', now());

create temp table t4794_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table t4794_ids (k text primary key, v text) on commit drop;

create function pg_temp.t_as(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text;
begin
  if p_who <> 'service' then
    select id, email into strict v_id, v_email from t4794_people where who = p_who;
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
  insert into t4794_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 400), '<null>'), coalesce(p_want, '<null>')))
$fn$;

create function pg_temp.t_like(p_test text, p_label text, p_got text, p_pattern text) returns void
language sql as $fn$
  insert into t4794_results (test, label, ok, detail)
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
language sql as $fn$ insert into t4794_ids (k, v) values (p_k, p_v) on conflict (k) do update set v = excluded.v $fn$;
create function pg_temp.t_id(p_k text) returns text
language sql as $fn$ select v from t4794_ids where k = p_k $fn$;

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
    encode(sha256(convert_to(pg_temp.t_id('key'), 'UTF8')), 'hex'), p_tool, p_args, 'issue4794-client/1.0'));
end;
$fn$;

create function pg_temp.t_rec(p_name text, p_rule text default null) returns uuid
language plpgsql as $fn$
declare v_id uuid;
begin
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by,
                                  contact_rule, contact_rule_reason, contact_rule_by, contact_rule_at)
  values ('hosts', p_name, 'contacted', 't4794-fixture', 't4794-fixture',
          p_rule, case when p_rule is not null then 'Fixture reason' end,
          case when p_rule is not null then 't4794-fixture' end, case when p_rule is not null then now() end)
  returning id into v_id;
  -- Already contacted once: a further outbound touch is a follow-up.
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body, occurred_at)
  values (v_id, 'touch', 't4794-fixture', 'email', 'outbound', 'The first hello', now() - interval '10 days');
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
language sql as $fn$ select count(*)::text from public.crm_activity where record_id = p_id and actor_email <> 't4794-fixture' $fn$;

do $setup$
declare v text;
begin
  v := pg_temp.t_person('growth', $q$select public.team_agent_key_create('claude')::text$q$);
  perform pg_temp.t_keep('key', v::jsonb ->> 'key');
end;
$setup$;

create function pg_temp.t_status(v text) returns text
language sql as $fn$
  select coalesce(pg_temp.t_get(v, 'result', 'results', '0', 'error', 'token'),
                  pg_temp.t_get(v, 'result', 'results', '0', 'status'),
                  pg_temp.t_get(v, 'error', 'token'), v)
$fn$;

do $adv$
declare v text; v_id uuid; v_id2 uuid; v_other uuid; e text; i int := 0;
begin
  -- A1: type confusion on confirmed_sent.
  v_id := pg_temp.t_rec('T4794A Type Host');
  foreach e in array array['"true"', '1', '[true]', '{"v": true}', '"TRUE"'] loop
    i := i + 1;
    perform pg_temp.t_like('A1', 'confirmed_sent ' || e || ' is refused',
      pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Following up", "confirmed_sent": %s, "confirmed_how": "person_told_me"}', v_id, e),
                    't4794a-a1-' || i), 'invalid_confirmation/%');
  end loop;
  perform pg_temp.t_check('A1', 'none of them wrote a row', pg_temp.t_rows(v_id), '0');

  -- A2: confirmed_how variants.
  i := 0;
  foreach e in array array[
    '"confirmed_sent": true, "confirmed_how": "Person_Told_Me"',
    '"confirmed_sent": true, "confirmed_how": ["person_told_me"]',
    '"confirmed_sent": true, "confirmed_how": ""',
    '"confirmed_sent": true, "confirmed_how": null',
    '"confirmed_how": "person_told_me"',
    '"confirmed_sent": null, "confirmed_how": "person_told_me"'] loop
    i := i + 1;
    perform pg_temp.t_like('A2', 'refused: ' || e,
      pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Following up", %s}', v_id, e),
                    't4794a-a2-' || i), 'invalid_confirmation/%');
  end loop;
  perform pg_temp.t_check('A2', 'none of them wrote a row', pg_temp.t_rows(v_id), '0');

  -- A3: seen_sent needs a real message_ref.
  i := 0;
  foreach e in array array['""', '"   "', 'null'] loop
    i := i + 1;
    perform pg_temp.t_check('A3', 'seen_sent with message_ref ' || e || ' is not logged',
      (pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Following up", "message_ref": %s, "confirmed_sent": true, "confirmed_how": "seen_sent"}', v_id, e),
                     't4794a-a3-' || i) not in ('logged', 'replayed'))::text, 'true');
  end loop;
  perform pg_temp.t_check('A3', 'none of them wrote a row', pg_temp.t_rows(v_id), '0');

  -- A4: contact rules under a confirmation.
  v_id := pg_temp.t_rec('T4794A Do Not Contact', 'do_not_contact');
  perform pg_temp.t_check('A4', 'a malformed confirmation on Do not contact is not logged',
    (pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "confirmed_sent": "true", "confirmed_how": "person_told_me"}', v_id), 't4794a-a4-1')
       not in ('logged', 'replayed'))::text, 'true');
  perform pg_temp.t_like('A4', 'a well-formed seen_sent on Do not contact is do_not_contact',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "whatsapp", "direction": "outbound", "body": "Hi", "message_ref": "wa:1", "confirmed_sent": true, "confirmed_how": "seen_sent"}', v_id), 't4794a-a4-2'),
    'do_not_contact/%');
  perform pg_temp.t_check('A4', 'and nothing was inserted', pg_temp.t_rows(v_id), '0');
  v_other := pg_temp.t_rec('T4794A Warm Twin', 'warm_intro_only');
  v_id := pg_temp.t_rec('T4794A Phone Twin');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  select r, 'phone', '+2348030004794', '+2348030004794', 't4794-fixture' from unnest(array[v_other, v_id]) r;
  perform pg_temp.t_like('A4', 'a confirmed seen_sent on a record sharing a phone with Warm intro only is refused',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "whatsapp", "direction": "outbound", "body": "Hi", "message_ref": "wa:2", "confirmed_sent": true, "confirmed_how": "seen_sent"}', v_id), 't4794a-a4-3'),
    'warm_intro_only/%');
  perform pg_temp.t_check('A4', 'and the twin got no row', pg_temp.t_rows(v_id), '0');

  -- A5: a batch does not share a confirmation between entries.
  v_id := pg_temp.t_rec('T4794A Batch One');
  v_id2 := pg_temp.t_rec('T4794A Batch Two');
  v := pg_temp.t_gw('log_activity', format('{"entries": [
      {"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Confirmed one", "confirmed_sent": true, "confirmed_how": "person_told_me"},
      {"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Unconfirmed two"}],
      "request_key": "t4794a-a5"}', v_id, v_id2));
  perform pg_temp.t_check('A5', 'the confirmed entry is logged and the other is needs_a_person',
    pg_temp.t_get(v, 'result', 'results', '0', 'status') || '/' || coalesce(pg_temp.t_get(v, 'result', 'results', '1', 'error', 'token'), pg_temp.t_get(v, 'result', 'results', '1', 'status')),
    'logged/needs_a_person');
  perform pg_temp.t_check('A5', 'one row on the first, none on the second', pg_temp.t_rows(v_id) || '/' || pg_temp.t_rows(v_id2), '1/0');

  -- A6: the cold first touch path is unchanged.
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by)
  values ('hosts', 'T4794A Never Contacted', 'contacted', 't4794-fixture', 't4794-fixture') returning id into v_id;
  perform pg_temp.t_check('A6', 'a first message with no flag is logged',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "A first hello"}', v_id), 't4794a-a6-1'), 'logged');
  perform pg_temp.t_check('A6', 'the next one with no flag is needs_a_person',
    split_part(pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "A second hello"}', v_id), 't4794a-a6-2'), '/', 1), 'needs_a_person');
  perform pg_temp.t_check('A6', 'one row', pg_temp.t_rows(v_id), '1');

  -- A7: the audit never carries what was said, nor the message reference.
  v_id := pg_temp.t_rec('T4794A Audit Host');
  perform pg_temp.t_check('A7', 'a seen_sent follow-up is logged',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Secret words 4794", "message_ref": "gmail:ref-4794-secret", "confirmed_sent": true, "confirmed_how": "seen_sent"}', v_id), 't4794a-a7'),
    'logged');
  perform pg_temp.t_check('A7', 'its audit line says seen_sent and holds neither the text nor the ref',
    (select string_agg((metadata ->> 'confirmed_how') || '/' || (metadata::text like '%Secret words%')::text || '/' || (metadata::text like '%ref-4794-secret%')::text, ',')
       from public.admin_audit_log where action = 'crm.log_add' and target_id = v_id::text),
    'seen_sent/false/false');
  perform pg_temp.t_check('A7', 'no crm.log_add row in this run holds any logged text',
    (select count(*)::text from public.admin_audit_log l join public.crm_activity a on l.target_id = a.record_id::text
      where l.action = 'crm.log_add' and a.actor_email <> 't4794-fixture' and a.body is not null and l.metadata::text like '%' || a.body || '%'), '0');

  -- A8: one key, one request.
  v_id := pg_temp.t_rec('T4794A Replay Host');
  e := format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Replay me", "confirmed_sent": true, "confirmed_how": "person_told_me"}', v_id);
  perform pg_temp.t_check('A8', 'first send is logged', pg_temp.t_log(e, 't4794a-a8'), 'logged');
  perform pg_temp.t_like('A8', 'the same key with a different confirmed_how is request_key_reused',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Replay me", "message_ref": "x:1", "confirmed_sent": true, "confirmed_how": "seen_sent"}', v_id), 't4794a-a8'),
    'request_key_reused%');
  perform pg_temp.t_check('A8', 'still one row', pg_temp.t_rows(v_id), '1');

  -- A9: a person is not held to the agent gate.
  v_id := pg_temp.t_rec('T4794A Person DNC', 'do_not_contact');
  v := pg_temp.t_person('growth', format($q$select public.crm_record_log(%L, '{"kind": "touch", "channel": "email", "direction": "outbound", "body": "Sent by a person"}', 't4794a-a9')::text$q$, v_id));
  perform pg_temp.t_check('A9', 'a person logs a follow-up with no flag, no via',
    (v::jsonb #>> '{activity,body}') || '/' || coalesce(v::jsonb #>> '{activity,via}', 'none'), 'Sent by a person/none');

  -- A10: upsert_record's touch keeps the gate.
  v_id := pg_temp.t_rec('T4794A Upsert Host');
  v := pg_temp.t_gw('upsert_record', format('{"pipeline": "hosts", "record": {"name": "T4794A Upsert Host"}, "touch": {"channel": "email", "direction": "outbound", "body": "Another hello"}, "request_key": "t4794a-a10"}'));
  perform pg_temp.t_check('A10', 'an unflagged follow-up through upsert_record is needs_a_person',
    coalesce(pg_temp.t_get(v, 'result', 'touch', 'error', 'token'), pg_temp.t_get(v, 'result', 'touch', 'status'), v), 'needs_a_person');
  perform pg_temp.t_check('A10', 'and nothing was inserted', pg_temp.t_rows(v_id), '0');

  -- A11: old tabs and old tool names. [TEST-MOD #4794] Phase 2 dropped the
  -- draft functions, so an old tab's call finds no function at all.
  v := pg_temp.t_person('growth', 'select public.team_draft_counts()::text');
  perform pg_temp.t_like('A11', 'team_draft_counts no longer exists for a teammate', v, 'ERR:42883:%');
  v := pg_temp.t_person('growth', $q$select public.team_draft_list('{}'::jsonb)::text$q$);
  perform pg_temp.t_like('A11', 'team_draft_list no longer exists for a teammate', v, 'ERR:42883:%');
  foreach e in array array['save_drafts', 'SAVE_DRAFTS', ' list_drafts', 'withdraw_drafts', 'update_draft', 'team_draft_save', 'team_draft_counts'] loop
    v := pg_temp.t_gw(e, '{"drafts": [], "ids": [], "request_key": "t4794a-a11"}');
    perform pg_temp.t_check('A11', quote_literal(e) || ' is unknown_tool', pg_temp.t_get(v, 'error', 'token'), 'unknown_tool');
  end loop;
end;
$adv$;

select count(*) as t_total, count(*) filter (where not ok) as t_failed,
       coalesce(string_agg(test || ' ' || label || ' [' || detail || ']', E'\n' order by seq) filter (where not ok), 'none') as t_failures
  from t4794_results \gset
rollback;

select (:t_total < 40 or :t_failed > 0) as t_bad \gset
\if :t_bad
  \echo 'ISSUE-4794 TESTER ADVERSARIAL FAILED:' :t_failed 'of' :t_total
  \echo :t_failures
  do $$ begin raise exception 'ISSUE-4794 TESTER ADVERSARIAL FAIL'; end $$;
\endif
\echo 'ISSUE-4794 TESTER ADVERSARIAL PASS:' :t_total 'checks, 0 failed'
