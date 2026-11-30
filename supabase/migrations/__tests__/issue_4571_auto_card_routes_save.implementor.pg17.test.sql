-- MINGLA-INVARIANT: I-4571-AUTO-ROUTES-CHECK-CHANGED-ONLY | issue #4571 | ops_setting_set('auto_card_routes') checks the card (exists, not removed, at most one level down) only on routes whose value is new or changed against the stored setting, and on the fallback only when it changes; format checks and the owner-or-admin, never-an-agent rule apply to every save.
-- Issue #4571 automatic cards save -- implementor suite for
-- 20281217004571_issue_4571_auto_card_routes_save.sql on the fully replayed
-- PG17 schema. Everything is rolled back.
--
--   KEEP     with stored routes and a stored fallback pointing at removed
--            cards, the owner and an admin can change a different route
--            (and drop one) and the change is stored; the untouched routes
--            and fallback are kept as they were; the change is logged.
--   CHANGED  a changed or new route to a removed card, to a card two levels
--            down or to a card that does not exist is refused, and nothing
--            is stored.
--   FALLBACK changing the fallback to a removed card or a card two levels
--            down is refused; keeping a removed fallback is allowed;
--            changing it to a good card or to nobody is allowed; setting it
--            back from nobody to a removed card is refused.
--   FORMAT   bad key, non-uuid value, wrong fallback type, extra top-level
--            key and more than 60 routes are still refused, even when every
--            route is unchanged.
--   WHO      an agent (signed in as the owner) and a teammate who is not
--            owner or admin are refused; the function keeps SECURITY
--            DEFINER, its search_path and its grants.
--
-- FAILS-ON-REVERT: on origin/main (the #4398 body) the KEEP saves are refused
-- with invalid_setting because the stored routes point at removed cards.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '45710000-0000-4000-c000-000000000001', 'seth.r4571@test.local'),
  ('tao',  '45710000-0000-4000-c000-000000000002', 'tao.r4571@test.local'),
  ('abi',  '45710000-0000-4000-c000-000000000003', 'abi.r4571@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values
  ('seth.r4571@test.local', 'owner', 'active', now()), ('abi.r4571@test.local', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who not in ('seth', 'abi');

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
    set constraints ops_4571_card_people_people, ops_4571_card_people_cards immediate;
    set constraints ops_4571_card_people_people, ops_4571_card_people_cards deferred;
    reset role;
    return v_out;
  exception when others then
    set constraints ops_4571_card_people_people, ops_4571_card_people_cards deferred;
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
  values (gen_random_uuid(), v_email, v_id, 'claude', 'close_work', pg_current_xact_id(), clock_timestamp());
  return pg_temp.as_(p_who, p_sql);
end;
$fn$;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 500), '<null>'), coalesce(p_want, '<null>')));
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_pattern text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false),
          format('got %s, want like %s', coalesce(left(p_got, 500), '<null>'), p_pattern));
$fn$;
create function pg_temp.keep(p_k text, p_id uuid) returns uuid
language sql as $fn$ insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id $fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.email(p_who text) returns text language sql as $fn$ select email from tx_people where who = p_who $fn$;
create function pg_temp.rk() returns text language sql as $fn$ select 'r4571-' || md5(random()::text || clock_timestamp()::text) $fn$;
create function pg_temp.add(p_k text, p_title text, p_owner text, p_watcher text, p_parent text default null) returns text
language plpgsql as $fn$
declare v text; v_item jsonb;
begin
  v_item := jsonb_build_object('title', p_title, 'instructions', 'Do the work carefully and say what changed.',
    'done_means', 'It is done and checked.', 'due_on', (now() at time zone 'UTC')::date + 3,
    'owners', jsonb_build_array(pg_temp.email(p_owner)), 'watchers', jsonb_build_array(pg_temp.email(p_watcher)));
  if p_parent is not null then v_item := v_item || jsonb_build_object('parent', pg_temp.id(p_parent)); end if;
  v := pg_temp.person('seth', format('select public.ops_work_add(%L::jsonb, %L)::text', jsonb_build_array(v_item), pg_temp.rk()));
  if v not like 'ERR:%' and (v::jsonb)->'results'->0->>'status' = 'added' then
    perform pg_temp.keep(p_k, ((v::jsonb)->'results'->0->'card'->>'id')::uuid);
  end if;
  return v;
