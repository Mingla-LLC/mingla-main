-- Issue #4847 P2 (M4 grading, M5 lead rotation, M10 alerts / Next up / History, the
-- outreach runner's steps b to d) -- implementor suite on the fully replayed PG17 schema.
-- Everything is rolled back. Fixtures use the demo brands (Harmattan Club, Lantern Room).
--
-- MINGLA-INVARIANT: I-GRADING-VERSIONS-APPEND-ONLY | issue #4847 | grading_4847_versions_frozen refuses UPDATE and DELETE on grading_rubric_versions.
-- MINGLA-INVARIANT: I-GRADING-RULES-BEAT-POINTS | issue #4847 | grading_score applies min rules, then max rules, after the cut-offs.
-- MINGLA-INVARIANT: I-ROTATION-NO-DOUBLE-ASSIGN | issue #4847 | crm_rotation_next takes the chosen row FOR UPDATE SKIP LOCKED.
-- MINGLA-INVARIANT: I-ROTATION-NO-SEEDED-PEOPLE | issue #4847 | crm_lead_rotation is empty after the migrations.
-- MINGLA-INVARIANT: I-A-LEAD-NEVER-SILENT | issue #4847 | crm_4847_a_lead_raise tells the owner, the rotation's pick, or everyone on the list.
-- MINGLA-INVARIANT: I-NEXT-UP-BADGE-CAPPED | issue #4847 | work_next_up count is at most 99.
--
--   SC23  a rubric save makes version n+1; cards graded earlier keep version n and their
--         grade; a version never changes; a question edit re-versions the rubrics that ask it.
--   SC24  five answers give the rubric's score and grade (A from 40, B from 30); rules win
--         (no paid sales is always C; big sellers never below B).
--   SC25  a hand grade needs a reason, keeps the score and shows "set by hand"; answering
--         a question again goes back to the scored grade.
--   SC26  a new A lead with no call is first in the owner's Next up with a call-by time of
--         arrival + 15 minutes in working hours; the owner is told by push and email at once;
--         with no owner the rotation picks someone on shift; with nobody available (or no
--         city) the card is Up for grabs and everyone on the list is told; a call clears it.
--   SC27  the rotation skips paused people and, for an A lead, anyone off shift; two leads
--         in the same second go to two different people; the list goes round.
--   Also: the P1 exits (Grade items after an ICP move, a copied rubric for a new ICP, park
--   returns as Next up items), stale answers, the runner's switch, History, saved views.
--
-- FAILS-ON-REVERT: without the P2 migrations (M4, M5, M10) the first block fails
-- (grading_rubrics does not exist). Deleting "FOR UPDATE OF r SKIP LOCKED" fails SC27;
-- deleting the a_lead trigger fails SC26; deleting the version freeze trigger fails SC23.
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

