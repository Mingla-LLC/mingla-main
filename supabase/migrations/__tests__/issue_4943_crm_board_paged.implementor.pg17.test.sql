-- Issue #4943 (A2, item 4) -- implementor suite for
--   20290305304943_issue_4943_crm_business_line_stored.sql
--   20290305314943_issue_4943_crm_board_paged.sql
--   20290305324943_issue_4943_crm_sibling_reads.sql
-- on the fully replayed PG17 schema. Everything is rolled back. Fixture brands use the demo names (Harmattan, Lantern).
--
-- MINGLA-INVARIANT: I-CRM-BUSINESS-LINE-STORED | issue #4943 | crm_records.business_line always equals crm_4847_business_line(name, brand_id, place_id, business_name), including after a brand or place is renamed, deleted or removed.
-- MINGLA-INVARIANT: I-CRM-BOARD-PARITY | issue #4943 | crm_board_list returns the same cards, in the same order, with the same JSON as the #4847 M47 body; crm_board_page pages through exactly that list.
-- MINGLA-INVARIANT: I-CRM-BOARD-STAMP-MOVES | issue #4943 | crm_board_stamp moves after any write to a board table and not after a read.
--
--   LINE      stored line = the helper for every card (tricky Unicode: NFD vs NFC accents, zero-width space,
--             combining marks only, emoji); brand rename / soft delete / removal and place rename / removal follow.
--   PARITY    crm_board_list('hosts' / 'creators')->'records' equals the old M47 body run inline, key for key.
--   PAGES     crm_board_page with limit 3 walks the whole board with ties on updated_at: same ids, same order, no
--             repeats, last page has next = null; a half cursor is refused.
--   STAMP     '<revision>:<today>'; unchanged by reads and by writes outside its inputs; moves on a write to each
--             input (cards, pipeline rows, owners, ICPs, activity, stages, city name, profile name, brand and place
--             renames through the business line); every input carries a bump and a truncate bump; compaction keeps the stamp.
--   ACCESS    anon cannot call the new readers; a signed-in person without CRM access is refused; the helpers are
--             the server's only.
--   SIBLINGS  crm_calls_recordings_due skips the storage sum with nothing waiting and keeps its answer with a call
--             waiting; crm_duplicate_pairs equals its old body inline.
--
-- FAILS-ON-REVERT: without 20290305304943 crm_records has no business_line (LINE fails at the first check).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth',   '49430000-0000-4000-a2b4-000000000001', 'seth.a24943@test.local'),
  ('tao',    '49430000-0000-4000-a2b4-000000000002', 'tao.a24943@test.local'),
  ('nobody', '49430000-0000-4000-a2b4-000000000003', 'nobody.a24943@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
-- The fixture brands belong to a real creator account: brand writes later in the suite re-check that key.
insert into public.creator_accounts (id, created_at, updated_at) values ('49430000-0000-4000-a2b4-000000000001', now(), now()) on conflict (id) do nothing;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.a24943@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('tao.a24943@test.local', 'growth', 'active', now());

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_ids (k text primary key, id uuid not null) on commit drop;

create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.keep(p_k text, p_id uuid) returns uuid language sql as $fn$
  insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id $fn$;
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
begin
  perform pg_temp.chk(p_test, p_label, coalesce((p_got like p_like)::text, 'NULL') || ' :: ' || coalesce(p_got, 'NULL'),
                      'true :: ' || coalesce(p_got, 'NULL'));
end;
$fn$;

-- Cards that store a line different from the helper (must be none).
create function pg_temp.line_drift() returns text language sql as $fn$
  select coalesce(string_agg(c.name, ',' order by c.name), 'none') from public.crm_records c
   where c.created_by = 'a24943@usemingla.com'
     and c.business_line is distinct from public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name)
$fn$;
create function pg_temp.line(p_k text) returns text language sql as $fn$
  select coalesce(business_line, '-') from public.crm_records where id = pg_temp.id(p_k) $fn$;

