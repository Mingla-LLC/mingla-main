-- Issue #4847 P7 (M18): the Review queue and the one-off data moves -- implementor suite.
-- Harness copied from issue_4847_brand_link (same people and helpers). Everything rolls back.
--
-- MINGLA-INVARIANT: crm-review-person-only | issue #4847 | crm_review_confirm, the bulk form, both undos and the
--   lead link refuse an agent caller; agents may read the queue and its suggestions.
-- MINGLA-INVARIANT: crm-review-proof-from-new-lead | issue #4847 | a review confirm checks the target stage's proof as
--   if the card were at New lead, so an old stage never stands in for proof.
--
--   QUEUE    batches with done of total read live; suggestions name their proof; no proof is New lead; Lost stays Lost.
--   CONFIRM  agent refused; no reason refused; a stage without proof refused (also from an old Live); a person's
--            confirm sets the stage, stores reviewer, evidence and proof, clears the badge, starts no automation.
--   UNDO     the old stage comes back (a legacy stage, a grandfathered Demo booked); not after a later move;
--            the restore never leaks: a normal move into a legacy stage is still refused right after.
--   BULK     a page of no-evidence cards in one go; one card with evidence refuses the whole page; 26 refused.
--   BATCH    admins only; preview count; a wrong typed count refused; the right one undoes.
--   DEMO     the dry run counts and changes nothing; the real run closes the Work card as "moved to the card"
--            with its history kept and steps on the host card; no host card: left open; undo reopens.
--   LEADS    one match links, none makes a New lead card, two are listed; a person links; undo unlinks and archives.
--
-- FAILS-ON-REVERT: without M18 none of the crm_review_* or crm_4847_move_* functions exist (every check fails).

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

-- ───────────────────────────── P7 fixtures ─────────────────────────────
-- A card at an old stage, in Needs review, exactly as M3's back-fill leaves it (written whole).
create function pg_temp.legacy(p_k text, p_name text, p_stage text, p_batch smallint, p_pipe text default 'hosts', p_exempt boolean default false) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into public.crm_records (id, pipeline, name, stage, stage_reason, created_by, updated_by, demo_rule_exempt_at, agreement)
  values (v_id, p_pipe, p_name, p_stage, case when p_stage in ('lost','passed') then 'Not now' end, 'seth.w74571@test.local', 'seth.w74571@test.local',
          case when p_exempt then now() - interval '30 days' end, case when p_pipe = 'creators' then 'none' end);
  insert into public.crm_record_owners (record_id, pipeline, owner_email, added_by, is_main) values (v_id, p_pipe, 'tao.w74571@test.local', 'seth.w74571@test.local', true);
  insert into public.crm_record_pipelines (record_id, pipeline, is_home, stage, stage_reason, review_state, legacy_stage, review_batch, joined_by)
  values (v_id, p_pipe, true, p_stage, case when p_stage in ('lost','passed') then 'Not now' end, 'needs_review', p_stage, p_batch, 'system');
  set local session_replication_role = origin;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.rv(p_k text) returns text language sql as $fn$
  select review_state || '|' || stage from public.crm_record_pipelines where record_id = pg_temp.id(p_k) and is_home $fn$;
