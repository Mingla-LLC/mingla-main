-- Issue #4847 P7 (M21): branch steps in the card automation builder -- implementor suite. Harness copied from
-- issue_4847_brand_link. Everything rolls back.
--
-- MINGLA-INVARIANT: I-CARD-BRANCH-READS-THE-CARD | issue #4847 | a card automation's branch is decided from the card's own data
--   at the moment the run reaches it.
--
--   SAVE     a card flow may branch on the last email, a demo booked, a reply, the five uploads or the grade; a grade
--            other than A, B or C and a form-only condition (an answer) are refused.
--   REPLIED  a reply after the run started takes Yes; none takes No.
--   GRADE    the card's grade decides it.
--   UPLOADS  every upload item done takes Yes; one missing takes No.
--   BOOKED   a demo linked to the card after the run started takes Yes.
--
-- FAILS-ON-REVERT: without M21 the card validator refuses every new condition (SAVE fails) and forms_branch_true reads a
-- card run's reply, uploads and grade as nothing (the Yes paths fail).

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '45780000-0000-4000-c000-000000000001', 'seth.w74571@test.local'),
  ('tao',  '45780000-0000-4000-c000-000000000002', 'tao.w74571@test.local'),
  ('kemi', '45780000-0000-4000-c000-000000000003', 'kemi.w74571@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.w74571@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who <> 'seth';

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
create function pg_temp.email(p_who text) returns text language sql as $fn$ select email from tx_people where who = p_who $fn$;
create function pg_temp.stage(p_k text) returns text language sql as $fn$ select stage from public.crm_records where id = pg_temp.id(p_k) $fn$;
create function pg_temp.move(p_who text, p_k text, p_to text, p_reason text default null) returns text
language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_record_move_stage(%L::uuid, %L, %L, null)::text', pg_temp.id(p_k), p_to, p_reason))
$fn$;
-- A host card owned by tao, at a stage below the band (the trigger refuses an insert at meeting or later).
create function pg_temp.host(p_k text, p_name text, p_stage text default 'replied') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.crm_records (id, pipeline, name, stage, stage_reason, created_by, updated_by)
  values (v_id, 'hosts', p_name, p_stage, case when p_stage = 'lost' then 'Not now' end, 'seth.w74571@test.local', 'seth.w74571@test.local');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'tao.w74571@test.local', 'seth.w74571@test.local');
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
-- A host booking (/schedule). Never a staff or test address.
create function pg_temp.booking(p_k text, p_name text, p_email text, p_venue text, p_created timestamptz default now(),
                                p_phone text default null, p_audience text default 'host') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.book_call_leads (id, booking_key, audience, name, email, venue, icp, city, creator_makes,
                                      social_platform, social_url, call_at, created_at, phone_e164)
  values (v_id, 'slot:w7-' || p_k, p_audience, p_name, p_email, case when p_audience = 'host' then p_venue end,
          case when p_audience = 'host' then 'restaurants' end, case when p_audience = 'host' then null else 'Lagos' end,
          case when p_audience = 'creator' then 'video' end,
          'instagram', 'https://instagram.com/' || p_k, p_created + interval '2 days', p_created, p_phone);
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.link_token(p_booking text, p_card text) returns text
language sql as $fn$
  select pg_temp.svc(format('select public.crm_demo_link_from_token(%L, %L::uuid)::text',
    'slot:w7-' || p_booking, (select schedule_token from public.crm_records where id = pg_temp.id(p_card))))
$fn$;
create function pg_temp.gw(p_key text, p_tool text, p_args jsonb) returns text
language plpgsql as $fn$
declare v_out text;
begin
  perform pg_temp.next_request();
  begin
    set local role service_role;
    execute format('select public.team_agent_call(%L, %L, %L::jsonb, %L)::text',
      encode(sha256(convert_to(p_key, 'UTF8')), 'hex'), p_tool, p_args, 'w74571-test/1.0') into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.call(p_who text, p_card text, p_at timestamptz) returns void
language sql as $fn$
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, created_at)
  values (pg_temp.id(p_card), 'touch', pg_temp.email(p_who), 'phone', 'outbound', p_at, p_at)
$fn$;

create function pg_temp.rk() returns text language sql as $fn$ select 'w7-' || md5(random()::text || clock_timestamp()::text) $fn$;
create function pg_temp.add(p_k text, p_title text, p_links jsonb default null) returns text
language plpgsql as $fn$
declare v text; v_item jsonb;
begin
  v_item := jsonb_build_object('title', p_title, 'instructions', 'Do the work carefully and say what changed.',
    'done_means', 'It is done and checked.', 'due_on', (now() at time zone 'UTC')::date + 3,
    'owners', jsonb_build_array(pg_temp.email('tao')), 'watchers', jsonb_build_array(pg_temp.email('seth')));
  if p_links is not null then v_item := v_item || jsonb_build_object('links', p_links); end if;
  v := pg_temp.person('seth', format('select public.ops_work_add(%L::jsonb, %L)::text', jsonb_build_array(v_item), pg_temp.rk()));
  if v not like 'ERR:%' and (v::jsonb)->'results'->0->>'status' = 'added' then
    perform pg_temp.keep(p_k, ((v::jsonb)->'results'->0->'card'->>'id')::uuid);
  end if;
  return v;
