-- Issue #4847 M30 + M31 (the host library, the tabbed Contacts read, Brand group chat files kept in Supabase) --
-- implementor suite for 20290115094847_issue_4847_m30_host_library.sql and
-- 20290115104847_issue_4847_m31_brand_group_library.sql on the fully replayed PG17 schema. Everything is rolled back.
-- Fixtures use the demo brands (Harmattan, Lantern) and example.test addresses only.
--
-- MINGLA-INVARIANT: I-HOST-LIBRARY-STAFF-ONLY | issue #4847 | host_files has RLS on and no grants; every read and write is a definer RPC gated by crm_ctx() or service_role; host-library objects are readable only for a live row, by staff.
-- MINGLA-INVARIANT: I-HOST-LIBRARY-NEVER-REFUSES-FOR-STORAGE | issue #4847 | host_file_prepare refuses only a wrong type or an over-size file; storage use only warns.
-- MINGLA-INVARIANT: I-HOST-CONTACTS-TEAM-NO-ADDRESSES | issue #4847 | crm_host_contacts team rows carry a name and a role, never an email or a phone.
-- MINGLA-INVARIANT: I-BRAND-GROUP-FILES-API-STABLE | issue #4847 | the library claim/complete keep the chat message, audit and pushes of issue_3720_complete_brand_group_file; authorize only adds fields.
--
--   GRANTS    no client reads host_files or host_library_usage; the helpers are the server's; the screens refuse anon
--             and a signed-in person without the crm area.
--   PREPARE   path r/<record>/<file>/source (+ thumb.jpg); wrong type, empty and over-size refused in words; storage over
--             the 40 GB alert and a host over 1 GB only warn; the same request key gives the same row.
--   STORAGE   host_library_can_upload: the preparer's own fresh path, or a thumb path; never someone else's; can_read
--             only for a live row (archived -> no).
--   FINISH    refuses before the bytes are in and on a size mismatch; then uploaded, one History line, usage counted.
--   EDIT      rename, move (a chat file cannot move), archive needs a 3-300 character reason, restore within 30 days
--             and not after, a link into Documents.
--   ADOPT     an ops_work_files row on a host card becomes a library row where it lies (setup "Logo: x" -> Brand
--             assets › Logo, named x); ops_file_can_read keeps serving it while the library row is live.
--   CARD      a deleted card's files are archived ("Card deleted") and come back with the card; a merged card's
--             files move to the card it was merged into.
--   LIST      Work › Library finds a card by person, brand and file name; filters files and setup; counts and totals.
--   CONTACTS  team across every brand on the card (two linked brands, a team brand), the host excluded, removed and
--             unaccepted members excluded, another host card on the brand, a member who has a card carries it; no
--             email or digits in any team row.
--   PURGE     claim returns only files past 30 days, never one a live copy points at; done marks them purged.
--   ALERT     host_library_storage_due is due once over the alert line, not after mark_alerted, re-armed below it.
--   ANSWERS   crm_upload_answer keeps the value on the link; the library lists it.
--   CHAT      the Drive-free claim names b/<brand>/<file>/source; complete makes the library row (group brand_group,
--             shared with the cards on the brand), the chat message and provider 'supabase'; authorize returns bucket
--             and path; Save to Brand assets makes a pointer (no second upload); host_library_chat_files reads it.
--
-- FAILS-ON-REVERT: without M30 public.host_files does not exist (PREPARE fails at the first check).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48470000-0000-4000-c300-000000000001', 'seth.m304847@test.local'),
  ('tao',  '48470000-0000-4000-c300-000000000002', 'tao.m304847@test.local'),
  ('nobody', '48470000-0000-4000-c300-000000000003', 'nobody.m304847@test.local'),
  ('ada',  '48470000-0000-4000-c300-000000000004', 'ada@lanternroom.example.test'),
  ('tunde', '48470000-0000-4000-c300-000000000005', 'tunde@lanternroom.example.test'),
  ('mia',  '48470000-0000-4000-c300-000000000006', 'mia@harmattan.example.test'),
  ('gone', '48470000-0000-4000-c300-000000000007', 'gone@harmattan.example.test'),
  ('later', '48470000-0000-4000-c300-000000000008', 'later@harmattan.example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.m304847@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('tao.m304847@test.local', 'growth', 'active', now());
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
  values (v_id, 'hosts', p_name, p_stage, 'seth.m304847@test.local', 'seth.m304847@test.local');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'tao.m304847@test.local', 'seth.m304847@test.local');
  if p_email is not null then
    insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    values (v_id, 'email', p_email, public.crm_ident_key('email', p_email), 'seth.m304847@test.local');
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
  values (v_id, '48470000-0000-4000-c300-000000000004', p_name, 'm30-' || p_k || '-' || left(md5(v_id::text), 6), 'Lagos');
  set local session_replication_role = origin;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.link(p_card text, p_brand text) returns void
language sql as $fn$
  insert into public.crm_record_links (record_id, kind, brand_id, is_main, linked_by)
  values (pg_temp.id(p_card), 'brand', pg_temp.id(p_brand),
          not exists (select 1 from public.crm_record_links l where l.record_id = pg_temp.id(p_card) and l.kind = 'brand' and l.removed_at is null and l.is_main),
          'seth.m304847@test.local')