-- The #4847 M47 crm_board_list body (records only), run inline as the oracle.
create function pg_temp.old_board(p_pipeline text) returns jsonb language sql as $fn$
  SELECT COALESCE(jsonb_agg(q.j ORDER BY q.updated_at DESC, q.id), '[]'::jsonb) FROM (
    SELECT c.id, c.updated_at, jsonb_build_object(
      'id', c.id, 'name', c.name, 'pipeline', p_pipeline, 'home', x.is_home,
      'person_known', c.person_known, 'business', public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name),
      'stage', x.stage,
      'column', COALESCE(st.shown_in, x.stage),
      'stage_label', st.label,
      'legacy', st.status = 'legacy',
      'stage_reason', x.stage_reason,
      'review_state', x.review_state, 'legacy_stage', x.legacy_stage,
      'grade', x.grade, 'grade_source', x.grade_source, 'score', x.score,
      'parked_until', x.parked_until, 'parked_reason', x.parked_reason,
      'call_tries', x.call_tries,
      'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', o.owner_email, 'name', public.ops_name(o.owner_email), 'main', o.is_main)
                                           ORDER BY o.is_main DESC, o.added_at, o.owner_email)
                            FROM public.crm_record_owners o
                           WHERE o.record_id = c.id AND COALESCE(o.pipeline, c.pipeline) = p_pipeline), '[]'::jsonb),
      'icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = p_pipeline AND i.is_main),
      'icps', COALESCE((SELECT jsonb_agg(i.icp ORDER BY i.is_main DESC, i.icp) FROM public.crm_record_icps i
                         WHERE i.record_id = c.id AND i.pipeline = p_pipeline), '[]'::jsonb),
      'region_id', c.region_id,
      'city', s.name, 'country', s.country_code,
      'source', c.source,
      'due_on', c.due_on, 'next_action', c.next_action,
      'contact_rule', c.contact_rule,
      'brand_id', c.brand_id,
      'last', (SELECT jsonb_build_object('at', a.occurred_at, 'kind', a.kind, 'body', left(COALESCE(a.body, ''), 140),
                                         'by', public.ops_name(a.actor_email), 'outcome', a.call_outcome, 'channel', a.channel)
                 FROM public.crm_activity a WHERE a.record_id = c.id AND a.kind IN ('touch', 'note', 'stage_move')
                  AND a.via IS DISTINCT FROM 'data_move'
                ORDER BY a.occurred_at DESC, a.created_at DESC LIMIT 1),
      'other', COALESCE((SELECT jsonb_agg(jsonb_build_object('pipeline', y.pipeline, 'stage', y.stage,
                                                             'stage_label', public.crm_stage_def(y.pipeline, y.stage)->>'label'))
                           FROM public.crm_record_pipelines y WHERE y.record_id = c.id AND y.pipeline <> p_pipeline), '[]'::jsonb),
      'updated_at', c.updated_at) AS j
      FROM public.crm_record_pipelines x
      JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
      LEFT JOIN public.crm_stages st ON st.pipeline = p_pipeline AND st.id = x.stage
      LEFT JOIN public.seeding_cities s ON s.id = c.region_id
     WHERE x.pipeline = p_pipeline
     ORDER BY c.updated_at DESC, c.id
     LIMIT 5000) q
$fn$;

-- The #4847 M27 crm_duplicate_pairs body (pairs only), run inline as the oracle.
create function pg_temp.old_pairs(p_pipeline text) returns jsonb language sql as $fn$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('reason', p.reason, 'detail', p.detail,
                    'a', public.crm_record_lite_json(ca) || jsonb_build_object('touch_count',
                         (SELECT count(*) FROM public.crm_activity t WHERE t.record_id = ca.id AND t.kind = 'touch'), 'created_at', ca.created_at),
                    'b', public.crm_record_lite_json(cb) || jsonb_build_object('touch_count',
                         (SELECT count(*) FROM public.crm_activity t WHERE t.record_id = cb.id AND t.kind = 'touch'), 'created_at', cb.created_at))
                  ORDER BY p.rank, lower(ca.name), lower(cb.name)) FILTER (WHERE p.n <= 200), '[]'::jsonb)
    FROM (SELECT x.*, row_number() OVER (ORDER BY x.rank, x.a_id, x.b_id) AS n
            FROM public.crm_duplicate_candidates(p_pipeline, NULL) x) p
    JOIN public.crm_records ca ON ca.id = p.a_id
    JOIN public.crm_records cb ON cb.id = p.b_id
$fn$;

create function pg_temp.card(p_k text, p_pipeline text, p_name text, p_business text, p_updated timestamptz) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.crm_records (id, pipeline, name, business_name, stage, created_by, updated_by, updated_at)
  values (v_id, p_pipeline, p_name, p_business, 'contacted', 'a24943@usemingla.com', 'a24943@usemingla.com', p_updated);
  return pg_temp.keep(p_k, v_id);
end;
$fn$;

-- ───────────────────────────── fixtures ─────────────────────────────
do $t$
declare v_brand uuid := gen_random_uuid(); v_brand2 uuid := gen_random_uuid(); v_place uuid := gen_random_uuid();
  v_t timestamptz := date_trunc('second', now()) - interval '1 hour';