insert into tx_people (who, id, email) values ('ada', '48470000-0000-4000-c000-000000000204', 'ada.p24847@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people where who = 'ada';
insert into public.admin_team_members (email, role, status, accepted_at) values ('ada.p24847@test.local', 'growth', 'active', now());

-- Cities: one in Nigeria (Lagos), one in the US (New York longitude).
insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
values ('48470000-0000-4000-e000-000000000001', 'p24847-lagos', 'Lagos P2', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5),
       ('48470000-0000-4000-e000-000000000002', 'p24847-nyc', 'New York P2', 'United States', 'US', 40.7, -74.0, 40.6, -74.1, 40.8, -73.9);

create function pg_temp.card(p_k text, p_pipeline text, p_name text, p_icp text, p_city text, p_owner text) returns uuid
language plpgsql as $fn$
declare v text; v_f jsonb;
begin
  v_f := jsonb_strip_nulls(jsonb_build_object('name', p_name, 'icp', p_icp,
           'region_id', case p_city when 'lagos' then '48470000-0000-4000-e000-000000000001' when 'nyc' then '48470000-0000-4000-e000-000000000002' end,
           'owners', case when p_owner is null then '[]'::jsonb else jsonb_build_array(p_owner) end,
           'identifiers', jsonb_build_array(jsonb_build_object('kind', 'email', 'value', lower(replace(p_name, ' ', '')) || '@p24847.test'))));
  v := pg_temp.raw(format('select public.crm_record_create_core(%L, %L::jsonb, %L, NULL)::text', p_pipeline, v_f, 'seth.p14847@test.local'));
  if v like 'ERR:%' then raise exception 'fixture % failed: %', p_k, v; end if;
  return pg_temp.keep(p_k, ((v::jsonb)->'record'->>'id')::uuid);
end;
$fn$;
create function pg_temp.answer(p_who text, p_k text, p_answers jsonb) returns text
language sql as $fn$
  select pg_temp.person(p_who, format('select public.grading_answers_save(%L::uuid, %L, %L::jsonb)::text', pg_temp.id(p_k), 'hosts', p_answers))
$fn$;
create function pg_temp.px(p_k text) returns public.crm_record_pipelines
language sql as $fn$ select * from public.crm_record_pipelines where record_id = pg_temp.id(p_k) and pipeline = 'hosts' $fn$;
create function pg_temp.live(p_icp text) returns uuid
language sql as $fn$ select live_version_id from public.grading_rubrics where pipeline = 'hosts' and icp = p_icp $fn$;
create function pg_temp.vnum(p_id uuid) returns text
language sql as $fn$ select version::text from public.grading_rubric_versions where id = p_id $fn$;
create function pg_temp.outbox(p_who text, p_cat text, p_k text) returns text
language sql as $fn$
  select count(*)::text from public.notification_outbox o
   where o.category_key = p_cat and o.user_id = (select id from tx_people where who = p_who)
     and (o.payload->>'record_id')::uuid = pg_temp.id(p_k)
$fn$;
create function pg_temp.next_up(p_who text) returns jsonb
language sql as $fn$ select pg_temp.person(p_who, 'select public.work_next_up(NULL, ''mine'')::text')::jsonb $fn$;
-- [TEST-MOD #4847 M41] Next up is four boxes of each card's one next action; the old section names map to it:
-- new_a_leads = the call round for a new A-lead, up_for_grabs = Assign it, grade = a grade step (or a grade alert),
-- back_from_park = the round back from park, answers_stale = an open alert (Ask again, or one due before it).
create function pg_temp.section_has(p_nu jsonb, p_section text, p_k text) returns text
language sql as $fn$
  select (exists (select 1 from jsonb_array_elements(p_nu->'sections') s, jsonb_array_elements(s->'items') i
                  where (i->>'record_id')::uuid = pg_temp.id(p_k)
                    and case p_section
                          when 'new_a_leads' then i->>'action' = 'call_round' and i->>'what' like '%new A-lead%'
                          when 'up_for_grabs' then i->>'action' = 'assign'
                          when 'grade' then i->>'verb' in ('grade', 'pick_icp')
                          when 'back_from_park' then i->>'what' like '%back from park%'
                          -- one action per card: the Ask again alert is the action unless an earlier-due alert is
                          when 'answers_stale' then i->>'verb' = 'ask_again' or i->>'action' = 'alert'
                          else s->>'key' = p_section end))::text
$fn$;

-- Shifts: tao works every hour of every day; kemi's hours never include now.
do $t$
declare v_h integer := extract(hour from now() at time zone 'Africa/Lagos')::integer; v text;
begin
  v := pg_temp.person('seth', format($s$select public.outreach_person_settings_set('tao.p14847@test.local', 'Africa/Lagos', '{1,2,3,4,5,6,7}'::smallint[], '00:00', '23:59:59', NULL, 'P2 fixture')::text$s$));
  if v like 'ERR:%' then raise exception 'tao shift: %', v; end if;
  v := pg_temp.person('seth', format($s$select public.outreach_person_settings_set('kemi.p14847@test.local', 'Africa/Lagos', '{1,2,3,4,5,6,7}'::smallint[], %L, %L, NULL, 'P2 fixture')::text$s$,
         case when v_h >= 12 then '01:00' else '13:00' end, case when v_h >= 12 then '02:00' else '14:00' end));
  if v like 'ERR:%' then raise exception 'kemi shift: %', v; end if;
end;
$t$;

-- ───────────────────────────── M4 seed and shape ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('SEED', 'one live rubric per active ICP (7 hosts, 2 creators), all version 1',
    (select string_agg(r.pipeline || ':' || count, ',' order by r.pipeline) from (
       select r.pipeline, count(*)::text from public.grading_rubrics r join public.grading_rubric_versions v on v.id = r.live_version_id
        where v.version = 1 group by 1) r), 'creators:2,hosts:7');
  perform pg_temp.chk('SEED', 'no answers given: every question missing, no grade',
    ((public.grading_score('{}'::jsonb, pg_temp.live('event_organizer'))->>'grade' is null
      and jsonb_array_length(public.grading_score('{}'::jsonb, pg_temp.live('event_organizer'))->'missing') = 5))::text, 'true');
  perform pg_temp.chk('SEED', 'the lead rotation starts empty (no hard-coded person)', (select count(*)::text from public.crm_lead_rotation), '0');
  perform pg_temp.chk('SEED', 'the outreach runner ships off', (select value->>'on' from public.ops_settings where key = 'outreach_runner'), 'false');
end;
$t$;

select pg_temp.card('eo1', 'hosts', 'Harmattan Club P2', 'event_organizer', 'lagos', 'tao.p14847@test.local');
select pg_temp.card('eo2', 'hosts', 'Lantern Room P2', 'event_organizer', 'lagos', 'tao.p14847@test.local');
select pg_temp.card('eo3', 'hosts', 'Harmattan Rooftop P2', 'event_organizer', 'lagos', 'tao.p14847@test.local');

-- ───────────────────────────── SC24 score and grade ─────────────────────────────
do $t$
declare v uuid := pg_temp.live('event_organizer');
begin
  perform pg_temp.chk('SC24', '45 points is A (A from 40)',
    public.grading_score('{"eo_size":"a","eo_freq":"a","eo_tool":"a","next":"a","dec":"b"}', v)->>'grade', 'A');
  perform pg_temp.chk('SC24', 'exactly 40 is A',
    public.grading_score('{"eo_size":"a","eo_freq":"a","eo_tool":"b","next":"b","dec":"a"}', v)->>'score' || '/' ||
    (public.grading_score('{"eo_size":"a","eo_freq":"a","eo_tool":"b","next":"b","dec":"a"}', v)->>'grade'), '40/A');
  perform pg_temp.chk('SC24', '35 is B, 30 is B (B from 30)',
    (public.grading_score('{"eo_size":"a","eo_freq":"a","eo_tool":"b","next":"b","dec":"b"}', v)->>'grade') || '/' ||
    (public.grading_score('{"eo_size":"a","eo_freq":"b","eo_tool":"b","next":"b","dec":"b"}', v)->>'grade'), 'B/B');
  perform pg_temp.chk('SC24', '25 is C',
    public.grading_score('{"eo_size":"b","eo_freq":"b","eo_tool":"b","next":"b","dec":"b"}', v)->>'grade', 'C');
  perform pg_temp.chk('SC24', 'rules beat points: no paid sales is always C, even at 40',
    (public.grading_score('{"eo_size":"a","eo_freq":"a","eo_tool":"c","next":"a","dec":"a"}', v)->>'grade') || '/' ||
    (public.grading_score('{"eo_size":"a","eo_freq":"a","eo_tool":"c","next":"a","dec":"a"}', v)->>'rule_applied'), 'C/No paid sales');
  perform pg_temp.chk('SC24', 'no paid sales decides C before the other answers are in',
    public.grading_score('{"eo_tool":"c"}', v)->>'grade', 'C');
  perform pg_temp.chk('SC24', 'big sellers are never below B (10 points would be C)',
    (public.grading_score('{"eo_size":"a","eo_freq":"c","eo_tool":"b","next":"c","dec":"c"}', v)->>'grade') || '/' ||
    (public.grading_score('{"eo_size":"a","eo_freq":"c","eo_tool":"b","next":"c","dec":"c"}', v)->>'rule_applied'), 'B/Big sellers');
  perform pg_temp.chk('SC24', 'four of five answers: no grade yet, the fifth is missing',
    coalesce(public.grading_score('{"eo_size":"a","eo_freq":"a","eo_tool":"a","next":"a"}', v)->>'grade', 'none') || '/' ||
    (public.grading_score('{"eo_size":"a","eo_freq":"a","eo_tool":"a","next":"a"}', v)->'missing'->>0), 'none/dec');
end;
$t$;

do $t$
declare v text;
begin
  -- kemi answers on the card tao owns (B: 35 points).
  v := pg_temp.answer('kemi', 'eo1', '{"eo_size":"a","eo_freq":"a","eo_tool":"b","next":"b","dec":"b"}');
  perform pg_temp.chk('SC24', 'saving five answers scores the card',
    (v::jsonb->>'grade') || '/' || (v::jsonb->>'score'), 'B/35');
  perform pg_temp.chk('SC24', 'the card holds the grade, score, source and version',
    (select grade || '/' || score || '/' || grade_source || '/' || pg_temp.vnum(rubric_version_id) from pg_temp.px('eo1')), 'B/35/score/1');
  perform pg_temp.lk('SC24', 'an answer that is not one of the question''s three is refused',
    pg_temp.answer('kemi', 'eo1', '{"eo_size":"z"}'), 'ERR:22023:invalid_answer:%');
  perform pg_temp.lk('SC24', 'a question not in the bank is refused',
    pg_temp.answer('kemi', 'eo1', '{"nope":"a"}'), 'ERR:22023:invalid_question:%');
  perform pg_temp.chk('SC24', 'History notes the grade',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('eo1') and body like 'Grade none → B (score 35, rubric v1)%'), '1');
end;
$t$;

-- ───────────────────────────── SC23 versions ─────────────────────────────
do $t$
declare v text; v_old uuid := pg_temp.live('event_organizer'); v_items jsonb := '[{"key":"eo_size"},{"key":"eo_freq"},{"key":"eo_tool"},{"key":"next"},{"key":"dec"}]';
begin
  v := pg_temp.person('seth', format('select public.grading_rubric_save(%L, %L, %L::jsonb, %L::jsonb, NULL, NULL, NULL)::text',
         'hosts', 'event_organizer', v_items, '{"A":30,"B":20}'));
  perform pg_temp.lk('SC23', 'a rubric save needs a reason', v, 'ERR:22023:reason_required:%');
  v := pg_temp.agent('tao', format('select public.grading_rubric_save(%L, %L, %L::jsonb, %L::jsonb, NULL, NULL, %L)::text',
         'hosts', 'event_organizer', v_items, '{"A":30,"B":20}', 'agent try'));
  perform pg_temp.lk('SC23', 'an agent cannot save a rubric', v, 'ERR:42501:needs_a_person:%');
  v := pg_temp.person('tao', format('select public.grading_rubric_save(%L, %L, %L::jsonb, %L::jsonb, NULL, NULL, %L)::text',
         'hosts', 'event_organizer', v_items, '{"A":30,"B":20}', 'Lower the bar for event organisers'));
  perform pg_temp.chk('SC23', 'anyone saving makes version n+1, which goes live', (v::jsonb->>'version') || '/' || pg_temp.vnum(pg_temp.live('event_organizer')), '2/2');
  perform pg_temp.chk('SC23', 'the card graded on v1 keeps v1 and its grade B',
    (select grade || '/' || score || '/' || pg_temp.vnum(rubric_version_id) from pg_temp.px('eo1')), 'B/35/1');
  perform pg_temp.chk('SC23', 'version 1 is still there, unchanged', (select cutoffs->>'A' from public.grading_rubric_versions where id = v_old), '40');
  perform pg_temp.lk('SC23', 'a saved version cannot be edited',
    pg_temp.raw(format('update public.grading_rubric_versions set cutoffs = %L::jsonb where id = %L returning id::text', '{"A":1,"B":0}', v_old)), 'ERR:22023:version_frozen:%');
  perform pg_temp.chk('SC23', 'the reason is kept on the version and in the audit log',
    (select reason from public.grading_rubric_versions where id = pg_temp.live('event_organizer')) || '/' ||
    (select reason from public.admin_audit_log where action = 'grading.rubric_save' order by created_at desc limit 1),
    'Lower the bar for event organisers/Lower the bar for event organisers');
  -- The same answers on a new card are graded on v2 (35 >= 30: A).
  v := pg_temp.answer('kemi', 'eo2', '{"eo_size":"a","eo_freq":"a","eo_tool":"b","next":"b","dec":"b"}');
  perform pg_temp.chk('SC23', 'new grades use the live version', (select grade || '/' || pg_temp.vnum(rubric_version_id) from pg_temp.px('eo2')), 'A/2');
  v := pg_temp.person('seth', format('select public.grading_rubric_save(%L, %L, %L::jsonb, %L::jsonb, NULL, NULL, %L)::text',
         'hosts', 'event_organizer', '[{"key":"eo_size"}]', '{"A":10,"B":20}', 'bad cut-offs'));
  perform pg_temp.lk('SC23', 'A must sit above B', v, 'ERR:22023:invalid_cutoffs:%');
  -- Changing a question makes a new version of every rubric that asks it (S8.18).
  v := pg_temp.person('ada', format('select public.grading_question_save(%L, %L, %L, %L::jsonb, NULL, %L)::text', 'eo_freq',
         'How many paid events a quarter?', 'Ask about paid events only.',
         '[{"key":"a","label":"4 or more","points":10},{"key":"b","label":"1 to 3","points":5},{"key":"c","label":"None","points":0}]',
         'Clearer call wording'));
  perform pg_temp.chk('SC23', 'a question edit re-versions the three rubrics that ask it',
    jsonb_array_length((v::jsonb)->'new_versions')::text || '/' || pg_temp.vnum(pg_temp.live('event_organizer')) || '/' ||
    (select pg_temp.vnum(live_version_id) from public.grading_rubrics where icp = 'partner_org'), '3/3/2');
  perform pg_temp.chk('SC23', 'cards keep their version through a question edit too', (select pg_temp.vnum(rubric_version_id) from pg_temp.px('eo1')), '1');
  v := pg_temp.person('ada', format('select public.grading_question_save(%L, %L, %L, %L::jsonb, NULL, %L)::text', 'eo_freq', 'x', 'x',
         '[{"key":"x","label":"4 or more","points":10},{"key":"b","label":"1 to 3","points":5},{"key":"c","label":"None","points":0}]', 'rename keys'));
  perform pg_temp.lk('SC23', 'answer keys cannot change (cards hold them)', v, 'ERR:22023:answer_keys_fixed:%');
  v := pg_temp.person('ada', format('select public.grading_question_retire(%L, %L)::text', 'eo_freq', 'try'));
  perform pg_temp.lk('SC23', 'a question a rubric asks cannot be retired', v, 'ERR:22023:question_in_use:%');
end;
$t$;

-- ───────────────────────────── SC25 by hand ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.person('tao', format('select public.crm_record_set_grade_by_hand(%L::uuid, %L, %L, NULL)::text', pg_temp.id('eo1'), 'hosts', 'A'));
  perform pg_temp.lk('SC25', 'a grade by hand needs a reason', v, 'ERR:22023:reason_required:%');
  v := pg_temp.person('tao', format('select public.crm_record_set_grade_by_hand(%L::uuid, %L, %L, %L)::text', pg_temp.id('eo1'), 'hosts', 'A', 'Sold out three nights last month'));
  perform pg_temp.chk('SC25', 'set by hand: grade A, the score stays as answered',
    (select grade || '/' || grade_source || '/' || score || '/' || grade_reason from pg_temp.px('eo1')), 'A/hand/35/Sold out three nights last month');
  perform pg_temp.chk('SC25', 'the card shows "set by hand"',
    pg_temp.person('tao', format('select (public.grading_card_get(%L::uuid, %L)->>''set_by_hand'')', pg_temp.id('eo1'), 'hosts')), 'true');
  perform pg_temp.chk('SC25', 'the hand grade and its reason are in History',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('eo1') and body = 'Grade set by hand to A. Sold out three nights last month'), '1');
  v := pg_temp.answer('tao', 'eo1', '{"dec":"a"}');
  perform pg_temp.chk('SC25', 'answering a question again goes back to the scored grade',
    (select grade || '/' || grade_source || '/' || score || '/' || coalesce(grade_reason, 'none') from pg_temp.px('eo1')), 'A/score/40/none');
  perform pg_temp.chk('SC25', 'the card no longer shows "set by hand"',
    pg_temp.person('tao', format('select (public.grading_card_get(%L::uuid, %L)->>''set_by_hand'')', pg_temp.id('eo1'), 'hosts')), 'false');
  perform pg_temp.lk('SC25', 'grades are A, B or C only',
    pg_temp.person('tao', format('select public.crm_record_set_grade_by_hand(%L::uuid, %L, %L, %L)::text', pg_temp.id('eo1'), 'hosts', 'D', 'x')), 'ERR:22023:invalid_grade:%');