$fn$;
-- A storage object (as the storage API would record it).
create function pg_temp.obj(p_bucket text, p_name text, p_size bigint) returns void
language sql as $fn$
  insert into storage.objects (bucket_id, name, metadata) values (p_bucket, p_name, jsonb_build_object('size', p_size, 'mimetype', 'image/png'))
$fn$;
create function pg_temp.prep(p_who text, p_card text, p_group text, p_sub text, p_name text, p_mime text, p_size bigint, p_thumb boolean default false, p_key text default null) returns text
language sql as $fn$
  select pg_temp.as_(p_who, format('select public.host_file_prepare(%L::uuid, %L, %L, %L, %L, %s, %L, %L)::text',
    pg_temp.id(p_card), p_group, p_sub, p_name, p_mime, p_size, p_thumb, p_key))
$fn$;
create function pg_temp.f(p_k text) returns public.host_files language sql as $fn$ select * from public.host_files where id = pg_temp.id(p_k) $fn$;

-- The setup: Ada runs Lantern Room and Harmattan Club; Tunde is on Lantern Room's team and has his own card; Mia is on
-- Harmattan Club; Gone was removed; Later never accepted; a second card (Zainab) is linked to Harmattan Club.
do $setup$
begin
  perform pg_temp.brand('lantern', 'M30 Lantern Room');
  perform pg_temp.brand('harmattan', 'M30 Harmattan Club');
  perform pg_temp.brand('teamonly', 'M30 Lantern Annex');
  perform pg_temp.host('ada', 'Ada Okafor', 'ada@lanternroom.example.test');
  perform pg_temp.host('tunde', 'Tunde Bello', 'tunde@lanternroom.example.test');
  perform pg_temp.host('zainab', 'Zainab Yusuf', 'zainab@harmattan.example.test');
  perform pg_temp.host('empty', 'Leo Martins');
  perform pg_temp.link('ada', 'lantern');
  perform pg_temp.link('ada', 'harmattan');
  perform pg_temp.link('zainab', 'harmattan');
  set local session_replication_role = replica;
  insert into public.brand_team_members (brand_id, user_id, role, accepted_at, removed_at) values
    (pg_temp.id('lantern'), '48470000-0000-4000-c300-000000000004', 'brand_owner', now(), null),
    (pg_temp.id('lantern'), '48470000-0000-4000-c300-000000000005', 'brand_admin', now(), null),
    (pg_temp.id('harmattan'), '48470000-0000-4000-c300-000000000006', 'event_manager', now(), null),
    (pg_temp.id('harmattan'), '48470000-0000-4000-c300-000000000007', 'scanner', now(), now()),
    (pg_temp.id('harmattan'), '48470000-0000-4000-c300-000000000008', 'scanner', null, null),
    (pg_temp.id('teamonly'), '48470000-0000-4000-c300-000000000004', 'brand_owner', now(), null);
  set local session_replication_role = origin;
end
$setup$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('GRANTS', 'no client reads host_files',
    (has_table_privilege('authenticated', 'public.host_files', 'select') or has_table_privilege('anon', 'public.host_files', 'select'))::text, 'false');
  perform pg_temp.chk('GRANTS', 'no client reads the usage counters',
    (has_table_privilege('authenticated', 'public.host_library_usage', 'select') or has_table_privilege('anon', 'public.host_library_usage', 'select'))::text, 'false');
  perform pg_temp.chk('GRANTS', 'RLS is on for host_files', (select relrowsecurity::text from pg_class where oid = 'public.host_files'::regclass), 'true');
  perform pg_temp.chk('GRANTS', 'the helpers and service functions answer no client',
    (select coalesce(string_agg(p.proname, ',' order by p.proname), 'none') from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname in ('host_library_brands', 'host_file_json', 'host_library_note', 'host_library_adopt', 'host_library_purge_claim',
                          'host_library_purge_done', 'host_library_reconcile', 'host_library_storage_due', 'host_library_storage_mark_alerted',
                          'host_library_setup_answers', 'issue_4847_claim_brand_group_file_library', 'issue_4847_complete_brand_group_file_library',
                          'issue_4847_brand_group_provider', 'issue_4847_brand_group_thumb_ready', 'host_library_meter', 'host_library_usage_add')
        and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))), 'none');
  perform pg_temp.chk('GRANTS', 'anon cannot call the screens',
    (select coalesce(string_agg(p.proname, ',' order by p.proname), 'none') from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and (p.proname like 'host\_file\_%' or p.proname in ('host_library_get', 'host_library_list', 'crm_host_contacts', 'host_library_chat_files'))
        and has_function_privilege('anon', p.oid, 'execute')), 'none');
  perform pg_temp.chk('GRANTS', 'every new definer function pins its search_path',
    (select coalesce(string_agg(p.proname, ','), 'none') from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef
        and (p.proname like 'host\_library\_%' or p.proname like 'host\_file\_%' or p.proname like 'issue\_4847\_%brand\_group%' or p.proname = 'crm_host_contacts')
        and not coalesce(array_to_string(p.proconfig, ',') like '%search_path%', false)), 'none');
  perform pg_temp.lk('GRANTS', 'a person without the crm area is refused',
    pg_temp.as_('nobody', format('select public.host_library_get(%L::uuid)::text', pg_temp.id('ada'))), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'anon is refused', pg_temp.anon(format('select public.host_library_get(%L::uuid)::text', pg_temp.id('ada'))), 'ERR:42501:%');
  -- (A bare test schema has no public / file_size_limit columns: the migration probes them, so does this check.)
  perform pg_temp.chk('GRANTS', 'the bucket exists and is not public, 100 MB a file where the column exists',
    (select coalesce(to_jsonb(b)->>'public', 'false') || ',' || coalesce(to_jsonb(b)->>'file_size_limit', '104857600')
       from storage.buckets b where b.id = 'host-library'), 'false,104857600');
