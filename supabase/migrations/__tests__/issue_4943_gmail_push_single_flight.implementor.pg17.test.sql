-- Issue #4943: Gmail push single flight -- implementor suite for 20290305504943_issue_4943_gmail_push_single_flight.
-- Everything rolls back.
--
-- MINGLA-INVARIANT: I-GMAIL-PUSH-SINGLE-FLIGHT | issue #4943 | at most one Gmail push sync runs per mailbox; a
--   notification that arrives while one runs (or during the back-off after a failure) is recorded as pending and
--   gets exactly one more pass; a failure is kept on the mailbox with a doubling back-off capped at 60 minutes; the
--   history id never moves backwards; a lease that is lost writes nothing.
--
-- FAILS-ON-REVERT: without the migration gmail_push_claim / gmail_push_finish and the push_* columns do not exist.

\set ON_ERROR_STOP on
begin;

insert into public.gmail_sync_state (mailbox, enabled, history_id) values
  ('g4943-a@usemingla.com', true, '100'),
  ('g4943-off@usemingla.com', false, '100');

create temp table t_tok (k text primary key, v uuid) on commit drop;

-- S1: the first claim takes the lease; a second claim while it is held only marks the mailbox pending.
do $s1$
declare r jsonb; r2 jsonb; s public.gmail_sync_state;
begin
  r := public.gmail_push_claim('G4943-A@usemingla.com ');
  if r->>'state' <> 'run' then raise exception 'S1 FAIL: first claim answered %', r; end if;
  if r->>'history_id' is distinct from '100' then raise exception 'S1 FAIL: claim history_id %', r->>'history_id'; end if;
  if (r->>'token') is null then raise exception 'S1 FAIL: no lease token'; end if;
  insert into t_tok values ('a1', (r->>'token')::uuid);
  select * into s from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com';
  if s.push_lease_token is distinct from (r->>'token')::uuid then raise exception 'S1 FAIL: lease token not stored'; end if;
  if s.push_lease_until is distinct from now() + interval '5 minutes' then raise exception 'S1 FAIL: lease until %', s.push_lease_until; end if;
  if s.push_pending then raise exception 'S1 FAIL: pending set by the lease holder'; end if;
  r2 := public.gmail_push_claim('g4943-a@usemingla.com');
  if r2->>'state' <> 'queued' then raise exception 'S1 FAIL: second claim answered %', r2; end if;
  if r2 ? 'token' then raise exception 'S1 FAIL: a queued claim got a token'; end if;
  select * into s from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com';
  if not s.push_pending then raise exception 'S1 FAIL: the queued claim did not mark pending'; end if;
  if s.push_lease_token is distinct from (r->>'token')::uuid then raise exception 'S1 FAIL: the queued claim changed the lease'; end if;
end
$s1$;