end;
$t$;

-- S22.8: a re-asked answer that drops A or B to C parks the card (90 days).
do $t$
declare v text;
begin
  v := pg_temp.answer('tao', 'eo3', '{"eo_size":"b","eo_freq":"a","eo_tool":"b","next":"b","dec":"b"}');   -- 30 on v3: A from 30
  perform pg_temp.chk('S22.8', 'graded A on the live version', (select grade from pg_temp.px('eo3')), 'A');
  v := pg_temp.answer('tao', 'eo3', '{"eo_tool":"c"}');
  perform pg_temp.chk('S22.8', 'a drop to C parks it for 90 days with the Grade C reason',
    (select grade || '/' || (parked_until - public.ops_today(NULL))::text || '/' || parked_reason from pg_temp.px('eo3')), 'C/90/Grade C: No paid sales');
end;
$t$;

-- ───────────────────────────── SC26 A-lead alerts ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('SC26', 'call-by in hours: arrival + 15 minutes',
    to_char(public.crm_4847_call_by('2026-12-09 10:00 Africa/Lagos', 'Africa/Lagos', 15) at time zone 'Africa/Lagos', 'Dy HH24:MI'), 'Wed 10:15');
  perform pg_temp.chk('SC26', 'call-by near closing runs into the next working morning',
    to_char(public.crm_4847_call_by('2026-12-09 18:50 Africa/Lagos', 'Africa/Lagos', 15) at time zone 'Africa/Lagos', 'Dy HH24:MI'), 'Thu 09:05');
  perform pg_temp.chk('SC26', 'out of hours on a Friday: first thing Monday',
    to_char(public.crm_4847_call_by('2026-12-11 20:00 Africa/Lagos', 'Africa/Lagos', 15) at time zone 'Africa/Lagos', 'Dy HH24:MI'), 'Mon 09:15');
  perform pg_temp.chk('SC26', 'early morning: 09:15 that day',
    to_char(public.crm_4847_call_by('2026-12-09 07:00 Africa/Lagos', 'Africa/Lagos', 15) at time zone 'Africa/Lagos', 'Dy HH24:MI'), 'Wed 09:15');
  perform pg_temp.chk('SC26', 'a US city uses its own clock',
    to_char(public.crm_4847_call_by('2026-12-09 10:00 America/New_York', 'America/New_York', 15) at time zone 'America/New_York', 'HH24:MI'), '10:15');
