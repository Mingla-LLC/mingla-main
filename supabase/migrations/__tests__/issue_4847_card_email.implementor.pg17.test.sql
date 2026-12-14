-- Issue #4847 P7 (M19, E6): email Mingla sends to a card is logged on the card and tracked -- implementor suite.
-- Harness copied from issue_4847_brand_link (same people and helpers). Everything rolls back.
--
-- MINGLA-INVARIANT: I-MINGLA-SEND-LOGGED-AND-TRACKED | issue #4847 | every email Mingla sends to a card is a crm_email_log
--   row with source mingla_send, and an open or a click on it updates that row (and the automation send it came from).
--
--   PREP     a person gets the card's address and its sender (the main owner by name; the caller when no owner);
--            no email, Do not contact, Warm intro only, unsubscribed and bounced are refused.
--   LOG      only the service role logs a send; the row is mingla_send with who sent it and the plain-text body;
--            it shows in the card's History and counts as a first touch.
--   TRACK    forms-track's open and click (forms_record_engagement) update the log row.
--   AUTO     an automation email that reaches a card is logged on it, linked to its send; an open on the send
--            updates both; a test send is never logged.
--
-- FAILS-ON-REVERT: without M19 crm_card_email_prepare and crm_card_email_log do not exist, the automation send is not
-- logged and opens touch only the send (every check fails).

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

create function pg_temp.prep(p_who text, p_k text) returns text language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_card_email_prepare(%L::uuid, null)::text', pg_temp.id(p_k))) $fn$;

-- ───────────────────────────── PREP ─────────────────────────────
do $t$
declare v jsonb;
begin
  perform pg_temp.host('h1', 'E6 Lantern Room', 'contacted');
  perform pg_temp.ident('h1', 'email', 'Tunde@E6-Lantern.test');
  v := pg_temp.prep('kemi', 'h1')::jsonb;
  perform pg_temp.chk('PREP', 'the card''s address, lower-cased, and the sender (its owner, by name)',
    (v->>'to') || '|' || (v->'card'->>'owner_email') || '|' || (v->>'sent_by'), 'tunde@e6-lantern.test|tao.w74571@test.local|kemi.w74571@test.local');
  perform pg_temp.chk('PREP', 'the card fields the renderer fills', (v->'card'->>'name') || '|' || (v->'card'->>'label'), 'E6 Lantern Room|host');
  perform pg_temp.host('h2', 'E6 No Email Bar', 'contacted');
  perform pg_temp.lk('PREP', 'no email is refused', pg_temp.prep('kemi', 'h2'), 'ERR:22023:no_email:%');
  perform pg_temp.host('h3', 'E6 Do Not Contact', 'contacted');
  perform pg_temp.ident('h3', 'email', 'dnc@e6.test');
  update public.crm_records set contact_rule = 'do_not_contact', contact_rule_reason = 'Asked us to stop', contact_rule_by = 'tao.w74571@test.local', contact_rule_at = now() where id = pg_temp.id('h3');
  perform pg_temp.lk('PREP', 'Do not contact is refused', pg_temp.prep('kemi', 'h3'), 'ERR:22023:do_not_contact:%');
  update public.crm_records set contact_rule = 'warm_intro_only' where id = pg_temp.id('h3');
  perform pg_temp.lk('PREP', 'Warm intro only is refused', pg_temp.prep('kemi', 'h3'), 'ERR:22023:warm_intro_only:%');
  perform pg_temp.host('h4', 'E6 Unsubscribed', 'contacted');
  perform pg_temp.ident('h4', 'email', 'gone@e6.test');
  insert into public.channel_suppressions (contact, channel, scope, reason) values ('gone@e6.test', 'email', 'all', 'bounce');
  perform pg_temp.lk('PREP', 'a bounced or suppressed address is refused', pg_temp.prep('kemi', 'h4'), 'ERR:22023:unsubscribed:%');
  -- No owner: the person sending is the sender.
  perform pg_temp.host('h5', 'E6 Up For Grabs', 'contacted');
  delete from public.crm_record_owners where record_id = pg_temp.id('h5');
  perform pg_temp.ident('h5', 'email', 'grabs@e6.test');
  perform pg_temp.chk('PREP', 'a card with no owner is sent by the caller',
    (pg_temp.prep('kemi', 'h5')::jsonb)->'card'->>'owner_email', 'kemi.w74571@test.local');
end;
$t$;