create function pg_temp.card(p_who text, p_k text) returns jsonb language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_review_card(%L::uuid, null)::text', pg_temp.id(p_k)))::jsonb $fn$;
create function pg_temp.confirm(p_who text, p_k text, p_stage text, p_reason text default 'Reviewed on the evidence', p_ev jsonb default '[]') returns text
language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_review_confirm(%L::uuid, null, %L, %L::jsonb, %L)::text', pg_temp.id(p_k), p_stage, p_ev, p_reason)) $fn$;
create function pg_temp.undo(p_who text, p_k text, p_reason text default 'Put back: wrong card') returns text
language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_review_undo(%L::uuid, null, %L)::text', pg_temp.id(p_k), p_reason)) $fn$;
create function pg_temp.demo(p_card text, p_book text, p_call timestamptz) returns void
language plpgsql as $fn$
begin
  perform pg_temp.booking(p_book, 'Ada', p_book || '@p7-demo.test', 'P7 Venue ' || p_book, p_call - interval '2 days');
  update public.book_call_leads set call_at = p_call where id = pg_temp.id(p_book);
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (pg_temp.id(p_book), pg_temp.id(p_card), 'picked', 'tao.w74571@test.local');
end;
$fn$;
-- An open demo Work card Mingla made for a booking before #4847 (the old path).
create function pg_temp.demo_card(p_k text, p_book text, p_kind text) returns void
language plpgsql as $fn$
declare v text;
begin
  v := pg_temp.add(p_k, 'Confirm new demo P7 ' || p_k);
  insert into public.booking_work_actions (booking_id, automation_kind, due_at, call_at, idempotency_key, state, card_id)
  select pg_temp.id(p_book), p_kind, k.call_at - interval '1 hour', k.call_at,
         case p_kind when 'booking_confirmation' then 'demo_booked:' else 'demo_hour:' end || pg_temp.id(p_book), 'created', pg_temp.id(p_k)
    from public.book_call_leads k where k.id = pg_temp.id(p_book);
end;
$fn$;
create function pg_temp.qrow(p_who text, p_batch int, p_k text) returns jsonb language sql as $fn$
  select e.value from jsonb_array_elements(pg_temp.person(p_who, format('select public.crm_review_queue(%s::smallint, ''all'', ''any'', 0, 100)::text', p_batch))::jsonb->'rows') e
   where (e.value->>'record_id')::uuid = pg_temp.id(p_k) $fn$;

-- ───────────────────────────── QUEUE ─────────────────────────────
do $t$
declare q jsonb; r jsonb;
begin
  perform pg_temp.legacy('live_none', 'P7 Pepper Soup Live', 'live', 1::smallint, 'hosts', true);
  perform pg_temp.legacy('meet_held', 'P7 Held Demo Host', 'meeting', 1::smallint);
  perform pg_temp.demo('meet_held', 'bk_held', now() - interval '1 day');
  perform pg_temp.legacy('meet_ahead', 'P7 Booked Demo Host', 'meeting', 1::smallint);
  perform pg_temp.demo('meet_ahead', 'bk_ahead', now() + interval '2 days');
  perform pg_temp.legacy('rep_touch', 'P7 Replied Host', 'replied', 2::smallint);
  perform pg_temp.call('tao', 'rep_touch', now() - interval '3 days');
  perform pg_temp.legacy('con_none', 'P7 Contacted No Touch', 'contacted', 2::smallint);
  perform pg_temp.legacy('lost_none', 'P7 Lost Host', 'lost', 4::smallint);

  q := pg_temp.person('kemi', 'select public.crm_review_queue(1::smallint)::text')::jsonb;
  perform pg_temp.chk('QUEUE', 'batch 1 total and done are read live',
    (select b->>'total' || '|' || (b->>'done') from jsonb_array_elements(q->'batches') b where (b->>'batch')::int = 1),
    (select count(*)::text || '|0' from public.crm_record_pipelines where review_batch = 1 and review_state is not null));
  perform pg_temp.chk('QUEUE', 'batches come in the decided order with their labels',
    (select string_agg(b->>'label', ' / ' order by (b->>'batch')::int) from jsonb_array_elements(q->'batches') b where (b->>'batch')::int in (1, 2)),
    'Live, Onboarded, Demo booked / Replied, Contacted');
  r := pg_temp.qrow('kemi', 1, 'live_none');
  perform pg_temp.chk('QUEUE', 'an old Live card with no evidence is suggested New lead, no proof',
    (r->'suggested'->>'stage') || '|' || coalesce(r->'suggested'->>'proof', 'none') || '|' || (r->>'evidence_total'), 'prospect|none|0');
  r := pg_temp.qrow('kemi', 1, 'meet_held');
  perform pg_temp.lk('QUEUE', 'a demo whose time has passed suggests Demo held, naming the demo',
    (r->'suggested'->>'label') || '|' || (r->'suggested'->>'proof'), 'Demo held|the demo on %');
  r := pg_temp.qrow('kemi', 1, 'meet_ahead');
  perform pg_temp.lk('QUEUE', 'a demo still ahead suggests Demo booked',
    (r->'suggested'->>'label') || '|' || (r->'suggested'->>'proof'), 'Demo booked|a linked demo booking for %');
  r := pg_temp.qrow('kemi', 2, 'rep_touch');
  perform pg_temp.lk('QUEUE', 'a logged call suggests Reaching out, naming the call',
    (r->'suggested'->>'label') || '|' || (r->'suggested'->>'proof') || '|' || (r->'counts'->>'note'), 'Reaching out|a logged call on %|1');
  perform pg_temp.chk('QUEUE', 'an old Lost card stays Lost', pg_temp.qrow('kemi', 4, 'lost_none')->'suggested'->>'stage', 'lost');
  perform pg_temp.chk('QUEUE', 'Another stage: Setting up is not offered and says what is missing',
    (select (o->>'ok') || '|' || (o->>'needs') from jsonb_array_elements(pg_temp.card('kemi', 'meet_held')->'suggested'->'options') o where o->>'id' = 'setup'),
    'false|a demo with the outcome Yes');
  perform pg_temp.chk('QUEUE', 'an agent may read the queue (it may suggest), but cannot confirm',
    (pg_temp.agent('tao', 'select public.crm_review_queue(2::smallint)::text')::jsonb->>'can_confirm'), 'false');
  perform pg_temp.chk('QUEUE', 'the evidence filter "none" leaves out the card with a call',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('kemi', 'select public.crm_review_queue(2::smallint, ''open'', ''none'')::text')::jsonb->'rows') x
      where (x->>'record_id')::uuid = pg_temp.id('rep_touch')), '0');
