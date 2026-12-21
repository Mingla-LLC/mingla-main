-- Issue #4847 P5 (M14: ICP doors, forms round robin on the lead rotation, the scheduler questions
-- step) -- implementor suite on the fully replayed PG17 schema. Everything is rolled back.
--
-- MINGLA-INVARIANT: I-ICP-DOORS-IN-TABLE | issue #4847 | the router and the scheduler read crm_icp_doors.
-- MINGLA-INVARIANT: I-SCHEDULER-NEVER-SHOWS-GRADE | issue #4847 | scheduler_qualify answers a destination only.
-- MINGLA-INVARIANT: I-FORMS-ROUND-ROBIN-IS-LEAD-ROTATION | issue #4847 | a round-robin form card goes to the lead rotation, never to the old per-form owner table (M23).
--
--   DOORS    the seeded doors give the same ICPs as the old code; a new door row is used at once;
--            crm_icp_users names doors, so an ICP with no door and no live form can be retired.
--   ROUTE    a round-robin form card goes to the country's rotation (paused person skipped);
--            no country: no owner (Up for grabs); the ICP comes from the doors.
--   SC29     the scheduler asks only what the form's card has not answered; A and B go to their
--            grade's scheduler, C to the walkthrough with a 15-minute talk scheduler; never a grade.
--   CARRY    a booking's answers are saved on its card (source scheduler) when the card is linked.
--   DEMO     M15: crm_record_demo_steps lists the card's demo steps, ticked or not, for a person
--            in the area; a tick (crm_alert_clear) shows who ticked it.
--   GRANTS   only the service role calls scheduler_qualify; nobody signed in reads the doors.
--
-- FAILS-ON-REVERT: without M14 the first block fails (crm_icp_doors does not exist).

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
values ('48470000-0000-4000-e000-000000000601', 'p64847-lagos', 'Lagos P6', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);