end;
$t$;

-- eo2 became A above (kemi answered, tao owns it).
do $t$
declare a public.crm_alerts; nu jsonb;
begin
  select * into a from public.crm_alerts where record_id = pg_temp.id('eo2') and kind = 'a_lead';
  perform pg_temp.chk('SC26', 'a new A lead with no call gets an alert at once', (a.id is not null and a.cleared_at is null)::text, 'true');
  perform pg_temp.chk('SC26', 'its call-by time is arrival + 15 minutes in the card''s working hours',
    (a.due_by = public.crm_4847_call_by((pg_temp.px('eo2')).joined_at, 'Africa/Lagos', 15))::text, 'true');
  nu := pg_temp.next_up('tao');
  -- The call round is due within the hour, so in the last hour of the owner's day (22:00-23:00 UTC for
  -- Lagos) it falls on tomorrow and Next up rightly puts it in Coming up; asserting Due today then made
  -- this suite fail for one hour every night. Read the box against the item's own due time and Next up's
  -- own now/today/zone: Overdue when past, Overdue or Due today when due today, else Coming up.
  perform pg_temp.chk('SC26', 'it is in the owner''s Overdue or Due today (due within the hour; Coming up across midnight)',
    (select string_agg(
              (case when (i->>'due')::timestamptz < (nu->>'now')::timestamptz then s->>'key' in ('overdue')
                    when ((i->>'due')::timestamptz at time zone (nu->>'time_zone'))::date = (nu->>'today')::date
                      then s->>'key' in ('overdue', 'today')
                    else s->>'key' = 'soon' end)::text, ',')
       from jsonb_array_elements(nu->'sections') s, jsonb_array_elements(s->'items') i
      where (i->>'record_id')::uuid = pg_temp.id('eo2')), 'true');
  perform pg_temp.chk('SC26', 'the call round is due within the hour',
    (select string_agg(((i->>'due')::timestamptz between (nu->>'now')::timestamptz
                         and (nu->>'now')::timestamptz + interval '1 hour')::text, ',')
       from jsonb_array_elements(nu->'sections') s, jsonb_array_elements(s->'items') i
      where (i->>'record_id')::uuid = pg_temp.id('eo2')), 'true');
  perform pg_temp.chk('SC26', 'with the card in it', pg_temp.section_has(nu, 'new_a_leads', 'eo2'), 'true');
  perform pg_temp.chk('SC26', 'the owner gets an email at once (admin.team_mention)', pg_temp.outbox('tao', 'admin.team_mention', 'eo2'), '1');
  perform pg_temp.chk('SC26', 'and a Host app push (business.team_mention, held in quiet hours by the drain)', pg_temp.outbox('tao', 'business.team_mention', 'eo2'), '1');
  perform pg_temp.chk('SC26', 'the push says what it is (reason a_lead)',
    (select payload->>'reason' from public.notification_outbox where category_key = 'business.team_mention' and (payload->>'record_id')::uuid = pg_temp.id('eo2')), 'a_lead');
  perform pg_temp.chk('SC26', 'nobody else is told', (select count(*)::text from public.notification_outbox where (payload->>'record_id')::uuid = pg_temp.id('eo2')), '2');
  perform pg_temp.chk('SC26', 'it is not in kemi''s Next up', pg_temp.section_has(pg_temp.next_up('kemi'), 'new_a_leads', 'eo2'), 'false');
  -- P8: the call-by is arrival + 15 minutes, which runs into tomorrow late in the evening (Lagos); the badge counts
  -- the item exactly when its call-by falls on the owner's today, whatever the clock says when CI runs.
  perform pg_temp.chk('SC26', 'the badge counts it when its call-by is today',
    ((nu->>'count')::integer >= 1)::text,
    (select (((i->>'due')::timestamptz at time zone (nu->>'time_zone'))::date <= (nu->>'today')::date)::text
       from jsonb_array_elements(nu->'sections') x, jsonb_array_elements(x->'items') i
      where (i->>'record_id')::uuid = pg_temp.id('eo2')));
  -- A call outcome clears it.
  insert into public.crm_activity (record_id, kind, actor_email, body, channel, direction, occurred_at, call_outcome)
  values (pg_temp.id('eo2'), 'touch', 'tao.p14847@test.local', 'call', 'phone', 'outbound', now(), 'spoke_follow_up');
  perform pg_temp.chk('SC26', 'a logged call outcome clears the alert',
    (select (cleared_at is not null)::text || '/' || cleared_by from public.crm_alerts where id = a.id), 'true/tao.p14847@test.local');
  perform pg_temp.chk('SC26', 'and it leaves Next up', pg_temp.section_has(pg_temp.next_up('tao'), 'new_a_leads', 'eo2'), 'false');
end;
$t$;

