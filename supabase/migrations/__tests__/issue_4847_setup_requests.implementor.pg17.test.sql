-- Issue #4847 M32 + M33 (setup packs and setup requests) -- implementor suite for
-- 20290115114847_issue_4847_m32_setup_packs.sql and 20290115124847_issue_4847_m33_setup_requests.sql on the fully
-- replayed PG17 schema. Everything is rolled back. Fixtures use demo names and example.test addresses only.
--
-- MINGLA-INVARIANT: I-SETUP-PACKS-NEVER-COLLECT-BANK-DETAILS | issue #4847 | no setup item asks for bank details; a custom item that does is refused.
-- MINGLA-INVARIANT: I-SETUP-PACK-PUBLISH-KEEPS-SENT-VERSIONS | issue #4847 | Publish makes a new version and never changes a published one.
-- MINGLA-INVARIANT: I-SETUP-ANSWERS-REACH-BRAND-ONLY-THROUGH-REVIEW | issue #4847 | only setup_apply (staff) writes brand fields, only ticked ones, with a 24-hour undo.
-- MINGLA-INVARIANT: I-SETUP-REPLY-FILES-ONLY-OPEN-REQUESTS | issue #4847 | reply files are kept only for a card with an open setup request.
-- MINGLA-INVARIANT: I-SETUP-PAGE-SHOWS-BUSINESS-NAME-ONLY | issue #4847 | the host page view carries no other card field.
--
--   GRANTS   PACKS   SAVE/PUBLISH   PREPARE/CREATE/SENT   STRIP   PAGE/ANSWER/SKIP/FILES/FINISH   REPLY/SORT
--   COMPLETE   REVIEW/APPLY/UNDO   RENEW/REPLACE   REMIND
--
-- FAILS-ON-REVERT: without M32 public.setup_packs does not exist (the first PACKS check fails).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48470000-0000-4000-c300-000000000001', 'seth.m334847@test.local'),
  ('tao',  '48470000-0000-4000-c300-000000000002', 'tao.m334847@test.local'),
  ('nobody', '48470000-0000-4000-c300-000000000003', 'nobody.m334847@test.local'),
  ('ada',  '48470000-0000-4000-c300-000000000004', 'ada@lanternroom.example.test'),
  ('tunde', '48470000-0000-4000-c300-000000000005', 'tunde@lanternroom.example.test'),
  ('mia',  '48470000-0000-4000-c300-000000000006', 'mia@harmattan.example.test'),
  ('gone', '48470000-0000-4000-c300-000000000007', 'gone@harmattan.example.test'),
  ('later', '48470000-0000-4000-c300-000000000008', 'later@harmattan.example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.m334847@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('tao.m334847@test.local', 'growth', 'active', now());
-- Team members' profile names (one display name is an address: it must never be shown).
set local session_replication_role = replica;
insert into public.profiles (id, display_name, first_name, last_name) values
  ('48470000-0000-4000-c300-000000000004', 'Ada Okafor', null, null),
  ('48470000-0000-4000-c300-000000000005', 'tunde@lanternroom.example.test', 'Tunde', 'Bello'),
  ('48470000-0000-4000-c300-000000000006', 'Mia Chen', null, null),
  ('48470000-0000-4000-c300-000000000007', 'Gone Person', null, null),
  ('48470000-0000-4000-c300-000000000008', 'Later Person', null, null)
on conflict (id) do update set display_name = excluded.display_name, first_name = excluded.first_name, last_name = excluded.last_name;
set local session_replication_role = origin;

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_ids (k text primary key, id uuid not null) on commit drop;

create function pg_temp.claims(p_who text) returns void
language plpgsql as $fn$
declare v_id uuid; v_email text;
begin
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  perform set_config('request.jwt.claim.sub', v_id::text, true);
  perform set_config('request.jwt.claim.email', v_email, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.role', '', true);
end;
$fn$;
create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    perform pg_temp.claims(p_who);
    set local role authenticated;
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.anon(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    perform set_config('request.jwt.claim.sub', '', true);
    set local role anon;
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.service(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
    perform set_config('request.jwt.claim.role', 'service_role', true);
    perform set_config('request.jwt.claim.sub', '', true);
    execute p_sql into v_out;
    perform set_config('request.jwt.claim.role', '', true);
    return v_out;
  exception when others then
    perform set_config('request.jwt.claim.role', '', true);
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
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
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want %s', coalesce(left(p_got, 600), 'NULL'), coalesce(p_want, 'NULL')));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(left(p_got, 600), 'NULL') || ', want ' || coalesce(p_want, 'NULL') || ')' end;
end;
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_like text) returns void
language plpgsql as $fn$
declare v_ok boolean := coalesce(p_got like p_like, false);
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want like %s', coalesce(left(p_got, 600), 'NULL'), p_like));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(left(p_got, 600), 'NULL') || ', want like ' || p_like || ')' end;
end;
$fn$;
create function pg_temp.keep(p_k text, p_id uuid) returns uuid
language sql as $fn$ insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id $fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.host(p_k text, p_name text, p_email text default null, p_stage text default 'contacted') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, p_stage, 'seth.m334847@test.local', 'seth.m334847@test.local');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'tao.m334847@test.local', 'seth.m334847@test.local');
  if p_email is not null then
    insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    values (v_id, 'email', p_email, public.crm_ident_key('email', p_email), 'seth.m334847@test.local');
  end if;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.brand(p_k text, p_name text) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into public.brands (id, account_id, name, slug, city)
  values (v_id, '48470000-0000-4000-c300-000000000004', p_name, 'm33-' || p_k || '-' || left(md5(v_id::text), 6), 'Lagos');
  set local session_replication_role = origin;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.link(p_card text, p_brand text) returns void
language sql as $fn$
  insert into public.crm_record_links (record_id, kind, brand_id, is_main, linked_by)
  values (pg_temp.id(p_card), 'brand', pg_temp.id(p_brand),
          not exists (select 1 from public.crm_record_links l where l.record_id = pg_temp.id(p_card) and l.kind = 'brand' and l.removed_at is null and l.is_main),
          'seth.m334847@test.local')
$fn$;
-- A storage object (as the storage API would record it).
create function pg_temp.obj(p_bucket text, p_name text, p_size bigint) returns void
language sql as $fn$
  insert into storage.objects (bucket_id, name, metadata) values (p_bucket, p_name, jsonb_build_object('size', p_size, 'mimetype', 'image/png'))