end;
$t$;

-- ───────────────────────────── CONFIRM ─────────────────────────────
do $t$
declare v text; e record;
begin
  perform pg_temp.lk('CONFIRM', 'an agent is refused', pg_temp.agent('tao', format('select public.crm_review_confirm(%L::uuid, null, %L, ''[]''::jsonb, %L)::text',
    pg_temp.id('rep_touch'), 'contacted', 'Agent says so')), 'ERR:42501:needs_a_person:%');
  perform pg_temp.lk('CONFIRM', 'no reason is refused', pg_temp.confirm('kemi', 'rep_touch', 'contacted', '  '), 'ERR:22023:reason_required:%');
  perform pg_temp.lk('CONFIRM', 'Reaching out without a touch is refused', pg_temp.confirm('kemi', 'con_none', 'contacted'), 'ERR:22023:proof_required: Reaching out needs a first touch%');
  perform pg_temp.lk('CONFIRM', 'proof is checked from New lead: an old Live card cannot be confirmed into Setting up (a move down from Live)',
    pg_temp.confirm('kemi', 'live_none', 'setup'), 'ERR:22023:proof_required: Setting up needs %');
  perform pg_temp.lk('CONFIRM', 'evidence that is not the card''s is refused',
    pg_temp.confirm('kemi', 'rep_touch', 'contacted', 'Reviewed', jsonb_build_array('activity:' || gen_random_uuid())), 'ERR:22023:unknown_evidence:%');
  v := pg_temp.confirm('kemi', 'rep_touch', 'contacted', 'The call on Monday counts',
         (select jsonb_build_array('activity:' || a.id) from public.crm_activity a where a.record_id = pg_temp.id('rep_touch') and a.kind = 'touch'));
  perform pg_temp.chk('CONFIRM', 'a person''s confirm sets the stage and clears the badge', pg_temp.rv('rep_touch'), 'reviewed|contacted');
  select * into e from public.crm_review_events where record_id = pg_temp.id('rep_touch');
  perform pg_temp.lk('CONFIRM', 'the review stores the reviewer, the evidence and the proof',
    e.actor_email || '|' || jsonb_array_length(e.evidence) || '|' || e.legacy_stage || '|' || e.proof, 'kemi.w74571@test.local|1|replied|a logged call on %');
  perform pg_temp.lk('CONFIRM', 'History has the move with its proof',
    (select a.body || '|' || a.kind from public.crm_activity a where a.id = e.activity_id), 'Reviewed: Replied → Reaching out. Proof: a logged call on %|stage_move');
  perform pg_temp.chk('CONFIRM', 'the audit row says automations were skipped (a review sends nothing)',
    (select l.metadata->>'automations' || '|' || (l.metadata->>'activity_id' = e.activity_id::text) from public.admin_audit_log l
      where l.action = 'crm.review_confirm' and l.target_id = pg_temp.id('rep_touch')::text), 'skipped|true');
  perform public.automation_4847_process_events(1000);
  perform pg_temp.chk('CONFIRM', 'and the runner starts no automation for it',
    (select count(*)::text from public.form_automation_runs r where r.record_id = pg_temp.id('rep_touch')), '0');
  perform pg_temp.lk('CONFIRM', 'a second confirm is refused', pg_temp.confirm('kemi', 'rep_touch', 'contacted'), 'ERR:22023:already_reviewed:%');
  perform pg_temp.chk('CONFIRM', 'History offers Undo on the review row',
    (select (i->>'review_id')::bigint = e.id from jsonb_array_elements(pg_temp.person('kemi', format('select public.crm_history(%L::uuid)::text', pg_temp.id('rep_touch')))::jsonb->'items') i
      where i->>'kind' = 'stage_move' limit 1)::text, 'true');
  v := pg_temp.confirm('kemi', 'lost_none', 'lost', 'No contact for a year');
  perform pg_temp.chk('CONFIRM', 'Lost stays Lost: reviewed in place, its lost reason kept, the review''s reason logged', pg_temp.rv('lost_none') || '|' ||
    (select stage_reason from public.crm_records where id = pg_temp.id('lost_none')) || '|' ||
    (select reason from public.crm_review_events where record_id = pg_temp.id('lost_none')), 'reviewed|lost|Not now|No contact for a year');
  v := pg_temp.confirm('kemi', 'meet_held', 'demo_held', 'Demo given');
  perform pg_temp.chk('CONFIRM', 'Demo held on a held demo', pg_temp.rv('meet_held'), 'reviewed|demo_held');
  perform pg_temp.chk('CONFIRM', 'the card''s pipelines show the old label and the batch still open',
    (select (p->>'legacy_label') || '|' || (p->>'review_batch_open') from jsonb_array_elements(public.crm_record_pipelines_json(pg_temp.id('meet_held'))) p),
    'Demo booked|true');