create function pg_temp.card(p_k text, p_pipeline text, p_name text, p_owner text, p_phone text default null) returns uuid
language plpgsql as $fn$
declare v text; v_f jsonb;
begin
  v_f := jsonb_strip_nulls(jsonb_build_object('name', p_name, 'region_id', '48470000-0000-4000-e000-000000000601',
           'owners', case when p_owner is null then '[]'::jsonb else jsonb_build_array(p_owner) end,
           'identifiers', case when p_phone is null then jsonb_build_array(jsonb_build_object('kind', 'email', 'value', lower(replace(p_name, ' ', '')) || '@p64847.test'))
                               else jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', p_phone)) end));
  v := pg_temp.raw(format('select public.crm_record_create_core(%L, %L::jsonb, %L, NULL)::text', p_pipeline, v_f, 'seth.p14847@test.local'));
  if v like 'ERR:%' then raise exception 'fixture % failed: %', p_k, v; end if;
  return pg_temp.keep(p_k, ((v::jsonb)->'record'->>'id')::uuid);
end;
$fn$;

create function pg_temp.form(p_owner_mode text) returns uuid
language plpgsql as $fn$
declare v_form uuid := gen_random_uuid(); v_ver uuid := gen_random_uuid(); v_def jsonb := public.forms_default_definition('host', NULL);
begin
  v_def := v_def || jsonb_build_object('routing', jsonb_build_object('card', jsonb_build_object('on', true, 'pipeline', 'hosts'),
                                        'owner', jsonb_build_object('mode', p_owner_mode, 'emails', jsonb_build_array('tao.p14847@test.local'))));
  insert into public.forms (id, key, name, audience, status, draft, created_by, updated_by)
  values (v_form, 'p64847-' || substr(v_form::text, 1, 8), 'Lantern demo form', 'host', 'draft', v_def, (select id from tx_people where who = 'seth'), (select id from tx_people where who = 'seth'));
  insert into public.form_versions (id, form_id, version, definition, definition_sha256, published_by)
  values (v_ver, v_form, 1, v_def, repeat('6', 64), (select id from tx_people where who = 'seth'));
  return v_ver;
end;
$fn$;
insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
values ('48470000-0000-4000-e000-000000000602', 'p64847-london', 'London P6', 'United Kingdom', 'GB', 51.5, -0.1, 51.4, -0.2, 51.6, 0.0);
create function pg_temp.submit(p_ver uuid, p_email text, p_icp text, p_phone text, p_tz text,
                               p_city uuid default '48470000-0000-4000-e000-000000000601') returns jsonb
language plpgsql as $fn$
declare v_sub uuid := gen_random_uuid();
begin
  -- [TEST-MOD #4847] M60 (G-1): a card is made only fully graded, with a city. The person answers their ICP's questions
  -- (the top answers of the live rubric the door's ICP reads) and names their city.
  insert into public.form_submissions (id, form_id, form_version_id, lead_label, idempotency_key, email, name, phone_e164, answers, page_path, placement, ads_allowed, time_zone)
  values (v_sub, (select form_id from public.form_versions where id = p_ver), p_ver, 'host', gen_random_uuid(), p_email, 'Lantern ' || split_part(p_email, '@', 1), p_phone,
          jsonb_build_object('icp', p_icp, 'city', p_city)
            || coalesce((select jsonb_object_agg(q->>'key', (select a->>'key' from jsonb_array_elements(q->'answers') a order by (a->>'points')::integer desc limit 1))
                           from public.grading_rubrics rb join public.grading_rubric_versions rv on rv.id = rb.live_version_id, jsonb_array_elements(rv.questions) q
                          where rb.pipeline = 'hosts' and rb.icp = public.crm_4847_door_icp('form_icp', p_icp, 'hosts')), '{}'::jsonb),
          '/demo', 'form_page', true, p_tz);
  return public.forms_route_submission(v_sub) || jsonb_build_object('sub', v_sub);
end;
$fn$;
create function pg_temp.owner_of(p_rec text) returns text language sql as $fn$
  select coalesce(string_agg(owner_email, ','), 'none') from public.crm_record_owners where record_id = (p_rec)::uuid
$fn$;

-- ───────────────────────────── DOORS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('DOORS', 'the booking ICPs map as before', public.crm_4571_booking_icp('restaurants') || ',' || public.crm_4571_booking_icp('hotels') || ',' || public.crm_4571_booking_icp('art') || ',' || coalesce(public.crm_4571_booking_icp('other'), 'null'),
    'restaurant_bar,trip_stay_host,venue_gallery,null');
  perform pg_temp.chk('DOORS', 'the form answer maps, with community_host as the default', public.crm_4847_door_icp('form_icp', 'partner_org', 'hosts') || ',' || public.crm_4847_door_icp('form_icp', 'supper', 'hosts'),
    'partner_org,community_host');
  insert into public.crm_icp_doors (door, value, pipeline, icp) values ('booking_icp', 'other', 'hosts', 'community_host');
  perform pg_temp.chk('DOORS', 'a new door row is used at once', public.crm_4571_booking_icp('other'), 'community_host');
  perform pg_temp.lk('DOORS', 'crm_icp_users names the doors that point at an ICP', array_to_string(public.crm_icp_users('hosts', 'trip_stay_host'), '; '), '%the scheduler (booking hotels)%');
  delete from public.crm_icp_doors where icp = 'experience_host';
  perform pg_temp.chk('DOORS', 'an ICP no door or live form uses has no users', cardinality(public.crm_icp_users('hosts', 'experience_host'))::text, '0');
  perform pg_temp.chk('DOORS', 'no ICP list is written in the routing functions',
    (pg_get_functiondef('public.forms_route_submission(uuid)'::regprocedure) ~ 'WHEN ''restaurant_bar'' THEN'
     or pg_get_functiondef('public.crm_4571_booking_icp(text)'::regprocedure) ~ 'WHEN ''restaurants'''
     or pg_get_functiondef('public.crm_icp_users(text,text)'::regprocedure) ~ 'IN \(''restaurant_bar''')::text, 'false');
end;
$t$;

-- ───────────────────────────── ROUTE ─────────────────────────────
do $t$
declare v_ver uuid; r jsonb; v_s1 uuid; v_s2 uuid;
begin
  perform pg_temp.person('seth', $q$select public.crm_rotation_add('NG', 'tao.p14847@test.local', 'Lagos list')::text$q$);
  perform pg_temp.person('seth', $q$select public.crm_rotation_add('NG', 'kemi.p14847@test.local', 'Lagos list')::text$q$);
  perform pg_temp.person('seth', format($q$select public.crm_rotation_pause('NG', 'tao.p14847@test.local', %L::date, 'On leave')::text$q$, (current_date + 7)));
  v_ver := pg_temp.form('round_robin');
  r := pg_temp.submit(v_ver, 'lantern1@p64847.test', 'venue_gallery', '+2340000006001', 'Africa/Lagos');
  perform pg_temp.chk('ROUTE', 'a card is made', r->>'routing_status', 'routed');
  perform pg_temp.chk('ROUTE', 'round robin skips the paused person', pg_temp.owner_of(r->>'crm_record_id'), 'kemi.p14847@test.local');
  perform pg_temp.chk('ROUTE', 'its ICP came from the doors', (select icp from public.crm_records where id = (r->>'crm_record_id')::uuid), 'venue_gallery');
  -- [TEST-MOD #4847] M60: the country is the city's (a London city here), no longer the phone's.
  r := pg_temp.submit(v_ver, 'lantern2@p64847.test', 'restaurant_bar', null, 'Europe/London', '48470000-0000-4000-e000-000000000602');
  perform pg_temp.chk('ROUTE', 'no country: no owner (Up for grabs)', pg_temp.owner_of(r->>'crm_record_id'), 'none');
  -- TEST-MOD #4847 P8 (M23): the table is retired, not just unwritten.
  perform pg_temp.chk('ROUTE', 'form_owner_rotation is gone', coalesce(to_regclass('public.form_owner_rotation')::text, 'gone'), 'gone');
  -- [TEST-MOD #4847] M60 (spec: an unfinished session never makes a card, it links only): the M23 rotation for a
  -- session's card has nothing left to own; a session on no card stays a response.
  v_s1 := gen_random_uuid(); v_s2 := gen_random_uuid();
  insert into public.form_sessions (id, form_id, form_version_id, session_key, name, email, phone_e164, phone_country, answered_count, field_count, page_path)
  values (v_s1, (select form_id from public.form_versions where id = v_ver), v_ver, gen_random_uuid(), 'Lantern Unfinished', 'lantern7@p64847.test', '+2340000006007', 'NG', 2, 6, '/demo'),
         (v_s2, (select form_id from public.form_versions where id = v_ver), v_ver, gen_random_uuid(), 'Lantern Unfinished Two', 'lantern8@p64847.test', null, null, 1, 6, '/demo');
  perform pg_temp.chk('ROUTE', 'an unfinished form''s session makes no card (links only)',
    coalesce(public.forms_session_make_card(v_s1)::text, 'no card') || '|' || coalesce(public.forms_session_make_card(v_s2)::text, 'no card'), 'no card|no card');
end;
$t$;

-- ───────────────────────────── SC29 ─────────────────────────────
do $t$
declare v jsonb; v_ver uuid; r jsonb; v_q text; v_items jsonb; v_actions jsonb;
begin
  v := public.scheduler_qualify('restaurants', '{}'::jsonb, null, 'NG');
  select string_agg(e->>'key', ',' order by o) into v_q from jsonb_array_elements(v->'questions') with ordinality x(e, o);
  perform pg_temp.chk('SC29', 'straight to the scheduler: the five questions first', v_q, 'rb_rev,rb_book,rb_nights,next,dec');
  perform pg_temp.chk('SC29', 'money answers in naira for Nigeria', v->'questions'->0->'answers'->0->>'label', '₦2m or more');
  perform pg_temp.chk('SC29', 'in dollars for the US', public.scheduler_qualify('restaurants', '{}'::jsonb, null, 'US')->'questions'->0->'answers'->0->>'label', '$20k or more');
  -- Grade A and B go to their grade's scheduler (S37 set in Grading), C to the walkthrough.
  select public.grading_4847_items(live_version_id), (select grade_actions from public.grading_rubric_versions where id = live_version_id)
    into v_items, v_actions from public.grading_rubrics where pipeline = 'hosts' and icp = 'restaurant_bar';
  v_actions := jsonb_set(jsonb_set(v_actions, '{A,dest}', '{"kind":"scheduler","scheduler_key":"host-demo-30"}'),
                         '{B,dest}', '{"kind":"scheduler","scheduler_key":"host-demo-20"}');
  perform pg_temp.lk('SC29', 'Grading sets where A and B go (S37), as a new version',
    pg_temp.person('tao', format($q$select public.grading_rubric_save('hosts', 'restaurant_bar', %L::jsonb, null, null, %L::jsonb, 'Demo lengths by grade')::text$q$, v_items, v_actions)), '%"version": 2%');
  v := public.scheduler_qualify('restaurants', '{"rb_rev":"a","rb_book":"a","rb_nights":"a","next":"a","dec":"a"}', null, 'NG');
  perform pg_temp.chk('SC29', 'A gets the 30-minute scheduler', v->'next'->>'kind' || ':' || (v->'next'->>'scheduler_key'), 'slots:host-demo-30');
  v := public.scheduler_qualify('restaurants', '{"rb_rev":"b","rb_book":"a","rb_nights":"b","next":"a","dec":"b"}', null, 'NG');
  perform pg_temp.chk('SC29', 'B gets the 20-minute scheduler', v->'next'->>'kind' || ':' || (v->'next'->>'scheduler_key'), 'slots:host-demo-20');
  v := public.scheduler_qualify('restaurants', '{"rb_rev":"c","rb_book":"c","rb_nights":"c","next":"c","dec":"c"}', null, 'NG');
  perform pg_temp.chk('SC29', 'C sees the walkthrough with a 15-minute talk', v->'next'->>'kind' || ':' || (v->'next'->>'talk_scheduler_key') || ':' || (v->'next'->>'url'),
    'walkthrough:host-talk-15:https://usemingla.com/host/get');
  perform pg_temp.chk('SC29', 'the answer never carries a grade or a score', (v::text ~ '"(grade|score)"')::text, 'false');
  v := public.scheduler_qualify('restaurants', '{"rb_rev":"a","rb_book":"zz"}', null, 'NG');
  perform pg_temp.chk('SC29', 'a made-up answer is asked again', jsonb_array_length(v->'questions')::text, '4');
  -- Came from a form: what the card answered is not asked again.
  v_ver := pg_temp.form('none');
  -- [TEST-MOD #4847] M60: a form's own card is made fully graded, so the half-answered card is a card the person is
  -- already on (by phone); the form's response links to it.
  perform pg_temp.card('sc29', 'hosts', 'Lantern Three', null, '+2340000006003');
  perform public.crm_4847_record_icp_set_core(pg_temp.id('sc29'), 'hosts', array['restaurant_bar'], 'restaurant_bar', 'seth.p14847@test.local');
  insert into public.form_submissions (id, form_id, form_version_id, lead_label, idempotency_key, email, name, phone_e164, answers, page_path, placement, ads_allowed, time_zone)
  values (gen_random_uuid(), (select form_id from public.form_versions where id = v_ver), v_ver, 'host', gen_random_uuid(), 'lantern3@p64847.test', 'Lantern Three',
          '+2340000006003', '{"icp":"restaurant_bar"}', '/demo', 'form_page', true, 'Africa/Lagos')
  returning jsonb_build_object('sub', id) into r;
  r := r || jsonb_build_object('crm_record_id', pg_temp.id('sc29'));
  perform pg_temp.person('tao', format($q$select public.grading_answers_save(%L::uuid, 'hosts', '{"rb_rev":"a","rb_book":"a"}'::jsonb)::text$q$, r->>'crm_record_id'));
  v := public.scheduler_qualify('restaurants', '{}'::jsonb, (r->>'sub')::uuid, 'NG');
  select string_agg(e->>'key', ',' order by o) into v_q from jsonb_array_elements(v->'questions') with ordinality x(e, o);
  perform pg_temp.chk('SC29', 'only what the form did not answer is asked', v_q, 'rb_nights,next,dec');
  v := public.scheduler_qualify('restaurants', '{"rb_nights":"a","next":"a","dec":"a"}', (r->>'sub')::uuid, 'NG');
  perform pg_temp.chk('SC29', 'the carried answers count towards the grade', v->'next'->>'scheduler_key', 'host-demo-30');
  perform pg_temp.chk('SC29', 'no ICP: the page''s own scheduler, nothing asked', public.scheduler_qualify('zzz', '{}'::jsonb, null, 'NG')::text, '{"next": {"kind": "slots"}, "questions": []}');
end;
$t$;

-- ───────────────────────────── CARRY ─────────────────────────────
do $t$
declare v_rec uuid; v text;
begin
  v_rec := pg_temp.card('carry', 'hosts', 'Harmattan Supper P6', 'tao.p14847@test.local');
  update public.crm_records set icp = 'restaurant_bar' where id = v_rec;
  insert into public.book_call_leads (id, booking_key, audience, name, email, icp, social_platform, social_url, call_at, qualify_answers)
  values ('48470000-0000-4000-e000-000000000620', 'p64847-booking-1', 'host', 'Harmattan Supper', 'supper@p64847.test', 'restaurants',
          'instagram', 'https://instagram.com/harmattan_p64847', now() + interval '2 days', '{"rb_rev":"a","rb_book":"b"}');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by)
  values ('48470000-0000-4000-e000-000000000620', v_rec, 'picked', 'tao.p14847@test.local');
  select string_agg(q.key || '=' || a.answer_key || ':' || a.source, ',' order by q.key) into v
    from public.crm_grade_answers a join public.grading_questions q on q.id = a.question_id where a.record_id = v_rec;
  perform pg_temp.chk('CARRY', 'the booking''s answers are on the card, from the scheduler', v, 'rb_book=b:scheduler,rb_rev=a:scheduler');
  perform pg_temp.lk('CARRY', 'the booking keeps at most a small answers object',
    pg_temp.raw(format($q$update public.book_call_leads set qualify_answers = '"x"' where id = %L returning 'x'$q$, '48470000-0000-4000-e000-000000000620')), 'ERR:23514:%');
end;
$t$;

-- ───────────────────────────── DEMO (M15) ─────────────────────────────
do $t$
declare v_rec uuid; v jsonb; v_id uuid;
begin
  v_rec := pg_temp.card('demo', 'hosts', 'Lantern Garden P6', 'tao.p14847@test.local');
  insert into public.crm_alerts (record_id, pipeline, kind, title, due_by, dedupe_key)
  values (v_rec, 'hosts', 'demo_step', 'Confirm the booking', now() + interval '1 day', 'p64847-demo-1') returning id into v_id;
  insert into public.crm_alerts (record_id, pipeline, kind, title, due_by, dedupe_key)
  values (v_rec, 'hosts', 'demo_step', 'Reconfirm 1 hour before', now() + interval '2 days', 'p64847-demo-2');
  v := pg_temp.person('tao', format('select public.crm_record_demo_steps(%L::uuid)::text', v_rec))::jsonb;
  perform pg_temp.chk('DEMO', 'the card''s demo steps, in order', (select string_agg(e->>'title' || ':' || (e->>'done'), ',' order by o) from jsonb_array_elements(v) with ordinality x(e, o)),
    'Confirm the booking:false,Reconfirm 1 hour before:false');
  perform pg_temp.person('tao', format('select public.crm_alert_clear(%L::uuid, %L)::text', v_id, 'Host confirmed on WhatsApp'));
  v := pg_temp.person('tao', format('select public.crm_record_demo_steps(%L::uuid)::text', v_rec))::jsonb;
  perform pg_temp.chk('DEMO', 'a tick shows who and why', (v->0->>'done') || ' ' || (v->0->>'done_by') || ' ' || (v->0->>'reason'), 'true tao.p14847@test.local Host confirmed on WhatsApp');
  perform pg_temp.chk('DEMO', 'anon cannot read demo steps', has_function_privilege('anon', 'public.crm_record_demo_steps(uuid)', 'execute')::text, 'false');
end;
$t$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('GRANTS', 'nobody but the service role calls the scheduler step or reads the doors',
    (has_function_privilege('anon', 'public.scheduler_qualify(text,jsonb,uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public.scheduler_qualify(text,jsonb,uuid,text)', 'execute')
     or has_table_privilege('authenticated', 'public.crm_icp_doors', 'select')
     or has_table_privilege('anon', 'public.crm_icp_doors', 'select'))::text, 'false');
  perform pg_temp.chk('GRANTS', 'the service role does', has_function_privilege('service_role', 'public.scheduler_qualify(text,jsonb,uuid,text)', 'execute')::text, 'true');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 24 then raise exception 'ISSUE-4847 P5 M14 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 P5 M14 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 P5 M14 PASS: % checks', v_n;
end;
$t$;

rollback;
