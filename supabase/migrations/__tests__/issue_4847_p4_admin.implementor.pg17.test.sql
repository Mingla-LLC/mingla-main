-- Issue #4847 P4 (Admin UI reads, M12) -- implementor suite on the fully replayed PG17 schema.
-- Everything is rolled back. Fixtures use the demo brands (Harmattan Club, Lantern Room).
--
-- MINGLA-INVARIANT: I-CRM-REPLY-NEVER-MOVES | issue #4847 | team_agent_call record_reply logs the reply and moves nothing.
-- MINGLA-INVARIANT: I-CRM-OWNERS-PER-PIPELINE | issue #4847 | crm_record_json and its siblings list the home pipeline's owners only.
--
--   BOARD    crm_board_list: one row per card in the pipeline; a legacy stage sits in its
--            shown_in column with Needs review; owners are that pipeline's (main first);
--            the other pipeline's stage is on the row (S3, S33.2).
--   PREVIEW  crm_move_preview names the missing proof and the automations a move starts,
--            with their first step in words (S24.2, S24.6).
--   CALLS    crm_calls_list: every open unparked card (any stage until Lost; no date = today),
--            Place pool new, Win-back; parked, Lost and Needs review cards stay out; weekly
--            progress counts phone touches against the person's target (S4).
--   POOL     crm_place_pool_load dry run counts by city and score, then adds the exact number
--            asked for, as Place pool cards owned by the person (S4.7, S4.12).
--   WINBACK  crm_winback counts Lost reasons and brings back only cards with a phone (S4.8).
--   GRABS    Pick up makes you the owner (a second pick up is refused); Assign gives it to a
--            teammate and tells them in Messages; loads count open cards (S15).
--   STAGES   crm_stages_admin lists every stage with its cards and its automations (S35).
--   OWNERS   the older card readers list the home pipeline's owners only.
--   REPLY    the connector's record_reply never moves a card (S24.1).
--
-- FAILS-ON-REVERT: without M12 the first block fails (crm_board_list does not exist).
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
values ('48470000-0000-4000-e000-000000000401', 'p44847-lagos', 'Lagos P4', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);