end
$t$;

-- ───────────────────────────── PREPARE ─────────────────────────────
do $t$
declare v jsonb; v2 jsonb;
begin
  v := pg_temp.prep('tao', 'ada', 'brand_assets', 'photos', 'hall-evening.jpg', 'image/jpeg', 2400000, true, 'm30_key_0000001')::jsonb;
  perform pg_temp.keep('hall', (v->'file'->>'id')::uuid);
  perform pg_temp.chk('PREPARE', 'the path is r/<record>/<file>/source', v->>'path', 'r/' || pg_temp.id('ada') || '/' || pg_temp.id('hall') || '/source');
  perform pg_temp.chk('PREPARE', 'a thumbnail path beside it', v->>'thumb_path', 'r/' || pg_temp.id('ada') || '/' || pg_temp.id('hall') || '/thumb.jpg');
  perform pg_temp.chk('PREPARE', 'the group and label', (v->'file'->>'group') || '/' || (v->'file'->>'sub_label'), 'brand_assets/photos');
  perform pg_temp.chk('PREPARE', 'pictures are 15 MB', v->>'max_bytes', '15728640');
  v2 := pg_temp.prep('tao', 'ada', 'brand_assets', 'photos', 'hall-evening.jpg', 'image/jpeg', 2400000, true, 'm30_key_0000001')::jsonb;
  perform pg_temp.chk('PREPARE', 'the same request key gives the same row', v2->'file'->>'id', pg_temp.id('hall')::text);
  perform pg_temp.lk('PREPARE', 'a zip is refused in words', pg_temp.prep('tao', 'ada', 'documents', null, 'x.zip', 'application/zip', 10), '%isn''t a type the library takes%');
  perform pg_temp.lk('PREPARE', 'a 16 MB picture is refused', pg_temp.prep('tao', 'ada', 'documents', null, 'big.jpg', 'image/jpeg', 16777216), '%over the 15 MB a picture can be%');
  perform pg_temp.lk('PREPARE', 'a 101 MB video is refused', pg_temp.prep('tao', 'ada', 'documents', null, 'v.mov', 'video/quicktime', 105906176), '%over the 100 MB a video can be%');
  perform pg_temp.lk('PREPARE', 'an empty file is refused', pg_temp.prep('tao', 'ada', 'documents', null, 'e.pdf', 'application/pdf', 0), '%is empty%');
  perform pg_temp.lk('PREPARE', 'a chat group is not an upload target', pg_temp.prep('tao', 'ada', 'brand_group', null, 'a.pdf', 'application/pdf', 10), '%invalid_group%');
  -- Storage only warns (Seth, 12 Dec): an alert line of 1 byte and a host line of 1 byte still upload.
  update public.ops_settings set value = value || '{"library_alert_bytes": 1, "host_warn_bytes": 1}'::jsonb where key = 'storage';
  insert into public.host_library_usage (scope, bytes, files) values ('library', 999999999999, 1)
    on conflict (scope) do update set bytes = 999999999999;
  v := pg_temp.prep('tao', 'ada', 'documents', null, 'rate-card.pdf', 'application/pdf', 48000)::jsonb;
  perform pg_temp.keep('rate', (v->'file'->>'id')::uuid);
  perform pg_temp.chk('PREPARE', 'over every storage line it still prepares, with two warnings', jsonb_array_length(v->'warnings')::text, '2');
  perform pg_temp.lk('PREPARE', 'the warning says it still uploads', v->'warnings'->>1, '%still uploads%');
  update public.ops_settings set value = value || '{"library_alert_bytes": 42949672960, "host_warn_bytes": 1073741824}'::jsonb where key = 'storage';
  perform public.host_library_reconcile();
end
$t$;

-- ───────────────────────────── STORAGE ─────────────────────────────
do $t$
declare v_path text := (pg_temp.f('hall')).storage_path; v_thumb text := (pg_temp.f('hall')).thumb_path;
begin
  perform pg_temp.chk('STORAGE', 'the preparer may put the file at its path', pg_temp.as_('tao', format('select public.host_library_can_upload(%L)::text', v_path)), 'true');
  perform pg_temp.chk('STORAGE', 'staff may put its thumbnail', pg_temp.as_('seth', format('select public.host_library_can_upload(%L)::text', v_thumb)), 'true');
  perform pg_temp.chk('STORAGE', 'another person may not put the file', pg_temp.as_('seth', format('select public.host_library_can_upload(%L)::text', v_path)), 'false');
  perform pg_temp.chk('STORAGE', 'a host-team account may not put anything', pg_temp.as_('ada', format('select public.host_library_can_upload(%L)::text', v_thumb)), 'false');
  perform pg_temp.chk('STORAGE', 'a made-up path is refused', pg_temp.as_('tao', format('select public.host_library_can_upload(%L)::text', 'r/x/y/source')), 'false');
  perform pg_temp.chk('STORAGE', 'staff may read a live file', pg_temp.as_('seth', format('select public.host_library_can_read(%L)::text', v_path)), 'true');
  perform pg_temp.chk('STORAGE', 'a host-team account may not read it', pg_temp.as_('ada', format('select public.host_library_can_read(%L)::text', v_path)), 'false');
