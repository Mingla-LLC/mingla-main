-- Issue #4847 P7 (M20, U10): the Forms qualifier block -- implementor suite. Harness copied from issue_4847_brand_link.
-- Everything rolls back.
--
-- Proves I-4452-ONE-FORM-RULESET (owned by #4452): the qualifier answer rules: SQL == TS on every embedded vector.
-- MINGLA-INVARIANT: I-FORMS-QUALIFIER-SCORED-ON-SERVER | issue #4847 | a form's qualifier answers are scored only by the
--   server against the rubric's live version (points sent by a page are never read), and the public form data carries
--   no points, cut-offs or grade.
--
--   VECTORS  forms_validate_answers (M20 wrapper) returns exactly the TS result for every qualifier vector.
--   PUBLIC   site_public_form gives a fixed block its ICP's live questions and an ask block every ICP with a rubric;
--            never points, cut-offs or a grade.
--   SCORE    (M60: a card is made only fully graded, with a city; an unknown ICP waits as Needs grading)
--            a routed submission's answers are saved on the card (source form) and scored by the rubric: the picked ICP
--            becomes the main ICP when the card has none; a question the rubric does not ask is ignored; points a page
--            sends are ignored; an ICP a person set is kept; a test submission is never scored; a scoring problem never
--            blocks routing.
--
-- FAILS-ON-REVERT: without M20 "qualifier" is a bad_type in SQL (VECTORS fail), the projection has no block (PUBLIC fails)
-- and nothing is scored (SCORE fails).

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

-- BEGIN #4847 QUALIFIER VECTORS (generated; do not edit by hand)
SELECT set_config('issue4847.qvectors', $vec${"today":"2026-11-16","ask":{"v":1,"audience":"creator","fields":[{"key":"name","type":"name","label":"Your name","required":true,"locked":true},{"key":"email","type":"email","label":"Email","required":true,"locked":true},{"key":"phone","type":"phone","label":"Phone","required":true,"locked":true},{"key":"what_do_you_make","type":"single","label":"What do you make?","required":true,"options":["Video","Photo","Both"]},{"key":"format","type":"multi","label":"Which formats?","required":true,"options":["Reels","Stories","Long video"],"show_if":{"field_key":"what_do_you_make","op":"is","value":"Video"}},{"key":"portfolio","type":"short","label":"Portfolio link","required":false,"show_if":{"field_key":"what_do_you_make","op":"is","value":"Photo"}},{"key":"your_main_social","type":"social","label":"Your main social","required":true},{"key":"city","type":"dropdown","source":"google_city","label":"Your city","required":true},{"key":"about","type":"long","label":"About your work","required":false},{"key":"start","type":"date","label":"When can you start?","required":false},{"key":"consent","type":"consent","label":"Send me creator tips and new gigs by email. Unsubscribe any time.","required":false},{"key":"qualify","type":"qualifier","label":"A few questions","required":true,"mode":"ask"}],"ads":{"lead_on":true,"goal":"call_booked"},"routing":{"card":{"on":false}}},"fixed":{"v":1,"audience":"creator","fields":[{"key":"name","type":"name","label":"Your name","required":true,"locked":true},{"key":"email","type":"email","label":"Email","required":true,"locked":true},{"key":"phone","type":"phone","label":"Phone","required":true,"locked":true},{"key":"what_do_you_make","type":"single","label":"What do you make?","required":true,"options":["Video","Photo","Both"]},{"key":"format","type":"multi","label":"Which formats?","required":true,"options":["Reels","Stories","Long video"],"show_if":{"field_key":"what_do_you_make","op":"is","value":"Video"}},{"key":"portfolio","type":"short","label":"Portfolio link","required":false,"show_if":{"field_key":"what_do_you_make","op":"is","value":"Photo"}},{"key":"your_main_social","type":"social","label":"Your main social","required":true},{"key":"city","type":"dropdown","source":"google_city","label":"Your city","required":true},{"key":"about","type":"long","label":"About your work","required":false},{"key":"start","type":"date","label":"When can you start?","required":false},{"key":"consent","type":"consent","label":"Send me creator tips and new gigs by email. Unsubscribe any time.","required":false},{"key":"qualify","type":"qualifier","label":"A few questions","required":false,"mode":"fixed","icp":"ambassador"}],"ads":{"lead_on":true,"goal":"call_booked"},"routing":{"card":{"on":false}}},"vectors":[{"def":"ask","i":0,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":1,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":null},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":2,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":""},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":3,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":"ambassador"},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":4,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":[]},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":5,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":["a"]},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":6,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":42},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":7,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":8,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador"}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":9,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":10,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"ask","i":11,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":"a","cr_posts":"b","next":"c"}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"cr_posts":"b","cr_reach":"a","next":"c"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"ask","i":12,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ugc_one_off","answers":{"cr_reach":"a"}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ugc_one_off","answers":{"cr_reach":"a"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"ask","i":13,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"answers":{"cr_reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":14,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"Ambassador","answers":{"cr_reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":15,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"a","answers":{"cr_reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":16,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":7,"answers":{"cr_reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":17,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":null,"answers":{"cr_reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":18,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"Cr Reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":19,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":"A"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":20,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":3}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":21,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":""}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":22,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":["a"]}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":23,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":"a"}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":24,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":null}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"required"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":25,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"q0":"a","q1":"a","q2":"a","q3":"a","q4":"a","q5":"a","q6":"a","q7":"a","q8":"a","q9":"a","q10":"a","q11":"a","q12":"a","q13":"a","q14":"a","q15":"a","q16":"a","q17":"a","q18":"a","q19":"a","q20":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"ask","i":26,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"q0":"a","q1":"a","q2":"a","q3":"a","q4":"a","q5":"a","q6":"a","q7":"a","q8":"a","q9":"a","q10":"a","q11":"a","q12":"a","q13":"a","q14":"a","q15":"a","q16":"a","q17":"a","q18":"a","q19":"a"}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"q0":"a","q1":"a","q10":"a","q11":"a","q12":"a","q13":"a","q14":"a","q15":"a","q16":"a","q17":"a","q18":"a","q19":"a","q2":"a","q3":"a","q4":"a","q5":"a","q6":"a","q7":"a","q8":"a","q9":"a"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"ask","i":27,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"},"points":50,"grade":"A"}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":0,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":1,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":null},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":2,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":""},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":3,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":"ambassador"},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":4,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":[]},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":5,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":["a"]},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":6,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":42},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":7,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":8,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador"}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":9,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":10,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":11,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":"a","cr_posts":"b","next":"c"}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"cr_posts":"b","cr_reach":"a","next":"c"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":12,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ugc_one_off","answers":{"cr_reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":13,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"answers":{"cr_reach":"a"}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":14,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"Ambassador","answers":{"cr_reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":15,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"a","answers":{"cr_reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":16,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":7,"answers":{"cr_reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":17,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":null,"answers":{"cr_reach":"a"}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":18,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"Cr Reach":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":19,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":"A"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":20,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":3}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":21,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":""}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":22,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":["a"]}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":23,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":"a"}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":24,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":null}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":25,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"q0":"a","q1":"a","q2":"a","q3":"a","q4":"a","q5":"a","q6":"a","q7":"a","q8":"a","q9":"a","q10":"a","q11":"a","q12":"a","q13":"a","q14":"a","q15":"a","q16":"a","q17":"a","q18":"a","q19":"a","q20":"a"}}},"expected":{"ok":false,"errors":[{"key":"qualify","code":"invalid"}],"values":{},"email":null,"name":null,"first_name":null,"phone_e164":null,"phone_country":null,"consent":false}},{"def":"fixed","i":26,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"q0":"a","q1":"a","q2":"a","q3":"a","q4":"a","q5":"a","q6":"a","q7":"a","q8":"a","q9":"a","q10":"a","q11":"a","q12":"a","q13":"a","q14":"a","q15":"a","q16":"a","q17":"a","q18":"a","q19":"a"}}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"q0":"a","q1":"a","q10":"a","q11":"a","q12":"a","q13":"a","q14":"a","q15":"a","q16":"a","q17":"a","q18":"a","q19":"a","q2":"a","q3":"a","q4":"a","q5":"a","q6":"a","q7":"a","q8":"a","q9":"a"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}},{"def":"fixed","i":27,"answers":{"name":"Ada Okafor","email":"ada@example.org","phone":{"country":"NG","dial":"+234","number":"801 234 5678"},"what_do_you_make":"Both","your_main_social":{"platform":"instagram","value":"@ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"},"points":50,"grade":"A"}},"expected":{"ok":true,"errors":[],"values":{"name":"Ada Okafor","email":"ada@example.org","phone":"+2348012345678","what_do_you_make":"Both","your_main_social":{"platform":"instagram","url":"https://instagram.com/ada.films"},"city":{"label":"Lagos, Nigeria","city":"Lagos","country":"NG"},"consent":false,"qualify":{"icp":"ambassador","answers":{"cr_reach":"a"}}},"email":"ada@example.org","name":"Ada Okafor","first_name":"Ada","phone_e164":"+2348012345678","phone_country":"NG","consent":false}}]}$vec$, false);
-- END #4847 QUALIFIER VECTORS

