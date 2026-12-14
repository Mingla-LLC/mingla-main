-- Issue #4847 M27: many brands and places on one card, and possible duplicates flagged and resolved -- implementor suite.
-- Harness copied from issue_4847_email_senders (same helpers). Everything rolls back.
--
-- MINGLA-INVARIANT: I-CRM-MAIN-LINK-MIRRORS-COLUMN | issue #4847 | crm_records.brand_id / place_id always equal the
--   card's active main link of that kind; every change to the main brand runs crm_apply_brand_link.
-- MINGLA-INVARIANT: I-CRM-DUPLICATE-DISMISSAL-HIDES-PAIR | issue #4847 | a pair marked "not a duplicate" is never
--   offered again until a person takes the mark off.
--
--   BACKFILL  the sync trigger keeps old-style writers (update_records, a direct column write) in step.
--   ADD       the first brand is main; a second is extra; a brand with a public listing replaces a main without one;
--             History says so; agents are refused; a request key replays.
--   STAGE     changing the main brand runs the existing stage rule: Live -> Setting up when the new main has no
--             listing, back to Live when one with a listing is main again.
--   REMOVE    removing the main promotes the next (a live brand first); a reason is required.
--   AUTO      a brand that signs up with the card's email is added as another brand (source auto), never skipped.
--   MERGE     the duplicate's links move to the kept card (source merge), different brands no longer refuse;
--             the undo restores both cards' links and columns.
--   DUPES     two hosts on one brand are NOT duplicates; a shared email flags a pair on both cards and in the
--             list; the same Mingla account through email on one card and phone on the other flags it too;
--             "not a duplicate" hides it (reason required, History on both) and the undo brings it back.
--   TEAM      the card lists every brand its Mingla account is on the team of (source team, with the role,
--             read-only), once even when also linked by hand; a team brand never becomes main by itself.
--
-- FAILS-ON-REVERT: without M27 the functions do not exist and every check fails.

\set ON_ERROR_STOP on
begin;

begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;
alter table auth.users add column if not exists phone text;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48472700-0000-4000-c000-000000000001', 'm27-owner@usemingla.com'),
  ('bola', '48472700-0000-4000-c000-000000000002', 'm27-admin@usemingla.com'),
  ('kemi', '48472700-0000-4000-c000-000000000003', 'm27-growth@usemingla.com'),
  ('out',  '48472700-0000-4000-c000-000000000004', 'm27-outside@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values
  ('m27-owner@usemingla.com', 'owner', 'active', now()), ('m27-admin@usemingla.com', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who in ('kemi', 'out');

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
create function pg_temp.host(p_k text, p_name text, p_email text, p_stage text default 'contacted') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, p_stage, 'm27-owner@usemingla.com', 'm27-owner@usemingla.com');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'm27-growth@usemingla.com', 'm27-owner@usemingla.com');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (v_id, 'email', p_email, public.crm_ident_key('email', p_email), 'm27-owner@usemingla.com');
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
-- A brand; its slug says whether it has a public listing (crm_brand_is_live is swapped below for the suite).
create function pg_temp.brand(p_k text, p_name text, p_live boolean default false, p_email text default null) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into public.brands (id, account_id, name, slug, city, contact_email, contact_phone)
  values (v_id, gen_random_uuid(), p_name, 'm27-' || case when p_live then 'live-' else 'draft-' end || p_k || '-' || left(md5(v_id::text), 6),
          'Lagos', p_email, null);
  set local session_replication_role = origin;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.place(p_k text, p_name text) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into public.place_pool (id, name, city, lat, lng, is_active) values (v_id, p_name, 'Lagos', 6.45, 3.4, true);
  set local session_replication_role = origin;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.rk() returns text language sql as $fn$ select 'm27-' || md5(random()::text || clock_timestamp()::text) $fn$;
create function pg_temp.add(p_card text, p_kind text, p_target text, p_key text default null) returns text language sql as $fn$
  select pg_temp.person('kemi', format('select public.crm_record_link_add(%L::uuid, %L, %L::uuid, %L)::text',
    pg_temp.id(p_card), p_kind, pg_temp.id(p_target), coalesce(p_key, pg_temp.rk()))) $fn$;
