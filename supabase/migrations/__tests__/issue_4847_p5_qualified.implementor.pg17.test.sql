-- Issue #4847 P5 (M13: the qualified-lead ad event, the Google click id, Every door) -- implementor
-- suite on the fully replayed PG17 schema. Everything is rolled back. Fixtures use the demo brands.
--
-- MINGLA-INVARIANT: I-QUALIFIED-LEAD-ONCE | issue #4847 | a card's first A or B grade queues ONE
--   qualified:<record>:<pipeline> event, only for a card from an ad; a regrade adds nothing; C adds nothing.
--
--   SC28     first A or B on an ad card queues one event (event id qualified:<record>:<pipeline>,
--            the grade, the label, the ad subject: the form `form:<id>` or the booking id);
--            a second grade change adds nothing; C adds nothing; a card with no ad keys, or ads
--            off, adds nothing; a creator card from a booking is a creator event.
--   RUNNER   claim does nothing while the runner is off; on, it hands each queued row once;
--            finish sent marks it sent; a failure goes back to the queue until 5 tries.
--   GCLID    ad_match_contexts.gclid keeps a Google click id and refuses anything else.
--   DOORS    grading_doors counts cards per door and grade; graded 4+ weeks ago by grade.
--   GRANTS   only the service role claims and finishes; nobody signed in reads the queue.
--
-- FAILS-ON-REVERT: without M13 the first block fails (crm_qualified_leads does not exist).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48470000-0000-4000-c000-000000000001', 'seth.p14847@test.local'),
  ('tao',  '48470000-0000-4000-c000-000000000002', 'tao.p14847@test.local'),
  ('kemi', '48470000-0000-4000-c000-000000000003', 'kemi.p14847@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.p14847@test.local', 'owner', 'active', now());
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
create function pg_temp.raw(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    execute p_sql into v_out;
    return coalesce(v_out, 'ok');
  exception when others then
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language plpgsql as $fn$
declare v_ok boolean := p_got is not distinct from p_want;
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want %s', coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL')));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(p_got, 'NULL') || ', want ' || coalesce(p_want, 'NULL') || ')' end;
end;
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_like text) returns void
language plpgsql as $fn$
declare v_ok boolean := coalesce(p_got like p_like, false);
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want like %s', coalesce(p_got, 'NULL'), p_like));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(p_got, 'NULL') || ', want like ' || p_like || ')' end;
end;
$fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.keep(p_k text, p_id uuid) returns uuid language sql as $fn$
  insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id
$fn$;
create function pg_temp.rk() returns text language sql as $fn$ select 'p14847-' || gen_random_uuid()::text $fn$;

insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
values ('48470000-0000-4000-e000-000000000501', 'p54847-lagos', 'Lagos P5', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);