begin
  set local session_replication_role = replica;
  insert into public.brands (id, account_id, name, slug, city, contact_email, contact_phone) values
    (v_brand, '49430000-0000-4000-a2b4-000000000001', 'Harmattan Club A24', 'a24943-harmattan-' || left(md5(v_brand::text), 6), 'Lagos', 'harmattan.a24943@test.local', null),
    (v_brand2, '49430000-0000-4000-a2b4-000000000001', 'Lantern Room A24', 'a24943-lantern-' || left(md5(v_brand2::text), 6), 'Lagos', 'lantern.a24943@test.local', null);
  insert into public.place_pool (id, name, lat, lng, city, is_active) values (v_place, 'Ọ̀ṣun Garden A24', 6.45, 3.39, 'Lagos', true);
  set local session_replication_role = origin;
  -- The Lantern brand is kept as 'brand_lantern', not 'brand2': 'brand2' is the card below, and the shared key
  -- would hand later steps the card's id as a brand.
  perform pg_temp.keep('brand', v_brand); perform pg_temp.keep('brand_lantern', v_brand2); perform pg_temp.keep('place', v_place);

  -- Tricky Unicode: an NFD-typed accent against the NFC business is the same key, so no line.
  perform pg_temp.card('nfd', 'hosts', E'O\u0323\u0300s\u0323un Bar A24', E'\u1ECC\u0300\u1E63un Bar A24', v_t);
  -- A zero-width space inside the business is ignored by the key: no line.
  perform pg_temp.card('zwsp', 'hosts', 'Lantern Rooftop A24', E'Lantern\u200B Rooftop A24', v_t);
  -- Different business: the line is the business, accents kept as typed.
  perform pg_temp.card('femi', 'hosts', 'Femi Adeyemi A24', 'Café Ọ̀ṣun A24', v_t - interval '1 minute');
  -- Business that is only combining marks plus emoji (key falls back to the visible text).
  perform pg_temp.card('emoji', 'hosts', 'Ada Emoji A24', E'\u0301\u0301 \U0001F389\U0001F389', v_t - interval '2 minutes');
  -- Linked to a brand and a place: the brand wins; then the place.
  perform pg_temp.card('branded', 'hosts', 'Tunde Brand A24', 'Typed Biz A24', v_t - interval '3 minutes');
  update public.crm_records set brand_id = v_brand, place_id = v_place where id = pg_temp.id('branded');
  perform pg_temp.card('placed', 'hosts', 'Kemi Place A24', null, v_t - interval '4 minutes');
  update public.crm_records set place_id = v_place where id = pg_temp.id('placed');
  perform pg_temp.card('brand2', 'hosts', 'Lantern Room A24', null, v_t - interval '5 minutes');
  update public.crm_records set brand_id = v_brand2 where id = pg_temp.id('brand2');
  -- Ties on updated_at for paging (seven cards at the same instant).
  for i in 1..7 loop
    perform pg_temp.card('tie' || i, 'hosts', 'Tie Card ' || i || ' A24', 'Tie Biz ' || i || ' A24', v_t - interval '10 minutes');
  end loop;
  perform pg_temp.card('creator', 'creators', 'Creator One A24', null, v_t);

  -- Owners, ICPs, activity and a second pipeline, so every per-card part of the JSON is exercised.
  insert into public.crm_record_owners (record_id, owner_email, added_by, is_main) values
    (pg_temp.id('femi'), 'tao.a24943@test.local', 'seth.a24943@test.local', true),
    (pg_temp.id('femi'), 'seth.a24943@test.local', 'seth.a24943@test.local', false),
    (pg_temp.id('tie3'), 'ghost.a24943@test.local', 'seth.a24943@test.local', true);
  insert into public.crm_record_icps (record_id, pipeline, icp, is_main, added_by)
    values (pg_temp.id('femi'), 'hosts', 'restaurant_bar', true, 'seth.a24943@test.local');
  insert into public.crm_activity (record_id, kind, actor_email, body, occurred_at) values
    (pg_temp.id('femi'), 'note', 'tao.a24943@test.local', repeat('Long note A24 ', 20), v_t - interval '30 minutes'),
    (pg_temp.id('femi'), 'note', 'tao.a24943@test.local', 'Older note A24', v_t - interval '50 minutes');
  -- A note with no author must come from the system (crm_activity_actor_check).
  insert into public.crm_activity (record_id, kind, actor_email, via, body, occurred_at) values
    (pg_temp.id('tie2'), 'note', null, 'system', 'No author A24', v_t - interval '40 minutes');
  insert into public.crm_activity (record_id, kind, actor_email, via, body, occurred_at) values
    (pg_temp.id('tie2'), 'note', 'seth.a24943@test.local', 'data_move', 'Name put back to Tie Card 2 A24', v_t - interval '5 minutes');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at) values
    (pg_temp.id('branded'), 'touch', 'tao.a24943@test.local', 'whatsapp', 'outbound', v_t - interval '20 minutes');
end;
$t$;