end
$t$;

-- ───────────────────────────── FINISH ─────────────────────────────
do $t$
declare v jsonb; f public.host_files := pg_temp.f('hall');
begin
  perform pg_temp.lk('FINISH', 'before the bytes are in it refuses', pg_temp.as_('tao', format('select public.host_file_finish(%L::uuid)::text', f.id)), '%didn''t finish uploading%');
  perform pg_temp.obj('host-library', f.storage_path, 100);
  perform pg_temp.lk('FINISH', 'a size mismatch refuses', pg_temp.as_('tao', format('select public.host_file_finish(%L::uuid)::text', f.id)), '%different size%');
  update storage.objects set metadata = jsonb_build_object('size', f.size_bytes, 'mimetype', 'image/jpeg') where bucket_id = 'host-library' and name = f.storage_path;
  perform pg_temp.obj('host-library', f.thumb_path, 40000);
  v := pg_temp.as_('tao', format('select public.host_file_finish(%L::uuid)::text', f.id))::jsonb;
  perform pg_temp.chk('FINISH', 'it is in', v->>'changed', 'true');
  perform pg_temp.chk('FINISH', 'its thumbnail is there', v->'file'->>'has_thumb', 'true');
  perform pg_temp.chk('FINISH', 'one History line', (select count(*)::text from public.crm_activity a where a.record_id = pg_temp.id('ada') and a.body like 'Added hall-evening.jpg to the library (Brand assets › Photos).'), '1');
  perform pg_temp.chk('FINISH', 'the card''s usage counts it', (select bytes::text from public.host_library_usage where scope = 'r:' || pg_temp.id('ada')), '2400000');
  perform pg_temp.chk('FINISH', 'the library counts it', (select (bytes >= 2400000)::text from public.host_library_usage where scope = 'library'), 'true');
  perform pg_temp.chk('FINISH', 'again changes nothing', (pg_temp.as_('tao', format('select public.host_file_finish(%L::uuid)::text', f.id))::jsonb)->>'changed', 'false');
  -- The rate card's bytes, for the list below.
  perform pg_temp.obj('host-library', (pg_temp.f('rate')).storage_path, 48000);
  perform pg_temp.as_('tao', format('select public.host_file_finish(%L::uuid)::text', pg_temp.id('rate')));
end
$t$;

-- ───────────────────────────── EDIT ─────────────────────────────
do $t$
declare v jsonb; v_id uuid := pg_temp.id('hall');
begin
  v := pg_temp.as_('seth', format('select public.host_file_rename(%L::uuid, %L)::text', v_id, 'hall-night.jpg'))::jsonb;
  perform pg_temp.chk('EDIT', 'rename', v->'file'->>'name', 'hall-night.jpg');
  perform pg_temp.lk('EDIT', 'an empty name is refused', pg_temp.as_('seth', format('select public.host_file_rename(%L::uuid, %L)::text', v_id, '  ')), '%1 to 200 characters%');
  v := pg_temp.as_('seth', format('select public.host_file_move(%L::uuid, %L, %L)::text', v_id, 'brand_assets', 'logo'))::jsonb;
  perform pg_temp.chk('EDIT', 'move to Brand assets › Logo', (v->'file'->>'group') || '/' || (v->'file'->>'sub_label'), 'brand_assets/logo');
  v := pg_temp.as_('seth', format('select public.host_file_move(%L::uuid, %L, %L)::text', v_id, 'documents', 'logo'))::jsonb;
  perform pg_temp.chk('EDIT', 'move to Documents drops the label', coalesce(v->'file'->>'sub_label', 'none'), 'none');
  perform pg_temp.lk('EDIT', 'a reason is needed to delete', pg_temp.as_('seth', format('select public.host_file_archive(%L::uuid, %L)::text', v_id, 'no')), '%Say why in 3 to 300 characters%');
  v := pg_temp.as_('seth', format('select public.host_file_archive(%L::uuid, %L)::text', v_id, 'Duplicate of the menu photo'))::jsonb;
  perform pg_temp.chk('EDIT', 'delete archives it with a 30-day restore', ((pg_temp.f('hall')).purge_after - (pg_temp.f('hall')).archived_at)::text, '30 days');
  perform pg_temp.chk('EDIT', 'a deleted file stops being readable at once', pg_temp.as_('seth', format('select public.host_library_can_read(%L)::text', (pg_temp.f('hall')).storage_path)), 'false');
  perform pg_temp.chk('EDIT', 'it leaves the library list and shows in Deleted',
    (select (jsonb_path_exists(x, '$.files[*] ? (@.id == $id)', jsonb_build_object('id', v_id)))::text || ',' ||
            (jsonb_path_exists(x, '$.deleted[*] ? (@.id == $id)', jsonb_build_object('id', v_id)))::text
       from (select pg_temp.as_('seth', format('select public.host_library_get(%L::uuid)::text', pg_temp.id('ada')))::jsonb x) q), 'false,true');
  perform pg_temp.chk('EDIT', 'restore within 30 days', (pg_temp.as_('seth', format('select public.host_file_restore(%L::uuid)::text', v_id))::jsonb)->>'changed', 'true');
  perform pg_temp.as_('seth', format('select public.host_file_archive(%L::uuid, %L)::text', v_id, 'Duplicate of the menu photo'));
  update public.host_files set archived_at = now() - interval '31 days', purge_after = now() - interval '1 day' where id = v_id;
  perform pg_temp.lk('EDIT', 'restore after 30 days is refused', pg_temp.as_('seth', format('select public.host_file_restore(%L::uuid)::text', v_id)), '%more than 30 days ago%');
  v := pg_temp.as_('seth', format('select public.host_file_add_link(%L::uuid, %L, %L, %L)::text', pg_temp.id('ada'), 'https://example.test/floor-plan', null, 'm30_link_000001'))::jsonb;
  perform pg_temp.chk('EDIT', 'a link goes to Documents named by its site', (v->'file'->>'group') || ' ' || (v->'file'->>'name'), 'documents example.test');
  perform pg_temp.lk('EDIT', 'a link must be https', pg_temp.as_('seth', format('select public.host_file_add_link(%L::uuid, %L)::text', pg_temp.id('ada'), 'http://x.test')), '%starts with https://%');
