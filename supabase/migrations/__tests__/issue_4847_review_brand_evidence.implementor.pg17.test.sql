-- Issue #4847 P8 (M22): Work › Review counts a linked brand that is on sale as evidence -- implementor suite.
-- Harness copied from issue_4847_review (same people and helpers). Everything rolls back. Demo brands only.
--
-- MINGLA-INVARIANT: I-CRM-REVIEW-BRAND-IS-EVIDENCE | issue #4847 | a card whose linked brand is on sale or has paid
--   orders is never "no evidence" in the Review queue, a page-at-a-time confirm refuses it, and its suggestion is
--   Live (brand on sale) or First sale (a paid order), by the stage proof rules.
--
--   BRAND    old Live + brand on sale, nothing else logged: counts brand 1, one "Brand on sale" item, not in the
--            "No evidence" filter, suggested Live naming the brand; the bulk New lead confirm refuses it;
--            a person confirms Live naming the brand item as evidence.
--   ORDERS   old Live + brand whose event ended with paid orders: evidence, suggested First sale (never New lead).
--   ONBOARD  old Onboarded + brand on sale: suggested Live.
--   NOBRAND  old Live with no brand and nothing logged: still no evidence and New lead (unchanged).
--   DRAFT    a linked brand with only a draft event is not on sale: no brand evidence (the Live proof does not hold).
--
-- FAILS-ON-REVERT: without M22, crm_4847_review_counts has no `brand` key and the brand is not listed, so every
-- BRAND, ONBOARD and DRAFT-counter check that reads it fails (BRAND-1 to BRAND-5 at least).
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

-- ───────────────────────────── P8 fixtures ─────────────────────────────
-- A demo brand (triggers off, the way the brand flow's rows sit), linked on the card's own column.
create function pg_temp.brand(p_k text, p_name text) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into public.brands (id, account_id, name, slug, city)
  values (v_id, gen_random_uuid(), p_name, 'p84847-' || p_k || '-' || left(md5(v_id::text), 6), 'Lagos');
  set local session_replication_role = origin;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.event(p_k text, p_brand text, p_status text, p_visibility text) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into public.events (id, brand_id, title, slug, status, currency, visibility)
  values (v_id, pg_temp.id(p_brand), 'P8 night ' || p_k, 'p84847-' || p_k || '-' || left(md5(v_id::text), 6), p_status, 'NGN', p_visibility);
  set local session_replication_role = origin;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.paid_order(p_event text) returns void
language plpgsql as $fn$
begin
  set local session_replication_role = replica;
  insert into public.orders (id, event_id, total_cents, buyer_total_cents, net_subtotal_cents, currency, payment_status,
    payment_method, source, created_at, confirmed_at, list_subtotal_cents, discount_cents, buyer_fees_cents, tax_cents, pricing_source)
  values (gen_random_uuid(), pg_temp.id(p_event), 500000, 500000, 500000, 'NGN', 'paid', 'online_card', 'legacy', now() - interval '20 days',
          now() - interval '20 days', 500000, 0, 0, 0, 'computed_at_checkout');
  set local session_replication_role = origin;
end;
$fn$;
create function pg_temp.link(p_card text, p_brand text) returns void
language plpgsql as $fn$
begin
  set local session_replication_role = replica;   -- the brand was linked before the move, as on production
  update public.crm_records set brand_id = pg_temp.id(p_brand) where id = pg_temp.id(p_card);
  set local session_replication_role = origin;
end;
$fn$;

-- ───────────────────────────── BRAND ─────────────────────────────
do $t$
declare c jsonb; r jsonb; v text;
begin
  perform pg_temp.legacy('live_brand', 'P8 Harmattan Club', 'live', 1::smallint, 'hosts', true);
  perform pg_temp.brand('b_harm', 'Harmattan Club');
  perform pg_temp.event('e_harm', 'b_harm', 'live', 'public');
  perform pg_temp.link('live_brand', 'b_harm');

  c := pg_temp.card('kemi', 'live_brand');
  perform pg_temp.chk('BRAND-1', 'the brand on sale is counted', c->'counts'->>'brand', '1');
  perform pg_temp.chk('BRAND-2', 'it is listed once as Brand on sale, naming the brand',
    (select count(*)::text || '|' || min(e->>'title') || '|' || (min(e->>'detail') like 'Harmattan Club is linked and has something on sale%')::text
       from jsonb_array_elements(c->'evidence') e where e->>'kind' = 'brand'), '1|Brand on sale|true');
  perform pg_temp.chk('BRAND-3', 'the evidence id names the brand', (select min(e->>'id') from jsonb_array_elements(c->'evidence') e where e->>'kind' = 'brand'),
    'brand:' || pg_temp.id('b_harm'));
  r := pg_temp.qrow('kemi', 1, 'live_brand');
  perform pg_temp.chk('BRAND-4', 'the queue row has evidence', (r->>'evidence_total'), '1');
  perform pg_temp.chk('BRAND-5', 'it is not in the No evidence filter',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('kemi', 'select public.crm_review_queue(1::smallint, ''open'', ''none'', 0, 100)::text')::jsonb->'rows') x
      where (x->>'record_id')::uuid = pg_temp.id('live_brand')), '0');
  perform pg_temp.chk('BRAND-6', 'it is suggested Live, naming the brand', (r->'suggested'->>'stage') || '|' || (r->'suggested'->>'proof'),
    'live|Harmattan Club is linked and has something on sale');
  perform pg_temp.lk('BRAND-7', 'a page-at-a-time New lead confirm refuses it',
    pg_temp.person('kemi', format('select public.crm_review_confirm_bulk(array[%L::uuid], %L, %L, %L)::text', pg_temp.id('live_brand'), 'hosts', 'prospect', 'No contact found')),
    'ERR:22023:has_evidence:%');
  v := pg_temp.confirm('kemi', 'live_brand', 'live', 'Brand is on sale', jsonb_build_array('brand:' || pg_temp.id('b_harm')));
  perform pg_temp.chk('BRAND-8', 'a person confirms Live naming the brand as evidence', pg_temp.rv('live_brand'), 'reviewed|live');
  perform pg_temp.chk('BRAND-9', 'the review keeps that evidence',
    (select e.evidence::text from public.crm_review_events e where e.record_id = pg_temp.id('live_brand') and e.undone_at is null), jsonb_build_array('brand:' || pg_temp.id('b_harm'))::text);