end;
$t$;

-- ───────────────────────────── UNDO ─────────────────────────────
do $t$
declare v text;
begin
  -- A legacy stage comes back (Replied is legacy).
  v := pg_temp.undo('tao', 'rep_touch');
  perform pg_temp.chk('UNDO', 'the old (legacy) stage comes back, Needs review again', pg_temp.rv('rep_touch'), 'needs_review|replied');
  perform pg_temp.chk('UNDO', 'the review is marked undone', (select (undone_at is not null)::text || '|' || undone_by from public.crm_review_events
    where record_id = pg_temp.id('rep_touch')), 'true|tao.w74571@test.local');
  perform pg_temp.chk('UNDO', 'History no longer offers Undo on that row',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('kemi', format('select public.crm_history(%L::uuid)::text', pg_temp.id('rep_touch')))::jsonb->'items') i
      where i ? 'review_id'), '0');
  perform pg_temp.lk('UNDO', 'the restore never leaks: a normal move into Replied is still refused', pg_temp.move('tao', 'rep_touch', 'contacted') || '|' ||
    pg_temp.move('tao', 'rep_touch', 'replied'), '%ERR:22023:legacy_stage:%');
  -- A grandfathered Demo booked with no demo, reviewed down to New lead, comes back.
  perform pg_temp.legacy('meet_gf', 'P7 Grandfathered Demo', 'meeting', 1::smallint, 'hosts', true);
  v := pg_temp.confirm('kemi', 'meet_gf', 'prospect', 'No proof of a demo');
  perform pg_temp.chk('UNDO', 'set-up: reviewed to New lead (the exemption clears on leaving)',
    pg_temp.rv('meet_gf') || '|' || ((select demo_rule_exempt_at from public.crm_records where id = pg_temp.id('meet_gf')) is null)::text, 'reviewed|prospect|true');
  v := pg_temp.undo('kemi', 'meet_gf');
  perform pg_temp.chk('UNDO', 'a grandfathered Demo booked comes back with its exemption',
    pg_temp.rv('meet_gf') || '|' || ((select demo_rule_exempt_at from public.crm_records where id = pg_temp.id('meet_gf')) is not null)::text, 'needs_review|meeting|true');
  -- Not after a later move.
  v := pg_temp.confirm('kemi', 'live_none', 'prospect', 'Nothing found');
  perform pg_temp.call('tao', 'live_none', now());
  v := pg_temp.move('tao', 'live_none', 'contacted');
  perform pg_temp.lk('UNDO', 'a card moved since its review is not put back', pg_temp.undo('kemi', 'live_none'), 'ERR:22023:moved_since:%');
  perform pg_temp.lk('UNDO', 'an agent cannot undo', pg_temp.agent('tao', format('select public.crm_review_undo(%L::uuid, null, %L)::text', pg_temp.id('meet_held'), 'agent')),
    'ERR:42501:needs_a_person:%');