end
$t$;

-- ───────────────────────────── PURGE ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.service('select public.host_library_purge_claim(20)::text')::jsonb;
  perform pg_temp.chk('PURGE', 'only files past 30 days are claimed', (select string_agg(x->>'id', ',') from jsonb_array_elements(v) x), pg_temp.id('hall')::text);
  perform pg_temp.chk('PURGE', 'the source and its thumbnail are named', jsonb_array_length(v->0->'paths')::text, '2');
  perform pg_temp.lk('PURGE', 'staff cannot claim', pg_temp.as_('seth', 'select public.host_library_purge_claim(20)::text'), 'ERR:42501:%');
  perform pg_temp.chk('PURGE', 'done marks it purged', pg_temp.service(format('select public.host_library_purge_done(ARRAY[%L]::uuid[])::text', pg_temp.id('hall'))), '1');
  perform pg_temp.chk('PURGE', 'a purged file no longer counts', (select bytes::text from public.host_library_usage where scope = 'r:' || pg_temp.id('ada')), '48000');
end
$t$;

-- ───────────────────────────── ADOPT ─────────────────────────────
do $t$
declare v_id uuid := gen_random_uuid(); h public.host_files;
begin
  insert into public.ops_work_files (id, card_id, record_id, kind, name, mime, size_bytes, storage_path, added_by, added_via)
  values (v_id, null, pg_temp.id('ada'), 'image', 'Logo: lantern-logo.png', 'image/png', 180000,
          pg_temp.id('ada') || '/' || v_id || '/lantern-logo.png', 'host-upload@usemingla.com', 'system');
  select * into h from public.host_files where ops_file_id = v_id;
  perform pg_temp.chk('ADOPT', 'a setup-link logo becomes Brand assets › Logo, named without its prefix',
    h.grp || '/' || h.sub_label || '/' || h.name || '/' || h.source || '/' || h.bucket, 'brand_assets/logo/lantern-logo.png/setup_link/ops-work-files');
  perform pg_temp.chk('ADOPT', 'not shown before its bytes are in',
    (select (jsonb_path_exists(x, '$.files[*] ? (@.id == $id)', jsonb_build_object('id', h.id)))::text
       from (select pg_temp.as_('seth', format('select public.host_library_get(%L::uuid)::text', pg_temp.id('ada')))::jsonb x) q), 'false');
  perform pg_temp.obj('ops-work-files', h.storage_path, 180000);
  perform pg_temp.chk('ADOPT', 'shown once its bytes are in, from the setup link',
    (select x->>'added_by_name' from jsonb_array_elements((pg_temp.as_('seth', format('select public.host_library_get(%L::uuid)::text', pg_temp.id('ada')))::jsonb)->'files') x
      where x->>'id' = h.id::text), 'The host, by the setup link');
  update public.ops_work_files set archived_at = now(), archived_by = 'seth.m304847@test.local' where id = v_id;
  perform pg_temp.chk('ADOPT', 'its ops-work-files object stays readable while the library row is live',
    pg_temp.as_('seth', format('select public.ops_file_can_read(%L)::text', h.storage_path)), 'true');
end
$t$;