end;
$fn$;
-- A call's result as jsonb, or null when it was refused.
create function pg_temp.j(p_v text) returns jsonb
language sql as $fn$ select case when p_v like 'ERR:%' then null else p_v::jsonb end $fn$;
-- The stored routes setting.
create function pg_temp.stored() returns jsonb
language sql as $fn$ select value from public.ops_settings where key = 'auto_card_routes' $fn$;
-- Saves the routes setting as p_who (a person, or an agent with p_agent).
create function pg_temp.save(p_who text, p_value jsonb, p_agent boolean default false) returns text
language plpgsql as $fn$
declare v_sql text := format('select public.ops_setting_set(%L, %L::jsonb)::text', 'auto_card_routes', p_value);
begin
  if p_agent then return pg_temp.agent(p_who, v_sql); end if;
  return pg_temp.person(p_who, v_sql);
end;
$fn$;
-- A routes value from (kind, card key) pairs and a fallback card key (or null).
create function pg_temp.routes(p_pairs text[], p_fallback text) returns jsonb
language sql as $fn$
  select jsonb_build_object(
    'routes', coalesce((select jsonb_object_agg(p_pairs[i], to_jsonb(pg_temp.id(p_pairs[i + 1])::text))
                          from generate_series(1, coalesce(array_length(p_pairs, 1), 0), 2) i), '{}'::jsonb),
    'fallback', case when p_fallback is null then 'null'::jsonb else to_jsonb(pg_temp.id(p_fallback)::text) end)
$fn$;

-- ───────────────────────────── SETUP ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.add('M',  'R4571 Automatic cards main task', 'tao', 'seth');
  v := pg_temp.add('G',  'R4571 Release records group', 'tao', 'seth', 'M');
  v := pg_temp.add('G2', 'R4571 A card two levels down', 'tao', 'seth', 'G');
  v := pg_temp.add('X',  'R4571 Old main task that will be removed', 'tao', 'seth');
  v := pg_temp.add('XF', 'R4571 Old fallback that will be removed', 'tao', 'seth');
  v := pg_temp.add('K',  'R4571 Asks main task', 'abi', 'seth');
  v := pg_temp.add('F',  'R4571 New fallback main task', 'tao', 'abi');
  perform pg_temp.chk('SETUP', 'seven cards on the board', (select count(*)::text from tx_ids), '7');
  perform pg_temp.chk('SETUP', 'M, G and G2 sit at depth 0, 1 and 2',
    (select string_agg(depth::text, ',' order by depth) from public.ops_work_cards where id in (pg_temp.id('M'), pg_temp.id('G'), pg_temp.id('G2'))), '0,1,2');
  -- Stored as production holds it: routes that point at cards which were
  -- removed after they were routed.
  update public.ops_settings set value = pg_temp.routes(array['ask', 'X', 'golive', 'X', 'eng_release', 'G', 'brand_pick', 'X'], 'XF')
   where key = 'auto_card_routes';
  update public.ops_work_cards set archived_at = now(), archived_by = 'seth.r4571@test.local', archive_reason = 'Test: put away.'
   where id in (pg_temp.id('X'), pg_temp.id('XF'));
  perform pg_temp.chk('SETUP', 'X and XF are removed',
    (select count(*)::text from public.ops_work_cards where id in (pg_temp.id('X'), pg_temp.id('XF')) and archived_at is not null), '2');
  perform pg_temp.chk('SETUP', 'three stored routes and the stored fallback point at removed cards',
    (select count(*)::text from jsonb_each_text(pg_temp.stored()->'routes') e where e.value::uuid = pg_temp.id('X'))
      || '/' || (pg_temp.stored()->>'fallback' = pg_temp.id('XF')::text)::text, '3/true');
