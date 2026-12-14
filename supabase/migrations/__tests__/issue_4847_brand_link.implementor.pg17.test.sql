-- Issue #4847 P6 (M17): the brand-link rule, Seth 11 Dec 2026: "Only if demo yes" -- implementor suite.
-- Fixtures and helpers are copied from issue_4571_w7_brand_counts (same harness). Everything rolls back.
--
-- MINGLA-INVARIANT: I-CRM-BRAND-LINK-ONLY-IF-DEMO-YES | issue #4847 | linking a brand moves a host card
--   only to Setting up and only with a demo outcome Yes (through the proof guard); otherwise the stage
--   stays, History says "Brand linked" and the owner gets a Next up reminder; onboarded is never set.
--
--   YES    a host whose demo has the outcome Yes moves to Setting up when its brand is linked, with a
--          stage line naming the brand; no reminder.
--   NONE   a host with a demo and no outcome yet (and one with no demo) keeps its stage; History gets
--          "Brand linked"; the owner gets one Next up reminder and a Host app alert; linking again adds
--          no second reminder; nothing anywhere is at Onboarded.
--
-- FAILS-ON-REVERT: without M17 (M3's rule) the NONE and YES-without-fields checks fail: no reminder and
-- the old note text.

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
create function pg_temp.board_has(p_k text) returns text
language sql as $fn$
  select (exists (select 1 from jsonb_array_elements((pg_temp.person('tao', $q$select public.crm_records_list('hosts')::text$q$)::jsonb)->'records') r
                  where (r->>'id')::uuid = pg_temp.id(p_k)))::text
$fn$;

create function pg_temp.merge(p_keep text, p_drop text) returns text
language sql as $fn$
  select pg_temp.person('tao', format('select public.crm_record_merge(%L::uuid, %L::uuid, %L)::text', pg_temp.id(p_keep), pg_temp.id(p_drop), pg_temp.rk()))
$fn$;
create function pg_temp.unmerge(p_merge text) returns text
language sql as $fn$
  select pg_temp.person('tao', format('select public.crm_record_unmerge(%L::uuid)::text', p_merge::uuid))
$fn$;

-- Brands for the suite (no listing, so a linked host lands at Onboarded).
create function pg_temp.brand(p_k text, p_name text, p_email text) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into public.brands (id, account_id, name, slug, city, contact_email, contact_phone)
  values (v_id, gen_random_uuid(), p_name, 'w74571-' || p_k || '-' || left(md5(v_id::text), 6), 'Lagos', p_email, null);
  set local session_replication_role = origin;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
-- Link a brand the way the brand flow writes it: the column, then crm_apply_brand_link.
create function pg_temp.link_brand(p_card text, p_brand text) returns text
language plpgsql as $fn$
begin
  update public.crm_records set brand_id = pg_temp.id(p_brand), updated_at = now() where id = pg_temp.id(p_card);
  return coalesce(public.crm_apply_brand_link(pg_temp.id(p_card)), '<none>');
end;
$fn$;
create function pg_temp.gate(p_k text) returns jsonb
language sql as $fn$ select public.crm_record_json(c)->'demo_gate' from public.crm_records c where c.id = pg_temp.id(p_k) $fn$;

-- TEST-MOD #4847: Onboarded is a legacy stage (M2): nothing moves a card into it any more, so a card
-- "at Onboarded" here is placed there the way pre-#4847 data sits (triggers off, card and home row).
create function pg_temp.legacy_onboarded(p_k text) returns void
language plpgsql as $fn$
begin
  set local session_replication_role = replica;
  update public.crm_records set stage = 'onboarded' where id = pg_temp.id(p_k);
  update public.crm_record_pipelines set stage = 'onboarded' where record_id = pg_temp.id(p_k) and is_home;
  set local session_replication_role = origin;
end;
$fn$;

-- A held demo (the call was yesterday), linked to the card through its scheduler link.
create function pg_temp.held_demo(p_k text, p_name text) returns void
language plpgsql as $fn$
begin
  perform pg_temp.host(p_k, p_name, 'replied');
  perform pg_temp.booking('b' || p_k, 'Ada', p_k || '@bl-p6.test', p_name, now() - interval '3 days');
  perform pg_temp.link_token('b' || p_k, p_k);
end;
$fn$;

-- The fields Setting up needs (S24.7: ICP, grade, city, owner); the owner comes from pg_temp.host.
create function pg_temp.setup_fields(p_k text) returns void
language plpgsql as $fn$
begin
  insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
  values ('48470000-0000-4000-e000-000000000701', 'bl-lagos', 'Lagos BL', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5) on conflict do nothing;
  set local session_replication_role = replica;
  update public.crm_records set region_id = '48470000-0000-4000-e000-000000000701', icp = 'restaurant_bar' where id = pg_temp.id(p_k);
  insert into public.crm_record_icps (record_id, pipeline, icp, is_main, added_by) values (pg_temp.id(p_k), 'hosts', 'restaurant_bar', true, 'seth.w74571@test.local')
  on conflict do nothing;
  update public.crm_record_pipelines set grade = 'A', grade_source = 'hand', grade_reason = 'Fixture', graded_at = now(), graded_by = 'tao.w74571@test.local' where record_id = pg_temp.id(p_k) and pipeline = 'hosts';
  set local session_replication_role = origin;
end;
$fn$;

-- ───────────────────────────── YES ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.held_demo('y1', 'BL Harmattan Club');
  perform pg_temp.setup_fields('y1');
  v := pg_temp.person('tao', format('select public.crm_demo_set_outcome(%L::uuid, %L, %L)::text', pg_temp.id('by1'), 'yes', 'They want to start'));
  perform pg_temp.lk('YES', 'the demo outcome is Yes', v, '{%');
  perform pg_temp.brand('b_y1', 'Harmattan Club Brand', 'y1@bl-p6.test');
  v := pg_temp.link_brand('y1', 'b_y1');
  perform pg_temp.chk('YES', 'demo Yes: linking the brand moves the card to Setting up', v || '|' || pg_temp.stage('y1'), 'setup|setup');
  perform pg_temp.chk('YES', 'with a stage line naming the brand',
    (select count(*)::text from public.crm_activity a where a.record_id = pg_temp.id('y1') and a.kind = 'stage_move' and a.to_stage = 'setup'
        and a.body = 'Linked to Harmattan Club Brand. Stage moved to Setting up.'), '1');
  perform pg_temp.chk('YES', 'and no reminder', (select count(*)::text from public.crm_alerts where dedupe_key like 'brand_linked:' || pg_temp.id('y1') || ':%'), '0');
  -- Demo Yes but the guard refuses (no grade, city or ICP yet): the stage stays and the owner is reminded.
  perform pg_temp.held_demo('y2', 'BL Yes No Fields');
  perform pg_temp.person('tao', format('select public.crm_demo_set_outcome(%L::uuid, %L, %L)::text', pg_temp.id('by2'), 'yes', 'They want to start'));
  perform pg_temp.brand('b_y2', 'Yes No Fields Brand', 'y2@bl-p6.test');
  -- [TEST-MOD #4847 M41] the demo outcome Yes moved the card to Demo held on proof; the brand link cannot move it to Setting up.
  perform pg_temp.chk('YES', 'demo Yes without the Setting up fields: the proof guard keeps the stage', pg_temp.link_brand('y2', 'b_y2') || '|' || pg_temp.stage('y2'), '<none>|demo_held');
  perform pg_temp.chk('YES', 'and the owner is reminded', (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('y2') and dedupe_key like 'brand_linked:%'), '1');
end;
$t$;

-- ───────────────────────────── NONE ─────────────────────────────
do $t$
declare v text;
begin
  -- A held demo with no outcome yet.
  perform pg_temp.held_demo('n1', 'BL Lantern Room');
  perform pg_temp.brand('b_n1', 'Lantern Room Brand', 'n1@bl-p6.test');
  v := pg_temp.link_brand('n1', 'b_n1');
  -- [TEST-MOD #4847 M41] booked through the card's scheduler link, the card is in Demo booked on proof; the brand link does not move it.
  perform pg_temp.chk('NONE', 'no outcome yet: the stage does not move', v || '|' || pg_temp.stage('n1'), '<none>|meeting');
  perform pg_temp.chk('NONE', 'History says Brand linked',
    (select count(*)::text from public.crm_activity a where a.record_id = pg_temp.id('n1') and a.kind = 'note'
        and a.body = 'Brand linked: Lantern Room Brand. The stage stays Demo booked until the demo outcome is Yes.'), '1');
  perform pg_temp.chk('NONE', 'the owner gets one Next up reminder, and was told',
    (select count(*)::text || '|' || min(meta->'told'->>0) from public.crm_alerts
      where record_id = pg_temp.id('n1') and dedupe_key = 'brand_linked:' || pg_temp.id('n1') || ':' || pg_temp.id('b_n1') and cleared_at is null),
    '1|tao.w74571@test.local');
  perform pg_temp.chk('NONE', 'the reminder is in the owner''s Next up',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('tao', 'select public.work_next_up(NULL, ''mine'')::text')::jsonb->'sections') s,
       jsonb_array_elements(s->'items') i where (i->>'record_id')::uuid = pg_temp.id('n1') and i->>'what' like 'Brand linked to Lantern Room Brand%'), '1');
  perform pg_temp.link_brand('n1', 'b_n1');
  perform pg_temp.chk('NONE', 'linking again adds no second reminder',
    (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('n1') and dedupe_key like 'brand_linked:%'), '1');
  -- No demo at all.
  perform pg_temp.host('n2', 'BL No Demo Bar', 'contacted');
  perform pg_temp.brand('b_n2', 'No Demo Bar Brand', 'n2@bl-p6.test');
  perform pg_temp.chk('NONE', 'no demo: the stage does not move either', pg_temp.link_brand('n2', 'b_n2') || '|' || pg_temp.stage('n2'), '<none>|contacted');
  perform pg_temp.chk('NONE', 'and it is reminded too', (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('n2') and dedupe_key like 'brand_linked:%'), '1');
  -- A self-serve brand that makes its own card.
  perform pg_temp.brand('b_n3', 'BL Fresh Rooftop', 'hello@bl-fresh.test');
  perform public.ops_brand_autolink_one(pg_temp.id('b_n3'));
  perform pg_temp.chk('NONE', 'a self-serve brand''s new card stays at New lead',
    (select stage from public.crm_records where brand_id = pg_temp.id('b_n3') and pipeline = 'hosts' and deleted_at is null), 'prospect');
  perform pg_temp.chk('NONE', 'nothing in this suite is at the legacy Onboarded',
    (select count(*)::text from public.crm_records where name like 'BL %' and stage = 'onboarded'), '0');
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
  if v_all < 12 then raise exception '#4847 brand link implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 brand link implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 brand link implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