create function pg_temp.form(p_qualifier jsonb) returns uuid
language plpgsql as $fn$
declare v_form uuid := gen_random_uuid(); v_ver uuid := gen_random_uuid(); v_def jsonb := public.forms_default_definition('host', NULL);
begin
  v_def := v_def || jsonb_build_object('routing', jsonb_build_object('card', jsonb_build_object('on', true, 'pipeline', 'hosts')));
  v_def := jsonb_set(v_def, '{fields}', (v_def->'fields') || jsonb_build_array(p_qualifier));
  if not (public.forms_validate_definition(v_def)->>'ok')::boolean then
    raise exception 'fixture form invalid: %', public.forms_validate_definition(v_def);
  end if;
  insert into public.forms (id, key, name, audience, status, draft, created_by, updated_by)
  values (v_form, 'q4847-' || substr(v_form::text, 1, 8), 'Lantern qualifier form', 'host', 'draft', v_def,
          (select id from tx_people where who = 'seth'), (select id from tx_people where who = 'seth'));
  insert into public.form_versions (id, form_id, version, definition, definition_sha256, published_by)
  values (v_ver, v_form, 1, v_def, repeat('7', 64), (select id from tx_people where who = 'seth'));
  return v_ver;
end;
$fn$;
insert into public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
values ('q4847-lagos', 'Lagos Q4847', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);
create function pg_temp.submit(p_ver uuid, p_email text, p_qualify jsonb, p_test boolean default false) returns jsonb
language plpgsql as $fn$
declare v_sub uuid := gen_random_uuid();
begin
  insert into public.form_submissions (id, form_id, form_version_id, lead_label, idempotency_key, email, name, phone_e164, answers, page_path, placement, ads_allowed, time_zone, is_test)
  values (v_sub, (select form_id from public.form_versions where id = p_ver), p_ver, 'host', gen_random_uuid(), p_email, 'Lantern ' || split_part(p_email, '@', 1),
          '+2340009' || lpad((floor(random() * 99999))::text, 5, '0'),
          -- [TEST-MOD #4847] M60 (G-1): a card is made only fully graded, with a seeding city; the person names their city.
          jsonb_build_object('qualify', p_qualify, 'city', (select id from public.seeding_cities where google_place_id = 'q4847-lagos')),
          '/demo', 'form_page', true, 'Africa/Lagos', p_test);
  return public.forms_route_submission(v_sub) || jsonb_build_object('sub', v_sub);
end;
$fn$;

-- ───────────────────────────── VECTORS ─────────────────────────────
do $t$
declare v jsonb := current_setting('issue4847.qvectors')::jsonb; x jsonb; got jsonb; bad integer := 0; n integer := 0;
begin
  for x in select e from jsonb_array_elements(v->'vectors') e loop
    n := n + 1;
    got := public.forms_validate_answers(v->(x->>'def'), x->'answers', (v->>'today')::date);
    if got is distinct from x->'expected' then
      bad := bad + 1;
      raise warning 'qualifier vector %/% differs: sql=% ts=%', x->>'def', x->>'i', got, x->'expected';
    end if;
  end loop;
  perform pg_temp.chk('VECTORS', 'every qualifier vector is embedded (both forms)', n::text, '56');
  perform pg_temp.chk('VECTORS', 'SQL == TS for every qualifier vector', bad::text, '0');
end;
$t$;

-- ───────────────────────────── PUBLIC ─────────────────────────────
do $t$
declare p jsonb; q jsonb;
begin
  p := public.site_public_form(jsonb_build_object('v', 1, 'audience', 'host', 'fields', jsonb_build_array(
         jsonb_build_object('key', 'qualify', 'type', 'qualifier', 'label', 'A few questions', 'required', true, 'mode', 'fixed', 'icp', 'restaurant_bar')),
         'ads', jsonb_build_object('lead_on', false, 'goal', 'none')));
  q := p->'fields'->0->'qualifier';
  perform pg_temp.chk('PUBLIC', 'a fixed block carries its one ICP', (select string_agg(c->>'icp', ',') from jsonb_array_elements(q->'choices') c), 'restaurant_bar');
  perform pg_temp.chk('PUBLIC', 'with the live rubric''s questions, in order, worded for the form',
    (select string_agg(x->>'key', ',') from jsonb_array_elements(q->'choices'->0->'questions') x),
    (select string_agg(e->>'key', ',' order by (e->>'order')::integer) from public.grading_rubrics r,
       jsonb_array_elements(public.grading_4847_version_json(r.live_version_id)->'questions') e where r.pipeline = 'hosts' and r.icp = 'restaurant_bar'));
  perform pg_temp.chk('PUBLIC', 'each answer has its key and label only',
    (select string_agg(distinct (select string_agg(k, ',' order by k) from jsonb_object_keys(a) k), '|')
       from jsonb_array_elements(q->'choices'->0->'questions') x, jsonb_array_elements(x->'answers') a), 'key,label');
  perform pg_temp.chk('PUBLIC', 'no points, cut-offs or grade anywhere in the public data',
    (p::text ~ '"(points|cutoffs|grade|grade_actions|rules)"')::text, 'false');
  p := public.site_public_form(jsonb_build_object('v', 1, 'audience', 'host', 'fields', jsonb_build_array(
         jsonb_build_object('key', 'qualify', 'type', 'qualifier', 'label', 'A few questions', 'required', true, 'mode', 'ask')),
         'ads', jsonb_build_object('lead_on', false, 'goal', 'none')));
  perform pg_temp.chk('PUBLIC', 'an ask block offers every active Hosts ICP with a live rubric, in list order',
    (select string_agg(c->>'icp', ',') from jsonb_array_elements(p->'fields'->0->'qualifier'->'choices') c),
    (select string_agg(i.id, ',' order by i.position, i.id) from public.crm_icps i join public.grading_rubrics r on r.pipeline = i.pipeline and r.icp = i.id
      where i.pipeline = 'hosts' and i.retired_at is null and r.live_version_id is not null));
end;
$t$;

-- ───────────────────────────── SCORE ─────────────────────────────
do $t$
declare v_ver uuid; r jsonb; v_rec uuid;
begin
  v_ver := pg_temp.form(jsonb_build_object('key', 'qualify', 'type', 'qualifier', 'label', 'A few questions', 'required', true, 'mode', 'ask'));
  r := pg_temp.submit(v_ver, 'ada@q4847-one.test', jsonb_build_object('icp', 'restaurant_bar',
         'answers', jsonb_build_object('rb_rev', 'a', 'rb_book', 'a', 'rb_nights', 'a', 'next', 'a', 'dec', 'a', 'not_asked', 'a'), 'points', 0, 'grade', 'C'));
  v_rec := (r->>'crm_record_id')::uuid;
  perform pg_temp.chk('SCORE', 'the submission routes to a card and is scored', (r->>'routing_status') || '|' || (r->>'qualifier'), 'routed|scored');
  perform pg_temp.chk('SCORE', 'the picked ICP becomes the main ICP of the card it made (over the door''s default)',
    (select icp from public.crm_record_icps where record_id = v_rec and pipeline = 'hosts' and is_main), 'restaurant_bar');
  perform pg_temp.chk('SCORE', 'its answers are saved from the form; a question the rubric does not ask is ignored',
    (select count(*)::text || '|' || string_agg(distinct source, ',') from public.crm_grade_answers where record_id = v_rec and pipeline = 'hosts'), '5|form');
  perform pg_temp.chk('SCORE', 'the rubric scores it (the page''s points and grade are never read)',
    (select grade || '|' || score || '|' || grade_source from public.crm_record_pipelines where record_id = v_rec and pipeline = 'hosts'), 'A|50|score');
  -- A card whose ICP a person set keeps it; only that rubric's questions count.
  perform pg_temp.host('kept', 'Q4847 Kept ICP Host', 'contacted');
  perform pg_temp.ident('kept', 'email', 'kept@q4847-two.test');
  perform public.crm_4847_record_icp_set_core(pg_temp.id('kept'), 'hosts', array['event_organizer'], 'event_organizer', 'tao.w74571@test.local');
  r := pg_temp.submit(v_ver, 'kept@q4847-two.test', jsonb_build_object('icp', 'restaurant_bar',
         'answers', jsonb_build_object('rb_rev', 'a', 'next', 'b', 'dec', 'c')));
  perform pg_temp.chk('SCORE', 'set-up: the form found the existing card', (r->>'crm_record_id')::uuid::text, pg_temp.id('kept')::text);
  perform pg_temp.chk('SCORE', 'an ICP a person set is kept', (select icp from public.crm_record_icps where record_id = pg_temp.id('kept') and is_main), 'event_organizer');
  perform pg_temp.chk('SCORE', 'and only that rubric''s questions are saved',
    (select string_agg(q.key, ',' order by q.key) from public.crm_grade_answers a join public.grading_questions q on q.id = a.question_id
      where a.record_id = pg_temp.id('kept')), 'dec,next');
  -- A test submission is never scored.
  r := pg_temp.submit(v_ver, 'test@q4847-three.test', jsonb_build_object('icp', 'restaurant_bar', 'answers', jsonb_build_object('rb_rev', 'a')), true);
  perform pg_temp.chk('SCORE', 'a test submission is never scored', r->>'routing_status', 'lead_only');
  -- [TEST-MOD #4847] M60 (G-1): an ICP that is not in the list cannot be graded, so no card is made; it waits in
  -- Responses as Needs grading and nothing is scored or saved.
  r := pg_temp.submit(v_ver, 'odd@q4847-four.test', jsonb_build_object('icp', 'not_an_icp', 'answers', jsonb_build_object('rb_rev', 'a')));
  perform pg_temp.chk('SCORE', 'an unknown ICP makes no card and waits as Needs grading', (r->>'routing_status') || '|' || (r->>'card_state'), 'lead_only|needs_grading');
  perform pg_temp.chk('SCORE', 'nothing saved for it', (select count(*)::text from public.crm_grade_answers a join public.form_submissions s on s.crm_record_id = a.record_id where s.id = (r->>'sub')::uuid), '0');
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
  if v_all < 15 then raise exception '#4847 forms qualifier implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 forms qualifier implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 forms qualifier implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