end;
$t$;

-- ───────────────────────────── KEEP ─────────────────────────────
do $t$
declare v text; v_log_before bigint;
begin
  select count(*) into v_log_before from public.ops_agent_log where action = 'setting_changed' and detail->>'key' = 'auto_card_routes';
  -- The owner points one route at a good card; the others are untouched.
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'X', 'eng_release', 'G', 'brand_pick', 'X'], 'XF'));
  perform pg_temp.chk('KEEP', 'the owner changes one route while others point at removed cards', left(v, 4), '{"se');
  perform pg_temp.chk('KEEP', 'the changed route is stored', pg_temp.stored()->'routes'->>'ask', pg_temp.id('K')::text);
  perform pg_temp.chk('KEEP', 'the untouched routes to the removed card are kept',
    (pg_temp.stored()->'routes'->>'golive') || '/' || (pg_temp.stored()->'routes'->>'brand_pick'), pg_temp.id('X')::text || '/' || pg_temp.id('X')::text);
  perform pg_temp.chk('KEEP', 'the untouched removed fallback is kept', pg_temp.stored()->>'fallback', pg_temp.id('XF')::text);
  perform pg_temp.chk('KEEP', 'Settings shows the new route open and the untouched one nowhere to go',
    (select string_agg(r->>'kind' || ':' || coalesce(r->>'state', '<null>'), ',' order by r->>'kind')
       from jsonb_array_elements(pg_temp.j(v)->'settings'->'auto_card_routes'->'routes') r where r->>'kind' in ('ask', 'golive')),
    'ask:open,golive:nowhere');
  -- An admin points another route at a good card.
  v := pg_temp.save('abi', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], 'XF'));
  perform pg_temp.chk('KEEP', 'an admin changes another route the same way', left(v, 4), '{"se');
  perform pg_temp.chk('KEEP', 'the admin''s change is stored', pg_temp.stored()->'routes'->>'golive', pg_temp.id('M')::text);
  -- Dropping a route that points at a removed card.
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G'], 'XF'));
  perform pg_temp.chk('KEEP', 'dropping a route is allowed', left(v, 4), '{"se');
  perform pg_temp.chk('KEEP', 'the dropped route is gone and three remain',
    ((pg_temp.stored()->'routes') ? 'brand_pick')::text || '/' || (select count(*)::text from jsonb_object_keys(pg_temp.stored()->'routes')), 'false/3');
  -- Saving exactly what is stored, with a removed fallback, is allowed.
  v := pg_temp.save('seth', pg_temp.stored());
  perform pg_temp.chk('KEEP', 'saving the stored value unchanged is allowed', left(v, 4), '{"se');
  perform pg_temp.chk('KEEP', 'each save is in the log with before and after',
    (select (count(*) - v_log_before)::text || '/' || bool_and(detail ? 'before' and detail ? 'after')::text
       from public.ops_agent_log where action = 'setting_changed' and detail->>'key' = 'auto_card_routes'), '4/true');
end;
$t$;