create function pg_temp.link_id(p_card text, p_target text) returns uuid language sql as $fn$
  select l.id from public.crm_record_links l where l.record_id = pg_temp.id(p_card) and l.removed_at is null
     and coalesce(l.brand_id, l.place_id) = pg_temp.id(p_target) $fn$;
create function pg_temp.remove_(p_card text, p_target text, p_reason text default 'Wrong brand') returns text language sql as $fn$
  select pg_temp.person('kemi', format('select public.crm_record_link_remove(%L::uuid, %L::uuid, %L)::text',
    pg_temp.id(p_card), pg_temp.link_id(p_card, p_target), p_reason)) $fn$;
create function pg_temp.main(p_card text, p_target text) returns text language sql as $fn$
  select pg_temp.person('kemi', format('select public.crm_record_link_set_main(%L::uuid, %L::uuid)::text',
    pg_temp.id(p_card), pg_temp.link_id(p_card, p_target))) $fn$;
-- "brand names on the card, main first | the column's brand name"
create function pg_temp.links(p_card text) returns text language sql as $fn$
  select coalesce((select string_agg(case when l.is_main then '*' else '' end || public.crm_link_target_name(l.kind, coalesce(l.brand_id, l.place_id))
                                     || case when l.source <> 'hand' then '(' || l.source || ')' else '' end, ','
                                     order by l.kind, l.is_main desc, l.linked_at, public.crm_link_target_name(l.kind, coalesce(l.brand_id, l.place_id)))
                     from public.crm_record_links l where l.record_id = pg_temp.id(p_card) and l.removed_at is null), '-')
      || '|' || coalesce((select b.name from public.crm_records c join public.brands b on b.id = c.brand_id where c.id = pg_temp.id(p_card)), '-') $fn$;
create function pg_temp.stage(p_k text) returns text language sql as $fn$ select stage from public.crm_records where id = pg_temp.id(p_k) $fn$;
create function pg_temp.last_note(p_k text) returns text language sql as $fn$
  select body from public.crm_activity where record_id = pg_temp.id(p_k) and kind in ('note', 'stage_move')
   order by created_at desc, occurred_at desc limit 1 $fn$;
create function pg_temp.notes(p_k text, p_like text) returns text language sql as $fn$
  select count(*)::text from public.crm_activity where record_id = pg_temp.id(p_k) and body like p_like $fn$;
create function pg_temp.get(p_card text) returns jsonb language sql as $fn$
  select pg_temp.person('kemi', format('select public.crm_record_get(%L::uuid)::text', pg_temp.id(p_card)))::jsonb $fn$;
create function pg_temp.dupes(p_card text) returns text language sql as $fn$
  select coalesce((select string_agg((e->>'name') || ':' || (e->>'reason') || coalesce(':' || (e->>'detail'), ''), ',' order by e->>'name')
                     from jsonb_array_elements(pg_temp.get(p_card)->'duplicates') e), '-') $fn$;
create function pg_temp.pair(p_a text, p_b text) returns text language sql as $fn$
  select coalesce((select (e->>'reason') || coalesce(':' || (e->>'detail'), '')
                     from jsonb_array_elements(pg_temp.person('kemi', 'select public.crm_duplicate_pairs(''hosts'')::text')::jsonb->'pairs') e
                    where least(e->'a'->>'id', e->'b'->>'id') = least(pg_temp.id(p_a)::text, pg_temp.id(p_b)::text)
                      and greatest(e->'a'->>'id', e->'b'->>'id') = greatest(pg_temp.id(p_a)::text, pg_temp.id(p_b)::text)), '-') $fn$;

-- The suite decides which brands have a public listing: a slug with "-live-".
create or replace function public.crm_brand_is_live(p_brand_id uuid) returns boolean language sql stable security definer set search_path = ''
  as $b$ select exists (select 1 from public.brands b where b.id = p_brand_id and b.deleted_at is null and b.slug like 'm27-live-%') $b$
  ;