end;
$fn$;
create function pg_temp.n_act(p_k text, p_kinds text[]) returns text
language sql as $fn$ select count(*)::text from public.crm_activity a where a.record_id = pg_temp.id(p_k) and a.kind = any(p_kinds) $fn$;
create function pg_temp.ident(p_k text, p_kind text, p_value text) returns void
language sql as $fn$
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (pg_temp.id(p_k), p_kind, p_value, public.crm_ident_key(p_kind, p_value), 'seth.w74571@test.local')
$fn$;
create function pg_temp.note(p_k text, p_body text) returns void
language sql as $fn$
  insert into public.crm_activity (record_id, kind, actor_email, body) values (pg_temp.id(p_k), 'note', 'tao.w74571@test.local', p_body)
$fn$;

create function pg_temp.flow_for(p_name text, p_cond jsonb) returns text
language plpgsql as $fn$
declare v text; v_id uuid;
begin
  v := pg_temp.person('tao', format($q$select public.automation_save(NULL, %L, 'pipeline', '{"kind":"stage_entered","pipeline":"hosts","stage":"contacted"}', '{}', %L::jsonb, '{"replied":false,"booked":false,"stage":false}'::jsonb, NULL, 'Branch test')::text$q$,
    p_name, jsonb_build_object('v', 1, 'steps', jsonb_build_array(
      jsonb_build_object('id', 'first', 'type', 'email', 'name', 'First', 'to', 'person', 'from', 'owner', 'reply_to', 'owner', 'subject', 'Hi {first_name}',
                         'doc', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'text', 'Checking in.')), 'show_answers', false),
      jsonb_build_object('id', 'split', 'type', 'branch', 'cond', p_cond,
        'yes', jsonb_build_array(jsonb_build_object('id', 'yes-task', 'type', 'task', 'name', 'Yes', 'title', 'Yes path', 'verb', 'open', 'due_hours', 0)),
        'no', jsonb_build_array(jsonb_build_object('id', 'no-task', 'type', 'task', 'name', 'No', 'title', 'No path', 'verb', 'open', 'due_hours', 0)))))));
  if v like 'ERR:%' then return v; end if;
  v_id := ((v::jsonb)->>'id')::uuid;
  v := pg_temp.person('tao', format('select public.automation_publish(%L::uuid, 1, %L)::text', v_id, 'Go'));
  if v like 'ERR:%' then return v; end if;
  perform pg_temp.person('tao', format('select public.automation_set_on(%L::uuid, true, %L)::text', v_id, 'Go'));
  perform pg_temp.keep(p_name, v_id);
  return 'ok';
end;
$fn$;
create function pg_temp.card_with_email(p_k text, p_name text) returns uuid
language plpgsql as $fn$
begin
  perform pg_temp.host(p_k, p_name, 'contacted');
  perform pg_temp.ident(p_k, 'email', p_k || '@branch-p7.test');
  update public.crm_records set contact = 'Ada Test' where id = pg_temp.id(p_k);
  return pg_temp.id(p_k);
end;
$fn$;
create function pg_temp.start(p_auto text, p_k text) returns uuid language sql as $fn$
  select public.automation_4847_start_card_run(pg_temp.id(p_auto), pg_temp.id(p_k), 'hosts', '{"kind":"stage_entered","detail":{"stage":"contacted"}}') $fn$;
-- The first email goes; the run then reaches the branch. Answers which path's task landed on the card.
create function pg_temp.finish(p_run uuid, p_k text) returns text
language plpgsql as $fn$
declare s public.form_automation_sends; g jsonb;
begin
  update public.form_automation_sends set due_at = now() - interval '1 second' where run_id = p_run and status = 'scheduled';
  select * into s from public.forms_claim_due_sends(50) c where c.run_id = p_run limit 1;
  if s.id is null then return 'no send'; end if;
  g := public.forms_send_gate(s.id);
  if g->>'action' <> 'send' then return 'gate:' || (g->>'action') || ':' || (g->>'reason'); end if;
  perform public.forms_finish_send(s.id, 'sent', null, null, 're-branch', '<p>x</p>', 'Hi');
  return coalesce((select string_agg(title, ',' order by title) from public.crm_alerts where record_id = pg_temp.id(p_k) and kind = 'task'), 'none');
end;
$fn$;