-- ───────────────────────────── LINE ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('LINE', 'every fixture card stores what the helper says', pg_temp.line_drift(), 'none');
  perform pg_temp.chk('LINE', 'NFD accents against the NFC business: same key, no line', pg_temp.line('nfd'), '-');
  perform pg_temp.chk('LINE', 'a zero-width space in the business: same key, no line', pg_temp.line('zwsp'), '-');
  perform pg_temp.chk('LINE', 'a different business is the line, accents as typed', pg_temp.line('femi'), 'Café Ọ̀ṣun A24');
  perform pg_temp.chk('LINE', 'a brand wins over the place and the typed business', pg_temp.line('branded'), 'Harmattan Club A24');
  perform pg_temp.chk('LINE', 'a place is the line when there is no brand', pg_temp.line('placed'), 'Ọ̀ṣun Garden A24');
  perform pg_temp.chk('LINE', 'a brand named like the title is no line', pg_temp.line('brand2'), '-');

  update public.brands set name = 'Harmattan Club Renamed A24' where id = pg_temp.id('brand');
  perform pg_temp.chk('LINE', 'a renamed brand renames the line', pg_temp.line('branded'), 'Harmattan Club Renamed A24');
  update public.place_pool set name = 'Osun Garden Renamed A24' where id = pg_temp.id('place');
  perform pg_temp.chk('LINE', 'a renamed place renames the line', pg_temp.line('placed'), 'Osun Garden Renamed A24');
  update public.crm_records set business_name = 'Kemi Typed A24' where id = pg_temp.id('placed');
  perform pg_temp.chk('LINE', 'the place still wins over a typed business', pg_temp.line('placed'), 'Osun Garden Renamed A24');
  update public.crm_records set business_line = 'tampered' where id = pg_temp.id('femi');
  perform pg_temp.chk('LINE', 'a writer cannot set the column to something else', pg_temp.line('femi'), 'Café Ọ̀ṣun A24');
  update public.crm_records set contact = 'someone' where id = pg_temp.id('femi');
  perform pg_temp.chk('LINE', 'an unrelated write keeps the line', pg_temp.line('femi'), 'Café Ọ̀ṣun A24');

  update public.brands set deleted_at = now() where id = pg_temp.id('brand');
  perform pg_temp.chk('LINE', 'a soft-deleted brand falls back to the place', pg_temp.line('branded'), 'Osun Garden Renamed A24');
  update public.brands set name = 'Harmattan Club Ghost A24' where id = pg_temp.id('brand');
  perform pg_temp.chk('LINE', 'renaming a deleted brand changes nothing', pg_temp.line('branded'), 'Osun Garden Renamed A24');
  delete from public.place_pool where id = pg_temp.id('place');
  perform pg_temp.chk('LINE', 'removing the place falls back to the typed business', pg_temp.line('branded'), 'Typed Biz A24');
  perform pg_temp.chk('LINE', 'and the other card on that place loses its line to its typed business', pg_temp.line('placed'), 'Kemi Typed A24');
  perform pg_temp.card('hardbrand', 'hosts', 'Hard Brand Card A24', 'Hard Fallback A24', now() - interval '2 hours');
  update public.crm_records set brand_id = pg_temp.id('brand_lantern') where id = pg_temp.id('hardbrand');
  perform pg_temp.chk('LINE', 'a card on a live brand shows it', pg_temp.line('hardbrand'), 'Lantern Room A24');
  perform pg_temp.chk('LINE', 'no fixture card drifts at the end', pg_temp.line_drift(), 'none');
end;
$t$;

-- A real place removal (triggers on) refreshes its cards.
do $t$
declare v_place uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into public.place_pool (id, name, lat, lng, city, is_active) values (v_place, 'Removed Place A24', 6.45, 3.39, 'Lagos', true);
  set local session_replication_role = origin;
  perform pg_temp.card('gone', 'hosts', 'Gone Place Card A24', 'Fallback Biz A24', now() - interval '3 hours');
  update public.crm_records set place_id = v_place where id = pg_temp.id('gone');
  perform pg_temp.chk('LINE', 'a card on a place shows it', pg_temp.line('gone'), 'Removed Place A24');
  delete from public.place_pool where id = v_place;
  perform pg_temp.chk('LINE', 'removing the place falls back to the typed business', pg_temp.line('gone'), 'Fallback Biz A24');
end;
$t$;

-- ───────────────────────────── PARITY ─────────────────────────────
do $t$
declare v jsonb; v_old jsonb;
begin
  v := pg_temp.as_('tao', $q$select public.crm_board_list('hosts')::text$q$)::jsonb;
  v_old := pg_temp.old_board('hosts');
  perform pg_temp.chk('PARITY', 'hosts board has the fixture cards', (jsonb_array_length(v->'records') >= 14)::text, 'true');
  perform pg_temp.chk('PARITY', 'hosts board records equal the M47 body, key for key', (v->'records' = v_old)::text, 'true');
  perform pg_temp.chk('PARITY', 'the envelope keeps its keys',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k), 'pipeline,records,today,total,truncated');
  perform pg_temp.chk('PARITY', 'total counts the live cards', (v->>'total')::int::text, jsonb_array_length(v_old)::text);
  perform pg_temp.chk('PARITY', 'the owner names come from one lookup and match ops_name',
    (select string_agg(o->>'email' || '=' || (o->>'name'), ',' order by o->>'email')
       from jsonb_array_elements(v->'records') r, jsonb_array_elements(r->'owners') o where r->>'id' = pg_temp.id('femi')::text),
    (select string_agg(o->>'email' || '=' || (o->>'name'), ',' order by o->>'email')
       from jsonb_array_elements(v_old) r, jsonb_array_elements(r->'owners') o where r->>'id' = pg_temp.id('femi')::text));
  perform pg_temp.chk('PARITY', 'the data-move note is not the preview line; an authorless note says A teammate',
    (select r->'last'->>'by' || '|' || (r->'last'->>'body') from jsonb_array_elements(v->'records') r where r->>'id' = pg_temp.id('tie2')::text),
    'A teammate|No author A24');
  v := pg_temp.as_('tao', $q$select public.crm_board_list('creators')::text$q$)::jsonb;
  perform pg_temp.chk('PARITY', 'creators board records equal the M47 body', (v->'records' = pg_temp.old_board('creators'))::text, 'true');