end;
$t$;

-- ───────────────────────────── BULK ─────────────────────────────
do $t$
declare v text; ids uuid[];
begin
  for i in 1..4 loop perform pg_temp.legacy('pro' || i, 'P7 Prospect ' || i, 'prospect', 3::smallint); end loop;
  perform pg_temp.note('pro4', 'Met them at a market.');
  ids := array[pg_temp.id('pro1'), pg_temp.id('pro2'), pg_temp.id('pro4')];
  perform pg_temp.lk('BULK', 'one card with evidence refuses the whole page',
    pg_temp.person('kemi', format('select public.crm_review_confirm_bulk(%L::uuid[], ''hosts'', ''prospect'', ''No contact yet'')::text', ids)), 'ERR:22023:has_evidence: P7 Prospect 4 %');
  perform pg_temp.chk('BULK', 'and nothing on the page changed', pg_temp.rv('pro1') || ',' || pg_temp.rv('pro2'), 'needs_review|prospect,needs_review|prospect');
  perform pg_temp.lk('BULK', 'more than 25 is refused',
    pg_temp.person('kemi', format('select public.crm_review_confirm_bulk(%L::uuid[], ''hosts'', ''prospect'', ''x'')::text', array(select gen_random_uuid() from generate_series(1, 26)))),
    'ERR:22023:too_many:%');
  perform pg_temp.lk('BULK', 'an agent is refused',
    pg_temp.agent('tao', format('select public.crm_review_confirm_bulk(%L::uuid[], ''hosts'', ''prospect'', ''x'')::text', array[pg_temp.id('pro1')])), 'ERR:42501:needs_a_person:%');
  v := pg_temp.person('kemi', format('select public.crm_review_confirm_bulk(%L::uuid[], ''hosts'', ''prospect'', ''No contact yet'')::text',
         array[pg_temp.id('pro1'), pg_temp.id('pro2'), pg_temp.id('pro3')]));
  perform pg_temp.chk('BULK', 'a page with no evidence is confirmed as New lead in one go', (v::jsonb->>'confirmed') || '|' || pg_temp.rv('pro3'), '3|reviewed|prospect');
  perform pg_temp.chk('BULK', 'one bulk id and one reason across the page',
    (select count(distinct bulk_id)::text || '|' || min(reason) from public.crm_review_events where record_id in (pg_temp.id('pro1'), pg_temp.id('pro2'), pg_temp.id('pro3'))),
    '1|No contact yet');