end;
$t$;

-- ───────────────────────────── ORDERS / ONBOARD / NOBRAND / DRAFT ─────────────────────────────
do $t$
declare c jsonb;
begin
  -- The event is over (not on sale) but it sold: First sale, never New lead.
  perform pg_temp.legacy('live_sold', 'P8 Lantern Room', 'live', 1::smallint, 'hosts', true);
  perform pg_temp.brand('b_lant', 'Lantern Room');
  perform pg_temp.event('e_lant', 'b_lant', 'ended', 'public');
  perform pg_temp.paid_order('e_lant');
  perform pg_temp.link('live_sold', 'b_lant');
  c := pg_temp.card('kemi', 'live_sold');
  perform pg_temp.chk('ORDERS-1', 'paid orders are evidence', (c->'counts'->>'order') || '|' || (c->'counts'->>'brand'), '1|0');
  perform pg_temp.chk('ORDERS-2', 'suggested First sale on the paid order', (c->'suggested'->>'stage') || '|' || (c->'suggested'->>'proof'),
    'first_sale|1 paid order on Lantern Room');

  perform pg_temp.legacy('onb_brand', 'P8 Lantern Rooftop', 'onboarded', 1::smallint, 'hosts', true);
  perform pg_temp.brand('b_roof', 'Lantern Rooftop');
  perform pg_temp.event('e_roof', 'b_roof', 'scheduled', 'discover');
  perform pg_temp.link('onb_brand', 'b_roof');
  c := pg_temp.card('kemi', 'onb_brand');
  perform pg_temp.chk('ONBOARD-1', 'an old Onboarded card with its brand on sale is suggested Live',
    (c->'counts'->>'brand') || '|' || (c->'suggested'->>'stage'), '1|live');

  perform pg_temp.legacy('live_none', 'P8 Harmattan Pepper Soup', 'live', 1::smallint, 'hosts', true);
  c := pg_temp.card('kemi', 'live_none');
  perform pg_temp.chk('NOBRAND-1', 'no brand and nothing logged: still no evidence and New lead',
    jsonb_array_length(c->'evidence')::text || '|' || (c->'counts'->>'brand') || '|' || (c->'suggested'->>'stage'), '0|0|prospect');

  perform pg_temp.legacy('live_draft', 'P8 Harmattan Garden', 'live', 1::smallint, 'hosts', true);
  perform pg_temp.brand('b_gard', 'Harmattan Garden');
  perform pg_temp.event('e_gard', 'b_gard', 'draft', 'draft');
  perform pg_temp.link('live_draft', 'b_gard');
  c := pg_temp.card('kemi', 'live_draft');
  perform pg_temp.chk('DRAFT-1', 'a brand with only a draft event is not on sale: no brand evidence, no Live',
    (c->'counts'->>'brand') || '|' || (c->'suggested'->>'stage'), '0|prospect');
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
  if v_all < 14 then raise exception '#4847 review brand evidence recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 review brand evidence: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 review brand evidence: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