end;
$t$;

-- ───────────────────────────── PAGES ─────────────────────────────
do $t$
declare v jsonb; v_all jsonb; v_ids text[] := array[]::text[]; v_after_at text; v_after_id text; v_pages integer := 0;
begin
  v_all := pg_temp.as_('tao', $q$select public.crm_board_list('hosts')::text$q$)::jsonb;
  loop
    v := pg_temp.as_('tao', format('select public.crm_board_page(%L, 3, %L::timestamptz, %L::uuid)::text', 'hosts', v_after_at, v_after_id))::jsonb;
    v_pages := v_pages + 1;
    v_ids := v_ids || array(select r->>'id' from jsonb_array_elements(v->'records') r);
    exit when v->'next' is null or jsonb_typeof(v->'next') = 'null' or v_pages > 50;
    v_after_at := v->'next'->>'updated_at'; v_after_id := v->'next'->>'id';
  end loop;
  perform pg_temp.chk('PAGES', 'pages of 3 walk the same ids in the same order as the full board',
    array_to_string(v_ids, ','), (select string_agg(r->>'id', ',' order by n) from jsonb_array_elements(v_all->'records') with ordinality t(r, n)));
  perform pg_temp.chk('PAGES', 'no card repeats across pages', (select count(*) = count(distinct x) from unnest(v_ids) x)::text, 'true');
  perform pg_temp.chk('PAGES', 'more than one page was read', (v_pages > 1)::text, 'true');
  perform pg_temp.chk('PAGES', 'each page carries the full card JSON',
    (select (r = (select a from jsonb_array_elements(v_all->'records') a where a->>'id' = r->>'id'))::text
       from jsonb_array_elements(pg_temp.as_('tao', $q$select public.crm_board_page('hosts', 1)::text$q$)::jsonb->'records') r), 'true');
  v := pg_temp.as_('tao', $q$select public.crm_board_page('hosts')::text$q$)::jsonb;
  perform pg_temp.chk('PAGES', 'the page envelope', (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k),
    'next,pipeline,records,stamp,today,total,truncated');
  perform pg_temp.chk('PAGES', 'a half cursor is refused',
    split_part(pg_temp.as_('tao', $q$select public.crm_board_page('hosts', 3, now(), NULL)::text$q$), ':', 2), '22023');
  perform pg_temp.chk('PAGES', 'a bad pipeline is refused',
    split_part(pg_temp.as_('tao', $q$select public.crm_board_page('nope')::text$q$), ':', 2), '22023');
end;
$t$;

-- ───────────────────────────── STAMP ─────────────────────────────
-- The log takes one row per writing transaction. This suite is one transaction, so it clears the
-- once-per-transaction flag before each write. (Two real concurrent writers: issue_4943_crm_board_stamp_concurrency.)
create function pg_temp.stamp() returns text language sql as $fn$
  select pg_temp.as_('tao', 'select public.crm_board_stamp()') $fn$;
-- Runs p_sql as the server and says whether the stamp moved.
create function pg_temp.moves(p_sql text) returns text
language plpgsql as $fn$
declare s0 text; s1 text;
begin
  perform set_config('mingla.crm_4943_board_bumped', '', true);
  s0 := pg_temp.stamp();
  execute p_sql;
  s1 := pg_temp.stamp();
  perform set_config('mingla.crm_4943_board_bumped', '', true);
  return case when s0 like 'ERR:%' or s1 like 'ERR:%' then s0 || ' / ' || s1 else (s1 <> s0)::text end;
end;
$fn$;