end;
$t$;

-- ───────────────────────────── BATCH UNDO ─────────────────────────────
do $t$
declare v text; v_since timestamptz := now() - interval '1 minute';
begin
  perform pg_temp.lk('BATCH', 'only admins undo a batch',
    pg_temp.person('tao', format('select public.crm_review_undo_batch(3::smallint, %L::timestamptz, null, null)::text', v_since)), 'ERR:42501:forbidden:%');
  v := pg_temp.person('seth', format('select public.crm_review_undo_batch(3::smallint, %L::timestamptz, null, null)::text', v_since));
  perform pg_temp.chk('BATCH', 'the preview counts the cards that would go back', (v::jsonb->>'preview') || '|' || (v::jsonb->>'count'), 'true|3');
  perform pg_temp.lk('BATCH', 'a wrong typed count is refused',
    pg_temp.person('seth', format('select public.crm_review_undo_batch(3::smallint, %L::timestamptz, 2, ''Batch was wrong'')::text', v_since)), 'ERR:22023:count_mismatch: 3 cards %');
  v := pg_temp.person('seth', format('select public.crm_review_undo_batch(3::smallint, %L::timestamptz, 3, ''Batch was wrong'')::text', v_since));
  perform pg_temp.chk('BATCH', 'the right count undoes the batch', (v::jsonb->>'undone') || '|' || pg_temp.rv('pro1') || '|' || pg_temp.rv('pro3'),
    '3|needs_review|prospect|needs_review|prospect');
end;
$t$;