-- ───────────────────────────── CHANGED ─────────────────────────────
do $t$
declare v text; v_before jsonb;
begin
  -- Put one removed-card route back in the stored value to keep it in play.
  update public.ops_settings set value = jsonb_set(value, '{routes,brand_pick}', to_jsonb(pg_temp.id('X')::text)) where key = 'auto_card_routes';
  v_before := pg_temp.stored();
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'X', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], 'XF'));
  perform pg_temp.lk('CHANGED', 'changing a route to a removed card is refused', v, 'ERR:22023:invalid_setting: A route goes to a card%');
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X', 'new_kind', 'X'], 'XF'));
  perform pg_temp.lk('CHANGED', 'a new route to a removed card is refused', v, 'ERR:22023:invalid_setting: A route goes to a card%');
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'G2', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], 'XF'));
  perform pg_temp.lk('CHANGED', 'changing a route to a card two levels down is refused', v, 'ERR:22023:invalid_setting: A route goes to a card%');
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X', 'new_kind', 'G2'], 'XF'));
  perform pg_temp.lk('CHANGED', 'a new route to a card two levels down is refused', v, 'ERR:22023:invalid_setting: A route goes to a card%');
  v := pg_temp.save('seth', jsonb_set(pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], 'XF'),
         '{routes,ask}', to_jsonb(gen_random_uuid()::text)));
  perform pg_temp.lk('CHANGED', 'changing a route to a card that does not exist is refused', v, 'ERR:22023:invalid_setting: A route goes to a card%');
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'X', 'eng_release', 'G', 'brand_pick', 'K'], 'XF'));
  perform pg_temp.lk('CHANGED', 'one good change does not carry a bad change in the same save', v, 'ERR:22023:invalid_setting:%');
  perform pg_temp.chk('CHANGED', 'nothing refused was stored', (pg_temp.stored() = v_before)::text, 'true');
end;
$t$;

-- ───────────────────────────── FALLBACK ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], 'X'));
  perform pg_temp.lk('FALLBACK', 'changing the fallback to a removed card is refused', v, 'ERR:22023:invalid_setting: A route goes to a card%');
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], 'G2'));
  perform pg_temp.lk('FALLBACK', 'changing the fallback to a card two levels down is refused', v, 'ERR:22023:invalid_setting: A route goes to a card%');
  perform pg_temp.chk('FALLBACK', 'the removed fallback is still stored', pg_temp.stored()->>'fallback', pg_temp.id('XF')::text);
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], 'XF'));
  perform pg_temp.chk('FALLBACK', 'keeping a removed fallback unchanged is allowed', left(v, 4), '{"se');
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], 'F'));
  perform pg_temp.chk('FALLBACK', 'changing the fallback to a good card is allowed', left(v, 4), '{"se');
  perform pg_temp.chk('FALLBACK', 'the new fallback is stored', pg_temp.stored()->>'fallback', pg_temp.id('F')::text);
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], null));
  perform pg_temp.chk('FALLBACK', 'clearing the fallback is allowed', left(v, 4) || '/' || jsonb_typeof(pg_temp.stored()->'fallback'), '{"se/null');
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'K', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], 'XF'));
  perform pg_temp.lk('FALLBACK', 'setting a cleared fallback back to a removed card is refused', v, 'ERR:22023:invalid_setting: A route goes to a card%');
  v := pg_temp.save('seth', jsonb_build_object('routes', pg_temp.stored()->'routes'));
  perform pg_temp.chk('FALLBACK', 'leaving the fallback out stores nobody', left(v, 4) || '/' || jsonb_typeof(pg_temp.stored()->'fallback'), '{"se/null');
end;
$t$;