do $t$
declare v_city uuid := gen_random_uuid(); v_brand uuid := gen_random_uuid(); v_place uuid := gen_random_uuid(); v_card uuid; v_n bigint;
begin
  perform pg_temp.chk('STAMP', 'the stamp is <revision>:<ops today>',
    (pg_temp.stamp() ~ ('^[0-9]+:' || public.ops_today(NULL)::text || '$'))::text, 'true');
  perform pg_temp.chk('STAMP', 'reads do not move it',
    pg_temp.moves($q$select pg_temp.as_('tao', 'select public.crm_board_list(''hosts'')::text') || pg_temp.as_('tao', 'select public.crm_board_page(''hosts'', 2)::text')$q$), 'false');
  perform pg_temp.chk('STAMP', 'a write outside the board''s inputs does not move it',
    pg_temp.moves($q$insert into public.crm_calls (provider, provider_call_id, direction, started_at, answered) values ('pressone', 'a24943-stamp-neg', 'outbound', now(), false)$q$), 'false');

  -- crm_records: every card field, archive and delete.
  perform pg_temp.chk('STAMP', 'crm_records: a card field', pg_temp.moves(format($q$update public.crm_records set next_action = 'Call back A24' where id = %L$q$, pg_temp.id('tie1'))), 'true');
  perform pg_temp.chk('STAMP', 'crm_records: a new card', pg_temp.moves($q$select pg_temp.card('stampnew', 'hosts', 'Stamp New A24', null, now())$q$), 'true');
  perform pg_temp.chk('STAMP', 'crm_records: a card deleted', pg_temp.moves(format($q$update public.crm_records set deleted_at = now(), deleted_by = 'a24943@usemingla.com' where id = %L$q$, pg_temp.id('stampnew'))), 'true');
  -- crm_record_pipelines, crm_record_owners, crm_record_icps, crm_activity, crm_stages.
  perform pg_temp.chk('STAMP', 'crm_record_pipelines: a pipeline row', pg_temp.moves(format($q$update public.crm_record_pipelines set call_tries = call_tries + 1 where record_id = %L$q$, pg_temp.id('tie6'))), 'true');
  perform pg_temp.chk('STAMP', 'crm_record_owners: an owner added', pg_temp.moves(format($q$insert into public.crm_record_owners (record_id, owner_email, added_by) values (%L, 'tao.a24943@test.local', 'seth.a24943@test.local')$q$, pg_temp.id('tie4'))), 'true');
  perform pg_temp.chk('STAMP', 'crm_record_owners: an owner removed', pg_temp.moves(format($q$delete from public.crm_record_owners where record_id = %L$q$, pg_temp.id('tie4'))), 'true');
  perform pg_temp.chk('STAMP', 'crm_record_icps: an ICP', pg_temp.moves(format($q$insert into public.crm_record_icps (record_id, pipeline, icp, is_main, added_by) values (%L, 'hosts', 'restaurant_bar', true, 'seth.a24943@test.local')$q$, pg_temp.id('tie5'))), 'true');
  perform pg_temp.chk('STAMP', 'crm_activity: a note', pg_temp.moves(format($q$insert into public.crm_activity (record_id, kind, actor_email, body) values (%L, 'note', 'tao.a24943@test.local', 'Stamp note A24')$q$, pg_temp.id('tie5'))), 'true');
  perform pg_temp.chk('STAMP', 'crm_stages: a stage label', pg_temp.moves($q$update public.crm_stages set label = label || '' where pipeline = 'hosts' and id = 'contacted'$q$), 'true');
  -- seeding_cities: the city and country a card shows; its seeding status is not a board input.
  perform pg_temp.chk('STAMP', 'seeding_cities: a city added', pg_temp.moves(format($q$insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng) values (%L, 'a24943-city', 'Stamp City A24', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5)$q$, v_city)), 'true');
  update public.crm_records set region_id = v_city where id = pg_temp.id('tie1');
  perform pg_temp.chk('STAMP', 'seeding_cities: a city renamed', pg_temp.moves(format($q$update public.seeding_cities set name = 'Stamp City Renamed A24' where id = %L$q$, v_city)), 'true');
  perform pg_temp.chk('STAMP', 'seeding_cities: a status change is not an input', pg_temp.moves(format($q$update public.seeding_cities set updated_at = updated_at + interval '1 second' where id = %L$q$, v_city)), 'false');
  -- ops_team_profiles: owner and author names.
  perform pg_temp.chk('STAMP', 'ops_team_profiles: a profile added', pg_temp.moves($q$insert into public.ops_team_profiles (email, display_name, updated_by) values ('tao.a24943@test.local', 'Tao A24', 'seth.a24943@test.local')$q$), 'true');
  perform pg_temp.chk('STAMP', 'ops_team_profiles: a name changed', pg_temp.moves($q$update public.ops_team_profiles set display_name = 'Taofeek A24' where email = 'tao.a24943@test.local'$q$), 'true');
  perform pg_temp.chk('STAMP', 'ops_team_profiles: another column is not an input', pg_temp.moves($q$update public.ops_team_profiles set github_login = 'a24943' where email = 'tao.a24943@test.local'$q$), 'false');
  -- brands and place_pool reach the board through the stored business line.
  set local session_replication_role = replica;
  insert into public.brands (id, account_id, name, slug, city, contact_email, contact_phone) values
    (v_brand, '49430000-0000-4000-a2b4-000000000001', 'Harmattan Stamp A24', 'a24943-stamp-' || left(md5(v_brand::text), 6), 'Lagos', 'stamp.a24943@test.local', null);
  insert into public.place_pool (id, name, lat, lng, city, is_active) values (v_place, 'Lantern Stamp Place A24', 6.45, 3.39, 'Lagos', true);
  set local session_replication_role = origin;
  v_card := pg_temp.card('stampbrand', 'hosts', 'Stamp Brand Card A24', null, now());
  update public.crm_records set brand_id = v_brand where id = v_card;
  perform pg_temp.card('stampplace', 'hosts', 'Stamp Place Card A24', null, now());
  update public.crm_records set place_id = v_place where id = pg_temp.id('stampplace');
  perform pg_temp.chk('STAMP', 'brands: a rename moves it (through the business line)', pg_temp.moves(format($q$update public.brands set name = 'Harmattan Stamp Renamed A24' where id = %L$q$, v_brand)), 'true');
  perform pg_temp.chk('STAMP', 'place_pool: a rename moves it (through the business line)', pg_temp.moves(format($q$update public.place_pool set name = 'Lantern Stamp Renamed A24' where id = %L$q$, v_place)), 'true');
  perform pg_temp.chk('STAMP', 'the page reports the same stamp as crm_board_stamp',
    pg_temp.as_('tao', $q$select public.crm_board_page('hosts', 1)->>'stamp'$q$), pg_temp.stamp());
  perform pg_temp.chk('STAMP', 'every input table has its (immediate) bump and its truncate bump',
    (select coalesce(string_agg(t, ',' order by t), 'none') from unnest(array['crm_records', 'crm_record_pipelines', 'crm_record_owners',
       'crm_record_icps', 'crm_activity', 'crm_stages', 'seeding_cities', 'ops_team_profiles']) t
      where not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgname = 'crm_4943_board_rev_' || t
                          and not g.tgdeferrable)
         or not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgname = 'crm_4943_board_rev_' || t || '_trunc')),
    'none');
  perform set_config('mingla.crm_4943_board_bumped', '', true);
  v_n := (select count(*) from public.crm_4943_board_changes);
  update public.crm_records set next_action = 'Many rows A24' where name like 'Tie Card % A24';
  insert into public.crm_activity (record_id, kind, actor_email, body)
    select id, 'note', 'tao.a24943@test.local', 'Many rows A24' from public.crm_records where name like 'Tie Card % A24';
  perform pg_temp.chk('STAMP', 'one writing transaction adds one log row, however many rows it writes',
    ((select count(*) from public.crm_4943_board_changes) - v_n)::text, '1');
  update public.crm_4943_board_changes set at = now() - interval '2 hours';
  perform pg_temp.chk('STAMP', 'compaction folds old rows and keeps the stamp exactly',
    pg_temp.moves('select public.crm_4943_board_changes_compact()'), 'false');
  perform pg_temp.chk('STAMP', 'after compaction the log is one row',
    (select count(*)::text from public.crm_4943_board_changes), '1');
  perform pg_temp.chk('STAMP', 'board parity still holds after the writes',
    ((pg_temp.as_('tao', $q$select public.crm_board_list('hosts')::text$q$)::jsonb)->'records' = pg_temp.old_board('hosts'))::text, 'true');