-- ───────────────────────────── DEMO CARDS ─────────────────────────────
do $t$
declare v text; v_run uuid;
begin
  perform pg_temp.legacy('dh', 'P7 Demo Card Host', 'meeting', 1::smallint);
  perform pg_temp.demo('dh', 'bk_dh', now() + interval '3 days');
  update public.crm_alerts set cleared_at = now(), cleared_by = 'system', clear_reason = 'old booking' where record_id = pg_temp.id('dh');
  delete from public.crm_alerts where record_id = pg_temp.id('dh');           -- linked before #4847: no steps yet
  perform pg_temp.demo_card('wc1', 'bk_dh', 'booking_confirmation');
  perform pg_temp.demo_card('wc2', 'bk_dh', 'one_hour_confirmation');
  perform pg_temp.booking('bk_free', 'Bo', 'bo@p7-demo.test', 'P7 Unlinked Venue', now() + interval '1 day');
  perform pg_temp.demo_card('wc3', 'bk_free', 'booking_confirmation');
  -- An older linked booking with no Work card and no steps.
  perform pg_temp.legacy('dh2', 'P7 Older Booking Host', 'meeting', 1::smallint);
  perform pg_temp.demo('dh2', 'bk_old', now() + interval '6 days');
  delete from public.crm_alerts where record_id = pg_temp.id('dh2');

  perform pg_temp.lk('DEMO', 'only admins run it', pg_temp.person('tao', 'select public.crm_4847_move_demo_cards(true)::text'), 'ERR:42501:forbidden:%');
  v := pg_temp.person('seth', 'select public.crm_4847_move_demo_cards(true)::text');
  perform pg_temp.chk('DEMO', 'the dry run counts', (v::jsonb->>'dry_run') || '|' || (v::jsonb->>'moved') || '|' || (v::jsonb->>'no_host_card') || '|' || (v::jsonb->>'older_bookings_with_steps'),
    'true|2|1|1');
  perform pg_temp.chk('DEMO', 'and changes nothing', (select string_agg(status, ',' order by title) from public.ops_work_cards where id in (pg_temp.id('wc1'), pg_temp.id('wc2'), pg_temp.id('wc3')))
    || '|' || (select count(*) from public.crm_alerts where record_id in (pg_temp.id('dh'), pg_temp.id('dh2'))) || '|' || (select count(*) from public.crm_4847_move_runs), 'todo,todo,todo|0|0');
  v := pg_temp.person('seth', 'select public.crm_4847_move_demo_cards(false)::text');
  v_run := (v::jsonb->>'run_id')::uuid;
  perform pg_temp.chk('DEMO', 'the real run closes each as "moved to the card"',
    (select string_agg(status || ':' || close_kind || ':' || left(close_reason, 22), ',' order by title) from public.ops_work_cards where id in (pg_temp.id('wc1'), pg_temp.id('wc2'))),
    'done:system:Moved to the host card,done:system:Moved to the host card');
  perform pg_temp.chk('DEMO', 'with its history kept (a closed event via system)',
    (select count(*)::text from public.ops_work_events where card_id = pg_temp.id('wc1') and action = 'closed' and via = 'system'), '1');
  perform pg_temp.chk('DEMO', 'a booking with no host card leaves its Work card open', (select status from public.ops_work_cards where id = pg_temp.id('wc3')), 'todo');
  perform pg_temp.chk('DEMO', 'the host card gets its demo steps and a History line',
    (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('dh') and kind = 'demo_step' and cleared_at is null) || '|' ||
    (select count(*) from public.crm_activity where record_id = pg_temp.id('dh') and body like 'Demo Work card #% moved to this card%'), '2|2');
  perform pg_temp.chk('DEMO', 'the move''s own History lines never count as evidence', public.crm_4847_review_counts(pg_temp.id('dh'))->>'note', '0');
  perform pg_temp.chk('DEMO', 'the older booking gets its steps too', (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('dh2') and kind = 'demo_step'), '2');
  perform pg_temp.chk('DEMO', 'running it again moves nothing more (idempotent)',
    (pg_temp.person('seth', 'select public.crm_4847_move_demo_cards(false)::text')::jsonb->>'moved'), '0');
  perform pg_temp.lk('DEMO', 'undo needs a reason', pg_temp.person('seth', format('select public.crm_4847_move_undo(%L::uuid, null)::text', v_run)), 'ERR:22023:reason_required:%');
  v := pg_temp.person('seth', format('select public.crm_4847_move_undo(%L::uuid, %L)::text', v_run, 'Trying again tomorrow'));
  perform pg_temp.chk('DEMO', 'undo reopens the cards and clears the steps it added',
    (select string_agg(status, ',' order by title) from public.ops_work_cards where id in (pg_temp.id('wc1'), pg_temp.id('wc2'))) || '|' ||
    (select count(*) from public.crm_alerts where record_id in (pg_temp.id('dh'), pg_temp.id('dh2')) and cleared_at is null), 'todo,todo|0');
  perform pg_temp.chk('DEMO', 'reopened, not re-made: the same cards, with a reopened event',
    (select count(*)::text from public.ops_work_events where card_id = pg_temp.id('wc1') and action = 'reopened'), '1');
  perform pg_temp.lk('DEMO', 'a run is undone once', pg_temp.person('seth', format('select public.crm_4847_move_undo(%L::uuid, %L)::text', v_run, 'again')), 'ERR:22023:already_undone:%');
end;
$t$;