-- ───────────────────────────── LIST ─────────────────────────────
do $t$
declare v jsonb; r jsonb;
begin
  v := pg_temp.as_('tao', format('select public.host_library_list(%L, %L::jsonb)::text', 'ada okafor', '{}'))::jsonb;
  perform pg_temp.chk('LIST', 'search by the person', (select string_agg(x->>'name', ',') from jsonb_array_elements(v->'folders') x), 'Ada Okafor');
  v := pg_temp.as_('tao', format('select public.host_library_list(%L, %L::jsonb)::text', 'm30 harmattan', '{}'))::jsonb;
  perform pg_temp.chk('LIST', 'search by a brand finds both cards on it', (select string_agg(x->>'name', ',' order by x->>'name') from jsonb_array_elements(v->'folders') x), 'Ada Okafor,Zainab Yusuf');
  v := pg_temp.as_('tao', format('select public.host_library_list(%L, %L::jsonb)::text', 'rate-card', '{}'))::jsonb;
  perform pg_temp.chk('LIST', 'search by a file name', (select string_agg(x->>'name', ',') from jsonb_array_elements(v->'folders') x), 'Ada Okafor');
  v := pg_temp.as_('tao', format('select public.host_library_list(%L, %L::jsonb)::text', 'leo martins', '{"files":"no"}'))::jsonb;
  perform pg_temp.chk('LIST', 'the Empty filter', (select string_agg(x->>'name', ',') from jsonb_array_elements(v->'folders') x), 'Leo Martins');
  v := pg_temp.as_('tao', format('select public.host_library_list(%L, %L::jsonb)::text', 'ada okafor', '{"files":"no"}'))::jsonb;
  perform pg_temp.chk('LIST', 'a card with files is not Empty', (v->>'total'), '0');
  v := pg_temp.as_('tao', format('select public.host_library_list(%L, %L::jsonb)::text', 'ada okafor', '{}'))::jsonb;
  r := v->'folders'->0;
  perform pg_temp.chk('LIST', 'counts: a picture (adopted logo), a document and a link', (r->>'pictures') || '/' || (r->>'documents') || '/' || (r->>'chat'), '1/2/0');
  perform pg_temp.chk('LIST', 'setup not sent', r->'setup'->>'state', 'not_sent');
  perform pg_temp.chk('LIST', 'the usage meter comes with it', (v->'usage'->>'meter_bytes') || '/' || (v->'usage'->>'alert_bytes'), '64424509440/42949672960');
end
$t$;