-- ───────────────────────────── SAVE ─────────────────────────────
do $t$
begin
  update public.ops_settings set value = '{"on": true}' where key = 'outreach_runner';
  perform pg_temp.chk('SAVE', 'a card flow may branch on a reply', pg_temp.flow_for('a_replied', '{"on":"replied","op":"is"}'), 'ok');
  perform pg_temp.chk('SAVE', 'on the grade', pg_temp.flow_for('a_grade', '{"on":"grade","op":"is","value":"A"}'), 'ok');
  perform pg_temp.chk('SAVE', 'on the five uploads', pg_temp.flow_for('a_uploads', '{"on":"uploads_done","op":"is"}'), 'ok');
  perform pg_temp.chk('SAVE', 'on a demo booked', pg_temp.flow_for('a_booked', '{"on":"booked","op":"is"}'), 'ok');
  perform pg_temp.chk('SAVE', 'on the last email (as before)', pg_temp.flow_for('a_opened', '{"on":"opened_last","op":"is_not"}'), 'ok');
  perform pg_temp.lk('SAVE', 'a grade other than A, B or C is refused', pg_temp.flow_for('a_bad_grade', '{"on":"grade","op":"is","value":"D"}'), 'ERR:22023:invalid_flow%');
  perform pg_temp.lk('SAVE', 'a form-only condition (an answer) is refused', pg_temp.flow_for('a_answer', '{"on":"answer","op":"is","value":"x","field_key":"icp"}'), 'ERR:22023:invalid_flow%');
end;
$t$;

-- ───────────────────────────── PATHS ─────────────────────────────
do $t$
declare r uuid;
begin
  -- REPLIED
  perform pg_temp.card_with_email('r_yes', 'Branch Replied Yes');
  r := pg_temp.start('a_replied', 'r_yes');
  insert into public.crm_activity (record_id, kind, actor_email, body, channel, direction, occurred_at)
  values (pg_temp.id('r_yes'), 'touch', 'tao.w74571@test.local', 'They wrote back', 'whatsapp', 'inbound', now() + interval '1 second');
  perform pg_temp.chk('REPLIED', 'a reply after the run started takes Yes', pg_temp.finish(r, 'r_yes'), 'Yes path');
  perform pg_temp.card_with_email('r_no', 'Branch Replied No');
  r := pg_temp.start('a_replied', 'r_no');
  perform pg_temp.chk('REPLIED', 'no reply takes No', pg_temp.finish(r, 'r_no'), 'No path');
  -- GRADE
  perform pg_temp.card_with_email('g_a', 'Branch Grade A');
  set local session_replication_role = replica;
  update public.crm_record_pipelines set grade = 'A', grade_source = 'hand', grade_reason = 'Fixture' where record_id = pg_temp.id('g_a');
  set local session_replication_role = origin;
  r := pg_temp.start('a_grade', 'g_a');
  perform pg_temp.chk('GRADE', 'an A card takes Yes', pg_temp.finish(r, 'g_a'), 'Yes path');
  perform pg_temp.card_with_email('g_none', 'Branch Not Graded');
  r := pg_temp.start('a_grade', 'g_none');
  perform pg_temp.chk('GRADE', 'a card not graded takes No', pg_temp.finish(r, 'g_none'), 'No path');
  -- UPLOADS
  perform pg_temp.card_with_email('u_all', 'Branch Uploads Done');
  insert into public.crm_upload_tokens (token_sha256, record_id, expires_at, items, created_by)
  select encode(sha256(convert_to('u_all-token', 'UTF8')), 'hex'), pg_temp.id('u_all'), now() + interval '30 days',
         (select jsonb_agg(i || '{"done": true}'::jsonb) from jsonb_array_elements(public.crm_4847_upload_items()) i), 'tao.w74571@test.local';
  r := pg_temp.start('a_uploads', 'u_all');
  perform pg_temp.chk('UPLOADS', 'every item done takes Yes', pg_temp.finish(r, 'u_all'), 'Yes path');
  perform pg_temp.card_with_email('u_some', 'Branch Uploads Some');
  insert into public.crm_upload_tokens (token_sha256, record_id, expires_at, items, created_by)
  select encode(sha256(convert_to('u_some-token', 'UTF8')), 'hex'), pg_temp.id('u_some'), now() + interval '30 days',
         (select jsonb_agg(i || jsonb_build_object('done', i->>'key' <> 'menu')) from jsonb_array_elements(public.crm_4847_upload_items()) i), 'tao.w74571@test.local';
  r := pg_temp.start('a_uploads', 'u_some');
  perform pg_temp.chk('UPLOADS', 'one item missing takes No', pg_temp.finish(r, 'u_some'), 'No path');
  -- BOOKED
  perform pg_temp.card_with_email('b_yes', 'Branch Booked');
  r := pg_temp.start('a_booked', 'b_yes');
  perform pg_temp.booking('bk_branch', 'Ada', 'bk@branch-p7.test', 'Branch Venue', now() + interval '1 second');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (pg_temp.id('bk_branch'), pg_temp.id('b_yes'), 'picked', 'tao.w74571@test.local');
  perform pg_temp.chk('BOOKED', 'a demo linked after the run started takes Yes', pg_temp.finish(r, 'b_yes'), 'Yes path');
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
  if v_all < 14 then raise exception '#4847 card branches implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 card branches implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 card branches implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
