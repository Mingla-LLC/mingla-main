-- Issue #4847 M34-M37 (upload links, share links, "Used on", Drive import) -- implementor suite for
-- 20290115134847_issue_4847_m34_upload_links.sql, 20290115144847_issue_4847_m35_file_share_links.sql,
-- 20290115154847_issue_4847_m36_file_used_on.sql and 20290115164847_issue_4847_m37_drive_import.sql on the fully
-- replayed PG17 schema. Everything is rolled back. Fixtures use demo names and example.test addresses only.
--
-- MINGLA-INVARIANT: I-UPLOAD-LINK-SHOWS-NOTHING | issue #4847 | the upload page sees only the business, the asker, the note, limits, expiry.
-- MINGLA-INVARIANT: I-UPLOAD-LINK-STAFF-PICK-GROUP | issue #4847 | an upload link needs a group staff picked; no default.
-- MINGLA-INVARIANT: I-UPLOAD-LINK-FIVE-OPEN | issue #4847 | at most 5 open upload links per host card.
-- MINGLA-INVARIANT: I-SHARE-LINK-ONLY-ITS-FILES | issue #4847 | a share link reads only its own live files until it ends or stops.
-- MINGLA-INVARIANT: I-USED-ON-ONLY-CURRENT-USES | issue #4847 | "Used on" lists a brand or offering only while it still shows the file.
-- MINGLA-INVARIANT: I-DRIVE-IMPORT-NEEDS-A-PERSON | issue #4847 | nothing is copied from Drive before a person matched the folder; contracts never.
--
--   GRANTS   MAKE   PAGE   SENT   CLOSED   SHARE   USED   IMPORT
--
-- FAILS-ON-REVERT: without M34 public.host_upload_link_create does not exist (the first MAKE check fails).
--
-- Run from the repository root as supabase_admin.

begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48470000-0000-4000-c340-000000000001', 'seth.m344847@test.local'),
  ('tao',  '48470000-0000-4000-c340-000000000002', 'tao.m344847@test.local'),
  ('nobody', '48470000-0000-4000-c340-000000000003', 'nobody.m344847@test.local'),
  ('ada',  '48470000-0000-4000-c340-000000000004', 'ada@lanternroom.example.test'),
  ('tunde', '48470000-0000-4000-c340-000000000005', 'tunde@lanternroom.example.test'),
  ('mia',  '48470000-0000-4000-c340-000000000006', 'mia@harmattan.example.test'),
  ('gone', '48470000-0000-4000-c340-000000000007', 'gone@harmattan.example.test'),
  ('later', '48470000-0000-4000-c340-000000000008', 'later@harmattan.example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.m344847@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('tao.m344847@test.local', 'growth', 'active', now());
-- Team members' profile names (one display name is an address: it must never be shown).
set local session_replication_role = replica;
insert into public.profiles (id, display_name, first_name, last_name) values
  ('48470000-0000-4000-c340-000000000004', 'Ada Okafor', null, null),
  ('48470000-0000-4000-c340-000000000005', 'tunde@lanternroom.example.test', 'Tunde', 'Bello'),
  ('48470000-0000-4000-c340-000000000006', 'Mia Chen', null, null),
  ('48470000-0000-4000-c340-000000000007', 'Gone Person', null, null),
  ('48470000-0000-4000-c340-000000000008', 'Later Person', null, null)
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
  values (v_id, 'hosts', p_name, p_stage, 'seth.m344847@test.local', 'seth.m344847@test.local');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'tao.m344847@test.local', 'seth.m344847@test.local');
  if p_email is not null then
    insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    values (v_id, 'email', p_email, public.crm_ident_key('email', p_email), 'seth.m344847@test.local');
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
  values (v_id, '48470000-0000-4000-c340-000000000004', p_name, 'm34-' || p_k || '-' || left(md5(v_id::text), 6), 'Lagos');
  set local session_replication_role = origin;
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.link(p_card text, p_brand text) returns void
language sql as $fn$
  insert into public.crm_record_links (record_id, kind, brand_id, is_main, linked_by)
  values (pg_temp.id(p_card), 'brand', pg_temp.id(p_brand),
          not exists (select 1 from public.crm_record_links l where l.record_id = pg_temp.id(p_card) and l.kind = 'brand' and l.removed_at is null and l.is_main),
          'seth.m344847@test.local')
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
language sql as $fn$ insert into public.crm_record_icps (record_id, pipeline, icp, is_main, added_by) values (pg_temp.id(p_card), 'hosts', p_icp, true, 'seth.m344847@test.local') $fn$;
create temp table tx_kv (k text primary key, v text) on commit drop;
create function pg_temp.put(p_k text, p_v text) returns text language sql as $fn$ insert into tx_kv values (p_k, p_v) on conflict (k) do update set v = excluded.v returning v $fn$;
create function pg_temp.get(p_k text) returns text language sql as $fn$ select v from tx_kv where k = p_k $fn$;

do $setup$
begin
  set local session_replication_role = replica;
  insert into public.creator_accounts (id) values ('48470000-0000-4000-c340-000000000004') on conflict (id) do nothing;
  set local session_replication_role = origin;
  perform pg_temp.brand('lantern', 'M34 Lantern Room');
  perform pg_temp.brand('harmattan', 'M34 Harmattan Club');
  perform pg_temp.host('ada', 'Ada Okafor', 'ada@lanternroom.example.test', 'setup');
  perform pg_temp.host('mia', 'Mia Chen', 'mia@harmattan.example.test', 'demo_held');
  perform pg_temp.host('leo', 'Leo Martins', 'leo@example.test');
  perform pg_temp.host('twin1', 'Sam One', 'twin1@example.test');
  perform pg_temp.host('twin2', 'Sam Two', 'twin2@example.test');
  update public.crm_records set business_name = 'Twin Bar' where id in (pg_temp.id('twin1'), pg_temp.id('twin2'));
  perform pg_temp.link('ada', 'lantern');
  perform pg_temp.link('mia', 'harmattan');
  update public.crm_record_owners set is_main = true where record_id in (select id from tx_ids);
  -- Seth watches Ada's card: followers are owners and watchers.
  insert into public.crm_record_watchers (record_id, watcher_email, added_by) values (pg_temp.id('ada'), 'seth.m344847@test.local', 'seth.m344847@test.local');