create function pg_temp.card(p_k text, p_pipeline text, p_name text, p_owner text, p_phone text default null) returns uuid
language plpgsql as $fn$
declare v text; v_f jsonb;
begin
  v_f := jsonb_strip_nulls(jsonb_build_object('name', p_name, 'region_id', '48470000-0000-4000-e000-000000000401',
           'owners', case when p_owner is null then '[]'::jsonb else jsonb_build_array(p_owner) end,
           'identifiers', case when p_phone is null then jsonb_build_array(jsonb_build_object('kind', 'email', 'value', lower(replace(p_name, ' ', '')) || '@p44847.test'))
                               else jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', p_phone)) end));
  v := pg_temp.raw(format('select public.crm_record_create_core(%L, %L::jsonb, %L, NULL)::text', p_pipeline, v_f, 'seth.p14847@test.local'));
  if v like 'ERR:%' then raise exception 'fixture % failed: %', p_k, v; end if;
  return pg_temp.keep(p_k, ((v::jsonb)->'record'->>'id')::uuid);
end;
$fn$;

-- Owners that a create left empty are removed, so "no owner" cards exist.
create function pg_temp.unown(p_id uuid) returns void language sql as $fn$
  delete from public.crm_record_owners where record_id = p_id
$fn$;

-- ───────────────────────────── BOARD ─────────────────────────────
do $t$
declare v jsonb; v_row jsonb; v_id uuid; v_lr uuid;
begin
  v_id := pg_temp.card('club', 'hosts', 'Harmattan Club P4', 'seth.p14847@test.local');
  v_lr := pg_temp.card('room', 'hosts', 'Lantern Room P4', 'tao.p14847@test.local');
  -- Lantern Room is also in Creators, owned there by Kemi.
  execute (format($q$insert into public.crm_record_pipelines (record_id, pipeline, is_home, stage, joined_reason, joined_by)
                               values (%L, 'creators', false, 'replied', 'P4 fixture', 'seth.p14847@test.local')$q$, v_lr));
  execute (format($q$insert into public.crm_record_owners (record_id, pipeline, owner_email, added_by, is_main)
                               values (%L, 'creators', 'kemi.p14847@test.local', 'seth.p14847@test.local', true)$q$, v_lr));
  -- A card still in a legacy stage waits in Needs review.
  execute (format($q$update public.crm_record_pipelines set review_state = 'needs_review', legacy_stage = 'prospect' where record_id = %L and pipeline = 'hosts'$q$, v_id));

  v := pg_temp.person('seth', 'select public.crm_board_list(''hosts'')::text')::jsonb;
  select r into v_row from jsonb_array_elements(v->'records') r where r->>'id' = v_lr::text;
  perform pg_temp.chk('BOARD', 'the hosts board lists Lantern Room once', (select count(*) from jsonb_array_elements(v->'records') r where r->>'id' = v_lr::text)::text, '1');
  perform pg_temp.chk('BOARD', 'its owners are the Hosts owners only', v_row->'owners'->0->>'email', 'tao.p14847@test.local');
  perform pg_temp.chk('BOARD', 'no Creators owner leaks into Hosts', jsonb_array_length(v_row->'owners')::text, '1');
  perform pg_temp.chk('BOARD', 'its Creators stage rides along (Also Creators chip)', v_row->'other'->0->>'stage_label', 'Replied');
  select r into v_row from jsonb_array_elements(v->'records') r where r->>'id' = v_id::text;
  perform pg_temp.chk('BOARD', 'a card in review says so', v_row->>'review_state', 'needs_review');

  v := pg_temp.person('seth', 'select public.crm_board_list(''creators'')::text')::jsonb;
  select r into v_row from jsonb_array_elements(v->'records') r where r->>'id' = v_lr::text;
  perform pg_temp.chk('BOARD', 'the creators board shows the same card with its Creators owner', v_row->'owners'->0->>'email', 'kemi.p14847@test.local');
  perform pg_temp.chk('BOARD', 'and its Hosts stage as the other chip', v_row->'other'->0->>'pipeline', 'hosts');
  perform pg_temp.lk('BOARD', 'a bad pipeline is refused', pg_temp.person('seth', 'select public.crm_board_list(''locals'')::text'), 'ERR:22023:invalid_pipeline:%');
end;
$t$;

-- ───────────────────────────── PREVIEW ─────────────────────────────
do $t$
declare v jsonb; v_id uuid := pg_temp.id('club'); v_auto uuid;
begin
  v := pg_temp.person('seth', format('select public.crm_move_preview(%L, ''hosts'', ''contacted'')::text', v_id))::jsonb;
  perform pg_temp.chk('PREVIEW', 'Reaching out needs a first touch first', v->>'proof_missing', 'first_touch');
  perform pg_temp.chk('PREVIEW', 'in words', v->>'proof_words', 'a first touch');
  -- An automation that starts on Reaching out, live, with a one-hour wait before its email.
  insert into public.automations (form_id, enabled, draft, draft_rev, updated_by, name, origin, trigger, filters, stops)
  values (null, false, '{"v":1,"steps":[]}'::jsonb, 1, '48470000-0000-4000-c000-000000000001', 'First hello P4', 'pipeline',
          '{"kind":"stage_entered","pipeline":"hosts","stage":"contacted"}'::jsonb, '{}'::jsonb, '{"stage":true,"unsub":true,"booked":true,"replied":true}'::jsonb)
  returning id into v_auto;
  insert into public.form_automation_versions (automation_id, version, flow, stops, published_by)
  values (v_auto, 1, '{"v":1,"steps":[{"id":"w","type":"wait","n":1,"unit":"hours"},{"id":"e","type":"email","subject":"Hi","doc":[]}]}'::jsonb,
          '{"stage":true,"unsub":true,"booked":true,"replied":true}'::jsonb, '48470000-0000-4000-c000-000000000001');
  update public.automations set live_version = 1, enabled = true where id = v_auto;
  v := pg_temp.person('seth', format('select public.crm_move_preview(%L, ''hosts'', ''contacted'')::text', v_id))::jsonb;
  perform pg_temp.chk('PREVIEW', 'the move names the automation it starts', v->'starts'->0->>'name', 'First hello P4');
  perform pg_temp.chk('PREVIEW', 'with its first step in words', v->'starts'->0->>'first', 'email in 1 hour');
  update public.automations set enabled = false where id = v_auto;
  v := pg_temp.person('seth', format('select public.crm_move_preview(%L, ''hosts'', ''contacted'')::text', v_id))::jsonb;
  perform pg_temp.chk('PREVIEW', 'a switched-off automation starts nothing', jsonb_array_length(v->'starts')::text, '0');
  v := pg_temp.person('seth', format('select public.crm_move_preview(%L, ''hosts'', ''lost'')::text', v_id))::jsonb;
  perform pg_temp.chk('PREVIEW', 'Lost asks for a reason (terminal), no proof', (v->>'terminal') || '/' || coalesce(v->>'proof_missing', 'none'), 'true/none');
  perform pg_temp.lk('PREVIEW', 'a stage of another pipeline is refused',
    pg_temp.person('seth', format('select public.crm_move_preview(%L, ''hosts'', ''posted'')::text', v_id)), 'ERR:22023:invalid_stage:%');
end;
$t$;

-- ───────────────────────────── CALLS ─────────────────────────────
do $t$
declare v jsonb; v_due uuid; v_parked uuid; v_lost uuid; v_live uuid; v_pool uuid; v_keys text; v_pool2 uuid;
begin
  v_due := pg_temp.card('due', 'hosts', 'Lantern Calls Due P4', 'seth.p14847@test.local', '+234 000 400 0001');
  v_parked := pg_temp.card('parked', 'hosts', 'Lantern Calls Parked P4', 'seth.p14847@test.local');
  v_lost := pg_temp.card('lostc', 'hosts', 'Lantern Calls Lost P4', 'seth.p14847@test.local');
  v_pool := pg_temp.card('poolc', 'hosts', 'Lantern Calls Pool P4', 'seth.p14847@test.local');
  update public.crm_records set due_on = null where id = v_due;            -- no date means today
  -- [TEST-MOD #4847 M55] a first call moves a New lead to Reaching out, so the called place pool card leaves the new
  -- place pool section; a second, not yet called place pool card is the one that shows there.
  v_pool2 := pg_temp.card('poolc2', 'hosts', 'Lantern Calls Pool Two P4', 'seth.p14847@test.local');
  update public.crm_records set source = 'place_pool' where id in (v_pool, v_pool2);
  update public.crm_record_pipelines set parked_until = current_date + 30, parked_reason = 'P4' where record_id = v_parked and pipeline = 'hosts';
  update public.crm_records set stage = 'lost', stage_reason = 'Not now' where id = v_lost;
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, call_outcome, occurred_at, pipeline)
  values (v_pool, 'touch', 'seth.p14847@test.local', 'phone', 'outbound', 'no_answer', now(), 'hosts');

  v := pg_temp.person('seth', 'select public.crm_calls_list(''mine'', null, null)::text')::jsonb;
  select string_agg(s->>'key', ',' order by o) into v_keys from jsonb_array_elements(v->'sections') with ordinality s(s, o);
  perform pg_temp.chk('CALLS', 'sections in S4 order', v_keys, 'due_today,place_pool,winback,at_risk');
  perform pg_temp.chk('CALLS', 'a card with no date is due today',
    (select count(*) from jsonb_array_elements(v->'sections'->0->'items') i where i->>'record_id' = v_due::text)::text, '1');
  perform pg_temp.chk('CALLS', 'and its phone is there for Call', (select i->>'phone' from jsonb_array_elements(v->'sections'->0->'items') i where i->>'record_id' = v_due::text), '+234 000 400 0001');
  perform pg_temp.chk('CALLS', 'parked, Lost and in-review cards stay out',
    (select count(*) from jsonb_array_elements(v->'sections') s, jsonb_array_elements(s->'items') i
      where i->>'record_id' in (v_parked::text, v_lost::text, pg_temp.id('club')::text))::text, '0');
  perform pg_temp.chk('CALLS', 'a new place pool card has its own section',
    (select count(*) from jsonb_array_elements(v->'sections'->1->'items') i where i->>'record_id' = v_pool2::text)::text, '1');
  perform pg_temp.chk('CALLS', '[TEST-MOD #4847 M55] the called one moved to Reaching out on its first call',
    (select stage from public.crm_records where id = v_pool), 'contacted');
  perform pg_temp.chk('CALLS', 'weekly progress counts my calls against my target', ((v->'week'->>'done')::integer >= 1 and (v->'week'->>'target') = '60')::text, 'true');
  v := pg_temp.person('tao', 'select public.crm_calls_list(''mine'', null, null)::text')::jsonb;
  perform pg_temp.chk('CALLS', 'Tao does not see Seth''s cards as his',
    (select count(*) from jsonb_array_elements(v->'sections') s, jsonb_array_elements(s->'items') i where i->>'record_id' = v_due::text)::text, '0');
  v := pg_temp.person('tao', 'select public.crm_calls_list(''team'', null, ''US'')::text')::jsonb;
  perform pg_temp.chk('CALLS', 'the country filter keeps only that country',
    (select count(*) from jsonb_array_elements(v->'sections') s, jsonb_array_elements(s->'items') i where i->>'record_id' = v_due::text)::text, '0');
  perform pg_temp.chk('CALLS', 'Team sees everyone''s',
    (select count(*) from jsonb_array_elements((pg_temp.person('tao', 'select public.crm_calls_list(''team'', null, null)::text')::jsonb)->'sections') s,
            jsonb_array_elements(s->'items') i where i->>'record_id' = v_due::text)::text, '1');
  perform pg_temp.chk('CALLS', 'a target needs a reason', left(pg_temp.person('seth', 'select public.outreach_call_target_set(''seth.p14847@test.local'', 40, null)::text'), 9), 'ERR:22023');
  perform pg_temp.person('seth', 'select public.outreach_call_target_set(''seth.p14847@test.local'', 40, ''Two calling days this week'')::text');
  v := pg_temp.person('seth', 'select public.crm_calls_list(''mine'', null, null)::text')::jsonb;
  perform pg_temp.chk('CALLS', 'the new target is read back', v->'week'->>'target', '40');
end;
$t$;

-- ───────────────────────────── POOL ─────────────────────────────
do $t$
declare v jsonb; v_city jsonb; v_n integer;
begin
  insert into public.place_pool (name, city_id, city, national_phone_number, is_active, google_place_id, lat, lng)
  select 'Harmattan Place P4 ' || g, '48470000-0000-4000-e000-000000000401', 'Lagos P4', '+234 000 410 ' || lpad(g::text, 4, '0'), true, 'p44847-place-' || g, 6.5, 3.4
    from generate_series(1, 6) g;
  insert into public.place_pool (name, city_id, city, national_phone_number, is_active, google_place_id, lat, lng)
  values ('Harmattan No Phone P4', '48470000-0000-4000-e000-000000000401', 'Lagos P4', null, true, 'p44847-place-nophone', 6.5, 3.4);
  insert into public.place_scores (place_id, signal_id, score)
  select id, 'p4_signal', case when name like '%1' or name like '%2' then 150 else 90 end from public.place_pool where google_place_id like 'p44847-place-%';

  v := pg_temp.person('seth', 'select public.crm_place_pool_load(''48470000-0000-4000-e000-000000000401'', 120, 5, null, true)::text')::jsonb;
  select c into v_city from jsonb_array_elements(v->'cities') c where c->>'id' = '48470000-0000-4000-e000-000000000401';
  perform pg_temp.chk('POOL', 'the city lists places with a phone only', v_city->>'available', '6');
  perform pg_temp.chk('POOL', 'and how many reach the score', v_city->>'at_score', '2');
  perform pg_temp.chk('POOL', 'Confirm says the exact number it will add', v->>'will_add', '2');
  perform pg_temp.lk('POOL', 'adding needs a reason', pg_temp.person('seth', 'select public.crm_place_pool_load(''48470000-0000-4000-e000-000000000401'', 120, 5, null, false)::text'), 'ERR:22023:reason_required%');
  perform pg_temp.lk('POOL', 'an agent cannot load', pg_temp.agent('seth', 'select public.crm_place_pool_load(''48470000-0000-4000-e000-000000000401'', 120, 5, ''x'', false)::text'), 'ERR:42501:people_only%');
  v := pg_temp.person('seth', 'select public.crm_place_pool_load(''48470000-0000-4000-e000-000000000401'', 120, 5, ''Lagos calls this week'', false)::text')::jsonb;
  perform pg_temp.chk('POOL', 'exactly the counted cards are added', v->>'added', '2');
  select count(*) into v_n from public.crm_records c where c.source = 'place_pool' and c.name like 'Harmattan Place P4%' and c.place_id is not null
     and exists (select 1 from public.crm_record_owners o where o.record_id = c.id and o.owner_email = 'seth.p14847@test.local');
  perform pg_temp.chk('POOL', 'as Place pool cards owned by the person', v_n::text, '2');
  v := pg_temp.person('seth', 'select public.crm_place_pool_load(''48470000-0000-4000-e000-000000000401'', 120, 5, null, true)::text')::jsonb;
  perform pg_temp.chk('POOL', 'a place already on a card is never offered again', v->>'will_add', '0');
end;
$t$;

-- ───────────────────────────── WINBACK ─────────────────────────────
do $t$
declare v jsonb; v_a uuid; v_b uuid;
begin
  v_a := pg_temp.card('wb1', 'hosts', 'Lantern Winback Phone P4', 'seth.p14847@test.local', '+234 000 420 0001');
  v_b := pg_temp.card('wb2', 'hosts', 'Lantern Winback Email P4', 'seth.p14847@test.local');
  update public.crm_records set stage = 'lost', stage_reason = 'P4 busy season' where id in (v_a, v_b);
  v := pg_temp.person('seth', 'select public.crm_winback(array[''P4 busy season''], 10, null, true)::text')::jsonb;
  perform pg_temp.chk('WINBACK', 'the reason shows its count and how many have a phone',
    (select (r->>'count') || '/' || (r->>'with_phone') from jsonb_array_elements(v->'reasons') r where r->>'reason' = 'P4 busy season'), '2/1');
  perform pg_temp.chk('WINBACK', 'only cards with a phone come back', v->>'will_bring_back', '1');
  v := pg_temp.person('seth', 'select public.crm_winback(array[''P4 busy season''], 10, ''Q1 win-back'', false)::text')::jsonb;
  perform pg_temp.chk('WINBACK', 'one card came back', v->>'brought_back', '1');
  perform pg_temp.chk('WINBACK', 'it is a New lead from Win-back', (select stage || '/' || source from public.crm_records where id = v_a), 'prospect/winback');
  perform pg_temp.chk('WINBACK', 'the one without a phone stays Lost', (select stage from public.crm_records where id = v_b), 'lost');
end;
$t$;

-- ───────────────────────────── GRABS ─────────────────────────────
do $t$
declare v jsonb; v_id uuid; v_n integer;
begin
  v_id := pg_temp.card('grab', 'hosts', 'Harmattan Grabs P4', 'seth.p14847@test.local');
  perform pg_temp.unown(v_id);
  perform pg_temp.lk('GRABS', 'an agent cannot pick up', pg_temp.agent('tao', format('select public.crm_record_pick_up(%L, ''hosts'')::text', v_id)), 'ERR:42501:people_only%');
  v := pg_temp.person('tao', format('select public.crm_record_pick_up(%L, ''hosts'')::text', v_id))::jsonb;
  perform pg_temp.chk('GRABS', 'pick up makes Tao the owner', (select string_agg(owner_email, ',') from public.crm_record_owners where record_id = v_id), 'tao.p14847@test.local');
  perform pg_temp.lk('GRABS', 'a second pick up is refused', pg_temp.person('kemi', format('select public.crm_record_pick_up(%L, ''hosts'')::text', v_id)), 'ERR:22023:already_owned%');
  v := pg_temp.person('tao', format('select public.crm_record_assign(%L, ''hosts'', ''kemi.p14847@test.local'', null)::text', v_id))::jsonb;
  perform pg_temp.chk('GRABS', 'assign gives the card to Kemi', (select string_agg(owner_email, ',') from public.crm_record_owners where record_id = v_id), 'kemi.p14847@test.local');
  select count(*) into v_n from public.team_mentions m join auth.users u on u.id = m.target_user_id
   where m.source_kind = 'crm_record' and m.event_kind = 'assigned' and lower(u.email) = 'kemi.p14847@test.local';
  perform pg_temp.chk('GRABS', 'and tells her in Messages', v_n::text, '1');
  perform pg_temp.lk('GRABS', 'assign to someone off the team is refused', pg_temp.person('tao', format('select public.crm_record_assign(%L, ''hosts'', ''nobody@p44847.test'', null)::text', v_id)), 'ERR:22023:not_on_team%');
  v := pg_temp.person('tao', 'select public.crm_owner_loads()::text')::jsonb;
  perform pg_temp.chk('GRABS', 'loads list Kemi with her open card', (select (p->>'open')::integer >= 1 from jsonb_array_elements(v->'people') p where p->>'email' = 'kemi.p14847@test.local')::text, 'true');
end;
$t$;

-- ───────────────────────────── STAGES ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.person('seth', 'select public.crm_stages_admin(''hosts'')::text')::jsonb;
  perform pg_temp.chk('STAGES', 'New lead is listed first', v->'stages'->0->>'id', 'prospect');
  perform pg_temp.chk('STAGES', 'Lost is a built-in state', (select (s->>'built_in') from jsonb_array_elements(v->'stages') s where s->>'id' = 'lost'), 'true');
  perform pg_temp.chk('STAGES', 'Reaching out lists the automation that starts on it',
    (select count(*) from jsonb_array_elements(v->'stages') s, jsonb_array_elements(s->'automations') a where s->>'id' = 'contacted' and a->>'name' = 'First hello P4')::text, '1');
  perform pg_temp.chk('STAGES', 'each stage counts its cards', ((select (s->>'cards')::integer from jsonb_array_elements(v->'stages') s where s->>'id' = 'prospect') >= 1)::text, 'true');
end;
$t$;

do $t$
declare v jsonb;
begin
  v := pg_temp.person('tao', 'select public.automations_list()::text')::jsonb;
  perform pg_temp.chk('STAGES', 'the Automations list has the system booking reminders',
    ((select count(*) from jsonb_array_elements(v->'automations') a where (a->>'system')::boolean) >= 5)::text, 'true');
end;
$t$;

-- ───────────────────────────── OWNERS ─────────────────────────────
do $t$
declare r public.crm_records; v jsonb;
begin
  select * into r from public.crm_records where id = pg_temp.id('room');
  v := public.crm_record_json(r);
  perform pg_temp.chk('OWNERS', 'crm_record_json lists the Hosts owner only', (select string_agg(coalesce(o->>'email', o #>> '{}'), ',') from jsonb_array_elements(v->'owners') o), 'tao.p14847@test.local');
  v := public.crm_record_lite_json(r);
  perform pg_temp.chk('OWNERS', 'crm_record_lite_json too', (select string_agg(coalesce(o->>'email', o #>> '{}'), ',') from jsonb_array_elements(v->'owners') o), 'tao.p14847@test.local');
  v := (select j from public.crm_4571_records_json(array[r.id]) j limit 1);
  perform pg_temp.chk('OWNERS', 'and crm_4571_records_json (the board reader)', (select string_agg(coalesce(o->>'email', o #>> '{}'), ',') from jsonb_array_elements(v->'owners') o), 'tao.p14847@test.local');
end;
$t$;

-- ───────────────────────────── REPLY ─────────────────────────────
do $t$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.team_agent_call(text,text,jsonb,text)'::regprocedure);
  perform pg_temp.chk('REPLY', 'record_reply no longer moves a card to Replied', (position('v_to := ''replied''' in v_def) = 0)::text, 'true');
  perform pg_temp.chk('REPLY', 'it says a reply never moves a card', (position('A reply never moves a card' in v_def) > 0)::text, 'true');
end;
$t$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('GRANTS', 'anon calls none of the new reads',
    (has_function_privilege('anon', 'public.crm_board_list(text)', 'execute')
     or has_function_privilege('anon', 'public.crm_calls_list(text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.crm_move_preview(uuid,text,text)', 'execute')
     or has_function_privilege('anon', 'public.crm_record_pick_up(uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.automations_list()', 'execute')
     or has_function_privilege('authenticated', 'public.crm_4847_flow_first(jsonb)', 'execute'))::text, 'false');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 45 then raise exception 'ISSUE-4847 P4 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 P4 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 P4 PASS: % checks', v_n;
end;
$t$;

rollback;