$fn$;
create function pg_temp.h(p_code text) returns text language sql as $fn$ select encode(extensions.digest(p_code, 'sha256'), 'hex') $fn$;
create function pg_temp.svc(p_fn text, p_hash text, p_args text default '') returns text
language sql as $fn$ select pg_temp.service(format('select public.%s(%L%s)::text', p_fn, p_hash, p_args)) $fn$;
create function pg_temp.icp(p_card text, p_icp text) returns void
language sql as $fn$ insert into public.crm_record_icps (record_id, pipeline, icp, is_main, added_by) values (pg_temp.id(p_card), 'hosts', p_icp, true, 'seth.m334847@test.local') $fn$;
create temp table tx_kv (k text primary key, v text) on commit drop;
create function pg_temp.put(p_k text, p_v text) returns text language sql as $fn$ insert into tx_kv values (p_k, p_v) on conflict (k) do update set v = excluded.v returning v $fn$;
create function pg_temp.get(p_k text) returns text language sql as $fn$ select v from tx_kv where k = p_k $fn$;

do $setup$
begin
  set local session_replication_role = replica;
  insert into public.creator_accounts (id) values ('48470000-0000-4000-c300-000000000004') on conflict (id) do nothing;
  set local session_replication_role = origin;
  perform pg_temp.brand('lantern', 'M33 Lantern Room');
  perform pg_temp.brand('harmattan', 'M33 Harmattan Club');
  set local session_replication_role = replica;
  update public.brands set profile_photo_url = 'https://example.test/logo.png', venue_category = 'restaurant', description = null where id = pg_temp.id('lantern');
  update public.brands set venue_category = 'bar_lounge' where id = pg_temp.id('harmattan');
  set local session_replication_role = origin;
  perform pg_temp.host('ada', 'Ada Okafor', 'ada@lanternroom.example.test', 'setup');
  perform pg_temp.host('mia', 'Mia Chen', 'mia@harmattan.example.test', 'demo_held');
  perform pg_temp.host('leo', 'Leo Martins', 'leo@example.test');
  perform pg_temp.host('dnc', 'Dana Cole', 'dana@example.test');
  perform pg_temp.host('evt', 'Eve Tran', 'eve@example.test', 'setup');
  perform pg_temp.link('ada', 'lantern');
  perform pg_temp.link('mia', 'harmattan');
  perform pg_temp.icp('ada', 'restaurant_bar');
  perform pg_temp.icp('mia', 'restaurant_bar');
  perform pg_temp.icp('evt', 'event_organizer');
  update public.crm_records set contact_rule = 'do_not_contact', contact_rule_reason = 'Asked us to stop', contact_rule_by = 'seth.m334847@test.local',
         contact_rule_at = now() where id = pg_temp.id('dnc');
  update public.crm_record_owners set is_main = true where record_id in (select id from tx_ids);
