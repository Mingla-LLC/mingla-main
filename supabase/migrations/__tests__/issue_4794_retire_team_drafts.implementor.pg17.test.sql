-- Issue #4794 Phase 1 -- implementor, on the fully replayed PG17 schema.
-- Team drafts are retired: agents show drafts in chat, and only confirmed
-- sends are logged on the record (choice C-2).
--
--   SC-6   team_agent_call refuses the four draft tools as unknown_tool and
--          writes nothing
--   SC-7   get_started's rules name no draft tool and carry the show-in-chat
--          and confirmed-send rule; my_day has no drafts_waiting
--   SC-8   a draft is not a proof kind: invalid_proof, naming five kinds
--   SC-9   ops_plan_tools, ops_kit_template and team_agent_guide_def name no
--          draft tool; ops_my_counts, ops_review_list (B-1) and
--          ops_recent_touch carry no draft keys
--   SC-12..SC-16  C-2: an agent logs a follow-up or an answer only with
--          confirmed_sent true and confirmed_how; contact rules are never
--          waived; record_reply is unchanged
--
-- INVARIANT I-4794-NO-TEAM-DRAFTS: Admin and the team connector never store, list or count message drafts; agents show drafts in chat and only confirmed sends are logged (crm_record_log / log_activity). Enforced by this suite, the Admin test and the connector test.
-- INVARIANT I-4794-C2-CONFIRMED-SEND: an agent logs a follow-up or answer only with confirmed_sent=true and confirmed_how; contact rules are never waived; the row keeps via=agent and actor_email=person. Enforced by this suite.
--
-- FAILS-ON-REVERT: delete the confirmation skip in crm_record_log (SC-13 is
-- refused needs_a_person); move it above the contact-rule checks (SC-15 logs);
-- drop the seen_sent message_ref line (SC-14 logs); put a draft tool back in
-- team_agent_call (SC-6) or 'draft' back in ops_proof_check (SC-8).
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