create function pg_temp.card(p_k text, p_pipeline text, p_name text, p_owner text, p_phone text default null) returns uuid
language plpgsql as $fn$
declare v text; v_f jsonb;
begin
  v_f := jsonb_strip_nulls(jsonb_build_object('name', p_name, 'region_id', '48470000-0000-4000-e000-000000000501',
           'owners', case when p_owner is null then '[]'::jsonb else jsonb_build_array(p_owner) end,
           'identifiers', case when p_phone is null then jsonb_build_array(jsonb_build_object('kind', 'email', 'value', lower(replace(p_name, ' ', '')) || '@p54847.test'))
                               else jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', p_phone)) end));
  v := pg_temp.raw(format('select public.crm_record_create_core(%L, %L::jsonb, %L, NULL)::text', p_pipeline, v_f, 'seth.p14847@test.local'));
  if v like 'ERR:%' then raise exception 'fixture % failed: %', p_k, v; end if;
  return pg_temp.keep(p_k, ((v::jsonb)->'record'->>'id')::uuid);
end;
$fn$;

-- A form with a version, so a card can have a form submission.
create function pg_temp.form_sub(p_k text, p_record uuid, p_ads boolean default true, p_gclid text default null) returns uuid
language plpgsql as $fn$
declare v_form uuid := '48470000-0000-4000-e000-000000000510'; v_ver uuid := '48470000-0000-4000-e000-000000000511';
        v_def jsonb; v_sub uuid := gen_random_uuid();
begin
  if not exists (select 1 from public.forms where id = v_form) then
    v_def := public.forms_default_definition('host', NULL);
    insert into public.forms (id, key, name, audience, status, draft, created_by, updated_by)
    values (v_form, 'p54847-demo', 'Harmattan demo form', 'host', 'draft', v_def, (select id from tx_people where who = 'seth'), (select id from tx_people where who = 'seth'));
    insert into public.form_versions (id, form_id, version, definition, definition_sha256, published_by)
    values (v_ver, v_form, 1, v_def, repeat('5', 64), (select id from tx_people where who = 'seth'));
  end if;
  -- [TEST-MOD #4847] M60: card_links owns a response's card, so the response carries the card's email and is linked to it
  -- (never by writing crm_record_id into the row).
  insert into public.form_submissions (id, form_id, form_version_id, lead_label, idempotency_key, email, answers, page_path, placement, ads_allowed)
  values (v_sub, v_form, v_ver, 'host', gen_random_uuid(),
          (select i.value from public.crm_record_identifiers i where i.record_id = p_record and i.kind = 'email' order by i.created_at limit 1),
          '{}'::jsonb, '/demo', 'form_page', p_ads);
  if (select crm_record_id from public.form_submissions where id = v_sub) is distinct from p_record then
    raise exception 'fixture %: the response did not link to its card', p_k;
  end if;
  insert into public.ad_match_contexts (subject_type, subject_id, click_id, fbp, gclid, ad_tracking_opt_out, surface)
  values ('lead', 'form:' || v_sub::text, case when p_ads then 'p54847click' || substr(md5(p_k), 1, 8) end,
          case when p_ads then 'fb.1.1700000000.123' end, p_gclid, not p_ads, 'web');
  return pg_temp.keep('sub:' || p_k, v_sub);
end;
$fn$;
create function pg_temp.grade(p_k text, p_pipeline text, p_grade text) returns text
language sql as $fn$
  select pg_temp.person('tao', format('select public.crm_record_set_grade_by_hand(%L::uuid, %L, %L, %L)::text', pg_temp.id(p_k), p_pipeline, p_grade, 'Called them: ' || p_grade))
$fn$;
create function pg_temp.qcount(p_k text) returns text language sql as $fn$
  select count(*)::text from public.crm_qualified_leads where record_id = pg_temp.id(p_k)
$fn$;

-- ───────────────────────────── SC28 ─────────────────────────────
do $t$
declare v text; q record;
begin
  perform pg_temp.card('ad1', 'hosts', 'Harmattan Club P5', 'tao.p14847@test.local');
  perform pg_temp.form_sub('ad1', pg_temp.id('ad1'), true, 'Cj0KCQiA-p54847gclid');
  perform pg_temp.card('plain', 'hosts', 'Lantern Room P5', 'tao.p14847@test.local');
  perform pg_temp.card('off', 'hosts', 'Lantern Supper Club P5', 'tao.p14847@test.local');
  perform pg_temp.form_sub('off', pg_temp.id('off'), false);
  perform pg_temp.card('cfirst', 'hosts', 'Harmattan Kitchen P5', 'tao.p14847@test.local');
  perform pg_temp.form_sub('cfirst', pg_temp.id('cfirst'), true);

  v := pg_temp.grade('ad1', 'hosts', 'A');
  perform pg_temp.lk('SC28', 'the grade is set by hand (fixture)', v, '%"grade": "A"%');
  select * into q from public.crm_qualified_leads where record_id = pg_temp.id('ad1');
  perform pg_temp.chk('SC28', 'an A on a card from an ad queues one event', pg_temp.qcount('ad1'), '1');
  perform pg_temp.chk('SC28', 'its event id is qualified:<record>:<pipeline>', q.event_id, 'qualified:' || pg_temp.id('ad1')::text || ':hosts');
  perform pg_temp.chk('SC28', 'it carries the grade and the label', q.grade || '/' || q.label || '/' || q.status, 'A/host/queued');
  perform pg_temp.chk('SC28', 'its ad subject is the form', q.subject_id, 'form:' || pg_temp.id('sub:ad1')::text);
  perform pg_temp.chk('SC28', 'the Google click id rides along', q.gclid, 'Cj0KCQiA-p54847gclid');

  perform pg_temp.grade('ad1', 'hosts', 'B');
  perform pg_temp.grade('ad1', 'hosts', 'C');
  perform pg_temp.grade('ad1', 'hosts', 'A');
  perform pg_temp.chk('SC28', 'a second grade change sends nothing more', pg_temp.qcount('ad1'), '1');
  perform pg_temp.chk('SC28', 'the queued grade stays the first one', (select grade from public.crm_qualified_leads where record_id = pg_temp.id('ad1')), 'A');

  perform pg_temp.grade('plain', 'hosts', 'A');
  perform pg_temp.chk('SC28', 'a card with no ad keys sends nothing', pg_temp.qcount('plain'), '0');
  perform pg_temp.grade('off', 'hosts', 'B');
  perform pg_temp.chk('SC28', 'a card whose visitor turned ads off sends nothing', pg_temp.qcount('off'), '0');

  perform pg_temp.grade('cfirst', 'hosts', 'C');
  perform pg_temp.chk('SC28', 'C sends nothing', pg_temp.qcount('cfirst'), '0');
  perform pg_temp.grade('cfirst', 'hosts', 'B');
  perform pg_temp.chk('SC28', 'a later first B on that card sends one', (select grade || ':' || count(*) over () from public.crm_qualified_leads where record_id = pg_temp.id('cfirst')), 'B:1');

  -- A creator card whose ad keys came with its booking.
  perform pg_temp.card('cr1', 'creators', 'Harmattan Creator Studio P5', 'kemi.p14847@test.local');
  insert into public.book_call_leads (id, booking_key, audience, name, email, city, creator_makes, social_platform, social_url, call_at)
  values ('48470000-0000-4000-e000-000000000520', 'p54847-booking-1', 'creator', 'Harmattan Creator Studio', 'studio@p54847.test', 'Lagos', 'video',
          'instagram', 'https://instagram.com/harmattan_p54847', now() + interval '2 days');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by)
  values ('48470000-0000-4000-e000-000000000520', pg_temp.id('cr1'), 'picked', 'kemi.p14847@test.local');
  insert into public.ad_match_contexts (subject_type, subject_id, ttp, surface)
  values ('lead', '48470000-0000-4000-e000-000000000520', 'p54847-ttp', 'web');
  perform pg_temp.grade('cr1', 'creators', 'A');
  select * into q from public.crm_qualified_leads where record_id = pg_temp.id('cr1');
  perform pg_temp.chk('SC28', 'a creator card from an ad booking is a creator event', q.label || '|' || q.subject_id || '|' || q.event_id,
    'creator|48470000-0000-4000-e000-000000000520|qualified:' || pg_temp.id('cr1')::text || ':creators');

  perform pg_temp.lk('SC28', 'the event id must match its card and pipeline',
    pg_temp.raw(format($q$insert into public.crm_qualified_leads (record_id, pipeline, event_id, grade, label, subject_id) values (%L, 'hosts', 'qualified:other', 'A', 'host', 'form:x') returning 'x'$q$, pg_temp.id('plain'))),
    'ERR:23514:%');
  perform pg_temp.lk('SC28', 'ad_conversions takes the qualified_lead kind',
    (select pg_get_constraintdef(oid) from pg_constraint where conname = 'ad_conversions_event_type_check'), '%qualified_lead%');
end;
$t$;

-- ───────────────────────────── RUNNER ─────────────────────────────
do $t$
declare v jsonb; v_ids text;
begin
  perform pg_temp.chk('RUNNER', 'the runner ships off', (select value->>'on' from public.ops_settings where key = 'outreach_runner'), 'false');
  v := public.crm_qualified_leads_claim(10);
  perform pg_temp.chk('RUNNER', 'off: claim hands out nothing', (v->>'skipped') || '/' || jsonb_array_length(v->'rows'), 'off/0');
  update public.ops_settings set value = '{"on": true}' where key = 'outreach_runner';
  v := public.crm_qualified_leads_claim(10);
  perform pg_temp.chk('RUNNER', 'on: each queued row is handed out', jsonb_array_length(v->'rows')::text, '3');
  perform pg_temp.chk('RUNNER', 'a handed-out row is sending', (select string_agg(distinct status, ',') from public.crm_qualified_leads), 'sending');
  v := public.crm_qualified_leads_claim(10);
  perform pg_temp.chk('RUNNER', 'a row is never handed out twice at once', jsonb_array_length(v->'rows')::text, '0');
  perform public.crm_qualified_lead_finish('qualified:' || pg_temp.id('ad1')::text || ':hosts', 'sent', null);
  perform public.crm_qualified_lead_finish('qualified:' || pg_temp.id('cfirst')::text || ':hosts', 'failed', 'meta: 500');
  perform public.crm_qualified_lead_finish('qualified:' || pg_temp.id('cr1')::text || ':creators', 'skipped', 'no_channel_connected');
  select string_agg(label || ':' || status, ',' order by label, status) into v_ids from public.crm_qualified_leads;
  perform pg_temp.chk('RUNNER', 'sent, back in the queue after a failure, skipped', v_ids, 'creator:skipped,host:queued,host:sent');
  perform pg_temp.chk('RUNNER', 'a sent row has its time', (select (sent_at is not null)::text from public.crm_qualified_leads where record_id = pg_temp.id('ad1')), 'true');
  update public.crm_qualified_leads set tries = 5, status = 'sending' where record_id = pg_temp.id('cfirst');
  perform public.crm_qualified_lead_finish('qualified:' || pg_temp.id('cfirst')::text || ':hosts', 'failed', 'meta: 500');
  perform pg_temp.chk('RUNNER', 'after five tries a failure stays failed', (select status from public.crm_qualified_leads where record_id = pg_temp.id('cfirst')), 'failed');
  perform pg_temp.lk('RUNNER', 'finish takes sent, skipped or failed only', pg_temp.raw($q$select public.crm_qualified_lead_finish('qualified:x', 'maybe', null)::text$q$), 'ERR:22023:%');
end;
$t$;

-- ───────────────────────────── GCLID ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('GCLID', 'a Google click id is kept', (select gclid from public.ad_match_contexts where subject_id = 'form:' || pg_temp.id('sub:ad1')::text), 'Cj0KCQiA-p54847gclid');
  perform pg_temp.lk('GCLID', 'anything else is refused',
    pg_temp.raw($q$insert into public.ad_match_contexts (subject_type, subject_id, gclid, surface) values ('lead', 'form:p54847-bad', 'no spaces <b>', 'web') returning 'x'$q$), 'ERR:23514:%');
end;
$t$;

-- ───────────────────────────── DOORS ─────────────────────────────
do $t$
declare v jsonb; v_row jsonb;
begin
  update public.crm_records set source = 'ad' where id in (pg_temp.id('ad1'), pg_temp.id('cfirst'), pg_temp.id('off'));
  v := pg_temp.person('tao', $q$select public.grading_doors('hosts')::text$q$)::jsonb;
  select e into v_row from jsonb_array_elements(v->'doors') e where e->>'source' = 'ad';
  perform pg_temp.chk('DOORS', 'Every door counts the ad cards and their grades', (v_row->>'cards') || ' A' || (v_row->>'a') || ' B' || (v_row->>'b'), '3 A1 B2');
  perform pg_temp.chk('DOORS', 'How grades did waits 4 weeks', jsonb_array_length(v->'grades')::text, '0');
  -- Fixture only: age the grade and put the card at First sale without the move rules.
  set local session_replication_role = replica;
  update public.crm_record_pipelines set graded_at = now() - interval '40 days', stage = 'first_sale' where record_id = pg_temp.id('ad1') and pipeline = 'hosts';
  set local session_replication_role = origin;
  v := pg_temp.person('tao', $q$select public.grading_doors('hosts')::text$q$)::jsonb;
  select e into v_row from jsonb_array_elements(v->'grades') e where e->>'grade' = 'A' and e->>'source' is null;
  perform pg_temp.chk('DOORS', 'an A graded 40 days ago that reached First sale counts', (v_row->>'graded') || '/' || (v_row->>'first_sale'), '1/1');
  perform pg_temp.chk('DOORS', 'the same row by door', (select (e->>'graded') || '/' || (e->>'first_sale') from jsonb_array_elements(v->'grades') e where e->>'grade' = 'A' and e->>'source' = 'ad'), '1/1');
end;
$t$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('GRANTS', 'nobody signed in claims, finishes or reads the queue',
    (has_function_privilege('authenticated', 'public.crm_qualified_leads_claim(integer)', 'execute')
     or has_function_privilege('authenticated', 'public.crm_qualified_lead_finish(text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.crm_qualified_leads_claim(integer)', 'execute')
     or has_table_privilege('authenticated', 'public.crm_qualified_leads', 'select')
     or has_function_privilege('authenticated', 'public.crm_4847_ad_subject(uuid)', 'execute'))::text, 'false');
  perform pg_temp.chk('GRANTS', 'anon cannot read Every door', has_function_privilege('anon', 'public.grading_doors(text)', 'execute')::text, 'false');
  perform pg_temp.chk('GRANTS', 'the service role runs the queue', has_function_privilege('service_role', 'public.crm_qualified_leads_claim(integer)', 'execute')::text, 'true');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 28 then raise exception 'ISSUE-4847 P5 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 P5 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 P5 PASS: % checks', v_n;
end;
$t$;

rollback;