end
$setup$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
begin
  perform pg_temp.lk('GRANTS', 'anon cannot make an upload link', pg_temp.anon(format('select public.host_upload_link_create(%L::uuid, null, ''to_sort'')::text', pg_temp.id('ada'))), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'a person without the crm area is refused', pg_temp.as_('nobody', format('select public.host_upload_links(%L::uuid)::text', pg_temp.id('ada'))), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'the page RPC is the server''s', pg_temp.as_('tao', 'select public.host_upload_link_get(''x'')::text'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'the share page RPC is the server''s', pg_temp.as_('tao', 'select public.host_file_share_get(''x'')::text'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'the import dry run is the server''s', pg_temp.as_('tao', 'select public.host_library_import_run_start(''x'')::text'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'staff cannot read the links table', pg_temp.as_('tao', 'select count(*)::text from public.host_upload_links'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'staff cannot read the shares table', pg_temp.as_('tao', 'select count(*)::text from public.host_file_shares'), 'ERR:42501:%');
  perform pg_temp.lk('GRANTS', 'anon cannot read the import batch', pg_temp.anon('select public.host_library_import_batch()::text'), 'ERR:42501:%');
end
$t$;

-- ───────────────────────────── UPLOAD LINKS: make ─────────────────────────────
do $t$
declare v jsonb; v2 jsonb; i integer; v_code text;
begin
  perform pg_temp.lk('MAKE', 'no group: staff must pick', pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, ''Photos'', null)::text', pg_temp.id('ada'))), 'ERR:22023:pick_group:%');
  perform pg_temp.lk('MAKE', 'an empty group is refused', pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, ''Photos'', '''')::text', pg_temp.id('ada'))), 'ERR:22023:pick_group:%');
  perform pg_temp.lk('MAKE', 'Brand assets needs Logo, Photos or Menu', pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, ''Photos'', ''brand_assets'')::text', pg_temp.id('ada'))), 'ERR:22023:pick_group:%');
  perform pg_temp.lk('MAKE', 'Brand group is not a target', pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, ''Photos'', ''brand_group'')::text', pg_temp.id('ada'))), 'ERR:22023:pick_group:%');
  perform pg_temp.lk('MAKE', 'a note over 140 is refused', pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, %L, ''to_sort'')::text', pg_temp.id('ada'), repeat('x', 141))), 'ERR:22023:invalid_note:%');
  v := pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, ''Photos for your Valentine''''s night'', ''brand_assets:photos'')::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.lk('MAKE', 'the link is on host.usemingla.com/u/', v->>'url', 'https://host.usemingla.com/u/____________');
  v_code := substr(v->>'url', length('https://host.usemingla.com/u/') + 1);
  perform pg_temp.put('code1', v_code);
  perform pg_temp.put('link1', v->'link'->>'id');
  perform pg_temp.chk('MAKE', 'only the code''s sha256 is the key', (select count(*)::text from public.host_upload_links where code_sha256 = pg_temp.h(v_code)), '1');
  perform pg_temp.chk('MAKE', 'it lands where staff picked', (v->'link'->>'target_words'), 'Brand assets › Photos');
  perform pg_temp.chk('MAKE', 'it shows who made it', (v->'link'->>'created_by_name' is not null and v->'link'->>'state' = 'open')::text, 'true');
  perform pg_temp.chk('MAKE', 'it lasts 30 days', ((v->'link'->>'expires_at')::timestamptz between now() + interval '29 days 23 hours' and now() + interval '30 days 1 minute')::text, 'true');
  v2 := pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, ''photos for your valentine''''s night'', ''brand_assets:photos'')::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.chk('MAKE', 'the same note to the same group gives back the open link', (v2->>'existing') || ':' || ((v2->'link'->>'id') = (v->'link'->>'id'))::text, 'true:true');
  perform pg_temp.chk('MAKE', 'History says a link was made', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body like 'Made an upload link%Brand assets › Photos.'), '1');
  for i in 2..5 loop
    perform pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, %L, ''to_sort'')::text', pg_temp.id('ada'), 'Note ' || i));
  end loop;
  perform pg_temp.chk('MAKE', 'five open links', (select count(*)::text from public.host_upload_links where record_id = pg_temp.id('ada')), '5');
  perform pg_temp.lk('MAKE', 'a sixth is refused', pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, ''Six'', ''documents'')::text', pg_temp.id('ada'))), 'ERR:22023:too_many_links:%');
  v2 := pg_temp.as_('seth', format('select public.host_upload_link_stop(%L::uuid, ''Not needed'')::text', (select id from public.host_upload_links where record_id = pg_temp.id('ada') and note = 'Note 5')))::jsonb;
  perform pg_temp.chk('MAKE', 'a stopped link says who stopped it', (v2->>'state') || ':' || ((v2->>'stopped_by_name') is not null)::text || ':' || coalesce(v2->>'url', 'no url'), 'stopped:true:no url');
  perform pg_temp.lk('MAKE', 'after a stop the sixth is fine', pg_temp.as_('tao', format('select public.host_upload_link_create(%L::uuid, ''Six'', ''documents'')::text', pg_temp.id('ada'))), '{%');
  v2 := pg_temp.as_('tao', format('select public.host_upload_links(%L::uuid)::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.chk('MAKE', 'the list: 5 open, 1 closed', jsonb_array_length(v2->'open')::text || ':' || jsonb_array_length(v2->'closed')::text, '5:1');
  perform pg_temp.chk('MAKE', 'open links carry their url', (select bool_and(l->>'url' like 'https://host.usemingla.com/u/%')::text from jsonb_array_elements(v2->'open') l), 'true');
end
$t$;

-- ───────────────────────────── UPLOAD LINKS: the page ─────────────────────────────
do $t$
declare v jsonb; v_h text := pg_temp.h(pg_temp.get('code1')); v_batch uuid := '48470034-0000-4000-b000-000000000001'; v_f1 uuid; v_f2 uuid; v_path text;
begin
  perform pg_temp.lk('PAGE', 'an unknown code is not found', pg_temp.svc('host_upload_link_get', pg_temp.h('NOPENOPENOPE')), 'ERR:P0002:not_found:%');
  v := pg_temp.svc('host_upload_link_get', v_h)::jsonb;
  perform pg_temp.chk('PAGE', 'the page shows only business, asker, note, limits, expiry',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k), 'asker_first_name,business,expires_at,limits,note,version');
  perform pg_temp.chk('PAGE', 'the business name', v->>'business', 'M34 Lantern Room');
  perform pg_temp.chk('PAGE', 'the note', v->>'note', 'Photos for your Valentine''s night');
  perform pg_temp.chk('PAGE', 'opening is stamped', (select (first_opened_at is not null)::text from public.host_upload_links where id = pg_temp.get('link1')::uuid), 'true');
  perform pg_temp.lk('PAGE', 'a wrong type is refused', pg_temp.svc('host_upload_file_add', v_h, ', ''x.exe'', ''application/x-msdownload'', 10'), 'ERR:22023:invalid_file:%');
  perform pg_temp.lk('PAGE', 'a 16 MB picture is refused', pg_temp.svc('host_upload_file_add', v_h, ', ''big.jpg'', ''image/jpeg'', 16777216'), 'ERR:22023:file_too_big:%');
  perform pg_temp.lk('PAGE', 'an empty file is refused', pg_temp.svc('host_upload_file_add', v_h, ', ''e.jpg'', ''image/jpeg'', 0'), 'ERR:22023:invalid_file:%');
  v := pg_temp.svc('host_upload_file_add', v_h, format(', ''IMG_2201.jpg'', ''image/jpeg'', 2000, true, %L::uuid', v_batch))::jsonb;
  v_f1 := (v->>'file_id')::uuid; v_path := v->>'path';
  perform pg_temp.chk('PAGE', 'the file goes to the card''s library path', v_path, 'r/' || pg_temp.id('ada') || '/' || v_f1 || '/source');
  perform pg_temp.chk('PAGE', 'a thumbnail path beside it', v->>'thumb_path', 'r/' || pg_temp.id('ada') || '/' || v_f1 || '/thumb.jpg');
  perform pg_temp.chk('PAGE', 'it is in the link''s group, from the upload link', (select grp || '/' || sub_label || '/' || source from public.host_files where id = v_f1), 'brand_assets/photos/drop_link');
  perform pg_temp.lk('PAGE', 'done before the bytes are in is refused', pg_temp.svc('host_upload_file_done', v_h, format(', %L::uuid, %L::uuid', v_f1, v_batch)), 'ERR:22023:not_uploaded:%');
  perform pg_temp.obj('host-library', v_path, 2000);
  v := pg_temp.svc('host_upload_file_done', v_h, format(', %L::uuid, %L::uuid', v_f1, v_batch))::jsonb;
  perform pg_temp.chk('PAGE', 'done counts the file', v->>'files', '1');
  perform pg_temp.chk('PAGE', 'the missing thumbnail is dropped', (select coalesce(thumb_path, 'none') || ':' || (uploaded_at is not null)::text from public.host_files where id = v_f1), 'none:true');
  perform pg_temp.chk('PAGE', 'the batch raised one Next up item', (select count(*)::text from public.crm_alerts where dedupe_key = 'upload_link:' || pg_temp.get('link1') || ':' || v_batch), '1');
  v := pg_temp.svc('host_upload_file_add', v_h, format(', ''menu.pdf'', ''application/pdf'', 3000, false, %L::uuid', v_batch))::jsonb;
  v_f2 := (v->>'file_id')::uuid;
  perform pg_temp.obj('host-library', v->>'path', 3000);
  perform pg_temp.svc('host_upload_file_done', v_h, format(', %L::uuid, %L::uuid', v_f2, v_batch));
  perform pg_temp.chk('PAGE', 'the item counts both files', (select title from public.crm_alerts where dedupe_key = 'upload_link:' || pg_temp.get('link1') || ':' || v_batch),
    'Look at 2 new files from M34 Lantern Room (Photos for your Valentine''s night)');
  perform pg_temp.chk('PAGE', 'the link counts 2 files and 5000 bytes', (select files_count || ':' || bytes from public.host_upload_links where id = pg_temp.get('link1')::uuid), '2:5000');
  update public.host_upload_links set expires_at = now() + interval '2 days' where id = pg_temp.get('link1')::uuid;
  perform pg_temp.svc('host_upload_file_done', v_h, format(', %L::uuid, %L::uuid', v_f2, v_batch));
  perform pg_temp.chk('PAGE', 'done again is a no-op', (select files_count::text from public.host_upload_links where id = pg_temp.get('link1')::uuid), '2');
  -- Sent: one History line and one push to the followers (owner Tao, watcher Seth).
  v := pg_temp.svc('host_upload_batch_sent', v_h, format(', %L::uuid', v_batch))::jsonb;
  perform pg_temp.chk('SENT', 'the batch is 2 files, 2 followers told', (v->>'files') || ':' || (v->>'told'), '2:2');
  perform pg_temp.chk('SENT', 'History says what came', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body like '% sent 2 files through the upload link "Photos for your Valentine''s night". They are in Brand assets › Photos.'), '1');
  perform pg_temp.chk('SENT', 'a Host app push for each follower', (select count(*)::text from public.notification_outbox o where o.category_key = 'business.team_mention'
      and o.payload->>'source_id' = (select id::text from public.crm_alerts where dedupe_key = 'upload_link:' || pg_temp.get('link1') || ':' || v_batch)), '2');
  perform pg_temp.chk('SENT', 'and a Mentions row each', (select count(*)::text from public.team_mentions m where m.source_id = (select id from public.crm_alerts where dedupe_key = 'upload_link:' || pg_temp.get('link1') || ':' || v_batch)), '2');
  v := pg_temp.svc('host_upload_batch_sent', v_h, format(', %L::uuid', v_batch))::jsonb;
  perform pg_temp.chk('SENT', 'sent twice tells nobody twice', (select count(*)::text from public.team_mentions m where m.source_id = (select id from public.crm_alerts where dedupe_key = 'upload_link:' || pg_temp.get('link1') || ':' || v_batch)), '2');
  perform pg_temp.chk('SENT', 'an empty batch tells nobody', pg_temp.svc('host_upload_batch_sent', v_h, ', ''48470034-0000-4000-b000-0000000000ff''::uuid')::jsonb->>'told', '0');
  perform pg_temp.chk('SENT', 'an upload renewed the link to 30 days', (select (expires_at > now() + interval '29 days')::text from public.host_upload_links where id = pg_temp.get('link1')::uuid), 'false');
  perform pg_temp.chk('SENT', 'the file says which link it came by', (select public.host_file_json(f, f.record_id)->>'link_note' from public.host_files f where f.id = v_f1), 'Photos for your Valentine''s night');
  perform pg_temp.chk('SENT', 'and who added it', (select public.host_file_json(f, f.record_id)->>'added_by_name' from public.host_files f where f.id = v_f1), 'The host, by an upload link');
  perform pg_temp.put('drop_file', v_f1::text);
  -- Closed links.
  update public.host_upload_links set expires_at = now() - interval '1 minute' where id = pg_temp.get('link1')::uuid;
  perform pg_temp.lk('CLOSED', 'an expired link is closed', pg_temp.svc('host_upload_link_get', v_h), 'ERR:P0001:expired:%');
  perform pg_temp.lk('CLOSED', 'an expired link takes no file', pg_temp.svc('host_upload_file_add', v_h, ', ''a.jpg'', ''image/jpeg'', 10'), 'ERR:P0001:expired:%');
  update public.host_upload_links set expires_at = now() + interval '1 day' where id = pg_temp.get('link1')::uuid;
  perform pg_temp.as_('tao', format('select public.host_upload_link_stop(%L::uuid)::text', pg_temp.get('link1')));
  perform pg_temp.lk('CLOSED', 'a stopped link is closed at once', pg_temp.svc('host_upload_link_get', v_h), 'ERR:P0001:stopped:%');
  perform pg_temp.chk('CLOSED', 'files already sent stay', (select count(*)::text from public.host_files where upload_token_sha256 = v_h and archived_at is null and uploaded_at is not null), '2');
end
$t$;

-- ───────────────────────────── SHARE LINKS ─────────────────────────────
do $t$
declare v jsonb; v_f1 uuid; v_f2 uuid; v_other uuid; v_code text; v_h text; v_prep jsonb;
begin
  v_prep := pg_temp.as_('tao', format('select public.host_file_prepare(%L::uuid, ''brand_assets'', ''logo'', ''lantern-logo.png'', ''image/png'', 1234, true)::text', pg_temp.id('ada')))::jsonb;
  v_f1 := (v_prep->'file'->>'id')::uuid; perform pg_temp.obj('host-library', v_prep->>'path', 1234); perform pg_temp.obj('host-library', v_prep->>'thumb_path', 99);
  perform pg_temp.as_('tao', format('select public.host_file_finish(%L::uuid)::text', v_f1));
  v_prep := pg_temp.as_('tao', format('select public.host_file_prepare(%L::uuid, ''documents'', null, ''menu.pdf'', ''application/pdf'', 4321)::text', pg_temp.id('ada')))::jsonb;
  v_f2 := (v_prep->'file'->>'id')::uuid; perform pg_temp.obj('host-library', v_prep->>'path', 4321);
  perform pg_temp.as_('tao', format('select public.host_file_finish(%L::uuid)::text', v_f2));
  v_prep := pg_temp.as_('tao', format('select public.host_file_prepare(%L::uuid, ''documents'', null, ''mia.pdf'', ''application/pdf'', 555)::text', pg_temp.id('mia')))::jsonb;
  v_other := (v_prep->'file'->>'id')::uuid; perform pg_temp.obj('host-library', v_prep->>'path', 555);
  perform pg_temp.as_('tao', format('select public.host_file_finish(%L::uuid)::text', v_other));
  perform pg_temp.put('logo_file', v_f1::text);
  perform pg_temp.lk('SHARE', 'another card''s file cannot be shared from here', pg_temp.as_('tao', format('select public.host_file_share_create(%L::uuid, ARRAY[%L, %L]::uuid[], ''Files'', 7)::text', pg_temp.id('ada'), v_f1, v_other)), 'ERR:P0002:not_found:%');
  perform pg_temp.lk('SHARE', '0 days is refused', pg_temp.as_('tao', format('select public.host_file_share_create(%L::uuid, ARRAY[%L]::uuid[], ''Files'', 0)::text', pg_temp.id('ada'), v_f1)), 'ERR:22023:invalid_days:%');
  perform pg_temp.lk('SHARE', 'no title is refused', pg_temp.as_('tao', format('select public.host_file_share_create(%L::uuid, ARRAY[%L]::uuid[], ''  '', 7)::text', pg_temp.id('ada'), v_f1)), 'ERR:22023:invalid_label:%');
  perform pg_temp.lk('SHARE', 'nothing to share is refused', pg_temp.as_('tao', format('select public.host_file_share_create(%L::uuid, ARRAY[]::uuid[], ''Files'', 7)::text', pg_temp.id('ada'))), 'ERR:22023:nothing_to_share:%');
  v := pg_temp.as_('tao', format('select public.host_file_share_create(%L::uuid, ARRAY[%L, %L]::uuid[], ''Lantern Room logo and menu'', 7, ''brand_assets'')::text', pg_temp.id('ada'), v_f1, v_f2))::jsonb;
  perform pg_temp.lk('SHARE', 'the link is on files.usemingla.com/f/', v->>'url', 'https://files.usemingla.com/f/____________');
  v_code := substr(v->>'url', length('https://files.usemingla.com/f/') + 1); v_h := pg_temp.h(v_code);
  perform pg_temp.put('share1', v->'share'->>'id');
  perform pg_temp.chk('SHARE', 'only the sha256 is the key', (select count(*)::text from public.host_file_shares where code_sha256 = v_h), '1');
  -- A file added to the library later is not on the link.
  v_prep := pg_temp.as_('tao', format('select public.host_file_prepare(%L::uuid, ''documents'', null, ''later.pdf'', ''application/pdf'', 10)::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.obj('host-library', v_prep->>'path', 10); perform pg_temp.as_('tao', format('select public.host_file_finish(%L::uuid)::text', v_prep->'file'->>'id'));
  v := pg_temp.svc('host_file_share_get', v_h)::jsonb;
  perform pg_temp.chk('SHARE', 'the page lists exactly the two shared files', (select string_agg(f->>'name', ',' order by f->>'name') from jsonb_array_elements(v->'files') f), 'lantern-logo.png,menu.pdf');
  perform pg_temp.chk('SHARE', 'the page carries a title and the files only', (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k), 'expires_at,files,title,version');
  perform pg_temp.chk('SHARE', 'opening counts', (select opened_count::text from public.host_file_shares where code_sha256 = v_h), '1');
  perform pg_temp.lk('SHARE', 'a file not on the link is refused', pg_temp.svc('host_file_share_file', v_h, format(', %L::uuid', v_other)), 'ERR:P0002:not_found:%');
  perform pg_temp.lk('SHARE', 'the later file is refused', pg_temp.svc('host_file_share_file', v_h, format(', %L::uuid', v_prep->'file'->>'id')), 'ERR:P0002:not_found:%');
  v := pg_temp.svc('host_file_share_file', v_h, format(', %L::uuid, ''source''', v_f1))::jsonb;
  perform pg_temp.chk('SHARE', 'a shared file''s bytes', (v->>'bucket') || ':' || (v->>'path'), 'host-library:r/' || pg_temp.id('ada') || '/' || v_f1 || '/source');
  perform pg_temp.chk('SHARE', 'a download counts', (select downloads::text from public.host_file_shares where code_sha256 = v_h), '1');
  v := pg_temp.svc('host_file_share_file', v_h, format(', %L::uuid, ''thumb''', v_f1))::jsonb;
  perform pg_temp.chk('SHARE', 'its thumbnail', v->>'path', 'r/' || pg_temp.id('ada') || '/' || v_f1 || '/thumb.jpg');
  perform pg_temp.lk('SHARE', 'no thumbnail for the PDF', pg_temp.svc('host_file_share_file', v_h, format(', %L::uuid, ''thumb''', v_f2)), 'ERR:P0002:not_found:%');
  perform pg_temp.as_('tao', format('select public.host_file_archive(%L::uuid, ''Old menu'')::text', v_f2));
  perform pg_temp.chk('SHARE', 'a deleted file leaves the page', (select jsonb_array_length(pg_temp.svc('host_file_share_get', v_h)::jsonb->'files')::text), '1');
  perform pg_temp.lk('SHARE', 'and cannot be downloaded', pg_temp.svc('host_file_share_file', v_h, format(', %L::uuid', v_f2)), 'ERR:P0002:not_found:%');
  v := pg_temp.as_('tao', format('select public.host_file_shares(%L::uuid)::text', pg_temp.id('ada')))::jsonb;
  perform pg_temp.chk('SHARE', 'the card lists the open link with its counts', (v->'open'->0->>'label') || ':' || (v->'open'->0->>'downloads') || ':' || (v->'open'->0->>'files'), 'Lantern Room logo and menu:1:1');
  update public.host_file_shares set expires_at = now() - interval '1 second' where code_sha256 = v_h;
  perform pg_temp.lk('SHARE', 'an expired link is closed', pg_temp.svc('host_file_share_get', v_h), 'ERR:P0001:expired:%');
  update public.host_file_shares set expires_at = now() + interval '1 day' where code_sha256 = v_h;
  perform pg_temp.as_('seth', format('select public.host_file_share_stop(%L::uuid)::text', pg_temp.get('share1')));
  perform pg_temp.lk('SHARE', 'a stopped link is closed', pg_temp.svc('host_file_share_get', v_h), 'ERR:P0001:stopped:%');
  perform pg_temp.lk('SHARE', 'a stopped link serves no bytes', pg_temp.svc('host_file_share_file', v_h, format(', %L::uuid', v_f1)), 'ERR:P0001:stopped:%');
end
$t$;

-- ───────────────────────────── USED ON ─────────────────────────────
do $t$
declare v jsonb; v_f uuid := pg_temp.get('logo_file')::uuid; v_ev uuid := gen_random_uuid(); v_url text := 'https://example.supabase.co/storage/v1/object/public/brand_avatars/' || pg_temp.id('lantern') || '/setup-1.png';
        v_conv uuid; v_chat uuid := gen_random_uuid(); v_hf uuid := gen_random_uuid(); v_copy jsonb;
begin
  perform pg_temp.chk('USED', 'a new file is not used yet', (select public.host_file_json(f, f.record_id)->'used_on' from public.host_files f where f.id = v_f)::text, '[]');
  -- The library file's bytes have a content tag; the same bytes stored as the brand's logo.
  update storage.objects set metadata = metadata || '{"eTag":"\"abc123\""}' where bucket_id = 'host-library' and name = 'r/' || pg_temp.id('ada') || '/' || v_f || '/source';
  insert into storage.objects (bucket_id, name, metadata) values ('brand_avatars', pg_temp.id('lantern') || '/setup-1.png', '{"eTag":"\"abc123\"","size":1234}');
  perform pg_temp.lk('USED', 'a use the brand does not show is refused', pg_temp.as_('tao', format('select public.host_file_use_add(%L::uuid, ''brand_logo'', %L::uuid, %L)::text', v_f, pg_temp.id('lantern'), v_url)), 'ERR:22023:not_used:%');
  set local session_replication_role = replica;
  update public.brands set profile_photo_url = v_url where id = pg_temp.id('lantern');
  set local session_replication_role = origin;
  perform pg_temp.chk('USED', 'the same bytes as the brand''s logo are found', (select e->>'words' from public.host_files f, jsonb_array_elements(public.host_file_json(f, f.record_id)->'used_on') e where f.id = v_f and e->>'kind' = 'brand'), 'M34 Lantern Room · logo');
  v := pg_temp.as_('tao', format('select public.host_file_use_add(%L::uuid, ''brand_logo'', %L::uuid, %L)::text', v_f, pg_temp.id('lantern'), v_url))::jsonb;
  perform pg_temp.chk('USED', 'a recorded use shows once', (select count(*)::text from jsonb_array_elements(v->'used_on') e where e->>'kind' = 'brand'), '1');
  perform pg_temp.chk('USED', 'it carries the brand to open', (select e->>'brand_id' from jsonb_array_elements(v->'used_on') e where e->>'kind' = 'brand'), pg_temp.id('lantern')::text);
  -- Recorded only (the stored object gone): still shown while the brand shows the address.
  delete from storage.objects where bucket_id = 'brand_avatars' and name = pg_temp.id('lantern') || '/setup-1.png';
  perform pg_temp.chk('USED', 'a recorded use shows while the brand shows it', (select count(*)::text from public.host_files f, jsonb_array_elements(public.host_file_json(f, f.record_id)->'used_on') e where f.id = v_f and e->>'kind' = 'brand'), '1');
  set local session_replication_role = replica;
  update public.brands set profile_photo_url = 'https://example.test/other.png' where id = pg_temp.id('lantern');
  set local session_replication_role = origin;
  perform pg_temp.chk('USED', 'a replaced logo is no longer a use', (select count(*)::text from public.host_files f, jsonb_array_elements(public.host_file_json(f, f.record_id)->'used_on') e where f.id = v_f and e->>'kind' = 'brand'), '0');
  -- An offering whose cover is the same bytes.
  insert into storage.objects (bucket_id, name, metadata) values ('event_covers', 'ev/' || v_ev || '.png', '{"eTag":"\"abc123\"","size":1234}');
  set local session_replication_role = replica;
  insert into public.events (id, brand_id, created_by, title, slug, cover_media_url)
  values (v_ev, pg_temp.id('lantern'), '48470000-0000-4000-c340-000000000004', 'Valentine''s supper', 'm34-val-' || left(v_ev::text, 6),
          'https://example.supabase.co/storage/v1/object/public/event_covers/ev/' || v_ev || '.png');
  set local session_replication_role = origin;
  v := (select public.host_file_json(f, f.record_id) from public.host_files f where f.id = v_f);
  perform pg_temp.chk('USED', 'an offering''s cover with the same bytes', (select (e->>'words') || ':' || (e->>'event_id') from jsonb_array_elements(v->'used_on') e where e->>'kind' = 'offering'), 'Valentine''s supper · offering cover:' || v_ev);
  perform pg_temp.chk('USED', 'a different file is not used there', (select count(*)::text from public.host_files f, jsonb_array_elements(public.host_file_json(f, f.record_id)->'used_on') e where f.record_id = pg_temp.id('ada') and f.id <> v_f and e->>'kind' = 'offering'), '0');
  -- A Brand group file kept as a Brand asset says so.
  set local session_replication_role = replica;
  v_conv := public.issue_3720_ensure_official_brand_group(pg_temp.id('lantern'));
  insert into public.brand_group_files (id, conversation_id, brand_id, uploader_user_id, actor_mode, original_filename, declared_mime, declared_size_bytes, storage_path, state, provider, host_file_id)
  values (v_chat, v_conv, pg_temp.id('lantern'), '48470000-0000-4000-c340-000000000005', 'brand', 'poster.png', 'image/png', 777, 'x/' || v_chat, 'ready', 'supabase', v_hf);
  insert into public.host_files (id, brand_id, grp, kind, name, mime, size_bytes, bucket, storage_path, source, brand_group_file_id, visibility, added_by, uploaded_at)
  values (v_hf, pg_temp.id('lantern'), 'brand_group', 'image', 'poster.png', 'image/png', 777, 'host-library', 'b/' || pg_temp.id('lantern') || '/' || v_hf || '/source', 'brand_group', v_chat, 'brand', 'mia@harmattan.example.test', now());
  set local session_replication_role = origin;
  v_copy := pg_temp.as_('tao', format('select public.host_file_save_to_assets(%L::uuid, ''photos'')::text', v_hf))::jsonb;
  perform pg_temp.chk('USED', 'a chat file kept as a Brand asset says where', (select e->>'words' from public.host_files f, jsonb_array_elements(public.host_file_json(f, null)->'used_on') e where f.id = v_hf and e->>'kind' = 'assets'), 'Brand assets › Photos');
end
$t$;

-- ───────────────────────────── DRIVE IMPORT ─────────────────────────────
do $t$
declare v_run uuid; v jsonb; v_bind text := 'FOLDERlantern0001'; v_conv uuid; rr record; v_claim jsonb; v_prep jsonb; v_run2 uuid; v_chat uuid := gen_random_uuid(); v_folder uuid;
begin
  set local session_replication_role = replica;
  v_conv := public.issue_3720_ensure_official_brand_group(pg_temp.id('lantern'));
  insert into public.brand_group_drive_bindings (conversation_id, brand_id, canonical_host_folder_name, host_folder_id)
  values (v_conv, pg_temp.id('lantern'), 'M34 Lantern Room', v_bind)
  on conflict (conversation_id) do update set host_folder_id = excluded.host_folder_id;
  insert into public.brand_group_files (id, conversation_id, brand_id, uploader_user_id, actor_mode, original_filename, declared_mime, declared_size_bytes, storage_path, state, provider, provider_file_id, verified_mime, verified_size_bytes)
  values (v_chat, v_conv, pg_temp.id('lantern'), '48470000-0000-4000-c340-000000000005', 'brand', 'teaser.mp4', 'video/mp4', 888, 'y/' || v_chat, 'ready', 'drive', 'DRIVEchatfile0001', 'video/mp4', 888);
  set local session_replication_role = origin;
  v_run := pg_temp.service('select public.host_library_import_run_start(''seth.m344847@test.local'')::text')::uuid;
  perform pg_temp.lk('IMPORT', 'one dry run at a time', pg_temp.service('select public.host_library_import_run_start(''x'')::text'), 'ERR:22023:busy:%');
  perform pg_temp.service(format('select public.host_library_import_folder_put(%L::uuid, %L::jsonb)::text', v_run, jsonb_build_object('drive_id', v_bind, 'name', 'Lantern Room', 'files', jsonb_build_array(
    jsonb_build_object('drive_id', 'DRVlogo000001', 'name', 'logo.png', 'mime', 'image/png', 'size', '2048', 'subpath', 'Media packet'),
    jsonb_build_object('drive_id', 'DRVphoto00001', 'name', 'room.jpg', 'mime', 'image/jpeg', 'size', '4096', 'subpath', 'Media packet'),
    jsonb_build_object('drive_id', 'DRVmenu000001', 'name', 'Spring menu.pdf', 'mime', 'application/pdf', 'size', '1000', 'subpath', ''),
    jsonb_build_object('drive_id', 'DRIVEchatfile0001', 'name', 'teaser.mp4', 'mime', 'video/mp4', 'size', '888', 'subpath', 'Media Packet/Host uploads'),
    jsonb_build_object('drive_id', 'DRVstand00001', 'name', 'Standard Sunday menu.pdf', 'mime', 'application/pdf', 'size', '700', 'subpath', 'Calendar'),
    jsonb_build_object('drive_id', 'DRVcontract01', 'name', 'Signed.pdf', 'mime', 'application/pdf', 'size', '900', 'subpath', 'Contracts'),
    jsonb_build_object('drive_id', 'DRVgdoc000001', 'name', 'Notes', 'mime', 'application/vnd.google-apps.document', 'subpath', ''),
    jsonb_build_object('drive_id', 'DRVgform00001', 'name', 'Form', 'mime', 'application/vnd.google-apps.form', 'subpath', ''),
    jsonb_build_object('drive_id', 'DRVbigvid0001', 'name', 'huge.mov', 'mime', 'video/quicktime', 'size', '209715200', 'subpath', 'Host uploads')))));
  perform pg_temp.service(format('select public.host_library_import_folder_put(%L::uuid, %L::jsonb)::text', v_run, '{"drive_id":"FOLDERmia00001","name":"M34 Harmattan Club!","files":[{"drive_id":"DRVmia0000001","name":"a.jpg","mime":"image/jpeg","size":"10"}]}'));
  perform pg_temp.service(format('select public.host_library_import_folder_put(%L::uuid, %L::jsonb)::text', v_run, '{"drive_id":"FOLDERtwin0001","name":"Twin Bar","files":[]}'));
  perform pg_temp.service(format('select public.host_library_import_folder_put(%L::uuid, %L::jsonb)::text', v_run, '{"drive_id":"FOLDERnone0001","name":"Rooftop pop-up (Nov)","files":[]}'));
  perform pg_temp.service(format('select public.host_library_import_run_finish(%L::uuid)::text', v_run));
  perform pg_temp.chk('IMPORT', 'a brand group''s own folder: same folder, its card', (select confidence || ':' || (proposed_record = pg_temp.id('ada'))::text from public.host_library_import_folders where run_id = v_run and drive_id = v_bind), 'same_folder:true');
  perform pg_temp.chk('IMPORT', 'a brand''s name: same name', (select confidence || ':' || (proposed_record = pg_temp.id('mia'))::text from public.host_library_import_folders where run_id = v_run and drive_id = 'FOLDERmia00001'), 'same_name:true');
  perform pg_temp.chk('IMPORT', 'two cards with the name: a conflict, no proposal', (select confidence || ':' || coalesce(proposed_record::text, 'none') || ':' || jsonb_array_length(conflicts) from public.host_library_import_folders where run_id = v_run and drive_id = 'FOLDERtwin0001'), 'none:none:1');
  perform pg_temp.chk('IMPORT', 'no match', (select confidence from public.host_library_import_folders where run_id = v_run and drive_id = 'FOLDERnone0001'), 'none');
  perform pg_temp.chk('IMPORT', 'how each file is treated', (select string_agg(f.drive_id || '=' || f.treat || '/' || f.state, ',' order by f.drive_id) from public.host_library_import_files f join public.host_library_import_folders x on x.id = f.folder_id where x.run_id = v_run and x.drive_id = v_bind),
    'DRIVEchatfile0001=skip/skipped,DRVbigvid0001=skip/skipped,DRVcontract01=contract/skipped,DRVgdoc000001=documents/pending,DRVgform00001=skip/skipped,DRVlogo000001=logo/pending,DRVmenu000001=menu/pending,DRVphoto00001=photos/pending,DRVstand00001=menu/pending');
  v := pg_temp.as_('tao', 'select public.host_library_import_batch()::text')::jsonb;
  perform pg_temp.chk('IMPORT', 'the batch totals', (v->'totals'->>'folders') || ':' || (v->'totals'->>'files') || ':' || (v->'totals'->>'copy_files') || ':' || (v->'totals'->>'contract_files') || ':' || (v->'totals'->>'sure'), '4:10:6:1:1');
  perform pg_temp.chk('IMPORT', 'the batch counts chat files still on Drive', (select (x->'chat'->>'files') from jsonb_array_elements(v->'folders') x where x->>'name' = 'Lantern Room'), '1');
  v_folder := (select id from public.host_library_import_folders where run_id = v_run and drive_id = v_bind);
  perform pg_temp.lk('IMPORT', 'nothing is copied before a person matches', pg_temp.service(format('select public.host_library_import_copy_claim(%L::uuid)::text', v_folder)), 'ERR:22023:not_matched:%');
  perform pg_temp.lk('IMPORT', 'a folder with no card needs one picked', pg_temp.as_('tao', format('select public.host_library_import_decide(%L::uuid, ''match'')::text', (select id from public.host_library_import_folders where run_id = v_run and drive_id = 'FOLDERnone0001'))), 'ERR:22023:pick_card:%');
  v := pg_temp.as_('tao', format('select public.host_library_import_match_sure(%L::uuid)::text', v_run))::jsonb;
  perform pg_temp.chk('IMPORT', 'match all sure ones takes only same-folder rows', v->>'matched', '1');
  perform pg_temp.chk('IMPORT', 'the same-name row still waits', (select decision from public.host_library_import_folders where run_id = v_run and drive_id = 'FOLDERmia00001'), 'pending');
  perform pg_temp.as_('tao', format('select public.host_library_import_decide(%L::uuid, ''skip'')::text', (select id from public.host_library_import_folders where run_id = v_run and drive_id = 'FOLDERnone0001')));
  v_claim := pg_temp.service(format('select public.host_library_import_copy_claim(%L::uuid)::text', v_folder))::jsonb;
  perform pg_temp.chk('IMPORT', 'the claim hands out 4 files, never the contract', (select string_agg(x->>'name', ',' order by lower(x->>'name')) from jsonb_array_elements(v_claim->'files') x), 'logo.png,Notes,room.jpg,Spring menu.pdf,Standard Sunday menu.pdf');
  perform pg_temp.chk('IMPORT', 'and the card''s chat file on Drive', (select string_agg(x->>'drive_id', ',') from jsonb_array_elements(v_claim->'chat') x), 'DRIVEchatfile0001');
  for rr in select (x->>'id')::uuid as id, x->>'name' as name, coalesce(x->>'export_mime', x->>'mime') as mime, coalesce((x->>'size_bytes')::bigint, 500) as size from jsonb_array_elements(v_claim->'files') x loop
    v_prep := pg_temp.service(format('select public.host_library_import_file_prepare(%L::uuid, %L, %s)::text', rr.id, rr.mime, rr.size))::jsonb;
    if rr.name <> 'room.jpg' then perform pg_temp.obj('host-library', v_prep->>'path', rr.size); end if;
    perform pg_temp.service(format('select public.host_library_import_file_done(%L::uuid, true)::text', rr.id));
  end loop;
  perform pg_temp.chk('IMPORT', 'a file whose bytes did not arrive failed', (select state from public.host_library_import_files where drive_id = 'DRVphoto00001'), 'failed');
  perform pg_temp.chk('IMPORT', 'the copied files are in the right groups', (select string_agg(h.name || '=' || h.grp || coalesce('/' || h.sub_label, '') || '/' || h.source, ',' order by lower(h.name)) from public.host_files h where h.record_id = pg_temp.id('ada') and h.source = 'drive_import' and h.uploaded_at is not null),
    'logo.png=brand_assets/logo/drive_import,Notes.pdf=documents/drive_import,Spring menu.pdf=brand_assets/menu/drive_import,Standard Sunday menu.pdf=brand_assets/menu/drive_import');
  v_prep := pg_temp.service(format('select public.host_library_import_chat_prepare(%L::uuid)::text', v_chat))::jsonb;
  perform pg_temp.lk('IMPORT', 'chat bytes must be in first', pg_temp.service(format('select public.host_library_import_chat_done(%L::uuid)::text', v_chat)), 'ERR:22023:not_uploaded:%');
  perform pg_temp.obj('host-library', v_prep->>'path', 888);
  perform pg_temp.service(format('select public.host_library_import_chat_done(%L::uuid)::text', v_chat));
  perform pg_temp.chk('IMPORT', 'the chat file reads from the library now, its Drive id kept', (select provider || ':' || provider_file_id || ':' || (host_file_id is not null)::text from public.brand_group_files where id = v_chat), 'supabase:DRIVEchatfile0001:true');
  perform pg_temp.chk('IMPORT', 'it is a Brand group library file', (select grp || '/' || source || '/' || visibility from public.host_files h where h.brand_group_file_id = v_chat), 'brand_group/brand_group/brand');
  v := pg_temp.service(format('select public.host_library_import_copy_done(%L::uuid, 1)::text', v_folder))::jsonb;
  perform pg_temp.chk('IMPORT', 'a failed file leaves the folder to retry', (v->>'copy_state') || ':' || (v->>'copied_files'), 'failed:4');
  perform pg_temp.chk('IMPORT', 'History says what was copied', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('ada') and body like 'Copied 4 files from the Drive folder "Lantern Room", and 1 Brand group chat file into the library.%'), '1');
  -- Retry: the failed photo is handed out again, the copied ones are not.
  v_claim := pg_temp.service(format('select public.host_library_import_copy_claim(%L::uuid)::text', v_folder))::jsonb;
  perform pg_temp.chk('IMPORT', 'a retry hands out only the failed file', (select string_agg(x->>'name', ',') from jsonb_array_elements(v_claim->'files') x), 'room.jpg');
  -- A new run carries the decision over.
  v_run2 := pg_temp.service('select public.host_library_import_run_start(''seth.m344847@test.local'')::text')::uuid;
  perform pg_temp.service(format('select public.host_library_import_folder_put(%L::uuid, %L::jsonb)::text', v_run2, jsonb_build_object('drive_id', 'FOLDERnone0001', 'name', 'Rooftop pop-up (Nov)', 'files', '[]'::jsonb)));
  perform pg_temp.chk('IMPORT', 'a decision is carried into the next run', (select decision from public.host_library_import_folders where run_id = v_run2 and drive_id = 'FOLDERnone0001'), 'skip');
end
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 90 then raise exception 'ISSUE-4847 M34-M37 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 M34-M37 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 M34-M37 PASS: % checks', v_n;
end;
$t$;

rollback;