-- No owner: the lead rotation. kemi is first on the list but off shift; tao is on shift.
do $t$
declare v text;
begin
  v := pg_temp.person('seth', $s$select public.crm_rotation_add('NG', 'kemi.p14847@test.local', NULL)::text$s$);
  perform pg_temp.lk('SC27', 'adding to the rotation needs a reason', v, 'ERR:22023:reason_required:%');
  v := pg_temp.agent('tao', $s$select public.crm_rotation_add('NG', 'kemi.p14847@test.local', 'agent')::text$s$);
  perform pg_temp.lk('SC27', 'an agent cannot change the rotation', v, 'ERR:42501:needs_a_person:%');
  v := pg_temp.person('ada', $s$select public.crm_rotation_add('NG', 'kemi.p14847@test.local', 'Kemi takes Lagos leads')::text$s$);
  v := pg_temp.person('ada', $s$select public.crm_rotation_add('NG', 'tao.p14847@test.local', 'Tao takes Lagos leads')::text$s$);
  v := pg_temp.person('ada', $s$select public.crm_rotation_add('US', 'ada.p24847@test.local', 'Ada takes US leads')::text$s$);
  perform pg_temp.chk('SC27', 'the list keeps its order', (select string_agg(person_email, ',' order by position) from public.crm_lead_rotation where country_code = 'NG'),
    'kemi.p14847@test.local,tao.p14847@test.local');
  perform pg_temp.lk('SC27', 'someone not on the team cannot be added',
    pg_temp.person('ada', $s$select public.crm_rotation_add('NG', 'stranger@p24847.test', 'x')::text$s$), 'ERR:22023:not_on_team:%');
  perform pg_temp.chk('SC27', 'every change is logged with who and why',
    (select count(*)::text || '/' || min(reason) from public.crm_lead_rotation_events where country_code = 'NG'), '2/Kemi takes Lagos leads');
end;
$t$;

select pg_temp.card('rot1', 'hosts', 'Harmattan Club Lekki P2', 'event_organizer', 'lagos', NULL);
do $t$
declare v text; a public.crm_alerts;
begin
  v := pg_temp.answer('ada', 'rot1', '{"eo_size":"a","eo_freq":"a","eo_tool":"a","next":"a","dec":"a"}');
  select * into a from public.crm_alerts where record_id = pg_temp.id('rot1') and kind = 'a_lead';
  perform pg_temp.chk('SC26', 'with no owner, the rotation picks someone on shift (tao), who becomes the owner',
    (select string_agg(owner_email || ':' || added_by || ':' || is_main, ',') from public.crm_record_owners where record_id = pg_temp.id('rot1')),
    'tao.p14847@test.local:rotation:true');
  perform pg_temp.chk('SC27', 'the A lead skipped kemi, who is first but off shift', a.meta->>'owner', 'tao.p14847@test.local');
  perform pg_temp.chk('SC26', 'the picked person is told by push and email',
    pg_temp.outbox('tao', 'admin.team_mention', 'rot1') || '/' || pg_temp.outbox('tao', 'business.team_mention', 'rot1') || '/' ||
    pg_temp.outbox('kemi', 'admin.team_mention', 'rot1'), '1/1/0');
  perform pg_temp.chk('SC26', 'History says who it went to and who was told',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('rot1') and via = 'system' and body like 'New A lead. Call by %Given to % by the lead rotation.%Told: %'), '1');
end;
$t$;

-- Nobody available: tao paused, kemi off shift: Up for grabs, everyone on the list told.
do $t$
declare v text;
begin
  v := pg_temp.person('ada', $s$select public.crm_rotation_pause('NG', 'tao.p14847@test.local', NULL, NULL)::text$s$);
  perform pg_temp.lk('SC27', 'a pause needs a reason', v, 'ERR:22023:reason_required:%');
  v := pg_temp.person('ada', format($s$select public.crm_rotation_pause('NG', 'tao.p14847@test.local', %L::date, 'On leave')::text$s$, public.ops_today(NULL) + 3));
  perform pg_temp.chk('SC27', 'paused people show as paused, with the reason',
    (select p->>'status' || '/' || (p->>'pause_reason') from jsonb_array_elements((v::jsonb)->'people') p where p->>'email' = 'tao.p14847@test.local'), 'paused/On leave');
  perform pg_temp.chk('SC27', 'the rotation skips paused people (and kemi is off shift for an A lead)', coalesce(public.crm_rotation_next('NG', true), 'nobody'), 'nobody');