end
$setup$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
begin
  perform pg_temp.lk('GRANTS', 'anon cannot list packs', pg_temp.anon('select public.setup_packs_list()::text'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'a person without the crm area is refused', pg_temp.as_('nobody', 'select public.setup_packs_list()::text'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'a signed-in person cannot read setup_packs', pg_temp.as_('tao', 'select count(*)::text from public.setup_packs'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'the host page RPC is the server''s', pg_temp.as_('tao', 'select public.setup_answer(''x'',''about'',''"y"'')::text'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'the sweep is the server''s', pg_temp.as_('tao', 'select public.setup_sweep_claim()::text'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'anon cannot read the strip', pg_temp.anon(format('select public.setup_strip(%L::uuid)::text', pg_temp.id('ada'))), 'ERR:42501:%');
end
$t$;

-- ───────────────────────────── PACKS ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.as_('tao', 'select public.setup_packs_list()::text')::jsonb;
  perform pg_temp.chk('PACKS', 'ten packs', jsonb_array_length(v->'packs')::text, '10');
  perform pg_temp.chk('PACKS', 'every pack starts as a draft', (select count(*)::text from jsonb_array_elements(v->'packs') p where p->>'status' = 'draft'), '10');
  perform pg_temp.chk('PACKS', 'templates start not submitted', v->'templates'->>'mingla_setup_request', 'not_submitted');
  perform pg_temp.chk('PACKS', 'every pack item is in the library', (select count(*)::text from public.setup_pack_versions w, jsonb_array_elements(w.items) e
      where not exists (select 1 from public.setup_items i where i.key = e->>'key')), '0');
  perform pg_temp.chk('PACKS', 'no item asks for bank details', (select count(*)::text from public.setup_items i
      where lower(concat_ws(' ', i.label, i.example)) ~ '(bank|iban|routing|sort code|account number)'), '0');
  perform pg_temp.chk('PACKS', 'Payouts is a pointer, never needed', (select kind || ':' || (select bool_or((e->>'required')::boolean)::text from public.setup_pack_versions w, jsonb_array_elements(public.setup_items_json(w.items)) e where e->>'key' = 'payouts')
      from public.setup_items where key = 'payouts'), 'pointer:false');
  perform pg_temp.chk('PACKS', 'the pack for a restaurant card', (select label from public.setup_packs where id = public.setup_pack_for_record(pg_temp.id('ada'))), 'Restaurant / café');
  perform pg_temp.chk('PACKS', 'a bar brand gets the Bar variant', (select label from public.setup_packs where id = public.setup_pack_for_record(pg_temp.id('mia'))), 'Bar, lounge or club');
  perform pg_temp.chk('PACKS', 'an event organiser gets its pack', (select label from public.setup_packs where id = public.setup_pack_for_record(pg_temp.id('evt'))), 'Event organiser');
  perform pg_temp.chk('PACKS', 'no ICP gets Default', (select label from public.setup_packs where id = public.setup_pack_for_record(pg_temp.id('leo'))), 'Default');
end
$t$;

-- ───────────────────────────── SAVE AND PUBLISH ─────────────────────────────
do $t$
declare v jsonb; p uuid := '48470032-0000-4000-a000-000000000001'; v_items jsonb; v_email jsonb; v_rem jsonb; v_wa jsonb; v_r jsonb;
begin
  v := pg_temp.as_('tao', format('select public.setup_pack_get(%L::uuid)::text', p))::jsonb;
  perform pg_temp.chk('SAVE', 'the draft v1 is what is edited', (v->'editing'->>'version') || ':' || (v->'editing'->>'draft'), '1:true');
  v_items := v->'editing'->'raw_items'; v_email := v->'editing'->'email'; v_rem := v->'editing'->'reminder'; v_wa := v->'editing'->'whatsapp'; v_r := v->'editing'->'reminders';
  -- Anyone on the team edits (growth here).
  v := pg_temp.as_('tao', format('select public.setup_pack_save(%L::uuid, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb)::text', p,
         v_items || '[{"key":"custom_parking","custom":true,"section":"page","label":"Parking","kind":"text","required":false}]', v_email, v_rem, v_wa, v_r))::jsonb;
  perform pg_temp.chk('SAVE', 'a custom item is kept on the draft', (select count(*)::text from jsonb_array_elements(v->'editing'->'items') e where e->>'key' = 'custom_parking' and (e->>'custom')::boolean), '1');
  perform pg_temp.chk('SAVE', 'still one draft, v1', (select count(*)::text || ':' || max(version)::text from public.setup_pack_versions where pack_id = p), '1:1');
  perform pg_temp.lk('SAVE', 'a custom item asking for bank details is refused', pg_temp.as_('tao', format('select public.setup_pack_save(%L::uuid, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb)::text', p,
         v_items || '[{"key":"custom_bank","custom":true,"label":"Your bank account number","kind":"text"}]', v_email, v_rem, v_wa, v_r)), 'ERR:22023:bank_details:%');
  perform pg_temp.lk('SAVE', 'an unknown standard item is refused', pg_temp.as_('tao', format('select public.setup_pack_save(%L::uuid, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb)::text', p,
         v_items || '[{"key":"made_up"}]', v_email, v_rem, v_wa, v_r)), 'ERR:22023:invalid_items:%');
  perform pg_temp.lk('SAVE', 'an email with no subject is refused', pg_temp.as_('tao', format('select public.setup_pack_save(%L::uuid, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb)::text', p,
         v_items, v_email || '{"subject":""}', v_rem, v_wa, v_r)), 'ERR:22023:invalid_words:%');
  perform pg_temp.lk('SAVE', 'reminder day 40 is refused', pg_temp.as_('tao', format('select public.setup_pack_save(%L::uuid, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb)::text', p,
         v_items, v_email, v_rem, v_wa, '{"days":[3,40],"call_day":10}')), 'ERR:22023:invalid_reminders:%');
  -- Publish v1.
  v := pg_temp.as_('tao', format('select public.setup_pack_publish(%L::uuid, %L)::text', p, 'First words'))::jsonb;
  perform pg_temp.chk('PUBLISH', 'publish makes v1 live', (v->'pack'->>'status') || ':' || (v->'pack'->>'version'), 'live:1');
  perform pg_temp.chk('PUBLISH', 'the history names who published', ((v->'history'->0->>'published_by_name') is not null and (v->'history'->0->>'version') = '1')::text, 'true');
  perform pg_temp.lk('PUBLISH', 'nothing to publish twice', pg_temp.as_('tao', format('select public.setup_pack_publish(%L::uuid)::text', p)), 'ERR:22023:nothing_to_publish:%');
  -- Editing again makes v2 as a draft; v1 is unchanged.
  perform pg_temp.as_('tao', format('select public.setup_pack_save(%L::uuid, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb)::text', p,
         v_items, v_email || '{"subject":"Let''s get {business} on Mingla"}', v_rem, v_wa, v_r));
  perform pg_temp.chk('PUBLISH', 'a new edit is a v2 draft', (select string_agg(version || ':' || (published_at is not null)::text, ',' order by version) from public.setup_pack_versions where pack_id = p), '1:true,2:false');
  perform pg_temp.chk('PUBLISH', 'v1''s words never change', (select email->>'subject' from public.setup_pack_versions where pack_id = p and version = 1), 'Let''s get {business} live');
  perform pg_temp.chk('PUBLISH', 'the live version stays v1 until published', (select current_version::text from public.setup_packs where id = p), '1');
  -- Event pack published as is.
  perform pg_temp.as_('tao', 'select public.setup_pack_publish(''48470032-0000-4000-a000-000000000004''::uuid)::text');
  perform pg_temp.chk('TEMPLATES', 'staff record the template state', pg_temp.as_('tao', 'select public.setup_template_set_state(''mingla_setup_request'', ''pending'')->>''state'''), 'pending');
  perform pg_temp.lk('TEMPLATES', 'only the two setup templates', pg_temp.as_('tao', 'select public.setup_template_set_state(''other'', ''approved'')::text'), 'ERR:P0002:%');
end
$t$;

-- ───────────────────────────── SEND ─────────────────────────────
do $t$
declare v jsonb; v_key uuid := gen_random_uuid(); v_code text;
begin
  v := pg_temp.as_('tao', format('select public.setup_send_prepare(%L::uuid)::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.chk('PREPARE', 'the card''s pack is suggested', v->'pack'->>'label', 'Restaurant / café');
  perform pg_temp.chk('PREPARE', 'email is open', v->'channels'->'email'->>'ok', 'true');
  perform pg_temp.chk('PREPARE', 'WhatsApp says why (no phone)', v->'channels'->'whatsapp'->>'code', 'no_phone');
  perform pg_temp.chk('PREPARE', 'default channel is Email', v->>'default_channels', '["email"]');
  perform pg_temp.chk('PREPARE', 'the logo is already on Mingla and not asked', (select (i->>'on_mingla') || ':' || (i->>'asked') from jsonb_array_elements(v->'items') i where i->>'key' = 'logo'), 'true:false');
  perform pg_temp.chk('PREPARE', 'an optional item off by default is not asked', (select i->>'asked' from jsonb_array_elements(v->'items') i where i->>'key' = 'dietary_vibe'), 'false');
  perform pg_temp.chk('PREPARE', 'the tokens are the person and the business', (v->'tokens'->>'first_name') || '|' || (v->'tokens'->>'business'), 'Ada|M33 Lantern Room');
  v := pg_temp.as_('tao', format('select public.setup_send_prepare(%L::uuid)::text', pg_temp.id('dnc')))::jsonb;
  perform pg_temp.chk('PREPARE', 'Do not contact blocks both', (v->'channels'->'email'->>'code') || ':' || (v->'channels'->'whatsapp'->>'code'), 'do_not_contact:do_not_contact');
  perform pg_temp.chk('PREPARE', 'nothing to send by', v->>'default_channels', '[]');
  -- A draft pack can't be sent.
  perform pg_temp.lk('CREATE', 'a draft pack is refused', pg_temp.as_('tao', format('select public.setup_request_create(%L::uuid, %L::uuid, null, null, array[''email''], null, %L::uuid)::text',
      pg_temp.id('mia'), '48470032-0000-4000-a000-000000000002', gen_random_uuid())), 'ERR:22023:pack_draft:%');
  v := pg_temp.as_('tao', format('select public.setup_request_create(%L::uuid, %L::uuid, array[''tagline''], array[''dietary_vibe''], array[''email''], ''tao.m334847@test.local'', %L::uuid)::text',
      pg_temp.id('ada'), '48470032-0000-4000-a000-000000000001', v_key))::jsonb;
  v_code := v->>'code';
  perform pg_temp.put('code1', v_code); perform pg_temp.put('req1', v->'request'->>'id');
  perform pg_temp.chk('CREATE', 'a 12-character code and its link', (v_code ~ '^[A-Za-z0-9]{12}$')::text || ':' || (v->>'url' = 'https://host.usemingla.com/s/' || v_code)::text, 'true:true');
  perform pg_temp.chk('CREATE', 'only the hash is the key', (select (token_sha256 = pg_temp.h(v_code))::text from public.crm_upload_tokens where id = (v->'request'->>'id')::uuid), 'true');
  perform pg_temp.chk('CREATE', 'the sheet switched tagline off and dietary on', (select string_agg((i->>'key') || '=' || (i->>'asked'), ',' order by i->>'key') from public.crm_upload_tokens t, jsonb_array_elements(t.items) i
      where t.id = (v->'request'->>'id')::uuid and i->>'key' in ('tagline','dietary_vibe')), 'dietary_vibe=true,tagline=false');
  perform pg_temp.chk('CREATE', 'the same send key is the same request', pg_temp.as_('tao', format('select (public.setup_request_create(%L::uuid, %L::uuid, null, null, array[''email''], null, %L::uuid))->>''code''',
      pg_temp.id('ada'), '48470032-0000-4000-a000-000000000001', v_key)), v_code);
  perform pg_temp.chk('CREATE', 'not sent yet: the page link answers but the strip has no request', pg_temp.as_('tao', format('select (public.setup_strip(%L::uuid))->>''request''', pg_temp.id('ada'))), null);
  v := pg_temp.service(format('select public.setup_request_sent(%L::uuid, ''email'', null, ''thread-m33-1'')::text', pg_temp.get('req1')))::jsonb;
  perform pg_temp.chk('SENT', 'marked sent by email', (v->>'state') || ':' || (v->>'sent_via'), 'sent:["email"]');
  perform pg_temp.chk('SENT', 'History says so', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body like 'Setup request sent (Restaurant / café v1): by email.'), '1');
  v := pg_temp.as_('tao', format('select public.setup_strip(%L::uuid)::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.chk('STRIP', 'the strip shows the request', (v->>'show') || ':' || (v->'request'->>'state') || ':' || (v->'request'->>'pack'), 'true:sent:Restaurant / café');
  perform pg_temp.chk('STRIP', 'Copy link has the url', v->'request'->>'url', 'https://host.usemingla.com/s/' || v_code);
  perform pg_temp.chk('STRIP', 'the logo shows On Mingla', (select i->>'source_words' from jsonb_array_elements(v->'request'->'items') i where i->>'key' = 'logo'), 'On Mingla');
  perform pg_temp.chk('STRIP', 'a card before demo does not show it', pg_temp.as_('tao', format('select (public.setup_strip(%L::uuid))->>''show''', pg_temp.id('leo'))), 'false');
  perform pg_temp.chk('STRIP', 'a card after a good demo shows it', pg_temp.as_('tao', format('select (public.setup_strip(%L::uuid))->>''show''', pg_temp.id('mia'))), 'true');
end
$t$;

-- ───────────────────────────── HOST PAGE ─────────────────────────────
do $t$
declare v jsonb; hsh text := pg_temp.h(pg_temp.get('code1')); f jsonb; v_req uuid := pg_temp.get('req1')::uuid; j integer;
begin
  v := pg_temp.svc('crm_upload_get', hsh)::jsonb;
  perform pg_temp.chk('PAGE', 'version 2 page with the business name', (v->>'version') || ':' || (v->>'business') || ':' || (v->>'pack'), '2:M33 Lantern Room:Restaurant / café');
  perform pg_temp.chk('PAGE', 'the page never carries the card''s email', (v::text like '%lanternroom.example.test%')::text, 'false');
  perform pg_temp.chk('PAGE', 'sections in order', (select string_agg(s->>'label', ',' order by n) from jsonb_array_elements(v->'sections') with ordinality x(s, n)), 'Your page,Your first offering,Your team,Getting paid');
  perform pg_temp.chk('PAGE', 'an item on Mingla is not on the page', (select count(*)::text from jsonb_array_elements(v->'sections') s, jsonb_array_elements(s->'items') i where i->>'key' = 'logo'), '0');
  perform pg_temp.chk('PAGE', 'opening counts once in History', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body = 'Opened the setup page.'), '1');
  perform pg_temp.svc('crm_upload_get', hsh);
  perform pg_temp.chk('PAGE', 'a second open is not a second line', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body = 'Opened the setup page.'), '1');
  perform pg_temp.chk('PAGE', 'the strip says opened', pg_temp.as_('tao', format('select (public.setup_strip(%L::uuid))->''request''->>''state''', pg_temp.id('ada'))), 'opened');
  v := pg_temp.svc('setup_answer', hsh, ', ''about'', ''"Six courses, candles and good records every Friday night."''::jsonb')::jsonb;
  perform pg_temp.chk('ANSWER', 'About saves and ticks', (select i->>'done' from jsonb_array_elements(v->'sections'->0->'items') i where i->>'key' = 'about'), 'true');
  perform pg_temp.lk('ANSWER', 'a choice not offered is refused', pg_temp.svc('setup_answer', hsh, ', ''price_range'', ''"cheap"''::jsonb'), 'ERR:22023:invalid_answer:%');
  perform pg_temp.lk('ANSWER', 'a number out of range is refused', pg_temp.svc('setup_answer', hsh, ', ''party_size'', ''9999''::jsonb'), 'ERR:22023:invalid_answer:%');
  perform pg_temp.lk('ANSWER', 'hours need both times', pg_temp.svc('setup_answer', hsh, ', ''hours'', ''{"days":[{"d":1,"open":"18:00"}]}''::jsonb'), 'ERR:22023:invalid_answer:%');
  perform pg_temp.lk('ANSWER', 'an item not on the request is refused', pg_temp.svc('setup_answer', hsh, ', ''event_name'', ''"x"''::jsonb'), 'ERR:22023:invalid_item:%');
  perform pg_temp.lk('ANSWER', 'a file item is not typed', pg_temp.svc('setup_answer', hsh, ', ''menu'', ''"x"''::jsonb'), 'ERR:22023:invalid_item:%');
  perform pg_temp.svc('setup_answer', hsh, ', ''hours'', ''{"days":[{"d":1,"open":"18:00","close":"23:00"},{"d":4,"open":"18:00","close":"23:30"}]}''::jsonb');
  perform pg_temp.svc('setup_answer', hsh, ', ''price_range'', ''"₦₦"''::jsonb');
  perform pg_temp.svc('setup_answer', hsh, ', ''tables'', ''[{"seats":2,"count":6},{"seats":4,"count":4},{}]''::jsonb');
  perform pg_temp.chk('ANSWER', 'rows keep only filled rows', (select (i->'value')::text from public.crm_upload_tokens t, jsonb_array_elements(t.items) i where t.id = v_req and i->>'key' = 'tables'), '[{"count": 6, "seats": 2}, {"count": 4, "seats": 4}]');
  perform pg_temp.svc('setup_answer', hsh, ', ''party_size'', ''10''::jsonb');
  perform pg_temp.svc('setup_answer', hsh, ', ''book_ahead'', ''"30 days"''::jsonb');
  perform pg_temp.svc('setup_answer', hsh, ', ''address'', ''{"text":"12 Demo Road, Lagos"}''::jsonb');
  perform pg_temp.svc('setup_answer', hsh, ', ''business_name'', ''"M33 Lantern Room"''::jsonb');
  perform pg_temp.lk('ANSWER', 'a team email must look right', pg_temp.svc('setup_answer', hsh, ', ''team'', ''[{"email":"no"}]''::jsonb'), '%');
  perform pg_temp.svc('setup_answer', hsh, ', ''team'', ''{"none":true}''::jsonb');
  perform pg_temp.svc('setup_answer', hsh, ', ''links'', ''[{"url":"instagram.com/lanternroom.demo"},{"url":"https://lanternroom.example.test"}]''::jsonb');
  -- Skips.
  perform pg_temp.lk('SKIP', 'a needed item cannot be skipped', pg_temp.svc('setup_skip', hsh, ', ''about'', true'), 'ERR:22023:invalid_item:%');
  v := pg_temp.svc('setup_skip', hsh, ', ''deposit'', true')::jsonb;
  perform pg_temp.chk('SKIP', 'an optional item can be skipped', (select i->>'skipped' from jsonb_array_elements(v->'sections') s, jsonb_array_elements(s->'items') i where i->>'key' = 'deposit'), 'true');
  -- Files.
  perform pg_temp.lk('FILES', 'a PDF is not a picture', pg_temp.svc('setup_file_add', hsh, ', ''cover'', ''x.pdf'', ''application/pdf'', 1000'), 'ERR:22023:invalid_file:%');
  perform pg_temp.lk('FILES', 'a 20 MB picture is too big', pg_temp.svc('setup_file_add', hsh, ', ''cover'', ''x.jpg'', ''image/jpeg'', 20000000'), 'ERR:22023:file_too_big:%');
  f := pg_temp.svc('setup_file_add', hsh, ', ''cover'', ''hall-evening.jpg'', ''image/jpeg'', 5000, true')::jsonb;
  perform pg_temp.put('cover_file', f->>'file_id');
  perform pg_temp.chk('FILES', 'the file goes into the host library', (select grp || '/' || sub_label || '/' || bucket || '/' || source from public.host_files where id = (f->>'file_id')::uuid), 'brand_assets/photos/host-library/setup_link');
  perform pg_temp.chk('FILES', 'path and thumb path', (f->>'path' like 'r/%/source')::text || ':' || (f->>'thumb_path' like 'r/%/thumb.jpg')::text, 'true:true');
  perform pg_temp.lk('FILES', 'done before the bytes are in is refused', pg_temp.svc('setup_file_done', hsh, format(', ''cover'', %L::uuid', f->>'file_id')), 'ERR:22023:not_uploaded:%');
  perform pg_temp.obj('host-library', f->>'path', 5000);
  v := pg_temp.svc('setup_file_done', hsh, format(', ''cover'', %L::uuid', f->>'file_id'))::jsonb;
  perform pg_temp.chk('FILES', 'the cover ticks with its file', (select (i->>'done') || ':' || jsonb_array_length(i->'files') from jsonb_array_elements(v->'sections'->0->'items') i where i->>'key' = 'cover'), 'true:1');
  perform pg_temp.chk('FILES', 'the library counts it', (select (uploaded_at is not null)::text from public.host_files where id = (f->>'file_id')::uuid), 'true');
  -- Photos need 5: one is not enough.
  for j in 1..2 loop
    f := pg_temp.svc('setup_file_add', hsh, format(', ''photos'', %L, ''image/png'', 3000', 'p' || j || '.png'))::jsonb;
    perform pg_temp.obj('host-library', f->>'path', 3000);
    v := pg_temp.svc('setup_file_done', hsh, format(', ''photos'', %L::uuid', f->>'file_id'))::jsonb;
  end loop;
  perform pg_temp.chk('FILES', 'two photos of five are not done', (select (i->>'done') || ':' || jsonb_array_length(i->'files') from jsonb_array_elements(v->'sections'->0->'items') i where i->>'key' = 'photos'), 'false:2');
  v := pg_temp.svc('setup_file_remove', hsh, format(', ''photos'', %L::uuid', f->>'file_id'))::jsonb;
  perform pg_temp.chk('FILES', 'the host can remove an upload', (select jsonb_array_length(i->'files')::text from jsonb_array_elements(v->'sections'->0->'items') i where i->>'key' = 'photos'), '1');
  perform pg_temp.chk('FILES', 'a removed upload is archived, not deleted', (select archive_reason from public.host_files where id = (f->>'file_id')::uuid), 'Removed by the host on the setup page');
  perform pg_temp.lk('FINISH', 'Finish waits for the needed items', pg_temp.svc('setup_finish', hsh), 'ERR:22023:not_finished:%');
  perform pg_temp.chk('FINISH', 'nothing raised yet', (select count(*)::text from public.crm_alerts where dedupe_key = 'setup_review:' || v_req), '0');
  perform pg_temp.chk('PAGE', 'the link renewed to 30 days on activity', (select (expires_at > now() + interval '29 days')::text from public.crm_upload_tokens where id = v_req), 'true');
end
$t$;

-- ───────────────────────────── REPLIES ─────────────────────────────
do $t$
declare v jsonb; w uuid; m uuid; m2 uuid; v_req uuid := pg_temp.get('req1')::uuid;
begin
  insert into public.whatsapp_threads (wa_e164, record_id) values ('+2348000000001', pg_temp.id('ada')) returning id into w;
  insert into public.whatsapp_messages (thread_id, direction, kind, media_path, occurred_at) values (w, 'inbound', 'image', '2026/12/m33-one', now()) returning id into m;
  insert into storage.objects (bucket_id, name, metadata) values ('whatsapp-media', '2026/12/m33-one', '{"size": 4000, "mimetype": "image/jpeg"}');
  v := pg_temp.service(format('select public.setup_reply_whatsapp(%L::uuid)::text', m))::jsonb;
  perform pg_temp.chk('REPLY', 'a WhatsApp photo on an open request becomes To sort', (select grp || ':' || source from public.host_files where id = (v->>'file_id')::uuid), 'to_sort:whatsapp_reply');
  perform pg_temp.chk('REPLY', 'it says where to copy from', (v->>'from_bucket') || ':' || (v->>'from_path'), 'whatsapp-media:2026/12/m33-one');
  perform pg_temp.chk('REPLY', 'not counted until the bytes are copied', pg_temp.service(format('select public.setup_reply_file_done(%L::uuid)::text', v->>'file_id')), 'false');
  perform pg_temp.obj('host-library', v->>'path', 4000);
  perform pg_temp.chk('REPLY', 'done once copied', pg_temp.service(format('select public.setup_reply_file_done(%L::uuid)::text', v->>'file_id')), 'true');
  perform pg_temp.chk('REPLY', 'History says a photo is to sort', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body like 'A photo from their WhatsApp reply to sort:%'), '1');
  perform pg_temp.put('sort_file', v->>'file_id');
  perform pg_temp.chk('REPLY', 'the strip counts it', pg_temp.as_('tao', format('select (public.setup_strip(%L::uuid))->''to_sort''->>''count''', pg_temp.id('ada'))), '1');
  -- A card with no open request keeps nothing.
  insert into public.whatsapp_threads (wa_e164, record_id) values ('+2348000000002', pg_temp.id('leo')) returning id into w;
  insert into public.whatsapp_messages (thread_id, direction, kind, media_path, occurred_at) values (w, 'inbound', 'image', '2026/12/m33-two', now()) returning id into m2;
  insert into storage.objects (bucket_id, name, metadata) values ('whatsapp-media', '2026/12/m33-two', '{"size": 4000, "mimetype": "image/jpeg"}');
  perform pg_temp.chk('REPLY', 'no open request: nothing is kept', pg_temp.service(format('select public.setup_reply_whatsapp(%L::uuid)::text', m2)), null);
  perform pg_temp.chk('REPLY', 'and no library row', (select count(*)::text from public.host_files where record_id = pg_temp.id('leo')), '0');
  -- Email: the setup thread first, then the sender.
  perform pg_temp.chk('REPLY', 'an email in the setup thread matches the card', pg_temp.service('select public.setup_reply_email_match(''thread-m33-1'', ''someone@else.example.test'')::text'), pg_temp.id('ada')::text);
  perform pg_temp.chk('REPLY', 'the sender''s address matches too', pg_temp.service('select public.setup_reply_email_match(null, ''ADA@lanternroom.example.test'')::text'), pg_temp.id('ada')::text);
  perform pg_temp.chk('REPLY', 'a stranger matches nothing', pg_temp.service('select public.setup_reply_email_match(''other-thread'', ''x@y.example.test'')::text'), null);
  perform pg_temp.chk('REPLY', 'a card with no open request keeps no email file', pg_temp.service(format('select public.setup_reply_file_prepare(%L::uuid, ''email_reply'', ''menu.pdf'', ''application/pdf'', 1000)::text', pg_temp.id('leo'))), null);
  -- Sort the WhatsApp photo as Menu: it moves and ticks the item.
  v := pg_temp.as_('tao', format('select public.setup_sort_file(%L::uuid, ''menu'')::text', pg_temp.get('sort_file')))::jsonb;
  perform pg_temp.chk('SORT', 'the item ticks with the reply as its source', (select (i->>'done') || ':' || (i->>'source_words') from jsonb_array_elements(v->'items') i where i->>'key' = 'menu'), 'true:WhatsApp reply');
  perform pg_temp.chk('SORT', 'the file moves to Menu', (select grp || '/' || sub_label || '/' || setup_item_key from public.host_files where id = pg_temp.get('sort_file')::uuid), 'brand_assets/menu/menu');
  perform pg_temp.lk('SORT', 'only a file item', pg_temp.as_('tao', format('select public.setup_sort_file(%L::uuid, ''about'')::text', pg_temp.get('sort_file'))), 'ERR:22023:invalid_item:%');
  perform pg_temp.chk('SORT', 'the library file says From setup', (select public.host_file_used_on(f)->0->>'words' from public.host_files f where f.id = pg_temp.get('sort_file')::uuid), 'From setup: Menu');
end
$t$;

-- ───────────────────────────── COMPLETE ─────────────────────────────
do $t$
declare v jsonb; hsh text := pg_temp.h(pg_temp.get('code1')); f jsonb; j integer; v_req uuid := pg_temp.get('req1')::uuid;
begin
  -- [TEST-MOD #4847] the Restaurant pack now needs "Layout or floor plan" (a picture or a PDF, commit
  -- 53e5779cb6), so the host sends one before the last photos complete the request.
  f := pg_temp.svc('setup_file_add', hsh, ', ''floor_plan'', ''layout.pdf'', ''application/pdf'', 4000')::jsonb;
  perform pg_temp.obj('host-library', f->>'path', 4000);
  v := pg_temp.svc('setup_file_done', hsh, format(', ''floor_plan'', %L::uuid', f->>'file_id'))::jsonb;
  perform pg_temp.chk('COMPLETE', 'the layout ticks with its file', (select (i->>'done') || ':' || jsonb_array_length(i->'files') from jsonb_array_elements(v->'sections') s, jsonb_array_elements(s->'items') i where i->>'key' = 'floor_plan'), 'true:1');
  for j in 3..6 loop
    f := pg_temp.svc('setup_file_add', hsh, format(', ''photos'', %L, ''image/png'', 3000', 'p' || j || '.png'))::jsonb;
    perform pg_temp.obj('host-library', f->>'path', 3000);
    v := pg_temp.svc('setup_file_done', hsh, format(', ''photos'', %L::uuid', f->>'file_id'))::jsonb;
  end loop;
  perform pg_temp.chk('COMPLETE', 'every needed item in', v->'counts'->>'needed_left', '0');
  perform pg_temp.chk('COMPLETE', 'the request is finished', (select (finished_at is not null)::text from public.crm_upload_tokens where id = v_req), 'true');
  perform pg_temp.chk('COMPLETE', 'Review and apply is in Next up for the owner', (select title || '|' || (meta->>'verb') from public.crm_alerts where dedupe_key = 'setup_review:' || v_req), 'Review and apply setup: M33 Lantern Room|review_setup');
  perform pg_temp.chk('COMPLETE', 'History says setup complete', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body like 'Setup complete:%1 optional skipped.'), '1');
  v := pg_temp.svc('setup_finish', hsh)::jsonb;
  perform pg_temp.chk('COMPLETE', 'Finish shows the done page', v->>'finished', 'true');
  perform pg_temp.chk('COMPLETE', 'only one review task', (select count(*)::text from public.crm_alerts where dedupe_key like 'setup_review:%'), '1');
end
$t$;

-- ───────────────────────────── REVIEW AND APPLY ─────────────────────────────
do $t$
declare v jsonb; a uuid; v_req uuid := pg_temp.get('req1')::uuid;
begin
  v := pg_temp.as_('tao', format('select public.setup_review_get(%L::uuid)::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.chk('REVIEW', 'About is new, ticked (the brand has none)', (select (c->>'tick') || ':' || coalesce(c->>'now', 'none') from jsonb_array_elements(v->'changes') c where c->>'field' = 'bio'), 'true:none');
  perform pg_temp.chk('REVIEW', 'an item already on Mingla is not reviewed', (select count(*)::text from jsonb_array_elements(v->'changes') c where c->>'field' in ('logo','name')), '0');
  perform pg_temp.chk('REVIEW', 'offering answers are the build brief', (select string_agg(b->>'item', ',' order by b->>'item') from jsonb_array_elements(v->'brief') b where b->>'item' in ('tables','menu','price_range')), 'menu,price_range,tables');
  perform pg_temp.chk('REVIEW', 'hours read in words', (select c->>'new' from jsonb_array_elements(v->'changes') c where c->>'field' = 'hours'), 'Tue 18:00–23:00, Fri 18:00–23:30');
  perform pg_temp.chk('REVIEW', 'the host page never wrote to the brand', (select coalesce(description, 'empty') from public.brands where id = pg_temp.id('lantern')), 'empty');
  v := pg_temp.as_('tao', format('select public.setup_apply(%L::uuid, %L::jsonb)::text', pg_temp.id('ada'),
       jsonb_build_array(jsonb_build_object('field', 'bio', 'value', 'Six courses and candles.'),
                         jsonb_build_object('field', 'hours', 'value', '{"days":[{"d":1,"open":"18:00","close":"23:00"}]}'::jsonb),
                         jsonb_build_object('field', 'links', 'value', '[{"url":"instagram.com/lanternroom.demo"}]'::jsonb),
                         jsonb_build_object('field', 'address', 'value', '12 Demo Road, Lagos'))))::jsonb;
  a := (v->>'apply_id')::uuid;
  perform pg_temp.chk('APPLY', 'the ticked fields are written', (select description || '|' || address || '|' || (social_links->>'instagram') from public.brands where id = pg_temp.id('lantern')),
       'Six courses and candles.|12 Demo Road, Lagos|https://instagram.com/lanternroom.demo');
  perform pg_temp.chk('APPLY', 'hours: seven days, one open', (select count(*)::text || ':' || count(*) filter (where not is_closed)::text from public.brand_hours where brand_id = pg_temp.id('lantern') and venue_id is null), '7:1');
  perform pg_temp.chk('APPLY', 'the name is untouched (not ticked)', (select name from public.brands where id = pg_temp.id('lantern')), 'M33 Lantern Room');
  perform pg_temp.chk('APPLY', 'the review task is cleared', (select (cleared_at is not null)::text from public.crm_alerts where dedupe_key = 'setup_review:' || v_req), 'true');
  perform pg_temp.chk('APPLY', 'Build the first offering carries the brief', (select title || '|' || (jsonb_array_length(meta->'brief') > 0)::text from public.crm_alerts where dedupe_key = 'setup_build:' || v_req), 'Build the first offering: M33 Lantern Room|true');
  perform pg_temp.chk('APPLY', 'History says what was applied', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body like 'Applied 4 setup answers to M33 Lantern Room''s page:%'), '1');
  perform pg_temp.lk('APPLY', 'a field that can''t be applied is refused', pg_temp.as_('tao', format('select public.setup_apply(%L::uuid, ''[{"field":"payout_country","value":"NG"}]''::jsonb)::text', pg_temp.id('ada'))), 'ERR:22023:invalid_apply:%');
  perform pg_temp.lk('APPLY', 'a card with no brand is refused', pg_temp.as_('tao', format('select public.setup_apply(%L::uuid, ''[]''::jsonb)::text', pg_temp.id('leo'))), 'ERR:P0002:%');
  -- Undo.
  perform pg_temp.as_('tao', format('select public.setup_apply_undo(%L::uuid)::text', a));
  perform pg_temp.chk('UNDO', 'undo restores the old values', (select coalesce(description, 'empty') || '|' || coalesce(address, 'none') || '|' || social_links::text from public.brands where id = pg_temp.id('lantern')), 'empty|none|{}');
  perform pg_temp.chk('UNDO', 'undo restores the hours (none)', (select count(*)::text from public.brand_hours where brand_id = pg_temp.id('lantern')), '0');
  perform pg_temp.lk('UNDO', 'undo twice is refused', pg_temp.as_('tao', format('select public.setup_apply_undo(%L::uuid)::text', a)), 'ERR:22023:already_undone:%');
  update public.setup_applies set applied_at = now() - interval '25 hours', undone_at = null, undone_by = null where id = a;
  perform pg_temp.lk('UNDO', 'undo after 24 hours is refused', pg_temp.as_('tao', format('select public.setup_apply_undo(%L::uuid)::text', a)), 'ERR:22023:too_late:%');
end
$t$;

-- ───────────────────────────── RENEW AND REPLACE ─────────────────────────────
do $t$
declare v jsonb; old_hash text := pg_temp.h(pg_temp.get('code1')); v_code text;
begin
  v := pg_temp.as_('tao', format('select public.setup_link_renew(%L::uuid)::text', pg_temp.id('ada')))::jsonb;
  v_code := substr(v->>'url', length('https://host.usemingla.com/s/') + 1);
  perform pg_temp.chk('RENEW', 'a new code', (v_code <> pg_temp.get('code1') and v_code ~ '^[A-Za-z0-9]{12}$')::text, 'true');
  perform pg_temp.lk('RENEW', 'the old link stops', pg_temp.svc('crm_upload_get', old_hash), 'ERR:%not_found:%');
  perform pg_temp.chk('RENEW', 'the answers are kept', (pg_temp.svc('crm_upload_get', pg_temp.h(v_code))::jsonb)->>'finished', 'true');
  perform pg_temp.put('code2', v_code);
  -- A second request (Event pack, on Eve's card) replaces nothing of Ada's; a second send on Ada's card replaces the first.
  v := pg_temp.as_('tao', format('select public.setup_request_create(%L::uuid, %L::uuid, null, null, array[''email''], null, %L::uuid)::text',
      pg_temp.id('ada'), '48470032-0000-4000-a000-000000000004', gen_random_uuid()))::jsonb;
  perform pg_temp.service(format('select public.setup_request_sent(%L::uuid, ''whatsapp_manual'')::text', v->'request'->>'id'));
  perform pg_temp.lk('REPLACE', 'the older request''s link answers "revoked"', pg_temp.svc('crm_upload_get', pg_temp.h(pg_temp.get('code2'))), 'ERR:P0001:revoked:%');
  perform pg_temp.chk('REPLACE', 'the strip shows the new one', pg_temp.as_('tao', format('select (public.setup_strip(%L::uuid))->''request''->>''pack''', pg_temp.id('ada'))), 'Event organiser');
  perform pg_temp.chk('REPLACE', 'sent by hand in WhatsApp is logged', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body like '%opened in WhatsApp to send by hand.'), '1');
end
$t$;

-- ───────────────────────────── REMINDERS ─────────────────────────────
do $t$
declare v jsonb; v_req uuid; k uuid := gen_random_uuid();
begin
  v := pg_temp.as_('tao', format('select public.setup_request_create(%L::uuid, %L::uuid, null, null, array[''email''], ''tao.m334847@test.local'', %L::uuid)::text',
      pg_temp.id('evt'), '48470032-0000-4000-a000-000000000004', k))::jsonb;
  v_req := (v->'request'->>'id')::uuid;
  perform pg_temp.service(format('select public.setup_request_sent(%L::uuid, ''email'')::text', v_req));
  update public.crm_upload_tokens set sent_at = now() - interval '2 days' where id = v_req;
  v := pg_temp.service('select public.setup_sweep_claim(now())::text')::jsonb;
  perform pg_temp.chk('REMIND', 'nothing on day 2', (select count(*)::text from jsonb_array_elements(v->'reminders') r where (r->>'request_id')::uuid = v_req), '0');
  update public.crm_upload_tokens set sent_at = now() - interval '3 days 1 hour' where id = v_req;
  v := pg_temp.service('select public.setup_sweep_claim(now())::text')::jsonb;
  perform pg_temp.chk('REMIND', 'reminder 1 on day 3 (not opened)', (select (r->>'n') || ':' || (r->>'to_email') || ':' || (r->'reminder'->>'subject') from jsonb_array_elements(v->'reminders') r where (r->>'request_id')::uuid = v_req),
       '1:eve@example.test:Your setup page for {business}');
  v := pg_temp.service('select public.setup_sweep_claim(now())::text')::jsonb;
  perform pg_temp.chk('REMIND', 'never twice', (select count(*)::text from jsonb_array_elements(v->'reminders') r where (r->>'request_id')::uuid = v_req), '0');
  perform pg_temp.service(format('select public.setup_reminder_done(%L::uuid, 1, array[''email''])::text', v_req));
  perform pg_temp.chk('REMIND', 'History says reminder 1 went', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('evt') and body = 'Setup reminder 1 sent: by email.'), '1');
  update public.crm_upload_tokens set sent_at = now() - interval '7 days 1 hour' where id = v_req;
  v := pg_temp.service('select public.setup_sweep_claim(now())::text')::jsonb;
  perform pg_temp.chk('REMIND', 'reminder 2 on day 7', (select r->>'n' from jsonb_array_elements(v->'reminders') r where (r->>'request_id')::uuid = v_req), '2');
  update public.crm_upload_tokens set sent_at = now() - interval '10 days 1 hour' where id = v_req;
  v := pg_temp.service('select public.setup_sweep_claim(now())::text')::jsonb;
  perform pg_temp.chk('REMIND', 'the call task on day 10', (select title || '|' || (meta->>'verb') from public.crm_alerts where dedupe_key = 'setup_call:' || v_req), 'Call Eve about setup|call');
  -- A reply stops reminders (a fresh request on another card).
  v := pg_temp.as_('tao', format('select public.setup_request_create(%L::uuid, %L::uuid, null, null, array[''email''], null, %L::uuid)::text',
      pg_temp.id('mia'), '48470032-0000-4000-a000-000000000004', gen_random_uuid()))::jsonb;
  v_req := (v->'request'->>'id')::uuid;
  perform pg_temp.service(format('select public.setup_request_sent(%L::uuid, ''email'')::text', v_req));
  update public.crm_upload_tokens set sent_at = now() - interval '4 days' where id = v_req;
  insert into public.crm_activity (record_id, kind, via, direction, channel, body, pipeline, occurred_at)
  values (pg_temp.id('mia'), 'touch', 'system', 'inbound', 'email', 'They replied', 'hosts', now() - interval '1 day');
  v := pg_temp.service('select public.setup_sweep_claim(now())::text')::jsonb;
  perform pg_temp.chk('REMIND', 'a reply stops the reminders', (select count(*)::text from jsonb_array_elements(v->'reminders') r where (r->>'request_id')::uuid = v_req), '0');
  -- Three days before the link expires: an owner task.
  update public.crm_upload_tokens set expires_at = now() + interval '2 days' where id = v_req;
  perform pg_temp.service('select public.setup_sweep_claim(now())::text');
  perform pg_temp.chk('REMIND', 'expiry task 3 days before', (select count(*)::text from public.crm_alerts where dedupe_key like 'setup_expiry:' || v_req || ':%'), '1');
end
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 100 then raise exception 'ISSUE-4847 M32/M33 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 M32/M33 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 M32/M33 PASS: % checks', v_n;
end;
$t$;

rollback;
