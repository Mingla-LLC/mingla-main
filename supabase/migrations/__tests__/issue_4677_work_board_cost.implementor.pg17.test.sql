-- MINGLA-INVARIANT: I-OPS-BOARD-FIXED-TABLE-PASSES | issue #4677 | ops_cards_json reads ops_work_cards and ops_work_people a fixed number of times per call, whatever plan the planner picks (never once per card).
-- Issue #4677 -- implementor suite for 20281225004677_issue_4677_work_board_cost.sql
-- (the #4701 cost regression), on the fully replayed PG17 schema. Everything
-- is rolled back.
--
-- Why: on main 7bf23789e2 the #4706 COST check in issue_4423_w2_ops_rpc_parity
-- read 113,369 card and people rows for a 300-card board (about 117 passes
-- over 964 rows). Earlier suites in the lane had left ops_work_cards and
-- ops_work_people with vacuumed-empty statistics (reltuples 0); the
-- planner then joined the page's cards and their parents (ops_cards_json's
-- "LEFT JOIN ops_work_cards pc") as a full scan of the card table once per
-- card. Which statistics a lane leaves behind depends on the suites that ran
-- first, so this suite does not rely on them: it leaves the planner only
-- nested loops over sequential scans, the shape of that plan.
--
--   PLAN    hash and merge joins, index scans and Materialize off, generic plan.
--   COST    300 cards (30 of them with two subtasks each, so the parent
--           lookup runs) read at most 20 passes over the two tables' rows,
--           for shape board and shape full.
--   PARITY  shape full still equals ops_card_json per card for every card.
--
-- FAILS-ON-REVERT: with ops_cards_json put back to its 20281130024571 body
-- both COST read checks fail (proved locally: board 119,700 and full 120,060
-- rows read for 1,080 rows, about 111 passes, the CI failure's size); with
-- 20281225004677 they read 2,880 and 3,240 (under 3 passes).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 400), '<null>'), coalesce(left(p_want, 400), '<null>')));
$fn$;
create function pg_temp.rows_read() returns bigint language sql as $fn$
  select coalesce(sum(seq_tup_read), 0)::bigint + coalesce(sum(idx_tup_fetch), 0)::bigint
    from pg_stat_xact_user_tables where schemaname = 'public' and relname in ('ops_work_cards', 'ops_work_people')
$fn$;

-- ───────────────────────────── fixture ─────────────────────────────
create temp table tx_cards (id uuid primary key, ord integer not null) on commit drop;
do $t$
declare v_todo uuid := public.ops_status_default('todo'); v_sprint uuid;
begin
  insert into public.ops_sprints (starts_on) values (public.ops_monday(current_date)) on conflict (starts_on) do nothing;
  select id into v_sprint from public.ops_sprints where starts_on = public.ops_monday(current_date);
  set local session_replication_role = replica;
  insert into public.ops_work_cards (title, instructions, done_means, status, status_id, due_on, due_source, sprint_id, created_by, updated_by)
  select 'W4677 cost ' || g, 'Card ' || g || ' for the #4677 cost check.', 'It is done and checked.', 'todo', v_todo,
         current_date + g % 9, 'explicit', v_sprint, 'own.w4677@test.local', 'own.w4677@test.local'
    from generate_series(1, 300) g;
  insert into public.ops_work_cards (title, instructions, done_means, status, status_id, due_on, due_source, sprint_id, created_by, updated_by,
                                     parent_id, depth, position)
  select 'W4677 cost sub ' || w.number || '.' || s, 'Subtask ' || s || ' of a #4677 cost card.', 'It is done and checked.', 'todo', v_todo,
         current_date, 'explicit', v_sprint, 'own.w4677@test.local', 'own.w4677@test.local', w.id, 1, s
    from public.ops_work_cards w cross join generate_series(1, 2) s
   where w.title like 'W4677 cost %' and w.title not like 'W4677 cost sub %' and w.number % 10 = 0;
  insert into public.ops_work_people (card_id, email, role, added_by)
  select w.id, (array['own.w4677@test.local', 'two.w4677@test.local'])[1 + w.number % 2], 'owner', 'system@usemingla.com'
    from public.ops_work_cards w where w.title like 'W4677 cost %'
  union all
  select w.id, 'watch.w4677@test.local', 'watcher', 'system@usemingla.com'
    from public.ops_work_cards w where w.title like 'W4677 cost %';
  set local session_replication_role = origin;
  -- 300 top-level cards first, then their 60 subtasks (each after its parent's page).
  insert into tx_cards
  select w.id, row_number() over (order by w.parent_id nulls first, w.number)::integer
    from public.ops_work_cards w where w.title like 'W4677 cost %';
end;
$t$;

-- ───────────────────────────── PLAN ─────────────────────────────
-- The worst plan the planner can be pushed to by bad statistics: nested
-- loops over sequential scans only, never buffered (no Materialize) (in the failing CI run, vacuumed-empty
-- statistics gave it nested loops over full index scans of the card table).
-- A body that joins ops_work_cards (or an un-materialized aggregate of it)
-- as the inner side of a join then reads the table once per card; a body that
-- reads each table by id list once, into MATERIALIZED CTEs, does not.
set local enable_hashjoin = off;
set local enable_mergejoin = off;
set local enable_indexscan = off;
set local enable_indexonlyscan = off;
set local enable_bitmapscan = off;
set local enable_material = off;
set local plan_cache_mode = force_generic_plan;
select pg_temp.chk('PLAN', 'only nested loops over sequential scans are left to the planner',
  current_setting('enable_hashjoin') || current_setting('enable_mergejoin') || current_setting('enable_indexscan')
    || current_setting('enable_bitmapscan') || current_setting('enable_material'), 'offoffoffoffoff');

-- ───────────────────────────── COST and PARITY ─────────────────────────────
do $t$
declare v_ids uuid[]; v_rows bigint; v_r0 bigint; v jsonb; v_shape text; a jsonb;
begin
  v_ids := array(select id from tx_cards order by ord);
  perform pg_temp.chk('COST', 'the fixture has 360 cards, 60 of them subtasks',
    cardinality(v_ids)::text || '/' || (select count(*) from public.ops_work_cards w where w.id = any (v_ids) and w.parent_id is not null)::text, '360/60');
  select (select count(*) from public.ops_work_cards) + (select count(*) from public.ops_work_people) into v_rows;
  foreach v_shape in array array['board', 'full'] loop
    v_r0 := pg_temp.rows_read();
    v := public.ops_cards_json(v_ids, current_date, v_shape);
    v_r0 := pg_temp.rows_read() - v_r0;
    perform pg_temp.chk('COST', format('shape %s returns every card', v_shape), jsonb_array_length(v)::text, '360');
    perform pg_temp.chk('COST', format('shape %s read %s card and people rows, at most 20 passes over the %s rows there', v_shape, v_r0, v_rows),
      (v_r0 <= 20 * v_rows)::text, 'true');
    perform pg_temp.chk('COST', format('shape %s: each subtask names its parent', v_shape),
      (select count(*) from jsonb_array_elements(v) c where c->'parent'->>'id' is not null)::text, '60');
  end loop;
  a := (select jsonb_agg(public.ops_card_json(w, current_date) order by t.ord) from tx_cards t join public.ops_work_cards w on w.id = t.id);
  perform pg_temp.chk('PARITY', 'shape full equals ops_card_json per card for all 360 cards', (a = v)::text, 'true');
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
  if v_all < 9 then raise exception '#4677 work board cost recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4677 work board cost: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4677 work board cost: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