-- ───────────────────────────── LOG and TRACK ─────────────────────────────
do $t$
declare v_id uuid := gen_random_uuid(); r public.crm_email_log;
begin
  perform pg_temp.lk('LOG', 'a person cannot write the log themselves',
    pg_temp.person('kemi', format('select public.crm_card_email_log(%L::uuid, %L::uuid, null, %L, %L, %L, %L, %L, %L)::text',
      v_id, pg_temp.id('h1'), 'tunde@e6-lantern.test', 'kemi.w74571@test.local', 'noreply@usemingla.com', 'Hi', 'Body', 're_1')), 'ERR:42501:%');
  perform pg_temp.svc(format('select public.crm_card_email_log(%L::uuid, %L::uuid, null, %L, %L, %L, %L, %L, %L)::text',
      v_id, pg_temp.id('h1'), 'Tunde@e6-lantern.test', 'Kemi.w74571@test.local', 'noreply@usemingla.com', 'Your page draft', E'Hi Tunde,\n\nYour page is ready.', 're_abc123'));
  select * into r from public.crm_email_log where id = v_id;
  perform pg_temp.chk('LOG', 'the send is a mingla_send row with who sent it',
    r.source || '|' || r.direction || '|' || r.sent_by_email || '|' || r.matched_address || '|' || r.message_id, 'mingla_send|outbound|kemi.w74571@test.local|tunde@e6-lantern.test|re_abc123');
  perform pg_temp.chk('LOG', 'with its plain-text body', (select body_text from public.crm_email_bodies where email_id = v_id), E'Hi Tunde,\n\nYour page is ready.');
  perform pg_temp.chk('LOG', 'it shows in the card''s History',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('kemi', format('select public.crm_history(%L::uuid, ''emails'')::text', pg_temp.id('h1')))::jsonb->'items') i
      where i->>'source' = 'mingla_send'), '1');
  perform pg_temp.chk('LOG', 'and counts as a first touch (the Reaching out proof)', public.crm_stage_proof_missing(pg_temp.id('h1'), 'hosts', 'prospect', 'contacted'), null);
  perform public.forms_record_engagement(v_id, 'open');
  perform pg_temp.chk('TRACK', 'an open marks the log row opened, not clicked',
    (select (opened_at is not null)::text || '|' || (clicked_at is not null)::text from public.crm_email_log where id = v_id), 'true|false');
  perform public.forms_record_engagement(v_id, 'click');
  perform pg_temp.chk('TRACK', 'a click marks it clicked', (select (clicked_at is not null)::text from public.crm_email_log where id = v_id), 'true');
  perform pg_temp.chk('TRACK', 'an unknown id changes nothing', (select count(*)::text from public.crm_email_log where opened_at is not null and id <> v_id), '0');
end;
$t$;

-- ───────────────────────────── AUTO ─────────────────────────────
do $t$
declare v text; v_auto uuid; v_rev integer; v_run uuid; s public.form_automation_sends; g jsonb; e public.crm_email_log;
begin
  select id, draft_rev into v_auto, v_rev from public.automations where name = 'What we need' and origin = 'pipeline';
  v := pg_temp.person('tao', format('select public.automation_publish(%L::uuid, %s, %L)::text', v_auto, v_rev, 'Approved words for the test'));
  v := pg_temp.person('tao', format('select public.automation_set_on(%L::uuid, true, %L)::text', v_auto, 'On for the test'));
  v_run := public.automation_4847_start_card_run(v_auto, pg_temp.id('h1'), 'hosts', '{"kind":"stage_entered","detail":{"stage":"contacted"}}');
  update public.form_automation_sends set due_at = now() - interval '1 second' where run_id = v_run and status = 'scheduled';
  select * into s from public.forms_claim_due_sends(50) c where c.run_id = v_run limit 1;
  g := public.forms_send_gate(s.id);
  perform pg_temp.chk('AUTO', 'set-up: the gate sends it to the card', g->>'action', 'send');
  perform public.forms_finish_send(s.id, 'sent', null, null, 're_auto1', '<html><body>What we need</body></html>', 'What we need from E6 Lantern Room');
  select * into e from public.crm_email_log where automation_send_id = s.id;
  perform pg_temp.chk('AUTO', 'the automation email is logged on the card, linked to its send',
    e.source || '|' || e.record_id::text || '|' || e.matched_address || '|' || e.subject, 'mingla_send|' || pg_temp.id('h1') || '|tunde@e6-lantern.test|What we need from E6 Lantern Room');
  perform public.forms_record_engagement(s.id, 'click');
  perform pg_temp.chk('AUTO', 'a click on the send updates the send and its log row',
    (select (clicked_at is not null)::text from public.form_automation_sends where id = s.id) || '|' ||
    (select (clicked_at is not null and opened_at is not null)::text from public.crm_email_log where id = e.id), 'true|true');
  perform pg_temp.chk('AUTO', 'finishing the same send again logs nothing twice',
    (public.forms_finish_send(s.id, 'sent', null, null, 're_auto1', null, null)->>'ignored') || '|' ||
    (select count(*) from public.crm_email_log where automation_send_id = s.id), 'true|1');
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
  if v_all < 18 then raise exception '#4847 card email implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 card email implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 card email implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