end;
$t$;
select pg_temp.card('rot2', 'hosts', 'Lantern Room Ikoyi P2', 'event_organizer', 'lagos', NULL);
do $t$
declare v text; nu jsonb;
begin
  v := pg_temp.answer('ada', 'rot2', '{"eo_size":"a","eo_freq":"a","eo_tool":"a","next":"a","dec":"a"}');
  perform pg_temp.chk('SC26', 'nobody available: the card stays without an owner (Up for grabs)',
    (select count(*)::text from public.crm_record_owners where record_id = pg_temp.id('rot2')), '0');
  perform pg_temp.chk('SC26', 'and everyone on the list is told (paused and off shift included)',
    pg_temp.outbox('tao', 'admin.team_mention', 'rot2') || '/' || pg_temp.outbox('kemi', 'admin.team_mention', 'rot2') || '/' ||
    pg_temp.outbox('ada', 'admin.team_mention', 'rot2'), '1/1/0');
  -- [TEST-MOD #4847 M41] a card nobody owns is in Team › Needs an owner (Assign it), for anyone to pick up.
  nu := pg_temp.person('kemi', 'select public.work_next_up(NULL, ''team'')::text')::jsonb;
  perform pg_temp.chk('SC26', 'it shows in Needs an owner for anyone', pg_temp.section_has(nu, 'up_for_grabs', 'rot2'), 'true');
  perform pg_temp.chk('SC26', 'Needs an owner is the Team''s last box', nu->'sections'->3->>'title', 'Needs an owner');
  perform pg_temp.chk('SC26', 'its row says what is waiting',
    (select i->>'what' from jsonb_array_elements(nu->'sections'->3->'items') i where (i->>'record_id')::uuid = pg_temp.id('rot2')), 'Assign it');
end;
$t$;
-- No city: Up for grabs, every list told (Seth Q4).
select pg_temp.card('nocity', 'hosts', 'Harmattan Pop-up P2', 'event_organizer', NULL, NULL);
do $t$
declare v text;
begin
  v := pg_temp.person('ada', $s$select public.crm_rotation_unpause('NG', 'tao.p14847@test.local', 'Back from leave')::text$s$);
  v := pg_temp.answer('ada', 'nocity', '{"eo_size":"a","eo_freq":"a","eo_tool":"a","next":"a","dec":"a"}');
  perform pg_temp.chk('SC26', 'a card with no city is never given out by the rotation (Q4)',
    (select count(*)::text from public.crm_record_owners where record_id = pg_temp.id('nocity')), '0');
  perform pg_temp.chk('SC26', 'everyone on every list is told',
    pg_temp.outbox('tao', 'admin.team_mention', 'nocity') || '/' || pg_temp.outbox('kemi', 'admin.team_mention', 'nocity') || '/' ||
    pg_temp.outbox('ada', 'admin.team_mention', 'nocity'), '1/1/1');
end;
$t$;
-- An old card graded A today is not a new lead.
select pg_temp.card('old1', 'hosts', 'Lantern Room Old P2', 'event_organizer', 'lagos', 'tao.p14847@test.local');
do $t$
declare v text;
begin
  update public.crm_record_pipelines set joined_at = now() - interval '3 hours' where record_id = pg_temp.id('old1');
  v := pg_temp.answer('ada', 'old1', '{"eo_size":"a","eo_freq":"a","eo_tool":"a","next":"a","dec":"a"}');
  perform pg_temp.chk('SC26', 'a card that arrived more than 2 hours ago gets no A-lead alert',
    (select grade from pg_temp.px('old1')) || '/' || (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('old1')), 'A/0');
end;
$t$;

-- ───────────────────────────── SC27 rotation ─────────────────────────────
do $t$
declare v_a text; v_b text; v_c text; v_n integer;
begin
  -- Not an A lead: off-shift people are given leads too.
  update public.crm_lead_rotation set last_assigned_at = null where country_code = 'NG';
  perform pg_temp.chk('SC27', 'a B or C lead does not skip someone off shift', public.crm_rotation_next('NG', false), 'kemi.p14847@test.local');
  -- Two leads in the same second (one statement) go to two different people.
  select public.crm_rotation_next('NG', false), public.crm_rotation_next('NG', false) into v_a, v_b;
  perform pg_temp.chk('SC27', 'two leads in the same second go to two different people', (v_a <> v_b)::text || '/' || v_a || '/' || v_b,
    'true/tao.p14847@test.local/kemi.p14847@test.local');
  -- The list goes round: three more leads alternate.
  select string_agg(public.crm_rotation_next('NG', false), ',') into v_c from generate_series(1, 3);
  perform pg_temp.chk('SC27', 'the list goes round', v_c, 'tao.p14847@test.local,kemi.p14847@test.local,tao.p14847@test.local');
  perform pg_temp.chk('SC27', 'the chosen row is locked FOR UPDATE SKIP LOCKED',
    ((select prosrc from pg_proc where oid = 'public.crm_rotation_next(text,boolean,timestamptz)'::regprocedure) like '%FOR UPDATE OF r SKIP LOCKED%')::text, 'true');
  perform pg_temp.chk('SC27', 'a country with no list, or no city, gives nobody', coalesce(public.crm_rotation_next(NULL, true), 'nobody') || '/' || coalesce(public.crm_rotation_next('GH', true), 'nobody'), 'nobody/nobody');
  perform pg_temp.chk('SC27', 'move changes the order',
    (select string_agg(p->>'email', ',' order by (p->>'position')::int) from jsonb_array_elements(
      (pg_temp.person('ada', $s$select public.crm_rotation_move('NG', 'tao.p14847@test.local', 1, 'Tao first on Mondays')::text$s$)::jsonb)->'people') p),
    'tao.p14847@test.local,kemi.p14847@test.local');
  perform pg_temp.chk('SC27', 'remove keeps the leads they own',
    (select count(*)::text from jsonb_array_elements((pg_temp.person('ada', $s$select public.crm_rotation_remove('NG', 'tao.p14847@test.local', 'Moving to US')::text$s$)::jsonb)->'people'))
    || '/' || (select count(*)::text from public.crm_record_owners where record_id = pg_temp.id('rot1') and owner_email = 'tao.p14847@test.local'), '1/1');
  update public.admin_team_members set status = 'revoked' where email = 'kemi.p14847@test.local';
  perform pg_temp.chk('SC27', 'someone who left the team is skipped', coalesce(public.crm_rotation_next('NG', false), 'nobody'), 'nobody');
  update public.admin_team_members set status = 'active' where email = 'kemi.p14847@test.local';
  perform pg_temp.lk('SC27', 'working hours for someone else need a reason',
    pg_temp.person('ada', $s$select public.outreach_person_settings_set('kemi.p14847@test.local', 'Africa/Lagos')::text$s$), 'ERR:22023:reason_required:%');
  perform pg_temp.lk('SC27', 'working hours must start before they end',
    pg_temp.person('ada', $s$select public.outreach_person_settings_set(NULL, 'Africa/Lagos', NULL, '18:00', '09:00')::text$s$), 'ERR:22023:invalid_hours:%');
end;
$t$;

-- ───────────────────────────── P1 exits: Grade items, park returns, stale answers, runner ─────────────────────────────
select pg_temp.card('mv1', 'creators', 'Ada Creates P2', 'ambassador', 'lagos', 'kemi.p14847@test.local');
create function pg_temp.cx(p_k text) returns public.crm_record_pipelines
language sql as $fn$ select * from public.crm_record_pipelines where record_id = pg_temp.id(p_k) and pipeline = 'creators' $fn$;
do $t$
declare v text; nu jsonb;
begin
  v := pg_temp.person('kemi', format('select public.grading_answers_save(%L::uuid, %L, %L::jsonb)::text', pg_temp.id('mv1'), 'creators',
         '{"cr_reach":"a","cr_fit":"a","cr_eng":"a","cr_avail":"a","cr_rate":"a"}'));
  perform pg_temp.chk('SC10', 'graded on ambassador', (select grade from pg_temp.cx('mv1')), 'A');
  -- Ambassador is the ICP no form or router uses (the P1 report): retire it into one-off content.
  v := pg_temp.person('seth', $s$select public.crm_icp_retire('creators', 'ambassador', 'ugc_one_off', 'Fold ambassadors into one-off content')::text$s$);
  perform pg_temp.chk('SC10', 'the retire with move_to went through', ((v::jsonb->>'cards_moved')::integer >= 1)::text, 'true');
  perform pg_temp.chk('SC10', 'the moved card is re-graded on the new rubric (questions it was not asked: no grade)',
    coalesce((select grade from pg_temp.cx('mv1')), 'none') || '/' ||
    (select r.icp from public.grading_rubric_versions v join public.grading_rubrics r on r.id = v.rubric_id where v.id = (pg_temp.cx('mv1')).rubric_version_id),
    'none/ugc_one_off');
  perform pg_temp.chk('SC10', 'answers both rubrics share carry over (cr_fit, cr_avail, cr_rate)',
    (select (public.grading_score(public.grading_4847_card_answers(pg_temp.id('mv1'), 'creators'),
              (select live_version_id from public.grading_rubrics where pipeline = 'creators' and icp = 'ugc_one_off'))->'missing')::text), '["ug_port", "ug_turn"]');
  nu := pg_temp.next_up('kemi');
  perform pg_temp.chk('SC10', 'and it is in its owner''s Next up under Grade', pg_temp.section_has(nu, 'grade', 'mv1'), 'true');
  v := pg_temp.person('kemi', format('select public.grading_answers_save(%L::uuid, %L, %L::jsonb)::text', pg_temp.id('mv1'), 'creators', '{"ug_port":"a","ug_turn":"a"}'));
  perform pg_temp.chk('SC10', 'grading it clears the Grade item',
    (select (cleared_at is not null)::text from public.crm_alerts where record_id = pg_temp.id('mv1') and kind = 'grade'), 'true');
end;
$t$;

-- A new ICP added with a rubric copied from another (M1 hook).
do $t$
declare v text;
begin
  v := pg_temp.person('seth', $s$select public.crm_icp_add('hosts', 'Rooftop bars', NULL, 'restaurant_bar', 'Rooftops sell differently')::text$s$);
  perform pg_temp.chk('S26.8', 'a new ICP copied from another gets that rubric as its version 1',
    (select pg_temp.vnum(r.live_version_id) || '/' || (select v2.questions::text = v1.questions::text from public.grading_rubric_versions v1, public.grading_rubric_versions v2
                                                         where v1.id = pg_temp.live('restaurant_bar') and v2.id = r.live_version_id)::text
       from public.grading_rubrics r where r.pipeline = 'hosts' and r.icp = 'rooftop_bars'), '1/true');
  v := pg_temp.person('seth', $s$select public.crm_icp_add('hosts', 'Supper clubs', NULL, NULL, 'New kind of host')::text$s$);
  perform pg_temp.chk('S26.8', 'without a copy it shows Grading''s empty state (no rubric)',
    (select (e->'rubric' = 'null'::jsonb)::text from jsonb_array_elements(pg_temp.person('seth', $s$select public.grading_rubrics_get('hosts')::text$s$)::jsonb) e
      where e->>'icp' = 'supper_clubs'), 'true');
end;
$t$;

-- Park returns become Next up items (M3 exit).
do $t$
begin
  update public.crm_record_pipelines set parked_until = public.ops_today(NULL) where record_id = pg_temp.id('eo3');
  perform pg_temp.chk('S21', 'the runner is off: its steps do nothing', public.outreach_runner_step('unpark')->>'skipped', 'off');
  update public.ops_settings set value = '{"on": true}' where key = 'outreach_runner';
  perform pg_temp.chk('S21', 'step (b) brings the card back', public.outreach_runner_step('unpark')->>'done', '1');
  perform pg_temp.chk('S21', 'as a Back from park item for the owner',
    pg_temp.section_has(pg_temp.next_up('tao'), 'back_from_park', 'eo3'), 'true');
  perform pg_temp.chk('S21', 'next_action is not written any more', coalesce((select next_action from public.crm_records where id = pg_temp.id('eo3')), 'none'), 'none');
  insert into public.crm_activity (record_id, kind, actor_email, body, channel, direction, occurred_at)
  values (pg_temp.id('eo3'), 'touch', 'tao.p14847@test.local', 'hi', 'whatsapp', 'outbound', now());
  perform pg_temp.chk('S21', 'getting back in touch clears it',
    (select (cleared_at is not null)::text from public.crm_alerts where record_id = pg_temp.id('eo3') and kind = 'park_return'), 'true');
  perform pg_temp.lk('S21', 'an unknown step is refused', pg_temp.raw($s$select public.outreach_runner_step('x')::text$s$), 'ERR:22023:invalid_step:%');
end;
$t$;

-- Stale answers become Ask again items (step d); asking again clears them.
do $t$
declare v text;
begin
  update public.crm_grade_answers set expires_at = now() - interval '1 day'
   where record_id = pg_temp.id('eo1') and question_id = (select id from public.grading_questions where key = 'next');
  perform pg_temp.chk('S22.5', 'step (d) raises one Ask again item', public.outreach_runner_step('stale_answers')->>'done', '1');
  perform pg_temp.chk('S22.5', 'a second run adds nothing', public.outreach_runner_step('stale_answers')->>'done', '0');
  perform pg_temp.chk('S22.5', 'it is in the owner''s Next up', pg_temp.section_has(pg_temp.next_up('tao'), 'answers_stale', 'eo1'), 'true');
  perform pg_temp.chk('S22.5', 'the panel marks the answer stale',
    (select q->'answer'->>'stale' from jsonb_array_elements(pg_temp.person('tao', format('select public.grading_card_get(%L::uuid, %L)::text', pg_temp.id('eo1'), 'hosts'))::jsonb->'questions') q
      where q->>'key' = 'next'), 'true');
  perform pg_temp.chk('S22.5', 'the grade stays until asked', (select grade from pg_temp.px('eo1')), 'A');
  v := pg_temp.person('tao', format('select public.grading_answers_save(%L::uuid, %L, %L::jsonb, %L, %L::jsonb)::text', pg_temp.id('eo1'), 'hosts',
         '{"next":"a"}', 'call', jsonb_build_object('next', (public.ops_today(NULL) + 20)::text)));
  perform pg_temp.chk('S22.5', 'asking again clears it and sets the new date',
    (select (cleared_at is not null)::text from public.crm_alerts where record_id = pg_temp.id('eo1') and kind = 'answer_stale') || '/' ||
    (select (expires_at::date - public.ops_today(NULL))::text from public.crm_grade_answers
      where record_id = pg_temp.id('eo1') and question_id = (select id from public.grading_questions where key = 'next')), 'true/21');
  update public.ops_settings set value = '{"on": false}' where key = 'outreach_runner';
end;
$t$;

-- The A-lead sweep (step c) catches an A written with triggers off.
select pg_temp.card('sw1', 'hosts', 'Lantern Room Sweep P2', 'event_organizer', 'lagos', 'kemi.p14847@test.local');
do $t$
begin
  set local session_replication_role = replica;
  update public.crm_record_pipelines set grade = 'A', grade_source = 'score', score = 50 where record_id = pg_temp.id('sw1');
  set local session_replication_role = origin;
  perform pg_temp.chk('S22.4', 'no alert yet (triggers were off)', (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('sw1')), '0');
  update public.ops_settings set value = '{"on": true}' where key = 'outreach_runner';
  perform pg_temp.chk('S22.4', 'step (c) raises it', public.outreach_runner_step('a_leads')->>'done', '1');
  perform pg_temp.chk('S22.4', 'once only', public.outreach_runner_step('a_leads')->>'done', '0');
  update public.ops_settings set value = '{"on": false}' where key = 'outreach_runner';
end;
$t$;

-- ───────────────────────────── History ─────────────────────────────
do $t$
declare h jsonb; h2 jsonb; v text;
begin
  h := pg_temp.person('tao', format('select public.crm_history(%L::uuid, %L, NULL, NULL, 50)::text', pg_temp.id('eo1'), 'all'))::jsonb;
  perform pg_temp.chk('HIST', 'History has the card''s created row', (select count(*)::text from jsonb_array_elements(h->'items') i where i->>'what' = 'Card made'), '1');
  perform pg_temp.chk('HIST', 'newest first', ((h->'items'->0->>'at')::timestamptz >= (h->'items'->-1->>'at')::timestamptz)::text, 'true');
  perform pg_temp.chk('HIST', 'the grade by hand shows once, with its reason (audit rows that repeat a note are left out)',
    (select count(*)::text from jsonb_array_elements(h->'items') i where i->>'detail' like 'Grade set by hand to A.%' or i->>'what' = 'grade by hand'), '1');
  h := pg_temp.person('tao', format('select public.crm_history(%L::uuid, %L, %L, NULL, 50)::text', pg_temp.id('eo2'), 'calls_messages', 'hosts'))::jsonb;
  perform pg_temp.chk('HIST', 'Calls and messages shows the call, tagged with its pipeline',
    (select string_agg(i->>'what' || '@' || (i->>'pipeline'), ',') from jsonb_array_elements(h->'items') i), 'Call: spoke follow up@Both');
  h := pg_temp.person('tao', format('select public.crm_history(%L::uuid, %L, NULL, NULL, 50)::text', pg_temp.id('rot1'), 'automations'))::jsonb;
  perform pg_temp.chk('HIST', 'Automations shows what Mingla did, with who was told',
    (select count(*)::text from jsonb_array_elements(h->'items') i where i->>'kind' = 'alert' and i->'told' is not null and i->>'pipeline' = 'Hosts'), '1');
  -- Owners changed with a reason: a Change row with the reason.
  v := pg_temp.person('tao', format('select public.crm_record_owners_set(%L::uuid, %L, %L::text[], %L, %L)::text', pg_temp.id('rot1'), 'hosts',
         '{tao.p14847@test.local,kemi.p14847@test.local}', 'tao.p14847@test.local', 'Kemi helps on Lekki'));
  h := pg_temp.person('tao', format('select public.crm_history(%L::uuid, %L, NULL, NULL, 50)::text', pg_temp.id('rot1'), 'changes'))::jsonb;
  perform pg_temp.chk('HIST', 'Changes shows a field change with who and why',
    (select i->>'reason' || '/' || (i->>'who') from jsonb_array_elements(h->'items') i where i->>'kind' = 'change' limit 1), 'Kemi helps on Lekki/' || public.ops_name('tao.p14847@test.local'));
  -- Paging: 2 rows a page, the next page starts before the last row.
  h := pg_temp.person('tao', format('select public.crm_history(%L::uuid, %L, NULL, NULL, 2)::text', pg_temp.id('eo1'), 'all'))::jsonb;
  h2 := pg_temp.person('tao', format('select public.crm_history(%L::uuid, %L, NULL, %L::timestamptz, 2)::text', pg_temp.id('eo1'), 'all', h->>'next_before'))::jsonb;
  perform pg_temp.chk('HIST', 'pages hold the limit and the next page is older',
    jsonb_array_length(h->'items')::text || '/' || ((h2->'items'->0->>'at')::timestamptz < (h->>'next_before')::timestamptz)::text, '2/true');
  perform pg_temp.lk('HIST', 'an unknown filter is refused',
    pg_temp.person('tao', format('select public.crm_history(%L::uuid, %L)::text', pg_temp.id('eo1'), 'gossip')), 'ERR:22023:invalid_filter:%');
end;
$t$;

-- ───────────────────────────── Next up badge and saved views ─────────────────────────────
do $t$
declare nu jsonb; v text;
begin
  nu := pg_temp.person('seth', 'select public.work_next_up(NULL, ''team'')::text')::jsonb;
  -- #4847 M6 (S16.3): Confirm demos (the demo steps that replaced the demo Work cards) comes after Up for grabs.
  perform pg_temp.chk('NEXTUP', 'the sections come in the S2 order',
    -- [TEST-MOD #4847 M41] four boxes: Overdue, Due today, Coming up, Needs an owner (Team).
    (select string_agg(s->>'key', ',' order by o) from jsonb_array_elements(nu->'sections') with ordinality t(s, o)),
    'overdue,today,soon,need');
  perform pg_temp.chk('NEXTUP', 'the badge is capped at 99', ((nu->>'count')::integer <= 99)::text, 'true');
  -- 120 open items due yesterday on one card tao owns.
  -- [TEST-MOD #4847 M41] a host card has one next action, so the 120 are Work cards tao owns, due yesterday.
  insert into public.ops_work_cards (title, instructions, done_means, status, due_on, due_source, sprint_id, plan, created_by, updated_by)
  select 'P2 badge task ' || g, 'A task to count in the badge', 'It is counted', 'todo', current_date - 1, 'explicit', public.ops_sprint_ensure(current_date), '[]',
         'tao.p14847@test.local', 'tao.p14847@test.local' from generate_series(1, 120) g;
  insert into public.ops_work_people (card_id, email, role, added_by)
  select w.id, 'tao.p14847@test.local', 'owner', 'tao.p14847@test.local' from public.ops_work_cards w where w.title like 'P2 badge task %';
  nu := pg_temp.next_up('tao');
  perform pg_temp.chk('NEXTUP', 'more than 99 due: the badge reads 99 and says it is capped', (nu->>'count') || '/' || (nu->>'count_capped'), '99/true');
  perform pg_temp.lk('NEXTUP', 'an unknown scope is refused', pg_temp.person('tao', 'select public.work_next_up(NULL, ''everyone'')::text'), 'ERR:22023:invalid_scope:%');
  v := pg_temp.person('tao', $s$select public.ops_saved_view_save(NULL, 'My Lagos A leads', '{"grade":["A"],"city":["Lagos"]}'::jsonb, false)::text$s$);
  perform pg_temp.chk('VIEWS', 'a saved view is personal by default',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('kemi', 'select public.ops_saved_views_list()::text')::jsonb)), '0');
  v := pg_temp.person('tao', format('select public.ops_saved_view_save(%L::uuid, NULL, NULL, true)::text', (v::jsonb)->>'id'));
  perform pg_temp.chk('VIEWS', 'Share with team puts it in everyone''s row',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('kemi', 'select public.ops_saved_views_list()::text')::jsonb)), '1');
  perform pg_temp.lk('VIEWS', 'only its owner can delete it',
    pg_temp.person('kemi', format('select public.ops_saved_view_delete(%L::uuid)::text', (v::jsonb)->>'id')), 'ERR:P0002:not_found:%');
end;
$t$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
declare v_t text;
begin
  foreach v_t in array array['public.grading_questions','public.grading_rubrics','public.grading_rubric_versions','public.crm_grade_answers',
                             'public.crm_lead_rotation','public.crm_lead_rotation_events','public.outreach_person_settings',
                             'public.crm_alerts','public.ops_saved_views','public.crm_upload_tokens'] loop
    perform pg_temp.chk('GRANTS', v_t || ' has no client access and no policy',
      (has_table_privilege('authenticated', v_t, 'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('anon', v_t, 'SELECT')
       or exists (select 1 from pg_policies p where p.schemaname || '.' || p.tablename = v_t))::text, 'false');
  end loop;
  perform pg_temp.chk('GRANTS', 'the rotation, the regrade and the runner are the server''s only',
    (has_function_privilege('authenticated', 'public.crm_rotation_next(text,boolean,timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.crm_4847_regrade(uuid,text,uuid,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.outreach_runner_step(text)', 'execute')
     or has_function_privilege('anon', 'public.work_next_up(text,text)', 'execute'))::text, 'false');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 100 then raise exception 'ISSUE-4847 P2 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 P2 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 P2 PASS: % checks', v_n;
end;
$t$;

rollback;