-- ───────────────────────────── BACKFILL / SYNC ─────────────────────────────
do $t$
begin
  perform pg_temp.host('h0', 'M27 Heron', 'heron@m27.example.test');
  perform pg_temp.brand('bH', 'M27 Heron Co');
  perform pg_temp.brand('bH2', 'M27 Heron Two');
  update public.crm_records set brand_id = pg_temp.id('bH'), updated_by = 'm27-owner@usemingla.com' where id = pg_temp.id('h0');
  perform pg_temp.chk('SYNC', 'a direct column write becomes the main link', pg_temp.links('h0'), '*M27 Heron Co|M27 Heron Co');
  update public.crm_records set brand_id = pg_temp.id('bH2') where id = pg_temp.id('h0');
  perform pg_temp.chk('SYNC', 'an old-style replace takes the old main off', pg_temp.links('h0'), '*M27 Heron Two|M27 Heron Two');
  perform pg_temp.chk('SYNC', 'the replaced link is kept, marked removed',
    (select removed_reason from public.crm_record_links where record_id = pg_temp.id('h0') and brand_id = pg_temp.id('bH')), 'Replaced');
  perform pg_temp.lk('SYNC', 'nobody reads the links table directly',
    pg_temp.person('kemi', 'select count(*)::text from public.crm_record_links'), 'ERR:42501:%');
  perform pg_temp.lk('SYNC', 'nobody reads the dismissals table directly',
    pg_temp.person('kemi', 'select count(*)::text from public.crm_duplicate_dismissals'), 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── ADD / MAIN ─────────────────────────────
do $t$
declare v jsonb; v_key text := pg_temp.rk();
begin
  perform pg_temp.host('h1', 'M27 Kestrel', 'kestrel@m27.example.test');
  perform pg_temp.brand('bA', 'M27 Kestrel Events');
  perform pg_temp.brand('bB', 'M27 Kestrel Rooftop');
  perform pg_temp.brand('bL', 'M27 Kestrel Live', true);
  v := pg_temp.add('h1', 'brand', 'bA', v_key)::jsonb;
  perform pg_temp.chk('ADD', 'the first brand is the main brand and the column holds it', pg_temp.links('h1'), '*M27 Kestrel Events|M27 Kestrel Events');
  perform pg_temp.chk('ADD', 'the answer carries the links list', (v->'links'->0->>'name') || '|' || (v->'links'->0->>'is_main'), 'M27 Kestrel Events|true');
  perform pg_temp.chk('ADD', 'the stage rule ran: no demo Yes, the stage stays', pg_temp.stage('h1'), 'contacted');
  perform pg_temp.chk('ADD', 'History says it was linked', pg_temp.notes('h1', 'Linked M27 Kestrel Events (brand).'), '1');
  perform pg_temp.chk('ADD', 'the same request key replays and adds nothing',
    (pg_temp.add('h1', 'brand', 'bA', v_key)::jsonb->>'replayed') || '|' || (select count(*) from public.crm_record_links where record_id = pg_temp.id('h1'))::text, 'true|1');
  perform pg_temp.lk('ADD', 'a request key used for another link is refused', pg_temp.add('h1', 'brand', 'bB', v_key), 'ERR:22023:request_key_reused:%');
  perform pg_temp.add('h1', 'brand', 'bB');
  perform pg_temp.chk('ADD', 'a second brand without a listing is an extra; the main stays',
    pg_temp.links('h1'), '*M27 Kestrel Events,M27 Kestrel Rooftop|M27 Kestrel Events');
  perform pg_temp.chk('ADD', 'linking the same brand twice says already_linked', pg_temp.add('h1', 'brand', 'bB')::jsonb->>'status', 'already_linked');
  perform pg_temp.lk('ADD', 'an agent is refused',
    pg_temp.agent('kemi', format('select public.crm_record_link_add(%L::uuid, ''brand'', %L::uuid, null)::text', pg_temp.id('h1'), pg_temp.id('bL'))),
    'ERR:42501:people_only:%');
  v := pg_temp.add('h1', 'brand', 'bL')::jsonb;
  perform pg_temp.chk('ADD', 'a brand with a public listing becomes main when the main has none',
    pg_temp.links('h1'), '*M27 Kestrel Live,M27 Kestrel Events,M27 Kestrel Rooftop|M27 Kestrel Live');
  perform pg_temp.chk('STAGE', 'and the stage rule moved the card to Live', pg_temp.stage('h1') || '|' || coalesce(v->>'moved_to', '-'), 'live|live');
  perform pg_temp.chk('ADD', 'History names the new main and the brand that stays',
    pg_temp.notes('h1', 'Linked M27 Kestrel Live (brand). It has a public listing, so it is now the main brand; M27 Kestrel Events stays linked.'), '1');
  -- Make a brand without a listing the main one: Live goes back to Setting up, as for any brand link.
  v := pg_temp.main('h1', 'bB')::jsonb;
  perform pg_temp.chk('STAGE', 'making a brand without a listing main moves Live back to Setting up',
    pg_temp.stage('h1') || '|' || pg_temp.links('h1'), 'setup|*M27 Kestrel Rooftop,M27 Kestrel Events,M27 Kestrel Live|M27 Kestrel Rooftop');
  perform pg_temp.chk('STAGE', 'with the existing stage rule''s words',
    pg_temp.notes('h1', 'Linked to M27 Kestrel Rooftop, which has no public listing yet. Stage moved back to Setting up.'), '1');
  v := pg_temp.main('h1', 'bL')::jsonb;
  perform pg_temp.chk('STAGE', 'making the live brand main again moves it to Live', pg_temp.stage('h1'), 'live');
  perform pg_temp.chk('ADD', 'set main on the main says unchanged', pg_temp.main('h1', 'bL')::jsonb->>'status', 'unchanged');
end;
$t$;

-- ───────────────────────────── REMOVE ─────────────────────────────
do $t$
declare v jsonb;
begin
  perform pg_temp.lk('REMOVE', 'a reason is required', pg_temp.remove_('h1', 'bL', '  '), 'ERR:22023:reason_required:%');
  v := pg_temp.remove_('h1', 'bL', 'Their old brand')::jsonb;
  perform pg_temp.chk('REMOVE', 'removing the main promotes the oldest other brand',
    pg_temp.links('h1'), '*M27 Kestrel Events,M27 Kestrel Rooftop|M27 Kestrel Events');
  perform pg_temp.chk('REMOVE', 'History has the reason and the new main',
    pg_temp.notes('h1', 'Removed the link to M27 Kestrel Live (brand): Their old brand M27 Kestrel Events is now the main brand.'), '1');
  perform pg_temp.chk('STAGE', 'the new main has no listing: Live back to Setting up', pg_temp.stage('h1'), 'setup');
  perform pg_temp.add('h1', 'brand', 'bL');
  perform pg_temp.remove_('h1', 'bA', 'Not theirs');
  perform pg_temp.remove_('h1', 'bL', 'Closed that brand');
  perform pg_temp.chk('REMOVE', 'a brand with a listing is promoted first, else the next', pg_temp.links('h1'), '*M27 Kestrel Rooftop|M27 Kestrel Rooftop');
  perform pg_temp.add('h1', 'brand', 'bL');
  perform pg_temp.remove_('h1', 'bB', 'Not theirs');
  perform pg_temp.chk('REMOVE', 'removing a main with a live brand beside it promotes the live one (Live)', pg_temp.links('h1') || '|' || pg_temp.stage('h1'),
    '*M27 Kestrel Live|M27 Kestrel Live|live');
  perform pg_temp.remove_('h1', 'bL', 'Wrong card');
  perform pg_temp.chk('REMOVE', 'removing the last brand clears the column; Live goes back to Setting up',
    pg_temp.links('h1') || '|' || pg_temp.stage('h1'), '-|-|setup');
  perform pg_temp.place('pP', 'M27 Kestrel Hall');
  perform pg_temp.add('h1', 'place', 'pP');
  perform pg_temp.chk('REMOVE', 'a place link fills place_id',
    (select (place_id = pg_temp.id('pP'))::text from public.crm_records where id = pg_temp.id('h1')), 'true');
end;
$t$;

-- ───────────────────────────── AUTO ─────────────────────────────
do $t$
declare v jsonb;
begin
  perform pg_temp.host('h2', 'M27 Osprey', 'osprey@m27.example.test');
  perform pg_temp.brand('bO', 'M27 Osprey Nights');
  perform pg_temp.add('h2', 'brand', 'bO');
  perform pg_temp.brand('bO2', 'M27 Osprey Kitchen', false, 'osprey@m27.example.test');
  v := public.ops_brand_autolink_one(pg_temp.id('bO2'));
  perform pg_temp.chk('AUTO', 'a brand that signs up with the card''s email is added beside the main brand',
    (v->>'status') || '|' || pg_temp.links('h2'), 'linked|*M27 Osprey Nights,M27 Osprey Kitchen(auto)|M27 Osprey Nights');
  perform pg_temp.chk('AUTO', 'History says it linked by itself',
    pg_temp.notes('h2', 'Brand M27 Osprey Kitchen linked by itself as another brand on this card: same email as this card.'), '1');
  perform pg_temp.chk('AUTO', 'running it again finds the card (has_card), nothing doubles',
    (public.ops_brand_autolink_one(pg_temp.id('bO2'))->>'status') || '|' || (select count(*) from public.crm_record_links where record_id = pg_temp.id('h2') and removed_at is null)::text,
    'has_card|2');
  perform pg_temp.chk('AUTO', 'the brand finds its host card through the extra link',
    pg_temp.person('kemi', format('select public.ops_brand_host_record(%L::uuid)->>''record_id''', pg_temp.id('bO2'))), pg_temp.id('h2')::text);
end;
$t$;

-- ───────────────────────────── DUPES ─────────────────────────────
do $t$
declare v jsonb;
begin
  perform pg_temp.host('h3', 'M27 Pelican', 'pelican@m27.example.test');
  perform pg_temp.host('h4', 'M27 Flamingo', 'flamingo@m27.example.test');
  perform pg_temp.brand('bS', 'M27 Shared Brand');
  perform pg_temp.add('h3', 'brand', 'bS');
  perform pg_temp.add('h4', 'brand', 'bS');
  perform pg_temp.chk('DUPES', 'two hosts on one brand are NOT a duplicate (a brand has many hosts)', pg_temp.dupes('h3') || '|' || pg_temp.pair('h3', 'h4'), '-|-');
  perform pg_temp.chk('DUPES', 'the link still says which other card holds that brand',
    (select e->'also_on'->0->>'name' from jsonb_array_elements(pg_temp.get('h3')->'links') e where e->>'kind' = 'brand'), 'M27 Flamingo');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (pg_temp.id('h4'), 'email', 'pelican@m27.example.test', public.crm_ident_key('email', 'pelican@m27.example.test'), 'm27-owner@usemingla.com');
  perform pg_temp.chk('DUPES', 'a shared email flags the pair on the card', pg_temp.dupes('h3'), 'M27 Flamingo:shared_email');
  perform pg_temp.chk('DUPES', 'and on the other card', pg_temp.dupes('h4'), 'M27 Pelican:shared_email');
  perform pg_temp.chk('DUPES', 'and in the duplicates list', pg_temp.pair('h3', 'h4'), 'shared_email');
  perform pg_temp.lk('DUPES', 'not a duplicate needs a reason',
    pg_temp.person('kemi', format('select public.crm_duplicate_dismiss(%L::uuid, %L::uuid, '''')::text', pg_temp.id('h3'), pg_temp.id('h4'))), 'ERR:22023:reason_required:%');
  perform pg_temp.lk('DUPES', 'an agent cannot mark it',
    pg_temp.agent('kemi', format('select public.crm_duplicate_dismiss(%L::uuid, %L::uuid, ''x'')::text', pg_temp.id('h3'), pg_temp.id('h4'))), 'ERR:42501:%');
  v := pg_temp.person('kemi', format('select public.crm_duplicate_dismiss(%L::uuid, %L::uuid, %L)::text', pg_temp.id('h4'), pg_temp.id('h3'), 'Two venues of one group'))::jsonb;
  perform pg_temp.chk('DUPES', 'not a duplicate hides the pair from both cards and the list',
    (v->>'status') || '|' || pg_temp.dupes('h3') || '|' || pg_temp.dupes('h4') || '|' || pg_temp.pair('h3', 'h4'), 'dismissed|-|-|-');
  perform pg_temp.chk('DUPES', 'History on both cards has the reason',
    pg_temp.notes('h3', 'Marked as not a duplicate of M27 Flamingo: Two venues of one group') || pg_temp.notes('h4', 'Marked as not a duplicate of M27 Pelican: Two venues of one group'), '11');
  perform pg_temp.person('kemi', format('select public.crm_duplicate_undismiss(%L::uuid, %L::uuid)::text', pg_temp.id('h3'), pg_temp.id('h4')));
  perform pg_temp.chk('DUPES', 'the undo brings the pair back', pg_temp.pair('h3', 'h4'), 'shared_email');
  delete from public.crm_record_identifiers where record_id = pg_temp.id('h4') and value_key = public.crm_ident_key('email', 'pelican@m27.example.test');
  -- The same Mingla account through different details: one card has its email, the other its phone.
  insert into auth.users (id, email, phone) values ('48472700-0000-4000-c000-0000000000a1', 'heron.acct@m27.example.test', '2348011112222');
  perform pg_temp.host('h5', 'M27 Heron Email', 'heron.acct@m27.example.test');
  perform pg_temp.host('h6', 'M27 Ibis', 'ibis@m27.example.test');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (pg_temp.id('h6'), 'phone', '+234 801 111 2222', public.crm_ident_key('phone', '+234 801 111 2222'), 'm27-owner@usemingla.com');
  perform pg_temp.chk('DUPES', 'the same Mingla account through email and phone flags the pair', pg_temp.dupes('h6') || '|' || pg_temp.pair('h5', 'h6'),
    'M27 Heron Email:same_account|same_account');
end;
$t$;

-- ───────────────────────────── TEAM ─────────────────────────────
do $t$
declare v jsonb; r jsonb;
begin
  perform pg_temp.brand('bT1', 'M27 Team Brand One');
  perform pg_temp.brand('bT2', 'M27 Team Brand Two', true);
  set local session_replication_role = replica;
  insert into public.brand_team_members (brand_id, user_id, role, accepted_at) values
    (pg_temp.id('bT1'), '48472700-0000-4000-c000-0000000000a1', 'event_manager', now()),
    (pg_temp.id('bT2'), '48472700-0000-4000-c000-0000000000a1', 'brand_owner', now()),
    (pg_temp.id('bS'), '48472700-0000-4000-c000-0000000000a1', 'brand_admin', null);
  set local session_replication_role = origin;
  perform pg_temp.add('h5', 'brand', 'bT1');
  v := pg_temp.get('h5')->'links';
  perform pg_temp.chk('TEAM', 'every brand the host''s account is on the team of is listed, linked or not (an invite not accepted is not)',
    (select string_agg((e->>'name') || ':' || (e->>'source') || ':' || (e->'sources')::text || ':' || coalesce(e->>'team_role', '-') || ':' || (e->>'removable'), ',' order by e->>'name')
       from jsonb_array_elements(v) e),
    'M27 Team Brand One:hand:["hand", "team"]:event_manager:true,M27 Team Brand Two:team:["team"]:brand_owner:false');
  perform pg_temp.chk('TEAM', 'a team-only brand is not the main brand and does not move the card',
    pg_temp.links('h5') || '|' || pg_temp.stage('h5'), '*M27 Team Brand One|M27 Team Brand One|contacted');
  perform pg_temp.chk('TEAM', 'two cards on one brand''s team are not duplicates', pg_temp.pair('h5', 'h3'), '-');
end;
$t$;

-- ───────────────────────────── MERGE ─────────────────────────────
do $t$
declare v jsonb; v_m jsonb;
begin
  perform pg_temp.host('k', 'M27 Albatross', 'albatross@m27.example.test');
  perform pg_temp.host('d', 'M27 Cormorant', 'cormorant@m27.example.test');
  perform pg_temp.brand('bK', 'M27 Albatross Co');
  perform pg_temp.brand('bD', 'M27 Cormorant Co');
  perform pg_temp.brand('bD2', 'M27 Cormorant Bar');
  perform pg_temp.add('k', 'brand', 'bK');
  perform pg_temp.add('d', 'brand', 'bD');
  perform pg_temp.add('d', 'brand', 'bD2');
  perform pg_temp.add('d', 'place', 'pP');
  v_m := pg_temp.person('kemi', format('select public.crm_record_merge(%L::uuid, %L::uuid, %L)::text', pg_temp.id('k'), pg_temp.id('d'), pg_temp.rk()))::jsonb;
  perform pg_temp.chk('MERGE', 'cards with different brands now merge', (v_m ? 'merge_id')::text, 'true');
  perform pg_temp.chk('MERGE', 'the duplicate''s brands become extra brands on the kept card (source merge); its place is the kept card''s main place',
    pg_temp.links('k'), '*M27 Albatross Co,M27 Cormorant Bar(merge),M27 Cormorant Co(merge),*M27 Kestrel Hall(merge)|M27 Albatross Co');
  perform pg_temp.chk('MERGE', 'the archived duplicate holds no brand or place', pg_temp.links('d') || '|' ||
    (select coalesce(place_id::text, '-') from public.crm_records where id = pg_temp.id('d')), '-|-|-');
  perform pg_temp.chk('MERGE', 'History on the kept card counts the links',
    pg_temp.notes('k', 'Merged M27 Cormorant into this card. Its Mingla place is now linked here. 2 more brand or place links were added here.'), '1');
  v := pg_temp.person('kemi', format('select public.crm_record_unmerge(%L::uuid)::text', v_m->>'merge_id'))::jsonb;
  perform pg_temp.chk('MERGE', 'the undo takes the moved links off the kept card', pg_temp.links('k'), '*M27 Albatross Co|M27 Albatross Co');
  perform pg_temp.chk('MERGE', 'and gives the duplicate its links and columns back',
    pg_temp.links('d') || '|' || (select (place_id = pg_temp.id('pP'))::text from public.crm_records where id = pg_temp.id('d')),
    '*M27 Cormorant Co,M27 Cormorant Bar,*M27 Kestrel Hall|M27 Cormorant Co|true');
  -- A kept card with no brand takes the duplicate's main brand as its main (the old rule), and the undo gives it back.
  perform pg_temp.host('k2', 'M27 Gannet', 'gannet@m27.example.test');
  v_m := pg_temp.person('kemi', format('select public.crm_record_merge(%L::uuid, %L::uuid, %L)::text', pg_temp.id('k2'), pg_temp.id('d'), pg_temp.rk()))::jsonb;
  perform pg_temp.chk('MERGE', 'a kept card with no brand gets the duplicate''s main brand as main',
    pg_temp.links('k2'), '*M27 Cormorant Co(merge),M27 Cormorant Bar(merge),*M27 Kestrel Hall(merge)|M27 Cormorant Co');
  perform pg_temp.person('kemi', format('select public.crm_record_unmerge(%L::uuid)::text', v_m->>'merge_id'));
  perform pg_temp.chk('MERGE', 'and the undo restores both', pg_temp.links('k2') || '#' || pg_temp.links('d'),
    '-|-#*M27 Cormorant Co,M27 Cormorant Bar,*M27 Kestrel Hall|M27 Cormorant Co');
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
  if v_all < 45 then raise exception '#4847 card links implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 card links implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 card links implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