-- S2: finishing with pending set means exactly one more pass on the same lease; the next finish releases it.
do $s2$
declare t uuid := (select v from t_tok where k = 'a1'); r jsonb; s public.gmail_sync_state;
begin
  r := public.gmail_push_finish('g4943-a@usemingla.com', t, '150', null, false);
  if r->>'state' <> 'again' or r->>'history_id' <> '150' then raise exception 'S2 FAIL: finish with pending answered %', r; end if;
  select * into s from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com';
  if s.push_pending or s.push_lease_token is distinct from t or s.history_id <> '150' then
    raise exception 'S2 FAIL: after again: pending %, token %, history %', s.push_pending, s.push_lease_token, s.history_id;
  end if;
  if s.push_ok_at is distinct from now() or s.last_ok_at is distinct from now() then raise exception 'S2 FAIL: ok times not set'; end if;
  r := public.gmail_push_finish('g4943-a@usemingla.com', t, '160', null, false);
  if r->>'state' <> 'done' or (r->>'pending')::boolean then raise exception 'S2 FAIL: last finish answered %', r; end if;
  select * into s from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com';
  if s.push_lease_token is not null or s.push_lease_until is not null or s.history_id <> '160' then
    raise exception 'S2 FAIL: lease not released or history % wrong', s.history_id;
  end if;
  -- The released token is now worthless.
  r := public.gmail_push_finish('g4943-a@usemingla.com', t, '999', null, false);
  if r->>'state' <> 'lost' then raise exception 'S2 FAIL: a released token still finished: %', r; end if;
  if (select history_id from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com') <> '160' then
    raise exception 'S2 FAIL: a lost finish wrote the history id';
  end if;
end
$s2$;

-- S3: the history id never moves backwards (numeric, not text, comparison: 99 < 160 although '99' > '160').
do $s3$
declare r jsonb; t uuid;
begin
  r := public.gmail_push_claim('g4943-a@usemingla.com');
  t := (r->>'token')::uuid;
  r := public.gmail_push_finish('g4943-a@usemingla.com', t, '99', null, false);
  if r->>'state' <> 'done' then raise exception 'S3 FAIL: %', r; end if;
  if (select history_id from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com') <> '160' then
    raise exception 'S3 FAIL: history id moved back';
  end if;
  r := public.gmail_push_claim('g4943-a@usemingla.com');
  r := public.gmail_push_finish('g4943-a@usemingla.com', (r->>'token')::uuid, null, null, false);
  if (select history_id from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com') <> '160' then
    raise exception 'S3 FAIL: a NULL history id changed it';
  end if;
  begin
    r := public.gmail_push_claim('g4943-a@usemingla.com');
    perform public.gmail_push_finish('g4943-a@usemingla.com', (r->>'token')::uuid, '12a', null, false);
    raise exception 'S3 FAIL: a non-numeric history id was accepted';
  exception when others then
    if sqlerrm <> 'invalid_history_id' then raise; end if;
  end;
  -- The refused finish rolled back with its block, so the lease taken in it is gone too: release state check.
  if (select push_lease_token from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com') is not null then
    raise exception 'S3 FAIL: lease left behind by the refused block';
  end if;
end
$s3$;

-- S4: a failure keeps the work pending, releases the lease and backs off 1, 2, 4 ... minutes, capped at 60.
do $s4$
declare r jsonb; s public.gmail_sync_state; i integer; v_expect interval;
begin
  for i in 1..8 loop
    update public.gmail_sync_state set push_retry_at = null where mailbox = 'g4943-a@usemingla.com'; -- back-off passed
    r := public.gmail_push_claim('g4943-a@usemingla.com');
    if r->>'state' <> 'run' then raise exception 'S4 FAIL: claim % answered %', i, r; end if;
    r := public.gmail_push_finish('g4943-a@usemingla.com', (r->>'token')::uuid, null, 'gmail 429', false);
    if r->>'state' <> 'failed' or (r->>'failures')::int <> i then raise exception 'S4 FAIL: failure % answered %', i, r; end if;
    select * into s from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com';
    v_expect := least(interval '1 minute' * (2 ^ (i - 1)), interval '60 minutes');
    if s.push_retry_at is distinct from now() + v_expect then
      raise exception 'S4 FAIL: failure % retry at % (want now + %)', i, s.push_retry_at, v_expect;
    end if;
    if not s.push_pending or s.push_lease_token is not null or s.push_error <> 'gmail 429' then
      raise exception 'S4 FAIL: failure % state: pending %, token %, error %', i, s.push_pending, s.push_lease_token, s.push_error;
    end if;
  end loop;
  -- Inside the back-off a claim only records pending.
  r := public.gmail_push_claim('g4943-a@usemingla.com');
  if r->>'state' <> 'backoff' or (r->>'retry_at') is null then raise exception 'S4 FAIL: claim in back-off answered %', r; end if;
  if (select push_lease_token from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com') is not null then
    raise exception 'S4 FAIL: a claim in back-off took the lease';
  end if;
  -- Success after the back-off clears every failure field and the pending flag it owed.
  update public.gmail_sync_state set push_retry_at = now() - interval '1 second' where mailbox = 'g4943-a@usemingla.com';
  r := public.gmail_push_claim('g4943-a@usemingla.com');
  r := public.gmail_push_finish('g4943-a@usemingla.com', (r->>'token')::uuid, '170', null, false);
  select * into s from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com';
  if r->>'state' <> 'done' or s.push_failures <> 0 or s.push_error is not null or s.push_retry_at is not null or s.push_pending then
    raise exception 'S4 FAIL: success did not clear: %, failures %, error %, pending %', r, s.push_failures, s.push_error, s.push_pending;
  end if;
end
$s4$;

-- S5: a lease that expired is taken over with a new token; the old holder's finish is lost and writes nothing.
do $s5$
declare r jsonb; t_old uuid; t_new uuid;
begin
  r := public.gmail_push_claim('g4943-a@usemingla.com');
  t_old := (r->>'token')::uuid;
  update public.gmail_sync_state set push_lease_until = now() - interval '1 second' where mailbox = 'g4943-a@usemingla.com';
  r := public.gmail_push_claim('g4943-a@usemingla.com');
  if r->>'state' <> 'run' then raise exception 'S5 FAIL: expired lease not taken over: %', r; end if;
  t_new := (r->>'token')::uuid;
  if t_new = t_old then raise exception 'S5 FAIL: takeover reused the old token'; end if;
  r := public.gmail_push_finish('g4943-a@usemingla.com', t_old, '999', 'late failure', false);
  if r->>'state' <> 'lost' then raise exception 'S5 FAIL: old holder finished: %', r; end if;
  if exists (select 1 from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com'
               and (history_id <> '170' or push_error is not null or push_lease_token is distinct from t_new)) then
    raise exception 'S5 FAIL: the lost finish changed the row';
  end if;
  -- p_more: stopped at the time budget, so the lease is released and the mailbox stays pending.
  r := public.gmail_push_finish('g4943-a@usemingla.com', t_new, '180', null, true);
  if r->>'state' <> 'done' or not (r->>'pending')::boolean then raise exception 'S5 FAIL: p_more answered %', r; end if;
  if exists (select 1 from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com'
               and (history_id <> '180' or not push_pending or push_lease_token is not null)) then
    raise exception 'S5 FAIL: p_more state wrong';
  end if;
end
$s5$;

-- S6: a mailbox that is off, or unknown, is 'off' and nothing is written.
do $s6$
declare r jsonb;
begin
  r := public.gmail_push_claim('g4943-off@usemingla.com');
  if r->>'state' <> 'off' then raise exception 'S6 FAIL: off mailbox answered %', r; end if;
  if exists (select 1 from public.gmail_sync_state where mailbox = 'g4943-off@usemingla.com' and (push_pending or push_lease_token is not null)) then
    raise exception 'S6 FAIL: off mailbox was changed';
  end if;
  r := public.gmail_push_claim('nobody-4943@usemingla.com');
  if r->>'state' <> 'off' then raise exception 'S6 FAIL: unknown mailbox answered %', r; end if;
  begin
    perform public.gmail_push_finish('g4943-a@usemingla.com', null, null, null, false);
    raise exception 'S6 FAIL: a NULL token was accepted';
  exception when others then
    if sqlerrm <> 'invalid_token' then raise; end if;
  end;
end
$s6$;

-- S7: constraints, security shape and grants.
do $s7$
declare f regprocedure;
begin
  begin
    update public.gmail_sync_state set push_lease_token = gen_random_uuid(), push_lease_until = null where mailbox = 'g4943-a@usemingla.com';
    raise exception 'S7 FAIL: a token without an expiry was accepted';
  exception when check_violation then null;
  end;
  foreach f in array array['public.gmail_push_claim(text)'::regprocedure,
                           'public.gmail_push_finish(text,uuid,text,text,boolean,jsonb)'::regprocedure] loop
    if not exists (select 1 from pg_proc where oid = f and prosecdef and proconfig = array['search_path=""']) then
      raise exception 'S7 FAIL: % is not SECURITY DEFINER with an empty search_path', f;
    end if;
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE') then
      raise exception 'S7 FAIL: % is callable by anon or authenticated', f;
    end if;
    if not has_function_privilege('service_role', f, 'EXECUTE') then raise exception 'S7 FAIL: service_role cannot call %', f; end if;
  end loop;
  if has_function_privilege('anon', 'public.gmail_sync_admin(text,boolean)', 'EXECUTE') then
    raise exception 'S7 FAIL: gmail_sync_admin leaked to anon';
  end if;
  if position('push: ' in (select prosrc from pg_proc where oid = 'public.gmail_sync_admin(text,boolean)'::regprocedure)) = 0 then
    raise exception 'S7 FAIL: gmail_sync_admin does not show push failures';
  end if;
end
$s7$;

-- S8: a catch-up after Gmail expired the history id. While it runs the history id does not move (even if a pass
-- offers one); when its last page is read the id moves to the catch-up's id and the gap is recorded and closed.
do $s8$
declare r jsonb; t uuid; s public.gmail_sync_state; v_since timestamptz := now() - interval '10 days';
begin
  update public.gmail_sync_state set push_pending = false, push_lease_token = null, push_lease_until = null,
    push_retry_at = null where mailbox = 'g4943-a@usemingla.com';
  r := public.gmail_push_claim('g4943-a@usemingla.com');
  t := (r->>'token')::uuid;
  if r->>'push_ok_at' is null or (r ? 'catchup_history') is false then raise exception 'S8 FAIL: claim lacks catch-up fields: %', r; end if;
  r := public.gmail_push_finish('g4943-a@usemingla.com', t, '950', null, true,
         jsonb_build_object('since', v_since, 'cursor', 'p1', 'history', '900', 'gap_s', 864000, 'done', false));
  select * into s from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com';
  if s.history_id <> '180' then raise exception 'S8 FAIL: history moved to % during the catch-up', s.history_id; end if;
  if s.push_catchup_history <> '900' or s.push_catchup_cursor <> 'p1' or s.push_catchup_since <> v_since
     or s.push_gap_seconds <> 864000 or s.push_gap_closed_at is not null or not s.push_pending then
    raise exception 'S8 FAIL: catch-up progress not stored';
  end if;
  r := public.gmail_push_claim('g4943-a@usemingla.com');
  if r->>'catchup_cursor' <> 'p1' or r->>'catchup_history' <> '900' then raise exception 'S8 FAIL: claim does not resume: %', r; end if;
  t := (r->>'token')::uuid;
  r := public.gmail_push_finish('g4943-a@usemingla.com', t, null, null, false,
         jsonb_build_object('since', v_since, 'cursor', null, 'history', '900', 'gap_s', 864000, 'done', true));
  select * into s from public.gmail_sync_state where mailbox = 'g4943-a@usemingla.com';
  if s.history_id <> '900' or s.push_catchup_history is not null or s.push_catchup_cursor is not null
     or s.push_gap_closed_at is distinct from now() or s.push_gap_since <> v_since then
    raise exception 'S8 FAIL: done catch-up: history %, closed %', s.history_id, s.push_gap_closed_at;
  end if;
  begin
    r := public.gmail_push_claim('g4943-a@usemingla.com');
    perform public.gmail_push_finish('g4943-a@usemingla.com', (r->>'token')::uuid, null, null, false, '{"since":"2029-01-01"}'::jsonb);
    raise exception 'S8 FAIL: an incomplete catch-up was accepted';
  exception when others then
    if sqlerrm <> 'invalid_catchup' then raise; end if;
  end;
end
$s8$;

rollback;
select 'issue_4943_gmail_push_single_flight: PASS' as result;