end;
$t$;

-- ───────────────────────────── ACCESS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('ACCESS', 'anon cannot call the board readers',
    (select string_agg(f || ':' || has_function_privilege('anon', f, 'execute')::text, ',' order by f)
       from unnest(array['public.crm_board_page(text,integer,timestamp with time zone,uuid)', 'public.crm_board_stamp()', 'public.crm_board_list(text)']) f),
    'public.crm_board_list(text):false,public.crm_board_page(text,integer,timestamp with time zone,uuid):false,public.crm_board_stamp():false');
  perform pg_temp.chk('ACCESS', 'signed-in people may call them (the CRM check is inside)',
    (has_function_privilege('authenticated', 'public.crm_board_page(text,integer,timestamp with time zone,uuid)', 'execute')
     and has_function_privilege('authenticated', 'public.crm_board_stamp()', 'execute'))::text, 'true');
  perform pg_temp.chk('ACCESS', 'a person without CRM access is refused the page',
    split_part(pg_temp.as_('nobody', $q$select public.crm_board_page('hosts')::text$q$), ':', 2), '42501');
  perform pg_temp.chk('ACCESS', 'and the stamp',
    split_part(pg_temp.as_('nobody', $q$select public.crm_board_stamp()$q$), ':', 2), '42501');
  perform pg_temp.chk('ACCESS', 'the helpers and the triggers are the server''s only',
    (select coalesce(string_agg(p.proname, ','), 'none') from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname like 'crm\_4943\_%'
        and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))), 'none');
  perform pg_temp.chk('ACCESS', 'every new definer function pins its search_path',
    (select coalesce(string_agg(p.proname, ','), 'none') from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef
        and (p.proname like 'crm\_4943\_%' or p.proname in ('crm_board_page', 'crm_board_stamp', 'crm_board_list'))
        and not coalesce(array_to_string(p.proconfig, ',') like '%search_path%', false)), 'none');
  perform pg_temp.chk('ACCESS', 'the change log answers no client',
    (has_table_privilege('authenticated', 'public.crm_4943_board_changes', 'select') or has_table_privilege('anon', 'public.crm_4943_board_changes', 'select'))::text, 'false');
  perform pg_temp.chk('ACCESS', 'the new triggers sit only on the board''s inputs, brands and place_pool (brand reach triggers untouched)',
    (select string_agg(distinct t.tgrelid::regclass::text, ',' order by t.tgrelid::regclass::text) from pg_trigger t
      where not t.tgisinternal and t.tgname like 'crm\_%4943%'),
    'brands,crm_activity,crm_record_icps,crm_record_owners,crm_record_pipelines,crm_records,crm_stages,ops_team_profiles,place_pool,seeding_cities');
  perform pg_temp.chk('ACCESS', 'the business line triggers',
    (select string_agg(t.tgrelid::regclass::text || '.' || t.tgname, ',' order by t.tgrelid::regclass::text, t.tgname) from pg_trigger t
      where not t.tgisinternal and t.tgname like 'crm\_%4943\_business\_line%'),
    'brands.crm_4943_business_line_brand_del,brands.crm_4943_business_line_brand_upd,'
    'crm_records.crm_zz_4943_business_line,place_pool.crm_4943_business_line_place_del,place_pool.crm_4943_business_line_place_upd');