-- ───────────────────────────── LEADS ─────────────────────────────
do $t$
declare v text; v_run uuid; v_made uuid; v_lead uuid;
begin
  perform pg_temp.host('one', 'P7 Lead Match Host', 'prospect');
  perform pg_temp.ident('one', 'email', 'owner@p7-one.test');
  perform pg_temp.host('two_a', 'P7 Twin Bar', 'prospect');
  perform pg_temp.host('two_b', 'P7 Twin Kitchen', 'prospect');
  perform pg_temp.ident('two_a', 'email', 'twins@p7-two.test');
  perform pg_temp.ident('two_b', 'email', 'twins@p7-two.test');
  insert into public.leads (email_key, name, primary_label, labels, sources, first_seen_at, last_seen_at) values
    ('owner@p7-one.test', 'One', 'host', array['host'], array['form'], now(), now()),
    ('twins@p7-two.test', 'Twins', 'host', array['host'], array['form'], now(), now()),
    ('fresh@p7-new.test', 'P7 Fresh Lead', 'host', array['host'], array['tool'], now(), now()),
    ('local@p7-new.test', 'P7 Local', 'local', array['local'], array['form'], now(), now());
  v := pg_temp.person('seth', 'select public.crm_4847_match_leads(true)::text');
  perform pg_temp.chk('LEADS', 'the dry run counts (Locals left out)',
    (v::jsonb->>'linked') || '|' || (v::jsonb->>'cards_made') || '|' || (v::jsonb->>'unclear'), '1|1|1');
  perform pg_temp.chk('LEADS', 'and links nothing', (select count(*)::text from public.leads where email_key like '%@p7-%' and crm_record_id is not null), '0');
  v := pg_temp.person('seth', 'select public.crm_4847_match_leads(false)::text');
  v_run := (v::jsonb->>'run_id')::uuid;
  perform pg_temp.chk('LEADS', 'one match is linked', (select (crm_record_id = pg_temp.id('one'))::text from public.leads where email_key = 'owner@p7-one.test'), 'true');
  select crm_record_id into v_made from public.leads where email_key = 'fresh@p7-new.test';
  perform pg_temp.chk('LEADS', 'running it again links and makes nothing more (idempotent)',
    (select (x->>'linked') || '|' || (x->>'cards_made') from (select pg_temp.person('seth', 'select public.crm_4847_match_leads(true)::text')::jsonb x) t), '0|0');
  perform pg_temp.chk('LEADS', 'no match makes a New lead card with no owner (Up for grabs), outside the review',
    (select c.stage || '|' || c.source || '|' || (select count(*) from public.crm_record_owners o where o.record_id = c.id) || '|' ||
            coalesce((select x.review_state from public.crm_record_pipelines x where x.record_id = c.id and x.is_home), 'none')
       from public.crm_records c where c.id = v_made), 'prospect|inbound|0|none');
  perform pg_temp.chk('LEADS', 'two matches are listed to link by hand',
    (select jsonb_array_length(t->'matches')::text from jsonb_array_elements(v::jsonb->'to_link') t where t->>'name' = 'Twins'), '2');
  select id into v_lead from public.leads where email_key = 'twins@p7-two.test';
  perform pg_temp.lk('LEADS', 'an agent cannot link a lead',
    pg_temp.agent('tao', format('select public.crm_4847_lead_link(%L::uuid, %L::uuid, %L)::text', v_lead, pg_temp.id('two_a'), 'agent')), 'ERR:42501:needs_a_person:%');
  v := pg_temp.person('tao', format('select public.crm_4847_lead_link(%L::uuid, %L::uuid, %L)::text', v_lead, pg_temp.id('two_a'), 'Same owner, the bar'));
  perform pg_temp.chk('LEADS', 'a person links it', (select (crm_record_id = pg_temp.id('two_a'))::text from public.leads where id = v_lead), 'true');
  v := pg_temp.person('seth', format('select public.crm_4847_move_undo(%L::uuid, %L)::text', v_run, 'Redo after the export'));
  perform pg_temp.chk('LEADS', 'undo unlinks the run''s links and archives the card it made (never deletes)',
    (select count(*)::text from public.leads where email_key in ('owner@p7-one.test', 'fresh@p7-new.test') and crm_record_id is not null) || '|' ||
    (select (archived_at is not null and deleted_at is null)::text from public.crm_records where id = v_made), '0|true');
  perform pg_temp.chk('LEADS', 'a link a person made by hand stays', (select (crm_record_id = pg_temp.id('two_a'))::text from public.leads where id = v_lead), 'true');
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
  if v_all < 50 then raise exception '#4847 review implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 review implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 review implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
