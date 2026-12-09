-- Issue #4820 (main spec §7, SC-9): implementor suite for
-- 20290108004820_issue_4820_booking_horizon.sql on the fully replayed PG17
-- schema. Everything is rolled back.
--
--   AT180    after the migration all three schedulers read 180 days ahead
--            and 120 open days.
--   KEPT     host-demo keeps its booker_window and daily_cap_minutes; the
--            other keys (weekdays, hours, notice) are unchanged.
--   AGAIN    running the migration's UPDATE a second time changes 0 rows.
--   CHECK    the table CHECK still refuses lookahead_days 181 and
--            max_open_days 121 (the CHECK is not touched).
--
-- FAILS-ON-REVERT: without the migration host-demo reads 14/31 and the
-- others 45/31, so AT180 fails.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 600), '<null>'), coalesce(p_want, '<null>')));
$fn$;
create function pg_temp.err(p_sql text) returns text
language plpgsql as $fn$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return 'ERR:' || sqlstate;
end;
$fn$;

do $t$
declare v_rows integer;
begin
  perform pg_temp.chk('AT180', 'host-demo, creator-call and local-call are at 180/120',
    (select string_agg(key || '=' || (availability->>'lookahead_days') || '/' || (availability->>'max_open_days'), ',' order by key)
       from public.booking_scheduler_profiles where key in ('host-demo', 'creator-call', 'local-call')),
    'creator-call=180/120,host-demo=180/120,local-call=180/120');
  perform pg_temp.chk('KEPT', 'host-demo keeps its booker window (11:00-20:00) and 4-hour cap',
    (select (availability->'booker_window')::text || '|' || (availability->>'daily_cap_minutes')
       from public.booking_scheduler_profiles where key = 'host-demo'),
    '{"end_minute": 1200, "start_minute": 660}|240');
  perform pg_temp.chk('KEPT', 'weekdays, hours and notice are unchanged on all three',
    (select count(*)::text from public.booking_scheduler_profiles
      where key in ('host-demo', 'creator-call', 'local-call')
        and availability->'weekdays' = '[1,2,3,4,5]'::jsonb
        and (availability->>'start_minute')::int = 300 and (availability->>'end_minute')::int = 1200
        and (availability->>'min_notice_minutes')::int = 720), '3');
  perform pg_temp.chk('KEPT', 'creator-call and local-call still have no booker window and no cap',
    (select count(*)::text from public.booking_scheduler_profiles
      where key in ('creator-call', 'local-call') and not availability ? 'booker_window' and not availability ? 'daily_cap_minutes'), '2');

  -- The migration's own UPDATE, run again.
  UPDATE public.booking_scheduler_profiles
     SET availability = availability || '{"lookahead_days":180,"max_open_days":120}'::jsonb,
         updated_at = now()
   WHERE key IN ('host-demo','creator-call','local-call')
     AND (availability->'lookahead_days' IS DISTINCT FROM '180'::jsonb
       OR availability->'max_open_days'  IS DISTINCT FROM '120'::jsonb);
  get diagnostics v_rows = row_count;
  perform pg_temp.chk('AGAIN', 'a second run updates 0 rows', v_rows::text, '0');

  perform pg_temp.chk('CHECK', 'lookahead_days 181 is refused by the table CHECK',
    pg_temp.err($q$update public.booking_scheduler_profiles set availability = availability || '{"lookahead_days":181}' where key = 'host-demo'$q$),
    'ERR:23514');
  perform pg_temp.chk('CHECK', 'max_open_days 121 is refused by the table CHECK',
    pg_temp.err($q$update public.booking_scheduler_profiles set availability = availability || '{"max_open_days":121}' where key = 'host-demo'$q$),
    'ERR:23514');
end;
$t$;

do $r$
declare r record; v_fail integer := 0; v_all integer := 0;
begin
  for r in select * from tx_results order by seq loop
    v_all := v_all + 1;
    if r.ok then raise notice 'PASS % %', r.test, r.label;
    else v_fail := v_fail + 1; raise notice 'FAIL % % (%)', r.test, r.label, coalesce(r.detail, ''); end if;
  end loop;
  if v_all < 7 then raise exception '#4820 horizon recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4820 horizon: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4820 horizon: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