-- ---------------------------------------------------------------------------
-- SC-6, SC-7: the gateway
-- ---------------------------------------------------------------------------
do $gw$
declare v text; t text; v_before bigint; v_rec uuid := pg_temp.t_rec('T4794 Draft Host');
begin
  select count(*) into v_before from public.team_drafts;
  foreach t in array array['save_drafts', 'update_draft', 'list_drafts', 'withdraw_drafts'] loop
    v := pg_temp.t_gw(t, format('{"drafts":[{"record_id":"%s","channel":"email","body":"Hello"}],"ids":["%s"],"id":"%s","changes":{"body":"x"},"request_key":"t4794-%s"}',
      v_rec, gen_random_uuid(), gen_random_uuid(), replace(t, '_', '-')));
    perform pg_temp.t_check('SC-6', t || ' is unknown_tool', pg_temp.t_get(v, 'error', 'token'), 'unknown_tool');
  end loop;
  perform pg_temp.t_check('SC-6', 'and nothing was written', ((select count(*) from public.team_drafts) - v_before)::text, '0');

  v := pg_temp.t_gw('get_started');
  perform pg_temp.t_check('SC-7', 'get_started answers', pg_temp.t_get(v, 'ok'), 'true');
  perform pg_temp.t_check('SC-7', 'its rules, routines and status name no draft tool',
    ((v::jsonb -> 'result')::text ~ '(save_drafts|update_draft|list_drafts|withdraw_drafts|write drafts for you)')::text, 'false');
  perform pg_temp.t_check('SC-7', 'the rules carry the show-in-chat and confirmed-send rule',
    ((v::jsonb #> '{result,rules}') ? 'You never send a message. Write follow-ups and answers in this chat for your person to read. When your person tells you one was sent, or you see it sent, log it with log_activity word for word, with confirmed_sent true and confirmed_how (person_told_me, or seen_sent with its message_ref).')::text, 'true');
  perform pg_temp.t_check('SC-7', 'a cold first message is still the agent''s to log',
    ((v::jsonb #> '{result,rules}') ? 'You may log a cold first message to someone never contacted.')::text, 'true');
  v := pg_temp.t_gw('my_day');
  perform pg_temp.t_check('SC-7', 'my_day answers with no drafts_waiting',
    pg_temp.t_get(v, 'ok') || '/' || ((v::jsonb -> 'result') ? 'drafts_waiting')::text, 'true/false');
end;
$gw$;

-- ---------------------------------------------------------------------------
-- SC-8, SC-9: the shared functions
-- ---------------------------------------------------------------------------
do $shared$
declare v text; v_card public.ops_work_cards; v_rec uuid := pg_temp.t_rec('T4794 Proof Host');
begin
  insert into public.ops_work_cards (title, instructions, done_means, due_on, due_source, sprint_id, created_by, updated_by)
  values ('T4794 A card', 'Do the task carefully.', 'It is done.', current_date + 7, 'explicit',
          public.ops_sprint_ensure(current_date), 'oona.t4794@test.local', 'oona.t4794@test.local')
  returning * into v_card;
  begin
    perform public.ops_proof_check(v_card, jsonb_build_array(jsonb_build_object('kind', 'draft', 'text', 'The draft is written', 'id', gen_random_uuid())),
                                   'gia.t4794@test.local', 'claude', 1);
    v := 'accepted';
  exception when others then v := sqlstate || ':' || sqlerrm;
  end;
  perform pg_temp.t_check('SC-8', 'a draft proof is refused, naming the five kinds',
    v, '22023:invalid_proof: Each proof line needs a kind (text, record, event_public, content or card), 3 to 500 characters of text, and the id of what it points to unless it is text.');
  begin
    v := public.ops_proof_check(v_card, jsonb_build_array(jsonb_build_object('kind', 'record', 'text', 'The host card', 'id', v_rec)),
                                'gia.t4794@test.local', null, 1)::text;
  exception when others then v := sqlstate || ':' || sqlerrm;
  end;
  perform pg_temp.t_check('SC-8', 'a record proof still passes the kind check', pg_temp.t_get(v, '0', 'kind'), 'record');

  perform pg_temp.t_check('SC-9', 'ops_plan_tools names no draft tool',
    (public.ops_plan_tools() && array['save_drafts', 'update_draft', 'list_drafts', 'withdraw_drafts'])::text, 'false');
  perform pg_temp.t_check('SC-9', 'ops_plan_tools still names log_activity and person',
    (public.ops_plan_tools() @> array['log_activity', 'person'])::text, 'true');
  perform pg_temp.t_check('SC-9', 'the launch kit says to write the message in chat',
    (public.ops_kit_template()::text like '%Write the message in chat; a person sends and logs it.%'
     and public.ops_kit_template()::text not like '%save_drafts%')::text, 'true');
  perform pg_temp.t_check('SC-9', 'the guide names no draft tool',
    (public.team_agent_guide_def()::text ~ '(save_drafts|update_draft|list_drafts|withdraw_drafts)')::text, 'false');
  perform pg_temp.t_check('SC-9', 'ops_recent_touch has no waiting_drafts', (public.ops_recent_touch(v_rec) ? 'waiting_drafts')::text, 'false');
  v := pg_temp.t_person('owner', 'select public.ops_my_counts(null)::text');
  perform pg_temp.t_check('SC-9', 'ops_my_counts has no draft_needed_mine (B-1)', (v::jsonb ? 'draft_needed_mine')::text || '/' || (v::jsonb ? 'needs_person_mine')::text, 'false/true');
  v := pg_temp.t_person('owner', 'select public.ops_review_list(null)::text');
  perform pg_temp.t_check('SC-9', 'ops_review_list has no Draft needed list (B-1)',
    ((v::jsonb ? 'draft_needed') or (v::jsonb -> 'counts' ? 'draft_needed'))::text || '/' || (v::jsonb ? 'cards')::text, 'false/true');
  perform pg_temp.t_check('SC-9', 'no function but the eight team_draft_* functions, ops_send_draft_waiting and ops_recent_touch_assert reads team_drafts',
    (select string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosrc ~ 'team_drafts' and p.proname !~ '^team_draft_'),
    'ops_recent_touch_assert,ops_send_draft_waiting');
end;
$shared$;

-- ---------------------------------------------------------------------------
-- C-2: SC-12 to SC-16
-- ---------------------------------------------------------------------------
do $c2$
declare v text; v_id uuid; v_other uuid; e text;
begin
  -- SC-12: no flag, already contacted: needs_a_person, with the new words.
  v_id := pg_temp.t_rec('T4794 Follow Up Host');
  perform pg_temp.t_keep('follow', v_id::text);
  e := format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Checking in about Friday"}', v_id);
  perform pg_temp.t_check('SC-12', 'a follow-up without confirmed_sent is refused in the new words',
    pg_temp.t_log(e, 't4794-c2-0001'),
    'needs_a_person/"T4794 Follow Up Host" has already been contacted, so a follow-up or an answer is your person''s to send. Tell them what you would say. Once they tell you it was sent, log it with confirmed_sent.');
  perform pg_temp.t_check('SC-12', 'and nothing was inserted', pg_temp.t_rows(v_id), '0');

  -- SC-13: the person told the agent it was sent.
  e := format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Checking in about Friday", "confirmed_sent": true, "confirmed_how": "person_told_me"}', v_id);
  perform pg_temp.t_check('SC-13', 'a confirmed follow-up is logged', pg_temp.t_log(e, 't4794-c2-0002'), 'logged');
  perform pg_temp.t_check('SC-13', 'as the key''s person, via the agent, word for word',
    (select string_agg(via || '/' || actor_email || '/' || body, ',') from public.crm_activity where record_id = v_id and actor_email <> 't4794-fixture'),
    'claude/gia.t4794@test.local/Checking in about Friday');
  perform pg_temp.t_check('SC-13', 'the audit line says how it was confirmed and never what was said',
    (select (metadata ->> 'confirmed_sent') || '/' || (metadata ->> 'confirmed_how') || '/' || (metadata ? 'body')::text || '/' || (metadata::text like '%Checking in%')::text
       from public.admin_audit_log where action = 'crm.log_add' and target_id = v_id::text order by created_at desc limit 1),
    'true/person_told_me/false/false');
  perform pg_temp.t_check('SC-13', 'the same request sent again is a replay', pg_temp.t_log(e, 't4794-c2-0002'), 'replayed');
  perform pg_temp.t_check('SC-13', 'and still one row', pg_temp.t_rows(v_id), '1');
  perform pg_temp.t_like('SC-13', 'the same key without the flag is refused whole',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Checking in about Friday"}', v_id), 't4794-c2-0002'),
    'request_key_reused%');

  -- SC-14: malformed confirmations.
  v_id := pg_temp.t_rec('T4794 Malformed Host');
  foreach e in array array[
    format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "confirmed_sent": true, "confirmed_how": "seen_sent"}', v_id),
    format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "confirmed_sent": false, "confirmed_how": "person_told_me"}', v_id),
    format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "confirmed_sent": "yes", "confirmed_how": "person_told_me"}', v_id),
    format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "confirmed_sent": true}', v_id),
    format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "confirmed_sent": true, "confirmed_how": "a_hunch"}', v_id)] loop
    perform pg_temp.t_like('SC-14', 'refused as invalid_confirmation: ' || substr(e, 80), pg_temp.t_log(e, 't4794-c2-' || substr(md5(e), 1, 12)), 'invalid_confirmation/%');
  end loop;
  foreach e in array array[
    format('{"id": "%s", "kind": "note", "body": "A note", "confirmed_sent": true, "confirmed_how": "person_told_me"}', v_id),
    format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "inbound", "body": "Their reply", "confirmed_sent": true, "confirmed_how": "person_told_me"}', v_id)] loop
    perform pg_temp.t_like('SC-14', 'refused as field_not_for_kind: ' || substr(e, 60, 40), pg_temp.t_log(e, 't4794-c2-' || substr(md5(e), 1, 12)), 'field_not_for_kind/%');
  end loop;
  perform pg_temp.t_check('SC-14', 'none of those wrote a row', pg_temp.t_rows(v_id), '0');
  perform pg_temp.t_check('SC-14', 'seen_sent with its message_ref is logged',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "message_ref": "gmail:sent-4794", "confirmed_sent": true, "confirmed_how": "seen_sent"}', v_id), 't4794-c2-0003'),
    'logged');

  -- SC-15: a confirmation never waives a contact rule.
  v_id := pg_temp.t_rec('T4794 Do Not Contact Host', 'do_not_contact');
  perform pg_temp.t_like('SC-15', 'a confirmed send on a Do not contact record is refused',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "confirmed_sent": true, "confirmed_how": "person_told_me"}', v_id), 't4794-c2-0004'),
    'do_not_contact/%');
  perform pg_temp.t_check('SC-15', 'and nothing was inserted', pg_temp.t_rows(v_id), '0');
  v_id := pg_temp.t_rec('T4794 Warm Intro Host', 'warm_intro_only');
  perform pg_temp.t_like('SC-15', 'a confirmed send on a Warm intro only record is refused',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "confirmed_sent": true, "confirmed_how": "person_told_me"}', v_id), 't4794-c2-0005'),
    'warm_intro_only/%');
  perform pg_temp.t_check('SC-15', 'and nothing was inserted there either', pg_temp.t_rows(v_id), '0');
  v_other := pg_temp.t_rec('T4794 Marked Twin', 'do_not_contact');
  v_id := pg_temp.t_rec('T4794 Clean Twin');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  select r, 'email', 'twin@t4794.example', 'twin@t4794.example', 't4794-fixture' from unnest(array[v_other, v_id]) r;
  perform pg_temp.t_like('SC-15', 'a confirmed send on a record sharing an email with a marked one is refused',
    pg_temp.t_log(format('{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi", "confirmed_sent": true, "confirmed_how": "person_told_me"}', v_id), 't4794-c2-0006'),
    'do_not_contact/%');
  perform pg_temp.t_check('SC-15', 'and the clean twin got no row', pg_temp.t_rows(v_id), '0');

  -- SC-16: record_reply is unchanged and refuses the keys.
  v_id := pg_temp.t_rec('T4794 Reply Host');
  v := pg_temp.t_gw('record_reply', format('{"replies": [{"id": "%s", "channel": "email", "body": "Yes please", "confirmed_sent": true}], "request_key": "t4794-c2-0007"}', v_id));
  perform pg_temp.t_check('SC-16', 'record_reply refuses confirmed_sent', pg_temp.t_get(v, 'result', 'results', '0', 'error', 'token'), 'unknown_field');
  v := pg_temp.t_gw('record_reply', format('{"replies": [{"id": "%s", "channel": "email", "body": "Yes please"}], "request_key": "t4794-c2-0008"}', v_id));
  perform pg_temp.t_check('SC-16', 'and logs a reply as before',
    pg_temp.t_get(v, 'result', 'counts', 'logged') || '/' ||
    (select string_agg(direction || '/' || via, ',') from public.crm_activity where record_id = v_id and actor_email = 'gia.t4794@test.local'), '1/inbound/claude');

  -- A person (Admin) may send the keys too; the audit line records them.
  v_id := pg_temp.t_rec('T4794 Person Host');
  v := pg_temp.t_person('growth', format($q$select public.crm_record_log(%L, '{"kind": "touch", "channel": "email", "direction": "outbound", "body": "Sent by me", "confirmed_sent": true, "confirmed_how": "person_told_me"}', 't4794-c2-0009')::text$q$, v_id));
  perform pg_temp.t_check('SC-11', 'a person logs with the keys, with no via',
    (v::jsonb #>> '{activity,body}') || '/' || coalesce(v::jsonb #>> '{activity,via}', 'none'), 'Sent by me/none');
  v := pg_temp.t_person('growth', format($q$select public.crm_record_log(%L, '{"kind": "touch", "channel": "email", "direction": "outbound", "body": "Another by me"}', 't4794-c2-0010')::text$q$, v_id));
  perform pg_temp.t_check('SC-11', 'and without them, as before',
    (v::jsonb #>> '{activity,body}') || '/' || (select (metadata ? 'confirmed_sent')::text from public.admin_audit_log where action = 'crm.log_add' and target_id = v_id::text order by created_at desc limit 1),
    'Another by me/false');
end;
$c2$;

select count(*) as t_total, count(*) filter (where not ok) as t_failed,
       coalesce(string_agg(test || ' ' || label || ' [' || detail || ']', E'\n' order by seq) filter (where not ok), 'none') as t_failures
  from t4794_results \gset
rollback;

select (:t_total < 45 or :t_failed > 0) as t_bad \gset
\if :t_bad
  \echo 'ISSUE-4794 RETIRE TEAM DRAFTS FAILED:' :t_failed 'of' :t_total
  \echo :t_failures
  do $$ begin raise exception 'ISSUE-4794 RETIRE TEAM DRAFTS FAIL'; end $$;
\endif
\echo 'ISSUE-4794 RETIRE TEAM DRAFTS PASS:' :t_total 'checks, 0 failed'