-- ───────────────────────────── CONTACTS ─────────────────────────────
do $t$
declare v jsonb; v_team text;
begin
  v := pg_temp.as_('tao', format('select public.crm_host_contacts(%L::uuid)::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.chk('CONTACTS', 'the host''s role and every brand they are on', (v->'host'->>'role') || ' ' || (v->'host'->'brands')::text,
    'brand_owner ["M30 Harmattan Club", "M30 Lantern Annex", "M30 Lantern Room"]');
  v_team := (select string_agg((x->>'name') || ':' || coalesce(x->>'role', '-') || ':' || (x->>'source') || ':' || ((x->>'card_id') is not null)::text, ', ' order by x->>'name')
               from jsonb_array_elements(v->'team') x);
  perform pg_temp.chk('CONTACTS', 'team across both linked brands, the host excluded, removed and unaccepted left out, the other card on the brand',
    v_team, 'Mia Chen:event_manager:brand_team:false, Tunde Bello:brand_admin:brand_team:true, Zainab Yusuf:-:card:true');
  perform pg_temp.chk('CONTACTS', 'a member whose display name is an address shows their name', (select x->>'name' from jsonb_array_elements(v->'team') x where x->>'role' = 'brand_admin'), 'Tunde Bello');
  perform pg_temp.chk('CONTACTS', 'Tunde''s row carries his own card', (select x->>'card_id' from jsonb_array_elements(v->'team') x where x->>'name' = 'Tunde Bello'), pg_temp.id('tunde')::text);
  perform pg_temp.chk('CONTACTS', 'no team row carries an email or a phone', ((v->'team')::text ~ '@|[0-9]{7,}' and (v->'team')::text !~ '"(card_id|brand_id|key)"')::text, 'false');
  perform pg_temp.chk('CONTACTS', 'no address anywhere in the team', (select bool_or(x::text like '%@%') from jsonb_array_elements(v->'team') x)::text, 'false');
  perform pg_temp.chk('CONTACTS', 'brand count', v->>'brand_count', '3');
  perform pg_temp.lk('CONTACTS', 'a person without the crm area is refused', pg_temp.as_('nobody', format('select public.crm_host_contacts(%L::uuid)::text', pg_temp.id('ada'))), 'ERR:42501:%');
  v := pg_temp.as_('tao', format('select public.crm_host_contacts(%L::uuid)::text', pg_temp.id('empty')))::jsonb;
  perform pg_temp.chk('CONTACTS', 'no brand: an empty team', jsonb_array_length(v->'team')::text, '0');
end
$t$;

-- ───────────────────────────── ALERT ─────────────────────────────
do $t$
begin
  update public.ops_settings set value = value || '{"library_alert_bytes": 1, "library_alerted_at": null}'::jsonb where key = 'storage';
  perform pg_temp.chk('ALERT', 'due once over the alert line', (pg_temp.service('select public.host_library_storage_due()::text')::jsonb)->>'due', 'true');
  perform pg_temp.service('select public.host_library_storage_mark_alerted(5)::text');
  perform pg_temp.chk('ALERT', 'not due again after the email', (pg_temp.service('select public.host_library_storage_due()::text')::jsonb)->>'due', 'false');
  update public.ops_settings set value = value || '{"library_alert_bytes": 999999999999999}'::jsonb where key = 'storage';
  perform pg_temp.chk('ALERT', 'below the line it is re-armed', (pg_temp.service('select public.host_library_storage_due()::text')::jsonb)->>'due', 'false');
  perform pg_temp.chk('ALERT', 're-armed means alerted_at is cleared', coalesce((select value->>'library_alerted_at' from public.ops_settings where key = 'storage'), 'null'), 'null');
  perform pg_temp.lk('ALERT', 'staff cannot read it', pg_temp.as_('seth', 'select public.host_library_storage_due()::text'), 'ERR:42501:%');
  update public.ops_settings set value = value || '{"library_alert_bytes": 42949672960}'::jsonb where key = 'storage';
end
$t$;

-- ───────────────────────────── ANSWERS ─────────────────────────────
do $t$
declare v_tok text := 'm30-setup-token-' || md5(random()::text); v jsonb;
begin
  insert into public.crm_upload_tokens (token_sha256, record_id, expires_at, items, created_by)
  values (encode(extensions.digest(v_tok, 'sha256'), 'hex'), pg_temp.id('ada'), now() + interval '30 days',
          (select jsonb_agg(i || jsonb_build_object('done', false)) from jsonb_array_elements(public.crm_4847_upload_items()) i), 'seth.m304847@test.local');
  perform pg_temp.service(format('select public.crm_upload_answer(%L, %L, %L)::text', encode(extensions.digest(v_tok, 'sha256'), 'hex'), 'first_paid_date', '2026-12-19'));
  v := pg_temp.as_('seth', format('select public.host_library_get(%L::uuid)::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.chk('ANSWERS', 'the answer is kept and listed', (select (x->>'label') || ': ' || (x->>'value') from jsonb_array_elements(v->'setup_answers') x), 'First paid date: 2026-12-19');
end
$t$;

-- ───────────────────────────── CARD ─────────────────────────────
do $t$
declare v_keep uuid; v_n integer;
begin
  update public.crm_records set deleted_at = now(), deleted_by = 'seth.m304847@test.local' where id = pg_temp.id('ada');
  perform pg_temp.chk('CARD', 'a deleted card''s files are archived as Card deleted',
    (select count(*)::text from public.host_files where record_id = pg_temp.id('ada') and archived_at is null), '0');
  update public.crm_records set deleted_at = null, deleted_by = null where id = pg_temp.id('ada');
  perform pg_temp.chk('CARD', 'they come back with the card',
    (select (count(*) > 0)::text from public.host_files where record_id = pg_temp.id('ada') and archived_at is null), 'true');
  select count(*) into v_n from public.host_files where record_id = pg_temp.id('ada') and archived_at is null;
  begin
    update public.crm_records set merged_into_id = pg_temp.id('tunde'), archived_at = now(), archived_by = 'seth.m304847@test.local',
           archived_reason = 'Merged into Tunde Bello' where id = pg_temp.id('ada');
    perform pg_temp.chk('CARD', 'a merged card''s files move to the card it was merged into',
      (select count(*)::text from public.host_files where record_id = pg_temp.id('tunde') and archived_at is null), v_n::text);
    update public.host_files set record_id = pg_temp.id('ada') where record_id = pg_temp.id('tunde');
    update public.crm_records set merged_into_id = null, archived_at = null, archived_by = null, archived_reason = null where id = pg_temp.id('ada');
  exception when others then
    perform pg_temp.chk('CARD', 'a merged card''s files move (merge column writable)', sqlerrm, 'ok');
  end;
end
$t$;

-- ───────────────────────────── CHAT ─────────────────────────────
do $t$
declare v_conv uuid; v_file uuid := gen_random_uuid(); v_user uuid := '48470000-0000-4000-c300-000000000005'; v jsonb; v_path text; v_hf uuid; v_copy jsonb;
begin
  set local session_replication_role = replica;
  v_conv := public.issue_3720_ensure_official_brand_group(pg_temp.id('lantern'));
  set local session_replication_role = origin;
  insert into public.brand_group_files (id, conversation_id, brand_id, uploader_user_id, actor_mode, original_filename, declared_mime, declared_size_bytes, storage_path)
  values (v_file, v_conv, pg_temp.id('lantern'), v_user, 'brand', 'teaser.mov', 'video/quicktime', 4000000, v_conv || '/' || v_file || '/source');
  perform pg_temp.chk('CHAT', 'the provider is supabase', pg_temp.service('select public.issue_4847_brand_group_provider()'), 'supabase');
  perform pg_temp.lk('CHAT', 'the claim waits for the staging bytes',
    pg_temp.service(format('select public.issue_4847_claim_brand_group_file_library(%L::uuid, %L::uuid)::text', v_file, v_user)), '%upload_incomplete%');
  perform pg_temp.obj('brand-group-file-staging', v_conv || '/' || v_file || '/source', 4000000);
  perform pg_temp.lk('CHAT', 'someone else cannot claim it',
    pg_temp.service(format('select public.issue_4847_claim_brand_group_file_library(%L::uuid, %L::uuid)::text', v_file, '48470000-0000-4000-c300-000000000006')), '%file_unavailable%');
  v := pg_temp.service(format('select public.issue_4847_claim_brand_group_file_library(%L::uuid, %L::uuid)::text', v_file, v_user))::jsonb;
  v_hf := (v->>'host_file_id')::uuid;
  v_path := v->>'library_path';
  perform pg_temp.chk('CHAT', 'the claim names b/<brand>/<file>/source with no Drive folder', v_path, 'b/' || pg_temp.id('lantern') || '/' || v_hf || '/source');
  perform pg_temp.lk('CHAT', 'complete refuses before the library bytes are in',
    pg_temp.service(format('select public.issue_4847_complete_brand_group_file_library(%L::uuid, %L, %s)::text', v_file, 'video/quicktime', 4000000)), '%provider_verification_failed%');
  perform pg_temp.obj('host-library', v_path, 4000000);
  v := pg_temp.service(format('select public.issue_4847_complete_brand_group_file_library(%L::uuid, %L, %s, 1280, 720, 24000)::text', v_file, 'video/quicktime', 4000000))::jsonb;
  perform pg_temp.chk('CHAT', 'complete posts the chat message', (select (count(*) = 1)::text from public.messages m where m.id = (v->>'message_id')::uuid and m.message_type = 'video'), 'true');
  perform pg_temp.chk('CHAT', 'the file is ready on provider supabase', (select state || '/' || provider || '/' || provider_file_id from public.brand_group_files where id = v_file), 'ready/supabase/sb:' || v_hf);
  perform pg_temp.chk('CHAT', 'the library row: Brand group, brand-scoped, video, uploaded',
    (select grp || '/' || coalesce(record_id::text, 'brand') || '/' || kind || '/' || (uploaded_at is not null)::text from public.host_files where id = v_hf), 'brand_group/brand/video/true');
  perform pg_temp.chk('CHAT', 'its thumbnail is pending (a video with none stored)', (select thumb_state from public.brand_group_files where id = v_file), 'pending');
  v := pg_temp.service(format('select public.issue_3720_authorize_brand_group_file(%L::uuid, %L::uuid)::text', v_file, v_user))::jsonb;
  perform pg_temp.chk('CHAT', 'authorize adds provider, bucket and path', (v->>'provider') || ' ' || (v->>'bucket') || ' ' || (v->>'path'), 'supabase host-library ' || v_path);
  perform pg_temp.chk('CHAT', 'authorize keeps the old fields', (v ? 'provider_file_id' and v ? 'mime_type' and v ? 'size_bytes')::text, 'true');
  perform pg_temp.chk('CHAT', 'it shows on Ada''s card (Lantern Room is linked), shared',
    (select (x->>'shared') from jsonb_array_elements((pg_temp.as_('seth', format('select public.host_library_get(%L::uuid)::text', pg_temp.id('ada')))::jsonb)->'files') x where x->>'id' = v_hf::text), 'true');
  perform pg_temp.lk('CHAT', 'a chat file cannot be moved', pg_temp.as_('seth', format('select public.host_file_move(%L::uuid, %L)::text', v_hf, 'documents')), '%stays with its chat%');
  v_copy := pg_temp.as_('seth', format('select public.host_file_save_to_assets(%L::uuid, %L)::text', v_hf, 'photos'))::jsonb;
  perform pg_temp.chk('CHAT', 'Save to Brand assets makes a pointer, no second upload',
    (select grp || '/' || sub_label || '/' || (copy_of = v_hf)::text || '/' || (storage_path is null)::text from public.host_files where id = (v_copy->'file'->>'id')::uuid), 'brand_assets/photos/true/true');
  perform pg_temp.chk('CHAT', 'saving again changes nothing', (pg_temp.as_('seth', format('select public.host_file_save_to_assets(%L::uuid, %L)::text', v_hf, 'photos'))::jsonb)->>'changed', 'false');
  v := pg_temp.as_('seth', format('select public.host_library_chat_files(%L::uuid)::text', v_conv))::jsonb;
  perform pg_temp.chk('CHAT', 'the thread read: in the library, saved to Photos', (select (x->>'in_library') || '/' || (x->'saved'->0->>'sub_label') from jsonb_array_elements(v->'files') x where x->>'file_id' = v_file::text), 'true/photos');
  perform pg_temp.chk('CHAT', 'the cards on the brand', (select string_agg(x->>'name', ',') from jsonb_array_elements(v->'cards') x), 'Ada Okafor');
  -- The original deleted while the copy lives: the purge never claims it.
  perform pg_temp.as_('seth', format('select public.host_file_archive(%L::uuid, %L)::text', v_hf, 'Test of the purge'));
  update public.host_files set purge_after = now() - interval '1 day', archived_at = now() - interval '31 days' where id = v_hf;
  perform pg_temp.chk('PURGE', 'a file a live copy points at is never claimed',
    (select coalesce(string_agg(x->>'id', ','), 'none') from jsonb_array_elements(pg_temp.service('select public.host_library_purge_claim(20)::text')::jsonb) x where x->>'id' = v_hf::text), 'none');
  perform pg_temp.chk('CHAT', 'the live copy is still readable', pg_temp.as_('seth', format('select public.host_library_can_read(%L)::text', v_path)), 'true');
  perform pg_temp.lk('CHAT', 'a host-team account cannot read the staff thread', pg_temp.as_('ada', format('select public.host_library_chat_files(%L::uuid)::text', v_conv)), 'ERR:42501:%');
end
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 80 then raise exception 'ISSUE-4847 M30 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 M30 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 M30 PASS: % checks', v_n;
end;
$t$;

rollback;