-- ───────────────────────────── FORMAT ─────────────────────────────
do $t$
declare v text; v_routes jsonb := pg_temp.stored()->'routes'; v_before jsonb := pg_temp.stored();
begin
  v := pg_temp.save('seth', jsonb_build_object('routes', v_routes || jsonb_build_object('Bad-Key', pg_temp.id('K')), 'fallback', null));
  perform pg_temp.lk('FORMAT', 'a key outside the pattern is refused', v, 'ERR:22023:invalid_setting: A route goes to a card%');
  v := pg_temp.save('seth', jsonb_build_object('routes', v_routes || jsonb_build_object('ask', 'not-a-uuid'), 'fallback', null));
  perform pg_temp.lk('FORMAT', 'a value that is not a card id is refused', v, 'ERR:22023:invalid_setting:%');
  v := pg_temp.save('seth', jsonb_build_object('routes', v_routes || jsonb_build_object('ask', 5), 'fallback', null));
  perform pg_temp.lk('FORMAT', 'a value that is not text is refused', v, 'ERR:22023:invalid_setting:%');
  v := pg_temp.save('seth', jsonb_build_object('routes', v_routes, 'fallback', 5));
  perform pg_temp.lk('FORMAT', 'a fallback that is not text or nobody is refused', v, 'ERR:22023:invalid_setting: Send routes as%');
  v := pg_temp.save('seth', jsonb_build_object('routes', v_routes, 'fallback', 'not-a-uuid'));
  perform pg_temp.lk('FORMAT', 'a fallback that is not a card id is refused', v, 'ERR:22023:invalid_setting:%');
  v := pg_temp.save('seth', jsonb_build_object('routes', v_routes, 'fallback', null, 'extra', true));
  perform pg_temp.lk('FORMAT', 'an extra top-level key is refused', v, 'ERR:22023:invalid_setting: Send routes as%');
  v := pg_temp.save('seth', jsonb_build_object('routes', '[]'::jsonb, 'fallback', null));
  perform pg_temp.lk('FORMAT', 'routes that are not an object are refused', v, 'ERR:22023:invalid_setting: Send routes as%');
  v := pg_temp.save('seth', jsonb_build_object('routes',
         (select jsonb_object_agg('kind_' || chr(96 + (g / 26) + 1) || chr(96 + (g % 26) + 1), pg_temp.id('K')::text) from generate_series(0, 60) g), 'fallback', null));
  perform pg_temp.lk('FORMAT', 'more than 60 routes are refused', v, 'ERR:22023:invalid_setting: Send routes as%');
  -- 60 routes to a good card is still allowed.
  v := pg_temp.save('seth', jsonb_build_object('routes',
         (select jsonb_object_agg('kind_' || chr(96 + (g / 26) + 1) || chr(96 + (g % 26) + 1), pg_temp.id('K')::text) from generate_series(0, 59) g), 'fallback', null));
  perform pg_temp.chk('FORMAT', 'exactly 60 routes to good cards are allowed', left(v, 4), '{"se');
  update public.ops_settings set value = v_before where key = 'auto_card_routes';
end;
$t$;

-- ───────────────────────────── WHO ─────────────────────────────
do $t$
declare v text; v_before jsonb := pg_temp.stored(); v_fn regprocedure := 'public.ops_setting_set(text,jsonb)'::regprocedure;
begin
  v := pg_temp.save('seth', pg_temp.routes(array['ask', 'M', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], null), true);
  perform pg_temp.lk('WHO', 'an agent signed in as the owner is refused', v, 'ERR:42501:forbidden:%');
  v := pg_temp.save('tao', pg_temp.routes(array['ask', 'M', 'golive', 'M', 'eng_release', 'G', 'brand_pick', 'X'], null));
  perform pg_temp.lk('WHO', 'a teammate who is not owner or admin is refused', v, 'ERR:42501:forbidden:%');
  v := pg_temp.save('tao', v_before);
  perform pg_temp.lk('WHO', 'the teammate is refused even saving the stored value', v, 'ERR:42501:forbidden:%');
  perform pg_temp.chk('WHO', 'nothing refused was stored', (pg_temp.stored() = v_before)::text, 'true');
  perform pg_temp.chk('WHO', 'the function is SECURITY DEFINER with the same search_path',
    (select prosecdef::text || '/' || array_to_string(proconfig, ',') from pg_proc where oid = v_fn), 'true/search_path=pg_catalog, pg_temp');
  perform pg_temp.chk('WHO', 'authenticated may call it, anon may not',
    has_function_privilege('authenticated', v_fn, 'execute')::text || '/' || has_function_privilege('anon', v_fn, 'execute')::text, 'true/false');
  perform pg_temp.chk('WHO', 'other switches are still the owner''s only',
    left(pg_temp.person('abi', 'select public.ops_setting_set(''auto_steps'', ''true''::jsonb)::text'), 10), 'ERR:42501:');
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
  if v_all < 45 then raise exception '#4571 auto card routes save recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4571 auto card routes save: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4571 auto card routes save: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