end;
$t$;

-- ───────────────────────────── SIBLINGS ─────────────────────────────
do $t$
declare v jsonb; v_call uuid := gen_random_uuid();
begin
  update public.crm_calls set recording_status = 'none' where recording_status = 'pending';
  delete from public.ops_settings where key = 'storage';
  v := public.crm_calls_recordings_due(10);
  perform pg_temp.chk('SIBLINGS', 'no ceiling, nothing waiting: nothing stored, no storage sum',
    concat_ws('|', v->>'may_store', v->>'why_not', coalesce(v->>'used_bytes', 'null'), v->>'calls'), 'false|no_ceiling|null|[]');
  insert into public.ops_settings (key, value, updated_by) values ('storage', '{"recording_ceiling_bytes": "1"}'::jsonb, 'a24943@usemingla.com')
    on conflict (key) do update set value = excluded.value;
  v := public.crm_calls_recordings_due(10);
  perform pg_temp.chk('SIBLINGS', 'a ceiling, nothing waiting: no storage sum, nothing to store',
    concat_ws('|', coalesce(v->>'used_bytes', 'null'), v->>'calls'), 'null|[]');
  insert into public.crm_calls (id, provider, provider_call_id, direction, started_at, answered, recording_status, recording_ref)
  values (v_call, 'pressone', 'a24943-call-1', 'outbound', now(), true, 'pending', 'ref-a24943');
  update public.ops_settings set value = '{"recording_ceiling_bytes": "999999999999999"}'::jsonb where key = 'storage';
  v := public.crm_calls_recordings_due(10);
  perform pg_temp.chk('SIBLINGS', 'a call waiting under the ceiling: summed, may store, the call listed',
    concat_ws('|', (v->>'used_bytes' is not null)::text, v->>'may_store', coalesce(v->>'why_not', 'null'), v->'calls'->0->>'call_id'),
    'true|true|null|' || v_call::text);
  update public.ops_settings set value = '{"recording_ceiling_bytes": "0"}'::jsonb where key = 'storage';
  v := public.crm_calls_recordings_due(10);
  perform pg_temp.chk('SIBLINGS', 'a call waiting over the ceiling: held',
    concat_ws('|', v->>'may_store', v->>'why_not'), 'false|over_ceiling');

  -- Two cards sharing an email are a duplicate pair (#4847 M27 pairs on identifiers, accounts or a similar name;
  -- a shared brand alone no longer pairs); touches on one of them.
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  select pg_temp.id(k), 'email', 'same.a24943@test.local', public.crm_ident_key('email', 'same.a24943@test.local'), 'a24943@usemingla.com'
    from unnest(array['tie6', 'tie7']) k;
  update public.crm_records set brand_id = pg_temp.id('brand_lantern'), updated_at = updated_at where id = pg_temp.id('tie7');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction) values
    (pg_temp.id('tie7'), 'touch', 'tao.a24943@test.local', 'whatsapp', 'outbound'),
    (pg_temp.id('tie7'), 'touch', 'tao.a24943@test.local', 'email', 'outbound');
  v := pg_temp.as_('tao', $q$select public.crm_duplicate_pairs('hosts')::text$q$)::jsonb;
  perform pg_temp.chk('SIBLINGS', 'duplicate pairs exist in the fixture', (jsonb_array_length(v->'pairs') >= 1)::text, 'true');
  perform pg_temp.chk('SIBLINGS', 'duplicate pairs equal the M27 body, touch counts included', (v->'pairs' = pg_temp.old_pairs('hosts'))::text, 'true');
  perform pg_temp.chk('SIBLINGS', 'the pair envelope keeps its keys',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k), 'pairs,pipeline,total,truncated');
end;
$t$;

-- ───────────────────────────── CRON ─────────────────────────────
-- The hourly compaction job exists with its intended schedule and command (the migration schedules it only in the
-- database pg_cron reads, so the check applies only there).
do $t$
begin
  if to_regclass('cron.job') is not null
     and current_database() = coalesce(current_setting('cron.database_name', true), 'postgres') then
    perform pg_temp.chk('CRON', 'the compaction job is scheduled once',
      (select count(*)::text from cron.job where jobname = 'issue_4943_crm_board_changes_compact'), '1');
    perform pg_temp.chk('CRON', 'the compaction job runs at minute 17 of every hour',
      (select schedule from cron.job where jobname = 'issue_4943_crm_board_changes_compact'), '17 * * * *');
    perform pg_temp.chk('CRON', 'the compaction job calls the compaction function',
      (select command from cron.job where jobname = 'issue_4943_crm_board_changes_compact'),
      'SELECT public.crm_4943_board_changes_compact()');
  else
    raise notice 'CRON: pg_cron not scheduled in this database; cron job not checked';
  end if;
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 40 then raise exception 'ISSUE-4943 CRM BOARD FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4943 CRM BOARD FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4943 CRM BOARD PASS: % checks', v_n;
end;
$t$;

rollback;
